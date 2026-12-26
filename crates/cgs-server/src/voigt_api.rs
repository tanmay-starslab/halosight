//! Axum HTTP handlers for Wave 40B (GitHub Issue #158) — Jdaviz/Specviz-Grade Interactive Voigt Lab:
//! - `POST /api/voigt/fit`: Damped Levenberg-Marquardt single-line or joint-doublet Voigt fitter
//!   with exact Jacobian covariance $1\sigma$ uncertainties, $\chi^2_\nu$, AIC, BIC, and ApJ LaTeX table.
//! - `POST /api/voigt/sensitivity`: analytic Jacobian and Hessians of the fit (`cgs_core::voigt_fit::fit_sensitivity`).
//! - `POST /api/voigt/influence`: predicted response of the fitted components to ray-cell edits (implicit function theorem).
//! - `POST /api/voigt/aod`: Savage & Sembach (1991) Apparent Optical Depth $N_a(v)$ & hidden saturation check.
//! - `POST /api/voigt/parse-spectrum`: 1D FITS / ASCII / CSV / VPFIT / demo spectrum loader +
//!   interactive PCHIP continuum spline normalization.
//! - `GET /api/voigt/line-catalog`: Offline 54-line rest-wavelength atomic catalog + instant Line-ID matcher.

use axum::{
    extract::Query,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::voigt_fit::{
    build_demo_spectrum, compute_aod_profile, decode_base64, fit_voigt_lm_with_max_components,
    fit_influence, fit_sensitivity, identify_lines_at_wavelength, normalize_continuum_nodes, parse_ascii_spectrum,
    parse_observed_spectrum, AodRequest, AtomicLineEntry, ContinuumNode, LineIdMatch,
    InfluenceRequest, VoigtLmRequest, VoigtSensitivityRequest, LINE_ID_CATALOG,
};
use serde::{Deserialize, Serialize};
use std::time::Instant;

/// `POST /api/voigt/fit` — Run damped Levenberg-Marquardt Voigt fitter (single or joint multiplet).
pub async fn voigt_fit_handler(Json(req): Json<VoigtLmRequest>) -> Response {
    voigt_fit_with_max_components(req, None).await
}

/// Shared Voigt fitter handler supporting an explicit `max_components` cap (`1..=12`).
pub async fn voigt_fit_with_max_components(
    req: VoigtLmRequest,
    max_components: Option<usize>,
) -> Response {
    let t0 = Instant::now();
    let res = tokio::task::spawn_blocking(move || {
        fit_voigt_lm_with_max_components(&req, max_components)
    })
    .await;
    match res {
        Ok(Ok(fit)) => {
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            #[derive(Serialize)]
            struct FitEnvelope {
                #[serde(flatten)]
                fit: cgs_core::voigt_fit::VoigtLmResult,
                elapsed_ms: f64,
            }
            Json(FitEnvelope { fit, elapsed_ms }).into_response()
        }
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Voigt LM task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/voigt/sensitivity`: Jacobian `dM/d(v, log N, b)` and Gauss-Newton and full Hessians of the fit.
pub async fn voigt_sensitivity_handler(Json(req): Json<VoigtSensitivityRequest>) -> Response {
    blocking_json("Voigt sensitivity", move || fit_sensitivity(&req)).await
}

/// `POST /api/voigt/influence`: predicted change of the fitted components for edits of ray cells.
pub async fn voigt_influence_handler(Json(req): Json<InfluenceRequest>) -> Response {
    blocking_json("Voigt influence", move || fit_influence(&req)).await
}

async fn blocking_json<T: Serialize + Send + 'static>(
    what: &'static str,
    f: impl FnOnce() -> Result<T, String> + Send + 'static,
) -> Response {
    match tokio::task::spawn_blocking(f).await {
        Ok(Ok(v)) => Json(v).into_response(),
        Ok(Err(msg)) => {
            (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("{what} task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/voigt/aod` — Compute Savage & Sembach (1991) $N_a(v)$ profile & hidden saturation check.
pub async fn voigt_aod_handler(Json(req): Json<AodRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || compute_aod_profile(&req)).await;
    match res {
        Ok(Ok(aod)) => Json(aod).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("AOD task failed: {e}") })),
        )
            .into_response(),
    }
}

