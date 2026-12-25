//! Simulation & snapshot inspection, generalized HDF5/FITS loading bridge,
//! subvolume streaming, and Monte Carlo sightline survey handlers.

use crate::api_helpers::bad_request;
use crate::{routes_spectra::resolve_ionization_model, AppState};
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::derived_cache::DerivedCacheKey;
use cgs_core::{
    absorbers::SpiceConfig,
    io::{
        filter_snapshot_subvolume_with_bbox,
        fits_loader::{load_fits_cube, FitsCube3D},
        inspect_path_fast,
        multifile::{
            apply_eeos_unless_grid_code, attach_brick_cull_args, bridge_header_cosmology,
            bridge_snapshot_via_cache_slot, canonical_sidecar_index_path, find_sidecar_index,
            load_hdf5_subvolume_deferring_star_hsml_with_runner,
            load_multifile_subvolume_with_bbox, plan_brick_index_culling_for_bbox,
            resolve_snapshot_shards, FileFormat, SnapshotShardSet, StreamingLoadStats,
            SubvolumeFilter,
        },
        schema::{FieldAliasTable, PartTypeCounts, SimCodeKind},
        SimulationManifest,
    },
    frame::{solve_galaxy_frame, FrameOpts, FrameTracer, GalaxyFrame},
    ionization::{IonId, ALL_IONS},
    kernel_ray::EstimatorRecord,
    snapshot::{GasSnapshot, SimFormat, SnapshotMeta},
    survey::{
        cast_sightline_survey, cast_survey_absorber_catalog, format_absorber_catalog_csv,
        SurveyAbsorberCatalogConfig, SurveyConfig, DEFAULT_ABSORBER_RADIAL_BINS,
        DEFAULT_SURVEY_RAYS, DEFAULT_SURVEY_SEED, MAX_ABSORBER_RADIAL_BINS, MAX_SURVEY_RAYS,
    },
};
use crate::bridge_worker::LoadControl;
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashMap};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Condvar, Mutex, OnceLock,
};
use std::time::{Duration, Instant};

#[derive(Debug, Deserialize)]
pub struct SnapshotOpenRequest {
    /// Local path to `.hdf5`, `.h5`, `snapdir_*`, `.fits`, `.fit`, `.npz`, `.cgs-snap`, `.bin`
    /// OR a preset ID (`demo-cgm`, `demo-icm`, `demo-ism`, `demo-igm`).
    #[serde(alias = "path", alias = "demo")]
    pub path_or_preset: String,
    /// Optional cell count for synthetic demo presets or max-cells cap for huge snapshots.
    #[serde(default)]
    pub num_cells: Option<usize>,
    /// Optional cell budget cap for bounded-RAM streaming (accepted alongside or instead of `num_cells`).
    #[serde(default)]
    pub max_cells: Option<usize>,
    /// Optional spherical subvolume crop center `[x, y, z]` in physical kpc (`None` = the main galaxy).
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional spherical subvolume crop radius in physical kpc.
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    /// Optional spatial frustum/box crop `[xmin, ymin, zmin, xmax, ymax, zmax]` in physical kpc.
    #[serde(default)]
    pub bbox: Option<[f64; 6]>,
}

impl SnapshotOpenRequest {
    fn effective_max_cells(&self) -> Option<usize> {
        self.max_cells.or(self.num_cells)
    }

    fn raw_subvolume_filter(&self) -> SubvolumeFilter {
        SubvolumeFilter {
            center_kpc: self.center_kpc,
            radius_kpc: self.radius_kpc,
            max_cells: self.effective_max_cells(),
        }
    }
}

/// Upper bound on synthetic demo preset cell count to prevent OOM allocations on open requests.
const MAX_SYNTHETIC_PRESET_CELLS: usize = 1_000_000;
/// Upper bound on survey impact parameter [kpc] so `b_min^2` / `b_max^2` cannot overflow to Inf/NaN.
const MAX_SURVEY_IMPACT_KPC: f64 = 1.0e9;

pub(crate) fn is_builtin_preset_name(name: &str) -> bool {
    matches!(
        name.to_ascii_lowercase().as_str(),
        "demo-cgm" | "cgm" | "demo-icm" | "icm" | "demo-ism" | "ism" | "demo-igm" | "igm"
    )
}

fn validate_open_params(
    subvolume: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<(), String> {
    if let Some(c) = subvolume.center_kpc {
        if !c.iter().all(|v| v.is_finite()) {
            return Err("center_kpc must contain three finite numbers".to_string());
        }
    }
    if let Some(r) = subvolume.radius_kpc {
        if !r.is_finite() || r <= 0.0 {
            return Err(format!(
                "radius_kpc must be a finite positive number, got {r}"
            ));
        }
    }
    if subvolume.max_cells == Some(0) {
        return Err("max_cells must be >= 1 (got 0)".to_string());
    }
    if let Some(b) = bbox {
        if !b.iter().all(|v| v.is_finite()) {
            return Err("bbox must contain six finite coordinates".to_string());
        }
    }
    Ok(())
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SnapshotOpenResponse {
    pub status: String,
    pub source: String,
    pub kdtree_build_ms: f64,
    pub meta: SnapshotMeta,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_stats: Option<StreamingLoadStats>,
}

#[derive(Debug, Deserialize)]
pub struct SimulationInspectRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimulationInspectResponse {
    #[serde(flatten)]
    pub manifest: SimulationManifest,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub hubble: Option<f64>,
    #[serde(default)]
    pub is_cutout: bool,
    #[serde(default)]
    pub part_counts: BTreeMap<String, u64>,
    #[serde(default)]
    pub gas_fields: Vec<String>,
    #[serde(default)]
    pub star_fields: Vec<String>,
    #[serde(default)]
    pub dm_fields: Vec<String>,
    #[serde(default)]
    pub bh_fields: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub arrays: Option<serde_json::Value>,
    /// Problems found during inspection (bridge failure, missing shards, no gas, missing units).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub coordinates: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub time_code: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub cycle: Option<u64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain_left_code: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub domain_right_code: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_grid_size: Option<[usize; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root_grid_ratio: Option<[f64; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub meshblock_size: Option<[usize; 3]>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub num_meshblocks: Option<usize>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub max_level: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub datasets: Option<Vec<String>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub code_units: Option<serde_json::Value>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub units_error: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct SimulationOpenRequest {
    /// Path to single/multi-file HDF5, `snapdir_*`, `.fits`/`.fit` 3D/4D cube, `.npz`, `.cgs-snap`, or preset ID.
    #[serde(default)]
    pub path: Option<String>,
    /// Backward-compatible alias accepted alongside or instead of `path` without serde duplicate-field 422 errors.
    #[serde(default)]
    pub path_or_preset: Option<String>,
    /// Optional cell cap for subsampling huge multi-file snapshots (or synthetic presets).
    #[serde(default)]
    pub max_cells: Option<usize>,
    /// Backward-compatible alias for `max_cells`.
    #[serde(default)]
    pub num_cells: Option<usize>,
    /// Optional spherical subvolume crop center `[x, y, z]` in physical kpc (`None` = the main galaxy).
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional spherical subvolume crop radius in physical kpc.
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    /// Optional spatial frustum/box crop `[xmin, ymin, zmin, xmax, ymax, zmax]` in physical kpc.
    #[serde(default)]
    pub bbox: Option<[f64; 6]>,
}

impl SimulationOpenRequest {
    fn effective_path(&self) -> String {
        self.path
            .as_deref()
            .filter(|s| !s.trim().is_empty())
            .or_else(|| {
                self.path_or_preset
                    .as_deref()
                    .filter(|s| !s.trim().is_empty())
            })
            .unwrap_or("")
            .to_string()
    }

    fn effective_max_cells(&self) -> Option<usize> {
        self.max_cells.or(self.num_cells)
    }

    fn raw_subvolume_filter(&self) -> SubvolumeFilter {
        SubvolumeFilter {
            center_kpc: self.center_kpc,
            radius_kpc: self.radius_kpc,
            max_cells: self.effective_max_cells(),
        }
    }
}

#[derive(Debug, Serialize, Deserialize)]
pub struct SimulationOpenResponse {
    pub status: String,
    pub source: String,
    pub format: String,
    pub shard_count: usize,
    pub kdtree_build_ms: f64,
    pub meta: SnapshotMeta,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub fits_dims: Option<[usize; 3]>,
    pub local_viz_manifest_url: String,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub streaming_stats: Option<StreamingLoadStats>,
}

pub(crate) fn resolve_python_executable() -> String {
    crate::backends_api::resolve_python_executable()
}

pub(crate) fn locate_hdf5_bridge_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_HDF5_BRIDGE") {
        let p = PathBuf::from(env_path);
        if p.exists() {
            return Some(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("hdf5_mmap_bridge.py");
    candidates.into_iter().find(|c| c.exists())
}

const INSPECT_DAEMON_TIMEOUT: Duration = Duration::from_secs(30);
const INSPECT_MAX_STDOUT_BYTES: usize = 16 * 1024 * 1024;
const BRIDGE_ONESHOT_TIMEOUT: Duration = Duration::from_secs(30);
const BRIDGE_MAX_STDERR_BYTES: usize = 1024 * 1024;

/// Read a single `\n`-terminated line from `reader` without allowing memory growth past `max_bytes`.
fn read_bounded_line<R: std::io::BufRead>(
    reader: &mut R,
    max_bytes: usize,
) -> Result<String, String> {
    let mut buf = Vec::new();
    loop {
        let available = reader
            .fill_buf()
            .map_err(|e| format!("Failed reading from inspect daemon: {e}"))?;
        if available.is_empty() {
            break;
        }
        if let Some(pos) = available.iter().position(|&b| b == b'\n') {
            let take = pos + 1;
            if buf.len().saturating_add(take) > max_bytes {
                return Err(format!(
                    "Inspect daemon stdout line exceeded {max_bytes} byte limit"
                ));
            }
            buf.extend_from_slice(&available[..take]);
            reader.consume(take);
            break;
        }
        let len = available.len();
        if buf.len().saturating_add(len) > max_bytes {
            return Err(format!(
                "Inspect daemon stdout line exceeded {max_bytes} byte limit"
            ));
        }
        buf.extend_from_slice(available);
        reader.consume(len);
    }
    String::from_utf8(buf)
        .map_err(|e| format!("Invalid UTF-8 from inspect daemon: {e}"))
}

struct BoundedCommandOutput {
    status: std::process::ExitStatus,
    stdout: Vec<u8>,
    stderr: Vec<u8>,
}

fn read_stream_bounded<R: std::io::Read>(
    mut reader: R,
    max_bytes: usize,
    exceeded_flag: Option<Arc<AtomicBool>>,
) -> Vec<u8> {
    let mut out = Vec::new();
    let mut chunk = [0_u8; 8192];
    loop {
        match reader.read(&mut chunk) {
            Ok(0) => break,
            Ok(n) => {
                if out.len().saturating_add(n) > max_bytes {
                    if let Some(ref flag) = exceeded_flag {
                        flag.store(true, Ordering::Release);
                        break;
                    }
                    let remaining = max_bytes.saturating_sub(out.len());
                    if remaining > 0 {
                        out.extend_from_slice(&chunk[..remaining]);
                    }
                    // Keep draining stderr so child never deadlocks on a full pipe.
                    continue;
                }
                out.extend_from_slice(&chunk[..n]);
            }
            Err(_) => break,
        }
    }
    out
}

fn run_command_bounded_with_timeout(
    mut cmd: std::process::Command,
    timeout: Duration,
    max_stdout_bytes: usize,
    max_stderr_bytes: usize,
    label: &str,
) -> Result<BoundedCommandOutput, String> {
    crate::security::prepare_isolated_std_subprocess(&mut cmd);
    cmd.stdout(std::process::Stdio::piped())
        .stderr(std::process::Stdio::piped());
    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to launch {label}: {e}"))?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(Some(child.id()));
    let stdout_pipe = child
        .stdout
        .take()
        .ok_or_else(|| format!("{label} stdout pipe unavailable"))?;
    let stderr_pipe = child
        .stderr
        .take()
        .ok_or_else(|| format!("{label} stderr pipe unavailable"))?;

    let stdout_exceeded = Arc::new(AtomicBool::new(false));
    let stdout_exceeded_worker = Arc::clone(&stdout_exceeded);
    let stdout_handle = std::thread::spawn(move || {
        read_stream_bounded(stdout_pipe, max_stdout_bytes, Some(stdout_exceeded_worker))
    });
    let stderr_handle =
        std::thread::spawn(move || read_stream_bounded(stderr_pipe, max_stderr_bytes, None));

    let started = Instant::now();
    let status = loop {
        match child.try_wait() {
            Ok(Some(status)) => break status,
            Ok(None) => {
                if stdout_exceeded.load(Ordering::Acquire) {
                    pg_guard.kill_now();
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "{label} stdout exceeded {max_stdout_bytes} byte limit"
                    ));
                }
                if started.elapsed() >= timeout {
                    pg_guard.kill_now();
                    let _ = child.kill();
                    let _ = child.wait();
                    let _ = stdout_handle.join();
                    let _ = stderr_handle.join();
                    return Err(format!(
                        "{label} timed out after {}s",
                        timeout.as_secs()
                    ));
                }
                std::thread::sleep(Duration::from_millis(10));
            }
            Err(e) => {
                pg_guard.kill_now();
                let _ = child.kill();
                let _ = child.wait();
                let _ = stdout_handle.join();
                let _ = stderr_handle.join();
                return Err(format!("Failed waiting for {label}: {e}"));
            }
        }
    };
    pg_guard.disarm();

    let stdout = stdout_handle.join().unwrap_or_default();
    let stderr = stderr_handle.join().unwrap_or_default();
    if stdout_exceeded.load(Ordering::Acquire) {
        return Err(format!(
            "{label} stdout exceeded {max_stdout_bytes} byte limit"
        ));
    }

    Ok(BoundedCommandOutput {
        status,
        stdout,
        stderr,
    })
}

struct InspectDaemon {
    child: Arc<Mutex<std::process::Child>>,
    python: String,
    pg_guard: Arc<crate::security::ChildProcessGroupGuard>,
    stdin: std::io::BufWriter<std::process::ChildStdin>,
    stdout: std::io::BufReader<std::process::ChildStdout>,
    stderr_tail: Arc<Mutex<String>>,
}

/// Structured error classification for [`InspectDaemon::inspect_with_limits`].
#[derive(Debug, Clone, PartialEq, Eq)]
enum InspectDaemonError {
    /// Daemon remained healthy and returned a valid JSON error payload (`{"ok": false, ...}`).
    Application(String),
    /// Daemon timed out and was killed by the watchdog; do not trigger a second 30s oneshot.
    Timeout(String),
    /// Pipe/IO failure, unexpected EOF, oversized line, or corrupt JSON; daemon is unhealthy.
    Transport(String),
}

impl InspectDaemon {
    fn spawn(bridge: &std::path::Path) -> Result<Self, String> {
        let python = crate::bridge_worker::bridge_python();
        let mut cmd = std::process::Command::new(&python);
        cmd.arg(bridge)
            .arg("--inspect-daemon")
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        crate::security::prepare_isolated_std_subprocess(&mut cmd);
        let mut child = cmd
            .spawn()
            .map_err(|e| format!("Failed to spawn {python} inspect daemon: {e}"))?;
        let pg_guard = Arc::new(crate::security::ChildProcessGroupGuard::new(Some(child.id())));
        let stdin = child
            .stdin
            .take()
            .ok_or_else(|| "Inspect daemon stdin unavailable".to_string())?;
        let stdout = child
            .stdout
            .take()
            .ok_or_else(|| "Inspect daemon stdout unavailable".to_string())?;
        let stderr_tail = Arc::new(Mutex::new(String::new()));
        if let Some(stderr) = child.stderr.take() {
            let tail = Arc::clone(&stderr_tail);
            let _ = std::thread::Builder::new()
                .name("cgs-inspect-daemon-stderr".to_string())
                .spawn(move || {
                    use std::io::Read;
                    let mut reader = std::io::BufReader::new(stderr);
                    let mut buf = [0u8; 1024];
                    loop {
                        match reader.read(&mut buf) {
                            Ok(0) | Err(_) => break,
                            Ok(n) => {
                                let chunk = String::from_utf8_lossy(&buf[..n]);
                                if let Ok(mut s) = tail.lock() {
                                    s.push_str(&chunk);
                                    const MAX_TAIL: usize = 4096;
                                    if s.len() > MAX_TAIL {
                                        let mut cut = s.len() - MAX_TAIL;
                                        while cut < s.len() && !s.is_char_boundary(cut) {
                                            cut += 1;
                                        }
                                        s.drain(..cut);
                                    }
                                }
                            }
                        }
                    }
                });
        }
        Ok(Self {
            child: Arc::new(Mutex::new(child)),
            python,
            pg_guard,
            stdin: std::io::BufWriter::new(stdin),
            stdout: std::io::BufReader::new(stdout),
            stderr_tail,
        })
    }

    fn inspect_with_limits(
        &mut self,
        path: &std::path::Path,
        primary_only: bool,
        timeout: Duration,
        max_stdout_bytes: usize,
    ) -> Result<serde_json::Value, InspectDaemonError> {
        use std::io::Write;
        let req = serde_json::json!({
            "path": path.to_string_lossy(),
            "primary_only": primary_only,
        });
        writeln!(self.stdin, "{req}")
            .map_err(|e| InspectDaemonError::Transport(format!("Failed writing to inspect daemon: {e}")))?;
        self.stdin
            .flush()
            .map_err(|e| InspectDaemonError::Transport(format!("Failed flushing inspect daemon stdin: {e}")))?;

        let done = Arc::new((Mutex::new(false), Condvar::new()));
        let timed_out = Arc::new(AtomicBool::new(false));
        let done_watchdog = Arc::clone(&done);
        let timed_out_watchdog = Arc::clone(&timed_out);
        let child_watchdog = Arc::clone(&self.child);
        let pg_guard_watchdog = Arc::clone(&self.pg_guard);
        let watchdog = std::thread::spawn(move || {
            let (lock, cvar) = &*done_watchdog;
            let guard = lock.lock().unwrap_or_else(|e| e.into_inner());
            let (guard, wait_res) = cvar
                .wait_timeout_while(guard, timeout, |finished| !*finished)
                .unwrap_or_else(|e| e.into_inner());
            if !*guard && wait_res.timed_out() {
                timed_out_watchdog.store(true, Ordering::Release);
                pg_guard_watchdog.kill_now();
                if let Ok(mut child) = child_watchdog.lock() {
                    let _ = child.kill();
                }
            }
        });

        let line_res = read_bounded_line(&mut self.stdout, max_stdout_bytes);

        {
            let (lock, cvar) = &*done;
            let mut finished = lock.lock().unwrap_or_else(|e| e.into_inner());
            *finished = true;
            cvar.notify_all();
        }
        let _ = watchdog.join();

        if timed_out.load(Ordering::Acquire) {
            return Err(InspectDaemonError::Timeout(format!(
                "Inspect daemon timed out after {}s",
                timeout.as_secs()
            )));
        }

        let line = match line_res {
            Ok(l) => l,
            Err(err) => {
                self.pg_guard.kill_now();
                if let Ok(mut child) = self.child.lock() {
                    let _ = child.kill();
                }
                return Err(InspectDaemonError::Transport(err));
            }
        };
        if line.is_empty() {
            let err_tail = self
                .stderr_tail
                .lock()
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty());
            let msg = match err_tail {
                Some(tail) => format!("Inspect daemon closed stdout (stderr: {tail})"),
                None => "Inspect daemon closed stdout".to_string(),
            };
            return Err(InspectDaemonError::Transport(msg));
        }
        let parsed: serde_json::Value = serde_json::from_str(line.trim())
            .map_err(|e| InspectDaemonError::Transport(format!("Invalid JSON from inspect daemon: {e}")))?;
        if parsed.get("ok").and_then(|v| v.as_bool()) == Some(true) {
            parsed.get("manifest").cloned().ok_or_else(|| {
                InspectDaemonError::Transport(
                    "Missing manifest field in inspect daemon response".to_string(),
                )
            })
        } else {
            let err = parsed
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Inspect daemon reported an error");
            Err(InspectDaemonError::Application(err.to_string()))
        }
    }
}

