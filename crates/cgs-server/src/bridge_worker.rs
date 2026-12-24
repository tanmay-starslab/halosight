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
const BRIDGE_WORKER_MAX_CHUNK_READ_BYTES: usize = 1024 * 1024;
const BRIDGE_WORKER_ERROR_MSG_MAX_BYTES: usize = 4 * 1024;
const BRIDGE_WORKER_MAX_CMD_ARGS: usize = 256;
const BRIDGE_WORKER_MAX_ARG_BYTES: usize = 1024 * 1024;
const BRIDGE_WORKER_MAX_IDLE_RSS_MB_CAP: f64 = 1_048_576.0;
/// Long, because a load shows its progress and can be stopped; it only ends a reader that hangs.
pub(crate) const BRIDGE_WORKER_LOAD_TIMEOUT: Duration = Duration::from_secs(600);
pub(crate) const BRIDGE_WORKER_STAR_HSML_TIMEOUT: Duration = Duration::from_secs(180);
/// How often a running request looks at its cancel flag.
const CANCEL_POLL: Duration = Duration::from_millis(100);
/// 2 GiB ceiling, checked by the bridge before it reads (5.62M-star / 3.58M-gas TNG50 cutout is ~536 MB of CGS1).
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
    /// The reply outgrew the byte limit; the worker was killed. Asking again would only repeat the read.
    TooLarge(String),
    /// Pipe/IO failure, unexpected EOF (e.g. killed mid-load), or corrupt framing.
    Transport(String),
}

impl std::fmt::Display for BridgeWorkerError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Application { message, .. } => write!(f, "{message}"),
            Self::Timeout(msg) | Self::TooLarge(msg) | Self::Transport(msg) => write!(f, "{msg}"),
        }
    }
}

/// Error text of a load the user stopped.
pub(crate) const LOAD_STOPPED: &str = "Load stopped";

/// Lets the caller of a load stop it and follow it.
pub struct LoadControl {
    pub cancel: Arc<AtomicBool>,
    pub on_progress: Box<dyn Fn(u8) + Send + Sync>,
}

impl LoadControl {
    pub fn cancelled(&self) -> bool {
        self.cancel.load(Ordering::SeqCst)
    }
}

/// Interpreter of the managed `cgm` environment, as last reported by `note_managed_python`.
fn managed_python_slot() -> &'static Mutex<Option<String>> {
    static SLOT: OnceLock<Mutex<Option<String>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

pub(crate) fn note_managed_python(python: Option<std::path::PathBuf>) {
    *managed_python_slot().lock().unwrap_or_else(|e| e.into_inner()) =
        python.map(|p| p.to_string_lossy().into_owned());
}

/// True when `python` can import both readers. Asked once per interpreter.
fn has_readers(python: &str) -> bool {
    static KNOWN: OnceLock<Mutex<std::collections::HashMap<String, bool>>> = OnceLock::new();
    let known = KNOWN.get_or_init(Default::default);
    if let Some(ok) = known.lock().unwrap_or_else(|e| e.into_inner()).get(python) {
        return *ok;
    }
    let mut cmd = Command::new(python);
    crate::security::prepare_isolated_std_subprocess(&mut cmd);
    let ok = cmd
        .args(["-c", "import importlib.util as u, sys; sys.exit(not (u.find_spec('h5py') and u.find_spec('yt')))"])
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null())
        .status()
        .is_ok_and(|s| s.success());
    known.lock().unwrap_or_else(|e| e.into_inner()).insert(python.to_string(), ok);
    ok
}

/// Python that reads local files: the usual one, or the managed `cgm` environment when the usual one lacks a reader.
pub(crate) fn bridge_python() -> String {
    let host = resolve_python_executable();
    let managed = managed_python_slot().lock().unwrap_or_else(|e| e.into_inner()).clone();
    match managed {
        Some(m) if !has_readers(&host) => m,
        _ => host,
    }
}

