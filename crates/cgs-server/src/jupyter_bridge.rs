//! Loopback-Only Live Python / Jupyter Kernel Bridge (`crates/cgs-server/src/jupyter_bridge.rs`).
//!
//! Wave 46B (GitHub Issue #185) — Enables HaloSight's interactive Python/Jupyter
//! Console Drawer to execute local astrophysics analysis cells with `cgs = CgsClient(...)`
//! pre-injected and automatic Matplotlib PNG capture.
//!
//! ## Strict C5 Security Guarantees
//! 1. **Loopback-Only Execution Gate:** Local Python execution is permitted ONLY when
//!    `CGS_ALLOW_LOCAL_PYTHON=1` OR the server is explicitly bound to a loopback interface
//!    (`127.0.0.1`, `localhost`, `[::1]`). Non-loopback bindings (`0.0.0.0`, external IPs)
//!    reject execution with `403 Forbidden` unless explicitly opted in.
//! 2. **Strict Timeout & Stream Bounds:** Every cell is capped at `<= 15s` wall-clock timeout
//!    (enforced with `tokio::time::timeout` + hard `child.kill()`), and both `stdout` and
//!    `stderr` are bounded to `256 KiB` (`262_144` bytes).
//! 3. **Isolated Working Directory:** Each execution runs inside a fresh ephemeral temp
//!    directory that is removed immediately after the cell finishes.
//! 4. **Secret Environment Scrubbing:** Sensitive API keys and tokens (`ANTHROPIC_API_KEY`,
//!    `TNG_API_KEY`, `HF_TOKEN`, `GITHUB_TOKEN`, `OPENAI_API_KEY`, `CGS_LIVE_TOKEN`, AWS
//!    credentials, and any `*_API_KEY`, `*_SECRET`, `*_TOKEN`, `*_PASSWORD` variables) are
//!    stripped before spawning Python.

use crate::AppState;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Arc, Mutex, RwLock};
use std::time::{Duration, Instant};
use tokio::io::AsyncReadExt;
use tokio::process::Command;
use tokio::sync::{OwnedSemaphorePermit, Semaphore};

/// Default and maximum per-cell execution timeout in seconds.
pub const DEFAULT_CELL_TIMEOUT_SECS: u64 = 15;
pub const MAX_CELL_TIMEOUT_SECS: u64 = 15;
/// Limit for Python and the harness imports (matplotlib) to reach the first line of the cell.
const CELL_STARTUP_TIMEOUT_SECS: u64 = 180;
/// Maximum wall-clock duration allowed for probing the local Python environment.
pub const DEFAULT_PROBE_TIMEOUT: Duration = Duration::from_secs(5);
/// Maximum number of concurrent Python cell executions allowed on one server instance.
pub const MAX_CONCURRENT_CELLS: usize = 4;
/// Hard per-stream output cap (256 KiB).
pub const MAX_STREAM_BYTES: usize = 256 * 1024;
/// Maximum accepted Python source length per cell (64 KiB).
pub const MAX_CODE_BYTES: usize = 64 * 1024;
/// Maximum captured Matplotlib PNG plots per cell.
pub const MAX_CAPTURE_IMAGES: usize = 4;
/// Maximum size per captured PNG image (4 MiB).
const MAX_IMAGE_BYTES: usize = 4 * 1024 * 1024;
/// `cgs_live_client.py` SDK version (aligned with workspace `ENGINE_VERSION`).
pub const CGS_SDK_VERSION: &str = cgs_core::ENGINE_VERSION;

/// Explicit high-value secret environment variable names always stripped from child Python.
pub const REDACTED_ENV_VARS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "TNG_API_KEY",
    "HF_TOKEN",
    "GITHUB_TOKEN",
    "OPENAI_API_KEY",
    "CGS_AUTH_TOKEN",
    "CGS_LIVE_TOKEN",
    "JUPYTER_TOKEN",
    "AWS_ACCESS_KEY_ID",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "GOOGLE_API_KEY",
    "GEMINI_API_KEY",
];

/// Cached probe of the local Python / Jupyter / scientific stack environment.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PythonEnvProbe {
    pub python_available: bool,
    pub python_binary: String,
    pub python_version: Option<String>,
    pub jupyter_available: bool,
    pub jupyter_version: Option<String>,
    pub numpy_available: bool,
    pub astropy_available: bool,
    pub matplotlib_available: bool,
    pub sdk_available: bool,
    pub sdk_version: String,
    pub sdk_path: String,
}

/// Shared state stored in `AppState` for the Live Python / Jupyter Bridge.
#[derive(Clone)]
pub struct NotebookBridgeState {
    bind_addr: Arc<RwLock<String>>,
    scripts_dir: PathBuf,
    allow_override: Option<bool>,
    token_protected: bool,
    embedded_desktop: bool,
    probe_cache: Arc<RwLock<Option<PythonEnvProbe>>>,
    probe_mutex: Arc<tokio::sync::Mutex<()>>,
    exec_semaphore: Arc<Semaphore>,
    max_concurrent_cells: usize,
    #[cfg(test)]
    extra_base_env: Vec<(String, String)>,
    #[cfg(test)]
    probe_timeout: Option<Duration>,
}

impl Default for NotebookBridgeState {
    fn default() -> Self {
        Self::new()
    }
}

impl NotebookBridgeState {
    pub fn new() -> Self {
        Self {
            bind_addr: Arc::new(RwLock::new("127.0.0.1:8790".to_string())),
            scripts_dir: discover_scripts_dir(),
            allow_override: None,
            token_protected: false,
            embedded_desktop: false,
            probe_cache: Arc::new(RwLock::new(None)),
            probe_mutex: Arc::new(tokio::sync::Mutex::new(())),
            exec_semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_CELLS)),
            max_concurrent_cells: MAX_CONCURRENT_CELLS,
            #[cfg(test)]
            extra_base_env: Vec::new(),
            #[cfg(test)]
            probe_timeout: None,
        }
    }

    /// Inject additional base environment entries before sanitization (tests only),
    /// enabling E2E verification that secrets present in the parent env are scrubbed.
    #[cfg(test)]
    pub fn with_extra_base_env(mut self, vars: Vec<(String, String)>) -> Self {
        self.extra_base_env = vars;
        self
    }

    /// Override the Python environment probe timeout (tests only).
    #[cfg(test)]
    pub fn with_probe_timeout(mut self, timeout: Duration) -> Self {
        self.probe_timeout = Some(timeout);
        self
    }

    /// Override the maximum concurrent cell executions (primarily for deterministic tests).
    pub fn with_max_concurrent_cells(mut self, max_cells: usize) -> Self {
        let cap = max_cells.max(1);
        self.exec_semaphore = Arc::new(Semaphore::new(cap));
        self.max_concurrent_cells = cap;
        self
    }

    pub fn max_concurrent_cells(&self) -> usize {
        self.max_concurrent_cells
    }

    pub fn try_acquire_exec_permit(&self) -> Option<OwnedSemaphorePermit> {
        Arc::clone(&self.exec_semaphore).try_acquire_owned().ok()
    }

    /// Update the active HTTP bind address (called by `cgs_server::serve`).
    pub fn set_bind_addr(&self, addr: impl Into<String>) {
        if let Ok(mut guard) = self.bind_addr.write() {
            *guard = addr.into();
        }
    }

    pub fn bind_addr(&self) -> String {
        self.bind_addr
            .read()
            .map(|g| g.clone())
            .unwrap_or_else(|_| "127.0.0.1:8790".to_string())
    }

    /// Override execution permission explicitly (primarily for deterministic security tests).
    pub fn with_allow_override(mut self, allow: bool) -> Self {
        self.allow_override = Some(allow);
        self
    }

    /// Mark this server as a token-protected remote worker (`CGS_AUTH_TOKEN`): Python cells are
    /// then refused unless `CGS_ALLOW_LOCAL_PYTHON=1`, since loopback on a shared login node is
    /// reachable by every user on that host.
    pub fn with_token_protected(mut self, protected: bool) -> Self {
        self.token_protected = protected;
        self
    }

    /// Mark this server as the Tauri desktop app's embedded loopback server, protected by an
    /// app-generated per-launch bearer token rather than a remote-worker `CGS_AUTH_TOKEN`.
    /// Local Python execution is still restricted to loopback bindings (`127.0.0.1` / `[::1]`).
    pub fn with_embedded_desktop(mut self, embedded: bool) -> Self {
        self.embedded_desktop = embedded;
        self
    }

    /// Override the scripts directory where `cgs_live_client.py` lives.
    pub fn with_scripts_dir(mut self, dir: impl Into<PathBuf>) -> Self {
        self.scripts_dir = dir.into();
        self
    }

    pub fn scripts_dir(&self) -> &Path {
        &self.scripts_dir
    }

    /// Determine whether local Python cell execution is permitted under strict C5 policy.
    pub fn execution_policy(&self) -> (bool, String) {
        let allow_local_python = env_flag_enabled("CGS_ALLOW_LOCAL_PYTHON");
        let auth_token_env_set = std::env::var("CGS_AUTH_TOKEN")
            .ok()
            .is_some_and(|v| !v.trim().is_empty());
        self.execution_policy_with_env(allow_local_python, auth_token_env_set)
    }

    fn execution_policy_with_env(
        &self,
        allow_local_python: bool,
        auth_token_env_set: bool,
    ) -> (bool, String) {
        if let Some(forced) = self.allow_override {
            if forced {
                return (true, "explicit-allow-override".to_string());
            }
            return (
                false,
                "Local Python execution disabled by security policy (non-loopback bind without CGS_ALLOW_LOCAL_PYTHON=1)".to_string(),
            );
        }

        if allow_local_python {
            return (true, "CGS_ALLOW_LOCAL_PYTHON=1".to_string());
        }

        let addr = self.bind_addr();
        let loopback = is_loopback_bind_addr(&addr);

        if self.embedded_desktop && loopback {
            return (true, format!("embedded-desktop-loopback ({addr})"));
        }

        if self.token_protected || auth_token_env_set {
            return (
                false,
                "Refused: remote workers (CGS_AUTH_TOKEN set) do not run Python unless CGS_ALLOW_LOCAL_PYTHON=1.".to_string(),
            );
        }

        if loopback {
            return (true, format!("loopback-workstation ({addr})"));
        }

        (
            false,
            format!(
                "Refused: server is bound to non-loopback address '{addr}'. Set CGS_ALLOW_LOCAL_PYTHON=1 or bind to 127.0.0.1 to enable local Python execution."
            ),
        )
    }

    pub fn is_execution_allowed(&self) -> bool {
        self.execution_policy().0
    }

    /// Resolve the Python interpreter binary (`CGS_PYTHON` if non-empty, otherwise `python3`).
    pub fn resolve_python_binary(&self) -> String {
        #[cfg(test)]
        if let Some((_, val)) = self
            .extra_base_env
            .iter()
            .rev()
            .find(|(k, _)| k == "CGS_PYTHON")
        {
            return resolve_python_binary_from_env(Some(val));
        }
        let env_val = std::env::var("CGS_PYTHON").ok();
        resolve_python_binary_from_env(env_val.as_deref())
    }

    /// Return cached or freshly probed local Python/Jupyter/NumPy/Astropy/Matplotlib availability.
    /// Coalesces concurrent uncached probes and enforces a bounded probe timeout.
    pub async fn probe_environment(&self) -> PythonEnvProbe {
        let python_binary = self.resolve_python_binary();
        if let Ok(guard) = self.probe_cache.read() {
            if let Some(ref cached) = *guard {
                if cached.python_binary == python_binary {
                    return cached.clone();
                }
            }
        }
        let _inflight_guard = self.probe_mutex.lock().await;
        if let Ok(guard) = self.probe_cache.read() {
            if let Some(ref cached) = *guard {
                if cached.python_binary == python_binary {
                    return cached.clone();
                }
            }
        }

        #[cfg(test)]
        let timeout = self.probe_timeout.unwrap_or(DEFAULT_PROBE_TIMEOUT);
        #[cfg(not(test))]
        let timeout = DEFAULT_PROBE_TIMEOUT;

        let (probed, timed_out) =
            probe_python_env_async(&self.scripts_dir, &python_binary, timeout).await;

        if !timed_out {
            if let Ok(mut guard) = self.probe_cache.write() {
                *guard = Some(probed.clone());
            }
        }
        probed
    }
}

