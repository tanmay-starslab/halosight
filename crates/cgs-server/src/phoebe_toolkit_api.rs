//! Axum HTTP handlers for the PHOEBE Eclipsing Binary Light-Curve & RV Studio:
//! - `GET  /api/toolkits/phoebe/status`: Cached (`60s` TTL), bounded-timeout (`<= 3s`),
//!   path-free local external `phoebe` Python bridge probe using the managed `dyn` uv env
//!   (or resolved `CGS_PYTHON`/`PATH`).
//! - `POST /api/toolkits/phoebe/run`: Runs upstream Python `phoebe` via
//!   `scripts/upstream_phoebe_worker.py` when `engine_mode` is `"upstream"` or (`"auto"`
//!   and `phoebe` is available), or falls back honestly to the built-in Rust analytical
//!   preview solver (`engine_mode = "analytical_preview"`) with explicit `fallback_reason`.
//! - `POST /api/toolkits/phoebe/upload`: Parses uploaded `.csv`/`.tsv`/`.dat`/`.txt`/`.json`
//!   observed LC/RV tables for real model-vs-data residual and reduced-chi2 evaluation.

use crate::{resolve_python_executable, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::phoebe_toolkit::{
    compute_observed_comparison, detect_phoebe_bridge_with_python,
    detect_phoebe_bridge_with_python_refresh, parse_observed_phoebe_table, run_phoebe_toolkit,
    PhoebeRunRequest, PhoebeRunResponse,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const UPSTREAM_PHOEBE_TIMEOUT_SECS: u64 = 180; // cold import from a network filesystem takes over 60 s
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_UPLOAD_TEXT_BYTES: usize = 4 * 1024 * 1024;
const MAX_UPLOAD_BASE64_BYTES: usize = 6 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS: &[&str] = &["csv", "tsv", "dat", "txt", "json"];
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
struct UpstreamPhoebeWorkerOutput {
    engine_mode: String,
    engine_used: String,
    engine_label: String,
    upstream_version: Option<String>,
    flux_norm: Vec<f64>,
    delta_mag: Vec<f64>,
    rv1_kms: Vec<f64>,
    rv2_kms: Vec<f64>,
    primary_eclipse_depth: f64,
    secondary_eclipse_depth: f64,
    primary_eclipse_mag: f64,
    secondary_eclipse_mag: f64,
}

#[derive(Debug, Deserialize)]
pub struct PhoebeUploadPayload {
    pub filename: Option<String>,
    pub content: Option<String>,
    pub content_base64: Option<String>,
    pub period_days: Option<f64>,
    pub t0_days: Option<f64>,
}

fn resolve_phoebe_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_PHOEBE_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_phoebe_worker.py") {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_phoebe_worker.py; set CGS_UPSTREAM_PHOEBE_WORKER"
            .to_string(),
    )
}

async fn invoke_phoebe_worker(
    python_exe: &str,
    env_group: Option<&str>,
    stdin_json: &str,
) -> Result<UpstreamPhoebeWorkerOutput, (StatusCode, String)> {
    let worker_script =
        resolve_phoebe_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let mut cmd = Command::new(python_exe);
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
        .arg("run")
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("failed to spawn upstream phoebe worker: {e}"),
        )
    })?;

    if let Some(mut stdin) = child.stdin.take() {
        stdin
            .write_all(stdin_json.as_bytes())
            .await
            .map_err(|e| {
                (
                    StatusCode::BAD_GATEWAY,
                    format!("failed to write upstream phoebe stdin: {e}"),
                )
            })?;
    }

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();
    let wait_res = tokio::time::timeout(
        crate::toolkit_guard::worker_timeout(UPSTREAM_PHOEBE_TIMEOUT_SECS),
        async {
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
        },
    )
    .await;

    let (status, out_buf, err_buf) = match wait_res {
        Ok((Ok(status), out_buf, err_buf)) => (status, out_buf, err_buf),
        Ok((Err(e), _, _)) => {
            return Err((
                StatusCode::BAD_GATEWAY,
                format!("upstream phoebe worker wait failed: {e}"),
            ));
        }
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                format!("upstream phoebe worker timed out after {}s", crate::toolkit_guard::worker_timeout(UPSTREAM_PHOEBE_TIMEOUT_SECS).as_secs()),
            ));
        }
    };

    if out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::BAD_GATEWAY,
            "upstream phoebe worker output exceeded 8 MiB".to_string(),
        ));
    }

    if !status.success() {
        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let snippet: String = stderr_tail.trim().chars().take(400).collect();
        return Err((
            StatusCode::BAD_GATEWAY,
            if snippet.is_empty() {
                "upstream phoebe worker exited with an error".to_string()
            } else {
                snippet
            },
        ));
    }

    serde_json::from_slice::<UpstreamPhoebeWorkerOutput>(&out_buf).map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("invalid upstream phoebe worker JSON output: {e}"),
        )
    })
}

