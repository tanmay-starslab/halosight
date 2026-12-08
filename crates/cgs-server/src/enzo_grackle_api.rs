//! Axum HTTP handlers for the Enzo / Grackle Cosmological AMR & Primordial Cooling Studio.
//!
//! - `POST /api/toolkits/enzo-grackle/run`: strictly validates JSON object payload and preset
//!   names, preserves explicit `preset: null` custom runs, executes the native Rust solver on
//!   `tokio::task::spawn_blocking`, and returns 9-species chemistry, Grackle cooling/heating
//!   curves, Pop III Jeans collapse track, block-AMR diagnostics, and `enzo.param` /
//!   `run_grackle.py` / BibTeX exporters.
//! - `GET /api/toolkits/enzo-grackle/status`: returns cached (60s TTL), shared-deadline
//!   (`<= 2.5s`), path-free local bridge status for `enzo`, `pygrackle`, and `yt`.

use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{backends_api::BackendExecutionMode, resolve_python_executable, AppState};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::enzo_grackle_toolkit::{
    probe_enzo_grackle_status_with_candidates, run_enzo_grackle_toolkit, EnzoGracklePreset,
    EnzoGrackleRequest, EnzoGrackleResponse,
};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::path::{Path, PathBuf};

fn parse_opt_f64(map: &Map<String, Value>, key: &str, dest: &mut f64) -> Result<(), String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(());
        }
        let num = v
            .as_f64()
            .ok_or_else(|| format!("Field '{key}' must be a finite number."))?;
        if !num.is_finite() {
            return Err(format!("Field '{key}' must be finite."));
        }
        *dest = num;
    }
    Ok(())
}

fn parse_opt_bool(map: &Map<String, Value>, key: &str, dest: &mut bool) -> Result<(), String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(());
        }
        let b = v
            .as_bool()
            .ok_or_else(|| format!("Field '{key}' must be a boolean."))?;
        *dest = b;
    }
    Ok(())
}

fn parse_opt_u64(map: &Map<String, Value>, key: &str) -> Result<Option<u64>, String> {
    if let Some(v) = map.get(key) {
        if v.is_null() {
            return Ok(None);
        }
        let n = v
            .as_u64()
            .ok_or_else(|| format!("Field '{key}' must be a non-negative integer."))?;
        return Ok(Some(n));
    }
    Ok(None)
}

const ALLOWED_REQUEST_FIELDS: &[&str] = &[
    "preset",
    "run_name",
    "redshift",
    "log10_z_solar",
    "log10_nh_cm3",
    "temperature_k",
    "j21_lw",
    "uv_background",
    "primordial_chemistry",
    "metal_cooling",
    "box_size_mpc_h",
    "root_grid_dim",
    "max_amr_level",
    "jeans_refinement_cells",
    "overdensity_refine_factor",
    "hubble_h",
    "omega_m",
    "omega_b",
    "upload_ref",
    "dataset_path",
    "prefer_upstream",
    "engine_mode",
];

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

fn is_supported_enzo_dataset_ext(path: &Path) -> bool {
    path.extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .is_some_and(|ext| matches!(ext.as_str(), "param" | "hdf5" | "h5"))
}

