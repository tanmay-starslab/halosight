//! Server API handlers for the `lenstronomy` Strong Gravitational Lensing Studio.
//!
//! - `POST /api/toolkits/lenstronomy/run`: strictly validates JSON object, preset (preserving
//!   explicit `preset: null`), and physical domain bounds (`400 Bad Request` on invalid values).
//!   When `engine_mode` is `"upstream"` or (`"auto"` and upstream `lenstronomy` is importable in
//!   the managed `dyn` uv env or `CGS_PYTHON`/`PATH`), invokes
//!   `scripts/upstream_lenstronomy_worker.py` with managed-env isolation to execute real upstream
//!   `lenstronomy` (`LensModel`, `LensCosmo`, `LensEquationSolver`, `LightModel`).
//!   When `engine_mode` is `"preview"` or (`"auto"` and upstream `lenstronomy` is absent), runs
//!   the built-in Rust analytical solver and labels it explicitly as `"analytical_preview"`.
//! - `GET  /api/toolkits/lenstronomy/status`: runs the bounded read-only local `lenstronomy`
//!   probe including the managed `dyn` uv env without exposing any host filesystem paths.
//! - `POST /api/toolkits/lenstronomy/upload`: parses uploaded `.fits`/`.fit`/`.hdf5`/`.h5`/
//!   `.csv`/`.dat`/`.txt`/`.json` observed lens data into observed multiple-image astrometry/
//!   time delays or a 2D cutout for model-vs-data residual comparison.

use crate::api_helpers::{bad_request, internal_error};
use crate::{resolve_python_executable, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::lenstronomy_toolkit::{
    detect_local_lenstronomy_bridge_with_python, generate_run_lenstronomy_script,
    run_lenstronomy_toolkit, validate_lenstronomy_request, CurvePoint2D, H0DelayPoint,
    LensedImageSolution, LensingCosmologySummary, LenstronomyPreset, LenstronomySummary,
    LenstronomyToolkitRequest, LenstronomyToolkitResponse, ObservedLensComparison,
    ObservedLensCutout, ObservedLensImage, LENSTRONOMY_BIBTEX,
};
use serde::Deserialize;
use serde_json::{Map, Value};
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

const UPSTREAM_LENSTRONOMY_TIMEOUT_SECS: u64 = 180; // cold import from a network filesystem takes over 60 s
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_UPLOAD_BASE64_BYTES: usize = 16 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS: &[&str] = &["fits", "fit", "hdf5", "h5", "csv", "dat", "txt", "json"];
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
struct UpstreamLenstronomyWorkerOutput {
    engine_mode: String,
    engine_used: String,
    engine_label: String,
    upstream_version: Option<String>,
    fallback_reason: Option<String>,
    grid_size: usize,
    fov_half_arcsec: f64,
    pixel_scale_arcsec: f64,
    cosmology: LensingCosmologySummary,
    summary: LenstronomySummary,
    images: Vec<LensedImageSolution>,
    tangential_critical: Vec<CurvePoint2D>,
    radial_critical: Vec<CurvePoint2D>,
    tangential_caustic: Vec<CurvePoint2D>,
    radial_caustic: Vec<CurvePoint2D>,
    h0_delay_curve: Vec<H0DelayPoint>,
    lensed_image: Vec<f64>,
    convergence_map: Vec<f64>,
    magnification_map: Vec<f64>,
    fermat_potential_map: Vec<f64>,
    deflection_mag_map: Vec<f64>,
    #[serde(default)]
    observed_comparison: Option<ObservedLensComparison>,
}

fn read_opt_f64(map: &Map<String, Value>, key: &str) -> Result<Option<f64>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => match num.as_f64() {
            Some(v) if v.is_finite() => Ok(Some(v)),
            _ => Err(format!("Parameter '{key}' must be a finite number.")),
        },
        Some(_) => Err(format!("Parameter '{key}' must be a finite number.")),
    }
}

