//! Axum HTTP handlers for the ROCKSTAR / Consistent-Trees 6D Phase-Space Halo Finder Studio:
//! - `GET  /api/toolkits/rockstar/status[?refresh=1]`: Dual-Engine local bridge probe reporting
//!   native Rust 6D FOF engine readiness, local `rockstar` / `consistent-trees` binary
//!   availability, and optional Python `ytree` / `pynbody` / `halotools` availability inside the
//!   resolved interpreter (managed `cgm` env or `CGS_PYTHON` / `VIRTUAL_ENV` / `CONDA_PREFIX`).
//! - `POST /api/toolkits/rockstar/run`: Runs the 6D phase-space ROCKSTAR halo/subhalo finder,
//!   honoring `/api/backends/mode` (`auto` | `upstream` | `preview`) and uploaded catalog rows.
//! - `POST /api/toolkits/rockstar/upstream`: Executes `scripts/upstream_rockstar_worker.py`
//!   inside the isolated `cgm` managed uv environment (or local `rockstar` binary), returning
//!   honest `engine_mode: "upstream" | "analytical_preview"` provenance.

use crate::api_helpers::{bad_request, internal_error, probe_python_with_timeout, script_candidates};
use crate::backends_api::{resolve_python_executable, BackendExecutionMode};
use crate::wave3d_realtools_api::{decode_base64_bounded, sanitize_upload_filename};
use crate::{envs, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::rockstar_toolkit::{
    detect_local_rockstar_binary_with_refresh, run_rockstar_toolkit, RockstarToolkitRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const UPSTREAM_WORKER_TIMEOUT_SECS: u64 = 60;
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_UPLOAD_DECODED_BYTES: usize = 12 * 1024 * 1024;
const MAX_WORKER_STDOUT_BYTES: usize = 4 * 1024 * 1024;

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
    "ROCKSTAR_EXE",
    "CONSISTENT_TREES_DIR",
];

static TEMP_UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempUploadGuard {
    dir: PathBuf,
}

impl Drop for TempUploadGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

static STATUS_CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, (Instant, RockstarEngineStatus)>>> =
    OnceLock::new();

/// Invalidate the cached `/api/toolkits/rockstar/status` entries (e.g. after backend install).
pub async fn invalidate_status_cache() {
    if let Some(cache) = STATUS_CACHE.get() {
        cache.lock().await.clear();
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct RockstarStatusQuery {
    pub refresh: Option<String>,
}

/// Dual-Engine availability report for the ROCKSTAR / Consistent-Trees Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RockstarEngineStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub rockstar_available: bool,
    pub consistent_trees_available: bool,
    pub ytree_available: bool,
    pub ytree_version: Option<String>,
    pub halotools_available: bool,
    pub halotools_version: Option<String>,
    pub pynbody_available: bool,
    pub pynbody_version: Option<String>,
    pub external_bridge_ready: bool,
    pub engine_mode: String,
    pub env_group: Option<String>,
    pub install_command: String,
}

#[derive(Debug, Deserialize)]
struct PyProbeOutput {
    ytree: Option<String>,
    halotools: Option<String>,
    pynbody: Option<String>,
}

fn current_status_cache_key(python_exe: &str, isolated: bool) -> String {
    format!(
        "{python_exe}|{}|{}|{}|{}",
        if isolated { "managed" } else { "host" },
        std::env::var("ROCKSTAR_EXE").unwrap_or_default(),
        std::env::var("CONSISTENT_TREES_DIR").unwrap_or_default(),
        std::env::var("PATH").unwrap_or_default(),
    )
}

/// Safely probe a specific Python interpreter and local ROCKSTAR / Consistent-Trees binaries
/// with a strict subprocess timeout (zero user-controlled shell interpolation).
pub async fn detect_local_engine_status_for_python_async(
    python_exe: &str,
    isolated: bool,
    force_refresh: bool,
) -> RockstarEngineStatus {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"ytree": pkg_ver("ytree"), "halotools": pkg_ver("halotools"), "pynbody": pkg_ver("pynbody")}))"#;

    let bin_status = tokio::task::spawn_blocking(move || {
        detect_local_rockstar_binary_with_refresh(force_refresh)
    })
    .await
    .unwrap_or_else(|_| cgs_core::rockstar_toolkit::RockstarBinaryStatus {
        rockstar_available: false,
        consistent_trees_available: false,
        engine_mode: "Native Rust 6D Phase-Space Engine (Instant)".to_string(),
        install_hint: "pip install ytree; mamba install -c conda-forge rockstar".to_string(),
    });
    let args: &[&str] = if isolated {
        &["-I", "-c", PROBE_CODE]
    } else {
        &["-c", PROBE_CODE]
    };
    let py: Option<PyProbeOutput> =
        probe_python_with_timeout(python_exe, args, PROBE_TIMEOUT).await;

    let (ytree_version, halotools_version, pynbody_version) = match py {
        Some(p) => (p.ytree, p.halotools, p.pynbody),
        None => (None, None, None),
    };
    let ytree_available = ytree_version.is_some();
    let halotools_available = halotools_version.is_some();
    let pynbody_available = pynbody_version.is_some();
    let external_bridge_ready =
        bin_status.rockstar_available || ytree_available || pynbody_available || halotools_available;

    let engine_mode = if bin_status.rockstar_available && bin_status.consistent_trees_available {
        "Native Rust, ROCKSTAR and Consistent-Trees detected".to_string()
    } else if bin_status.rockstar_available {
        "Native Rust, ROCKSTAR detected".to_string()
    } else if ytree_available || pynbody_available || halotools_available {
        "Native Rust, Python halo/merger-tree packages detected".to_string()
    } else {
        "Native Rust 6D Phase-Space Engine (Instant)".to_string()
    };

    RockstarEngineStatus {
        native_engine: "cgs-core::rockstar_toolkit (Rust 6D FOF)".to_string(),
        native_available: true,
        rockstar_available: bin_status.rockstar_available,
        consistent_trees_available: bin_status.consistent_trees_available,
        ytree_available,
        ytree_version,
        halotools_available,
        halotools_version,
        pynbody_available,
        pynbody_version,
        external_bridge_ready,
        engine_mode,
        env_group: envs::group_for_toolkit("rockstar").map(str::to_string),
        install_command: bin_status.install_hint,
    }
}

