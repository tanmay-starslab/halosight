//! Bounded upload inspection and managed-env upstream execution for Wave 3d toolkits:
//! `galpy`, `pyneb`, `linetools`, `pynbody`, and `trident-yt`.
//!
//! Endpoints:
//! - `POST /api/wave3d/inspect-upload` — stage uploaded user data in an isolated 0o700 temp dir,
//!   inspect schema/headers via `scripts/upstream_wave3d_worker.py --mode inspect` (falling back
//!   to bounded Rust tabular parsing), and clean up via RAII.
//! - `POST /api/wave3d/upstream-run` — run real upstream libraries inside the toolkit's managed
//!   `uv` environment (`dyn` for `galpy`, `cgm` for `pyneb`, `linetools`, `pynbody`, `trident-yt`).
//!   Never fabricates fake upstream results when the managed env is absent; returns honest
//!   `engine_mode: "analytical_preview"` with `upstream_available: false`.

use crate::api_helpers::{bad_request, internal_error, script_candidates};
use crate::{envs, resolve_python_executable, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use serde_json::{json, Value};
use std::path::{Path, PathBuf};
use std::process::Stdio;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::Duration;
use tokio::io::AsyncWriteExt;
use tokio::process::Command;

/// Allowed Wave 3d toolkits.
pub const ALLOWED_WAVE3D_TOOLKITS: &[&str] = &[
    "galpy",
    "pyneb",
    "linetools",
    "pynbody",
    "trident-yt",
];

/// Strict upload file extension allowlist.
const ALLOWED_UPLOAD_EXTENSIONS: &[&str] = &[
    "csv", "tsv", "txt", "dat", "ecsv", "fits", "fit", "hdf5", "h5", "json", "std", "tipsy",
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

pub fn validate_wave3d_toolkit(raw: &str) -> Result<&'static str, String> {
    let key = raw.trim().to_ascii_lowercase();
    ALLOWED_WAVE3D_TOOLKITS
        .iter()
        .copied()
        .find(|t| *t == key)
        .ok_or_else(|| {
            format!(
                "Unsupported Wave 3d toolkit '{}'. Valid toolkits: {}.",
                raw.trim(),
                ALLOWED_WAVE3D_TOOLKITS.join(", ")
            )
        })
}

fn toolkit_env_lookup_key(toolkit: &str) -> &str {
    toolkit
}

pub fn sanitize_upload_filename(raw: &str) -> Result<String, String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() || trimmed.len() > 180 {
        return Err("Uploaded filename must be 1..=180 characters.".to_string());
    }
    if trimmed.contains("..")
        || trimmed.contains('/')
        || trimmed.contains('\\')
        || trimmed.contains('\0')
    {
        return Err("Uploaded filename contains invalid path characters.".to_string());
    }
    let ext = Path::new(trimmed)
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
    let safe: String = trimmed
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

pub fn decode_base64_bounded(input: &str, max_bytes: usize) -> Result<Vec<u8>, String> {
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
        "halosight-wave3d-{}-{seq}",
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
                    "SIMPLE"
                        | "BITPIX"
                        | "NAXIS"
                        | "NAXIS1"
                        | "NAXIS2"
                        | "NAXIS3"
                        | "OBJECT"
                        | "FILTER"
                        | "TELESCOP"
                ) {
                    let v = rest
                        .split('/')
                        .next()
                        .unwrap_or("")
                        .trim()
                        .trim_matches('\'')
                        .trim();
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
            "warnings": ["Inspected primary FITS header cards in Rust fallback; install the managed uv env for full binary HDU inspection."],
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
                "Verified HDF5 superblock signature in Rust fallback; install the managed uv env for group/dataset listing."
            } else {
                "File does not begin with a standard HDF5 signature."
            }],
        });
    }
    if matches!(ext.as_str(), "std" | "tipsy") {
        return json!({
            "format": ext,
            "filename": filename,
            "byte_size": bytes.len(),
            "columns": [],
            "row_count": 0,
            "preview_rows": [],
            "warnings": ["Install the managed uv cgm environment to inspect Tipsy binary snapshots with pynbody."],
        });
    }
    let text = String::from_utf8_lossy(bytes);
    if ext == "json" {
        if let Ok(parsed) = serde_json::from_str::<Value>(&text) {
            if let Some(arr) = parsed.as_array() {
                let cols: Vec<String> = arr
                    .first()
                    .and_then(Value::as_object)
                    .map(|m| m.keys().take(64).cloned().collect())
                    .unwrap_or_default();
                let preview: Vec<Value> = arr.iter().take(max_rows).cloned().collect();
                return json!({
                    "format": "json",
                    "filename": filename,
                    "byte_size": bytes.len(),
                    "columns": cols,
                    "row_count": arr.len(),
                    "preview_rows": preview,
                    "warnings": [],
                });
            }
        }
    }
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
            obj.insert(
                col.clone(),
                Value::String(cells.get(i).cloned().unwrap_or_default()),
            );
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