fn read_opt_bool(map: &Map<String, Value>, key: &str) -> Result<Option<bool>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Bool(b)) => Ok(Some(*b)),
        Some(_) => Err(format!("Parameter '{key}' must be a boolean.")),
    }
}

fn read_opt_usize(map: &Map<String, Value>, key: &str) -> Result<Option<usize>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::Number(num)) => match num.as_u64() {
            Some(v) if v > 0 => Ok(Some(v as usize)),
            _ => Err(format!("Parameter '{key}' must be a positive integer.")),
        },
        Some(_) => Err(format!("Parameter '{key}' must be a positive integer.")),
    }
}

fn read_opt_string(map: &Map<String, Value>, key: &str) -> Result<Option<String>, String> {
    match map.get(key) {
        None | Some(Value::Null) => Ok(None),
        Some(Value::String(s)) => Ok(Some(s.clone())),
        Some(_) => Err(format!("Parameter '{key}' must be a string.")),
    }
}

fn resolve_lenstronomy_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_LENSTRONOMY_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_lenstronomy_worker.py") {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_lenstronomy_worker.py; set CGS_UPSTREAM_LENSTRONOMY_WORKER"
            .to_string(),
    )
}

async fn invoke_lenstronomy_worker(
    state: &AppState,
    mode: &str,
    stdin_json: &str,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let worker_script =
        resolve_lenstronomy_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let (python_exe, env_group) = state
        .envs
        .toolkit_python("lenstronomy", resolve_python_executable);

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
        .arg("--mode")
        .arg(mode)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("failed to spawn upstream lenstronomy worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();
    let wait_res = tokio::time::timeout(
        Duration::from_secs(UPSTREAM_LENSTRONOMY_TIMEOUT_SECS),
        async {
            let write_fut = async {
                if let Some(mut stdin) = stdin_pipe {
                    let _ = stdin.write_all(stdin_json.as_bytes()).await;
                    let _ = stdin.shutdown().await;
                }
            };
            let read_out = async {
                match stdout_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(
                        s,
                        MAX_WORKER_STDOUT_BYTES,
                    )
                    .await
                    .unwrap_or_else(|_| (Vec::new(), false)),
                    None => (Vec::new(), false),
                }
            };
            let read_err = async {
                match stderr_pipe {
                    Some(s) => crate::upstream_runner::read_bounded_and_drain(s, 64 * 1024)
                        .await
                        .map(|(b, _)| b)
                        .unwrap_or_default(),
                    None => Vec::new(),
                }
            };
            let (_, (out_buf, out_truncated), err_buf, status) =
                tokio::join!(write_fut, read_out, read_err, child.wait());
            (status, out_buf, out_truncated, err_buf)
        },
    )
    .await;

    let (status, out_buf, out_truncated, err_buf) = match wait_res {
        Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
            pg_guard.disarm();
            (status, out_buf, out_truncated, err_buf)
        }
        Ok((Err(e), _, _, _)) => {
            pg_guard.disarm();
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("upstream lenstronomy worker wait failed: {e}"),
            ));
        }
        Err(_) => {
            pg_guard.kill_now();
            let _ = child.start_kill();
            let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
            pg_guard.disarm();
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                "upstream lenstronomy worker timed out".to_string(),
            ));
        }
    };

    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::BAD_GATEWAY,
            "upstream lenstronomy worker output exceeded 8 MiB".to_string(),
        ));
    }

    if !status.success() {
        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let snippet: String = stderr_tail.trim().chars().take(400).collect();
        return Err((
            StatusCode::BAD_GATEWAY,
            if snippet.is_empty() {
                "upstream lenstronomy worker exited with an error".to_string()
            } else {
                snippet
            },
        ));
    }

    Ok(out_buf)
}

