//! Dual-Engine server API handlers for the emcee / dynesty Bayesian Inference Studio.
//!
//! - `GET  /api/toolkits/emcee-dynesty/status`: cached (60s TTL), bounded (<= 2.5s),
//!   path-free local Python `emcee` / `dynesty` bridge status.
//! - `POST /api/toolkits/emcee-dynesty/run`: validates JSON object & preset strictly,
//!   preserves explicit `preset: null`, executes the native Rust Goodman-Weare MCMC +
//!   Dynamic Nested Sampling engine on `spawn_blocking`, and returns `500` on JoinError.

use crate::api_helpers::{bad_request, internal_error, script_candidates};
use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{envs, resolve_python_executable, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::emcee_dynesty_toolkit::{
    probe_emcee_dynesty_bridge_for_python, run_emcee_dynesty_toolkit, EmceeDynestyPreset,
    EmceeDynestyRequest,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

/// `GET /api/toolkits/emcee-dynesty/status`
pub async fn emcee_dynesty_status_handler(State(state): State<AppState>) -> Response {
    let (python, group) = state
        .envs
        .toolkit_python("emcee-dynesty", resolve_python_executable);
    let installed = state.envs.installed_envs();
    let isolate_managed = group.is_some();
    let cache_key = format!("{python}|{isolate_managed}|{installed:?}");
    match tokio::task::spawn_blocking(move || {
        probe_emcee_dynesty_bridge_for_python(
            Some((python.as_str(), isolate_managed)),
            Some(cache_key.as_str()),
        )
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!("emcee/dynesty status probe worker failed: {err}")),
    }
}

/// `POST /api/toolkits/emcee-dynesty/run`
pub async fn emcee_dynesty_run_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let mode = match state.backends.mode_for("emcee-dynesty") {
        BackendExecutionMode::Auto => match state.backends.mode_for("emcee") {
            BackendExecutionMode::Auto => state.backends.mode_for("dynesty"),
            other => other,
        },
        other => other,
    };
    if mode == BackendExecutionMode::Upstream {
        let (python, group) = state
            .envs
            .toolkit_python("emcee-dynesty", resolve_python_executable);
        let installed = state.envs.installed_envs();
        let isolate_managed = group.is_some();
        let cache_key = format!("{python}|{isolate_managed}|{installed:?}");
        let probe = tokio::task::spawn_blocking(move || {
            probe_emcee_dynesty_bridge_for_python(
                Some((python.as_str(), isolate_managed)),
                Some(cache_key.as_str()),
            )
        })
        .await;
        match probe {
            Ok(status) if !status.emcee_available && !status.dynesty_available => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(json!({
                        "error": "Backend execution mode for emcee-dynesty is set to 'upstream', but neither emcee nor dynesty is installed in the managed 'cgm' environment. Install the 'cgm' environment or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(err) => {
                return internal_error(format!("emcee/dynesty status probe worker failed: {err}"));
            }
            Ok(_) => {}
        }
    }

    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    // Inspect `preset` field carefully:
    // - Missing or `null` -> preserve `preset: None`
    // - Empty/whitespace string -> preserve `preset: None`
    // - Non-empty string -> must match a known preset or return 400 Bad Request
    // - Non-string, non-null value -> return 400 Bad Request
    let mut base_req = EmceeDynestyRequest::default();
    let explicit_preset = match obj.get("preset") {
        None | Some(Value::Null) => {
            base_req.preset = None;
            None
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                base_req.preset = None;
                None
            } else {
                match EmceeDynestyPreset::from_name(trimmed) {
                    Some(preset) => {
                        base_req = preset.default_request();
                        Some(preset)
                    }
                    None => {
                        return bad_request(format!(
                            "Unknown emcee/dynesty preset '{}'. Valid presets: exoplanet_rv, galaxy_rotation, schechter_lf, powerlaw_sed.",
                            trimmed
                        ));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
    };

    // Deserialize partial overrides from the JSON object cleanly
    if let Some(model_val) = obj.get("model") {
        match model_val {
            Value::String(s) => match EmceeDynestyPreset::from_name(s) {
                Some(m) => {
                    if explicit_preset.is_none() {
                        base_req = m.default_request();
                        base_req.preset = None;
                    } else {
                        base_req.model = m;
                    }
                }
                None => {
                    return bad_request(format!(
                        "Unknown model '{}'. Valid models: exoplanet_rv, galaxy_rotation, schechter_lf, powerlaw_sed.",
                        s
                    ));
                }
            },
            Value::Null => {}
            _ => return bad_request("Field 'model' must be a string."),
        }
    }

    if let Some(v) = obj.get("n_walkers") {
        match v.as_u64() {
            Some(n) => base_req.n_walkers = n as usize,
            None => return bad_request("Field 'n_walkers' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("n_steps") {
        match v.as_u64() {
            Some(n) => base_req.n_steps = n as usize,
            None => return bad_request("Field 'n_steps' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("burn_in_frac") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.burn_in_frac = f,
            _ => return bad_request("Field 'burn_in_frac' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("stretch_a") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.stretch_a = f,
            _ => return bad_request("Field 'stretch_a' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("n_live") {
        match v.as_u64() {
            Some(n) => base_req.n_live = n as usize,
            None => return bad_request("Field 'n_live' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("dlogz_tol") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.dlogz_tol = f,
            _ => return bad_request("Field 'dlogz_tol' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("dynamic_nested") {
        match v.as_bool() {
            Some(b) => base_req.dynamic_nested = b,
            None => return bad_request("Field 'dynamic_nested' must be a boolean."),
        }
    }
    if let Some(v) = obj.get("noise_scale") {
        match v.as_f64() {
            Some(f) if f.is_finite() => base_req.noise_scale = f,
            _ => return bad_request("Field 'noise_scale' must be a finite number."),
        }
    }
    if let Some(v) = obj.get("n_data") {
        match v.as_u64() {
            Some(n) => base_req.n_data = n as usize,
            None => return bad_request("Field 'n_data' must be a non-negative integer."),
        }
    }
    if let Some(v) = obj.get("seed") {
        match v.as_u64() {
            Some(n) => base_req.seed = n,
            None => return bad_request("Field 'seed' must be a non-negative integer."),
        }
    }

    let prefer_upstream = prefer_upstream_from_request(mode, &payload);
    let requested_sampler = obj
        .get("sampler")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| matches!(*s, "emcee" | "dynesty"))
        .unwrap_or("emcee")
        .to_string();

    let mut resp =
        match tokio::task::spawn_blocking(move || run_emcee_dynesty_toolkit(&base_req)).await {
            Ok(Ok(resp)) => resp,
            Ok(Err(err)) => return bad_request(err),
            Err(join_err) => return internal_error(format!("emcee/dynesty worker failed: {join_err}")),
        };

    if prefer_upstream {
        let model_slug = match resp.model {
            EmceeDynestyPreset::ExoplanetRv => "exoplanet_rv",
            EmceeDynestyPreset::GalaxyRotation => "galaxy_rotation",
            EmceeDynestyPreset::SchechterLf => "schechter_lf",
            EmceeDynestyPreset::PowerlawSed => "powerlaw_sed",
        };
        let up_req = json!({
            "sampler": requested_sampler,
            "model": model_slug,
            "n_walkers": resp.n_walkers,
            "n_steps": resp.n_steps,
            "n_live": resp.n_live,
            "data": resp.data,
            "parameters": resp.parameters,
        });
        let (status, val) = run_managed_python_worker_value(
            &state,
            "emcee-dynesty",
            "upstream_emcee_dynesty_worker.py",
            &[],
            up_req,
        )
        .await;
        if status == StatusCode::OK
            && val.get("ok").and_then(|v| v.as_bool()) == Some(true)
            && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            let is_dynesty = val.get("sampler_used").and_then(|v| v.as_str()) == Some("dynesty");
            if let Some(acc) = val.get("acceptance_fraction").and_then(|v| v.as_f64()) {
                resp.summary.mcmc_acceptance_fraction = acc;
            }
            if let Some(logz) = val.get("log_evidence").and_then(|v| v.as_f64()) {
                resp.summary.nested_log_z = logz;
            }
            if let Some(logz_err) = val.get("log_evidence_err").and_then(|v| v.as_f64()) {
                resp.summary.nested_log_z_err = logz_err;
            }
            if let Some(up_params) = val.get("parameters").and_then(|v| v.as_array()) {
                for (dst, src) in resp.parameters.iter_mut().zip(up_params.iter()) {
                    if is_dynesty {
                        if let Some(m) = src.get("median").and_then(|v| v.as_f64()) {
                            dst.nested_median = m;
                        }
                        if let Some(em) = src.get("err_minus").and_then(|v| v.as_f64()) {
                            dst.nested_err_minus = em;
                        }
                        if let Some(ep) = src.get("err_plus").and_then(|v| v.as_f64()) {
                            dst.nested_err_plus = ep;
                        }
                    } else {
                        if let Some(m) = src.get("median").and_then(|v| v.as_f64()) {
                            dst.mcmc_median = m;
                        }
                        if let Some(em) = src.get("err_minus").and_then(|v| v.as_f64()) {
                            dst.mcmc_err_minus = em;
                        }
                        if let Some(ep) = src.get("err_plus").and_then(|v| v.as_f64()) {
                            dst.mcmc_err_plus = ep;
                        }
                    }
                }
            }
            if let Ok(mut out_val) = serde_json::to_value(&resp) {
                if let Some(out_obj) = out_val.as_object_mut() {
                    out_obj.insert("engine_mode".to_string(), json!("upstream"));
                    if let Some(eu) = val.get("engine_used") {
                        out_obj.insert("engine_used".to_string(), eu.clone());
                    }
                    if let Some(su) = val.get("sampler_used") {
                        out_obj.insert("sampler_used".to_string(), su.clone());
                    }
                    if let Some(note) = val.get("provenance_note") {
                        out_obj.insert("provenance_note".to_string(), note.clone());
                    }
                    if let Some(eg) = val.get("env_group") {
                        out_obj.insert("env_group".to_string(), eg.clone());
                    }
                }
                return (StatusCode::OK, Json(out_val)).into_response();
            }
        } else if mode == BackendExecutionMode::Upstream {
            let err_msg = val
                .get("error")
                .and_then(|v| v.as_str())
                .unwrap_or("Backend execution mode for emcee-dynesty is set to 'upstream', but upstream emcee/dynesty execution failed.");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({ "error": err_msg })),
            )
                .into_response();
        }
    }

    (StatusCode::OK, Json(resp)).into_response()
}

/// Allowed Wave 3c toolkits for bounded upload inspection and managed-env upstream execution.
const ALLOWED_MCMC_SIM_TOOLKITS: &[&str] = &[
    "emcee-dynesty",
    "galfit",
    "eazy-sextractor",
    "swift",
    "enzo-grackle",
];

/// Strict upload file extension allowlist.
const ALLOWED_UPLOAD_EXTENSIONS: &[&str] = &[
    "csv", "tsv", "txt", "dat", "ecsv", "fits", "fit", "hdf5", "h5", "cat", "param", "json",
];

/// Maximum decoded upload size (12 MiB).
const MAX_UPLOAD_DECODED_BYTES: usize = 12 * 1024 * 1024;
/// Maximum worker stdout bytes (4 MiB).
const MAX_WORKER_STDOUT_BYTES: usize = 4 * 1024 * 1024;
/// Minimal allowlisted host environment variables forwarded to the worker.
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
];

static TEMP_UPLOAD_SEQ: AtomicU64 = AtomicU64::new(1);

struct TempUploadGuard {
    dir: PathBuf,
}

impl Drop for TempUploadGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.dir);
    }
}

fn validate_mcmc_sim_toolkit(raw: &str) -> Result<&'static str, String> {
    let key = raw.trim().to_ascii_lowercase();
    ALLOWED_MCMC_SIM_TOOLKITS
        .iter()
        .copied()
        .find(|t| *t == key)
        .ok_or_else(|| {
            format!(
                "Unsupported toolkit '{}'. Valid toolkits: {}.",
                raw.trim(),
                ALLOWED_MCMC_SIM_TOOLKITS.join(", ")
            )
        })
}

fn toolkit_env_lookup_key(toolkit: &str) -> &str {
    match toolkit {
        "emcee-dynesty" => "emcee-dynesty",
        "galfit" => "galfit",
        "eazy-sextractor" => "eazy-sextractor",
        "swift" => "swiftsimio",
        "enzo-grackle" => "yt",
        other => other,
    }
}

fn sanitize_upload_filename(raw: &str) -> Result<String, String> {
    let base = Path::new(raw.trim())
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("")
        .trim();
    if base.is_empty() || base.len() > 180 {
        return Err("Uploaded filename must be 1..=180 characters.".to_string());
    }
    if base.contains("..") || base.contains('/') || base.contains('\\') || base.contains('\0') {
        return Err("Uploaded filename contains invalid path characters.".to_string());
    }
    let ext = Path::new(base)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_UPLOAD_EXTENSIONS.contains(&ext.as_str()) {
        return Err(format!(
            "Unsupported file extension '.{ext}'. Allowed: {}.",
            ALLOWED_UPLOAD_EXTENSIONS.join(", ")
        ));
    }
    let safe: String = base
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '_') {
                c
            } else {
                '_'
            }
        })
        .collect();
    Ok(safe)
}

fn decode_base64_bounded(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\n' | b'\r' | b'\t'))
        .collect();
    if cleaned.is_empty() {
        return Ok(Vec::new());
    }
    if !cleaned.len().is_multiple_of(4) {
        return Err("Invalid base64 payload length.".to_string());
    }
    let estimated = (cleaned.len() / 4) * 3;
    if estimated > max_bytes + 3 {
        return Err(format!(
            "Uploaded file exceeds the {} MiB limit.",
            max_bytes / (1024 * 1024)
        ));
    }
    let mut out = Vec::with_capacity(estimated.min(max_bytes));
    let val = |b: u8| -> Result<u8, String> {
        match b {
            b'A'..=b'Z' => Ok(b - b'A'),
            b'a'..=b'z' => Ok(b - b'a' + 26),
            b'0'..=b'9' => Ok(b - b'0' + 52),
            b'+' => Ok(62),
            b'/' => Ok(63),
            _ => Err("Invalid base64 character.".to_string()),
        }
    };
    for chunk in cleaned.as_chunks::<4>().0 {
        let a = val(chunk[0])?;
        let b = val(chunk[1])?;
        out.push((a << 2) | (b >> 4));
        if chunk[2] != b'=' {
            let c = val(chunk[2])?;
            out.push((b << 4) | (c >> 2));
            if chunk[3] != b'=' {
                let d = val(chunk[3])?;
                out.push((c << 6) | d);
            }
        } else if chunk[3] != b'=' {
            return Err("Invalid base64 padding.".to_string());
        }
        if out.len() > max_bytes {
            return Err(format!(
                "Uploaded file exceeds the {} MiB limit.",
                max_bytes / (1024 * 1024)
            ));
        }
    }
    Ok(out)
}

fn stage_temp_upload(filename: &str, bytes: &[u8]) -> Result<(TempUploadGuard, PathBuf), String> {
    let seq = TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed);
    let dir = std::env::temp_dir().join(format!(
        "halosight-mcmc-sim-{}-{seq}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir)
        .map_err(|e| format!("Failed to allocate upload staging directory: {e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        let _ = std::fs::set_permissions(&dir, std::fs::Permissions::from_mode(0o700));
    }
    let file_path = dir.join(filename);
    std::fs::write(&file_path, bytes)
        .map_err(|e| format!("Failed to stage uploaded file: {e}"))?;
    Ok((TempUploadGuard { dir }, file_path))
}

fn rust_fallback_inspect(filename: &str, bytes: &[u8], max_rows: usize) -> Value {
    let ext = Path::new(filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if matches!(ext.as_str(), "fits" | "fit") {
        let mut cards = serde_json::Map::new();
        let slice = &bytes[..bytes.len().min(28_800)];
        for card in slice.as_chunks::<80>().0 {
            let s = String::from_utf8_lossy(card);
            if s.starts_with("END     ") {
                break;
            }
            if let Some((k, rest)) = s.split_once('=') {
                let key = k.trim();
                if matches!(
                    key,
                    "SIMPLE" | "BITPIX" | "NAXIS" | "NAXIS1" | "NAXIS2" | "NAXIS3" | "OBJECT" | "FILTER"
                ) {
                    let v = rest.split('/').next().unwrap_or("").trim().trim_matches('\'').trim();
                    cards.insert(key.to_string(), Value::String(v.to_string()));
                }
            }
        }
        return json!({
            "format": "fits",
            "filename": filename,
            "byte_size": bytes.len(),
            "hdu_names": ["PRIMARY"],
            "header_cards": cards,
            "columns": [],
            "row_count": 0,
            "preview_rows": [],
            "warnings": ["Inspected primary FITS header cards in Rust fallback."],
        });
    }
    if matches!(ext.as_str(), "hdf5" | "h5") {
        let valid = bytes.len() >= 8 && &bytes[..8] == b"\x89HDF\r\n\x1a\n";
        return json!({
            "format": "hdf5",
            "filename": filename,
            "byte_size": bytes.len(),
            "hdf5_groups": [],
            "header_cards": { "hdf5_signature": if valid { "valid" } else { "unrecognized" } },
            "columns": [],
            "row_count": 0,
            "preview_rows": [],
            "warnings": [if valid {
                "Verified HDF5 superblock signature in Rust fallback."
            } else {
                "File does not begin with a standard HDF5 signature."
            }],
        });
    }
    if ext == "param" {
        let text = String::from_utf8_lossy(bytes);
        let mut cards = serde_json::Map::new();
        let mut preview = Vec::new();
        for raw_line in text.lines() {
            let trimmed = raw_line.trim();
            if trimmed.is_empty() || trimmed.starts_with('#') {
                continue;
            }
            let no_comment = trimmed
                .split("//")
                .next()
                .unwrap_or("")
                .split('#')
                .next()
                .unwrap_or("")
                .trim();
            if let Some((k, v)) = no_comment.split_once('=') {
                let key = k.trim();
                let val = v.trim();
                if !key.is_empty() {
                    cards.insert(key.to_string(), Value::String(val.to_string()));
                    if preview.len() < max_rows {
                        preview.push(json!({ "parameter": key, "value": val }));
                    }
                }
            }
        }
        if let Some(legacy) = cards.get("LW_background_J21").cloned() {
            cards.entry("LWbackground_intensity".to_string()).or_insert(legacy);
        }
        let row_count = cards.len();
        return json!({
            "format": "enzo_param",
            "filename": filename,
            "byte_size": bytes.len(),
            "header_cards": cards,
            "columns": ["parameter", "value"],
            "row_count": row_count,
            "preview_rows": preview,
            "warnings": [],
        });
    }
    let text = String::from_utf8_lossy(bytes);
    let lines: Vec<&str> = text
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    if lines.is_empty() {
        return json!({
            "format": "csv",
            "filename": filename,
            "byte_size": bytes.len(),
            "columns": [],
            "row_count": 0,
            "preview_rows": [],
            "warnings": ["File contains no data rows."],
        });
    }
    let delim = if lines[0].contains('\t') {
        '\t'
    } else if lines[0].contains(',') {
        ','
    } else {
        ' '
    };
    let split_row = |line: &str| -> Vec<String> {
        if delim == ' ' {
            line.split_whitespace().map(str::to_string).collect()
        } else {
            line.split(delim).map(|c| c.trim().to_string()).collect()
        }
    };
    let first = split_row(lines[0]);
    let has_header = first.iter().any(|c| c.parse::<f64>().is_err());
    let (columns, start_idx) = if has_header {
        (first, 1usize)
    } else {
        ((0..first.len()).map(|i| format!("col_{i}")).collect(), 0usize)
    };
    let data_lines = &lines[start_idx..];
    let mut preview = Vec::new();
    for line in data_lines.iter().take(max_rows) {
        let cells = split_row(line);
        let mut obj = serde_json::Map::new();
        for (i, col) in columns.iter().enumerate() {
            obj.insert(col.clone(), Value::String(cells.get(i).cloned().unwrap_or_default()));
        }
        preview.push(Value::Object(obj));
    }
    json!({
        "format": if delim == '\t' { "tsv" } else if delim == ',' { "csv" } else { "ascii" },
        "filename": filename,
        "byte_size": bytes.len(),
        "columns": columns,
        "row_count": data_lines.len(),
        "preview_rows": preview,
        "warnings": [],
    })
}

pub(crate) async fn run_mcmc_sim_worker(
    state: &AppState,
    toolkit: &str,
    mode: &str,
    stdin_payload: &Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    let script = script_candidates("upstream_mcmc_sim_worker.py")
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Could not locate scripts/upstream_mcmc_sim_worker.py.".to_string())?;
    let env_key = toolkit_env_lookup_key(toolkit);
    let (python, group) = state
        .envs
        .toolkit_python(env_key, resolve_python_executable);

    let mut cmd = Command::new(&python);
    cmd.arg(&script)
        .arg("--mode")
        .arg(mode)
        .arg("--toolkit")
        .arg(toolkit)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true)
        .env_clear();
    for var in ALLOWED_WORKER_ENV_VARS {
        if let Ok(val) = std::env::var(var) {
            cmd.env(var, val);
        }
    }
    envs::isolate_managed_python(&mut cmd, group);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = cmd
        .spawn()
        .map_err(|e| format!("Failed to spawn upstream worker: {e}"))?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_bytes = serde_json::to_vec(stdin_payload)
        .map_err(|e| format!("Failed to serialize worker payload: {e}"))?;
    let stdin_pipe = child.stdin.take();
    let stdout = child
        .stdout
        .take()
        .ok_or_else(|| "Worker stdout unavailable.".to_string())?;
    let stderr = child
        .stderr
        .take()
        .ok_or_else(|| "Worker stderr unavailable.".to_string())?;

    let read_future = async {
        let write_fut = async {
            if let Some(mut stdin) = stdin_pipe {
                let _ = stdin.write_all(&stdin_bytes).await;
                let _ = stdin.shutdown().await;
            }
        };
        let (_, out_res, err_res, status) = tokio::join!(
            write_fut,
            crate::upstream_runner::read_bounded_and_drain(stdout, MAX_WORKER_STDOUT_BYTES),
            crate::upstream_runner::read_bounded_and_drain(stderr, 16 * 1024),
            child.wait()
        );
        let err_buf = err_res.map(|(b, _)| b).unwrap_or_default();
        (out_res, err_buf, status)
    };

    let (out_res, err_buf, status) =
        match tokio::time::timeout(Duration::from_secs(timeout_secs), read_future).await {
            Ok(tuple) => {
                pg_guard.disarm();
                tuple
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err(format!("Upstream worker timed out after {timeout_secs}s."));
            }
        };

    let (out_buf, out_truncated) =
        out_res.map_err(|e| format!("Failed reading worker stdout: {e}"))?;
    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err("Upstream worker output exceeded 4 MiB safety limit.".to_string());
    }
    let exit_ok = status.map(|s| s.success()).unwrap_or(false);
    if !exit_ok {
        let stderr_text = String::from_utf8_lossy(&err_buf);
        let detail = stderr_text
            .lines()
            .rev()
            .find(|l| !l.trim().is_empty())
            .map(|l| l.trim().chars().take(300).collect::<String>());
        return Err(match detail {
            Some(msg) => format!("Upstream worker failed: {msg}"),
            None => "Upstream worker exited with non-zero status.".to_string(),
        });
    }
    serde_json::from_slice(&out_buf).map_err(|e| format!("Invalid worker JSON output: {e}"))
}

/// `POST /api/mcmc-sim/inspect-upload`
pub async fn mcmc_sim_inspect_upload_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let toolkit_raw = obj
        .get("toolkit")
        .and_then(Value::as_str)
        .unwrap_or("emcee-dynesty");
    let toolkit = match validate_mcmc_sim_toolkit(toolkit_raw) {
        Ok(t) => t,
        Err(msg) => return bad_request(msg),
    };
    let filename_raw = match obj.get("filename").and_then(Value::as_str) {
        Some(f) => f,
        None => return bad_request("Field 'filename' is required."),
    };
    let filename = match sanitize_upload_filename(filename_raw) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };
    let content_b64 = match obj.get("content_base64").and_then(Value::as_str) {
        Some(b) => b,
        None => return bad_request("Field 'content_base64' is required."),
    };
    let bytes = match decode_base64_bounded(content_b64, MAX_UPLOAD_DECODED_BYTES) {
        Ok(b) => b,
        Err(msg) => return bad_request(msg),
    };
    let max_rows = obj
        .get("max_rows")
        .and_then(Value::as_u64)
        .map(|n| (n as usize).clamp(1, 32))
        .unwrap_or(8);

    let staged = match stage_temp_upload(&filename, &bytes) {
        Ok(s) => s,
        Err(msg) => return internal_error(msg),
    };
    let (_guard, path) = staged;
    let stdin_payload = json!({
        "file_path": path.to_string_lossy(),
        "filename": filename,
        "max_rows": max_rows,
    });

    match run_mcmc_sim_worker(&state, toolkit, "inspect", &stdin_payload, 20).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(_) => {
            let fallback = rust_fallback_inspect(&filename, &bytes, max_rows);
            (StatusCode::OK, Json(fallback)).into_response()
        }
    }
}

/// `POST /api/mcmc-sim/upstream-run`
pub async fn mcmc_sim_upstream_run_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let toolkit_raw = match obj.get("toolkit").and_then(Value::as_str) {
        Some(t) => t,
        None => return bad_request("Field 'toolkit' is required."),
    };
    let toolkit = match validate_mcmc_sim_toolkit(toolkit_raw) {
        Ok(t) => t,
        Err(msg) => return bad_request(msg),
    };
    let params = obj
        .get("params")
        .cloned()
        .unwrap_or_else(|| Value::Object(serde_json::Map::new()));

    let mut _guard: Option<TempUploadGuard> = None;
    let mut staged_path: Option<String> = None;
    let mut clean_filename: Option<String> = None;

    if let (Some(fname_raw), Some(b64)) = (
        obj.get("filename").and_then(Value::as_str),
        obj.get("content_base64").and_then(Value::as_str),
    ) {
        let fname = match sanitize_upload_filename(fname_raw) {
            Ok(f) => f,
            Err(msg) => return bad_request(msg),
        };
        let bytes = match decode_base64_bounded(b64, MAX_UPLOAD_DECODED_BYTES) {
            Ok(b) => b,
            Err(msg) => return bad_request(msg),
        };
        let (guard, path) = match stage_temp_upload(&fname, &bytes) {
            Ok(s) => s,
            Err(msg) => return internal_error(msg),
        };
        staged_path = Some(path.to_string_lossy().into_owned());
        clean_filename = Some(fname);
        _guard = Some(guard);
    }

    let stdin_payload = json!({
        "file_path": staged_path,
        "filename": clean_filename,
        "params": params,
    });

    match run_mcmc_sim_worker(&state, toolkit, "run", &stdin_payload, 120).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(msg) => (
            StatusCode::OK,
            Json(json!({
                "engine_mode": "analytical_preview",
                "upstream_available": false,
                "env_group": envs::group_for_toolkit(toolkit_env_lookup_key(toolkit)),
                "packages": [],
                "warnings": [msg],
                "result": null,
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::{
        body::Body,
        http::Request,
        routing::{get, post},
        Router,
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-emcee-dynesty-router-test-{}",
            TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route(
                "/api/toolkits/emcee-dynesty/status",
                get(emcee_dynesty_status_handler),
            )
            .route(
                "/api/toolkits/emcee-dynesty/run",
                post(emcee_dynesty_run_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_bridge_info() {
        let app = test_router();
        let response = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/emcee-dynesty/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["toolkit"], "emcee-dynesty");
        assert_eq!(json["native_available"], true);
        assert!(json.get("python_executable").is_none());
    }

    #[tokio::test]
    async fn run_endpoint_succeeds_for_valid_preset_and_null_preset() {
        let app = test_router();
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"exoplanet_rv","n_walkers":16,"n_steps":160,"n_live":36}"#,
            ))
            .unwrap();
        let response = app.clone().oneshot(req).await.unwrap();
        assert_eq!(response.status(), StatusCode::OK);
        let body = response.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["preset_id"], "exoplanet_rv");
        assert!(json["summary"]["delta_log_z"].as_f64().unwrap().is_finite());

        // Explicit preset: null with model override
        let req_null = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":null,"model":"schechter_lf","n_walkers":16,"n_steps":160,"n_live":36}"#,
            ))
            .unwrap();
        let resp_null = app.oneshot(req_null).await.unwrap();
        assert_eq!(resp_null.status(), StatusCode::OK);
        let body_null = resp_null.into_body().collect().await.unwrap().to_bytes();
        let json_null: Value = serde_json::from_slice(&body_null).unwrap();
        assert_eq!(json_null["preset_id"], "schechter_lf");
    }

    #[tokio::test]
    async fn run_endpoint_rejects_unknown_preset_and_non_object_json() {
        let app = test_router();

        let bad_preset = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"preset":"not_a_real_model"}"#))
            .unwrap();
        let resp1 = app.clone().oneshot(bad_preset).await.unwrap();
        assert_eq!(resp1.status(), StatusCode::BAD_REQUEST);

        let non_object = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(r#"[1, 2, 3]"#))
            .unwrap();
        let resp2 = app.oneshot(non_object).await.unwrap();
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn upload_filename_and_base64_validation_rejects_unsafe_inputs() {
        assert_eq!(sanitize_upload_filename("data.csv").unwrap(), "data.csv");
        assert_eq!(sanitize_upload_filename("snap_0077.hdf5").unwrap(), "snap_0077.hdf5");
        assert_eq!(sanitize_upload_filename("galaxy.fits").unwrap(), "galaxy.fits");
        assert!(sanitize_upload_filename("evil.exe").is_err());
        assert!(sanitize_upload_filename("..").is_err());
        assert!(sanitize_upload_filename("").is_err());

        // "x,y\n1,2\n" in base64 is "eCx5CjEsMgo="
        let decoded = decode_base64_bounded("eCx5CjEsMgo=", 1024).unwrap();
        assert_eq!(decoded, b"x,y\n1,2\n");
        assert!(decode_base64_bounded("not!valid", 1024).is_err());
        assert!(decode_base64_bounded("eCx5CjEsMgo=", 4).is_err());
    }

    #[test]
    fn rust_fallback_inspect_parses_csv_fits_and_hdf5() {
        let csv_info = rust_fallback_inspect("obs.csv", b"x,y,yerr\n1.0,2.5,0.1\n2.0,4.5,0.2\n", 5);
        assert_eq!(csv_info["format"], "csv");
        assert_eq!(csv_info["row_count"], 2);
        assert_eq!(csv_info["columns"], json!(["x", "y", "yerr"]));

        let mut fits_hdr = Vec::new();
        fits_hdr.extend_from_slice(format!("{:<80}", "SIMPLE  =                    T / standard FITS").as_bytes());
        fits_hdr.extend_from_slice(format!("{:<80}", "NAXIS1  =                   64 / width").as_bytes());
        fits_hdr.extend_from_slice(format!("{:<80}", "NAXIS2  =                   64 / height").as_bytes());
        fits_hdr.extend_from_slice(format!("{:<80}", "END").as_bytes());
        let fits_info = rust_fallback_inspect("cutout.fits", &fits_hdr, 5);
        assert_eq!(fits_info["format"], "fits");
        assert_eq!(fits_info["header_cards"]["NAXIS1"], "64");

        let h5_info = rust_fallback_inspect("snap.hdf5", b"\x89HDF\r\n\x1a\n0000", 5);
        assert_eq!(h5_info["format"], "hdf5");
        assert_eq!(h5_info["header_cards"]["hdf5_signature"], "valid");
    }

    #[tokio::test]
    async fn mcmc_sim_inspect_upload_and_upstream_run_endpoints_validate_inputs() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-mcmc-sim-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // 1. Valid CSV inspect
        let req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "emcee-dynesty",
                    "filename": "rv.csv",
                    "content_base64": "eCx5LHllcnIKMS4wLDIuNSwwLjEKMi4wLDQuNSwwLjIK"
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let val: Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(val["format"], "csv");
        assert_eq!(val["row_count"], 2);

        // 2. Reject unknown toolkit
        let bad_tk = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(json!({ "toolkit": "not-real" }).to_string()))
            .unwrap();
        let resp_bad = app.clone().oneshot(bad_tk).await.unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // 3. Reject disallowed extension
        let bad_ext = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "swift",
                    "filename": "payload.sh",
                    "content_base64": "IyEvYmluL3NoCg=="
                })
                .to_string(),
            ))
            .unwrap();
        let resp_ext = app.clone().oneshot(bad_ext).await.unwrap();
        assert_eq!(resp_ext.status(), StatusCode::BAD_REQUEST);

        // 4. GALFIT inspect-upload on a 2D FITS cutout
        let mut fits_bytes = Vec::with_capacity(5760);
        for card in [
            format!("{:<80}", "SIMPLE  =                    T / standard FITS"),
            format!("{:<80}", "BITPIX  =                    8 / byte"),
            format!("{:<80}", "NAXIS   =                    2 / 2D"),
            format!("{:<80}", "NAXIS1  =                   16 / width"),
            format!("{:<80}", "NAXIS2  =                   16 / height"),
            format!("{:<80}", "END"),
        ] {
            fits_bytes.extend_from_slice(card.as_bytes());
        }
        fits_bytes.resize(2880, b' ');
        fits_bytes.resize(5760, 0);
        const B64_TBL: &[u8; 64] =
            b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
        let mut fits_b64 = String::with_capacity(fits_bytes.len().div_ceil(3) * 4);
        for chunk in fits_bytes.chunks(3) {
            let b0 = chunk[0] as u32;
            let b1 = if chunk.len() > 1 { chunk[1] as u32 } else { 0 };
            let b2 = if chunk.len() > 2 { chunk[2] as u32 } else { 0 };
            let n = (b0 << 16) | (b1 << 8) | b2;
            fits_b64.push(B64_TBL[((n >> 18) & 63) as usize] as char);
            fits_b64.push(B64_TBL[((n >> 12) & 63) as usize] as char);
            fits_b64.push(if chunk.len() > 1 { B64_TBL[((n >> 6) & 63) as usize] as char } else { '=' });
            fits_b64.push(if chunk.len() > 2 { B64_TBL[(n & 63) as usize] as char } else { '=' });
        }
        let galfit_inspect = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "galfit",
                    "filename": "cutout.fits",
                    "content_base64": fits_b64
                })
                .to_string(),
            ))
            .unwrap();
        let resp_gf = app.clone().oneshot(galfit_inspect).await.unwrap();
        assert_eq!(resp_gf.status(), StatusCode::OK);
        let gf_body = resp_gf.into_body().collect().await.unwrap().to_bytes();
        let gf_val: Value = serde_json::from_slice(&gf_body).unwrap();
        assert_eq!(gf_val["format"], "fits");
        assert_eq!(gf_val["header_cards"]["NAXIS1"], "16");

        // 5. GALFIT upstream-run endpoint accepts preset params and returns honest engine_mode
        let galfit_run = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "galfit",
                    "params": { "preset": "exp_disk_n1", "psf_fwhm_px": 2.0, "snr": 80.0 }
                })
                .to_string(),
            ))
            .unwrap();
        let resp_gf_run = app.clone().oneshot(galfit_run).await.unwrap();
        assert_eq!(resp_gf_run.status(), StatusCode::OK);
        let gf_run_body = resp_gf_run.into_body().collect().await.unwrap().to_bytes();
        let gf_run_val: Value = serde_json::from_slice(&gf_run_body).unwrap();
        assert!(matches!(
            gf_run_val["engine_mode"].as_str(),
            Some("upstream") | Some("analytical_preview")
        ));
        assert_eq!(gf_run_val["env_group"], "sed");

        // 6. eazy-sextractor CSV photometry inspect-upload
        let ez_csv_req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "eazy-sextractor",
                    "filename": "photometry.csv",
                    "content_base64": "YmFuZCxsYW1iZGFfdW0sZmx1eF91anktLGZsdXhfZXJyX3VqeQpGLDAuOSwyLjUsMC4yCkYxNTBXLDMuMCw1LjAsMC4zCg=="
                })
                .to_string(),
            ))
            .unwrap();
        let ez_csv_resp = app.clone().oneshot(ez_csv_req).await.unwrap();
        assert_eq!(ez_csv_resp.status(), StatusCode::OK);
        let ez_csv_body = ez_csv_resp.into_body().collect().await.unwrap().to_bytes();
        let ez_csv_val: Value = serde_json::from_slice(&ez_csv_body).unwrap();
        assert_eq!(ez_csv_val["format"], "csv");
        assert_eq!(ez_csv_val["row_count"], 2);

        // 7. eazy-sextractor upstream-run returns honest engine_mode provenance
        let ez_run_req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "eazy-sextractor",
                    "params": {
                        "detect_thresh": 2.5,
                        "min_area": 5,
                        "back_size": 24,
                        "deblend_mincont": 0.005,
                        "kron_k": 2.5
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let ez_run_resp = app.oneshot(ez_run_req).await.unwrap();
        assert_eq!(ez_run_resp.status(), StatusCode::OK);
        let ez_run_body = ez_run_resp.into_body().collect().await.unwrap().to_bytes();
        let ez_run_val: Value = serde_json::from_slice(&ez_run_body).unwrap();
        assert_eq!(ez_run_val["env_group"], "sed");
        assert!(
            matches!(
                ez_run_val["engine_mode"].as_str(),
                Some("upstream" | "analytical_preview")
            ),
            "Unexpected engine_mode: {:?}",
            ez_run_val["engine_mode"]
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn mcmc_sim_upstream_run_accepts_valid_emcee_dynesty_with_staged_csv() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-mcmc-sim-valid-run-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // 5 rows of (x, y, yerr) CSV in base64:
        // "x,y,yerr\n1,3.1,0.1\n2,5.0,0.1\n3,7.1,0.1\n4,8.9,0.1\n5,11.0,0.1\n"
        let csv_b64 = "eCx5LHllcnIKMSwzLjEsMC4xCjIsNS4wLDAuMQozLDcuMSwwLjEKNCw4LjksMC4xCjUsMTEuMCwwLjEK";
        let req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "emcee-dynesty",
                    "filename": "linear.csv",
                    "content_base64": csv_b64,
                    "params": {
                        "n_walkers": 12,
                        "n_steps": 80,
                        "n_live": 25,
                        "stretch_a": 2.0,
                        "dynamic_nested": false,
                        "seed": 42
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let val: Value = serde_json::from_slice(&body).unwrap();
        assert!(
            matches!(
                val["engine_mode"].as_str(),
                Some("upstream") | Some("analytical_preview")
            ),
            "unexpected engine_mode: {val}"
        );
        assert_eq!(val["env_group"], "cgm");
        assert!(val["packages"].is_array());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn mcmc_sim_endpoints_enforce_auth_middleware() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-mcmc-sim-auth-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let token = "test-secret-bearer-token-1865";
        let state = AppState::new(tmp.clone(), tmp.join("ui")).with_auth_token(token);
        let app = crate::build_router(state);

        let inspect_body = json!({
            "toolkit": "emcee-dynesty",
            "filename": "rv.csv",
            "content_base64": "eCx5LHllcnIKMS4wLDIuNSwwLjEKMi4wLDQuNSwwLjIK"
        })
        .to_string();

        // Unauthenticated inspect-upload -> 401
        let unauth_inspect = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(inspect_body.clone()))
            .unwrap();
        let r1 = app.clone().oneshot(unauth_inspect).await.unwrap();
        assert_eq!(r1.status(), StatusCode::UNAUTHORIZED);

        // Authenticated inspect-upload -> 200
        let auth_inspect = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(inspect_body))
            .unwrap();
        let r2 = app.clone().oneshot(auth_inspect).await.unwrap();
        assert_eq!(r2.status(), StatusCode::OK);

        // Unauthenticated upstream-run -> 401
        let unauth_run = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({ "toolkit": "emcee-dynesty", "params": {} }).to_string(),
            ))
            .unwrap();
        let r3 = app.clone().oneshot(unauth_run).await.unwrap();
        assert_eq!(r3.status(), StatusCode::UNAUTHORIZED);

        // Authenticated upstream-run -> 200
        let auth_run = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .header("authorization", format!("Bearer {token}"))
            .body(Body::from(
                json!({ "toolkit": "emcee-dynesty", "params": {} }).to_string(),
            ))
            .unwrap();
        let r4 = app.oneshot(auth_run).await.unwrap();
        assert_eq!(r4.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn status_endpoint_uses_managed_cgm_env_and_refreshes_on_install() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-emcee-managed-status-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("managed_envs");
        std::fs::create_dir_all(&envs_root).unwrap();
        std::fs::set_permissions(&envs_root, std::fs::Permissions::from_mode(0o700)).unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = std::sync::Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = Router::new()
            .route(
                "/api/toolkits/emcee-dynesty/status",
                get(emcee_dynesty_status_handler),
            )
            .with_state(state);

        // 1. Before installing managed cgm env, status responds cleanly
        let r_before = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/emcee-dynesty/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_before.status(), StatusCode::OK);

        // 2. Simulate installing the managed `cgm` env with a fake python executable
        // that prints emcee 3.1.6 and dynesty 3.2.0 when probed.
        let env_dir_name = "0123456789abcdef-0123456789abcdef";
        let cgm_group_dir = envs_root.join("envs").join("cgm");
        let cgm_bin_dir = cgm_group_dir.join(env_dir_name).join("venv").join("bin");
        std::fs::create_dir_all(&cgm_bin_dir).unwrap();
        let fake_py = cgm_bin_dir.join("python");
        std::fs::write(&fake_py, "#!/bin/sh\nprintf '3.1.6|3.2.0\\n'\n").unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(cgm_group_dir.join("current"), format!("{env_dir_name}\n")).unwrap();

        // 3. Status endpoint must immediately invalidate cache and detect managed cgm packages
        let r_after = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/emcee-dynesty/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_after.status(), StatusCode::OK);
        let body = r_after.into_body().collect().await.unwrap().to_bytes();
        let json: Value = serde_json::from_slice(&body).unwrap();
        // If CGS_PYTHON is set in the ambient test runner env, managed_python_for_group yields None;
        // otherwise it must resolve our managed cgm python immediately.
        if std::env::var_os("CGS_PYTHON")
            .map(|v| v.to_string_lossy().trim().is_empty())
            .unwrap_or(true)
        {
            assert_eq!(json["emcee_available"], true);
            assert_eq!(json["dynesty_available"], true);
            assert_eq!(json["emcee_version"], "3.1.6");
            assert_eq!(json["dynesty_version"], "3.2.0");
            assert_eq!(json["mode"], "dual_engine_ready");
        }
        assert!(json.get("python_executable").is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_mcmc_sim_swift_hdf5_inspect_and_upstream_run() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-mcmc-sim-test-{}",
            TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // 1. Valid HDF5 upload inspection for toolkit: "swift"
        let h5_req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "swift",
                    "filename": "flamingo_snap.hdf5",
                    // "\x89HDF\r\n\x1a\n" + 8 zero bytes
                    "content_base64": "iUhERg0KGgoAAAAAAAAAAA=="
                })
                .to_string(),
            ))
            .unwrap();
        let h5_resp = app.clone().oneshot(h5_req).await.unwrap();
        assert_eq!(h5_resp.status(), StatusCode::OK);
        let h5_body = h5_resp.into_body().collect().await.unwrap().to_bytes();
        let h5_val: Value = serde_json::from_slice(&h5_body).unwrap();
        assert_eq!(h5_val["format"], "hdf5");

        // 2. POST /api/mcmc-sim/upstream-run for toolkit: "swift" returns valid provenance payload
        let swift_up_req = Request::builder()
            .method("POST")
            .uri("/api/mcmc-sim/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "swift",
                    "params": { "preset": "flamingo_l1_m8", "redshift": 0.0 }
                })
                .to_string(),
            ))
            .unwrap();
        let swift_up_resp = app.oneshot(swift_up_req).await.unwrap();
        assert_eq!(swift_up_resp.status(), StatusCode::OK);
        let swift_up_body = swift_up_resp.into_body().collect().await.unwrap().to_bytes();
        let swift_up_val: Value = serde_json::from_slice(&swift_up_body).unwrap();
        assert_eq!(swift_up_val["env_group"], "cgm");
        assert!(matches!(
            swift_up_val["engine_mode"].as_str(),
            Some("upstream" | "analytical_preview")
        ));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn run_endpoint_enforces_backend_upstream_mode_when_cgm_lacks_packages() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-emcee-mode-test-{}",
            TEMP_UPLOAD_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        let envs_root = tmp.join("envs_root");
        let env_dir_name = "aaaa1111bbbb2222-cccc3333dddd4444";
        let cgm_group_dir = envs_root.join("envs").join("cgm");
        let cgm_bin_dir = cgm_group_dir.join(env_dir_name).join("venv").join("bin");
        std::fs::create_dir_all(&cgm_bin_dir).unwrap();
        let fake_py = cgm_bin_dir.join("python");
        std::fs::write(&fake_py, "#!/bin/sh\nprintf '|\n'\n").unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(cgm_group_dir.join("current"), format!("{env_dir_name}\n")).unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root),
            crate::envs::bundled_groups(),
        ));
        let app = crate::build_router(state);

        // 1. Set emcee-dynesty mode to upstream
        let mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({ "id": "emcee-dynesty", "mode": "upstream" }).to_string(),
            ))
            .unwrap();
        let mode_resp = app.clone().oneshot(mode_req).await.unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        // 2. Run returns 503 SERVICE_UNAVAILABLE when emcee/dynesty are absent
        let run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(json!({ "preset": "exoplanet_rv" }).to_string()))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 3. Switching back to preview succeeds
        let preview_mode_req = Request::builder()
            .method("POST")
            .uri("/api/backends/mode")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({ "id": "emcee-dynesty", "mode": "preview" }).to_string(),
            ))
            .unwrap();
        assert_eq!(
            app.clone().oneshot(preview_mode_req).await.unwrap().status(),
            StatusCode::OK
        );

        let preview_run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/emcee-dynesty/run")
            .header("content-type", "application/json")
            .body(Body::from(json!({ "preset": "exoplanet_rv", "n_steps": 80 }).to_string()))
            .unwrap();
        assert_eq!(
            app.oneshot(preview_run_req).await.unwrap().status(),
            StatusCode::OK
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
