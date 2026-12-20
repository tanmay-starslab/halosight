//! Axum HTTP handlers for the RADEX / DESPOTIC Non-LTE Molecular Line RT Studio.
//!
//! Routes:
//! - `POST /api/toolkits/radex/run`    — runs real upstream `pythonradex` in the managed
//!   `radex` uv env (or `CGS_PYTHON`) when `engine_mode` is `"upstream"` or `"auto"`, with
//!   explicit `"analytical_preview"` built-in Rust fallback when unavailable or `"preview"`.
//! - `GET  /api/toolkits/radex/status` — probes local `radex` binary and managed `radex`
//!   uv env (`pythonradex` / `despotic` / `spectralradex`) without leaking host paths.
//! - `POST /api/toolkits/radex/upload` — parses uploaded LAMDA `.dat` molecular datafiles
//!   or observed SLED tables (`.csv`, `.tsv`, `.txt`, `.json`, `.fits`, `.fit`, `.hdf5`, `.h5`).

use crate::{resolve_python_executable, AppState};
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::process::Stdio;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const UPSTREAM_RADEX_TIMEOUT_SECS: u64 = 180; // cold import from a network filesystem takes over 60 s
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;
const MAX_UPLOAD_BASE64_BYTES: usize = 16 * 1024 * 1024;
const ALLOWED_UPLOAD_EXTENSIONS: &[&str] = &[
    "dat", "csv", "tsv", "txt", "json", "fits", "fit", "hdf5", "h5",
];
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
struct UpstreamRadexWorkerOutput {
    engine_mode: String,
    engine_used: String,
    engine_label: String,
    upstream_version: Option<String>,
    collision_rate_model: String,
    provenance_note: String,
    summary: cgs_core::RadexSummaryMetrics,
    transitions: Vec<cgs_core::RadexTransitionResult>,
    #[serde(default)]
    observed_comparison: Option<cgs_core::ObservedSledComparison>,
}

#[derive(Debug, Deserialize)]
pub struct RadexUploadRequest {
    pub filename: String,
    pub content_base64: String,
}

fn resolve_radex_worker_script() -> Result<PathBuf, String> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_RADEX_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Ok(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_radex_worker.py") {
        if c.is_file() {
            return Ok(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    Err(
        "Could not locate scripts/upstream_radex_worker.py; set CGS_UPSTREAM_RADEX_WORKER"
            .to_string(),
    )
}

async fn invoke_radex_worker(
    state: &AppState,
    mode: &str,
    stdin_json: &str,
) -> Result<(Vec<u8>, Option<String>), (StatusCode, String)> {
    let worker_script =
        resolve_radex_worker_script().map_err(|e| (StatusCode::INTERNAL_SERVER_ERROR, e))?;

    let (python_exe, env_group) = state
        .envs
        .toolkit_python("radex", resolve_python_executable);

    let mut cmd = Command::new(&python_exe);
    cmd.env_clear();
    for key in ALLOWED_WORKER_ENV_VARS {
        if let Ok(val) = std::env::var(key) {
            cmd.env(key, val);
        }
    }
    crate::envs::isolate_managed_python(&mut cmd, env_group);
    cmd.args(crate::cosmo_igm_upstream::python_isolation_args(env_group));
    cmd.env("PYTHONUNBUFFERED", "1")
        .env("NUMBA_CACHE_DIR", std::env::temp_dir().join("halosight_numba_cache"))
        .arg(&worker_script)
        .arg("--mode")
        .arg(mode)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            format!("Failed to spawn upstream RADEX worker: {e}"),
        )
    })?;

    if let Some(mut stdin_pipe) = child.stdin.take() {
        let _ = stdin_pipe.write_all(stdin_json.as_bytes()).await;
        let _ = stdin_pipe.shutdown().await;
    }

    let mut stdout_pipe = child.stdout.take();
    let mut stderr_pipe = child.stderr.take();

    let wait_res = tokio::time::timeout(
        crate::toolkit_guard::worker_timeout(UPSTREAM_RADEX_TIMEOUT_SECS),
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
                format!("Upstream RADEX worker wait failed: {e}"),
            ));
        }
        Err(_) => {
            return Err((
                StatusCode::GATEWAY_TIMEOUT,
                format!("Upstream RADEX worker timed out after {}s", crate::toolkit_guard::worker_timeout(UPSTREAM_RADEX_TIMEOUT_SECS).as_secs()),
            ));
        }
    };

    if out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Upstream RADEX worker output exceeded 8 MiB".to_string(),
        ));
    }

    if !status.success() {
        let stderr_tail = String::from_utf8_lossy(&err_buf);
        let snippet: String = stderr_tail.trim().chars().take(400).collect();
        return Err((
            StatusCode::UNPROCESSABLE_ENTITY,
            if snippet.is_empty() {
                "Upstream RADEX worker exited with an error".to_string()
            } else {
                snippet
            },
        ));
    }

    Ok((out_buf, env_group.map(ToOwned::to_owned)))
}

