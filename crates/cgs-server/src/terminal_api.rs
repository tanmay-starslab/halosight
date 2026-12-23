//! Opt-In Local Terminal & CLI Workbench API (`crates/cgs-server/src/terminal_api.rs`).
//!
//! Phase B — Agentic Astrophysics Workbench:
//! Provides a strictly opt-in, loopback- and token-gated local command execution endpoint
//! so researchers can run `cgs` CLI commands, local Python scripts, and HPC job queries
//! directly from the HaloSight Terminal Drawer and save outputs as artifacts.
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
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU32, AtomicU64, AtomicUsize, Ordering},
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::broadcast;
use tokio_util::io::ReaderStream;
use tokio_util::sync::CancellationToken;

/// Environment variable that must be set (`=1`) to opt in to local terminal execution.
pub const ENABLE_LOCAL_TERMINAL_ENV: &str = "CGS_ENABLE_LOCAL_TERMINAL";
/// Optional environment variable pointing to a Python/Mamba/Conda environment prefix to auto-activate.
pub const PYTHON_ENV_PREFIX_VAR: &str = "CGS_PYTHON_ENV";
/// Hard combined output cap (512 KiB) across stdout + stderr per execution.
pub const MAX_OUTPUT_BYTES: usize = 512 * 1024;
/// Maximum accepted command string length (16 KiB).
pub const MAX_COMMAND_BYTES: usize = 16 * 1024;
/// Default command timeout in seconds.
pub const DEFAULT_TIMEOUT_SECS: u64 = 30;
/// Maximum allowed command timeout in seconds.
pub const MAX_TIMEOUT_SECS: u64 = 60;
/// Maximum concurrent interactive terminal sessions.
pub const MAX_TERMINAL_SESSIONS: usize = 16;
/// Maximum concurrent stateless `POST /api/terminal/exec` executions.
pub const MAX_CONCURRENT_STATELESS_EXECS: usize = 8;
/// Maximum buffered chunks retained per session ring buffer.
pub const MAX_SESSION_RING_CHUNKS: usize = 512;
/// Maximum buffered bytes retained per session ring buffer (512 KiB).
pub const MAX_SESSION_RING_BYTES: usize = 512 * 1024;
/// Capacity of the per-session real-time SSE broadcast channel.
pub const SESSION_STREAM_CHANNEL_CAP: usize = 256;
/// Maximum concurrent terminal SSE subscribers across all sessions.
pub const MAX_TERMINAL_SSE_CLIENTS: usize = 32;
/// Keep-alive comment interval for SSE terminal streams.
const SSE_KEEPALIVE_SECS: u64 = 15;
/// Maximum time to wait when writing/flushing an SSE frame into the duplex pipe.
const SSE_WRITE_TIMEOUT: Duration = Duration::from_secs(10);

/// Pre-built quick-command snippet for astrophysics & cluster workflows.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TerminalQuickSnippet {
    pub id: String,
    pub label: String,
    pub category: String,
    pub command: String,
    pub description: String,
}

/// Canonical quick-command snippets exposed to the Science Terminal Workbench.
pub fn quick_command_snippets() -> Vec<TerminalQuickSnippet> {
    vec![
        TerminalQuickSnippet {
            id: "squeue-me".to_string(),
            label: "squeue --me".to_string(),
            category: "Slurm".to_string(),
            command: "squeue --me".to_string(),
            description: "List active and queued Slurm jobs for the current user".to_string(),
        },
        TerminalQuickSnippet {
            id: "sinfo-s".to_string(),
            label: "sinfo -s".to_string(),
            category: "Slurm".to_string(),
            command: "sinfo -s".to_string(),
            description: "Summarize Slurm cluster partitions and node availability".to_string(),
        },
        TerminalQuickSnippet {
            id: "yt-version".to_string(),
            label: "yt version".to_string(),
            category: "Astrophysics".to_string(),
            command: r#"python3 -c "import yt; print(yt.__version__)""#.to_string(),
            description: "Verify the active Python environment and yt version".to_string(),
        },
        TerminalQuickSnippet {
            id: "cgs-cli-help".to_string(),
            label: "cgs-cli --help".to_string(),
            category: "HaloSight".to_string(),
            command: "cgs-cli --help".to_string(),
            description: "Display HaloSight CLI subcommands and usage".to_string(),
        },
        TerminalQuickSnippet {
            id: "ls-lh".to_string(),
            label: "ls -lh".to_string(),
            category: "Workspace".to_string(),
            command: "ls -lh".to_string(),
            description: "List files and sizes in the current working directory".to_string(),
        },
    ]
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

/// Detected Python/Mamba/Conda environment prefix ready for PATH activation.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ActivatedPythonEnv {
    pub prefix: PathBuf,
    pub bin_dir: PathBuf,
    pub name: String,
    pub kind: &'static str,
}

fn inspect_python_env_dir(prefix: &Path) -> Option<ActivatedPythonEnv> {
    let canonical =
        crate::security::strip_windows_verbatim_prefix(std::fs::canonicalize(prefix).ok()?);
    if !canonical.is_dir() {
        return None;
    }
    #[cfg(windows)]
    let bin_dir = {
        let scripts = canonical.join("Scripts");
        if scripts.is_dir() {
            scripts
        } else {
            canonical.join("bin")
        }
    };
    #[cfg(not(windows))]
    let bin_dir = canonical.join("bin");

    if !bin_dir.is_dir() {
        return None;
    }
    let name = canonical
        .file_name()
        .and_then(|s| s.to_str())
        .filter(|s| !s.is_empty())
        .unwrap_or("python-env")
        .to_string();
    let kind = if canonical.join("conda-meta").is_dir() {
        "conda"
    } else {
        "venv"
    };
    Some(ActivatedPythonEnv {
        prefix: canonical,
        bin_dir,
        name,
        kind,
    })
}

/// Output chunk stored in a per-session bounded ring buffer.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct TerminalOutputChunk {
    pub seq: u64,
    pub command_id: u64,
    pub stream: String,
    pub text: String,
    pub timestamp_ms: u64,
}

/// Bounded ring buffer enforcing strict chunk-count and byte-size caps per terminal session.
#[derive(Debug)]
pub struct TerminalRingBuffer {
    chunks: VecDeque<TerminalOutputChunk>,
    next_seq: u64,
    total_bytes: usize,
    max_bytes: usize,
    max_chunks: usize,
    dropped_chunks: u64,
}

impl TerminalRingBuffer {
    pub fn new(max_bytes: usize, max_chunks: usize) -> Self {
        Self {
            chunks: VecDeque::new(),
            next_seq: 1,
            total_bytes: 0,
            max_bytes: max_bytes.max(1024),
            max_chunks: max_chunks.max(8),
            dropped_chunks: 0,
        }
    }

    pub fn push(&mut self, command_id: u64, stream: &str, text: String) -> u64 {
        self.push_and_clone(command_id, stream, text).seq
    }

    pub fn push_and_clone(
        &mut self,
        command_id: u64,
        stream: &str,
        text: String,
    ) -> TerminalOutputChunk {
        let mut bounded_text = text;
        if bounded_text.len() > self.max_bytes {
            let mut cut = self.max_bytes;
            while cut > 0 && !bounded_text.is_char_boundary(cut) {
                cut -= 1;
            }
            bounded_text.truncate(cut);
        }
        let chunk_bytes = bounded_text.len();
        while !self.chunks.is_empty()
            && (self.chunks.len() >= self.max_chunks
                || self.total_bytes.saturating_add(chunk_bytes) > self.max_bytes)
        {
            if let Some(evicted) = self.chunks.pop_front() {
                self.total_bytes = self.total_bytes.saturating_sub(evicted.text.len());
                self.dropped_chunks = self.dropped_chunks.saturating_add(1);
            }
        }
        let seq = self.next_seq;
        self.next_seq = self.next_seq.saturating_add(1);
        self.total_bytes = self.total_bytes.saturating_add(chunk_bytes);
        let chunk = TerminalOutputChunk {
            seq,
            command_id,
            stream: stream.to_string(),
            text: bounded_text,
            timestamp_ms: now_epoch_ms(),
        };
        self.chunks.push_back(chunk.clone());
        chunk
    }

    pub fn since(&self, since_seq: Option<u64>) -> Vec<TerminalOutputChunk> {
        let floor = since_seq.unwrap_or(0);
        self.chunks
            .iter()
            .filter(|c| c.seq > floor)
            .cloned()
            .collect()
    }

    pub fn clear(&mut self) {
        self.chunks.clear();
        self.total_bytes = 0;
    }

    pub fn next_seq(&self) -> u64 {
        self.next_seq
    }

    pub fn total_bytes(&self) -> usize {
        self.total_bytes
    }

    pub fn max_bytes(&self) -> usize {
        self.max_bytes
    }

    pub fn dropped_chunks(&self) -> u64 {
        self.dropped_chunks
    }

    pub fn len(&self) -> usize {
        self.chunks.len()
    }

    pub fn is_empty(&self) -> bool {
        self.chunks.is_empty()
    }
}

/// Cwd confinement validation error.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum CwdConfinementError {
    NotFound(String),
    OutsideAllowedRoots(String),
}

/// Validate that `target` exists, is a directory, and resolves (after symlink canonicalization)
/// inside at least one of `allowed_roots`.
///
/// Delegates to `security::validate_confined_local_path` so Windows UNC/verbatim/device prefixes
/// and `..` traversal components are rejected before `std::fs::canonicalize()`, and error messages
/// redact full host paths to basename only.
pub fn validate_confined_cwd(
    target: &Path,
    allowed_roots: &[PathBuf],
) -> Result<PathBuf, CwdConfinementError> {
    if allowed_roots.is_empty() {
        return Err(CwdConfinementError::OutsideAllowedRoots(
            "No allowed workspace roots are configured.".to_string(),
        ));
    }
    let Some(raw) = target.to_str() else {
        return Err(CwdConfinementError::NotFound(
            "Requested working directory path is not valid UTF-8.".to_string(),
        ));
    };
    let canonical = crate::security::validate_confined_local_path(raw, allowed_roots, false)
        .map_err(|msg| {
            if msg.contains("not found or inaccessible") {
                CwdConfinementError::NotFound(msg)
            } else {
                CwdConfinementError::OutsideAllowedRoots(msg)
            }
        })?;
    if !canonical.is_dir() {
        let label = crate::security::sanitized_path_label(&canonical);
        return Err(CwdConfinementError::NotFound(format!(
            "Requested working directory '{label}' is not a directory."
        )));
    }
    Ok(crate::security::strip_windows_verbatim_prefix(canonical))
}

struct TerminalSessionInner {
    label: String,
    cwd: PathBuf,
    activate_env: bool,
    python_env: Option<ActivatedPythonEnv>,
    running: bool,
    active_command: Option<String>,
    active_cancel: Option<CancellationToken>,
    active_process_guard: Option<Arc<crate::security::ChildProcessGroupGuard>>,
    command_seq: u64,
    clear_epoch: u64,
    last_exit_code: Option<i32>,
    updated_at_ms: u64,
    ring: TerminalRingBuffer,
}

/// Real-time Server-Sent Events (SSE) payload emitted by an interactive terminal session.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "type", rename_all = "snake_case")]
pub enum TerminalStreamEvent {
    /// Initial state snapshot sent immediately upon SSE subscription.
    Snapshot {
        session_id: String,
        label: String,
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        active_env: Option<String>,
        running: bool,
        next_seq: u64,
    },
    /// Incremental command / stdout / stderr / system output chunk.
    Chunk(TerminalOutputChunk),
    /// Session execution lifecycle update (command started, exited, interrupted, cancelled, timed out).
    Status {
        session_id: String,
        cwd: String,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        active_env: Option<String>,
        running: bool,
        #[serde(default, skip_serializing_if = "Option::is_none")]
        exit_code: Option<i32>,
        #[serde(default)]
        interrupted: bool,
        #[serde(default)]
        cancelled: bool,
        #[serde(default)]
        timed_out: bool,
        next_seq: u64,
    },
    /// Output ring buffer cleared.
    Cleared {
        session_id: String,
        next_seq: u64,
    },
    /// Session deleted or shut down.
    Closed {
        session_id: String,
    },
}

/// Interactive terminal session with cwd tracking, bounded output ring buffer,
/// real-time SSE broadcast channel, active cancellation/interrupt support, and
/// guaranteed process-group cleanup on drop.
pub struct TerminalSession {
    pub id: String,
    pub created_at_ms: u64,
    inner: Mutex<TerminalSessionInner>,
    active_pgid: Arc<AtomicU32>,
    active_interrupted: Arc<AtomicBool>,
    exec_lock: Arc<tokio::sync::Mutex<()>>,
    events_tx: broadcast::Sender<TerminalStreamEvent>,
}

impl TerminalSession {
    fn new(
        id: String,
        label: String,
        cwd: PathBuf,
        activate_env: bool,
        python_env: Option<ActivatedPythonEnv>,
    ) -> Self {
        let now = now_epoch_ms();
        let (events_tx, _) = broadcast::channel(SESSION_STREAM_CHANNEL_CAP);
        Self {
            id,
            created_at_ms: now,
            inner: Mutex::new(TerminalSessionInner {
                label,
                cwd,
                activate_env,
                python_env,
                running: false,
                active_command: None,
                active_cancel: None,
                active_process_guard: None,
                command_seq: 0,
                clear_epoch: 0,
                last_exit_code: None,
                updated_at_ms: now,
                ring: TerminalRingBuffer::new(MAX_SESSION_RING_BYTES, MAX_SESSION_RING_CHUNKS),
            }),
            active_pgid: Arc::new(AtomicU32::new(0)),
            active_interrupted: Arc::new(AtomicBool::new(false)),
            exec_lock: Arc::new(tokio::sync::Mutex::new(())),
            events_tx,
        }
    }

    /// Append a chunk to the bounded ring buffer and broadcast it to live SSE subscribers.
    fn push_chunk(&self, command_id: u64, stream: &str, text: String) -> Option<TerminalOutputChunk> {
        if text.is_empty() {
            return None;
        }
        let chunk = {
            let mut guard = self.lock_inner();
            let c = guard.ring.push_and_clone(command_id, stream, text);
            guard.updated_at_ms = now_epoch_ms();
            c
        };
        let _ = self.events_tx.send(TerminalStreamEvent::Chunk(chunk.clone()));
        Some(chunk)
    }

    /// Broadcast a status transition event to all live SSE subscribers.
    fn emit_status(
        &self,
        exit_code: Option<i32>,
        interrupted: bool,
        cancelled: bool,
        timed_out: bool,
    ) {
        let event = {
            let guard = self.lock_inner();
            TerminalStreamEvent::Status {
                session_id: self.id.clone(),
                cwd: guard.cwd.to_string_lossy().to_string(),
                active_env: guard.python_env.as_ref().map(|e| e.name.clone()),
                running: guard.running,
                exit_code,
                interrupted,
                cancelled,
                timed_out,
                next_seq: guard.ring.next_seq(),
            }
        };
        let _ = self.events_tx.send(event);
    }

    /// Send `SIGINT` (Ctrl+C) to the currently running process group in this session.
    /// Returns `true` if a running process group was signaled.
    pub fn interrupt_active(&self) -> bool {
        let pgid = self.active_pgid.load(Ordering::Acquire);
        if pgid > 1 && interrupt_process_group(pgid) {
            self.active_interrupted.store(true, Ordering::Release);
            let cmd_id = self.lock_inner().command_seq;
            let _ = self.push_chunk(cmd_id, "system", "^C (SIGINT)".to_string());
            return true;
        }
        false
    }

    /// Cancel any running command in this session and terminate its process tree immediately.
    pub fn cancel_active(&self) -> bool {
        let mut had_active = false;
        let process_guard = {
            let mut guard = self.lock_inner();
            if let Some(token) = guard.active_cancel.take() {
                token.cancel();
                had_active = true;
            }
            guard.active_process_guard.take()
        };
        let pgid = self.active_pgid.swap(0, Ordering::AcqRel);
        if let Some(pg) = process_guard {
            pg.kill_now();
            had_active = true;
        } else if pgid > 1 {
            crate::security::kill_process_group(pgid);
            had_active = true;
        }
        had_active
    }

    fn lock_inner(&self) -> std::sync::MutexGuard<'_, TerminalSessionInner> {
        self.inner.lock().unwrap_or_else(|poisoned| {
            tracing::warn!(
                session_id = %self.id,
                "recovering poisoned terminal session mutex"
            );
            poisoned.into_inner()
        })
    }

    fn summary(&self) -> TerminalSessionSummary {
        let guard = self.lock_inner();
        TerminalSessionSummary {
            id: self.id.clone(),
            label: guard.label.clone(),
            cwd: guard.cwd.to_string_lossy().to_string(),
            activate_env: guard.activate_env,
            active_env: guard.python_env.as_ref().map(|e| e.name.clone()),
            active_env_prefix: guard
                .python_env
                .as_ref()
                .map(|e| e.prefix.to_string_lossy().to_string()),
            running: guard.running,
            active_command: guard.active_command.clone(),
            command_count: guard.command_seq,
            last_exit_code: guard.last_exit_code,
            buffered_bytes: guard.ring.total_bytes(),
            next_seq: guard.ring.next_seq(),
            created_at_ms: self.created_at_ms,
            updated_at_ms: guard.updated_at_ms,
        }
    }
}

impl Drop for TerminalSession {
    fn drop(&mut self) {
        let _ = self.cancel_active();
        let _ = self.events_tx.send(TerminalStreamEvent::Closed {
            session_id: self.id.clone(),
        });
    }
}

