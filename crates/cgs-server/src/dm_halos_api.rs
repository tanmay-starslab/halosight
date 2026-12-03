//! Axum HTTP handlers for Wave 45A (Issue #182 — Dark Matter Halo Mass-Model Lab):
//! - `POST /api/dm-halos/analyze` — Unified quadratic rotation-curve decomposition, Rayon-parallel
//!   4-model profile fitter (NFW / Einasto / Read+16 Core-NFW / Burkert), SPARC RAR, inner slope
//!   $\alpha_{\rm in}$, $c_{200c}\text{--}M_{200c}$, CSV & ApJ LaTeX exports.
//! - `POST /api/dm/decompose` — Fast mass-model decomposition for given $(\Upsilon_{\rm disk}, \Upsilon_{\rm bulge})$.
//! - `POST /api/dm/fit-profiles` — Simultaneous 4-model fitter endpoint (alias to full analysis).
//! - `POST /api/dm/rar` — Radial Acceleration Relation ($g_{\rm obs}$ vs $g_{\rm bar}$) & McGaugh+16 residuals.
//! - `GET /api/dm/sparc-benchmarks` — Built-in SPARC templates, SPARC RAR binned locus,
//!   Di Cintio+14 inner slope curve, and Dutton & Macciò (2014) $c_{200c}\text{--}M_{200c}$ band.

use crate::AppState;
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::dm_halos::{
    analyze_dm_halos, compute_rar, decompose_rotation_curve, extract_rotation_curve_from_snapshot,
    find_dm_template, format_dm_halos_apj_latex, format_dm_halos_csv, parse_sparc_table,
    sparc_benchmarks_bundle, DecomposedCurvePoint, DmHaloAnalysisRequest, DmHaloAnalysisResult,
    RarResult, RotationCurvePoint, DEFAULT_UPSILON_BULGE, DEFAULT_UPSILON_DISK,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Debug, Deserialize, Default)]
pub struct DmHaloApiRequest {
    /// Preset or source identifier: `"active"`, `"tng50_mw_nfw"`, `"fire2_cored_dwarf"`,
    /// `"sparc_hsb_spiral"`, `"sparc_ddo154"`, `"sparc_ngc3198"`, `"sparc_ngc2403"`,
    /// `"sparc_ugc128"`, `"sparc_ngc6503"`, or `"uploaded"`.
    #[serde(default)]
    pub source: Option<String>,
    /// Optional display name for uploaded rotation curves.
    #[serde(default)]
    pub name: Option<String>,
    /// Stellar disk mass-to-light ratio $\Upsilon_{\rm disk}$ [$M_\odot/L_\odot$] (default 0.50).
    #[serde(default)]
    pub upsilon_disk: Option<f64>,
    /// Stellar bulge mass-to-light ratio $\Upsilon_{\rm bulge}$ [$M_\odot/L_\odot$] (default 0.70).
    #[serde(default)]
    pub upsilon_bulge: Option<f64>,
    /// Optional redshift override.
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Optional stellar effective radius $R_e$ [kpc].
    #[serde(default)]
    pub r_eff_kpc: Option<f64>,
    /// Optional stellar mass $M_\star$ [$M_\odot$].
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    /// Optional uploaded SPARC `_rotmod.dat` or CSV table text.
    #[serde(default)]
    pub sparc_table_text: Option<String>,
    /// Optional direct JSON rotation curve points.
    #[serde(default)]
    pub points: Option<Vec<RotationCurvePoint>>,
}

#[derive(Debug, Deserialize, Default)]
pub struct SparcBenchmarksQuery {
    #[serde(default)]
    pub redshift: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct DmHaloApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub analysis: DmHaloAnalysisResult,
    pub csv: String,
    pub apj_latex: String,
}

#[derive(Debug, Serialize)]
pub struct DmDecomposeApiResponse {
    pub source: String,
    pub galaxy_name: String,
    pub upsilon_disk: f64,
    pub upsilon_bulge: f64,
    pub r_eff_kpc: f64,
    pub decomposed: Vec<DecomposedCurvePoint>,
}

#[derive(Debug, Serialize)]
pub struct DmRarApiResponse {
    pub source: String,
    pub galaxy_name: String,
    pub upsilon_disk: f64,
    pub upsilon_bulge: f64,
    #[serde(flatten)]
    pub rar: RarResult,
}

/// Upper bound on rotation-curve points accepted per request to prevent nonlinear fitter CPU DoS.
pub const MAX_ROTATION_CURVE_POINTS: usize = 2_048;

