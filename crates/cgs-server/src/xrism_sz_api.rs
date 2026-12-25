//! Axum HTTP handlers for Wave 51B (Issue #203 — XRISM High-Resolution X-Ray Microcalorimeter
//! Spectroscopy, Thermal/Kinematic SZ & Hydrostatic Mass Bias Lab):
//! - `POST /api/xrism/spectrum`: Synthesize XRISM Resolve 5 eV Fe-K microcalorimeter spectrum
//!   (6.4–7.1 keV) with CIE Fe XXV/XXVI emissivities, resonance scattering, Poisson counts,
//!   and turbulent velocity recovery.
//! - `POST /api/xrism/sz-hydrostatic`: Compute 2D Compton-$y$ tSZ & $\Delta T_{\rm kSZ}$ maps,
//!   radial profiles, non-thermal pressure $P_{\rm NT}/P_{\rm tot}$, and hydrostatic mass bias $1-b(r)$.
//! - `GET /api/xrism/benchmarks`: Return digitized Planck / ACT / SPT / eROSITA / Hitomi-XRISM
//!   cluster scaling & turbulence benchmarks plus BibTeX references.
//! - `POST /api/xrism/export`: Export CSV or ApJ `deluxetable*` LaTeX summary tables.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::xrism_sz::{
    compute_xrism_sz_hydrostatic, format_xrism_sz_apj_latex, format_xrism_sz_csv,
    get_xrism_sz_benchmarks, synthesize_xrism_fe_k_spectrum, XrismClusterPreset,
    XrismSpectrumRequest, XrismSzHydrostaticRequest,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Deserialize, Default)]
