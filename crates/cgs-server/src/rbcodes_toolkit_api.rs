//! Axum HTTP handlers for the Dual-Engine rbcodes CGM Absorption-Line Spectroscopy Toolkit:
//! - `GET /api/toolkits/rbcodes/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `rbcodes` / `linetools` / `astropy` availability.
//! - `POST /api/toolkits/rbcodes/run`: Runs interactive Legendre/Chebyshev sigma-clipped
//!   continuum fitting, rest-frame equivalent width `W_r`, AODM column density `log10 N`,
//!   centroid velocity & `v_90` kinematics, COS/HIRES/UVES/MUSE/JWST instrument presets,
//!   and canonical `run_rbcodes.py` + BibTeX export.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rbcodes_toolkit::{
    detect_local_rbcodes_bridge, run_rbcodes_toolkit, RbcodesToolkitRequest, RbcodesToolkitResult,
};

/// `GET /api/toolkits/rbcodes/status`
pub async fn rbcodes_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_rbcodes_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("rbcodes bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/rbcodes/run`
pub async fn rbcodes_run_handler(Json(req): Json<RbcodesToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<RbcodesToolkitResult, String> {
        run_rbcodes_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("rbcodes worker failed: {e}") })),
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
    async fn api_toolkits_rbcodes_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rbcodes-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/rbcodes/run with HIRES Mg II preset
        let body_json = serde_json::json!({
            "preset_id": "hires_mgii_outflow",
            "instrument": "hires",
            "transition_name": "Mg II 2796.35",
            "rest_wavelength_a": 2796.3543,
            "f_osc": 0.6155,
            "z_abs": 0.6542,
            "continuum_basis": "chebyshev",
            "poly_order": 3,
            "v_min_kms": -140.0,
            "v_max_kms": 95.0,
            "snr": 30.0
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rbcodes/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "hires_mgii_outflow");
        assert_eq!(val["instrument"]["id"], "hires");
        assert!(val["measurements"]["ew_rest_ma"].as_f64().unwrap() > 10.0);
        assert!(val["measurements"]["log_n_aodm"].as_f64().unwrap() > 11.0);
        assert!(val["measurements"]["v_90_kms"].as_f64().unwrap() > 10.0);
        assert!(val["run_rbcodes_py"]
            .as_str()
            .unwrap()
            .contains("rb_spec"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Bordoloi2022rbcodes"));

        // 2. Invalid velocity bounds, poly_order, and unsafe preset_id -> 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "v_min_kms": 150.0, "v_max_kms": -150.0 }),
            serde_json::json!({ "poly_order": 25 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "snr": 0.1 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/rbcodes/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/rbcodes/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rbcodes/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("rbcodes"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
