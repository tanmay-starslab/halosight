//! HTTP API handlers for the JWST NIRSpec / MIRI Emission-Line Diagnostics Lab.

use axum::{http::StatusCode, response::IntoResponse, Json};
use cgs_core::jwst_nebular::{
    analyze_jwst_nebular, get_jwst_nebular_presets, JwstNebularRequest,
};

/// `GET /api/jwst-nebular/presets` — curated JWST CEERS / JADES / GLASS & local presets.
pub async fn presets_handler(req_headers: axum::http::HeaderMap) -> impl IntoResponse {
    crate::json_cached_with_etag(
        &req_headers,
        &serde_json::json!({
            "presets": get_jwst_nebular_presets(),
        }),
        "public, max-age=3600",
    )
}

/// `POST /api/jwst-nebular/analyze` — compute BPT, VO87, WHAN, Balmer dust extinction,
/// doublet electron density `n_e`, direct `T_e`, strong-line metallicities, and CSV/LaTeX exports.
pub async fn analyze_handler(Json(req): Json<JwstNebularRequest>) -> impl IntoResponse {
    match tokio::task::spawn_blocking(move || analyze_jwst_nebular(&req)).await {
        Ok(Ok(res)) => match serde_json::to_value(res) {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(err) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to serialize JWST nebular analysis result: {err}")
                })),
            )
                .into_response(),
        },
        Ok(Err(err)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": err })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("JWST nebular analysis worker failed: {err}")
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn axum_jwst_nebular_analyze_and_presets_work() {
        let state = AppState::new("ui/dist", "/tmp/cgs-jwst-nebular-test-cache");
        let app = build_router(state);

        // 1. GET /api/jwst-nebular/presets
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/jwst-nebular/presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let presets = json["presets"].as_array().expect("presets array");
        assert!(presets.len() >= 6);

        // 2. POST /api/jwst-nebular/analyze (preset: jades_gs_z7)
        let payload = serde_json::json!({
            "preset_id": "jades_gs_z7",
            "dust_law": "cardelli89",
            "apply_dust_correction": true
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/jwst-nebular/analyze")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let out: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert!((out["redshift"].as_f64().unwrap() - 7.28).abs() < 1e-6);
        assert!(out["direct_te"]["te_oiii_k"].as_f64().unwrap() > 10_000.0);
        assert!(out["direct_te"]["direct_12_plus_log_oh"].as_f64().unwrap() < 8.3);
        assert!(out["ne_sii"]["ne_cm3"].as_f64().unwrap() > 0.0);
        assert!(out["diagnostics"]["whan_class"].as_str().is_some());
        assert!(out["csv"].as_str().unwrap().contains("log10_nii_ha"));
        assert!(out["apj_latex"]
            .as_str()
            .unwrap()
            .contains("\\begin{deluxetable}"));

        // 3. POST /api/jwst-nebular/analyze (invalid negative flux -> 400)
        let bad = serde_json::json!({
            "fluxes": {
                "hbeta_4861": -5.0,
                "oiii_5007": 100.0,
                "halpha_6563": 286.0,
                "nii_6584": 20.0
            }
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/jwst-nebular/analyze")
                    .header("content-type", "application/json")
                    .body(Body::from(bad.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
}
