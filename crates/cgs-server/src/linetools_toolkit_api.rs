//! Axum HTTP handlers for the Dual-Engine linetools UV/Optical CGM Absorption Toolkit:
//! - `GET /api/toolkits/linetools/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `linetools` / `astropy` availability.
//! - `POST /api/toolkits/linetools/run`: Runs Morton 2003 / Cashman+17 atomic transition
//!   lookup, rest-frame velocity slicing, Apparent Optical Depth Method (AODM) N_a(v) &
//!   saturation diagnostics, rest-frame equivalent width W_r & sigma_W, multi-ion CGM
//!   absorption system builder, and canonical `run_linetools.py` + BibTeX exports.

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::linetools_toolkit::{
    linetools_presets, run_linetools_toolkit, LinetoolsBridgeStatus, LinetoolsToolkitRequest,
    LinetoolsToolkitResult,
};

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{
    prefer_upstream_from_request, probe_managed_packages, run_managed_python_worker_value,
};
use crate::{resolve_python_executable, AppState};

fn merge_json_objects(base: &mut serde_json::Value, overlay: serde_json::Value) {
    match (base, overlay) {
        (serde_json::Value::Object(base_map), serde_json::Value::Object(overlay_map)) => {
            for (k, v) in overlay_map {
                if let Some(existing) = base_map.get_mut(&k) {
                    if existing.is_object() && v.is_object() {
                        merge_json_objects(existing, v);
                    } else {
                        *existing = v;
                    }
                } else {
                    base_map.insert(k, v);
                }
            }
        }
        (base_slot, other) => {
            *base_slot = other;
        }
    }
}

fn resolve_linetools_request(raw: serde_json::Value) -> Result<LinetoolsToolkitRequest, String> {
    if !raw.is_object() {
        return Err("linetools request body must be a JSON object".to_string());
    }
    let presets = linetools_presets();
    let has_custom_input = raw
        .get("spectrum")
        .is_some_and(|v| !v.is_null())
        || raw
            .get("synthetic_components")
            .is_some_and(|v| !v.is_null());

    let base_req = if let Some(preset_val) = raw.get("preset_id") {
        let Some(id) = preset_val.as_str() else {
            return Err("preset_id must be a string".to_string());
        };
        if let Some(found) = presets.iter().find(|p| p.id == id) {
            found.request.clone()
        } else if has_custom_input {
            LinetoolsToolkitRequest::default()
        } else {
            let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
            return Err(format!(
                "unknown linetools preset_id '{id}'; expected one of: {} (or supply spectrum / synthetic_components)",
                valid.join(", ")
            ));
        }
    } else {
        LinetoolsToolkitRequest::default()
    };
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize linetools preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<LinetoolsToolkitRequest>(merged)
        .map_err(|e| format!("invalid linetools request payload: {e}"))
}

/// `GET /api/toolkits/linetools/status`
/// Uses the exact managed env Python and isolation used by `Run` and `/api/toolkit-engines`.
pub async fn linetools_status_handler(State(state): State<AppState>) -> Response {
    let (_, managed_group) = state
        .envs
        .toolkit_python("linetools", resolve_python_executable);
    let probe = probe_managed_packages(&state, "linetools", &["linetools", "astropy"]).await;
    let sanitize_ver = |name: &str| -> Option<String> {
        probe
            .packages
            .get(name)
            .and_then(|v| v.as_deref())
            .map(str::trim)
            .filter(|v| !v.is_empty() && !v.contains('/') && !v.contains('\\'))
            .map(ToOwned::to_owned)
    };
    let linetools_version = sanitize_ver("linetools");
    let astropy_version = sanitize_ver("astropy");
    let probe_note = if linetools_version.is_some() {
        if managed_group.is_some() {
            "Managed cgm uv environment with upstream linetools detected.".to_string()
        } else {
            "Local Python linetools bridge detected.".to_string()
        }
    } else {
        "Analytical Preview active (Morton 2003 / Cashman+17 + AODM); install the managed cgm env for upstream linetools.".to_string()
    };
    let status = LinetoolsBridgeStatus {
        toolkit_id: "linetools".to_string(),
        native_available: true,
        native_engine: "HaloSight Analytical Preview (Morton 2003 / Cashman+17 + AODM)"
            .to_string(),
        python_bridge_available: linetools_version.is_some(),
        linetools_version,
        astropy_version,
        install_command: "uv sync (managed cgm env) or pip install linetools astropy".to_string(),
        probe_note,
    };
    (StatusCode::OK, Json(status)).into_response()
}

