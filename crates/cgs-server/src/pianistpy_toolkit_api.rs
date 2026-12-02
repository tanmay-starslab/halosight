//! Axum HTTP handlers for the Dual-Engine PIANISTpy Anisotropic Equilibrium Halo & N-Body IC Studio:
//! - `GET /api/toolkits/pianistpy/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python/JAX `pianistpy` availability.
//! - `POST /api/toolkits/pianistpy/run`: Solves spherical velocity-anisotropic phase-space-truncated
//!   equilibrium halos (NFW / Hernquist / Dehnen / Plummer; Isotropic / Osipkov-Merritt / Cuddeford),
//!   computes Eddington/anisotropic DF `f(Q)`, radial/tangential/LOS velocity dispersions,
//!   seeded 6D N-body particle ICs + virial ratio `2T/|W|` diagnostics, and canonical `run_pianistpy.py` + BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pianistpy_toolkit::{
    detect_local_pianistpy_bridge, run_pianistpy_toolkit, PianistpyToolkitRequest,
    PianistpyToolkitResult,
};

/// `GET /api/toolkits/pianistpy/status`
pub async fn pianistpy_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_pianistpy_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("pianistpy bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/pianistpy/run`
pub async fn pianistpy_run_handler(Json(req): Json<PianistpyToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<PianistpyToolkitResult, String> {
        run_pianistpy_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("pianistpy worker failed: {e}") })),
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
    async fn api_toolkits_pianistpy_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pianistpy-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/pianistpy/run with Cuddeford Dehnen halo
        let body_json = serde_json::json!({
            "preset_id": "cuspy_dehnen_cuddeford",
            "profile": "dehnen",
            "mass_msun": 5.0e10,
            "r_s_kpc": 4.0,
            "dehnen_gamma": 1.5,
            "anisotropy": "cuddeford",
            "r_a_kpc": 8.0,
            "beta_0": 0.25,
            "r_t_kpc": 60.0,
            "smooth_truncation": true,
            "n_radial": 48,
            "n_particles": 256,
            "seed": 77
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pianistpy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "cuspy_dehnen_cuddeford");
        assert_eq!(val["profile"], "dehnen");
        assert_eq!(val["anisotropy"], "cuddeford");
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 48);
        assert_eq!(val["los_profile"].as_array().unwrap().len(), 48);
        assert_eq!(val["particles"].as_array().unwrap().len(), 256);
        assert!(val["df_profile"].as_array().unwrap().len() >= 16);
        let virial = val["virial"]["virial_ratio_2t_over_w"].as_f64().unwrap();
        assert!(virial > 0.75 && virial < 1.30);
        assert!(val["run_pianistpy_py"].as_str().unwrap().contains("PIANISTpy"));
        assert!(val["bibtex"].as_str().unwrap().contains("ChiangPIANISTpy"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "mass_msun": -100.0 }),
            serde_json::json!({ "r_t_kpc": 1.0, "r_s_kpc": 16.0 }),
            serde_json::json!({ "beta_0": 0.99 }),
            serde_json::json!({ "n_particles": 5 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/pianistpy/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/pianistpy/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pianistpy/status")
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
            .contains("PIANISTpy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
