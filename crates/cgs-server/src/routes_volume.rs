//! 3D volume voxelization, dual-volume comparison, multilevel mipmap streaming,
//! and interactive Voronoi super-resolution / adaptive clipmap handlers.

use crate::{
    api_helpers::{insert_sfr_estimate, WithSfrEstimate},
    routes_hosted::try_fetch_remote_hf_bytes,
    routes_spectra::resolve_snapshot_for_request,
    AppState, CachedVoronoiIndex, LoadedSnapshot,
};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    clipmap::{AdaptiveClipmapBrick, MIN_HALF_SIZE_KPC},
    compare::{
        compare_cubes_with_units, estimate_subpixel_shift_2d, CompareMode, CompareUnitFamily,
        SubpixelShift2D,
    },
    ionization::IonizationModel,
    raycast::SpatialIndex,
    snapshot::GasSnapshot,
    stretch::{compute_stretch_limits, quantize_with_stretch, StretchMode},
    volume::{
        voxelize_cube_raw, voxelize_cube_raw_with, voxelize_multilevel_with_stretch,
        MultilevelVolumeRequest, VolumeField, VolumeRequest,
    },
    voronoi_render::{render_voronoi_frame, LocalVoronoiIndex, VoronoiCamera, VoronoiField},
};
use cgs_core::sph_deposit::Deposition;
use serde::{Deserialize, Serialize};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, OnceLock,
};
use std::time::Instant;

/// Maximum concurrent blocking Voronoi super-resolution workers per server instance.
pub(crate) const MAX_CONCURRENT_SUPERRES_RENDERS: usize = 4;

/// RAII cancellation guard attached to `local_viz_superres_handler`: if Hyper/Axum drops the
/// handler future on client disconnect, bumps the stream cancellation token past `seq`
/// (without clobbering any newer request already in flight) so the blocking/Rayon worker aborts.
struct CancelSuperresOnDrop {
    token: Arc<AtomicU64>,
    seq: u64,
    armed: bool,
}

impl CancelSuperresOnDrop {
    fn new(token: Arc<AtomicU64>, seq: u64) -> Self {
        Self {
            token,
            seq,
            armed: true,
        }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for CancelSuperresOnDrop {
    fn drop(&mut self) {
        if self.armed {
            let _ = self.token.compare_exchange(
                self.seq,
                self.seq.saturating_add(1),
                Ordering::SeqCst,
                Ordering::Relaxed,
            );
        }
    }
}

/// Test-only one-shot synchronization gate allowing client-abort tests to pause the blocking
/// superres worker before `render_voronoi_frame`, drop the handler future deterministically,
/// and assert the worker aborts without running the frame render.
#[cfg(test)]
pub(crate) struct SuperresTestGate {
    pub entered_before_render: Arc<tokio::sync::Notify>,
    pub release_rx: std::sync::Mutex<Option<std::sync::mpsc::Receiver<()>>>,
    pub worker_done: Arc<tokio::sync::Notify>,
    pub render_reached: Arc<std::sync::atomic::AtomicBool>,
}

#[cfg(test)]
struct SuperresNotifyOnDrop(Arc<tokio::sync::Notify>);

#[cfg(test)]
impl Drop for SuperresNotifyOnDrop {
    fn drop(&mut self) {
        self.0.notify_one();
    }
}

#[derive(Debug, Deserialize)]
pub struct VolumeApiRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Field name: `nH`, `T`, `Z`, `vx`, `vy`, `vz`, `Pth`, `K`, `EM`, `tcool`, `Mach`, `SB_Ha_6563`, etc.
    #[serde(default = "default_field")]
    pub field: String,
    pub redshift: Option<f64>,
    /// Output encoding: `"f32"` (default raw binary LE f32), `"u8"` (quantized 8-bit binary), or `"json"` (metadata only).
    #[serde(default = "default_format")]
    pub encoding: String,
    /// Optional catalog object parameters for deterministic per-object 3D volumes.
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    /// Auto-stretch mode: `manifest` | `minmax` | `zscale` | `asinh` | `percentile`.
    #[serde(default)]
    pub stretch: Option<String>,
    /// Kernel deposition: `fast` (default), `exact_cubic` or `exact_wendland`.
    #[serde(default)]
    pub deposition: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct VolumeQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default = "default_query_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub cx: f64,
    #[serde(default)]
    pub cy: f64,
    #[serde(default)]
    pub cz: f64,
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default = "default_format")]
    pub encoding: String,
    #[serde(default)]
    pub remote_hf: Option<bool>,
    #[serde(default)]
    pub stretch: Option<String>,
    #[serde(default)]
    pub deposition: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

/// Ion model of the hosted metal ion cubes: Trident's HM2012 table, a solar metal pattern and no rule for
/// star-forming gas. Hosted H I is mostly the simulation's own, so its model is left to the manifest. Not an [`IonizationModel`]: the server cannot compute with it.
const HOSTED_ION_CUBE_MODEL: &str = "trident-hm2012";

/// `x-cgs-ionization-model` (CLOUDY grid id used for ion fields) and `x-cgs-hi-source`
/// (`snapshot_x_HI` or `cloudy_table`) on every voxel response, with the star-forming gas rule
/// in `x-cgs-cold-phase` when cells were voxelized here.
fn insert_ionization_headers(
    headers: &mut HeaderMap,
    model: IonizationModel,
    hi_source: &'static str,
    cold_phase: Option<&str>,
) {
    if let Some(v) = cold_phase.and_then(|c| HeaderValue::from_str(c).ok()) {
        headers.insert("x-cgs-cold-phase", v);
    }
    headers.insert("x-cgs-ionization-model", HeaderValue::from_static(model.id()));
    headers.insert("x-cgs-hi-source", HeaderValue::from_static(hi_source));
}

fn default_resolution() -> usize {
    128
}

fn default_query_resolution() -> usize {
    64
}

fn default_field() -> String {
    "nH".into()
}

fn default_format() -> String {
    "f32".into()
}

/// Maximum allowed cube dimension `N` per axis for `/api/volume`, `/api/volume/multilevel`,
/// and `/api/local-viz/clipmap`.
pub const MAX_VOLUME_RESOLUTION: usize = 256;

/// Maximum allowed cube dimension `N` per axis for `/api/volume/compare`.
pub const MAX_COMPARE_RESOLUTION: usize = 128;

/// Maximum allowed image width or height for `/api/local-viz/superres`.
pub const MAX_SUPERRES_DIM: usize = 2048;

/// Maximum allowed coarse render stride for `/api/local-viz/superres`.
pub const MAX_SUPERRES_STRIDE: usize = 16;

/// Maximum number of concurrent 3D volume / multilevel / compare voxelizations allowed
/// in flight per server instance to cap peak memory (~640 MiB for 256^3 multilevel `stars_gri`).
pub const MAX_CONCURRENT_VOLUME_VOXELIZATIONS: usize = 2;

#[inline]
fn finite_f32_or(v: f32, fallback: f32) -> f32 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

#[inline]
fn finite_f64_or(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

#[inline]
fn finite_pair_f32(lo: f32, hi: f32) -> (f32, f32) {
    if lo.is_finite() && hi.is_finite() && hi >= lo {
        (lo, hi)
    } else {
        (0.0, 1.0)
    }
}

#[inline]
fn finite_nonneg_f32(v: f32) -> f32 {
    if v.is_finite() && v >= 0.0 {
        v
    } else {
        0.0
    }
}

#[inline]
fn finite_nonneg_f64(v: f64) -> f64 {
    if v.is_finite() && v >= 0.0 {
        v
    } else {
        0.0
    }
}

/// Safe single path segment for optional remote Hugging Face precomputed volume assets.
fn is_safe_remote_volume_segment(s: &str) -> bool {
    !s.is_empty()
        && s.len() <= 128
        && !s.starts_with('.')
        && !s.contains("..")
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

fn validate_cube_resolution(
    label: &str,
    raw_res: usize,
    max_res: usize,
    bytes_per_voxel: usize,
    max_total_bytes: usize,
) -> Result<usize, Response> {
    if raw_res == 0 {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("{label} must be a positive integer in [1, {max_res}], got 0")
            })),
        )
            .into_response());
    }
    if raw_res > max_res {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("{label} {raw_res} exceeds maximum allowed {max_res}"),
                "requested": raw_res,
                "max": max_res,
            })),
        )
            .into_response());
    }
    let total_bytes = raw_res
        .checked_mul(raw_res)
        .and_then(|n2| n2.checked_mul(raw_res))
        .and_then(|n3| n3.checked_mul(bytes_per_voxel));
    match total_bytes {
        Some(bytes) if bytes <= max_total_bytes => Ok(raw_res.max(16)),
        _ => Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("{label} {raw_res} exceeds volume memory budget"),
                "requested": raw_res,
                "max": max_res,
            })),
        )
            .into_response()),
    }
}

fn validate_volume_spatial_params(
    center_kpc: [f64; 3],
    redshift: Option<f64>,
    half_width_kpc: Option<f64>,
    box_sizes: &[(&str, Option<f64>)],
) -> Result<(), Response> {
    if !center_kpc.iter().all(|v| v.is_finite()) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "center_kpc (cx, cy, cz) must contain finite coordinates"
            })),
        )
            .into_response());
    }
    if let Some(z) = redshift {
        if !z.is_finite() || z < 0.0 {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("redshift must be a finite non-negative number, got {z}")
                })),
            )
                .into_response());
        }
    }
    if let Some(hw) = half_width_kpc {
        if !hw.is_finite() || hw <= 0.0 || !(hw * 2000.0).is_finite() {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("half_width_kpc must be a finite positive number without overflow, got {hw}")
                })),
            )
                .into_response());
        }
        if !center_kpc
            .iter()
            .all(|&c| (c - hw).is_finite() && (c + hw).is_finite())
        {
            return Err((
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "center_kpc ± half_width_kpc overflows finite coordinates"
                })),
            )
                .into_response());
        }
    }
    for &(label, opt_bs) in box_sizes {
        if let Some(bs) = opt_bs {
            if !bs.is_finite() || bs <= 0.0 || !(bs * 2.0).is_finite() {
                return Err((
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("{label} must be a finite positive number without overflow, got {bs}")
                    })),
                )
                    .into_response());
            }
        }
    }
    Ok(())
}

fn try_acquire_volume_permit(
    state: &AppState,
) -> Result<tokio::sync::OwnedSemaphorePermit, Response> {
    Arc::clone(&state.volume_voxelize_sem)
        .try_acquire_owned()
        .map_err(|_| {
            let mut headers = HeaderMap::new();
            headers.insert(header::RETRY_AFTER, HeaderValue::from_static("1"));
            (
                StatusCode::TOO_MANY_REQUESTS,
                headers,
                Json(serde_json::json!({
                    "error": "Too many concurrent 3D volume voxelization requests in flight; retry shortly"
                })),
            )
                .into_response()
        })
}

