//! Axum HTTP handlers for the SWIFT / swiftsimio Cosmological SPH Analysis Studio:
//! - `GET /api/toolkits/swift/status`: Dual-Engine local bridge probe reporting
//!   native Rust readiness and optional local `swiftsimio` / `velociraptor` / `unyt`
//!   availability in the managed `cgm` env or active Python interpreter (cached 60s
//!   per interpreter/env key, `?refresh=true` bypass, timeout <= 2.5s, never exposing host paths).
//! - `POST /api/toolkits/swift/run`: Honors `/api/backends/mode` (`upstream` | `preview` | `auto`),
//!   runs the native Rust cosmological SPH model (halo baryon fraction f_b(<R500c),
//!   GSMF, cosmic SFRD(z), SPHENIX gas-phase diagram), and generates sanitized
//!   `run_swiftsimio.py`, `swift_params.yml`, and BibTeX exports.

use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{
    backends_api::BackendExecutionMode, resolve_python_executable, security, upstream_runner,
    AppState,
};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::swift_toolkit::{
    detect_swift_bridge_status_for_python, run_swift_toolkit, SwiftToolkitRequest,
    SwiftToolkitResult,
};
use std::path::PathBuf;

const ALLOWED_SWIFT_SNAPSHOT_EXTENSIONS: &[&str] = &[".hdf5", ".h5"];

fn is_valid_upload_segment(seg: &str) -> bool {
    !seg.is_empty()
        && seg != "."
        && seg != ".."
        && !seg.contains('/')
        && !seg.contains('\\')
        && !seg.contains('\0')
        && !seg.starts_with('-')
        && seg
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
}

fn has_swift_hdf5_ext(path: &std::path::Path) -> bool {
    let lower = path
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    ALLOWED_SWIFT_SNAPSHOT_EXTENSIONS
        .iter()
        .any(|ext| lower.ends_with(ext))
}

fn resolve_confined_swift_snapshot(
    state: &AppState,
    raw: &serde_json::Value,
) -> Result<Option<PathBuf>, String> {
    if let Some(uref) = raw
        .get("upload_ref")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        let rest = uref
            .strip_prefix("upload://swift/")
            .ok_or_else(|| "Invalid upload_ref prefix for swift.".to_string())?;
        let (upload_id, filename) = rest
            .split_once('/')
            .ok_or_else(|| "Invalid upload_ref format.".to_string())?;
        if !is_valid_upload_segment(upload_id) || !is_valid_upload_segment(filename) {
            return Err("Invalid characters in upload_ref.".to_string());
        }
        let uploads_root = state.cache.root().join("toolkit_uploads").join("swift");
        let candidate = uploads_root.join(upload_id).join(filename);
        if !candidate.is_file() {
            return Err("Referenced uploaded SWIFT snapshot was not found.".to_string());
        }
        let canon_root = std::fs::canonicalize(&uploads_root)
            .map_err(|_| "Upload storage root unavailable.".to_string())?;
        let canon_file = std::fs::canonicalize(&candidate)
            .map_err(|_| "Referenced uploaded SWIFT snapshot is unreadable.".to_string())?;
        if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
            return Err("upload_ref escapes confined upload storage.".to_string());
        }
        if !has_swift_hdf5_ext(&canon_file) {
            return Err(format!(
                "'{filename}' must be a SWIFT HDF5 snapshot (.hdf5/.h5) for upstream swiftsimio execution"
            ));
        }
        return Ok(Some(canon_file));
    }

    let raw_path = match raw
        .get("snapshot_path")
        .or_else(|| raw.get("dataset_path"))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        Some(p) => p,
        None => return Ok(None),
    };

    let allowed_roots = upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canonical = security::validate_confined_local_path(raw_path, &allowed_roots, true)?;
    let label = security::sanitized_path_label(&canonical);
    if !canonical.is_file() {
        return Err(format!(
            "'{label}' must be a regular SWIFT HDF5 snapshot file for upstream swiftsimio execution"
        ));
    }
    if !has_swift_hdf5_ext(&canonical) {
        return Err(format!(
            "'{label}' must be a SWIFT HDF5 snapshot (.hdf5/.h5) for upstream swiftsimio execution"
        ));
    }
    Ok(Some(canonical))
}

fn build_swift_worker_payload(
    req: &SwiftToolkitRequest,
    snapshot_path: Option<&PathBuf>,
) -> serde_json::Value {
    let (file_path_val, filename_val) = match snapshot_path {
        Some(p) => (
            serde_json::json!(p.to_string_lossy()),
            serde_json::json!(p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("snapshot.hdf5")),
        ),
        None => (serde_json::Value::Null, serde_json::Value::Null),
    };
    serde_json::json!({
        "file_path": file_path_val,
        "filename": filename_val,
        "params": {
            "preset": req.preset.as_str(),
            "redshift": req.redshift,
            "log_m500c_msun": req.log_m500c_msun,
        },
    })
}

