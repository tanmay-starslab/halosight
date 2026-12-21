//! Phase A4: HPC / Slurm Cluster Orchestrator API for HaloSight (`cgs-server`).
//!
//! Provides five hardened HTTP endpoints:
//! - `GET  /api/cluster/status`: probes Slurm binaries (`squeue`, `sinfo`, `sacct`, `sbatch`, `scancel`),
//!   host CPU/RAM/hostname, deduplicated partition summary, active user jobs, and recent
//!   completed/failed `sacct` job history (gracefully returning `slurm_available: false` on
//!   non-HPC workstations/CI).
//! - `POST /api/cluster/sbatch/preview`: generates a validated, reproducible `sbatch` script for
//!   heavy astrophysics toolkits (`yt`, `cloudy`, `rascas`, `powderday`, `prospector`, `voigtfit`,
//!   `agama`, `trident`, or `custom_python`) with strict anti-injection validation (`--qos`,
//!   `--chdir`, `--ntasks-per-node`, module load, and conda/mamba environment activation).
//! - `POST /api/cluster/sbatch/submit`: gated behind explicit `confirm: true`, writes the
//!   validated script into a confined workspace job directory, and submits via argv-only `sbatch`.
//! - `POST /api/cluster/jobs/{id}/cancel`: cancels an active Slurm job via argv-only `scancel`.
//! - `GET  /api/cluster/jobs/{id}/logs`: bounded safe tail of job stdout/stderr logs.

use crate::{security, AppState};
use axum::{
    extract::{Path as AxumPath, Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::io::{Read, Seek, SeekFrom, Write};
use std::path::{Path, PathBuf};
use std::pin::Pin;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use sysinfo::System;

const MAX_JOBS_RETURNED: usize = 256;
const MAX_PARTITIONS_RETURNED: usize = 64;
const MAX_EXTRA_ARGS: usize = 16;
const MAX_EXTRA_ARG_LEN: usize = 128;
const MAX_MODULES: usize = 16;
const MAX_MODULE_LEN: usize = 64;
const MAX_PYTHON_CMD_LEN: usize = 512;
const DEFAULT_TAIL_LINES: usize = 200;
const MAX_TAIL_LINES: usize = 1000;
const DEFAULT_LOG_MAX_BYTES: usize = 64 * 1024;
const MAX_LOG_MAX_BYTES: usize = 256 * 1024;
const SLURM_QUERY_TIMEOUT: Duration = Duration::from_secs(5);
const SLURM_SUBMIT_TIMEOUT: Duration = Duration::from_secs(10);

static SCRIPT_SUBMIT_SEQ: AtomicU64 = AtomicU64::new(1);

pub const SUPPORTED_TOOLKITS: &[&str] = &[
    "yt",
    "cloudy",
    "rascas",
    "powderday",
    "prospector",
    "voigtfit",
    "agama",
    "trident",
    "custom_python",
];

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq, Default)]
pub struct SlurmBinariesStatus {
    pub squeue: bool,
    pub sinfo: bool,
    pub sacct: bool,
    pub sbatch: bool,
    #[serde(default)]
    pub scancel: bool,
}

impl SlurmBinariesStatus {
    pub fn any_available(&self) -> bool {
        self.squeue || self.sinfo || self.sacct || self.sbatch || self.scancel
    }
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlurmPartitionInfo {
    pub name: String,
    #[serde(default)]
    pub is_default: bool,
    pub availability: String,
    pub timelimit: String,
    pub nodes: u32,
    #[serde(default)]
    pub idle_nodes: u32,
    pub state: String,
    pub cpus_per_node: String,
    pub memory_mb: String,
    pub gres: String,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlurmJobInfo {
    pub job_id: String,
    pub name: String,
    pub partition: String,
    pub state: String,
    pub elapsed: String,
    pub timelimit: String,
    pub nodes: u32,
    pub cpus: u32,
    pub nodelist_or_reason: String,
    pub log_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SlurmRecentJobInfo {
    pub job_id: String,
    pub name: String,
    pub partition: String,
    pub state: String,
    pub exit_code: String,
    pub elapsed: String,
    pub log_available: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterStatusResponse {
    pub slurm_available: bool,
    pub binaries: SlurmBinariesStatus,
    pub hostname: String,
    pub cpu_cores: usize,
    pub ram_total_mb: u64,
    pub ram_available_mb: u64,
    pub workspace_jobs_dir: String,
    pub partitions: Vec<SlurmPartitionInfo>,
    pub active_jobs: Vec<SlurmJobInfo>,
    #[serde(default)]
    pub recent_jobs: Vec<SlurmRecentJobInfo>,
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Deserialize, Serialize, Default)]
pub struct SbatchPreviewRequest {
    pub toolkit: String,
    #[serde(default)]
    pub job_name: Option<String>,
    #[serde(default)]
    pub partition: Option<String>,
    #[serde(default)]
    pub account: Option<String>,
    #[serde(default)]
    pub qos: Option<String>,
    #[serde(default)]
    pub nodes: Option<u32>,
    #[serde(default)]
    pub ntasks_per_node: Option<u32>,
    #[serde(default)]
    pub cpus_per_task: Option<u32>,
    #[serde(default)]
    pub mem_gb: Option<u32>,
    #[serde(default)]
    pub gpus: Option<u32>,
    #[serde(default)]
    pub gpu_type: Option<String>,
    #[serde(default)]
    pub walltime: Option<String>,
    #[serde(default)]
    pub output_dir: Option<String>,
    #[serde(default)]
    pub working_dir: Option<String>,
    #[serde(default)]
    pub input_path: Option<String>,
    #[serde(default)]
    pub modules: Option<Vec<String>>,
    #[serde(default)]
    pub conda_env: Option<String>,
    #[serde(default)]
    pub extra_args: Option<Vec<String>>,
    #[serde(default)]
    pub python_command: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SbatchPreviewResponse {
    pub toolkit: String,
    pub job_name: String,
    pub partition: String,
    #[serde(default)]
    pub qos: Option<String>,
    pub nodes: u32,
    #[serde(default = "default_ntasks_per_node")]
    pub ntasks_per_node: u32,
    pub cpus_per_task: u32,
    pub mem_gb: u32,
    pub gpus: u32,
    pub walltime: String,
    pub output_dir: String,
    #[serde(default)]
    pub working_dir: String,
    pub script_filename: String,
    pub script: String,
    pub estimated_command: String,
    pub warnings: Vec<String>,
}

fn default_ntasks_per_node() -> u32 {
    1
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct SbatchSubmitRequest {
    #[serde(flatten)]
    pub spec: SbatchPreviewRequest,
    #[serde(default)]
    pub confirm: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SbatchSubmitResponse {
    pub job_id: String,
    pub job_name: String,
    pub toolkit: String,
    pub script_path: String,
    pub log_path: String,
    pub err_path: String,
    pub script: String,
}

#[derive(Debug, Clone, Deserialize, Default)]
pub struct JobLogsQuery {
    #[serde(default)]
    pub tail_lines: Option<usize>,
    #[serde(default)]
    pub max_bytes: Option<usize>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct JobLogsResponse {
    pub job_id: String,
    pub stdout_path: Option<String>,
    pub stderr_path: Option<String>,
    pub stdout: String,
    pub stderr: String,
    pub stdout_truncated: bool,
    pub stderr_truncated: bool,
    pub tail_lines: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SubmittedJobRecord {
    pub job_id: String,
    pub job_name: String,
    pub toolkit: String,
    pub script_path: PathBuf,
    pub log_path: PathBuf,
    pub err_path: PathBuf,
    pub submitted_at_ms: u64,
}

pub type BoxFuture<'a, T> = Pin<Box<dyn Future<Output = T> + Send + 'a>>;

/// Abstraction over host Slurm CLI tools so HTTP contract tests can exercise both
/// offline (non-Slurm) fallbacks and simulated HPC cluster responses deterministically.
pub trait SlurmBackend: Send + Sync {
    fn probe_binaries(&self) -> SlurmBinariesStatus;
    fn query_squeue(&self) -> BoxFuture<'_, Result<String, String>>;
    fn query_sinfo(&self) -> BoxFuture<'_, Result<String, String>>;
    fn query_sacct(&self, _job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move { Err("sacct query not supported by backend".to_string()) })
    }
    fn query_sacct_recent(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move { Err("sacct recent query not supported by backend".to_string()) })
    }
    fn submit_sbatch(&self, script_path: &Path) -> BoxFuture<'_, Result<String, String>>;
    fn cancel_job(&self, _job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move { Err("scancel not supported by backend".to_string()) })
    }
}

#[derive(Debug, Default)]
pub struct SystemSlurmBackend;

fn find_executable_in_path(name: &str) -> Option<PathBuf> {
    let path_var = std::env::var_os("PATH")?;
    for dir in std::env::split_paths(&path_var) {
        let candidate = dir.join(name);
        if candidate.is_file() {
            #[cfg(unix)]
            {
                use std::os::unix::fs::PermissionsExt;
                if let Ok(meta) = std::fs::metadata(&candidate) {
                    if meta.permissions().mode() & 0o111 != 0 {
                        return Some(candidate);
                    }
                }
            }
            #[cfg(not(unix))]
            {
                return Some(candidate);
            }
        }
    }
    None
}

/// Maximum stdout bytes buffered from a Slurm CLI query (`squeue`/`sinfo`/`sacct`/`sbatch`).
pub const MAX_SLURM_STDOUT_BYTES: usize = 2 * 1024 * 1024;
/// Maximum stderr bytes buffered from a Slurm CLI query.
pub const MAX_SLURM_STDERR_BYTES: usize = 256 * 1024;
/// Maximum submitted job metadata records retained in memory and on disk (FIFO eviction).
pub const MAX_SUBMITTED_SLURM_JOBS: usize = 256;

async fn run_argv_command(
    program: PathBuf,
    args: &[&str],
    timeout: Duration,
) -> Result<String, String> {
    let prog_label = security::sanitized_path_label(&program);
    let output = crate::pyneb_toolkit_api::run_bounded_command(
        &program,
        args,
        timeout,
        MAX_SLURM_STDOUT_BYTES,
        MAX_SLURM_STDERR_BYTES,
    )
    .await
    .map_err(|err| match err {
        crate::pyneb_toolkit_api::BoundedCommandError::Timeout => {
            format!("{prog_label} timed out after {}s", timeout.as_secs())
        }
        crate::pyneb_toolkit_api::BoundedCommandError::Spawn(e) => {
            format!("Failed to execute {prog_label}: {e}")
        }
        crate::pyneb_toolkit_api::BoundedCommandError::Io(e) => {
            format!("I/O error executing {prog_label}: {e}")
        }
    })?;

    if output.stdout_truncated {
        return Err(format!(
            "{prog_label} output exceeded bounded memory cap ({MAX_SLURM_STDOUT_BYTES} bytes stdout / {MAX_SLURM_STDERR_BYTES} bytes stderr)"
        ));
    }

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr).trim().to_string();
        let detail = if stderr.is_empty() {
            format!("exit status {}", output.status)
        } else {
            stderr
        };
        return Err(detail);
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

impl SlurmBackend for SystemSlurmBackend {
    fn probe_binaries(&self) -> SlurmBinariesStatus {
        SlurmBinariesStatus {
            squeue: find_executable_in_path("squeue").is_some(),
            sinfo: find_executable_in_path("sinfo").is_some(),
            sacct: find_executable_in_path("sacct").is_some(),
            sbatch: find_executable_in_path("sbatch").is_some(),
            scancel: find_executable_in_path("scancel").is_some(),
        }
    }

    fn query_squeue(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move {
            let Some(bin) = find_executable_in_path("squeue") else {
                return Err("squeue binary not found".to_string());
            };
            run_argv_command(
                bin,
                &["--me", "-h", "-o", "%i|%j|%P|%T|%M|%l|%D|%C|%R"],
                SLURM_QUERY_TIMEOUT,
            )
            .await
        })
    }

    fn query_sinfo(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move {
            let Some(bin) = find_executable_in_path("sinfo") else {
                return Err("sinfo binary not found".to_string());
            };
            run_argv_command(
                bin,
                &["-h", "-o", "%P|%a|%l|%D|%t|%c|%m|%G"],
                SLURM_QUERY_TIMEOUT,
            )
            .await
        })
    }

    fn query_sacct(&self, job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        let job_id = job_id.to_string();
        Box::pin(async move {
            let job_id = validate_job_id(&job_id)?;
            let Some(bin) = find_executable_in_path("sacct") else {
                return Err("sacct binary not found".to_string());
            };
            run_argv_command(
                bin,
                &[
                    "-j",
                    &job_id,
                    "-X",
                    "-n",
                    "-P",
                    "-o",
                    "JobID,State,ExitCode",
                ],
                SLURM_QUERY_TIMEOUT,
            )
            .await
        })
    }

    fn query_sacct_recent(&self) -> BoxFuture<'_, Result<String, String>> {
        Box::pin(async move {
            let Some(bin) = find_executable_in_path("sacct") else {
                return Err("sacct binary not found".to_string());
            };
            run_argv_command(
                bin,
                &[
                    "-X",
                    "-n",
                    "-P",
                    "-o",
                    "JobID,JobName,Partition,State,ExitCode,Elapsed",
                    "--starttime=now-24hours",
                ],
                SLURM_QUERY_TIMEOUT,
            )
            .await
        })
    }

    fn submit_sbatch(&self, script_path: &Path) -> BoxFuture<'_, Result<String, String>> {
        let script = script_path.to_path_buf();
        Box::pin(async move {
            let script_str = script
                .to_str()
                .ok_or_else(|| "Script path is not valid UTF-8".to_string())?;
            if script_str.trim().is_empty()
                || script_str.trim_start().starts_with('-')
                || has_disallowed_raw_char(script_str)
            {
                return Err("Invalid sbatch script path".to_string());
            }
            let Some(bin) = find_executable_in_path("sbatch") else {
                return Err("sbatch binary not found".to_string());
            };
            run_argv_command(bin, &["--parsable", script_str], SLURM_SUBMIT_TIMEOUT).await
        })
    }

    fn cancel_job(&self, job_id: &str) -> BoxFuture<'_, Result<String, String>> {
        let job_id = job_id.to_string();
        Box::pin(async move {
            let job_id = validate_job_id(&job_id)?;
            let Some(bin) = find_executable_in_path("scancel") else {
                return Err("scancel binary not found".to_string());
            };
            run_argv_command(bin, &[&job_id], SLURM_SUBMIT_TIMEOUT).await
        })
    }
}

const MAX_CONCURRENT_SLURM_MUTATIONS: usize = 4;
const SLURM_MUTATION_SEMAPHORE_TIMEOUT: Duration = Duration::from_secs(5);
/// Maximum age (14 days) for a persisted `<job_id>.meta.json` record to authorize
/// `scancel` across server restarts, preventing stale files from matching reused Slurm IDs.
const MAX_PERSISTED_TRACKED_JOB_AGE_MS: u64 = 14 * 24 * 60 * 60 * 1000;
const MAX_META_FILE_BYTES: u64 = 64 * 1024;
/// Maximum directory entries inspected during a `jobs_dir` scan to prevent unbounded I/O.
const MAX_JOBS_DIR_SCAN_ENTRIES: usize = 4096;

/// Read and validate a persisted `<job_id>.meta.json` file confined within `jobs_dir_canon`.
fn read_validated_meta_record(
    jobs_dir_canon: &Path,
    meta_path: &Path,
    expected_job_id: &str,
) -> Option<SubmittedJobRecord> {
    let meta_canon = std::fs::canonicalize(meta_path).ok()?;
    if !meta_canon.starts_with(jobs_dir_canon) || !meta_canon.is_file() {
        return None;
    }
    let file_meta = std::fs::metadata(&meta_canon).ok()?;
    if file_meta.len() > MAX_META_FILE_BYTES {
        return None;
    }
    let bytes = std::fs::read(&meta_canon).ok()?;
    let record = serde_json::from_slice::<SubmittedJobRecord>(&bytes).ok()?;
    if record.job_id != expected_job_id {
        return None;
    }
    Some(record)
}

/// Best-effort hydration of persisted `.meta.json` records on startup so FIFO eviction
/// also tracks and prunes pre-restart metadata/script files.
fn load_persisted_submitted_jobs(
    jobs_dir: &Path,
) -> (HashMap<String, SubmittedJobRecord>, std::collections::VecDeque<String>) {
    let mut map = HashMap::new();
    let mut order = std::collections::VecDeque::new();
    let Ok(jobs_dir_canon) = std::fs::canonicalize(jobs_dir) else {
        return (map, order);
    };
    let Ok(entries) = std::fs::read_dir(&jobs_dir_canon) else {
        return (map, order);
    };
    let mut records = Vec::new();
    for entry in entries.flatten().take(MAX_JOBS_DIR_SCAN_ENTRIES) {
        let path = entry.path();
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        let Some(stem) = fname.strip_suffix(".meta.json") else {
            continue;
        };
        if validate_job_id(stem).is_err() {
            continue;
        }
        if let Some(rec) = read_validated_meta_record(&jobs_dir_canon, &path, stem) {
            records.push(rec);
        }
    }
    records.sort_by_key(|r| r.submitted_at_ms);
    for rec in records {
        let id = rec.job_id.clone();
        if map.insert(id.clone(), rec).is_none() {
            order.push_back(id);
        }
    }
    (map, order)
}

fn prune_evicted_job_files(jobs_dir: &Path, evicted: Vec<(String, Option<SubmittedJobRecord>)>) {
    if evicted.is_empty() {
        return;
    }
    if let Ok(jobs_dir_canon) = std::fs::canonicalize(jobs_dir) {
        for (old_id, old_rec) in evicted {
            let meta_path = jobs_dir.join(format!("{old_id}.meta.json"));
            if let Ok(meta_canon) = std::fs::canonicalize(&meta_path) {
                if meta_canon.starts_with(&jobs_dir_canon) {
                    let _ = std::fs::remove_file(&meta_canon);
                }
            }
            if let Some(rec) = old_rec {
                if let Ok(script_canon) = std::fs::canonicalize(&rec.script_path) {
                    if script_canon.starts_with(&jobs_dir_canon) {
                        let _ = std::fs::remove_file(&script_canon);
                    }
                }
            }
        }
    }
}