/// Run the RADEX / DESPOTIC Non-LTE Molecular Line RT Studio.
///
/// If `preset` is supplied in the JSON payload, preset defaults are seeded first and
/// any explicitly supplied non-null fields override them.
pub async fn radex_run_handler(
    State(state): State<AppState>,
    Json(raw_payload): Json<Value>,
) -> Result<Json<cgs_core::RadexRunResponse>, (StatusCode, Json<Value>)> {
    let mut base = if let Some(preset_name) = raw_payload.get("preset").and_then(|v| v.as_str()) {
        serde_json::to_value(cgs_core::RadexRunRequest::from_preset(preset_name))
            .unwrap_or_else(|_| json!({}))
    } else {
        serde_json::to_value(cgs_core::RadexRunRequest::default()).unwrap_or_else(|_| json!({}))
    };

    if let (Some(base_map), Some(override_map)) = (base.as_object_mut(), raw_payload.as_object()) {
        let explicit_preset_str = override_map
            .get("preset")
            .and_then(|v| v.as_str())
            .is_some();
        let has_custom_override = override_map
            .iter()
            .any(|(k, v)| k != "preset" && !v.is_null());

        if override_map.get("preset").is_some_and(Value::is_null)
            || (!explicit_preset_str && has_custom_override)
        {
            base_map.insert("preset".to_string(), Value::Null);
        }

        for (k, v) in override_map {
            if k == "preset" && v.is_null() {
                base_map.insert(k.clone(), Value::Null);
            } else if !v.is_null() {
                base_map.insert(k.clone(), v.clone());
            }
        }
    }

    let req: cgs_core::RadexRunRequest = serde_json::from_value(base).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": format!("Invalid RADEX request: {err}") })),
        )
    })?;

    let sanitized_req = req.sanitized();
    let mode_str = sanitized_req
        .engine_mode
        .as_deref()
        .unwrap_or("auto");
    if !matches!(mode_str, "auto" | "upstream" | "preview") {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!(
                    "Invalid engine_mode '{mode_str}'. Expected 'auto', 'upstream', or 'preview'."
                )
            })),
        ));
    }

    // The same decision the status route reports: saved backend mode, then the request, then the default.
    let choice = crate::toolkit_guard::choose_engine_for("radex", crate::toolkit_guard::backend_mode(&state, "radex"), &raw_payload);
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
    if choice != crate::toolkit_guard::EngineChoice::Preview {
        let stdin_json = serde_json::to_string(&sanitized_req).map_err(|e| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("Failed to serialize RADEX request: {e}") })),
            )
        })?;

        match invoke_radex_worker(&state, "run", &stdin_json).await {
            Ok((out_buf, env_group)) => {
                match serde_json::from_slice::<UpstreamRadexWorkerOutput>(&out_buf) {
                    Ok(parsed) => {
                        let radex_inp = cgs_core::generate_radex_inp(&sanitized_req);
                        let run_despotic_py = cgs_core::generate_run_despotic_py(&sanitized_req);
                        let resp = cgs_core::RadexRunResponse {
                            toolkit_id: "radex".to_string(),
                            engine_mode: parsed.engine_mode,
                            engine_used: parsed.engine_used,
                            engine_label: parsed.engine_label,
                            upstream_version: parsed.upstream_version,
                            env_group,
                            fallback_reason: None,
                            collision_rate_model: parsed.collision_rate_model,
                            provenance_note: parsed.provenance_note,
                            config: sanitized_req,
                            summary: parsed.summary,
                            transitions: parsed.transitions,
                            observed_comparison: parsed.observed_comparison,
                            radex_inp,
                            run_despotic_py,
                            bibtex: cgs_core::RADEX_DESPOTIC_BIBTEX.to_string(),
                        };
                        return Ok(Json(resp));
                    }
                    Err(e) => {
                        if strict_upstream {
                            return Err((
                                StatusCode::BAD_GATEWAY,
                                Json(json!({
                                    "error": format!("Invalid JSON from upstream RADEX worker: {e}")
                                })),
                            ));
                        }
                    }
                }
            }
            Err((status, msg)) => {
                if strict_upstream {
                    return Err((
                        status,
                        Json(json!({
                            "error": msg,
                            "install_hint": "Install the managed radex uv env (POST /api/envs/radex/install) for upstream pythonradex."
                        })),
                    ));
                }
                let req_clone = sanitized_req.clone();
                let mut resp = tokio::task::spawn_blocking(move || cgs_core::run_radex_studio(&req_clone))
                    .await
                    .map_err(|err| {
                        (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(json!({ "error": format!("RADEX solver task failed: {err}") })),
                        )
                    })?;
                resp.fallback_reason = Some(crate::toolkit_guard::fallback_reason("pythonradex", status, &msg));
                return Ok(Json(resp));
            }
        }
    }

    let resp = tokio::task::spawn_blocking(move || cgs_core::run_radex_studio(&sanitized_req))
        .await
        .map_err(|err| {
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": format!("RADEX solver task failed: {err}") })),
            )
        })?;

    Ok(Json(resp))
}

