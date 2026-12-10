//! Axum HTTP handlers for the Dual-Engine galpy / gala Galactic Potential & Action-Angle Studio:
//! - `GET /api/toolkits/galpy-gala/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `galpy` / `gala` / `astropy` availability.
//! - `POST /api/toolkits/galpy-gala/run`: Integrates 3D orbits (Leapfrog / RK4) in MWPotential2014
//!   (+ optional triaxial halo & rotating bar), computes Staeckel-fudge actions `(J_R, L_z, J_z)`,
//!   Fardal+15 mock tidal stream spray, and canonical `run_galpy_gala.py` + BibTeX exports.

use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{backends_api::BackendExecutionMode, resolve_python_executable, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galpy_toolkit::{
    probe_galpy_bridge_candidates, run_galpy_toolkit, GalpyToolkitRequest, GalpyToolkitResult,
};

fn galpy_probe_candidates(state: &AppState) -> Vec<(String, bool)> {
    let (resolved_py, group) = state
        .envs
        .toolkit_python("galpy-gala", resolve_python_executable);
    let mut owned: Vec<(String, bool)> = Vec::new();
    if group.is_some() {
        // Managed `dyn` env is active: probe only that isolated venv so the status badge
        // accurately reflects what `Wave3dRealToolsBar` / `dyn` will execute.
        owned.push((resolved_py, true));
    } else {
        if !resolved_py.is_empty() {
            owned.push((resolved_py, false));
        }
        for fallback in ["python3", "python"] {
            if !owned.iter().any(|(p, _)| p == fallback) {
                owned.push((fallback.to_string(), false));
            }
        }
    }
    owned
}

/// `GET /api/toolkits/galpy-gala/status`
pub async fn galpy_status_handler(State(state): State<AppState>) -> Response {
    let candidates = galpy_probe_candidates(&state);
    let res = tokio::task::spawn_blocking(move || {
        let refs: Vec<(&str, bool)> = candidates
            .iter()
            .map(|(p, iso)| (p.as_str(), *iso))
            .collect();
        probe_galpy_bridge_candidates(&refs)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("galpy/gala bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/galpy-gala/run`
pub async fn galpy_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "galpy-gala request body must be a JSON object" })),
        )
            .into_response();
    }
    let mode = match state.backends.mode_for("galpy-gala") {
        BackendExecutionMode::Auto => match state.backends.mode_for("galpy") {
            BackendExecutionMode::Auto => state.backends.mode_for("gala"),
            other => other,
        },
        other => other,
    };
    let prefer_upstream = prefer_upstream_from_request(mode, &raw);
    let requested_engine = raw
        .get("upstream_engine")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| matches!(*s, "galpy" | "gala"))
        .unwrap_or("galpy")
        .to_string();

    let req = match serde_json::from_value::<GalpyToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("invalid galpy-gala request payload: {e}") })),
            )
                .into_response();
        }
    };

    if mode == BackendExecutionMode::Upstream {
        let candidates = galpy_probe_candidates(&state);
        let probe = tokio::task::spawn_blocking(move || {
            let refs: Vec<(&str, bool)> = candidates
                .iter()
                .map(|(p, iso)| (p.as_str(), *iso))
                .collect();
            probe_galpy_bridge_candidates(&refs)
        })
        .await;
        match probe {
            Ok(status) if !status.external_bridge_ready => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for galpy-gala is set to 'upstream', but neither galpy nor gala is installed in the managed 'dyn' environment. Install the 'dyn' environment or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("galpy/gala bridge probe failed: {e}") })),
                )
                    .into_response();
            }
            Ok(_) => {}
        }
    }

    let req_clone = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<GalpyToolkitResult, String> {
        run_galpy_toolkit(&req_clone)
    })
    .await;

    let payload = match res {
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
                Json(serde_json::json!({ "error": format!("galpy/gala worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let up_req = serde_json::json!({
            "engine": requested_engine,
            "workflow": "orbit",
            "t_max_gyr": req.t_total_gyr.clamp(0.05, 5.0),
            "n_steps": req.n_steps.clamp(16, 256),
            "initial_conditions": [{
                "label": req.preset_id,
                "x_kpc": req.initial.x_kpc,
                "y_kpc": req.initial.y_kpc,
                "z_kpc": req.initial.z_kpc,
                "vx_kms": req.initial.vx_kms,
                "vy_kms": req.initial.vy_kms,
                "vz_kms": req.initial.vz_kms,
            }],
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "galpy-gala",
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
            let eng_used = format!("upstream_{requested_engine} ({ver})");
            if let Ok(mut out_val) = serde_json::to_value(&payload) {
                if let Some(obj) = out_val.as_object_mut() {
                    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
                    obj.insert("engine_used".to_string(), serde_json::json!(eng_used));
                    if let Some(orbits) = val.get("orbits") {
                        obj.insert("upstream_orbits".to_string(), orbits.clone());
                    }
                    if let Some(actions) = val.get("actions") {
                        obj.insert("upstream_actions".to_string(), actions.clone());
                    }
                    if let Some(eg) = val.get("env_group") {
                        obj.insert("env_group".to_string(), eg.clone());
                    }
                }
                return (StatusCode::OK, Json(out_val)).into_response();
            }
        } else if mode == BackendExecutionMode::Upstream {
            let err_msg = val
                .get("error")
                .or_else(|| val.get("fallback_reason"))
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for galpy-gala is set to 'upstream', but upstream galpy/gala execution failed.");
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
    async fn api_toolkits_galpy_gala_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galpy-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. POST /api/toolkits/galpy-gala/run with default + bar + stream
        let body_json = serde_json::json!({
            "preset_id": "pal5_bar",
            "potential": {
                "include_bar": true,
                "bar_pattern_speed_kms_kpc": 40.0
            },
            "initial": {
                "x_kpc": 8.1,
                "y_kpc": 0.2,
                "z_kpc": 12.0,
                "vx_kms": -45.0,
                "vy_kms": -135.0,
                "vz_kms": -15.0
            },
            "integrator": "rk4",
            "t_total_gyr": 1.5,
            "n_steps": 600,
            "stream": {
                "enabled": true,
                "progenitor_mass_msun": 30000.0,
                "n_particles": 60,
                "seed": 42
            }
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galpy-gala/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "pal5_bar");
        assert!(val["orbit"].as_array().unwrap().len() >= 10);
        assert_eq!(val["stream_particles"].as_array().unwrap().len(), 60);
        assert!(val["run_galpy_gala_py"]
            .as_str()
            .unwrap()
            .contains("LongMuraliBarPotential"));
        assert!(val["bibtex"].as_str().unwrap().contains("Bovy2015galpy"));

        // 2. Invalid out-of-bounds, odd stream particle count, and unsafe preset_id should return 400 BAD_REQUEST
        for invalid_body in [
            serde_json::json!({ "t_total_gyr": 999.0 }),
            serde_json::json!({ "preset_id": "bad\"\"\"\nimport os" }),
            serde_json::json!({
                "stream": {
                    "enabled": true,
                    "progenitor_mass_msun": 20000.0,
                    "n_particles": 21,
                    "seed": 42
                }
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/galpy-gala/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(invalid_body.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        // 3. GET /api/toolkits/galpy-gala/status returns native + optional bridge status without raw host paths
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galpy-gala/status")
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
            .contains("galpy"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_galpy_gala_status_uses_managed_dyn_env_and_respects_backend_mode() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return; // CGS_PYTHON overrides managed env routing by design
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galpy-dyn-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "0123456789abcdef-fedcba9876543210";
        let venv_bin = envs_root
            .join("envs")
            .join("dyn")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.7\",\"galpy\":\"1.10.2\",\"gala\":\"1.9.1\",\"astropy\":\"6.1.4\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("dyn").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Status endpoint resolves managed `dyn` interpreter and reports detected versions
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/galpy-gala/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["galpy_available"], true);
        assert_eq!(status_val["galpy_version"], "1.10.2");
        assert_eq!(status_val["gala_available"], true);
        assert_eq!(status_val["gala_version"], "1.9.1");
        assert_eq!(status_val["external_bridge_ready"], true);
        assert!(status_val.get("python_executable").is_none());

        // 2. When `dyn` env lacks galpy/gala and backend mode is forced to `upstream`, run returns 503
        let env_empty_name = "1111111111111111-2222222222222222";
        let empty_bin = envs_root
            .join("envs")
            .join("dyn")
            .join(env_empty_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&empty_bin).unwrap();
        let empty_py = empty_bin.join("python");
        std::fs::write(
            &empty_py,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.7\",\"galpy\":null,\"gala\":null,\"astropy\":null}'\n",
        )
        .unwrap();
        let mut perms2 = std::fs::metadata(&empty_py).unwrap().permissions();
        perms2.set_mode(0o755);
        std::fs::set_permissions(&empty_py, perms2).unwrap();
        std::fs::write(
            envs_root.join("envs").join("dyn").join("current"),
            format!("{env_empty_name}\n"),
        )
        .unwrap();

        let mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "galpy-gala", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        let mode_resp = app.clone().oneshot(mode_req).await.unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galpy-gala/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Switching mode back to `preview` allows native Rust execution to succeed
        let preview_mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "galpy-gala", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        let preview_mode_resp = app.clone().oneshot(preview_mode_req).await.unwrap();
        assert_eq!(preview_mode_resp.status(), StatusCode::OK);

        let preview_run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/galpy-gala/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let preview_run_resp = app.oneshot(preview_run_req).await.unwrap();
        assert_eq!(preview_run_resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
