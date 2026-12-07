//! Persistent Python HDF5 bridge worker pool.
//!
//! Keeps `numpy`, `h5py`, and `scipy.spatial` warm across HDF5 opens (cache misses) and deferred
//! stellar 16-NN smoothing-length fills (`--star-hsml-from`), eliminating the 2–5 s per-open
//! Python import overhead while bounding idle RSS via post-request GC + `malloc_trim` and
//! automatic worker recycling above `CGS_BRIDGE_WORKER_MAX_IDLE_RSS_MB`.
//!
//! Protocol (`scripts/hdf5_mmap_bridge.py --bridge-worker`):
//! - Request (stdin): one newline-terminated JSON object (`{"op": "load" | "star_hsml" | "ping" | "shutdown", ...}`).
//! - Response (stdout, isolated from stray prints via fd dup):
//!   - Header line: `{"ok": true, "stream": "chunked", "stats": {...}}\n`
//!     or on error: `{"ok": false, "error": "...", "rss_mb": ..., "recycle": ...}\n` (no body).
//!   - Chunked payload (when `ok == true`): repeated `[u32 LE chunk_len][chunk_len bytes]`,
//!     terminated by `[0u32 LE]`.
//!   - Trailer line (when `ok == true`): `{"ok": true, "rss_mb": ..., "recycle": ...}\n`.
//!
//! Crash & timeout semantics:
//! - If a worker is killed or crashes mid-load, the stream closes before the terminator/trailer,
//!   failing the in-flight open cleanly (never returning a partial snapshot). The dead worker is
//!   reaped and discarded, and the next open spawns a fresh worker and recovers.
//! - If a request exceeds its timeout, a watchdog kills the worker, fails the open cleanly, and
//!   the next open spawns a fresh worker.
//! - Application errors (`{"ok": false, ...}`) keep the healthy worker warm in the pool.

use crate::routes_simulation::resolve_python_executable;
use cgs_core::io::multifile::decode_star_hsml;
use std::io::{BufRead, BufReader, BufWriter, Read, Write};
use std::path::Path;
use std::process::{Child, ChildStdin, ChildStdout, Command, Stdio};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex, OnceLock,
};
use std::time::{Duration, Instant};

const BRIDGE_WORKER_HEADER_MAX_BYTES: usize = 4 * 1024 * 1024;
const BRIDGE_WORKER_TRAILER_MAX_BYTES: usize = 64 * 1024;
const BRIDGE_WORKER_STDERR_CAP_BYTES: usize = 64 * 1024;
pub(crate) const BRIDGE_WORKER_LOAD_TIMEOUT: Duration = Duration::from_secs(120);
pub(crate) const BRIDGE_WORKER_STAR_HSML_TIMEOUT: Duration = Duration::from_secs(180);
/// 2 GiB ceiling (5.62M-star / 3.58M-gas TNG50 cutout is ~536 MB of CGS1).
pub(crate) const BRIDGE_WORKER_MAX_PAYLOAD_BYTES: usize = 2 * 1024 * 1024 * 1024;
const MAX_CONCURRENT_BRIDGE_WORKERS: usize = 2;

#[derive(Debug, Clone)]
pub struct BridgeWorkerReply {
    pub payload: Vec<u8>,
    pub stats_stderr: String,
    pub rss_mb: Option<f64>,
    pub recycle: bool,
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum BridgeWorkerError {
    /// Worker remained healthy and returned a structured JSON application error.
    Application { message: String, recycle: bool },
    /// Worker exceeded the request timeout and was killed by the watchdog.
    Timeout(String),
    /// Pipe/IO failure, unexpected EOF (e.g. killed mid-load), oversized payload, or corrupt framing.
    Transport(String),
}

impl std::fmt::Display for BridgeWorkerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Application { message, .. } => write!(f, "{message}"),
            Self::Timeout(msg) | Self::Transport(msg) => write!(f, "{msg}"),
        }
    }
}

pub struct BridgeWorker {
    child: Arc<Mutex<Child>>,
    pid: u32,
    stdin: BufWriter<ChildStdin>,
    stdout: BufReader<ChildStdout>,
    stderr_buf: Arc<Mutex<Vec<u8>>>,
    stderr_drain: Option<std::thread::JoinHandle<()>>,
}

struct WatchdogGuard {
    done: Arc<(Mutex<bool>, Condvar)>,
    handle: Option<std::thread::JoinHandle<()>>,
}

impl Drop for WatchdogGuard {
    fn drop(&mut self) {
        {
            let (lock, cvar) = &*self.done;
            let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
            *finished = true;
            cvar.notify_all();
        }
        if let Some(handle) = self.handle.take() {
            let _ = handle.join();
        }
    }
}

