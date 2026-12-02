//! Axum HTTP handlers for the Dual-Engine pyigm IGM/CGM H I Absorber & Survey Statistics Studio:
//! - `GET /api/toolkits/pyigm/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `pyigm` / `astropy` availability.
//! - `POST /api/toolkits/pyigm/run`: Computes H I CDDF `f(N_HI, X)` (Inoue+14, Prochaska+14,
//!   Double Power-Law), cosmic incidence `l(z)` for pLLS/LLS/DLA, mean free path `lambda_mfp(z)`
//!   (Worseck+14 + CDDF-integrated), radial CGM covering fraction `f_c(R/R_vir)`, and canonical
//!   `run_pyigm.py` + BibTeX exports.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pyigm_toolkit::{
    detect_local_pyigm_bridge, run_pyigm_toolkit, PyigmToolkitRequest, PyigmToolkitResult,
};

/// `GET /api/toolkits/pyigm/status`
pub async fn pyigm_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_pyigm_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("pyigm bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/pyigm/run`
pub async fn pyigm_run_handler(Json(req): Json<PyigmToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<PyigmToolkitResult, String> {
        run_pyigm_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("pyigm worker failed: {e}") })),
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
    async fn api_toolkits_pyigm_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pyigm-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/pyigm/run with Inoue+14 at z=3.0
        let body_json = serde_json::json!({
            "preset_id": "inoue14_igm_z3",
            "cddf_model": "inoue2014",
            "redshift": 3.0,
            "r_vir_kpc": 120.0,
            "log_nhi_threshold": 17.2,
            "galaxy_population": "all"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pyigm/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "inoue14_igm_z3");
        assert!(val["cddf_curve"].as_array().unwrap().len() >= 16);
        assert!(val["incidence_curve"].as_array().unwrap().len() >= 12);
        assert!(val["cgm_profile"].as_array().unwrap().len() >= 12);
        assert!(val["run_pyigm_py"].as_str().unwrap().contains("FNModel"));
        assert!(val["bibtex"].as_str().unwrap().contains("Prochaska2017pyigm"));

        // 2. Invalid out-of-bounds and unsafe preset_id must return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": 99.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "dpl_beta_1": 2.0, "dpl_beta_2": 1.5 }),
            serde_json::json!({ "log_nhi_min": 18.0, "log_nhi_max": 18.2 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/pyigm/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/pyigm/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pyigm/status")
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
            .contains("pyigm"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
