//! Axum HTTP handlers for Wave 41B — Synchronized Side-by-Side Multi-Simulation Comparison Studio:
//! - `POST /api/compare/multisim` (alias `POST /api/compare/multi-sim`): Full synchronized dual-sim
//!   projection, signed residual map `log10(A) - log10(B)`, radial profiles, `n_H–T` phase-space
//!   difference heatmap, covering fractions (`H I`, `Mg II`, `C IV`, `O VI`), and KS / Wasserstein-1
//!   discrepancy scorecard.
//! - `POST /api/compare/dual-volume`: Lightweight locked-bounds dual-projection endpoint returning
//!   the synchronized `A`, `B`, `Δ (A − B)`, and fractional residual grids.
//!
//! All compute runs non-blocking inside `tokio::task::spawn_blocking` + `rayon`.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::multisim_compare::{
    compare_two_snapshots, meta_from_loaded_snapshot, synthesize_suite_snapshot,
    MultiSimCompareRequest, MultiSimCompareResult,
};

/// `POST /api/compare/multisim` & `POST /api/compare/multi-sim`
pub async fn multisim_compare_handler(
    State(state): State<AppState>,
    Json(req): Json<MultiSimCompareRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<MultiSimCompareResult, String> {
        let want_active_a =
            req.sim_a.use_active_snapshot || req.sim_a.id.eq_ignore_ascii_case("active");
        let want_active_b =
            req.sim_b.use_active_snapshot || req.sim_b.id.eq_ignore_ascii_case("active");

        let (snap_a_owned, meta_a) = if want_active_a {
            if let Some(ref active) = loaded {
                let meta = meta_from_loaded_snapshot(&active.snapshot, &active.source, &req.sim_a);
                (None, meta)
            } else {
                let (s, m) = synthesize_suite_snapshot(&req.sim_a);
                (Some(s), m)
            }
        } else {
            let (s, m) = synthesize_suite_snapshot(&req.sim_a);
            (Some(s), m)
        };

        let (snap_b_owned, meta_b) = if want_active_b {
            if let Some(ref active) = loaded {
                let meta = meta_from_loaded_snapshot(&active.snapshot, &active.source, &req.sim_b);
                (None, meta)
            } else {
                let (s, m) = synthesize_suite_snapshot(&req.sim_b);
                (Some(s), m)
            }
        } else {
            let (s, m) = synthesize_suite_snapshot(&req.sim_b);
            (Some(s), m)
        };

        let snap_a_ref = match (&snap_a_owned, &loaded) {
            (Some(s), _) => s,
            (None, Some(active)) => &active.snapshot,
            (None, None) => return Err("Active snapshot unavailable for Sim A".to_string()),
        };
        let snap_b_ref = match (&snap_b_owned, &loaded) {
            (Some(s), _) => s,
            (None, Some(active)) => &active.snapshot,
            (None, None) => return Err("Active snapshot unavailable for Sim B".to_string()),
        };

        Ok(compare_two_snapshots(
            snap_a_ref,
            meta_a,
            snap_b_ref,
            meta_b,
            &req,
        ))
    })
    .await;

    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Multi-sim comparison worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/compare/dual-volume` — Alias returning matched locked-bounds projection maps and
/// discrepancy metadata (reuses the synchronized engine).
pub async fn dual_volume_compare_handler(
    state: State<AppState>,
    req: Json<MultiSimCompareRequest>,
) -> Response {
    multisim_compare_handler(state, req).await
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
    async fn api_compare_multisim_endpoint_works_for_presets_and_self_check() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-compare-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. TNG50-1 488530 vs FIRE-2 m12i
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/compare/multisim")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{
                            "sim_a": {"id":"cgm-488530","name":"Subhalo 488530","suite":"TNG50-1","scale":"CGM","m200c_msun":1.595e12,"r200c_kpc":246.4},
                            "sim_b": {"id":"cgm-m12i","name":"Halo m12i","suite":"FIRE-2","scale":"CGM","m200c_msun":7.83e11,"r200c_kpc":189.8},
                            "field": "OVI",
                            "scale_mode": "virial",
                            "view": "face_on",
                            "grid_size": 64
                        }"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j1["grid_size"].as_u64().unwrap(), 64);
        assert_eq!(j1["map_a"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j1["map_b"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j1["residual_map"].as_array().unwrap().len(), 64 * 64);
        assert_eq!(j1["covering_fractions"].as_array().unwrap().len(), 4);
        assert!(j1["scorecard"]["rmse_dex"].as_f64().unwrap() > 0.01);
        assert!(j1["scorecard"]["emd_phase_w1"].as_f64().unwrap() > 0.01);

        // 2. Identical self-check via hyphenated alias /api/compare/multi-sim -> exact 0 residual
        let resp2 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/compare/multi-sim")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{
                            "sim_a": {"id":"cgm-488530","suite":"TNG50-1","scale":"CGM","m200c_msun":1.595e12,"r200c_kpc":246.4},
                            "sim_b": {"id":"cgm-488530","suite":"TNG50-1","scale":"CGM","m200c_msun":1.595e12,"r200c_kpc":246.4},
                            "field": "nH",
                            "grid_size": 64
                        }"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j2["scorecard"]["rmse_dex"].as_f64().unwrap() < 1.0e-6);
        assert!((j2["scorecard"]["pearson_r"].as_f64().unwrap() - 1.0).abs() < 1.0e-6);
        assert!(j2["scorecard"]["emd_phase_w1"].as_f64().unwrap() < 1.0e-6);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
