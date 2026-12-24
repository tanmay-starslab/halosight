//! Phase B5: Real Upstream JWST Spectroscopy, Broadband SED & Cosmology Workbench Wrapper.
//!
//! Routes wired in `crates/cgs-server/src/lib.rs`:
//! - `GET  /api/upstream-sed/status`          — probe real installed versions of `msaexp`,
//!   `grizli`, `galapy`, `dsps`, `prospect`, `bagpipes`, `ppxf`, `emcee`,
//!   `dynesty`, `nautilus`, and `astropy`.
//! - `POST /api/upstream-sed/load-photometry` — path-confined loader for local FITS/CSV/TSV
//!   photometry tables or JWST 1D spectra.
//! - `POST /api/upstream-sed/run`             — execute SED/JWST fitting & Bayesian posterior
//!   sampling using the real installed upstream package (`msaexp`, `bagpipes`, `prospector`,
//!   `dsps`, `galapy`) in its managed `sed`/`jax` uv env when available, falling back cleanly
//!   with `engine_mode: "upstream" | "analytical_preview"` provenance, best-fit SED, posterior
//!   quantiles, 2D corner marginals, and a reproducible Python script.

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::sync::OnceLock;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;
use tokio::sync::Semaphore;

use crate::{resolve_python_executable, security, upstream_runner, AppState};

/// Maximum concurrent CPU-bound SED MCMC runs allowed across requests.
const MAX_CONCURRENT_SED_RUNS: usize = 4;
/// Minimal allowlisted host environment variables forwarded to the Python SED worker.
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
    "SPS_HOME",
    "CGS_DSPS_SSP_FILE",
    "DSPS_SSP_FILE",
    "GALAPY_DATA_DIR",
    "JAX_PLATFORMS",
    "XLA_FLAGS",
];

fn sed_run_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_SED_RUNS))
}

/// Maximum wall-clock timeout for `GET /api/upstream-sed/status` and `load-photometry`.
const PROBE_TIMEOUT_SECS: u64 = 15;
/// Maximum wall-clock timeout for `POST /api/upstream-sed/run` (analytical preview fallback).
const RUN_TIMEOUT_SECS: u64 = 60;
/// Real upstream SED fits (msaexp, bagpipes, prospector, dsps, galapy) in managed envs
/// can take 1-10 minutes. The worker is killed on timeout or client abort (`kill_on_drop`).
const UPSTREAM_SED_RUN_TIMEOUT_SECS: u64 = 600;
/// Allowed NIRSpec dispersers for msaexp runs.
const ALLOWED_MSAEXP_GRATINGS: &[&str] = &["prism", "g140m", "g235m", "g395m"];
/// Allowed SFH models for upstream SED engines.
const ALLOWED_SFH_MODELS: &[&str] = &[
    "exponential",
    "delayed",
    "delayed_tau",
    "parametric_sfh",
    "continuity_sfh",
    "in_situ",
];
/// Allowed dust attenuation laws for upstream SED engines.
const ALLOWED_DUST_LAWS: &[&str] = &["calzetti", "cardelli", "cf00", "salim"];
/// Allowed SSP template extensions for DSPS.
const ALLOWED_SSP_EXTENSIONS: &[&str] = &["h5", "hdf5"];
/// Maximum stdout bytes accepted from `scripts/upstream_sed_worker.py`.
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
/// Maximum local photometry/spectrum file size (50 MiB).
const MAX_PHOTOMETRY_FILE_BYTES: u64 = 50 * 1024 * 1024;
/// Maximum number of photometry/spectrum points accepted by `POST /api/upstream-sed/run`.
const MAX_INPUT_POINTS: usize = 4096;

/// Allowed upstream JWST/SED engines.
pub const ALLOWED_SED_ENGINES: &[&str] = &[
    "msaexp",
    "grizli",
    "galapy",
    "dsps",
    "prospect",
    "prospector",
    "bagpipes",
    "ppxf",
];

/// Allowed posterior samplers.
pub const ALLOWED_SAMPLERS: &[&str] = &["auto", "emcee", "dynesty", "nautilus", "builtin_affine_mcmc"];

