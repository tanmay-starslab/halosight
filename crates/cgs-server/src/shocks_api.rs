//! Axum HTTP handlers for Wave 36B:
//! - `POST /api/shocks/analyze`: 3D Rankine-Hugoniot Shock Finder & Kang+07 Dissipation
//! - `POST /api/rps/analyze`: Gunn & Gott (1972) Ram-Pressure Stripping (Jellyfish) Lab
//! - `POST /api/xray/cavities`: $\beta$-Model / Unsharp-Masked AGN X-Ray Cavity Detector
//!
//! All heavy numerical compute runs inside `tokio::task::spawn_blocking`.

use crate::AppState;
use axum::{
    extract::State,
    http::StatusCode,
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::shocks::{
    analyze_rps, analyze_shocks, build_demo_cgm_outflow_snapshot, build_demo_icm_merger_snapshot,
    build_demo_jellyfish_snapshot, detect_demo_cluster_cavities, detect_xray_cavities_from_snapshot,
    RpsAnalysisRequest, RpsAnalysisResult, ShockAnalysisRequest, ShockAnalysisResult,
    XrayCavityRequest, XrayCavityResult,
};

/// `POST /api/shocks/analyze`
pub async fn shocks_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<ShockAnalysisRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<ShockAnalysisResult, String> {
        let preset_norm = req
            .preset
            .as_deref()
            .unwrap_or("active")
            .trim()
            .to_ascii_lowercase();
        match preset_norm.as_str() {
            "demo_icm_merger" | "icm_merger" | "icm" => {
                let snap = build_demo_icm_merger_snapshot();
                Ok(analyze_shocks(&snap, None, &req, "Demo ICM Merger"))
            }
            "demo_cgm_outflow" | "cgm_outflow" | "cgm" => {
                let snap = build_demo_cgm_outflow_snapshot();
                Ok(analyze_shocks(&snap, None, &req, "Demo CGM Outflow"))
            }
            _ => {
                if let Some(active) = loaded {
                    let src = format!("Active Snapshot ({})", active.source);
                    Ok(analyze_shocks(&active.snapshot, Some(&active.index), &req, &src))
                } else {
                    let snap = build_demo_icm_merger_snapshot();
                    Ok(analyze_shocks(
                        &snap,
                        None,
                        &req,
                        "Demo ICM Merger (no local snapshot loaded)",
                    ))
                }
            }
        }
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
            Json(serde_json::json!({ "error": format!("Shock finder worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/rps/analyze`
pub async fn rps_analyze_handler(
    State(state): State<AppState>,
    Json(req): Json<RpsAnalysisRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<RpsAnalysisResult, String> {
        let preset_norm = req
            .preset
            .as_deref()
            .unwrap_or("active")
            .trim()
            .to_ascii_lowercase();
        match preset_norm.as_str() {
            "demo_jellyfish" | "jellyfish" | "demo" => {
                let snap = build_demo_jellyfish_snapshot();
                Ok(analyze_rps(&snap, &req, "Demo Jellyfish Galaxy"))
            }
            _ => {
                if let Some(active) = loaded {
                    let src = format!("Active Snapshot ({})", active.source);
                    Ok(analyze_rps(&active.snapshot, &req, &src))
                } else {
                    let snap = build_demo_jellyfish_snapshot();
                    Ok(analyze_rps(
                        &snap,
                        &req,
                        "Demo Jellyfish (no local snapshot loaded)",
                    ))
                }
            }
        }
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
            Json(serde_json::json!({ "error": format!("RPS analyzer worker failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/xray/cavities`
pub async fn xray_cavities_handler(
    State(state): State<AppState>,
    Json(req): Json<XrayCavityRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<XrayCavityResult, String> {
        let preset_norm = req
            .preset
            .as_deref()
            .unwrap_or("active")
            .trim()
            .to_ascii_lowercase();
        match preset_norm.as_str() {
            "demo_cluster_cavities" | "cluster_cavities" | "demo" => {
                Ok(detect_demo_cluster_cavities(&req))
            }
            _ => {
                if let Some(active) = loaded {
                    let src = format!("Active Snapshot ({})", active.source);
                    Ok(detect_xray_cavities_from_snapshot(&active.snapshot, &req, &src))
                } else {
                    let mut out = detect_demo_cluster_cavities(&req);
                    out.source_label = "Demo Cool-Core Cluster (no local snapshot loaded)".to_string();
                    Ok(out)
                }
            }
        }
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
            Json(serde_json::json!({ "error": format!("X-ray cavity detector failed: {e}") })),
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

    #[tokio::test]
    async fn api_shocks_rps_and_xray_cavities_endpoints_work() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-shocks-api-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::create_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);
        let app = build_router(state);

        // 1. POST /api/shocks/analyze (demo_icm_merger)
        let resp1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/shocks/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"preset":"demo_icm_merger","map_size":64}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&resp1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(j1["num_shock_cells"].as_u64().unwrap() > 20);
        assert!(j1["e_diss_total_erg_s"].as_f64().unwrap() > 0.0);
        assert_eq!(j1["map_size"].as_u64().unwrap(), 64);
        assert_eq!(j1["mach_map"].as_array().unwrap().len(), 64 * 64);

        // 2. POST /api/rps/analyze (demo_jellyfish + custom wind override)
        let resp2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/rps/analyze")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"demo_jellyfish","n_env_cm3":0.0025,"v_rel_kms":1400.0}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&resp2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!((j2["v_rel_kms"].as_f64().unwrap() - 1400.0).abs() < 1e-6);
        assert!(j2["r_strip_kpc"].as_f64().unwrap() > 0.0);
        assert!(j2["f_strip"].as_f64().unwrap() > 0.3);
        assert!(j2["tail_alignment_cos"].as_f64().unwrap() > 0.7);

        // 3. POST /api/xray/cavities (demo_cluster_cavities)
        let resp3 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/xray/cavities")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"preset":"demo_cluster_cavities","sigma_thresh":2.5,"map_size":128}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::OK);
        let j3: serde_json::Value =
            serde_json::from_slice(&resp3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(j3["map_size"].as_u64().unwrap(), 128);
        assert_eq!(j3["cavities"].as_array().unwrap().len(), 2);
        assert!(j3["total_enthalpy_erg"].as_f64().unwrap() > 1.0e59);
        assert!(j3["total_jet_power_erg_s"].as_f64().unwrap() > 1.0e44);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
