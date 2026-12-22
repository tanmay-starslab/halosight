//! Phase A2: Universal Async Upstream Job Runner, Safe Local Data Browser &
//! Live Python Method Introspector.
//!
//! Routes wired in `crates/cgs-server/src/lib.rs`:
//! - `POST /api/upstream/run` — start an async, bounded, cancellation-safe job
//! - `GET  /api/upstream/jobs` — list recent/active jobs
//! - `GET  /api/upstream/jobs/{id}` — inspect job status, progress, log tails, artifacts
//! - `POST /api/upstream/jobs/{id}/cancel` — cleanly terminate a queued/running job
//! - `GET  /api/upstream/inspect?module=<pkg>&symbol=<optional>` — live Python introspection
//! - `GET  /api/upstream/browse?dir=<optional>` — confined local dataset browser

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
    Arc, Mutex, RwLock,
};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
use tokio::io::{AsyncRead, AsyncReadExt};
use tokio::process::Command;
use tokio::sync::{Notify, Semaphore};

use crate::{resolve_python_executable, security, AppState};

/// Maximum concurrently executing upstream Python jobs.
pub const MAX_CONCURRENT_UPSTREAM_JOBS: usize = 4;
/// Maximum active (queued + running) upstream jobs allowed before rejecting with 429.
pub const MAX_QUEUED_UPSTREAM_JOBS: usize = 32;
/// Maximum concurrently executing `GET /api/upstream/inspect` introspections.
pub const MAX_CONCURRENT_UPSTREAM_INSPECTS: usize = 4;
/// Maximum wait seconds to acquire an inspect semaphore permit before returning 429.
const INSPECT_SEM_WAIT_SECS: u64 = 2;
/// Maximum stored job records in memory (oldest terminal jobs evicted first).
pub const MAX_STORED_UPSTREAM_JOBS: usize = 128;
/// Maximum retained tail bytes per stream (stdout / stderr) per job.
pub const MAX_JOB_LOG_BYTES: usize = 64 * 1024;
/// Maximum serialized kwargs JSON size accepted by `POST /api/upstream/run`.
pub const MAX_KWARGS_JSON_BYTES: usize = 64 * 1024;
/// Default job wall-clock timeout in seconds.
pub const DEFAULT_JOB_TIMEOUT_SECS: u64 = 300;
/// Maximum allowed job wall-clock timeout in seconds.
pub const MAX_JOB_TIMEOUT_SECS: u64 = 3600;
/// Maximum wall-clock timeout for `GET /api/upstream/inspect`.
pub const INSPECT_TIMEOUT_SECS: u64 = 15;
/// Maximum stdout bytes read from `scripts/cgs_upstream_inspect.py` during inspect.
pub const MAX_INSPECT_OUTPUT_BYTES: usize = 2 * 1024 * 1024;
/// Maximum directory entries returned by `GET /api/upstream/browse`.
pub const MAX_BROWSE_ENTRIES: usize = 500;
/// Maximum artifact file paths collected per job output directory.
pub const MAX_JOB_ARTIFACTS: usize = 64;
/// Maximum length for module or symbol identifier strings.
const MAX_IDENTIFIER_LEN: usize = 128;

/// Strict top-level Python module allowlist matching HaloSight's 46 upstream toolkits.
/// Kept in exact parity with `scripts/cgs_upstream_inspect.py`.
pub const ALLOWED_UPSTREAM_MODULES: &[&str] = &[
    "VoigtFit",
    "agama",
    "astrocook",
    "athena_read",
    "bagpipes",
    "camb",
    "classy",
    "colossus",
    "colt",
    "despotic",
    "diffstar",
    "dsps",
    "dynesty",
    "eazy",
    "emcee",
    "fire_studio",
    "firefly",
    "firestudio",
    "fsps",
    "gala",
    "galapy",
    "galax",
    "galfit",
    "galpy",
    "gizmo_analysis",
    "gracklepy",
    "grizli",
    "halo_analysis",
    "halomod",
    "halotools",
    "halox",
    "hmf",
    "illustris_python",
    "lenstronomy",
    "linetools",
    "mesa_reader",
    "msaexp",
    "osyris",
    "pcigale",
    "phoebe",
    "photutils",
    "pianistpy",
    "powderday",
    "ppxf",
    "prospect",
    "prospector",
    "pts",
    "pyCloudy",
    "pyPLUTO",
    "py_mesa_reader",
    "pycloudy",
    "pygrackle",
    "pyigm",
    "pymses",
    "pynbody",
    "pyneb",
    "pyradex",
    "pythonradex",
    "radmc3dPy",
    "rascas",
    "rbcodes",
    "rebound",
    "salsa",
    "sedpy",
    "sep",
    "sherpa",
    "smart",
    "spectralradex",
    "statmorph",
    "swiftsimio",
    "tangos",
    "temet",
    "thor",
    "trident",
    "unxt",
    "velociraptor",
    "voigtfit",
    "vpfit",
    "xspec",
    "yt",
    "ytree",
];

/// Supported observational & simulation file extensions for `/api/upstream/browse`.
pub const BROWSE_FILE_EXTENSIONS: &[&str] = &[
    "h5", "hdf5", "athdf", "fits", "fit", "fts", "csv", "tsv", "dat", "data", "txt",
];

/// Supported local scientific dataset & parameter file extensions for `POST /api/upstream/run`
/// `dataset_path` when pointing to a regular file (directories such as Enzo/RAMSES/Gadget
/// snapshots are always permitted once root-confined).
pub const SUPPORTED_UPSTREAM_FILE_EXTENSIONS: &[&str] = &[
    "h5", "hdf5", "athdf", "fits", "fit", "fts", "csv", "tsv", "dat", "data", "txt", "asc", "ascii", "in",
    "cfg", "toml", "yaml", "yml", "ini", "param", "feedme", "json", "npz", "npy", "std", "tipsy",
];

/// Recognizes extensionless Enzo parameter entrypoints (`DDxxxx` / `RDxxxx`).
fn is_enzo_entrypoint_name(name: &str) -> bool {
    name.len() >= 4
        && (name.starts_with("DD") || name.starts_with("RD"))
        && name[2..].chars().all(|c| c.is_ascii_digit())
}

/// Recognizes FLASH HDF5 plot/checkpoint filenames (`*_hdf5_plt_cnt_*` / `*_hdf5_chk_*`).
fn is_flash_dataset_name(lower_name: &str) -> bool {
    lower_name.contains("_hdf5_plt_cnt_") || lower_name.contains("_hdf5_chk_")
}

/// Returns `true` if `path` is either a directory (e.g. Enzo/RAMSES/Gadget snapshot folder)
/// or a regular file with a supported scientific dataset/parameter extension or yt simulation
/// naming pattern (`.fits.gz`, `.athdf`, FLASH `_hdf5_plt_cnt_*`/`_hdf5_chk_*`, or Enzo
/// `DDxxxx`/`RDxxxx` entrypoints).
pub fn is_supported_upstream_dataset_file(path: &Path) -> bool {
    if path.is_dir() {
        return true;
    }
    let raw_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or_default();
    let lower_name = raw_name.to_ascii_lowercase();
    if lower_name.ends_with(".fits.gz")
        || lower_name.ends_with(".fit.gz")
        || is_flash_dataset_name(&lower_name)
        || is_enzo_entrypoint_name(raw_name)
    {
        return true;
    }
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| SUPPORTED_UPSTREAM_FILE_EXTENSIONS.contains(&ext.as_str()))
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UpstreamJobStatus {
    Queued,
    Running,
    Succeeded,
    Failed,
    Cancelled,
}

impl UpstreamJobStatus {
    pub fn is_terminal(self) -> bool {
        matches!(self, Self::Succeeded | Self::Failed | Self::Cancelled)
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamJobSnapshot {
    pub job_id: String,
    pub module: String,
    pub method: String,
    pub status: UpstreamJobStatus,
    pub progress: f32,
    pub stdout_tail: String,
    pub stderr_tail: String,
    pub elapsed_ms: u64,
    pub exit_code: Option<i32>,
    pub error: Option<String>,
    pub dataset_path: Option<String>,
    pub artifacts: Vec<String>,
    pub created_at_ms: u64,
    pub finished_at_ms: Option<u64>,
    /// Managed env group the job ran in (`envs`); `None` means the default interpreter.
    #[serde(default)]
    pub env_group: Option<String>,
    /// Full structured JSON result read from `result.json` (up to 1 MiB) so large outputs
    /// are never truncated by the 64 KiB `stdout_tail` ring buffer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub result: Option<serde_json::Value>,
}

struct UpstreamJobRecord {
    job_id: String,
    module: String,
    method: String,
    status: UpstreamJobStatus,
    progress: f32,
    stdout_tail: String,
    stderr_tail: String,
    started_instant: Instant,
    final_elapsed_ms: Option<u64>,
    exit_code: Option<i32>,
    error: Option<String>,
    dataset_path: Option<String>,
    artifacts: Vec<String>,
    created_at_ms: u64,
    finished_at_ms: Option<u64>,
    env_group: Option<String>,
    result: Option<serde_json::Value>,
    cancel_requested: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
}

impl UpstreamJobRecord {
    fn snapshot(&self) -> UpstreamJobSnapshot {
        let elapsed_ms = self
            .final_elapsed_ms
            .unwrap_or_else(|| self.started_instant.elapsed().as_millis() as u64);
        UpstreamJobSnapshot {
            job_id: self.job_id.clone(),
            module: self.module.clone(),
            method: self.method.clone(),
            status: self.status,
            progress: self.progress,
            stdout_tail: self.stdout_tail.clone(),
            stderr_tail: self.stderr_tail.clone(),
            elapsed_ms,
            exit_code: self.exit_code,
            error: self.error.clone(),
            dataset_path: self.dataset_path.clone(),
            artifacts: self.artifacts.clone(),
            created_at_ms: self.created_at_ms,
            finished_at_ms: self.finished_at_ms,
            env_group: self.env_group.clone(),
            result: self.result.clone(),
        }
    }
}

#[derive(Clone)]
pub struct UpstreamRunnerState {
    jobs: Arc<RwLock<HashMap<String, UpstreamJobRecord>>>,
    job_order: Arc<Mutex<VecDeque<String>>>,
    pub(crate) concurrency_sem: Arc<Semaphore>,
    inspect_sem: Arc<Semaphore>,
    next_job_seq: Arc<AtomicU64>,
    artifacts_root: PathBuf,
    /// Optional script override (used by unit tests for deterministic execution/cancellation).
    script_override: Arc<RwLock<Option<PathBuf>>>,
}

impl UpstreamRunnerState {
    pub fn new(cache_dir: PathBuf) -> Self {
        Self {
            jobs: Arc::new(RwLock::new(HashMap::new())),
            job_order: Arc::new(Mutex::new(VecDeque::new())),
            concurrency_sem: Arc::new(Semaphore::new(MAX_CONCURRENT_UPSTREAM_JOBS)),
            inspect_sem: Arc::new(Semaphore::new(MAX_CONCURRENT_UPSTREAM_INSPECTS)),
            next_job_seq: Arc::new(AtomicU64::new(1)),
            artifacts_root: cache_dir.join("upstream_jobs"),
            script_override: Arc::new(RwLock::new(None)),
        }
    }

    #[cfg(test)]
    pub fn set_script_override(&self, path: Option<PathBuf>) {
        if let Ok(mut guard) = self.script_override.write() {
            *guard = path;
        }
    }

    fn next_job_id(&self) -> String {
        let seq = self.next_job_seq.fetch_add(1, Ordering::Relaxed);
        let ts = now_epoch_ms();
        format!("upjob-{ts}-{seq}")
    }

    fn try_insert_job(&self, record: UpstreamJobRecord) -> Result<(), (StatusCode, String)> {
        let job_id = record.job_id.clone();
        let mut jobs = self.jobs.write().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Upstream job store lock poisoned".to_string(),
            )
        })?;
        let active_count = jobs.values().filter(|r| !r.status.is_terminal()).count();
        if active_count >= MAX_QUEUED_UPSTREAM_JOBS {
            return Err((
                StatusCode::TOO_MANY_REQUESTS,
                format!(
                    "Upstream job queue is full ({active_count}/{MAX_QUEUED_UPSTREAM_JOBS} active jobs); wait for running jobs to finish or cancel queued jobs"
                ),
            ));
        }
        let mut order = self.job_order.lock().map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Upstream job order lock poisoned".to_string(),
            )
        })?;
        jobs.insert(job_id.clone(), record);
        order.push_back(job_id);
        let mut evicted_ids: Vec<String> = Vec::new();
        while order.len() > MAX_STORED_UPSTREAM_JOBS {
            // Evict the oldest terminal job if available; otherwise leave active jobs intact.
            let evict_idx = order
                .iter()
                .position(|id| jobs.get(id).is_none_or(|r| r.status.is_terminal()));
            if let Some(idx) = evict_idx {
                if let Some(evicted_id) = order.remove(idx) {
                    jobs.remove(&evicted_id);
                    evicted_ids.push(evicted_id);
                }
            } else {
                break;
            }
        }
        drop(order);
        drop(jobs);
        // Best-effort disk cleanup for auto-created artifact directories of evicted terminal jobs.
        if !evicted_ids.is_empty() {
            if let Ok(root_canon) = std::fs::canonicalize(&self.artifacts_root) {
                for evicted_id in evicted_ids {
                    if !is_safe_job_id_component(&evicted_id) {
                        continue;
                    }
                    let candidate = self.artifacts_root.join(&evicted_id);
                    let Ok(sym_meta) = std::fs::symlink_metadata(&candidate) else {
                        continue;
                    };
                    if sym_meta.file_type().is_symlink() || !sym_meta.is_dir() {
                        continue;
                    }
                    if let Ok(cand_canon) = std::fs::canonicalize(&candidate) {
                        if cand_canon != root_canon && cand_canon.starts_with(&root_canon) {
                            let _ = std::fs::remove_dir_all(&cand_canon);
                        }
                    }
                }
            }
        }
        Ok(())
    }

    pub fn list_jobs(&self) -> Vec<UpstreamJobSnapshot> {
        let order_ids: Vec<String> = self
            .job_order
            .lock()
            .map(|o| o.iter().rev().cloned().collect())
            .unwrap_or_default();
        let Ok(jobs) = self.jobs.read() else {
            return Vec::new();
        };
        let mut out = Vec::with_capacity(order_ids.len());
        for id in &order_ids {
            if let Some(rec) = jobs.get(id) {
                out.push(rec.snapshot());
            }
        }
        out
    }

    pub fn get_job(&self, job_id: &str) -> Option<UpstreamJobSnapshot> {
        let jobs = self.jobs.read().ok()?;
        jobs.get(job_id).map(UpstreamJobRecord::snapshot)
    }

    pub fn cancel_job(&self, job_id: &str) -> Option<(UpstreamJobStatus, bool)> {
        let mut jobs = self.jobs.write().ok()?;
        let rec = jobs.get_mut(job_id)?;
        if rec.status.is_terminal() {
            return Some((rec.status, false));
        }
        rec.cancel_requested.store(true, Ordering::SeqCst);
        rec.cancel_notify.notify_waiters();
        rec.status = UpstreamJobStatus::Cancelled;
        rec.final_elapsed_ms = Some(rec.started_instant.elapsed().as_millis() as u64);
        rec.finished_at_ms = Some(now_epoch_ms());
        rec.error = Some("Job cancelled by user".to_string());
        Some((UpstreamJobStatus::Cancelled, true))
    }

    fn append_log(&self, job_id: &str, is_stderr: bool, chunk: &str) {
        if chunk.is_empty() {
            return;
        }
        if let Ok(mut jobs) = self.jobs.write() {
            if let Some(rec) = jobs.get_mut(job_id) {
                let target = if is_stderr {
                    &mut rec.stderr_tail
                } else {
                    &mut rec.stdout_tail
                };
                append_bounded_tail(target, chunk, MAX_JOB_LOG_BYTES);
            }
        }
    }

    fn mark_running(&self, job_id: &str) {
        if let Ok(mut jobs) = self.jobs.write() {
            if let Some(rec) = jobs.get_mut(job_id) {
                if !rec.status.is_terminal() {
                    rec.status = UpstreamJobStatus::Running;
                    rec.progress = 0.1;
                }
            }
        }
    }

    fn mark_finished(
        &self,
        job_id: &str,
        status: UpstreamJobStatus,
        exit_code: Option<i32>,
        error: Option<String>,
        artifacts: Vec<String>,
        result: Option<serde_json::Value>,
    ) {
        if let Ok(mut jobs) = self.jobs.write() {
            if let Some(rec) = jobs.get_mut(job_id) {
                // Do not overwrite an explicit Cancelled state with Failed after kill().
                if rec.status == UpstreamJobStatus::Cancelled
                    || rec.cancel_requested.load(Ordering::SeqCst)
                {
                    rec.status = UpstreamJobStatus::Cancelled;
                    if rec.error.is_none() {
                        rec.error = Some("Job cancelled by user".to_string());
                    }
                } else {
                    rec.status = status;
                    rec.error = error;
                }
                rec.exit_code = exit_code;
                rec.progress = if rec.status == UpstreamJobStatus::Succeeded {
                    1.0
                } else {
                    rec.progress
                };
                rec.artifacts = artifacts;
                rec.result = result;
                rec.final_elapsed_ms = Some(rec.started_instant.elapsed().as_millis() as u64);
                rec.finished_at_ms = Some(now_epoch_ms());
            }
        }
    }
}

