//! Axum HTTP handlers for the `galax` (GalacticDynamics/galax) Differentiable Galactic
//! Dynamics Studio:
//! - `GET /api/toolkits/galax/status`: Reports native Rust symplectic analytical preview
//!   readiness and probes HaloSight's managed `jax` uv environment (falling back to local
//!   `python3`/`python` via bounded-timeout `subprocess_probe`) for upstream `galax` + `jax`.
//! - `POST /api/toolkits/galax/run`: Integrates 3D orbits (Leapfrog / Yoshida4) in a
//!   composite Milky Way potential, computes mock tidal stellar streams and analytic parameter
//!   gradients, or executes real upstream `galax` via `scripts/upstream_dynamics_worker.py`
//!   when backend mode is `Upstream` or JSON `prefer_upstream=true` / `engine_mode="upstream"`.
//! - `POST /api/toolkits/galax/upstream`: Directly invokes `scripts/upstream_dynamics_worker.py`
//!   with `engine="galax"` in the managed `jax` environment with honest provenance.

use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galax_toolkit::{
    probe_local_galax_bridge_for_python, run_galax_toolkit, try_preset_request,
    GalaxToolkitRequest, GalaxToolkitResult,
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

fn resolve_galax_request(raw: serde_json::Value) -> Result<GalaxToolkitRequest, String> {
    if !raw.is_object() {
        return Err("galax request body must be a JSON object".to_string());
    }
    let base_req = raw
        .get("preset_id")
        .and_then(|v| v.as_str())
        .and_then(try_preset_request)
        .unwrap_or_default();
    let mut merged = serde_json::to_value(base_req)
        .map_err(|e| format!("failed to serialize galax preset base: {e}"))?;
    merge_json_objects(&mut merged, raw);
    serde_json::from_value::<GalaxToolkitRequest>(merged)
        .map_err(|e| format!("invalid galax request payload: {e}"))
}

/// `GET /api/toolkits/galax/status`
pub async fn galax_status_handler(State(state): State<AppState>) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("galax")
        .map(|(_, p)| p);
    let res = tokio::task::spawn_blocking(move || {
        probe_local_galax_bridge_for_python(managed_py.as_deref())
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galax bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

fn galax_upstream_worker_payload(req: &GalaxToolkitRequest, workflow: &str) -> serde_json::Value {
    let mut components = Vec::new();
    if req.potential.bulge_mass_1e10 > 0.0 {
        components.push(serde_json::json!({
            "kind": "hernquist",
            "name": "bulge",
            "mass_msun": req.potential.bulge_mass_1e10 * 1.0e10,
            "scale_a_kpc": req.potential.bulge_a_kpc,
        }));
    }
    if req.potential.disk_mass_1e10 > 0.0 {
        components.push(serde_json::json!({
            "kind": "miyamoto_nagai",
            "name": "disk",
            "mass_msun": req.potential.disk_mass_1e10 * 1.0e10,
            "scale_a_kpc": req.potential.disk_a_kpc,
            "scale_b_kpc": req.potential.disk_b_kpc,
        }));
    }
    if req.potential.halo_mvir_1e12 > 0.0 {
        components.push(serde_json::json!({
            "kind": "nfw",
            "name": "halo",
            "mass_msun": req.potential.halo_mvir_1e12 * 1.0e12,
            "scale_a_kpc": req.potential.halo_rs_kpc,
            "concentration": req.potential.halo_c_vir,
        }));
    }
    serde_json::json!({
        "engine": "galax",
        "workflow": workflow,
        "t_max_gyr": req.t_total_gyr.clamp(0.05, 5.0),
        "n_steps": req.n_steps.clamp(16, 256),
        "components": components,
        "initial_conditions": [{
            "label": req.preset_id,
            "x_kpc": req.initial.x_kpc,
            "y_kpc": req.initial.y_kpc,
            "z_kpc": req.initial.z_kpc,
            "vx_kms": req.initial.vx_kms,
            "vy_kms": req.initial.vy_kms,
            "vz_kms": req.initial.vz_kms,
        }],
    })
}

/// `POST /api/toolkits/galax/run`
pub async fn galax_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    let backend_pref = state.backends.mode_for("galax");
    let prefer_upstream = prefer_upstream_from_request(backend_pref, &raw);
    let req = match resolve_galax_request(raw) {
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
    let res = tokio::task::spawn_blocking(move || -> Result<GalaxToolkitResult, String> {
        run_galax_toolkit(&req_clone)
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
                Json(serde_json::json!({ "error": format!("galax worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let up_req = galax_upstream_worker_payload(&req, "orbit");
        let (status, val) = run_managed_python_worker_value(
            &state,
            "galax",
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
            let eng_used = format!("upstream_galax ({ver})");
            payload.engine = eng_used.clone();
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert("engine_used".to_string(), serde_json::json!(eng_used));
                    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
                    if let Some(orbits) = val.get("orbits") {
                        obj.insert("upstream_orbits".to_string(), orbits.clone());
                    }
                    if let Some(actions) = val.get("actions") {
                        obj.insert("upstream_actions".to_string(), actions.clone());
                    }
                    if let Some(prof) = val.get("potential_profile") {
                        obj.insert("upstream_potential_profile".to_string(), prof.clone());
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
                .unwrap_or("Backend execution mode for galax is set to 'upstream', but galax/jax is not installed in the managed 'jax' environment.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({ "error": err_msg })),
            )
                .into_response();
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
}

/// `POST /api/toolkits/galax/upstream`
pub async fn galax_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "toolkit": "galax",
                "engine_mode": "analytical_preview",
                "error": "Upstream request body must be a JSON object"
            })),
        )
            .into_response();
    }
    let workflow = raw
        .get("workflow")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| matches!(*s, "orbit" | "potential" | "actions"))
        .unwrap_or("orbit")
        .to_string();
    let req = match resolve_galax_request(raw) {
        Ok(req) => req,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "toolkit": "galax",
                    "engine_mode": "analytical_preview",
                    "error": msg
                })),
            )
                .into_response();
        }
    };
    let up_req = galax_upstream_worker_payload(&req, &workflow);
    let (status, mut val) = run_managed_python_worker_value(
        &state,
        "galax",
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
            .unwrap_or("installed")
            .to_string();
        if let Some(obj) = val.as_object_mut() {
            obj.insert("ok".to_string(), serde_json::json!(true));
            obj.insert("toolkit".to_string(), serde_json::json!("galax"));
            obj.insert(
                "engine_used".to_string(),
                serde_json::json!(format!("upstream_galax ({ver})")),
            );
        }
        return (StatusCode::OK, Json(val)).into_response();
    }
    let err_msg = val
        .get("error")
        .or_else(|| val.get("fallback_reason"))
        .and_then(|v| v.as_str())
        .unwrap_or("Upstream galax package is not installed in the managed 'jax' environment")
        .to_string();
    let err_status = if status == StatusCode::OK {
        StatusCode::BAD_REQUEST
    } else {
        status
    };
    (
        err_status,
        Json(serde_json::json!({
            "ok": false,
            "toolkit": "galax",
            "engine_mode": "analytical_preview",
            "error": err_msg
        })),
    )
        .into_response()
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
    async fn api_toolkits_galax_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galax-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galax/run with Yoshida4 + Chen+25 stream + gradients
        let body_json = serde_json::json!({
            "preset_id": "gd1_chen25",
            "potential": {
                "halo_mvir_1e12": 1.05,
                "halo_rs_kpc": 16.0,
                "halo_qy": 0.96,
                "halo_qz": 0.90
            },
            "initial": {
                "x_kpc": -14.4,
                "y_kpc": 0.0,
                "z_kpc": 6.2,
                "vx_kms": -42.0,
                "vy_kms": -195.0,
                "vz_kms": -55.0
            },
            "integrator": "yoshida4",
            "t_total_gyr": 1.5,
            "n_steps": 600,
            "stream": {
                "enabled": true,
                "method": "chen25",
                "progenitor_mass_msun": 20000.0,
                "n_particles": 60,
                "seed": 42
            },
            "compute_gradients": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "gd1_chen25");
        assert!(val["orbit"].as_array().unwrap().len() >= 10);
        assert!(val["gradients"].as_array().unwrap().len() >= 10);
        assert_eq!(val["stream_particles"].as_array().unwrap().len(), 60);
        assert!(val["run_galax_py"].as_str().unwrap().contains("jax.jacfwd"));
        assert!(val["bibtex"].as_str().unwrap().contains("Starkman2024galax"));

        // 1b. Partial preset payload resolves curated preset defaults before applying overrides
        let partial_solar = serde_json::json!({
            "preset_id": "solar_circle",
            "integrator": "yoshida4"
        });
        let partial_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(partial_solar.to_string()))
            .unwrap();
        let partial_resp = app.clone().oneshot(partial_req).await.unwrap();
        assert_eq!(partial_resp.status(), StatusCode::OK);
        let partial_bytes = partial_resp.into_body().collect().await.unwrap().to_bytes();
        let partial_val: serde_json::Value = serde_json::from_slice(&partial_bytes).unwrap();
        assert_eq!(partial_val["preset_id"], "solar_circle");
        assert!((partial_val["initial"]["x_kpc"].as_f64().unwrap() - 8.122).abs() < 1e-9);
        assert!((partial_val["initial"]["vy_kms"].as_f64().unwrap() - 232.24).abs() < 1e-9);
        assert!(partial_val["stream_particles"].as_array().unwrap().is_empty());

        let partial_sgr = serde_json::json!({
            "preset_id": "sgr_triaxial",
            "potential": { "halo_mvir_1e12": 1.3 }
        });
        let sgr_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(partial_sgr.to_string()))
            .unwrap();
        let sgr_resp = app.clone().oneshot(sgr_req).await.unwrap();
        assert_eq!(sgr_resp.status(), StatusCode::OK);
        let sgr_bytes = sgr_resp.into_body().collect().await.unwrap().to_bytes();
        let sgr_val: serde_json::Value = serde_json::from_slice(&sgr_bytes).unwrap();
        assert!((sgr_val["potential"]["halo_mvir_1e12"].as_f64().unwrap() - 1.3).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_qy"].as_f64().unwrap() - 0.92).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_qz"].as_f64().unwrap() - 0.85).abs() < 1e-9);
        assert!((sgr_val["potential"]["halo_rs_kpc"].as_f64().unwrap() - 18.0).abs() < 1e-9);

        // 2. Invalid out-of-bounds, odd particle count, and unsafe preset_id return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "t_total_gyr": 999.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({
                "stream": {
                    "enabled": true,
                    "method": "fardal15",
                    "progenitor_mass_msun": 20000.0,
                    "n_particles": 21,
                    "seed": 42
                }
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galax/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galax/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galax/status")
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
            .contains("galax"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_galax_status_probes_managed_jax_env() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galax-managed-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_dir_name = "0123456789abcdef-fedcba9876543210";
        let venv_bin = envs_root.join("envs").join("jax").join(env_dir_name).join("venv").join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        std::fs::write(envs_root.join("envs").join("jax").join("current"), format!("{env_dir_name}\n")).unwrap();
        let mock_py = venv_bin.join("python");
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.9\",\"galax\":\"0.1.0\",\"jax\":\"0.12.1\",\"diffrax\":\"0.7.2\",\"unxt\":\"2.2.0\"}'\n",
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
            .uri("/api/toolkits/galax/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["galax_installed"], true);
        assert_eq!(status_val["galax_version"], "0.1.0");
        assert_eq!(status_val["jax_installed"], true);
        assert!(status_val.get("python_executable").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_galax_upstream_endpoint_and_mode_honest_fallback() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galax-upstream-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Non-object payload to /api/toolkits/galax/upstream returns 400 with analytical_preview
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1,2,3]"))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        let bad_bytes = bad_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_val: serde_json::Value = serde_json::from_slice(&bad_bytes).unwrap();
        assert_eq!(bad_val["ok"], false);
        assert_eq!(bad_val["engine_mode"], "analytical_preview");

        // 2. Auto mode with prefer_upstream=true stays honest: either real upstream_galax or native preview
        let pref_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galax/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset_id": "solar_circle",
                    "prefer_upstream": true
                })
                .to_string(),
            ))
            .unwrap();
        let pref_resp = app.clone().oneshot(pref_req).await.unwrap();
        assert_eq!(pref_resp.status(), StatusCode::OK);
        let pref_bytes = pref_resp.into_body().collect().await.unwrap().to_bytes();
        let pref_val: serde_json::Value = serde_json::from_slice(&pref_bytes).unwrap();
        let eng = pref_val["engine"].as_str().unwrap_or("");
        assert!(
            eng.starts_with("upstream_galax (") || eng.contains("cgs-core"),
            "unexpected engine: {eng}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