fn validate_rotation_curve_points(pts: &[RotationCurvePoint]) -> Result<(), String> {
    if pts.len() > MAX_ROTATION_CURVE_POINTS {
        return Err(format!(
            "Too many rotation curve points: {} (maximum {MAX_ROTATION_CURVE_POINTS})",
            pts.len()
        ));
    }
    for (idx, p) in pts.iter().enumerate() {
        if !p.r_kpc.is_finite() || p.r_kpc <= 0.0 {
            return Err(format!(
                "Rotation curve point[{idx}].r_kpc must be finite and > 0, got {}",
                p.r_kpc
            ));
        }
        if !p.v_obs_kms.is_finite()
            || !p.v_err_kms.is_finite()
            || p.v_err_kms < 0.0
            || !p.v_gas_kms.is_finite()
            || !p.v_disk_kms.is_finite()
            || !p.v_bulge_kms.is_finite()
        {
            return Err(format!(
                "Rotation curve point[{idx}] contains non-finite velocity or negative v_err_kms"
            ));
        }
    }
    Ok(())
}

fn resolve_dm_request(
    state: &AppState,
    req: &DmHaloApiRequest,
) -> Result<DmHaloAnalysisRequest, String> {
    if let Some(v) = req.upsilon_disk {
        if !v.is_finite() || v <= 0.0 {
            return Err(format!(
                "upsilon_disk must be a finite positive number, got {v}"
            ));
        }
    }
    if let Some(v) = req.upsilon_bulge {
        if !v.is_finite() || v <= 0.0 {
            return Err(format!(
                "upsilon_bulge must be a finite positive number, got {v}"
            ));
        }
    }
    if let Some(z) = req.redshift {
        if !z.is_finite() || z < 0.0 {
            return Err(format!(
                "redshift must be a finite non-negative number, got {z}"
            ));
        }
    }
    if let Some(r_eff) = req.r_eff_kpc {
        if !r_eff.is_finite() || r_eff <= 0.0 {
            return Err(format!(
                "r_eff_kpc must be a finite positive number, got {r_eff}"
            ));
        }
    }
    if let Some(m_star) = req.m_star_msun {
        if !m_star.is_finite() || m_star <= 0.0 {
            return Err(format!(
                "m_star_msun must be a finite positive number, got {m_star}"
            ));
        }
    }

    let ud = req.upsilon_disk.unwrap_or(DEFAULT_UPSILON_DISK).clamp(0.05, 5.0);
    let ub = req.upsilon_bulge.unwrap_or(DEFAULT_UPSILON_BULGE).clamp(0.05, 5.0);

    // 1. Uploaded SPARC .dat/CSV table text takes priority if supplied
    if let Some(raw_text) = req.sparc_table_text.as_deref() {
        if !raw_text.trim().is_empty() {
            let pts = parse_sparc_table(raw_text)?;
            validate_rotation_curve_points(&pts)?;
            let r_max = pts.last().map_or(10.0, |p| p.r_kpc);
            return Ok(DmHaloAnalysisRequest {
                source_id: "uploaded".into(),
                name: req
                    .name
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Uploaded SPARC Galaxy".into()),
                redshift: req.redshift.unwrap_or(0.0).clamp(0.0, 6.0),
                upsilon_disk: ud,
                upsilon_bulge: ub,
                r_eff_kpc: req.r_eff_kpc.unwrap_or((0.22 * r_max).clamp(0.6, 12.0)),
                m_star_msun: req.m_star_msun,
                points: pts,
            });
        }
    }

    // 2. Explicit JSON points array
    if let Some(pts) = &req.points {
        validate_rotation_curve_points(pts)?;
        if pts.len() >= 5 {
            let r_max = pts.iter().map(|p| p.r_kpc).fold(10.0_f64, f64::max);
            return Ok(DmHaloAnalysisRequest {
                source_id: req.source.clone().unwrap_or_else(|| "custom".into()),
                name: req
                    .name
                    .clone()
                    .filter(|s| !s.trim().is_empty())
                    .unwrap_or_else(|| "Custom Rotation Curve".into()),
                redshift: req.redshift.unwrap_or(0.0).clamp(0.0, 6.0),
                upsilon_disk: ud,
                upsilon_bulge: ub,
                r_eff_kpc: req.r_eff_kpc.unwrap_or((0.22 * r_max).clamp(0.6, 12.0)),
                m_star_msun: req.m_star_msun,
                points: pts.clone(),
            });
        }
    }

    let key = req
        .source
        .as_deref()
        .map(|s| s.trim().to_ascii_lowercase().replace('-', "_"))
        .unwrap_or_else(|| "tng50_mw_nfw".into());

    // 3. Active loaded simulation snapshot
    if key == "active" || key == "active_snapshot" {
        let maybe_loaded = state
            .loaded
            .read()
            .ok()
            .and_then(|g| g.as_ref().map(Arc::clone));
        if let Some(loaded) = maybe_loaded {
            let (pts, r_eff, m_star, _) = extract_rotation_curve_from_snapshot(&loaded.snapshot, 24);
            return Ok(DmHaloAnalysisRequest {
                source_id: "active".into(),
                name: format!("Active: {}", loaded.snapshot.meta.name),
                redshift: req
                    .redshift
                    .unwrap_or(loaded.snapshot.meta.redshift)
                    .clamp(0.0, 6.0),
                upsilon_disk: ud,
                upsilon_bulge: ub,
                r_eff_kpc: req.r_eff_kpc.unwrap_or(r_eff),
                m_star_msun: req.m_star_msun.or(Some(m_star)),
                points: pts,
            });
        }
        // Fall back gracefully to TNG50 MW preset if no snapshot is loaded
        let tmpl = find_dm_template("tng50_mw_nfw")
            .ok_or_else(|| "Built-in DM halo fallback template 'tng50_mw_nfw' unavailable".to_string())?;
        return Ok(DmHaloAnalysisRequest {
            source_id: "tng50_mw_nfw".into(),
            name: format!("{} (fallback)", tmpl.name),
            redshift: req.redshift.unwrap_or(tmpl.redshift).clamp(0.0, 6.0),
            upsilon_disk: ud,
            upsilon_bulge: ub,
            r_eff_kpc: req.r_eff_kpc.unwrap_or(tmpl.r_eff_kpc),
            m_star_msun: req.m_star_msun.or(Some(tmpl.m_star_msun)),
            points: tmpl.points,
        });
    }

    // 4. Built-in presets & SPARC templates
    let tmpl = find_dm_template(&key)
        .or_else(|| find_dm_template("tng50_mw_nfw"))
        .ok_or_else(|| format!("Unknown DM halo source preset '{key}'"))?;

    Ok(DmHaloAnalysisRequest {
        source_id: tmpl.id,
        name: tmpl.name,
        redshift: req.redshift.unwrap_or(tmpl.redshift).clamp(0.0, 6.0),
        upsilon_disk: ud,
        upsilon_bulge: ub,
        r_eff_kpc: req.r_eff_kpc.unwrap_or(tmpl.r_eff_kpc),
        m_star_msun: req.m_star_msun.or(Some(tmpl.m_star_msun)),
        points: tmpl.points,
    })
}

