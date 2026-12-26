//! Axum HTTP handlers for Wave 33 Interoperability:
//! - `POST /api/trident/load-lightray`: Import `yt`/`Trident` `.h5` or JSON LightRay sightlines into exact 16-ion Voigt spectra.
//! - `POST /api/ifu/load`: Load local 3D FITS IFU/radio datacube OR synthetic MUSE H-alpha disk.
//! - `POST /api/ifu/moments`: Compute rayon-parallel Moment-0/1/2 maps + channel slice.
//! - `POST /api/ifu/spaxel`: Extract 1D spaxel spectrum (`1x1`, `3x3`, `5x5` aperture box).
//! - `POST /api/volume/push-raw`: Push arbitrary NumPy 3D float32 volume from Python/Jupyter into the active session.

use crate::api_helpers::{locate_catalog_bridge_script, sanitized_file_label};
use crate::pyneb_toolkit_api::{run_bounded_command, BoundedCommandError};
use crate::routes_spectra::MAX_NUM_PIXELS;
use crate::{attach_kinematics, resolve_python_executable, AppState, IonSpectrumWithKinematics};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    io::{
        ifu::{IfuCube, IfuMetadata, MomentMaps, SpaxelSpectrum},
        trident::{
            parse_trident_lightray_json, trident_lightray_to_raycast, TridentLightRayPayload,
        },
    },
    ionization::IonizationModel,
    raycast::{LosSample, MultiMessengerIntegrals, RayCellSample},
    snapshot::{GasSnapshot, SimFormat, SnapshotMeta},
    voigt::{synthesize_all_16_ions, SynthesisConfig},
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;

const ALLOWED_LIGHTRAY_EXTS: &[&str] = &["h5", "hdf5", "json"];
const ALLOWED_FITS_EXTS: &[&str] = &["fits", "fit", "fts"];
/// Safety ceiling for `POST /api/volume/push-raw` (128^3 = 2,097,152 voxels = 8 MiB raw f32).
const MAX_PUSH_VOXELS: usize = 2_097_152;
const LIGHTRAY_BRIDGE_TIMEOUT: Duration = Duration::from_secs(30);
const MAX_LIGHTRAY_JSON_BYTES: usize = 32 * 1024 * 1024;
const MAX_LIGHTRAY_STDERR_BYTES: usize = 64 * 1024;

async fn read_bounded_json_file(path: &Path, max_bytes: usize) -> Result<String, String> {
    let label = sanitized_file_label(path);
    let file = tokio::fs::File::open(path)
        .await
        .map_err(|e| format!("Failed to read '{label}': {e}"))?;
    let mut buf = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit)
        .read_to_end(&mut buf)
        .await
        .map_err(|e| format!("Failed to read '{label}': {e}"))?;
    if buf.len() > max_bytes {
        return Err(format!(
            "LightRay JSON '{label}' exceeds maximum allowed size ({max_bytes} bytes)"
        ));
    }
    String::from_utf8(buf)
        .map_err(|e| format!("LightRay JSON '{label}' is not valid UTF-8: {e}"))
}

fn validate_local_file_path(
    raw: &str,
    allowed_exts: &[&str],
    label: &str,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, String> {
    let canonical = crate::security::validate_confined_local_path(raw, allowed_roots, true)?;
    if !canonical.is_file() {
        return Err(format!(
            "{label} path '{}' must be a readable file",
            sanitized_file_label(&canonical)
        ));
    }

    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .to_ascii_lowercase();
    if !allowed_exts.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported {label} extension '.{ext}'. Supported: {}",
            allowed_exts.join(", ")
        ));
    }

    Ok(canonical)
}

async fn load_trident_payload_from_path(path: &Path) -> Result<TridentLightRayPayload, String> {
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|e| e.eq_ignore_ascii_case("json"))
    {
        let raw = read_bounded_json_file(path, MAX_LIGHTRAY_JSON_BYTES).await?;
        return tokio::task::spawn_blocking(move || parse_trident_lightray_json(&raw))
            .await
            .map_err(|e| format!("LightRay JSON parse worker failed: {e}"))?;
    }

    let bridge = locate_catalog_bridge_script().ok_or_else(|| {
        "Could not locate scripts/tng_catalog_bridge.py; set CGS_CATALOG_BRIDGE".to_string()
    })?;
    let python = resolve_python_executable();
    let args = [
        bridge.to_string_lossy().into_owned(),
        "--extract-lightray".to_string(),
        path.to_string_lossy().into_owned(),
    ];
    let output = run_bounded_command(
        &python,
        &args,
        LIGHTRAY_BRIDGE_TIMEOUT,
        MAX_LIGHTRAY_JSON_BYTES,
        MAX_LIGHTRAY_STDERR_BYTES,
    )
    .await
    .map_err(|err| match err {
        BoundedCommandError::Timeout => format!(
            "Trident LightRay HDF5 bridge timed out after {}s",
            LIGHTRAY_BRIDGE_TIMEOUT.as_secs()
        ),
        BoundedCommandError::Spawn(e) => {
            format!("Failed to launch Python LightRay HDF5 bridge: {e}")
        }
        BoundedCommandError::Io(e) => {
            format!("Failed reading output from LightRay HDF5 bridge: {e}")
        }
    })?;

    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Trident LightRay HDF5 bridge error: {}", err.trim()));
    }
    if output.stdout_truncated {
        return Err(format!(
            "Trident LightRay HDF5 bridge output exceeded maximum allowed size ({MAX_LIGHTRAY_JSON_BYTES} bytes)"
        ));
    }
    let stdout_str = String::from_utf8(output.stdout)
        .map_err(|e| format!("Non-UTF8 output from tng_catalog_bridge.py: {e}"))?;
    tokio::task::spawn_blocking(move || parse_trident_lightray_json(&stdout_str))
        .await
        .map_err(|e| format!("LightRay JSON parse worker failed: {e}"))?
}

