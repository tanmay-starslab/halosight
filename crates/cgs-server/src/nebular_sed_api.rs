//! Axum HTTP handlers for Wave 41A (Issue #160 — JWST NIRSpec/MIRI & ALMA Nebular/Dust Observatory):
//! - `POST /api/nebular-sed/analyze` — Full combined BPT/WHAN emission-line maps, Balmer $E(B-V)$,
//!   radial $12+\log(\mathrm{O/H})(R)$ gradients, energy-balanced UV–Submm SED, JWST/ALMA photometry,
//!   CSV & ApJ LaTeX exports.
//! - `POST /api/nebular/bpt` — Spatially resolved 2D emission-line maps, BPT/WHAN classification,
//!   Balmer decrement $E(B-V)$ map, and radial metallicity gradients.
//! - `POST /api/nebular/sed` — Fast energy-balanced panchromatic UV–Submm SED & JWST/ALMA filter
//!   photometry (supports interactive live redshift $z = 0 \to 10$ sliding).
//! - `POST /api/nebular/fits` — Standards-compliant 2D FITS/WCS binary export (`ha`, `hb`, `oiii`,
//!   `nii`, `sii`, `oii`, `oi`, `ebv`, `bpt_class`, `oh_true`, `oh_o3n2`).

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    nebular_sed::{
        analyze_nebular_and_sed, compute_broadband_sed, compute_nebular_bpt,
        export_nebular_map_fits, format_nebular_apj_latex, format_nebular_csv,
        generate_demo_nebular_disk, generate_demo_starburst_ulirg, DustLaw, NebularBptResult,
        NebularFitsLayer, NebularSedAnalysisResult, NebularSedRequest, SedResult,
    },
    raycast::SpatialIndex,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

const DEMO_NEBULAR_CELLS: usize = 24_000;

static DEMO_NEBULAR_DISK_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_STARBURST_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();

fn get_demo_nebular_snapshot(preset: &str) -> Arc<LoadedSnapshot> {
    match preset.trim().to_ascii_lowercase().as_str() {
        "demo_starburst" | "starburst" | "ulirg" | "demo_starburst_ulirg" => {
            Arc::clone(DEMO_STARBURST_SNAP.get_or_init(|| {
                let snap = generate_demo_starburst_ulirg(DEMO_NEBULAR_CELLS);
                let index = SpatialIndex::build(&snap);
                Arc::new(LoadedSnapshot {
                    snapshot: snap,
                    index,
                    source: "demo_starburst".to_string(),
                    version: 0,
                })
            }))
        }
        _ => Arc::clone(DEMO_NEBULAR_DISK_SNAP.get_or_init(|| {
            let snap = generate_demo_nebular_disk(DEMO_NEBULAR_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_nebular_disk".to_string(),
                version: 0,
            })
        })),
    }
}

fn resolve_nebular_snapshot(
    state: &AppState,
    source_req: Option<&str>,
) -> Result<(Arc<LoadedSnapshot>, String, Option<f64>), Response> {
    let key = source_req
        .map(|s| s.trim().to_ascii_lowercase().replace('-', "_"))
        .unwrap_or_default();
    match key.as_str() {
        "demo_starburst" | "starburst" | "ulirg" | "demo_starburst_ulirg" => Ok((
            get_demo_nebular_snapshot("demo_starburst"),
            "demo_starburst".to_string(),
            Some(16.0),
        )),
        "demo_nebular_disk" | "demo_disk" | "disk" | "demo_cgm_disk" => Ok((
            get_demo_nebular_snapshot("demo_nebular_disk"),
            "demo_nebular_disk".to_string(),
            Some(16.0),
        )),
        // the lines and the dust heating follow the star formation; recorded zeros are a result, no record is not
        "active" | "" => match state.active_snapshot().and_then(|l| {
            let recorded = l.snapshot.sfr_msun_yr.len() == l.snapshot.len();
            if recorded || crate::api_helpers::is_demo(&l.snapshot) { Ok(l) } else { Err(crate::NoData::Sfr) }
        }) {
            Ok(l) => Ok((l, "active".to_string(), None)),
            Err(e) => Err(e.into_response()),
        },
        _ => Err(crate::api_helpers::bad_request(format!(
            "Unknown source '{}'. Use active or demo_nebular_disk, demo_starburst",
            crate::api_helpers::truncate_error_value(&key, 64)
        ))),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct NebularSedApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub dust_law: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub agn_eddington_override: Option<f64>,
    #[serde(default)]
    pub dust_temp_cold_k: Option<f64>,
    #[serde(default)]
    pub dust_beta: Option<f64>,
    #[serde(default)]
    pub pah_fraction: Option<f64>,
    #[serde(default)]
    pub n_radial_bins: Option<usize>,
}

#[derive(Debug, Deserialize, Default)]
pub struct NebularFitsApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub layer: Option<String>,
    #[serde(default)]
    pub size: Option<usize>,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub dust_law: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct NebularSedApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub analysis: NebularSedAnalysisResult,
    pub csv: String,
    pub apj_latex: String,
}

