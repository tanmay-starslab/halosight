//! `POST /api/backends/install` `{"id": "<backend id>"}`: install one upstream package from the
//! Backends manager into the server's Python environment and stream pip's output.
//!
//! Security:
//! - The client sends only a backend id. The pip arguments come from the server's own probe catalog
//!   (`scripts/cgs_backends_probe.py`), never from the request, and every token is validated:
//!   plain requirement names, or `git+https://` URLs on the catalog's hosts. No shell is used.
//! - A failed probe is refused, so the invented `pip install <id>` fallback entries never install.
//! - pip runs as `<probe interpreter> -m pip install --require-virtualenv --isolated ...`, so it
//!   refuses anything that is not a virtualenv and ignores `PIP_*` variables and user config.
//! - Loopback bind only, and either `CGS_AUTH_TOKEN` (checked by the server-wide middleware) or
//!   the terminal opt-in `CGS_ENABLE_LOCAL_TERMINAL=1` must be set.
//!
//! Response: `application/x-ndjson`, one `{"t":"log","line":...}` per output line, then
//! `{"t":"done","ok":bool,"code":int|null,"error":...}`. If the client disconnects, pip keeps
//! running to completion (killing it mid-write could leave the venv half-installed).

use crate::backends_api::{
    is_known_backend_id, resolve_python_executable, run_probe_uncached, BackendPackageStatus,
};
use crate::AppState;
use axum::{
    body::Body,
    extract::State,
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::Deserialize;
use serde_json::json;
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::{AsyncBufReadExt, AsyncWriteExt, BufReader};

/// Wall-clock limit for one install (source builds such as `git+https` can be slow).
const INSTALL_TIMEOUT: Duration = Duration::from_secs(20 * 60);
/// Maximum pip output forwarded to the client (pip keeps being drained past it).
const INSTALL_MAX_OUTPUT_BYTES: usize = 1024 * 1024;
/// Hosts allowed in `git+https://` requirements; the probe catalog uses only these.
const ALLOWED_GIT_HOSTS: &[&str] = &["github.com", "gitlab.lam.fr"];

#[derive(Debug, Deserialize)]
pub struct InstallRequest {
    #[serde(default)]
    pub id: String,
}

fn is_valid_requirement(token: &str) -> bool {
    if let Some(rest) = token.strip_prefix("git+https://") {
        let host = rest.split('/').next().unwrap_or("");
        let path_ok = rest
            .strip_prefix(host)
            .and_then(|s| s.strip_prefix('/'))
            .is_some_and(|p| p.contains('/') && p.split('/').all(|seg| !seg.is_empty()));
        return ALLOWED_GIT_HOSTS.contains(&host)
            && path_ok
            && !rest.contains("..")
            && rest
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || "-_./@#=+".contains(c));
    }
    token.chars().next().is_some_and(|c| c.is_ascii_alphanumeric())
        && token
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || "-_.[],<>=!~".contains(c))
}

/// Turn a catalog `install_cmd` into pip requirement arguments, or explain why it cannot be run.
pub fn pip_requirements(install_cmd: &str) -> Result<Vec<String>, String> {
    let rest = install_cmd
        .trim()
        .strip_prefix("pip install ")
        .ok_or_else(|| format!("Not a pip install: {}", install_cmd.trim()))?;
    let tokens: Vec<String> = rest.split_whitespace().map(str::to_string).collect();
    if tokens.is_empty() {
        return Err("Empty pip requirement list".to_string());
    }
    if let Some(bad) = tokens.iter().find(|t| !is_valid_requirement(t)) {
        return Err(format!("Refusing requirement {bad:?}"));
    }
    Ok(tokens)
}

fn format_binary_install_error(pkg: &BackendPackageStatus) -> String {
    let cmd = pkg.install_cmd.trim();
    if cmd.is_empty() {
        format!("{} is a binary and cannot be installed with pip.", pkg.name)
    } else if cmd.to_ascii_lowercase().starts_with("no ") {
        format!(
            "{} is a binary and cannot be installed with pip. {cmd}",
            pkg.name
        )
    } else {
        format!(
            "{} is a binary and cannot be installed with pip; install it with: {cmd}",
            pkg.name
        )
    }
}

