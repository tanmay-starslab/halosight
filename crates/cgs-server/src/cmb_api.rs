//! Axum HTTP handlers for Wave 61A (Issue #264 — CMB Temperature, Polarization
//! TT / TE / EE / BB & Gravitational Lensing Power Spectra Studio):
//! - `POST /api/cmb/analyze`: Compute recombination & acoustic geometry ($z_*$,
//!   $r_s$, $100\theta_*$, $\ell_A$, $R_*$, $\ell_D$, $\sigma_8$), calibrated
//!   $D_\ell^{TT}, D_\ell^{TE}, D_\ell^{EE}, D_\ell^{BB}$ and lensing
//!   $L^2(L+1)^2 C_L^{\phi\phi}/(2\pi)$ spectra over $\ell \in [2, 4000]$,
//!   fractional residuals vs. Planck 2018, and 5-preset survey scorecard.
//! - `GET /api/cmb/benchmarks`: Return 5 curated presets, digitized Planck 2018,
//!   ACT DR6, SPT-3G, BICEP/Keck BK18 bandpowers, CMB-S4 / LiteBIRD forecasts,
//!   and 9 verified ADS BibTeX entries.
//! - `POST /api/cmb/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or
//!   ADS BibTeX.

use axum::{
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use std::sync::OnceLock;
use cgs_core::cmb_spectra::{
    analyze_cmb_spectra, format_cmb_apj_latex, format_cmb_bibtex, format_cmb_csv,
    get_cmb_benchmarks, CmbPreset, CmbSpectraRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct CmbAnalyzeApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub h0: Option<f64>,
    #[serde(default)]
    pub omega_b_h2: Option<f64>,
    #[serde(default)]
    pub omega_c_h2: Option<f64>,
    #[serde(default)]
    pub n_s: Option<f64>,
    #[serde(default)]
    pub ln10_as: Option<f64>,
    #[serde(default)]
    pub tau_reio: Option<f64>,
    #[serde(default)]
    pub r_tensor: Option<f64>,
    #[serde(default)]
    pub n_eff: Option<f64>,
    #[serde(default)]
    pub sum_mnu_ev: Option<f64>,
    #[serde(default)]
    pub a_lens: Option<f64>,
}

impl CmbAnalyzeApiRequest {
    fn try_into_core(self) -> Result<CmbSpectraRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => CmbPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported CMB cosmology preset '{raw}'"))?,
            _ => CmbPreset::Planck18Lcdm,
        };

        Ok(CmbSpectraRequest {
            preset,
            h0: self.h0.filter(|v| v.is_finite() && *v > 0.0),
            omega_b_h2: self.omega_b_h2.filter(|v| v.is_finite() && *v > 0.0),
            omega_c_h2: self.omega_c_h2.filter(|v| v.is_finite() && *v > 0.0),
            n_s: self.n_s.filter(|v| v.is_finite() && *v > 0.0),
            ln10_as: self.ln10_as.filter(|v| v.is_finite()),
            tau_reio: self.tau_reio.filter(|v| v.is_finite() && *v > 0.0),
            r_tensor: self.r_tensor.filter(|v| v.is_finite() && *v >= 0.0),
            n_eff: self.n_eff.filter(|v| v.is_finite() && *v > 0.0),
            sum_mnu_ev: self.sum_mnu_ev.filter(|v| v.is_finite() && *v >= 0.0),
            a_lens: self.a_lens.filter(|v| v.is_finite() && *v >= 0.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CmbExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<CmbAnalyzeApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct CmbExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/cmb/analyze`
pub async fn cmb_analyze_handler(Json(req): Json<CmbAnalyzeApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_cmb_spectra(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CMB power spectra analysis failed: {e}") })),
        )
            .into_response(),
    }
}

const CMB_BENCHMARKS_CACHE_CONTROL: &str = "private, no-cache";

/// `GET /api/cmb/benchmarks`
pub async fn cmb_benchmarks_handler(req_headers: HeaderMap) -> Response {
    static CACHED: OnceLock<(axum::body::Bytes, String)> = OnceLock::new();
    let (bytes, etag) = CACHED.get_or_init(|| {
        let bundle = get_cmb_benchmarks();
        let raw = serde_json::to_vec(&bundle).unwrap_or_else(|_| b"{}".to_vec());
        let etag = crate::compute_sha256_etag(&raw);
        (axum::body::Bytes::from(raw), etag)
    });
    crate::bytes_sha256_etag_response(
        &req_headers,
        bytes.clone(),
        etag,
        CMB_BENCHMARKS_CACHE_CONTROL,
    )
}

/// `POST /api/cmb/export`
pub async fn cmb_export_handler(Json(req): Json<CmbExportApiRequest>) -> Response {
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
                let analysis = analyze_cmb_spectra(&core_req);
                ("latex", "tex", format_cmb_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_cmb_bibtex()),
            _ => {
                let analysis = analyze_cmb_spectra(&core_req);
                ("csv", "csv", format_cmb_csv(&analysis))
            }
        };
        let filename = format!("cgs_cmb_spectra_{}.{ext}", core_req.preset.id());
        CmbExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("CMB export failed: {e}") })),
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
    async fn test_cmb_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w61a-cmb-spectra-test"),
        );
        let app = build_router(state);

        // 1. POST /api/cmb/analyze across all 5 curated presets
        for preset in [
            "planck18_lcdm",
            "act_dr6_high_l",
            "early_dark_energy_h0",
            "neutrino_mass_03ev",
            "inflation_r003_bicep",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/cmb/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("cmb-analyze-{preset}"));
            assert!(json["spectra"].as_array().unwrap().len() >= 300);
            assert_eq!(json["peak_markers"].as_array().unwrap().len(), 5);
            assert_eq!(json["preset_scorecard"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/cmb/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/cmb/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "cmb-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["planck18_tt"].as_array().unwrap().len() >= 25);
        assert!(json_bm["act_dr6_tt"].as_array().unwrap().len() >= 10);
        assert!(json_bm["spt3g_tt"].as_array().unwrap().len() >= 8);
        assert!(json_bm["bicep_keck_bk18_bb"].as_array().unwrap().len() >= 9);
        assert!(json_bm["bb_forecasts"].as_array().unwrap().len() >= 20);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 9);

        // 3. POST /api/cmb/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"inflation_r003_bicep"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/cmb/export")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            assert_json_all_finite(&json_ex, &format!("cmb-export-{fmt}"));
            let content = json_ex["content"].as_str().unwrap();
            assert!(!content.is_empty());
            assert!(!content.contains("NaN") && !content.contains("Infinity"));
        }
    }

    #[tokio::test]
    async fn cmb_benchmarks_handler_supports_rfc9110_etag_and_304() {
        use axum::http::header;

        let state = AppState::new(
            crate::test_temp::unique_test_dir("cgs-cmb-etag-ui"),
            crate::test_temp::unique_test_dir("cgs-cmb-etag-cache"),
        );
        let app = build_router(state);

        // 1. Initial GET -> 200 OK with quoted strong SHA-256 ETag and MISS
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/cmb/benchmarks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/cmb/benchmarks must emit ETag")
            .to_string();
        assert!(
            etag.starts_with('"') && etag.ends_with('"') && etag.len() == 34,
            "expected quoted 32-hex SHA-256 ETag, got {etag}"
        );
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let j1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        assert_eq!(j1["presets"].as_array().unwrap().len(), 5);

        // 2. Conditional GET with exact If-None-Match -> 304 Not Modified with empty body
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/cmb/benchmarks")
                    .header(header::IF_NONE_MATCH, &etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            r2.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        assert_eq!(
            r2.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r2.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        assert!(r2.into_body().collect().await.unwrap().to_bytes().is_empty());

        // 3. Weak If-None-Match -> 304 Not Modified per RFC 9110 §13.1.2
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/cmb/benchmarks")
                    .header(header::IF_NONE_MATCH, format!("W/{etag}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::NOT_MODIFIED);
        assert!(r3.into_body().collect().await.unwrap().to_bytes().is_empty());

        // 4. Non-matching If-None-Match -> 200 OK with MISS and identical ETag
        let r4 = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/cmb/benchmarks")
                    .header(header::IF_NONE_MATCH, "\"00000000000000000000000000000000\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(
            r4.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        assert_eq!(
            r4.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        let b4 = r4.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(b4, b1);
    }
}