#[derive(Debug, Serialize)]
pub struct NebularBptApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: NebularBptResult,
}

#[derive(Debug, Serialize)]
pub struct NebularSedOnlyApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: SedResult,
}

fn build_core_request(
    req: &NebularSedApiRequest,
    default_half_ext: Option<f64>,
    snap_redshift: f64,
) -> Result<NebularSedRequest, String> {
    let dust_law = match req.dust_law.as_deref() {
        Some(raw) if !raw.trim().is_empty() => {
            DustLaw::from_name(raw).ok_or_else(|| format!("Unsupported dust law '{raw}'"))?
        }
        _ => DustLaw::Calzetti2000,
    };
    let z = req.redshift.unwrap_or(snap_redshift).clamp(0.0, 12.0);
    Ok(NebularSedRequest {
        size: req.size.unwrap_or(96).clamp(32, 192),
        half_extent_kpc: req.half_extent_kpc.or(default_half_ext),
        view: req.view.clone().unwrap_or_else(|| "face".to_string()),
        dust_law,
        redshift: z,
        agn_eddington_override: req
            .agn_eddington_override
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(0.0, 10.0)),
        dust_temp_cold_k: req
            .dust_temp_cold_k
            .filter(|v| v.is_finite())
            .map(|v| v.clamp(10.0, 200.0)),
        dust_beta: req.dust_beta.unwrap_or(1.8).clamp(1.0, 2.5),
        pah_fraction: req.pah_fraction.unwrap_or(0.045).clamp(0.005, 0.12),
        n_radial_bins: req.n_radial_bins.unwrap_or(12).clamp(6, 24),
    })
}

