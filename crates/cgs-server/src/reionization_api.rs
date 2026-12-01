//! Axum HTTP handlers for Wave 59B (Issue #253 — Cosmic Dawn, JWST High-z UV Luminosity
//! Function, Reionization History x_HI(z) & 21 cm Global Signal Studio):
//! - `POST /api/reionization/analyze`: Compute high-z UVLF (Schechter / DPL + bursty
//!   sigma_UV + dust A_UV), cosmic rho_UV(z), Madau+99 / Robertson+15 Q_HII(z) ODE,
//!   Planck 2018 tau_e comparison, and 40-220 MHz 21 cm global signal delta T_b(nu).
//! - `GET /api/reionization/benchmarks`: Return 5 curated presets, digitized JWST/HST
//!   UVLF points, QSO/JWST/Ly-alpha x_HI(z) constraints, Planck18 tau_e, 21 cm radio
//!   experiment sensitivity floors, and ADS BibTeX entries.
//! - `POST /api/reionization/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX,
//!   or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::reionization::{
    analyze_reionization, format_reionization_apj_latex, format_reionization_bibtex,
    format_reionization_csv, get_reionization_benchmarks, ReionizationPreset, ReionizationRequest,
    UvlfModelKind,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct ReionizationApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub uvlf_model: Option<String>,
    #[serde(default)]
    pub f_esc: Option<f64>,
    #[serde(default)]
    pub f_esc_slope: Option<f64>,
    #[serde(default)]
    pub log10_xi_ion: Option<f64>,
    #[serde(default)]
    pub m_uv_lim: Option<f64>,
    #[serde(default)]
    pub c_hii_z6: Option<f64>,
    #[serde(default)]
    pub sigma_uv: Option<f64>,
    #[serde(default)]
    pub dust_scale: Option<f64>,
    #[serde(default)]
    pub f_x: Option<f64>,
    #[serde(default)]
    pub f_alpha: Option<f64>,
}

impl ReionizationApiRequest {
    fn try_into_core(self) -> Result<ReionizationRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => ReionizationPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported reionization preset '{raw}'"))?,
            _ => ReionizationPreset::FiducialJwstPlanck,
        };
        let uvlf_model = match self.uvlf_model.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(
                UvlfModelKind::from_name(raw)
                    .ok_or_else(|| format!("Unsupported UVLF model '{raw}'"))?,
            ),
            _ => None,
        };

        Ok(ReionizationRequest {
            preset,
            uvlf_model,
            f_esc: self.f_esc.filter(|v| v.is_finite() && *v > 0.0),
            f_esc_slope: self.f_esc_slope.filter(|v| v.is_finite()),
            log10_xi_ion: self.log10_xi_ion.filter(|v| v.is_finite()),
            m_uv_lim: self.m_uv_lim.filter(|v| v.is_finite()),
            c_hii_z6: self.c_hii_z6.filter(|v| v.is_finite() && *v > 0.0),
            sigma_uv: self.sigma_uv.filter(|v| v.is_finite() && *v >= 0.0),
            dust_scale: self.dust_scale.filter(|v| v.is_finite() && *v >= 0.0),
            f_x: self.f_x.filter(|v| v.is_finite() && *v > 0.0),
            f_alpha: self.f_alpha.filter(|v| v.is_finite() && *v > 0.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ReionizationExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<ReionizationApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct ReionizationExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/reionization/analyze`
pub async fn reionization_analyze_handler(Json(req): Json<ReionizationApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_reionization(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Reionization analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/reionization/benchmarks`
pub async fn reionization_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_reionization_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Reionization benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/reionization/export`
pub async fn reionization_export_handler(
    Json(req): Json<ReionizationExportApiRequest>,
) -> Response {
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
                let analysis = analyze_reionization(&core_req);
                ("latex", "tex", format_reionization_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_reionization_bibtex()),
            _ => {
                let analysis = analyze_reionization(&core_req);
                ("csv", "csv", format_reionization_csv(&analysis))
            }
        };
        let filename = format!("cgs_reionization_{}.{ext}", core_req.preset.id());
        ReionizationExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Reionization export failed: {e}") })),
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
    async fn test_reionization_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w59b-reionization-test"),
        );
        let app = build_router(state);

        // 1. POST /api/reionization/analyze across all 5 presets
        for preset in [
            "fiducial_jwst_planck",
            "bursty_fire_z12",
            "late_reionization_thesan",
            "early_high_fesc",
            "cold_igm_low_fx",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/reionization/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("reionization-analyze-{preset}"));
            assert_eq!(json["history"].as_array().unwrap().len(), 161);
            assert_eq!(json["uvlf_slices"].as_array().unwrap().len(), 5);
            assert_eq!(json["global_21cm"].as_array().unwrap().len(), 181);
            assert_eq!(json["preset_comparison"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/reionization/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/reionization/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "reionization-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["uvlf_points"].as_array().unwrap().len() >= 15);
        assert!(json_bm["xhi_constraints"].as_array().unwrap().len() >= 8);
        assert_eq!(json_bm["radio_experiments"].as_array().unwrap().len(), 4);
        assert_eq!(json_bm["bibtex_refs"].as_array().unwrap().len(), 10);

        // 3. POST /api/reionization/export for csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"fiducial_jwst_planck"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/reionization/export")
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
