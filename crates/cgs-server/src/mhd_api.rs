//! Axum HTTP handlers for Wave 44A:
//! - `POST /api/mhd/analyze` — Unified 3D MHD Topology, Fast-LIC, 3D RK4 Streamlines,
//!   3D FFT MHD Turbulence Spectra ($E_K, E_B$, Helmholtz–Hodge), Radial $\beta(r)$ Profile,
//!   Brentjens & de Bruyn (2005) Faraday RM Synthesis + RM-CLEAN, CSV & ApJ LaTeX export.
//! - `POST /api/mhd/lic-slice` — 2D Cabral & Leedom (1993) LIC texture & scalar overlays.
//! - `POST /api/mhd/streamlines` — 3D RK4 magnetic field-line tracer & helicity diagnostics.
//! - `POST /api/mhd/turbulence` — 3D FFT turbulence spectra & Helmholtz–Hodge decomposition.
//! - `POST /api/mhd/rm-synthesis` — Single-sightline or custom $(f, Q, U)$ RM Synthesis + RM-CLEAN.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    mhd_topology::{
        analyze_mhd_topology, compute_mhd_lic_slice, compute_mhd_turbulence, deposit_mhd_grid,
        format_mhd_apj_latex, format_mhd_csv, generate_demo_mhd_cluster, generate_demo_mhd_dynamo,
        run_rm_synthesis, synthesize_burn_slab_channels, synthesize_sightline_rm_channels,
        trace_3d_streamlines, MhdAnalysisRequest, MhdAnalysisResult, RmChannelInput, RmRadioBand,
        RmSynthesisResult, SliceAxis,
    },
    raycast::SpatialIndex,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

const DEMO_MHD_CELLS: usize = 24_000;

static DEMO_MHD_DYNAMO_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_MHD_CLUSTER_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();

fn get_demo_mhd_snapshot(preset: &str) -> Arc<LoadedSnapshot> {
    match preset.trim().to_ascii_lowercase().as_str() {
        "demo_icm_cluster" | "icm" | "cluster" => {
            Arc::clone(DEMO_MHD_CLUSTER_SNAP.get_or_init(|| {
                let snap = generate_demo_mhd_cluster(DEMO_MHD_CELLS);
                let index = SpatialIndex::build(&snap);
                Arc::new(LoadedSnapshot {
                    snapshot: snap,
                    index,
                    source: "demo_icm_cluster".to_string(),
                    version: 0,
                })
            }))
        }
        _ => Arc::clone(DEMO_MHD_DYNAMO_SNAP.get_or_init(|| {
            let snap = generate_demo_mhd_dynamo(DEMO_MHD_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_turbulent_dynamo".to_string(),
                version: 0,
            })
        })),
    }
}

fn resolve_mhd_snapshot(
    state: &AppState,
    source_req: Option<&str>,
) -> Result<(Arc<LoadedSnapshot>, String, bool), Response> {
    let key = source_req
        .map(|s| s.trim().to_ascii_lowercase().replace('-', "_"))
        .unwrap_or_default();
    match key.as_str() {
        "demo_icm_cluster" | "icm" | "cluster" => Ok((
            get_demo_mhd_snapshot("demo_icm_cluster"),
            "demo_icm_cluster".to_string(),
            false,
        )),
        "demo_burn_slab" | "burn_slab" | "slab" => Ok((
            get_demo_mhd_snapshot("demo_turbulent_dynamo"),
            "demo_burn_slab".to_string(),
            true,
        )),
        "demo_turbulent_dynamo" | "turbulent_dynamo" | "dynamo" => Ok((
            get_demo_mhd_snapshot("demo_turbulent_dynamo"),
            "demo_turbulent_dynamo".to_string(),
            false,
        )),
        "active" | "" => match state.active_snapshot().and_then(|l| crate::api_helpers::need_bfield(&l.snapshot).map(|()| l)) {
            Ok(l) => Ok((l, "active".to_string(), false)),
            Err(e) => Err(e.into_response()),
        },
        _ => Err(crate::api_helpers::bad_request(format!(
            "Unknown source '{}'. Use active or demo_turbulent_dynamo, demo_icm_cluster, demo_burn_slab",
            crate::api_helpers::truncate_error_value(&key, 64)
        ))),
    }
}

