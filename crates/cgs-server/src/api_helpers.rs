//! Shared HTTP response builders, path/script utilities, and bounded Python probe helpers
//! used across `cgs-server` API modules.

use crate::pyneb_toolkit_api::{run_bounded_command, TOOLKIT_PROBE_MAX_STDOUT_BYTES};
use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::de::DeserializeOwned;
use std::path::{Path, PathBuf};
use std::time::Duration;

/// Build a JSON error response `{ "error": msg }` with the given HTTP status code.
pub fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": msg.into() }))).into_response()
}

/// Build an HTTP `400 Bad Request` JSON error response `{ "error": msg }`.
pub fn bad_request(msg: impl Into<String>) -> Response {
    json_error(StatusCode::BAD_REQUEST, msg)
}

/// Build an HTTP `500 Internal Server Error` JSON error response `{ "error": msg }`.
pub fn internal_error(msg: impl Into<String>) -> Response {
    json_error(StatusCode::INTERNAL_SERVER_ERROR, msg)
}

/// Return a sanitized basename label for a filesystem path so API error messages never leak
/// full host directory trees.
pub fn sanitized_file_label(path: &Path) -> String {
    path.file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("file")
        .to_string()
}

/// Places a bundled `scripts/<name>` may live, in order: `CGS_SCRIPTS_DIR` (set by the desktop app
/// and the container images), then cwd- and source-relative `scripts/` for dev runs.
pub fn script_candidates(name: &str) -> Vec<PathBuf> {
    script_candidates_in(std::env::var_os("CGS_SCRIPTS_DIR"), name)
}

fn script_candidates_in(scripts_dir: Option<std::ffi::OsString>, name: &str) -> Vec<PathBuf> {
    let dirs = [
        PathBuf::from("scripts"),
        PathBuf::from("../scripts"),
        PathBuf::from("../../scripts"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts"),
    ];
    scripts_dir
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .chain(dirs)
        .map(|d| d.join(name))
        .collect()
}

/// Locate the bundled `scripts/tng_catalog_bridge.py` helper script from `CGS_CATALOG_BRIDGE`
/// or standard relative/manifest-relative locations.
pub fn locate_catalog_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_CATALOG_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = script_candidates("tng_catalog_bridge.py");
    candidates.into_iter().find(|c| c.is_file())
}

/// Execute a read-only local Python probe command with a strict wall-clock timeout and bounded
/// stdout capture, returning raw stdout bytes iff the process succeeds without truncation.
pub async fn probe_python_stdout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<Vec<u8>> {
    let output = run_bounded_command(program, args, timeout, TOOLKIT_PROBE_MAX_STDOUT_BYTES, 0)
        .await
        .ok()?;
    if output.stdout_truncated || !output.status.success() {
        return None;
    }
    Some(output.stdout)
}

