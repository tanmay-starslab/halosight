//! Axum HTTP handlers for the PHOEBE Eclipsing Binary Light-Curve & RV Studio:
//! - `GET /api/toolkits/phoebe/status`: Cached (`60s` TTL), bounded-timeout (`<= 3s`),
//!   path-free local external `phoebe` Python bridge probe.
//! - `POST /api/toolkits/phoebe/run`: Runs the native Rust PHOEBE eclipsing binary
//!   light-curve, radial velocity, and Roche-potential geometry solver with optional
//!   preset seeding and reproducible `run_phoebe.py` + BibTeX export.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::phoebe_toolkit::{
    detect_phoebe_bridge, run_phoebe_toolkit, PhoebeRunRequest, PhoebeRunResponse,
};

/// `GET /api/toolkits/phoebe/status`
pub async fn phoebe_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_phoebe_bridge).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("PHOEBE bridge probe task failed: {err}")
            })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/phoebe/run`
///
/// If `"preset"` is supplied in the JSON payload, preset defaults are seeded first
/// and any explicitly supplied keys override them.
pub async fn phoebe_run_handler(Json(raw_payload): Json<serde_json::Value>) -> Response {
    let mut base = match raw_payload.get("preset") {
        None => serde_json::to_value(PhoebeRunRequest::default())
            .unwrap_or_else(|_| serde_json::json!({})),
        Some(serde_json::Value::Null) => serde_json::to_value(PhoebeRunRequest {
            preset: None,
            ..PhoebeRunRequest::default()
        })
        .unwrap_or_else(|_| serde_json::json!({})),
        Some(serde_json::Value::String(preset_name)) => {
            match PhoebeRunRequest::try_from_preset(preset_name) {
                Some(preset_req) => serde_json::to_value(preset_req)
                    .unwrap_or_else(|_| serde_json::json!({})),
                None => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!(
                                "Unknown PHOEBE preset '{}'. Valid presets: {}",
                                preset_name,
                                PhoebeRunRequest::KNOWN_PRESETS.join(", ")
                            )
                        })),
                    )
                        .into_response();
                }
            }
        }
        Some(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Invalid PHOEBE preset: expected a string or null"
                })),
            )
                .into_response();
        }
    };

    if let (Some(base_obj), Some(in_obj)) = (base.as_object_mut(), raw_payload.as_object()) {
        for (k, v) in in_obj {
            if k == "preset" {
                continue;
            }
            if !v.is_null() {
                base_obj.insert(k.clone(), v.clone());
            }
        }
    }

    let req: PhoebeRunRequest = match serde_json::from_value(base) {
        Ok(parsed) => parsed,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Invalid PHOEBE request payload: {err}")
                })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || -> Result<PhoebeRunResponse, String> {
        run_phoebe_toolkit(&req)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("PHOEBE toolkit worker failed: {err}")
            })),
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
    async fn api_toolkits_phoebe_run_and_status_integration() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-phoebe-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Run with preset + override
        let body_json = serde_json::json!({
            "preset": "eccentric_eb",
            "target_name": "DI_Her_Test",
            "inclination_deg": 89.2,
            "n_phases": 121
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "phoebe");
        assert_eq!(val["config"]["target_name"], "DI_Her_Test");
        assert_eq!(val["light_curve"].as_array().unwrap().len(), 121);
        assert_eq!(val["rv_curve"].as_array().unwrap().len(), 121);
        assert!(val["derived"]["primary_eclipse_depth"].as_f64().unwrap() > 0.0);
        assert!(val["run_phoebe_py"]
            .as_str()
            .unwrap()
            .contains("phoebe.default_binary("));
        assert!(val["bibtex"].as_str().unwrap().contains("Prsa2016PHOEBE"));

        // 2. Invalid morphology string => 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "morphology": "nonexistent_mode" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 2b. Unrecognized preset identifier => 400 BAD_REQUEST
        let bad_preset_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "algoll" }).to_string(),
            ))
            .unwrap();
        let bad_preset_resp = app.clone().oneshot(bad_preset_req).await.unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);
        let bad_preset_bytes = bad_preset_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_preset_val: serde_json::Value = serde_json::from_slice(&bad_preset_bytes).unwrap();
        assert!(bad_preset_val["error"]
            .as_str()
            .unwrap()
            .contains("Unknown PHOEBE preset"));

        // 3. GET /api/toolkits/phoebe/status returns safe path-free bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/phoebe/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_text = String::from_utf8_lossy(&status_bytes);
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["toolkit_id"], "phoebe");
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["install_command"], "pip install phoebe");
        assert!(!status_text.contains("python_executable"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