async fn execute_volume_request(state: AppState, req: VolumeApiRequest) -> Response {
    if let Err(resp) = validate_volume_spatial_params(
        req.center_kpc,
        req.redshift,
        req.half_width_kpc,
        &[("box_size", req.box_size)],
    ) {
        return resp;
    }

    let encoding = req.encoding.to_ascii_lowercase();
    if !matches!(encoding.as_str(), "f32" | "u8" | "json") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported encoding '{}'. Supported: f32, u8, json",
                    crate::api_helpers::truncate_error_value(&req.encoding, 64)
                )
            })),
        )
            .into_response();
    }

    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown volume field '{}'. Supported: nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, SB_<line_id> (e.g. SB_Ha_6563, SB_OVII_21.6, SB_FeXXV_1.85)",
                    crate::api_helpers::truncate_error_value(&req.field, 64)
                )
            })),
        )
            .into_response();
    };
    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let dep_name = req.deposition.as_deref().unwrap_or("fast");
    let Some(deposition) = Deposition::from_name(dep_name) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported deposition '{}' (fast, exact_cubic, exact_wendland)",
                    crate::api_helpers::truncate_error_value(dep_name, 64)
                )
            })),
        )
            .into_response();
    };

    let stretch_mode = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    let requested_res = match validate_cube_resolution(
        "resolution",
        req.resolution,
        MAX_VOLUME_RESOLUTION,
        4,
        MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * 4,
    ) {
        Ok(r) => r,
        Err(resp) => return resp,
    };

    // Optional remote HF volume fetch when explicitly requested.
    // Hosted HF cubes are precomputed LE f32 cubes with fast deposition, manifest stretch and
    // default full-box halo-centered geometry (center [0,0,0], default half_width/box_size/redshift).
    // Bypassing any of these parameters falls back to local voxelization.
    // Hosted ion cubes hold Trident's HM2012 table, which no request can name: naming a model
    // voxelizes cells, naming none still gets the hosted cube with its own model in the reply.
    let is_ion = matches!(field, VolumeField::Ion(_));
    let model_named = req.model.as_deref().is_some_and(|m| !m.trim().is_empty());
    let hosted_cube_matches_model = !is_ion || !model_named;
    let is_default_geometry = req.center_kpc.iter().all(|v| v.abs() <= 1e-9)
        && req.half_width_kpc.is_none()
        && req.box_size.is_none()
        && req.redshift.is_none();
    if req.remote_hf.unwrap_or(false)
        && deposition == Deposition::Fast
        && hosted_cube_matches_model
        && encoding == "f32"
        && stretch_mode == StretchMode::Manifest
        && is_default_geometry
    {
        let field_key = req.field.trim();
        if let Some(oid) = req
            .object_id
            .as_deref()
            .map(str::trim)
            .filter(|s| is_safe_remote_volume_segment(s) && is_safe_remote_volume_segment(field_key))
        {
            let rel = format!("volumes/{oid}_{field_key}.bin");
            if let Some(bytes) = try_fetch_remote_hf_bytes(
                &state,
                req.scale.as_deref(),
                &rel,
                crate::routes_hosted::MAX_HOSTED_VOLUME_ASSET_BYTES,
            )
            .await
            {
                let expected_bytes = requested_res
                    .checked_mul(requested_res)
                    .and_then(|n2| n2.checked_mul(requested_res))
                    .and_then(|n3| n3.checked_mul(4));
                if expected_bytes == Some(bytes.len()) {
                    let mut min_val = f32::INFINITY;
                    let mut max_val = f32::NEG_INFINITY;
                    for &chunk in bytes.as_chunks::<4>().0 {
                        let v = f32::from_le_bytes(chunk);
                        if v.is_finite() {
                            if v < min_val {
                                min_val = v;
                            }
                            if v > max_val {
                                max_val = v;
                            }
                        }
                    }
                    if !min_val.is_finite() || !max_val.is_finite() {
                        min_val = 0.0;
                        max_val = 1.0;
                    }
                    let inferred_scale = req
                        .scale
                        .as_deref()
                        .map(|s| s.trim().to_ascii_uppercase())
                        .filter(|s| !s.is_empty())
                        .unwrap_or_else(|| {
                            let low = oid.to_ascii_lowercase();
                            if low.starts_with("ism") {
                                "ISM".to_string()
                            } else if low.starts_with("icm") || low.contains("cluster") {
                                "ICM".to_string()
                            } else if low.starts_with("igm") || low.contains("web") {
                                "IGM".to_string()
                            } else {
                                "CGM".to_string()
                            }
                        });
                    let box_size_kpc = match inferred_scale.as_str() {
                        "ISM" => 1.0_f64,
                        "ICM" => 3600.0_f64,
                        "IGM" => 25_000.0_f64,
                        _ => 550.0_f64,
                    };

                    let mut headers = HeaderMap::new();
                    headers.insert(
                        header::CONTENT_TYPE,
                        HeaderValue::from_static("application/octet-stream"),
                    );
                    headers.insert("x-cgs-dtype", HeaderValue::from_static("f32"));
                    headers.insert("x-cgs-stretch", HeaderValue::from_static("manifest"));
                    headers.insert("x-cgs-deposition", HeaderValue::from_static("fast"));
                    headers.insert("x-cgs-source", HeaderValue::from_static("hf-remote"));
                    if is_ion && field != VolumeField::Ion(cgs_core::ionization::IonId::HI) {
                        headers.insert("x-cgs-ionization-model", HeaderValue::from_static(HOSTED_ION_CUBE_MODEL));
                    }
                    let _ = HeaderValue::from_str(&requested_res.to_string())
                        .map(|v| headers.insert("x-cgs-resolution", v));
                    let _ = HeaderValue::from_str(&min_val.to_string())
                        .map(|v| headers.insert("x-cgs-min", v));
                    let _ = HeaderValue::from_str(&max_val.to_string())
                        .map(|v| headers.insert("x-cgs-max", v));
                    let _ = HeaderValue::from_str(&format!("{min_val:.6}"))
                        .map(|v| headers.insert("x-cgs-z1", v));
                    let _ = HeaderValue::from_str(&format!("{max_val:.6}"))
                        .map(|v| headers.insert("x-cgs-z2", v));
                    let _ = HeaderValue::from_str(field.units())
                        .map(|v| headers.insert("x-cgs-units", v));
                    let _ = HeaderValue::from_str(&format!("{box_size_kpc:.6}"))
                        .map(|v| headers.insert("x-cgs-box-size-kpc", v));
                    let _ = HeaderValue::from_str(oid)
                        .map(|v| headers.insert("x-cgs-object-id", v));
                    if let Some(sc) = req.scale.as_deref().filter(|s| !s.trim().is_empty()) {
                        let _ = HeaderValue::from_str(sc.trim())
                            .map(|v| headers.insert("x-cgs-scale", v));
                    }
                    if let Some(spec) = field.emission_line_spec() {
                        let _ = HeaderValue::from_str(spec.id)
                            .map(|v| headers.insert("x-cgs-line-id", v));
                        let _ = HeaderValue::from_str(&spec.sb_min.to_string())
                            .map(|v| headers.insert("x-cgs-sb-min", v));
                        let _ = HeaderValue::from_str(&spec.sb_max.to_string())
                            .map(|v| headers.insert("x-cgs-sb-max", v));
                    }
                    return (StatusCode::OK, headers, bytes).into_response();
                }
            }
        }
    }

    let object_id_tag = req.object_id.clone();
    let scale_tag = req.scale.clone();

    let (loaded, source) = match resolve_drawable(
        &state,
        Some(field),
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let raw_box_size = loaded.snapshot.meta.view_extent_kpc();
    let box_size_kpc = if raw_box_size.is_finite() && raw_box_size > 0.0 {
        raw_box_size
    } else {
        1.0
    };
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (box_size_kpc * 0.5).max(1e-3));

    let vreq = VolumeRequest {
        center_kpc: req.center_kpc,
        half_width_kpc,
        resolution: requested_res,
        field,
        redshift: req.redshift,
        model,
    };
    let hi_source = loaded.snapshot.hi_source();
    let cold_phase = loaded.snapshot.cold_phase();
    let sfr_estimate = field.sfr_estimate(&loaded.snapshot);
    let counters = state.counters.clone();

    let permit = match try_acquire_volume_permit(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let enc = encoding.clone();
    // Stretch limits and quantization are O(N log N) on up to 256^3 voxels, so they
    // stay on the blocking pool with the voxelizer.
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        if matches!(deposition, Deposition::Exact(_)) {
            let evals = cgs_core::volume::estimate_exact_cube_evals(&loaded.snapshot, &vreq);
            cgs_core::sph_deposit::check_exact_3d_budget(
                evals,
                cgs_core::sph_deposit::DEFAULT_EXACT_3D_EVAL_BUDGET,
            )?;
        }
        let mut cube = voxelize_cube_raw_with(&loaded.snapshot, &loaded.index, &vreq, deposition);
        cube.elapsed_ms = finite_nonneg_f64(cube.elapsed_ms);
        counters.set_last_voxelize_ms(cube.elapsed_ms);
        counters.add_voxelizations(1);
        let (safe_min, safe_max) = finite_pair_f32(cube.min_val, cube.max_val);
        cube.min_val = safe_min;
        cube.max_val = safe_max;
        let (raw_z1, raw_z2) = compute_stretch_limits(
            &cube.data,
            stretch_mode,
            Some((cube.min_val, cube.max_val)),
        );
        let (z1, z2) = finite_pair_f32(raw_z1, raw_z2);
        let body = match enc.as_str() {
            // JSON is metadata only (`data` is skip_serializing), so it needs no body here.
            "json" => Vec::new(),
            "u8" if stretch_mode == StretchMode::Manifest => cube.to_u8_quantized(),
            // Limits are already known; to_u8_stretched would compute them again.
            // Reserve 0 for empty (NaN) voxels so void does not collide with finite min_val.
            "u8" => quantize_with_stretch(&cube.data, stretch_mode, z1, z2, true),
            _ => {
                // Fill empty NaN voxels only after stretch limits have been computed.
                let is_emission = matches!(cube.field, VolumeField::SbLine(_));
                let fill = if is_emission { 0.0 } else { cube.min_val };
                for v in &mut cube.data {
                    if !v.is_finite() {
                        *v = fill;
                    }
                }
                if is_emission && cube.min_val > 0.0 {
                    cube.min_val = 0.0;
                }
                cube.to_f32_le_bytes()
            }
        };
        Ok::<_, String>((cube, z1, z2, body))
    })
    .await;

    let (cube, z1, z2, body) = match res {
        Ok(Ok(c)) => c,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response()
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Voxelizer worker failed: {e}") })),
            )
                .into_response()
        }
    };

    if encoding == "json" {
        let mut headers = HeaderMap::new();
        let effective_model = if matches!(cube.field, VolumeField::SbLine(_)) {
            IonizationModel::Cloudy17Fg11
        } else {
            model
        };
        headers.insert(
            "x-cgs-stretch",
            HeaderValue::from_static(stretch_mode.as_str()),
        );
        headers.insert("x-cgs-deposition", HeaderValue::from_static(deposition.name()));
        let _ = HeaderValue::from_str(&format!("{z1:.6}")).map(|v| headers.insert("x-cgs-z1", v));
        let _ = HeaderValue::from_str(&format!("{z2:.6}")).map(|v| headers.insert("x-cgs-z2", v));
        insert_ionization_headers(&mut headers, effective_model, hi_source, Some(&cold_phase));
        insert_sfr_estimate(&mut headers, sfr_estimate);
        if let Some(ref warn) = cube.uvb_warning {
            let _ = HeaderValue::from_str(warn).map(|v| headers.insert("x-cgs-uvb-warning", v));
        }
        return (StatusCode::OK, headers, Json(WithSfrEstimate { reply: cube, sfr_estimate })).into_response();
    }

    let mut headers = HeaderMap::new();
    let effective_model = if matches!(cube.field, VolumeField::SbLine(_)) {
        IonizationModel::Cloudy17Fg11
    } else {
        model
    };
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(stretch_mode.as_str()),
    );
    let _ = HeaderValue::from_str(&format!("{z1:.6}")).map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{z2:.6}")).map(|v| headers.insert("x-cgs-z2", v));
    let _ = HeaderValue::from_str(&cube.resolution.to_string())
        .map(|v| headers.insert("x-cgs-resolution", v));
    let _ = HeaderValue::from_str(&cube.min_val.to_string())
        .map(|v| headers.insert("x-cgs-min", v));
    let _ = HeaderValue::from_str(&cube.max_val.to_string())
        .map(|v| headers.insert("x-cgs-max", v));
    let _ = HeaderValue::from_str(&cube.units).map(|v| headers.insert("x-cgs-units", v));
    let _ = HeaderValue::from_str(&format!("{:.3}", cube.elapsed_ms))
        .map(|v| headers.insert("x-cgs-elapsed-ms", v));
    let _ = HeaderValue::from_str(&cube.active_cells_used.to_string())
        .map(|v| headers.insert("x-cgs-active-cells", v));
    let _ = HeaderValue::from_str(&source).map(|v| headers.insert("x-cgs-source", v));
    headers.insert("x-cgs-deposition", HeaderValue::from_static(deposition.name()));
    insert_ionization_headers(&mut headers, effective_model, hi_source, Some(&cold_phase));
    insert_sfr_estimate(&mut headers, sfr_estimate);
    if let Some(ref warn) = cube.uvb_warning {
        let _ = HeaderValue::from_str(warn).map(|v| headers.insert("x-cgs-uvb-warning", v));
    }
    let _ = HeaderValue::from_str(&format!("{box_size_kpc:.6}"))
        .map(|v| headers.insert("x-cgs-box-size-kpc", v));
    if let Some(oid) = object_id_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(oid).map(|v| headers.insert("x-cgs-object-id", v));
    }
    if let Some(sc) = scale_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(sc).map(|v| headers.insert("x-cgs-scale", v));
    }
    if let Some(spec) = cube.field.emission_line_spec() {
        let _ = HeaderValue::from_str(spec.id).map(|v| headers.insert("x-cgs-line-id", v));
        let _ = HeaderValue::from_str(&spec.sb_min.to_string())
            .map(|v| headers.insert("x-cgs-sb-min", v));
        let _ = HeaderValue::from_str(&spec.sb_max.to_string())
            .map(|v| headers.insert("x-cgs-sb-max", v));
        if encoding != "u8" {
            let _ = HeaderValue::from_str(&format!(
                "{}",
                cgs_core::volume::EMISSIVITY_F32_REF_DEX
            ))
            .map(|v| headers.insert("x-cgs-eps-ref", v));
        }
    }

    let dtype = if encoding == "u8" { "u8" } else { "f32" };
    headers.insert("x-cgs-dtype", HeaderValue::from_static(dtype));

    (StatusCode::OK, headers, body).into_response()
}

