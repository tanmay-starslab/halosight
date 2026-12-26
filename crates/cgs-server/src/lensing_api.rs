//! Axum HTTP handlers for Wave 40A:
//! - `POST /api/lensing/analyze` — 2D FFT Gravitational Lensing ($\kappa, |\gamma|, \mu, \theta_E$,
//!   critical curves & caustics, weak-lensing $\Delta\Sigma(R)$, and initial mock JWST/Euclid lensed arcs)
//! - `POST /api/lensing/raytrace` — Sub-5 ms backward ray-trace update for live interactive dragging of
//!   the background source $(\beta_x, \beta_y)$ across caustics
//! - `POST /api/lensing/fits` — Standards-compliant 2D FITS/WCS binary export (`kappa | gamma | mu | sigma | lensed_arc`)
//! - `POST /api/phase-space/analyze` — Rhee+17 Cluster Phase-Space Infall Lab & Oman+13 NFW caustic envelope.

use crate::AppState;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    lensing::{
        compute_lensing_maps, export_lensing_fits, raytrace_mock_source, LensedArcResult,
        LensingAnalysisRequest, LensingFitsLayer, LensingMapsResult, MockSourceParams,
    },
    phase_space::{analyze_phase_space, PhaseSpaceRequest, PhaseSpaceResult},
};
use serde::Deserialize;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock, RwLock};

const MAX_CACHED_LENS_GRIDS: usize = 12;

fn lensing_cache() -> &'static RwLock<HashMap<String, Arc<LensingMapsResult>>> {
    static CACHE: OnceLock<RwLock<HashMap<String, Arc<LensingMapsResult>>>> = OnceLock::new();
    CACHE.get_or_init(|| RwLock::new(HashMap::new()))
}

fn cache_put(res: Arc<LensingMapsResult>) {
    if let Ok(mut guard) = lensing_cache().write() {
        if guard.len() >= MAX_CACHED_LENS_GRIDS && !guard.contains_key(&res.cache_key) {
            if let Some(first_key) = guard.keys().next().cloned() {
                guard.remove(&first_key);
            }
        }
        guard.insert(res.cache_key.clone(), res);
    }
}

fn cache_get(key: &str) -> Option<Arc<LensingMapsResult>> {
    lensing_cache()
        .read()
        .ok()
        .and_then(|g| g.get(key).cloned())
}

#[derive(Debug, Deserialize)]
pub struct LensingRaytraceApiRequest {
    #[serde(default)]
    pub cache_key: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default = "default_z_l")]
    pub z_l: f64,
    #[serde(default = "default_z_s")]
    pub z_s: f64,
    #[serde(default = "default_grid_n")]
    pub grid_n: usize,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    pub beta_x_arcsec: f64,
    pub beta_y_arcsec: f64,
    #[serde(default)]
    pub source_re_arcsec: Option<f64>,
    #[serde(default)]
    pub source_ellip: Option<f64>,
    #[serde(default)]
    pub source_pa_deg: Option<f64>,
    #[serde(default)]
    pub source_sersic_n: Option<f64>,
    #[serde(default)]
    pub source_color: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct LensingFitsApiRequest {
    #[serde(default)]
    pub cache_key: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default = "default_z_l")]
    pub z_l: f64,
    #[serde(default = "default_z_s")]
    pub z_s: f64,
    #[serde(default = "default_grid_n")]
    pub grid_n: usize,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default)]
    pub layer: Option<String>,
    #[serde(default)]
    pub beta_x_arcsec: Option<f64>,
    #[serde(default)]
    pub beta_y_arcsec: Option<f64>,
    #[serde(default)]
    pub source_re_arcsec: Option<f64>,
}

/// The snapshot when the request asks for it; the other presets are analytic lenses.
fn lens_snapshot(state: &AppState, preset: Option<&str>) -> Result<Option<Arc<crate::LoadedSnapshot>>, crate::NoData> {
    let key = preset.unwrap_or_default().trim().to_ascii_lowercase();
    state.active_if(matches!(key.as_str(), "active" | "snapshot"))
}

fn default_z_l() -> f64 {
    0.30
}
fn default_z_s() -> f64 {
    1.50
}
fn default_grid_n() -> usize {
    128
}

