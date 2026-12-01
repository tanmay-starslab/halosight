//! Axum HTTP handlers for the Dual-Engine galpy / gala Galactic Potential & Action-Angle Studio:
//! - `GET /api/toolkits/galpy-gala/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `galpy` / `gala` / `astropy` availability.
//! - `POST /api/toolkits/galpy-gala/run`: Integrates 3D orbits (Leapfrog / RK4) in MWPotential2014
//!   (+ optional triaxial halo & rotating bar), computes Staeckel-fudge actions `(J_R, L_z, J_z)`,
//!   Fardal+15 mock tidal stream spray, and canonical `run_galpy_gala.py` + BibTeX exports.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galpy_toolkit::{
    detect_local_galpy_bridge, run_galpy_toolkit, GalpyToolkitRequest, GalpyToolkitResult,
};

/// `GET /api/toolkits/galpy-gala/status`
pub async fn galpy_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_galpy_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galpy/gala bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/galpy-gala/run`
pub async fn galpy_run_handler(Json(req): Json<GalpyToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<GalpyToolkitResult, String> {
        run_galpy_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("galpy/gala worker failed: {e}") })),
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
    async fn api_toolkits_galpy_gala_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galpy-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galpy-gala/run with default + bar + stream
        let body_json = serde_json::json!({
            "preset_id": "pal5_bar",
            "potential": {
                "include_bar": true,
                "bar_pattern_speed_kms_kpc": 40.0
            },
            "initial": {
                "x_kpc": 8.1,
                "y_kpc": 0.2,
                "z_kpc": 12.0,
                "vx_kms": -45.0,
                "vy_kms": -135.0,
                "vz_kms": -15.0
            },
            "integrator": "rk4",
            "t_total_gyr": 1.5,
            "n_steps": 600,
            "stream": {
                "enabled": true,
                "progenitor_mass_msun": 30000.0,
                "n_particles": 60,
                "seed": 42
            }
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galpy-gala/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "pal5_bar");
        assert!(val["orbit"].as_array().unwrap().len() >= 10);
        assert_eq!(val["stream_particles"].as_array().unwrap().len(), 60);
        assert!(val["run_galpy_gala_py"]
            .as_str()
            .unwrap()
            .contains("LongMuraliBarPotential"));
        assert!(val["bibtex"].as_str().unwrap().contains("Bovy2015galpy"));

        // 2. Invalid out-of-bounds, odd stream particle count, and unsafe preset_id should return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "t_total_gyr": 999.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({
                "stream": {
                    "enabled": true,
                    "progenitor_mass_msun": 20000.0,
                    "n_particles": 21,
                    "seed": 42
                }
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galpy-gala/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galpy-gala/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galpy-gala/status")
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
            .contains("galpy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
