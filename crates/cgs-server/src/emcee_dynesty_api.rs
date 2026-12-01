//! Dual-Engine server API handlers for the emcee / dynesty Bayesian Inference Studio.
//!
//! - `GET  /api/toolkits/emcee-dynesty/status`: cached (60s TTL), bounded (<= 2.5s),
//!   path-free local Python `emcee` / `dynesty` bridge status.
//! - `POST /api/toolkits/emcee-dynesty/run`: validates JSON object & preset strictly,
//!   preserves explicit `preset: null`, executes the native Rust Goodman-Weare MCMC +
//!   Dynamic Nested Sampling engine on `spawn_blocking`, and returns `500` on JoinError.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::emcee_dynesty_toolkit::{
    probe_emcee_dynesty_bridge, run_emcee_dynesty_toolkit, EmceeDynestyPreset, EmceeDynestyRequest,
};
use serde_json::{json, Value};

fn bad_request(msg: impl Into<String>) -> Response {
    (StatusCode::BAD_REQUEST, Json(json!({ "error": msg.into() }))).into_response()
}

fn internal_error(msg: impl Into<String>) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(json!({ "error": msg.into() })),
    )
        .into_response()
}

/// `GET /api/toolkits/emcee-dynesty/status`
pub async fn emcee_dynesty_status_handler() -> Response {
    match tokio::task::spawn_blocking(probe_emcee_dynesty_bridge).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!("emcee/dynesty status probe worker failed: {err}")),
    }
}

/// `POST /api/toolkits/emcee-dynesty/run`
pub async fn emcee_dynesty_run_handler(Json(payload): Json<Value>) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Inspect `preset` field carefully:
    // - Missing or `null` -> preserve `preset: None`
    // - Empty/whitespace string -> preserve `preset: None`
    // - Non-empty string -> must match a known preset or return 400 Bad Request
    // - Non-string, non-null value -> return 400 Bad Request
    let mut base_req = EmceeDynestyRequest::default();
    let explicit_preset = match obj.get("preset") {
        None | Some(Value::Null) => {
            base_req.preset = None;
            None
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                base_req.preset = None;
                None
            } else {
                match EmceeDynestyPreset::from_name(trimmed) {
                    Some(preset) => {
                        base_req = preset.default_request();
                        Some(preset)
                    }
                    None => {
                        return bad_request(format!(
                            "Unknown emcee/dynesty preset '{}'. Valid presets: exoplanet_rv, galaxy_rotation, schechter_lf, powerlaw_sed.",
                            trimmed
                        ));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
    };

    // Deserialize partial overrides from the JSON object cleanly
    if let Some(model_val) = obj.get("model") {
        match model_val {
            Value::String(s) => match EmceeDynestyPreset::from_name(s) {
                Some(m) => {
                    if explicit_preset.is_none() {
                        base_req = m.default_request();
                        base_req.preset = None;
                    } else {
                        base_req.model = m;
                    }
                }
                None => {
                    return bad_request(format!(
                        "Unknown model '{}'. Valid models: exoplanet_rv, galaxy_rotation, schechter_lf, powerlaw_sed.",
                        s
                    ));
                }
            },
            Value::Null => {}
            _ => return bad_request("Field 'model' must be a string."),
        }
    }

    if let Some(v) = obj.get("n_walkers") {
        match v.as_u64() {
            Some(n) => base_req.n_walkers = n as usize,
            None => return bad_request("Field 'n_walkers' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("n_steps") {
        match v.as_u64() {
            Some(n) => base_req.n_steps = n as usize,
            None => return bad_request("Field 'n_steps' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("burn_in_frac") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.burn_in_frac = f,
            _ => return bad_request("Field 'burn_in_frac' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("stretch_a") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.stretch_a = f,
            _ => return bad_request("Field 'stretch_a' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("n_live") {
        match v.as_u64() {
            Some(n) => base_req.n_live = n as usize,
            None => return bad_request("Field 'n_live' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("dlogz_tol") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.dlogz_tol = f,
            _ => return bad_request("Field 'dlogz_tol' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("dynamic_nested") {
        match v.as_bool() {
            Some(b) => base_req.dynamic_nested = b,
            None => return bad_request("Field 'dynamic_nested' must be a boolean."),
        }
    }
    if let Some(v) = obj.get("noise_scale") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.noise_scale = f,
            _ => return bad_request("Field 'noise_scale' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("n_data") {
        match v.as_u64() {
            Some(n) => base_req.n_data = n as usize,
            None => return bad_request("Field 'n_data' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("seed") {
        match v.as_u64() {
            Some(n) => base_req.seed = n,
            None => return bad_request("Field 'seed' must be a non-negative integer."),
        }
    }

    match tokio::task::spawn_blocking(move || run_emcee_dynesty_toolkit(&base_req)).await {
        Ok(Ok(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Ok(Err(err)) => bad_request(err),
        Err(join_err) => internal_error(format!("emcee/dynesty worker failed: {join_err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::Request,
        routing::{get, post},
        Router,
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        Router::new()
            .route(
                "/api/toolkits/emcee-dynesty/status",
                get(emcee_dynesty_status_handler),
            )
            .route(
                "/api/toolkits/emcee-dynesty/run",
                post(emcee_dynesty_run_handler),
            )
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_bridge_info() {
        let app = test_router();
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/emcee-dynesty/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "emcee-dynesty");
        assert_eq!(json["native_available"], true);
        assert!(json.get("python_executable").is_none());
    }

    #[tokio::test]
    async fn run_endpoint_succeeds_for_valid_preset_and_null_preset() {
        let app = test_router();
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"exoplanet_rv","n_walkers":16,"n_steps":160,"n_live":36}"#,
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "exoplanet_rv");
        assert!(json["summary"]["delta_log_z"].as_f64().unwrap().is_finite());

        // Explicit preset: null with model override
        let req_null = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":null,"model":"schechter_lf","n_walkers":16,"n_steps":160,"n_live":36}"#,
            ))
            .unwrap();
        let resp_null = app.oneshot(req_null).await.unwrap();
        assert_eq!(resp_null.status(), StatusCode::OK);
        let body_null = resp_null.into_body().collect().await.unwrap().to_bytes();
        let json_null: Value = serde_json::from_slice(&body_null).unwrap();
        assert_eq!(json_null["preset_id"], "schechter_lf");
    }

    #[tokio::test]
    async fn run_endpoint_rejects_unknown_preset_and_non_object_json() {
        let app = test_router();

        let bad_preset = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"preset":"not_a_real_model"}"#))
            .unwrap();
        let resp1 = app.clone().oneshot(bad_preset).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::BAD_REQUEST);

        let non_object = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(r#"[1, 2, 3]"#))
            .unwrap();
        let resp2 = app.oneshot(non_object).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);
    }
}
