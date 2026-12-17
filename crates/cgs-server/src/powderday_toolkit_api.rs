//! Axum HTTP handlers for the Dual-Engine Powderday / Firefly Dust Radiative Transfer
//! & Full-Spectrum Stellar Population Inversion Studio (`narayanan/powderday` + `moustakas/firefly`):
//! - `GET /api/toolkits/powderday/status`: Dual-Engine local bridge probe reporting native
//!   Rust 3D dust-RT + Firefly engine readiness and optional local Python `powderday`/`firefly`/`fsps` availability.
//! - `POST /api/toolkits/powderday/run`: Synthesizes hydro-snapshot (FIRE-2 / TNG / GIZMO-SIMBA)
//!   stellar + nebular FSPS SEDs, solves radial dust radiative equilibrium `T_dust(r)` with exact
//!   bolometric energy balance, renders 4-band mock images (UV / Optical / JWST / ALMA), and runs
//!   Firefly-style full-spectrum `chi^2` stellar population inversion.

use crate::backends_api::{resolve_python_executable, BackendExecutionMode};
use crate::upstream_rt_api::{invoke_rt_worker, RunRtResponse};
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::powderday_toolkit::{
    detect_local_powderday_bridge_with_python, probe_fsps_in_python, run_powderday_toolkit,
    PowderdayBridgeStatus, PowderdayToolkitRequest, PowderdayToolkitResult,
};
use serde::Deserialize;
use std::time::Duration;

const POWDERDAY_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(20);

#[derive(Debug, Default, Deserialize)]
pub struct PowderdayStatusQuery {
    #[serde(default)]
    pub refresh: bool,
}

async fn probe_bridge_for_state(state: &AppState, refresh: bool) -> Result<PowderdayBridgeStatus, String> {
    let (python, _group) = state
        .envs
        .toolkit_python("powderday", resolve_python_executable);
    let fsps_managed = state
        .envs
        .managed_python_for_toolkit("fsps")
        .map(|(_, p)| p.to_string_lossy().into_owned());

    tokio::task::spawn_blocking(move || {
        let mut status = detect_local_powderday_bridge_with_python(Some(&python), refresh);
        if !status.fsps_available {
            if let Some(ref sed_py) = fsps_managed {
                if probe_fsps_in_python(sed_py) {
                    status.fsps_available = true;
                }
            }
        }
        status
    })
    .await
    .map_err(|e| format!("powderday bridge probe failed: {e}"))
}

/// `GET /api/toolkits/powderday/status`
pub async fn powderday_status_handler(
    State(state): State<AppState>,
    Query(query): Query<PowderdayStatusQuery>,
) -> Response {
    match probe_bridge_for_state(&state, query.refresh).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(msg) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/powderday/run`
pub async fn powderday_run_handler(
    State(state): State<AppState>,
    Json(req): Json<PowderdayToolkitRequest>,
) -> Response {
    let req_for_core = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<PowderdayToolkitResult, String> {
        run_powderday_toolkit(&req_for_core)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("powderday worker failed: {e}") })),
            )
                .into_response();
        }
    };

    // Refresh bridge metadata using AppState::envs / CGS_PYTHON rather than hardcoded PATH python3.
    if let Ok(bridge) = probe_bridge_for_state(&state, false).await {
        payload.bridge = bridge;
    }

    // Honor /api/backends/mode for "powderday".
    let mode = crate::toolkit_guard::backend_mode(&state, "powderday");

    if mode == BackendExecutionMode::Preview {
        payload.bridge.bridge_mode = "native_rust_preview".to_string();
        payload.bridge.status_message =
            "Analytical Preview active (forced by /api/backends/mode = preview).".to_string();
        return (StatusCode::OK, Json(payload)).into_response();
    }

    // Attempt bounded real upstream execution via upstream_rt_worker.py when powderday is installed.
    if payload.bridge.powderday_available {
        let (allowed, _reason) = state.notebook.execution_policy();
        if allowed {
            let dgr = (req.dust_to_metals_ratio * 0.0142 * req.metallicity_z_solar)
                .clamp(1e-5, 0.2);
            let worker_req = serde_json::json!({
                "engine": "powderday",
                "prefer_upstream": true,
                "params": {
                    "engine": "powderday",
                    "model_name": req.preset_id,
                    "redshift": req.redshift,
                    "inclination_deg": req.inclination_deg,
                    "dust_to_gas_ratio": dgr,
                }
            });
            if let Ok(bytes) = serde_json::to_vec(&worker_req) {
                let (python, group) = state
                    .envs
                    .toolkit_python("powderday", resolve_python_executable);
                if let Ok(out_bytes) =
                    invoke_rt_worker((&python, group), "run", Some(&bytes), POWDERDAY_UPSTREAM_TIMEOUT)
                        .await
                {
                    if let Ok(rt_resp) = serde_json::from_slice::<RunRtResponse>(&out_bytes) {
                        if rt_resp.engine_mode == "upstream" {
                            payload.bridge.bridge_mode = "upstream_powderday".to_string();
                            payload.bridge.status_message = rt_resp.provenance_note;
                            if let Some(ver) = rt_resp.upstream_version {
                                payload.bridge.powderday_version = Some(ver);
                            }
                            if !rt_resp.reproducible_script.is_empty() {
                                payload.run_powderday_firefly_py = rt_resp.reproducible_script;
                            }
                        }
                    }
                }
            }
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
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
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("hyperion"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_powderday_honors_refresh_and_backends_mode_and_upload_inspect() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-powderday-mode-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state.clone());

        // 1. GET /api/toolkits/powderday/status?refresh=true succeeds
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/powderday/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val.get("hyperion_available").is_some());

        // 2. Setting POST /api/backends/mode for powderday = preview forces native_rust_preview
        let mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "powderday", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        let mode_resp = app.clone().oneshot(mode_req).await.unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);
        let run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/powderday/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(serde_json::json!({}).to_string()))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_bytes = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_val: serde_json::Value = serde_json::from_slice(&run_bytes).unwrap();
        assert_eq!(run_val["bridge"]["bridge_mode"], "native_rust_preview");

        // 3. POST /api/toolkit-upload/inspect accepts toolkit=powderday
        let csv_payload = b"wavelength_um,flux_mjy\n0.5,1.2\n10.0,15.4\n";
        let upload_req = Request::builder()
            .method("POST")
            .uri("/api/toolkit-upload/inspect?toolkit=powderday&filename=obs_sed.csv")
            .header(header::CONTENT_TYPE, "application/octet-stream")
            .body(Body::from(csv_payload.as_slice()))
            .unwrap();
        let upload_resp = app.oneshot(upload_req).await.unwrap();
        assert_eq!(upload_resp.status(), StatusCode::OK);
        let upload_bytes = upload_resp.into_body().collect().await.unwrap().to_bytes();
        let upload_val: serde_json::Value = serde_json::from_slice(&upload_bytes).unwrap();
        assert_eq!(upload_val["toolkit"], "powderday");
        assert_eq!(upload_val["filename"], "obs_sed.csv");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