#[derive(Debug, Default, Deserialize)]
pub struct PhoebeStatusQuery {
    #[serde(default)]
    pub refresh: Option<bool>,
}

/// `GET /api/toolkits/phoebe/status`
pub async fn phoebe_status_handler(
    State(state): State<AppState>,
    Query(query): Query<PhoebeStatusQuery>,
) -> Response {
    let (python_exe, env_group) = state
        .envs
        .toolkit_python("phoebe", resolve_python_executable);
    let env_group_owned = env_group.map(str::to_string);
    let force_refresh = query.refresh.unwrap_or(false);
    match tokio::task::spawn_blocking(move || {
        detect_phoebe_bridge_with_python_refresh(
            Some(&python_exe),
            env_group_owned.as_deref(),
            force_refresh,
        )
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("PHOEBE bridge probe task failed: {err}")
            })),
        )
            .into_response(),
    }
}

fn decode_base64_bounded(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !b.is_ascii_whitespace())
        .collect();
    if cleaned.is_empty() || !cleaned.len().is_multiple_of(4) {
        return Err("Invalid base64 payload length".to_string());
    }
    let approx_len = (cleaned.len() / 4) * 3;
    if approx_len > max_bytes + 3 {
        return Err(format!("Decoded upload exceeds {max_bytes} byte limit"));
    }
    let val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("Invalid base64 character".to_string()),
        }
    };
    let mut out = Vec::with_capacity(approx_len);
    let (chunks, _) = cleaned.as_chunks::<4>();
    for (idx, chunk) in chunks.iter().enumerate() {
        let is_last = (idx + 1) * 4 == cleaned.len();
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] == b'=' {
            if !is_last || chunk[3] != b'=' {
                return Err("Invalid base64 padding".to_string());
            }
            break;
        }
        let c = val(chunk[2])?;
        out.push((b << 4) | (c >> 2));
        if chunk[3] == b'=' {
            if !is_last {
                return Err("Invalid base64 padding".to_string());
            }
            break;
        }
        let d = val(chunk[3])?;
        out.push((c << 6) | d);
        if out.len() > max_bytes {
            return Err(format!("Decoded upload exceeds {max_bytes} byte limit"));
        }
    }
    if out.len() > max_bytes {
        return Err(format!("Decoded upload exceeds {max_bytes} byte limit"));
    }
    Ok(out)
}

