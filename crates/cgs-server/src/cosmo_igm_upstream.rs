//! Managed-environment probing and real upstream execution hooks for the Wave 3a
//! Cosmology, IGM, and SED toolkits (`colossus`, `halotools`, `pyigm`, `camb-class`, `cigale`).
//!
//! Zero toy models: every upstream run invokes `scripts/upstream_cosmo_igm_worker.py` in the
//! toolkit's managed `uv` environment (`state.envs.toolkit_python`) with `isolate_managed_python`
//! and strict timeout/output bounds. When the upstream package is absent, returns HTTP 400 with
//! `engine_mode: "analytical_preview"` so callers never mislabel a fallback as upstream.

use crate::AppState;
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use serde::Deserialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const WORKER_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;

#[derive(Debug, Clone)]
pub struct ManagedPackageProbe {
    pub env_group: Option<&'static str>,
    pub python_available: bool,
    pub python_version: Option<String>,
    pub packages: HashMap<String, Option<String>>,
}

#[derive(Debug, Deserialize)]
struct RawProbeOutput {
    python_version: Option<String>,
    packages: HashMap<String, Option<String>>,
}

/// Probe a set of Python packages inside the toolkit's managed `uv` environment (or the
/// fallback server interpreter when no managed env is installed yet). Never exposes host paths.
pub async fn probe_managed_packages(
    state: &AppState,
    toolkit_id: &str,
    package_names: &[&str],
) -> ManagedPackageProbe {
    let env_group = crate::envs::group_for_toolkit(toolkit_id);
    let (python_exe, managed_group) = state
        .envs
        .toolkit_python(toolkit_id, crate::resolve_python_executable);

    let names_json = serde_json::to_string(package_names).unwrap_or_else(|_| "[]".to_string());
    let probe_code = format!(
        r#"import importlib.metadata as md, importlib.util as iu, json, sys
names = {names_json}
out = {{}}
for name in names:
    if iu.find_spec(name) is None:
        out[name] = None
        continue
    try:
        out[name] = md.version(name)
    except Exception:
        out[name] = "installed"
ver = f"{{sys.version_info.major}}.{{sys.version_info.minor}}.{{sys.version_info.micro}}"
print(json.dumps({{"python_version": ver, "packages": out}}))"#
    );

    let mut cmd = tokio::process::Command::new(&python_exe);
    cmd.args(["-I", "-c", &probe_code])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .kill_on_drop(true);
    crate::envs::isolate_managed_python(&mut cmd, managed_group);

    let parsed: Option<RawProbeOutput> = match tokio::time::timeout(PROBE_TIMEOUT, cmd.output()).await
    {
        Ok(Ok(out)) if out.status.success() => serde_json::from_slice(&out.stdout).ok(),
        _ => None,
    };

    match parsed {
        Some(raw) => {
            let safe_ver = raw
                .python_version
                .filter(|v| !v.contains('/') && !v.contains('\\'));
            ManagedPackageProbe {
                env_group,
                python_available: true,
                python_version: safe_ver,
                packages: raw.packages,
            }
        }
        None => ManagedPackageProbe {
            env_group,
            python_available: false,
            python_version: None,
            packages: package_names
                .iter()
                .map(|n| ((*n).to_string(), None))
                .collect(),
        },
    }
}

