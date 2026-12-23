//! Axum HTTP handlers for Phase B2: Real Upstream Absorption Spectroscopy Pipeline Wrapper.
//!
//! Endpoints:
//! - `GET  /api/upstream-spec/status`        — Probes real installed versions of `trident`,
//!   `linetools`, `VoigtFit`, `rbcodes`, `pyigm`, `specutils`, `salsa` (`astro-salsa`), and `astropy`.
//! - `POST /api/upstream-spec/load-spectrum` — Path-confined loader for real local FITS
//!   (`x1d`/`spec1d`/1D WCS/table), ECSV, HDF5, or ASCII/CSV/TSV spectra using real
//!   `specutils.Spectrum.read` in the managed `cgm` env when available, returning
//!   `{wave_a, flux, err, continuum, snr_median, metadata, engine_mode, ...}`.
//! - `POST /api/upstream-spec/run-step`      — Executes step-by-step spectroscopy operations
//!   (`continuum_fit`, `line_id`, `aodm`, `voigt_fit`, `trident_ray`, `salsa_absorbers`,
//!   `ew_limit`) using the real installed upstream Python package in the managed `cgm` env
//!   when available, with honest `engine_mode: "upstream" | "builtin_preview"` provenance,
//!   export/hand-off payloads, and reproducible Python scripts.

use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::Semaphore;

use crate::AppState;

/// Limit for one worker call and for its wait in the queue. A cold import from a network
/// filesystem takes over 60 s, and so did the `yt` imports on a busy shared node.
const WORKER_TIMEOUT_SECS: u64 = 180;
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_SPECTRUM_FILE_BYTES: u64 = 100 * 1024 * 1024; // 100 MiB
const MAX_SPECTRUM_PIXELS: usize = 32_768;
const MAX_WORKER_STDOUT_BYTES: usize = 32 * 1024 * 1024; // 32 MiB
const MAX_WORKER_STDERR_BYTES: usize = 256 * 1024; // 256 KiB
const MAX_CONCURRENT_WORKERS: usize = 4;

const ALLOWED_STEPS: &[&str] = &[
    "continuum_fit",
    "line_id",
    "aodm",
    "voigt_fit",
    "trident_ray",
    "salsa_absorbers",
    "ew_limit",
];

const ALLOWED_LINELISTS: &[&str] = &["ISM", "HI", "Strong", "EUV", "Galaxy"];

#[derive(Debug, Deserialize, Default)]
pub struct StatusQuery {
    #[serde(default)]
    pub refresh: bool,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct LoadSpectrumRequest {
    pub path: String,
    #[serde(default)]
    pub hdu: Option<serde_json::Value>,
    #[serde(default)]
    pub max_points: Option<usize>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
pub struct RunStepRequest {
    pub step: String,
    #[serde(default)]
    pub wave_a: Vec<f64>,
    #[serde(default)]
    pub flux: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub err: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub continuum: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub filename: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub source_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snapshot_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ray_path: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ionization_table: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ray_start: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ray_end: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub hdu: Option<serde_json::Value>,
    // Continuum fit params
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub poly_order: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigma_low: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sigma_high: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n_iter: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub basis: Option<String>,
    // Line ID / AODM / Voigt / Trident / SALSA / EW-limit params
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub linelist: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub z_abs: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snr_threshold: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub velocity_tol_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ion_name: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub rest_wave_a: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub f_osc: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gamma_s_inv: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_min_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub v_max_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub n_components: Option<u32>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fwhm_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub log_n: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub dlambda_a: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub snr: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub velocity_res_kms: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub absorber_min_log_n: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub salsa_frac: Option<f64>,
    #[serde(skip_deserializing, skip_serializing_if = "Option::is_none")]
    pub allowed_roots: Option<Vec<String>>,
}

fn worker_semaphore() -> &'static Semaphore {
    static SEM: OnceLock<Semaphore> = OnceLock::new();
    SEM.get_or_init(|| Semaphore::new(MAX_CONCURRENT_WORKERS))
}

/// Cached status with the managed envs it was probed in, so an env install or removal is seen
/// at once rather than after the TTL.
type StatusCacheEntry = (Instant, Vec<(&'static str, String)>, serde_json::Value);

fn status_cache() -> &'static Mutex<Option<StatusCacheEntry>> {
    static CACHE: OnceLock<Mutex<Option<StatusCacheEntry>>> = OnceLock::new();
    CACHE.get_or_init(|| Mutex::new(None))
}

fn locate_worker_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_SPEC_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Some(p);
        }
    }
    let candidates = crate::api_helpers::script_candidates("upstream_spec_worker.py");
    candidates.into_iter().find(|c| c.is_file())
}

fn is_allowed_spectrum_extension(path: &Path) -> bool {
    let lower_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if lower_name.ends_with(".fits.gz") {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some(
            "fits"
                | "fit"
                | "fts"
                | "ecsv"
                | "csv"
                | "tsv"
                | "txt"
                | "dat"
                | "asc"
                | "ascii"
                | "h5"
                | "hdf5"
        )
    )
}

