//! Axum HTTP handlers for the pPXF Full-Spectrum Stellar Kinematics & Gas Fitting Studio:
//! - `GET /api/toolkits/ppxf/status`: reports the built-in Rust Analytical Preview engine and
//!   whether Python `ppxf` is installed (checking `CGS_PYTHON`, HaloSight's managed `ppxf` env,
//!   and `PATH`).
//! - `POST /api/toolkits/ppxf/run`: validates all numeric inputs and custom spectra (400 on
//!   invalid parameters or non-positive `flux_err`), then:
//!   - When `engine_mode` is `"upstream"` or (`"auto"` and upstream `ppxf` is available): invokes
//!     `scripts/upstream_ppxf_worker.py` in the resolved Python environment (with managed-env
//!     isolation and sanitized env) to run real upstream `ppxf.ppxf.ppxf` + `ppxf_util.log_rebin`
//!     + `ppxf_util.emission_lines`, returning `engine_mode = "upstream"`.
//!   - When `engine_mode` is `"preview"` or (`"auto"` and upstream `ppxf` is absent): runs the
//!     built-in Rust VarPro-LM kernel and returns `engine_mode = "analytical_preview"`.

use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::ppxf_toolkit::{
    detect_external_ppxf_with_python, format_ppxf_bibtex, generate_run_ppxf_script,
    prepare_ppxf_input, run_ppxf_fit, stellar_features, LosvdSample, PpxfEmissionLineResult,
    PpxfFitRequest, PpxfFitResult, PpxfGasKinematics, PpxfStellarKinematics, PpxfTemplateWeight,
    PreparedPpxfInput,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

use crate::{resolve_python_executable, AppState};

const UPSTREAM_PPXF_TIMEOUT_SECS: u64 = 120;
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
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

#[derive(Debug, Deserialize)]
struct UpstreamPpxfWorkerOutput {
    engine_mode: String,
    engine_label: String,
    upstream_version: Option<String>,
    velscale_kms: f64,
    n_pixels: usize,
    degree: i32,
    mdegree: usize,
    fit_gas: bool,
    stellar: PpxfStellarKinematics,
    gas: PpxfGasKinematics,
    chi2: f64,
    dof: usize,
    reduced_chi2: f64,
    rms_residual: f64,
    iterations: usize,
    converged: bool,
    wavelength_a: Vec<f64>,
    data_flux: Vec<f64>,
    flux_err: Vec<f64>,
    best_fit: Vec<f64>,
    stellar_component: Vec<f64>,
    gas_component: Vec<f64>,
    residual: Vec<f64>,
    emission_lines: Vec<PpxfEmissionLineResult>,
    template_weights: Vec<PpxfTemplateWeight>,
    losvd_profile: Vec<LosvdSample>,
    elapsed_ms: f64,
}

fn resolve_ppxf_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_PPXF_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_ppxf_worker.py") {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_ppxf_worker.py; set CGS_UPSTREAM_PPXF_WORKER"
            .to_string(),
    )
}