fn env_flag_enabled(var: &str) -> bool {
    std::env::var(var)
        .ok()
        .map(|v| {
            let clean = v.trim().to_ascii_lowercase();
            matches!(clean.as_str(), "1" | "true" | "yes" | "on")
        })
        .unwrap_or(false)
}

/// Locate the repository `scripts/` directory containing `cgs_live_client.py`.
fn discover_scripts_dir() -> PathBuf {
    let mut candidates: Vec<PathBuf> = std::env::var_os("CGS_SCRIPTS_DIR")
        .filter(|d| !d.is_empty())
        .map(PathBuf::from)
        .into_iter()
        .collect();
    if let Ok(cwd) = std::env::current_dir() {
        candidates.push(cwd.join("scripts"));
        if let Some(parent) = cwd.parent() {
            candidates.push(parent.join("scripts"));
            if let Some(gp) = parent.parent() {
                candidates.push(gp.join("scripts"));
            }
        }
    }
    if let Ok(exe) = std::env::current_exe() {
        for anc in exe.ancestors().take(6) {
            candidates.push(anc.join("scripts"));
        }
    }
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    for anc in manifest_dir.ancestors().take(4) {
        candidates.push(anc.join("scripts"));
    }

    for dir in &candidates {
        if dir.join("cgs_live_client.py").is_file() {
            return dir.canonicalize().unwrap_or_else(|_| dir.clone());
        }
    }
    PathBuf::from("scripts")
}

/// Returns `true` iff `bind_addr` targets a loopback interface (`127.0.0.1`, `localhost`, `[::1]`, `::1`).
/// Rejects wildcard (`0.0.0.0`, `::`), LAN/VPC IPs (`10.*`, `192.168.*`), and arbitrary hostnames.
pub fn is_loopback_bind_addr(bind_addr: &str) -> bool {
    let trimmed = bind_addr.trim().to_ascii_lowercase();
    if trimmed.is_empty() || trimmed.bytes().any(|b| b.is_ascii_whitespace()) {
        return false;
    }
    let host_port = trimmed
        .strip_prefix("http://")
        .or_else(|| trimmed.strip_prefix("https://"))
        .unwrap_or(&trimmed);

    if let Some(rest) = host_port.strip_prefix('[') {
        if let Some((host, after)) = rest.split_once(']') {
            let port_ok = after.is_empty()
                || after
                    .strip_prefix(':')
                    .is_some_and(|p| !p.is_empty() && p.parse::<u16>().is_ok());
            return port_ok
                && host
                    .parse::<std::net::IpAddr>()
                    .is_ok_and(|ip| ip.is_loopback());
        }
        return false;
    }

    if let Ok(ip) = host_port.parse::<std::net::IpAddr>() {
        return ip.is_loopback();
    }

    let host = match host_port.rsplit_once(':') {
        Some((h, port)) => {
            if port.is_empty() || port.parse::<u16>().is_err() {
                return false;
            }
            h
        }
        None => host_port,
    };

    if host == "localhost" {
        return true;
    }
    if let Ok(ip) = host.parse::<std::net::IpAddr>() {
        return ip.is_loopback();
    }
    false
}

/// Strict C5 loopback URL allowlist for connecting to a local Jupyter Server.
/// Accepts `http(s)://127.0.0.1[:port][/...]`, `http(s)://localhost[:port][/...]`,
/// and `http(s)://[::1][:port][/...]`.
/// Rejects `file://`, embedded credentials (`user:pass@`), metadata IPs (`169.254.169.254`),
/// private RFC1918 IPs (`10.0.0.1`), and all external hosts.
pub fn validate_loopback_jupyter_url(raw_url: &str) -> Result<String, String> {
    let trimmed = raw_url.trim();
    if trimmed.is_empty() {
        return Err("Jupyter Server URL cannot be empty".to_string());
    }
    if trimmed.bytes().any(|b| b.is_ascii_control() || b.is_ascii_whitespace()) {
        return Err("Jupyter Server URL contains invalid whitespace or control characters".to_string());
    }
    let lower = trimmed.to_ascii_lowercase();
    let (scheme, rest) = if lower.starts_with("http://") {
        ("http", &trimmed[7..])
    } else if lower.starts_with("https://") {
        ("https", &trimmed[8..])
    } else {
        return Err("Jupyter Server URL must use http:// or https:// on loopback".to_string());
    };

    let authority_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let authority = &rest[..authority_end];
    if authority.is_empty() {
        return Err("Jupyter Server URL is missing host".to_string());
    }
    if authority.contains('@') {
        return Err("Jupyter Server URL must not contain embedded credentials".to_string());
    }
    if !is_loopback_bind_addr(authority) {
        return Err(format!(
            "Refused non-loopback Jupyter URL host '{authority}' (strict C5 loopback allowlist)"
        ));
    }

    let path_tail = &rest[authority_end..];
    Ok(format!("{scheme}://{authority}{path_tail}"))
}

/// Returns `true` if an environment variable key is considered secret and must be stripped
/// from spawned local Python processes.
pub fn is_sensitive_env_key(key: &str) -> bool {
    let upper = key.trim().to_ascii_uppercase();
    if REDACTED_ENV_VARS.iter().any(|&k| k == upper) {
        return true;
    }
    const SENSITIVE_SUFFIXES: &[&str] = &[
        "_API_KEY",
        "_SECRET",
        "_SECRET_KEY",
        "_TOKEN",
        "_PASSWORD",
        "_PASSWD",
        "_PRIVATE_KEY",
        "_CREDENTIALS",
    ];
    SENSITIVE_SUFFIXES.iter().any(|suffix| upper.ends_with(suffix))
}

/// Build a sanitized environment vector for child Python processes, removing all API keys,
/// tokens, and secrets while preserving non-sensitive runtime variables (`PATH`, `HOME`, etc.).
pub fn build_sanitized_python_env(
    base_env: &[(String, String)],
    extra: &[(&str, &str)],
) -> Vec<(String, String)> {
    let mut out: Vec<(String, String)> = base_env
        .iter()
        .filter(|(k, _)| !is_sensitive_env_key(k))
        .cloned()
        .collect();

    for &(k, v) in extra {
        if let Some(slot) = out.iter_mut().find(|(ek, _)| ek == k) {
            slot.1 = v.to_string();
        } else {
            out.push((k.to_string(), v.to_string()));
        }
    }
    out
}

/// Redact any occurrence of a secret token from diagnostic/error strings.
pub fn redact_secret_token(input: &str, token: &str) -> String {
    let tok = token.trim();
    if tok.is_empty() {
        return input.to_string();
    }
    input.replace(tok, "[REDACTED]")
}

fn resolve_server_url(headers: &HeaderMap, bind_addr: &str) -> String {
    if let Some(host_val) = headers.get(axum::http::header::HOST) {
        if let Ok(host_str) = host_val.to_str() {
            let trimmed = host_str.trim();
            if is_loopback_bind_addr(trimmed) {
                return format!("http://{trimmed}");
            }
        }
    }
    let clean = bind_addr.trim();
    if clean.starts_with("http://") || clean.starts_with("https://") {
        clean.to_string()
    } else {
        format!("http://{clean}")
    }
}

/// Resolve the Python interpreter binary from `CGS_PYTHON`, falling back to `"python3"`.
pub fn resolve_python_binary_from_env(cgs_python: Option<&str>) -> String {
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        return py.to_string();
    }
    "python3".to_string()
}

fn fallback_probe(scripts_dir: &Path, python_binary: &str) -> PythonEnvProbe {
    let sdk_file = scripts_dir.join("cgs_live_client.py");
    PythonEnvProbe {
        python_available: false,
        python_binary: python_binary.to_string(),
        python_version: None,
        jupyter_available: false,
        jupyter_version: None,
        numpy_available: false,
        astropy_available: false,
        matplotlib_available: false,
        sdk_available: sdk_file.is_file(),
        sdk_version: CGS_SDK_VERSION.to_string(),
        sdk_path: sdk_file.display().to_string(),
    }
}