pub struct XrismSpectrumApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub kt_kev: Option<f64>,
    #[serde(default)]
    pub sigma_turb_kms: Option<f64>,
    #[serde(default)]
    pub v_bulk_kms: Option<f64>,
    #[serde(default)]
    pub z_fe_solar: Option<f64>,
    #[serde(default)]
    pub tau_w: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub exposure_ks: Option<f64>,
    #[serde(default)]
    pub fwhm_lsf_ev: Option<f64>,
    #[serde(default)]
    pub e_min_kev: Option<f64>,
    #[serde(default)]
    pub e_max_kev: Option<f64>,
    #[serde(default)]
    pub num_bins: Option<usize>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl XrismSpectrumApiRequest {
    fn try_into_core(self) -> Result<XrismSpectrumRequest, String> {
        let def = XrismSpectrumRequest::default();
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => XrismClusterPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported XRISM cluster preset '{raw}'"))?,
            _ => def.preset,
        };
        Ok(XrismSpectrumRequest {
            preset,
            kt_kev: self.kt_kev.filter(|v| v.is_finite()),
            sigma_turb_kms: self.sigma_turb_kms.filter(|v| v.is_finite()),
            v_bulk_kms: self.v_bulk_kms.filter(|v| v.is_finite()),
            z_fe_solar: self.z_fe_solar.filter(|v| v.is_finite()),
            tau_w: self.tau_w.filter(|v| v.is_finite()),
            redshift: self.redshift.filter(|v| v.is_finite()),
            exposure_ks: self
                .exposure_ks
                .filter(|v| v.is_finite())
                .unwrap_or(def.exposure_ks),
            fwhm_lsf_ev: self
                .fwhm_lsf_ev
                .filter(|v| v.is_finite())
                .unwrap_or(def.fwhm_lsf_ev),
            e_min_kev: self
                .e_min_kev
                .filter(|v| v.is_finite())
                .unwrap_or(def.e_min_kev),
            e_max_kev: self
                .e_max_kev
                .filter(|v| v.is_finite())
                .unwrap_or(def.e_max_kev),
            num_bins: self.num_bins.unwrap_or(def.num_bins),
            seed: self.seed.unwrap_or(def.seed),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct XrismSzHydrostaticApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub kt_kev: Option<f64>,
    #[serde(default)]
    pub sigma_turb_kms: Option<f64>,
    #[serde(default)]
    pub v_bulk_kms: Option<f64>,
    #[serde(default)]
    pub ne0_cm3: Option<f64>,
    #[serde(default)]
    pub rc_kpc: Option<f64>,
    #[serde(default)]
    pub beta: Option<f64>,
    #[serde(default)]
    pub map_size: Option<usize>,
    #[serde(default)]
    pub n_radial_bins: Option<usize>,
    #[serde(default)]
    pub seed: Option<u64>,
}

impl XrismSzHydrostaticApiRequest {
    fn try_into_core(self) -> Result<XrismSzHydrostaticRequest, String> {
        let def = XrismSzHydrostaticRequest::default();
        let preset = match self.preset.as_deref() {
            Some(raw) if !raw.trim().is_empty() => XrismClusterPreset::from_name(raw)
                .ok_or_else(|| format!("Unsupported XRISM cluster preset '{raw}'"))?,
            _ => def.preset,
        };
        Ok(XrismSzHydrostaticRequest {
            preset,
            kt_kev: self.kt_kev.filter(|v| v.is_finite()),
            sigma_turb_kms: self.sigma_turb_kms.filter(|v| v.is_finite()),
            v_bulk_kms: self.v_bulk_kms.filter(|v| v.is_finite()),
            ne0_cm3: self.ne0_cm3.filter(|v| v.is_finite()),
            rc_kpc: self.rc_kpc.filter(|v| v.is_finite()),
            beta: self.beta.filter(|v| v.is_finite()),
            map_size: self.map_size.unwrap_or(def.map_size),
            n_radial_bins: self.n_radial_bins.unwrap_or(def.n_radial_bins),
            seed: self.seed.unwrap_or(def.seed),
        })
    }
}

#[derive(Debug, Deserialize, Default)]
pub struct XrismExportApiRequest {
    /// `"csv"` or `"latex"` (also accepts `"apj_latex"` / `"tex"`).
    #[serde(default)]
    pub format: Option<String>,
    /// `"combined"`, `"spectrum"`, or `"sz_hydrostatic"`.
    #[serde(default)]
    pub scope: Option<String>,
    #[serde(default)]
    pub spectrum: Option<XrismSpectrumApiRequest>,
    #[serde(default)]
    pub sz_hydrostatic: Option<XrismSzHydrostaticApiRequest>,
}

#[derive(Debug, Serialize)]
pub struct XrismExportApiResponse {
    pub format: String,
    pub scope: String,
    pub filename: String,
    pub content: String,
}

/// The cluster temperature, density and velocities come from hot gas near the centre, and the maps from at least 128
/// cells; without them they would be a preset's.
fn with_hot_gas(state: &AppState, wanted: bool) -> Result<Option<Arc<crate::LoadedSnapshot>>, crate::NoData> {
    let active = state.active_if(wanted)?;
    match &active {
        Some(l) if l.snapshot.len() < 128 || !cgs_core::xrism_sz::snapshot_is_cluster(&l.snapshot) => Err(crate::NoData::HotGas),
        _ => Ok(active),
    }
}

fn active_snapshot_if_needed(
    state: &AppState,
    preset: XrismClusterPreset,
) -> Result<Option<Arc<crate::LoadedSnapshot>>, crate::NoData> {
    with_hot_gas(state, preset == XrismClusterPreset::ActiveSnapshot)
}

/// `POST /api/xrism/spectrum`
pub async fn xrism_spectrum_handler(
    State(state): State<AppState>,
    Json(req): Json<XrismSpectrumApiRequest>,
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
    let loaded_opt = match active_snapshot_if_needed(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
        synthesize_xrism_fe_k_spectrum(snap_ref, &core_req)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("XRISM spectrum task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/xrism/sz-hydrostatic`
pub async fn xrism_sz_hydrostatic_handler(
    State(state): State<AppState>,
    Json(req): Json<XrismSzHydrostaticApiRequest>,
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
    let loaded_opt = match active_snapshot_if_needed(&state, core_req.preset) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let snap_ref = loaded_opt.as_ref().map(|l| &l.snapshot);
        compute_xrism_sz_hydrostatic(snap_ref, &core_req)
    })
    .await;

    match res {
        Ok(result) => Json(result).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SZ/Hydrostatic task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/xrism/benchmarks`
pub async fn xrism_benchmarks_handler() -> Response {
    let bundle = get_xrism_sz_benchmarks();
    Json(bundle).into_response()
}

/// `POST /api/xrism/export`
pub async fn xrism_export_handler(
    State(state): State<AppState>,
    Json(req): Json<XrismExportApiRequest>,
) -> Response {
    let fmt_raw = req
        .format
        .as_deref()
        .unwrap_or("csv")
        .trim()
        .to_ascii_lowercase();
    let (is_latex, format_label, ext) = match fmt_raw.as_str() {
        "" | "csv" => (false, "csv", "csv"),
        "latex" | "apj_latex" | "tex" => (true, "latex", "tex"),
        other => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Unsupported XRISM export format '{other}'; expected one of: csv, latex, apj_latex, tex")
                })),
            )
                .into_response();
        }
    };

    let scope_raw = req
        .scope
        .as_deref()
        .unwrap_or("combined")
        .trim()
        .to_ascii_lowercase();
    let (canonical_scope, include_spec, include_sz) = match scope_raw.as_str() {
        "" | "combined" => ("combined", true, true),
        "spectrum" => ("spectrum", true, false),
        "sz_hydrostatic" | "sz" => ("sz_hydrostatic", false, true),
        other => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Unsupported XRISM export scope '{other}'; expected one of: combined, spectrum, sz_hydrostatic, sz")
                })),
            )
                .into_response();
        }
    };

    let spec_req = match req.spectrum.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    let sz_req = match req.sz_hydrostatic.unwrap_or_default().try_into_core() {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let loaded_spec = match with_hot_gas(&state, include_spec && spec_req.preset == XrismClusterPreset::ActiveSnapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let loaded_sz = match with_hot_gas(&state, include_sz && sz_req.preset == XrismClusterPreset::ActiveSnapshot) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let spec_res = if include_spec {
            let snap_ref = loaded_spec.as_ref().map(|l| &l.snapshot);
            Some(synthesize_xrism_fe_k_spectrum(snap_ref, &spec_req))
        } else {
            None
        };
        let sz_res = if include_sz {
            let snap_ref = loaded_sz.as_ref().map(|l| &l.snapshot);
            Some(compute_xrism_sz_hydrostatic(snap_ref, &sz_req))
        } else {
            None
        };
        let content = if is_latex {
            format_xrism_sz_apj_latex(spec_res.as_ref(), sz_res.as_ref())
        } else {
            format_xrism_sz_csv(spec_res.as_ref(), sz_res.as_ref())
        };
        let filename = format!("cgs_xrism_sz_{canonical_scope}.{ext}");
        XrismExportApiResponse {
            format: format_label.to_string(),
            scope: canonical_scope.to_string(),
            filename,
            content,
        }
    })
    .await;

    match res {
        Ok(resp) => Json(resp).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("XRISM export task failed: {e}") })),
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
    async fn test_xrism_sz_all_four_routes_http_200_and_finite() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w51b-xrism-sz-test"),
        );
        let app = build_router(state);

        // 1. POST /api/xrism/spectrum
        let req_spec = Request::builder()
            .method("POST")
            .uri("/api/xrism/spectrum")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"perseus","kt_kev":4.05,"sigma_turb_kms":164.0,"z_fe_solar":0.65,"tau_w":2.2,"exposure_ks":100.0}"#,
            ))
            .unwrap();
        let resp_spec = app.clone().oneshot(req_spec).await.unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let body_spec = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let json_spec: serde_json::Value = serde_json::from_slice(&body_spec).unwrap();
        assert_json_all_finite(&json_spec, "xrism-spectrum");
        assert_eq!(json_spec["lines"].as_array().unwrap().len(), 6);
        assert!(json_spec["fwhm_recovery_error_pct"].as_f64().unwrap() < 2.0);
        assert!(json_spec["p_nt_over_p_tot"].as_f64().unwrap() > 0.02);

        // 2. POST /api/xrism/sz-hydrostatic
        let req_sz = Request::builder()
            .method("POST")
            .uri("/api/xrism/sz-hydrostatic")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"a2029","map_size":48,"n_radial_bins":28}"#,
            ))
            .unwrap();
        let resp_sz = app.clone().oneshot(req_sz).await.unwrap();
        assert_eq!(resp_sz.status(), StatusCode::OK);
        let body_sz = resp_sz.into_body().collect().await.unwrap().to_bytes();
        let json_sz: serde_json::Value = serde_json::from_slice(&body_sz).unwrap();
        assert_json_all_finite(&json_sz, "xrism-sz-hydrostatic");
        assert_eq!(json_sz["compton_y_map"].as_array().unwrap().len(), 48 * 48);
        assert_eq!(json_sz["ksz_dt_uk_map"].as_array().unwrap().len(), 48 * 48);
        assert!(json_sz["y500_mpc2"].as_f64().unwrap() > 0.0);
        assert!(json_sz["one_minus_b_500"].as_f64().unwrap() <= 1.0);

        // 3. GET /api/xrism/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/xrism/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let body_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let json_bm: serde_json::Value = serde_json::from_slice(&body_bm).unwrap();
        assert_json_all_finite(&json_bm, "xrism-benchmarks");
        assert_eq!(json_bm["presets"].as_array().unwrap().len(), 6);
        assert!(json_bm["scaling_points"].as_array().unwrap().len() >= 10);
        assert!(json_bm["references"].as_array().unwrap().len() >= 6);

        // 4. POST /api/xrism/export (CSV & ApJ LaTeX)
        let req_csv = Request::builder()
            .method("POST")
            .uri("/api/xrism/export")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"format":"csv","scope":"combined","spectrum":{"preset":"perseus"},"sz_hydrostatic":{"preset":"perseus","map_size":32}}"#,
            ))
            .unwrap();
        let resp_csv = app.clone().oneshot(req_csv).await.unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let body_csv = resp_csv.into_body().collect().await.unwrap().to_bytes();
        let json_csv: serde_json::Value = serde_json::from_slice(&body_csv).unwrap();
        assert_json_all_finite(&json_csv, "xrism-export-csv");
        assert!(json_csv["content"].as_str().unwrap().contains("energy_rest_kev"));
        assert!(json_csv["content"].as_str().unwrap().contains("one_minus_b"));

        let req_tex = Request::builder()
            .method("POST")
            .uri("/api/xrism/export")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"format":"latex","scope":"combined","spectrum":{"preset":"coma"},"sz_hydrostatic":{"preset":"coma","map_size":32}}"#,
            ))
            .unwrap();
        let resp_tex = app.oneshot(req_tex).await.unwrap();
        assert_eq!(resp_tex.status(), StatusCode::OK);
        let body_tex = resp_tex.into_body().collect().await.unwrap().to_bytes();
        let json_tex: serde_json::Value = serde_json::from_slice(&body_tex).unwrap();
        assert_json_all_finite(&json_tex, "xrism-export-latex");
        assert!(json_tex["content"].as_str().unwrap().contains("\\begin{deluxetable*}"));
    }

    #[tokio::test]
    async fn test_xrism_routes_reject_invalid_preset_format_and_scope_with_400() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r20-xrism-400-test"),
        );
        let app = build_router(state);

        // Invalid preset on /api/xrism/spectrum
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/spectrum")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"unknown_cluster"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Invalid preset on /api/xrism/sz-hydrostatic
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/sz-hydrostatic")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"unknown_cluster"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Invalid export format
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/export")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"format":"pdf","scope":"combined"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::BAD_REQUEST);

        // Invalid export scope including path traversal payloads
        for bad_scope in ["../bad", "../../etc/passwd", "unknown_scope"] {
            let payload = serde_json::json!({ "format": "csv", "scope": bad_scope }).to_string();
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/xrism/export")
                        .header("content-type", "application/json")
                        .body(Body::from(payload))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "Expected 400 Bad Request for scope '{bad_scope}'"
            );
        }

        // Canonical scope alias "sz" returns canonical filename "cgs_xrism_sz_sz_hydrostatic.csv"
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/export")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"format":"csv","scope":"sz","sz_hydrostatic":{"preset":"perseus","map_size":32}}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["scope"], "sz_hydrostatic");
        assert_eq!(json["filename"], "cgs_xrism_sz_sz_hydrostatic.csv");
    }

    #[tokio::test]
    async fn test_xrism_active_snapshot_routes_derive_params_from_loaded_snapshot() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-r20-xrism-active-snap"),
        );
        // Load a synthetic hot-cluster snapshot into AppState
        let mut snap = cgs_core::snapshot::GasSnapshot::load_preset("demo-icm", Some(16)).unwrap();
        snap.meta.name = "SyntheticClusterTest".to_string();
        snap.meta.num_cells = 200;
        snap.meta.box_size_kpc = 2000.0;
        snap.meta.rvir_kpc = 1200.0;
        snap.meta.redshift = 0.04;
        snap.meta.periodic = false;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        snap.x_kpc.clear();
        snap.y_kpc.clear();
        snap.z_kpc.clear();
        snap.vx_kms.clear();
        snap.vy_kms.clear();
        snap.vz_kms.clear();
        snap.nh_cm3.clear();
        snap.temp_k.clear();
        snap.metallicity_zsun.clear();
        snap.hsml_kpc.clear();
        snap.mass_msun.clear();
        snap.x_hi.clear();
        snap.ne_cm3.clear();
        snap.bx_ug.clear();
        snap.by_ug.clear();
        snap.bz_ug.clear();
        snap.sfr_msun_yr.clear();
        snap.dust_msun.clear();
        snap.stars = None;
        snap.black_holes = None;
        snap.element_abundances = None;
        let target_kt_kev = 9.2_f64;
        let target_t_k = (target_kt_kev / cgs_core::xrism_sz::XRISM_KB_KEV_K) as f32;
        for i in 0..200 {
            let fi = i as f64;
            let r = 30.0 + (fi / 200.0) * 700.0;
            let theta = (fi * 2.399963) % (2.0 * std::f64::consts::PI);
            let phi = ((fi * 0.618034) % 1.0) * 2.0 - 1.0;
            let s = (1.0 - phi * phi).max(0.0).sqrt();
            snap.x_kpc.push((r * s * theta.cos()) as f32);
            snap.y_kpc.push((r * s * theta.sin()) as f32);
            snap.z_kpc.push((r * phi) as f32);
            snap.vx_kms.push(0.0);
            snap.vy_kms.push(0.0);
            snap.vz_kms.push(if i % 2 == 0 { 280.0 } else { -120.0 });
            let nh = (0.015 * (1.0 + (r / 120.0).powi(2)).powf(-1.0)) as f32;
            snap.nh_cm3.push(nh);
            snap.temp_k.push(target_t_k);
            snap.metallicity_zsun.push(0.85);
            snap.hsml_kpc.push(40.0);
            snap.mass_msun.push(1.0e9);
            snap.x_hi.push(0.0);
        }
        let index = cgs_core::SpatialIndex::build(&snap);
        {
            let mut guard = state.loaded.write().unwrap();
            *guard = Some(std::sync::Arc::new(crate::LoadedSnapshot {
                snapshot: snap,
                index,
                source: "synthetic".to_string(),
                version: 1,
            }));
        }

        let app = build_router(state);
        let resp_spec = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/spectrum")
                    .header("content-type", "application/json")
                    .body(Body::from(r#"{"preset":"active_snapshot","exposure_ks":100.0}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_spec.status(), StatusCode::OK);
        let body_spec = resp_spec.into_body().collect().await.unwrap().to_bytes();
        let json_spec: serde_json::Value = serde_json::from_slice(&body_spec).unwrap();
        assert!(
            (json_spec["kt_kev"].as_f64().unwrap() - target_kt_kev).abs() < 0.2,
            "Expected snapshot-derived kT ~ {target_kt_kev} keV, got {}",
            json_spec["kt_kev"]
        );
        assert!(
            (json_spec["z_fe_solar"].as_f64().unwrap() - 0.85).abs() < 0.05,
            "Expected snapshot-derived Z_Fe ~ 0.85, got {}",
            json_spec["z_fe_solar"]
        );

        let resp_sz = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xrism/sz-hydrostatic")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        r#"{"preset":"active_snapshot","map_size":40,"n_radial_bins":20}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_sz.status(), StatusCode::OK);
        let body_sz = resp_sz.into_body().collect().await.unwrap().to_bytes();
        let json_sz: serde_json::Value = serde_json::from_slice(&body_sz).unwrap();
        assert_json_all_finite(&json_sz, "xrism-active-snap-sz");
        assert!(json_sz["y500_mpc2"].as_f64().unwrap() > 0.0);
        let note = json_sz["source_note"].as_str().unwrap();
        assert!(note.starts_with("Projected directly from active 3D GasSnapshot; beta-model comparison assumes"), "{note}");
    }
}
