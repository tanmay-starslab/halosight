//! Axum HTTP handlers for the Dual-Engine RASCAS / COLT Cosmological Resonant-Line
//! MCRT & Mock MUSE/KCWI IFU Cube Studio:
//! - `GET /api/toolkits/rascas/status`: Dual-Engine local bridge probe reporting native
//!   Rust MCRT readiness and optional local RASCAS/COLT binaries or Python (`mpdaf`/`astropy`).
//! - `POST /api/toolkits/rascas/run`: Synthesizes Ly-alpha / Mg II / C IV mock 3D MUSE/KCWI
//!   IFU cubes, 2D narrowband surface-brightness & moment-1/2 maps, radial SB profiles,
//!   integrated resonant-line spectra, blue/red asymmetry diagnostics, and escape fraction `f_esc`.

use crate::{backends_api::BackendExecutionMode, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rascas_toolkit::{
    detect_local_rascas_bridge_with_options, run_rascas_toolkit_with_mode, RascasToolkitRequest,
    RascasToolkitResult,
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct RascasStatusQuery {
    #[serde(default)]
    pub refresh: Option<bool>,
}

/// `GET /api/toolkits/rascas/status`
pub async fn rascas_status_handler(
    State(state): State<AppState>,
    Query(query): Query<RascasStatusQuery>,
) -> Response {
    let refresh = query.refresh.unwrap_or(false);
    // Use the managed `cgm` env when installed (unless `CGS_PYTHON` overrides it),
    // falling back to `resolve_python_executable()` so `CGS_PYTHON` / venv / conda are honored.
    let (python_exe, managed_group) = state
        .envs
        .managed_python_for_group("cgm")
        .map(|p| (p.to_string_lossy().into_owned(), Some("cgm")))
        .unwrap_or_else(|| (crate::resolve_python_executable(), None));
    let isolate_managed = managed_group.is_some();

    let res = tokio::task::spawn_blocking(move || {
        detect_local_rascas_bridge_with_options(Some(&python_exe), isolate_managed, refresh)
    })
    .await;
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
pub async fn rascas_run_handler(
    State(state): State<AppState>,
    Json(req): Json<RascasToolkitRequest>,
) -> Response {
    let allow_upstream = req.prefer_upstream
        || !matches!(
            state.backends.mode_for("rascas"),
            BackendExecutionMode::Preview
        );
    let res = tokio::task::spawn_blocking(move || -> Result<RascasToolkitResult, String> {
        run_rascas_toolkit_with_mode(&req, allow_upstream)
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
            .uri("/api/toolkits/rascas/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("rascas"));

        // 4. Roundtrip exported params_RASCAS.cfg through /api/toolkit-upload/inspect
        let cfg_text = val["rascas_params_cfg"].as_str().unwrap().to_string();
        let upload_req = Request::builder()
            .method("POST")
            .uri("/api/toolkit-upload/inspect?toolkit=rascas&filename=params_RASCAS.cfg")
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(cfg_text))
            .unwrap();
        let upload_resp = app.oneshot(upload_req).await.unwrap();
        assert_eq!(upload_resp.status(), StatusCode::OK);
        let upload_bytes = upload_resp.into_body().collect().await.unwrap().to_bytes();
        let upload_val: serde_json::Value = serde_json::from_slice(&upload_bytes).unwrap();
        let dp = &upload_val["detected_params"];
        assert!((dp["redshift"].as_f64().unwrap() - 2.35).abs() < 1e-3);
        assert!((dp["tau_dust"].as_f64().unwrap() - 0.12).abs() < 1e-3);
        assert!((dp["log_nhi_cm2"].as_f64().unwrap() - 19.2).abs() < 1e-2);
        assert!((dp["v_exp_kms"].as_f64().unwrap() - (-115.0)).abs() < 0.2);
        assert!((dp["v_turb_kms"].as_f64().unwrap() - 35.0).abs() < 0.2);
        assert!((dp["temperature_k"].as_f64().unwrap() - 12000.0).abs() < 1.0);
        assert_eq!(dp["n_photons"].as_u64(), Some(2000));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_backends_status_classifies_rascas_as_binary() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rascas-backend-kind-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let req = Request::builder()
            .method("GET")
            .uri("/api/backends/status")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let rascas = val["packages"]
            .as_array()
            .unwrap()
            .iter()
            .find(|p| p["id"] == "rascas")
            .expect("rascas entry in /api/backends/status");
        assert_eq!(rascas["kind"], "binary");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
