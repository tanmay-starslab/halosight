//! Axum HTTP handlers for the GIZMO / FIRE-2 Feedback & Outflow Analysis Studio:
//! - `GET /api/toolkits/gizmo-fire/status`: Cached (60s TTL, `?refresh=1` bypass),
//!   env-aware (`CGS_PYTHON` / `CGS_PYTHON_ENV` / `VIRTUAL_ENV` / `CONDA_PREFIX` / managed `cgm`
//!   env), bounded-timeout (<=3s) read-only bridge status reporting native Rust availability and
//!   optional local `gizmo_analysis` / `halo_analysis` / `firestudio` package versions (no raw
//!   host filesystem paths exposed).
//! - `POST /api/toolkits/gizmo-fire/run`: Executes the native Rust Analytical Preview GIZMO /
//!   FIRE-2 solver (`engine_mode: "analytical_preview"`), and when an uploaded HDF5 snapshot
//!   `upload_ref` (or `prefer_upstream: true`) is supplied with `gizmo_analysis` installed in the
//!   managed `cgm` environment, executes `scripts/upstream_mcmc_sim_worker.py --toolkit gizmo-fire`
//!   and reports `engine_mode: "upstream"` + `upstream_executed: true`.

use crate::api_helpers::{bad_request, internal_error, script_candidates};
use crate::backends_api::BackendExecutionMode;
use crate::{resolve_python_executable, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::gizmo_fire_toolkit::{
    detect_gizmo_fire_bridge_with_python, run_gizmo_fire_toolkit, GizmoFireRequest,
    GizmoFireResult,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const MAX_WORKER_STDOUT_BYTES: usize = 4 * 1024 * 1024;
const UPSTREAM_WORKER_TIMEOUT_SECS: u64 = 60;
const ALLOWED_WORKER_ENV_VARS: &[&str] = &[
    "PATH",
    "HOME",
    "USER",
    "LANG",
    "LC_ALL",
    "LC_CTYPE",
    "TMPDIR",
    "TEMP",
    "TMP",
    "VIRTUAL_ENV",
    "CONDA_PREFIX",
    "PYTHONPATH",
];

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct GizmoFireStatusQuery {
    pub refresh: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct GizmoFireApiRunRequest {
    #[serde(flatten)]
    pub core: GizmoFireRequest,
    pub prefer_upstream: Option<bool>,
    pub engine_mode: Option<String>,
    pub upload_ref: Option<String>,
    pub dataset_path: Option<String>,
    pub snapshot_path: Option<String>,
}

fn is_valid_upload_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && !seg.contains('/')
        && !seg.contains('\\')
        && !seg.contains('\0')
        && !seg.starts_with('-')
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn is_supported_gizmo_hdf5(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| matches!(ext.as_str(), "hdf5" | "h5"))
}

fn resolve_gizmo_upload_path(
    cache_root: &Path,
    upload_ref: &str,
) -> Result<(PathBuf, String), String> {
    let trimmed = upload_ref.trim();
    let rest = trimmed
        .strip_prefix("upload://gizmo-fire/")
        .ok_or_else(|| "Invalid upload_ref prefix for gizmo-fire.".to_string())?;
    let (upload_id, filename) = rest
        .split_once('/')
        .ok_or_else(|| "Invalid upload_ref format.".to_string())?;
    if !is_valid_upload_segment(upload_id) || !is_valid_upload_segment(filename) {
        return Err("Invalid characters in upload_ref.".to_string());
    }
    let uploads_root = cache_root.join("toolkit_uploads").join("gizmo-fire");
    let candidate = uploads_root.join(upload_id).join(filename);
    if !candidate.is_file() {
        return Err("Referenced uploaded dataset was not found.".to_string());
    }
    let canon_root = std::fs::canonicalize(&uploads_root)
        .map_err(|_| "Upload storage root unavailable.".to_string())?;
    let canon_file = std::fs::canonicalize(&candidate)
        .map_err(|_| "Referenced uploaded dataset is unreadable.".to_string())?;
    if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
        return Err("upload_ref escapes confined upload storage.".to_string());
    }
    if !is_supported_gizmo_hdf5(&canon_file) {
        return Err(
            "Uploaded GIZMO/FIRE-2 dataset must be an HDF5 snapshot (.hdf5/.h5).".to_string(),
        );
    }
    Ok((canon_file, filename.to_string()))
}

fn resolve_confined_gizmo_dataset(
    state: &AppState,
    upload_ref: Option<&str>,
    dataset_path: Option<&str>,
    snapshot_path: Option<&str>,
) -> Result<Option<(PathBuf, String)>, String> {
    if let Some(uref) = upload_ref.map(str::trim).filter(|s| !s.is_empty()) {
        return resolve_gizmo_upload_path(state.cache.root(), uref).map(Some);
    }
    let Some(raw_path) = dataset_path
        .or(snapshot_path)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    let roots = crate::upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canon = crate::security::validate_confined_local_path(raw_path, &roots, true)?;
    if !canon.is_file() || !is_supported_gizmo_hdf5(&canon) {
        let label = crate::security::sanitized_path_label(&canon);
        return Err(format!(
            "'{label}' must be a regular GIZMO/FIRE-2 HDF5 snapshot (.hdf5/.h5)."
        ));
    }
    let fname = canon
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("snapshot_000.hdf5")
        .to_string();
    Ok(Some((canon, fname)))
}

async fn run_gizmo_upstream_worker(
    state: &AppState,
    file_path: Option<&Path>,
    filename: Option<&str>,
    r_vir_kpc: f64,
) -> Result<Value, String> {
    let script = script_candidates("upstream_mcmc_sim_worker.py")
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Could not locate scripts/upstream_mcmc_sim_worker.py.".to_string())?;
    let (python, group) = state
        .envs
        .toolkit_python("gizmo-fire", resolve_python_executable);

    let mut cmd = Command::new(&python);
    cmd.arg(&script)
        .arg("--mode")
        .arg("run")
        .arg("--toolkit")
        .arg("gizmo-fire")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_clear();
    for var in ALLOWED_WORKER_ENV_VARS {
        if let Ok(val) = std::env::var(var) {
            cmd.env(var, val);
        }
    }
    crate::envs::isolate_managed_python(&mut cmd, group);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn gizmo-fire upstream worker: {e}"))?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_payload = json!({
        "file_path": file_path.map(|p| p.to_string_lossy().into_owned()),
        "filename": filename,
        "params": {
            "r_vir_kpc": r_vir_kpc,
        },
    });
    let stdin_bytes = serde_json::to_vec(&stdin_payload)
        .map_err(|e| format!("Failed to serialize worker payload: {e}"))?;
    let stdin_pipe = child.stdin.take();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Worker stdout unavailable.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Worker stderr unavailable.".to_string())?;

    let read_future = async {
        let write_fut = async {
            if let Some(mut stdin) = stdin_pipe {
                let _ = stdin.write_all(&stdin_bytes).await;
                let _ = stdin.shutdown().await;
            }
        };
        let (_, out_res, err_res, status) = tokio::join!(
            write_fut,
            crate::upstream_runner::read_bounded_and_drain(stdout, MAX_WORKER_STDOUT_BYTES),
            crate::upstream_runner::read_bounded_and_drain(stderr, 16 * 1024),
            child.wait()
        );
        let err_buf = err_res.map(|(b, _)| b).unwrap_or_default();
        (out_res, err_buf, status)
    };

    let (out_res, _err_buf, status) =
        match tokio::time::timeout(Duration::from_secs(UPSTREAM_WORKER_TIMEOUT_SECS), read_future)
            .await
        {
            Ok(tuple) => {
                pg_guard.disarm();
                tuple
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err(format!(
                    "Upstream gizmo-fire worker timed out after {UPSTREAM_WORKER_TIMEOUT_SECS}s."
                ));
            }
        };

    let (out_buf, out_truncated) =
        out_res.map_err(|e| format!("Failed reading worker stdout: {e}"))?;
    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err("Upstream worker output exceeded 4 MiB safety limit.".to_string());
    }
    if !status.map(|s| s.success()).unwrap_or(false) {
        return Err("Upstream gizmo-fire worker exited with non-zero status.".to_string());
    }
    serde_json::from_slice(&out_buf).map_err(|e| format!("Invalid worker JSON output: {e}"))
}