pub struct BridgeWorker {
    child: Arc<Mutex<Child>>,
    python: String,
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

fn truncate_utf8(s: &str, max_bytes: usize) -> &str {
    if s.len() <= max_bytes {
        return s;
    }
    let mut end = max_bytes;
    while end > 0 && !s.is_char_boundary(end) {
        end -= 1;
    }
    &s[..end]
}

fn sanitize_worker_error(raw: Option<&str>) -> String {
    let trimmed = raw.map(str::trim).unwrap_or("");
    if trimmed.is_empty() {
        return "Bridge worker reported an error".to_string();
    }
    truncate_utf8(trimmed, BRIDGE_WORKER_ERROR_MSG_MAX_BYTES).to_string()
}

fn validate_max_idle_rss_mb(max_idle_rss_mb: Option<f64>) -> Result<(), String> {
    if let Some(mb) = max_idle_rss_mb {
        if !mb.is_finite() || mb <= 0.0 || mb > BRIDGE_WORKER_MAX_IDLE_RSS_MB_CAP {
            return Err(format!(
                "Invalid max_idle_rss_mb ({mb}): must be finite and in (0, {BRIDGE_WORKER_MAX_IDLE_RSS_MB_CAP}]"
            ));
        }
    }
    Ok(())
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
            if buf.len().checked_add(take).is_none_or(|n| n > max_bytes) {
                return Err(format!(
                    "Bridge worker frame line exceeded {max_bytes} byte limit"
                ));
            }
            buf.try_reserve(take)
                .map_err(|e| format!("Failed allocating bridge worker frame line: {e}"))?;
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            break;
        }
        let len = available.len();
        if buf.len().checked_add(len).is_none_or(|n| n > max_bytes) {
            return Err(format!(
                "Bridge worker frame line exceeded {max_bytes} byte limit"
            ));
        }
        buf.try_reserve(len)
            .map_err(|e| format!("Failed allocating bridge worker frame line: {e}"))?;
        buf.extend_from_slice(available);
        reader.consume(len);
    }
    String::from_utf8(buf).map_err(|e| format!("Invalid UTF-8 from bridge worker: {e}"))
}

impl BridgeWorker {
    pub fn spawn(bridge_script: &Path, max_idle_rss_mb: Option<f64>) -> Result<Self, String> {
        if bridge_script.as_os_str().is_empty() {
            return Err("Bridge worker script path must not be empty".to_string());
        }
        validate_max_idle_rss_mb(max_idle_rss_mb)?;
        let python = bridge_python();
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
        let (Some(stdin), Some(stdout), Some(stderr)) =
            (child.stdin.take(), child.stdout.take(), child.stderr.take())
        else {
            crate::security::kill_process_group(pid);
            let _ = child.kill();
            let _ = child.wait();
            return Err("Bridge worker stdio pipes unavailable".to_string());
        };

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
            python,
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
        crate::security::kill_process_group(self.pid);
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
        self.execute_controlled(req, timeout, max_payload_bytes, None)
    }

