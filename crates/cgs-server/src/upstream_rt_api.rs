//! Phase B3: Real Upstream Photoionization, Radiative Transfer & Nebular Pipeline Wrapper.
//!
//! Routes wired in `crates/cgs-server/src/lib.rs`:
//! - `GET  /api/upstream-rt/status`        — cached, bounded probe of installed upstream binaries
//!   & packages (`cloudy.exe`/`cloudy`, `pyneb`, `rascas`, `hyperion`/`powderday`, `thor`, `smart`,
//!   `astropy`, `scipy`, `numpy`).
//! - `POST /api/upstream-rt/generate-deck` — strictly validated, zero-shell-injection native input
//!   deck generation (`cloudy.in`, `run_pyneb.py`, `params_RASCAS.cfg`, `parameters_model.py`,
//!   `thor_config.toml`, `smart_config.yaml`).
//! - `POST /api/upstream-rt/run`           — bounded execution of the real upstream code (or
//!   deterministic analytical preview fallback) on a generated deck, edited deck, or path-confined
//!   local input file, returning parsed tables + `engine_mode: "upstream" | "builtin_preview"`
//!   provenance + reproducible script.

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::collections::HashMap;
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};

use crate::{resolve_python_executable, security, AppState};

/// Supported upstream photoionization / radiative-transfer engines.
pub const SUPPORTED_RT_ENGINES: &[&str] = &[
    "cloudy",
    "pyneb",
    "radmc3d",
    "rascas",
    "powderday",
    "thor",
    "smart",
];
/// Supported CLOUDY deck syntax versions.
pub const SUPPORTED_CLOUDY_VERSIONS: &[&str] = &["c25", "c23", "c17"];
/// Supported ionizing radiation field prescriptions.
pub const SUPPORTED_RADIATION_FIELDS: &[&str] = &["hm12", "fg20", "agn", "blackbody", "starburst"];
/// Allowed local input deck file extensions when loading via `input_file_path`.
const ALLOWED_INPUT_EXTENSIONS: &[&str] = &[
    "in", "inp", "cfg", "py", "toml", "yaml", "yml", "txt", "dat", "csv", "tsv", "out",
];

