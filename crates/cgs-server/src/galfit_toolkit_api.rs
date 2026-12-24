//! Axum HTTP handlers for the GALFIT / `statmorph` 2D Morphology Studio:
//! - `POST /api/toolkits/galfit/run`: Runs the native Rust 2D multi-component elliptical
//!   Sérsic + exponential disk LM fitter + CAS / Gini–M20 diagnostics, and dispatches to
//!   the real `uv`-managed `statmorph` Python companion (`scripts/upstream_mcmc_sim_worker.py`,
//!   `sed` env) when `BackendExecutionMode::Upstream`, `prefer_upstream=true`,
//!   `engine_mode="upstream"`, or a confined `image_path` (in non-preview mode) is supplied.
//!   Always distinguishes the `statmorph` Python companion (`upstream_statmorph (<ver>)`,
//!   `compiled_galfit_binary_used: false`) from the external compiled `galfit` C binary.
//! - `POST /api/toolkits/galfit/upstream`: Dedicated upstream `statmorph` companion endpoint.

use crate::cosmo_igm_upstream::{prefer_upstream_from_request, run_managed_python_worker_value};
use crate::{backends_api::BackendExecutionMode, security, upstream_runner, AppState};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{GalfitToolkitRequest, GalfitToolkitResponse};
use std::path::PathBuf;

const ALLOWED_GALFIT_IMAGE_EXTENSIONS: &[&str] =
    &[".fits", ".fit", ".csv", ".tsv", ".txt", ".dat", ".ecsv"];

fn resolve_confined_galfit_image(
    state: &AppState,
    raw: &serde_json::Value,
) -> Result<Option<PathBuf>, String> {
    let raw_path = match raw
        .get("image_path")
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
            "'{label}' must be a regular file for upstream statmorph"
        ));
    }
    let lower = canonical
        .file_name()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if !ALLOWED_GALFIT_IMAGE_EXTENSIONS
        .iter()
        .any(|ext| lower.ends_with(ext))
    {
        return Err(format!(
            "'{label}' has an unsupported extension for upstream statmorph; expected a 2D FITS (.fits/.fit) or numeric grid (.csv/.tsv/.txt/.dat/.ecsv)"
        ));
    }
    Ok(Some(canonical))
}

fn build_galfit_worker_payload(
    req: &GalfitToolkitRequest,
    raw: &serde_json::Value,
    image_path: Option<&PathBuf>,
    shown: &cgs_core::galfit_toolkit::GalfitToolkitResponse,
) -> serde_json::Value {
    let (file_path_val, filename_val) = match image_path {
        Some(p) => (
            serde_json::json!(p.to_string_lossy()),
            serde_json::json!(p
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("cutout.fits")),
        ),
        None => (serde_json::Value::Null, serde_json::Value::Null),
    };
    let mut params = serde_json::json!({
        "preset": req.preset.as_deref().unwrap_or("exp_disk_n1"),
        "psf_fwhm_px": req.psf_fwhm_px,
        "snr": req.snr,
        "gain": raw.get("gain").and_then(|v| v.as_f64()),
    });
    if image_path.is_none() {
        // statmorph measures the image on screen; its worker's own preset image is another realisation.
        if let Some(obj) = params.as_object_mut() {
            obj.insert("inline_image".to_string(), serde_json::json!(shown.data_image));
            obj.insert("width".to_string(), serde_json::json!(shown.width));
            obj.insert("height".to_string(), serde_json::json!(shown.height));
            // The galaxy fills the frame, so the median the worker would subtract is not the sky.
            obj.insert("sky_level".to_string(), serde_json::json!(shown.fitted_model.sky_level));
            obj.insert("psf_fwhm_px".to_string(), serde_json::json!(shown.psf_fwhm_px));
        }
    }
    serde_json::json!({
        "file_path": file_path_val,
        "filename": filename_val,
        "params": params,
    })
}