/// `GET /api/toolkits/gizmo-fire/status`
pub async fn gizmo_fire_status_handler(
    State(state): State<AppState>,
    Query(q): Query<GizmoFireStatusQuery>,
) -> Response {
    let refresh = q.refresh.as_deref().is_some_and(|raw| {
        matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        )
    });
    let (python_exe, group) = state
        .envs
        .toolkit_python("gizmo-fire", resolve_python_executable);
    let env_group = group
        .or_else(|| crate::envs::group_for_toolkit("gizmo-fire"))
        .map(str::to_string);
    let isolate_managed = group.is_some();

    match tokio::task::spawn_blocking(move || {
        detect_gizmo_fire_bridge_with_python(
            Some(&python_exe),
            isolate_managed,
            env_group.as_deref(),
            refresh,
        )
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => internal_error(format!("GIZMO/FIRE-2 status probe failed: {e}")),
    }
}

/// `POST /api/toolkits/gizmo-fire/run`
pub async fn gizmo_fire_run_handler(
    State(state): State<AppState>,
    Json(req): Json<GizmoFireApiRunRequest>,
) -> Response {
    let upload_resolved = match resolve_confined_gizmo_dataset(
        &state,
        req.upload_ref.as_deref(),
        req.dataset_path.as_deref(),
        req.snapshot_path.as_deref(),
    ) {
        Ok(pair) => pair,
        Err(msg) => return bad_request(msg),
    };

    let backend_pref = match state.backends.mode_for("gizmo-fire") {
        BackendExecutionMode::Auto => state.backends.mode_for("gizmo_analysis"),
        other => other,
    };
    let engine_mode_wants_upstream = req.engine_mode.as_deref().is_some_and(|s| {
        let m = s.trim();
        m.eq_ignore_ascii_case("upstream") || m.eq_ignore_ascii_case("external_bridge")
    });
    let want_upstream = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => {
            engine_mode_wants_upstream
                || req
                    .prefer_upstream
                    .unwrap_or_else(|| upload_resolved.is_some())
        }
    };
    let core_req = req.core;

    let res = tokio::task::spawn_blocking(move || -> Result<GizmoFireResult, String> {
        run_gizmo_fire_toolkit(&core_req)
    })
    .await;

    let mut payload = match res {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => return bad_request(msg),
        Err(e) => return internal_error(format!("GIZMO/FIRE-2 toolkit worker failed: {e}")),
    };
    payload.env_group = crate::envs::group_for_toolkit("gizmo-fire").map(str::to_string);

    if want_upstream {
        let (fpath, fname) = match &upload_resolved {
            Some((p, n)) => (Some(p.as_path()), Some(n.as_str())),
            None => (None, None),
        };
        match run_gizmo_upstream_worker(&state, fpath, fname, payload.summary.r_vir_kpc).await {
            Ok(worker_val) => {
                if let Some(warns) = worker_val.get("warnings").and_then(Value::as_array) {
                    for w in warns.iter().filter_map(Value::as_str) {
                        payload.warnings.push(w.to_string());
                    }
                }
                if worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream") {
                    if let Some(res_obj) = worker_val.get("result").and_then(Value::as_object) {
                        let ver = res_obj
                            .get("gizmo_analysis_version")
                            .and_then(Value::as_str)
                            .unwrap_or("installed")
                            .to_string();
                        if let Some(z) = res_obj.get("redshift").and_then(Value::as_f64) {
                            if z.is_finite() {
                                payload.config.redshift = z.clamp(0.0, 6.0);
                            }
                        }
                        if let Some(mstar) =
                            res_obj.get("stellar_mass_msun").and_then(Value::as_f64)
                        {
                            if mstar.is_finite() && mstar > 0.0 {
                                payload.summary.stellar_mass_formed_msun = mstar;
                            }
                        }
                        if let Some(eta_m) = res_obj.get("eta_m_025rvir").and_then(Value::as_f64) {
                            if eta_m.is_finite() && eta_m >= 0.0 {
                                payload.summary.eta_m_025rvir = eta_m;
                            }
                        }
                        if let Some(eta_z) = res_obj.get("eta_z_025rvir").and_then(Value::as_f64) {
                            if eta_z.is_finite() && eta_z >= 0.0 {
                                payload.summary.eta_z_025rvir = eta_z.clamp(0.0, 1.0);
                            }
                        }
                        if let Some(v95) =
                            res_obj.get("v_out_95_025rvir_kms").and_then(Value::as_f64)
                        {
                            if v95.is_finite() && v95 >= 0.0 {
                                payload.summary.v_out_95_025rvir_kms = v95;
                            }
                        }
                        payload.engine_mode = "upstream".to_string();
                        payload.engine_used = format!("upstream_gizmo_analysis ({ver})");
                        payload.upstream_executed = true;
                        payload.upstream_version = Some(ver);
                    }
                } else if backend_pref == BackendExecutionMode::Upstream {
                    let reason = worker_val
                        .get("warnings")
                        .and_then(Value::as_array)
                        .and_then(|arr| arr.first())
                        .and_then(Value::as_str)
                        .or_else(|| worker_val.get("error").and_then(Value::as_str))
                        .unwrap_or(
                            "Backend execution mode for gizmo-fire is set to 'upstream', but gizmo_analysis is unavailable or requires an uploaded HDF5 snapshot.",
                        );
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(json!({ "error": reason })),
                    )
                        .into_response();
                }
            }
            Err(msg) => {
                if backend_pref == BackendExecutionMode::Upstream {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(json!({ "error": msg })),
                    )
                        .into_response();
                }
                payload.warnings.push(msg);
            }
        }
    }

    match serde_json::to_value(&payload) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert("compiled_gizmo_binary_used".to_string(), json!(false));
                let note = if payload.upstream_executed {
                    let ver = payload.upstream_version.as_deref().unwrap_or("installed");
                    format!(
                        "Executed real upstream Python gizmo_analysis ({ver}) HDF5 reader in managed 'cgm' environment; compiled GIZMO C/MPI binary is external/user-installed only (not executed)."
                    )
                } else {
                    "Analytical Preview (native Rust GIZMO/FIRE-2 feedback & outflow model; compiled GIZMO C/MPI binary not executed).".to_string()
                };
                obj.insert("provenance_note".to_string(), json!(note));
            }
            (StatusCode::OK, Json(out_val)).into_response()
        }
        Err(_) => (StatusCode::OK, Json(payload)).into_response(),
    }
}