pub(crate) async fn run_wave3d_worker(
    state: &AppState,
    toolkit: &str,
    mode: &str,
    stdin_payload: &Value,
    timeout_secs: u64,
) -> Result<Value, String> {
    let script = script_candidates("upstream_wave3d_worker.py")
        .into_iter()
        .find(|p| p.is_file())
        .ok_or_else(|| "Could not locate scripts/upstream_wave3d_worker.py.".to_string())?;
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
        .map_err(|e| format!("Failed to spawn Wave 3d upstream worker: {e}"))?;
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

/// `POST /api/wave3d/inspect-upload`
pub async fn wave3d_inspect_upload_handler(
    State(state): State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    let Some(obj) = payload.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let toolkit_raw = obj
        .get("toolkit")
        .and_then(Value::as_str)
        .unwrap_or("galpy");
    let toolkit = match validate_wave3d_toolkit(toolkit_raw) {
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

    match run_wave3d_worker(&state, toolkit, "inspect", &stdin_payload, 20).await {
        Ok(val) => (StatusCode::OK, Json(val)).into_response(),
        Err(_) => {
            let fallback = rust_fallback_inspect(&filename, &bytes, max_rows);
            (StatusCode::OK, Json(fallback)).into_response()
        }
    }
}

/// `POST /api/wave3d/upstream-run`
pub async fn wave3d_upstream_run_handler(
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
    let toolkit = match validate_wave3d_toolkit(toolkit_raw) {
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

    match run_wave3d_worker(&state, toolkit, "run", &stdin_payload, 120).await {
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

    #[test]
    fn wave3d_toolkit_allowlist_validates_all_five() {
        for tk in ["galpy", "pyneb", "linetools", "pynbody", "trident-yt"] {
            assert_eq!(validate_wave3d_toolkit(tk).unwrap(), tk);
        }
        assert!(validate_wave3d_toolkit("unknown-tool").is_err());
        assert!(validate_wave3d_toolkit("emcee-dynesty").is_err());
    }

    #[test]
    fn upload_filename_validation_rejects_traversal_and_bad_extensions() {
        assert_eq!(sanitize_upload_filename("orbits.csv").unwrap(), "orbits.csv");
        assert_eq!(sanitize_upload_filename("spectrum.fits").unwrap(), "spectrum.fits");
        assert_eq!(sanitize_upload_filename("halo_001.hdf5").unwrap(), "halo_001.hdf5");
        assert_eq!(sanitize_upload_filename("fluxes.json").unwrap(), "fluxes.json");
        assert!(sanitize_upload_filename("../secret.csv").is_err());
        assert!(sanitize_upload_filename("dir/file.csv").is_err());
        assert!(sanitize_upload_filename("payload.sh").is_err());
        assert!(sanitize_upload_filename("").is_err());
    }

    #[test]
    fn decode_base64_bounded_handles_valid_and_oversized() {
        let decoded = decode_base64_bounded("aGVsbG8=", 64).unwrap();
        assert_eq!(decoded, b"hello");
        assert!(decode_base64_bounded("aGVsbG8=", 2).is_err());
        assert!(decode_base64_bounded("!!!", 64).is_err());
    }

    #[test]
    fn rust_fallback_inspect_parses_csv_json_fits_and_hdf5() {
        let csv_bytes = b"r_kpc,vr_kms,vt_kms\n8.2,-11.1,232.2\n10.0,5.0,220.0\n";
        let res = rust_fallback_inspect("orbits.csv", csv_bytes, 4);
        assert_eq!(res["format"], "csv");
        assert_eq!(res["row_count"], 2);
        assert_eq!(res["columns"].as_array().unwrap().len(), 3);
        assert_eq!(res["preview_rows"].as_array().unwrap().len(), 2);

        let json_bytes = br#"[{"line":"OIII_5007","flux":100.0}]"#;
        let jres = rust_fallback_inspect("lines.json", json_bytes, 4);
        assert_eq!(jres["format"], "json");
        assert_eq!(jres["row_count"], 1);

        let mut fits_hdr = Vec::new();
        fits_hdr.extend_from_slice(format!("{:<80}", "SIMPLE  =                    T / standard FITS").as_bytes());
        fits_hdr.extend_from_slice(format!("{:<80}", "NAXIS1  =                  128 / axis 1").as_bytes());
        fits_hdr.extend_from_slice(format!("{:<80}", "END").as_bytes());
        let fres = rust_fallback_inspect("spec.fits", &fits_hdr, 4);
        assert_eq!(fres["format"], "fits");
        assert_eq!(fres["header_cards"]["NAXIS1"], "128");

        let h5_valid = rust_fallback_inspect("halo.hdf5", b"\x89HDF\r\n\x1a\n0000", 4);
        assert_eq!(h5_valid["format"], "hdf5");
        assert_eq!(h5_valid["header_cards"]["hdf5_signature"], "valid");
    }

    #[tokio::test]
    async fn wave3d_endpoints_validate_inputs_and_return_honest_provenance() {
        use axum::{body::Body, http::Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-wave3d-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // 1. Valid CSV inspect
        let req_csv = Request::builder()
            .method("POST")
            .uri("/api/wave3d/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "galpy",
                    "filename": "orbits.csv",
                    "content_base64": "cl9rcGMsdnJfa21zLHZ0X2ttcwo4LjIsLTExLjEsMjMyLjIKMTAuMCw1LjAsMjIwLjAK"
                })
                .to_string(),
            ))
            .unwrap();
        let resp_csv = app.clone().oneshot(req_csv).await.unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let body_csv = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let val_csv: Value = serde_json::from_slice(&body_csv).unwrap();
        assert_eq!(val_csv["format"], "csv");
        assert_eq!(val_csv["row_count"], 2);

        // 2. Reject unknown toolkit
        let bad_tk = Request::builder()
            .method("POST")
            .uri("/api/wave3d/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(json!({ "toolkit": "unknown-tool" }).to_string()))
            .unwrap();
        let resp_bad = app.clone().oneshot(bad_tk).await.unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // 3. Reject disallowed extension & path traversal
        for fname in ["payload.sh", "../escape.csv"] {
            let bad_file = Request::builder()
                .method("POST")
                .uri("/api/wave3d/inspect-upload")
                .header("content-type", "application/json")
                .body(Body::from(
                    json!({
                        "toolkit": "pyneb",
                        "filename": fname,
                        "content_base64": "aGVsbG8="
                    })
                    .to_string(),
                ))
                .unwrap();
            let resp_file = app.clone().oneshot(bad_file).await.unwrap();
            assert_eq!(resp_file.status(), StatusCode::BAD_REQUEST);
        }

        // 4. Upstream run returns valid honest JSON
        let run_req = Request::builder()
            .method("POST")
            .uri("/api/wave3d/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "pyneb",
                    "params": { "o3_4363_5007": 0.0085, "s2_6731_6716": 0.85 }
                })
                .to_string(),
            ))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_body = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_val: Value = serde_json::from_slice(&run_body).unwrap();
        let mode = run_val["engine_mode"].as_str().unwrap();
        assert!(mode == "upstream" || mode == "analytical_preview");
        assert_eq!(run_val["env_group"], "cgm");

        // 5. Upstream run on galpy with Cartesian ICs and include_bar returns honest dyn provenance
        let galpy_req = Request::builder()
            .method("POST")
            .uri("/api/wave3d/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "galpy",
                    "params": {
                        "preset_id": "pal5_bar",
                        "t_max_gyr": 1.0,
                        "n_steps": 128,
                        "include_bar": true,
                        "bar_omega_kms_kpc": 40.0,
                        "ic": {
                            "x_kpc": 8.1,
                            "y_kpc": 0.2,
                            "z_kpc": 16.5,
                            "vx_kms": -48.0,
                            "vy_kms": -115.0,
                            "vz_kms": -12.0
                        }
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let galpy_resp = app.clone().oneshot(galpy_req).await.unwrap();
        assert_eq!(galpy_resp.status(), StatusCode::OK);
        let galpy_body = galpy_resp.into_body().collect().await.unwrap().to_bytes();
        let galpy_val: Value = serde_json::from_slice(&galpy_body).unwrap();
        let galpy_mode = galpy_val["engine_mode"].as_str().unwrap();
        assert!(galpy_mode == "upstream" || galpy_mode == "analytical_preview");
        assert_eq!(galpy_val["env_group"], "dyn");
        if galpy_mode == "upstream" {
            assert_eq!(galpy_val["result"]["engine"], "galpy");
        }

        // 6. Inspect-upload + upstream-run on pynbody returns honest cgm provenance
        let pynbody_csv = b"x_kpc,y_kpc,z_kpc,mass_msun\n1.0,2.0,0.5,1e8\n-1.5,0.5,-0.2,1e8\n";
        let pynbody_b64 = {
            const TBL: &[u8; 64] =
                b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
            let mut out = String::new();
            for chunk in pynbody_csv.chunks(3) {
                let b0 = chunk[0] as u32;
                let b1 = *chunk.get(1).unwrap_or(&0) as u32;
                let b2 = *chunk.get(2).unwrap_or(&0) as u32;
                let n = (b0 << 16) | (b1 << 8) | b2;
                out.push(TBL[((n >> 18) & 63) as usize] as char);
                out.push(TBL[((n >> 12) & 63) as usize] as char);
                out.push(if chunk.len() > 1 { TBL[((n >> 6) & 63) as usize] as char } else { '=' });
                out.push(if chunk.len() > 2 { TBL[(n & 63) as usize] as char } else { '=' });
            }
            out
        };
        let pynbody_inspect_req = Request::builder()
            .method("POST")
            .uri("/api/wave3d/inspect-upload")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "pynbody",
                    "filename": "particles.csv",
                    "content_base64": pynbody_b64,
                })
                .to_string(),
            ))
            .unwrap();
        let pynbody_inspect_resp = app.clone().oneshot(pynbody_inspect_req).await.unwrap();
        assert_eq!(pynbody_inspect_resp.status(), StatusCode::OK);
        let pynbody_inspect_body = pynbody_inspect_resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let pynbody_inspect_val: Value = serde_json::from_slice(&pynbody_inspect_body).unwrap();
        assert_eq!(pynbody_inspect_val["format"], "csv");
        assert_eq!(pynbody_inspect_val["row_count"], 2);
        assert_eq!(
            pynbody_inspect_val["columns"].as_array().unwrap(),
            &vec![
                json!("x_kpc"),
                json!("y_kpc"),
                json!("z_kpc"),
                json!("mass_msun")
            ]
        );

        let pynbody_run_req = Request::builder()
            .method("POST")
            .uri("/api/wave3d/upstream-run")
            .header("content-type", "application/json")
            .body(Body::from(
                json!({
                    "toolkit": "pynbody",
                    "params": {
                        "preset": "romulus25_etg",
                        "alignment": "principal_axes",
                        "n_bins": 16,
                        "log10_m200": 12.93,
                        "concentration": 7.2,
                        "r200_kpc": 405.0
                    }
                })
                .to_string(),
            ))
            .unwrap();
        let pynbody_run_resp = app.oneshot(pynbody_run_req).await.unwrap();
        assert_eq!(pynbody_run_resp.status(), StatusCode::OK);
        let pynbody_run_body = pynbody_run_resp
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let pynbody_run_val: Value = serde_json::from_slice(&pynbody_run_body).unwrap();
        let pynbody_mode = pynbody_run_val["engine_mode"].as_str().unwrap();
        assert!(pynbody_mode == "upstream" || pynbody_mode == "analytical_preview");
        assert_eq!(pynbody_run_val["env_group"], "cgm");
        if pynbody_mode == "upstream" {
            assert!(
                matches!(
                    pynbody_run_val["result"]["engine"].as_str(),
                    Some("pynbody" | "pynbody+tangos")
                ),
                "unexpected pynbody upstream engine: {:?}",
                pynbody_run_val["result"]["engine"]
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
