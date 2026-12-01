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

fn active_snapshot_if_needed(
    state: &AppState,
    preset: XrismClusterPreset,
) -> Option<Arc<crate::LoadedSnapshot>> {
    if preset == XrismClusterPreset::ActiveSnapshot {
        state
            .loaded
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(Arc::clone))
    } else {
        None
    }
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
    let loaded_opt = active_snapshot_if_needed(&state, core_req.preset);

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
    let loaded_opt = active_snapshot_if_needed(&state, core_req.preset);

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
    let include_spec = scope_key != "sz_hydrostatic" && scope_key != "sz";
    let include_sz = scope_key != "spectrum";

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

    let loaded_spec = if include_spec {
        active_snapshot_if_needed(&state, spec_req.preset)
    } else {
        None
    };
    let loaded_sz = if include_sz {
        active_snapshot_if_needed(&state, sz_req.preset)
    } else {
        None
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
        let ext = if is_latex { "tex" } else { "csv" };
        let filename = format!("cgs_xrism_sz_{scope_key}.{ext}");
        XrismExportApiResponse {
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
}