impl Drop for InspectDaemon {
    fn drop(&mut self) {
        self.pg_guard.kill_now();
        if let Ok(mut child) = self.child.lock() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

fn inspect_daemon_slot() -> &'static Mutex<Option<InspectDaemon>> {
    static SLOT: OnceLock<Mutex<Option<InspectDaemon>>> = OnceLock::new();
    SLOT.get_or_init(|| Mutex::new(None))
}

#[derive(Clone)]
struct CachedBridgeInspect {
    mtime_ns: u128,
    size_bytes: u64,
    sidecar_stamp: Vec<(String, u128, u64)>,
    payload: Arc<serde_json::Value>,
}

fn bridge_inspect_cache() -> &'static Mutex<HashMap<(PathBuf, bool), CachedBridgeInspect>> {
    static CACHE: OnceLock<Mutex<HashMap<(PathBuf, bool), CachedBridgeInspect>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(HashMap::new()))
}

fn file_mtime_and_size(path: &std::path::Path) -> Option<(u128, u64)> {
    let meta = std::fs::metadata(path).ok()?;
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some((mtime_ns, meta.len()))
}

pub(crate) fn prewarm_bridge_inspect_daemon() {
    let Some(bridge) = locate_hdf5_bridge_script() else {
        return;
    };
    let _ = std::thread::Builder::new()
        .name("cgs-inspect-prewarm".to_string())
        .spawn(move || {
            let needs_spawn = inspect_daemon_slot()
                .lock()
                .map(|g| g.is_none())
                .unwrap_or(false);
            if !needs_spawn {
                return;
            }
            if let Ok(daemon) = InspectDaemon::spawn(&bridge) {
                if let Ok(mut guard) = inspect_daemon_slot().lock() {
                    if guard.is_none() {
                        *guard = Some(daemon);
                    }
                }
            }
        });
}

fn run_bridge_inspect_oneshot(
    bridge: &std::path::Path,
    path: &std::path::Path,
    primary_only: bool,
) -> Result<serde_json::Value, String> {
    let python = crate::bridge_worker::bridge_python();
    let mut cmd = std::process::Command::new(&python);
    cmd.arg(bridge).arg("--inspect");
    if primary_only {
        cmd.arg("--primary-only");
    }
    cmd.arg("--").arg(path);
    crate::security::prepare_isolated_std_subprocess(&mut cmd);
    let output = run_command_bounded_with_timeout(
        cmd,
        BRIDGE_ONESHOT_TIMEOUT,
        INSPECT_MAX_STDOUT_BYTES,
        BRIDGE_MAX_STDERR_BYTES,
        "hdf5_mmap_bridge.py --inspect",
    )?;
    if !output.status.success() {
        let err = String::from_utf8_lossy(&output.stderr);
        return Err(format!("Bridge --inspect failed: {}", err.trim()));
    }
    serde_json::from_slice(&output.stdout)
        .map_err(|e| format!("Invalid JSON from hdf5_mmap_bridge.py --inspect: {e}"))
}

/// Maximum number of concurrent Python/HDF5 inspect daemons allowed in flight.
/// Prevents overlapping uncached `/api/simulation/inspect` bursts from spawning
/// unbounded Python subprocesses while still keeping `slot` unlocked during IPC.
const MAX_CONCURRENT_INSPECT_DAEMONS: usize = 2;

/// Count of inspect daemons in flight, and the signal that one finished.
type InspectLimiter = (Mutex<usize>, std::sync::Condvar);

struct InspectDaemonPermit<'a>(&'a InspectLimiter);

fn inspect_daemon_limiter() -> &'static InspectLimiter {
    static LIMITER: OnceLock<InspectLimiter> = OnceLock::new();
    LIMITER.get_or_init(InspectLimiter::default)
}

