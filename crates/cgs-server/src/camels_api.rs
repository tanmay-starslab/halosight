//! Axum HTTP handlers for the CAMELS Cosmological & Feedback Parameter Suite:
//! - `POST /api/camels/analyze`: Evaluate IllustrisTNG, SIMBA, and Astrid CGM baryon retention,
//!   O VI / Mg II / C IV covering fractions, thermal pressure profiles, and P(k)/P_DMO(k).
//! - `POST /api/camels/export`: Export RFC-4180 CSV or ApJ `deluxetable*` LaTeX comparison table.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::camels_suite::{
    analyze_camels_suite, format_camels_apj_latex, format_camels_csv, CamelsAnalyzeRequest,
    CamelsSetKind,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct CamelsAnalyzeApiRequest {
    #[serde(default)]
    pub omega_m: Option<f64>,
    #[serde(default)]
    pub sigma_8: Option<f64>,
    #[serde(default)]
    pub a_sn1: Option<f64>,
    #[serde(default)]
    pub a_sn2: Option<f64>,
    #[serde(default)]
    pub a_agn1: Option<f64>,
    #[serde(default)]
    pub a_agn2: Option<f64>,
    #[serde(default)]
    pub log10_m_halo: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub set_kind: Option<String>,
    #[serde(default)]
    pub n_radial: Option<usize>,
    #[serde(default)]
    pub n_k: Option<usize>,
}

impl CamelsAnalyzeApiRequest {
    fn try_into_core(self) -> Result<CamelsAnalyzeRequest, String> {
        let set_kind = match self.set_kind.as_deref() {
            Some(raw) if !raw.trim().is_empty() => CamelsSetKind::from_name(raw)
                .ok_or_else(|| format!("Unsupported CAMELS set_kind '{raw}' (expected 1P or LH)"))?,
            _ => CamelsSetKind::OneParam,
        };
        let defaults = CamelsAnalyzeRequest::default();
        Ok(CamelsAnalyzeRequest {
            omega_m: self
                .omega_m
                .filter(|v| v.is_finite())
                .unwrap_or(defaults.omega_m),
            sigma_8: self
                .sigma_8
                .filter(|v| v.is_finite())
                .unwrap_or(defaults.sigma_8),
            a_sn1: self
                .a_sn1
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_sn1),
            a_sn2: self
                .a_sn2
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_sn2),
            a_agn1: self
                .a_agn1
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_agn1),
            a_agn2: self
                .a_agn2
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(defaults.a_agn2),
            log10_m_halo: self
                .log10_m_halo
                .filter(|v| v.is_finite())
                .unwrap_or(defaults.log10_m_halo),
            z: self
                .z
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(defaults.z),
            set_kind,
            n_radial: self.n_radial.unwrap_or(defaults.n_radial).clamp(16, 96),
            n_k: self.n_k.unwrap_or(defaults.n_k).clamp(24, 128),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CamelsExportApiRequest {
    /// `"csv"` or `"latex"` (`"apj_latex"`, `"tex"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<CamelsAnalyzeApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct CamelsExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/camels/analyze`
pub async fn camels_analyze_handler(Json(req): Json<CamelsAnalyzeApiRequest>) -> Response {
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

    match tokio::task::spawn_blocking(move || analyze_camels_suite(&core_req)).await {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CAMELS analysis task failed: {err}") })),
        )
            .into_response(),
    }
}

/// `POST /api/camels/export`
pub async fn camels_export_handler(Json(req): Json<CamelsExportApiRequest>) -> Response {
    let fmt = req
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

    match tokio::task::spawn_blocking(move || {
        let res = analyze_camels_suite(&core_req);
        match fmt.as_str() {
            "csv" => Ok(CamelsExportApiResponse {
                format: "csv".to_string(),
                filename: format!("camels_{}_comparison.csv", res.params.set_kind.id()),
                content: format_camels_csv(&res),
            }),
            "latex" | "apj_latex" | "tex" => Ok(CamelsExportApiResponse {
                format: "latex".to_string(),
                filename: format!("camels_{}_table.tex", res.params.set_kind.id()),
                content: format_camels_apj_latex(&res),
            }),
            other => Err(format!(
                "Unsupported CAMELS export format '{other}' (expected csv or latex)"
            )),
        }
    })
    .await
    {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(err) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CAMELS export task failed: {err}") })),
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
    async fn test_camels_analyze_and_export_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w31b-camels-suite-test"),
        );
        let app = build_router(state);

        // 1. POST /api/camels/analyze (fiducial 1P)
        let req_fid = Request::builder()
            .method("POST")
            .uri("/api/camels/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"omega_m":0.30,"sigma_8":0.80,"a_sn1":1.0,"a_agn1":1.0,"log10_m_halo":12.0,"z":0.0,"set_kind":"1P"}"#,
            ))
            .unwrap();
        let resp_fid = app.clone().oneshot(req_fid).await.unwrap();
        assert_eq!(resp_fid.status(), StatusCode::OK);
        let bytes_fid = resp_fid.into_body().collect().await.unwrap().to_bytes();
        let json_fid: serde_json::Value = serde_json::from_slice(&bytes_fid).unwrap();
        assert_json_all_finite(&json_fid, "camels-fid");
        let suites_fid = json_fid["suites"].as_array().unwrap();
        assert_eq!(suites_fid.len(), 3);
        assert_eq!(suites_fid[0]["suite_id"], "illustris_tng");
        assert_eq!(suites_fid[1]["suite_id"], "simba");
        assert_eq!(suites_fid[2]["suite_id"], "astrid");

        // 2. POST /api/camels/analyze (strong AGN LH) -> lower central baryon fraction & P(k)
        let req_agn = Request::builder()
            .method("POST")
            .uri("/api/camels/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"omega_m":0.30,"sigma_8":0.80,"a_sn1":1.0,"a_agn1":3.5,"log10_m_halo":12.0,"z":0.0,"set_kind":"LH"}"#,
            ))
            .unwrap();
        let resp_agn = app.clone().oneshot(req_agn).await.unwrap();
        assert_eq!(resp_agn.status(), StatusCode::OK);
        let bytes_agn = resp_agn.into_body().collect().await.unwrap().to_bytes();
        let json_agn: serde_json::Value = serde_json::from_slice(&bytes_agn).unwrap();
        assert_json_all_finite(&json_agn, "camels-strong-agn");
        let suites_agn = json_agn["suites"].as_array().unwrap();
        for i in 0..3 {
            assert!(
                suites_agn[i]["summary"]["f_b_at_025_r200"].as_f64().unwrap()
                    < suites_fid[i]["summary"]["f_b_at_025_r200"].as_f64().unwrap()
            );
            assert!(
                suites_agn[i]["summary"]["pk_ratio_k5"].as_f64().unwrap()
                    < suites_fid[i]["summary"]["pk_ratio_k5"].as_f64().unwrap()
            );
        }

        // 3. POST /api/camels/export (csv & latex)
        for fmt in ["csv", "latex"] {
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/camels/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"omega_m":0.30,"a_agn1":2.0}}}}"#
                )))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            assert!(!json_ex["content"].as_str().unwrap().is_empty());
        }
    }
}