/// Detect whether local external `radex`, `pythonradex`, `despotic`, or `spectralradex` tools are installed
/// using the exact managed env Python and isolation used by `Run` and `/api/toolkit-engines`.
pub async fn radex_status_handler(
    State(state): State<AppState>,
) -> Result<Json<cgs_core::RadexBridgeStatus>, (StatusCode, Json<Value>)> {
    let (_, managed_group) = state
        .envs
        .toolkit_python("radex", resolve_python_executable);
    let (probe, radex_res) = tokio::join!(
        crate::cosmo_igm_upstream::probe_managed_packages(
            &state,
            "radex",
            &["pythonradex", "despotic", "spectralradex"],
        ),
        tokio::task::spawn_blocking(|| {
            cgs_core::probe_radex_binary("radex", std::time::Duration::from_secs(3))
        })
    );
    let radex_available = radex_res.map_err(|err| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("RADEX status probe failed: {err}") })),
        )
    })?;
    let sanitize_ver = |name: &str| -> Option<String> {
        probe
            .packages
            .get(name)
            .and_then(|v| v.as_deref())
            .map(str::trim)
            .filter(|v| !v.is_empty() && !v.contains('/') && !v.contains('\\'))
            .map(ToOwned::to_owned)
    };
    let pythonradex_version = sanitize_ver("pythonradex");
    let despotic_version = sanitize_ver("despotic");
    let spectralradex_version = sanitize_ver("spectralradex");
    let pythonradex_available = pythonradex_version.is_some();
    let despotic_available = despotic_version.is_some();
    let spectralradex_available = spectralradex_version.is_some();
    let external_available =
        radex_available || pythonradex_available || despotic_available || spectralradex_available;
    let active_mode = if external_available {
        "upstream_ready".to_string()
    } else {
        "analytical_preview".to_string()
    };

    Ok(Json(cgs_core::RadexBridgeStatus {
        toolkit_id: "radex".to_string(),
        native_engine: "cgs-core::radex_toolkit".to_string(),
        collision_rate_model: cgs_core::radex_toolkit::COLLISION_RATE_MODEL_NATIVE.to_string(),
        external_available,
        radex_available,
        pythonradex_available,
        despotic_available,
        spectralradex_available,
        pythonradex_version,
        despotic_version,
        spectralradex_version,
        env_group: managed_group.map(ToOwned::to_owned),
        active_mode,
        install_hint: "Install the managed radex uv env (or pip install pythonradex)".to_string(),
    }))
}

