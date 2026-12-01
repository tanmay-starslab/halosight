//! Axum HTTP handlers for Wave 57B (Issue #241 — Supernova Feedback, Kilonovae GW170817 &
//! TDE Time-Domain Multi-Messenger Studio — ZTF / Rubin LSST):
//! - `POST /api/transients/lightcurve`: Arnett (1982) & Popov (1993) SN $ugrizy$ light curves,
//!   Metzger (2019) two-component $r$-process kilonova vs. AT2017gfo, and TDE fallback / Hills mass.
//! - `POST /api/transients/snr-feedback`: Sedov-Taylor -> Pressure-Driven Snowplow SNR evolution
//!   and Kim & Ostriker (2015) terminal radial momentum extracted from the active `GasSnapshot` ISM.
//! - `GET /api/transients/benchmarks`: Presets, Rubin LSST / ZTF 5-sigma depths, digitized
//!   AT2017gfo ($g, r, i, z, K_s$) photometry, observed TDE benchmarks, Hills plane, and BibTeX.
//! - `POST /api/transients/export`: CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX export.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::transients::{
    compute_snr_feedback, compute_transient_lightcurve, extract_snapshot_ism_environment,
    format_transients_apj_latex, format_transients_bibtex, format_transients_csv,
    get_transients_benchmarks, SnrFeedbackRequest, TransientKind, TransientLightcurveRequest,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct TransientsLightcurveApiRequest {
    #[serde(default)]
    pub kind: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    #[serde(default)]
    pub m_ej_msun: Option<f64>,
    #[serde(default)]
    pub m_ni_msun: Option<f64>,
    #[serde(default)]
    pub e_kin_51: Option<f64>,
    #[serde(default)]
    pub kappa_cgs: Option<f64>,
    #[serde(default)]
    pub r0_rsun: Option<f64>,
    #[serde(default)]
    pub m_blue_msun: Option<f64>,
    #[serde(default)]
    pub v_blue_c: Option<f64>,
    #[serde(default)]
    pub kappa_blue_cgs: Option<f64>,
    #[serde(default)]
    pub m_red_msun: Option<f64>,
    #[serde(default)]
    pub v_red_c: Option<f64>,
    #[serde(default)]
    pub kappa_red_cgs: Option<f64>,
    #[serde(default)]
    pub log10_mbh_msun: Option<f64>,
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub bh_spin: Option<f64>,
    #[serde(default)]
    pub tde_efficiency: Option<f64>,
    #[serde(default)]
    pub n_points: Option<usize>,
}

