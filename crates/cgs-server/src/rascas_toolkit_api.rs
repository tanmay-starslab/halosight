//! Axum HTTP handlers for the Dual-Engine RASCAS / COLT Cosmological Resonant-Line
//! MCRT & Mock MUSE/KCWI IFU Cube Studio:
//! - `GET /api/toolkits/rascas/status`: Dual-Engine local bridge probe reporting native
//!   Rust MCRT readiness and optional local RASCAS/COLT binaries or Python (`mpdaf`/`astropy`).
//! - `POST /api/toolkits/rascas/run`: Synthesizes Ly-alpha / Mg II / C IV mock 3D MUSE/KCWI
//!   IFU cubes, 2D narrowband surface-brightness & moment-1/2 maps, radial SB profiles,
//!   integrated resonant-line spectra, blue/red asymmetry diagnostics, and escape fraction `f_esc`.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rascas_toolkit::{
    detect_local_rascas_bridge, run_rascas_toolkit, RascasToolkitRequest, RascasToolkitResult,
};

/// `GET /api/toolkits/rascas/status`
pub async fn rascas_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_rascas_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("rascas bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/rascas/run`
pub async fn rascas_run_handler(Json(req): Json<RascasToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<RascasToolkitResult, String> {
        run_rascas_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("rascas worker failed: {e}") })),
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
    async fn api_toolkits_rascas_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rascas-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/rascas/run with KCWI Ly-alpha inflow preset
        let body_json = serde_json::json!({
            "preset_id": "kcwi_lya_inflow_z23",
            "line": "lya",
            "instrument": "kcwi_small",
            "redshift": 2.35,
            "log_nhi_cm2": 19.2,
            "v_exp_kms": -115.0,
            "v_turb_kms": 35.0,
            "temperature_k": 12000.0,
            "tau_dust": 0.12,
            "halo_scale_kpc": 24.0,
            "n_spatial": 20,
            "n_vel": 48,
            "n_photons": 2000,
            "seed": 235
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rascas/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "rascas");
        assert_eq!(val["preset_id"], "kcwi_lya_inflow_z23");
        assert_eq!(val["cube_summary"]["nx"], 20);
        assert_eq!(val["cube_summary"]["nv"], 48);
        assert!(val["diagnostics"]["f_esc"].as_f64().unwrap() > 0.0);
        assert!(val["diagnostics"]["red_asymmetry_af"].as_f64().unwrap() < 0.0);
        assert!(val["run_rascas_colt_py"]
            .as_str()
            .unwrap()
            .contains("RASCAS"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("MichelDansac2020RASCAS"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": -0.2 }),
            serde_json::json!({ "redshift": 25.0 }),
            serde_json::json!({ "log_nhi_cm2": 5.0 }),
            serde_json::json!({ "tau_dust": -1.0 }),
            serde_json::json!({ "n_spatial": 4 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/rascas/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/rascas/status returns native readiness without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rascas/status")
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
            .contains("rascas"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