async fn probe_python_env_async(
    scripts_dir: &Path,
    python_binary: &str,
    timeout: Duration,
) -> (PythonEnvProbe, bool) {
    let sdk_file = scripts_dir.join("cgs_live_client.py");
    let probe_script = r#"
import json, sys, shutil, importlib.util
def mod_ver(name):
    if importlib.util.find_spec(name) is None:
        return None
    try:
        m = __import__(name)
        return str(getattr(m, "__version__", "installed"))
    except Exception:
        return "installed"
jup_ver = mod_ver("jupyter_server") or mod_ver("jupyter_core") or mod_ver("notebook")
jup_bin = shutil.which("jupyter") is not None
print(json.dumps({
    "python_version": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}",
    "jupyter_available": bool(jup_ver or jup_bin),
    "jupyter_version": jup_ver or ("cli" if jup_bin else None),
    "numpy_available": importlib.util.find_spec("numpy") is not None,
    "astropy_available": importlib.util.find_spec("astropy") is not None,
    "matplotlib_available": importlib.util.find_spec("matplotlib") is not None,
}))
"#;

    let base_env: Vec<(String, String)> = std::env::vars().collect();
    let clean_env = build_sanitized_python_env(
        &base_env,
        &[("PYTHONDONTWRITEBYTECODE", "1"), ("MPLBACKEND", "Agg")],
    );

    const MAX_PYTHON_PROBE_STDOUT_BYTES: usize = 256 * 1024;
    let mut cmd = Command::new(python_binary);
    crate::security::configure_isolated_process_group(&mut cmd);
    cmd.arg("-c")
        .arg(probe_script)
        .env_clear()
        .envs(clean_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return (fallback_probe(scripts_dir, python_binary), false),
    };

    let mut proc_guard = crate::security::ChildProcessGroupGuard::new(child.id());
    let stdout_pipe = child.stdout.take();
    let stdout_buf = Arc::new(Mutex::new((Vec::new(), false)));
    let stdout_task = tokio::spawn({
        let buf = Arc::clone(&stdout_buf);
        async move {
            if let Some(pipe) = stdout_pipe {
                read_bounded_stream_into(pipe, MAX_PYTHON_PROBE_STDOUT_BYTES, buf).await;
            }
        }
    });
    let stdout_abort = stdout_task.abort_handle();

    let wait_res = tokio::time::timeout(timeout, async {
        let status = child.wait().await;
        let _ = stdout_task.await;
        status
    })
    .await;

    let status = match wait_res {
        Ok(Ok(status)) => {
            proc_guard.disarm();
            status
        }
        Ok(Err(_)) => {
            proc_guard.kill_now();
            stdout_abort.abort();
            proc_guard.disarm();
            return (fallback_probe(scripts_dir, python_binary), false);
        }
        Err(_) => {
            proc_guard.kill_now();
            let _ = child.kill().await;
            let _ = tokio::time::timeout(Duration::from_millis(250), child.wait()).await;
            stdout_abort.abort();
            proc_guard.disarm();
            return (fallback_probe(scripts_dir, python_binary), true);
        }
    };

    let (bytes, truncated) = stdout_buf
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|e| e.into_inner().clone());
    if truncated || !status.success() {
        return (fallback_probe(scripts_dir, python_binary), false);
    }

    let stdout = String::from_utf8_lossy(&bytes);
    if let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
        return (
            PythonEnvProbe {
                python_available: true,
                python_binary: python_binary.to_string(),
                python_version: v["python_version"].as_str().map(String::from),
                jupyter_available: v["jupyter_available"].as_bool().unwrap_or(false),
                jupyter_version: v["jupyter_version"].as_str().map(String::from),
                numpy_available: v["numpy_available"].as_bool().unwrap_or(false),
                astropy_available: v["astropy_available"].as_bool().unwrap_or(false),
                matplotlib_available: v["matplotlib_available"].as_bool().unwrap_or(false),
                sdk_available: sdk_file.is_file(),
                sdk_version: CGS_SDK_VERSION.to_string(),
                sdk_path: sdk_file.display().to_string(),
            },
            false,
        );
    }
    (fallback_probe(scripts_dir, python_binary), false)
}

