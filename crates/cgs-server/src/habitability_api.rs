//! Axum HTTP handlers for Wave 65B (Issue #289 — Planetary Habitability, Kopparapu+13
//! Habitable Zone, 1D Latitudinal Climate EBM & Tidal-Locking Studio):
//! - `POST /api/habitability/analyze`: Run Kopparapu+13 HZ boundaries, 48-band implicit 1D
//!   climate EBM PDE (Warm-Start & Cold-Start Snowball hysteresis bifurcation), 2D seasonal
//!   obliquity/eccentricity heatmap, ESI, tidal-locking timescale, and 5-planet scorecard.
//! - `GET /api/habitability/benchmarks`: Return 5 curated habitable-zone exoplanet presets,
//!   Solar System + exoplanet markers, Kopparapu+13 curves, tidal tracks, and ADS BibTeX.
//! - `POST /api/habitability/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::habitability_ebm::{
    analyze_habitability, format_habitability_apj_latex, format_habitability_bibtex,
    format_habitability_csv, get_habitability_benchmarks, EbmStartState, HabitabilityPreset,
    HabitabilityRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct HabitabilityApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub t_eff_k: Option<f64>,
    #[serde(default)]
    pub l_star_lsun: Option<f64>,
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub semi_major_axis_au: Option<f64>,
    #[serde(default)]
    pub eccentricity: Option<f64>,
    #[serde(default)]
    pub obliquity_deg: Option<f64>,
    #[serde(default)]
    pub planet_mass_mearth: Option<f64>,
    #[serde(default)]
    pub planet_radius_rearth: Option<f64>,
    #[serde(default)]
    pub pco2_bar: Option<f64>,
    #[serde(default)]
    pub diffusion_w_m2_k: Option<f64>,
    #[serde(default)]
    pub tidal_q: Option<f64>,
    #[serde(default)]
    pub start_state: Option<String>,
}

impl HabitabilityApiRequest {
    fn try_into_core(self) -> Result<HabitabilityRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => HabitabilityPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported habitability preset '{raw}'"))?,
            _ => HabitabilityPreset::EarthModern,
        };
        let base = HabitabilityRequest::from_preset(preset);
        let start_state = self
            .start_state
            .as_deref()
            .map(EbmStartState::from_name)
            .unwrap_or(base.start_state);

        Ok(HabitabilityRequest {
            preset,
            t_eff_k: self
                .t_eff_k
                .filter(|v| v.is_finite())
                .unwrap_or(base.t_eff_k),
            l_star_lsun: self
                .l_star_lsun
                .filter(|v| v.is_finite())
                .unwrap_or(base.l_star_lsun),
            m_star_msun: self
                .m_star_msun
                .filter(|v| v.is_finite())
                .unwrap_or(base.m_star_msun),
            semi_major_axis_au: self
                .semi_major_axis_au
                .filter(|v| v.is_finite())
                .unwrap_or(base.semi_major_axis_au),
            eccentricity: self
                .eccentricity
                .filter(|v| v.is_finite())
                .unwrap_or(base.eccentricity),
            obliquity_deg: self
                .obliquity_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.obliquity_deg),
            planet_mass_mearth: self
                .planet_mass_mearth
                .filter(|v| v.is_finite())
                .unwrap_or(base.planet_mass_mearth),
            planet_radius_rearth: self
                .planet_radius_rearth
                .filter(|v| v.is_finite())
                .unwrap_or(base.planet_radius_rearth),
            pco2_bar: self
                .pco2_bar
                .filter(|v| v.is_finite())
                .unwrap_or(base.pco2_bar),
            diffusion_w_m2_k: self
                .diffusion_w_m2_k
                .filter(|v| v.is_finite())
                .unwrap_or(base.diffusion_w_m2_k),
            tidal_q: self
                .tidal_q
                .filter(|v| v.is_finite())
                .unwrap_or(base.tidal_q),
            start_state,
        }
        .sanitized())
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct HabitabilityExportApiRequest {
    /// `"csv"`, `"latex"` (`"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<HabitabilityApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct HabitabilityExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/habitability/analyze`
pub async fn habitability_analyze_handler(Json(req): Json<HabitabilityApiRequest>) -> Response {
    let core_req = match req.try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || analyze_habitability(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Habitability EBM analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/habitability/benchmarks`
pub async fn habitability_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_habitability_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Habitability benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/habitability/export`
pub async fn habitability_export_handler(Json(req): Json<HabitabilityExportApiRequest>) -> Response {
    let fmt_key = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();

    let core_req = match req.params.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let (format, ext, content) = match fmt_key.as_str() {
            "latex" | "apj_latex" | "tex" => {
                let analysis = analyze_habitability(&core_req);
                ("latex", "tex", format_habitability_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_habitability_bibtex()),
            _ => {
                let analysis = analyze_habitability(&core_req);
                ("csv", "csv", format_habitability_csv(&analysis))
            }
        };
        let filename = format!("cgs_habitability_ebm_{}.{ext}", core_req.preset.id());
        HabitabilityExportApiResponse {
            format: format.to_string(),
            filename,
            content,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Habitability export failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn assert_json_all_finite(val: &serde_json::Value, path: &str) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Non-finite number at {path}: {f}");
                }
            }
            serde_json::Value::String(s) => {
                assert!(
                    s != "NaN" && s != "Infinity" && s != "-Infinity",
                    "Non-finite string sentinel at {path}: {s}"
                );
            }
            serde_json::Value::Array(arr) => {
                for (i, item) in arr.iter().enumerate() {
                    assert_json_all_finite(item, &format!("{path}[{i}]"));
                }
            }
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    assert_json_all_finite(v, &format!("{path}.{k}"));
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_habitability_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w65b-habitability-ebm-test"),
        );
        let app = build_router(state);

        // 1. POST /api/habitability/analyze across all 5 curated exoplanets
        for preset in [
            "earth_modern",
            "trappist1e",
            "proxima_cen_b",
            "kepler_186f",
            "toi_700d",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/habitability/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("habitability-analyze-{preset}"));
            assert_eq!(json["latitude_bands"].as_array().unwrap().len(), 48);
            assert_eq!(json["hysteresis_curve"].as_array().unwrap().len(), 41);
            assert_eq!(
                json["seasonal_heatmap"]["temp_k"].as_array().unwrap().len(),
                48 * 24
            );
            assert_eq!(json["benchmark_scorecard"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/habitability/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/habitability/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "habitability-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["reference_planets"].as_array().unwrap().len() >= 7);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 10);

        // 3. POST /api/habitability/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"earth_modern"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/habitability/export")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            let content = json_ex["content"].as_str().unwrap();
            assert!(!content.is_empty());
            assert!(!content.contains("NaN") && !content.contains("Infinity"));
        }
    }
}
