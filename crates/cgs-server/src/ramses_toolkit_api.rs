//! Dual-Engine server API handlers for the RAMSES / Pymses AMR Octree Hydrodynamics Studio.
//!
//! - `POST /api/toolkits/ramses/run`: strictly validates JSON object payloads, preserves explicit
//!   `preset: null`, rejects unknown non-empty presets and non-object JSON with `400 Bad Request`,
//!   and runs the native Rust AMR solver on a blocking thread (`500` on JoinError).
//! - `GET  /api/toolkits/ramses/status`: returns cached (`60s` TTL), bounded-timeout (`<= 2.5s`),
//!   path-free local bridge status for `ramses`, `pymses`, and `yt`.

use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::ramses_toolkit::{
    probe_local_ramses_bridge, run_ramses_toolkit, RamsesPreset, RamsesToolkitRequest,
};
use serde::Deserialize;
use serde_json::Value;

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RamsesPatchFields {
    run_name: Option<String>,
    cosmo_enabled: Option<bool>,
    box_len_mpc_h: Option<f64>,
    redshift: Option<f64>,
    levelmin: Option<u32>,
    levelmax: Option<u32>,
    m_refine: Option<f64>,
    jeans_ncells: Option<u32>,
    t_floor_k: Option<f64>,
    gamma_poly: Option<f64>,
    n_star_cm3: Option<f64>,
    mach_number: Option<f64>,
    virial_alpha: Option<f64>,
    b_turb: Option<f64>,
    plasma_beta: Option<f64>,
    eps_star_base: Option<f64>,
    rt_enabled: Option<bool>,
    mhd_enabled: Option<bool>,
}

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

/// Handler for `GET /api/toolkits/ramses/status`.
pub async fn ramses_toolkit_status_handler() -> Response {
    match tokio::task::spawn_blocking(probe_local_ramses_bridge).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(_) => internal_error("RAMSES bridge probe worker panicked or was cancelled."),
    }
}

