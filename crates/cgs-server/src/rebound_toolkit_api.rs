//! Axum HTTP API routes for the REBOUND Symplectic N-Body Dynamics Studio.
//!
//! Endpoints:
//! - `POST /api/toolkits/rebound/run`: Run real upstream Python `rebound` in HaloSight's
//!   managed `dyn` environment when available (or explicitly requested), with honest
//!   `"Analytical Preview"` native Rust WHFast / Velocity-Verlet fallback when absent.
//! - `GET /api/toolkits/rebound/status`: Report managed `dyn` / local Python `rebound`
//!   availability without exposing host filesystem paths.

use crate::AppState;
use axum::extract::State;
use axum::http::StatusCode;
use axum::Json;
use cgs_core::rebound_toolkit::{
    detect_local_rebound_bridge_with_python, prepare_rebound_run, rebound_presets,
    run_rebound_toolkit, validate_custom_bodies, BodyTrajectory, PreparedReboundRun,
    ReboundDiagnostics, ReboundExternalBridgeStatus, ReboundToolkitRequest,
    ReboundToolkitResponse, REBOUND_BIBTEX,
};
use serde::Deserialize;
use std::path::PathBuf;
use std::process::Stdio;
use std::time::Duration;
use tokio::io::AsyncWriteExt;

const REBOUND_WORKER_TIMEOUT: Duration = Duration::from_secs(60);
const MAX_WORKER_STDOUT_BYTES: usize = 8 * 1024 * 1024;

/// Map a blocking-task join failure into an HTTP 500 JSON error response.
fn simulation_join_error(err: tokio::task::JoinError) -> (StatusCode, Json<serde_json::Value>) {
    (
        StatusCode::INTERNAL_SERVER_ERROR,
        Json(serde_json::json!({
            "error": format!("REBOUND simulation task failed: {err}")
        })),
    )
}

fn validate_rebound_request(req: &ReboundToolkitRequest) -> Result<(), String> {
    if !req.t_end.is_finite() || req.t_end <= 0.0 {
        return Err(format!(
            "t_end must be a finite positive number, got {}",
            req.t_end
        ));
    }
    if !req.dt.is_finite() || req.dt <= 0.0 {
        return Err(format!("dt must be a finite positive number, got {}", req.dt));
    }
    if req.n_samples < 2 {
        return Err(format!("n_samples must be >= 2, got {}", req.n_samples));
    }
    if !req.softening.is_finite() || req.softening < 0.0 {
        return Err(format!(
            "softening must be a finite non-negative number, got {}",
            req.softening
        ));
    }
    if !req.perturber_inclination_deg.is_finite() {
        return Err(format!(
            "perturber_inclination_deg must be finite, got {}",
            req.perturber_inclination_deg
        ));
    }
    if !req.perturber_eccentricity.is_finite()
        || !(0.0..1.0).contains(&req.perturber_eccentricity)
    {
        return Err(format!(
            "perturber_eccentricity must be finite in [0, 1), got {}",
            req.perturber_eccentricity
        ));
    }
    if !req.mass_ratio_scale.is_finite() || req.mass_ratio_scale <= 0.0 {
        return Err(format!(
            "mass_ratio_scale must be a finite positive number, got {}",
            req.mass_ratio_scale
        ));
    }
    if let Some(ref bodies) = req.custom_bodies {
        validate_custom_bodies(bodies)?;
    }
    if let Some(ref mode) = req.engine_mode {
        let m = mode.trim().to_ascii_lowercase();
        if !matches!(m.as_str(), "" | "auto" | "upstream" | "preview") {
            return Err(format!(
                "engine_mode must be 'auto', 'upstream', or 'preview', got '{mode}'"
            ));
        }
    }
    Ok(())
}

/// Strip raw host filesystem paths from REBOUND external bridge status before serializing HTTP responses.
fn redact_rebound_bridge_status(
    mut status: ReboundExternalBridgeStatus,
) -> ReboundExternalBridgeStatus {
    status.python_path = None;
    status
}

async fn probe_rebound_status(state: &AppState) -> ReboundExternalBridgeStatus {
    let managed_py = state
        .envs
        .managed_python_for_toolkit("rebound")
        .map(|(_, p)| p.to_string_lossy().into_owned());
    let isolate_managed = managed_py.is_some();
    tokio::task::spawn_blocking(move || {
        detect_local_rebound_bridge_with_python(managed_py.as_deref(), isolate_managed)
    })
    .await
    .unwrap_or_else(|_| ReboundExternalBridgeStatus {
        available: false,
        python_path: None,
        rebound_version: None,
        engine_mode: "Analytical Preview".to_string(),
        install_hint: "Analytical Preview active. Install HaloSight managed 'dyn' environment (or `pip install rebound`) to execute real upstream REBOUND.".to_string(),
        env_group: Some("dyn".to_string()),
    })
}

