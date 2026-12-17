//! Axum HTTP handlers for the Dual-Engine halox Differentiable Halo Mass Function,
//! Bias & Cosmological Sensitivity Studio (`fkeruzore/halox`):
//! - `GET /api/toolkits/halox/status`: Dual-Engine local bridge probe reporting native
//!   Rust forward-mode autodiff engine readiness and optional local Python `jax` / `halox` availability.
//! - `POST /api/toolkits/halox/run`: Computes Tinker+08/10 HMF `dn/dlnM`, Tinker+10 linear halo
//!   bias `b(M, z)`, Eisenstein-Hu `P(k)` & `sigma(M, z)`, Diemer-Joyce / Dutton-Maccio `c(M, z)`,
//!   and analytic forward-mode sensitivities `d(ln dn/dlnM)/d(sigma8, Omega_m)` mirroring JAX autodiff.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::halox_toolkit::{
    detect_local_halox_bridge_with_options, halox_presets, run_halox_toolkit, HaloxToolkitRequest,
    HaloxToolkitResult,
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct HaloxStatusQuery {
    pub refresh: Option<String>,
}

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

fn resolve_halox_request(raw: serde_json::Value) -> Result<HaloxToolkitRequest, String> {
    if !raw.is_object() {
        return Err("halox request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(|id| {
            halox_presets()
                .into_iter()
                .find(|p| p.id == id)
                .map(|p| p.params)
        })
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize halox preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<HaloxToolkitRequest>(merged)
        .map_err(|e| format!("invalid halox request payload: {e}"))
}