fn extract_statmorph_version(worker_out: &serde_json::Value) -> String {
    if let Some(ver) = worker_out
        .get("upstream_version")
        .or_else(|| worker_out.get("result").and_then(|r| r.get("statmorph_version")))
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
    {
        return ver.to_string();
    }
    if let Some(pkgs) = worker_out.get("packages").and_then(|v| v.as_array()) {
        for pkg in pkgs {
            if pkg.get("name").and_then(|v| v.as_str()) == Some("statmorph") {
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

fn galfit_worker_error_reason(worker_out: &serde_json::Value) -> String {
    worker_out
        .get("warnings")
        .and_then(|v| v.as_array())
        .and_then(|arr| arr.first())
        .and_then(|v| v.as_str())
        .or_else(|| worker_out.get("error").and_then(|v| v.as_str()))
        .unwrap_or("statmorph/astropy not installed in managed 'sed' environment (compiled GALFIT C binary is external/user-installed only)")
        .to_string()
}

fn attach_galfit_preview_provenance(
    payload: &GalfitToolkitResponse,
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
                    serde_json::json!("Analytical Preview (cgs-core::galfit_toolkit)"),
                );
                obj.insert(
                    "compiled_galfit_binary_used".to_string(),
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

fn attach_galfit_compiled_binary_provenance(
    payload: &GalfitToolkitResponse,
    report: &cgs_core::galfit_toolkit::GalfitBinaryExecutionReport,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let ver = report
        .version
        .clone()
        .unwrap_or_else(|| "local".to_string());
    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
    obj.insert(
        "engine_used".to_string(),
        serde_json::json!(format!("upstream_galfit_binary ({ver})")),
    );
    obj.insert("upstream_package".to_string(), serde_json::json!("galfit"));
    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
    obj.insert(
        "compiled_galfit_binary_used".to_string(),
        serde_json::json!(true),
    );
    obj.insert(
        "galfit_binary_label".to_string(),
        serde_json::json!(report.binary_label),
    );
    obj.insert(
        "provenance_note".to_string(),
        serde_json::json!(format!(
            "Executed real local compiled GALFIT binary ('{}') on galfit.feedme in an isolated temp workspace and parsed {} component(s) (distinct from statmorph Python companion).",
            report.binary_label, report.parsed_components
        )),
    );
    Some((StatusCode::OK, Json(out_val)).into_response())
}

fn attach_galfit_upstream_provenance(
    payload: &GalfitToolkitResponse,
    worker_out: &serde_json::Value,
) -> Option<Response> {
    let mut out_val = serde_json::to_value(payload).ok()?;
    let obj = out_val.as_object_mut()?;
    let ver = extract_statmorph_version(worker_out);
    obj.insert("engine_mode".to_string(), serde_json::json!("upstream"));
    obj.insert(
        "engine_used".to_string(),
        serde_json::json!(format!("upstream_statmorph ({ver})")),
    );
    obj.insert(
        "upstream_package".to_string(),
        serde_json::json!("statmorph"),
    );
    obj.insert("upstream_version".to_string(), serde_json::json!(ver));
    obj.insert(
        "compiled_galfit_binary_used".to_string(),
        serde_json::json!(false),
    );
    obj.insert(
        "provenance_note".to_string(),
        serde_json::json!(format!(
            "Executed real upstream statmorph {ver} Python companion in managed 'sed' environment; compiled GALFIT C binary is external/user-installed only (not executed)."
        )),
    );
    obj.insert(
        "upstream_result".to_string(),
        worker_out["result"].clone(),
    );
    if let Some(eg) = worker_out.get("env_group") {
        obj.insert("env_group".to_string(), eg.clone());
    }
    Some((StatusCode::OK, Json(out_val)).into_response())
}

/// `POST /api/toolkits/galfit/run` — Run the GALFIT / `statmorph` 2D Morphology Studio.
pub async fn galfit_toolkit_run_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "galfit request body must be a JSON object" })),
        )
            .into_response();
    }

    let confined_image = match resolve_confined_galfit_image(&state, &raw) {
        Ok(p) => p,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let mode = crate::toolkit_guard::backend_mode(&state, "galfit");
    let want_upstream = prefer_upstream_from_request(mode, &raw)
        || (confined_image.is_some() && mode != BackendExecutionMode::Preview);

    let req = match serde_json::from_value::<GalfitToolkitRequest>(raw.clone()) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("Invalid GALFIT request payload: {e}") })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let payload = match tokio::task::spawn_blocking(move || cgs_core::run_galfit_toolkit(&req)).await
    {
        Ok(Ok(resp)) => resp,
        Ok(Err(msg)) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
        Err(join_err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("GALFIT task failed: {join_err}") })),
            )
                .into_response();
        }
    };

    if want_upstream {
        let prefer_compiled_galfit = raw
            .get("prefer_compiled_galfit")
            .and_then(|v| v.as_bool())
            .unwrap_or(false)
            || raw
                .get("engine_mode")
                .and_then(|v| v.as_str())
                .map(|s| s.eq_ignore_ascii_case("upstream_galfit"))
                .unwrap_or(false);
        let prefer_statmorph = raw
            .get("prefer_statmorph")
            .and_then(|v| v.as_bool())
            .unwrap_or(false);

        // 1. Prefer real local compiled `galfit` C binary (`GALFIT_EXE` or `PATH`) when present
        //    (unless caller explicitly asked for the `statmorph` Python companion).
        if !prefer_statmorph {
            if let Some(galfit_bin) = cgs_core::galfit_toolkit::resolve_galfit_binary() {
                let mut payload_for_bin = payload.clone();
                let confined_for_bin = confined_image.clone();
                let bin_res = tokio::task::spawn_blocking(move || {
                    let r = cgs_core::galfit_toolkit::execute_local_galfit_binary(
                        &galfit_bin,
                        &mut payload_for_bin,
                        confined_for_bin.as_deref(),
                        cgs_core::galfit_toolkit::LOCAL_GALFIT_TIMEOUT,
                    );
                    (payload_for_bin, r)
                })
                .await;
                match bin_res {
                    Ok((updated_payload, Ok(report))) => {
                        if let Some(resp) =
                            attach_galfit_compiled_binary_provenance(&updated_payload, &report)
                        {
                            return resp;
                        }
                    }
                    Ok((_, Err(reason))) if prefer_compiled_galfit => {
                        if mode == BackendExecutionMode::Upstream {
                            return (
                                StatusCode::SERVICE_UNAVAILABLE,
                                Json(serde_json::json!({
                                    "error": format!("Compiled GALFIT binary execution failed in 'upstream' mode: {reason}"),
                                    "engine_mode": "analytical_preview",
                                    "compiled_galfit_binary_used": false,
                                })),
                            )
                                .into_response();
                        }
                        return attach_galfit_preview_provenance(&payload, Some(&reason));
                    }
                    _ => {
                        // Fall through to statmorph Python companion when compiled binary was not forced
                    }
                }
            } else if prefer_compiled_galfit {
                let reason =
                    "No local compiled GALFIT binary detected on GALFIT_EXE or PATH; showing Analytical Preview.";
                if mode == BackendExecutionMode::Upstream {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(serde_json::json!({
                            "error": format!("Compiled GALFIT binary unavailable in 'upstream' mode: {reason}"),
                            "engine_mode": "analytical_preview",
                            "compiled_galfit_binary_used": false,
                        })),
                    )
                        .into_response();
                }
                return attach_galfit_preview_provenance(&payload, Some(reason));
            }
        }

        // 2. Dispatch to the `uv`-managed `statmorph` Python companion (`compiled_galfit_binary_used: false`).
        let worker_payload =
            build_galfit_worker_payload(&req_for_worker, &raw, confined_image.as_ref(), &payload);
        let (status, worker_out) = run_managed_python_worker_value(
            &state,
            "galfit",
            "upstream_mcmc_sim_worker.py",
            &["--mode", "run", "--toolkit", "galfit"],
            worker_payload,
        )
        .await;
        if status == StatusCode::OK
            && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
        {
            if let Some(resp) = attach_galfit_upstream_provenance(&payload, &worker_out) {
                return resp;
            }
        } else {
            let reason = galfit_worker_error_reason(&worker_out);
            if mode == BackendExecutionMode::Upstream {
                return (
                    StatusCode::SERVICE_UNAVAILABLE,
                    Json(serde_json::json!({
                        "error": format!("Upstream statmorph companion execution did not succeed in 'upstream' mode: {reason}"),
                        "engine_mode": "analytical_preview",
                        "compiled_galfit_binary_used": false,
                    })),
                )
                    .into_response();
            }
            return attach_galfit_preview_provenance(&payload, Some(&reason));
        }
    }

    attach_galfit_preview_provenance(&payload, None)
}