#[derive(Clone)]
pub struct SlurmClusterState {
    pub jobs_dir: PathBuf,
    pub submitted_jobs: Arc<RwLock<HashMap<String, SubmittedJobRecord>>>,
    pub submitted_order: Arc<RwLock<std::collections::VecDeque<String>>>,
    pub backend: Arc<dyn SlurmBackend>,
    pub mutation_semaphore: Arc<tokio::sync::Semaphore>,
}

impl SlurmClusterState {
    pub fn new(jobs_dir: PathBuf) -> Self {
        Self::with_backend(jobs_dir, Arc::new(SystemSlurmBackend))
    }

    pub fn with_backend(jobs_dir: PathBuf, backend: Arc<dyn SlurmBackend>) -> Self {
        let (submitted_jobs, submitted_order) = load_persisted_submitted_jobs(&jobs_dir);
        Self {
            jobs_dir,
            submitted_jobs: Arc::new(RwLock::new(submitted_jobs)),
            submitted_order: Arc::new(RwLock::new(submitted_order)),
            backend,
            mutation_semaphore: Arc::new(tokio::sync::Semaphore::new(
                MAX_CONCURRENT_SLURM_MUTATIONS,
            )),
        }
    }

    /// Look up a single submitted job record without cloning the entire map.
    pub fn get_submitted_job(&self, job_id: &str) -> Option<SubmittedJobRecord> {
        self.submitted_jobs
            .read()
            .ok()
            .and_then(|g| g.get(job_id).cloned())
    }

    /// Verify synchronously whether `job_id` was submitted by this HaloSight workspace
    /// (present in memory or backed by a canonical, valid, non-stale `<jobs_dir>/<job_id>.meta.json`).
    /// Must be called from a blocking thread when falling back to filesystem inspection.
    pub fn is_tracked_job_sync(&self, job_id: &str) -> bool {
        if self.get_submitted_job(job_id).is_some() {
            return true;
        }
        let Ok(jobs_dir_canon) = std::fs::canonicalize(&self.jobs_dir) else {
            return false;
        };
        let meta_candidate = jobs_dir_canon.join(format!("{job_id}.meta.json"));
        let Some(record) = read_validated_meta_record(&jobs_dir_canon, &meta_candidate, job_id)
        else {
            return false;
        };
        if record.job_name.trim().is_empty()
            || record.toolkit.trim().is_empty()
            || record.submitted_at_ms == 0
        {
            return false;
        }
        let now_ms = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        if now_ms == 0 {
            return false;
        }
        // Reject stale records (which may collide with reused Slurm job IDs) or far-future timestamps.
        record.submitted_at_ms <= now_ms.saturating_add(60_000)
            && now_ms.saturating_sub(record.submitted_at_ms) <= MAX_PERSISTED_TRACKED_JOB_AGE_MS
    }

    /// Insert a submitted job record into in-memory FIFO state without performing disk I/O.
    /// Returns any evicted entries so callers on async executors can prune disk files on a
    /// blocking thread pool.
    fn record_submitted_job_in_memory(
        &self,
        record: SubmittedJobRecord,
    ) -> Vec<(String, Option<SubmittedJobRecord>)> {
        let job_id = record.job_id.clone();
        let mut evicted: Vec<(String, Option<SubmittedJobRecord>)> = Vec::new();

        if let (Ok(mut map), Ok(mut order)) =
            (self.submitted_jobs.write(), self.submitted_order.write())
        {
            if map.insert(job_id.clone(), record).is_some() {
                if let Some(pos) = order.iter().position(|id| id == &job_id) {
                    order.remove(pos);
                }
            }
            order.push_back(job_id);
            while order.len() > MAX_SUBMITTED_SLURM_JOBS {
                if let Some(old_id) = order.pop_front() {
                    let old_rec = map.remove(&old_id);
                    evicted.push((old_id, old_rec));
                }
            }
        }
        evicted
    }

    /// Insert a submitted job record with bounded FIFO eviction (`MAX_SUBMITTED_SLURM_JOBS`)
    /// and best-effort pruning of evicted `.meta.json` and `.sbatch` files inside `jobs_dir`.
    pub fn record_submitted_job(&self, record: SubmittedJobRecord) {
        let evicted = self.record_submitted_job_in_memory(record);
        prune_evicted_job_files(&self.jobs_dir, evicted);
    }
}

fn json_error(status: StatusCode, message: impl Into<String>) -> Response {
    (status, Json(serde_json::json!({ "error": message.into() }))).into_response()
}

fn contains_shell_metachar_with_options(s: &str, allow_windows_sep: bool) -> bool {
    s.chars().any(|c| {
        if allow_windows_sep && cfg!(windows) && c == '\\' {
            return false;
        }
        c.is_control()
            || (c.is_whitespace() && c != ' ')
            || matches!(
                c,
                ';' | '|'
                    | '&'
                    | '$'
                    | '`'
                    | '('
                    | ')'
                    | '<'
                    | '>'
                    | '\\'
                    | '\''
                    | '"'
                    | '*'
                    | '?'
                    | '['
                    | ']'
                    | '{'
                    | '}'
                    | '!'
                    | '#'
            )
    })
}

fn contains_shell_metachar(s: &str) -> bool {
    contains_shell_metachar_with_options(s, false)
}

fn has_disallowed_raw_char(s: &str) -> bool {
    s.chars()
        .any(|c| c.is_control() || c == '\0' || (c.is_whitespace() && c != ' '))
}

fn normalize_optional_field<'a>(field: &str, raw: Option<&'a str>) -> Result<Option<&'a str>, String> {
    let Some(s) = raw else {
        return Ok(None);
    };
    if has_disallowed_raw_char(s) {
        return Err(format!(
            "Invalid {field}: control characters, null bytes, and non-space whitespace are not permitted"
        ));
    }
    let trimmed = s.trim();
    if trimmed.is_empty() {
        Ok(None)
    } else {
        Ok(Some(trimmed))
    }
}

fn validate_identifier(field: &str, raw: &str, max_len: usize, allow_dot: bool) -> Result<String, String> {
    if has_disallowed_raw_char(raw) {
        return Err(format!(
            "Invalid {field}: control characters, null bytes, and non-space whitespace are not permitted"
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > max_len {
        return Err(format!(
            "Invalid {field}: must be 1..={max_len} characters"
        ));
    }
    if trimmed.starts_with('-') {
        return Err(format!("Invalid {field}: leading '-' is not permitted"));
    }
    if trimmed.contains("..") {
        return Err(format!("Invalid {field}: '..' is not permitted"));
    }
    let valid = trimmed.chars().all(|c| {
        c.is_ascii_alphanumeric() || c == '-' || c == '_' || (allow_dot && c == '.')
    });
    if !valid {
        return Err(format!(
            "Invalid {field}: only ASCII alphanumeric, '-', '_'{} are permitted",
            if allow_dot { ", '.'" } else { "" }
        ));
    }
    Ok(trimmed.to_string())
}

/// Validate Slurm walltime string: `HH:MM:SS` or `D-HH:MM:SS`.
pub fn validate_walltime(raw: &str) -> Result<String, String> {
    if has_disallowed_raw_char(raw) {
        return Err("Invalid walltime: expected HH:MM:SS or D-HH:MM:SS".to_string());
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 16 || contains_shell_metachar(trimmed) {
        return Err("Invalid walltime: expected HH:MM:SS or D-HH:MM:SS".to_string());
    }
    let (days, hms) = if let Some((d_str, rest)) = trimmed.split_once('-') {
        if d_str.is_empty() || !d_str.bytes().all(|b| b.is_ascii_digit()) {
            return Err("Invalid walltime day component".to_string());
        }
        let d: u32 = d_str
            .parse()
            .map_err(|_| "Invalid walltime day component".to_string())?;
        if d > 14 {
            return Err("Invalid walltime: maximum 14 days allowed".to_string());
        }
        (Some(d), rest)
    } else {
        (None, trimmed)
    };

    let parts: Vec<&str> = hms.split(':').collect();
    if parts.len() != 3 {
        return Err("Invalid walltime: expected HH:MM:SS or D-HH:MM:SS".to_string());
    }
    if !parts
        .iter()
        .all(|p| !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()))
    {
        return Err("Invalid walltime: components must contain only ASCII digits".to_string());
    }
    let hours: u32 = parts[0]
        .parse()
        .map_err(|_| "Invalid walltime hours".to_string())?;
    let mins: u32 = parts[1]
        .parse()
        .map_err(|_| "Invalid walltime minutes".to_string())?;
    let secs: u32 = parts[2]
        .parse()
        .map_err(|_| "Invalid walltime seconds".to_string())?;

    if mins >= 60 || secs >= 60 {
        return Err("Invalid walltime: minutes and seconds must be 00..59".to_string());
    }
    if let Some(d) = days {
        if hours >= 24 {
            return Err("Invalid walltime: hours must be 00..23 when days are specified".to_string());
        }
        if d == 0 && hours == 0 && mins == 0 && secs == 0 {
            return Err("Invalid walltime: duration must be > 0".to_string());
        }
        Ok(format!("{d}-{hours:02}:{mins:02}:{secs:02}"))
    } else {
        if hours > 336 {
            return Err("Invalid walltime: maximum 336 hours (14 days) allowed".to_string());
        }
        if hours == 0 && mins == 0 && secs == 0 {
            return Err("Invalid walltime: duration must be > 0".to_string());
        }
        Ok(format!("{hours:02}:{mins:02}:{secs:02}"))
    }
}

fn validate_safe_path_token(field: &str, raw: &str) -> Result<String, String> {
    if has_disallowed_raw_char(raw) {
        return Err(format!(
            "Invalid {field}: shell metacharacters, control characters, and whitespace are not permitted"
        ));
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 256 {
        return Err(format!("Invalid {field}: must be 1..=256 characters"));
    }
    if contains_shell_metachar(trimmed)
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err(format!(
            "Invalid {field}: shell metacharacters, control characters, and whitespace are not permitted"
        ));
    }
    if trimmed.starts_with('-') {
        return Err(format!("Invalid {field}: leading '-' is not permitted"));
    }
    let path = Path::new(trimmed);
    for comp in path.components() {
        if matches!(comp, std::path::Component::ParentDir) {
            return Err(format!(
                "Invalid {field}: path traversal ('..') is not permitted"
            ));
        }
    }
    Ok(trimmed.to_string())
}

fn validate_sbatch_dir_path_for(field: &str, path: &Path) -> Result<String, String> {
    let s = path
        .to_str()
        .ok_or_else(|| format!("Invalid {field}: path must be valid UTF-8"))?;
    if s.is_empty() {
        return Err(format!("Invalid {field}: path cannot be empty"));
    }
    if s.starts_with('-') {
        return Err(format!("Invalid {field}: leading '-' is not permitted"));
    }
    if contains_shell_metachar_with_options(s, true)
        || s.chars()
            .any(|c| c.is_whitespace() || c.is_control() || c == '%')
    {
        return Err(format!(
            "Invalid {field}: path must not contain whitespace, control characters, shell metacharacters, or '%'"
        ));
    }
    Ok(s.to_string())
}

fn validate_sbatch_dir_path(path: &Path) -> Result<String, String> {
    validate_sbatch_dir_path_for("output_dir", path)
}

/// Resolve `dir` to a canonicalized path even if `dir` itself has not been created yet,
/// by canonicalizing its nearest existing ancestor and appending the remaining path segments.
/// Rejects `..` components and dangling symlinks.
fn canonicalize_or_resolve_root(dir: &Path) -> Option<PathBuf> {
    if dir
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return None;
    }
    if dir.symlink_metadata().is_ok() {
        return std::fs::canonicalize(dir)
            .ok()
            .map(security::strip_windows_verbatim_prefix);
    }
    let mut probe = dir;
    let mut tail_parts: Vec<&std::ffi::OsStr> = Vec::new();
    while probe.symlink_metadata().is_err() {
        if let Some(name) = probe.file_name() {
            tail_parts.push(name);
        }
        match probe.parent() {
            Some(p) if !p.as_os_str().is_empty() => probe = p,
            _ => return None,
        }
    }
    if !probe.exists() {
        return None;
    }
    let mut resolved =
        security::strip_windows_verbatim_prefix(std::fs::canonicalize(probe).ok()?);
    for part in tail_parts.into_iter().rev() {
        resolved.push(part);
    }
    Some(resolved)
}

fn build_allowed_slurm_roots_with_override(
    raw_data_roots: Option<&std::ffi::OsStr>,
    default_jobs_dir: &Path,
) -> Vec<PathBuf> {
    let mut allowed =
        security::allowed_data_roots_with_override(raw_data_roots, Some(default_jobs_dir), true);
    if let Some(resolved_default) = canonicalize_or_resolve_root(default_jobs_dir) {
        if !allowed.contains(&resolved_default) {
            allowed.push(resolved_default);
        }
    } else if !allowed.contains(&default_jobs_dir.to_path_buf()) {
        allowed.push(default_jobs_dir.to_path_buf());
    }
    allowed
}

fn build_allowed_slurm_roots(default_jobs_dir: &Path) -> Vec<PathBuf> {
    let raw_roots = std::env::var_os("CGS_DATA_ROOTS");
    build_allowed_slurm_roots_with_override(raw_roots.as_deref(), default_jobs_dir)
}

fn verify_nearest_ancestor_within_roots(
    candidate: &Path,
    allowed: &[PathBuf],
    field: &str,
) -> Result<PathBuf, String> {
    if candidate
        .components()
        .any(|c| matches!(c, std::path::Component::ParentDir))
    {
        return Err(format!(
            "Invalid {field}: path traversal ('..') is not permitted"
        ));
    }
    let mut probe = candidate;
    let mut tail_parts: Vec<&std::ffi::OsStr> = Vec::new();
    while probe.symlink_metadata().is_err() {
        if let Some(name) = probe.file_name() {
            tail_parts.push(name);
        }
        match probe.parent() {
            Some(p) if !p.as_os_str().is_empty() => probe = p,
            _ => break,
        }
    }
    if probe.symlink_metadata().is_ok() && !probe.exists() {
        return Err(format!(
            "Invalid {field}: dangling symlink is not permitted"
        ));
    }
    let canonical_base = std::fs::canonicalize(probe).map_err(|_| {
        format!("Invalid {field}: parent directory does not exist or is inaccessible")
    })?;
    let mut resolved = canonical_base;
    for part in tail_parts.into_iter().rev() {
        resolved.push(part);
    }
    if !security::is_within_allowed_roots(&resolved, allowed) {
        return Err(format!(
            "Invalid {field}: path is outside allowed workspace roots"
        ));
    }
    Ok(security::strip_windows_verbatim_prefix(resolved))
}

fn validate_confined_input_path_with_roots(
    field: &str,
    raw: &str,
    default_jobs_dir: &Path,
    working_dir: &Path,
    allowed: &[PathBuf],
) -> Result<String, String> {
    let safe_token = validate_safe_path_token(field, raw)?;
    if safe_token.starts_with('~') {
        return Err(format!(
            "Invalid {field}: tilde expansion is not permitted; use a workspace path"
        ));
    }
    let candidate = Path::new(&safe_token);
    if candidate.is_absolute() {
        let resolved = verify_nearest_ancestor_within_roots(candidate, allowed, field)?;
        if candidate.symlink_metadata().is_ok() {
            let canon = std::fs::canonicalize(candidate).map_err(|_| {
                format!("Invalid {field}: path cannot be resolved")
            })?;
            if !security::is_within_allowed_roots(&canon, allowed) {
                return Err(format!(
                    "Invalid {field}: path resolves outside allowed workspace roots"
                ));
            }
            return validate_sbatch_dir_path_for(
                field,
                &security::strip_windows_verbatim_prefix(canon),
            );
        }
        return validate_sbatch_dir_path_for(field, &resolved);
    }

    // For relative paths, check working_dir first (matching `#SBATCH --chdir`), then
    // default_jobs_dir, then cwd. Return the canonical path when the target exists so the
    // rendered sbatch script always operates on the exact validated file and never follows
    // an escaping or dangling symlink.
    let mut search_bases: Vec<PathBuf> = vec![working_dir.to_path_buf()];
    if working_dir != default_jobs_dir {
        search_bases.push(default_jobs_dir.to_path_buf());
    }
    if let Ok(cwd) = std::env::current_dir() {
        if !search_bases.iter().any(|b| b == &cwd) {
            search_bases.push(cwd);
        }
    }

    for base in &search_bases {
        let joined = base.join(candidate);
        if joined.symlink_metadata().is_ok() {
            let canon = std::fs::canonicalize(&joined).map_err(|_| {
                format!("Invalid {field}: path cannot be resolved")
            })?;
            if !security::is_within_allowed_roots(&canon, allowed) {
                return Err(format!(
                    "Invalid {field}: symlink resolves outside allowed workspace roots"
                ));
            }
            let clean = security::strip_windows_verbatim_prefix(canon);
            return validate_sbatch_dir_path_for(field, &clean);
        }
    }
    Ok(safe_token)
}

#[cfg(test)]
fn validate_confined_input_path(
    field: &str,
    raw: &str,
    default_jobs_dir: &Path,
) -> Result<String, String> {
    let allowed = build_allowed_slurm_roots(default_jobs_dir);
    validate_confined_input_path_with_roots(
        field,
        raw,
        default_jobs_dir,
        default_jobs_dir,
        &allowed,
    )
}

fn validate_confined_arg_value_with_roots(
    field: &str,
    val: &str,
    default_jobs_dir: &Path,
    working_dir: &Path,
    allowed: &[PathBuf],
) -> Result<String, String> {
    if val.starts_with('~') {
        return Err(format!(
            "Invalid {field}: tilde expansion is not permitted; use a workspace path"
        ));
    }
    if val.contains(':') {
        let mut parts = Vec::new();
        let mut any_path = false;
        for seg in val.split(':') {
            if seg.starts_with('~') {
                return Err(format!(
                    "Invalid {field}: tilde expansion is not permitted; use a workspace path"
                ));
            }
            if seg.starts_with('/') {
                any_path = true;
                parts.push(validate_confined_input_path_with_roots(
                    field,
                    seg,
                    default_jobs_dir,
                    working_dir,
                    allowed,
                )?);
            } else {
                parts.push(seg.to_string());
            }
        }
        if any_path {
            return Ok(parts.join(":"));
        }
    }
    if val.starts_with('/') {
        return validate_confined_input_path_with_roots(
            field,
            val,
            default_jobs_dir,
            working_dir,
            allowed,
        );
    }
    if !val.is_empty()
        && !val.starts_with('-')
        && !val.contains(',')
        && (val.contains('/')
            || working_dir.join(val).symlink_metadata().is_ok()
            || default_jobs_dir.join(val).symlink_metadata().is_ok())
    {
        return validate_confined_input_path_with_roots(
            field,
            val,
            default_jobs_dir,
            working_dir,
            allowed,
        );
    }
    Ok(val.to_string())
}

fn validate_confined_arg_token_with_roots(
    field: &str,
    tok: &str,
    default_jobs_dir: &Path,
    working_dir: &Path,
    allowed: &[PathBuf],
) -> Result<String, String> {
    if tok.starts_with('~') {
        return Err(format!(
            "Invalid {field}: tilde expansion is not permitted; use a workspace path"
        ));
    }
    if tok.starts_with('/') {
        return validate_confined_input_path_with_roots(
            field,
            tok,
            default_jobs_dir,
            working_dir,
            allowed,
        );
    }
    if let Some((flag, val)) = tok.split_once('=') {
        let checked_val = validate_confined_arg_value_with_roots(
            field,
            val,
            default_jobs_dir,
            working_dir,
            allowed,
        )?;
        return Ok(format!("{flag}={checked_val}"));
    }
    validate_confined_arg_value_with_roots(field, tok, default_jobs_dir, working_dir, allowed)
}

fn resolve_safe_output_dir_with_roots(
    raw: Option<&str>,
    default_jobs_dir: &Path,
    allowed: &[PathBuf],
) -> Result<PathBuf, String> {
    let full_candidate = match raw.map(str::trim).filter(|s| !s.is_empty()) {
        None => default_jobs_dir.to_path_buf(),
        Some(raw_str) => {
            let safe_token = validate_safe_path_token("output_dir", raw_str)?;
            if safe_token.starts_with('~') {
                return Err("Invalid output_dir: tilde expansion is not permitted; use a relative subdirectory or explicit workspace path".to_string());
            }
            if safe_token.contains('%') {
                return Err(
                    "Invalid output_dir: '%' is not permitted because Slurm expands filename tokens"
                        .to_string(),
                );
            }
            let candidate = PathBuf::from(&safe_token);
            if candidate.is_relative() {
                default_jobs_dir.join(candidate)
            } else {
                candidate
            }
        }
    };

    let resolved = verify_nearest_ancestor_within_roots(&full_candidate, allowed, "output_dir")?;
    validate_sbatch_dir_path(&resolved)?;
    Ok(resolved)
}

#[cfg(all(test, unix))]
fn resolve_safe_output_dir(raw: Option<&str>, default_jobs_dir: &Path) -> Result<PathBuf, String> {
    let allowed = build_allowed_slurm_roots(default_jobs_dir);
    resolve_safe_output_dir_with_roots(raw, default_jobs_dir, &allowed)
}

fn validate_extra_args_with_roots(
    raw: Option<&[String]>,
    default_jobs_dir: &Path,
    working_dir: &Path,
    allowed: &[PathBuf],
) -> Result<Vec<String>, String> {
    let Some(args) = raw else {
        return Ok(Vec::new());
    };
    if args.len() > MAX_EXTRA_ARGS {
        return Err(format!(
            "Too many extra_args: maximum {MAX_EXTRA_ARGS} arguments allowed"
        ));
    }
    let mut out = Vec::with_capacity(args.len());
    for arg in args {
        if has_disallowed_raw_char(arg) {
            return Err(
                "Invalid extra_args entry: shell metacharacters, control characters, and whitespace are not permitted"
                    .to_string(),
            );
        }
        let trimmed = arg.trim();
        if trimmed.is_empty() || trimmed.len() > MAX_EXTRA_ARG_LEN {
            return Err(format!(
                "Invalid extra_args entry: must be 1..={MAX_EXTRA_ARG_LEN} characters"
            ));
        }
        if contains_shell_metachar(trimmed)
            || trimmed.chars().any(|c| c.is_whitespace() || c.is_control())
        {
            return Err(
                "Invalid extra_args entry: shell metacharacters, control characters, and whitespace are not permitted"
                    .to_string(),
            );
        }
        if trimmed.contains("..")
            || Path::new(trimmed)
                .components()
                .any(|c| matches!(c, std::path::Component::ParentDir))
        {
            return Err(
                "Invalid extra_args entry: path traversal ('..') is not permitted".to_string(),
            );
        }
        if !trimmed.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '.' | '_' | '/' | ':' | '=' | '+' | '-')
        }) {
            return Err(
                "Invalid extra_args entry: contains unsupported characters".to_string(),
            );
        }
        let confined = validate_confined_arg_token_with_roots(
            "extra_args entry",
            trimmed,
            default_jobs_dir,
            working_dir,
            allowed,
        )?;
        out.push(confined);
    }
    Ok(out)
}

