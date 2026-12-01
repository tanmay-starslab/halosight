//! Axum HTTP handlers for the Dual-Engine COLOSSUS Cosmology, Concentration & Splashback Studio:
//! - `GET /api/toolkits/colossus/status`: Cached, bounded-timeout local Python `colossus` probe.
//! - `POST /api/toolkits/colossus/run`: Evaluates P(k), sigma(R), nu(M, z), Tinker+08 / Despali+16
//!   halo mass function, Diemer & Joyce (2019) concentration-mass relation, NFW/Einasto/DK14
//!   density profiles with splashback radius R_sp, and exports `run_colossus.py` + BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::colossus_toolkit::{
    detect_local_colossus_bridge, run_colossus_toolkit, ColossusExternalBridgeStatus,
    ColossusToolkitRequest, ColossusToolkitResponse,
};

/// `GET /api/toolkits/colossus/status`
pub async fn colossus_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_colossus_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(_) => (
            StatusCode::OK,
            Json(ColossusExternalBridgeStatus {
                native_engine: "cgs-core::colossus_toolkit (Rust)".to_string(),
                native_available: true,
                python_version: None,
                colossus_available: false,
                colossus_version: None,
                numpy_available: false,
                scipy_available: false,
                external_bridge_ready: false,
                engine_mode: "native_rust".to_string(),
                install_command: "pip install colossus numpy scipy".to_string(),
            }),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/colossus/run`
pub async fn colossus_run_handler(Json(req): Json<ColossusToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<ColossusToolkitResponse, String> {
        run_colossus_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("COLOSSUS toolkit worker failed: {e}") })),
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
    async fn api_toolkits_colossus_run_and_status_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-colossus-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "cosmology_name": "planck18",
            "omega_m": 0.3111,
            "omega_b": 0.04897,
            "h": 0.6766,
            "sigma8": 0.8102,
            "n_s": 0.9665,
            "redshift": 0.2,
            "log10_halo_mass": 14.2,
            "gamma_accretion": 2.4,
            "mdef": "200m",
            "hmf_model": "tinker08",
            "conc_model": "diemer19",
            "include_bao": true,
            "grid_points": 48
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/colossus/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["cosmology_name"], "planck18");
        assert_eq!(val["power_spectrum"].as_array().unwrap().len(), 48);
        assert_eq!(val["hmf_curve"].as_array().unwrap().len(), 48);
        assert_eq!(val["concentration_curve"].as_array().unwrap().len(), 48);
        assert_eq!(val["profile_curve"].as_array().unwrap().len(), 48);
        assert!(val["r_sp_over_r200m"].as_f64().unwrap() > 0.5);
        assert!(val["run_colossus_py"]
            .as_str()
            .unwrap()
            .contains("colossus.cosmology"));
        assert!(val["bibtex"].as_str().unwrap().contains("Diemer2018Colossus"));

        // GET /api/toolkits/colossus/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/colossus/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(
            status_val.get("python_executable").is_none(),
            "status endpoint must never expose host python_executable path"
        );
        if let Some(py_ver) = status_val.get("python_version").and_then(|v| v.as_str()) {
            assert!(!py_ver.contains('/') && !py_ver.contains('\\'));
        }
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("colossus"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
