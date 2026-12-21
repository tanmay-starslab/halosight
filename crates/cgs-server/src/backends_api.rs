//! Phase A1: Scientific Backends & Upstream Dependency Manager API.
//!
//! - `GET  /api/backends/status`: probes the active Python environment (respecting
//!   `CGS_PYTHON` / `VIRTUAL_ENV` / `CONDA_PREFIX` / `python3`) with bounded timeout
//!   via `scripts/cgs_backends_probe.py` and returns environment metadata plus status
//!   for all upstream astrophysics packages and CLI binaries, overlaid with persisted
//!   per-toolkit execution preferences.
//! - `POST /api/backends/mode`: validates and persists per-toolkit execution mode
//!   preferences (`"auto"` | `"upstream"` | `"preview"`) in server config state.

use std::collections::BTreeMap;
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::{Arc, RwLock};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use tokio::sync::{Mutex, Semaphore};

use crate::pyneb_toolkit_api::{run_bounded_command, BoundedCommandError};
use crate::AppState;

/// Embedded copy of `scripts/cgs_backends_probe.py` so packaged desktop releases
/// (e.g. Tauri bundles) and standalone binaries can probe Python backends even
/// when the repository source tree is not present on disk.
const EMBEDDED_PROBE_SCRIPT: &str = include_str!("../../../scripts/cgs_backends_probe.py");
static TMP_FILE_COUNTER: AtomicU64 = AtomicU64::new(1);

/// Backend ids whose upstream package is actually executed by a toolkit endpoint or a workbench
/// worker (`scripts/upstream_*_worker.py`). Every other installed package is detected only, so it
/// must not be reported as the upstream engine. Kept in sync with `docs/TOOLKIT_UPSTREAM_MATRIX.md`
/// by `scripts/tests/test_upstream_toolkit_contracts.py`.
pub const UPSTREAM_EXEC_BACKENDS: &[&str] = &[
    "yt",
    "trident",
    "linetools",
    "voigtfit",
    "rbcodes",
    "msaexp",
    "pianistpy",
    "grizli",
    "ppxf",
    "bagpipes",
    "prospector",
    "dsps",
    "galapy",
    "lenstronomy",
    "phoebe",
    "rebound",
    "cloudy",
    "pyneb",
    "powderday",
    "radmc3d",
    "radex",
    "rockstar",
    "agama",
    "galax",
    "gala",
    "galpy",
    "colossus",
    "halox",
    "halotools",
    "halomod",
    "pyigm",
    "camb-class",
    "cigale",
    "galfit",
    "eazy-sextractor",
    "sep",
    "swift",
    "enzo-grackle",
    "smart",
    "pynbody-tangos",
    "gizmo-fire",
    "arepo-sublink",
    "ramses",
    "emcee",
    "dynesty",
    "astropy",
    "scipy",
];

/// Bounded timeout for running `scripts/cgs_backends_probe.py`.
const PROBE_TIMEOUT: Duration = Duration::from_secs(8);
/// TTL for caching probe results in memory.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Maximum stdout bytes buffered from the probe script (256 KiB).
const PROBE_MAX_STDOUT_BYTES: usize = 256 * 1024;
/// Maximum stderr bytes buffered from the probe script (8 KiB).
const PROBE_MAX_STDERR_BYTES: usize = 8 * 1024;
/// Maximum concurrent probe subprocesses.
const MAX_CONCURRENT_PROBES: usize = 2;
/// Maximum wait for acquiring a probe slot.
const SEMAPHORE_WAIT: Duration = Duration::from_secs(2);

/// All valid package IDs and canonical 46 toolkit slugs accepted by `POST /api/backends/mode`.
pub const KNOWN_BACKEND_IDS: &[&str] = &[
    // 51 package IDs from cgs_backends_probe.py
    "yt",
    "trident",
    "linetools",
    "voigtfit",
    "pyigm",
    "rbcodes",
    "cloudy",
    "vpfit",
    "msaexp",
    "grizli",
    "rascas",
    "pyneb",
    "ppxf",
    "prospector",
    "bagpipes",
    "cigale",
    "dsps",
    "galapy",
    "powderday",
    "skirt",
    "radmc3d",
    "radex",
    "galfit",
    "statmorph",
    "eazy-sextractor",
    "sep",
    "mesa",
    "phoebe",
    "agama",
    "galax",
    "gala",
    "galpy",
    "xspec",
    "lenstronomy",
    "halox",
    "pianistpy",
    "colossus",
    "camb-class",
    "halotools",
    "halomod",
    "rebound",
    "smart",
    "thor",
    "arepo-sublink",
    "athena",
    "enzo-grackle",
    "gizmo-fire",
    "pynbody-tangos",
    "ramses",
    "rockstar",
    "ytree",
    "swift",
    "emcee",
    "dynesty",
    "astropy",
    "scipy",
    // Combined canonical toolkit slugs that map to split package entries
    "trident-yt",
    "galpy-gala",
    "emcee-dynesty",
    "yt-workbench",
];

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum BackendExecutionMode {
    #[default]
    Auto,
    Upstream,
    Preview,
}

impl BackendExecutionMode {
    pub fn parse(raw: &str) -> Option<Self> {
        if raw.chars().any(char::is_control) {
            return None;
        }
        match raw.trim().to_ascii_lowercase().as_str() {
            "auto" => Some(Self::Auto),
            "upstream" => Some(Self::Upstream),
            "preview" => Some(Self::Preview),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Auto => "auto",
            Self::Upstream => "upstream",
            Self::Preview => "preview",
        }
    }
}

fn default_engine_builtin_rust() -> String {
    "builtin_rust".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendPackageStatus {
    pub id: String,
    pub toolkit_id: String,
    pub name: String,
    pub category: String,
    pub kind: String,
    pub import_name: String,
    pub pip_package: String,
    #[serde(default)]
    pub binary_name: Option<String>,
    #[serde(default)]
    pub binary_path: Option<String>,
    pub installed: bool,
    pub version: Option<String>,
    #[serde(default)]
    pub min_version: Option<String>,
    #[serde(default)]
    pub supported_extensions: Vec<String>,
    pub mode: BackendExecutionMode,
    pub effective_mode: String,
    #[serde(default = "default_engine_builtin_rust")]
    pub engine: String,
    /// True when HaloSight can execute this package (see `UPSTREAM_EXEC_BACKENDS`).
    #[serde(default)]
    pub upstream_exec: bool,
    pub install_cmd: String,
    pub upgrade_cmd: String,
    pub mamba_cmd: String,
    /// Managed env group this row was probed in (`envs::group_for_toolkit`), when that env is
    /// installed; `None` means the default interpreter (`python_executable`).
    #[serde(default)]
    pub env_group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BackendsStatusResponse {
    pub ok: bool,
    pub python_version: String,
    pub python_executable: String,
    pub env_type: String,
    pub env_name: Option<String>,
    pub probe_duration_ms: u64,
    #[serde(default)]
    pub probe_cached: bool,
    #[serde(default)]
    pub probe_error: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub probe_warning: Option<String>,
    pub total_packages: usize,
    pub installed_packages: usize,
    pub toolkit_count: usize,
    #[serde(default)]
    pub modes: BTreeMap<String, BackendExecutionMode>,
    pub packages: Vec<BackendPackageStatus>,
}

#[derive(Debug, Deserialize)]
struct ProbeScriptPayload {
    #[serde(default)]
    ok: Option<bool>,
    python_version: String,
    python_executable: String,
    env_type: String,
    env_name: Option<String>,
    probe_duration_ms: u64,
    #[serde(default)]
    #[allow(dead_code)]
    total_packages: usize,
    #[serde(default)]
    #[allow(dead_code)]
    installed_packages: usize,
    toolkit_count: usize,
    packages: Vec<BackendPackageStatus>,
}

#[derive(Debug, Deserialize, Default)]
pub struct BackendsStatusQuery {
    #[serde(default)]
    pub refresh: Option<String>,
    #[serde(default)]
    pub nocache: Option<String>,
}

#[derive(Debug, Deserialize)]
pub struct BackendsModeRequest {
    #[serde(default)]
    pub toolkit: Option<String>,
    #[serde(default)]
    pub id: Option<String>,
    #[serde(default)]
    pub mode: Option<String>,
    #[serde(default)]
    pub modes: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub reset: Option<bool>,
}

#[derive(Debug, Serialize, Deserialize)]
pub struct BackendsModeResponse {
    pub ok: bool,
    pub modes: BTreeMap<String, BackendExecutionMode>,
    pub updated: Vec<String>,
}

#[derive(Debug, Serialize, Deserialize, Default)]
struct PersistedBackendsConfig {
    modes: BTreeMap<String, BackendExecutionMode>,
}

#[derive(Clone)]
pub(crate) struct BackendsProbeCacheEntry {
    pub(crate) captured_at: Instant,
    pub(crate) env_gen: u64,
    pub(crate) envs_snapshot: Vec<(&'static str, String)>,
    pub(crate) response: BackendsStatusResponse,
}

#[derive(Clone, Default)]
pub(crate) struct BackendsProbeCacheInner {
    pub(crate) epoch: u64,
    pub(crate) entry: Option<BackendsProbeCacheEntry>,
}

#[derive(Clone)]
pub struct BackendsState {
    cache_dir: PathBuf,
    config_path: PathBuf,
    modes: Arc<RwLock<BTreeMap<String, BackendExecutionMode>>>,
    persist_lock: Arc<Mutex<()>>,
    /// Last probe, with the managed envs installed at the time (`EnvsManager::installed_envs`
    /// plus `EnvsManager::generation`) and an atomic invalidation epoch, so installing or
    /// removing an env or package is seen at once rather than after the TTL.
    pub(crate) probe_cache: Arc<RwLock<BackendsProbeCacheInner>>,
    semaphore: Arc<Semaphore>,
    /// Held for the whole run of one `POST /api/backends/install` (one pip at a time).
    pub(crate) install_lock: Arc<Mutex<()>>,
}

fn write_atomic_exclusive(target: &Path, prefix: &str, bytes: &[u8]) -> Result<(), std::io::Error> {
    let parent = target.parent().ok_or_else(|| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "Target path has no parent directory",
        )
    })?;
    std::fs::create_dir_all(parent)?;

    let pid = std::process::id();
    for _ in 0..16 {
        let seq = TMP_FILE_COUNTER.fetch_add(1, Ordering::Relaxed);
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .map_or(0, |d| d.as_nanos());
        let tmp_name = format!(".{prefix}.tmp.{pid}.{seq}.{nanos:x}");
        let tmp_path = parent.join(tmp_name);

        let mut opts = std::fs::OpenOptions::new();
        opts.write(true).create_new(true);
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.mode(0o600);
        }

        match opts.open(&tmp_path) {
            Ok(mut file) => {
                if let Err(e) = file.write_all(bytes).and_then(|_| file.flush()) {
                    let _ = std::fs::remove_file(&tmp_path);
                    return Err(e);
                }
                drop(file);
                if let Err(e) = std::fs::rename(&tmp_path, target) {
                    let _ = std::fs::remove_file(&tmp_path);
                    return Err(e);
                }
                return Ok(());
            }
            Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
            Err(e) => return Err(e),
        }
    }
    Err(std::io::Error::new(
        std::io::ErrorKind::AlreadyExists,
        "Exhausted attempts to allocate exclusive temp file",
    ))
}