/// [`resolve_snapshot_for_request`], and also an opened FITS cube: it can be drawn, though it is no gas to compute with.
/// `field` is refused when the snapshot does not hold it.
async fn resolve_drawable(
    state: &AppState,
    field: Option<VolumeField>,
    object_id: Option<String>,
    scale: Option<String>,
    suite: Option<String>,
    box_size: Option<f64>,
) -> Result<(Arc<LoadedSnapshot>, String), Box<Response>> {
    let opened = state.loaded.read().ok().and_then(|g| g.clone());
    let found = match opened {
        Some(loaded) if object_id.as_deref().is_none_or(|s| s.trim().is_empty()) => (loaded, "rust-loaded".to_string()),
        _ => resolve_snapshot_for_request(state, object_id, scale, suite, box_size).await?,
    };
    if let Some(field) = field {
        crate::api_helpers::need_field(&found.0.snapshot, field).map_err(|e| Box::new(e.into_response()))?;
    }
    Ok(found)
}

pub(crate) async fn volume_voxelize_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeApiRequest>,
) -> Response {
    execute_volume_request(state, req).await
}

pub(crate) async fn volume_post_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeApiRequest>,
) -> Response {
    execute_volume_request(state, req).await
}

pub(crate) async fn volume_get_handler(
    State(state): State<AppState>,
    Query(q): Query<VolumeQueryRequest>,
) -> Response {
    let req = VolumeApiRequest {
        center_kpc: [q.cx, q.cy, q.cz],
        half_width_kpc: q.half_width_kpc,
        resolution: q.resolution,
        field: q.field,
        redshift: q.redshift,
        encoding: q.encoding,
        object_id: q.object_id,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        remote_hf: q.remote_hf,
        stretch: q.stretch,
        deposition: q.deposition,
        model: q.model,
    };
    execute_volume_request(state, req).await
}

#[derive(Debug, Deserialize)]
pub struct VolumeCompareRequest {
    #[serde(default = "default_field")]
    pub field_a: String,
    #[serde(default)]
    pub field_b: Option<String>,
    #[serde(default)]
    pub object_id_a: Option<String>,
    #[serde(default)]
    pub scale_a: Option<String>,
    #[serde(default)]
    pub suite_a: Option<String>,
    #[serde(default)]
    pub box_size_a: Option<f64>,
    #[serde(default)]
    pub object_id_b: Option<String>,
    #[serde(default)]
    pub scale_b: Option<String>,
    #[serde(default)]
    pub suite_b: Option<String>,
    #[serde(default)]
    pub box_size_b: Option<f64>,
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_compare_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub stretch: Option<String>,
    #[serde(default = "default_compare_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub include_quantized: bool,
    #[serde(default)]
    pub compute_shift_2d: bool,
    /// CLOUDY grid for ion fields of both cubes.
    #[serde(default)]
    pub model: Option<String>,
}

fn default_compare_resolution() -> usize {
    32
}

fn default_compare_encoding() -> String {
    "json".into()
}

#[derive(Debug, Serialize)]
pub struct VolumeCompareResponse {
    pub mode: String,
    pub stretch: String,
    pub field_a: String,
    pub field_b: String,
    pub units_a: String,
    pub units_b: String,
    pub same_units: bool,
    pub resolution: usize,
    pub lo_shared: f32,
    pub hi_shared: f32,
    pub lo_a: f32,
    pub hi_a: f32,
    pub lo_b: f32,
    pub hi_b: f32,
    pub delta_min: f32,
    pub delta_max: f32,
    pub delta_abs_max: f32,
    pub delta_median: f32,
    pub delta_mad: f32,
    pub sigma_mad: f32,
    pub overlap_voxels: usize,
    pub non_overlap_voxels: usize,
    pub empty_both_voxels: usize,
    pub elapsed_ms: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub shift_2d: Option<SubpixelShift2D>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_a_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_b_b64: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_delta_b64: Option<String>,
}

fn project_z_mean_2d(cube: &[f32], n: usize) -> Vec<f32> {
    let Some(n2) = n.checked_mul(n) else {
        return Vec::new();
    };
    let Some(n3) = n2.checked_mul(n) else {
        return Vec::new();
    };
    let mut out = vec![f32::NAN; n2];
    if n == 0 || cube.len() < n3 {
        return out;
    }
    for iy in 0..n {
        for ix in 0..n {
            let mut sum = 0.0_f64;
            let mut cnt = 0usize;
            for iz in 0..n {
                if let Some(&v) = cube.get(ix + n * (iy + n * iz)) {
                    if v.is_finite() {
                        sum += v as f64;
                        cnt += 1;
                    }
                }
            }
            if cnt > 0 {
                let mean = (sum / (cnt as f64)) as f32;
                if mean.is_finite() {
                    out[iy * n + ix] = mean;
                }
            }
        }
    }
    out
}

pub(crate) async fn volume_compare_handler(
    State(state): State<AppState>,
    Json(req): Json<VolumeCompareRequest>,
) -> Response {
    let t0 = Instant::now();
    if let Err(resp) = validate_volume_spatial_params(
        req.center_kpc,
        req.redshift,
        req.half_width_kpc,
        &[("box_size_a", req.box_size_a), ("box_size_b", req.box_size_b)],
    ) {
        return resp;
    }
    let encoding = req.encoding.to_ascii_lowercase();
    if !matches!(encoding.as_str(), "json" | "u8" | "f32") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported encoding '{}'. Supported: json, u8, f32",
                    crate::api_helpers::truncate_error_value(&req.encoding, 64)
                )
            })),
        )
            .into_response();
    }
    let Some(field_a) = VolumeField::from_name(&req.field_a) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown field_a '{}'",
                    crate::api_helpers::truncate_error_value(&req.field_a, 64)
                )
            })),
        )
            .into_response();
    };
    let field_b_raw = req.field_b.as_deref().unwrap_or(&req.field_a);
    let Some(field_b) = VolumeField::from_name(field_b_raw) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown field_b '{}'",
                    crate::api_helpers::truncate_error_value(field_b_raw, 64)
                )
            })),
        )
            .into_response();
    };
    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let mode = req
        .mode
        .as_deref()
        .and_then(CompareMode::from_name)
        .unwrap_or(CompareMode::Diff);
    let stretch = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::ZScale);

    let (loaded_a, _) = match resolve_drawable(
        &state,
        Some(field_a),
        req.object_id_a,
        req.scale_a,
        req.suite_a,
        req.box_size_a,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let loaded_b = if req
        .object_id_b
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .is_some()
    {
        match resolve_drawable(
            &state,
            Some(field_b),
            req.object_id_b,
            req.scale_b,
            req.suite_b,
            req.box_size_b,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else {
        if let Err(e) = crate::api_helpers::need_field(&loaded_a.snapshot, field_b) {
            return e.into_response();
        }
        Arc::clone(&loaded_a)
    };

    let resolution = match validate_cube_resolution(
        "resolution",
        req.resolution,
        MAX_COMPARE_RESOLUTION,
        4,
        MAX_COMPARE_RESOLUTION * MAX_COMPARE_RESOLUTION * MAX_COMPARE_RESOLUTION * 4,
    ) {
        Ok(r) => r,
        Err(resp) => return resp,
    };
    let raw_box_a = loaded_a.snapshot.meta.view_extent_kpc();
    let safe_box_a = if raw_box_a.is_finite() && raw_box_a > 0.0 {
        raw_box_a
    } else {
        1.0
    };
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (safe_box_a * 0.5).max(1e-3));
    let center_kpc = req.center_kpc;
    let redshift = req.redshift;
    let include_quantized = req.include_quantized;
    let sfr_estimate = field_a.sfr_estimate(&loaded_a.snapshot).or_else(|| field_b.sfr_estimate(&loaded_b.snapshot));
    let compute_shift_2d = req.compute_shift_2d;

    let permit = match try_acquire_volume_permit(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let encoding_worker = encoding.clone();
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let req_a = VolumeRequest {
            center_kpc,
            half_width_kpc,
            resolution,
            field: field_a,
            redshift,
            model,
        };
        let req_b = VolumeRequest {
            center_kpc,
            half_width_kpc,
            resolution,
            field: field_b,
            redshift,
            model,
        };
        let cube_a = voxelize_cube_raw(&loaded_a.snapshot, &loaded_a.index, &req_a);
        let cube_b = voxelize_cube_raw(&loaded_b.snapshot, &loaded_b.index, &req_b);
        let unit_a = CompareUnitFamily::from_volume_field(field_a);
        let unit_b = CompareUnitFamily::from_volume_field(field_b);
        let cmp = compare_cubes_with_units(
            &cube_a.data,
            &cube_b.data,
            resolution,
            mode,
            stretch,
            unit_a,
            unit_b,
        )?;
        let shift_2d = if compute_shift_2d {
            let proj_a = project_z_mean_2d(&cube_a.data, resolution);
            let proj_b = project_z_mean_2d(&cube_b.data, resolution);
            estimate_subpixel_shift_2d(&proj_a, &proj_b, resolution, resolution).ok()
        } else {
            None
        };
        // Offload multi-MB f32 byte conversion and Base64 encoding to the blocking worker
        let f32_bytes = if encoding_worker == "f32" {
            Some(cmp.to_f32_le_bytes())
        } else {
            None
        };
        let quantized_b64 = if encoding_worker != "u8" && encoding_worker != "f32" && include_quantized
        {
            Some((
                encode_base64(&cmp.quantized_a),
                encode_base64(&cmp.quantized_b),
                encode_base64(&cmp.quantized_delta),
            ))
        } else {
            None
        };
        Ok::<_, String>((cmp, shift_2d, f32_bytes, quantized_b64))
    })
    .await;

    let (cmp, shift_2d, f32_bytes, quantized_b64) = match res {
        Ok(Ok(v)) => v,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response()
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Compare worker failed: {e}") })),
            )
                .into_response()
        }
    };

    let elapsed_ms = finite_nonneg_f64(t0.elapsed().as_secs_f64() * 1000.0);
    let (lo_shared, hi_shared) = finite_pair_f32(cmp.lo_shared, cmp.hi_shared);
    let (lo_a, hi_a) = finite_pair_f32(cmp.lo_a, cmp.hi_a);
    let (lo_b, hi_b) = finite_pair_f32(cmp.lo_b, cmp.hi_b);
    let delta_min = finite_f32_or(cmp.delta_min, 0.0);
    let delta_max = finite_f32_or(cmp.delta_max, 0.0);
    let delta_abs_max = finite_nonneg_f32(cmp.delta_abs_max);
    let delta_median = finite_f32_or(cmp.delta_median, 0.0);
    let delta_mad = finite_nonneg_f32(cmp.delta_mad);
    let sigma_mad = finite_nonneg_f32(cmp.sigma_mad);
    let shift_2d = shift_2d.filter(|s| {
        s.dx.is_finite() && s.dy.is_finite() && s.peak_correlation.is_finite()
    });
    let mut headers = HeaderMap::new();
    headers.insert(
        "x-cgs-compare-mode",
        HeaderValue::from_static(cmp.mode.as_str()),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(cmp.stretch.as_str()),
    );
    headers.insert(
        "x-cgs-same-units",
        HeaderValue::from_static(if cmp.same_units { "true" } else { "false" }),
    );
    let _ = HeaderValue::from_str(&format!("{lo_shared:.6}"))
        .map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{hi_shared:.6}"))
        .map(|v| headers.insert("x-cgs-z2", v));
    let _ = HeaderValue::from_str(&format!("{delta_min:.6}"))
        .map(|v| headers.insert("x-cgs-delta-min", v));
    let _ = HeaderValue::from_str(&format!("{delta_max:.6}"))
        .map(|v| headers.insert("x-cgs-delta-max", v));
    let _ = HeaderValue::from_str(&format!("{sigma_mad:.6}"))
        .map(|v| headers.insert("x-cgs-sigma-mad", v));
    insert_sfr_estimate(&mut headers, sfr_estimate);

    if encoding == "u8" {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert("x-cgs-dtype", HeaderValue::from_static("u8"));
        return (StatusCode::OK, headers, cmp.quantized_delta).into_response();
    }
    if encoding == "f32" {
        headers.insert(
            header::CONTENT_TYPE,
            HeaderValue::from_static("application/octet-stream"),
        );
        headers.insert("x-cgs-dtype", HeaderValue::from_static("f32"));
        return (StatusCode::OK, headers, f32_bytes.unwrap_or_default()).into_response();
    }

    let (quantized_a_b64, quantized_b_b64, quantized_delta_b64) = match quantized_b64 {
        Some((a, b, d)) => (Some(a), Some(b), Some(d)),
        None => (None, None, None),
    };
    let payload = VolumeCompareResponse {
        mode: cmp.mode.as_str().to_string(),
        stretch: cmp.stretch.as_str().to_string(),
        field_a: field_a.canonical_name(),
        field_b: field_b.canonical_name(),
        units_a: field_a.units().to_string(),
        units_b: field_b.units().to_string(),
        same_units: cmp.same_units,
        resolution: cmp.resolution,
        lo_shared,
        hi_shared,
        lo_a,
        hi_a,
        lo_b,
        hi_b,
        delta_min,
        delta_max,
        delta_abs_max,
        delta_median,
        delta_mad,
        sigma_mad,
        overlap_voxels: cmp.overlap_voxels,
        non_overlap_voxels: cmp.non_overlap_voxels,
        empty_both_voxels: cmp.empty_both_voxels,
        elapsed_ms,
        shift_2d,
        quantized_a_b64,
        quantized_b_b64,
        quantized_delta_b64,
    };
    (StatusCode::OK, headers, Json(WithSfrEstimate { reply: payload, sfr_estimate })).into_response()
}

