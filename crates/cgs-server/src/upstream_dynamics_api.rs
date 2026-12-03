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
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

use crate::{resolve_python_executable, security, AppState};

/// Supported initial-condition table extensions for `/api/upstream-dynamics/load-ic`.
const ALLOWED_IC_EXTENSIONS: &[&str] = &["csv", "tsv", "dat", "txt", "fits", "fit"];
/// Maximum initial-condition file size accepted by `/api/upstream-dynamics/load-ic` (25 MiB).
const MAX_IC_FILE_BYTES: u64 = 25 * 1024 * 1024;
/// Maximum stdout bytes read from `scripts/upstream_dynamics_worker.py` (8 MiB).
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
/// Maximum stderr bytes read from `scripts/upstream_dynamics_worker.py` (64 KiB).
const MAX_WORKER_STDERR_BYTES: usize = 64 * 1024;
/// Timeout for status & IC loading commands.
const SHORT_TIMEOUT_SECS: u64 = 15;
/// Timeout for dynamics / stream / HMF execution.
const RUN_TIMEOUT_SECS: u64 = 60;

const VALID_ENGINES: &[&str] = &[
    "agama", "galax", "gala", "galpy", "halox", "colossus", "auto",
];
const VALID_WORKFLOWS: &[&str] = &["orbit", "actions", "stream", "potential", "hmf"];
const VALID_COMPONENT_KINDS: &[&str] = &[
    "nfw",
    "miyamoto_nagai",
    "hernquist",
    "plummer",
    "isothermal",
    "jaffe",
];
const VALID_HMF_MODELS: &[&str] = &["tinker08", "sheth99", "watson13", "press74"];
const VALID_MDEFS: &[&str] = &["200m", "200c", "vir"];

#[derive(Debug, Clone, Deserialize)]
pub struct LoadIcRequest {
    pub path: String,
    #[serde(default = "default_frame")]
    pub frame: String,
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

impl Default for CosmologySpec {
    fn default() -> Self {
        Self {
            z: 0.0,
            log10_m_min: default_log10_m_min(),
            log10_m_max: default_log10_m_max(),
            n_mass_bins: default_n_mass_bins(),
            hmf_model: default_hmf_model(),
            mdef: default_mdef(),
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
    let candidates = [
        PathBuf::from("scripts/upstream_dynamics_worker.py"),
        PathBuf::from("../scripts/upstream_dynamics_worker.py"),
        PathBuf::from("../../scripts/upstream_dynamics_worker.py"),
        PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../../scripts/upstream_dynamics_worker.py"),
    ];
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
        let vals = [
            ic.x_kpc, ic.y_kpc, ic.z_kpc, ic.vx_kms, ic.vy_kms, ic.vz_kms,
        ];
        if !vals.iter().all(|v| v.is_finite()) {
            return Err(format!(
                "Initial condition #{idx} contains non-finite coordinates"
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
    if !(12..=120).contains(&c.n_mass_bins) {
        return Err("cosmology.n_mass_bins must be within [12, 120]".to_string());
    }
    let hmf_model = c.hmf_model.trim().to_ascii_lowercase();
    if !VALID_HMF_MODELS.contains(&hmf_model.as_str()) {
        return Err(format!("Unsupported hmf_model '{}'", c.hmf_model));
    }
    let mdef = c.mdef.trim().to_ascii_lowercase();
    if !VALID_MDEFS.contains(&mdef.as_str()) {
        return Err(format!("Unsupported mdef '{}'", c.mdef));
    }

    Ok(())
}

async fn read_bounded<R: AsyncRead + Unpin>(
    mut reader: R,
    max_bytes: usize,
) -> std::io::Result<Vec<u8>> {
    let mut buf = Vec::new();
    let mut chunk = [0u8; 8192];
    loop {
        let n = reader.read(&mut chunk).await?;
        if n == 0 {
            break;
        }
        let remaining = max_bytes.saturating_sub(buf.len());
        if remaining == 0 {
            break;
        }
        buf.extend_from_slice(&chunk[..n.min(remaining)]);
    }
    Ok(buf)
}

async fn run_worker_command(
    subcommand: &str,
    stdin_json: Option<String>,
    timeout_secs: u64,
) -> Result<serde_json::Value, (StatusCode, String)> {
    let script = locate_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;
    let python = resolve_python_executable();

    let mut cmd = Command::new(&python);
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

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to launch upstream dynamics worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    if let Some(body) = stdin_json {
        if let Some(mut stdin) = child.stdin.take() {
            let _ = stdin.write_all(body.as_bytes()).await;
            let _ = stdin.shutdown().await;
        }
    }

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
        let (out_res, err_res, status_res) = tokio::join!(
            read_bounded(stdout_pipe, MAX_WORKER_STDOUT_BYTES),
            read_bounded(stderr_pipe, MAX_WORKER_STDERR_BYTES),
            child.wait()
        );
        (out_res, err_res, status_res)
    };

    let (out_res, err_res, status_res) =
        match tokio::time::timeout(Duration::from_secs(timeout_secs), work).await {
            Ok(tuple) => {
                pg_guard.disarm();
                tuple
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.kill().await;
                let _ = child.wait().await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    format!("Upstream dynamics worker timed out after {timeout_secs}s"),
                ));
            }
        };

    let status = status_res.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Worker wait error: {e}"),
        )
    })?;
    let stdout_bytes = out_res.unwrap_or_default();
    let stderr_bytes = err_res.unwrap_or_default();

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

    serde_json::from_slice(&stdout_bytes).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Invalid JSON returned by upstream dynamics worker: {e}"),
        )
    })
}

/// `GET /api/upstream-dynamics/status`
pub async fn status_handler() -> Response {
    match run_worker_command("status", None, SHORT_TIMEOUT_SECS).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-dynamics/load-ic`
pub async fn load_ic_handler(
    State(state): State<AppState>,
    Json(req): Json<LoadIcRequest>,
) -> Response {
    let frame = req.frame.trim().to_ascii_lowercase();
    if !matches!(frame.as_str(), "auto" | "cartesian" | "icrs") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "frame must be one of: auto, cartesian, icrs"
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

    if let Ok(meta) = std::fs::metadata(&canonical) {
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

    let worker_payload = serde_json::json!({
        "path": canonical.to_string_lossy(),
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

    match run_worker_command("load-ic", Some(payload_str), SHORT_TIMEOUT_SECS).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err((code, msg)) => (code, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

/// `POST /api/upstream-dynamics/run`
pub async fn run_handler(Json(req): Json<UpstreamDynamicsRunRequest>) -> Response {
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

    match run_worker_command("run", Some(payload_str), RUN_TIMEOUT_SECS).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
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

        let mut bad_comp = base;
        bad_comp.potential_components = vec![PotentialComponentSpec {
            name: Some("bad".into()),
            kind: "nfw".into(),
            mass_msun: -10.0,
            scale_a_kpc: 15.0,
            scale_b_kpc: 0.0,
            concentration: None,
        }];
        assert!(validate_run_request(&bad_comp).is_err());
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
        for bad_path in ["../../etc/passwd", "/etc/passwd"] {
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
}