fn validate_custom_python_tokens_with_roots(
    raw: &str,
    default_jobs_dir: &Path,
    working_dir: &Path,
    allowed: &[PathBuf],
) -> Result<Vec<String>, String> {
    if has_disallowed_raw_char(raw) {
        return Err(
            "Invalid python_command: shell metacharacters and control characters are not permitted"
                .to_string(),
        );
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_PYTHON_CMD_LEN {
        return Err(format!(
            "Invalid python_command: must be 1..={MAX_PYTHON_CMD_LEN} characters"
        ));
    }
    if contains_shell_metachar(trimmed) {
        return Err(
            "Invalid python_command: shell metacharacters and control characters are not permitted"
                .to_string(),
        );
    }
    let tokens: Vec<String> = trimmed
        .split_whitespace()
        .map(str::to_string)
        .collect();
    if tokens.is_empty() || tokens.len() > 24 {
        return Err("Invalid python_command: expected 1..=24 space-separated argv tokens".to_string());
    }
    for tok in &tokens {
        if tok.contains("..") {
            return Err("Invalid python_command: path traversal ('..') is not permitted".to_string());
        }
        if !tok.chars().all(|c| {
            c.is_ascii_alphanumeric()
                || matches!(c, '.' | '_' | '/' | ':' | '=' | '+' | '-' | ',')
        }) {
            return Err(
                "Invalid python_command: tokens may only use [A-Za-z0-9._/:=+-,]".to_string(),
            );
        }
    }
    // Strip leading `python` / `python3` if the user typed it, since the template invokes `python3`.
    let mut effective = if matches!(tokens[0].as_str(), "python" | "python3") {
        if tokens.len() == 1 {
            return Err("Invalid python_command: provide a script path or -m module after python3".to_string());
        }
        tokens[1..].to_vec()
    } else {
        tokens
    };

    if effective[0] == "-m" {
        if effective.len() < 2 {
            return Err("Invalid python_command: '-m' requires an allowlisted scientific module name".to_string());
        }
        let validated_mod = crate::upstream_runner::validate_upstream_module(&effective[1])
            .map_err(|e| format!("Invalid python_command module: {e}"))?;
        effective[1] = validated_mod;
    } else if effective[0].starts_with('-') {
        return Err(
            "Invalid python_command: arbitrary Python interpreter flags are not permitted; provide a .py script path or '-m <allowlisted_module>'"
                .to_string(),
        );
    } else {
        if !effective[0].ends_with(".py") {
            return Err(
                "Invalid python_command: direct script target must end with '.py'".to_string(),
            );
        }
        effective[0] = validate_confined_input_path_with_roots(
            "python_command script",
            &effective[0],
            default_jobs_dir,
            working_dir,
            allowed,
        )?;
    }

    let arg_start = if effective[0] == "-m" { 2 } else { 1 };
    for tok in &mut effective[arg_start..] {
        *tok = validate_confined_arg_token_with_roots(
            "python_command argument",
            tok,
            default_jobs_dir,
            working_dir,
            allowed,
        )?;
    }

    Ok(effective)
}

fn shell_quote_safe(token: &str) -> String {
    // Guaranteed no single quotes or control chars due to strict upstream validation,
    // still defensively escape any single quote via POSIX '\'' idiom.
    format!("'{}'", token.replace('\'', "'\\''"))
}

fn validate_modules(raw: Option<&[String]>) -> Result<Vec<String>, String> {
    let Some(mods) = raw else {
        return Ok(Vec::new());
    };
    if mods.len() > MAX_MODULES {
        return Err(format!(
            "Too many modules: maximum {MAX_MODULES} modules allowed"
        ));
    }
    let mut out = Vec::with_capacity(mods.len());
    for m in mods {
        if has_disallowed_raw_char(m) {
            return Err(
                "Invalid module name: shell metacharacters and whitespace are not permitted"
                    .to_string(),
            );
        }
        let trimmed = m.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > MAX_MODULE_LEN {
            return Err(format!(
                "Invalid module name: must be 1..={MAX_MODULE_LEN} characters"
            ));
        }
        if trimmed.starts_with('-') || trimmed.contains("..") {
            return Err("Invalid module name: leading '-' and '..' are not permitted".to_string());
        }
        if contains_shell_metachar(trimmed) || trimmed.contains(' ') {
            return Err(
                "Invalid module name: shell metacharacters and whitespace are not permitted"
                    .to_string(),
            );
        }
        if !trimmed.chars().all(|c| {
            c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '/' | '+' | '-')
        }) {
            return Err(
                "Invalid module name: only [A-Za-z0-9._/+-] characters are permitted".to_string(),
            );
        }
        out.push(trimmed.to_string());
    }
    Ok(out)
}

struct ValidatedSbatchSpec {
    toolkit: String,
    job_name: String,
    partition: String,
    account: Option<String>,
    qos: Option<String>,
    nodes: u32,
    ntasks_per_node: u32,
    cpus_per_task: u32,
    mem_gb: u32,
    gpus: u32,
    gpu_type: Option<String>,
    walltime: String,
    output_dir: PathBuf,
    working_dir: PathBuf,
    input_path: Option<String>,
    modules: Vec<String>,
    conda_env: Option<String>,
    extra_args: Vec<String>,
    custom_python_tokens: Vec<String>,
}

fn validate_sbatch_spec(
    req: &SbatchPreviewRequest,
    default_jobs_dir: &Path,
) -> Result<ValidatedSbatchSpec, String> {
    let raw_roots = std::env::var_os("CGS_DATA_ROOTS");
    validate_sbatch_spec_with_data_roots(req, default_jobs_dir, raw_roots.as_deref())
}

fn validate_sbatch_spec_with_data_roots(
    req: &SbatchPreviewRequest,
    default_jobs_dir: &Path,
    raw_data_roots: Option<&std::ffi::OsStr>,
) -> Result<ValidatedSbatchSpec, String> {
    let allowed = build_allowed_slurm_roots_with_override(raw_data_roots, default_jobs_dir);
    if has_disallowed_raw_char(&req.toolkit) {
        return Err(
            "Invalid toolkit: control characters, null bytes, and non-space whitespace are not permitted"
                .to_string(),
        );
    }
    let toolkit = req.toolkit.trim().to_ascii_lowercase();
    if !SUPPORTED_TOOLKITS.contains(&toolkit.as_str()) {
        return Err(format!(
            "Unsupported toolkit '{}'; expected one of: {}",
            req.toolkit.trim(),
            SUPPORTED_TOOLKITS.join(", ")
        ));
    }

    let default_name = format!("halosight_{toolkit}");
    let job_name = match normalize_optional_field("job_name", req.job_name.as_deref())? {
        Some(n) => validate_identifier("job_name", n, 64, false)?,
        None => default_name,
    };

    let partition = match normalize_optional_field("partition", req.partition.as_deref())? {
        Some(p) => validate_identifier("partition", p, 64, true)?,
        None => "public".to_string(),
    };

    let account = match normalize_optional_field("account", req.account.as_deref())? {
        Some(a) => Some(validate_identifier("account", a, 64, false)?),
        None => None,
    };

    let qos = match normalize_optional_field("qos", req.qos.as_deref())? {
        Some(q) => Some(validate_identifier("qos", q, 64, false)?),
        None => None,
    };

    let nodes = req.nodes.unwrap_or(1);
    if !(1..=64).contains(&nodes) {
        return Err("Invalid nodes: must be between 1 and 64".to_string());
    }

    let ntasks_per_node = req.ntasks_per_node.unwrap_or(1);
    if !(1..=256).contains(&ntasks_per_node) {
        return Err("Invalid ntasks_per_node: must be between 1 and 256".to_string());
    }

    let cpus_per_task = req.cpus_per_task.unwrap_or(8);
    if !(1..=256).contains(&cpus_per_task) {
        return Err("Invalid cpus_per_task: must be between 1 and 256".to_string());
    }

    let mem_gb = req.mem_gb.unwrap_or(32);
    if !(1..=2048).contains(&mem_gb) {
        return Err("Invalid mem_gb: must be between 1 and 2048".to_string());
    }

    let gpus = req.gpus.unwrap_or(0);
    if gpus > 16 {
        return Err("Invalid gpus: must be between 0 and 16".to_string());
    }

    let gpu_type = match normalize_optional_field("gpu_type", req.gpu_type.as_deref())? {
        Some(gt) => {
            if gpus == 0 {
                return Err("Invalid gpu_type: set gpus >= 1 when specifying a GPU type".to_string());
            }
            Some(validate_identifier("gpu_type", gt, 32, true)?)
        }
        None => None,
    };

    let walltime = match normalize_optional_field("walltime", req.walltime.as_deref())? {
        Some(wt) => validate_walltime(wt)?,
        None => "02:00:00".to_string(),
    };

    let output_dir = resolve_safe_output_dir_with_roots(
        normalize_optional_field("output_dir", req.output_dir.as_deref())?,
        default_jobs_dir,
        &allowed,
    )?;
    let working_dir = match normalize_optional_field("working_dir", req.working_dir.as_deref())? {
        Some(wd) => resolve_safe_output_dir_with_roots(Some(wd), default_jobs_dir, &allowed)
            .map_err(|e| e.replace("output_dir", "working_dir"))?,
        None => output_dir.clone(),
    };

    let input_path = match normalize_optional_field("input_path", req.input_path.as_deref())? {
        Some(ip) => Some(validate_confined_input_path_with_roots(
            "input_path",
            ip,
            default_jobs_dir,
            &working_dir,
            &allowed,
        )?),
        None => None,
    };

    let modules = validate_modules(req.modules.as_deref())?;
    let conda_env = match normalize_optional_field("conda_env", req.conda_env.as_deref())? {
        Some(env) => Some(validate_identifier("conda_env", env, 64, true)?),
        None => None,
    };

    let extra_args = validate_extra_args_with_roots(
        req.extra_args.as_deref(),
        default_jobs_dir,
        &working_dir,
        &allowed,
    )?;

    let custom_python_tokens = if toolkit == "custom_python" {
        let raw_cmd = req.python_command.as_deref().unwrap_or("");
        validate_custom_python_tokens_with_roots(raw_cmd, default_jobs_dir, &working_dir, &allowed)?
    } else if normalize_optional_field("python_command", req.python_command.as_deref())?.is_some() {
        return Err(
            "python_command is only permitted when toolkit is 'custom_python'".to_string(),
        );
    } else {
        Vec::new()
    };

    Ok(ValidatedSbatchSpec {
        toolkit,
        job_name,
        partition,
        account,
        qos,
        nodes,
        ntasks_per_node,
        cpus_per_task,
        mem_gb,
        gpus,
        gpu_type,
        walltime,
        output_dir,
        working_dir,
        input_path,
        modules,
        conda_env,
        extra_args,
        custom_python_tokens,
    })
}

fn build_toolkit_command(spec: &ValidatedSbatchSpec) -> String {
    let mut parts: Vec<String> = match spec.toolkit.as_str() {
        "yt" => vec![
            "python3".into(),
            "-m".into(),
            "yt".into(),
            "stats".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("snapshot.hdf5")),
        ],
        "cloudy" => vec![
            "cloudy.exe".into(),
            "-r".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("halosight_model")),
        ],
        "rascas" => vec![
            "srun".into(),
            "rascas".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("params_rascas.cfg")),
        ],
        "powderday" => vec![
            "python3".into(),
            "-m".into(),
            "powderday.front_ends.pd_front_end".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("parameters_master.py")),
        ],
        "prospector" => vec![
            "python3".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("run_prospector.py")),
        ],
        "voigtfit" => vec![
            "python3".into(),
            "-m".into(),
            "VoigtFit".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("voigtfit.pars")),
        ],
        "agama" => vec![
            "python3".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("run_agama_potential.py")),
        ],
        "trident" => vec![
            "python3".into(),
            "-m".into(),
            "trident".into(),
            shell_quote_safe(spec.input_path.as_deref().unwrap_or("snapshot.hdf5")),
        ],
        "custom_python" => {
            let mut v = vec!["python3".to_string()];
            for tok in &spec.custom_python_tokens {
                v.push(shell_quote_safe(tok));
            }
            v
        }
        _ => vec!["python3".into(), "--version".into()],
    };

    for arg in &spec.extra_args {
        parts.push(shell_quote_safe(arg));
    }
    parts.join(" ")
}

