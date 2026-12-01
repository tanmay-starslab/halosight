//! Axum HTTP handlers for Wave 63A (Issue #276 — Gamma-Ray Bursts (GRBs), Relativistic
//! Structured-Jet Afterglows (GW170817 / BOAT 221009A) & Synchrotron Closure Observatory):
//! - `POST /api/grb/analyze`: Run Blandford-McKee blastwave dynamics, concentric-ring structured
//!   off-axis jet EATS Doppler integration, broadband Radio-to-TeV Synchrotron + SSC SED, exact
//!   closure relations, Amati plane, and 5-GRB benchmark scorecard.
//! - `GET /api/grb/benchmarks`: Return 5 curated GRB presets, 14 Amati catalog objects, digitized
//!   GW170817 VLA/Chandra observations, observatory sensitivities, and 9 ADS BibTeX entries.
//! - `POST /api/grb/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::grb_afterglow::{
    analyze_grb_afterglow, format_grb_apj_latex, format_grb_bibtex, format_grb_csv,
    get_grb_benchmarks, GrbAfterglowRequest, GrbPreset, JetStructureKind, MediumKind,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct GrbAfterglowApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub medium_kind: Option<String>,
    #[serde(default)]
    pub density_k: Option<u8>,
    #[serde(default)]
    pub jet_structure: Option<String>,
    #[serde(default)]
    pub log10_ek_iso_erg: Option<f64>,
    #[serde(default)]
    pub log10_n0_or_astar: Option<f64>,
    #[serde(default)]
    pub electron_p: Option<f64>,
    #[serde(default)]
    pub log10_eps_e: Option<f64>,
    #[serde(default)]
    pub log10_eps_b: Option<f64>,
    #[serde(default)]
    pub theta_j_deg: Option<f64>,
    #[serde(default)]
    pub theta_v_deg: Option<f64>,
    #[serde(default)]
    pub gamma_0: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub sed_epoch_days: Option<f64>,
}

impl GrbAfterglowApiRequest {
    fn try_into_core(self) -> Result<GrbAfterglowRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => GrbPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported GRB preset '{raw}'"))?,
            _ => GrbPreset::Grb170817aGw,
        };
        let base = GrbAfterglowRequest::from_preset(preset);

        let medium_kind = if self.density_k.is_some()
            || self.medium_kind.as_deref().is_some_and(|s| !s.trim().is_empty())
        {
            MediumKind::from_k_or_name(self.density_k, self.medium_kind.as_deref())
                .ok_or_else(|| "Unsupported medium_kind / density_k (expected ism/0 or wind/2)".to_string())?
        } else {
            base.medium_kind
        };

        let jet_structure = match self.jet_structure.as_deref() {
            Some(raw) if !raw.trim().is_empty() => JetStructureKind::from_name(raw)
                .ok_or_else(|| format!("Unsupported jet_structure '{raw}'"))?,
            _ => base.jet_structure,
        };

        Ok(GrbAfterglowRequest {
            preset,
            medium_kind,
            jet_structure,
            log10_ek_iso_erg: self
                .log10_ek_iso_erg
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_ek_iso_erg),
            log10_n0_or_astar: self
                .log10_n0_or_astar
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_n0_or_astar),
            electron_p: self
                .electron_p
                .filter(|v| v.is_finite())
                .unwrap_or(base.electron_p),
            log10_eps_e: self
                .log10_eps_e
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_eps_e),
            log10_eps_b: self
                .log10_eps_b
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_eps_b),
            theta_j_deg: self
                .theta_j_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.theta_j_deg),
            theta_v_deg: self
                .theta_v_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.theta_v_deg),
            gamma_0: self.gamma_0.filter(|v| v.is_finite()).unwrap_or(base.gamma_0),
            redshift: self
                .redshift
                .filter(|v| v.is_finite())
                .unwrap_or(base.redshift),
            sed_epoch_days: self
                .sed_epoch_days
                .filter(|v| v.is_finite())
                .unwrap_or(base.sed_epoch_days),
        }
        .sanitized())
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct GrbExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<GrbAfterglowApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct GrbExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/grb/analyze`
pub async fn grb_analyze_handler(Json(req): Json<GrbAfterglowApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_grb_afterglow(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("GRB afterglow analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/grb/benchmarks`
pub async fn grb_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_grb_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("GRB benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/grb/export`
pub async fn grb_export_handler(Json(req): Json<GrbExportApiRequest>) -> Response {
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
                let analysis = analyze_grb_afterglow(&core_req);
                ("latex", "tex", format_grb_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_grb_bibtex()),
            _ => {
                let analysis = analyze_grb_afterglow(&core_req);
                ("csv", "csv", format_grb_csv(&analysis))
            }
        };
        let filename = format!("cgs_grb_afterglow_{}.{ext}", core_req.preset.id());
        GrbExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("GRB export failed: {e}") })),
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
    async fn test_grb_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w63a-grb-afterglow-test"),
        );
        let app = build_router(state);

        // 1. POST /api/grb/analyze across all 5 GRB presets
        for preset in [
            "grb170817a_gw",
            "grb221009a_boat",
            "grb190114c_tev",
            "grb130427a",
            "grb090510_short",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/grb/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("grb-analyze-{preset}"));
            assert_eq!(json["light_curves"].as_array().unwrap().len(), 80);
            assert_eq!(json["jet_profile"].as_array().unwrap().len(), 64);
            assert_eq!(json["sed"].as_array().unwrap().len(), 160);
            assert_eq!(json["amati_catalog"].as_array().unwrap().len(), 14);
            assert_eq!(json["benchmark_scorecard"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/grb/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/grb/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "grb-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["amati_catalog"].as_array().unwrap().len(), 14);
        assert!(json_bm["gw170817_obs_points"].as_array().unwrap().len() >= 14);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 9);

        // 3. POST /api/grb/export for csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"grb170817a_gw"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/grb/export")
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