fn locate_worker_script() -> Result<PathBuf, String> {
    if let Ok(override_path) = std::env::var("CGS_UPSTREAM_COSMO_IGM_WORKER") {
        let p = PathBuf::from(override_path);
        if p.is_file() {
            return Ok(p);
        }
    }
    for candidate in crate::api_helpers::script_candidates("upstream_cosmo_igm_worker.py") {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(
        "Could not locate scripts/upstream_cosmo_igm_worker.py; set CGS_UPSTREAM_COSMO_IGM_WORKER"
            .to_string(),
    )
}

/// Execute the real upstream Python worker for one of the Wave 3a toolkits.
pub async fn run_upstream_cosmo_igm_worker(
    state: &AppState,
    toolkit_id: &str,
    payload: Value,
) -> Response {
    if !payload.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": "Upstream request body must be a JSON object"
            })),
        )
            .into_response();
    }

    let script = match locate_worker_script() {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let (python_exe, managed_group) = state
        .envs
        .toolkit_python(toolkit_id, crate::resolve_python_executable);

    let mut cmd = tokio::process::Command::new(&python_exe);
    cmd.arg("-I")
        .arg(&script)
        .args(["--toolkit", toolkit_id])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::envs::isolate_managed_python(&mut cmd, managed_group);

    let mut child = match cmd.spawn() {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": format!("Failed to spawn upstream worker for {toolkit_id}: {e}")
                })),
            )
                .into_response();
        }
    };

    if let Some(mut stdin) = child.stdin.take() {
        let bytes = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
        let _ = stdin.write_all(&bytes).await;
        let _ = stdin.shutdown().await;
    }

    let output = match tokio::time::timeout(WORKER_TIMEOUT, child.wait_with_output()).await {
        Ok(Ok(out)) => out,
        Ok(Err(e)) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": format!("Upstream worker I/O error: {e}")
                })),
            )
                .into_response();
        }
        Err(_) => {
            return (
                StatusCode::GATEWAY_TIMEOUT,
                Json(json!({
                    "ok": false,
                    "toolkit": toolkit_id,
                    "engine_mode": "analytical_preview",
                    "error": format!("Upstream {toolkit_id} worker timed out after {}s", WORKER_TIMEOUT.as_secs())
                })),
            )
                .into_response();
        }
    };

    if output.stdout.len() > MAX_WORKER_STDOUT_BYTES {
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": "Upstream worker output exceeded 8 MiB limit"
            })),
        )
            .into_response();
    }

    let parsed: Option<Value> = serde_json::from_slice(&output.stdout).ok();
    if output.status.success() {
        if let Some(mut val) = parsed {
            if let Some(obj) = val.as_object_mut() {
                obj.insert(
                    "env_group".to_string(),
                    match crate::envs::group_for_toolkit(toolkit_id) {
                        Some(g) => Value::String(g.to_string()),
                        None => Value::Null,
                    },
                );
            }
            return (StatusCode::OK, Json(val)).into_response();
        }
        return (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({
                "ok": false,
                "toolkit": toolkit_id,
                "engine_mode": "analytical_preview",
                "error": "Upstream worker returned malformed JSON"
            })),
        )
            .into_response();
    }

    if let Some(val) = parsed {
        return (StatusCode::BAD_REQUEST, Json(val)).into_response();
    }

    let stderr_tail = String::from_utf8_lossy(&output.stderr);
    let err_msg = if stderr_tail.trim().is_empty() {
        format!("Upstream {toolkit_id} package is not installed in the managed environment")
    } else {
        format!(
            "Upstream {toolkit_id} worker failed: {}",
            stderr_tail.trim().chars().take(400).collect::<String>()
        )
    };
    (
        StatusCode::BAD_REQUEST,
        Json(json!({
            "ok": false,
            "toolkit": toolkit_id,
            "engine_mode": "analytical_preview",
            "error": err_msg
        })),
    )
        .into_response()
}

/// `POST /api/toolkits/colossus/upstream`
pub async fn colossus_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    run_upstream_cosmo_igm_worker(&state, "colossus", payload).await
}

/// `POST /api/toolkits/halotools/upstream`
pub async fn halotools_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    run_upstream_cosmo_igm_worker(&state, "halotools", payload).await
}

/// `POST /api/toolkits/pyigm/upstream`
pub async fn pyigm_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    run_upstream_cosmo_igm_worker(&state, "pyigm", payload).await
}

/// `POST /api/toolkits/camb-class/upstream`
pub async fn camb_class_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    run_upstream_cosmo_igm_worker(&state, "camb-class", payload).await
}

/// `POST /api/toolkits/cigale/upstream`
pub async fn cigale_upstream_handler(
    axum::extract::State(state): axum::extract::State<AppState>,
    Json(payload): Json<Value>,
) -> Response {
    run_upstream_cosmo_igm_worker(&state, "cigale", payload).await
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn upstream_endpoints_reject_non_object_payloads_with_analytical_preview_mode() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-cosmo-igm-upstream-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        for uri in [
            "/api/toolkits/colossus/upstream",
            "/api/toolkits/halotools/upstream",
            "/api/toolkits/pyigm/upstream",
            "/api/toolkits/camb-class/upstream",
            "/api/toolkits/cigale/upstream",
        ] {
            let req = Request::builder()
                .method("POST")
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("[1,2,3]"))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["ok"], false);
            assert_eq!(val["engine_mode"], "analytical_preview");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