fn render_sbatch_script(spec: &ValidatedSbatchSpec) -> Result<(String, String, Vec<String>), String> {
    let out_dir_str = validate_sbatch_dir_path(&spec.output_dir)?;
    let work_dir_str = validate_sbatch_dir_path(&spec.working_dir)?;
    let stdout_pattern = format!("{out_dir_str}/halosight-{}-%j.out", spec.job_name);
    let stderr_pattern = format!("{out_dir_str}/halosight-{}-%j.err", spec.job_name);
    let command = build_toolkit_command(spec);

    let mut lines = vec![
        "#!/usr/bin/env bash".to_string(),
        format!("#SBATCH --job-name={}", spec.job_name),
        format!("#SBATCH --partition={}", spec.partition),
        format!("#SBATCH --nodes={}", spec.nodes),
        format!("#SBATCH --ntasks-per-node={}", spec.ntasks_per_node),
        format!("#SBATCH --cpus-per-task={}", spec.cpus_per_task),
        format!("#SBATCH --mem={}G", spec.mem_gb),
        format!("#SBATCH --time={}", spec.walltime),
        format!("#SBATCH --chdir={work_dir_str}"),
        format!("#SBATCH --output={stdout_pattern}"),
        format!("#SBATCH --error={stderr_pattern}"),
    ];

    if let Some(acct) = &spec.account {
        lines.push(format!("#SBATCH --account={acct}"));
    }
    if let Some(qos) = &spec.qos {
        lines.push(format!("#SBATCH --qos={qos}"));
    }
    if spec.gpus > 0 {
        if let Some(gt) = &spec.gpu_type {
            lines.push(format!("#SBATCH --gres=gpu:{gt}:{}", spec.gpus));
        } else {
            lines.push(format!("#SBATCH --gres=gpu:{}", spec.gpus));
        }
    }

    lines.push(format!(
        "# Pre-submit note (if submitting manually): mkdir -p {}",
        shell_quote_safe(&out_dir_str)
    ));
    lines.push(String::new());
    lines.push("set -euo pipefail".to_string());
    lines.push(format!("export OMP_NUM_THREADS={}", spec.cpus_per_task));
    lines.push(format!("export OPENBLAS_NUM_THREADS={}", spec.cpus_per_task));
    lines.push(format!("mkdir -p {}", shell_quote_safe(&out_dir_str)));

    if !spec.modules.is_empty() {
        let quoted_mods: Vec<String> = spec.modules.iter().map(|m| shell_quote_safe(m)).collect();
        lines.push(format!(
            "if command -v module >/dev/null 2>&1; then module load {}; fi",
            quoted_mods.join(" ")
        ));
    }
    if let Some(env_name) = &spec.conda_env {
        let q_env = shell_quote_safe(env_name);
        lines.push(format!(
            "if command -v mamba >/dev/null 2>&1; then eval \"$(mamba shell hook --shell bash)\" && mamba activate {q_env}; elif command -v conda >/dev/null 2>&1; then eval \"$(conda shell.bash hook)\" && conda activate {q_env}; fi"
        ));
    }

    lines.push(format!(
        "echo \"[HaloSight] Starting {} job {} on $(hostname) at $(date -u +%Y-%m-%dT%H:%M:%SZ)\"",
        spec.toolkit, spec.job_name
    ));
    lines.push(command.clone());
    lines.push(
        "echo \"[HaloSight] Completed job at $(date -u +%Y-%m-%dT%H:%M:%SZ)\"".to_string(),
    );
    lines.push(String::new());

    let mut warnings = Vec::new();
    if spec.gpus > 0 && spec.gpu_type.is_none() {
        warnings.push(
            "GPUs requested without gpu_type; cluster default GPU GRES will be used.".to_string(),
        );
    }
    if spec.input_path.is_none() && spec.toolkit != "custom_python" {
        warnings.push(format!(
            "No input_path supplied; placeholder input filename inserted for {} command.",
            spec.toolkit
        ));
    }
    if spec.toolkit == "rascas" && spec.ntasks_per_node == 1 && spec.nodes == 1 {
        warnings.push(
            "RASCAS is an MPI toolkit; consider setting ntasks_per_node > 1 for multi-rank execution."
                .to_string(),
        );
    }

    Ok((lines.join("\n"), command, warnings))
}

fn scan_jobs_dir_log_ids(jobs_dir: &Path, allowed: &[PathBuf]) -> HashSet<String> {
    let mut ids = HashSet::new();
    let Ok(jobs_dir_canon) = std::fs::canonicalize(jobs_dir) else {
        return ids;
    };
    let Ok(entries) = std::fs::read_dir(&jobs_dir_canon) else {
        return ids;
    };
    for entry in entries.flatten().take(MAX_JOBS_DIR_SCAN_ENTRIES) {
        let path = entry.path();
        if !path.is_file() {
            continue;
        }
        let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
            continue;
        };
        if let Some(stem) = fname.strip_suffix(".meta.json") {
            if validate_job_id(stem).is_ok() {
                if let Some(rec) = read_validated_meta_record(&jobs_dir_canon, &path, stem) {
                    let has_log = [rec.log_path, rec.err_path].iter().any(|p| {
                        p.exists()
                            && std::fs::canonicalize(p)
                                .ok()
                                .is_some_and(|c| security::is_within_allowed_roots(&c, allowed))
                    });
                    if has_log {
                        ids.insert(stem.to_string());
                    }
                }
            }
            continue;
        }
        let stem_opt = fname
            .strip_suffix(".out")
            .or_else(|| fname.strip_suffix(".err"));
        if let Some(stem) = stem_opt {
            if let Some((_, candidate_id)) = stem.rsplit_once('-') {
                if validate_job_id(candidate_id).is_ok() {
                    if let Ok(canon) = std::fs::canonicalize(&path) {
                        if security::is_within_allowed_roots(&canon, allowed) {
                            ids.insert(candidate_id.to_string());
                        }
                    }
                }
            }
        }
    }
    ids
}

/// Pre-indexed lookup of available stdout/stderr log files in `jobs_dir` and `known_logs`.
/// Built once per status call on a blocking thread to avoid N×`read_dir` on Tokio workers.
#[derive(Debug, Default)]
pub struct JobLogIndex {
    available_ids: HashSet<String>,
}

impl JobLogIndex {
    pub fn build(known_logs: &HashMap<String, SubmittedJobRecord>, jobs_dir: &Path) -> Self {
        let allowed = build_allowed_slurm_roots(jobs_dir);
        let mut available_ids = scan_jobs_dir_log_ids(jobs_dir, &allowed);

        for (job_id, rec) in known_logs {
            let has_log = [&rec.log_path, &rec.err_path].iter().any(|p| {
                p.exists()
                    && std::fs::canonicalize(p)
                        .ok()
                        .is_some_and(|c| security::is_within_allowed_roots(&c, &allowed))
            });
            if has_log {
                available_ids.insert(job_id.clone());
            }
        }

        Self { available_ids }
    }

    pub fn has_logs(&self, job_id: &str) -> bool {
        self.available_ids.contains(job_id)
    }
}

/// Parse `squeue --me -h -o "%i|%j|%P|%T|%M|%l|%D|%C|%R"` output lines using a pre-built log index.
pub fn parse_squeue_pipe_output_with_index(raw: &str, log_index: &JobLogIndex) -> Vec<SlurmJobInfo> {
    let mut jobs = Vec::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols: Vec<&str> = trimmed.splitn(9, '|').collect();
        if cols.len() < 9 {
            continue;
        }
        let job_id = cols[0].trim().to_string();
        if job_id.is_empty() {
            continue;
        }
        let log_available = validate_job_id(&job_id).is_ok() && log_index.has_logs(&job_id);
        jobs.push(SlurmJobInfo {
            job_id,
            name: cols[1].trim().to_string(),
            partition: cols[2].trim().to_string(),
            state: cols[3].trim().to_string(),
            elapsed: cols[4].trim().to_string(),
            timelimit: cols[5].trim().to_string(),
            nodes: cols[6].trim().parse::<u32>().unwrap_or(1),
            cpus: cols[7].trim().parse::<u32>().unwrap_or(1),
            nodelist_or_reason: cols[8].trim().to_string(),
            log_available,
        });
        if jobs.len() >= MAX_JOBS_RETURNED {
            break;
        }
    }
    jobs
}

/// Parse `squeue --me -h -o "%i|%j|%P|%T|%M|%l|%D|%C|%R"` output lines.
pub fn parse_squeue_pipe_output(
    raw: &str,
    known_logs: &HashMap<String, SubmittedJobRecord>,
    jobs_dir: &Path,
) -> Vec<SlurmJobInfo> {
    let index = JobLogIndex::build(known_logs, jobs_dir);
    parse_squeue_pipe_output_with_index(raw, &index)
}

/// Parse `sacct -X -n -P -o JobID,JobName,Partition,State,ExitCode,Elapsed --starttime=now-24hours`.
pub fn parse_sacct_recent_output(raw: &str, log_index: &JobLogIndex) -> Vec<SlurmRecentJobInfo> {
    let mut jobs = Vec::new();
    let mut seen = std::collections::HashSet::new();
    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols: Vec<&str> = trimmed.splitn(6, '|').collect();
        if cols.len() < 6 {
            continue;
        }
        let job_id = cols[0].trim().to_string();
        if job_id.is_empty() || !seen.insert(job_id.clone()) {
            continue;
        }
        let raw_state = cols[3].trim();
        let primary_upper = raw_state
            .split_whitespace()
            .next()
            .unwrap_or("")
            .trim_end_matches('+')
            .to_ascii_uppercase();
        // Skip currently active / in-flight jobs (already shown in squeue)
        if matches!(
            primary_upper.as_str(),
            "RUNNING"
                | "PENDING"
                | "COMPLETING"
                | "CONFIGURING"
                | "SUSPENDED"
                | "REQUEUED"
                | "STAGE_OUT"
        ) {
            continue;
        }
        let log_available = log_index.has_logs(&job_id);
        jobs.push(SlurmRecentJobInfo {
            job_id,
            name: cols[1].trim().to_string(),
            partition: cols[2].trim().to_string(),
            state: raw_state.to_string(),
            exit_code: cols[4].trim().to_string(),
            elapsed: cols[5].trim().to_string(),
            log_available,
        });
        if jobs.len() >= MAX_JOBS_RETURNED {
            break;
        }
    }
    // Most recent jobs first
    jobs.reverse();
    jobs
}

fn is_sinfo_unavailable_suffix(state: &str) -> bool {
    state.ends_with('*') || state.ends_with('~')
}

fn sinfo_state_rank(state: &str) -> u8 {
    let s = state.trim().to_ascii_lowercase();
    if is_sinfo_unavailable_suffix(&s) {
        return 0;
    }
    if s.starts_with("idle") {
        5
    } else if s.starts_with("mix") {
        4
    } else if s.starts_with("alloc") {
        3
    } else if s.starts_with("comp") {
        2
    } else if s.starts_with("drng") || s.starts_with("drain") {
        1
    } else {
        0
    }
}

fn parse_numeric_prefix(raw: &str) -> Option<u64> {
    let digits: String = raw
        .trim()
        .chars()
        .take_while(|c| c.is_ascii_digit())
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u64>().ok()
    }
}

/// Parse a Slurm `sinfo` numeric field that may be a single value (`128`, `64+`)
/// or a `min-max` range (`32-128`, `128000-515558+`), returning the upper bound.
fn parse_sinfo_max_numeric(raw: &str) -> Option<u64> {
    raw.trim()
        .split('-')
        .filter_map(parse_numeric_prefix)
        .max()
}

/// Parse and aggregate `sinfo -h -o "%P|%a|%l|%D|%t|%c|%m|%G"` output lines by partition name.
///
/// On clusters like ASU Sol (Slurm 26.05.4), `sinfo` emits 70+ raw rows across ~8 unique
/// partitions because Slurm splits rows by `(partition, node-state, cpus, mem, gres)`.
/// Aggregating by partition ensures default (`htc*`) and specialized partitions are never
/// truncated or hidden.
pub fn parse_sinfo_pipe_output(raw: &str) -> Vec<SlurmPartitionInfo> {
    struct Agg {
        name: String,
        is_default: bool,
        availability: String,
        timelimit: String,
        nodes: u32,
        idle_nodes: u32,
        best_state: String,
        best_state_rank: u8,
        max_cpus_num: Option<u64>,
        cpus_str: String,
        max_mem_num: Option<u64>,
        mem_str: String,
        gres_list: Vec<String>,
    }

    let mut order: Vec<String> = Vec::new();
    let mut map: HashMap<String, Agg> = HashMap::new();

    for line in raw.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let cols: Vec<&str> = trimmed.split('|').collect();
        if cols.len() < 8 {
            continue;
        }
        let raw_name = cols[0].trim();
        let is_default = raw_name.ends_with('*');
        let name = raw_name.trim_end_matches('*').to_string();
        if name.is_empty() {
            continue;
        }
        let avail = cols[1].trim();
        let timelimit = cols[2].trim();
        let row_nodes = cols[3].trim().parse::<u32>().unwrap_or(0);
        let state = cols[4].trim();
        let state_lower = state.to_ascii_lowercase();
        let row_idle =
            if state_lower.starts_with("idle") && !is_sinfo_unavailable_suffix(&state_lower) {
                row_nodes
            } else {
                0
            };
        let cpus_raw = cols[5].trim();
        let mem_raw = cols[6].trim();
        let gres_raw = cols[7].trim();

        let entry = match map.entry(name.clone()) {
            std::collections::hash_map::Entry::Occupied(occ) => occ.into_mut(),
            std::collections::hash_map::Entry::Vacant(vac) => {
                if order.len() >= MAX_PARTITIONS_RETURNED {
                    continue;
                }
                order.push(name.clone());
                vac.insert(Agg {
                    name: name.clone(),
                    is_default,
                    availability: avail.to_string(),
                    timelimit: timelimit.to_string(),
                    nodes: 0,
                    idle_nodes: 0,
                    best_state: state.to_string(),
                    best_state_rank: sinfo_state_rank(state),
                    max_cpus_num: parse_sinfo_max_numeric(cpus_raw),
                    cpus_str: cpus_raw.to_string(),
                    max_mem_num: parse_sinfo_max_numeric(mem_raw),
                    mem_str: mem_raw.to_string(),
                    gres_list: Vec::new(),
                })
            }
        };

        entry.is_default |= is_default;
        if avail.eq_ignore_ascii_case("up") {
            entry.availability = "up".to_string();
        }
        entry.nodes = entry.nodes.saturating_add(row_nodes);
        entry.idle_nodes = entry.idle_nodes.saturating_add(row_idle);

        let rank = sinfo_state_rank(state);
        if rank > entry.best_state_rank {
            entry.best_state_rank = rank;
            entry.best_state = state.to_string();
        }

        if let Some(c_num) = parse_sinfo_max_numeric(cpus_raw) {
            if entry.max_cpus_num.is_none_or(|prev| c_num > prev) {
                entry.max_cpus_num = Some(c_num);
                entry.cpus_str = c_num.to_string();
            }
        }
        if let Some(m_num) = parse_sinfo_max_numeric(mem_raw) {
            if entry.max_mem_num.is_none_or(|prev| m_num > prev) {
                entry.max_mem_num = Some(m_num);
                entry.mem_str = m_num.to_string();
            }
        }
        if !gres_raw.is_empty() && gres_raw != "(null)" && !gres_raw.eq_ignore_ascii_case("none") {
            for spec in gres_raw.split(',') {
                let s = spec.trim();
                if !s.is_empty()
                    && s != "(null)"
                    && !s.eq_ignore_ascii_case("none")
                    && !entry.gres_list.iter().any(|g| g == s)
                {
                    entry.gres_list.push(s.to_string());
                }
            }
        }
    }

    order
        .into_iter()
        .filter_map(|k| map.remove(&k))
        .map(|agg| {
            let gres = if agg.gres_list.is_empty() {
                "none".to_string()
            } else {
                agg.gres_list.join(", ")
            };
            SlurmPartitionInfo {
                name: agg.name,
                is_default: agg.is_default,
                availability: agg.availability,
                timelimit: agg.timelimit,
                nodes: agg.nodes,
                idle_nodes: agg.idle_nodes,
                state: agg.best_state,
                cpus_per_node: agg.cpus_str,
                memory_mb: agg.mem_str,
                gres,
            }
        })
        .collect()
}

/// Parse `sbatch --parsable` stdout (e.g. `3004123` or `3004123;sol`).
pub fn parse_sbatch_job_id(stdout: &str) -> Result<String, String> {
    let lines: Vec<&str> = stdout
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty())
        .collect();
    for line in lines.iter().rev() {
        let candidate = line.split(';').next().unwrap_or("").trim();
        if validate_job_id(candidate).is_ok() {
            return Ok(candidate.to_string());
        }
        if let Some(last) = line.split_whitespace().last() {
            if validate_job_id(last).is_ok() {
                return Ok(last.to_string());
            }
        }
    }
    let preview = lines.first().copied().unwrap_or("");
    Err(format!(
        "Unexpected sbatch output (could not parse job ID): {preview}"
    ))
}

pub fn validate_job_id(raw: &str) -> Result<String, String> {
    if has_disallowed_raw_char(raw) {
        return Err(
            "Invalid job ID: control characters, null bytes, and non-space whitespace are not permitted"
                .to_string(),
        );
    }
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 32 {
        return Err("Invalid job ID: must be 1..=32 characters".to_string());
    }
    let valid_shape = match trimmed.split_once('_') {
        None => trimmed.bytes().all(|b| b.is_ascii_digit()),
        Some((job, task)) => {
            !job.is_empty()
                && !task.is_empty()
                && job.bytes().all(|b| b.is_ascii_digit())
                && task.bytes().all(|b| b.is_ascii_digit())
        }
    };
    if !valid_shape {
        return Err(
            "Invalid job ID: must contain only ASCII digits (and optional '_<task>' array suffix)"
                .to_string(),
        );
    }
    Ok(trimmed.to_string())
}