/// Safely probe local ROCKSTAR / Consistent-Trees binaries and the resolved Python environment.
pub async fn detect_local_engine_status_async() -> RockstarEngineStatus {
    let python_exe = resolve_python_executable();
    detect_local_engine_status_for_python_async(&python_exe, false, false).await
}

/// `GET /api/toolkits/rockstar/status[?refresh=1]` — Dual-Engine readiness probe.
pub async fn rockstar_toolkit_status_handler(
    State(state): State<AppState>,
    Query(query): Query<RockstarStatusQuery>,
) -> Json<RockstarEngineStatus> {
    let force_refresh = query.refresh.as_deref().is_some_and(|v| {
        matches!(
            v.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes"
        )
    });
    let (python_exe, managed_group) = state
        .envs
        .toolkit_python("rockstar", resolve_python_executable);
    let isolated = managed_group.is_some();
    let cache_key = current_status_cache_key(&python_exe, isolated);

    let cache = STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()));
    if !force_refresh {
        let guard = cache.lock().await;
        if let Some((ts, cached)) = guard.get(&cache_key) {
            if ts.elapsed() < STATUS_CACHE_TTL {
                return Json(cached.clone());
            }
        }
    }

    let fresh = detect_local_engine_status_for_python_async(&python_exe, isolated, force_refresh).await;
    let mut guard = cache.lock().await;
    guard.insert(cache_key, (Instant::now(), fresh.clone()));
    Json(fresh)
}

