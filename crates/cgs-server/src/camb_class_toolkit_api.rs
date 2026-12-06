//! Dual-Engine HTTP API handlers for the CAMB / CLASS Boltzmann Cosmology Studio.
//!
//! - `POST /api/toolkits/camb-class/run`: validates JSON object payload, preserves
//!   explicit `"preset": null`, rejects unknown presets / enums / non-object JSON
//!   with `400 Bad Request`, executes the native Rust Boltzmann solver in
//!   `tokio::task::spawn_blocking`, and returns `500 Internal Server Error` on JoinError.
//! - `GET  /api/toolkits/camb-class/status`: executes the cached, bounded-timeout
//!   (`<= 2.5s`), path-free local `camb` / `classy` Python probe in `spawn_blocking`.

use crate::api_helpers::{bad_request, internal_error};
use crate::cosmo_igm_upstream::probe_managed_packages;
use crate::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::camb_class_toolkit::{
    run_camb_class_toolkit, BoltzmannCodeTarget, CambClassPreset, CambClassRequest, NonlinearModel,
};
use serde_json::{Map, Value};

fn parse_opt_f64(obj: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let v = n
                .as_f64()
                .ok_or_else(|| format!("Parameter '{key}' must be a finite number"))?;
            if !v.is_finite() {
                return Err(format!("Parameter '{key}' must be a finite number"));
            }
            Ok(Some(v))
        }
        Some(_) => Err(format!("Parameter '{key}' must be a number")),
    }
}

fn parse_opt_usize(obj: &Map<String, Value>, key: &str) -> Result<Option<usize>, String> {
    match obj.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(n)) => {
            let u = n
                .as_u64()
                .ok_or_else(|| format!("Parameter '{key}' must be a non-negative integer"))?;
            Ok(Some(u as usize))
        }
        Some(_) => Err(format!("Parameter '{key}' must be a non-negative integer")),
    }
}

fn parse_camb_class_payload(payload: Value) -> Result<CambClassRequest, String> {
    let obj = payload
        .as_object()
        .ok_or_else(|| "Request body must be a JSON object".to_string())?;

    let mut req = match obj.get("preset") {
        // Explicit `"preset": null` -> custom cosmology seeded from Planck 2018 values,
        // preserving `req.preset = None` so `preset_id == "custom"`.
        Some(Value::Null) => {
            let mut r = CambClassPreset::Planck18Lcdm.default_request();
            r.preset = None;
            r.run_label = "custom_cosmo".to_string();
            r
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut r = CambClassPreset::Planck18Lcdm.default_request();
                r.preset = None;
                r
            } else {
                let preset = CambClassPreset::from_name(trimmed)
                    .ok_or_else(|| format!("Unknown CAMB/CLASS preset '{trimmed}'"))?;
                preset.default_request()
            }
        }
        Some(_) => {
            return Err("Parameter 'preset' must be a string or null".to_string());
        }
        None => CambClassPreset::Planck18Lcdm.default_request(),
    };

    if let Some(val) = obj.get("code_target") {
        match val {
            Value::Null => {}
            Value::String(s) if !s.trim().is_empty() => {
                req.code_target = BoltzmannCodeTarget::from_name(s)
                    .ok_or_else(|| format!("Unsupported code_target '{s}'"))?;
            }
            Value::String(_) => {}
            _ => return Err("Parameter 'code_target' must be a string".to_string()),
        }
    }

    if let Some(val) = obj.get("nonlinear_model") {
        match val {
            Value::Null => {}
            Value::String(s) if !s.trim().is_empty() => {
                req.nonlinear_model = NonlinearModel::from_name(s)
                    .ok_or_else(|| format!("Unsupported nonlinear_model '{s}'"))?;
            }
            Value::String(_) => {}
            _ => return Err("Parameter 'nonlinear_model' must be a string".to_string()),
        }
    }

    if let Some(v) = parse_opt_f64(obj, "h0")? {
        req.h0 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "omega_b_h2")? {
        req.omega_b_h2 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "omega_c_h2")? {
        req.omega_c_h2 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "tau_reio")? {
        req.tau_reio = v;
    }
    if let Some(v) = parse_opt_f64(obj, "ln10_10_as")? {
        req.ln10_10_as = v;
    }
    if let Some(v) = parse_opt_f64(obj, "n_s")? {
        req.n_s = v;
    }
    if let Some(v) = parse_opt_f64(obj, "sum_mnu_ev")? {
        req.sum_mnu_ev = v;
    }
    if let Some(v) = parse_opt_f64(obj, "n_eff")? {
        req.n_eff = v;
    }
    if let Some(v) = parse_opt_f64(obj, "w0")? {
        req.w0 = v;
    }
    if let Some(v) = parse_opt_f64(obj, "wa")? {
        req.wa = v;
    }
    if let Some(v) = parse_opt_f64(obj, "r_tensor")? {
        req.r_tensor = v;
    }
    if let Some(v) = parse_opt_f64(obj, "redshift_pk")? {
        req.redshift_pk = v;
    }
    if let Some(v) = parse_opt_usize(obj, "l_max")? {
        req.l_max = v;
    }
    if let Some(v) = parse_opt_usize(obj, "num_k")? {
        req.num_k = v;
    }
    if let Some(val) = obj.get("run_label") {
        match val {
            Value::Null => {}
            Value::String(s) => req.run_label = s.clone(),
            _ => return Err("Parameter 'run_label' must be a string".to_string()),
        }
    }

    Ok(req)
}