/// `GET /api/toolkits/halox/status` (supports `?refresh=1` to bypass the 60s probe cache).
pub async fn halox_status_handler(
    State(state): State<AppState>,
    Query(query): Query<HaloxStatusQuery>,
) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let managed_py = state
        .envs
        .managed_python_for_toolkit("halox")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let isolate_managed = managed_py.is_some();
    let res = tokio::task::spawn_blocking(move || {
        detect_local_halox_bridge_with_options(
            managed_py.as_deref(),
            isolate_managed,
            force_refresh,
        )
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("halox bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/halox/run`
pub async fn halox_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = crate::toolkit_guard::backend_mode(&state, "halox");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match resolve_halox_request(raw) {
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
    let res = tokio::task::spawn_blocking(move || -> Result<HaloxToolkitResult, String> {
        run_halox_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("halox worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let up_req = serde_json::json!({
            "engine": "halox",
            "workflow": "hmf",
            "redshift": req.redshift,
            "log10_m_min": req.log10_m_min,
            "log10_m_max": req.log10_m_max,
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "halox",
            "upstream_dynamics_worker.py",
            &["run"],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let ver = val
                .get("upstream_version")
                .or_else(|| val.get("version"))
                .and_then(|v| v.as_str())
                .unwrap_or("installed");
            payload.engine = format!("upstream_halox ({ver})");
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert(
                        "engine_used".to_string(),
                        serde_json::json!(format!("upstream_halox ({ver})")),
                    );
                    if let Some(hmf) = val.get("hmf") {
                        obj.insert("upstream_hmf".to_string(), hmf.clone());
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
                .or_else(|| val.get("fallback_reason"))
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for halox is set to 'upstream', but halox/jax is not installed in the managed 'jax' environment.");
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
    async fn api_toolkits_halox_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-halox-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/halox/run with cluster survey preset parameters
        let body_json = serde_json::json!({
            "preset_id": "cluster_survey_z05",
            "omega_m": 0.3153,
            "omega_b": 0.0493,
            "h": 0.6736,
            "sigma8": 0.8111,
            "n_s": 0.9649,
            "redshift": 0.5,
            "log10_m_min": 12.5,
            "log10_m_max": 15.5,
            "mdef": "500c",
            "hmf_model": "tinker10",
            "conc_model": "diemer19",
            "include_bao": true,
            "n_mass_bins": 48
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halox/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "cluster_survey_z05");
        assert_eq!(val["mass_points"].as_array().unwrap().len(), 48);
        assert!(val["power_spectrum"].as_array().unwrap().len() >= 32);
        assert!(val["summary"]["dln_hmf_dsigma8_at_1e14"]
            .as_f64()
            .unwrap()
            .is_finite());
        assert!(val["run_halox_py"].as_str().unwrap().contains("jax.jacfwd"));
        assert!(val["bibtex"].as_str().unwrap().contains("Tinker2008HMF"));

        // 1b. Preset-only JSON payload expands cluster_survey_z05 redshift & mass definition
        let preset_only_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/halox/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset_id": "cluster_survey_z05" }).to_string(),
            ))
            .unwrap();
        let preset_only_resp = app.clone().oneshot(preset_only_req).await.unwrap();
        assert_eq!(preset_only_resp.status(), StatusCode::OK);
        let po_bytes = preset_only_resp.into_body().collect().await.unwrap().to_bytes();
        let po_val: serde_json::Value = serde_json::from_slice(&po_bytes).unwrap();
        assert_eq!(po_val["preset_id"], "cluster_survey_z05");
        assert!((po_val["request"]["redshift"].as_f64().unwrap() - 0.5).abs() < 1e-6);
        assert_eq!(po_val["request"]["mdef"], "500c");

        // 1c. Exercise all remaining presets, models, mass definitions, and include_bao=false
        for (preset_id, mdef, hmf_model, conc_model, include_bao) in [
            ("planck18_z0", "200m", "tinker08", "diemer19", true),
            ("highz_jwst_z6", "200c", "tinker08", "dutton14", false),
            ("des_y3_low_s8", "vir", "tinker10", "dutton14", true),
        ] {
            let p_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halox/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({
                        "preset_id": preset_id,
                        "mdef": mdef,
                        "hmf_model": hmf_model,
                        "conc_model": conc_model,
                        "include_bao": include_bao,
                        "n_mass_bins": 24
                    })
                    .to_string(),
                ))
                .unwrap();
            let p_resp = app.clone().oneshot(p_req).await.unwrap();
            assert_eq!(p_resp.status(), StatusCode::OK, "preset {preset_id} failed");
            let p_bytes = p_resp.into_body().collect().await.unwrap().to_bytes();
            let p_val: serde_json::Value = serde_json::from_slice(&p_bytes).unwrap();
            assert_eq!(p_val["preset_id"], preset_id);
            assert_eq!(p_val["request"]["mdef"], mdef);
            assert_eq!(p_val["request"]["hmf_model"], hmf_model);
            assert_eq!(p_val["request"]["conc_model"], conc_model);
            assert_eq!(p_val["request"]["include_bao"], include_bao);
            assert_eq!(p_val["mass_points"].as_array().unwrap().len(), 24);
        }

        // 2. Invalid out-of-bounds, wrong-type JSON fields, non-object JSON, and unsafe preset_id return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "sigma8": 9.9 }),
            serde_json::json!({ "omega_m": 0.04, "omega_b": 0.05 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({ "log10_m_min": 14.0, "log10_m_max": 14.1 }),
            serde_json::json!({ "omega_m": "abc" }),
            serde_json::json!({ "n_mass_bins": -1 }),
            serde_json::json!({ "n_mass_bins": 129 }),
            serde_json::json!([1, 2, 3]),
            serde_json::json!("not_an_object"),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halox/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {invalid_body}"
            );
        }

        // 3. GET /api/toolkits/halox/status and ?refresh=1 return native + optional bridge status without raw host paths
        for uri in [
            "/api/toolkits/halox/status",
            "/api/toolkits/halox/status?refresh=1",
        ] {
            let status_req = Request::builder()
                .method("GET")
                .uri(uri)
                .body(Body::empty())
                .unwrap();
            let status_resp = app.clone().oneshot(status_req).await.unwrap();
            assert_eq!(status_resp.status(), StatusCode::OK);
            let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
            let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
            assert_eq!(status_val["native_available"], true);
            assert!(status_val.get("python_executable").is_none());
            assert!(status_val["install_command"]
                .as_str()
                .unwrap()
                .contains("halox"));
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_halox_status_probes_managed_jax_env_and_refresh() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-halox-managed-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_dir_name = "0123456789abcdef-fedcba9876543210";
        let venv_bin = envs_root
            .join("envs")
            .join("jax")
            .join(env_dir_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        std::fs::write(
            envs_root.join("envs").join("jax").join("current"),
            format!("{env_dir_name}\n"),
        )
        .unwrap();
        let mock_py = venv_bin.join("python");
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"py\":\"3.12.9\",\"jax\":\"0.12.1\",\"halox\":\"2.1.1\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&mock_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&mock_py, perms).unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/halox/status?refresh=1")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["halox_available"], true);
        assert_eq!(status_val["halox_version"], "2.1.1");
        assert_eq!(status_val["jax_available"], true);
        assert!(status_val.get("python_executable").is_none());

        // Update mock script and verify ?refresh=1 bypasses the 60s cache
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"py\":\"3.12.9\",\"jax\":\"0.12.2\",\"halox\":\"2.1.2\"}'\n",
        )
        .unwrap();
        let refresh_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/halox/status?refresh=1")
            .body(Body::empty())
            .unwrap();
        let refresh_resp = app.oneshot(refresh_req).await.unwrap();
        assert_eq!(refresh_resp.status(), StatusCode::OK);
        let refresh_bytes = refresh_resp.into_body().collect().await.unwrap().to_bytes();
        let refresh_val: serde_json::Value = serde_json::from_slice(&refresh_bytes).unwrap();
        assert_eq!(refresh_val["halox_version"], "2.1.2");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