impl BackendsState {
    pub fn new(cache_dir: impl Into<PathBuf>) -> Self {
        let cache_dir = cache_dir.into();
        let config_path = cache_dir.join("backends_modes.json");
        let loaded_modes = load_persisted_modes(&config_path);
        Self {
            cache_dir,
            config_path,
            modes: Arc::new(RwLock::new(loaded_modes)),
            persist_lock: Arc::new(Mutex::new(())),
            probe_cache: Arc::new(RwLock::new(BackendsProbeCacheInner::default())),
            semaphore: Arc::new(Semaphore::new(MAX_CONCURRENT_PROBES)),
            install_lock: Arc::new(Mutex::new(())),
        }
    }

    pub(crate) fn probe_cache_epoch(&self) -> u64 {
        self.probe_cache.read().map(|g| g.epoch).unwrap_or(0)
    }

    /// Return a cached probe response when unexpired and matching the current env snapshot.
    pub(crate) fn get_cached_probe(
        &self,
        env_gen: u64,
        envs_now: &[(&'static str, String)],
    ) -> Option<BackendsStatusResponse> {
        let guard = self.probe_cache.read().ok()?;
        let entry = guard.entry.as_ref()?;
        if entry.captured_at.elapsed() < PROBE_CACHE_TTL
            && entry.env_gen == env_gen
            && entry.envs_snapshot == envs_now
        {
            Some(entry.response.clone())
        } else {
            None
        }
    }

    /// Clear the in-memory backend probe cache and bump its epoch atomically so in-flight
    /// probes started before this invalidation cannot repopulate stale entries.
    pub fn invalidate_probe_cache(&self) {
        if let Ok(mut guard) = self.probe_cache.write() {
            guard.epoch = guard.epoch.wrapping_add(1);
            guard.entry = None;
        }
    }

    #[doc(hidden)]
    pub fn seed_offline_probe_cache(&self, envs: &crate::envs::EnvsManager) {
        let mut status = fallback_status("python3", String::new());
        status.probe_error = None;
        if let Ok(mut guard) = self.probe_cache.write() {
            guard.epoch = guard.epoch.wrapping_add(1);
            guard.entry = Some(BackendsProbeCacheEntry {
                captured_at: Instant::now(),
                env_gen: envs.generation(),
                envs_snapshot: envs.installed_envs(),
                response: status,
            });
        }
    }

    pub fn snapshot_modes(&self) -> BTreeMap<String, BackendExecutionMode> {
        self.modes
            .read()
            .map(|guard| guard.clone())
            .unwrap_or_default()
    }

    /// Returns the persisted execution mode preference for a package or toolkit ID
    /// (defaults to `BackendExecutionMode::Auto` when unset).
    pub fn mode_for(&self, id: &str) -> BackendExecutionMode {
        let key = canonical_mode_key(id);
        self.modes
            .read()
            .ok()
            .and_then(|guard| guard.get(&key).copied())
            .unwrap_or(BackendExecutionMode::Auto)
    }

    fn persist_modes(&self, snapshot: &BTreeMap<String, BackendExecutionMode>) -> Result<(), String> {
        let cfg = PersistedBackendsConfig {
            modes: snapshot.clone(),
        };
        let payload = serde_json::to_vec_pretty(&cfg)
            .map_err(|e| format!("Failed to serialize backend modes: {e}"))?;
        write_atomic_exclusive(&self.config_path, "backends_modes.json", &payload).map_err(|e| {
            tracing::warn!("Failed to persist backend modes to {:?}: {e}", self.config_path);
            "Failed to persist backend execution mode preferences".to_string()
        })
    }
}

fn canonical_mode_key(id: &str) -> String {
    let normalized = id.trim().to_ascii_lowercase();
    match normalized.as_str() {
        "yt-workbench" => "yt".to_string(),
        _ => normalized,
    }
}

fn load_persisted_modes(path: &Path) -> BTreeMap<String, BackendExecutionMode> {
    let Ok(bytes) = std::fs::read(path) else {
        return BTreeMap::new();
    };
    let Ok(cfg) = serde_json::from_slice::<PersistedBackendsConfig>(&bytes) else {
        return BTreeMap::new();
    };
    cfg.modes
        .into_iter()
        .filter(|(k, v)| is_known_backend_id(k) && *v != BackendExecutionMode::Auto)
        .map(|(k, v)| (canonical_mode_key(&k), v))
        .collect()
}

pub fn is_known_backend_id(id: &str) -> bool {
    if id.chars().any(char::is_control) {
        return false;
    }
    let normalized = id.trim().to_ascii_lowercase();
    KNOWN_BACKEND_IDS.contains(&normalized.as_str())
}

/// Pure helper for resolving the active Python executable from environment variables.
/// Precedence: `CGS_PYTHON` -> `CGS_PYTHON_ENV` -> `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `"python3"`.
pub fn resolve_python_from_env_full(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> String {
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        return py.to_string();
    }
    for env_root in [cgs_python_env, virtual_env, conda_prefix]
        .into_iter()
        .flatten()
    {
        let trimmed = env_root.trim();
        if trimmed.is_empty() {
            continue;
        }
        let base = Path::new(trimmed);
        if base.is_file() {
            return base.to_string_lossy().into_owned();
        }
        for parts in [["bin", "python3"], ["bin", "python"], ["Scripts", "python.exe"]] {
            let candidate = base.join(parts[0]).join(parts[1]);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "python3".to_string()
}

/// Pure helper for resolving the active Python executable from environment variables.
pub fn resolve_python_from_env(
    cgs_python: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> String {
    resolve_python_from_env_full(cgs_python, None, virtual_env, conda_prefix)
}

pub fn resolve_python_executable_with_source() -> (String, bool) {
    let cgs_py = std::env::var("CGS_PYTHON").ok();
    let explicit_cgs = cgs_py.as_deref().map(str::trim).is_some_and(|s| !s.is_empty());
    let cgs_py_env = std::env::var("CGS_PYTHON_ENV").ok();
    let venv = std::env::var("VIRTUAL_ENV").ok();
    let conda = std::env::var("CONDA_PREFIX").ok();
    let exe = resolve_python_from_env_full(
        cgs_py.as_deref(),
        cgs_py_env.as_deref(),
        venv.as_deref(),
        conda.as_deref(),
    );
    (exe, explicit_cgs)
}

pub fn resolve_python_executable() -> String {
    resolve_python_executable_with_source().0
}

fn materialize_embedded_probe(cache_dir: &Path) -> Option<PathBuf> {
    if std::fs::create_dir_all(cache_dir).is_err() {
        return None;
    }
    let target = cache_dir.join("cgs_backends_probe.py");
    if let Ok(existing) = std::fs::read_to_string(&target) {
        if existing == EMBEDDED_PROBE_SCRIPT {
            return Some(target);
        }
    }
    write_atomic_exclusive(&target, "cgs_backends_probe.py", EMBEDDED_PROBE_SCRIPT.as_bytes())
        .ok()?;
    Some(target)
}

fn locate_probe_script(cache_dir: &Path) -> Option<PathBuf> {
    if let Ok(explicit) = std::env::var("CGS_BACKENDS_PROBE") {
        let p = PathBuf::from(explicit.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("cgs_backends_probe.py");
    if let Some(found) = candidates.into_iter().find(|p| p.is_file()) {
        return Some(found);
    }
    materialize_embedded_probe(cache_dir)
}

fn compute_effective_mode(mode: BackendExecutionMode, installed: bool) -> &'static str {
    match mode {
        BackendExecutionMode::Preview => "preview",
        BackendExecutionMode::Upstream | BackendExecutionMode::Auto => {
            if installed {
                "upstream"
            } else {
                "preview"
            }
        }
    }
}

fn compute_effective_engine(effective_mode: &str) -> &'static str {
    if effective_mode == "upstream" {
        "upstream"
    } else {
        "builtin_rust"
    }
}

fn canonical_import_name(id: &str) -> &'static str {
    match id {
        "voigtfit" => "VoigtFit",
        "prospector" => "prospect",
        "cigale" => "pcigale",
        "skirt" => "pts",
        "radmc3d" => "radmc3dPy",
        "radex" => "pythonradex",
        "eazy-sextractor" => "eazy",
        "mesa" => "mesa_reader",
        "camb-class" => "camb",
        "arepo-sublink" => "illustris_python",
        "athena" => "athena_read",
        "enzo-grackle" => "gracklepy",
        "gizmo-fire" => "gizmo_analysis",
        "pynbody-tangos" => "pynbody",
        "ramses" => "osyris",
        "swift" => "swiftsimio",
        _ => "",
    }
}

fn canonical_pip_package(id: &str) -> &'static str {
    match id {
        "voigtfit" => "VoigtFit",
        "pyneb" => "PyNeb",
        "prospector" => "astro-prospector",
        "cigale" => "pcigale",
        "galapy" => "galapy-fit",
        "skirt" => "skirt-pts",
        "radmc3d" => "radmc3dPy",
        "radex" => "pythonradex",
        "eazy-sextractor" => "eazy",
        "mesa" => "mesa_reader",
        "xspec" => "pyxspec",
        "camb-class" => "camb",
        "arepo-sublink" => "illustris_python",
        "athena" => "athena-read",
        "enzo-grackle" => "gracklepy",
        "gizmo-fire" => "gizmo_analysis",
        "pynbody-tangos" => "pynbody",
        "ramses" => "osyris",
        "swift" => "swiftsimio",
        _ => "",
    }
}

fn apply_modes_overlay(
    mut response: BackendsStatusResponse,
    modes: &BTreeMap<String, BackendExecutionMode>,
) -> BackendsStatusResponse {
    for pkg in &mut response.packages {
        let resolved_mode = modes
            .get(&pkg.id)
            .or_else(|| {
                if pkg.id == "yt" {
                    modes.get("yt-workbench")
                } else {
                    None
                }
            })
            .or_else(|| modes.get(&pkg.toolkit_id))
            .copied()
            .unwrap_or(BackendExecutionMode::Auto);
        pkg.mode = resolved_mode;
        pkg.upstream_exec = UPSTREAM_EXEC_BACKENDS.contains(&pkg.id.as_str());
        let effective = compute_effective_mode(resolved_mode, pkg.installed && pkg.upstream_exec);
        pkg.effective_mode = effective.to_string();
        pkg.engine = compute_effective_engine(effective).to_string();
    }
    response.modes = modes.clone();
    response
}

fn describe_io_error(err: &std::io::Error) -> &'static str {
    match err.kind() {
        std::io::ErrorKind::NotFound => "executable or file not found",
        std::io::ErrorKind::PermissionDenied => "permission denied",
        std::io::ErrorKind::TimedOut => "operation timed out",
        std::io::ErrorKind::Interrupted => "operation interrupted",
        std::io::ErrorKind::BrokenPipe => "broken pipe",
        std::io::ErrorKind::UnexpectedEof => "unexpected end of output",
        std::io::ErrorKind::InvalidInput => "invalid input",
        std::io::ErrorKind::InvalidData => "invalid data",
        std::io::ErrorKind::OutOfMemory => "out of memory",
        _ => "I/O operation failed",
    }
}

fn sanitize_executable_label(raw: &str) -> String {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        "python3".to_string()
    } else {
        crate::security::sanitized_path_label(Path::new(trimmed))
    }
}

#[cfg(test)]
pub(crate) fn fallback_status_for_test(
    py_bin: &str,
    probe_error: Option<String>,
) -> BackendsStatusResponse {
    let mut status = fallback_status(py_bin, probe_error.unwrap_or_default());
    if status.probe_error.as_deref() == Some("") {
        status.probe_error = None;
    }
    status
}

fn fallback_status(py_bin: &str, err_msg: String) -> BackendsStatusResponse {
    let default_exts: Vec<String> = vec![
        ".fits".to_string(),
        ".hdf5".to_string(),
        ".h5".to_string(),
        ".dat".to_string(),
        ".csv".to_string(),
    ];
    let packages: Vec<BackendPackageStatus> = KNOWN_BACKEND_IDS
        .iter()
        .filter(|id| !matches!(**id, "trident-yt" | "galpy-gala" | "emcee-dynesty" | "yt-workbench"))
        .map(|id| {
            let import_override = canonical_import_name(id);
            let pip_override = canonical_pip_package(id);
            let import_name = if import_override.is_empty() {
                (*id).to_string()
            } else {
                import_override.to_string()
            };
            let pip_package = if pip_override.is_empty() {
                (*id).to_string()
            } else {
                pip_override.to_string()
            };
            let is_binary = matches!(
                *id,
                "cloudy"
                    | "vpfit"
                    | "skirt"
                    | "radmc3d"
                    | "galfit"
                    | "xspec"
                    | "rockstar"
                    | "rascas"
                    | "thor"
            );
            let binary_name = if is_binary { Some((*id).to_string()) } else { None };
            let resolved_pip = if *id == "cloudy" { String::new() } else { pip_package.clone() };
            let (install_cmd, upgrade_cmd, mamba_cmd) = match *id {
                "cloudy" => (
                    "mamba install -c conda-forge cloudy".to_string(),
                    "mamba update -c conda-forge cloudy".to_string(),
                    "mamba install -c conda-forge cloudy".to_string(),
                ),
                "rockstar" => (
                    "mamba install -c conda-forge rockstar".to_string(),
                    "mamba update -c conda-forge rockstar".to_string(),
                    "mamba install -c conda-forge rockstar".to_string(),
                ),
                "vpfit" => (
                    "No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)".to_string(),
                    "No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)".to_string(),
                    "No conda/pip package: build VPFIT v12+ from source (https://people.ast.cam.ac.uk/~rfc/vpfit.html)".to_string(),
                ),
                "powderday" => (
                    "pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion"
                        .to_string(),
                    "pip install --upgrade git+https://github.com/dnarayanan/powderday.git fsps hyperion"
                        .to_string(),
                    "pip install git+https://github.com/dnarayanan/powderday.git fsps hyperion"
                        .to_string(),
                ),
                "skirt" => (
                    "mamba install -c conda-forge skirt".to_string(),
                    "mamba update -c conda-forge skirt".to_string(),
                    "mamba install -c conda-forge skirt".to_string(),
                ),
                "radmc3d" => (
                    "mamba install -c conda-forge radmc3d".to_string(),
                    "mamba update -c conda-forge radmc3d".to_string(),
                    "mamba install -c conda-forge radmc3d".to_string(),
                ),
                "rascas" => (
                    "No pip package: build RASCAS from source".to_string(),
                    "No pip package: build RASCAS from source".to_string(),
                    "No pip package: build RASCAS from source".to_string(),
                ),
                "athena" => (
                    "No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena".to_string(),
                    "No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena".to_string(),
                    "No pip package: copy vis/python/athena_read.py from https://github.com/PrincetonUniversity/athena".to_string(),
                ),
                "xspec" => (
                    "mamba install -c conda-forge heasoft".to_string(),
                    "mamba update -c conda-forge heasoft".to_string(),
                    "mamba install -c conda-forge heasoft".to_string(),
                ),
                "halotools" | "halomod" => (
                    "pip install halotools halomod".to_string(),
                    "pip install --upgrade halotools halomod".to_string(),
                    format!("mamba install -c conda-forge {pip_package}"),
                ),
                "thor" => (
                    "No pip package: build THOR from source (https://github.com/cbyrohl/thor)"
                        .to_string(),
                    "No pip package: build THOR from source (https://github.com/cbyrohl/thor)"
                        .to_string(),
                    "No pip package: build THOR from source (https://github.com/cbyrohl/thor)"
                        .to_string(),
                ),
                "smart" => (
                    "No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI)".to_string(),
                    "No pip package: update SMART from https://github.com/ch-var/SMART".to_string(),
                    "No pip package: install SMART from https://github.com/ch-var/SMART".to_string(),
                ),
                _ if is_binary => (
                    format!("mamba install -c conda-forge {pip_package}"),
                    format!("mamba update -c conda-forge {pip_package}"),
                    format!("mamba install -c conda-forge {pip_package}"),
                ),
                _ => (
                    format!("pip install {pip_package}"),
                    format!("pip install --upgrade {pip_package}"),
                    format!("mamba install -c conda-forge {pip_package}"),
                ),
            };
            BackendPackageStatus {
                id: (*id).to_string(),
                toolkit_id: match *id {
                    "yt" | "trident" => "trident-yt".to_string(),
                    "gala" | "galpy" => "galpy-gala".to_string(),
                    "emcee" | "dynesty" => "emcee-dynesty".to_string(),
                    "halomod" => "halotools".to_string(),
                    "ytree" => "rockstar".to_string(),
                    "radmc3d" => "skirt".to_string(),
                    "astropy" | "scipy" => "core".to_string(),
                    other => other.to_string(),
                },
                name: (*id).to_string(),
                category: "Astrophysics".to_string(),
                kind: if is_binary {
                    "binary".to_string()
                } else {
                    "python".to_string()
                },
                import_name,
                pip_package: resolved_pip,
                binary_name,
                binary_path: None,
                installed: false,
                version: None,
                min_version: Some("0.1.0".to_string()),
                supported_extensions: default_exts.clone(),
                mode: BackendExecutionMode::Auto,
                effective_mode: "preview".to_string(),
                engine: "builtin_rust".to_string(),
                upstream_exec: false,
                install_cmd,
                upgrade_cmd,
                mamba_cmd,
                env_group: None,
            }
        })
        .collect();
    let total = packages.len();
    BackendsStatusResponse {
        ok: true,
        python_version: "unknown".to_string(),
        python_executable: sanitize_executable_label(py_bin),
        env_type: "system".to_string(),
        env_name: None,
        probe_duration_ms: 0,
        probe_cached: false,
        probe_error: Some(err_msg),
        probe_warning: None,
        total_packages: total,
        installed_packages: 0,
        toolkit_count: 46,
        modes: BTreeMap::new(),
        packages,
    }
}

/// Env group a catalog row is probed in, matching `envs::group_for_toolkit`.
fn package_group(p: &BackendPackageStatus) -> Option<&'static str> {
    crate::envs::group_for_toolkit(&p.import_name)
        .or_else(|| crate::envs::group_for_toolkit(&p.id))
}