fn validate_rockstar_request(req: &RockstarToolkitRequest) -> Result<(), String> {
    if let Some(id) = req.preset_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let lower = id.to_ascii_lowercase();
        if !matches!(
            lower.as_str(),
            "mw_lstar"
                | "major_merger"
                | "coma_cluster"
                | "dwarf_satellite"
                | "highz_proto"
                | "custom"
        ) {
            return Err(format!("Unknown ROCKSTAR preset_id '{id}'"));
        }
    }
    if !req.log_host_mass.is_finite() || !(8.5..=15.8).contains(&req.log_host_mass) {
        return Err(format!(
            "log_host_mass must be finite in [8.5, 15.8], got {}",
            req.log_host_mass
        ));
    }
    if !req.redshift.is_finite() || !(0.0..=8.0).contains(&req.redshift) {
        return Err(format!(
            "redshift must be finite in [0.0, 8.0], got {}",
            req.redshift
        ));
    }
    if !req.concentration.is_finite() || !(2.5..=25.0).contains(&req.concentration) {
        return Err(format!(
            "concentration must be finite in [2.5, 25.0], got {}",
            req.concentration
        ));
    }
    if !req.target_spin.is_finite() || !(0.005..=0.15).contains(&req.target_spin) {
        return Err(format!(
            "target_spin must be finite in [0.005, 0.15], got {}",
            req.target_spin
        ));
    }
    if !(1..=28).contains(&req.n_subhalos) {
        return Err(format!(
            "n_subhalos must be in [1, 28], got {}",
            req.n_subhalos
        ));
    }
    if !(300..=3600).contains(&req.n_particles) {
        return Err(format!(
            "n_particles must be in [300, 3600], got {}",
            req.n_particles
        ));
    }
    if !req.fof_linking_length.is_finite() || !(0.12..=0.50).contains(&req.fof_linking_length) {
        return Err(format!(
            "fof_linking_length must be finite in [0.12, 0.50], got {}",
            req.fof_linking_length
        ));
    }
    if !req.fof_fraction.is_finite() || !(0.25..=0.92).contains(&req.fof_fraction) {
        return Err(format!(
            "fof_fraction must be finite in [0.25, 0.92], got {}",
            req.fof_fraction
        ));
    }
    let max_min_halo = (req.n_particles / 10).max(8);
    if req.min_halo_particles < 8 || req.min_halo_particles > max_min_halo {
        return Err(format!(
            "min_halo_particles must be in [8, {max_min_halo}], got {}",
            req.min_halo_particles
        ));
    }
    if !req.unbound_threshold.is_finite() || !(0.15..=0.85).contains(&req.unbound_threshold) {
        return Err(format!(
            "unbound_threshold must be finite in [0.15, 0.85], got {}",
            req.unbound_threshold
        ));
    }
    if !req.h0.is_finite() || !(0.50..=0.90).contains(&req.h0) {
        return Err(format!(
            "h0 must be finite in [0.50, 0.90], got {}",
            req.h0
        ));
    }
    if !req.omega_m.is_finite() || !(0.05..=0.95).contains(&req.omega_m) {
        return Err(format!(
            "omega_m must be finite in [0.05, 0.95], got {}",
            req.omega_m
        ));
    }
    if !req.omega_l.is_finite() || !(0.0..=0.95).contains(&req.omega_l) {
        return Err(format!(
            "omega_l must be finite in [0.0, 0.95], got {}",
            req.omega_l
        ));
    }
    if !(12..=48).contains(&req.mah_snapshots) {
        return Err(format!(
            "mah_snapshots must be in [12, 48], got {}",
            req.mah_snapshots
        ));
    }
    if req.seed == 0 {
        return Err("seed must be >= 1".to_string());
    }
    Ok(())
}