/// Maximum accepted inline deck size (128 KiB).
pub const MAX_DECK_BYTES: usize = 128 * 1024;
/// Maximum accepted local input file size (2 MiB).
const MAX_LOCAL_INPUT_FILE_BYTES: u64 = 2 * 1024 * 1024;
/// Maximum model name identifier length.
const MAX_MODEL_NAME_LEN: usize = 48;
/// Maximum stdout bytes captured from `scripts/upstream_rt_worker.py` (2 MiB).
const MAX_WORKER_STDOUT_BYTES: usize = 2 * 1024 * 1024;
/// Maximum stderr bytes captured from `scripts/upstream_rt_worker.py` (64 KiB).
const MAX_WORKER_STDERR_BYTES: usize = 64 * 1024;
/// Bounded timeout for `POST /api/upstream-rt/run`.
const RUN_TIMEOUT_SECS: u64 = 30;
/// Wait for a free worker slot before 429. Unit tests share the slots and only need a hang guard.
const SEMAPHORE_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 3600 } else { 3 });
/// Cache TTL for `GET /api/upstream-rt/status`.
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
/// Maximum concurrent worker executions to prevent fork/CPU exhaustion.
const MAX_CONCURRENT_RT_WORKERS: usize = 2;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineProbeEntry {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub available: bool,
    pub version: Option<String>,
    pub executable: Option<String>,
    pub default_mode: String,
    pub install_hint: String,
    pub deck_filename: String,
    /// Managed env this engine was probed in (`envs`); `None`: the default interpreter.
    #[serde(default)]
    pub env_group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DependencyProbeEntry {
    pub available: bool,
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamRtStatusResponse {
    pub engines: Vec<EngineProbeEntry>,
    pub dependencies: HashMap<String, DependencyProbeEntry>,
    pub python_available: bool,
    pub any_upstream_available: bool,
    pub worker_script_ready: bool,
    pub message: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StatusQuery {
    #[serde(default)]
    pub refresh: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GenerateDeckRequest {
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default = "default_cloudy_version")]
    pub cloudy_version: String,
    #[serde(default = "default_radiation_field")]
    pub radiation_field: String,
    #[serde(default = "default_model_name")]
    pub model_name: String,
    #[serde(default = "default_log_hden")]
    pub log_hden: f64,
    #[serde(default = "default_log_u")]
    pub log_u: f64,
    #[serde(default = "default_log_z_solar")]
    pub log_z_solar: f64,
    #[serde(default = "default_log_nh_stop")]
    pub log_nh_stop: f64,
    #[serde(default = "default_temperature_k")]
    pub temperature_k: f64,
    #[serde(default = "default_electron_density")]
    pub electron_density_cm3: f64,
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    #[serde(default = "default_bb_temp_k")]
    pub bb_temp_k: f64,
    #[serde(default = "default_n_photons")]
    pub n_photons: u64,
    #[serde(default = "default_v_exp_kms")]
    pub v_exp_kms: f64,
    #[serde(default = "default_tau_dust")]
    pub tau_dust: f64,
    #[serde(default = "default_dust_to_gas_ratio")]
    pub dust_to_gas_ratio: f64,
    #[serde(default = "default_inclination_deg")]
    pub inclination_deg: f64,
    #[serde(default)]
    pub line: Option<String>,
}

impl Default for GenerateDeckRequest {
    fn default() -> Self {
        Self {
            engine: default_engine(),
            cloudy_version: default_cloudy_version(),
            radiation_field: default_radiation_field(),
            model_name: default_model_name(),
            log_hden: default_log_hden(),
            log_u: default_log_u(),
            log_z_solar: default_log_z_solar(),
            log_nh_stop: default_log_nh_stop(),
            temperature_k: default_temperature_k(),
            electron_density_cm3: default_electron_density(),
            redshift: default_redshift(),
            bb_temp_k: default_bb_temp_k(),
            n_photons: default_n_photons(),
            v_exp_kms: default_v_exp_kms(),
            tau_dust: default_tau_dust(),
            dust_to_gas_ratio: default_dust_to_gas_ratio(),
            inclination_deg: default_inclination_deg(),
            line: None,
        }
    }
}

fn default_engine() -> String {
    "cloudy".to_string()
}
fn default_cloudy_version() -> String {
    "c23".to_string()
}
fn default_radiation_field() -> String {
    "hm12".to_string()
}
fn default_model_name() -> String {
    "halosight_rt_model".to_string()
}
fn default_log_hden() -> f64 {
    -2.0
}
fn default_log_u() -> f64 {
    -2.0
}
fn default_log_z_solar() -> f64 {
    -0.5
}
fn default_log_nh_stop() -> f64 {
    19.5
}
fn default_temperature_k() -> f64 {
    10_000.0
}
fn default_electron_density() -> f64 {
    100.0
}
fn default_redshift() -> f64 {
    0.5
}
fn default_bb_temp_k() -> f64 {
    40_000.0
}
fn default_n_photons() -> u64 {
    50_000
}
fn default_v_exp_kms() -> f64 {
    150.0
}
fn default_tau_dust() -> f64 {
    0.2
}
fn default_dust_to_gas_ratio() -> f64 {
    0.01
}
fn default_inclination_deg() -> f64 {
    45.0
}
fn default_true() -> bool {
    true
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GenerateDeckResponse {
    pub engine: String,
    pub filename: String,
    pub format: String,
    pub deck_text: String,
    pub reproducible_script: String,
    pub bibtex: String,
    pub validated_params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLineInput {
    #[serde(default)]
    pub line_id: Option<String>,
    pub wavelength_aa: f64,
    pub flux: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UploadRtInputRequest {
    #[serde(default = "default_upload_rt_filename")]
    pub file_name: String,
    pub content: String,
    #[serde(default = "default_upload_rt_kind")]
    pub kind: String,
}

fn default_upload_rt_filename() -> String {
    "uploaded_input.txt".to_string()
}
fn default_upload_rt_kind() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRtRequest {
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default = "default_true")]
    pub prefer_upstream: bool,
    #[serde(default)]
    pub deck_text: Option<String>,
    #[serde(default)]
    pub input_file_path: Option<String>,
    #[serde(default)]
    pub observed_lines: Vec<ObservedLineInput>,
    #[serde(default)]
    pub observed_spectrum_text: Option<String>,
    #[serde(default)]
    pub smart_params: Option<serde_json::Value>,
    #[serde(default)]
    pub params: GenerateDeckRequest,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoolingPoint {
    pub log_t_k: f64,
    pub log_lambda_total: f64,
    pub log_lambda_h_he: f64,
    pub log_lambda_metals: f64,
    pub log_heating: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonizationRow {
    pub species: String,
    pub stage: String,
    pub fraction: f64,
    pub log_column_cm2: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineRatioRow {
    pub line_id: String,
    pub wavelength_aa: f64,
    pub flux_over_hb: f64,
    pub emissivity_erg_cm3_s: f64,
    pub optical_depth: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmergentSpectrumPoint {
    pub coord: f64,
    pub coord_unit: String,
    pub flux_intrinsic: f64,
    pub flux_emergent: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRtSummary {
    pub equilibrium_temp_k: f64,
    pub electron_density_cm3: f64,
    pub ionization_param_log_u: f64,
    pub total_cooling_erg_cm3_s: f64,
    pub escape_fraction: f64,
    pub line_luminosity_erg_s: f64,
    pub notes: Vec<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineStepProvenance {
    pub step: String,
    pub engine_mode: String,
    pub package: String,
    #[serde(default)]
    pub version: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RunRtResponse {
    pub engine: String,
    pub engine_mode: String,
    #[serde(default)]
    pub engine_label: Option<String>,
    #[serde(default)]
    pub engine_steps: Vec<EngineStepProvenance>,
    pub upstream_version: Option<String>,
    pub provenance_note: String,
    #[serde(default)]
    pub diagnostics: Option<Value>,
    pub elapsed_ms: u64,
    pub deck_filename: String,
    pub deck_text: String,
    pub reproducible_script: String,
    pub bibtex: String,
    pub summary: RunRtSummary,
    pub cooling_curve: Vec<CoolingPoint>,
    pub ionization_fractions: Vec<IonizationRow>,
    pub line_ratios: Vec<LineRatioRow>,
    pub emergent_spectrum: Vec<EmergentSpectrumPoint>,
    pub stdout_tail: String,
    /// Managed env the run used (`envs`); `None`: the default interpreter.
    #[serde(default)]
    pub env_group: Option<String>,
}

fn worker_limit() -> Duration {
    crate::toolkit_guard::worker_timeout(crate::toolkit_guard::COLD_START_TIMEOUT_SECS)
}

fn run_limit() -> Duration {
    crate::toolkit_guard::worker_timeout(RUN_TIMEOUT_SECS)
}

fn worker_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_RT_WORKERS))
}

/// Cached status with the managed envs it was probed in, so an env install or removal is seen
/// at once rather than after the TTL.
type StatusCacheEntry = (
    Instant,
    Vec<(&'static str, String)>,
    UpstreamRtStatusResponse,
);

fn status_cache() -> &'static Mutex<Option<StatusCacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<StatusCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

/// Clear the cached `GET /api/upstream-rt/status` probe (e.g. after `/api/backends/install`).
pub async fn invalidate_status_cache() {
    *status_cache().lock().await = None;
}

fn validate_finite_range(name: &str, val: f64, lo: f64, hi: f64) -> Result<(), String> {
    if !val.is_finite() {
        return Err(format!("Parameter '{name}' must be finite"));
    }
    if val < lo || val > hi {
        return Err(format!(
            "Parameter '{name}'={val} is outside allowed range [{lo}, {hi}]"
        ));
    }
    Ok(())
}

/// Strict zero-shell-injection validation for all interactive GUI parameters.
pub fn validate_deck_params(req: &GenerateDeckRequest) -> Result<GenerateDeckRequest, String> {
    let mut clean = req.clone();
    clean.engine = clean.engine.trim().to_ascii_lowercase();
    if !SUPPORTED_RT_ENGINES.contains(&clean.engine.as_str()) {
        return Err(format!(
            "Unsupported engine '{}'; expected one of {:?}",
            clean.engine, SUPPORTED_RT_ENGINES
        ));
    }

    clean.cloudy_version = clean.cloudy_version.trim().to_ascii_lowercase();
    if !SUPPORTED_CLOUDY_VERSIONS.contains(&clean.cloudy_version.as_str()) {
        return Err(format!(
            "Unsupported cloudy_version '{}'; expected 'c25', 'c23' or 'c17'",
            clean.cloudy_version
        ));
    }

    clean.radiation_field = clean.radiation_field.trim().to_ascii_lowercase();
    if !SUPPORTED_RADIATION_FIELDS.contains(&clean.radiation_field.as_str()) {
        return Err(format!(
            "Unsupported radiation_field '{}'; expected one of {:?}",
            clean.radiation_field, SUPPORTED_RADIATION_FIELDS
        ));
    }

    clean.model_name = clean.model_name.trim().to_string();
    if clean.model_name.is_empty()
        || clean.model_name.len() > MAX_MODEL_NAME_LEN
        || !clean
            .model_name
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err(
            "Parameter 'model_name' must be 1-48 ASCII alphanumeric, '_' or '-' characters"
                .to_string(),
        );
    }

    validate_finite_range("log_hden", clean.log_hden, -8.0, 12.0)?;
    validate_finite_range("log_u", clean.log_u, -6.0, 2.0)?;
    validate_finite_range("log_z_solar", clean.log_z_solar, -4.0, 1.5)?;
    let log_nh_min = if clean.engine == "thor" { 10.0 } else { 14.0 };
    validate_finite_range("log_nh_stop", clean.log_nh_stop, log_nh_min, 25.0)?;
    validate_finite_range("temperature_k", clean.temperature_k, 10.0, 1.0e8)?;
    validate_finite_range(
        "electron_density_cm3",
        clean.electron_density_cm3,
        1.0e-4,
        1.0e8,
    )?;
    validate_finite_range("redshift", clean.redshift, 0.0, 15.0)?;
    validate_finite_range("bb_temp_k", clean.bb_temp_k, 2000.0, 1.0e6)?;
    if clean.n_photons < 100 || clean.n_photons > 10_000_000 {
        return Err(format!(
            "Parameter 'n_photons'={} outside allowed range [100, 10000000]",
            clean.n_photons
        ));
    }
    let v_exp_min = if clean.engine == "thor" { -1000.0 } else { 0.0 };
    validate_finite_range("v_exp_kms", clean.v_exp_kms, v_exp_min, 3000.0)?;
    validate_finite_range("tau_dust", clean.tau_dust, 0.0, 50.0)?;
    validate_finite_range("dust_to_gas_ratio", clean.dust_to_gas_ratio, 1.0e-5, 0.2)?;
    validate_finite_range("inclination_deg", clean.inclination_deg, 0.0, 90.0)?;
    if let Some(ref line) = clean.line {
        let trimmed = line.trim();
        if trimmed.is_empty()
            || trimmed.len() > 32
            || !trimmed
                .bytes()
                .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'/'))
        {
            return Err(
                "Parameter 'line' must be 1-32 ASCII alphanumeric, '_', '-', or '/' characters"
                    .to_string(),
            );
        }
        clean.line = Some(trimmed.to_string());
    }

    Ok(clean)
}

/// Locate `scripts/upstream_rt_worker.py` (with optional `CGS_UPSTREAM_RT_WORKER_SCRIPT` override).
pub fn resolve_worker_script() -> Result<PathBuf, String> {
    if let Ok(override_path) = std::env::var("CGS_UPSTREAM_RT_WORKER_SCRIPT") {
        let p = PathBuf::from(override_path.trim());
        if p.is_file() {
            return Ok(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("upstream_rt_worker.py");
    for c in candidates {
        if c.is_file() {
            return Ok(c);
        }
    }
    Err(
        "Could not locate scripts/upstream_rt_worker.py; set CGS_UPSTREAM_RT_WORKER_SCRIPT"
            .to_string(),
    )
}

async fn read_bounded<R: AsyncRead + Unpin>(
    mut reader: R,
    limit: usize,
) -> Result<(Vec<u8>, bool), std::io::Error> {
    let mut out = Vec::new();
    let mut chunk = [0u8; 8192];
    let mut truncated = false;
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let rem = limit.saturating_sub(out.len());
        if rem > 0 {
            let take = n.min(rem);
            out.extend_from_slice(&chunk[..take]);
            if n > rem {
                truncated = true;
            }
        } else {
            truncated = true;
        }
    }
    Ok((out, truncated))
}

/// `python` is the interpreter and its managed env group (`None`: the default interpreter).
pub(crate) async fn invoke_rt_worker(
    (python, group): (&str, Option<&str>),
    subcommand: &str,
    stdin_json: Option<&[u8]>,
    timeout: Duration,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let script = resolve_worker_script().map_err(|e| (StatusCode::SERVICE_UNAVAILABLE, e))?;

    let _permit = tokio::time::timeout(SEMAPHORE_ACQUIRE_TIMEOUT, worker_semaphore().acquire())
        .await
        .map_err(|_| {
            (
                StatusCode::TOO_MANY_REQUESTS,
                "Upstream RT worker busy; retry shortly".to_string(),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Upstream RT worker semaphore closed".to_string(),
            )
        })?;

    let mut cmd = Command::new(python);
    cmd.arg(&script)
        .arg(subcommand)
        .stdin(if stdin_json.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);
    cmd.env_clear();
    for var in [
        "PATH",
        "HOME",
        "USER",
        "TMPDIR",
        "TEMP",
        "TMP",
        "LANG",
        "LC_ALL",
        "VIRTUAL_ENV",
        "CONDA_PREFIX",
        "PYTHONPATH",
        "PYTHONHOME",
        "CLOUDY_DATA_PATH",
        "LD_LIBRARY_PATH",
        "DYLD_LIBRARY_PATH",
        "SYSTEMROOT",
        "WINDIR",
    ] {
        if let Some(val) = std::env::var_os(var) {
            cmd.env(var, val);
        }
    }
    cmd.env("MPLBACKEND", "Agg");
    crate::envs::isolate_managed_python(&mut cmd, group);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to spawn upstream RT worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Worker stdout pipe unavailable".to_string(),
        )
    })?;
    let stderr_pipe = child.stderr.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Worker stderr pipe unavailable".to_string(),
        )
    })?;

    let run_fut = async {
        let write_fut = async {
            if let (Some(payload), Some(mut stdin)) = (stdin_json, stdin_pipe) {
                let _ = stdin.write_all(payload).await;
                let _ = stdin.shutdown().await;
            }
        };
        let (_, out_res, err_res, status_res) = tokio::join!(
            write_fut,
            read_bounded(stdout_pipe, MAX_WORKER_STDOUT_BYTES),
            read_bounded(stderr_pipe, MAX_WORKER_STDERR_BYTES),
            child.wait()
        );
        let (stdout, out_trunc) = out_res?;
        let (stderr, _) = err_res?;
        let status = status_res?;
        Ok::<_, std::io::Error>((status, stdout, out_trunc, stderr))
    };

    let (status, stdout, out_trunc, stderr) = match tokio::time::timeout(timeout, run_fut).await {
        Ok(Ok(res)) => {
            pg_guard.disarm();
            res
        }
        Ok(Err(e)) => {
            pg_guard.kill_now();
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Worker I/O error: {e}"),
            ));
        }
        Err(_) => {
            pg_guard.kill_now();
            let _ = child.kill().await;
            let _ = child.wait().await;
            pg_guard.disarm();
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                format!("Upstream RT worker timed out after {}s", timeout.as_secs()),
            ));
        }
    };

    if !status.success() {
        let err_msg = String::from_utf8_lossy(&stderr).trim().to_string();
        let code = if err_msg.starts_with("Validation error:") {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return Err((
            code,
            if err_msg.is_empty() {
                format!("Upstream RT worker exited with status {status}")
            } else {
                err_msg
            },
        ));
    }

    if out_trunc {
        return Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            "Upstream RT worker output exceeded maximum allowed buffer".to_string(),
        ));
    }

    Ok(stdout)
}