/// `POST /api/toolkits/galfit/upstream` — Execute the real `uv`-managed `statmorph`
/// Python companion (`sed` env) for non-parametric morphology and Sérsic diagnostics.
pub async fn galfit_upstream_handler(
    State(state): State<AppState>,
    Json(raw): Json<serde_json::Value>,
) -> Response {
    if !raw.is_object() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "ok": false,
                "engine_mode": "analytical_preview",
                "error": "galfit upstream request body must be a JSON object"
            })),
        )
            .into_response();
    }

    let confined_image = match resolve_confined_galfit_image(&state, &raw) {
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

    let req = match serde_json::from_value::<GalfitToolkitRequest>(raw.clone()) {
        Ok(r) => r,
        Err(e) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": format!("Invalid GALFIT request payload: {e}")
                })),
            )
                .into_response();
        }
    };

    let req_for_worker = req.clone();
    let payload = match tokio::task::spawn_blocking(move || cgs_core::run_galfit_toolkit(&req)).await
    {
        Ok(Ok(resp)) => resp,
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
        Err(join_err) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "ok": false,
                    "engine_mode": "analytical_preview",
                    "error": format!("GALFIT task failed: {join_err}")
                })),
            )
                .into_response();
        }
    };

    let prefer_compiled_galfit = raw
        .get("prefer_compiled_galfit")
        .and_then(|v| v.as_bool())
        .unwrap_or(false)
        || raw
            .get("engine_mode")
            .and_then(|v| v.as_str())
            .map(|s| s.eq_ignore_ascii_case("upstream_galfit"))
            .unwrap_or(false);
    let prefer_statmorph = raw
        .get("prefer_statmorph")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    if !prefer_statmorph {
        if let Some(galfit_bin) = cgs_core::galfit_toolkit::resolve_galfit_binary() {
            let mut payload_for_bin = payload.clone();
            let confined_for_bin = confined_image.clone();
            let bin_res = tokio::task::spawn_blocking(move || {
                let r = cgs_core::galfit_toolkit::execute_local_galfit_binary(
                    &galfit_bin,
                    &mut payload_for_bin,
                    confined_for_bin.as_deref(),
                    cgs_core::galfit_toolkit::LOCAL_GALFIT_TIMEOUT,
                );
                (payload_for_bin, r)
            })
            .await;
            match bin_res {
                Ok((updated_payload, Ok(report))) => {
                    if let Some(resp) =
                        attach_galfit_compiled_binary_provenance(&updated_payload, &report)
                    {
                        return resp;
                    }
                }
                Ok((_, Err(reason))) if prefer_compiled_galfit => {
                    return (
                        StatusCode::SERVICE_UNAVAILABLE,
                        Json(serde_json::json!({
                            "ok": false,
                            "error": format!("Compiled GALFIT binary execution failed: {reason}"),
                            "engine_mode": "analytical_preview",
                            "upstream_available": false,
                            "compiled_galfit_binary_used": false,
                        })),
                    )
                        .into_response();
                }
                _ => {}
            }
        } else if prefer_compiled_galfit {
            return (
                StatusCode::SERVICE_UNAVAILABLE,
                Json(serde_json::json!({
                    "ok": false,
                    "error": "No local compiled GALFIT binary detected on GALFIT_EXE or PATH.",
                    "engine_mode": "analytical_preview",
                    "upstream_available": false,
                    "compiled_galfit_binary_used": false,
                })),
            )
                .into_response();
        }
    }

    let worker_payload =
        build_galfit_worker_payload(&req_for_worker, &raw, confined_image.as_ref(), &payload);
    let (status, worker_out) = run_managed_python_worker_value(
        &state,
        "galfit",
        "upstream_mcmc_sim_worker.py",
        &["--mode", "run", "--toolkit", "galfit"],
        worker_payload,
    )
    .await;

    if status == StatusCode::OK
        && worker_out.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
    {
        if let Some(resp) = attach_galfit_upstream_provenance(&payload, &worker_out) {
            return resp;
        }
    }

    let reason = galfit_worker_error_reason(&worker_out);
    (
        StatusCode::SERVICE_UNAVAILABLE,
        Json(serde_json::json!({
            "ok": false,
            "error": format!("Upstream statmorph companion execution unavailable: {reason}"),
            "engine_mode": "analytical_preview",
            "upstream_available": false,
            "compiled_galfit_binary_used": false,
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

    #[test]
    fn statmorph_gets_the_image_on_screen() {
        let req: super::GalfitToolkitRequest = serde_json::from_value(serde_json::json!({"preset": "exp_disk_n1"})).unwrap();
        let shown = cgs_core::run_galfit_toolkit(&req).unwrap();
        let p = super::build_galfit_worker_payload(&req, &serde_json::json!({}), None, &shown);
        assert_eq!(p["params"]["inline_image"], serde_json::json!(shown.data_image));
        assert_eq!((p["params"]["width"].as_u64(), p["params"]["height"].as_u64()), (Some(shown.width as u64), Some(shown.height as u64)));
        assert_eq!(p["params"]["sky_level"], serde_json::json!(shown.fitted_model.sky_level));
        assert_eq!(p["params"]["psf_fwhm_px"], serde_json::json!(shown.psf_fwhm_px));
        let file = std::path::PathBuf::from("/data/cutout.fits");
        let p = super::build_galfit_worker_payload(&req, &serde_json::json!({}), Some(&file), &shown);
        assert!(p["params"].get("inline_image").is_none(), "an uploaded file is measured itself");
    }

    #[tokio::test]
    async fn galfit_rejects_non_object_and_path_traversal_and_sets_preview_provenance() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-galfit-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // 1. Non-object payloads rejected on both /run and /upstream
        for uri in ["/api/toolkits/galfit/run", "/api/toolkits/galfit/upstream"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from("[1,2,3]"))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "uri={uri}");
        }

        // 2. Unconfined image_path rejected with 400
        let bad_path_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/galfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "image_path": "/etc/passwd" }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_path_resp.status(), StatusCode::BAD_REQUEST);

        // 3. Default /run returns honest Analytical Preview provenance
        let ok_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/toolkits/galfit/run")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({ "preset": "exp_disk_n1", "prefer_upstream": false }).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let bytes = ok_resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(val["engine_mode"], "analytical_preview");
        assert_eq!(
            val["engine_used"],
            "Analytical Preview (cgs-core::galfit_toolkit)"
        );
        assert_eq!(val["compiled_galfit_binary_used"], false);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    fn galfit_env_lock() -> &'static tokio::sync::Mutex<()> {
        static LOCK: std::sync::OnceLock<tokio::sync::Mutex<()>> = std::sync::OnceLock::new();
        LOCK.get_or_init(|| tokio::sync::Mutex::new(()))
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn galfit_run_and_upstream_dispatch_statmorph_companion_honestly() {
        use std::os::unix::fs::PermissionsExt;
        use std::sync::Arc;

        let _env_guard = galfit_env_lock().lock().await;

        if std::env::var_os("CGS_PYTHON")
            .is_some_and(|v| !v.to_string_lossy().trim().is_empty())
        {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galfit-statmorph-mock-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let envs_root = tmp.join("envs_root");
        let env_ready_name = "1111111122222222-3333333344444444";
        let venv_bin = envs_root
            .join("envs")
            .join("sed")
            .join(env_ready_name)
            .join("venv")
            .join("bin");
        std::fs::create_dir_all(&venv_bin).unwrap();
        let fake_py = venv_bin.join("python");
        std::fs::write(
            &fake_py,
            r#"#!/bin/sh
cat <<'EOF'
{"engine_mode":"upstream","upstream_available":true,"upstream_package":"statmorph","upstream_version":"0.7.3","compiled_galfit_binary_used":false,"env_group":"sed","packages":[{"name":"statmorph","installed":true,"version":"0.7.3"}],"warnings":[],"result":{"engine":"statmorph","statmorph_version":"0.7.3","compiled_galfit_binary_used":false,"gini":0.52,"m20":-1.75,"concentration":3.1,"asymmetry":0.04,"sersic_n":1.02}}
EOF
"#,
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();
        std::fs::write(
            envs_root.join("envs").join("sed").join("current"),
            format!("{env_ready_name}\n"),
        )
        .unwrap();

        let mut state = AppState::new(tmp.clone(), tmp.join("ui"));
        state.envs = Arc::new(crate::envs::EnvsManager::new(
            Some(envs_root.clone()),
            crate::envs::bundled_groups(),
        ));
        let app = build_router(state);

        for (uri, body) in [
            (
                "/api/toolkits/galfit/run",
                serde_json::json!({ "preset": "exp_disk_n1", "prefer_upstream": true }),
            ),
            (
                "/api/toolkits/galfit/upstream",
                serde_json::json!({ "preset": "exp_disk_n1" }),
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
            assert_eq!(val["engine_used"], "upstream_statmorph (0.7.3)", "uri={uri}");
            assert_eq!(val["upstream_package"], "statmorph", "uri={uri}");
            assert_eq!(val["upstream_version"], "0.7.3", "uri={uri}");
            assert_eq!(val["compiled_galfit_binary_used"], false, "uri={uri}");
            assert!(
                val["provenance_note"]
                    .as_str()
                    .unwrap_or("")
                    .contains("statmorph 0.7.3"),
                "uri={uri}"
            );
            assert_eq!(val["upstream_result"]["sersic_n"], 1.02, "uri={uri}");
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn galfit_compiled_binary_bridge_sets_distinct_provenance_from_statmorph() {
        use std::os::unix::fs::PermissionsExt;

        let _env_guard = galfit_env_lock().lock().await;
        struct EnvRestore(Option<std::ffi::OsString>);
        impl Drop for EnvRestore {
            fn drop(&mut self) {
                match self.0.take() {
                    Some(v) => std::env::set_var("GALFIT_EXE", v),
                    None => std::env::remove_var("GALFIT_EXE"),
                }
            }
        }
        let _restore = EnvRestore(std::env::var_os("GALFIT_EXE"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galfit-compiled-bin-api-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let mock_bin = tmp.join("galfit");
        std::fs::write(
            &mock_bin,
            r#"#!/bin/sh
set -e
test "$1" = "galfit.feedme"
echo "GALFIT Version 3.0.5"
cat > galfit.01 <<'EOF'
# Chi^2/nu = 1.055
0) sersic
1) 33.0 33.0 1 1
3) 14.90 1
4) 8.80 1
5) 1.42 1
9) 0.68 1
10) 25.0 1
0) sky
1) 1.25 1
EOF
"#,
        )
        .unwrap();
        std::fs::set_permissions(&mock_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("GALFIT_EXE", &mock_bin);

        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        for (uri, body) in [
            (
                "/api/toolkits/galfit/run",
                serde_json::json!({ "preset": "exp_disk_n1", "prefer_upstream": true }),
            ),
            (
                "/api/toolkits/galfit/upstream",
                serde_json::json!({ "preset": "exp_disk_n1", "prefer_compiled_galfit": true }),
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
            let raw_text = String::from_utf8(bytes.to_vec()).unwrap();
            assert!(
                !raw_text.contains(tmp.to_str().unwrap()),
                "response must never expose raw GALFIT_EXE path"
            );
            let val: serde_json::Value = serde_json::from_str(&raw_text).unwrap();
            assert_eq!(val["engine_mode"], "upstream", "uri={uri}");
            assert_eq!(val["engine_used"], "upstream_galfit_binary (3.0.5)", "uri={uri}");
            assert_eq!(val["upstream_package"], "galfit", "uri={uri}");
            assert_eq!(val["compiled_galfit_binary_used"], true, "uri={uri}");
            assert_eq!(val["galfit_binary_label"], "galfit", "uri={uri}");
            assert!((val["fitted_model"]["sersic"]["n"].as_f64().unwrap() - 1.42).abs() < 1e-6);
            assert!((val["fit_stats"]["reduced_chi2"].as_f64().unwrap() - 1.055).abs() < 1e-6);
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn galfit_rejects_directory_and_symlink_escape_image_path() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs_galfit_sec_test_{}_{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let fake_dir = tmp.join("not_a_file.fits");
        std::fs::create_dir_all(&fake_dir).unwrap();

        let state = AppState::new(tmp.clone(), tmp.join("ui"));
        let app = build_router(state);

        // Directory with .fits suffix must be rejected with 400
        for uri in ["/api/toolkits/galfit/run", "/api/toolkits/galfit/upstream"] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(
                            serde_json::json!({ "image_path": fake_dir.to_string_lossy() })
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
            let escape_link = tmp.join("escape.fits");
            std::os::unix::fs::symlink("/etc/passwd", &escape_link).unwrap();
            for uri in ["/api/toolkits/galfit/run", "/api/toolkits/galfit/upstream"] {
                let resp = app
                    .clone()
                    .oneshot(
                        Request::builder()
                            .method("POST")
                            .uri(uri)
                            .header(header::CONTENT_TYPE, "application/json")
                            .body(Body::from(
                                serde_json::json!({ "image_path": escape_link.to_string_lossy() })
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
