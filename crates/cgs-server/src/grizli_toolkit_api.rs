//! Axum HTTP handlers for the grizli toolkit:
//! - `GET /api/toolkits/grizli/status`: reports the synthetic Rust forward model and whether
//!   Python `grizli` / `astropy` / `eazy` are installed (detection only; nothing is executed).
//! - `POST /api/toolkits/grizli/run`: runs the synthetic Rust grism forward model (not upstream
//!   grizli): multi-PA 2D beams (JWST NIRISS GR150R/C, NIRCam WFSS F356W/F444W, HST WFC3
//!   G102/G141), contamination subtraction, optimal 1D extraction, template `p(z)` fit and line
//!   fluxes from the fit, plus a `run_grizli.py` export for real beams and BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::grizli_toolkit::{
    detect_local_grizli_bridge, run_grizli_toolkit, GrizliToolkitRequest, GrizliToolkitResult,
};

/// `GET /api/toolkits/grizli/status`
pub async fn grizli_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_grizli_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("grizli bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/grizli/run`
pub async fn grizli_run_handler(Json(req): Json<GrizliToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<GrizliToolkitResult, String> {
        run_grizli_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("grizli worker failed: {e}") })),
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
    async fn api_toolkits_grizli_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-grizli-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/grizli/run with NIRISS GR150R multi-PA preset
        let body_json = serde_json::json!({
            "preset_id": "niriss_glass_z185",
            "grism": "niriss_gr150r",
            "z_true": 1.85,
            "z_min": 0.40,
            "z_max": 3.60,
            "n_z_grid": 140,
            "position_angles_deg": [0.0, 90.0],
            "continuum_mag_ab": 23.4,
            "r_eff_arcsec": 0.24,
            "line_flux_ha_1e17": 14.5,
            "line_flux_oiii_1e17": 18.0,
            "line_flux_oii_1e17": 8.5,
            "contam_strength": 0.85,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/grizli/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "niriss_glass_z185");
        assert_eq!(val["grism"], "niriss_gr150r");
        assert_eq!(val["beams"].as_array().unwrap().len(), 2);
        // Coarse grid plus zoom passes around the chi2 minimum.
        assert!(val["pz_grid"].as_array().unwrap().len() > 140);
        assert_eq!(val["line_maps"].as_array().unwrap().len(), 3);
        let z_map = val["redshift_fit"]["z_map"].as_f64().unwrap();
        assert!((z_map - 1.85).abs() < 0.05);
        assert!(val["run_grizli_py"].as_str().unwrap().contains("grizli"));
        assert!(val["bibtex"].as_str().unwrap().contains("Brammer2019grizli"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "z_true": -1.0 }),
            serde_json::json!({ "z_min": 3.0, "z_max": 1.0 }),
            serde_json::json!({ "position_angles_deg": [] }),
            serde_json::json!({ "n_z_grid": 5 }),
            serde_json::json!({ "z_true": 5.0, "z_min": 0.4, "z_max": 3.6 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/grizli/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/grizli/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/grizli/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("grizli"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