async fn run_upstream_ppxf_worker(
    state: &AppState,
    prepared: &PreparedPpxfInput,
) -> Result<PpxfFitResult, (StatusCode, String)> {
    let worker_script =
        resolve_ppxf_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let (python_exe, env_group) = state
        .envs
        .toolkit_python("ppxf", resolve_python_executable);

    let (start_v, start_sig, start_gv, start_gs) = match &prepared.truth_opt {
        Some(t) => (t.v_kms, t.sigma_kms, t.gas_v_kms, t.gas_sigma_kms),
        None => (0.0, 150.0, 0.0, 100.0),
    };

    let stdin_json = serde_json::json!({
        "wavelength_a": prepared.wavelength_a,
        "flux": prepared.data_flux,
        "flux_err": prepared.flux_err,
        "velscale_kms": prepared.velscale_kms,
        "degree": prepared.degree,
        "mdegree": prepared.mdegree,
        "fit_gas": prepared.fit_gas,
        "tie_gas_kinematics": prepared.tie_gas,
        "fit_moments_4": prepared.fit_moments_4,
        "start_v_kms": start_v,
        "start_sigma_kms": start_sig,
        "start_gas_v_kms": start_gv,
        "start_gas_sigma_kms": start_gs,
    })
    .to_string();

    let mut cmd = Command::new(&python_exe);
    cmd.env_clear();
    for key in ALLOWED_WORKER_ENV_VARS {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    crate::envs::isolate_managed_python(&mut cmd, env_group);
    cmd.env("PYTHONUNBUFFERED", "1")
        .arg(&worker_script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("failed to spawn upstream ppxf worker: {e}"),
        )
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_json.as_bytes())
            .await
            .map_err(|e| {
                (
                    StatusCode::BAD_GATEWAY,
                    format!("failed to write upstream ppxf stdin: {e}"),
                )
            })?;
    }

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let wait_res = tokio::time::timeout(Duration::from_secs(UPSTREAM_PPXF_TIMEOUT_SECS), async {
        let mut out_buf = Vec::new();
        let mut err_buf = Vec::new();
        let read_out = async {
            if let Some(ref mut s) = stdout_pipe {
                let mut limited = s.take((MAX_WORKER_STDOUT_BYTES + 1) as u64);
                let _ = limited.read_to_end(&mut out_buf).await;
            }
        };
        let read_err = async {
            if let Some(ref mut s) = stderr_pipe {
                let mut limited = s.take(64 * 1024);
                let _ = limited.read_to_end(&mut err_buf).await;
            }
        };
        tokio::join!(read_out, read_err);
        let status = child.wait().await;
        (status, out_buf, err_buf)
    })
    .await;

    let (status, out_buf, err_buf) = match wait_res {
        Ok((Ok(status), out_buf, err_buf)) => (status, out_buf, err_buf),
        Ok((Err(e), _, _)) => {
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("upstream ppxf worker wait failed: {e}"),
            ));
        }
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                "upstream ppxf worker timed out".to_string(),
            ));
        }
    };

    if out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::BAD_GATEWAY,
            "upstream ppxf worker output exceeded 8 MiB".to_string(),
        ));
    }

    if !status.success() {
        if let Ok(err_val) = serde_json::from_slice::<serde_json::Value>(&out_buf) {
            if let Some(msg) = err_val.get("error").and_then(|v| v.as_str()) {
                let code = if err_val
                    .get("error_code")
                    .and_then(|v| v.as_str())
                    .is_some_and(|c| c == "ValueError")
                {
                    StatusCode::BAD_REQUEST
                } else {
                    StatusCode::BAD_GATEWAY
                };
                return Err((code, format!("upstream ppxf error: {msg}")));
            }
        }
        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let snippet: String = stderr_tail.chars().take(400).collect();
        return Err((
            StatusCode::BAD_GATEWAY,
            format!("upstream ppxf worker failed: {snippet}"),
        ));
    }

    let parsed: UpstreamPpxfWorkerOutput = serde_json::from_slice(&out_buf).map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("invalid JSON from upstream ppxf worker: {e}"),
        )
    })?;

    let run_ppxf_py = generate_run_ppxf_script(
        prepared.preset.label(),
        parsed.velscale_kms,
        parsed.degree,
        parsed.mdegree,
        parsed.fit_gas,
        &parsed.stellar,
        &parsed.gas,
    );

    Ok(PpxfFitResult {
        engine_mode: parsed.engine_mode,
        engine_label: parsed.engine_label,
        upstream_version: parsed.upstream_version,
        env_group: env_group.map(str::to_string),
        preset_id: prepared.preset.id().to_string(),
        preset_label: prepared.preset.label().to_string(),
        velscale_kms: parsed.velscale_kms,
        n_pixels: parsed.n_pixels,
        degree: parsed.degree,
        mdegree: parsed.mdegree,
        fit_gas: parsed.fit_gas,
        stellar: parsed.stellar,
        gas: parsed.gas,
        chi2: parsed.chi2,
        dof: parsed.dof,
        reduced_chi2: parsed.reduced_chi2,
        rms_residual: parsed.rms_residual,
        iterations: parsed.iterations,
        converged: parsed.converged,
        wavelength_a: parsed.wavelength_a,
        data_flux: parsed.data_flux,
        flux_err: parsed.flux_err,
        best_fit: parsed.best_fit,
        stellar_component: parsed.stellar_component,
        gas_component: parsed.gas_component,
        residual: parsed.residual,
        emission_lines: parsed.emission_lines,
        template_weights: parsed.template_weights,
        losvd_profile: parsed.losvd_profile,
        features: stellar_features(),
        truth: prepared.truth_opt.clone(),
        run_ppxf_py,
        bibtex: format_ppxf_bibtex(),
        elapsed_ms: parsed.elapsed_ms,
    })
}

