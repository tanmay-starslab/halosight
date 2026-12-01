//! Axum HTTP handlers for Wave 45B (GitHub Issue #183 — Subhalo Mass Function (SHMF),
//! Satellite Luminosity Function, Too-Big-to-Fail & 3D Planes of Satellites Lab):
//! - `POST /api/substructure/analyze` — Unified full analysis (SHMF, Satellite LF, TBTF,
//!   3D Planes of Satellites with Rayon-parallelized isotropic MC $p$-value, radial depletion &
//!   quenched fraction, sortable satellite table, CSV & ApJ LaTeX exports).
//! - `POST /api/substructure/shmf` — SHMF, MLE slope $\alpha$, dark fraction & radial bins.
//! - `POST /api/substructure/tbtf` — Too-Big-to-Fail $V_c(r)$ vs 9 classical MW dSphs & $N(>V_{\max})$.
//! - `POST /api/substructure/planes` — 3D Tensor-of-Inertia plane & isotropic Monte Carlo $p$-value.
//! - `GET /api/substructure/benchmarks` — Built-in MW, M31, ELVIS, SAGA DR3, Aquarius & classical dSph tables.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::substructure::{
    analyze_substructure, format_substructure_apj_latex, format_substructure_csv,
    get_substructure_benchmarks, PhysicsMode, PlaneOfSatellitesResult, RadialSubstructureBin,
    ShmfResult, SubhaloInput, SubstructureAnalysisResult, SubstructurePreset, SubstructureRequest,
    TbtfResult, DEFAULT_MC_REALIZATIONS, MAX_MC_REALIZATIONS,
};
use serde::{Deserialize, Serialize};

#[derive(Debug, Deserialize, Default)]
pub struct SubstructureApiRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub physics_mode: Option<String>,
    #[serde(default)]
    pub n_mc: Option<usize>,
    #[serde(default)]
    pub seed: Option<u64>,
    #[serde(default)]
    pub host_m200_msun: Option<f64>,
    #[serde(default)]
    pub host_r200_kpc: Option<f64>,
    #[serde(default)]
    pub custom_subhalos: Option<Vec<SubhaloInput>>,
}

#[derive(Debug, Serialize)]
pub struct SubstructureAnalyzeResponse {
    #[serde(flatten)]
    pub analysis: SubstructureAnalysisResult,
    pub csv: String,
    pub apj_latex: String,
}

#[derive(Debug, Serialize)]
pub struct SubstructureShmfResponse {
    pub preset: String,
    pub physics_mode: String,
    pub host_m200_msun: f64,
    pub host_r200_kpc: f64,
    pub shmf: ShmfResult,
    pub radial_bins: Vec<RadialSubstructureBin>,
    pub inner_depletion_ratio: f64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Serialize)]
pub struct SubstructureTbtfResponse {
    pub preset: String,
    pub physics_mode: String,
    pub host_m200_msun: f64,
    pub tbtf: TbtfResult,
    pub elapsed_ms: f64,
}

#[derive(Debug, Serialize)]
pub struct SubstructurePlanesResponse {
    pub preset: String,
    pub physics_mode: String,
    pub host_r200_kpc: f64,
    pub planes: PlaneOfSatellitesResult,
    pub elapsed_ms: f64,
}

const MAX_CUSTOM_SUBHALOS: usize = 2_000;

fn parse_core_request(req: &SubstructureApiRequest) -> Result<SubstructureRequest, String> {
    if let Some(ref subs) = req.custom_subhalos {
        if subs.len() > MAX_CUSTOM_SUBHALOS {
            return Err(format!(
                "Too many custom_subhalos: {} (maximum {MAX_CUSTOM_SUBHALOS})",
                subs.len()
            ));
        }
    }
    let preset = match req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => SubstructurePreset::from_name(raw)
            .ok_or_else(|| format!("Unsupported substructure preset '{raw}'"))?,
        _ => SubstructurePreset::MilkyWayTng50,
    };
    let physics_mode = match req.physics_mode.as_deref() {
        Some(raw) if !raw.trim().is_empty() => PhysicsMode::from_name(raw)
            .ok_or_else(|| format!("Unsupported physics_mode '{raw}' (expected 'baryonic' or 'dmo')"))?,
        _ => PhysicsMode::Baryonic,
    };
    let n_mc = req
        .n_mc
        .unwrap_or(DEFAULT_MC_REALIZATIONS)
        .clamp(50, MAX_MC_REALIZATIONS);

    Ok(SubstructureRequest {
        preset,
        physics_mode,
        n_mc,
        seed: req.seed.unwrap_or(45_2026),
        host_m200_msun: req.host_m200_msun.filter(|v| v.is_finite() && *v > 0.0),
        host_r200_kpc: req.host_r200_kpc.filter(|v| v.is_finite() && *v > 0.0),
        custom_subhalos: req.custom_subhalos.clone(),
    })
}