fn format_non_pip_install_error(pkg: &BackendPackageStatus, err: &str) -> String {
    let cmd = pkg.install_cmd.trim();
    if cmd.is_empty() {
        format!(
            "{} cannot be installed with pip (no install command in catalog).",
            pkg.name
        )
    } else if cmd.to_ascii_lowercase().starts_with("no ") {
        format!("{} cannot be installed with pip. {cmd}", pkg.name)
    } else if !cmd.starts_with("pip install ") {
        format!(
            "{} cannot be installed with pip; install it with: {cmd}",
            pkg.name
        )
    } else {
        err.to_string()
    }
}

fn json_error(status: StatusCode, msg: impl Into<String>) -> Response {
    (status, Json(json!({ "error": msg.into() }))).into_response()
}

/// Build the pip command (no shell). Exposed for tests.
pub fn pip_command(python: &str, requirements: &[String]) -> tokio::process::Command {
    let mut cmd = tokio::process::Command::new(python);
    cmd.args([
        "-m",
        "pip",
        "install",
        "--require-virtualenv",
        "--isolated",
        "--no-input",
        "--disable-pip-version-check",
        "--progress-bar",
        "off",
    ])
    .args(requirements)
    .env("GIT_TERMINAL_PROMPT", "0")
    .env("PYTHONUNBUFFERED", "1")
    .stdin(Stdio::null())
    .stdout(Stdio::piped())
    .stderr(Stdio::piped());
    #[cfg(unix)]
    cmd.process_group(0);
    cmd
}

/// Run pip, sending each output line to `on_line`. Returns the exit code (None if killed).
pub async fn run_pip<F: FnMut(String)>(
    mut cmd: tokio::process::Command,
    timeout: Duration,
    mut on_line: F,
) -> Result<Option<i32>, String> {
    let mut child = cmd.spawn().map_err(|e| format!("Could not start pip: {e}"))?;
    let _pid = child.id();
    let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<String>();
    for pipe in [
        child.stdout.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
        child.stderr.take().map(|s| Box::new(s) as Box<dyn tokio::io::AsyncRead + Unpin + Send>),
    ]
    .into_iter()
    .flatten()
    {
        let tx = tx.clone();
        tokio::spawn(async move {
            // Bytes, not `lines()`: one non-UTF-8 line would end the reader and SIGPIPE pip.
            let mut lines = BufReader::new(pipe).split(b'\n');
            while let Ok(Some(raw)) = lines.next_segment().await {
                let line = String::from_utf8_lossy(&raw)
                    .trim_end_matches('\r')
                    .to_string();
                if tx.send(line).is_err() {
                    break;
                }
            }
        });
    }
    drop(tx);
    let deadline = Instant::now() + timeout;
    let mut forwarded = 0usize;
    loop {
        match tokio::time::timeout_at(deadline.into(), rx.recv()).await {
            Ok(Some(line)) => {
                if forwarded < INSTALL_MAX_OUTPUT_BYTES {
                    forwarded += line.len() + 1;
                    on_line(line);
                }
            }
            Ok(None) => break,
            Err(_) => {
                #[cfg(unix)]
                if let Some(pid) = _pid.and_then(|p| i32::try_from(p).ok()).filter(|p| *p > 1) {
                    extern "C" {
                        fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
                    }
                    // SAFETY: SIGKILL to pip's own process group (`process_group(0)` above).
                    unsafe { kill(-pid, 9) };
                }
                let _ = child.kill().await;
                return Err(format!("pip timed out after {} s", timeout.as_secs()));
            }
        }
    }
    let status = child.wait().await.map_err(|e| e.to_string())?;
    Ok(status.code())
}

/// Gate shared by every install route (this one and `/api/envs`): loopback bind, plus
/// `CGS_AUTH_TOKEN` or the terminal opt-in. Returns the refusal, or `None` when allowed.
pub(crate) fn install_gate(state: &AppState) -> Option<Response> {
    if !crate::jupyter_bridge::is_loopback_bind_addr(&state.notebook.bind_addr()) {
        return Some(json_error(
            StatusCode::FORBIDDEN,
            "Installing packages is only allowed when cgs-server is bound to loopback (127.0.0.1).",
        ));
    }
    // Loopback alone is every user on a shared node: also require a token or the terminal opt-in.
    let token_set = state.auth_token.as_deref().map(str::trim).is_some_and(|t| !t.is_empty());
    if !token_set && !state.terminal.is_opt_in_enabled() {
        return Some(json_error(
            StatusCode::FORBIDDEN,
            "Installing packages needs CGS_AUTH_TOKEN or CGS_ENABLE_LOCAL_TERMINAL=1 on cgs-server.",
        ));
    }
    None
}

