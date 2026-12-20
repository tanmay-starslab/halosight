//! Axum HTTP handlers for the Dual-Engine pyigm IGM/CGM H I Absorber & Survey Statistics Studio:
//! - `GET /api/toolkits/pyigm/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `pyigm` / `astropy` availability.
//! - `POST /api/toolkits/pyigm/run`: Computes H I CDDF `f(N_HI, X)` (Inoue+14, Prochaska+14,
//!   Double Power-Law), cosmic incidence `l(z)` for pLLS/LLS/DLA, mean free path `lambda_mfp(z)`
//!   (Worseck+14 + CDDF-integrated), radial CGM covering fraction `f_c(R/R_vir)`, and canonical
//!   `run_pyigm.py` + BibTeX exports.

use crate::cosmo_igm_upstream::{probe_managed_packages, run_upstream_cosmo_igm_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pyigm_toolkit::{
    pyigm_preset_request, run_pyigm_toolkit, CddfPoint, CgmCoveringPoint, IncidenceZPoint,
    PyigmSummary, PyigmToolkitRequest, PyigmToolkitResult,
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

fn resolve_pyigm_request(raw: serde_json::Value) -> Result<PyigmToolkitRequest, String> {
    if !raw.is_object() {
        return Err("pyigm request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .map(pyigm_preset_request)
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize pyigm preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<PyigmToolkitRequest>(merged)
        .map_err(|e| format!("invalid pyigm request payload: {e}"))
}

/// `GET /api/toolkits/pyigm/status`
pub async fn pyigm_status_handler(State(state): State<AppState>) -> Response {
    let probe = probe_managed_packages(&state, "pyigm", &["pyigm", "astropy"]).await;
    let pyigm_version = probe.packages.get("pyigm").cloned().flatten();
    let astropy_version = probe.packages.get("astropy").cloned().flatten();
    let python_bridge_available = pyigm_version.is_some();
    let status_summary = if python_bridge_available {
        format!(
            "Upstream pyigm ({}) ready in managed env",
            pyigm_version.as_deref().unwrap_or("installed")
        )
    } else {
        "Analytical Preview active (pyigm not installed in managed env)".to_string()
    };
    (
        StatusCode::OK,
        Json(serde_json::json!({
            "toolkit_id": "pyigm",
            "native_available": true,
            "native_engine": "cgs-core::pyigm_toolkit (Rust Analytical Preview)",
            "python_bridge_available": python_bridge_available,
            "pyigm_version": pyigm_version,
            "astropy_version": astropy_version,
            "python_version": probe.python_version,
            "env_group": probe.env_group,
            "engine_mode": if python_bridge_available { "upstream_ready" } else { "analytical_preview" },
            "install_command": "pip install git+https://github.com/pyigm/pyigm.git linetools astropy",
            "status_summary": status_summary,
        })),
    )
        .into_response()
}

/// `POST /api/toolkits/pyigm/run`
pub async fn pyigm_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "pyigm");
    let choice = crate::toolkit_guard::choose_engine_for("pyigm", backend_pref, &raw);
    let prefer_upstream = choice != crate::toolkit_guard::EngineChoice::Preview;
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
    let uploaded_rows = raw.get("uploaded_rows").cloned();

    let req = match resolve_pyigm_request(raw) {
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
    let res = tokio::task::spawn_blocking(move || -> Result<PyigmToolkitResult, String> {
        run_pyigm_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("pyigm worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        if let Ok(mut upstream_req) = serde_json::to_value(&req) {
            if let (Some(obj), Some(rows)) = (upstream_req.as_object_mut(), uploaded_rows) {
                obj.insert("uploaded_rows".to_string(), rows);
            }
            let (status, val) =
                run_upstream_cosmo_igm_worker_value(&state, "pyigm", upstream_req).await;
            if status == StatusCode::OK
                && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
            {
                let ver = val
                    .get("version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("installed");
                if let Some(s) = val
                    .get("summary")
                    .and_then(|v| serde_json::from_value::<PyigmSummary>(v.clone()).ok())
                {
                    payload.summary = s;
                }
                if let Some(c) = val
                    .get("cddf_curve")
                    .and_then(|v| serde_json::from_value::<Vec<CddfPoint>>(v.clone()).ok())
                {
                    if !c.is_empty() {
                        payload.cddf_curve = c;
                    }
                }
                if let Some(inc) = val
                    .get("incidence_curve")
                    .and_then(|v| serde_json::from_value::<Vec<IncidenceZPoint>>(v.clone()).ok())
                {
                    if !inc.is_empty() {
                        payload.incidence_curve = inc;
                    }
                }
                if let Some(cgm) = val
                    .get("cgm_profile")
                    .and_then(|v| serde_json::from_value::<Vec<CgmCoveringPoint>>(v.clone()).ok())
                {
                    if !cgm.is_empty() {
                        payload.cgm_profile = cgm;
                    }
                }
                payload.engine_used = format!("upstream_pyigm ({ver})");
            } else if strict_upstream {
                let err_status = if status.is_success() {
                    StatusCode::SERVICE_UNAVAILABLE
                } else {
                    status
                };
                let err_msg = val
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("Upstream Python 'pyigm' is unavailable in HaloSight's managed 'cgm' environment.");
                return (
                    err_status,
                    Json(serde_json::json!({ "error": err_msg })),
                )
                    .into_response();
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
    async fn api_toolkits_pyigm_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pyigm-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/pyigm/run with Inoue+14 at z=3.0
        let body_json = serde_json::json!({
            "preset_id": "inoue14_igm_z3",
            "cddf_model": "inoue2014",
            "redshift": 3.0,
            "r_vir_kpc": 120.0,
            "log_nhi_threshold": 17.2,
            "galaxy_population": "all"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pyigm/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "inoue14_igm_z3");
        assert!(val["cddf_curve"].as_array().unwrap().len() >= 16);
        assert!(val["incidence_curve"].as_array().unwrap().len() >= 12);
        assert!(val["cgm_profile"].as_array().unwrap().len() >= 12);
        assert!(val["run_pyigm_py"].as_str().unwrap().contains("FNModel"));
        assert!(val["bibtex"].as_str().unwrap().contains("Prochaska2017pyigm"));

        // 1b. Preset-only JSON payload expands non-default preset redshift and model
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pyigm/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "worseck14_z45" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "worseck14_z45");
        assert!((po_val["summary"]["redshift"].as_f64().unwrap() - 4.5).abs() < 1e-6);

        // 2. Invalid out-of-bounds and unsafe preset_id must return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "redshift": 99.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "dpl_beta_1": 2.0, "dpl_beta_2": 1.5 }),
            serde_json::json!({ "log_nhi_min": 18.0, "log_nhi_max": 18.2 }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/pyigm/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/pyigm/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pyigm/status")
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
            .contains("pyigm"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
