//! Axum HTTP handlers for the Dual-Engine Agama Action-Angle Galactic Dynamics Studio:
//! - `GET /api/toolkits/agama/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `agama` availability.
//! - `POST /api/toolkits/agama/run`: Computes Staeckel-fudge action-angle coordinates
//!   (`J_r`, `J_z`, `J_phi`), `DoublePowerLaw` & `QuasiIsothermal` distribution functions `f(J)`,
//!   iterative self-consistent potential-density models (bulge + disk + dark halo),
//!   circular velocity & velocity-ellipsoid profiles (`sigma_R`, `sigma_phi`, `sigma_z`),
//!   seeded mock phase-space samples, and canonical `run_agama.py` + BibTeX.

use crate::backends_api::BackendExecutionMode;
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::agama_toolkit::{
    detect_local_agama_bridge_with_refresh, run_agama_toolkit, AgamaToolkitRequest,
    AgamaToolkitResult,
};

#[derive(Debug, Default, serde::Deserialize)]
pub struct AgamaStatusQuery {
    pub refresh: Option<String>,
}

/// `GET /api/toolkits/agama/status`
pub async fn agama_status_handler(Query(query): Query<AgamaStatusQuery>) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let res = tokio::task::spawn_blocking(move || {
        detect_local_agama_bridge_with_refresh(force_refresh)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("agama bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/agama/run`
pub async fn agama_run_handler(
    State(state): State<AppState>,
    Json(req): Json<AgamaToolkitRequest>,
) -> Response {
    if state.backends.mode_for("agama") == BackendExecutionMode::Upstream {
        let probe = tokio::task::spawn_blocking(|| detect_local_agama_bridge_with_refresh(false))
            .await;
        match probe {
            Ok(status) if !status.agama_available => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for agama is set to 'upstream', but Python 'agama' is not installed in the active environment. Install 'agama' (`pip install agama`) or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("agama bridge probe failed: {e}") })),
                )
                    .into_response();
            }
            Ok(_) => {}
        }
    }

    let res = tokio::task::spawn_blocking(move || -> Result<AgamaToolkitResult, String> {
        run_agama_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("agama worker failed: {e}") })),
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
    async fn api_toolkits_agama_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-agama-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/agama/run with DoublePowerLaw model
        let body_json = serde_json::json!({
            "preset_id": "mw_stellar_halo_dpl",
            "df_kind": "double_power_law",
            "bulge_mass_msun": 1.1e10,
            "bulge_scale_kpc": 0.85,
            "disk_mass_msun": 4.8e10,
            "disk_scale_r_kpc": 3.1,
            "disk_scale_z_kpc": 0.4,
            "halo_mass_msun": 1.2e12,
            "halo_scale_kpc": 19.0,
            "dpl_slope_in": 1.5,
            "dpl_slope_out": 4.5,
            "dpl_j0_kpc_kms": 1800.0,
            "n_iterations": 5,
            "n_radial": 40,
            "n_particles": 200,
            "seed": 101
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/agama/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "mw_stellar_halo_dpl");
        assert_eq!(val["df_kind"], "double_power_law");
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 40);
        assert_eq!(val["iterations"].as_array().unwrap().len(), 5);
        assert_eq!(val["particles"].as_array().unwrap().len(), 200);
        assert!(val["run_agama_py"].as_str().unwrap().contains("import agama"));
        assert!(val["bibtex"].as_str().unwrap().contains("Vasiliev2019Agama"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "halo_mass_msun": -100.0 }),
            serde_json::json!({ "r_min_kpc": 10.0, "r_max_kpc": 12.0 }),
            serde_json::json!({ "n_iterations": 0 }),
            serde_json::json!({ "n_particles": 5 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/agama/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/agama/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/agama/status")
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
            .contains("agama"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_agama_quasi_isothermal_run_and_status_refresh_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-agama-api-qiso-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/agama/run with QuasiIsothermal model
        let body_json = serde_json::json!({
            "preset_id": "mw_mcmillan_qiso",
            "df_kind": "quasi_isothermal",
            "bulge_mass_msun": 9.0e9,
            "bulge_scale_kpc": 0.7,
            "disk_mass_msun": 5.5e10,
            "disk_scale_r_kpc": 3.0,
            "disk_scale_z_kpc": 0.35,
            "halo_mass_msun": 1.1e12,
            "halo_scale_kpc": 18.0,
            "sigma_r0_kms": 95.0,
            "sigma_z0_kms": 55.0,
            "r_sigma_kpc": 7.5,
            "r_min_kpc": 0.5,
            "r_max_kpc": 30.0,
            "n_iterations": 4,
            "n_radial": 32,
            "n_particles": 128,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/agama/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["df_kind"], "quasi_isothermal");
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 32);
        assert_eq!(val["iterations"].as_array().unwrap().len(), 4);
        assert_eq!(val["particles"].as_array().unwrap().len(), 128);
        assert!(val["summary"]["v_circ_solar_kms"].as_f64().unwrap() > 150.0);

        // 2. GET /api/toolkits/agama/status?refresh=1 bypasses cache and succeeds
        let refresh_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/agama/status?refresh=1")
            .body(Body::empty())
            .unwrap();
        let refresh_resp = app.oneshot(refresh_req).await.unwrap();
        assert_eq!(refresh_resp.status(), StatusCode::OK);
        let refresh_bytes = refresh_resp.into_body().collect().await.unwrap().to_bytes();
        let refresh_val: serde_json::Value = serde_json::from_slice(&refresh_bytes).unwrap();
        assert_eq!(refresh_val["native_available"], true);
        assert!(refresh_val.get("python_executable").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_agama_respects_backend_execution_mode() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-agama-mode-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Set agama backend mode to upstream
        let mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "agama", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(mode_req).await.unwrap().status(),
            StatusCode::OK
        );

        // Probe status to know whether host Python has agama installed
        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/agama/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        let agama_avail = status_val["agama_available"].as_bool().unwrap_or(false);

        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/agama/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        if agama_avail {
            assert_eq!(run_resp.status(), StatusCode::OK);
        } else {
            assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);
        }

        // Switching to preview always succeeds
        let preview_mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "agama", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(preview_mode_req).await.unwrap().status(),
            StatusCode::OK
        );
        let preview_run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/agama/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_run_resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
