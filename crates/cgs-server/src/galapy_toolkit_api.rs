//! Axum HTTP handlers for the Dual-Engine GalaPy Panchromatic UV-to-Radio SED
//! Modeling & Dust Attenuation Studio (Ronconi et al. 2024; Charlot & Fall 2000):
//! - `GET /api/toolkits/galapy/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `galapy` / `astropy` availability.
//! - `POST /api/toolkits/galapy/run`: Synthesizes panchromatic UV-to-radio SEDs with
//!   in-situ/delayed-exponential/log-normal SFHs, two-component birth-cloud + diffuse ISM
//!   dust attenuation, energy-balanced MBB + PAH dust re-emission, free-free + synchrotron
//!   radio continuum, and 25-band UV-to-radio photometry.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galapy_toolkit::{
    detect_local_galapy_bridge, run_galapy_toolkit, GalapyToolkitRequest, GalapyToolkitResult,
};

/// `GET /api/toolkits/galapy/status`
pub async fn galapy_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_galapy_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galapy bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/galapy/run`
pub async fn galapy_run_handler(Json(req): Json<GalapyToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<GalapyToolkitResult, String> {
        run_galapy_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("galapy worker failed: {e}") })),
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
    async fn api_toolkits_galapy_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galapy/run with custom parameters
        let body_json = serde_json::json!({
            "preset_id": "local_starburst",
            "sfh_kind": "in_situ",
            "age_gyr": 0.35,
            "tau_star_gyr": 0.25,
            "psi_max_msun_yr": 18.0,
            "redshift": 0.01,
            "tau_v_bc": 2.0,
            "tau_v_ism": 0.65,
            "t_dust_bc_k": 52.0,
            "t_dust_ism_k": 26.0,
            "f_pah": 0.11,
            "include_radio": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "local_starburst");
        assert!(val["sed"].as_array().unwrap().len() >= 200);
        assert_eq!(val["photometry"].as_array().unwrap().len(), 25);
        let eb_err = val["summary"]["energy_balance_rel_err"].as_f64().unwrap();
        assert!(eb_err < 1.0e-5, "energy balance rel err = {eb_err}");
        assert!(val["run_galapy_py"]
            .as_str()
            .unwrap()
            .contains("from galapy.Galaxy import GXY"));
        assert!(val["bibtex"].as_str().unwrap().contains("Ronconi2024galapy"));

        // 2. Invalid out-of-bounds and unsafe preset_id must return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": 99.0 }),
            serde_json::json!({ "tau_v_bc": -2.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "t_dust_ism_k": 500.0 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galapy/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galapy/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galapy/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["toolkit"], "galapy");
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("galapy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