impl TransientsLightcurveApiRequest {
    fn try_into_core(self) -> Result<TransientLightcurveRequest, String> {
        let kind = match self.kind.as_deref() {
            Some(raw) if !raw.trim().is_empty() => TransientKind::from_name(raw)
                .ok_or_else(|| format!("Unsupported transient kind '{raw}'"))?,
            _ => TransientKind::SnIa,
        };
        Ok(TransientLightcurveRequest {
            kind,
            redshift: self.redshift.filter(|v| v.is_finite()),
            distance_mpc: self
                .distance_mpc
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v.clamp(0.01, 1.0e6)),
            m_ej_msun: self.m_ej_msun.filter(|v| v.is_finite() && *v > 0.0),
            m_ni_msun: self.m_ni_msun.filter(|v| v.is_finite() && *v >= 0.0),
            e_kin_51: self.e_kin_51.filter(|v| v.is_finite() && *v > 0.0),
            kappa_cgs: self.kappa_cgs.filter(|v| v.is_finite() && *v > 0.0),
            r0_rsun: self.r0_rsun.filter(|v| v.is_finite() && *v > 0.0),
            m_blue_msun: self.m_blue_msun.filter(|v| v.is_finite() && *v > 0.0),
            v_blue_c: self.v_blue_c.filter(|v| v.is_finite() && *v > 0.0),
            kappa_blue_cgs: self.kappa_blue_cgs.filter(|v| v.is_finite() && *v > 0.0),
            m_red_msun: self.m_red_msun.filter(|v| v.is_finite() && *v > 0.0),
            v_red_c: self.v_red_c.filter(|v| v.is_finite() && *v > 0.0),
            kappa_red_cgs: self.kappa_red_cgs.filter(|v| v.is_finite() && *v > 0.0),
            log10_mbh_msun: self.log10_mbh_msun.filter(|v| v.is_finite()),
            m_star_msun: self.m_star_msun.filter(|v| v.is_finite() && *v > 0.0),
            bh_spin: self.bh_spin.filter(|v| v.is_finite()),
            tde_efficiency: self.tde_efficiency.filter(|v| v.is_finite() && *v > 0.0),
            n_points: self.n_points,
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct TransientsSnrApiRequest {
    #[serde(default)]
    pub e_sn_51: Option<f64>,
    #[serde(default)]
    pub m_ej_msun: Option<f64>,
    #[serde(default)]
    pub n_h_cm3: Option<f64>,
    #[serde(default)]
    pub metallicity_zsun: Option<f64>,
    #[serde(default)]
    pub c_s_kms: Option<f64>,
    #[serde(default)]
    pub use_snapshot_ism: Option<bool>,
    #[serde(default)]
    pub n_points: Option<usize>,
}

impl TransientsSnrApiRequest {
    fn into_core(self) -> SnrFeedbackRequest {
        SnrFeedbackRequest {
            e_sn_51: self.e_sn_51.filter(|v| v.is_finite() && *v > 0.0),
            m_ej_msun: self.m_ej_msun.filter(|v| v.is_finite() && *v > 0.0),
            n_h_cm3: self.n_h_cm3.filter(|v| v.is_finite() && *v > 0.0),
            metallicity_zsun: self.metallicity_zsun.filter(|v| v.is_finite() && *v > 0.0),
            c_s_kms: self.c_s_kms.filter(|v| v.is_finite() && *v > 0.0),
            use_snapshot_ism: self.use_snapshot_ism.unwrap_or(true),
            n_points: self.n_points,
        }
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct TransientsExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub lightcurve: Option<TransientsLightcurveApiRequest>,
    #[serde(default)]
    pub snr: Option<TransientsSnrApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct TransientsExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

/// `POST /api/transients/lightcurve`
pub async fn transients_lightcurve_handler(
    Json(req): Json<TransientsLightcurveApiRequest>,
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

    let res = tokio::task::spawn_blocking(move || compute_transient_lightcurve(&core_req)).await;
    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Transients lightcurve task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/transients/snr-feedback`
pub async fn transients_snr_feedback_handler(
    State(state): State<AppState>,
    Json(req): Json<TransientsSnrApiRequest>,
) -> Response {
    let core_req = req.into_core();
    let loaded_snap = state.loaded.read().ok().and_then(|g| g.clone());

    let res = tokio::task::spawn_blocking(move || {
        let snap_env = loaded_snap
            .as_ref()
            .map(|l| extract_snapshot_ism_environment(&l.snapshot));
        compute_snr_feedback(&core_req, snap_env)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SNR feedback task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/transients/benchmarks`
pub async fn transients_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_transients_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Transients benchmarks task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/transients/export`
pub async fn transients_export_handler(
    State(state): State<AppState>,
    Json(req): Json<TransientsExportApiRequest>,
) -> Response {
    let fmt_key = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();

    let lc_req = match req.lightcurve.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let snr_req = req.snr.unwrap_or_default().into_core();
    let loaded_snap = state.loaded.read().ok().and_then(|g| g.clone());

    let res = tokio::task::spawn_blocking(move || {
        let snap_env = loaded_snap
            .as_ref()
            .map(|l| extract_snapshot_ism_environment(&l.snapshot));
        let (format, ext, content) = match fmt_key.as_str() {
            "latex" | "apj_latex" | "tex" => {
                let lc = compute_transient_lightcurve(&lc_req);
                let snr = compute_snr_feedback(&snr_req, snap_env);
                ("latex", "tex", format_transients_apj_latex(&lc, &snr))
            }
            "bibtex" | "bib" => ("bibtex", "bib", format_transients_bibtex()),
            _ => {
                let lc = compute_transient_lightcurve(&lc_req);
                let snr = compute_snr_feedback(&snr_req, snap_env);
                ("csv", "csv", format_transients_csv(&lc, &snr))
            }
        };
        let filename = format!("cgs_transients_{}.{ext}", lc_req.kind.id());
        TransientsExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Transients export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState, LoadedSnapshot};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use cgs_core::{raycast::SpatialIndex, snapshot::GasSnapshot};
    use http_body_util::BodyExt;
    use std::sync::Arc;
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
    async fn test_transients_all_four_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w57b-transients-test"),
        );
        // Load a synthetic benchmark snapshot to verify live snapshot ISM extraction
        let snap = GasSnapshot::generate_synthetic_ism(1024, 42);
        let index = SpatialIndex::build(&snap);
        *state.loaded.write().unwrap() = Some(Arc::new(LoadedSnapshot {
            snapshot: snap,
            index,
            source: "synthetic-demo-galaxy".into(),
            version: state.current_snapshot_version(),
        }));

        let app = build_router(state);

        // 1. POST /api/transients/lightcurve across SN Ia, SN II-P, Kilonova, and TDE
        for kind in ["sn_ia", "sn_iip", "kilonova", "tde"] {
            let req = Request::builder()
                .method("POST")
                .uri("/api/transients/lightcurve")
                .header("content-type", "application/json")
                .body(Body::from(format!(r#"{{"kind":"{kind}"}}"#)))
                .unwrap();
            let resp = app.clone().oneshot(req).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "lightcurve failed for {kind}");
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
            assert_json_all_finite(&json, &format!("transients-lc-{kind}"));
            assert!(!json["lightcurve"].as_array().unwrap().is_empty());
            assert!(json["kilonova"]["delta_g_ks_1_to_5d"].as_f64().unwrap() > 2.0);
            assert!(json["tde"]["m_hills_schw_msun"].as_f64().unwrap() > 1.0e8);
        }

        // 2. POST /api/transients/snr-feedback (extracts ambient n_H & Z from loaded snapshot)
        let req_snr = Request::builder()
            .method("POST")
            .uri("/api/transients/snr-feedback")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"e_sn_51":1.0,"use_snapshot_ism":true}"#))
            .unwrap();
        let resp_snr = app.clone().oneshot(req_snr).await.unwrap();
        assert_eq!(resp_snr.status(), StatusCode::OK);
        let body_snr = resp_snr.into_body().collect().await.unwrap().to_bytes();
        let json_snr: serde_json::Value = serde_json::from_slice(&body_snr).unwrap();
        assert_json_all_finite(&json_snr, "transients-snr");
        assert_eq!(json_snr["from_snapshot"].as_bool(), Some(true));
        assert!(json_snr["snapshot_env"]["num_cells_used"].as_u64().unwrap() > 0);
        assert!(json_snr["p_term_msun_kms"].as_f64().unwrap() > 1.0e4);
        assert!(!json_snr["evolution"].as_array().unwrap().is_empty());

        // 3. GET /api/transients/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/transients/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "transients-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 5);
        assert!(json_bm["at2017gfo_photometry"].as_array().unwrap().len() >= 25);
        assert!(!json_bm["hills_plane_curve"].as_array().unwrap().is_empty());

        // 4. POST /api/transients/export (CSV, ApJ LaTeX, BibTeX)
        for (fmt, sentinel) in [
            ("csv", "time_days,l_bol_erg_s"),
            ("latex", "\\begin{deluxetable*}"),
            ("bibtex", "@article{Metzger2019"),
        ] {
            let req_exp = Request::builder()
                .method("POST")
                .uri("/api/transients/export")
                .header("content-type", "application/json")
                .body(Body::from(format!(
                    r#"{{"format":"{fmt}","lightcurve":{{"kind":"kilonova"}}}}"#
                )))
                .unwrap();
            let resp_exp = app.clone().oneshot(req_exp).await.unwrap();
            assert_eq!(resp_exp.status(), StatusCode::OK);
            let body_exp = resp_exp.into_body().collect().await.unwrap().to_bytes();
            let json_exp: serde_json::Value = serde_json::from_slice(&body_exp).unwrap();
            assert_json_all_finite(&json_exp, &format!("transients-export-{fmt}"));
            assert!(
                json_exp["content"].as_str().unwrap().contains(sentinel),
                "Expected {sentinel} in {fmt} export"
            );
        }
    }
}
