//! Axum HTTP handlers for Wave 57A (Issue #240 — Protoplanetary Disks, Snowlines &
//! ALMA DSHARP / MAPS Planet-Gap Kinematics Studio):
//! - `POST /api/proto-disk/synthesize`: Compute `0.1–300 AU` flared disk structure, snowlines,
//!   Öberg+11 C/O profile, Kanagawa+15 planet gaps, multi-grain Stokes/drift, and beam-convolved
//!   ALMA Band 6/7 continuum + $^{12}\mathrm{CO}$ velocity-kink maps.
//! - `GET /api/proto-disk/benchmarks`: Return curated ALMA DSHARP / MAPS presets, digitized
//!   observational benchmarks, and verified ADS BibTeX entries.
//! - `POST /api/proto-disk/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::proto_disk::{
    format_proto_disk_apj_latex, format_proto_disk_bibtex, format_proto_disk_csv,
    get_proto_disk_benchmarks, synthesize_proto_disk, AlmaBand, ProtoDiskPreset, ProtoDiskRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct ProtoDiskApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub band: Option<String>,
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub l_star_lsun: Option<f64>,
    #[serde(default)]
    pub m_disk_msun: Option<f64>,
    #[serde(default)]
    pub r_c_au: Option<f64>,
    #[serde(default)]
    pub gamma_surf: Option<f64>,
    #[serde(default)]
    pub temp_q: Option<f64>,
    #[serde(default)]
    pub alpha_visc: Option<f64>,
    #[serde(default)]
    pub primary_planet_mjup: Option<f64>,
    #[serde(default)]
    pub primary_planet_au: Option<f64>,
    #[serde(default)]
    pub primary_planet_az_deg: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub pa_deg: Option<f64>,
    #[serde(default)]
    pub beam_fwhm_arcsec: Option<f64>,
    #[serde(default)]
    pub channel_vel_kms: Option<f64>,
    #[serde(default)]
    pub grid_size: Option<usize>,
    #[serde(default)]
    pub n_radial: Option<usize>,
}

impl ProtoDiskApiRequest {
    fn try_into_core(self) -> Result<ProtoDiskRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => ProtoDiskPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported protoplanetary disk preset '{raw}'"))?,
            _ => ProtoDiskPreset::Hd163296,
        };
        let band = match self.band.as_deref() {
            Some(raw) if !raw.trim().is_empty() => AlmaBand::from_name(raw)
                .ok_or_else(|| format!("Unsupported ALMA band '{raw}'"))?,
            _ => AlmaBand::Band6,
        };

        Ok(ProtoDiskRequest {
            preset,
            band,
            m_star_msun: self.m_star_msun.filter(|v| v.is_finite() && *v > 0.0),
            l_star_lsun: self.l_star_lsun.filter(|v| v.is_finite() && *v > 0.0),
            m_disk_msun: self.m_disk_msun.filter(|v| v.is_finite() && *v > 0.0),
            r_c_au: self.r_c_au.filter(|v| v.is_finite() && *v > 0.0),
            gamma_surf: self.gamma_surf.filter(|v| v.is_finite()),
            temp_q: self.temp_q.filter(|v| v.is_finite()),
            alpha_visc: self.alpha_visc.filter(|v| v.is_finite() && *v > 0.0),
            primary_planet_mjup: self
                .primary_planet_mjup
                .filter(|v| v.is_finite() && *v > 0.0),
            primary_planet_au: self.primary_planet_au.filter(|v| v.is_finite() && *v > 0.0),
            primary_planet_az_deg: self.primary_planet_az_deg.filter(|v| v.is_finite()),
            inclination_deg: self.inclination_deg.filter(|v| v.is_finite()),
            pa_deg: self.pa_deg.filter(|v| v.is_finite()),
            beam_fwhm_arcsec: self.beam_fwhm_arcsec.filter(|v| v.is_finite() && *v > 0.0),
            channel_vel_kms: self.channel_vel_kms.filter(|v| v.is_finite()),
            grid_size: self.grid_size.unwrap_or(96).clamp(48, 128),
            n_radial: self.n_radial.unwrap_or(140).clamp(64, 240),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct ProtoDiskExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<ProtoDiskApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct ProtoDiskExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/proto-disk/synthesize`
pub async fn proto_disk_synthesize_handler(Json(req): Json<ProtoDiskApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || synthesize_proto_disk(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Protoplanetary disk synthesis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/proto-disk/benchmarks`
pub async fn proto_disk_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_proto_disk_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Protoplanetary disk benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/proto-disk/export`
pub async fn proto_disk_export_handler(Json(req): Json<ProtoDiskExportApiRequest>) -> Response {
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
                let analysis = synthesize_proto_disk(&core_req);
                ("latex", "tex", format_proto_disk_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_proto_disk_bibtex()),
            _ => {
                let analysis = synthesize_proto_disk(&core_req);
                ("csv", "csv", format_proto_disk_csv(&analysis))
            }
        };
        let filename = format!(
            "cgs_proto_disk_{}_{}.{ext}",
            core_req.preset.id(),
            core_req.band.id()
        );
        ProtoDiskExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Protoplanetary disk export failed: {e}") })),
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
    async fn test_proto_disk_all_three_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w57a-proto-disk-test"),
        );
        let app = build_router(state);

        // 1. POST /api/proto-disk/synthesize across presets & bands
        for (preset, band) in [
            ("hd_163296", "band6"),
            ("hl_tau", "band7"),
            ("as_209", "band6"),
            ("tw_hya", "band6"),
            ("elias_24", "band7"),
        ] {
            let body_str = format!(
                r#"{{"preset":"{preset}","band":"{band}","grid_size":64,"n_radial":96}}"#
            );
            let req = Request::builder()
                .method("POST")
                .uri("/api/proto-disk/synthesize")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("proto-disk-synth-{preset}-{band}"));
            assert_eq!(json["continuum_map_mjy_beam"].as_array().unwrap().len(), 64 * 64);
            assert_eq!(json["co_moment1_kms"].as_array().unwrap().len(), 64 * 64);
            assert_eq!(json["snowlines"].as_array().unwrap().len(), 4);
            assert!(!json["planet_gaps"].as_array().unwrap().is_empty());
        }

        // 2. GET /api/proto-disk/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/proto-disk/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "proto-disk-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["benchmarks"].as_array().unwrap().len() >= 5);
        assert!(!json_bm["bibtex_refs"].as_array().unwrap().is_empty());

        // 3. POST /api/proto-disk/export (csv, latex, bibtex)
        for fmt in ["csv", "latex", "bibtex"] {
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/proto-disk/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","params":{{"preset":"hl_tau","band":"band6","grid_size":64}}}}"#
                )))
                .unwrap();
            let resp_ex = app.clone().oneshot(req_ex).await.unwrap();
            assert_eq!(resp_ex.status(), StatusCode::OK);
            let bytes_ex = resp_ex.into_body().collect().await.unwrap().to_bytes();
            let json_ex: serde_json::Value = serde_json::from_slice(&bytes_ex).unwrap();
            assert_json_all_finite(&json_ex, &format!("proto-disk-export-{fmt}"));
            assert!(!json_ex["content"].as_str().unwrap().is_empty());
        }
    }
}
