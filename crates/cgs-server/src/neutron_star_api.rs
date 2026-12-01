//! Axum HTTP handlers for Wave 60A (Issue #256 — Neutron Star EoS, Relativistic TOV,
//! Tidal Deformability Lambda, NICER M-R & Pulsar P-Pdot / Magnetar Observatory):
//! - `POST /api/neutron-star/analyze`: Compute piecewise-polytrope TOV M(R), Hinderer k_2 &
//!   Lambda(M), interior radial profiles, EoS P(rho) & c_s^2, NICER/GW170817 scorecard,
//!   pulsar spin-down diagnostics, and 400-1400 MHz dispersed & scattered radio pulse waterfall.
//! - `GET /api/neutron-star/benchmarks`: Return 5 nuclear EoS presets, digitized NICER &
//!   GW170817 contours, 14 ATNF/McGill pulsars & magnetars, physical limits, and ADS BibTeX.
//! - `POST /api/neutron-star/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::neutron_star::{
    analyze_neutron_star, format_neutron_star_apj_latex, format_neutron_star_bibtex,
    format_neutron_star_csv, get_neutron_star_benchmarks, EosPreset, NeutronStarRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct NeutronStarApiRequest {
    #[serde(default)]
    pub eos_preset: Option<String>,
    #[serde(default)]
    pub stiffness_scale: Option<f64>,
    #[serde(default)]
    pub target_mass_msun: Option<f64>,
    #[serde(default)]
    pub pulsar_id: Option<String>,
    #[serde(default)]
    pub dm_pc_cm3: Option<f64>,
    #[serde(default)]
    pub pulse_width_ms: Option<f64>,
}

impl NeutronStarApiRequest {
    fn try_into_core(self) -> Result<NeutronStarRequest, String> {
        let defaults = NeutronStarRequest::default();
        let eos_preset = match self.eos_preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => EosPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported nuclear EoS preset '{raw}'"))?,
            _ => defaults.eos_preset,
        };
        let stiffness_scale = self
            .stiffness_scale
            .filter(|v| v.is_finite())
            .unwrap_or(defaults.stiffness_scale)
            .clamp(0.75, 1.35);
        let target_mass_msun = self
            .target_mass_msun
            .filter(|v| v.is_finite())
            .unwrap_or(defaults.target_mass_msun)
            .clamp(1.0, 2.3);
        let pulsar_id = self
            .pulsar_id
            .filter(|s| !s.trim().is_empty())
            .unwrap_or(defaults.pulsar_id);
        let dm_pc_cm3 = self
            .dm_pc_cm3
            .filter(|v| v.is_finite())
            .unwrap_or(defaults.dm_pc_cm3)
            .clamp(2.0, 2000.0);
        let pulse_width_ms = self
            .pulse_width_ms
            .filter(|v| v.is_finite())
            .unwrap_or(defaults.pulse_width_ms)
            .clamp(0.5, 20.0);

        Ok(NeutronStarRequest {
            eos_preset,
            stiffness_scale,
            target_mass_msun,
            pulsar_id,
            dm_pc_cm3,
            pulse_width_ms,
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct NeutronStarExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<NeutronStarApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct NeutronStarExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/neutron-star/analyze`
pub async fn neutron_star_analyze_handler(Json(req): Json<NeutronStarApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_neutron_star(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Neutron star TOV analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/neutron-star/benchmarks`
pub async fn neutron_star_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_neutron_star_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Neutron star benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/neutron-star/export`
pub async fn neutron_star_export_handler(
    Json(req): Json<NeutronStarExportApiRequest>,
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
                let analysis = analyze_neutron_star(&core_req);
                ("latex", "tex", format_neutron_star_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_neutron_star_bibtex()),
            _ => {
                let analysis = analyze_neutron_star(&core_req);
                ("csv", "csv", format_neutron_star_csv(&analysis))
            }
        };
        let filename = format!("cgs_neutron_star_{}.{ext}", core_req.eos_preset.id());
        NeutronStarExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Neutron star export failed: {e}") })),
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
    async fn test_neutron_star_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w60a-neutron-star-test"),
        );
        let app = build_router(state);

        // 1. POST /api/neutron-star/analyze across all 5 EoS presets
        for preset in ["sly4", "ap4", "mpa1", "h4", "dd2"] {
            let body_str = format!(
                r#"{{"eos_preset":"{preset}","stiffness_scale":1.0,"target_mass_msun":1.4,"pulsar_id":"crab","dm_pc_cm3":56.77}}"#
            );
            let req = Request::builder()
                .method("POST")
                .uri("/api/neutron-star/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("neutron-star-analyze-{preset}"));
            assert!(json["mr_sequence"].as_array().unwrap().len() >= 15);
            assert_eq!(json["comparison_eos"].as_array().unwrap().len(), 5);
            assert_eq!(json["scorecard"].as_array().unwrap().len(), 5);
            assert!(!json["interior_profile"].as_array().unwrap().is_empty());
        }

        // 2. GET /api/neutron-star/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/neutron-star/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "neutron-star-benchmarks");
        assert_eq!(json_bm["eos_presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["nicer_gw_constraints"].as_array().unwrap().len(), 4);
        assert_eq!(json_bm["pulsars"].as_array().unwrap().len(), 14);
        assert_eq!(json_bm["bibtex_refs"].as_array().unwrap().len(), 9);

        // 3. POST /api/neutron-star/export for csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"eos_preset":"sly4"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/neutron-star/export")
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
