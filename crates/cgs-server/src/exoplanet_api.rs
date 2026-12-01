//! Axum HTTP handlers for Wave 58B (Issue #245 — Exoplanet Atmospheric Transmission /
//! Emission Spectroscopy & JWST NIRSpec / MIRI Biosignature Studio):
//! - `POST /api/exoplanet/analyze`: Compute 1D Guillot (2010) $T(P)$ hydrostatic structure,
//!   multi-species ro-vibrational slant-path transmission spectrum, secondary eclipse thermal
//!   emission, per-molecule detection significance, and mock JWST PRISM/G395H/MIRI data.
//! - `GET /api/exoplanet/benchmarks`: Return 5 curated JWST benchmark planets (WASP-39b,
//!   K2-18b, TRAPPIST-1e, HD 209458b, WASP-96b), observational table, and ADS BibTeX entries.
//! - `POST /api/exoplanet/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::exoplanet_spec::{
    analyze_exoplanet_spectrum, format_exoplanet_apj_latex, format_exoplanet_bibtex,
    format_exoplanet_csv, get_exoplanet_benchmarks, BackgroundGas, ExoplanetPreset,
    ExoplanetSpecRequest, JwstInstrument,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct ExoplanetApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub instrument: Option<String>,
    #[serde(default)]
    pub r_p_rjup: Option<f64>,
    #[serde(default)]
    pub m_p_mjup: Option<f64>,
    #[serde(default)]
    pub r_star_rsun: Option<f64>,
    #[serde(default)]
    pub t_star_k: Option<f64>,
    #[serde(default)]
    pub t_eq_k: Option<f64>,
    #[serde(default)]
    pub t_int_k: Option<f64>,
    #[serde(default)]
    pub gamma_guillot: Option<f64>,
    #[serde(default)]
    pub background_gas: Option<String>,
    #[serde(default)]
    pub log10_h2o: Option<f64>,
    #[serde(default)]
    pub log10_co2: Option<f64>,
    #[serde(default)]
    pub log10_ch4: Option<f64>,
    #[serde(default)]
    pub log10_co: Option<f64>,
    #[serde(default)]
    pub log10_so2: Option<f64>,
    #[serde(default)]
    pub log10_nh3: Option<f64>,
    #[serde(default)]
    pub log10_o3: Option<f64>,
    #[serde(default)]
    pub log10_na: Option<f64>,
    #[serde(default)]
    pub log10_k: Option<f64>,
    #[serde(default)]
    pub p_cloud_bar: Option<f64>,
    #[serde(default)]
    pub haze_factor: Option<f64>,
    #[serde(default)]
    pub n_transits: Option<u32>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl ExoplanetApiRequest {
    fn try_into_core(self) -> Result<ExoplanetSpecRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => ExoplanetPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported exoplanet preset '{raw}'"))?,
            _ => ExoplanetPreset::Wasp39b,
        };
        let instrument = match self.instrument.as_deref() {
            Some(raw) if !raw.trim().is_empty() => JwstInstrument::from_name(raw)
                .ok_or_else(|| format!("Unsupported JWST instrument '{raw}'"))?,
            _ => preset.spec().default_instrument,
        };
        let background_gas = match self.background_gas.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(
                BackgroundGas::from_name(raw)
                    .ok_or_else(|| format!("Unsupported background gas '{raw}'"))?,
            ),
            _ => None,
        };

        Ok(ExoplanetSpecRequest {
            preset,
            instrument,
            r_p_rjup: self.r_p_rjup.filter(|v| v.is_finite() && *v > 0.0),
            m_p_mjup: self.m_p_mjup.filter(|v| v.is_finite() && *v > 0.0),
            r_star_rsun: self.r_star_rsun.filter(|v| v.is_finite() && *v > 0.0),
            t_star_k: self.t_star_k.filter(|v| v.is_finite() && *v > 0.0),
            t_eq_k: self.t_eq_k.filter(|v| v.is_finite() && *v > 0.0),
            t_int_k: self.t_int_k.filter(|v| v.is_finite() && *v > 0.0),
            gamma_guillot: self.gamma_guillot.filter(|v| v.is_finite() && *v > 0.0),
            background_gas,
            log10_h2o: self.log10_h2o.filter(|v| v.is_finite()),
            log10_co2: self.log10_co2.filter(|v| v.is_finite()),
            log10_ch4: self.log10_ch4.filter(|v| v.is_finite()),
            log10_co: self.log10_co.filter(|v| v.is_finite()),
            log10_so2: self.log10_so2.filter(|v| v.is_finite()),
            log10_nh3: self.log10_nh3.filter(|v| v.is_finite()),
            log10_o3: self.log10_o3.filter(|v| v.is_finite()),
            log10_na: self.log10_na.filter(|v| v.is_finite()),
            log10_k: self.log10_k.filter(|v| v.is_finite()),
            p_cloud_bar: self.p_cloud_bar.filter(|v| v.is_finite() && *v > 0.0),
            haze_factor: self.haze_factor.filter(|v| v.is_finite() && *v > 0.0),
            n_transits: self.n_transits.filter(|v| *v > 0),
            seed: self.seed,
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ExoplanetExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<ExoplanetApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct ExoplanetExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/exoplanet/analyze`
pub async fn exoplanet_analyze_handler(Json(req): Json<ExoplanetApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_exoplanet_spectrum(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Exoplanet spectroscopy analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/exoplanet/benchmarks`
pub async fn exoplanet_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_exoplanet_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Exoplanet benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/exoplanet/export`
pub async fn exoplanet_export_handler(Json(req): Json<ExoplanetExportApiRequest>) -> Response {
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
                let analysis = analyze_exoplanet_spectrum(&core_req);
                ("latex", "tex", format_exoplanet_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_exoplanet_bibtex()),
            _ => {
                let analysis = analyze_exoplanet_spectrum(&core_req);
                ("csv", "csv", format_exoplanet_csv(&analysis))
            }
        };
        let filename = format!(
            "cgs_exoplanet_{}_{}.{ext}",
            core_req.preset.id(),
            core_req.instrument.id()
        );
        ExoplanetExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Exoplanet export failed: {e}") })),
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
    async fn test_exoplanet_all_three_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w58b-exoplanet-test"),
        );
        let app = build_router(state);

        // 1. POST /api/exoplanet/analyze across all 5 presets and instruments
        for (preset, inst) in [
            ("wasp39b", "nirspec_prism"),
            ("k2_18b", "nirspec_g395h"),
            ("trappist1e", "miri_lrs"),
            ("hd209458b", "nirspec_prism"),
            ("wasp96b", "nirspec_prism"),
        ] {
            let body_str = format!(r#"{{"preset":"{preset}","instrument":"{inst}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/exoplanet/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("exoplanet-analyze-{preset}-{inst}"));
            assert_eq!(json["tp_profile"].as_array().unwrap().len(), 60);
            assert_eq!(json["spectrum"].as_array().unwrap().len(), 260);
            assert_eq!(json["species_breakdown"].as_array().unwrap().len(), 9);
            assert!(!json["jwst_mock_points"].as_array().unwrap().is_empty());
        }

        // 2. GET /api/exoplanet/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/exoplanet/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "exoplanet-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["benchmarks"].as_array().unwrap().len(), 5);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 6);

        // 3. POST /api/exoplanet/export (csv, latex, bibtex)
        for fmt in ["csv", "latex", "bibtex"] {
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/exoplanet/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"preset":"wasp39b","instrument":"nirspec_prism"}}}}"#
                )))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            assert_json_all_finite(&json_ex, &format!("exoplanet-export-{fmt}"));
            let content = json_ex["content"].as_str().unwrap();
            assert!(!content.is_empty());
            assert!(!content.contains("NaN"));
        }
    }
}