fn locate_rebound_worker_script() -> Result<PathBuf, String> {
    if let Ok(override_path) = std::env::var("CGS_UPSTREAM_REBOUND_WORKER") {
        let p = PathBuf::from(override_path);
        if p.is_file() {
            return Ok(p);
        }
    }
    for candidate in crate::api_helpers::script_candidates("upstream_rebound_worker.py") {
        if candidate.is_file() {
            return Ok(candidate);
        }
    }
    Err(
        "Could not locate scripts/upstream_rebound_worker.py; set CGS_UPSTREAM_REBOUND_WORKER"
            .to_string(),
    )
}

#[derive(Debug, Deserialize)]
struct UpstreamReboundWorkerOutput {
    rebound_version: String,
    times: Vec<f64>,
    rel_energy_error: Vec<f64>,
    rel_angmom_error: Vec<f64>,
    megno_series: Vec<f64>,
    megno_mean_series: Vec<f64>,
    bodies: Vec<BodyTrajectory>,
    diagnostics: ReboundDiagnostics,
    elapsed_ms: f64,
}

async fn run_upstream_rebound_worker(
    state: &AppState,
    prepared: &PreparedReboundRun,
) -> Result<ReboundToolkitResponse, (StatusCode, String)> {
    let script = locate_rebound_worker_script()
        .map_err(|msg| (StatusCode::INTERNAL_SERVER_ERROR, msg))?;

    let (python_exe, managed_group) = state
        .envs
        .toolkit_python("rebound", crate::resolve_python_executable);

    let worker_payload = serde_json::json!({
        "bodies": prepared.bodies,
        "integrator": prepared.integrator.rebound_name(),
        "t_end_code": prepared.t_end_code,
        "dt_code": prepared.dt_code,
        "time_scale": prepared.time_scale,
        "n_samples": prepared.n_samples,
        "softening": prepared.softening,
        "enable_megno": prepared.enable_megno,
        "tracked_body_index": prepared.tracked_body_index,
    });
    let payload_bytes = serde_json::to_vec(&worker_payload).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to serialize REBOUND worker payload: {e}"),
        )
    })?;

    let mut cmd = tokio::process::Command::new(&python_exe);
    cmd.arg("-I")
        .arg(&script)
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .kill_on_drop(true);
    crate::upstream_runner::configure_sanitized_python_env(&mut cmd);
    crate::envs::isolate_managed_python(&mut cmd, managed_group);
    crate::security::prepare_isolated_subprocess(&mut cmd);

    let mut child = cmd.spawn().map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to launch upstream REBOUND worker: {e}"),
        )
    })?;
    let mut pg_guard = crate::security::ChildProcessGroupGuard::new(child.id());

    let stdin_pipe = child.stdin.take();
    let stdout_pipe = child.stdout.take();
    let stderr_pipe = child.stderr.take();

    let io_fut = async {
        let write_fut = async {
            if let Some(mut stdin) = stdin_pipe {
                let _ = stdin.write_all(&payload_bytes).await;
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
    };

    let (status, out_buf, out_truncated, err_buf) =
        match tokio::time::timeout(REBOUND_WORKER_TIMEOUT, io_fut).await {
            Ok((Ok(status), out_buf, out_truncated, err_buf)) => {
                pg_guard.disarm();
                (status, out_buf, out_truncated, err_buf)
            }
            Ok((Err(e), _, _, _)) => {
                pg_guard.disarm();
                return Err((
                    StatusCode::INTERNAL_SERVER_ERROR,
                    format!("Upstream REBOUND worker I/O error: {e}"),
                ));
            }
            Err(_) => {
                pg_guard.kill_now();
                let _ = child.start_kill();
                let _ = tokio::time::timeout(Duration::from_millis(300), child.wait()).await;
                pg_guard.disarm();
                return Err((
                    StatusCode::GATEWAY_TIMEOUT,
                    format!(
                        "Upstream REBOUND worker timed out after {}s",
                        REBOUND_WORKER_TIMEOUT.as_secs()
                    ),
                ));
            }
        };

    if out_truncated || out_buf.len() > MAX_WORKER_STDOUT_BYTES {
        return Err((
            StatusCode::BAD_GATEWAY,
            "Upstream REBOUND worker output exceeded size limit".to_string(),
        ));
    }

    if !status.success() {
        let stderr = String::from_utf8_lossy(&err_buf).trim().to_string();
        let summary = if stderr.is_empty() {
            format!("Upstream REBOUND worker exited with status {}", status)
        } else {
            stderr.lines().last().unwrap_or(&stderr).to_string()
        };
        return Err((StatusCode::INTERNAL_SERVER_ERROR, summary));
    }

    let parsed: UpstreamReboundWorkerOutput = serde_json::from_slice(&out_buf).map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed to parse upstream REBOUND worker JSON: {e}"),
        )
    })?;

    let ver = if parsed.rebound_version.trim().is_empty() {
        "installed".to_string()
    } else {
        parsed.rebound_version.trim().to_string()
    };

    Ok(ReboundToolkitResponse {
        preset: prepared.preset,
        preset_label: prepared.preset_label.clone(),
        integrator: prepared.integrator,
        integrator_label: prepared.integrator_label.clone(),
        length_unit: prepared.length_unit.clone(),
        time_unit: prepared.time_unit.clone(),
        mass_unit: prepared.mass_unit.clone(),
        t_end: prepared.t_end,
        dt: prepared.effective_dt_phys,
        times: parsed.times,
        rel_energy_error: parsed.rel_energy_error,
        rel_angmom_error: parsed.rel_angmom_error,
        megno_series: parsed.megno_series,
        megno_mean_series: parsed.megno_mean_series,
        bodies: parsed.bodies,
        diagnostics: parsed.diagnostics,
        run_rebound_py: prepared.run_rebound_py.clone(),
        bibtex: REBOUND_BIBTEX.to_string(),
        presets: rebound_presets(),
        external_bridge: ReboundExternalBridgeStatus {
            available: true,
            python_path: None,
            rebound_version: Some(ver.clone()),
            engine_mode: format!("Upstream (rebound v{ver})"),
            install_hint: format!(
                "Executed with real upstream Python rebound v{ver} in managed 'dyn' environment."
            ),
            env_group: Some("dyn".to_string()),
        },
        elapsed_ms: parsed.elapsed_ms,
        execution_mode: "upstream".to_string(),
        tracked_body_index: prepared.tracked_body_index,
        warnings: prepared.warnings.clone(),
    })
}

