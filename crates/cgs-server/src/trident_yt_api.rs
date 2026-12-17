//! Axum HTTP handlers for the yt / Trident / SALSA Multi-Code Simulation Studio:
//! - `GET /api/toolkits/trident-yt/status`: Dual-Engine local bridge probe reporting native
//!   Rust engine readiness and optional local Python `yt` / `trident` / `salsa` availability.
//! - `POST /api/toolkits/trident-yt/run`: Runs the multi-code synthetic light-ray preview,
//!   instrument-convolved absorption spectrum, SALSA absorber extraction, 2D preview map,
//!   and canonical `run_yt_trident.py` + `run_salsa_catalog.py` Python script generators.

use crate::api_helpers::probe_python_with_timeout;
use crate::backends_api::{resolve_python_executable, BackendExecutionMode};
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::trident_yt_toolkit::{run_trident_yt_toolkit, TridentYtRequest, TridentYtResult};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::OnceLock;
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

static STATUS_CACHE: OnceLock<tokio::sync::Mutex<HashMap<String, (Instant, TridentYtEngineStatus)>>> =
    OnceLock::new();

/// Dual-Engine availability report for the yt / Trident / SALSA toolkit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TridentYtEngineStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_executable: Option<String>,
    pub yt_available: bool,
    pub yt_version: Option<String>,
    pub trident_available: bool,
    pub trident_version: Option<String>,
    pub salsa_available: bool,
    pub salsa_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

#[derive(Debug, Deserialize)]
struct PyProbeOutput {
    python: Option<String>,
    yt: Option<String>,
    trident: Option<String>,
    salsa: Option<String>,
}

fn fallback_native_only_status() -> TridentYtEngineStatus {
    TridentYtEngineStatus {
        native_engine: "cgs-core::trident_yt_toolkit (Rust)".to_string(),
        native_available: true,
        python_executable: None,
        yt_available: false,
        yt_version: None,
        trident_available: false,
        trident_version: None,
        salsa_available: false,
        salsa_version: None,
        external_bridge_ready: false,
        install_command: "pip install yt trident astro-salsa".to_string(),
    }
}

/// Strip both POSIX (`/`) and Windows (`\`) directory components so no raw host filesystem path
/// is leaked in API responses regardless of host OS.
fn sanitize_executable_label(raw: &str) -> String {
    let base = raw
        .trim()
        .trim_end_matches(['/', '\\'])
        .rsplit(['/', '\\'])
        .next()
        .unwrap_or("python3");
    let cleaned: String = base
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(32)
        .collect();
    if cleaned.is_empty() || cleaned.chars().all(|c| c == '.') {
        "python3".to_string()
    } else {
        cleaned
    }
}

/// Safely probe a specific Python interpreter for optional `yt`, `trident`, and `salsa` packages
/// with a strict subprocess timeout so hung interpreters cannot exhaust Tokio threads.
///
/// When `isolated` is `true` (managed `uv` virtualenv), `-I` is passed; when `false` (host
/// Python, `CGS_PYTHON`, `VIRTUAL_ENV`, or `CONDA_PREFIX`), `-I` is omitted so user
/// site-packages remain discoverable.
pub async fn detect_local_engine_status_for_python_async(
    python_exe: &str,
    isolated: bool,
) -> TridentYtEngineStatus {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json, sys
def pkg_ver(name, dist_name=None):
    if iu.find_spec(name) is None:
        return None
    for cand in ((dist_name, name) if dist_name else (name,)):
        try:
            return md.version(cand)
        except Exception:
            continue
    return "installed"
print(json.dumps({"python": sys.executable, "yt": pkg_ver("yt"), "trident": pkg_ver("trident"), "salsa": pkg_ver("salsa", "astro-salsa")}))"#;

    let args: &[&str] = if isolated {
        &["-I", "-c", PROBE_CODE]
    } else {
        &["-c", PROBE_CODE]
    };

    let probe: Option<PyProbeOutput> =
        probe_python_with_timeout(python_exe, args, PROBE_TIMEOUT).await;

    match probe {
        Some(p) => {
            let yt_available = p.yt.is_some();
            let trident_available = p.trident.is_some();
            let salsa_available = p.salsa.is_some();
            TridentYtEngineStatus {
                native_engine: "cgs-core::trident_yt_toolkit (Rust)".to_string(),
                native_available: true,
                python_executable: p.python.as_deref().map(sanitize_executable_label),
                yt_available,
                yt_version: p.yt,
                trident_available,
                trident_version: p.trident,
                salsa_available,
                salsa_version: p.salsa,
                external_bridge_ready: yt_available && trident_available,
                install_command: "pip install yt trident astro-salsa".to_string(),
            }
        }
        None => fallback_native_only_status(),
    }
}

