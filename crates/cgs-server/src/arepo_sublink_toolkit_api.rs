//! Server API handlers for the AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio.
//!
//! - `GET  /api/toolkits/arepo-sublink/status`: cached, bounded-timeout (<= 2.5s), path-free
//!   local `arepo` & `illustris_python` bridge probe.
//! - `POST /api/toolkits/arepo-sublink/run`: validates JSON object + preset name, preserves
//!   explicit `preset: null`, runs the native Rust solver on `spawn_blocking`, and returns
//!   `400 Bad Request` on invalid input or `500 Internal Server Error` on task join failure.

use crate::api_helpers::{bad_request, internal_error};
use crate::backends_api::BackendExecutionMode;
use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::AppState;
use axum::extract::{Query, State};
use axum::http::StatusCode;
use axum::response::{IntoResponse, Response};
use axum::Json;
use cgs_core::arepo_sublink_toolkit::{
    nearest_tng_snap_num, probe_arepo_sublink_external_status_for_python,
    run_arepo_sublink_toolkit, ArepoSublinkPreset, ArepoSublinkRequest,
};
use serde::Deserialize;
use serde_json::{json, Value};
use std::path::{Path, PathBuf};

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
pub struct ArepoSublinkStatusQuery {
    pub refresh: Option<String>,
}

#[derive(Debug, Deserialize, Default)]
#[serde(default)]
struct ArepoSublinkApiOverrides {
    run_name: Option<String>,
    z_final: Option<f64>,
    z_start: Option<f64>,
    log10_m200_msun: Option<f64>,
    log10_mstar_msun: Option<f64>,
    log10_mbh_msun: Option<f64>,
    target_gas_mass_msun: Option<f64>,
    courant_fac: Option<f64>,
    mesh_regularization: Option<f64>,
    chi_0: Option<f64>,
    chi_beta: Option<f64>,
    eps_kin_max: Option<f64>,
    f_edd_now: Option<f64>,
    major_merger_count: Option<usize>,
    minor_merger_count: Option<usize>,
    num_snapshots: Option<usize>,
    num_density_bins: Option<usize>,
    upload_ref: Option<String>,
    dataset_path: Option<String>,
    snapshot_path: Option<String>,
    snap_num: Option<usize>,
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

fn is_supported_arepo_hdf5(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| matches!(ext.as_str(), "hdf5" | "h5"))
}

fn resolve_arepo_upload_path(
    cache_root: &Path,
    upload_ref: &str,
) -> Result<(PathBuf, String), String> {
    let trimmed = upload_ref.trim();
    let rest = trimmed
        .strip_prefix("upload://arepo-sublink/")
        .ok_or_else(|| "Invalid upload_ref prefix for arepo-sublink.".to_string())?;
    let (upload_id, filename) = rest
        .split_once('/')
        .ok_or_else(|| "Invalid upload_ref format.".to_string())?;
    if !is_valid_upload_segment(upload_id) || !is_valid_upload_segment(filename) {
        return Err("Invalid characters in upload_ref.".to_string());
    }
    let uploads_root = cache_root.join("toolkit_uploads").join("arepo-sublink");
    let candidate = uploads_root.join(upload_id).join(filename);
    if !candidate.is_file() {
        return Err("Referenced uploaded dataset was not found.".to_string());
    }
    let canon_root = std::fs::canonicalize(&uploads_root)
        .map_err(|_| "Upload storage root unavailable.".to_string())?;
    let canon_file = std::fs::canonicalize(&candidate)
        .map_err(|_| "Referenced uploaded dataset is unreadable.".to_string())?;
    if !canon_file.starts_with(&canon_root) || !canon_file.is_file() {
        return Err("upload_ref escapes confined upload storage.".to_string());
    }
    if !is_supported_arepo_hdf5(&canon_file) {
        return Err(
            "Uploaded AREPO/SubLink dataset must be an HDF5 snapshot or groupcat (.hdf5/.h5)."
                .to_string(),
        );
    }
    Ok((canon_file, filename.to_string()))
}

