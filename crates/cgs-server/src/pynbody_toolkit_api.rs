//! Axum HTTP handlers for the pynbody / Tangos Simulation Halo & Disk Profiler:
//! - `GET /api/toolkits/pynbody-tangos/status`: Dual-Engine local bridge probe reporting
//!   native Rust engine readiness and optional local Python `pynbody` / `tangos` availability.
//! - `POST /api/toolkits/pynbody-tangos/run`: Evaluates angular-momentum alignment,
//!   kinematic circularity j_z/j_circ decomposition, radial density/rotation-curve/Toomre-Q/SFR
//!   profiles, Tangos merger-tree tracks, and canonical `run_pynbody_tangos.py` + BibTeX export.

use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{backends_api::BackendExecutionMode, resolve_python_executable, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pynbody_toolkit::{
    probe_pynbody_bridge_candidates, run_pynbody_toolkit, PynbodyBridgeStatus,
    PynbodyToolkitRequest, PynbodyToolkitResponse,
};
use serde::Deserialize;

#[derive(Debug, Default, Deserialize)]
pub struct PynbodyStatusQuery {
    pub refresh: Option<String>,
}

fn pynbody_probe_candidates(state: &AppState) -> Vec<(String, bool)> {
    let (resolved_py, group) = state
        .envs
        .toolkit_python("pynbody-tangos", resolve_python_executable);
    let mut owned: Vec<(String, bool)> = Vec::new();
    if group.is_some() {
        // Managed `cgm` env is active: probe only that isolated venv so the status badge
        // accurately reflects what `Wave3dRealToolsBar` / `cgm` will execute.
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

/// Safely probe the active `cgm` managed env (or `CGS_PYTHON` / `CGS_PYTHON_ENV` /
/// `VIRTUAL_ENV` / `CONDA_PREFIX` / `python3`) for `pynbody` and `tangos`.
pub async fn detect_local_pynbody_status_async(
    state: &AppState,
    force_refresh: bool,
) -> PynbodyBridgeStatus {
    let candidates = pynbody_probe_candidates(state);
    tokio::task::spawn_blocking(move || {
        let refs: Vec<(&str, bool)> = candidates
            .iter()
            .map(|(p, iso)| (p.as_str(), *iso))
            .collect();
        probe_pynbody_bridge_candidates(&refs, force_refresh)
    })
    .await
    .unwrap_or_else(|_| cgs_core::pynbody_toolkit::fallback_native_bridge_status())
}

/// `GET /api/toolkits/pynbody-tangos/status`
pub async fn pynbody_status_handler(
    State(state): State<AppState>,
    Query(query): Query<PynbodyStatusQuery>,
) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let candidates = pynbody_probe_candidates(&state);
    let res = tokio::task::spawn_blocking(move || {
        let refs: Vec<(&str, bool)> = candidates
            .iter()
            .map(|(p, iso)| (p.as_str(), *iso))
            .collect();
        probe_pynbody_bridge_candidates(&refs, force_refresh)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("pynbody/Tangos bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

fn build_pynbody_worker_payload(req: &PynbodyToolkitRequest) -> serde_json::Value {
    serde_json::json!({
        "file_path": null,
        "params": {
            "halo_id": req.halo_id,
            "alignment": req.alignment,
            "align_radius_kpc": req.align_radius_kpc,
            "log_m200_msun": req.log_m200_msun,
            "concentration": req.concentration,
            "log_mstar_msun": req.log_mstar_msun,
            "bulge_fraction": req.bulge_fraction,
            "disk_scale_kpc": req.disk_scale_kpc,
            "gas_fraction": req.gas_fraction,
            "sigma_gas_kms": req.sigma_gas_kms,
            "redshift": req.redshift,
            "n_radial_bins": req.n_radial_bins,
            "r_max_kpc": req.r_max_kpc,
            "n_tree_steps": req.n_tree_steps,
        },
    })
}

fn extract_pynbody_version(worker_out: &serde_json::Value) -> String {
    if let Some(ver) = worker_out["result"]["pynbody_version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ver.to_string();
    }
    if let Some(pkgs) = worker_out["packages"].as_array() {
        for pkg in pkgs {
            if pkg["name"].as_str() == Some("pynbody") {
                if let Some(ver) = pkg["version"]
                    .as_str()
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return ver.to_string();
                }
            }
        }
    }
    "installed".to_string()
}

fn attach_pynbody_preview_provenance(payload: &PynbodyToolkitResponse) -> Response {
    match serde_json::to_value(payload) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert(
                    "engine_mode".to_string(),
                    serde_json::json!("analytical_preview"),
                );
                obj.insert(
                    "engine_used".to_string(),
                    serde_json::json!("Analytical Preview (cgs-core::pynbody_toolkit)"),
                );
            }
            (StatusCode::OK, Json(out_val)).into_response()
        }
        Err(_) => (StatusCode::OK, Json(payload)).into_response(),
    }
}

fn attach_pynbody_upstream_provenance(
    payload: &PynbodyToolkitResponse,
    worker_out: &serde_json::Value,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let eng = worker_out["result"]["engine"]
        .as_str()
        .unwrap_or("pynbody");
    let ver = extract_pynbody_version(worker_out);
    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
    obj.insert(
        "engine_used".to_string(),
        serde_json::json!(format!("upstream_{eng} ({ver})")),
    );
    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
    obj.insert(
        "upstream_result".to_string(),
        worker_out["result"].clone(),
    );
    if let Some(eg) = worker_out.get("env_group") {
        obj.insert("env_group".to_string(), eg.clone());
    }
    Some((StatusCode::OK, Json(out_val)).into_response())
}

fn pynbody_worker_error_reason(worker_out: &serde_json::Value) -> String {
    worker_out["warnings"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(serde_json::Value::as_str)
        .or_else(|| worker_out["error"].as_str())
        .unwrap_or("pynbody is not installed in the managed 'cgm' environment")
        .to_string()
}

/// `POST /api/toolkits/pynbody-tangos/run`
pub async fn pynbody_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "pynbody-tangos request body must be a JSON object" })),
        )
            .into_response();
    }

    let mode = match state.backends.mode_for("pynbody-tangos") {
        BackendExecutionMode::Auto => match state.backends.mode_for("pynbody") {
            BackendExecutionMode::Auto => state.backends.mode_for("tangos"),
            other => other,
        },
        other => other,
    };

    let want_upstream = prefer_upstream_from_request(mode, &raw);

    let req = match serde_json::from_value::<PynbodyToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid pynbody-tangos request payload: {e}") })),
            )
                .into_response();
        }
    };

    if mode == BackendExecutionMode::Upstream {
        let candidates = pynbody_probe_candidates(&state);
        let probe = tokio::task::spawn_blocking(move || {
            let refs: Vec<(&str, bool)> = candidates
                .iter()
                .map(|(p, iso)| (p.as_str(), *iso))
                .collect();
            probe_pynbody_bridge_candidates(&refs, true)
        })
        .await;
        match probe {
            Ok(status) if !status.external_bridge_ready => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for pynbody-tangos is set to 'upstream', but pynbody/tangos are not installed in the managed 'cgm' environment. Install the 'cgm' environment or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("pynbody/Tangos bridge probe failed: {e}") })),
                )
                    .into_response();
            }
            Ok(_) => {}
        }
    }

    let req_for_worker = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<PynbodyToolkitResponse, String> {
        run_pynbody_toolkit(&req)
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
                Json(serde_json::json!({ "error": format!("pynbody/Tangos toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if want_upstream {
        let worker_payload = build_pynbody_worker_payload(&req_for_worker);
        let (status, worker_out) = run_managed_python_worker_value(
            &state,
            "pynbody-tangos",
            "upstream_wave3d_worker.py",
            &["--mode", "run", "--toolkit", "pynbody"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Some(resp) = attach_pynbody_upstream_provenance(&payload, &worker_out) {
                return resp;
            }
        } else if mode == BackendExecutionMode::Upstream {
            let reason = pynbody_worker_error_reason(&worker_out);
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": format!("Upstream pynbody execution did not succeed in 'upstream' mode: {reason}")
                })),
            )
                .into_response();
        }
    }

    attach_pynbody_preview_provenance(&payload)
}

