//! Axum HTTP handlers for Wave 56A (Issue #234 — Multi-Band Dust Polarization,
//! Zeeman $B_{\rm LOS}$ & ALMA / Planck / SOFIA Polarimetric Studio):
//! - `POST /api/dust-pol/analyze`: Atomic single-snapshot synthesis + HRO/DCF diagnostics.
//! - `POST /api/dust-pol/synthesize`: Multi-band thermal dust Stokes $(I, Q, U)$, linear
//!   polarization $p, \chi, \theta_B$, column density $N_H$, LIC drapery, and Zeeman $B_{\rm LOS}$.
//! - `POST /api/dust-pol/hro-dcf`: HRO $\xi(N_H)$ & RAT depolarization $p(N_H)$, DCF & ST21
//!   vs. true 3D $|\mathbf{B}|$ diagnostics, and Crutcher (2012) Zeeman sightline plane.
//! - `GET /api/dust-pol/benchmarks`: Presets, bands, Crutcher+12 upper-envelope curve,
//!   curated HI/OH/CN Zeeman detections, Planck/ALMA/SOFIA/POL-2 benchmarks, and ADS BibTeX.
//! - `POST /api/dust-pol/export`: RFC-4180 CSV, ApJ `deluxetable*` LaTeX, or ADS BibTeX.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    dust_pol::{
        compute_hro_and_dcf, format_dust_pol_apj_latex, format_dust_pol_bibtex,
        format_dust_pol_csv, get_dust_pol_benchmarks, synthesize_dust_polarization, DustPolPreset,
        DustPolRequest, DustPolSynthResult, HroDcfAnalysisResult, PolarimetricBand,
    },
    mhd_topology::SliceAxis,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Deserialize, Default, Clone)]
pub struct DustPolApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub band: Option<String>,
    #[serde(default)]
    pub axis: Option<String>,
    #[serde(default)]
    pub map_size: Option<usize>,
    #[serde(default)]
    pub p0_intrinsic: Option<f64>,
    #[serde(default)]
    pub alpha_rat: Option<f64>,
    #[serde(default)]
    pub t_dust_k: Option<f64>,
    #[serde(default)]
    pub sigma_v_kms: Option<f64>,
    #[serde(default)]
    pub alfven_mach: Option<f64>,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub los_steps: Option<usize>,
}

