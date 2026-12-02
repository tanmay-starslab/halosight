//! Axum HTTP handlers for the Dual-Engine galax (GalacticDynamics/galax) Differentiable
//! Galactic Dynamics Studio:
//! - `GET /api/toolkits/galax/status`: Dual-Engine local bridge probe reporting native
//!   Rust symplectic dual-number engine readiness and optional local Python/JAX `galax`
//!   availability (via bounded-timeout `subprocess_probe`).
//! - `POST /api/toolkits/galax/run`: Integrates 3D orbits (Leapfrog / Yoshida4) in a
//!   composite Milky Way potential (Miyamoto-Nagai disk + Hernquist bulge + spherical/triaxial
//!   NFW halo), computes mock tidal stellar streams (Chen+25 / Fardal+15), and evaluates
//!   exact forward-mode analytic parameter gradients `d(orbit)/d(M_vir, R_s)` mirroring `jax.jacfwd`.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galax_toolkit::{
    detect_local_galax_bridge, run_galax_toolkit, try_preset_request, GalaxToolkitRequest,
    GalaxToolkitResult,
};

fn merge_json_objects(base: &mut serde_json::Value, overlay: serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(overlay_map)) => {
            for (k, v) in overlay_map {
                if let Some(existing) = base_map.get_mut(&k) {
                    if existing.is_object() && v.is_object() {
                        merge_json_objects(existing, v);
                    } else {
                        *existing = v;
                    }
                } else {
                    base_map.insert(k, v);
                }
            }
        }
        (base_slot, other) => {
            *base_slot = other;
        }
    }
}

fn resolve_galax_request(raw: serde_json::Value) -> Result<GalaxToolkitRequest, String> {
    if !raw.is_object() {
        return Err("galax request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(try_preset_request)
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize galax preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<GalaxToolkitRequest>(merged)
        .map_err(|e| format!("invalid galax request payload: {e}"))
}

/// `GET /api/toolkits/galax/status`
pub async fn galax_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_galax_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galax bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/galax/run`
pub async fn galax_run_handler(Json(raw): Json<serde_json::Value>) -> Response {
    let req = match resolve_galax_request(raw) {
        Ok(req) => req,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || -> Result<GalaxToolkitResult, String> {
        run_galax_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("galax worker failed: {e}") })),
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
    async fn api_toolkits_galax_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galax-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galax/run with Yoshida4 + Chen+25 stream + gradients
        let body_json = serde_json::json!({
            "preset_id": "gd1_chen25",
            "potential": {
                "halo_mvir_1e12": 1.05,
                "halo_rs_kpc": 16.0,
                "halo_qy": 0.96,
                "halo_qz": 0.90
            },
            "initial": {
                "x_kpc": -14.4,
                "y_kpc": 0.0,
                "z_kpc": 6.2,
                "vx_kms": -42.0,
                "vy_kms": -195.0,
                "vz_kms": -55.0
            },
            "integrator": "yoshida4",
            "t_total_gyr": 1.5,
            "n_steps": 600,
            "stream": {
                "enabled": true,
                "method": "chen25",
                "progenitor_mass_msun": 20000.0,
                "n_particles": 60,
                "seed": 42
            },
            "compute_gradients": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "gd1_chen25");
        assert!(val["orbit"].as_array().unwrap().len() >= 10);
        assert!(val["gradients"].as_array().unwrap().len() >= 10);
        assert_eq!(val["stream_particles"].as_array().unwrap().len(), 60);
        assert!(val["run_galax_py"].as_str().unwrap().contains("jax.jacfwd"));
        assert!(val["bibtex"].as_str().unwrap().contains("Starkman2024galax"));

        // 1b. Partial preset payload resolves curated preset defaults before applying overrides
        let partial_solar = serde_json::json!({
            "preset_id": "solar_circle",
            "integrator": "yoshida4"
        });
        let partial_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(partial_solar.to_string()))
            .unwrap();
        let partial_resp = app.clone().oneshot(partial_req).await.unwrap();
        assert_eq!(partial_resp.status(), StatusCode::OK);
        let partial_bytes = partial_resp.into_body().collect().await.unwrap().to_bytes();
        let partial_val: serde_json::Value = serde_json::from_slice(&partial_bytes).unwrap();
        assert_eq!(partial_val["preset_id"], "solar_circle");
        assert!((partial_val["initial"]["x_kpc"].as_f64().unwrap() - 8.122).abs() < 1e-9);
        assert!((partial_val["initial"]["vy_kms"].as_f64().unwrap() - 232.24).abs() < 1e-9);
        assert!(partial_val["stream_particles"].as_array().unwrap().is_empty());

        let partial_sgr = serde_json::json!({
            "preset_id": "sgr_triaxial",
            "potential": { "halo_mvir_1e12": 1.3 }
        });
        let sgr_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(partial_sgr.to_string()))
            .unwrap();
        let sgr_resp = app.clone().oneshot(sgr_req).await.unwrap();
        assert_eq!(sgr_resp.status(), StatusCode::OK);
        let sgr_bytes = sgr_resp.into_body().collect().await.unwrap().to_bytes();
        let sgr_val: serde_json::Value = serde_json::from_slice(&sgr_bytes).unwrap();
        assert!((sgr_val["potential"]["halo_mvir_1e12"].as_f64().unwrap() - 1.3).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_qy"].as_f64().unwrap() - 0.92).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_qz"].as_f64().unwrap() - 0.85).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_rs_kpc"].as_f64().unwrap() - 18.0).abs() < 1e-9);

        // 2. Invalid out-of-bounds, odd particle count, and unsafe preset_id return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "t_total_gyr": 999.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({
                "stream": {
                    "enabled": true,
                    "method": "fardal15",
                    "progenitor_mass_msun": 20000.0,
                    "n_particles": 21,
                    "seed": 42
                }
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galax/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galax/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galax/status")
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
            .contains("galax"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
