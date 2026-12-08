//! Dual-Engine server API handlers for the RAMSES / Pymses AMR Octree Hydrodynamics Studio.
//!
//! - `POST /api/toolkits/ramses/run`: strictly validates JSON object payloads, preserves explicit
//!   `preset: null`, rejects unknown non-empty presets and non-object JSON with `400 Bad Request`,
//!   and runs the native Rust AMR solver on a blocking thread (`500` on JoinError).
//! - `GET  /api/toolkits/ramses/status`: returns cached (`60s` TTL), bounded-timeout (`<= 2.5s`),
//!   path-free local bridge status for `ramses`, `pymses`, and `yt`.

use crate::api_helpers::{bad_request, internal_error};
use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::ramses_toolkit::{
    probe_local_ramses_bridge_for_python, run_ramses_toolkit, RamsesPreset, RamsesToolkitRequest,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct RamsesStatusQuery {
    pub refresh: Option<String>,
}

#[derive(Debug, Default, Deserialize)]
#[serde(default)]
struct RamsesPatchFields {
    run_name: Option<String>,
    cosmo_enabled: Option<bool>,
    box_len_mpc_h: Option<f64>,
    redshift: Option<f64>,
    levelmin: Option<u32>,
    levelmax: Option<u32>,
    m_refine: Option<f64>,
    jeans_ncells: Option<u32>,
    t_floor_k: Option<f64>,
    gamma_poly: Option<f64>,
    n_star_cm3: Option<f64>,
    mach_number: Option<f64>,
    virial_alpha: Option<f64>,
    b_turb: Option<f64>,
    plasma_beta: Option<f64>,
    eps_star_base: Option<f64>,
    rt_enabled: Option<bool>,
    mhd_enabled: Option<bool>,
    upload_ref: Option<String>,
    dataset_path: Option<String>,
}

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

fn is_supported_ramses_local_target(path: &Path) -> bool {
    let Some(name) = path.file_name().and_then(|s| s.to_str()) else {
        return false;
    };
    let lower = name.to_ascii_lowercase();
    if path.is_dir() {
        return lower.starts_with("output_")
            && lower[7..].chars().all(|c| c.is_ascii_digit())
            && !lower[7..].is_empty();
    }
    if path.is_file() {
        let is_info = lower.starts_with("info_")
            && lower.ends_with(".txt")
            && lower.len() > 9
            && lower[5..lower.len() - 4].chars().all(|c| c.is_ascii_digit());
        return is_info || lower.ends_with(".hdf5") || lower.ends_with(".h5");
    }
    false
}

fn resolve_ramses_dataset_path(
    state: &AppState,
    upload_ref: Option<&str>,
    dataset_path: Option<&str>,
) -> Result<Option<(PathBuf, String)>, String> {
    if let Some(uref) = upload_ref.map(str::trim).filter(|s| !s.is_empty()) {
        return resolve_ramses_upload_path(state.cache.root(), uref).map(Some);
    }
    let Some(raw_path) = dataset_path.map(str::trim).filter(|s| !s.is_empty()) else {
        return Ok(None);
    };
    let roots = crate::upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canon = crate::security::validate_confined_local_path(raw_path, &roots, true)?;
    if !is_supported_ramses_local_target(&canon) {
        let label = crate::security::sanitized_path_label(&canon);
        return Err(format!(
            "'{label}' must be a RAMSES output_XXXXX directory, info_XXXXX.txt file, or HDF5 AMR dataset (.hdf5/.h5)."
        ));
    }
    // Confine all child/sibling members of multi-file RAMSES outputs (output_XXXXX/ or info_XXXXX.txt)
    // so symlinks inside the dataset directory cannot escape allowed roots when osyris/yt reads them.
    crate::security::confine_amr_targets(&canon, &roots)?;
    let fname = canon
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("output_00001")
        .to_string();
    Ok(Some((canon, fname)))
}

fn resolve_ramses_upload_path(
    cache_root: &Path,
    upload_ref: &str,
) -> Result<(PathBuf, String), String> {
    let trimmed = upload_ref.trim();
    let rest = trimmed
        .strip_prefix("upload://ramses/")
        .ok_or_else(|| "Invalid upload_ref prefix for ramses.".to_string())?;
    let (upload_id, filename) = rest
        .split_once('/')
        .ok_or_else(|| "Invalid upload_ref format.".to_string())?;
    if !is_valid_upload_segment(upload_id) || !is_valid_upload_segment(filename) {
        return Err("Invalid characters in upload_ref.".to_string());
    }
    let uploads_root = cache_root.join("toolkit_uploads").join("ramses");
    let candidate = uploads_root.join(upload_id).join(filename);
    if !candidate.is_file() {
        return Err("Referenced uploaded dataset was not found.".to_string());
    }
    let canon_root = std::fs::canonicalize(&uploads_root)
        .map_err(|_| "Upload storage root unavailable.".to_string())?;
    let canon_file = std::fs::canonicalize(&candidate)
        .map_err(|_| "Referenced uploaded dataset is unreadable.".to_string())?;
    if !canon_file.starts_with(&canon_root) {
        return Err("upload_ref escapes confined upload storage.".to_string());
    }
    Ok((canon_file, filename.to_string()))
}

/// Handler for `GET /api/toolkits/ramses/status[?refresh=1]`.
pub async fn ramses_toolkit_status_handler(
    State(state): State<AppState>,
    Query(query): Query<RamsesStatusQuery>,
) -> Response {
    let refresh = query
        .refresh
        .as_deref()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let (py_bin, managed_group) = state
        .envs
        .toolkit_python("ramses", crate::backends_api::resolve_python_executable);
    let isolate_managed = managed_group.is_some();
    match tokio::task::spawn_blocking(move || {
        probe_local_ramses_bridge_for_python(Some(&py_bin), isolate_managed, refresh)
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(_) => internal_error("RAMSES bridge probe worker panicked or was cancelled."),
    }
}

/// Handler for `POST /api/toolkits/ramses/run`.
pub async fn ramses_toolkit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Response {
    let Some(obj) = raw.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    let backend_pref = match state.backends.mode_for("ramses") {
        BackendExecutionMode::Auto => state.backends.mode_for("osyris"),
        other => other,
    };
    let explicit_upstream = prefer_upstream_from_request(backend_pref, &raw);

    // Resolve preset semantics:
    // - Explicit `"preset": null` -> start from default numeric baseline with `preset = None`.
    // - Explicit `"preset": "<non-empty>"` -> validate preset (400 if unknown) and seed from it.
    // - Omitted `"preset"` or empty string -> default to `CosmoZoomCgm`.
    let mut req: RamsesToolkitRequest = match obj.get("preset") {
        Some(Value::Null) => {
            let mut base = RamsesPreset::CosmoZoomCgm.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(s)) => {
            let trimmed = s.trim();
            if trimmed.is_empty() {
                RamsesPreset::CosmoZoomCgm.default_request()
            } else {
                match RamsesPreset::from_name(trimmed) {
                    Some(p) => p.default_request(),
                    None => {
                        return bad_request(format!("Unknown RAMSES preset '{trimmed}'."));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
        None => RamsesPreset::CosmoZoomCgm.default_request(),
    };

    let patch: RamsesPatchFields = match serde_json::from_value(raw) {
        Ok(p) => p,
        Err(err) => return bad_request(format!("Invalid RAMSES request field: {err}")),
    };

    if let Some(v) = patch.run_name {
        req.run_name = v;
    }
    if let Some(v) = patch.cosmo_enabled {
        req.cosmo_enabled = Some(v);
    }
    if let Some(v) = patch.box_len_mpc_h {
        req.box_len_mpc_h = v;
    }
    if let Some(v) = patch.redshift {
        req.redshift = v;
    }
    if let Some(v) = patch.levelmin {
        req.levelmin = v;
    }
    if let Some(v) = patch.levelmax {
        req.levelmax = v;
    }
    if let Some(v) = patch.m_refine {
        req.m_refine = v;
    }
    if let Some(v) = patch.jeans_ncells {
        req.jeans_ncells = v;
    }
    if let Some(v) = patch.t_floor_k {
        req.t_floor_k = v;
    }
    if let Some(v) = patch.gamma_poly {
        req.gamma_poly = v;
    }
    if let Some(v) = patch.n_star_cm3 {
        req.n_star_cm3 = v;
    }
    if let Some(v) = patch.mach_number {
        req.mach_number = v;
    }
    if let Some(v) = patch.virial_alpha {
        req.virial_alpha = v;
    }
    if let Some(v) = patch.b_turb {
        req.b_turb = v;
    }
    if let Some(v) = patch.plasma_beta {
        req.plasma_beta = v;
    }
    if let Some(v) = patch.eps_star_base {
        req.eps_star_base = v;
    }
    if let Some(v) = patch.rt_enabled {
        req.rt_enabled = v;
    }
    if let Some(v) = patch.mhd_enabled {
        req.mhd_enabled = v;
    }

    let upload_resolved = match resolve_ramses_dataset_path(
        &state,
        patch.upload_ref.as_deref(),
        patch.dataset_path.as_deref(),
    ) {
        Ok(pair) => pair,
        Err(msg) => return bad_request(msg),
    };
    let want_upstream = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => explicit_upstream || upload_resolved.is_some(),
    };

    let resp = match tokio::task::spawn_blocking(move || run_ramses_toolkit(&req)).await {
        Ok(Ok(r)) => r,
        Ok(Err(err)) => return bad_request(err),
        Err(_) => return internal_error("RAMSES AMR solver worker panicked or was cancelled."),
    };

    let mut out_val = match serde_json::to_value(&resp) {
        Ok(v) => v,
        Err(err) => return internal_error(format!("Failed to serialize RAMSES response: {err}")),
    };
    if let Some(out_obj) = out_val.as_object_mut() {
        out_obj.insert("engine_mode".to_string(), json!("analytical_preview"));
        out_obj.insert("engine_used".to_string(), json!("builtin_rust"));
        out_obj.insert("upstream_executed".to_string(), json!(false));
        out_obj.insert("compiled_ramses_binary_used".to_string(), json!(false));
        out_obj.insert(
            "env_group".to_string(),
            json!(crate::envs::group_for_toolkit("ramses")),
        );
        out_obj.insert(
            "provenance_note".to_string(),
            json!("Analytical Preview (native Rust RAMSES AMR octree model; compiled RAMSES Fortran binary not executed)."),
        );
    }

    if want_upstream {
        let (fpath, fname) = match &upload_resolved {
            Some((p, n)) => (Some(p.to_string_lossy().into_owned()), Some(n.as_str())),
            None => (None, None),
        };
        let worker_payload = json!({
            "file_path": fpath,
            "filename": fname,
            "params": {},
        });
        let (status, worker_val) = run_managed_python_worker_value(
            &state,
            "ramses",
            "upstream_mcmc_sim_worker.py",
            &["--mode", "run", "--toolkit", "ramses"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream")
        {
            if let Some(res_obj) = worker_val.get("result").and_then(Value::as_object) {
                let pkg = res_obj
                    .get("engine_package")
                    .and_then(Value::as_str)
                    .unwrap_or("osyris");
                let ver = res_obj
                    .get("version")
                    .and_then(Value::as_str)
                    .or_else(|| worker_val.get("upstream_version").and_then(Value::as_str))
                    .unwrap_or("installed")
                    .to_string();
                if let Some(out_obj) = out_val.as_object_mut() {
                    out_obj.insert("engine_mode".to_string(), json!("upstream"));
                    out_obj.insert(
                        "engine_used".to_string(),
                        json!(format!("upstream_{pkg} ({ver})")),
                    );
                    out_obj.insert("upstream_executed".to_string(), json!(true));
                    out_obj.insert("compiled_ramses_binary_used".to_string(), json!(false));
                    out_obj.insert("upstream_version".to_string(), json!(ver));
                    out_obj.insert(
                        "provenance_note".to_string(),
                        json!(format!("Executed real upstream Python {pkg} ({ver}) AMR reader in managed 'cgm' environment; compiled RAMSES Fortran binary is external/user-installed only (not executed).")),
                    );
                    out_obj.insert("upstream_result".to_string(), Value::Object(res_obj.clone()));
                }
            }
        } else if backend_pref == BackendExecutionMode::Upstream {
            let reason = worker_val
                .get("warnings")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .or_else(|| worker_val.get("error").and_then(Value::as_str))
                .unwrap_or(
                    "Backend execution mode for ramses is set to 'upstream', but osyris/yt is unavailable or requires an uploaded/confined RAMSES/AMR dataset.",
                );
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error": reason,
                    "engine_mode": "analytical_preview",
                    "compiled_ramses_binary_used": false,
                })),
            )
                .into_response();
        } else if let Some(warns) = worker_val.get("warnings").and_then(Value::as_array) {
            if let Some(out_obj) = out_val.as_object_mut() {
                out_obj.insert("upstream_warnings".to_string(), Value::Array(warns.clone()));
            }
        }
    }

    (StatusCode::OK, Json(out_val)).into_response()
}

/// Handler for `POST /api/toolkits/ramses/upstream` — Direct real upstream `osyris` / `yt`
/// reader execution on a confined `output_XXXXX` directory, `info_XXXXX.txt`, or HDF5 AMR file.
pub async fn ramses_toolkit_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<Value>,
) -> Response {
    let Some(obj) = raw.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let upload_ref = obj.get("upload_ref").and_then(Value::as_str);
    let dataset_path = obj.get("dataset_path").and_then(Value::as_str);
    let resolved = match resolve_ramses_dataset_path(&state, upload_ref, dataset_path) {
        Ok(Some(pair)) => pair,
        Ok(None) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_ramses_binary_used": false,
                    "error": "Missing upload_ref or confined dataset_path for upstream RAMSES execution."
                })),
            )
                .into_response();
        }
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_ramses_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let worker_payload = json!({
        "file_path": resolved.0.to_string_lossy(),
        "filename": resolved.1,
        "params": {},
    });
    let (status, worker_val) = run_managed_python_worker_value(
        &state,
        "ramses",
        "upstream_mcmc_sim_worker.py",
        &["--mode", "run", "--toolkit", "ramses"],
        worker_payload,
    )
    .await;
    if status == StatusCode::OK
        && worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream")
    {
        if let Some(res_obj) = worker_val.get("result").and_then(Value::as_object) {
            let pkg = res_obj
                .get("engine_package")
                .and_then(Value::as_str)
                .unwrap_or("osyris");
            let ver = res_obj
                .get("version")
                .and_then(Value::as_str)
                .or_else(|| worker_val.get("upstream_version").and_then(Value::as_str))
                .unwrap_or("installed")
                .to_string();
            return (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "toolkit_id": "ramses",
                    "engine_mode": "upstream",
                    "engine_used": format!("upstream_{pkg} ({ver})"),
                    "upstream_executed": true,
                    "compiled_ramses_binary_used": false,
                    "upstream_version": ver,
                    "env_group": worker_val.get("env_group").cloned().unwrap_or_else(|| json!("cgm")),
                    "provenance_note": format!("Executed real upstream Python {pkg} ({ver}) AMR reader in managed 'cgm' environment; compiled RAMSES Fortran binary is external/user-installed only (not executed)."),
                    "upstream_result": Value::Object(res_obj.clone()),
                })),
            )
                .into_response();
        }
    }
    let reason = worker_val
        .get("warnings")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .or_else(|| worker_val.get("error").and_then(Value::as_str))
        .unwrap_or("osyris / yt upstream execution unavailable in managed 'cgm' environment.");
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({
            "ok": false,
            "engine_mode": "analytical_preview",
            "compiled_ramses_binary_used": false,
            "upstream_available": worker_val.get("upstream_available").and_then(Value::as_bool).unwrap_or(false),
            "error": format!("Upstream RAMSES execution unavailable: {reason}"),
        })),
    )
        .into_response()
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
        let tmp = crate::test_temp::unique_test_dir("ramses-api");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route("/api/toolkits/ramses/run", post(ramses_toolkit_run_handler))
            .route(
                "/api/toolkits/ramses/status",
                get(ramses_toolkit_status_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn ramses_status_endpoint_is_ok_and_path_free() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/ramses/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = String::from_utf8(bytes.to_vec()).unwrap();
        let v: Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["toolkit"], "ramses");
        assert_eq!(v["native_available"], true);
        assert!(!text.contains("/usr/"));
        assert!(!text.contains("sys.executable"));
    }

    #[tokio::test]
    async fn ramses_run_endpoint_handles_presets_and_explicit_null() {
        let app = test_router();
        // Default {}
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let v: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["preset_id"], "cosmo_zoom_cgm");
        assert!(v["octree_levels"].as_array().unwrap().len() >= 2);
        assert!(v["ramses_nml"].as_str().unwrap().contains("&AMR_PARAMS"));
        assert!(v["pymses_script"].as_str().unwrap().contains("pymses"));

        // Explicit preset: null must stay null
        let resp_null = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": null, "levelmin": 7, "levelmax": 14, "cosmo_enabled": false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_null.status(), StatusCode::OK);
        let bytes_null = resp_null.into_body().collect().await.unwrap().to_bytes();
        let v_null: Value = serde_json::from_slice(&bytes_null).unwrap();
        assert!(v_null["preset_id"].is_null());
        assert_eq!(v_null["cosmo_enabled"], false);
        assert!(v_null["ramses_nml"].as_str().unwrap().contains("cosmo=.false."));
        assert_eq!(v_null["levelmin"], 7);
        assert_eq!(v_null["levelmax"], 14);

        // Isolated preset must emit cosmo=.false. and exact 100 pc physical box
        let resp_gmc = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "gmc_turbulent_collapse"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_gmc.status(), StatusCode::OK);
        let bytes_gmc = resp_gmc.into_body().collect().await.unwrap().to_bytes();
        let v_gmc: Value = serde_json::from_slice(&bytes_gmc).unwrap();
        assert_eq!(v_gmc["cosmo_enabled"], false);
        assert!(v_gmc["ramses_nml"].as_str().unwrap().contains("cosmo=.false."));
        assert!(!v_gmc["ramses_nml"].as_str().unwrap().contains("filetype='grafic'"));
        assert!((v_gmc["summary"]["box_len_phys_kpc"].as_f64().unwrap() - 0.1).abs() < 1e-12);
    }

    #[tokio::test]
    async fn ramses_run_endpoint_rejects_bad_preset_and_non_object_json() {
        let app = test_router();

        // Unknown preset -> 400
        let resp_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset": "not_a_real_preset"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON array -> 400
        let resp_arr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("[1, 2, 3]"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_arr.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON null -> 400
        let resp_null = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("null"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_null.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn ramses_run_rejects_negative_zero_and_inverted_bounds_with_400() {
        let app = test_router();
        for bad_payload in [
            r#"{"preset":null,"box_len_mpc_h":0.0}"#,
            r#"{"preset":null,"box_len_mpc_h":-5.0}"#,
            r#"{"preset":null,"cosmo_enabled":true,"redshift":-0.5}"#,
            r#"{"preset":null,"t_floor_k":-10.0}"#,
            r#"{"preset":null,"n_star_cm3":0.0}"#,
            r#"{"preset":null,"mach_number":-2.0}"#,
            r#"{"preset":null,"virial_alpha":0.0}"#,
            r#"{"preset":null,"b_turb":-0.4}"#,
            r#"{"preset":null,"plasma_beta":0.0}"#,
            r#"{"preset":null,"eps_star_base":-0.01}"#,
            r#"{"preset":null,"m_refine":0.0}"#,
            r#"{"preset":null,"jeans_ncells":0}"#,
            r#"{"preset":null,"levelmin":12,"levelmax":10}"#,
            r#"{"preset":null,"levelmin":10,"levelmax":10}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/ramses/run")
                        .header("content-type", "application/json")
                        .body(Body::from(bad_payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 Bad Request for invalid payload: {bad_payload}"
            );
        }
    }

    #[tokio::test]
    async fn ramses_run_covers_all_remaining_presets_and_truelove_consistency() {
        let app = test_router();
        for (preset, expected_cosmo) in [
            ("isolated_disk_ism", false),
            ("highz_rt_reionization", true),
            ("cluster_icm_mhd", true),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/ramses/run")
                        .header("content-type", "application/json")
                        .body(Body::from(format!(r#"{{"preset":"{preset}"}}"#)))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "preset {preset} failed");
            let body: Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(body["preset_id"], preset);
            assert_eq!(body["cosmo_enabled"], expected_cosmo);
            assert_eq!(
                body["summary"]["truelove_satisfied"], true,
                "preset {preset} should satisfy Truelove"
            );
            let nml = body["ramses_nml"].as_str().unwrap();
            if expected_cosmo {
                assert!(nml.contains("cosmo=.true."));
                assert!(nml.contains("&OUTPUT_PARAMS"));
            } else {
                assert!(nml.contains("cosmo=.false."));
                assert!(nml.contains("&UNITS_PARAMS"));
            }
        }
    }

    #[tokio::test]
    async fn ramses_status_supports_refresh_cgm_mapping_and_osyris_probe() {
        assert_eq!(crate::envs::group_for_toolkit("ramses"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("pymses"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("osyris"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("yt"), Some("cgm"));

        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/ramses/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["toolkit"], "ramses");
        assert!(body.get("osyris_available").is_some());
        assert!(body.get("yt_available").is_some());
        assert!(body.get("pymses_available").is_some());
    }

    #[tokio::test]
    async fn ramses_run_honors_backend_execution_mode_and_rejects_bad_upload_ref() {
        let tmp = crate::test_temp::unique_test_dir("ramses-mode");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // Traversal upload_ref -> 400
        let bad_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"upload_ref":"upload://ramses/../secret/info_00001.txt"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_up.status(), StatusCode::BAD_REQUEST);

        // Preview mode stays analytical_preview even with prefer_upstream=true
        let set_prev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"id":"ramses","mode":"preview"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_prev.status(), StatusCode::OK);

        let res_prev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"prefer_upstream":true}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_prev.status(), StatusCode::OK);
        let prev_val: Value =
            serde_json::from_slice(&res_prev.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(prev_val["engine_mode"], "analytical_preview");
        assert_eq!(prev_val["upstream_executed"], false);

        // Upstream mode without an uploaded RAMSES/AMR dataset returns 503
        let set_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"id":"ramses","mode":"upstream"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_up.status(), StatusCode::OK);

        let res_up = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_up.status(), StatusCode::SERVICE_UNAVAILABLE);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn ramses_upstream_endpoint_confines_paths_and_reports_honest_provenance() {
        let tmp = crate::test_temp::unique_test_dir("ramses-upstream");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // /run includes compiled_ramses_binary_used: false
        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/ramses/run")
                    .header("content-type", "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_val: Value = serde_json::from_slice(
            &run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(run_val["compiled_ramses_binary_used"], false);

        // /upstream rejects missing path, traversal upload_ref, leading-dash, and outside-root path
        for bad in [
            json!({}),
            json!({ "upload_ref": "upload://ramses/../secret/info_00001.txt" }),
            json!({ "dataset_path": "-output_00001" }),
            json!({ "dataset_path": "/etc/hosts" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/ramses/upstream")
                        .header("content-type", "application/json")
                        .body(Body::from(bad.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for invalid ramses upstream payload {bad}"
            );
        }

        // Symlink inside an otherwise allowed output_00001/ dir pointing outside allowed roots -> 400
        #[cfg(unix)]
        if Path::new("/etc/hosts").exists() {
            let out_dir = tmp.join("output_00001");
            std::fs::create_dir_all(&out_dir).unwrap();
            std::os::unix::fs::symlink("/etc/hosts", out_dir.join("info_00001.txt")).unwrap();
            let resp = app
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/ramses/upstream")
                        .header("content-type", "application/json")
                        .body(Body::from(
                            json!({ "dataset_path": out_dir.to_string_lossy() }).to_string(),
                        ))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
