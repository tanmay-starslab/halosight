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
    MultiSimCompareRequest, MultiSimCompareResult, SimTargetSpec,
};

const MAX_COMPARE_ID_BYTES: usize = 256;
const MAX_COMPARE_NAME_BYTES: usize = 512;
const MAX_COMPARE_FIELD_BYTES: usize = 64;
const MAX_COMPARE_M200C_MSUN: f64 = 1.0e18;
const MAX_COMPARE_MSTAR_MSUN: f64 = 1.0e17;
const MAX_COMPARE_R200C_KPC: f64 = 1.0e6;
const MAX_COMPARE_SFR_MSUN_YR: f64 = 1.0e8;
const MAX_COMPARE_REDSHIFT: f64 = 20.0;
const MAX_COMPARE_HALF_EXTENT_R200: f64 = 10.0;
const MAX_COMPARE_HALF_EXTENT_KPC: f64 = 1.0e6;
const MAX_COMPARE_ANGLE_DEG: f64 = 3600.0;
const MAX_COMPARE_GRID_PARAM: usize = 1024;
const MAX_COMPARE_RADIAL_BINS_PARAM: usize = 256;
const MAX_COMPARE_PHASE_BINS_PARAM: usize = 512;

fn validate_sim_target(spec: &SimTargetSpec, label: &str) -> Result<(), String> {
    if spec.id.trim().is_empty() {
        return Err(format!("{label}.id must not be empty"));
    }
    if spec.id.len() > MAX_COMPARE_ID_BYTES {
        return Err(format!(
            "{label}.id exceeds {MAX_COMPARE_ID_BYTES} byte limit"
        ));
    }
    if spec.id.chars().any(char::is_control) {
        return Err(format!("{label}.id must not contain control characters"));
    }
    if let Some(ref name) = spec.name {
        if name.len() > MAX_COMPARE_NAME_BYTES {
            return Err(format!(
                "{label}.name exceeds {MAX_COMPARE_NAME_BYTES} byte limit"
            ));
        }
    }
    if let Some(ref suite) = spec.suite {
        if suite.len() > MAX_COMPARE_ID_BYTES {
            return Err(format!(
                "{label}.suite exceeds {MAX_COMPARE_ID_BYTES} byte limit"
            ));
        }
    }
    if let Some(ref scale) = spec.scale {
        if scale.len() > MAX_COMPARE_ID_BYTES {
            return Err(format!(
                "{label}.scale exceeds {MAX_COMPARE_ID_BYTES} byte limit"
            ));
        }
    }
    if let Some(v) = spec.m200c_msun {
        if !v.is_finite() || v <= 0.0 || v > MAX_COMPARE_M200C_MSUN {
            return Err(format!(
                "{label}.m200c_msun must be finite and in (0, {MAX_COMPARE_M200C_MSUN:e}]"
            ));
        }
    }
    if let Some(v) = spec.mstar_msun {
        if !v.is_finite() || v < 0.0 || v > MAX_COMPARE_MSTAR_MSUN {
            return Err(format!(
                "{label}.mstar_msun must be finite and in [0, {MAX_COMPARE_MSTAR_MSUN:e}]"
            ));
        }
    }
    if let Some(v) = spec.r200c_kpc {
        if !v.is_finite() || v <= 0.0 || v > MAX_COMPARE_R200C_KPC {
            return Err(format!(
                "{label}.r200c_kpc must be finite and in (0, {MAX_COMPARE_R200C_KPC:e}]"
            ));
        }
    }
    if let Some(v) = spec.sfr_msun_yr {
        if !v.is_finite() || v < 0.0 || v > MAX_COMPARE_SFR_MSUN_YR {
            return Err(format!(
                "{label}.sfr_msun_yr must be finite and in [0, {MAX_COMPARE_SFR_MSUN_YR:e}]"
            ));
        }
    }
    if let Some(v) = spec.redshift {
        if !v.is_finite() || !(0.0..=MAX_COMPARE_REDSHIFT).contains(&v) {
            return Err(format!(
                "{label}.redshift must be finite and in [0, {MAX_COMPARE_REDSHIFT}]"
            ));
        }
    }
    Ok(())
}