fn summarize_uploaded_rows(rows: &[Value], host_mass: f64) -> Option<Value> {
    if rows.is_empty() {
        return None;
    }
    let mut masses = Vec::new();
    let mut subhalo_count = 0usize;
    for row in rows {
        let Some(obj) = row.as_object() else {
            continue;
        };
        let is_sub = obj
            .get("is_subhalo")
            .map(|v| {
                v.as_bool().unwrap_or_else(|| {
                    v.as_str()
                        .is_some_and(|s| matches!(s.trim().to_ascii_lowercase().as_str(), "true" | "1" | "yes"))
                })
            })
            .unwrap_or(true);
        if is_sub {
            subhalo_count += 1;
        }
        let m = obj
            .get("m_vir_msun")
            .and_then(Value::as_f64)
            .or_else(|| obj.get("m_sub").and_then(Value::as_f64))
            .or_else(|| {
                obj.get("log_m_vir")
                    .and_then(Value::as_f64)
                    .map(|lm| 10f64.powf(lm))
            });
        if let Some(mv) = m.filter(|v| v.is_finite() && *v > 0.0) {
            masses.push(mv);
        }
    }
    let max_m = masses.iter().copied().fold(0.0_f64, f64::max);
    let min_m = if masses.is_empty() {
        0.0
    } else {
        masses.iter().copied().fold(f64::INFINITY, f64::min)
    };
    Some(json!({
        "uploaded_rows_count": rows.len(),
        "uploaded_subhalo_rows": subhalo_count,
        "uploaded_mass_rows": masses.len(),
        "max_mass_msun": if max_m > 0.0 { Value::from(max_m) } else { Value::Null },
        "min_mass_msun": if min_m > 0.0 && min_m.is_finite() { Value::from(min_m) } else { Value::Null },
        "host_mass_msun": host_mass,
    }))
}

fn stage_temp_upload(filename: &str, bytes: &[u8]) -> Result<(TempUploadGuard, PathBuf), String> {
    let seq = TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "halosight-rockstar-{}-{seq}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to allocate upload staging directory: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    let file_path = dir.join(filename);
    std::fs::write(&file_path, bytes)
        .map_err(|e| format!("Failed to stage uploaded file: {e}"))?;
    Ok((TempUploadGuard { dir }, file_path))
}

async fn run_upstream_rockstar_worker(state: &AppState, stdin_payload: &Value) -> Result<Value, String> {
    let script = script_candidates("upstream_rockstar_worker.py")
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Could not locate scripts/upstream_rockstar_worker.py.".to_string())?;
    let (python, group) = state
        .envs
        .toolkit_python("rockstar", resolve_python_executable);

    let mut cmd = Command::new(&python);
    cmd.arg(&script)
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
    envs::isolate_managed_python(&mut cmd, group);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn ROCKSTAR upstream worker: {e}"))?;

    if let Some(mut stdin) = child.stdin.take() {
        let bytes = serde_json::to_vec(stdin_payload)
            .map_err(|e| format!("Failed to serialize ROCKSTAR worker payload: {e}"))?;
        let _ = stdin.write_all(&bytes).await;
        let _ = stdin.shutdown().await;
    }

    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Worker stdout unavailable.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Worker stderr unavailable.".to_string())?;

    let read_future = async move {
        let mut out_buf = Vec::new();
        let mut err_buf = Vec::new();
        let mut out_reader = stdout.take((MAX_WORKER_STDOUT_BYTES + 1) as u64);
        let mut err_reader = stderr.take(16 * 1024);
        let (out_res, _err_res) = tokio::join!(
            out_reader.read_to_end(&mut out_buf),
            err_reader.read_to_end(&mut err_buf),
        );
        let status = child.wait().await;
        (out_res, out_buf, status)
    };

    let (out_res, out_buf, status) =
        tokio::time::timeout(Duration::from_secs(UPSTREAM_WORKER_TIMEOUT_SECS), read_future)
            .await
            .map_err(|_| {
                format!("ROCKSTAR upstream worker timed out after {UPSTREAM_WORKER_TIMEOUT_SECS}s.")
            })?;

    out_res.map_err(|e| format!("Failed reading worker stdout: {e}"))?;
    if out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err("ROCKSTAR upstream worker output exceeded 4 MiB safety limit.".to_string());
    }
    let exit_ok = status.map(|s| s.success()).unwrap_or(false);
    if !exit_ok {
        return Err("ROCKSTAR upstream worker exited with non-zero status.".to_string());
    }
    serde_json::from_slice(&out_buf).map_err(|e| format!("Invalid worker JSON output: {e}"))
}

fn effective_rockstar_mode(state: &AppState) -> BackendExecutionMode {
    match state.backends.mode_for("rockstar") {
        BackendExecutionMode::Auto => state.backends.mode_for("ytree"),
        other => other,
    }
}