fn kill_child(child: &Arc<Mutex<Child>>) {
    if let Ok(mut guard) = child.lock() {
        let _ = guard.kill();
    }
}

fn read_bounded_line<R: BufRead>(reader: &mut R, max_bytes: usize) -> Result<String, String> {
    let mut buf = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .map_err(|e| format!("Failed reading from bridge worker: {e}"))?;
        if available.is_empty() {
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len().saturating_add(take) > max_bytes {
                return Err(format!(
                    "Bridge worker frame line exceeded {max_bytes} byte limit"
                ));
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            break;
        }
        let len = available.len();
        if buf.len().saturating_add(len) > max_bytes {
            return Err(format!(
                "Bridge worker frame line exceeded {max_bytes} byte limit"
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }
    String::from_utf8(buf).map_err(|e| format!("Invalid UTF-8 from bridge worker: {e}"))
}

impl BridgeWorker {
    pub fn spawn(bridge_script: &Path, max_idle_rss_mb: Option<f64>) -> Result<Self, String> {
        let python = resolve_python_executable();
        let mut cmd = Command::new(&python);
        crate::security::prepare_isolated_std_subprocess(&mut cmd);
        cmd.arg(bridge_script).arg("--bridge-worker");
        if let Some(mb) = max_idle_rss_mb {
            cmd.arg("--max-idle-rss-mb").arg(format!("{mb}"));
        }
        cmd.stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::piped());
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn {python} bridge worker: {e}"))?;
        let pid = child.id();
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Bridge worker stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Bridge worker stdout unavailable".to_string())?;
        let stderr = child
            .stderr
            .take()
            .ok_or_else(|| "Bridge worker stderr unavailable".to_string())?;

        let stderr_buf = Arc::new(Mutex::new(Vec::new()));
        let stderr_buf_bg = Arc::clone(&stderr_buf);
        let stderr_drain = std::thread::Builder::new()
            .name("cgs-bridge-stderr".to_string())
            .spawn(move || {
                let mut reader = stderr;
                let mut chunk = [0u8; 4096];
                loop {
                    match reader.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => {
                            if let Ok(mut buf) = stderr_buf_bg.lock() {
                                let rem = BRIDGE_WORKER_STDERR_CAP_BYTES.saturating_sub(buf.len());
                                if rem > 0 {
                                    buf.extend_from_slice(&chunk[..n.min(rem)]);
                                }
                            }
                        }
                    }
                }
            })
            .ok();

        Ok(Self {
            child: Arc::new(Mutex::new(child)),
            pid,
            stdin: BufWriter::new(stdin),
            stdout: BufReader::with_capacity(64 * 1024, stdout),
            stderr_buf,
            stderr_drain,
        })
    }

    pub fn pid(&self) -> u32 {
        self.pid
    }

    pub fn is_alive(&self) -> bool {
        self.child
            .lock()
            .ok()
            .and_then(|mut c| c.try_wait().ok())
            .is_some_and(|status| status.is_none())
    }

    fn stderr_snippet(&self) -> String {
        self.stderr_buf
            .lock()
            .ok()
            .map(|b| String::from_utf8_lossy(&b).trim().to_string())
            .unwrap_or_default()
    }

    fn kill_and_collect_stderr(&mut self) -> String {
        kill_child(&self.child);
        if let Ok(mut guard) = self.child.lock() {
            let _ = guard.wait();
        }
        if let Some(handle) = self.stderr_drain.take() {
            let _ = handle.join();
        }
        self.stderr_snippet()
    }

    fn transport_error(&mut self, base: impl Into<String>) -> BridgeWorkerError {
        let base = base.into();
        let snippet = self.kill_and_collect_stderr();
        if snippet.is_empty() {
            BridgeWorkerError::Transport(base)
        } else {
            BridgeWorkerError::Transport(format!("{base}: {snippet}"))
        }
    }

    pub fn execute_request(
        &mut self,
        req: &serde_json::Value,
        timeout: Duration,
        max_payload_bytes: usize,
    ) -> Result<BridgeWorkerReply, BridgeWorkerError> {
        if let Err(e) = writeln!(self.stdin, "{req}") {
            return Err(self.transport_error(format!("Failed writing to bridge worker: {e}")));
        }
        if let Err(e) = self.stdin.flush() {
            return Err(self.transport_error(format!("Failed flushing bridge worker stdin: {e}")));
        }

        let done = Arc::new((Mutex::new(false), Condvar::new()));
        let timed_out = Arc::new(AtomicBool::new(false));
        let done_wd = Arc::clone(&done);
        let timed_out_wd = Arc::clone(&timed_out);
        let child_wd = Arc::clone(&self.child);
        let watchdog_handle = std::thread::spawn(move || {
            let (lock, cvar) = &*done_wd;
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let (guard, wait_res) = cvar
                .wait_timeout_while(guard, timeout, |finished| !*finished)
                .unwrap_or_else(|e| e.into_inner());
            if !*guard && wait_res.timed_out() {
                timed_out_wd.store(true, Ordering::Release);
                kill_child(&child_wd);
            }
        });
        let _wd = WatchdogGuard {
            done,
            handle: Some(watchdog_handle),
        };

        let header_line = match read_bounded_line(&mut self.stdout, BRIDGE_WORKER_HEADER_MAX_BYTES)
        {
            Ok(line) => line,
            Err(err) => {
                if timed_out.load(Ordering::Acquire) {
                    return Err(BridgeWorkerError::Timeout(format!(
                        "Bridge worker timed out after {}s",
                        timeout.as_secs()
                    )));
                }
                return Err(self.transport_error(err));
            }
        };

        if timed_out.load(Ordering::Acquire) {
            return Err(BridgeWorkerError::Timeout(format!(
                "Bridge worker timed out after {}s",
                timeout.as_secs()
            )));
        }

        if header_line.is_empty() {
            return Err(self.transport_error(
                "Bridge worker terminated unexpectedly before sending response header",
            ));
        }

        let header: serde_json::Value = match serde_json::from_str(header_line.trim()) {
            Ok(v) => v,
            Err(e) => {
                return Err(
                    self.transport_error(format!("Invalid JSON header from bridge worker: {e}"))
                );
            }
        };

        let ok = header.get("ok").and_then(|v| v.as_bool());
        if ok == Some(false) {
            let message = header
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Bridge worker reported an error")
                .to_string();
            let recycle = header
                .get("recycle")
                .and_then(|v| v.as_bool())
                .unwrap_or(false);
            return Err(BridgeWorkerError::Application { message, recycle });
        }
        if ok != Some(true) {
            return Err(
                self.transport_error("Missing or invalid ok field in bridge worker header")
            );
        }

        let stats_stderr = match header.get("stats") {
            Some(stats) if !stats.is_null() => format!("CGS_STREAM_STATS:{stats}\n"),
            _ => String::new(),
        };

        let mut payload = Vec::new();
        let mut len_buf = [0u8; 4];
        loop {
            if let Err(e) = self.stdout.read_exact(&mut len_buf) {
                if timed_out.load(Ordering::Acquire) {
                    return Err(BridgeWorkerError::Timeout(format!(
                        "Bridge worker timed out after {}s",
                        timeout.as_secs()
                    )));
                }
                return Err(self.transport_error(format!(
                    "Bridge worker stream interrupted while reading chunk header: {e}"
                )));
            }
            let chunk_len = u32::from_le_bytes(len_buf) as usize;
            if chunk_len == 0 {
                break;
            }
            let new_len = payload.len().saturating_add(chunk_len);
            if new_len > max_payload_bytes {
                return Err(self.transport_error(format!(
                    "Bridge worker payload exceeded {max_payload_bytes} byte limit"
                )));
            }
            let start = payload.len();
            payload.resize(new_len, 0);
            if let Err(e) = self.stdout.read_exact(&mut payload[start..]) {
                if timed_out.load(Ordering::Acquire) {
                    return Err(BridgeWorkerError::Timeout(format!(
                        "Bridge worker timed out after {}s",
                        timeout.as_secs()
                    )));
                }
                return Err(self.transport_error(format!(
                    "Bridge worker stream interrupted mid-payload: {e}"
                )));
            }
        }

        let trailer_line =
            match read_bounded_line(&mut self.stdout, BRIDGE_WORKER_TRAILER_MAX_BYTES) {
                Ok(line) => line,
                Err(err) => {
                    if timed_out.load(Ordering::Acquire) {
                        return Err(BridgeWorkerError::Timeout(format!(
                            "Bridge worker timed out after {}s",
                            timeout.as_secs()
                        )));
                    }
                    return Err(self.transport_error(err));
                }
            };

        if timed_out.load(Ordering::Acquire) {
            return Err(BridgeWorkerError::Timeout(format!(
                "Bridge worker timed out after {}s",
                timeout.as_secs()
            )));
        }

        if trailer_line.is_empty() {
            return Err(self.transport_error(
                "Bridge worker terminated before sending completion trailer",
            ));
        }

        let trailer: serde_json::Value = match serde_json::from_str(trailer_line.trim()) {
            Ok(v) => v,
            Err(e) => {
                return Err(
                    self.transport_error(format!("Invalid JSON trailer from bridge worker: {e}"))
                );
            }
        };

        if trailer.get("ok").and_then(|v| v.as_bool()) != Some(true) {
            return Err(self.transport_error("Bridge worker trailer did not confirm ok=true"));
        }

        let rss_mb = trailer.get("rss_mb").and_then(|v| v.as_f64());
        let recycle = trailer
            .get("recycle")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        Ok(BridgeWorkerReply {
            payload,
            stats_stderr,
            rss_mb,
            recycle,
        })
    }

    pub fn ping(&mut self, timeout: Duration) -> Result<BridgeWorkerReply, BridgeWorkerError> {
        self.execute_request(
            &serde_json::json!({"op": "ping"}),
            timeout,
            BRIDGE_WORKER_TRAILER_MAX_BYTES,
        )
    }
}

impl Drop for BridgeWorker {
    fn drop(&mut self) {
        crate::security::kill_process_group(self.pid);
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
        if let Some(handle) = self.stderr_drain.take() {
            let _ = handle.join();
        }
    }
}

/// Translates a `hdf5_mmap_bridge.py` CLI `Command` (built by `subvolume_bridge_command` or the
/// bbox path) into a `"op": "load"` JSON request for `--bridge-worker`.
pub fn load_request_from_command(cmd: &Command) -> Result<serde_json::Value, String> {
    let args: Vec<String> = cmd
        .get_args()
        .map(|a| a.to_string_lossy().into_owned())
        .collect();
    if args.is_empty() {
        return Err("Bridge command has no arguments".to_string());
    }
    let mut snapshot: Option<String> = None;
    let mut max_cells: Option<u64> = None;
    let mut bbox: Option<String> = None;
    let mut center: Option<String> = None;
    let mut radius: Option<f64> = None;
    let mut shards: Option<String> = None;
    let mut brick_ranges: Option<String> = None;
    let mut brick_ranges_file: Option<String> = None;
    let mut chunk_rows: Option<u64> = None;
    let mut emit_stats = false;
    let mut defer_star_hsml: Option<String> = None;
    let mut athena_units: Option<String> = None;

    // args[0] is the script path (hdf5_mmap_bridge.py).
    let mut i = 1;
    let mut after_double_dash = false;
    while i < args.len() {
        let arg = &args[i];
        if after_double_dash {
            snapshot = Some(arg.clone());
            i += 1;
            continue;
        }
        match arg.as_str() {
            "--" => {
                after_double_dash = true;
                i += 1;
            }
            "--emit-stats" => {
                emit_stats = true;
                i += 1;
            }
            "--max-cells" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| "Missing value for --max-cells".to_string())?;
                max_cells = Some(
                    val.parse::<u64>()
                        .map_err(|e| format!("Invalid --max-cells '{val}': {e}"))?,
                );
                i += 2;
            }
            "--bbox" => {
                bbox = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --bbox".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--center" => {
                center = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --center".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--radius" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| "Missing value for --radius".to_string())?;
                radius = Some(
                    val.parse::<f64>()
                        .map_err(|e| format!("Invalid --radius '{val}': {e}"))?,
                );
                i += 2;
            }
            "--shards" => {
                shards = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --shards".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--brick-ranges" => {
                brick_ranges = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --brick-ranges".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--brick-ranges-file" => {
                brick_ranges_file = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --brick-ranges-file".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--chunk-rows" => {
                let val = args
                    .get(i + 1)
                    .ok_or_else(|| "Missing value for --chunk-rows".to_string())?;
                chunk_rows = Some(
                    val.parse::<u64>()
                        .map_err(|e| format!("Invalid --chunk-rows '{val}': {e}"))?,
                );
                i += 2;
            }
            "--defer-star-hsml" => {
                defer_star_hsml = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --defer-star-hsml".to_string())?
                        .clone(),
                );
                i += 2;
            }
            "--athena-units" => {
                athena_units = Some(
                    args.get(i + 1)
                        .ok_or_else(|| "Missing value for --athena-units".to_string())?
                        .clone(),
                );
                i += 2;
            }
            other if !other.starts_with('-') => {
                snapshot = Some(other.to_string());
                i += 1;
            }
            other => {
                return Err(format!("Unsupported bridge argument for worker: {other}"));
            }
        }
    }

    let snapshot = snapshot.ok_or_else(|| "Bridge command missing snapshot path".to_string())?;
    Ok(serde_json::json!({
        "op": "load",
        "snapshot": snapshot,
        "max_cells": max_cells,
        "bbox": bbox,
        "center": center,
        "radius": radius,
        "shards": shards,
        "brick_ranges": brick_ranges,
        "brick_ranges_file": brick_ranges_file,
        "chunk_rows": chunk_rows,
        "emit_stats": emit_stats,
        "defer_star_hsml": defer_star_hsml,
        "athena_units": athena_units,
    }))
}

fn bridge_worker_slot() -> &'static Mutex<Option<BridgeWorker>> {
    static SLOT: OnceLock<Mutex<Option<BridgeWorker>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

struct BridgeWorkerPermit;

fn bridge_worker_limiter() -> &'static (Mutex<usize>, Condvar) {
    static LIMITER: OnceLock<(Mutex<usize>, Condvar)> = OnceLock::new();
    LIMITER.get_or_init(|| (Mutex::new(0), Condvar::new()))
}