/// Allowed file extensions for local photometry / JWST 1D spectrum loading.
const ALLOWED_PHOTOMETRY_EXTENSIONS: &[&str] = &["csv", "tsv", "txt", "dat", "fits", "fit"];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamSedPackageStatus {
    pub name: String,
    pub display_name: String,
    pub category: String,
    pub installed: bool,
    pub version: Option<String>,
    pub install_command: String,
    /// Managed env this row was probed in (`envs`); `None`: the default interpreter.
    #[serde(default)]
    pub env_group: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamSedStatusResponse {
    pub python_version: String,
    pub packages: Vec<UpstreamSedPackageStatus>,
    pub installed_count: usize,
    pub total_count: usize,
    pub upstream_engines_available: Vec<String>,
    pub samplers_available: Vec<String>,
}

#[derive(Debug, Clone, Deserialize)]
pub struct LoadPhotometryRequest {
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotometryPoint {
    pub label: String,
    pub wave_um: f64,
    pub flux_ujy: f64,
    pub err_ujy: f64,
    #[serde(default)]
    pub snr: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadPhotometryResponse {
    pub file_name: String,
    pub source_format: String,
    pub data_kind: String,
    pub n_points: usize,
    pub wave_min_um: f64,
    pub wave_max_um: f64,
    pub median_snr: f64,
    pub points: Vec<PhotometryPoint>,
    pub summary: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamSedRunRequest {
    #[serde(default = "default_engine")]
    pub engine: String,
    #[serde(default = "default_sampler")]
    pub sampler: String,
    #[serde(default = "default_data_kind")]
    pub data_kind: String,
    #[serde(default)]
    pub points: Vec<PhotometryPoint>,
    #[serde(default)]
    pub priors: HashMap<String, [f64; 2]>,
    #[serde(default = "default_n_walkers")]
    pub n_walkers: usize,
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    /// NIRSpec disperser for msaexp (`prism`, `g140m`, `g235m`, `g395m`); inferred when absent.
    #[serde(default)]
    pub grating: Option<String>,
    /// SFH parameterization for upstream SED engines (`exponential`, `delayed`, `parametric_sfh`, etc.).
    #[serde(default)]
    pub sfh_model: Option<String>,
    /// Dust attenuation law (`Calzetti`, `Cardelli`, `CF00`, `Salim`).
    #[serde(default)]
    pub dust_law: Option<String>,
    /// Optional path-confined SSP template HDF5 file for upstream DSPS execution.
    #[serde(default)]
    pub ssp_file: Option<String>,
    /// Explicitly force HaloSight's Analytical Preview fallback even if upstream is installed.
    #[serde(default)]
    pub force_analytical_preview: bool,
}

fn default_engine() -> String {
    "prospector".to_string()
}

fn default_sampler() -> String {
    "auto".to_string()
}

fn default_data_kind() -> String {
    "photometry".to_string()
}

fn default_n_walkers() -> usize {
    20
}

fn default_n_steps() -> usize {
    120
}

fn default_seed() -> u64 {
    42
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedCurvePoint {
    pub wave_um: f64,
    pub model_ujy: f64,
    pub continuum_ujy: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsResidualPoint {
    pub label: String,
    pub wave_um: f64,
    pub obs_ujy: f64,
    pub err_ujy: f64,
    pub model_ujy: f64,
    pub residual_sigma: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PosteriorQuantile {
    pub name: String,
    pub label: String,
    pub unit: String,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub best_fit: f64,
    pub prior_min: f64,
    pub prior_max: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CornerHist1D {
    pub centers: Vec<f64>,
    pub density: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CornerPair2D {
    pub x_param: String,
    pub y_param: String,
    pub x_edges: Vec<f64>,
    pub y_edges: Vec<f64>,
    pub grid: Vec<Vec<f64>>,
    pub levels: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CornerMarginals {
    pub params: Vec<String>,
    pub hist_1d: HashMap<String, CornerHist1D>,
    pub pairs_2d: Vec<CornerPair2D>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
/// Non-redshift fields are null when the engine does not fit them (msaexp fits z only).
pub struct BestFitSummary {
    pub z: f64,
    pub log_mstar: Option<f64>,
    pub av_mag: Option<f64>,
    pub log_age_gyr: Option<f64>,
    pub log_z_zsun: Option<f64>,
    pub sfr_msun_yr: Option<f64>,
    pub m_uv: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamSedRunResponse {
    pub engine: String,
    pub engine_mode: String,
    pub engine_version: Option<String>,
    pub sampler_used: String,
    pub sampler_version: Option<String>,
    pub provenance_note: String,
    /// Present when `engine_mode == "analytical_preview"` to explain why upstream did not run.
    #[serde(default)]
    pub fallback_reason: Option<String>,
    pub data_kind: String,
    pub n_points: usize,
    pub n_samples: usize,
    pub chi2: f64,
    pub reduced_chi2: f64,
    pub dof: usize,
    pub bic: f64,
    /// Null when the engine does not compute an evidence (msaexp chi2 grid).
    pub log_evidence: Option<f64>,
    pub best_fit: BestFitSummary,
    pub sed_curve: Vec<SedCurvePoint>,
    pub obs_residuals: Vec<ObsResidualPoint>,
    pub posterior_summary: Vec<PosteriorQuantile>,
    pub corner_marginals: CornerMarginals,
    pub reproducible_script: String,
    pub bibtex: String,
    /// Managed env the run used (`envs`); `None`: the default interpreter.
    #[serde(default)]
    pub env_group: Option<String>,
}

/// Resolve `scripts/upstream_sed_worker.py` across repo root, crate test dir, or env override.
pub fn resolve_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_SED_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    let candidates = crate::api_helpers::script_candidates("upstream_sed_worker.py");
    for c in candidates {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_sed_worker.py; set CGS_UPSTREAM_SED_WORKER"
            .to_string(),
    )
}

/// Managed env a run of `engine` uses: only run engines route; samplers run inside the
/// engine's interpreter.
fn engine_group(engine: &str) -> Option<&'static str> {
    let e = engine.trim().to_ascii_lowercase();
    ALLOWED_SED_ENGINES
        .contains(&e.as_str())
        .then(|| crate::envs::group_for_toolkit(&e))
        .flatten()
}

/// Managed env a status package row belongs to: covers both run engines and posterior samplers.
fn status_package_group(pkg: &str) -> Option<&'static str> {
    let e = pkg.trim().to_ascii_lowercase();
    (ALLOWED_SED_ENGINES.contains(&e.as_str())
        || matches!(e.as_str(), "emcee" | "dynesty" | "nautilus"))
    .then(|| crate::envs::group_for_toolkit(&e))
    .flatten()
}

/// `python` is the interpreter and its managed env group (`None`: the default interpreter).
async fn invoke_worker(
    (python_exe, group): (&str, Option<&str>),
    mode: &str,
    stdin_payload: Option<&[u8]>,
    timeout_secs: u64,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let limit = crate::toolkit_guard::worker_timeout(timeout_secs);
    let _permit = if mode == "run" {
        Some(
            sed_run_semaphore()
                .acquire()
                .await
                .map_err(|_| {
                    (
                        StatusCode::SERVICE_UNAVAILABLE,
                        "SED worker concurrency limiter unavailable".to_string(),
                    )
                })?,
        )
    } else {
        None
    };

    let script = resolve_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let mut cmd = Command::new(python_exe);
    cmd.arg(&script)
        .arg("--mode")
        .arg(mode)
        .stdin(if stdin_payload.is_some() {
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
            format!("Failed to spawn Python upstream SED worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_handle = child.stdin.take();
    let stdout_handle = child.stdout.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Upstream SED worker stdout pipe unavailable".to_string(),
        )
    })?;
    let stderr_handle = child.stderr.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Upstream SED worker stderr pipe unavailable".to_string(),
        )
    })?;

    let payload_owned = stdin_payload.map(|b| b.to_vec());
    let io_fut = async {
        let write_fut = async {
            if let (Some(bytes), Some(mut stdin)) = (payload_owned, stdin_handle) {
                let res = stdin.write_all(&bytes).await;
                let _ = stdin.shutdown().await;
                res
            } else {
                Ok(())
            }
        };
        let (w_res, o_res, e_res, status_res) = tokio::join!(
            write_fut,
            crate::upstream_runner::read_bounded_and_drain(stdout_handle, MAX_WORKER_STDOUT_BYTES),
            crate::upstream_runner::read_bounded_and_drain(stderr_handle, 64 * 1024),
            child.wait()
        );
        let (out_buf, out_truncated) = match o_res {
            Ok(pair) => (Ok(pair.0), pair.1),
            Err(e) => (Err(e), false),
        };
        let err_buf = e_res.map(|(b, _)| b).unwrap_or_default();
        (w_res, out_buf, out_truncated, status_res, err_buf)
    };

    let (w_res, o_res, out_truncated, status_res, err_buf) =
        match tokio::time::timeout(limit, io_fut).await {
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
                    format!("Upstream SED worker timed out after {}s", limit.as_secs()),
                ));
            }
        };

    if let Err(e) = w_res {
        // Only surface stdin write failure if child didn't already exit with a diagnostic
        if err_buf.is_empty() {
            return Err((
                StatusCode::INTERNAL_SERVER_ERROR,
                format!("Failed to write payload to upstream SED worker: {e}"),
            ));
        }
    }
    let out_buf = o_res.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed reading upstream SED worker stdout: {e}"),
        )
    })?;
    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "Upstream SED worker output exceeded 8 MiB safety cap".to_string(),
        ));
    }

    let exit = status_res.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed waiting for upstream SED worker: {e}"),
        )
    })?;

    if !exit.success() {
        let raw_err = String::from_utf8_lossy(&err_buf);
        let err_msg = crate::cosmo_igm_upstream::sanitize_worker_stderr(&raw_err);
        let detail = if err_msg.is_empty() {
            format!("Upstream SED worker exited with status {:?}", exit.code())
        } else {
            err_msg
        };
        return Err((StatusCode::UNPROCESSABLE_ENTITY, detail));
    }

    Ok(out_buf)
}