/// `POST /api/toolkits/rockstar/run` — execute 6D ROCKSTAR FOF + Consistent-Trees MAH
/// (honoring `/api/backends/mode` and optional `prefer_upstream` / `uploaded_rows`).
pub async fn rockstar_toolkit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Response {
    let Some(obj) = raw.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let prefer_upstream = obj
        .get("prefer_upstream")
        .and_then(Value::as_bool)
        .unwrap_or(false);
    let uploaded_rows: Vec<Value> = obj
        .get("uploaded_rows")
        .and_then(Value::as_array)
        .map(|arr| arr.iter().take(500).cloned().collect())
        .unwrap_or_default();

    let req: RockstarToolkitRequest = match serde_json::from_value(raw) {
        Ok(r) => r,
        Err(e) => return bad_request(format!("Invalid ROCKSTAR request payload: {e}")),
    };
    if let Err(msg) = validate_rockstar_request(&req) {
        return bad_request(msg);
    }

    let mode = effective_rockstar_mode(&state);
    if mode == BackendExecutionMode::Upstream {
        let (python_exe, managed_group) = state
            .envs
            .toolkit_python("rockstar", resolve_python_executable);
        let status =
            detect_local_engine_status_for_python_async(&python_exe, managed_group.is_some(), false)
                .await;
        if !status.external_bridge_ready {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error": "Backend execution mode for rockstar is set to 'upstream', but neither rockstar binary nor managed 'cgm' packages (ytree, pynbody) are installed. Install the 'cgm' environment or switch mode to 'auto' or 'preview'."
                })),
            )
                .into_response();
        }
    }

    let req_for_core = req.clone();
    let res = match tokio::task::spawn_blocking(move || run_rockstar_toolkit(&req_for_core)).await {
        Ok(r) => r,
        Err(e) => {
            return internal_error(format!("ROCKSTAR toolkit worker failed: {e}"));
        }
    };

    let host_mass = res.host_halo.m_vir_msun;
    let mut payload = match serde_json::to_value(&res) {
        Ok(v) => v,
        Err(e) => return internal_error(format!("Failed to serialize ROCKSTAR response: {e}")),
    };

    if let Some(obj_mut) = payload.as_object_mut() {
        if let Some(u_sum) = summarize_uploaded_rows(&uploaded_rows, host_mass) {
            obj_mut.insert("uploaded_summary".to_string(), u_sum);
        }

        let should_try_upstream = mode != BackendExecutionMode::Preview
            && (mode == BackendExecutionMode::Upstream || prefer_upstream);
        let mut engine_used = "builtin_rust";
        if should_try_upstream {
            let worker_in = json!({
                "params": serde_json::to_value(&res.params).unwrap_or_else(|_| json!({})),
                "uploaded_rows": uploaded_rows,
            });
            match run_upstream_rockstar_worker(&state, &worker_in).await {
                Ok(up) if up.get("engine_mode").and_then(Value::as_str) == Some("upstream") => {
                    engine_used = "upstream";
                    obj_mut.insert("upstream_result".to_string(), up);
                }
                Ok(up) if mode == BackendExecutionMode::Upstream => {
                    let err_msg = up
                        .get("error")
                        .and_then(Value::as_str)
                        .unwrap_or("ROCKSTAR upstream execution failed in managed cgm environment.");
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": err_msg })))
                        .into_response();
                }
                Err(err_msg) if mode == BackendExecutionMode::Upstream => {
                    return (StatusCode::SERVICE_UNAVAILABLE, Json(json!({ "error": err_msg })))
                        .into_response();
                }
                _ => {}
            }
        }
        obj_mut.insert("engine_used".to_string(), Value::String(engine_used.to_string()));
    }

    (StatusCode::OK, Json(payload)).into_response()
}