async fn run_upstream_lenstronomy_worker(
    state: &AppState,
    resolved_preset: Option<LenstronomyPreset>,
    req: &LenstronomyToolkitRequest,
) -> Result<LenstronomyToolkitResponse, (StatusCode, String)> {
    let stdin_json = serde_json::to_string(req).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("failed to serialize lenstronomy request: {e}"),
        )
    })?;

    let out_buf = invoke_lenstronomy_worker(state, "run", &stdin_json).await?;
    let parsed: UpstreamLenstronomyWorkerOutput =
        serde_json::from_slice(&out_buf).map_err(|e| {
            (
                StatusCode::BAD_GATEWAY,
                format!("invalid JSON from upstream lenstronomy worker: {e}"),
            )
        })?;

    let preset_label = resolved_preset
        .map(|p| p.label().to_string())
        .unwrap_or_else(|| "Custom Strong Lens".to_string());
    let preset_tag = resolved_preset.map(|p| p.id()).unwrap_or("custom_lens");
    let run_lenstronomy_py =
        generate_run_lenstronomy_script(req, preset_tag, &parsed.cosmology);

    Ok(LenstronomyToolkitResponse {
        preset_id: req.preset.clone(),
        preset_label,
        engine_mode: parsed.engine_mode,
        engine_used: parsed.engine_used,
        engine_label: parsed.engine_label,
        upstream_version: parsed.upstream_version,
        fallback_reason: parsed.fallback_reason,
        grid_size: parsed.grid_size,
        fov_half_arcsec: parsed.fov_half_arcsec,
        pixel_scale_arcsec: parsed.pixel_scale_arcsec,
        cosmology: parsed.cosmology,
        summary: parsed.summary,
        images: parsed.images,
        tangential_critical: parsed.tangential_critical,
        radial_critical: parsed.radial_critical,
        tangential_caustic: parsed.tangential_caustic,
        radial_caustic: parsed.radial_caustic,
        h0_delay_curve: parsed.h0_delay_curve,
        lensed_image: parsed.lensed_image,
        convergence_map: parsed.convergence_map,
        magnification_map: parsed.magnification_map,
        fermat_potential_map: parsed.fermat_potential_map,
        deflection_mag_map: parsed.deflection_mag_map,
        observed_comparison: parsed.observed_comparison,
        run_lenstronomy_py,
        bibtex: LENSTRONOMY_BIBTEX.to_string(),
    })
}