/// `GET /api/upstream-sed/status`
pub async fn upstream_sed_status_handler(State(state): State<AppState>) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let default_python = resolve_python_executable();
    let parsed = invoke_worker((&default_python, None), "status", None, PROBE_TIMEOUT_SECS)
        .await
        .and_then(|bytes| {
            serde_json::from_slice::<serde_json::Value>(&bytes).map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Invalid worker status JSON: {e}"),
                )
            })
        });
    let mut val = match parsed {
        Ok(v) => v,
        Err((code, msg)) => {
            return (code, Json(serde_json::json!({ "error": msg }))).into_response()
        }
    };
    overlay_managed_status(&state, &mut val).await;
    match serde_json::from_value::<UpstreamSedStatusResponse>(val) {
        Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Invalid worker status JSON: {e}") })),
        )
            .into_response(),
    }
}

/// Rows of engines and samplers that run in an installed managed env describe that env; the
/// engine list, sampler list, and installed count follow.
async fn overlay_managed_status(state: &AppState, val: &mut serde_json::Value) {
    let groups = state.envs.managed_groups(
        ALLOWED_SED_ENGINES
            .iter()
            .copied()
            .chain(["emcee", "dynesty", "nautilus"]),
    );
    if groups.is_empty() {
        return;
    }
    for (g, py) in groups {
        let probe = invoke_worker((&py, Some(g)), "status", None, PROBE_TIMEOUT_SECS)
            .await
            .map_err(|(_, e)| e)
            .and_then(|b| serde_json::from_slice(&b).map_err(|e| e.to_string()));
        crate::envs::overlay_status_rows(
            val,
            &probe,
            g,
            ("packages", "name", "installed"),
            status_package_group,
        );
    }
    let rows = val["packages"].as_array().cloned().unwrap_or_default();
    let installed = |p: &&serde_json::Value| p["installed"] == true;
    val["installed_count"] = serde_json::json!(rows.iter().filter(installed).count());
    val["upstream_engines_available"] = rows
        .iter()
        .filter(installed)
        .filter(|p| {
            // the worker's own rule (`handle_status`)
            matches!(
                p["category"].as_str(),
                Some("jwst_spectroscopy" | "sed_modeling" | "spectroscopy" | "cosmology_lensing")
            )
        })
        .map(|p| p["name"].clone())
        .collect();
    val["samplers_available"] = rows
        .iter()
        .filter(installed)
        .filter(|p| p["category"].as_str() == Some("sampler"))
        .map(|p| p["name"].clone())
        .collect();
}

