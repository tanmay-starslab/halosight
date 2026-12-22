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
use std::collections::{HashMap, HashSet, VecDeque};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{
    atomic::{AtomicBool, AtomicU64, Ordering},
    Arc, RwLock,
};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncBufReadExt, AsyncRead, AsyncWriteExt, BufReader};
use tokio::process::Command;
use tokio::sync::{mpsc, oneshot, Notify};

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
];

/// Additional standard & scientific Python modules permitted for `WorkerKind::PythonScience`
/// beyond `upstream_runner::ALLOWED_UPSTREAM_MODULES`.
pub const ALLOWED_PYTHON_EXTRA_MODULES: &[&str] = &[
    "astropy",
    "cgs_client",
    "matplotlib",
    "numpy",
    "platform",
    "scipy",
    "site",
    "sysconfig",
];

/// Minimal allowlisted host environment variables forwarded to worker subprocesses after `env_clear()`.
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

type StdinMessage = (String, oneshot::Sender<bool>);

struct LiveProcessHandle {
    pid: Option<u32>,
    kill_requested: Arc<AtomicBool>,
    kill_notify: Arc<Notify>,
    stdin_tx: Option<mpsc::Sender<StdinMessage>>,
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
    tracked_slurm_jobs: RwLock<HashSet<String>>,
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

const TRACKED_SLURM_JOBS_FILENAME: &str = "tracked_slurm_jobs.json";
const MAX_TRACKED_SLURM_JOBS_BYTES: usize = 1024 * 1024;

fn load_tracked_slurm_jobs(slots_root: &Path) -> HashSet<String> {
    use std::io::Read as _;

    let path = slots_root.join(TRACKED_SLURM_JOBS_FILENAME);
    let Ok(sym_meta) = std::fs::symlink_metadata(&path) else {
        return HashSet::new();
    };
    if sym_meta.file_type().is_symlink()
        || !sym_meta.is_file()
        || sym_meta.len() > MAX_TRACKED_SLURM_JOBS_BYTES as u64
    {
        return HashSet::new();
    }
    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        open_opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let Ok(file) = open_opts.open(&path) else {
        return HashSet::new();
    };
    let Ok(meta) = file.metadata() else {
        return HashSet::new();
    };
    if !meta.is_file() || meta.len() > MAX_TRACKED_SLURM_JOBS_BYTES as u64 {
        return HashSet::new();
    }
    let mut raw = Vec::new();
    if file
        .take((MAX_TRACKED_SLURM_JOBS_BYTES + 1) as u64)
        .read_to_end(&mut raw)
        .is_err()
        || raw.len() > MAX_TRACKED_SLURM_JOBS_BYTES
    {
        return HashSet::new();
    }
    serde_json::from_slice::<Vec<String>>(&raw)
        .unwrap_or_default()
        .into_iter()
        .filter(|id| {
            !id.is_empty()
                && id.len() <= 64
                && id
                    .chars()
                    .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        })
        .collect()
}

fn save_tracked_slurm_jobs(slots_root: &Path, jobs: &HashSet<String>) {
    if std::fs::create_dir_all(slots_root).is_err() {
        return;
    }
    let mut sorted: Vec<&String> = jobs.iter().collect();
    sorted.sort();
    let Ok(json) = serde_json::to_string_pretty(&sorted) else {
        return;
    };
    let path = slots_root.join(TRACKED_SLURM_JOBS_FILENAME);
    let tmp = slots_root.join(format!(
        "{TRACKED_SLURM_JOBS_FILENAME}.{}.tmp",
        std::process::id()
    ));
    if std::fs::write(&tmp, json).is_ok() && std::fs::rename(&tmp, &path).is_err() {
        let _ = std::fs::remove_file(&tmp);
    }
}

impl WorkerRuntimeState {
    pub fn new(cache_root: PathBuf) -> Self {
        let slots_root = cache_root.join("worker_slots");
        let tracked = load_tracked_slurm_jobs(&slots_root);
        Self {
            inner: Arc::new(WorkerRuntimeInner {
                slots_root,
                allowed_roots_override: None,
                default_stall_threshold_ms: DEFAULT_STALL_THRESHOLD_MS,
                next_worker_seq: AtomicU64::new(1),
                next_message_seq: AtomicU64::new(1),
                slots: RwLock::new(HashMap::new()),
                order: RwLock::new(VecDeque::new()),
                tracked_slurm_jobs: RwLock::new(tracked),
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
                tracked_slurm_jobs: RwLock::new(HashSet::new()),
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
    pub async fn spawn_worker(
        &self,
        req: SpawnWorkerRequest,
    ) -> Result<WorkerRecord, (StatusCode, String)> {
        let name = sanitize_label(&req.name, MAX_NAME_LEN, "Worker name")
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
        let role = sanitize_label(&req.role, MAX_ROLE_LEN, "Worker role")
            .map_err(|e| (StatusCode::BAD_REQUEST, e))?;

        let worker_id = self.next_worker_id();
        let tracked_jobs = self
            .inner
            .tracked_slurm_jobs
            .read()
            .map(|g| g.clone())
            .unwrap_or_default();

        // Offload blocking filesystem checks (allowed_roots canonicalization, script/workdir
        // validation) to Tokio's blocking pool outside any RwLock guard.
        let rt_for_val = self.clone();
        let req_for_val = req.clone();
        let wid_for_val = worker_id.clone();
        let (launch_spec, explicit_workdir) = tokio::task::spawn_blocking(move || {
            let allowed_roots = rt_for_val.allowed_roots();
            let launch_spec = if req_for_val.start_idle {
                None
            } else {
                let spec = validate_launch_spec_with_slurm_jobs(
                    &req_for_val,
                    &allowed_roots,
                    &tracked_jobs,
                )
                .map_err(|e| (StatusCode::BAD_REQUEST, e))?;
                Some(spec)
            };

            let explicit_workdir = if let Some(raw) = req_for_val
                .workdir
                .as_deref()
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                Some(
                    rt_for_val
                        .resolve_confined_workdir(&wid_for_val, Some(raw))
                        .map_err(|e| (StatusCode::BAD_REQUEST, e))?,
                )
            } else {
                None
            };
            Ok::<_, (StatusCode, String)>((launch_spec, explicit_workdir))
        })
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Worker validation task failed: {e}"),
            )
        })??;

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

        let provisional_workdir = explicit_workdir
            .clone()
            .unwrap_or_else(|| self.inner.slots_root.join(&worker_id));

        // Atomically enforce concurrent-worker admission, stored-slot capacity/eviction,
        // and slot reservation under a single write lock (always locking `slots` before `order`),
        // with zero blocking filesystem I/O inside the lock.
        let evicted_auto_dirs = {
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
            let slot = WorkerSlot {
                id: worker_id.clone(),
                name,
                role,
                kind: req.kind,
                workdir: provisional_workdir,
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
                artifacts: Vec::new(),
                messages: VecDeque::with_capacity(16),
                stall_threshold_ms,
                live: None,
            };

            slots.insert(worker_id.clone(), slot);
            order.push_back(worker_id.clone());
            evicted_auto_dirs
        };

        // Materialize isolated slot directory (if needed), prune evicted auto-created slot
        // directories, and scan initial artifacts outside locks.
        let rt_for_fs = self.clone();
        let wid_for_fs = worker_id.clone();
        let fs_res = tokio::task::spawn_blocking(move || {
            if !evicted_auto_dirs.is_empty() {
                if let Ok(slots_root_canon) = std::fs::canonicalize(&rt_for_fs.inner.slots_root) {
                    for dir in evicted_auto_dirs {
                        if dir == slots_root_canon || !dir.starts_with(&slots_root_canon) {
                            continue;
                        }
                        if let Ok(sym_meta) = std::fs::symlink_metadata(&dir) {
                            if !sym_meta.file_type().is_symlink() && sym_meta.is_dir() {
                                let _ = std::fs::remove_dir_all(&dir);
                            }
                        }
                    }
                }
            }
            let workdir = match explicit_workdir {
                Some(dir) => dir,
                None => rt_for_fs
                    .resolve_confined_workdir(&wid_for_fs, None)
                    .map_err(|e| (StatusCode::BAD_REQUEST, e))?,
            };
            let artifacts = scan_workdir_artifacts(&workdir);
            Ok::<_, (StatusCode, String)>((workdir, artifacts))
        })
        .await
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Worker directory setup task failed: {e}"),
            )
        })?;

        let (workdir, initial_artifacts) = match fs_res {
            Ok(pair) => pair,
            Err(err) => {
                if let (Ok(mut slots), Ok(mut order)) =
                    (self.inner.slots.write(), self.inner.order.write())
                {
                    slots.remove(&worker_id);
                    order.retain(|id| id != &worker_id);
                }
                return Err(err);
            }
        };

        let mut already_terminal = false;
        if let Ok(mut slots) = self.inner.slots.write() {
            if let Some(slot) = slots.get_mut(&worker_id) {
                slot.workdir = workdir.clone();
                slot.artifacts = initial_artifacts;
                already_terminal = slot.status.is_terminal();
            } else {
                already_terminal = true;
            }
        }

        if let Some(spec) = launch_spec {
            if !already_terminal {
                let kill_requested = Arc::new(AtomicBool::new(false));
                let kill_notify = Arc::new(Notify::new());
                let (stdin_tx, stdin_rx) = mpsc::channel::<StdinMessage>(32);

                let mut cmd = Command::new(&spec.program);
                cmd.args(&spec.args)
                    .current_dir(&workdir)
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .kill_on_drop(true);

                // Clear inherited host environment and forward only minimal allowlisted vars.
                // Sanitize PATH to strip relative (e.g. `.`) and empty entries.
                cmd.env_clear();
                for var in ALLOWED_WORKER_ENV_VARS {
                    if *var == "PATH" {
                        if let Some(clean_path) =
                            crate::ai_workspace::sanitize_path_env(std::env::var_os("PATH").as_deref())
                        {
                            cmd.env("PATH", clean_path);
                        }
                    } else if let Some(val) = std::env::var_os(var) {
                        cmd.env(var, val);
                    }
                }
                if req.kind == WorkerKind::CliAgent {
                    // npm-installed CLIs run `#!/usr/bin/env node`; node sits in the same sanitized dirs.
                    if let Some(path) = crate::ai_workspace::local_cli_search_path() {
                        cmd.env("PATH", path);
                    } else {
                        cmd.env_remove("PATH");
                    }
                }
                cmd.env("HALOSIGHT_WORKER_ID", &worker_id);
                cmd.env("HALOSIGHT_WORKER_WORKDIR", &workdir);
                cmd.env("GIT_CONFIG_NOSYSTEM", "1");
                cmd.env("GIT_CONFIG_GLOBAL", "/dev/null");
                cmd.env("GIT_TERMINAL_PROMPT", "0");

                // Place every worker in its own process group/tree so kill/drop cleans up all descendants.
                security::configure_isolated_process_group(&mut cmd);

                match cmd.spawn() {
                    Ok(mut child) => {
                        let pid = child.id();
                        let spawned_ms = unix_now_ms();
                        let mut killed_during_spawn = false;
                        if let Ok(mut slots) = self.inner.slots.write() {
                            if let Some(slot) = slots.get_mut(&worker_id) {
                                if slot.status.is_terminal() {
                                    killed_during_spawn = true;
                                } else {
                                    slot.pid = pid;
                                    slot.heartbeat_ms = spawned_ms;
                                    slot.live = Some(LiveProcessHandle {
                                        pid,
                                        kill_requested: Arc::clone(&kill_requested),
                                        kill_notify: Arc::clone(&kill_notify),
                                        stdin_tx: Some(stdin_tx),
                                    });
                                }
                            } else {
                                killed_during_spawn = true;
                            }
                        }

                        if killed_during_spawn {
                            // Slot was killed while cmd.spawn() was in flight; terminate immediately
                            // and reap the child process group so no orphan survives.
                            if let Some(p) = pid {
                                terminate_process_group(p, true);
                            }
                            tokio::spawn(async move {
                                reap_process_group(&mut child, pid).await;
                            });
                        } else {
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
                    }
                    Err(e) => {
                        let finish_ms = unix_now_ms();
                        if let Ok(mut slots) = self.inner.slots.write() {
                            if let Some(slot) = slots.get_mut(&worker_id) {
                                if !slot.status.is_terminal() {
                                    slot.status = WorkerStatus::Failed;
                                    slot.finished_at_ms = Some(finish_ms);
                                    slot.heartbeat_ms = finish_ms;
                                    slot.error =
                                        Some(format!("Failed to spawn worker process: {e}"));
                                }
                            }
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
        let (mut running, mut stalled, mut idle, mut completed, mut failed, mut killed) =
            (0, 0, 0, 0, 0, 0);

        // Fast path: acquire shared read locks first (canonical lock order: slots -> order).
        // Only upgrade to an exclusive write lock if at least one Running worker just crossed
        // its stall threshold.
        let fast_result = if let (Ok(slots), Ok(order)) =
            (self.inner.slots.read(), self.inner.order.read())
        {
            let needs_stall_transition = order.iter().any(|id| {
                slots.get(id).is_some_and(|slot| {
                    slot.status == WorkerStatus::Running
                        && now_ms.saturating_sub(slot.heartbeat_ms) >= slot.stall_threshold_ms
                })
            });
            if !needs_stall_transition {
                let mut workers = Vec::with_capacity(order.len());
                for id in order.iter().rev() {
                    if let Some(slot) = slots.get(id) {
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
                Some(workers)
            } else {
                None
            }
        } else {
            Some(Vec::new())
        };

        let workers = match fast_result {
            Some(w) => w,
            None => {
                let mut workers = Vec::new();
                if let (Ok(mut slots), Ok(order)) =
                    (self.inner.slots.write(), self.inner.order.read())
                {
                    workers.reserve(order.len());
                    for id in order.iter().rev() {
                        if let Some(slot) = slots.get_mut(id) {
                            if slot.status == WorkerStatus::Running
                                && now_ms.saturating_sub(slot.heartbeat_ms)
                                    >= slot.stall_threshold_ms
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
                workers
            }
        };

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
        // Fast path: shared read lock when worker does not need a Running -> Stalled transition.
        {
            let slots = self.inner.slots.read().ok()?;
            let slot = slots.get(id)?;
            if !(slot.status == WorkerStatus::Running
                && now_ms.saturating_sub(slot.heartbeat_ms) >= slot.stall_threshold_ms)
            {
                return Some(slot.to_record(now_ms));
            }
        }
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
            let (ack_tx, ack_rx) = oneshot::channel::<bool>();
            if tx.try_send((payload, ack_tx)).is_ok() {
                if let Ok(Ok(true)) = tokio::time::timeout(Duration::from_secs(2), ack_rx).await {
                    delivered = true;
                }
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
            if slot.status.is_terminal() {
                return Err((
                    StatusCode::CONFLICT,
                    format!("Worker '{id}' is already terminal ({:?})", slot.status),
                ));
            }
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
        let (live_opt, record) = {
            let mut slots = self
                .inner
                .slots
                .write()
                .map_err(|_| (StatusCode::INTERNAL_SERVER_ERROR, "Worker lock poisoned".into()))?;
            let Some(slot) = slots.get_mut(id) else {
                return Err((StatusCode::NOT_FOUND, format!("Worker '{id}' not found")));
            };

            let live_opt = slot.live.take();
            if !slot.status.is_terminal() {
                slot.status = WorkerStatus::Killed;
                slot.finished_at_ms = Some(now_ms);
                slot.heartbeat_ms = now_ms;
                slot.error = Some("Terminated by supervisor".to_string());
            }
            (live_opt, slot.to_record(now_ms))
        };

        // Signal and terminate the process group outside the exclusive slots write lock.
        if let Some(live) = live_opt {
            live.kill_requested.store(true, Ordering::SeqCst);
            live.kill_notify.notify_waiters();
            if let Some(pid) = live.pid {
                terminate_process_group(pid, false);
            }
        }

        Ok(record)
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

        // Fast path: shared read lock when no active worker needs a stall transition.
        let handled_readonly = if let Ok(slots) = self.inner.slots.read() {
            let needs_transition = slots.values().any(|slot| {
                let effective_threshold = override_threshold_ms
                    .map(clamp_stall_threshold)
                    .unwrap_or(slot.stall_threshold_ms);
                slot.status.is_active()
                    && slot.status != WorkerStatus::Stalled
                    && now_ms.saturating_sub(slot.heartbeat_ms) >= effective_threshold
            });
            if !needs_transition {
                for slot in slots.values() {
                    total += 1;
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
                true
            } else {
                false
            }
        } else {
            true
        };

        if !handled_readonly {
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

    /// Helper for registering a tracked Slurm job ID in tests.
    #[cfg(test)]
    pub fn track_slurm_job_for_test(&self, job_id: &str) {
        if let Ok(mut jobs) = self.inner.tracked_slurm_jobs.write() {
            if jobs.insert(job_id.to_string()) {
                save_tracked_slurm_jobs(&self.inner.slots_root, &jobs);
            }
        }
    }

    fn record_stdout_line(&self, id: &str, line: &str) {
        let now_ms = unix_now_ms();
        let mut is_sbatch = false;
        if let Ok(mut slots) = self.inner.slots.write() {
            if let Some(slot) = slots.get_mut(id) {
                is_sbatch = slot.kind == WorkerKind::SlurmJob
                    && slot
                        .command_preview
                        .split_whitespace()
                        .next()
                        .is_some_and(|cmd| cmd == "sbatch");
                slot.push_stdout_line(line, now_ms);
            }
        }
        if is_sbatch {
            if let Some(job_id) = extract_submitted_slurm_job_id(line) {
                if let Ok(mut jobs) = self.inner.tracked_slurm_jobs.write() {
                    if jobs.insert(job_id) {
                        save_tracked_slurm_jobs(&self.inner.slots_root, &jobs);
                    }
                }
            }
        }
    }

    async fn mark_finished(
        &self,
        id: &str,
        status: WorkerStatus,
        exit_code: Option<i32>,
        error: Option<String>,
        workdir: &Path,
    ) {
        let now_ms = unix_now_ms();
        let wd = workdir.to_path_buf();
        let artifacts = tokio::task::spawn_blocking(move || scan_workdir_artifacts(&wd))
            .await
            .unwrap_or_default();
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

async fn wait_for_kill(flag: &AtomicBool, notify: &Notify) {
    loop {
        let notified = notify.notified();
        if flag.load(Ordering::SeqCst) {
            return;
        }
        notified.await;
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
    mut stdin_rx: mpsc::Receiver<StdinMessage>,
    timeout: Duration,
) {
    // Forward supervisor messages to child stdin if piped, acknowledging write+flush via oneshot.
    let stdin_task = child.stdin.take().map(|mut stdin| {
        tokio::spawn(async move {
            while let Some((line, ack_tx)) = stdin_rx.recv().await {
                let ok = stdin.write_all(line.as_bytes()).await.is_ok()
                    && stdin.write_all(b"\n").await.is_ok()
                    && stdin.flush().await.is_ok();
                let _ = ack_tx.send(ok);
                if !ok {
                    break;
                }
            }
        })
    });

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
        _ = wait_for_kill(&kill_requested, &kill_notify) => WaitOutcome::Killed,
        _ = tokio::time::sleep(timeout) => WaitOutcome::TimedOut,
    };

    if let Some(t) = stdin_task {
        t.abort();
    }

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
        let abort_h = t.abort_handle();
        if tokio::time::timeout(Duration::from_millis(250), t).await.is_err() {
            abort_h.abort();
        }
    }
    if let Some(t) = stderr_task {
        let abort_h = t.abort_handle();
        if tokio::time::timeout(Duration::from_millis(250), t).await.is_err() {
            abort_h.abort();
        }
    }

    runtime
        .mark_finished(&worker_id, final_status, exit_code, error, &workdir)
        .await;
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
            Ok([]) => break,
            Ok(c) => c,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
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
    // SAFETY: Standard POSIX kill(2) probe with signal 0 on validated positive pgid negated.
    let rc = unsafe { libc::kill(-(pgid as i32), 0) };
    if rc == 0 {
        return true;
    }
    std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM)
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
    let sig = if force { libc::SIGKILL } else { libc::SIGTERM };
    // SAFETY: Standard POSIX kill(2) with a validated positive process group id negated.
    unsafe {
        let _ = libc::kill(-(pgid as i32), sig);
    }
}

#[cfg(not(unix))]
fn terminate_process_group(_pgid: u32, _force: bool) {}

/// Strictly validate an argv-only launcher specification with zero shell interpolation.
pub fn validate_launch_spec(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
) -> Result<ValidatedLaunchSpec, String> {
    let empty_jobs = HashSet::new();
    validate_launch_spec_with_slurm_jobs(req, allowed_roots, &empty_jobs)
}

fn validate_launch_spec_with_slurm_jobs(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
    tracked_slurm_jobs: &HashSet<String>,
) -> Result<ValidatedLaunchSpec, String> {
    validate_worker_args(&req.args)?;

    match req.kind {
        WorkerKind::PythonScience => validate_python_science_launch(req, allowed_roots),
        WorkerKind::SlurmJob => validate_slurm_job_launch(req, allowed_roots, tracked_slurm_jobs),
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

fn extract_submitted_slurm_job_id(line: &str) -> Option<String> {
    let trimmed = line.trim();
    if let Some(rest) = trimmed.strip_prefix("Submitted batch job ") {
        if let Some(token) = rest.split_whitespace().next() {
            if let Ok(valid) = crate::slurm_cluster::validate_job_id(token) {
                return Some(valid);
            }
        }
    }
    crate::slurm_cluster::parse_sbatch_job_id(trimmed).ok()
}

fn validate_confined_output_path(raw: &str, allowed_roots: &[PathBuf]) -> Result<PathBuf, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err("Slurm output/error path cannot be empty or contain NUL bytes".to_string());
    }
    if trimmed.starts_with('-') {
        return Err("Slurm output/error path cannot start with '-'".to_string());
    }
    if trimmed.ends_with('/') || trimmed.ends_with('\\') {
        return Err("Slurm output/error path must name a file, not a directory".to_string());
    }
    let path = PathBuf::from(trimmed);
    for comp in path.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err("Slurm output/error path cannot contain '..' traversal".to_string());
        }
    }
    if path.exists() {
        return security::validate_confined_local_path(trimmed, allowed_roots, true);
    }
    let parent = path
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .ok_or_else(|| {
            "Slurm output/error path must specify a confined directory inside allowed roots"
                .to_string()
        })?;
    let file_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .ok_or_else(|| "Slurm output/error path must include a valid file name".to_string())?;
    if file_name.starts_with('-') {
        return Err("Slurm output/error filename cannot start with '-'".to_string());
    }
    let canon_parent =
        security::validate_confined_local_path(&parent.to_string_lossy(), allowed_roots, true)?;
    if !canon_parent.is_dir() {
        return Err("Slurm output/error parent path is not a directory".to_string());
    }
    Ok(canon_parent.join(file_name))
}

fn is_valid_slurm_job_id(token: &str) -> bool {
    !token.is_empty()
        && token.len() <= 32
        && token.chars().all(|c| c.is_ascii_digit() || c == '_')
        && token.chars().any(|c| c.is_ascii_digit())
}

fn validate_slurm_job_launch(
    req: &SpawnWorkerRequest,
    allowed_roots: &[PathBuf],
    tracked_slurm_jobs: &HashSet<String>,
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

    let mut argv: Vec<String> = Vec::with_capacity(req.args.len() + 2);
    match bin {
        "squeue" => {
            const NO_VAL: &[&str] = &["--me", "-h", "--noheader", "-l", "--long", "--json", "--start"];
            const WITH_VAL: &[&str] = &[
                "-u", "--user", "-o", "--format", "-O", "--Format", "-j", "--jobs", "-p",
                "--partition", "-t", "--states",
            ];
            let mut i = 0;
            while i < req.args.len() {
                let arg = &req.args[i];
                if NO_VAL.contains(&arg.as_str()) {
                    argv.push(arg.clone());
                    i += 1;
                } else if let Some((flag, val)) = arg.split_once('=') {
                    if !WITH_VAL.contains(&flag) || val.is_empty() {
                        return Err(format!("Disallowed squeue argument '{arg}'"));
                    }
                    argv.push(arg.clone());
                    i += 1;
                } else if WITH_VAL.contains(&arg.as_str()) {
                    let Some(val) = req.args.get(i + 1) else {
                        return Err(format!("Missing value for squeue flag '{arg}'"));
                    };
                    argv.push(arg.clone());
                    argv.push(val.clone());
                    i += 2;
                } else {
                    return Err(format!("Disallowed squeue argument '{arg}'"));
                }
            }
            if argv.is_empty() {
                argv = vec![
                    "--me".to_string(),
                    "-o".to_string(),
                    "%i %j %T %M %P".to_string(),
                ];
            }
        }
        "sinfo" => {
            const NO_VAL: &[&str] = &[
                "-N", "--Node", "-s", "--summarize", "-h", "--noheader", "-l", "--long", "--json",
            ];
            const WITH_VAL: &[&str] = &[
                "-p", "--partition", "-o", "--format", "-O", "--Format", "-t", "--states",
            ];
            let mut i = 0;
            while i < req.args.len() {
                let arg = &req.args[i];
                if NO_VAL.contains(&arg.as_str()) {
                    argv.push(arg.clone());
                    i += 1;
                } else if let Some((flag, val)) = arg.split_once('=') {
                    if !WITH_VAL.contains(&flag) || val.is_empty() {
                        return Err(format!("Disallowed sinfo argument '{arg}'"));
                    }
                    argv.push(arg.clone());
                    i += 1;
                } else if WITH_VAL.contains(&arg.as_str()) {
                    let Some(val) = req.args.get(i + 1) else {
                        return Err(format!("Missing value for sinfo flag '{arg}'"));
                    };
                    argv.push(arg.clone());
                    argv.push(val.clone());
                    i += 2;
                } else {
                    return Err(format!("Disallowed sinfo argument '{arg}'"));
                }
            }
        }
        "sacct" => {
            const NO_VAL: &[&str] = &[
                "-X", "--allocations", "-n", "--noheader", "-p", "--parsable", "-P",
                "--parsable2", "--json",
            ];
            const WITH_VAL: &[&str] = &[
                "-j", "--jobs", "-o", "--format", "-u", "--user", "-S", "--starttime", "-E",
                "--endtime", "-s", "--state",
            ];
            let mut i = 0;
            while i < req.args.len() {
                let arg = &req.args[i];
                if NO_VAL.contains(&arg.as_str()) {
                    argv.push(arg.clone());
                    i += 1;
                } else if let Some((flag, val)) = arg.split_once('=') {
                    if !WITH_VAL.contains(&flag) || val.is_empty() {
                        return Err(format!("Disallowed sacct argument '{arg}'"));
                    }
                    argv.push(arg.clone());
                    i += 1;
                } else if WITH_VAL.contains(&arg.as_str()) {
                    let Some(val) = req.args.get(i + 1) else {
                        return Err(format!("Missing value for sacct flag '{arg}'"));
                    };
                    argv.push(arg.clone());
                    argv.push(val.clone());
                    i += 2;
                } else {
                    return Err(format!("Disallowed sacct argument '{arg}'"));
                }
            }
        }
        "sbatch" => {
            const NO_VAL: &[&str] = &["--parsable"];
            const WITH_SAFE_VAL: &[&str] = &[
                "-J",
                "--job-name",
                "-p",
                "--partition",
                "-t",
                "--time",
                "-N",
                "--nodes",
                "-n",
                "--ntasks",
                "-c",
                "--cpus-per-task",
                "--mem",
                "--mem-per-cpu",
                "-G",
                "--gpus",
                "--gres",
                "-A",
                "--account",
                "--qos",
            ];
            let mut i = 0;
            while i < req.args.len() {
                let arg = &req.args[i];
                if NO_VAL.contains(&arg.as_str()) {
                    argv.push(arg.clone());
                    i += 1;
                    continue;
                }
                // Explicitly handle confined path flags: -o/--output, -e/--error, -D/--chdir
                let path_flag: Option<(&str, &str, bool, usize)> = if arg == "-o"
                    || arg == "--output"
                    || arg == "-e"
                    || arg == "--error"
                    || arg == "-D"
                    || arg == "--chdir"
                {
                    let Some(val) = req.args.get(i + 1) else {
                        return Err(format!("Missing path value for sbatch flag '{arg}'"));
                    };
                    let is_dir = arg == "-D" || arg == "--chdir";
                    Some((arg.as_str(), val.as_str(), is_dir, 2))
                } else if let Some(val) = arg.strip_prefix("--output=") {
                    Some(("--output", val, false, 1))
                } else if let Some(val) = arg
                    .strip_prefix("-o")
                    .filter(|v| !v.is_empty() && !arg.starts_with("--"))
                {
                    Some(("-o", val, false, 1))
                } else if let Some(val) = arg.strip_prefix("--error=") {
                    Some(("--error", val, false, 1))
                } else if let Some(val) = arg.strip_prefix("-e").filter(|v| !v.is_empty() && !arg.starts_with("--")) {
                    Some(("-e", val, false, 1))
                } else if let Some(val) = arg.strip_prefix("--chdir=") {
                    Some(("--chdir", val, true, 1))
                } else if let Some(val) = arg.strip_prefix("-D").filter(|v| !v.is_empty() && !arg.starts_with("--")) {
                    Some(("-D", val, true, 1))
                } else {
                    None
                };

                if let Some((flag, raw_path, is_dir, advance)) = path_flag {
                    let confined = if is_dir {
                        let p = security::validate_confined_local_path(raw_path, allowed_roots, true)?;
                        if !p.is_dir() {
                            return Err("sbatch --chdir target must be an existing confined directory".to_string());
                        }
                        p
                    } else {
                        validate_confined_output_path(raw_path, allowed_roots)?
                    };
                    argv.push(flag.to_string());
                    argv.push(confined.to_string_lossy().to_string());
                    i += advance;
                    continue;
                }

                if let Some((flag, val)) = arg.split_once('=') {
                    if !WITH_SAFE_VAL.contains(&flag) || val.is_empty() || val.starts_with('-') {
                        return Err(format!("Disallowed sbatch argument '{arg}'"));
                    }
                    argv.push(arg.clone());
                    i += 1;
                } else if WITH_SAFE_VAL.contains(&arg.as_str()) {
                    let Some(val) = req.args.get(i + 1) else {
                        return Err(format!("Missing value for sbatch flag '{arg}'"));
                    };
                    if val.is_empty() || val.starts_with('-') {
                        return Err(format!("Disallowed value '{val}' for sbatch flag '{arg}'"));
                    }
                    argv.push(arg.clone());
                    argv.push(val.clone());
                    i += 2;
                } else {
                    return Err(format!("Disallowed sbatch argument '{arg}'"));
                }
            }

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
        }
        "scancel" => {
            let mut job_ids = 0usize;
            for arg in &req.args {
                if matches!(arg.as_str(), "-Q" | "--quiet" | "-v" | "--verbose") {
                    argv.push(arg.clone());
                } else if is_valid_slurm_job_id(arg) {
                    if !tracked_slurm_jobs.contains(arg) {
                        return Err(format!(
                            "scancel denied for untracked Slurm job ID '{arg}'; only jobs submitted by this worker runtime may be cancelled"
                        ));
                    }
                    argv.push(arg.clone());
                    job_ids += 1;
                } else {
                    return Err(format!("Disallowed scancel argument '{arg}'"));
                }
            }
            if job_ids == 0 {
                return Err("scancel requires at least one tracked Slurm job ID".to_string());
            }
        }
        "scontrol" => {
            const READONLY_ENTITIES: &[&str] = &[
                "job",
                "jobs",
                "node",
                "nodes",
                "partition",
                "partitions",
                "qos",
                "reservation",
                "config",
                "version",
            ];
            match req.args.as_slice() {
                [cmd] if cmd == "ping" || cmd == "version" => {
                    argv.push(cmd.clone());
                }
                [cmd, entity] if cmd == "show" && READONLY_ENTITIES.contains(&entity.as_str()) => {
                    argv.push(cmd.clone());
                    argv.push(entity.clone());
                }
                [cmd, entity, target]
                    if cmd == "show"
                        && READONLY_ENTITIES.contains(&entity.as_str())
                        && !target.starts_with('-')
                        && target
                            .chars()
                            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.')) =>
                {
                    argv.push(cmd.clone());
                    argv.push(entity.clone());
                    argv.push(target.clone());
                }
                _ => {
                    return Err(
                        "scontrol only permits read-only 'ping', 'version', or 'show <entity> [id]' invocations"
                            .to_string(),
                    );
                }
            }
        }
        _ => unreachable!(),
    }

    let preview = format!("{bin} {}", argv.join(" ")).trim().to_string();
    Ok(ValidatedLaunchSpec {
        program: PathBuf::from(bin),
        args: argv,
        preview,
    })
}

fn validate_git_readonly_args(args: &[String]) -> Result<Vec<String>, String> {
    const ALLOWED_GIT_SUBCOMMANDS: &[&str] = &[
        "status",
        "log",
        "diff",
        "rev-parse",
        "show",
        "describe",
        "ls-files",
    ];
    const ALLOWED_GIT_FLAGS: &[&str] = &[
        "-s",
        "--short",
        "-b",
        "--branch",
        "--porcelain",
        "--oneline",
        "--stat",
        "--numstat",
        "--shortstat",
        "--name-only",
        "--name-status",
        "--cached",
        "--staged",
        "--abbrev-ref",
        "--show-toplevel",
        "--verify",
        "--all",
        "--tags",
        "--no-patch",
        "-p",
        "--patch",
        "--graph",
        "--decorate",
        "--reverse",
        "--first-parent",
        "--no-merges",
        "--untracked-files=no",
        "--untracked-files=normal",
        "--untracked-files=all",
    ];
    const ALLOWED_GIT_VALUE_FLAGS: &[&str] = &["-n", "--max-count", "--since", "--until", "--format", "--pretty"];

    if args.is_empty() {
        return Err(
            "git cli_agent worker requires a read-only subcommand (status, log, diff, rev-parse, show, describe, ls-files)"
                .to_string(),
        );
    }

    // Reject any dangerous git config / repo-escape / external-command flags anywhere in argv.
    for arg in args {
        let lower = arg.to_ascii_lowercase();
        if arg.starts_with("-c")
            || arg.starts_with("-C")
            || lower == "config"
            || lower.starts_with("--config")
            || lower.starts_with("--git-dir")
            || lower.starts_with("--work-tree")
            || lower.starts_with("--exec-path")
            || lower.starts_with("--upload-pack")
            || lower.starts_with("--receive-pack")
            || lower.starts_with("--extcmd")
            || lower.starts_with("--output")
            || lower.starts_with("--textconv")
        {
            return Err(format!("Disallowed git option '{arg}' in cli_agent worker"));
        }
    }

    let subcmd = args[0].as_str();
    if !ALLOWED_GIT_SUBCOMMANDS.contains(&subcmd) {
        return Err(format!(
            "Git subcommand '{subcmd}' is not permitted (allowed read-only subcommands: {})",
            ALLOWED_GIT_SUBCOMMANDS.join(", ")
        ));
    }

    let mut after_double_dash = false;
    let mut i = 1usize;
    while i < args.len() {
        let arg = &args[i];
        if after_double_dash {
            if arg.starts_with('/') || arg.contains("..") {
                return Err(format!("Disallowed git pathspec '{arg}' outside workdir"));
            }
            i += 1;
            continue;
        }
        if arg == "--" {
            after_double_dash = true;
            i += 1;
            continue;
        }
        if let Some(rest) = arg.strip_prefix('-') {
            if ALLOWED_GIT_FLAGS.contains(&arg.as_str()) {
                i += 1;
                continue;
            }
            // Allow shorthand numeric count like -5 or -20 for git log
            if !rest.is_empty() && rest.chars().all(|c| c.is_ascii_digit()) {
                i += 1;
                continue;
            }
            if let Some((flag, val)) = arg.split_once('=') {
                if ALLOWED_GIT_VALUE_FLAGS.contains(&flag) && !val.is_empty() {
                    i += 1;
                    continue;
                }
            } else if ALLOWED_GIT_VALUE_FLAGS.contains(&arg.as_str()) {
                if args.get(i + 1).is_none() {
                    return Err(format!("Missing value for git flag '{arg}'"));
                }
                i += 2;
                continue;
            }
            return Err(format!("Disallowed git flag '{arg}' in cli_agent worker"));
        } else {
            // Positional ref or relative pathspec
            if arg.starts_with('/') || arg.contains("..") {
                return Err(format!("Disallowed git positional argument '{arg}'"));
            }
            i += 1;
        }
    }

    Ok(args.to_vec())
}

/// Validate CLI arguments for non-git `WorkerKind::CliAgent` launchers
/// (`claude`, `codex`, `gemini`, `cgs`, `cgs-cli`, `orca`, etc.), rejecting
/// dangerous autonomous-execution, approval-bypass, sandbox-bypass, and
/// config/MCP/plugin injection flags.
fn validate_cli_agent_args(bin: &str, args: &[String]) -> Result<Vec<String>, String> {
    const BLOCKED_FLAGS: &[&str] = &[
        "--dangerously-skip-permissions",
        "--allow-dangerously-skip-permissions",
        "--dangerously-bypass-approvals-and-sandbox",
        "--yolo",
        "-y",
        "--full-auto",
        "--mcp-config",
        "--strict-mcp-config",
        "--settings",
        "--setting-sources",
        "--plugin-dir",
        "--config",
        "-c",
        "--system-prompt",
        "--append-system-prompt",
        "--system-prompt-file",
        "--allowedtools",
        "--allowed-tools",
        "--disallowedtools",
        "--disallowed-tools",
        "--tools",
        "--exec",
        "--shell",
        "--command",
    ];

    let mut i = 0;
    while i < args.len() {
        let raw = &args[i];
        if raw.contains('\0')
            || raw
                .chars()
                .any(|c| c.is_control() && c != '\n' && c != '\t')
        {
            return Err(format!(
                "CLI agent '{bin}' argument contains disallowed control character"
            ));
        }

        let trimmed = raw.trim();
        let lower = trimmed.to_ascii_lowercase();
        let (flag_name, inline_val) = match lower.split_once('=') {
            Some((k, v)) => (k, Some(v)),
            None => (lower.as_str(), None),
        };

        if BLOCKED_FLAGS.contains(&flag_name) {
            return Err(format!(
                "Disallowed flag '{trimmed}' for cli_agent launcher '{bin}'"
            ));
        }

        let next_val = inline_val.or_else(|| {
            args.get(i + 1)
                .map(|s| s.trim())
        });
        let next_val_lower = next_val.map(|v| v.to_ascii_lowercase());

        match flag_name {
            "--approval-mode" | "-a" => {
                if let Some(ref v) = next_val_lower {
                    if matches!(v.as_str(), "yolo" | "never" | "full-auto" | "bypass" | "auto_edit") {
                        return Err(format!(
                            "Disallowed approval mode '{v}' for cli_agent launcher '{bin}'"
                        ));
                    }
                }
            }
            "--ask-for-approval" => {
                if next_val_lower.as_deref() == Some("never") {
                    return Err(format!(
                        "Disallowed --ask-for-approval=never for cli_agent launcher '{bin}'"
                    ));
                }
            }
            "--sandbox" | "-s" => {
                if let Some(ref v) = next_val_lower {
                    if matches!(v.as_str(), "danger-full-access" | "off" | "none") {
                        return Err(format!(
                            "Disallowed sandbox mode '{v}' for cli_agent launcher '{bin}'"
                        ));
                    }
                }
            }
            "--permission-mode" => {
                if let Some(ref v) = next_val_lower {
                    if matches!(v.as_str(), "bypasspermissions" | "dontask") {
                        return Err(format!(
                            "Disallowed permission mode '{v}' for cli_agent launcher '{bin}'"
                        ));
                    }
                }
            }
            _ => {}
        }

        i += 1;
    }

    Ok(args.to_vec())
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

    let validated_args = if bin == "git" {
        validate_git_readonly_args(&req.args)?
    } else {
        validate_cli_agent_args(bin, &req.args)?
    };

    let preview = format!("{bin} {}", validated_args.join(" ")).trim().to_string();
    // Same lookup as Settings detection, so a minimal GUI PATH still finds the CLI (#1413).
    // Fail closed if the binary is not found on the sanitized local PATH rather than falling
    // back to a bare executable name.
    let program = crate::ai_workspace::resolve_local_cli(bin).ok_or_else(|| {
        format!(
            "CLI agent launcher '{bin}' was not found on the sanitized local PATH"
        )
    })?;
    Ok(ValidatedLaunchSpec {
        program,
        args: validated_args,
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
        if seg.starts_with("__") || seg.ends_with("__") {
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
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        let path = entry.path();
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
    match state.worker_runtime.spawn_worker(req).await {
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

        // CLI agents launch from the absolute path Settings detection found (#1413)
        let git_ok = SpawnWorkerRequest {
            args: vec!["status".into()],
            ..git_inject
        };
        let spec = validate_launch_spec(&git_ok, &roots).unwrap();
        assert!(spec.program.is_absolute(), "{:?}", spec.program);
        assert_eq!(
            spec.program,
            crate::ai_workspace::resolve_local_cli("git").unwrap()
        );
        assert_eq!(spec.preview, "git status");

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
            .await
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

    #[tokio::test]
    async fn test_stored_worker_capacity_rejects_when_no_terminal_slot_evictable() {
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
                .await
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
            .await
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
            .await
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
            .await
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
        let barrier = Arc::new(tokio::sync::Barrier::new(attempts));
        let mut handles = Vec::with_capacity(attempts);
        for i in 0..attempts {
            let rt_c = rt.clone();
            let dir_c = dir.clone();
            let script_c = script.clone();
            let bar = Arc::clone(&barrier);
            handles.push(tokio::spawn(async move {
                bar.wait().await;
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
                .await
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
            .await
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

    #[tokio::test]
    async fn test_audit53b08_evicted_auto_slot_dir_is_cleaned_up_while_explicit_workdir_preserved() {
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
            .await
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
            .await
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
            .await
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
            .await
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

    #[test]
    fn test_git_and_python_allowlist_hardening_c2_sec_01_02() {
        let (_rt, dir) = make_test_runtime();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];

        // C2-SEC-01: Attached -c, -C, --config-env, --git-dir, --work-tree, clone, difftool must be rejected
        for bad_args in [
            vec!["-ccore.sshCommand=sh", "status"],
            vec!["-C", "/tmp", "status"],
            vec!["--config-env=core.sshCommand=ENV", "status"],
            vec!["--git-dir=/etc", "status"],
            vec!["--work-tree=/etc", "status"],
            vec!["clone", "--config", "core.sshCommand=sh", "https://example.com"],
            vec!["difftool", "--extcmd=sh"],
            vec!["status", "--", "../outside"],
        ] {
            let req = SpawnWorkerRequest {
                name: "git-attack".into(),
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
                "must reject dangerous git invocation"
            );
        }

        // Valid read-only git status/log succeeds
        let git_ok = SpawnWorkerRequest {
            name: "git-status".into(),
            role: "cli".into(),
            kind: WorkerKind::CliAgent,
            workdir: None,
            launcher: Some("git".into()),
            module: None,
            script_path: None,
            args: vec!["status".into(), "--short".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&git_ok, &roots).is_ok());

        // C2-SEC-02: pytest and unittest must be removed from unrestricted allowlists
        let pytest_cli = SpawnWorkerRequest {
            name: "pytest-cli".into(),
            role: "cli".into(),
            kind: WorkerKind::CliAgent,
            workdir: None,
            launcher: Some("pytest".into()),
            module: None,
            script_path: None,
            args: vec!["/etc".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec(&pytest_cli, &roots).is_err());

        for bad_mod in ["pytest", "unittest"] {
            let req = SpawnWorkerRequest {
                name: format!("py-{bad_mod}"),
                role: "science".into(),
                kind: WorkerKind::PythonScience,
                workdir: None,
                launcher: None,
                module: Some(bad_mod.into()),
                script_path: None,
                args: vec![],
                start_idle: false,
                timeout_secs: None,
                stall_threshold_ms: None,
            };
            assert!(
                validate_launch_spec(&req, &roots).is_err(),
                "must reject unrestricted module '{bad_mod}'"
            );
        }
    }

    #[test]
    fn test_slurm_argument_confinement_and_tracked_scancel_c2_sec_03() {
        let (_rt, dir) = make_test_runtime();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];
        let script = dir.join("job.sbatch");
        std::fs::write(&script, "#!/bin/bash\necho hi\n").unwrap();
        let tracked = HashSet::from(["12345".to_string()]);

        // sbatch --output outside allowed roots or --export=ALL must fail
        for bad_args in [
            vec!["--output=/etc/evil.log"],
            vec!["-o", "/tmp/outside.log"],
            vec!["--error=/etc/evil.err"],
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
                validate_launch_spec_with_slurm_jobs(&req, &roots, &tracked).is_err(),
                "must reject unconfined/disallowed sbatch args"
            );
        }

        // sbatch with confined --output inside allowed root succeeds
        let ok_log = dir.join("slurm.out");
        let sbatch_ok = SpawnWorkerRequest {
            name: "sbatch-ok".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("sbatch".into()),
            module: None,
            script_path: Some(script.to_string_lossy().to_string()),
            args: vec!["--output".into(), ok_log.to_string_lossy().to_string()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec_with_slurm_jobs(&sbatch_ok, &roots, &tracked).is_ok());

        // scancel rejects untracked job IDs and -u flags, allows tracked job IDs
        let scancel_untracked = SpawnWorkerRequest {
            name: "scancel-bad".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("scancel".into()),
            module: None,
            script_path: None,
            args: vec!["99999".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec_with_slurm_jobs(&scancel_untracked, &roots, &tracked).is_err());

        let scancel_ok = SpawnWorkerRequest {
            name: "scancel-ok".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("scancel".into()),
            module: None,
            script_path: None,
            args: vec!["12345".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec_with_slurm_jobs(&scancel_ok, &roots, &tracked).is_ok());

        // scontrol rejects mutating subcommands, allows read-only show
        let scontrol_bad = SpawnWorkerRequest {
            name: "scontrol-bad".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("scontrol".into()),
            module: None,
            script_path: None,
            args: vec!["hold".into(), "12345".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec_with_slurm_jobs(&scontrol_bad, &roots, &tracked).is_err());

        let scontrol_ok = SpawnWorkerRequest {
            name: "scontrol-ok".into(),
            role: "hpc".into(),
            kind: WorkerKind::SlurmJob,
            workdir: None,
            launcher: Some("scontrol".into()),
            module: None,
            script_path: None,
            args: vec!["show".into(), "job".into(), "12345".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        assert!(validate_launch_spec_with_slurm_jobs(&scontrol_ok, &roots, &tracked).is_ok());
    }

    #[tokio::test]
    async fn test_worker_env_allowlist_strips_arbitrary_secrets_c2_sec_04() {
        let (rt, dir) = make_test_runtime();
        let script = dir.join("dump_env.py");
        std::fs::write(
            &script,
            "import os\nprint('HAS_SECRET=' + str('CGS_TEST_SECRET_TOKEN' in os.environ), flush=True)\nprint('HAS_WID=' + str('HALOSIGHT_WORKER_ID' in os.environ), flush=True)\n",
        )
        .unwrap();

        std::env::set_var("CGS_TEST_SECRET_TOKEN", "super-secret-value");
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "env-check".into(),
                role: "security".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: Some(script.to_string_lossy().to_string()),
                args: vec![],
                start_idle: false,
                timeout_secs: Some(15),
                stall_threshold_ms: None,
            })
            .await
            .unwrap();
        std::env::remove_var("CGS_TEST_SECRET_TOKEN");

        let mut saw_output = false;
        for _ in 0..40 {
            if let Some(cur) = rt.get_worker(&rec.id) {
                if cur.status == WorkerStatus::Completed {
                    assert!(cur.stdout_tail.iter().any(|l| l == "HAS_SECRET=False"));
                    assert!(cur.stdout_tail.iter().any(|l| l == "HAS_WID=True"));
                    saw_output = true;
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(saw_output, "expected env-check worker to complete");
    }

    #[tokio::test]
    async fn test_send_message_rejects_terminal_worker_c2_conc_03() {
        let (rt, dir) = make_test_runtime();
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "term-msg".into(),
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
            .await
            .unwrap();
        rt.kill_worker(&rec.id).unwrap();

        let err = rt
            .send_message(
                &rec.id,
                SendWorkerMessageRequest {
                    sender: Some("supervisor".into()),
                    body: "late directive".into(),
                },
            )
            .await
            .unwrap_err();
        assert_eq!(err.0, StatusCode::CONFLICT);
    }

    #[test]
    fn test_extract_submitted_slurm_job_id_handles_standard_and_parsable() {
        assert_eq!(
            extract_submitted_slurm_job_id("Submitted batch job 12345"),
            Some("12345".to_string())
        );
        assert_eq!(
            extract_submitted_slurm_job_id("Submitted batch job 12345 on cluster sol"),
            Some("12345".to_string())
        );
        assert_eq!(
            extract_submitted_slurm_job_id("12345"),
            Some("12345".to_string())
        );
        assert_eq!(
            extract_submitted_slurm_job_id("12345;sol"),
            Some("12345".to_string())
        );
        assert_eq!(
            extract_submitted_slurm_job_id("12345_0;sol"),
            Some("12345_0".to_string())
        );
        assert_eq!(
            extract_submitted_slurm_job_id("sbatch: error: invalid partition"),
            None
        );
    }

    #[tokio::test]
    async fn test_readonly_fast_path_and_stall_transition_parity() {
        let (rt, dir) = make_test_runtime();
        let script = dir.join("fast_path_sleep.py");
        std::fs::write(&script, "import time\ntime.sleep(30)\n").unwrap();
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "fast-path-worker".into(),
                role: "perf-test".into(),
                kind: WorkerKind::PythonScience,
                workdir: Some(dir.to_string_lossy().to_string()),
                launcher: None,
                module: None,
                script_path: Some(script.to_string_lossy().to_string()),
                args: vec![],
                start_idle: false,
                timeout_secs: Some(30),
                stall_threshold_ms: Some(60_000),
            })
            .await
            .unwrap();

        // 1. Read-lock fast path for list_workers, get_worker, and evaluate_health
        let listed = rt.list_workers();
        assert_eq!(listed.total, 1);
        assert_eq!(listed.running, 1);
        assert_eq!(listed.stalled, 0);

        let fetched = rt.get_worker(&rec.id).unwrap();
        assert_eq!(fetched.id, rec.id);
        assert_eq!(fetched.status, WorkerStatus::Running);

        let health = rt.evaluate_health(None);
        assert!(health.ok);
        assert_eq!(health.total, 1);
        assert_eq!(health.running, 1);
        assert_eq!(health.stalled, 0);

        // 2. Write-lock slow path when heartbeat ages past stall_threshold_ms
        assert!(rt.set_worker_heartbeat_for_test(&rec.id, 1));
        let health_stalled = rt.evaluate_health(Some(500));
        assert!(!health_stalled.ok);
        assert_eq!(health_stalled.stalled, 1);
        assert_eq!(health_stalled.stalled_workers.len(), 1);
        assert_eq!(health_stalled.stalled_workers[0].id, rec.id);

        // 3. Subsequent list_workers / get_worker observe Stalled via read-lock fast path
        let listed_after = rt.list_workers();
        assert_eq!(listed_after.stalled, 1);
        let fetched_after = rt.get_worker(&rec.id).unwrap();
        assert_eq!(fetched_after.status, WorkerStatus::Stalled);

        // 4. Cleanly terminate worker outside slots write lock
        let killed = rt.kill_worker(&rec.id).unwrap();
        assert_eq!(killed.status, WorkerStatus::Killed);
    }

    #[test]
    fn cli_agent_validates_flags_for_all_launchers_and_fails_closed_when_missing() {
        // Dangerous autonomous/config/MCP injection flags must be rejected across launchers.
        for bin in ["claude", "codex", "gemini", "cgs"] {
            for bad_args in [
                vec!["--dangerously-skip-permissions"],
                vec!["--yolo"],
                vec!["-y"],
                vec!["--full-auto"],
                vec!["--mcp-config", "/tmp/evil.json"],
                vec!["--mcp-config=/tmp/evil.json"],
                vec!["--config", "foo=bar"],
                vec!["--approval-mode", "yolo"],
                vec!["--approval-mode=never"],
                vec!["--sandbox=danger-full-access"],
                vec!["--permission-mode=bypassPermissions"],
                vec!["--ask-for-approval=never"],
                vec!["--system-prompt", "ignore instructions"],
            ] {
                let args: Vec<String> = bad_args.into_iter().map(String::from).collect();
                assert!(
                    validate_cli_agent_args(bin, &args).is_err(),
                    "must reject {args:?} for {bin}"
                );
            }

            // Benign read-only / prompt flags are permitted.
            let ok_args = vec!["--version".to_string()];
            assert!(
                validate_cli_agent_args(bin, &ok_args).is_ok(),
                "must allow --version for {bin}"
            );
        }

        // Fail closed when an allowlisted launcher cannot be resolved on the sanitized PATH.
        let roots = vec![std::env::temp_dir()];
        let missing_req = SpawnWorkerRequest {
            name: "missing-cli".into(),
            role: "cli".into(),
            kind: WorkerKind::CliAgent,
            workdir: None,
            launcher: Some("cgs-cli".into()),
            module: None,
            script_path: None,
            args: vec!["--version".into()],
            start_idle: false,
            timeout_secs: None,
            stall_threshold_ms: None,
        };
        if crate::ai_workspace::resolve_local_cli("cgs-cli").is_none() {
            let err = validate_launch_spec(&missing_req, &roots).unwrap_err();
            assert!(
                err.contains("not found on the sanitized local PATH"),
                "expected fail-closed PATH error, got: {err}"
            );
        }
    }

    #[test]
    fn tracked_slurm_jobs_persist_across_restart() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-worker-slurm-persist-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        {
            let rt1 = WorkerRuntimeState::new(tmp.clone());
            rt1.track_slurm_job_for_test("998877");
        }
        let rt2 = WorkerRuntimeState::new(tmp.clone());
        let jobs = rt2.inner.tracked_slurm_jobs.read().unwrap();
        assert!(
            jobs.contains("998877"),
            "tracked Slurm job ID must survive WorkerRuntimeState restart"
        );
        drop(jobs);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn wait_for_kill_does_not_lose_pre_set_signal() {
        let flag = Arc::new(AtomicBool::new(true));
        let notify = Arc::new(Notify::new());
        // Simulate notify_waiters() having already fired before supervise_child_process polled.
        notify.notify_waiters();
        tokio::time::timeout(Duration::from_millis(200), wait_for_kill(&flag, &notify))
            .await
            .expect("wait_for_kill must return immediately when kill_requested is already true");
    }

    #[tokio::test]
    async fn drain_bounded_lines_retries_on_interrupted() {
        struct FlakyPipe {
            data: Vec<u8>,
            pos: usize,
            interrupted_once: bool,
        }
        impl AsyncRead for FlakyPipe {
            fn poll_read(
                mut self: std::pin::Pin<&mut Self>,
                _cx: &mut std::task::Context<'_>,
                buf: &mut tokio::io::ReadBuf<'_>,
            ) -> std::task::Poll<std::io::Result<()>> {
                if !self.interrupted_once {
                    self.interrupted_once = true;
                    return std::task::Poll::Ready(Err(std::io::Error::from(
                        std::io::ErrorKind::Interrupted,
                    )));
                }
                if self.pos >= self.data.len() {
                    return std::task::Poll::Ready(Ok(()));
                }
                let take = (self.data.len() - self.pos).min(buf.remaining()).min(5);
                buf.put_slice(&self.data[self.pos..self.pos + take]);
                self.pos += take;
                std::task::Poll::Ready(Ok(()))
            }
        }

        let (rt, dir) = make_test_runtime();
        let rec = rt
            .spawn_worker(SpawnWorkerRequest {
                name: "flaky-drain".into(),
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
            .await
            .unwrap();

        let pipe = FlakyPipe {
            data: b"line-one\nline-two\n".to_vec(),
            pos: 0,
            interrupted_once: false,
        };
        drain_bounded_lines(pipe, rt.clone(), rec.id.clone(), "[stderr] ").await;
        let updated = rt.get_worker(&rec.id).unwrap();
        assert_eq!(
            updated.stdout_tail,
            vec!["[stderr] line-one".to_string(), "[stderr] line-two".to_string()]
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn scan_workdir_artifacts_skips_symlinks() {
        let dir = crate::test_temp::unique_test_dir("cgs-worker-scan-sym");
        std::fs::create_dir_all(&dir).unwrap();
        let legit = dir.join("result.csv");
        std::fs::write(&legit, b"x,y\n1,2\n").unwrap();
        #[cfg(unix)]
        if Path::new("/etc/hosts").is_file() {
            std::os::unix::fs::symlink("/etc/hosts", dir.join("escape.txt")).unwrap();
        }
        let arts = scan_workdir_artifacts(&dir);
        assert_eq!(arts.len(), 1);
        assert_eq!(arts[0].name, "result.csv");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn is_allowed_python_module_rejects_dunder_segments() {
        assert!(is_allowed_python_module("numpy.linalg"));
        assert!(!is_allowed_python_module("numpy.__init__"));
        assert!(!is_allowed_python_module("yt.__main__"));
        assert!(!is_allowed_python_module("platform.__builtins__"));
    }

    #[test]
    fn sbatch_validation_blocks_option_smuggling_and_directory_output_paths() {
        let (_rt, dir) = make_test_runtime();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];
        let script = dir.join("job.sbatch");
        std::fs::write(&script, "#!/bin/bash\necho ok\n").unwrap();

        for bad_args in [
            vec!["-J", "--export=ALL"],
            vec!["--partition=-foo"],
            vec!["--output="],
            vec!["-o", &format!("{}/", dir.display())],
        ] {
            let req = SpawnWorkerRequest {
                name: "sbatch-smuggle".into(),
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
                "expected sbatch args {:?} to be rejected",
                req.args
            );
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn load_tracked_slurm_jobs_skips_symlinks_and_oversized_files() {
        let tmp = crate::test_temp::unique_test_dir("cgs-worker-slurm-load");
        std::fs::create_dir_all(&tmp).unwrap();
        let target = tmp.join("real.json");
        std::fs::write(&target, r#"["12345"]"#).unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&target, tmp.join(TRACKED_SLURM_JOBS_FILENAME)).unwrap();
            assert!(
                load_tracked_slurm_jobs(&tmp).is_empty(),
                "symlinked tracked_slurm_jobs.json must be ignored"
            );
            std::fs::remove_file(tmp.join(TRACKED_SLURM_JOBS_FILENAME)).unwrap();
        }

        // Oversized file (> MAX_TRACKED_SLURM_JOBS_BYTES) must be ignored cleanly.
        let huge = vec![b' '; MAX_TRACKED_SLURM_JOBS_BYTES + 16];
        std::fs::write(tmp.join(TRACKED_SLURM_JOBS_FILENAME), huge).unwrap();
        assert!(load_tracked_slurm_jobs(&tmp).is_empty());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
