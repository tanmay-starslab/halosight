//! Phase C2: Astro-Orca Multi-Agent Worker Runtime & Supervision (`crates/cgs-server/src/worker_runtime.rs`).
//!
//! Provides isolated, allowlisted, workdir-confined worker slots with bounded stdout/message ring
//! buffers, process-group cleanup on kill/drop, and watchdog stall detection.
//!
//! Loopback / auth-guarded HTTP endpoints wired in `crates/cgs-server/src/lib.rs`:
//! - `GET  /api/workers`              — list worker records and status counts
//! - `POST /api/workers/spawn`        — spawn an allowlisted worker (or allocate an idle slot)
//! - `GET  /api/workers/{id}`         — inspect a worker slot, stdout tail, artifacts, messages
//! - `POST /api/workers/{id}/message` — deliver an inter-agent / supervisor message to a worker
//! - `POST /api/workers/{id}/kill`    — cleanly terminate a worker's process group
//! - `GET  /api/workers/health`       — watchdog stall detection across active workers

use axum::{
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, RwLock,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, Notify};

use crate::{jupyter_bridge, resolve_python_executable, security, upstream_runner, AppState};

/// Maximum concurrently executing workers.
pub const MAX_CONCURRENT_WORKERS: usize = 16;
/// Maximum stored worker records in memory (oldest terminal records evicted first).
pub const MAX_STORED_WORKERS: usize = 128;
/// Maximum retained lines in each worker's stdout/stderr ring buffer.
pub const MAX_STDOUT_TAIL_LINES: usize = 256;
/// Maximum retained UTF-8 bytes per stdout/stderr line.
pub const MAX_STDOUT_LINE_BYTES: usize = 2048;
/// Maximum retained messages per worker ring buffer.
pub const MAX_WORKER_MESSAGES: usize = 128;
/// Maximum UTF-8 bytes per message body.
pub const MAX_MESSAGE_BYTES: usize = 4096;
/// Maximum artifacts enumerated per worker slot.
pub const MAX_WORKER_ARTIFACTS: usize = 64;
/// Maximum CLI arguments accepted for a worker launch.
pub const MAX_WORKER_ARGS: usize = 32;
/// Maximum UTF-8 bytes per individual CLI argument.
pub const MAX_WORKER_ARG_LEN: usize = 512;
/// Default watchdog stall threshold (30 seconds).
pub const DEFAULT_STALL_THRESHOLD_MS: u64 = 30_000;
/// Minimum configurable watchdog stall threshold (500 ms).
pub const MIN_STALL_THRESHOLD_MS: u64 = 500;
/// Maximum configurable watchdog stall threshold (1 hour).
pub const MAX_STALL_THRESHOLD_MS: u64 = 3_600_000;
/// Default worker wall-clock timeout in seconds.
pub const DEFAULT_WORKER_TIMEOUT_SECS: u64 = 600;
/// Maximum allowed worker wall-clock timeout in seconds.
pub const MAX_WORKER_TIMEOUT_SECS: u64 = 7_200;

const MAX_NAME_LEN: usize = 96;
const MAX_ROLE_LEN: usize = 64;
const MAX_SENDER_LEN: usize = 64;

/// Strictly allowlisted Slurm executables for `WorkerKind::SlurmJob`.
pub const ALLOWED_SLURM_BINARIES: &[&str] = &[
    "squeue",
    "sinfo",
    "sacct",
    "sbatch",
    "scancel",
    "scontrol",
];

/// Strictly allowlisted CLI agent / science binaries for `WorkerKind::CliAgent`.
pub const ALLOWED_CLI_AGENT_BINARIES: &[&str] = &[
    "cgs",
    "cgs-cli",
    "claude",
    "codex",
    "gemini",
    "orca",
    "git",
    "pytest",
];

/// Additional standard & scientific Python modules permitted for `WorkerKind::PythonScience`
/// beyond `upstream_runner::ALLOWED_UPSTREAM_MODULES`.
pub const ALLOWED_PYTHON_EXTRA_MODULES: &[&str] = &[
    "astropy",
    "cgs_client",
    "matplotlib",
    "numpy",
    "platform",
    "pytest",
    "scipy",
    "site",
    "sysconfig",
    "unittest",
];

