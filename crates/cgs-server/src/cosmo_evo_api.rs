//! Axum HTTP handlers for Wave 61B (Issue #265 — Multi-Snapshot Cosmological Assembly,
//! Halo Gas-Cycle Evolution & Redshift Time-Slider Studio):
//! - `POST /api/cosmo-evo/analyze`: Run the 90-step (`z = 10 -> 0`) Fakhouri+10 /
//!   Dekel+06 / multiphase baryon-cycle & metal-retention integrator.
//! - `GET /api/cosmo-evo/benchmarks`: Return 5 curated simulation presets (FIRE-2 m12i,
//!   TNG50-1 MW, SIMBA AGN-Jet, FIRE-2 m11 Dwarf, Cluster BCG), SHMR curves, Peeples+14
//!   metal budget, and verified ADS BibTeX.
//! - `POST /api/cosmo-evo/scan-dir`: Safely scan a local directory (non-recursive 1-level,
//!   bounded file limit, path-traversal rejected) for ordered HDF5 snapshot sequences.
//! - `POST /api/cosmo-evo/export`: Export RFC-4180 CSV, ApJ `deluxetable*` LaTeX,
//!   or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::cosmo_evolution::{
    analyze_cosmo_evolution, format_cosmo_evo_apj_latex, format_cosmo_evo_bibtex,
    format_cosmo_evo_csv, get_cosmo_evo_benchmarks, scan_snapshot_sequence_under_roots,
    CosmoEvoPreset, CosmoEvoRequest,
};
use serde::{Deserialize, Serialize};
use std::path::PathBuf;

#[derive(Debug, Deserialize, Default)]
pub struct CosmoEvoApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub log10_m_vir_z0: Option<f64>,
    #[serde(default)]
    pub eta_m_norm: Option<f64>,
    #[serde(default)]
    pub agn_feedback_strength: Option<f64>,
    #[serde(default)]
    pub agn_eject_strength: Option<f64>,
    #[serde(default)]
    pub log10_m_shock: Option<f64>,
    #[serde(default)]
    pub burstiness: Option<f64>,
}

impl CosmoEvoApiRequest {
    fn try_into_core(self) -> Result<CosmoEvoRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => CosmoEvoPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported cosmological evolution preset '{raw}'"))?,
            _ => CosmoEvoPreset::Fire2M12iMw,
        };

        Ok(CosmoEvoRequest {
            preset,
            log10_m_vir_z0: self.log10_m_vir_z0.filter(|v| v.is_finite()),
            eta_m_norm: self.eta_m_norm.filter(|v| v.is_finite() && *v > 0.0),
            agn_feedback_strength: self
                .agn_feedback_strength
                .filter(|v| v.is_finite() && *v >= 0.0),
            agn_eject_strength: self
                .agn_eject_strength
                .filter(|v| v.is_finite() && *v >= 0.0),
            log10_m_shock: self.log10_m_shock.filter(|v| v.is_finite()),
            burstiness: self.burstiness.filter(|v| v.is_finite() && *v >= 0.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct CosmoEvoScanDirRequest {
    #[serde(default)]
    pub directory: String,
}

#[derive(Debug, Deserialize, Default)]
pub struct CosmoEvoExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<CosmoEvoApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct CosmoEvoExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/cosmo-evo/analyze`
pub async fn cosmo_evo_analyze_handler(Json(req): Json<CosmoEvoApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || analyze_cosmo_evolution(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Cosmological evolution analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/cosmo-evo/benchmarks`
pub async fn cosmo_evo_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_cosmo_evo_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Cosmological evolution benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

fn allowed_snapshot_scan_roots() -> Vec<PathBuf> {
    let mut roots = Vec::new();
    if let Ok(cwd) = std::env::current_dir() {
        roots.push(cwd);
    }
    roots.push(std::env::temp_dir());
    for var in ["CGS_DATA_DIR", "HALOSIGHT_DATA_DIR"] {
        if let Ok(val) = std::env::var(var) {
            let trimmed = val.trim();
            if !trimmed.is_empty() {
                roots.push(PathBuf::from(trimmed));
            }
        }
    }
    roots
}

/// `POST /api/cosmo-evo/scan-dir`
pub async fn cosmo_evo_scan_dir_handler(Json(req): Json<CosmoEvoScanDirRequest>) -> Response {
    let dir = req.directory;
    let roots = allowed_snapshot_scan_roots();
    let res =
        tokio::task::spawn_blocking(move || scan_snapshot_sequence_under_roots(&dir, &roots)).await;
    match res {
        Ok(Ok(report)) => Json(report).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Snapshot directory scan failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/cosmo-evo/export`
pub async fn cosmo_evo_export_handler(Json(req): Json<CosmoEvoExportApiRequest>) -> Response {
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
                let analysis = analyze_cosmo_evolution(&core_req);
                ("latex", "tex", format_cosmo_evo_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_cosmo_evo_bibtex()),
            _ => {
                let analysis = analyze_cosmo_evolution(&core_req);
                ("csv", "csv", format_cosmo_evo_csv(&analysis))
            }
        };
        let filename = format!("cgs_cosmo_evo_{}.{ext}", core_req.preset.id());
        CosmoEvoExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Cosmological evolution export failed: {e}") })),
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
    async fn test_cosmo_evo_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w61b-cosmo-evo-test"),
        );
        let app = build_router(state);

        // 1. POST /api/cosmo-evo/analyze across all 5 simulation presets
        for preset in [
            "fire2_m12i_mw",
            "tng50_mw_subhalo",
            "simba_agn_quenched",
            "dwarf_fire2_m11",
            "cluster_bcg_14",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/cosmo-evo/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("cosmo-evo-analyze-{preset}"));
            assert_eq!(json["steps"].as_array().unwrap().len(), 90);
            assert_eq!(json["preset_comparison"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/cosmo-evo/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/cosmo-evo/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "cosmo-evo-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["preset_comparison"].as_array().unwrap().len(), 5);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 9);

        // 3. POST /api/cosmo-evo/scan-dir on temporary directory
        let scan_dir = std::env::temp_dir().join(format!(
            "cgs-w61b-api-scan-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&scan_dir);
        std::fs::create_dir_all(scan_dir.join("snapdir_600")).unwrap();
        std::fs::write(scan_dir.join("snap_m50n512_143.hdf5"), vec![0u8; 1024]).unwrap();
        let req_scan = Request::builder()
            .method("POST")
            .uri("/api/cosmo-evo/scan-dir")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({ "directory": scan_dir.to_string_lossy() }).to_string(),
            ))
            .unwrap();
        let resp_scan = app.clone().oneshot(req_scan).await.unwrap();
        assert_eq!(resp_scan.status(), StatusCode::OK);
        let bytes_scan = resp_scan.into_body().collect().await.unwrap().to_bytes();
        let json_scan: serde_json::Value = serde_json::from_slice(&bytes_scan).unwrap();
        assert_json_all_finite(&json_scan, "cosmo-evo-scan-dir");
        assert_eq!(json_scan["matched_count"].as_u64().unwrap(), 2);
        let _ = std::fs::remove_dir_all(&scan_dir);

        // 4. POST /api/cosmo-evo/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str = format!(r#"{{"format":"{fmt}","params":{{"preset":"fire2_m12i_mw"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/cosmo-evo/export")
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
