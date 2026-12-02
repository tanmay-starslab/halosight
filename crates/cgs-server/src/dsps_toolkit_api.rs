//! Axum HTTP handlers for the Dual-Engine DSPS/Diffstar Differentiable SPS Studio:
//! - `GET /api/toolkits/dsps/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python/JAX `dsps` / `diffstar` availability.
//! - `POST /api/toolkits/dsps/run`: Evaluates differentiable Diffstar main-sequence + quenching
//!   SFH(t), SSP spectral library convolution across Z(t), Calzetti/Charlot-Fall dust attenuation,
//!   rest+observed-frame AB magnitudes across JWST/HST/SDSS/LSST filters, exact analytic parameter
//!   gradients d(SED)/d(lgm_crit, t_quench, A_V), and canonical `run_dsps.py` + BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::dsps_toolkit::{
    detect_local_dsps_bridge, run_dsps_toolkit, DspsToolkitRequest, DspsToolkitResult,
};

/// `GET /api/toolkits/dsps/status`
pub async fn dsps_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_dsps_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("dsps bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/dsps/run`
pub async fn dsps_run_handler(Json(req): Json<DspsToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<DspsToolkitResult, String> {
        run_dsps_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("dsps worker failed: {e}") })),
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
    async fn api_toolkits_dsps_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-dsps-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/dsps/run with Quenched Massive Elliptical
        let body_json = serde_json::json!({
            "preset_id": "quenched_elliptical_z05",
            "redshift": 0.50,
            "lgm_halo": 13.0,
            "lgm_crit": 11.9,
            "lg_eps_ms": -0.52,
            "t_quench_gyr": 4.2,
            "dt_quench_gyr": 0.45,
            "lg_q_drop": -2.4,
            "lg_z_solar": 0.15,
            "a_v": 0.15,
            "dust_law": "calzetti",
            "filter_suite": "all",
            "n_time": 64,
            "n_wave": 140
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/dsps/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "quenched_elliptical_z05");
        assert_eq!(val["dust_law"], "calzetti");
        assert_eq!(val["sfh_profile"].as_array().unwrap().len(), 64);
        assert_eq!(val["sed_profile"].as_array().unwrap().len(), 140);
        assert!(val["photometry"].as_array().unwrap().len() >= 20);
        assert_eq!(val["summary"]["is_quenched"], true);
        assert!(val["run_dsps_py"].as_str().unwrap().contains("dsps"));
        assert!(val["bibtex"].as_str().unwrap().contains("Hearin2023DSPS"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": -1.0 }),
            serde_json::json!({ "lgm_crit": 20.0 }),
            serde_json::json!({ "t_quench_gyr": 0.01 }),
            serde_json::json!({ "a_v": -0.5 }),
            serde_json::json!({ "n_time": 4 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/dsps/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/dsps/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/dsps/status")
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
            .contains("dsps"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
