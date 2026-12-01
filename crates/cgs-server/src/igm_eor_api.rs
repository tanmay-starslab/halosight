//! Axum HTTP handlers for Wave 43A (Issue #178 — High-z IGM Ly-alpha Forest P_1D(k) Tomography,
//! Thermal State T_0–gamma & 21 cm Epoch of Reionization Observatory):
//! - `POST /api/igm/lya-p1d`: Compute Ly-alpha P_1D(k_parallel), flux PDF, tau_eff, dark gaps,
//!   He II / H I opacity ratio, and Hui & Gnedin (1997) thermal state.
//! - `POST /api/igm/eor-21cm`: Compute 21 cm delta T_b slice, spherical Delta^2_21(k),
//!   2D cylindrical P(k_perp, k_par) + foreground wedge, and ionized bubble size distribution.
//! - `GET /api/igm/benchmarks`: Return built-in DESI EDR, eBOSS DR14, XQR-30/Bosman+22,
//!   Becker+13, HERA Phase I, LOFAR, and MWA benchmarks + BibTeX references.
//! - `POST /api/igm/export`: Export CSV or ApJ LaTeX summary tables for P_1D(k) & Delta^2_21(k).

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::igm_eor::{
    compute_eor_21cm_analysis, compute_lya_forest_analysis, format_igm_eor_apj_latex,
    format_igm_eor_csv, get_igm_eor_benchmarks, Eor21cmRequest, Eor21cmResult,
    IgmEorBenchmarksBundle, LyaForestRequest, LyaForestResult, SpinTempRegime,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Deserialize, Default)]