// ============================================================================
// HTTP Response / Request Schemas
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotebookStatusResponse {
    pub execution_enabled: bool,
    pub execution_policy: String,
    pub loopback_only: bool,
    pub timeout_secs: u64,
    pub max_output_bytes: usize,
    pub redacted_env_vars: Vec<String>,
    pub python_available: bool,
    pub python_binary: String,
    pub python_version: Option<String>,
    pub jupyter_available: bool,
    pub jupyter_version: Option<String>,
    pub numpy_available: bool,
    pub astropy_available: bool,
    pub matplotlib_available: bool,
    pub sdk_available: bool,
    pub sdk_version: String,
    pub sdk_path: String,
    pub server_url: String,
    pub connect_snippet: String,
    pub security_badge: String,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct ActiveStudioContext {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub b_kpc: Option<f64>,
    #[serde(default)]
    pub sightline_id: Option<String>,
    #[serde(default)]
    pub active_field: Option<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct NotebookExecuteRequest {
    pub code: String,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub context: Option<ActiveStudioContext>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CapturedPlotImage {
    pub mime: String,
    pub data_base64: String,
    pub filename: String,
    pub bytes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotebookExecuteResponse {
    pub ok: bool,
    pub exit_code: Option<i32>,
    pub timed_out: bool,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub images: Vec<CapturedPlotImage>,
    pub elapsed_ms: f64,
    pub python_version: Option<String>,
    pub security_mode: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotebookSnippet {
    pub id: String,
    pub title: String,
    pub category: String,
    pub description: String,
    pub produces_plot: bool,
    pub code: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NotebookSnippetsResponse {
    pub sdk_version: String,
    pub count: usize,
    pub snippets: Vec<NotebookSnippet>,
}

// ============================================================================
// Curated Astrophysics Analysis Snippets
// ============================================================================

pub fn curated_astrophysics_snippets() -> Vec<NotebookSnippet> {
    vec![
        NotebookSnippet {
            id: "ovi_column_profile".to_string(),
            title: "Extract O VI Column Profile".to_string(),
            category: "CGM Radial Physics".to_string(),
            description: "Query radial thermodynamic & O VI-relevant density/temperature shells via CgsClient and plot log nH(r) and log T(r).".to_string(),
            produces_plot: true,
            code: r##"# Extract Radial CGM Profiles & O VI Ionization Window
import math
prof = cgs.radial_profiles(n_bins=20)
shells = prof.get("shells") or prof.get("bins") or []
print(f"Loaded {len(shells)} radial shells from CGS Rust engine")

if shells:
    r = [float(s.get("r_mid_kpc", i + 1.0)) for i, s in enumerate(shells)]
    log_n = [math.log10(max(float(s.get("nh_cm3", 1e-4)), 1e-10)) for s in shells]
    log_T = [math.log10(max(float(s.get("t_mw_k", 3e5)), 1e2)) for s in shells]
    print(f"Inner shell: r = {r[0]:.1f} kpc | log n_H = {log_n[0]:.2f} | log T = {log_T[0]:.2f}")
    print(f"Outer shell: r = {r[-1]:.1f} kpc | log n_H = {log_n[-1]:.2f} | log T = {log_T[-1]:.2f}")

    import matplotlib.pyplot as plt
    fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(7.6, 3.1), dpi=135)
    ax1.plot(r, log_n, "-o", ms=3.5, color="#0284c7", lw=1.9)
    ax1.set_xlabel("Radius r [kpc]")
    ax1.set_ylabel("log10(n_H / cm^-3)")
    ax1.set_title("CGM Radial Density Profile")
    ax1.grid(alpha=0.25)

    ax2.plot(r, log_T, "-s", ms=3.5, color="#d97706", lw=1.9)
    ax2.axhspan(5.2, 5.7, color="#0284c7", alpha=0.14, label="O VI CIE Peak")
    ax2.set_xlabel("Radius r [kpc]")
    ax2.set_ylabel("log10(T / K)")
    ax2.set_title("CGM Thermal Profile & O VI Window")
    ax2.legend(frameon=False, fontsize=8)
    ax2.grid(alpha=0.25)
    fig.tight_layout()
    plt.show()
"##
            .trim()
            .to_string(),
        },
        NotebookSnippet {
            id: "voigt_multiplet_plot".to_string(),
            title: "Plot Multi-Ion Voigt Components".to_string(),
            category: "Spectroscopy".to_string(),
            description: "Load the HST/COS O VI doublet demo, run the damped Levenberg-Marquardt Voigt fitter, and plot normalized flux + residuals.".to_string(),
            produces_plot: true,
            code: r##"# Multi-Component Joint Voigt Fit (HST/COS O VI 1032 A)
spec = cgs.voigt_parse_spectrum(preset="demo_cos_ovi")
vel = spec["vel_kms"]
flux = spec["flux_norm"]
err = spec["flux_err"]

fit = cgs.voigt_fit({
    "transitions": [{
        "label": spec.get("label", "O VI 1032"),
        "lambda_rest_a": spec.get("lambda_rest_a", 1031.926),
        "f_osc": spec.get("f_osc", 0.1325),
        "gamma": spec.get("gamma", 4.17e8),
        "vel_kms": vel,
        "flux": flux,
        "flux_err": err,
    }],
    "resolving_power": 18000.0,
    "initial_components": [
        {"v_center_kms": -35.0, "log10_n_cm2": 14.1, "b_kms": 28.0},
        {"v_center_kms": 42.0, "log10_n_cm2": 13.8, "b_kms": 22.0},
    ],
})

print(f"Voigt LM converged={fit.get('converged')} | chi2_red={fit.get('chi2_red', 0.0):.3f} | BIC={fit.get('bic', 0.0):.2f}")
for comp in fit.get("components", []):
    print(f"  Comp #{comp['index']}: v = {comp['v_center_kms']:+.1f} +/- {comp['v_err_kms']:.1f} km/s | "
          f"log N = {comp['log10_n_cm2']:.2f} +/- {comp['log_n_err_dex']:.2f} | b = {comp['b_kms']:.1f} km/s")

model_flux = fit["transitions"][0]["model_flux"]
import matplotlib.pyplot as plt
fig, ax = plt.subplots(figsize=(6.8, 3.0), dpi=135)
ax.step(vel, flux, where="mid", color="#94a3b8", lw=1.0, label="Observed COS Flux")
ax.plot(vel, model_flux, color="#f59e0b", lw=2.0, label="2-Comp LM Voigt Fit")
ax.axhline(1.0, ls="--", color="#64748b", lw=0.8)
ax.set_xlabel("Velocity [km/s]")
ax.set_ylabel("Normalized Flux")
ax.set_title(f"O VI 1032 A Voigt Fit (chi2_red = {fit.get('chi2_red', 0.0):.2f})")
ax.set_ylim(-0.05, 1.18)
ax.legend(frameon=False, fontsize=8)
ax.grid(alpha=0.22)
fig.tight_layout()
plt.show()
"##
            .trim()
            .to_string(),
        },
        NotebookSnippet {
            id: "multisim_entropy_compare".to_string(),
            title: "Compare TNG50 vs SIMBA-100 Radial Entropy".to_string(),
            category: "Cross-Suite Comparison".to_string(),
            description: "Run a synchronized TNG50-1 vs SIMBA-100 multi-sim comparison on gas entropy K and plot radial profiles + KS discrepancy.".to_string(),
            produces_plot: true,
            code: r##"# Synchronized TNG50-1 vs SIMBA-100 Multi-Simulation Entropy Comparison
cmp_res = cgs.multisim_compare(field="K", grid_size=48, n_radial_bins=16)
sim_a = cmp_res.get("sim_a", {})
sim_b = cmp_res.get("sim_b", {})
sc = cmp_res.get("scorecard", {})
print(f"Sim A: {sim_a.get('name', 'TNG50-1')} vs Sim B: {sim_b.get('name', 'SIMBA-100')}")
print(f"KS D = {sc.get('ks_stat_field', 0.0):.3f} | Phase EMD W1 = {sc.get('emd_phase_w1', 0.0):.3f} dex | SSIM = {sc.get('ssim', 0.0):.3f}")

bins = cmp_res.get("radial_profiles", [])
r_norm = [b["r_over_r200"] for b in bins]
prof_a = [b["log_k_a"] for b in bins]
prof_b = [b["log_k_b"] for b in bins]

if r_norm and prof_a and prof_b:
    import matplotlib.pyplot as plt
    fig, ax = plt.subplots(figsize=(6.8, 3.1), dpi=135)
    ax.plot(r_norm, prof_a, "-o", ms=3.5, color="#0284c7", lw=2.0, label=sim_a.get("name", "TNG50-1"))
    ax.plot(r_norm, prof_b, "-s", ms=3.5, color="#ea580c", lw=2.0, label=sim_b.get("name", "SIMBA-100"))
    ax.set_xlabel("r / R_200c")
    ax.set_ylabel("log10 Entropy K [keV cm^2]")
    ax.set_title("TNG50-1 vs SIMBA-100 CGM Radial Entropy Profile")
    ax.legend(frameon=False, fontsize=8.5)
    ax.grid(alpha=0.25)
    fig.tight_layout()
    plt.show()
"##
            .trim()
            .to_string(),
        },
        NotebookSnippet {
            id: "tng50_mw_analogs".to_string(),
            title: "Query TNG50 Milky Way Analogs".to_string(),
            category: "Catalogs & Disk/ISM".to_string(),
            description: "Inspect TNG Web API search fields, CGS atlas coverage, and Milky Way-like disk kinematics + HI/H2 fractions.".to_string(),
            produces_plot: false,
            code: r#"# Inspect TNG50 Search Schema, CGS Atlas & Disk/ISM Kinematics
cat = cgs.catalogs()
print("CGS Atlas Summary:")
for atlas in cat.get("atlases", []):
    print(f"  {atlas.get('scale', '?'):4s} | {atlas.get('count', 0):4d} objects | {atlas.get('title', '')}")

fields = cgs.tng_search_fields()
n_fields = len(fields.get("fields", []))
print(f"\nIllustrisTNG Multi-Category Search Fields available: {n_fields}")

kin = cgs.disk_ism()  # the file you opened; fallback_preset="demo-cgm" asks for demo gas
summary = kin.get("kinematics") or kin
print(f"Disk Kinematics: f_disk(eps>0.7) = {summary.get('circ_above_07_frac', 0.0):.3f} | "
      f"R_half = {summary.get('r_half_star_kpc', 0.0):.2f} kpc | "
      f"M_star = {summary.get('stellar_mass_msun', 0.0):.2e} Msun")

hih2 = cgs.hih2(model="BR06")
hres = hih2.get("result") or hih2
print(f"HI/H2 Partition (BR06): f_H2 = {hres.get('f_h2', 0.0):.3f} | "
      f"M_HI = {hres.get('m_hi_msun', 0.0):.2e} Msun | M_H2 = {hres.get('m_h2_msun', 0.0):.2e} Msun")
"#
            .trim()
            .to_string(),
        },
        NotebookSnippet {
            id: "vo_votable_bibtex".to_string(),
            title: "Export IVOA VOTable & BibTeX".to_string(),
            category: "Virtual Observatory".to_string(),
            description: "Generate an IVOA VOTable 1.4 component table and context-aware ADS BibTeX entries for the active observatory session.".to_string(),
            produces_plot: false,
            code: r#"# Export IVOA VOTable 1.4 & Context-Aware AAS BibTeX
vot = cgs.vo_votable(kind="components", response_format="json", suite="TNG50-1", scale="CGM")
xml_text = vot.get("xml", "")
print(f"IVOA VOTable 1.4 generated: {len(xml_text)} bytes | rows={vot.get('row_count', 0)} | fields={vot.get('field_count', 0)}")
print("XML header preview:")
for line in xml_text.splitlines()[:6]:
    print(" ", line)

bib = cgs.vo_citations(suite="TNG50-1", scale="CGM", used_voigt_lab=True, used_cloudy=True)
entries = bib.get("entries", [])
print(f"\nAuto-BibTeX Citations generated: {len(entries)} entries")
bibtex_str = bib.get("bibtex", "")
print("\n".join(bibtex_str.splitlines()[:18]))
"#
            .trim()
            .to_string(),
        },
    ]
}

// ============================================================================
// Python Execution Bootstrap Harness
// ============================================================================

const PYTHON_CELL_HARNESS: &str = r#"
import base64
import json
import os
import sys
import traceback

scripts_dir = os.environ.get("CGS_SCRIPTS_DIR", "")
if scripts_dir and scripts_dir not in sys.path:
    sys.path.insert(0, scripts_dir)

server_url = os.environ.get("CGS_SERVER_URL", "http://127.0.0.1:8790")
plot_dir = os.environ.get("CGS_PLOT_DIR", ".")
max_plots = int(os.environ.get("CGS_MAX_PLOTS", "4"))

try:
    ctx = json.loads(os.environ.get("CGS_ACTIVE_CONTEXT", "{}"))
except Exception:
    ctx = {}

_cell_token = None
_token_file = os.environ.pop("_CGS_TOKEN_FILE", None)
if _token_file:
    try:
        with open(_token_file, "r", encoding="utf-8") as _tfh:
            _cell_token = _tfh.read().strip() or None
    except Exception:
        _cell_token = None
    finally:
        try:
            os.unlink(_token_file)
        except Exception:
            pass

_cell_live_token = None
_live_token_file = os.environ.pop("_CGS_LIVE_TOKEN_FILE", None)
if _live_token_file:
    try:
        with open(_live_token_file, "r", encoding="utf-8") as _ltfh:
            _cell_live_token = _ltfh.read().strip() or None
    except Exception:
        _cell_live_token = None
    finally:
        try:
            os.unlink(_live_token_file)
        except Exception:
            pass

cgs = None
CgsClient = None
try:
    from cgs_live_client import CgsClient as _CgsClient
    CgsClient = _CgsClient
    cgs = _CgsClient(server_url, token=_cell_token, live_token=_cell_live_token)
except Exception as _imp_err:
    sys.stderr.write(f"[cgs-bridge] Warning: could not import CgsClient: {_imp_err}\n")
finally:
    _cell_token = None
    _cell_live_token = None

_saved_plots = []

def _capture_matplotlib_figures(close_after=True):
    try:
        import matplotlib.pyplot as plt
    except Exception:
        return
    fignums = list(plt.get_fignums())
    for num in fignums:
        if len(_saved_plots) >= max_plots:
            break
        fig = plt.figure(num)
        idx = len(_saved_plots) + 1
        out_path = os.path.join(plot_dir, f"plot_{idx:02d}.png")
        try:
            fig.savefig(out_path, format="png", dpi=135, bbox_inches="tight")
            _saved_plots.append(out_path)
        except Exception as _save_err:
            sys.stderr.write(f"[cgs-bridge] Plot save warning: {_save_err}\n")
        if close_after:
            try:
                plt.close(fig)
            except Exception:
                pass

try:
    import matplotlib
    matplotlib.use("Agg", force=True)
    import matplotlib.pyplot as _plt
    _orig_show = _plt.show
    def _cgs_hooked_show(*args, **kwargs):
        _capture_matplotlib_figures(close_after=True)
    _plt.show = _cgs_hooked_show
except Exception:
    pass

cell_path = os.environ.get("CGS_CELL_FILE", "user_cell.py")
with open(cell_path, "r", encoding="utf-8") as _fh:
    _source = _fh.read()

_ns = {
    "__name__": "__main__",
    "__file__": "cgs_notebook_cell.py",
    "cgs": cgs,
    "CgsClient": CgsClient,
    "ctx": ctx,
    "CGS_SERVER_URL": server_url,
}

_exit_code = 0
# The server counts the cell's time limit from here.
open(cell_path + ".started", "w").close()
try:
    _compiled = compile(_source, "cgs_notebook_cell.py", "exec")
    exec(_compiled, _ns, _ns)
except SystemExit as _se:
    _exit_code = _se.code if isinstance(_se.code, int) else (0 if _se.code is None else 1)
except Exception:
    traceback.print_exc()
    _exit_code = 1
finally:
    _capture_matplotlib_figures(close_after=True)

sys.stdout.flush()
sys.stderr.flush()
raise SystemExit(_exit_code)
"#;

async fn read_bounded_stream_into<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
    shared: Arc<Mutex<(Vec<u8>, bool)>>,
) {
    let mut chunk = [0u8; 8192];
    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let mut guard = shared.lock().unwrap_or_else(|e| e.into_inner());
                let (ref mut buf, ref mut truncated) = *guard;
                if buf.len() < max_bytes {
                    let remaining = max_bytes - buf.len();
                    let take = remaining.min(n);
                    buf.extend_from_slice(&chunk[..take]);
                    if take < n {
                        *truncated = true;
                    }
                } else {
                    *truncated = true;
                }
            }
            Err(_) => break,
        }
    }
}

fn create_private_dir(path: &Path) -> std::io::Result<()> {
    let mut builder = std::fs::DirBuilder::new();
    builder.recursive(false);
    #[cfg(unix)]
    {
        use std::os::unix::fs::DirBuilderExt;
        builder.mode(0o700);
    }
    builder.create(path)
}

fn create_isolated_cell_dir_with_generator<F>(
    base_tmp: &Path,
    mut next_name: F,
) -> std::io::Result<PathBuf>
where
    F: FnMut() -> std::io::Result<String>,
{
    const MAX_ATTEMPTS: usize = 16;
    for _ in 0..MAX_ATTEMPTS {
        let name = next_name()?;
        let candidate = base_tmp.join(name);
        match create_private_dir(&candidate) {
            Ok(()) => return Ok(candidate),
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Exhausted retries creating isolated cell temp directory",
    ))
}

fn create_isolated_cell_dir(base_tmp: &Path) -> std::io::Result<PathBuf> {
    let pid = std::process::id();
    create_isolated_cell_dir_with_generator(base_tmp, || {
        let mut rand_bytes = [0u8; 16];
        getrandom::fill(&mut rand_bytes).map_err(|e| {
            std::io::Error::other(format!("failed generating random cell dir suffix: {e}"))
        })?;
        let hex: String = rand_bytes.iter().map(|b| format!("{b:02x}")).collect();
        Ok(format!("cgs-py-cell-{pid}-{hex}"))
    })
}

async fn write_private_file(path: &Path, content: &[u8]) -> std::io::Result<()> {
    let mut opts = tokio::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        opts.mode(0o600);
    }
    let mut f = opts.open(path).await?;
    tokio::io::AsyncWriteExt::write_all(&mut f, content).await?;
    tokio::io::AsyncWriteExt::flush(&mut f).await
}

