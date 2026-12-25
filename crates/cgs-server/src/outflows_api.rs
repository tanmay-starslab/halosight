//! Axum HTTP handlers for Wave 44B (Issue #181 — Multiphase Galactic Outflows,
//! Wind Loading Factors $\eta_M, \eta_E, \eta_Z, \eta_p$, Bernoulli Escape/Fountain Diagnostics
//! & Down-the-Barrel Resonant / P-Cygni Spectroscopy):
//!
//! - `POST /api/outflows/analyze` — Unified full analysis (loading factors + Bernoulli maps +
//!   down-the-barrel spectrum + literature benchmarks + CSV + ApJ LaTeX).
//! - `POST /api/outflows/loading` — Multiphase radial/biconical $\eta_M, \eta_E, \eta_Z, \eta_p$
//!   and inflow/outflow flux budgets.
//! - `POST /api/outflows/bernoulli` — Bernoulli parameter $Be$, $v_B / v_{\rm esc}$, unbound escape
//!   vs. fountain fractions, and 2D edge-on & phase-flux histograms.
//! - `POST /api/outflows/down-the-barrel` — Fast inclination-dependent (`0°..90°`) DTB mock
//!   spectrum synthesis (`Mg II`, `Si II + Si II*`, `C IV`, `O VI`, `Na I D`) with $C_f(v)$.
//! - `GET /api/outflows/benchmarks` — Built-in TNG50 (Nelson+19), TIGRESS (Kim+20),
//!   CLASSY (Xu+22), and Heckman+15 empirical scaling curves.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::{Query, State},
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    outflows::{
        analyze_outflows, build_demo_outflow_snapshot, builtin_outflow_benchmarks,
        compute_bernoulli_diagnostics, compute_loading_profiles, synthesize_down_the_barrel,
        BernoulliDiagnosticsResult, DownTheBarrelResult, LoadingProfileResult,
        OutflowAnalysisRequest, OutflowBenchmarksBundle, OutflowDemoPreset, OutflowsAnalysisResult,
    },
    raycast::SpatialIndex,
};
use serde::{Deserialize, Serialize};
use std::sync::{Arc, OnceLock};

const DEMO_OUTFLOW_CELLS: usize = 16_000;

static DEMO_STARBURST_WIND_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_MW_FOUNTAIN_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();
static DEMO_DWARF_BLOWOUT_SNAP: OnceLock<Arc<LoadedSnapshot>> = OnceLock::new();

fn get_demo_outflow_snapshot(preset: OutflowDemoPreset) -> Arc<LoadedSnapshot> {
    match preset {
        OutflowDemoPreset::StarburstWind => Arc::clone(DEMO_STARBURST_WIND_SNAP.get_or_init(|| {
            let snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, DEMO_OUTFLOW_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_starburst_wind".to_string(),
                version: 0,
            })
        })),
        OutflowDemoPreset::MilkyWayFountain => Arc::clone(DEMO_MW_FOUNTAIN_SNAP.get_or_init(|| {
            let snap =
                build_demo_outflow_snapshot(OutflowDemoPreset::MilkyWayFountain, DEMO_OUTFLOW_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_milkyway_fountain".to_string(),
                version: 0,
            })
        })),
        OutflowDemoPreset::DwarfBlowout => Arc::clone(DEMO_DWARF_BLOWOUT_SNAP.get_or_init(|| {
            let snap =
                build_demo_outflow_snapshot(OutflowDemoPreset::DwarfBlowout, DEMO_OUTFLOW_CELLS);
            let index = SpatialIndex::build(&snap);
            Arc::new(LoadedSnapshot {
                snapshot: snap,
                index,
                source: "demo_dwarf_blowout".to_string(),
                version: 0,
            })
        })),
    }
}

/// Stellar mass sets the potential of the Bernoulli part; the caller may give it.
fn need_mass(snap: &cgs_core::GasSnapshot, p: &OutflowAnalysisRequest) -> Result<(), crate::NoData> {
    if p.m_star_override_msun.is_some_and(|m| m.is_finite() && m > 1.0e2) {
        return Ok(());
    }
    crate::api_helpers::need_stars(snap, 1)
}

/// Every loading factor is divided by the star formation rate as well; the caller may give it.
fn need_mass_and_rate(snap: &cgs_core::GasSnapshot, p: &OutflowAnalysisRequest) -> Result<(), crate::NoData> {
    need_mass(snap, p)?;
    if p.sfr_override_msun_yr.is_some_and(|s| s.is_finite() && s > 1.0e-6) {
        return Ok(());
    }
    crate::api_helpers::need_sfr(snap)
}