/// `POST /api/backends/install`
pub async fn backends_install_handler(
    State(state): State<AppState>,
    Json(req): Json<InstallRequest>,
) -> Response {
    if let Some(resp) = install_gate(&state) {
        return resp;
    }
    let id = req.id.trim().to_ascii_lowercase();
    if req.id.chars().any(char::is_control) {
        return json_error(
            StatusCode::NOT_FOUND,
            format!(
                "Unknown backend {:?}",
                crate::api_helpers::truncate_error_value(&req.id, 64)
            ),
        );
    }
    if id.is_empty() {
        return json_error(StatusCode::BAD_REQUEST, "Missing backend 'id'.");
    }
    if !is_known_backend_id(&req.id) {
        return json_error(
            StatusCode::NOT_FOUND,
            format!(
                "Unknown backend {:?}",
                crate::api_helpers::truncate_error_value(&req.id, 64)
            ),
        );
    }
    let Ok(lock) = state.backends.install_lock.clone().try_lock_owned() else {
        return json_error(StatusCode::CONFLICT, "Another install is running.");
    };
    let env_gen = state.envs.generation();
    let envs_now = state.envs.installed_envs();
    let cached = state.backends.get_cached_probe(env_gen, &envs_now);
    let status = match cached {
        Some(s) => s,
        None => run_probe_uncached(&state.backends, &state.envs).await.0,
    };
    if let Some(err) = status.probe_error.as_deref() {
        return json_error(
            StatusCode::CONFLICT,
            format!("The Python environment probe failed, so nothing can be installed: {err}"),
        );
    }
    let Some(pkg) = status.packages.iter().find(|p| p.id == id) else {
        return json_error(
            StatusCode::NOT_FOUND,
            format!(
                "Unknown backend {:?}",
                crate::api_helpers::truncate_error_value(&id, 64)
            ),
        );
    };
    if pkg.kind == "binary" {
        return json_error(StatusCode::BAD_REQUEST, format_binary_install_error(pkg));
    }
    if let Some(group) = pkg.env_group.as_deref() {
        // Runs use the locked group env, so a pip install elsewhere would change nothing.
        return json_error(
            StatusCode::CONFLICT,
            format!(
                "{} runs in the managed {group} environment; update or repair that environment instead.",
                pkg.name
            ),
        );
    }
    let requirements = match pip_requirements(&pkg.install_cmd) {
        Ok(r) => r,
        Err(err) => {
            return json_error(
                StatusCode::BAD_REQUEST,
                format_non_pip_install_error(pkg, &err),
            );
        }
    };
    if let Some(warn) = status.probe_warning.as_deref() {
        return json_error(
            StatusCode::CONFLICT,
            format!("Cannot install into this Python environment: {warn}"),
        );
    }
    let python = resolve_python_executable();
    let cmd = pip_command(&python, &requirements);

    let (mut tx, rx) = tokio::io::duplex(16 * 1024);
    let state_for_invalidate = state.clone();
    tokio::spawn(async move {
        let _lock = lock;
        let (line_tx, mut line_rx) = tokio::sync::mpsc::unbounded_channel::<String>();
        let forward = tokio::spawn(async move {
            let mut client_gone = false;
            while let Some(frame) = line_rx.recv().await {
                // Keep draining after a disconnect so pip is never blocked by the client.
                if !client_gone && tx.write_all(frame.as_bytes()).await.is_err() {
                    client_gone = true;
                }
            }
            let _ = tx.shutdown().await;
        });
        let log_tx = line_tx.clone();
        let result = run_pip(cmd, INSTALL_TIMEOUT, move |line| {
            let _ = log_tx.send(format!("{}\n", json!({ "t": "log", "line": line })));
        })
        .await;
        let done = match &result {
            Ok(code) => json!({ "t": "done", "ok": *code == Some(0), "code": code, "error": null }),
            Err(err) => json!({ "t": "done", "ok": false, "code": null, "error": err }),
        };
        // New packages change the probe result across backends, toolkit status, Powderday, and upstream RT caches.
        state_for_invalidate.invalidate_status_probe_caches();
        cgs_core::powderday_toolkit::invalidate_powderday_bridge_cache();
        crate::upstream_rt_api::invalidate_status_cache().await;
        crate::rockstar_toolkit_api::invalidate_status_cache().await;
        let _ = line_tx.send(format!("{done}\n"));
        drop(line_tx);
        let _ = forward.await;
    });
    (
        [
            (header::CONTENT_TYPE, "application/x-ndjson"),
            (header::CACHE_CONTROL, "no-store"),
        ],
        Body::from_stream(tokio_util::io::ReaderStream::new(rx)),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn catalog_pip_commands_parse_and_unsafe_ones_are_refused() {
        assert_eq!(pip_requirements("pip install yt").unwrap(), ["yt"]);
        assert_eq!(pip_requirements("pip install camb classy").unwrap(), ["camb", "classy"]);
        assert_eq!(
            pip_requirements("pip install git+https://github.com/pyigm/pyigm.git").unwrap(),
            ["git+https://github.com/pyigm/pyigm.git"]
        );
        assert!(pip_requirements("pip install git+https://gitlab.lam.fr/cigale/cigale.git").is_ok());
        for bad in [
            "mamba install -c conda-forge cloudy",
            "No pip package: build RASCAS from source",
            "pip install ",
            "pip install yt; rm -rf ~",
            "pip install yt && curl x",
            "pip install --index-url http://evil yt",
            "pip install -e .",
            "pip install ../local",
            "pip install git+https://evil.example/x.git",
            "pip install git+https://github.com/../x",
            "pip install git+https://github.com//",
            "pip install git+https://github.com/only-one-segment",
            "pip install git+https://github.com/a//b",
            "pip install git+ssh://github.com/a/b.git",
            "pip install https://github.com/a/b.zip",
            "pip install $(id)",
            "pip install `id`",
        ] {
            assert!(pip_requirements(bad).is_err(), "accepted {bad:?}");
        }
    }

    #[test]
    fn every_pip_entry_in_the_probe_catalog_is_installable() {
        let src = include_str!("../../../scripts/cgs_backends_probe.py");
        let mut seen = 0;
        for line in src.lines() {
            let line = line.trim();
            if let Some(cmd) = line.strip_prefix("install_cmd=\"").and_then(|s| s.strip_suffix("\",")) {
                if cmd.starts_with("pip install ") {
                    seen += 1;
                    assert!(pip_requirements(cmd).is_ok(), "catalog entry refused: {cmd}");
                }
            }
        }
        assert!(seen > 20, "parsed only {seen} catalog pip entries");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn pip_refuses_an_interpreter_that_is_not_a_virtualenv() {
        // A base interpreter (not a venv): `--require-virtualenv` must stop pip before any download.
        let base = std::process::Command::new("python3")
            .args(["-c", "import sys; print(sys.base_prefix + '/bin/python3')"])
            .output();
        let Some(base) = base
            .ok()
            .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
            .filter(|p| std::path::Path::new(p).is_file())
        else {
            return;
        };
        let has_pip = std::process::Command::new(&base)
            .args(["-m", "pip", "--version"])
            .output()
            .is_ok_and(|o| o.status.success());
        if !has_pip {
            return;
        }
        let mut lines = Vec::new();
        let reqs = vec!["cgs-pkg-that-does-not-exist-9f2c".to_string()];
        let code = run_pip(pip_command(&base, &reqs), Duration::from_secs(60), |l| lines.push(l))
            .await
            .unwrap();
        assert_ne!(code, Some(0));
        let all = lines.join("\n").to_lowercase();
        assert!(all.contains("virtualenv"), "expected the virtualenv refusal: {all}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_pip_streams_lines_and_kills_on_timeout() {
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.args(["-c", "echo one; echo two 1>&2; sleep 60"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0);
        let mut lines = Vec::new();
        let t0 = Instant::now();
        let err = run_pip(cmd, Duration::from_millis(800), |l| lines.push(l)).await.unwrap_err();
        assert!(err.contains("timed out"));
        // The child sleeps 60 s: returning in under half that proves the 800 ms timeout fired (#2776).
        assert!(t0.elapsed() < Duration::from_secs(30));
        lines.sort();
        assert_eq!(lines, ["one", "two"]);
    }

    #[tokio::test]
    async fn install_route_is_local_only_and_token_gated() {
        use tower::ServiceExt;
        let post = || {
            axum::http::Request::builder()
                .method("POST")
                .uri("/api/backends/install")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(r#"{"id":"yt"}"#))
                .unwrap()
        };
        let state = || {
            let tmp = crate::test_temp::unique_test_dir("cgs-install-router");
            let _ = std::fs::create_dir_all(&tmp);
            AppState::new(tmp.join("ui-nonexistent"), tmp.join("cache"))
        };
        let remote = state();
        remote.notebook.set_bind_addr("0.0.0.0:8790");
        let resp = crate::build_router(remote).oneshot(post()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let authed = state().with_auth_token("install-secret");
        let resp = crate::build_router(authed).oneshot(post()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // Loopback with neither a token nor the terminal opt-in: refused.
        let open = state().with_terminal_enabled(false);
        let resp = crate::build_router(open).oneshot(post()).await.unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn host_python_warning_does_not_block_managed_env_redirect_but_blocks_host_pip() {
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("cgs-install-probe-warning");
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.join("ui-nonexistent"), tmp.join("cache"))
            .with_terminal_enabled(true);

        // Populate cached probe status with a host Python < 3.10 warning (no probe_error),
        // one managed-env package (`linetools` in `cgm`), and one unmanaged package (`agama`).
        let mut status = crate::backends_api::fallback_status_for_test("python3", None);
        status.probe_warning = Some(
            "Host Python fallback (python3) is 3.9.6, which is below HaloSight's minimum supported Python 3.10+."
                .to_string(),
        );
        if let Some(pkg) = status.packages.iter_mut().find(|p| p.id == "linetools") {
            pkg.env_group = Some("cgm".to_string());
        }
        {
            let mut guard = state.backends.probe_cache.write().unwrap();
            guard.entry = Some(crate::backends_api::BackendsProbeCacheEntry {
                captured_at: std::time::Instant::now(),
                env_gen: state.envs.generation(),
                envs_snapshot: state.envs.installed_envs(),
                response: status,
            });
        }

        let app = crate::build_router(state);
        let call_install = |id: &str| {
            let req = axum::http::Request::builder()
                .method("POST")
                .uri("/api/backends/install")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(format!(r#"{{"id":"{id}"}}"#)))
                .unwrap();
            let app = app.clone();
            async move {
                let resp = app.oneshot(req).await.unwrap();
                let code = resp.status();
                let body = resp.into_body().collect().await.unwrap().to_bytes();
                (code, String::from_utf8_lossy(&body).into_owned())
            }
        };

        // Managed-env package gets the managed-env redirect, not a probe failure error.
        let (code, body) = call_install("linetools").await;
        assert_eq!(code, StatusCode::CONFLICT, "{body}");
        assert!(body.contains("managed cgm environment"), "{body}");
        assert!(!body.contains("probe failed"), "{body}");

        // Non-managed pip package still refuses host Python < 3.10.
        let (code, body) = call_install("agama").await;
        assert_eq!(code, StatusCode::CONFLICT, "{body}");
        assert!(body.contains("3.9.6"), "{body}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn invalid_ids_and_non_pip_or_binary_errors_are_honest_4xx_json() {
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::TestTempDir::new("cgs-install-honest-errors");
        let state = AppState::new(tmp.path().join("ui-nonexistent"), tmp.path().join("cache"))
            .with_terminal_enabled(true);

        // Seed a probe response with a Python 3.9 warning and a poisoned pip install_cmd
        // to verify ID validation short-circuits before probe and error messages stay honest.
        let mut status = crate::backends_api::fallback_status_for_test("python3", None);
        status.probe_warning = Some("Host Python fallback (python3) is 3.9.6.".to_string());
        if let Some(pkg) = status.packages.iter_mut().find(|p| p.id == "pyneb") {
            pkg.install_cmd = "pip install pyneb; id".to_string();
        }
        {
            let mut guard = state.backends.probe_cache.write().unwrap();
            guard.entry = Some(crate::backends_api::BackendsProbeCacheEntry {
                captured_at: std::time::Instant::now(),
                env_gen: state.envs.generation(),
                envs_snapshot: state.envs.installed_envs(),
                response: status,
            });
        }

        let app = crate::build_router(state.clone());
        let call = |id: &str| {
            let body = serde_json::json!({ "id": id }).to_string();
            let req = axum::http::Request::builder()
                .method("POST")
                .uri("/api/backends/install")
                .header("content-type", "application/json")
                .body(axum::body::Body::from(body))
                .unwrap();
            let app = app.clone();
            async move {
                let resp = app.oneshot(req).await.unwrap();
                let code = resp.status();
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                (code, val["error"].as_str().unwrap().to_string())
            }
        };

        // Empty / whitespace id -> 400
        let (code, err) = call("").await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{err}");
        let (code, err) = call("   ").await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{err}");

        // Traversal / shell-injection / control-char / unknown ids -> 404 (even if probe fails)
        for bad in [
            "../etc/passwd",
            "yt; rm -rf /",
            "$(id)",
            "`whoami`",
            "yt\n",
            "yt\0",
            "nonexistent_pkg",
        ] {
            let (code, err) = call(bad).await;
            assert_eq!(code, StatusCode::NOT_FOUND, "id={bad:?} err={err}");
            assert!(!err.chars().any(char::is_control), "control char in {err:?}");
        }

        // Combined slug not present in package catalog -> 404
        let (code, err) = call("yt-workbench").await;
        assert_eq!(code, StatusCode::NOT_FOUND, "{err}");

        // Mamba binary -> 400 honest binary message
        let (code, err) = call("cloudy").await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{err}");
        assert!(err.contains("binary") && err.contains("cannot be installed with pip"), "{err}");
        assert!(err.contains("mamba install -c conda-forge cloudy"), "{err}");

        // Source-only binaries -> no awkward "install it with: No pip package:"
        for id in ["vpfit", "rascas", "thor"] {
            let (code, err) = call(id).await;
            assert_eq!(code, StatusCode::BAD_REQUEST, "{id}: {err}");
            assert!(err.contains("binary") && err.contains("cannot be installed with pip"), "{err}");
            assert!(!err.contains("install it with: No "), "{id}: {err}");
        }

        // Non-pip Python packages -> honest 400 even with Python 3.9 probe_warning
        for id in ["smart", "athena"] {
            let (code, err) = call(id).await;
            assert_eq!(code, StatusCode::BAD_REQUEST, "{id}: {err}");
            assert!(err.contains("cannot be installed with pip"), "{id}: {err}");
            assert!(!err.contains("Not a pip install:"), "{id}: {err}");
            assert!(!err.contains("is a binary"), "{id}: {err}");
        }

        // Poisoned requirement token in catalog -> 400 refused
        let (code, err) = call("pyneb").await;
        assert_eq!(code, StatusCode::BAD_REQUEST, "{err}");
        assert!(err.contains("Refusing requirement"), "{err}");

        // Confirm unknown/injection IDs also bypass probe error / lock completely
        let unseeded = AppState::new(tmp.path().join("ui-none"), tmp.path().join("cache-empty"))
            .with_terminal_enabled(true);
        let _held = unseeded.backends.install_lock.clone().lock_owned().await;
        let resp = crate::build_router(unseeded)
            .oneshot(
                axum::http::Request::builder()
                    .method("POST")
                    .uri("/api/backends/install")
                    .header("content-type", "application/json")
                    .body(axum::body::Body::from(r#"{"id":"../etc/passwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_pip_handles_non_utf8_output_lossily() {
        let mut cmd = tokio::process::Command::new("/bin/sh");
        cmd.args(["-c", r"printf 'caf\351\n'; printf 'ok\n'"])
            .stdout(Stdio::piped())
            .stderr(Stdio::piped())
            .process_group(0);
        let mut lines = Vec::new();
        let code = run_pip(cmd, Duration::from_secs(10), |l| lines.push(l))
            .await
            .unwrap();
        assert_eq!(code, Some(0));
        assert!(lines.iter().any(|l| l.contains("caf\u{FFFD}")), "{lines:?}");
        assert!(lines.iter().any(|l| l == "ok"), "{lines:?}");
    }
}