fn is_allowed_snapshot_or_ray_extension(path: &Path) -> bool {
    let lower_name = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if lower_name.starts_with("info_") && lower_name.ends_with(".txt") {
        return true;
    }
    if path.extension().is_none()
        && (lower_name.starts_with("dd") || lower_name.starts_with("rd"))
    {
        return true;
    }
    matches!(
        path.extension()
            .and_then(|s| s.to_str())
            .map(|s| s.to_ascii_lowercase())
            .as_deref(),
        Some("h5" | "hdf5" | "fits" | "fit" | "txt" | "dat" | "par" | "out" | "bin" | "enzo" | "tipsy")
    )
}

/// Package each step runs in upstream: picks the managed env a step runs in (`envs`).
const STEP_TOOLKITS: &[(&str, &str)] = &[
    ("continuum_fit", "linetools"),
    ("line_id", "linetools"),
    ("aodm", "rbcodes"),
    ("voigt_fit", "VoigtFit"),
    ("trident_ray", "trident"),
    ("salsa_absorbers", "salsa"),
];

/// Upstream packages the status rows describe (the worker's `UPSTREAM_PACKAGES`).
const STATUS_TOOLKITS: &[&str] = &[
    "trident",
    "linetools",
    "VoigtFit",
    "rbcodes",
    "pyigm",
    "specutils",
    "salsa",
];

/// `python` is the interpreter and its managed env group (`None`: the default interpreter).
async fn invoke_worker(
    (python_bin, group): (&str, Option<&str>),
    flag: &str,
    stdin_payload: Option<Vec<u8>>,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let script = locate_worker_script().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Unable to locate scripts/upstream_spec_worker.py".to_string(),
        )
    })?;

    let limit = crate::toolkit_guard::worker_timeout(WORKER_TIMEOUT_SECS);
    let _permit = tokio::time::timeout(limit, worker_semaphore().acquire())
        .await
        .map_err(|_| {
            (
                StatusCode::SERVICE_UNAVAILABLE,
                "Upstream spectroscopy worker queue timed out".to_string(),
            )
        })?
        .map_err(|_| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                "Upstream spectroscopy worker semaphore closed".to_string(),
            )
        })?;

    let mut cmd = tokio::process::Command::new(python_bin);
    cmd.arg(&script)
        .arg(flag)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, group);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to launch upstream spectroscopy worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let io_future = async {
        let write_task = async {
            if let (Some(bytes), Some(mut stdin)) = (stdin_payload, stdin_pipe) {
                let _ = stdin.write_all(&bytes).await;
                let _ = stdin.shutdown().await;
            }
        };
        let stdout_task = async {
            let mut buf = Vec::new();
            let mut truncated = false;
            if let Some(out) = stdout_pipe {
                let mut limited = out.take((MAX_WORKER_STDOUT_BYTES + 1) as u64);
                limited.read_to_end(&mut buf).await?;
                if buf.len() > MAX_WORKER_STDOUT_BYTES {
                    truncated = true;
                    buf.truncate(MAX_WORKER_STDOUT_BYTES);
                    let mut remaining = limited.into_inner();
                    let _ = tokio::io::copy(&mut remaining, &mut tokio::io::sink()).await;
                }
            }
            Ok::<(Vec<u8>, bool), std::io::Error>((buf, truncated))
        };
        let stderr_task = async {
            let mut buf = Vec::new();
            if let Some(err) = stderr_pipe {
                let mut limited = err.take(MAX_WORKER_STDERR_BYTES as u64);
                limited.read_to_end(&mut buf).await?;
                if buf.len() >= MAX_WORKER_STDERR_BYTES {
                    let mut remaining = limited.into_inner();
                    let _ = tokio::io::copy(&mut remaining, &mut tokio::io::sink()).await;
                }
            }
            Ok::<Vec<u8>, std::io::Error>(buf)
        };
        let (_, stdout_res, stderr_res, status_res) =
            tokio::join!(write_task, stdout_task, stderr_task, child.wait());
        let (stdout, stdout_truncated) = stdout_res?;
        let stderr = stderr_res?;
        let status = status_res?;
        Ok::<(std::process::ExitStatus, Vec<u8>, bool, Vec<u8>), std::io::Error>((
            status,
            stdout,
            stdout_truncated,
            stderr,
        ))
    };

    let (status, stdout, stdout_truncated, stderr_bytes) =
        match tokio::time::timeout(limit, io_future).await {
            Ok(Ok(res)) => {
                pg_guard.disarm();
                res
            }
            Ok(Err(e)) => {
                pg_guard.kill_now();
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Upstream spectroscopy worker failed: {e}"),
                ));
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.kill().await;
                let _ = child.wait().await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    format!("Upstream spectroscopy worker timed out after {}s", limit.as_secs()),
                ));
            }
        };

    if !status.success() {
        let stderr = String::from_utf8_lossy(&stderr_bytes);
        let msg = stderr
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .unwrap_or("Upstream spectroscopy worker exited with error")
            .trim()
            .to_string();
        let code = if msg.starts_with("ValueError:") || msg.starts_with("FileNotFoundError:") {
            StatusCode::BAD_REQUEST
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        return Err((code, msg));
    }

    if stdout_truncated {
        return Err((
            StatusCode::INTERNAL_SERVER_ERROR,
            format!(
                "Upstream spectroscopy worker output exceeded {} MiB limit",
                MAX_WORKER_STDOUT_BYTES / (1024 * 1024)
            ),
        ));
    }

    serde_json::from_slice(&stdout).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Invalid JSON returned by upstream spectroscopy worker: {e}"),
        )
    })
}

