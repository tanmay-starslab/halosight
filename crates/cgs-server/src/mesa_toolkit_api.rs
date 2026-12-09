//! Axum HTTP handlers for the MESA 1D Stellar Evolution & Kippenhahn Studio:
//! - `GET /api/toolkits/mesa/status`: Safe bounded read-only local `MESA_DIR` / `py_mesa_reader`
//!   probe respecting HaloSight's managed `dyn` uv env (zero raw host filesystem path exposure).
//! - `POST /api/toolkits/mesa/run`: Runs the built-in Rust analytical preview stellar evolution
//!   model (labeled `"analytical_preview"`), Kippenhahn zones, core `(Tc, rhoc)` trajectory, and
//!   `inlist_project` + `run_mesa.sh` + BibTeX exporters.
//! - `POST /api/toolkits/mesa/upload`: Parses uploaded MESA `history.data` via real upstream
//!   `py_mesa_reader` (`scripts/upstream_mesa_worker.py` in the managed `dyn` uv env when
//!   available, falling back cleanly to the native Rust parser with an explicit label) or
//!   observed HRD CSV/TSV target tables.

use crate::{resolve_python_executable, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::mesa_toolkit::{
    detect_mesa_bridge_with_python, looks_like_mesa_history_data, mesa_preset_request,
    parse_mesa_upload_native, run_mesa_toolkit, MesaToolkitRequest, MesaToolkitResult,
    MesaUploadResult, MesaWindScheme,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::process::Command;

const MAX_UPLOAD_TEXT_BYTES: usize = 8 * 1024 * 1024;
const UPSTREAM_MESA_TIMEOUT_SECS: u64 = 30;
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

/// Wire request allowing partial preset overrides cleanly.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct MesaApiRunRequest {
    pub preset: Option<String>,
    pub initial_mass_msun: Option<f64>,
    pub metallicity_z: Option<f64>,
    pub overshoot_f_ov: Option<f64>,
    pub wind_scheme: Option<MesaWindScheme>,
    pub wind_eta: Option<f64>,
    pub mixing_length_alpha: Option<f64>,
    pub n_steps: Option<usize>,
    pub project_name: Option<String>,
    /// When `true`, attempt to execute a locally installed MESA runner under `$MESA_DIR`
    /// in an isolated temp workspace on the sanitized `inlist_project`.
    #[serde(default)]
    pub prefer_upstream: bool,
}

/// Wire request for `POST /api/toolkits/mesa/upload`.
#[derive(Debug, Deserialize)]
pub struct MesaApiUploadRequest {
    #[serde(default)]
    pub filename: Option<String>,
    pub content: String,
}

impl MesaApiRunRequest {
    fn into_core_request(self) -> Result<MesaToolkitRequest, String> {
        let normalized_preset = self
            .preset
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty());

        let mut base = if let Some(preset_id) = normalized_preset {
            mesa_preset_request(preset_id).ok_or_else(|| {
                format!(
                    "Unknown MESA preset '{}'. Valid presets: solar_1msun, intermediate_5msun, massive_15msun, massive_40msun_wr, metal_poor_pop2",
                    preset_id
                )
            })?
        } else {
            MesaToolkitRequest {
                preset: None,
                ..Default::default()
            }
        };

        if let Some(m) = self.initial_mass_msun {
            base.initial_mass_msun = m;
        }
        if let Some(z) = self.metallicity_z {
            base.metallicity_z = z;
        }
        if let Some(f_ov) = self.overshoot_f_ov {
            base.overshoot_f_ov = f_ov;
        }
        if let Some(w) = self.wind_scheme {
            base.wind_scheme = w;
        }
        if let Some(eta) = self.wind_eta {
            base.wind_eta = eta;
        }
        if let Some(alpha) = self.mixing_length_alpha {
            base.mixing_length_alpha = alpha;
        }
        if let Some(n) = self.n_steps {
            base.n_steps = n;
        }
        if let Some(name) = self.project_name {
            base.project_name = name;
        }
        Ok(base)
    }
}

fn resolve_mesa_worker_script() -> Option<PathBuf> {
    if let Ok(env_path) = std::env::var("CGS_UPSTREAM_MESA_WORKER") {
        let p = PathBuf::from(env_path.trim());
        if p.is_file() {
            return Some(std::fs::canonicalize(&p).unwrap_or(p));
        }
    }
    for c in crate::api_helpers::script_candidates("upstream_mesa_worker.py") {
        if c.is_file() {
            return Some(std::fs::canonicalize(&c).unwrap_or(c));
        }
    }
    None
}