fn resolve_confined_enzo_dataset(
    state: &AppState,
    raw: &Map<String, Value>,
) -> Result<Option<(PathBuf, String)>, String> {
    if let Some(val) = raw.get("upload_ref").filter(|v| !v.is_null()) {
        let uref = val
            .as_str()
            .ok_or_else(|| "Field 'upload_ref' must be a string.".to_string())?
            .trim();
        if !uref.is_empty() {
            let rest = uref
                .strip_prefix("upload://enzo-grackle/")
                .ok_or_else(|| "Invalid upload_ref prefix for enzo-grackle.".to_string())?;
            let (upload_id, filename) = rest
                .split_once('/')
                .ok_or_else(|| "Invalid upload_ref format.".to_string())?;
            if !is_valid_upload_segment(upload_id) || !is_valid_upload_segment(filename) {
                return Err("Invalid characters in upload_ref.".to_string());
            }
            let uploads_root = state.cache.root().join("toolkit_uploads").join("enzo-grackle");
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
            if !is_supported_enzo_dataset_ext(&canon_file) {
                return Err(
                    "Uploaded Enzo/Grackle file must be a .param, .hdf5, or .h5 dataset."
                        .to_string(),
                );
            }
            return Ok(Some((canon_file, filename.to_string())));
        }
    }

    if let Some(val) = raw.get("dataset_path").filter(|v| !v.is_null()) {
        let raw_path = val
            .as_str()
            .ok_or_else(|| "Field 'dataset_path' must be a string.".to_string())?
            .trim();
        if !raw_path.is_empty() {
            let roots = crate::upstream_runner::allowed_upstream_data_roots(Some(state.cache.root()));
            let canon = crate::security::validate_confined_local_path(raw_path, &roots, true)?;
            if !canon.is_file() || !is_supported_enzo_dataset_ext(&canon) {
                let label = crate::security::sanitized_path_label(&canon);
                return Err(format!(
                    "'{label}' must be a regular .param, .hdf5, or .h5 Enzo/Grackle file."
                ));
            }
            let fname = canon
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("dataset.hdf5")
                .to_string();
            return Ok(Some((canon, fname)));
        }
    }

    Ok(None)
}

fn parse_enzo_grackle_request(body: Value) -> Result<EnzoGrackleRequest, String> {
    let map = body
        .as_object()
        .ok_or_else(|| "Request body must be a JSON object.".to_string())?;

    let mut unknown_keys: Vec<&str> = map
        .keys()
        .map(String::as_str)
        .filter(|k| !ALLOWED_REQUEST_FIELDS.contains(k))
        .collect();
    if !unknown_keys.is_empty() {
        unknown_keys.sort_unstable();
        return Err(format!(
            "Unknown request field(s): {}.",
            unknown_keys.join(", ")
        ));
    }

    let mut req = match map.get("preset") {
        Some(Value::Null) | None => EnzoGrackleRequest {
            preset: None,
            ..Default::default()
        },
        Some(Value::String(raw)) if raw.trim().is_empty() => EnzoGrackleRequest {
            preset: None,
            ..Default::default()
        },
        Some(Value::String(raw)) => match EnzoGracklePreset::from_name(raw) {
            Some(preset) => preset.default_request(),
            None => {
                return Err(format!(
                    "Unknown preset '{}'. Valid presets: pop3_minihalo, dcbh_lw_halo, first_galaxy_enriched, cgm_milky_way_amr, cluster_cool_core.",
                    raw.trim()
                ));
            }
        },
        Some(_) => {
            return Err("Field 'preset' must be a string or null.".to_string());
        }
    };

    if let Some(v) = map.get("run_name") {
        if !v.is_null() {
            let s = v
                .as_str()
                .ok_or_else(|| "Field 'run_name' must be a string.".to_string())?;
            req.run_name = s.to_string();
        }
    }

    parse_opt_f64(map, "redshift", &mut req.redshift)?;
    parse_opt_f64(map, "log10_z_solar", &mut req.log10_z_solar)?;
    parse_opt_f64(map, "log10_nh_cm3", &mut req.log10_nh_cm3)?;
    parse_opt_f64(map, "temperature_k", &mut req.temperature_k)?;
    parse_opt_f64(map, "j21_lw", &mut req.j21_lw)?;
    parse_opt_bool(map, "uv_background", &mut req.uv_background)?;
    parse_opt_bool(map, "metal_cooling", &mut req.metal_cooling)?;
    parse_opt_f64(map, "box_size_mpc_h", &mut req.box_size_mpc_h)?;
    parse_opt_f64(
        map,
        "overdensity_refine_factor",
        &mut req.overdensity_refine_factor,
    )?;
    parse_opt_f64(map, "hubble_h", &mut req.hubble_h)?;
    parse_opt_f64(map, "omega_m", &mut req.omega_m)?;
    parse_opt_f64(map, "omega_b", &mut req.omega_b)?;

    if let Some(v) = parse_opt_u64(map, "primordial_chemistry")? {
        req.primordial_chemistry = v.min(u8::MAX as u64) as u8;
    }
    if let Some(v) = parse_opt_u64(map, "root_grid_dim")? {
        req.root_grid_dim = v.min(u32::MAX as u64) as u32;
    }
    if let Some(v) = parse_opt_u64(map, "max_amr_level")? {
        req.max_amr_level = v.min(u8::MAX as u64) as u8;
    }
    if let Some(v) = parse_opt_u64(map, "jeans_refinement_cells")? {
        req.jeans_refinement_cells = v.min(u32::MAX as u64) as u32;
    }

    Ok(req)
}