/// `POST /api/toolkits/lenstronomy/run`
pub async fn lenstronomy_toolkit_run_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Strictly validate preset and preserve explicit `preset: null`.
    let mut req = match obj.get("preset") {
        None => LenstronomyPreset::Rxj1131Quad.default_request(),
        Some(Value::Null) => {
            let mut base = LenstronomyPreset::Rxj1131Quad.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut base = LenstronomyPreset::Rxj1131Quad.default_request();
                base.preset = None;
                base
            } else {
                match LenstronomyPreset::from_name(trimmed) {
                    Some(p) => p.default_request(),
                    None => {
                        return bad_request(format!("Unsupported lenstronomy preset '{trimmed}'"));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Parameter 'preset' must be a string or null.");
        }
    };

    macro_rules! apply_f64 {
        ($field:ident) => {
            match read_opt_f64(obj, stringify!($field)) {
                Ok(Some(v)) => req.$field = v,
                Ok(None) => {}
                Err(e) => return bad_request(e),
            }
        };
    }

    apply_f64!(z_lens);
    apply_f64!(z_source);
    apply_f64!(h0_kms_mpc);
    apply_f64!(omega_m);
    apply_f64!(theta_e_arcsec);
    apply_f64!(axis_ratio_q);
    apply_f64!(lens_pa_deg);
    apply_f64!(gamma_ext);
    apply_f64!(gamma_ext_pa_deg);
    apply_f64!(subhalo_log10_m200);
    apply_f64!(subhalo_c200);
    apply_f64!(subhalo_x_arcsec);
    apply_f64!(subhalo_y_arcsec);
    apply_f64!(source_x_arcsec);
    apply_f64!(source_y_arcsec);
    apply_f64!(source_r_eff_arcsec);
    apply_f64!(source_sersic_n);
    apply_f64!(source_axis_ratio);
    apply_f64!(source_pa_deg);
    apply_f64!(fov_half_arcsec);

    match read_opt_bool(obj, "subhalo_enabled") {
        Ok(Some(b)) => req.subhalo_enabled = b,
        Ok(None) => {}
        Err(e) => return bad_request(e),
    }
    match read_opt_usize(obj, "grid_size") {
        Ok(Some(n)) => req.grid_size = n,
        Ok(None) => {}
        Err(e) => return bad_request(e),
    }
    match read_opt_string(obj, "engine_mode") {
        Ok(m) => req.engine_mode = m,
        Err(e) => return bad_request(e),
    }
    if let Some(v) = obj.get("observed_images").filter(|v| !v.is_null()) {
        match serde_json::from_value::<Vec<ObservedLensImage>>(v.clone()) {
            Ok(imgs) => req.observed_images = Some(imgs),
            Err(e) => return bad_request(format!("Invalid 'observed_images': {e}")),
        }
    }
    if let Some(v) = obj.get("observed_cutout").filter(|v| !v.is_null()) {
        match serde_json::from_value::<ObservedLensCutout>(v.clone()) {
            Ok(cut) => req.observed_cutout = Some(cut),
            Err(e) => return bad_request(format!("Invalid 'observed_cutout': {e}")),
        }
    }

    let (resolved_preset, validated_req) = match validate_lenstronomy_request(&req) {
        Ok(pair) => pair,
        Err(err) => return bad_request(err),
    };

    let requested_mode = validated_req
        .engine_mode
        .as_deref()
        .unwrap_or("auto")
        .trim()
        .to_ascii_lowercase();
    let effective_mode = if requested_mode == "auto" {
        match state.backends.mode_for("lenstronomy") {
            crate::backends_api::BackendExecutionMode::Upstream => "upstream".to_string(),
            crate::backends_api::BackendExecutionMode::Preview => "preview".to_string(),
            crate::backends_api::BackendExecutionMode::Auto => "auto".to_string(),
        }
    } else {
        requested_mode
    };

    if effective_mode != "preview" {
        match run_upstream_lenstronomy_worker(&state, resolved_preset, &validated_req).await {
            Ok(resp) => return Json(resp).into_response(),
            Err((code, msg)) => {
                if effective_mode == "upstream" {
                    return (
                        if code == StatusCode::BAD_GATEWAY {
                            StatusCode::SERVICE_UNAVAILABLE
                        } else {
                            code
                        },
                        Json(serde_json::json!({ "error": msg })),
                    )
                        .into_response();
                }
                // Honest fallback to Analytical Preview when managed dyn env / lenstronomy is absent
                let fallback_reason = msg;
                return match tokio::task::spawn_blocking(move || {
                    run_lenstronomy_toolkit(&validated_req)
                })
                .await
                {
                    Ok(Ok(mut resp)) => {
                        resp.fallback_reason = Some(fallback_reason);
                        Json(resp).into_response()
                    }
                    Ok(Err(err)) => bad_request(err),
                    Err(join_err) => {
                        internal_error(format!("lenstronomy solver task failed: {join_err}"))
                    }
                };
            }
        }
    }

    match tokio::task::spawn_blocking(move || run_lenstronomy_toolkit(&validated_req)).await {
        Ok(Ok(resp)) => Json(resp).into_response(),
        Ok(Err(err)) => bad_request(err),
        Err(join_err) => internal_error(format!(
            "lenstronomy solver task failed: {join_err}"
        )),
    }
}

/// `GET /api/toolkits/lenstronomy/status`
pub async fn lenstronomy_toolkit_status_handler(State(state): State<AppState>) -> Response {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("lenstronomy")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    match tokio::task::spawn_blocking(move || {
        detect_local_lenstronomy_bridge_with_python(managed_py.as_deref())
    })
    .await
    {
        Ok(status) => Json(status).into_response(),
        Err(join_err) => internal_error(format!(
            "lenstronomy status probe task failed: {join_err}"
        )),
    }
}

/// `POST /api/toolkits/lenstronomy/upload`
///
/// Parses uploaded observed lens data (`.fits`, `.fit`, `.hdf5`, `.h5`, `.csv`, `.dat`, `.txt`, `.json`)
/// into observed image positions/delays or a 2D cutout.
pub async fn lenstronomy_toolkit_upload_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let filename = match obj.get("filename").and_then(|v| v.as_str()) {
        Some(f) if !f.trim().is_empty() => f.trim().to_string(),
        _ => return bad_request("Missing non-empty 'filename'."),
    };
    let ext = filename
        .rsplit('.')
        .next()
        .unwrap_or("")
        .to_ascii_lowercase();
    if !ALLOWED_UPLOAD_EXTENSIONS.contains(&ext.as_str()) {
        return bad_request(format!(
            "Unsupported file extension '.{ext}'; supported: .fits, .fit, .hdf5, .h5, .csv, .dat, .txt, .json"
        ));
    }
    let content_b64 = match obj.get("content_base64").and_then(|v| v.as_str()) {
        Some(s) if !s.is_empty() => s,
        _ => return bad_request("Missing 'content_base64'."),
    };
    if content_b64.len() > MAX_UPLOAD_BASE64_BYTES {
        return bad_request("Uploaded file exceeds 16 MiB base64 limit.");
    }
    let grid_size = match read_opt_usize(obj, "grid_size") {
        Ok(Some(n)) => n.clamp(32, 96),
        Ok(None) => 64,
        Err(e) => return bad_request(e),
    };

    let worker_input = serde_json::json!({
        "filename": filename,
        "content_base64": content_b64,
        "grid_size": grid_size,
    })
    .to_string();

    match invoke_lenstronomy_worker(&state, "load-data", &worker_input).await {
        Ok(out_buf) => match serde_json::from_slice::<Value>(&out_buf) {
            Ok(parsed) => Json(parsed).into_response(),
            Err(e) => internal_error(format!("Invalid upload parser response: {e}")),
        },
        Err((_code, msg)) => bad_request(format!("Failed to parse uploaded lens data: {msg}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let ui_dir = crate::test_temp::unique_test_dir("cgs_lenstronomy_ui");
        let cache_dir = crate::test_temp::unique_test_dir("cgs_lenstronomy_cache");
        let state = AppState::new(ui_dir, cache_dir);
        Router::new()
            .route(
                "/api/toolkits/lenstronomy/run",
                post(lenstronomy_toolkit_run_handler),
            )
            .route(
                "/api/toolkits/lenstronomy/status",
                get(lenstronomy_toolkit_status_handler),
            )
            .route(
                "/api/toolkits/lenstronomy/upload",
                post(lenstronomy_toolkit_upload_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_solves_preset_and_preserves_explicit_null_preset() {
        let app = test_router();

        // 1. Valid preset run
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "rxj1131_quad",
                            "grid_size": 48,
                            "engine_mode": "preview"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "rxj1131_quad");
        assert_eq!(json["grid_size"], 48);
        assert_eq!(json["engine_mode"], "analytical_preview");
        assert_eq!(json["engine_used"], "builtin_rust");
        assert_eq!(json["images"].as_array().unwrap().len(), 4);
        assert!(json["summary"]["max_time_delay_days"].as_f64().unwrap() > 1.0);
        assert!(json["run_lenstronomy_py"]
            .as_str()
            .unwrap()
            .contains("LensModel"));
        assert!(json["bibtex"]
            .as_str()
            .unwrap()
            .contains("Birrer2018PDU"));

        // 2. Explicit `preset: null` must be preserved as null in response
        let custom_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "theta_e_arcsec": 1.35,
                            "axis_ratio_q": 0.88,
                            "grid_size": 36,
                            "engine_mode": "preview"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_body = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_json: Value = serde_json::from_slice(&custom_body).unwrap();
        assert!(custom_json["preset_id"].is_null());
        assert_eq!(custom_json["preset_label"], "Custom Strong Lens");
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_rejects_non_object_json_unknown_preset_and_invalid_domain() {
        let app = test_router();

        // 1. Non-object JSON (array) -> 400
        let arr_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(arr_resp.status(), StatusCode::BAD_REQUEST);

        // 2. Unknown preset -> 400
        let bad_preset_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "unknown_lens_999" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Invalid parameter type -> 400
        let bad_type_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "theta_e_arcsec": "not_a_number" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_type_resp.status(), StatusCode::BAD_REQUEST);

        // 4. Invalid physical domains -> 400 (no silent clamping)
        for bad_body in [
            serde_json::json!({ "z_lens": 0.0 }),
            serde_json::json!({ "z_lens": 1.2, "z_source": 0.9 }),
            serde_json::json!({ "theta_e_arcsec": 0.0 }),
            serde_json::json!({ "axis_ratio_q": 0.0 }),
            serde_json::json!({ "axis_ratio_q": 1.5 }),
            serde_json::json!({ "grid_size": 0 }),
        ] {
            let r = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/lenstronomy/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad_body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                r.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for {bad_body}"
            );
        }
    }

    #[tokio::test]
    async fn lenstronomy_status_endpoint_is_path_free_and_reports_honest_mode() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/lenstronomy/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "lenstronomy");
        assert_eq!(json["native_available"], true);
        assert!(json["external_available"].is_boolean());
        assert!(json["python_available"].is_boolean());
        let expected_mode = if json["external_available"].as_bool().unwrap() {
            "upstream"
        } else {
            "analytical_preview"
        };
        assert_eq!(json["mode"], expected_mode);
        let raw = String::from_utf8_lossy(&body);
        assert!(!raw.contains("/usr/"));
        assert!(!raw.contains("/home/"));
        assert!(!raw.contains("sys.executable"));
    }

    #[tokio::test]
    async fn lenstronomy_run_endpoint_preserves_hidden_preset_fields_on_custom_edit() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": null,
                            "z_lens": 0.222,
                            "z_source": 0.609,
                            "h0_kms_mpc": 67.4,
                            "omega_m": 0.315,
                            "theta_e_arcsec": 1.45,
                            "axis_ratio_q": 0.92,
                            "lens_pa_deg": 15.0,
                            "gamma_ext": 0.025,
                            "gamma_ext_pa_deg": -40.0,
                            "subhalo_enabled": false,
                            "subhalo_log10_m200": 9.0,
                            "subhalo_c200": 16.0,
                            "subhalo_x_arcsec": 1.25,
                            "subhalo_y_arcsec": 0.40,
                            "source_x_arcsec": 0.015,
                            "source_y_arcsec": 0.010,
                            "source_r_eff_arcsec": 0.28,
                            "source_sersic_n": 1.2,
                            "source_axis_ratio": 0.80,
                            "source_pa_deg": 35.0,
                            "fov_half_arcsec": 3.2,
                            "grid_size": 36,
                            "engine_mode": "preview"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert!(json["preset_id"].is_null());
        assert!((json["cosmology"]["omega_m"].as_f64().unwrap() - 0.315).abs() < 1e-6);
        assert!((json["fov_half_arcsec"].as_f64().unwrap() - 3.2).abs() < 1e-6);
    }

    #[tokio::test]
    async fn lenstronomy_upload_endpoint_rejects_unsupported_extension() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/lenstronomy/upload")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "filename": "payload.exe",
                            "content_base64": "AAAA"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
    }
}