fn validate_compare_request(req: &MultiSimCompareRequest) -> Result<(), String> {
    validate_sim_target(&req.sim_a, "sim_a")?;
    validate_sim_target(&req.sim_b, "sim_b")?;
    if req.field.trim().is_empty() {
        return Err("field must not be empty".to_string());
    }
    if req.field.len() > MAX_COMPARE_FIELD_BYTES {
        return Err(format!(
            "field exceeds {MAX_COMPARE_FIELD_BYTES} byte limit"
        ));
    }
    if let Some(yaw) = req.yaw_deg {
        if !yaw.is_finite() || yaw.abs() > MAX_COMPARE_ANGLE_DEG {
            return Err(format!(
                "yaw_deg must be finite and in [-{MAX_COMPARE_ANGLE_DEG}, {MAX_COMPARE_ANGLE_DEG}]"
            ));
        }
    }
    if let Some(pitch) = req.pitch_deg {
        if !pitch.is_finite() || pitch.abs() > MAX_COMPARE_ANGLE_DEG {
            return Err(format!(
                "pitch_deg must be finite and in [-{MAX_COMPARE_ANGLE_DEG}, {MAX_COMPARE_ANGLE_DEG}]"
            ));
        }
    }
    if !req.half_extent_r200.is_finite()
        || req.half_extent_r200 <= 0.0
        || req.half_extent_r200 > MAX_COMPARE_HALF_EXTENT_R200
    {
        return Err(format!(
            "half_extent_r200 must be finite and in (0, {MAX_COMPARE_HALF_EXTENT_R200}]"
        ));
    }
    if let Some(ext_kpc) = req.half_extent_kpc {
        if !ext_kpc.is_finite() || ext_kpc <= 0.0 || ext_kpc > MAX_COMPARE_HALF_EXTENT_KPC {
            return Err(format!(
                "half_extent_kpc must be finite and in (0, {MAX_COMPARE_HALF_EXTENT_KPC:e}]"
            ));
        }
    }
    if req.grid_size == 0 || req.grid_size > MAX_COMPARE_GRID_PARAM {
        return Err(format!(
            "grid_size must be in [1, {MAX_COMPARE_GRID_PARAM}]"
        ));
    }
    if req.n_radial_bins == 0 || req.n_radial_bins > MAX_COMPARE_RADIAL_BINS_PARAM {
        return Err(format!(
            "n_radial_bins must be in [1, {MAX_COMPARE_RADIAL_BINS_PARAM}]"
        ));
    }
    if req.phase_bins == 0 || req.phase_bins > MAX_COMPARE_PHASE_BINS_PARAM {
        return Err(format!(
            "phase_bins must be in [1, {MAX_COMPARE_PHASE_BINS_PARAM}]"
        ));
    }
    Ok(())
}