fn acquire_inspect_daemon_permit(limiter: &InspectLimiter, timeout: Duration) -> Result<InspectDaemonPermit<'_>, String> {
    let (lock, cvar) = limiter;
    let deadline = Instant::now() + timeout;
    let mut active = match lock.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    while *active >= MAX_CONCURRENT_INSPECT_DAEMONS {
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            return Err(format!(
                "Inspect worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        };
        if remaining.is_zero() {
            return Err(format!(
                "Inspect worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        }
        let (next, wait_res) = match cvar.wait_timeout(active, remaining) {
            Ok(pair) => pair,
            Err(poisoned) => poisoned.into_inner(),
        };
        active = next;
        if wait_res.timed_out() && *active >= MAX_CONCURRENT_INSPECT_DAEMONS {
            return Err(format!(
                "Inspect worker pool saturated for {:.1}s",
                timeout.as_secs_f64()
            ));
        }
    }
    *active += 1;
    Ok(InspectDaemonPermit(limiter))
}

impl Drop for InspectDaemonPermit<'_> {
    fn drop(&mut self) {
        let (lock, cvar) = self.0;
        let mut active = match lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        *active = active.saturating_sub(1);
        cvar.notify_one();
    }
}

fn run_inspect_via_slot<F>(
    limiter: &InspectLimiter,
    slot: &Mutex<Option<InspectDaemon>>,
    bridge: &std::path::Path,
    path: &std::path::Path,
    primary_only: bool,
    timeout: Duration,
    oneshot_fallback: F,
) -> Result<serde_json::Value, String>
where
    F: FnOnce() -> Result<serde_json::Value, String>,
{
    let deadline = Instant::now() + timeout;
    // Bound concurrent inspect daemons without holding `slot` across subprocess IPC.
    // Returning a healthy daemon to `slot` happens before `_permit` drops so the next
    // waiter wakes up and reuses the warm daemon instead of spawning a duplicate.
    let _permit = acquire_inspect_daemon_permit(limiter, timeout)?;

    // Check out any idle daemon under a brief lock so `slot` is NEVER held across
    // `InspectDaemon::spawn` or multi-second IPC (`inspect_with_limits`).
    // One started with another interpreter predates the install that gave us this one.
    let mut daemon_opt = slot
        .lock()
        .ok()
        .and_then(|mut guard| guard.take())
        .filter(|d| d.python == crate::bridge_worker::bridge_python());
    if daemon_opt.is_none() {
        daemon_opt = InspectDaemon::spawn(bridge).ok();
    }

    let ipc_timeout = deadline
        .saturating_duration_since(Instant::now())
        .max(Duration::from_millis(50));

    let mut result: Option<serde_json::Value> = None;
    if let Some(mut daemon) = daemon_opt {
        match daemon.inspect_with_limits(path, primary_only, ipc_timeout, INSPECT_MAX_STDOUT_BYTES)
        {
            Ok(val) => {
                if let Ok(mut guard) = slot.lock() {
                    if guard.is_none() {
                        *guard = Some(daemon);
                    }
                }
                result = Some(val);
            }
            Err(InspectDaemonError::Application(msg)) => {
                // Daemon stayed healthy and returned a valid JSON application error;
                // return it to the slot and do NOT trigger a redundant oneshot subprocess.
                if let Ok(mut guard) = slot.lock() {
                    if guard.is_none() {
                        *guard = Some(daemon);
                    }
                }
                return Err(msg);
            }
            Err(InspectDaemonError::Timeout(msg)) => {
                // Daemon was killed by watchdog on timeout; drop it and fail fast
                // instead of doubling the timeout with a redundant oneshot retry.
                drop(daemon);
                return Err(msg);
            }
            Err(InspectDaemonError::Transport(_)) => {
                drop(daemon);
            }
        }
    }

    match result {
        Some(v) => Ok(v),
        None => oneshot_fallback(),
    }
}

fn inspect_sidecar_and_shard_stamps(
    path: &std::path::Path,
    primary_only: bool,
) -> Vec<(String, u128, u64)> {
    let mut stamps = Vec::new();
    let dir = if path.is_dir() {
        Some(path)
    } else {
        path.parent()
    };
    let Some(dir) = dir else {
        return stamps;
    };
    if let Some((m, s)) = file_mtime_and_size(&dir.join("athena_units.json")) {
        stamps.push(("athena_units.json".to_string(), m, s));
    }
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let low = fname.to_ascii_lowercase();
            let track = low.starts_with("athinput.")
                || (!primary_only
                    && (low.ends_with(".hdf5") || low.ends_with(".h5") || low.ends_with(".athdf")));
            if track {
                if let Some((m, s)) = file_mtime_and_size(&entry.path()) {
                    stamps.push((fname, m, s));
                }
            }
        }
    }
    stamps.sort_by(|a, b| a.0.cmp(&b.0));
    stamps
}

fn run_bridge_inspect(
    path: &std::path::Path,
    primary_only: bool,
) -> Result<Arc<serde_json::Value>, String> {
    let cache_key = (path.to_path_buf(), primary_only);
    let stamp = file_mtime_and_size(path);
    let sidecar_stamp = inspect_sidecar_and_shard_stamps(path, primary_only);
    if let Some((mtime_ns, size_bytes)) = stamp {
        if let Ok(cache) = bridge_inspect_cache().lock() {
            if let Some(hit) = cache.get(&cache_key) {
                if hit.mtime_ns == mtime_ns
                    && hit.size_bytes == size_bytes
                    && hit.sidecar_stamp == sidecar_stamp
                {
                    return Ok(Arc::clone(&hit.payload));
                }
            }
        }
    }

    let bridge = locate_hdf5_bridge_script().ok_or_else(|| {
        "Could not locate scripts/hdf5_mmap_bridge.py; set CGS_HDF5_BRIDGE".to_string()
    })?;

    let payload = Arc::new(run_inspect_via_slot(
        inspect_daemon_limiter(),
        inspect_daemon_slot(),
        &bridge,
        path,
        primary_only,
        INSPECT_DAEMON_TIMEOUT,
        || run_bridge_inspect_oneshot(&bridge, path, primary_only),
    )?);

    if let Some((mtime_ns, size_bytes)) = stamp {
        if let Ok(mut cache) = bridge_inspect_cache().lock() {
            if cache.len() >= 256 {
                cache.clear();
            }
            cache.insert(
                cache_key,
                CachedBridgeInspect {
                    mtime_ns,
                    size_bytes,
                    sidecar_stamp,
                    payload: Arc::clone(&payload),
                },
            );
        }
    }

    Ok(payload)
}

/// HDF5/AMR open through the bridge with the stellar kNN deferred (coordinates in `star_coords_npy`);
/// the third element is the snapshot-cache slot for the filled smoothing lengths (`star_hsml::Pending`).
fn load_hdf5_via_bridge_generalized(
    path: &std::path::Path,
    shard_set: &SnapshotShardSet,
    subvolume: &SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    snap_cache: Option<&cgs_core::derived_cache::DerivedDiskCache>,
    star_coords_npy: &std::path::Path,
    control: Option<&LoadControl>,
) -> Result<(GasSnapshot, StreamingLoadStats, Option<DerivedCacheKey>), String> {
    let bridge = locate_hdf5_bridge_script().ok_or_else(|| {
        "Could not locate scripts/hdf5_mmap_bridge.py; set CGS_HDF5_BRIDGE".to_string()
    })?;
    if bbox.is_none() {
        return load_hdf5_subvolume_deferring_star_hsml_with_runner(
            path,
            subvolume,
            snap_cache,
            star_coords_npy,
            Some(&bridge),
            |cmd| {
                crate::bridge_worker::run_load_command_via_worker(&bridge, &cmd, control)
                    .map_err(cgs_core::snapshot::SnapshotError::Hdf5Bridge)
            },
        )
        .map(|(snap, stats, _, slot)| (snap, stats, slot))
        .map_err(|e| match e {
            cgs_core::snapshot::SnapshotError::Hdf5Bridge(msg) => msg,
            other => other.to_string(),
        });
    }
    let shards_total = shard_set.shards.len();

    let t0 = Instant::now();
    let clean = subvolume.sanitized();
    let cull_plan = bbox.and_then(|b| plan_brick_index_culling_for_bbox(shard_set, b, None));
    if let Some(plan) = &cull_plan {
        if plan.matching_bricks.is_empty() {
            return Err(
                "Zero gas cells matched the requested bounding box (culled via .cgs-idx)"
                    .to_string(),
            );
        }
    }

    let mut cmd = std::process::Command::new(resolve_python_executable());
    crate::security::prepare_isolated_std_subprocess(&mut cmd);
    cmd.arg(&bridge).arg("--emit-stats");
    if let Some(cap) = clean.max_cells {
        cmd.arg("--max-cells").arg(cap.to_string());
    }
    if let Some([cx, cy, cz]) = clean.center_kpc {
        cmd.arg("--center").arg(format!("{cx},{cy},{cz}"));
    }
    if let Some(r) = clean.radius_kpc {
        cmd.arg("--radius").arg(format!("{r}"));
    }
    if let Some([x0, y0, z0, x1, y1, z1]) = bbox {
        cmd.arg("--bbox")
            .arg(format!("{x0},{y0},{z0},{x1},{y1},{z1}"));
    }
    let _brick_ranges_guard = cull_plan
        .as_ref()
        .and_then(|plan| attach_brick_cull_args(&mut cmd, plan, shards_total));
    cmd.arg("--defer-star-hsml").arg(star_coords_npy);
    cmd.arg("--").arg(path);
    let _ = std::fs::remove_file(star_coords_npy);
    let (mut snap, stderr_text, star_hsml_slot) =
        bridge_snapshot_via_cache_slot(snap_cache, cmd, shard_set, &bridge, |cmd| {
            crate::bridge_worker::run_load_command_via_worker(&bridge, &cmd, control)
                .map_err(cgs_core::snapshot::SnapshotError::Hdf5Bridge)
        })
        // Keep the bridge's own message, as before the cache existed.
        .map_err(|e| match e {
            cgs_core::snapshot::SnapshotError::Hdf5Bridge(msg) => msg,
            other => other.to_string(),
        })?;
    snap.meta.cosmology = bridge_header_cosmology(&stderr_text).or(snap.meta.cosmology);
    apply_eeos_unless_grid_code(&mut snap);

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let parsed_stats = stderr_text.lines().rev().find_map(|line| {
        line.trim()
            .strip_prefix("CGS_STREAM_STATS:")
            .and_then(|json| serde_json::from_str::<StreamingLoadStats>(json.trim()).ok())
    });
    let mut stats = parsed_stats.unwrap_or(StreamingLoadStats {
        center_source: None,
        shards_total,
        shards_read: cull_plan
            .as_ref()
            .map(|p| p.selected_shards.len().min(shards_total))
            .unwrap_or(shards_total),
        shards_skipped: cull_plan
            .as_ref()
            .map(|p| shards_total.saturating_sub(p.selected_shards.len().min(shards_total)))
            .unwrap_or(0),
        raw_cells_scanned: snap.len(),
        cells_loaded: snap.len(),
        cropped_by_radius: clean.radius_kpc.is_some() || bbox.is_some(),
        strided_by_budget: clean.max_cells.is_some(),
        elapsed_ms,
        unit_warnings: Vec::new(),
        reader: None,
        stride_factor: None,
        sampling: None,
        halo_cells: None,
        extensive_rescaled: false,
        star_stride_factor: None,
        star_sampling: None,
    });
    stats.shards_total = shards_total;
    stats.shards_skipped = shards_total.saturating_sub(stats.shards_read);
    stats.cells_loaded = snap.len();
    stats.elapsed_ms = elapsed_ms;
    Ok((snap, stats, star_hsml_slot))
}

/// Convert a pure-Rust 2D/3D/4D `FitsCube3D` directly into a `GasSnapshot` so radio/IFU
/// cubes (ALMA/VLA/MUSE) immediately render inside the live WebGL2 `/api/local-viz/*` viewer
/// with zero Python dependency.
fn fits_cube_to_gas_snapshot(
    cube: &FitsCube3D,
    fallback_name: &str,
    max_cells: Option<usize>,
) -> GasSnapshot {
    let nx = cube.nx.max(1);
    let ny = cube.ny.max(1);
    let nz = cube.nz.max(1);
    let total_voxels = nx.saturating_mul(ny).saturating_mul(nz);
    let cap = max_cells.unwrap_or(500_000).max(64);

    // Compute uniform stride across active axes if cube exceeds cap (sqrt for 2D images, cbrt for 3D),
    // then advance stride whenever axis clamping causes the strided cell count to still exceed `cap`.
    let active_dims = usize::from(nx > 1) + usize::from(ny > 1) + usize::from(nz > 1);
    let mut stride = if total_voxels > cap {
        let ratio = match active_dims {
            0 | 1 => (total_voxels as f64 / cap as f64).ceil(),
            2 => (total_voxels as f64 / cap as f64).sqrt().ceil(),
            _ => (total_voxels as f64 / cap as f64).cbrt().ceil(),
        };
        (ratio as usize).max(1)
    } else {
        1
    };

    let clamp_axes = |s: usize| -> (usize, usize, usize) {
        (
            if nx > 1 { s.min(nx) } else { 1 },
            if ny > 1 { s.min(ny) } else { 1 },
            if nz > 1 { s.min(nz) } else { 1 },
        )
    };
    let (mut sx, mut sy, mut sz) = clamp_axes(stride);
    while nx
        .div_ceil(sx)
        .saturating_mul(ny.div_ceil(sy))
        .saturating_mul(nz.div_ceil(sz))
        > cap
    {
        stride = stride.saturating_add(1);
        (sx, sy, sz) = clamp_axes(stride);
    }

    let max_dim = nx.max(ny).max(nz) as f64;
    let cunit0 = cube.cunit[0].trim().to_ascii_lowercase();
    let ctype0_up = cube.ctype[0].trim().to_ascii_uppercase();
    let is_celestial_axis = ctype0_up.starts_with("RA")
        || ctype0_up.starts_with("DEC")
        || ctype0_up.starts_with("GLON")
        || ctype0_up.starts_with("GLAT");
    let cdelt0_abs = if cube.cdelt[0].is_finite() && cube.cdelt[0].abs() > 0.0 {
        Some(cube.cdelt[0].abs())
    } else {
        None
    };
    // Nominal angular-diameter distance (10 Mpc) used when converting angular FITS sky axes
    // (`deg`/`arcmin`/`arcsec`/`rad`) into physical kpc without an explicit distance header.
    const NOMINAL_ANGULAR_DIST_KPC: f64 = 10_000.0;
    let box_size_kpc = if let Some(d0) = cdelt0_abs {
        if cunit0 == "kpc" {
            (max_dim * d0).clamp(0.1, 10_000.0)
        } else if cunit0 == "pc" {
            (max_dim * d0 * 1e-3).clamp(0.1, 10_000.0)
        } else if cunit0 == "mpc" {
            (max_dim * d0 * 1e3).clamp(0.1, 10_000.0)
        } else if cunit0 == "rad" || cunit0 == "radian" || cunit0 == "radians" {
            (max_dim * d0 * NOMINAL_ANGULAR_DIST_KPC).clamp(0.1, 10_000.0)
        } else if cunit0 == "deg" || cunit0 == "degree" || cunit0 == "degrees" || (cunit0.is_empty() && is_celestial_axis) {
            (max_dim * d0.to_radians() * NOMINAL_ANGULAR_DIST_KPC).clamp(0.1, 10_000.0)
        } else if cunit0 == "arcmin" {
            (max_dim * (d0 / 60.0).to_radians() * NOMINAL_ANGULAR_DIST_KPC).clamp(0.1, 10_000.0)
        } else if cunit0 == "arcsec" {
            (max_dim * (d0 / 3600.0).to_radians() * NOMINAL_ANGULAR_DIST_KPC).clamp(0.1, 10_000.0)
        } else {
            100.0
        }
    } else {
        100.0
    };

    let voxel_size_kpc = (box_size_kpc / max_dim.max(1.0)).max(0.01);
    // Keep smoothing radius <= 0.0034 * box_size_kpc so all 5 concentric LocalViz levels
    // (L0..L4, down to half_frac = 0.00375) stay cleanly within the fine/unclamped kernel regime
    // for every resolution N in 16..=256, while conserving extensive voxel density via V_cell/V_h.
    let h_target_kpc = (voxel_size_kpc * (stride as f64)).min(box_size_kpc * 0.0034).max(1e-3);
    let r_half = 0.5 * h_target_kpc;
    let vol_h_kpc3 = (4.0 / 3.0) * std::f64::consts::PI * r_half * r_half * r_half;
    let dx_eff = (box_size_kpc / (nx as f64)) * (sx as f64);
    let dy_eff = (box_size_kpc / (ny as f64)) * (sy as f64);
    let dz_eff = (box_size_kpc / (nz as f64)) * (sz as f64);
    let vol_cell_kpc3 = (dx_eff * dy_eff * dz_eff).max(vol_h_kpc3);
    let vol_boost = (vol_cell_kpc3 / vol_h_kpc3).clamp(1.0, 1.0e7);
    const RHO_MSUN_PER_KPC3_PER_NH: f64 = 3.2495e7;
    let hsml_val = h_target_kpc as f32;

    let lo = cube.vmin;
    let hi = cube.vmax;
    let span = (hi - lo).max(1e-30);

    // Check if axis 3 is a spectral velocity or optical redshift axis (`V*`, `FELO*`, `ZOPT*`)
    let ctype2_up = cube.ctype[2].trim().to_ascii_uppercase();
    let is_zopt_axis = ctype2_up.starts_with("ZOPT");
    let is_vel_axis =
        ctype2_up.starts_with('V') || ctype2_up.starts_with("FELO") || is_zopt_axis;
    let cunit2_low = cube.cunit[2].trim().to_ascii_lowercase();
    let vel_to_kms = if is_zopt_axis {
        299_792.458
    } else if cunit2_low == "m/s" || cunit2_low == "m s-1" || cunit2_low == "m/sec" {
        1e-3
    } else {
        1.0
    };
    let mid_z = (nz as f64 - 1.0) * 0.5;
    let v_mid = if is_vel_axis {
        (cube.crval[2] + ((mid_z + 1.0) - cube.crpix[2]) * cube.cdelt[2]) * vel_to_kms
    } else {
        0.0
    };

    let est_n = nx
        .div_ceil(sx)
        .saturating_mul(ny.div_ceil(sy))
        .saturating_mul(nz.div_ceil(sz));
    let mut x_kpc = Vec::with_capacity(est_n);
    let mut y_kpc = Vec::with_capacity(est_n);
    let mut z_kpc = Vec::with_capacity(est_n);
    let mut vz_kms = Vec::with_capacity(est_n);
    let mut nh_cm3 = Vec::with_capacity(est_n);
    let mut temp_k = Vec::with_capacity(est_n);
    let mut metallicity_zsun = Vec::with_capacity(est_n);
    let mut mass_msun = Vec::with_capacity(est_n);

    let half_box = 0.5 * box_size_kpc;
    let dx_box = box_size_kpc / (nx as f64);
    let dy_box = box_size_kpc / (ny as f64);
    let dz_box = box_size_kpc / (nz as f64);
    let mass_scale = RHO_MSUN_PER_KPC3_PER_NH * vol_h_kpc3;

    for iz in (0..nz).step_by(sz) {
        let z_pos = ((iz as f64 + 0.5) * dz_box - half_box) as f32;
        let vz = if is_vel_axis && cube.cdelt[2].is_finite() && cube.cdelt[2].abs() > 0.0 {
            let v_raw =
                (cube.crval[2] + ((iz as f64 + 1.0) - cube.crpix[2]) * cube.cdelt[2]) * vel_to_kms;
            (v_raw - v_mid).clamp(-590.0, 590.0) as f32
        } else if nz > 1 {
            ((((iz as f64) / (nz as f64 - 1.0)) - 0.5) * 500.0) as f32
        } else {
            0.0
        };

        for iy in (0..ny).step_by(sy) {
            let y_pos = ((iy as f64 + 0.5) * dy_box - half_box) as f32;
            for ix in (0..nx).step_by(sx) {
                let Some(raw_val) = cube.get(ix, iy, iz) else {
                    continue;
                };
                if !raw_val.is_finite() {
                    continue;
                }
                let x_pos = ((ix as f64 + 0.5) * dx_box - half_box) as f32;
                let u = ((raw_val - lo) / span).clamp(0.0, 1.0);
                // Map normalized FITS intensity into LocalViz nH transfer range [-4.5, +0.3] dex
                // while preserving exact extensive density n_H * V_cell = nh_stored * V_h.
                let nh_target = 10.0_f64.powf(-4.5 + 4.8 * (u as f64));
                let nh = (nh_target * vol_boost) as f32;
                let mass = (nh as f64 * mass_scale).max(1.0) as f32;
                let temp = 10.0_f32.powf(4.2 + 2.4 * u);
                let z_met = 0.1 + 1.4 * u;

                x_kpc.push(x_pos);
                y_kpc.push(y_pos);
                z_kpc.push(z_pos);
                vz_kms.push(vz);
                nh_cm3.push(nh);
                temp_k.push(temp);
                metallicity_zsun.push(z_met);
                mass_msun.push(mass);
            }
        }
    }

    let num_cells = x_kpc.len();
    let vx_kms = vec![0.0_f32; num_cells];
    let vy_kms = vec![0.0_f32; num_cells];
    let hsml_kpc = vec![hsml_val; num_cells];
    let x_hi = vec![0.0_f32; num_cells];
    let display_name = if !cube.object.trim().is_empty() {
        format!("{} (FITS {}x{}x{})", cube.object.trim(), nx, ny, nz)
    } else {
        format!("{fallback_name} (FITS {nx}x{ny}x{nz})")
    };

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: display_name,
            format: SimFormat::FitsCube,
            num_cells,
            redshift: 0.0,
            box_size_kpc,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: (box_size_kpc * 0.45).max(1.0),
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

fn map_sim_code_label(label: &str) -> SimCodeKind {
    let low = label.to_ascii_lowercase();
    if low.contains("tng") || low.contains("arepo") {
        SimCodeKind::ArepoTng
    } else if low.contains("simba") {
        SimCodeKind::Simba
    } else if low.contains("starforge") {
        SimCodeKind::GizmoStarforge
    } else if low.contains("fire") || low.contains("gizmo") {
        SimCodeKind::GizmoFire
    } else if low.contains("eagle") {
        SimCodeKind::Eagle
    } else if low.contains("swift") {
        SimCodeKind::Swift
    } else if low.contains("gadget") {
        SimCodeKind::Gadget4
    } else if low.contains("athena") {
        SimCodeKind::AthenaGrid
    } else if low.contains("ramses") {
        SimCodeKind::RamsesAmr
    } else if low.contains("enzo") {
        SimCodeKind::EnzoGrid
    } else if low.contains("fits") {
        SimCodeKind::FitsCube
    } else if low.contains("numpy") || low.contains("npz") || low.contains("npy") {
        SimCodeKind::NumpyNpz
    } else {
        SimCodeKind::GenericHdf5
    }
}

fn is_hdf5_or_athdf_target(path: &std::path::Path) -> bool {
    if path.is_dir() {
        return std::fs::read_dir(path)
            .ok()
            .into_iter()
            .flatten()
            .flatten()
            .any(|e| {
                e.path()
                    .extension()
                    .and_then(|s| s.to_str())
                    .is_some_and(|s| s.eq_ignore_ascii_case("athdf"))
            });
    }
    if path
        .extension()
        .and_then(|s| s.to_str())
        .is_some_and(|s| s.eq_ignore_ascii_case("athdf"))
    {
        return true;
    }
    let mut magic = [0u8; 8];
    std::fs::File::open(path)
        .and_then(|mut f| std::io::Read::read_exact(&mut f, &mut magic))
        .is_ok()
        && &magic == b"\x89HDF\r\n\x1a\n"
}

fn json_f64_3(val: Option<&serde_json::Value>) -> Option<[f64; 3]> {
    let arr = val?.as_array()?;
    if arr.len() != 3 {
        return None;
    }
    Some([arr[0].as_f64()?, arr[1].as_f64()?, arr[2].as_f64()?])
}

fn json_usize_3(val: Option<&serde_json::Value>) -> Option<[usize; 3]> {
    let arr = val?.as_array()?;
    if arr.len() != 3 {
        return None;
    }
    Some([
        arr[0].as_u64()? as usize,
        arr[1].as_u64()? as usize,
        arr[2].as_u64()? as usize,
    ])
}

#[allow(clippy::too_many_arguments)]
fn populate_amr_text_inspect(
    path: &std::path::Path,
    manifest: &mut cgs_core::io::SimulationManifest,
    hubble: &mut Option<f64>,
    time_code: &mut Option<f64>,
    cycle: &mut Option<u64>,
    max_level: &mut Option<u32>,
    root_grid_size: &mut Option<[usize; 3]>,
    gas_fields: &mut Vec<String>,
) {
    let target_file = manifest
        .shards
        .first()
        .map(PathBuf::from)
        .unwrap_or_else(|| path.to_path_buf());
    let text = std::fs::read_to_string(&target_file).unwrap_or_default();

    match manifest.sim_code {
        SimCodeKind::RamsesAmr => {
            let mut aexp: Option<f64> = None;
            let mut boxlen: Option<f64> = None;
            let mut unit_l: Option<f64> = None;
            let mut levelmin: Option<u32> = None;
            for line in text.lines() {
                let Some((k, v)) = line.split_once('=') else {
                    continue;
                };
                let key = k.trim().to_ascii_lowercase();
                let val_str = v
                    .split_whitespace()
                    .next()
                    .unwrap_or("")
                    .replace(['D', 'd'], "e");
                match key.as_str() {
                    "aexp" => aexp = val_str.parse::<f64>().ok().filter(|x| x.is_finite() && *x > 0.0),
                    "h0" => {
                        if let Ok(h0) = val_str.parse::<f64>() {
                            if h0.is_finite() && h0 > 0.0 {
                                *hubble = Some(if h0 > 5.0 { h0 / 100.0 } else { h0 });
                            }
                        }
                    }
                    "boxlen" => boxlen = val_str.parse::<f64>().ok().filter(|x| x.is_finite() && *x > 0.0),
                    "unit_l" => unit_l = val_str.parse::<f64>().ok().filter(|x| x.is_finite() && *x > 0.0),
                    "time" => *time_code = val_str.parse::<f64>().ok().filter(|x| x.is_finite()),
                    "levelmax" => *max_level = val_str.parse::<u32>().ok(),
                    "levelmin" => levelmin = val_str.parse::<u32>().ok(),
                    _ => {}
                }
            }
            if let Some(a) = aexp {
                manifest.redshift = Some(((1.0 / a) - 1.0).max(0.0));
            }
            if let (Some(bl), Some(ul)) = (boxlen, unit_l) {
                let box_kpc = (bl * ul) / cgs_core::universal_import::KPC_CM;
                if box_kpc.is_finite() && box_kpc > 0.0 {
                    manifest.box_size_kpc = Some(box_kpc);
                }
            }
            if let Some(lmin) = levelmin.filter(|&l| l <= 16) {
                let n = 1usize << lmin;
                *root_grid_size = Some([n, n, n]);
                if manifest.grid_dims.is_none() {
                    manifest.grid_dims = *root_grid_size;
                }
            }
            if let Some(dir) = target_file.parent() {
                if let Ok(desc) = std::fs::read_to_string(dir.join("hydro_file_descriptor.txt")) {
                    for line in desc.lines() {
                        if let Some((_, rest)) = line.split_once(':') {
                            let name = rest.trim().split(',').next().unwrap_or("").trim();
                            if !name.is_empty() && !gas_fields.iter().any(|f| f == name) {
                                gas_fields.push(name.to_string());
                            }
                        }
                    }
                }
            }
            if gas_fields.is_empty() {
                gas_fields.extend(
                    ["density", "velocity_x", "velocity_y", "velocity_z", "pressure", "metallicity"]
                        .into_iter()
                        .map(String::from),
                );
            }
        }
        SimCodeKind::EnzoGrid => {
            let mut box_mpc_h: Option<f64> = None;
            let mut comoving_coords: Option<bool> = None;
            let mut length_units_cm: Option<f64> = None;
            let mut domain_left: Option<Vec<f64>> = None;
            let mut domain_right: Option<Vec<f64>> = None;
            for line in text.lines() {
                let trimmed = line.trim();
                if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with("//") {
                    continue;
                }
                let Some((k, v)) = trimmed.split_once('=') else {
                    continue;
                };
                let key = k.trim();
                let val_str = v
                    .split('#')
                    .next()
                    .unwrap_or(v)
                    .split("//")
                    .next()
                    .unwrap_or(v)
                    .trim();
                match key {
                    "ComovingCoordinates" => {
                        if let Ok(x) = val_str.parse::<f64>() {
                            if x.is_finite() {
                                comoving_coords = Some(x != 0.0);
                            }
                        }
                    }
                    "CosmologyCurrentRedshift" => {
                        manifest.redshift = val_str.parse::<f64>().ok().filter(|x| x.is_finite());
                    }
                    "CosmologyHubbleConstantNow" => {
                        *hubble = val_str
                            .parse::<f64>()
                            .ok()
                            .filter(|x| x.is_finite() && *x > 0.0);
                    }
                    "CosmologyComovingBoxSize" => {
                        box_mpc_h = val_str
                            .parse::<f64>()
                            .ok()
                            .filter(|x| x.is_finite() && *x > 0.0);
                    }
                    "LengthUnits" | "LengthUnit" => {
                        length_units_cm = val_str
                            .parse::<f64>()
                            .ok()
                            .filter(|x| x.is_finite() && *x > 0.0);
                    }
                    "DomainLeftEdge" => {
                        let coords: Vec<f64> = val_str
                            .split_whitespace()
                            .filter_map(|s| s.parse::<f64>().ok().filter(|x| x.is_finite()))
                            .collect();
                        if !coords.is_empty() {
                            domain_left = Some(coords);
                        }
                    }
                    "DomainRightEdge" => {
                        let coords: Vec<f64> = val_str
                            .split_whitespace()
                            .filter_map(|s| s.parse::<f64>().ok().filter(|x| x.is_finite()))
                            .collect();
                        if !coords.is_empty() {
                            domain_right = Some(coords);
                        }
                    }
                    "InitialTime" => {
                        *time_code = val_str.parse::<f64>().ok().filter(|x| x.is_finite());
                    }
                    "InitialCycleNumber" => {
                        *cycle = val_str.parse::<u64>().ok();
                    }
                    "MaximumRefinementLevel" => {
                        *max_level = val_str.parse::<u32>().ok();
                    }
                    "TopGridDimensions" => {
                        let dims: Vec<usize> = val_str
                            .split_whitespace()
                            .filter_map(|s| s.parse::<usize>().ok())
                            .collect();
                        if dims.len() == 3 {
                            *root_grid_size = Some([dims[0], dims[1], dims[2]]);
                            if manifest.grid_dims.is_none() {
                                manifest.grid_dims = *root_grid_size;
                            }
                        }
                    }
                    _ => {}
                }
            }
            if comoving_coords == Some(false) {
                manifest.redshift = None;
                *hubble = None;
            }
            if comoving_coords != Some(false) {
                if let Some(bm) = box_mpc_h {
                    let h = hubble.unwrap_or(0.7);
                    let z = manifest.redshift.unwrap_or(0.0).max(0.0);
                    let box_kpc = (bm * 1000.0) / (h * (1.0 + z));
                    if box_kpc.is_finite() && box_kpc > 0.0 {
                        manifest.box_size_kpc = Some(box_kpc);
                    }
                }
            }
            if manifest.box_size_kpc.is_none() {
                if let Some(lu) = length_units_cm {
                    let span = domain_right
                        .as_ref()
                        .and_then(|right| {
                            let max_span = right
                                .iter()
                                .enumerate()
                                .filter_map(|(i, &r)| {
                                    let l = domain_left
                                        .as_ref()
                                        .and_then(|v| v.get(i).copied())
                                        .unwrap_or(0.0);
                                    let s = r - l;
                                    (s.is_finite() && s > 0.0).then_some(s)
                                })
                                .fold(0.0_f64, f64::max);
                            (max_span > 0.0).then_some(max_span)
                        })
                        .unwrap_or(1.0);
                    let box_kpc = (span * lu) / cgs_core::universal_import::KPC_CM;
                    if box_kpc.is_finite() && box_kpc > 0.0 {
                        manifest.box_size_kpc = Some(box_kpc);
                    }
                }
            }
            if gas_fields.is_empty() {
                gas_fields.extend(
                    [
                        "Density",
                        "Temperature",
                        "TotalEnergy",
                        "x-velocity",
                        "y-velocity",
                        "z-velocity",
                        "Metal_Density",
                    ]
                    .into_iter()
                    .map(String::from),
                );
            }
        }
        _ => {}
    }

    if !gas_fields.is_empty() {
        let gas_refs: Vec<&str> = gas_fields.iter().map(String::as_str).collect();
        let table = FieldAliasTable::for_code(manifest.sim_code);
        manifest.fields = table.discover_fields(&gas_refs);
    }
}

fn validate_confined_snapshot_topology(
    path: &std::path::Path,
    shard_set: &SnapshotShardSet,
    allowed_roots: &[PathBuf],
) -> Result<(), String> {
    for shard in &shard_set.shards {
        crate::security::validate_existing_path_confined(shard, allowed_roots, true)?;
    }
    if let Some(sidecar) = find_sidecar_index(shard_set) {
        crate::security::validate_existing_path_confined(&sidecar, allowed_roots, false)?;
    }
    let canonical_sidecar = canonical_sidecar_index_path(shard_set);
    if canonical_sidecar.symlink_metadata().is_ok() {
        crate::security::validate_existing_path_confined(&canonical_sidecar, allowed_roots, false)?;
    }

    let target_shard_prefix: Option<String> = if !path.is_dir() {
        path.file_name()
            .and_then(|s| s.to_str())
            .and_then(|name| {
                let (stem, ext) = name.rsplit_once('.')?;
                let ext_low = ext.to_ascii_lowercase();
                if ext_low != "hdf5" && ext_low != "h5" {
                    return None;
                }
                let (prefix, idx) = stem.rsplit_once('.')?;
                (!prefix.is_empty() && !idx.is_empty() && idx.bytes().all(|b| b.is_ascii_digit()))
                    .then(|| prefix.to_string())
            })
    } else {
        None
    };

    let dir = if path.is_dir() {
        Some(path)
    } else {
        path.parent()
    };
    if let Some(dir) = dir {
        let athena_units = dir.join("athena_units.json");
        if athena_units.symlink_metadata().is_ok() {
            crate::security::validate_existing_path_confined(&athena_units, allowed_roots, false)?;
        }
        if let Ok(entries) = std::fs::read_dir(dir) {
            for entry in entries.flatten() {
                let ep = entry.path();
                let low = entry.file_name().to_string_lossy().to_ascii_lowercase();
                let is_sidecar = low.starts_with("athinput") || low.ends_with(".cgs-idx");
                let is_dir_dataset = path.is_dir()
                    && (low.ends_with(".athdf")
                        || low.ends_with(".hdf5")
                        || low.ends_with(".h5")
                        || low.ends_with(".fits")
                        || low.ends_with(".fit")
                        || low.ends_with(".npz")
                        || low.ends_with(".npy")
                        || low.ends_with(".cgs-snap")
                        || low.ends_with(".cgs1"));
                let is_matching_shard_sibling = target_shard_prefix.as_deref().is_some_and(|prefix| {
                    (low.ends_with(".hdf5") || low.ends_with(".h5"))
                        && entry
                            .file_name()
                            .to_str()
                            .and_then(|n| n.rsplit_once('.').and_then(|(s, _)| s.rsplit_once('.')))
                            .is_some_and(|(p, idx)| {
                                p == prefix
                                    && !idx.is_empty()
                                    && idx.bytes().all(|b| b.is_ascii_digit())
                            })
                });
                if is_sidecar {
                    crate::security::validate_existing_path_confined(&ep, allowed_roots, false)?;
                } else if is_dir_dataset || is_matching_shard_sibling {
                    crate::security::validate_existing_path_confined(&ep, allowed_roots, true)?;
                }
            }
        }
    }
    Ok(())
}

fn inspect_simulation_blocking(
    raw_path: &str,
    cache_root: &std::path::Path,
) -> Result<SimulationInspectResponse, String> {
    let roots = crate::security::allowed_data_roots(Some(cache_root), true);
    inspect_simulation_blocking_with_roots(raw_path, cache_root, &roots)
}

fn inspect_simulation_blocking_with_roots(
    raw_path: &str,
    cache_root: &std::path::Path,
    allowed_roots: &[PathBuf],
) -> Result<SimulationInspectResponse, String> {
    let t0 = Instant::now();
    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err("Missing 'path' parameter".to_string());
    }
    let path = match crate::tng_api::resolve_logical_tng_cutout_path(cache_root, trimmed) {
        Some(p) => p,
        None => crate::security::validate_confined_local_path(trimmed, allowed_roots, true)?,
    };
    let shard_set = resolve_snapshot_shards(&path).map_err(|e| e.to_string())?;
    validate_confined_snapshot_topology(&path, &shard_set, allowed_roots)?;
    let mut manifest = inspect_path_fast(&path).map_err(|e| e.to_string())?;
    if manifest.format == FileFormat::AmrYt {
        crate::security::confine_amr_targets(&path, allowed_roots)?;
    }

    let mut hubble: Option<f64> = None;
    let mut is_cutout = false;
    let mut part_counts: BTreeMap<String, u64> = BTreeMap::new();
    let mut gas_fields: Vec<String> = Vec::new();
    let mut star_fields: Vec<String> = Vec::new();
    let mut dm_fields: Vec<String> = Vec::new();
    let mut bh_fields: Vec<String> = Vec::new();
    let mut arrays: Option<serde_json::Value> = None;
    let mut warnings: Vec<String> = Vec::new();
    let mut coordinates: Option<String> = None;
    let mut time_code: Option<f64> = None;
    let mut cycle: Option<u64> = None;
    let mut domain_left_code: Option<[f64; 3]> = None;
    let mut domain_right_code: Option<[f64; 3]> = None;
    let mut root_grid_size: Option<[usize; 3]> = None;
    let mut root_grid_ratio: Option<[f64; 3]> = None;
    let mut meshblock_size: Option<[usize; 3]> = None;
    let mut num_meshblocks: Option<usize> = None;
    let mut max_level: Option<u32> = None;
    let mut datasets: Option<Vec<String>> = None;
    let mut code_units: Option<serde_json::Value> = None;
    let mut units_error: Option<String> = None;

    match manifest.format {
        FileFormat::Fits => {
            // Pure-Rust FITS header inspection is already complete (< 1 ms)
            gas_fields.push("flux".to_string());
        }
        FileFormat::Hdf5 | FileFormat::AmrYt => {
            // Pure-Rust fast metadata inspection for native text-header AMR outputs (RAMSES / Enzo)
            // so inspect populates redshift, box size, hubble, levels, and gas_fields without yt.
            let skip_bridge = manifest.format == FileFormat::AmrYt
                && matches!(manifest.sim_code, SimCodeKind::RamsesAmr | SimCodeKind::EnzoGrid);
            if skip_bridge {
                populate_amr_text_inspect(
                    &path,
                    &mut manifest,
                    &mut hubble,
                    &mut time_code,
                    &mut cycle,
                    &mut max_level,
                    &mut root_grid_size,
                    &mut gas_fields,
                );
            } else {
                // Enrich pure-Rust shard topology with fast header-only HDF5/Athena++ metadata.
                // Start with primary_only = true on shard 0 for speed; if shard 0 is header-only
                // (no gas fields or zero gas count on a multi-shard set), fall back to full
                // multi-shard inspection on `&path` with `primary_only = false`.
                let inspect_target = manifest
                    .shards
                    .first()
                    .map(PathBuf::from)
                    .unwrap_or_else(|| path.clone());
                if manifest.format == FileFormat::Hdf5 {
                    if let Some(reason) = shard_set.incomplete_reason() {
                        warnings.push(reason);
                    }
                }
                let mut bridge = run_bridge_inspect(&inspect_target, true);
                if manifest.shard_count > 1 {
                    let needs_full_inspect = bridge.as_ref().ok().is_some_and(|bj| {
                        let non_empty_arr = |k: &str| {
                            bj.get(k)
                                .and_then(|v| v.as_array())
                                .is_some_and(|a| !a.is_empty())
                        };
                        let count_of = |k: &str| bj.get(k).and_then(|v| v.as_u64()).unwrap_or(0);
                        let empty_gas = !non_empty_arr("gas_fields") || count_of("gas_count") == 0;
                        let missing_dm_fields =
                            count_of("dm_count") > 0 && !non_empty_arr("dm_fields");
                        let missing_star_fields =
                            count_of("stars_count") > 0 && !non_empty_arr("star_fields");
                        let missing_bh_fields =
                            count_of("bh_count") > 0 && !non_empty_arr("bh_fields");
                        let has_num_part_total = bj
                            .get("header_attrs")
                            .and_then(|v| v.as_array())
                            .is_some_and(|arr| {
                                arr.iter().any(|x| x.as_str() == Some("NumPart_Total"))
                            });
                        let counts_from_header = bj
                            .get("counts_from_header")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(has_num_part_total);
                        empty_gas
                            || missing_dm_fields
                            || missing_star_fields
                            || missing_bh_fields
                            || !counts_from_header
                    });
                    if needs_full_inspect {
                        if let Ok(full_bridge) = run_bridge_inspect(&path, false) {
                            bridge = Ok(full_bridge);
                        }
                    }
                }
                if let Err(e) = &bridge {
                    if manifest.format == FileFormat::Hdf5
                        || is_hdf5_or_athdf_target(&inspect_target)
                    {
                        warnings.push(format!("Header inspection failed: {e}"));
                    }
                }
                if let Ok(bridge_json) = bridge {
                    if let Some(z) = bridge_json.get("redshift").and_then(|v| v.as_f64()) {
                        manifest.redshift = Some(z);
                    }
                    if let Some(bx) = bridge_json.get("box_size_kpc").and_then(|v| v.as_f64()) {
                        manifest.box_size_kpc = Some(bx);
                    }
                    hubble = bridge_json.get("hubble").and_then(|v| v.as_f64());
                    is_cutout = bridge_json
                        .get("is_cutout")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);

                    let str_vec = |key: &str| -> Vec<String> {
                        bridge_json
                            .get(key)
                            .and_then(|v| v.as_array())
                            .map(|arr| {
                                arr.iter()
                                    .filter_map(|x| x.as_str().map(String::from))
                                    .collect()
                            })
                            .unwrap_or_default()
                    };
                    gas_fields = str_vec("gas_fields");
                    star_fields = str_vec("star_fields");
                    dm_fields = str_vec("dm_fields");
                    bh_fields = str_vec("bh_fields");
                    let top_groups = str_vec("top_groups");
                    let header_attrs = str_vec("header_attrs");

                    if let Some(pc_obj) = bridge_json.get("part_counts").and_then(|v| v.as_object())
                    {
                        for (k, v) in pc_obj {
                            if let Some(n) = v.as_u64() {
                                part_counts.insert(k.clone(), n);
                            }
                        }
                    }
                    manifest.part_types = PartTypeCounts {
                        gas: bridge_json
                            .get("gas_count")
                            .and_then(|v| v.as_u64())
                            .unwrap_or_else(|| *part_counts.get("PartType0").unwrap_or(&0)),
                        dm: bridge_json
                            .get("dm_count")
                            .and_then(|v| v.as_u64())
                            .unwrap_or_else(|| *part_counts.get("PartType1").unwrap_or(&0)),
                        stars: bridge_json
                            .get("stars_count")
                            .and_then(|v| v.as_u64())
                            .unwrap_or_else(|| *part_counts.get("PartType4").unwrap_or(&0)),
                        bh: bridge_json
                            .get("bh_count")
                            .and_then(|v| v.as_u64())
                            .unwrap_or_else(|| *part_counts.get("PartType5").unwrap_or(&0)),
                    };

                    // Athena++ mesh, code-unit domain, and unit-configuration fields (when present).
                    coordinates = bridge_json
                        .get("coordinates")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(String::from);
                    time_code = bridge_json.get("time_code").and_then(|v| v.as_f64());
                    cycle = bridge_json.get("cycle").and_then(|v| v.as_u64());
                    domain_left_code = json_f64_3(bridge_json.get("domain_left_code"));
                    domain_right_code = json_f64_3(bridge_json.get("domain_right_code"));
                    root_grid_size = json_usize_3(bridge_json.get("root_grid_size"));
                    if manifest.grid_dims.is_none() {
                        manifest.grid_dims = root_grid_size;
                    }
                    root_grid_ratio = json_f64_3(bridge_json.get("root_grid_ratio"));
                    meshblock_size = json_usize_3(bridge_json.get("meshblock_size"));
                    num_meshblocks = bridge_json
                        .get("num_meshblocks")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as usize);
                    max_level = bridge_json
                        .get("max_level")
                        .and_then(|v| v.as_u64())
                        .map(|v| v as u32);
                    let ds_list = str_vec("datasets");
                    if !ds_list.is_empty() {
                        datasets = Some(ds_list);
                    }
                    code_units = bridge_json
                        .get("code_units")
                        .filter(|v| !v.is_null())
                        .cloned();
                    units_error = bridge_json
                        .get("units_error")
                        .and_then(|v| v.as_str())
                        .filter(|s| !s.is_empty())
                        .map(String::from);
                    if let Some(err) = &units_error {
                        warnings.push(err.clone());
                    }

                    let gas_refs: Vec<&str> = gas_fields.iter().map(String::as_str).collect();
                    let bh_prefixed: Vec<String> =
                        bh_fields.iter().map(|f| format!("PartType5/{f}")).collect();
                    let mut schema_refs: Vec<&str> =
                        Vec::with_capacity(gas_refs.len() + bh_prefixed.len());
                    schema_refs.extend(gas_refs.iter().copied());
                    schema_refs.extend(bh_prefixed.iter().map(String::as_str));
                    let group_refs: Vec<&str> = top_groups.iter().map(String::as_str).collect();
                    let attr_refs: Vec<&str> = header_attrs.iter().map(String::as_str).collect();
                    let provenance_refs: Vec<&str> = ["cutout_source", "simulation_name", "code_name"]
                        .into_iter()
                        .filter_map(|k| bridge_json.get(k).and_then(|v| v.as_str()))
                        .filter(|s| !s.is_empty())
                        .collect();
                    let detected = SimCodeKind::detect_from_hdf5_schema_with_provenance(
                        &schema_refs,
                        &group_refs,
                        &attr_refs,
                        &provenance_refs,
                    );
                    let bridge_code = bridge_json
                        .get("sim_code")
                        .and_then(|v| v.as_str())
                        .map(map_sim_code_label);
                    // The bridge also reads SimulationName/ReadMe ("SIMBA", "MUFASA", "STARFORGE") and /Config (AREPO)
                    // and drives the unit conversion, so its verdict wins over field-only rules.
                    manifest.sim_code = if let Some(
                        bc @ (SimCodeKind::Simba | SimCodeKind::GizmoStarforge | SimCodeKind::ArepoTng),
                    ) = bridge_code
                    {
                        bc
                    } else if detected != SimCodeKind::GenericHdf5 {
                        detected
                    } else {
                        bridge_code.unwrap_or(SimCodeKind::GenericHdf5)
                    };
                    if !gas_refs.is_empty() {
                        let table = FieldAliasTable::for_code(manifest.sim_code);
                        manifest.fields = table.discover_fields(&gas_refs);
                    }
                    if manifest.part_types.gas == 0
                        && !matches!(
                            manifest.sim_code,
                            SimCodeKind::EnzoGrid | SimCodeKind::AthenaGrid | SimCodeKind::RamsesAmr
                        )
                    {
                        warnings.push(format!(
                            "No gas (PartType0) found; top-level groups: {top_groups:?}"
                        ));
                    }
                    let num_files_header = bridge_json
                        .get("num_files_header")
                        .and_then(|v| v.as_u64())
                        .unwrap_or(0) as usize;
                    if num_files_header > manifest.shard_count {
                        warnings.push(format!(
                            "Header expects {num_files_header} files but only {} found",
                            manifest.shard_count
                        ));
                    }
                }
            }
        }
        FileFormat::Npz | FileFormat::Npy => match run_bridge_inspect(&path, true) {
            Ok(bridge_json) => {
                arrays = bridge_json.get("arrays").cloned();
                if let Some(arr) = bridge_json.get("gas_fields").and_then(|v| v.as_array()) {
                    gas_fields = arr
                        .iter()
                        .filter_map(|x| x.as_str().map(String::from))
                        .collect();
                }
                if let Some(gas) = bridge_json.get("gas_count").and_then(|v| v.as_u64()) {
                    manifest.part_types.gas = gas;
                    part_counts.insert("PartType0".to_string(), gas);
                }
            }
            Err(err) => {
                warnings.push(format!("NPZ/NPY header inspection failed: {err}"));
            }
        },
        FileFormat::CgsSnap => {
            match cgs_core::GasSnapshot::inspect_cgs1_header(&manifest.shards[0]) {
                Ok(hdr) => {
                    hubble = hdr.cosmology.map(|c| c.h0_kms_mpc / 100.0);
                    part_counts.insert("PartType0".to_string(), hdr.num_cells);
                    if hdr.num_stars > 0 {
                        part_counts.insert("PartType4".to_string(), hdr.num_stars);
                        star_fields = vec![
                            "x_kpc".into(),
                            "y_kpc".into(),
                            "z_kpc".into(),
                            "hsml_kpc".into(),
                            "lum_g".into(),
                            "lum_r".into(),
                            "lum_i".into(),
                        ];
                        if hdr.version >= 3
                            && (hdr.flags & cgs_core::snapshot::CGS1_FLAG_STAR_KINEMATICS != 0)
                        {
                            star_fields.extend([
                                "vx_kms".into(),
                                "vy_kms".into(),
                                "vz_kms".into(),
                                "mass_msun".into(),
                                "age_gyr".into(),
                                "metallicity_zsun".into(),
                            ]);
                        }
                    }
                    if hdr.num_bh > 0 {
                        part_counts.insert("PartType5".to_string(), hdr.num_bh);
                        bh_fields = vec![
                            "x_kpc".into(),
                            "y_kpc".into(),
                            "z_kpc".into(),
                            "vx_kms".into(),
                            "vy_kms".into(),
                            "vz_kms".into(),
                            "mass_msun".into(),
                            "mdot_msun_yr".into(),
                            "cum_egy_therm".into(),
                            "cum_egy_kin".into(),
                            "eddington_ratio".into(),
                        ];
                    }
                    gas_fields = manifest
                        .fields
                        .iter()
                        .flat_map(|f| f.source_path.split(',').map(|s| s.trim().to_string()))
                        .collect();
                }
                Err(err) => {
                    warnings.push(format!("CGS1 header inspection failed: {err}"));
                }
            }
        }
        FileFormat::Unknown => {}
    }

    manifest.inspect_ms = t0.elapsed().as_secs_f64() * 1000.0;
    Ok(SimulationInspectResponse {
        manifest,
        hubble,
        is_cutout,
        part_counts,
        gas_fields,
        star_fields,
        dm_fields,
        bh_fields,
        arrays,
        warnings,
        coordinates,
        time_code,
        cycle,
        domain_left_code,
        domain_right_code,
        root_grid_size,
        root_grid_ratio,
        meshblock_size,
        num_meshblocks,
        max_level,
        datasets,
        code_units,
        units_error,
    })
}