fn validate_run_step_request(req: &RunStepRequest) -> Result<(), String> {
    let step = req.step.trim().to_ascii_lowercase();
    if !ALLOWED_STEPS.contains(&step.as_str()) {
        return Err(format!(
            "Unsupported step '{}'. Expected one of: {}",
            req.step,
            ALLOWED_STEPS.join(", ")
        ));
    }
    let has_sim_input = req
        .snapshot_path
        .as_deref()
        .map(str::trim)
        .is_some_and(|s| !s.is_empty())
        || req
            .ray_path
            .as_deref()
            .map(str::trim)
            .is_some_and(|s| !s.is_empty());
    let allow_empty_spectrum =
        has_sim_input && matches!(step.as_str(), "trident_ray" | "salsa_absorbers");

    if !(allow_empty_spectrum && req.wave_a.is_empty() && req.flux.is_empty()) {
        if req.wave_a.len() < 4 {
            return Err("`wave_a` must contain at least 4 pixels".to_string());
        }
        if req.wave_a.len() > MAX_SPECTRUM_PIXELS {
            return Err(format!(
                "`wave_a` exceeds maximum allowed length of {MAX_SPECTRUM_PIXELS} pixels"
            ));
        }
        if req.wave_a.len() != req.flux.len() {
            return Err("`wave_a` and `flux` must have identical lengths".to_string());
        }
        if let Some(ref err) = req.err {
            if err.len() != req.wave_a.len() {
                return Err("`err` must match `wave_a` length".to_string());
            }
            if !err.iter().all(|v| v.is_finite() && *v >= 0.0) {
                return Err("`err` values must be finite and non-negative".to_string());
            }
        }
        if let Some(ref cont) = req.continuum {
            if cont.len() != req.wave_a.len() {
                return Err("`continuum` must match `wave_a` length".to_string());
            }
            if !cont.iter().all(|v| v.is_finite() && *v > 0.0) {
                return Err("`continuum` values must be finite and positive".to_string());
            }
        }
        if !req.wave_a.iter().all(|v| v.is_finite() && *v > 0.0) {
            return Err("`wave_a` values must be finite and positive".to_string());
        }
        if !req.flux.iter().all(|v| v.is_finite()) {
            return Err("`flux` values must be finite".to_string());
        }
    }
    if let Some(ref ll) = req.linelist {
        let trimmed = ll.trim();
        if !trimmed.is_empty() && !ALLOWED_LINELISTS.contains(&trimmed) {
            return Err(format!(
                "Unsupported `linelist` '{}'. Expected one of: {}",
                trimmed,
                ALLOWED_LINELISTS.join(", ")
            ));
        }
    }
    for (name, coords) in [("ray_start", &req.ray_start), ("ray_end", &req.ray_end)] {
        if let Some(ref c) = coords {
            if c.len() != 3 || !c.iter().all(|v| v.is_finite() && (0.0..=1.0).contains(v)) {
                return Err(format!(
                    "`{name}` must contain 3 finite fractional coordinates in [0.0, 1.0]"
                ));
            }
        }
    }
    if let Some(dl) = req.dlambda_a {
        if !dl.is_finite() || dl <= 0.0 || dl > 5.0 {
            return Err("`dlambda_a` must be finite and within (0.0, 5.0]".to_string());
        }
    }
    if let Some(snr) = req.snr {
        if !snr.is_finite() || snr <= 0.0 || snr > 1e5 {
            return Err("`snr` must be finite and within (0.0, 1e5]".to_string());
        }
    }
    if let Some(vres) = req.velocity_res_kms {
        if !vres.is_finite() || !(0.5..=500.0).contains(&vres) {
            return Err("`velocity_res_kms` must be finite and within [0.5, 500.0]".to_string());
        }
    }
    if let Some(amin) = req.absorber_min_log_n {
        if !amin.is_finite() || !(8.0..=22.0).contains(&amin) {
            return Err("`absorber_min_log_n` must be finite and within [8.0, 22.0]".to_string());
        }
    }
    if let Some(frac) = req.salsa_frac {
        if !frac.is_finite() || !(0.1..=0.99).contains(&frac) {
            return Err("`salsa_frac` must be finite and within [0.1, 0.99]".to_string());
        }
    }
    if let Some(order) = req.poly_order {
        if order > 9 {
            return Err("`poly_order` must be in 0..=9".to_string());
        }
    }
    if let Some(n_comp) = req.n_components {
        if !(1..=3).contains(&n_comp) {
            return Err("`n_components` must be in 1..=3".to_string());
        }
    }
    if let (Some(vmin), Some(vmax)) = (req.v_min_kms, req.v_max_kms) {
        if !vmin.is_finite() || !vmax.is_finite() || vmin >= vmax {
            return Err("`v_min_kms` must be strictly less than `v_max_kms`".to_string());
        }
    }
    if let Some(rw) = req.rest_wave_a {
        if !rw.is_finite() || rw <= 0.0 {
            return Err("`rest_wave_a` must be positive and finite".to_string());
        }
    }
    if let Some(f) = req.f_osc {
        if !f.is_finite() || f <= 0.0 {
            return Err("`f_osc` must be positive and finite".to_string());
        }
    }
    if let Some(z) = req.z_abs {
        if !z.is_finite() || z < -0.5 || z > 20.0 {
            return Err("`z_abs` must be finite and within [-0.5, 20.0]".to_string());
        }
    }
    if let Some(gamma) = req.gamma_s_inv {
        if !gamma.is_finite() || gamma < 0.0 {
            return Err("`gamma_s_inv` must be finite and >= 0".to_string());
        }
    }
    if let Some(log_n) = req.log_n {
        if !log_n.is_finite() || !(5.0..=25.0).contains(&log_n) {
            return Err("`log_n` must be finite and within [5.0, 25.0]".to_string());
        }
    }
    if let Some(b) = req.b_kms {
        if !b.is_finite() || !(0.5..=1000.0).contains(&b) {
            return Err("`b_kms` must be finite and within [0.5, 1000.0]".to_string());
        }
    }
    if let Some(ref ion) = req.ion_name {
        let trimmed = ion.trim();
        if trimmed.is_empty()
            || trimmed.len() > 48
            || !trimmed
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | ' ' | '.' | '+' | '-'))
        {
            return Err(
                "`ion_name` must be 1..48 characters matching [A-Za-z0-9_ .+-]".to_string(),
            );
        }
    }
    Ok(())
}

