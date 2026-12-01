//! Axum HTTP handlers for the RADEX / DESPOTIC Non-LTE Molecular Line RT Studio.
//!
//! Routes:
//! - `POST /api/toolkits/radex/run`
//! - `GET  /api/toolkits/radex/status`

use axum::http::StatusCode;
use axum::Json;
use serde_json::{json, Value};

/// Run the RADEX / DESPOTIC Non-LTE Molecular Line RT Studio.
///
/// If `preset` is supplied in the JSON payload, preset defaults are seeded first and
/// any explicitly supplied non-null fields override them.
pub async fn radex_run_handler(
    Json(raw_payload): Json<Value>,
) -> Result<Json<cgs_core::RadexRunResponse>, (StatusCode, Json<Value>)> {
    let mut base = if let Some(preset_name) = raw_payload.get("preset").and_then(|v| v.as_str()) {
        serde_json::to_value(cgs_core::RadexRunRequest::from_preset(preset_name))
            .unwrap_or_else(|_| json!({}))
    } else {
        serde_json::to_value(cgs_core::RadexRunRequest::default()).unwrap_or_else(|_| json!({}))
    };

    if let (Some(base_map), Some(override_map)) = (base.as_object_mut(), raw_payload.as_object()) {
        for (k, v) in override_map {
            if !v.is_null() {
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    let req: cgs_core::RadexRunRequest = serde_json::from_value(base).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid RADEX request: {err}") })),
        )
    })?;

    let resp = tokio::task::spawn_blocking(move || cgs_core::run_radex_studio(&req))
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("RADEX solver task failed: {err}") })),
            )
        })?;

    Ok(Json(resp))
}

/// Detect whether local external `radex`, `despotic`, or `spectralradex` tools are installed.
pub async fn radex_status_handler(
) -> Result<Json<cgs_core::RadexBridgeStatus>, (StatusCode, Json<Value>)> {
    let status = tokio::task::spawn_blocking(cgs_core::detect_radex_bridge)
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("RADEX status probe failed: {err}") })),
            )
        })?;
    Ok(Json(status))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        Router::new()
            .route("/api/toolkits/radex/run", post(radex_run_handler))
            .route("/api/toolkits/radex/status", get(radex_status_handler))
    }

    #[tokio::test]
    async fn test_radex_run_endpoint_preset_and_override() {
        let app = test_router();
        let body = serde_json::json!({
            "preset": "starburst_ulirg",
            "t_kin_k": 95.0,
            "geometry": "uniform_sphere"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let parsed: cgs_core::RadexRunResponse =
            serde_json::from_slice(&bytes).expect("parse RadexRunResponse");

        assert_eq!(parsed.toolkit_id, "radex");
        assert_eq!(parsed.transitions.len(), 12);
        assert!((parsed.config.t_kin_k - 95.0).abs() < 1e-6);
        assert_eq!(parsed.config.geometry, cgs_core::RadexGeometry::UniformSphere);
        assert!(parsed.summary.converged);
        assert!(parsed.radex_inp.contains("co.dat"));
        assert!(parsed.run_despotic_py.contains("from despotic import cloud"));
    }

    #[tokio::test]
    async fn test_radex_run_endpoint_rejects_invalid_molecule() {
        let app = test_router();
        let body = serde_json::json!({
            "molecule": "invalid_species_xyz"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_radex_status_endpoint_returns_sanitized_bridge() {
        let app = test_router();
        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/radex/status")
            .body(Body::empty())
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let text = String::from_utf8(bytes.to_vec()).expect("utf8");
        assert!(!text.contains("/usr/") && !text.contains("/home/"));
        let parsed: cgs_core::RadexBridgeStatus =
            serde_json::from_str(&text).expect("parse RadexBridgeStatus");
        assert_eq!(parsed.toolkit_id, "radex");
        assert_eq!(parsed.native_engine, "cgs-core::radex_toolkit");
    }
}