/// `POST /api/toolkits/pynbody-tangos/upstream`
pub async fn pynbody_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "pynbody-tangos upstream request body must be a JSON object" })),
        )
            .into_response();
    }

    let req = match serde_json::from_value::<PynbodyToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid pynbody-tangos request payload: {e}") })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<PynbodyToolkitResponse, String> {
        run_pynbody_toolkit(&req)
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
                Json(serde_json::json!({ "error": format!("pynbody/Tangos toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    let worker_payload = build_pynbody_worker_payload(&req_for_worker);
    let (status, worker_out) = run_managed_python_worker_value(
        &state,
        "pynbody-tangos",
        "upstream_wave3d_worker.py",
        &["--mode", "run", "--toolkit", "pynbody"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
    {
        if let Some(resp) = attach_pynbody_upstream_provenance(&payload, &worker_out) {
            return resp;
        }
    }

    let reason = pynbody_worker_error_reason(&worker_out);
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": format!("Upstream pynbody execution unavailable: {reason}"),
            "engine_mode": "analytical_preview",
            "upstream_available": false,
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
    async fn api_toolkits_pynbody_tangos_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pynbody-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "target_name": "NIHAO MW Test Halo",
            "sim_format": "tipsy",
            "snapshot_path": "snapshots/g8.26e11.01024",
            "halo_id": 1,
            "alignment": "face_on",
            "log_m200_msun": 12.08,
            "log_mstar_msun": 10.74,
            "bulge_fraction": 0.22,
            "disk_scale_kpc": 3.4,
            "gas_fraction": 0.14,
            "sigma_gas_kms": 14.0,
            "n_radial_bins": 32,
            "n_tree_steps": 16,
            "major_merger_z": 1.4
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["target_name"], "NIHAO MW Test Halo");
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 32);
        assert_eq!(val["tangos_track"].as_array().unwrap().len(), 16);
        assert!(val["run_pynbody_tangos_py"]
            .as_str()
            .unwrap()
            .contains("pynbody.analysis.angmom.faceon"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Pontzen2018ApJS..237...23P"));

        // Reject SSRF URL in snapshot_path
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "snapshot_path": "https://evil.example/snap.hdf5"
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // GET /api/toolkits/pynbody-tangos/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pynbody-tangos/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["python_available"].is_boolean());
        assert!(
            status_val.get("python_executable").is_none(),
            "status endpoint must not expose raw host python executable paths"
        );
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("pynbody"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = crate::api_helpers::probe_python_stdout(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < std::time::Duration::from_secs(30));
    }

    #[tokio::test]
    async fn api_toolkits_pynbody_tangos_runs_all_presets_and_rejects_invalid_paths() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-pynbody-presets-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        for preset in cgs_core::pynbody_toolkit::pynbody_presets() {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/pynbody-tangos/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::to_string(&preset.params).unwrap()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "preset {}", preset.id);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["halo_id"], preset.params.halo_id);
            assert_eq!(
                val["radial_profile"].as_array().unwrap().len(),
                preset.params.n_radial_bins
            );
            assert_eq!(
                val["tangos_track"].as_array().unwrap().len(),
                preset.params.n_tree_steps
            );
        }

        // Reject empty paths, directory traversal, and shell metacharacters with 400
        for bad_payload in [
            serde_json::json!({ "snapshot_path": "" }),
            serde_json::json!({ "snapshot_path": "snapshots/snap.std; rm -rf /" }),
            serde_json::json!({ "snapshot_path": "../secret/snap.hdf5" }),
            serde_json::json!({ "tangos_db_name": "db`id`.sqlite" }),
            serde_json::json!({ "tangos_db_name": "" }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/pynbody-tangos/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_payload.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad_payload}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_pynbody_tangos_status_uses_managed_cgm_env_and_refresh_bypass() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return; // CGS_PYTHON overrides managed env routing by design
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-pynbody-cgm-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "0123456789abcdef-fedcba9876543210";
        let venv_bin = envs_root
            .join("envs")
            .join("cgm")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_available\":true,\"pynbody\":\"2.8.0\",\"tangos\":\"1.13.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cgm").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        cgs_core::pynbody_toolkit::clear_pynbody_bridge_cache();
        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Managed cgm env resolves pynbody 2.8.0 & tangos 1.13.0
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pynbody-tangos/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["pynbody_available"], true);
        assert_eq!(status_val["pynbody_version"], "2.8.0");
        assert_eq!(status_val["tangos_available"], true);
        assert_eq!(status_val["tangos_version"], "1.13.0");
        assert_eq!(status_val["external_bridge_ready"], true);
        assert!(status_val.get("python_executable").is_none());

        // 2. Flip current to an env lacking pynbody/tangos: cached status stays ready until ?refresh=1
        let env_empty_name = "1111111111111111-2222222222222222";
        let empty_bin = envs_root
            .join("envs")
            .join("cgm")
            .join(env_empty_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&empty_bin).unwrap();
        let empty_py = empty_bin.join("python");
        std::fs::write(
            &empty_py,
            "#!/bin/sh\necho '{\"python_available\":true,\"pynbody\":null,\"tangos\":null}'\n",
        )
        .unwrap();
        let mut perms2 = std::fs::metadata(&empty_py).unwrap().permissions();
        perms2.set_mode(0o755);
        std::fs::set_permissions(&empty_py, perms2).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cgm").join("current"),
            format!("{env_empty_name}\n"),
        )
        .unwrap();

        let refresh_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/pynbody-tangos/status?refresh=1")
            .body(Body::empty())
            .unwrap();
        let refresh_resp = app.clone().oneshot(refresh_req).await.unwrap();
        assert_eq!(refresh_resp.status(), StatusCode::OK);
        let refresh_bytes = refresh_resp.into_body().collect().await.unwrap().to_bytes();
        let refresh_val: serde_json::Value = serde_json::from_slice(&refresh_bytes).unwrap();
        assert_eq!(refresh_val["pynbody_available"], false);
        assert_eq!(refresh_val["tangos_available"], false);
        assert_eq!(refresh_val["external_bridge_ready"], false);

        // 3. Forced upstream mode returns 503 when cgm lacks pynbody/tangos; preview mode succeeds
        let mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "pynbody-tangos", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        let mode_resp = app.clone().oneshot(mode_req).await.unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        let preview_mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "pynbody-tangos", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        let preview_mode_resp = app.clone().oneshot(preview_mode_req).await.unwrap();
        assert_eq!(preview_mode_resp.status(), StatusCode::OK);

        let preview_run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let preview_run_resp = app.clone().oneshot(preview_run_req).await.unwrap();
        assert_eq!(preview_run_resp.status(), StatusCode::OK);
        let preview_bytes = preview_run_resp.into_body().collect().await.unwrap().to_bytes();
        let preview_val: serde_json::Value = serde_json::from_slice(&preview_bytes).unwrap();
        assert_eq!(preview_val["engine_mode"], "analytical_preview");
        assert!(preview_val["engine_used"]
            .as_str()
            .unwrap_or_default()
            .contains("Analytical Preview"));

        // 4. Dedicated POST /api/toolkits/pynbody-tangos/upstream returns honest 503 when absent
        let up_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/pynbody-tangos/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let up_resp = app.oneshot(up_req).await.unwrap();
        assert_eq!(up_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