fn parse_rm_band(raw: Option<&str>) -> Result<RmRadioBand, String> {
    match raw {
        Some(s) if !s.trim().is_empty() => {
            RmRadioBand::from_name(s).ok_or_else(|| format!("Unsupported RM radio band '{s}'"))
        }
        _ => Ok(RmRadioBand::VlaLs),
    }
}

#[derive(Debug, Deserialize)]
pub struct MhdAnalyzeApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub axis: Option<String>,
    #[serde(default)]
    pub slice_depth_frac: Option<f64>,
    #[serde(default)]
    pub lic_size: Option<usize>,
    #[serde(default)]
    pub lic_kernel_len: Option<usize>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub num_streamlines: Option<usize>,
    #[serde(default)]
    pub rm_band: Option<String>,
    #[serde(default)]
    pub sightline_nx: Option<f64>,
    #[serde(default)]
    pub sightline_ny: Option<f64>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct MhdAnalyzeApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: MhdAnalysisResult,
    pub csv: String,
    pub apj_latex: String,
}

#[derive(Debug, Deserialize)]
pub struct MhdLicSliceApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub axis: Option<String>,
    #[serde(default)]
    pub slice_depth_frac: Option<f64>,
    #[serde(default)]
    pub lic_size: Option<usize>,
    #[serde(default)]
    pub lic_kernel_len: Option<usize>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct MhdStreamlinesApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub num_streamlines: Option<usize>,
    #[serde(default)]
    pub custom_seeds: Option<Vec<[f64; 3]>>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct MhdTurbulenceApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
}

#[derive(Debug, Deserialize)]
pub struct MhdRmSynthesisApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub axis: Option<String>,
    #[serde(default)]
    pub rm_band: Option<String>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub sightline_nx: Option<f64>,
    #[serde(default)]
    pub sightline_ny: Option<f64>,
    #[serde(default)]
    pub phi_max: Option<f64>,
    #[serde(default)]
    pub n_phi: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Optional custom multi-channel $(f_{\rm MHz}, Q, U, w)$ table overriding snapshot sightline.
    #[serde(default)]
    pub channels: Option<Vec<RmChannelInput>>,
}

#[derive(Debug, Serialize)]
pub struct MhdRmSynthesisApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: RmSynthesisResult,
}

/// `POST /api/mhd/analyze` — Unified Wave 44A MHD LIC + 3D Streamlines + 3D FFT Turbulence + RM Synthesis.
pub async fn mhd_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<MhdAnalyzeApiRequest>,
) -> Response {
    let rm_band = match parse_rm_band(req.rm_band.as_deref()) {
        Ok(b) => b,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    let (loaded, source, burn_slab_mode) = match resolve_mhd_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let axis = req
        .axis
        .as_deref()
        .map(SliceAxis::from_name)
        .unwrap_or(SliceAxis::Z);

    let core_req = MhdAnalysisRequest {
        axis,
        slice_depth_frac: req.slice_depth_frac.unwrap_or(0.0).clamp(-1.0, 1.0),
        lic_size: req.lic_size.unwrap_or(128).clamp(48, 256),
        lic_kernel_len: req.lic_kernel_len.unwrap_or(14).clamp(4, 40),
        grid_n: req.grid_n.unwrap_or(32).clamp(16, 64),
        num_streamlines: req.num_streamlines.unwrap_or(28).clamp(6, 64),
        rm_band,
        sightline_nx: req.sightline_nx.unwrap_or(0.56).clamp(0.02, 0.98),
        sightline_ny: req.sightline_ny.unwrap_or(0.54).clamp(0.02, 0.98),
        half_extent_kpc: req.half_extent_kpc,
        burn_slab_mode,
    };

    let res = tokio::task::spawn_blocking(move || {
        let out = analyze_mhd_topology(&loaded.snapshot, &core_req);
        let csv = format_mhd_csv(&out);
        let apj_latex = format_mhd_apj_latex(&out);
        (out, csv, apj_latex)
    })
    .await;

    match res {
        Ok((result, csv, apj_latex)) => Json(MhdAnalyzeApiResponse {
            source,
            result,
            csv,
            apj_latex,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("MHD analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/mhd/lic-slice` — Fast 2D LIC magnetic drapery map + scalar tints.
pub async fn mhd_lic_slice_handler(
    State(state): State<AppState>,
    Json(req): Json<MhdLicSliceApiRequest>,
) -> Response {
    let (loaded, source, _) = match resolve_mhd_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let axis = req
        .axis
        .as_deref()
        .map(SliceAxis::from_name)
        .unwrap_or(SliceAxis::Z);
    let depth = req.slice_depth_frac.unwrap_or(0.0).clamp(-1.0, 1.0);
    let lic_size = req.lic_size.unwrap_or(128).clamp(48, 256);
    let kernel_len = req.lic_kernel_len.unwrap_or(14).clamp(4, 40);
    let grid_n = req.grid_n.unwrap_or(32).clamp(16, 64);
    let half_ext = req.half_extent_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let cube = deposit_mhd_grid(&loaded.snapshot, grid_n, half_ext);
        let (j_mag, _) = cube.compute_current_and_helicity();
        compute_mhd_lic_slice(&cube, &j_mag, axis, depth, lic_size, kernel_len)
    })
    .await;

    match res {
        Ok(lic) => Json(serde_json::json!({ "source": source, "lic": lic })).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("LIC slice failed: {e}") })),
        )
            .into_response(),
    }
}