/// Upload a LAMDA `.dat` molecular datafile or observed SLED table (`.csv`, `.tsv`, `.json`, `.fits`, `.hdf5`).
pub async fn radex_upload_handler(
    State(state): State<AppState>,
    Json(payload): Json<RadexUploadRequest>,
) -> Result<Json<Value>, (StatusCode, Json<Value>)> {
    if payload.content_base64.trim().is_empty() {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Uploaded file is empty." })),
        ));
    }
    if payload.content_base64.len() > MAX_UPLOAD_BASE64_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            Json(json!({ "error": "Uploaded file exceeds 16 MiB limit." })),
        ));
    }
    let ext = PathBuf::from(&payload.filename)
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_UPLOAD_EXTENSIONS.contains(&ext.as_str()) {
        return Err((
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!(
                    "Unsupported file extension '.{ext}'. Allowed: {}",
                    ALLOWED_UPLOAD_EXTENSIONS.join(", ")
                )
            })),
        ));
    }

    let stdin_json = serde_json::to_string(&json!({
        "filename": payload.filename,
        "content_base64": payload.content_base64,
    }))
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Failed to serialize upload: {e}") })),
        )
    })?;

    let (out_buf, _env_group) = invoke_radex_worker(&state, "parse-upload", &stdin_json)
        .await
        .map_err(|(status, msg)| (status, Json(json!({ "error": msg }))))?;

    let parsed: Value = serde_json::from_slice(&out_buf).map_err(|e| {
        (
            StatusCode::BAD_GATEWAY,
            Json(json!({ "error": format!("Invalid JSON from RADEX upload parser: {e}") })),
        )
    })?;

    Ok(Json(parsed))
}

#[cfg(test)]
mod tests {
    use super::*;
    use axum::body::Body;
    use axum::http::Request;
    use axum::routing::{get, post};
    use axum::Router;
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> Router {
        let ui_dir = crate::test_temp::unique_test_dir("cgs_radex_ui");
        let cache_dir = crate::test_temp::unique_test_dir("cgs_radex_cache");
        let state = AppState::new(ui_dir, cache_dir);
        Router::new()
            .route("/api/toolkits/radex/run", post(radex_run_handler))
            .route("/api/toolkits/radex/status", get(radex_status_handler))
            .route("/api/toolkits/radex/upload", post(radex_upload_handler))
            .with_state(state)
    }