/// Sensitive secret environment variables stripped before spawning any worker child process.
const STRIPPED_SECRET_ENV_VARS: &[&str] = &[
    "ANTHROPIC_API_KEY",
    "OPENAI_API_KEY",
    "GEMINI_API_KEY",
    "GOOGLE_API_KEY",
    "OPENROUTER_API_KEY",
    "CGS_AUTH_TOKEN",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "GH_TOKEN",
    "GITHUB_TOKEN",
    "HF_TOKEN",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerKind {
    PythonScience,
    SlurmJob,
    CliAgent,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum WorkerStatus {
    Idle,
    Running,
    Stalled,
    Completed,
    Failed,
    Killed,
}

impl WorkerStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Completed | Self::Failed | Self::Killed)
    }

    pub fn is_active(self) -> bool {
        matches!(self, Self::Running | Self::Stalled)
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerArtifact {
    pub name: String,
    pub path: String,
    pub size_bytes: u64,
    pub modified_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct WorkerMessage {
    pub id: String,
    pub sender: String,
    pub recipient: String,
    pub body: String,
    pub timestamp_ms: u64,
    pub delivered: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerRecord {
    pub id: String,
    pub name: String,
    pub role: String,
    pub kind: WorkerKind,
    pub workdir: String,
    pub status: WorkerStatus,
    pub heartbeat_ms: u64,
    pub heartbeat_age_ms: u64,
    pub created_at_ms: u64,
    pub finished_at_ms: Option<u64>,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub pid: Option<u32>,
    pub command_preview: String,
    pub stdout_tail: Vec<String>,
    pub artifacts: Vec<WorkerArtifact>,
    pub messages: Vec<WorkerMessage>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SpawnWorkerRequest {
    pub name: String,
    #[serde(default = "default_role")]
    pub role: String,
    pub kind: WorkerKind,
    #[serde(default)]
    pub workdir: Option<String>,
    #[serde(default)]
    pub launcher: Option<String>,
    #[serde(default)]
    pub module: Option<String>,
    #[serde(default)]
    pub script_path: Option<String>,
    #[serde(default)]
    pub args: Vec<String>,
    #[serde(default)]
    pub start_idle: bool,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
    #[serde(default)]
    pub stall_threshold_ms: Option<u64>,
}

fn default_role() -> String {
    "science_worker".to_string()
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SendWorkerMessageRequest {
    #[serde(default)]
    pub sender: Option<String>,
    pub body: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct WorkerHealthQuery {
    #[serde(default)]
    pub stall_threshold_ms: Option<u64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerListResponse {
    pub workers: Vec<WorkerRecord>,
    pub total: usize,
    pub running: usize,
    pub stalled: usize,
    pub idle: usize,
    pub completed: usize,
    pub failed: usize,
    pub killed: usize,
    pub stall_threshold_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerMessageResponse {
    pub ok: bool,
    pub worker_id: String,
    pub status: WorkerStatus,
    pub message: WorkerMessage,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StalledWorkerSummary {
    pub id: String,
    pub name: String,
    pub role: String,
    pub kind: WorkerKind,
    pub heartbeat_ms: u64,
    pub heartbeat_age_ms: u64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WorkerHealthResponse {
    pub ok: bool,
    pub total: usize,
    pub running: usize,
    pub stalled: usize,
    pub idle: usize,
    pub completed: usize,
    pub failed: usize,
    pub killed: usize,
    pub stall_threshold_ms: u64,
    pub stalled_workers: Vec<StalledWorkerSummary>,
    pub checked_at_ms: u64,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct ValidatedLaunchSpec {
    pub program: PathBuf,
    pub args: Vec<String>,
    pub preview: String,
}

struct LiveProcessHandle {
    pid: Option<u32>,
    kill_requested: Arc<AtomicBool>,
    kill_notify: Arc<Notify>,
    stdin_tx: Option<mpsc::Sender<String>>,
}

struct WorkerSlot {
    id: String,
    name: String,
    role: String,
    kind: WorkerKind,
    workdir: PathBuf,
    auto_workdir: bool,
    status: WorkerStatus,
    heartbeat_ms: u64,
    created_at_ms: u64,
    finished_at_ms: Option<u64>,
    exit_code: Option<i32>,
    error: Option<String>,
    pid: Option<u32>,
    command_preview: String,
    stdout_tail: VecDeque<String>,
    artifacts: Vec<WorkerArtifact>,
    messages: VecDeque<WorkerMessage>,
    stall_threshold_ms: u64,
    live: Option<LiveProcessHandle>,
}

impl WorkerSlot {
    fn to_record(&self, now_ms: u64) -> WorkerRecord {
        WorkerRecord {
            id: self.id.clone(),
            name: self.name.clone(),
            role: self.role.clone(),
            kind: self.kind,
            workdir: self.workdir.display().to_string(),
            status: self.status,
            heartbeat_ms: self.heartbeat_ms,
            heartbeat_age_ms: now_ms.saturating_sub(self.heartbeat_ms),
            created_at_ms: self.created_at_ms,
            finished_at_ms: self.finished_at_ms,
            exit_code: self.exit_code,
            error: self.error.clone(),
            pid: self.pid,
            command_preview: self.command_preview.clone(),
            stdout_tail: self.stdout_tail.iter().cloned().collect(),
            artifacts: self.artifacts.clone(),
            messages: self.messages.iter().cloned().collect(),
        }
    }

    fn push_stdout_line(&mut self, raw: &str, now_ms: u64) {
        let trimmed = raw.trim_end_matches(['\r', '\n']);
        let line = truncate_utf8(trimmed, MAX_STDOUT_LINE_BYTES);
        if self.stdout_tail.len() >= MAX_STDOUT_TAIL_LINES {
            self.stdout_tail.pop_front();
        }
        self.stdout_tail.push_back(line);
        self.heartbeat_ms = now_ms;
        if self.status == WorkerStatus::Stalled {
            self.status = WorkerStatus::Running;
        }
    }

    fn push_message(&mut self, msg: WorkerMessage) {
        if self.messages.len() >= MAX_WORKER_MESSAGES {
            self.messages.pop_front();
        }
        self.messages.push_back(msg);
    }
}

struct WorkerRuntimeInner {
    slots_root: PathBuf,
    allowed_roots_override: Option<Vec<PathBuf>>,
    default_stall_threshold_ms: u64,
    next_worker_seq: AtomicU64,
    next_message_seq: AtomicU64,
    slots: RwLock<HashMap<String, WorkerSlot>>,
    order: RwLock<VecDeque<String>>,
}

impl Drop for WorkerRuntimeInner {
    fn drop(&mut self) {
        if let Ok(mut guard) = self.slots.write() {
            for slot in guard.values_mut() {
                if let Some(live) = slot.live.take() {
                    live.kill_requested.store(true, Ordering::SeqCst);
                    live.kill_notify.notify_waiters();
                    if let Some(pid) = live.pid {
                        terminate_process_group(pid, true);
                    }
                }
            }
        }
    }
}

/// Shared Astro-Orca multi-agent worker runtime state mounted on `AppState`.
#[derive(Clone)]
pub struct WorkerRuntimeState {
    inner: Arc<WorkerRuntimeInner>,
}

impl WorkerRuntimeState {
    pub fn new(cache_root: PathBuf) -> Self {
        let slots_root = cache_root.join("worker_slots");
        Self {
            inner: Arc::new(WorkerRuntimeInner {
                slots_root,
                allowed_roots_override: None,
                default_stall_threshold_ms: DEFAULT_STALL_THRESHOLD_MS,
                next_worker_seq: AtomicU64::new(1),
                next_message_seq: AtomicU64::new(1),
                slots: RwLock::new(HashMap::new()),
                order: RwLock::new(VecDeque::new()),
            }),
        }
    }

    /// Deterministic constructor for unit and HTTP contract tests with explicit allowed roots.
    pub fn with_allowed_roots_for_test(
        slots_root: PathBuf,
        allowed_roots: Vec<PathBuf>,
        default_stall_threshold_ms: u64,
    ) -> Self {
        let _ = std::fs::create_dir_all(&slots_root);
        let canon_slots = std::fs::canonicalize(&slots_root).unwrap_or(slots_root);
        let mut roots = Vec::new();
        for r in allowed_roots {
            if let Ok(c) = std::fs::canonicalize(&r) {
                roots.push(c);
            }
        }
        if !roots.iter().any(|r| canon_slots.starts_with(r)) {
            roots.push(canon_slots.clone());
        }
        Self {
            inner: Arc::new(WorkerRuntimeInner {
                slots_root: canon_slots,
                allowed_roots_override: Some(roots),
                default_stall_threshold_ms: clamp_stall_threshold(default_stall_threshold_ms),
                next_worker_seq: AtomicU64::new(1),
                next_message_seq: AtomicU64::new(1),
                slots: RwLock::new(HashMap::new()),
                order: RwLock::new(VecDeque::new()),
            }),
        }
    }

    /// Return the isolated root directory allocated for worker slots.
    pub fn slots_root(&self) -> &Path {
        &self.inner.slots_root
    }

    /// Resolve canonical allowed user roots for workdir and script confinement.
    pub fn allowed_roots(&self) -> Vec<PathBuf> {
        if let Some(ref forced) = self.inner.allowed_roots_override {
            return forced.clone();
        }
        let cache_parent = self.inner.slots_root.parent();
        let mut roots = security::allowed_data_roots(cache_parent, true);
        if let Ok(canon_slots) = std::fs::canonicalize(&self.inner.slots_root) {
            if !roots.iter().any(|r| canon_slots.starts_with(r)) {
                roots.push(canon_slots);
            }
        }
        roots
    }

    fn next_worker_id(&self) -> String {
        let seq = self.inner.next_worker_seq.fetch_add(1, Ordering::Relaxed);
        format!("worker-{seq}")
    }

    fn next_message_id(&self) -> String {
        let seq = self.inner.next_message_seq.fetch_add(1, Ordering::Relaxed);
        format!("wmsg-{seq}")
    }

    /// Validate and confine the requested working directory (or allocate an isolated default slot).
    pub fn resolve_confined_workdir(
        &self,
        worker_id: &str,
        requested: Option<&str>,
    ) -> Result<PathBuf, String> {
        let allowed = self.allowed_roots();
        if let Some(raw) = requested.map(str::trim).filter(|s| !s.is_empty()) {
            let canonical = security::validate_confined_local_path(raw, &allowed, true)?;
            if !canonical.is_dir() {
                let label = security::sanitized_path_label(&canonical);
                return Err(format!("Workdir '{label}' is not a directory"));
            }
            return Ok(canonical);
        }

        let default_dir = self.inner.slots_root.join(worker_id);
        std::fs::create_dir_all(&default_dir)
            .map_err(|e| format!("Failed to create isolated worker slot directory: {e}"))?;
        let canonical = std::fs::canonicalize(&default_dir)
            .map_err(|e| format!("Failed to canonicalize worker slot directory: {e}"))?;
        let allowed_after = self.allowed_roots();
        if !security::is_within_allowed_roots(&canonical, &allowed_after) {
            return Err("Allocated worker slot directory is outside allowed roots".to_string());
        }
        Ok(canonical)
    }

    /// Spawn a new worker (or allocate an idle worker slot) after strict validation.
    pub fn spawn_worker(&self, req: SpawnWorkerRequest) -> Result<WorkerRecord, (StatusCode, String)> {
        let name = sanitize_label(&req.name, MAX_NAME_LEN, "Worker name")
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        let role = sanitize_label(&req.role, MAX_ROLE_LEN, "Worker role")
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

        let worker_id = self.next_worker_id();
        let allowed_roots = self.allowed_roots();

        let launch_spec = if req.start_idle {
            None
        } else {
            let spec = validate_launch_spec(&req, &allowed_roots)
                .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
            Some(spec)
        };

        // Pre-validate explicit workdir before acquiring locks (no filesystem side effects).
        let explicit_workdir = if let Some(raw) = req
            .workdir
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
        {
            Some(
                self.resolve_confined_workdir(&worker_id, Some(raw))
                    .map_err(|e| (StatusCode::BAD_REQUEST, e))?,
            )
        } else {
            None
        };

        let now_ms = unix_now_ms();
        let stall_threshold_ms = clamp_stall_threshold(
            req.stall_threshold_ms
                .unwrap_or(self.inner.default_stall_threshold_ms),
        );
        let timeout_secs = req
            .timeout_secs
            .unwrap_or(DEFAULT_WORKER_TIMEOUT_SECS)
            .clamp(1, MAX_WORKER_TIMEOUT_SECS);

        let command_preview = launch_spec
            .as_ref()
            .map(|s| s.preview.clone())
            .unwrap_or_else(|| "idle slot (awaiting command)".to_string());

        let initial_status = if req.start_idle {
            WorkerStatus::Idle
        } else {
            WorkerStatus::Running
        };

        // Atomically enforce concurrent-worker admission, stored-slot capacity/eviction,
        // and slot reservation under a single write lock (always locking `slots` before `order`).
        let (workdir, evicted_auto_dirs) = {
            let mut slots = self
                .inner
                .slots
                .write()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Worker lock poisoned".into()))?;
            let mut order = self
                .inner
                .order
                .write()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Order lock poisoned".into()))?;

            if !req.start_idle {
                let active_count = slots.values().filter(|s| s.status.is_active()).count();
                if active_count >= MAX_CONCURRENT_WORKERS {
                    return Err((
                        StatusCode::TOO_MANY_REQUESTS,
                        format!("Maximum concurrent workers ({MAX_CONCURRENT_WORKERS}) reached"),
                    ));
                }
            }

            // Evict oldest terminal slots when at capacity; reject if none can be evicted.
            let mut evicted_auto_dirs: Vec<PathBuf> = Vec::new();
            while slots.len() >= MAX_STORED_WORKERS {
                let evict_idx = order
                    .iter()
                    .position(|id| slots.get(id).is_some_and(|s| s.status.is_terminal()));
                if let Some(idx) = evict_idx {
                    if let Some(evicted_id) = order.remove(idx) {
                        if let Some(evicted_slot) = slots.remove(&evicted_id) {
                            if evicted_slot.auto_workdir {
                                evicted_auto_dirs.push(evicted_slot.workdir);
                            }
                        }
                    }
                } else {
                    return Err((
                        StatusCode::TOO_MANY_REQUESTS,
                        format!(
                            "Maximum stored workers ({MAX_STORED_WORKERS}) reached with no terminal slots available to evict"
                        ),
                    ));
                }
            }

            let auto_workdir = explicit_workdir.is_none();
            let workdir = match explicit_workdir {
                Some(dir) => dir,
                None => self
                    .resolve_confined_workdir(&worker_id, None)
                    .map_err(|e| (StatusCode::BAD_REQUEST, e))?,
            };

            let slot = WorkerSlot {
                id: worker_id.clone(),
                name,
                role,
                kind: req.kind,
                workdir: workdir.clone(),
                auto_workdir,
                status: initial_status,
                heartbeat_ms: now_ms,
                created_at_ms: now_ms,
                finished_at_ms: None,
                exit_code: None,
                error: None,
                pid: None,
                command_preview,
                stdout_tail: VecDeque::with_capacity(32),
                artifacts: scan_workdir_artifacts(&workdir),
                messages: VecDeque::with_capacity(16),
                stall_threshold_ms,
                live: None,
            };

            slots.insert(worker_id.clone(), slot);
            order.push_back(worker_id.clone());
            (workdir, evicted_auto_dirs)
        };

        // Best-effort disk cleanup for evicted auto-created slot directories strictly inside `slots_root`.
        if !evicted_auto_dirs.is_empty() {
            if let Ok(slots_root_canon) = std::fs::canonicalize(&self.inner.slots_root) {
                for dir in evicted_auto_dirs {
                    if dir != slots_root_canon && dir.starts_with(&slots_root_canon) {
                        let _ = std::fs::remove_dir_all(&dir);
                    }
                }
            }
        }

        if let Some(spec) = launch_spec {
            let kill_requested = Arc::new(AtomicBool::new(false));
            let kill_notify = Arc::new(Notify::new());
            let (stdin_tx, stdin_rx) = mpsc::channel::<String>(32);

            let mut cmd = Command::new(&spec.program);
            cmd.args(&spec.args)
                .current_dir(&workdir)
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .kill_on_drop(true);

            for secret_var in STRIPPED_SECRET_ENV_VARS {
                cmd.env_remove(secret_var);
            }
            cmd.env("HALOSIGHT_WORKER_ID", &worker_id);
            cmd.env("HALOSIGHT_WORKER_WORKDIR", &workdir);

            #[cfg(unix)]
            {
                // Place every worker in its own process group so kill/drop cleans up all descendants.
                cmd.process_group(0);
            }

            match cmd.spawn() {
                Ok(child) => {
                    let pid = child.id();
                    let spawned_ms = unix_now_ms();
                    if let Ok(mut slots) = self.inner.slots.write() {
                        if let Some(slot) = slots.get_mut(&worker_id) {
                            slot.pid = pid;
                            slot.heartbeat_ms = spawned_ms;
                            slot.live = Some(LiveProcessHandle {
                                pid,
                                kill_requested: Arc::clone(&kill_requested),
                                kill_notify: Arc::clone(&kill_notify),
                                stdin_tx: Some(stdin_tx),
                            });
                        }
                    }

                    let runtime = self.clone();
                    let wid = worker_id.clone();
                    let wd = workdir.clone();
                    tokio::spawn(async move {
                        supervise_child_process(
                            runtime,
                            wid,
                            wd,
                            child,
                            pid,
                            kill_requested,
                            kill_notify,
                            stdin_rx,
                            Duration::from_secs(timeout_secs),
                        )
                        .await;
                    });
                }
                Err(e) => {
                    let finish_ms = unix_now_ms();
                    if let Ok(mut slots) = self.inner.slots.write() {
                        if let Some(slot) = slots.get_mut(&worker_id) {
                            slot.status = WorkerStatus::Failed;
                            slot.finished_at_ms = Some(finish_ms);
                            slot.heartbeat_ms = finish_ms;
                            slot.error = Some(format!("Failed to spawn worker process: {e}"));
                        }
                    }
                }
            }
        }

        self.get_worker(&worker_id)
            .ok_or_else(|| (StatusCode::INTERNAL_SERVER_ERROR, "Worker disappeared".into()))
    }

    /// List all worker records (newest first) with aggregate status counters.
    pub fn list_workers(&self) -> WorkerListResponse {
        let now_ms = unix_now_ms();
        let mut workers = Vec::new();
        let (mut running, mut stalled, mut idle, mut completed, mut failed, mut killed) =
            (0, 0, 0, 0, 0, 0);

        if let (Ok(mut slots), Ok(order)) = (self.inner.slots.write(), self.inner.order.read()) {
            for id in order.iter().rev() {
                if let Some(slot) = slots.get_mut(id) {
                    if slot.status == WorkerStatus::Running
                        && now_ms.saturating_sub(slot.heartbeat_ms) >= slot.stall_threshold_ms
                    {
                        slot.status = WorkerStatus::Stalled;
                    }
                    match slot.status {
                        WorkerStatus::Running => running += 1,
                        WorkerStatus::Stalled => stalled += 1,
                        WorkerStatus::Idle => idle += 1,
                        WorkerStatus::Completed => completed += 1,
                        WorkerStatus::Failed => failed += 1,
                        WorkerStatus::Killed => killed += 1,
                    }
                    workers.push(slot.to_record(now_ms));
                }
            }
        }

        let total = workers.len();
        WorkerListResponse {
            workers,
            total,
            running,
            stalled,
            idle,
            completed,
            failed,
            killed,
            stall_threshold_ms: self.inner.default_stall_threshold_ms,
        }
    }

    /// Inspect a single worker record by ID.
    pub fn get_worker(&self, id: &str) -> Option<WorkerRecord> {
        let now_ms = unix_now_ms();
        let mut slots = self.inner.slots.write().ok()?;
        let slot = slots.get_mut(id)?;
        if slot.status == WorkerStatus::Running
            && now_ms.saturating_sub(slot.heartbeat_ms) >= slot.stall_threshold_ms
        {
            slot.status = WorkerStatus::Stalled;
        }
        Some(slot.to_record(now_ms))
    }

    /// Deliver an inter-agent / supervisor message to a worker's bounded message ring buffer
    /// (and forward as JSON line to stdin if the worker is currently running).
    pub async fn send_message(
        &self,
        id: &str,
        req: SendWorkerMessageRequest,
    ) -> Result<WorkerMessageResponse, (StatusCode, String)> {
        let sender = sanitize_label(
            req.sender.as_deref().unwrap_or("supervisor"),
            MAX_SENDER_LEN,
            "Message sender",
        )
        .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

        let body_trimmed = req.body.trim();
        if body_trimmed.is_empty() {
            return Err((StatusCode::BAD_REQUEST, "Message body cannot be empty".into()));
        }
        if body_trimmed.contains('\0') {
            return Err((
                StatusCode::BAD_REQUEST,
                "Message body cannot contain NUL bytes".into(),
            ));
        }
        let body = truncate_utf8(body_trimmed, MAX_MESSAGE_BYTES);

        let now_ms = unix_now_ms();
        let msg_id = self.next_message_id();

        let stdin_tx = {
            let slots = self
                .inner
                .slots
                .read()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Worker lock poisoned".into()))?;
            let Some(slot) = slots.get(id) else {
                return Err((StatusCode::NOT_FOUND, format!("Worker '{id}' not found")));
            };
            if slot.status.is_terminal() {
                return Err((
                    StatusCode::CONFLICT,
                    format!("Worker '{id}' is already terminal ({:?})", slot.status),
                ));
            }
            slot.live.as_ref().and_then(|l| l.stdin_tx.clone())
        };

        let mut delivered = false;
        if let Some(tx) = stdin_tx {
            let payload = serde_json::json!({
                "id": msg_id,
                "sender": sender,
                "recipient": id,
                "body": body,
                "timestamp_ms": now_ms,
            })
            .to_string();
            if tx.try_send(payload).is_ok() {
                delivered = true;
            }
        }

        let message = WorkerMessage {
            id: msg_id,
            sender,
            recipient: id.to_string(),
            body,
            timestamp_ms: now_ms,
            delivered,
        };

        let final_status = {
            let mut slots = self
                .inner
                .slots
                .write()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Worker lock poisoned".into()))?;
            let Some(slot) = slots.get_mut(id) else {
                return Err((StatusCode::NOT_FOUND, format!("Worker '{id}' not found")));
            };
            slot.push_message(message.clone());
            if slot.status == WorkerStatus::Idle {
                slot.heartbeat_ms = now_ms;
            }
            slot.status
        };

        Ok(WorkerMessageResponse {
            ok: true,
            worker_id: id.to_string(),
            status: final_status,
            message,
        })
    }

    /// Cleanly terminate a worker's process group and mark it as `killed`.
    pub fn kill_worker(&self, id: &str) -> Result<WorkerRecord, (StatusCode, String)> {
        let now_ms = unix_now_ms();
        let mut slots = self
            .inner
            .slots
            .write()
            .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Worker lock poisoned".into()))?;
        let Some(slot) = slots.get_mut(id) else {
            return Err((StatusCode::NOT_FOUND, format!("Worker '{id}' not found")));
        };

        if let Some(live) = slot.live.take() {
            live.kill_requested.store(true, Ordering::SeqCst);
            live.kill_notify.notify_waiters();
            if let Some(pid) = live.pid {
                terminate_process_group(pid, false);
            }
        }

        if !slot.status.is_terminal() {
            slot.status = WorkerStatus::Killed;
            slot.finished_at_ms = Some(now_ms);
            slot.heartbeat_ms = now_ms;
            slot.error = Some("Terminated by supervisor".to_string());
        }

        Ok(slot.to_record(now_ms))
    }

    /// Run watchdog stall detection across all workers.
    pub fn evaluate_health(&self, override_threshold_ms: Option<u64>) -> WorkerHealthResponse {
        let now_ms = unix_now_ms();
        let threshold = clamp_stall_threshold(
            override_threshold_ms.unwrap_or(self.inner.default_stall_threshold_ms),
        );

        let mut total = 0usize;
        let mut running = 0usize;
        let mut stalled = 0usize;
        let mut idle = 0usize;
        let mut completed = 0usize;
        let mut failed = 0usize;
        let mut killed = 0usize;
        let mut stalled_workers = Vec::new();

        if let Ok(mut slots) = self.inner.slots.write() {
            for slot in slots.values_mut() {
                total += 1;
                let effective_threshold = override_threshold_ms
                    .map(clamp_stall_threshold)
                    .unwrap_or(slot.stall_threshold_ms);
                if slot.status.is_active()
                    && now_ms.saturating_sub(slot.heartbeat_ms) >= effective_threshold
                {
                    slot.status = WorkerStatus::Stalled;
                }
                match slot.status {
                    WorkerStatus::Running => running += 1,
                    WorkerStatus::Stalled => {
                        stalled += 1;
                        stalled_workers.push(StalledWorkerSummary {
                            id: slot.id.clone(),
                            name: slot.name.clone(),
                            role: slot.role.clone(),
                            kind: slot.kind,
                            heartbeat_ms: slot.heartbeat_ms,
                            heartbeat_age_ms: now_ms.saturating_sub(slot.heartbeat_ms),
                        });
                    }
                    WorkerStatus::Idle => idle += 1,
                    WorkerStatus::Completed => completed += 1,
                    WorkerStatus::Failed => failed += 1,
                    WorkerStatus::Killed => killed += 1,
                }
            }
        }

        stalled_workers.sort_by_key(|a| std::cmp::Reverse(a.heartbeat_age_ms));

        WorkerHealthResponse {
            ok: stalled == 0,
            total,
            running,
            stalled,
            idle,
            completed,
            failed,
            killed,
            stall_threshold_ms: threshold,
            stalled_workers,
            checked_at_ms: now_ms,
        }
    }

    /// Helper for deterministic stall-detection tests.
    #[cfg(test)]
    pub fn set_worker_heartbeat_for_test(&self, id: &str, heartbeat_ms: u64) -> bool {
        if let Ok(mut slots) = self.inner.slots.write() {
            if let Some(slot) = slots.get_mut(id) {
                slot.heartbeat_ms = heartbeat_ms;
                return true;
            }
        }
        false
    }

    fn record_stdout_line(&self, id: &str, line: &str) {
        let now_ms = unix_now_ms();
        if let Ok(mut slots) = self.inner.slots.write() {
            if let Some(slot) = slots.get_mut(id) {
                slot.push_stdout_line(line, now_ms);
            }
        }
    }

    fn mark_finished(
        &self,
        id: &str,
        status: WorkerStatus,
        exit_code: Option<i32>,
        error: Option<String>,
        workdir: &Path,
    ) {
        let now_ms = unix_now_ms();
        let artifacts = scan_workdir_artifacts(workdir);
        if let Ok(mut slots) = self.inner.slots.write() {
            if let Some(slot) = slots.get_mut(id) {
                slot.live = None;
                if !slot.status.is_terminal() {
                    slot.status = status;
                    slot.exit_code = exit_code;
                    slot.error = error;
                    slot.finished_at_ms = Some(now_ms);
                }
                slot.heartbeat_ms = now_ms;
                slot.artifacts = artifacts;
            }
        }
    }
}

#[allow(clippy::too_many_arguments)]
async fn supervise_child_process(
    runtime: WorkerRuntimeState,
    worker_id: String,
    workdir: PathBuf,
    mut child: tokio::process::Child,
    pid: Option<u32>,
    kill_requested: Arc<AtomicBool>,
    kill_notify: Arc<Notify>,
    mut stdin_rx: mpsc::Receiver<String>,
    timeout: Duration,
) {
    // Forward supervisor messages to child stdin if piped.
    if let Some(mut stdin) = child.stdin.take() {
        tokio::spawn(async move {
            while let Some(line) = stdin_rx.recv().await {
                if stdin.write_all(line.as_bytes()).await.is_err() {
                    break;
                }
                if stdin.write_all(b"\n").await.is_err() {
                    break;
                }
                let _ = stdin.flush().await;
            }
        });
    }

    // Drain stdout and stderr in bounded chunks so arbitrarily long newline-free output
    // cannot exhaust server memory, refreshing heartbeats on every line.
    let stdout_task = child.stdout.take().map(|out| {
        let rt = runtime.clone();
        let wid = worker_id.clone();
        tokio::spawn(async move {
            drain_bounded_lines(out, rt, wid, "").await;
        })
    });

    let stderr_task = child.stderr.take().map(|err| {
        let rt = runtime.clone();
        let wid = worker_id.clone();
        tokio::spawn(async move {
            drain_bounded_lines(err, rt, wid, "[stderr] ").await;
        })
    });

    enum WaitOutcome {
        Exited(std::io::Result<std::process::ExitStatus>),
        Killed,
        TimedOut,
    }

    let outcome = tokio::select! {
        res = child.wait() => WaitOutcome::Exited(res),
        _ = kill_notify.notified() => WaitOutcome::Killed,
        _ = tokio::time::sleep(timeout) => WaitOutcome::TimedOut,
    };

    let (final_status, exit_code, error) = match outcome {
        WaitOutcome::Exited(Ok(status)) => {
            if kill_requested.load(Ordering::SeqCst) {
                if let Some(p) = pid {
                    escalate_remaining_process_group(p, Duration::from_millis(200)).await;
                }
                (
                    WorkerStatus::Killed,
                    status.code(),
                    Some("Terminated by supervisor".to_string()),
                )
            } else if status.success() {
                (WorkerStatus::Completed, status.code(), None)
            } else {
                (
                    WorkerStatus::Failed,
                    status.code(),
                    Some(format!("Worker exited with status {status}")),
                )
            }
        }
        WaitOutcome::Exited(Err(e)) => (
            WorkerStatus::Failed,
            None,
            Some(format!("Failed waiting for worker process: {e}")),
        ),
        WaitOutcome::Killed => {
            reap_process_group(&mut child, pid).await;
            (
                WorkerStatus::Killed,
                None,
                Some("Terminated by supervisor".to_string()),
            )
        }
        WaitOutcome::TimedOut => {
            reap_process_group(&mut child, pid).await;
            (
                WorkerStatus::Failed,
                None,
                Some(format!("Worker exceeded timeout ({}s)", timeout.as_secs())),
            )
        }
    };

    if let Some(t) = stdout_task {
        let _ = tokio::time::timeout(Duration::from_millis(250), t).await;
    }
    if let Some(t) = stderr_task {
        let _ = tokio::time::timeout(Duration::from_millis(250), t).await;
    }

    runtime.mark_finished(&worker_id, final_status, exit_code, error, &workdir);
}

/// Read lines from a child pipe while capping per-line memory at `MAX_STDOUT_LINE_BYTES`
/// before buffering so a noisy newline-free worker cannot exhaust server memory.
async fn drain_bounded_lines<R: AsyncRead + Unpin>(
    pipe: R,
    runtime: WorkerRuntimeState,
    worker_id: String,
    prefix: &'static str,
) {
    let mut reader = BufReader::with_capacity(4096, pipe);
    let mut line_buf: Vec<u8> = Vec::with_capacity(MAX_STDOUT_LINE_BYTES.min(512));

    let flush_line = |buf: &mut Vec<u8>| {
        if buf.ends_with(b"\r") {
            buf.pop();
        }
        let text = String::from_utf8_lossy(buf);
        if prefix.is_empty() {
            runtime.record_stdout_line(&worker_id, &text);
        } else {
            runtime.record_stdout_line(&worker_id, &format!("{prefix}{text}"));
        }
        buf.clear();
    };

    loop {
        let chunk = match reader.fill_buf().await {
            Ok([]) | Err(_) => break,
            Ok(c) => c,
        };
        if let Some(nl_pos) = chunk.iter().position(|&b| b == b'\n') {
            let remaining = MAX_STDOUT_LINE_BYTES.saturating_sub(line_buf.len());
            if remaining > 0 {
                let take = nl_pos.min(remaining);
                line_buf.extend_from_slice(&chunk[..take]);
            }
            reader.consume(nl_pos + 1);
            flush_line(&mut line_buf);
        } else {
            let remaining = MAX_STDOUT_LINE_BYTES.saturating_sub(line_buf.len());
            if remaining > 0 {
                let take = chunk.len().min(remaining);
                line_buf.extend_from_slice(&chunk[..take]);
            }
            let len = chunk.len();
            reader.consume(len);
        }
    }

    if !line_buf.is_empty() {
        flush_line(&mut line_buf);
    }
}

async fn escalate_remaining_process_group(pgid: u32, grace: Duration) {
    let deadline = tokio::time::Instant::now() + grace;
    while process_group_is_alive(pgid) {
        let now = tokio::time::Instant::now();
        if now >= deadline {
            terminate_process_group(pgid, true);
            break;
        }
        let step = (deadline - now).min(Duration::from_millis(20));
        tokio::time::sleep(step).await;
    }
}

async fn reap_process_group(child: &mut tokio::process::Child, pid: Option<u32>) {
    let grace = Duration::from_millis(200);
    let deadline = tokio::time::Instant::now() + grace;
    if let Some(p) = pid {
        terminate_process_group(p, false);
    }
    let graceful = tokio::time::timeout_at(deadline, child.wait()).await;
    if graceful.is_ok() {
        // Leader exited, but descendants in the process group may have ignored SIGTERM.
        if let Some(p) = pid {
            let remaining = deadline.saturating_duration_since(tokio::time::Instant::now());
            escalate_remaining_process_group(p, remaining).await;
        }
    } else {
        if let Some(p) = pid {
            terminate_process_group(p, true);
        }
        let _ = child.start_kill();
        let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
    }
}

#[cfg(unix)]
fn process_group_is_alive(pgid: u32) -> bool {
    if pgid <= 1 || pgid > i32::MAX as u32 {
        return false;
    }
    const EPERM: i32 = 1;
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    // SAFETY: Standard POSIX kill(2) probe with signal 0 on validated positive pgid negated.
    let rc = unsafe { kill(-(pgid as i32), 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(EPERM)
}

#[cfg(not(unix))]
fn process_group_is_alive(_pgid: u32) -> bool {
    false
}

#[cfg(unix)]
fn terminate_process_group(pgid: u32, force: bool) {
    // Guard against 0 or 1 (never signal own process group or init).
    if pgid <= 1 || pgid > i32::MAX as u32 {
        return;
    }
    const SIGTERM: i32 = 15;
    const SIGKILL: i32 = 9;
    extern "C" {
        fn kill(pid: i32, sig: i32) -> i32;
    }
    let sig = if force { SIGKILL } else { SIGTERM };
    // SAFETY: Standard POSIX kill(2) with a validated positive process group id negated.
    unsafe {
        let _ = kill(-(pgid as i32), sig);
    }
}

#[cfg(not(unix))]
fn terminate_process_group(_pgid: u32, _force: bool) {}

/// Strictly validate an argv-only launcher specification with zero shell interpolation.
pub fn validate_launch_spec(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
) -> Result<ValidatedLaunchSpec, String> {
    validate_worker_args(&req.args)?;

    match req.kind {
        WorkerKind::PythonScience => validate_python_science_launch(req, allowed_roots),
        WorkerKind::SlurmJob => validate_slurm_job_launch(req, allowed_roots),
        WorkerKind::CliAgent => validate_cli_agent_launch(req),
    }
}

fn validate_worker_args(args: &[String]) -> Result<(), String> {
    if args.len() > MAX_WORKER_ARGS {
        return Err(format!(
            "Too many arguments ({} > max {MAX_WORKER_ARGS})",
            args.len()
        ));
    }
    for arg in args {
        if arg.len() > MAX_WORKER_ARG_LEN {
            return Err(format!(
                "Argument exceeds maximum length ({MAX_WORKER_ARG_LEN} bytes)"
            ));
        }
        if arg.contains('\0') {
            return Err("Arguments cannot contain NUL bytes".to_string());
        }
    }
    Ok(())
}

fn validate_python_science_launch(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
) -> Result<ValidatedLaunchSpec, String> {
    for arg in &req.args {
        if arg == "-c" || arg == "--command" || arg.starts_with("-c") {
            return Err("Inline Python '-c' execution is forbidden; use an allowlisted module or confined script".to_string());
        }
    }

    let python = PathBuf::from(resolve_python_executable());

    if let Some(script_raw) = req
        .script_path
        .as_deref()
        .or_else(|| {
            req.launcher
                .as_deref()
                .filter(|l| l.ends_with(".py"))
        })
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        if !script_raw.ends_with(".py") {
            return Err("Python worker script_path must end with '.py'".to_string());
        }
        let canonical = security::validate_confined_local_path(script_raw, allowed_roots, true)?;
        if !canonical.is_file() {
            let label = security::sanitized_path_label(&canonical);
            return Err(format!("Python worker script '{label}' is not a regular file"));
        }
        let mut argv = vec!["-u".to_string(), canonical.to_string_lossy().to_string()];
        argv.extend(req.args.iter().cloned());
        let label = security::sanitized_path_label(&canonical);
        let preview = format!("python3 -u {label} {}", req.args.join(" "))
            .trim()
            .to_string();
        return Ok(ValidatedLaunchSpec {
            program: python,
            args: argv,
            preview,
        });
    }

    let module_raw = req
        .module
        .as_deref()
        .or(req.launcher.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| {
            "python_science worker requires an allowlisted 'module' or confined 'script_path'"
                .to_string()
        })?;

    if !is_allowed_python_module(module_raw) {
        return Err(format!(
            "Python module '{module_raw}' is not in the HaloSight science worker allowlist"
        ));
    }

    let mut argv = vec!["-u".to_string(), "-m".to_string(), module_raw.to_string()];
    argv.extend(req.args.iter().cloned());
    let preview = format!("python3 -u -m {module_raw} {}", req.args.join(" "))
        .trim()
        .to_string();
    Ok(ValidatedLaunchSpec {
        program: python,
        args: argv,
        preview,
    })
}

/// Strictly allowlisted resource flags for `sbatch` in `WorkerKind::SlurmJob`.
/// Dangerous flags (`--wrap`, `--prolog`, `--epilog`, `--output`, `--error`, `--chdir`, `--export`,
/// `--get-user-env`, `--bcast`, etc.) are intentionally excluded and rejected.
const ALLOWED_SBATCH_VALUE_FLAGS: &[&str] = &[
    "-J",
    "--job-name",
    "-p",
    "--partition",
    "-A",
    "--account",
    "-q",
    "--qos",
    "-N",
    "--nodes",
    "-n",
    "--ntasks",
    "--ntasks-per-node",
    "-c",
    "--cpus-per-task",
    "-t",
    "--time",
    "--mem",
    "--mem-per-cpu",
    "--gres",
    "--gpus",
    "--gpus-per-node",
    "--gpus-per-task",
    "-C",
    "--constraint",
    "--array",
    "-d",
    "--dependency",
    "--mail-type",
];

const ALLOWED_SBATCH_BOOL_FLAGS: &[&str] = &[
    "--parsable",
    "--exclusive",
    "--requeue",
    "--no-requeue",
    "--test-only",
];

fn validate_sbatch_args(args: &[String]) -> Result<Vec<String>, String> {
    let mut validated = Vec::with_capacity(args.len());
    let mut i = 0;
    while i < args.len() {
        let arg = args[i].as_str();
        if ALLOWED_SBATCH_BOOL_FLAGS.contains(&arg) {
            validated.push(arg.to_string());
            i += 1;
            continue;
        }
        if let Some((flag, val)) = arg.split_once('=') {
            if ALLOWED_SBATCH_VALUE_FLAGS.contains(&flag) && !val.is_empty() && !val.starts_with('-')
            {
                validated.push(arg.to_string());
                i += 1;
                continue;
            }
            return Err(format!("Disallowed sbatch option '{arg}' in slurm_job worker"));
        }
        if ALLOWED_SBATCH_VALUE_FLAGS.contains(&arg) {
            let Some(next) = args.get(i + 1) else {
                return Err(format!("sbatch option '{arg}' requires a value"));
            };
            if next.is_empty() || next.starts_with('-') {
                return Err(format!(
                    "Invalid value '{next}' for sbatch option '{arg}' in slurm_job worker"
                ));
            }
            validated.push(arg.to_string());
            validated.push(next.clone());
            i += 2;
            continue;
        }
        return Err(format!("Disallowed sbatch argument '{arg}' in slurm_job worker"));
    }
    Ok(validated)
}

fn validate_slurm_job_launch(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
) -> Result<ValidatedLaunchSpec, String> {
    let bin = req
        .launcher
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("squeue");

    if !ALLOWED_SLURM_BINARIES.contains(&bin) {
        return Err(format!(
            "Slurm launcher '{bin}' is not allowlisted (permitted: {})",
            ALLOWED_SLURM_BINARIES.join(", ")
        ));
    }

    let mut argv = if bin == "sbatch" {
        validate_sbatch_args(&req.args)?
    } else {
        req.args.clone()
    };
    if bin == "sbatch" {
        let script_raw = req
            .script_path
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .ok_or_else(|| "sbatch worker requires a confined 'script_path'".to_string())?;
        if !(script_raw.ends_with(".sh")
            || script_raw.ends_with(".sbatch")
            || script_raw.ends_with(".slurm"))
        {
            return Err("sbatch script_path must end with .sh, .sbatch, or .slurm".to_string());
        }
        let canonical = security::validate_confined_local_path(script_raw, allowed_roots, true)?;
        if !canonical.is_file() {
            let label = security::sanitized_path_label(&canonical);
            return Err(format!("sbatch script '{label}' is not a regular file"));
        }
        argv.push(canonical.to_string_lossy().to_string());
    } else if argv.is_empty() && bin == "squeue" {
        argv = vec!["--me".to_string(), "-o".to_string(), "%i %j %T %M %P".to_string()];
    }

    let preview = format!("{bin} {}", argv.join(" ")).trim().to_string();
    Ok(ValidatedLaunchSpec {
        program: PathBuf::from(bin),
        args: argv,
        preview,
    })
}

fn validate_cli_agent_launch(req: &SpawnWorkerRequest) -> Result<ValidatedLaunchSpec, String> {
    let bin = req
        .launcher
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "cli_agent worker requires an allowlisted 'launcher' binary".to_string())?;

    if !ALLOWED_CLI_AGENT_BINARIES.contains(&bin) {
        return Err(format!(
            "CLI agent launcher '{bin}' is not allowlisted (permitted: {})",
            ALLOWED_CLI_AGENT_BINARIES.join(", ")
        ));
    }

    if bin == "git" {
        for arg in &req.args {
            let lower = arg.to_ascii_lowercase();
            if lower.starts_with("-c")
                || lower == "config"
                || lower.starts_with("--config-env")
                || lower.starts_with("--git-dir")
                || lower.starts_with("--work-tree")
                || lower.starts_with("--exec-path")
                || lower.starts_with("--upload-pack")
                || lower.starts_with("--receive-pack")
                || lower.starts_with("--ssh-command")
                || lower.starts_with("--template")
            {
                return Err(format!(
                    "Disallowed git option '{arg}' in cli_agent worker"
                ));
            }
        }
    }

    let preview = format!("{bin} {}", req.args.join(" ")).trim().to_string();
    Ok(ValidatedLaunchSpec {
        program: PathBuf::from(bin),
        args: req.args.clone(),
        preview,
    })
}

/// Returns `true` iff `module_name` is a valid dot-separated Python module path whose top-level
/// package sits in the strict science allowlist.
pub fn is_allowed_python_module(module_name: &str) -> bool {
    let trimmed = module_name.trim();
    if trimmed.is_empty() || trimmed.len() > 128 {
        return false;
    }
    let segments: Vec<&str> = trimmed.split('.').collect();
    if segments.is_empty() {
        return false;
    }
    for seg in &segments {
        if seg.is_empty() {
            return false;
        }
        let mut chars = seg.chars();
        let Some(first) = chars.next() else {
            return false;
        };
        if !(first.is_ascii_alphabetic() || first == '_') {
            return false;
        }
        if !chars.all(|c| c.is_ascii_alphanumeric() || c == '_') {
            return false;
        }
    }
    let root = segments[0];
    upstream_runner::ALLOWED_UPSTREAM_MODULES.contains(&root)
        || ALLOWED_PYTHON_EXTRA_MODULES.contains(&root)
}

fn sanitize_label(raw: &str, max_len: usize, field_name: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(format!("{field_name} cannot be empty"));
    }
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err(format!("{field_name} contains disallowed control characters"));
    }
    Ok(truncate_utf8(trimmed, max_len))
}

fn clamp_stall_threshold(ms: u64) -> u64 {
    ms.clamp(MIN_STALL_THRESHOLD_MS, MAX_STALL_THRESHOLD_MS)
}

fn truncate_utf8(s: &str, max_bytes: usize) -> String {
    if s.len() <= max_bytes {
        return s.to_string();
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    s[..end].to_string()
}

fn unix_now_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0)
}

fn scan_workdir_artifacts(workdir: &Path) -> Vec<WorkerArtifact> {
    let mut out = Vec::new();
    let Ok(entries) = std::fs::read_dir(workdir) else {
        return out;
    };
    for entry in entries.flatten() {
        if out.len() >= MAX_WORKER_ARTIFACTS {
            break;
        }
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Ok(meta) = entry.metadata() else {
            continue;
        };
        let modified_at_ms = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let name = entry.file_name().to_string_lossy().to_string();
        out.push(WorkerArtifact {
            name,
            path: path.display().to_string(),
            size_bytes: meta.len(),
            modified_at_ms,
        });
    }
    out.sort_by_key(|a| std::cmp::Reverse(a.modified_at_ms));
    out
}

/// Enforce loopback binding or configured `CGS_AUTH_TOKEN` authentication on worker endpoints.
///
/// Note: when `CGS_AUTH_TOKEN` is set, the server-wide `auth_token_middleware` has already
/// verified the caller's Bearer / `X-CGS-Token` header before reaching these handlers.
fn enforce_worker_access(state: &AppState) -> Result<(), Response> {
    let bind_addr = state.notebook.bind_addr();
    let is_loopback = jupyter_bridge::is_loopback_bind_addr(&bind_addr);
    let has_auth_token = state.auth_token.is_some();
    if is_loopback || has_auth_token {
        return Ok(());
    }
    Err((
        StatusCode::FORBIDDEN,
        Json(serde_json::json!({
            "error": "Worker runtime endpoints require a loopback bind address (127.0.0.1 / [::1]) or CGS_AUTH_TOKEN authentication"
        })),
    )
        .into_response())
}

fn error_response(status: StatusCode, message: String) -> Response {
    (status, Json(serde_json::json!({ "error": message }))).into_response()
}

/// `GET /api/workers`
pub async fn workers_list_handler(State(state): State<AppState>) -> Response {
    if let Err(resp) = enforce_worker_access(&state) {
        return resp;
    }
    let payload = state.worker_runtime.list_workers();
    (StatusCode::OK, Json(payload)).into_response()
}

/// Enforce execution policy on `POST /api/workers/spawn` so `CGS_AUTH_TOKEN` remote workers
/// cannot bypass `CGS_ALLOW_LOCAL_PYTHON=1` or `CGS_ENABLE_LOCAL_TERMINAL=1` opt-in gates.
fn enforce_worker_spawn_policy(state: &AppState, req: &SpawnWorkerRequest) -> Result<(), Response> {
    enforce_worker_access(state)?;
    match req.kind {
        WorkerKind::PythonScience => {
            let (allowed, reason) = state.notebook.execution_policy();
            if !allowed {
                return Err(error_response(StatusCode::FORBIDDEN, reason));
            }
        }
        WorkerKind::CliAgent | WorkerKind::SlurmJob => {
            let bind_addr = state.notebook.bind_addr();
            if let Err(reason) = state.terminal.execution_policy(&bind_addr) {
                return Err(error_response(StatusCode::FORBIDDEN, reason));
            }
        }
    }
    Ok(())
}

/// `POST /api/workers/spawn`
pub async fn workers_spawn_handler(
    State(state): State<AppState>,
    Json(req): Json<SpawnWorkerRequest>,
) -> Response {
    if let Err(resp) = enforce_worker_spawn_policy(&state, &req) {
        return resp;
    }
    match state.worker_runtime.spawn_worker(req) {
        Ok(record) => (StatusCode::CREATED, Json(record)).into_response(),
        Err((status, msg)) => error_response(status, msg),
    }
}

/// `GET /api/workers/{id}`
pub async fn workers_get_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(resp) = enforce_worker_access(&state) {
        return resp;
    }
    match state.worker_runtime.get_worker(&id) {
        Some(record) => (StatusCode::OK, Json(record)).into_response(),
        None => error_response(StatusCode::NOT_FOUND, format!("Worker '{id}' not found")),
    }
}

/// `POST /api/workers/{id}/message`
pub async fn workers_message_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
    Json(req): Json<SendWorkerMessageRequest>,
) -> Response {
    if let Err(resp) = enforce_worker_access(&state) {
        return resp;
    }
    match state.worker_runtime.send_message(&id, req).await {
        Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
        Err((status, msg)) => error_response(status, msg),
    }
}

/// `POST /api/workers/{id}/kill`
pub async fn workers_kill_handler(
    State(state): State<AppState>,
    AxumPath(id): AxumPath<String>,
) -> Response {
    if let Err(resp) = enforce_worker_access(&state) {
        return resp;
    }
    match state.worker_runtime.kill_worker(&id) {
        Ok(record) => (StatusCode::OK, Json(record)).into_response(),
        Err((status, msg)) => error_response(status, msg),
    }
}

/// `GET /api/workers/health`
pub async fn workers_health_handler(
    State(state): State<AppState>,
    Query(query): Query<WorkerHealthQuery>,
) -> Response {
    if let Err(resp) = enforce_worker_access(&state) {
        return resp;
    }
    let health = state.worker_runtime.evaluate_health(query.stall_threshold_ms);
    (StatusCode::OK, Json(health)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_test_runtime() -> (WorkerRuntimeState, PathBuf) {
        let dir = crate::test_temp::unique_test_dir("cgs-worker-rt");
        std::fs::create_dir_all(&dir).unwrap();
        let rt = WorkerRuntimeState::with_allowed_roots_for_test(
            dir.join("slots"),
            vec![dir.clone()],
            5_000,
        );
        (rt, dir)
    }

    #[test]
    fn test_allowlist_blocks_shells_and_python_inline_code() {
        let (_rt, dir) = make_test_runtime();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];

        // Shell injection attempts must fail
        for bad_bin in ["sh", "bash", "/bin/sh", "zsh", "python3; rm -rf /", "curl"] {
            let req = SpawnWorkerRequest {
                name: "bad".into(),
                role: "attacker".into(),
                kind: WorkerKind::CliAgent,
                workdir: None,
                launcher: Some(bad_bin.into()),
                module: None,
                script_path: None,
                args: vec!["-c".into(), "echo pwned".into()],
                start_idle: false,
                timeout_secs: None,
                stall_threshold_ms: None,
            };
            assert!(
                validate_launch_spec(&req, &roots).is_err(),
                "must reject CLI launcher '{bad_bin}'"
            );
        }

        // Python -c inline execution must fail
        let py_inline = SpawnWorkerRequest {
            name: "py-inline".into(),
            role: "analyst".into(),
            kind: WorkerKind::PythonScience,
            workdir: None,
            launcher: None,
            module: Some("platform".into()),
            script_path: None,
            args: vec!["-c".into(), "import os".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&py_inline, &roots).is_err());

        // Disallowed python module must fail
        let py_bad_mod = SpawnWorkerRequest {
            name: "py-os".into(),
            role: "analyst".into(),
            kind: WorkerKind::PythonScience,
            workdir: None,
            launcher: None,
            module: Some("os".into()),
            script_path: None,
            args: vec![],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&py_bad_mod, &roots).is_err());

        // Git config / exec-path injection must fail
        let git_inject = SpawnWorkerRequest {
            name: "git-bad".into(),
            role: "cli".into(),
            kind: WorkerKind::CliAgent,
            workdir: None,
            launcher: Some("git".into()),
            module: None,
            script_path: None,
            args: vec!["-c".into(), "core.sshCommand=sh".into(), "status".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&git_inject, &roots).is_err());

        // Valid allowlisted Slurm & Python specs succeed
        let slurm_ok = SpawnWorkerRequest {
            name: "slurm-probe".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("squeue".into()),
            module: None,
            script_path: None,
            args: vec![],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        let spec = validate_launch_spec(&slurm_ok, &roots).unwrap();
        assert_eq!(spec.program, PathBuf::from("squeue"));
        assert!(!spec.args.is_empty());

        let py_ok = SpawnWorkerRequest {
            name: "py-platform".into(),
            role: "science".into(),
            kind: WorkerKind::PythonScience,
            workdir: None,
            launcher: None,
            module: Some("platform".into()),
            script_path: None,
            args: vec![],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&py_ok, &roots).is_ok());
    }

    #[test]
    fn test_workdir_confinement_blocks_outside_and_traversal() {
        let (rt, dir) = make_test_runtime();
        let outside = crate::test_temp::unique_test_dir("cgs-worker-outside");
        std::fs::create_dir_all(&outside).unwrap();

        let inside = dir.join("nested");
        std::fs::create_dir_all(&inside).unwrap();

        assert!(rt
            .resolve_confined_workdir("w-1", Some(&inside.to_string_lossy()))
            .is_ok());
        assert!(rt
            .resolve_confined_workdir("w-2", Some(&outside.to_string_lossy()))
            .is_err());
        assert!(rt
            .resolve_confined_workdir("w-3", Some("../etc"))
            .is_err());
        assert!(rt
            .resolve_confined_workdir("w-4", Some("/etc"))
            .is_err());
    }

    #[tokio::test]
    async fn test_worker_lifecycle_stdout_ring_buffer_message_stall_and_kill() {
        let (rt, dir) = make_test_runtime();
        let script = dir.join("echo_worker.py");
        std::fs::write(
            &script,
            concat!(
                "import sys, time\n",
                "print('worker ready', flush=True)\n",
                "for i in range(3):\n",
                "    print(f'tick {i}', flush=True)\n",
                "line = sys.stdin.readline()\n",
                "if line:\n",
                "    print('got:' + line.strip(), flush=True)\n",
                "time.sleep(30)\n",
            ),
        )
        .unwrap();

        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "cgm-analyzer".into(),
                role: "spectrum_analyst".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: Some(script.to_string_lossy().to_string()),
                args: vec![],
                start_idle: false,
                timeout_secs: Some(60),
                stall_threshold_ms: Some(5_000),
            })
            .unwrap();
        assert_eq!(rec.status, WorkerStatus::Running);
        assert!(rec.pid.is_some());

        // Wait briefly for initial stdout lines
        let mut saw_ready = false;
        for _ in 0..40 {
            if let Some(cur) = rt.get_worker(&rec.id) {
                if cur.stdout_tail.iter().any(|l| l.contains("worker ready")) {
                    saw_ready = true;
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(saw_ready, "expected worker stdout tail to capture 'worker ready'");

        // Deliver a supervisor message via stdin and verify ring buffer
        let msg_resp = rt
            .send_message(
                &rec.id,
                SendWorkerMessageRequest {
                    sender: Some("astro_orca".into()),
                    body: "analyze sightline 42".into(),
                },
            )
            .await
            .unwrap();
        assert!(msg_resp.ok);
        assert!(msg_resp.message.delivered);

        // Simulate a stale heartbeat and verify watchdog stall detection
        assert!(rt.set_worker_heartbeat_for_test(&rec.id, 1_000));
        let health = rt.evaluate_health(Some(1_000));
        assert!(!health.ok);
        assert_eq!(health.stalled, 1);
        assert_eq!(health.stalled_workers[0].id, rec.id);

        // Clean kill terminates the process group and transitions status to killed
        let killed = rt.kill_worker(&rec.id).unwrap();
        assert_eq!(killed.status, WorkerStatus::Killed);
        assert!(killed.finished_at_ms.is_some());
    }

    #[tokio::test]
    async fn test_http_contract_worker_endpoints_and_loopback_guard() {
        let dir = crate::test_temp::unique_test_dir("cgs-worker-http");
        std::fs::create_dir_all(&dir).unwrap();
        let state = crate::AppState::new(dir.join("ui"), dir.join("cache"));
        let app = crate::build_router(state.clone());

        // 1. Spawn an idle worker slot on default loopback bind
        let spawn_body = serde_json::json!({
            "name": "voigt-worker-1",
            "role": "voigt_fitter",
            "kind": "python_science",
            "start_idle": true
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/workers/spawn")
                    .header("content-type", "application/json")
                    .body(Body::from(spawn_body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::CREATED);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let created: WorkerRecord = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(created.name, "voigt-worker-1");
        assert_eq!(created.status, WorkerStatus::Idle);

        // 2. GET /api/workers lists the created worker
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/workers")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let list: WorkerListResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(list.workers.iter().any(|w| w.id == created.id));

        // 3. POST /api/workers/{id}/message appends to message ring buffer
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/workers/{}/message", created.id))
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({"sender": "coordinator", "body": "ping"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);

        // 4. GET /api/workers/{id} reflects the recorded message (buffered, not delivered, for idle slot)
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri(format!("/api/workers/{}", created.id))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let fetched: WorkerRecord = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(fetched.messages.len(), 1);
        assert_eq!(fetched.messages[0].body, "ping");
        assert!(
            !fetched.messages[0].delivered,
            "idle-slot messages must remain buffered (delivered=false)"
        );

        // 5. GET /api/workers/health returns healthy summary
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/workers/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let health: WorkerHealthResponse = serde_json::from_slice(&bytes).unwrap();
        assert!(health.ok);
        assert_eq!(health.stalled, 0);

        // 6. POST /api/workers/{id}/kill transitions idle slot to killed
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/workers/{}/kill", created.id))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let killed: WorkerRecord = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(killed.status, WorkerStatus::Killed);

        // 7. Non-loopback binding without CGS_AUTH_TOKEN is forbidden (403)
        state.notebook.set_bind_addr("0.0.0.0:8787");
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/workers")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);
    }

    #[test]
    fn test_stored_worker_capacity_rejects_when_no_terminal_slot_evictable() {
        let (rt, dir) = make_test_runtime();
        let mut first_id = String::new();
        for i in 0..MAX_STORED_WORKERS {
            let rec = rt
                .spawn_worker(SpawnWorkerRequest {
                    name: format!("idle-{i}"),
                    role: "slot".into(),
                    kind: WorkerKind::PythonScience,
                    workdir: Some(dir.to_string_lossy().to_string()),
                    launcher: None,
                    module: None,
                    script_path: None,
                    args: vec![],
                    start_idle: true,
                    timeout_secs: None,
                    stall_threshold_ms: None,
                })
                .unwrap();
            if i == 0 {
                first_id = rec.id;
            }
        }
        assert_eq!(rt.list_workers().total, MAX_STORED_WORKERS);

        // With 128 non-terminal idle slots, spawning another must fail with 429.
        let err = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "overflow".into(),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap_err();
        assert_eq!(err.0, StatusCode::TOO_MANY_REQUESTS);
        assert_eq!(rt.list_workers().total, MAX_STORED_WORKERS);

        // Once one slot becomes terminal, eviction succeeds and a new slot is accepted.
        rt.kill_worker(&first_id).unwrap();
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "after-evict".into(),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();
        assert_eq!(rec.name, "after-evict");
        assert_eq!(rt.list_workers().total, MAX_STORED_WORKERS);
        assert!(rt.get_worker(&first_id).is_none());
    }

    #[tokio::test]
    async fn test_bounded_line_drain_caps_oversized_newline_free_output() {
        let (rt, dir) = make_test_runtime();
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "drain-test".into(),
                role: "analyst".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();

        let mut payload = vec![b'A'; MAX_STDOUT_LINE_BYTES * 8];
        payload.push(b'\n');
        payload.extend_from_slice(b"after-huge-line\r\n");
        payload.extend_from_slice(b"trailing-no-newline");

        drain_bounded_lines(std::io::Cursor::new(payload), rt.clone(), rec.id.clone(), "").await;

        let updated = rt.get_worker(&rec.id).unwrap();
        assert_eq!(updated.stdout_tail.len(), 3);
        assert_eq!(updated.stdout_tail[0].len(), MAX_STDOUT_LINE_BYTES);
        assert_eq!(updated.stdout_tail[1], "after-huge-line");
        assert_eq!(updated.stdout_tail[2], "trailing-no-newline");
    }

    #[tokio::test]
    async fn test_concurrent_spawn_admission_is_atomic() {
        let (rt, dir) = make_test_runtime();
        let script = dir.join("sleep_worker.py");
        std::fs::write(&script, "import time\ntime.sleep(30)\n").unwrap();

        let attempts = MAX_CONCURRENT_WORKERS + 6;
        let barrier = Arc::new(std::sync::Barrier::new(attempts));
        let mut handles = Vec::with_capacity(attempts);
        for i in 0..attempts {
            let rt_c = rt.clone();
            let dir_c = dir.clone();
            let script_c = script.clone();
            let bar = Arc::clone(&barrier);
            handles.push(tokio::task::spawn_blocking(move || {
                bar.wait();
                rt_c.spawn_worker(SpawnWorkerRequest {
                    name: format!("burst-{i}"),
                    role: "burst".into(),
                    kind: WorkerKind::PythonScience,
                    workdir: Some(dir_c.to_string_lossy().to_string()),
                    launcher: None,
                    module: None,
                    script_path: Some(script_c.to_string_lossy().to_string()),
                    args: vec![],
                    start_idle: false,
                    timeout_secs: Some(30),
                    stall_threshold_ms: None,
                })
            }));
        }

        let mut succeeded = Vec::new();
        let mut rejected_429 = 0usize;
        for h in handles {
            match h.await.unwrap() {
                Ok(rec) => succeeded.push(rec.id),
                Err((StatusCode::TOO_MANY_REQUESTS, _)) => rejected_429 += 1,
                Err((code, msg)) => panic!("unexpected spawn error: {code} {msg}"),
            }
        }
        assert_eq!(succeeded.len(), MAX_CONCURRENT_WORKERS);
        assert_eq!(rejected_429, attempts - MAX_CONCURRENT_WORKERS);

        for id in succeeded {
            let _ = rt.kill_worker(&id);
        }
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_process_group_kill_escalates_for_sigterm_ignoring_descendant() {
        let (rt, dir) = make_test_runtime();
        let script = dir.join("fork_stubborn.py");
        std::fs::write(
            &script,
            concat!(
                "import os, signal, time\n",
                "pid = os.fork()\n",
                "if pid == 0:\n",
                "    signal.signal(signal.SIGTERM, signal.SIG_IGN)\n",
                "    time.sleep(30)\n",
                "else:\n",
                "    print(f'child={pid}', flush=True)\n",
                "    time.sleep(30)\n",
            ),
        )
        .unwrap();

        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "stubborn-pg".into(),
                role: "test".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: Some(script.to_string_lossy().to_string()),
                args: vec![],
                start_idle: false,
                timeout_secs: Some(30),
                stall_threshold_ms: None,
            })
            .unwrap();
        let pgid = rec.pid.expect("spawned worker must have pid/pgid");

        let mut saw_child = false;
        for _ in 0..40 {
            if let Some(cur) = rt.get_worker(&rec.id) {
                if cur.stdout_tail.iter().any(|l| l.starts_with("child=")) {
                    saw_child = true;
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(saw_child, "expected forked descendant pid output");

        rt.kill_worker(&rec.id).unwrap();

        // Wait up to 1.5s for supervisor escalation (SIGTERM -> 200ms grace -> SIGKILL to -pgid).
        let mut group_gone = false;
        for _ in 0..30 {
            if !process_group_is_alive(pgid) {
                group_gone = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(
            group_gone,
            "entire process group {pgid} (including SIGTERM-ignoring descendant) must be terminated"
        );
    }

    #[tokio::test]
    async fn test_audit53b01_spawn_enforces_execution_policy_on_token_protected_remote_worker() {
        let dir = crate::test_temp::unique_test_dir("cgs-worker-policy");
        std::fs::create_dir_all(&dir).unwrap();
        let mut state = crate::AppState::new(dir.join("ui"), dir.join("cache"));
        state.auth_token = Some("test-remote-token".to_string());
        state.notebook = state.notebook.with_token_protected(true);
        state.terminal = state.terminal.with_enabled_override(false);
        let app = crate::build_router(state.clone());

        // PythonScience spawn must be refused (403) on token-protected remote worker without opt-in
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/workers/spawn")
                    .header("content-type", "application/json")
                    .header("authorization", "Bearer test-remote-token")
                    .body(Body::from(
                        serde_json::json!({
                            "name": "remote-py",
                            "role": "analyst",
                            "kind": "python_science",
                            "start_idle": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // CliAgent spawn must be refused (403) when terminal opt-in is disabled
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/workers/spawn")
                    .header("content-type", "application/json")
                    .header("authorization", "Bearer test-remote-token")
                    .body(Body::from(
                        serde_json::json!({
                            "name": "remote-cli",
                            "role": "cli",
                            "kind": "cli_agent",
                            "launcher": "git",
                            "args": ["status"]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // SlurmJob spawn must be refused (403) when terminal opt-in is disabled
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/workers/spawn")
                    .header("content-type", "application/json")
                    .header("authorization", "Bearer test-remote-token")
                    .body(Body::from(
                        serde_json::json!({
                            "name": "remote-slurm",
                            "role": "hpc",
                            "kind": "slurm_job",
                            "launcher": "squeue"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_audit53b02_blocks_attached_git_flags_and_unsafe_sbatch_flags() {
        let (_rt, dir) = make_test_runtime();
        let script = dir.join("job.sbatch");
        std::fs::write(&script, "#!/bin/bash\necho ok\n").unwrap();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];

        // Attached git config / directory-override flags must all be rejected
        for bad_args in [
            vec!["-ccore.sshCommand=sh", "status"],
            vec!["-C/etc", "status"],
            vec!["-C", "/etc", "status"],
            vec!["--config-env=core.sshCommand=X", "status"],
            vec!["--git-dir=/tmp/evil", "status"],
            vec!["--work-tree=/etc", "status"],
            vec!["--template=/tmp/hooks", "init"],
        ] {
            let req = SpawnWorkerRequest {
                name: "git-bypass".into(),
                role: "cli".into(),
                kind: WorkerKind::CliAgent,
                workdir: None,
                launcher: Some("git".into()),
                module: None,
                script_path: None,
                args: bad_args.into_iter().map(String::from).collect(),
                start_idle: false,
                timeout_secs: None,
                stall_threshold_ms: None,
            };
            assert!(
                validate_launch_spec(&req, &roots).is_err(),
                "must reject git args {:?}",
                req.args
            );
        }

        // Unsafe sbatch flags must be rejected
        for bad_args in [
            vec!["--wrap=id"],
            vec!["--wrap", "id"],
            vec!["--prolog=/tmp/evil.sh"],
            vec!["--epilog=/tmp/evil.sh"],
            vec!["--output=/etc/cron.d/pwn"],
            vec!["-o", "/tmp/out"],
            vec!["--error=/tmp/err"],
            vec!["--chdir=/etc"],
            vec!["--export=ALL"],
        ] {
            let req = SpawnWorkerRequest {
                name: "sbatch-bad".into(),
                role: "hpc".into(),
                kind: WorkerKind::SlurmJob,
                workdir: None,
                launcher: Some("sbatch".into()),
                module: None,
                script_path: Some(script.to_string_lossy().to_string()),
                args: bad_args.into_iter().map(String::from).collect(),
                start_idle: false,
                timeout_secs: None,
                stall_threshold_ms: None,
            };
            assert!(
                validate_launch_spec(&req, &roots).is_err(),
                "must reject sbatch args {:?}",
                req.args
            );
        }

        // Safe allowlisted sbatch resource flags succeed
        let good_sbatch = SpawnWorkerRequest {
            name: "sbatch-good".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("sbatch".into()),
            module: None,
            script_path: Some(script.to_string_lossy().to_string()),
            args: vec![
                "--partition=general".into(),
                "-c".into(),
                "4".into(),
                "--mem=16G".into(),
                "--time".into(),
                "01:00:00".into(),
                "--parsable".into(),
            ],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&good_sbatch, &roots).is_ok());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_audit53b08_evicted_auto_slot_dir_is_cleaned_up_while_explicit_workdir_preserved() {
        let (rt, dir) = make_test_runtime();
        let explicit_dir = dir.join("user-explicit");
        std::fs::create_dir_all(&explicit_dir).unwrap();

        // Slot 0: auto-created slot directory (workdir: None)
        let first_auto = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "auto-0".into(),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: None,
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();
        let auto_path = PathBuf::from(&first_auto.workdir);
        assert!(auto_path.is_dir());

        // Slot 1: explicit user workdir
        let second_explicit = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "explicit-1".into(),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(explicit_dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();

        // Fill remaining capacity
        for i in 2..MAX_STORED_WORKERS {
            rt.spawn_worker(SpawnWorkerRequest {
                name: format!("idle-{i}"),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(explicit_dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();
        }

        // Mark both first slots terminal and trigger two evictions
        rt.kill_worker(&first_auto.id).unwrap();
        rt.kill_worker(&second_explicit.id).unwrap();

        for i in 0..2 {
            rt.spawn_worker(SpawnWorkerRequest {
                name: format!("evictor-{i}"),
                role: "slot".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(explicit_dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: None,
                args: vec![],
                start_idle: true,
                timeout_secs: None,
                stall_threshold_ms: None,
            })
            .unwrap();
        }

        assert!(
            !auto_path.exists(),
            "evicted auto-created worker slot dir must be removed from disk"
        );
        assert!(
            explicit_dir.is_dir(),
            "user-specified explicit workdir must never be removed on eviction"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
