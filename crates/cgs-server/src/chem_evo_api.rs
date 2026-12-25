//! Axum HTTP handlers for Wave 48B (Issue #192 — Chemical Evolution, Nucleosynthesis Yields &
//! Multi-Element Abundance Ratio Lab):
//!
//! - `POST /api/chem/evolve` — Run RK4 multi-zone chemical evolution integration.
//! - `POST /api/chem/metal-budget` — Compute 5-reservoir Peeples+14 CGM metal budget from active
//!   `GasSnapshot` or evolved galaxy preset.
//! - `GET /api/chem/benchmarks` — Built-in APOGEE DR17, JWST high-$z$, SDSS N/O & C/O, and
//!   Peeples+14 observational benchmarks + preset definitions.
//! - `POST /api/chem/export` — Generate publication CSV and/or ApJ `deluxetable*` LaTeX output.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::chem_evo::{
    builtin_chem_benchmarks, evolve_chemical_model, extract_snapshot_metal_budget,
    format_chem_apj_latex, format_chem_csv, ChemBenchmarksBundle, ChemEvoPreset, ChemEvoRequest,
    ChemEvoResult, MetalBudgetResult,
};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Request payload for `POST /api/chem/export`.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct ChemExportRequest {
    #[serde(default)]
    pub format: Option<String>,
    #[serde(flatten)]
    pub params: ChemEvoRequest,
}

/// Response payload for `POST /api/chem/export`.
#[derive(Debug, Serialize)]
pub struct ChemExportResponse {
    pub preset_id: String,
    pub preset_label: String,
    pub csv: Option<String>,
    pub apj_latex: Option<String>,
}

fn validate_chem_evo_request(req: &ChemEvoRequest) -> Result<(), String> {
    if let Some(preset) = req.preset.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if ChemEvoPreset::from_name(preset).is_none() {
            return Err(format!("Unknown chemical evolution preset '{preset}'"));
        }
    }
    if let Some(src) = req.source.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !src.eq_ignore_ascii_case("preset") && !src.eq_ignore_ascii_case("active") {
            return Err(format!(
                "Invalid source '{src}'. Expected 'preset' or 'active'"
            ));
        }
    }
    let check_non_neg = |name: &str, opt: Option<f64>| -> Result<(), String> {
        if let Some(v) = opt {
            if !v.is_finite() || v < 0.0 {
                return Err(format!("{name} must be a finite non-negative number, got {v}"));
            }
        }
        Ok(())
    };
    let check_pos = |name: &str, opt: Option<f64>| -> Result<(), String> {
        if let Some(v) = opt {
            if !v.is_finite() || v <= 0.0 {
                return Err(format!("{name} must be a finite positive number, got {v}"));
            }
        }
        Ok(())
    };
    let check_unit = |name: &str, opt: Option<f64>| -> Result<(), String> {
        if let Some(v) = opt {
            if !v.is_finite() || !(0.0..=1.0).contains(&v) {
                return Err(format!("{name} must be finite in [0, 1], got {v}"));
            }
        }
        Ok(())
    };

    check_non_neg("sfe_gyr_inv", req.sfe_gyr_inv)?;
    check_non_neg("eta_m", req.eta_m)?;
    check_pos("tau_ia_myr", req.tau_ia_myr)?;
    check_unit("f_dust", req.f_dust)?;
    check_unit("f_esc", req.f_esc)?;
    check_non_neg("inflow_mass_msun", req.inflow_mass_msun)?;
    check_pos("inflow_timescale_gyr", req.inflow_timescale_gyr)?;
    check_non_neg("initial_gas_msun", req.initial_gas_msun)?;
    check_non_neg("recycle_rate_gyr_inv", req.recycle_rate_gyr_inv)?;
    check_pos("t_max_gyr", req.t_max_gyr)?;
    check_non_neg("quench_time_gyr", req.quench_time_gyr)?;
    check_non_neg("vms_nitrogen_boost", req.vms_nitrogen_boost)?;
    if let Some(0) = req.n_steps {
        return Err("n_steps must be >= 1".to_string());
    }
    Ok(())
}

/// The metal budget starts from the stellar mass, so a snapshot without stars has none.
fn active_with_stars(state: &AppState, wanted: bool) -> Result<Option<std::sync::Arc<crate::LoadedSnapshot>>, crate::NoData> {
    let active = state.active_if(wanted)?;
    if let Some(l) = &active {
        crate::api_helpers::need_star_populations(&l.snapshot)?;
    }
    Ok(active)
}