/// Handler for `POST /api/toolkits/ramses/run`.
pub async fn ramses_toolkit_run_handler(Json(raw): Json<Value>) -> Response {
    let Some(obj) = raw.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Resolve preset semantics:
    // - Explicit `"preset": null` -> start from default numeric baseline with `preset = None`.
    // - Explicit `"preset": "<non-empty>"` -> validate preset (400 if unknown) and seed from it.
    // - Omitted `"preset"` or empty string -> default to `CosmoZoomCgm`.
    let mut req: RamsesToolkitRequest = match obj.get("preset") {
        Some(Value::Null) => {
            let mut base = RamsesPreset::CosmoZoomCgm.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                RamsesPreset::CosmoZoomCgm.default_request()
            } else {
                match RamsesPreset::from_name(trimmed) {
                    Some(p) => p.default_request(),
                    None => {
                        return bad_request(format!("Unknown RAMSES preset '{trimmed}'."));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
        None => RamsesPreset::CosmoZoomCgm.default_request(),
    };

    let patch: RamsesPatchFields = match serde_json::from_value(raw) {
        Ok(p) => p,
        Err(err) => return bad_request(format!("Invalid RAMSES request field: {err}")),
    };

    if let Some(v) = patch.run_name {
        req.run_name = v;
    }
    if let Some(v) = patch.cosmo_enabled {
        req.cosmo_enabled = Some(v);
    }
    if let Some(v) = patch.box_len_mpc_h {
        req.box_len_mpc_h = v;
    }
    if let Some(v) = patch.redshift {
        req.redshift = v;
    }
    if let Some(v) = patch.levelmin {
        req.levelmin = v;
    }
    if let Some(v) = patch.levelmax {
        req.levelmax = v;
    }
    if let Some(v) = patch.m_refine {
        req.m_refine = v;
    }
    if let Some(v) = patch.jeans_ncells {
        req.jeans_ncells = v;
    }
    if let Some(v) = patch.t_floor_k {
        req.t_floor_k = v;
    }
    if let Some(v) = patch.gamma_poly {
        req.gamma_poly = v;
    }
    if let Some(v) = patch.n_star_cm3 {
        req.n_star_cm3 = v;
    }
    if let Some(v) = patch.mach_number {
        req.mach_number = v;
    }
    if let Some(v) = patch.virial_alpha {
        req.virial_alpha = v;
    }
    if let Some(v) = patch.b_turb {
        req.b_turb = v;
    }
    if let Some(v) = patch.plasma_beta {
        req.plasma_beta = v;
    }
    if let Some(v) = patch.eps_star_base {
        req.eps_star_base = v;
    }
    if let Some(v) = patch.rt_enabled {
        req.rt_enabled = v;
    }
    if let Some(v) = patch.mhd_enabled {
        req.mhd_enabled = v;
    }

    match tokio::task::spawn_blocking(move || run_ramses_toolkit(&req)).await {
        Ok(Ok(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Ok(Err(err)) => bad_request(err),
        Err(_) => internal_error("RAMSES AMR solver worker panicked or was cancelled."),
    }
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
            .route("/api/toolkits/ramses/run", post(ramses_toolkit_run_handler))
            .route(
                "/api/toolkits/ramses/status",
                get(ramses_toolkit_status_handler),
            )
    }

    #[tokio::test]
    async fn ramses_status_endpoint_is_ok_and_path_free() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/ramses/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["toolkit"], "ramses");
        assert_eq!(v["native_available"], true);
        assert!(!text.contains("/usr/"));
        assert!(!text.contains("sys.executable"));
    }

    #[tokio::test]
    async fn ramses_run_endpoint_handles_presets_and_explicit_null() {
        let app = test_router();
        // Default {}
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let v: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["preset_id"], "cosmo_zoom_cgm");
        assert!(v["octree_levels"].as_array().unwrap().len() >= 2);
        assert!(v["ramses_nml"].as_str().unwrap().contains("&AMR_PARAMS"));
        assert!(v["pymses_script"].as_str().unwrap().contains("pymses"));

        // Explicit preset: null must stay null
        let resp_null = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": null, "levelmin": 7, "levelmax": 14, "cosmo_enabled": false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_null.status(), StatusCode::OK);
        let bytes_null = resp_null.into_body().collect().await.unwrap().to_bytes();
        let v_null: Value = serde_json::from_slice(&bytes_null).unwrap();
        assert!(v_null["preset_id"].is_null());
        assert_eq!(v_null["cosmo_enabled"], false);
        assert!(v_null["ramses_nml"].as_str().unwrap().contains("cosmo=.false."));
        assert_eq!(v_null["levelmin"], 7);
        assert_eq!(v_null["levelmax"], 14);

        // Isolated preset must emit cosmo=.false. and exact 100 pc physical box
        let resp_gmc = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "gmc_turbulent_collapse"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_gmc.status(), StatusCode::OK);
        let bytes_gmc = resp_gmc.into_body().collect().await.unwrap().to_bytes();
        let v_gmc: Value = serde_json::from_slice(&bytes_gmc).unwrap();
        assert_eq!(v_gmc["cosmo_enabled"], false);
        assert!(v_gmc["ramses_nml"].as_str().unwrap().contains("cosmo=.false."));
        assert!(!v_gmc["ramses_nml"].as_str().unwrap().contains("filetype='grafic'"));
        assert!((v_gmc["summary"]["box_len_phys_kpc"].as_f64().unwrap() - 0.1).abs() < 1e-12);
    }

    #[tokio::test]
    async fn ramses_run_endpoint_rejects_bad_preset_and_non_object_json() {
        let app = test_router();

        // Unknown preset -> 400
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "not_a_real_preset"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON array -> 400
        let resp_arr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_arr.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON null -> 400
        let resp_null = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("null"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_null.status(), StatusCode::BAD_REQUEST);
    }
}
