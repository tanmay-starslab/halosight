//! Axum HTTP handlers for the GIZMO / FIRE-2 Feedback & Outflow Analysis Studio:
//! - `GET /api/toolkits/gizmo-fire/status`: Cached (60s TTL), bounded-timeout (<=3s) read-only
//!   bridge status reporting native Rust availability and optional local `gizmo_analysis` /
//!   `fire_studio` package versions (no raw host filesystem paths exposed).
//! - `POST /api/toolkits/gizmo-fire/run`: Executes the native Rust GIZMO / FIRE-2 bursty SFH,
//!   feedback loading (eta_M, eta_E, eta_Z), multiphase CGM radial profile, Kennicutt-Schmidt /
//!   GMC depletion-time solver, and sanitized Python/BibTeX exporters.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::gizmo_fire_toolkit::{
    detect_gizmo_fire_bridge, run_gizmo_fire_toolkit, GizmoFireRequest, GizmoFireResult,
};

/// `GET /api/toolkits/gizmo-fire/status`
pub async fn gizmo_fire_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_gizmo_fire_bridge).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("GIZMO/FIRE-2 status probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/gizmo-fire/run`
pub async fn gizmo_fire_run_handler(Json(req): Json<GizmoFireRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<GizmoFireResult, String> {
        run_gizmo_fire_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("GIZMO/FIRE-2 toolkit worker failed: {e}") })),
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

    fn test_app() -> axum::Router {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-gizmo-fire-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        build_router(state)
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_status_returns_sanitized_probe() {
        let app = test_app();
        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/gizmo-fire/status")
            .body(Body::empty())
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw = String::from_utf8_lossy(&bytes);
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "gizmo-fire");
        assert_eq!(val["native_available"], true);
        assert!(val.get("python_executable").is_none());
        assert!(!raw.contains("/usr/bin/"));
        assert!(!raw.contains("/home/"));
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_run_returns_physics_and_scripts() {
        let app = test_app();
        let body_json = serde_json::json!({
            "preset": "m12f_bursty_z2",
            "halo_id": "m12f_test_run",
            "cr_feedback": true,
            "n_sfh_bins": 48,
            "n_radial_bins": 20,
            "seed": 123
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "gizmo-fire");
        assert_eq!(val["config"]["preset"], "m12f_bursty_z2");
        assert_eq!(val["sfh_timeline"].as_array().unwrap().len(), 48);
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 20);
        assert!(val["summary"]["eta_m_025rvir"].as_f64().unwrap() > 1.0);
        assert!(val["summary"]["eta_e_025rvir"].as_f64().unwrap() <= 1.0);
        assert!(val["summary"]["eta_z_025rvir"].as_f64().unwrap() <= 1.0);
        assert!(val["run_gizmo_analysis_py"]
            .as_str()
            .unwrap()
            .contains("gizmo.io.Read.read_snapshots"));
        assert!(val["run_fire_studio_py"]
            .as_str()
            .unwrap()
            .contains("GasStudio("));
        assert!(val["bibtex"].as_str().unwrap().contains("Hopkins2015GIZMO"));

        // Unknown preset returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "invalid_fire_halo" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }
}