/// `POST /api/lensing/analyze`
pub async fn lensing_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<LensingAnalysisRequest>,
) -> Response {
    let loaded = match lens_snapshot(&state, req.preset.as_deref()) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let res = tokio::task::spawn_blocking(move || -> Result<Arc<LensingMapsResult>, String> {
        let snap_ref = loaded
            .as_ref()
            .map(|l| (&l.snapshot, l.source.as_str()));
        let computed = Arc::new(compute_lensing_maps(snap_ref, &req)?);
        cache_put(Arc::clone(&computed));
        Ok(computed)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload.as_ref())).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Lensing solver task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/lensing/raytrace` — Ultra-fast (< 5 ms) backward ray-trace update as the user drags
/// the background source $(\beta_x, \beta_y)$ across the caustic.
pub async fn lensing_raytrace_handler(
    State(state): State<AppState>,
    Json(req): Json<LensingRaytraceApiRequest>,
) -> Response {
    if !req.beta_x_arcsec.is_finite() || !req.beta_y_arcsec.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "beta_x_arcsec and beta_y_arcsec must be finite" })),
        )
            .into_response();
    }

    // Fast path: cached deflection maps -> immediate sub-millisecond ray-trace with zero FFT
    if let Some(key) = req.cache_key.as_deref() {
        if let Some(cached) = cache_get(key) {
            let params = MockSourceParams {
                beta_x_arcsec: req.beta_x_arcsec,
                beta_y_arcsec: req.beta_y_arcsec,
                source_re_arcsec: req
                    .source_re_arcsec
                    .unwrap_or(cached.mock_arcs.source_re_arcsec),
                source_ellip: req.source_ellip.unwrap_or(cached.mock_arcs.source_ellip),
                source_pa_deg: req.source_pa_deg.unwrap_or(32.0),
                source_sersic_n: req.source_sersic_n.unwrap_or(1.2),
                source_color: req
                    .source_color
                    .clone()
                    .unwrap_or_else(|| cached.mock_arcs.source_color.clone()),
            };
            let arc: LensedArcResult = raytrace_mock_source(
                &cached.alpha_x_arcsec,
                &cached.alpha_y_arcsec,
                cached.grid_n,
                cached.half_extent_arcsec,
                &params,
            );
            return (StatusCode::OK, Json(arc)).into_response();
        }
    }

    // Cache miss fallback: compute lensing deflection once, cache, and return ray-trace
    let loaded = match lens_snapshot(&state, req.preset.as_deref()) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let res = tokio::task::spawn_blocking(move || -> Result<LensedArcResult, String> {
        let analyze_req = LensingAnalysisRequest {
            preset: req.preset.clone(),
            z_l: req.z_l,
            z_s: req.z_s,
            grid_n: req.grid_n,
            half_extent_kpc: req.half_extent_kpc,
            beta_x_arcsec: Some(req.beta_x_arcsec),
            beta_y_arcsec: Some(req.beta_y_arcsec),
            source_re_arcsec: req.source_re_arcsec,
            source_ellip: req.source_ellip,
            source_color: req.source_color.clone(),
        };
        let snap_ref = loaded
            .as_ref()
            .map(|l| (&l.snapshot, l.source.as_str()));
        let computed = Arc::new(compute_lensing_maps(snap_ref, &analyze_req)?);
        let arc = computed.mock_arcs.clone();
        cache_put(computed);
        Ok(arc)
    })
    .await;

    match res {
        Ok(Ok(arc)) => (StatusCode::OK, Json(arc)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Ray-trace task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/lensing/fits` — Standards-compliant 2D FITS/WCS download for `kappa`, `gamma`, `mu`, `sigma`, or `lensed_arc`.
pub async fn lensing_fits_handler(
    State(state): State<AppState>,
    Json(req): Json<LensingFitsApiRequest>,
) -> Response {
    let layer = match req.layer.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match LensingFitsLayer::from_name(raw) {
            Some(l) => l,
            None => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported lensing FITS layer '{raw}'") })),
                )
                    .into_response();
            }
        },
        _ => LensingFitsLayer::Kappa,
    };

    let cached_opt = req.cache_key.as_deref().and_then(cache_get);
    let preset = req.preset.as_deref().filter(|_| cached_opt.is_none());
    let loaded = match lens_snapshot(&state, preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, String), String> {
        let mut base = if let Some(hit) = cached_opt {
            hit
        } else {
            let analyze_req = LensingAnalysisRequest {
                preset: req.preset.clone(),
                z_l: req.z_l,
                z_s: req.z_s,
                grid_n: req.grid_n,
                half_extent_kpc: req.half_extent_kpc,
                beta_x_arcsec: req.beta_x_arcsec,
                beta_y_arcsec: req.beta_y_arcsec,
                source_re_arcsec: req.source_re_arcsec,
                ..Default::default()
            };
            let snap_ref = loaded
                .as_ref()
                .map(|l| (&l.snapshot, l.source.as_str()));
            let computed = Arc::new(compute_lensing_maps(snap_ref, &analyze_req)?);
            cache_put(Arc::clone(&computed));
            computed
        };

        // If exporting lensed_arc with updated source coordinates, refresh the arc before FITS export
        if layer == LensingFitsLayer::LensedArc
            && (req.beta_x_arcsec.is_some() || req.beta_y_arcsec.is_some())
        {
            let mut cloned = (*base).clone();
            let params = MockSourceParams {
                beta_x_arcsec: req
                    .beta_x_arcsec
                    .unwrap_or(cloned.mock_arcs.beta_x_arcsec),
                beta_y_arcsec: req
                    .beta_y_arcsec
                    .unwrap_or(cloned.mock_arcs.beta_y_arcsec),
                source_re_arcsec: req
                    .source_re_arcsec
                    .unwrap_or(cloned.mock_arcs.source_re_arcsec),
                source_ellip: cloned.mock_arcs.source_ellip,
                source_pa_deg: 32.0,
                source_sersic_n: 1.2,
                source_color: cloned.mock_arcs.source_color.clone(),
            };
            cloned.mock_arcs = raytrace_mock_source(
                &cloned.alpha_x_arcsec,
                &cloned.alpha_y_arcsec,
                cloned.grid_n,
                cloned.half_extent_arcsec,
                &params,
            );
            base = Arc::new(cloned);
        }

        let bytes = export_lensing_fits(&base, layer);
        let filename = format!("cgs_lensing_{}_{}.fits", base.preset, layer.id());
        Ok((bytes, filename))
    })
    .await;

    match res {
        Ok(Ok((fits_bytes, filename))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/fits"),
            );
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
            Json(serde_json::json!({ "error": format!("Lensing FITS export failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/phase-space/analyze`
pub async fn phase_space_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<PhaseSpaceRequest>,
) -> Response {
    let catalog_store = state.catalog_store.clone();
    let wants_catalog = req.preset.as_deref().is_some_and(|p| {
        matches!(p.trim().to_ascii_lowercase().replace('-', "_").as_str(), "session_catalog" | "catalog" | "active")
    });
    let res = tokio::task::spawn_blocking(move || -> PhaseSpaceResult {
        let guard = catalog_store.read().ok();
        analyze_phase_space(guard.as_deref(), &req)
    })
    .await;

    match res {
        // the analysis puts a generated cluster in the place of a catalogue it cannot use
        Ok(payload) if wants_catalog && !payload.from_catalog => crate::NoData::Catalog.into_response(),
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Phase-space analyzer failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use cgs_core::io::fits_loader::parse_fits_cube_from_bytes;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w40a-lensing-test"),
        );
        build_router(state)
    }

    #[tokio::test]
    async fn api_lensing_analyze_raytrace_fits_and_phase_space_work() {
        let app = test_router();

        // 1. POST /api/lensing/analyze (cluster_macs_nfw)
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lensing/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"cluster_macs_nfw","z_l":0.30,"z_s":1.50,"grid_n":64}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j1["grid_n"].as_u64().unwrap(), 64);
        assert!(j1["is_supercritical"].as_bool().unwrap());
        assert!(j1["theta_e_arcsec"].as_f64().unwrap() > 12.0);
        assert_eq!(j1["kappa_map"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j1["gamma_map"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j1["mu_map"].as_array().unwrap().len(), 64 * 64);
        assert!(!j1["delta_sigma_profile"].as_array().unwrap().is_empty());
        assert!(!j1["tangential_critical_arcsec"].as_array().unwrap().is_empty());
        let cache_key = j1["cache_key"].as_str().unwrap().to_string();

        // 2. POST /api/lensing/raytrace (fast cached update)
        let rt_body = serde_json::json!({
            "cache_key": cache_key,
            "beta_x_arcsec": 0.0,
            "beta_y_arcsec": 0.0
        });
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lensing/raytrace")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(rt_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j2["grid_n"].as_u64().unwrap(), 64);
        assert_eq!(j2["lensed_flux"].as_array().unwrap().len(), 64 * 64);
        assert!(j2["total_magnification"].as_f64().unwrap() > 3.0);

        // 3. POST /api/lensing/fits (2D FITS/WCS download + round-trip)
        let fits_body = serde_json::json!({
            "cache_key": cache_key,
            "layer": "kappa"
        });
        let resp3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lensing/fits")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(fits_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        assert_eq!(
            resp3.headers().get(header::CONTENT_TYPE).unwrap(),
            "application/fits"
        );
        let fits_bytes = resp3.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(fits_bytes.len() % 2880, 0);
        let cube = parse_fits_cube_from_bytes(&fits_bytes).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (64, 64, 1));
        assert_eq!(cube.cunit[0], "arcsec");
        assert!(cube.vmax > 1.0);

        // 4. POST /api/phase-space/analyze (Rhee+17 TNG-Cluster)
        let resp4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/phase-space/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"tng_cluster"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::OK);
        let j4: serde_json::Value =
            serde_json::from_slice(&resp4.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j4["n_satellites"].as_u64().unwrap(), 180);
        assert_eq!(j4["zone_stats"].as_array().unwrap().len(), 5);
        assert_eq!(j4["zone_polygons"].as_array().unwrap().len(), 5);
        assert!(!j4["caustic_curve"].as_array().unwrap().is_empty());
        let fq_a = j4["zone_stats"][0]["f_quenched"].as_f64().unwrap();
        let fq_e = j4["zone_stats"][4]["f_quenched"].as_f64().unwrap();
        assert!(fq_e > fq_a + 0.4);

        // 5. Reject invalid z_s <= z_l with 400 Bad Request
        let resp5 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lensing/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"z_l":0.8,"z_s":0.5}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp5.status(), StatusCode::BAD_REQUEST);
    }
}