fn extract_swiftsimio_version(worker_out: &serde_json::Value) -> String {
    if let Some(ver) = worker_out
        .get("upstream_version")
        .or_else(|| {
            worker_out
                .get("result")
                .and_then(|r| r.get("upstream_version"))
        })
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ver.to_string();
    }
    if let Some(pkgs) = worker_out.get("packages").and_then(|v| v.as_array()) {
        for pkg in pkgs {
            if pkg.get("name").and_then(|v| v.as_str()) == Some("swiftsimio") {
                if let Some(ver) = pkg
                    .get("version")
                    .and_then(|v| v.as_str())
                    .map(str::trim)
                    .filter(|s| !s.is_empty())
                {
                    return ver.to_string();
                }
            }
        }
    }
    "installed".to_string()
}

fn swift_worker_error_reason(worker_out: &serde_json::Value) -> String {
    worker_out
        .get("warnings")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .or_else(|| worker_out.get("error").and_then(|v| v.as_str()))
        .unwrap_or("swiftsimio requires a confined SWIFT HDF5 snapshot (.hdf5/.h5) in the managed 'cgm' environment")
        .to_string()
}

fn attach_swift_preview_provenance(
    payload: &SwiftToolkitResult,
    fallback_reason: Option<&str>,
) -> Response {
    match serde_json::to_value(payload) {
        Ok(mut out_val) => {
            if let Some(obj) = out_val.as_object_mut() {
                obj.insert(
                    "engine_mode".to_string(),
                    serde_json::json!("analytical_preview"),
                );
                obj.insert(
                    "engine_used".to_string(),
                    serde_json::json!("Analytical Preview (cgs-core::swift_toolkit)"),
                );
                obj.insert(
                    "compiled_swift_binary_used".to_string(),
                    serde_json::json!(false),
                );
                if let Some(reason) = fallback_reason {
                    obj.insert(
                        "upstream_fallback_reason".to_string(),
                        serde_json::json!(reason),
                    );
                }
            }
            (StatusCode::OK, Json(out_val)).into_response()
        }
        Err(_) => (StatusCode::OK, Json(payload)).into_response(),
    }
}

fn attach_swift_upstream_provenance(
    payload: &SwiftToolkitResult,
    worker_out: &serde_json::Value,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let ver = extract_swiftsimio_version(worker_out);
    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
    obj.insert(
        "engine_used".to_string(),
        serde_json::json!(format!("upstream_swiftsimio ({ver})")),
    );
    obj.insert(
        "upstream_package".to_string(),
        serde_json::json!("swiftsimio"),
    );
    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
    obj.insert(
        "compiled_swift_binary_used".to_string(),
        serde_json::json!(false),
    );
    obj.insert(
        "provenance_note".to_string(),
        serde_json::json!(format!(
            "Executed real upstream swiftsimio {ver} HDF5 snapshot reader in managed 'cgm' environment; compiled SWIFT C/MPI hydro binary is external/user-installed only (not executed)."
        )),
    );
    obj.insert("upstream_result".to_string(), worker_out["result"].clone());
    if let Some(eg) = worker_out.get("env_group") {
        obj.insert("env_group".to_string(), eg.clone());
    }
    Some((StatusCode::OK, Json(out_val)).into_response())
}

#[derive(Debug, Default, serde::Deserialize)]
pub struct SwiftStatusQuery {
    pub refresh: Option<String>,
}

fn swift_probe_target(state: &AppState) -> (String, bool, String) {
    let (python, group) = state.envs.toolkit_python("swift", resolve_python_executable);
    let installed = state.envs.installed_envs();
    let isolate_managed = group.is_some();
    let cache_key = format!("{python}|{isolate_managed}|{installed:?}");
    (python, isolate_managed, cache_key)
}

