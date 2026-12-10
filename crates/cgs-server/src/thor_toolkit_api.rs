//! Axum HTTP handlers for the Dual-Engine THOR Voronoi Monte Carlo Radiative Transfer Studio
//! (Byrohl & Nelson 2026, A&A, doi:10.1051/0004-6361/202556517):
//! - `GET /api/toolkits/thor/status`: Dual-Engine local bridge probe reporting native Rust
//!   MCRT engine readiness and optional local THOR / Python availability.
//! - `POST /api/toolkits/thor/run`: Traces seeded resonant-line photon packets (Ly-alpha,
//!   Mg II 2796/2803, C IV 1548/1551) across an unstructured 3D Voronoi CGM halo with
//!   expanding/infalling velocity fields, core-skipping acceleration, dust destruction `f_esc`,
//!   emergent double-peaked spectra, radial surface brightness `SB(r)`, and canonical Python/BibTeX exports.

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::thor_toolkit::{
    detect_local_thor_bridge_with_options, resolve_thor_request_json, run_thor_toolkit_with_mode,
    ThorToolkitResult,
};
use serde::Deserialize;

use crate::{backends_api::BackendExecutionMode, AppState};

#[derive(Debug, Deserialize, Default)]
pub struct ThorStatusQuery {
    #[serde(default)]
    pub refresh: Option<bool>,
}

/// `GET /api/toolkits/thor/status`
pub async fn thor_status_handler(
    State(state): State<AppState>,
    Query(query): Query<ThorStatusQuery>,
) -> Response {
    let _ = &state.envs;
    let py_exe = crate::backends_api::resolve_python_executable();
    let force_refresh = query.refresh.unwrap_or(false);
    let res = tokio::task::spawn_blocking(move || {
        detect_local_thor_bridge_with_options(Some(&py_exe), force_refresh)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("THOR bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/thor/run`
pub async fn thor_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let req = match resolve_thor_request_json(&raw) {
        Ok(parsed) => parsed,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let allow_upstream = req.prefer_upstream
        || matches!(state.backends.mode_for("thor"), BackendExecutionMode::Upstream);
    let res = tokio::task::spawn_blocking(move || -> Result<ThorToolkitResult, String> {
        run_thor_toolkit_with_mode(&req, allow_upstream)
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
            Json(serde_json::json!({ "error": format!("THOR MCRT worker failed: {e}") })),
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
    async fn api_toolkits_thor_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-thor-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/thor/run with expanding Ly-alpha outflow
        let body_json = serde_json::json!({
            "preset_id": "lya_outflow_shell",
            "line": "lya",
            "log10_column_density_cm2": 19.2,
            "v_exp_kms": 200.0,
            "tau_dust": 0.25,
            "n_voronoi_cells": 128,
            "n_photons": 800,
            "core_skipping": true,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/thor/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "thor");
        assert_eq!(val["preset_id"], "lya_outflow_shell");
        assert_eq!(val["spectrum"].as_array().unwrap().len(), 120);
        assert_eq!(val["sb_profile"].as_array().unwrap().len(), 24);
        assert!(val["diagnostics"]["f_esc"].as_f64().unwrap() > 0.0);
        assert!(val["run_thor_py"]
            .as_str()
            .unwrap()
            .contains("\"line\": \"lya\""));
        assert!(val["bibtex"].as_str().unwrap().contains("Byrohl2026"));

        // 1b. Curated preset-only payload must expand the preset's line & physics parameters
        let civ_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/thor/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "civ_highz_cgm", "n_photons": 200, "n_voronoi_cells": 64 })
                    .to_string(),
            ))
            .unwrap();
        let civ_resp = app.clone().oneshot(civ_req).await.unwrap();
        assert_eq!(civ_resp.status(), StatusCode::OK);
        let civ_bytes = civ_resp.into_body().collect().await.unwrap().to_bytes();
        let civ_val: serde_json::Value = serde_json::from_slice(&civ_bytes).unwrap();
        assert_eq!(civ_val["preset_id"], "civ_highz_cgm");
        assert_eq!(civ_val["line"], "civ");
        assert!((civ_val["request"]["log10_column_density_cm2"].as_f64().unwrap() - 14.5).abs() < 1e-6);
        assert!(civ_val["run_thor_py"]
            .as_str()
            .unwrap()
            .contains("\"line\": \"civ\""));

        // 2. Invalid out-of-bounds and unsafe preset_id must return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "v_exp_kms": 9999.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "r_inner_kpc": 80.0, "r_outer_kpc": 40.0 }),
            serde_json::json!({ "n_photons": 5 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/thor/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/thor/status returns native + optional bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/thor/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["toolkit_id"], "thor");
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("thor"));

        // 4. Non-object JSON payload must return 400 BAD_REQUEST
        let non_obj_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/thor/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1, 2, 3]"))
            .unwrap();
        let non_obj_resp = app.oneshot(non_obj_req).await.unwrap();
        assert_eq!(non_obj_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