#[derive(Debug, Deserialize)]
pub struct TridentLoadRequest {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub payload: Option<TridentLightRayPayload>,
    #[serde(default)]
    pub model: Option<String>,
    #[serde(default)]
    pub synthesis: SynthesisConfig,
    #[serde(default)]
    pub include_samples: bool,
}

#[derive(Debug, Serialize)]
pub struct TridentLoadResponse {
    pub status: &'static str,
    pub source: String,
    pub layout: String,
    pub redshift: f64,
    pub model: &'static str,
    pub model_label: &'static str,
    pub precomputed_ions_used: Vec<String>,
    pub raycast_ms: f64,
    pub voigt_ms: f64,
    pub total_ms: f64,
    pub total_nh_cm2: f64,
    pub column_densities_cm2: [f64; 16],
    pub num_cells_intersected: usize,
    pub estimator: cgs_core::kernel_ray::EstimatorRecord,
    pub samples: Vec<RayCellSample>,
    pub los_profile: Vec<LosSample>,
    pub spectra: Vec<IonSpectrumWithKinematics>,
    pub multi_messenger: MultiMessengerIntegrals,
    pub lut_clamped_fraction: f32,
    pub lut_z_clamped: bool,
    pub lut_out_of_range: cgs_core::LutOutOfRange,
    pub anomalies: Vec<cgs_core::AnomalyFlag>,
}