/// `GET /api/toolkits/swift/status`
pub async fn swift_toolkit_status_handler(
    State(state): State<AppState>,
    Query(query): Query<SwiftStatusQuery>,
) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let (python, isolate_managed, cache_key) = swift_probe_target(&state);
    match tokio::task::spawn_blocking(move || {
        detect_swift_bridge_status_for_python(
            Some((python.as_str(), isolate_managed)),
            Some(cache_key.as_str()),
            force_refresh,
        )
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SWIFT bridge probe failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/toolkits/swift/run`
pub async fn swift_toolkit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "swift request body must be a JSON object" })),
        )
            .into_response();
    }

    let confined_snapshot = match resolve_confined_swift_snapshot(&state, &raw) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let mode = match state.backends.mode_for("swift") {
        BackendExecutionMode::Auto => state.backends.mode_for("swiftsimio"),
        other => other,
    };

    let want_upstream = prefer_upstream_from_request(mode, &raw)
        || (confined_snapshot.is_some() && mode != BackendExecutionMode::Preview);

    let req = match serde_json::from_value::<SwiftToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid SWIFT request payload: {e}") })),
            )
                .into_response();
        }
    };

    if mode == BackendExecutionMode::Upstream {
        let (python, isolate_managed, cache_key) = swift_probe_target(&state);
        let probe = tokio::task::spawn_blocking(move || {
            detect_swift_bridge_status_for_python(
                Some((python.as_str(), isolate_managed)),
                Some(cache_key.as_str()),
                false,
            )
        })
        .await;
        match probe {
            Ok(status) if !status.external_bridge_ready => {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for swift is set to 'upstream', but swiftsimio is not installed in the managed 'cgm' environment. Install the 'cgm' environment or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("SWIFT bridge probe failed: {e}") })),
                )
                    .into_response();
            }
            Ok(_) => {}
        }
    }

    let req_for_worker = req.clone();
    let payload = match tokio::task::spawn_blocking(move || -> Result<SwiftToolkitResult, String> {
        run_swift_toolkit(&req)
    })
    .await
    {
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
                Json(serde_json::json!({ "error": format!("SWIFT toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if want_upstream {
        let worker_payload =
            build_swift_worker_payload(&req_for_worker, confined_snapshot.as_ref());
        let (status, worker_out) = run_managed_python_worker_value(
            &state,
            "swift",
            "upstream_mcmc_sim_worker.py",
            &["--mode", "run", "--toolkit", "swift"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Some(resp) = attach_swift_upstream_provenance(&payload, &worker_out) {
                return resp;
            }
        } else {
            let reason = swift_worker_error_reason(&worker_out);
            if mode == BackendExecutionMode::Upstream && confined_snapshot.is_some() {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": format!("Upstream swiftsimio execution did not succeed in 'upstream' mode: {reason}"),
                        "engine_mode": "analytical_preview",
                        "compiled_swift_binary_used": false,
                    })),
                )
                    .into_response();
            }
            return attach_swift_preview_provenance(&payload, Some(&reason));
        }
    }

    attach_swift_preview_provenance(&payload, None)
}

/// `POST /api/toolkits/swift/upstream` — Execute the real `uv`-managed `swiftsimio`
/// HDF5 snapshot reader (`cgm` env) on a confined `.hdf5`/`.h5` SWIFT snapshot.
pub async fn swift_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "error": "swift upstream request body must be a JSON object"
            })),
        )
            .into_response();
    }

    let confined_snapshot = match resolve_confined_swift_snapshot(&state, &raw) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let req = match serde_json::from_value::<SwiftToolkitRequest>(raw) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": format!("Invalid SWIFT request payload: {e}")
                })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let payload = match tokio::task::spawn_blocking(move || -> Result<SwiftToolkitResult, String> {
        run_swift_toolkit(&req)
    })
    .await
    {
        Ok(Ok(payload)) => payload,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": msg
                })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": format!("SWIFT toolkit worker failed: {e}")
                })),
            )
                .into_response();
        }
    };

    let worker_payload = build_swift_worker_payload(&req_for_worker, confined_snapshot.as_ref());
    let (status, worker_out) = run_managed_python_worker_value(
        &state,
        "swift",
        "upstream_mcmc_sim_worker.py",
        &["--mode", "run", "--toolkit", "swift"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
    {
        if let Some(resp) = attach_swift_upstream_provenance(&payload, &worker_out) {
            return resp;
        }
    }

    let reason = swift_worker_error_reason(&worker_out);
    let code = if confined_snapshot.is_none() {
        StatusCode::BAD_REQUEST
    } else {
        StatusCode::SERVICE_UNAVAILABLE
    };
    (
        code,
        Json(serde_json::json!({
            "ok": false,
            "error": format!("Upstream swiftsimio execution unavailable: {reason}"),
            "engine_mode": "analytical_preview",
            "upstream_available": worker_out.get("upstream_available").and_then(|v| v.as_bool()).unwrap_or(false),
            "compiled_swift_binary_used": false,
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
    async fn api_toolkits_swift_run_and_status_work_end_to_end() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-toolkit-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Valid FLAMINGO Jet AGN run
        let body_json = serde_json::json!({
            "preset": "flamingo_jet_fgas_m8",
            "redshift": 0.25,
            "log_m500c_msun": 14.5,
            "box_size_cmpc": 1000.0,
            "log_mgas_msun": 9.03,
            "agn_mode": "kinetic_jet",
            "agn_delta_t_log10": 8.30,
            "agn_feedback_scale": 1.85,
            "sn_feedback_scale": 1.0,
            "snapshot_id": "flamingo_jet_0077; rm -rf /",
            "catalog_id": "soap_0077\nevil: 1"
        });

        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(body_json.to_string()))
            .unwrap();

        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset"], "flamingo_jet_fgas_m8");
        assert_eq!(val["agn_mode"], "kinetic_jet");
        assert!(val["kpi"]["r500c_kpc"].as_f64().unwrap() > 500.0);
        assert!(val["baryon_fraction_curve"].as_array().unwrap().len() >= 40);
        assert!(val["gsmf"].as_array().unwrap().len() >= 40);
        assert!(val["sfrd_history"].as_array().unwrap().len() >= 40);
        let py = val["run_swiftsimio_py"].as_str().unwrap();
        assert!(py.contains("import swiftsimio as sw"));
        assert!(!py.contains("rm -rf"));
        let yml = val["swift_params_yml"].as_str().unwrap();
        assert!(yml.contains("SWIFTBlackHoles:"));
        assert!(!yml.contains("evil:"));
        assert!(val["bibtex"].as_str().unwrap().contains("Schaller2024SWIFT"));

        // 2. Out-of-bounds parameter returns 400 BAD_REQUEST
        let bad_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/swift/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "redshift": 25.0
                })
                .to_string(),
            ))
            .unwrap();
        let bad_resp = app.clone().oneshot(bad_req).await.unwrap();
        assert_eq!(bad_resp.status(), StatusCode::BAD_REQUEST);

        // 3. GET /api/toolkits/swift/status returns safe, path-free bridge status
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/swift/status")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_text = String::from_utf8(status_bytes.to_vec()).unwrap();
        let status_val: serde_json::Value = serde_json::from_str(&status_text).unwrap();
        assert_eq!(status_val["native_available"], true);
        assert_eq!(status_val["install_command"], "pip install swiftsimio");
        assert!(!status_text.contains("python_executable"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_swift_status_uses_managed_cgm_env_refresh_and_backend_mode() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return; // CGS_PYTHON overrides managed env routing by design
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-cgm-env-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "abcdef0123456789-9876543210fedcba";
        let venv_bin = envs_root
            .join("envs")
            .join("cgm")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"swiftsimio\":\"12.4.0\",\"velociraptor\":null,\"unyt\":\"3.2.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cgm").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Status endpoint resolves managed `cgm` interpreter and reports detected versions
        let status_req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/swift/status?refresh=true")
            .body(Body::empty())
            .unwrap();
        let status_resp = app.clone().oneshot(status_req).await.unwrap();
        assert_eq!(status_resp.status(), StatusCode::OK);
        let status_bytes = status_resp.into_body().collect().await.unwrap().to_bytes();
        let status_val: serde_json::Value = serde_json::from_slice(&status_bytes).unwrap();
        assert_eq!(status_val["swiftsimio_available"], true);
        assert_eq!(status_val["swiftsimio_version"], "12.4.0");
        assert_eq!(status_val["unyt_available"], true);
        assert_eq!(status_val["unyt_version"], "3.2.0");
        assert_eq!(status_val["external_bridge_ready"], true);
        assert_eq!(status_val["install_command"], "pip install swiftsimio");
        assert!(status_val.get("python_executable").is_none());

        // 2. Replace script output without changing `current` hash -> cached until ?refresh=true
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"swiftsimio\":null,\"velociraptor\":null,\"unyt\":null}'\n",
        )
        .unwrap();
        let cached_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/swift/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let cached_val: serde_json::Value = serde_json::from_slice(
            &cached_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(cached_val["swiftsimio_available"], true);

        let refreshed_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/toolkits/swift/status?refresh=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        let refreshed_val: serde_json::Value = serde_json::from_slice(
            &refreshed_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(refreshed_val["swiftsimio_available"], false);
        assert_eq!(refreshed_val["external_bridge_ready"], false);

        // 3. When `cgm` lacks swiftsimio and mode is forced to `upstream`, /run returns 503
        let mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "swift", "mode": "upstream" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_resp.status(), StatusCode::OK);

        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/swift/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // 4. Switching mode to `preview` allows native Rust Analytical Preview to succeed
        let preview_mode_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "swift", "mode": "preview" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_mode_resp.status(), StatusCode::OK);

        let preview_run_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/swift/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(preview_run_resp.status(), StatusCode::OK);
        let preview_val: serde_json::Value = serde_json::from_slice(
            &preview_run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(preview_val["engine_mode"], "analytical_preview");
        assert!(preview_val["kpi"]["n_gas_particles_r500c"].as_f64().unwrap() > 0.0);
        assert!(preview_val["kpi"]["box_volume_cmpc3"].as_f64().unwrap() > 0.0);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn api_toolkits_swift_run_and_upstream_dispatch_swiftsimio_on_confined_hdf5() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-upstream-mock-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "5555555566666666-7777777788888888";
        let venv_bin = envs_root
            .join("envs")
            .join("cgm")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            r#"#!/bin/sh
cat <<'EOF'
{"engine_mode":"upstream","upstream_available":true,"upstream_version":"12.4.0","env_group":"cgm","packages":[{"name":"swiftsimio","installed":true,"version":"12.4.0"}],"warnings":[],"result":{"engine":"swiftsimio","upstream_version":"12.4.0","input_source":"uploaded_hdf5","filename":"snap_0001.hdf5","n_gas":8,"n_dark_matter":0,"n_stars":0,"n_black_holes":0}}
EOF
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("cgm").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let snap_path = tmp.join("snap_0001.hdf5");
        std::fs::write(&snap_path, b"\x89HDF\r\n\x1a\n").unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Path traversal rejected on both /run and /upstream
        for uri in ["/api/toolkits/swift/run", "/api/toolkits/swift/upstream"] {
            let bad = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "snapshot_path": "/etc/passwd" }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad.status(), StatusCode::BAD_REQUEST, "uri={uri}");
        }

        // 2. Confined HDF5 snapshot dispatches to swiftsimio on both /run and /upstream
        for (uri, body) in [
            (
                "/api/toolkits/swift/run",
                serde_json::json!({
                    "preset": "flamingo_l1_m8",
                    "prefer_upstream": true,
                    "snapshot_path": snap_path.to_string_lossy()
                }),
            ),
            (
                "/api/toolkits/swift/upstream",
                serde_json::json!({
                    "preset": "flamingo_l1_m8",
                    "snapshot_path": snap_path.to_string_lossy()
                }),
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "uri={uri}");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(val["engine_mode"], "upstream", "uri={uri}");
            assert_eq!(
                val["engine_used"], "upstream_swiftsimio (12.4.0)",
                "uri={uri}"
            );
            assert_eq!(val["upstream_package"], "swiftsimio", "uri={uri}");
            assert_eq!(val["upstream_version"], "12.4.0", "uri={uri}");
            assert_eq!(val["compiled_swift_binary_used"], false, "uri={uri}");
            assert_eq!(val["upstream_result"]["n_gas"], 8, "uri={uri}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn api_toolkits_swift_upstream_confines_upload_ref_and_dataset_path() {
        let tmp = crate::test_temp::unique_test_dir("swift-upload-confine");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        for bad in [
            serde_json::json!({ "upload_ref": "upload://swift/../secret/snap.hdf5" }),
            serde_json::json!({ "upload_ref": "upload://other/123/snap.hdf5" }),
            serde_json::json!({ "upload_ref": "upload://swift/-bad/snap.hdf5" }),
            serde_json::json!({ "dataset_path": "-evil.hdf5" }),
            serde_json::json!({ "dataset_path": "/etc/hosts" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/swift/upstream")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for invalid swift upstream payload {bad}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn swift_rejects_directory_and_symlink_escape_snapshot_path() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs_swift_sec_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let fake_dir = tmp.join("not_a_file.hdf5");
        std::fs::create_dir_all(&fake_dir).unwrap();

        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Directory with .hdf5 suffix must be rejected with 400
        for uri in ["/api/toolkits/swift/run", "/api/toolkits/swift/upstream"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "snapshot_path": fake_dir.to_string_lossy() })
                                .to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
        }

        #[cfg(unix)]
        {
            let escape_link = tmp.join("escape.hdf5");
            std::os::unix::fs::symlink("/etc/passwd", &escape_link).unwrap();
            for uri in ["/api/toolkits/swift/run", "/api/toolkits/swift/upstream"] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                serde_json::json!({ "snapshot_path": escape_link.to_string_lossy() })
                                    .to_string(),
                            ))
                            .unwrap(),
                    )
                    .await
                    .unwrap();
                assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
            }
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