/// `GET /api/toolkits/ppxf/status` — reports the built-in Rust Analytical Preview fallback and
/// whether real upstream Python `ppxf` is installed (checking `CGS_PYTHON`, managed `ppxf` env,
/// and `PATH`).
pub async fn ppxf_toolkit_status_handler(State(state): State<AppState>) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("ppxf")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let isolate_managed = managed_py.is_some();
    let res = tokio::task::spawn_blocking(move || {
        detect_external_ppxf_with_python(managed_py.as_deref(), isolate_managed)
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ppxf bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/ppxf/run` — Run pPXF full-spectrum stellar kinematics & gas fitting
/// (Cappellari 2017, 2023) using real upstream `ppxf` when available/requested, or the built-in
/// Rust Analytical Preview fallback.
pub async fn ppxf_toolkit_run_handler(
    State(state): State<AppState>,
    Json(req): Json<PpxfFitRequest>,
) -> Response {
    let prepared = match prepare_ppxf_input(&req) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let want_upstream = match prepared.engine_mode.as_str() {
        "upstream" => true,
        "preview" => false,
        _ => {
            let managed_py = state
                .envs
                .managed_python_for_toolkit("ppxf")
                .map(|(_, p)| p.to_string_lossy().into_owned());
            let isolate_managed = managed_py.is_some();
            tokio::task::spawn_blocking(move || {
                detect_external_ppxf_with_python(managed_py.as_deref(), isolate_managed)
                    .external_available
            })
            .await
            .unwrap_or(false)
        }
    };

    if want_upstream {
        match run_upstream_ppxf_worker(&state, &prepared).await {
            Ok(result) => return (StatusCode::OK, Json(result)).into_response(),
            Err((code, msg)) => {
                if prepared.engine_mode == "upstream" {
                    return (code, Json(serde_json::json!({ "error": msg }))).into_response();
                }
                tracing::warn!(
                    "upstream ppxf execution failed in auto mode, falling back to Analytical Preview: {msg}"
                );
            }
        }
    }

    match tokio::task::spawn_blocking(move || run_ppxf_fit(&req)).await {
        Ok(Ok(result)) => (StatusCode::OK, Json(result)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(join_err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("pPXF task failed: {join_err}") })),
        )
            .into_response(),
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

    #[tokio::test]
    async fn api_toolkits_ppxf_rejects_invalid_params_with_400_and_reports_honest_preview() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-ppxf-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Invalid numeric parameters must return 400 BAD_REQUEST (never silently clamped)
        for bad_body in [
            serde_json::json!({ "snr": -5.0 }),
            serde_json::json!({ "velscale_kms": 5.0 }),
            serde_json::json!({ "degree": 12 }),
            serde_json::json!({ "mdegree": 12 }),
            serde_json::json!({ "gas_scale": -2.0 }),
            serde_json::json!({ "engine_mode": "not_a_mode" }),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/ppxf/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(bad_body.to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad_body}"
            );
        }

        // 2. Preview mode runs built-in Rust fallback with honest Analytical Preview label
        let preview_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/ppxf/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "star_forming_spiral",
                    "engine_mode": "preview",
                    "snr": 40.0
                })
                .to_string(),
            ))
            .unwrap();
        let preview_resp = app.clone().oneshot(preview_req).await.unwrap();
        assert_eq!(preview_resp.status(), StatusCode::OK);
        let bytes = preview_resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert!(val["engine_label"]
            .as_str()
            .unwrap()
            .contains("Analytical Preview"));

        // 3. Status endpoint returns honest native Analytical Preview label
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/ppxf/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let sbytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let sval: serde_json::Value = serde_json::from_slice(&sbytes).unwrap();
        assert!(sval["native_engine"]
            .as_str()
            .unwrap()
            .contains("Analytical Preview"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