/// `POST /api/upstream-sed/load-photometry`
pub async fn upstream_sed_load_photometry_handler(
    State(state): State<AppState>,
    Json(req): Json<LoadPhotometryRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let allowed_roots = upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canonical = match security::validate_confined_local_path(&req.path, &allowed_roots, true) {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let label = security::sanitized_path_label(&canonical);
    let ext = canonical
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_PHOTOMETRY_EXTENSIONS.contains(&ext.as_str()) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!(
                    "Unsupported file extension for '{label}'. Allowed: csv, tsv, txt, dat, fits, fit"
                )
            })),
        )
            .into_response();
    }

    let meta = match tokio::fs::metadata(&canonical).await {
        Ok(m) if m.is_file() => m,
        _ => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("'{label}' is not a readable regular file") })),
            )
                .into_response();
        }
    };
    if meta.len() > MAX_PHOTOMETRY_FILE_BYTES {
        return (
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(serde_json::json!({
                "error": format!("File '{label}' exceeds 50 MiB size limit")
            })),
        )
            .into_response();
    }

    let allowed_root_strings: Vec<String> = allowed_roots
        .iter()
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    let payload = match serde_json::to_vec(&serde_json::json!({
        "path": canonical.to_string_lossy(),
        "allowed_roots": allowed_root_strings,
    })) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    // Reading a file needs no toolkit: the default interpreter, as before.
    let default_python = resolve_python_executable();
    match invoke_worker(
        (&default_python, None),
        "load-photometry",
        Some(&payload),
        PROBE_TIMEOUT_SECS,
    )
    .await
    {
        Ok(bytes) => match serde_json::from_slice::<LoadPhotometryResponse>(&bytes) {
            Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Invalid photometry JSON: {e}") })),
            )
                .into_response(),
        },
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// Validate `UpstreamSedRunRequest` bounds and allowlists before spawning Python.
pub fn validate_run_request(req: &UpstreamSedRunRequest) -> Result<(), String> {
    let engine_lc = req.engine.trim().to_ascii_lowercase();
    if !ALLOWED_SED_ENGINES.contains(&engine_lc.as_str()) {
        return Err(format!(
            "Unsupported engine '{}'. Allowed: {}",
            req.engine,
            ALLOWED_SED_ENGINES.join(", ")
        ));
    }
    let sampler_lc = req.sampler.trim().to_ascii_lowercase();
    if !ALLOWED_SAMPLERS.contains(&sampler_lc.as_str()) {
        return Err(format!(
            "Unsupported sampler '{}'. Allowed: {}",
            req.sampler,
            ALLOWED_SAMPLERS.join(", ")
        ));
    }
    if req.points.len() > MAX_INPUT_POINTS {
        return Err(format!(
            "Input points ({}) exceed maximum limit ({MAX_INPUT_POINTS})",
            req.points.len()
        ));
    }
    for (idx, pt) in req.points.iter().enumerate() {
        if !pt.wave_um.is_finite() || pt.wave_um <= 0.0 || pt.wave_um > 1.0e6 {
            return Err(format!(
                "Input point #{idx} wave_um must be finite and in (0, 1e6] um"
            ));
        }
        if !pt.flux_ujy.is_finite() || pt.flux_ujy.abs() > 1.0e15 {
            return Err(format!(
                "Input point #{idx} flux_ujy must be finite and within [-1e15, 1e15] uJy"
            ));
        }
        if !pt.err_ujy.is_finite() || pt.err_ujy <= 0.0 || pt.err_ujy > 1.0e15 {
            return Err(format!(
                "Input point #{idx} err_ujy must be finite and in (0, 1e15] uJy"
            ));
        }
    }
    for (name, [lo, hi]) in &req.priors {
        if !lo.is_finite() || !hi.is_finite() || hi <= lo {
            return Err(format!(
                "Invalid prior bounds for '{name}': must be finite with min < max"
            ));
        }
        let (phys_min, phys_max) = match name.as_str() {
            "z" => (0.0, 30.0),
            "log_mstar" => (3.0, 15.0),
            "av_mag" => (0.0, 15.0),
            "log_age_gyr" => (-4.0, 1.5),
            "log_z_zsun" => (-4.0, 1.5),
            _ => {
                return Err(format!("Unknown prior parameter '{name}'"));
            }
        };
        if *lo < phys_min || *hi > phys_max {
            return Err(format!(
                "Prior bounds for '{name}' ([{lo}, {hi}]) exceed physical range [{phys_min}, {phys_max}]"
            ));
        }
    }
    if let Some(g) = &req.grating {
        if !ALLOWED_MSAEXP_GRATINGS.contains(&g.trim().to_ascii_lowercase().as_str()) {
            return Err(format!(
                "Unsupported grating '{g}'. Allowed: {}",
                ALLOWED_MSAEXP_GRATINGS.join(", ")
            ));
        }
    }
    if let Some(sfh) = &req.sfh_model {
        let trimmed = sfh.trim().to_ascii_lowercase();
        if !trimmed.is_empty() && !ALLOWED_SFH_MODELS.contains(&trimmed.as_str()) {
            return Err(format!(
                "Unsupported sfh_model '{sfh}'. Allowed: {}",
                ALLOWED_SFH_MODELS.join(", ")
            ));
        }
    }
    if let Some(dust) = &req.dust_law {
        let trimmed = dust.trim().to_ascii_lowercase();
        if !trimmed.is_empty() && !ALLOWED_DUST_LAWS.contains(&trimmed.as_str()) {
            return Err(format!(
                "Unsupported dust_law '{dust}'. Allowed: {}",
                ALLOWED_DUST_LAWS.join(", ")
            ));
        }
    }
    if !(8..=64).contains(&req.n_walkers) {
        return Err("n_walkers must be between 8 and 64".to_string());
    }
    if !(40..=600).contains(&req.n_steps) {
        return Err("n_steps must be between 40 and 600".to_string());
    }
    Ok(())
}