fn find_job_log_files_for_record(
    job_id: &str,
    known_record: Option<&SubmittedJobRecord>,
    jobs_dir: &Path,
) -> Result<(Option<PathBuf>, Option<PathBuf>), String> {
    let allowed = build_allowed_slurm_roots(jobs_dir);

    if let Some(rec) = known_record {
        let out = rec
            .log_path
            .exists()
            .then(|| std::fs::canonicalize(&rec.log_path).ok())
            .flatten()
            .filter(|p| security::is_within_allowed_roots(p, &allowed));
        let err = rec
            .err_path
            .exists()
            .then(|| std::fs::canonicalize(&rec.err_path).ok())
            .flatten()
            .filter(|p| security::is_within_allowed_roots(p, &allowed));
        return Ok((out, err));
    }

    // Check persisted metadata file `<jobs_dir>/<job_id>.meta.json` with canonical confinement,
    // size cap, and job_id verification.
    if let Ok(jobs_dir_canon) = std::fs::canonicalize(jobs_dir) {
        let meta_path = jobs_dir_canon.join(format!("{job_id}.meta.json"));
        if let Some(rec) = read_validated_meta_record(&jobs_dir_canon, &meta_path, job_id) {
            let out = rec
                .log_path
                .exists()
                .then(|| std::fs::canonicalize(&rec.log_path).ok())
                .flatten()
                .filter(|p| security::is_within_allowed_roots(p, &allowed));
            let err = rec
                .err_path
                .exists()
                .then(|| std::fs::canonicalize(&rec.err_path).ok())
                .flatten()
                .filter(|p| security::is_within_allowed_roots(p, &allowed));
            return Ok((out, err));
        }
    }

    // Scan jobs_dir for `*-<job_id>.out` / `slurm-<job_id>.out` and `.err`
    let mut stdout_found = None;
    let mut stderr_found = None;
    let suffix_out = format!("-{job_id}.out");
    let suffix_err = format!("-{job_id}.err");
    if let Ok(entries) = std::fs::read_dir(jobs_dir) {
        for entry in entries.flatten().take(MAX_JOBS_DIR_SCAN_ENTRIES) {
            let path = entry.path();
            if !path.is_file() {
                continue;
            }
            let Some(fname) = path.file_name().and_then(|s| s.to_str()) else {
                continue;
            };
            if fname.ends_with(&suffix_out) || fname == format!("slurm-{job_id}.out") {
                if let Ok(canon) = std::fs::canonicalize(&path) {
                    if security::is_within_allowed_roots(&canon, &allowed) {
                        stdout_found = Some(canon);
                    }
                }
            } else if fname.ends_with(&suffix_err) || fname == format!("slurm-{job_id}.err") {
                if let Ok(canon) = std::fs::canonicalize(&path) {
                    if security::is_within_allowed_roots(&canon, &allowed) {
                        stderr_found = Some(canon);
                    }
                }
            }
        }
    }

    Ok((stdout_found, stderr_found))
}

fn read_bounded_tail(
    path: &Path,
    tail_lines: usize,
    max_bytes: usize,
) -> Result<(String, bool), String> {
    let mut file = std::fs::File::open(path)
        .map_err(|e| format!("Failed to open log file: {e}"))?;
    let file_len = file
        .metadata()
        .map_err(|e| format!("Failed to inspect log file: {e}"))?
        .len();

    let max_bytes_u64 = max_bytes as u64;
    let mut truncated = false;
    if file_len > max_bytes_u64 {
        file.seek(SeekFrom::Start(file_len - max_bytes_u64))
            .map_err(|e| format!("Failed to seek log file: {e}"))?;
        truncated = true;
    }

    let mut buf = Vec::with_capacity((file_len.min(max_bytes_u64)) as usize);
    file.take(max_bytes_u64)
        .read_to_end(&mut buf)
        .map_err(|e| format!("Failed to read log file: {e}"))?;

    // When seeking into the middle of a file, drop the partial leading UTF-8 codepoint/line
    // up to and including the first newline so the tail begins on a clean line boundary.
    let slice_bytes: &[u8] = if truncated {
        if let Some(pos) = buf.iter().position(|&b| b == b'\n') {
            &buf[pos + 1..]
        } else {
            &buf
        }
    } else {
        &buf
    };

    let text = String::from_utf8_lossy(slice_bytes).into_owned();
    let lines: Vec<&str> = text.lines().collect();
    if lines.len() > tail_lines {
        truncated = true;
        let slice = &lines[lines.len() - tail_lines..];
        Ok((slice.join("\n"), truncated))
    } else {
        Ok((text, truncated))
    }
}

/// `GET /api/cluster/status`
pub async fn cluster_status_handler(State(state): State<AppState>) -> Response {
    let backend_for_probe = state.slurm_cluster.backend.clone();
    let probe_res = tokio::task::spawn_blocking(move || {
        let binaries = backend_for_probe.probe_binaries();
        let mut sys = System::new().ok();
        if let Some(s) = sys.as_mut() {
            s.refresh_memory();
        }
        let cpu_cores = std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1);
        let ram_total_mb = sys.as_ref().map_or(0, |s| s.total_memory()) / (1024 * 1024);
        let ram_available_mb = sys.as_ref().map_or(0, |s| s.available_memory()) / (1024 * 1024);
        let hostname = System::host_name().unwrap_or_else(|_| "localhost".to_string());
        (binaries, cpu_cores, ram_total_mb, ram_available_mb, hostname)
    })
    .await;

    let (binaries, cpu_cores, ram_total_mb, ram_available_mb, hostname) = match probe_res {
        Ok(v) => v,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to probe host cluster status: {e}"),
            );
        }
    };

    let mut warnings = Vec::new();
    let mut partitions = Vec::new();
    let mut active_jobs = Vec::new();
    let mut recent_jobs = Vec::new();

    let sinfo_fut = async {
        if binaries.sinfo {
            Some(state.slurm_cluster.backend.query_sinfo().await)
        } else {
            None
        }
    };
    let squeue_fut = async {
        if binaries.squeue {
            Some(state.slurm_cluster.backend.query_squeue().await)
        } else {
            None
        }
    };
    let sacct_fut = async {
        if binaries.sacct {
            Some(state.slurm_cluster.backend.query_sacct_recent().await)
        } else {
            None
        }
    };

    let known = state
        .slurm_cluster
        .submitted_jobs
        .read()
        .map(|g| g.clone())
        .unwrap_or_default();
    let jobs_dir = state.slurm_cluster.jobs_dir.clone();
    let log_index_fut = tokio::task::spawn_blocking(move || JobLogIndex::build(&known, &jobs_dir));

    let (sinfo_res, squeue_res, sacct_res, log_index_res) =
        tokio::join!(sinfo_fut, squeue_fut, sacct_fut, log_index_fut);

    let log_index = log_index_res.unwrap_or_default();

    let mut sinfo_ok = false;
    let mut squeue_ok = false;
    let mut sacct_ok = false;

    if let Some(res) = sinfo_res {
        match res {
            Ok(out) => {
                sinfo_ok = true;
                partitions = parse_sinfo_pipe_output(&out);
            }
            Err(e) => warnings.push(format!("sinfo unavailable: {e}")),
        }
    }

    if let Some(res) = squeue_res {
        match res {
            Ok(out) => {
                squeue_ok = true;
                active_jobs = parse_squeue_pipe_output_with_index(&out, &log_index);
            }
            Err(e) => warnings.push(format!("squeue unavailable: {e}")),
        }
    }

    if let Some(res) = sacct_res {
        match res {
            Ok(out) => {
                sacct_ok = true;
                recent_jobs = parse_sacct_recent_output(&out, &log_index);
            }
            Err(e) => {
                // Only warn if it wasn't simply an unimplemented mock backend default
                if !e.contains("not supported by backend") {
                    warnings.push(format!("sacct unavailable: {e}"));
                }
            }
        }
    }

    let slurm_available = if binaries.sinfo || binaries.squeue {
        sinfo_ok || squeue_ok || sacct_ok
    } else {
        binaries.any_available()
    };

    let resp = ClusterStatusResponse {
        slurm_available,
        binaries,
        hostname,
        cpu_cores,
        ram_total_mb,
        ram_available_mb,
        workspace_jobs_dir: format!(
            "workspace://{}",
            security::sanitized_path_label(&state.slurm_cluster.jobs_dir)
        ),
        partitions,
        active_jobs,
        recent_jobs,
        warnings,
    };

    (StatusCode::OK, Json(resp)).into_response()
}

/// Result of attempting to dispatch a validated `sbatch` spec via `SlurmClusterState`.
#[derive(Debug, Clone)]
pub enum SlurmDispatchOutcome {
    Submitted(SbatchSubmitResponse),
    SlurmUnavailable {
        preview: SbatchPreviewResponse,
        script_path: Option<String>,
        reason: String,
    },
    Failed {
        status: StatusCode,
        message: String,
    },
}

/// Live queue and log-tail snapshot for a single Slurm job ID.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SlurmJobLiveStatus {
    pub job_id: String,
    pub slurm_available: bool,
    pub binaries: SlurmBinariesStatus,
    pub queue_state: String,
    #[serde(default)]
    pub exit_code: Option<String>,
    pub queue_job: Option<SlurmJobInfo>,
    pub script_path: Option<String>,
    pub log_available: bool,
    pub stdout_path: Option<String>,
    pub stderr_path: Option<String>,
    pub stdout_tail: String,
    pub stderr_tail: String,
    pub warnings: Vec<String>,
}

/// Validate an `SbatchPreviewRequest` and render its reproducible `sbatch` script.
pub fn preview_sbatch_for_spec(
    req: &SbatchPreviewRequest,
    default_jobs_dir: &Path,
) -> Result<SbatchPreviewResponse, String> {
    let spec = validate_sbatch_spec(req, default_jobs_dir)?;
    let (script, estimated_command, warnings) = render_sbatch_script(&spec)?;
    Ok(SbatchPreviewResponse {
        toolkit: spec.toolkit,
        job_name: spec.job_name.clone(),
        partition: spec.partition,
        qos: spec.qos,
        nodes: spec.nodes,
        ntasks_per_node: spec.ntasks_per_node,
        cpus_per_task: spec.cpus_per_task,
        mem_gb: spec.mem_gb,
        gpus: spec.gpus,
        walltime: spec.walltime,
        output_dir: spec.output_dir.to_string_lossy().to_string(),
        working_dir: spec.working_dir.to_string_lossy().to_string(),
        script_filename: format!("{}.sbatch", spec.job_name),
        script,
        estimated_command,
        warnings,
    })
}

/// Dispatch a validated `SbatchPreviewRequest` through `SlurmClusterState`.
///
/// When `sbatch` is unavailable on the host, gracefully writes a ready-to-run script
/// artifact into the confined workspace directory (if writable) and returns
/// `SlurmDispatchOutcome::SlurmUnavailable` instead of panicking or erroring.
pub async fn dispatch_sbatch_spec(
    cluster: &SlurmClusterState,
    req: &SbatchPreviewRequest,
) -> SlurmDispatchOutcome {
    dispatch_sbatch_spec_with_options(cluster, req, true).await
}

async fn dispatch_sbatch_spec_with_options(
    cluster: &SlurmClusterState,
    req: &SbatchPreviewRequest,
    write_offline_script: bool,
) -> SlurmDispatchOutcome {
    enum PrepOutcome {
        Ready {
            spec: ValidatedSbatchSpec,
            script: String,
            script_path: PathBuf,
            now_ms: u64,
        },
        Unavailable {
            preview: SbatchPreviewResponse,
            script_path: Option<String>,
        },
    }

    let req_owned = req.clone();
    let jobs_dir = cluster.jobs_dir.clone();
    let backend_for_probe = cluster.backend.clone();
    let prep_res = tokio::task::spawn_blocking(move || {
        let mut spec = validate_sbatch_spec(&req_owned, &jobs_dir)
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

        let binaries = backend_for_probe.probe_binaries();
        if !binaries.sbatch {
            let (script, estimated_command, warnings) =
                render_sbatch_script(&spec).map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
            let script_filename = format!("{}.sbatch", spec.job_name);
            let mut written_path: Option<String> = None;

            if write_offline_script {
                let allowed = build_allowed_slurm_roots(&jobs_dir);
                if verify_nearest_ancestor_within_roots(&jobs_dir, &allowed, "jobs_dir").is_ok()
                    && std::fs::create_dir_all(&jobs_dir).is_ok()
                {
                    let allowed_after_jobs = build_allowed_slurm_roots(&jobs_dir);
                    if verify_nearest_ancestor_within_roots(
                        &spec.output_dir,
                        &allowed_after_jobs,
                        "output_dir",
                    )
                    .is_ok()
                        && std::fs::create_dir_all(&spec.output_dir).is_ok()
                    {
                        if let Ok(canon_out) = std::fs::canonicalize(&spec.output_dir) {
                            let clean_out = security::strip_windows_verbatim_prefix(canon_out);
                            if security::is_within_allowed_roots(&clean_out, &allowed_after_jobs)
                                && validate_sbatch_dir_path(&clean_out).is_ok()
                            {
                                let now_ms = SystemTime::now()
                                    .duration_since(UNIX_EPOCH)
                                    .unwrap_or_default()
                                    .as_millis() as u64;
                                let pid = std::process::id();
                                if let Ok(p) = write_unique_sbatch_script(
                                    &clean_out,
                                    &spec.job_name,
                                    now_ms,
                                    pid,
                                    script.as_bytes(),
                                ) {
                                    written_path = Some(p.to_string_lossy().to_string());
                                }
                            }
                        }
                    }
                }
            }

            let preview = SbatchPreviewResponse {
                toolkit: spec.toolkit,
                job_name: spec.job_name,
                partition: spec.partition,
                qos: spec.qos,
                nodes: spec.nodes,
                ntasks_per_node: spec.ntasks_per_node,
                cpus_per_task: spec.cpus_per_task,
                mem_gb: spec.mem_gb,
                gpus: spec.gpus,
                walltime: spec.walltime,
                output_dir: spec.output_dir.to_string_lossy().to_string(),
                working_dir: spec.working_dir.to_string_lossy().to_string(),
                script_filename,
                script,
                estimated_command,
                warnings,
            };
            return Ok(PrepOutcome::Unavailable {
                preview,
                script_path: written_path,
            });
        }

        // Verify nearest existing ancestor of jobs_dir, output_dir, and working_dir BEFORE calling
        // create_dir_all to prevent symlink-escape directory creation outside allowed workspace roots.
        let allowed = build_allowed_slurm_roots(&jobs_dir);
        verify_nearest_ancestor_within_roots(&jobs_dir, &allowed, "jobs_dir")
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
        std::fs::create_dir_all(&jobs_dir).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to prepare workspace jobs directory: {e}"),
            )
        })?;

        let allowed_after_jobs = build_allowed_slurm_roots(&jobs_dir);
        verify_nearest_ancestor_within_roots(&spec.output_dir, &allowed_after_jobs, "output_dir")
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
        std::fs::create_dir_all(&spec.output_dir).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to prepare job output directory: {e}"),
            )
        })?;

        if spec.working_dir != spec.output_dir {
            verify_nearest_ancestor_within_roots(
                &spec.working_dir,
                &allowed_after_jobs,
                "working_dir",
            )
            .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
            std::fs::create_dir_all(&spec.working_dir).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to prepare job working directory: {e}"),
                )
            })?;
        }

        // Re-verify canonicalized output_dir and working_dir stay inside allowed workspace roots and have no unsafe chars.
        let canon_out_dir = match std::fs::canonicalize(&spec.output_dir) {
            Ok(p) => {
                let clean = security::strip_windows_verbatim_prefix(p);
                if security::is_within_allowed_roots(&clean, &allowed_after_jobs) {
                    clean
                } else {
                    return Err((
                        StatusCode::BAD_REQUEST,
                        "Invalid output_dir: resolved path is outside allowed workspace roots"
                            .to_string(),
                    ));
                }
            }
            Err(e) => {
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to canonicalize job output directory: {e}"),
                ));
            }
        };
        validate_sbatch_dir_path(&canon_out_dir).map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

        let canon_work_dir = if spec.working_dir == spec.output_dir {
            canon_out_dir.clone()
        } else {
            let p = match std::fs::canonicalize(&spec.working_dir) {
                Ok(p) => {
                    let clean = security::strip_windows_verbatim_prefix(p);
                    if security::is_within_allowed_roots(&clean, &allowed_after_jobs) {
                        clean
                    } else {
                        return Err((
                            StatusCode::BAD_REQUEST,
                            "Invalid working_dir: resolved path is outside allowed workspace roots"
                                .to_string(),
                        ));
                    }
                }
                Err(e) => {
                    return Err((
                        StatusCode::INTERNAL_SERVER_ERROR,
                        format!("Failed to canonicalize job working directory: {e}"),
                    ));
                }
            };
            validate_sbatch_dir_path(&p).map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
            p
        };

        spec.output_dir = canon_out_dir;
        spec.working_dir = canon_work_dir;

        let (script, _cmd, _warnings) =
            render_sbatch_script(&spec).map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;
        let now_ms = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64;
        let pid = std::process::id();
        let script_path = write_unique_sbatch_script(
            &spec.output_dir,
            &spec.job_name,
            now_ms,
            pid,
            script.as_bytes(),
        )
        .map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to write sbatch script: {e}"),
            )
        })?;

        Ok(PrepOutcome::Ready {
            spec,
            script,
            script_path,
            now_ms,
        })
    })
    .await;

    let (spec, script, script_path, now_ms) = match prep_res {
        Ok(Ok(PrepOutcome::Ready {
            spec,
            script,
            script_path,
            now_ms,
        })) => (spec, script, script_path, now_ms),
        Ok(Ok(PrepOutcome::Unavailable {
            preview,
            script_path,
        })) => {
            return SlurmDispatchOutcome::SlurmUnavailable {
                preview,
                script_path,
                reason: "Slurm sbatch is not available on this host; ready-to-run sbatch script artifact saved for HPC login node submission.".to_string(),
            };
        }
        Ok(Err((status, message))) => {
            return SlurmDispatchOutcome::Failed { status, message };
        }
        Err(e) => {
            return SlurmDispatchOutcome::Failed {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                message: format!("Failed to prepare sbatch submission: {e}"),
            };
        }
    };

    let _permit = match tokio::time::timeout(
        SLURM_MUTATION_SEMAPHORE_TIMEOUT,
        cluster.mutation_semaphore.acquire(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        Ok(Err(_)) => {
            let _ = tokio::fs::remove_file(&script_path).await;
            return SlurmDispatchOutcome::Failed {
                status: StatusCode::INTERNAL_SERVER_ERROR,
                message: "Slurm submission concurrency limiter closed".to_string(),
            };
        }
        Err(_) => {
            let _ = tokio::fs::remove_file(&script_path).await;
            return SlurmDispatchOutcome::Failed {
                status: StatusCode::TOO_MANY_REQUESTS,
                message: "Slurm submission queue busy; retry shortly".to_string(),
            };
        }
    };

    let raw_out = match cluster.backend.submit_sbatch(&script_path).await {
        Ok(s) => s,
        Err(e) => {
            let _ = tokio::fs::remove_file(&script_path).await;
            return SlurmDispatchOutcome::Failed {
                status: StatusCode::BAD_GATEWAY,
                message: format!("Slurm sbatch submission failed: {e}"),
            };
        }
    };

    let job_id = match parse_sbatch_job_id(&raw_out) {
        Ok(id) => id,
        Err(e) => {
            let _ = tokio::fs::remove_file(&script_path).await;
            return SlurmDispatchOutcome::Failed {
                status: StatusCode::BAD_GATEWAY,
                message: e,
            };
        }
    };

    let log_path = spec
        .output_dir
        .join(format!("halosight-{}-{job_id}.out", spec.job_name));
    let err_path = spec
        .output_dir
        .join(format!("halosight-{}-{job_id}.err", spec.job_name));

    let record = SubmittedJobRecord {
        job_id: job_id.clone(),
        job_name: spec.job_name.clone(),
        toolkit: spec.toolkit.clone(),
        script_path: script_path.clone(),
        log_path: log_path.clone(),
        err_path: err_path.clone(),
        submitted_at_ms: now_ms,
    };

    let evicted = cluster.record_submitted_job_in_memory(record.clone());
    let meta_json_opt = serde_json::to_vec_pretty(&record).ok();
    if meta_json_opt.is_some() || !evicted.is_empty() {
        let meta_jobs_dir = cluster.jobs_dir.clone();
        let meta_job_id = job_id.clone();
        let _ = tokio::task::spawn_blocking(move || {
            prune_evicted_job_files(&meta_jobs_dir, evicted);
            if let Some(meta_json) = meta_json_opt {
                let meta_path = meta_jobs_dir.join(format!("{meta_job_id}.meta.json"));
                let seq = SCRIPT_SUBMIT_SEQ.fetch_add(1, Ordering::Relaxed);
                let tmp_path = meta_jobs_dir.join(format!(
                    "{meta_job_id}.meta.json.tmp.{}.{seq}",
                    std::process::id()
                ));
                match std::fs::OpenOptions::new()
                    .write(true)
                    .create_new(true)
                    .open(&tmp_path)
                {
                    Ok(mut f) => {
                        if f.write_all(&meta_json).is_ok() && f.flush().is_ok() {
                            if let Err(e) = std::fs::rename(&tmp_path, &meta_path) {
                                let _ = std::fs::remove_file(&tmp_path);
                                tracing::warn!(
                                    "Failed to persist Slurm job metadata {meta_job_id}: {e}"
                                );
                            }
                        } else {
                            let _ = std::fs::remove_file(&tmp_path);
                        }
                    }
                    Err(e) => {
                        tracing::warn!(
                            "Failed to create Slurm job metadata temp file {meta_job_id}: {e}"
                        );
                    }
                }
            }
        })
        .await;
    }

    SlurmDispatchOutcome::Submitted(SbatchSubmitResponse {
        job_id,
        job_name: spec.job_name,
        toolkit: spec.toolkit,
        script_path: script_path.to_string_lossy().to_string(),
        log_path: log_path.to_string_lossy().to_string(),
        err_path: err_path.to_string_lossy().to_string(),
        script,
    })
}