/// Shared state stored in `AppState` for the opt-in Local Terminal & Interactive Workbench API.
#[derive(Clone)]
pub struct TerminalState {
    /// Deterministic test override for `CGS_ENABLE_LOCAL_TERMINAL` so unit tests do not
    /// race on process-global environment variables.
    enabled_override: Option<bool>,
    /// Optional working directory override for deterministic tests. The overrides are boxed to
    /// keep `AppState` small: a debug `build_router` holds hundreds of copies on the stack.
    cwd_override: Option<Box<Path>>,
    /// Optional allowed workspace roots override for deterministic cwd-confinement tests.
    allowed_roots_override: Option<Box<[PathBuf]>>,
    /// Deterministic test override for `CGS_DATA_ROOTS` so parallel tests do not race on env vars.
    data_roots_env_override: Option<Box<std::ffi::OsStr>>,
    /// Optional Python/Mamba environment prefix override for deterministic env tests.
    python_env_override: Option<Box<Path>>,
    /// Test override: run the PTY shell as `/bin/sh` with this `HOME`, so the user's rc files do not run.
    shell_home_override: Option<Box<Path>>,
    /// Active interactive terminal sessions keyed by session ID.
    sessions: Arc<RwLock<HashMap<String, Arc<TerminalSession>>>>,
    /// Monotonic counter for session IDs.
    next_session_seq: Arc<AtomicU64>,
    /// Active concurrent SSE subscriber count.
    active_sse_clients: Arc<AtomicUsize>,
    /// Concurrency semaphore bounding simultaneous `POST /api/terminal/exec` requests.
    stateless_exec_sem: Arc<tokio::sync::Semaphore>,
}

/// RAII guard tracking an active terminal SSE subscriber slot.
pub(crate) struct TerminalSseClientGuard {
    counter: Arc<AtomicUsize>,
}

impl TerminalSseClientGuard {
    fn try_acquire(counter: &Arc<AtomicUsize>, cap: usize) -> Option<Self> {
        let mut cur = counter.load(Ordering::Acquire);
        loop {
            if cur >= cap {
                return None;
            }
            match counter.compare_exchange_weak(
                cur,
                cur + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => {
                    return Some(Self {
                        counter: Arc::clone(counter),
                    })
                }
                Err(actual) => cur = actual,
            }
        }
    }
}

impl Drop for TerminalSseClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

impl Default for TerminalState {
    fn default() -> Self {
        Self::new()
    }
}

impl TerminalState {
    pub fn new() -> Self {
        Self {
            enabled_override: None,
            cwd_override: None,
            allowed_roots_override: None,
            data_roots_env_override: None,
            python_env_override: None,
            shell_home_override: None,
            sessions: Arc::new(RwLock::new(HashMap::new())),
            next_session_seq: Arc::new(AtomicU64::new(1)),
            active_sse_clients: Arc::new(AtomicUsize::new(0)),
            stateless_exec_sem: Arc::new(tokio::sync::Semaphore::new(
                MAX_CONCURRENT_STATELESS_EXECS,
            )),
        }
    }

    /// Atomically acquire a terminal SSE subscriber slot up to `MAX_TERMINAL_SSE_CLIENTS`.
    pub(crate) fn try_acquire_sse_client(&self) -> Option<TerminalSseClientGuard> {
        TerminalSseClientGuard::try_acquire(&self.active_sse_clients, MAX_TERMINAL_SSE_CLIENTS)
    }

    /// Current number of active terminal SSE subscribers.
    pub fn active_sse_client_count(&self) -> usize {
        self.active_sse_clients.load(Ordering::Acquire)
    }

    /// Override opt-in flag explicitly (primarily for deterministic security tests).
    pub fn with_enabled_override(mut self, enabled: bool) -> Self {
        self.enabled_override = Some(enabled);
        self
    }

    /// Override default working directory.
    pub fn with_cwd_override(mut self, cwd: impl Into<PathBuf>) -> Self {
        self.cwd_override = Some(crate::security::strip_windows_verbatim_prefix(cwd.into()).into());
        self
    }

    /// Override allowed cwd confinement roots (for deterministic tests).
    pub fn with_allowed_roots_override(mut self, roots: Vec<PathBuf>) -> Self {
        self.allowed_roots_override = Some(roots.into());
        self
    }

    /// Override `CGS_DATA_ROOTS` value deterministically without mutating process-global env vars.
    #[cfg(test)]
    pub fn with_data_roots_env_override(mut self, raw: impl Into<std::ffi::OsString>) -> Self {
        self.data_roots_env_override = Some(raw.into().into());
        self
    }

    /// Override auto-activated Python/Mamba environment prefix (for deterministic tests).
    pub fn with_python_env_override(mut self, prefix: impl Into<PathBuf>) -> Self {
        self.python_env_override = Some(prefix.into().into());
        self
    }

    /// Run the PTY shell as `/bin/sh` with an isolated `HOME` (for deterministic tests).
    #[cfg(test)]
    pub fn with_shell_home_override(mut self, home: impl Into<PathBuf>) -> Self {
        self.shell_home_override = Some(home.into().into());
        self
    }

    /// The interactive shell of the PTY route and, in tests, its isolated `HOME`.
    pub(crate) fn pty_shell(&self) -> (String, Option<&Path>) {
        match self.shell_home_override.as_deref() {
            Some(home) => ("/bin/sh".to_string(), Some(home)),
            None => (resolve_shell(), None),
        }
    }

    fn read_sessions(
        &self,
    ) -> std::sync::RwLockReadGuard<'_, HashMap<String, Arc<TerminalSession>>> {
        self.sessions.read().unwrap_or_else(|poisoned| {
            tracing::warn!("recovering poisoned terminal sessions read lock");
            poisoned.into_inner()
        })
    }

    fn write_sessions(
        &self,
    ) -> std::sync::RwLockWriteGuard<'_, HashMap<String, Arc<TerminalSession>>> {
        self.sessions.write().unwrap_or_else(|poisoned| {
            tracing::warn!("recovering poisoned terminal sessions write lock");
            poisoned.into_inner()
        })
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
            return dir.to_path_buf();
        }
        std::env::current_dir().unwrap_or_else(|_| std::env::temp_dir())
    }

    /// Return whether tests explicitly overrode allowed roots.
    pub fn has_allowed_roots_override(&self) -> bool {
        self.allowed_roots_override.is_some()
    }

    /// Resolve canonicalized allowed workspace roots.
    ///
    /// Honors `CGS_DATA_ROOTS` as an exclusive allowlist via `security::allowed_data_roots`.
    /// Only when `CGS_DATA_ROOTS` is unset/empty are default cwd, home, workspace, and scratch
    /// fallbacks included.
    pub fn allowed_roots(&self) -> Vec<PathBuf> {
        if let Some(ref forced) = self.allowed_roots_override {
            let mut roots: Vec<PathBuf> = Vec::new();
            for dir in forced {
                if let Ok(canon) = std::fs::canonicalize(dir) {
                    if canon.is_dir() && !roots.contains(&canon) {
                        roots.push(canon);
                    }
                }
            }
            return roots;
        }

        let raw_data_roots = self
            .data_roots_env_override
            .as_deref()
            .map(std::ffi::OsStr::to_os_string)
            .or_else(|| std::env::var_os("CGS_DATA_ROOTS"));
        let has_explicit_data_roots = raw_data_roots.as_deref().is_some_and(|raw| {
            std::env::split_paths(raw).any(|p| !p.as_os_str().is_empty())
        });

        let mut roots = crate::security::allowed_data_roots_with_override(
            raw_data_roots.as_deref(),
            None,
            true,
        );
        if has_explicit_data_roots {
            return roots;
        }

        let mut extra_candidates = vec![self.default_cwd()];
        for key in ["USERPROFILE", "CGS_SCRATCH_DIR", "CGS_WORKSPACE_DIR"] {
            if let Ok(raw) = std::env::var(key) {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    extra_candidates.push(PathBuf::from(trimmed));
                }
            }
        }
        for dir in extra_candidates {
            if let Ok(canon) = std::fs::canonicalize(&dir) {
                if canon.is_dir() && !roots.contains(&canon) {
                    roots.push(canon);
                }
            }
        }
        roots
    }

    /// Resolve the Python/Mamba/Conda environment to auto-activate for sessions.
    pub fn resolve_python_env(&self, explicit_override: Option<&str>) -> Option<ActivatedPythonEnv> {
        if let Some(raw) = explicit_override.map(str::trim).filter(|s| !s.is_empty()) {
            let allowed = self.allowed_roots();
            let confined = validate_confined_cwd(Path::new(raw), &allowed).ok()?;
            return inspect_python_env_dir(&confined);
        }
        if let Some(ref forced) = self.python_env_override {
            return inspect_python_env_dir(forced);
        }
        for key in [
            PYTHON_ENV_PREFIX_VAR,
            "MAMBA_PREFIX",
            "CONDA_PREFIX",
            "VIRTUAL_ENV",
        ] {
            if let Ok(raw) = std::env::var(key) {
                let trimmed = raw.trim();
                if !trimmed.is_empty() {
                    if let Some(env) = inspect_python_env_dir(Path::new(trimmed)) {
                        return Some(env);
                    }
                }
            }
        }
        None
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

    /// Cancel and drop all active sessions (used for deterministic cleanup).
    pub fn shutdown_all_sessions(&self) {
        let mut map = self.write_sessions();
        for (_, session) in map.drain() {
            let _ = session.cancel_active();
        }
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

/// Detect a POSIX/Bourne-compatible shell for `session_exec_handler` wrapper scripts.
///
/// If `$SHELL` points to a non-POSIX shell (`fish`, `csh`, `tcsh`, `nu`, etc.), falls back
/// to `/bin/bash` or `/bin/sh` so Bourne `{ ... }; __cgs_rc=$?; printf ...` wrappers work.
pub fn resolve_posix_shell() -> String {
    #[cfg(windows)]
    {
        resolve_shell()
    }
    #[cfg(not(windows))]
    {
        resolve_posix_shell_from(std::env::var("SHELL").ok().as_deref())
    }
}

#[cfg(not(windows))]
fn resolve_posix_shell_from(shell_env: Option<&str>) -> String {
    if let Some(shell) = shell_env {
        let trimmed = shell.trim();
        if !trimmed.is_empty() && Path::new(trimmed).is_file() {
            if let Some(name) = Path::new(trimmed).file_name().and_then(|s| s.to_str()) {
                if matches!(
                    name,
                    "sh" | "bash" | "zsh" | "dash" | "ash" | "ksh" | "mksh" | "yash"
                ) {
                    return trimmed.to_string();
                }
            }
        }
    }
    if Path::new("/bin/bash").is_file() {
        "/bin/bash".to_string()
    } else {
        "/bin/sh".to_string()
    }
}

/// Format a stateless `cmd.exe /C` command line passed via `CommandExt::raw_arg`.
///
/// Wraps the command in an outer quote pair without MSVC `\"` backslash escaping so
/// embedded quotes (such as `cd /d "C:\..."` or `python -c "..."`) reach `cmd.exe` intact.
#[cfg_attr(not(windows), allow(dead_code))]
fn build_windows_cmd_exec_raw_arg(command: &str) -> String {
    let single_line = command
        .replace('\0', "")
        .replace("\r\n", " & ")
        .replace('\n', " & ");
    format!("\"{single_line}\"")
}

/// Format a stateful `cmd.exe /V:ON /C` wrapper passed via `CommandExt::raw_arg` that captures
/// exit code and emits the post-execution `!CD!` sentinel without wrapping `command` in
/// parentheses (avoiding `%PATH%` `(x86)` premature block termination) or MSVC `\"` escaping.
#[cfg_attr(not(windows), allow(dead_code))]
fn build_windows_cmd_session_raw_arg(
    command: &str,
    marker_prefix: &str,
    marker_suffix: &str,
) -> String {
    let single_line = command
        .replace('\0', "")
        .replace("\r\n", " & ")
        .replace('\n', " & ");
    format!(
        "\"{single_line} & set __cgs_rc=!ERRORLEVEL! & echo. & echo {marker_prefix}!CD!{marker_suffix} & exit /B !__cgs_rc!\""
    )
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
    upper == "SSH_AUTH_SOCK"
        || upper.contains("API_KEY")
        || upper.contains("SECRET")
        || upper.contains("TOKEN")
        || upper.contains("PASSWORD")
        || upper.contains("PASSWD")
        || upper.contains("PRIVATE_KEY")
        || upper.contains("CREDENTIAL")
        || upper.ends_with("_AUTH")
}

#[derive(Debug, Serialize, Deserialize)]
pub struct TerminalStatusResponse {
    pub enabled: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub shell: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cwd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env: Option<String>,
    pub requires_auth: bool,
    pub loopback_bind: bool,
    pub max_output_bytes: usize,
    pub default_timeout_secs: u64,
    pub max_timeout_secs: u64,
    pub max_sessions: usize,
    pub snippets: Vec<TerminalQuickSnippet>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
}

#[derive(Debug, Serialize, Deserialize, Clone)]
pub struct TerminalSessionSummary {
    pub id: String,
    pub label: String,
    pub cwd: String,
    pub activate_env: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env_prefix: Option<String>,
    pub running: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_command: Option<String>,
    pub command_count: u64,
    pub last_exit_code: Option<i32>,
    pub buffered_bytes: usize,
    pub next_seq: u64,
    pub created_at_ms: u64,
    pub updated_at_ms: u64,
}

#[derive(Debug, Default, Deserialize)]
pub struct CreateTerminalSessionRequest {
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub activate_env: Option<bool>,
    #[serde(default)]
    pub python_env: Option<String>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct ListTerminalSessionsResponse {
    pub enabled: bool,
    pub requires_auth: bool,
    pub loopback_bind: bool,
    pub interrupt_supported: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env: Option<String>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub allowed_roots: Vec<String>,
    pub snippets: Vec<TerminalQuickSnippet>,
    pub sessions: Vec<TerminalSessionSummary>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub disabled_reason: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SessionExecRequest {
    pub command: String,
    #[serde(default)]
    pub cwd: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub cancel_running: bool,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SessionExecResponse {
    pub session_id: String,
    pub command_id: u64,
    pub command: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env: Option<String>,
    pub exit_code: Option<i32>,
    pub stdout: String,
    pub stderr: String,
    pub truncated: bool,
    pub timed_out: bool,
    pub cancelled: bool,
    #[serde(default)]
    pub interrupted: bool,
    pub duration_ms: u64,
    pub next_seq: u64,
}

#[derive(Debug, Default, Deserialize)]
pub struct SessionOutputQuery {
    #[serde(default)]
    pub since_seq: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SessionOutputResponse {
    pub session_id: String,
    pub label: String,
    pub cwd: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub active_env: Option<String>,
    pub running: bool,
    pub chunks: Vec<TerminalOutputChunk>,
    pub next_seq: u64,
    pub dropped_chunks: u64,
    pub total_bytes: usize,
    pub max_bytes: usize,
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

    let (shell, cwd, active_env) = if enabled {
        (
            Some(resolve_shell()),
            Some(state.terminal.default_cwd().to_string_lossy().to_string()),
            state.terminal.resolve_python_env(None).map(|e| e.name),
        )
    } else {
        (None, None, None)
    };

    let resp = TerminalStatusResponse {
        enabled,
        shell,
        cwd,
        active_env,
        requires_auth: state.auth_token.is_some(),
        loopback_bind,
        max_output_bytes: MAX_OUTPUT_BYTES,
        default_timeout_secs: DEFAULT_TIMEOUT_SECS,
        max_timeout_secs: MAX_TIMEOUT_SECS,
        max_sessions: MAX_TERMINAL_SESSIONS,
        snippets: quick_command_snippets(),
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

/// Length (in bytes) of the longest suffix of `haystack` that is a prefix of `needle`.
fn longest_prefix_overlap(haystack: &str, needle: &str) -> usize {
    let max_len = haystack.len().min(needle.len());
    for len in (1..=max_len).rev() {
        let start = haystack.len() - len;
        if haystack.is_char_boundary(start)
            && needle.is_char_boundary(len)
            && haystack[start..] == needle[..len]
        {
            return len;
        }
    }
    0
}

/// Incrementally decode bytes into UTF-8, holding incomplete trailing multi-byte sequences in `tail`.
fn decode_utf8_incremental(tail: &mut Vec<u8>, incoming: &[u8]) -> String {
    tail.extend_from_slice(incoming);
    let mut out = String::new();
    loop {
        match std::str::from_utf8(tail) {
            Ok(valid) => {
                out.push_str(valid);
                tail.clear();
                break;
            }
            Err(err) => {
                let valid_up_to = err.valid_up_to();
                if valid_up_to > 0 {
                    if let Ok(valid) = std::str::from_utf8(&tail[..valid_up_to]) {
                        out.push_str(valid);
                    }
                    tail.drain(..valid_up_to);
                }
                if let Some(err_len) = err.error_len() {
                    out.push('\u{FFFD}');
                    tail.drain(..err_len);
                } else {
                    // Incomplete multi-byte sequence at the end; wait for more bytes.
                    break;
                }
            }
        }
    }
    out
}

fn truncate_utf8_to_bytes(s: &mut String, max_bytes: usize) -> bool {
    if s.len() <= max_bytes {
        return false;
    }
    let mut cut = max_bytes;
    while cut > 0 && !s.is_char_boundary(cut) {
        cut -= 1;
    }
    s.truncate(cut);
    true
}

/// Enforce a strict combined UTF-8 byte cap across `stdout` and `stderr`,
/// cutting on valid character boundaries so lossy decoding of binary/multi-byte
/// output can never expand the returned strings beyond `max_bytes`.
fn cap_combined_utf8(stdout: &mut String, stderr: &mut String, max_bytes: usize) -> bool {
    if stdout.len().saturating_add(stderr.len()) <= max_bytes {
        return false;
    }
    if truncate_utf8_to_bytes(stdout, max_bytes) {
        stderr.clear();
        return true;
    }
    let remaining = max_bytes.saturating_sub(stdout.len());
    let _ = truncate_utf8_to_bytes(stderr, remaining);
    true
}

fn trim_front_to_tail(buf: &mut String, max_bytes: usize) {
    if buf.len() <= max_bytes {
        return;
    }
    let mut drop_len = buf.len() - max_bytes;
    while drop_len < buf.len() && !buf.is_char_boundary(drop_len) {
        drop_len += 1;
    }
    buf.drain(..drop_len);
}

/// Validate a user-supplied terminal command before trimming so leading/trailing
/// padding cannot bypass `MAX_COMMAND_BYTES`.
fn validate_command(raw: &str) -> Result<&str, Response> {
    if raw.contains('\0') {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Command must not contain NUL bytes." })),
        )
            .into_response());
    }
    if raw.len() > MAX_COMMAND_BYTES {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!("Command exceeds maximum length of {MAX_COMMAND_BYTES} bytes.")
            })),
        )
            .into_response());
    }
    let command = raw.trim();
    if command.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Command must not be empty." })),
        )
            .into_response());
    }
    Ok(command)
}