async fn try_upstream_mesa_reader(
    state: &AppState,
    filename: &str,
    content: &str,
) -> Option<Result<MesaUploadResult, String>> {
    let worker_script = resolve_mesa_worker_script()?;
    let (python_exe, env_group) = state
        .envs
        .toolkit_python("mesa_reader", resolve_python_executable);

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

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(_) => return None,
    };

    let payload = serde_json::json!({
        "filename": filename,
        "content": content,
    })
    .to_string();

    if let Some(mut stdin) = child.stdin.take() {
        let _ = stdin.write_all(payload.as_bytes()).await;
        let _ = stdin.shutdown().await;
    }

    let stdout_pipe = child.stdout.take()?;
    let stderr_pipe = child.stderr.take()?;

    let io_future = async {
        let mut out = Vec::new();
        let mut err = Vec::new();
        let mut stdout_take = stdout_pipe.take(MAX_WORKER_STDOUT_BYTES as u64);
        let mut stderr_take = stderr_pipe.take(64 * 1024);
        let (_, _) = tokio::join!(
            stdout_take.read_to_end(&mut out),
            stderr_take.read_to_end(&mut err),
        );
        let status = child.wait().await;
        (status, out, err)
    };

    let Ok((Ok(status), out, err)) =
        tokio::time::timeout(Duration::from_secs(UPSTREAM_MESA_TIMEOUT_SECS), io_future).await
    else {
        return None;
    };

    // Exit code 2 means `mesa_reader` is not installed -> fall back cleanly to native parser
    if status.code() == Some(2) {
        return None;
    }
    if !status.success() {
        let msg = String::from_utf8_lossy(&err).trim().to_string();
        if msg.is_empty() {
            return None;
        }
        return Some(Err(msg));
    }

    match serde_json::from_slice::<MesaUploadResult>(&out) {
        Ok(parsed) => Some(Ok(parsed)),
        Err(_) => None,
    }
}

