//! Axum HTTP handlers for the Dual-Engine Powderday / Firefly Dust Radiative Transfer
//! & Full-Spectrum Stellar Population Inversion Studio (`narayanan/powderday` + `moustakas/firefly`):
//! - `GET /api/toolkits/powderday/status`: Dual-Engine local bridge probe reporting native
//!   Rust 3D dust-RT + Firefly engine readiness and optional local Python `powderday`/`firefly`/`fsps` availability.
//! - `POST /api/toolkits/powderday/run`: Synthesizes hydro-snapshot (FIRE-2 / TNG / GIZMO-SIMBA)
//!   stellar + nebular FSPS SEDs, solves radial dust radiative equilibrium `T_dust(r)` with exact
//!   bolometric energy balance, renders 4-band mock images (UV / Optical / JWST / ALMA), and runs
//!   Firefly-style full-spectrum `chi^2` stellar population inversion.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::powderday_toolkit::{
    detect_local_powderday_bridge, run_powderday_toolkit, PowderdayToolkitRequest,
    PowderdayToolkitResult,
};

/// `GET /api/toolkits/powderday/status`
pub async fn powderday_status_handler() -> Response {
    let res = tokio::task::spawn_blocking(detect_local_powderday_bridge).await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("powderday bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/powderday/run`
pub async fn powderday_run_handler(Json(req): Json<PowderdayToolkitRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<PowderdayToolkitResult, String> {
        run_powderday_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("powderday worker failed: {e}") })),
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
    async fn api_toolkits_powderday_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-powderday-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/powderday/run with TNG50 dusty starburst preset
        let body_json = serde_json::json!({
            "preset_id": "tng50_starburst_z2",
            "snapshot_suite": "illustris_tng",
            "log10_mstar_msun": 10.8,
            "sfr_msun_yr": 145.0,
            "metallicity_z_solar": 0.70,
            "dust_to_metals_ratio": 0.45,
            "gas_fraction": 0.52,
            "r_eff_kpc": 2.1,
            "inclination_deg": 55.0,
            "redshift": 2.0,
            "dust_law": "calzetti",
            "include_nebular": true,
            "include_pah": true,
            "firefly_snr": 25.0,
            "n_sed_bins": 96,
            "image_size": 24,
            "seed": 108
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/powderday/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "tng50_starburst_z2");
        assert_eq!(val["snapshot_suite"], "illustris_tng");
        assert_eq!(val["sed"].as_array().unwrap().len(), 96);
        assert_eq!(val["mock_images"].as_array().unwrap().len(), 4);
        assert_eq!(val["firefly"]["ssp_weights"].as_array().unwrap().len(), 6);
        let eb = val["summary"]["energy_balance_ratio"].as_f64().unwrap();
        assert!((eb - 1.0).abs() < 1e-5);
        assert!(val["run_powderday_firefly_py"]
            .as_str()
            .unwrap()
            .contains("powderday"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Narayanan2021Powderday"));

        // 2. Invalid requests return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "sfr_msun_yr": -10.0 }),
            serde_json::json!({ "inclination_deg": 120.0 }),
            serde_json::json!({ "dust_to_metals_ratio": 1.5 }),
            serde_json::json!({ "n_sed_bins": 8 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/powderday/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/powderday/status returns native + optional bridge status without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/powderday/status")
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
            .contains("powderday"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