#[derive(Debug, Default, Deserialize)]
pub struct EnzoGrackleStatusQuery {
    pub refresh: Option<String>,
}

fn enzo_grackle_probe_candidates(state: &AppState) -> Vec<(String, bool)> {
    let (resolved_py, group) = state
        .envs
        .toolkit_python("enzo-grackle", resolve_python_executable);
    let mut owned: Vec<(String, bool)> = Vec::new();
    if group.is_some() {
        // Managed `cgm` env is active: probe only that isolated venv so status reflects
        // the interpreter executed by `upstream_mcmc_sim_worker.py`.
        owned.push((resolved_py, true));
    } else {
        if !resolved_py.is_empty() {
            owned.push((resolved_py, false));
        }
        for fallback in ["python3", "python"] {
            if !owned.iter().any(|(p, _)| p == fallback) {
                owned.push((fallback.to_string(), false));
            }
        }
    }
    owned
}

fn build_enzo_worker_payload(
    req: &EnzoGrackleRequest,
    dataset: Option<&(PathBuf, String)>,
    explicit_keys: &std::collections::HashSet<String>,
) -> Value {
    let (fpath, fname, is_param_card) = match dataset {
        Some((p, n)) => (
            json!(p.to_string_lossy()),
            json!(n),
            n.to_ascii_lowercase().ends_with(".param"),
        ),
        None => (Value::Null, Value::Null, false),
    };
    let mut params = Map::new();
    let include = |key: &str| !is_param_card || explicit_keys.contains(key);
    if include("redshift") {
        params.insert("redshift".to_string(), json!(req.redshift));
    }
    if include("log10_z_solar") {
        params.insert("log10_z_solar".to_string(), json!(req.log10_z_solar));
    }
    if include("log10_nh_cm3") {
        params.insert("log10_nh_cm3".to_string(), json!(req.log10_nh_cm3));
    }
    if include("temperature_k") {
        params.insert("temperature_k".to_string(), json!(req.temperature_k));
    }
    if include("j21_lw") {
        params.insert("j21_lw".to_string(), json!(req.j21_lw));
    }
    if include("uv_background") {
        params.insert("uv_background".to_string(), json!(req.uv_background));
    }
    if include("primordial_chemistry") {
        params.insert(
            "primordial_chemistry".to_string(),
            json!(req.primordial_chemistry),
        );
    }
    if include("metal_cooling") {
        params.insert("metal_cooling".to_string(), json!(req.metal_cooling));
    }
    json!({
        "file_path": fpath,
        "filename": fname,
        "params": Value::Object(params),
    })
}

fn attach_enzo_preview_provenance(
    payload: &EnzoGrackleResponse,
    warnings: Option<Vec<Value>>,
) -> Response {
    let Ok(mut out_val) = serde_json::to_value(payload) else {
        return (StatusCode::OK, Json(payload)).into_response();
    };
    if let Some(obj) = out_val.as_object_mut() {
        obj.insert("engine_mode".to_string(), json!("analytical_preview"));
        obj.insert("engine_used".to_string(), json!("builtin_rust"));
        obj.insert("upstream_executed".to_string(), json!(false));
        obj.insert("compiled_enzo_binary_used".to_string(), json!(false));
        obj.insert(
            "env_group".to_string(),
            json!(crate::envs::group_for_toolkit("enzo-grackle")),
        );
        obj.insert(
            "provenance_note".to_string(),
            json!("Analytical Preview (native Rust 9-species primordial chemistry & block-AMR model; compiled Enzo C++ binary not executed)."),
        );
        if let Some(warns) = warnings {
            if !warns.is_empty() {
                obj.insert("upstream_warnings".to_string(), Value::Array(warns));
            }
        }
    }
    (StatusCode::OK, Json(out_val)).into_response()
}

