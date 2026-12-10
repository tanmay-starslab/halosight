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
use cgs_core::blind_finder::{
    auto_deblend_voigt, builtin_finder_presets, format_blind_finder_apj_latex,
    format_blind_finder_csv, run_blind_finder, synthesize_active_sightline_spectrum,
    AutoDeblendRequest, BlindFindRequest, FinderExportPayload, FinderPresetInfo,
};
use serde::{Deserialize, Serialize};
use serde_json::json;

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
    let wants_active = req
        .preset
        .as_deref()
        .is_some_and(|p| p.trim().eq_ignore_ascii_case("active_sightline"))
        && req.wave_a.is_empty()
        && req.text.as_deref().is_none_or(|t| t.trim().is_empty());

    let loaded_opt = if wants_active {
        if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
            Some(existing)
        } else {
            Some(
                state
                    .get_or_build_object_snapshot_async(
                        "native-tng50-472",
                        Some("CGM"),
                        Some("TNG50-1"),
                        Some(320.0),
                    )
                    .await,
            )
        }
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        if let Some(loaded) = loaded_opt {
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
        run_blind_finder(&req)
    })
    .await;

    match res {
        Ok(Ok(result)) => (StatusCode::OK, Json(result)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Blind finder task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/spectra/auto-deblend` — Automatically fit `1..=6` Voigt components via damped LM
/// and select optimal component count via $\mathrm{BIC}(k) = \chi^2 + 3k \ln N_{\rm pix}$ inside
/// `tokio::task::spawn_blocking`.
pub async fn auto_deblend_handler(Json(req): Json<AutoDeblendRequest>) -> Response {
    if req.line_ids.len().max(req.transitions.len()) > cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS {
        return (
            StatusCode::BAD_REQUEST,
            Json(json!({
                "error": format!(
                    "Too many transitions ({}, maximum allowed is {})",
                    req.line_ids.len().max(req.transitions.len()),
                    cgs_core::voigt_fit::MAX_VOIGT_FIT_TRANSITIONS
                )
            })),
        )
            .into_response();
    }
    let res = tokio::task::spawn_blocking(move || auto_deblend_voigt(&req)).await;
    match res {
        Ok(Ok(result)) => (StatusCode::OK, Json(result)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Auto-deblend task failed: {e}") })),
        )
            .into_response(),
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
    let fmt = req.format.trim().to_ascii_lowercase();
    let payload_res = match req.payload {
        Some(p) => Ok(p),
        None => {
            let pid = req.preset.unwrap_or_else(|| "cos_ovi_civ".to_string());
            tokio::task::spawn_blocking(move || {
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
            .await
            .unwrap_or_else(|e| Err(format!("Finder export task failed: {e}")))
        }
    };

    let payload = match payload_res {
        Ok(p) => p,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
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

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w54a-blind-finder-test"),
        );
        build_router(state)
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
        let app = test_router();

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
}
