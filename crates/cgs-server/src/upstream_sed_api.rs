//! Phase B5: Real Upstream JWST Spectroscopy, Broadband SED & Cosmology Workbench Wrapper.
//!
//! Routes wired in `crates/cgs-server/src/lib.rs`:
//! - `GET  /api/upstream-sed/status`          — probe real installed versions of `msaexp`,
//!   `grizli`, `galapy`, `dsps`, `prospect`, `bagpipes`, `ppxf`, `lenstronomy`, `emcee`,
//!   `dynesty`, and `astropy`.
//! - `POST /api/upstream-sed/load-photometry` — path-confined loader for local FITS/CSV/TSV
//!   photometry tables or JWST 1D spectra.
//! - `POST /api/upstream-sed/run`             — execute SED/JWST fitting & Bayesian posterior
//!   sampling using the real installed upstream package when available, falling back cleanly
//!   with `engine_mode: "upstream" | "builtin_preview"` provenance, best-fit SED, posterior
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
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

use crate::{resolve_python_executable, security, upstream_runner, AppState};

/// Maximum wall-clock timeout for `GET /api/upstream-sed/status` and `load-photometry`.
const PROBE_TIMEOUT_SECS: u64 = 15;
/// Maximum wall-clock timeout for `POST /api/upstream-sed/run`.
const RUN_TIMEOUT_SECS: u64 = 60;
/// Maximum stdout bytes accepted from `scripts/upstream_sed_worker.py`.
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
/// Maximum local photometry/spectrum file size (50 MiB).
const MAX_PHOTOMETRY_FILE_BYTES: u64 = 50 * 1024 * 1024;
/// Maximum number of photometry/spectrum points accepted by `POST /api/upstream-sed/run`.
const MAX_INPUT_POINTS: usize = 4096;

/// Allowed upstream JWST/SED/cosmology engines.
pub const ALLOWED_SED_ENGINES: &[&str] = &[
    "msaexp",
    "grizli",
    "galapy",
    "dsps",
    "prospect",
    "prospector",
    "bagpipes",
    "ppxf",
    "lenstronomy",
];