/// `POST /api/compare/multisim` & `POST /api/compare/multi-sim`
pub async fn multisim_compare_handler(
    State(state): State<AppState>,
    Json(req): Json<MultiSimCompareRequest>,
) -> Response {
    if let Err(msg) = validate_compare_request(&req) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    }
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
        Err(e) => {
            tracing::error!("Multi-sim comparison worker failed: {e}");
            (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": "Multi-sim comparison worker failed" })),
            )
                .into_response()
        }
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

    #[test]
    fn validate_compare_request_rejects_empty_oversized_and_non_finite_fields() {
        use super::*;

        assert!(validate_compare_request(&MultiSimCompareRequest::default()).is_ok());

        type CompareMutator = Box<dyn FnOnce(&mut MultiSimCompareRequest)>;
        let cases: Vec<CompareMutator> = vec![
            Box::new(|r| r.sim_a.id = "   ".to_string()),
            Box::new(|r| r.sim_b.id = "x".repeat(MAX_COMPARE_ID_BYTES + 1)),
            Box::new(|r| r.sim_a.id = "bad\nid".to_string()),
            Box::new(|r| r.sim_a.name = Some("n".repeat(MAX_COMPARE_NAME_BYTES + 1))),
            Box::new(|r| r.sim_a.suite = Some("s".repeat(MAX_COMPARE_ID_BYTES + 1))),
            Box::new(|r| r.sim_a.scale = Some("c".repeat(MAX_COMPARE_ID_BYTES + 1))),
            Box::new(|r| r.sim_a.m200c_msun = Some(f64::NAN)),
            Box::new(|r| r.sim_a.m200c_msun = Some(f64::INFINITY)),
            Box::new(|r| r.sim_a.m200c_msun = Some(-1.0)),
            Box::new(|r| r.sim_a.m200c_msun = Some(1.0e20)),
            Box::new(|r| r.sim_b.mstar_msun = Some(-1.0)),
            Box::new(|r| r.sim_b.r200c_kpc = Some(0.0)),
            Box::new(|r| r.sim_b.r200c_kpc = Some(1.0e9)),
            Box::new(|r| r.sim_b.sfr_msun_yr = Some(-0.1)),
            Box::new(|r| r.sim_b.redshift = Some(-0.1)),
            Box::new(|r| r.sim_b.redshift = Some(25.0)),
            Box::new(|r| r.field = " ".to_string()),
            Box::new(|r| r.field = "f".repeat(MAX_COMPARE_FIELD_BYTES + 1)),
            Box::new(|r| r.yaw_deg = Some(f64::NAN)),
            Box::new(|r| r.pitch_deg = Some(5000.0)),
            Box::new(|r| r.half_extent_r200 = 0.0),
            Box::new(|r| r.half_extent_r200 = f64::INFINITY),
            Box::new(|r| r.half_extent_kpc = Some(-5.0)),
            Box::new(|r| r.grid_size = 0),
            Box::new(|r| r.grid_size = MAX_COMPARE_GRID_PARAM + 1),
            Box::new(|r| r.n_radial_bins = 0),
            Box::new(|r| r.phase_bins = 0),
        ];

        for (idx, mutate) in cases.into_iter().enumerate() {
            let mut req = MultiSimCompareRequest::default();
            mutate(&mut req);
            assert!(
                validate_compare_request(&req).is_err(),
                "case {idx} should be rejected"
            );
        }
    }

    #[tokio::test]
    async fn api_compare_endpoints_return_400_for_invalid_payloads() {
        let tmp = crate::test_temp::unique_test_dir("cgs-compare-api-invalid");
        let _ = std::fs::create_dir_all(&tmp);
        let app = build_router(AppState::new(&tmp, &tmp));

        let bad_payloads = [
            serde_json::json!({"sim_a": {"id": ""}}),
            serde_json::json!({"sim_a": {"id": "cgm-1", "m200c_msun": -100.0}}),
            serde_json::json!({"sim_a": {"id": "cgm-1", "r200c_kpc": 0.0}}),
            serde_json::json!({"field": "   "}),
            serde_json::json!({"half_extent_r200": -1.0}),
            serde_json::json!({"grid_size": 0}),
            serde_json::json!({"grid_size": 5000}),
            serde_json::json!({"n_radial_bins": 0}),
            serde_json::json!({"phase_bins": 0}),
            serde_json::json!({"yaw_deg": 9999.0}),
        ];

        for uri in [
            "/api/compare/multisim",
            "/api/compare/multi-sim",
            "/api/compare/dual-volume",
        ] {
            for body in &bad_payloads {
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
                    "expected 400 for {uri} with {body}"
                );
                let j: serde_json::Value =
                    serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes())
                        .unwrap();
                assert!(j["error"].is_string());
            }
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