/// Request payload for `POST /api/voigt/parse-spectrum`.
#[derive(Debug, Deserialize)]
pub struct ParseSpectrumApiRequest {
    /// Optional built-in demo preset (`"demo_cos_ovi"` or `"demo_hires_mgii"`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Uploaded filename (for provenance metadata).
    #[serde(default)]
    pub filename: Option<String>,
    /// Raw ASCII / CSV / TSV / VPFIT text payload.
    #[serde(default)]
    pub text: Option<String>,
    /// Base64-encoded 1D FITS (or raw binary) payload.
    #[serde(default)]
    pub fits_base64: Option<String>,
    /// Optional rest-frame wavelength $\lambda_0$ [Å] override.
    #[serde(default)]
    pub lambda_rest_a: Option<f64>,
    /// Optional absorber redshift $z$ override.
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Optional continuum spline anchor nodes `[{x, y}, ...]`.
    #[serde(default)]
    pub continuum_nodes: Option<Vec<ContinuumNode>>,
    /// Optional direct array re-normalization mode: supply `vel_kms`, `flux_raw`, `flux_err` + `continuum_nodes`.
    #[serde(default)]
    pub vel_kms: Option<Vec<f64>>,
    #[serde(default)]
    pub flux_raw: Option<Vec<f64>>,
    #[serde(default)]
    pub flux_err: Option<Vec<f64>>,
}

const MAX_SPECTRUM_API_PIXELS: usize = 65_536;
const MAX_CONTINUUM_NODES: usize = 256;