/// Allowed posterior samplers.
pub const ALLOWED_SAMPLERS: &[&str] = &["auto", "emcee", "dynesty", "builtin_affine_mcmc"];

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
pub struct BestFitSummary {
    pub z: f64,
    pub log_mstar: f64,
    pub av_mag: f64,
    pub log_age_gyr: f64,
    pub log_z_zsun: f64,
    pub sfr_msun_yr: f64,
    pub m_uv: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UpstreamSedRunResponse {
    pub engine: String,
    pub engine_mode: String,
    pub engine_version: Option<String>,
    pub sampler_used: String,
    pub sampler_version: Option<String>,
    pub provenance_note: String,
    pub data_kind: String,
    pub n_points: usize,
    pub n_samples: usize,
    pub chi2: f64,
    pub reduced_chi2: f64,
    pub dof: usize,
    pub bic: f64,
    pub log_evidence: f64,
    pub best_fit: BestFitSummary,
    pub sed_curve: Vec<SedCurvePoint>,
    pub obs_residuals: Vec<ObsResidualPoint>,
    pub posterior_summary: Vec<PosteriorQuantile>,
    pub corner_marginals: CornerMarginals,
    pub reproducible_script: String,
    pub bibtex: String,
}

/// Resolve `scripts/upstream_sed_worker.py` across repo root, crate test dir, or env override.
pub fn resolve_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_SED_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    let candidates = [
        PathBuf::from("scripts/upstream_sed_worker.py"),
        PathBuf::from("../scripts/upstream_sed_worker.py"),
        PathBuf::from("../../scripts/upstream_sed_worker.py"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts/upstream_sed_worker.py"),
    ];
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

async fn invoke_worker(
    mode: &str,
    stdin_payload: Option<&[u8]>,
    timeout_secs: u64,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let script = resolve_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let python_exe = resolve_python_executable();

    let mut cmd = Command::new(&python_exe);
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

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to spawn Python upstream SED worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    if let Some(bytes) = stdin_payload {
        if let Some(mut stdin) = child.stdin.take() {
            stdin.write_all(bytes).await.map_err(|e| {
                (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Failed to write payload to upstream SED worker: {e}"),
                )
            })?;
            let _ = stdin.shutdown().await;
        }
    }

    let mut stdout_handle = child.stdout.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Upstream SED worker stdout pipe unavailable".to_string(),
        )
    })?;
    let mut stderr_handle = child.stderr.take().ok_or_else(|| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            "Upstream SED worker stderr pipe unavailable".to_string(),
        )
    })?;

    let read_fut = async move {
        let mut out_buf = Vec::new();
        let mut err_buf = Vec::new();
        let mut limited_out = (&mut stdout_handle).take((MAX_WORKER_STDOUT_BYTES + 1) as u64);
        let mut limited_err = (&mut stderr_handle).take(64 * 1024);
        let (o_res, e_res, status_res) = tokio::join!(
            limited_out.read_to_end(&mut out_buf),
            limited_err.read_to_end(&mut err_buf),
            child.wait()
        );
        (o_res, e_res, status_res, out_buf, err_buf)
    };

    let (o_res, _e_res, status_res, out_buf, err_buf) =
        match tokio::time::timeout(Duration::from_secs(timeout_secs), read_fut).await {
            Ok(tuple) => {
                pg_guard.disarm();
                tuple
            }
            Err(_) => {
                pg_guard.kill_now();
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    format!("Upstream SED worker timed out after {timeout_secs}s"),
                ));
            }
        };

    o_res.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed reading worker stdout: {e}"),
        )
    })?;

    if out_buf.len() > MAX_WORKER_STDOUT_BYTES {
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
        let err_msg = String::from_utf8_lossy(&err_buf).trim().to_string();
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
pub async fn upstream_sed_status_handler(State(_state): State<AppState>) -> Response {
    match invoke_worker("status", None, PROBE_TIMEOUT_SECS).await {
        Ok(bytes) => match serde_json::from_slice::<UpstreamSedStatusResponse>(&bytes) {
            Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Invalid worker status JSON: {e}") })),
            )
                .into_response(),
        },
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-sed/load-photometry`
pub async fn upstream_sed_load_photometry_handler(
    State(state): State<AppState>,
    Json(req): Json<LoadPhotometryRequest>,
) -> Response {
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

    let meta = match std::fs::metadata(&canonical) {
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

    let payload = match serde_json::to_vec(&serde_json::json!({
        "path": canonical.to_string_lossy()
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

    match invoke_worker("load-photometry", Some(&payload), PROBE_TIMEOUT_SECS).await {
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
    for (name, [lo, hi]) in &req.priors {
        if !lo.is_finite() || !hi.is_finite() || hi <= lo {
            return Err(format!(
                "Invalid prior bounds for '{name}': must be finite with min < max"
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
pub async fn upstream_sed_run_handler(
    State(_state): State<AppState>,
    Json(req): Json<UpstreamSedRunRequest>,
) -> Response {
    if let Err(msg) = validate_run_request(&req) {
        return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
            .into_response();
    }

    let payload = match serde_json::to_vec(&req) {
        Ok(b) => b,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Serialization error: {e}") })),
            )
                .into_response();
        }
    };

    match invoke_worker("run", Some(&payload), RUN_TIMEOUT_SECS).await {
        Ok(bytes) => match serde_json::from_slice::<UpstreamSedRunResponse>(&bytes) {
            Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
            Err(e) => (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Invalid SED run JSON: {e}") })),
            )
                .into_response(),
        },
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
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
        };
        assert!(validate_run_request(&req).is_err());

        req.engine = "msaexp".to_string();
        req.priors.insert("z".to_string(), [5.0, 2.0]);
        assert!(validate_run_request(&req).is_err());

        req.priors.insert("z".to_string(), [1.0, 10.0]);
        assert!(validate_run_request(&req).is_ok());
    }

    #[tokio::test]
    async fn status_endpoint_probes_all_11_packages() {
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
            "lenstronomy",
            "emcee",
            "dynesty",
            "astropy",
        ] {
            assert!(names.contains(&expected), "missing probed package {expected}");
        }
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
        assert!(parsed.engine_mode == "upstream" || parsed.engine_mode == "builtin_preview");
        assert!(parsed.sed_curve.len() >= 100);
        assert_eq!(parsed.posterior_summary.len(), 5);
        assert_eq!(parsed.corner_marginals.pairs_2d.len(), 6);
        assert!(parsed.reproducible_script.contains("bagpipes"));
        assert!(parsed.bibtex.contains("@article"));
    }
}