    #[tokio::test]
    async fn test_radex_run_endpoint_preset_and_override() {
        let app = test_router();
        let body = serde_json::json!({
            "preset": "starburst_ulirg",
            "t_kin_k": 95.0,
            "geometry": "uniform_sphere",
            "engine_mode": "preview"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let parsed: cgs_core::RadexRunResponse =
            serde_json::from_slice(&bytes).expect("parse RadexRunResponse");

        assert_eq!(parsed.toolkit_id, "radex");
        assert_eq!(parsed.engine_mode, "analytical_preview");
        assert_eq!(parsed.engine_used, "builtin_rust");
        assert_eq!(parsed.transitions.len(), 12);
        assert!((parsed.config.t_kin_k - 95.0).abs() < 1e-6);
        assert_eq!(parsed.config.geometry, cgs_core::RadexGeometry::UniformSphere);
        assert!(parsed.summary.converged);
        assert!(parsed.radex_inp.contains("co.dat"));
        assert!(parsed.run_despotic_py.contains("from despotic import cloud"));
    }

    #[tokio::test]
    async fn test_radex_run_endpoint_rejects_invalid_molecule_and_engine_mode() {
        let app = test_router();
        let body = serde_json::json!({
            "molecule": "invalid_species_xyz"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("build request");

        let resp = app.clone().oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        let bad_engine = serde_json::json!({
            "engine_mode": "nonexistent_engine"
        });
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(bad_engine.to_string()))
            .expect("build request");
        let resp2 = app.oneshot(req2).await.expect("dispatch request");
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_radex_status_endpoint_returns_sanitized_bridge() {
        let app = test_router();
        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/radex/status")
            .body(Body::empty())
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let text = String::from_utf8(bytes.to_vec()).expect("utf8");
        assert!(!text.contains("/usr/") && !text.contains("/home/"));
        let parsed: cgs_core::RadexBridgeStatus =
            serde_json::from_str(&text).expect("parse RadexBridgeStatus");
        assert_eq!(parsed.toolkit_id, "radex");
        assert_eq!(parsed.native_engine, "cgs-core::radex_toolkit");
        assert_eq!(
            parsed.collision_rate_model,
            "analytic_lamda_calibrated_approximation"
        );
    }

    #[tokio::test]
    async fn test_radex_run_endpoint_preserves_explicit_null_preset_and_custom_overrides() {
        let app = test_router();
        let body = serde_json::json!({
            "preset": null,
            "t_kin_k": 42.0,
            "log_n_h2": 3.5,
            "engine_mode": "preview"
        });
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body.to_string()))
            .expect("build request");

        let resp = app.oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let parsed: cgs_core::RadexRunResponse =
            serde_json::from_slice(&bytes).expect("parse RadexRunResponse");

        assert_eq!(
            parsed.config.preset, None,
            "Explicit preset: null must clear preset provenance"
        );
        assert!((parsed.config.t_kin_k - 42.0).abs() < 1e-6);
        assert!((parsed.config.log_n_h2 - 3.5).abs() < 1e-6);
        assert_eq!(
            parsed.collision_rate_model,
            "analytic_lamda_calibrated_approximation"
        );

        let app2 = test_router();
        let body2 = serde_json::json!({
            "t_kin_k": 55.0,
            "engine_mode": "preview"
        });
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/run")
            .header("content-type", "application/json")
            .body(Body::from(body2.to_string()))
            .expect("build request");
        let resp2 = app2.oneshot(req2).await.expect("dispatch request");
        assert_eq!(resp2.status(), StatusCode::OK);
        let bytes2 = resp2
            .into_body()
            .collect()
            .await
            .expect("collect body")
            .to_bytes();
        let parsed2: cgs_core::RadexRunResponse =
            serde_json::from_slice(&bytes2).expect("parse RadexRunResponse");
        assert_eq!(
            parsed2.config.preset, None,
            "Custom overrides without preset must clear default preset provenance"
        );
        assert!((parsed2.config.t_kin_k - 55.0).abs() < 1e-6);
    }

    #[tokio::test]
    async fn test_radex_upload_endpoint_parses_csv_and_rejects_bad_extension() {
        let app = test_router();
        // Base64 of "j_upper,flux_cgs,uncertainty\n1,1.2e-7,1.0e-8\n2,8.5e-7,5.0e-8\n"
        let b64 =
            "al91cHBlcixmbHV4X2Nncyx1bmNlcnRhaW50eQoxLDEuMmUtNywxLjBlLTgKMiw4LjVlLTcsNS4wZS04Cg==";
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/upload")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "filename": "observed_co.csv",
                    "content_base64": b64
                })
                .to_string(),
            ))
            .expect("build request");
        let resp = app.clone().oneshot(req).await.expect("dispatch request");
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let parsed: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(parsed["kind"], "observed_sled");
        assert_eq!(parsed["row_count"], 2);

        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/radex/upload")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "filename": "malware.exe",
                    "content_base64": b64
                })
                .to_string(),
            ))
            .expect("build request");
        let bad_resp = app.oneshot(bad_req).await.expect("dispatch request");
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn test_radex_status_uses_managed_env_python_matching_toolkit_engines() {
        use std::os::unix::fs::PermissionsExt;

        if std::env::var_os("CGS_PYTHON").is_some_and(|v| !v.is_empty()) {
            return;
        }
        let tmp = crate::test_temp::unique_test_dir("cgs_radex_managed_status");
        let envs_root = tmp.join("envs_root");
        let env_name = "1111111111111111-1111111111111111";
        let py_path = crate::envs::venv_python(&envs_root.join("envs/radex").join(env_name));
        std::fs::create_dir_all(py_path.parent().unwrap()).unwrap();
        // Verify `-I` isolation is active in the managed env probe and return pythonradex 3.0.2
        std::fs::write(
            &py_path,
            r#"#!/bin/sh
[ "$1" = "-I" ] || exit 1
echo '{"python_version":"3.12.1","packages":{"pythonradex":"3.0.2","despotic":null,"spectralradex":null}}'
"#,
        )
        .unwrap();
        std::fs::set_permissions(&py_path, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(envs_root.join("envs/radex/current"), env_name).unwrap();

        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_envs_manager(crate::envs::EnvsManager::new(Some(envs_root), vec![]));
        let app = crate::build_router(state);

        let status_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/radex/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_json: Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_json["pythonradex_available"], true);
        assert_eq!(status_json["pythonradex_version"], "3.0.2");
        assert_eq!(status_json["env_group"], "radex");
        assert_eq!(status_json["active_mode"], "upstream_ready");
        assert_eq!(status_json["engine"]["upstream_importable"], true);
        assert_eq!(status_json["engine"]["upstream_version"], "3.0.2");

        let eng_resp = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkit-engines?slug=radex")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(eng_resp.status(), StatusCode::OK);
        let eng_bytes = eng_resp.into_body().collect().await.unwrap().to_bytes();
        let eng_json: Value = serde_json::from_slice(&eng_bytes).unwrap();
        assert_eq!(eng_json["toolkits"][0], status_json["engine"]);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