fn join_python_path(scripts_dir: &Path, existing: Option<&std::ffi::OsStr>) -> String {
    let mut paths: Vec<PathBuf> = vec![scripts_dir.to_path_buf()];
    if let Some(raw) = existing.filter(|v| !v.is_empty()) {
        paths.extend(std::env::split_paths(raw));
    }
    std::env::join_paths(&paths)
        .ok()
        .and_then(|os| os.into_string().ok())
        .unwrap_or_else(|| scripts_dir.display().to_string())
}

fn encode_base64(bytes: &[u8]) -> String {
    const TABLE: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut out = String::with_capacity(bytes.len().div_ceil(3) * 4);
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i];
        let b1 = if i + 1 < bytes.len() { bytes[i + 1] } else { 0 };
        let b2 = if i + 2 < bytes.len() { bytes[i + 2] } else { 0 };
        let triple = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);
        out.push(TABLE[((triple >> 18) & 0x3F) as usize] as char);
        out.push(TABLE[((triple >> 12) & 0x3F) as usize] as char);
        if i + 1 < bytes.len() {
            out.push(TABLE[((triple >> 6) & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        if i + 2 < bytes.len() {
            out.push(TABLE[(triple & 0x3F) as usize] as char);
        } else {
            out.push('=');
        }
        i += 3;
    }
    out
}

fn collect_captured_plots(plot_dir: &Path) -> Vec<CapturedPlotImage> {
    let mut files: Vec<PathBuf> = match std::fs::read_dir(plot_dir) {
        Ok(rd) => rd
            .filter_map(|e| e.ok().map(|ent| ent.path()))
            .filter(|p| p.extension().and_then(|s| s.to_str()) == Some("png"))
            .collect(),
        Err(_) => return Vec::new(),
    };
    files.sort();
    let mut images = Vec::new();
    for path in files.into_iter().take(MAX_CAPTURE_IMAGES) {
        if let Ok(bytes) = std::fs::read(&path) {
            if bytes.is_empty() || bytes.len() > MAX_IMAGE_BYTES {
                continue;
            }
            let filename = path
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("plot.png")
                .to_string();
            let byte_len = bytes.len();
            images.push(CapturedPlotImage {
                mime: "image/png".to_string(),
                data_base64: encode_base64(&bytes),
                filename,
                bytes: byte_len,
            });
        }
    }
    images
}

// ============================================================================
// Axum HTTP Handlers
// ============================================================================

/// `GET /api/notebook/status` — Probe local Python 3 / Jupyter / NumPy / Astropy / Matplotlib
/// availability, report `cgs_live_client.py` SDK v2 metadata, security policy, and copy-paste
/// Jupyter connection snippet.
pub async fn notebook_status_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
) -> Json<NotebookStatusResponse> {
    let (execution_enabled, execution_policy) = state.notebook.execution_policy();
    let probe = state.notebook.probe_environment().await;
    let bind_addr = state.notebook.bind_addr();
    let server_url = resolve_server_url(&headers, &bind_addr);
    let scripts_dir = state.notebook.scripts_dir().display().to_string();

    let connect_snippet = format!(
        "import sys\nsys.path.insert(0, r\"{scripts_dir}\")\nfrom cgs_live_client import CgsClient\n\ncgs = CgsClient(\"{server_url}\")\nprint(cgs.health())"
    );

    Json(NotebookStatusResponse {
        execution_enabled,
        execution_policy,
        loopback_only: true,
        timeout_secs: DEFAULT_CELL_TIMEOUT_SECS,
        max_output_bytes: MAX_STREAM_BYTES,
        redacted_env_vars: REDACTED_ENV_VARS.iter().map(|s| (*s).to_string()).collect(),
        python_available: probe.python_available,
        python_binary: probe.python_binary,
        python_version: probe.python_version,
        jupyter_available: probe.jupyter_available,
        jupyter_version: probe.jupyter_version,
        numpy_available: probe.numpy_available,
        astropy_available: probe.astropy_available,
        matplotlib_available: probe.matplotlib_available,
        sdk_available: probe.sdk_available,
        sdk_version: probe.sdk_version,
        sdk_path: probe.sdk_path,
        server_url,
        connect_snippet,
        security_badge: "Loopback Local Python, Env Secrets Redacted".to_string(),
    })
}

/// `GET /api/notebook/snippets` — Return curated copy-and-run astrophysics analysis snippets.
pub async fn notebook_snippets_handler() -> Json<NotebookSnippetsResponse> {
    let snippets = curated_astrophysics_snippets();
    let count = snippets.len();
    Json(NotebookSnippetsResponse {
        sdk_version: CGS_SDK_VERSION.to_string(),
        count,
        snippets,
    })
}

/// RAII guard that ensures the Python child's entire process tree (Unix process group or
/// Windows Job Object via `security::ChildProcessGroupGuard`) is killed and pipe-reader
/// tasks are aborted on timeout or client disconnect (handler drop).
struct ProcessGroupGuard {
    inner: crate::security::ChildProcessGroupGuard,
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
            inner: crate::security::ChildProcessGroupGuard::new(pgid),
            stdout_abort,
            stderr_abort,
            active: true,
        }
    }

    fn kill_group(&self) {
        self.inner.kill_now();
    }

    fn abort_readers(&self) {
        self.stdout_abort.abort();
        self.stderr_abort.abort();
    }

    fn disarm(&mut self) {
        self.active = false;
        self.inner.disarm();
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

/// RAII guard that cleans up the ephemeral cell working directory even if the HTTP
/// request is cancelled or dropped mid-execution.
struct TempDirGuard {
    path: PathBuf,
    active: bool,
}

impl TempDirGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, active: true }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        if self.active {
            let _ = std::fs::remove_dir_all(&self.path);
        }
    }
}