/// `GET /api/upstream-spec/status`
pub async fn upstream_spec_status_handler(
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

    let groups = state.envs.managed_groups(STATUS_TOOLKITS.iter().copied());
    if !query.refresh {
        if let Ok(guard) = status_cache().lock() {
            if let Some((ts, ref g, ref cached)) = *guard {
                if ts.elapsed() < STATUS_CACHE_TTL && *g == groups {
                    return (StatusCode::OK, Json(cached.clone())).into_response();
                }
            }
        }
    }

    let default_python = crate::resolve_python_executable();
    match invoke_worker((&default_python, None), "--status", None).await {
        Ok(mut val) => {
            // Rows of packages that run in an installed managed env describe that env.
            for (g, py) in &groups {
                let probe = invoke_worker((py, Some(g)), "--status", None)
                    .await
                    .map_err(|(_, e)| e);
                crate::envs::overlay_status_rows(
                    &mut val,
                    &probe,
                    g,
                    ("packages", "name", "installed"),
                    crate::envs::group_for_toolkit,
                );
            }
            if !groups.is_empty() {
                let n = val["packages"]
                    .as_object()
                    .map_or(0, |o| o.values().filter(|p| p["installed"] == true).count());
                val["native_packages_count"] = serde_json::json!(n);
                val["any_upstream_available"] = serde_json::json!(n > 0);
            }
            if let Ok(mut guard) = status_cache().lock() {
                *guard = Some((Instant::now(), groups, val.clone()));
            }
            (StatusCode::OK, Json(val)).into_response()
        }
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-spec/load-spectrum`
pub async fn upstream_spec_load_spectrum_handler(
    State(state): State<AppState>,
    Json(req): Json<LoadSpectrumRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    let raw_path = req.path.trim().to_string();
    if raw_path.is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "`path` must not be empty" })),
        )
            .into_response();
    }

    let cache_root = state.cache.root().to_path_buf();
    let (canonical, allowed_root_strs) = match tokio::task::spawn_blocking(
        move || -> Result<(PathBuf, Vec<String>), String> {
            let roots = crate::security::allowed_data_roots(Some(&cache_root), true);
            let canon = crate::security::validate_confined_local_path(&raw_path, &roots, true)?;
            if !is_allowed_spectrum_extension(&canon) {
                let label = crate::security::sanitized_path_label(&canon);
                return Err(format!(
                    "Unsupported spectrum file extension for '{label}'. Allowed: FITS, HDF5, CSV, TSV, TXT, DAT, ASCII"
                ));
            }
            let meta = std::fs::metadata(&canon).map_err(|_| {
                let label = crate::security::sanitized_path_label(&canon);
                format!("Spectrum file '{label}' is not accessible")
            })?;
            if !meta.is_file() {
                return Err("Spectrum path must point to a regular file".to_string());
            }
            if meta.len() > MAX_SPECTRUM_FILE_BYTES {
                return Err(format!(
                    "Spectrum file exceeds maximum size of {} MiB",
                    MAX_SPECTRUM_FILE_BYTES / (1024 * 1024)
                ));
            }
            let root_strs = roots
                .iter()
                .map(|r| r.to_string_lossy().into_owned())
                .collect();
            Ok((canon, root_strs))
        },
    )
    .await
    {
        Ok(Ok(pair)) => pair,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Path validation failed: {e}") })),
            )
                .into_response();
        }
    };

    let worker_req = serde_json::json!({
        "path": canonical.to_string_lossy(),
        "allowed_roots": allowed_root_strs,
        "hdu": req.hdu,
        "max_points": req.max_points.unwrap_or(4096).clamp(128, 16_384),
    });
    let payload_bytes = match serde_json::to_vec(&worker_req) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to serialize worker request: {e}") })),
            )
                .into_response();
        }
    };

    // Route through the managed cgm env when installed so real specutils.Spectrum.read runs.
    let (python, group) = state
        .envs
        .toolkit_python("specutils", crate::resolve_python_executable);
    match invoke_worker((&python, group), "--load-spectrum", Some(payload_bytes)).await {
        Ok(mut val) => {
            if let Some(o) = val.as_object_mut() {
                o.insert("env_group".into(), serde_json::json!(group));
            }
            (StatusCode::OK, Json(val)).into_response()
        }
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-spec/run-step`
pub async fn upstream_spec_run_step_handler(
    State(state): State<AppState>,
    Json(mut req): Json<RunStepRequest>,
) -> Response {
    let (allowed, reason) = state.notebook.execution_policy();
    if !allowed {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": reason })),
        )
            .into_response();
    }

    if let Err(msg) = validate_run_step_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }

    let raw_source = req
        .source_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let raw_snapshot = req
        .snapshot_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let raw_ray = req
        .ray_path
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);
    let raw_ion_table = req
        .ionization_table
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(str::to_string);

    if raw_source.is_some()
        || raw_snapshot.is_some()
        || raw_ray.is_some()
        || raw_ion_table.is_some()
    {
        let cache_root = state.cache.root().to_path_buf();
        let confine_one =
            |raw: Option<String>,
             roots: &[PathBuf],
             is_spectrum: bool,
             label_kind: &str|
             -> Result<Option<String>, String> {
                let Some(raw_p) = raw else {
                    return Ok(None);
                };
                let canon = crate::security::validate_confined_local_path(&raw_p, roots, true)?;
                let ext_ok = if is_spectrum {
                    is_allowed_spectrum_extension(&canon)
                } else {
                    is_allowed_snapshot_or_ray_extension(&canon)
                };
                if !ext_ok {
                    let label = crate::security::sanitized_path_label(&canon);
                    return Err(format!(
                        "Unsupported {label_kind} file extension for '{label}'"
                    ));
                }
                let meta = std::fs::metadata(&canon).map_err(|_| {
                    let label = crate::security::sanitized_path_label(&canon);
                    format!("{label_kind} file '{label}' is not accessible")
                })?;
                if !meta.is_file() {
                    return Err(format!("{label_kind} path must point to a regular file"));
                }
                if is_spectrum && meta.len() > MAX_SPECTRUM_FILE_BYTES {
                    return Err(format!(
                        "Spectrum file exceeds maximum size of {} MiB",
                        MAX_SPECTRUM_FILE_BYTES / (1024 * 1024)
                    ));
                }
                Ok(Some(canon.to_string_lossy().into_owned()))
            };

        struct ConfinedStepPaths {
            source: Option<String>,
            snapshot: Option<String>,
            ray: Option<String>,
            ion_table: Option<String>,
            roots: Vec<String>,
        }

        match tokio::task::spawn_blocking(move || -> Result<ConfinedStepPaths, String> {
            let roots = crate::security::allowed_data_roots(Some(&cache_root), true);
            let source = confine_one(raw_source, &roots, true, "Spectrum")?;
            let snapshot = confine_one(raw_snapshot, &roots, false, "Snapshot")?;
            let ray = confine_one(raw_ray, &roots, false, "LightRay")?;
            let ion_table = confine_one(raw_ion_table, &roots, false, "Ionization table")?;
            let root_strs = roots
                .iter()
                .map(|r| r.to_string_lossy().into_owned())
                .collect();
            Ok(ConfinedStepPaths {
                source,
                snapshot,
                ray,
                ion_table,
                roots: root_strs,
            })
        })
        .await
        {
            Ok(Ok(paths)) => {
                req.source_path = paths.source;
                req.snapshot_path = paths.snapshot;
                req.ray_path = paths.ray;
                req.ionization_table = paths.ion_table;
                req.allowed_roots = Some(paths.roots);
            }
            Ok(Err(msg)) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Path validation failed: {e}") })),
                )
                    .into_response();
            }
        }
    } else {
        req.source_path = None;
        req.snapshot_path = None;
        req.ray_path = None;
        req.ionization_table = None;
    }

    let payload_bytes = match serde_json::to_vec(&req) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Failed to serialize step request: {e}") })),
            )
                .into_response();
        }
    };

    let toolkit = STEP_TOOLKITS
        .iter()
        .find(|(st, _)| req.step.trim().eq_ignore_ascii_case(st))
        .map_or("", |(_, t)| *t);
    let (python, group) = state
        .envs
        .toolkit_python(toolkit, crate::resolve_python_executable);
    match invoke_worker((&python, group), "--run-step", Some(payload_bytes)).await {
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
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn make_test_app() -> (axum::Router, std::path::PathBuf) {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-upstream-spec-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        (build_router(state), tmp)
    }

    fn write_sample_csv(dir: &std::path::Path) -> std::path::PathBuf {
        let path = dir.join("sample_qso_ovi.csv");
        let mut out = String::from("wave_a,flux,err\n");
        let obs_center = 1031.9261 * 1.226;
        for i in 0..120 {
            let w = obs_center - 4.0 + (i as f64) * (8.0 / 119.0);
            let dv = 299792.458 * (w - obs_center) / obs_center;
            let cont = 1.0 + 0.03 * ((w - obs_center) / 4.0);
            let tau = 1.15 * (-(dv / 32.0).powi(2)).exp();
            let flux = cont * (-tau).exp();
            let err = 0.035;
            out.push_str(&format!("{w:.5},{flux:.6},{err:.4}\n"));
        }
        std::fs::write(&path, out).unwrap();
        path
    }

    #[tokio::test]
    async fn api_upstream_spec_status_load_and_pipeline_steps() {
        let (app, tmp) = make_test_app();

        // 1. GET /api/upstream-spec/status probes all 8 packages
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/upstream-spec/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        for pkg in [
            "trident",
            "linetools",
            "VoigtFit",
            "rbcodes",
            "pyigm",
            "specutils",
            "salsa",
            "astropy",
        ] {
            assert!(
                status_val["packages"].get(pkg).is_some(),
                "Missing package probe entry for {pkg}"
            );
        }
        assert_eq!(status_val["total_packages_count"], 8);

        // 2. POST /api/upstream-spec/load-spectrum with real CSV file inside allowed roots
        let csv_path = write_sample_csv(&tmp);
        let load_req = Request::builder()
            .method("POST")
            .uri("/api/upstream-spec/load-spectrum")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "path": csv_path.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let load_resp = app.clone().oneshot(load_req).await.unwrap();
        assert_eq!(load_resp.status(), StatusCode::OK);
        let load_bytes = load_resp.into_body().collect().await.unwrap().to_bytes();
        let spec: serde_json::Value = serde_json::from_slice(&load_bytes).unwrap();
        assert_eq!(spec["wave_a"].as_array().unwrap().len(), 120);
        assert_eq!(spec["flux"].as_array().unwrap().len(), 120);
        assert_eq!(spec["err"].as_array().unwrap().len(), 120);
        assert_eq!(spec["continuum"].as_array().unwrap().len(), 120);
        assert!(spec["snr_median"].as_f64().unwrap() > 10.0);
        assert_eq!(spec["metadata"]["filename"], "sample_qso_ovi.csv");

        // 3. Path confinement & validation rejections -> 400 BAD_REQUEST
        for bad_path in [
            "",
            "../etc/passwd",
            "/etc/passwd",
            "-flag.csv",
            "bad\0name.csv",
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/upstream-spec/load-spectrum")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "path": bad_path }).to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(
                bad_resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 for path '{bad_path}'"
            );
        }

        // Disallowed extension inside allowed root -> 400
        let bad_ext_file = tmp.join("not_a_spectrum.sh");
        std::fs::write(&bad_ext_file, "#!/bin/sh\necho hi\n").unwrap();
        let bad_ext_req = Request::builder()
            .method("POST")
            .uri("/api/upstream-spec/load-spectrum")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "path": bad_ext_file.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let bad_ext_resp = app.clone().oneshot(bad_ext_req).await.unwrap();
        assert_eq!(bad_ext_resp.status(), StatusCode::BAD_REQUEST);

        // 4. POST /api/upstream-spec/run-step across all 7 pipeline steps
        for step in [
            "continuum_fit",
            "line_id",
            "aodm",
            "voigt_fit",
            "trident_ray",
            "salsa_absorbers",
            "ew_limit",
        ] {
            let step_body = serde_json::json!({
                "step": step,
                "wave_a": spec["wave_a"],
                "flux": spec["flux"],
                "err": spec["err"],
                "continuum": spec["continuum"],
                "filename": "sample_qso_ovi.csv",
                "z_abs": 0.226,
                "ion_name": "O VI 1031.93",
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254,
                "gamma_s_inv": 4.149e8,
                "v_min_kms": -150.0,
                "v_max_kms": 150.0,
                "n_components": 1,
                "fwhm_kms": 17.0
            });
            let step_req = Request::builder()
                .method("POST")
                .uri("/api/upstream-spec/run-step")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(step_body.to_string()))
                .unwrap();
            let step_resp = app.clone().oneshot(step_req).await.unwrap();
            assert_eq!(
                step_resp.status(),
                StatusCode::OK,
                "Step '{step}' did not return 200 OK"
            );
            let step_bytes = step_resp.into_body().collect().await.unwrap().to_bytes();
            let out: serde_json::Value = serde_json::from_slice(&step_bytes).unwrap();
            assert_eq!(out["step"], step);
            let mode = out["engine_mode"].as_str().unwrap();
            assert!(
                mode == "upstream" || mode == "builtin_preview",
                "Unexpected engine_mode '{mode}' for {step}"
            );
            assert!(
                !out["python_script"].as_str().unwrap_or("").is_empty(),
                "python_script missing for {step}"
            );
            assert_eq!(
                out["plot"]["x_values"].as_array().unwrap().len(),
                out["plot"]["residual"].as_array().unwrap().len()
            );
        }

        // 5. Confined simulation snapshot_path / ray_path / ionization_table / ray_start / ray_end + linelist + salsa params -> 200 OK
        let snap_file = tmp.join("dd0030");
        let ray_file = tmp.join("ray0.h5");
        let ion_file = tmp.join("hm2012.h5");
        std::fs::write(&snap_file, b"placeholder").unwrap();
        std::fs::write(&ray_file, b"placeholder").unwrap();
        std::fs::write(&ion_file, b"placeholder").unwrap();

        for (step, extra) in [
            (
                "line_id",
                serde_json::json!({ "linelist": "HI", "snr_threshold": 2.5, "velocity_tol_kms": 120.0 }),
            ),
            (
                "trident_ray",
                serde_json::json!({
                    "snapshot_path": snap_file.to_string_lossy(),
                    "ionization_table": ion_file.to_string_lossy(),
                    "ray_start": [0.1, 0.4, 0.5],
                    "ray_end": [0.9, 0.6, 0.5],
                    "dlambda_a": 0.05,
                    "snr": 25.0,
                    "log_n": 14.3,
                    "b_kms": 25.0
                }),
            ),
            (
                "salsa_absorbers",
                serde_json::json!({
                    "ray_path": ray_file.to_string_lossy(),
                    "velocity_res_kms": 12.0,
                    "absorber_min_log_n": 12.5,
                    "salsa_frac": 0.85
                }),
            ),
        ] {
            let mut body = serde_json::json!({
                "step": step,
                "wave_a": spec["wave_a"],
                "flux": spec["flux"],
                "err": spec["err"],
                "continuum": spec["continuum"],
                "filename": "sample_qso_ovi.csv",
                "z_abs": 0.226,
                "ion_name": "O VI 1031.93",
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254,
                "gamma_s_inv": 4.149e8,
                "v_min_kms": -150.0,
                "v_max_kms": 150.0
            });
            if let (Some(dst), Some(src)) = (body.as_object_mut(), extra.as_object()) {
                for (k, v) in src {
                    dst.insert(k.clone(), v.clone());
                }
            }
            let req = Request::builder()
                .method("POST")
                .uri("/api/upstream-spec/run-step")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "confined sim input failed for {step}");
        }

        // 6. ?refresh=true cache bypass on GET /api/upstream-spec/status
        {
            let mut guard = super::status_cache().lock().unwrap();
            if let Some((ref mut stamp, _, ref mut val)) = *guard {
                // Steps 2 to 5 start Python and can outlast STATUS_CACHE_TTL on a busy host.
                *stamp = std::time::Instant::now();
                val["_test_cache_marker"] = serde_json::json!(true);
            }
        }
        let cached_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/upstream-spec/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(cached_resp.status(), StatusCode::OK);
        let cached_val: serde_json::Value =
            serde_json::from_slice(&cached_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(cached_val["_test_cache_marker"], true);

        let refresh_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/upstream-spec/status?refresh=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(refresh_resp.status(), StatusCode::OK);
        let refresh_val: serde_json::Value =
            serde_json::from_slice(&refresh_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(refresh_val.get("_test_cache_marker").is_none());

        // 7. Invalid run-step payloads & out-of-coverage transition -> 400 BAD_REQUEST
        for bad_step in [
            serde_json::json!({ "step": "unknown_step", "wave_a": [1,2,3,4], "flux": [1,1,1,1] }),
            serde_json::json!({ "step": "aodm", "wave_a": [1,2], "flux": [1,1] }),
            serde_json::json!({ "step": "aodm", "wave_a": [1,2,3,4], "flux": [1,1,1] }),
            serde_json::json!({ "step": "aodm", "wave_a": [1,2,3,4], "flux": [1,1,1,1], "v_min_kms": 100.0, "v_max_kms": -100.0 }),
            serde_json::json!({
                "step": "aodm",
                "wave_a": spec["wave_a"],
                "flux": spec["flux"],
                "err": spec["err"],
                "continuum": spec["continuum"],
                "z_abs": 0.226,
                "rest_wave_a": 2796.3543,
                "f_osc": 0.6155,
                "v_min_kms": -150.0,
                "v_max_kms": 150.0
            }),
            serde_json::json!({
                "step": "aodm",
                "wave_a": spec["wave_a"],
                "flux": spec["flux"],
                "source_path": "/etc/passwd",
                "z_abs": 0.226,
                "rest_wave_a": 1031.9261,
                "f_osc": 0.13254
            }),
            serde_json::json!({
                "step": "trident_ray",
                "snapshot_path": "/etc/passwd",
                "ion_name": "H I"
            }),
            serde_json::json!({
                "step": "salsa_absorbers",
                "ray_path": "../outside.h5",
                "ion_name": "H I"
            }),
        ] {
            let bad_req = Request::builder()
                .method("POST")
                .uri("/api/upstream-spec/run-step")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_step.to_string()))
                .unwrap();
            let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
            assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn validate_run_step_rejects_ion_injection_and_out_of_bounds_physics() {
        let base = super::RunStepRequest {
            step: "voigt_fit".into(),
            wave_a: vec![1214.0, 1215.0, 1216.0, 1217.0],
            flux: vec![1.0, 0.5, 0.6, 1.0],
            err: None,
            continuum: None,
            filename: None,
            source_path: None,
            snapshot_path: None,
            ray_path: None,
            ionization_table: None,
            ray_start: None,
            ray_end: None,
            hdu: None,
            poly_order: None,
            sigma_low: None,
            sigma_high: None,
            n_iter: None,
            basis: None,
            linelist: None,
            z_abs: Some(0.1),
            snr_threshold: None,
            velocity_tol_kms: None,
            ion_name: Some("O VI 1031.93".into()),
            rest_wave_a: Some(1031.9261),
            f_osc: Some(0.13254),
            gamma_s_inv: Some(4.149e8),
            v_min_kms: Some(-150.0),
            v_max_kms: Some(150.0),
            n_components: Some(1),
            fwhm_kms: Some(17.0),
            log_n: Some(14.3),
            b_kms: Some(25.0),
            dlambda_a: None,
            snr: None,
            velocity_res_kms: None,
            absorber_min_log_n: None,
            salsa_frac: None,
            allowed_roots: None,
        };
        assert!(super::validate_run_step_request(&base).is_ok());

        let mut bad_ion = base.clone();
        bad_ion.ion_name = Some("O VI\"); import os; os.system('id') #".into());
        assert!(super::validate_run_step_request(&bad_ion).is_err());

        let mut bad_gamma = base.clone();
        bad_gamma.gamma_s_inv = Some(-1.0);
        assert!(super::validate_run_step_request(&bad_gamma).is_err());

        let mut bad_logn = base.clone();
        bad_logn.log_n = Some(500.0);
        assert!(super::validate_run_step_request(&bad_logn).is_err());

        let mut bad_b = base.clone();
        bad_b.b_kms = Some(0.1);
        assert!(super::validate_run_step_request(&bad_b).is_err());

        let mut bad_err_neg = base.clone();
        bad_err_neg.err = Some(vec![0.05, -0.01, 0.05, 0.05]);
        assert!(super::validate_run_step_request(&bad_err_neg).is_err());

        let mut bad_err_nan = base.clone();
        bad_err_nan.err = Some(vec![0.05, f64::NAN, 0.05, 0.05]);
        assert!(super::validate_run_step_request(&bad_err_nan).is_err());

        let mut bad_cont_zero = base.clone();
        bad_cont_zero.continuum = Some(vec![1.0, 0.0, 1.0, 1.0]);
        assert!(super::validate_run_step_request(&bad_cont_zero).is_err());

        let mut bad_cont_inf = base.clone();
        bad_cont_inf.continuum = Some(vec![1.0, f64::INFINITY, 1.0, 1.0]);
        assert!(super::validate_run_step_request(&bad_cont_inf).is_err());
    }

    #[test]
    fn upstream_spec_status_overlay_routes_cgm_packages_and_counts_installed() {
        let mut base = serde_json::json!({
            "packages": {
                "trident": { "name": "trident", "installed": false, "version": null },
                "linetools": { "name": "linetools", "installed": false, "version": null },
                "VoigtFit": { "name": "VoigtFit", "installed": false, "version": null },
                "rbcodes": { "name": "rbcodes", "installed": false, "version": null },
                "pyigm": { "name": "pyigm", "installed": false, "version": null },
                "specutils": { "name": "specutils", "installed": false, "version": null },
                "salsa": { "name": "salsa", "installed": false, "version": null },
                "astropy": { "name": "astropy", "installed": true, "version": "6.1.0" }
            },
            "native_packages_count": 1,
            "total_packages_count": 8,
            "any_upstream_available": true
        });
        let cgm_probe = Ok(serde_json::json!({
            "packages": {
                "trident": { "name": "trident", "installed": true, "version": "1.3.0" },
                "linetools": { "name": "linetools", "installed": true, "version": "0.3.2" },
                "VoigtFit": { "name": "VoigtFit", "installed": true, "version": "3.23.2" },
                "rbcodes": { "name": "rbcodes", "installed": true, "version": "3.0.1" },
                "pyigm": { "name": "pyigm", "installed": true, "version": "1.1.0" },
                "specutils": { "name": "specutils", "installed": true, "version": "1.16.0" },
                "salsa": { "name": "salsa", "installed": true, "version": "0.5.0" },
                "astropy": { "name": "astropy", "installed": false, "version": null }
            }
        }));
        crate::envs::overlay_status_rows(
            &mut base,
            &cgm_probe,
            "cgm",
            ("packages", "name", "installed"),
            crate::envs::group_for_toolkit,
        );
        for pkg in super::STATUS_TOOLKITS {
            assert_eq!(base["packages"][pkg]["installed"], true, "{pkg} must be overlaid from cgm");
            assert_eq!(base["packages"][pkg]["env_group"], "cgm", "{pkg} must carry env_group=cgm");
        }
        assert_eq!(base["packages"]["astropy"]["installed"], true, "astropy stays on default env");
        assert!(base["packages"]["astropy"].get("env_group").is_none());
    }
}
