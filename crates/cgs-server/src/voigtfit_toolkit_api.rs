//! Axum HTTP handlers for the VoigtFit QSO / CGM / DLA Multi-Component Fitter:
//! - `GET /api/toolkits/voigtfit/status`: Local bridge probe reporting native
//!   Rust Faddeeva Voigt + LM engine readiness and optional local Python `VoigtFit` availability.
//! - `POST /api/toolkits/voigtfit/run`: Runs multi-component, multi-ion tied-kinematics Voigt
//!   profile synthesis + Levenberg-Marquardt fitting with thermal+turbulent b-parameter
//!   decomposition, reduced chi^2, residuals, LaTeX/CSV parameter tables, and `run_voigtfit.py`.
//! - `POST /api/toolkits/voigtfit/upstream`: Runs the native fit and cross-checks it against
//!   local upstream Python `VoigtFit` on the exact same data, LSF kernels, and atomic data.

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::voigtfit_toolkit::{
    detect_local_voigtfit_bridge_with_python, run_upstream_voigtfit_comparison_with_python,
    run_voigtfit_toolkit, VoigtfitToolkitRequest, VoigtfitToolkitResult,
};

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::prefer_upstream_from_request;
use crate::AppState;

/// `GET /api/toolkits/voigtfit/status`
pub async fn voigtfit_status_handler(State(state): State<AppState>) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("voigtfit")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let res = tokio::task::spawn_blocking(move || {
        detect_local_voigtfit_bridge_with_python(managed_py.as_deref())
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("voigtfit bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/voigtfit/run`
pub async fn voigtfit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "voigtfit request body must be a JSON object" })),
        )
            .into_response();
    }
    let backend_pref = state.backends.mode_for("voigtfit");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match serde_json::from_value::<VoigtfitToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("invalid voigtfit request payload: {e}") })),
            )
                .into_response();
        }
    };

    let managed_info = state
        .envs
        .managed_python_for_toolkit("voigtfit")
        .map(|(g, p)| (g.to_string(), p.to_string_lossy().into_owned()));

    let res = tokio::task::spawn_blocking(move || -> Result<VoigtfitToolkitResult, String> {
        run_voigtfit_toolkit(&req)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("voigtfit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let managed_py = managed_info.as_ref().map(|(_, p)| p.clone());
        let env_group = managed_info
            .as_ref()
            .map(|(g, _)| g.clone())
            .or_else(|| crate::envs::group_for_toolkit("voigtfit").map(str::to_string));
        let native_clone = payload.clone();
        let up_res = tokio::task::spawn_blocking(move || {
            run_upstream_voigtfit_comparison_with_python(&native_clone, managed_py.as_deref())
        })
        .await;
        match up_res {
            Ok(Ok(comp)) => {
                let ver = comp.python_voigtfit_version.clone();
                payload.engine = format!("upstream_voigtfit ({ver})");
                payload.upstream_comparison = Some(comp);
                if let Ok(mut out_val) = serde_json::to_value(&payload) {
                    if let Some(obj) = out_val.as_object_mut() {
                        obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                        obj.insert(
                            "engine_used".to_string(),
                            serde_json::json!(format!("upstream_voigtfit ({ver})")),
                        );
                        obj.insert("env_group".to_string(), serde_json::json!(env_group));
                    }
                    return (StatusCode::OK, Json(out_val)).into_response();
                }
            }
            Ok(Err(err_msg)) if backend_pref == BackendExecutionMode::Upstream => {
                let status = if err_msg.contains("not installed") {
                    StatusCode::SERVICE_UNAVAILABLE
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return (status, Json(serde_json::json!({ "error": err_msg }))).into_response();
            }
            Err(e) if backend_pref == BackendExecutionMode::Upstream => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("voigtfit upstream worker failed: {e}") })),
                )
                    .into_response();
            }
            Ok(Err(err_msg)) => crate::provenance::note_upstream_failure(err_msg),
            Err(e) => crate::provenance::note_upstream_failure(e.to_string()),
            _ => {}
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
}

/// `POST /api/toolkits/voigtfit/upstream`
pub async fn voigtfit_upstream_handler(
    State(state): State<AppState>,
    Json(req): Json<VoigtfitToolkitRequest>,
) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("voigtfit")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let res = tokio::task::spawn_blocking(move || -> Result<VoigtfitToolkitResult, (StatusCode, String)> {
        let mut native = run_voigtfit_toolkit(&req).map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        let comparison =
            run_upstream_voigtfit_comparison_with_python(&native, managed_py.as_deref()).map_err(
                |e| {
                    let status = if e.contains("not installed") {
                        StatusCode::SERVICE_UNAVAILABLE
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    (status, e)
                },
            )?;
        native.upstream_comparison = Some(comparison);
        Ok(native)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err((status, msg))) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("voigtfit upstream worker failed: {e}") })),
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
    async fn api_toolkits_voigtfit_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-voigtfit-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/voigtfit/run with default DLA preset
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/voigtfit/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "dla_z25");
        assert_eq!(val["lines"].as_array().unwrap().len(), 4);
        assert_eq!(val["components"].as_array().unwrap().len(), 2);
        assert!(val["summary"]["reduced_chi2"].as_f64().unwrap().is_finite());
        assert!(val["latex_table"]
            .as_str()
            .unwrap()
            .contains("\\begin{tabular}"));
        assert!(val["csv_table"]
            .as_str()
            .unwrap()
            .contains("component,v_kms"));
        assert!(val["run_voigtfit_py"]
            .as_str()
            .unwrap()
            .contains("import VoigtFit"));

        // 1b. POST /api/toolkits/voigtfit/run with only preset_id expands that preset
        let cgm_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/voigtfit/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"preset_id":"cgm_civ_siiv"}"#))
            .unwrap();
        let cgm_resp = app.clone().oneshot(cgm_req).await.unwrap();
        assert_eq!(cgm_resp.status(), StatusCode::OK);
        let cgm_bytes = cgm_resp.into_body().collect().await.unwrap().to_bytes();
        let cgm_val: serde_json::Value = serde_json::from_slice(&cgm_bytes).unwrap();
        assert_eq!(cgm_val["preset_id"], "cgm_civ_siiv");
        assert!((cgm_val["z_sys"].as_f64().unwrap() - 0.13).abs() < 1e-6);
        assert_eq!(cgm_val["components"].as_array().unwrap().len(), 3);

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "z_sys": -2.0 }),
            serde_json::json!({ "resolving_power": 50.0 }),
            serde_json::json!({ "line_tags": ["BAD_LINE_9999"] }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/voigtfit/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/voigtfit/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/voigtfit/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["toolkit"], "voigtfit");
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("VoigtFit"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
