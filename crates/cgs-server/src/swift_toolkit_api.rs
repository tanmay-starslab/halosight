//! Axum HTTP handlers for the SWIFT / swiftsimio Cosmological SPH Analysis Studio:
//! - `GET /api/toolkits/swift/status`: Dual-Engine local bridge probe reporting
//!   native Rust readiness and optional local `swiftsimio` / `velociraptor` / `unyt`
//!   availability (cached 60s, timeout <= 2.5s, never exposing host paths).
//! - `POST /api/toolkits/swift/run`: Runs the native Rust cosmological SPH model
//!   (halo baryon fraction f_b(<R500c), GSMF, cosmic SFRD(z), SPHENIX gas-phase
//!   diagram) and generates sanitized `run_swiftsimio.py`, `swift_params.yml`,
//!   and BibTeX exports.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::swift_toolkit::{
    detect_swift_bridge_status, run_swift_toolkit, SwiftToolkitRequest, SwiftToolkitResult,
};

/// `GET /api/toolkits/swift/status`
pub async fn swift_toolkit_status_handler() -> Response {
    match tokio::task::spawn_blocking(detect_swift_bridge_status).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SWIFT bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/swift/run`
pub async fn swift_toolkit_run_handler(Json(req): Json<SwiftToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<SwiftToolkitResult, String> {
        run_swift_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("SWIFT toolkit worker failed: {e}") })),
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
    async fn api_toolkits_swift_run_and_status_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-toolkit-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Valid FLAMINGO Jet AGN run
        let body_json = serde_json::json!({
            "preset": "flamingo_jet_fgas_m8",
            "redshift": 0.25,
            "log_m500c_msun": 14.5,
            "box_size_cmpc": 1000.0,
            "log_mgas_msun": 9.03,
            "agn_mode": "kinetic_jet",
            "agn_delta_t_log10": 8.30,
            "agn_feedback_scale": 1.85,
            "sn_feedback_scale": 1.0,
            "snapshot_id": "flamingo_jet_0077; rm -rf /",
            "catalog_id": "soap_0077\nevil: 1"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset"], "flamingo_jet_fgas_m8");
        assert_eq!(val["agn_mode"], "kinetic_jet");
        assert!(val["kpi"]["r500c_kpc"].as_f64().unwrap() > 500.0);
        assert!(val["baryon_fraction_curve"].as_array().unwrap().len() >= 40);
        assert!(val["gsmf"].as_array().unwrap().len() >= 40);
        assert!(val["sfrd_history"].as_array().unwrap().len() >= 40);
        let py = val["run_swiftsimio_py"].as_str().unwrap();
        assert!(py.contains("import swiftsimio as sw"));
        assert!(!py.contains("rm -rf"));
        let yml = val["swift_params_yml"].as_str().unwrap();
        assert!(yml.contains("SWIFTBlackHoles:"));
        assert!(!yml.contains("evil:"));
        assert!(val["bibtex"].as_str().unwrap().contains("Schaller2024SWIFT"));

        // 2. Out-of-bounds parameter returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "redshift": 25.0
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 3. GET /api/toolkits/swift/status returns safe, path-free bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/swift/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_text = String::from_utf8(status_bytes.to_vec()).unwrap();
        let status_val: serde_json::Value = serde_json::from_str(&status_text).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("swiftsimio"));
        assert!(!status_text.contains("python_executable"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
