//! Opt-In Local Terminal & CLI Workbench API (`crates/cgs-server/src/terminal_api.rs`).
//!
//! Phase B — Agentic Astrophysics Workbench:
//! Provides a strictly opt-in, loopback- and token-gated local command execution endpoint
//! so researchers can run `cgs` CLI commands, local Python scripts, and HPC job queries
//! directly from the Cosmic Gas Studio Terminal Drawer and save outputs as artifacts.
//!
//! ## Security Invariants
//! 1. **Disabled by default**: execution is refused with `403 Forbidden` unless
//!    `CGS_ENABLE_LOCAL_TERMINAL=1` is explicitly set in the server environment.
//! 2. **Loopback-only binding**: even with `CGS_ENABLE_LOCAL_TERMINAL=1`, execution is
//!    refused with `403 Forbidden` if the server is bound to a non-loopback address.
//! 3. **Auth token enforcement**: when `CGS_AUTH_TOKEN` is configured, the server-wide
//!    `auth_token_middleware` requires a valid token on all `/api/terminal/*` routes.
//! 4. **Bounded execution & secret hygiene**: enforces a strict wall-clock timeout
//!    (`<= 60s`), a 512 KiB combined output cap, and strips sensitive secret environment
//!    variables before spawning child processes.

use crate::jupyter_bridge;
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::Command;

/// Environment variable that must be set (`=1`) to opt in to local terminal execution.
pub const ENABLE_LOCAL_TERMINAL_ENV: &str = "CGS_ENABLE_LOCAL_TERMINAL";
/// Hard combined output cap (512 KiB) across stdout + stderr.
pub const MAX_OUTPUT_BYTES: usize = 512 * 1024;
/// Maximum accepted command string length (16 KiB).
pub const MAX_COMMAND_BYTES: usize = 16 * 1024;
/// Default command timeout in seconds.
pub const DEFAULT_TIMEOUT_SECS: u64 = 30;
/// Maximum allowed command timeout in seconds.
pub const MAX_TIMEOUT_SECS: u64 = 60;

/// Shared state stored in `AppState` for the opt-in Local Terminal API.
#[derive(Clone, Default)]
pub struct TerminalState {
    /// Deterministic test override for `CGS_ENABLE_LOCAL_TERMINAL` so unit tests do not
    /// race on process-global environment variables.
    enabled_override: Option<bool>,
    /// Optional working directory override for deterministic tests.
    cwd_override: Option<PathBuf>,
}

impl TerminalState {
    pub fn new() -> Self {
        Self::default()
    }

    /// Override opt-in flag explicitly (primarily for deterministic security tests).
    pub fn with_enabled_override(mut self, enabled: bool) -> Self {
        self.enabled_override = Some(enabled);
        self
    }

    /// Override default working directory.
    pub fn with_cwd_override(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd_override = Some(cwd.into());
        self
    }

    /// True only when explicitly opted in via `CGS_ENABLE_LOCAL_TERMINAL=1` (or test override).
    pub fn is_opt_in_enabled(&self) -> bool {
        if let Some(forced) = self.enabled_override {
            return forced;
        }
        env_flag_enabled(ENABLE_LOCAL_TERMINAL_ENV)
    }

    /// Resolve default working directory for terminal commands.
    pub fn default_cwd(&self) -> PathBuf {
        if let Some(ref dir) = self.cwd_override {
            return dir.clone();
        }
        std::env::current_dir().unwrap_or_else(|_| std::env::temp_dir())
    }

    /// Evaluate strict execution policy: requires BOTH loopback bind AND explicit opt-in.
    pub fn execution_policy(&self, bind_addr: &str) -> Result<(), String> {
        if !jupyter_bridge::is_loopback_bind_addr(bind_addr) {
            return Err(
                "Local terminal execution is forbidden on non-loopback bindings. Bind cgs-server to 127.0.0.1 or [::1] and set CGS_ENABLE_LOCAL_TERMINAL=1 to opt in."
                    .to_string(),
            );
        }
        if !self.is_opt_in_enabled() {
            return Err(
                "Local terminal execution is disabled by default. Restart cgs-server on loopback (127.0.0.1) with CGS_ENABLE_LOCAL_TERMINAL=1 to enable it."
                    .to_string(),
            );
        }
        Ok(())
    }
}