pub(crate) async fn simulation_inspect_handler(
    State(state): State<AppState>,
    Json(req): Json<SimulationInspectRequest>,
) -> Response {
    note_managed_python(&state);
    let path = req.path;
    let cache_root = state.cache.root().to_path_buf();
    let res =
        tokio::task::spawn_blocking(move || inspect_simulation_blocking(&path, &cache_root)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Simulation inspect worker failed: {e}") })),
        )
            .into_response(),
    }
}

fn open_simulation_blocking(
    state: &AppState,
    target: String,
    subvolume: SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    control: Option<&LoadControl>,
) -> Result<SimulationOpenResponse, String> {
    let roots = crate::security::allowed_data_roots(Some(state.cache.root()), true);
    open_simulation_blocking_with_roots(state, target, subvolume, bbox, &roots, control)
}

fn open_simulation_blocking_with_roots(
    state: &AppState,
    target: String,
    subvolume: SubvolumeFilter,
    bbox: Option<[f64; 6]>,
    allowed_roots: &[PathBuf],
    control: Option<&LoadControl>,
) -> Result<SimulationOpenResponse, String> {
    let clean = target.trim().to_string();
    if clean.is_empty() {
        return Err("Missing 'path' parameter".to_string());
    }
    validate_open_params(&subvolume, bbox)?;
    let filter = subvolume.sanitized();

    // 1. Instant built-in synthetic presets
    if is_builtin_preset_name(&clean) {
        if let Some(n) = filter.max_cells {
            if n > MAX_SYNTHETIC_PRESET_CELLS {
                return Err(format!(
                    "max_cells ({n}) exceeds maximum allowed {MAX_SYNTHETIC_PRESET_CELLS} for synthetic demo presets"
                ));
            }
        }
    }
    if let Some(preset_snap) = GasSnapshot::load_preset(&clean, filter.max_cells) {
        let (final_snap, stats) =
            if filter.radius_kpc.is_some() || filter.center_kpc.is_some() || bbox.is_some() {
                filter_snapshot_subvolume_with_bbox(&preset_snap, &filter, bbox)
                    .map_err(|e| e.to_string())?
        } else {
            let n = preset_snap.len();
            (
                preset_snap,
                StreamingLoadStats {
                    center_source: None,
                    shards_total: 1,
                    shards_read: 1,
                    shards_skipped: 0,
                    raw_cells_scanned: n,
                    cells_loaded: n,
                    cropped_by_radius: false,
                    strided_by_budget: false,
                    elapsed_ms: 0.0,
                    unit_warnings: Vec::new(),
                    reader: None,
                    stride_factor: None,
                    sampling: Some("full".to_string()),
                    halo_cells: None,
                    extensive_rescaled: false,
                    star_stride_factor: None,
                    star_sampling: None,
                },
            )
        };
        if final_snap.is_empty() {
            return Err(
                "Zero gas cells matched the requested region crop (try a larger radius or leave Center blank for the main galaxy)"
                    .to_string(),
            );
        }
        let base = state.star_hsml.publish(state, None, final_snap, clean);
        state.note_load_sampling(&base.source, base.meta.num_cells, Some(&stats));
        return Ok(SimulationOpenResponse {
            status: base.status,
            source: base.source,
            format: "preset".to_string(),
            shard_count: 1,
            kdtree_build_ms: base.kdtree_build_ms,
            meta: base.meta,
            fits_dims: None,
            local_viz_manifest_url: "/api/local-viz/manifest_v2.json".to_string(),
            streaming_stats: Some(stats),
        });
    }

    // 2. Generalized disk path resolution via pure-Rust multi-file shard discovery
    //    (resolving logical TNG cache identifiers against the server cache root first,
    //     otherwise confining local paths to allowed data roots and rejecting traversal/leading '-')
    let path = match crate::tng_api::resolve_logical_tng_cutout_path(state.cache.root(), &clean) {
        Some(p) => p,
        None => crate::security::validate_confined_local_path(&clean, allowed_roots, true)?,
    };
    let shard_set = resolve_snapshot_shards(&path).map_err(|e| e.to_string())?;
    validate_confined_snapshot_topology(&path, &shard_set, allowed_roots)?;
    if shard_set.format == FileFormat::AmrYt {
        crate::security::confine_amr_targets(&path, allowed_roots)?;
    }
    // Checked here, not only in load_hdf5_subvolume, because the bbox path goes to the bridge.
    if let Some(reason) = shard_set.incomplete_reason() {
        return Err(reason);
    }
    let shard_count = shard_set.shards.len();
    let mut deferred_star_hsml = None;

    let (snap, format_label, fits_dims, streaming_stats) = match shard_set.format {
        FileFormat::Fits => {
            let t0 = Instant::now();
            let cube = load_fits_cube(&shard_set.shards[0]).map_err(|e| e.to_string())?;
            let dims = [cube.nx, cube.ny, cube.nz];
            let raw_voxels = cube.nx.saturating_mul(cube.ny).saturating_mul(cube.nz);
            let snap = fits_cube_to_gas_snapshot(&cube, &shard_set.display_name, filter.max_cells);
            let (snap, stats) =
                if filter.radius_kpc.is_some() || filter.center_kpc.is_some() || bbox.is_some() {
                    filter_snapshot_subvolume_with_bbox(&snap, &filter, bbox)
                        .map_err(|e| e.to_string())?
            } else {
                let loaded = snap.len();
                let strided = loaded < raw_voxels;
                let stride_factor = (strided && loaded > 0)
                    .then(|| (raw_voxels as f64 / loaded as f64).max(1.0));
                (
                    snap,
                    StreamingLoadStats {
                        center_source: None,
                        shards_total: 1,
                        shards_read: 1,
                        shards_skipped: 0,
                        raw_cells_scanned: raw_voxels,
                        cells_loaded: loaded,
                        cropped_by_radius: false,
                        strided_by_budget: strided,
                        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
                        unit_warnings: Vec::new(),
                        reader: None,
                        stride_factor,
                        sampling: Some(if strided { "stride" } else { "full" }.to_string()),
                        halo_cells: None,
                        // A strided voxel is given the strided voxel's volume (`dx_eff` above).
                        extensive_rescaled: strided,
                        star_stride_factor: None,
                        star_sampling: None,
                    },
                )
            };
            (snap, "fits".to_string(), Some(dims), Some(stats))
        }
        FileFormat::Hdf5 | FileFormat::AmrYt => {
            let coords = crate::star_hsml::StarCoordsFile::new();
            let (snap, stats, slot) = load_hdf5_via_bridge_generalized(
                &path,
                &shard_set,
                &filter,
                bbox,
                state.snap_cache.as_deref(),
                coords.path(),
                control,
            )?;
            deferred_star_hsml = crate::star_hsml::Pending::for_snapshot(coords, &snap, slot);
            let fmt = if shard_set.format == FileFormat::AmrYt {
                "amr-yt".to_string()
            } else if shard_set.is_multifile {
                "hdf5-multifile".to_string()
            } else {
                "hdf5".to_string()
            };
            (snap, fmt, None, Some(stats))
        }
        FileFormat::Npz => {
            let (snap, stats) =
                load_multifile_subvolume_with_bbox(&shard_set.shards[0], &filter, bbox)
                    .map_err(|e| e.to_string())?;
            (snap, "npz".to_string(), None, Some(stats))
        }
        FileFormat::CgsSnap => {
            let (snap, stats) =
                load_multifile_subvolume_with_bbox(&shard_set.shards[0], &filter, bbox)
                    .map_err(|e| e.to_string())?;
            (snap, "cgs1".to_string(), None, Some(stats))
        }
        FileFormat::Npy => {
            return Err(
                "Standalone .npy arrays cannot be opened directly as 3D gas snapshots; package arrays into .npz or .fits"
                    .to_string(),
            );
        }
        FileFormat::Unknown => {
            return Err(format!("Unsupported simulation format: {clean}"));
        }
    };

    if snap.is_empty() {
        return Err(
            "Zero gas cells matched the requested region crop (try a larger radius or leave Center blank for the main galaxy)"
                .to_string(),
        );
    }

    // Nobody is waiting for it any more: keep the snapshot that is on screen.
    if control.is_some_and(LoadControl::cancelled) {
        return Err(crate::bridge_worker::LOAD_STOPPED.to_string());
    }

    let halo_cells = streaming_stats.as_ref().and_then(|s| s.halo_cells.clone());
    let base = state.star_hsml.publish(state, deferred_star_hsml, snap, clean);
    state.set_halo_cells(halo_cells);
    state.note_load_sampling(&base.source, base.meta.num_cells, streaming_stats.as_ref());
    Ok(SimulationOpenResponse {
        status: base.status,
        source: base.source,
        format: format_label,
        shard_count,
        kdtree_build_ms: base.kdtree_build_ms,
        meta: base.meta,
        fits_dims,
        local_viz_manifest_url: "/api/local-viz/manifest_v2.json".to_string(),
        streaming_stats,
    })
}