/// Clamp requested timeout seconds to `[1, MAX_TIMEOUT_SECS]`, defaulting to `DEFAULT_TIMEOUT_SECS`.
fn clamp_timeout_secs(timeout_secs: Option<u64>) -> u64 {
    timeout_secs
        .unwrap_or(DEFAULT_TIMEOUT_SECS)
        .clamp(1, MAX_TIMEOUT_SECS)
}

const SENTINEL_TAIL_CAP: usize = 8192;

/// Read up to `limit` bytes from an async reader while incrementally publishing
/// decoded chunks to `session`'s bounded ring buffer. When `sentinel` is `Some((prefix, suffix))`,
/// holds back any trailing suffix that could be part of the CWD sentinel so the marker never
/// leaks into the ring buffer, and continues scanning past `limit` so the trailing CWD sentinel
/// is still extracted after truncated output.
async fn read_bounded_streaming<R: tokio::io::AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
    session: Arc<TerminalSession>,
    command_id: u64,
    stream: &'static str,
    sentinel: Option<(String, String)>,
) -> (Vec<u8>, bool, Option<PathBuf>) {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    let mut overflow_started = false;
    let mut utf8_tail: Vec<u8> = Vec::new();
    let mut pending = String::new();
    let mut sentinel_seen = false;
    let hold_with_nl = sentinel
        .as_ref()
        .map(|(prefix, _)| format!("\n{prefix}"));

    let push_to_ring = |text: String| {
        let _ = session.push_chunk(command_id, stream, text);
    };

    loop {
        match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => {
                let remaining = limit.saturating_sub(buf.len());
                let take = n.min(remaining);
                if take > 0 {
                    buf.extend_from_slice(&chunk[..take]);
                    let decoded = decode_utf8_incremental(&mut utf8_tail, &chunk[..take]);
                    if !decoded.is_empty() {
                        if let Some((ref marker_prefix, _)) = sentinel {
                            if !sentinel_seen {
                                pending.push_str(&decoded);
                                if let Some(pos) = pending.find(marker_prefix.as_str()) {
                                    let emit_end = if pos > 0
                                        && pending.as_bytes()[pos - 1] == b'\n'
                                    {
                                        pos - 1
                                    } else {
                                        pos
                                    };
                                    if emit_end > 0 {
                                        push_to_ring(pending[..emit_end].to_string());
                                        pending.drain(..emit_end);
                                    }
                                    sentinel_seen = true;
                                } else {
                                    let hold = hold_with_nl
                                        .as_deref()
                                        .map(|h| longest_prefix_overlap(&pending, h))
                                        .unwrap_or(0)
                                        .max(longest_prefix_overlap(&pending, marker_prefix));
                                    let safe_end = pending.len().saturating_sub(hold);
                                    if safe_end > 0 {
                                        push_to_ring(pending[..safe_end].to_string());
                                        pending.drain(..safe_end);
                                    }
                                }
                            } else {
                                pending.push_str(&decoded);
                            }
                        } else {
                            push_to_ring(decoded);
                        }
                    }
                }
                if n > take {
                    truncated = true;
                    if let Some((ref marker_prefix, _)) = sentinel {
                        overflow_started = true;
                        let overflow_decoded =
                            decode_utf8_incremental(&mut utf8_tail, &chunk[take..n]);
                        if !overflow_decoded.is_empty() {
                            if !sentinel_seen {
                                pending.push_str(&overflow_decoded);
                                if let Some(pos) = pending.find(marker_prefix.as_str()) {
                                    pending.drain(..pos);
                                    sentinel_seen = true;
                                } else {
                                    let hold = hold_with_nl
                                        .as_deref()
                                        .map(|h| longest_prefix_overlap(&pending, h))
                                        .unwrap_or(0)
                                        .max(longest_prefix_overlap(&pending, marker_prefix));
                                    let drop_len = pending.len().saturating_sub(hold);
                                    if drop_len > 0 {
                                        pending.drain(..drop_len);
                                    }
                                }
                            } else {
                                // Keep a bounded sliding tail so an earlier spoofed marker
                                // followed by >SENTINEL_TAIL_CAP bytes cannot hide the real
                                // trailing CWD sentinel.
                                pending.push_str(&overflow_decoded);
                                trim_front_to_tail(&mut pending, SENTINEL_TAIL_CAP);
                            }
                        }
                    }
                }
            }
            Err(_) => break,
        }
    }

    if !utf8_tail.is_empty() {
        let flushed = String::from_utf8_lossy(&utf8_tail).into_owned();
        if sentinel.is_some() {
            if !overflow_started || sentinel_seen || pending.len() < SENTINEL_TAIL_CAP {
                pending.push_str(&flushed);
            }
        } else if !truncated {
            push_to_ring(flushed);
        }
    }

    let mut parsed_cwd = None;
    if let Some((ref marker_prefix, ref marker_suffix)) = sentinel {
        if !pending.is_empty() {
            let (tail_clean, extracted) =
                extract_cwd_sentinel(&pending, marker_prefix, marker_suffix);
            parsed_cwd = extracted;
            if !overflow_started && !tail_clean.is_empty() {
                push_to_ring(tail_clean);
            }
        }
    }

    (buf, truncated, parsed_cwd)
}

/// RAII guard that resets session running state if `session_exec_handler` is dropped
/// mid-execution (e.g., on HTTP client disconnect).
struct SessionExecDropGuard {
    session: Arc<TerminalSession>,
    active: bool,
}

impl SessionExecDropGuard {
    fn new(session: Arc<TerminalSession>) -> Self {
        Self {
            session,
            active: true,
        }
    }

    fn disarm(&mut self) {
        self.active = false;
    }
}

impl Drop for SessionExecDropGuard {
    fn drop(&mut self) {
        if self.active {
            self.session.active_pgid.store(0, Ordering::Release);
            self.session
                .active_interrupted
                .store(false, Ordering::Release);
            let process_guard = {
                let mut inner = self.session.lock_inner();
                inner.running = false;
                inner.active_command = None;
                inner.active_cancel = None;
                inner.updated_at_ms = now_epoch_ms();
                inner.active_process_guard.take()
            };
            if let Some(pg) = process_guard {
                pg.kill_now();
            }
            self.session.emit_status(None, false, true, false);
        }
    }
}

/// Send a POSIX signal to the dedicated Unix process group (`-pgid`).
#[cfg(unix)]
fn signal_process_group(pid: u32, sig: std::ffi::c_int) -> bool {
    // SAFETY: POSIX `kill(-pgid, sig)` with `pgid > 1` targets only the
    // dedicated process group created via `Command::process_group(0)`.
    // Guarding `pgid > 1` guarantees `-pgid <= -2` (never 0 or -1).
    extern "C" {
        fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
    }
    if let Ok(pgid) = i32::try_from(pid) {
        if pgid > 1 {
            let rc = unsafe { kill(-pgid, sig) };
            return rc == 0;
        }
    }
    false
}

#[cfg(unix)]
const POSIX_SIGINT: std::ffi::c_int = 2;

/// Send `SIGINT` (Ctrl+C) to the dedicated Unix process group (`-pgid`).
#[cfg(unix)]
fn interrupt_process_group(pid: u32) -> bool {
    signal_process_group(pid, POSIX_SIGINT)
}

#[cfg(not(unix))]
fn interrupt_process_group(_pid: u32) -> bool {
    false
}

/// RAII guard that ensures the child's entire process tree (Unix process group `-pgid` or
/// Windows Job Object via `security::ChildProcessGroupGuard`) is terminated and background
/// pipe-reader tasks are aborted if the handler times out, is cancelled, or is dropped
/// (e.g. on HTTP client disconnect).
struct ProcessGroupGuard {
    child_guard: Arc<crate::security::ChildProcessGroupGuard>,
    stdout_abort: tokio::task::AbortHandle,
    stderr_abort: tokio::task::AbortHandle,
    active: bool,
}

impl ProcessGroupGuard {
    fn new(
        child_guard: Arc<crate::security::ChildProcessGroupGuard>,
        stdout_abort: tokio::task::AbortHandle,
        stderr_abort: tokio::task::AbortHandle,
    ) -> Self {
        Self {
            child_guard,
            stdout_abort,
            stderr_abort,
            active: true,
        }
    }

    fn kill_group(&self) {
        self.child_guard.kill_now();
    }

    fn abort_readers(&self) {
        self.stdout_abort.abort();
        self.stderr_abort.abort();
    }

    fn disarm(&mut self) {
        self.active = false;
        self.child_guard.disarm_shared();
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

    let command = match validate_command(&req.command) {
        Ok(cmd) => cmd,
        Err(resp) => return resp,
    };

    let allowed_roots = effective_allowed_roots(&state);
    let target_cwd = match req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => PathBuf::from(raw),
        None => state.terminal.default_cwd(),
    };
    let cwd = match validate_confined_cwd(&target_cwd, &allowed_roots) {
        Ok(valid) => valid,
        Err(err) => return confinement_error_response(err),
    };

    let Ok(_exec_permit) = Arc::clone(&state.terminal.stateless_exec_sem).try_acquire_owned()
    else {
        return (
            StatusCode::TOO_MANY_REQUESTS,
            Json(json!({
                "error": format!(
                    "Maximum concurrent terminal exec requests ({MAX_CONCURRENT_STATELESS_EXECS}) reached. Retry shortly."
                ),
                "max_concurrent": MAX_CONCURRENT_STATELESS_EXECS,
            })),
        )
            .into_response();
    };

    let timeout_secs = clamp_timeout_secs(req.timeout_secs);
    let shell = resolve_posix_shell();

    let mut cmd = Command::new(&shell);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.arg("/C");
        cmd.as_std_mut()
            .raw_arg(build_windows_cmd_exec_raw_arg(command));
    }
    #[cfg(not(windows))]
    {
        cmd.arg("-c").arg(command);
    }

    cmd.current_dir(&cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    // Strip secret environment variables (via vars_os) and isolate the child process group.
    crate::security::prepare_isolated_subprocess(&mut cmd);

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

    let child_guard = Arc::new(crate::security::ChildProcessGroupGuard::new(child.id()));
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
        child_guard,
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
    let ((stdout_bytes, stdout_trunc), (stderr_bytes, stderr_trunc)) =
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

    // Enforce combined 512 KiB UTF-8 cap across stdout + stderr (after lossy decoding so
    // replacement characters from binary or split multi-byte bytes cannot exceed MAX_OUTPUT_BYTES).
    let mut truncated = stdout_trunc
        || stderr_trunc
        || stdout_bytes.len().saturating_add(stderr_bytes.len()) > MAX_OUTPUT_BYTES;
    let mut stdout_str = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let mut stderr_str = String::from_utf8_lossy(&stderr_bytes).into_owned();
    if cap_combined_utf8(&mut stdout_str, &mut stderr_str, MAX_OUTPUT_BYTES) {
        truncated = true;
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
        stdout: stdout_str,
        stderr: stderr_str,
        truncated,
        timed_out,
        duration_ms,
    };
    Json(resp).into_response()
}

fn forbidden_policy_response(reason: String) -> Response {
    (
        StatusCode::FORBIDDEN,
        Json(json!({
            "error": reason,
            "enabled": false,
            "opt_in_env": format!("{ENABLE_LOCAL_TERMINAL_ENV}=1"),
        })),
    )
        .into_response()
}

fn confinement_error_response(err: CwdConfinementError) -> Response {
    match err {
        CwdConfinementError::NotFound(msg) => {
            (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response()
        }
        CwdConfinementError::OutsideAllowedRoots(msg) => {
            (StatusCode::FORBIDDEN, Json(json!({ "error": msg }))).into_response()
        }
    }
}

fn apply_python_env(cmd: &mut Command, env: &ActivatedPythonEnv) {
    let mut paths = vec![env.bin_dir.clone()];
    if let Some(existing) = std::env::var_os("PATH") {
        paths.extend(std::env::split_paths(&existing));
    }
    if let Ok(joined) = std::env::join_paths(paths) {
        cmd.env("PATH", joined);
    }
    if env.kind == "conda" {
        cmd.env("CONDA_PREFIX", &env.prefix);
        cmd.env("CONDA_DEFAULT_ENV", &env.name);
    } else {
        cmd.env("VIRTUAL_ENV", &env.prefix);
    }
    cmd.env("PYTHONUNBUFFERED", "1");
}

/// Detect simple standalone `cd [target]` commands (without shell metacharacters) so we can
/// validate cwd confinement immediately without even spawning a shell.
fn parse_standalone_cd(command: &str) -> Option<Option<String>> {
    let trimmed = command.trim();
    if trimmed.contains('\n')
        || trimmed.contains('\r')
        || trimmed.contains(';')
        || trimmed.contains('&')
        || trimmed.contains('|')
        || trimmed.contains('`')
        || trimmed.contains("$(")
    {
        return None;
    }
    if trimmed == "cd" {
        return Some(None);
    }
    let rest = trimmed.strip_prefix("cd ")?.trim();
    if rest.is_empty() {
        return Some(None);
    }
    if rest.contains("'\\''") {
        return None;
    }
    let unquoted = if (rest.starts_with('"') && rest.ends_with('"') && rest.len() >= 2)
        || (rest.starts_with('\'') && rest.ends_with('\'') && rest.len() >= 2)
    {
        &rest[1..rest.len() - 1]
    } else {
        rest
    };
    Some(Some(unquoted.to_string()))
}

fn normalize_lexical_path(path: &Path) -> PathBuf {
    use std::path::Component;
    let mut out = PathBuf::new();
    for comp in path.components() {
        match comp {
            Component::CurDir => {}
            Component::ParentDir => {
                if !out.pop() {
                    out.push(comp.as_os_str());
                }
            }
            other => out.push(other.as_os_str()),
        }
    }
    out
}

/// Return `true` when a standalone `cd` target depends on `current_cwd` (i.e. relative paths).
fn cd_target_uses_current_cwd(raw_target: Option<&str>) -> bool {
    let Some(target) = raw_target.map(str::trim).filter(|s| !s.is_empty()) else {
        return false;
    };
    if target == "~"
        || target.starts_with(r"\\")
        || target.starts_with(r"\??\")
        || target.starts_with("//?/")
        || target.starts_with("//./")
    {
        return false;
    }
    if target.starts_with("~/")
        && std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .is_ok()
    {
        return false;
    }
    !Path::new(target).is_absolute()
}

fn expand_cd_target(current_cwd: &Path, raw_target: Option<&str>, fallback_root: &Path) -> PathBuf {
    match raw_target.map(str::trim).filter(|s| !s.is_empty()) {
        None | Some("~") => std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .ok()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .unwrap_or_else(|| fallback_root.to_path_buf()),
        Some(target) => {
            if target.starts_with(r"\\")
                || target.starts_with(r"\??\")
                || target.starts_with("//?/")
                || target.starts_with("//./")
            {
                return PathBuf::from(target);
            }
            if let Some(rest) = target.strip_prefix("~/") {
                if let Ok(home) = std::env::var("HOME").or_else(|_| std::env::var("USERPROFILE")) {
                    return normalize_lexical_path(&PathBuf::from(home).join(rest));
                }
            }
            let p = PathBuf::from(target);
            if p.is_absolute() {
                p
            } else {
                normalize_lexical_path(&current_cwd.join(p))
            }
        }
    }
}

/// Extract the trailing CWD sentinel line from stdout if present, returning `(clean_stdout, parsed_cwd)`.
fn extract_cwd_sentinel(stdout: &str, marker_prefix: &str, marker_suffix: &str) -> (String, Option<PathBuf>) {
    if let Some(start_idx) = stdout.rfind(marker_prefix) {
        let after_prefix = &stdout[start_idx + marker_prefix.len()..];
        if let Some(end_rel) = after_prefix.find(marker_suffix) {
            let raw_path = after_prefix[..end_rel].trim();
            let parsed = if raw_path.is_empty() {
                None
            } else {
                Some(PathBuf::from(raw_path))
            };
            // Trim the sentinel (and optional leading newline right before it).
            let mut clean_end = start_idx;
            if clean_end > 0 && stdout.as_bytes()[clean_end - 1] == b'\n' {
                clean_end -= 1;
            }
            let tail_start = start_idx + marker_prefix.len() + end_rel + marker_suffix.len();
            let tail = stdout[tail_start..].trim_start_matches(['\r', '\n']);
            let mut cleaned = String::with_capacity(clean_end + tail.len());
            cleaned.push_str(&stdout[..clean_end]);
            if !tail.is_empty() {
                if !cleaned.is_empty() && !cleaned.ends_with('\n') {
                    cleaned.push('\n');
                }
                cleaned.push_str(tail);
            }
            return (cleaned, parsed);
        }
    }
    (stdout.to_string(), None)
}

/// Resolve effective allowed roots for terminal sessions, automatically including
/// all Astro-Orca worker runtime allowed roots (both isolated `worker_slots` and
/// configured data roots such as `CGS_DATA_ROOTS` / `CGS_DATA_DIR` / `HALOSIGHT_DATA_DIR`,
/// unless an explicit terminal override is active) so users can attach terminals
/// directly to any valid worker's confined `workdir`.
fn effective_allowed_roots(state: &AppState) -> Vec<PathBuf> {
    let mut roots = state.terminal.allowed_roots();
    if !state.terminal.has_allowed_roots_override() {
        for worker_root in state.worker_runtime.allowed_roots() {
            if let Ok(canon) = std::fs::canonicalize(&worker_root) {
                if canon.is_dir() && !roots.iter().any(|r| canon.starts_with(r)) {
                    roots.push(canon);
                }
            }
        }
    }
    roots
}

/// `GET /api/terminal/sessions`
pub async fn list_sessions_handler(State(state): State<AppState>) -> Response {
    let bind_addr = state.notebook.bind_addr();
    let loopback_bind = jupyter_bridge::is_loopback_bind_addr(&bind_addr);
    let policy = state.terminal.execution_policy(&bind_addr);
    let enabled = policy.is_ok();
    let disabled_reason = policy.err();

    let (sessions, allowed_roots, active_env) = if enabled {
        let mut list: Vec<TerminalSessionSummary> = state
            .terminal
            .read_sessions()
            .values()
            .map(|s| s.summary())
            .collect();
        list.sort_by_key(|s| s.created_at_ms);
        let roots = effective_allowed_roots(&state)
            .into_iter()
            .map(|p| p.to_string_lossy().to_string())
            .collect();
        let env_name = state.terminal.resolve_python_env(None).map(|e| e.name);
        (list, roots, env_name)
    } else {
        (Vec::new(), Vec::new(), None)
    };

    Json(ListTerminalSessionsResponse {
        enabled,
        requires_auth: state.auth_token.is_some(),
        loopback_bind,
        interrupt_supported: cfg!(unix),
        active_env,
        allowed_roots,
        snippets: quick_command_snippets(),
        sessions,
        disabled_reason,
    })
    .into_response()
}

/// `POST /api/terminal/sessions`
pub async fn create_session_handler(
    State(state): State<AppState>,
    payload: Option<Json<CreateTerminalSessionRequest>>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let req = payload.map(|Json(v)| v).unwrap_or_default();
    let allowed_roots = effective_allowed_roots(&state);

    let target_cwd = match req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => PathBuf::from(raw),
        None => state.terminal.default_cwd(),
    };
    let cwd = match validate_confined_cwd(&target_cwd, &allowed_roots) {
        Ok(valid) => valid,
        Err(err) => return confinement_error_response(err),
    };

    if req.label.as_deref().is_some_and(|s| s.contains('\0')) {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Session label must not contain NUL bytes." })),
        )
            .into_response();
    }
    if req
        .python_env
        .as_deref()
        .is_some_and(|s| s.contains('\0'))
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Python environment path must not contain NUL bytes." })),
        )
            .into_response();
    }

    let req_label_clean = req.label.as_deref().map(|s| {
        s.chars()
            .filter(|c| !c.is_control())
            .collect::<String>()
    });

    let activate_env = req.activate_env.unwrap_or(true);
    let python_env = if activate_env {
        if let Some(raw_env) = req
            .python_env
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            let confined_env = match validate_confined_cwd(Path::new(raw_env), &allowed_roots) {
                Ok(valid) => valid,
                Err(err) => return confinement_error_response(err),
            };
            inspect_python_env_dir(&confined_env)
        } else {
            state.terminal.resolve_python_env(None)
        }
    } else {
        None
    };

    let seq = state
        .terminal
        .next_session_seq
        .fetch_add(1, Ordering::Relaxed);
    let id = format!("term-{seq}");
    let label = req_label_clean
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.chars().take(48).collect::<String>())
        .unwrap_or_else(|| format!("Shell {seq}"));

    let session = Arc::new(TerminalSession::new(
        id.clone(),
        label,
        cwd,
        activate_env,
        python_env,
    ));

    {
        let mut sessions = state.terminal.write_sessions();
        if sessions.len() >= MAX_TERMINAL_SESSIONS {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(json!({
                    "error": format!("Maximum concurrent terminal sessions ({MAX_TERMINAL_SESSIONS}) reached. Close a tab before creating another.")
                })),
            )
                .into_response();
        }
        sessions.insert(id, Arc::clone(&session));
    }

    let summary = session.summary();
    (StatusCode::CREATED, Json(summary)).into_response()
}