fn read_confined_input_file(raw_path: &str, cache_dir: &Path) -> Result<String, (StatusCode, String)> {
    let roots = security::allowed_data_roots(Some(cache_dir), true);
    let canonical = security::validate_confined_local_path(raw_path, &roots, true)
        .map_err(|e| (StatusCode::FORBIDDEN, e))?;

    let label = security::sanitized_path_label(&canonical);
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_INPUT_EXTENSIONS.contains(&ext.as_str()) {
        return Err((
            StatusCode::BAD_REQUEST,
            format!(
                "Unsupported input file extension '.{ext}' for '{label}'; allowed: {:?}",
                ALLOWED_INPUT_EXTENSIONS
            ),
        ));
    }

    let meta = std::fs::metadata(&canonical).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Unable to stat input file '{label}': {e}"),
        )
    })?;
    if !meta.is_file() {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Input path '{label}' is not a regular file"),
        ));
    }
    if meta.len() > MAX_LOCAL_INPUT_FILE_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            format!(
                "Input file '{label}' exceeds maximum size ({MAX_LOCAL_INPUT_FILE_BYTES} bytes)"
            ),
        ));
    }

    let bytes = std::fs::read(&canonical).map_err(|e| {
        (
            StatusCode::BAD_REQUEST,
            format!("Unable to read input file '{label}': {e}"),
        )
    })?;
    if bytes.len() > MAX_DECK_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("Input file '{label}' exceeds deck size limit ({MAX_DECK_BYTES} bytes)"),
        ));
    }
    if bytes.contains(&0) {
        return Err((
            StatusCode::BAD_REQUEST,
            format!("Input file '{label}' contains NUL bytes and is not a valid text deck"),
        ));
    }
    String::from_utf8(bytes).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            format!("Input file '{label}' is not valid UTF-8 text"),
        )
    })
}