/// `POST /api/dm-halos/analyze` (and `POST /api/dm/fit-profiles`) — Full 4-model Rayon fitter + RAR + exports.
pub async fn dm_halos_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<DmHaloApiRequest>,
) -> Response {
    let core_req = match resolve_dm_request(&state, &req) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let analysis = analyze_dm_halos(&core_req)?;
        let csv = format_dm_halos_csv(&analysis);
        let apj_latex = format_dm_halos_apj_latex(&analysis);
        Ok::<_, String>((analysis, csv, apj_latex))
    })
    .await;

    match res {
        Ok(Ok((analysis, csv, apj_latex))) => {
            let source = analysis.source_id.clone();
            Json(DmHaloApiResponse {
                source,
                analysis,
                csv,
                apj_latex,
            })
            .into_response()
        }
        Ok(Err(msg)) => {
            (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("DM halo analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/dm/decompose` — Quadratic baryonic/DM rotation-curve decomposition.
pub async fn dm_decompose_handler(
    State(state): State<AppState>,
    Json(req): Json<DmHaloApiRequest>,
) -> Response {
    let core_req = match resolve_dm_request(&state, &req) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let decomposed =
            decompose_rotation_curve(&core_req.points, core_req.upsilon_disk, core_req.upsilon_bulge);
        DmDecomposeApiResponse {
            source: core_req.source_id,
            galaxy_name: core_req.name,
            upsilon_disk: core_req.upsilon_disk,
            upsilon_bulge: core_req.upsilon_bulge,
            r_eff_kpc: core_req.r_eff_kpc,
            decomposed,
        }
    })
    .await;

    match res {
        Ok(payload) => Json(payload).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("DM decomposition task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/dm/rar` — Radial Acceleration Relation ($g_{\rm obs}$ vs $g_{\rm bar}$).
pub async fn dm_rar_handler(
    State(state): State<AppState>,
    Json(req): Json<DmHaloApiRequest>,
) -> Response {
    let core_req = match resolve_dm_request(&state, &req) {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(serde_json::json!({ "error": msg })))
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || {
        let decomposed =
            decompose_rotation_curve(&core_req.points, core_req.upsilon_disk, core_req.upsilon_bulge);
        let rar = compute_rar(&decomposed);
        DmRarApiResponse {
            source: core_req.source_id,
            galaxy_name: core_req.name,
            upsilon_disk: core_req.upsilon_disk,
            upsilon_bulge: core_req.upsilon_bulge,
            rar,
        }
    })
    .await;

    match res {
        Ok(payload) => Json(payload).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("DM RAR task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/dm/sparc-benchmarks` — SPARC templates, RAR locus, Di Cintio+14 & Dutton & Macciò (2014).
pub async fn dm_sparc_benchmarks_handler(Query(q): Query<SparcBenchmarksQuery>) -> Response {
    let raw_z = q.redshift.unwrap_or(0.0);
    if !raw_z.is_finite() || raw_z < 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'redshift' must be a finite non-negative number, got {raw_z}")
            })),
        )
            .into_response();
    }
    let z = raw_z.clamp(0.0, 6.0);
    Json(sparc_benchmarks_bundle(z)).into_response()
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

    #[tokio::test]
    async fn test_dm_halos_http_endpoints() {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w45a-test"));
        let app = build_router(state);

        // 1. Unified POST /api/dm-halos/analyze on FIRE-2 Cored Dwarf
        let req = Request::builder()
            .method("POST")
            .uri("/api/dm-halos/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"source":"fire2_cored_dwarf","upsilon_disk":0.5,"upsilon_bulge":0.7}"#,
            ))
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&body).unwrap();
        assert_eq!(json["source"], "fire2_cored_dwarf");
        assert_eq!(json["models"].as_array().unwrap().len(), 4);
        assert!(json["best_delta_bic_vs_nfw"].as_f64().unwrap() < -10.0);
        assert!(json["csv"].as_str().unwrap().contains("SECTION: model_comparison"));
        assert!(json["apj_latex"].as_str().unwrap().contains("deluxetable"));

        // 2. POST /api/dm/decompose
        let req_dec = Request::builder()
            .method("POST")
            .uri("/api/dm/decompose")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"source":"tng50_mw_nfw","upsilon_disk":0.6,"upsilon_bulge":0.8}"#,
            ))
            .unwrap();
        let resp_dec = app.clone().oneshot(req_dec).await.unwrap();
        assert_eq!(resp_dec.status(), StatusCode::OK);
        let dec_json: serde_json::Value =
            serde_json::from_slice(&resp_dec.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(dec_json["decomposed"].as_array().unwrap().len() >= 20);

        // 3. POST /api/dm/rar
        let req_rar = Request::builder()
            .method("POST")
            .uri("/api/dm/rar")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"source":"sparc_ngc3198"}"#))
            .unwrap();
        let resp_rar = app.clone().oneshot(req_rar).await.unwrap();
        assert_eq!(resp_rar.status(), StatusCode::OK);
        let rar_json: serde_json::Value =
            serde_json::from_slice(&resp_rar.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(rar_json["points"].as_array().unwrap().len() >= 10);
        assert!(rar_json["rms_residual_dex"].as_f64().unwrap().is_finite());

        // 4. GET /api/dm/sparc-benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/dm/sparc-benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bm_json: serde_json::Value =
            serde_json::from_slice(&resp_bm.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(bm_json["templates"].as_array().unwrap().len() >= 8);
    }

    #[tokio::test]
    async fn dm_fit_rejects_excessive_points_and_invalid_parameters() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w72e-dm-test"),
        );
        let app = build_router(state);

        // > MAX_ROTATION_CURVE_POINTS -> 400
        let too_many: Vec<serde_json::Value> = (1..=(super::MAX_ROTATION_CURVE_POINTS + 1))
            .map(|i| {
                serde_json::json!({
                    "r_kpc": i as f64 * 0.1,
                    "v_obs_kms": 150.0,
                    "v_err_kms": 5.0,
                    "v_gas_kms": 40.0,
                    "v_disk_kms": 100.0,
                    "v_bulge_kms": 0.0
                })
            })
            .collect();
        let resp_cap = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/dm-halos/analyze")
                    .header("content-type", "application/json")
                    .body(Body::from(serde_json::json!({ "points": too_many }).to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_cap.status(), StatusCode::BAD_REQUEST);

        // Negative r_eff_kpc / m_star_msun / upsilon_disk / redshift -> 400
        for bad_body in [
            r#"{"source":"tng50_mw_nfw","r_eff_kpc":-1.0}"#,
            r#"{"source":"tng50_mw_nfw","m_star_msun":0.0}"#,
            r#"{"source":"tng50_mw_nfw","upsilon_disk":-0.5}"#,
            r#"{"source":"tng50_mw_nfw","redshift":-0.1}"#,
            r#"{"points":[{"r_kpc":-1.0,"v_obs_kms":100.0,"v_err_kms":5.0,"v_gas_kms":10.0,"v_disk_kms":50.0,"v_bulge_kms":0.0}]}"#,
        ] {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/dm-halos/analyze")
                        .header("content-type", "application/json")
                        .body(Body::from(bad_body))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 for body {bad_body}"
            );
        }
    }
}
