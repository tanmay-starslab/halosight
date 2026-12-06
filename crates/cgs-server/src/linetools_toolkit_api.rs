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
    linetools_presets, probe_linetools_bridge_candidates, run_linetools_toolkit,
    LinetoolsToolkitRequest, LinetoolsToolkitResult,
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
pub async fn linetools_status_handler(State(state): State<AppState>) -> Response {
    let (managed_py, group) = state
        .envs
        .toolkit_python("linetools", resolve_python_executable);
    let res = tokio::task::spawn_blocking(move || {
        let mut owned: Vec<(String, bool)> = Vec::new();
        if group.is_some() {
            owned.push((managed_py, true));
        }
        owned.push(("python3".to_string(), false));
        owned.push(("python".to_string(), false));
        let refs: Vec<(&str, bool)> = owned.iter().map(|(s, iso)| (s.as_str(), *iso)).collect();
        probe_linetools_bridge_candidates(&refs)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("linetools bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/linetools/run`
pub async fn linetools_run_handler(Json(raw): Json<serde_json::Value>) -> Response {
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
    let res = tokio::task::spawn_blocking(move || -> Result<LinetoolsToolkitResult, String> {
        run_linetools_toolkit(&req)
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
            Json(serde_json::json!({ "error": format!("linetools worker failed: {e}") })),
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
}
