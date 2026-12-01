//! Dual-Engine server API handlers for the `lenstronomy` Strong Gravitational Lensing Studio.
//!
//! - `POST /api/toolkits/lenstronomy/run`: validates JSON object + preset strictly, preserves
//!   explicit `preset: null`, runs the native Rust SIE + external shear + NFW subhalo solver
//!   inside `tokio::task::spawn_blocking`, and returns 2D maps, critical curves/caustics,
//!   multiple-image time delays, `run_lenstronomy.py`, and BibTeX.
//! - `GET  /api/toolkits/lenstronomy/status`: runs the cached (`OnceLock` + 60 s TTL),
//!   shared-deadline (`<= 2.5 s`) read-only local `lenstronomy` Python probe without exposing
//!   any host filesystem paths.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::lenstronomy_toolkit::{
    detect_local_lenstronomy_bridge, run_lenstronomy_toolkit, LenstronomyPreset,
};
use serde_json::{Map, Value};

fn bad_request(msg: impl Into<String>) -> Response {
    (
        StatusCode::BAD_REQUEST,
        Json(serde_json::json!({ "error": msg.into() })),
    )
        .into_response()
}

fn internal_error(msg: impl Into<String>) -> Response {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({ "error": msg.into() })),
    )
        .into_response()
}

fn read_opt_f64(map: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => match num.as_f64() {
            Some(v) if v.is_finite() => Ok(Some(v)),
            _ => Err(format!("Parameter '{key}' must be a finite number.")),
        },
        Some(_) => Err(format!("Parameter '{key}' must be a finite number.")),
    }
}

fn read_opt_bool(map: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("Parameter '{key}' must be a boolean.")),
    }
}

fn read_opt_usize(map: &Map<String, Value>, key: &str) -> Result<Option<usize>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => match num.as_u64() {
            Some(v) => Ok(Some(v as usize)),
            None => Err(format!("Parameter '{key}' must be a positive integer.")),
        },
        Some(_) => Err(format!("Parameter '{key}' must be a positive integer.")),
    }
}