/// `POST /api/toolkits/rockstar/upstream` — run real upstream halo/merger-tree analysis
/// in the isolated `cgm` managed uv environment (`ytree` / `pynbody`) or local `rockstar`.
pub async fn rockstar_toolkit_upstream_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "toolkit": "rockstar",
                "engine_mode": "analytical_preview",
                "upstream_available": false,
                "env_group": "cgm",
                "error": "Request body must be a JSON object."
            })),
        )
            .into_response();
    };

    let params = obj.get("params").cloned().unwrap_or_else(|| json!({}));
    let uploaded_rows = obj
        .get("uploaded_rows")
        .cloned()
        .unwrap_or_else(|| json!([]));

    let mut _guard: Option<TempUploadGuard> = None;
    let mut staged_path: Option<String> = None;
    let mut clean_filename: Option<String> = None;

    if let (Some(fname_raw), Some(b64)) = (
        obj.get("filename").and_then(Value::as_str),
        obj.get("content_base64").and_then(Value::as_str),
    ) {
        let fname = match sanitize_upload_filename(fname_raw) {
            Ok(f) => f,
            Err(msg) => return bad_request(msg),
        };
        let bytes = match decode_base64_bounded(b64, MAX_UPLOAD_DECODED_BYTES) {
            Ok(b) => b,
            Err(msg) => return bad_request(msg),
        };
        let (guard, path) = match stage_temp_upload(&fname, &bytes) {
            Ok(s) => s,
            Err(msg) => return internal_error(msg),
        };
        staged_path = Some(path.to_string_lossy().into_owned());
        clean_filename = Some(fname);
        _guard = Some(guard);
    }

    let worker_in = json!({
        "params": params,
        "uploaded_rows": uploaded_rows,
        "file_path": staged_path,
        "filename": clean_filename,
    });

    match run_upstream_rockstar_worker(&state, &worker_in).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(msg) => (
            StatusCode::OK,
            Json(json!({
                "ok": false,
                "toolkit": "rockstar",
                "engine_mode": "analytical_preview",
                "upstream_available": false,
                "env_group": "cgm",
                "package": null,
                "version": null,
                "packages": [],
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

    #[tokio::test]
    async fn api_toolkits_rockstar_run_and_status_succeed() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-rockstar-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let payload = serde_json::json!({
            "title": "Integration Test MW Halo",
            "log_host_mass": 12.1,
            "redshift": 0.1,
            "concentration": 10.0,
            "target_spin": 0.04,
            "n_subhalos": 10,
            "n_particles": 1200,
            "fof_linking_length": 0.28,
            "fof_fraction": 0.70,
            "min_halo_particles": 14,
            "mass_definition": "m200c",
            "include_major_merger": true
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["host_halo"]["m_vir_msun"].as_f64().unwrap() > 1e11);
        assert!(val["total_halos_found"].as_u64().unwrap() >= 1);
        assert!(val["rockstar_cfg"]
            .as_str()
            .unwrap()
            .contains("MASS_DEFINITION = \"200c\""));
        assert!(val["run_rockstar_sh"]
            .as_str()
            .unwrap()
            .contains("do_merger_tree.pl"));
        assert!(val["analysis_python"]
            .as_str()
            .unwrap()
            .contains("import ytree"));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Behroozi2013ApJ...762..109B"));
        assert!(val["bridge"].get("rockstar_binary_path").is_none());
        assert!(val["bridge"].get("consistent_trees_path").is_none());

        // High-redshift z = 7.8 must succeed without panicking
        let highz_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "redshift": 7.8, "n_particles": 400 }).to_string(),
            ))
            .unwrap();
        let highz_resp = app.clone().oneshot(highz_req).await.unwrap();
        assert_eq!(highz_resp.status(), StatusCode::OK);

        // GET /api/toolkits/rockstar/status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rockstar/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["env_group"], "cgm");
        assert!(status_val.get("rockstar_binary_path").is_none());
        assert!(status_val.get("consistent_trees_path").is_none());
        assert!(status_val.get("python_executable").is_none());
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("rockstar"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn rockstar_status_probe_enforces_subprocess_timeout() {
        let start = std::time::Instant::now();
        let res = super::probe_python_with_timeout::<super::PyProbeOutput>(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none(), "hung subprocess must time out cleanly");
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < std::time::Duration::from_secs(30));
    }

    #[tokio::test]
    async fn rockstar_run_rejects_out_of_range_numeric_inputs_with_400() {
        let tmp = crate::test_temp::unique_test_dir("rockstar-validation");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let invalid_payloads = [
            serde_json::json!({ "n_subhalos": 0 }),
            serde_json::json!({ "n_subhalos": 29 }),
            serde_json::json!({ "seed": 0 }),
            serde_json::json!({ "n_particles": 250 }),
            serde_json::json!({ "n_particles": 5000 }),
            serde_json::json!({ "log_host_mass": 8.2 }),
            serde_json::json!({ "log_host_mass": 16.2 }),
            serde_json::json!({ "redshift": -0.1 }),
            serde_json::json!({ "redshift": 8.5 }),
            serde_json::json!({ "min_halo_particles": 7 }),
            serde_json::json!({ "fof_linking_length": 0.05 }),
            serde_json::json!({ "fof_fraction": 0.99 }),
        ];

        for payload in invalid_payloads {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/rockstar/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 Bad Request for {payload}"
            );
        }

        // Uploaded rows are summarized rather than silently dropped
        let with_rows = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "uploaded_rows": [
                        { "id": 0, "is_subhalo": false, "m_vir_msun": 1.2e12 },
                        { "id": 1, "is_subhalo": true, "m_vir_msun": 4.0e10 }
                    ]
                })
                .to_string(),
            ))
            .unwrap();
        let resp_rows = app.oneshot(with_rows).await.unwrap();
        assert_eq!(resp_rows.status(), StatusCode::OK);
        let bytes = resp_rows.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["uploaded_summary"]["uploaded_rows_count"], 2);
        assert_eq!(val["uploaded_summary"]["uploaded_subhalo_rows"], 1);
    }

    #[tokio::test]
    async fn rockstar_upstream_validates_payload_and_respects_backend_mode() {
        let tmp = crate::test_temp::unique_test_dir("rockstar-upstream-mode");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Non-object payload -> 400 analytical_preview
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1,2,3]"))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        let bad_val: serde_json::Value =
            serde_json::from_slice(&bad_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(bad_val["ok"], false);
        assert_eq!(bad_val["engine_mode"], "analytical_preview");

        // Valid upstream call returns honest JSON
        let up_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/rockstar/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "params": { "log_host_mass": 12.1, "redshift": 0.0 },
                    "uploaded_rows": [{ "id": 1, "is_subhalo": true, "m_vir_msun": 3e10 }]
                })
                .to_string(),
            ))
            .unwrap();
        let up_resp = app.oneshot(up_req).await.unwrap();
        assert_eq!(up_resp.status(), StatusCode::OK);
        let up_val: serde_json::Value =
            serde_json::from_slice(&up_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(matches!(
            up_val["engine_mode"].as_str(),
            Some("upstream" | "analytical_preview")
        ));
        assert_eq!(up_val["env_group"], "cgm");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn rockstar_status_uses_managed_cgm_env_and_supports_refresh_and_upstream_mode_gate() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return;
        }

        let tmp = crate::test_temp::unique_test_dir("rockstar-cgm-env");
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
            "#!/bin/sh\necho '{\"ytree\":\"3.3.1\",\"halotools\":null,\"pynbody\":\"2.8.0\"}'\n",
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

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/rockstar/status?refresh=1")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_val: serde_json::Value = serde_json::from_slice(
            &status_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(status_val["ytree_available"], true);
        assert_eq!(status_val["ytree_version"], "3.3.1");
        assert_eq!(status_val["pynbody_available"], true);
        assert_eq!(status_val["pynbody_version"], "2.8.0");
        assert_eq!(status_val["external_bridge_ready"], true);
        assert_eq!(status_val["env_group"], "cgm");

        // Update fake interpreter output; cached status returns 3.3.1, ?refresh=1 returns 3.4.0
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"ytree\":\"3.4.0\",\"halotools\":null,\"pynbody\":\"2.8.0\"}'\n",
        )
        .unwrap();

        let cached_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/rockstar/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let cached_val: serde_json::Value = serde_json::from_slice(
            &cached_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(cached_val["ytree_version"], "3.3.1");

        let refreshed_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/rockstar/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let refreshed_val: serde_json::Value = serde_json::from_slice(
            &refreshed_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(refreshed_val["ytree_version"], "3.4.0");
    }
}