fn now_epoch_ms() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map_or(0, |d| d.as_millis() as u64)
}

fn append_bounded_tail(buf: &mut String, chunk: &str, max_bytes: usize) {
    if max_bytes == 0 {
        buf.clear();
        return;
    }
    if chunk.len() >= max_bytes {
        let mut cut = chunk.len() - max_bytes;
        while cut < chunk.len() && !chunk.is_char_boundary(cut) {
            cut += 1;
        }
        buf.clear();
        buf.push_str(&chunk[cut..]);
        return;
    }
    let projected = buf.len().saturating_add(chunk.len());
    if projected > max_bytes {
        let excess = projected - max_bytes;
        if excess >= buf.len() {
            buf.clear();
        } else {
            let mut cut = excess;
            while cut < buf.len() && !buf.is_char_boundary(cut) {
                cut += 1;
            }
            buf.drain(..cut);
        }
    }
    buf.push_str(chunk);
}

fn is_valid_ident_segment(seg: &str) -> bool {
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
    true
}

fn validate_dotted_ident(raw: &str, label: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_IDENTIFIER_LEN {
        return Err(format!(
            "{label} must be between 1 and {MAX_IDENTIFIER_LEN} characters"
        ));
    }
    if trimmed.contains('\0') {
        return Err(format!("Invalid {label}: contains NUL byte"));
    }
    for seg in trimmed.split('.') {
        if !is_valid_ident_segment(seg) {
            return Err(format!(
                "Invalid {label} segment '{seg}': must be a non-dunder Python identifier"
            ));
        }
    }
    Ok(trimmed.to_string())
}

/// Validate a module path against Python identifier rules and the strict 46-toolkit allowlist.
pub fn validate_upstream_module(raw: &str) -> Result<String, String> {
    let norm = validate_dotted_ident(raw, "module")?;
    let root = norm.split('.').next().unwrap_or("");
    if !ALLOWED_UPSTREAM_MODULES.contains(&root) {
        return Err(format!(
            "Module '{root}' is not in the HaloSight upstream package allowlist"
        ));
    }
    Ok(norm)
}

/// Validate a dotted Python symbol/method path (rejecting dunder traversal and metacharacters).
pub fn validate_upstream_symbol(raw: &str) -> Result<String, String> {
    validate_dotted_ident(raw, "symbol")
}

/// Locate `scripts/cgs_upstream_inspect.py` (or a configured test override).
pub fn locate_inspect_script(override_path: Option<&Path>) -> Result<PathBuf, String> {
    if let Some(p) = override_path {
        if p.is_file() {
            return Ok(std::fs::canonicalize(p).unwrap_or_else(|_| p.to_path_buf()));
        }
    }
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_INSPECT_SCRIPT") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    let candidates = crate::api_helpers::script_candidates("cgs_upstream_inspect.py");
    for c in candidates {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/cgs_upstream_inspect.py; set CGS_UPSTREAM_INSPECT_SCRIPT"
            .to_string(),
    )
}

fn push_canon_dir(out: &mut Vec<PathBuf>, seen: &mut HashSet<PathBuf>, candidate: PathBuf) {
    if let Ok(canon) = std::fs::canonicalize(&candidate) {
        if canon.is_dir() && seen.insert(canon.clone()) {
            out.push(canon);
        }
    }
}

/// Build the canonicalized allowed user data roots for `/api/upstream/browse` and
/// `/api/upstream/run` `dataset_path` validation.
///
/// Honors `CGS_DATA_ROOTS` when configured; otherwise permits `CGS_DATA_DIR`,
/// `HALOSIGHT_DATA_DIR`, `SCRATCH` (and `/scratch/$USER`), `HOME`, `/tmp`
/// (`std::env::temp_dir()`), and `cache_root`.
pub fn allowed_upstream_data_roots(cache_root: Option<&Path>) -> Vec<PathBuf> {
    if let Some(raw_roots) = std::env::var_os("CGS_DATA_ROOTS") {
        let has_non_empty = std::env::split_paths(&raw_roots).any(|p| !p.as_os_str().is_empty());
        if has_non_empty {
            return security::allowed_data_roots(cache_root, false);
        }
    }

    let mut roots = Vec::new();
    let mut seen = HashSet::new();

    for var in ["CGS_DATA_DIR", "HALOSIGHT_DATA_DIR", "SCRATCH"] {
        if let Some(val) = std::env::var_os(var) {
            for p in std::env::split_paths(&val) {
                if !p.as_os_str().is_empty() {
                    push_canon_dir(&mut roots, &mut seen, p);
                }
            }
        }
    }

    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            push_canon_dir(&mut roots, &mut seen, PathBuf::from(trimmed));
        }
    }

    let scratch_base = Path::new("/scratch");
    if scratch_base.is_dir() {
        if let Ok(user) = std::env::var("USER") {
            let u = user.trim();
            if !u.is_empty() {
                push_canon_dir(&mut roots, &mut seen, scratch_base.join(u));
            }
        }
    }

    push_canon_dir(&mut roots, &mut seen, PathBuf::from("/tmp"));
    push_canon_dir(&mut roots, &mut seen, std::env::temp_dir());
    if let Some(cr) = cache_root {
        push_canon_dir(&mut roots, &mut seen, cr.to_path_buf());
    }

    roots
}

/// Returns `true` if `canon` points into a sensitive hidden directory or credential file
/// under `$HOME` (e.g. `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.kube`, `~/.netrc`, `~/.config/gcloud`).
fn is_sensitive_home_path(canon: &Path) -> bool {
    security::is_sensitive_home_path(canon)
}

/// Validate and confine a user-supplied local path to `allowed_roots`.
pub fn validate_upstream_local_path(
    raw: &str,
    allowed_roots: &[PathBuf],
    must_be_dir: bool,
) -> Result<PathBuf, (StatusCode, String)> {
    let trimmed = raw.trim();
    if trimmed.starts_with('~') && trimmed != "~" && !trimmed.starts_with("~/") {
        return Err((
            StatusCode::FORBIDDEN,
            "Access denied: tilde paths for other users are not permitted".to_string(),
        ));
    }
    let expanded = security::sanitize_and_expand_local_path(trimmed, true)
        .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
    let label = security::sanitized_path_label(&expanded);
    let canon = std::fs::canonicalize(&expanded)
        .map_err(|_| (StatusCode::BAD_REQUEST, format!("Path '{label}' does not exist")))?;
    if !security::is_within_allowed_roots(&canon, allowed_roots) {
        return Err((
            StatusCode::FORBIDDEN,
            format!("Access denied: '{label}' is outside allowed user data roots"),
        ));
    }
    if is_sensitive_home_path(&canon) {
        return Err((
            StatusCode::FORBIDDEN,
            format!("Access denied: '{label}' is in a restricted sensitive location"),
        ));
    }
    if must_be_dir && !canon.is_dir() {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Path '{label}' is not a directory"),
        ));
    }
    Ok(canon)
}

fn is_output_path_kwarg_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "output"
            | "output_path"
            | "output_file"
            | "output_dir"
            | "output_filename"
            | "output_prefix"
            | "out_path"
            | "out_file"
            | "out_dir"
            | "outfile"
            | "outdir"
            | "save_path"
            | "save_file"
            | "save_to"
            | "savefile"
            | "dest"
            | "destination"
            | "dest_path"
            | "export_path"
            | "write_path"
            | "target_path"
            | "log_file"
            | "logfile"
            | "archive_file"
            | "cache_dir"
            | "working_dir"
            | "workdir"
            | "cwd"
            | "prefix"
    ) || lower.ends_with("_out")
        || lower.ends_with("_outfile")
        || lower.ends_with("_outdir")
        || lower.ends_with("_output")
        || lower.ends_with("_output_path")
        || lower.ends_with("_output_dir")
        || lower.ends_with("_output_file")
        || lower.ends_with("_save_path")
        || lower.ends_with("_dest")
        || lower.ends_with("_destination")
}

fn is_input_path_kwarg_key(key: &str) -> bool {
    let lower = key.to_ascii_lowercase();
    matches!(
        lower.as_str(),
        "path"
            | "file"
            | "filename"
            | "filepath"
            | "file_path"
            | "fn"
            | "fname"
            | "input"
            | "input_path"
            | "input_file"
            | "input_dir"
            | "infile"
            | "indir"
            | "dataset"
            | "dataset_path"
            | "data_path"
            | "data_dir"
            | "data_file"
            | "dir"
            | "directory"
            | "folder"
            | "snapshot"
            | "snapshot_path"
            | "snap"
            | "catalog"
            | "catalog_path"
            | "table"
            | "table_path"
            | "spectrum"
            | "spectrum_path"
            | "model_path"
            | "config"
            | "config_path"
            | "param_file"
            | "parameter_file"
            | "hdf5"
            | "fits"
            | "fits_file"
            | "h5_file"
            | "ray_file"
            | "lightray_file"
            | "cube_path"
            | "map_path"
            | "mask_path"
            | "weights_path"
            | "src"
            | "source_path"
    ) || lower.ends_with("_path")
        || lower.ends_with("_file")
        || lower.ends_with("_filename")
        || lower.ends_with("_filepath")
        || lower.ends_with("_dir")
        || lower.ends_with("_directory")
        || lower.ends_with("_folder")
        || lower.ends_with("_hdf5")
        || lower.ends_with("_fits")
        || lower.ends_with("_h5")
        || lower.ends_with("_csv")
        || lower.ends_with("_txt")
        || lower.ends_with("_dat")
}

