//! Axum HTTP handlers for Wave 49A (GitHub Issue #193) — Cosmic Ray Transport &
//! Non-Thermal Feedback Studio:
//! - `POST /api/cr/transport` — Spherical radial CR transport solver (Diffusion, Alfvén Streaming,
//!   Combined Advection + Diffusion + Streaming), $P_{\rm CR}/P_{\rm th}$, $c_{s,\rm eff}$,
//!   CR-modified $t_{\rm cool}/t_{\rm ff}$, CGM ion phase shifts, and $E^2 dN/dE$ spectrum.
//! - `POST /api/cr/gamma-calorimetry` — Hadronic $\gamma$-ray ($0.1\text{--}100\,{\rm GeV}$)
//!   & synchrotron–IC calorimetry vs. *Fermi*-LAT SF galaxy catalog & CTA sensitivity curve.
//! - `GET /api/cr/benchmarks` — Built-in presets, *Fermi*-LAT 10-galaxy benchmark catalog,
//!   and CTA sensitivity locus.
//! - `POST /api/cr/export` — Publication CSV or ApJ LaTeX `deluxetable*` export.

use crate::AppState;
use axum::{
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::cosmic_rays::{
    analyze_cosmic_rays, builtin_cr_benchmarks, compute_gamma_calorimetry,
    format_cosmic_rays_apj_latex, format_cosmic_rays_csv, CosmicRayTransportRequest,
    CosmicRayTransportResult, GammaCalorimetryRequest,
};
use serde::Deserialize;

fn asks_active(req: &CosmicRayTransportRequest) -> bool {
    req.preset.as_deref().is_some_and(|p| p.trim().eq_ignore_ascii_case("active"))
}

/// A name that is no halo is an error, not the default halo.
fn check_preset(req: &CosmicRayTransportRequest) -> Result<(), &'static str> {
    match req.preset.as_deref().map(str::trim) {
        Some(p) if !asks_active(req) && !p.is_empty() && cgs_core::cosmic_rays::CrHaloPresetId::from_name(p).is_none() => {
            Err("Unknown halo. Use active, fire2_m12i, m82_starburst, dwarf_m11 or thermal_control")
        }
        _ => Ok(()),
    }
}

/// The opened snapshot when the request asks for it, with the field and the rate that the request does not give itself.
fn active_background(
    state: &AppState,
    req: Option<&CosmicRayTransportRequest>,
) -> Result<Option<std::sync::Arc<crate::LoadedSnapshot>>, Box<Response>> {
    let refuse = |e: crate::NoData| Box::new(e.into_response());
    let Some(req) = req.filter(|r| asks_active(r)) else {
        return Ok(None);
    };
    let l = state.active_snapshot().map_err(refuse)?;
    if req.b0_ug.is_none() {
        crate::api_helpers::need_bfield(&l.snapshot).map_err(refuse)?;
    }
    if req.sfr_msun_yr.is_none() {
        crate::api_helpers::need_sfr(&l.snapshot).map_err(refuse)?;
    }
    if let Some((lo, hi)) = cgs_core::cosmic_rays::radii_without_gas(&l.snapshot, req) {
        let msg = format!("The open snapshot has no gas between {lo} and {hi} kpc from its centre. Set r_min_kpc and r_max_kpc to its size, or choose a model halo");
        return Err(Box::new(crate::api_helpers::bad_request(msg)));
    }
    Ok(Some(l))
}