fn attach_enzo_upstream_provenance(
    payload: &EnzoGrackleResponse,
    worker_out: &Value,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let engine = worker_out
        .get("result")
        .and_then(|r| r.get("engine"))
        .and_then(Value::as_str)
        .unwrap_or("pygrackle");
    obj.insert("engine_mode".to_string(), json!("upstream"));
    obj.insert("engine_used".to_string(), json!(format!("upstream_{engine}")));
    obj.insert("upstream_executed".to_string(), json!(true));
    obj.insert("compiled_enzo_binary_used".to_string(), json!(false));
    obj.insert(
        "env_group".to_string(),
        worker_out
            .get("env_group")
            .cloned()
            .unwrap_or_else(|| json!(crate::envs::group_for_toolkit("enzo-grackle"))),
    );
    obj.insert(
        "provenance_note".to_string(),
        json!(format!(
            "Executed real upstream Python {engine} bridge in managed 'cgm' environment; compiled Enzo C++ AMR binary is external/user-installed only (not executed)."
        )),
    );
    obj.insert("upstream_result".to_string(), worker_out["result"].clone());
    if let Some(warns) = worker_out.get("warnings").and_then(Value::as_array) {
        if !warns.is_empty() {
            obj.insert("upstream_warnings".to_string(), Value::Array(warns.clone()));
        }
    }
    Some((StatusCode::OK, Json(out_val)).into_response())
}

/// `POST /api/toolkits/enzo-grackle/run`
pub async fn enzo_grackle_run_handler(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let Some(body_map) = body.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({ "error": "Request body must be a JSON object." })),
        )
            .into_response();
    };

    let dataset_resolved = match resolve_confined_enzo_dataset(&state, body_map) {
        Ok(pair) => pair,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
        }
    };
    let explicit_keys: std::collections::HashSet<String> = body_map
        .iter()
        .filter(|(_, v)| !v.is_null())
        .map(|(k, _)| k.clone())
        .collect();

    let mode = match state.backends.mode_for("enzo-grackle") {
        BackendExecutionMode::Auto => match state.backends.mode_for("pygrackle") {
            BackendExecutionMode::Auto => state.backends.mode_for("yt"),
            other => other,
        },
        other => other,
    };
    let explicit_upstream = prefer_upstream_from_request(mode, &body);

    let req = match parse_enzo_grackle_request(body) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let want_upstream = match mode {
        BackendExecutionMode::Preview => false,
        BackendExecutionMode::Upstream => true,
        BackendExecutionMode::Auto => explicit_upstream || dataset_resolved.is_some(),
    };

    if mode == BackendExecutionMode::Upstream {
        let candidates = enzo_grackle_probe_candidates(&state);
        let probe = tokio::task::spawn_blocking(move || {
            let refs: Vec<(&str, bool)> = candidates
                .iter()
                .map(|(p, iso)| (p.as_str(), *iso))
                .collect();
            probe_enzo_grackle_status_with_candidates(&refs, false)
        })
        .await;
        match probe {
            Ok(status)
                if !status.pygrackle_available
                    && !(status.yt_available && dataset_resolved.is_some()) =>
            {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": "Backend execution mode for enzo-grackle is set to 'upstream', but neither pygrackle/gracklepy nor yt (with an HDF5 dataset) is ready in the managed 'cgm' environment. Compiled Enzo C++ binaries are not invoked directly by HaloSight; install gracklepy/yt or switch mode to 'auto' or 'preview'."
                    })),
                )
                    .into_response();
            }
            Ok(_) => {}
            Err(e) => {
                return (
                    StatusCode::INTERNAL_SERVER_ERROR,
                    Json(serde_json::json!({ "error": format!("Enzo/Grackle bridge probe failed: {e}") })),
                )
                    .into_response();
            }
        }
    }

    let req_for_worker = req.clone();
    let res = tokio::task::spawn_blocking(move || -> Result<EnzoGrackleResponse, String> {
        run_enzo_grackle_toolkit(&req)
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
                Json(serde_json::json!({ "error": format!("Enzo/Grackle toolkit worker failed: {e}") })),
            )
                .into_response();
        }
    };

    if want_upstream {
        let worker_payload =
        build_enzo_worker_payload(&req_for_worker, dataset_resolved.as_ref(), &explicit_keys);
        let (status, worker_out) = run_managed_python_worker_value(
            &state,
            "enzo-grackle",
            "upstream_mcmc_sim_worker.py",
            &["--mode", "run", "--toolkit", "enzo-grackle"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_out.get("engine_mode").and_then(Value::as_str) == Some("upstream")
        {
            if let Some(resp) = attach_enzo_upstream_provenance(&payload, &worker_out) {
                return resp;
            }
        } else if mode == BackendExecutionMode::Upstream {
            let reason = worker_out
                .get("warnings")
                .and_then(Value::as_array)
                .and_then(|arr| arr.first())
                .and_then(Value::as_str)
                .or_else(|| worker_out.get("error").and_then(Value::as_str))
                .unwrap_or("pygrackle / yt upstream execution unavailable");
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "error": format!("Upstream Enzo/Grackle execution did not succeed in 'upstream' mode: {reason}"),
                    "engine_mode": "analytical_preview",
                    "compiled_enzo_binary_used": false,
                })),
            )
                .into_response();
        } else {
            let warns = worker_out
                .get("warnings")
                .and_then(Value::as_array)
                .cloned();
            return attach_enzo_preview_provenance(&payload, warns);
        }
    }

    attach_enzo_preview_provenance(&payload, None)
}