/// Run the REBOUND Symplectic N-Body Dynamics Studio (`POST /api/toolkits/rebound/run`).
pub async fn rebound_toolkit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Result<Json<ReboundToolkitResponse>, (StatusCode, Json<serde_json::Value>)> {
    let req: ReboundToolkitRequest = serde_json::from_value(raw.clone()).map_err(|err| {
        (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": format!("Invalid REBOUND request payload: {err}") })),
        )
    })?;
    if let Err(msg) = validate_rebound_request(&req) {
        return Err((StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))));
    }

    let backend_pref = crate::toolkit_guard::backend_mode(&state, "rebound");
    let choice = crate::toolkit_guard::choose_engine_for("rebound", backend_pref, &raw);
    let strict_upstream = choice == crate::toolkit_guard::EngineChoice::RequireUpstream;
    let bridge_status = redact_rebound_bridge_status(probe_rebound_status(&state).await);
    // As for PHOEBE: the 2.5 s look-up times out on a cold node, so an installed env goes straight to the worker.
    let available = bridge_status.available || state.envs.managed_python_for_toolkit("rebound").is_some();

    let want_upstream = match choice {
        crate::toolkit_guard::EngineChoice::RequireUpstream => true,
        crate::toolkit_guard::EngineChoice::Preview => false,
        crate::toolkit_guard::EngineChoice::TryUpstream => available,
    };

    let mut fallback_warning: Option<String> = None;

    if want_upstream {
        if !available {
            return Err((
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": "Upstream Python 'rebound' is not installed in HaloSight's managed 'dyn' environment. Click 'Install Managed Env (dyn)' or switch to Analytical Preview."
                })),
            ));
        }
        let prepared = prepare_rebound_run(&req);
        match run_upstream_rebound_worker(&state, &prepared).await {
            Ok(resp) => return Ok(Json(resp)),
            Err((code, msg)) => {
                if strict_upstream {
                    return Err((code, Json(serde_json::json!({ "error": msg }))));
                }
                tracing::warn!(
                    "upstream rebound worker failed in auto mode, falling back to Analytical Preview: {msg}"
                );
                fallback_warning = Some(format!(
                    "Upstream REBOUND execution failed ({msg}); showing Analytical Preview instead."
                ));
            }
        }
    }

    let mut resp = tokio::task::spawn_blocking(move || run_rebound_toolkit(&req))
        .await
        .map_err(simulation_join_error)?;

    resp.execution_mode = "analytical_preview".to_string();
    let mut honest_bridge = bridge_status;
    honest_bridge.engine_mode = if honest_bridge.available {
        let ver = honest_bridge
            .rebound_version
            .as_deref()
            .filter(|v| !v.is_empty() && *v != "installed")
            .map(|v| format!(" v{v}"))
            .unwrap_or_default();
        format!("Analytical Preview (rebound{ver} ready)")
    } else {
        "Analytical Preview".to_string()
    };
    resp.external_bridge = honest_bridge;
    if let Some(w) = fallback_warning {
        resp.warnings.push(w);
    }

    Ok(Json(resp))
}