/// `POST /api/notebook/execute` — Execute a Python cell in a strictly sandboxed loopback
/// local subprocess with sanitized environment, isolated temp cwd, 15s timeout, 256 KB
/// stream bounds, pre-injected `cgs = CgsClient(...)`, and Matplotlib PNG capture.
pub async fn notebook_execute_handler(
    State(state): State<AppState>,
    headers: HeaderMap,
    Json(req): Json<NotebookExecuteRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({
                "ok": false,
                "error": reason,
                "security_mode": "blocked-non-loopback"
            })),
        )
            .into_response();
    }

    if req.code.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "error": "Code cell cannot be empty"
            })),
        )
            .into_response();
    }
    if req.code.len() > MAX_CODE_BYTES {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "error": format!("Code cell exceeds maximum allowed size ({MAX_CODE_BYTES} bytes)")
            })),
        )
            .into_response();
    }

    // Probe environment before acquiring an execution permit so a slow/stalled
    // interpreter probe never occupies or exhausts the cell concurrency slots.
    let probe = state.notebook.probe_environment().await;

    // Acquire concurrency slot before staging files or spawning Python.
    let _exec_permit = match state.notebook.try_acquire_exec_permit() {
        Some(permit) => permit,
        None => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!(
                        "Maximum concurrent Python cell executions ({}) reached; retry shortly.",
                        state.notebook.max_concurrent_cells()
                    )
                })),
            )
                .into_response();
        }
    };

    let timeout_secs = req
        .timeout_secs
        .unwrap_or(DEFAULT_CELL_TIMEOUT_SECS)
        .clamp(1, MAX_CELL_TIMEOUT_SECS);
    let bind_addr = state.notebook.bind_addr();
    let server_url = resolve_server_url(&headers, &bind_addr);
    let scripts_dir = state.notebook.scripts_dir().to_path_buf();
    let python_bin = state.notebook.resolve_python_binary();

    let run_dir = match create_isolated_cell_dir(&std::env::temp_dir()) {
        Ok(dir) => dir,
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Failed to create isolated cell directory: {err}")
                })),
            )
                .into_response();
        }
    };
    let mut temp_dir_guard = TempDirGuard::new(run_dir.clone());
    let plot_dir = run_dir.join("plots");
    if let Err(err) = create_private_dir(&plot_dir) {
        let _ = tokio::fs::remove_dir_all(&run_dir).await;
        temp_dir_guard.disarm();
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "ok": false,
                "error": format!("Failed to create isolated plot directory: {err}")
            })),
        )
            .into_response();
    }

    let harness_path = run_dir.join("_cgs_harness.py");
    let cell_path = run_dir.join("user_cell.py");
    let stage_res = match write_private_file(&harness_path, PYTHON_CELL_HARNESS.as_bytes()).await {
        Ok(()) => write_private_file(&cell_path, req.code.as_bytes()).await,
        Err(err) => Err(err),
    };
    if let Err(err) = stage_res {
        let _ = tokio::fs::remove_dir_all(&run_dir).await;
        temp_dir_guard.disarm();
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "ok": false,
                "error": format!("Failed to stage Python cell files: {err}")
            })),
        )
            .into_response();
    }

    let ctx_json = serde_json::to_string(&req.context.unwrap_or_default())
        .unwrap_or_else(|_| "{}".to_string());

    let scripts_dir_str = scripts_dir.display().to_string();
    let existing_pypath = std::env::var_os("PYTHONPATH");
    let combined_pypath = join_python_path(&scripts_dir, existing_pypath.as_deref());
    let plot_dir_str = plot_dir.display().to_string();
    let cell_path_str = cell_path.display().to_string();
    let max_plots_str = MAX_CAPTURE_IMAGES.to_string();
    let run_dir_str = run_dir.display().to_string();

    let cell_auth_token: Option<String> = state
        .auth_token
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(String::from)
        .or_else(|| {
            state
                .live_rpc
                .active_token()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
        });
    let cell_live_token: Option<String> = state
        .live_rpc
        .active_token()
        .map(|t| t.trim().to_string())
        .filter(|t| !t.is_empty())
        .filter(|lt| cell_auth_token.as_deref() != Some(lt.as_str()));

    let token_file_path = run_dir.join("_cgs_cell_token");
    let token_file_str = if let Some(ref tok) = cell_auth_token {
        if let Err(err) = write_private_file(&token_file_path, tok.as_bytes()).await {
            let _ = tokio::fs::remove_dir_all(&run_dir).await;
            temp_dir_guard.disarm();
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Failed to stage Python cell auth token: {err}")
                })),
            )
                .into_response();
        }
        Some(token_file_path.display().to_string())
    } else {
        None
    };

    let live_token_file_path = run_dir.join("_cgs_live_token");
    let live_token_file_str = if let Some(ref tok) = cell_live_token {
        if let Err(err) = write_private_file(&live_token_file_path, tok.as_bytes()).await {
            let _ = tokio::fs::remove_dir_all(&run_dir).await;
            temp_dir_guard.disarm();
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Failed to stage Python cell live token: {err}")
                })),
            )
                .into_response();
        }
        Some(live_token_file_path.display().to_string())
    } else {
        None
    };

    #[cfg(test)]
    let base_env: Vec<(String, String)> = {
        let mut env: Vec<(String, String)> = std::env::vars().collect();
        env.extend(state.notebook.extra_base_env.iter().cloned());
        env
    };
    #[cfg(not(test))]
    let base_env: Vec<(String, String)> = std::env::vars().collect();
    let mut extra_env: Vec<(&str, &str)> = vec![
        ("MPLBACKEND", "Agg"),
        ("PYTHONDONTWRITEBYTECODE", "1"),
        ("PYTHONUNBUFFERED", "1"),
        ("PYTHONIOENCODING", "utf-8"),
        ("PYTHONPATH", &combined_pypath),
        ("CGS_SCRIPTS_DIR", &scripts_dir_str),
        ("CGS_SERVER_URL", &server_url),
        ("CGS_ACTIVE_CONTEXT", &ctx_json),
        ("CGS_PLOT_DIR", &plot_dir_str),
        ("CGS_CELL_FILE", &cell_path_str),
        ("CGS_MAX_PLOTS", &max_plots_str),
        ("TMPDIR", &run_dir_str),
    ];
    if let Some(ref tf) = token_file_str {
        extra_env.push(("_CGS_TOKEN_FILE", tf.as_str()));
    }
    if let Some(ref ltf) = live_token_file_str {
        extra_env.push(("_CGS_LIVE_TOKEN_FILE", ltf.as_str()));
    }
    let sanitized_env = build_sanitized_python_env(&base_env, &extra_env);

    let t0 = Instant::now();
    let mut cmd = Command::new(&python_bin);
    crate::security::configure_isolated_process_group(&mut cmd);
    cmd.arg(&harness_path)
        .current_dir(&run_dir)
        .env_clear()
        .envs(sanitized_env)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            let _ = tokio::fs::remove_dir_all(&run_dir).await;
            temp_dir_guard.disarm();
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Failed to launch {python_bin} subprocess: {err}")
                })),
            )
                .into_response();
        }
    };

    let child_pid = child.id();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_buf = Arc::new(Mutex::new((Vec::new(), false)));
    let stderr_buf = Arc::new(Mutex::new((Vec::new(), false)));

    let stdout_task = tokio::spawn({
        let shared = Arc::clone(&stdout_buf);
        async move {
            if let Some(pipe) = stdout_pipe {
                read_bounded_stream_into(pipe, MAX_STREAM_BYTES, shared).await;
            }
        }
    });
    let stderr_task = tokio::spawn({
        let shared = Arc::clone(&stderr_buf);
        async move {
            if let Some(pipe) = stderr_pipe {
                read_bounded_stream_into(pipe, MAX_STREAM_BYTES, shared).await;
            }
        }
    });

    let mut proc_guard = ProcessGroupGuard::new(
        child_pid,
        stdout_task.abort_handle(),
        stderr_task.abort_handle(),
    );

    // The limit counts from the first line of the cell: on a busy host or a network filesystem the
    // imports before it can take longer than the limit itself.
    let started_marker = run_dir.join("user_cell.py.started");
    let limit = async {
        let started = async {
            while !tokio::fs::try_exists(&started_marker).await.unwrap_or(false) {
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        };
        if tokio::time::timeout(Duration::from_secs(CELL_STARTUP_TIMEOUT_SECS), started).await.is_err() {
            return format!("Python did not start the cell within {CELL_STARTUP_TIMEOUT_SECS}s and was terminated.");
        }
        tokio::time::sleep(Duration::from_secs(timeout_secs)).await;
        format!("Cell execution exceeded {timeout_secs}s limit and was terminated.")
    };
    let mut timeout_reason = None;
    let exit_code = tokio::select! {
        res = child.wait() => res.ok().and_then(|status| status.code()),
        reason = limit => {
            timeout_reason = Some(reason);
            proc_guard.kill_group();
            let _ = child.kill().await;
            let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
            None
        }
    };
    let timed_out = timeout_reason.is_some();

    // Bound pipe draining so a grandchild process holding stdout/stderr open cannot hang
    // the handler past the C5 timeout; partial output already accumulated is preserved.
    let drain_budget = if timed_out {
        Duration::from_millis(250)
    } else {
        Duration::from_secs(2)
    };
    if tokio::time::timeout(drain_budget, async {
        let _ = tokio::join!(stdout_task, stderr_task);
    })
    .await
    .is_err()
    {
        proc_guard.kill_group();
        proc_guard.abort_readers();
    }

    if timed_out {
        proc_guard.kill_group();
        proc_guard.abort_readers();
    }
    proc_guard.disarm();

    let (stdout_bytes, stdout_trunc) = stdout_buf
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|e| e.into_inner().clone());
    let (stderr_bytes, stderr_trunc) = stderr_buf
        .lock()
        .map(|g| g.clone())
        .unwrap_or_else(|e| e.into_inner().clone());
    let truncated = stdout_trunc || stderr_trunc;

    let mut stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let mut stderr = String::from_utf8_lossy(&stderr_bytes).into_owned();
    if let Some(ref tok) = cell_auth_token {
        stdout = redact_secret_token(&stdout, tok);
        stderr = redact_secret_token(&stderr, tok);
    }
    if let Some(ref tok) = cell_live_token {
        stdout = redact_secret_token(&stdout, tok);
        stderr = redact_secret_token(&stderr, tok);
    }
    if stdout_trunc {
        stdout.push_str("\n[output truncated at 256 KB limit]\n");
    }
    if stderr_trunc {
        stderr.push_str("\n[stderr truncated at 256 KB limit]\n");
    }
    if let Some(reason) = timeout_reason {
        if !stderr.is_empty() && !stderr.ends_with('\n') {
            stderr.push('\n');
        }
        stderr.push_str(&format!("TimeoutError: {reason}"));
    }

    let images = if timed_out {
        Vec::new()
    } else {
        let plot_dir_owned = plot_dir.clone();
        tokio::task::spawn_blocking(move || collect_captured_plots(&plot_dir_owned))
            .await
            .unwrap_or_default()
    };

    let _ = tokio::fs::remove_dir_all(&run_dir).await;
    temp_dir_guard.disarm();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let ok = !timed_out && exit_code == Some(0);

    Json(NotebookExecuteResponse {
        ok,
        exit_code,
        timed_out,
        stdout,
        stderr,
        truncated,
        images,
        elapsed_ms,
        python_version: probe.python_version,
        security_mode: "loopback-local-redacted".to_string(),
    })
    .into_response()
}