/// `POST /api/chem/evolve` — Multi-zone RK4 chemical evolution integration.
pub async fn chem_evolve_handler(
    State(state): State<AppState>,
    Json(req): Json<ChemEvoRequest>,
) -> Response {
    if let Err(msg) = validate_chem_evo_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let use_active = req
        .source
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("active"));
    let active_snap = match active_with_stars(&state, use_active) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || {
        let mut evo: ChemEvoResult = evolve_chemical_model(&req);
        if let Some(loaded) = active_snap {
            let label = format!("Active Snapshot ({})", loaded.source);
            let snap_budget = extract_snapshot_metal_budget(&loaded.snapshot, &label);
            evo.metal_budget = snap_budget;
        }
        evo
    })
    .await;

    match res {
        Ok(result) => (StatusCode::OK, Json(result)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Chemical evolution worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/chem/metal-budget` — 5-reservoir Peeples+14 CGM metal census from snapshot or preset.
pub async fn chem_metal_budget_handler(
    State(state): State<AppState>,
    Json(req): Json<ChemEvoRequest>,
) -> Response {
    if let Err(msg) = validate_chem_evo_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let use_active = req
        .source
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("active"));
    let active_snap = match active_with_stars(&state, use_active) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };

    let res = tokio::task::spawn_blocking(move || -> MetalBudgetResult {
        if let Some(loaded) = active_snap {
            let label = format!("Active Snapshot ({})", loaded.source);
            extract_snapshot_metal_budget(&loaded.snapshot, &label)
        } else {
            evolve_chemical_model(&req).metal_budget
        }
    })
    .await;

    match res {
        Ok(budget) => (StatusCode::OK, Json(budget)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Metal budget worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/chem/benchmarks` — Built-in APOGEE DR17, JWST high-z, SDSS & Peeples+14 benchmarks.
pub async fn chem_benchmarks_handler() -> Response {
    let res = tokio::task::spawn_blocking(builtin_chem_benchmarks).await;
    match res {
        Ok(bundle) => {
            let b: ChemBenchmarksBundle = bundle;
            (StatusCode::OK, Json(b)).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Chemical benchmarks worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/chem/export` — Generate CSV and/or ApJ `deluxetable*` LaTeX output.
pub async fn chem_export_handler(
    State(state): State<AppState>,
    Json(req): Json<ChemExportRequest>,
) -> Response {
    if let Err(msg) = validate_chem_evo_request(&req.params) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
    let fmt_mode = req
        .format
        .as_deref()
        .unwrap_or("both")
        .trim()
        .to_ascii_lowercase();
    if !matches!(fmt_mode.as_str(), "" | "csv" | "latex" | "apj" | "both") {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": format!("Unsupported export format '{fmt_mode}'. Supported: csv, latex, apj, both")
            })),
        )
            .into_response();
    }
    let use_active = req
        .params
        .source
        .as_deref()
        .is_some_and(|s| s.eq_ignore_ascii_case("active"));
    let active_snap = match active_with_stars(&state, use_active) {
        Ok(l) => l,
        Err(e) => return e.into_response(),
    };
    let params = req.params;

    let res = tokio::task::spawn_blocking(move || {
        let evo = evolve_chemical_model(&params);
        let budget = if let Some(loaded) = active_snap {
            let label = format!("Active Snapshot ({})", loaded.source);
            extract_snapshot_metal_budget(&loaded.snapshot, &label)
        } else {
            evo.metal_budget.clone()
        };

        let want_csv = fmt_mode == "csv" || fmt_mode == "both" || fmt_mode.is_empty();
        let want_latex = fmt_mode == "latex" || fmt_mode == "apj" || fmt_mode == "both" || fmt_mode.is_empty();

        ChemExportResponse {
            preset_id: evo.params.preset_id.clone(),
            preset_label: evo.params.preset_label.clone(),
            csv: want_csv.then(|| format_chem_csv(&evo, &budget)),
            apj_latex: want_latex.then(|| format_chem_apj_latex(&evo, &budget)),
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Chemical export worker failed: {e}") })),
        )
            .into_response(),
    }
}

const _: () = {
    fn assert_send<T: Send>() {}
    let _ = assert_send::<Arc<crate::LoadedSnapshot>>;
};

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
    async fn api_chem_evo_all_four_routes_return_valid_finite_json() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-chem-evo-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. POST /api/chem/evolve
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/chem/evolve")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"milky_way_disk","sfe_gyr_inv":0.45,"eta_m":0.9,"tau_ia_myr":85.0}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let je: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(je["steps"].as_array().unwrap().len() >= 100);
        assert!(je["max_conservation_rel_error"].as_f64().unwrap() < 1.0e-6);
        assert!(je["knee"]["alpha_drop_dex"].as_f64().unwrap() > 0.15);
        assert!(je["final_oh_12"].as_f64().unwrap().is_finite());

        // 2. POST /api/chem/metal-budget
        let r_mb = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/chem/metal-budget")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"milky_way_disk"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_mb.status(), StatusCode::OK);
        let jmb: serde_json::Value =
            serde_json::from_slice(&r_mb.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(jmb["conservation_rel_error"].as_f64().unwrap() < 1.0e-6);
        assert!(jmb["frac_cgm_total"].as_f64().unwrap() > 0.0);
        assert!(jmb["peeples14_comparison"]["frac_cgm_total"].as_f64().unwrap() > 0.30);

        // 3. GET /api/chem/benchmarks
        let r_bm = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/chem/benchmarks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_bm.status(), StatusCode::OK);
        let jbm: serde_json::Value =
            serde_json::from_slice(&r_bm.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(jbm["apogee_high_alpha"].as_array().unwrap().len() >= 6);
        assert!(jbm["jwst_highz_galaxies"].as_array().unwrap().len() >= 4);
        assert!(jbm["sdss_no_sequence"].as_array().unwrap().len() >= 6);
        assert!(jbm["presets"].as_array().unwrap().len() >= 4);

        // 4. POST /api/chem/export
        let r_ex = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/chem/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"jwst_highz_starburst","format":"both"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_ex.status(), StatusCode::OK);
        let jex: serde_json::Value =
            serde_json::from_slice(&r_ex.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(jex["csv"].as_str().unwrap().contains("time_gyr,sfr_msun_yr"));
        assert!(jex["apj_latex"].as_str().unwrap().contains("deluxetable*"));

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