/// `POST /api/toolkits/phoebe/upload`
///
/// Parses uploaded `.csv`/`.tsv`/`.dat`/`.txt`/`.json` observed LC/RV data into
/// validated `observed_lc` / `observed_rv` arrays for overlay and real reduced-chi2.
pub async fn phoebe_upload_handler(Json(payload): Json<PhoebeUploadPayload>) -> Response {
    let filename = payload
        .filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("observed_lc_rv.csv");

    if let Some(ext) = std::path::Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
    {
        let lower = ext.to_ascii_lowercase();
        if !ALLOWED_UPLOAD_EXTENSIONS.contains(&lower.as_str()) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "Unsupported file extension '.{lower}'. Supported: {}",
                        ALLOWED_UPLOAD_EXTENSIONS.join(", ")
                    )
                })),
            )
                .into_response();
        }
    }

    let text = if let Some(raw_text) = payload.content {
        if raw_text.len() > MAX_UPLOAD_TEXT_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({ "error": "Uploaded table exceeds 4 MiB limit" })),
            )
                .into_response();
        }
        raw_text
    } else if let Some(b64) = payload.content_base64 {
        if b64.len() > MAX_UPLOAD_BASE64_BYTES {
            return (
                StatusCode::PAYLOAD_TOO_LARGE,
                Json(serde_json::json!({ "error": "Uploaded base64 payload exceeds 6 MiB limit" })),
            )
                .into_response();
        }
        match decode_base64_bounded(&b64, MAX_UPLOAD_TEXT_BYTES) {
            Ok(bytes) => {
                match String::from_utf8(bytes) {
                    Ok(s) => s,
                    Err(_) => {
                        return (
                            StatusCode::BAD_REQUEST,
                            Json(serde_json::json!({ "error": "Uploaded file must be valid UTF-8 text or JSON" })),
                        )
                            .into_response();
                    }
                }
            }
            Err(e) => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Invalid base64 upload: {e}") })),
                )
                    .into_response();
            }
        }
    } else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Upload requires either 'content' or 'content_base64'" })),
        )
            .into_response();
    };

    match parse_observed_phoebe_table(filename, &text, payload.period_days, payload.t0_days) {
        Ok(parsed) => (StatusCode::OK, Json(parsed)).into_response(),
        Err(msg) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/phoebe/run`
///
/// If `"preset"` is supplied in the JSON payload, preset defaults are seeded first
/// and any explicitly supplied keys override them.
pub async fn phoebe_run_handler(
    State(state): State<AppState>,
    Json(raw_payload): Json<serde_json::Value>,
) -> Response {
    let mut base = match raw_payload.get("preset") {
        None => serde_json::to_value(PhoebeRunRequest::default())
            .unwrap_or_else(|_| serde_json::json!({})),
        Some(serde_json::Value::Null) => serde_json::to_value(PhoebeRunRequest {
            preset: None,
            ..PhoebeRunRequest::default()
        })
        .unwrap_or_else(|_| serde_json::json!({})),
        Some(serde_json::Value::String(preset_name)) => {
            match PhoebeRunRequest::try_from_preset(preset_name) {
                Some(preset_req) => serde_json::to_value(preset_req)
                    .unwrap_or_else(|_| serde_json::json!({})),
                None => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({
                            "error": format!(
                                "Unknown PHOEBE preset '{}'. Valid presets: {}",
                                preset_name,
                                PhoebeRunRequest::KNOWN_PRESETS.join(", ")
                            )
                        })),
                    )
                        .into_response();
                }
            }
        }
        Some(_) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": "Invalid PHOEBE preset: expected a string or null"
                })),
            )
                .into_response();
        }
    };

    if let (Some(base_obj), Some(in_obj)) = (base.as_object_mut(), raw_payload.as_object()) {
        for (k, v) in in_obj {
            if k == "preset" {
                continue;
            }
            if !v.is_null() {
                base_obj.insert(k.clone(), v.clone());
            }
        }
    }

    let req: PhoebeRunRequest = match serde_json::from_value(base) {
        Ok(parsed) => parsed,
        Err(err) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Invalid PHOEBE request payload: {err}")
                })),
            )
                .into_response();
        }
    };

    let native_res = tokio::task::spawn_blocking(move || -> Result<PhoebeRunResponse, String> {
        run_phoebe_toolkit(&req)
    })
    .await;

    let mut response = match native_res {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("PHOEBE toolkit worker failed: {err}")
                })),
            )
                .into_response();
        }
    };

    // The same decision the status route reports: saved backend mode, then the request, then the default.
    let choice = crate::toolkit_guard::choose_engine_for("phoebe", crate::toolkit_guard::backend_mode(&state, "phoebe"), &raw_payload);
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
    if choice == crate::toolkit_guard::EngineChoice::Preview {
        return (StatusCode::OK, Json(response)).into_response();
    }

    let (python_exe, env_group) = state
        .envs
        .toolkit_python("phoebe", resolve_python_executable);
    // An installed env goes straight to the worker, which reports a missing package itself: the 3 s look-up
    // times out on a cold node and then said "not installed" for a minute.
    let phoebe_available = env_group.is_some() || {
        let py_for_probe = python_exe.clone();
        tokio::task::spawn_blocking(move || detect_phoebe_bridge_with_python(Some(&py_for_probe), None))
            .await
            .is_ok_and(|b| b.phoebe_available)
    };
    if !phoebe_available {
        let msg = "Upstream PHOEBE is not installed in the managed dyn environment; install via Settings -> Environments (dyn) or `pip install phoebe`.".to_string();
        if strict_upstream {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": msg,
                    "env_group": "dyn",
                    "install_command": "pip install phoebe"
                })),
            )
                .into_response();
        }
        response.fallback_reason = Some(msg);
        response.env_group = env_group.map(str::to_string);
        return (StatusCode::OK, Json(response)).into_response();
    }

    let phases: Vec<f64> = response.light_curve.iter().map(|p| p.phase).collect();
    let worker_input = serde_json::json!({
        "config": response.config,
        "roche": {
            "r1_eff_rsun": response.roche.r1_eff_rsun,
            "r2_eff_rsun": response.roche.r2_eff_rsun,
            "fillout_factor": response.roche.fillout_factor,
        },
        "derived": {
            "semi_major_axis_rsun": response.derived.semi_major_axis_rsun,
            "secondary_eclipse_phase": response.derived.secondary_eclipse_phase,
        },
        "phases": phases,
    });

    match invoke_phoebe_worker(&python_exe, env_group, &worker_input.to_string()).await {
        Ok(up)
            if up.flux_norm.len() == response.light_curve.len()
                && up.delta_mag.len() == response.light_curve.len()
                && up.rv1_kms.len() == response.rv_curve.len()
                && up.rv2_kms.len() == response.rv_curve.len() =>
        {
            for (i, pt) in response.light_curve.iter_mut().enumerate() {
                let noise = pt.obs_flux - pt.flux_norm;
                pt.flux_norm = up.flux_norm[i];
                pt.delta_mag = up.delta_mag[i];
                pt.obs_flux = (up.flux_norm[i] + noise).max(1e-6);
            }
            for (i, pt) in response.rv_curve.iter_mut().enumerate() {
                let n1 = pt.obs_rv1_kms - pt.rv1_kms;
                let n2 = pt.obs_rv2_kms - pt.rv2_kms;
                pt.rv1_kms = up.rv1_kms[i];
                pt.rv2_kms = up.rv2_kms[i];
                pt.obs_rv1_kms = up.rv1_kms[i] + n1;
                pt.obs_rv2_kms = up.rv2_kms[i] + n2;
            }
            response.derived.primary_eclipse_depth = up.primary_eclipse_depth;
            response.derived.secondary_eclipse_depth = up.secondary_eclipse_depth;
            response.derived.primary_eclipse_mag = up.primary_eclipse_mag;
            response.derived.secondary_eclipse_mag = up.secondary_eclipse_mag;

            // Re-evaluate real observed comparison against upstream PHOEBE curves
            let observed_comparison = compute_observed_comparison(
                &response.light_curve,
                &response.rv_curve,
                response.config.observed_lc.as_deref(),
                response.config.observed_rv.as_deref(),
                response.config.observed_dataset_name.as_deref(),
            );
            if let Some(ref cmp) = observed_comparison {
                if let Some(c) = cmp.lc_reduced_chi2 {
                    response.derived.lc_reduced_chi2 = c;
                }
                if let Some(c) = cmp.rv_reduced_chi2 {
                    response.derived.rv_reduced_chi2 = c;
                }
            }
            response.observed_comparison = observed_comparison;
            response.engine_mode = up.engine_mode;
            response.engine_used = up.engine_used;
            response.engine_label = up.engine_label;
            response.upstream_version = up.upstream_version;
            response.fallback_reason = None;
            response.env_group = env_group.map(str::to_string);
            (StatusCode::OK, Json(response)).into_response()
        }
        Ok(_) => {
            let msg = "Upstream PHOEBE worker returned mismatched curve lengths".to_string();
            if strict_upstream {
                return (
                    StatusCode::BAD_GATEWAY,
                    Json(serde_json::json!({ "error": msg })),
                )
                    .into_response();
            }
            response.fallback_reason = Some(msg);
            response.engine_label = "Analytical Preview (Native Rust — upstream fallback)".to_string();
            response.env_group = env_group.map(str::to_string);
            (StatusCode::OK, Json(response)).into_response()
        }
        Err((status_code, err_msg)) => {
            if strict_upstream {
                return (status_code, Json(serde_json::json!({ "error": err_msg }))).into_response();
            }
            response.fallback_reason = Some(if status_code == StatusCode::GATEWAY_TIMEOUT {
                crate::toolkit_guard::fallback_reason("PHOEBE", status_code, &err_msg)
            } else {
                format!("Upstream PHOEBE execution failed ({err_msg}); fell back to Analytical Preview (Native Rust).")
            });
            response.engine_label = "Analytical Preview (Native Rust — upstream fallback)".to_string();
            response.env_group = env_group.map(str::to_string);
            (StatusCode::OK, Json(response)).into_response()
        }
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
    async fn api_toolkits_phoebe_run_and_status_integration() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-phoebe-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Run with preset + override in explicit preview mode
        let body_json = serde_json::json!({
            "preset": "eccentric_eb",
            "engine_mode": "preview",
            "target_name": "DI_Her_Test",
            "inclination_deg": 89.2,
            "n_phases": 121
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit_id"], "phoebe");
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert_eq!(val["engine_used"], "native_rust_preview");
        assert_eq!(val["config"]["target_name"], "DI_Her_Test");
        assert_eq!(val["light_curve"].as_array().unwrap().len(), 121);
        assert_eq!(val["rv_curve"].as_array().unwrap().len(), 121);
        assert!(val["derived"]["primary_eclipse_depth"].as_f64().unwrap() > 0.0);
        assert!(val["run_phoebe_py"]
            .as_str()
            .unwrap()
            .contains("phoebe.default_binary("));
        assert!(val["bibtex"].as_str().unwrap().contains("Prsa2016PHOEBE"));

        // 2. Invalid morphology string => 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "morphology": "nonexistent_mode" }).to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 2b. Unrecognized preset identifier => 400 BAD_REQUEST
        let bad_preset_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "algoll" }).to_string(),
            ))
            .unwrap();
        let bad_preset_resp = app.clone().oneshot(bad_preset_req).await.unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);
        let bad_preset_bytes = bad_preset_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_preset_val: serde_json::Value = serde_json::from_slice(&bad_preset_bytes).unwrap();
        assert!(bad_preset_val["error"]
            .as_str()
            .unwrap()
            .contains("Unknown PHOEBE preset"));

        // 3. Upload observed LC/RV CSV and run with real residual comparison
        let csv_content = "phase,flux,err,rv1_kms,rv2_kms,rv_err\n\
            -0.25,1.00,0.01,60.0,-80.0,2.0\n\
            0.00,0.75,0.01,-8.5,-8.5,2.0\n\
            0.25,1.00,0.01,-75.0,65.0,2.0\n";
        let upload_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "filename": "kepler_obs.csv",
                    "content": csv_content,
                    "period_days": 4.2
                })
                .to_string(),
            ))
            .unwrap();
        let upload_resp = app.clone().oneshot(upload_req).await.unwrap();
        assert_eq!(upload_resp.status(), StatusCode::OK);
        let upload_bytes = upload_resp.into_body().collect().await.unwrap().to_bytes();
        let upload_val: serde_json::Value = serde_json::from_slice(&upload_bytes).unwrap();
        assert_eq!(upload_val["observed_lc"].as_array().unwrap().len(), 3);
        assert_eq!(upload_val["observed_rv"].as_array().unwrap().len(), 3);

        let run_obs_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/phoebe/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "detached_kepler",
                    "engine_mode": "preview",
                    "observed_dataset_name": upload_val["dataset_name"],
                    "observed_lc": upload_val["observed_lc"],
                    "observed_rv": upload_val["observed_rv"]
                })
                .to_string(),
            ))
            .unwrap();
        let run_obs_resp = app.clone().oneshot(run_obs_req).await.unwrap();
        assert_eq!(run_obs_resp.status(), StatusCode::OK);
        let run_obs_bytes = run_obs_resp.into_body().collect().await.unwrap().to_bytes();
        let run_obs_val: serde_json::Value = serde_json::from_slice(&run_obs_bytes).unwrap();
        assert_eq!(run_obs_val["observed_comparison"]["n_lc_points"], 3);
        assert_eq!(run_obs_val["observed_comparison"]["n_rv_points"], 3);
        assert!(run_obs_val["observed_comparison"]["lc_reduced_chi2"].is_number());
        assert!(run_obs_val["observed_comparison"]["rv_reduced_chi2"].is_number());

        // 4. GET /api/toolkits/phoebe/status?refresh=true returns safe path-free bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/phoebe/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_text = String::from_utf8_lossy(&status_bytes);
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["toolkit_id"], "phoebe");
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["probe_cached"], false);
        assert_eq!(status_val["install_command"], "pip install phoebe");
        assert!(!status_text.contains("python_executable"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