/// `POST /api/toolkits/enzo-grackle/upstream` — Direct real upstream `pygrackle` / `yt`
/// execution in the managed `cgm` environment (supports confined `.param` / `.hdf5` / `.h5`).
pub async fn enzo_grackle_upstream_handler(
    State(state): State<AppState>,
    Json(body): Json<Value>,
) -> Response {
    let Some(body_map) = body.as_object() else {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "compiled_enzo_binary_used": false,
                "error": "Request body must be a JSON object."
            })),
        )
            .into_response();
    };

    let dataset_resolved = match resolve_confined_enzo_dataset(&state, body_map) {
        Ok(pair) => pair,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_enzo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
    };
    let explicit_keys: std::collections::HashSet<String> = body_map
        .iter()
        .filter(|(_, v)| !v.is_null())
        .map(|(k, _)| k.clone())
        .collect();

    let req = match parse_enzo_grackle_request(body) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_enzo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let payload = match tokio::task::spawn_blocking(move || run_enzo_grackle_toolkit(&req)).await {
        Ok(Ok(p)) => p,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_enzo_binary_used": false,
                    "error": msg
                })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "compiled_enzo_binary_used": false,
                    "error": format!("Enzo/Grackle toolkit worker failed: {e}")
                })),
            )
                .into_response();
        }
    };

    let worker_payload =
        build_enzo_worker_payload(&req_for_worker, dataset_resolved.as_ref(), &explicit_keys);
    let (status, worker_out) = run_managed_python_worker_value(
        &state,
        "enzo-grackle",
        "upstream_mcmc_sim_worker.py",
        &["--mode", "run", "--toolkit", "enzo-grackle"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_out.get("engine_mode").and_then(Value::as_str) == Some("upstream")
    {
        if let Some(resp) = attach_enzo_upstream_provenance(&payload, &worker_out) {
            return resp;
        }
    }

    let reason = worker_out
        .get("warnings")
        .and_then(Value::as_array)
        .and_then(|arr| arr.first())
        .and_then(Value::as_str)
        .or_else(|| worker_out.get("error").and_then(Value::as_str))
        .unwrap_or("pygrackle / yt upstream execution unavailable in managed 'cgm' environment");
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(json!({
            "ok": false,
            "error": format!("Upstream Enzo/Grackle execution unavailable: {reason}"),
            "engine_mode": "analytical_preview",
            "upstream_available": worker_out.get("upstream_available").and_then(Value::as_bool).unwrap_or(false),
            "compiled_enzo_binary_used": false,
        })),
    )
        .into_response()
}