fn env_flag_enabled(name: &str) -> bool {
    std::env::var(name).ok().is_some_and(|raw| {
        matches!(
            raw.trim().to_ascii_lowercase().as_str(),
            "1" | "true" | "yes" | "on"
        )
    })
}

/// Detect the local shell binary path.
pub fn resolve_shell() -> String {
    #[cfg(windows)]
    {
        std::env::var("COMSPEC")
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| "cmd.exe".to_string())
    }
    #[cfg(not(windows))]
    {
        if let Ok(shell) = std::env::var("SHELL") {
            let trimmed = shell.trim();
            if !trimmed.is_empty() && Path::new(trimmed).is_file() {
                return trimmed.to_string();
            }
        }
        if Path::new("/bin/bash").is_file() {
            "/bin/bash".to_string()
        } else {
            "/bin/sh".to_string()
        }
    }
}

/// Returns true if an environment variable name looks like a secret/credential and should
/// be scrubbed from child terminal processes.
pub fn should_redact_env_key(key: &str) -> bool {
    let upper = key.to_ascii_uppercase();
    if jupyter_bridge::REDACTED_ENV_VARS
        .iter()
        .any(|&v| v == upper)
    {
        return true;
    }
    upper.contains("API_KEY")
        || upper.contains("SECRET")
        || upper.contains("TOKEN")
        || upper.contains("PASSWORD")
        || upper.contains("PRIVATE_KEY")
        || upper.contains("CREDENTIAL")
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TerminalStatusResponse {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    pub requires_auth: bool,
    pub loopback_bind: bool,
    pub max_output_bytes: usize,
    pub default_timeout_secs: u64,
    pub max_timeout_secs: u64,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct TerminalExecRequest {
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TerminalExecResponse {
    pub command: String,
    pub cwd: String,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub timed_out: bool,
    pub duration_ms: u64,
}

/// `GET /api/terminal/status`
pub async fn terminal_status_handler(State(state): State<AppState>) -> Response {
    let bind_addr = state.notebook.bind_addr();
    let loopback_bind = jupyter_bridge::is_loopback_bind_addr(&bind_addr);
    let policy = state.terminal.execution_policy(&bind_addr);
    let enabled = policy.is_ok();
    let disabled_reason = policy.err();

    let (shell, cwd) = if enabled {
        (
            Some(resolve_shell()),
            Some(state.terminal.default_cwd().to_string_lossy().to_string()),
        )
    } else {
        (None, None)
    };

    let resp = TerminalStatusResponse {
        enabled,
        shell,
        cwd,
        requires_auth: state.auth_token.is_some(),
        loopback_bind,
        max_output_bytes: MAX_OUTPUT_BYTES,
        default_timeout_secs: DEFAULT_TIMEOUT_SECS,
        max_timeout_secs: MAX_TIMEOUT_SECS,
        disabled_reason,
    };
    Json(resp).into_response()
}

/// Read up to `limit` bytes from an async reader, returning `(bytes, was_truncated)`.
async fn read_bounded<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> (Vec<u8>, bool) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let remaining = limit.saturating_sub(buf.len());
                if remaining > 0 {
                    let take = n.min(remaining);
                    buf.extend_from_slice(&chunk[..take]);
                    if n > remaining {
                        truncated = true;
                    }
                } else {
                    truncated = true;
                }
            }
            Err(_) => break,
        }
    }
    (buf, truncated)
}