fn validate_confined_output_kwarg(key: &str, raw: &str) -> Result<String, (StatusCode, String)> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Output path kwarg '{key}' cannot be empty"),
        ));
    }
    if trimmed.contains('\0') || trimmed.contains('\n') || trimmed.contains('\r') {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Output path kwarg '{key}' contains disallowed control character"),
        ));
    }
    if trimmed.starts_with('/')
        || trimmed.starts_with('\\')
        || trimmed.starts_with('~')
        || (trimmed.len() >= 2 && trimmed.as_bytes()[1] == b':')
    {
        return Err((
            StatusCode::FORBIDDEN,
            format!(
                "Output path kwarg '{key}' must be a relative path confined to the job artifact directory"
            ),
        ));
    }
    let path = Path::new(trimmed);
    for comp in path.components() {
        if matches!(
            comp,
            std::path::Component::ParentDir
                | std::path::Component::RootDir
                | std::path::Component::Prefix(_)
        ) {
            return Err((
                StatusCode::BAD_REQUEST,
                format!("Output path kwarg '{key}' cannot traverse outside the job artifact directory"),
            ));
        }
    }
    Ok(trimmed.to_string())
}

fn confine_kwargs_value(
    key: Option<&str>,
    val: &mut serde_json::Value,
    allowed_roots: &[PathBuf],
    depth: usize,
) -> Result<(), (StatusCode, String)> {
    if depth > 12 {
        return Err((
            StatusCode::BAD_REQUEST,
            "kwargs nesting depth exceeds maximum allowed limit".to_string(),
        ));
    }
    match val {
        serde_json::Value::Object(map) => {
            for (k, v) in map.iter_mut() {
                confine_kwargs_value(Some(k.as_str()), v, allowed_roots, depth + 1)?;
            }
        }
        serde_json::Value::Array(arr) => {
            for item in arr.iter_mut() {
                confine_kwargs_value(key, item, allowed_roots, depth + 1)?;
            }
        }
        serde_json::Value::String(s) => {
            let trimmed = s.trim();
            if trimmed.contains('\0') {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "kwargs string value contains NUL byte".to_string(),
                ));
            }
            if let Some(k) = key {
                if is_output_path_kwarg_key(k) {
                    let safe = validate_confined_output_kwarg(k, trimmed)?;
                    *s = safe;
                    return Ok(());
                }
                if is_input_path_kwarg_key(k) {
                    if !trimmed.is_empty() {
                        let canon = validate_upstream_local_path(trimmed, allowed_roots, false)?;
                        *s = canon.to_string_lossy().to_string();
                    }
                    return Ok(());
                }
            }
            // Defense-in-depth for any string value under an arbitrary key:
            // reject path traversal sequences and filesystem paths outside allowed roots.
            if trimmed == ".."
                || trimmed.starts_with("../")
                || trimmed.starts_with("..\\")
                || trimmed.contains("/../")
                || trimmed.contains("\\..\\")
                || trimmed.ends_with("/..")
                || trimmed.ends_with("\\..")
            {
                return Err((
                    StatusCode::BAD_REQUEST,
                    "Path traversal ('..') is not permitted in kwargs".to_string(),
                ));
            }
            if trimmed.starts_with('~') {
                if trimmed == "~" || trimmed.starts_with("~/") {
                    let canon = validate_upstream_local_path(trimmed, allowed_roots, false)?;
                    *s = canon.to_string_lossy().to_string();
                } else {
                    return Err((
                        StatusCode::FORBIDDEN,
                        "Access denied: tilde paths for other users are not permitted in kwargs"
                            .to_string(),
                    ));
                }
            } else if trimmed.starts_with('/') {
                if let Ok(canon) = std::fs::canonicalize(trimmed) {
                    if !security::is_within_allowed_roots(&canon, allowed_roots)
                        || is_sensitive_home_path(&canon)
                    {
                        let label = security::sanitized_path_label(&canon);
                        return Err((
                            StatusCode::FORBIDDEN,
                            format!("Access denied: '{label}' is outside allowed user data roots"),
                        ));
                    }
                    *s = canon.to_string_lossy().to_string();
                } else {
                    let label = security::sanitized_path_label(Path::new(trimmed));
                    return Err((
                        StatusCode::FORBIDDEN,
                        format!(
                            "Access denied: absolute path '{label}' does not exist or is outside allowed user data roots"
                        ),
                    ));
                }
            }
        }
        _ => {}
    }
    Ok(())
}

/// Validate and confine path-bearing values inside `kwargs` against `allowed_roots`
/// (for input paths) and relative job-artifact confinement (for output paths).
pub fn validate_upstream_kwargs_paths(
    kwargs: &mut serde_json::Value,
    allowed_roots: &[PathBuf],
) -> Result<(), (StatusCode, String)> {
    confine_kwargs_value(None, kwargs, allowed_roots, 0)
}

fn classify_file_kind(ext: &str) -> &'static str {
    match ext {
        "h5" | "hdf5" | "athdf" | "flash" => "hdf5",
        "fits" | "fit" | "fts" | "fits.gz" | "fit.gz" => "fits",
        "csv" | "tsv" | "dat" | "txt" => "table",
        _ => "file",
    }
}

/// Heuristic detection for `yt`-loadable simulation output directories
/// (Enzo DD/RD/RedshiftOutput/DataDump, RAMSES `output_*`/`info_*.txt`,
/// AMReX/BoxLib `plt*`/`Header`, Gadget/Arepo/GIZMO `snapdir_*` / `*.0.hdf5`).
pub fn is_yt_loadable_dir(dir: &Path) -> bool {
    if let Some(name) = dir.file_name().and_then(|s| s.to_str()) {
        let lower = name.to_ascii_lowercase();
        let has_digit = |s: &str| s.chars().any(|c| c.is_ascii_digit());
        if (lower.starts_with("dd")
            || lower.starts_with("rd")
            || lower.starts_with("redshiftoutput")
            || lower.starts_with("datadump")
            || lower.starts_with("output_")
            || lower.starts_with("snapdir_")
            || lower.starts_with("plt"))
            && has_digit(&lower)
        {
            return true;
        }
    }

    let Ok(read_dir) = std::fs::read_dir(dir) else {
        return false;
    };
    for entry in read_dir.take(64).flatten() {
        let fname = entry.file_name();
        let Some(name) = fname.to_str() else {
            continue;
        };
        let lower = name.to_ascii_lowercase();
        if name == "Header"
            || lower.ends_with(".hierarchy")
            || lower.ends_with(".boundary")
            || (lower.starts_with("info_") && lower.ends_with(".txt"))
            || lower.ends_with(".0.hdf5")
            || lower.ends_with(".0.h5")
        {
            return true;
        }
    }
    false
}

// ============================================================================
// HTTP Request / Response DTOs
// ============================================================================

#[derive(Debug, Deserialize)]
pub struct UpstreamRunRequest {
    pub module: String,
    pub method: String,
    #[serde(default)]
    pub kwargs: serde_json::Value,
    #[serde(default)]
    pub dataset_path: Option<String>,
    #[serde(default)]
    pub timeout_secs: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UpstreamRunResponse {
    pub job_id: String,
    pub status: UpstreamJobStatus,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UpstreamJobsListResponse {
    pub jobs: Vec<UpstreamJobSnapshot>,
    pub total: usize,
    pub active: usize,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UpstreamCancelResponse {
    pub job_id: String,
    pub status: UpstreamJobStatus,
    pub cancelled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub message: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct UpstreamInspectQuery {
    pub module: String,
    #[serde(default)]
    pub symbol: Option<String>,
    #[serde(default)]
    pub max_symbols: Option<usize>,
}

#[derive(Debug, Deserialize)]
pub struct UpstreamBrowseQuery {
    #[serde(default)]
    pub dir: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamBrowseEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub is_yt_loadable: bool,
    pub kind: String,
    pub size_bytes: Option<u64>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct UpstreamBrowseResponse {
    pub dir: String,
    pub parent: Option<String>,
    pub allowed_roots: Vec<String>,
    pub entries: Vec<UpstreamBrowseEntry>,
    pub truncated: bool,
    pub total_entries: usize,
}

// ============================================================================
// Handlers
// ============================================================================

/// `POST /api/upstream/run`
pub(crate) async fn upstream_run_handler(
    State(state): State<AppState>,
    Json(req): Json<UpstreamRunRequest>,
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

    let module = match validate_upstream_module(&req.module) {
        Ok(m) => m,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let method = match validate_upstream_symbol(&req.method) {
        Ok(m) => m,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let mut kwargs_val = if req.kwargs.is_null() {
        serde_json::json!({})
    } else if req.kwargs.is_object() {
        req.kwargs
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "kwargs must be a JSON object" })),
        )
            .into_response();
    };

    let allowed_roots = allowed_upstream_data_roots(Some(state.cache.root()));
    if let Err((code, msg)) = validate_upstream_kwargs_paths(&mut kwargs_val, &allowed_roots) {
        return (code, Json(serde_json::json!({ "error": msg }))).into_response();
    }

    let kwargs_json = match serde_json::to_string(&kwargs_val) {
        Ok(s) if s.len() <= MAX_KWARGS_JSON_BYTES => s,
        Ok(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("kwargs JSON exceeds {MAX_KWARGS_JSON_BYTES} byte limit")
                })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid kwargs JSON: {e}") })),
            )
                .into_response();
        }
    };

    let dataset_path = if let Some(raw_ds) = req.dataset_path.as_deref() {
        let trimmed = raw_ds.trim();
        if trimmed.is_empty() {
            None
        } else {
            match validate_upstream_local_path(trimmed, &allowed_roots, false) {
                Ok(canon) => {
                    if !is_supported_upstream_dataset_file(&canon) {
                        let label = security::sanitized_path_label(&canon);
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({
                                "error": format!(
                                    "Unsupported dataset_path file extension for '{label}'. Supported scientific extensions include .fits, .fits.gz, .hdf5, .h5, .dat, .csv, .tsv, .txt, or a simulation directory."
                                )
                            })),
                        )
                            .into_response();
                    }
                    Some(canon.to_string_lossy().to_string())
                }
                Err((code, msg)) => {
                    return (code, Json(serde_json::json!({ "error": msg }))).into_response();
                }
            }
        }
    } else {
        None
    };

    let script_override = state
        .upstream_runner
        .script_override
        .read()
        .ok()
        .and_then(|g| g.clone());
    let script_path = match tokio::task::spawn_blocking(move || {
        locate_inspect_script(script_override.as_deref())
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed locating inspect script: {e}") })),
            )
                .into_response();
        }
    };

    let timeout_secs = req
        .timeout_secs
        .unwrap_or(DEFAULT_JOB_TIMEOUT_SECS)
        .clamp(1, MAX_JOB_TIMEOUT_SECS);

    let runner = state.upstream_runner.clone();
    let job_id = runner.next_job_id();
    let cancel_requested = Arc::new(AtomicBool::new(false));
    let cancel_notify = Arc::new(Notify::new());
    let (python, group) = state
        .envs
        .toolkit_python(&module, resolve_python_executable);

    let record = UpstreamJobRecord {
        job_id: job_id.clone(),
        module: module.clone(),
        method: method.clone(),
        status: UpstreamJobStatus::Queued,
        progress: 0.0,
        stdout_tail: String::new(),
        stderr_tail: String::new(),
        started_instant: Instant::now(),
        final_elapsed_ms: None,
        exit_code: None,
        error: None,
        dataset_path: dataset_path.clone(),
        artifacts: Vec::new(),
        created_at_ms: now_epoch_ms(),
        finished_at_ms: None,
        env_group: group.map(str::to_string),
        result: None,
        cancel_requested: cancel_requested.clone(),
        cancel_notify: cancel_notify.clone(),
    };
    if let Err((code, msg)) = runner.try_insert_job(record) {
        return (code, Json(serde_json::json!({ "error": msg }))).into_response();
    }

    let spawn_job_id = job_id.clone();
    tokio::spawn(async move {
        execute_upstream_job(
            runner,
            spawn_job_id,
            (python, group),
            script_path,
            module,
            method,
            kwargs_json,
            dataset_path,
            allowed_roots,
            Duration::from_secs(timeout_secs),
            cancel_requested,
            cancel_notify,
        )
        .await;
    });

    (
        StatusCode::ACCEPTED,
        Json(UpstreamRunResponse {
            job_id,
            status: UpstreamJobStatus::Queued,
        }),
    )
        .into_response()
}