#[derive(Debug, Deserialize)]
pub struct MultilevelVolumeApiRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    /// Field name: `nH`, `T`, `Z`, `Pth`, `K`, `EM`, `tcool`, `Mach`, `HI`..`OVIII`, `SB_<line_id>`, or `stars_gri`.
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Output encoding: `"u8"` / `"raymarch"` (default binary `[L0|L1|L2]`) or `"json"` (metadata only).
    #[serde(default = "default_multilevel_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default)]
    pub stretch: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct MultilevelVolumeQueryRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default = "default_resolution")]
    pub resolution: usize,
    #[serde(default)]
    pub cx: f64,
    #[serde(default)]
    pub cy: f64,
    #[serde(default)]
    pub cz: f64,
    #[serde(default)]
    pub half_width_kpc: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default = "default_multilevel_encoding")]
    pub encoding: String,
    #[serde(default)]
    pub stretch: Option<String>,
    /// CLOUDY grid for ion fields (`c23-fg20` default, `c17-fg11`, or an alias).
    #[serde(default)]
    pub model: Option<String>,
}

fn default_multilevel_encoding() -> String {
    "u8".into()
}

async fn execute_multilevel_volume_request(
    state: AppState,
    req: MultilevelVolumeApiRequest,
) -> Response {
    if let Err(resp) = validate_volume_spatial_params(
        req.center_kpc,
        req.redshift,
        req.half_width_kpc,
        &[("box_size", req.box_size)],
    ) {
        return resp;
    }

    let encoding = req.encoding.to_ascii_lowercase();
    if !matches!(encoding.as_str(), "u8" | "raymarch" | "rgba8" | "json") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported encoding '{}'. Supported: u8, raymarch, rgba8, json",
                    crate::api_helpers::truncate_error_value(&req.encoding, 64)
                )
            })),
        )
            .into_response();
    }

    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown multilevel volume field '{}'. Supported: nH, T, Z, Pth, K, EM, tcool, Mach, HI..FeXVII, SB_<line_id>, stars_gri",
                    crate::api_helpers::truncate_error_value(&req.field, 64)
                )
            })),
        )
            .into_response();
    };
    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let ml_bytes_per_voxel = if field == VolumeField::StarsGri { 20 } else { 5 };
    let resolution = match validate_cube_resolution(
        "resolution",
        req.resolution,
        MAX_VOLUME_RESOLUTION,
        ml_bytes_per_voxel,
        MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * 20,
    ) {
        Ok(r) => r,
        Err(resp) => return resp,
    };

    let object_id_tag = req.object_id.clone();
    let scale_tag = req.scale.clone();

    let (loaded, source) = match resolve_drawable(
        &state,
        Some(field),
        req.object_id,
        req.scale,
        req.suite,
        req.box_size,
    )
    .await
    {
        Ok(v) => v,
        Err(resp) => return *resp,
    };

    let loaded = if field == VolumeField::StarsGri {
        match crate::star_hsml::ensure(&state, loaded).await {
            Ok(l) => l,
            Err(resp) => return *resp,
        }
    } else {
        loaded
    };

    let raw_box_size = loaded.snapshot.meta.view_extent_kpc();
    let box_size_kpc = if raw_box_size.is_finite() && raw_box_size > 0.0 {
        raw_box_size
    } else {
        1.0
    };
    let half_width_kpc = req
        .half_width_kpc
        .filter(|h| h.is_finite() && *h > 0.0)
        .unwrap_or_else(|| (box_size_kpc * 0.5).max(1e-3));

    let ml_req = MultilevelVolumeRequest {
        center_kpc: req.center_kpc,
        half_width_kpc,
        resolution,
        field,
        redshift: req.redshift,
        model,
    };
    let hi_source = loaded.snapshot.hi_source();
    let cold_phase = loaded.snapshot.cold_phase();
    let sfr_estimate = field.sfr_estimate(&loaded.snapshot);
    let raw_effective_z = req.redshift.unwrap_or(loaded.snapshot.meta.redshift);
    let effective_z = if raw_effective_z.is_finite() && raw_effective_z >= 0.0 {
        raw_effective_z
    } else {
        0.0
    };
    let effective_ml_model = if matches!(field, VolumeField::SbLine(_)) {
        IonizationModel::Cloudy17Fg11
    } else {
        model
    };
    let ml_uvb_warning = if matches!(field, VolumeField::SbLine(_)) {
        cgs_core::emissivity::sb_line_warning(effective_z, model)
    } else {
        None
    };
    let stretch_mode = req
        .stretch
        .as_deref()
        .and_then(StretchMode::from_name)
        .unwrap_or(StretchMode::Manifest);
    // `voxelize_multilevel_with_stretch` uses manifest/fixed quantization for `StarsGri`
    // and linear velocity components (`vx`/`vy`/`vz`/`Ksz`), so report `manifest` rather
    // than echoing an unapplied stretch mode.
    let effective_stretch = if field == VolumeField::StarsGri || field.is_linear_velocity() {
        StretchMode::Manifest
    } else {
        stretch_mode
    };
    let counters = state.counters.clone();

    let permit = match try_acquire_volume_permit(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let want_binary = encoding != "json";
    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let mut mv = voxelize_multilevel_with_stretch(
            &loaded.snapshot,
            &loaded.index,
            &ml_req,
            None,
            None,
            effective_stretch,
        );
        let (safe_lo, safe_hi) = finite_pair_f32(mv.lo, mv.hi);
        mv.lo = safe_lo;
        mv.hi = safe_hi;
        mv.elapsed_ms = finite_nonneg_f64(mv.elapsed_ms);
        for l in &mut mv.levels {
            let (llo, lhi) = finite_pair_f32(l.lo, l.hi);
            l.lo = llo;
            l.hi = lhi;
            l.half_width_kpc = finite_nonneg_f64(l.half_width_kpc);
            l.voxel_kpc = finite_nonneg_f64(l.voxel_kpc);
        }
        counters.set_last_voxelize_ms(mv.elapsed_ms);
        counters.add_voxelizations(1);
        let body = if want_binary {
            Some(mv.take_concatenated_bytes())
        } else {
            None
        };
        (mv, body)
    })
    .await;

    let (mv, body_opt) = match res {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Multilevel voxelizer worker failed: {e}") })),
            )
                .into_response()
        }
    };

    if encoding == "json" {
        let mut headers = HeaderMap::new();
        headers.insert(
            "x-cgs-stretch",
            HeaderValue::from_static(effective_stretch.as_str()),
        );
        let _ =
            HeaderValue::from_str(&format!("{:.6}", mv.lo)).map(|v| headers.insert("x-cgs-z1", v));
        let _ =
            HeaderValue::from_str(&format!("{:.6}", mv.hi)).map(|v| headers.insert("x-cgs-z2", v));
        insert_ionization_headers(&mut headers, effective_ml_model, hi_source, Some(&cold_phase));
        insert_sfr_estimate(&mut headers, sfr_estimate);
        if let Some(ref warn) = ml_uvb_warning {
            let _ = HeaderValue::from_str(warn).map(|v| headers.insert("x-cgs-uvb-warning", v));
        }
        return (StatusCode::OK, headers, Json(WithSfrEstimate { reply: mv, sfr_estimate })).into_response();
    }

    let mut headers = HeaderMap::new();
    headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("application/octet-stream"),
    );
    headers.insert(
        "x-cgs-stretch",
        HeaderValue::from_static(effective_stretch.as_str()),
    );
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.lo)).map(|v| headers.insert("x-cgs-z1", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.hi)).map(|v| headers.insert("x-cgs-z2", v));
    let (format_tag, dtype_tag) = if mv.channels == 4 {
        ("raymarch-multilevel-rgba8", "rgba8")
    } else {
        ("raymarch-multilevel-u8", "u8")
    };
    headers.insert("x-cgs-format", HeaderValue::from_static(format_tag));
    headers.insert("x-cgs-dtype", HeaderValue::from_static(dtype_tag));
    headers.insert(
        "x-cgs-quantization",
        HeaderValue::from_static("0=empty,1..255=log10[lo,hi]"),
    );
    let _ = HeaderValue::from_str(&mv.channels.to_string())
        .map(|v| headers.insert("x-cgs-channels", v));
    let _ = HeaderValue::from_str(&mv.levels.len().to_string())
        .map(|v| headers.insert("x-cgs-levels", v));
    let _ = HeaderValue::from_str(&mv.resolution.to_string())
        .map(|v| headers.insert("x-cgs-resolution", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.lo))
        .map(|v| headers.insert("x-cgs-lo", v));
    let _ = HeaderValue::from_str(&format!("{:.6}", mv.hi))
        .map(|v| headers.insert("x-cgs-hi", v));
    let _ = HeaderValue::from_str(&mv.field_name).map(|v| headers.insert("x-cgs-field", v));
    let _ = HeaderValue::from_str(&mv.units).map(|v| headers.insert("x-cgs-units", v));
    let _ = HeaderValue::from_str(&format!("{:.3}", mv.elapsed_ms))
        .map(|v| headers.insert("x-cgs-elapsed-ms", v));
    let _ = HeaderValue::from_str(&source).map(|v| headers.insert("x-cgs-source", v));
    insert_ionization_headers(&mut headers, effective_ml_model, hi_source, Some(&cold_phase));
    insert_sfr_estimate(&mut headers, sfr_estimate);
    if let Some(ref warn) = ml_uvb_warning {
        let _ = HeaderValue::from_str(warn).map(|v| headers.insert("x-cgs-uvb-warning", v));
    }
    let _ = HeaderValue::from_str(&format!("{box_size_kpc:.6}"))
        .map(|v| headers.insert("x-cgs-box-size-kpc", v));

    let half_widths_str = mv
        .levels
        .iter()
        .map(|l| format!("{:.6}", l.half_width_kpc))
        .collect::<Vec<_>>()
        .join(",");
    let _ = HeaderValue::from_str(&half_widths_str)
        .map(|v| headers.insert("x-cgs-half-widths-kpc", v));

    let level_ranges_str = mv
        .levels
        .iter()
        .map(|l| format!("{:.6},{:.6}", l.lo, l.hi))
        .collect::<Vec<_>>()
        .join(";");
    let _ = HeaderValue::from_str(&level_ranges_str)
        .map(|v| headers.insert("x-cgs-level-ranges", v));

    let active_cells_str = mv
        .levels
        .iter()
        .map(|l| l.active_cells_used.to_string())
        .collect::<Vec<_>>()
        .join(",");
    let _ = HeaderValue::from_str(&active_cells_str)
        .map(|v| headers.insert("x-cgs-active-cells", v));

    if let Some(oid) = object_id_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(oid).map(|v| headers.insert("x-cgs-object-id", v));
    }
    if let Some(sc) = scale_tag.as_deref().filter(|s| !s.trim().is_empty()) {
        let _ = HeaderValue::from_str(sc).map(|v| headers.insert("x-cgs-scale", v));
    }
    if let Some(spec) = mv.field.emission_line_spec() {
        let _ = HeaderValue::from_str(spec.id).map(|v| headers.insert("x-cgs-line-id", v));
        let _ = HeaderValue::from_str(&spec.sb_min.to_string())
            .map(|v| headers.insert("x-cgs-sb-min", v));
        let _ = HeaderValue::from_str(&spec.sb_max.to_string())
            .map(|v| headers.insert("x-cgs-sb-max", v));
    }

    let body = body_opt.unwrap_or_default();
    (StatusCode::OK, headers, body).into_response()
}

pub(crate) async fn volume_multilevel_post_handler(
    State(state): State<AppState>,
    Json(req): Json<MultilevelVolumeApiRequest>,
) -> Response {
    execute_multilevel_volume_request(state, req).await
}

pub(crate) async fn volume_multilevel_get_handler(
    State(state): State<AppState>,
    Query(q): Query<MultilevelVolumeQueryRequest>,
) -> Response {
    let req = MultilevelVolumeApiRequest {
        center_kpc: [q.cx, q.cy, q.cz],
        half_width_kpc: q.half_width_kpc,
        resolution: q.resolution,
        field: q.field,
        redshift: q.redshift,
        encoding: q.encoding,
        object_id: q.object_id,
        scale: q.scale,
        suite: q.suite,
        box_size: q.box_size,
        stretch: q.stretch,
        model: q.model,
    };
    execute_multilevel_volume_request(state, req).await
}

const BASE64_TABLE: &[u8; 64] =
    b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";

