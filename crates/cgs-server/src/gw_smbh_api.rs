//! Axum HTTP handlers for Wave 54B (Issue #221 — Gravitational-Wave SMBH Binary Merger &
//! Multi-Messenger Host-Galaxy Studio):
//! - `POST /api/gw/analyze`: Compute PhenomA/IMR strain $h_c(f)$, LISA/PTA/LVK sensitivity
//!   curves & matched-filter SNR, multi-stage Final-Parsec hardening, and GW recoil / EM counterpart.
//! - `GET /api/gw/benchmarks`: Return built-in presets, NANOGrav 15-yr / EPTA / PPTA / CPTA SGWB
//!   benchmarks, LISA mass-redshift horizon map, and ADS BibTeX references.
//! - `POST /api/gw/export`: Export CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::gw_smbh::{
    analyze_gw_smbh_binary, format_gw_smbh_apj_latex, format_gw_smbh_bibtex, format_gw_smbh_csv,
    get_gw_smbh_benchmarks, GwSmbhAnalysisRequest, GwSmbhPreset, NANOGRAV15_A_YR,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct GwAnalyzeApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub log10_m1_msun: Option<f64>,
    #[serde(default)]
    pub mass_ratio_q: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub eccentricity: Option<f64>,
    #[serde(default)]
    pub spin_a1: Option<f64>,
    #[serde(default)]
    pub spin_a2: Option<f64>,
    #[serde(default)]
    pub spin_tilt_deg: Option<f64>,
    #[serde(default)]
    pub host_sigma_kms: Option<f64>,
    #[serde(default)]
    pub host_log10_mstar: Option<f64>,
    #[serde(default)]
    pub host_f_gas: Option<f64>,
    #[serde(default)]
    pub a0_pc: Option<f64>,
    #[serde(default)]
    pub sgwb_a_yr: Option<f64>,
    #[serde(default)]
    pub n_freq: Option<usize>,
}

impl GwAnalyzeApiRequest {
    fn try_into_core(self) -> Result<GwSmbhAnalysisRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => GwSmbhPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported GW SMBH preset '{raw}'"))?,
            _ => GwSmbhPreset::LisaGolden,
        };
        Ok(GwSmbhAnalysisRequest {
            preset,
            log10_m1_msun: self.log10_m1_msun.filter(|v| v.is_finite()),
            mass_ratio_q: self.mass_ratio_q.filter(|v| v.is_finite()),
            redshift: self.redshift.filter(|v| v.is_finite()),
            eccentricity: self.eccentricity.filter(|v| v.is_finite()),
            spin_a1: self.spin_a1.filter(|v| v.is_finite()),
            spin_a2: self.spin_a2.filter(|v| v.is_finite()),
            spin_tilt_deg: self.spin_tilt_deg.filter(|v| v.is_finite()),
            host_sigma_kms: self.host_sigma_kms.filter(|v| v.is_finite()),
            host_log10_mstar: self.host_log10_mstar.filter(|v| v.is_finite()),
            host_f_gas: self.host_f_gas.filter(|v| v.is_finite()),
            a0_pc: self.a0_pc.filter(|v| v.is_finite() && *v > 0.0),
            sgwb_a_yr: self
                .sgwb_a_yr
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(NANOGRAV15_A_YR),
            n_freq: self.n_freq.unwrap_or(240),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct GwExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<GwAnalyzeApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct GwExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/gw/analyze`
pub async fn gw_analyze_handler(Json(req): Json<GwAnalyzeApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_gw_smbh_binary(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("GW SMBH analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/gw/benchmarks`
pub async fn gw_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_gw_smbh_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("GW SMBH benchmarks task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/gw/export`
pub async fn gw_export_handler(Json(req): Json<GwExportApiRequest>) -> Response {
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
                let analysis = analyze_gw_smbh_binary(&core_req);
                ("latex", "tex", format_gw_smbh_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_gw_smbh_bibtex()),
            _ => {
                let analysis = analyze_gw_smbh_binary(&core_req);
                ("csv", "csv", format_gw_smbh_csv(&analysis))
            }
        };
        let filename = format!("cgs_gw_smbh_{}.{ext}", core_req.preset.id());
        GwExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("GW SMBH export task failed: {e}") })),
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
    async fn test_gw_smbh_all_three_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w54b-gw-smbh-test"),
        );
        let app = build_router(state);

        // 1. POST /api/gw/analyze
        let req_an = Request::builder()
            .method("POST")
            .uri("/api/gw/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"lisa_golden","log10_m1_msun":6.0,"mass_ratio_q":1.0,"redshift":1.0,"eccentricity":0.1}"#,
            ))
            .unwrap();
        let resp_an = app.clone().oneshot(req_an).await.unwrap();
        assert_eq!(resp_an.status(), StatusCode::OK);
        let body_an = resp_an.into_body().collect().await.unwrap().to_bytes();
        let json_an: serde_json::Value = serde_json::from_slice(&body_an).unwrap();
        assert_json_all_finite(&json_an, "gw-analyze");
        assert!(json_an["snr_lisa"].as_f64().unwrap() > 100.0);
        assert!(!json_an["strain_curve"].as_array().unwrap().is_empty());
        assert!(!json_an["hardening_track"].as_array().unwrap().is_empty());
        assert!(!json_an["em_lightcurve"].as_array().unwrap().is_empty());

        // 2. GET /api/gw/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/gw/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "gw-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["pta_sgwb_benchmarks"].as_array().unwrap().len() >= 4);
        assert!(!json_bm["lisa_horizon_map"]["snr_grid"].as_array().unwrap().is_empty());

        // 3. POST /api/gw/export (CSV, ApJ LaTeX, BibTeX)
        for (fmt, sentinel) in [
            ("csv", "freq_hz,h_c_binary"),
            ("latex", "\\begin{deluxetable*}"),
            ("bibtex", "@article{Robson2019"),
        ] {
            let req_exp = Request::builder()
                .method("POST")
                .uri("/api/gw/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"preset":"nanograv_pta"}}}}"#
                )))
                .unwrap();
            let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
            assert_eq!(resp_exp.status(), StatusCode::OK);
            let body_exp = resp_exp.into_body().collect().await.unwrap().to_bytes();
            let json_exp: serde_json::Value = serde_json::from_slice(&body_exp).unwrap();
            assert_json_all_finite(&json_exp, &format!("gw-export-{fmt}"));
            assert!(
                json_exp["content"].as_str().unwrap().contains(sentinel),
                "Expected {sentinel} in {fmt} export"
            );
        }
    }
}
