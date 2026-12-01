//! Axum HTTP handlers for Wave 64B (Issue #283 — Astrochemistry, Non-LTE LVG CO SLED &
//! PDR/XDR Line-Ratio Studio (`ALMA / Herschel / JWST` — Orion Bar / M82 / Arp 220)):
//! - `POST /api/pdr/analyze`: Run 80-slab PDR/XDR chemical & thermal stratification, 11-level
//!   RADEX-style LVG CO SLED ($J=1\text{–}0 \dots 10\text{–}9$), critical-density ALMA/Herschel
//!   line ratios, $\alpha_{\rm CO}$ budget, and 5-environment benchmark scorecard.
//! - `GET /api/pdr/benchmarks`: Return 5 curated presets, empirical ALMA/Herschel observations,
//!   reference CO SLED templates, and ADS BibTeX entries.
//! - `POST /api/pdr/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::pdr_astrochem::{
    analyze_pdr_astrochem, format_pdr_apj_latex, format_pdr_bibtex, format_pdr_csv,
    get_pdr_benchmarks, PdrAstrochemRequest, PdrPreset,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct PdrAstrochemApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub log10_nh_cm3: Option<f64>,
    #[serde(default)]
    pub log10_g0: Option<f64>,
    #[serde(default)]
    pub metallicity_zsun: Option<f64>,
    #[serde(default)]
    pub log10_zeta_cr_s_inv: Option<f64>,
    #[serde(default)]
    pub xray_flux_cgs: Option<f64>,
    #[serde(default)]
    pub delta_v_kms: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
}

impl PdrAstrochemApiRequest {
    fn try_into_core(self) -> Result<PdrAstrochemRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => PdrPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported PDR/XDR preset '{raw}'"))?,
            _ => PdrPreset::OrionBarPdr,
        };
        let base = PdrAstrochemRequest::from_preset(preset);

        Ok(PdrAstrochemRequest {
            preset,
            log10_nh_cm3: self
                .log10_nh_cm3
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_nh_cm3),
            log10_g0: self
                .log10_g0
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_g0),
            metallicity_zsun: self
                .metallicity_zsun
                .filter(|v| v.is_finite())
                .unwrap_or(base.metallicity_zsun),
            log10_zeta_cr_s_inv: self
                .log10_zeta_cr_s_inv
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_zeta_cr_s_inv),
            xray_flux_cgs: self
                .xray_flux_cgs
                .filter(|v| v.is_finite())
                .unwrap_or(base.xray_flux_cgs),
            delta_v_kms: self
                .delta_v_kms
                .filter(|v| v.is_finite())
                .unwrap_or(base.delta_v_kms),
            redshift: self
                .redshift
                .filter(|v| v.is_finite())
                .unwrap_or(base.redshift),
        }
        .sanitized())
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct PdrExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<PdrAstrochemApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct PdrExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/pdr/analyze`
pub async fn pdr_analyze_handler(Json(req): Json<PdrAstrochemApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_pdr_astrochem(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("PDR/XDR analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/pdr/benchmarks`
pub async fn pdr_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_pdr_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("PDR/XDR benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/pdr/export`
pub async fn pdr_export_handler(Json(req): Json<PdrExportApiRequest>) -> Response {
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
                let analysis = analyze_pdr_astrochem(&core_req);
                ("latex", "tex", format_pdr_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_pdr_bibtex()),
            _ => {
                let analysis = analyze_pdr_astrochem(&core_req);
                ("csv", "csv", format_pdr_csv(&analysis))
            }
        };
        let filename = format!("cgs_pdr_astrochem_{}.{ext}", core_req.preset.id());
        PdrExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("PDR/XDR export failed: {e}") })),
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
    async fn test_pdr_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w64b-pdr-astrochem-test"),
        );
        let app = build_router(state);

        // 1. POST /api/pdr/analyze across all 5 curated presets
        for preset in [
            "orion_bar_pdr",
            "milky_way_gmc",
            "m82_starburst",
            "arp220_ulirg",
            "low_z_dwarf_lmc",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/pdr/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("pdr-analyze-{preset}"));
            assert_eq!(json["slabs"].as_array().unwrap().len(), 80);
            assert_eq!(json["co_sled"].as_array().unwrap().len(), 10);
            assert_eq!(json["sled_templates"].as_array().unwrap().len(), 3);
            assert_eq!(json["benchmark_scorecard"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/pdr/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/pdr/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "pdr-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["sled_templates"].as_array().unwrap().len(), 3);
        assert!(json_bm["obs_benchmarks"].as_array().unwrap().len() >= 8);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 8);

        // 3. POST /api/pdr/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"orion_bar_pdr"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/pdr/export")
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