/// Replace `installed`/`version` of the rows in `group` with that group interpreter's probe.
/// If the group probe failed, the rows read "not installed" rather than keep the default
/// interpreter's answer, since runs of those toolkits use the group env.
fn apply_group_probe(
    packages: &mut [BackendPackageStatus],
    group: &str,
    probed: &Result<Vec<BackendPackageStatus>, String>,
) {
    for pkg in packages
        .iter_mut()
        .filter(|p| package_group(p) == Some(group))
    {
        let fresh = probed
            .as_ref()
            .ok()
            .and_then(|v| v.iter().find(|q| q.id == pkg.id));
        pkg.installed = fresh.is_some_and(|q| q.installed);
        pkg.version = fresh.and_then(|q| q.version.clone());
        pkg.env_group = Some(group.to_string());
    }
}

fn parse_probe_payload(stdout: &[u8]) -> Result<ProbeScriptPayload, String> {
    if stdout.iter().all(|b| b.is_ascii_whitespace()) {
        return Err("Backend probe returned empty output.".to_string());
    }
    let parsed: ProbeScriptPayload = serde_json::from_slice(stdout)
        .map_err(|err| format!("Failed to parse backend probe JSON: {err}"))?;
    if parsed.ok == Some(false) {
        return Err("Backend probe reported ok=false.".to_string());
    }
    if parsed.packages.is_empty() {
        return Err("Backend probe returned an empty package catalog.".to_string());
    }
    if parsed.packages.iter().any(|p| p.id.trim().is_empty()) {
        return Err("Backend probe returned a package entry with an empty id.".to_string());
    }
    Ok(parsed)
}