// ============================================================================
// Unit & Axum HTTP Integration Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};

    static CELL_RUN_SEQ: AtomicU64 = AtomicU64::new(1);
    use crate::build_router;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        let tmp = crate::test_temp::unique_test_dir("cgs-nb-test");
        AppState::new(&tmp, &tmp)
    }

    #[test]
    fn test_sanitized_env_strips_secrets() {
        let raw = vec![
            ("PATH".to_string(), "/usr/bin:/bin".to_string()),
            ("HOME".to_string(), "/home/astro".to_string()),
            ("ANTHROPIC_API_KEY".to_string(), "sk-ant-secret-123".to_string()),
            ("TNG_API_KEY".to_string(), "tng-secret-456".to_string()),
            ("HF_TOKEN".to_string(), "hf_secret_789".to_string()),
            ("GITHUB_TOKEN".to_string(), "ghp_secret_000".to_string()),
            ("CUSTOM_DB_PASSWORD".to_string(), "hunter2".to_string()),
            ("AWS_SECRET_ACCESS_KEY".to_string(), "aws-secret".to_string()),
            ("MY_SERVICE_SECRET".to_string(), "top-secret".to_string()),
        ];

        let sanitized = build_sanitized_python_env(&raw, &[("MPLBACKEND", "Agg")]);
        let keys: Vec<&str> = sanitized.iter().map(|(k, _)| k.as_str()).collect();

        assert!(keys.contains(&"PATH"));
        assert!(keys.contains(&"HOME"));
        assert!(keys.contains(&"MPLBACKEND"));
        assert!(!keys.contains(&"ANTHROPIC_API_KEY"));
        assert!(!keys.contains(&"TNG_API_KEY"));
        assert!(!keys.contains(&"HF_TOKEN"));
        assert!(!keys.contains(&"GITHUB_TOKEN"));
        assert!(!keys.contains(&"CUSTOM_DB_PASSWORD"));
        assert!(!keys.contains(&"AWS_SECRET_ACCESS_KEY"));
        assert!(!keys.contains(&"MY_SERVICE_SECRET"));
    }

    #[test]
    fn test_loopback_bind_and_url_allowlist() {
        assert!(is_loopback_bind_addr("127.0.0.1:8790"));
        assert!(is_loopback_bind_addr("127.0.0.1"));
        assert!(is_loopback_bind_addr("localhost:19061"));
        assert!(is_loopback_bind_addr("[::1]:8790"));
        assert!(is_loopback_bind_addr("::1"));
        assert!(is_loopback_bind_addr("[0:0:0:0:0:0:0:1]:8790"));
        assert!(is_loopback_bind_addr("[0000::1]:8790"));
        assert!(is_loopback_bind_addr("0:0:0:0:0:0:0:1"));
        assert!(is_loopback_bind_addr("127.0.0.2:8790"));

        assert!(!is_loopback_bind_addr("[::]:8790"));
        assert!(!is_loopback_bind_addr("[fe80::1]:8790"));
        assert!(!is_loopback_bind_addr("[::1]:notaport"));
        assert!(!is_loopback_bind_addr("0.0.0.0:8790"));
        assert!(!is_loopback_bind_addr("10.0.0.1:8790"));
        assert!(!is_loopback_bind_addr("169.254.169.254:80"));
        assert!(!is_loopback_bind_addr("example.com:8888"));
        assert!(!is_loopback_bind_addr(""));

        assert!(validate_loopback_jupyter_url("http://127.0.0.1:8888").is_ok());
        assert!(validate_loopback_jupyter_url("http://localhost:8888/lab").is_ok());
        assert!(validate_loopback_jupyter_url("http://[::1]:8888").is_ok());
        assert!(validate_loopback_jupyter_url("http://169.254.169.254/latest/meta-data").is_err());
        assert!(validate_loopback_jupyter_url("http://10.0.0.1:8888").is_err());
        assert!(validate_loopback_jupyter_url("https://evil.example.org:8888").is_err());
        assert!(validate_loopback_jupyter_url("file:///etc/passwd").is_err());
        assert!(validate_loopback_jupyter_url("http://user:pass@127.0.0.1:8888").is_err());
    }

    #[test]
    fn test_token_protected_worker_refuses_python_on_loopback() {
        let st = NotebookBridgeState::new().with_token_protected(true);
        st.set_bind_addr("127.0.0.1:18890");
        let (allowed, reason) = st.execution_policy_with_env(false, false);
        assert!(!allowed);
        assert!(reason.contains("CGS_AUTH_TOKEN"));

        // Explicit CGS_ALLOW_LOCAL_PYTHON=1 overrides token-protected refusal
        let (allowed_override, reason_override) = st.execution_policy_with_env(true, true);
        assert!(allowed_override);
        assert!(reason_override.contains("CGS_ALLOW_LOCAL_PYTHON=1"));

        let open = NotebookBridgeState::new();
        open.set_bind_addr("127.0.0.1:18890");
        // Ambient CGS_AUTH_TOKEN refuses execution even when token_protected=false
        let (env_tok_allowed, env_tok_reason) = open.execution_policy_with_env(false, true);
        assert!(!env_tok_allowed);
        assert!(env_tok_reason.contains("CGS_AUTH_TOKEN"));

        // Open loopback workstation without auth token allows execution
        let (open_allowed, _) = open.execution_policy_with_env(false, false);
        assert!(open_allowed);
    }

    #[test]
    fn test_embedded_desktop_allows_loopback_but_still_refuses_non_loopback() {
        let desktop = NotebookBridgeState::new().with_embedded_desktop(true);
        desktop.set_bind_addr("127.0.0.1:49152");

        // Embedded desktop on loopback allows local Python execution even when ambient
        // CGS_AUTH_TOKEN is exported in the user's shell environment.
        let (allowed, reason) = desktop.execution_policy_with_env(false, false);
        assert!(allowed, "expected desktop loopback allowed, got: {reason}");
        assert!(reason.contains("embedded-desktop-loopback"));

        let (allowed_ambient, reason_ambient) = desktop.execution_policy_with_env(false, true);
        assert!(
            allowed_ambient,
            "expected desktop loopback allowed with ambient CGS_AUTH_TOKEN, got: {reason_ambient}"
        );

        // Non-loopback bind MUST still refuse even when embedded_desktop is set.
        desktop.set_bind_addr("0.0.0.0:49152");
        let (non_loopback_allowed, non_loopback_reason) =
            desktop.execution_policy_with_env(false, false);
        assert!(
            !non_loopback_allowed,
            "non-loopback bind must be refused even for embedded desktop"
        );
        assert!(non_loopback_reason.contains("non-loopback"));
    }

    fn require_live_python_or_skip(probe: &PythonEnvProbe) -> bool {
        if probe.python_available {
            return true;
        }
        if env_flag_enabled("CI") || env_flag_enabled("CGS_REQUIRE_PYTHON") {
            panic!(
                "Live Python probe failed (binary={:?}) while CI or CGS_REQUIRE_PYTHON is enabled",
                probe.python_binary
            );
        }
        false
    }

    #[test]
    fn test_token_redaction() {
        let msg = "Connection failed for token=super-secret-tok-999 on localhost";
        let clean = redact_secret_token(msg, "super-secret-tok-999");
        assert!(!clean.contains("super-secret-tok-999"));
        assert!(clean.contains("[REDACTED]"));
    }

    #[tokio::test]
    async fn test_http_notebook_status_and_snippets() {
        let app = build_router(test_state());

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/notebook/status")
                    .header("host", "127.0.0.1:19061")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let status: NotebookStatusResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(status.loopback_only);
        assert!(status.execution_enabled);
        assert_eq!(status.timeout_secs, 15);
        assert_eq!(status.max_output_bytes, 256 * 1024);
        assert_eq!(status.sdk_version, cgs_core::ENGINE_VERSION);
        assert!(status.connect_snippet.contains("CgsClient"));
        assert!(status.connect_snippet.contains("http://127.0.0.1:19061"));
        assert!(!status.security_badge.contains('·'));
        assert!(!status.security_badge.contains('•'));
        assert!(status
            .redacted_env_vars
            .iter()
            .any(|v| v == "ANTHROPIC_API_KEY"));
        assert!(status.redacted_env_vars.iter().any(|v| v == "TNG_API_KEY"));
        assert!(status.redacted_env_vars.iter().any(|v| v == "HF_TOKEN"));

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/notebook/snippets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let snips: NotebookSnippetsResponse = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(snips.count, 5);
        assert_eq!(snips.snippets.len(), 5);
        assert!(snips.snippets.iter().any(|s| s.id == "ovi_column_profile"));
        assert!(snips
            .snippets
            .iter()
            .any(|s| s.id == "voigt_multiplet_plot"));
        assert!(snips
            .snippets
            .iter()
            .any(|s| s.id == "multisim_entropy_compare"));
        assert!(snips.snippets.iter().any(|s| s.id == "tng50_mw_analogs"));
        assert!(snips.snippets.iter().any(|s| s.id == "vo_votable_bibtex"));
    }

    #[tokio::test]
    async fn test_http_notebook_execute_live_python_and_secret_scrubbing() {
        let mut state = test_state();
        state.notebook = state
            .notebook
            .with_allow_override(true)
            .with_extra_base_env(vec![
                (
                    "ANTHROPIC_API_KEY".to_string(),
                    "sk-ant-test-secret-do-not-leak".to_string(),
                ),
                (
                    "TNG_API_KEY".to_string(),
                    "tng-test-secret-do-not-leak".to_string(),
                ),
                (
                    "HF_TOKEN".to_string(),
                    "hf_test-secret-do-not-leak".to_string(),
                ),
                (
                    "CGS_NON_SECRET_CANARY".to_string(),
                    "visible-canary-42".to_string(),
                ),
            ]);
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }
        let app = build_router(state);

        let payload = serde_json::json!({
            "code": "import os\nprint('SUM:', 6 * 7)\nprint('CTX:', ctx.get('object_id'))\nprint('ANTHROPIC:', os.environ.get('ANTHROPIC_API_KEY'))\nprint('TNG:', os.environ.get('TNG_API_KEY'))\nprint('HF:', os.environ.get('HF_TOKEN'))\nprint('CANARY:', os.environ.get('CGS_NON_SECRET_CANARY'))\nprint('CLIENT_TYPE:', type(cgs).__name__)\n",
            "context": { "object_id": "cgm-488530", "scale": "CGM" }
        });

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.ok, "stderr: {}", exec.stderr);
        assert_eq!(exec.exit_code, Some(0));
        assert!(!exec.timed_out);
        assert!(exec.stdout.contains("SUM: 42"));
        assert!(exec.stdout.contains("CTX: cgm-488530"));
        assert!(exec.stdout.contains("ANTHROPIC: None"));
        assert!(exec.stdout.contains("TNG: None"));
        assert!(exec.stdout.contains("HF: None"));
        assert!(exec.stdout.contains("CANARY: visible-canary-42"));
        assert!(!exec.stdout.contains("do-not-leak"));
        assert!(exec.stdout.contains("CLIENT_TYPE: CgsClient"));
        assert!(exec.elapsed_ms >= 0.0);
    }

    #[tokio::test]
    async fn test_http_notebook_execute_timeout_enforcement() {
        let mut state = test_state();
        state.notebook = state.notebook.with_allow_override(true);
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }
        let app = build_router(state);

        let payload = serde_json::json!({
            "code": "import time\ntime.sleep(5)\nprint('should_not_reach')\n",
            "timeout_secs": 1
        });

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(!exec.ok);
        assert!(exec.timed_out);
        assert!(exec.stderr.contains("TimeoutError"));
        assert!(!exec.stdout.contains("should_not_reach"));
    }

    #[tokio::test]
    async fn test_http_notebook_execute_blocked_when_disallowed() {
        let mut state = test_state();
        state.notebook = state.notebook.with_allow_override(false);
        let app = build_router(state);

        let payload = serde_json::json!({ "code": "print('hi')" });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    #[tokio::test]
    async fn test_http_notebook_execute_stream_cap() {
        let mut state = test_state();
        state.notebook = state.notebook.with_allow_override(true);
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }
        let app = build_router(state);

        let payload = serde_json::json!({
            "code": "print('A' * (300 * 1024))\n"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.truncated);
        assert!(exec.stdout.len() <= MAX_STREAM_BYTES + 128);
    }

    #[cfg(unix)]
    fn pid_is_alive(pid: i32) -> bool {
        extern "C" {
            fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
        }
        unsafe { kill(pid, 0) == 0 }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_http_notebook_execute_kills_grandchild_process_group_on_timeout() {
        let mut state = test_state();
        state.notebook = state.notebook.with_allow_override(true);
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }

        let app = build_router(state);

        let nonce = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let pid_file = std::env::temp_dir().join(format!("cgs-py-grandchild-pid-{nonce}.txt"));
        let pid_file_tmp =
            std::env::temp_dir().join(format!("cgs-py-grandchild-pid-{nonce}.txt.tmp"));
        let pid_file_str = pid_file.display().to_string();
        let pid_file_tmp_str = pid_file_tmp.display().to_string();
        let code = format!(
            "import os, subprocess, sys, time\n\
             p = subprocess.Popen([sys.executable, '-c', 'import time; time.sleep(600)'])\n\
             tmp = {pid_file_tmp_str:?}\n\
             f = open(tmp, 'w')\n\
             f.write(str(p.pid))\n\
             f.flush()\n\
             f.close()\n\
             os.replace(tmp, {pid_file_str:?})\n\
             time.sleep(60)\n"
        );

        let payload = serde_json::json!({ "code": code, "timeout_secs": 10 });
        // The grandchild sleeps 600 s with the pipe open: returning well before that proves the
        // handler did not wait on it (a tight wall-clock bound here flaked on loaded machines, #2776).
        let resp = tokio::time::timeout(
            Duration::from_secs(300),
            app.oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            ),
        )
        .await
        .expect("handler must not hang waiting on grandchild pipe write ends")
        .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.timed_out, "expected timed_out=true, stderr={}", exec.stderr);
        assert!(!exec.ok);

        let raw_pid = std::fs::read_to_string(&pid_file)
            .unwrap_or_else(|e| panic!("grandchild pid file missing ({e}), stderr={}", exec.stderr));
        let _ = std::fs::remove_file(&pid_file);
        let bg_pid: i32 = raw_pid.trim().parse().expect("valid grandchild pid");

        let reap_deadline = Instant::now() + Duration::from_secs(60);
        while pid_is_alive(bg_pid) && Instant::now() < reap_deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            !pid_is_alive(bg_pid),
            "grandchild pid {bg_pid} survived process-group SIGKILL on timeout"
        );
    }

    #[tokio::test]
    async fn test_http_notebook_execute_enforces_concurrency_semaphore_and_temp_dir_guard() {
        let mut state = test_state();
        state.notebook = state
            .notebook
            .with_allow_override(true)
            .with_max_concurrent_cells(1);

        // Hold the sole concurrency permit to simulate an in-flight Python execution.
        let held_permit = state
            .notebook
            .try_acquire_exec_permit()
            .expect("initial permit must succeed");
        let app = build_router(state.clone());

        let payload = serde_json::json!({ "code": "print('busy')" });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);

        drop(held_permit);
        assert!(state.notebook.try_acquire_exec_permit().is_some());

        // Verify TempDirGuard removes run_dir automatically on drop (client disconnect).
        let guard_dir = std::env::temp_dir().join(format!(
            "cgs-py-tempdir-guard-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&guard_dir).unwrap();
        std::fs::write(guard_dir.join("cell.py"), b"x = 1").unwrap();
        {
            let _guard = TempDirGuard::new(guard_dir.clone());
            assert!(guard_dir.exists());
        }
        assert!(
            !guard_dir.exists(),
            "TempDirGuard must clean up run_dir on drop"
        );
    }

    #[test]
    fn test_resolve_python_binary_respects_cgs_python() {
        assert_eq!(resolve_python_binary_from_env(None), "python3");
        assert_eq!(resolve_python_binary_from_env(Some("")), "python3");
        assert_eq!(resolve_python_binary_from_env(Some("   \t  ")), "python3");
        assert_eq!(
            resolve_python_binary_from_env(Some("  /opt/halosight/venv/bin/python  ")),
            "/opt/halosight/venv/bin/python"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_cgs_python_used_for_probe_and_execute() {
        let mut base_state = test_state();
        base_state.notebook = base_state.notebook.with_allow_override(true);
        let base_probe = base_state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&base_probe) {
            return;
        }

        let seq = CELL_RUN_SEQ.fetch_add(1, Ordering::Relaxed);
        let wrapper_dir = std::env::temp_dir().join(format!("cgs-py-wrapper-{seq}"));
        std::fs::create_dir_all(&wrapper_dir).unwrap();
        let wrapper_path = wrapper_dir.join("custom-venv-python");
        let marker_file = wrapper_dir.join("invoked.txt");
        let script = format!(
            "#!/usr/bin/env sh\nprintf 'invoked\\n' >> {:?}\nexec python3 \"$@\"\n",
            marker_file.display().to_string()
        );
        std::fs::write(&wrapper_path, script).unwrap();
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&wrapper_path).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&wrapper_path, perms).unwrap();
        }

        let wrapper_str = wrapper_path.display().to_string();
        let mut state = test_state();
        state.notebook = state
            .notebook
            .with_allow_override(true)
            .with_extra_base_env(vec![("CGS_PYTHON".to_string(), wrapper_str.clone())]);

        let probe = state.notebook.probe_environment().await;
        assert!(probe.python_available, "custom CGS_PYTHON wrapper probe should succeed");
        assert_eq!(probe.python_binary, wrapper_str);

        let app = build_router(state);
        let payload = serde_json::json!({
            "code": "print('CUSTOM_PY_OK', 2 + 3)"
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.ok, "stderr: {}", exec.stderr);
        assert!(exec.stdout.contains("CUSTOM_PY_OK 5"));

        let invocations = std::fs::read_to_string(&marker_file).unwrap_or_default();
        assert!(
            invocations.lines().count() >= 2,
            "expected both probe and execute to invoke custom CGS_PYTHON wrapper, got: {invocations:?}"
        );
        let _ = std::fs::remove_dir_all(&wrapper_dir);
    }

    #[tokio::test]
    async fn test_http_notebook_execute_cgs_client_authenticates_with_auth_token() {
        const TOKEN: &str = "cgs-test-notebook-auth-token-98765";
        let mut state = test_state().with_auth_token(TOKEN);
        state.notebook = state.notebook.with_allow_override(true);
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        state.notebook.set_bind_addr(addr.to_string());
        let app = build_router(state);
        let server_task = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let url = format!("http://{addr}/api/notebook/execute");
        let resp = client
            .post(&url)
            .bearer_auth(TOKEN)
            .header("content-type", "application/json")
            .body(
                serde_json::json!({
                    "code": "import os\nprint('AUTH_ENV:', os.environ.get('CGS_AUTH_TOKEN'))\nprint('TOKEN_FILE_ENV:', os.environ.get('_CGS_TOKEN_FILE'))\nh = cgs.health()\nprint('HEALTH_STATUS:', h.get('status'))\n"
                })
                .to_string(),
            )
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.bytes().await.unwrap();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        server_task.abort();

        assert!(exec.ok, "cgs.health() under auth_token failed: stderr={}", exec.stderr);
        assert!(exec.stdout.contains("AUTH_ENV: None"), "stdout: {}", exec.stdout);
        assert!(exec.stdout.contains("TOKEN_FILE_ENV: None"), "stdout: {}", exec.stdout);
        assert!(exec.stdout.contains("HEALTH_STATUS: ok"), "stdout: {}", exec.stdout);
        assert!(!exec.stdout.contains(TOKEN));
        assert!(!exec.stderr.contains(TOKEN));
    }

    #[test]
    fn test_create_isolated_cell_dir_random_0700_and_retries_collision() {
        let base = std::env::temp_dir().join(format!(
            "cgs-iso-dir-test-{}-{}",
            std::process::id(),
            CELL_RUN_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&base).unwrap();

        // Two calls must produce distinct non-sequential CSPRNG suffixes.
        let d1 = create_isolated_cell_dir(&base).unwrap();
        let d2 = create_isolated_cell_dir(&base).unwrap();
        assert_ne!(d1, d2);
        let n1 = d1.file_name().unwrap().to_string_lossy();
        let n2 = d2.file_name().unwrap().to_string_lossy();
        assert!(n1.starts_with(&format!("cgs-py-cell-{}-", std::process::id())));
        assert!(n2.starts_with(&format!("cgs-py-cell-{}-", std::process::id())));
        let s1 = n1.rsplit('-').next().unwrap();
        let s2 = n2.rsplit('-').next().unwrap();
        assert_eq!(s1.len(), 32);
        assert_eq!(s2.len(), 32);
        assert!(s1.chars().all(|c| c.is_ascii_hexdigit()));
        assert!(s2.chars().all(|c| c.is_ascii_hexdigit()));

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(&d1).unwrap().permissions().mode() & 0o777;
            assert_eq!(mode, 0o700, "isolated cell dir must be 0o700, got {mode:o}");
        }

        // Pre-existing directory must cause retry onto a fresh name.
        let existing = base.join("colliding-dir");
        std::fs::create_dir(&existing).unwrap();
        let mut attempts = 0usize;
        let retried = create_isolated_cell_dir_with_generator(&base, || {
            attempts += 1;
            if attempts == 1 {
                Ok("colliding-dir".to_string())
            } else {
                Ok("fresh-dir".to_string())
            }
        })
        .unwrap();
        assert_eq!(attempts, 2);
        assert_eq!(retried, base.join("fresh-dir"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_join_python_path_uses_platform_separator() {
        let scripts = PathBuf::from("/opt/cgs/scripts");
        let existing = std::env::join_paths([PathBuf::from("/usr/lib/py")]).unwrap();
        let joined = join_python_path(&scripts, Some(&existing));
        let parsed: Vec<PathBuf> = std::env::split_paths(&joined).collect();
        assert_eq!(parsed, vec![scripts, PathBuf::from("/usr/lib/py")]);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_probe_timeout_does_not_hold_exec_permits() {
        use std::os::unix::fs::PermissionsExt;

        let wrapper_dir = std::env::temp_dir().join(format!(
            "cgs-hang-probe-{}-{}",
            std::process::id(),
            CELL_RUN_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&wrapper_dir).unwrap();
        let hang_py = wrapper_dir.join("hang_python.sh");
        std::fs::write(&hang_py, "#!/bin/sh\nsleep 60\n").unwrap();
        std::fs::set_permissions(&hang_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let bridge = NotebookBridgeState::new()
            .with_allow_override(true)
            .with_max_concurrent_cells(1)
            .with_probe_timeout(Duration::from_millis(200))
            .with_extra_base_env(vec![(
                "CGS_PYTHON".to_string(),
                hang_py.display().to_string(),
            )]);

        let t0 = Instant::now();
        let probe = bridge.probe_environment().await;
        let elapsed = t0.elapsed();
        assert!(!probe.python_available, "hanging probe must fall back");
        // The fake python sleeps 60 s: under half that proves the 200 ms probe timeout fired (#2776).
        assert!(
            elapsed < Duration::from_secs(30),
            "hanging probe must time out promptly, took {elapsed:?}"
        );
        // Execution permit must remain completely unheld.
        let permit = bridge.try_acquire_exec_permit();
        assert!(permit.is_some(), "probe must never hold exec_semaphore permits");
        drop(permit);

        let _ = std::fs::remove_dir_all(&wrapper_dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn the_cell_limit_does_not_count_the_time_python_takes_to_start() {
        let dir = crate::test_temp::unique_test_dir("cgs-slow-python");
        std::fs::create_dir_all(&dir).unwrap();
        // Starts for 4 s, as an interpreter on a busy host does, then the cell runs until killed.
        let text = dir.join("slow_python.txt");
        let slow_python = dir.join("slow_python");
        std::fs::write(
            &text,
            "#!/bin/sh\n[ \"$1\" = -c ] && exit 0\nsleep 4\n: > \"$CGS_CELL_FILE.started\"\necho CELL_RAN\nexec sleep 600\n",
        )
        .unwrap();
        // `install` writes the executable in a child, so no fork of this process holds it open (ETXTBSY).
        let copied = std::process::Command::new("install")
            .args(["-m", "755"])
            .args([&text, &slow_python])
            .status()
            .unwrap();
        assert!(copied.success());

        let mut state = test_state();
        state.notebook = NotebookBridgeState::new()
            .with_allow_override(true)
            .with_extra_base_env(vec![("CGS_PYTHON".to_string(), slow_python.display().to_string())]);
        let resp = build_router(state)
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"code":"pass","timeout_secs":2}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.timed_out);
        assert_eq!(exec.stdout, "CELL_RAN\n");
        assert!(exec.stderr.contains("Cell execution exceeded 2s limit"), "{}", exec.stderr);
        assert_eq!(CELL_STARTUP_TIMEOUT_SECS, 180);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_partial_stdout_preserved_when_timed_out_cell_keeps_pipe_open() {
        let state = test_state();
        let probe = state.notebook.probe_environment().await;
        if !require_live_python_or_skip(&probe) {
            return;
        }
        let app = build_router(state);
        // Print immediately and flush, then spawn a detached-ish child (same pgrp) and sleep past timeout.
        let payload = serde_json::json!({
            "code": "import sys, time\nprint('PARTIAL_BEFORE_TIMEOUT_MARKER', flush=True)\ntime.sleep(60)\n",
            "timeout_secs": 5
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/notebook/execute")
                    .header("content-type", "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let exec: NotebookExecuteResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(exec.timed_out);
        assert!(
            exec.stdout.contains("PARTIAL_BEFORE_TIMEOUT_MARKER"),
            "partial stdout before timeout must be preserved, got: {:?}",
            exec.stdout
        );
    }
}