/// `POST /api/upstream-sed/run`
/// Translate cryptic Prospector `SpecModel` / FSPS failures (such as `"SpecModel failed: 0"`
/// from a missing `SPS_HOME` or `TemplateLibrary` lookup) into an actionable user-facing error.
pub(crate) fn translate_prospector_error(raw: &str) -> String {
    let sanitized = crate::cosmo_igm_upstream::sanitize_worker_stderr(raw);
    let candidate = if sanitized.is_empty() {
        raw.trim()
    } else {
        sanitized.as_str()
    };
    let lower = candidate.to_ascii_lowercase();
    let raw_lower = raw.trim().to_ascii_lowercase();
    let is_specmodel_zero = lower.contains("specmodel failed: 0")
        || raw_lower.contains("specmodel failed: 0")
        || lower.contains("specmodel failed: keyerror(0)")
        || raw_lower.contains("specmodel failed: keyerror(0)")
        || ((lower.contains("specmodel failed") || raw_lower.contains("specmodel failed"))
            && (lower.ends_with(": 0")
                || lower.contains("sps_home")
                || lower.contains("emlines_info.dat")
                || lower.contains("nonetype")));
    if is_specmodel_zero {
        return "Prospector SpecModel failed to initialize: FSPS data files (SPS_HOME) are missing or the requested template/model parameters are invalid. Set SPS_HOME to a valid FSPS data checkout or check the SFH/nebular parameters.".to_string();
    }
    if (lower.contains("sps_home") || lower.contains("emlines_info.dat") || lower.contains("fsps"))
        && !lower.contains("set sps_home")
    {
        return format!(
            "{candidate} (check that SPS_HOME points to FSPS stellar population data files and that model parameters are valid)"
        );
    }
    candidate.to_string()
}