fn sanitize_stderr_preview(stderr: &[u8], max_chars: usize) -> String {
    let text = String::from_utf8_lossy(stderr);
    let mut out = String::new();
    let mut chars = text
        .trim()
        .chars()
        .map(|c| if c.is_control() { ' ' } else { c });
    for c in chars.by_ref().take(max_chars) {
        out.push(c);
    }
    if chars.next().is_some() {
        out.push_str("...");
    }
    out.trim().to_string()
}

fn finalize_probe_output(
    py_bin: &str,
    explicit_cgs_python: bool,
    result: Result<crate::pyneb_toolkit_api::BoundedCommandOutput, BoundedCommandError>,
) -> (BackendsStatusResponse, bool) {
    match result {
        Ok(out) if out.status.success() && !out.stdout_truncated => {
            match parse_probe_payload(&out.stdout) {
                Ok(mut parsed) => {
                    for pkg in &mut parsed.packages {
                        if let Some(raw_bin) = pkg.binary_path.as_deref() {
                            pkg.binary_path = Some(sanitize_executable_label(raw_bin));
                        }
                        // `env_group` is authoritative only when set by Rust's `overlay_group_envs`.
                        pkg.env_group = None;
                    }
                    let total_packages = parsed.packages.len();
                    let installed_packages = parsed.packages.iter().filter(|p| p.installed).count();
                    let mut resp = BackendsStatusResponse {
                        ok: true,
                        python_version: parsed.python_version,
                        python_executable: sanitize_executable_label(&parsed.python_executable),
                        env_type: parsed.env_type,
                        env_name: parsed.env_name,
                        probe_duration_ms: parsed.probe_duration_ms,
                        probe_cached: false,
                        probe_error: None,
                        probe_warning: None,
                        total_packages,
                        installed_packages,
                        toolkit_count: parsed.toolkit_count,
                        modes: BTreeMap::new(),
                        packages: parsed.packages,
                    };
                    let py_source = if explicit_cgs_python {
                        crate::envs::HostPythonSource::ExplicitCgsPython
                    } else if resp.env_type != "system" {
                        crate::envs::HostPythonSource::Environment
                    } else {
                        crate::envs::HostPythonSource::Fallback
                    };
                    if let Err(diag) = crate::envs::validate_host_python_version_for_source(
                        &resp.python_executable,
                        &resp.python_version,
                        py_source,
                    ) {
                        resp.probe_warning = Some(diag);
                    }
                    (resp, true)
                }
                Err(err) => (fallback_status(py_bin, err), false),
            }
        }
        Ok(out) if out.stdout_truncated => (
            fallback_status(
                py_bin,
                "Backend probe output exceeded maximum buffer size.".to_string(),
            ),
            false,
        ),
        Ok(out) => {
            let stderr_preview = sanitize_stderr_preview(&out.stderr, 200);
            let msg = if stderr_preview.is_empty() {
                format!("Backend probe exited with status {}", out.status)
            } else {
                format!("Backend probe failed: {stderr_preview}")
            };
            (fallback_status(py_bin, msg), false)
        }
        Err(BoundedCommandError::Timeout) => (
            fallback_status(
                py_bin,
                format!("Backend probe timed out after {}s.", PROBE_TIMEOUT.as_secs()),
            ),
            false,
        ),
        Err(BoundedCommandError::Spawn(err)) => {
            let py_label = sanitize_executable_label(py_bin);
            (
                fallback_status(
                    &py_label,
                    format!(
                        "Failed to launch Python interpreter ({py_label}): {}",
                        describe_io_error(&err)
                    ),
                ),
                false,
            )
        }
        Err(BoundedCommandError::Io(err)) => {
            let py_label = sanitize_executable_label(py_bin);
            (
                fallback_status(
                    &py_label,
                    format!("Backend probe I/O error: {}", describe_io_error(&err)),
                ),
                false,
            )
        }
    }
}

/// Probe once per installed managed env (only groups that own catalog rows) and overlay the
/// rows of that group, so the status describes the interpreter a run will actually use.
/// shortcut: re-probes each installed group on every uncached refresh (TTL cache), not cached
/// per lock hash; key the cache by lock hash if group probes get slow.
async fn overlay_group_envs(
    script: &str,
    envs: &crate::envs::EnvsManager,
    resp: &mut BackendsStatusResponse,
) {
    let mut groups: Vec<&'static str> = resp.packages.iter().filter_map(package_group).collect();
    groups.sort_unstable();
    groups.dedup();
    for group in groups {
        let Some(py) = envs.managed_python_for_group(group) else {
            continue;
        };
        let py = py.to_string_lossy().into_owned();
        let probed = match run_bounded_command(
            &py,
            &["-I", script], // isolated: the env's own packages only
            PROBE_TIMEOUT,
            PROBE_MAX_STDOUT_BYTES,
            PROBE_MAX_STDERR_BYTES,
        )
        .await
        {
            Ok(out) if out.stdout_truncated => {
                Err("output exceeded maximum buffer size".to_string())
            }
            Ok(out) if out.status.success() => {
                parse_probe_payload(&out.stdout).map(|p| p.packages)
            }
            Ok(out) => Err(format!("exited with {}", out.status)),
            Err(_) => Err("could not run or timed out".to_string()),
        };
        if let Err(e) = &probed {
            tracing::warn!("Backend probe in managed env {group:?} failed: {e}");
        }
        apply_group_probe(&mut resp.packages, group, &probed);
    }
    resp.installed_packages = resp.packages.iter().filter(|p| p.installed).count();
}

pub(crate) async fn run_probe_uncached(
    backends: &BackendsState,
    envs: &crate::envs::EnvsManager,
) -> (BackendsStatusResponse, bool) {
    let cache_dir = backends.cache_dir.clone();
    let prep = tokio::task::spawn_blocking(move || {
        let (py_bin, explicit_cgs_python) = resolve_python_executable_with_source();
        let script_path = locate_probe_script(&cache_dir);
        (py_bin, explicit_cgs_python, script_path)
    })
    .await;
    let (py_bin, explicit_cgs_python, script_path_opt) = match prep {
        Ok(v) => v,
        Err(_) => {
            return (
                fallback_status(
                    "python3",
                    "Backend probe preparation worker failed.".to_string(),
                ),
                false,
            );
        }
    };
    let Some(script_path) = script_path_opt else {
        return (
            fallback_status(
                &py_bin,
                "Could not locate or materialize scripts/cgs_backends_probe.py".to_string(),
            ),
            false,
        );
    };

    let _permit = match tokio::time::timeout(SEMAPHORE_WAIT, backends.semaphore.acquire()).await {
        Ok(Ok(permit)) => permit,
        _ => {
            return (
                fallback_status(
                    &py_bin,
                    "Backend probe worker pool is busy; try refreshing again.".to_string(),
                ),
                false,
            );
        }
    };

    let script_arg = script_path.to_string_lossy().into_owned();
    let args = [script_arg.as_str()];
    let out = run_bounded_command(
        &py_bin,
        &args,
        PROBE_TIMEOUT,
        PROBE_MAX_STDOUT_BYTES,
        PROBE_MAX_STDERR_BYTES,
    )
    .await;
    let (mut resp, cacheable) = finalize_probe_output(&py_bin, explicit_cgs_python, out);
    if cacheable {
        overlay_group_envs(&script_arg, envs, &mut resp).await;
    }
    (resp, cacheable)
}

