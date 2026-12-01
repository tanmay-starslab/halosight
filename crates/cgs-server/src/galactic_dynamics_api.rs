//! Axum HTTP handlers for Wave 62A (Issue #270 — Galactic Dynamics, 3D Milky Way
//! Orbit Integrator, Tidal Stellar Streams & Gaia DR3 Action-Angle Studio):
//! - `POST /api/galactic-dynamics/integrate`: 4th-order symplectic Yoshida (1990) 3D orbit
//!   integration in a 3-component Milky Way potential (Miyamoto-Nagai disk + Hernquist bulge +
//!   flattened NFW halo), Fardal+15 particle-spray tidal streams, action-angle `(J_R, L_z, J_z)`
//!   diagnostics, decomposed `v_c(R)`, and 12 Gaia DR3 benchmarks.
//! - `GET /api/galactic-dynamics/benchmarks`: 5 curated Gaia DR3 progenitor presets, 12 halo
//!   benchmarks, Eilers+19 Milky Way rotation curve data, and ADS BibTeX references.
//! - `POST /api/galactic-dynamics/export`: RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::galactic_dynamics::{
    format_galactic_dynamics_apj_latex, format_galactic_dynamics_bibtex,
    format_galactic_dynamics_csv, get_galactic_dynamics_benchmarks, integrate_galactic_orbit,
    GalacticDynamicsRequest, GalacticPreset,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct GalacticDynamicsApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub x0_kpc: Option<f64>,
    #[serde(default)]
    pub y0_kpc: Option<f64>,
    #[serde(default)]
    pub z0_kpc: Option<f64>,
    #[serde(default)]
    pub vx0_kms: Option<f64>,
    #[serde(default)]
    pub vy0_kms: Option<f64>,
    #[serde(default)]
    pub vz0_kms: Option<f64>,
    #[serde(default)]
    pub t_gyr: Option<f64>,
    #[serde(default)]
    pub halo_qz: Option<f64>,
    #[serde(default)]
    pub m_vir_1e12: Option<f64>,
    #[serde(default)]
    pub m_disk_1e10: Option<f64>,
    #[serde(default)]
    pub m_prog_msun: Option<f64>,
    #[serde(default)]
    pub n_stream_pairs: Option<usize>,
}

impl GalacticDynamicsApiRequest {
    fn try_into_core(self) -> Result<GalacticDynamicsRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => GalacticPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported galactic dynamics preset '{raw}'"))?,
            _ => GalacticPreset::Gd1Stream,
        };

        Ok(GalacticDynamicsRequest {
            preset,
            x0_kpc: self.x0_kpc.filter(|v| v.is_finite()),
            y0_kpc: self.y0_kpc.filter(|v| v.is_finite()),
            z0_kpc: self.z0_kpc.filter(|v| v.is_finite()),
            vx0_kms: self.vx0_kms.filter(|v| v.is_finite()),
            vy0_kms: self.vy0_kms.filter(|v| v.is_finite()),
            vz0_kms: self.vz0_kms.filter(|v| v.is_finite()),
            t_gyr: self.t_gyr.filter(|v| v.is_finite() && *v > 0.0),
            halo_qz: self.halo_qz.filter(|v| v.is_finite() && *v > 0.0),
            m_vir_1e12: self.m_vir_1e12.filter(|v| v.is_finite() && *v > 0.0),
            m_disk_1e10: self.m_disk_1e10.filter(|v| v.is_finite() && *v > 0.0),
            m_prog_msun: self.m_prog_msun.filter(|v| v.is_finite() && *v > 0.0),
            n_stream_pairs: self.n_stream_pairs,
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct GalacticDynamicsExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<GalacticDynamicsApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct GalacticDynamicsExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/galactic-dynamics/integrate`
pub async fn galactic_dynamics_integrate_handler(
    Json(req): Json<GalacticDynamicsApiRequest>,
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

    let res = tokio::task::spawn_blocking(move || integrate_galactic_orbit(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Galactic orbit integration failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `GET /api/galactic-dynamics/benchmarks`
pub async fn galactic_dynamics_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_galactic_dynamics_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Galactic dynamics benchmarks failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `POST /api/galactic-dynamics/export`
pub async fn galactic_dynamics_export_handler(
    Json(req): Json<GalacticDynamicsExportApiRequest>,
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
                let analysis = integrate_galactic_orbit(&core_req);
                ("latex", "tex", format_galactic_dynamics_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_galactic_dynamics_bibtex()),
            _ => {
                let analysis = integrate_galactic_orbit(&core_req);
                ("csv", "csv", format_galactic_dynamics_csv(&analysis))
            }
        };
        let filename = format!("cgs_galactic_dynamics_{}.{ext}", core_req.preset.id());
        GalacticDynamicsExportApiResponse {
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
                "error": format!("Galactic dynamics export failed: {e}")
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
    async fn test_galactic_dynamics_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w62a-galdyn-test"),
        );
        let app = build_router(state);

        // 1. POST /api/galactic-dynamics/integrate across all 5 Gaia DR3 presets
        for preset in [
            "gd1_stream",
            "palomar5_stream",
            "sgr_dwarf",
            "gse_sausage",
            "solar_orbit",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/galactic-dynamics/integrate")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("galdyn-integrate-{preset}"));
            assert!(json["orbit_points"].as_array().unwrap().len() >= 100);
            assert!(json["stream_particles"].as_array().unwrap().len() >= 120);
            assert_eq!(json["gaia_benchmarks"].as_array().unwrap().len(), 12);
        }

        // 2. GET /api/galactic-dynamics/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/galactic-dynamics/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "galdyn-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["gaia_benchmarks"].as_array().unwrap().len(), 12);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 9);

        // 3. POST /api/galactic-dynamics/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"gd1_stream"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/galactic-dynamics/export")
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