/// Execute a read-only local Python probe command with a strict wall-clock timeout and parse
/// its stdout as JSON into `T`.
pub async fn probe_python_with_timeout<T: DeserializeOwned>(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<T> {
    let stdout = probe_python_stdout(program, args, timeout).await?;
    serde_json::from_slice::<T>(&stdout).ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use http_body_util::BodyExt;
    use serde::Deserialize;

    async fn response_json(resp: Response) -> (StatusCode, serde_json::Value) {
        let status = resp.status();
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        (status, body)
    }

    #[tokio::test]
    async fn error_builders_emit_expected_status_and_json() {
        let (st, body) = response_json(bad_request("invalid field")).await;
        assert_eq!(st, StatusCode::BAD_REQUEST);
        assert_eq!(body["error"], "invalid field");

        let (st, body) = response_json(internal_error("worker panicked")).await;
        assert_eq!(st, StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(body["error"], "worker panicked");

        let (st, body) = response_json(json_error(StatusCode::CONFLICT, "already exists")).await;
        assert_eq!(st, StatusCode::CONFLICT);
        assert_eq!(body["error"], "already exists");
    }

    #[test]
    fn sanitized_file_label_strips_directory_components() {
        assert_eq!(
            sanitized_file_label(Path::new("/secret/home/user/snapshot_099.hdf5")),
            "snapshot_099.hdf5"
        );
        assert_eq!(sanitized_file_label(Path::new("catalog.csv")), "catalog.csv");
        assert_eq!(sanitized_file_label(Path::new("")), "file");
        assert_eq!(sanitized_file_label(Path::new("/")), "file");
    }

    #[test]
    fn script_candidates_put_the_scripts_dir_first_and_ignore_an_empty_one() {
        let c = script_candidates_in(Some("/opt/hs/scripts".into()), "w.py");
        assert_eq!(c[0], PathBuf::from("/opt/hs/scripts/w.py"));
        assert_eq!(c[1], PathBuf::from("scripts/w.py"));
        assert_eq!(c.len(), 5);
        let none = script_candidates_in(Some("".into()), "w.py");
        assert_eq!(none, script_candidates_in(None, "w.py"));
        assert_eq!(none[0], PathBuf::from("scripts/w.py"));
        assert!(none.iter().all(|p| p.ends_with("w.py")));
    }

    #[test]
    fn locate_catalog_bridge_script_returns_valid_file_if_present() {
        if let Some(path) = locate_catalog_bridge_script() {
            assert!(path.is_file());
            assert_eq!(
                path.file_name().and_then(|s| s.to_str()),
                Some("tng_catalog_bridge.py")
            );
        }
    }

    #[derive(Debug, Deserialize, PartialEq)]
    struct ProbeEcho {
        ok: bool,
    }

    #[tokio::test]
    async fn probe_python_with_timeout_handles_json_and_timeout() {
        let start = std::time::Instant::now();
        let timed_out: Option<ProbeEcho> = probe_python_with_timeout(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            Duration::from_millis(120),
        )
        .await;
        assert!(timed_out.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < Duration::from_secs(30));

        let missing: Option<ProbeEcho> = probe_python_with_timeout(
            "definitely-nonexistent-cgs-binary-xyz",
            &[],
            Duration::from_millis(200),
        )
        .await;
        assert!(missing.is_none());
    }
}

pub mod cosmo_igm_upstream {

    use crate::AppState;
    use axum::http::StatusCode;
    use axum::response::{IntoResponse, Response};
    use axum::Json;
    use serde::Deserialize;
    use serde_json::{json, Value};
    use std::collections::HashMap;
    use std::path::PathBuf;
    use std::process::Stdio;
    use std::time::Duration;
    use tokio::io::AsyncWriteExt;

    const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
    // Cold import of yt, statmorph or jax from a network filesystem takes over 60 s on first use.
    const WORKER_TIMEOUT: Duration = Duration::from_secs(180);
    const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;

    #[derive(Debug, Clone)]
    pub struct ManagedPackageProbe {
        pub env_group: Option<&'static str>,
        pub python_available: bool,
        pub python_version: Option<String>,
        pub packages: HashMap<String, Option<String>>,
    }

    #[derive(Debug, Deserialize)]
    struct RawProbeOutput {
        python_version: Option<String>,
        packages: HashMap<String, Option<String>>,
    }

    /// Pass Python's `-I` (isolated mode) only when running inside a HaloSight-managed `uv`
    /// virtualenv (`managed_group.is_some()`). When falling back to the host interpreter
    /// (`managed_group.is_none()`), omit `-I` so user site-packages (`pip install --user`,
    /// common on shared/HPC clusters) remain discoverable — matching `envs::isolate_managed_python`,
    /// `backends_api`, and `trident_yt_api::detect_local_engine_status_for_python_async`.
    fn python_isolation_args(managed_group: Option<&str>) -> &'static [&'static str] {
        if managed_group.is_some() {
            &["-I"]
        } else {
            &[]
        }
    }

    /// Probe a set of Python packages inside the toolkit's managed `uv` environment (or the
    /// fallback server interpreter when no managed env is installed yet). Never exposes host paths.
    pub async fn probe_managed_packages(
        state: &AppState,
        toolkit_id: &str,
        package_names: &[&str],
    ) -> ManagedPackageProbe {
        let env_group = crate::envs::group_for_toolkit(toolkit_id);
        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let names_json = serde_json::to_string(package_names).unwrap_or_else(|_| "[]".to_string());
        let probe_code = format!(
            r#"import importlib.metadata as md, importlib.util as iu, json, sys
names = {names_json}
out = {{}}
for name in names:
    if iu.find_spec(name) is None:
        out[name] = None
        continue
    try:
        out[name] = md.version(name)
    except Exception:
        out[name] = "installed"
ver = f"{{sys.version_info.major}}.{{sys.version_info.minor}}.{{sys.version_info.micro}}"
print(json.dumps({{"python_version": ver, "packages": out}}))"#
        );

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .args(["-c", &probe_code])
            .stdin(Stdio::null())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);

        let parsed: Option<RawProbeOutput> = match tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await
        {
            Ok(Ok(out)) if out.status.success() => serde_json::from_slice(&out.stdout).ok(),
            _ => None,
        };

        match parsed {
            Some(raw) => {
                let safe_ver = raw
                    .python_version
                    .filter(|v| !v.contains('/') && !v.contains('\\'));
                ManagedPackageProbe {
                    env_group,
                    python_available: true,
                    python_version: safe_ver,
                    packages: raw.packages,
                }
            }
            None => ManagedPackageProbe {
                env_group,
                python_available: false,
                python_version: None,
                packages: package_names
                    .iter()
                    .map(|n| ((*n).to_string(), None))
                    .collect(),
            },
        }
    }

    fn locate_worker_script() -> Result<PathBuf, String> {
        if let Ok(override_path) = std::env::var("CGS_UPSTREAM_COSMO_IGM_WORKER") {
            let p = PathBuf::from(override_path);
            if p.is_file() {
                return Ok(p);
            }
        }
        for candidate in crate::api_helpers::script_candidates("upstream_cosmo_igm_worker.py") {
            if candidate.is_file() {
                return Ok(candidate);
            }
        }
        Err(
            "Could not locate scripts/upstream_cosmo_igm_worker.py; set CGS_UPSTREAM_COSMO_IGM_WORKER"
                .to_string(),
        )
    }

    /// Execute the real upstream Python worker for one of the Wave 3a toolkits,
    /// returning `(StatusCode, serde_json::Value)` for callers that inspect or merge the JSON.
    pub async fn run_upstream_cosmo_igm_worker_value(
        state: &AppState,
        toolkit_id: &str,
        payload: Value,
    ) -> (StatusCode, Value) {
        if !payload.is_object() {
            return (
                StatusCode::BAD_REQUEST,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream request body must be a JSON object"
                }),
            );
        }

        let script = match locate_worker_script() {
            Ok(p) => p,
            Err(msg) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": msg
                    }),
                );
            }
        };

        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .arg(&script)
            .args(["--toolkit", toolkit_id])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": format!("Failed to spawn upstream worker for {toolkit_id}: {e}")
                    }),
                );
            }
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        let stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdin_bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());

        let io_fut = async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(&stdin_bytes).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        };

        let (status, out_buf, out_truncated, err_buf) =
            match tokio::time::timeout(WORKER_TIMEOUT, io_fut).await {
                Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                    pg_guard.disarm();
                    (status, out_buf, out_truncated, err_buf)
                }
                Ok((Err(e), _, _, _)) => {
                    pg_guard.disarm();
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream worker I/O error: {e}")
                        }),
                    );
                }
                Err(_) => {
                    pg_guard.kill_now();
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    pg_guard.disarm();
                    return (
                        StatusCode::GATEWAY_TIMEOUT,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream {toolkit_id} worker timed out after {}s", WORKER_TIMEOUT.as_secs())
                        }),
                    );
                }
            };

        if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
            return (
                StatusCode::BAD_GATEWAY,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker output exceeded 8 MiB limit"
                }),
            );
        }

        let output = std::process::Output {
            status,
            stdout: out_buf,
            stderr: err_buf,
        };
        let parsed: Option<Value> = serde_json::from_slice(&output.stdout).ok();
        if output.status.success() {
            if let Some(mut val) = parsed {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert(
                        "env_group".to_string(),
                        match crate::envs::group_for_toolkit(toolkit_id) {
                            Some(g) => Value::String(g.to_string()),
                            None => Value::Null,
                        },
                    );
                }
                return (StatusCode::OK, val);
            }
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker returned malformed JSON"
                }),
            );
        }

        if let Some(val) = parsed {
            return (StatusCode::BAD_REQUEST, val);
        }

        let stderr_tail = String::from_utf8_lossy(&output.stderr);
        let sanitized_stderr = sanitize_worker_stderr(&stderr_tail);
        let err_msg = if sanitized_stderr.is_empty() {
            format!("Upstream {toolkit_id} package is not installed in the managed environment")
        } else {
            format!("Upstream {toolkit_id} worker failed: {sanitized_stderr}")
        };
        (
            StatusCode::BAD_REQUEST,
            json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": err_msg
            }),
        )
    }

    /// Resolve whether a toolkit `/run` request should attempt direct upstream Python execution.
    pub fn prefer_upstream_from_request(
        backend_pref: crate::backends_api::BackendExecutionMode,
        raw: &Value,
    ) -> bool {
        use crate::backends_api::BackendExecutionMode;
        match backend_pref {
            BackendExecutionMode::Preview => false,
            BackendExecutionMode::Upstream => true,
            BackendExecutionMode::Auto => {
                raw.get("prefer_upstream")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false)
                    || raw.get("engine_mode").and_then(|v| v.as_str()).is_some_and(|s| {
                        let m = s.trim();
                        m.eq_ignore_ascii_case("upstream")
                            || m.eq_ignore_ascii_case("external_bridge")
                    })
            }
        }
    }

    /// Execute any allowlisted HaloSight Python upstream worker script in the toolkit's
    /// uv-managed environment (`state.envs.toolkit_python`), returning `(StatusCode, Value)`
    /// with `env_group` provenance attached.
    pub async fn run_managed_python_worker_value(
        state: &AppState,
        toolkit_id: &str,
        script_name: &str,
        extra_args: &[&str],
        payload: Value,
    ) -> (StatusCode, Value) {
        let out =
            run_managed_python_worker_inner(state, toolkit_id, script_name, extra_args, payload)
                .await;
        let ok = out.0 == StatusCode::OK && out.1.get("ok").and_then(Value::as_bool) != Some(false);
        if !ok {
            let why = out.1.get("error").and_then(Value::as_str).unwrap_or("upstream worker failed");
            crate::provenance::note_upstream_failure(why);
        }
        out
    }

    async fn run_managed_python_worker_inner(
        state: &AppState,
        toolkit_id: &str,
        script_name: &str,
        extra_args: &[&str],
        payload: Value,
    ) -> (StatusCode, Value) {
        if !payload.is_object() {
            return (
                StatusCode::BAD_REQUEST,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream request body must be a JSON object"
                }),
            );
        }

        let script = crate::api_helpers::script_candidates(script_name)
            .into_iter()
            .find(|p| p.is_file());
        let Some(script) = script else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": format!("Could not locate scripts/{script_name}")
                }),
            );
        };

        let (python_exe, managed_group) = state
            .envs
            .toolkit_python(toolkit_id, crate::resolve_python_executable);

        let mut cmd = tokio::process::Command::new(&python_exe);
        cmd.args(python_isolation_args(managed_group))
            .arg(&script)
            .args(extra_args)
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .kill_on_drop(true);
        crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
        crate::envs::isolate_managed_python(&mut cmd, managed_group);
        crate::security::prepare_isolated_subprocess(&mut cmd);

        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    json!({
                        "ok": false,
                        "toolkit": toolkit_id,
                        "engine_mode": "analytical_preview",
                        "error": format!("Failed to spawn upstream worker for {toolkit_id}: {e}")
                    }),
                );
            }
        };
        let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

        let stdin_pipe = child.stdin.take();
        let stdout_pipe = child.stdout.take();
        let stderr_pipe = child.stderr.take();
        let stdin_bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());

        let io_fut = async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(&stdin_bytes).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        };

        let (status, out_buf, out_truncated, err_buf) =
            match tokio::time::timeout(WORKER_TIMEOUT, io_fut).await {
                Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                    pg_guard.disarm();
                    (status, out_buf, out_truncated, err_buf)
                }
                Ok((Err(e), _, _, _)) => {
                    pg_guard.disarm();
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream worker I/O error: {e}")
                        }),
                    );
                }
                Err(_) => {
                    pg_guard.kill_now();
                    let _ = child.start_kill();
                    let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                    pg_guard.disarm();
                    return (
                        StatusCode::GATEWAY_TIMEOUT,
                        json!({
                            "ok": false,
                            "toolkit": toolkit_id,
                            "engine_mode": "analytical_preview",
                            "error": format!("Upstream {toolkit_id} worker timed out after {}s", WORKER_TIMEOUT.as_secs())
                        }),
                    );
                }
            };

        if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
            return (
                StatusCode::BAD_GATEWAY,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker output exceeded 8 MiB limit"
                }),
            );
        }

        let parsed: Option<Value> = serde_json::from_slice(&out_buf).ok().or_else(|| {
            let text = String::from_utf8_lossy(&out_buf);
            text.lines()
                .rev()
                .find(|l| !l.trim().is_empty())
                .and_then(|last| serde_json::from_str::<Value>(last.trim()).ok())
        });

        if status.success() {
            if let Some(mut val) = parsed {
                if let Some(obj) = val.as_object_mut() {
                    obj.insert(
                        "env_group".to_string(),
                        match managed_group.or_else(|| crate::envs::group_for_toolkit(toolkit_id)) {
                            Some(g) => Value::String(g.to_string()),
                            None => Value::Null,
                        },
                    );
                }
                return (StatusCode::OK, val);
            }
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": "Upstream worker returned malformed JSON"
                }),
            );
        }

        if let Some(val) = parsed {
            return (StatusCode::BAD_REQUEST, val);
        }

        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let sanitized_stderr = sanitize_worker_stderr(&stderr_tail);
        let err_msg = if sanitized_stderr.is_empty() {
            format!("Upstream {toolkit_id} package is not installed in the managed environment")
        } else {
            format!("Upstream {toolkit_id} worker failed: {sanitized_stderr}")
        };
        (
            StatusCode::BAD_REQUEST,
            json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": err_msg
            }),
        )
    }

    /// Sanitize Python worker stderr so raw host filesystem paths from tracebacks
    /// are never returned in HTTP error payloads.
    pub(crate) fn sanitize_worker_stderr(raw: &str) -> String {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return String::new();
        }
        // If stderr is a Python traceback, keep only the final exception line (skipping File "..." frames).
        let candidate = if trimmed.contains("Traceback (most recent call last):") {
            trimmed
                .lines()
                .rev()
                .find(|l| !l.trim().is_empty() && !l.trim_start().starts_with("File "))
                .unwrap_or(trimmed)
                .trim()
        } else {
            trimmed
        };
        let mut out = String::with_capacity(candidate.len().min(400));
        let mut i = 0;
        let bytes = candidate.as_bytes();
        while i < bytes.len() && out.chars().count() < 400 {
            let ch = candidate[i..].chars().next().unwrap();
            let prev_is_delim = i == 0
                || matches!(
                    bytes[i - 1],
                    b' ' | b'\t' | b'\n' | b'"' | b'\'' | b'(' | b'=' | b':'
                );
            if prev_is_delim && ch == '/' {
                let end = candidate[i..]
                    .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ',' | ';'))
                    .map(|off| i + off)
                    .unwrap_or(candidate.len());
                let token = &candidate[i..end];
                if token.matches('/').count() >= 2 {
                    let base = token.rsplit('/').find(|s| !s.is_empty()).unwrap_or("file");
                    out.push_str(base);
                    i = end;
                    continue;
                }
            }
            if prev_is_delim
                && ch.is_ascii_alphabetic()
                && candidate[i..].get(1..3) == Some(":\\")
            {
                let end = candidate[i..]
                    .find(|c: char| c.is_whitespace() || matches!(c, '"' | '\'' | ')' | ',' | ';'))
                    .map(|off| i + off)
                    .unwrap_or(candidate.len());
                let token = &candidate[i..end];
                let base = token.rsplit('\\').find(|s| !s.is_empty()).unwrap_or("file");
                out.push_str(base);
                i = end;
                continue;
            }
            out.push(ch);
            i += ch.len_utf8();
        }
        out.chars().take(400).collect()
    }

    /// Execute the real upstream Python worker for one of the Wave 3a toolkits.
    pub async fn run_upstream_cosmo_igm_worker(
        state: &AppState,
        toolkit_id: &str,
        payload: Value,
    ) -> Response {
        let (status, val) = run_upstream_cosmo_igm_worker_value(state, toolkit_id, payload).await;
        (status, Json(val)).into_response()
    }

    /// `POST /api/toolkits/colossus/upstream`
    pub async fn colossus_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "colossus", payload).await
    }

    /// `POST /api/toolkits/halotools/upstream`
    pub async fn halotools_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "halotools", payload).await
    }

    /// `POST /api/toolkits/pyigm/upstream`
    pub async fn pyigm_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "pyigm", payload).await
    }

    /// `POST /api/toolkits/camb-class/upstream`
    pub async fn camb_class_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "camb-class", payload).await
    }

    /// `POST /api/toolkits/cigale/upstream`
    pub async fn cigale_upstream_handler(
        axum::extract::State(state): axum::extract::State<AppState>,
        Json(payload): Json<Value>,
    ) -> Response {
        run_upstream_cosmo_igm_worker(&state, "cigale", payload).await
    }

    #[cfg(test)]
    mod tests {
        use crate::{build_router, AppState};
        use axum::body::Body;
        use axum::http::{header, Request, StatusCode};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        #[tokio::test]
        async fn upstream_endpoints_reject_non_object_payloads_with_analytical_preview_mode() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-cosmo-igm-upstream-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let app = build_router(state);

            for uri in [
                "/api/toolkits/colossus/upstream",
                "/api/toolkits/halotools/upstream",
                "/api/toolkits/pyigm/upstream",
                "/api/toolkits/camb-class/upstream",
                "/api/toolkits/cigale/upstream",
            ] {
                let req = Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1,2,3]"))
                    .unwrap();
                let resp = app.clone().oneshot(req).await.unwrap();
                assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                assert_eq!(val["ok"], false);
                assert_eq!(val["engine_mode"], "analytical_preview");
            }

            // Missing-package or invalid-parameter halotools upstream call returns 400 with analytical_preview mode
            let ht_bad = Request::builder()
                .method("POST")
                .uri("/api/toolkits/halotools/upstream")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "redshift": 99.0, "omega_m": 0.31 }).to_string(),
                ))
                .unwrap();
            let ht_resp = app.clone().oneshot(ht_bad).await.unwrap();
            assert_eq!(ht_resp.status(), StatusCode::BAD_REQUEST);
            let ht_bytes = ht_resp.into_body().collect().await.unwrap().to_bytes();
            let ht_val: serde_json::Value = serde_json::from_slice(&ht_bytes).unwrap();
            assert_eq!(ht_val["ok"], false);
            assert_eq!(ht_val["engine_mode"], "analytical_preview");

            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[tokio::test]
        async fn probe_managed_packages_executes_valid_python_and_reports_version() {
            let tmp = std::env::temp_dir().join(format!(
                "cgs-probe-managed-pkgs-test-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            let _ = std::fs::create_dir_all(&tmp);
            let state = AppState::new(tmp.clone(), tmp.join("ui"));
            let probe = super::probe_managed_packages(
                &state,
                "cigale",
                &["json", "__definitely_missing_halosight_pkg__"],
            )
            .await;
            assert_eq!(probe.env_group, Some("cigale"));
            assert!(
                probe.python_available,
                "probe_managed_packages must execute valid Python without IndentationError"
            );
            let py_ver = probe
                .python_version
                .as_deref()
                .expect("python_version should be populated");
            assert!(
                py_ver.split('.').count() == 3
                    && py_ver.split('.').all(|part| part.parse::<u32>().is_ok()),
                "unexpected python_version: {py_ver}"
            );
            assert!(
                probe
                    .packages
                    .get("json")
                    .and_then(|v| v.as_deref())
                    .is_some(),
                "stdlib json module must be detected as installed"
            );
            assert!(
                probe
                    .packages
                    .get("__definitely_missing_halosight_pkg__")
                    .and_then(|v| v.as_deref())
                    .is_none(),
                "nonexistent package must probe as None"
            );
            let _ = std::fs::remove_dir_all(&tmp);
        }

        #[test]
        fn python_isolation_args_only_isolates_managed_uv_envs() {
            assert_eq!(super::python_isolation_args(Some("cgm")), &["-I"]);
            assert_eq!(super::python_isolation_args(Some("sed")), &["-I"]);
            assert!(super::python_isolation_args(None).is_empty());
        }

        #[test]
        fn sanitize_worker_stderr_strips_traceback_and_host_paths() {
            let tb = concat!(
                "Traceback (most recent call last):\n",
                "  File \"/home/alice/repos/halosight/scripts/upstream_cosmo_igm_worker.py\", line 103, in run_colossus\n",
                "    r_sp = splashback.splashbackRadius(z)\n",
                "ValueError: Either R or M must be passed in /var/tmp/cgs/run/cache.hdf5\n",
            );
            let cleaned = super::sanitize_worker_stderr(tb);
            assert!(!cleaned.contains("/home/alice"));
            assert!(!cleaned.contains("/var/tmp/cgs"));
            assert!(cleaned.contains("ValueError: Either R or M must be passed"));
            assert!(cleaned.contains("cache.hdf5"));
        }
    }
}