/// `GET /api/terminal/sessions/{id}/output`
pub async fn session_output_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<SessionOutputQuery>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    let guard = session.lock_inner();
    let resp = SessionOutputResponse {
        session_id: session.id.clone(),
        label: guard.label.clone(),
        cwd: guard.cwd.to_string_lossy().to_string(),
        active_env: guard.python_env.as_ref().map(|e| e.name.clone()),
        running: guard.running,
        chunks: guard.ring.since(query.since_seq),
        next_seq: guard.ring.next_seq(),
        dropped_chunks: guard.ring.dropped_chunks(),
        total_bytes: guard.ring.total_bytes(),
        max_bytes: guard.ring.max_bytes(),
    };
    Json(resp).into_response()
}

/// Format a single Server-Sent Event frame with optional event ID.
fn format_sse_frame(event_name: &str, id: Option<u64>, data: &str) -> String {
    let mut frame = String::with_capacity(event_name.len() + data.len() + 32);
    if let Some(ev_id) = id {
        frame.push_str("id: ");
        frame.push_str(&ev_id.to_string());
        frame.push('\n');
    }
    frame.push_str("event: ");
    frame.push_str(event_name);
    frame.push('\n');
    for line in data.split('\n') {
        frame.push_str("data: ");
        frame.push_str(line);
        frame.push('\n');
    }
    frame.push('\n');
    frame
}

async fn write_sse_bytes_with_timeout(
    writer: &mut tokio::io::DuplexStream,
    bytes: &[u8],
    flush: bool,
    timeout: Duration,
) -> Result<(), ()> {
    match tokio::time::timeout(timeout, async {
        writer.write_all(bytes).await?;
        if flush {
            writer.flush().await?;
        }
        Ok::<(), std::io::Error>(())
    })
    .await
    {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

async fn flush_sse_with_timeout(
    writer: &mut tokio::io::DuplexStream,
    timeout: Duration,
) -> Result<(), ()> {
    match tokio::time::timeout(timeout, writer.flush()).await {
        Ok(Ok(())) => Ok(()),
        _ => Err(()),
    }
}

/// AsyncRead wrapper that cancels a `CancellationToken` immediately when the HTTP response
/// body is dropped (e.g. when an idle SSE client disconnects), releasing the producer task
/// and `TerminalSseClientGuard` without waiting for the keepalive timer.
struct CancelOnDropReader<R> {
    inner: R,
    cancel: CancellationToken,
}

impl<R> Drop for CancelOnDropReader<R> {
    fn drop(&mut self) {
        self.cancel.cancel();
    }
}

impl<R: tokio::io::AsyncRead + Unpin> tokio::io::AsyncRead for CancelOnDropReader<R> {
    fn poll_read(
        mut self: std::pin::Pin<&mut Self>,
        cx: &mut std::task::Context<'_>,
        buf: &mut tokio::io::ReadBuf<'_>,
    ) -> std::task::Poll<std::io::Result<()>> {
        std::pin::Pin::new(&mut self.inner).poll_read(cx, buf)
    }
}

/// `GET /api/terminal/sessions/{id}/stream`
///
/// Real-time Server-Sent Events (SSE) output stream for an interactive terminal session.
/// Emits `snapshot`, incremental `chunk` (with monotonic `id: <seq>`), `status`, `cleared`,
/// and `closed` events, plus periodic `: keepalive` comments.
pub async fn session_stream_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Query(query): Query<SessionOutputQuery>,
    headers: HeaderMap,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    let Some(sse_guard) = state.terminal.try_acquire_sse_client() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(json!({
                "error": format!("Maximum concurrent terminal SSE clients ({MAX_TERMINAL_SSE_CLIENTS}) reached."),
                "max_clients": MAX_TERMINAL_SSE_CLIENTS,
            })),
        )
            .into_response();
    };

    let last_event_id = headers
        .get("last-event-id")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.trim().parse::<u64>().ok());
    let since_seq = query.since_seq.or(last_event_id);

    // Subscribe BEFORE reading backlog so no chunks are missed between snapshot and live stream.
    let mut rx = session.events_tx.subscribe();
    let (snapshot_event, backlog, initial_clear_epoch) = {
        let guard = session.lock_inner();
        let snap = TerminalStreamEvent::Snapshot {
            session_id: session.id.clone(),
            label: guard.label.clone(),
            cwd: guard.cwd.to_string_lossy().to_string(),
            active_env: guard.python_env.as_ref().map(|e| e.name.clone()),
            running: guard.running,
            next_seq: guard.ring.next_seq(),
        };
        let chunks = guard.ring.since(since_seq);
        (snap, chunks, guard.clear_epoch)
    };

    let (mut writer, reader) = tokio::io::duplex(64 * 1024);
    let stream_session = Arc::clone(&session);
    let stream_cancel = CancellationToken::new();
    let producer_cancel = stream_cancel.clone();

    tokio::spawn(async move {
        let _sse_guard = sse_guard;
        let mut last_sent_seq = since_seq.unwrap_or(0);
        let mut last_clear_epoch = initial_clear_epoch;

        if let Ok(json_str) = serde_json::to_string(&snapshot_event) {
            let frame = format_sse_frame("snapshot", None, &json_str);
            if write_sse_bytes_with_timeout(&mut writer, frame.as_bytes(), false, SSE_WRITE_TIMEOUT)
                .await
                .is_err()
            {
                return;
            }
        }

        for chunk in backlog {
            if chunk.seq > last_sent_seq {
                last_sent_seq = chunk.seq;
                if let Ok(json_str) = serde_json::to_string(&chunk) {
                    let frame = format_sse_frame("chunk", Some(chunk.seq), &json_str);
                    if write_sse_bytes_with_timeout(
                        &mut writer,
                        frame.as_bytes(),
                        false,
                        SSE_WRITE_TIMEOUT,
                    )
                    .await
                    .is_err()
                    {
                        return;
                    }
                }
            }
        }
        if flush_sse_with_timeout(&mut writer, SSE_WRITE_TIMEOUT)
            .await
            .is_err()
        {
            return;
        }

        let keepalive = tokio::time::sleep(Duration::from_secs(SSE_KEEPALIVE_SECS));
        tokio::pin!(keepalive);

        loop {
            tokio::select! {
                biased;
                _ = producer_cancel.cancelled() => {
                    break;
                }
                recv = rx.recv() => {
                    match recv {
                        Ok(TerminalStreamEvent::Chunk(chunk)) => {
                            if chunk.seq > last_sent_seq {
                                last_sent_seq = chunk.seq;
                                if let Ok(json_str) = serde_json::to_string(&chunk) {
                                    let frame = format_sse_frame("chunk", Some(chunk.seq), &json_str);
                                    if write_sse_bytes_with_timeout(
                                        &mut writer,
                                        frame.as_bytes(),
                                        true,
                                        SSE_WRITE_TIMEOUT,
                                    )
                                    .await
                                    .is_err()
                                    {
                                        break;
                                    }
                                }
                            }
                        }
                        Ok(ev @ TerminalStreamEvent::Status { .. }) => {
                            if let Ok(json_str) = serde_json::to_string(&ev) {
                                let frame = format_sse_frame("status", None, &json_str);
                                if write_sse_bytes_with_timeout(
                                    &mut writer,
                                    frame.as_bytes(),
                                    true,
                                    SSE_WRITE_TIMEOUT,
                                )
                                .await
                                .is_err()
                                {
                                    break;
                                }
                            }
                        }
                        Ok(ev @ TerminalStreamEvent::Cleared { .. }) => {
                            last_clear_epoch = stream_session.lock_inner().clear_epoch;
                            if let Ok(json_str) = serde_json::to_string(&ev) {
                                let frame = format_sse_frame("cleared", None, &json_str);
                                if write_sse_bytes_with_timeout(
                                    &mut writer,
                                    frame.as_bytes(),
                                    true,
                                    SSE_WRITE_TIMEOUT,
                                )
                                .await
                                .is_err()
                                {
                                    break;
                                }
                            }
                        }
                        Ok(ev @ TerminalStreamEvent::Snapshot { .. }) => {
                            if let Ok(json_str) = serde_json::to_string(&ev) {
                                let frame = format_sse_frame("snapshot", None, &json_str);
                                if write_sse_bytes_with_timeout(
                                    &mut writer,
                                    frame.as_bytes(),
                                    true,
                                    SSE_WRITE_TIMEOUT,
                                )
                                .await
                                .is_err()
                                {
                                    break;
                                }
                            }
                        }
                        Ok(ev @ TerminalStreamEvent::Closed { .. }) => {
                            if let Ok(json_str) = serde_json::to_string(&ev) {
                                let frame = format_sse_frame("closed", None, &json_str);
                                let _ = write_sse_bytes_with_timeout(
                                    &mut writer,
                                    frame.as_bytes(),
                                    true,
                                    SSE_WRITE_TIMEOUT,
                                )
                                .await;
                            }
                            break;
                        }
                        Err(broadcast::error::RecvError::Lagged(_)) => {
                            let (cleared_event, missed, status_event) = {
                                let guard = stream_session.lock_inner();
                                let cleared = if guard.clear_epoch != last_clear_epoch {
                                    last_clear_epoch = guard.clear_epoch;
                                    Some(TerminalStreamEvent::Cleared {
                                        session_id: stream_session.id.clone(),
                                        next_seq: guard.ring.next_seq(),
                                    })
                                } else {
                                    None
                                };
                                let replay_floor = if cleared.is_some() {
                                    None
                                } else {
                                    Some(last_sent_seq)
                                };
                                let chunks = guard.ring.since(replay_floor);
                                let status = TerminalStreamEvent::Status {
                                    session_id: stream_session.id.clone(),
                                    cwd: guard.cwd.to_string_lossy().to_string(),
                                    active_env: guard.python_env.as_ref().map(|e| e.name.clone()),
                                    running: guard.running,
                                    exit_code: guard.last_exit_code,
                                    interrupted: false,
                                    cancelled: false,
                                    timed_out: false,
                                    next_seq: guard.ring.next_seq(),
                                };
                                (cleared, chunks, status)
                            };
                            if let Some(ev) = cleared_event {
                                if let Ok(json_str) = serde_json::to_string(&ev) {
                                    let frame = format_sse_frame("cleared", None, &json_str);
                                    if write_sse_bytes_with_timeout(
                                        &mut writer,
                                        frame.as_bytes(),
                                        false,
                                        SSE_WRITE_TIMEOUT,
                                    )
                                    .await
                                    .is_err()
                                    {
                                        return;
                                    }
                                }
                            }
                            for chunk in missed {
                                if chunk.seq > last_sent_seq {
                                    last_sent_seq = chunk.seq;
                                    if let Ok(json_str) = serde_json::to_string(&chunk) {
                                        let frame = format_sse_frame("chunk", Some(chunk.seq), &json_str);
                                        if write_sse_bytes_with_timeout(
                                            &mut writer,
                                            frame.as_bytes(),
                                            false,
                                            SSE_WRITE_TIMEOUT,
                                        )
                                        .await
                                        .is_err()
                                        {
                                            return;
                                        }
                                    }
                                }
                            }
                            if let Ok(json_str) = serde_json::to_string(&status_event) {
                                let frame = format_sse_frame("status", None, &json_str);
                                if write_sse_bytes_with_timeout(
                                    &mut writer,
                                    frame.as_bytes(),
                                    false,
                                    SSE_WRITE_TIMEOUT,
                                )
                                .await
                                .is_err()
                                {
                                    return;
                                }
                            }
                            if flush_sse_with_timeout(&mut writer, SSE_WRITE_TIMEOUT)
                                .await
                                .is_err()
                            {
                                break;
                            }
                        }
                        Err(broadcast::error::RecvError::Closed) => break,
                    }
                }
                () = &mut keepalive => {
                    if write_sse_bytes_with_timeout(
                        &mut writer,
                        b": keepalive\n\n",
                        true,
                        SSE_WRITE_TIMEOUT,
                    )
                    .await
                    .is_err()
                    {
                        break;
                    }
                    keepalive.as_mut().reset(tokio::time::Instant::now() + Duration::from_secs(SSE_KEEPALIVE_SECS));
                }
            }
        }
    });

    let stream = ReaderStream::new(CancelOnDropReader {
        inner: reader,
        cancel: stream_cancel,
    });
    let mut resp = Response::new(Body::from_stream(stream));
    *resp.status_mut() = StatusCode::OK;
    let resp_headers = resp.headers_mut();
    resp_headers.insert(
        header::CONTENT_TYPE,
        HeaderValue::from_static("text/event-stream; charset=utf-8"),
    );
    resp_headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static("no-cache, no-transform"),
    );
    resp_headers.insert(
        HeaderName::from_static("x-accel-buffering"),
        HeaderValue::from_static("no"),
    );
    resp
}

/// `POST /api/terminal/sessions/{id}/interrupt`
///
/// Sends `SIGINT` (Ctrl+C) to the currently running child process group in this session.
pub async fn session_interrupt_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    if !cfg!(unix) {
        return (
            StatusCode::NOT_IMPLEMENTED,
            Json(json!({
                "session_id": id,
                "interrupted": false,
                "supported": false,
                "signal": "SIGINT",
                "error": "SIGINT process-group interrupt is not supported on this platform; use Kill instead.",
            })),
        )
            .into_response();
    }

    let interrupted = session.interrupt_active();
    Json(json!({
        "session_id": id,
        "interrupted": interrupted,
        "supported": true,
        "signal": "SIGINT",
    }))
    .into_response()
}

/// `POST /api/terminal/sessions/{id}/cancel`
pub async fn session_cancel_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    let cancelled = session.cancel_active();
    Json(json!({
        "session_id": id,
        "cancelled": cancelled,
    }))
    .into_response()
}

/// `POST /api/terminal/sessions/{id}/clear`
pub async fn session_clear_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    let next_seq = {
        let mut guard = session.lock_inner();
        guard.ring.clear();
        guard.clear_epoch = guard.clear_epoch.saturating_add(1);
        guard.updated_at_ms = now_epoch_ms();
        guard.ring.next_seq()
    };
    let _ = session.events_tx.send(TerminalStreamEvent::Cleared {
        session_id: id.clone(),
        next_seq,
    });
    Json(json!({
        "session_id": id,
        "cleared": true,
        "next_seq": next_seq,
    }))
    .into_response()
}

/// `DELETE /api/terminal/sessions/{id}`
pub async fn delete_session_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let removed = {
        let mut sessions = state.terminal.write_sessions();
        sessions.remove(&id)
    };
    let Some(session) = removed else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    let cancelled_active = session.cancel_active();
    let _ = session.events_tx.send(TerminalStreamEvent::Closed {
        session_id: id.clone(),
    });
    drop(session);

    Json(json!({
        "deleted": true,
        "session_id": id,
        "cancelled_active": cancelled_active,
    }))
    .into_response()
}