/// `GET /api/upstream-rt/status`
pub async fn upstream_rt_status_handler(
    State(state): State<AppState>,
    Query(query): Query<StatusQuery>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let groups = state
        .envs
        .managed_groups(SUPPORTED_RT_ENGINES.iter().copied());
    if !query.refresh {
        let guard = status_cache().lock().await;
        if let Some((ts, g, cached)) = guard.as_ref() {
            if ts.elapsed() < STATUS_CACHE_TTL && *g == groups {
                return (StatusCode::OK, Json(cached.clone())).into_response();
            }
        }
    }

    let default_python = resolve_python_executable();
    let status =
        match invoke_rt_worker((&default_python, None), "status", None, worker_limit()).await {
            Ok(bytes) => Ok(overlay_managed_status(bytes, &groups).await),
            Err(e) => Err(e),
        };
    match status {
        Ok(bytes) => match serde_json::from_slice::<UpstreamRtStatusResponse>(&bytes) {
            Ok(parsed) => {
                let mut guard = status_cache().lock().await;
                *guard = Some((Instant::now(), groups, parsed.clone()));
                (StatusCode::OK, Json(parsed)).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to parse upstream RT status response: {e}")
                })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// Engines that run in an installed managed env (PyNeb in `cgm`) report that env; the summary
/// fields follow. Returns the worker bytes unchanged when no env applies.
async fn overlay_managed_status(bytes: Vec<u8>, groups: &[(&'static str, String)]) -> Vec<u8> {
    if groups.is_empty() {
        return bytes;
    }
    let Ok(mut val) = serde_json::from_slice::<serde_json::Value>(&bytes) else {
        return bytes;
    };
    for (g, py) in groups {
        let probe = invoke_rt_worker((py, Some(g)), "status", None, worker_limit())
            .await
            .map_err(|(_, e)| e)
            .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()));
        crate::envs::overlay_status_rows(
            &mut val,
            &probe,
            g,
            ("engines", "id", "available"),
            crate::envs::group_for_toolkit,
        );
    }
    let available: Vec<String> = val["engines"]
        .as_array()
        .map(|a| {
            a.iter()
                .filter(|e| e["available"] == true)
                .filter_map(|e| e["id"].as_str().map(str::to_string))
                .collect()
        })
        .unwrap_or_default();
    val["any_upstream_available"] = serde_json::json!(!available.is_empty());
    // Same wording as the worker's `status`, so the message never names an engine the rows deny.
    val["message"] = serde_json::json!(if available.is_empty() {
        "No upstream RT/photoionization binaries or packages found in PATH/Python; \
         native deck generation and analytical physics preview are ready."
            .to_string()
    } else {
        format!(
            "Detected upstream RT/photoionization backends: {}.",
            available.join(", ")
        )
    });
    serde_json::to_vec(&val).unwrap_or(bytes)
}

/// `POST /api/upstream-rt/generate-deck`
pub async fn upstream_rt_generate_deck_handler(
    State(state): State<AppState>,
    Json(req): Json<GenerateDeckRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let validated = match validate_deck_params(&req) {
        Ok(v) => v,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let payload = match serde_json::to_vec(&validated) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    // Writing a deck needs no toolkit: the default interpreter, as before.
    let default_python = resolve_python_executable();
    match invoke_rt_worker(
        (&default_python, None),
        "generate-deck",
        Some(&payload),
        worker_limit(),
    )
    .await
    {
        Ok(bytes) => match serde_json::from_slice::<GenerateDeckResponse>(&bytes) {
            Ok(resp) => (StatusCode::OK, Json(resp)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to parse generated deck response: {e}")
                })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-rt/upload-input` — validate & parse browser-uploaded decks,
/// PyNeb observed line-flux CSVs, or RADMC-3D `spectrum.out` files.
pub async fn upstream_rt_upload_input_handler(
    State(state): State<AppState>,
    Json(req): Json<UploadRtInputRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let kind = req.kind.trim().to_ascii_lowercase();
    if !matches!(kind.as_str(), "auto" | "deck" | "observed_lines" | "spectrum_out") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "kind must be one of: auto, deck, observed_lines, spectrum_out"
            })),
        )
            .into_response();
    }
    if req.content.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded content must not be empty" })),
        )
            .into_response();
    }
    if req.content.len() > MAX_DECK_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("Uploaded file exceeds maximum allowed size ({MAX_DECK_BYTES} bytes)")
            })),
        )
            .into_response();
    }
    if req.content.as_bytes().contains(&0) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded file contains forbidden NUL byte" })),
        )
            .into_response();
    }

    let worker_req = serde_json::json!({
        "file_name": req.file_name,
        "content": req.content,
        "kind": kind,
    });
    let payload = match serde_json::to_vec(&worker_req) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    let default_python = resolve_python_executable();
    match invoke_rt_worker(
        (&default_python, None),
        "upload-input",
        Some(&payload),
        worker_limit(),
    )
    .await
    {
        Ok(bytes) => match serde_json::from_slice::<Value>(&bytes) {
            Ok(val) => (StatusCode::OK, Json(val)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to parse upload-input response: {e}")
                })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-rt/run`
pub async fn upstream_rt_run_handler(
    State(state): State<AppState>,
    Json(mut req): Json<RunRtRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    req.params.engine = req.engine.clone();
    let validated_params = match validate_deck_params(&req.params) {
        Ok(v) => v,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let resolved_deck: Option<String> = if let Some(ref raw_path) = req.input_file_path {
        let trimmed = raw_path.trim();
        if !trimmed.is_empty() {
            match read_confined_input_file(trimmed, state.cache.root()) {
                Ok(text) => Some(text),
                Err((status, msg)) => {
                    return (status, Json(serde_json::json!({ "error": msg }))).into_response();
                }
            }
        } else {
            None
        }
    } else {
        None
    };

    let final_deck = match resolved_deck {
        Some(text) => Some(text),
        None => match req.deck_text {
            Some(ref d) if !d.trim().is_empty() => {
                if d.len() > MAX_DECK_BYTES {
                    return (
                        StatusCode::PAYLOAD_TOO_LARGE,
                        Json(serde_json::json!({
                            "error": format!("Deck exceeds maximum allowed size ({MAX_DECK_BYTES} bytes)")
                        })),
                    )
                        .into_response();
                }
                if d.as_bytes().contains(&0) {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": "Deck contains forbidden NUL byte"
                        })),
                    )
                        .into_response();
                }
                Some(d.clone())
            }
            _ => None,
        },
    };

    if req.observed_lines.len() > 256 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "At most 256 observed emission lines are supported per run"
            })),
        )
            .into_response();
    }
    for (idx, line) in req.observed_lines.iter().enumerate() {
        if !line.wavelength_aa.is_finite()
            || !line.flux.is_finite()
            || line.wavelength_aa <= 0.0
            || line.flux <= 0.0
        {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Observed line #{idx} must have finite positive wavelength_aa and flux")
                })),
            )
                .into_response();
        }
    }
    if let Some(ref spec_txt) = req.observed_spectrum_text {
        if spec_txt.len() > MAX_DECK_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({
                    "error": format!("observed_spectrum_text exceeds maximum size ({MAX_DECK_BYTES} bytes)")
                })),
            )
                .into_response();
        }
        if spec_txt.as_bytes().contains(&0) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "observed_spectrum_text contains forbidden NUL byte"
                })),
            )
                .into_response();
        }
    }

    let worker_req = serde_json::json!({
        "engine": validated_params.engine,
        "prefer_upstream": req.prefer_upstream,
        "deck_text": final_deck,
        "observed_lines": req.observed_lines,
        "observed_spectrum_text": req.observed_spectrum_text,
        "smart_params": req.smart_params,
        "params": validated_params,
    });

    let payload = match serde_json::to_vec(&worker_req) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    let (python, group) = state.envs.toolkit_python(
        &req.engine.trim().to_ascii_lowercase(),
        resolve_python_executable,
    );
    match invoke_rt_worker((&python, group), "run", Some(&payload), run_limit()).await {
        Ok(bytes) => match serde_json::from_slice::<RunRtResponse>(&bytes) {
            Ok(mut resp) => {
                resp.env_group = group.map(str::to_string);
                (StatusCode::OK, Json(resp)).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Failed to parse upstream RT run response: {e}")
                })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use tower::ServiceExt;

    #[tokio::test]
    async fn a_failed_env_probe_leaves_no_message_naming_the_engine() {
        let base = serde_json::json!({
            "engines": [{ "id": "pyneb", "available": true, "version": "1.1.32" }],
            "any_upstream_available": true,
            "message": "Detected upstream RT/photoionization backends: pyneb.",
        });
        let groups = [("cgm", "/nonexistent/halosight-test/python".to_string())];
        let out = overlay_managed_status(serde_json::to_vec(&base).unwrap(), &groups).await;
        let v: serde_json::Value = serde_json::from_slice(&out).unwrap();
        assert_eq!(v["engines"][0]["available"], false);
        assert_eq!(v["any_upstream_available"], false);
        assert!(
            !v["message"].as_str().unwrap().contains("pyneb"),
            "{}",
            v["message"]
        );
    }

    #[test]
    fn validate_deck_params_accepts_valid_and_rejects_injection() {
        let ok = GenerateDeckRequest::default();
        assert!(validate_deck_params(&ok).is_ok());

        let bad_name = GenerateDeckRequest {
            model_name: "foo; rm -rf /".to_string(),
            ..Default::default()
        };
        assert!(validate_deck_params(&bad_name).is_err());

        let bad_engine = GenerateDeckRequest {
            engine: "bash".to_string(),
            ..Default::default()
        };
        assert!(validate_deck_params(&bad_engine).is_err());

        let bad_nan = GenerateDeckRequest {
            log_u: f64::NAN,
            ..Default::default()
        };
        assert!(validate_deck_params(&bad_nan).is_err());

        let bad_range = GenerateDeckRequest {
            log_hden: 99.0,
            ..Default::default()
        };
        assert!(validate_deck_params(&bad_range).is_err());
    }

    #[tokio::test]
    async fn api_upstream_rt_status_and_generate_deck_contract() {
        let state = AppState::new(std::env::temp_dir(), std::env::temp_dir());
        let app = crate::build_router(state);

        // 1. GET /api/upstream-rt/status
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/upstream-rt/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let status: UpstreamRtStatusResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(status.engines.len(), 7);
        assert!(status.engines.iter().any(|e| e.id == "cloudy"));
        assert!(status.engines.iter().any(|e| e.id == "pyneb"));
        assert!(status.engines.iter().any(|e| e.id == "radmc3d"));
        assert!(status.engines.iter().any(|e| e.id == "rascas"));
        assert!(status.engines.iter().any(|e| e.id == "powderday"));
        assert!(status.engines.iter().any(|e| e.id == "thor"));
        assert!(status.engines.iter().any(|e| e.id == "smart"));

        // 2. POST /api/upstream-rt/generate-deck (CLOUDY c23)
        let deck_req = serde_json::json!({
            "engine": "cloudy",
            "cloudy_version": "c23",
            "model_name": "cgm_test_01",
            "log_hden": -2.5,
            "log_u": -1.8,
            "log_z_solar": -0.7,
            "redshift": 0.5
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/generate-deck")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&deck_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let deck: GenerateDeckResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(deck.engine, "cloudy");
        assert_eq!(deck.filename, "cloudy.in");
        assert!(deck.deck_text.contains("hden -2.500 log"));
        assert!(
            !deck.deck_text.contains("ionization parameter"),
            "HM12 deck must not emit conflicting ionization parameter card"
        );
        assert!(deck.deck_text.contains("table HM12 redshift 0.500 factor="));

        // 3. POST /api/upstream-rt/generate-deck rejects shell injection in model_name
        let bad_req = serde_json::json!({
            "engine": "cloudy",
            "model_name": "evil$(whoami)"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/generate-deck")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&bad_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn api_upstream_rt_run_and_path_confinement_contract() {
        let state = AppState::new(std::env::temp_dir(), std::env::temp_dir());
        let app = crate::build_router(state);

        // 1. Run with valid parameters (preview/upstream provenance)
        let run_req = serde_json::json!({
            "engine": "pyneb",
            "prefer_upstream": false,
            "params": {
                "engine": "pyneb",
                "temperature_k": 11500.0,
                "electron_density_cm3": 250.0,
                "log_z_solar": -0.2
            }
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/run")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&run_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 2 * 1024 * 1024)
            .await
            .unwrap();
        let result: RunRtResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(result.engine, "pyneb");
        assert!(result.engine_mode == "upstream" || result.engine_mode == "builtin_preview");
        assert!(!result.cooling_curve.is_empty());
        assert!(!result.line_ratios.is_empty());
        assert!(!result.emergent_spectrum.is_empty());
        assert!(!result.reproducible_script.is_empty());

        // 2. Reject path traversal in input_file_path
        let traversal_req = serde_json::json!({
            "engine": "cloudy",
            "input_file_path": "../../../etc/passwd"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/run")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&traversal_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::FORBIDDEN);

        // 3. Upload observed lines CSV via /api/upstream-rt/upload-input
        let upload_req = serde_json::json!({
            "file_name": "nebula.csv",
            "kind": "auto",
            "content": "line_id,wavelength_aa,flux\nOIII_4363,4363.21,0.08\nOIII_5007,5006.84,5.2\n"
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/upload-input")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&upload_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let up_json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(up_json["detected_kind"], "observed_lines");
        assert_eq!(up_json["count"], 2);

        // 4. Run radmc3d engine and verify honest provenance fields
        let r3d_req = serde_json::json!({
            "engine": "radmc3d",
            "prefer_upstream": false,
            "params": { "engine": "radmc3d", "inclination_deg": 35.0 }
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/run")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&r3d_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 2 * 1024 * 1024)
            .await
            .unwrap();
        let r3d_res: RunRtResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(r3d_res.engine, "radmc3d");
        assert_eq!(r3d_res.engine_mode, "builtin_preview");
        assert!(r3d_res
            .engine_label
            .as_deref()
            .unwrap_or("")
            .contains("Analytical Preview"));
        assert!(!r3d_res.engine_steps.is_empty());

        // 5. Run smart engine with smart_params forwarding
        let smart_req = serde_json::json!({
            "engine": "smart",
            "prefer_upstream": false,
            "smart_params": {
                "preset_id": "ceers_obscured_agn",
                "redshift": 2.4,
                "n_walkers": 16,
                "n_steps": 320,
                "seed": 42,
                "initial_params": {
                    "log10_m_star": 10.65,
                    "log10_sfr": 2.05,
                    "f_agn": 0.42,
                    "tau_v": 5.2,
                    "inclination_deg": 72.0
                }
            },
            "params": { "engine": "smart", "model_name": "ceers_obscured_agn", "redshift": 2.4 }
        });
        let smart_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/run")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&smart_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(smart_resp.status(), StatusCode::OK);
        let smart_body = axum::body::to_bytes(smart_resp.into_body(), 2 * 1024 * 1024)
            .await
            .unwrap();
        let smart_res: RunRtResponse = serde_json::from_slice(&smart_body).unwrap();
        assert_eq!(smart_res.engine, "smart");
        assert_eq!(smart_res.engine_mode, "builtin_preview");
        assert!(smart_res.deck_text.contains("preset_id: ceers_obscured_agn"));
        assert!(smart_res.deck_text.contains("n_walkers: 16"));

        // 6. Run cloudy engine on /api/upstream-rt/run and verify non-conflicting HM12 deck & provenance
        let cloudy_req = serde_json::json!({
            "engine": "cloudy",
            "prefer_upstream": false,
            "params": {
                "engine": "cloudy",
                "radiation_field": "hm12",
                "model_name": "cgm_hm12_check",
                "redshift": 0.5,
                "log_hden": -3.0,
                "log_z_solar": -0.5
            }
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-rt/run")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::to_vec(&cloudy_req).unwrap()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = axum::body::to_bytes(resp.into_body(), 2 * 1024 * 1024)
            .await
            .unwrap();
        let cl_res: RunRtResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(cl_res.engine, "cloudy");
        assert_eq!(cl_res.engine_mode, "builtin_preview");
        assert!(cl_res.deck_text.contains("table HM12 redshift 0.500"));
        assert!(
            !cl_res.deck_text.contains("ionization parameter"),
            "HM12 deck from /api/upstream-rt/run must not emit conflicting ionization parameter card:\n{}",
            cl_res.deck_text
        );
        assert!(!cl_res.cooling_curve.is_empty());
        assert!(!cl_res.line_ratios.is_empty());
    }
}
