//! Axum HTTP handlers for Wave 54A (GitHub Issue #220) — Automated Blind
//! Absorption-Line Finder, Doublet Identifier & BIC Multi-Component Voigt Fitter:
//!
//! - `POST /api/spectra/blind-find`
//! - `POST /api/spectra/auto-deblend`
//! - `GET  /api/spectra/finder-presets`
//! - `POST /api/spectra/finder-export` (CSV & ApJ `deluxetable*` LaTeX)

use crate::AppState;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::kernel_ray::{EstimatorRecord, RayEstimator};
use cgs_core::voigt::DEFAULT_B_TURB_KMS;
use cgs_core::blind_finder::{
    auto_deblend_voigt, builtin_finder_presets, format_blind_finder_apj_latex,
    format_blind_finder_csv, run_blind_finder, synthesize_active_sightline_spectrum,
    AutoDeblendRequest, BlindFindRequest, FinderExportPayload, FinderPresetInfo,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

const MAX_BLIND_SPECTRUM_PIXELS: usize = 131_072;
const MAX_BLIND_TEXT_BYTES: usize = 2 * 1024 * 1024;
const MAX_BLIND_PRESET_BYTES: usize = 128;
const MAX_BLIND_OBJECT_NAME_BYTES: usize = 512;
const MAX_BLIND_INSTRUMENT_BYTES: usize = 256;
const MAX_BLIND_LINE_ID_BYTES: usize = 64;
const MAX_BLIND_LABEL_BYTES: usize = 128;
const MAX_BLIND_RESOLVING_POWER: f64 = 1.0e7;
const MAX_BLIND_SIGMA_THRESH: f64 = 100.0;
const MAX_BLIND_VEL_TOL_KMS: f64 = 5_000.0;
const MAX_BLIND_V_WINDOW_KMS: f64 = 20_000.0;
const MAX_BLIND_REDSHIFT: f64 = 20.0;
const MAX_BLIND_DELTA_BIC: f64 = 1_000.0;
const MAX_BLIND_POLY_ORDER: usize = 10;
const MAX_BLIND_COMPONENTS: usize = 6;
const MAX_EXPORT_FORMAT_BYTES: usize = 32;
const MAX_EXPORT_SYSTEMS: usize = 256;
const MAX_EXPORT_MATCHED_LINES_PER_SYSTEM: usize = 256;
const MAX_EXPORT_COMPONENTS: usize = 256;
const MAX_EXPORT_BIC_POINTS: usize = 64;

fn validate_opt_str_len(opt: Option<&str>, max_bytes: usize, label: &str) -> Result<(), String> {
    if let Some(s) = opt {
        if s.len() > max_bytes {
            return Err(format!("{label} exceeds {max_bytes} byte limit"));
        }
    }
    Ok(())
}

fn validate_finite_slice(vals: &[f64], label: &str, require_positive: bool) -> Result<(), String> {
    for &v in vals {
        if !v.is_finite() {
            return Err(format!("{label} must contain only finite values"));
        }
        if require_positive && v <= 0.0 {
            return Err(format!("{label} must contain only positive values"));
        }
    }
    Ok(())
}

fn validate_blind_find_request(req: &BlindFindRequest) -> Result<(), String> {
    validate_opt_str_len(req.preset.as_deref(), MAX_BLIND_PRESET_BYTES, "preset")?;
    check_preset(req.preset.as_deref())?;
    validate_opt_str_len(
        req.object_name.as_deref(),
        MAX_BLIND_OBJECT_NAME_BYTES,
        "object_name",
    )?;
    validate_opt_str_len(req.text.as_deref(), MAX_BLIND_TEXT_BYTES, "text")?;

    if req.wave_a.len() > MAX_BLIND_SPECTRUM_PIXELS
        || req.flux_raw.len() > MAX_BLIND_SPECTRUM_PIXELS
        || req.flux_err.len() > MAX_BLIND_SPECTRUM_PIXELS
    {
        return Err(format!(
            "Spectrum arrays exceed {MAX_BLIND_SPECTRUM_PIXELS} pixel limit"
        ));
    }
    if req.wave_a.is_empty() && req.flux_raw.is_empty() {
        if !req.flux_err.is_empty() {
            return Err("flux_err provided without wave_a and flux_raw".to_string());
        }
    } else if req.wave_a.len() != req.flux_raw.len() {
        return Err("wave_a and flux_raw must have identical lengths".to_string());
    } else if !req.flux_err.is_empty() && req.flux_err.len() != req.wave_a.len() {
        return Err("flux_err must be empty or match wave_a length".to_string());
    } else {
        validate_finite_slice(&req.wave_a, "wave_a", true)?;
        validate_finite_slice(&req.flux_raw, "flux_raw", false)?;
        validate_finite_slice(&req.flux_err, "flux_err", true)?;
    }

    if let Some(r) = req.resolving_power {
        if !r.is_finite() || r <= 0.0 || r > MAX_BLIND_RESOLVING_POWER {
            return Err(format!(
                "resolving_power must be finite and in (0, {MAX_BLIND_RESOLVING_POWER:e}]"
            ));
        }
    }
    if !req.sigma_thresh.is_finite()
        || req.sigma_thresh <= 0.0
        || req.sigma_thresh > MAX_BLIND_SIGMA_THRESH
    {
        return Err(format!(
            "sigma_thresh must be finite and in (0, {MAX_BLIND_SIGMA_THRESH}]"
        ));
    }
    if req.poly_order == 0 || req.poly_order > MAX_BLIND_POLY_ORDER {
        return Err(format!(
            "poly_order must be in [1, {MAX_BLIND_POLY_ORDER}]"
        ));
    }
    if !req.doublet_vel_tol_kms.is_finite()
        || req.doublet_vel_tol_kms <= 0.0
        || req.doublet_vel_tol_kms > MAX_BLIND_VEL_TOL_KMS
    {
        return Err(format!(
            "doublet_vel_tol_kms must be finite and in (0, {MAX_BLIND_VEL_TOL_KMS}]"
        ));
    }
    if req.max_components == 0 || req.max_components > MAX_BLIND_COMPONENTS {
        return Err(format!(
            "max_components must be in [1, {MAX_BLIND_COMPONENTS}]"
        ));
    }
    if !req.delta_bic_threshold.is_finite()
        || req.delta_bic_threshold < 0.0
        || req.delta_bic_threshold > MAX_BLIND_DELTA_BIC
    {
        return Err(format!(
            "delta_bic_threshold must be finite and in [0, {MAX_BLIND_DELTA_BIC}]"
        ));
    }
    Ok(())
}

fn validate_auto_deblend_request(req: &AutoDeblendRequest) -> Result<(), String> {
    let n_transitions = req.line_ids.len().max(req.transitions.len()).max(req.weaker_lines.len());
    if n_transitions > cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS {
        return Err(format!(
            "Too many transitions ({n_transitions}, maximum allowed is {})",
            cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS
        ));
    }
    if req.line_ids.is_empty() && req.transitions.is_empty() {
        return Err("Provide at least one transition line_id or transition spectrum".to_string());
    }
    validate_opt_str_len(req.preset.as_deref(), MAX_BLIND_PRESET_BYTES, "preset")?;
    check_preset(req.preset.as_deref())?;
    validate_opt_str_len(
        req.object_name.as_deref(),
        MAX_BLIND_OBJECT_NAME_BYTES,
        "object_name",
    )?;
    for lid in &req.line_ids {
        if lid.trim().is_empty() {
            return Err("line_ids entries must not be empty".to_string());
        }
        if lid.len() > MAX_BLIND_LINE_ID_BYTES {
            return Err(format!(
                "line_ids entry exceeds {MAX_BLIND_LINE_ID_BYTES} byte limit"
            ));
        }
    }
    if !req.redshift.is_finite() || req.redshift <= -1.0 || req.redshift > MAX_BLIND_REDSHIFT {
        return Err(format!(
            "redshift must be finite and in (-1, {MAX_BLIND_REDSHIFT}]"
        ));
    }
    if let Some(r) = req.resolving_power {
        if !r.is_finite() || r <= 0.0 || r > MAX_BLIND_RESOLVING_POWER {
            return Err(format!(
                "resolving_power must be finite and in (0, {MAX_BLIND_RESOLVING_POWER:e}]"
            ));
        }
    }
    if !req.v_window_kms.is_finite()
        || req.v_window_kms <= 0.0
        || req.v_window_kms > MAX_BLIND_V_WINDOW_KMS
    {
        return Err(format!(
            "v_window_kms must be finite and in (0, {MAX_BLIND_V_WINDOW_KMS}]"
        ));
    }
    if req.max_components == 0 || req.max_components > MAX_BLIND_COMPONENTS {
        return Err(format!(
            "max_components must be in [1, {MAX_BLIND_COMPONENTS}]"
        ));
    }
    if !req.delta_bic_threshold.is_finite()
        || req.delta_bic_threshold < 0.0
        || req.delta_bic_threshold > MAX_BLIND_DELTA_BIC
    {
        return Err(format!(
            "delta_bic_threshold must be finite and in [0, {MAX_BLIND_DELTA_BIC}]"
        ));
    }

    if req.wave_a.len() > MAX_BLIND_SPECTRUM_PIXELS
        || req.flux_norm.len() > MAX_BLIND_SPECTRUM_PIXELS
        || req.flux_norm_err.len() > MAX_BLIND_SPECTRUM_PIXELS
    {
        return Err(format!(
            "Spectrum arrays exceed {MAX_BLIND_SPECTRUM_PIXELS} pixel limit"
        ));
    }
    if req.wave_a.is_empty() && req.flux_norm.is_empty() {
        if !req.flux_norm_err.is_empty() {
            return Err("flux_norm_err provided without wave_a and flux_norm".to_string());
        }
    } else if req.wave_a.len() != req.flux_norm.len() {
        return Err("wave_a and flux_norm must have identical lengths".to_string());
    } else if !req.flux_norm_err.is_empty() && req.flux_norm_err.len() != req.wave_a.len() {
        return Err("flux_norm_err must be empty or match wave_a length".to_string());
    } else {
        validate_finite_slice(&req.wave_a, "wave_a", true)?;
        validate_finite_slice(&req.flux_norm, "flux_norm", false)?;
        validate_finite_slice(&req.flux_norm_err, "flux_norm_err", true)?;
    }

    for (idx, t) in req.transitions.iter().chain(&req.weaker_lines).enumerate() {
        validate_opt_str_len(t.line_id.as_deref(), MAX_BLIND_LINE_ID_BYTES, "transition.line_id")?;
        validate_opt_str_len(t.label.as_deref(), MAX_BLIND_LABEL_BYTES, "transition.label")?;
        if t.vel_kms.len() > MAX_BLIND_SPECTRUM_PIXELS
            || t.flux.len() > MAX_BLIND_SPECTRUM_PIXELS
            || t.flux_err.len() > MAX_BLIND_SPECTRUM_PIXELS
        {
            return Err(format!(
                "transitions[{idx}] arrays exceed {MAX_BLIND_SPECTRUM_PIXELS} pixel limit"
            ));
        }
        if t.vel_kms.len() != t.flux.len() {
            return Err(format!(
                "transitions[{idx}].vel_kms and flux must have identical lengths"
            ));
        }
        if !t.flux_err.is_empty() && t.flux_err.len() != t.vel_kms.len() {
            return Err(format!(
                "transitions[{idx}].flux_err must be empty or match vel_kms length"
            ));
        }
        validate_finite_slice(&t.vel_kms, "transition.vel_kms", false)?;
        validate_finite_slice(&t.flux, "transition.flux", false)?;
        validate_finite_slice(&t.flux_err, "transition.flux_err", true)?;
        if let Some(lam) = t.lambda_rest_a {
            if !lam.is_finite() || lam <= 0.0 {
                return Err(format!(
                    "transitions[{idx}].lambda_rest_a must be finite and positive"
                ));
            }
        }
        if let Some(f) = t.f_osc {
            if !f.is_finite() || f <= 0.0 {
                return Err(format!(
                    "transitions[{idx}].f_osc must be finite and positive"
                ));
            }
        }
        if let Some(g) = t.gamma_s {
            if !g.is_finite() || g < 0.0 {
                return Err(format!(
                    "transitions[{idx}].gamma_s must be finite and non-negative"
                ));
            }
        }
        if let Some(r) = t.resolving_power {
            if !r.is_finite() || r <= 0.0 || r > MAX_BLIND_RESOLVING_POWER {
                return Err(format!(
                    "transitions[{idx}].resolving_power must be finite and in (0, {MAX_BLIND_RESOLVING_POWER:e}]"
                ));
            }
        }
        if let Some(z) = t.redshift {
            if !z.is_finite() || z <= -1.0 || z > MAX_BLIND_REDSHIFT {
                return Err(format!(
                    "transitions[{idx}].redshift must be finite and in (-1, {MAX_BLIND_REDSHIFT}]"
                ));
            }
        }
    }
    Ok(())
}

/// A name that is no demo spectrum is an error, not the default one.
fn check_preset(preset: Option<&str>) -> Result<(), String> {
    let known = |p: &str| p.is_empty() || builtin_finder_presets().iter().any(|k| k.id.eq_ignore_ascii_case(p));
    match preset.map(str::trim) {
        Some(p) if !known(p) => {
            let names: Vec<String> = builtin_finder_presets().into_iter().map(|k| k.id).collect();
            Err(format!("Unknown spectrum. Use one of {}", names.join(", ")))
        }
        _ => Ok(()),
    }
}

fn validate_finder_export_request(req: &FinderExportApiRequest) -> Result<String, String> {
    if req.format.len() > MAX_EXPORT_FORMAT_BYTES {
        return Err(format!("format exceeds {MAX_EXPORT_FORMAT_BYTES} byte limit"));
    }
    let fmt = req.format.trim().to_ascii_lowercase();
    match fmt.as_str() {
        "" | "json" | "both" | "bundle" | "csv" | "latex" | "tex" => {}
        _ => {
            return Err(
                "Unsupported export format (expected 'json', 'both', 'bundle', 'csv', or 'latex'/'tex')"
                    .to_string(),
            );
        }
    }
    validate_opt_str_len(req.preset.as_deref(), MAX_BLIND_PRESET_BYTES, "preset")?;
    check_preset(req.preset.as_deref())?;
    if let Some(ref p) = req.payload {
        if p.object_name.len() > MAX_BLIND_OBJECT_NAME_BYTES {
            return Err(format!(
                "payload.object_name exceeds {MAX_BLIND_OBJECT_NAME_BYTES} byte limit"
            ));
        }
        if p.instrument.len() > MAX_BLIND_INSTRUMENT_BYTES {
            return Err(format!(
                "payload.instrument exceeds {MAX_BLIND_INSTRUMENT_BYTES} byte limit"
            ));
        }
        if p.systems.len() > MAX_EXPORT_SYSTEMS {
            return Err(format!(
                "payload.systems exceeds {MAX_EXPORT_SYSTEMS} entry limit"
            ));
        }
        for (idx, sys) in p.systems.iter().enumerate() {
            if sys.matched_lines.len() > MAX_EXPORT_MATCHED_LINES_PER_SYSTEM {
                return Err(format!(
                    "payload.systems[{idx}].matched_lines exceeds {MAX_EXPORT_MATCHED_LINES_PER_SYSTEM} entry limit"
                ));
            }
        }
        if let Some(ref deb) = p.deblend {
            if deb.object_name.len() > MAX_BLIND_OBJECT_NAME_BYTES {
                return Err(format!(
                    "payload.deblend.object_name exceeds {MAX_BLIND_OBJECT_NAME_BYTES} byte limit"
                ));
            }
            if deb.ion.len() > MAX_BLIND_LABEL_BYTES {
                return Err(format!(
                    "payload.deblend.ion exceeds {MAX_BLIND_LABEL_BYTES} byte limit"
                ));
            }
            if deb.line_ids.len() > cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS {
                return Err(format!(
                    "payload.deblend.line_ids exceeds {} entry limit",
                    cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS
                ));
            }
            if deb.components.len() > MAX_EXPORT_COMPONENTS {
                return Err(format!(
                    "payload.deblend.components exceeds {MAX_EXPORT_COMPONENTS} entry limit"
                ));
            }
            if deb.bic_curve.len() > MAX_EXPORT_BIC_POINTS {
                return Err(format!(
                    "payload.deblend.bic_curve exceeds {MAX_EXPORT_BIC_POINTS} entry limit"
                ));
            }
            if deb.transitions.len() > cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS {
                return Err(format!(
                    "payload.deblend.transitions exceeds {} entry limit",
                    cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS
                ));
            }
        }
    }
    Ok(fmt)
}

/// `GET /api/spectra/finder-presets` — Return calibrated QSO benchmark presets + Active CGS Sightline.
pub async fn finder_presets_handler() -> impl IntoResponse {
    #[derive(Serialize)]
    struct PresetsEnvelope {
        presets: Vec<FinderPresetInfo>,
    }
    (
        StatusCode::OK,
        Json(PresetsEnvelope {
            presets: builtin_finder_presets(),
        }),
    )
}

/// `POST /api/spectra/blind-find` — Run iterative sigma-clipped continuum estimation,
/// multi-scale SNR-weighted matched-filter line detection, automated doublet redshift ranking,
/// and optional BIC auto-Voigt deblending inside `tokio::task::spawn_blocking`.
pub async fn blind_find_handler(
    State(state): State<AppState>,
    Json(mut req): Json<BlindFindRequest>,
) -> Response {
    if let Err(msg) = validate_blind_find_request(&req) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
    }
    let wants_active = req
        .preset
        .as_deref()
        .is_some_and(|p| p.trim().eq_ignore_ascii_case("active_sightline"))
        && req.wave_a.is_empty()
        && req.text.as_deref().is_none_or(|t| t.trim().is_empty());

    let loaded_opt = if wants_active {
        match state.active_snapshot() {
            Ok(l) => Some(l),
            Err(e) => return e.into_response(),
        }
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        let mut estimator = None;
        if let Some(loaded) = loaded_opt {
            let gas = loaded.snapshot.meta.gas_kernel.as_ref();
            estimator = EstimatorRecord::select(RayEstimator::Auto, gas, false).ok();
            let z_hint = if loaded.snapshot.meta.redshift > 0.05 {
                loaded.snapshot.meta.redshift
            } else {
                0.2500
            };
            let bench = synthesize_active_sightline_spectrum(
                &loaded.snapshot,
                &loaded.index,
                z_hint,
                30.0,
                req.resolving_power.unwrap_or(20_000.0),
            );
            req.wave_a = bench.wave_a;
            req.flux_raw = bench.flux_raw;
            req.flux_err = bench.flux_err;
            req.object_name = Some(bench.title);
            req.resolving_power = Some(bench.resolving_power);
        }
        let mut reply = json!(run_blind_finder(&req)?);
        // A spectrum made here from a sightline says what made it; one the client sent does not.
        if let Some(e) = estimator {
            reply["estimator"] = json!(e);
            reply["b_turb_kms"] = json!(DEFAULT_B_TURB_KMS);
        }
        Ok::<_, String>(reply)
    })
    .await;

    match res {
        Ok(Ok(reply)) => (StatusCode::OK, Json(reply)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => {
            tracing::error!("Blind finder task failed: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Blind finder task failed" })),
            )
                .into_response()
        }
    }
}