fn acquire_bridge_worker_permit(timeout: Duration) -> Result<BridgeWorkerPermit, String> {
    let (lock, cvar) = bridge_worker_limiter();
    let deadline = Instant::now() + timeout;
    let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
    while *active >= MAX_CONCURRENT_BRIDGE_WORKERS {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return Err(format!(
                "Bridge worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        };
        if remaining.is_zero() {
            return Err(format!(
                "Bridge worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        }
        let (next, wait_res) = cvar
            .wait_timeout(active, remaining)
            .unwrap_or_else(|e| e.into_inner());
        active = next;
        if wait_res.timed_out() && *active >= MAX_CONCURRENT_BRIDGE_WORKERS {
            return Err(format!(
                "Bridge worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        }
    }
    *active += 1;
    Ok(BridgeWorkerPermit)
}

impl Drop for BridgeWorkerPermit {
    fn drop(&mut self) {
        let (lock, cvar) = bridge_worker_limiter();
        let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
        *active = active.saturating_sub(1);
        cvar.notify_one();
    }
}

/// Checks out an idle worker from `slot` (or spawns a fresh one if absent or exited while idle),
/// executes `req`, and returns the healthy worker to `slot` unless `recycle` was requested or a
/// timeout/transport failure occurred.
pub fn run_via_slot(
    slot: &Mutex<Option<BridgeWorker>>,
    bridge_script: &Path,
    req: &serde_json::Value,
    timeout: Duration,
    max_payload_bytes: usize,
    max_idle_rss_mb: Option<f64>,
) -> Result<BridgeWorkerReply, String> {
    let deadline = Instant::now() + timeout;
    let _permit = acquire_bridge_worker_permit(timeout)?;

    let mut worker_opt = slot.lock().ok().and_then(|mut guard| guard.take());
    if let Some(ref w) = worker_opt {
        if !w.is_alive() {
            worker_opt = None;
        }
    }
    let (mut worker, mut used_pooled) = match worker_opt {
        Some(w) => (w, true),
        None => (BridgeWorker::spawn(bridge_script, max_idle_rss_mb)?, false),
    };

    loop {
        let ipc_timeout = deadline
            .saturating_duration_since(Instant::now())
            .max(Duration::from_millis(50));

        match worker.execute_request(req, ipc_timeout, max_payload_bytes) {
            Ok(reply) => {
                if !reply.recycle {
                    if let Ok(mut guard) = slot.lock() {
                        if guard.is_none() {
                            *guard = Some(worker);
                        }
                    }
                }
                return Ok(reply);
            }
            Err(BridgeWorkerError::Application { message, recycle }) => {
                if !recycle {
                    if let Ok(mut guard) = slot.lock() {
                        if guard.is_none() {
                            *guard = Some(worker);
                        }
                    }
                }
                return Err(message);
            }
            Err(BridgeWorkerError::Transport(_)) if used_pooled => {
                drop(worker);
                worker = BridgeWorker::spawn(bridge_script, max_idle_rss_mb)?;
                used_pooled = false;
            }
            Err(BridgeWorkerError::Timeout(msg)) | Err(BridgeWorkerError::Transport(msg)) => {
                drop(worker);
                return Err(msg);
            }
        }
    }
}

/// Runs an HDF5/AMR subvolume load `Command` through the shared persistent bridge worker.
pub(crate) fn run_load_command_via_worker(
    bridge_script: &Path,
    cmd: &Command,
) -> Result<(Vec<u8>, String), String> {
    let req = load_request_from_command(cmd)?;
    let reply = run_via_slot(
        bridge_worker_slot(),
        bridge_script,
        &req,
        BRIDGE_WORKER_LOAD_TIMEOUT,
        BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
        None,
    )?;
    Ok((reply.payload, reply.stats_stderr))
}

/// Runs the deferred stellar 16-NN smoothing-length computation (`--star-hsml-from`) through the
/// shared persistent bridge worker, returning sanitized `<f4` smoothing lengths [kpc].
pub(crate) fn compute_deferred_star_hsml_via_worker(
    bridge_script: &Path,
    star_coords_npy: &Path,
    num_stars: usize,
) -> Result<Vec<f32>, String> {
    let req = serde_json::json!({
        "op": "star_hsml",
        "path": star_coords_npy.to_string_lossy(),
    });
    let reply = run_via_slot(
        bridge_worker_slot(),
        bridge_script,
        &req,
        BRIDGE_WORKER_STAR_HSML_TIMEOUT,
        BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
        None,
    )?;
    decode_star_hsml(&reply.payload, num_stars).ok_or_else(|| {
        format!(
            "deferred star hsml returned {} bytes for {num_stars} stars",
            reply.payload.len()
        )
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::path::PathBuf;
    use std::sync::atomic::AtomicU64;

    fn unique_tmp_dir(prefix: &str) -> PathBuf {
        static SEQ: AtomicU64 = AtomicU64::new(0);
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}-{}",
            std::process::id(),
            SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn real_bridge_script() -> PathBuf {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        manifest_dir
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("scripts")
            .join("hdf5_mmap_bridge.py")
    }

    fn real_fixture_script() -> PathBuf {
        let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
        manifest_dir
            .parent()
            .unwrap()
            .parent()
            .unwrap()
            .join("scripts")
            .join("tests")
            .join("hdf5_fixture.py")
    }

    fn python_has_bridge_deps() -> bool {
        let python = resolve_python_executable();
        Command::new(python)
            .args(["-c", "import numpy, h5py, scipy.spatial"])
            .status()
            .map(|s| s.success())
            .unwrap_or(false)
    }

    #[test]
    fn load_request_from_command_parses_all_flags() {
        let mut cmd = Command::new("python3");
        cmd.arg("scripts/hdf5_mmap_bridge.py")
            .arg("--emit-stats")
            .arg("--max-cells")
            .arg("50000")
            .arg("--center")
            .arg("-10.5,20.0,-3.25")
            .arg("--radius")
            .arg("150.0")
            .arg("--bbox")
            .arg("-50,-50,-50,50,50,50")
            .arg("--shards")
            .arg("0,2,5")
            .arg("--brick-ranges")
            .arg("0:0:100,2:50:25")
            .arg("--defer-star-hsml")
            .arg("/tmp/coords.npy")
            .arg("--")
            .arg("-weird-leading-dash.hdf5");

        let req = load_request_from_command(&cmd).unwrap();
        assert_eq!(req["op"], "load");
        assert_eq!(req["snapshot"], "-weird-leading-dash.hdf5");
        assert_eq!(req["emit_stats"], true);
        assert_eq!(req["max_cells"], 50000);
        assert_eq!(req["center"], "-10.5,20.0,-3.25");
        assert_eq!(req["radius"], 150.0);
        assert_eq!(req["bbox"], "-50,-50,-50,50,50,50");
        assert_eq!(req["shards"], "0,2,5");
        assert_eq!(req["brick_ranges"], "0:0:100,2:50:25");
        assert_eq!(req["defer_star_hsml"], "/tmp/coords.npy");
    }

    #[test]
    fn worker_cgs1_and_star_hsml_byte_equal_to_oneshot() {
        if !python_has_bridge_deps() {
            return;
        }
        let dir = unique_tmp_dir("cgs-bridge-worker-parity");
        let snap = dir.join("cutout.hdf5");
        let npy_oneshot = dir.join("oneshot_stars.npy");
        let npy_worker = dir.join("worker_stars.npy");
        let python = resolve_python_executable();
        let fixture_status = Command::new(&python)
            .arg(real_fixture_script())
            .arg(&snap)
            .arg("tng")
            .arg("120")
            .status()
            .expect("run hdf5_fixture.py");
        assert!(fixture_status.success());

        let bridge = real_bridge_script();
        let oneshot_eager = Command::new(&python)
            .arg(&bridge)
            .arg("--emit-stats")
            .arg("--")
            .arg(&snap)
            .output()
            .unwrap();
        assert!(oneshot_eager.status.success());

        let oneshot_def = Command::new(&python)
            .arg(&bridge)
            .arg("--emit-stats")
            .arg("--defer-star-hsml")
            .arg(&npy_oneshot)
            .arg("--")
            .arg(&snap)
            .output()
            .unwrap();
        assert!(oneshot_def.status.success());

        let oneshot_hsml = Command::new(&python)
            .arg(&bridge)
            .arg("--star-hsml-from")
            .arg(&npy_oneshot)
            .output()
            .unwrap();
        assert!(oneshot_hsml.status.success());

        let slot: Mutex<Option<BridgeWorker>> = Mutex::new(None);
        let eager_req = serde_json::json!({
            "op": "load",
            "snapshot": snap.to_string_lossy(),
            "emit_stats": true,
        });
        let reply_eager = run_via_slot(
            &slot,
            &bridge,
            &eager_req,
            Duration::from_secs(60),
            BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
            None,
        )
        .unwrap();
        assert_eq!(reply_eager.payload, oneshot_eager.stdout);
        assert!(reply_eager.stats_stderr.contains("CGS_STREAM_STATS:"));
        let pid_after_eager = slot.lock().unwrap().as_ref().unwrap().pid();

        let def_req = serde_json::json!({
            "op": "load",
            "snapshot": snap.to_string_lossy(),
            "emit_stats": true,
            "defer_star_hsml": npy_worker.to_string_lossy(),
        });
        let reply_def = run_via_slot(
            &slot,
            &bridge,
            &def_req,
            Duration::from_secs(60),
            BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
            None,
        )
        .unwrap();
        assert_eq!(reply_def.payload, oneshot_def.stdout);
        assert_eq!(
            slot.lock().unwrap().as_ref().unwrap().pid(),
            pid_after_eager,
            "worker PID must stay warm across sequential opens"
        );

        let hsml_req = serde_json::json!({
            "op": "star_hsml",
            "path": npy_worker.to_string_lossy(),
        });
        let reply_hsml = run_via_slot(
            &slot,
            &bridge,
            &hsml_req,
            Duration::from_secs(60),
            BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
            None,
        )
        .unwrap();
        assert_eq!(reply_hsml.payload, oneshot_hsml.stdout);
        assert_eq!(
            slot.lock().unwrap().as_ref().unwrap().pid(),
            pid_after_eager,
            "deferred star_hsml must share the same warm worker PID"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn worker_killed_mid_load_fails_open_cleanly_and_next_open_recovers() {
        let dir = unique_tmp_dir("cgs-bridge-worker-kill");
        let mock = dir.join("mock_bridge.py");
        let started_marker = dir.join("mid_load.pid");
        std::fs::write(
            &mock,
            format!(
                r#"import json, os, struct, sys, time
if '--bridge-worker' not in sys.argv:
    sys.exit(2)
out = sys.stdout.buffer
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    req = json.loads(line)
    mode = req.get('snapshot', '')
    if mode == 'hang_mid_stream':
        out.write((json.dumps({{"ok": True, "stream": "chunked", "stats": {{"cells_loaded": 1}}}}) + "\n").encode())
        # Emit partial first chunk then wait to be killed mid-load
        out.write(struct.pack("<I", 4) + b"CGS1")
        out.flush()
        with open({marker:?}, "w") as f:
            f.write(str(os.getpid()))
        time.sleep(30)
    elif mode == 'ok':
        out.write((json.dumps({{"ok": True, "stream": "chunked", "stats": {{"cells_loaded": 1}}}}) + "\n").encode())
        payload = f"CGS1-PID-{{os.getpid()}}".encode()
        out.write(struct.pack("<I", len(payload)) + payload)
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({{"ok": True, "rss_mb": 42.0, "recycle": False}}) + "\n").encode())
        out.flush()
"#,
                marker = started_marker.to_string_lossy()
            ),
        )
        .unwrap();

        let slot = Arc::new(Mutex::new(None::<BridgeWorker>));
        let slot_bg = Arc::clone(&slot);
        let mock_bg = mock.clone();
        let handle = std::thread::spawn(move || {
            run_via_slot(
                &slot_bg,
                &mock_bg,
                &serde_json::json!({"op": "load", "snapshot": "hang_mid_stream"}),
                Duration::from_secs(15),
                1024 * 1024,
                None,
            )
        });

        // Wait until the worker has written partial CGS1 bytes and recorded its PID.
        let deadline = Instant::now() + Duration::from_secs(10);
        let killed_pid: u32 = loop {
            if let Ok(text) = std::fs::read_to_string(&started_marker) {
                if let Ok(pid) = text.trim().parse::<u32>() {
                    break pid;
                }
            }
            assert!(Instant::now() < deadline, "timed out waiting for mock worker to enter mid-stream");
            std::thread::sleep(Duration::from_millis(20));
        };

        // Kill ONLY our test's mock worker PID mid-load.
        #[cfg(windows)]
        let kill_status = Command::new("taskkill")
            .args(["/F", "/PID", &killed_pid.to_string()])
            .status()
            .expect("taskkill mock worker");
        #[cfg(not(windows))]
        let kill_status = Command::new("kill")
            .args(["-9", &killed_pid.to_string()])
            .status()
            .expect("kill mock worker");
        assert!(kill_status.success());

        let first_res = handle.join().unwrap();
        assert!(
            first_res.is_err(),
            "killed mid-load open must fail cleanly instead of returning partial bytes"
        );
        assert!(
            slot.lock().unwrap().is_none(),
            "dead worker must not be returned to the pool"
        );

        // Next open must spawn a fresh worker and succeed cleanly.
        let second_res = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "ok"}),
            Duration::from_secs(15),
            1024 * 1024,
            None,
        )
        .expect("next open after mid-load kill must recover");
        let recovered_pid = slot.lock().unwrap().as_ref().unwrap().pid();
        assert_ne!(recovered_pid, killed_pid);
        assert_eq!(
            second_res.payload,
            format!("CGS1-PID-{recovered_pid}").into_bytes()
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn worker_timeout_payload_cap_and_app_error_semantics() {
        let dir = unique_tmp_dir("cgs-bridge-worker-limits");
        let mock = dir.join("mock_limits.py");
        std::fs::write(
            &mock,
            r#"import json, os, struct, sys, time
out = sys.stdout.buffer
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    req = json.loads(line)
    mode = req.get('snapshot', '')
    if mode == 'app_err':
        out.write((json.dumps({"ok": False, "error": "missing dataset", "rss_mb": 10.0, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'slow':
        time.sleep(10)
    elif mode == 'huge':
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        chunk = b"X" * 4096
        out.write(struct.pack("<I", len(chunk)) + chunk)
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": 10.0, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'recycle':
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 2) + b"OK")
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": 999.0, "recycle": True}) + "\n").encode())
        out.flush()
        break
    else:
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 2) + b"OK")
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": 10.0, "recycle": False}) + "\n").encode())
        out.flush()
"#,
        )
        .unwrap();

        let slot: Mutex<Option<BridgeWorker>> = Mutex::new(None);

        // 1. Application error preserves warm worker PID.
        let err = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "app_err"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .unwrap_err();
        assert!(err.contains("missing dataset"));
        let pid1 = slot.lock().unwrap().as_ref().unwrap().pid();

        let ok = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "ok"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .unwrap();
        assert_eq!(ok.payload, b"OK");
        assert_eq!(slot.lock().unwrap().as_ref().unwrap().pid(), pid1);

        // 2. Oversized payload fails cleanly and drops worker; next call recovers.
        let cap_err = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "huge"}),
            Duration::from_secs(10),
            512,
            None,
        )
        .unwrap_err();
        assert!(cap_err.contains("exceeded 512 byte limit"));
        assert!(slot.lock().unwrap().is_none());

        // 3. Timeout kills worker and next call recovers with a fresh PID.
        let to_err = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "slow"}),
            Duration::from_millis(250),
            1024,
            None,
        )
        .unwrap_err();
        assert!(to_err.contains("timed out"));
        assert!(slot.lock().unwrap().is_none());

        // 4. RSS recycle drops worker after returning response cleanly.
        let rec = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "recycle"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .unwrap();
        assert_eq!(rec.payload, b"OK");
        assert!(rec.recycle);
        assert!(slot.lock().unwrap().is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn run_via_slot_retries_pooled_transport_failure_and_includes_midstream_stderr() {
        let dir = crate::test_temp::unique_test_dir("cgs-bridge-worker-retry");
        std::fs::create_dir_all(&dir).unwrap();
        let mock = dir.join("mock_worker.py");
        std::fs::write(
            &mock,
            r#"import json, os, struct, sys
out = sys.stdout.buffer
armed = False
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    req = json.loads(line)
    mode = req.get('snapshot', '')
    if mode == 'arm_die':
        armed = True
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 5) + b"ARMED")
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": 10.0, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'maybe_die':
        if armed:
            sys.stderr.write("STALE_WORKER_CRASH\n")
            sys.stderr.flush()
            sys.exit(1)
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 9) + b"RECOVERED")
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": 10.0, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'midstream_eof':
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 10) + b"AB")
        out.flush()
        sys.stderr.write("MIDSTREAM_STDERR_DETAIL\n")
        sys.stderr.flush()
        sys.exit(1)
"#,
        )
        .unwrap();

        let slot: Mutex<Option<BridgeWorker>> = Mutex::new(None);

        // Warm up and arm the pooled worker to crash on its next request.
        let armed = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "arm_die"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .unwrap();
        assert_eq!(armed.payload, b"ARMED");
        let old_pid = slot.lock().unwrap().as_ref().unwrap().pid();

        // Next call hits Transport error on the armed pooled worker and retries once on a fresh worker.
        let recovered = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "maybe_die"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .expect("run_via_slot must retry once on fresh worker after pooled transport failure");
        assert_eq!(recovered.payload, b"RECOVERED");
        let new_pid = slot.lock().unwrap().as_ref().unwrap().pid();
        assert_ne!(new_pid, old_pid, "retried call must run on a fresh worker PID");

        // Mid-stream EOF must attach stderr snippet to the Transport error.
        let mid_err = run_via_slot(
            &slot,
            &mock,
            &serde_json::json!({"op": "load", "snapshot": "midstream_eof"}),
            Duration::from_secs(10),
            1024,
            None,
        )
        .unwrap_err();
        assert!(
            mid_err.contains("MIDSTREAM_STDERR_DETAIL"),
            "mid-stream transport error must include stderr snippet: {mid_err}"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }
}