/// `POST /api/toolkits/camb-class/run`
pub async fn camb_class_toolkit_run_handler(Json(payload): Json<Value>) -> Response {
    let req = match parse_camb_class_payload(payload) {
        Ok(r) => r,
        Err(msg) => return bad_request(msg),
    };

    match tokio::task::spawn_blocking(move || run_camb_class_toolkit(&req)).await {
        Ok(Ok(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Ok(Err(msg)) => bad_request(msg),
        Err(_) => internal_error("CAMB/CLASS solver worker task panicked"),
    }
}

/// `GET /api/toolkits/camb-class/status`
pub async fn camb_class_toolkit_status_handler(State(state): State<AppState>) -> Response {
    let probe = probe_managed_packages(&state, "camb-class", &["camb", "classy"]).await;
    let camb_version = probe.packages.get("camb").cloned().flatten();
    let classy_version = probe.packages.get("classy").cloned().flatten();
    let camb_available = camb_version.is_some();
    let classy_available = classy_version.is_some();
    let external_available = camb_available || classy_available;
    let mode = if external_available {
        "upstream_ready"
    } else {
        "analytical_preview"
    };
    let message = if external_available {
        "Upstream Boltzmann solver ready in managed env"
    } else {
        "Analytical Preview active (camb/classy not installed in managed env)"
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "toolkit": "camb-class",
            "native_engine": "cgs-core::camb_class_toolkit (Rust Analytical Preview)",
            "native_available": true,
            "camb_available": camb_available,
            "camb_version": camb_version,
            "classy_available": classy_available,
            "classy_version": classy_version,
            "external_available": external_available,
            "env_group": probe.env_group,
            "mode": mode,
            "message": message,
        })),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request};
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let tmp = std::env::temp_dir().join("cgs-camb-class-api-unit-test");
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route(
                "/api/toolkits/camb-class/run",
                post(camb_class_toolkit_run_handler),
            )
            .route(
                "/api/toolkits/camb-class/status",
                get(camb_class_toolkit_status_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn run_endpoint_computes_desi_preset_and_exporters() {
        let app = test_router();
        let payload = serde_json::json!({
            "preset": "desi_dr1_w0wa",
            "code_target": "class",
            "nonlinear_model": "hmcode2020",
            "num_k": 80,
            "l_max": 2000
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "desi_dr1_w0wa");
        assert_eq!(json["code_target"], "class");
        assert_eq!(json["nonlinear_model"], "hmcode2020");
        assert_eq!(json["matter_pk"].as_array().unwrap().len(), 80);
        assert!(json["derived"]["r_d_mpc"].as_f64().unwrap() > 140.0);
        assert!(json["run_camb_class_py"]
            .as_str()
            .unwrap()
            .contains("def run_class():"));
        assert!(json["params_ini"].as_str().unwrap().contains("wa = -0.7500"));
        assert!(json["bibtex"].as_str().unwrap().contains("Blas2011CLASS"));
    }

    #[tokio::test]
    async fn run_endpoint_preserves_explicit_null_preset_and_rejects_bad_inputs() {
        let app = test_router();

        // Explicit preset: null -> custom
        let custom_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "h0": 70.0,
                            "sum_mnu_ev": 0.15
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_body = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_json: Value = serde_json::from_slice(&custom_body).unwrap();
        assert_eq!(custom_json["preset_id"], "custom");
        assert!(custom_json["params"]["preset"].is_null());
        assert!((custom_json["params"]["h0"].as_f64().unwrap() - 70.0).abs() < 1e-6);

        // Unknown preset -> 400
        let bad_preset = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "nonexistent_cosmo" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_preset.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON array -> 400
        let non_obj = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(non_obj.status(), StatusCode::BAD_REQUEST);

        // Unknown nonlinear_model -> 400
        let bad_nl = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/camb-class/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "nonlinear_model": "magic_nl" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_nl.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_dual_engine_metadata() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/camb-class/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "camb-class");
        assert_eq!(json["native_available"], true);
        assert!(json["camb_available"].is_boolean());
        assert!(json["classy_available"].is_boolean());
        assert!(json["external_available"].is_boolean());
        assert!(json.get("python_executable").is_none());
    }
}