/// `POST /api/voigt/parse-spectrum` — Parse observed 1D spectrum (ASCII/CSV/FITS) or load demo doublet,
/// with optional monotone cubic Hermite (PCHIP) continuum spline normalization.
pub async fn voigt_parse_spectrum_handler(Json(req): Json<ParseSpectrumApiRequest>) -> Response {
    if let Some(ref nodes) = req.continuum_nodes {
        if nodes.len() > MAX_CONTINUUM_NODES {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "continuum_nodes length {} exceeds maximum {MAX_CONTINUUM_NODES}",
                        nodes.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let Some(ref vel) = req.vel_kms {
        if vel.len() > MAX_SPECTRUM_API_PIXELS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "vel_kms length {} exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels",
                        vel.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let Some(ref flux) = req.flux_raw {
        if flux.len() > MAX_SPECTRUM_API_PIXELS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "flux_raw length {} exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels",
                        flux.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let Some(ref err) = req.flux_err {
        if err.len() > MAX_SPECTRUM_API_PIXELS {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "flux_err length {} exceeds maximum {MAX_SPECTRUM_API_PIXELS} pixels",
                        err.len()
                    )
                })),
            )
                .into_response();
        }
    }
    if let (Some(ref vel), Some(ref flux)) = (&req.vel_kms, &req.flux_raw) {
        if vel.len() != flux.len() {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!(
                        "vel_kms length ({}) must equal flux_raw length ({})",
                        vel.len(),
                        flux.len()
                    )
                })),
            )
                .into_response();
        }
        if let Some(ref err) = req.flux_err {
            if err.len() != vel.len() {
                return (
                    StatusCode::BAD_REQUEST,
                    Json(serde_json::json!({
                        "error": format!(
                            "flux_err length ({}) must equal vel_kms length ({})",
                            err.len(),
                            vel.len()
                        )
                    })),
                )
                    .into_response();
            }
        }
    }

    let res = tokio::task::spawn_blocking(move || -> Result<serde_json::Value, String> {
        if let Some(ref preset) = req.preset {
            if !preset.trim().is_empty() {
                let mut demo = build_demo_spectrum(preset)?;
                if let Some(ref nodes) = req.continuum_nodes {
                    if !nodes.is_empty() {
                        let norm = normalize_continuum_nodes(
                            &demo.vel_kms,
                            &demo.flux_raw,
                            &demo.flux_err_raw,
                            nodes,
                        );
                        demo.continuum = norm.continuum;
                        demo.flux_norm = norm.flux_norm;
                        demo.flux_err = norm.err_norm;
                    }
                }
                return serde_json::to_value(demo).map_err(|e| e.to_string());
            }
        }

        if let Some(ref b64) = req.fits_base64 {
            if !b64.trim().is_empty() {
                let bytes = decode_base64(b64)?;
                let parsed = parse_observed_spectrum(
                    &bytes,
                    req.filename.as_deref(),
                    req.lambda_rest_a,
                    req.redshift,
                    req.continuum_nodes.as_deref(),
                )?;
                return serde_json::to_value(parsed).map_err(|e| e.to_string());
            }
        }

        if let Some(ref text) = req.text {
            if !text.trim().is_empty() {
                let parsed = parse_ascii_spectrum(
                    text,
                    req.filename.as_deref(),
                    req.lambda_rest_a,
                    req.redshift,
                    req.continuum_nodes.as_deref(),
                )?;
                return serde_json::to_value(parsed).map_err(|e| e.to_string());
            }
        }

        if let (Some(vel), Some(flux), Some(nodes)) =
            (&req.vel_kms, &req.flux_raw, &req.continuum_nodes)
        {
            let err = req
                .flux_err
                .clone()
                .unwrap_or_else(|| vec![0.03; vel.len().min(flux.len())]);
            let norm = normalize_continuum_nodes(vel, flux, &err, nodes);
            return serde_json::to_value(norm).map_err(|e| e.to_string());
        }

        Err("Provide one of 'preset', 'text', 'fits_base64', or ('vel_kms'+'flux_raw'+'continuum_nodes')".into())
    })
    .await;

    match res {
        Ok(Ok(val)) => Json(val).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Spectrum parse task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct LineCatalogQuery {
    #[serde(default)]
    pub obs_wave_a: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub tol_a: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct LineCatalogResponse {
    pub count: usize,
    pub lines: &'static [AtomicLineEntry],
    #[serde(skip_serializing_if = "Option::is_none")]
    pub matches: Option<Vec<LineIdMatch>>,
}

/// `GET /api/voigt/line-catalog` — Return the 54-line offline rest-wavelength atomic line-ID catalog,
/// plus optional instant wavelength/redshift matches when `obs_wave_a` is supplied.
pub async fn voigt_line_catalog_handler(Query(q): Query<LineCatalogQuery>) -> Response {
    if let Some(obs_w) = q.obs_wave_a {
        if !obs_w.is_finite() || obs_w <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Query parameter 'obs_wave_a' must be a finite positive wavelength in Angstroms, got {obs_w}")
                })),
            )
                .into_response();
        }
    }
    if let Some(z) = q.z {
        if !z.is_finite() || z <= -1.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Query parameter 'z' must be a finite number > -1.0, got {z}")
                })),
            )
                .into_response();
        }
    }
    if let Some(tol) = q.tol_a {
        if !tol.is_finite() || tol < 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("Query parameter 'tol_a' must be a finite non-negative number, got {tol}")
                })),
            )
                .into_response();
        }
    }
    let matches = q.obs_wave_a.map(|obs_w| {
        let z = q.z.unwrap_or(0.0);
        let tol = q.tol_a.unwrap_or(10.0);
        identify_lines_at_wavelength(obs_w, z, tol)
    });
    Json(LineCatalogResponse {
        count: LINE_ID_CATALOG.len(),
        lines: LINE_ID_CATALOG,
        matches,
    })
    .into_response()
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w40b-test"));
        build_router(state)
    }

    #[tokio::test]
    async fn test_api_voigt_catalog_parse_fit_and_aod_roundtrip() {
        let app = test_router();

        // 1. GET /api/voigt/line-catalog with wavelength match
        let resp_cat = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/voigt/line-catalog?obs_wave_a=1253.27&z=0.2145&tol_a=5.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cat.status(), StatusCode::OK);
        let j_cat: serde_json::Value =
            serde_json::from_slice(&resp_cat.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(j_cat["count"].as_u64().unwrap() >= 45);
        assert_eq!(j_cat["matches"][0]["line"]["id"], "OVI_1032");

        // 2. POST /api/voigt/parse-spectrum (HST/COS O VI demo doublet)
        let resp_demo = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/parse-spectrum")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"demo_cos_ovi"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_demo.status(), StatusCode::OK);
        let demo: serde_json::Value =
            serde_json::from_slice(&resp_demo.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(demo["line_id"], "OVI_1032");
        assert_eq!(demo["doublet_partner"]["line_id"], "OVI_1038");

        // 3. POST /api/voigt/fit (Joint O VI 1032 + 1038 LM fit)
        let fit_req = serde_json::json!({
            "resolving_power": 18000.0,
            "object_name": demo["object_name"],
            "initial_components": demo["initial_components"],
            "transitions": [
                {
                    "line_id": demo["line_id"],
                    "vel_kms": demo["vel_kms"],
                    "flux": demo["flux_norm"],
                    "flux_err": demo["flux_err"]
                },
                {
                    "line_id": demo["doublet_partner"]["line_id"],
                    "vel_kms": demo["doublet_partner"]["vel_kms"],
                    "flux": demo["doublet_partner"]["flux_norm"],
                    "flux_err": demo["doublet_partner"]["flux_err"]
                }
            ]
        });
        let resp_fit = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/fit")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(fit_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_fit.status(), StatusCode::OK);
        let j_fit: serde_json::Value =
            serde_json::from_slice(&resp_fit.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(j_fit["converged"].as_bool().unwrap());
        let chi2_red = j_fit["chi2_red"].as_f64().unwrap();
        assert!(
            (0.6..=1.5).contains(&chi2_red),
            "expected chi2_red in [0.6, 1.5], got {chi2_red}"
        );
        assert!(j_fit["aic"].as_f64().unwrap().is_finite());
        assert!(j_fit["bic"].as_f64().unwrap().is_finite());
        assert_eq!(j_fit["components"].as_array().unwrap().len(), 2);
        assert!(j_fit["components"][0]["log_n_err_dex"].as_f64().unwrap() > 0.0);
        assert!(j_fit["apj_latex"].as_str().unwrap().contains("\\begin{deluxetable}"));

        // 4. POST /api/voigt/aod (Savage & Sembach 1991 doublet hidden saturation check)
        let aod_req = serde_json::json!({
            "strong": {
                "line_id": demo["line_id"],
                "vel_kms": demo["vel_kms"],
                "flux": demo["flux_norm"],
                "flux_err": demo["flux_err"]
            },
            "weak": {
                "line_id": demo["doublet_partner"]["line_id"],
                "vel_kms": demo["doublet_partner"]["vel_kms"],
                "flux": demo["doublet_partner"]["flux_norm"],
                "flux_err": demo["doublet_partner"]["flux_err"]
            },
            "v_min_kms": -120.0,
            "v_max_kms": 120.0
        });
        let resp_aod = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/aod")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(aod_req.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_aod.status(), StatusCode::OK);
        let j_aod: serde_json::Value =
            serde_json::from_slice(&resp_aod.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert!(j_aod["strong"]["log10_n_a"].as_f64().unwrap() > 14.0);
        assert!(j_aod["weak"]["log10_n_a"].as_f64().unwrap() > j_aod["strong"]["log10_n_a"].as_f64().unwrap());
    }

    #[tokio::test]
    async fn test_api_voigt_parse_spectrum_bounds_and_length_checks() {
        let app = test_router();

        // 1. continuum_nodes > 256 rejected with 400
        let too_many_nodes: Vec<serde_json::Value> = (0..257)
            .map(|i| serde_json::json!({ "x": i as f64, "y": 1.0 }))
            .collect();
        let resp_nodes = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/parse-spectrum")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "preset": "demo_cos_ovi",
                            "continuum_nodes": too_many_nodes
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_nodes.status(), StatusCode::BAD_REQUEST);

        // 2. Mismatched vel_kms and flux_raw lengths rejected with 400
        let resp_mismatch = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/parse-spectrum")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": [-10.0, 0.0, 10.0],
                            "flux_raw": [1.0, 0.8],
                            "continuum_nodes": [{ "x": -10.0, "y": 1.0 }, { "x": 10.0, "y": 1.0 }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_mismatch.status(), StatusCode::BAD_REQUEST);

        // 3. Mismatched flux_err length rejected with 400
        let resp_err_mismatch = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/parse-spectrum")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        serde_json::json!({
                            "vel_kms": [-10.0, 0.0, 10.0],
                            "flux_raw": [1.0, 0.8, 1.0],
                            "flux_err": [0.05],
                            "continuum_nodes": [{ "x": -10.0, "y": 1.0 }, { "x": 10.0, "y": 1.0 }]
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_err_mismatch.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_voigt_sensitivity_returns_jacobian_and_hessian() {
        let app = test_router();
        let vel: Vec<f64> = (0..201).map(|i| -200.0 + 2.0 * i as f64).collect();
        let flux: Vec<f64> = vel
            .iter()
            .map(|v| 1.0 - 0.6 * (-((v - 10.0) / 18.0_f64).powi(2)).exp())
            .collect();
        let body = serde_json::json!({
            "fit": {
                "resolving_power": 20000.0,
                "initial_components": [{"v_center_kms": 10.0, "log10_n_cm2": 14.2, "b_kms": 20.0}],
                "transitions": [{
                    "line_id": "OVI_1032", "vel_kms": vel, "flux": flux,
                    "flux_err": vec![0.03; 201]
                }]
            }
        });
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/voigt/sensitivity")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j["n_params"], 3);
        assert_eq!(j["jacobian"].as_array().unwrap().len(), 3 * j["n_data"].as_u64().unwrap() as usize);
        assert_eq!(j["hessian"].as_array().unwrap().len(), 9);
    }
}
