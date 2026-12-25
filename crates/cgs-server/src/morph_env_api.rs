//! Axum HTTP handlers for Wave 32: Optical Morphology (CAS / Gini-M20 / Sersic n),
//! Dust-Attenuated Photometry (CMD & Williams+09 UVJ), and Cosmic Web Environment
//! (On-the-Fly 3D T-Web Tidal Tensor + DisPerSE Compass).
//!
//! Exposes:
//! - `POST /api/analysis/morphology`
//! - `POST /api/analysis/environment`

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    environment::{analyze_environment, EnvironmentAnalysisResponse},
    morphology::{analyze_optical_morphology, MorphologyAnalysisResponse, OpticalView},
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct MorphologyAnalysisRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub view: Option<String>,
    #[serde(default)]
    pub subhalo_id: Option<i64>,
}

#[derive(Debug, Default, Deserialize)]
pub struct EnvironmentAnalysisRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub smoothing_mpc: Option<f64>,
    #[serde(default)]
    pub lambda_th: Option<f64>,
    #[serde(default)]
    pub subhalo_id: Option<i64>,
}

/// Same test as `analyze_optical_morphology` and `analyze_environment`: no preset means the opened snapshot.
fn wants_active(preset: Option<&str>) -> bool {
    preset.map(str::trim).is_none_or(|p| p.is_empty() || p.eq_ignore_ascii_case("active"))
}

/// A name that is no model is an error, not the default model.
fn check_preset(preset: Option<&str>) -> Result<(), &'static str> {
    let known = |p: &str| ["spiral_disk", "elliptical_bulge", "major_merger"].iter().any(|k| p.trim().eq_ignore_ascii_case(k));
    if wants_active(preset) || preset.is_some_and(known) {
        Ok(())
    } else {
        Err("Unknown galaxy. Use active, spiral_disk, elliptical_bulge or major_merger")
    }
}

/// `POST /api/analysis/morphology`
pub async fn morphology_analysis_handler(
    State(state): State<AppState>,
    Json(req): Json<MorphologyAnalysisRequest>,
) -> Response {
    if let Err(msg) = check_preset(req.preset.as_deref()) {
        return crate::api_helpers::bad_request(msg);
    }
    let mut loaded = match state.active_if(wants_active(req.preset.as_deref())) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    if let Some(l) = loaded.take() {
        // `project_snapshot_gri_cutout` draws a stand-in galaxy below this count
        if let Err(e) = crate::api_helpers::need_stars(&l.snapshot, 64) {
            return e.into_response();
        }
        match crate::star_hsml::ensure(&state, l).await {
            Ok(l) => loaded = Some(l),
            Err(resp) => return *resp,
        }
    }
    let catalog_arc = state.catalog_store.clone();
    let view = OpticalView::from_str_loose(req.view.as_deref());
    let preset = req.preset;
    let subhalo_id = req.subhalo_id;

    let res = tokio::task::spawn_blocking(move || -> Result<MorphologyAnalysisResponse, String> {
        let snap_ref = loaded.as_ref().map(|l| &l.snapshot);
        let cat_guard = catalog_arc
            .read()
            .map_err(|_| "Catalog store lock poisoned".to_string())?;
        let cat_ref = if cat_guard.is_empty() || cat_guard.has_demo() {
            None
        } else {
            Some(&*cat_guard)
        };
        analyze_optical_morphology(snap_ref, cat_ref, preset.as_deref(), view, subhalo_id)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Morphology analysis worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/analysis/environment`
pub async fn environment_analysis_handler(
    State(state): State<AppState>,
    Json(req): Json<EnvironmentAnalysisRequest>,
) -> Response {
    if let Err(msg) = check_preset(req.preset.as_deref()) {
        return crate::api_helpers::bad_request(msg);
    }
    let loaded = match state.active_if(wants_active(req.preset.as_deref())) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let catalog_arc = state.catalog_store.clone();
    let preset = req.preset;
    let grid_n = req.grid_n;
    let smoothing_mpc = req.smoothing_mpc;
    let lambda_th = req.lambda_th;
    let subhalo_id = req.subhalo_id;

    let res = tokio::task::spawn_blocking(move || -> Result<EnvironmentAnalysisResponse, String> {
        let snap_ref = loaded.as_ref().map(|l| &l.snapshot);
        let cat_guard = catalog_arc
            .read()
            .map_err(|_| "Catalog store lock poisoned".to_string())?;
        let cat_ref = if cat_guard.is_empty() || cat_guard.has_demo() {
            None
        } else {
            Some(&*cat_guard)
        };
        analyze_environment(
            snap_ref,
            cat_ref,
            preset.as_deref(),
            grid_n,
            smoothing_mpc,
            lambda_th,
            subhalo_id,
        )
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Environment analysis worker failed: {e}") })),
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
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn api_morphology_and_environment_endpoints_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-morph-env-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. Spiral disk morphology preset
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/morphology")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"spiral_disk","view":"face_on"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j1["cutout_size"].as_u64().unwrap(), 128);
        assert!(!j1["cutout_rgb_base64"].as_str().unwrap().is_empty());
        assert!(!j1["metrics"]["is_merger"].as_bool().unwrap());
        assert!(!j1["photometry"]["is_quiescent_uvj"].as_bool().unwrap());
        assert!(j1["population"].as_array().unwrap().len() >= 100);

        // 2. Major merger morphology preset -> Lotz+08 merger flag & A > 0.35
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/morphology")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"major_merger","view":"face_on"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j2["metrics"]["is_merger"].as_bool().unwrap());
        assert!(j2["metrics"]["asymmetry_a"].as_f64().unwrap() > 0.35);

        // 3. Elliptical bulge morphology preset -> quiescent UVJ & high Sersic n
        let resp3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/morphology")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"elliptical_bulge","view":"face_on"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let j3: serde_json::Value =
            serde_json::from_slice(&resp3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j3["photometry"]["is_quiescent_uvj"].as_bool().unwrap());
        assert!(j3["metrics"]["sersic"]["sersic_n"].as_f64().unwrap() > 2.8);

        // 4. Environment T-Web endpoint
        let resp4 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/analysis/environment")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"elliptical_bulge","grid_n":32}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::OK);
        let j4: serde_json::Value =
            serde_json::from_slice(&resp4.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j4["grid_n"].as_u64().unwrap(), 32);
        assert_eq!(j4["slice_classes"].as_array().unwrap().len(), 32 * 32);
        assert_eq!(j4["halo_class"].as_str().unwrap(), "node");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