/// Opens a file as a job in Activity. The job is stopped by its Cancel button there and when the
/// client goes away: axum then drops this future, and with it `job`.
async fn open_simulation_job(
    state: AppState,
    target: String,
    subvolume: SubvolumeFilter,
    bbox: Option<[f64; 6]>,
) -> Result<Result<SimulationOpenResponse, String>, tokio::task::JoinError> {
    note_managed_python(&state);
    let name = target.trim().trim_end_matches(['/', '\\']).rsplit(['/', '\\']).next().unwrap_or_default();
    let job = (!is_builtin_preset_name(target.trim()))
        .then(|| Arc::new(state.ai_workspace.start_job(format!("Open {name}"))));
    let control = job.as_ref().map(|j| {
        let progress = Arc::downgrade(j);
        LoadControl {
            cancel: Arc::clone(&j.cancel),
            on_progress: Box::new(move |percent| {
                if let Some(j) = progress.upgrade() {
                    j.set_progress(percent);
                }
            }),
        }
    });
    let res = tokio::task::spawn_blocking(move || {
        open_simulation_blocking(&state, target, subvolume, bbox, control.as_ref())
    })
    .await;
    if let Some(j) = &job {
        j.finish(match &res {
            Ok(Ok(_)) => Ok(()),
            Ok(Err(e)) => Err(e),
            Err(_) => Err("The load crashed"),
        });
    }
    res
}

/// The managed environment can appear while the server runs, so every read looks for it.
fn note_managed_python(state: &AppState) {
    crate::bridge_worker::note_managed_python(state.envs.managed_python_for_group("cgm"));
}

pub(crate) async fn simulation_open_handler(
    State(state): State<AppState>,
    Json(req): Json<SimulationOpenRequest>,
) -> Response {
    let target = req.effective_path();
    let subvolume = req.raw_subvolume_filter();
    let bbox = req.bbox;
    if let Err(msg) = validate_open_params(&subvolume, bbox) {
        return bad_request(msg);
    }
    let res = open_simulation_job(state, target, subvolume, bbox).await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Simulation open worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CastSurveyRequest {
    #[serde(default)]
    pub n_rays: Option<usize>,
    #[serde(default)]
    pub b_min_kpc: Option<f64>,
    #[serde(default)]
    pub b_max_kpc: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
}

#[derive(Debug, Clone, Serialize)]
pub struct LocalSurveyEntry {
    pub id: String,
    pub orientation: String,
    pub b_kpc: f64,
    pub azimuth_deg: f64,
    pub az_deg: f64,
    pub inclination_deg: f64,
    pub v_sys: f64,
    pub source: &'static str,
    pub lines: &'static [&'static str],
    #[serde(rename = "logN")]
    pub log_n: BTreeMap<String, f64>,
    pub p0: [f64; 3],
    pub p1: [f64; 3],
    pub p0_kpc: [f64; 3],
    pub p1_kpc: [f64; 3],
    pub total_nh_cm2: f64,
    pub peak_nh_cm3: f64,
    pub peak_temp_k: f64,
    pub num_cells: usize,
    pub covered_path_kpc: f64,
    pub has_gas_coverage: bool,
    pub censored_ions: Vec<String>,
}

#[derive(Debug, Serialize)]
pub struct CastSurveyResponse {
    pub entries: Vec<LocalSurveyEntry>,
    pub n_rays: usize,
    pub elapsed_ms: f64,
    pub b_min_kpc: f64,
    pub b_max_kpc: f64,
    pub model: String,
    pub model_label: String,
    pub seed: u64,
    pub ions: &'static [&'static str],
    pub disk_frame: [[f64; 3]; 3],
    pub center_kpc: [f64; 3],
    pub galaxy: serde_json::Value,
    #[serde(default)]
    pub lut_out_of_range: cgs_core::LutOutOfRange,
    /// Estimator every sightline of the survey was computed with.
    pub estimator: EstimatorRecord,
    /// The star-forming gas rule the cells follow (`GasSnapshot::cold_phase`).
    pub cold_phase: String,
}

fn static_all_ion_names() -> &'static [&'static str] {
    static ION_NAMES: OnceLock<Vec<&'static str>> = OnceLock::new();
    ION_NAMES
        .get_or_init(|| ALL_IONS.iter().map(|ion| ion.spec().name).collect())
        .as_slice()
}

