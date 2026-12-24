//! Phase B4: Axum HTTP handlers for the Real Upstream Galactic Dynamics & Dark Matter
//! Halo Workbench Wrapper (`Agama`, `galax`, `gala`, `galpy`, `halox`, `colossus`).
//!
//! Routes wired in `crates/cgs-server/src/lib.rs`:
//! - `GET  /api/upstream-dynamics/status`  — probes real installed versions of upstream
//!   dynamics & cosmology Python packages (`agama`, `galax`, `gala`, `galpy`, `halox`,
//!   `colossus`, `jax`, `astropy`).
//! - `POST /api/upstream-dynamics/load-ic` — path-confined loader for user-supplied local
//!   CSV/TSV/DAT/FITS initial conditions (`x,y,z,vx,vy,vz` or `ra,dec,dist,pmra,pmdec,rv`).
//! - `POST /api/upstream-dynamics/run`     — runs multi-component potential composition,
//!   orbit integration, action-angle `(J_R, L_z, J_z)`, tidal stream generation, or HMF
//!   curves using the real upstream library when present, falling back cleanly with
//!   `engine_mode: "upstream" | "builtin_preview"` provenance + reproducible Python script.

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::{Duration, Instant};
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::{Mutex, Semaphore};

use crate::toolkit_guard::COLD_START_TIMEOUT_SECS;
use crate::{resolve_python_executable, security, AppState};

/// Maximum concurrent CPU-bound dynamics runs allowed across requests.
const MAX_CONCURRENT_DYNAMICS_RUNS: usize = 4;
/// Maximum allowed galactocentric position coordinate magnitude (kpc).
const MAX_IC_POS_KPC: f64 = 1.0e5;
/// Maximum allowed galactocentric velocity coordinate magnitude (km/s).
const MAX_IC_VEL_KMS: f64 = 1.0e5;

/// Minimal allowlisted host environment variables forwarded to the Python dynamics worker.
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
    "PYTHONPATH",
];

fn dynamics_run_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_DYNAMICS_RUNS))
}

const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
/// Wait for a free worker slot before 429. Unit tests share the slots and only need a hang guard.
const SEMAPHORE_ACQUIRE_TIMEOUT: Duration = Duration::from_secs(if cfg!(test) { 3600 } else { 3 });