fn resolve_confined_arepo_dataset(
    state: &AppState,
    upload_ref: Option<&str>,
    dataset_path: Option<&str>,
    snapshot_path: Option<&str>,
) -> Result<Option<(PathBuf, String)>, String> {
    if let Some(uref) = upload_ref.map(str::trim).filter(|s| !s.is_empty()) {
        return resolve_arepo_upload_path(state.cache.root(), uref).map(Some);
    }
    let Some(raw_path) = dataset_path
        .or(snapshot_path)
        .map(str::trim)
        .filter(|s| !s.is_empty())
    else {
        return Ok(None);
    };
    let roots = crate::upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
    let canon = crate::security::validate_confined_local_path(raw_path, &roots, true)?;
    if !canon.is_file() || !is_supported_arepo_hdf5(&canon) {
        let label = crate::security::sanitized_path_label(&canon);
        return Err(format!(
            "'{label}' must be a regular AREPO/IllustrisTNG HDF5 snapshot or groupcat (.hdf5/.h5)."
        ));
    }
    let fname = canon
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("snap_099.hdf5")
        .to_string();
    Ok(Some((canon, fname)))
}

/// Handler for `GET /api/toolkits/arepo-sublink/status[?refresh=1]`.
pub async fn arepo_sublink_status_handler(
    State(state): State<AppState>,
    Query(query): Query<ArepoSublinkStatusQuery>,
) -> Response {
    let refresh = query
        .refresh
        .as_deref()
        .is_some_and(|v| matches!(v.trim().to_ascii_lowercase().as_str(), "1" | "true" | "yes"));
    let (py_bin, managed_group) = state
        .envs
        .toolkit_python("arepo-sublink", crate::backends_api::resolve_python_executable);
    let isolate_managed = managed_group.is_some();
    match tokio::task::spawn_blocking(move || {
        probe_arepo_sublink_external_status_for_python(Some(&py_bin), isolate_managed, refresh)
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!(
            "AREPO/SubLink external status probe failed to join: {err}"
        )),
    }
}

