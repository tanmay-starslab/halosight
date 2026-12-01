//! Axum HTTP handlers for Wave 58A (Issue #244 — Cosmological Large-Scale Structure P(k),
//! BAO Sound Horizon, RSD (f*sigma8) & Tinker+08/10 Halo Mass Function Studio):
//! - `POST /api/lss/analyze`: Compute Eisenstein & Hu (1998) P(k), Takahashi+12 Halofit,
//!   hydrodynamical baryonic feedback suppression S_bary(k), 2D Kaiser+FoG RSD & multipoles,
//!   regularized BAO correlation function xi(r), and Tinker+08/10 HMF + halo bias.
//! - `GET /api/lss/benchmarks`: Return curated cosmology presets, baryonic feedback suites,
//!   DESI Y1 (2024) BAO distances, BOSS/eBOSS/DESI f*sigma8(z) points, and ADS BibTeX entries.
//! - `POST /api/lss/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::lss_bao::{
    analyze_lss_bao, format_lss_bao_apj_latex, format_lss_bao_bibtex, format_lss_bao_csv,
    get_lss_benchmarks, BaryonModel, LssBaoRequest, LssPreset,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct LssAnalyzeApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub baryon_model: Option<String>,
    #[serde(default)]
    pub h: Option<f64>,
    #[serde(default)]
    pub omega_m: Option<f64>,
    #[serde(default)]
    pub omega_b: Option<f64>,
    #[serde(default)]
    pub omega_k: Option<f64>,
    #[serde(default)]
    pub sigma8: Option<f64>,
    #[serde(default)]
    pub n_s: Option<f64>,
    #[serde(default)]
    pub w0: Option<f64>,
    #[serde(default)]
    pub wa: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub bias_b1: Option<f64>,
    #[serde(default)]
    pub sigma_v_kms: Option<f64>,
    #[serde(default)]
    pub sigma_nl_bao_hmpc: Option<f64>,
    #[serde(default)]
    pub n_k: Option<usize>,
    #[serde(default)]
    pub rsd_grid_size: Option<usize>,
}

impl LssAnalyzeApiRequest {
    fn try_into_core(self) -> Result<LssBaoRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => LssPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported LSS cosmology preset '{raw}'"))?,
            _ => LssPreset::Planck18Tng300,
        };
        let baryon_model = match self.baryon_model.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(
                BaryonModel::from_name(raw)
                    .ok_or_else(|| format!("Unsupported baryonic feedback model '{raw}'"))?,
            ),
            _ => None,
        };

        Ok(LssBaoRequest {
            preset,
            baryon_model,
            h: self.h.filter(|v| v.is_finite() && *v > 0.0),
            omega_m: self.omega_m.filter(|v| v.is_finite() && *v > 0.0),
            omega_b: self.omega_b.filter(|v| v.is_finite() && *v > 0.0),
            omega_k: self.omega_k.filter(|v| v.is_finite()),
            sigma8: self.sigma8.filter(|v| v.is_finite() && *v > 0.0),
            n_s: self.n_s.filter(|v| v.is_finite() && *v > 0.0),
            w0: self.w0.filter(|v| v.is_finite()),
            wa: self.wa.filter(|v| v.is_finite()),
            z: self.z.filter(|v| v.is_finite() && *v >= 0.0),
            bias_b1: self.bias_b1.filter(|v| v.is_finite() && *v > 0.0),
            sigma_v_kms: self.sigma_v_kms.filter(|v| v.is_finite() && *v > 0.0),
            sigma_nl_bao_hmpc: self.sigma_nl_bao_hmpc.filter(|v| v.is_finite() && *v > 0.0),
            n_k: self.n_k.unwrap_or(140).clamp(64, 240),
            rsd_grid_size: self.rsd_grid_size.unwrap_or(56).clamp(32, 64),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct LssExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<LssAnalyzeApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct LssExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/lss/analyze`
pub async fn lss_analyze_handler(Json(req): Json<LssAnalyzeApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_lss_bao(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("LSS / BAO analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/lss/benchmarks`
pub async fn lss_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_lss_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("LSS / BAO benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/lss/export`
pub async fn lss_export_handler(Json(req): Json<LssExportApiRequest>) -> Response {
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
                let analysis = analyze_lss_bao(&core_req);
                ("latex", "tex", format_lss_bao_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_lss_bao_bibtex()),
            _ => {
                let analysis = analyze_lss_bao(&core_req);
                ("csv", "csv", format_lss_bao_csv(&analysis))
            }
        };
        let filename = format!("cgs_lss_bao_{}.{ext}", core_req.preset.id());
        LssExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("LSS / BAO export failed: {e}") })),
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
    async fn test_lss_bao_all_three_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w58a-lss-bao-test"),
        );
        let app = build_router(state);

        // 1. POST /api/lss/analyze across all 5 curated presets
        for preset in [
            "planck18_tng300",
            "desi_y1_w0wa",
            "simba_agn_jets",
            "euclid_z1",
            "flamingo_cluster",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}","n_k":96,"rsd_grid_size":48}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/lss/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("lss-analyze-{preset}"));
            assert_eq!(json["pk_spectrum"].as_array().unwrap().len(), 96);
            assert_eq!(json["rsd_2d_pk"].as_array().unwrap().len(), 48 * 48);
            assert!(!json["xi_profile"].as_array().unwrap().is_empty());
            assert!(!json["hmf_curve"].as_array().unwrap().is_empty());
        }

        // 2. GET /api/lss/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/lss/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "lss-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["baryon_models"].as_array().unwrap().len(), 5);
        assert!(json_bm["desi_bao_points"].as_array().unwrap().len() >= 7);
        assert!(json_bm["fsigma8_points"].as_array().unwrap().len() >= 8);
        assert!(!json_bm["bibtex_refs"].as_array().unwrap().is_empty());

        // 3. POST /api/lss/export (csv, latex, bibtex)
        for fmt in ["csv", "latex", "bibtex"] {
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/lss/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"preset":"desi_y1_w0wa","n_k":96,"rsd_grid_size":48}}}}"#
                )))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            assert_json_all_finite(&json_ex, &format!("lss-export-{fmt}"));
            assert!(!json_ex["content"].as_str().unwrap().is_empty());
        }
    }
}