/// Report managed `dyn` / local Python `rebound` bridge status (`GET /api/toolkits/rebound/status`).
pub async fn rebound_toolkit_status_handler(
    State(state): State<AppState>,
) -> Json<ReboundExternalBridgeStatus> {
    let status = probe_rebound_status(&state).await;
    Json(redact_rebound_bridge_status(status))
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    #[tokio::test]
    async fn test_rebound_toolkit_status_endpoint() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/rebound/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert!(json["available"].is_boolean());
        assert!(json["python_path"].is_null());
        assert!(json["engine_mode"].is_string());
        assert!(json["install_hint"].is_string());
        assert_eq!(json["env_group"], "dyn");
    }

    #[tokio::test]
    async fn test_rebound_toolkit_run_endpoint_whfast_and_kozai() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let body = serde_json::json!({
            "preset": "kozai_lidov_triple",
            "integrator": "whfast",
            "t_end": 120.0,
            "dt": 0.025,
            "n_samples": 96,
            "perturber_inclination_deg": 72.0,
            "perturber_eccentricity": 0.2,
            "mass_ratio_scale": 1.0,
            "enable_megno": true
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rebound/run")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["preset"], "kozai_lidov_triple");
        assert_eq!(json["integrator"], "whfast");
        assert!(json["bodies"].as_array().unwrap().len() >= 3);
        assert!(json["diagnostics"]["max_rel_energy_error"].as_f64().unwrap() < 1.0e-3);
        assert!(json["run_rebound_py"].as_str().unwrap().contains("import rebound"));
        assert!(json["bibtex"].as_str().unwrap().contains("Rein2012"));
        assert!(json["execution_mode"].is_string());
        assert!(json["warnings"].is_array());
    }

    #[tokio::test]
    async fn test_rebound_toolkit_run_custom_bodies_and_coarsening_warning() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let body = serde_json::json!({
            "preset": "exoplanet_resonant",
            "integrator": "whfast",
            "engine_mode": "preview",
            "t_end": 5000.0,
            "dt": 0.001,
            "n_samples": 64,
            "tracked_body_index": 2,
            "custom_bodies": [
                { "name": "Star A", "mass": 1.0, "x": 0.0, "y": 0.0, "z": 0.0, "vx": 0.0, "vy": 0.0, "vz": 0.0 },
                { "name": "Planet 1", "mass": 1.0e-3, "a": 1.0, "e": 0.05, "inc_deg": 1.0 },
                { "name": "Planet 2", "mass": 5.0e-4, "a": 2.2, "e": 0.08, "inc_deg": 3.0 }
            ]
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rebound/run")
                    .header("content-type", "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(json["preset_label"], "Custom N-Body System");
        assert_eq!(json["execution_mode"], "analytical_preview");
        assert_eq!(json["tracked_body_index"], 2);
        assert_eq!(json["diagnostics"]["tracked_body_name"], "Planet 2");
        assert_eq!(json["bodies"].as_array().unwrap().len(), 3);
        let warnings = json["warnings"].as_array().unwrap();
        assert!(
            warnings
                .iter()
                .any(|w| w.as_str().unwrap_or("").contains("coarsened effective dt")),
            "Expected timestep coarsening warning, got {warnings:?}"
        );
    }

    #[tokio::test]
    async fn test_rebound_toolkit_rejects_invalid_custom_bodies_and_engine_mode() {
        let app = build_router(AppState::new(std::env::temp_dir(), std::env::temp_dir()));
        let bad_bodies = serde_json::json!({
            "t_end": 10.0,
            "dt": 0.01,
            "n_samples": 40,
            "custom_bodies": [
                { "name": "Lonely Star", "mass": 1.0, "x": 0.0, "y": 0.0, "z": 0.0, "vx": 0.0, "vy": 0.0, "vz": 0.0 }
            ]
        });
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rebound/run")
                    .header("content-type", "application/json")
                    .body(Body::from(bad_bodies.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        let bad_mode = serde_json::json!({
            "t_end": 10.0,
            "dt": 0.01,
            "n_samples": 40,
            "engine_mode": "bogus_engine"
        });
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/rebound/run")
                    .header("content-type", "application/json")
                    .body(Body::from(bad_mode.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_simulation_join_error_maps_to_http_500() {
        let err = tokio::task::spawn_blocking(|| -> () {
            panic!("synthetic solver panic");
        })
        .await
        .unwrap_err();
        let (status, axum::Json(payload)) = super::simulation_join_error(err);
        assert_eq!(status, StatusCode::INTERNAL_SERVER_ERROR);
        assert!(payload["error"]
            .as_str()
            .unwrap()
            .contains("REBOUND simulation task failed"));
    }
}
