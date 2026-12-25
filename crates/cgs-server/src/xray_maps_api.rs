//! Axum HTTP handlers for Wave 31B:
//! - `POST /api/projections/map` — Rayon-parallel 2D Multi-Messenger Sky Projection Maps
//! - `POST /api/projections/fits` — Standards-compliant 2D FITS/WCS binary export
//! - `POST /api/xray/microcalorimeter` — Mock X-Ray Microcalorimeter Synthesizer (XRISM Resolve,
//!   Athena X-IFU, LEM, eROSITA, Chandra ACIS) + exact beam SALSA multi-messenger readout.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    column_stats::{
        column_statistics, default_thresholds, ColumnStats, ColumnStatsConfig, MAX_RADIAL_BINS,
        MAX_THRESHOLDS,
    },
    ionization::IonId,
    projections::{
        export_projected_map_fits, gas_los_extent_kpc, project_multi_messenger_maps,
        try_project_multi_messenger_maps_with, ProjectedMap, ProjectionCamera, ProjectionConfig,
        ProjectionMapKind, MAX_PROJECTION_MAPS,
    },
    raycast::{RaySpec, SpatialIndex},
    snapshot::GasSnapshot,
    sph_deposit::Deposition,
    xray::{
        extract_beam_cells_with_options, synthesize_xray_microcalorimeter, XrayInstrument,
        XrayLineComplex, XrayLineMarker, XraySynthesisConfig, KPC3_TO_CM3, MSUN_G, M_P_G,
        X_HYDROGEN,
    },
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

const DEMO_PROJECTION_CELLS: usize = 40_000;

static DEMO_ICM_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_CGM_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();

/// Calibrate synthetic demo snapshot cell masses to exact local radial-shell Voronoi volumes
/// so 2D mass-conserving sky projections match 3D SALSA Voronoi sightlines across all radii.
fn calibrate_synthetic_cell_volumes(snap: &mut GasSnapshot) {
    let n = snap.len();
    if n == 0 {
        return;
    }
    let center = snap.effective_center_kpc();
    let mut radii = Vec::with_capacity(n);
    let mut r_max = 0.0_f64;
    for i in 0..n {
        let dx = snap.x_kpc[i] as f64 - center[0];
        let dy = snap.y_kpc[i] as f64 - center[1];
        let dz = snap.z_kpc[i] as f64 - center[2];
        let r = (dx * dx + dy * dy + dz * dz).sqrt();
        if r > r_max {
            r_max = r;
        }
        radii.push(r);
    }
    if r_max <= 1e-6 {
        return;
    }
    const NBINS: usize = 40;
    let dr = r_max / (NBINS as f64);
    let mut counts = [0usize; NBINS];
    for &r in &radii {
        let b = ((r / dr).floor() as usize).min(NBINS - 1);
        counts[b] += 1;
    }
    let four_thirds_pi = (4.0 / 3.0) * std::f64::consts::PI;
    for i in 0..n {
        let b = ((radii[i] / dr).floor() as usize).min(NBINS - 1);
        let cnt = counts[b].max(1) as f64;
        let r0 = (b as f64) * dr;
        let r1 = ((b + 1) as f64) * dr;
        let v_shell_kpc3 = four_thirds_pi * (r1 * r1 * r1 - r0 * r0 * r0);
        let v_cell_kpc3 = v_shell_kpc3 / cnt;
        let nh = (snap.nh_cm3[i] as f64).max(1e-12);
        let rho_cgs = nh * M_P_G / X_HYDROGEN;
        let mass_msun = (rho_cgs * v_cell_kpc3 * KPC3_TO_CM3) / MSUN_G;
        if mass_msun.is_finite() && mass_msun > 0.0 {
            snap.mass_msun[i] = mass_msun as f32;
        }
    }
}

pub(crate) fn get_demo_snapshot(scale: &str) -> Arc<LoadedSnapshot> {
    match scale.trim().to_ascii_lowercase().as_str() {
        "cgm" | "demo-cgm" => Arc::clone(DEMO_CGM_SNAP.get_or_init(|| {
            let mut snap = GasSnapshot::generate_synthetic_cgm(DEMO_PROJECTION_CELLS, 42);
            snap.apply_eeos_cold_phase();
            calibrate_synthetic_cell_volumes(&mut snap);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo-cgm".to_string(),
                version: 0,
            })
        })),
        _ => Arc::clone(DEMO_ICM_SNAP.get_or_init(|| {
            let mut snap = GasSnapshot::generate_synthetic_icm(DEMO_PROJECTION_CELLS, 137);
            snap.apply_eeos_cold_phase();
            calibrate_synthetic_cell_volumes(&mut snap);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo-icm".to_string(),
                version: 0,
            })
        })),
    }
}

pub(crate) fn resolve_target_snapshot(
    state: &AppState,
    demo_scale: Option<&str>,
) -> Result<(Arc<LoadedSnapshot>, String), crate::NoData> {
    let requested = demo_scale.map(|s| s.trim().to_ascii_lowercase());
    match requested.as_deref() {
        Some("icm") | Some("demo-icm") => Ok((get_demo_snapshot("icm"), "demo-icm".to_string())),
        Some("cgm") | Some("demo-cgm") => Ok((get_demo_snapshot("cgm"), "demo-cgm".to_string())),
        _ => Ok((state.active_snapshot()?, "active".to_string())),
    }
}

pub(crate) fn resolve_camera(
    snapshot: &GasSnapshot,
    view: Option<&str>,
    right: Option<[f64; 3]>,
    up: Option<[f64; 3]>,
    los: Option<[f64; 3]>,
) -> ProjectionCamera {
    if let (Some(r), Some(u), Some(l)) = (right, up, los) {
        ProjectionCamera::from_basis(r, u, l, "custom")
    } else {
        ProjectionCamera::from_view_name(snapshot, view.unwrap_or("face"))
    }
}

fn bad_request(msg: impl Into<String>) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": msg.into() })),
    )
        .into_response()
}

fn validate_opt_positive(name: &str, v: Option<f64>) -> Result<(), Response> {
    if let Some(val) = v {
        if !val.is_finite() || val <= 0.0 {
            return Err(bad_request(format!("{name} must be a finite positive number")));
        }
    }
    Ok(())
}

fn validate_opt_finite(name: &str, v: Option<f64>) -> Result<(), Response> {
    if let Some(val) = v {
        if !val.is_finite() {
            return Err(bad_request(format!("{name} must be a finite number")));
        }
    }
    Ok(())
}

