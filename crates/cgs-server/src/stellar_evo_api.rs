//! Axum HTTP handlers for Wave 60B (Issue #257 — Stellar Evolution, Gaia DR3
//! Isochrones / HR Diagram & Kepler/TESS Asteroseismology Studio):
//! - `POST /api/stellar-evo/analyze`: Compute single-age MIST/Hurley+00 isochrone,
//!   Gaia DR3 photometry, 6 multi-mass evolutionary tracks, mass-lifetime scaling,
//!   and Kepler/TESS asteroseismology (Delta_nu, nu_max, Delta_Pi_1, Lorentzian PSD).
//! - `GET /api/stellar-evo/benchmarks`: Return 5 curated Gaia DR3 clusters, Kepler
//!   Bedding+11 / Mosser+14 seismic giant benchmarks, solar anchors, and ADS BibTeX.
//! - `POST /api/stellar-evo/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX,
//!   or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::stellar_evo::{
    analyze_stellar_evo, format_stellar_evo_apj_latex, format_stellar_evo_bibtex,
    format_stellar_evo_csv, get_stellar_evo_benchmarks, GaiaClusterPreset, SeismicTargetMode,
    StellarEvoRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct StellarEvoApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub age_gyr: Option<f64>,
    #[serde(default)]
    pub feh: Option<f64>,
    #[serde(default)]
    pub ebv: Option<f64>,
    #[serde(default)]
    pub target_mass_msun: Option<f64>,
    #[serde(default)]
    pub seismic_target: Option<String>,
    #[serde(default)]
    pub binary_fraction: Option<f64>,
}

impl StellarEvoApiRequest {
    fn try_into_core(self) -> Result<StellarEvoRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => GaiaClusterPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported Gaia cluster preset '{raw}'"))?,
            _ => GaiaClusterPreset::M67,
        };
        let seismic_target = match self.seismic_target.as_deref() {
            Some(raw) if !raw.trim().is_empty() => Some(
                SeismicTargetMode::from_name(raw)
                    .ok_or_else(|| format!("Unsupported seismic target mode '{raw}'"))?,
            ),
            _ => None,
        };

        Ok(StellarEvoRequest {
            preset,
            age_gyr: self.age_gyr.filter(|v| v.is_finite() && *v > 0.0),
            feh: self.feh.filter(|v| v.is_finite()),
            ebv: self.ebv.filter(|v| v.is_finite() && *v >= 0.0),
            target_mass_msun: self.target_mass_msun.filter(|v| v.is_finite() && *v > 0.0),
            seismic_target,
            binary_fraction: self.binary_fraction.filter(|v| v.is_finite() && *v >= 0.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct StellarEvoExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<StellarEvoApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct StellarEvoExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/stellar-evo/analyze`
pub async fn stellar_evo_analyze_handler(Json(req): Json<StellarEvoApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_stellar_evo(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Stellar evolution analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/stellar-evo/benchmarks`
pub async fn stellar_evo_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_stellar_evo_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(
                serde_json::json!({ "error": format!("Stellar evolution benchmarks failed: {e}") }),
            ),
        )
            .into_response(),
    }
}

/// `POST /api/stellar-evo/export`
pub async fn stellar_evo_export_handler(Json(req): Json<StellarEvoExportApiRequest>) -> Response {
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
                let analysis = analyze_stellar_evo(&core_req);
                ("latex", "tex", format_stellar_evo_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_stellar_evo_bibtex()),
            _ => {
                let analysis = analyze_stellar_evo(&core_req);
                ("csv", "csv", format_stellar_evo_csv(&analysis))
            }
        };
        let filename = format!("cgs_stellar_evo_{}.{ext}", core_req.preset.id());
        StellarEvoExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Stellar evolution export failed: {e}") })),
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
    async fn test_stellar_evo_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w60b-stellar-evo-test"),
        );
        let app = build_router(state);

        // 1. POST /api/stellar-evo/analyze across all 5 Gaia DR3 cluster presets
        for preset in ["m67", "pleiades", "hyades", "47_tuc", "ngc6791"] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/stellar-evo/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("stellar-evo-analyze-{preset}"));
            assert!(json["isochrone"].as_array().unwrap().len() >= 100);
            assert_eq!(json["tracks"].as_array().unwrap().len(), 6);
            assert_eq!(json["cluster_comparison"].as_array().unwrap().len(), 5);
            assert_eq!(
                json["asteroseismology"]["psd"].as_array().unwrap().len(),
                320
            );
        }

        // 2. GET /api/stellar-evo/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/stellar-evo/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "stellar-evo-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["seismic_giants"].as_array().unwrap().len() >= 90);
        assert_eq!(json_bm["cluster_comparison"].as_array().unwrap().len(), 5);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 9);

        // 3. POST /api/stellar-evo/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str = format!(r#"{{"format":"{fmt}","params":{{"preset":"m67"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/stellar-evo/export")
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