/// Cached status with the managed envs it was probed in, so an env install or removal is seen
/// at once rather than after the TTL.
type StatusCacheEntry = (Instant, Vec<(&'static str, String)>, serde_json::Value);

fn status_cache() -> &'static Mutex<Option<StatusCacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<StatusCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

#[derive(Debug, Deserialize, Default)]
pub struct DynamicsStatusQuery {
    #[serde(default)]
    pub refresh: bool,
}

/// Supported initial-condition table extensions for `/api/upstream-dynamics/load-ic`.
const ALLOWED_IC_EXTENSIONS: &[&str] = &["csv", "tsv", "dat", "txt", "fits", "fit"];
/// Maximum initial-condition file size accepted by `/api/upstream-dynamics/load-ic` (25 MiB).
const MAX_IC_FILE_BYTES: u64 = 25 * 1024 * 1024;
/// Maximum stdout bytes read from `scripts/upstream_dynamics_worker.py` (8 MiB).
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
/// Maximum stderr bytes read from `scripts/upstream_dynamics_worker.py` (64 KiB).
const MAX_WORKER_STDERR_BYTES: usize = 64 * 1024;

/// Timeout for dynamics / stream / HMF execution.
const RUN_TIMEOUT_SECS: u64 = 60;

const VALID_ENGINES: &[&str] = &[
    "agama", "galax", "gala", "galpy", "halox", "colossus", "emcee", "dynesty", "auto",
];
const VALID_WORKFLOWS: &[&str] = &["orbit", "actions", "stream", "potential", "hmf", "fit"];
/// Maximum uploaded inline CSV/TSV/DAT table size (4 MiB).
const MAX_UPLOAD_IC_BYTES: usize = 4 * 1024 * 1024;
const VALID_COMPONENT_KINDS: &[&str] = &[
    "nfw",
    "miyamoto_nagai",
    "hernquist",
    "plummer",
    "isothermal",
    "jaffe",
];
const VALID_HMF_MODELS: &[&str] = &["tinker08", "tinker10", "sheth99", "watson13", "press74"];
const VALID_MDEFS: &[&str] = &["200m", "200c", "500c", "vir"];
const VALID_CONC_MODELS: &[&str] = &["diemer19", "dutton14"];
const VALID_MASS_UNITS: &[&str] = &["msun", "msun_h"];

#[derive(Debug, Clone, Deserialize)]
pub struct LoadIcRequest {
    pub path: String,
    #[serde(default = "default_frame")]
    pub frame: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct UploadIcRequest {
    #[serde(default = "default_upload_filename")]
    pub file_name: String,
    pub content: String,
    #[serde(default = "default_frame")]
    pub frame: String,
}

fn default_upload_filename() -> String {
    "uploaded_ic.csv".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedRotationPoint {
    pub r_kpc: f64,
    pub v_circ_kms: f64,
    pub v_err_kms: f64,
}

fn default_frame() -> String {
    "auto".to_string()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PotentialComponentSpec {
    #[serde(default)]
    pub name: Option<String>,
    pub kind: String,
    pub mass_msun: f64,
    pub scale_a_kpc: f64,
    #[serde(default)]
    pub scale_b_kpc: f64,
    #[serde(default)]
    pub concentration: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InitialConditionSpec {
    #[serde(default)]
    pub label: Option<String>,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmologySpec {
    #[serde(default)]
    pub z: f64,
    #[serde(default = "default_log10_m_min")]
    pub log10_m_min: f64,
    #[serde(default = "default_log10_m_max")]
    pub log10_m_max: f64,
    #[serde(default = "default_n_mass_bins")]
    pub n_mass_bins: usize,
    #[serde(default = "default_hmf_model")]
    pub hmf_model: String,
    #[serde(default = "default_mdef")]
    pub mdef: String,
    #[serde(default = "default_omega_m")]
    pub omega_m: f64,
    #[serde(default = "default_omega_b")]
    pub omega_b: f64,
    #[serde(default = "default_h")]
    pub h: f64,
    #[serde(default = "default_sigma8")]
    pub sigma8: f64,
    #[serde(default = "default_n_s")]
    pub n_s: f64,
    #[serde(default = "default_conc_model")]
    pub conc_model: String,
    #[serde(default = "default_include_bao")]
    pub include_bao: bool,
    #[serde(default = "default_mass_unit")]
    pub mass_unit: String,
}

fn default_log10_m_min() -> f64 {
    10.0
}
fn default_log10_m_max() -> f64 {
    15.2
}
fn default_n_mass_bins() -> usize {
    40
}
fn default_hmf_model() -> String {
    "tinker08".to_string()
}
fn default_mdef() -> String {
    "200m".to_string()
}
fn default_omega_m() -> f64 {
    0.3153
}
fn default_omega_b() -> f64 {
    0.0493
}
fn default_h() -> f64 {
    0.6736
}
fn default_sigma8() -> f64 {
    0.8111
}
fn default_n_s() -> f64 {
    0.9649
}
fn default_conc_model() -> String {
    "diemer19".to_string()
}
fn default_include_bao() -> bool {
    true
}
fn default_mass_unit() -> String {
    "msun".to_string()
}

impl Default for CosmologySpec {
    fn default() -> Self {
        Self {
            z: 0.0,
            log10_m_min: default_log10_m_min(),
            log10_m_max: default_log10_m_max(),
            n_mass_bins: default_n_mass_bins(),
            hmf_model: default_hmf_model(),
            mdef: default_mdef(),
            omega_m: default_omega_m(),
            omega_b: default_omega_b(),
            h: default_h(),
            sigma8: default_sigma8(),
            n_s: default_n_s(),
            conc_model: default_conc_model(),
            include_bao: default_include_bao(),
            mass_unit: default_mass_unit(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamDynamicsRunRequest {
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default = "default_workflow")]
    pub workflow: String,
    #[serde(default)]
    pub potential_components: Vec<PotentialComponentSpec>,
    #[serde(default)]
    pub initial_conditions: Vec<InitialConditionSpec>,
    #[serde(default = "default_t_max_gyr")]
    pub t_max_gyr: f64,
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    #[serde(default = "default_n_stream_particles")]
    pub n_stream_particles: usize,
    #[serde(default = "default_progenitor_mass_msun")]
    pub progenitor_mass_msun: f64,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub cosmology: CosmologySpec,
    #[serde(default)]
    pub observed_rotation_curve: Vec<ObservedRotationPoint>,
    #[serde(default = "default_n_walkers")]
    pub n_walkers: usize,
    #[serde(default = "default_n_live")]
    pub n_live: usize,
}

fn default_n_walkers() -> usize {
    16
}
fn default_n_live() -> usize {
    80
}

fn default_engine() -> String {
    "agama".to_string()
}
fn default_workflow() -> String {
    "orbit".to_string()
}
fn default_t_max_gyr() -> f64 {
    1.5
}
fn default_n_steps() -> usize {
    360
}
fn default_n_stream_particles() -> usize {
    220
}
fn default_progenitor_mass_msun() -> f64 {
    2.0e4
}
fn default_seed() -> u64 {
    42
}

/// Locate `scripts/upstream_dynamics_worker.py` (or a configured test override).
pub fn locate_worker_script() -> Result<PathBuf, String> {
    if let Ok(override_path) = std::env::var("CGS_UPSTREAM_DYNAMICS_WORKER") {
        let p = PathBuf::from(override_path.trim());
        if p.is_file() {
            return Ok(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("upstream_dynamics_worker.py");
    for candidate in candidates {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(
        "Could not locate scripts/upstream_dynamics_worker.py; set CGS_UPSTREAM_DYNAMICS_WORKER"
            .to_string(),
    )
}

/// Validate a `UpstreamDynamicsRunRequest` before spawning Python.
pub fn validate_run_request(req: &UpstreamDynamicsRunRequest) -> Result<(), String> {
    let engine = req.engine.trim().to_ascii_lowercase();
    if !VALID_ENGINES.contains(&engine.as_str()) {
        return Err(format!(
            "Unsupported engine '{}'; expected one of: {}",
            req.engine,
            VALID_ENGINES.join(", ")
        ));
    }
    let workflow = req.workflow.trim().to_ascii_lowercase();
    if !VALID_WORKFLOWS.contains(&workflow.as_str()) {
        return Err(format!(
            "Unsupported workflow '{}'; expected one of: {}",
            req.workflow,
            VALID_WORKFLOWS.join(", ")
        ));
    }
    if !req.t_max_gyr.is_finite() || !(0.05..=10.0).contains(&req.t_max_gyr) {
        return Err("t_max_gyr must be finite and within [0.05, 10.0] Gyr".to_string());
    }
    if !(32..=2000).contains(&req.n_steps) {
        return Err("n_steps must be within [32, 2000]".to_string());
    }
    if !(20..=1000).contains(&req.n_stream_particles) {
        return Err("n_stream_particles must be within [20, 1000]".to_string());
    }
    if !req.progenitor_mass_msun.is_finite()
        || !(1.0e2..=1.0e11).contains(&req.progenitor_mass_msun)
    {
        return Err("progenitor_mass_msun must be finite and within [1e2, 1e11] Msun".to_string());
    }
    if req.potential_components.len() > 8 {
        return Err("At most 8 potential components are supported".to_string());
    }
    for (idx, comp) in req.potential_components.iter().enumerate() {
        let kind = comp.kind.trim().to_ascii_lowercase();
        if !VALID_COMPONENT_KINDS.contains(&kind.as_str()) {
            return Err(format!(
                "Component #{idx} has unsupported kind '{}'",
                comp.kind
            ));
        }
        if !comp.mass_msun.is_finite() || comp.mass_msun <= 0.0 || comp.mass_msun > 1.0e16 {
            return Err(format!(
                "Component #{idx} mass_msun must be finite and in (0, 1e16]"
            ));
        }
        if !comp.scale_a_kpc.is_finite() || comp.scale_a_kpc <= 0.0 || comp.scale_a_kpc > 1.0e4 {
            return Err(format!(
                "Component #{idx} scale_a_kpc must be finite and in (0, 1e4]"
            ));
        }
        if !comp.scale_b_kpc.is_finite() || comp.scale_b_kpc < 0.0 || comp.scale_b_kpc > 1.0e4 {
            return Err(format!(
                "Component #{idx} scale_b_kpc must be finite and in [0, 1e4]"
            ));
        }
        if let Some(c) = comp.concentration {
            if !c.is_finite() || !(1.0..=100.0).contains(&c) {
                return Err(format!(
                    "Component #{idx} concentration must be finite and in [1, 100]"
                ));
            }
        }
    }
    if req.initial_conditions.len() > 256 {
        return Err("At most 256 initial-condition orbits can be integrated per run".to_string());
    }
    for (idx, ic) in req.initial_conditions.iter().enumerate() {
        let pos_vals = [ic.x_kpc, ic.y_kpc, ic.z_kpc];
        let vel_vals = [ic.vx_kms, ic.vy_kms, ic.vz_kms];
        if !pos_vals.iter().all(|v| v.is_finite()) || !vel_vals.iter().all(|v| v.is_finite()) {
            return Err(format!(
                "Initial condition #{idx} contains non-finite coordinates"
            ));
        }
        if pos_vals.iter().any(|v| v.abs() > MAX_IC_POS_KPC) {
            return Err(format!(
                "Initial condition #{idx} position exceeds physical bound |x,y,z| <= {MAX_IC_POS_KPC} kpc"
            ));
        }
        if vel_vals.iter().any(|v| v.abs() > MAX_IC_VEL_KMS) {
            return Err(format!(
                "Initial condition #{idx} velocity exceeds physical bound |vx,vy,vz| <= {MAX_IC_VEL_KMS} km/s"
            ));
        }
    }

    let c = &req.cosmology;
    if !c.z.is_finite() || !(0.0..=15.0).contains(&c.z) {
        return Err("cosmology.z must be finite and within [0.0, 15.0]".to_string());
    }
    if !c.log10_m_min.is_finite()
        || !c.log10_m_max.is_finite()
        || c.log10_m_min < 6.0
        || c.log10_m_max > 17.0
        || c.log10_m_max <= c.log10_m_min + 0.5
    {
        return Err("cosmology mass range must satisfy 6 <= log10_m_min < log10_m_max <= 17".to_string());
    }
    if !(12..=128).contains(&c.n_mass_bins) {
        return Err("cosmology.n_mass_bins must be within [12, 128]".to_string());
    }
    let hmf_model = c.hmf_model.trim().to_ascii_lowercase();
    if !VALID_HMF_MODELS.contains(&hmf_model.as_str()) {
        return Err(format!("Unsupported hmf_model '{}'", c.hmf_model));
    }
    let mdef = c.mdef.trim().to_ascii_lowercase();
    if !VALID_MDEFS.contains(&mdef.as_str()) {
        return Err(format!("Unsupported mdef '{}'", c.mdef));
    }
    if !c.omega_m.is_finite() || !(0.10..=0.60).contains(&c.omega_m) {
        return Err("cosmology.omega_m must be finite and within [0.10, 0.60]".to_string());
    }
    if !c.omega_b.is_finite() || !(0.01..=0.12).contains(&c.omega_b) {
        return Err("cosmology.omega_b must be finite and within [0.01, 0.12]".to_string());
    }
    if c.omega_b >= c.omega_m - 0.01 {
        return Err("cosmology.omega_b must be less than omega_m - 0.01".to_string());
    }
    if !c.h.is_finite() || !(0.45..=0.95).contains(&c.h) {
        return Err("cosmology.h must be finite and within [0.45, 0.95]".to_string());
    }
    if !c.sigma8.is_finite() || !(0.40..=1.30).contains(&c.sigma8) {
        return Err("cosmology.sigma8 must be finite and within [0.40, 1.30]".to_string());
    }
    if !c.n_s.is_finite() || !(0.80..=1.15).contains(&c.n_s) {
        return Err("cosmology.n_s must be finite and within [0.80, 1.15]".to_string());
    }
    let conc_model = c.conc_model.trim().to_ascii_lowercase();
    if !VALID_CONC_MODELS.contains(&conc_model.as_str()) {
        return Err(format!("Unsupported conc_model '{}'", c.conc_model));
    }
    let mass_unit = c.mass_unit.trim().to_ascii_lowercase();
    if !VALID_MASS_UNITS.contains(&mass_unit.as_str()) {
        return Err(format!("Unsupported mass_unit '{}'", c.mass_unit));
    }

    if req.observed_rotation_curve.len() > 2000 {
        return Err("At most 2000 observed rotation-curve points are supported".to_string());
    }
    for (idx, pt) in req.observed_rotation_curve.iter().enumerate() {
        if !pt.r_kpc.is_finite()
            || !pt.v_circ_kms.is_finite()
            || !pt.v_err_kms.is_finite()
            || pt.r_kpc <= 0.0
            || pt.r_kpc > 1.0e4
            || pt.v_circ_kms < 0.0
            || pt.v_circ_kms > 1.0e4
            || pt.v_err_kms <= 0.0
            || pt.v_err_kms > 1.0e4
        {
            return Err(format!(
                "Observed rotation-curve point #{idx} has invalid or non-finite values"
            ));
        }
    }
    if !(8..=128).contains(&req.n_walkers) {
        return Err("n_walkers must be within [8, 128]".to_string());
    }
    if !(40..=250).contains(&req.n_live) {
        return Err("n_live must be within [40, 250]".to_string());
    }

    Ok(())
}

/// Toolkit a run uses: `auto` is resolved as the worker does (colossus for HMF, emcee for fit, else agama).
fn run_toolkit(req: &UpstreamDynamicsRunRequest) -> String {
    let engine = req.engine.trim().to_ascii_lowercase();
    match engine.as_str() {
        "auto" if req.workflow.trim().eq_ignore_ascii_case("hmf") => "colossus".into(),
        "auto" if req.workflow.trim().eq_ignore_ascii_case("fit") => "emcee".into(),
        "auto" => "agama".into(),
        _ => engine,
    }
}

/// Status rows that name a run engine (or managed runtime dependency like `jax`) follow its env.
fn engine_group(name: &str) -> Option<&'static str> {
    (VALID_ENGINES.contains(&name) || name == "jax")
        .then(|| crate::envs::group_for_toolkit(name))
        .flatten()
}

fn limit_secs(subcommand: &str) -> u64 {
    if subcommand == "run" { RUN_TIMEOUT_SECS } else { COLD_START_TIMEOUT_SECS }
}

/// `python` is the interpreter and its managed env group (`None`: the default interpreter).
async fn run_worker_command(
    python: (&str, Option<&str>),
    subcommand: &str,
    stdin_json: Option<String>,
) -> Result<serde_json::Value, (StatusCode, String)> {
    run_worker_command_with_semaphore(
        python,
        subcommand,
        stdin_json,
        crate::toolkit_guard::worker_timeout(limit_secs(subcommand)),
        dynamics_run_semaphore(),
        SEMAPHORE_ACQUIRE_TIMEOUT,
    )
    .await
}

async fn run_worker_command_with_semaphore(
    (python, group): (&str, Option<&str>),
    subcommand: &str,
    stdin_json: Option<String>,
    limit: Duration,
    semaphore: &Semaphore,
    acquire_timeout: Duration,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let _permit = tokio::time::timeout(acquire_timeout, semaphore.acquire())
        .await
        .map_err(|_| {
            (
                StatusCode::TOO_MANY_REQUESTS,
                "Upstream dynamics worker busy; retry shortly".to_string(),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "Dynamics worker concurrency limiter unavailable".to_string(),
            )
        })?;

    let script = locate_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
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
    for var in ALLOWED_WORKER_ENV_VARS {
        if let Some(val) = std::env::var_os(var) {
            cmd.env(var, val);
        }
    }
    cmd.env("MPLBACKEND", "Agg");
    crate::envs::isolate_managed_python(&mut cmd, group);

    #[cfg(unix)]
    {
        cmd.process_group(0);
    }

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to launch upstream dynamics worker: {e}"),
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

    let work = async {
        let write_fut = async {
            if let (Some(body), Some(mut stdin)) = (stdin_json, stdin_pipe) {
                let _ = stdin.write_all(body.as_bytes()).await;
                let _ = stdin.shutdown().await;
            }
        };
        let (_, out_res, err_res, status_res) = tokio::join!(
            write_fut,
            crate::upstream_runner::read_bounded_and_drain(stdout_pipe, MAX_WORKER_STDOUT_BYTES),
            crate::upstream_runner::read_bounded_and_drain(stderr_pipe, MAX_WORKER_STDERR_BYTES),
            child.wait()
        );
        (out_res, err_res, status_res)
    };

    let (out_res, err_res, status_res) =
        match tokio::time::timeout(limit, work).await {
            Ok(tuple) => {
                pg_guard.disarm();
                tuple
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    format!("Upstream dynamics worker timed out after {}s", limit.as_secs()),
                ));
            }
        };

    let status = status_res.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Worker wait error: {e}"),
        )
    })?;
    let (stdout_bytes, stdout_truncated) = out_res.unwrap_or_default();
    let (stderr_bytes, _) = err_res.unwrap_or_default();

    if !status.success() {
        let err_msg = String::from_utf8_lossy(&stderr_bytes).trim().to_string();
        let detail = if err_msg.is_empty() {
            format!("Worker exited with status {status}")
        } else {
            err_msg
        };
        let code = if status.code() == Some(1) {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return Err((code, detail));
    }

    if stdout_truncated || stdout_bytes.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Upstream dynamics worker output exceeded 8 MiB safety cap".to_string(),
        ));
    }

    serde_json::from_slice(&stdout_bytes).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Invalid JSON returned by upstream dynamics worker: {e}"),
        )
    })
}

/// `GET /api/upstream-dynamics/status`
pub async fn status_handler(
    State(state): State<AppState>,
    Query(query): Query<DynamicsStatusQuery>,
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
        .managed_groups(VALID_ENGINES.iter().copied().chain(std::iter::once("jax")));
    if !query.refresh {
        let guard = status_cache().lock().await;
        if let Some((ts, g, cached)) = guard.as_ref() {
            if ts.elapsed() < STATUS_CACHE_TTL && *g == groups {
                return (StatusCode::OK, Json(cached.clone())).into_response();
            }
        }
    }

    let default_python = resolve_python_executable();
    match run_worker_command((&default_python, None), "status", None).await {
        Ok(mut val) => {
            // Rows of engines that run in an installed managed env describe that env.
            for (g, py) in &groups {
                let probe = run_worker_command((py, Some(g)), "status", None)
                    .await
                    .map_err(|(_, e)| e);
                crate::envs::overlay_status_rows(
                    &mut val,
                    &probe,
                    g,
                    ("libraries", "name", "installed"),
                    engine_group,
                );
            }
            if !groups.is_empty() {
                let any = val["libraries"].as_array().is_some_and(|rows| {
                    rows.iter().any(|r| {
                        r["installed"] == true
                            && r["name"]
                                .as_str()
                                .is_some_and(|n| VALID_ENGINES.contains(&n))
                    })
                });
                val["any_upstream_installed"] = serde_json::json!(any);
            }
            let mut guard = status_cache().lock().await;
            *guard = Some((Instant::now(), groups, val.clone()));
            (StatusCode::OK, Json(val)).into_response()
        }
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-dynamics/load-ic`
pub async fn load_ic_handler(
    State(state): State<AppState>,
    Json(req): Json<LoadIcRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let frame = req.frame.trim().to_ascii_lowercase();
    if !matches!(
        frame.as_str(),
        "auto" | "cartesian" | "icrs" | "rotation_curve"
    ) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "frame must be one of: auto, cartesian, icrs, rotation_curve"
            })),
        )
            .into_response();
    }

    let allowed_roots = security::allowed_data_roots(Some(state.cache.root()), true);
    let canonical = match security::validate_confined_local_path(&req.path, &allowed_roots, true) {
        Ok(p) => p,
        Err(msg) => {
            let status = if msg.contains("outside allowed data roots")
                || msg.contains("Path traversal")
                || msg.contains("NUL byte")
                || msg.contains("leading '-'")
            {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_REQUEST
            };
            return (status, Json(serde_json::json!({ "error": msg }))).into_response();
        }
    };

    if !canonical.is_file() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Initial condition path must be a regular file" })),
        )
            .into_response();
    }

    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_IC_EXTENSIONS.contains(&ext.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported file extension '.{}'; allowed: {}",
                    ext,
                    ALLOWED_IC_EXTENSIONS.join(", ")
                )
            })),
        )
            .into_response();
    }

    if let Ok(meta) = tokio::fs::metadata(&canonical).await {
        if meta.len() > MAX_IC_FILE_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({
                    "error": "Initial condition file exceeds 25 MiB safety limit"
                })),
            )
                .into_response();
        }
    }

    let allowed_root_strings: Vec<String> = allowed_roots
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let worker_payload = serde_json::json!({
        "path": canonical.to_string_lossy(),
        "frame": frame,
        "allowed_roots": allowed_root_strings,
    });
    let payload_str = match serde_json::to_string(&worker_payload) {
        Ok(s) => s,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("JSON serialization error: {e}") })),
            )
                .into_response();
        }
    };

    // Reading a file needs no toolkit: the default interpreter, as before.
    let default_python = resolve_python_executable();
    match run_worker_command(
        (&default_python, None),
        "load-ic",
        Some(payload_str),
    )
    .await
    {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-dynamics/upload-ic` — parse browser-uploaded CSV/TSV/DAT phase-space ICs
/// or observed rotation-curve tables.
pub async fn upload_ic_handler(
    State(state): State<AppState>,
    Json(req): Json<UploadIcRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let frame = req.frame.trim().to_ascii_lowercase();
    if !matches!(
        frame.as_str(),
        "auto" | "cartesian" | "icrs" | "rotation_curve"
    ) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "frame must be one of: auto, cartesian, icrs, rotation_curve"
            })),
        )
            .into_response();
    }

    if req.content.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded table content must not be empty" })),
        )
            .into_response();
    }
    if req.content.len() > MAX_UPLOAD_IC_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({ "error": "Uploaded table exceeds 4 MiB safety limit" })),
        )
            .into_response();
    }
    if req.content.as_bytes().contains(&0) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded table contains forbidden NUL byte" })),
        )
            .into_response();
    }

    let worker_payload = serde_json::json!({
        "file_name": req.file_name,
        "content": req.content,
        "frame": frame,
    });
    let payload_str = match serde_json::to_string(&worker_payload) {
        Ok(s) => s,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("JSON serialization error: {e}") })),
            )
                .into_response();
        }
    };

    let default_python = resolve_python_executable();
    match run_worker_command(
        (&default_python, None),
        "upload-ic",
        Some(payload_str),
    )
    .await
    {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-dynamics/run`
pub async fn run_handler(
    State(state): State<AppState>,
    Json(req): Json<UpstreamDynamicsRunRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    if let Err(msg) = validate_run_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }

    let payload_str = match serde_json::to_string(&req) {
        Ok(s) => s,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("JSON serialization error: {e}") })),
            )
                .into_response();
        }
    };

    let (python, group) = state
        .envs
        .toolkit_python(&run_toolkit(&req), resolve_python_executable);
    match run_worker_command((&python, group), "run", Some(payload_str)).await {
        Ok(mut val) => {
            if let Some(o) = val.as_object_mut() {
                o.insert("env_group".into(), serde_json::json!(group));
            }
            (StatusCode::OK, Json(val)).into_response()
        }
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_temp_dir(prefix: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!(
            "{prefix}-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&dir);
        dir
    }

    #[test]
    fn validate_run_request_rejects_invalid_inputs() {
        let base: UpstreamDynamicsRunRequest = serde_json::from_value(serde_json::json!({
            "engine": "agama",
            "workflow": "orbit"
        }))
        .unwrap();
        assert!(validate_run_request(&base).is_ok());

        let mut bad_engine = base.clone();
        bad_engine.engine = "not_a_real_engine".into();
        assert!(validate_run_request(&bad_engine).is_err());

        let mut bad_wf = base.clone();
        bad_wf.workflow = "warp_drive".into();
        assert!(validate_run_request(&bad_wf).is_err());

        let mut bad_t = base.clone();
        bad_t.t_max_gyr = 999.0;
        assert!(validate_run_request(&bad_t).is_err());

        let mut bad_comp = base.clone();
        bad_comp.potential_components = vec![PotentialComponentSpec {
            name: Some("bad".into()),
            kind: "nfw".into(),
            mass_msun: -10.0,
            scale_a_kpc: 15.0,
            scale_b_kpc: 0.0,
            concentration: None,
        }];
        assert!(validate_run_request(&bad_comp).is_err());

        // B4-SEC-01: Extreme finite IC position/velocity magnitudes must be rejected
        let mut bad_ic_pos = base.clone();
        bad_ic_pos.initial_conditions = vec![InitialConditionSpec {
            label: Some("overflow_pos".into()),
            x_kpc: 1.0e300,
            y_kpc: 0.0,
            z_kpc: 0.0,
            vx_kms: 10.0,
            vy_kms: 200.0,
            vz_kms: 0.0,
        }];
        assert!(validate_run_request(&bad_ic_pos).is_err());

        let mut bad_ic_vel = base;
        bad_ic_vel.initial_conditions = vec![InitialConditionSpec {
            label: Some("overflow_vel".into()),
            x_kpc: -8.1,
            y_kpc: 0.0,
            z_kpc: 0.0,
            vx_kms: 1.0e6,
            vy_kms: 200.0,
            vz_kms: 0.0,
        }];
        assert!(validate_run_request(&bad_ic_vel).is_err());
    }

    #[tokio::test]
    async fn api_upstream_dynamics_status_probes_all_eight_libraries() {
        let tmp = make_temp_dir("cgs-updyn-status");
        let app = build_router(AppState::new(tmp.clone(), tmp.join("ui")));

        let req = Request::builder()
            .method("GET")
            .uri("/api/upstream-dynamics/status")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        let libs = val["libraries"].as_array().unwrap();
        let names: Vec<&str> = libs
            .iter()
            .filter_map(|l| l["name"].as_str())
            .collect();
        for expected in [
            "agama", "galax", "gala", "galpy", "halox", "colossus", "jax", "astropy",
        ] {
            assert!(
                names.contains(&expected),
                "Missing expected library '{expected}' in status response"
            );
        }
        assert!(val.get("python_executable").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_upstream_dynamics_load_ic_supports_cartesian_icrs_and_enforces_confinement() {
        let tmp = make_temp_dir("cgs-updyn-load-ic");
        let app = build_router(AppState::new(tmp.clone(), tmp.join("ui")));

        // 1. Cartesian CSV inside allowed temp root
        let cart_csv = tmp.join("stars_cart.csv");
        std::fs::write(
            &cart_csv,
            "label,x,y,z,vx,vy,vz\nSolar,-8.122,0.0,0.021,12.9,245.6,7.78\nHalo,-14.0,3.2,5.5,45.0,-180.0,-60.0\n",
        )
        .unwrap();

        let req = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/load-ic")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "path": cart_csv.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["detected_frame"], "galactocentric_cartesian");
        assert_eq!(val["count"], 2);
        assert_eq!(val["stars"][0]["label"], "Solar");

        // 2. ICRS CSV inside allowed temp root
        let icrs_csv = tmp.join("stars_icrs.csv");
        std::fs::write(
            &icrs_csv,
            "name,ra,dec,dist,pmra,pmdec,rv\nGD1_A,148.5,36.2,8.4,-4.2,-12.5,-24.0\n",
        )
        .unwrap();
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/load-ic")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "path": icrs_csv.to_string_lossy(), "frame": "icrs" })
                    .to_string(),
            ))
            .unwrap();
        let resp2 = app.clone().oneshot(req2).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let bytes2 = resp2.into_body().collect().await.unwrap().to_bytes();
        let val2: serde_json::Value = serde_json::from_slice(&bytes2).unwrap();
        assert_eq!(val2["detected_frame"], "icrs_to_galactocentric");
        assert_eq!(val2["count"], 1);

        // 3. Reject traversal & outside-root path
        let outside_existing = if cfg!(windows) {
            r"C:\Windows\System32\drivers\etc\hosts"
        } else {
            "/etc/passwd"
        };
        for bad_path in ["../../etc/passwd", outside_existing] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/upstream-dynamics/load-ic")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    serde_json::json!({ "path": bad_path }).to_string(),
                ))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::FORBIDDEN,
                "Expected 403 FORBIDDEN for {bad_path}"
            );
        }

        // 4. Reject disallowed extension
        let bad_ext = tmp.join("evil.sh");
        std::fs::write(&bad_ext, "#!/bin/sh\necho nope\n").unwrap();
        let bad_ext_req = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/load-ic")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "path": bad_ext.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let bad_ext_resp = app.oneshot(bad_ext_req).await.unwrap();
        assert_eq!(bad_ext_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_upstream_dynamics_run_supports_orbit_stream_hmf_and_provenance() {
        let tmp = make_temp_dir("cgs-updyn-run");
        let app = build_router(AppState::new(tmp.clone(), tmp.join("ui")));

        // 1. Orbit & actions run
        let req_orbit = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "engine": "agama",
                    "workflow": "actions",
                    "t_max_gyr": 1.0,
                    "n_steps": 180
                })
                .to_string(),
            ))
            .unwrap();
        let resp_orbit = app.clone().oneshot(req_orbit).await.unwrap();
        assert_eq!(resp_orbit.status(), StatusCode::OK);
        let val_orbit: serde_json::Value = serde_json::from_slice(
            &resp_orbit.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        let mode = val_orbit["engine_mode"].as_str().unwrap();
        assert!(mode == "upstream" || mode == "builtin_preview");
        assert_eq!(val_orbit["orbits"].as_array().unwrap().len(), 3);
        assert_eq!(val_orbit["actions"].as_array().unwrap().len(), 3);
        assert!(val_orbit["reproducible_script"]
            .as_str()
            .unwrap()
            .contains("import agama"));

        // 2. Tidal stream run (gala)
        let req_stream = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "engine": "gala",
                    "workflow": "stream",
                    "t_max_gyr": 0.6,
                    "n_steps": 120,
                    "n_stream_particles": 60
                })
                .to_string(),
            ))
            .unwrap();
        let resp_stream = app.clone().oneshot(req_stream).await.unwrap();
        assert_eq!(resp_stream.status(), StatusCode::OK);
        let val_stream: serde_json::Value = serde_json::from_slice(
            &resp_stream.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_stream["stream"].as_array().unwrap().len(), 60);
        assert!(val_stream["reproducible_script"]
            .as_str()
            .unwrap()
            .contains("gala"));

        // 3. HMF run (colossus)
        let req_hmf = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "engine": "colossus",
                    "workflow": "hmf",
                    "cosmology": { "z": 0.5, "n_mass_bins": 24, "hmf_model": "tinker08" }
                })
                .to_string(),
            ))
            .unwrap();
        let resp_hmf = app.clone().oneshot(req_hmf).await.unwrap();
        assert_eq!(resp_hmf.status(), StatusCode::OK);
        let val_hmf: serde_json::Value = serde_json::from_slice(
            &resp_hmf.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_hmf["hmf"].as_array().unwrap().len(), 24);
        assert!(val_hmf["reproducible_script"]
            .as_str()
            .unwrap()
            .contains("colossus"));

        // 3b. HMF run (halox) with tinker10, 500c, 128 bins, and full cosmology parameters
        let req_halox_10 = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "engine": "halox",
                    "workflow": "hmf",
                    "cosmology": {
                        "z": 0.5,
                        "log10_m_min": 12.5,
                        "log10_m_max": 15.5,
                        "n_mass_bins": 128,
                        "hmf_model": "tinker10",
                        "mdef": "500c",
                        "omega_m": 0.339,
                        "omega_b": 0.0486,
                        "h": 0.681,
                        "sigma8": 0.733,
                        "n_s": 0.965,
                        "conc_model": "diemer19",
                        "include_bao": false,
                        "mass_unit": "msun_h"
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let resp_halox_10 = app.clone().oneshot(req_halox_10).await.unwrap();
        assert_eq!(resp_halox_10.status(), StatusCode::OK);
        let val_halox_10: serde_json::Value = serde_json::from_slice(
            &resp_halox_10.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_halox_10["engine_requested"], "halox");
        assert_eq!(val_halox_10["hmf"].as_array().unwrap().len(), 128);
        assert!(val_halox_10["reproducible_script"]
            .as_str()
            .unwrap()
            .contains("tinker08_mass_function"));
        assert!(val_halox_10["bibtex"]
            .as_str()
            .unwrap()
            .contains("fkeruzore/halox"));

        // 3c. HMF run (halox) with tinker08 and 200m
        let req_halox_08 = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "engine": "halox",
                    "workflow": "hmf",
                    "cosmology": {
                        "z": 0.0,
                        "log10_m_min": 10.0,
                        "log10_m_max": 15.5,
                        "n_mass_bins": 32,
                        "hmf_model": "tinker08",
                        "mdef": "200m",
                        "mass_unit": "msun_h"
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let resp_halox_08 = app.clone().oneshot(req_halox_08).await.unwrap();
        assert_eq!(resp_halox_08.status(), StatusCode::OK);
        let val_halox_08: serde_json::Value = serde_json::from_slice(
            &resp_halox_08.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(val_halox_08["hmf"].as_array().unwrap().len(), 32);

        // 4. Invalid request returns 400
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/upstream-dynamics/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "engine": "bogus", "workflow": "orbit" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn audit66a_08_semaphore_gates_status_and_load_ic() {
        // Use an isolated Semaphore so parallel `cargo test` siblings using the
        // process-global `dynamics_run_semaphore()` are never starved.
        let local_sem = Semaphore::new(MAX_CONCURRENT_DYNAMICS_RUNS);
        let _permits = local_sem
            .acquire_many(MAX_CONCURRENT_DYNAMICS_RUNS as u32)
            .await
            .unwrap();
        let fast_timeout = Duration::from_millis(50);

        let status_res = run_worker_command_with_semaphore(
            ("python3", None),
            "status",
            None,
            Duration::from_secs(COLD_START_TIMEOUT_SECS),
            &local_sem,
            fast_timeout,
        )
        .await;
        assert_eq!(status_res.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);

        let load_res = run_worker_command_with_semaphore(
            ("python3", None),
            "load-ic",
            None,
            Duration::from_secs(COLD_START_TIMEOUT_SECS),
            &local_sem,
            fast_timeout,
        )
        .await;
        assert_eq!(load_res.unwrap_err().0, StatusCode::TOO_MANY_REQUESTS);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn a_worker_that_never_exits_is_a_504_at_the_limit() {
        assert_eq!(["run", "status", "load-ic", "upload-ic"].map(limit_secs), [60, 180, 180, 180]);
        // `yes` ignores its arguments and never exits.
        let err = run_worker_command_with_semaphore(
            ("yes", None),
            "status",
            None,
            Duration::from_secs(1),
            &Semaphore::new(1),
            SEMAPHORE_ACQUIRE_TIMEOUT,
        )
        .await
        .unwrap_err();
        assert_eq!(err.0, StatusCode::GATEWAY_TIMEOUT);
        assert_eq!(err.1, "Upstream dynamics worker timed out after 1s");
    }

    #[tokio::test]
    async fn api_upstream_dynamics_upload_ic_and_fit_workflow_contract() {
        let state = AppState::new(std::env::temp_dir(), std::env::temp_dir());
        let app = build_router(state);

        // 1. Upload rotation-curve CSV
        let upload_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-dynamics/upload-ic")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "file_name": "mw_rc.csv",
                            "frame": "auto",
                            "content": "r_kpc,v_circ_kms,v_err_kms\n4.0,220.0,6.0\n8.122,232.0,6.0\n15.0,218.0,7.0\n"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(upload_resp.status(), StatusCode::OK);
        let body = upload_resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed["detected_frame"], "rotation_curve");
        assert_eq!(parsed["count"], 3);

        // 2. Reject NUL bytes in upload-ic
        let bad_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-dynamics/upload-ic")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "file_name": "bad.csv",
                            "content": "r_kpc,v_circ_kms\n4.0,220.0\u{0000}\n"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Run emcee fit workflow on uploaded rotation-curve points
        let fit_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-dynamics/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "engine": "emcee",
                            "workflow": "fit",
                            "observed_rotation_curve": parsed["observed_rotation_curve"]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(fit_resp.status(), StatusCode::OK);
        let fit_bytes = fit_resp.into_body().collect().await.unwrap().to_bytes();
        let fit_json: serde_json::Value = serde_json::from_slice(&fit_bytes).unwrap();
        assert!(fit_json["engine_label"].is_string());
        assert!(fit_json["engine_steps"].is_array());
        assert!(fit_json["fit_result"]["parameters"].is_array());
    }

    #[tokio::test]
    async fn engine_group_overlays_jax_and_drain_reader_reports_truncation() {
        assert_eq!(engine_group("jax"), Some("jax"));
        assert_eq!(engine_group("galpy"), Some("dyn"));
        assert_eq!(engine_group("emcee"), Some("cgm"));

        let oversized = vec![b'x'; 2048];
        let (buf, truncated) =
            crate::upstream_runner::read_bounded_and_drain(&oversized[..], 512)
                .await
                .unwrap();
        assert_eq!(buf.len(), 512);
        assert!(truncated, "overflowing stream must set truncated=true while draining");
    }
}