fn resolve_outflow_snapshot(
    state: &AppState,
    source_req: Option<&str>,
    need: impl FnOnce(&cgs_core::GasSnapshot) -> Result<(), crate::NoData>,
) -> Result<(Arc<LoadedSnapshot>, String, String), Response> {
    let raw = source_req.unwrap_or("active").trim();
    if let Some(preset) = OutflowDemoPreset::from_name(raw) {
        let snap = get_demo_outflow_snapshot(preset);
        let label = match preset {
            OutflowDemoPreset::StarburstWind => "Demo M82/CLASSY Starburst Wind".to_string(),
            OutflowDemoPreset::MilkyWayFountain => "Demo L* Galactic Fountain".to_string(),
            OutflowDemoPreset::DwarfBlowout => "Demo Dwarf Starburst Blowout".to_string(),
        };
        let key = snap.source.clone();
        return Ok((snap, key, label));
    }

    if raw.eq_ignore_ascii_case("active") || raw.is_empty() {
        return match state.active_snapshot().and_then(|l| need(&l.snapshot).map(|()| l)) {
            Ok(l) => {
                let label = format!("Active Snapshot ({})", l.source);
                Ok((l, "active".to_string(), label))
            }
            Err(e) => Err(e.into_response()),
        };
    }

    Err(crate::api_helpers::bad_request(format!(
        "Unknown source '{}'. Use active, demo_starburst_wind, demo_milkyway_fountain or demo_dwarf_blowout",
        crate::api_helpers::truncate_error_value(raw, 64)
    )))
}

#[derive(Debug, Deserialize, Default)]
pub struct OutflowsApiRequest {
    #[serde(default)]
    pub source: Option<String>,
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(flatten)]
    pub params: OutflowAnalysisRequest,
}

impl OutflowsApiRequest {
    fn source_key(&self) -> Option<&str> {
        self.source.as_deref().or(self.preset.as_deref())
    }
}

#[derive(Debug, Serialize)]
pub struct OutflowsAnalyzeApiResponse {
    pub source: String,
    #[serde(flatten)]
    pub result: OutflowsAnalysisResult,
}

#[derive(Debug, Serialize)]
pub struct OutflowsLoadingApiResponse {
    pub source: String,
    pub source_label: String,
    #[serde(flatten)]
    pub result: LoadingProfileResult,
}

#[derive(Debug, Serialize)]
pub struct OutflowsBernoulliApiResponse {
    pub source: String,
    pub source_label: String,
    #[serde(flatten)]
    pub result: BernoulliDiagnosticsResult,
}

#[derive(Debug, Serialize)]
pub struct OutflowsDtbApiResponse {
    pub source: String,
    pub source_label: String,
    #[serde(flatten)]
    pub result: DownTheBarrelResult,
}

#[derive(Debug, Deserialize, Default)]
pub struct BenchmarksQuery {
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub sigma_sfr: Option<f64>,
}