/// `POST /api/spectra/auto-deblend` — Automatically fit `1..=6` Voigt components via damped LM
/// and select optimal component count via $\mathrm{BIC}(k) = \chi^2 + 3k \ln N_{\rm pix}$ inside
/// `tokio::task::spawn_blocking`.
pub async fn auto_deblend_handler(Json(req): Json<AutoDeblendRequest>) -> Response {
    if let Err(msg) = validate_auto_deblend_request(&req) {
        return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
    }
    let res = tokio::task::spawn_blocking(move || auto_deblend_voigt(&req)).await;
    match res {
        Ok(Ok(result)) => (StatusCode::OK, Json(result)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => {
            tracing::error!("Auto-deblend task failed: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(json!({ "error": "Auto-deblend task failed" })),
            )
                .into_response()
        }
    }
}

/// Request payload for `POST /api/spectra/finder-export`.
#[derive(Debug, Deserialize)]
pub struct FinderExportApiRequest {
    /// Export format: `"csv"`, `"latex"` / `"tex"`, or `"json"` (default: returns both CSV & LaTeX).
    #[serde(default = "default_export_format")]
    pub format: String,
    /// Optional already-computed export payload from the UI.
    #[serde(default)]
    pub payload: Option<FinderExportPayload>,
    /// Optional preset ID if `payload` is omitted (computes blind find + top deblend on the fly).
    #[serde(default)]
    pub preset: Option<String>,
}

fn default_export_format() -> String {
    "json".to_string()
}

#[derive(Debug, Serialize)]
pub struct FinderExportBundle {
    pub csv: String,
    pub latex: String,
    pub filename_csv: String,
    pub filename_tex: String,
}

/// `POST /api/spectra/finder-export` — Export blind-identified systems & BIC-deblended Voigt
/// line list as CSV and/or ApJ `deluxetable*` LaTeX.
pub async fn finder_export_handler(Json(req): Json<FinderExportApiRequest>) -> Response {
    let fmt = match validate_finder_export_request(&req) {
        Ok(f) => f,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
        }
    };
    let payload = match req.payload {
        Some(p) => p,
        None => {
            let pid = req.preset.unwrap_or_else(|| "cos_ovi_civ".to_string());
            let task = tokio::task::spawn_blocking(move || {
                let bf = run_blind_finder(&BlindFindRequest {
                    preset: Some(pid),
                    ..BlindFindRequest::default()
                })?;
                Ok::<FinderExportPayload, String>(FinderExportPayload {
                    object_name: bf.object_name,
                    instrument: bf.instrument,
                    systems: bf.systems,
                    deblend: bf.top_deblend,
                })
            })
            .await;
            match task {
                Ok(Ok(p)) => p,
                Ok(Err(msg)) => {
                    return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg })))
                        .into_response();
                }
                Err(e) => {
                    tracing::error!("Finder export task failed: {e}");
                    return (
                        StatusCode::INTERNAL_SERVER_ERROR,
                        Json(json!({ "error": "Finder export task failed" })),
                    )
                        .into_response();
                }
            }
        }
    };

    let csv = format_blind_finder_csv(&payload);
    let latex = format_blind_finder_apj_latex(&payload);

    match fmt.as_str() {
        "csv" => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-blind-finder-linelist.csv\""),
            );
            headers.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            (StatusCode::OK, headers, csv).into_response()
        }
        "latex" | "tex" => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/x-tex; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-blind-finder-table.tex\""),
            );
            headers.insert(
                header::X_CONTENT_TYPE_OPTIONS,
                HeaderValue::from_static("nosniff"),
            );
            (StatusCode::OK, headers, latex).into_response()
        }
        _ => (
            StatusCode::OK,
            Json(FinderExportBundle {
                csv,
                latex,
                filename_csv: "cgs-blind-finder-linelist.csv".into(),
                filename_tex: "cgs-blind-finder-table.tex".into(),
            }),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w54a-blind-finder-test"),
        )
    }

    fn test_router() -> axum::Router {
        build_router(test_state())
    }

    fn assert_json_all_finite(val: &serde_json::Value) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Encountered non-finite number in JSON: {n}");
                }
            }
            serde_json::Value::Array(arr) => {
                for v in arr {
                    assert_json_all_finite(v);
                }
            }
            serde_json::Value::Object(map) => {
                for v in map.values() {
                    assert_json_all_finite(v);
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_api_blind_finder_all_four_routes_roundtrip() {
        let app = build_router(test_state().with_demo());

        // 1. GET /api/spectra/finder-presets
        let resp_presets = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/spectra/finder-presets")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_presets.status(), StatusCode::OK);
        let j_presets: serde_json::Value = serde_json::from_slice(
            &resp_presets.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_json_all_finite(&j_presets);
        assert!(j_presets["presets"].as_array().unwrap().len() >= 4);

        // 2. POST /api/spectra/blind-find
        let resp_find = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/blind-find")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "hires_mgii_feii",
                            "sigma_thresh": 4.0,
                            "poly_order": 5,
                            "auto_deblend_top": true
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_find.status(), StatusCode::OK);
        let j_find: serde_json::Value =
            serde_json::from_slice(&resp_find.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_json_all_finite(&j_find);
        assert!(!j_find["systems"].as_array().unwrap().is_empty());
        let top_z = j_find["systems"][0]["z_abs"].as_f64().unwrap();
        assert!((top_z - 0.6540).abs() < 5e-4);
        assert!(j_find["estimator"].is_null() && j_find["b_turb_kms"].is_null());

        // A spectrum synthesized here from the loaded snapshot names what made it.
        let resp_active = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/blind-find")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"active_sightline","auto_deblend_top":false}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_active.status(), StatusCode::OK);
        let j_active: serde_json::Value =
            serde_json::from_slice(&resp_active.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!((&j_active["estimator"]["id"], &j_active["b_turb_kms"]), (&serde_json::json!("nearest_cell"), &serde_json::json!(0.0)));

        // 3. POST /api/spectra/auto-deblend
        let resp_deb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/auto-deblend")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "hires_mgii_feii",
                            "redshift": top_z,
                            "line_ids": ["MgII_2796", "MgII_2803"],
                            "max_components": 5,
                            "delta_bic_threshold": 6.0
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_deb.status(), StatusCode::OK);
        let j_deb: serde_json::Value =
            serde_json::from_slice(&resp_deb.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_json_all_finite(&j_deb);
        assert_eq!(j_deb["optimal_n_comp"].as_u64().unwrap(), 2);

        // 4. POST /api/spectra/finder-export (JSON bundle with CSV + ApJ LaTeX)
        let resp_exp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/finder-export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "format": "json",
                            "preset": "cos_ovi_civ"
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_exp.status(), StatusCode::OK);
        let j_exp: serde_json::Value =
            serde_json::from_slice(&resp_exp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_json_all_finite(&j_exp);
        assert!(j_exp["csv"].as_str().unwrap().contains("log10_N_cm2"));
        assert!(j_exp["latex"].as_str().unwrap().contains("\\begin{deluxetable*}"));
    }

    #[test]
    fn validate_blind_find_request_rejects_bad_arrays_and_scalars() {
        use super::*;

        assert!(validate_blind_find_request(&BlindFindRequest::default()).is_ok());

        type BlindFindMutator = Box<dyn FnOnce(&mut BlindFindRequest)>;
        let cases: Vec<BlindFindMutator> = vec![
            Box::new(|r| r.preset = Some("p".repeat(MAX_BLIND_PRESET_BYTES + 1))),
            Box::new(|r| r.object_name = Some("o".repeat(MAX_BLIND_OBJECT_NAME_BYTES + 1))),
            Box::new(|r| r.text = Some("t".repeat(MAX_BLIND_TEXT_BYTES + 1))),
            Box::new(|r| r.flux_err = vec![0.1; 4]),
            Box::new(|r| {
                r.wave_a = vec![1200.0, 1201.0];
                r.flux_raw = vec![1.0];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0, 1201.0];
                r.flux_raw = vec![1.0, 1.0];
                r.flux_err = vec![0.1];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0, f64::NAN];
                r.flux_raw = vec![1.0, 1.0];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0, -10.0];
                r.flux_raw = vec![1.0, 1.0];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0, 1201.0];
                r.flux_raw = vec![1.0, f64::INFINITY];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0, 1201.0];
                r.flux_raw = vec![1.0, 1.0];
                r.flux_err = vec![0.1, 0.0];
            }),
            Box::new(|r| {
                r.wave_a = vec![1200.0; MAX_BLIND_SPECTRUM_PIXELS + 1];
                r.flux_raw = vec![1.0; MAX_BLIND_SPECTRUM_PIXELS + 1];
            }),
            Box::new(|r| r.resolving_power = Some(f64::NAN)),
            Box::new(|r| r.resolving_power = Some(0.0)),
            Box::new(|r| r.sigma_thresh = f64::INFINITY),
            Box::new(|r| r.sigma_thresh = 0.0),
            Box::new(|r| r.poly_order = 0),
            Box::new(|r| r.poly_order = MAX_BLIND_POLY_ORDER + 1),
            Box::new(|r| r.doublet_vel_tol_kms = -1.0),
            Box::new(|r| r.max_components = 0),
            Box::new(|r| r.max_components = MAX_BLIND_COMPONENTS + 1),
            Box::new(|r| r.delta_bic_threshold = -0.1),
            Box::new(|r| r.delta_bic_threshold = f64::NAN),
        ];

        for (idx, mutate) in cases.into_iter().enumerate() {
            let mut req = BlindFindRequest::default();
            mutate(&mut req);
            assert!(
                validate_blind_find_request(&req).is_err(),
                "case {idx} should be rejected"
            );
        }
    }

    #[test]
    fn validate_auto_deblend_request_rejects_bad_inputs() {
        use super::*;

        let base_req = || AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: Vec::new(),
            flux_norm: Vec::new(),
            flux_norm_err: Vec::new(),
            preset: Some("hires_mgii_feii".to_string()),
            redshift: 0.25,
            line_ids: vec!["MgII_2796".to_string()],
            resolving_power: Some(20_000.0),
            v_window_kms: 260.0,
            max_components: 4,
            delta_bic_threshold: 6.0,
            object_name: None,
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        };
        assert!(validate_auto_deblend_request(&base_req()).is_ok());

        fn base_tr() -> cgs_core::voigt_fit::TransitionSpectrumInput {
            cgs_core::voigt_fit::TransitionSpectrumInput {
                line_id: Some("OVI_1032".to_string()),
                label: Some("O VI".to_string()),
                lambda_rest_a: Some(1031.9261),
                f_osc: Some(0.1325),
                gamma_s: Some(4.1e8),
                vel_kms: vec![-50.0, -25.0, 0.0, 25.0, 50.0],
                flux: vec![1.0, 0.8, 0.4, 0.8, 1.0],
                flux_err: vec![0.05; 5],
                resolving_power: Some(18_000.0),
                lsf: None,
                redshift: Some(0.2),
            }
        }

        type AutoDeblendMutator = Box<dyn FnOnce(&mut AutoDeblendRequest)>;
        let cases: Vec<AutoDeblendMutator> = vec![
            Box::new(|r| r.line_ids.clear()),
            Box::new(|r| r.line_ids = vec!["  ".to_string()]),
            Box::new(|r| r.line_ids = vec!["L".repeat(MAX_BLIND_LINE_ID_BYTES + 1)]),
            Box::new(|r| r.redshift = f64::NAN),
            Box::new(|r| r.redshift = -1.0),
            Box::new(|r| r.redshift = 25.0),
            Box::new(|r| r.resolving_power = Some(-100.0)),
            Box::new(|r| r.v_window_kms = 0.0),
            Box::new(|r| r.v_window_kms = f64::INFINITY),
            Box::new(|r| r.max_components = 0),
            Box::new(|r| r.max_components = 7),
            Box::new(|r| r.delta_bic_threshold = -1.0),
            Box::new(|r| r.flux_norm_err = vec![0.05; 3]),
            Box::new(|r| {
                r.wave_a = vec![1200.0, 1201.0];
                r.flux_norm = vec![1.0, f64::NAN];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.vel_kms.pop();
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.flux[2] = f64::INFINITY;
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.flux_err[0] = 0.0;
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.lambda_rest_a = Some(0.0);
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.f_osc = Some(-0.1);
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
            Box::new(|r| {
                let mut t = base_tr();
                t.gamma_s = Some(-1.0);
                r.line_ids.clear();
                r.transitions = vec![t];
            }),
        ];

        for (idx, mutate) in cases.into_iter().enumerate() {
            let mut req = base_req();
            mutate(&mut req);
            assert!(
                validate_auto_deblend_request(&req).is_err(),
                "case {idx} should be rejected"
            );
        }
    }

    #[tokio::test]
    async fn api_blind_finder_rejects_invalid_payloads_and_exports_csv_and_latex() {
        let app = test_router();

        // Invalid blind-find payloads -> 400 Bad Request
        for body in [
            serde_json::json!({"wave_a": [1200.0, 1201.0], "flux_raw": [1.0]}),
            serde_json::json!({"flux_err": [0.1, 0.1]}),
            serde_json::json!({"preset": "cos_ovi_civ", "sigma_thresh": 0.0}),
            serde_json::json!({"preset": "cos_ovi_civ", "poly_order": 0}),
            serde_json::json!({"preset": "active_sightline", "resolving_power": -5.0}),
            serde_json::json!({"preset": "cos_ovi_civ", "max_components": 9}),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/spectra/blind-find")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "blind-find {body}");
            let j: serde_json::Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert!(j["error"].is_string());
        }

        // Invalid auto-deblend payloads -> 400 Bad Request
        for body in [
            serde_json::json!({"line_ids": [], "transitions": []}),
            serde_json::json!({"preset": "hires_mgii_feii", "line_ids": ["MgII_2796"], "redshift": -1.0}),
            serde_json::json!({"preset": "hires_mgii_feii", "line_ids": ["MgII_2796"], "v_window_kms": 0.0}),
            serde_json::json!({"preset": "hires_mgii_feii", "line_ids": ["  "]}),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/spectra/auto-deblend")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "auto-deblend {body}");
        }

        // Invalid finder-export format & oversized systems -> 400 Bad Request
        let dummy_system = serde_json::json!({
            "rank": 1,
            "z_abs": 0.25,
            "z_err": 0.001,
            "score": 10.0,
            "confidence": "high",
            "primary_ion": "O VI",
            "primary_doublet_label": "O VI 1032,1038",
            "primary_line_ids": ["OVI_1032"],
            "matched_line_count": 1,
            "distinct_ion_count": 1,
            "rms_delta_v_kms": 2.0,
            "combined_significance": 6.0,
            "doublet_checks": [],
            "matched_lines": []
        });
        for body in [
            serde_json::json!({"format": "xml"}),
            serde_json::json!({
                "format": "json",
                "payload": {
                    "systems": vec![dummy_system; super::MAX_EXPORT_SYSTEMS + 1],
                    "object_name": "QSO",
                    "preset": "cos_ovi_civ",
                }
            }),
        ] {
            let bad_fmt = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/spectra/finder-export")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(bad_fmt.status(), StatusCode::BAD_REQUEST);
        }

        // Valid CSV and LaTeX export responses set expected headers + nosniff
        let resp_csv = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/finder-export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({"format": "csv", "preset": "cos_ovi_civ"}).to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        assert_eq!(
            resp_csv.headers().get(header::X_CONTENT_TYPE_OPTIONS).and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp_csv.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("text/csv; charset=utf-8")
        );
        let csv_body = String::from_utf8(
            resp_csv.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(csv_body.contains("log10_N_cm2"));

        let resp_tex = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/spectra/finder-export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({"format": "latex", "preset": "cos_ovi_civ"})
                            .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tex.status(), StatusCode::OK);
        assert_eq!(
            resp_tex.headers().get(header::X_CONTENT_TYPE_OPTIONS).and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp_tex.headers().get(header::CONTENT_TYPE).and_then(|v| v.to_str().ok()),
            Some("application/x-tex; charset=utf-8")
        );
        let tex_body = String::from_utf8(
            resp_tex.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(tex_body.contains("\\begin{deluxetable*}"));
    }
}