const BACKENDS_STATUS_CACHE_CONTROL: &str = "private, no-cache";

fn compute_backends_status_etag(payload: &BackendsStatusResponse) -> String {
    let mut canonical = payload.clone();
    canonical.probe_cached = false;
    canonical.probe_duration_ms = 0;
    let raw = serde_json::to_vec(&canonical).unwrap_or_default();
    crate::compute_weak_sha256_etag(&raw)
}

fn backends_status_response_with_etag(
    req_headers: &HeaderMap,
    payload: BackendsStatusResponse,
    cache_status: &'static str,
) -> Response {
    let etag = compute_backends_status_etag(&payload);
    if crate::if_none_match_matches(req_headers, &etag) {
        return crate::not_modified_response(&etag, BACKENDS_STATUS_CACHE_CONTROL);
    }
    let mut http_resp = Json(payload).into_response();
    let headers = http_resp.headers_mut();
    headers.insert(
        crate::status_cache::X_CGS_CACHE_HEADER,
        HeaderValue::from_static(cache_status),
    );
    headers.insert(
        header::CACHE_CONTROL,
        HeaderValue::from_static(BACKENDS_STATUS_CACHE_CONTROL),
    );
    if let Ok(val) = HeaderValue::from_str(&etag) {
        headers.insert(header::ETAG, val);
    }
    http_resp
}

/// `GET /api/backends/status`
pub async fn backends_status_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(query): Query<BackendsStatusQuery>,
) -> Response {
    let force_refresh = crate::status_cache::is_truthy_query_option(query.refresh.as_deref())
        || crate::status_cache::is_truthy_query_option(query.nocache.as_deref());
    let modes = state.backends.snapshot_modes();

    let cache_epoch = state.backends.probe_cache_epoch();
    let env_gen = state.envs.generation();
    let envs_now = state.envs.installed_envs();
    if !force_refresh {
        if let Some(mut resp) = state.backends.get_cached_probe(env_gen, &envs_now) {
            resp.probe_cached = true;
            return backends_status_response_with_etag(
                &req_headers,
                apply_modes_overlay(resp, &modes),
                "HIT",
            );
        }
    }

    let (fresh, cacheable) = run_probe_uncached(&state.backends, &state.envs).await;
    if cacheable && state.envs.generation() == env_gen {
        if let Ok(mut guard) = state.backends.probe_cache.write() {
            if guard.epoch == cache_epoch {
                guard.entry = Some(BackendsProbeCacheEntry {
                    captured_at: Instant::now(),
                    env_gen,
                    envs_snapshot: envs_now,
                    response: fresh.clone(),
                });
            }
        }
    }
    let latest_modes = state.backends.snapshot_modes();
    backends_status_response_with_etag(
        &req_headers,
        apply_modes_overlay(fresh, &latest_modes),
        "MISS",
    )
}