/// `POST /api/toolkits/gizmo-fire/upstream` — Direct real upstream `gizmo_analysis` HDF5
/// snapshot reader in the managed `cgm` environment (supports `upload_ref` or confined `dataset_path` / `snapshot_path`).
pub async fn gizmo_fire_upstream_handler(
    State(state): State<AppState>,
    Json(req): Json<GizmoFireApiRunRequest>,
) -> Response {
    let resolved = match resolve_confined_gizmo_dataset(
        &state,
        req.upload_ref.as_deref(),
        req.dataset_path.as_deref(),
        req.snapshot_path.as_deref(),
    ) {
        Ok(Some(pair)) => pair,
        Ok(None) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_gizmo_binary_used": false,
                    "error": "Missing upload_ref, dataset_path, or snapshot_path (.hdf5/.h5) for upstream GIZMO/FIRE-2 execution."
                })),
            )
                .into_response();
        }
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_gizmo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let core_req = req.core;
    let payload = match tokio::task::spawn_blocking(move || run_gizmo_fire_toolkit(&core_req)).await
    {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_gizmo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
        Err(e) => {
            return internal_error(format!("GIZMO/FIRE-2 toolkit worker failed: {e}"));
        }
    };

    match run_gizmo_upstream_worker(
        &state,
        Some(resolved.0.as_path()),
        Some(resolved.1.as_str()),
        payload.summary.r_vir_kpc,
    )
    .await
    {
        Ok(worker_val)
            if worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream") =>
        {
            let res_obj = worker_val
                .get("result")
                .cloned()
                .unwrap_or_else(|| json!({}));
            let ver = res_obj
                .get("gizmo_analysis_version")
                .and_then(Value::as_str)
                .or_else(|| worker_val.get("upstream_version").and_then(Value::as_str))
                .unwrap_or("installed")
                .to_string();
            (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "toolkit_id": "gizmo-fire",
                    "engine_mode": "upstream",
                    "engine_used": format!("upstream_gizmo_analysis ({ver})"),
                    "upstream_executed": true,
                    "compiled_gizmo_binary_used": false,
                    "upstream_version": ver,
                    "env_group": worker_val.get("env_group").cloned().unwrap_or_else(|| json!("cgm")),
                    "provenance_note": format!("Executed real upstream Python gizmo_analysis ({ver}) HDF5 reader in managed 'cgm' environment; compiled GIZMO C/MPI binary is external/user-installed only (not executed)."),
                    "upstream_result": res_obj,
                })),
            )
                .into_response()
        }
        Ok(worker_val) => {
            let reason = worker_val
                .get("warnings")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .or_else(|| worker_val.get("error").and_then(Value::as_str))
                .unwrap_or("gizmo_analysis upstream execution unavailable in managed 'cgm' environment.");
            (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_gizmo_binary_used": false,
                    "upstream_available": worker_val.get("upstream_available").and_then(Value::as_bool).unwrap_or(false),
                    "error": format!("Upstream GIZMO/FIRE-2 execution unavailable: {reason}"),
                })),
            )
                .into_response()
        }
        Err(msg) => (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "compiled_gizmo_binary_used": false,
                "error": msg,
            })),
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

    fn test_app() -> axum::Router {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-gizmo-fire-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        build_router(state)
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_status_returns_sanitized_probe() {
        let app = test_app();
        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/gizmo-fire/status")
            .body(Body::empty())
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw = String::from_utf8_lossy(&bytes);
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "gizmo-fire");
        assert_eq!(val["native_available"], true);
        assert_eq!(val["env_group"], "cgm");
        assert!(val.get("python_executable").is_none());
        assert!(!raw.contains("/usr/bin/"));
        assert!(!raw.contains("/home/"));
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_run_returns_physics_and_scripts() {
        let app = test_app();
        let body_json = serde_json::json!({
            "preset": "m12f_bursty_z2",
            "halo_id": "m12f_test_run",
            "cr_feedback": true,
            "n_sfh_bins": 48,
            "n_radial_bins": 20,
            "seed": 123
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "gizmo-fire");
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert_eq!(val["engine_used"], "builtin_rust");
        assert_eq!(val["upstream_executed"], false);
        assert_eq!(val["env_group"], "cgm");
        assert_eq!(val["config"]["preset"], "m12f_bursty_z2");
        assert_eq!(val["sfh_timeline"].as_array().unwrap().len(), 48);
        assert_eq!(val["radial_profile"].as_array().unwrap().len(), 20);
        assert!(val["summary"]["eta_m_025rvir"].as_f64().unwrap() > 1.0);
        assert!(val["summary"]["eta_e_025rvir"].as_f64().unwrap() <= 1.0);
        assert!(val["summary"]["eta_z_025rvir"].as_f64().unwrap() <= 1.0);
        assert!(val["run_gizmo_analysis_py"]
            .as_str()
            .unwrap()
            .contains("gizmo.io.Read.read_snapshots"));
        assert!(val["run_fire_studio_py"]
            .as_str()
            .unwrap()
            .contains("GasStudio("));
        assert!(val["bibtex"].as_str().unwrap().contains("Hopkins2015GIZMO"));

        // Unknown preset returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "invalid_fire_halo" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_run_covers_all_five_presets_and_validates_inputs() {
        let app = test_app();

        for preset in [
            "m12i_latte_mw",
            "m12f_bursty_z2",
            "m11q_dwarf_starburst",
            "m10q_isolated_dwarf",
            "m13a1_massive_group",
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/gizmo-fire/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "preset": preset }).to_string(),
                ))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "preset {preset} failed");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["config"]["preset"], preset);
            assert_eq!(val["engine_mode"], "analytical_preview");
            assert!(val["summary"]["r_vir_kpc"].as_f64().unwrap().is_finite());
        }

        // Invalid numeric string returns 422; bad upload_ref traversal / missing upload_ref return 400
        let nan_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "log_mvir_msun": "NaN" }).to_string(),
            ))
            .unwrap();
        let nan_resp = app.clone().oneshot(nan_req).await.unwrap();
        assert!(nan_resp.status().is_client_error());

        for bad_body in [
            serde_json::json!({ "upload_ref": "upload://gizmo-fire/../secret/file.hdf5" }),
            serde_json::json!({ "upload_ref": "upload://gizmo-fire/nonexistent/snap.hdf5" }),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/gizmo-fire/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_body.to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }
    }

    #[test]
    fn api_toolkits_gizmo_fire_env_group_aligns_with_envs_registry() {
        assert_eq!(crate::envs::group_for_toolkit("gizmo-fire"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("gizmo_analysis"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("halo_analysis"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("firestudio"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("fire_studio"), Some("cgm"));

        let cgm = crate::envs::bundled_groups()
            .into_iter()
            .find(|g| g.id == "cgm")
            .expect("cgm bundled group");
        let deps = cgm.direct_deps();
        assert!(deps.contains(&"gizmo-analysis".to_string()));
        assert!(deps.contains(&"halo-analysis".to_string()));
        assert!(deps.contains(&"firestudio".to_string()));
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_gizmo_fire_status_and_run_honor_managed_cgm_env_and_refresh() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return; // CGS_PYTHON overrides managed env routing by design
        }

        let tmp = crate::test_temp::unique_test_dir("gizmo-fire-managed-cgm");
        let envs_root = tmp.join("envs_root");
        let cgm_group = crate::envs::bundled_groups()
            .into_iter()
            .find(|g| g.id == "cgm")
            .unwrap();
        let dir_name = format!(
            "{}-{}",
            cgm_group.lock_hash(),
            crate::envs::lock_hash("test")
        );
        let venv_dir = envs_root.join("envs/cgm").join(&dir_name);
        let bin_dir = venv_dir.join("venv").join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        std::fs::write(envs_root.join("envs/cgm/current"), &dir_name).unwrap();

        let counter_file = tmp.join("probe_calls.txt");
        let fake_py = bin_dir.join("python");
        // Fake python handles both `-I -c <probe>` (status probe) and `upstream_mcmc_sim_worker.py --mode run --toolkit gizmo-fire`
        let script = format!(
            r#"#!/usr/bin/env sh
if [ "$1" = "-I" ]; then
  case "$3" in *fire_studio*) ;; *) printf '{{"python_version":"3.12.9","packages":{{}}}}\n'; exit 0;; esac
  echo 1 >> "{counter}"
  n=$(wc -l < "{counter}")
  printf '{{"python_version":"3.12.9","gizmo_analysis":"1.1","halo_analysis":"1.1","fire_studio":"2.1.%s","h5py":"3.16.0"}}\n' "$n"
  exit 0
fi
cat >/dev/null
printf '{{"engine_mode":"upstream","upstream_available":true,"env_group":"cgm","packages":[],"warnings":[],"result":{{"gizmo_analysis_version":"1.1","redshift":0.25,"stellar_mass_msun":4.2e10,"eta_m_025rvir":3.4,"eta_z_025rvir":0.42,"v_out_95_025rvir_kms":310.0}}}}\n'
"#,
            counter = counter_file.display()
        );
        std::fs::write(&fake_py, script).unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        state.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state.clone());

        // 1. Status probe picks up the managed cgm venv
        let st_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/gizmo-fire/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);
        let st_bytes = st_resp.into_body().collect().await.unwrap().to_bytes();
        let st_val: serde_json::Value = serde_json::from_slice(&st_bytes).unwrap();
        assert_eq!(st_val["external_bridge_ready"], true);
        assert_eq!(st_val["gizmo_analysis_version"], "1.1");
        assert_eq!(st_val["fire_studio_version"], "2.1.1");
        assert_eq!(st_val["env_group"], "cgm");

        // 2. ?refresh=1 bypasses the 60s cache
        let ref_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/gizmo-fire/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ref_resp.status(), StatusCode::OK);
        let ref_val: serde_json::Value = serde_json::from_slice(
            &ref_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(ref_val["fire_studio_version"], "2.1.2");

        // 3. Upload a valid HDF5 magic snapshot and run upstream via upload_ref
        let mut h5_bytes = b"\x89HDF\r\n\x1a\n".to_vec();
        h5_bytes.extend_from_slice(&[0u8; 64]);
        let up_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkit-upload/inspect?toolkit=gizmo-fire&filename=snap_600.hdf5")
                    .body(Body::from(h5_bytes))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(up_resp.status(), StatusCode::OK);
        let up_val: serde_json::Value =
            serde_json::from_slice(&up_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let upload_ref = up_val["upload_ref"].as_str().unwrap().to_string();

        let run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/gizmo-fire/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "m12i_latte_mw",
                            "upload_ref": upload_ref,
                            "prefer_upstream": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_val: serde_json::Value = serde_json::from_slice(
            &run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(run_val["engine_mode"], "upstream");
        assert_eq!(run_val["upstream_executed"], true);
        assert_eq!(run_val["upstream_version"], "1.1");
        assert_eq!(run_val["engine_used"], "upstream_gizmo_analysis (1.1)");
        assert_eq!(run_val["summary"]["eta_m_025rvir"], 3.4);
        assert_eq!(run_val["summary"]["v_out_95_025rvir_kms"], 310.0);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_honors_backend_execution_mode() {
        let app = test_app();

        // Preview mode must stay analytical_preview even with prefer_upstream=true
        let set_preview = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "gizmo-fire", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_preview).await.unwrap().status(),
            StatusCode::OK
        );

        let run_preview = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "m12i_latte_mw", "prefer_upstream": true })
                    .to_string(),
            ))
            .unwrap();
        let resp_preview = app.clone().oneshot(run_preview).await.unwrap();
        assert_eq!(resp_preview.status(), StatusCode::OK);
        let val_preview: serde_json::Value = serde_json::from_slice(
            &resp_preview.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_preview["engine_mode"], "analytical_preview");
        assert_eq!(val_preview["upstream_executed"], false);

        // Upstream mode without an uploaded HDF5 snapshot (or missing gizmo_analysis) must return 503
        let set_upstream = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "id": "gizmo-fire", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(set_upstream).await.unwrap().status(),
            StatusCode::OK
        );

        let run_upstream = Request::builder()
            .method("POST")
            .uri("/api/toolkits/gizmo-fire/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "m12i_latte_mw" }).to_string(),
            ))
            .unwrap();
        let resp_upstream = app.oneshot(run_upstream).await.unwrap();
        assert_eq!(resp_upstream.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    #[tokio::test]
    async fn api_toolkits_gizmo_fire_upstream_confines_paths_and_reports_honest_provenance() {
        let app = test_app();

        // /run includes compiled_gizmo_binary_used: false
        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/gizmo-fire/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_val: serde_json::Value = serde_json::from_slice(
            &run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(run_val["compiled_gizmo_binary_used"], false);
        assert!(run_val["provenance_note"].as_str().unwrap_or("").contains("GIZMO"));

        // /upstream rejects missing path, traversal upload_ref, leading-dash, and outside-root path
        for bad in [
            serde_json::json!({}),
            serde_json::json!({ "upload_ref": "upload://gizmo-fire/../secret/snap.hdf5" }),
            serde_json::json!({ "dataset_path": "-snap.hdf5" }),
            serde_json::json!({ "dataset_path": "/etc/hosts" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/gizmo-fire/upstream")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for invalid gizmo-fire upstream payload {bad}"
            );
        }
    }
}