pub(crate) async fn simulation_cast_survey_handler(
    State(state): State<AppState>,
    Json(req): Json<CastSurveyRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    let n_rays = req.n_rays.unwrap_or(DEFAULT_SURVEY_RAYS);
    if n_rays == 0 || n_rays > MAX_SURVEY_RAYS {
        return bad(format!(
            "n_rays must be in 1..={MAX_SURVEY_RAYS}, got {n_rays}"
        ));
    }

    if let Some(v) = req.b_min_kpc {
        if !v.is_finite() || v < 0.0 || v > MAX_SURVEY_IMPACT_KPC {
            return bad(format!(
                "b_min_kpc must be a finite number in [0, {MAX_SURVEY_IMPACT_KPC:e}], got {v}"
            ));
        }
    }
    if let Some(v) = req.b_max_kpc {
        if !v.is_finite() || v < 0.0 || v > MAX_SURVEY_IMPACT_KPC {
            return bad(format!(
                "b_max_kpc must be a finite number in [0, {MAX_SURVEY_IMPACT_KPC:e}], got {v}"
            ));
        }
    }
    if let (Some(lo), Some(hi)) = (req.b_min_kpc, req.b_max_kpc) {
        if lo > 0.0 && hi > 0.0 && hi < lo {
            return bad(format!("b_max_kpc ({hi}) must be >= b_min_kpc ({lo})"));
        }
    }

    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let Some(loaded) = loaded_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No local simulation snapshot loaded. Call POST /api/simulation/open first."
            })),
        )
            .into_response();
    };

    let gas_kernel = loaded.snapshot.meta.gas_kernel.as_ref();
    let estimator = match crate::routes_spectra::resolve_estimator(req.estimator.as_deref(), gas_kernel, false) {
        Ok(e) => e,
        Err(resp) => return *resp,
    };
    let cfg = SurveyConfig {
        n_rays,
        b_min_kpc: req.b_min_kpc.unwrap_or(0.0),
        b_max_kpc: req.b_max_kpc.unwrap_or(0.0),
        seed: req.seed.unwrap_or(DEFAULT_SURVEY_SEED),
        ionization_model: model,
        estimator,
    };

    let counters = state.counters.clone();
    let res = tokio::task::spawn_blocking(move || {
        let survey = cast_sightline_survey(&loaded.snapshot, &loaded.index, &cfg);
        counters.add_raycasts(survey.n_rays as u64);
        if survey.n_rays > 0 {
            counters.set_last_raycast_ms(survey.elapsed_ms / (survey.n_rays as f64));
        }
        let ions = static_all_ion_names();
        let entries: Vec<LocalSurveyEntry> = survey
            .entries
            .into_iter()
            .map(|e| LocalSurveyEntry {
                id: e.id,
                orientation: e.orientation,
                b_kpc: e.b_kpc,
                azimuth_deg: e.az_deg,
                az_deg: e.az_deg,
                inclination_deg: e.inclination_deg,
                v_sys: 0.0,
                source: "local-survey",
                lines: ions,
                log_n: e.log_n,
                p0: e.p0_kpc,
                p1: e.p1_kpc,
                p0_kpc: e.p0_kpc,
                p1_kpc: e.p1_kpc,
                total_nh_cm2: e.total_nh_cm2,
                peak_nh_cm3: e.peak_nh_cm3,
                peak_temp_k: e.peak_temp_k,
                num_cells: e.num_cells,
                covered_path_kpc: e.covered_path_kpc,
                has_gas_coverage: e.has_gas_coverage,
                censored_ions: e.censored_ions,
            })
            .collect();
        let meta = &loaded.snapshot.meta;
        let galaxy = serde_json::json!({
            "sim": format!("{:?}", meta.format),
            "name": meta.name,
            "redshift": meta.redshift,
            "R200c_kpc": meta.rvir_kpc,
            "box_size_kpc": meta.box_size_kpc,
            "num_cells": meta.num_cells,
        });
        CastSurveyResponse {
            entries,
            n_rays: survey.n_rays,
            elapsed_ms: survey.elapsed_ms,
            b_min_kpc: survey.b_min_kpc,
            b_max_kpc: survey.b_max_kpc,
            model: survey.model,
            model_label: survey.model_label,
            seed: survey.seed,
            ions,
            disk_frame: survey.disk_frame,
            center_kpc: survey.center_kpc,
            galaxy,
            lut_out_of_range: survey.lut_out_of_range,
            estimator: survey.estimator,
            cold_phase: survey.cold_phase,
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Survey ray-cast worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub(crate) struct SurveyAbsorberCatalogQuery {
    #[serde(default)]
    format: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
pub struct SurveyAbsorberCatalogRequest {
    #[serde(default, alias = "n_rays")]
    pub num_rays: Option<usize>,
    #[serde(default)]
    pub b_min_kpc: Option<f64>,
    #[serde(default)]
    pub b_max_kpc: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub model: Option<String>,
    /// Sightline estimator: `auto` (default), `kernel` or `nearest_cell`.
    #[serde(default)]
    pub estimator: Option<String>,
    #[serde(default)]
    pub spice: Option<SpiceConfig>,
    #[serde(default)]
    pub ions: Option<Vec<String>>,
    #[serde(default)]
    pub radial_bins: Option<usize>,
    #[serde(default)]
    pub format: Option<String>,
}

pub(crate) async fn survey_absorber_catalog_handler(
    State(state): State<AppState>,
    Query(query): Query<SurveyAbsorberCatalogQuery>,
    Json(req): Json<SurveyAbsorberCatalogRequest>,
) -> Response {
    let bad = |msg: String| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response()
    };

    let num_rays = req.num_rays.unwrap_or(DEFAULT_SURVEY_RAYS);
    if num_rays == 0 || num_rays > MAX_SURVEY_RAYS {
        return bad(format!(
            "num_rays must be in 1..={MAX_SURVEY_RAYS}, got {num_rays}"
        ));
    }

    let spice = req.spice.unwrap_or_default();
    if let Err(msg) = spice.validate() {
        return bad(msg);
    }

    let model = match resolve_ionization_model(req.model.as_deref()) {
        Ok(m) => m,
        Err(resp) => return *resp,
    };

    if let Some(v) = req.b_min_kpc {
        if !v.is_finite() || v < 0.0 || v > MAX_SURVEY_IMPACT_KPC {
            return bad(format!(
                "b_min_kpc must be a finite number in [0, {MAX_SURVEY_IMPACT_KPC:e}], got {v}"
            ));
        }
    }
    if let Some(v) = req.b_max_kpc {
        if !v.is_finite() || v < 0.0 || v > MAX_SURVEY_IMPACT_KPC {
            return bad(format!(
                "b_max_kpc must be a finite number in [0, {MAX_SURVEY_IMPACT_KPC:e}], got {v}"
            ));
        }
    }
    if let (Some(lo), Some(hi)) = (req.b_min_kpc, req.b_max_kpc) {
        if lo > 0.0 && hi > 0.0 && hi < lo {
            return bad(format!(
                "b_max_kpc ({hi}) must be >= b_min_kpc ({lo})"
            ));
        }
    }

    let radial_bins = req.radial_bins.unwrap_or(DEFAULT_ABSORBER_RADIAL_BINS);
    if radial_bins == 0 || radial_bins > MAX_ABSORBER_RADIAL_BINS {
        return bad(format!(
            "radial_bins must be in 1..={MAX_ABSORBER_RADIAL_BINS}, got {radial_bins}"
        ));
    }

    let ions: Vec<IonId> = match req.ions {
        None => Vec::new(),
        Some(raw) => {
            if raw.is_empty() {
                return bad("ions must not be empty when provided".to_string());
            }
            let mut parsed = Vec::with_capacity(raw.len());
            for name in raw {
                match IonId::from_name(name.trim()) {
                    Some(ion) => {
                        if !parsed.contains(&ion) {
                            parsed.push(ion);
                        }
                    }
                    None => {
                        return bad(format!(
                            "Unknown ion '{}'",
                            crate::api_helpers::truncate_error_value(&name, 64)
                        ))
                    }
                }
            }
            parsed
        }
    };

    let fmt_raw = query
        .format
        .as_deref()
        .or(req.format.as_deref())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("json");
    enum SurveyExportFormat {
        Json,
        CatalogCsv,
        CddfCsv,
    }
    let export_fmt = if fmt_raw.eq_ignore_ascii_case("json") {
        SurveyExportFormat::Json
    } else if fmt_raw.eq_ignore_ascii_case("csv") {
        SurveyExportFormat::CatalogCsv
    } else if fmt_raw.eq_ignore_ascii_case("cddf_csv") {
        SurveyExportFormat::CddfCsv
    } else {
        return bad(format!(
            "Unsupported format '{}'. Supported formats: json, csv, cddf_csv",
            crate::api_helpers::truncate_error_value(fmt_raw, 64)
        ));
    };

    let loaded_opt = state.loaded.read().ok().and_then(|g| g.clone());
    let Some(loaded) = loaded_opt else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({
                "error": "No local simulation snapshot loaded. Call POST /api/simulation/open first."
            })),
        )
            .into_response();
    };

    let gas_kernel = loaded.snapshot.meta.gas_kernel.as_ref();
    let estimator = match crate::routes_spectra::resolve_estimator(req.estimator.as_deref(), gas_kernel, false) {
        Ok(e) => e,
        Err(resp) => return *resp,
    };
    let cfg = SurveyAbsorberCatalogConfig {
        survey: SurveyConfig {
            n_rays: num_rays,
            b_min_kpc: req.b_min_kpc.unwrap_or(0.0),
            b_max_kpc: req.b_max_kpc.unwrap_or(0.0),
            seed: req.seed.unwrap_or(DEFAULT_SURVEY_SEED),
            ionization_model: model,
            estimator,
        },
        spice,
        ions,
        radial_bins,
    };

    let demo = crate::api_helpers::demo_prefix(&loaded.snapshot);
    let demo_line = crate::api_helpers::demo_csv_line(&loaded.snapshot);
    let counters = state.counters.clone();
    let res = tokio::task::spawn_blocking(move || {
        let result = cast_survey_absorber_catalog(&loaded.snapshot, &loaded.index, &cfg);
        counters.add_raycasts(result.n_rays as u64);
        if result.n_rays > 0 {
            counters.set_last_raycast_ms(result.elapsed_ms / (result.n_rays as f64));
        }
        match export_fmt {
            SurveyExportFormat::Json => Ok(result),
            SurveyExportFormat::CatalogCsv => Err((
                "salsa_absorber_catalog.csv",
                format_absorber_catalog_csv(&result.catalog, &result.estimator.id, &result.cold_phase),
            )),
            SurveyExportFormat::CddfCsv => Err((
                "salsa_absorber_cddf.csv",
                cgs_core::format_cddf_csv(&result.ion_summaries, &result.estimator.id, &result.cold_phase),
            )),
        }
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err((filename, csv))) => {
            let csv = format!("{demo_line}{csv}");
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            );
            if let Ok(val) = HeaderValue::from_str(&format!("attachment; filename=\"{demo}{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, val);
            }
            (StatusCode::OK, headers, csv).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Survey absorber catalog worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct RecenterRequest {
    #[serde(default)]
    pub center: Option<[f64; 3]>,
    #[serde(default)]
    pub radius_kpc: Option<f64>,
    #[serde(default, rename = "use")]
    pub tracer: FrameTracer,
}

#[derive(Debug, Serialize)]
pub struct RecenterResponse {
    pub frame: GalaxyFrame,
    pub meta: SnapshotMeta,
}

/// Upper bound on the starting shrinking-sphere radius [kpc] (larger than any zoom box).
const MAX_RECENTER_RADIUS_KPC: f64 = 1.0e5;

/// Solve the galaxy centre, rest frame and face-on basis of the loaded snapshot and apply them.
pub(crate) async fn simulation_recenter_handler(
    State(state): State<AppState>,
    Json(req): Json<RecenterRequest>,
) -> Response {
    if req.center.is_some_and(|c| c.iter().any(|v| !v.is_finite())) {
        return bad_request("center must be three finite numbers [kpc]");
    }
    if req
        .radius_kpc
        .is_some_and(|r| !(r.is_finite() && r > 0.0 && r <= MAX_RECENTER_RADIUS_KPC))
    {
        return bad_request("radius_kpc must be in (0, 1e5]");
    }
    let Some(loaded) = state.loaded.read().ok().and_then(|g| g.clone()) else {
        return (
            StatusCode::PRECONDITION_FAILED,
            Json(serde_json::json!({ "error": "No snapshot loaded." })),
        )
            .into_response();
    };
    let opts = FrameOpts { center_kpc: req.center, radius_kpc: req.radius_kpc, tracer: req.tracer };
    let res = tokio::task::spawn_blocking(move || {
        let _no_fills = state.star_hsml.hold_fills();
        let expected_version = loaded.version;
        let star_ptr = crate::star_hsml::loaded_star_ptr(&loaded);
        let frame = solve_galaxy_frame(&loaded.snapshot, &opts).ok_or(StatusCode::BAD_REQUEST)?;
        // Drop our local Arc clone BEFORE recentering so `recenter_loaded_snapshot_if_version`
        // sees `Arc::strong_count == 1` when no concurrent reader is active and mutates in-place
        // without deep-cloning the multi-million-cell GasSnapshot.
        drop(loaded);
        // A snapshot opened while we solved wins; never overwrite it with the stale re-frame.
        let (meta, _) = state
            .recenter_loaded_snapshot_if_version(expected_version, &frame)
            .ok_or(StatusCode::CONFLICT)?;
        state.star_hsml.rebind_after_recenter(&state, star_ptr);
        state.keep_halo_cells_after_recenter(expected_version);
        Ok(RecenterResponse { frame, meta })
    })
    .await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(StatusCode::CONFLICT)) => (
            StatusCode::CONFLICT,
            Json(serde_json::json!({ "error": "Another snapshot was opened; recenter again." })),
        )
            .into_response(),
        Ok(Err(_)) => bad_request("No massive tracers to centre on."),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Recenter worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub(crate) async fn snapshot_open_handler(
    State(state): State<AppState>,
    Json(req): Json<SnapshotOpenRequest>,
) -> Response {
    let subvolume = req.raw_subvolume_filter();
    let target = req.path_or_preset;
    let bbox = req.bbox;
    if let Err(msg) = validate_open_params(&subvolume, bbox) {
        return bad_request(msg);
    }
    let res = open_simulation_job(state, target, subvolume, bbox).await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Worker join error: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod bridge_guard_tests {
    use super::*;

    #[test]
    fn read_bounded_line_enforces_byte_limit() {
        let mut ok_reader = std::io::Cursor::new(b"{\"ok\":true}\n".to_vec());
        let line = read_bounded_line(&mut ok_reader, 64).expect("short line should succeed");
        assert_eq!(line, "{\"ok\":true}\n");

        let mut big_reader = std::io::Cursor::new(vec![b'x'; 256]);
        let err = read_bounded_line(&mut big_reader, 64).expect_err("oversized line must fail");
        assert!(err.contains("exceeded 64 byte limit"));
    }

    #[cfg(unix)]
    #[test]
    fn bounded_command_enforces_timeout_and_stdout_cap() {
        let mut sleep_cmd = std::process::Command::new("sh");
        sleep_cmd.arg("-c").arg("sleep 5");
        let err = run_command_bounded_with_timeout(
            sleep_cmd,
            Duration::from_millis(120),
            1024,
            1024,
            "test-sleep",
        )
        .err()
        .expect("sleeping command must time out");
        assert!(err.contains("timed out"), "unexpected error: {err}");

        let mut loud_cmd = std::process::Command::new("sh");
        loud_cmd.arg("-c").arg("head -c 4096 /dev/zero");
        let err = run_command_bounded_with_timeout(
            loud_cmd,
            Duration::from_secs(5),
            256,
            1024,
            "test-loud",
        )
        .err()
        .expect("oversized stdout must be rejected");
        assert!(
            err.contains("exceeded 256 byte limit"),
            "unexpected error: {err}"
        );

        // Secret env scrubbing & process-group descendant termination
        const TEST_KEY: &str = "CGS_R5_SIM_SECRET_TOKEN";
        assert!(crate::terminal_api::should_redact_env_key(TEST_KEY));
        std::env::set_var(TEST_KEY, "sim-bridge-secret");
        let mut env_cmd = std::process::Command::new("sh");
        env_cmd.arg("-c").arg(
            "printf '%s|%s|%s' \"${CGS_R5_SIM_SECRET_TOKEN:-unset}\" \"${CGS_AUTH_TOKEN:-unset}\" \"${ANTHROPIC_API_KEY:-unset}\"",
        );
        let env_out = run_command_bounded_with_timeout(
            env_cmd,
            Duration::from_secs(5),
            1024,
            1024,
            "test-env",
        )
        .expect("env check should succeed");
        std::env::remove_var(TEST_KEY);
        assert_eq!(
            String::from_utf8_lossy(&env_out.stdout),
            "unset|unset|unset"
        );

        let tmp = crate::test_temp::unique_test_dir("cgs-sim-pg-kill");
        std::fs::create_dir_all(&tmp).unwrap();
        let pid_file = tmp.join("grandchild.pid");
        let mut pg_cmd = std::process::Command::new("sh");
        pg_cmd.arg("-c").arg(format!(
            "sleep 30 & echo $! > '{}'; wait",
            pid_file.to_string_lossy()
        ));
        let err = run_command_bounded_with_timeout(
            pg_cmd,
            Duration::from_millis(250),
            1024,
            1024,
            "test-pg-kill",
        )
        .err()
        .expect("sleeping process tree must time out");
        assert!(err.contains("timed out"), "unexpected error: {err}");
        if let Ok(raw_pid) = std::fs::read_to_string(&pid_file) {
            if let Ok(gpid) = raw_pid.trim().parse::<i32>() {
                extern "C" {
                    fn kill(pid: std::ffi::c_int, sig: std::ffi::c_int) -> std::ffi::c_int;
                }
                let mut alive = true;
                for _ in 0..20 {
                    if unsafe { kill(gpid, 0) } != 0 {
                        alive = false;
                        break;
                    }
                    std::thread::sleep(Duration::from_millis(25));
                }
                assert!(!alive, "grandchild pid {gpid} must be terminated on timeout");
            }
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn run_inspect_via_slot_preserves_daemon_on_app_error_and_skips_oneshot_on_timeout() {
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp_dir = std::env::temp_dir().join(format!("cgs-inspect-daemon-test-{uniq}"));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let mock_bridge = tmp_dir.join("mock_bridge.py");
        let script = r#"import json, os, sys, time
if '--inspect-daemon' in sys.argv:
    for raw in sys.stdin:
        req = json.loads(raw)
        p = req['path']
        if p.endswith('bad.hdf5'):
            print(json.dumps({'ok': False, 'error': 'corrupt hdf5 header'}), flush=True)
        elif p.endswith('slow.hdf5'):
            time.sleep(5)
        elif p.endswith('crash.hdf5'):
            sys.exit(0)
        else:
            print(json.dumps({'ok': True, 'manifest': {'pid': os.getpid(), 'path': p}}), flush=True)
"#;
        std::fs::write(&mock_bridge, script).unwrap();

        // Own limiter: the server's two slots are shared with every other test in this binary.
        let limiter = InspectLimiter::default();
        let slot: Mutex<Option<InspectDaemon>> = Mutex::new(None);

        // 1. Valid JSON application error: must return error, NOT call oneshot, and KEEP daemon alive.
        let mut oneshot_called = false;
        let err = run_inspect_via_slot(
            &limiter,
            &slot,
            &mock_bridge,
            std::path::Path::new("bad.hdf5"),
            true,
            Duration::from_secs(60),
            || {
                oneshot_called = true;
                Ok(serde_json::json!({"fallback": true}))
            },
        )
        .expect_err("application error must propagate");
        assert_eq!(err, "corrupt hdf5 header");
        assert!(!oneshot_called, "application error must NOT trigger oneshot fallback");
        assert!(
            slot.lock().unwrap().is_some(),
            "healthy daemon must remain alive in slot after JSON application error"
        );

        // Confirm the exact same daemon PID serves the next valid request.
        let first_ok = run_inspect_via_slot(
            &limiter,
            &slot,
            &mock_bridge,
            std::path::Path::new("good1.hdf5"),
            true,
            Duration::from_secs(60),
            || panic!("oneshot must not be called for healthy daemon"),
        )
        .expect("healthy daemon should answer good1.hdf5");
        let second_ok = run_inspect_via_slot(
            &limiter,
            &slot,
            &mock_bridge,
            std::path::Path::new("good2.hdf5"),
            true,
            Duration::from_secs(60),
            || panic!("oneshot must not be called for healthy daemon"),
        )
        .expect("healthy daemon should answer good2.hdf5");
        assert_eq!(
            first_ok["pid"], second_ok["pid"],
            "daemon process must be reused across requests"
        );

        // 2. Timeout: must kill/clear daemon AND NOT trigger redundant oneshot retry.
        let mut timeout_oneshot_called = false;
        let timeout_err = run_inspect_via_slot(
            &limiter,
            &slot,
            &mock_bridge,
            std::path::Path::new("slow.hdf5"),
            true,
            Duration::from_millis(150),
            || {
                timeout_oneshot_called = true;
                Ok(serde_json::json!({"fallback": true}))
            },
        )
        .expect_err("slow inspect must time out");
        assert!(timeout_err.contains("timed out"), "unexpected err: {timeout_err}");
        assert!(
            !timeout_oneshot_called,
            "timeout must NOT double latency with oneshot fallback"
        );
        assert!(
            slot.lock().unwrap().is_none(),
            "timed-out daemon must be evicted from slot"
        );

        // 3. Transport error (daemon exits unexpectedly): clears slot and falls back to oneshot.
        let mut transport_oneshot_called = false;
        let fallback_val = run_inspect_via_slot(
            &limiter,
            &slot,
            &mock_bridge,
            std::path::Path::new("crash.hdf5"),
            true,
            Duration::from_secs(60),
            || {
                transport_oneshot_called = true;
                Ok(serde_json::json!({"fallback": "ok"}))
            },
        )
        .expect("transport error should fall back to oneshot");
        assert!(transport_oneshot_called);
        assert_eq!(fallback_val["fallback"], "ok");
        assert!(slot.lock().unwrap().is_none());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn run_inspect_via_slot_does_not_hold_slot_lock_during_ipc() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-inspect-slot-nonblock-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0)
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let mock_bridge = tmp_dir.join("mock_slow_bridge.py");
        std::fs::write(
            &mock_bridge,
            r#"import json, sys, time
if "--inspect-daemon" in sys.argv:
    for line in sys.stdin:
        req = json.loads(line)
        time.sleep(0.25)
        print(json.dumps({"ok": True, "manifest": {"path": req["path"]}}), flush=True)
"#,
        )
        .unwrap();

        // Own limiter: the server's two slots are shared with every other test in this binary.
        let limiter = InspectLimiter::default();
        let slot: Arc<Mutex<Option<InspectDaemon>>> = Arc::new(Mutex::new(None));
        let slot_bg = Arc::clone(&slot);
        let bridge_bg = mock_bridge.clone();
        let worker = std::thread::spawn(move || {
            run_inspect_via_slot(
                &limiter,
                &slot_bg,
                &bridge_bg,
                std::path::Path::new("snap.hdf5"),
                true,
                Duration::from_secs(60),
                || Err("unexpected oneshot".to_string()),
            )
        });

        // Give the worker a moment to enter `inspect_with_limits` (250ms sleep), then verify
        // `slot.try_lock()` succeeds immediately (lock is NOT held during subprocess IPC).
        std::thread::sleep(Duration::from_millis(60));
        assert!(
            slot.try_lock().is_ok(),
            "inspect daemon slot mutex must NOT be held across subprocess IPC"
        );

        let res = worker.join().unwrap().expect("slow inspect should succeed");
        assert_eq!(res["path"], "snap.hdf5");
        assert!(
            slot.lock().unwrap().is_some(),
            "healthy daemon should be returned to slot after IPC"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn cast_survey_static_ion_lines_and_fits_conversion_regression() {
        use axum::body::Body;
        use axum::http::{header, Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-survey-perf-reg-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let snap = GasSnapshot::load_preset("demo-cgm", Some(512)).unwrap();
        state.load_snapshot_blocking(snap, "demo-cgm".into());
        let app = crate::build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"n_rays":16,"seed":42}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        let ions = json["ions"].as_array().unwrap();
        let entries = json["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 16);
        assert_eq!(ions.len(), ALL_IONS.len());
        for entry in entries {
            assert_eq!(entry["source"].as_str(), Some("local-survey"));
            assert_eq!(entry["lines"].as_array().unwrap(), ions);
        }

        // Verify fits_cube_to_gas_snapshot populates constant and spatial arrays consistently
        let cube = FitsCube3D {
            nx: 4,
            ny: 4,
            nz: 4,
            data: (0..64).map(|i| (i as f32) * 0.1).collect(),
            vmin: 0.0,
            vmax: 6.3,
            finite_count: 64,
            ctype: ["RA".into(), "DEC".into(), "VRAD".into()],
            cunit: ["kpc".into(), "kpc".into(), "km/s".into()],
            crval: [0.0, 0.0, 0.0],
            crpix: [1.0, 1.0, 2.5],
            cdelt: [2.0, 2.0, 10.0],
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            unit: "Jy/beam".into(),
            object: "TestCube".into(),
            telescope: String::new(),
            rest_freq_hz: None,
            rest_wav_m: None,
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let converted = fits_cube_to_gas_snapshot(&cube, "fallback", None);
        assert_eq!(converted.len(), 64);
        assert_eq!(converted.vx_kms.len(), 64);
        assert_eq!(converted.vy_kms.len(), 64);
        assert_eq!(converted.hsml_kpc.len(), 64);
        assert_eq!(converted.x_hi.len(), 64);
        assert!(converted.vx_kms.iter().all(|&v| v == 0.0));
        assert!(converted.vy_kms.iter().all(|&v| v == 0.0));
        assert!(converted.x_hi.iter().all(|&v| v == 0.0));
        assert!(converted.hsml_kpc.iter().all(|&h| h > 0.0 && h == converted.hsml_kpc[0]));

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_cast_survey_respects_small_n_rays_and_fixed_b() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp_dir = crate::test_temp::unique_test_dir("cgs-survey-small-n");
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let snap = GasSnapshot::load_preset("demo-cgm", Some(512)).unwrap();
        state.load_snapshot_blocking(snap, "demo-cgm".into());
        let app = crate::build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/simulation/cast-survey")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"n_rays":4,"b_min_kpc":25.0,"b_max_kpc":25.0,"seed":7}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["n_rays"].as_u64(), Some(4));
        assert_eq!(json["b_min_kpc"].as_f64(), Some(25.0));
        assert_eq!(json["b_max_kpc"].as_f64(), Some(25.0));
        let entries = json["entries"].as_array().unwrap();
        assert_eq!(entries.len(), 4);
        for entry in entries {
            let b = entry["b_kpc"].as_f64().unwrap();
            assert!((b - 25.0).abs() < 1e-12, "Expected b_kpc == 25.0, got {b}");
            assert!(entry["has_gas_coverage"].is_boolean());
            assert!(entry["censored_ions"].is_array());
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_map_sim_code_label_includes_ramses() {
        assert_eq!(map_sim_code_label("RAMSES"), SimCodeKind::RamsesAmr);
        assert_eq!(map_sim_code_label("ramses_amr"), SimCodeKind::RamsesAmr);
    }

    #[test]
    fn test_fits_cube_exempt_from_eeos_and_supports_angular_and_zopt() {
        let mut cube = FitsCube3D {
            nx: 4,
            ny: 4,
            nz: 4,
            data: (0..64).map(|i| 1.0 + (i as f32) * 10.0).collect(),
            vmin: 1.0,
            vmax: 631.0,
            finite_count: 64,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "ZOPT".into()],
            cunit: ["arcsec".into(), "arcsec".into(), "".into()],
            crval: [0.0, 0.0, 0.001],
            crpix: [1.0, 1.0, 1.0],
            cdelt: [10.0, 10.0, 0.0001],
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            unit: "Jy/beam".into(),
            object: "DenseFits".into(),
            telescope: String::new(),
            rest_freq_hz: None,
            rest_wav_m: None,
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };
        let mut snap = fits_cube_to_gas_snapshot(&cube, "dense", None);
        assert_eq!(snap.meta.format, SimFormat::FitsCube);
        assert!(!snap.meta.format.uses_eeos());
        // Angular CUNIT1="arcsec" should produce a physical box size != default 100.0 kpc
        assert!((snap.meta.box_size_kpc - 100.0).abs() > 1.0);
        // ZOPT axis should produce non-zero velocity dispersion across z slices
        let vz_min = snap.vz_kms.iter().copied().fold(f32::INFINITY, f32::min);
        let vz_max = snap.vz_kms.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        assert!(vz_max - vz_min > 50.0, "expected ZOPT velocity span > 50 km/s, got {vz_min}..{vz_max}");

        // Force high densities (nh >= 0.1) and high temperatures (> 1000 K), then run
        // filter_snapshot_subvolume with radius_kpc = Some(...) and verify temperatures are NOT clamped!
        for i in 0..snap.len() {
            snap.nh_cm3[i] = 1.0;
            snap.temp_k[i] = 5.0e5;
        }
        let filter = SubvolumeFilter {
            center_kpc: Some([0.0, 0.0, 0.0]),
            radius_kpc: Some(1_000.0),
            max_cells: None,
        };
        let (filtered, _stats) =
            filter_snapshot_subvolume_with_bbox(&snap, &filter, None).unwrap();
        assert_eq!(filtered.len(), snap.len());
        assert!(
            filtered.temp_k.iter().all(|&t| (t - 5.0e5).abs() < 1.0),
            "FITS cubes must NOT be eEOS-clamped to 1000 K when radius_kpc is Some"
        );

        // Also check FELO spectral axis
        cube.ctype[2] = "FELO-HEL".into();
        cube.cunit[2] = "m/s".into();
        cube.crval[2] = 0.0;
        cube.cdelt[2] = 20_000.0; // 20 km/s per channel
        let felo_snap = fits_cube_to_gas_snapshot(&cube, "felo", None);
        let fv_min = felo_snap.vz_kms.iter().copied().fold(f32::INFINITY, f32::min);
        let fv_max = felo_snap.vz_kms.iter().copied().fold(f32::NEG_INFINITY, f32::max);
        assert!((fv_max - fv_min - 60.0).abs() < 1.0, "expected FELO span ~60 km/s, got {fv_min}..{fv_max}");
    }

    #[test]
    fn test_open_simulation_rejects_max_cells_zero() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-max-cells-zero");
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let filter = SubvolumeFilter {
            center_kpc: None,
            radius_kpc: None,
            max_cells: Some(0),
        };
        let err = open_simulation_blocking(&state, "demo-cgm".to_string(), filter, None, None)
            .expect_err("max_cells = 0 must be rejected");
        assert!(err.contains("max_cells"), "unexpected error: {err}");
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_ramses_inspect_populates_metadata_and_fields() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-ramses-inspect");
        let out_dir = tmp_dir.join("output_00080");
        std::fs::create_dir_all(&out_dir).unwrap();
        let info_path = out_dir.join("info_00080.txt");
        std::fs::write(
            &info_path,
            "ncpu        =        4\n\
             ndim        =        3\n\
             levelmin    =        6\n\
             levelmax    =       12\n\
             boxlen      =  1.000000000000000E+00\n\
             time        =  1.234000000000000E-01\n\
             aexp        =  5.000000000000000E-01\n\
             H0          =  7.000000000000000E+01\n\
             unit_l      =  3.085677581491367E+23\n",
        )
        .unwrap();
        std::fs::write(
            out_dir.join("hydro_file_descriptor.txt"),
            "nvar        = 5\n\
             variable # 1: density\n\
             variable # 2: velocity_x\n\
             variable # 3: velocity_y\n\
             variable # 4: velocity_z\n\
             variable # 5: thermal_pressure\n",
        )
        .unwrap();

        let resp = inspect_simulation_blocking(out_dir.to_str().unwrap(), &tmp_dir)
            .expect("RAMSES inspect should succeed");
        assert_eq!(resp.manifest.sim_code, SimCodeKind::RamsesAmr);
        assert!((resp.manifest.redshift.unwrap() - 1.0).abs() < 1e-6);
        assert!((resp.hubble.unwrap() - 0.7).abs() < 1e-6);
        assert!((resp.manifest.box_size_kpc.unwrap() - 100.0).abs() < 1e-3);
        assert_eq!(resp.max_level, Some(12));
        assert_eq!(resp.root_grid_size, Some([64, 64, 64]));
        assert!(resp.gas_fields.contains(&"density".to_string()));
        assert!(resp.gas_fields.contains(&"thermal_pressure".to_string()));
        assert!(!resp.manifest.fields.is_empty());

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn test_open_simulation_applies_bbox_to_preset_and_cgs1() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-open-bbox-non-hdf5");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());

        // 1. Preset open with tight bbox must crop cells (not ignore bbox)
        let full = open_simulation_blocking(
            &state,
            "demo-cgm".to_string(),
            SubvolumeFilter {
                center_kpc: None,
                radius_kpc: None,
                max_cells: Some(2000),
            },
            None,
            None,
        )
        .expect("full preset open");
        let cropped = open_simulation_blocking(
            &state,
            "demo-cgm".to_string(),
            SubvolumeFilter {
                center_kpc: None,
                radius_kpc: None,
                max_cells: Some(2000),
            },
            Some([-30.0, -30.0, -30.0, 30.0, 30.0, 30.0]),
            None,
        )
        .expect("bbox preset open");
        assert!(
            cropped.meta.num_cells < full.meta.num_cells,
            "bbox must crop preset cells: {} vs {}",
            cropped.meta.num_cells,
            full.meta.num_cells
        );
        assert!(cropped.streaming_stats.as_ref().unwrap().cropped_by_radius);

        // 2. CGS1 file open with bbox inside state cache root must crop cells
        let cgs_path = tmp_dir.join("halo_bbox.cgs-snap");
        let snap = GasSnapshot::generate_synthetic_cgm(1000, 17);
        std::fs::write(&cgs_path, snap.to_cgs1_bytes().unwrap()).unwrap();
        let cropped_cgs = open_simulation_blocking(
            &state,
            cgs_path.to_string_lossy().into_owned(),
            SubvolumeFilter::default(),
            Some([-25.0, -25.0, -25.0, 25.0, 25.0, 25.0]),
            None,
        )
        .expect("bbox cgs1 open");
        assert!(
            cropped_cgs.meta.num_cells < 1000 && cropped_cgs.meta.num_cells > 0,
            "bbox must crop CGS1 cells, got {}",
            cropped_cgs.meta.num_cells
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    /// A load the user closed used to finish anyway and replace the snapshot behind the name on screen.
    #[test]
    fn a_stopped_load_leaves_the_open_snapshot_alone() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-open-stopped");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let open = |cells: usize, control: Option<&LoadControl>| {
            let path = tmp_dir.join(format!("halo_{cells}.cgs-snap"));
            std::fs::write(&path, GasSnapshot::generate_synthetic_cgm(cells, 17).to_cgs1_bytes().unwrap()).unwrap();
            let path = path.to_string_lossy().into_owned();
            open_simulation_blocking(&state, path, SubvolumeFilter::default(), None, control)
        };
        let shown = || state.loaded.read().unwrap().as_ref().unwrap().snapshot.len();
        open(1000, None).unwrap();
        let control = LoadControl { cancel: Arc::new(AtomicBool::new(true)), on_progress: Box::new(|_| {}) };
        assert_eq!(open(500, Some(&control)).unwrap_err(), crate::bridge_worker::LOAD_STOPPED);
        assert_eq!(shown(), 1000);
        open(500, None).unwrap();
        assert_eq!(shown(), 500);
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_ramses_inspect_fortran_d_exponents_and_inner_symlink_confinement() {
        let base = crate::test_temp::unique_test_dir("cgs-ramses-inspect-d");
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let out_dir = allowed.join("output_00080");
        let cache_dir = allowed.join("cache");
        std::fs::create_dir_all(&out_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::create_dir_all(&cache_dir).unwrap();
        let allowed_c = std::fs::canonicalize(&allowed).unwrap();
        let roots = vec![allowed_c.clone()];

        let info_path = out_dir.join("info_00080.txt");
        let unit_l_cm = 100.0 * cgs_core::universal_import::KPC_CM;
        let unit_l_d = format!("{unit_l_cm:.15e}").replace('e', "D");
        std::fs::write(
            &info_path,
            format!(
                "ncpu        =            1\n\
                 ndim        =            3\n\
                 levelmin    =            6\n\
                 levelmax    =           12\n\
                 boxlen      =  1.000000000000000D+00\n\
                 time        =  1.500000000000000d+01\n\
                 aexp        =  5.000000000000000D-01\n\
                 H0          =  7.000000000000000d+01\n\
                 unit_l      =  {unit_l_d}\n"
            ),
        )
        .unwrap();
        std::fs::write(out_dir.join("amr_00080.out00001"), b"dummy").unwrap();
        std::fs::write(out_dir.join("hydro_00080.out00001"), b"dummy").unwrap();

        let resp = inspect_simulation_blocking_with_roots(
            out_dir.to_str().unwrap(),
            &cache_dir,
            &roots,
        )
        .expect("Fortran D/d exponents must parse in populate_amr_text_inspect");
        assert!((resp.manifest.redshift.unwrap() - 1.0).abs() < 1e-6);
        assert!((resp.hubble.unwrap() - 0.7).abs() < 1e-6);
        assert!((resp.manifest.box_size_kpc.unwrap() - 100.0).abs() < 1e-3);
        assert!((resp.time_code.unwrap() - 15.0).abs() < 1e-6);

        // Symlinked hydro_file_descriptor.txt escaping allowed_roots must be rejected before reading.
        std::fs::write(outside.join("secret_desc.txt"), "variable # 1: secret_col\n").unwrap();
        std::os::unix::fs::symlink(
            outside.join("secret_desc.txt"),
            out_dir.join("hydro_file_descriptor.txt"),
        )
        .unwrap();
        let err_inspect = inspect_simulation_blocking_with_roots(
            out_dir.to_str().unwrap(),
            &cache_dir,
            &roots,
        )
        .unwrap_err();
        assert!(err_inspect.contains("outside allowed data roots"), "{err_inspect}");

        let state = AppState::new(allowed_c.join("ui"), cache_dir.clone());
        let err_open = open_simulation_blocking_with_roots(
            &state,
            out_dir.to_string_lossy().into_owned(),
            SubvolumeFilter::default(),
            None,
            &roots,
            None,
        )
        .unwrap_err();
        assert!(err_open.contains("outside allowed data roots"), "{err_open}");

        // Symlinked info_00080.txt pointing outside allowed_roots must also be rejected.
        std::fs::remove_file(out_dir.join("hydro_file_descriptor.txt")).unwrap();
        std::fs::remove_file(&info_path).unwrap();
        std::fs::write(outside.join("outside_info.txt"), "ncpu = 1\n").unwrap();
        std::os::unix::fs::symlink(outside.join("outside_info.txt"), &info_path).unwrap();
        let err_info = inspect_simulation_blocking_with_roots(
            out_dir.to_str().unwrap(),
            &cache_dir,
            &roots,
        )
        .unwrap_err();
        assert!(err_info.contains("outside allowed data roots"), "{err_info}");

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_map_sim_code_label_and_field_alias_table_for_gizmo_and_starforge() {
        assert_eq!(
            map_sim_code_label("GIZMO/STARFORGE"),
            SimCodeKind::GizmoStarforge
        );
        assert_eq!(map_sim_code_label("GIZMO/FIRE-2"), SimCodeKind::GizmoFire);

        let table = FieldAliasTable::for_code(SimCodeKind::GizmoFire);
        let discovered = table.discover_fields(&[
            "Coordinates",
            "Density",
            "InternalEnergy",
            "GFM_Metallicity",
            "Metallicity",
            "SmoothingLength",
        ]);
        let met = discovered
            .iter()
            .find(|f| f.canonical == "metallicity")
            .expect("metallicity field");
        assert_eq!(met.source_path, "Metallicity");
        let hsml = discovered
            .iter()
            .find(|f| f.canonical == "smoothing_length")
            .expect("smoothing_length field");
        assert_eq!(hsml.source_path, "SmoothingLength");
    }

    #[test]
    fn test_inspect_simulation_fire2_header_only_shard0_and_starforge() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-fire2-inspect");
        let snapdir = tmp_dir.join("snapdir_600");
        std::fs::create_dir_all(&snapdir).unwrap();
        let sf_path = tmp_dir.join("starforge_gmc.hdf5");

        let py_script = r#"import sys, h5py, numpy as np
snapdir, sf_path = sys.argv[1], sys.argv[2]
with h5py.File(f"{snapdir}/snapshot_600.0.hdf5", "w") as f:
    h = f.create_group("Header")
    h.attrs["Redshift"] = 0.0
    h.attrs["HubbleParam"] = 0.702
    h.attrs["BoxSize"] = 60000.0
    h.attrs["NumFilesPerSnapshot"] = 2
    h.attrs["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 0, 0], dtype=np.int64)
    h.attrs["NumPart_Total"] = np.array([8, 0, 0, 0, 0, 0], dtype=np.int64)
with h5py.File(f"{snapdir}/snapshot_600.1.hdf5", "w") as f:
    h = f.create_group("Header")
    h.attrs["Redshift"] = 0.0
    h.attrs["HubbleParam"] = 0.702
    h.attrs["BoxSize"] = 60000.0
    h.attrs["NumFilesPerSnapshot"] = 2
    h.attrs["NumPart_ThisFile"] = np.array([8, 0, 0, 0, 0, 0], dtype=np.int64)
    h.attrs["NumPart_Total"] = np.array([8, 0, 0, 0, 0, 0], dtype=np.int64)
    p0 = f.create_group("PartType0")
    p0.create_dataset("Coordinates", data=np.zeros((8, 3), dtype=np.float32))
    p0.create_dataset("Density", data=np.ones(8, dtype=np.float32))
    p0.create_dataset("InternalEnergy", data=np.full(8, 100.0, dtype=np.float32))
    p0.create_dataset("Masses", data=np.full(8, 1e-5, dtype=np.float32))
    p0.create_dataset("SmoothingLength", data=np.full(8, 1.0, dtype=np.float32))
    p0.create_dataset("Metallicity", data=np.full((8, 11), 0.0127, dtype=np.float32))
with h5py.File(sf_path, "w") as f:
    h = f.create_group("Header")
    h.attrs["Redshift"] = 0.0
    h.attrs["BoxSize"] = 10.0
    h.attrs["ComovingIntegrationOn"] = 0
    h.attrs["NumFilesPerSnapshot"] = 1
    h.attrs["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 2], dtype=np.int64)
    h.attrs["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 2], dtype=np.int64)
    p0 = f.create_group("PartType0")
    p0.create_dataset("Coordinates", data=np.zeros((4, 3), dtype=np.float32))
    p0.create_dataset("Density", data=np.ones(4, dtype=np.float32))
    p0.create_dataset("SmoothingLength", data=np.full(4, 0.1, dtype=np.float32))
    p0.create_dataset("Metallicity", data=np.full((4, 11), 0.0127, dtype=np.float32))
    p5 = f.create_group("PartType5")
    p5.create_dataset("Coordinates", data=np.zeros((2, 3), dtype=np.float32))
    p5.create_dataset("ProtoStellarStage", data=np.array([1, 2], dtype=np.int32))
"#;
        let py = resolve_python_executable();
        let out = std::process::Command::new(&py)
            .args(["-c", py_script])
            .arg(&snapdir)
            .arg(&sf_path)
            .output();
        match out {
            Ok(o) if o.status.success() => {}
            other => {
                let why = match other {
                    Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                    Err(e) => e.to_string(),
                };
                assert!(
                    std::env::var_os("CGS_REQUIRE_H5").is_none(),
                    "CGS_REQUIRE_H5 set but h5py failed: {why}"
                );
                let _ = std::fs::remove_dir_all(&tmp_dir);
                return;
            }
        }

        let shard0 = snapdir.join("snapshot_600.0.hdf5");
        let resp = inspect_simulation_blocking(shard0.to_str().unwrap(), &tmp_dir)
            .expect("inspect multi-file FIRE-2 shard 0");
        assert_eq!(resp.manifest.sim_code, SimCodeKind::GizmoFire);
        assert_eq!(resp.manifest.shard_count, 2);
        assert_eq!(resp.manifest.part_types.gas, 8);
        assert!(resp.gas_fields.contains(&"SmoothingLength".to_string()));
        assert!(resp
            .manifest
            .fields
            .iter()
            .any(|f| f.canonical == "metallicity" && f.source_path == "Metallicity"));

        let sf_resp = inspect_simulation_blocking(sf_path.to_str().unwrap(), &tmp_dir)
            .expect("inspect STARFORGE hdf5");
        assert_eq!(sf_resp.manifest.sim_code, SimCodeKind::GizmoStarforge);

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn test_api_simulation_inspect_and_open_cgs1_npz_and_npy() {
        use axum::body::Body;
        use axum::http::{Request, StatusCode};
        use http_body_util::BodyExt;
        use std::io::Write as _;
        use tower::ServiceExt;

        let tmp_dir = crate::test_temp::unique_test_dir("cgs-sim-cgs1-npz-npy");
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new("nonexistent-ui-dir", tmp_dir.clone());
        let app = crate::build_router(state.clone());

        let mut snap = cgs_core::GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        let n = snap.len();
        snap.meta.format = cgs_core::snapshot::SimFormat::ArepoTng;
        snap.meta.redshift = 0.5;
        snap.meta.box_size_kpc = 300.0;
        snap.meta.cosmology =
            cgs_core::cosmology::FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911);
        snap.ne_cm3 = vec![0.01; n];
        snap.sfr_msun_yr = vec![0.2; n];
        snap.black_holes = Some(cgs_core::snapshot::BlackHoleParticles {
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            mass_msun: vec![1e7],
            mdot_msun_yr: vec![0.01],
            cum_egy_therm: vec![1.0],
            cum_egy_kin: vec![0.5],
            eddington_ratio: vec![0.02],
        });

        let cgs_path = tmp_dir.join("halo.cgs-snap");
        std::fs::write(&cgs_path, snap.to_cgs1_bytes().unwrap()).unwrap();

        let post_api = |uri: &'static str, body: serde_json::Value| {
            let app = app.clone();
            async move {
                let resp = app
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header("content-type", "application/json")
                            .body(Body::from(body.to_string()))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                let st = resp.status();
                let bytes = resp.into_body().collect().await.unwrap().to_bytes();
                let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
                (st, json)
            }
        };

        // 1. /api/simulation/inspect on .cgs-snap reads CGS1 header, counts, cosmology, and fields
        let (st, cgs_insp) = post_api(
            "/api/simulation/inspect",
            serde_json::json!({ "path": cgs_path.to_string_lossy() }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{cgs_insp}");
        assert_eq!(cgs_insp["sim_code"].as_str(), Some("ArepoTng"));
        assert_eq!(cgs_insp["part_types"]["gas"].as_u64(), Some(n as u64));
        assert!(cgs_insp["part_types"]["stars"].as_u64().unwrap_or(0) > 0);
        assert_eq!(cgs_insp["part_types"]["bh"].as_u64(), Some(1));
        assert_eq!(cgs_insp["redshift"].as_f64(), Some(0.5));
        assert_eq!(cgs_insp["box_size_kpc"].as_f64(), Some(300.0));
        assert!((cgs_insp["hubble"].as_f64().unwrap() - 0.6774).abs() < 1e-6);
        let cgs_gas_fields: Vec<&str> = cgs_insp["gas_fields"]
            .as_array()
            .unwrap()
            .iter()
            .filter_map(|v| v.as_str())
            .collect();
        assert!(cgs_gas_fields.contains(&"ne_cm3"));
        assert!(cgs_gas_fields.contains(&"sfr_msun_yr"));

        // 2. Build .npz & .npy fixtures and test inspect + open
        let make_npy_f32 = |vals: &[f32]| -> Vec<u8> {
            let mut hdr = format!(
                "{{'descr': '<f4', 'fortran_order': False, 'shape': ({},), }}",
                vals.len()
            );
            while !(10 + hdr.len() + 1).is_multiple_of(16) {
                hdr.push(' ');
            }
            hdr.push('\n');
            let mut out = Vec::with_capacity(10 + hdr.len() + vals.len() * 4);
            out.extend_from_slice(b"\x93NUMPY\x01\x00");
            out.extend_from_slice(&(hdr.len() as u16).to_le_bytes());
            out.extend_from_slice(hdr.as_bytes());
            for v in vals {
                out.extend_from_slice(&v.to_le_bytes());
            }
            out
        };

        let npz_path = tmp_dir.join("halo.npz");
        {
            let f = std::fs::File::create(&npz_path).unwrap();
            let mut zw = zip::ZipWriter::new(f);
            let opts = zip::write::SimpleFileOptions::default()
                .compression_method(zip::CompressionMethod::Stored);
            for (name, data) in [
                ("x_kpc.npy", make_npy_f32(&snap.x_kpc)),
                ("y_kpc.npy", make_npy_f32(&snap.y_kpc)),
                ("z_kpc.npy", make_npy_f32(&snap.z_kpc)),
                ("nh_cm3.npy", make_npy_f32(&snap.nh_cm3)),
                ("temp_k.npy", make_npy_f32(&snap.temp_k)),
            ] {
                zw.start_file(name, opts).unwrap();
                zw.write_all(&data).unwrap();
            }
            zw.finish().unwrap();
        }
        let npy_path = tmp_dir.join("density.npy");
        std::fs::write(&npy_path, make_npy_f32(&snap.nh_cm3)).unwrap();

        let (st, npz_insp) = post_api(
            "/api/simulation/inspect",
            serde_json::json!({ "path": npz_path.to_string_lossy() }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{npz_insp}");
        assert_eq!(npz_insp["format"].as_str(), Some("Npz"));
        assert_eq!(npz_insp["sim_code"].as_str(), Some("NumpyNpz"));

        let (st, npz_open) = post_api(
            "/api/simulation/open",
            serde_json::json!({ "path": npz_path.to_string_lossy() }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{npz_open}");
        assert_eq!(npz_open["format"].as_str(), Some("npz"));
        assert_eq!(npz_open["meta"]["num_cells"].as_u64(), Some(n as u64));

        let (st, npy_insp) = post_api(
            "/api/simulation/inspect",
            serde_json::json!({ "path": npy_path.to_string_lossy() }),
        )
        .await;
        assert_eq!(st, StatusCode::OK, "{npy_insp}");
        assert_eq!(npy_insp["format"].as_str(), Some("Npy"));

        let (st, npy_open) = post_api(
            "/api/simulation/open",
            serde_json::json!({ "path": npy_path.to_string_lossy() }),
        )
        .await;
        assert_eq!(st, StatusCode::BAD_REQUEST, "{npy_open}");
        assert!(
            npy_open["error"]
                .as_str()
                .unwrap_or("")
                .contains("Standalone .npy"),
            "{npy_open}"
        );

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn inspect_and_open_reject_escaping_shard_and_athena_sidecar_symlinks() {
        use axum::body::Body;
        use axum::http::{header, Request};
        use http_body_util::BodyExt;
        use std::io::Write;
        use tower::ServiceExt;

        let base = crate::test_temp::unique_test_dir("cgs-shard-symlink-confinement");
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        let snapdir = allowed.join("snapdir_099");
        let sibling_dir = allowed.join("sibling_shards");
        let athena_dir = allowed.join("athena_run");
        std::fs::create_dir_all(&snapdir).unwrap();
        std::fs::create_dir_all(&sibling_dir).unwrap();
        std::fs::create_dir_all(&athena_dir).unwrap();
        std::fs::create_dir_all(&outside).unwrap();

        let write_h5_sig = |p: &std::path::Path| {
            let mut f = std::fs::File::create(p).unwrap();
            f.write_all(cgs_core::io::HDF5_SIGNATURE).unwrap();
            f.write_all(&[0u8; 64]).unwrap();
        };

        // Outside secret files
        let secret_h5 = outside.join("secret.hdf5");
        write_h5_sig(&secret_h5);
        let secret_json = outside.join("secret.json");
        std::fs::write(&secret_json, r#"{"SECRET_KEY":"leaked"}"#).unwrap();

        // 1. snapdir with allowed shard 0 and escaping symlink shard 1
        write_h5_sig(&snapdir.join("snap_099.0.hdf5"));
        std::os::unix::fs::symlink(&secret_h5, snapdir.join("snap_099.1.hdf5")).unwrap();

        // 2. sibling shard file snap.0.hdf5 next to escaping symlink snap.1.hdf5
        let sib0 = sibling_dir.join("snap.0.hdf5");
        write_h5_sig(&sib0);
        std::os::unix::fs::symlink(&secret_h5, sibling_dir.join("snap.1.hdf5")).unwrap();

        // 3. Athena++ dump with escaping athena_units.json symlink
        let athdf = athena_dir.join("dump.0000.athdf");
        write_h5_sig(&athdf);
        std::os::unix::fs::symlink(&secret_json, athena_dir.join("athena_units.json")).unwrap();

        let canon_allowed = std::fs::canonicalize(&allowed).unwrap();
        let cache_dir = allowed.join("cache");
        std::fs::create_dir_all(&cache_dir).unwrap();
        let roots = vec![canon_allowed];
        let state = AppState::new(allowed.join("ui"), cache_dir.clone());

        for bad_target in [&snapdir, &sib0, &athdf, &athena_dir] {
            let insp_err = inspect_simulation_blocking_with_roots(
                &bad_target.to_string_lossy(),
                &cache_dir,
                &roots,
            )
            .expect_err("escaping shard/sidecar symlink must be rejected by inspect");
            assert!(
                insp_err.contains("outside allowed data roots"),
                "unexpected inspect error for {}: {insp_err}",
                bad_target.display()
            );

            let open_err = open_simulation_blocking_with_roots(
                &state,
                bad_target.to_string_lossy().into_owned(),
                SubvolumeFilter::default(),
                None,
                &roots,
            None,
        )
            .expect_err("escaping shard/sidecar symlink must be rejected by open");
            assert!(
                open_err.contains("outside allowed data roots"),
                "unexpected open error for {}: {open_err}",
                bad_target.display()
            );
        }

        // Also exercise HTTP endpoints with a symlink to /etc/hosts (outside default roots).
        let http_dir = allowed.join("http_snapdir");
        std::fs::create_dir_all(&http_dir).unwrap();
        write_h5_sig(&http_dir.join("snap_001.0.hdf5"));
        std::os::unix::fs::symlink("/etc/hosts", http_dir.join("snap_001.1.hdf5")).unwrap();
        let app = crate::build_router(state);
        for endpoint in ["/api/simulation/inspect", "/api/simulation/open"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(endpoint)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "path": http_dir.to_string_lossy() }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{endpoint}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let j: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            let err = j["error"].as_str().unwrap_or("");
            assert!(
                err.contains("outside allowed data roots"),
                "{endpoint} unexpected error: {err}"
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn multi_shard_inspect_falls_back_when_parttype5_in_shard1_or_num_part_total_missing() {
        let dir = crate::test_temp::unique_test_dir("cgs-multishard-inspect-fallback");
        std::fs::create_dir_all(&dir).unwrap();
        let builder = dir.join("make_shards.py");
        std::fs::write(
            &builder,
            r#"import os, sys
import h5py, numpy as np
root = sys.argv[1]

# Case A: shard 0 has gas only (with NumPart_Total saying 1 BH), shard 1 has PartType5/ProtoStellarStage
case_a = os.path.join(root, "starforge_snapdir")
os.makedirs(case_a, exist_ok=True)
with h5py.File(os.path.join(case_a, "snap_010.0.hdf5"), "w") as f:
    h = f.create_group("Header").attrs
    h["NumFilesPerSnapshot"] = 2
    h["NumPart_ThisFile"] = np.array([4, 0, 0, 0, 0, 0], dtype=np.int32)
    h["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 1], dtype=np.uint32)
    h["BoxSize"] = 10.0
    h["Time"] = 1.0
    h["Redshift"] = 0.0
    pt0 = f.create_group("PartType0")
    pt0.create_dataset("Coordinates", data=np.zeros((4, 3), dtype=np.float32))
    pt0.create_dataset("Density", data=np.ones(4, dtype=np.float32))
    pt0.create_dataset("InternalEnergy", data=np.ones(4, dtype=np.float32))
    pt0.create_dataset("Masses", data=np.ones(4, dtype=np.float32))
    pt0.create_dataset("SmoothingLength", data=np.ones(4, dtype=np.float32))
    pt0.create_dataset("Metallicity", data=np.full(4, 0.0127, dtype=np.float32))

with h5py.File(os.path.join(case_a, "snap_010.1.hdf5"), "w") as f:
    h = f.create_group("Header").attrs
    h["NumFilesPerSnapshot"] = 2
    h["NumPart_ThisFile"] = np.array([0, 0, 0, 0, 0, 1], dtype=np.int32)
    h["NumPart_Total"] = np.array([4, 0, 0, 0, 0, 1], dtype=np.uint32)
    pt5 = f.create_group("PartType5")
    pt5.create_dataset("Coordinates", data=np.zeros((1, 3), dtype=np.float32))
    pt5.create_dataset("BH_Mass", data=np.ones(1, dtype=np.float32))
    pt5.create_dataset("ProtoStellarStage", data=np.array([2], dtype=np.int32))

# Case B: multi-shard without Header/NumPart_Total -> shard 0 has 3 cells, shard 1 has 5 cells
case_b = os.path.join(root, "no_total_snapdir")
os.makedirs(case_b, exist_ok=True)
for idx, n in [(0, 3), (1, 5)]:
    with h5py.File(os.path.join(case_b, f"snap_020.{idx}.hdf5"), "w") as f:
        h = f.create_group("Header").attrs
        h["NumFilesPerSnapshot"] = 2
        h["BoxSize"] = 100.0
        h["Time"] = 1.0
        h["Redshift"] = 0.0
        pt0 = f.create_group("PartType0")
        pt0.create_dataset("Coordinates", data=np.zeros((n, 3), dtype=np.float32))
        pt0.create_dataset("Density", data=np.ones(n, dtype=np.float32))
        pt0.create_dataset("Masses", data=np.ones(n, dtype=np.float32))
"#,
        )
        .unwrap();

        let python = resolve_python_executable();
        let out = std::process::Command::new(&python)
            .arg(&builder)
            .arg(&dir)
            .output();
        match out {
            Ok(o) if o.status.success() => {}
            other => {
                let why = match other {
                    Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                    Err(e) => e.to_string(),
                };
                assert!(
                    std::env::var_os("CGS_REQUIRE_H5").is_none(),
                    "CGS_REQUIRE_H5 is set but h5py fixture failed: {why}"
                );
                eprintln!("skipping multi_shard_inspect test (needs h5py): {why}");
                let _ = std::fs::remove_dir_all(&dir);
                return;
            }
        }

        let cache = dir.join("cache");
        std::fs::create_dir_all(&cache).unwrap();
        let roots = vec![std::fs::canonicalize(&dir).unwrap()];

        let res_a = inspect_simulation_blocking_with_roots(
            &dir.join("starforge_snapdir").to_string_lossy(),
            &cache,
            &roots,
        )
        .expect("inspect starforge_snapdir");
        assert!(
            res_a.bh_fields.iter().any(|f| f == "ProtoStellarStage"),
            "shard-1 PartType5/ProtoStellarStage must be discovered: {:?}",
            res_a.bh_fields
        );
        assert_eq!(res_a.manifest.sim_code, SimCodeKind::GizmoStarforge);

        let res_b = inspect_simulation_blocking_with_roots(
            &dir.join("no_total_snapdir").to_string_lossy(),
            &cache,
            &roots,
        )
        .expect("inspect no_total_snapdir");
        assert_eq!(
            res_b.manifest.part_types.gas, 8,
            "missing NumPart_Total must sum gas counts across all shards (3 + 5 = 8)"
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn real_bridge_inspect_daemon_handles_synthetic_hdf5_and_missing_path() {
        let dir = crate::test_temp::unique_test_dir("cgs-real-inspect-daemon");
        std::fs::create_dir_all(&dir).unwrap();
        let h5_path = dir.join("tng_cutout.hdf5");
        let fixture_script = std::path::Path::new(env!("CARGO_MANIFEST_DIR"))
            .join("../../scripts/tests/hdf5_fixture.py");
        let python = resolve_python_executable();
        let fx_out = std::process::Command::new(&python)
            .arg(&fixture_script)
            .arg(&h5_path)
            .arg("tng")
            .output();
        match fx_out {
            Ok(o) if o.status.success() => {}
            other => {
                let why = match other {
                    Ok(o) => String::from_utf8_lossy(&o.stderr).into_owned(),
                    Err(e) => e.to_string(),
                };
                assert!(
                    std::env::var_os("CGS_REQUIRE_H5").is_none(),
                    "CGS_REQUIRE_H5 is set but hdf5_fixture.py failed: {why}"
                );
                eprintln!("skipping real_bridge_inspect_daemon test (needs h5py): {why}");
                let _ = std::fs::remove_dir_all(&dir);
                return;
            }
        }

        let bridge = locate_hdf5_bridge_script().expect("scripts/hdf5_mmap_bridge.py must exist");
        // Own limiter: the server's two slots are shared with every other test in this binary.
        let limiter = InspectLimiter::default();
        let slot: Mutex<Option<InspectDaemon>> = Mutex::new(None);
        let manifest = run_inspect_via_slot(
            &limiter,
            &slot,
            &bridge,
            &h5_path,
            true,
            Duration::from_secs(60),
            || panic!("real --inspect-daemon should answer without oneshot fallback"),
        )
        .expect("real bridge inspect daemon should inspect synthetic TNG cutout");
        assert_eq!(manifest["gas_count"].as_u64(), Some(64));
        assert_eq!(manifest["sim_code"].as_str(), Some("AREPO/TNG"));
        assert!(slot.lock().unwrap().is_some(), "daemon must remain warm in slot");

        let missing = dir.join("missing.hdf5");
        let err = run_inspect_via_slot(
            &limiter,
            &slot,
            &bridge,
            &missing,
            true,
            Duration::from_secs(60),
            || panic!("application error must not trigger oneshot fallback"),
        )
        .expect_err("missing path must return application error");
        assert!(err.contains("not found"), "unexpected err: {err}");
        assert!(slot.lock().unwrap().is_some(), "daemon must survive application error");

        let _ = std::fs::remove_dir_all(&dir);
    }
}

#[cfg(test)]
mod r4_t4w2_sim_hardening_tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    async fn assert_bad_json(resp: axum::response::Response, label: &str) -> serde_json::Value {
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "{label}");
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).expect("UTF-8 JSON error body");
        let json: serde_json::Value = serde_json::from_str(&text).expect("valid JSON error");
        let obj = json.as_object().expect("JSON error object");
        assert_eq!(obj.len(), 1, "{label}: {json}");
        assert!(json["error"].as_str().is_some_and(|e| !e.is_empty()), "{label}: {json}");
        json
    }

    async fn post_json(
        app: &axum::Router,
        uri: &str,
        body: serde_json::Value,
    ) -> axum::response::Response {
        app.clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri(uri)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap()
    }

    #[tokio::test]
    async fn open_routes_reject_zero_negative_and_oom_preset_bounds() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-r4-t4w2-sim-open");
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let app = crate::build_router(state.clone());

        for body in [
            serde_json::json!({"path": "demo-cgm", "max_cells": 0}),
            serde_json::json!({"path": "demo-cgm", "num_cells": 0}),
            serde_json::json!({"path": "demo-cgm", "radius_kpc": 0.0}),
            serde_json::json!({"path": "demo-cgm", "radius_kpc": -10.0}),
            serde_json::json!({"path": "demo-cgm", "num_cells": 1_000_000_000usize}),
            serde_json::json!({"path": "cgm", "max_cells": 5_000_000usize}),
            serde_json::json!({"path": "demo-icm", "num_cells": 999_999_999_999u64}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/simulation/open", body).await,
                "simulation/open",
            )
            .await;
        }

        for body in [
            serde_json::json!({"path_or_preset": "demo-cgm", "max_cells": 0}),
            serde_json::json!({"path_or_preset": "demo-cgm", "num_cells": 0}),
            serde_json::json!({"path_or_preset": "demo-cgm", "radius_kpc": -5.0}),
            serde_json::json!({"path_or_preset": "demo-cgm", "radius_kpc": 0.0}),
            serde_json::json!({"path_or_preset": "demo-ism", "num_cells": 1_000_000_000usize}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/snapshot/open", body).await,
                "snapshot/open",
            )
            .await;
        }

        // Direct validation covers JSON-unrepresentable NaN / Inf coordinates
        for (filter, bbox, label) in [
            (
                SubvolumeFilter {
                    center_kpc: Some([f64::NAN, 0.0, 0.0]),
                    radius_kpc: None,
                    max_cells: Some(128),
                },
                None,
                "NaN center_kpc",
            ),
            (
                SubvolumeFilter {
                    center_kpc: None,
                    radius_kpc: Some(f64::INFINITY),
                    max_cells: Some(128),
                },
                None,
                "Inf radius_kpc",
            ),
            (
                SubvolumeFilter {
                    center_kpc: None,
                    radius_kpc: None,
                    max_cells: Some(128),
                },
                Some([0.0, 0.0, 0.0, f64::NAN, 10.0, 10.0]),
                "NaN bbox",
            ),
        ] {
            let err = open_simulation_blocking(&state, "demo-cgm".to_string(), filter, bbox, None)
                .expect_err(label);
            assert!(!err.is_empty(), "{label}");
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn survey_and_recenter_reject_overflow_impact_and_truncate_errors() {
        let tmp_dir = crate::test_temp::unique_test_dir("cgs-r4-t4w2-sim-survey");
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let snap = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        state.load_snapshot_blocking(snap, "demo-cgm".into());
        let app = crate::build_router(state);
        let long_tok = "K".repeat(200);

        for body in [
            serde_json::json!({"n_rays": 0}),
            serde_json::json!({"n_rays": 257}),
            serde_json::json!({"n_rays": 4, "b_min_kpc": -1.0}),
            serde_json::json!({"n_rays": 4, "b_max_kpc": -1.0}),
            serde_json::json!({"n_rays": 4, "b_min_kpc": 1e200}),
            serde_json::json!({"n_rays": 4, "b_max_kpc": 1e200}),
            serde_json::json!({"n_rays": 4, "b_min_kpc": 100.0, "b_max_kpc": 10.0}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/simulation/cast-survey", body).await,
                "cast-survey",
            )
            .await;
        }

        for body in [
            serde_json::json!({"num_rays": 0}),
            serde_json::json!({"num_rays": 257}),
            serde_json::json!({"num_rays": 4, "b_min_kpc": -5.0}),
            serde_json::json!({"num_rays": 4, "b_min_kpc": 1e200}),
            serde_json::json!({"num_rays": 4, "b_max_kpc": 1e200}),
            serde_json::json!({"num_rays": 4, "radial_bins": 0}),
            serde_json::json!({"num_rays": 4, "radial_bins": 33}),
            serde_json::json!({"num_rays": 4, "ions": [long_tok]}),
            serde_json::json!({"num_rays": 4, "format": long_tok}),
        ] {
            let err_json = assert_bad_json(
                post_json(&app, "/api/survey/absorber-catalog", body).await,
                "absorber-catalog",
            )
            .await;
            assert!(!err_json["error"].as_str().unwrap().contains(&long_tok));
        }

        for body in [
            serde_json::json!({"radius_kpc": 0.0}),
            serde_json::json!({"radius_kpc": -1.0}),
            serde_json::json!({"radius_kpc": 1.0e6}),
        ] {
            assert_bad_json(
                post_json(&app, "/api/simulation/recenter", body).await,
                "recenter",
            )
            .await;
        }

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn fits_cube_to_gas_snapshot_2d_bounds_cell_count() {
        let make_cube = |nx: usize, ny: usize, nz: usize| FitsCube3D {
            nx,
            ny,
            nz,
            data: vec![1.0_f32; nx * ny * nz],
            vmin: 1.0,
            vmax: 2.0,
            finite_count: nx * ny * nz,
            ctype: ["RA---TAN".into(), "DEC--TAN".into(), "VELO".into()],
            cunit: ["kpc".into(), "kpc".into(), "km/s".into()],
            crval: [0.0, 0.0, 0.0],
            crpix: [1.0, 1.0, 1.0],
            cdelt: [1.0, 1.0, 1.0],
            cd_matrix: [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]],
            unit: "Jy/beam".into(),
            object: "Image2D".into(),
            telescope: String::new(),
            rest_freq_hz: None,
            rest_wav_m: None,
            err_data: None,
            dq_data: None,
            wcs_tab_wave: None,
        };

        for (label, nx, ny, nz) in [
            ("isotropic 2D", 200usize, 200usize, 1usize),
            ("anisotropic 2D", 10_000usize, 2usize, 1usize),
            ("thin 3D", 100usize, 100usize, 2usize),
        ] {
            let cube = make_cube(nx, ny, nz);
            let snap = fits_cube_to_gas_snapshot(&cube, "img", Some(1_000));
            assert!(
                snap.len() <= 1_000,
                "{label} FITS ({nx}x{ny}x{nz}) stride must respect max_cells cap (got {})",
                snap.len()
            );
        }
    }
}