/// Zero-dependency RFC 4648 standard Base64 encoder for lossless `f32`/`u8` plane payloads.
pub(crate) fn encode_base64(input: &[u8]) -> String {
    if input.is_empty() {
        return String::new();
    }
    let mut out = String::with_capacity(input.len().div_ceil(3) * 4);
    let (chunks, rem) = input.as_chunks::<3>();
    for chunk in chunks {
        let n = ((chunk[0] as u32) << 16) | ((chunk[1] as u32) << 8) | (chunk[2] as u32);
        out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[((n >> 6) & 0x3f) as usize] as char);
        out.push(BASE64_TABLE[(n & 0x3f) as usize] as char);
    }
    match rem.len() {
        1 => {
            let n = (rem[0] as u32) << 16;
            out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push('=');
            out.push('=');
        }
        2 => {
            let n = ((rem[0] as u32) << 16) | ((rem[1] as u32) << 8);
            out.push(BASE64_TABLE[((n >> 18) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 12) & 0x3f) as usize] as char);
            out.push(BASE64_TABLE[((n >> 6) & 0x3f) as usize] as char);
            out.push('=');
        }
        _ => {}
    }
    out
}

/// Cached synthetic CGM Voronoi benchmark snapshot for instant `demo_voronoi: true` rendering
/// even before any local simulation file is loaded.
pub(crate) fn demo_voronoi_benchmark_snapshot() -> Arc<LoadedSnapshot> {
    static DEMO_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
    Arc::clone(DEMO_SNAP.get_or_init(|| {
        let snapshot = GasSnapshot::generate_synthetic_cgm(2048, 180_072);
        let index = SpatialIndex::build(&snapshot);
        Arc::new(LoadedSnapshot {
            snapshot,
            index,
            source: "demo-voronoi-cgm".to_string(),
            version: 0,
        })
    }))
}

fn demo_voronoi_origin_index() -> Arc<LocalVoronoiIndex> {
    static DEMO_IDX: OnceLock<Arc<LocalVoronoiIndex>> = OnceLock::new();
    Arc::clone(DEMO_IDX.get_or_init(|| {
        let snap = demo_voronoi_benchmark_snapshot();
        Arc::new(LocalVoronoiIndex::build(&snap.snapshot, [0.0, 0.0, 0.0], None))
    }))
}

fn default_superres_eye() -> [f64; 3] {
    [0.0, 0.0, 350.0]
}

fn default_superres_up() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}

fn default_superres_fov_deg() -> f64 {
    45.0
}

fn default_superres_ortho_half_height() -> f64 {
    220.0
}

fn default_superres_width() -> usize {
    256
}

fn default_superres_height() -> usize {
    256
}

fn default_superres_stride() -> usize {
    1
}

fn default_one_f64() -> f64 {
    1.0
}

fn default_clipmap_half_size_kpc() -> f64 {
    60.0
}

fn default_clipmap_dim() -> usize {
    64
}

fn vec3_is_finite(v: [f64; 3]) -> bool {
    v[0].is_finite() && v[1].is_finite() && v[2].is_finite()
}

/// Request payload for `POST /api/local-viz/superres`.
#[derive(Debug, Deserialize)]
pub struct LocalVizSuperresRequest {
    #[serde(default = "default_superres_eye", alias = "camera_pos")]
    pub eye_kpc: [f64; 3],
    #[serde(default, alias = "camera_target")]
    pub target_kpc: [f64; 3],
    #[serde(default = "default_superres_up", alias = "camera_up")]
    pub up: [f64; 3],
    #[serde(default = "default_superres_fov_deg")]
    pub fov_deg: f64,
    #[serde(default)]
    pub ortho: bool,
    #[serde(default = "default_superres_ortho_half_height")]
    pub ortho_half_height_kpc: f64,
    #[serde(default = "default_superres_width")]
    pub width: usize,
    #[serde(default = "default_superres_height")]
    pub height: usize,
    #[serde(default = "default_superres_stride")]
    pub stride: usize,
    #[serde(default)]
    pub depth_start_frac: f64,
    #[serde(default = "default_one_f64")]
    pub depth_end_frac: f64,
    #[serde(default = "default_field")]
    pub field: String,
    /// Optional render mode hint (`"projection"` or `"slice"`).
    #[serde(default)]
    pub mode: Option<String>,
    /// If `true`, renders a synthetic Voronoi benchmark halo even when no local snapshot is loaded.
    #[serde(default)]
    pub demo_voronoi: bool,
    /// Optional half-extent [kpc] around `target_kpc` for local Voronoi frustum culling.
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
    /// Optional client/tab identifier scoping camera-drag cancellation to a single viewer stream.
    #[serde(default)]
    pub client_id: Option<String>,
}

/// Compact JSON response for `POST /api/local-viz/superres` with base64 little-endian `f32` plane.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalVizSuperresResponse {
    pub width: usize,
    pub height: usize,
    pub stride: usize,
    pub vmin: f32,
    pub vmax: f32,
    pub sigma_clip_vmin: f32,
    pub sigma_clip_vmax: f32,
    pub cells_visited: u64,
    pub elapsed_ms: f64,
    pub seq: u64,
    pub field: String,
    pub values_b64: String,
}

/// `POST /api/local-viz/superres`: Native Rust Voronoi super-resolution frame renderer.
///
/// Atomically increments `AppState::superres_seq` so any superseded in-flight render
/// aborts within `< 5 ms` via `render_voronoi_frame`'s atomic cancellation token, and
/// executes all KD-tree / raytracing work on `tokio::task::spawn_blocking`.
pub(crate) async fn local_viz_superres_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Json(req): Json<LocalVizSuperresRequest>,
) -> Response {
    let t_req = Instant::now();
    // clients that accept raw bytes get the f32 plane without the 4/3 base64 inflation and JSON wrapping
    let want_binary = req_headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.to_ascii_lowercase().contains("application/octet-stream"));

    let Some(mut voronoi_field) = VoronoiField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown Voronoi field '{}'. Supported: nH, T, Z, slice_nH, slice_T, Bmag, PlasmaBeta, ComptonY, Ksz, H2, SFR",
                    crate::api_helpers::truncate_error_value(&req.field, 64)
                )
            })),
        )
            .into_response();
    };
    if req
        .mode
        .as_deref()
        .is_some_and(|m| m.eq_ignore_ascii_case("slice"))
    {
        voronoi_field = match voronoi_field {
            VoronoiField::ColumnDensityNh => VoronoiField::SliceDensity,
            VoronoiField::MassWeightedTemp => VoronoiField::SliceTemp,
            other => other,
        };
    }

    if !vec3_is_finite(req.eye_kpc)
        || !vec3_is_finite(req.target_kpc)
        || !vec3_is_finite(req.up)
        || !req.fov_deg.is_finite()
        || !req.ortho_half_height_kpc.is_finite()
        || !req.depth_start_frac.is_finite()
        || !req.depth_end_frac.is_finite()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Camera parameters must all be finite numbers"
            })),
        )
            .into_response();
    }

    if req.width == 0 || req.height == 0 || req.stride == 0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "width, height, and stride must all be positive integers (>= 1)"
            })),
        )
            .into_response();
    }
    if req.width > MAX_SUPERRES_DIM || req.height > MAX_SUPERRES_DIM {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("width and height must be <= {MAX_SUPERRES_DIM}, got {}x{}", req.width, req.height),
                "max": MAX_SUPERRES_DIM,
            })),
        )
            .into_response();
    }
    if req.stride > MAX_SUPERRES_STRIDE {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("stride must be in [1, {MAX_SUPERRES_STRIDE}], got {}", req.stride)
            })),
        )
            .into_response();
    }
    if req
        .width
        .checked_mul(req.height)
        .and_then(|px| px.checked_mul(4))
        .is_none_or(|bytes| bytes > MAX_SUPERRES_DIM * MAX_SUPERRES_DIM * 4)
    {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": "requested superres frame exceeds memory budget"
            })),
        )
            .into_response();
    }
    if req.fov_deg <= 0.0 || req.fov_deg >= 180.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "fov_deg must be in (0, 180)"
            })),
        )
            .into_response();
    }
    if req.ortho && req.ortho_half_height_kpc <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "ortho_half_height_kpc must be positive when ortho is true"
            })),
        )
            .into_response();
    }
    if req.depth_start_frac < 0.0
        || req.depth_start_frac > 1.0
        || req.depth_end_frac < 0.0
        || req.depth_end_frac > 1.0
        || req.depth_end_frac < req.depth_start_frac
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "depth_start_frac and depth_end_frac must satisfy 0.0 <= depth_start_frac <= depth_end_frac <= 1.0"
            })),
        )
            .into_response();
    }
    if let Some(bs) = req.box_size {
        if !bs.is_finite() || bs <= 0.0 || !(bs * 2.0).is_finite() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("box_size must be a finite positive number without overflow, got {bs}")
                })),
            )
                .into_response();
        }
    }
    if let Some(h) = req.half_extent_kpc {
        if !h.is_finite() || h <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "half_extent_kpc must be a finite positive number when provided"
                })),
            )
                .into_response();
        }
        if !req
            .target_kpc
            .iter()
            .all(|&c| (c - h).is_finite() && (c + h).is_finite())
        {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "target_kpc ± half_extent_kpc overflows finite coordinates"
                })),
            )
                .into_response();
        }
    }

    let raw_client_scope = req
        .client_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .or_else(|| {
            req_headers
                .get("x-cgs-client-id")
                .and_then(|v| v.to_str().ok())
                .map(str::trim)
                .filter(|s| !s.is_empty())
        });
    if let Some(cid) = raw_client_scope {
        if cid.len() > 128 || cid.chars().any(char::is_control) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "client_id must be <= 128 bytes with no control characters"
                })),
            )
                .into_response();
        }
    }

    let trimmed_object_id = req
        .object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let has_object_id = trimmed_object_id.is_some();

    let loaded = if req.demo_voronoi {
        match tokio::task::spawn_blocking(demo_voronoi_benchmark_snapshot).await {
            Ok(snap) => snap,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Demo Voronoi snapshot worker failed: {e}")
                    })),
                )
                    .into_response();
            }
        }
    } else if has_object_id {
        match resolve_drawable(
            &state,
            None,
            trimmed_object_id.clone(),
            req.scale,
            req.suite,
            req.box_size,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        return (StatusCode::PRECONDITION_FAILED, Json(crate::NoData::Snapshot.body())).into_response();
    };
    if let Some(field) = VolumeField::from_name(&req.field) {
        if let Err(e) = crate::api_helpers::need_field(&loaded.snapshot, field) {
            return e.into_response();
        }
    }

    let width = req.width;
    let height = req.height;
    let stride = req.stride;
    let depth_start = req.depth_start_frac;
    let depth_end = req.depth_end_frac;
    let half_extent = req.half_extent_kpc;

    let sfr_estimate = (voronoi_field == VoronoiField::Sfr).then(|| cgs_core::sfr_estimate(&loaded.snapshot)).flatten();
    let cam = VoronoiCamera {
        eye_kpc: req.eye_kpc,
        target_kpc: req.target_kpc,
        up: req.up,
        fov_deg: req.fov_deg.clamp(1.0, 175.0),
        ortho: req.ortho,
        ortho_half_height_kpc: req.ortho_half_height_kpc.max(1e-6),
        width,
        height,
        depth_start_frac: depth_start,
        depth_end_frac: depth_end,
        field: voronoi_field,
    };

    // Allocate sequence & per-stream cancellation token ONLY after request validation and
    // snapshot resolution succeed so 400/412/bad-object_id errors never cancel active renders.
    let client_scope = raw_client_scope.unwrap_or("default");
    let target_scope = if req.demo_voronoi {
        "demo".to_string()
    } else if let Some(ref oid) = trimmed_object_id {
        format!("obj:{oid}")
    } else {
        "local".to_string()
    };
    let stream_key = format!("{}:{client_scope}:{target_scope}", client_scope.len());
    let seq = state.next_superres_seq();
    let cancel_token = state.superres_stream_token(&stream_key);
    cancel_token.fetch_max(seq, Ordering::SeqCst);
    let mut drop_guard = CancelSuperresOnDrop::new(Arc::clone(&cancel_token), seq);

    let Ok(render_permit) = Arc::clone(&state.superres_render_sem).acquire_owned().await else {
        drop_guard.disarm();
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": "Voronoi super-resolution worker pool unavailable"
            })),
        )
            .into_response();
    };

    let is_demo_origin = req.demo_voronoi
        && half_extent.is_none()
        && cam.target_kpc[0].abs() < 1e-6
        && cam.target_kpc[1].abs() < 1e-6
        && cam.target_kpc[2].abs() < 1e-6;
    let is_active_local = !req.demo_voronoi && !has_object_id;
    let snap_ver = if is_active_local {
        Some(state.current_snapshot_version())
    } else {
        None
    };
    let index_cache = Arc::clone(&state.voronoi_index_cache);
    let snapshot_version_ref = Arc::clone(&state.snapshot_version);
    let cancel_for_worker = Arc::clone(&cancel_token);
    #[cfg(test)]
    let test_gate = state.superres_test_gate.lock().ok().and_then(|mut g| g.take());

    let render_res = tokio::task::spawn_blocking(move || {
        let _permit = render_permit;
        #[cfg(test)]
        let _gate_done = test_gate
            .as_ref()
            .map(|g| SuperresNotifyOnDrop(Arc::clone(&g.worker_done)));

        if cancel_for_worker.load(Ordering::Relaxed) > seq {
            return None;
        }
        let cached_idx: Option<Arc<LocalVoronoiIndex>> = if is_demo_origin {
            Some(demo_voronoi_origin_index())
        } else if let Some(ver) = snap_ver {
            index_cache.read().ok().and_then(|guard| {
                guard.as_ref().and_then(|entry| {
                    let same_target = (entry.target_kpc[0] - cam.target_kpc[0]).abs() < 1e-6
                        && (entry.target_kpc[1] - cam.target_kpc[1]).abs() < 1e-6
                        && (entry.target_kpc[2] - cam.target_kpc[2]).abs() < 1e-6;
                    let same_ext = match (entry.half_extent_kpc, half_extent) {
                        (None, None) => true,
                        (Some(a), Some(b)) => (a - b).abs() < 1e-6,
                        _ => false,
                    };
                    if entry.snapshot_version == ver && same_target && same_ext {
                        Some(Arc::clone(&entry.index))
                    } else {
                        None
                    }
                })
            })
        } else {
            None
        };
        let built_idx: Option<Arc<LocalVoronoiIndex>> = if cached_idx.is_none() {
            let idx = Arc::new(LocalVoronoiIndex::build_cancellable(
                &loaded.snapshot,
                cam.target_kpc,
                half_extent,
                Some(&cancel_for_worker),
                seq,
            )?);
            if let Some(ver) = snap_ver {
                if let Ok(mut guard) = index_cache.write() {
                    if cancel_for_worker.load(Ordering::Relaxed) > seq {
                        return None;
                    }
                    let same_ver = snapshot_version_ref.load(Ordering::SeqCst) == ver;
                    let newer_already_cached = guard
                        .as_ref()
                        .is_some_and(|e| e.snapshot_version == ver && e.seq >= seq);
                    if same_ver && !newer_already_cached {
                        *guard = Some(CachedVoronoiIndex {
                            snapshot_version: ver,
                            seq,
                            target_kpc: cam.target_kpc,
                            half_extent_kpc: half_extent,
                            index: Arc::clone(&idx),
                        });
                    }
                }
            }
            Some(idx)
        } else {
            None
        };
        let local_index: &LocalVoronoiIndex = cached_idx.as_deref().or(built_idx.as_deref())?;
        #[cfg(test)]
        if let Some(ref gate) = test_gate {
            gate.entered_before_render.notify_one();
            if let Ok(mut rx_slot) = gate.release_rx.lock() {
                if let Some(rx) = rx_slot.take() {
                    let _ = rx.recv();
                }
            }
        }
        if cancel_for_worker.load(Ordering::Relaxed) > seq {
            return None;
        }
        #[cfg(test)]
        if let Some(ref gate) = test_gate {
            gate.render_reached.store(true, Ordering::SeqCst);
        }
        let frame = render_voronoi_frame(
            local_index,
            &loaded.snapshot,
            &cam,
            stride,
            Some(&cancel_for_worker),
            seq,
        )?;

        let raw_bytes = frame.to_f32_le_bytes();
        let values_b64 = if want_binary {
            String::new()
        } else {
            encode_base64(&raw_bytes)
        };
        let vmin = if frame.vmin.is_finite() {
            frame.vmin
        } else {
            0.0
        };
        let vmax = if frame.vmax.is_finite() && frame.vmax >= vmin {
            frame.vmax
        } else {
            vmin + 1.0
        };
        let sigma_clip_vmin = if frame.sigma_clip_vmin.is_finite() {
            frame.sigma_clip_vmin
        } else {
            vmin
        };
        let sigma_clip_vmax = if frame.sigma_clip_vmax.is_finite()
            && frame.sigma_clip_vmax >= sigma_clip_vmin
        {
            frame.sigma_clip_vmax
        } else {
            vmax.max(sigma_clip_vmin)
        };
        let elapsed_ms = finite_nonneg_f64(frame.elapsed_ms);

        let payload = LocalVizSuperresResponse {
            width: frame.width,
            height: frame.height,
            stride: frame.stride,
            vmin,
            vmax,
            sigma_clip_vmin,
            sigma_clip_vmax,
            cells_visited: frame.cells_visited,
            elapsed_ms,
            seq,
            field: frame.field.canonical_name().to_string(),
            values_b64,
        };
        Some((payload, raw_bytes))
    })
    .await;

    drop_guard.disarm();
    match render_res {
        Ok(Some((payload, raw_bytes))) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            let _ = HeaderValue::from_str(&payload.width.to_string())
                .map(|v| headers.insert("x-cgs-width", v));
            let _ = HeaderValue::from_str(&payload.height.to_string())
                .map(|v| headers.insert("x-cgs-height", v));
            let _ = HeaderValue::from_str(&payload.stride.to_string())
                .map(|v| headers.insert("x-cgs-stride", v));
            let _ = HeaderValue::from_str(&format!("{:.3}", payload.elapsed_ms))
                .map(|v| headers.insert("x-cgs-elapsed-ms", v));
            let _ = HeaderValue::from_str(&payload.vmin.to_string())
                .map(|v| headers.insert("x-cgs-min", v));
            let _ = HeaderValue::from_str(&payload.vmax.to_string())
                .map(|v| headers.insert("x-cgs-max", v));
            let _ = HeaderValue::from_str(&payload.seq.to_string())
                .map(|v| headers.insert("x-cgs-seq", v));
            insert_sfr_estimate(&mut headers, sfr_estimate);
            if want_binary {
                let _ = HeaderValue::from_str(&payload.sigma_clip_vmin.to_string())
                    .map(|v| headers.insert("x-cgs-sigma-min", v));
                let _ = HeaderValue::from_str(&payload.sigma_clip_vmax.to_string())
                    .map(|v| headers.insert("x-cgs-sigma-max", v));
                let _ =
                    HeaderValue::from_str(&payload.field).map(|v| headers.insert("x-cgs-field", v));
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/octet-stream"),
                );
                return (StatusCode::OK, headers, raw_bytes).into_response();
            }
            (StatusCode::OK, headers, Json(WithSfrEstimate { reply: payload, sfr_estimate })).into_response()
        }
        Ok(None) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "cancelled": true,
                "seq": seq,
                "latest_seq": cancel_token.load(Ordering::Relaxed),
                "elapsed_ms": finite_nonneg_f64(t_req.elapsed().as_secs_f64() * 1000.0),
                "error": "Superseded by newer camera frame"
            })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Voronoi super-res worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// Request payload for `POST /api/local-viz/clipmap`.