pub struct LyaP1dApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub n_skewers: Option<usize>,
    #[serde(default)]
    pub n_pixels: Option<usize>,
    #[serde(default)]
    pub box_length_hmpc: Option<f64>,
    #[serde(default)]
    pub rescale_tau_eff: Option<bool>,
    #[serde(default)]
    pub target_tau_eff: Option<f64>,
    #[serde(default)]
    pub t0_k_override: Option<f64>,
    #[serde(default)]
    pub gamma_override: Option<f64>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl LyaP1dApiRequest {
    fn into_core(self) -> LyaForestRequest {
        let def = LyaForestRequest::default();
        LyaForestRequest {
            source: self.source.unwrap_or(def.source),
            redshift: self.redshift.unwrap_or(def.redshift),
            n_skewers: self.n_skewers.unwrap_or(def.n_skewers),
            n_pixels: self.n_pixels.unwrap_or(def.n_pixels),
            box_length_hmpc: self.box_length_hmpc.unwrap_or(def.box_length_hmpc),
            rescale_tau_eff: self.rescale_tau_eff.unwrap_or(def.rescale_tau_eff),
            target_tau_eff: self.target_tau_eff,
            t0_k_override: self.t0_k_override,
            gamma_override: self.gamma_override,
            seed: self.seed.unwrap_or(def.seed),
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct Eor21cmApiRequest {
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub grid_n: Option<usize>,
    #[serde(default)]
    pub box_size_hmpc: Option<f64>,
    #[serde(default)]
    pub mean_x_hii: Option<f64>,
    #[serde(default)]
    pub spin_regime: Option<String>,
    #[serde(default)]
    pub spin_temp_k: Option<f64>,
    #[serde(default)]
    pub fov_deg: Option<f64>,
    #[serde(default)]
    pub include_rsd: Option<bool>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl Eor21cmApiRequest {
    fn try_into_core(self) -> Result<Eor21cmRequest, String> {
        let def = Eor21cmRequest::default();
        let spin_regime = match self.spin_regime.as_deref() {
            Some(raw) if !raw.trim().is_empty() => SpinTempRegime::from_name(raw)
                .ok_or_else(|| format!("Unsupported spin_regime '{raw}'"))?,
            _ => def.spin_regime,
        };
        Ok(Eor21cmRequest {
            redshift: self.redshift.unwrap_or(def.redshift),
            grid_n: self.grid_n.unwrap_or(def.grid_n),
            box_size_hmpc: self.box_size_hmpc.unwrap_or(def.box_size_hmpc),
            mean_x_hii: self.mean_x_hii.unwrap_or(def.mean_x_hii),
            spin_regime,
            spin_temp_k: self.spin_temp_k,
            fov_deg: self.fov_deg.unwrap_or(def.fov_deg),
            include_rsd: self.include_rsd.unwrap_or(def.include_rsd),
            seed: self.seed.unwrap_or(def.seed),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct IgmExportApiRequest {
    /// `"csv"` or `"latex"` (also accepts `"apj_latex"`).
    #[serde(default)]
    pub format: Option<String>,
    /// `"combined"`, `"lya_p1d"`, or `"eor_21cm"`.
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub lya: Option<LyaP1dApiRequest>,
    #[serde(default)]
    pub eor: Option<Eor21cmApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct IgmExportApiResponse {
    pub format: String,
    pub scope: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/igm/lya-p1d`
pub async fn igm_lya_p1d_handler(
    State(state): State<AppState>,
    Json(req): Json<LyaP1dApiRequest>,
) -> Response {
    let core_req = req.into_core();
    let loaded_opt = if core_req.source.trim().eq_ignore_ascii_case("active") {
        state
            .loaded
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(Arc::clone))
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
        compute_lya_forest_analysis(snap_ref, &core_req)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Ly-alpha P_1D analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/igm/eor-21cm`
pub async fn igm_eor_21cm_handler(Json(req): Json<Eor21cmApiRequest>) -> Response {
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

    let res = tokio::task::spawn_blocking(move || compute_eor_21cm_analysis(&core_req)).await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("21 cm EoR analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/igm/benchmarks`
pub async fn igm_benchmarks_handler() -> Response {
    let bundle = get_igm_eor_benchmarks();
    Json(bundle).into_response()
}

/// `POST /api/igm/export`
pub async fn igm_export_handler(
    State(state): State<AppState>,
    Json(req): Json<IgmExportApiRequest>,
) -> Response {
    let fmt_key = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();
    let is_latex = matches!(fmt_key.as_str(), "latex" | "apj_latex" | "tex");
    let format_label = if is_latex { "latex" } else { "csv" };

    let scope_key = req
        .scope
        .as_deref()
        .unwrap_or("combined")
        .trim()
        .to_ascii_lowercase();
    let include_lya = scope_key != "eor_21cm" && scope_key != "eor";
    let include_eor = scope_key != "lya_p1d" && scope_key != "lya";

    let lya_req = req.lya.unwrap_or_default().into_core();
    let eor_req = match req.eor.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let loaded_opt = if include_lya && lya_req.source.trim().eq_ignore_ascii_case("active") {
        state
            .loaded
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(Arc::clone))
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        let lya_res = if include_lya {
            let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
            Some(compute_lya_forest_analysis(snap_ref, &lya_req))
        } else {
            None
        };
        let eor_res = if include_eor {
            Some(compute_eor_21cm_analysis(&eor_req))
        } else {
            None
        };
        let content = if is_latex {
            format_igm_eor_apj_latex(lya_res.as_ref(), eor_res.as_ref())
        } else {
            format_igm_eor_csv(lya_res.as_ref(), eor_res.as_ref())
        };
        let ext = if is_latex { "tex" } else { "csv" };
        let filename = format!("cgs_igm_eor_{scope_key}.{ext}");
        IgmExportApiResponse {
            format: format_label.to_string(),
            scope: scope_key,
            filename,
            content,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("IGM/EoR export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct IgmEorAnalyzeApiRequest {
    #[serde(default)]
    pub lya: Option<LyaP1dApiRequest>,
    #[serde(default)]
    pub eor: Option<Eor21cmApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct IgmEorAnalyzeApiResponse {
    pub lya: LyaForestResult,
    pub eor: Eor21cmResult,
    pub benchmarks: IgmEorBenchmarksBundle,
}

/// `POST /api/igm-eor/analyze` — combined Ly-alpha forest + 21 cm EoR + benchmarks endpoint.
pub async fn igm_eor_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<IgmEorAnalyzeApiRequest>,
) -> Response {
    let lya_req = req.lya.unwrap_or_default().into_core();
    let eor_req = match req.eor.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let loaded_opt = if lya_req.source.trim().eq_ignore_ascii_case("active") {
        state
            .loaded
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(Arc::clone))
    } else {
        None
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
        let lya = compute_lya_forest_analysis(snap_ref, &lya_req);
        let eor = compute_eor_21cm_analysis(&eor_req);
        let benchmarks = get_igm_eor_benchmarks();
        IgmEorAnalyzeApiResponse {
            lya,
            eor,
            benchmarks,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("IGM/EoR combined analysis failed: {e}") })),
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
    async fn test_igm_eor_all_four_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w43a-igm-eor-test"),
        );
        let app = build_router(state);

        // 1. POST /api/igm/lya-p1d
        let req_lya = Request::builder()
            .method("POST")
            .uri("/api/igm/lya-p1d")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"source":"synthetic_igm","redshift":3.0,"n_skewers":32,"n_pixels":256,"rescale_tau_eff":true}"#,
            ))
            .unwrap();
        let resp_lya = app.clone().oneshot(req_lya).await.unwrap();
        assert_eq!(resp_lya.status(), StatusCode::OK);
        let body_lya = resp_lya.into_body().collect().await.unwrap().to_bytes();
        let json_lya: serde_json::Value = serde_json::from_slice(&body_lya).unwrap();
        assert_json_all_finite(&json_lya, "lya-p1d");
        assert!(json_lya["p1d_bins"].as_array().unwrap().len() >= 10);
        assert!(json_lya["thermal_state"]["t0_k"].as_f64().unwrap() > 4000.0);
        assert!(json_lya["heii_ratio"]["eta_median"].as_f64().unwrap() > 10.0);

        // 2. POST /api/igm/eor-21cm
        let req_eor = Request::builder()
            .method("POST")
            .uri("/api/igm/eor-21cm")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"redshift":8.0,"grid_n":32,"box_size_hmpc":150.0,"mean_x_hii":0.45,"spin_regime":"saturated","fov_deg":45.0,"include_rsd":true}"#,
            ))
            .unwrap();
        let resp_eor = app.clone().oneshot(req_eor).await.unwrap();
        assert_eq!(resp_eor.status(), StatusCode::OK);
        let body_eor = resp_eor.into_body().collect().await.unwrap().to_bytes();
        let json_eor: serde_json::Value = serde_json::from_slice(&body_eor).unwrap();
        assert_json_all_finite(&json_eor, "eor-21cm");
        assert!(json_eor["spherical_power"].as_array().unwrap().len() >= 8);
        assert_eq!(json_eor["slice_tb_mk"].as_array().unwrap().len(), 32 * 32);
        assert!(json_eor["cylindrical_power"]["wedge_slope_horizon"].as_f64().unwrap() > 1.0);

        // 3. GET /api/igm/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/igm/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "benchmarks");
        assert!(!json_bm["desi_edr_fft"].as_array().unwrap().is_empty());
        assert!(!json_bm["eboss_dr14"].as_array().unwrap().is_empty());
        assert!(!json_bm["eor_21cm_limits"].as_array().unwrap().is_empty());
        assert!(json_bm["references"].as_array().unwrap().len() >= 10);

        // 4. POST /api/igm/export (CSV & ApJ LaTeX)
        let req_csv = Request::builder()
            .method("POST")
            .uri("/api/igm/export")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"format":"csv","scope":"combined","lya":{"redshift":3.0,"n_skewers":24,"n_pixels":256},"eor":{"redshift":8.0,"grid_n":16}}"#,
            ))
            .unwrap();
        let resp_csv = app.clone().oneshot(req_csv).await.unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let body_csv = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let json_csv: serde_json::Value = serde_json::from_slice(&body_csv).unwrap();
        assert_json_all_finite(&json_csv, "export-csv");
        assert!(json_csv["content"].as_str().unwrap().contains("k_p1d_over_pi"));
        assert!(json_csv["content"].as_str().unwrap().contains("delta2_21_mk2"));

        let req_tex = Request::builder()
            .method("POST")
            .uri("/api/igm/export")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"format":"latex","scope":"combined","lya":{"redshift":3.0,"n_skewers":24,"n_pixels":256},"eor":{"redshift":8.0,"grid_n":16}}"#,
            ))
            .unwrap();
        let resp_tex = app.clone().oneshot(req_tex).await.unwrap();
        assert_eq!(resp_tex.status(), StatusCode::OK);
        let body_tex = resp_tex.into_body().collect().await.unwrap().to_bytes();
        let json_tex: serde_json::Value = serde_json::from_slice(&body_tex).unwrap();
        assert_json_all_finite(&json_tex, "export-latex");
        assert!(json_tex["content"].as_str().unwrap().contains("\\begin{deluxetable*}"));

        // 5. POST /api/igm-eor/analyze (combined Ly-alpha + 21 cm EoR + benchmarks)
        let req_all = Request::builder()
            .method("POST")
            .uri("/api/igm-eor/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"lya":{"redshift":3.0,"n_skewers":24,"n_pixels":256},"eor":{"redshift":8.0,"grid_n":16}}"#,
            ))
            .unwrap();
        let resp_all = app.oneshot(req_all).await.unwrap();
        assert_eq!(resp_all.status(), StatusCode::OK);
        let body_all = resp_all.into_body().collect().await.unwrap().to_bytes();
        let json_all: serde_json::Value = serde_json::from_slice(&body_all).unwrap();
        assert_json_all_finite(&json_all, "igm-eor-analyze");
        assert!(!json_all["lya"]["p1d_bins"].as_array().unwrap().is_empty());
        assert!(!json_all["eor"]["spherical_power"].as_array().unwrap().is_empty());
        assert!(!json_all["benchmarks"]["ska1_low_sensitivity"].as_array().unwrap().is_empty());
    }
}