/// Safely probe the resolved local Python environment for optional `yt`, `trident`, and `salsa`.
pub async fn detect_local_engine_status_async() -> TridentYtEngineStatus {
    let python_exe = resolve_python_executable();
    detect_local_engine_status_for_python_async(&python_exe, false).await
}

/// `GET /api/toolkits/trident-yt/status`
pub async fn trident_yt_status_handler(State(state): State<AppState>) -> Response {
    let (python_exe, managed_group) = state
        .envs
        .toolkit_python("trident-yt", resolve_python_executable);
    let isolated = managed_group.is_some();
    let cache_key = format!("{python_exe}|{}", if isolated { "managed" } else { "host" });

    let cache = STATUS_CACHE.get_or_init(|| tokio::sync::Mutex::new(HashMap::new()));
    let mut guard = cache.lock().await;
    if let Some((cached_at, status)) = guard.get(&cache_key) {
        if cached_at.elapsed() < STATUS_CACHE_TTL {
            return (StatusCode::OK, Json(status.clone())).into_response();
        }
    }
    let status = detect_local_engine_status_for_python_async(&python_exe, isolated).await;
    guard.insert(cache_key, (Instant::now(), status.clone()));
    (StatusCode::OK, Json(status)).into_response()
}

fn build_trident_worker_payload(req: &TridentYtRequest) -> serde_json::Value {
    serde_json::json!({
        "file_path": null,
        "params": {
            "ray_start": req.ray_start,
            "ray_end": req.ray_end,
            "redshift": req.redshift,
            "snr": req.snr,
            "instrument": req.instrument,
            "ions": req.ions,
            "box_kpc": (req.r200_kpc * 2.0).clamp(50.0, 2000.0),
        },
    })
}

fn attach_trident_preview_provenance(payload: &TridentYtResult) -> Response {
    match serde_json::to_value(payload) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert(
                    "engine_mode".to_string(),
                    serde_json::json!("analytical_preview"),
                );
                obj.insert(
                    "engine_used".to_string(),
                    serde_json::json!("Analytical Preview (cgs-core::trident_yt_toolkit)"),
                );
            }
            (StatusCode::OK, Json(out_val)).into_response()
        }
        Err(_) => (StatusCode::OK, Json(payload)).into_response(),
    }
}

