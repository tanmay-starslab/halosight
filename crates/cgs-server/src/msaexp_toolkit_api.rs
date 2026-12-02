//! Axum HTTP handlers for the Dual-Engine msaexp JWST NIRSpec MSA Spectroscopy Studio:
//! - `GET /api/toolkits/msaexp/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `msaexp` / `astropy` availability.
//! - `POST /api/toolkits/msaexp/run`: Synthesizes/extracts 1D+2D NIRSpec MSA spectra across
//!   PRISM/G140M/G235M/G395M gratings, runs joint B-spline continuum + emission-line template
//!   fitting across `z = 0..15`, and returns `z_spec`, `p(z)`, Balmer decrement `E(B-V)`,
//!   emission-line table, and canonical `run_msaexp.py` + BibTeX exports.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::msaexp_toolkit::{
    detect_local_msaexp_bridge, run_msaexp_toolkit, MsaexpToolkitRequest, MsaexpToolkitResult,
};

/// `GET /api/toolkits/msaexp/status`
pub async fn msaexp_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_msaexp_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("msaexp bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/msaexp/run`
pub async fn msaexp_run_handler(Json(req): Json<MsaexpToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<MsaexpToolkitResult, String> {
        run_msaexp_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("msaexp worker failed: {e}") })),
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
    async fn api_toolkits_msaexp_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-msaexp-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/msaexp/run with G235M Balmer preset (z=2.55 puts H-beta at 1.73 um and H-alpha at 2.33 um)
        let body_json = serde_json::json!({
            "preset_id": "ceers_z2_balmer",
            "grating": "g235m_f170lp",
            "true_redshift": 2.55,
            "z_min": 1.5,
            "z_max": 3.5,
            "snr_continuum": 24.0,
            "continuum_ujy": 1.1,
            "line_strength": 1.8,
            "dust_ebv": 0.35,
            "velocity_disp_kms": 90.0,
            "lsf_scale": 1.25,
            "n_spline": 5,
            "seed": 42
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/msaexp/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "ceers_z2_balmer");
        assert_eq!(val["grating_label"], "G235M/F170LP");
        let z_spec = val["z_spec"].as_f64().unwrap();
        assert!((z_spec - 2.55).abs() < 0.03, "unexpected z_spec={z_spec}");
        assert!(val["spectrum"].as_array().unwrap().len() >= 100);
        assert!(val["pz_curve"].as_array().unwrap().len() >= 50);
        assert_eq!(val["lines"].as_array().unwrap().len(), 9);
        assert_eq!(val["balmer"]["available"], true);
        assert!(val["run_msaexp_py"]
            .as_str()
            .unwrap()
            .contains("msaexp.spectrum.fit_redshift"));
        assert!(val["bibtex"].as_str().unwrap().contains("Brammer2022msaexp"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "true_redshift": 25.0 }),
            serde_json::json!({ "z_min": 8.0, "z_max": 3.0 }),
            serde_json::json!({ "preset_id": "bad\"\nimport os" }),
            serde_json::json!({ "n_spline": 99 }),
            serde_json::json!({
                "grating": "prism_clear",
                "custom_wave_um": (0..20).map(|i| 10.0 + i as f64 * 0.5).collect::<Vec<f64>>(),
                "custom_flux_ujy": vec![1.0; 20],
                "custom_err_ujy": vec![0.1; 20],
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/msaexp/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/msaexp/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/msaexp/status")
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
            .contains("msaexp"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
