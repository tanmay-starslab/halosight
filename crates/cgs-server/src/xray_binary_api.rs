//! Axum HTTP handlers for Wave 62B (Issue #271 — Relativistic Black Hole X-Ray Binaries,
//! Fe K-alpha Spin Line Profile, Comptonization & Hardness-Intensity Hysteresis Observatory):
//! - `POST /api/xray-binary/analyze`: Run Kerr ISCO/efficiency, relativistic ray-traced Fe K-alpha
//!   diskline, broadband 0.5-200 keV diskbb + nthComp + reflection continuum, radial disk profile,
//!   HID Q-diagram hysteresis track, Fundamental Plane, and 5-BHXRB catalog scorecard.
//! - `GET /api/xray-binary/benchmarks`: Return 5 curated BHXRB presets, Fundamental Plane anchors,
//!   constants, and 10 ADS BibTeX entries.
//! - `POST /api/xray-binary/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::xray_binary::{
    analyze_xray_binary, format_xray_binary_apj_latex, format_xray_binary_bibtex,
    format_xray_binary_csv, get_xray_binary_benchmarks, BhxrbPreset, XrayBinaryRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct XrayBinaryApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub m_bh_msun: Option<f64>,
    #[serde(default)]
    pub spin_a: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub distance_kpc: Option<f64>,
    #[serde(default)]
    pub edd_fraction: Option<f64>,
    #[serde(default)]
    pub photon_index_gamma: Option<f64>,
    #[serde(default)]
    pub e_cut_kev: Option<f64>,
    #[serde(default)]
    pub scattering_frac: Option<f64>,
    #[serde(default)]
    pub emissivity_q: Option<f64>,
    #[serde(default)]
    pub reflection_frac: Option<f64>,
    #[serde(default)]
    pub nh_1e22_cm2: Option<f64>,
    #[serde(default)]
    pub r_in_over_isco: Option<f64>,
}

impl XrayBinaryApiRequest {
    fn try_into_core(self) -> Result<XrayBinaryRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => BhxrbPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported BHXRB preset '{raw}'"))?,
            _ => BhxrbPreset::Gx3394Hard,
        };
        let base = XrayBinaryRequest::from_preset(preset);

        Ok(XrayBinaryRequest {
            preset,
            m_bh_msun: self
                .m_bh_msun
                .filter(|v| v.is_finite())
                .unwrap_or(base.m_bh_msun)
                .clamp(3.0, 50.0),
            spin_a: self
                .spin_a
                .filter(|v| v.is_finite())
                .unwrap_or(base.spin_a)
                .clamp(-0.998, 0.998),
            inclination_deg: self
                .inclination_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.inclination_deg)
                .clamp(5.0, 85.0),
            distance_kpc: self
                .distance_kpc
                .filter(|v| v.is_finite())
                .unwrap_or(base.distance_kpc)
                .clamp(0.5, 100.0),
            edd_fraction: self
                .edd_fraction
                .filter(|v| v.is_finite())
                .unwrap_or(base.edd_fraction)
                .clamp(0.001, 2.0),
            photon_index_gamma: self
                .photon_index_gamma
                .filter(|v| v.is_finite())
                .unwrap_or(base.photon_index_gamma)
                .clamp(1.4, 2.8),
            e_cut_kev: self
                .e_cut_kev
                .filter(|v| v.is_finite())
                .unwrap_or(base.e_cut_kev)
                .clamp(20.0, 300.0),
            scattering_frac: self
                .scattering_frac
                .filter(|v| v.is_finite())
                .unwrap_or(base.scattering_frac)
                .clamp(0.02, 0.95),
            emissivity_q: self
                .emissivity_q
                .filter(|v| v.is_finite())
                .unwrap_or(base.emissivity_q)
                .clamp(2.5, 7.0),
            reflection_frac: self
                .reflection_frac
                .filter(|v| v.is_finite())
                .unwrap_or(base.reflection_frac)
                .clamp(0.0, 3.0),
            nh_1e22_cm2: self
                .nh_1e22_cm2
                .filter(|v| v.is_finite())
                .unwrap_or(base.nh_1e22_cm2)
                .clamp(0.01, 10.0),
            r_in_over_isco: self
                .r_in_over_isco
                .filter(|v| v.is_finite())
                .unwrap_or(base.r_in_over_isco)
                .clamp(1.0, 12.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct XrayBinaryExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<XrayBinaryApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct XrayBinaryExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/xray-binary/analyze`
pub async fn xray_binary_analyze_handler(Json(req): Json<XrayBinaryApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_xray_binary(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("X-ray binary analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/xray-binary/benchmarks`
pub async fn xray_binary_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_xray_binary_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("X-ray binary benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/xray-binary/export`
pub async fn xray_binary_export_handler(Json(req): Json<XrayBinaryExportApiRequest>) -> Response {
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
                let analysis = analyze_xray_binary(&core_req);
                ("latex", "tex", format_xray_binary_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_xray_binary_bibtex()),
            _ => {
                let analysis = analyze_xray_binary(&core_req);
                ("csv", "csv", format_xray_binary_csv(&analysis))
            }
        };
        let filename = format!("cgs_xray_binary_{}.{ext}", core_req.preset.id());
        XrayBinaryExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("X-ray binary export failed: {e}") })),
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
    async fn test_xray_binary_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w62b-xray-binary-test"),
        );
        let app = build_router(state);

        // 1. POST /api/xray-binary/analyze across all 5 BHXRB presets
        for preset in [
            "cygnus_x1",
            "gx339_4_hard",
            "grs1915_soft",
            "maxi_j1820",
            "lmc_x1",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/xray-binary/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("xray-binary-analyze-{preset}"));
            assert_eq!(json["fe_line_profile"].as_array().unwrap().len(), 160);
            assert_eq!(json["sed"].as_array().unwrap().len(), 220);
            assert_eq!(json["kerr_spin_curve"].as_array().unwrap().len(), 101);
            assert_eq!(json["catalog_scorecard"].as_array().unwrap().len(), 5);
            assert!(json["hid_track"].as_array().unwrap().len() >= 50);
        }

        // 2. GET /api/xray-binary/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/xray-binary/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "xray-binary-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["fundamental_plane_anchors"].as_array().unwrap().len() >= 10);
        assert_eq!(json_bm["bibtex_refs"].as_array().unwrap().len(), 10);

        // 3. POST /api/xray-binary/export for csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"gx339_4_hard"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/xray-binary/export")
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