pub async fn upstream_sed_run_handler(
    State(state): State<AppState>,
    Json(req): Json<UpstreamSedRunRequest>,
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
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }

    let mut worker_payload = match serde_json::to_value(&req) {
        Ok(v) => v,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    if let Some(raw_ssp) = req.ssp_file.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let allowed_roots = upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
        let canonical = match security::validate_confined_local_path(raw_ssp, &allowed_roots, true) {
            Ok(p) => p,
            Err(msg) => {
                return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                    .into_response();
            }
        };
        let ext = canonical
            .extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .unwrap_or_default();
        if !ALLOWED_SSP_EXTENSIONS.contains(&ext.as_str()) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Unsupported SSP template extension. Allowed: h5, hdf5"
                })),
            )
                .into_response();
        }
        let allowed_root_strings: Vec<String> = allowed_roots
            .iter()
            .map(|p| p.to_string_lossy().into_owned())
            .collect();
        worker_payload["ssp_file"] = serde_json::json!(canonical.to_string_lossy());
        worker_payload["allowed_roots"] = serde_json::json!(allowed_root_strings);
    }

    let payload = match serde_json::to_vec(&worker_payload) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    let engine_lc = req.engine.trim().to_ascii_lowercase();
    let is_real_upstream_engine = matches!(
        engine_lc.as_str(),
        "msaexp" | "bagpipes" | "prospector" | "prospect" | "dsps" | "galapy"
    );
    let timeout = if is_real_upstream_engine && !req.force_analytical_preview {
        UPSTREAM_SED_RUN_TIMEOUT_SECS
    } else {
        RUN_TIMEOUT_SECS
    };
    let (python, group) = match engine_group(&req.engine) {
        Some(_) => state
            .envs
            .toolkit_python(&engine_lc, resolve_python_executable),
        None => (resolve_python_executable(), None),
    };
    match invoke_worker((&python, group), "run", Some(&payload), timeout).await {
        Ok(bytes) => match serde_json::from_slice::<UpstreamSedRunResponse>(&bytes) {
            Ok(mut parsed) => {
                parsed.env_group = group.map(str::to_string);
                (StatusCode::OK, Json(parsed)).into_response()
            }
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Invalid SED run JSON: {e}") })),
            )
                .into_response(),
        },
        Err((code, msg)) => {
            let clean_msg = if matches!(engine_lc.as_str(), "prospector" | "prospect") {
                translate_prospector_error(&msg)
            } else {
                msg
            };
            (code, Json(serde_json::json!({ "error": clean_msg }))).into_response()
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    use crate::{build_router, test_temp::unique_test_dir};

    fn test_app() -> axum::Router {
        let dir = unique_test_dir("upstream_sed_api");
        let state = AppState::new(dir.join("ui"), dir.join("cache"));
        build_router(state)
    }

    #[test]
    fn validate_run_request_rejects_bad_engine_and_priors() {
        let mut req = UpstreamSedRunRequest {
            engine: "unknown_code".to_string(),
            sampler: "auto".to_string(),
            data_kind: "photometry".to_string(),
            points: vec![],
            priors: HashMap::new(),
            n_walkers: 16,
            n_steps: 80,
            seed: 7,
            grating: None,
            sfh_model: None,
            dust_law: None,
            ssp_file: None,
            force_analytical_preview: false,
        };
        assert!(validate_run_request(&req).is_err());

        let mut bad_grating = req.clone();
        bad_grating.engine = "msaexp".to_string();
        bad_grating.grating = Some("g999x; rm".to_string());
        assert!(validate_run_request(&bad_grating).is_err());
        bad_grating.grating = Some("G395M".to_string());
        assert!(validate_run_request(&bad_grating).is_ok());

        req.engine = "msaexp".to_string();
        req.priors.insert("z".to_string(), [5.0, 2.0]);
        assert!(validate_run_request(&req).is_err());

        req.priors.insert("z".to_string(), [1.0, 10.0]);
        assert!(validate_run_request(&req).is_ok());

        // B5-SEC-01: Out-of-bounds physical priors and invalid photometry points must be rejected
        let mut bad_prior = req.clone();
        bad_prior.priors.insert("log_mstar".to_string(), [7.0, 1000.0]);
        assert!(validate_run_request(&bad_prior).is_err());

        let mut bad_pt = req.clone();
        bad_pt.points = vec![PhotometryPoint {
            label: "F115W".to_string(),
            wave_um: -1.0,
            flux_ujy: 0.2,
            err_ujy: 0.02,
            snr: None,
        }];
        assert!(validate_run_request(&bad_pt).is_err());

        let mut bad_err = req.clone();
        bad_err.points = vec![PhotometryPoint {
            label: "F115W".to_string(),
            wave_um: 1.15,
            flux_ujy: 0.2,
            err_ujy: 0.0,
            snr: None,
        }];
        assert!(validate_run_request(&bad_err).is_err());

        let mut bad_sfh = req.clone();
        bad_sfh.sfh_model = Some("invalid_sfh".to_string());
        assert!(validate_run_request(&bad_sfh).is_err());
        bad_sfh.sfh_model = Some("delayed".to_string());
        assert!(validate_run_request(&bad_sfh).is_ok());

        let mut bad_dust = req;
        bad_dust.dust_law = Some("unknown_dust".to_string());
        assert!(validate_run_request(&bad_dust).is_err());
        bad_dust.dust_law = Some("Salim".to_string());
        bad_dust.sampler = "nautilus".to_string();
        assert!(validate_run_request(&bad_dust).is_ok());
    }

    #[tokio::test]
    async fn status_endpoint_probes_all_12_packages() {
        let app = test_app();
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/upstream-sed/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let parsed: UpstreamSedStatusResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.total_count, 11);
        assert_eq!(parsed.packages.len(), 11);
        let names: Vec<&str> = parsed.packages.iter().map(|p| p.name.as_str()).collect();
        for expected in [
            "msaexp",
            "grizli",
            "galapy",
            "dsps",
            "prospect",
            "bagpipes",
            "ppxf",
            "emcee",
            "dynesty",
            "nautilus",
            "astropy",
        ] {
            assert!(names.contains(&expected), "missing probed package {expected}");
        }
        assert!(
            !names.contains(&"lenstronomy"),
            "lenstronomy is a strong-lensing toolkit, not a JWST SED engine"
        );
    }

    #[tokio::test]
    async fn run_sed_rejects_lenstronomy_engine() {
        let app = test_app();
        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"engine":"lenstronomy","sampler":"auto"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn load_photometry_confines_paths_and_parses_csv() {
        let app = test_app();

        // Reject path traversal
        let bad_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/load-photometry")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"path":"../../../etc/passwd"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_res.status(), StatusCode::BAD_REQUEST);

        // Load a valid photometry CSV inside temp dir
        let tmp = unique_test_dir("upstream_sed_csv");
        std::fs::create_dir_all(&tmp).unwrap();
        let csv_path = tmp.join("jades_phot.csv");
        std::fs::write(
            &csv_path,
            "band,flux_ujy,err_ujy\nF115W,0.12,0.02\nF200W,0.28,0.03\nF356W,0.41,0.04\nF444W,0.48,0.05\n",
        )
        .unwrap();

        let payload = serde_json::json!({ "path": csv_path.to_string_lossy() }).to_string();
        let ok_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/load-photometry")
                    .header("content-type", "application/json")
                    .body(Body::from(payload))
                    .unwrap(),
            )
            .await
            .unwrap();
        let _ = std::fs::remove_dir_all(&tmp);
        assert_eq!(ok_res.status(), StatusCode::OK);
        let body = ok_res.into_body().collect().await.unwrap().to_bytes();
        let parsed: LoadPhotometryResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.data_kind, "photometry");
        assert_eq!(parsed.n_points, 4);
        assert!(parsed.wave_min_um > 1.0 && parsed.wave_max_um < 5.0);
    }

    #[tokio::test]
    async fn run_endpoint_returns_sed_posterior_corner_and_script() {
        let app = test_app();
        let body_json = serde_json::json!({
            "engine": "bagpipes",
            "sampler": "auto",
            "data_kind": "photometry",
            "n_walkers": 14,
            "n_steps": 50,
            "seed": 42
        })
        .to_string();

        let res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/run")
                    .header("content-type", "application/json")
                    .body(Body::from(body_json))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body = res.into_body().collect().await.unwrap().to_bytes();
        let parsed: UpstreamSedRunResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.engine, "bagpipes");
        assert!(parsed.engine_mode == "upstream" || parsed.engine_mode == "analytical_preview");
        assert!(parsed.sed_curve.len() >= 100);
        assert_eq!(parsed.posterior_summary.len(), 5);
        assert_eq!(parsed.corner_marginals.pairs_2d.len(), 6);
        assert!(parsed.reproducible_script.contains("bagpipes"));
        assert!(parsed.bibtex.contains("@article"));
    }

    #[tokio::test]
    async fn run_endpoint_rejects_unconfined_ssp_file_and_supports_analytical_preview_flag() {
        let app = test_app();
        let bad_ssp = serde_json::json!({
            "engine": "dsps",
            "ssp_file": "../../../etc/passwd",
            "n_walkers": 12,
            "n_steps": 40,
            "seed": 42
        })
        .to_string();
        let bad_res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/run")
                    .header("content-type", "application/json")
                    .body(Body::from(bad_ssp))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_res.status(), StatusCode::BAD_REQUEST);

        let forced_preview = serde_json::json!({
            "engine": "prospector",
            "force_analytical_preview": true,
            "n_walkers": 12,
            "n_steps": 40,
            "seed": 42
        })
        .to_string();
        let ok_res = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/run")
                    .header("content-type", "application/json")
                    .body(Body::from(forced_preview))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_res.status(), StatusCode::OK);
        let body = ok_res.into_body().collect().await.unwrap().to_bytes();
        let parsed: UpstreamSedRunResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.engine_mode, "analytical_preview");
        assert!(parsed.fallback_reason.is_some());
    }

    #[test]
    fn status_package_group_maps_engines_and_samplers() {
        assert_eq!(status_package_group("bagpipes"), Some("sed"));
        assert_eq!(status_package_group("ppxf"), Some("ppxf"));
        assert_eq!(status_package_group("nautilus"), Some("sed"));
        assert_eq!(status_package_group("emcee"), Some("cgm"));
        assert_eq!(status_package_group("dynesty"), Some("cgm"));
        assert_eq!(status_package_group("unknown_pkg"), None);
    }

    #[tokio::test]
    async fn run_endpoint_accepts_ppxf_and_nautilus_sampler() {
        let app = test_app();
        let payload = serde_json::json!({
            "engine": "ppxf",
            "sampler": "nautilus",
            "force_analytical_preview": true,
            "n_walkers": 12,
            "n_steps": 40,
            "seed": 42
        })
        .to_string();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/upstream-sed/run")
                    .header("content-type", "application/json")
                    .body(Body::from(payload))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: UpstreamSedRunResponse = serde_json::from_slice(&body).unwrap();
        assert_eq!(parsed.engine, "ppxf");
        assert_eq!(parsed.engine_mode, "analytical_preview");
        assert!(parsed.fallback_reason.is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn overlay_managed_status_updates_samplers_available_from_managed_sed_env() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-sed-overlay-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_name = "0123456789abcdef-fedcba9876543210";
        let py_path = crate::envs::venv_python(&envs_root.join("envs/sed").join(env_name));
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        std::fs::write(
            &py_path,
            r#"#!/bin/sh
echo '{"python_version":"3.12.0","packages":[{"name":"bagpipes","display_name":"BAGPIPES","category":"sed_modeling","installed":true,"version":"1.2.0","install_command":"pip install bagpipes"},{"name":"nautilus","display_name":"nautilus","category":"sampler","installed":true,"version":"1.0.4","install_command":"pip install nautilus-sampler"},{"name":"emcee","display_name":"emcee","category":"sampler","installed":false,"version":null,"install_command":"pip install emcee"}],"installed_count":2,"total_count":3,"upstream_engines_available":["bagpipes"],"samplers_available":["nautilus"]}'
"#,
        )
        .unwrap();
        std::fs::set_permissions(&py_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs/sed/current"), env_name).unwrap();

        let state = AppState::new(tmp.clone(), tmp.join("ui"))
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root), vec![]));

        let mut val = serde_json::json!({
            "python_version": "3.12.0",
            "packages": [
                {"name": "bagpipes", "display_name": "BAGPIPES", "category": "sed_modeling", "installed": false, "version": null, "install_command": "pip install bagpipes"},
                {"name": "nautilus", "display_name": "nautilus", "category": "sampler", "installed": false, "version": null, "install_command": "pip install nautilus-sampler"},
                {"name": "emcee", "display_name": "emcee", "category": "sampler", "installed": false, "version": null, "install_command": "pip install emcee"}
            ],
            "installed_count": 0,
            "total_count": 3,
            "upstream_engines_available": [],
            "samplers_available": []
        });

        overlay_managed_status(&state, &mut val).await;
        assert_eq!(val["installed_count"], 2);
        assert_eq!(val["upstream_engines_available"], serde_json::json!(["bagpipes"]));
        assert_eq!(val["samplers_available"], serde_json::json!(["nautilus"]));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn translate_prospector_error_turns_specmodel_zero_into_actionable_message() {
        let translated = translate_prospector_error("Upstream prospect.models.SpecModel failed: 0");
        assert!(translated.contains("SPS_HOME"), "{translated}");
        assert!(translated.contains("FSPS"), "{translated}");
        assert!(
            translated.contains("invalid") || translated.contains("parameters"),
            "{translated}"
        );

        let short = translate_prospector_error("SpecModel failed: 0");
        assert!(short.contains("SPS_HOME"), "{short}");

        let unrelated = translate_prospector_error("Unsupported SFH model 'bogus'");
        assert_eq!(unrelated, "Unsupported SFH model 'bogus'");

        let traceback = concat!(
            "Traceback (most recent call last):\n",
            "  File \"/home/alice/secret/prospect/model.py\", line 42, in build\n",
            "    raise RuntimeError('bad prior')\n",
            "RuntimeError: invalid prior in /var/tmp/secret/grid.h5\n",
        );
        let sanitized = translate_prospector_error(traceback);
        assert!(!sanitized.contains("/home/alice"), "{sanitized}");
        assert!(!sanitized.contains("/var/tmp/secret"), "{sanitized}");
        assert!(!sanitized.contains("Traceback"), "{sanitized}");
        assert!(sanitized.contains("grid.h5"), "{sanitized}");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn invoke_worker_sanitizes_raw_stderr_tracebacks_and_host_paths() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = unique_test_dir("upstream_sed_stderr_sanitize");
        std::fs::create_dir_all(&tmp).unwrap();
        let py = tmp.join("fake_python");
        std::fs::write(
            &py,
            r#"#!/bin/sh
cat >&2 <<'EOF'
Traceback (most recent call last):
  File "/home/alice/halosight/scripts/upstream_sed_worker.py", line 99, in main
    load_model("/var/tmp/secret/ssp_grid.h5")
RuntimeError: failed reading /var/tmp/secret/ssp_grid.h5
EOF
exit 1
"#,
        )
        .unwrap();
        std::fs::set_permissions(&py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let err = invoke_worker((py.to_str().unwrap(), Some("sed")), "run", Some(b"{}"), 5)
            .await
            .unwrap_err();
        assert_eq!(err.0, StatusCode::UNPROCESSABLE_ENTITY);
        assert!(!err.1.contains("/home/alice"), "{}", err.1);
        assert!(!err.1.contains("/var/tmp/secret"), "{}", err.1);
        assert!(!err.1.contains("Traceback"), "{}", err.1);
        assert!(err.1.contains("ssp_grid.h5"), "{}", err.1);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