/// `GET /api/toolkits/enzo-grackle/status`
pub async fn enzo_grackle_status_handler(
    State(state): State<AppState>,
    Query(query): Query<EnzoGrackleStatusQuery>,
) -> Response {
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "TRUE" | "yes" | "YES")
    );
    let candidates = enzo_grackle_probe_candidates(&state);
    match tokio::task::spawn_blocking(move || {
        let refs: Vec<(&str, bool)> = candidates
            .iter()
            .map(|(p, iso)| (p.as_str(), *iso))
            .collect();
        probe_enzo_grackle_status_with_candidates(&refs, force_refresh)
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Enzo/Grackle status probe failed: {e}") })),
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
            "cgs-enzo-grackle-api-test-{}",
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
    async fn enzo_grackle_run_supports_presets_and_explicit_null_preset() {
        let (app, tmp) = test_app();

        // 1. Valid preset request
        let req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "pop3_minihalo" }).to_string(),
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["preset_id"], "pop3_minihalo");
        assert!(val["cooling_curve"].as_array().unwrap().len() >= 90);
        assert!(val["collapse_track"].as_array().unwrap().len() >= 80);
        assert!(val["amr_levels"].as_array().unwrap().len() >= 10);
        assert!(val["enzo_param"].as_str().unwrap().contains("use_grackle"));
        assert!(val["run_grackle_py"]
            .as_str()
            .unwrap()
            .contains("from pygrackle import chemistry_data"));
        assert!(val["bibtex"].as_str().unwrap().contains("Bryan2014"));

        // 2. Explicit preset: null preserves custom parameters without overwriting with preset_id
        let custom_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": null,
                    "redshift": 12.5,
                    "j21_lw": 500.0,
                    "log10_z_solar": -3.0,
                    "metal_cooling": true,
                    "max_amr_level": 12
                })
                .to_string(),
            ))
            .unwrap();
        let custom_resp = app.clone().oneshot(custom_req).await.unwrap();
        assert_eq!(custom_resp.status(), StatusCode::OK);
        let custom_bytes = custom_resp.into_body().collect().await.unwrap().to_bytes();
        let custom_val: serde_json::Value = serde_json::from_slice(&custom_bytes).unwrap();
        assert!(custom_val["preset_id"].is_null());
        assert_eq!(custom_val["redshift"], 12.5);
        assert_eq!(custom_val["j21_lw"], 500.0);
        assert_eq!(custom_val["amr_levels"].as_array().unwrap().len(), 13);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_run_rejects_non_object_json_and_unknown_presets() {
        let (app, tmp) = test_app();

        // Non-object JSON array -> 400
        let arr_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("[1, 2, 3]"))
            .unwrap();
        let arr_resp = app.clone().oneshot(arr_req).await.unwrap();
        assert_eq!(arr_resp.status(), StatusCode::BAD_REQUEST);

        // Non-object JSON scalar -> 400
        let str_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from("\"hello\""))
            .unwrap();
        let str_resp = app.clone().oneshot(str_req).await.unwrap();
        assert_eq!(str_resp.status(), StatusCode::BAD_REQUEST);

        // Unknown non-empty preset -> 400
        let bad_preset_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({ "preset": "totally_invalid_preset" }).to_string(),
            ))
            .unwrap();
        let bad_preset_resp = app.clone().oneshot(bad_preset_req).await.unwrap();
        assert_eq!(bad_preset_resp.status(), StatusCode::BAD_REQUEST);

        // Unknown / misspelled JSON key -> 400
        let unknown_key_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "pop3_minihalo",
                    "temperature_kk": 500.0
                })
                .to_string(),
            ))
            .unwrap();
        let unknown_key_resp = app.clone().oneshot(unknown_key_req).await.unwrap();
        assert_eq!(unknown_key_resp.status(), StatusCode::BAD_REQUEST);
        let unknown_key_bytes = unknown_key_resp.into_body().collect().await.unwrap().to_bytes();
        let unknown_key_val: serde_json::Value = serde_json::from_slice(&unknown_key_bytes).unwrap();
        assert!(
            unknown_key_val["error"]
                .as_str()
                .unwrap_or("")
                .contains("temperature_kk"),
            "Error message should identify the unknown key: {unknown_key_val}"
        );

        // Unsupported primordial_chemistry = 3 (12-species + D/HD) -> 400
        let bad_chem_req = Request::builder()
            .method("POST")
            .uri("/api/toolkits/enzo-grackle/run")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "pop3_minihalo",
                    "primordial_chemistry": 3
                })
                .to_string(),
            ))
            .unwrap();
        let bad_chem_resp = app.clone().oneshot(bad_chem_req).await.unwrap();
        assert_eq!(bad_chem_resp.status(), StatusCode::BAD_REQUEST);
        let bad_chem_bytes = bad_chem_resp.into_body().collect().await.unwrap().to_bytes();
        let bad_chem_val: serde_json::Value = serde_json::from_slice(&bad_chem_bytes).unwrap();
        assert!(
            bad_chem_val["error"]
                .as_str()
                .unwrap_or("")
                .contains("primordial_chemistry"),
            "Error message should identify unsupported primordial_chemistry: {bad_chem_val}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_status_is_fast_and_never_exposes_host_paths() {
        let (app, tmp) = test_app();

        let req = Request::builder()
            .method("GET")
            .uri("/api/toolkits/enzo-grackle/status")
            .body(Body::empty())
            .unwrap();
        let resp = app.oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let raw_text = String::from_utf8_lossy(&bytes);
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["toolkit"], "enzo-grackle");
        assert_eq!(val["native_available"], true);
        assert!(val.get("python_executable").is_none());
        assert!(!raw_text.contains("/usr/"), "Must not leak host paths: {raw_text}");
        assert!(!raw_text.contains("/home/"), "Must not leak host paths: {raw_text}");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_run_rejects_wrong_type_negative_and_non_finite_inputs() {
        let (app, tmp) = test_app();

        for payload in [
            serde_json::json!({ "preset": "pop3_minihalo", "redshift": "abc" }),
            serde_json::json!({ "preset": "pop3_minihalo", "max_amr_level": -1 }),
            serde_json::json!({ "preset": "pop3_minihalo", "uv_background": "yes" }),
            serde_json::json!({ "preset": "pop3_minihalo", "run_name": 12345 }),
            serde_json::json!({ "preset": "pop3_minihalo", "root_grid_dim": -64 }),
        ] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/toolkits/enzo-grackle/run")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 BAD_REQUEST for invalid payload: {payload}"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn enzo_grackle_status_uses_managed_cgm_env_supports_refresh_and_honors_backend_mode() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-managed-cgm-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("managed_envs");
        std::fs::create_dir_all(&envs_root).unwrap();
        std::fs::set_permissions(&envs_root, std::fs::Permissions::from_mode(0o700)).unwrap();

        let env_dir = "abcdef0123456789-fedcba9876543210";
        let cgm_group = envs_root.join("envs").join("cgm");
        let cgm_bin = cgm_group.join(env_dir).join("venv").join("bin");
        std::fs::create_dir_all(&cgm_bin).unwrap();
        let fake_py = cgm_bin.join("python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"pygrackle\":null,\"yt\":\"4.4.4\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::fs::write(cgm_group.join("current"), format!("{env_dir}\n")).unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        // 1. Managed cgm env probe detects yt 4.4.4 and no pygrackle
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/enzo-grackle/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let v1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        if std::env::var_os("CGS_PYTHON")
            .map(|v| v.to_string_lossy().trim().is_empty())
            .unwrap_or(true)
        {
            assert_eq!(v1["yt_available"], true);
            assert_eq!(v1["yt_version"], "4.4.4");
            assert_eq!(v1["pygrackle_available"], false);
        }
        assert!(v1.get("python_executable").is_none());

        // 2. Setting backend mode to `upstream` when pygrackle/enzo is absent returns 503 on /run
        let mode_up = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "enzo-grackle", "mode": "upstream" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_up.status(), StatusCode::OK);

        if !v1["external_bridge_ready"].as_bool().unwrap_or(false) {
            let run_up = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/enzo-grackle/run")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("{}"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(run_up.status(), StatusCode::SERVICE_UNAVAILABLE);
        }

        // 3. Switching mode to `preview` allows native Rust run to return 200
        let mode_prev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/backends/mode")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "id": "enzo-grackle", "mode": "preview" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(mode_prev.status(), StatusCode::OK);

        let run_prev = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/enzo-grackle/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_prev.status(), StatusCode::OK);

        // 4. Update fake python to report gracklepy 3.2.1; ?refresh=1 bypasses cache
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"pygrackle\":\"3.2.1\",\"yt\":\"4.4.4\"}'\n",
        )
        .unwrap();
        let r2 = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/enzo-grackle/status?refresh=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        let b2 = r2.into_body().collect().await.unwrap().to_bytes();
        let v2: serde_json::Value = serde_json::from_slice(&b2).unwrap();
        if std::env::var_os("CGS_PYTHON")
            .map(|v| v.to_string_lossy().trim().is_empty())
            .unwrap_or(true)
        {
            assert_eq!(v2["pygrackle_available"], true);
            assert_eq!(v2["pygrackle_version"], "3.2.1");
            assert_eq!(v2["external_bridge_ready"], true);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn enzo_grackle_upstream_confines_paths_and_reports_honest_provenance() {
        let (app, tmp) = test_app();

        // 1. Default /run returns honest Analytical Preview provenance
        let run_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/enzo-grackle/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(run_resp.status(), StatusCode::OK);
        let run_val: serde_json::Value = serde_json::from_slice(
            &run_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(run_val["engine_mode"], "analytical_preview");
        assert_eq!(run_val["upstream_executed"], false);
        assert_eq!(run_val["compiled_enzo_binary_used"], false);
        assert_eq!(run_val["env_group"], "cgm");

        // 2. /upstream rejects traversal upload_ref, leading-dash dataset_path, and outside-root paths
        for bad in [
            serde_json::json!({ "upload_ref": "upload://enzo-grackle/../secret/enzo.param" }),
            serde_json::json!({ "upload_ref": "upload://other/123/enzo.param" }),
            serde_json::json!({ "dataset_path": "-evil.hdf5" }),
            serde_json::json!({ "dataset_path": "/etc/hosts" }),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/toolkits/enzo-grackle/upstream")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(bad.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for invalid enzo-grackle upstream payload {bad}"
            );
        }

        // 3. When a .param card is supplied without explicit overrides, build_enzo_worker_payload
        // omits defaulted chemistry fields so _merge_enzo_param_cards() preserves card values.
        let req_default = cgs_core::enzo_grackle_toolkit::EnzoGrackleRequest::default();
        let ds = (tmp.join("sim.param"), "sim.param".to_string());
        let mut only_z = std::collections::HashSet::new();
        only_z.insert("redshift".to_string());
        let p_param = super::build_enzo_worker_payload(&req_default, Some(&ds), &only_z);
        let p_obj = p_param["params"].as_object().unwrap();
        assert!(p_obj.contains_key("redshift"));
        assert!(!p_obj.contains_key("primordial_chemistry"));
        assert!(!p_obj.contains_key("metal_cooling"));
        assert!(!p_obj.contains_key("uv_background"));
        assert!(!p_obj.contains_key("j21_lw"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