/// `GET /api/toolkits/mesa/status`
pub async fn mesa_status_handler(State(state): State<AppState>) -> Response {
    let managed = state.envs.managed_python_for_toolkit("mesa");
    let (python_exe, isolate_managed, env_group) = match managed {
        Some((grp, path)) => (
            Some(path.to_string_lossy().into_owned()),
            true,
            Some(grp.to_string()),
        ),
        None => (
            Some(resolve_python_executable()),
            false,
            crate::envs::group_for_toolkit("mesa").map(str::to_string),
        ),
    };
    let res = tokio::task::spawn_blocking(move || {
        detect_mesa_bridge_with_python(
            python_exe.as_deref(),
            isolate_managed,
            env_group.as_deref(),
        )
    })
    .await;
    match res {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("MESA bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/mesa/run`
pub async fn mesa_run_handler(
    State(state): State<AppState>,
    Json(req): Json<MesaApiRunRequest>,
) -> Response {
    use crate::backends_api::BackendExecutionMode;

    let prefer_upstream = req.prefer_upstream;
    let mode = state.backends.mode_for("mesa");
    let want_upstream = (prefer_upstream && mode != BackendExecutionMode::Preview)
        || mode == BackendExecutionMode::Upstream;

    let core_req = match req.into_core_request() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let mut payload = match tokio::task::spawn_blocking(move || -> MesaToolkitResult {
        run_mesa_toolkit(&core_req)
    })
    .await
    {
        Ok(p) => p,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("MESA toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if want_upstream {
        match cgs_core::mesa_toolkit::resolve_mesa_dir() {
            Some(mesa_dir) => {
                let exec_res = tokio::task::spawn_blocking(move || {
                    let r = cgs_core::mesa_toolkit::execute_local_mesa_binary(
                        &mesa_dir,
                        &mut payload,
                        cgs_core::mesa_toolkit::LOCAL_MESA_TIMEOUT,
                    );
                    (payload, r)
                })
                .await;
                match exec_res {
                    Ok((updated, Ok(()))) => {
                        return (StatusCode::OK, Json(updated)).into_response();
                    }
                    Ok((updated, Err(reason))) => {
                        if mode == BackendExecutionMode::Upstream {
                            return (
                                StatusCode::SERVICE_UNAVAILABLE,
                                Json(serde_json::json!({
                                    "error": format!("Upstream MESA execution did not succeed in 'upstream' mode: {reason}"),
                                    "engine_mode": "analytical_preview",
                                    "upstream_executed": false,
                                })),
                            )
                                .into_response();
                        }
                        return (StatusCode::OK, Json(updated)).into_response();
                    }
                    Err(e) => {
                        return (
                            StatusCode::INTERNAL_SERVER_ERROR,
                            Json(serde_json::json!({
                                "error": format!("Local MESA execution task failed: {e}")
                            })),
                        )
                            .into_response();
                    }
                }
            }
            None => {
                let reason =
                    "MESA_DIR is not configured to an existing local MESA directory; showing Analytical Preview."
                        .to_string();
                if mode == BackendExecutionMode::Upstream {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(serde_json::json!({
                            "error": format!("Upstream MESA unavailable in 'upstream' mode: {reason}"),
                            "engine_mode": "analytical_preview",
                            "upstream_executed": false,
                        })),
                    )
                        .into_response();
                }
                payload.upstream_note = Some(reason);
            }
        }
    }

    (StatusCode::OK, Json(payload)).into_response()
}

/// `POST /api/toolkits/mesa/upload`
pub async fn mesa_upload_handler(
    State(state): State<AppState>,
    Json(req): Json<MesaApiUploadRequest>,
) -> Response {
    if req.content.trim().is_empty() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded content is empty." })),
        )
            .into_response();
    }
    if req.content.len() > MAX_UPLOAD_TEXT_BYTES {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Uploaded file exceeds 8 MB limit." })),
        )
            .into_response();
    }

    let filename = req
        .filename
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("uploaded_data.txt")
        .chars()
        .take(128)
        .collect::<String>();

    // Prefer real upstream `py_mesa_reader` (`mesa_reader.MesaData`) for MESA history.data files
    if looks_like_mesa_history_data(&req.content) {
        if let Some(upstream_res) = try_upstream_mesa_reader(&state, &filename, &req.content).await {
            match upstream_res {
                Ok(parsed) => return (StatusCode::OK, Json(parsed)).into_response(),
                Err(msg) => {
                    return (
                        StatusCode::BAD_REQUEST,
                        Json(serde_json::json!({ "error": msg })),
                    )
                        .into_response();
                }
            }
        }
    }

    let content = req.content;
    let res = tokio::task::spawn_blocking(move || parse_mesa_upload_native(&filename, &content))
        .await;

    match res {
        Ok(Ok(parsed)) => (StatusCode::OK, Json(parsed)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("MESA upload parser failed: {e}") })),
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

    fn test_app() -> (axum::Router, std::path::PathBuf) {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-mesa-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        (build_router(state), tmp)
    }

    #[tokio::test]
    async fn api_toolkits_mesa_run_returns_track_kippenhahn_and_exporters() {
        let (app, tmp) = test_app();

        let body_json = serde_json::json!({
            "preset": "massive_15msun",
            "overshoot_f_ov": 0.02,
            "project_name": "rsg_15msun_check"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();

        assert_eq!(val["toolkit_id"], "mesa");
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert!(val["engine_label"]
            .as_str()
            .unwrap()
            .contains("Analytical Preview"));
        assert_eq!(val["config"]["initial_mass_msun"], 15.0);
        assert_eq!(val["config"]["overshoot_f_ov"], 0.02);
        assert!(val["track"].as_array().unwrap().len() >= 100);
        assert!(val["markers"].as_array().unwrap().len() >= 4);
        assert!(val["inlist_project"]
            .as_str()
            .unwrap()
            .contains("initial_mass = 15.0000"));
        assert!(val["run_mesa_sh"]
            .as_str()
            .unwrap()
            .contains("PROJECT_NAME=\"rsg_15msun_check\""));
        assert!(val["bibtex"]
            .as_str()
            .unwrap()
            .contains("Paxton2011ApJS..192....3P"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_mesa_status_reports_honest_mode_without_raw_paths() {
        let (app, tmp) = test_app();

        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/mesa/status")
            .body(Body::empty())
            .unwrap();

        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        let val: serde_json::Value = serde_json::from_str(&text).unwrap();

        assert_eq!(val["toolkit_id"], "mesa");
        assert_eq!(val["native_available"], true);
        assert!(!val["active_mode"].as_str().unwrap().contains("Dual-Engine"));
        assert!(val.get("python_executable").is_none());
        assert!(val.get("mesa_dir").is_none());
        assert_eq!(val["env_group"], "dyn");
        assert!(val["install_hint"].as_str().unwrap().contains("mesa-reader"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_mesa_run_rejects_unknown_preset_with_400() {
        let (app, tmp) = test_app();

        let body_json = serde_json::json!({
            "preset": "massive_15msnu"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(val["error"]
            .as_str()
            .unwrap()
            .contains("Unknown MESA preset 'massive_15msnu'"));

        // Custom run with null preset succeeds and does not echo a stale preset ID
        let custom_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": null,
                    "initial_mass_msun": 7.5
                })
                .to_string(),
            ))
            .unwrap();
        let custom_resp = app.oneshot(custom_req).await.unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_bytes = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_val: serde_json::Value = serde_json::from_slice(&custom_bytes).unwrap();
        assert!(custom_val["config"]["preset"].is_null());
        assert_eq!(custom_val["config"]["initial_mass_msun"], 7.5);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_mesa_upload_parses_history_data_and_hrd_csv() {
        let (app, tmp) = test_app();

        let history_content = "\
         1          2
version_number   compiler
\"r24.08.1\"      \"gfortran\"

         1          2          3          4          5
model_number star_age star_mass log_L log_Teff
         1  1.0e5   1.000  -0.14   3.758
        25  4.5e9   0.998   0.00   3.761
";
        let hist_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "filename": "history.data",
                    "content": history_content
                })
                .to_string(),
            ))
            .unwrap();
        let hist_resp = app.clone().oneshot(hist_req).await.unwrap();
        assert_eq!(hist_resp.status(), StatusCode::OK);
        let hist_val: serde_json::Value =
            serde_json::from_slice(&hist_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(hist_val["kind"], "mesa_history");
        assert_eq!(hist_val["track"].as_array().unwrap().len(), 2);

        let csv_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "filename": "stars.csv",
                    "content": "label,log_Teff,log_L,log_g\nSun,3.7613,0.0,4.44\nSirius,3.997,1.40,4.30\n"
                })
                .to_string(),
            ))
            .unwrap();
        let csv_resp = app.clone().oneshot(csv_req).await.unwrap();
        assert_eq!(csv_resp.status(), StatusCode::OK);
        let csv_val: serde_json::Value =
            serde_json::from_slice(&csv_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(csv_val["kind"], "hrd_targets");
        assert_eq!(csv_val["targets"].as_array().unwrap().len(), 2);

        let empty_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/upload")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "filename": "empty.csv", "content": "   " }).to_string(),
            ))
            .unwrap();
        let empty_resp = app.oneshot(empty_req).await.unwrap();
        assert_eq!(empty_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_mesa_run_executes_local_mesa_dir_runner_with_honest_provenance() {
        use std::os::unix::fs::PermissionsExt;

        struct EnvRestore(Option<std::ffi::OsString>);
        impl Drop for EnvRestore {
            fn drop(&mut self) {
                match self.0.take() {
                    Some(v) => std::env::set_var("MESA_DIR", v),
                    None => std::env::remove_var("MESA_DIR"),
                }
            }
        }
        let _restore = EnvRestore(std::env::var_os("MESA_DIR"));

        let (app, tmp) = test_app();
        let mock_mesa = tmp.join("mock_mesa");
        std::fs::create_dir_all(mock_mesa.join("data")).unwrap();
        std::fs::create_dir_all(mock_mesa.join("star").join("work")).unwrap();
        std::fs::write(mock_mesa.join("data").join("version_number"), "r24.08.1\n").unwrap();
        let star_bin = mock_mesa.join("star").join("work").join("star");
        std::fs::write(
            &star_bin,
            r#"#!/bin/sh
set -e
test -f inlist
test -f inlist_project
mkdir -p LOGS
cat > LOGS/history.data <<'EOF'
         1          2
version_number   compiler
"r24.08.1"      "gfortran"

         1          2          3          4          5
model_number star_age star_mass log_L log_Teff
         1  1.0e5   1.000  -0.14   3.758
        25  4.5e9   0.996   0.01   3.761
EOF
"#,
        )
        .unwrap();
        std::fs::set_permissions(&star_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("MESA_DIR", &mock_mesa);

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/mesa/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "solar_1msun",
                    "prefer_upstream": true
                })
                .to_string(),
            ))
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw_text = String::from_utf8(bytes.to_vec()).unwrap();
        assert!(
            !raw_text.contains(mock_mesa.to_str().unwrap()),
            "MESA response must never leak raw MESA_DIR path"
        );
        let val: serde_json::Value = serde_json::from_str(&raw_text).unwrap();
        assert_eq!(val["engine_mode"], "upstream");
        assert_eq!(val["engine_label"], "Upstream MESA (r24.08.1)");
        assert_eq!(val["upstream_executed"], true);
        assert_eq!(val["track"].as_array().unwrap().len(), 2);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