/// `POST /api/cr/transport`
pub async fn cr_transport_handler(
    State(state): State<AppState>,
    Json(req): Json<CosmicRayTransportRequest>,
) -> Response {
    if let Err(msg) = check_preset(&req) {
        return crate::api_helpers::bad_request(msg);
    }
    let loaded_opt = match active_background(&state, Some(&req)) {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    let res = tokio::task::spawn_blocking(move || {
        let active_ref = loaded_opt
            .as_ref()
            .map(|l| (&l.snapshot, l.source.as_str()));
        analyze_cosmic_rays(&req, active_ref)
    })
    .await;

    match res {
        Ok(out) => (StatusCode::OK, Json(out)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CR transport task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/cr/gamma-calorimetry`
pub async fn cr_gamma_calorimetry_handler(Json(req): Json<GammaCalorimetryRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || compute_gamma_calorimetry(&req, None)).await;
    match res {
        Ok(out) => (StatusCode::OK, Json(out)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CR calorimetry task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/cr/benchmarks`
pub async fn cr_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(builtin_cr_benchmarks).await;
    match res {
        Ok(bundle) => (StatusCode::OK, Json(bundle)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CR benchmarks task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct CrExportRequest {
    #[serde(default = "default_export_format")]
    pub format: String,
    #[serde(default)]
    pub result: Option<CosmicRayTransportResult>,
    #[serde(default)]
    pub request: Option<CosmicRayTransportRequest>,
}

fn default_export_format() -> String {
    "latex".to_string()
}

/// `POST /api/cr/export`
pub async fn cr_export_handler(
    State(state): State<AppState>,
    Json(req): Json<CrExportRequest>,
) -> Response {
    let format = req.format.trim().to_ascii_lowercase();
    if let Some(Err(msg)) = req.request.as_ref().map(check_preset) {
        return crate::api_helpers::bad_request(msg);
    }
    let wanted = req.request.as_ref().filter(|_| req.result.is_none());
    let loaded_opt = match active_background(&state, wanted) {
        Ok(l) => l,
        Err(resp) => return *resp,
    };

    let res = tokio::task::spawn_blocking(
        move || -> Result<(String, &'static str, &'static str), String> {
            let computed = match (req.result, req.request) {
                (Some(r), _) => r,
                (None, Some(tr)) => {
                    let active_ref = loaded_opt
                        .as_ref()
                        .map(|l| (&l.snapshot, l.source.as_str()));
                    analyze_cosmic_rays(&tr, active_ref)
                }
                (None, None) => {
                    analyze_cosmic_rays(&CosmicRayTransportRequest::default(), None)
                }
            };
            match format.as_str() {
                "csv" => Ok((
                    format_cosmic_rays_csv(&computed),
                    "text/csv; charset=utf-8",
                    "cgs_cosmic_rays_profile.csv",
                )),
                "latex" | "tex" | "apj" => Ok((
                    format_cosmic_rays_apj_latex(&computed),
                    "text/plain; charset=utf-8",
                    "cgs_cosmic_rays_table.tex",
                )),
                other => Err(format!(
                    "Unsupported export format '{other}' (expected 'csv' or 'latex')"
                )),
            }
        },
    )
    .await;

    match res {
        Ok(Ok((body, content_type, filename))) => {
            let mut resp = (StatusCode::OK, body).into_response();
            let headers = resp.headers_mut();
            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
            if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, cd);
            }
            resp
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("CR export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{header, Request, StatusCode},
    };
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w49a-test"));
        build_router(state)
    }

    #[tokio::test]
    async fn test_all_four_cosmic_ray_routes_return_200_and_finite_science() {
        let app = test_router();

        // 1. GET /api/cr/benchmarks
        let resp_bench = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/cr/benchmarks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_bench.status(), StatusCode::OK);
        let j_bench: serde_json::Value = serde_json::from_slice(
            &resp_bench.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(j_bench["presets"].as_array().unwrap().len(), 4);
        assert_eq!(j_bench["fermi_galaxies"].as_array().unwrap().len(), 10);
        assert!(!j_bench["sfr_locus"].as_array().unwrap().is_empty());

        // 2. POST /api/cr/transport
        let transport_payload = serde_json::json!({
            "preset": "fire2_m12i",
            "transport_mode": "combined",
            "log10_kappa_par": 29.5,
            "epsilon_cr": 0.10,
            "sfr_msun_yr": 2.5
        });
        let resp_tr = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cr/transport")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(transport_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tr.status(), StatusCode::OK);
        let j_tr: serde_json::Value =
            serde_json::from_slice(&resp_tr.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(j_tr["shells"].as_array().unwrap().len(), 64);
        assert_eq!(j_tr["ion_summaries"].as_array().unwrap().len(), 3);
        assert_eq!(j_tr["spectrum"].as_array().unwrap().len(), 48);
        assert!(j_tr["summary"]["peak_pcr_over_pth"].as_f64().unwrap().is_finite());
        assert!(j_tr["summary"]["peak_pcr_over_pth"].as_f64().unwrap() > 0.1);
        assert!(j_tr["summary"]["cs_boost_at_50kpc"].as_f64().unwrap() > 1.0);

        // 3. POST /api/cr/gamma-calorimetry
        let cal_payload = serde_json::json!({
            "preset": "m82_starburst",
            "sfr_msun_yr": 10.0,
            "sigma_gas_msun_pc2": 650.0,
            "log10_kappa_par": 28.5,
            "epsilon_cr": 0.10
        });
        let resp_cal = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cr/gamma-calorimetry")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(cal_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cal.status(), StatusCode::OK);
        let j_cal: serde_json::Value =
            serde_json::from_slice(&resp_cal.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        let f_cal = j_cal["f_cal"].as_f64().unwrap();
        assert!(f_cal.is_finite() && f_cal > 0.0 && f_cal <= 1.0);
        assert!(j_cal["l_gamma_erg_s"].as_f64().unwrap() > 1.0e39);

        // 4. POST /api/cr/export (CSV & LaTeX)
        let exp_csv_payload = serde_json::json!({
            "format": "csv",
            "result": j_tr
        });
        let resp_csv = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cr/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(exp_csv_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_csv.status(), StatusCode::OK);
        let csv_body = String::from_utf8(
            resp_csv.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(csv_body.contains("r_kpc,r_over_rvir,nh_cm3"));

        let exp_tex_payload = serde_json::json!({
            "format": "latex",
            "result": j_tr
        });
        let resp_tex = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cr/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(exp_tex_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_tex.status(), StatusCode::OK);
        let tex_body = String::from_utf8(
            resp_tex.into_body().collect().await.unwrap().to_bytes().to_vec(),
        )
        .unwrap();
        assert!(tex_body.contains("\\begin{deluxetable*}"));
    }
}