    /// `execute_request` that kills the worker as soon as `control` is cancelled.
    fn execute_controlled(
        &mut self,
        req: &serde_json::Value,
        timeout: Duration,
        max_payload_bytes: usize,
        control: Option<&LoadControl>,
    ) -> Result<BridgeWorkerReply, BridgeWorkerError> {
        if !req.is_object() {
            return Err(BridgeWorkerError::Application {
                message: "Bridge worker request must be a JSON object".to_string(),
                recycle: false,
            });
        }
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
        let cancel_wd = control.map(|c| Arc::clone(&c.cancel));
        let watchdog_handle = match std::thread::Builder::new()
            .name("cgs-bridge-watchdog".to_string())
            .spawn(move || {
                let (lock, cvar) = &*done_wd;
                let started = Instant::now();
                let mut guard = lock.lock().unwrap_or_else(|e| e.into_inner());
                while !*guard {
                    if cancel_wd.as_ref().is_some_and(|c| c.load(Ordering::SeqCst)) {
                        kill_child(&child_wd);
                        return;
                    }
                    let left = timeout.saturating_sub(started.elapsed());
                    if left.is_zero() {
                        timed_out_wd.store(true, Ordering::Release);
                        kill_child(&child_wd);
                        return;
                    }
                    let wait = if cancel_wd.is_some() { left.min(CANCEL_POLL) } else { left };
                    guard = cvar.wait_timeout(guard, wait).unwrap_or_else(|e| e.into_inner()).0;
                }
            }) {
            Ok(h) => h,
            Err(e) => {
                return Err(
                    self.transport_error(format!("Failed spawning bridge worker watchdog: {e}"))
                );
            }
        };
        let _wd = WatchdogGuard {
            done,
            handle: Some(watchdog_handle),
        };

        let header = loop {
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

            match header.get("progress").and_then(|v| v.as_u64()) {
                Some(percent) => {
                    if let Some(c) = control {
                        (c.on_progress)(percent.min(100) as u8);
                    }
                }
                None => break header,
            }
        };

        let ok = header.get("ok").and_then(|v| v.as_bool());
        if ok == Some(false) {
            let message = sanitize_worker_error(header.get("error").and_then(|v| v.as_str()));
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
            let Some(new_len) = payload.len().checked_add(chunk_len) else {
                self.kill_and_collect_stderr();
                return Err(BridgeWorkerError::TooLarge(format!(
                    "The selected cells do not fit in one load (payload exceeded {max_payload_bytes} byte limit). Choose Auto, a cell budget or a smaller region"
                )));
            };
            if new_len > max_payload_bytes {
                self.kill_and_collect_stderr();
                return Err(BridgeWorkerError::TooLarge(format!(
                    "The selected cells do not fit in one load (payload exceeded {max_payload_bytes} byte limit). Choose Auto, a cell budget or a smaller region"
                )));
            }
            // Read large declared chunks incrementally so a corrupt/truncated header
            // claiming hundreds of MiB cannot trigger a giant upfront allocation.
            let mut remaining = chunk_len;
            while remaining > 0 {
                let step = remaining.min(BRIDGE_WORKER_MAX_CHUNK_READ_BYTES);
                if let Err(e) = payload.try_reserve(step) {
                    return Err(self.transport_error(format!(
                        "Failed reserving {step} bytes for bridge worker payload: {e}"
                    )));
                }
                let start = payload.len();
                payload.resize(start + step, 0);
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
                remaining -= step;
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

        let rss_mb = trailer
            .get("rss_mb")
            .and_then(|v| v.as_f64())
            .filter(|v| v.is_finite() && *v >= 0.0);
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
        if let Ok(mut child) = self.child.lock() {
            if matches!(child.try_wait(), Ok(None)) {
                crate::security::kill_process_group(self.pid);
                let _ = child.kill();
                let _ = child.wait();
            }
        }
        if let Some(handle) = self.stderr_drain.take() {
            let _ = handle.join();
        }
    }
}

fn require_non_empty_arg<'a>(args: &'a [String], idx: usize, flag: &str) -> Result<&'a str, String> {
    let val = args
        .get(idx)
        .ok_or_else(|| format!("Missing value for {flag}"))?;
    if val.trim().is_empty() {
        return Err(format!("Empty value for {flag}"));
    }
    Ok(val.as_str())
}