/// Parse `sacct -j <id> -X -n -P -o JobID,State,ExitCode` output for a specific `job_id`.
///
/// Supports both regular job IDs (`12345`) and Slurm array task IDs (`12345_7`).
/// Returns `(normalized_state, exit_code)` where `completed` is only returned when
/// Slurm reports `COMPLETED` and `ExitCode` is `0:0` (or absent).
pub fn parse_sacct_job_state(output: &str, job_id: &str) -> Option<(String, Option<String>)> {
    for raw_line in output.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        let mut cols = line.split('|');
        let id = cols.next()?.trim();
        if id != job_id {
            continue;
        }
        let raw_state = cols.next()?.trim();
        if raw_state.is_empty() {
            continue;
        }
        let primary_state = raw_state
            .split_whitespace()
            .next()
            .unwrap_or(raw_state)
            .trim_end_matches('+')
            .to_ascii_lowercase();
        let exit_code = cols
            .next()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(str::to_string);
        let normalized_state = if primary_state == "completed" {
            match exit_code.as_deref() {
                Some(code) if code != "0:0" => "failed".to_string(),
                _ => "completed".to_string(),
            }
        } else {
            primary_state
        };
        return Some((normalized_state, exit_code));
    }
    None
}

/// Query live Slurm queue state and bounded log tail for a specific `job_id`.
pub async fn query_slurm_job_live_status(
    cluster: &SlurmClusterState,
    job_id: &str,
) -> SlurmJobLiveStatus {
    let job_id = match validate_job_id(job_id) {
        Ok(id) => id,
        Err(msg) => {
            return SlurmJobLiveStatus {
                job_id: job_id.to_string(),
                slurm_available: false,
                binaries: SlurmBinariesStatus::default(),
                queue_state: "invalid_job_id".to_string(),
                exit_code: None,
                queue_job: None,
                script_path: None,
                log_available: false,
                stdout_path: None,
                stderr_path: None,
                stdout_tail: String::new(),
                stderr_tail: String::new(),
                warnings: vec![msg],
            };
        }
    };
    let backend_for_probe = cluster.backend.clone();
    let binaries = tokio::task::spawn_blocking(move || backend_for_probe.probe_binaries())
        .await
        .unwrap_or_default();
    let slurm_available = binaries.any_available();
    let mut warnings = Vec::new();
    let mut queue_job: Option<SlurmJobInfo> = None;
    let mut squeue_succeeded = false;

    let known_record = cluster.get_submitted_job(&job_id);
    let script_path = known_record
        .as_ref()
        .map(|r| security::sanitized_path_label(&r.script_path));

    if binaries.squeue {
        match cluster.backend.query_squeue().await {
            Ok(out) => {
                squeue_succeeded = true;
                let known = cluster
                    .submitted_jobs
                    .read()
                    .map(|g| g.clone())
                    .unwrap_or_default();
                let jobs_dir = cluster.jobs_dir.clone();
                let job_id_match = job_id.clone();
                queue_job = tokio::task::spawn_blocking(move || {
                    let jobs = parse_squeue_pipe_output(&out, &known, &jobs_dir);
                    jobs.into_iter().find(|j| j.job_id == job_id_match)
                })
                .await
                .unwrap_or(None);
            }
            Err(e) => warnings.push(format!("squeue query failed: {e}")),
        }
    }

    let known_record_for_logs = known_record.clone();
    let jobs_dir_for_logs = cluster.jobs_dir.clone();
    let job_id_owned = job_id.clone();
    let (stdout_path, stderr_path, stdout_tail, stderr_tail) =
        tokio::task::spawn_blocking(move || {
            let (out_p, err_p) = find_job_log_files_for_record(
                &job_id_owned,
                known_record_for_logs.as_ref(),
                &jobs_dir_for_logs,
            )
            .unwrap_or((None, None));
            let out_tail = out_p
                .as_deref()
                .and_then(|p| read_bounded_tail(p, 40, 8 * 1024).ok())
                .map(|(text, _)| text)
                .unwrap_or_default();
            let err_tail = err_p
                .as_deref()
                .and_then(|p| read_bounded_tail(p, 40, 8 * 1024).ok())
                .map(|(text, _)| text)
                .unwrap_or_default();
            (out_p, err_p, out_tail, err_tail)
        })
        .await
        .unwrap_or((None, None, String::new(), String::new()));
    let log_available = stdout_path.is_some() || stderr_path.is_some();

    let mut exit_code: Option<String> = None;
    let queue_state = if let Some(ref j) = queue_job {
        j.state.to_ascii_lowercase()
    } else if !slurm_available {
        "slurm_unavailable".to_string()
    } else {
        let mut sacct_state: Option<String> = None;
        if binaries.sacct {
            match cluster.backend.query_sacct(&job_id).await {
                Ok(out) => {
                    if let Some((st, code)) = parse_sacct_job_state(&out, &job_id) {
                        sacct_state = Some(st);
                        exit_code = code;
                    }
                }
                Err(e) => warnings.push(format!("sacct query failed: {e}")),
            }
        }
        if let Some(st) = sacct_state {
            st
        } else if squeue_succeeded {
            // Do not infer success from log file presence alone: Slurm creates stdout/stderr
            // files on job start regardless of whether the job failed, timed out, or was cancelled.
            "exited_unknown".to_string()
        } else {
            "unknown".to_string()
        }
    };

    SlurmJobLiveStatus {
        job_id,
        slurm_available,
        binaries,
        queue_state,
        exit_code,
        queue_job,
        script_path,
        log_available,
        stdout_path: stdout_path.map(|p| security::sanitized_path_label(&p)),
        stderr_path: stderr_path.map(|p| security::sanitized_path_label(&p)),
        stdout_tail,
        stderr_tail,
        warnings,
    }
}

/// `POST /api/cluster/sbatch/preview`
pub async fn sbatch_preview_handler(
    State(state): State<AppState>,
    Json(req): Json<SbatchPreviewRequest>,
) -> Response {
    let jobs_dir = state.slurm_cluster.jobs_dir.clone();
    let res = tokio::task::spawn_blocking(move || preview_sbatch_for_spec(&req, &jobs_dir)).await;
    match res {
        Ok(Ok(resp)) => (StatusCode::OK, Json(resp)).into_response(),
        Ok(Err(msg)) => json_error(StatusCode::BAD_REQUEST, msg),
        Err(e) => json_error(
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to validate sbatch preview: {e}"),
        ),
    }
}

fn write_unique_sbatch_script(
    dir: &Path,
    job_name: &str,
    now_ms: u64,
    pid: u32,
    bytes: &[u8],
) -> Result<PathBuf, std::io::Error> {
    for _ in 0..32 {
        let seq = SCRIPT_SUBMIT_SEQ.fetch_add(1, Ordering::Relaxed);
        let candidate = dir.join(format!("{job_name}_{now_ms}_{pid}_{seq}.sbatch"));
        match std::fs::OpenOptions::new()
            .write(true)
            .create_new(true)
            .open(&candidate)
        {
            Ok(mut file) => {
                file.write_all(bytes)?;
                file.flush()?;
                return Ok(candidate);
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Exhausted attempts to allocate unique sbatch script filename",
    ))
}

/// `POST /api/cluster/sbatch/submit`
pub async fn sbatch_submit_handler(
    State(state): State<AppState>,
    Json(req): Json<SbatchSubmitRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return json_error(StatusCode::FORBIDDEN, reason);
    }

    if !req.confirm {
        return json_error(
            StatusCode::BAD_REQUEST,
            "Explicit confirmation required: review the sbatch preview and pass confirm=true to submit",
        );
    }

    match dispatch_sbatch_spec_with_options(&state.slurm_cluster, &req.spec, false).await {
        SlurmDispatchOutcome::Submitted(resp) => (StatusCode::OK, Json(resp)).into_response(),
        SlurmDispatchOutcome::SlurmUnavailable { .. } => json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Slurm sbatch is not available on this host; download or copy the preview script to run on an HPC login node",
        ),
        SlurmDispatchOutcome::Failed { status, message } => json_error(status, message),
    }
}

/// `POST /api/cluster/jobs/{id}/cancel`
pub async fn job_cancel_handler(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return json_error(StatusCode::FORBIDDEN, reason);
    }

    let job_id = match validate_job_id(&raw_id) {
        Ok(id) => id,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let cluster_for_check = state.slurm_cluster.clone();
    let job_id_for_check = job_id.clone();
    let (is_tracked, binaries) = match tokio::task::spawn_blocking(move || {
        let tracked = cluster_for_check.is_tracked_job_sync(&job_id_for_check);
        let bins = cluster_for_check.backend.probe_binaries();
        (tracked, bins)
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to verify Slurm job state: {e}"),
            );
        }
    };

    if !is_tracked {
        return json_error(
            StatusCode::FORBIDDEN,
            format!(
                "Refusing to cancel untracked Slurm job {job_id}: only jobs submitted by this HaloSight workspace may be cancelled"
            ),
        );
    }

    if !binaries.scancel {
        return json_error(
            StatusCode::SERVICE_UNAVAILABLE,
            "Slurm scancel is not available on this host",
        );
    }

    let _permit = match tokio::time::timeout(
        SLURM_MUTATION_SEMAPHORE_TIMEOUT,
        state.slurm_cluster.mutation_semaphore.acquire(),
    )
    .await
    {
        Ok(Ok(permit)) => permit,
        Ok(Err(_)) => {
            return json_error(
                StatusCode::INTERNAL_SERVER_ERROR,
                "Slurm cancellation concurrency limiter closed",
            );
        }
        Err(_) => {
            return json_error(
                StatusCode::TOO_MANY_REQUESTS,
                "Slurm cancellation queue busy; retry shortly",
            );
        }
    };

    match state.slurm_cluster.backend.cancel_job(&job_id).await {
        Ok(out) => (
            StatusCode::OK,
            Json(serde_json::json!({
                "job_id": job_id,
                "cancelled": true,
                "message": if out.trim().is_empty() {
                    format!("Cancellation requested for Slurm job {job_id}")
                } else {
                    out.trim().to_string()
                }
            })),
        )
            .into_response(),
        Err(e) => json_error(
            StatusCode::BAD_GATEWAY,
            format!("Slurm scancel failed for job {job_id}: {e}"),
        ),
    }
}