fn attach_trident_upstream_provenance(
    payload: &TridentYtResult,
    worker_out: &serde_json::Value,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let res = &worker_out["result"];
    let eng = res["engine"].as_str().unwrap_or("yt");
    let yt_ver = res["yt_version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let trident_ver = res["trident_version"]
        .as_str()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let trident_exec = res["trident_executed"].as_bool().unwrap_or(false);
    let ver_label = match (yt_ver, trident_ver, trident_exec) {
        (Some(yv), Some(tv), true) => format!("yt {yv}, trident {tv}"),
        (Some(yv), _, _) => format!("yt {yv}"),
        (None, Some(tv), true) => format!("trident {tv}"),
        _ => "installed".to_string(),
    };
    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
    obj.insert(
        "engine_used".to_string(),
        serde_json::json!(format!("upstream_{eng} ({ver_label})")),
    );
    obj.insert("upstream_version".to_string(), serde_json::json!(ver_label));
    if let Some(yv) = yt_ver {
        obj.insert("yt_version".to_string(), serde_json::json!(yv));
    }
    if let Some(tv) = trident_ver {
        obj.insert("trident_version".to_string(), serde_json::json!(tv));
    }
    obj.insert("upstream_result".to_string(), res.clone());
    if let Some(eg) = worker_out.get("env_group") {
        obj.insert("env_group".to_string(), eg.clone());
    }
    Some((StatusCode::OK, Json(out_val)).into_response())
}

fn trident_worker_error_reason(worker_out: &serde_json::Value) -> String {
    worker_out["warnings"]
        .as_array()
        .and_then(|arr| arr.first())
        .and_then(serde_json::Value::as_str)
        .or_else(|| worker_out["error"].as_str())
        .unwrap_or("yt/trident are not installed in the managed 'cgm' environment")
        .to_string()
}

/// `POST /api/toolkits/trident-yt/run`
pub async fn trident_yt_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "trident-yt request body must be a JSON object" })),
        )
            .into_response();
    }

    let mode = match state.backends.mode_for("trident-yt") {
        BackendExecutionMode::Auto => match state.backends.mode_for("trident") {
            BackendExecutionMode::Auto => state.backends.mode_for("yt"),
            other => other,
        },
        other => other,
    };
    let prefer_upstream = prefer_upstream_from_request(mode, &raw);

    let req = match serde_json::from_value::<TridentYtRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid trident-yt request payload: {e}") })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<TridentYtResult, String> {
        run_trident_yt_toolkit(&req)
    })
    .await;

    let payload = match res {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Trident/yt toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if prefer_upstream {
        let worker_payload = build_trident_worker_payload(&req_for_worker);
        let (status, worker_out) = run_managed_python_worker_value(
            &state,
            "trident-yt",
            "upstream_wave3d_worker.py",
            &["--mode", "run", "--toolkit", "trident-yt"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Some(resp) = attach_trident_upstream_provenance(&payload, &worker_out) {
                return resp;
            }
        } else if mode == BackendExecutionMode::Upstream {
            let reason = trident_worker_error_reason(&worker_out);
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": format!("Upstream yt/trident execution did not succeed in 'upstream' mode: {reason}")
                })),
            )
                .into_response();
        }
    }

    attach_trident_preview_provenance(&payload)
}