fn validate_finite_csv_tuple(raw: &str, expected: usize, flag: &str) -> Result<(), String> {
    let parts: Vec<&str> = raw.split(',').map(str::trim).collect();
    if parts.len() != expected || parts.iter().any(|p| p.is_empty()) {
        return Err(format!(
            "Invalid {flag} '{raw}': expected {expected} comma-separated finite floats"
        ));
    }
    for p in parts {
        let v = p
            .parse::<f64>()
            .map_err(|e| format!("Invalid {flag} component '{p}': {e}"))?;
        if !v.is_finite() {
            return Err(format!("Invalid {flag} '{raw}': values must be finite"));
        }
    }
    Ok(())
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
    if args.len() > BRIDGE_WORKER_MAX_CMD_ARGS {
        return Err(format!(
            "Bridge command has too many arguments ({} > {BRIDGE_WORKER_MAX_CMD_ARGS})",
            args.len()
        ));
    }
    for arg in &args {
        if arg.len() > BRIDGE_WORKER_MAX_ARG_BYTES {
            return Err(format!(
                "Bridge command argument exceeded {BRIDGE_WORKER_MAX_ARG_BYTES} byte limit"
            ));
        }
        if arg.contains('\0') {
            return Err("Bridge command argument must not contain NUL bytes".to_string());
        }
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
            if arg.trim().is_empty() {
                return Err("Bridge command snapshot path must not be empty".to_string());
            }
            if snapshot.is_some() {
                return Err("Bridge command provided multiple snapshot paths".to_string());
            }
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
                let val = require_non_empty_arg(&args, i + 1, "--max-cells")?;
                let parsed = val
                    .parse::<u64>()
                    .map_err(|e| format!("Invalid --max-cells '{val}': {e}"))?;
                if parsed == 0 {
                    return Err("Invalid --max-cells '0': must be a positive integer".to_string());
                }
                max_cells = Some(parsed);
                i += 2;
            }
            "--bbox" => {
                let val = require_non_empty_arg(&args, i + 1, "--bbox")?;
                validate_finite_csv_tuple(val, 6, "--bbox")?;
                bbox = Some(val.to_string());
                i += 2;
            }
            "--center" => {
                let val = require_non_empty_arg(&args, i + 1, "--center")?;
                validate_finite_csv_tuple(val, 3, "--center")?;
                center = Some(val.to_string());
                i += 2;
            }
            "--radius" => {
                let val = require_non_empty_arg(&args, i + 1, "--radius")?;
                let parsed = val
                    .parse::<f64>()
                    .map_err(|e| format!("Invalid --radius '{val}': {e}"))?;
                if !parsed.is_finite() || parsed <= 0.0 {
                    return Err(format!(
                        "Invalid --radius '{val}': must be a finite positive number"
                    ));
                }
                radius = Some(parsed);
                i += 2;
            }
            "--shards" => {
                let val = require_non_empty_arg(&args, i + 1, "--shards")?;
                shards = Some(val.to_string());
                i += 2;
            }
            "--brick-ranges" => {
                let val = require_non_empty_arg(&args, i + 1, "--brick-ranges")?;
                brick_ranges = Some(val.to_string());
                i += 2;
            }
            "--brick-ranges-file" => {
                let val = require_non_empty_arg(&args, i + 1, "--brick-ranges-file")?;
                brick_ranges_file = Some(val.to_string());
                i += 2;
            }
            "--chunk-rows" => {
                let val = require_non_empty_arg(&args, i + 1, "--chunk-rows")?;
                let parsed = val
                    .parse::<u64>()
                    .map_err(|e| format!("Invalid --chunk-rows '{val}': {e}"))?;
                if parsed == 0 {
                    return Err("Invalid --chunk-rows '0': must be a positive integer".to_string());
                }
                chunk_rows = Some(parsed);
                i += 2;
            }
            "--defer-star-hsml" => {
                let val = require_non_empty_arg(&args, i + 1, "--defer-star-hsml")?;
                defer_star_hsml = Some(val.to_string());
                i += 2;
            }
            "--athena-units" => {
                let val = require_non_empty_arg(&args, i + 1, "--athena-units")?;
                athena_units = Some(val.to_string());
                i += 2;
            }
            other if !other.starts_with('-') => {
                if other.trim().is_empty() {
                    return Err("Bridge command snapshot path must not be empty".to_string());
                }
                if snapshot.is_some() {
                    return Err("Bridge command provided multiple snapshot paths".to_string());
                }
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
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| "Bridge worker timeout duration overflow".to_string())?;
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
    run_controlled(slot, bridge_script, req, timeout, max_payload_bytes, max_idle_rss_mb, None)
}