/// Send `SIGKILL` to the dedicated Unix process group (`-pgid`).
#[cfg(unix)]
fn kill_process_group(pid: u32) {
    // SAFETY: POSIX `kill(-pgid, SIGKILL)` with `pgid > 1` targets only the
    // dedicated process group created via `Command::process_group(0)`.
    // Guarding `pgid > 1` guarantees `-pgid <= -2` (never 0 or -1).
    extern "C" {
        fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
    }
    const SIGKILL: std::ffi::c_int = 9;
    if let Ok(pgid) = i32::try_from(pid) {
        if pgid > 1 {
            unsafe {
                let _ = kill(-pgid, SIGKILL);
            }
        }
    }
}

#[cfg(not(unix))]
fn kill_process_group(_pid: u32) {}

/// RAII guard that ensures the child's entire Unix process group is killed and
/// background pipe-reader tasks are aborted if the handler times out or is
/// dropped (e.g. on HTTP client disconnect).
struct ProcessGroupGuard {
    pgid: Option<u32>,
    stdout_abort: tokio::task::AbortHandle,
    stderr_abort: tokio::task::AbortHandle,
    active: bool,
}

impl ProcessGroupGuard {
    fn new(
        pgid: Option<u32>,
        stdout_abort: tokio::task::AbortHandle,
        stderr_abort: tokio::task::AbortHandle,
    ) -> Self {
        Self {
            pgid,
            stdout_abort,
            stderr_abort,
            active: true,
        }
    }

    fn kill_group(&self) {
        if let Some(pid) = self.pgid {
            kill_process_group(pid);
        }
    }