impl DustPolApiRequest {
    fn try_into_core(self) -> Result<DustPolRequest, String> {
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => DustPolPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported dust polarization preset '{raw}'"))?,
            _ => DustPolPreset::OrionAAlma,
        };
        let mut req = DustPolRequest::from_preset(preset);
        if let Some(raw_band) = self.band.as_deref() {
            if !raw_band.trim().is_empty() {
                req.band = PolarimetricBand::from_name(raw_band)
                    .ok_or_else(|| format!("Unsupported polarimetric band '{raw_band}'"))?;
            }
        }
        if let Some(raw_axis) = self.axis.as_deref() {
            let trimmed = raw_axis.trim();
            if !trimmed.is_empty() {
                req.axis = match trimmed.to_ascii_lowercase().as_str() {
                    "x" | "yz" | "side" => SliceAxis::X,
                    "y" | "xz" | "edge" => SliceAxis::Y,
                    "z" | "xy" | "face" => SliceAxis::Z,
                    _ => return Err(format!("Unsupported slice axis '{raw_axis}'")),
                };
            }
        }
        if let Some(v) = self.map_size {
            req.map_size = v;
        }
        if let Some(v) = self.p0_intrinsic.filter(|x| x.is_finite()) {
            req.p0_intrinsic = v;
        }
        if let Some(v) = self.alpha_rat.filter(|x| x.is_finite()) {
            req.alpha_rat = v;
        }
        if let Some(v) = self.t_dust_k.filter(|x| x.is_finite()) {
            req.t_dust_k = v;
        }
        if let Some(v) = self.sigma_v_kms.filter(|x| x.is_finite()) {
            req.sigma_v_kms = v;
        }
        if let Some(v) = self.alfven_mach.filter(|x| x.is_finite()) {
            req.alfven_mach = v;
        }
        if let Some(v) = self.inclination_deg.filter(|x| x.is_finite()) {
            req.inclination_deg = v;
        }
        if let Some(v) = self.los_steps {
            req.los_steps = v;
        }
        Ok(req.sanitized())
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct DustPolExportApiRequest {
    /// `"csv"`, `"latex"` (or `"apj_latex"` / `"tex"`), or `"bibtex"` (`"bib"`).
    #[serde(default)]
    pub format: Option<String>,
    #[serde(default)]
    pub params: Option<DustPolApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct DustPolAnalyzeApiResponse {
    pub synth: DustPolSynthResult,
    pub hro_dcf: HroDcfAnalysisResult,
}

#[derive(Debug, Serialize)]
pub struct DustPolExportApiResponse {
    pub format: String,
    pub filename: String,
    pub content: String,
}

fn clone_active_snapshot(
    state: &AppState,
    preset: DustPolPreset,
) -> Result<Option<Arc<crate::LoadedSnapshot>>, crate::NoData> {
    let active = state.active_if(preset == DustPolPreset::ActiveSnapshot)?;
    if let Some(l) = &active {
        crate::api_helpers::need_bfield(&l.snapshot)?;
    }
    Ok(active)
}

/// `POST /api/dust-pol/analyze`: atomic single-snapshot synthesis + HRO/DCF analysis.
pub async fn dust_pol_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<DustPolApiRequest>,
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
    let active = match clone_active_snapshot(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = active.as_ref().map(|l| &l.snapshot);
        let synth = synthesize_dust_polarization(snap_ref, &core_req);
        let hro_dcf = compute_hro_and_dcf(&synth);
        DustPolAnalyzeApiResponse { synth, hro_dcf }
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Dust polarization analysis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/dust-pol/synthesize`
pub async fn dust_pol_synthesize_handler(
    State(state): State<AppState>,
    Json(req): Json<DustPolApiRequest>,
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
    let active = match clone_active_snapshot(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = active.as_ref().map(|l| &l.snapshot);
        synthesize_dust_polarization(snap_ref, &core_req)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Dust polarization synthesis failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/dust-pol/hro-dcf`
pub async fn dust_pol_hro_dcf_handler(
    State(state): State<AppState>,
    Json(req): Json<DustPolApiRequest>,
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
    let active = match clone_active_snapshot(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = active.as_ref().map(|l| &l.snapshot);
        let synth = synthesize_dust_polarization(snap_ref, &core_req);
        compute_hro_and_dcf(&synth)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Dust polarization HRO/DCF task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/dust-pol/benchmarks`
pub async fn dust_pol_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(get_dust_pol_benchmarks).await;
    match res {
        Ok(bundle) => Json(bundle).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Dust polarization benchmarks failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/dust-pol/export`
pub async fn dust_pol_export_handler(
    State(state): State<AppState>,
    Json(req): Json<DustPolExportApiRequest>,
) -> Response {
    let fmt_kind = match req.format.as_deref() {
        None => "csv",
        Some(raw) => match raw.trim().to_ascii_lowercase().as_str() {
            "csv" => "csv",
            "latex" | "apj_latex" | "tex" => "latex",
            "bibtex" | "bib" => "bibtex",
            _ => {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({ "error": format!("Unsupported export format '{raw}'") })),
                )
                    .into_response();
            }
        },
    };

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
    let active = match clone_active_snapshot(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let (format, ext, preset_id, content) = match fmt_kind {
            "bibtex" => (
                "bibtex",
                "bib",
                core_req.preset.id().to_string(),
                format_dust_pol_bibtex(),
            ),
            "latex" => {
                let snap_ref = active.as_ref().map(|l| &l.snapshot);
                let synth = synthesize_dust_polarization(snap_ref, &core_req);
                let hro = compute_hro_and_dcf(&synth);
                (
                    "latex",
                    "tex",
                    synth.preset_id.clone(),
                    format_dust_pol_apj_latex(&synth, &hro),
                )
            }
            _ => {
                let snap_ref = active.as_ref().map(|l| &l.snapshot);
                let synth = synthesize_dust_polarization(snap_ref, &core_req);
                let hro = compute_hro_and_dcf(&synth);
                (
                    "csv",
                    "csv",
                    synth.preset_id.clone(),
                    format_dust_pol_csv(&synth, &hro),
                )
            }
        };
        let filename = format!(
            "cgs_dust_pol_{}_{}.{ext}",
            preset_id,
            core_req.band.id()
        );
        DustPolExportApiResponse {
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
            Json(serde_json::json!({ "error": format!("Dust polarization export failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w56a-dust-pol-test"),
        );
        build_router(state)
    }

    fn assert_no_nan_or_inf(raw_json: &str, label: &str) {
        assert!(
            !raw_json.contains("NaN")
                && !raw_json.contains("Infinity")
                && !raw_json.contains("null"),
            "{label} response contained NaN/Infinity/null"
        );
    }

    #[tokio::test]
    async fn test_api_dust_pol_synthesize_http_200_no_nan() {
        let app = test_router();
        let payload = serde_json::json!({
            "preset": "orion_a_alma",
            "band": "alma_band7",
            "axis": "z",
            "map_size": 48,
            "los_steps": 20,
            "p0_intrinsic": 0.15,
            "alpha_rat": 0.52,
            "t_dust_k": 22.0,
            "sigma_v_kms": 1.15,
            "alfven_mach": 0.82,
            "inclination_deg": 72.0
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dust-pol/synthesize")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert_no_nan_or_inf(text, "/api/dust-pol/synthesize");
        let json: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(json["preset_id"], "orion_a_alma");
        assert_eq!(json["band_id"], "alma_band7");
        assert_eq!(json["map_size"], 48);
        assert_eq!(json["stokes_i_mjy_sr"].as_array().unwrap().len(), 48 * 48);
        assert_eq!(json["lic_drapery"].as_array().unwrap().len(), 48 * 48);
        assert!(json["i_max_mjy_sr"].as_f64().unwrap() > 0.0);
        assert!(json["pol_frac_median_pct"].as_f64().unwrap() > 0.0);
    }

    #[tokio::test]
    async fn test_api_dust_pol_hro_dcf_http_200_no_nan() {
        let app = test_router();
        let payload = serde_json::json!({
            "preset": "planck_353_cloud",
            "band": "planck_353",
            "map_size": 48,
            "los_steps": 20
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dust-pol/hro-dcf")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert_no_nan_or_inf(text, "/api/dust-pol/hro-dcf");
        let json: serde_json::Value = serde_json::from_str(text).unwrap();
        assert!(!json["hro_bins"].as_array().unwrap().is_empty());
        assert!(!json["dcf_shells"].as_array().unwrap().is_empty());
        assert!(!json["zeeman_points"].as_array().unwrap().is_empty());
        assert!(json["global_b_dcf_ug"].as_f64().unwrap() > 0.0);
        assert!(json["global_b_st21_ug"].as_f64().unwrap() > 0.0);
        assert!(json["global_b_true_3d_ug"].as_f64().unwrap() > 0.0);
    }

    #[tokio::test]
    async fn test_api_dust_pol_benchmarks_and_exports_http_200() {
        let app = test_router();
        let bench_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/dust-pol/benchmarks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bench_resp.status(), StatusCode::OK);
        let b_bytes = bench_resp.into_body().collect().await.unwrap().to_bytes();
        let b_text = std::str::from_utf8(&b_bytes).unwrap();
        assert_no_nan_or_inf(b_text, "/api/dust-pol/benchmarks");
        let b_json: serde_json::Value = serde_json::from_str(b_text).unwrap();
        assert_eq!(b_json["presets"].as_array().unwrap().len(), 5);
        assert_eq!(b_json["bands"].as_array().unwrap().len(), 5);
        assert!(b_json["zeeman_observations"].as_array().unwrap().len() >= 10);
        assert!(b_json["polarimetric_benchmarks"].as_array().unwrap().len() >= 6);

        for (fmt, expected_substr) in [
            ("csv", "DCF_SHELL,"),
            ("latex", "\\begin{deluxetable*}"),
            ("bibtex", "SkalidisTassis2021"),
        ] {
            let exp_payload = serde_json::json!({
                "format": fmt,
                "params": {
                    "preset": "starforge_core_pol2",
                    "band": "jcmt_pol2",
                    "map_size": 32,
                    "los_steps": 16
                }
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/dust-pol/export")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(exp_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "export format {fmt} failed");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let text = std::str::from_utf8(&bytes).unwrap();
            assert_no_nan_or_inf(text, "/api/dust-pol/export");
            let json: serde_json::Value = serde_json::from_str(text).unwrap();
            assert!(
                json["content"].as_str().unwrap().contains(expected_substr),
                "export {fmt} missing expected marker {expected_substr}"
            );
        }
    }

    #[tokio::test]
    async fn test_api_dust_pol_analyze_atomic_and_active_snapshot() {
        use cgs_core::snapshot::GasSnapshot;
        use std::sync::Arc;

        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-dust-pol-analyze-test"),
        );

        // 1. Without a loaded snapshot active_snapshot is an error, not another cloud.
        let app_no_snap = build_router(state.clone());
        let payload = serde_json::json!({
            "preset": "active_snapshot",
            "band": "planck_353",
            "axis": "y",
            "map_size": 32,
            "los_steps": 16
        });
        let resp_fb = app_no_snap
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dust-pol/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fb.status(), StatusCode::CONFLICT);

        // 2. With AppState.loaded populated, /api/dust-pol/analyze uses that single snapshot atomically.
        let mut snap = GasSnapshot::generate_synthetic_cgm(256, 55);
        snap.meta.name = "test_cgm_55".to_string();
        let index = cgs_core::raycast::SpatialIndex::build(&snap);
        let loaded = crate::LoadedSnapshot {
            snapshot: snap,
            index,
            source: "test://cgm_55".to_string(),
            version: 1,
        };
        *state.loaded.write().unwrap() = Some(Arc::new(loaded));

        let app_with_snap = build_router(state);
        let resp = app_with_snap
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dust-pol/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let text = std::str::from_utf8(&bytes).unwrap();
        assert_no_nan_or_inf(text, "/api/dust-pol/analyze active_snapshot");
        let json: serde_json::Value = serde_json::from_str(text).unwrap();
        assert_eq!(json["synth"]["preset_id"], "active_snapshot");
        assert_eq!(json["hro_dcf"]["preset_id"], "active_snapshot");
        assert!(json["synth"]["source_note"]
            .as_str()
            .unwrap()
            .contains("test_cgm_55"));
        assert!(json["synth"]["n_rat_cm2"].as_f64().unwrap() > 0.0);
    }

    #[tokio::test]
    async fn test_api_dust_pol_invalid_inputs_return_400() {
        let app = test_router();

        for (uri, body) in [
            (
                "/api/dust-pol/synthesize",
                serde_json::json!({ "preset": "nonexistent_preset" }),
            ),
            (
                "/api/dust-pol/analyze",
                serde_json::json!({ "band": "invalid_band" }),
            ),
            (
                "/api/dust-pol/analyze",
                serde_json::json!({ "axis": "w" }),
            ),
            (
                "/api/dust-pol/hro-dcf",
                serde_json::json!({ "axis": "diagonal" }),
            ),
            (
                "/api/dust-pol/export",
                serde_json::json!({ "format": "xml" }),
            ),
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri(uri)
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(body.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 Bad Request for {uri} with {body}"
            );
        }
    }
}