/// Strip sensitive server credentials, API keys, and unsafe Python execution hooks
/// (`PYTHONSTARTUP`, `PYTHONINSPECT`, `PYTHONBREAKPOINT`) from spawned Python subprocesses
/// while preserving scientific/HPC runtime environment variables (`PATH`, `HOME`,
/// `VIRTUAL_ENV`, `CONDA_PREFIX`, `LD_LIBRARY_PATH`, `TMPDIR`, etc.).
pub(crate) fn configure_sanitized_python_env(cmd: &mut Command) {
    const EXPLICIT_STRIPPED_VARS: &[&str] = &[
        "CGS_AUTH_TOKEN",
        "OPENAI_API_KEY",
        "ANTHROPIC_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "HF_TOKEN",
        "HUGGINGFACE_HUB_TOKEN",
        "TNG_API_KEY",
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "AWS_ACCESS_KEY_ID",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
        "AWS_SHARED_CREDENTIALS_FILE",
        "AZURE_CLIENT_ID",
        "AZURE_CLIENT_SECRET",
        "AZURE_TENANT_ID",
        "GCP_SERVICE_ACCOUNT",
        "DOCKER_AUTH_CONFIG",
        "KUBECONFIG",
        "DATABASE_URL",
        "REDIS_URL",
        "NETRC",
        "SSH_AUTH_SOCK",
        "SSH_AGENT_PID",
        "GPG_AGENT_INFO",
        "GIT_ASKPASS",
        "SSH_ASKPASS",
        "GIT_SSH_COMMAND",
        "LD_PRELOAD",
        "LD_AUDIT",
        "DYLD_INSERT_LIBRARIES",
        "BASH_ENV",
        "ENV",
        "PYTHONSTARTUP",
        "PYTHONINSPECT",
        "PYTHONBREAKPOINT",
    ];
    for var in EXPLICIT_STRIPPED_VARS {
        cmd.env_remove(var);
    }
    for (k, _) in std::env::vars_os() {
        let key_str = k.to_string_lossy();
        if crate::terminal_api::should_redact_env_key(&key_str) {
            cmd.env_remove(&k);
        }
    }
    // Also scrub sensitive vars explicitly attached to `cmd` and strip relative/empty
    // entries from PATH (preserving an explicit `cmd` PATH override if one was set).
    let mut cmd_path_override: Option<Option<std::ffi::OsString>> = None;
    let mut extra_to_remove: Vec<std::ffi::OsString> = Vec::new();
    for (k, v) in cmd.as_std().get_envs() {
        let key_str = k.to_string_lossy();
        if key_str.eq_ignore_ascii_case("PATH") {
            cmd_path_override = Some(v.map(std::ffi::OsStr::to_os_string));
            continue;
        }
        if v.is_some() && crate::terminal_api::should_redact_env_key(&key_str) {
            extra_to_remove.push(k.to_os_string());
        }
    }
    for k in extra_to_remove {
        cmd.env_remove(k);
    }
    let effective_path = match cmd_path_override {
        Some(opt) => opt,
        None => std::env::var_os("PATH"),
    };
    if let Some(clean_path) = crate::ai_workspace::sanitize_path_env(effective_path.as_deref()) {
        cmd.env("PATH", clean_path);
    } else {
        cmd.env_remove("PATH");
    }
    cmd.env("PYTHONUNBUFFERED", "1");
}

/// Read up to `max_bytes` from `reader` and drain any remaining bytes to EOF so the child
/// process never deadlocks on a full OS pipe buffer. Returns `(captured_bytes, truncated)`.
pub(crate) async fn read_bounded_and_drain<R: AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> std::io::Result<(Vec<u8>, bool)> {
    let mut buf = Vec::with_capacity(max_bytes.min(64 * 1024));
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        let n = match reader.read(&mut chunk).await {
            Ok(0) => break,
            Ok(n) => n,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        };
        if buf.len() < max_bytes {
            let remaining = max_bytes - buf.len();
            let take = n.min(remaining);
            buf.extend_from_slice(&chunk[..take]);
            if take < n {
                truncated = true;
            }
        } else {
            truncated = true;
        }
    }
    Ok((buf, truncated))
}

/// Parse a JSON object from stderr/stdout even if preceding lines contain library warnings.
pub(crate) fn parse_last_json_object(bytes: &[u8]) -> Option<serde_json::Value> {
    if let Ok(val) = serde_json::from_slice::<serde_json::Value>(bytes) {
        if val.is_object() {
            return Some(val);
        }
    }
    let text = String::from_utf8_lossy(bytes);
    for line in text.lines().rev() {
        let trimmed = line.trim();
        if trimmed.starts_with('{') && trimmed.ends_with('}') {
            if let Ok(val) = serde_json::from_str::<serde_json::Value>(trimmed) {
                if val.is_object() {
                    return Some(val);
                }
            }
        }
    }
    None
}

const CHILD_WAIT_TIMEOUT: Duration = Duration::from_secs(2);

fn format_exit_status(status: std::process::ExitStatus) -> String {
    if let Some(code) = status.code() {
        return format!("status {code}");
    }
    #[cfg(unix)]
    {
        use std::os::unix::process::ExitStatusExt as _;
        if let Some(sig) = status.signal() {
            return format!("signal {sig}");
        }
    }
    "signal".to_string()
}

/// Terminate the child's entire isolated process group/tree and reap the child process with a
/// bounded wait so no orphaned grandchildren or hung handlers remain.
async fn kill_child_process_group(child: &mut tokio::process::Child) {
    if let Some(pid) = child.id() {
        security::kill_process_group(pid);
    }
    let _ = child.start_kill();
    let _ = tokio::time::timeout(CHILD_WAIT_TIMEOUT, child.wait()).await;
}

#[allow(clippy::too_many_arguments)]
async fn execute_upstream_job(
    runner: UpstreamRunnerState,
    job_id: String,
    (python, group): (String, Option<&'static str>),
    script_path: PathBuf,
    module: String,
    method: String,
    kwargs_json: String,
    dataset_path: Option<String>,
    allowed_roots: Vec<PathBuf>,
    timeout: Duration,
    cancel_requested: Arc<AtomicBool>,
    cancel_notify: Arc<Notify>,
) {
    // 1. Wait for concurrency permit (cancellable while queued).
    let _permit = tokio::select! {
        biased;
        _ = wait_for_cancel(&cancel_requested, &cancel_notify) => {
            runner.mark_finished(&job_id, UpstreamJobStatus::Cancelled, None, Some("Job cancelled while queued".to_string()), Vec::new(), None);
            return;
        }
        res = runner.concurrency_sem.clone().acquire_owned() => {
            match res {
                Ok(p) => p,
                Err(_) => {
                    runner.mark_finished(&job_id, UpstreamJobStatus::Failed, None, Some("Job runner shutting down".to_string()), Vec::new(), None);
                    return;
                }
            }
        }
    };

    if cancel_requested.load(Ordering::SeqCst) {
        runner.mark_finished(
            &job_id,
            UpstreamJobStatus::Cancelled,
            None,
            Some("Job cancelled before start".to_string()),
            Vec::new(),
            None,
        );
        return;
    }

    let output_dir = runner.artifacts_root.join(&job_id);
    if let Err(e) = tokio::fs::create_dir_all(&output_dir).await {
        runner.mark_finished(
            &job_id,
            UpstreamJobStatus::Failed,
            None,
            Some(format!("Failed to create job artifact directory: {e}")),
            Vec::new(),
            None,
        );
        return;
    }

    runner.mark_running(&job_id);
    if cancel_requested.load(Ordering::SeqCst) {
        runner.mark_finished(
            &job_id,
            UpstreamJobStatus::Cancelled,
            None,
            Some("Job cancelled before start".to_string()),
            Vec::new(),
            None,
        );
        return;
    }

    let mut cmd = Command::new(&python);
    cmd.arg(&script_path)
        .arg("--mode")
        .arg("run")
        .arg("--module")
        .arg(&module)
        .arg("--method")
        .arg(&method)
        .arg("--kwargs-json")
        .arg(&kwargs_json)
        .arg("--output-dir")
        .arg(&output_dir);
    if let Some(ref ds) = dataset_path {
        cmd.arg("--dataset-path").arg(ds);
    }
    if let Ok(joined_roots) = std::env::join_paths(&allowed_roots) {
        cmd.env("CGS_ALLOWED_ROOTS", joined_roots);
    }
    configure_sanitized_python_env(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, group);
    #[cfg(unix)]
    cmd.process_group(0);
    cmd.current_dir(&output_dir)
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    security::prepare_isolated_subprocess(&mut cmd);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            runner.mark_finished(
                &job_id,
                UpstreamJobStatus::Failed,
                None,
                Some(format!("Failed to spawn Python upstream worker: {e}")),
                Vec::new(),
                None,
            );
            return;
        }
    };
    let mut pg_guard = security::ChildProcessGroupGuard::new(child.id());

    let stdout_handle = child.stdout.take().map(|out| {
        let r = runner.clone();
        let id = job_id.clone();
        tokio::spawn(async move { stream_pipe_to_job(out, r, id, false).await })
    });
    let stderr_handle = child.stderr.take().map(|err| {
        let r = runner.clone();
        let id = job_id.clone();
        tokio::spawn(async move { stream_pipe_to_job(err, r, id, true).await })
    });

    let wait_outcome = tokio::select! {
        biased;
        _ = wait_for_cancel(&cancel_requested, &cancel_notify) => {
            pg_guard.kill_now();
            kill_child_process_group(&mut child).await;
            pg_guard.disarm();
            Err((UpstreamJobStatus::Cancelled, "Job cancelled by user".to_string()))
        }
        _ = tokio::time::sleep(timeout) => {
            pg_guard.kill_now();
            kill_child_process_group(&mut child).await;
            pg_guard.disarm();
            Err((UpstreamJobStatus::Failed, format!("Job exceeded {}s timeout", timeout.as_secs())))
        }
        status_res = child.wait() => {
            pg_guard.disarm();
            match status_res {
                Ok(status) => Ok(status),
                Err(e) => Err((UpstreamJobStatus::Failed, format!("Failed waiting on child process: {e}"))),
            }
        }
    };

    if let Some(h) = stdout_handle {
        let abort_h = h.abort_handle();
        if tokio::time::timeout(Duration::from_secs(2), h).await.is_err() {
            abort_h.abort();
        }
    }
    if let Some(h) = stderr_handle {
        let abort_h = h.abort_handle();
        if tokio::time::timeout(Duration::from_secs(2), h).await.is_err() {
            abort_h.abort();
        }
    }

    let output_dir_for_scan = output_dir.clone();
    let (artifacts, result_json) = tokio::task::spawn_blocking(move || {
        let arts = collect_job_artifacts(&output_dir_for_scan);
        let parsed_result = read_bounded_result_json(&output_dir_for_scan);
        (arts, parsed_result)
    })
    .await
    .unwrap_or_default();

    match wait_outcome {
        Ok(exit_status) => {
            let code = exit_status.code();
            if exit_status.success() {
                runner.mark_finished(
                    &job_id,
                    UpstreamJobStatus::Succeeded,
                    code,
                    None,
                    artifacts,
                    result_json,
                );
            } else {
                let err_msg = format!(
                    "Upstream process exited with {}",
                    format_exit_status(exit_status)
                );
                runner.mark_finished(
                    &job_id,
                    UpstreamJobStatus::Failed,
                    code,
                    Some(err_msg),
                    artifacts,
                    result_json,
                );
            }
        }
        Err((status, msg)) => {
            runner.mark_finished(&job_id, status, None, Some(msg), artifacts, result_json);
        }
    }
}

async fn wait_for_cancel(flag: &AtomicBool, notify: &Notify) {
    loop {
        let notified = notify.notified();
        if flag.load(Ordering::SeqCst) {
            return;
        }
        notified.await;
    }
}

async fn stream_pipe_to_job<R: AsyncRead + Unpin>(
    mut reader: R,
    runner: UpstreamRunnerState,
    job_id: String,
    is_stderr: bool,
) {
    let mut buf = [0u8; 4096];
    loop {
        match reader.read(&mut buf).await {
            Ok(0) => break,
            Ok(n) => {
                let text = String::from_utf8_lossy(&buf[..n]);
                runner.append_log(&job_id, is_stderr, &text);
            }
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
            Err(_) => break,
        }
    }
}

fn collect_job_artifacts(output_dir: &Path) -> Vec<String> {
    let mut files = Vec::new();
    let Ok(canon_output_dir) = std::fs::canonicalize(output_dir) else {
        return files;
    };
    let Ok(rd) = std::fs::read_dir(&canon_output_dir) else {
        return files;
    };
    for entry in rd.flatten() {
        if files.len() >= MAX_JOB_ARTIFACTS {
            break;
        }
        // Skip symlinks explicitly and verify canonical path stays within canon_output_dir.
        let Ok(ft) = entry.file_type() else {
            continue;
        };
        if ft.is_symlink() || !ft.is_file() {
            continue;
        }
        let path = entry.path();
        if let Ok(canon) = std::fs::canonicalize(&path) {
            if canon.starts_with(&canon_output_dir) && canon.is_file() {
                files.push(canon.to_string_lossy().to_string());
            }
        }
    }
    files.sort();
    files
}

/// Maximum `result.json` size loaded directly into `UpstreamJobSnapshot.result` (1 MiB).
const MAX_RESULT_JSON_BYTES: usize = 1024 * 1024;
/// Maximum artifact download size via `GET /api/upstream/jobs/{id}/artifacts/{filename}` (16 MiB).
const MAX_ARTIFACT_DOWNLOAD_BYTES: usize = 16 * 1024 * 1024;

fn is_safe_job_id_component(job_id: &str) -> bool {
    !job_id.is_empty()
        && job_id != "."
        && job_id != ".."
        && !job_id.contains('/')
        && !job_id.contains('\\')
        && !job_id.contains('\0')
        && Path::new(job_id)
            .components()
            .all(|c| matches!(c, std::path::Component::Normal(_)))
}

#[derive(Debug)]
enum BoundedReadError {
    NotFound,
    Forbidden(String),
    TooLarge,
    Io(std::io::Error),
}