/// `POST /api/toolkits/trident-yt/upstream`
pub async fn trident_yt_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "trident-yt upstream request body must be a JSON object" })),
        )
            .into_response();
    }

    let req = match serde_json::from_value::<TridentYtRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid trident-yt request payload: {e}") })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<TridentYtResult, String> {
        run_trident_yt_toolkit(&req)
    })
    .await;

    let payload = match res {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("Trident/yt toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    let worker_payload = build_trident_worker_payload(&req_for_worker);
    let (status, worker_out) = run_managed_python_worker_value(
        &state,
        "trident-yt",
        "upstream_wave3d_worker.py",
        &["--mode", "run", "--toolkit", "trident-yt"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
    {
        if let Some(resp) = attach_trident_upstream_provenance(&payload, &worker_out) {
            return resp;
        }
    }

    let reason = trident_worker_error_reason(&worker_out);
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "error": format!("Upstream yt/trident execution unavailable: {reason}"),
            "engine_mode": "analytical_preview",
            "upstream_available": false,
        })),
    )
        .into_response()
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
    async fn api_toolkits_trident_yt_run_returns_preview_and_scripts() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-trident-yt-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        let body_json = serde_json::json!({
            "sim_code": "IllustrisTNG",
            "ray_start": [0.1, 0.56, 0.5],
            "ray_end": [0.9, 0.56, 0.5],
            "impact_param_kpc": 45.0,
            "r200_kpc": 215.0,
            "log_m200_msun": 12.1,
            "redshift": 0.2,
            "instrument": "COS-G130M",
            "snr": 20.0,
            "ions": ["H I", "Mg II", "C IV", "O VI"],
            "plot": {
                "plot_type": "projection",
                "axis": "z",
                "width_kpc": 400.0,
                "field": "density",
                "colormap": "viridis"
            },
            "salsa": {
                "n_sightlines": 25,
                "min_impact_kpc": 15.0,
                "max_impact_kpc": 250.0,
                "min_log_n": 12.5,
                "absorber_method": "spice",
                "seed": 42
            }
        });

        let mut body_json = body_json;
        body_json["prefer_upstream"] = serde_json::json!(false);
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["sim_meta"]["code"], "IllustrisTNG");
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert!(val["engine_used"]
            .as_str()
            .unwrap_or_default()
            .contains("Analytical Preview"));
        assert_eq!(val["instrument_spec"]["instrument"], "COS-G130M");
        assert!(val["run_yt_trident_py"]
            .as_str()
            .unwrap()
            .contains("trident.make_simple_ray("));
        assert!(val["run_salsa_catalog_py"]
            .as_str()
            .unwrap()
            .contains("salsa.SPICEAbsorberExtractor"));
        assert!(val["bibtex"].as_str().unwrap().contains("Hummels2017"));

        // Invalid coordinate bounds should return 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "ray_start": [-0.5, 0.5, 0.5],
                    "ray_end": [0.9, 0.5, 0.5]
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // SSRF / URL scheme in snapshot_path should return 400 BAD_REQUEST
        let ssrf_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "snapshot_path": "http://127.0.0.1:8790/secret"
                })
                .to_string(),
            ))
            .unwrap();
        let ssrf_resp = app.clone().oneshot(ssrf_req).await.unwrap();
        assert_eq!(ssrf_resp.status(), StatusCode::BAD_REQUEST);

        // GET /api/toolkits/trident-yt/status returns native + optional bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/trident-yt/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert!(status_val["install_command"]
            .as_str()
            .unwrap()
            .contains("trident"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn status_probe_enforces_subprocess_timeout_without_hanging() {
        let start = std::time::Instant::now();
        let res = super::probe_python_with_timeout::<super::PyProbeOutput>(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            std::time::Duration::from_millis(120),
        )
        .await;
        assert!(res.is_none(), "hung subprocess should time out and return None");
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < std::time::Duration::from_secs(30),
            "probe timeout should bound execution promptly"
        );
    }

    #[tokio::test]
    async fn trident_yt_status_redacts_raw_host_python_executable_path() {
        assert_eq!(
            super::sanitize_executable_label("/home/alice/.conda/envs/astro/bin/python3.11"),
            "python3.11"
        );
        let win_sanitized =
            super::sanitize_executable_label(r"C:\Users\alice\venv\Scripts\python.exe");
        assert_eq!(win_sanitized, "python.exe");
        assert_eq!(
            super::sanitize_executable_label(r"C:\Users/alice\bin/python3.12.exe"),
            "python3.12.exe"
        );
        assert_eq!(
            super::sanitize_executable_label(r"C:\Users\alice\Scripts\python.exe\"),
            "python.exe"
        );
        assert_eq!(super::sanitize_executable_label(""), "python3");
        assert_eq!(super::sanitize_executable_label(".."), "python3");

        let status = super::detect_local_engine_status_async().await;
        if let Some(ref exe) = status.python_executable {
            assert!(
                !exe.contains('/') && !exe.contains('\\'),
                "python_executable must not leak raw host filesystem paths: {exe}"
            );
        }
    }

    #[tokio::test]
    async fn status_probe_respects_custom_python_interpreter_without_isolated_flag() {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let tmp = std::env::temp_dir().join(format!(
                "cgs-trident-py-probe-{}",
                std::time::SystemTime::now()
                    .duration_since(std::time::UNIX_EPOCH)
                    .unwrap_or_default()
                    .as_nanos()
            ));
            std::fs::create_dir_all(&tmp).unwrap();
            let fake_py = tmp.join("fake_cgm_python");
            // Verify host-mode probe does NOT pass -I (which would strip user site-packages)
            let script = r#"#!/bin/sh
for arg in "$@"; do
  if [ "$arg" = "-I" ]; then
    echo '{"python":"/custom/bin/fake_cgm_python","yt":null,"trident":null,"salsa":null}'
    exit 0
  fi
done
echo '{"python":"/custom/bin/fake_cgm_python","yt":"4.4.0","trident":"1.4.2","salsa":"0.2.0"}'
"#;
            std::fs::write(&fake_py, script).unwrap();
            let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&fake_py, perms).unwrap();

            let host_status =
                super::detect_local_engine_status_for_python_async(fake_py.to_str().unwrap(), false)
                    .await;
            assert!(host_status.yt_available);
            assert!(host_status.trident_available);
            assert!(host_status.salsa_available);
            assert!(host_status.external_bridge_ready);
            assert_eq!(host_status.yt_version.as_deref(), Some("4.4.0"));
            assert_eq!(host_status.trident_version.as_deref(), Some("1.4.2"));
            assert_eq!(
                host_status.python_executable.as_deref(),
                Some("fake_cgm_python")
            );

            let iso_status =
                super::detect_local_engine_status_for_python_async(fake_py.to_str().unwrap(), true)
                    .await;
            assert!(!iso_status.external_bridge_ready);
            assert_eq!(
                super::fallback_native_only_status().install_command,
                "pip install yt trident astro-salsa"
            );

            let _ = std::fs::remove_dir_all(&tmp);
        }
    }

    #[tokio::test]
    async fn api_toolkits_trident_yt_upstream_and_prefer_upstream_honest_provenance() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-trident-yt-upstream-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Preview run (the default body now tries upstream first) reports explicit Analytical Preview provenance
        let run_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"prefer_upstream":false}"#))
            .unwrap();
        let run_resp = app.clone().oneshot(run_req).await.unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_bytes = run_resp.into_body().collect().await.unwrap().to_bytes();
        let run_val: serde_json::Value = serde_json::from_slice(&run_bytes).unwrap();
        assert_eq!(run_val["engine_mode"], "analytical_preview");
        assert!(run_val["engine_used"]
            .as_str()
            .unwrap_or_default()
            .contains("Analytical Preview"));

        // 2. Auto mode with prefer_upstream=true succeeds (upstream if yt installed, else analytical_preview)
        let pref_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(r#"{"prefer_upstream":true}"#))
            .unwrap();
        let pref_resp = app.clone().oneshot(pref_req).await.unwrap();
        assert_eq!(pref_resp.status(), StatusCode::OK);
        let pref_bytes = pref_resp.into_body().collect().await.unwrap().to_bytes();
        let pref_val: serde_json::Value = serde_json::from_slice(&pref_bytes).unwrap();
        assert!(matches!(
            pref_val["engine_mode"].as_str(),
            Some("upstream" | "analytical_preview")
        ));

        // 3. Dedicated POST /api/toolkits/trident-yt/upstream returns 200 (upstream) or 503 (absent)
        let up_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("{}"))
            .unwrap();
        let up_resp = app.clone().oneshot(up_req).await.unwrap();
        assert!(
            matches!(up_resp.status(), StatusCode::OK | StatusCode::SERVICE_UNAVAILABLE),
            "unexpected /upstream status: {}",
            up_resp.status()
        );
        let up_bytes = up_resp.into_body().collect().await.unwrap().to_bytes();
        let up_val: serde_json::Value = serde_json::from_slice(&up_bytes).unwrap();
        if up_val["engine_mode"] == "upstream" {
            assert!(up_val["upstream_version"].as_str().is_some());
            assert!(up_val["upstream_result"].is_object());
        } else {
            assert_eq!(up_val["engine_mode"], "analytical_preview");
            assert_eq!(up_val["upstream_available"], false);
        }

        // 4. Reject non-object JSON payload on /upstream with 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/trident-yt/upstream")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[]"))
            .unwrap();
        let bad_resp = app.oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