/// `POST /api/toolkits/linetools/run`
pub async fn linetools_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "linetools");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match resolve_linetools_request(raw) {
        Ok(req) => req,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let req_clone = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<LinetoolsToolkitResult, String> {
        run_linetools_toolkit(&req_clone)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(payload)) => payload,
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
                Json(serde_json::json!({ "error": format!("linetools worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        // Build a compact observed-frame spectrum around the target redshift for real linetools line_id
        let z_abs = payload.z_abs;
        let n_pts = 400usize;
        let w_min = 1200.0 * (1.0 + z_abs);
        let w_max = 1600.0 * (1.0 + z_abs);
        let wave_a: Vec<f64> = (0..n_pts)
            .map(|i| w_min + (w_max - w_min) * (i as f64) / ((n_pts - 1) as f64))
            .collect();
        let flux = vec![1.0_f64; n_pts];
        let err = vec![0.03_f64; n_pts];
        let up_req = serde_json::json!({
            "step": "line_id",
            "z_abs": z_abs,
            "wave_a": wave_a,
            "flux": flux,
            "err": err,
            "continuum": flux,
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "linetools",
            "upstream_spec_worker.py",
            &["--run-step"],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let ver = val
                .get("upstream_version")
                .or_else(|| val.get("engine_version"))
                .or_else(|| val.get("version"))
                .and_then(|v| v.as_str())
                .unwrap_or("installed");
            payload.engine = format!("upstream_linetools ({ver})");
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert(
                        "engine_used".to_string(),
                        serde_json::json!(format!("upstream_linetools ({ver})")),
                    );
                    if let Some(lines) = val.get("lines") {
                        obj.insert("upstream_line_id".to_string(), lines.clone());
                    }
                    if let Some(eg) = val.get("env_group") {
                        obj.insert("env_group".to_string(), eg.clone());
                    }
                }
                return (StatusCode::OK, Json(out_val)).into_response();
            }
        } else if backend_pref == BackendExecutionMode::Upstream {
            let err_msg = val
                .get("error")
                .or_else(|| val.get("provenance_note"))
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for linetools is set to 'upstream', but linetools is not installed in the managed 'cgm' environment.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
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
    async fn api_toolkits_linetools_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-linetools-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/linetools/run with warm-hot CGM corona preset
        let body_json = serde_json::json!({
            "preset_id": "high_ion_warm_hot",
            "z_abs": 0.619,
            "transitions": ["OVI 1031", "OVI 1037", "NeVIII 770", "CIV 1548"],
            "v_window_kms": 400.0,
            "v_int_min_kms": -160.0,
            "v_int_max_kms": 160.0,
            "resolving_power": 20000.0,
            "snr": 25.0,
            "seed": 619
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/linetools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "high_ion_warm_hot");
        assert_eq!(val["analyses"].as_array().unwrap().len(), 4);
        assert!(val["abs_system"]["n_ions"].as_u64().unwrap() >= 3);
        assert!(val["run_linetools_py"]
            .as_str()
            .unwrap()
            .contains("GenericAbsSystem"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Prochaska2017linetools"));

        // 1b. Preset-only JSON payload expands non-default preset z_abs & transitions
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/linetools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "high_ion_warm_hot" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "high_ion_warm_hot");
        assert!((po_val["z_abs"].as_f64().unwrap() - 0.619).abs() < 1e-6);

        // 2. Invalid requests should return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "z_abs": -1.0 }),
            serde_json::json!({ "z_abs": 99.0 }),
            serde_json::json!({ "v_int_min_kms": 100.0, "v_int_max_kms": -100.0 }),
            serde_json::json!({ "transitions": ["FAKE 9999"] }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "preset_id": "bogus" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/linetools/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 2b. Custom ObservedSpectrum1D + catalog_query / wavelength filters over HTTP
        let z_obs = 0.2_f64;
        let w0 = 1031.9261_f64;
        let n_pix = 61usize;
        let mut wave = Vec::with_capacity(n_pix);
        let mut flux = Vec::with_capacity(n_pix);
        let err = vec![0.03_f64; n_pix];
        for i in 0..n_pix {
            let v = -200.0 + (i as f64) * (400.0 / ((n_pix - 1) as f64));
            let beta = v / 299_792.458;
            let w = w0 * (1.0 + z_obs) * ((1.0 + beta) / (1.0 - beta)).sqrt();
            wave.push(w);
            flux.push((-0.8 * (-(v / 25.0).powi(2)).exp()).exp());
        }
        let custom_spec_body = serde_json::json!({
            "preset_id": "custom",
            "z_abs": z_obs,
            "transitions": ["OVI 1031"],
            "v_window_kms": 200.0,
            "v_int_min_kms": -100.0,
            "v_int_max_kms": 100.0,
            "catalog_query": "OVI",
            "catalog_lambda_min_a": 1000.0,
            "catalog_lambda_max_a": 1050.0,
            "spectrum": {
                "wavelength_obs_a": wave,
                "flux": flux,
                "error": err,
            }
        });
        let spec_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/linetools/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(custom_spec_body.to_string()))
            .unwrap();
        let spec_resp = app.clone().oneshot(spec_req).await.unwrap();
        assert_eq!(spec_resp.status(), StatusCode::OK);
        let spec_bytes = spec_resp.into_body().collect().await.unwrap().to_bytes();
        let spec_val: serde_json::Value = serde_json::from_slice(&spec_bytes).unwrap();
        assert_eq!(spec_val["used_custom_spectrum"], true);
        assert_eq!(spec_val["analyses"].as_array().unwrap().len(), 1);
        assert_eq!(spec_val["analyses"][0]["flag"], "detected");
        let cat = spec_val["catalog_matches"].as_array().unwrap();
        assert_eq!(cat.len(), 2);
        assert!(cat.iter().all(|c| c["ion_key"] == "OVI"));

        // 3. GET /api/toolkits/linetools/status returns native readiness without host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/linetools/status")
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
            .contains("linetools"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_linetools_status_aligns_with_managed_env_and_toolkit_engines() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
            return;
        }
        let tmp = crate::test_temp::unique_test_dir("cgs-linetools-managed-status");
        let envs_root = tmp.join("envs_root");
        let env_name = "1111111111111111-1111111111111111";
        let py_path = crate::envs::venv_python(&envs_root.join("envs/cgm").join(env_name));
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        std::fs::write(
            &py_path,
            r#"#!/bin/sh
[ "$1" = "-I" ] || exit 1
echo '{"python_version":"3.12.1","packages":{"linetools":"0.3.2","astropy":"6.1.0"}}'
"#,
        )
        .unwrap();
        std::fs::set_permissions(&py_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs/cgm/current"), env_name).unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root.clone()), vec![]));
        let app = build_router(state);

        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/linetools/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_json: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_json["python_bridge_available"], true);
        assert_eq!(status_json["linetools_version"], "0.3.2");
        assert_eq!(status_json["astropy_version"], "6.1.0");
        assert_eq!(status_json["engine"]["upstream_importable"], true);
        assert_eq!(status_json["engine"]["upstream_version"], "0.3.2");

        let eng_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkit-engines?slug=linetools")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eng_resp.status(), StatusCode::OK);
        let eng_bytes = eng_resp.into_body().collect().await.unwrap().to_bytes();
        let eng_json: serde_json::Value = serde_json::from_slice(&eng_bytes).unwrap();
        assert_eq!(eng_json["toolkits"][0], status_json["engine"]);

        // Now simulate a managed cgm env where linetools is NOT installed:
        // status must report false rather than falling back to host python3.
        std::fs::write(
            &py_path,
            r#"#!/bin/sh
[ "$1" = "-I" ] || exit 1
echo '{"python_version":"3.12.1","packages":{"linetools":null,"astropy":null}}'
"#,
        )
        .unwrap();
        let state2 = AppState::new(tmp.join("ui2"), tmp.join("cache2"))
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root), vec![]));
        let app2 = build_router(state2);
        let status2 = app2
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/linetools/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status2.status(), StatusCode::OK);
        let s2_bytes = status2.into_body().collect().await.unwrap().to_bytes();
        let s2_json: serde_json::Value = serde_json::from_slice(&s2_bytes).unwrap();
        assert_eq!(s2_json["python_bridge_available"], false);
        assert_eq!(s2_json["engine"]["upstream_importable"], false);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
