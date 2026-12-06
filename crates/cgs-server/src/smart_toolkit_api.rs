//! Axum HTTP handlers for the Dual-Engine SMART Bayesian MCMC Radiative-Transfer SED Fitter:
//! - `GET /api/toolkits/smart/status`: Dual-Engine local bridge probe reporting native Rust
//!   engine readiness and optional local Python `SMART` / `emcee` / `astropy` availability.
//! - `POST /api/toolkits/smart/run`: Synthesizes radiative-transfer Starburst + AGN Torus +
//!   Cirrus Host SEDs across `z = 0..15`, runs seeded Goodman-Weare ensemble MCMC posterior
//!   inference for `(log10 M_star, log10 SFR, f_AGN, tau_V, inclination_deg)`, and returns
//!   reduced `chi^2`, credible intervals, corner samples, `run_smart.py`, and BibTeX.

use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::smart_toolkit::{
    detect_local_smart_bridge_for_python, run_smart_toolkit, SmartToolkitRequest,
    SmartToolkitResult,
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct SmartStatusQuery {
    #[serde(default)]
    pub refresh: bool,
}

/// `GET /api/toolkits/smart/status`
pub async fn smart_status_handler(
    State(state): State<AppState>,
    Query(q): Query<SmartStatusQuery>,
) -> Response {
    let (python, _group) = state
        .envs
        .toolkit_python("smart", crate::backends_api::resolve_python_executable);
    let refresh = q.refresh;
    let res = tokio::task::spawn_blocking(move || {
        detect_local_smart_bridge_for_python(Some(&python), refresh)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SMART bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/smart/run`
pub async fn smart_run_handler(Json(req): Json<SmartToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<SmartToolkitResult, String> {
        run_smart_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("SMART worker failed: {e}") })),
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
    async fn api_toolkits_smart_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-smart-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/smart/run with CEERS obscured AGN preset
        let body_json = serde_json::json!({
            "preset_id": "ceers_obscured_agn",
            "redshift": 2.4,
            "n_walkers": 12,
            "n_steps": 180,
            "seed": 240
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/smart/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "smart");
        assert_eq!(val["preset_id"], "ceers_obscured_agn");
        assert_eq!(val["posteriors"].as_array().unwrap().len(), 5);
        assert!(val["sed_curve"].as_array().unwrap().len() >= 100);
        assert!(val["photometry"].as_array().unwrap().len() >= 10);
        assert!(val["run_smart_py"].as_str().unwrap().contains("ch-var/SMART"));
        assert!(val["bibtex"].as_str().unwrap().contains("Varnava2024SMART"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": -0.5 }),
            serde_json::json!({ "redshift": 20.0 }),
            serde_json::json!({ "n_walkers": 15 }),
            serde_json::json!({ "n_steps": 10 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "photometry": [{ "band": "F444W", "flux_ujy": -2.0, "err_ujy": 0.1 }] }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/smart/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/smart/status?refresh=true returns native readiness without host path leaks
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/smart/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["toolkit_id"], "smart");
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("SMART"));

        // 4. POST /api/toolkits/smart/run with >= 6 custom photometry bands succeeds
        let custom_phot_body = serde_json::json!({
            "preset_id": "ceers_obscured_agn",
            "redshift": 2.4,
            "n_walkers": 8,
            "n_steps": 120,
            "seed": 42,
            "photometry": [
                { "band": "F090W", "flux_ujy": 0.45, "err_ujy": 0.05 },
                { "band": "F150W", "flux_ujy": 1.15, "err_ujy": 0.12 },
                { "band": "F277W", "flux_ujy": 3.40, "err_ujy": 0.30 },
                { "band": "F444W", "flux_ujy": 7.80, "err_ujy": 0.70 },
                { "band": "F770W", "flux_ujy": 18.5, "err_ujy": 1.80 },
                { "band": "F1500W", "flux_ujy": 62.0, "err_ujy": 6.0 }
            ]
        });
        let custom_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/smart/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(custom_phot_body.to_string()))
            .unwrap();
        let custom_resp = app.oneshot(custom_req).await.unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_bytes = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_val: serde_json::Value = serde_json::from_slice(&custom_bytes).unwrap();
        assert_eq!(custom_val["synthetic_photometry_used"], false);
        assert_eq!(custom_val["photometry"].as_array().unwrap().len(), 6);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