/// Handler for `POST /api/toolkits/arepo-sublink/run`.
pub async fn arepo_sublink_run_handler(
    State(state): State<AppState>,
    Json(raw_value): Json<Value>,
) -> Response {
    let Some(obj) = raw_value.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };

    let backend_pref = match state.backends.mode_for("arepo-sublink") {
        BackendExecutionMode::Auto => state.backends.mode_for("illustris_python"),
        other => other,
    };
    let explicit_upstream = prefer_upstream_from_request(backend_pref, &raw_value);

    // Resolve preset explicitly:
    // - Explicit `"preset": null` -> custom mode (preset: None)
    // - Non-empty string -> must match a known ArepoSublinkPreset or return 400
    // - Non-string/non-null `"preset"` -> return 400
    // - Omitted `"preset"` -> default preset (Tng50MwAnalog)
    let mut req: ArepoSublinkRequest = match obj.get("preset") {
        Some(Value::Null) => {
            let mut base = ArepoSublinkPreset::Tng50MwAnalog.default_request();
            base.preset = None;
            base
        }
        Some(Value::String(raw)) => {
            let trimmed = raw.trim();
            if trimmed.is_empty() {
                let mut base = ArepoSublinkPreset::Tng50MwAnalog.default_request();
                base.preset = None;
                base
            } else {
                match ArepoSublinkPreset::from_name(trimmed) {
                    Some(preset) => preset.default_request(),
                    None => {
                        return bad_request(format!(
                            "Unknown AREPO/SubLink preset '{}'. Expected one of: tng50_mw_analog, tng100_quenched_elliptical, tng300_bcg_cluster, tng50_highz_starburst, tng50_dwarf_disk.",
                            trimmed
                        ));
                    }
                }
            }
        }
        Some(_) => {
            return bad_request("Field 'preset' must be a string or null.");
        }
        None => ArepoSublinkPreset::Tng50MwAnalog.default_request(),
    };

    let overrides: ArepoSublinkApiOverrides = match serde_json::from_value(raw_value) {
        Ok(parsed) => parsed,
        Err(err) => {
            return bad_request(format!("Invalid AREPO/SubLink parameters: {err}"));
        }
    };

    if let Some(v) = overrides.run_name {
        req.run_name = v;
    }
    if let Some(v) = overrides.z_final {
        req.z_final = v;
    }
    if let Some(v) = overrides.z_start {
        req.z_start = v;
    }
    if let Some(v) = overrides.log10_m200_msun {
        req.log10_m200_msun = v;
    }
    if let Some(v) = overrides.log10_mstar_msun {
        req.log10_mstar_msun = v;
    }
    if let Some(v) = overrides.log10_mbh_msun {
        req.log10_mbh_msun = v;
    }
    if let Some(v) = overrides.target_gas_mass_msun {
        req.target_gas_mass_msun = v;
    }
    if let Some(v) = overrides.courant_fac {
        req.courant_fac = v;
    }
    if let Some(v) = overrides.mesh_regularization {
        req.mesh_regularization = v;
    }
    if let Some(v) = overrides.chi_0 {
        req.chi_0 = v;
    }
    if let Some(v) = overrides.chi_beta {
        req.chi_beta = v;
    }
    if let Some(v) = overrides.eps_kin_max {
        req.eps_kin_max = v;
    }
    if let Some(v) = overrides.f_edd_now {
        req.f_edd_now = v;
    }
    if let Some(v) = overrides.major_merger_count {
        req.major_merger_count = v;
    }
    if let Some(v) = overrides.minor_merger_count {
        req.minor_merger_count = v;
    }
    if let Some(v) = overrides.num_snapshots {
        req.num_snapshots = v;
    }
    if let Some(v) = overrides.num_density_bins {
        req.num_density_bins = v;
    }

    let upload_resolved = match resolve_confined_arepo_dataset(
        &state,
        overrides.upload_ref.as_deref(),
        overrides.dataset_path.as_deref(),
        overrides.snapshot_path.as_deref(),
    ) {
        Ok(pair) => pair,
        Err(msg) => return bad_request(msg),
    };
    let snap_num_for_worker = overrides
        .snap_num
        .map(|s| s.min(99))
        .unwrap_or_else(|| nearest_tng_snap_num(req.z_final));
    let want_upstream = match backend_pref {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => explicit_upstream || upload_resolved.is_some(),
    };

    let response = match tokio::task::spawn_blocking(move || run_arepo_sublink_toolkit(&req)).await
    {
        Ok(Ok(r)) => r,
        Ok(Err(msg)) => return bad_request(msg),
        Err(err) => return internal_error(format!("AREPO/SubLink solver task failed: {err}")),
    };

    let mut out_val = match serde_json::to_value(&response) {
        Ok(v) => v,
        Err(err) => {
            return internal_error(format!("Failed to serialize AREPO/SubLink response: {err}"))
        }
    };
    if let Some(out_obj) = out_val.as_object_mut() {
        out_obj.insert("engine_mode".to_string(), json!("analytical_preview"));
        out_obj.insert("engine_used".to_string(), json!("builtin_rust"));
        out_obj.insert("upstream_executed".to_string(), json!(false));
        out_obj.insert("compiled_arepo_binary_used".to_string(), json!(false));
        out_obj.insert(
            "env_group".to_string(),
            json!(crate::envs::group_for_toolkit("arepo-sublink")),
        );
        out_obj.insert(
            "provenance_note".to_string(),
            json!("Analytical Preview (native Rust moving-mesh & SubLink model; compiled AREPO C/MPI binary not executed)."),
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
            "params": {
                "snap_num": snap_num_for_worker,
            },
        });
        let (status, worker_val) = run_managed_python_worker_value(
            &state,
            "arepo-sublink",
            "upstream_mcmc_sim_worker.py",
            &["--mode", "run", "--toolkit", "arepo-sublink"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream")
        {
            if let Some(res_obj) = worker_val.get("result").and_then(Value::as_object) {
                let ver = res_obj
                    .get("illustris_python_version")
                    .and_then(Value::as_str)
                    .or_else(|| worker_val.get("upstream_version").and_then(Value::as_str))
                    .unwrap_or("installed")
                    .to_string();
                if let Some(out_obj) = out_val.as_object_mut() {
                    out_obj.insert("engine_mode".to_string(), json!("upstream"));
                    out_obj.insert(
                        "engine_used".to_string(),
                        json!(format!("upstream_illustris_python ({ver})")),
                    );
                    out_obj.insert("upstream_executed".to_string(), json!(true));
                    out_obj.insert("compiled_arepo_binary_used".to_string(), json!(false));
                    out_obj.insert("upstream_version".to_string(), json!(ver));
                    out_obj.insert(
                        "provenance_note".to_string(),
                        json!(format!("Executed real upstream Python illustris_python ({ver}) HDF5 reader in managed 'cgm' environment; compiled AREPO C/MPI binary is external/user-installed only (not executed).")),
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
                    "Backend execution mode for arepo-sublink is set to 'upstream', but illustris_python is unavailable or requires an uploaded/confined HDF5 dataset.",
                );
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(json!({
                    "error": reason,
                    "engine_mode": "analytical_preview",
                    "compiled_arepo_binary_used": false,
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

/// Handler for `POST /api/toolkits/arepo-sublink/upstream` — Direct real upstream
/// `illustris_python` HDF5 snapshot/groupcat reader in the managed `cgm` environment.
pub async fn arepo_sublink_upstream_handler(
    State(state): State<AppState>,
    Json(raw_value): Json<Value>,
) -> Response {
    let Some(obj) = raw_value.as_object() else {
        return bad_request("Request body must be a JSON object.");
    };
    let upload_ref = obj.get("upload_ref").and_then(Value::as_str);
    let dataset_path = obj.get("dataset_path").and_then(Value::as_str);
    let snapshot_path = obj.get("snapshot_path").and_then(Value::as_str);
    let resolved = match resolve_confined_arepo_dataset(&state, upload_ref, dataset_path, snapshot_path) {
        Ok(Some(pair)) => pair,
        Ok(None) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_arepo_binary_used": false,
                    "error": "Missing upload_ref, dataset_path, or snapshot_path (.hdf5/.h5) for upstream AREPO/SubLink execution."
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
                    "compiled_arepo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let snap_num = obj
        .get("snap_num")
        .and_then(Value::as_u64)
        .map(|n| (n as usize).min(99))
        .unwrap_or_else(|| {
            let z = obj.get("z_final").and_then(Value::as_f64).unwrap_or(0.0);
            nearest_tng_snap_num(z)
        });

    let worker_payload = json!({
        "file_path": resolved.0.to_string_lossy(),
        "filename": resolved.1,
        "params": {
            "snap_num": snap_num,
        },
    });
    let (status, worker_val) = run_managed_python_worker_value(
        &state,
        "arepo-sublink",
        "upstream_mcmc_sim_worker.py",
        &["--mode", "run", "--toolkit", "arepo-sublink"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_val.get("engine_mode").and_then(Value::as_str) == Some("upstream")
    {
        if let Some(res_obj) = worker_val.get("result").and_then(Value::as_object) {
            let ver = res_obj
                .get("illustris_python_version")
                .and_then(Value::as_str)
                .or_else(|| worker_val.get("upstream_version").and_then(Value::as_str))
                .unwrap_or("installed")
                .to_string();
            return (
                StatusCode::OK,
                Json(json!({
                    "ok": true,
                    "toolkit_id": "arepo-sublink",
                    "engine_mode": "upstream",
                    "engine_used": format!("upstream_illustris_python ({ver})"),
                    "upstream_executed": true,
                    "compiled_arepo_binary_used": false,
                    "upstream_version": ver,
                    "env_group": worker_val.get("env_group").cloned().unwrap_or_else(|| json!("cgm")),
                    "provenance_note": format!("Executed real upstream Python illustris_python ({ver}) HDF5 reader in managed 'cgm' environment; compiled AREPO C/MPI binary is external/user-installed only (not executed)."),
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
        .unwrap_or("illustris_python upstream execution unavailable in managed 'cgm' environment.");
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({
            "ok": false,
            "engine_mode": "analytical_preview",
            "compiled_arepo_binary_used": false,
            "upstream_available": worker_val.get("upstream_available").and_then(Value::as_bool).unwrap_or(false),
            "error": format!("Upstream AREPO/SubLink execution unavailable: {reason}"),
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
        let tmp = crate::test_temp::unique_test_dir("arepo-sublink-api");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        Router::new()
            .route(
                "/api/toolkits/arepo-sublink/status",
                get(arepo_sublink_status_handler),
            )
            .route(
                "/api/toolkits/arepo-sublink/run",
                post(arepo_sublink_run_handler),
            )
            .with_state(state)
    }

    #[tokio::test]
    async fn status_endpoint_returns_path_free_json() {
        let app = test_router();
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/arepo-sublink/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["toolkit"], "arepo-sublink");
        assert_eq!(body["native_available"], true);
        assert!(body.get("python_executable").is_none());
        assert!(body.get("sys_executable").is_none());
    }

    #[tokio::test]
    async fn run_endpoint_accepts_valid_preset_and_explicit_null_preset() {
        let app = test_router();
        let res = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"preset":"tng100_quenched_elliptical"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let bytes = res.into_body().collect().await.unwrap().to_bytes();
        let body: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(body["preset_id"], "tng100_quenched_elliptical");
        assert!(body["voronoi_bins"].as_array().unwrap().len() >= 16);
        assert!(body["mpb_track"].as_array().unwrap().len() >= 16);

        // High-z preset -> snapshot 33 in exported run_sublink.py and no synthetic SUBFIND_ID literal
        let res_highz = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng50_highz_starburst"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_highz.status(), StatusCode::OK);
        let bytes_h = res_highz.into_body().collect().await.unwrap().to_bytes();
        let body_h: Value = serde_json::from_slice(&bytes_h).unwrap();
        let script_h = body_h["run_sublink_py"].as_str().unwrap();
        assert!(script_h.contains("SNAP_NUM = 33"));
        assert!(!script_h.contains("SUBFIND_ID ="));

        // Explicit preset: null -> custom mode preserved
        let res_custom = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"preset":null,"log10_m200_msun":13.4,"major_merger_count":3}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_custom.status(), StatusCode::OK);
        let bytes_c = res_custom.into_body().collect().await.unwrap().to_bytes();
        let body_c: Value = serde_json::from_slice(&bytes_c).unwrap();
        assert_eq!(body_c["preset_id"], "custom");
        assert_eq!(body_c["summary"]["major_mergers"], 3);
    }

    #[tokio::test]
    async fn run_endpoint_rejects_unknown_preset_and_non_object_json() {
        let app = test_router();

        // Unknown preset -> 400
        let res_bad = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"bogus_sim_preset"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bad.status(), StatusCode::BAD_REQUEST);

        // Array JSON -> 400
        let res_arr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"[1, 2, 3]"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_arr.status(), StatusCode::BAD_REQUEST);

        // Scalar string JSON -> 400
        let res_str = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#""not_an_object""#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_str.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn run_endpoint_covers_bcg_quenching_dwarf_disk_and_rejects_invalid_numerics() {
        let app = test_router();

        // TNG300 BCG cluster -> quenched + BoxSize 205000.0
        let res_bcg = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng300_bcg_cluster"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_bcg.status(), StatusCode::OK);
        let bcg: Value =
            serde_json::from_slice(&res_bcg.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(bcg["preset_id"], "tng300_bcg_cluster");
        assert_eq!(bcg["summary"]["is_quenched"], true);
        assert!(bcg["summary"]["quenching_redshift"].is_number());
        assert!(bcg["param_arepo_txt"]
            .as_str()
            .unwrap()
            .contains("205000.0"));

        // TNG50 dwarf disk -> star-forming
        let res_dwarf = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"tng50_dwarf_disk"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res_dwarf.status(), StatusCode::OK);
        let dwarf: Value =
            serde_json::from_slice(&res_dwarf.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(dwarf["preset_id"], "tng50_dwarf_disk");
        assert_eq!(dwarf["summary"]["is_quenched"], false);

        // Negative target_gas_mass_msun / courant_fac / f_edd_now -> 400
        for bad_body in [
            r#"{"preset":null,"target_gas_mass_msun":-100.0}"#,
            r#"{"preset":null,"courant_fac":0.0}"#,
            r#"{"preset":null,"f_edd_now":-0.1}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/arepo-sublink/run")
                        .header("content-type", "application/json")
                        .body(Body::from(bad_body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 for payload {bad_body}"
            );
        }
    }

    #[tokio::test]
    async fn status_endpoint_supports_refresh_and_cgm_env_group_mapping() {
        assert_eq!(crate::envs::group_for_toolkit("arepo-sublink"), Some("cgm"));
        assert_eq!(crate::envs::group_for_toolkit("illustris_python"), Some("cgm"));

        let app = test_router();
        let res = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/arepo-sublink/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(res.status(), StatusCode::OK);
        let body: Value =
            serde_json::from_slice(&res.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(body["toolkit"], "arepo-sublink");
        assert_eq!(body["native_available"], true);
        if body["illustris_python_available"] == Value::Bool(true) {
            let ver = body["illustris_python_version"].as_str().unwrap_or("");
            assert_ne!(
                ver, "installed",
                "illustris_python version should resolve via importlib.metadata, not generic 'installed'"
            );
        }
    }

    #[tokio::test]
    async fn run_endpoint_honors_backend_execution_mode_and_rejects_bad_upload_ref() {
        let tmp = crate::test_temp::unique_test_dir("arepo-sublink-mode");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // Traversal upload_ref -> 400
        let bad_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"upload_ref":"upload://arepo-sublink/../secret/snap.hdf5"}"#,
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
                    .body(Body::from(
                        r#"{"id":"arepo-sublink","mode":"preview"}"#,
                    ))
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
                    .uri("/api/toolkits/arepo-sublink/run")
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

        // Upstream mode without an uploaded HDF5 dataset returns 503
        let set_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"id":"arepo-sublink","mode":"upstream"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(set_up.status(), StatusCode::OK);

        let res_up = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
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
    async fn arepo_sublink_upstream_confines_paths_and_reports_honest_provenance() {
        let tmp = crate::test_temp::unique_test_dir("arepo-upstream");
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = crate::build_router(state);

        // /run reports compiled_arepo_binary_used: false
        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/arepo-sublink/run")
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
        assert_eq!(run_val["compiled_arepo_binary_used"], false);

        // /upstream rejects missing path, traversal upload_ref, leading-dash, and outside-root path
        for bad in [
            json!({}),
            json!({ "upload_ref": "upload://arepo-sublink/../secret/snap.hdf5" }),
            json!({ "dataset_path": "-snap.hdf5" }),
            json!({ "dataset_path": "/etc/hosts" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/arepo-sublink/upstream")
                        .header("content-type", "application/json")
                        .body(Body::from(bad.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for invalid arepo-sublink upstream payload {bad}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