fn resolve_half_extent(snapshot: &GasSnapshot, req_half: Option<f64>) -> f64 {
    if let Some(h) = req_half {
        if h.is_finite() && h > 0.0 {
            return h;
        }
    }
    (snapshot.meta.rvir_kpc * 1.1).max(snapshot.meta.view_extent_kpc() * 0.45).max(1.0)
}

#[derive(Debug, Deserialize)]
pub struct ProjectionMapRequest {
    #[serde(default)]
    pub maps: Option<Vec<String>>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub demo_scale: Option<String>,
    #[serde(default)]
    pub right: Option<[f64; 3]>,
    #[serde(default)]
    pub up: Option<[f64; 3]>,
    #[serde(default)]
    pub los: Option<[f64; 3]>,
    #[serde(default)]
    pub model: Option<String>,
    /// Kernel deposition: `fast` (default), `exact_cubic` or `exact_wendland`.
    #[serde(default)]
    pub deposition: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ProjectionMapResponse {
    pub snapshot_name: String,
    pub source: String,
    pub num_cells: usize,
    pub size: usize,
    pub view: String,
    pub deposition: String,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub redshift: f64,
    pub rvir_kpc: f64,
    pub r500_kpc: f64,
    pub has_bfield: bool,
    pub lx_soft_erg_s: f64,
    pub lx_hard_erg_s: f64,
    pub y500_kpc2: f64,
    pub t_sl_global_kev: f64,
    pub maps: Vec<ProjectedMap>,
    pub elapsed_ms: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lut_out_of_range: Option<cgs_core::LutOutOfRange>,
}

#[derive(Debug, Deserialize)]
pub struct ProjectionFitsRequest {
    pub map: String,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub demo_scale: Option<String>,
    #[serde(default)]
    pub right: Option<[f64; 3]>,
    #[serde(default)]
    pub up: Option<[f64; 3]>,
    #[serde(default)]
    pub los: Option<[f64; 3]>,
    #[serde(default)]
    pub model: Option<String>,
    /// Kernel deposition: `fast` (default), `exact_cubic` or `exact_wendland`.
    #[serde(default)]
    pub deposition: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct XrayMicrocalorimeterRequest {
    #[serde(default)]
    pub instrument: Option<String>,
    #[serde(default)]
    pub line_complex: Option<String>,
    #[serde(default)]
    pub x_kpc: Option<f64>,
    #[serde(default)]
    pub y_kpc: Option<f64>,
    #[serde(default)]
    pub aperture_kpc: Option<f64>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub demo_scale: Option<String>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct XrayMicrocalorimeterResponse {
    pub snapshot_name: String,
    pub source: String,
    pub energy_kev: Vec<f64>,
    pub flux: Vec<f64>,
    pub intrinsic_flux: Vec<f64>,
    pub continuum: Vec<f64>,
    pub instrument: String,
    pub instrument_label: String,
    pub fwhm_ev: f64,
    pub line_complex: String,
    pub line_label: String,
    pub rest_energy_kev: f64,
    pub redshift: f64,
    pub line_markers: Vec<XrayLineMarker>,
    pub recovered_v_bulk_kms: f64,
    pub recovered_sigma_turb_kms: f64,
    pub true_v_bulk_kms: f64,
    pub true_sigma_turb_kms: f64,
    pub t_sl_kev: f64,
    pub t_mw_kev: f64,
    pub lx_soft_erg_s: f64,
    pub lx_hard_erg_s: f64,
    pub beam_dm_pc_cm3: f64,
    /// Sightline estimator behind the `beam_*` integrals.
    pub beam_estimator: cgs_core::kernel_ray::EstimatorRecord,
    pub beam_rm_rad_m2: f64,
    pub beam_compton_y: f64,
    pub beam_ksz_dt_uk: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    /// Effective extraction aperture radius [kpc] (includes any sparse-pixel adaptive expansion).
    pub aperture_kpc: f64,
    /// Originally requested extraction aperture radius [kpc].
    pub requested_aperture_kpc: f64,
    /// Adaptive aperture expansion factor (`1.0`, `2.25`, or `5.0`).
    pub aperture_expansion_factor: f64,
    pub beam_cells: usize,
    pub elapsed_ms: f64,
}

/// `POST /api/projections/map` — Compute 1..=9 Rayon-parallel 2D Multi-Messenger Sky Maps.
pub async fn projections_map_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<ProjectionMapRequest>,
) -> Response {
    let map_kinds: Vec<ProjectionMapKind> = match req.maps {
        Some(list) if !list.is_empty() => {
            let mut parsed = Vec::with_capacity(list.len());
            for raw in &list {
                match ProjectionMapKind::from_name(raw) {
                    Some(k) if parsed.contains(&k) => {}
                    Some(k) => parsed.push(k),
                    None => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!("Unsupported projection map kind '{raw}'")
                            })),
                        )
                            .into_response();
                    }
                }
            }
            if parsed.len() > MAX_PROJECTION_MAPS {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("At most {MAX_PROJECTION_MAPS} distinct maps per request")
                    })),
                )
                    .into_response();
            }
            parsed
        }
        _ => vec![
            ProjectionMapKind::XraySoftSb,
            ProjectionMapKind::ComptonY,
            ProjectionMapKind::FrbDm,
            ProjectionMapKind::FaradayRm,
        ],
    };

    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let size = req.size.unwrap_or(256).clamp(32, 512);
    let dep_name = req.deposition.as_deref().unwrap_or("fast");
    let Some(deposition) = Deposition::from_name(dep_name) else {
        return bad_request(format!(
            "Unsupported deposition '{dep_name}' (fast, exact_cubic, exact_wendland)"
        ));
    };
    if let Err(resp) = validate_opt_positive("half_extent_kpc", req.half_extent_kpc) {
        return resp;
    }
    let requested_active = req
        .demo_scale
        .as_deref()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("active"));
    let (loaded, source) = match resolve_target_snapshot(&state, req.demo_scale.as_deref()) {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    if requested_active && source != "active" {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "No active snapshot loaded; load a snapshot or select a demo halo (icm / cgm)"
            })),
        )
            .into_response();
    }
    let view = req.view.clone();
    let half_req = req.half_extent_kpc;
    let right = req.right;
    let up = req.up;
    let los = req.los;

    let res = tokio::task::spawn_blocking(move || {
        let camera = resolve_camera(&loaded.snapshot, view.as_deref(), right, up, los);
        let half_extent_kpc = resolve_half_extent(&loaded.snapshot, half_req);
        let cfg = ProjectionConfig {
            maps: map_kinds,
            size,
            half_extent_kpc,
            camera,
            ionization_model: model,
        };
        try_project_multi_messenger_maps_with(&loaded.snapshot, &cfg, deposition)
    })
    .await;

    match res {
        Ok(Ok(bundle)) => crate::binary_payload::respond(
            &headers,
            ProjectionMapResponse {
                snapshot_name: bundle.snapshot_name,
                source,
                num_cells: bundle.num_cells,
                size: bundle.size,
                view: bundle.view,
                deposition: bundle.deposition,
                half_extent_kpc: bundle.half_extent_kpc,
                pixel_scale_kpc: bundle.pixel_scale_kpc,
                redshift: bundle.redshift,
                rvir_kpc: bundle.rvir_kpc,
                r500_kpc: bundle.r500_kpc,
                has_bfield: bundle.has_bfield,
                lx_soft_erg_s: bundle.lx_soft_erg_s,
                lx_hard_erg_s: bundle.lx_hard_erg_s,
                y500_kpc2: bundle.y500_kpc2,
                t_sl_global_kev: bundle.t_sl_global_kev,
                maps: bundle.maps,
                elapsed_ms: bundle.elapsed_ms,
                lut_out_of_range: bundle.lut_out_of_range,
            },
        ),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Projection task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/projections/fits` — Generate & return standards-compliant 2D FITS/WCS binary file.
pub async fn projections_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<ProjectionFitsRequest>,
) -> Response {
    let Some(map_kind) = ProjectionMapKind::from_name(&req.map) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unsupported projection map kind '{}'", req.map)
            })),
        )
            .into_response();
    };

    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let size = req.size.unwrap_or(256).clamp(32, 512);
    let dep_name = req.deposition.as_deref().unwrap_or("fast");
    let Some(deposition) = Deposition::from_name(dep_name) else {
        return bad_request(format!(
            "Unsupported deposition '{dep_name}' (fast, exact_cubic, exact_wendland)"
        ));
    };
    if let Err(resp) = validate_opt_positive("half_extent_kpc", req.half_extent_kpc) {
        return resp;
    }
    let requested_active = req
        .demo_scale
        .as_deref()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("active"));
    let (loaded, source) = match resolve_target_snapshot(&state, req.demo_scale.as_deref()) {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    if requested_active && source != "active" {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "No active snapshot loaded; load a snapshot or select a demo halo (icm / cgm)"
            })),
        )
            .into_response();
    }
    let view = req.view.clone();
    let half_req = req.half_extent_kpc;
    let right = req.right;
    let up = req.up;
    let los = req.los;

    let demo = crate::api_helpers::demo_prefix(&loaded.snapshot);
    let res = tokio::task::spawn_blocking(move || {
        let camera = resolve_camera(&loaded.snapshot, view.as_deref(), right, up, los);
        let half_extent_kpc = resolve_half_extent(&loaded.snapshot, half_req);
        let cfg = ProjectionConfig {
            maps: vec![map_kind],
            size,
            half_extent_kpc,
            camera,
            ionization_model: model,
        };
        let bundle = try_project_multi_messenger_maps_with(&loaded.snapshot, &cfg, deposition)?;
        Ok::<Vec<u8>, String>(export_projected_map_fits(&bundle, &bundle.maps[0]))
    })
    .await;

    match res {
        Ok(Ok(fits_bytes)) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/fits"),
            );
            let filename = format!("{demo}cgs_{}.fits", map_kind.id());
            if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
            (StatusCode::OK, headers, fits_bytes).into_response()
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("FITS export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct ColumnStatsRequest {
    pub ion: String,
    /// `log10 N` covering-fraction thresholds; defaults per ion (COS-Halos limits).
    #[serde(default)]
    pub thresholds: Option<Vec<f64>>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub view: Option<String>,
    /// Map half-width; defaults to 2 `R_vir`.
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Proper projection depth for `dX`; defaults to the line-of-sight extent of the gas cells.
    #[serde(default)]
    pub depth_kpc: Option<f64>,
    /// Radius that `R / R_vir` is scaled by; defaults to `meta.rvir_kpc`, which for
    /// radius-filtered subvolume loads is the cut radius rather than the virial radius.
    #[serde(default)]
    pub rvir_kpc: Option<f64>,
    #[serde(default)]
    pub n_radial_bins: Option<usize>,
    #[serde(default)]
    pub demo_scale: Option<String>,
    /// CLOUDY ionization table (`c23-fg20` or `c17-fg11`); defaults to `c23-fg20`.
    #[serde(default)]
    pub model: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct ColumnStatsResponse {
    pub snapshot_name: String,
    pub source: String,
    pub ion: String,
    pub model: String,
    pub size: usize,
    pub view: String,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub depth_kpc: f64,
    pub redshift: f64,
    pub rvir_kpc: f64,
    #[serde(flatten)]
    pub stats: ColumnStats,
    pub elapsed_ms: f64,
}

/// `POST /api/projections/column-stats` — CDDF `f(N, X)`, covering fractions `f_c(R)`,
/// `f_c(<R)` and `log N(R)` percentiles from a full-precision ion column map.
///
/// The CDDF is a halo-region one: its path is the depth of the loaded gas, not a cosmic volume.
/// Without `demo_scale` it needs a loaded snapshot and answers 409 otherwise, so a demo cluster
/// is never reported as the user's halo.
pub async fn projections_column_stats_handler(
    State(state): State<AppState>,
    Json(req): Json<ColumnStatsRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };
    let Some(ion) = IonId::from_name(&req.ion) else {
        return bad(format!("Unknown ion '{}'", req.ion));
    };
    let model = match crate::routes_spectra::resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };
    let thresholds = req.thresholds.unwrap_or_else(|| default_thresholds(ion));
    if thresholds.len() > MAX_THRESHOLDS
        || thresholds
            .iter()
            .any(|t| !(t.is_finite() && *t > 0.0 && *t <= 25.0))
    {
        // Empty pixels sit at log N = 0, so a threshold of 0 would count them as hits.
        return bad(format!(
            "thresholds: at most {MAX_THRESHOLDS} values of log10 N in (0, 25]"
        ));
    }
    for (name, v) in [
        ("depth_kpc", req.depth_kpc),
        ("half_extent_kpc", req.half_extent_kpc),
        ("rvir_kpc", req.rvir_kpc),
    ] {
        if v.is_some_and(|v| !(v.is_finite() && v > 0.0)) {
            return bad(format!("{name} must be a positive number"));
        }
    }
    let size = req.size.unwrap_or(256).clamp(32, 512);
    let n_radial_bins = req.n_radial_bins.unwrap_or(20).clamp(1, MAX_RADIAL_BINS);
    let demo = req.demo_scale.as_deref().map(|s| s.trim().to_ascii_lowercase());
    let asked_demo = matches!(
        demo.as_deref(),
        Some("icm" | "demo-icm" | "cgm" | "demo-cgm")
    );
    let (loaded, source) = match resolve_target_snapshot(&state, demo.as_deref()) {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    if source != "active" && !asked_demo {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "No snapshot loaded; load one or pass demo_scale" })),
        )
            .into_response();
    }
    let (view, half_req, depth_req) = (req.view, req.half_extent_kpc, req.depth_kpc);
    let rvir_req = req.rvir_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let t0 = std::time::Instant::now();
        let snap = &loaded.snapshot;
        let camera = resolve_camera(snap, view.as_deref(), None, None, None);
        let raw_rvir_kpc = rvir_req.unwrap_or(snap.meta.rvir_kpc);
        let has_positive_rvir = raw_rvir_kpc.is_finite() && raw_rvir_kpc > 0.0;
        // f_c(R) needs the halo out to ~2 R_vir, not the parent box of a cutout.
        let half_extent_kpc = half_req.unwrap_or(if has_positive_rvir {
            2.0 * raw_rvir_kpc
        } else {
            resolve_half_extent(snap, None)
        });
        // Match `column_statistics`'s positive fallback (1.0 kpc) so `rvir_kpc` in the response
        // stays consistent with `r_rvir_edges` and UI callers multiplying `r_rvir * rvir_kpc`
        // never collapse radial coordinates to 0.0.
        let rvir_kpc = if has_positive_rvir { raw_rvir_kpc } else { 1.0 };
        let cfg = ProjectionConfig {
            maps: vec![ProjectionMapKind::IonColumn(ion)],
            size,
            half_extent_kpc,
            camera,
            ionization_model: model,
        };
        let bundle = project_multi_messenger_maps(snap, &cfg);
        let map = &bundle.maps[0];
        // Each pixel sums every cell along the line of sight, so the path is the gas extent
        // (a cutout's meta.box_size_kpc is the parent box and would inflate dX).
        let depth_kpc = depth_req.unwrap_or_else(|| {
            let extent = gas_los_extent_kpc(snap, camera.los);
            if extent > 0.0 {
                extent
            } else {
                2.0 * bundle.half_extent_kpc
            }
        });
        let stats = column_statistics(
            &map.values,
            map.width,
            map.height,
            &ColumnStatsConfig {
                pix_kpc: bundle.pixel_scale_kpc,
                rvir_kpc,
                depth_kpc,
                redshift: bundle.redshift,
                h0_kms_mpc: snap.meta.cosmology_or_planck18().h0_kms_mpc,
                thresholds,
                n_radial_bins,
                r_max_rvir: 0.0,
            },
        );
        ColumnStatsResponse {
            snapshot_name: bundle.snapshot_name,
            source,
            ion: ion.spec().name.to_string(),
            model: model.id().to_string(),
            size: bundle.size,
            view: bundle.view,
            half_extent_kpc: bundle.half_extent_kpc,
            pixel_scale_kpc: bundle.pixel_scale_kpc,
            depth_kpc,
            redshift: bundle.redshift,
            rvir_kpc,
            stats,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    })
    .await;

    match res {
        Ok(out) => Json(out).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Column statistics task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/xray/microcalorimeter` — Extract sky beam and synthesize XRISM / Athena X-IFU /
/// LEM / eROSITA / Chandra ACIS spectrum + exact SALSA beam multi-messenger readouts.
pub async fn xray_microcalorimeter_handler(
    State(state): State<AppState>,
    Json(req): Json<XrayMicrocalorimeterRequest>,
) -> Response {
    let instrument = match req.instrument.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match XrayInstrument::from_name(raw) {
            Some(inst) => inst,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("Unsupported X-ray instrument '{raw}'")
                    })),
                )
                    .into_response();
            }
        },
        _ => XrayInstrument::XrismResolve,
    };

    let line_complex = match req.line_complex.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match XrayLineComplex::from_name(raw) {
            Some(c) => c,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!("Unsupported X-ray line complex '{raw}'")
                    })),
                )
                    .into_response();
            }
        },
        _ => XrayLineComplex::FeXXV,
    };

    if let Err(resp) = validate_opt_finite("x_kpc", req.x_kpc) {
        return resp;
    }
    if let Err(resp) = validate_opt_finite("y_kpc", req.y_kpc) {
        return resp;
    }
    if let Err(resp) = validate_opt_positive("half_extent_kpc", req.half_extent_kpc) {
        return resp;
    }
    if let Err(resp) = validate_opt_positive("aperture_kpc", req.aperture_kpc) {
        return resp;
    }
    let requested_active = req
        .demo_scale
        .as_deref()
        .is_some_and(|s| s.trim().eq_ignore_ascii_case("active"));
    let (loaded, source) = match resolve_target_snapshot(&state, req.demo_scale.as_deref()) {
        Ok(v) => v,
        Err(e) => return e.into_response(),
    };
    if requested_active && source != "active" {
        return (
            StatusCode::CONFLICT,
            Json(serde_json::json!({
                "error": "No active snapshot loaded; load a snapshot or select a demo halo (icm / cgm)"
            })),
        )
            .into_response();
    }
    let x_kpc = req.x_kpc.unwrap_or(0.0);
    let y_kpc = req.y_kpc.unwrap_or(0.0);
    let view = req.view.clone();
    let half_req = req.half_extent_kpc;
    let aperture_req = req.aperture_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let snap = &loaded.snapshot;
        let camera = resolve_camera(snap, view.as_deref(), None, None, None);
        let half_extent = resolve_half_extent(snap, half_req);
        let aperture_kpc = aperture_req
            .filter(|a| a.is_finite() && *a > 0.0)
            .unwrap_or_else(|| (half_extent * 0.07).max(5.0));

        let extraction = extract_beam_cells_with_options(
            snap,
            camera.right,
            camera.up,
            camera.los,
            x_kpc,
            y_kpc,
            aperture_kpc,
            Some(half_extent),
            Some(line_complex),
        );
        let cfg = XraySynthesisConfig {
            instrument,
            line_complex,
            redshift: snap.meta.redshift.max(0.0),
            num_bins: 640,
        };
        let spec = synthesize_xray_microcalorimeter(&extraction.cells, &cfg);

        // Sightline through the beam center for multi-messenger readouts
        let center = snap.effective_center_kpc();
        let ray_origin = [
            center[0] + x_kpc * camera.right[0] + y_kpc * camera.up[0] - half_extent * camera.los[0],
            center[1] + x_kpc * camera.right[1] + y_kpc * camera.up[1] - half_extent * camera.los[1],
            center[2] + x_kpc * camera.right[2] + y_kpc * camera.up[2] - half_extent * camera.los[2],
        ];
        let ray_res = loaded.index.cast_ray_periodic(
            snap,
            &RaySpec {
                origin_kpc: ray_origin,
                direction: camera.los,
                length_kpc: 2.0 * half_extent,
                step_kpc: None,
                num_samples: None,
                redshift: Some(snap.meta.redshift.max(0.0)),
                hubble_flow: false,
            },
        );
        let mm = ray_res.multi_messenger;

        XrayMicrocalorimeterResponse {
            snapshot_name: snap.meta.name.clone(),
            source,
            energy_kev: spec.energy_kev,
            flux: spec.flux,
            intrinsic_flux: spec.intrinsic_flux,
            continuum: spec.continuum,
            instrument: spec.instrument,
            instrument_label: spec.instrument_label,
            fwhm_ev: spec.fwhm_ev,
            line_complex: spec.line_complex,
            line_label: spec.line_label,
            rest_energy_kev: spec.rest_energy_kev,
            redshift: spec.redshift,
            line_markers: spec.line_markers,
            recovered_v_bulk_kms: spec.recovered_v_bulk_kms,
            recovered_sigma_turb_kms: spec.recovered_sigma_turb_kms,
            true_v_bulk_kms: spec.true_v_bulk_kms,
            true_sigma_turb_kms: spec.true_sigma_turb_kms,
            t_sl_kev: spec.t_sl_kev,
            t_mw_kev: spec.t_mw_kev,
            lx_soft_erg_s: spec.lx_soft_erg_s,
            lx_hard_erg_s: spec.lx_hard_erg_s,
            beam_dm_pc_cm3: mm.dm_pc_cm3,
            beam_estimator: ray_res.estimator,
            beam_rm_rad_m2: mm.rm_rad_m2,
            beam_compton_y: mm.compton_y,
            beam_ksz_dt_uk: mm.ksz_dt_uk,
            x_kpc,
            y_kpc,
            aperture_kpc: extraction.effective_aperture_kpc,
            requested_aperture_kpc: extraction.requested_aperture_kpc,
            aperture_expansion_factor: extraction.expansion_factor,
            beam_cells: spec.beam_cells,
            elapsed_ms: spec.elapsed_ms,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("X-ray synthesis task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use cgs_core::io::fits_loader::parse_fits_cube_from_bytes;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w31b-test"));
        build_router(state)
    }

    async fn post_column_stats(body: serde_json::Value) -> (StatusCode, serde_json::Value) {
        let resp = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projections/column-stats")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, serde_json::from_slice(&bytes).unwrap())
    }

    #[tokio::test]
    async fn test_api_column_stats_ovi_cgm() {
        let (status, json) = post_column_stats(
            serde_json::json!({ "ion": "O VI", "size": 64, "demo_scale": "cgm" }),
        )
        .await;
        assert_eq!(status, StatusCode::OK, "{json}");
        assert_eq!(json["ion"], "OVI");
        assert_eq!(json["n_pixels"], 64 * 64);
        // Default O VI thresholds: log N = 13.5 and 14.0.
        let cov = json["covering"].as_array().unwrap();
        assert_eq!(cov.len(), 2);
        assert_eq!(cov[0]["log_n_min"], 13.5);
        assert_eq!(cov[0]["f_c"].as_array().unwrap().len(), 20);
        assert_eq!(json["r_rvir_edges"].as_array().unwrap().len(), 21);
        let counts: u64 = json["cddf_count"]
            .as_array()
            .unwrap()
            .iter()
            .map(|c| c.as_u64().unwrap())
            .sum();
        assert!(counts > 0 && counts <= 64 * 64);
        assert!(json["dx_per_pixel"].as_f64().unwrap() > 0.0);

        // Default map spans 2 R_vir, and the depth is the gas extent, not a box size.
        let rvir = json["rvir_kpc"].as_f64().unwrap();
        assert!((json["half_extent_kpc"].as_f64().unwrap() - 2.0 * rvir).abs() < 1e-9);
        assert!(json["depth_kpc"].as_f64().unwrap() > 0.0);

        // f_c(<R) at the outer edge is the pixel-weighted mean of the annular f_c(R).
        let ppb: Vec<f64> = json["pixels_per_bin"]
            .as_array()
            .unwrap()
            .iter()
            .map(|v| v.as_f64().unwrap())
            .collect();
        for c in cov {
            let fc: Vec<f64> = c["f_c"]
                .as_array()
                .unwrap()
                .iter()
                .map(|v| v.as_f64().unwrap_or(0.0))
                .collect();
            let mean = fc.iter().zip(&ppb).map(|(f, n)| f * n).sum::<f64>()
                / ppb.iter().sum::<f64>();
            let cum = c["f_c_cumulative"].as_array().unwrap().last().unwrap();
            assert!((cum.as_f64().unwrap() - mean).abs() < 1e-12, "{cum} vs {mean}");
        }
    }

    #[tokio::test]
    async fn test_api_column_stats_needs_a_snapshot() {
        // No snapshot loaded and no demo_scale: never fall back to the demo cluster silently.
        let (status, json) = post_column_stats(serde_json::json!({ "ion": "OVI" })).await;
        assert_eq!(status, StatusCode::CONFLICT, "{json}");
    }

    #[tokio::test]
    async fn test_api_column_stats_rejects_bad_input() {
        for body in [
            serde_json::json!({ "ion": "XX" }),
            serde_json::json!({ "ion": "OVI", "thresholds": [13.0, 99.0] }),
            serde_json::json!({ "ion": "OVI", "thresholds": [0.0] }),
            serde_json::json!({ "ion": "OVI", "rvir_kpc": 0.0 }),
            serde_json::json!({ "ion": "OVI", "thresholds": vec![13.0; 9] }),
            serde_json::json!({ "ion": "OVI", "depth_kpc": -5.0 }),
        ] {
            let (status, json) = post_column_stats(body).await;
            assert_eq!(status, StatusCode::BAD_REQUEST, "{json}");
        }
    }

    #[tokio::test]
    async fn test_api_projections_map_4panel_bundle() {
        let app = test_router();
        let body = serde_json::json!({
            "maps": ["xray_soft", "compton_y", "frb_dm", "faraday_rm"],
            "size": 128,
            "view": "face",
            "demo_scale": "icm"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projections/map")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["size"], 128);
        assert_eq!(json["source"], "demo-icm");
        assert!(json["lx_soft_erg_s"].as_f64().unwrap() > 1e40);
        assert!(json["y500_kpc2"].as_f64().unwrap() > 0.0);
        let maps = json["maps"].as_array().unwrap();
        assert_eq!(maps.len(), 4);
        assert_eq!(maps[0]["kind"], "xray_soft");
        assert_eq!(maps[0]["values"].as_array().unwrap().len(), 128 * 128);
        assert_eq!(maps[3]["kind"], "faraday_rm");
        assert_eq!(maps[3]["diverging"], true);
    }

    #[tokio::test]
    async fn test_api_projections_fits_download_roundtrip() {
        let app = test_router();
        let body = serde_json::json!({
            "map": "compton_y",
            "size": 128,
            "view": "face",
            "demo_scale": "icm"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projections/fits")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/fits"
        );
        let disp = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .unwrap()
            .to_str()
            .unwrap();
        assert!(disp.contains("cgs_compton_y.fits"));
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(bytes.len() % 2880, 0);
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (128, 128, 1));
        assert_eq!(cube.cunit[0], "kpc");
        assert_eq!(cube.cunit[1], "kpc");
        assert!(cube.vmax > 0.0);
    }

    #[tokio::test]
    async fn test_api_xray_microcalorimeter_xrism_and_xifu() {
        let app = test_router();
        let body = serde_json::json!({
            "instrument": "xrism_resolve",
            "line_complex": "FeXXV",
            "x_kpc": 25.0,
            "y_kpc": -15.0,
            "view": "face",
            "demo_scale": "icm"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xray/microcalorimeter")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["instrument"], "xrism_resolve");
        assert!((json["fwhm_ev"].as_f64().unwrap() - 5.0).abs() < 1e-6);
        assert_eq!(json["line_complex"], "FeXXV");
        assert_eq!(json["energy_kev"].as_array().unwrap().len(), 640);
        assert_eq!(json["flux"].as_array().unwrap().len(), 640);
        assert_eq!(json["continuum"].as_array().unwrap().len(), 640);
        assert!(json["t_sl_kev"].as_f64().unwrap() > 1.0);
        assert!(json["beam_dm_pc_cm3"].as_f64().unwrap() > 10.0);
        assert_eq!(json["beam_estimator"]["id"], "nearest_cell");
        assert!(json["beam_compton_y"].as_f64().unwrap() > 0.0);
        assert!(json["recovered_sigma_turb_kms"].as_f64().unwrap() > 100.0);
        assert!(json["requested_aperture_kpc"].as_f64().unwrap() > 0.0);
        assert!(json["aperture_expansion_factor"].as_f64().unwrap() >= 1.0);
    }

    #[tokio::test]
    async fn test_api_xray_microcalorimeter_validation_active_conflict_and_multi_instrument() {
        // 1. 400 Bad Request on invalid instrument or line complex
        let bad_inst = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xray/microcalorimeter")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "instrument": "invalid_scope",
                            "demo_scale": "icm"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_inst.status(), StatusCode::BAD_REQUEST);

        let bad_line = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xray/microcalorimeter")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "line_complex": "NeX",
                            "demo_scale": "icm"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_line.status(), StatusCode::BAD_REQUEST);

        // 2. 409 Conflict when demo_scale == "active" with no loaded snapshot (no silent demo fallback)
        let active_missing = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xray/microcalorimeter")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "instrument": "xrism_resolve",
                            "line_complex": "FeXXV",
                            "demo_scale": "active"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(active_missing.status(), StatusCode::CONFLICT);

        // 3. Multi-instrument & multi-complex contract + sparse outer aperture expansion reporting
        for (inst, line, scale) in [
            ("athena_xifu", "OVII", "cgm"),
            ("lem", "OVIII", "cgm"),
            ("erosita", "FeXVII", "cgm"),
            ("chandra_acis", "FeXXVI", "icm"),
        ] {
            let resp = test_router()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/xray/microcalorimeter")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "instrument": inst,
                                "line_complex": line,
                                "demo_scale": scale,
                                "x_kpc": 0.0,
                                "y_kpc": 0.0,
                                "aperture_kpc": 0.5
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "failed for {inst}/{line}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(json["instrument"], inst);
            assert_eq!(json["line_complex"], line);
            let req_ap = json["requested_aperture_kpc"].as_f64().unwrap();
            let eff_ap = json["aperture_kpc"].as_f64().unwrap();
            let exp_fac = json["aperture_expansion_factor"].as_f64().unwrap();
            assert!((req_ap - 0.5).abs() < 1e-6);
            assert!(
                (eff_ap - req_ap * exp_fac).abs() < 1e-6,
                "effective_aperture_kpc ({eff_ap}) must equal requested ({req_ap}) * expansion ({exp_fac})"
            );
            assert!(json["flux"].as_array().unwrap().iter().all(|v| v.is_number()));
        }
    }

    #[tokio::test]
    async fn test_api_column_stats_respects_ionization_model_c17_vs_c23() {
        let (st17, j17) = post_column_stats(serde_json::json!({
            "ion": "O VI",
            "size": 64,
            "demo_scale": "cgm",
            "model": "c17-fg11"
        }))
        .await;
        let (st23, j23) = post_column_stats(serde_json::json!({
            "ion": "O VI",
            "size": 64,
            "demo_scale": "cgm",
            "model": "c23-fg20"
        }))
        .await;
        assert_eq!(st17, StatusCode::OK, "{j17}");
        assert_eq!(st23, StatusCode::OK, "{j23}");
        assert_eq!(j17["model"], "c17-fg11");
        assert_eq!(j23["model"], "c23-fg20");
        assert!(
            j17["cddf_count"] != j23["cddf_count"]
                || j17["cddf_log_n"] != j23["cddf_log_n"]
                || j17["covering"] != j23["covering"],
            "Expected distinct O VI column statistics between c17-fg11 and c23-fg20"
        );

        let (st_bad, _) = post_column_stats(serde_json::json!({
            "ion": "O VI",
            "size": 64,
            "demo_scale": "cgm",
            "model": "nonexistent-model"
        }))
        .await;
        assert_eq!(st_bad, StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_column_stats_zero_meta_rvir_returns_positive_rvir() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-zero-rvir-test"),
        );
        let mut snap = cgs_core::snapshot::GasSnapshot::generate_synthetic_cgm(2048, 7);
        snap.meta.rvir_kpc = 0.0;
        state.load_snapshot_blocking(snap, "synthetic-zero-rvir".into());
        let app = build_router(state);
        let body = serde_json::json!({ "ion": "O VI", "size": 32 });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/projections/column-stats")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let rvir = json["rvir_kpc"].as_f64().unwrap();
        let half_extent = json["half_extent_kpc"].as_f64().unwrap();
        let edges = json["r_rvir_edges"].as_array().unwrap();
        let r_outer_kpc = edges.last().unwrap().as_f64().unwrap() * rvir;
        assert!(rvir > 0.0, "rvir_kpc must be positive, got {rvir}");
        assert!(
            (r_outer_kpc - half_extent).abs() < 1e-6,
            "r_rvir_edges * rvir_kpc ({r_outer_kpc}) should recover half_extent_kpc ({half_extent})"
        );
    }

    async fn post_json(
        router: axum::Router,
        uri: &str,
        body: serde_json::Value,
        accept: Option<&str>,
    ) -> (StatusCode, axum::http::HeaderMap, axum::body::Bytes) {
        let mut builder = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json");
        if let Some(a) = accept {
            builder = builder.header(header::ACCEPT, a);
        }
        let resp = router
            .oneshot(builder.body(Body::from(body.to_string())).unwrap())
            .await
            .unwrap();
        let status = resp.status();
        let headers = resp.headers().clone();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        (status, headers, bytes)
    }

    #[tokio::test]
    async fn test_api_projections_map_all_kinds_exact_deposition_binary_and_errors() {
        // 1. Every ProjectionMapKind including xray_sb alias, xray_hard, t_sl, ksz, hi_column, hi_moment1, n_ovi
        let (st, _, bytes) = post_json(
            test_router(),
            "/api/projections/map",
            serde_json::json!({
                "maps": [
                    "xray_sb", "xray_hard", "t_sl", "compton_y",
                    "ksz", "frb_dm", "faraday_rm", "hi_column",
                    "hi_moment1", "n_ovi"
                ],
                "size": 32,
                "view": "face",
                "demo_scale": "cgm",
                "deposition": "exact_cubic"
            }),
            None,
        )
        .await;
        assert_eq!(st, StatusCode::OK);
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["deposition"], "exact_cubic");
        let maps = json["maps"].as_array().unwrap();
        assert_eq!(maps.len(), 10);
        let kinds: Vec<&str> = maps.iter().map(|m| m["kind"].as_str().unwrap()).collect();
        assert_eq!(
            kinds,
            vec![
                "xray_soft",
                "xray_hard",
                "t_sl",
                "compton_y",
                "ksz",
                "frb_dm",
                "faraday_rm",
                "hi_column",
                "hi_moment1",
                "n_ovi",
            ]
        );

        // 2. exact_wendland deposition + Accept: application/x-cgs-bin binary parity
        let bin_req = serde_json::json!({
            "maps": ["xray_sb", "xray_hard", "hi_column"],
            "size": 32,
            "view": "face",
            "demo_scale": "icm",
            "deposition": "exact_wendland"
        });
        let (st_json, _, b_json) =
            post_json(test_router(), "/api/projections/map", bin_req.clone(), None).await;
        let (st_bin, hdr_bin, b_bin) = post_json(
            test_router(),
            "/api/projections/map",
            bin_req,
            Some("application/x-cgs-bin"),
        )
        .await;
        assert_eq!(st_json, StatusCode::OK);
        assert_eq!(st_bin, StatusCode::OK);
        assert_eq!(
            hdr_bin.get(header::CONTENT_TYPE).unwrap(),
            "application/x-cgs-bin"
        );
        let v_json: serde_json::Value = serde_json::from_slice(&b_json).unwrap();
        let v_bin = crate::binary_payload::tests::decode(&b_bin);
        assert_eq!(v_json["deposition"], "exact_wendland");
        assert_eq!(v_bin["deposition"], "exact_wendland");
        assert_eq!(v_json["maps"].as_array().unwrap().len(), 3);
        assert_eq!(v_bin["maps"].as_array().unwrap().len(), 3);
        let arr_j = v_json["maps"][0]["values"].as_array().unwrap();
        let arr_b = v_bin["maps"][0]["values"].as_array().unwrap();
        assert_eq!(arr_j.len(), arr_b.len());
        for (a, b) in arr_j.iter().zip(arr_b.iter()) {
            let fa = a.as_f64().unwrap();
            let fb = b.as_f64().unwrap();
            assert!(((fa - fb) / fa.abs().max(1e-38)).abs() < 1e-6);
        }

        // 3. 409 Conflict when demo_scale == "active" with no loaded snapshot
        let (st_409, _, _) = post_json(
            test_router(),
            "/api/projections/map",
            serde_json::json!({ "maps": ["xray_sb"], "demo_scale": "active" }),
            None,
        )
        .await;
        assert_eq!(st_409, StatusCode::CONFLICT);

        // 4. 400 Bad Request validation paths
        let too_many: Vec<String> = vec![
            "xray_soft", "xray_hard", "t_sl", "compton_y", "ksz", "frb_dm",
            "faraday_rm", "hi_column", "hi_moment1", "n_ovi", "n_civ", "n_mgii",
            "n_nv",
        ]
        .into_iter()
        .map(String::from)
        .collect();
        for bad_body in [
            serde_json::json!({ "maps": ["nonexistent_map"], "demo_scale": "icm" }),
            serde_json::json!({ "maps": too_many, "demo_scale": "icm" }),
            serde_json::json!({ "maps": ["xray_soft"], "deposition": "bogus", "demo_scale": "icm" }),
            serde_json::json!({ "maps": ["xray_soft"], "model": "bogus-model", "demo_scale": "icm" }),
            serde_json::json!({ "maps": ["xray_soft"], "half_extent_kpc": 0.0, "demo_scale": "icm" }),
            serde_json::json!({ "maps": ["xray_soft"], "half_extent_kpc": -10.0, "demo_scale": "icm" }),
        ] {
            let (st_bad, _, _) =
                post_json(test_router(), "/api/projections/map", bad_body, None).await;
            assert_eq!(st_bad, StatusCode::BAD_REQUEST);
        }
    }

    #[tokio::test]
    async fn test_api_projections_fits_xray_sb_hard_active_conflict_and_validation() {
        // 1. 409 Conflict on demo_scale="active" with no active snapshot loaded
        let (st_409, _, _) = post_json(
            test_router(),
            "/api/projections/fits",
            serde_json::json!({
                "map": "xray_soft",
                "size": 32,
                "demo_scale": "active"
            }),
            None,
        )
        .await;
        assert_eq!(st_409, StatusCode::CONFLICT);

        // 2. xray_sb, xray_soft, and xray_hard FITS export roundtrip with proper BUNIT
        for (req_name, canon_id) in [
            ("xray_sb", "xray_soft"),
            ("xray_soft", "xray_soft"),
            ("xray_hard", "xray_hard"),
        ] {
            let (st, hdrs, bytes) = post_json(
                test_router(),
                "/api/projections/fits",
                serde_json::json!({
                    "map": req_name,
                    "size": 32,
                    "view": "face",
                    "demo_scale": "icm"
                }),
                None,
            )
            .await;
            assert_eq!(st, StatusCode::OK, "failed for {req_name}");
            let disp = hdrs
                .get(header::CONTENT_DISPOSITION)
                .unwrap()
                .to_str()
                .unwrap();
            assert!(disp.contains(&format!("cgs_{canon_id}.fits")), "{disp}");
            let summary = cgs_core::fits_export::inspect_fits_header(&bytes).unwrap();
            assert_eq!(summary.bunit, "erg s^-1 cm^-2 arcmin^-2");
            assert_eq!(summary.axes, vec![32, 32]);
            let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
            assert_eq!((cube.nx, cube.ny, cube.nz), (32, 32, 1));
            assert!(cube.vmax > 0.0);
        }

        // 3. 400 Bad Request validation paths
        for bad_body in [
            serde_json::json!({ "map": "bogus_map", "demo_scale": "icm" }),
            serde_json::json!({ "map": "xray_soft", "deposition": "bogus", "demo_scale": "icm" }),
            serde_json::json!({ "map": "xray_soft", "model": "bogus", "demo_scale": "icm" }),
            serde_json::json!({ "map": "xray_soft", "half_extent_kpc": 0.0, "demo_scale": "icm" }),
            serde_json::json!({ "map": "xray_soft", "half_extent_kpc": -5.0, "demo_scale": "icm" }),
        ] {
            let (st_bad, _, _) =
                post_json(test_router(), "/api/projections/fits", bad_body, None).await;
            assert_eq!(st_bad, StatusCode::BAD_REQUEST);
        }
    }

    #[tokio::test]
    async fn test_api_xray_microcalorimeter_geometry_validation_fe_k_and_periodic_beam() {
        // 1. 400 Bad Request on non-positive half_extent_kpc or aperture_kpc
        for bad_body in [
            serde_json::json!({ "half_extent_kpc": 0.0, "demo_scale": "icm" }),
            serde_json::json!({ "half_extent_kpc": -10.0, "demo_scale": "icm" }),
            serde_json::json!({ "aperture_kpc": 0.0, "demo_scale": "icm" }),
            serde_json::json!({ "aperture_kpc": -2.5, "demo_scale": "icm" }),
        ] {
            let (st, _, _) =
                post_json(test_router(), "/api/xray/microcalorimeter", bad_body, None).await;
            assert_eq!(st, StatusCode::BAD_REQUEST);
        }

        // 2. "fe_k" alias accepted and mapped to FeXXV
        let (st_fek, _, b_fek) = post_json(
            test_router(),
            "/api/xray/microcalorimeter",
            serde_json::json!({
                "instrument": "XRISM",
                "line_complex": "fe_k",
                "demo_scale": "icm"
            }),
            None,
        )
        .await;
        assert_eq!(st_fek, StatusCode::OK);
        let j_fek: serde_json::Value = serde_json::from_slice(&b_fek).unwrap();
        assert_eq!(j_fek["line_complex"], "FeXXV");

        // 3. Periodic seam invariance for both beam extraction and multi-messenger SALSA sightline
        let box_l = 100.0_f64;
        let build_periodic = |center: [f64; 3]| {
            let mut snap = cgs_core::snapshot::GasSnapshot::generate_synthetic_icm(4 * 4 * 4, 55);
            snap.meta.periodic = true;
            snap.meta.box_size_kpc = box_l;
            snap.meta.center_kpc = center;
            snap.meta.rvir_kpc = 20.0;
            snap.sfr_msun_yr.fill(0.0);
            for i in 0..snap.len() {
                let lx = ((i % 4) as f64 - 1.5) * 25.0;
                let ly = (((i / 4) % 4) as f64 - 1.5) * 25.0;
                let lz = ((i / 16) as f64 - 1.5) * 25.0;
                snap.x_kpc[i] = (lx + center[0]).rem_euclid(box_l) as f32;
                snap.y_kpc[i] = (ly + center[1]).rem_euclid(box_l) as f32;
                snap.z_kpc[i] = (lz + center[2]).rem_euclid(box_l) as f32;
                snap.nh_cm3[i] = 1.0e-3;
                snap.ne_cm3[i] = 1.16e-3;
                snap.temp_k[i] = 3.0e7;
                snap.metallicity_zsun[i] = 0.5;
            }
            snap
        };
        let state_c = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-periodic-xray-c"),
        );
        state_c.load_snapshot_blocking(build_periodic([50.0, 50.0, 50.0]), "centered".into());
        let state_s = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-periodic-xray-s"),
        );
        state_s.load_snapshot_blocking(build_periodic([2.0, 98.0, 2.0]), "seam".into());

        let req_body = serde_json::json!({
            "instrument": "xrism_resolve",
            "line_complex": "FeXXV",
            "view": "xy",
            "half_extent_kpc": 25.0,
            "aperture_kpc": 20.0,
            "demo_scale": "active"
        });
        let (st_c, _, b_c) = post_json(
            build_router(state_c),
            "/api/xray/microcalorimeter",
            req_body.clone(),
            None,
        )
        .await;
        let (st_s, _, b_s) =
            post_json(build_router(state_s), "/api/xray/microcalorimeter", req_body, None).await;
        assert_eq!(st_c, StatusCode::OK);
        assert_eq!(st_s, StatusCode::OK);
        let jc: serde_json::Value = serde_json::from_slice(&b_c).unwrap();
        let js: serde_json::Value = serde_json::from_slice(&b_s).unwrap();
        let dm_c = jc["beam_dm_pc_cm3"].as_f64().unwrap();
        let dm_s = js["beam_dm_pc_cm3"].as_f64().unwrap();
        assert!(dm_c > 0.0);
        assert!(
            ((dm_c - dm_s) / dm_c).abs() < 1e-6,
            "periodic seam beam_dm mismatch: {dm_c} vs {dm_s}"
        );
        let lx_c = jc["lx_soft_erg_s"].as_f64().unwrap();
        let lx_s = js["lx_soft_erg_s"].as_f64().unwrap();
        assert!(lx_c > 0.0);
        assert!(
            ((lx_c - lx_s) / lx_c).abs() < 1e-6,
            "periodic seam lx_soft mismatch: {lx_c} vs {lx_s}"
        );
    }
}