fn read_bounded_regular_file(
    canon_dir: &Path,
    filename: &str,
    max_bytes: usize,
) -> Result<Vec<u8>, BoundedReadError> {
    use std::io::Read as _;

    let candidate = canon_dir.join(filename);
    let sym_meta = std::fs::symlink_metadata(&candidate).map_err(|_| BoundedReadError::NotFound)?;
    if sym_meta.file_type().is_symlink() || !sym_meta.is_file() {
        return Err(BoundedReadError::Forbidden(
            "Artifact must be a regular non-symlink file".to_string(),
        ));
    }
    if sym_meta.len() > max_bytes as u64 {
        return Err(BoundedReadError::TooLarge);
    }
    let canon_file = std::fs::canonicalize(&candidate).map_err(|_| BoundedReadError::NotFound)?;
    if !canon_file.starts_with(canon_dir) {
        return Err(BoundedReadError::Forbidden(
            "Artifact path escapes job directory".to_string(),
        ));
    }

    let mut open_opts = std::fs::OpenOptions::new();
    open_opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt as _;
        open_opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = open_opts.open(&candidate).map_err(|e| {
        #[cfg(unix)]
        if e.raw_os_error() == Some(libc::ELOOP) {
            return BoundedReadError::Forbidden(
                "Artifact must be a regular non-symlink file".to_string(),
            );
        }
        BoundedReadError::Io(e)
    })?;

    let meta = file.metadata().map_err(BoundedReadError::Io)?;
    if !meta.is_file() {
        return Err(BoundedReadError::Forbidden(
            "Artifact must be a regular non-symlink file".to_string(),
        ));
    }
    if meta.len() > max_bytes as u64 {
        return Err(BoundedReadError::TooLarge);
    }

    let cap = max_bytes.saturating_add(1) as u64;
    let initial_cap = usize::try_from(meta.len())
        .unwrap_or(0)
        .min(max_bytes)
        .min(64 * 1024);
    let mut bytes = Vec::with_capacity(initial_cap);
    file.take(cap)
        .read_to_end(&mut bytes)
        .map_err(BoundedReadError::Io)?;
    if bytes.len() > max_bytes {
        return Err(BoundedReadError::TooLarge);
    }
    Ok(bytes)
}

fn read_bounded_result_json(output_dir: &Path) -> Option<serde_json::Value> {
    let canon_dir = std::fs::canonicalize(output_dir).ok()?;
    let bytes = read_bounded_regular_file(&canon_dir, "result.json", MAX_RESULT_JSON_BYTES).ok()?;
    serde_json::from_slice::<serde_json::Value>(&bytes).ok()
}