/// `GET /api/cluster/jobs/{id}/logs`
pub async fn job_logs_handler(
    State(state): State<AppState>,
    AxumPath(raw_id): AxumPath<String>,
    Query(query): Query<JobLogsQuery>,
) -> Response {
    let job_id = match validate_job_id(&raw_id) {
        Ok(id) => id,
        Err(msg) => return json_error(StatusCode::BAD_REQUEST, msg),
    };

    let tail_lines = query
        .tail_lines
        .unwrap_or(DEFAULT_TAIL_LINES)
        .clamp(1, MAX_TAIL_LINES);
    let max_bytes = query
        .max_bytes
        .unwrap_or(DEFAULT_LOG_MAX_BYTES)
        .clamp(1024, MAX_LOG_MAX_BYTES);

    let known_record = state.slurm_cluster.get_submitted_job(&job_id);
    let jobs_dir = state.slurm_cluster.jobs_dir.clone();
    let job_id_for_io = job_id.clone();

    let io_res = tokio::task::spawn_blocking(move || {
        let (stdout_path, stderr_path) =
            find_job_log_files_for_record(&job_id_for_io, known_record.as_ref(), &jobs_dir)
                .map_err(|msg| (StatusCode::BAD_REQUEST, msg))?;

        if stdout_path.is_none() && stderr_path.is_none() {
            return Err((
                StatusCode::NOT_FOUND,
                format!("No stdout/stderr log files found yet for Slurm job {job_id_for_io}"),
            ));
        }

        let (stdout, stdout_truncated) = match stdout_path.as_deref() {
            Some(p) => read_bounded_tail(p, tail_lines, max_bytes)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?,
            None => (String::new(), false),
        };

        let (stderr, stderr_truncated) = match stderr_path.as_deref() {
            Some(p) => read_bounded_tail(p, tail_lines, max_bytes)
                .map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?,
            None => (String::new(), false),
        };

        Ok((
            stdout_path,
            stderr_path,
            stdout,
            stderr,
            stdout_truncated,
            stderr_truncated,
        ))
    })
    .await;

    let (stdout_path, stderr_path, stdout, stderr, stdout_truncated, stderr_truncated) =
        match io_res {
            Ok(Ok(v)) => v,
            Ok(Err((code, msg))) => return json_error(code, msg),
            Err(e) => {
                return json_error(
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to read Slurm job logs: {e}"),
                );
            }
        };

    let resp = JobLogsResponse {
        job_id,
        stdout_path: stdout_path.map(|p| security::sanitized_path_label(&p)),
        stderr_path: stderr_path.map(|p| security::sanitized_path_label(&p)),
        stdout,
        stderr,
        stdout_truncated,
        stderr_truncated,
        tail_lines,
    };

    (StatusCode::OK, Json(resp)).into_response()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn walltime_validation_accepts_valid_and_rejects_bad() {
        assert_eq!(validate_walltime("02:00:00").unwrap(), "02:00:00");
        assert_eq!(validate_walltime("1-12:30:00").unwrap(), "1-12:30:00");
        assert!(validate_walltime("00:00:00").is_err());
        assert!(validate_walltime("02:60:00").is_err());
        assert!(validate_walltime("15-00:00:00").is_err());
        assert!(validate_walltime("01:00:00; rm -rf /").is_err());
    }

    #[test]
    fn injection_attempts_are_rejected() {
        let jobs_dir = std::env::temp_dir().join("halosight-slurm-unit");
        let base = SbatchPreviewRequest {
            toolkit: "yt".to_string(),
            job_name: Some("valid_job".to_string()),
            partition: Some("public".to_string()),
            nodes: Some(1),
            cpus_per_task: Some(8),
            mem_gb: Some(32),
            gpus: Some(0),
            walltime: Some("01:00:00".to_string()),
            ..Default::default()
        };
        assert!(validate_sbatch_spec(&base, &jobs_dir).is_ok());

        // Partition injection
        let mut bad = base.clone();
        bad.partition = Some("public; rm -rf /".to_string());
        assert!(validate_sbatch_spec(&bad, &jobs_dir).is_err());

        // Job name newline injection
        let mut bad = base.clone();
        bad.job_name = Some("job\nrm -rf /".to_string());
        assert!(validate_sbatch_spec(&bad, &jobs_dir).is_err());

        // Output dir traversal
        let mut bad = base.clone();
        bad.output_dir = Some("../../etc".to_string());
        assert!(validate_sbatch_spec(&bad, &jobs_dir).is_err());

        // Input path subshell injection
        let mut bad = base.clone();
        bad.input_path = Some("$(whoami).hdf5".to_string());
        assert!(validate_sbatch_spec(&bad, &jobs_dir).is_err());

        // Custom python shell chaining
        let mut bad = base.clone();
        bad.toolkit = "custom_python".to_string();
        bad.python_command = Some("run.py && curl http://evil.example".to_string());
        assert!(validate_sbatch_spec(&bad, &jobs_dir).is_err());

        // Valid custom python
        let mut good_py = base.clone();
        good_py.toolkit = "custom_python".to_string();
        good_py.python_command = Some("scripts/analyze.py --snap snap_099.hdf5".to_string());
        let spec = validate_sbatch_spec(&good_py, &jobs_dir).unwrap();
        let (script, cmd, _) = render_sbatch_script(&spec).unwrap();
        assert!(cmd.contains("python3 'scripts/analyze.py' '--snap' 'snap_099.hdf5'"));
        assert!(script.contains("#SBATCH --job-name=valid_job"));
    }

    #[test]
    fn squeue_and_sinfo_parsers_handle_sol_format() {
        let jobs_dir = std::env::temp_dir();
        let raw_squeue = "2984551|claude-node|lightwork|RUNNING|7:58:13|12:00:00|1|2|sc001\n\
                          3002537|claude-big|public|PENDING|0:00|1-00:00:00|2|16|(Resources)\n";
        let jobs = parse_squeue_pipe_output(raw_squeue, &HashMap::new(), &jobs_dir);
        assert_eq!(jobs.len(), 2);
        assert_eq!(jobs[0].job_id, "2984551");
        assert_eq!(jobs[0].partition, "lightwork");
        assert_eq!(jobs[0].cpus, 2);
        assert_eq!(jobs[1].state, "PENDING");
        assert_eq!(jobs[1].nodes, 2);

        let raw_sinfo = "public*|up|7-00:00:00|60|mix|128|515558|(null)\n\
                         gpu|up|2-00:00:00|12|idle|48|515582|gpu:a100:4\n";
        let parts = parse_sinfo_pipe_output(raw_sinfo);
        assert_eq!(parts.len(), 2);
        assert_eq!(parts[0].name, "public");
        assert_eq!(parts[0].gres, "none");
        assert_eq!(parts[1].gres, "gpu:a100:4");
    }

    #[test]
    fn parse_sbatch_job_id_handles_parsable_and_standard() {
        assert_eq!(parse_sbatch_job_id("3004123\n").unwrap(), "3004123");
        assert_eq!(parse_sbatch_job_id("3004123;sol\n").unwrap(), "3004123");
        assert_eq!(
            parse_sbatch_job_id("Submitted batch job 998877\n").unwrap(),
            "998877"
        );
        assert!(parse_sbatch_job_id("error: invalid partition").is_err());
    }

    #[test]
    fn job_id_validation_rejects_traversal() {
        assert!(validate_job_id("123456").is_ok());
        assert!(validate_job_id("123456_0").is_ok());
        assert!(validate_job_id("../etc/passwd").is_err());
        assert!(validate_job_id("123;ls").is_err());
        assert!(validate_job_id("").is_err());
    }

    #[test]
    fn unique_sbatch_script_paths_do_not_collide_within_same_ms() {
        let dir = std::env::temp_dir().join(format!(
            "halosight-slurm-uniq-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let p1 = write_unique_sbatch_script(&dir, "same_job", 1234567890, 42, b"script-a").unwrap();
        let p2 = write_unique_sbatch_script(&dir, "same_job", 1234567890, 42, b"script-b").unwrap();
        assert_ne!(p1, p2);
        assert_eq!(std::fs::read_to_string(&p1).unwrap(), "script-a");
        assert_eq!(std::fs::read_to_string(&p2).unwrap(), "script-b");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn audit53b06_submitted_jobs_fifo_eviction_caps_map_and_prunes_disk_files() {
        let dir = crate::test_temp::unique_test_dir("cgs-slurm-evict");
        std::fs::create_dir_all(&dir).unwrap();
        let cluster = SlurmClusterState::new(dir.clone());

        let total = MAX_SUBMITTED_SLURM_JOBS + 5;
        for i in 0..total {
            let job_id = format!("job{i}");
            let script_path = dir.join(format!("{job_id}.sbatch"));
            let meta_path = dir.join(format!("{job_id}.meta.json"));
            std::fs::write(&script_path, "#!/bin/bash\necho hi\n").unwrap();
            let rec = SubmittedJobRecord {
                job_id: job_id.clone(),
                job_name: format!("test-{i}"),
                toolkit: "cloudy".to_string(),
                script_path,
                log_path: dir.join(format!("{job_id}.out")),
                err_path: dir.join(format!("{job_id}.err")),
                submitted_at_ms: i as u64,
            };
            std::fs::write(&meta_path, serde_json::to_vec(&rec).unwrap()).unwrap();
            cluster.record_submitted_job(rec);
        }

        assert_eq!(
            cluster.submitted_jobs.read().unwrap().len(),
            MAX_SUBMITTED_SLURM_JOBS
        );
        // Oldest 5 entries evicted from memory AND pruned from disk
        for i in 0..5 {
            let old_id = format!("job{i}");
            assert!(cluster.get_submitted_job(&old_id).is_none());
            assert!(!dir.join(format!("{old_id}.meta.json")).exists());
            assert!(!dir.join(format!("{old_id}.sbatch")).exists());
        }
        // Newest entry retained in memory and on disk
        let newest = format!("job{}", total - 1);
        assert!(cluster.get_submitted_job(&newest).is_some());
        assert!(dir.join(format!("{newest}.sbatch")).exists());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sinfo_aggregates_70_plus_sol_rows_preserving_default_and_specialized_partitions() {
        let mut lines = Vec::new();
        for i in 0..12 {
            lines.push(format!("public|up|7-00:00:00|2|mix|{}|515558|(null)", 64 + (i % 2) * 64));
        }
        for i in 0..22 {
            let st = if i % 3 == 0 { "idle" } else { "alloc" };
            let gres = if i % 4 == 0 { "gpu:a100:4" } else { "gpu:a30:3" };
            lines.push(format!("general|up|7-00:00:00|1|{st}|128|515582|{gres}"));
        }
        for i in 0..32 {
            let st = if i % 2 == 0 { "idle" } else { "mix" };
            lines.push(format!("htc*|up|4:00:00|1|{st}|64|256000|(null)"));
        }
        lines.push("lightwork|up|12:00:00|4|idle|32|128000|(null)".to_string());
        lines.push("highmem|up|7-00:00:00|2|idle|128|2048000|(null)".to_string());
        lines.push("gaudi|up|2-00:00:00|2|idle|96|512000|hpu:gaudi2:8".to_string());
        lines.push("arm|up|2-00:00:00|2|idle|80|256000|(null)".to_string());
        lines.push("fpga|up|2-00:00:00|1|idle|32|128000|fpga:u280:2".to_string());

        let raw = lines.join("\n");
        let parts = parse_sinfo_pipe_output(&raw);
        assert_eq!(parts.len(), 8);

        let htc = parts.iter().find(|p| p.name == "htc").expect("htc must not be truncated");
        assert!(htc.is_default);
        assert_eq!(htc.nodes, 32);
        assert_eq!(htc.idle_nodes, 16);

        let general = parts.iter().find(|p| p.name == "general").unwrap();
        assert!(!general.is_default);
        assert_eq!(general.nodes, 22);
        assert_eq!(general.gres, "gpu:a100:4, gpu:a30:3");

        assert!(parts.iter().any(|p| p.name == "lightwork"));
        assert!(parts.iter().any(|p| p.name == "highmem" && p.memory_mb == "2048000"));
        assert!(parts.iter().any(|p| p.name == "gaudi" && p.gres == "hpu:gaudi2:8"));
        assert!(parts.iter().any(|p| p.name == "arm"));
        assert!(parts.iter().any(|p| p.name == "fpga"));
    }

    #[test]
    fn sbatch_renders_qos_chdir_ntasks_modules_and_conda_env() {
        let jobs_dir = std::env::temp_dir().join("halosight-slurm-a52b02");
        let req = SbatchPreviewRequest {
            toolkit: "rascas".to_string(),
            job_name: Some("rascas_run".to_string()),
            partition: Some("htc".to_string()),
            qos: Some("debug".to_string()),
            nodes: Some(2),
            ntasks_per_node: Some(16),
            cpus_per_task: Some(2),
            mem_gb: Some(64),
            gpus: Some(0),
            walltime: Some("00:15:00".to_string()),
            working_dir: Some("rascas_work".to_string()),
            modules: Some(vec!["openmpi/4.1.5".to_string(), "mamba/latest".to_string()]),
            conda_env: Some("astro-sol".to_string()),
            ..Default::default()
        };
        let resp = preview_sbatch_for_spec(&req, &jobs_dir).expect("valid spec");
        assert_eq!(resp.qos.as_deref(), Some("debug"));
        assert_eq!(resp.ntasks_per_node, 16);
        assert!(resp.script.contains("#SBATCH --qos=debug"));
        assert!(resp.script.contains("#SBATCH --ntasks-per-node=16"));
        assert!(resp.script.contains("#SBATCH --chdir="));
        assert!(resp.script.contains("module load 'openmpi/4.1.5' 'mamba/latest'"));
        assert!(resp.script.contains("mamba activate 'astro-sol'"));
        assert!(resp.script.contains("# Pre-submit note"));

        // Reject gpu_type when gpus == 0
        let mut bad_gpu = req.clone();
        bad_gpu.gpu_type = Some("a100".to_string());
        assert!(validate_sbatch_spec(&bad_gpu, &jobs_dir).is_err());

        // Reject shell injection in qos, modules, conda_env
        let mut bad_qos = req.clone();
        bad_qos.qos = Some("debug;id".to_string());
        assert!(validate_sbatch_spec(&bad_qos, &jobs_dir).is_err());

        let mut bad_mod = req.clone();
        bad_mod.modules = Some(vec!["gcc;rm -rf /".to_string()]);
        assert!(validate_sbatch_spec(&bad_mod, &jobs_dir).is_err());
    }

    #[test]
    fn parse_sacct_recent_and_trimmed_log_tail() {
        let raw = "1001|job_old|htc|COMPLETED|0:0|00:12:00\n\
                   1002|job_fail|public|OUT_OF_MEMORY|0:125|01:05:00\n\
                   1003|job_live|htc|RUNNING|0:0|00:01:00\n";
        let recent = parse_sacct_recent_output(raw, &JobLogIndex::default());
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].job_id, "1002");
        assert_eq!(recent[0].state, "OUT_OF_MEMORY");
        assert_eq!(recent[1].job_id, "1001");

        // Truncated tail trims leading partial line
        let dir = std::env::temp_dir().join(format!("halosight-tail-{}", std::process::id()));
        let _ = std::fs::create_dir_all(&dir);
        let p = dir.join("sample.log");
        let content = "line-0001-aaaaaaaaaaaaaaaaaaaa\nline-0002-bbbbbbbbbbbbbbbbbbbb\nline-0003-final\n";
        std::fs::write(&p, content).unwrap();
        let (tail, truncated) = read_bounded_tail(&p, 10, 40).unwrap();
        assert!(truncated);
        assert_eq!(tail.trim(), "line-0003-final");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn sbatch_blocks_control_chars_and_validates_default_jobs_dir() {
        let valid_jobs_dir = std::env::temp_dir().join("halosight-slurm-ctrl-unit");
        let base = SbatchPreviewRequest {
            toolkit: "yt".to_string(),
            job_name: Some("valid_job".to_string()),
            partition: Some("public".to_string()),
            nodes: Some(1),
            cpus_per_task: Some(4),
            mem_gb: Some(16),
            gpus: Some(0),
            walltime: Some("01:00:00".to_string()),
            ..Default::default()
        };

        // Control chars (\x0b vertical tab, \x0c form feed, \x7f DEL) must be rejected in output_dir & input_path
        for bad_ctrl in ["sub\x0b--wrap=id", "sub\x0c--wrap=id", "sub\x7fdir"] {
            let mut req = base.clone();
            req.output_dir = Some(bad_ctrl.to_string());
            assert!(
                validate_sbatch_spec(&req, &valid_jobs_dir).is_err(),
                "expected control char output_dir {bad_ctrl:?} to be rejected"
            );

            let mut req_in = base.clone();
            req_in.input_path = Some(bad_ctrl.to_string());
            assert!(
                validate_sbatch_spec(&req_in, &valid_jobs_dir).is_err(),
                "expected control char input_path {bad_ctrl:?} to be rejected"
            );
        }

        // Unsafe default_jobs_dir (space, %, or \x0b) must be rejected even when req.output_dir is None
        for bad_dir in [
            std::env::temp_dir().join("jobs with space"),
            std::env::temp_dir().join("jobs%j"),
            std::env::temp_dir().join("jobs\x0bdir"),
        ] {
            assert!(
                validate_sbatch_spec(&base, &bad_dir).is_err(),
                "expected unsafe default_jobs_dir {:?} to be rejected",
                bad_dir
            );
        }
    }

    #[test]
    fn sbatch_confines_input_path_custom_python_and_extra_args() {
        let jobs_dir = std::env::temp_dir().join("halosight-slurm-confine-unit");
        let base = SbatchPreviewRequest {
            toolkit: "prospector".to_string(),
            job_name: Some("confine_test".to_string()),
            partition: Some("public".to_string()),
            nodes: Some(1),
            cpus_per_task: Some(4),
            mem_gb: Some(16),
            gpus: Some(0),
            walltime: Some("01:00:00".to_string()),
            ..Default::default()
        };

        // Outside-root absolute input_path must be rejected
        if Path::new("/etc/passwd").exists() {
            let mut req = base.clone();
            req.input_path = Some("/etc/passwd".to_string());
            assert!(validate_sbatch_spec(&req, &jobs_dir).is_err());
        }

        // extra_args path traversal ('..') must be rejected
        let mut req_args = base.clone();
        req_args.extra_args = Some(vec!["--config=../../etc/passwd".to_string()]);
        assert!(validate_sbatch_spec(&req_args, &jobs_dir).is_err());

        // custom_python must reject arbitrary interpreter flags (-c, -m os, non-.py scripts)
        for bad_cmd in [
            "-c import_os",
            "python3 -c print",
            "-m os",
            "-m subprocess",
            "-u script.py",
            "/etc/passwd",
            "not_a_python_file.sh",
        ] {
            let mut req_py = base.clone();
            req_py.toolkit = "custom_python".to_string();
            req_py.python_command = Some(bad_cmd.to_string());
            assert!(
                validate_sbatch_spec(&req_py, &jobs_dir).is_err(),
                "expected custom_python {bad_cmd:?} to be rejected"
            );
        }

        // Allowlisted scientific module with -m must succeed
        let mut ok_mod = base.clone();
        ok_mod.toolkit = "custom_python".to_string();
        ok_mod.python_command = Some("-m yt --version".to_string());
        assert!(validate_sbatch_spec(&ok_mod, &jobs_dir).is_ok());

        // Multi-line sbatch Lua banner must still parse final job ID
        assert_eq!(
            parse_sbatch_job_id("INFO: Sol job_submit plugin accepted\n3009999;sol\n").unwrap(),
            "3009999"
        );
    }

    #[cfg(unix)]
    #[test]
    fn resolve_safe_output_dir_blocks_relative_symlink_escape_before_create() {
        let base_dir = std::env::temp_dir().join(format!(
            "halosight-slurm-symlink-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&base_dir).unwrap();
        let link = base_dir.join("escape_link");
        if Path::new("/etc").is_dir() {
            std::os::unix::fs::symlink("/etc", &link).unwrap();
            let res = resolve_safe_output_dir(Some("escape_link/nested_new_dir"), &base_dir);
            assert!(
                res.is_err(),
                "relative output_dir traversing symlink outside allowed roots must be rejected"
            );
        }
        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn validate_confined_input_path_canonicalizes_relative_jobs_dir_file() {
        let base_dir = std::env::temp_dir().join(format!(
            "halosight-slurm-rel-input-{}",
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&base_dir).unwrap();
        let target = base_dir.join("run_grid.py");
        std::fs::write(&target, "print('ok')\n").unwrap();

        let resolved =
            validate_confined_input_path("python_command script", "run_grid.py", &base_dir)
                .expect("relative file inside default_jobs_dir should resolve");
        let canon = crate::security::strip_windows_verbatim_prefix(
            std::fs::canonicalize(&target).unwrap(),
        );
        assert_eq!(
            PathBuf::from(&resolved),
            canon,
            "relative input found in default_jobs_dir must resolve to its canonical path"
        );

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_argv_command_rejects_oversized_stdout_without_oom() {
        let err = run_argv_command(
            PathBuf::from("/bin/sh"),
            &["-c", "head -c 5000000 /dev/zero"],
            Duration::from_secs(5),
        )
        .await
        .expect_err("stdout exceeding 2 MiB cap must be rejected");
        assert!(
            err.contains("bounded memory cap"),
            "expected bounded memory cap error, got: {err}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_argv_command_enforces_timeout() {
        let err = run_argv_command(
            PathBuf::from("/bin/sh"),
            &["-c", "sleep 5"],
            Duration::from_millis(100),
        )
        .await
        .expect_err("command exceeding timeout must fail");
        assert!(
            err.contains("timed out"),
            "expected timeout error, got: {err}"
        );
    }

    #[test]
    fn parse_sacct_job_state_handles_array_ids_exit_codes_and_states() {
        // Array task ID matching and step rows ignored
        let raw = "12345_7.batch|FAILED|1:0\n\
                   12345_7|COMPLETED|0:0\n";
        assert_eq!(
            parse_sacct_job_state(raw, "12345_7"),
            Some(("completed".to_string(), Some("0:0".to_string())))
        );

        // COMPLETED with non-zero exit code -> failed
        assert_eq!(
            parse_sacct_job_state("12345|COMPLETED|1:0\n", "12345"),
            Some(("failed".to_string(), Some("1:0".to_string())))
        );

        // CANCELLED by <uid>
        assert_eq!(
            parse_sacct_job_state("12345|CANCELLED by 1000|0:15\n", "12345"),
            Some(("cancelled".to_string(), Some("0:15".to_string())))
        );

        // PREEMPTED, NODE_FAIL, OUT_OF_MEMORY, and '+' suffix normalization
        assert_eq!(
            parse_sacct_job_state("12345|PREEMPTED|0:0\n", "12345"),
            Some(("preempted".to_string(), Some("0:0".to_string())))
        );
        assert_eq!(
            parse_sacct_job_state("12345|NODE_FAIL|0:0\n", "12345"),
            Some(("node_fail".to_string(), Some("0:0".to_string())))
        );
        assert_eq!(
            parse_sacct_job_state("12345|OUT_OF_MEMORY|0:125\n", "12345"),
            Some(("out_of_memory".to_string(), Some("0:125".to_string())))
        );
        assert_eq!(
            parse_sacct_job_state("12345|TIMEOUT+|0:0\n", "12345"),
            Some(("timeout".to_string(), Some("0:0".to_string())))
        );
        assert_eq!(
            parse_sacct_job_state("12345|COMPLETED+|0:0\n", "12345"),
            Some(("completed".to_string(), Some("0:0".to_string())))
        );

        // Non-matching job ID returns None
        assert_eq!(parse_sacct_job_state("99999|COMPLETED|0:0\n", "12345"), None);
    }

    #[test]
    fn parse_sacct_recent_skips_in_flight_states_and_matches_array_logs() {
        let dir = crate::test_temp::unique_test_dir("cgs-slurm-array-log");
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("halosight-yt-12345_7.out"), "ok\n").unwrap();
        let idx = JobLogIndex::build(&HashMap::new(), &dir);

        let raw = "12345_7|arr_done|htc|COMPLETED|0:0|00:05:00\n\
                   12346|in_comp|htc|COMPLETING|0:0|00:02:00\n\
                   12347|in_cfg|htc|CONFIGURING|0:0|00:00:05\n\
                   12348|in_susp|htc|SUSPENDED|0:0|00:01:00\n\
                   12349|in_req|htc|REQUEUED|0:0|00:00:00\n\
                   12350|in_stg|htc|STAGE_OUT|0:0|00:03:00\n\
                   12351|in_run|htc|RUNNING+|0:0|00:01:00\n\
                   12352|done_fail|public|FAILED|1:0|00:04:00\n";
        let recent = parse_sacct_recent_output(raw, &idx);
        assert_eq!(recent.len(), 2);
        assert_eq!(recent[0].job_id, "12352");
        assert!(!recent[0].log_available);
        assert_eq!(recent[1].job_id, "12345_7");
        assert!(recent[1].log_available);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_sinfo_excludes_unresponsive_idle_and_parses_cpu_mem_ranges() {
        let raw = "htc|up|4:00:00|10|idle*|32-128|128000-515558|(null)\n\
                   htc|up|4:00:00|5|idle~|64|256000|(null)\n\
                   htc|up|4:00:00|8|mix|64|256000|(null)\n\
                   htc|up|4:00:00|3|idle|32|128000|(null)\n\
                   downonly|up|4:00:00|4|idle*|32-64|64000-128000|(null)\n\
                   downonly|up|4:00:00|2|mix|32|64000|(null)\n";
        let parts = parse_sinfo_pipe_output(raw);
        let htc = parts.iter().find(|p| p.name == "htc").unwrap();
        assert_eq!(htc.nodes, 26);
        assert_eq!(htc.idle_nodes, 3, "idle* and idle~ must not be counted as idle_nodes");
        assert_eq!(htc.state, "idle");
        assert_eq!(htc.cpus_per_node, "32-128");
        assert_eq!(htc.memory_mb, "128000-515558");

        let downonly = parts.iter().find(|p| p.name == "downonly").unwrap();
        assert_eq!(downonly.idle_nodes, 0);
        assert_eq!(
            downonly.state, "mix",
            "mix must rank above unresponsive idle*"
        );
    }

    #[test]
    fn confinement_blocks_flag_values_extra_args_working_dir_and_dangling_symlinks() {
        let base_dir = crate::test_temp::unique_test_dir("cgs-slurm-r30-confine");
        let jobs_dir = base_dir.join("slurm_jobs");
        let work_dir = jobs_dir.join("work_sub");
        std::fs::create_dir_all(&work_dir).unwrap();

        let base = SbatchPreviewRequest {
            toolkit: "yt".to_string(),
            job_name: Some("confine_r30".to_string()),
            partition: Some("public".to_string()),
            walltime: Some("01:00:00".to_string()),
            ..Default::default()
        };

        if Path::new("/etc/passwd").exists() {
            // 1. custom_python flag=path bypass
            let mut py_eq = base.clone();
            py_eq.toolkit = "custom_python".to_string();
            py_eq.python_command = Some("scripts/run.py --config=/etc/passwd".to_string());
            assert!(
                validate_sbatch_spec(&py_eq, &jobs_dir).is_err(),
                "custom_python --config=/etc/passwd must be rejected"
            );

            // 2. extra_args bare absolute path and flag=path and colon-separated path
            for bad_arg in [
                "/etc/passwd",
                "--config=/etc/passwd",
                "--bind=/tmp:/etc/passwd",
                "foo:/etc/passwd",
            ] {
                let mut req = base.clone();
                req.extra_args = Some(vec![bad_arg.to_string()]);
                assert!(
                    validate_sbatch_spec(&req, &jobs_dir).is_err(),
                    "extra_args {bad_arg:?} must be rejected"
                );
            }
        }

        // Tilde in flag=value
        let mut py_tilde = base.clone();
        py_tilde.toolkit = "custom_python".to_string();
        py_tilde.python_command = Some("scripts/run.py --input=~/secret.h5".to_string());
        assert!(
            validate_sbatch_spec(&py_tilde, &jobs_dir).is_err(),
            "custom_python --input=~/secret.h5 must be rejected"
        );

        #[cfg(unix)]
        {
            // 3. Relative symlink inside working_dir (distinct from default_jobs_dir) escaping roots
            if Path::new("/etc/passwd").exists() {
                let wd_link = work_dir.join("escape_in_wd.h5");
                std::os::unix::fs::symlink("/etc/passwd", &wd_link).unwrap();
                let mut req = base.clone();
                req.working_dir = Some("work_sub".to_string());
                req.input_path = Some("escape_in_wd.h5".to_string());
                assert!(
                    validate_sbatch_spec(&req, &jobs_dir).is_err(),
                    "relative symlink inside working_dir pointing outside roots must be rejected"
                );
            }

            // 4. Dangling external symlink in output_dir and input_path
            let dangling = jobs_dir.join("dangling_out");
            std::os::unix::fs::symlink("/etc/nonexistent_halosight_r30_target", &dangling).unwrap();

            let mut req_out = base.clone();
            req_out.output_dir = Some("dangling_out".to_string());
            assert!(
                validate_sbatch_spec(&req_out, &jobs_dir).is_err(),
                "dangling symlink output_dir must be rejected"
            );

            let mut req_in = base.clone();
            req_in.input_path = Some(dangling.to_string_lossy().to_string());
            assert!(
                validate_sbatch_spec(&req_in, &jobs_dir).is_err(),
                "dangling symlink input_path must be rejected"
            );
        }

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn uncreated_default_jobs_dir_succeeds_under_strict_cgs_data_roots() {
        let base_dir = crate::test_temp::unique_test_dir("cgs-slurm-uncreated-jobs");
        let allowed_other = base_dir.join("allowed_data");
        std::fs::create_dir_all(&allowed_other).unwrap();
        // Deliberately do NOT create `slurm_jobs` yet (fresh server startup state)
        let uncreated_jobs_dir = base_dir.join("cache").join("slurm_jobs");
        std::fs::create_dir_all(uncreated_jobs_dir.parent().unwrap()).unwrap();

        let req = SbatchPreviewRequest {
            toolkit: "yt".to_string(),
            job_name: Some("fresh_start".to_string()),
            partition: Some("public".to_string()),
            walltime: Some("01:00:00".to_string()),
            ..Default::default()
        };

        // With CGS_DATA_ROOTS set to an unrelated directory, default output_dir (None) must succeed
        let spec = validate_sbatch_spec_with_data_roots(
            &req,
            &uncreated_jobs_dir,
            Some(allowed_other.as_os_str()),
        )
        .expect("fresh uncreated jobs_dir must be allowed when CGS_DATA_ROOTS is set");
        assert_eq!(
            spec.output_dir.file_name().and_then(|s| s.to_str()),
            Some("slurm_jobs")
        );

        // Sibling directory inside cache (outside slurm_jobs and allowed_other) must still be rejected
        let mut sibling_req = req.clone();
        sibling_req.output_dir = Some(
            base_dir
                .join("cache")
                .join("other_secret")
                .to_string_lossy()
                .to_string(),
        );
        assert!(
            validate_sbatch_spec_with_data_roots(
                &sibling_req,
                &uncreated_jobs_dir,
                Some(allowed_other.as_os_str()),
            )
            .is_err(),
            "sibling path outside uncreated jobs_dir must be rejected under strict CGS_DATA_ROOTS"
        );

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn meta_json_helpers_reject_oversized_mismatched_and_symlink_escaped_records() {
        let base_dir = crate::test_temp::unique_test_dir("cgs-slurm-meta-bounds");
        let jobs_dir = base_dir.join("jobs");
        let outside_dir = base_dir.join("outside");
        std::fs::create_dir_all(&jobs_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let real_log = jobs_dir.join("halosight-test-1001.out");
        std::fs::write(&real_log, "hello\n").unwrap();

        // 1. Oversized .meta.json (> MAX_META_FILE_BYTES)
        let big_meta = jobs_dir.join("2001.meta.json");
        let big_payload = " ".repeat((MAX_META_FILE_BYTES as usize) + 128);
        std::fs::write(&big_meta, big_payload).unwrap();

        // 2. Mismatched job_id inside .meta.json
        let mismatch_rec = SubmittedJobRecord {
            job_id: "9999".to_string(),
            job_name: "spoof".to_string(),
            toolkit: "yt".to_string(),
            script_path: jobs_dir.join("spoof.sbatch"),
            log_path: real_log.clone(),
            err_path: jobs_dir.join("spoof.err"),
            submitted_at_ms: 1_700_000_000_000,
        };
        std::fs::write(
            jobs_dir.join("2002.meta.json"),
            serde_json::to_vec(&mismatch_rec).unwrap(),
        )
        .unwrap();

        // 3. Symlink-escaped .meta.json pointing outside jobs_dir
        #[cfg(unix)]
        {
            let ext_meta = outside_dir.join("ext.meta.json");
            let ext_rec = SubmittedJobRecord {
                job_id: "2003".to_string(),
                job_name: "ext".to_string(),
                toolkit: "yt".to_string(),
                script_path: jobs_dir.join("ext.sbatch"),
                log_path: real_log.clone(),
                err_path: jobs_dir.join("ext.err"),
                submitted_at_ms: 1_700_000_000_000,
            };
            std::fs::write(&ext_meta, serde_json::to_vec(&ext_rec).unwrap()).unwrap();
            std::os::unix::fs::symlink(&ext_meta, jobs_dir.join("2003.meta.json")).unwrap();
        }

        let allowed = build_allowed_slurm_roots(&jobs_dir);
        let scanned = scan_jobs_dir_log_ids(&jobs_dir, &allowed);
        assert!(scanned.contains("1001"), "legitimate .out file must be indexed");
        assert!(!scanned.contains("2001"), "oversized .meta.json must be ignored");
        assert!(!scanned.contains("2002"), "mismatched job_id .meta.json must be ignored");
        #[cfg(unix)]
        assert!(!scanned.contains("2003"), "symlink-escaped .meta.json must be ignored");

        for bad_id in ["2001", "2002", "2003"] {
            let (out, err) = find_job_log_files_for_record(bad_id, None, &jobs_dir).unwrap();
            assert!(out.is_none() && err.is_none(), "bad meta {bad_id} must be ignored");
        }

        let _ = std::fs::remove_dir_all(&base_dir);
    }

    #[test]
    fn validators_reject_boundary_control_chars_option_injection_and_malformed_ids() {
        let jobs_dir = std::env::temp_dir().join("halosight-slurm-r7-audit");
        let base = SbatchPreviewRequest {
            toolkit: "yt".to_string(),
            job_name: Some("valid_job".to_string()),
            partition: Some("public".to_string()),
            account: Some("grp_astro".to_string()),
            qos: Some("debug".to_string()),
            walltime: Some("02:00:00".to_string()),
            ..Default::default()
        };
        assert!(validate_sbatch_spec(&base, &jobs_dir).is_ok());

        // Valid ASCII space trimming still works
        let mut spaced = base.clone();
        spaced.partition = Some(" public ".to_string());
        spaced.job_name = Some(" my_job ".to_string());
        assert!(validate_sbatch_spec(&spaced, &jobs_dir).is_ok());

        // Reject boundary/embedded newlines, tabs, control chars, null bytes, U+2028
        for bad in [
            "public\n",
            "\npublic",
            "public\r\n",
            "public\t",
            "public\x0b",
            "public\0",
            "public\u{2028}",
            "\n",
            "\0",
            "\t",
            "-flag",
            "a..b",
        ] {
            let mut r = base.clone();
            r.partition = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "partition accepted {bad:?}");

            let mut r = base.clone();
            r.job_name = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "job_name accepted {bad:?}");

            let mut r = base.clone();
            r.account = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "account accepted {bad:?}");

            let mut r = base.clone();
            r.qos = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "qos accepted {bad:?}");

            let mut r = base.clone();
            r.conda_env = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "conda_env accepted {bad:?}");

            let mut r = base.clone();
            r.gpus = Some(1);
            r.gpu_type = Some(bad.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "gpu_type accepted {bad:?}");

            let mut r = base.clone();
            r.modules = Some(vec![bad.to_string()]);
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "module accepted {bad:?}");
        }

        for bad_opt in ["\n", "\0", "\t", "sub\n", "sub\0", "-out"] {
            let mut r = base.clone();
            r.output_dir = Some(bad_opt.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "output_dir accepted {bad_opt:?}");

            let mut r = base.clone();
            r.working_dir = Some(bad_opt.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "working_dir accepted {bad_opt:?}");

            let mut r = base.clone();
            r.input_path = Some(bad_opt.to_string());
            assert!(validate_sbatch_spec(&r, &jobs_dir).is_err(), "input_path accepted {bad_opt:?}");
        }

        // Reject newline/null in extra_args, custom_python, and python_command on non-custom toolkit
        let mut r_extra = base.clone();
        r_extra.extra_args = Some(vec!["--flag\n".to_string()]);
        assert!(validate_sbatch_spec(&r_extra, &jobs_dir).is_err());

        let mut r_py = base.clone();
        r_py.toolkit = "custom_python".to_string();
        r_py.python_command = Some("scripts/run.py\n".to_string());
        assert!(validate_sbatch_spec(&r_py, &jobs_dir).is_err());

        let mut r_non_custom = base.clone();
        r_non_custom.python_command = Some("\n".to_string());
        assert!(validate_sbatch_spec(&r_non_custom, &jobs_dir).is_err());

        // Signed / newline walltimes rejected
        for bad_wt in ["+2:00:00", "+1-02:00:00", "02:+0:00", "02:00:00\n", "\n02:00:00", "02:00:00\0"] {
            assert!(validate_walltime(bad_wt).is_err(), "walltime accepted {bad_wt:?}");
        }

        // Strict Slurm job ID shape
        assert!(validate_job_id("123456").is_ok());
        assert!(validate_job_id("123456_7").is_ok());
        for bad_id in ["12345_", "_12345", "12345__0", "-12345", "12345\n", "12345\0", "123;id"] {
            assert!(validate_job_id(bad_id).is_err(), "job_id accepted {bad_id:?}");
        }

        // Dir path helper rejects leading '-'
        assert!(validate_sbatch_dir_path(Path::new("-bad_dir")).is_err());

        // POSIX single-quote escaping helper neutralizes embedded single quotes
        assert_eq!(shell_quote_safe("a'b"), "'a'\\''b'");
    }

    #[tokio::test]
    async fn system_backend_and_live_status_reject_malformed_job_ids_and_paths() {
        let backend = SystemSlurmBackend;
        assert!(backend
            .cancel_job("-u root")
            .await
            .unwrap_err()
            .contains("Invalid job ID"));
        assert!(backend
            .cancel_job("123;id")
            .await
            .unwrap_err()
            .contains("Invalid job ID"));
        assert!(backend
            .query_sacct("-j 1")
            .await
            .unwrap_err()
            .contains("Invalid job ID"));
        assert_eq!(
            backend
                .submit_sbatch(Path::new("-evil.sbatch"))
                .await
                .unwrap_err(),
            "Invalid sbatch script path"
        );
        assert_eq!(
            backend.submit_sbatch(Path::new("")).await.unwrap_err(),
            "Invalid sbatch script path"
        );
        assert_eq!(
            backend
                .submit_sbatch(Path::new("evil\n.sbatch"))
                .await
                .unwrap_err(),
            "Invalid sbatch script path"
        );

        let dir = crate::test_temp::unique_test_dir("cgs-slurm-invalid-live");
        let cluster = SlurmClusterState::new(dir.clone());
        let live = query_slurm_job_live_status(&cluster, "123;id").await;
        assert_eq!(live.queue_state, "invalid_job_id");
        assert!(!live.warnings.is_empty());

        // Valid job ID with surrounding whitespace is trimmed consistently in live status
        let live_trimmed = query_slurm_job_live_status(&cluster, " 123456 ").await;
        assert_eq!(live_trimmed.job_id, "123456");

        // Toolkit rejects control/newline chars before trimming
        let mut req = SbatchPreviewRequest {
            toolkit: "\nyt\n".to_string(),
            ..Default::default()
        };
        assert!(validate_sbatch_spec(&req, &dir).is_err());
        req.toolkit = "yt\0".to_string();
        assert!(validate_sbatch_spec(&req, &dir).is_err());

        let _ = std::fs::remove_dir_all(&dir);
    }
}
