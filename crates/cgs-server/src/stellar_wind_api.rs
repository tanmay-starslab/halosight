//! Axum HTTP handlers for Wave 63B (Issue #277 — Parker Transonic Stellar Winds,
//! Magnetospheres & Exoplanet XUV Photoevaporation / Fulton Radius Valley Studio):
//! - `POST /api/stellar-wind/analyze`: exact Newton-Raphson Parker (1958) transonic wind
//!   profile, Weber & Davis (1967) spiral field & Alfvén surface, planetary magnetopause
//!   pressure balance, Erkaev+07 tidal enhancement, and 10 Myr -> 5 Gyr XUV photoevaporation
//!   across the Kepler Fulton (2017) radius valley.
//! - `GET /api/stellar-wind/benchmarks`: 5 curated star-planet presets, evaluated benchmark
//!   comparison rows, and verified ADS BibTeX references.
//! - `POST /api/stellar-wind/export`: RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use axum::{
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::stellar_wind::{
    analyze_stellar_wind, format_stellar_wind_apj_latex, format_stellar_wind_bibtex,
    format_stellar_wind_csv, get_stellar_wind_benchmarks, StellarWindPreset, StellarWindRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct StellarWindApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub r_star_rsun: Option<f64>,
    #[serde(default)]
    pub l_bol_lsun: Option<f64>,
    #[serde(default)]
    pub t_cor_mk: Option<f64>,
    #[serde(default)]
    pub n0_cm3: Option<f64>,
    #[serde(default)]
    pub b_star_gauss: Option<f64>,
    #[serde(default)]
    pub p_rot_days: Option<f64>,
    #[serde(default)]
    pub log10_lxuv_lbol_sat: Option<f64>,
    #[serde(default)]
    pub age_gyr: Option<f64>,
    #[serde(default)]
    pub a_orb_au: Option<f64>,
    #[serde(default)]
    pub m_planet_mearth: Option<f64>,
    #[serde(default)]
    pub r_core_rearth: Option<f64>,
    #[serde(default)]
    pub f_env_init: Option<f64>,
    #[serde(default)]
    pub b_planet_gauss: Option<f64>,
    #[serde(default)]
    pub eps_xuv: Option<f64>,
}

impl StellarWindApiRequest {
    fn try_into_core(self) -> Result<StellarWindRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => StellarWindPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported stellar wind preset '{raw}'"))?,
            _ => StellarWindPreset::EarthSun1Au,
        };

        Ok(StellarWindRequest {
            preset,
            m_star_msun: self.m_star_msun.filter(|v| v.is_finite() && *v > 0.0),
            r_star_rsun: self.r_star_rsun.filter(|v| v.is_finite() && *v > 0.0),
            l_bol_lsun: self.l_bol_lsun.filter(|v| v.is_finite() && *v > 0.0),
            t_cor_mk: self.t_cor_mk.filter(|v| v.is_finite() && *v > 0.0),
            n0_cm3: self.n0_cm3.filter(|v| v.is_finite() && *v > 0.0),
            b_star_gauss: self.b_star_gauss.filter(|v| v.is_finite() && *v >= 0.0),
            p_rot_days: self.p_rot_days.filter(|v| v.is_finite() && *v > 0.0),
            log10_lxuv_lbol_sat: self.log10_lxuv_lbol_sat.filter(|v| v.is_finite()),
            age_gyr: self.age_gyr.filter(|v| v.is_finite() && *v > 0.0),
            a_orb_au: self.a_orb_au.filter(|v| v.is_finite() && *v > 0.0),
            m_planet_mearth: self.m_planet_mearth.filter(|v| v.is_finite() && *v > 0.0),
            r_core_rearth: self.r_core_rearth.filter(|v| v.is_finite() && *v > 0.0),
            f_env_init: self.f_env_init.filter(|v| v.is_finite() && *v >= 0.0),
            b_planet_gauss: self.b_planet_gauss.filter(|v| v.is_finite() && *v >= 0.0),
            eps_xuv: self.eps_xuv.filter(|v| v.is_finite() && *v > 0.0),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct StellarWindExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<StellarWindApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct StellarWindExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/stellar-wind/analyze`
pub async fn stellar_wind_analyze_handler(
    Json(req): Json<StellarWindApiRequest>,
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

    let res = tokio::task::spawn_blocking(move || analyze_stellar_wind(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Stellar wind analysis failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `GET /api/stellar-wind/benchmarks`
pub async fn stellar_wind_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_stellar_wind_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Stellar wind benchmarks failed: {e}")
            })),
        )
            .into_response(),
    }
}

/// `POST /api/stellar-wind/export`
pub async fn stellar_wind_export_handler(
    Json(req): Json<StellarWindExportApiRequest>,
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
                let analysis = analyze_stellar_wind(&core_req);
                ("latex", "tex", format_stellar_wind_apj_latex(&analysis))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_stellar_wind_bibtex()),
            _ => {
                let analysis = analyze_stellar_wind(&core_req);
                ("csv", "csv", format_stellar_wind_csv(&analysis))
            }
        };
        let filename = format!("cgs_stellar_wind_{}.{ext}", core_req.preset.id());
        StellarWindExportApiResponse {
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
                "error": format!("Stellar wind export failed: {e}")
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
    async fn test_stellar_wind_all_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w63b-stellar-wind-test"),
        );
        let app = build_router(state);

        // 1. POST /api/stellar-wind/analyze across all 5 star-planet presets
        for preset in [
            "earth_sun_1au",
            "trappist1e_m8v",
            "proxima_cen_b",
            "hd209458b_hj",
            "subneptune_valley",
        ] {
            let body_str = format!(r#"{{"preset":"{preset}"}}"#);
            let req = Request::builder()
                .method("POST")
                .uri("/api/stellar-wind/analyze")
                .header("content-type", "application/json")
                .body(Body::from(body_str))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK);
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json, &format!("stellar-wind-analyze-{preset}"));
            assert!(json["radial_profile"].as_array().unwrap().len() >= 100);
            assert_eq!(json["spiral_arms"].as_array().unwrap().len(), 8);
            assert!(json["photoevap_track"].as_array().unwrap().len() >= 50);
            assert!(json["fulton_population"].as_array().unwrap().len() >= 120);
            assert_eq!(json["benchmarks"].as_array().unwrap().len(), 5);
        }

        // 2. GET /api/stellar-wind/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/stellar-wind/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_json_all_finite(&json_bm, "stellar-wind-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert_eq!(json_bm["benchmarks"].as_array().unwrap().len(), 5);
        assert!(json_bm["bibtex_refs"].as_array().unwrap().len() >= 8);

        // 3. POST /api/stellar-wind/export across csv, latex, bibtex
        for fmt in ["csv", "latex", "bibtex"] {
            let body_str =
                format!(r#"{{"format":"{fmt}","params":{{"preset":"subneptune_valley"}}}}"#);
            let req_ex = Request::builder()
                .method("POST")
                .uri("/api/stellar-wind/export")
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
