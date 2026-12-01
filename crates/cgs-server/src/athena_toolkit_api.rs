//! Axum HTTP handlers for the Athena++ / PLUTO Grid MHD Simulation Studio:
//! - `POST /api/toolkits/athena/run`: Runs the native Rust 1D/2D finite-volume
//!   HLL/HLLD conservative MHD/hydro solver with exact conservation diagnostics
//!   and canonical `athinput`, `pluto.ini`, and BibTeX exporters.
//! - `GET /api/toolkits/athena/status`: Cached (60s TTL), bounded-timeout (<= 3s)
//!   local Athena++ / PLUTO bridge availability probe (booleans + sanitized versions only).

use axum::{http::StatusCode, Json};
use cgs_core::athena_toolkit::{
    detect_athena_pluto_bridge, run_athena_studio, AthenaPlutoBridgeStatus, AthenaProblemPreset,
    AthenaRunRequest, AthenaRunResponse,
};

/// Run the Athena++ / PLUTO Grid MHD Simulation Studio (`POST /api/toolkits/athena/run`).
///
/// Accepts JSON matching [`AthenaRunRequest`]. When `preset` is provided, preset defaults
/// are seeded first and any explicitly supplied JSON keys override those defaults.
pub async fn athena_run_handler(
    Json(raw_payload): Json<serde_json::Value>,
) -> Result<Json<AthenaRunResponse>, (StatusCode, Json<serde_json::Value>)> {
    let override_map = raw_payload.as_object().ok_or_else(|| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Athena++/PLUTO run payload must be a JSON object"
            })),
        )
    })?;

    let mut base = if let Some(preset_str) = override_map.get("preset").and_then(|v| v.as_str()) {
        let preset = AthenaProblemPreset::from_str_id(preset_str).ok_or_else(|| {
            (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Unknown Athena++/PLUTO preset: {preset_str}")
                })),
            )
        })?;
        serde_json::to_value(AthenaRunRequest::from_preset(preset))
            .unwrap_or_else(|_| serde_json::json!({}))
    } else {
        serde_json::to_value(AthenaRunRequest::default()).unwrap_or_else(|_| serde_json::json!({}))
    };

    if let Some(base_map) = base.as_object_mut() {
        for (k, v) in override_map {
            if !v.is_null() {
                if k == "preset" {
                    if let Some(p_str) = v.as_str() {
                        if let Some(p) = AthenaProblemPreset::from_str_id(p_str) {
                            base_map.insert(k.clone(), serde_json::json!(p.id()));
                            continue;
                        }
                    }
                }
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    let req: AthenaRunRequest = serde_json::from_value(base).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("Invalid Athena++ request: {err}") })),
        )
    })?;

    let result = tokio::task::spawn_blocking(move || run_athena_studio(&req))
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Athena++ task failed: {err}") })),
            )
        })?;

    match result {
        Ok(resp) => Ok(Json(resp)),
        Err(msg) => Err((
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )),
    }
}

/// Probe local Athena++ / PLUTO bridge availability (`GET /api/toolkits/athena/status`).
pub async fn athena_status_handler(
) -> Result<Json<AthenaPlutoBridgeStatus>, (StatusCode, Json<serde_json::Value>)> {
    let status = tokio::task::spawn_blocking(detect_athena_pluto_bridge)
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Athena++ status probe failed: {err}") })),
            )
        })?;
    Ok(Json(status))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::{header, Request},
        routing::{get, post},
        Router,
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        Router::new()
            .route("/api/toolkits/athena/run", post(athena_run_handler))
            .route("/api/toolkits/athena/status", get(athena_status_handler))
    }

    #[tokio::test]
    async fn athena_status_endpoint_returns_safe_bridge_status() {
        let app = test_router();
        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/athena/status")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "athena");
        assert_eq!(val["native_available"], true);
        assert!(val.get("python_executable").is_none());
    }

    #[tokio::test]
    async fn athena_run_endpoint_executes_1d_and_2d_presets_and_rejects_bad_input() {
        let app = test_router();

        // 1. 1D Brio-Wu MHD preset
        let req_1d = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "brio_wu_mhd",
                    "riemann_solver": "hlld",
                    "nx": 128
                })
                .to_string(),
            ))
            .unwrap();
        let resp_1d = app.clone().oneshot(req_1d).await.unwrap();
        assert_eq!(resp_1d.status(), StatusCode::OK);
        let bytes_1d = resp_1d.into_body().collect().await.unwrap().to_bytes();
        let val_1d: serde_json::Value = serde_json::from_slice(&bytes_1d).unwrap();
        assert_eq!(val_1d["dimensions"], 1);
        assert_eq!(val_1d["profile_1d"].as_array().unwrap().len(), 128);
        assert!(val_1d["diagnostics"]["mass_rel_error"].as_f64().unwrap() < 1e-10);
        assert!(val_1d["athinput"].as_str().unwrap().contains("<hydro>"));
        assert!(val_1d["pluto_ini"].as_str().unwrap().contains("[Solver]"));

        // 2. 2D Sedov-Taylor blast preset
        let req_2d = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "sedov_taylor_blast",
                    "nx": 32,
                    "ny": 32,
                    "t_end": 0.05
                })
                .to_string(),
            ))
            .unwrap();
        let resp_2d = app.clone().oneshot(req_2d).await.unwrap();
        assert_eq!(resp_2d.status(), StatusCode::OK);
        let bytes_2d = resp_2d.into_body().collect().await.unwrap().to_bytes();
        let val_2d: serde_json::Value = serde_json::from_slice(&bytes_2d).unwrap();
        assert_eq!(val_2d["dimensions"], 2);
        assert_eq!(val_2d["grid_2d"]["rho"].as_array().unwrap().len(), 1024);

        // 3. Unknown preset -> 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/athena/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "nonexistent_mhd_case" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn athena_run_endpoint_rejects_non_object_json_payloads() {
        let app = test_router();
        for body in ["null", "[]", "\"brio_wu_mhd\"", "42", "true"] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/athena/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 BAD_REQUEST for non-object payload {body}"
            );
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert!(
                val["error"].as_str().is_some(),
                "expected error message for payload {body}"
            );
        }
    }
}