/// `POST /api/nebular-sed/analyze` — Unified full JWST/ALMA Nebular BPT + Metallicity + UV–Submm SED analysis.
pub async fn nebular_sed_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<NebularSedApiRequest>,
) -> Response {
    let (loaded, source, default_half_ext) = match resolve_nebular_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    // the starlight of the spectrum; line ratios alone need none
    if let Err(e) = crate::api_helpers::need_star_populations(&loaded.snapshot) {
        return e.into_response();
    }
    let core_req = match build_core_request(&req, default_half_ext, loaded.snapshot.meta.redshift) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let analysis = analyze_nebular_and_sed(&loaded.snapshot, &core_req);
        let csv = format_nebular_csv(&analysis);
        let apj_latex = format_nebular_apj_latex(&analysis);
        (analysis, csv, apj_latex)
    })
    .await;

    match res {
        Ok((analysis, csv, apj_latex)) => Json(NebularSedApiResponse {
            source,
            analysis,
            csv,
            apj_latex,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Nebular/SED analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/nebular/bpt` — Compute 2D emission-line maps, BPT/WHAN classification, Balmer $E(B-V)$ & radial metallicity gradient.
pub async fn nebular_bpt_handler(
    State(state): State<AppState>,
    Json(req): Json<NebularSedApiRequest>,
) -> Response {
    let (loaded, source, default_half_ext) = match resolve_nebular_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let core_req = match build_core_request(&req, default_half_ext, loaded.snapshot.meta.redshift) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || compute_nebular_bpt(&loaded.snapshot, &core_req))
        .await;

    match res {
        Ok(result) => Json(NebularBptApiResponse { source, result }).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Nebular BPT task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/nebular/sed` — Fast energy-balanced panchromatic UV–Submm SED & JWST/ALMA filter photometry.
pub async fn nebular_sed_only_handler(
    State(state): State<AppState>,
    Json(req): Json<NebularSedApiRequest>,
) -> Response {
    let (loaded, source, default_half_ext) = match resolve_nebular_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    // the starlight of the spectrum; line ratios alone need none
    if let Err(e) = crate::api_helpers::need_star_populations(&loaded.snapshot) {
        return e.into_response();
    }
    let core_req = match build_core_request(&req, default_half_ext, loaded.snapshot.meta.redshift) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res =
        tokio::task::spawn_blocking(move || compute_broadband_sed(&loaded.snapshot, &core_req, None))
            .await;

    match res {
        Ok(result) => Json(NebularSedOnlyApiResponse { source, result }).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Broadband SED task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/nebular/fits` — Export standards-compliant 2D FITS/WCS map (`ha`, `hb`, `oiii`, `nii`, `ebv`, `bpt_class`, `oh_true`, `oh_o3n2`).
pub async fn nebular_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<NebularFitsApiRequest>,
) -> Response {
    let layer = match req.layer.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match NebularFitsLayer::from_name(raw) {
            Some(l) => l,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported nebular FITS layer '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => NebularFitsLayer::Ha,
    };

    let dust_law = match req.dust_law.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match DustLaw::from_name(raw) {
            Some(d) => d,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported dust law '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => DustLaw::Calzetti2000,
    };

    let (loaded, source, default_half_ext) = match resolve_nebular_snapshot(&state, req.source.as_deref()) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let core_req = NebularSedRequest {
        size: req.size.unwrap_or(96).clamp(32, 192),
        half_extent_kpc: req.half_extent_kpc.or(default_half_ext),
        view: req.view.clone().unwrap_or_else(|| "face".to_string()),
        dust_law,
        redshift: req.redshift.unwrap_or(loaded.snapshot.meta.redshift).clamp(0.0, 12.0),
        ..Default::default()
    };

    let demo = if source.starts_with("demo") { "" } else { crate::api_helpers::demo_prefix(&loaded.snapshot) };
    let res = tokio::task::spawn_blocking(move || {
        let bpt = compute_nebular_bpt(&loaded.snapshot, &core_req);
        export_nebular_map_fits(&bpt, layer)
    })
    .await;

    match res {
        Ok(bytes) => {
            let filename = format!("{demo}cgs_nebular_{}_{}.fits", source, layer.id());
            let mut headers = HeaderMap::new();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/fits"));
            if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
            (StatusCode::OK, headers, bytes).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Nebular FITS export failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn test_nebular_sed_analyze_and_fits_endpoints() {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w41a-test"));
        let app = build_router(state);

        // 1. Unified /api/nebular-sed/analyze
        let req = Request::builder()
            .method("POST")
            .uri("/api/nebular-sed/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"source":"demo_nebular_disk","size":48,"redshift":1.5,"dust_law":"calzetti2000"}"#,
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["source"], "demo_nebular_disk");
        assert!(json["bpt"]["fractions"]["n_detected"].as_u64().unwrap() > 100);
        assert!(json["sed"]["energy_balance_rel_err"].as_f64().unwrap() < 0.01);
        assert!(json["sed"]["filters"].as_array().unwrap().len() >= 20);
        assert!(json["csv"].as_str().unwrap().contains("jwst_f444w"));

        // 2. Fast /api/nebular/sed at z=4.0
        let req_sed = Request::builder()
            .method("POST")
            .uri("/api/nebular/sed")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"source":"demo_starburst","redshift":4.0}"#))
            .unwrap();
        let resp_sed = app.clone().oneshot(req_sed).await.unwrap();
        assert_eq!(resp_sed.status(), StatusCode::OK);
        let sed_bytes = resp_sed.into_body().collect().await.unwrap().to_bytes();
        let sed_json: serde_json::Value = serde_json::from_slice(&sed_bytes).unwrap();
        assert!((sed_json["redshift"].as_f64().unwrap() - 4.0).abs() < 1e-6);
        assert!(sed_json["l_ir_lsun"].as_f64().unwrap() > 1.0e9);

        // 3. Binary /api/nebular/fits
        let req_fits = Request::builder()
            .method("POST")
            .uri("/api/nebular/fits")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"source":"demo_nebular_disk","layer":"ebv","size":48}"#))
            .unwrap();
        let resp_fits = app.oneshot(req_fits).await.unwrap();
        assert_eq!(resp_fits.status(), StatusCode::OK);
        let fits_bytes = resp_fits.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(fits_bytes.len() % 2880, 0);
        assert!(fits_bytes.starts_with(b"SIMPLE  ="));
    }
}
