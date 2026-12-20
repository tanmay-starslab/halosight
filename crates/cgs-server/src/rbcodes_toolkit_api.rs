//! Axum HTTP handlers for the Dual-Engine rbcodes CGM Absorption-Line Spectroscopy Toolkit:
//! - `GET /api/toolkits/rbcodes/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `rbcodes` / `linetools` / `astropy` availability.
//! - `POST /api/toolkits/rbcodes/run`: Runs interactive Legendre/Chebyshev sigma-clipped
//!   continuum fitting, rest-frame equivalent width `W_r`, AODM column density `log10 N`,
//!   centroid velocity & `v_90` kinematics, COS/HIRES/UVES/MUSE/JWST instrument presets,
//!   and canonical `run_rbcodes.py` + BibTeX export.

use crate::{toolkit_guard::EngineChoice, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rbcodes_toolkit::{
    detect_local_rbcodes_bridge_with_python, run_rbcodes_toolkit_with_python, ContinuumBasis,
    RbcodesToolkitRequest, RbcodesToolkitResult,
};

/// `GET /api/toolkits/rbcodes/status`
pub async fn rbcodes_status_handler(State(state): State<AppState>) -> Response {
    let (python_exe, managed_group) = state
        .envs
        .toolkit_python("rbcodes", crate::resolve_python_executable);
    let isolate_managed = managed_group.is_some();
    let res = tokio::task::spawn_blocking(move || {
        detect_local_rbcodes_bridge_with_python(Some(&python_exe), isolate_managed)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("rbcodes bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/rbcodes/run`
pub async fn rbcodes_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "rbcodes request body must be a JSON object" })),
        )
            .into_response();
    }
    let mut req: RbcodesToolkitRequest = match serde_json::from_value(raw.clone()) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::UNPROCESSABLE_ENTITY,
                Json(serde_json::json!({ "error": format!("Invalid rbcodes request: {msg}") })),
            )
                .into_response();
        }
    };

    let backend_pref = crate::toolkit_guard::backend_mode(&state, "rbcodes");
    let choice = crate::toolkit_guard::choose_engine_for("rbcodes", backend_pref, &raw);
    match choice {
        EngineChoice::Preview => {
            let explicit_preview = backend_pref == crate::backends_api::BackendExecutionMode::Preview
                || raw.get("engine_mode").is_some()
                || raw.get("prefer_upstream").is_some();
            if explicit_preview {
                req.prefer_python_bridge = false;
            }
        }
        EngineChoice::TryUpstream => {
            req.prefer_python_bridge = true;
        }
        EngineChoice::RequireUpstream => {
            if req.continuum_basis != ContinuumBasis::Legendre {
                return (
                    StatusCode::UNPROCESSABLE_ENTITY,
                    Json(serde_json::json!({
                        "error": "Upstream rbcodes rb_spec only supports Legendre continuum fitting; use continuum_basis=\"legendre\" or engine_mode=\"preview\"."
                    })),
                )
                    .into_response();
            }
            req.prefer_python_bridge = true;
        }
    }

    let (python_exe, managed_group) = state
        .envs
        .toolkit_python("rbcodes", crate::resolve_python_executable);
    let isolate_managed = managed_group.is_some();

    let res = tokio::task::spawn_blocking(move || -> Result<RbcodesToolkitResult, String> {
        run_rbcodes_toolkit_with_python(&req, Some(&python_exe), isolate_managed)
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
            Json(serde_json::json!({ "error": format!("rbcodes worker failed: {e}") })),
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
    async fn api_toolkits_rbcodes_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rbcodes-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/rbcodes/run with HIRES Mg II preset
        let body_json = serde_json::json!({
            "preset_id": "hires_mgii_outflow",
            "instrument": "hires",
            "transition_name": "Mg II 2796.35",
            "rest_wavelength_a": 2796.3543,
            "f_osc": 0.6155,
            "z_abs": 0.6542,
            "continuum_basis": "chebyshev",
            "poly_order": 3,
            "v_min_kms": -140.0,
            "v_max_kms": 95.0,
            "snr": 30.0
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rbcodes/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "hires_mgii_outflow");
        assert_eq!(val["instrument"]["id"], "hires");
        assert!(val["measurements"]["ew_rest_ma"].as_f64().unwrap() > 10.0);
        assert!(val["measurements"]["log_n_aodm"].as_f64().unwrap() > 11.0);
        assert!(val["measurements"]["v_90_kms"].as_f64().unwrap() > 10.0);
        assert!(val["run_rbcodes_py"]
            .as_str()
            .unwrap()
            .contains("rb_spec"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Bordoloi2022rbcodes"));

        // 2. Invalid velocity bounds, poly_order, and unsafe preset_id -> 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "v_min_kms": 150.0, "v_max_kms": -150.0 }),
            serde_json::json!({ "poly_order": 25 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "snr": 0.1 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/rbcodes/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/rbcodes/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rbcodes/status")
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
            .contains("rbcodes"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_rbcodes_rejects_unknown_preset_and_validates_custom_spectrum() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rbcodes-api-custom-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Unknown preset_id must return 400 BAD_REQUEST instead of silently falling back to cos_ovi_cgm
        let unknown_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rbcodes/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "cos_civ_1548" }).to_string(),
            ))
            .unwrap();
        let unknown_resp = app.clone().oneshot(unknown_req).await.unwrap();
        assert_eq!(unknown_resp.status(), StatusCode::BAD_REQUEST);

        // Valid custom_spectrum succeeds
        let lam_center = 1031.9261 * (1.0 + 0.226);
        let n = 80usize;
        let wave: Vec<f64> = (0..n)
            .map(|i| {
                let v = -350.0 + (i as f64) * (700.0 / (n - 1) as f64);
                lam_center * (1.0 + v / 299_792.458)
            })
            .collect();
        let flux: Vec<f64> = (0..n)
            .map(|i| {
                let v = -350.0 + (i as f64) * (700.0 / (n - 1) as f64);
                1.0 - 0.6 * (-0.5 * (v / 25.0).powi(2)).exp()
            })
            .collect();
        let error = vec![0.04; n];

        let valid_custom = serde_json::json!({
            "preset_id": "custom",
            "rest_wavelength_a": 1031.9261,
            "f_osc": 0.13254,
            "z_abs": 0.226,
            "v_min_kms": -120.0,
            "v_max_kms": 120.0,
            "poly_order": 2,
            "custom_spectrum": {
                "wavelength_obs_a": wave,
                "flux": flux,
                "error": error
            }
        });
        let ok_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rbcodes/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(valid_custom.to_string()))
            .unwrap();
        let ok_resp = app.clone().oneshot(ok_req).await.unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);

        // Invalid custom_spectrum (mismatched lengths, non-positive error, window outside coverage) -> 400
        for bad_custom in [
            serde_json::json!({
                "preset_id": "custom",
                "custom_spectrum": {
                    "wavelength_obs_a": [1260.0, 1261.0],
                    "flux": [1.0, 1.0],
                    "error": [0.05, 0.05]
                }
            }),
            serde_json::json!({
                "preset_id": "custom",
                "rest_wavelength_a": 1031.9261,
                "z_abs": 0.226,
                "v_min_kms": -120.0,
                "v_max_kms": 120.0,
                "custom_spectrum": {
                    "wavelength_obs_a": (0..32).map(|i| 1260.0 + i as f64 * 0.2).collect::<Vec<_>>(),
                    "flux": vec![1.0; 32],
                    "error": vec![0.0; 32]
                }
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/rbcodes/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_custom.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_rbcodes_honors_backend_execution_mode() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rbcodes-api-mode-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = build_router(state.clone());

        // Set Preview mode for rbcodes via POST /api/backends/mode
        let mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"toolkit":"rbcodes","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);
        assert_eq!(
            crate::toolkit_guard::backend_mode(&state, "rbcodes"),
            crate::backends_api::BackendExecutionMode::Preview
        );

        // Even with prefer_python_bridge: true, Preview mode forces native_rust_rbcodes
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rbcodes/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset_id": "cos_ovi_cgm",
                    "prefer_python_bridge": true
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_used"], "native_rust_rbcodes");

        // Preview mode with prefer_upstream: true still runs native_rust_rbcodes
        let prefer_in_preview = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rbcodes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "cos_ovi_cgm",
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prefer_in_preview.status(), StatusCode::OK);
        let bytes2 = prefer_in_preview.into_body().collect().await.unwrap().to_bytes();
        let val2: serde_json::Value = serde_json::from_slice(&bytes2).unwrap();
        assert_eq!(val2["engine_used"], "native_rust_rbcodes");

        // Switch back to Auto mode: strict upstream mode rejects non-Legendre continuum basis cleanly with 422
        let auto_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"toolkit":"rbcodes","mode":"auto"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auto_resp.status(), StatusCode::OK);

        let strict_cheb = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rbcodes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "cos_ovi_cgm",
                            "continuum_basis": "chebyshev",
                            "engine_mode": "upstream"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(strict_cheb.status(), StatusCode::UNPROCESSABLE_ENTITY);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