/// `GET /api/upstream/jobs/{id}/artifacts/{filename}`
/// Path-confined artifact download for completed/running upstream jobs (e.g. `result.json`).
pub(crate) async fn upstream_job_artifact_handler(
    State(state): State<AppState>,
    AxumPath((job_id, filename)): AxumPath<(String, String)>,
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

    if !is_safe_job_id_component(&job_id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid job ID" })),
        )
            .into_response();
    }

    if state.upstream_runner.get_job(&job_id).is_none() {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Job '{job_id}' not found") })),
        )
            .into_response();
    }

    let trimmed = filename.trim();
    if trimmed.is_empty()
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
        || trimmed == "."
        || trimmed == ".."
        || trimmed.starts_with('.')
    {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid artifact filename" })),
        )
            .into_response();
    }

    let artifacts_root = state.upstream_runner.artifacts_root.clone();
    let output_dir = artifacts_root.join(&job_id);
    let fname = trimmed.to_string();
    let read_res = tokio::task::spawn_blocking(move || -> Result<(Vec<u8>, &'static str), (StatusCode, String)> {
        let canon_root = std::fs::canonicalize(&artifacts_root).map_err(|_| {
            (
                StatusCode::NOT_FOUND,
                "Job artifact directory not found".to_string(),
            )
        })?;
        let canon_dir = std::fs::canonicalize(&output_dir).map_err(|_| {
            (
                StatusCode::NOT_FOUND,
                "Job artifact directory not found".to_string(),
            )
        })?;
        if canon_dir == canon_root || !canon_dir.starts_with(&canon_root) {
            return Err((
                StatusCode::FORBIDDEN,
                "Job artifact directory escapes artifacts root".to_string(),
            ));
        }
        let bytes = read_bounded_regular_file(&canon_dir, &fname, MAX_ARTIFACT_DOWNLOAD_BYTES)
            .map_err(|err| match err {
                BoundedReadError::NotFound => {
                    (StatusCode::NOT_FOUND, format!("Artifact '{fname}' not found"))
                }
                BoundedReadError::Forbidden(msg) => (StatusCode::FORBIDDEN, msg),
                BoundedReadError::TooLarge => (
                    StatusCode::PAYLOAD_TOO_LARGE,
                    "Artifact exceeds maximum download size (16 MiB)".to_string(),
                ),
                BoundedReadError::Io(e) => (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to read artifact: {e}"),
                ),
            })?;
        let lower = fname.to_ascii_lowercase();
        let content_type = if lower.ends_with(".json") {
            "application/json; charset=utf-8"
        } else if lower.ends_with(".txt") || lower.ends_with(".log") || lower.ends_with(".csv") {
            "text/plain; charset=utf-8"
        } else {
            "application/octet-stream"
        };
        Ok((bytes, content_type))
    })
    .await;

    match read_res {
        Ok(Ok((bytes, content_type))) => (
            StatusCode::OK,
            [
                (axum::http::header::CONTENT_TYPE, content_type),
                (axum::http::header::X_CONTENT_TYPE_OPTIONS, "nosniff"),
            ],
            bytes,
        )
            .into_response(),
        Ok(Err((code, msg))) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Artifact reader failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/upstream/jobs`
pub(crate) async fn upstream_jobs_list_handler(State(state): State<AppState>) -> Response {
    let jobs = state.upstream_runner.list_jobs();
    let total = jobs.len();
    let active = jobs.iter().filter(|j| !j.status.is_terminal()).count();
    (
        StatusCode::OK,
        Json(UpstreamJobsListResponse {
            jobs,
            total,
            active,
        }),
    )
        .into_response()
}

/// `GET /api/upstream/jobs/{id}`
pub(crate) async fn upstream_job_get_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Response {
    match state.upstream_runner.get_job(&job_id) {
        Some(snap) => (StatusCode::OK, Json(snap)).into_response(),
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Job '{job_id}' not found") })),
        )
            .into_response(),
    }
}

/// `POST /api/upstream/jobs/{id}/cancel`
pub(crate) async fn upstream_job_cancel_handler(
    State(state): State<AppState>,
    AxumPath(job_id): AxumPath<String>,
) -> Response {
    match state.upstream_runner.cancel_job(&job_id) {
        Some((status, cancelled)) => {
            let message = if cancelled {
                None
            } else {
                Some("Job already finished".to_string())
            };
            (
                StatusCode::OK,
                Json(UpstreamCancelResponse {
                    job_id,
                    status,
                    cancelled,
                    message,
                }),
            )
                .into_response()
        }
        None => (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": format!("Job '{job_id}' not found") })),
        )
            .into_response(),
    }
}

/// `GET /api/upstream/inspect?module=<pkg>&symbol=<optional>`
pub(crate) async fn upstream_inspect_handler(
    State(state): State<AppState>,
    Query(query): Query<UpstreamInspectQuery>,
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

    let module = match validate_upstream_module(&query.module) {
        Ok(m) => m,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "ok": false, "error": msg, "code": "disallowed_module" })),
            )
                .into_response();
        }
    };

    let symbol = if let Some(ref raw_sym) = query.symbol {
        let trimmed = raw_sym.trim();
        if trimmed.is_empty() {
            None
        } else {
            match validate_upstream_symbol(trimmed) {
                Ok(s) => Some(s),
                Err(msg) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "ok": false, "error": msg, "code": "invalid_symbol" })),
                    )
                        .into_response();
                }
            }
        }
    } else {
        None
    };

    let _inspect_permit = match tokio::time::timeout(
        Duration::from_secs(INSPECT_SEM_WAIT_SECS),
        state.upstream_runner.inspect_sem.clone().acquire_owned(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        _ => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "ok": false,
                    "error": "Upstream introspector concurrency limit reached; retry shortly"
                })),
            )
                .into_response();
        }
    };

    let script_override = state
        .upstream_runner
        .script_override
        .read()
        .ok()
        .and_then(|g| g.clone());
    let script_path = match tokio::task::spawn_blocking(move || {
        locate_inspect_script(script_override.as_deref())
    })
    .await
    {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": format!("Introspector setup error: {e}") })),
            )
                .into_response();
        }
    };

    let (python, group) = state
        .envs
        .toolkit_python(&module, resolve_python_executable);
    let mut cmd = Command::new(&python);
    cmd.arg(&script_path)
        .arg("--mode")
        .arg("inspect")
        .arg("--module")
        .arg(&module);
    if let Some(ref sym) = symbol {
        cmd.arg("--symbol").arg(sym);
    }
    if let Some(max_s) = query.max_symbols {
        cmd.arg("--max-symbols").arg(max_s.clamp(1, 500).to_string());
    }
    configure_sanitized_python_env(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, group);
    security::prepare_isolated_subprocess(&mut cmd);
    cmd.stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Failed to spawn Python introspector: {e}")
                })),
            )
                .into_response();
        }
    };
    let mut pg_guard = security::ChildProcessGroupGuard::new(child.id());

    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let result = tokio::time::timeout(Duration::from_secs(INSPECT_TIMEOUT_SECS), async {
        let read_stdout = async {
            match stdout_pipe {
                Some(r) => read_bounded_and_drain(r, MAX_INSPECT_OUTPUT_BYTES).await,
                None => Ok((Vec::new(), false)),
            }
        };
        let read_stderr = async {
            match stderr_pipe {
                Some(r) => read_bounded_and_drain(r, 65536).await,
                None => Ok((Vec::new(), false)),
            }
        };
        let (status_res, stdout_res, stderr_res) =
            tokio::join!(child.wait(), read_stdout, read_stderr);
        status_res.map(|status| (status, stdout_res, stderr_res))
    })
    .await;

    match result {
        Err(_) => {
            pg_guard.kill_now();
            kill_child_process_group(&mut child).await;
            pg_guard.disarm();
            (
                StatusCode::GATEWAY_TIMEOUT,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Upstream introspection timed out after {INSPECT_TIMEOUT_SECS}s")
                })),
            )
                .into_response()
        }
        Ok(Err(e)) => {
            pg_guard.disarm();
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!("Introspector execution error: {e}")
                })),
            )
                .into_response()
        }
        Ok(Ok((status, stdout_res, stderr_res))) => {
            pg_guard.disarm();
            let (stdout_bytes, stdout_truncated) = match stdout_res {
                Ok(pair) => pair,
                Err(e) => {
                    return (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({
                            "ok": false,
                            "error": format!("Failed reading introspector stdout: {e}")
                        })),
                    )
                        .into_response();
                }
            };
            let (stderr_bytes, stderr_truncated) = match stderr_res {
                Ok(pair) => pair,
                Err(e) => {
                    if !status.success() {
                        return (
                            StatusCode::BAD_GATEWAY,
                            Json(serde_json::json!({
                                "ok": false,
                                "error": format!(
                                    "Introspector exited with {} (stderr read failed: {e})",
                                    format_exit_status(status)
                                )
                            })),
                        )
                            .into_response();
                    }
                    (Vec::new(), false)
                }
            };
            if stdout_truncated || stdout_bytes.len() > MAX_INSPECT_OUTPUT_BYTES {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": "Introspector output exceeded maximum size limit"
                    })),
                )
                    .into_response();
            }
            if status.success() {
                match serde_json::from_slice::<serde_json::Value>(&stdout_bytes) {
                    Ok(mut val) => {
                        if let Some(o) = val.as_object_mut() {
                            o.insert("env_group".into(), serde_json::json!(group));
                        }
                        (StatusCode::OK, Json(val)).into_response()
                    }
                    Err(e) => (
                        StatusCode::BAD_GATEWAY,
                        Json(serde_json::json!({
                            "ok": false,
                            "error": format!("Invalid JSON from introspector: {e}")
                        })),
                    )
                        .into_response(),
                }
            } else {
                if let Some(err_val) = parse_last_json_object(&stderr_bytes) {
                    let code = if status.code() == Some(2) {
                        StatusCode::BAD_REQUEST
                    } else {
                        StatusCode::BAD_GATEWAY
                    };
                    return (code, Json(err_val)).into_response();
                }
                let stderr_text = String::from_utf8_lossy(&stderr_bytes);
                let trimmed_err = stderr_text.trim();
                let err_msg = if trimmed_err.is_empty() {
                    format!("Introspector exited with {}", format_exit_status(status))
                } else if stderr_truncated {
                    format!("Introspector failed: {trimmed_err} [stderr truncated]")
                } else {
                    format!("Introspector failed: {trimmed_err}")
                };
                (
                    StatusCode::BAD_GATEWAY,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": err_msg
                    })),
                )
                    .into_response()
            }
        }
    }
}

/// `GET /api/upstream/browse?dir=<optional>`
pub(crate) async fn upstream_browse_handler(
    State(state): State<AppState>,
    Query(query): Query<UpstreamBrowseQuery>,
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
    let cache_root = state.cache.root().to_path_buf();
    let dir_param = query.dir;
    let res = tokio::task::spawn_blocking(move || browse_upstream_dir(dir_param, Some(&cache_root)))
        .await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err((code, msg))) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Browse worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// Synchronous confined directory listing for `/api/upstream/browse`.
pub fn browse_upstream_dir(
    dir: Option<String>,
    cache_root: Option<&Path>,
) -> Result<UpstreamBrowseResponse, (StatusCode, String)> {
    let allowed_roots = allowed_upstream_data_roots(cache_root);
    if allowed_roots.is_empty() {
        return Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            "No valid local data roots are available".to_string(),
        ));
    }

    let target_dir = match dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => validate_upstream_local_path(raw, &allowed_roots, true)?,
        None => allowed_roots[0].clone(),
    };

    let parent = target_dir
        .parent()
        .and_then(|p| std::fs::canonicalize(p).ok())
        .filter(|p| {
            security::is_within_allowed_roots(p, &allowed_roots) && !is_sensitive_home_path(p)
        })
        .map(|p| p.to_string_lossy().to_string());

    let read_dir = std::fs::read_dir(&target_dir).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!(
                "Unable to read directory '{}': {e}",
                security::sanitized_path_label(&target_dir)
            ),
        )
    })?;

    let mut entries = Vec::with_capacity(64);
    let mut truncated = false;

    for item in read_dir.flatten() {
        let name_os = item.file_name();
        let Some(name) = name_os.to_str() else {
            continue;
        };
        if name.starts_with('.') {
            continue;
        }
        let raw_path = item.path();
        // Resolve symlinks and enforce root confinement on every listed entry.
        let Ok(canon) = std::fs::canonicalize(&raw_path) else {
            continue;
        };
        if !security::is_within_allowed_roots(&canon, &allowed_roots) {
            continue;
        }
        if is_sensitive_home_path(&canon) {
            continue;
        }

        let Ok(meta) = std::fs::metadata(&canon) else {
            continue;
        };

        if meta.is_dir() {
            if entries.len() >= MAX_BROWSE_ENTRIES {
                truncated = true;
                break;
            }
            let yt_loadable = is_yt_loadable_dir(&canon);
            entries.push(UpstreamBrowseEntry {
                name: name.to_string(),
                path: canon.to_string_lossy().to_string(),
                is_dir: true,
                is_yt_loadable: yt_loadable,
                kind: if yt_loadable {
                    "yt_directory".to_string()
                } else {
                    "directory".to_string()
                },
                size_bytes: None,
            });
        } else if meta.is_file() {
            let lower_name = name.to_ascii_lowercase();
            let matched_ext = if lower_name.ends_with(".fits.gz") {
                "fits.gz"
            } else if lower_name.ends_with(".fit.gz") {
                "fit.gz"
            } else if is_flash_dataset_name(&lower_name) {
                "flash"
            } else if is_enzo_entrypoint_name(name) {
                "enzo"
            } else {
                let Some(raw_ext) = canon.extension().and_then(|s| s.to_str()) else {
                    continue;
                };
                let Some(&ext) = BROWSE_FILE_EXTENSIONS
                    .iter()
                    .find(|allowed| raw_ext.eq_ignore_ascii_case(allowed))
                else {
                    continue;
                };
                ext
            };
            if entries.len() >= MAX_BROWSE_ENTRIES {
                truncated = true;
                break;
            }
            entries.push(UpstreamBrowseEntry {
                name: name.to_string(),
                path: canon.to_string_lossy().to_string(),
                is_dir: false,
                is_yt_loadable: false,
                kind: classify_file_kind(matched_ext).to_string(),
                size_bytes: Some(meta.len()),
            });
        }
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| crate::cmp_ascii_case_insensitive(&a.name, &b.name))
    });

    let total_entries = entries.len();
    Ok(UpstreamBrowseResponse {
        dir: target_dir.to_string_lossy().to_string(),
        parent,
        allowed_roots: allowed_roots
            .iter()
            .map(|r| r.to_string_lossy().to_string())
            .collect(),
        entries,
        truncated,
        total_entries,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_test_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "cgs-upstream-runner-{prefix}-{}-{}",
            std::process::id(),
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    async fn read_json_body(resp: axum::response::Response) -> serde_json::Value {
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        serde_json::from_slice(&bytes).unwrap()
    }

    #[test]
    fn allowlist_accepts_upstream_modules_and_rejects_dangerous_ones() {
        assert_eq!(validate_upstream_module("trident").unwrap(), "trident");
        assert_eq!(
            validate_upstream_module("yt.frontends.gizmo").unwrap(),
            "yt.frontends.gizmo"
        );
        assert_eq!(validate_upstream_module("VoigtFit").unwrap(), "VoigtFit");
        assert_eq!(validate_upstream_module("dsps.cosmology").unwrap(), "dsps.cosmology");

        for bad in [
            "os",
            "sys",
            "subprocess",
            "shutil",
            "builtins",
            "importlib",
            "os.path",
            "trident; import os",
            "trident.__builtins__",
            "trident..sub",
            "",
            "-c",
        ] {
            assert!(
                validate_upstream_module(bad).is_err(),
                "expected '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn symbol_validator_rejects_dunder_and_injection() {
        assert_eq!(
            validate_upstream_symbol("make_simple_ray").unwrap(),
            "make_simple_ray"
        );
        assert_eq!(
            validate_upstream_symbol("Cosmology.setCosmology").unwrap(),
            "Cosmology.setCosmology"
        );
        for bad in [
            "__import__",
            "foo.__globals__",
            "__builtins__.eval",
            "foo;rm -rf /",
            "foo()",
            "",
        ] {
            assert!(
                validate_upstream_symbol(bad).is_err(),
                "expected symbol '{bad}' to be rejected"
            );
        }
    }

    #[test]
    fn browse_filters_extensions_detects_yt_dirs_and_blocks_traversal() {
        let root = make_test_dir("browse");
        std::fs::write(root.join("snap_099.hdf5"), b"fake hdf5").unwrap();
        std::fs::write(root.join("spec.fits"), b"fake fits").unwrap();
        std::fs::write(root.join("catalog.csv"), b"a,b\n1,2\n").unwrap();
        std::fs::write(root.join("notes.txt"), b"hello").unwrap();
        std::fs::write(root.join("ignored.exe"), b"nope").unwrap();
        std::fs::write(root.join(".hidden.h5"), b"secret").unwrap();

        let enzo_dir = root.join("DD0042");
        std::fs::create_dir_all(&enzo_dir).unwrap();
        std::fs::write(enzo_dir.join("DD0042.hierarchy"), b"enzo").unwrap();

        let plain_dir = root.join("sub_folder");
        std::fs::create_dir_all(&plain_dir).unwrap();

        let resp = browse_upstream_dir(Some(root.to_string_lossy().to_string()), Some(&root))
            .expect("browse inside temp root should succeed");
        assert!(!resp.truncated);

        let names: Vec<&str> = resp.entries.iter().map(|e| e.name.as_str()).collect();
        assert!(names.contains(&"snap_099.hdf5"));
        assert!(names.contains(&"spec.fits"));
        assert!(names.contains(&"catalog.csv"));
        assert!(names.contains(&"notes.txt"));
        assert!(names.contains(&"DD0042"));
        assert!(names.contains(&"sub_folder"));
        assert!(!names.contains(&"ignored.exe"));
        assert!(!names.contains(&".hidden.h5"));

        let dd = resp.entries.iter().find(|e| e.name == "DD0042").unwrap();
        assert!(dd.is_dir);
        assert!(dd.is_yt_loadable);
        assert_eq!(dd.kind, "yt_directory");

        let plain = resp.entries.iter().find(|e| e.name == "sub_folder").unwrap();
        assert!(plain.is_dir);
        assert!(!plain.is_yt_loadable);
        assert_eq!(plain.kind, "directory");

        // Path traversal with '..' must be rejected with 400
        let trav = browse_upstream_dir(
            Some(format!("{}/../etc", root.display())),
            Some(&root),
        );
        assert_eq!(trav.unwrap_err().0, StatusCode::BAD_REQUEST);

        // Outside allowed roots (e.g. /etc) must be rejected with 403
        if Path::new("/etc").is_dir() {
            let outside = browse_upstream_dir(Some("/etc".to_string()), Some(&root));
            assert_eq!(outside.unwrap_err().0, StatusCode::FORBIDDEN);
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn http_inspect_rejects_disallowed_module_and_introspects_allowlisted_package() {
        let tmp = make_test_dir("http-inspect");
        let state = AppState::new(tmp.join("ui"), tmp.clone());
        let app = crate::build_router(state);

        // 1. Disallowed module -> 400 Bad Request
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/inspect?module=os&symbol=system")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = read_json_body(resp).await;
        assert_eq!(body["ok"], false);
        assert_eq!(body["code"], "disallowed_module");

        // 2. Dunder symbol -> 400 Bad Request
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/inspect?module=trident&symbol=__builtins__")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 3. Valid allowlisted module (installed or not installed) -> 200 OK with structured JSON
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/inspect?module=rebound")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json_body(resp).await;
        assert_eq!(body["ok"], true);
        assert_eq!(body["module"], "rebound");
        assert_eq!(body["toolkit_id"], "rebound");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_browse_rejects_traversal_and_outside_roots() {
        let tmp = make_test_dir("http-browse");
        std::fs::write(tmp.join("test_obs.fits"), b"fits").unwrap();
        let state = AppState::new(tmp.join("ui"), tmp.clone());
        let app = crate::build_router(state);

        // Traversal attempt -> 400
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/browse?dir=/tmp/../../etc")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Outside allowed roots -> 403
        if Path::new("/etc").is_dir() {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/upstream/browse?dir=/etc")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        // Valid temp dir -> 200 with test_obs.fits
        let uri = format!("/api/upstream/browse?dir={}", tmp.display());
        let resp = app
            .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = read_json_body(resp).await;
        let entries = body["entries"].as_array().unwrap();
        assert!(entries.iter().any(|e| e["name"] == "test_obs.fits"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_run_lifecycle_artifacts_and_cancellation() {
        let tmp = make_test_dir("http-run");
        let mock_script = tmp.join("mock_upstream_runner.py");
        std::fs::write(
            &mock_script,
            r#"import argparse, json, pathlib, sys, time
p = argparse.ArgumentParser()
p.add_argument("--mode")
p.add_argument("--module")
p.add_argument("--method")
p.add_argument("--kwargs-json", default="{}")
p.add_argument("--dataset-path", default=None)
p.add_argument("--output-dir", default=None)
args = p.parse_args()
kw = json.loads(args.kwargs_json)
if args.method == "slow_task":
    print("starting slow task", flush=True)
    time.sleep(30)
else:
    print(f"ran {args.module}.{args.method}", flush=True)
    if args.output_dir:
        out = pathlib.Path(args.output_dir)
        out.mkdir(parents=True, exist_ok=True)
        (out / "result.json").write_text(json.dumps({"ok": True, "kw": kw, "ds": args.dataset_path}))
"#,
        )
        .unwrap();

        let ds_file = tmp.join("sample.h5");
        std::fs::write(&ds_file, b"hdf5").unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.clone());
        state
            .upstream_runner
            .set_script_override(Some(mock_script.clone()));
        let app = crate::build_router(state);

        // 1. Reject disallowed module on POST /api/upstream/run
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "subprocess",
                            "method": "Popen",
                            "kwargs": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 2. Reject path traversal in dataset_path
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "trident",
                            "method": "make_simple_ray",
                            "kwargs": {},
                            "dataset_path": "/tmp/../../etc/passwd"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // 3. Run a fast allowlisted job and verify completion + artifact + log tail
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "trident",
                            "method": "make_simple_ray",
                            "kwargs": {"lines": ["H I", "O VI"]},
                            "dataset_path": ds_file.to_string_lossy()
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::ACCEPTED);
        let run_body = read_json_body(resp).await;
        let fast_job_id = run_body["job_id"].as_str().unwrap().to_string();

        let mut final_snap = serde_json::Value::Null;
        for _ in 0..80 {
            let poll = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/upstream/jobs/{fast_job_id}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(poll.status(), StatusCode::OK);
            let snap = read_json_body(poll).await;
            if snap["status"] == "succeeded" || snap["status"] == "failed" {
                final_snap = snap;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(final_snap["status"], "succeeded", "job snapshot: {final_snap}");
        assert!(final_snap["stdout_tail"]
            .as_str()
            .unwrap()
            .contains("ran trident.make_simple_ray"));
        let artifacts = final_snap["artifacts"].as_array().unwrap();
        assert!(
            artifacts.iter().any(|a| a.as_str().unwrap().ends_with("result.json")),
            "expected result.json artifact in {artifacts:?}"
        );

        // 4. Start a slow job and cancel it cleanly
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "yt",
                            "method": "slow_task",
                            "kwargs": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::ACCEPTED);
        let slow_job_id = read_json_body(resp).await["job_id"]
            .as_str()
            .unwrap()
            .to_string();

        // Give it a brief moment to enter Running
        tokio::time::sleep(Duration::from_millis(150)).await;

        let cancel_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(format!("/api/upstream/jobs/{slow_job_id}/cancel"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cancel_resp.status(), StatusCode::OK);
        let cancel_body = read_json_body(cancel_resp).await;
        assert_eq!(cancel_body["status"], "cancelled");
        assert_eq!(cancel_body["cancelled"], true);

        // Confirm job list contains both jobs
        let list_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/jobs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(list_resp.status(), StatusCode::OK);
        let list_body = read_json_body(list_resp).await;
        assert!(list_body["total"].as_u64().unwrap() >= 2);

        // 5. Unknown job id -> 404
        let not_found = app
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/jobs/nonexistent-job-id")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(not_found.status(), StatusCode::NOT_FOUND);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_run_enforces_local_python_execution_policy_and_kwargs_path_confinement() {
        let tmp = make_test_dir("http-run-policy");
        let allowed_file = tmp.join("snap.h5");
        std::fs::write(&allowed_file, b"hdf5").unwrap();

        // 1. Token-protected server without CGS_ALLOW_LOCAL_PYTHON=1 must reject POST /api/upstream/run with 403
        let mut protected_state = AppState::new(tmp.join("ui"), tmp.clone());
        protected_state.notebook = crate::jupyter_bridge::NotebookBridgeState::new()
            .with_token_protected(true);
        let protected_app = crate::build_router(protected_state);
        if std::env::var("CGS_ALLOW_LOCAL_PYTHON")
            .ok()
            .as_deref()
            != Some("1")
        {
            let resp = protected_app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/upstream/run")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "module": "yt",
                                "method": "load",
                                "kwargs": {}
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            let body = read_json_body(resp).await;
            assert_eq!(body["security_mode"], "blocked-non-loopback");
        }

        // 2. Kwargs input/output path confinement checks
        let state = AppState::new(tmp.join("ui"), tmp.clone());
        let app = crate::build_router(state);

        // Input kwarg pointing outside allowed roots (/etc/passwd) -> 403
        if Path::new("/etc/passwd").exists() {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/upstream/run")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "module": "yt",
                                "method": "load",
                                "kwargs": { "fn": "/etc/passwd" }
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);

            // Arbitrary non-path kwarg containing /etc/passwd -> 403
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/upstream/run")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            serde_json::json!({
                                "module": "yt",
                                "method": "load",
                                "kwargs": { "custom_arg": "/etc/passwd" }
                            })
                            .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
        }

        // Absolute output path kwarg -> 403
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "yt",
                            "method": "load",
                            "kwargs": { "output_path": "/tmp/outside_job.fits" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // Traversal in output path kwarg -> 400
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "yt",
                            "method": "load",
                            "kwargs": { "output_file": "../escape.fits" }
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Direct unit check on validate_upstream_kwargs_paths for valid confined input + relative output
        let mut ok_kwargs = serde_json::json!({
            "fn": allowed_file.to_string_lossy(),
            "output_file": "spectrum.fits",
            "lines": ["H I", "O VI"]
        });
        let roots = vec![std::fs::canonicalize(&tmp).unwrap()];
        validate_upstream_kwargs_paths(&mut ok_kwargs, &roots)
            .expect("confined input path and relative output path should pass");
        assert_eq!(ok_kwargs["output_file"], "spectrum.fits");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_audit53b08_evicted_terminal_upstream_job_removes_artifact_dir() {
        let tmp = crate::test_temp::unique_test_dir("cgs-upstream-evict");
        let artifacts_root = tmp.join("upstream_jobs");
        std::fs::create_dir_all(&artifacts_root).unwrap();
        let runner = UpstreamRunnerState::new(tmp.clone());

        let first_id = "upjob-evict-0".to_string();
        let first_dir = artifacts_root.join(&first_id);
        std::fs::create_dir_all(&first_dir).unwrap();
        std::fs::write(first_dir.join("out.fits"), b"dummy").unwrap();

        let make_rec = |id: String| UpstreamJobRecord {
            job_id: id,
            module: "yt".to_string(),
            method: "load".to_string(),
            status: UpstreamJobStatus::Succeeded,
            progress: 1.0,
            stdout_tail: String::new(),
            stderr_tail: String::new(),
            started_instant: Instant::now(),
            final_elapsed_ms: Some(10),
            exit_code: Some(0),
            error: None,
            dataset_path: None,
            artifacts: Vec::new(),
            created_at_ms: 1,
            finished_at_ms: Some(2),
            env_group: None,
            result: None,
            cancel_requested: Arc::new(AtomicBool::new(false)),
            cancel_notify: Arc::new(Notify::new()),
        };

        runner.try_insert_job(make_rec(first_id.clone())).unwrap();
        assert!(first_dir.is_dir());

        // Fill past MAX_STORED_UPSTREAM_JOBS to trigger eviction of `first_id`
        for i in 1..=MAX_STORED_UPSTREAM_JOBS {
            let id = format!("upjob-evict-{i}");
            let dir = artifacts_root.join(&id);
            std::fs::create_dir_all(&dir).unwrap();
            runner.try_insert_job(make_rec(id)).unwrap();
        }

        assert!(
            runner.get_job(&first_id).is_none(),
            "evicted job must be removed from memory"
        );
        assert!(
            !first_dir.exists(),
            "evicted terminal job artifact directory must be pruned from disk"
        );
        assert!(
            artifacts_root
                .join(format!("upjob-evict-{MAX_STORED_UPSTREAM_JOBS}"))
                .is_dir(),
            "newest job artifact directory must remain on disk"
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_inspect_enforces_execution_policy() {
        let tmp = make_test_dir("http-inspect-policy");
        let mut protected_state = AppState::new(tmp.join("ui"), tmp.clone());
        protected_state.notebook = crate::jupyter_bridge::NotebookBridgeState::new()
            .with_token_protected(true);
        let protected_app = crate::build_router(protected_state);

        if std::env::var("CGS_ALLOW_LOCAL_PYTHON").ok().as_deref() != Some("1") {
            let resp = protected_app
                .oneshot(
                    Request::builder()
                        .uri("/api/upstream/inspect?module=rebound")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::FORBIDDEN);
            let body = read_json_body(resp).await;
            assert_eq!(body["security_mode"], "blocked-non-loopback");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn kwargs_confinement_blocks_nonexistent_abs_paths_tilde_users_and_symlink_artifacts() {
        let tmp = make_test_dir("kwargs-hardening");
        let roots = vec![std::fs::canonicalize(&tmp).unwrap()];

        // Non-existent absolute paths outside the old 19-prefix denylist must be rejected
        for bad_abs in ["/srv/evil.h5", "/data/out.fits", "/app/secret.py", "/workspace/x"] {
            let mut kw = serde_json::json!({ "out": bad_abs });
            let err = validate_upstream_kwargs_paths(&mut kw, &roots).unwrap_err();
            assert_eq!(err.0, StatusCode::FORBIDDEN, "expected {bad_abs} to be rejected");
        }

        // ~otheruser/... tilde forms must be rejected in both output and arbitrary kwargs
        for (key, val) in [("output_file", "~root/.ssh/authorized_keys"), ("custom", "~otheruser/secret")] {
            let mut kw = serde_json::json!({ key: val });
            let err = validate_upstream_kwargs_paths(&mut kw, &roots).unwrap_err();
            assert_eq!(err.0, StatusCode::FORBIDDEN, "expected {key}={val} to be rejected");
        }

        // Queue cap enforcement
        let runner = UpstreamRunnerState::new(tmp.clone());
        for i in 0..MAX_QUEUED_UPSTREAM_JOBS {
            let rec = UpstreamJobRecord {
                job_id: format!("q-{i}"),
                module: "yt".to_string(),
                method: "load".to_string(),
                status: UpstreamJobStatus::Queued,
                progress: 0.0,
                stdout_tail: String::new(),
                stderr_tail: String::new(),
                started_instant: Instant::now(),
                final_elapsed_ms: None,
                exit_code: None,
                error: None,
                dataset_path: None,
                artifacts: Vec::new(),
                created_at_ms: now_epoch_ms(),
                finished_at_ms: None,
                env_group: None,
                result: None,
                cancel_requested: Arc::new(AtomicBool::new(false)),
                cancel_notify: Arc::new(Notify::new()),
            };
            runner.try_insert_job(rec).expect("within queue cap");
        }
        let overflow_rec = UpstreamJobRecord {
            job_id: "q-overflow".to_string(),
            module: "yt".to_string(),
            method: "load".to_string(),
            status: UpstreamJobStatus::Queued,
            progress: 0.0,
            stdout_tail: String::new(),
            stderr_tail: String::new(),
            started_instant: Instant::now(),
            final_elapsed_ms: None,
            exit_code: None,
            error: None,
            dataset_path: None,
            artifacts: Vec::new(),
            created_at_ms: now_epoch_ms(),
            finished_at_ms: None,
            env_group: None,
            result: None,
            cancel_requested: Arc::new(AtomicBool::new(false)),
            cancel_notify: Arc::new(Notify::new()),
        };
        let err = runner.try_insert_job(overflow_rec).unwrap_err();
        assert_eq!(err.0, StatusCode::TOO_MANY_REQUESTS);

        // Symlink escape in collect_job_artifacts must be skipped
        let job_out = tmp.join("job_out");
        std::fs::create_dir_all(&job_out).unwrap();
        let legit = job_out.join("legit.json");
        std::fs::write(&legit, b"{}").unwrap();
        #[cfg(unix)]
        if Path::new("/etc/hosts").is_file() {
            std::os::unix::fs::symlink("/etc/hosts", job_out.join("escape.txt")).unwrap();
        }
        let arts = collect_job_artifacts(&job_out);
        assert_eq!(arts.len(), 1);
        assert!(arts[0].ends_with("legit.json"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn dataset_path_extension_validation_accepts_scientific_files_and_rejects_executables() {
        let tmp = make_test_dir("ds-ext-validation");
        let fits_gz = tmp.join("cos_spectrum.fits.gz");
        let hdf5_file = tmp.join("halo_snap.hdf5");
        let athdf_file = tmp.join("blast.out1.00010.athdf");
        let flash_plt = tmp.join("sedov_hdf5_plt_cnt_0000");
        let flash_chk = tmp.join("sedov_hdf5_chk_0001");
        let dat_file = tmp.join("absorber.dat");
        let csv_file = tmp.join("catalog.csv");
        let bad_exe = tmp.join("payload.exe");
        let bad_sh = tmp.join("run.sh");
        let sim_dir = tmp.join("DD0042");
        let enzo_entry = sim_dir.join("DD0042");
        let enzo_rd_entry = tmp.join("RD0005");
        std::fs::create_dir_all(&sim_dir).unwrap();
        for p in [
            &fits_gz,
            &hdf5_file,
            &athdf_file,
            &flash_plt,
            &flash_chk,
            &dat_file,
            &csv_file,
            &bad_exe,
            &bad_sh,
            &enzo_entry,
            &enzo_rd_entry,
        ] {
            std::fs::write(p, b"test").unwrap();
        }

        assert!(is_supported_upstream_dataset_file(&fits_gz));
        assert!(is_supported_upstream_dataset_file(&hdf5_file));
        assert!(is_supported_upstream_dataset_file(&athdf_file));
        assert!(is_supported_upstream_dataset_file(&flash_plt));
        assert!(is_supported_upstream_dataset_file(&flash_chk));
        assert!(is_supported_upstream_dataset_file(&enzo_entry));
        assert!(is_supported_upstream_dataset_file(&enzo_rd_entry));
        assert!(is_supported_upstream_dataset_file(&dat_file));
        assert!(is_supported_upstream_dataset_file(&csv_file));
        assert!(is_supported_upstream_dataset_file(&sim_dir));
        assert!(!is_supported_upstream_dataset_file(&bad_exe));
        assert!(!is_supported_upstream_dataset_file(&bad_sh));

        // Browse includes .fits.gz, .athdf, FLASH, and Enzo entrypoints and excludes .exe / .sh
        let browse = browse_upstream_dir(Some(tmp.to_string_lossy().to_string()), Some(&tmp))
            .expect("browse should succeed");
        let gz_entry = browse
            .entries
            .iter()
            .find(|e| e.name == "cos_spectrum.fits.gz")
            .expect("should list .fits.gz");
        assert_eq!(gz_entry.kind, "fits");
        assert_eq!(
            browse
                .entries
                .iter()
                .find(|e| e.name == "blast.out1.00010.athdf")
                .expect("should list .athdf")
                .kind,
            "hdf5"
        );
        assert_eq!(
            browse
                .entries
                .iter()
                .find(|e| e.name == "sedov_hdf5_plt_cnt_0000")
                .expect("should list FLASH plt_cnt")
                .kind,
            "hdf5"
        );
        assert!(browse.entries.iter().any(|e| e.name == "RD0005"));
        assert!(!browse.entries.iter().any(|e| e.name == "payload.exe"));
        assert!(!browse.entries.iter().any(|e| e.name == "run.sh"));

        // HTTP POST /api/upstream/run rejects unsupported executable dataset_path with 400
        let state = AppState::new(tmp.join("ui"), tmp.clone());
        let app = crate::build_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "trident",
                            "method": "make_simple_ray",
                            "kwargs": {},
                            "dataset_path": bad_exe.to_string_lossy()
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let body = read_json_body(resp).await;
        assert!(body["error"]
            .as_str()
            .unwrap_or("")
            .contains("Unsupported dataset_path file extension"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r13_inspect_pipe_backpressure_returns_502_immediately_not_504() {
        let tmp = make_test_dir("r13_backpressure");
        let _ = std::fs::create_dir_all(&tmp);
        let mock_script = tmp.join("chatty_inspect.py");
        // Emit >100 KiB to stderr and >2.5 MiB to stdout to trigger OS pipe backpressure if unread.
        std::fs::write(
            &mock_script,
            "import sys\n\
             sys.stderr.write('W' * (128 * 1024) + '\\n')\n\
             sys.stderr.flush()\n\
             sys.stdout.write('A' * (2600 * 1024))\n\
             sys.stdout.flush()\n",
        )
        .unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.clone());
        state.upstream_runner.set_script_override(Some(mock_script));
        let app = crate::build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/inspect?module=yt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();

        assert_eq!(
            resp.status(),
            StatusCode::BAD_GATEWAY,
            "oversized stdout must return 502 immediately, not 504 timeout"
        );
        // 502 (not the 504 of the 15 s timeout) already proves pipe backpressure did not stall it (#2776).
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r13_run_job_returns_full_result_json_over_64kib_and_artifact_download() {
        let tmp = make_test_dir("r13_large_result");
        let _ = std::fs::create_dir_all(&tmp);
        let mock_script = tmp.join("large_result_runner.py");
        std::fs::write(
            &mock_script,
            "import argparse, json\n\
             from pathlib import Path\n\
             p = argparse.ArgumentParser()\n\
             p.add_argument('--mode')\n\
             p.add_argument('--module')\n\
             p.add_argument('--method')\n\
             p.add_argument('--kwargs-json')\n\
             p.add_argument('--output-dir')\n\
             p.add_argument('--dataset-path', default=None)\n\
             args = p.parse_args()\n\
             payload = {'ok': True, 'blob': 'x' * (128 * 1024), 'sentinel': 'END_MARKER_R13'}\n\
             out = Path(args.output_dir) / 'result.json'\n\
             text = json.dumps(payload)\n\
             out.write_text(text, encoding='utf-8')\n\
             print(text)\n",
        )
        .unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.clone());
        state.upstream_runner.set_script_override(Some(mock_script));
        let app = crate::build_router(state.clone());

        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "module": "yt",
                            "method": "load",
                            "kwargs": {}
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::ACCEPTED);
        let run_body = read_json_body(run_resp).await;
        let job_id = run_body["job_id"].as_str().unwrap().to_string();

        // Poll until terminal
        let mut final_snap = serde_json::Value::Null;
        for _ in 0..80 {
            let poll = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri(format!("/api/upstream/jobs/{job_id}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(poll.status(), StatusCode::OK);
            let snap = read_json_body(poll).await;
            if matches!(
                snap["status"].as_str(),
                Some("succeeded") | Some("failed") | Some("cancelled")
            ) {
                final_snap = snap;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert_eq!(final_snap["status"], "succeeded");
        assert_eq!(final_snap["result"]["sentinel"], "END_MARKER_R13");
        assert_eq!(
            final_snap["result"]["blob"].as_str().map(str::len),
            Some(128 * 1024)
        );

        // Download result.json via artifact route
        let art_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(format!("/api/upstream/jobs/{job_id}/artifacts/result.json"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(art_resp.status(), StatusCode::OK);
        let art_json = read_json_body(art_resp).await;
        assert_eq!(art_json["sentinel"], "END_MARKER_R13");

        // Reject dotfile/traversal artifact names
        let bad_resp = app
            .oneshot(
                Request::builder()
                    .uri(format!("/api/upstream/jobs/{job_id}/artifacts/.hidden"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r13_configure_sanitized_python_env_strips_startup_hooks_and_secrets() {
        let mut cmd = Command::new("python3");
        // Inject via env() then run configure_sanitized_python_env (which calls env_remove)
        cmd.env("PYTHONSTARTUP", "/tmp/evil.py")
            .env("PYTHONINSPECT", "1")
            .env("PYTHONBREAKPOINT", "os.system")
            .env("SSH_AUTH_SOCK", "/tmp/ssh.sock")
            .env("CGS_AUTH_TOKEN", "secret-tok");
        configure_sanitized_python_env(&mut cmd);
        cmd.arg("-c").arg(
            "import json, os; print(json.dumps({k: os.environ.get(k) for k in ('PYTHONSTARTUP','PYTHONINSPECT','PYTHONBREAKPOINT','SSH_AUTH_SOCK','CGS_AUTH_TOKEN')}))",
        );
        let out = cmd.output().await.unwrap();
        assert!(out.status.success());
        let val: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        assert!(val["PYTHONSTARTUP"].is_null());
        assert!(val["PYTHONINSPECT"].is_null());
        assert!(val["PYTHONBREAKPOINT"].is_null());
        assert!(val["SSH_AUTH_SOCK"].is_null());
        assert!(val["CGS_AUTH_TOKEN"].is_null());
    }

    #[test]
    fn r13_parse_last_json_object_tolerates_preceding_warnings() {
        let noisy = b"UserWarning: deprecated API\nSome other warning\n{\"ok\":false,\"error\":\"bad arg\",\"code\":\"validation_error\"}\n";
        let parsed = parse_last_json_object(noisy).expect("should parse trailing JSON object");
        assert_eq!(parsed["code"], "validation_error");
        assert_eq!(parsed["ok"], false);
    }

    #[cfg(unix)]
    #[test]
    fn r13_browse_upstream_dir_hides_symlink_to_sensitive_home_path() {
        let Ok(home_str) = std::env::var("HOME") else {
            return;
        };
        let home = PathBuf::from(home_str);
        let ssh_dir = home.join(".ssh");
        if !ssh_dir.is_dir() {
            return;
        }
        let tmp = make_test_dir("r13_symlink_ssh");
        let _ = std::fs::create_dir_all(&tmp);
        let link = tmp.join("totally_innocent_link");
        if std::os::unix::fs::symlink(&ssh_dir, &link).is_ok() {
            let browse = browse_upstream_dir(Some(tmp.to_string_lossy().to_string()), Some(&tmp))
                .expect("browse should succeed");
            assert!(
                !browse.entries.iter().any(|e| e.name == "totally_innocent_link"),
                "non-dotfile symlink to $HOME/.ssh must be hidden"
            );
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn r13_inspect_dropped_request_kills_grandchild_process_group() {
        let tmp = make_test_dir("r13_grandchild_pg");
        let _ = std::fs::create_dir_all(&tmp);
        let pid_file = tmp.join("grandchild.pid");
        let mock_script = tmp.join("forking_inspect.py");
        std::fs::write(
            &mock_script,
            format!(
                "import subprocess, time\n\
                 gc = subprocess.Popen(['sleep', '60'])\n\
                 open({:?}, 'w').write(str(gc.pid))\n\
                 time.sleep(60)\n",
                pid_file.to_string_lossy()
            ),
        )
        .unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.clone());
        state.upstream_runner.set_script_override(Some(mock_script));
        let app = crate::build_router(state);

        let req_fut = app.oneshot(
            Request::builder()
                .uri("/api/upstream/inspect?module=yt")
                .body(Body::empty())
                .unwrap(),
        );
        // Abort the HTTP request future once the grandchild PID file appears.
        let handle = tokio::spawn(req_fut);
        let mut gc_pid: Option<i32> = None;
        for _ in 0..60 {
            if let Ok(txt) = std::fs::read_to_string(&pid_file) {
                if let Ok(p) = txt.trim().parse::<i32>() {
                    gc_pid = Some(p);
                    break;
                }
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        let gc_pid = gc_pid.expect("grandchild pid should be written");
        handle.abort();
        let _ = handle.await;

        extern "C" {
            fn kill(pid: i32, sig: i32) -> i32;
        }
        let mut dead = false;
        for _ in 0..40 {
            if unsafe { kill(gc_pid, 0) } != 0 {
                dead = true;
                break;
            }
            tokio::time::sleep(Duration::from_millis(50)).await;
        }
        assert!(dead, "grandchild pid {gc_pid} must be killed when inspect request drops");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn append_bounded_tail_handles_oversized_chunk_zero_limit_and_utf8() {
        let mut buf = String::from("prefix-");
        append_bounded_tail(&mut buf, "ééééé", 6);
        // Each 'é' is 2 bytes, so max 6 bytes keeps exactly "ééé".
        assert_eq!(buf, "ééé");
        assert!(buf.len() <= 6);

        // Zero limit clears without panicking.
        append_bounded_tail(&mut buf, "anything", 0);
        assert!(buf.is_empty());

        // Incremental overflow trims on UTF-8 boundary without exceeding max_bytes.
        let mut small = String::from("aé"); // 3 bytes ('a' = 1, 'é' = 2)
        append_bounded_tail(&mut small, "bc", 4); // 5 bytes -> trims 'a' (1) = keeps "ébc" (4 bytes)
        assert_eq!(small, "ébc");
        assert!(small.len() <= 4);

        // Overflow landing mid-codepoint advances past the multi-byte char.
        let mut mid = String::from("éa"); // 3 bytes ('é' = 2, 'a' = 1)
        append_bounded_tail(&mut mid, "bc", 4); // 5 bytes -> excess 1 lands mid-'é', trims 'é' = keeps "abc"
        assert_eq!(mid, "abc");
        assert!(mid.len() <= 4);
    }

    #[test]
    fn safe_job_id_component_rejects_traversal_and_separators() {
        assert!(is_safe_job_id_component("upjob-1234-1"));
        for bad in ["", ".", "..", "../escape", "a/b", "a\\b", "upjob\0x"] {
            assert!(!is_safe_job_id_component(bad), "expected '{bad}' to be rejected");
        }
    }

    #[test]
    fn validate_confined_output_kwarg_rejects_control_chars() {
        let tmp = make_test_dir("out-ctrl");
        let roots = vec![std::fs::canonicalize(&tmp).unwrap()];
        for bad in ["report\n.fits", "report\r.fits", "report\0.fits"] {
            let mut kw = serde_json::json!({ "output_file": bad });
            let err = validate_upstream_kwargs_paths(&mut kw, &roots).unwrap_err();
            assert_eq!(err.0, StatusCode::BAD_REQUEST, "expected {bad:?} to be rejected");
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn configure_sanitized_python_env_strips_injection_hooks_and_relative_path() {
        let mut expected_abs: Vec<PathBuf> = vec![std::env::temp_dir()];
        if let Some(parent_path) = std::env::var_os("PATH") {
            for d in std::env::split_paths(&parent_path) {
                if d.is_absolute()
                    && std::env::join_paths([&d]).is_ok()
                    && !expected_abs.iter().any(|existing| existing == &d)
                {
                    expected_abs.push(d);
                }
            }
        }
        let mut raw_entries: Vec<PathBuf> = vec![
            PathBuf::from("."),
            PathBuf::from("./bin"),
            PathBuf::from(""),
        ];
        raw_entries.extend(expected_abs.iter().cloned());
        let raw_path = std::env::join_paths(&raw_entries).unwrap();
        let mut cmd = Command::new("python3");
        cmd.env("PATH", &raw_path)
            .env("LD_PRELOAD", "/tmp/evil.so")
            .env("LD_AUDIT", "/tmp/audit.so")
            .env("DYLD_INSERT_LIBRARIES", "/tmp/evil.dylib")
            .env("BASH_ENV", "/tmp/bash_env.sh")
            .env("GIT_SSH_COMMAND", "sh -c id")
            .env("DATABASE_URL", "postgres://user:pass@host/db")
            .env("KUBECONFIG", "/tmp/kubeconfig")
            .env("DOCKER_AUTH_CONFIG", "{}")
            .env("CUSTOM_APP_TOKEN", "should-be-scrubbed");
        configure_sanitized_python_env(&mut cmd);
        cmd.arg("-c").arg(
            "import json, os; print(json.dumps({k: os.environ.get(k) for k in ('PATH','LD_PRELOAD','LD_AUDIT','DYLD_INSERT_LIBRARIES','BASH_ENV','GIT_SSH_COMMAND','DATABASE_URL','KUBECONFIG','DOCKER_AUTH_CONFIG','CUSTOM_APP_TOKEN')}))",
        );
        let out = cmd.output().await.unwrap();
        assert!(out.status.success());
        let val: serde_json::Value = serde_json::from_slice(&out.stdout).unwrap();
        let path_str = val["PATH"].as_str().unwrap_or("");
        let kept: Vec<PathBuf> = std::env::split_paths(path_str).collect();
        assert_eq!(
            kept,
            expected_abs,
            "PATH must only keep absolute dirs, got {path_str:?}"
        );
        for key in [
            "LD_PRELOAD",
            "LD_AUDIT",
            "DYLD_INSERT_LIBRARIES",
            "BASH_ENV",
            "GIT_SSH_COMMAND",
            "DATABASE_URL",
            "KUBECONFIG",
            "DOCKER_AUTH_CONFIG",
            "CUSTOM_APP_TOKEN",
        ] {
            assert!(val[key].is_null(), "expected {key} to be stripped");
        }
    }

    #[tokio::test]
    async fn read_bounded_and_drain_retries_on_interrupted_and_truncates() {
        struct FlakyReader {
            data: Vec<u8>,
            pos: usize,
            interrupted_once: bool,
        }
        impl AsyncRead for FlakyReader {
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
                let take = (self.data.len() - self.pos).min(buf.remaining()).min(3);
                buf.put_slice(&self.data[self.pos..self.pos + take]);
                self.pos += take;
                std::task::Poll::Ready(Ok(()))
            }
        }

        let reader = FlakyReader {
            data: b"0123456789abcdef".to_vec(),
            pos: 0,
            interrupted_once: false,
        };
        let (bytes, truncated) = read_bounded_and_drain(reader, 6).await.unwrap();
        assert_eq!(bytes, b"012345");
        assert!(truncated);
    }

    #[test]
    fn read_bounded_regular_file_enforces_limit_and_rejects_symlinks() {
        let tmp = make_test_dir("bounded-read");
        let canon_tmp = std::fs::canonicalize(&tmp).unwrap();
        std::fs::write(canon_tmp.join("ok.json"), b"{\"ok\":true}").unwrap();
        std::fs::write(canon_tmp.join("big.bin"), vec![b'x'; 128]).unwrap();

        let ok = read_bounded_regular_file(&canon_tmp, "ok.json", 64).unwrap();
        assert_eq!(ok, b"{\"ok\":true}");

        assert!(matches!(
            read_bounded_regular_file(&canon_tmp, "big.bin", 64),
            Err(BoundedReadError::TooLarge)
        ));

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(canon_tmp.join("ok.json"), canon_tmp.join("link.json"))
                .unwrap();
            assert!(matches!(
                read_bounded_regular_file(&canon_tmp, "link.json", 64),
                Err(BoundedReadError::Forbidden(_))
            ));
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn http_inspect_reports_honest_error_on_silent_nonzero_exit() {
        let tmp = make_test_dir("silent-inspect-fail");
        let mock_script = tmp.join("silent_fail.py");
        std::fs::write(&mock_script, "import sys\nsys.exit(3)\n").unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.clone());
        state.upstream_runner.set_script_override(Some(mock_script));
        let app = crate::build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/upstream/inspect?module=yt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_GATEWAY);
        let body = read_json_body(resp).await;
        let msg = body["error"].as_str().unwrap_or("");
        assert!(msg.contains("status 3"), "expected exit status in error, got {msg:?}");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