/// `POST /api/substructure/analyze` — Full SHMF, Satellite LF, TBTF, 3D Plane-of-Satellites,
/// radial depletion & quenched fraction analysis (`spawn_blocking` + Rayon MC).
pub async fn substructure_analyze_handler(
    State(_state): State<AppState>,
    Json(req): Json<SubstructureApiRequest>,
) -> Response {
    let core_req = match parse_core_request(&req) {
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
        let analysis = analyze_substructure(&core_req);
        let csv = format_substructure_csv(&analysis);
        let apj_latex = format_substructure_apj_latex(&analysis);
        (analysis, csv, apj_latex)
    })
    .await;

    match res {
        Ok((analysis, csv, apj_latex)) => Json(SubstructureAnalyzeResponse {
            analysis,
            csv,
            apj_latex,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Substructure analysis task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/substructure/shmf` — Subhalo Mass Function, MLE slope & radial disk-tide depletion.
pub async fn substructure_shmf_handler(
    State(_state): State<AppState>,
    Json(req): Json<SubstructureApiRequest>,
) -> Response {
    let mut core_req = match parse_core_request(&req) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    core_req.n_mc = 50;

    let res = tokio::task::spawn_blocking(move || analyze_substructure(&core_req)).await;
    match res {
        Ok(a) => Json(SubstructureShmfResponse {
            preset: a.preset,
            physics_mode: a.physics_mode,
            host_m200_msun: a.host_m200_msun,
            host_r200_kpc: a.host_r200_kpc,
            shmf: a.shmf,
            radial_bins: a.radial_bins,
            inner_depletion_ratio: a.inner_depletion_ratio,
            elapsed_ms: a.elapsed_ms,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("SHMF task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/substructure/tbtf` — Too-Big-to-Fail $V_c(r)$ vs classical MW dSphs & $N(>V_{\max})$.
pub async fn substructure_tbtf_handler(
    State(_state): State<AppState>,
    Json(req): Json<SubstructureApiRequest>,
) -> Response {
    let mut core_req = match parse_core_request(&req) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };
    core_req.n_mc = 50;

    let res = tokio::task::spawn_blocking(move || analyze_substructure(&core_req)).await;
    match res {
        Ok(a) => Json(SubstructureTbtfResponse {
            preset: a.preset,
            physics_mode: a.physics_mode,
            host_m200_msun: a.host_m200_msun,
            tbtf: a.tbtf,
            elapsed_ms: a.elapsed_ms,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("TBTF task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/substructure/planes` — 3D Tensor-of-Inertia satellite plane & isotropic MC $p$-value.
pub async fn substructure_planes_handler(
    State(_state): State<AppState>,
    Json(req): Json<SubstructureApiRequest>,
) -> Response {
    let core_req = match parse_core_request(&req) {
        Ok(r) => r,
        Err(msg) => {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": msg })),
            )
                .into_response();
        }
    };

    let res = tokio::task::spawn_blocking(move || analyze_substructure(&core_req)).await;
    match res {
        Ok(a) => Json(SubstructurePlanesResponse {
            preset: a.preset,
            physics_mode: a.physics_mode,
            host_r200_kpc: a.host_r200_kpc,
            planes: a.planes,
            elapsed_ms: a.elapsed_ms,
        })
        .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Planes task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/substructure/benchmarks` — Built-in observational & cosmological reference curves.
pub async fn substructure_benchmarks_handler() -> Response {
    Json(get_substructure_benchmarks()).into_response()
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
    async fn test_substructure_endpoints_end_to_end() {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w45b-test"),
        );
        let app = build_router(state);

        // 1. Unified POST /api/substructure/analyze (Baryonic vs DMO)
        let req_bary = Request::builder()
            .method("POST")
            .uri("/api/substructure/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"fire2_baryonic_vs_dmo","physics_mode":"baryonic","n_mc":250}"#,
            ))
            .unwrap();
        let resp_bary = app.clone().oneshot(req_bary).await.unwrap();
        assert_eq!(resp_bary.status(), StatusCode::OK);
        let bytes_bary = resp_bary.into_body().collect().await.unwrap().to_bytes();
        let jb: serde_json::Value = serde_json::from_slice(&bytes_bary).unwrap();
        assert_eq!(jb["preset"], "fire2_baryonic_vs_dmo");
        assert_eq!(jb["physics_mode"], "baryonic");
        assert_eq!(jb["tbtf"]["classical_dsphs"].as_array().unwrap().len(), 9);
        assert!(jb["csv"].as_str().unwrap().contains("v_max_kms"));
        assert!(jb["apj_latex"].as_str().unwrap().contains("\\begin{deluxetable*}"));

        let req_dmo = Request::builder()
            .method("POST")
            .uri("/api/substructure/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"fire2_baryonic_vs_dmo","physics_mode":"dmo","n_mc":250}"#,
            ))
            .unwrap();
        let resp_dmo = app.clone().oneshot(req_dmo).await.unwrap();
        assert_eq!(resp_dmo.status(), StatusCode::OK);
        let bytes_dmo = resp_dmo.into_body().collect().await.unwrap().to_bytes();
        let jd: serde_json::Value = serde_json::from_slice(&bytes_dmo).unwrap();
        assert!(
            jb["tbtf"]["n_massive_failures"].as_u64().unwrap()
                < jd["tbtf"]["n_massive_failures"].as_u64().unwrap(),
            "Baryonic mode should strictly reduce TBTF failures vs DMO"
        );

        // 2. POST /api/substructure/planes on M31 / ELVIS Pair (GPoA-like planar system)
        let req_planes = Request::builder()
            .method("POST")
            .uri("/api/substructure/planes")
            .header("content-type", "application/json")
            .body(Body::from(
                r#"{"preset":"m31_elvis_pair","physics_mode":"baryonic","n_mc":1000}"#,
            ))
            .unwrap();
        let resp_planes = app.clone().oneshot(req_planes).await.unwrap();
        assert_eq!(resp_planes.status(), StatusCode::OK);
        let bytes_planes = resp_planes.into_body().collect().await.unwrap().to_bytes();
        let jp: serde_json::Value = serde_json::from_slice(&bytes_planes).unwrap();
        assert_eq!(jp["planes"]["n_mc"].as_u64().unwrap(), 1000);
        assert!(jp["planes"]["c_over_a"].as_f64().unwrap() < 0.40);

        // 3. GET /api/substructure/benchmarks
        let req_bm = Request::builder()
            .method("GET")
            .uri("/api/substructure/benchmarks")
            .body(Body::empty())
            .unwrap();
        let resp_bm = app.clone().oneshot(req_bm).await.unwrap();
        assert_eq!(resp_bm.status(), StatusCode::OK);
        let bytes_bm = resp_bm.into_body().collect().await.unwrap().to_bytes();
        let jbm: serde_json::Value = serde_json::from_slice(&bytes_bm).unwrap();
        assert_eq!(jbm["classical_dsphs"].as_array().unwrap().len(), 9);
        assert!(!jbm["saga_mstar_envelope"].as_array().unwrap().is_empty());

        // 4. Invalid preset returns 400
        let req_bad = Request::builder()
            .method("POST")
            .uri("/api/substructure/analyze")
            .header("content-type", "application/json")
            .body(Body::from(r#"{"preset":"not_a_real_preset"}"#))
            .unwrap();
        let resp_bad = app.clone().oneshot(req_bad).await.unwrap();
        assert_eq!(resp_bad.status(), StatusCode::BAD_REQUEST);

        // 5. > 2000 custom_subhalos returns 400
        let too_many_subs: Vec<serde_json::Value> = (0..2_001_u32)
            .map(|i| {
                serde_json::json!({
                    "id": i,
                    "name": format!("sub_{i}"),
                    "m_sub_msun": 1e8,
                    "m_star_msun": 1e5,
                    "v_max_kms": 20.0,
                    "r_max_kpc": 1.0,
                    "pos_kpc": [50.0, 0.0, 0.0]
                })
            })
            .collect();
        let req_cap = Request::builder()
            .method("POST")
            .uri("/api/substructure/analyze")
            .header("content-type", "application/json")
            .body(Body::from(
                serde_json::json!({
                    "preset": "milky_way_tng50",
                    "custom_subhalos": too_many_subs
                })
                .to_string(),
            ))
            .unwrap();
        let resp_cap = app.oneshot(req_cap).await.unwrap();
        assert_eq!(resp_cap.status(), StatusCode::BAD_REQUEST);
    }
}
