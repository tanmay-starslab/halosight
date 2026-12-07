//! Axum HTTP handlers for the GalaPy Panchromatic UV-to-Radio SED Modeling &
//! Dust Attenuation Studio (Ronconi et al. 2024; Charlot & Fall 2000):
//! - `GET /api/toolkits/galapy/status`: Local Python `galapy` / `astropy` detection probe
//!   (honoring `CGS_PYTHON` before `PATH`) and native Rust analytical preview readiness.
//! - `POST /api/toolkits/galapy/run`: Synthesizes panchromatic UV-to-radio SEDs using the
//!   native Rust analytical preview engine, or executes real upstream `galapy-fit` via
//!   `scripts/upstream_galapy_worker.py` when backend mode is `Upstream` or JSON
//!   `prefer_upstream=true` / `engine_mode="upstream"` is requested.
//! - `POST /api/toolkits/galapy/upstream`: Directly invokes `scripts/upstream_galapy_worker.py`
//!   in the managed Python environment with honest provenance.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galapy_toolkit::{
    detect_local_galapy_bridge, galapy_presets, run_galapy_toolkit, GalapyToolkitRequest,
    GalapyToolkitResult,
};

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

fn resolve_galapy_request(raw: serde_json::Value) -> Result<GalapyToolkitRequest, String> {
    if !raw.is_object() {
        return Err("galapy request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(|id| {
            galapy_presets()
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| p.request)
        })
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize galapy preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<GalapyToolkitRequest>(merged)
        .map_err(|e| format!("invalid galapy request payload: {e}"))
}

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
pub async fn galapy_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = state.backends.mode_for("galapy");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match resolve_galapy_request(raw) {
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
    let res = tokio::task::spawn_blocking(move || -> Result<GalapyToolkitResult, String> {
        run_galapy_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("galapy worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let sfh_kind = serde_json::to_value(req.sfh_kind)
            .ok()
            .and_then(|v| v.as_str().map(str::to_string))
            .unwrap_or_else(|| "in_situ".to_string());
        let up_req = serde_json::json!({
            "preset_id": req.preset_id,
            "sfh_kind": sfh_kind,
            "age_gyr": req.age_gyr,
            "tau_star_gyr": req.tau_star_gyr,
            "psi_max_msun_yr": req.psi_max_msun_yr,
            "redshift": req.redshift,
            "tau_v_ism": req.tau_v_ism,
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "galapy",
            "upstream_galapy_worker.py",
            &[],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let ver = val
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("installed");
            if let Some(d_l) = val.get("luminosity_distance_mpc").and_then(|v| v.as_f64()) {
                payload.summary.luminosity_distance_mpc = d_l;
            }
            payload.engine_used = format!("upstream_galapy ({ver})");
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
                    if let Some(note) = val.get("provenance_note") {
                        obj.insert("provenance_note".to_string(), note.clone());
                    }
                    if let Some(path) = val.get("execution_path") {
                        obj.insert("upstream_execution_path".to_string(), path.clone());
                    }
                    if let Some(samples) = val.get("sed_samples") {
                        obj.insert("upstream_sed_samples".to_string(), samples.clone());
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
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for galapy is set to 'upstream', but galapy-fit is not installed in the managed environment.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
}

/// `POST /api/toolkits/galapy/upstream`
pub async fn galapy_upstream_handler(
    State(state): State<AppState>,
    Json(payload): Json<serde_json::Value>,
) -> Response {
    if !payload.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "toolkit": "galapy",
                "engine_mode": "analytical_preview",
                "error": "Upstream request body must be a JSON object"
            })),
        )
            .into_response();
    }
    let (status, val) = run_managed_python_worker_value(
        &state,
        "galapy",
        "upstream_galapy_worker.py",
        &[],
        payload,
    )
    .await;
    if status == StatusCode::OK
        && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
        && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
    {
        return (StatusCode::OK, Json(val)).into_response();
    }
    let err_status = if status == StatusCode::OK {
        StatusCode::BAD_REQUEST
    } else {
        status
    };
    (err_status, Json(val)).into_response()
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

        // 1b. Preset-only JSON payload expands local_starburst redshift & SFH parameters
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "local_starburst" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "local_starburst");
        assert!((po_val["summary"]["redshift"].as_f64().unwrap() - 0.01).abs() < 1e-6);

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
        assert!(
            !status_val["active_engine"]
                .as_str()
                .unwrap()
                .to_ascii_lowercase()
                .contains("dual-engine"),
            "status active_engine must not claim Dual-Engine"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("galapy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_galapy_upstream_endpoint_and_mode_honest_fallback() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galapy-upstream-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Non-object payload to /api/toolkits/galapy/upstream returns 400 with analytical_preview
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1,2,3]"))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        let bad_bytes = bad_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_val: serde_json::Value = serde_json::from_slice(&bad_bytes).unwrap();
        assert_eq!(bad_val["ok"], false);
        assert_eq!(bad_val["engine_mode"], "analytical_preview");

        // 2. Auto mode with prefer_upstream=true stays honest: either real upstream_galapy or native preview
        let pref_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galapy/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset_id": "local_starburst",
                    "prefer_upstream": true
                })
                .to_string(),
            ))
            .unwrap();
        let pref_resp = app.clone().oneshot(pref_req).await.unwrap();
        assert_eq!(pref_resp.status(), StatusCode::OK);
        let pref_bytes = pref_resp.into_body().collect().await.unwrap().to_bytes();
        let pref_val: serde_json::Value = serde_json::from_slice(&pref_bytes).unwrap();
        let eng = pref_val["engine_used"].as_str().unwrap_or("");
        assert!(
            eng.starts_with("upstream_galapy (") || eng.contains("analytical"),
            "unexpected engine_used: {eng}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