const MAX_MHD_CUSTOM_SEEDS: usize = 96;
const MAX_MHD_RM_CHANNELS: usize = 4_096;
const MIN_MHD_N_PHI: usize = 101;
const MAX_MHD_N_PHI: usize = 1_201;

/// `POST /api/mhd/streamlines` — Trace 3D RK4 magnetic field lines & helicity diagnostics.
pub async fn mhd_streamlines_handler(
    State(state): State<AppState>,
    Json(req): Json<MhdStreamlinesApiRequest>,
) -> Response {
    if let Some(ref seeds) = req.custom_seeds {
        if seeds.len() > MAX_MHD_CUSTOM_SEEDS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "custom_seeds length {} exceeds maximum {MAX_MHD_CUSTOM_SEEDS}",
                        seeds.len()
                    )
                })),
            )
                .into_response();
        }
        if seeds
            .iter()
            .any(|s| !s[0].is_finite() || !s[1].is_finite() || !s[2].is_finite())
        {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "custom_seeds coordinates must all be finite numbers"
                })),
            )
                .into_response();
        }
    }
    let (loaded, source, _) = match resolve_mhd_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let grid_n = req.grid_n.unwrap_or(32).clamp(16, 64);
    let num_lines = req.num_streamlines.unwrap_or(28).clamp(6, 96);
    let seeds = req.custom_seeds;
    let half_ext = req.half_extent_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let cube = deposit_mhd_grid(&loaded.snapshot, grid_n, half_ext);
        let (j_mag, helicity) = cube.compute_current_and_helicity();
        trace_3d_streamlines(&cube, &j_mag, &helicity, num_lines, seeds.as_deref())
    })
    .await;

    match res {
        Ok(streamlines) => {
            Json(serde_json::json!({ "source": source, "streamlines": streamlines }))
                .into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Streamlines task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/mhd/turbulence` — 3D FFT MHD turbulence power spectra & Helmholtz–Hodge split.
pub async fn mhd_turbulence_handler(
    State(state): State<AppState>,
    Json(req): Json<MhdTurbulenceApiRequest>,
) -> Response {
    let (loaded, source, _) = match resolve_mhd_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let grid_n = req.grid_n.unwrap_or(32).clamp(16, 64);
    let half_ext = req.half_extent_kpc;

    let res = tokio::task::spawn_blocking(move || {
        let cube = deposit_mhd_grid(&loaded.snapshot, grid_n, half_ext);
        compute_mhd_turbulence(&cube)
    })
    .await;

    match res {
        Ok(turbulence) => {
            Json(serde_json::json!({ "source": source, "turbulence": turbulence })).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Turbulence task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/mhd/rm-synthesis` — Fast Brentjens & de Bruyn RM Synthesis + RM-CLEAN along a sightline or custom table.
pub async fn mhd_rm_synthesis_handler(
    State(state): State<AppState>,
    Json(req): Json<MhdRmSynthesisApiRequest>,
) -> Response {
    let rm_band = match parse_rm_band(req.rm_band.as_deref()) {
        Ok(b) => b,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };
    if let Some(ref channels) = req.channels {
        if channels.len() < 4 {
            return crate::api_helpers::bad_request("channels needs at least 4 rows");
        }
        if channels.len() > MAX_MHD_RM_CHANNELS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "channels length {} exceeds maximum {MAX_MHD_RM_CHANNELS}",
                        channels.len()
                    )
                })),
            )
                .into_response();
        }
    }
    // a table of channels needs no snapshot
    let (loaded, source, burn_slab_mode) = if req.channels.is_some() {
        (None, "channels".to_string(), false)
    } else {
        match resolve_mhd_snapshot(&state, req.source.as_deref()) {
            Ok((loaded, source, slab)) => (Some(loaded), source, slab),
            Err(resp) => return resp,
        }
    };
    let axis = req
        .axis
        .as_deref()
        .map(SliceAxis::from_name)
        .unwrap_or(SliceAxis::Z);
    let grid_n = req.grid_n.unwrap_or(32).clamp(16, 64);
    let nx = req.sightline_nx.unwrap_or(0.56).clamp(0.02, 0.98);
    let ny = req.sightline_ny.unwrap_or(0.54).clamp(0.02, 0.98);
    let phi_max = req.phi_max;
    let n_phi = req.n_phi.map(|n| n.clamp(MIN_MHD_N_PHI, MAX_MHD_N_PHI));
    let half_ext = req.half_extent_kpc;
    let custom_channels = req.channels;

    let res = tokio::task::spawn_blocking(move || {
        let Some(loaded) = loaded else {
            let ch = custom_channels.unwrap_or_default();
            return run_rm_synthesis(&ch, rm_band, phi_max, n_phi, nx, ny, 0.0, 0.0, 0.0);
        };
        let cube = deposit_mhd_grid(&loaded.snapshot, grid_n, half_ext);
        if burn_slab_mode {
            let freqs = rm_band.channel_freqs_mhz();
            let center_shift = (nx - 0.5) * 90.0 + (ny - 0.5) * 45.0;
            let phi_center = 85.0 + center_shift;
            let ch = synthesize_burn_slab_channels(&freqs, phi_center, 95.0, 1.0, 28.0);
            let sx = -cube.half_extent_kpc + nx * 2.0 * cube.half_extent_kpc;
            let sy = -cube.half_extent_kpc + ny * 2.0 * cube.half_extent_kpc;
            run_rm_synthesis(
                &ch,
                rm_band,
                phi_max.or(Some(360.0)),
                n_phi.or(Some(401)),
                nx,
                ny,
                sx,
                sy,
                phi_center,
            )
        } else {
            let (ch, scalar_rm, sx, sy) =
                synthesize_sightline_rm_channels(&cube, axis, nx, ny, rm_band);
            run_rm_synthesis(
                &ch,
                rm_band,
                phi_max,
                n_phi.or(Some(401)),
                nx,
                ny,
                sx,
                sy,
                scalar_rm,
            )
        }
    })
    .await;

    match res {
        Ok(result) => Json(MhdRmSynthesisApiResponse { source, result }).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("RM synthesis task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use cgs_core::mhd_topology::{synthesize_faraday_thin_channels, RmRadioBand};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w44a-test"));
        build_router(state)
    }

    #[tokio::test]
    async fn test_api_mhd_analyze_full_bundle() {
        let app = test_router();
        let body = serde_json::json!({
            "source": "demo_turbulent_dynamo",
            "axis": "z",
            "lic_size": 64,
            "grid_n": 16,
            "num_streamlines": 12,
            "rm_band": "vla_ls",
            "sightline_nx": 0.55,
            "sightline_ny": 0.52
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/mhd/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["source"], "demo_turbulent_dynamo");
        assert_eq!(json["lic"]["size"], 64);
        assert_eq!(json["lic"]["lic_texture"].as_array().unwrap().len(), 64 * 64);
        assert!(!json["streamlines"]["streamlines"].as_array().unwrap().is_empty());
        assert!(!json["turbulence"]["bins"].as_array().unwrap().is_empty());
        assert!(!json["turbulence"]["radial_profile"].as_array().unwrap().is_empty());
        assert!(json["rm_synthesis"]["rmsf_fwhm_rad_m2"].as_f64().unwrap() > 0.0);
        assert!(json["csv"].as_str().unwrap().contains("MHD_TURBULENCE_SPECTRUM"));
        assert!(json["apj_latex"].as_str().unwrap().contains("\\begin{deluxetable}"));
    }

    #[tokio::test]
    async fn test_api_mhd_rm_synthesis_custom_channels_recovers_85() {
        let app = test_router();
        let freqs = RmRadioBand::VlaLs.channel_freqs_mhz();
        let ch = synthesize_faraday_thin_channels(&freqs, 85.0, 1.0, 22.0);
        let body = serde_json::json!({
            "rm_band": "vla_ls",
            "phi_max": 280.0,
            "n_phi": 601,
            "channels": ch
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/mhd/rm-synthesis")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let phi_peak = json["phi_peak_rad_m2"].as_f64().unwrap();
        assert!(
            (phi_peak - 85.0).abs() < 1.0,
            "HTTP /api/mhd/rm-synthesis expected phi_peak ~ 85, got {phi_peak}"
        );
        assert_eq!(json["complexity"], "faraday_thin");
    }

    #[tokio::test]
    async fn test_api_mhd_granular_endpoints() {
        let app = test_router();
        for (uri, payload) in [
            ("/api/mhd/lic-slice", serde_json::json!({ "source": "demo_icm_cluster", "lic_size": 48, "grid_n": 16 })),
            ("/api/mhd/streamlines", serde_json::json!({ "source": "demo_turbulent_dynamo", "grid_n": 16, "num_streamlines": 8 })),
            ("/api/mhd/turbulence", serde_json::json!({ "source": "demo_turbulent_dynamo", "grid_n": 16 })),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "endpoint {uri} failed");
        }
    }

    #[tokio::test]
    async fn test_api_mhd_bounds_custom_seeds_and_rm_channels() {
        let app = test_router();

        // 1. custom_seeds > 96 rejected with 400
        let too_many_seeds: Vec<[f64; 3]> = (0..97).map(|i| [i as f64 * 0.1, 0.0, 0.0]).collect();
        let resp_seeds = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/mhd/streamlines")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "source": "demo_turbulent_dynamo",
                            "grid_n": 16,
                            "custom_seeds": too_many_seeds
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_seeds.status(), StatusCode::BAD_REQUEST);

        // 2. channels > 4096 rejected with 400
        let too_many_ch: Vec<serde_json::Value> = (0..4_097)
            .map(|i| {
                serde_json::json!({
                    "freq_mhz": 1000.0 + (i as f64) * 0.1,
                    "q": 1.0,
                    "u": 0.0,
                    "weight": 1.0
                })
            })
            .collect();
        let resp_ch = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/mhd/rm-synthesis")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "rm_band": "vla_ls",
                            "channels": too_many_ch
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ch.status(), StatusCode::BAD_REQUEST);

        // 3. Excessive n_phi is clamped to <= 1201
        let freqs = RmRadioBand::VlaLs.channel_freqs_mhz();
        let ch = synthesize_faraday_thin_channels(&freqs, 85.0, 1.0, 22.0);
        let resp_nphi = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/mhd/rm-synthesis")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "rm_band": "vla_ls",
                            "n_phi": 999_999,
                            "channels": ch
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_nphi.status(), StatusCode::OK);
        let bytes = resp_nphi.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["phi_rad_m2"].as_array().unwrap().len() <= 1_201);
    }
}