/// `POST /api/toolkits/lenstronomy/run`
pub async fn lenstronomy_toolkit_run_handler(Json(payload): Json<Value>) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Strictly validate preset and preserve explicit `preset: null`.
    let mut req = match obj.get("preset") {
        None => LenstronomyPreset::Rxj1131Quad.default_request(),
        Some(Value::Null) => {
            let mut base = LenstronomyPreset::Rxj1131Quad.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut base = LenstronomyPreset::Rxj1131Quad.default_request();
                base.preset = None;
                base
            } else {
                match LenstronomyPreset::from_name(trimmed) {
                    Some(p) => p.default_request(),
                    None => {
                        return bad_request(format!("Unsupported lenstronomy preset '{trimmed}'"));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Parameter 'preset' must be a string or null.");
        }
    };

    macro_rules! apply_f64 {
        ($field:ident) => {
            match read_opt_f64(obj, stringify!($field)) {
                Ok(Some(v)) => req.$field = v,
                Ok(None) => {}
                Err(e) => return bad_request(e),
            }
        };
    }

    apply_f64!(z_lens);
    apply_f64!(z_source);
    apply_f64!(h0_kms_mpc);
    apply_f64!(omega_m);
    apply_f64!(theta_e_arcsec);
    apply_f64!(axis_ratio_q);
    apply_f64!(lens_pa_deg);
    apply_f64!(gamma_ext);
    apply_f64!(gamma_ext_pa_deg);
    apply_f64!(subhalo_log10_m200);
    apply_f64!(subhalo_c200);
    apply_f64!(subhalo_x_arcsec);
    apply_f64!(subhalo_y_arcsec);
    apply_f64!(source_x_arcsec);
    apply_f64!(source_y_arcsec);
    apply_f64!(source_r_eff_arcsec);
    apply_f64!(source_sersic_n);
    apply_f64!(source_axis_ratio);
    apply_f64!(source_pa_deg);
    apply_f64!(fov_half_arcsec);

    match read_opt_bool(obj, "subhalo_enabled") {
        Ok(Some(b)) => req.subhalo_enabled = b,
        Ok(None) => {}
        Err(e) => return bad_request(e),
    }
    match read_opt_usize(obj, "grid_size") {
        Ok(Some(n)) => req.grid_size = n,
        Ok(None) => {}
        Err(e) => return bad_request(e),
    }

    match tokio::task::spawn_blocking(move || run_lenstronomy_toolkit(&req)).await {
        Ok(Ok(resp)) => Json(resp).into_response(),
        Ok(Err(err)) => bad_request(err),
        Err(join_err) => internal_error(format!(
            "lenstronomy solver task failed: {join_err}"
        )),
    }
}

/// `GET /api/toolkits/lenstronomy/status`
pub async fn lenstronomy_toolkit_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_local_lenstronomy_bridge).await {
        Ok(status) => Json(status).into_response(),
        Err(join_err) => internal_error(format!(
            "lenstronomy status probe task failed: {join_err}"
        )),
    }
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
        Router::new()
            .route(
                "/api/toolkits/lenstronomy/run",
                post(lenstronomy_toolkit_run_handler),
            )
            .route(
                "/api/toolkits/lenstronomy/status",
                get(lenstronomy_toolkit_status_handler),
            )
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_solves_preset_and_preserves_explicit_null_preset() {
        let app = test_router();

        // 1. Valid preset run
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "rxj1131_quad",
                            "grid_size": 48
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "rxj1131_quad");
        assert_eq!(json["grid_size"], 48);
        assert_eq!(json["images"].as_array().unwrap().len(), 4);
        assert!(json["summary"]["max_time_delay_days"].as_f64().unwrap() > 1.0);
        assert!(json["run_lenstronomy_py"]
            .as_str()
            .unwrap()
            .contains("LensModel"));
        assert!(json["bibtex"]
            .as_str()
            .unwrap()
            .contains("Birrer2018PDU"));

        // 2. Explicit `preset: null` must be preserved as null in response
        let custom_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "theta_e_arcsec": 1.35,
                            "axis_ratio_q": 0.88,
                            "grid_size": 36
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
        assert!(custom_json["preset_id"].is_null());
        assert_eq!(custom_json["preset_label"], "Custom Strong Lens");
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_rejects_non_object_json_and_unknown_preset() {
        let app = test_router();

        // 1. Non-object JSON (array) -> 400
        let arr_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(arr_resp.status(), StatusCode::BAD_REQUEST);

        // 2. Unknown preset -> 400
        let bad_preset_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "unknown_lens_999" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Invalid parameter type -> 400
        let bad_type_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "theta_e_arcsec": "not_a_number" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_type_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn lenstronomy_status_endpoint_is_path_free_and_reports_booleans() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/lenstronomy/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "lenstronomy");
        assert_eq!(json["native_available"], true);
        assert!(json["external_available"].is_boolean());
        assert!(json["python_available"].is_boolean());
        let raw = String::from_utf8_lossy(&body);
        assert!(!raw.contains("/usr/"));
        assert!(!raw.contains("/home/"));
        assert!(!raw.contains("sys.executable"));
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_preserves_hidden_preset_fields_on_custom_edit() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "z_lens": 0.222,
                            "z_source": 0.609,
                            "h0_kms_mpc": 67.4,
                            "omega_m": 0.315,
                            "theta_e_arcsec": 1.45,
                            "axis_ratio_q": 0.92,
                            "lens_pa_deg": 15.0,
                            "gamma_ext": 0.025,
                            "gamma_ext_pa_deg": -40.0,
                            "subhalo_enabled": false,
                            "subhalo_log10_m200": 9.0,
                            "subhalo_c200": 16.0,
                            "subhalo_x_arcsec": 1.25,
                            "subhalo_y_arcsec": 0.40,
                            "source_x_arcsec": 0.015,
                            "source_y_arcsec": 0.010,
                            "source_r_eff_arcsec": 0.28,
                            "source_sersic_n": 1.2,
                            "source_axis_ratio": 0.80,
                            "source_pa_deg": 35.0,
                            "fov_half_arcsec": 3.2,
                            "grid_size": 36
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert!(json["preset_id"].is_null());
        assert!((json["cosmology"]["omega_m"].as_f64().unwrap() - 0.315).abs() < 1e-6);
        assert!((json["fov_half_arcsec"].as_f64().unwrap() - 3.2).abs() < 1e-6);
    }
}