/// `POST /api/trident/load-lightray`
pub async fn trident_load_lightray_handler(
    State(state): State<AppState>,
    Json(mut req): Json<TridentLoadRequest>,
) -> Response {
    req.synthesis.num_pixels = req.synthesis.num_pixels.min(MAX_NUM_PIXELS);
    let model = match req
        .model
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(raw) => match IonizationModel::from_name(raw) {
            Some(m) => m,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("Unknown ionization model '{raw}' (expected 'c17-fg11' or 'c23-fg20')")
                    })),
                )
                    .into_response();
            }
        },
        None => IonizationModel::default(),
    };

    let t_total = Instant::now();
    let (payload, source_label) = if let Some(p) = req.payload {
        let src = if p.source_path.trim().is_empty() {
            "inline-json".to_string()
        } else {
            p.source_path.clone()
        };
        (p, src)
    } else if let Some(raw_path) = req
        .path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
    {
        let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
        let canonical = match tokio::task::spawn_blocking(move || {
            validate_local_file_path(
                &raw_path,
                ALLOWED_LIGHTRAY_EXTS,
                "LightRay",
                &allowed_roots,
            )
        })
        .await
        {
            Ok(Ok(p)) => p,
            Ok(Err(msg)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("LightRay path worker failed: {e}") })),
                )
                    .into_response();
            }
        };
        let p = match load_trident_payload_from_path(&canonical).await {
            Ok(p) => p,
            Err(msg) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
        };
        (p, sanitized_file_label(&canonical))
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Provide 'path' (local .h5/.hdf5/.json LightRay) or inline 'payload'"
            })),
        )
            .into_response();
    };

    let synthesis = req.synthesis;
    let include_samples = req.include_samples;
    let res = tokio::task::spawn_blocking(move || -> Result<TridentLoadResponse, String> {
        let precomputed_ions_used: Vec<String> = payload.precomputed_ions.keys().cloned().collect();
        let layout = if payload.layout.trim().is_empty() {
            "trident_json".to_string()
        } else {
            payload.layout.clone()
        };
        let redshift = payload.redshift;

        let rc = trident_lightray_to_raycast(&payload, model)?;
        let mut lut_acc = cgs_core::LutOutOfRangeAcc::new();
        let fallback_z = lut_acc.is_z_outside(redshift);
        for cell in &rc.samples {
            lut_acc.push(cell.dl_kpc, redshift, cell.nh_cm3, cell.temp_k, cell.z_zsun);
        }
        let lut_clamped_fraction = lut_acc.cell_clamped_fraction(fallback_z);
        let lut_out_of_range = lut_acc.finish(fallback_z);
        let lut_z_clamped = lut_out_of_range.z_clamped;
        let anomalies: Vec<cgs_core::AnomalyFlag> =
            cgs_core::lut_boundary_anomaly(&lut_out_of_range, lut_clamped_fraction, model)
                .into_iter()
                .collect();

        let t_voigt = Instant::now();
        let raw_spectra = synthesize_all_16_ions(&rc.samples, &synthesis);
        let spectra = attach_kinematics(raw_spectra, &synthesis);
        let voigt_ms = t_voigt.elapsed().as_secs_f64() * 1000.0;

        Ok(TridentLoadResponse {
            status: "ok",
            source: source_label,
            layout,
            redshift,
            model: model.id(),
            model_label: model.label(),
            precomputed_ions_used,
            raycast_ms: rc.elapsed_ms,
            voigt_ms,
            total_ms: t_total.elapsed().as_secs_f64() * 1000.0,
            total_nh_cm2: rc.total_nh_cm2,
            column_densities_cm2: rc.column_densities_cm2,
            num_cells_intersected: rc.samples.len(),
            estimator: rc.estimator,
            samples: if include_samples { rc.samples } else { Vec::new() },
            los_profile: rc.los_profile,
            spectra,
            multi_messenger: rc.multi_messenger,
            lut_clamped_fraction,
            lut_z_clamped,
            lut_out_of_range,
            anomalies,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Trident LightRay worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct IfuLoadRequest {
    #[serde(default)]
    pub path: Option<String>,
    #[serde(default)]
    pub demo: Option<String>,
    #[serde(default)]
    pub sigma_clip: Option<f64>,
    /// Synthesize an instrument cube (MUSE, KCWI, NIRSpec, XRISM) instead of loading a file.
    #[serde(default)]
    pub synthetic: Option<cgs_core::synthetic_ifu::SyntheticIfuRequest>,
    /// Build a PPV emission cube from the active snapshot's cells.
    #[serde(default)]
    pub ppv: Option<crate::synthetic_ifu_api::PpvCubeRequest>,
}

#[derive(Debug, Serialize)]
pub struct IfuLoadResponse {
    pub status: &'static str,
    pub metadata: IfuMetadata,
    pub moments: MomentMaps,
    pub center_spaxel: SpaxelSpectrum,
}

/// `POST /api/ifu/load`
pub async fn ifu_load_handler(
    State(state): State<AppState>,
    Json(req): Json<IfuLoadRequest>,
) -> Response {
    let named = |s: &Option<String>| s.as_deref().is_some_and(|s| !s.trim().is_empty());
    if req.synthetic.is_none() && req.ppv.is_none() && !named(&req.path) && !named(&req.demo) {
        return crate::NoData::Ifu.into_response();
    }
    let ppv_snapshot = match state.active_if(req.synthetic.is_none() && req.ppv.is_some()) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let state_clone = state.clone();
    let load_gen = state
        .active_ifu_gen
        .fetch_add(1, std::sync::atomic::Ordering::SeqCst)
        + 1;
    let allowed_roots = crate::security::allowed_data_roots(Some(state.cache.root()), false);
    let synth_permit = if req.synthetic.is_some() || req.ppv.is_some() {
        match Arc::clone(&state.synthetic_ifu_sem).acquire_owned().await {
            Ok(p) => Some(p),
            Err(_) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": "Synthetic IFU concurrency semaphore closed" })),
                )
                    .into_response();
            }
        }
    } else {
        None
    };
    let res = tokio::task::spawn_blocking(move || -> Result<IfuLoadResponse, String> {
        let _synth_permit = synth_permit;
        let cube = if let Some(synth) = req.synthetic.as_ref() {
            cgs_core::synthetic_ifu::synthesize_ifu_viewer_cube(synth)?
        } else if let (Some(ppv), Some(loaded)) = (req.ppv.as_ref(), &ppv_snapshot) {
            let ppv = ppv.resolve(&loaded.snapshot)?;
            cgs_core::ppv::ppv_viewer_cube(&loaded.snapshot, &ppv)?
        } else if let Some(raw_path) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let canonical = validate_local_file_path(
                raw_path,
                ALLOWED_FITS_EXTS,
                "FITS IFU cube",
                &allowed_roots,
            )?;
            IfuCube::from_fits_path(&canonical).map_err(|e| {
                format!(
                    "Failed to load FITS IFU cube '{}': {e}",
                    sanitized_file_label(&canonical)
                )
            })?
        } else {
            let demo_id = req.demo.as_deref().unwrap_or_default().trim();
            match demo_id.to_ascii_lowercase().as_str() {
                "muse_halpha" | "muse" | "imanga" | "demo" => IfuCube::demo_muse_halpha(),
                other => {
                    return Err(format!(
                        "Unknown IFU demo preset '{other}' (expected 'muse_halpha' or provide local 'path')"
                    ));
                }
            }
        };

        let sigma_clip = req.sigma_clip.unwrap_or(2.5).clamp(0.0, 20.0);
        let metadata = cube.metadata();
        let ch_min = cube.default_ch_min;
        let ch_max = cube.default_ch_max;
        let mid_ch = (ch_min + ch_max) / 2;
        let moments = cube.compute_moments(ch_min, ch_max, sigma_clip, Some(mid_ch));
        let cx = cube.cube.nx / 2;
        let cy = cube.cube.ny / 2;
        let center_spaxel = cube.extract_spaxel(cx, cy, 0, Some(ch_min), Some(ch_max))?;

        let arc = Arc::new(cube);
        let mut guard = state_clone
            .active_ifu
            .write()
            .map_err(|_| "Active IFU cube lock poisoned".to_string())?;
        if state_clone
            .active_ifu_gen
            .load(std::sync::atomic::Ordering::SeqCst)
            == load_gen
        {
            *guard = Some(arc);
        }

        Ok(IfuLoadResponse {
            status: "ok",
            metadata,
            moments,
            center_spaxel,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("IFU load worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct IfuMomentsRequest {
    #[serde(default)]
    pub ch_min: Option<usize>,
    #[serde(default)]
    pub ch_max: Option<usize>,
    #[serde(default)]
    pub channel: Option<usize>,
    #[serde(default)]
    pub sigma_clip: Option<f64>,
}

/// `POST /api/ifu/moments`
pub async fn ifu_moments_handler(
    State(state): State<AppState>,
    Json(req): Json<IfuMomentsRequest>,
) -> Response {
    let cube_opt = state.active_ifu.read().ok().and_then(|g| g.clone());
    let Some(cube) = cube_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(crate::NoData::Ifu.body()),
        )
            .into_response();
    };

    let res = tokio::task::spawn_blocking(move || {
        let c0 = req.ch_min.unwrap_or(cube.default_ch_min);
        let c1 = req.ch_max.unwrap_or(cube.default_ch_max);
        let sigma_clip = req.sigma_clip.unwrap_or(2.5).clamp(0.0, 20.0);
        cube.compute_moments(c0, c1, sigma_clip, req.channel)
    })
    .await;

    match res {
        Ok(moments) => (StatusCode::OK, Json(moments)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("IFU moments worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct IfuSpaxelRequest {
    pub x: usize,
    pub y: usize,
    #[serde(default)]
    pub box_radius: usize,
    #[serde(default)]
    pub ch_min: Option<usize>,
    #[serde(default)]
    pub ch_max: Option<usize>,
}

/// `POST /api/ifu/spaxel`
pub async fn ifu_spaxel_handler(
    State(state): State<AppState>,
    Json(req): Json<IfuSpaxelRequest>,
) -> Response {
    let cube_opt = state.active_ifu.read().ok().and_then(|g| g.clone());
    let Some(cube) = cube_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(crate::NoData::Ifu.body()),
        )
            .into_response();
    };

    let res = tokio::task::spawn_blocking(move || {
        cube.extract_spaxel(req.x, req.y, req.box_radius, req.ch_min, req.ch_max)
    })
    .await;

    match res {
        Ok(Ok(sp)) => (StatusCode::OK, Json(sp)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("IFU spaxel worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// Zero-dependency RFC 4648 base64 decoder for `POST /api/volume/push-raw`.
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let filtered: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if !filtered.len().is_multiple_of(4) {
        return Err(format!(
            "Invalid base64 payload length {} (must be a multiple of 4)",
            filtered.len()
        ));
    }
    let val = |c: u8| -> Result<u8, String> {
        match c {
            b'A'..=b'Z' => Ok(c - b'A'),
            b'a'..=b'z' => Ok(c - b'a' + 26),
            b'0'..=b'9' => Ok(c - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err(format!("Invalid base64 character byte 0x{c:02x}")),
        }
    };

    let mut out = Vec::with_capacity((filtered.len() / 4) * 3);
    for chunk in filtered.as_chunks::<4>().0 {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2])?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3])?;
                out.push((c << 6) | d);
            }
        }
    }
    Ok(out)
}

#[derive(Debug, Deserialize)]
pub struct VolumePushRawRequest {
    pub name: String,
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
    #[serde(default = "default_field_name")]
    pub field_name: String,
    #[serde(default = "default_half_extent_kpc")]
    pub half_extent_kpc: f64,
    pub data_b64: String,
    #[serde(default)]
    pub redshift: f64,
    #[serde(default)]
    pub temp_k: Option<f32>,
    #[serde(default)]
    pub metallicity_zsun: Option<f32>,
    /// Explicit opt-in indicating this grid is a full periodic covering box on
    /// `[-half_extent_kpc, half_extent_kpc)^3` so compound light-rays can wrap across it (#1460).
    #[serde(default)]
    pub periodic: bool,
}

fn default_field_name() -> String {
    "nh".to_string()
}

fn default_half_extent_kpc() -> f64 {
    100.0
}

#[derive(Debug, Serialize)]
pub struct VolumePushRawResponse {
    pub status: &'static str,
    pub name: String,
    pub source: String,
    pub field_name: String,
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
    pub num_cells: usize,
    pub half_extent_kpc: f64,
    pub min_val: f32,
    pub max_val: f32,
    pub kdtree_build_ms: f64,
    pub periodic: bool,
}

/// `POST /api/volume/push-raw` — ingest an arbitrary 3D float32 NumPy cube (little-endian base64)
/// directly into the active CGS server session as a queryable `GasSnapshot` + KD-tree.
pub async fn volume_push_raw_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumePushRawRequest>,
) -> Response {
    if req.nx == 0 || req.ny == 0 || req.nz == 0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Volume dimensions nx, ny, nz must all be > 0" })),
        )
            .into_response();
    }
    let total_voxels = match req
        .nx
        .checked_mul(req.ny)
        .and_then(|v| v.checked_mul(req.nz))
    {
        Some(v) if v <= MAX_PUSH_VOXELS => v,
        Some(v) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Volume voxel count {v} exceeds maximum allowed {MAX_PUSH_VOXELS} (128^3)")
                })),
            )
                .into_response();
        }
        None => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Volume dimensions overflow" })),
            )
                .into_response();
        }
    };

    let state_clone = state.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<VolumePushRawResponse, String> {
        let raw_bytes = decode_base64(&req.data_b64)?;
        let expected_bytes = total_voxels * 4;
        if raw_bytes.len() != expected_bytes {
            return Err(format!(
                "Decoded base64 payload has {} bytes, expected {} bytes for {}x{}x{} float32 cube",
                raw_bytes.len(),
                expected_bytes,
                req.nx,
                req.ny,
                req.nz
            ));
        }

        let mut values = Vec::with_capacity(total_voxels);
        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;
        for chunk in raw_bytes.as_chunks::<4>().0 {
            let v = f32::from_le_bytes(*chunk);
            let clean = if v.is_finite() { v } else { 0.0 };
            if clean < min_val {
                min_val = clean;
            }
            if clean > max_val {
                max_val = clean;
            }
            values.push(clean);
        }
        if !min_val.is_finite() {
            min_val = 0.0;
            max_val = 0.0;
        }

        let half = if req.half_extent_kpc.is_finite() && req.half_extent_kpc > 0.0 {
            req.half_extent_kpc
        } else {
            100.0
        };
        let box_size = 2.0 * half;
        let dx = (box_size / (req.nx as f64)) as f32;
        let dy = (box_size / (req.ny as f64)) as f32;
        let dz = (box_size / (req.nz as f64)) as f32;
        let cell_hsml = (dx.max(dy).max(dz)) * 0.75;
        let field_lower = req.field_name.trim().to_ascii_lowercase();
        let default_temp = req.temp_k.filter(|t| t.is_finite() && *t > 10.0).unwrap_or(2.0e5);
        let default_z = req
            .metallicity_zsun
            .filter(|z| z.is_finite() && *z >= 0.0)
            .unwrap_or(0.35);

        let mut x_kpc = Vec::with_capacity(total_voxels);
        let mut y_kpc = Vec::with_capacity(total_voxels);
        let mut z_kpc = Vec::with_capacity(total_voxels);
        let mut nh_cm3 = Vec::with_capacity(total_voxels);
        let mut temp_k = Vec::with_capacity(total_voxels);
        let mut metallicity_zsun = Vec::with_capacity(total_voxels);

        // Input layout follows NumPy C-order `(nx, ny, nz)` or flat `(ix * ny * nz + iy * nz + iz)`
        for ix in 0..req.nx {
            let px = (-half as f32) + ((ix as f32) + 0.5) * dx;
            for iy in 0..req.ny {
                let py = (-half as f32) + ((iy as f32) + 0.5) * dy;
                for iz in 0..req.nz {
                    let pz = (-half as f32) + ((iz as f32) + 0.5) * dz;
                    let val = values[(ix * req.ny + iy) * req.nz + iz];
                    x_kpc.push(px);
                    y_kpc.push(py);
                    z_kpc.push(pz);

                    if field_lower == "temp" || field_lower == "temperature" || field_lower == "t" {
                        nh_cm3.push(1.0e-3);
                        temp_k.push(val.max(10.0));
                        metallicity_zsun.push(default_z);
                    } else if field_lower == "metallicity" || field_lower == "z" || field_lower == "z_zsun" {
                        nh_cm3.push(1.0e-3);
                        temp_k.push(default_temp);
                        metallicity_zsun.push(val.max(0.0));
                    } else {
                        nh_cm3.push(val.max(1.0e-12));
                        temp_k.push(default_temp);
                        metallicity_zsun.push(default_z);
                    }
                }
            }
        }

        let name_clean = if req.name.trim().is_empty() {
            "numpy-volume".to_string()
        } else {
            req.name.trim().to_string()
        };
        let source = format!("python-push:{name_clean}");

        let snapshot = GasSnapshot {
            meta: SnapshotMeta {
                periodic: req.periodic,
                periodic_origin_kpc: req.periodic.then_some([-half, -half, -half]),
                crop_radius_kpc: None,
                name: name_clean.clone(),
                format: SimFormat::NumpyNpz,
                num_cells: total_voxels,
                redshift: req.redshift.max(0.0),
                box_size_kpc: box_size,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: half * 0.75,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: Some(cgs_core::SfGasRecord::as_given("pushed arrays are used as given")),
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0_f32; total_voxels],
            vy_kms: vec![0.0_f32; total_voxels],
            vz_kms: vec![0.0_f32; total_voxels],
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc: vec![cell_hsml; total_voxels],
            mass_msun: vec![1.0e5_f32; total_voxels],
            x_hi: vec![0.0_f32; total_voxels],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };

        let open_resp = state_clone.load_snapshot_blocking(snapshot, source.clone());

        Ok(VolumePushRawResponse {
            status: "ok",
            name: name_clean,
            source,
            field_name: req.field_name,
            nx: req.nx,
            ny: req.ny,
            nz: req.nz,
            num_cells: total_voxels,
            half_extent_kpc: half,
            min_val,
            max_val,
            kdtree_build_ms: open_resp.kdtree_build_ms,
            periodic: req.periodic,
        })
    })
    .await;

    match res {
        Ok(Ok(body)) => (StatusCode::OK, Json(body)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Volume push worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, live_rpc::encode_f32_le_base64, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_test_app() -> RouterApp {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-interop-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let router = build_router(state);
        RouterApp { router, tmp }
    }

    struct RouterApp {
        router: axum::Router,
        tmp: PathBuf,
    }

    impl Drop for RouterApp {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.tmp);
        }
    }

    #[tokio::test]
    async fn api_trident_load_lightray_inline_and_json_file() {
        let app = make_test_app();
        let body = serde_json::json!({
            "payload": {
                "source_path": "unit_test_ray.h5",
                "layout": "trident_grid",
                "redshift": 0.15,
                "dl_kpc": [5.0, 5.0, 5.0, 5.0, 5.0],
                "nh_cm3": [1e-4, 5e-4, 2e-3, 5e-4, 1e-4],
                "temp_k": [2.8e5, 3.0e5, 2.5e5, 3.0e5, 2.8e5],
                "z_zsun": [0.3, 0.5, 0.7, 0.5, 0.3],
                "v_los_kms": [-40.0, -15.0, 0.0, 15.0, 40.0],
                "precomputed_ions": {
                    "O_p5_number_density": [1e-8, 3e-8, 8e-8, 3e-8, 1e-8]
                }
            },
            "model": "c23-fg20",
            "include_samples": true
        });

        let resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/trident/load-lightray")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["status"], "ok");
        assert_eq!(json["model"], "c23-fg20");
        assert_eq!(json["num_cells_intersected"], 5);
        assert_eq!(json["estimator"]["id"], "imported_light_ray");
        assert_eq!(json["spectra"].as_array().unwrap().len(), 16);
        assert_eq!(json["los_profile"].as_array().unwrap().len(), 5);
        assert!(json["column_densities_cm2"][11].as_f64().unwrap() > 1e14);
        assert_eq!(json["lut_z_clamped"], false);
        assert_eq!(json["lut_out_of_range"]["z_clamped"], false);
        assert_eq!(json["lut_out_of_range"]["frac_path_any"], 0.0);
        assert!(json["anomalies"].as_array().unwrap().is_empty());

        // 1b. Out-of-range redshift + low-nH Trident LightRay must report lut_out_of_range & anomaly
        let clamped_body = serde_json::json!({
            "payload": {
                "source_path": "clamped_ray.h5",
                "layout": "trident_grid",
                "redshift": 3.6,
                "dl_kpc": [8.0, 2.0],
                "nh_cm3": [1e-9, 1e-3],
                "temp_k": [1e5, 1e5],
                "z_zsun": [0.3, 0.3],
                "v_los_kms": [0.0, 10.0],
                "precomputed_ions": {}
            },
            "model": "c17-fg11"
        });
        let resp_clamped = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/trident/load-lightray")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(clamped_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clamped.status(), StatusCode::OK);
        let cb = resp_clamped.into_body().collect().await.unwrap().to_bytes();
        let cj: serde_json::Value = serde_json::from_slice(&cb).unwrap();
        assert_eq!(cj["lut_z_clamped"], true);
        assert_eq!(cj["lut_out_of_range"]["z_clamped"], true);
        assert!((cj["lut_out_of_range"]["frac_path_nh_low"].as_f64().unwrap() - 0.8).abs() < 1e-5);
        assert!((cj["lut_out_of_range"]["frac_path_any"].as_f64().unwrap() - 1.0).abs() < 1e-5);
        assert!(cj["anomalies"]
            .as_array()
            .unwrap()
            .iter()
            .any(|a| a["kind"] == "LutBoundaryClamped"));

        // 2. Loading from a local .json file must expose only the filename in `source`
        let filename = format!(
            "cgs-trident-ray-{}.json",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let ray_path = std::env::temp_dir().join(&filename);
        std::fs::write(&ray_path, body["payload"].to_string()).unwrap();

        let file_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/trident/load-lightray")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": ray_path.to_string_lossy() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(file_resp.status(), StatusCode::OK);
        let file_json: serde_json::Value = serde_json::from_slice(
            &file_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(file_json["source"].as_str(), Some(filename.as_str()));
        assert!(
            !file_json["source"]
                .as_str()
                .unwrap()
                .contains(&std::env::temp_dir().to_string_lossy().to_string()),
            "LightRay response `source` must not leak host directory path"
        );

        // 3. Oversized JSON file is rejected by bounded reader
        let err = read_bounded_json_file(&ray_path, 32)
            .await
            .expect_err("oversized LightRay JSON must be rejected");
        assert!(err.contains("exceeds maximum allowed size"));

        let _ = std::fs::remove_file(&ray_path);
    }

    #[tokio::test]
    async fn api_ifu_demo_moments_and_spaxel_roundtrip() {
        let app = make_test_app();

        // 1. Load Demo MUSE H-alpha rotating disk
        let load_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"demo":"muse_halpha","sigma_clip":2.0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(load_resp.status(), StatusCode::OK);
        let load_json: serde_json::Value =
            serde_json::from_slice(&load_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(load_json["metadata"]["nx"], 64);
        assert_eq!(load_json["metadata"]["ny"], 64);
        assert_eq!(load_json["metadata"]["nspec"], 64);
        assert!(load_json["moments"]["valid_spaxels"].as_u64().unwrap() > 400);

        // 2. Recompute moments for a narrower slab
        let mom_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/moments")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"ch_min":5,"ch_max":30,"channel":17,"sigma_clip":2.5}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mom_resp.status(), StatusCode::OK);
        let mom_json: serde_json::Value =
            serde_json::from_slice(&mom_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(mom_json["ch_min"], 5);
        assert_eq!(mom_json["ch_max"], 30);
        assert_eq!(mom_json["channel"], 17);

        // 3. Extract 3x3 spaxel spectrum
        let sp_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/spaxel")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"x":32,"y":32,"box_radius":1}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sp_resp.status(), StatusCode::OK);
        let sp_json: serde_json::Value =
            serde_json::from_slice(&sp_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(sp_json["npix_averaged"], 9);
        assert_eq!(sp_json["flux"].as_array().unwrap().len(), 64);
        assert!(sp_json["peak_flux"].as_f64().unwrap() > 8.0);
    }

    #[tokio::test]
    async fn api_volume_push_raw_loads_active_snapshot_and_casts_ray() {
        let app = make_test_app();
        let (nx, ny, nz) = (8usize, 8usize, 8usize);
        let vals = vec![2.5e-3_f32; nx * ny * nz];
        let b64 = encode_f32_le_base64(&vals);

        let push_body = serde_json::json!({
            "name": "numpy-test-cube",
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "field_name": "nh",
            "half_extent_kpc": 50.0,
            "data_b64": b64,
            "temp_k": 3.0e5
        });

        let push_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/push-raw")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(push_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(push_resp.status(), StatusCode::OK);
        let push_json: serde_json::Value =
            serde_json::from_slice(&push_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(push_json["num_cells"], 512);

        // Immediately cast a ray through the pushed NumPy cube
        let ray_body = serde_json::json!({
            "ray": {
                "origin_kpc": [-40.0, 0.0, 0.0],
                "direction": [1.0, 0.0, 0.0],
                "length_kpc": 80.0
            }
        });
        let ray_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(ray_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ray_resp.status(), StatusCode::OK);
        let ray_json: serde_json::Value =
            serde_json::from_slice(&ray_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(ray_json["total_nh_cm2"].as_f64().unwrap() > 1e20);
        assert_eq!(ray_json["spectra"].as_array().unwrap().len(), 16);
        assert_eq!(push_json["periodic"], false);
    }

    #[tokio::test]
    async fn api_volume_push_raw_periodic_opt_in_enables_compound_ray_wrapping() {
        let app = make_test_app();
        let (nx, ny, nz) = (6usize, 6usize, 6usize);
        let nh_val = 2.0e-3_f32;
        let vals = vec![nh_val; nx * ny * nz];
        let b64 = encode_f32_le_base64(&vals);

        // 1. Default (periodic omitted -> false): compound ray must NOT wrap (single chord <= 100 kpc).
        let non_periodic_body = serde_json::json!({
            "name": "cube-non-periodic",
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "field_name": "nh",
            "half_extent_kpc": 50.0,
            "data_b64": b64,
            "temp_k": 2.0e5
        });
        let resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/push-raw")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(non_periodic_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let pj: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(pj["periodic"], false);

        let compound_req = serde_json::json!({
            "origin_kpc": [-40.0, 10.0, -15.0],
            "direction": [0.61, -0.47, 0.64],
            "total_length_kpc": 350.0,
            "z_start": 0.0,
            "hubble_flow": false
        });
        let c_resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast/compound")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(compound_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(c_resp.status(), StatusCode::OK);
        let cj: serde_json::Value =
            serde_json::from_slice(&c_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(cj["periodic"], false);
        assert_eq!(cj["n_wraps"], 1);
        assert!(cj["covered_length_kpc"].as_f64().unwrap() < 180.0);

        // 2. Explicit opt-in periodic: true -> compound ray wraps across [-50, 50)^3 with exact N_H.
        let periodic_body = serde_json::json!({
            "name": "cube-periodic",
            "nx": nx,
            "ny": ny,
            "nz": nz,
            "field_name": "nh",
            "half_extent_kpc": 50.0,
            "data_b64": b64,
            "temp_k": 2.0e5,
            "periodic": true
        });
        let resp2 = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume/push-raw")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(periodic_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let pj2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(pj2["periodic"], true);

        let c_resp2 = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/raycast/compound")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(compound_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(c_resp2.status(), StatusCode::OK);
        let cj2: serde_json::Value =
            serde_json::from_slice(&c_resp2.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(cj2["periodic"], true);
        assert!(cj2["n_wraps"].as_u64().unwrap() >= 4);
        assert!((cj2["covered_length_kpc"].as_f64().unwrap() - 350.0).abs() < 1e-4);
        let expected_nh = (nh_val as f64) * 350.0 * cgs_core::universal_import::KPC_CM;
        let got_nh = cj2["total_nh_cm2"].as_f64().unwrap();
        assert!(
            ((got_nh - expected_nh) / expected_nh).abs() < 1e-4,
            "periodic push-raw N_H={got_nh} vs expected {expected_nh}"
        );
    }

    #[tokio::test]
    async fn test_ifu_load_error_redacts_host_path() {
        let app = make_test_app();
        let tmp_dir = std::env::temp_dir().join("cgs-w57-ifu-secret-dir");
        let _ = std::fs::create_dir_all(&tmp_dir);
        let corrupt_fits = tmp_dir.join("corrupt_cube.fits");
        std::fs::write(&corrupt_fits, b"NOT_A_VALID_FITS_FILE").unwrap();

        let resp = app
            .router
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ifu/load")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "path": corrupt_fits.to_string_lossy() }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = String::from_utf8(
            resp.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(
            !body.contains("cgs-w57-ifu-secret-dir"),
            "IFU error must redact parent host path: {body}"
        );
        assert!(body.contains("corrupt_cube.fits"));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn validate_local_file_path_blocks_outside_root_dash_and_symlink_escape() {
        let base = crate::test_temp::unique_test_dir("cgs-w72e-interop-confinement");
        let allowed_dir = base.join("allowed");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&allowed_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let inside = allowed_dir.join("ray.json");
        let outside = outside_dir.join("secret.json");
        let dash = allowed_dir.join("-ray.json");
        std::fs::write(&inside, "{}").unwrap();
        std::fs::write(&outside, "{}").unwrap();
        std::fs::write(&dash, "{}").unwrap();

        let allowed_roots = vec![std::fs::canonicalize(&allowed_dir).unwrap()];
        assert!(validate_local_file_path(
            inside.to_str().unwrap(),
            ALLOWED_LIGHTRAY_EXTS,
            "LightRay",
            &allowed_roots
        )
        .is_ok());
        assert!(validate_local_file_path(
            outside.to_str().unwrap(),
            ALLOWED_LIGHTRAY_EXTS,
            "LightRay",
            &allowed_roots
        )
        .unwrap_err()
        .contains("outside allowed data roots"));
        assert!(validate_local_file_path(
            dash.to_str().unwrap(),
            ALLOWED_LIGHTRAY_EXTS,
            "LightRay",
            &allowed_roots
        )
        .unwrap_err()
        .contains("'-'"));

        #[cfg(unix)]
        {
            let link = allowed_dir.join("escape.json");
            std::os::unix::fs::symlink(&outside, &link).unwrap();
            assert!(validate_local_file_path(
                link.to_str().unwrap(),
                ALLOWED_LIGHTRAY_EXTS,
                "LightRay",
                &allowed_roots
            )
            .unwrap_err()
            .contains("outside allowed data roots"));
        }

        let _ = std::fs::remove_dir_all(&base);
    }
}