    fn abort_readers(&self) {
        self.stdout_abort.abort();
        self.stderr_abort.abort();
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for ProcessGroupGuard {
    fn drop(&mut self) {
        if self.active {
            self.kill_group();
            self.abort_readers();
        }
    }
}

/// `POST /api/terminal/exec`
pub async fn terminal_exec_handler(
    State(state): State<AppState>,
    Json(req): Json<TerminalExecRequest>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return (
            StatusCode::FORBIDDEN,
            Json(json!({
                "error": reason,
                "enabled": false,
                "opt_in_env": format!("{ENABLE_LOCAL_TERMINAL_ENV}=1"),
            })),
        )
            .into_response();
    }

    let command = req.command.trim();
    if command.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Command must not be empty." })),
        )
            .into_response();
    }
    if command.len() > MAX_COMMAND_BYTES {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!("Command exceeds maximum length of {MAX_COMMAND_BYTES} bytes.")
            })),
        )
            .into_response();
    }

    let cwd = match req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => {
            let p = PathBuf::from(raw);
            if !p.is_dir() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(json!({ "error": "Requested working directory does not exist." })),
                )
                    .into_response();
            }
            p
        }
        None => state.terminal.default_cwd(),
    };

    let timeout_secs = req
        .timeout_secs
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(1, MAX_TIMEOUT_SECS);
    let shell = resolve_shell();

    let mut cmd = Command::new(&shell);
    #[cfg(windows)]
    {
        cmd.arg("/C").arg(command);
    }
    #[cfg(not(windows))]
    {
        cmd.arg("-c").arg(command);
    }
    #[cfg(unix)]
    {
        // Isolate the shell and all descendants in their own process group so
        // timeout or client-disconnect cleanup can SIGKILL the entire tree (-pgid).
        cmd.process_group(0);
    }

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    // Strip secret environment variables from the child process.
    for (k, _) in std::env::vars() {
        if should_redact_env_key(&k) {
            cmd.env_remove(&k);
        }
    }

    let started = Instant::now();
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            tracing::debug!("terminal_exec_handler failed to spawn shell: {err}");
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to spawn local shell: {err}") })),
            )
                .into_response();
        }
    };

    let child_pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_task = tokio::spawn(async move {
        match stdout_pipe {
            Some(pipe) => read_bounded(pipe, MAX_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });
    let stderr_task = tokio::spawn(async move {
        match stderr_pipe {
            Some(pipe) => read_bounded(pipe, MAX_OUTPUT_BYTES).await,
            None => (Vec::new(), false),
        }
    });

    let mut guard = ProcessGroupGuard::new(
        child_pid,
        stdout_task.abort_handle(),
        stderr_task.abort_handle(),
    );

    let wait_result =
        tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait()).await;

    let (exit_code, timed_out) = match wait_result {
        Ok(Ok(status)) => (status.code(), false),
        Ok(Err(_)) => (None, false),
        Err(_) => {
            guard.kill_group();
            let _ = child.kill().await;
            let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
            (None, true)
        }
    };

    // Bound pipe draining so a descendant holding stdout/stderr open cannot hang
    // the handler past the timeout.
    let drain_budget = if timed_out {
        Duration::from_millis(250)
    } else {
        Duration::from_secs(2)
    };
    let ((mut stdout_bytes, stdout_trunc), (mut stderr_bytes, stderr_trunc)) =
        match tokio::time::timeout(drain_budget, async {
            let (out, err) = tokio::join!(stdout_task, stderr_task);
            (out.unwrap_or_default(), err.unwrap_or_default())
        })
        .await
        {
            Ok(pair) => pair,
            Err(_) => {
                guard.kill_group();
                guard.abort_readers();
                ((Vec::new(), false), (Vec::new(), false))
            }
        };

    if timed_out {
        guard.kill_group();
        guard.abort_readers();
    }
    guard.disarm();

    // Enforce combined 512 KiB cap across stdout + stderr.
    let mut truncated = stdout_trunc || stderr_trunc;
    if stdout_bytes.len().saturating_add(stderr_bytes.len()) > MAX_OUTPUT_BYTES {
        truncated = true;
        if stdout_bytes.len() > MAX_OUTPUT_BYTES {
            stdout_bytes.truncate(MAX_OUTPUT_BYTES);
            stderr_bytes.clear();
        } else {
            let remaining = MAX_OUTPUT_BYTES.saturating_sub(stdout_bytes.len());
            stderr_bytes.truncate(remaining);
        }
    }

    let duration_ms = started.elapsed().as_millis() as u64;
    tracing::debug!(
        exit_code = ?exit_code,
        timed_out,
        truncated,
        duration_ms,
        "terminal_exec_handler finished"
    );

    let resp = TerminalExecResponse {
        command: command.to_string(),
        cwd: cwd.to_string_lossy().to_string(),
        exit_code,
        stdout: String::from_utf8_lossy(&stdout_bytes).into_owned(),
        stderr: String::from_utf8_lossy(&stderr_bytes).into_owned(),
        truncated,
        timed_out,
        duration_ms,
    };
    Json(resp).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::build_router;
    use axum::{
        body::Body,
        http::{header, Method, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let tmp = crate::test_temp::unique_test_dir("cgs-terminal-tests");
        let _ = std::fs::create_dir_all(&tmp);
        AppState::new(tmp.join("ui-nonexistent"), tmp.join("cache"))
    }

    async fn read_json(resp: Response) -> serde_json::Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[tokio::test]
    async fn terminal_status_defaults_to_disabled() {
        let state = test_state().with_terminal_enabled(false);
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["enabled"], false);
        assert_eq!(body["requires_auth"], false);
        assert!(
            body.get("shell").is_none(),
            "shell path must be omitted when terminal is disabled: {body}"
        );
        assert!(
            body.get("cwd").is_none(),
            "cwd path must be omitted when terminal is disabled: {body}"
        );
        assert!(body["disabled_reason"]
            .as_str()
            .is_some_and(|s| s.contains("CGS_ENABLE_LOCAL_TERMINAL=1")));
    }

    #[tokio::test]
    async fn terminal_status_omits_paths_when_non_loopback_and_includes_when_enabled() {
        // Non-loopback bind forces disabled even when opted-in -> omit shell & cwd
        let non_loopback = test_state().with_terminal_enabled(true);
        non_loopback.notebook.set_bind_addr("0.0.0.0:8790");
        let resp_disabled = build_router(non_loopback)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_disabled.status(), StatusCode::OK);
        let body_disabled = read_json(resp_disabled).await;
        assert_eq!(body_disabled["enabled"], false);
        assert!(body_disabled.get("shell").is_none());
        assert!(body_disabled.get("cwd").is_none());

        // Enabled on loopback -> shell & cwd are populated
        let enabled_state = test_state().with_terminal_enabled(true);
        let resp_enabled = build_router(enabled_state)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_enabled.status(), StatusCode::OK);
        let body_enabled = read_json(resp_enabled).await;
        assert_eq!(body_enabled["enabled"], true);
        assert!(body_enabled["shell"].as_str().is_some_and(|s| !s.is_empty()));
        assert!(body_enabled["cwd"].as_str().is_some_and(|s| !s.is_empty()));
    }

    #[tokio::test]
    async fn terminal_exec_default_deny_returns_403() {
        let state = test_state().with_terminal_enabled(false);
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"echo should-not-run"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let body = read_json(resp).await;
        assert_eq!(body["enabled"], false);
        assert!(body["error"]
            .as_str()
            .is_some_and(|s| s.contains("CGS_ENABLE_LOCAL_TERMINAL=1")));
    }

    #[tokio::test]
    async fn terminal_exec_non_loopback_returns_403_even_when_opted_in() {
        let state = test_state().with_terminal_enabled(true);
        state.notebook.set_bind_addr("0.0.0.0:8790");
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"echo blocked"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        let body = read_json(resp).await;
        assert!(body["error"]
            .as_str()
            .is_some_and(|s| s.contains("non-loopback")));
    }

    #[tokio::test]
    async fn terminal_exec_enforces_auth_token_when_configured() {
        let state = test_state()
            .with_terminal_enabled(true)
            .with_auth_token("cgs-test-secret-token");
        let app = build_router(state);

        // Missing token -> 401 Unauthorized
        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"echo hi"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // Valid Bearer token -> status reports requires_auth: true
        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/status")
                    .header(header::AUTHORIZATION, "Bearer cgs-test-secret-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_body = read_json(status_resp).await;
        assert_eq!(status_body["requires_auth"], true);
        assert_eq!(status_body["enabled"], true);

        // Valid Bearer token -> exec succeeds
        let exec_resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .header(header::AUTHORIZATION, "Bearer cgs-test-secret-token")
                    .body(Body::from(r#"{"command":"printf authed-ok"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let exec_body = read_json(exec_resp).await;
        assert_eq!(exec_body["stdout"], "authed-ok");
        assert_eq!(exec_body["exit_code"], 0);
    }

    #[tokio::test]
    async fn terminal_exec_opt_in_runs_command_and_captures_output() {
        let state = test_state().with_terminal_enabled(true);
        let app = build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"command":"printf 'hello-stdout'; printf 'hello-stderr' >&2"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["exit_code"], 0);
        assert_eq!(body["stdout"], "hello-stdout");
        assert_eq!(body["stderr"], "hello-stderr");
        assert_eq!(body["truncated"], false);
        assert_eq!(body["timed_out"], false);
    }

    #[tokio::test]
    async fn terminal_exec_enforces_output_cap_and_timeout() {
        let state = test_state().with_terminal_enabled(true);
        let app = build_router(state);

        // Exceed 512 KiB output cap
        let big_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"command":"head -c 600000 /dev/zero | tr '\\0' 'A'"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(big_resp.status(), StatusCode::OK);
        let big_body = read_json(big_resp).await;
        assert_eq!(big_body["truncated"], true);
        let total_len =
            big_body["stdout"].as_str().unwrap().len() + big_body["stderr"].as_str().unwrap().len();
        assert!(total_len <= MAX_OUTPUT_BYTES);

        // Enforce timeout
        let timeout_resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"sleep 5","timeout_secs":1}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(timeout_resp.status(), StatusCode::OK);
        let timeout_body = read_json(timeout_resp).await;
        assert_eq!(timeout_body["timed_out"], true);
    }

    #[test]
    fn secret_env_redaction_strips_sensitive_keys() {
        assert!(should_redact_env_key("ANTHROPIC_API_KEY"));
        assert!(should_redact_env_key("CGS_AUTH_TOKEN"));
        assert!(should_redact_env_key("CUSTOM_DB_PASSWORD"));
        assert!(should_redact_env_key("MY_SECRET_VALUE"));
        assert!(!should_redact_env_key("PATH"));
        assert!(!should_redact_env_key("HOME"));
        assert!(!should_redact_env_key("USER"));
    }

    #[cfg(unix)]
    fn is_pid_alive(pid: i32) -> bool {
        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        // SAFETY: signal 0 checks process existence without delivering a signal.
        unsafe { kill(pid, 0) == 0 }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn terminal_exec_kills_backgrounded_child_process_group_on_timeout() {
        let state = test_state().with_terminal_enabled(true);
        let app = build_router(state);

        let pid_file = std::env::temp_dir().join(format!(
            "cgs-terminal-bg-timeout-{}.pid",
            std::process::id()
        ));
        let pid_tmp = pid_file.with_extension("pid.tmp");
        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_file(&pid_tmp);

        let cmd = format!(
            "sleep 300 & pid=$!; echo \"$pid\" > '{}' && mv '{}' '{}'; wait",
            pid_tmp.display(),
            pid_tmp.display(),
            pid_file.display()
        );
        let payload = serde_json::json!({
            "command": cmd,
            "timeout_secs": 1,
        });

        let started = Instant::now();
        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        let elapsed = started.elapsed();

        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["timed_out"], true);
        assert!(
            elapsed < Duration::from_secs(5),
            "handler hung past timeout on backgrounded child: elapsed={elapsed:?}"
        );

        let bg_pid: i32 = std::fs::read_to_string(&pid_file)
            .expect("background child pid file should have been written")
            .trim()
            .parse()
            .expect("background child pid should be an integer");
        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_file(&pid_tmp);

        // Allow brief kernel reaping window after SIGKILL to -pgid.
        let deadline = Instant::now() + Duration::from_secs(2);
        while is_pid_alive(bg_pid) && Instant::now() < deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            !is_pid_alive(bg_pid),
            "backgrounded child pid {bg_pid} survived process-group SIGKILL on timeout"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn terminal_exec_drop_guard_kills_process_group_on_client_disconnect() {
        let state = test_state().with_terminal_enabled(true);
        let app = build_router(state);

        let pid_file = std::env::temp_dir().join(format!(
            "cgs-terminal-bg-disconnect-{}.pid",
            std::process::id()
        ));
        let pid_tmp = pid_file.with_extension("pid.tmp");
        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_file(&pid_tmp);

        let cmd = format!(
            "sleep 300 & pid=$!; echo \"$pid\" > '{}' && mv '{}' '{}'; wait",
            pid_tmp.display(),
            pid_tmp.display(),
            pid_file.display()
        );
        let payload = serde_json::json!({
            "command": cmd,
            "timeout_secs": 30,
        });

        let handle = tokio::spawn(async move {
            app.oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
        });

        // Wait until the backgrounded `sleep 300` has spawned and written its PID.
        let wait_deadline = Instant::now() + Duration::from_secs(5);
        let mut bg_pid: Option<i32> = None;
        while Instant::now() < wait_deadline {
            if let Ok(raw) = std::fs::read_to_string(&pid_file) {
                if let Ok(parsed) = raw.trim().parse::<i32>() {
                    if parsed > 1 {
                        bg_pid = Some(parsed);
                        break;
                    }
                }
            }
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        let bg_pid = bg_pid.expect("backgrounded child pid file should appear before disconnect");

        // Simulate HTTP client disconnect by aborting/dropping the request future.
        handle.abort();
        let _ = handle.await;

        let _ = std::fs::remove_file(&pid_file);
        let _ = std::fs::remove_file(&pid_tmp);

        let kill_deadline = Instant::now() + Duration::from_secs(2);
        while is_pid_alive(bg_pid) && Instant::now() < kill_deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            !is_pid_alive(bg_pid),
            "backgrounded child pid {bg_pid} survived client disconnect drop guard"
        );
    }
}
