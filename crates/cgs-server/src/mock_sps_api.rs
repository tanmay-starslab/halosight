//! Axum HTTP handlers for Wave 56C (Issue #236 — Spatially Resolved Stellar Population
//! Synthesis, Lick Spectral Indices & Mock JWST / HST / Rubin LSST / Roman Imaging Studio):
//! - `POST /api/sps/mock-image`: Synthesize multi-telescope PSF-convolved mock RGB images,
//!   integrated optical/NIR spectrum, Lick indices, radial age/[Fe/H]/Dn(4000) profiles, and SFH.
//! - `POST /api/sps/indices`: Evaluate single-SSP optical/NIR spectrum (`3200–10000 Å`),
//!   Charlot & Fall (2000) dust attenuation, and Balogh+99 / Worthey+94/97 Lick indices.
//! - `GET /api/sps/benchmarks`: Return telescope filter specs, galaxy presets, Kauffmann+03
//!   $D_n(4000)\text{--}\mathrm{H}\delta_A$ tracks, MaNGA/CALIFA/SAMI gradients, and ADS BibTeX.
//! - `POST /api/sps/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use crate::{api_helpers::{is_demo, no_star_ages}, AppState, NoData};
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::mock_sps::{
    compute_ssp_indices, format_sps_apj_latex, format_sps_bibtex, format_sps_csv,
    get_sps_benchmarks, synthesize_mock_sps, MockSpsRequest, MockSpsResult, SpsGalaxyPreset, SpsIndicesRequest,
    TelescopeId, CF00_DEFAULT_POWER_N,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct MockSpsImageApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub telescope: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub tau_v_ism: Option<f64>,
    #[serde(default)]
    pub tau_v_bc: Option<f64>,
    #[serde(default)]
    pub cf00_power_n: Option<f64>,
    #[serde(default)]
    pub exposure_s: Option<f64>,
    #[serde(default)]
    pub mu_lim: Option<f64>,
    #[serde(default)]
    pub apply_psf: Option<bool>,
    #[serde(default)]
    pub apply_noise: Option<bool>,
    #[serde(default)]
    pub include_nebular: Option<bool>,
    #[serde(default)]
    pub image_size: Option<usize>,
    #[serde(default)]
    pub n_radial_bins: Option<usize>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl MockSpsImageApiRequest {
    fn try_into_core(self) -> Result<MockSpsRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => SpsGalaxyPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported SPS galaxy preset '{raw}'"))?,
            _ => SpsGalaxyPreset::Fire2Spiral,
        };
        let telescope = match self.telescope.as_deref() {
            Some(raw) if !raw.trim().is_empty() => TelescopeId::from_name(raw)
                .ok_or_else(|| format!("Unsupported telescope '{raw}'"))?,
            _ => TelescopeId::JwstNircam,
        };

        Ok(MockSpsRequest {
            preset,
            telescope,
            redshift: self.redshift.filter(|v| v.is_finite() && *v > 0.0),
            tau_v_ism: self.tau_v_ism.filter(|v| v.is_finite() && *v >= 0.0),
            tau_v_bc: self.tau_v_bc.filter(|v| v.is_finite() && *v >= 0.0),
            cf00_power_n: self
                .cf00_power_n
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(CF00_DEFAULT_POWER_N),
            exposure_s: self.exposure_s.filter(|v| v.is_finite() && *v > 0.0),
            mu_lim: self.mu_lim.filter(|v| v.is_finite() && *v > 10.0),
            apply_psf: self.apply_psf.unwrap_or(true),
            apply_noise: self.apply_noise.unwrap_or(true),
            include_nebular: self.include_nebular.unwrap_or(true),
            image_size: self.image_size.unwrap_or(96).clamp(32, 128),
            n_radial_bins: self.n_radial_bins.unwrap_or(10).clamp(5, 16),
            seed: self.seed.unwrap_or(42_560),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct SpsIndicesApiRequest {
    #[serde(default)]
    pub age_gyr: Option<f64>,
    #[serde(default)]
    pub fe_h: Option<f64>,
    #[serde(default)]
    pub tau_v_ism: Option<f64>,
    #[serde(default)]
    pub tau_v_bc: Option<f64>,
    #[serde(default)]
    pub cf00_power_n: Option<f64>,
    #[serde(default)]
    pub include_nebular: Option<bool>,
    #[serde(default)]
    pub n_wave: Option<usize>,
}

impl SpsIndicesApiRequest {
    fn into_core(self) -> SpsIndicesRequest {
        SpsIndicesRequest {
            age_gyr: self
                .age_gyr
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(2.0),
            fe_h: self.fe_h.filter(|v| v.is_finite()).unwrap_or(0.0),
            tau_v_ism: self
                .tau_v_ism
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.35),
            tau_v_bc: self
                .tau_v_bc
                .filter(|v| v.is_finite() && *v >= 0.0)
                .unwrap_or(0.70),
            cf00_power_n: self
                .cf00_power_n
                .filter(|v| v.is_finite() && *v > 0.0)
                .unwrap_or(CF00_DEFAULT_POWER_N),
            include_nebular: self.include_nebular.unwrap_or(true),
            n_wave: self.n_wave.unwrap_or(420).clamp(220, 900),
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct SpsExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<MockSpsImageApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct SpsExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/sps/mock-image`
pub async fn sps_mock_image_handler(
    State(state): State<AppState>,
    Json(req): Json<MockSpsImageApiRequest>,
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

    let active_snap = match state.active_if(core_req.preset == SpsGalaxyPreset::ActiveSnapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        run_sps(&core_req, active_snap.as_deref())
    })
    .await;

    match res {
        Ok(Ok(result)) => Json(result).into_response(),
        Ok(Err(e)) => e.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Mock SPS synthesis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/sps/indices`
pub async fn sps_indices_handler(Json(req): Json<SpsIndicesApiRequest>) -> Response {
    let core_req = req.into_core();
    let res = tokio::task::spawn_blocking(move || compute_ssp_indices(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SPS indices task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/sps/benchmarks`
pub async fn sps_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_sps_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SPS benchmarks task failed: {e}") })),
        )
            .into_response(),
    }
}

/// The pipeline draws a preset galaxy when the snapshot has no star it can use; that is refused here.
fn run_sps(req: &MockSpsRequest, active: Option<&crate::LoadedSnapshot>) -> Result<MockSpsResult, NoData> {
    let result = synthesize_mock_sps(req, active.map(|l| &l.snapshot));
    match active {
        Some(l) if !result.used_active_snapshot && !is_demo(&l.snapshot) => Err(NoData::Stars),
        // without an age column the pipeline guesses ages from the colours
        Some(l) if no_star_ages(&l.snapshot) && !l.snapshot.star_ages_assumed() => Err(NoData::StarAges),
        _ => Ok(result),
    }
}

/// `POST /api/sps/export`
pub async fn sps_export_handler(
    State(state): State<AppState>,
    Json(req): Json<SpsExportApiRequest>,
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

    let active_snap = match state.active_if(core_req.preset == SpsGalaxyPreset::ActiveSnapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || -> Result<SpsExportApiResponse, NoData> {
        let active = active_snap.as_deref();
        let (format, ext, content) = match fmt_key.as_str() {
            "latex" | "apj_latex" | "tex" => {
                let analysis = run_sps(&core_req, active)?;
                ("latex", "tex", format_sps_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_sps_bibtex()),
            _ => {
                let analysis = run_sps(&core_req, active)?;
                ("csv", "csv", format_sps_csv(&analysis))
            }
        };
        let filename = format!(
            "cgs_mock_sps_{}_{}.{ext}",
            core_req.preset.id(),
            core_req.telescope.id()
        );
        Ok(SpsExportApiResponse {
            format: format.to_string(),
            filename,
            content,
        })
    })
    .await;

    match res {
        Ok(Ok(resp)) => Json(resp).into_response(),
        Ok(Err(e)) => e.into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SPS export task failed: {e}") })),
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
    async fn test_mock_sps_all_four_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w56c-mock-sps-test"),
        );
        let app = build_router(state);

        // 1. POST /api/sps/mock-image across all 4 telescopes
        for tel in ["jwst_nircam", "hst_wfc3", "rubin_lsst", "roman_wfi"] {
            let body_str = format!(
                r#"{{"preset":"fire2_spiral","telescope":"{tel}","image_size":64,"apply_psf":true,"apply_noise":true}}"#
            );
            let req = Request::builder()
                .method("POST")
                .uri("/api/sps/mock-image")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("sps-mock-image-{tel}"));
            assert_eq!(json["rgb_observed"].as_array().unwrap().len(), 64 * 64 * 3);
            assert_eq!(json["rgb_intrinsic"].as_array().unwrap().len(), 64 * 64 * 3);
            assert!(!json["spectrum"].as_array().unwrap().is_empty());
            assert!(!json["radial_bins"].as_array().unwrap().is_empty());
            assert!(!json["sfh_bins"].as_array().unwrap().is_empty());
        }

        // 2. POST /api/sps/indices
        let req_idx = Request::builder()
            .method("POST")
            .uri("/api/sps/indices")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"age_gyr":0.45,"fe_h":-0.1,"tau_v_ism":0.3,"tau_v_bc":0.6}"#,
            ))
            .unwrap();
        let resp_idx = app.clone().oneshot(req_idx).await.unwrap();
        assert_eq!(resp_idx.status(), StatusCode::OK);
        let body_idx = resp_idx.into_body().collect().await.unwrap().to_bytes();
        let json_idx: serde_json::Value = serde_json::from_slice(&body_idx).unwrap();
        assert_json_all_finite(&json_idx, "sps-indices");
        assert!(json_idx["indices_attenuated"]["dn4000"].as_f64().unwrap() > 1.1);
        assert!(json_idx["indices_attenuated"]["hdelta_a"].as_f64().unwrap() > 3.0);

        // 3. GET /api/sps/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/sps/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "sps-benchmarks");
        assert_eq!(json_bm["telescopes"].as_array().unwrap().len(), 4);
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 4);
        assert!(!json_bm["kauffmann03_continuous"].as_array().unwrap().is_empty());
        assert!(!json_bm["manga_califa_gradients"].as_array().unwrap().is_empty());

        // 4. POST /api/sps/export (csv, latex, bibtex)
        for fmt in ["csv", "latex", "bibtex"] {
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/sps/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"preset":"tng50_elliptical","telescope":"hst_wfc3","image_size":64}}}}"#
                )))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let body_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&body_ex).unwrap();
            assert_json_all_finite(&json_ex, &format!("sps-export-{fmt}"));
            assert!(!json_ex["content"].as_str().unwrap().is_empty());
        }
    }
}
