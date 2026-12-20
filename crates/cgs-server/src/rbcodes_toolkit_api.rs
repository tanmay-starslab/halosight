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
    RbcodesToolkitRequest,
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
    let strict_upstream = choice == EngineChoice::RequireUpstream;
    match choice {
        EngineChoice::Preview => {
            let explicit_preview = backend_pref == crate::backends_api::BackendExecutionMode::Preview
                || raw
                    .get("engine_mode")
                    .and_then(serde_json::Value::as_str)
                    .is_some_and(|m| !m.trim().eq_ignore_ascii_case("auto"))
                || raw
                    .get("prefer_upstream")
                    .and_then(serde_json::Value::as_bool)
                    .is_some();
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

    let res = tokio::task::spawn_blocking(move || {
        let payload = run_rbcodes_toolkit_with_python(&req, Some(&python_exe), isolate_managed)
            .map_err(|msg| (StatusCode::BAD_REQUEST, serde_json::json!({ "error": msg })))?;
        if strict_upstream && payload.engine_used != "python_rbcodes_bridge" {
            let bridge =
                detect_local_rbcodes_bridge_with_python(Some(&python_exe), isolate_managed);
            if !bridge.rbcodes_installed {
                return Err((
                    StatusCode::SERVICE_UNAVAILABLE,
                    serde_json::json!({
                        "error": "Upstream rbcodes bridge is required (engine_mode=\"upstream\"), but rbcodes is not installed in the managed cgm environment.",
                        "env_group": "cgm",
                        "install_command": bridge.install_command,
                    }),
                ));
            }
            return Err((
                StatusCode::BAD_GATEWAY,
                serde_json::json!({
                    "error": format!(
                        "Upstream rbcodes bridge did not produce a matching measurement for {} ({:.4} A); check transition wavelength/window or use engine_mode=\"preview\".",
                        req.transition_name, req.rest_wavelength_a
                    ),
                }),
            ));
        }
        Ok(payload)
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err((status, body))) => (status, Json(body)).into_response(),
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

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_rbcodes_enforces_strict_upstream_and_engine_precedence() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-rbcodes-api-strict-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let hash = "1111111111111111-1111111111111111";
        let bin_dir = envs_root.join("envs").join("cgm").join(hash).join("venv").join("bin");
        let site_dir = tmp.join("site");
        let guis_dir = site_dir.join("rbcodes").join("GUIs");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::create_dir_all(&guis_dir).unwrap();
        std::fs::write(envs_root.join("envs").join("cgm").join("current"), hash).unwrap();

        // 1. Shim without rbcodes installed: strict upstream Legendre must fail with 503 (never 200 native)
        let py_shim = bin_dir.join("python");
        std::fs::write(&py_shim, "#!/bin/sh\necho 'No module named rbcodes' >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&py_shim, std::fs::Permissions::from_mode(0o755)).unwrap();

        let envs = crate::envs::EnvsManager::new(Some(envs_root.clone()), Vec::new());
        let state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_envs_manager(envs);
        let app = build_router(state);

        let missing_strict = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rbcodes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "cos_ovi_cgm",
                            "continuum_basis": "legendre",
                            "engine_mode": "upstream"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_strict.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 2. Switch active managed cgm env to a new hash with mock rbcodes installed
        //    (new path avoids the 60s BRIDGE_CACHE entry from step 1)
        let hash2 = "2222222222222222-2222222222222222";
        let bin_dir2 = envs_root.join("envs").join("cgm").join(hash2).join("venv").join("bin");
        std::fs::create_dir_all(&bin_dir2).unwrap();
        let py_shim2 = bin_dir2.join("python");
        std::fs::write(
            site_dir.join("numpy.py"),
            "def asarray(x, dtype=float):\n    return [dtype(v) for v in x]\n",
        )
        .unwrap();
        std::fs::write(
            site_dir.join("rbcodes").join("__init__.py"),
            "__version__ = '3.1.0-test'\n",
        )
        .unwrap();
        std::fs::write(guis_dir.join("__init__.py"), "").unwrap();
        std::fs::write(
            guis_dir.join("rb_spec.py"),
            r#"
class rb_spec:
    @classmethod
    def from_data(cls, wave, flux, error):
        return cls()
    def shift_spec(self, z):
        pass
    def slice_spec(self, lam, vmin, vmax, use_vel=True):
        self.trans_wave = 1031.9261
    def fit_continuum(self, mask=None, Legendre=1, use_weights=True):
        pass
    def compute_EW(self, lam, vmin=-150.0, vmax=150.0, SNR=True):
        self.W = 0.215
        self.W_e = 0.012
        self.logN = 14.42
        self.logN_e = 0.04
        self.vel_centroid = -7.5
        self.v90 = 132.0
        self.fval = 0.13254
        self.trans_wave = 1031.9261
"#,
        )
        .unwrap();
        std::fs::write(
            &py_shim2,
            format!("#!/bin/sh\nPYTHONPATH=\"{}\" exec python3 \"$@\"\n", site_dir.display()),
        )
        .unwrap();
        std::fs::set_permissions(&py_shim2, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs").join("cgm").join("current"), hash2).unwrap();

        // 2a. Explicit preview + prefer_upstream: true must NOT call the bridge
        let prev_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rbcodes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "cos_ovi_cgm",
                            "engine_mode": "preview",
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prev_resp.status(), StatusCode::OK);
        let prev_val: serde_json::Value =
            serde_json::from_slice(&prev_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(prev_val["engine_used"], "native_rust_rbcodes");

        // 2b. engine_mode: "python_rbcodes_bridge" and engine_mode: "auto" + prefer_python_bridge: true reach the bridge
        for body in [
            serde_json::json!({"preset_id": "cos_ovi_cgm", "engine_mode": "python_rbcodes_bridge"}),
            serde_json::json!({"preset_id": "cos_ovi_cgm", "engine_mode": "auto", "prefer_python_bridge": true}),
            serde_json::json!({"preset_id": "cos_ovi_cgm", "engine_mode": "upstream"}),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/rbcodes/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "body={body}");
            let val: serde_json::Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(val["engine_used"], "python_rbcodes_bridge", "body={body}");
        }

        // 2c. Strict upstream fails with 502 when the bridge transition does not match the request
        let mismatch_strict = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rbcodes/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset_id": "hires_mgii_outflow",
                            "engine_mode": "upstream"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mismatch_strict.status(), StatusCode::BAD_GATEWAY);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