/// `POST /api/outflows/analyze` — Unified multiphase outflow, Bernoulli & DTB analysis.
pub async fn outflows_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<OutflowsApiRequest>,
) -> Response {
    let (loaded, source, source_label) = match resolve_outflow_snapshot(&state, req.source_key(), |s| need_mass_and_rate(s, &req.params)) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let params = req.params;

    let res = tokio::task::spawn_blocking(move || {
        analyze_outflows(&loaded.snapshot, &params, &source_label)
    })
    .await;

    match res {
        Ok(result) => (
            StatusCode::OK,
            Json(OutflowsAnalyzeApiResponse { source, result }),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Outflows analysis worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/outflows/loading` — Radial & biconical multiphase loading factors.
pub async fn outflows_loading_handler(
    State(state): State<AppState>,
    Json(req): Json<OutflowsApiRequest>,
) -> Response {
    let (loaded, source, source_label) = match resolve_outflow_snapshot(&state, req.source_key(), |s| need_mass_and_rate(s, &req.params)) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let params = req.params;

    let res = tokio::task::spawn_blocking(move || compute_loading_profiles(&loaded.snapshot, &params))
        .await;

    match res {
        Ok(result) => (
            StatusCode::OK,
            Json(OutflowsLoadingApiResponse {
                source,
                source_label,
                result,
            }),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Outflows loading worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/outflows/bernoulli` — Bernoulli escape vs fountain diagnostics & 2D maps.
pub async fn outflows_bernoulli_handler(
    State(state): State<AppState>,
    Json(req): Json<OutflowsApiRequest>,
) -> Response {
    let (loaded, source, source_label) = match resolve_outflow_snapshot(&state, req.source_key(), |s| need_mass(s, &req.params)) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let params = req.params;

    let res =
        tokio::task::spawn_blocking(move || compute_bernoulli_diagnostics(&loaded.snapshot, &params))
            .await;

    match res {
        Ok(result) => (
            StatusCode::OK,
            Json(OutflowsBernoulliApiResponse {
                source,
                source_label,
                result,
            }),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Outflows Bernoulli worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/outflows/down-the-barrel` — Fast inclination-dependent DTB mock spectrum.
pub async fn outflows_dtb_handler(
    State(state): State<AppState>,
    Json(req): Json<OutflowsApiRequest>,
) -> Response {
    let (loaded, source, source_label) = match resolve_outflow_snapshot(&state, req.source_key(), |_| Ok(())) {
        Ok(v) => v,
        Err(resp) => return resp,
    };
    let params = req.params;

    let res =
        tokio::task::spawn_blocking(move || synthesize_down_the_barrel(&loaded.snapshot, &params))
            .await;

    match res {
        Ok(result) => (
            StatusCode::OK,
            Json(OutflowsDtbApiResponse {
                source,
                source_label,
                result,
            }),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Outflows DTB synthesis worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/outflows/benchmarks` — Literature scaling relations (Nelson+19, Kim+20, Xu+22, Heckman+15).
pub async fn outflows_benchmarks_handler(Query(q): Query<BenchmarksQuery>) -> Response {
    let raw_m_star = q.m_star_msun.unwrap_or(1.0e10);
    if !raw_m_star.is_finite() || raw_m_star <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'm_star_msun' must be a finite positive number, got {raw_m_star}")
            })),
        )
            .into_response();
    }
    let raw_sigma_sfr = q.sigma_sfr.unwrap_or(0.5);
    if !raw_sigma_sfr.is_finite() || raw_sigma_sfr <= 0.0 {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Query parameter 'sigma_sfr' must be a finite positive number, got {raw_sigma_sfr}")
            })),
        )
            .into_response();
    }
    let m_star = raw_m_star.clamp(1.0e7, 1.0e12);
    let sigma_sfr = raw_sigma_sfr.clamp(1.0e-4, 200.0);
    let bundle: OutflowBenchmarksBundle = builtin_outflow_benchmarks(m_star, sigma_sfr);
    (StatusCode::OK, Json(bundle)).into_response()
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

    #[tokio::test]
    async fn api_outflows_endpoints_return_valid_multiphase_science() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-outflows-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. POST /api/outflows/analyze
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/outflows/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"source":"demo_starburst_wind","cone_half_angle_deg":55.0,"inclination_deg":10.0,"dtb_ion":"MgII","map_size":48}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let j: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j["loading"]["peak_eta_m"].as_f64().unwrap() > 0.5);
        assert!(j["loading"]["peak_eta_e"].as_f64().unwrap() > 0.01);
        assert!(j["loading"]["peak_eta_z"].as_f64().unwrap() > 0.1);
        assert_eq!(j["bernoulli"]["map_size"].as_u64().unwrap(), 48);
        assert!(j["bernoulli"]["hot_f_escape_mass"].as_f64().unwrap() > 0.5);
        assert!(j["dtb"]["v_cen_kms"].as_f64().unwrap() < -60.0);
        assert!(j["csv"].as_str().unwrap().contains("radial_loading_profiles"));
        assert!(j["apj_latex"].as_str().unwrap().contains("deluxetable"));

        // 2. POST /api/outflows/down-the-barrel (face-on vs edge-on)
        let r_face = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/outflows/down-the-barrel")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"source":"demo_starburst_wind","inclination_deg":0.0,"dtb_ion":"SiII"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_face.status(), StatusCode::OK);
        let jf: serde_json::Value =
            serde_json::from_slice(&r_face.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        let r_edge = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/outflows/down-the-barrel")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"source":"demo_starburst_wind","inclination_deg":90.0,"dtb_ion":"SiII"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_edge.status(), StatusCode::OK);
        let je: serde_json::Value =
            serde_json::from_slice(&r_edge.into_body().collect().await.unwrap().to_bytes())
                .unwrap();

        assert!(
            jf["v_cen_kms"].as_f64().unwrap() < je["v_cen_kms"].as_f64().unwrap(),
            "Face-on DTB should be more blueshifted than edge-on: face={}, edge={}",
            jf["v_cen_kms"],
            je["v_cen_kms"]
        );

        // 3. GET /api/outflows/benchmarks
        let rb = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/outflows/benchmarks?m_star_msun=1e10&sigma_sfr=1.0")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(rb.status(), StatusCode::OK);
        let jb: serde_json::Value =
            serde_json::from_slice(&rb.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(jb["eta_m_vs_mstar"].as_array().unwrap().len() >= 3);
        assert!(jb["obs_galaxies"].as_array().unwrap().len() >= 8);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