fn run_controlled(
    slot: &Mutex<Option<BridgeWorker>>,
    bridge_script: &Path,
    req: &serde_json::Value,
    timeout: Duration,
    max_payload_bytes: usize,
    max_idle_rss_mb: Option<f64>,
    control: Option<&LoadControl>,
) -> Result<BridgeWorkerReply, String> {
    let stopped = || control.is_some_and(LoadControl::cancelled);
    if bridge_script.as_os_str().is_empty() {
        return Err("Bridge worker script path must not be empty".to_string());
    }
    validate_max_idle_rss_mb(max_idle_rss_mb)?;
    let deadline = Instant::now()
        .checked_add(timeout)
        .ok_or_else(|| "Bridge worker timeout duration overflow".to_string())?;
    let _permit = acquire_bridge_worker_permit(timeout)?;
    if stopped() {
        return Err(LOAD_STOPPED.to_string());
    }

    let mut worker_opt = slot.lock().ok().and_then(|mut guard| guard.take());
    if let Some(ref w) = worker_opt {
        // A worker of another interpreter predates the install that gave us this one.
        if !w.is_alive() || w.python != bridge_python() {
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

        match worker.execute_controlled(req, ipc_timeout, max_payload_bytes, control) {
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
            Err(_) if stopped() => return Err(LOAD_STOPPED.to_string()),
            Err(BridgeWorkerError::Transport(_)) if used_pooled => {
                drop(worker);
                worker = BridgeWorker::spawn(bridge_script, max_idle_rss_mb)?;
                used_pooled = false;
            }
            Err(
                BridgeWorkerError::Timeout(msg)
                | BridgeWorkerError::TooLarge(msg)
                | BridgeWorkerError::Transport(msg),
            ) => {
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
    control: Option<&LoadControl>,
) -> Result<(Vec<u8>, String), String> {
    let mut req = load_request_from_command(cmd)?;
    req["progress"] = control.is_some().into();
    let reply = run_controlled(
        bridge_worker_slot(),
        bridge_script,
        &req,
        BRIDGE_WORKER_LOAD_TIMEOUT,
        BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
        None,
        control,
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
    if star_coords_npy.as_os_str().is_empty() {
        return Err("Deferred star hsml coordinate path must not be empty".to_string());
    }
    let path_str = star_coords_npy.to_string_lossy();
    if path_str.contains('\0') {
        return Err("Deferred star hsml coordinate path must not contain NUL bytes".to_string());
    }
    if num_stars
        .checked_mul(4)
        .is_none_or(|n| n > BRIDGE_WORKER_MAX_PAYLOAD_BYTES)
    {
        return Err(format!(
            "Deferred star hsml size for {num_stars} stars exceeds {BRIDGE_WORKER_MAX_PAYLOAD_BYTES} byte limit"
        ));
    }
    let req = serde_json::json!({
        "op": "star_hsml",
        "path": path_str,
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

    /// Stopping a load used to look like a crash of the pooled worker, which was retried: a second reader then
    /// read the whole file again. The same retry repeated every load that outgrew the byte limit.
    #[test]
    fn a_stopped_or_oversized_load_ends_the_reader_and_is_not_read_again() {
        let dir = unique_tmp_dir("cgs-bridge-worker-stop");
        let mock = dir.join("mock_stop.py");
        let reads = dir.join("reads.txt");
        std::fs::write(
            &mock,
            format!(
                r#"import json, os, struct, sys, time
out = sys.stdout.buffer
def say(o):
    out.write((json.dumps(o) + "\n").encode()); out.flush()
for raw in sys.stdin:
    mode = json.loads(raw).get("snapshot")
    if mode != "ok":
        with open({reads:?}, "a") as f:
            f.write(str(os.getpid()) + "\n")
    if mode == "slow":
        say({{"progress": 37}})
        time.sleep(60)
    say({{"ok": True}})
    body = b"x" * (4096 if mode == "big" else 4)
    out.write(struct.pack("<I", len(body)) + body + struct.pack("<I", 0))
    say({{"ok": True, "recycle": False}})
"#,
                reads = reads.to_string_lossy()
            ),
        )
        .unwrap();
        let slot = Mutex::new(None::<BridgeWorker>);
        let run = |mode: &str, control: Option<&LoadControl>| {
            let req = serde_json::json!({"op": "load", "snapshot": mode});
            run_controlled(&slot, &mock, &req, Duration::from_secs(50), 1024, None, control)
        };
        let read_count = || std::fs::read_to_string(&reads).unwrap_or_default().lines().count();

        run("ok", None).unwrap();
        assert!(slot.lock().unwrap().is_some(), "the next load must start from a pooled worker");
        let cancel = Arc::new(AtomicBool::new(false));
        let seen = Arc::new(Mutex::new(Vec::new()));
        let (stop, log) = (Arc::clone(&cancel), Arc::clone(&seen));
        let control = LoadControl {
            cancel,
            on_progress: Box::new(move |p| {
                log.lock().unwrap().push(p);
                stop.store(true, Ordering::SeqCst); // the user presses Cancel at 37%
            }),
        };
        let started = Instant::now();
        assert_eq!(run("slow", Some(&control)).unwrap_err(), LOAD_STOPPED);
        assert!(started.elapsed() < Duration::from_secs(30), "the reader slept on");
        assert_eq!(*seen.lock().unwrap(), vec![37]);
        assert_eq!(read_count(), 1, "a stopped load was read again");
        assert!(slot.lock().unwrap().is_none(), "the stopped reader still holds its memory");
        assert_eq!(run("ok", Some(&control)).unwrap_err(), LOAD_STOPPED, "a load stopped while it queued must not start");

        run("ok", None).unwrap();
        let err = run("big", None).unwrap_err();
        assert!(err.contains("Choose Auto"), "{err}");
        assert_eq!(read_count(), 2, "an oversized load was read again");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_worker_of_another_python_is_replaced_and_missing_readers_are_noticed() {
        let dir = unique_tmp_dir("cgs-bridge-worker-python");
        let mock = dir.join("mock_pid.py");
        std::fs::write(
            &mock,
            r#"import json, os, struct, sys
for raw in sys.stdin:
    b = str(os.getpid()).encode()
    sys.stdout.buffer.write(b'{"ok": true}\n' + struct.pack("<I", len(b)) + b + struct.pack("<I", 0) + b'{"ok": true}\n')
    sys.stdout.buffer.flush()
"#,
        )
        .unwrap();
        let slot = Mutex::new(None::<BridgeWorker>);
        let pid = || {
            let req = serde_json::json!({"op": "load"});
            run_via_slot(&slot, &mock, &req, Duration::from_secs(20), 1024, None).unwrap().payload
        };
        let first = pid();
        assert_eq!(pid(), first, "a healthy worker is reused");
        slot.lock().unwrap().as_mut().unwrap().python = "/before/the/install/python3".into();
        assert_ne!(pid(), first, "the worker from before the install must not answer");
        assert!(!has_readers("/no/such/python3"));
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

    #[test]
    fn load_request_from_command_rejects_invalid_and_non_finite_args() {
        let mut empty_cmd = Command::new("python3");
        assert!(load_request_from_command(&empty_cmd).is_err());
        empty_cmd.arg("scripts/hdf5_mmap_bridge.py");
        assert!(load_request_from_command(&empty_cmd).is_err());

        let invalid_cases: &[&[&str]] = &[
            &["--", ""],
            &["--", "   "],
            &["snap_a.hdf5", "snap_b.hdf5"],
            &["--radius", "NaN", "snap.hdf5"],
            &["--radius", "inf", "snap.hdf5"],
            &["--radius", "-5.0", "snap.hdf5"],
            &["--radius", "0", "snap.hdf5"],
            &["--max-cells", "0", "snap.hdf5"],
            &["--chunk-rows", "0", "snap.hdf5"],
            &["--bbox", "0,0,0,1,1", "snap.hdf5"],
            &["--bbox", "0,0,0,1,NaN,1", "snap.hdf5"],
            &["--bbox", "0,,0,1,1,1", "snap.hdf5"],
            &["--center", "0,inf,0", "snap.hdf5"],
            &["--center", "0,0", "snap.hdf5"],
            &["--defer-star-hsml", "  ", "snap.hdf5"],
            &["--shards", "", "snap.hdf5"],
            &["--unknown-flag", "snap.hdf5"],
        ];
        for args in invalid_cases {
            let mut cmd = Command::new("python3");
            cmd.arg("scripts/hdf5_mmap_bridge.py").args(*args);
            assert!(
                load_request_from_command(&cmd).is_err(),
                "expected error for args {args:?}"
            );
        }

        let mut too_many = Command::new("python3");
        too_many.arg("scripts/hdf5_mmap_bridge.py");
        for _ in 0..=BRIDGE_WORKER_MAX_CMD_ARGS {
            too_many.arg("--emit-stats");
        }
        too_many.arg("snap.hdf5");
        assert!(load_request_from_command(&too_many).is_err());
    }

    #[test]
    fn spawn_run_via_slot_and_permit_reject_invalid_bounds_and_overflow() {
        let slot: Mutex<Option<BridgeWorker>> = Mutex::new(None);
        let req = serde_json::json!({"op": "ping"});
        assert!(BridgeWorker::spawn(Path::new(""), None).is_err());
        assert!(run_via_slot(&slot, Path::new(""), &req, Duration::from_secs(1), 1024, None).is_err());
        for bad_rss in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -10.0, 1.0e9] {
            assert!(
                BridgeWorker::spawn(Path::new("nonexistent.py"), Some(bad_rss)).is_err(),
                "expected error for max_idle_rss_mb={bad_rss}"
            );
            assert!(
                run_via_slot(
                    &slot,
                    Path::new("nonexistent.py"),
                    &req,
                    Duration::from_secs(1),
                    1024,
                    Some(bad_rss),
                )
                .is_err()
            );
        }
        assert!(acquire_bridge_worker_permit(Duration::MAX).is_err());
        assert!(run_via_slot(&slot, Path::new("nonexistent.py"), &req, Duration::MAX, 1024, None).is_err());
        assert!(compute_deferred_star_hsml_via_worker(Path::new("x.py"), Path::new(""), 1).is_err());
        assert!(
            compute_deferred_star_hsml_via_worker(
                Path::new("x.py"),
                Path::new("stars.npy"),
                (BRIDGE_WORKER_MAX_PAYLOAD_BYTES / 4) + 1,
            )
            .is_err()
        );
    }

    #[test]
    fn read_bounded_line_enforces_limit_and_handles_utf8_and_max_bound() {
        let mut ok_reader = std::io::Cursor::new(b"hello\n".to_vec());
        assert_eq!(read_bounded_line(&mut ok_reader, 6).unwrap(), "hello\n");

        let mut over_reader = std::io::Cursor::new(b"hello\n".to_vec());
        assert!(read_bounded_line(&mut over_reader, 5).is_err());

        let mut bad_utf8 = std::io::Cursor::new(vec![0xff, 0xfe, b'\n']);
        assert!(read_bounded_line(&mut bad_utf8, 16).is_err());

        let mut max_reader = std::io::Cursor::new(b"ok\n".to_vec());
        assert_eq!(read_bounded_line(&mut max_reader, usize::MAX).unwrap(), "ok\n");
    }

    #[test]
    fn execute_request_guards_non_object_truncated_huge_chunk_error_cap_and_rss() {
        let dir = unique_tmp_dir("cgs-bridge-worker-guards");
        let mock = dir.join("mock_guards.py");
        std::fs::write(
            &mock,
            r#"import json, struct, sys
out = sys.stdout.buffer
for raw in sys.stdin:
    line = raw.strip()
    if not line:
        continue
    req = json.loads(line)
    mode = req.get('mode', '')
    if mode == 'long_err':
        out.write((json.dumps({"ok": False, "error": "a" + "é" * 5000, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'neg_rss':
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        out.write(struct.pack("<I", 2) + b"OK")
        out.write(struct.pack("<I", 0))
        out.write((json.dumps({"ok": True, "rss_mb": -5.0, "recycle": False}) + "\n").encode())
        out.flush()
    elif mode == 'bogus_chunk':
        out.write((json.dumps({"ok": True, "stream": "chunked"}) + "\n").encode())
        # Claim 500 MiB chunk and immediately terminate; server must fail without allocating 500 MiB.
        out.write(struct.pack("<I", 500 * 1024 * 1024))
        out.flush()
        sys.exit(0)
"#,
        )
        .unwrap();

        let mut worker = BridgeWorker::spawn(&mock, None).unwrap();
        let pid = worker.pid();

        // Non-object request fails as Application error without killing worker.
        let non_obj = worker
            .execute_request(&serde_json::json!(["not", "an", "object"]), Duration::from_secs(5), 1024)
            .unwrap_err();
        assert!(matches!(non_obj, BridgeWorkerError::Application { recycle: false, .. }));
        assert_eq!(worker.pid(), pid);

        // Oversized UTF-8 error message is truncated on a valid char boundary.
        let long_err = worker
            .execute_request(&serde_json::json!({"mode": "long_err"}), Duration::from_secs(5), 1024)
            .unwrap_err();
        match long_err {
            BridgeWorkerError::Application { message, .. } => {
                assert!(message.len() <= BRIDGE_WORKER_ERROR_MSG_MAX_BYTES);
                assert!(!message.is_empty());
            }
            other => panic!("expected Application error, got {other:?}"),
        }

        // Negative rss_mb in trailer is sanitized to None.
        let ok_reply = worker
            .execute_request(&serde_json::json!({"mode": "neg_rss"}), Duration::from_secs(5), 1024)
            .unwrap();
        assert_eq!(ok_reply.payload, b"OK");
        assert_eq!(ok_reply.rss_mb, None);

        // Huge declared chunk followed by EOF fails cleanly as Transport error.
        let bogus = worker
            .execute_request(
                &serde_json::json!({"mode": "bogus_chunk"}),
                Duration::from_secs(5),
                BRIDGE_WORKER_MAX_PAYLOAD_BYTES,
            )
            .unwrap_err();
        assert!(matches!(bogus, BridgeWorkerError::Transport(_)));

        let _ = std::fs::remove_dir_all(&dir);
    }
}
