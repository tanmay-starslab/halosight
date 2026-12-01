//! Axum HTTP handlers for Wave 64A (Issue #282 — Multi-Messenger Blazar & Seyfert Neutrino
//! Observatory: `IceCube / Fermi-LAT / CTA` — TXS 0506+056 & NGC 1068):
//! - `POST /api/blazar-neutrino/analyze`: Run the one-zone lepto-hadronic jet & Seyfert corona
//!   broadband photon + neutrino SED engine, IceCube effective area convolution, Doppler beaming
//!   profile, Domínguez+11 EBL horizon, and 5-source multi-messenger benchmark scorecard.
//! - `GET /api/blazar-neutrino/benchmarks`: Return 5 landmark presets, Ghisellini+17 Blazar Sequence
//!   catalog & tracks, digitized IceCube TXS 0506+056 & NGC 1068 points, Fermi-LAT / CTA / IceCube
//!   sensitivities, and ADS BibTeX entries.
//! - `POST /api/blazar-neutrino/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::blazar_neutrino::{
    analyze_blazar_neutrino, format_blazar_apj_latex, format_blazar_bibtex, format_blazar_csv,
    get_blazar_benchmarks, BlazarNeutrinoRequest, BlazarPreset,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct BlazarNeutrinoApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub declination_deg: Option<f64>,
    #[serde(default)]
    pub gamma_bulk: Option<f64>,
    #[serde(default)]
    pub theta_v_deg: Option<f64>,
    #[serde(default)]
    pub b_field_g: Option<f64>,
    #[serde(default)]
    pub log10_r_blob_cm: Option<f64>,
    #[serde(default)]
    pub log10_gamma_b: Option<f64>,
    #[serde(default)]
    pub electron_p1: Option<f64>,
    #[serde(default)]
    pub electron_p2: Option<f64>,
    #[serde(default)]
    pub log10_l_e_erg_s: Option<f64>,
    #[serde(default)]
    pub log10_l_p_erg_s: Option<f64>,
    #[serde(default)]
    pub log10_xi_p: Option<f64>,
    #[serde(default)]
    pub log10_ep_max_ev: Option<f64>,
    #[serde(default)]
    pub log10_u_ext_cgs: Option<f64>,
    #[serde(default)]
    pub log10_m_bh_msun: Option<f64>,
}

impl BlazarNeutrinoApiRequest {
    fn try_into_core(self) -> Result<BlazarNeutrinoRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => BlazarPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported blazar-neutrino preset '{raw}'"))?,
            _ => BlazarPreset::Txs0506,
        };
        let base = BlazarNeutrinoRequest::from_preset(preset);

        let log10_l_e_erg_s = self
            .log10_l_e_erg_s
            .filter(|v| v.is_finite())
            .unwrap_or(base.log10_l_e_erg_s);
        let log10_l_p_erg_s = if let Some(lp) = self.log10_l_p_erg_s.filter(|v| v.is_finite()) {
            lp
        } else if let Some(log_xi) = self.log10_xi_p.filter(|v| v.is_finite()) {
            log10_l_e_erg_s + log_xi
        } else {
            base.log10_l_p_erg_s
        };

        Ok(BlazarNeutrinoRequest {
            preset,
            redshift: self
                .redshift
                .filter(|v| v.is_finite())
                .unwrap_or(base.redshift),
            declination_deg: self
                .declination_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.declination_deg),
            gamma_bulk: self
                .gamma_bulk
                .filter(|v| v.is_finite())
                .unwrap_or(base.gamma_bulk),
            theta_v_deg: self
                .theta_v_deg
                .filter(|v| v.is_finite())
                .unwrap_or(base.theta_v_deg),
            b_field_g: self
                .b_field_g
                .filter(|v| v.is_finite())
                .unwrap_or(base.b_field_g),
            log10_r_blob_cm: self
                .log10_r_blob_cm
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_r_blob_cm),
            log10_gamma_b: self
                .log10_gamma_b
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_gamma_b),
            electron_p1: self
                .electron_p1
                .filter(|v| v.is_finite())
                .unwrap_or(base.electron_p1),
            electron_p2: self
                .electron_p2
                .filter(|v| v.is_finite())
                .unwrap_or(base.electron_p2),
            log10_l_e_erg_s,
            log10_l_p_erg_s,
            log10_ep_max_ev: self
                .log10_ep_max_ev
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_ep_max_ev),
            log10_u_ext_cgs: self
                .log10_u_ext_cgs
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_u_ext_cgs),
            log10_m_bh_msun: self
                .log10_m_bh_msun
                .filter(|v| v.is_finite())
                .unwrap_or(base.log10_m_bh_msun),
        }
        .sanitized())
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct BlazarExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<BlazarNeutrinoApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct BlazarExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/blazar-neutrino/analyze`
pub async fn blazar_neutrino_analyze_handler(
    Json(req): Json<BlazarNeutrinoApiRequest>,
) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_blazar_neutrino(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Blazar neutrino analysis failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `GET /api/blazar-neutrino/benchmarks`
pub async fn blazar_neutrino_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_blazar_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Blazar neutrino benchmarks failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `POST /api/blazar-neutrino/export`
pub async fn blazar_neutrino_export_handler(Json(req): Json<BlazarExportApiRequest>) -> Response {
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
                let analysis = analyze_blazar_neutrino(&core_req);
                ("latex", "tex", format_blazar_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_blazar_bibtex()),
            _ => {
                let analysis = analyze_blazar_neutrino(&core_req);
                ("csv", "csv", format_blazar_csv(&analysis))
            }
        };
        let filename = format!("cgs_blazar_neutrino_{}.{ext}", core_req.preset.id());
        BlazarExportApiResponse {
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
            Json(serde_json::json!({
                "error": format!("Blazar neutrino export failed: {e}")
            })),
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
    async fn test_blazar_neutrino_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w64a-blazar-neutrino-test"),
        );
        let app = build_router(state);

        // 1. POST /api/blazar-neutrino/analyze across all 5 presets
        for preset in [
            "txs0506_056",
            "ngc1068_seyfert",
            "mrk421_hbl",
            "3c279_fsrq",
            "pks1424_240",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/blazar-neutrino/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("blazar-analyze-{preset}"));
            assert_eq!(json["sed"].as_array().unwrap().len(), 180);
            assert_eq!(json["neutrino_spectrum"].as_array().unwrap().len(), 120);
            assert_eq!(json["doppler_curve"].as_array().unwrap().len(), 64);
            assert_eq!(json["ebl_horizon"].as_array().unwrap().len(), 60);
            assert_eq!(json["benchmark_scorecard"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/blazar-neutrino/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/blazar-neutrino/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "blazar-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["sequence_catalog"].as_array().unwrap().len() >= 10);
        assert!(json_bm["neutrino_obs_points"].as_array().unwrap().len() >= 6);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 7);

        // 3. POST /api/blazar-neutrino/export for csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"txs0506_056"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/blazar-neutrino/export")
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