/// `POST /api/terminal/sessions/{id}/exec`
pub async fn session_exec_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<SessionExecRequest>,
) -> Response {
    let bind_addr = state.notebook.bind_addr();
    if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
        return forbidden_policy_response(reason);
    }

    let command = match validate_command(&req.command) {
        Ok(cmd) => cmd,
        Err(resp) => return resp,
    };

    let session = {
        let sessions = state.terminal.read_sessions();
        sessions.get(&id).cloned()
    };
    let Some(session) = session else {
        return (
            StatusCode::NOT_FOUND,
            Json(json!({ "error": format!("Terminal session '{id}' not found.") })),
        )
            .into_response();
    };

    if req.cancel_running {
        let _ = session.cancel_active();
    }

    let _exec_guard = session.exec_lock.lock().await;
    let allowed_roots = effective_allowed_roots(&state);

    // Determine effective starting cwd (validating any explicit override against allowed roots).
    // Evaluate standalone `cd` before requiring `guard.cwd` to pass confinement so absolute/home
    // `cd` commands can still recover a session whose cwd was deleted or swapped to an outside
    // symlink; relative `cd` targets and shell-spawning commands still validate `guard.cwd`.
    let (start_cwd, active_env_cfg, command_id, cancel_token) = {
        let mut guard = session.lock_inner();
        let standalone_cd = parse_standalone_cd(command);
        let base_cwd = match req.cwd.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(raw) => match validate_confined_cwd(Path::new(raw), &allowed_roots) {
                Ok(valid) => {
                    guard.cwd = valid.clone();
                    valid
                }
                Err(err) => return confinement_error_response(err),
            },
            None => {
                let needs_valid_guard_cwd = match standalone_cd.as_ref() {
                    None => true,
                    Some(cd_target) => cd_target_uses_current_cwd(cd_target.as_deref()),
                };
                if needs_valid_guard_cwd {
                    match validate_confined_cwd(&guard.cwd, &allowed_roots) {
                        Ok(valid) => {
                            guard.cwd = valid.clone();
                            valid
                        }
                        Err(err) => return confinement_error_response(err),
                    }
                } else {
                    guard.cwd.clone()
                }
            }
        };

        guard.command_seq = guard.command_seq.saturating_add(1);
        let cmd_id = guard.command_seq;
        let cmd_chunk = guard.ring.push_and_clone(cmd_id, "command", command.to_string());
        guard.updated_at_ms = now_epoch_ms();
        let _ = session
            .events_tx
            .send(TerminalStreamEvent::Chunk(cmd_chunk));

        // Fast-path standalone `cd` commands with strict confinement enforcement.
        if let Some(cd_target) = standalone_cd {
            let fallback = allowed_roots
                .first()
                .cloned()
                .unwrap_or_else(|| base_cwd.clone());
            let candidate = expand_cd_target(&base_cwd, cd_target.as_deref(), &fallback);
            match validate_confined_cwd(&candidate, &allowed_roots) {
                Ok(new_cwd) => {
                    guard.cwd = new_cwd.clone();
                    guard.last_exit_code = Some(0);
                    let next_seq = guard.ring.next_seq();
                    let active_env = guard.python_env.as_ref().map(|e| e.name.clone());
                    let new_cwd_str = new_cwd.to_string_lossy().to_string();
                    let _ = session.events_tx.send(TerminalStreamEvent::Status {
                        session_id: session.id.clone(),
                        cwd: new_cwd_str.clone(),
                        active_env: active_env.clone(),
                        running: false,
                        exit_code: Some(0),
                        interrupted: false,
                        cancelled: false,
                        timed_out: false,
                        next_seq,
                    });
                    return Json(SessionExecResponse {
                        session_id: session.id.clone(),
                        command_id: cmd_id,
                        command: command.to_string(),
                        cwd: new_cwd_str,
                        active_env,
                        exit_code: Some(0),
                        stdout: String::new(),
                        stderr: String::new(),
                        truncated: false,
                        timed_out: false,
                        cancelled: false,
                        interrupted: false,
                        duration_ms: 0,
                        next_seq,
                    })
                    .into_response();
                }
                Err(err) => {
                    let msg = match err {
                        CwdConfinementError::NotFound(m)
                        | CwdConfinementError::OutsideAllowedRoots(m) => m,
                    };
                    guard.last_exit_code = Some(1);
                    let err_chunk = guard.ring.push_and_clone(cmd_id, "stderr", msg.clone());
                    let next_seq = guard.ring.next_seq();
                    let active_env = guard.python_env.as_ref().map(|e| e.name.clone());
                    let base_cwd_str = base_cwd.to_string_lossy().to_string();
                    let _ = session
                        .events_tx
                        .send(TerminalStreamEvent::Chunk(err_chunk));
                    let _ = session.events_tx.send(TerminalStreamEvent::Status {
                        session_id: session.id.clone(),
                        cwd: base_cwd_str.clone(),
                        active_env: active_env.clone(),
                        running: false,
                        exit_code: Some(1),
                        interrupted: false,
                        cancelled: false,
                        timed_out: false,
                        next_seq,
                    });
                    return Json(SessionExecResponse {
                        session_id: session.id.clone(),
                        command_id: cmd_id,
                        command: command.to_string(),
                        cwd: base_cwd_str,
                        active_env,
                        exit_code: Some(1),
                        stdout: String::new(),
                        stderr: msg,
                        truncated: false,
                        timed_out: false,
                        cancelled: false,
                        interrupted: false,
                        duration_ms: 0,
                        next_seq,
                    })
                    .into_response();
                }
            }
        }

        let token = CancellationToken::new();
        guard.running = true;
        guard.active_command = Some(command.to_string());
        guard.active_cancel = Some(token.clone());
        let env_cfg = if guard.activate_env {
            guard.python_env.clone()
        } else {
            None
        };
        (base_cwd, env_cfg, cmd_id, token)
    };

    session.active_interrupted.store(false, Ordering::Release);
    session.emit_status(None, false, false, false);

    let mut session_drop_guard = SessionExecDropGuard::new(Arc::clone(&session));

    let timeout_secs = clamp_timeout_secs(req.timeout_secs);
    let shell = resolve_posix_shell();

    let marker_prefix = format!("__CGS_CWD_{}_{}__", std::process::id(), command_id);
    let marker_suffix = "__END__";

    let mut cmd = Command::new(&shell);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        cmd.arg("/V:ON").arg("/C");
        cmd.as_std_mut().raw_arg(build_windows_cmd_session_raw_arg(
            command,
            &marker_prefix,
            marker_suffix,
        ));
    }
    #[cfg(not(windows))]
    {
        let wrapped = format!(
            "{{ {command}\n}}; __cgs_rc=$?; printf '\\n{marker_prefix}%s{marker_suffix}\\n' \"$PWD\"; exit $__cgs_rc"
        );
        cmd.arg("-c").arg(wrapped);
    }

    cmd.current_dir(&start_cwd)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    crate::security::prepare_isolated_subprocess(&mut cmd);
    if let Some(ref env) = active_env_cfg {
        apply_python_env(&mut cmd, env);
    }

    let started = Instant::now();
    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(err) => {
            session_drop_guard.disarm();
            let err_chunk = {
                let mut guard = session.lock_inner();
                guard.running = false;
                guard.active_command = None;
                guard.active_cancel = None;
                guard.ring.push_and_clone(
                    command_id,
                    "stderr",
                    format!("Failed to spawn shell: {err}"),
                )
            };
            let _ = session.events_tx.send(TerminalStreamEvent::Chunk(err_chunk));
            session.emit_status(None, false, false, false);
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to spawn local shell: {err}") })),
            )
                .into_response();
        }
    };

    let child_pid = child.id();
    let child_guard = Arc::new(crate::security::ChildProcessGroupGuard::new(child_pid));
    if let Some(pid) = child_pid {
        session.active_pgid.store(pid, Ordering::Release);
    }
    {
        let mut inner = session.lock_inner();
        inner.active_process_guard = Some(Arc::clone(&child_guard));
    }

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let stdout_session = Arc::clone(&session);
    let stdout_marker_prefix = marker_prefix.clone();
    let stdout_marker_suffix = marker_suffix.to_string();
    let stdout_task = tokio::spawn(async move {
        match stdout_pipe {
            Some(pipe) => {
                read_bounded_streaming(
                    pipe,
                    MAX_OUTPUT_BYTES,
                    stdout_session,
                    command_id,
                    "stdout",
                    Some((stdout_marker_prefix, stdout_marker_suffix)),
                )
                .await
            }
            None => (Vec::new(), false, None),
        }
    });
    let stderr_session = Arc::clone(&session);
    let stderr_task = tokio::spawn(async move {
        match stderr_pipe {
            Some(pipe) => {
                read_bounded_streaming(
                    pipe,
                    MAX_OUTPUT_BYTES,
                    stderr_session,
                    command_id,
                    "stderr",
                    None,
                )
                .await
            }
            None => (Vec::new(), false, None),
        }
    });

    let mut guard = ProcessGroupGuard::new(
        child_guard,
        stdout_task.abort_handle(),
        stderr_task.abort_handle(),
    );

    let (exit_code, timed_out, cancelled) = tokio::select! {
        biased;
        _ = cancel_token.cancelled() => {
            guard.kill_group();
            let _ = child.kill().await;
            let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
            (None, false, true)
        }
        res = tokio::time::timeout(Duration::from_secs(timeout_secs), child.wait()) => {
            let was_cancelled = cancel_token.is_cancelled();
            match res {
                Ok(Ok(status)) => (status.code(), false, was_cancelled),
                Ok(Err(_)) => (None, false, was_cancelled),
                Err(_) => {
                    guard.kill_group();
                    let _ = child.kill().await;
                    let _ = tokio::time::timeout(Duration::from_millis(500), child.wait()).await;
                    (None, true, was_cancelled)
                }
            }
        }
    };

    session.active_pgid.store(0, Ordering::Release);
    let interrupted = !cancelled && !timed_out && session.active_interrupted.swap(false, Ordering::AcqRel);

    let drain_budget = if timed_out || cancelled || interrupted {
        Duration::from_millis(250)
    } else {
        Duration::from_secs(2)
    };
    let ((stdout_bytes, stdout_trunc, stdout_parsed_cwd), (stderr_bytes, stderr_trunc, _)) =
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
                ((Vec::new(), false, None), (Vec::new(), false, None))
            }
        };

    if timed_out || cancelled {
        guard.kill_group();
        guard.abort_readers();
    }
    guard.disarm();

    let mut truncated = stdout_trunc || stderr_trunc;
    let raw_stdout = String::from_utf8_lossy(&stdout_bytes).into_owned();
    let (mut stdout_clean, buf_parsed_cwd) =
        extract_cwd_sentinel(&raw_stdout, &marker_prefix, marker_suffix);
    let maybe_new_cwd = stdout_parsed_cwd.or(buf_parsed_cwd);
    let mut stderr_str = String::from_utf8_lossy(&stderr_bytes).into_owned();

    let cwd_validation = maybe_new_cwd.as_ref().map(|parsed_cwd| {
        validate_confined_cwd(parsed_cwd, &allowed_roots).map_err(|_| {
            format!(
                "Working directory change rejected: '{}' is outside allowed workspace roots.",
                crate::security::sanitized_path_label(parsed_cwd)
            )
        })
    });

    if let Some(Err(ref note)) = cwd_validation {
        let sep_len = usize::from(!stderr_str.is_empty() && !stderr_str.ends_with('\n'));
        let reserved = sep_len.saturating_add(note.len());
        let payload_budget = MAX_OUTPUT_BYTES.saturating_sub(reserved);
        if cap_combined_utf8(&mut stdout_clean, &mut stderr_str, payload_budget) {
            truncated = true;
        }
        if !stderr_str.is_empty() && !stderr_str.ends_with('\n') {
            stderr_str.push('\n');
        }
        stderr_str.push_str(note);
        if stdout_clean.len().saturating_add(stderr_str.len()) > MAX_OUTPUT_BYTES {
            let _ = cap_combined_utf8(&mut stdout_clean, &mut stderr_str, MAX_OUTPUT_BYTES);
            truncated = true;
        }
    } else if cap_combined_utf8(&mut stdout_clean, &mut stderr_str, MAX_OUTPUT_BYTES) {
        truncated = true;
    }

    let duration_ms = started.elapsed().as_millis() as u64;

    let (final_cwd, active_env_name, next_seq, extra_chunks) = {
        let mut inner = session.lock_inner();
        inner.running = false;
        inner.active_command = None;
        inner.active_cancel = None;
        inner.active_process_guard = None;
        inner.last_exit_code = exit_code;
        inner.updated_at_ms = now_epoch_ms();
        let mut emitted: Vec<TerminalOutputChunk> = Vec::new();

        if let Some(result) = cwd_validation {
            match result {
                Ok(valid_cwd) => {
                    inner.cwd = valid_cwd;
                }
                Err(note) => {
                    emitted.push(inner.ring.push_and_clone(command_id, "stderr", note));
                }
            }
        }

        if cancelled {
            emitted.push(
                inner
                    .ring
                    .push_and_clone(command_id, "system", "Command cancelled.".to_string()),
            );
        } else if interrupted {
            emitted.push(inner.ring.push_and_clone(
                command_id,
                "system",
                "Command interrupted (SIGINT).".to_string(),
            ));
        } else if timed_out {
            emitted.push(inner.ring.push_and_clone(
                command_id,
                "system",
                format!("Command timed out after {timeout_secs}s."),
            ));
        }

        session_drop_guard.disarm();

        (
            inner.cwd.to_string_lossy().to_string(),
            inner.python_env.as_ref().map(|e| e.name.clone()),
            inner.ring.next_seq(),
            emitted,
        )
    };

    for chunk in extra_chunks {
        let _ = session.events_tx.send(TerminalStreamEvent::Chunk(chunk));
    }
    session.emit_status(exit_code, interrupted, cancelled, timed_out);

    Json(SessionExecResponse {
        session_id: session.id.clone(),
        command_id,
        command: command.to_string(),
        cwd: final_cwd,
        active_env: active_env_name,
        exit_code,
        stdout: stdout_clean,
        stderr: stderr_str,
        truncated,
        timed_out,
        cancelled,
        interrupted,
        duration_ms,
        next_seq,
    })
    .into_response()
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

        let cmd = if cfg!(windows) {
            r#"{"command":"(<nul set /p=hello-stdout)&(<nul set /p=hello-stderr>&2)&ver>nul"}"#
        } else {
            r#"{"command":"printf 'hello-stdout'; printf 'hello-stderr' >&2"}"#
        };

        let resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(cmd))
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
            "timeout_secs": 5,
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
        // The backgrounded child sleeps 300 s: returning within 60 s proves the 5 s timeout fired (#2776).
        assert!(
            elapsed < Duration::from_secs(60),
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
        let deadline = Instant::now() + Duration::from_secs(30);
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
            "timeout_secs": MAX_TIMEOUT_SECS,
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
        let wait_deadline = Instant::now() + Duration::from_secs(MAX_TIMEOUT_SECS);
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

        let kill_deadline = Instant::now() + Duration::from_secs(30);
        while is_pid_alive(bg_pid) && Instant::now() < kill_deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            !is_pid_alive(bg_pid),
            "backgrounded child pid {bg_pid} survived client disconnect drop guard"
        );
    }

    #[test]
    fn quick_command_snippets_include_required_astro_and_slurm_workflows() {
        let snippets = quick_command_snippets();
        let commands: Vec<&str> = snippets.iter().map(|s| s.command.as_str()).collect();
        assert_eq!(
            commands,
            vec![
                "squeue --me",
                "sinfo -s",
                r#"python3 -c "import yt; print(yt.__version__)""#,
                "cgs-cli --help",
                "ls -lh",
            ]
        );
    }

    #[test]
    fn ring_buffer_enforces_byte_and_chunk_bounds_and_since_cursor() {
        let mut ring = TerminalRingBuffer::new(1024, 8);
        for i in 1..=12 {
            ring.push(i, "stdout", format!("line-{i:02}-{}", "x".repeat(120)));
        }
        assert!(ring.total_bytes() <= 1024);
        assert!(ring.len() <= 8);
        assert!(ring.dropped_chunks() >= 4);

        let all = ring.since(None);
        assert!(!all.is_empty());
        let last_seq = all.last().unwrap().seq;
        let tail = ring.since(Some(last_seq - 1));
        assert_eq!(tail.len(), 1);
        assert_eq!(tail[0].seq, last_seq);

        // Single oversized UTF-8 chunk is safely truncated on a char boundary.
        let big = "α".repeat(900);
        ring.push(99, "stdout", big);
        assert!(ring.total_bytes() <= 1024);
        ring.clear();
        assert!(ring.is_empty());
        assert_eq!(ring.total_bytes(), 0);
    }

    #[tokio::test]
    async fn terminal_sessions_lifecycle_cwd_tracking_and_confinement() {
        let root = crate::test_temp::unique_test_dir("cgs-term-confined");
        let allowed_sub = root.join("workspace_a");
        let nested_sub = allowed_sub.join("runs");
        let forbidden_sibling = root.join("outside_secret");
        std::fs::create_dir_all(&nested_sub).unwrap();
        std::fs::create_dir_all(&forbidden_sibling).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(allowed_sub.clone())
            .with_allowed_roots_override(vec![allowed_sub.clone()]);
        let app = build_router(state);

        // 1. Creating a session outside allowed roots -> 403 Forbidden
        let bad_create = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "label": "Escape",
                            "cwd": forbidden_sibling.to_string_lossy(),
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_create.status(), StatusCode::FORBIDDEN);

        // 2. Creating a valid session inside allowed roots -> 201 Created
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"Astro Shell"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created = read_json(create_resp).await;
        let session_id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["label"], "Astro Shell");

        // 3. List sessions includes created session & quick snippets
        let list_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_resp.status(), StatusCode::OK);
        let list_body = read_json(list_resp).await;
        assert_eq!(list_body["enabled"], true);
        assert_eq!(list_body["sessions"].as_array().unwrap().len(), 1);
        assert_eq!(list_body["snippets"].as_array().unwrap().len(), 5);

        // 4. Valid standalone `cd runs` updates persistent cwd
        let cd_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"cd runs"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cd_ok.status(), StatusCode::OK);
        let cd_ok_body = read_json(cd_ok).await;
        assert_eq!(cd_ok_body["exit_code"], 0);
        let expected_nested = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&nested_sub).unwrap(),
        );
        assert_eq!(
            PathBuf::from(cd_ok_body["cwd"].as_str().unwrap()),
            expected_nested
        );

        // 5. Standalone `cd ../..` escaping allowed roots is rejected and cwd stays in `runs`
        let cd_escape = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"cd ../.."}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cd_escape.status(), StatusCode::OK);
        let cd_escape_body = read_json(cd_escape).await;
        assert_eq!(cd_escape_body["exit_code"], 1);
        assert!(cd_escape_body["stderr"]
            .as_str()
            .unwrap()
            .contains("outside allowed"));
        assert_eq!(
            PathBuf::from(cd_escape_body["cwd"].as_str().unwrap()),
            expected_nested
        );

        // 6. Compound command escaping cwd keeps confined cwd and appends stderr warning
        let escape_cmd = if cfg!(windows) {
            format!("cd /d \"{}\" && echo ran", forbidden_sibling.display())
        } else {
            format!("cd '{}' && echo ran", forbidden_sibling.display())
        };
        let compound_escape = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "command": escape_cmd,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(compound_escape.status(), StatusCode::OK);
        let compound_body = read_json(compound_escape).await;
        assert_eq!(compound_body["stdout"].as_str().unwrap().trim(), "ran");
        assert!(compound_body["stderr"]
            .as_str()
            .unwrap()
            .contains("outside allowed"));
        assert_eq!(
            PathBuf::from(compound_body["cwd"].as_str().unwrap()),
            crate::security::strip_windows_verbatim_prefix(
                std::fs::canonicalize(&nested_sub).unwrap()
            )
        );

        // 7. Fetch buffered output via GET /output and clear via POST /clear
        let out_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/output"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(out_resp.status(), StatusCode::OK);
        let out_body = read_json(out_resp).await;
        assert!(!out_body["chunks"].as_array().unwrap().is_empty());

        let clear_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/clear"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_resp.status(), StatusCode::OK);

        // 8. Delete session -> 200 OK, subsequent GET /output -> 404 Not Found
        let del_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::DELETE)
                    .uri(format!("/api/terminal/sessions/{session_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_resp.status(), StatusCode::OK);
        let del_body = read_json(del_resp).await;
        assert_eq!(del_body["deleted"], true);

        let missing_resp = app
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/output"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing_resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn terminal_session_activates_configured_python_mamba_env() {
        let root = crate::test_temp::unique_test_dir("cgs-term-pyenv");
        let work_dir = root.join("work");
        let env_prefix = root.join("mamba-astro");
        let env_bin = env_prefix.join("bin");
        let conda_meta = env_prefix.join("conda-meta");
        std::fs::create_dir_all(&work_dir).unwrap();
        std::fs::create_dir_all(&env_bin).unwrap();
        std::fs::create_dir_all(&conda_meta).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(work_dir.clone())
            .with_allowed_roots_override(vec![work_dir.clone()])
            .with_python_env_override(env_prefix.clone());
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"activate_env":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created = read_json(create_resp).await;
        let session_id = created["id"].as_str().unwrap().to_string();
        assert_eq!(created["active_env"], "mamba-astro");

        let py_cmd = if cfg!(windows) {
            r#"{"command":"echo %CONDA_DEFAULT_ENV%___%PATH%"}"#
        } else {
            r#"{"command":"printf '%s|%s' \"$CONDA_DEFAULT_ENV\" \"$PATH\""}"#
        };
        let exec_resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(py_cmd))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let body = read_json(exec_resp).await;
        let out = body["stdout"].as_str().unwrap();
        let expected_prefix = if cfg!(windows) {
            "mamba-astro___"
        } else {
            "mamba-astro|"
        };
        assert!(out.starts_with(expected_prefix), "unexpected stdout: {out}");
        let expected_bin = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&env_bin).unwrap(),
        );
        assert!(
            out.contains(&expected_bin.to_string_lossy().to_string()),
            "expected activated env bin dir in PATH: {out}"
        );
    }

    #[tokio::test]
    async fn terminal_sessions_enforce_auth_and_loopback_policy() {
        // 1. Auth token required
        let auth_state = test_state()
            .with_terminal_enabled(true)
            .with_auth_token("phase-c1-secret");
        let auth_app = build_router(auth_state);
        let unauth = auth_app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        // 2. Non-loopback rejected with 403
        let non_loopback = test_state().with_terminal_enabled(true);
        non_loopback.notebook.set_bind_addr("0.0.0.0:8790");
        let nl_app = build_router(non_loopback);
        let nl_resp = nl_app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(nl_resp.status(), StatusCode::FORBIDDEN);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn terminal_session_cancel_and_delete_kill_background_process_group() {
        let root = crate::test_temp::unique_test_dir("cgs-term-cancel");
        std::fs::create_dir_all(&root).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(root.clone())
            .with_allowed_roots_override(vec![root.clone()]);
        let app = build_router(state);

        // Create session
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"Cancel Test"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        let pid_file = root.join("bg_cancel.pid");
        let pid_tmp = root.join("bg_cancel.pid.tmp");
        let cmd = format!(
            "sleep 300 & pid=$!; echo \"$pid\" > '{}' && mv '{}' '{}'; wait",
            pid_tmp.display(),
            pid_tmp.display(),
            pid_file.display()
        );

        let exec_app = app.clone();
        let exec_sid = session_id.clone();
        let exec_handle = tokio::spawn(async move {
            exec_app
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{exec_sid}/exec"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "command": cmd, "timeout_secs": MAX_TIMEOUT_SECS }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        let wait_deadline = Instant::now() + Duration::from_secs(MAX_TIMEOUT_SECS);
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
        let bg_pid = bg_pid.expect("background child pid should be written before cancel");

        // Cancel via POST /api/terminal/sessions/{id}/cancel
        let cancel_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/cancel"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cancel_resp.status(), StatusCode::OK);
        let cancel_body = read_json(cancel_resp).await;
        assert_eq!(cancel_body["cancelled"], true);

        let exec_resp = exec_handle.await.unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let exec_body = read_json(exec_resp).await;
        assert_eq!(exec_body["cancelled"], true);

        let kill_deadline = Instant::now() + Duration::from_secs(30);
        while is_pid_alive(bg_pid) && Instant::now() < kill_deadline {
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
        assert!(
            !is_pid_alive(bg_pid),
            "background child pid {bg_pid} survived session cancellation"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_streams_output_incrementally_while_running() {
        let root = crate::test_temp::unique_test_dir("cgs-term-stream");
        let _ = std::fs::create_dir_all(&root);
        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(root.clone())
            .with_allowed_roots_override(vec![root.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"StreamTest"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        let exec_app = app.clone();
        let exec_sid = session_id.clone();
        let exec_handle = tokio::spawn(async move {
            exec_app
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{exec_sid}/exec"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                // Runs until the test has seen the first line, so `running` cannot turn false first.
                                "command": "printf 'progress-step-1\\n'; until [ -e seen ]; do sleep 0.05; done; printf 'progress-step-2\\n'",
                                "timeout_secs": MAX_TIMEOUT_SECS
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        let deadline = Instant::now() + Duration::from_secs(MAX_TIMEOUT_SECS);
        let mut saw_incremental_while_running = false;
        while Instant::now() < deadline {
            let out_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::GET)
                        .uri(format!("/api/terminal/sessions/{session_id}/output"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(out_resp.status(), StatusCode::OK);
            let out_body = read_json(out_resp).await;
            let running = out_body["running"].as_bool().unwrap_or(false);
            let stdout_text: String = out_body["chunks"]
                .as_array()
                .unwrap()
                .iter()
                .filter(|c| c["stream"] == "stdout")
                .filter_map(|c| c["text"].as_str())
                .collect();
            if running && stdout_text.contains("progress-step-1") {
                saw_incremental_while_running = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(30)).await;
        }
        assert!(
            saw_incremental_while_running,
            "expected incremental stdout chunk in ring buffer while running == true"
        );
        std::fs::write(root.join("seen"), "").unwrap();

        let exec_resp = exec_handle.await.unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let exec_body = read_json(exec_resp).await;
        assert_eq!(exec_body["exit_code"], 0);
        assert!(exec_body["stdout"].as_str().unwrap().contains("progress-step-1"));
        assert!(exec_body["stdout"].as_str().unwrap().contains("progress-step-2"));

        // Verify final ring output has both steps and no leaked CWD sentinel
        let final_out = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/output"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let final_body = read_json(final_out).await;
        assert_eq!(final_body["running"], false);
        let all_stdout: String = final_body["chunks"]
            .as_array()
            .unwrap()
            .iter()
            .filter(|c| c["stream"] == "stdout")
            .filter_map(|c| c["text"].as_str())
            .collect();
        assert!(all_stdout.contains("progress-step-1"));
        assert!(all_stdout.contains("progress-step-2"));
        assert!(
            !all_stdout.contains("__CGS_CWD_"),
            "CWD sentinel leaked into streamed ring output: {all_stdout}"
        );
    }

    #[tokio::test]
    async fn test_audit53b03_terminal_exec_enforces_confined_cwd() {
        let root = crate::test_temp::unique_test_dir("cgs-term-exec-confine");
        let outside = crate::test_temp::unique_test_dir("cgs-term-exec-outside");
        std::fs::create_dir_all(&root).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        state.terminal = state
            .terminal
            .with_enabled_override(true)
            .with_cwd_override(&root)
            .with_allowed_roots_override(vec![root.clone()]);
        let app = crate::build_router(state);

        // Requesting a cwd outside allowed_roots must be rejected with 403 FORBIDDEN
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "command": "pwd",
                            "cwd": outside.to_string_lossy()
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Requesting a confined cwd inside allowed_roots succeeds
        let ok_resp = app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "command": "echo confined-ok",
                            "cwd": root.to_string_lossy()
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let body = read_json(ok_resp).await;
        assert!(body["stdout"].as_str().unwrap_or("").contains("confined-ok"));

        let _ = std::fs::remove_dir_all(&root);
        let _ = std::fs::remove_dir_all(&outside);
    }

    #[tokio::test]
    async fn session_stream_enforces_policy_auth_and_404() {
        // Disabled -> 403
        let disabled_app = build_router(test_state().with_terminal_enabled(false));
        let resp = disabled_app
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions/term-1/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Non-loopback -> 403
        let non_loopback = test_state().with_terminal_enabled(true);
        non_loopback.notebook.set_bind_addr("0.0.0.0:8790");
        let resp = build_router(non_loopback)
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions/term-1/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Auth token required -> 401 when missing
        let authed_state = test_state()
            .with_terminal_enabled(true)
            .with_auth_token("cgs-stream-token");
        let authed_app = build_router(authed_state);
        let resp = authed_app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions/term-1/stream")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);

        // Unknown session with valid token -> 404
        let resp = authed_app
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions/does-not-exist/stream")
                    .header(header::AUTHORIZATION, "Bearer cgs-stream-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::NOT_FOUND);
    }

    #[tokio::test]
    async fn session_stream_emits_live_sse_snapshot_chunks_status_and_closed() {
        let root = crate::test_temp::unique_test_dir("cgs-terminal-sse");
        std::fs::create_dir_all(&root).unwrap();
        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(root.clone())
            .with_allowed_roots_override(vec![root.clone()]);
        let app = build_router(state);

        // Create session
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"SSE Tab"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created = read_json(create_resp).await;
        let session_id = created["id"].as_str().unwrap().to_string();

        // Open SSE stream
        let stream_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(stream_resp.status(), StatusCode::OK);
        let ct = stream_resp
            .headers()
            .get(header::CONTENT_TYPE)
            .and_then(|v| v.to_str().ok())
            .unwrap_or("");
        assert!(
            ct.starts_with("text/event-stream"),
            "expected text/event-stream content type, got: {ct}"
        );

        let mut body = stream_resp.into_body();

        // Execute a command that emits stdout and stderr while stream is open
        let exec_app = app.clone();
        let exec_sid = session_id.clone();
        let exec_task = tokio::spawn(async move {
            exec_app
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{exec_sid}/exec"))
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            r#"{"command":"printf 'sse-out-hello\\n'; printf 'sse-err-hello\\n' >&2"}"#,
                        ))
                        .unwrap(),
                )
                .await
                .unwrap()
        });

        let exec_resp = exec_task.await.unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);

        // Delete session to emit `closed` event and close the SSE stream cleanly
        let del_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::DELETE)
                    .uri(format!("/api/terminal/sessions/{session_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_resp.status(), StatusCode::OK);

        // Collect all SSE frames until stream EOF
        let mut collected = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_secs(60), body.frame()).await {
                Ok(Some(Ok(frame))) => {
                    if let Some(data) = frame.data_ref() {
                        collected.push_str(&String::from_utf8_lossy(data));
                    }
                }
                Ok(None) => break,
                _ => break,
            }
        }

        assert!(
            collected.contains("event: snapshot\n"),
            "expected snapshot SSE event: {collected}"
        );
        assert!(
            collected.contains("event: chunk\n"),
            "expected chunk SSE event: {collected}"
        );
        assert!(
            collected.contains("sse-out-hello"),
            "expected streamed stdout payload: {collected}"
        );
        assert!(
            collected.contains("sse-err-hello"),
            "expected streamed stderr payload: {collected}"
        );
        assert!(
            collected.contains("event: status\n"),
            "expected status SSE event: {collected}"
        );
        assert!(
            collected.contains("event: closed\n"),
            "expected closed SSE event: {collected}"
        );
        assert!(
            !collected.contains("__CGS_CWD_"),
            "CWD sentinel must never leak into SSE stream: {collected}"
        );
    }

    #[tokio::test]
    async fn session_interrupt_sends_sigint_to_running_process_group_and_enforces_security() {
        // Disabled -> 403
        let disabled_app = build_router(test_state().with_terminal_enabled(false));
        let resp = disabled_app
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions/term-1/interrupt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let root = crate::test_temp::unique_test_dir("cgs-terminal-sigint");
        std::fs::create_dir_all(&root).unwrap();
        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(root.clone())
            .with_allowed_roots_override(vec![root.clone()]);
        let app = build_router(state);

        // Unknown session -> 404
        let not_found = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions/missing/interrupt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);

        // Create session
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"Interrupt Tab"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        #[cfg(not(unix))]
        {
            let idle_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{session_id}/interrupt"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(idle_resp.status(), StatusCode::NOT_IMPLEMENTED);
            let body = read_json(idle_resp).await;
            assert_eq!(body["supported"], false);
            assert_eq!(body["interrupted"], false);
        }

        #[cfg(unix)]
        {
            // Idle session -> interrupted: false
            let idle_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{session_id}/interrupt"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(idle_resp.status(), StatusCode::OK);
            let idle_body = read_json(idle_resp).await;
            assert_eq!(idle_body["interrupted"], false);
            assert_eq!(idle_body["signal"], "SIGINT");

            // Launch a long-running sleep command
            let exec_app = app.clone();
            let exec_sid = session_id.clone();
            let exec_handle = tokio::spawn(async move {
                exec_app
                    .oneshot(
                        Request::builder()
                            .method(Method::POST)
                            .uri(format!("/api/terminal/sessions/{exec_sid}/exec"))
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(r#"{"command":"sleep 30","timeout_secs":30}"#))
                            .unwrap(),
                    )
                    .await
                    .unwrap()
            });

            // Wait until session reports running == true
            let deadline = Instant::now() + Duration::from_secs(25);
            let mut is_running = false;
            while Instant::now() < deadline {
                let out = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method(Method::GET)
                            .uri(format!("/api/terminal/sessions/{session_id}/output"))
                            .body(Body::empty())
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let body = read_json(out).await;
                if body["running"] == true {
                    is_running = true;
                    break;
                }
                tokio::time::sleep(Duration::from_millis(25)).await;
            }
            assert!(is_running, "expected session to enter running state");

            // Interrupt via POST /api/terminal/sessions/{id}/interrupt (SIGINT)
            let int_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{session_id}/interrupt"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(int_resp.status(), StatusCode::OK);
            let int_body = read_json(int_resp).await;
            assert_eq!(int_body["interrupted"], true);
            assert_eq!(int_body["signal"], "SIGINT");

            // `sleep 30` ending in under half its run time proves SIGINT stopped it (#2776).
            let exec_resp = tokio::time::timeout(Duration::from_secs(15), exec_handle)
                .await
                .expect("sleep 30 should terminate promptly after SIGINT")
                .unwrap();
            assert_eq!(exec_resp.status(), StatusCode::OK);
            let exec_body = read_json(exec_resp).await;
            assert_eq!(exec_body["interrupted"], true);
            assert_eq!(exec_body["timed_out"], false);
        }
    }

    #[tokio::test]
    async fn attach_terminal_session_to_worker_confined_workdir_succeeds() {
        let root = crate::test_temp::unique_test_dir("cgs-term-worker-attach");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        let slots_root = cache_dir.join("worker_slots");
        let worker_dir = slots_root.join("worker-75c");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&worker_dir).unwrap();
        let canon_worker_dir = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&worker_dir).unwrap(),
        );

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new().with_enabled_override(true);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "label": "worker: cgm-voigt-01",
                            "cwd": canon_worker_dir.to_string_lossy(),
                            "activate_env": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let body = read_json(create_resp).await;
        assert_eq!(body["label"], "worker: cgm-voigt-01");
        assert_eq!(
            body["cwd"].as_str().unwrap(),
            canon_worker_dir.to_string_lossy()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn attach_terminal_session_to_explicitly_allowed_worker_data_root_succeeds() {
        let root = crate::test_temp::unique_test_dir("cgs-term-worker-data-root");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        let slots_root = cache_dir.join("worker_slots");
        let custom_data_root = root.join("external_data_root");
        let custom_worker_dir = custom_data_root.join("run-42");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&slots_root).unwrap();
        std::fs::create_dir_all(&custom_worker_dir).unwrap();
        let canon_worker_dir = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&custom_worker_dir).unwrap(),
        );

        let mut state = AppState::new(ui_dir, cache_dir);
        state.worker_runtime = crate::worker_runtime::WorkerRuntimeState::with_allowed_roots_for_test(
            slots_root,
            vec![custom_data_root],
            60_000,
        );
        state.terminal = TerminalState::new().with_enabled_override(true);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "label": "worker: custom-data-run",
                            "cwd": canon_worker_dir.to_string_lossy(),
                            "activate_env": false
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let body = read_json(create_resp).await;
        assert_eq!(body["label"], "worker: custom-data-run");
        assert_eq!(
            body["cwd"].as_str().unwrap(),
            canon_worker_dir.to_string_lossy()
        );
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn terminal_handlers_recover_cleanly_from_poisoned_session_and_registry_locks() {
        let root = crate::test_temp::unique_test_dir("cgs-term-poison-recovery");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state.clone());

        // Create a session via the HTTP API
        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "label": "poison-test", "activate_env": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created = read_json(create_resp).await;
        let session_id = created["id"].as_str().unwrap().to_string();

        // Deliberately poison both the per-session inner Mutex and the sessions RwLock
        let session_arc = {
            let guard = state.terminal.read_sessions();
            guard.get(&session_id).cloned().unwrap()
        };
        let s_clone = Arc::clone(&session_arc);
        let _ = std::thread::spawn(move || {
            let _guard = s_clone.inner.lock().unwrap();
            panic!("simulated panic while holding session mutex");
        })
        .join();
        assert!(session_arc.inner.is_poisoned());

        let reg_clone = Arc::clone(&state.terminal.sessions);
        let _ = std::thread::spawn(move || {
            let _guard = reg_clone.write().unwrap();
            panic!("simulated panic while holding sessions rwlock");
        })
        .join();
        assert!(state.terminal.sessions.is_poisoned());

        // All HTTP endpoints must recover cleanly without panicking
        let list_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/terminal/sessions")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_resp.status(), StatusCode::OK);
        let list_body = read_json(list_resp).await;
        assert_eq!(list_body["sessions"].as_array().unwrap().len(), 1);

        // Verify push_chunk, emit_status, cancel_active, and SessionExecDropGuard recover cleanly
        let pushed = session_arc.push_chunk(1, "stdout", "recovered-output\n".to_string());
        assert!(pushed.is_some());
        {
            let mut guard = session_arc.lock_inner();
            guard.running = true;
            guard.active_cancel = Some(CancellationToken::new());
        }
        assert!(session_arc.cancel_active());
        {
            let mut guard = session_arc.lock_inner();
            guard.running = true;
            guard.active_command = Some("echo hi".to_string());
        }
        {
            let _drop_guard = SessionExecDropGuard::new(Arc::clone(&session_arc));
        }
        {
            let guard = session_arc.lock_inner();
            assert!(!guard.running);
            assert!(guard.active_command.is_none());
        }

        let out_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/output"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(out_resp.status(), StatusCode::OK);
        let out_body = read_json(out_resp).await;
        assert!(
            out_body["chunks"]
                .as_array()
                .unwrap()
                .iter()
                .any(|c| c["text"].as_str() == Some("recovered-output\n")),
            "expected push_chunk output to survive poisoned mutex recovery"
        );

        let clear_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/clear"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_resp.status(), StatusCode::OK);

        let del_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::DELETE)
                    .uri(format!("/api/terminal/sessions/{session_id}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(del_resp.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn terminal_sse_client_cap_returns_503_and_releases_on_drop() {
        let root = crate::test_temp::unique_test_dir("cgs-term-sse-cap");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state.clone());

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "label": "sse-cap-test", "activate_env": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let created = read_json(create_resp).await;
        let session_id = created["id"].as_str().unwrap().to_string();

        // Saturate all SSE client slots.
        let mut guards = Vec::with_capacity(MAX_TERMINAL_SSE_CLIENTS);
        for _ in 0..MAX_TERMINAL_SSE_CLIENTS {
            guards.push(
                state
                    .terminal
                    .try_acquire_sse_client()
                    .expect("slot should be available under cap"),
            );
        }
        assert_eq!(
            state.terminal.active_sse_client_count(),
            MAX_TERMINAL_SSE_CLIENTS
        );
        assert!(state.terminal.try_acquire_sse_client().is_none());

        // HTTP stream request must fail fast with 503 Service Unavailable.
        let resp_503 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_503.status(), StatusCode::SERVICE_UNAVAILABLE);
        let body_503 = read_json(resp_503).await;
        assert_eq!(
            body_503["max_clients"].as_u64(),
            Some(MAX_TERMINAL_SSE_CLIENTS as u64)
        );

        // Dropping one guard releases a slot and allows a new stream to open.
        guards.pop();
        assert_eq!(
            state.terminal.active_sse_client_count(),
            MAX_TERMINAL_SSE_CLIENTS - 1
        );
        let resp_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        drop(resp_ok);
        drop(guards);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn sse_write_timeout_terminates_stalled_duplex_pipe() {
        let (mut writer, _reader) = tokio::io::duplex(64);
        // Writing more than the 64-byte duplex capacity without draining `_reader` must time out.
        let payload = vec![b'x'; 256];
        let res = write_sse_bytes_with_timeout(
            &mut writer,
            &payload,
            true,
            Duration::from_millis(40),
        )
        .await;
        assert!(
            res.is_err(),
            "stalled duplex pipe write should time out cleanly"
        );
    }

    #[tokio::test]
    async fn stateless_exec_concurrency_cap_returns_429() {
        let root = crate::test_temp::unique_test_dir("cgs-term-exec-cap");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state.clone());

        // Saturate all stateless exec permits.
        let mut held_permits = Vec::with_capacity(MAX_CONCURRENT_STATELESS_EXECS);
        for _ in 0..MAX_CONCURRENT_STATELESS_EXECS {
            held_permits.push(
                Arc::clone(&state.terminal.stateless_exec_sem)
                    .try_acquire_owned()
                    .expect("permit should be available below cap"),
            );
        }

        let resp_429 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "command": "echo hi" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_429.status(), StatusCode::TOO_MANY_REQUESTS);
        let body_429 = read_json(resp_429).await;
        assert_eq!(
            body_429["max_concurrent"].as_u64(),
            Some(MAX_CONCURRENT_STATELESS_EXECS as u64)
        );

        // Releasing one permit allows POST /api/terminal/exec to succeed again.
        held_permits.pop();
        let resp_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "command": "echo ok_after_release" }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_ok.status(), StatusCode::OK);
        let body_ok = read_json(resp_ok).await;
        assert!(body_ok["stdout"]
            .as_str()
            .unwrap_or("")
            .contains("ok_after_release"));

        drop(held_permits);
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_confined_cwd_rejects_unc_verbatim_traversal_and_outside_symlink_without_leaking() {
        let root = crate::test_temp::unique_test_dir("cgs-term-cwd-unc");
        let allowed = root.join("allowed");
        let outside = root.join("secret_outside_dir");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let roots = vec![canon_allowed.clone()];

        // UNC, verbatim, and parent traversal must be rejected pre-canonicalize.
        for bad in [
            r"\\attacker.example\share",
            r"\\?\C:\Windows",
            r"\??\C:\Windows",
            "../outside",
        ] {
            let err = validate_confined_cwd(Path::new(bad), &roots)
                .expect_err(&format!("expected rejection for {bad}"));
            assert!(
                matches!(err, CwdConfinementError::OutsideAllowedRoots(_)),
                "expected OutsideAllowedRoots for {bad}, got {err:?}"
            );
        }

        // In-root symlink pointing outside must be rejected without leaking the resolved target path.
        #[cfg(unix)]
        {
            let canon_outside = std::fs::canonicalize(&outside).unwrap();
            let link = canon_allowed.join("escape_link");
            std::os::unix::fs::symlink(&canon_outside, &link).unwrap();
            let err = validate_confined_cwd(&link, &roots)
                .expect_err("symlink pointing outside allowed roots must be rejected");
            match err {
                CwdConfinementError::OutsideAllowedRoots(msg) => {
                    assert!(
                        !msg.contains("secret_outside_dir"),
                        "error must not leak resolved symlink target: {msg}"
                    );
                }
                other => panic!("expected OutsideAllowedRoots, got {other:?}"),
            }
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn cgs_data_roots_confines_both_exec_and_sessions() {
        let root = crate::test_temp::unique_test_dir("cgs-term-data-roots");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        let allowed_only = root.join("allowed_only");
        let disallowed_dir = root.join("disallowed_default");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        std::fs::create_dir_all(&allowed_only).unwrap();
        std::fs::create_dir_all(&disallowed_dir).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed_only).unwrap();
        let canon_disallowed = std::fs::canonicalize(&disallowed_dir).unwrap();

        let clean_allowed = crate::security::strip_windows_verbatim_prefix(canon_allowed.clone());
        let clean_disallowed =
            crate::security::strip_windows_verbatim_prefix(canon_disallowed.clone());

        let mut state = AppState::new(ui_dir, cache_dir);
        state.worker_runtime =
            crate::worker_runtime::WorkerRuntimeState::with_allowed_roots_for_test(
                clean_allowed.clone(),
                vec![clean_allowed.clone()],
                60_000,
            );
        // No allowed_roots_override: TerminalState must strictly honor CGS_DATA_ROOTS.
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(clean_disallowed.clone())
            .with_data_roots_env_override(clean_allowed.as_os_str());
        assert_eq!(
            state.terminal.allowed_roots(),
            vec![canon_allowed.clone()],
            "CGS_DATA_ROOTS must act as an exclusive allowlist excluding default_cwd and HOME"
        );
        let app = build_router(state);

        // Both /api/terminal/exec and /api/terminal/sessions must reject cwd outside CGS_DATA_ROOTS.
        let exec_rej = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "command": "echo nope",
                            "cwd": clean_disallowed.to_string_lossy(),
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_rej.status(), StatusCode::FORBIDDEN);

        let sess_rej = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "cwd": clean_disallowed.to_string_lossy(),
                            "activate_env": false,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sess_rej.status(), StatusCode::FORBIDDEN);

        // Both must accept a directory inside CGS_DATA_ROOTS.
        let exec_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "command": "echo allowed_ok",
                            "cwd": clean_allowed.to_string_lossy(),
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_ok.status(), StatusCode::OK);

        let sess_ok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "cwd": clean_allowed.to_string_lossy(),
                            "activate_env": false,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sess_ok.status(), StatusCode::CREATED);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn sse_lagged_recovery_emits_status_and_idle_disconnect_releases_slot_immediately() {
        use http_body_util::BodyExt;

        let root = crate::test_temp::unique_test_dir("cgs-term-sse-lag");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state.clone());

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({ "label": "sse-lag-test", "activate_env": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"].as_str().unwrap().to_string();

        // 1. Idle SSE disconnect must release active_sse_client_count() immediately (< 100ms).
        let idle_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(idle_resp.status(), StatusCode::OK);
        assert_eq!(state.terminal.active_sse_client_count(), 1);
        drop(idle_resp);

        let mut released = false;
        for _ in 0..20 {
            if state.terminal.active_sse_client_count() == 0 {
                released = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        assert!(
            released,
            "idle SSE disconnect must release subscriber slot within 100ms, got {}",
            state.terminal.active_sse_client_count()
        );

        // 2. Burst > SESSION_STREAM_CHANNEL_CAP chunks + status(running=false) to force Lagged recovery.
        let session = state
            .terminal
            .read_sessions()
            .get(&session_id)
            .cloned()
            .unwrap();
        {
            let mut inner = session.lock_inner();
            inner.running = true;
        }
        let lag_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/stream"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(lag_resp.status(), StatusCode::OK);

        // Overflow the 256-slot broadcast channel before the reader consumes frames.
        for i in 0..(SESSION_STREAM_CHANNEL_CAP + 64) {
            let _ = session.push_chunk(1, "stdout", format!("burst-{i}\n"));
        }
        {
            let mut inner = session.lock_inner();
            inner.running = false;
            inner.last_exit_code = Some(0);
        }
        session.emit_status(Some(0), false, false, false);

        let mut body = lag_resp.into_body();
        let mut collected = String::new();
        let deadline = tokio::time::Instant::now() + Duration::from_secs(60);
        while tokio::time::Instant::now() < deadline {
            match tokio::time::timeout(Duration::from_secs(60), body.frame()).await {
                Ok(Some(Ok(frame))) => {
                    if let Ok(bytes) = frame.into_data() {
                        collected.push_str(&String::from_utf8_lossy(&bytes));
                        if collected.contains("event: status")
                            && collected.contains("\"running\":false")
                        {
                            break;
                        }
                    }
                }
                _ => break,
            }
        }
        assert!(
            collected.contains("event: status") && collected.contains("\"running\":false"),
            "lagged SSE stream must emit status(running:false) after recovery; got tail: {}",
            &collected[collected.len().saturating_sub(400)..]
        );
        drop(body);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn session_exec_handles_non_posix_shell_and_confines_python_env() {
        assert!(should_redact_env_key("SSH_AUTH_SOCK"));
        assert!(should_redact_env_key("DB_PASSWD"));
        assert!(should_redact_env_key("UPSTREAM_PROXY_AUTH"));

        let root = crate::test_temp::unique_test_dir("cgs-term-fish-pyenv");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        let allowed = root.join("allowed");
        let outside_env = root.join("outside_venv");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(outside_env.join("bin")).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let canon_outside = std::fs::canonicalize(&outside_env).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_allowed.clone())
            .with_allowed_roots_override(vec![canon_allowed.clone()]);
        let app = build_router(state);

        // Unconfined req.python_env must be rejected with 403 FORBIDDEN.
        for bad_env in [
            canon_outside.to_string_lossy().to_string(),
            r"\\attacker.example\venv".to_string(),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/terminal/sessions")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "cwd": canon_allowed.to_string_lossy(),
                                "activate_env": true,
                                "python_env": bad_env,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        // Non-POSIX shells (fish, csh, tcsh, nu) must fall back to a POSIX shell.
        #[cfg(unix)]
        {
            for non_posix in ["/usr/bin/fish", "/bin/csh", "/bin/tcsh", "/usr/local/bin/nu"] {
                let posix_shell = resolve_posix_shell_from(Some(non_posix));
                assert!(
                    posix_shell.ends_with("/bash") || posix_shell.ends_with("/sh"),
                    "non-POSIX SHELL={non_posix} must fall back to bash/sh, got {posix_shell}"
                );
            }

            let create_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri("/api/terminal/sessions")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({
                                "cwd": canon_allowed.to_string_lossy(),
                                "activate_env": false,
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(create_resp.status(), StatusCode::CREATED);
            let session_id = read_json(create_resp).await["id"].as_str().unwrap().to_string();

            let exec_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                        .header("content-type", "application/json")
                        .body(Body::from(json!({ "command": "echo fish_fallback_ok" }).to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(exec_resp.status(), StatusCode::OK);
            let exec_body = read_json(exec_resp).await;
            assert_eq!(exec_body["exit_code"].as_i64(), Some(0));
            assert!(exec_body["stdout"]
                .as_str()
                .unwrap_or("")
                .contains("fish_fallback_ok"));
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(windows)]
    #[tokio::test]
    async fn windows_process_tree_kill_reaps_descendants_on_timeout() {
        let root = crate::test_temp::unique_test_dir("cgs-term-win-job");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state);

        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "command": "start /B ping -n 300 127.0.0.1 >nul & ping -n 300 127.0.0.1 >nul",
                            "timeout_secs": 1,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json(resp).await;
        assert_eq!(body["timed_out"].as_bool(), Some(true));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_exec_updates_cwd_across_gt_512kib_stdout() {
        let root = crate::test_temp::unique_test_dir("cgs-term-big-cwd");
        let ui_dir = root.join("ui");
        let cache_dir = root.join("cache");
        let work = root.join("work");
        let sub = work.join("sub_after_big_output");
        std::fs::create_dir_all(&ui_dir).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        std::fs::create_dir_all(&sub).unwrap();
        let canon_work = std::fs::canonicalize(&work).unwrap();
        let canon_sub = std::fs::canonicalize(&sub).unwrap();

        let mut state = AppState::new(ui_dir, cache_dir);
        state.terminal = TerminalState::new()
            .with_enabled_override(true)
            .with_cwd_override(canon_work.clone())
            .with_allowed_roots_override(vec![canon_work.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "cwd": canon_work.to_string_lossy(),
                            "activate_env": false,
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"].as_str().unwrap().to_string();

        // Emit >600 KiB of stdout before changing directory so the CWD sentinel arrives past MAX_OUTPUT_BYTES.
        let cmd = format!(
            "head -c 600000 /dev/zero | tr '\\0' 'x'; cd '{}'",
            canon_sub.to_string_lossy()
        );
        let exec_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header("content-type", "application/json")
                    .body(Body::from(json!({ "command": cmd }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let exec_body = read_json(exec_resp).await;
        assert_eq!(exec_body["truncated"].as_bool(), Some(true));
        let stdout = exec_body["stdout"].as_str().unwrap_or("");
        assert!(stdout.len() <= MAX_OUTPUT_BYTES);
        assert!(
            !stdout.contains("__CGS_CWD_"),
            "CWD sentinel must not leak into stdout"
        );
        assert_eq!(
            exec_body["cwd"].as_str(),
            Some(canon_sub.to_string_lossy().as_ref()),
            "session cwd must still update after >512 KiB stdout"
        );

        let out_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(format!("/api/terminal/sessions/{session_id}/output"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(out_resp.status(), StatusCode::OK);
        let out_body = read_json(out_resp).await;
        assert_eq!(
            out_body["cwd"].as_str(),
            Some(canon_sub.to_string_lossy().as_ref())
        );
        let chunks = out_body["chunks"].as_array().unwrap();
        assert!(
            chunks
                .iter()
                .all(|c| !c["text"].as_str().unwrap_or("").contains("__CGS_CWD_")),
            "CWD sentinel must not leak into ring buffer chunks"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn windows_cmd_raw_arg_helpers_preserve_quotes_without_parentheses() {
        let exec_raw = build_windows_cmd_exec_raw_arg("python3 -c \"print(1)\"\necho ok");
        assert_eq!(exec_raw, "\"python3 -c \"print(1)\" & echo ok\"");
        assert!(!exec_raw.contains("\\\""));

        let session_raw = build_windows_cmd_session_raw_arg(
            "cd /d \"C:\\tmp\\outside\" && echo ran",
            "__CGS_CWD_1_1__",
            "__END__",
        );
        assert!(session_raw.starts_with("\"cd /d \"C:\\tmp\\outside\" && echo ran & "));
        assert!(!session_raw.starts_with("\"("));
        assert!(!session_raw.contains("\\\""));
    }

    #[test]
    fn clamp_timeout_secs_and_command_bounds_unit() {
        assert_eq!(clamp_timeout_secs(None), DEFAULT_TIMEOUT_SECS);
        assert_eq!(clamp_timeout_secs(Some(0)), 1);
        assert_eq!(clamp_timeout_secs(Some(1)), 1);
        assert_eq!(clamp_timeout_secs(Some(12)), 12);
        assert_eq!(clamp_timeout_secs(Some(MAX_TIMEOUT_SECS + 1)), MAX_TIMEOUT_SECS);
        assert_eq!(clamp_timeout_secs(Some(u64::MAX)), MAX_TIMEOUT_SECS);

        // Leading/trailing whitespace padding must not bypass MAX_COMMAND_BYTES.
        let padded = format!("{}echo ok", " ".repeat(MAX_COMMAND_BYTES));
        assert!(validate_command(&padded).is_err());
        assert_eq!(validate_command(&padded).unwrap_err().status(), StatusCode::BAD_REQUEST);

        // Empty, whitespace-only, and NUL-containing commands must fail with 400.
        for bad in ["", "   \t\n  ", "echo hi\0there", "\0", "  \0  "] {
            let err_resp = validate_command(bad).expect_err("invalid command must be rejected");
            assert_eq!(err_resp.status(), StatusCode::BAD_REQUEST);
        }

        // Exact MAX_COMMAND_BYTES valid command is accepted.
        let exact = "a".repeat(MAX_COMMAND_BYTES);
        assert_eq!(validate_command(&exact).ok(), Some(exact.as_str()));
        assert_eq!(validate_command("  echo ok  ").ok(), Some("echo ok"));

        // Standalone cd rejects bare CR so it falls back to the sentinel-confined shell path.
        assert_eq!(parse_standalone_cd("cd foo\rbar"), None);
        assert_eq!(parse_standalone_cd("cd runs"), Some(Some("runs".to_string())));
    }

    #[test]
    fn cap_combined_utf8_bounds_binary_expansion_and_multibyte_chars() {
        // Simulates 0xFF binary bytes expanded 3x to U+FFFD by from_utf8_lossy.
        let mut out = "\u{FFFD}".repeat(MAX_OUTPUT_BYTES);
        let mut err = "trailing-err".to_string();
        assert!(cap_combined_utf8(&mut out, &mut err, MAX_OUTPUT_BYTES));
        assert!(out.len() + err.len() <= MAX_OUTPUT_BYTES);
        assert!(out.is_empty() || out.is_char_boundary(out.len()));
        assert!(err.is_empty());

        // Multi-byte UTF-8: when stdout alone exceeds the cap, stderr is cleared cleanly.
        let mut out_only = "α".repeat(300_000);
        let mut err_cleared = "🔥".repeat(10);
        assert!(cap_combined_utf8(&mut out_only, &mut err_cleared, MAX_OUTPUT_BYTES));
        assert_eq!(out_only.len(), MAX_OUTPUT_BYTES);
        assert!(err_cleared.is_empty());

        // Multi-byte UTF-8 split across stdout + stderr keeps exact char boundaries and bound.
        let mut out2 = "α".repeat(200_000); // 400_000 bytes
        let mut err2 = "🔥".repeat(100_000); // 400_000 bytes
        assert!(cap_combined_utf8(&mut out2, &mut err2, MAX_OUTPUT_BYTES));
        assert!(out2.len() + err2.len() <= MAX_OUTPUT_BYTES);
        assert_eq!(out2.len(), 400_000);
        assert_eq!(err2.len() % 4, 0);
        assert_eq!(err2.len(), (MAX_OUTPUT_BYTES - 400_000) / 4 * 4);

        // Under-cap input is untouched and reports false.
        let mut small_out = "ok".to_string();
        let mut small_err = "warn".to_string();
        assert!(!cap_combined_utf8(&mut small_out, &mut small_err, MAX_OUTPUT_BYTES));
        assert_eq!(small_out, "ok");
        assert_eq!(small_err, "warn");

        // Sliding tail keeps trailing sentinel intact and respects char boundaries.
        let mut tail = format!("{}__CGS_CWD_1_1__/tmp/ok__END__", "é".repeat(5000));
        trim_front_to_tail(&mut tail, SENTINEL_TAIL_CAP);
        assert!(tail.len() <= SENTINEL_TAIL_CAP);
        assert!(tail.ends_with("__CGS_CWD_1_1__/tmp/ok__END__"));
    }

    #[tokio::test]
    async fn terminal_endpoints_reject_empty_nul_oversized_and_malformed_json_with_4xx_json() {
        let root = crate::test_temp::unique_test_dir("cgs-term-malformed");
        std::fs::create_dir_all(&root).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();
        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"label":"ok-tab","activate_env":false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        let padded_cmd = format!("{}echo hi", " ".repeat(MAX_COMMAND_BYTES));
        let bad_bodies: Vec<(&str, &str, String)> = vec![
            (
                "/api/terminal/exec",
                "application/json",
                r#"{"command":""}"#.to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                r#"{"command":"   \n\t  "}"#.to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                json!({ "command": "echo a\0b" }).to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                json!({ "command": "a".repeat(MAX_COMMAND_BYTES + 1) }).to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                json!({ "command": padded_cmd }).to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                json!({ "command": "echo ok", "cwd": format!("{}\0bad", canon_root.display()) })
                    .to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                "{not-json".to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                r#"{}"#.to_string(),
            ),
            (
                "/api/terminal/exec",
                "application/json",
                r#"{"command":"echo ok","timeout_secs":-5}"#.to_string(),
            ),
            (
                "/api/terminal/exec",
                "text/plain",
                r#"{"command":"echo ok"}"#.to_string(),
            ),
            (
                "/api/terminal/sessions",
                "application/json",
                json!({ "label": "bad\0label", "activate_env": false }).to_string(),
            ),
            (
                "/api/terminal/sessions",
                "application/json",
                json!({ "python_env": "bad\0venv", "activate_env": false }).to_string(),
            ),
            (
                "/api/terminal/sessions",
                "application/json",
                "{broken".to_string(),
            ),
        ];

        let session_exec_uri = format!("/api/terminal/sessions/{session_id}/exec");
        let mut all_cases = bad_bodies;
        all_cases.extend([
            (
                session_exec_uri.as_str(),
                "application/json",
                r#"{"command":"   "}"#.to_string(),
            ),
            (
                session_exec_uri.as_str(),
                "application/json",
                json!({ "command": "printf x\0y" }).to_string(),
            ),
            (
                session_exec_uri.as_str(),
                "application/json",
                json!({ "command": padded_cmd }).to_string(),
            ),
            (
                session_exec_uri.as_str(),
                "application/json",
                r#"{"command":"echo ok","timeout_secs":"fast"}"#.to_string(),
            ),
        ]);

        for (uri, ct, payload) in all_cases {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::POST)
                        .uri(uri)
                        .header(header::CONTENT_TYPE, ct)
                        .body(Body::from(payload.clone()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let status = resp.status();
            let resp_ct = resp
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok())
                .unwrap_or("")
                .to_string();
            assert!(
                status.is_client_error(),
                "expected 4xx for {uri} ({ct}) payload len={}, got {status}",
                payload.len()
            );
            assert!(
                resp_ct.to_ascii_lowercase().starts_with("application/json"),
                "expected JSON content-type for {uri}, got '{resp_ct}' (status={status})"
            );
            let body = read_json(resp).await;
            assert!(
                body.get("error").and_then(|v| v.as_str()).is_some_and(|s| !s.is_empty()),
                "expected non-empty JSON error field for {uri}, got {body}"
            );
        }

        // Control characters in session labels are stripped while printable characters stay intact.
        let ctrl_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "label": "Astro\r\n\x1bTab", "activate_env": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ctrl_resp.status(), StatusCode::CREATED);
        assert_eq!(read_json(ctrl_resp).await["label"], "AstroTab");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn terminal_exec_caps_binary_and_timeout_zero_clamps_to_one_sec() {
        let root = crate::test_temp::unique_test_dir("cgs-term-bounds-live");
        std::fs::create_dir_all(&root).unwrap();
        let canon_root = std::fs::canonicalize(&root).unwrap();
        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_root.clone())
            .with_allowed_roots_override(vec![canon_root.clone()]);
        let app = build_router(state);

        // 600 KiB of invalid UTF-8 (0xFF) must still stay <= MAX_OUTPUT_BYTES after lossy decode.
        let bin_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"command":"head -c 600000 /dev/zero | tr '\\0' '\\377'"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bin_resp.status(), StatusCode::OK);
        let bin_body = read_json(bin_resp).await;
        assert_eq!(bin_body["truncated"], true);
        let total_utf8 = bin_body["stdout"].as_str().unwrap().len()
            + bin_body["stderr"].as_str().unwrap().len();
        assert!(
            total_utf8 <= MAX_OUTPUT_BYTES,
            "lossy UTF-8 expansion exceeded MAX_OUTPUT_BYTES: {total_utf8} > {MAX_OUTPUT_BYTES}"
        );

        // timeout_secs: 0 clamps to 1s (not unbounded / instant panic).
        let zero_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/exec")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"sleep 5","timeout_secs":0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(zero_resp.status(), StatusCode::OK);
        let zero_body = read_json(zero_resp).await;
        assert_eq!(zero_body["timed_out"], true);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_exec_revalidates_cwd_if_swapped_to_outside_symlink() {
        let root = crate::test_temp::unique_test_dir("cgs-term-toctou-cwd");
        let allowed = root.join("allowed");
        let sub = allowed.join("work");
        let outside = root.join("outside_secret");
        std::fs::create_dir_all(&sub).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let canon_sub = std::fs::canonicalize(&sub).unwrap();
        let canon_outside = std::fs::canonicalize(&outside).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_allowed.clone())
            .with_allowed_roots_override(vec![canon_allowed.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "cwd": canon_sub.to_string_lossy(), "activate_env": false })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        // Replace the session's cwd directory with a symlink pointing outside allowed roots.
        std::fs::remove_dir(&canon_sub).unwrap();
        std::os::unix::fs::symlink(&canon_outside, &canon_sub).unwrap();

        let exec_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"pwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::FORBIDDEN);
        let body = read_json(exec_resp).await;
        assert!(body.get("error").and_then(|v| v.as_str()).is_some());

        // Relative `cd` from an outside-symlink cwd is also rejected with 403.
        let rel_cd_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"cd sub"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rel_cd_resp.status(), StatusCode::FORBIDDEN);

        // Standalone `cd /allowed/other` recovers the session without passing `cwd`.
        let other = allowed.join("other");
        std::fs::create_dir_all(&other).unwrap();
        let canon_other = std::fs::canonicalize(&other).unwrap();
        let recover_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "command": format!("cd '{}'", canon_other.to_string_lossy()) })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(recover_resp.status(), StatusCode::OK);
        let recover_body = read_json(recover_resp).await;
        assert_eq!(recover_body["exit_code"], 0);
        assert_eq!(
            recover_body["cwd"].as_str(),
            Some(canon_other.to_string_lossy().as_ref())
        );

        let pwd_after = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"pwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pwd_after.status(), StatusCode::OK);
        let pwd_after_body = read_json(pwd_after).await;
        assert_eq!(
            pwd_after_body["stdout"].as_str().map(str::trim),
            Some(canon_other.to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_exec_standalone_cd_recovers_deleted_cwd_and_bare_cd() {
        let root = crate::test_temp::unique_test_dir("cgs-term-deleted-cwd");
        let allowed = root.join("allowed");
        let doomed = allowed.join("doomed");
        let fallback_other = allowed.join("other");
        let outside = root.join("outside");
        std::fs::create_dir_all(&doomed).unwrap();
        std::fs::create_dir_all(&fallback_other).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let canon_doomed = std::fs::canonicalize(&doomed).unwrap();
        let canon_other = std::fs::canonicalize(&fallback_other).unwrap();
        let canon_outside = std::fs::canonicalize(&outside).unwrap();

        let bare_cd_dest = std::env::var("HOME")
            .or_else(|_| std::env::var("USERPROFILE"))
            .ok()
            .map(PathBuf::from)
            .filter(|p| p.is_dir())
            .and_then(|p| std::fs::canonicalize(p).ok())
            .unwrap_or_else(|| canon_allowed.clone());
        let mut allowed_roots = vec![canon_allowed.clone()];
        if !allowed_roots.contains(&bare_cd_dest) {
            allowed_roots.push(bare_cd_dest.clone());
        }

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_allowed.clone())
            .with_allowed_roots_override(allowed_roots);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "cwd": canon_doomed.to_string_lossy(), "activate_env": false })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        // Delete the session's current directory.
        std::fs::remove_dir(&canon_doomed).unwrap();

        // `pwd` must fail with 400 Not Found.
        let pwd_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"pwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pwd_resp.status(), StatusCode::BAD_REQUEST);

        // Escaping to an outside directory must not recover the session cwd.
        let bad_cd = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "command": format!("cd '{}'", canon_outside.to_string_lossy()) })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_cd.status(), StatusCode::OK);
        assert_eq!(read_json(bad_cd).await["exit_code"], 1);

        let pwd_still_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"pwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pwd_still_bad.status(), StatusCode::BAD_REQUEST);

        // Bare `cd` recovers the session cleanly.
        let bare_cd = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"command":"cd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bare_cd.status(), StatusCode::OK);
        let bare_body = read_json(bare_cd).await;
        assert_eq!(bare_body["exit_code"], 0);
        assert_eq!(
            bare_body["cwd"].as_str(),
            Some(bare_cd_dest.to_string_lossy().as_ref())
        );

        // Move to `canon_other` and verify `pwd` works again.
        let cd_other = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "command": format!("cd '{}'", canon_other.to_string_lossy()) })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cd_other.status(), StatusCode::OK);
        assert_eq!(
            read_json(cd_other).await["cwd"].as_str(),
            Some(canon_other.to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_exec_sentinel_does_not_falsely_trigger_truncated_and_rejected_cwd_respects_cap() {
        let root = crate::test_temp::unique_test_dir("cgs-term-sentinel-cap");
        let allowed = root.join("allowed");
        let outside = root.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let canon_outside = std::fs::canonicalize(&outside).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_allowed.clone())
            .with_allowed_roots_override(vec![canon_allowed.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "cwd": canon_allowed.to_string_lossy(), "activate_env": false })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        // Emit exact MAX_OUTPUT_BYTES split across stdout (300_000) + stderr (MAX_OUTPUT_BYTES - 300_000);
        // the stripped CWD sentinel must not trigger a false-positive `truncated: true`.
        let err_len = MAX_OUTPUT_BYTES - 300_000;
        let exact_cmd = format!(
            "head -c 300000 /dev/zero | tr '\\0' 'a'; head -c {err_len} /dev/zero | tr '\\0' 'b' >&2"
        );
        let exact_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "command": exact_cmd }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exact_resp.status(), StatusCode::OK);
        let exact_body = read_json(exact_resp).await;
        assert_eq!(exact_body["truncated"], false);
        assert_eq!(
            exact_body["stdout"].as_str().unwrap().len()
                + exact_body["stderr"].as_str().unwrap().len(),
            MAX_OUTPUT_BYTES
        );

        // Saturating output + rejected `cd` must keep stdout.len() + stderr.len() <= MAX_OUTPUT_BYTES.
        let sat_cmd = format!(
            "head -c 530000 /dev/zero | tr '\\0' 'x'; cd '{}'",
            canon_outside.to_string_lossy()
        );
        let sat_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "command": sat_cmd }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(sat_resp.status(), StatusCode::OK);
        let sat_body = read_json(sat_resp).await;
        assert_eq!(sat_body["truncated"], true);
        let total_len = sat_body["stdout"].as_str().unwrap().len()
            + sat_body["stderr"].as_str().unwrap().len();
        assert!(
            total_len <= MAX_OUTPUT_BYTES,
            "stdout + stderr ({total_len}) exceeded MAX_OUTPUT_BYTES ({MAX_OUTPUT_BYTES})"
        );
        assert!(
            sat_body["stderr"]
                .as_str()
                .unwrap()
                .contains("Working directory change rejected"),
            "expected rejected-cwd diagnostic note in stderr"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn session_exec_tracks_real_cwd_past_spoofed_marker_and_overflow() {
        let root = crate::test_temp::unique_test_dir("cgs-term-spoof-marker");
        let work = root.join("work");
        let target = work.join("real_dest");
        std::fs::create_dir_all(&target).unwrap();
        let canon_work = std::fs::canonicalize(&work).unwrap();
        let canon_target = std::fs::canonicalize(&target).unwrap();

        let mut state = test_state().with_terminal_enabled(true);
        state.terminal = state
            .terminal
            .with_cwd_override(canon_work.clone())
            .with_allowed_roots_override(vec![canon_work.clone()]);
        let app = build_router(state);

        let create_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri("/api/terminal/sessions")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        json!({ "cwd": canon_work.to_string_lossy(), "activate_env": false })
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(create_resp.status(), StatusCode::CREATED);
        let session_id = read_json(create_resp).await["id"]
            .as_str()
            .unwrap()
            .to_string();

        // First command gets command_id = 1; emit its marker prefix early, dump >550 KiB so
        // SENTINEL_TAIL_CAP would freeze without a sliding tail, then cd to target.
        let pid = std::process::id();
        let cmd = format!(
            "printf '__CGS_CWD_{pid}_1__FAKE__END__\\n'; head -c 560000 /dev/zero | tr '\\0' 'z'; cd '{}'",
            canon_target.to_string_lossy()
        );
        let exec_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(format!("/api/terminal/sessions/{session_id}/exec"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(json!({ "command": cmd }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exec_resp.status(), StatusCode::OK);
        let body = read_json(exec_resp).await;
        assert_eq!(body["truncated"], true);
        assert_eq!(
            body["cwd"].as_str(),
            Some(canon_target.to_string_lossy().as_ref())
        );

        let _ = std::fs::remove_dir_all(&root);
    }
}