/// `POST /api/backends/mode`
pub async fn backends_mode_handler(
    State(state): State<AppState>,
    Json(req): Json<BackendsModeRequest>,
) -> Response {
    if req.reset.unwrap_or(false) {
        let _persist_guard = state.backends.persist_lock.lock().await;
        let next_modes: BTreeMap<String, BackendExecutionMode> = BTreeMap::new();
        let backends_for_io = state.backends.clone();
        let snapshot_for_io = next_modes.clone();
        let persist_res =
            tokio::task::spawn_blocking(move || backends_for_io.persist_modes(&snapshot_for_io))
                .await;
        match persist_res {
            Ok(Ok(())) => {}
            Ok(Err(err)) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "ok": false, "error": err })),
                )
                    .into_response();
            }
            Err(_) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "ok": false, "error": "Backend persistence worker failed" })),
                )
                    .into_response();
            }
        }
        let Ok(mut guard) = state.backends.modes.write() else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": "Backend state lock poisoned" })),
            )
                .into_response();
        };
        *guard = next_modes.clone();
        return (
            StatusCode::OK,
            Json(BackendsModeResponse {
                ok: true,
                modes: next_modes,
                updated: Vec::new(),
            }),
        )
            .into_response();
    }

    let mut pending: Vec<(String, BackendExecutionMode)> = Vec::new();

    if let Some(bulk) = req.modes {
        if bulk.len() > 128 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "ok": false, "error": "Too many backend mode entries (max 128)" })),
            )
                .into_response();
        }
        for (raw_id, raw_mode) in bulk {
            if !is_known_backend_id(&raw_id) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": format!(
                            "Unknown backend/toolkit id: '{}'",
                            crate::api_helpers::truncate_error_value(&raw_id, 64)
                        )
                    })),
                )
                    .into_response();
            }
            let id = raw_id.trim().to_ascii_lowercase();
            let Some(mode) = BackendExecutionMode::parse(&raw_mode) else {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": format!(
                            "Invalid mode '{}'; expected 'auto', 'upstream', or 'preview'",
                            crate::api_helpers::truncate_error_value(&raw_mode, 64)
                        )
                    })),
                )
                    .into_response();
            };
            pending.push((canonical_mode_key(&id), mode));
        }
    }

    let selected_id = match (req.toolkit, req.id) {
        (Some(toolkit), Some(id)) => {
            if !is_known_backend_id(&toolkit) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": format!(
                            "Unknown backend/toolkit id: '{}'",
                            crate::api_helpers::truncate_error_value(&toolkit, 64)
                        )
                    })),
                )
                    .into_response();
            }
            if !is_known_backend_id(&id) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": format!(
                            "Unknown backend/toolkit id: '{}'",
                            crate::api_helpers::truncate_error_value(&id, 64)
                        )
                    })),
                )
                    .into_response();
            }
            if canonical_mode_key(&toolkit) != canonical_mode_key(&id) {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "ok": false,
                        "error": "Conflicting 'toolkit' and 'id' fields"
                    })),
                )
                    .into_response();
            }
            Some(toolkit)
        }
        (Some(toolkit), None) => Some(toolkit),
        (None, Some(id)) => Some(id),
        (None, None) => None,
    };

    if let Some(raw_id) = selected_id {
        if !is_known_backend_id(&raw_id) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!(
                        "Unknown backend/toolkit id: '{}'",
                        crate::api_helpers::truncate_error_value(&raw_id, 64)
                    )
                })),
            )
                .into_response();
        }
        let id = raw_id.trim().to_ascii_lowercase();
        let Some(raw_mode) = req.mode.as_deref() else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "error": "Missing 'mode' field; expected 'auto', 'upstream', or 'preview'"
                })),
            )
                .into_response();
        };
        let Some(mode) = BackendExecutionMode::parse(raw_mode) else {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "error": format!(
                        "Invalid mode '{}'; expected 'auto', 'upstream', or 'preview'",
                        crate::api_helpers::truncate_error_value(raw_mode, 64)
                    )
                })),
            )
                .into_response();
        };
        pending.push((canonical_mode_key(&id), mode));
    }

    if pending.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "error": "Provide 'toolkit' + 'mode', 'modes', or 'reset': true"
            })),
        )
            .into_response();
    }

    let mut updated = Vec::with_capacity(pending.len());
    let _persist_guard = state.backends.persist_lock.lock().await;
    let mut next_modes = {
        let Ok(guard) = state.backends.modes.read() else {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": "Backend state lock poisoned" })),
            )
                .into_response();
        };
        guard.clone()
    };
    for (id, mode) in pending {
        if mode == BackendExecutionMode::Auto {
            next_modes.remove(&id);
        } else {
            next_modes.insert(id.clone(), mode);
        }
        updated.push(id);
    }

    let backends_for_io = state.backends.clone();
    let snapshot_for_io = next_modes.clone();
    let persist_res =
        tokio::task::spawn_blocking(move || backends_for_io.persist_modes(&snapshot_for_io)).await;
    match persist_res {
        Ok(Ok(())) => {}
        Ok(Err(err)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": err })),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "ok": false, "error": "Backend persistence worker failed" })),
            )
                .into_response();
        }
    }

    let Ok(mut guard) = state.backends.modes.write() else {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "ok": false, "error": "Backend state lock poisoned" })),
        )
            .into_response();
    };
    *guard = next_modes.clone();

    (
        StatusCode::OK,
        Json(BackendsModeResponse {
            ok: true,
            modes: next_modes,
            updated,
        }),
    )
        .into_response()
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    #[test]
    fn group_probe_replaces_only_the_rows_that_run_in_that_env() {
        let mut rows = fallback_status("python3", "x".into()).packages;
        for r in rows.iter_mut() {
            r.installed = true; // the server's interpreter has everything
        }
        let mut probed = fallback_status("python3", "x".into()).packages;
        let lt = probed.iter_mut().find(|p| p.id == "linetools").unwrap();
        lt.installed = true;
        lt.version = Some("0.3.2".into());
        apply_group_probe(&mut rows, "cgm", &Ok(probed));
        let row = |rows: &[BackendPackageStatus], id: &str| {
            rows.iter().find(|p| p.id == id).unwrap().clone()
        };
        let r = |id: &str| row(&rows, id);
        assert!(r("linetools").installed);
        assert_eq!(r("linetools").env_group.as_deref(), Some("cgm"));
        assert!(!r("trident").installed, "absent from the cgm probe");
        assert_eq!(r("trident").env_group.as_deref(), Some("cgm"));
        for id in ["emcee", "dynesty"] {
            assert_eq!(r(id).env_group.as_deref(), Some("cgm"), "{id} runs in cgm managed env");
        }
        for id in ["agama", "galpy"] {
            assert!(r(id).installed, "{id} keeps the server interpreter's answer");
            assert_eq!(r(id).env_group, None, "{id}");
        }
        apply_group_probe(&mut rows, "dyn", &Err("crashed".into()));
        assert!(!row(&rows, "galpy").installed, "a failed group probe reads not installed");
    }

    #[test]
    fn mode_parsing_and_effective_mode_rules() {
        assert_eq!(
            BackendExecutionMode::parse("auto"),
            Some(BackendExecutionMode::Auto)
        );
        assert_eq!(
            BackendExecutionMode::parse("UPSTREAM"),
            Some(BackendExecutionMode::Upstream)
        );
        assert_eq!(
            BackendExecutionMode::parse(" preview "),
            Some(BackendExecutionMode::Preview)
        );
        assert_eq!(BackendExecutionMode::parse("invalid"), None);

        assert_eq!(
            compute_effective_mode(BackendExecutionMode::Auto, true),
            "upstream"
        );
        assert_eq!(
            compute_effective_mode(BackendExecutionMode::Auto, false),
            "preview"
        );
        assert_eq!(
            compute_effective_mode(BackendExecutionMode::Preview, true),
            "preview"
        );
        assert_eq!(
            compute_effective_mode(BackendExecutionMode::Upstream, true),
            "upstream"
        );
        assert_eq!(
            compute_effective_mode(BackendExecutionMode::Upstream, false),
            "preview"
        );
    }

    #[test]
    fn resolve_python_respects_priority_order() {
        assert_eq!(
            resolve_python_from_env(Some("/custom/python3.12"), Some("/venv"), Some("/conda")),
            "/custom/python3.12"
        );

        let dir = crate::test_temp::unique_test_dir("cgs_backends_py_resolve");
        let bin_dir = dir.join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let fake_py = bin_dir.join("python3");
        std::fs::write(&fake_py, "#!/bin/sh\n").unwrap();

        let dir_str = dir.to_string_lossy().into_owned();
        assert_eq!(
            resolve_python_from_env(None, Some(&dir_str), None),
            fake_py.to_string_lossy()
        );
        assert_eq!(
            resolve_python_from_env(None, None, Some(&dir_str)),
            fake_py.to_string_lossy()
        );
        assert_eq!(resolve_python_from_env(None, None, None), "python3");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn known_backend_ids_cover_core_and_46_toolkits() {
        for required in [
            "yt",
            "trident",
            "linetools",
            "voigtfit",
            "pianistpy",
            "msaexp",
    "ppxf",
            "pyigm",
            "rbcodes",
            "galax",
            "halox",
            "thor",
            "galapy",
            "rascas",
            "smart",
            "agama",
            "powderday",
            "grizli",
            "dsps",
            "prospector",
            "bagpipes",
            "colossus",
            "gala",
            "galpy",
            "pyneb",
            "ppxf",
            "lenstronomy",
            "emcee",
            "dynesty",
            "astropy",
            "scipy",
            "cloudy",
        ] {
            assert!(
                is_known_backend_id(required),
                "missing required backend id: {required}"
            );
        }
        assert!(!is_known_backend_id("../etc/passwd"));
        assert!(!is_known_backend_id("not_a_real_toolkit"));
    }

    #[tokio::test]
    async fn api_status_and_mode_persistence_roundtrip() {
        let ui_dir = crate::test_temp::unique_test_dir("cgs_backends_ui");
        let cache_dir = crate::test_temp::unique_test_dir("cgs_backends_cache");
        let state = crate::AppState::new(ui_dir.clone(), cache_dir.clone());
        let app = crate::build_router(state.clone());

        // 1. GET /api/backends/status returns valid schema and >= 46 packages
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let status: BackendsStatusResponse = serde_json::from_slice(&body).unwrap();
        assert!(status.ok);
        assert!(status.packages.len() >= 46);
        assert_eq!(status.toolkit_count, 46);
        assert!(!status.python_executable.is_empty());
        assert!(matches!(
            status.env_type.as_str(),
            "conda" | "mamba" | "venv" | "system"
        ));

        // 2. POST /api/backends/mode updates and persists preference
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"toolkit":"pyneb","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 64 * 1024)
            .await
            .unwrap();
        let mode_resp: BackendsModeResponse = serde_json::from_slice(&body).unwrap();
        assert!(mode_resp.ok);
        assert_eq!(
            mode_resp.modes.get("pyneb"),
            Some(&BackendExecutionMode::Preview)
        );

        // 3. Re-reading GET /api/backends/status reflects persisted mode overlay
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let status2: BackendsStatusResponse = serde_json::from_slice(&body).unwrap();
        let pyneb = status2.packages.iter().find(|p| p.id == "pyneb").unwrap();
        assert_eq!(pyneb.mode, BackendExecutionMode::Preview);
        assert_eq!(pyneb.effective_mode, "preview");

        // 4. Reloading BackendsState from same cache_dir restores persisted modes
        let reloaded = BackendsState::new(cache_dir.clone());
        assert_eq!(
            reloaded.snapshot_modes().get("pyneb"),
            Some(&BackendExecutionMode::Preview)
        );

        // 5. Invalid mode & unknown toolkit return 400 Bad Request
        let bad_mode = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"toolkit":"pyneb","mode":"turbo"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_mode.status(), StatusCode::BAD_REQUEST);

        let bad_id = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"toolkit":"unknown_pkg","mode":"upstream"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_id.status(), StatusCode::BAD_REQUEST);

        // 6. Persisted 'preview' mode overrides external_pyneb in POST /api/toolkits/pyneb/run
        let pyneb_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/pyneb/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"engine_mode":"external_pyneb"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(pyneb_resp.status(), StatusCode::OK);
        let pyneb_body = axum::body::to_bytes(pyneb_resp.into_body(), 256 * 1024)
            .await
            .unwrap();
        let pyneb_json: serde_json::Value = serde_json::from_slice(&pyneb_body).unwrap();
        assert_eq!(pyneb_json["engine_used"], "native_rust");
        assert!(pyneb_json["external_engine_note"]
            .as_str()
            .unwrap_or("")
            .contains("Fast Preview"));

        // 7. Reset clears persisted modes
        let reset_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"reset":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(reset_resp.status(), StatusCode::OK);
        assert!(state.backends.snapshot_modes().is_empty());
        assert_eq!(state.backends.mode_for("pyneb"), BackendExecutionMode::Auto);
    }

    #[test]
    fn materialize_embedded_probe_writes_valid_script() {
        let dir = crate::test_temp::unique_test_dir("cgs_backends_embedded_probe");
        let path = materialize_embedded_probe(&dir).expect("should materialize embedded probe");
        assert!(path.is_file());
        let content = std::fs::read_to_string(&path).unwrap();
        assert!(content.contains("BACKEND_CATALOG"));
        // Calling a second time is idempotent
        let path2 = materialize_embedded_probe(&dir).expect("idempotent materialize");
        assert_eq!(path, path2);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[tokio::test]
    async fn mode_persistence_failure_rolls_back_in_memory_state() {
        // Point cache_dir at an existing regular file so creating/writing backends_modes.json fails
        let dir = crate::test_temp::unique_test_dir("cgs_backends_persist_fail");
        std::fs::create_dir_all(&dir).unwrap();
        let blocking_file = dir.join("not_a_dir");
        std::fs::write(&blocking_file, b"blocker").unwrap();

        let ui_dir = crate::test_temp::unique_test_dir("cgs_backends_persist_fail_ui");
        let state = crate::AppState::new(ui_dir, blocking_file);
        let app = crate::build_router(state.clone());

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"toolkit":"pyneb","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::INTERNAL_SERVER_ERROR);
        assert_eq!(state.backends.mode_for("pyneb"), BackendExecutionMode::Auto);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn write_atomic_exclusive_persists_cleanly_without_leaving_temp_files() {
        let dir = crate::test_temp::unique_test_dir("cgs_backends_atomic_excl");
        let target = dir.join("backends_modes.json");
        write_atomic_exclusive(&target, "backends_modes.json", br#"{"modes":{}}"#).unwrap();
        assert_eq!(std::fs::read_to_string(&target).unwrap(), r#"{"modes":{}}"#);
        let entries: Vec<String> = std::fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .map(|e| e.file_name().to_string_lossy().to_string())
            .collect();
        assert_eq!(entries, vec!["backends_modes.json".to_string()]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn fallback_status_matches_canonical_imports_and_engine_provenance() {
        let fb = fallback_status("python3", "probe unavailable".to_string());
        assert_eq!(fb.toolkit_count, 46);
        assert_eq!(fb.total_packages, fb.packages.len());
        assert!(fb.total_packages >= 53);
        assert!(is_known_backend_id("yt-workbench"));
        assert!(is_known_backend_id("sep"));

        for pkg in &fb.packages {
            assert_eq!(pkg.engine, "builtin_rust");
            assert_eq!(pkg.effective_mode, "preview");
            assert!(!pkg.supported_extensions.is_empty());
        }

        let prospector = fb.packages.iter().find(|p| p.id == "prospector").unwrap();
        assert_eq!(prospector.import_name, "prospect");
        assert_eq!(prospector.pip_package, "astro-prospector");

        let cigale = fb.packages.iter().find(|p| p.id == "cigale").unwrap();
        assert_eq!(cigale.import_name, "pcigale");

        let swift = fb.packages.iter().find(|p| p.id == "swift").unwrap();
        assert_eq!(swift.import_name, "swiftsimio");

        let radex = fb.packages.iter().find(|p| p.id == "radex").unwrap();
        assert_eq!(radex.import_name, "pythonradex");
        assert_eq!(radex.pip_package, "pythonradex");

        // Verify engine provenance flips cleanly with apply_modes_overlay
        let mut resp = fb;
        let pyneb = resp.packages.iter_mut().find(|p| p.id == "pyneb").unwrap();
        pyneb.installed = true;
        let mut modes = BTreeMap::new();
        modes.insert("pyneb".to_string(), BackendExecutionMode::Upstream);
        let overlaid = apply_modes_overlay(resp, &modes);
        let pyneb_up = overlaid.packages.iter().find(|p| p.id == "pyneb").unwrap();
        assert_eq!(pyneb_up.effective_mode, "upstream");
        assert_eq!(pyneb_up.engine, "upstream");

        let mut preview_modes = BTreeMap::new();
        preview_modes.insert("pyneb".to_string(), BackendExecutionMode::Preview);
        let overlaid_preview = apply_modes_overlay(overlaid, &preview_modes);
        let pyneb_prev = overlaid_preview.packages.iter().find(|p| p.id == "pyneb").unwrap();
        assert_eq!(pyneb_prev.effective_mode, "preview");
        assert_eq!(pyneb_prev.engine, "builtin_rust");

        // Verify yt-workbench alias maps to the yt package in apply_modes_overlay
        let mut yt_resp = overlaid_preview;
        let yt_pkg = yt_resp.packages.iter_mut().find(|p| p.id == "yt").unwrap();
        yt_pkg.installed = true;
        let mut yt_wb_modes = BTreeMap::new();
        yt_wb_modes.insert("yt-workbench".to_string(), BackendExecutionMode::Preview);
        let yt_overlaid = apply_modes_overlay(yt_resp, &yt_wb_modes);
        let yt_after = yt_overlaid.packages.iter().find(|p| p.id == "yt").unwrap();
        assert_eq!(yt_after.mode, BackendExecutionMode::Preview);
        assert_eq!(yt_after.effective_mode, "preview");
        assert_eq!(yt_after.engine, "builtin_rust");

        // An installed package with no execution path is never reported as the upstream engine.
        let mut mesa_resp = yt_overlaid;
        mesa_resp
            .packages
            .iter_mut()
            .find(|p| p.id == "mesa")
            .unwrap()
            .installed = true;
        let mut mesa_modes = BTreeMap::new();
        mesa_modes.insert("mesa".to_string(), BackendExecutionMode::Upstream);
        let mesa_overlaid = apply_modes_overlay(mesa_resp, &mesa_modes);
        let mesa = mesa_overlaid
            .packages
            .iter()
            .find(|p| p.id == "mesa")
            .unwrap();
        assert!(!mesa.upstream_exec);
        assert_eq!(mesa.effective_mode, "preview");
        assert_eq!(mesa.engine, "builtin_rust");
        assert!(UPSTREAM_EXEC_BACKENDS.contains(&"ppxf"));
        assert!(UPSTREAM_EXEC_BACKENDS.contains(&"bagpipes"));
        assert!(UPSTREAM_EXEC_BACKENDS.contains(&"prospector"));
        assert!(UPSTREAM_EXEC_BACKENDS
            .iter()
            .all(|id| is_known_backend_id(id)));
    }

    #[test]
    fn audit66a_05_redacts_raw_executable_and_binary_paths() {
        assert_eq!(
            sanitize_executable_label("/home/secret_user/miniconda3/envs/astro/bin/python3.11"),
            "python3.11"
        );
        assert_eq!(
            sanitize_executable_label("/opt/private/cloudy/source/cloudy.exe"),
            "cloudy.exe"
        );
        assert_eq!(sanitize_executable_label("   "), "python3");

        let fb = fallback_status(
            "/home/secret_user/.venv/bin/python3",
            "probe failed".to_string(),
        );
        assert_eq!(fb.python_executable, "python3");
        assert!(!fb.python_executable.contains("secret_user"));
    }

    #[tokio::test]
    async fn yt_workbench_mode_post_aliases_to_yt_package() {
        let ui_dir = crate::test_temp::unique_test_dir("cgs_backends_ytwb_ui");
        let cache_dir = crate::test_temp::unique_test_dir("cgs_backends_ytwb_cache");
        let state = crate::AppState::new(ui_dir, cache_dir);
        let app = crate::build_router(state.clone());

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"toolkit":"yt-workbench","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(state.backends.mode_for("yt"), BackendExecutionMode::Preview);
        assert_eq!(
            state.backends.mode_for("yt-workbench"),
            BackendExecutionMode::Preview
        );
    }

    #[test]
    fn r13_resolve_python_from_env_full_honors_cgs_python_env_and_trims_whitespace() {
        let dir_env = crate::test_temp::unique_test_dir("cgs_r13_py_env");
        let dir_venv = crate::test_temp::unique_test_dir("cgs_r13_venv");
        let dir_conda = crate::test_temp::unique_test_dir("cgs_r13_conda");
        for d in [&dir_env, &dir_venv, &dir_conda] {
            std::fs::create_dir_all(d.join("bin")).unwrap();
            std::fs::write(d.join("bin").join("python3"), "#!/bin/sh\n").unwrap();
        }
        let s_env = dir_env.to_string_lossy().into_owned();
        let s_venv = dir_venv.to_string_lossy().into_owned();
        let s_conda = dir_conda.to_string_lossy().into_owned();

        // Whitespace-only CGS_PYTHON falls through to CGS_PYTHON_ENV
        assert_eq!(
            resolve_python_from_env_full(Some("   "), Some(&s_env), Some(&s_venv), Some(&s_conda)),
            dir_env.join("bin").join("python3").to_string_lossy()
        );
        // CGS_PYTHON_ENV omitted -> VIRTUAL_ENV beats CONDA_PREFIX
        assert_eq!(
            resolve_python_from_env_full(None, Some("  "), Some(&s_venv), Some(&s_conda)),
            dir_venv.join("bin").join("python3").to_string_lossy()
        );
        // Only CONDA_PREFIX set
        assert_eq!(
            resolve_python_from_env_full(None, None, None, Some(&s_conda)),
            dir_conda.join("bin").join("python3").to_string_lossy()
        );
        let _ = std::fs::remove_dir_all(&dir_env);
        let _ = std::fs::remove_dir_all(&dir_venv);
        let _ = std::fs::remove_dir_all(&dir_conda);
    }

    #[test]
    fn r13_package_group_maps_emcee_dynesty_to_cgm_and_upstream_exec_synced() {
        for id in ["rebound", "grizli", "halotools", "pyigm", "camb-class", "cigale"] {
            assert!(
                UPSTREAM_EXEC_BACKENDS.contains(&id),
                "{id} should be in UPSTREAM_EXEC_BACKENDS"
            );
        }
        let fb = fallback_status("python3", "offline".to_string());
        for sampler in ["emcee", "dynesty"] {
            let pkg = fb
                .packages
                .iter()
                .find(|p| p.id == sampler)
                .unwrap_or_else(|| panic!("{sampler} missing from catalog"));
            assert_eq!(package_group(pkg), Some("cgm"));
        }
    }

    #[test]
    fn r27_thor_fallback_status_is_binary_without_thor_orbit() {
        let fb = fallback_status("python3", "offline".to_string());
        let thor = fb
            .packages
            .iter()
            .find(|p| p.id == "thor")
            .expect("thor missing from fallback catalog");
        assert_eq!(thor.kind, "binary");
        assert_eq!(thor.pip_package, "thor");
        assert_eq!(thor.binary_name.as_deref(), Some("thor"));
        assert!(!thor.install_cmd.contains("thor-orbit"));
        assert!(!thor.upgrade_cmd.contains("thor-orbit"));
        assert!(!thor.mamba_cmd.contains("thor-orbit"));
        assert!(thor.install_cmd.contains("cbyrohl/thor"));
    }

    #[tokio::test]
    async fn test_backends_status_etag_304_and_mode_invalidation() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::TestTempDir::new("cgs-backends-etag-304");
        let state = AppState::new("ui/dist", tmp.path());
        let app = crate::build_router(state);

        // 1. Cold GET /api/backends/status -> 200 OK with weak ETag
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let etag1 = r1
            .headers()
            .get(header::ETAG)
            .expect("backends status must include ETag")
            .to_str()
            .unwrap()
            .to_string();
        assert!(etag1.starts_with("W/\"") && etag1.ends_with('"'));
        assert_eq!(
            r1.headers().get(header::CACHE_CONTROL).unwrap(),
            "private, no-cache"
        );
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        assert!(!b1.is_empty());

        // 2. Warm GET with matching If-None-Match -> 304 Not Modified, empty body, x-cgs-cache: HIT
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .header(header::IF_NONE_MATCH, &etag1)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(r2.headers().get(header::ETAG).unwrap(), etag1.as_str());
        assert_eq!(r2.headers().get("x-cgs-cache").unwrap(), "HIT");
        assert!(r2.into_body().collect().await.unwrap().to_bytes().is_empty());

        // 3. Mismatched If-None-Match -> 200 OK with full body
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .header(header::IF_NONE_MATCH, "W/\"different\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::OK);
        assert_eq!(r3.headers().get(header::ETAG).unwrap(), etag1.as_str());
        assert!(!r3.into_body().collect().await.unwrap().to_bytes().is_empty());

        // 4. Mutate a backend mode -> old ETag no longer matches -> 200 OK with new ETag
        let mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"toolkit":"pyneb","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let r4 = app
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .header(header::IF_NONE_MATCH, &etag1)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        let etag2 = r4
            .headers()
            .get(header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert_ne!(etag1, etag2, "ETag must change after mode mutation");
    }

    #[test]
    fn describe_io_error_strips_raw_os_error_details() {
        let not_found = std::io::Error::from_raw_os_error(libc_enoent());
        let msg = describe_io_error(&not_found);
        assert!(!msg.contains("os error"));
        assert!(!msg.contains('/'));

        let perm = std::io::Error::new(std::io::ErrorKind::PermissionDenied, "/secret/path (os error 13)");
        let perm_msg = describe_io_error(&perm);
        assert_eq!(perm_msg, "permission denied");
        assert!(!perm_msg.contains("/secret"));
        assert!(!perm_msg.contains("os error"));
    }

    #[cfg(unix)]
    fn libc_enoent() -> i32 {
        2
    }

    #[cfg(not(unix))]
    fn libc_enoent() -> i32 {
        2
    }

    #[test]
    fn rejects_traversal_shell_injection_and_control_chars_in_ids_and_modes() {
        for bad in [
            "",
            "   ",
            "../etc/passwd",
            "..\\windows\\system32",
            "yt; rm -rf /",
            "yt && id",
            "$(whoami)",
            "`id`",
            "pyneb\n",
            "pyneb\r\n",
            "pyneb\0",
            "pyneb\t",
            "not_a_real_toolkit",
        ] {
            assert!(!is_known_backend_id(bad), "accepted bad backend id {bad:?}");
        }
        assert!(is_known_backend_id("  PyNeb  "));
        assert!(is_known_backend_id("yt-workbench"));

        assert_eq!(BackendExecutionMode::parse("preview\n"), None);
        assert_eq!(BackendExecutionMode::parse("auto\0"), None);
        assert_eq!(BackendExecutionMode::parse("upstream\r"), None);
        assert_eq!(
            BackendExecutionMode::parse(" preview "),
            Some(BackendExecutionMode::Preview)
        );
    }

    #[tokio::test]
    async fn backends_mode_rejects_injection_control_chars_and_conflicting_fields() {
        use http_body_util::BodyExt;

        let tmp = crate::test_temp::TestTempDir::new("cgs-backends-mode-harden");
        let state = AppState::new(tmp.path().join("ui-nonexistent"), tmp.path().join("cache"));
        let app = crate::build_router(state);

        for body in [
            serde_json::json!({ "toolkit": "../etc/passwd", "mode": "preview" }),
            serde_json::json!({ "toolkit": "yt; rm -rf /", "mode": "preview" }),
            serde_json::json!({ "toolkit": "$(id)", "mode": "preview" }),
            serde_json::json!({ "toolkit": "pyneb\n", "mode": "preview" }),
            serde_json::json!({ "toolkit": "pyneb\0", "mode": "preview" }),
            serde_json::json!({ "toolkit": "pyneb", "mode": "preview\n" }),
            serde_json::json!({ "toolkit": "pyneb", "id": "../evil", "mode": "preview" }),
            serde_json::json!({ "toolkit": "pyneb", "id": "yt", "mode": "preview" }),
            serde_json::json!({ "modes": { "pyneb\n": "preview" } }),
            serde_json::json!({ "modes": { "$(id)": "upstream" } }),
            serde_json::json!({ "modes": {} }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/backends/mode")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            let code = resp.status();
            let raw = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&raw).unwrap();
            assert_eq!(code, StatusCode::BAD_REQUEST, "body={body} resp={val}");
            assert_eq!(val["ok"], false, "body={body} resp={val}");
            let err = val["error"].as_str().expect("error string");
            assert!(!err.chars().any(char::is_control), "control char in {err:?}");
        }
    }

    #[cfg(unix)]
    #[test]
    fn corrupt_empty_and_spoofed_probe_outputs_fall_back_without_panicking() {
        use std::os::unix::process::ExitStatusExt;

        let ok_status = std::process::ExitStatus::from_raw(0);
        let fail_status = std::process::ExitStatus::from_raw(256); // exit code 1

        let mk_out = |stdout: Vec<u8>, stderr: Vec<u8>, status, truncated: bool| {
            Ok(crate::pyneb_toolkit_api::BoundedCommandOutput {
                status,
                stdout,
                stderr,
                stdout_truncated: truncated,
            })
        };

        // Empty / whitespace / corrupt / invalid UTF-8 / truncated stdout
        for (label, bytes, truncated) in [
            ("empty", b"".to_vec(), false),
            ("whitespace", b"  \n\t  ".to_vec(), false),
            ("corrupt", b"{not valid json".to_vec(), false),
            ("invalid_utf8", vec![0xff, 0xfe, 0x00, b'{'], false),
            ("truncated", b"{\"ok\":true".to_vec(), true),
        ] {
            let (resp, cacheable) = finalize_probe_output(
                "/secret/venv/bin/python3",
                false,
                mk_out(bytes, Vec::new(), ok_status, truncated),
            );
            assert!(!cacheable, "{label} must not be cached");
            assert!(resp.ok, "{label} keeps fallback catalog shape");
            assert!(resp.probe_error.is_some(), "{label} must set probe_error");
            assert_eq!(resp.python_executable, "python3");
            assert!(!resp.packages.is_empty());
        }

        // Valid JSON shape with ok=false or empty packages or empty package id
        let base_pkg = serde_json::to_value(
            fallback_status("python3", String::new())
                .packages
                .into_iter()
                .next()
                .unwrap(),
        )
        .unwrap();
        let mut empty_id_pkg = base_pkg.clone();
        empty_id_pkg["id"] = serde_json::json!("  ");
        for (label, payload) in [
            (
                "ok_false",
                serde_json::json!({
                    "ok": false,
                    "python_version": "3.12.1",
                    "python_executable": "/bin/python3",
                    "env_type": "system",
                    "env_name": null,
                    "probe_duration_ms": 1,
                    "toolkit_count": 46,
                    "packages": [base_pkg.clone()],
                }),
            ),
            (
                "empty_packages",
                serde_json::json!({
                    "ok": true,
                    "python_version": "3.12.1",
                    "python_executable": "/bin/python3",
                    "env_type": "system",
                    "env_name": null,
                    "probe_duration_ms": 1,
                    "toolkit_count": 46,
                    "packages": [],
                }),
            ),
            (
                "empty_pkg_id",
                serde_json::json!({
                    "ok": true,
                    "python_version": "3.12.1",
                    "python_executable": "/bin/python3",
                    "env_type": "system",
                    "env_name": null,
                    "probe_duration_ms": 1,
                    "toolkit_count": 46,
                    "packages": [empty_id_pkg],
                }),
            ),
        ] {
            let (resp, cacheable) = finalize_probe_output(
                "python3",
                false,
                mk_out(serde_json::to_vec(&payload).unwrap(), Vec::new(), ok_status, false),
            );
            assert!(!cacheable, "{label} must not be cached");
            assert!(resp.probe_error.is_some(), "{label} must set probe_error");
        }

        // Valid payload with spoofed env_group, raw binary_path, and mismatched counts is sanitized.
        let mut spoofed_pkg = base_pkg;
        spoofed_pkg["installed"] = serde_json::json!(true);
        spoofed_pkg["env_group"] = serde_json::json!("spoofed");
        spoofed_pkg["binary_path"] = serde_json::json!("/private/user/bin/cloudy");
        let valid = serde_json::json!({
            "ok": true,
            "python_version": "3.12.4",
            "python_executable": "/private/user/venv/bin/python3",
            "env_type": "venv",
            "env_name": "astro",
            "probe_duration_ms": 5,
            "total_packages": 999,
            "installed_packages": 999,
            "toolkit_count": 46,
            "packages": [spoofed_pkg],
        });
        let (resp, cacheable) = finalize_probe_output(
            "python3",
            false,
            mk_out(serde_json::to_vec(&valid).unwrap(), Vec::new(), ok_status, false),
        );
        assert!(cacheable);
        assert!(resp.probe_error.is_none());
        assert_eq!(resp.total_packages, 1);
        assert_eq!(resp.installed_packages, 1);
        assert_eq!(resp.python_executable, "python3");
        assert_eq!(resp.packages[0].binary_path.as_deref(), Some("cloudy"));
        assert_eq!(resp.packages[0].env_group, None);

        // Non-zero exit strips control characters from stderr preview.
        let (resp, cacheable) = finalize_probe_output(
            "python3",
            false,
            mk_out(
                Vec::new(),
                b"boom\x1b[31m\r\nbad\x00stderr".to_vec(),
                fail_status,
                false,
            ),
        );
        assert!(!cacheable);
        let err = resp.probe_error.unwrap();
        assert!(!err.chars().any(char::is_control), "control char in {err:?}");
        assert!(err.contains("boom"), "{err}");

        // Fallback commands stay honest for non-pip / binary entries.
        let fb = fallback_status("python3", "offline".to_string());
        for (id, expected_kind, must_contain, must_not_contain) in [
            ("athena", "python", "No pip package:", "pip install"),
            ("smart", "python", "No pip package:", "pip install"),
            ("vpfit", "binary", "No conda/pip package:", "mamba install"),
            ("rascas", "binary", "No pip package:", "pip install"),
            ("xspec", "binary", "heasoft", "pyxspec"),
        ] {
            let pkg = fb.packages.iter().find(|p| p.id == id).unwrap();
            assert_eq!(pkg.kind, expected_kind, "{id}");
            assert!(pkg.install_cmd.contains(must_contain), "{id}: {}", pkg.install_cmd);
            assert!(pkg.upgrade_cmd.contains(must_contain), "{id}: {}", pkg.upgrade_cmd);
            assert!(pkg.mamba_cmd.contains(must_contain), "{id}: {}", pkg.mamba_cmd);
            assert!(!pkg.install_cmd.contains(must_not_contain), "{id}: {}", pkg.install_cmd);
        }

        // Corrupt persisted modes JSON loads cleanly as empty map without panicking.
        let dir = crate::test_temp::TestTempDir::new("cgs-corrupt-modes-json");
        std::fs::write(dir.path().join("backends_modes.json"), b"{corrupt").unwrap();
        let state = BackendsState::new(dir.path());
        assert!(state.snapshot_modes().is_empty());
    }
}