#[derive(Debug, Deserialize)]
pub struct LocalVizClipmapRequest {
    #[serde(default)]
    pub center_kpc: [f64; 3],
    #[serde(default = "default_clipmap_half_size_kpc")]
    pub half_size_kpc: f64,
    #[serde(default = "default_clipmap_dim", alias = "resolution")]
    pub dim: usize,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub demo_voronoi: bool,
    /// When `true`, also returns the base64-encoded x-fastest `u8` quantized voxel brick.
    #[serde(default)]
    pub include_data: bool,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub box_size: Option<f64>,
}

/// Resolution metadata response for `POST /api/local-viz/clipmap`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalVizClipmapResponse {
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub dim: usize,
    pub field: String,
    pub voxel_size_kpc: f64,
    pub voxel_size_pc: f64,
    pub cells_in_frustum: usize,
    pub non_empty_voxels: usize,
    pub min_val: f32,
    pub max_val: f32,
    pub vram_bytes: usize,
    pub elapsed_ms: f64,
    /// Snapshot the brick was built from (`demo-*` when the synthetic fallback was used).
    pub source: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub quantized_u8_b64: Option<String>,
}

/// `POST /api/local-viz/clipmap`: Re-voxelize a camera-locked adaptive brick around
/// `(center_kpc, half_size_kpc)` at resolution `dim` and return resolution metadata.
/// Clients sending `Accept: application/octet-stream` receive raw `quantized_u8` voxel bytes
/// directly with brick metadata in `x-cgs-*` headers, avoiding base64 inflation and JSON wrapping.
pub(crate) async fn local_viz_clipmap_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Json(req): Json<LocalVizClipmapRequest>,
) -> Response {
    let want_binary = req_headers
        .get(header::ACCEPT)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|a| a.to_ascii_lowercase().contains("application/octet-stream"));
    if let Err(resp) = validate_volume_spatial_params(
        req.center_kpc,
        req.redshift,
        None,
        &[("box_size", req.box_size)],
    ) {
        return resp;
    }
    if !req.half_size_kpc.is_finite()
        || req.half_size_kpc < MIN_HALF_SIZE_KPC
        || !(req.half_size_kpc * 2000.0).is_finite()
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "half_size_kpc must be a finite number >= {MIN_HALF_SIZE_KPC:e} kpc without overflow"
                )
            })),
        )
            .into_response();
    }
    if !req
        .center_kpc
        .iter()
        .all(|&c| (c - req.half_size_kpc).is_finite() && (c + req.half_size_kpc).is_finite())
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "center_kpc ± half_size_kpc overflows finite coordinates"
            })),
        )
            .into_response();
    }
    let dim = match validate_cube_resolution(
        "dim",
        req.dim,
        MAX_VOLUME_RESOLUTION,
        4,
        MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * MAX_VOLUME_RESOLUTION * 4,
    ) {
        Ok(d) => d,
        Err(resp) => return resp,
    };

    let Some(field) = VolumeField::from_name(&req.field) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unknown clipmap field '{}'. Supported: nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, HI..FeXVII, SB_<line_id>",
                    crate::api_helpers::truncate_error_value(&req.field, 64)
                )
            })),
        )
            .into_response();
    };

    let loaded = if req.demo_voronoi {
        match tokio::task::spawn_blocking(demo_voronoi_benchmark_snapshot).await {
            Ok(snap) => snap,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({
                        "error": format!("Demo clipmap snapshot worker failed: {e}")
                    })),
                )
                    .into_response();
            }
        }
    } else if req
        .object_id
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
    {
        match resolve_drawable(
            &state,
            None,
            req.object_id,
            req.scale,
            req.suite,
            req.box_size,
        )
        .await
        {
            Ok((snap, _)) => snap,
            Err(resp) => return *resp,
        }
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        return crate::NoData::Snapshot.into_response();
    };

    if let Err(e) = crate::api_helpers::need_field(&loaded.snapshot, field) {
        return e.into_response();
    }

    let center_kpc = req.center_kpc;
    let half_size_kpc = req.half_size_kpc;
    let redshift = req.redshift;
    let include_data = req.include_data;
    let field_label = field.canonical_name();
    let sfr_estimate = field.sfr_estimate(&loaded.snapshot);
    let counters = state.counters.clone();
    let source = loaded.source.clone();

    // Same cap as /api/volume: a 256^3 brick build must not be unbounded.
    let permit = match try_acquire_volume_permit(&state) {
        Ok(p) => p,
        Err(resp) => return resp,
    };

    let res = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        let brick = AdaptiveClipmapBrick::build(
            &loaded.snapshot,
            Some(&loaded.index),
            center_kpc,
            half_size_kpc,
            dim,
            field,
            redshift,
        );
        let elapsed_ms = finite_nonneg_f64(brick.elapsed_ms);
        counters.set_last_voxelize_ms(elapsed_ms);
        counters.add_voxelizations(1);
        let (min_val, max_val) = finite_pair_f32(brick.min_val, brick.max_val);
        let voxel_size_kpc = finite_nonneg_f64(brick.voxel_size_kpc);
        let voxel_size_pc = finite_nonneg_f64(voxel_size_kpc * 1000.0);
        let vram_bytes = brick.vram_bytes();
        let (quantized_u8_b64, raw_bytes) = if want_binary {
            (None, brick.quantized_u8)
        } else if include_data {
            (Some(encode_base64(&brick.quantized_u8)), Vec::new())
        } else {
            (None, Vec::new())
        };
        let payload = LocalVizClipmapResponse {
            center_kpc: [
                finite_f64_or(brick.center_kpc[0], 0.0),
                finite_f64_or(brick.center_kpc[1], 0.0),
                finite_f64_or(brick.center_kpc[2], 0.0),
            ],
            half_size_kpc: finite_nonneg_f64(brick.half_size_kpc),
            dim: brick.resolution,
            field: field_label,
            voxel_size_kpc,
            voxel_size_pc,
            cells_in_frustum: brick.active_cells_used,
            non_empty_voxels: brick.non_empty_voxels,
            min_val,
            max_val,
            vram_bytes,
            elapsed_ms,
            source,
            quantized_u8_b64,
        };
        (payload, raw_bytes)
    })
    .await;

    match res {
        Ok((payload, raw_bytes)) => {
            let mut headers = HeaderMap::new();
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static("no-store"));
            // `{}` is Rust's shortest round-trip float form, so headers parse back to the JSON values
            // even for pc-scale bricks where fixed decimals lose every significant digit.
            let _ = HeaderValue::from_str(&payload.source)
                .map(|v| headers.insert("x-cgs-source", v));
            let _ = HeaderValue::from_str(&payload.voxel_size_pc.to_string())
                .map(|v| headers.insert("x-cgs-voxel-size-pc", v));
            let _ = HeaderValue::from_str(&payload.cells_in_frustum.to_string())
                .map(|v| headers.insert("x-cgs-cells-in-frustum", v));
            insert_sfr_estimate(&mut headers, sfr_estimate);
            let _ = HeaderValue::from_str(&format!("{:.3}", payload.elapsed_ms))
                .map(|v| headers.insert("x-cgs-elapsed-ms", v));
            if want_binary {
                let _ = HeaderValue::from_str(&payload.dim.to_string())
                    .map(|v| headers.insert("x-cgs-dim", v));
                let _ = HeaderValue::from_str(&payload.field)
                    .map(|v| headers.insert("x-cgs-field", v));
                let _ = HeaderValue::from_str(&payload.min_val.to_string())
                    .map(|v| headers.insert("x-cgs-min", v));
                let _ = HeaderValue::from_str(&payload.max_val.to_string())
                    .map(|v| headers.insert("x-cgs-max", v));
                let _ = HeaderValue::from_str(&payload.non_empty_voxels.to_string())
                    .map(|v| headers.insert("x-cgs-non-empty-voxels", v));
                let _ = HeaderValue::from_str(&payload.vram_bytes.to_string())
                    .map(|v| headers.insert("x-cgs-vram-bytes", v));
                let _ = HeaderValue::from_str(&payload.voxel_size_kpc.to_string())
                    .map(|v| headers.insert("x-cgs-voxel-size-kpc", v));
                let _ = HeaderValue::from_str(&payload.half_size_kpc.to_string())
                    .map(|v| headers.insert("x-cgs-half-size-kpc", v));
                let _ = HeaderValue::from_str(&format!(
                    "{},{},{}",
                    payload.center_kpc[0], payload.center_kpc[1], payload.center_kpc[2]
                ))
                .map(|v| headers.insert("x-cgs-center-kpc", v));
                headers.insert(
                    header::CONTENT_TYPE,
                    HeaderValue::from_static("application/octet-stream"),
                );
                return (StatusCode::OK, headers, raw_bytes).into_response();
            }
            (StatusCode::OK, headers, Json(WithSfrEstimate { reply: payload, sfr_estimate })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Adaptive clipmap worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use axum::{body::Body, http::Request};
    use cgs_core::snapshot::{SimFormat, SnapshotMeta};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[test]
    fn project_z_mean_2d_handles_truncated_cube_without_panicking() {
        let out = project_z_mean_2d(&[1.0_f32, 2.0_f32], 4);
        assert_eq!(out.len(), 16);
        assert!(out.iter().all(|v| v.is_nan()));

        let full = vec![2.0_f32; 8];
        let ok = project_z_mean_2d(&full, 2);
        assert_eq!(ok, vec![2.0_f32; 4]);
    }

    fn sparse_snapshot_with_void() -> (GasSnapshot, SpatialIndex) {
        // Place 64 gas cells inside a small [-12, +12] kpc core inside a 200 kpc box
        // so >85% of the 16^3 voxel grid is empty NaN void.
        let mut x_kpc = Vec::with_capacity(64);
        let mut y_kpc = Vec::with_capacity(64);
        let mut z_kpc = Vec::with_capacity(64);
        let mut nh_cm3 = Vec::with_capacity(64);
        let mut temp_k = Vec::with_capacity(64);
        let mut metallicity_zsun = Vec::with_capacity(64);
        let mut hsml_kpc = Vec::with_capacity(64);
        for ix in 0..4 {
            for iy in 0..4 {
                for iz in 0..4 {
                    let idx = (ix * 16 + iy * 4 + iz) as f32;
                    x_kpc.push(-9.0 + ix as f32 * 6.0);
                    y_kpc.push(-9.0 + iy as f32 * 6.0);
                    z_kpc.push(-9.0 + iz as f32 * 6.0);
                    // One low-density outlier (-6.0) and the rest clustered in [-2.5, -0.5]
                    // so filling 85% NaN void with min_val (-6.0) would severely skew ZScale/Percentile.
                    let log_nh = if idx == 0.0 {
                        -6.0
                    } else {
                        -2.5 + (idx / 63.0) * 2.0
                    };
                    nh_cm3.push(10.0_f32.powf(log_nh));
                    temp_k.push(1.0e5);
                    metallicity_zsun.push(0.3);
                    hsml_kpc.push(4.0);
                }
            }
        }
        let n = x_kpc.len();
        let snapshot = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "sparse-void-test".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 200.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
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
                sf_gas: None,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun: vec![1.0e5; n],
            x_hi: vec![0.0; n],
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
        let index = SpatialIndex::build(&snapshot);
        (snapshot, index)
    }

    #[tokio::test]
    async fn api_volume_preserves_nan_during_stretch_limits_on_sparse_cube() {
        let (snapshot, index) = sparse_snapshot_with_void();
        let vreq = VolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 100.0,
            resolution: 16,
            field: VolumeField::NH,
            redshift: Some(0.0),
            model: IonizationModel::default(),
        };
        let raw_cube = voxelize_cube_raw_with(&snapshot, &index, &vreq, Deposition::Fast);
        let nan_count = raw_cube.data.iter().filter(|v| !v.is_finite()).count();
        assert!(
            nan_count > raw_cube.data.len() * 3 / 4,
            "test fixture must have >75% empty NaN voxels, got {nan_count}/{}",
            raw_cube.data.len()
        );

        let state = AppState::new("ui/dist", "/tmp/cgs-r5-vol-nan-stretch");
        {
            let mut guard = state.loaded.write().unwrap();
            *guard = Some(Arc::new(LoadedSnapshot {
                version: 1,
                source: "sparse-void-test".to_string(),
                snapshot,
                index,
            }));
        }
        let app = build_router(state);

        for (stretch_name, mode) in [
            ("zscale", StretchMode::ZScale),
            ("percentile", StretchMode::Percentile),
        ] {
            let (expected_z1, expected_z2) = compute_stretch_limits(
                &raw_cube.data,
                mode,
                Some((raw_cube.min_val, raw_cube.max_val)),
            );
            let body = serde_json::json!({
                "center_kpc": [0.0, 0.0, 0.0],
                "half_width_kpc": 100.0,
                "resolution": 16,
                "field": "nH",
                "redshift": 0.0,
                "encoding": "u8",
                "stretch": stretch_name
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "stretch={stretch_name}");
            let z1: f32 = resp
                .headers()
                .get("x-cgs-z1")
                .unwrap()
                .to_str()
                .unwrap()
                .parse()
                .unwrap();
            let z2: f32 = resp
                .headers()
                .get("x-cgs-z2")
                .unwrap()
                .to_str()
                .unwrap()
                .parse()
                .unwrap();
            assert!(
                (z1 - expected_z1).abs() < 1e-4 && (z2 - expected_z2).abs() < 1e-4,
                "stretch={stretch_name}: expected ({expected_z1}, {expected_z2}), got ({z1}, {z2}); min_val={}",
                raw_cube.min_val
            );
            // Empty NaN voxels must remain 0u8 while finite voxels map to 1..=255
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            assert_eq!(bytes.len(), 16 * 16 * 16);
            let zero_count = bytes.iter().filter(|&&b| b == 0).count();
            assert_eq!(
                zero_count, nan_count,
                "stretch={stretch_name}: empty 0u8 voxels must exactly equal NaN voxels"
            );
        }
    }

    #[tokio::test]
    async fn volume_handlers_validate_inputs_encodings_and_resolution_bounds() {
        let state = AppState::new("ui/dist", "/tmp/cgs-r5-vol-validation");
        let app = build_router(state);

        // /api/volume/compare rejects invalid center_kpc, redshift, half_width_kpc, box_size_a, and encoding
        let bad_compare_payloads = [
            r#"{"field_a":"nH","center_kpc":[0.0,0.0,0.0],"redshift":-1.0}"#,
            r#"{"field_a":"nH","center_kpc":[0.0,0.0,0.0],"half_width_kpc":-5.0}"#,
            r#"{"field_a":"nH","center_kpc":[0.0,0.0,0.0],"box_size_a":0.0}"#,
            r#"{"field_a":"nH","center_kpc":[0.0,0.0,0.0],"box_size_b":-10.0}"#,
            r#"{"field_a":"nH","center_kpc":[0.0,0.0,0.0],"encoding":"bogus"}"#,
        ];
        for payload in bad_compare_payloads {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume/compare")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for compare payload: {payload}"
            );
        }

        // Direct handler validation also rejects non-finite center_kpc on compare
        let bad_cmp_err = validate_volume_spatial_params([f64::NAN, 0.0, 0.0], None, None, &[]);
        assert!(bad_cmp_err.is_err());

        // /api/local-viz/clipmap rejects negative redshift and non-positive box_size
        for payload in [
            r#"{"center_kpc":[0.0,0.0,0.0],"half_size_kpc":10.0,"dim":16,"field":"nH","redshift":-0.5}"#,
            r#"{"center_kpc":[0.0,0.0,0.0],"half_size_kpc":10.0,"dim":16,"field":"nH","box_size":0.0}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/clipmap")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for clipmap payload: {payload}"
            );
        }

        // /api/volume and /api/volume/multilevel reject unknown encoding with 400
        for (uri, payload) in [
            ("/api/volume", r#"{"field":"nH","resolution":16,"encoding":"bogus"}"#),
            (
                "/api/volume/multilevel",
                r#"{"field":"nH","resolution":16,"encoding":"bogus"}"#,
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
        }

        // /api/volume aligns resolution bounds to 16..=256 matching cgs-core
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/volume?object_id=demo-cgm-488530&field=nH&resolution=8&encoding=u8")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get("x-cgs-resolution")
                .and_then(|v| v.to_str().ok()),
            Some("16")
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len(), 16 * 16 * 16);
    }

    #[tokio::test]
    async fn multilevel_stars_gri_reports_manifest_stretch_and_enforces_concurrency_cap() {
        let state = AppState::new("ui/dist", "/tmp/cgs-r5-vol-sem")
            .with_volume_voxelize_concurrency(1);
        let sem = Arc::clone(&state.volume_voxelize_sem);
        let app = build_router(state);

        // 1. stars_gri with stretch="zscale" must report x-cgs-stretch: manifest
        for encoding in ["u8", "json"] {
            let req_body = serde_json::json!({
                "object_id": "demo-cgm-488530",
                "field": "stars_gri",
                "resolution": 16,
                "stretch": "zscale",
                "encoding": encoding
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume/multilevel")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(req_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "encoding={encoding}");
            assert_eq!(
                resp.headers()
                    .get("x-cgs-stretch")
                    .and_then(|v| v.to_str().ok()),
                Some("manifest"),
                "stars_gri must report x-cgs-stretch: manifest (encoding={encoding})"
            );
        }

        // 2. Saturating the volume voxelization semaphore returns 429 TOO_MANY_REQUESTS
        let held_permit = sem.clone().try_acquire_owned().unwrap();
        for (uri, body) in [
            (
                "/api/volume",
                serde_json::json!({"object_id":"demo-cgm-488530","field":"nH","resolution":16,"encoding":"u8"}),
            ),
            (
                "/api/volume/multilevel",
                serde_json::json!({"object_id":"demo-cgm-488530","field":"stars_gri","resolution":16,"encoding":"u8"}),
            ),
            (
                "/api/local-viz/clipmap",
                serde_json::json!({"demo_voronoi":true,"field":"nH","dim":16,"half_size_kpc":50.0}),
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::TOO_MANY_REQUESTS,
                "expected 429 when semaphore saturated on {uri}"
            );
            assert!(resp.headers().get(header::RETRY_AFTER).is_some());
        }

        // 3. Releasing the permit restores normal 200 OK behavior
        drop(held_permit);
        let resp_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({"object_id":"demo-cgm-488530","field":"nH","resolution":16,"encoding":"u8"})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
    }

    #[tokio::test]
    async fn remote_hf_shortcut_respects_encoding_geometry_resolution_and_emits_headers() {
        let dir = crate::test_temp::TestTempDir::new("cgs-r13-remote-hf");
        let state = AppState::new("ui/dist", dir.path());

        // Pre-populate cached remote HF volume cube (16^3 LE f32) for cgm-488530/nH
        let cache_path = state
            .cache
            .safe_path(cgs_core::atlas::AtlasScale::Cgm, "volumes/demo-cgm-488530_nH.bin")
            .expect("safe_path for volumes/demo-cgm-488530_nH.bin");
        std::fs::create_dir_all(cache_path.parent().unwrap()).unwrap();
        let n = 16usize;
        let count = n * n * n;
        let mut raw_bytes = Vec::with_capacity(count * 4);
        for i in 0..count {
            let val = -5.5_f32 + (i as f32 / (count - 1) as f32) * 4.5_f32;
            raw_bytes.extend_from_slice(&val.to_le_bytes());
        }
        std::fs::write(&cache_path, &raw_bytes).unwrap();

        let app = build_router(state);

        // 1. Default geometry + f32 + resolution=16 + remote_hf=true serves cached bytes with full x-cgs-* headers
        let resp_hit = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "object_id": "demo-cgm-488530",
                            "scale": "CGM",
                            "field": "nH",
                            "resolution": 16,
                            "encoding": "f32",
                            "remote_hf": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_hit.status(), StatusCode::OK);
        assert_eq!(
            resp_hit.headers().get("x-cgs-source").and_then(|v| v.to_str().ok()),
            Some("hf-remote")
        );
        assert_eq!(
            resp_hit.headers().get("x-cgs-dtype").and_then(|v| v.to_str().ok()),
            Some("f32")
        );
        assert_eq!(
            resp_hit.headers().get("x-cgs-resolution").and_then(|v| v.to_str().ok()),
            Some("16")
        );
        assert!(resp_hit.headers().get("x-cgs-min").is_some());
        assert!(resp_hit.headers().get("x-cgs-max").is_some());
        assert!(resp_hit.headers().get("x-cgs-box-size-kpc").is_some());
        let resp_hit_model = resp_hit.headers().get("x-cgs-ionization-model").cloned();
        let hit_bytes = resp_hit.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(hit_bytes.as_ref(), raw_bytes.as_slice());

        assert!(resp_hit_model.is_none(), "a gas cube has no ion model");

        // 1b. An ion cube holds Trident's HM2012 table. With no model named it is still served under
        // that name; naming any model the server computes (c17-fg11 too) voxelizes cells instead.
        let ion_path = cache_path.with_file_name("demo-cgm-488530_OVI.bin");
        std::fs::write(&ion_path, &raw_bytes).unwrap();
        let ion_request = |extra: serde_json::Value| {
            let mut body = serde_json::json!({
                "object_id": "demo-cgm-488530", "scale": "CGM", "field": "OVI",
                "resolution": 16, "encoding": "f32", "remote_hf": true
            });
            for (k, v) in extra.as_object().unwrap() {
                body[k] = v.clone();
            }
            Request::builder()
                .method("POST")
                .uri("/api/volume")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap()
        };
        let header_of = |resp: &axum::response::Response, name: &str| {
            resp.headers().get(name).and_then(|v| v.to_str().ok()).map(str::to_string)
        };
        let hosted = app.clone().oneshot(ion_request(serde_json::json!({}))).await.unwrap();
        assert_eq!(hosted.status(), StatusCode::OK);
        assert_eq!(header_of(&hosted, "x-cgs-source").as_deref(), Some("hf-remote"));
        assert_eq!(header_of(&hosted, "x-cgs-ionization-model").as_deref(), Some("trident-hm2012"));
        std::fs::write(cache_path.with_file_name("demo-cgm-488530_HI.bin"), &raw_bytes).unwrap();
        let h1 = app.clone().oneshot(ion_request(serde_json::json!({ "field": "HI" }))).await.unwrap();
        assert_eq!(header_of(&h1, "x-cgs-source").as_deref(), Some("hf-remote"));
        assert_eq!(header_of(&h1, "x-cgs-ionization-model"), None, "hosted H I is not from the metal table");
        for model in ["c23-fg20", "c17-fg11"] {
            let named = app
                .clone()
                .oneshot(ion_request(serde_json::json!({ "model": model })))
                .await
                .unwrap();
            assert_eq!(named.status(), StatusCode::OK);
            assert_ne!(header_of(&named, "x-cgs-source").as_deref(), Some("hf-remote"));
            assert_eq!(header_of(&named, "x-cgs-ionization-model").as_deref(), Some(model));
        }

        // 2. encoding: "json" must NOT return raw binary bytes
        let resp_json = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "object_id": "demo-cgm-488530",
                            "scale": "CGM",
                            "field": "nH",
                            "resolution": 16,
                            "encoding": "json",
                            "remote_hf": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_json.status(), StatusCode::OK);
        assert_ne!(
            resp_json.headers().get("x-cgs-source").and_then(|v| v.to_str().ok()),
            Some("hf-remote")
        );
        let ct = resp_json
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(ct.contains("application/json"), "expected json content-type, got {ct}");

        // 3. Non-default geometry, resolution, redshift, stretch, or u8 encoding bypasses hf-remote shortcut
        for payload in [
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":16,"encoding":"u8","remote_hf":true}),
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":16,"center_kpc":[10.0,0.0,0.0],"remote_hf":true}),
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":16,"half_width_kpc":50.0,"remote_hf":true}),
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":16,"redshift":0.5,"remote_hf":true}),
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":32,"remote_hf":true}),
            serde_json::json!({"object_id":"demo-cgm-488530","scale":"CGM","field":"nH","resolution":16,"stretch":"zscale","remote_hf":true}),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "payload={payload}");
            assert_ne!(
                resp.headers().get("x-cgs-source").and_then(|v| v.to_str().ok()),
                Some("hf-remote"),
                "remote_hf shortcut must not trigger for {payload}"
            );
        }
    }

    #[test]
    fn volume_helpers_handle_non_finite_overflow_and_segment_hygiene() {
        assert_eq!(finite_nonneg_f32(f32::NAN), 0.0);
        assert_eq!(finite_nonneg_f32(f32::INFINITY), 0.0);
        assert_eq!(finite_nonneg_f32(-0.5), 0.0);
        assert_eq!(finite_nonneg_f32(2.5), 2.5);
        assert_eq!(finite_nonneg_f64(f64::NEG_INFINITY), 0.0);
        assert_eq!(finite_nonneg_f64(-1.0), 0.0);
        assert_eq!(finite_pair_f32(3.0, 1.0), (0.0, 1.0));
        assert_eq!(finite_pair_f32(f32::NAN, 1.0), (0.0, 1.0));
        assert_eq!(finite_pair_f32(-2.0, 4.0), (-2.0, 4.0));

        assert!(is_safe_remote_volume_segment("cgm-488530"));
        assert!(is_safe_remote_volume_segment("SB_OVII_21.6"));
        assert!(is_safe_remote_volume_segment("nH"));
        for bad in [
            "",
            ".",
            "..",
            ".hidden",
            "a..b",
            "a/b",
            "a\\b",
            "cgm-488530?x=1",
            "cgm-488530#f",
            "cgm-488530%2f",
            "cgm 488530",
            "cgm-488530\0",
            "cgm-488530\n",
        ] {
            assert!(
                !is_safe_remote_volume_segment(bad),
                "expected segment rejected: {bad:?}"
            );
        }
        assert!(!is_safe_remote_volume_segment(&"a".repeat(129)));

        // project_z_mean_2d handles zero, overflowing dim, and skips non-finite voxels
        assert!(project_z_mean_2d(&[], 0).is_empty());
        assert!(project_z_mean_2d(&[], usize::MAX).is_empty());
        let cube = vec![
            1.0_f32, f32::NAN,
            f32::INFINITY, 2.0_f32,
            3.0_f32, 4.0_f32,
            f32::NEG_INFINITY, 6.0_f32,
        ];
        let proj = project_z_mean_2d(&cube, 2);
        assert_eq!(proj.len(), 4);
        assert_eq!(proj[0], 2.0);
        assert_eq!(proj[1], 4.0);
        assert!(proj[2].is_nan());
        assert_eq!(proj[3], 4.0);
    }

    #[test]
    fn validate_cube_resolution_and_spatial_params_enforce_bounds() {
        assert_eq!(
            validate_cube_resolution("res", 0, 256, 4, 256 * 256 * 256 * 4)
                .unwrap_err()
                .status(),
            StatusCode::BAD_REQUEST
        );
        assert_eq!(
            validate_cube_resolution("res", 257, 256, 4, 256 * 256 * 256 * 4)
                .unwrap_err()
                .status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(
            validate_cube_resolution("res", usize::MAX, usize::MAX, 4, 1024)
                .unwrap_err()
                .status(),
            StatusCode::PAYLOAD_TOO_LARGE
        );
        assert_eq!(
            validate_cube_resolution("res", 4, 256, 4, 256 * 256 * 256 * 4).unwrap(),
            16
        );
        assert_eq!(
            validate_cube_resolution("res", 32, 256, 4, 256 * 256 * 256 * 4).unwrap(),
            32
        );

        assert!(validate_volume_spatial_params([f64::INFINITY, 0.0, 0.0], None, None, &[]).is_err());
        assert!(validate_volume_spatial_params([0.0; 3], Some(f64::NAN), None, &[]).is_err());
        assert!(validate_volume_spatial_params([0.0; 3], Some(-0.1), None, &[]).is_err());
        assert!(validate_volume_spatial_params([0.0; 3], None, Some(0.0), &[]).is_err());
        assert!(validate_volume_spatial_params([0.0; 3], None, Some(1e308), &[]).is_err());
        assert!(validate_volume_spatial_params([1.5e308, 0.0, 0.0], None, Some(5e307), &[]).is_err());
        assert!(
            validate_volume_spatial_params([0.0; 3], None, None, &[("box_size", Some(1e308))])
                .is_err()
        );
        assert!(
            validate_volume_spatial_params([0.0; 3], Some(0.0), Some(100.0), &[("box_size", Some(200.0))])
                .is_ok()
        );
    }

    #[tokio::test]
    async fn superres_clipmap_and_remote_hf_reject_edge_cases_with_explicit_statuses() {
        let dir = crate::test_temp::TestTempDir::new("cgs-r8-vol-edge");
        let state = AppState::new("ui/dist", dir.path()).with_demo();
        // Seed a cached remote HF cube to ensure unsafe object_id never hits it.
        let cache_path = state
            .cache
            .safe_path(cgs_core::atlas::AtlasScale::Cgm, "volumes/demo-cgm-488530_nH.bin")
            .unwrap();
        std::fs::create_dir_all(cache_path.parent().unwrap()).unwrap();
        std::fs::write(&cache_path, vec![0u8; 16 * 16 * 16 * 4]).unwrap();
        let app = build_router(state);

        // superres: 400 on invalid box_size, overflowing half_extent_kpc, zero/huge stride, bad fov/depth, control client_id
        for payload in [
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"box_size":0.0}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"box_size":-5.0}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"box_size":1e308}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"target_kpc":[1.5e308,0.0,0.0],"half_extent_kpc":5e307}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":0,"height":16}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"stride":0}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"stride":17}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"fov_deg":0.0}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"fov_deg":180.0}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"depth_start_frac":0.8,"depth_end_frac":0.2}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"client_id":"bad\nid"}),
            serde_json::json!({"demo_voronoi":true,"field":"nH","width":16,"height":16,"client_id":"a".repeat(129)}),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/superres")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for superres payload={payload}"
            );
        }

        // superres: 413 on width > MAX_SUPERRES_DIM
        let too_wide = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/superres")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({"demo_voronoi":true,"field":"nH","width":2049,"height":16})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(too_wide.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // clipmap: 400/413 on invalid bounds; honest demo provenance on valid fallback
        for (payload, expected_status) in [
            (serde_json::json!({"demo_voronoi":true,"field":"nH","dim":0,"half_size_kpc":10.0}), StatusCode::BAD_REQUEST),
            (serde_json::json!({"demo_voronoi":true,"field":"nH","dim":257,"half_size_kpc":10.0}), StatusCode::PAYLOAD_TOO_LARGE),
            (serde_json::json!({"demo_voronoi":true,"field":"nH","dim":16,"half_size_kpc":0.0}), StatusCode::BAD_REQUEST),
            (serde_json::json!({"demo_voronoi":true,"field":"nH","dim":16,"half_size_kpc":1e308}), StatusCode::BAD_REQUEST),
            (serde_json::json!({"demo_voronoi":true,"field":"nH","dim":16,"center_kpc":[1.5e308,0.0,0.0],"half_size_kpc":5e307}), StatusCode::BAD_REQUEST),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/local-viz/clipmap")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), expected_status, "clipmap payload={payload}");
        }

        let demo_clipmap = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/local-viz/clipmap")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({"field":"nH","dim":16,"half_size_kpc":25.0}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(demo_clipmap.status(), StatusCode::OK);
        assert_eq!(
            demo_clipmap
                .headers()
                .get("x-cgs-source")
                .and_then(|v| v.to_str().ok()),
            Some("demo-cgm")
        );

        // Positive control: safe object_id hits the seeded cache and reports hf-remote
        let safe_remote = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/volume")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "object_id": "demo-cgm-488530",
                            "scale": "CGM",
                            "field": "nH",
                            "resolution": 16,
                            "encoding": "f32",
                            "remote_hf": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(safe_remote.status(), StatusCode::OK);
        assert_eq!(
            safe_remote
                .headers()
                .get("x-cgs-source")
                .and_then(|v| v.to_str().ok()),
            Some("hf-remote")
        );

        // remote_hf shortcut ignores unsafe object_id values
        for bad_oid in [
            "cgm-488530?x=1",
            "cgm-488530#frag",
            "cgm-488530%2f..",
            ".",
            ".hidden",
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/volume")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "object_id": bad_oid,
                                "scale": "CGM",
                                "field": "nH",
                                "resolution": 16,
                                "encoding": "f32",
                                "remote_hf": true
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_ne!(
                resp.headers().get("x-cgs-source").and_then(|v| v.to_str().ok()),
                Some("hf-remote"),
                "unsafe object_id {bad_oid:?} must bypass remote_hf shortcut"
            );
        }
    }
}
