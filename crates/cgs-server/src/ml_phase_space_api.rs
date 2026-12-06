//! Axum HTTP handlers for Wave 51A (GitHub Issue #202) — Astrophysical ML Phase-Space
//! Clustering, PCA / Diffusion Manifold Embedding & Bayesian Anomaly Detection Studio:
//! - `POST /api/ml/cluster`: Unsupervised phase-space clustering (k-Means++, GMM EM, DBSCAN),
//!   exact Jacobi PCA + Landmark Spectral Diffusion Manifold embedding, per-cluster astrophysics
//!   summaries, convex hulls, and inline Isolation Forest + Hogg/Bovy/Lang (2010) anomaly scores.
//! - `POST /api/ml/anomalies`: Dedicated Isolation Forest + Bayesian outlier-corrected probability
//!   model returning ranked top anomalies with 3D positions & physical reason tags.
//! - `POST /api/ml/export`: Downloadable CSV or publication-grade ApJ `deluxetable*` LaTeX export.
//!
//! All heavy numerical compute executes inside `tokio::task::spawn_blocking`.

use crate::{AppState, LoadedSnapshot};
use axum::{
    extract::State,
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::ml_phase_space::{
    extract_samples_from_snapshot, format_ml_apj_latex, format_ml_csv,
    generate_synthetic_ml_dataset, run_ml_anomaly_detection, run_ml_cluster_analysis,
    GasFeatureSample, MlAnomalyRequest, MlClusterRequest, MlClusterResult, MlDatasetPreset,
};
use serde::Deserialize;
use std::sync::Arc;

async fn pre_resolve_ml_object_snapshot(
    state: &AppState,
    loaded_active: &Option<Arc<LoadedSnapshot>>,
    preset: MlDatasetPreset,
    object_id: Option<&str>,
    scale: Option<&str>,
    suite: Option<&str>,
    box_size_kpc: Option<f64>,
) -> Option<Arc<LoadedSnapshot>> {
    if preset != MlDatasetPreset::ActiveSnapshot || loaded_active.is_some() {
        return None;
    }
    let oid = object_id.map(str::trim).filter(|s| !s.is_empty())?;
    Some(
        state
            .get_or_build_object_snapshot_async(oid, scale, suite, box_size_kpc)
            .await,
    )
}

#[allow(clippy::too_many_arguments)]
fn resolve_samples_for_ml(
    loaded_active: Option<Arc<LoadedSnapshot>>,
    object_snap: Option<Arc<LoadedSnapshot>>,
    preset: MlDatasetPreset,
    max_samples: usize,
    seed: u64,
    object_id: Option<&str>,
) -> (Vec<GasFeatureSample>, f64, String) {
    if preset == MlDatasetPreset::ActiveSnapshot {
        if let Some(active) = loaded_active {
            let snap = &active.snapshot;
            let samples = extract_samples_from_snapshot(snap, max_samples, seed);
            let rvir = snap.meta.rvir_kpc.max(snap.meta.view_extent_kpc() * 0.25).max(1.0);
            let label = format!("Active Snapshot ({})", active.source);
            if samples.len() >= 12 {
                return (samples, rvir, label);
            }
        }
        if let Some(cached) = object_snap {
            let oid = object_id.map(str::trim).unwrap_or("object");
            let snap = &cached.snapshot;
            let samples = extract_samples_from_snapshot(snap, max_samples, seed);
            let rvir = snap.meta.rvir_kpc.max(snap.meta.view_extent_kpc() * 0.25).max(1.0);
            let label = format!("Active Object ({oid})");
            if samples.len() >= 12 {
                return (samples, rvir, label);
            }
        }
        return generate_synthetic_ml_dataset(
            MlDatasetPreset::CgmMultiphase,
            max_samples,
            0.035,
            seed,
        );
    }

    generate_synthetic_ml_dataset(preset, max_samples, 0.035, seed)
}

/// `POST /api/ml/cluster`
pub async fn ml_cluster_handler(
    State(state): State<AppState>,
    Json(req): Json<MlClusterRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = pre_resolve_ml_object_snapshot(
        &state,
        &loaded,
        req.preset,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let res = tokio::task::spawn_blocking(move || {
        let (samples, rvir, source_label) = resolve_samples_for_ml(
            loaded,
            object_snap,
            req.preset,
            req.max_samples,
            req.seed,
            req.object_id.as_deref(),
        );
        run_ml_cluster_analysis(&samples, source_label, rvir, &req)
    })
    .await;

    match res {
        Ok(Ok(out)) => (StatusCode::OK, Json(out)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ML clustering task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/ml/anomalies`
pub async fn ml_anomalies_handler(
    State(state): State<AppState>,
    Json(req): Json<MlAnomalyRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = pre_resolve_ml_object_snapshot(
        &state,
        &loaded,
        req.preset,
        req.object_id.as_deref(),
        req.scale.as_deref(),
        req.suite.as_deref(),
        req.box_size_kpc,
    )
    .await;

    let res = tokio::task::spawn_blocking(move || {
        let (samples, _rvir, source_label) = resolve_samples_for_ml(
            loaded,
            object_snap,
            req.preset,
            req.max_samples,
            req.seed,
            req.object_id.as_deref(),
        );
        run_ml_anomaly_detection(&samples, source_label, &req)
    })
    .await;

    match res {
        Ok(Ok(out)) => (StatusCode::OK, Json(out)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("ML anomaly detection task failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub struct MlExportRequest {
    /// `"csv"` or `"latex"` (ApJ `deluxetable*`).
    #[serde(default = "default_export_format")]
    pub format: String,
    /// Optional already-computed cluster result to format without recomputing.
    #[serde(default)]
    pub result: Option<MlClusterResult>,
    /// Optional cluster request to execute if `result` is not provided.
    #[serde(default)]
    pub cluster_request: Option<MlClusterRequest>,
}

fn default_export_format() -> String {
    "csv".to_string()
}

/// `POST /api/ml/export`
pub async fn ml_export_handler(
    State(state): State<AppState>,
    Json(req): Json<MlExportRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let object_snap = if req.result.is_none() {
        if let Some(ref cr) = req.cluster_request {
            pre_resolve_ml_object_snapshot(
                &state,
                &loaded,
                cr.preset,
                cr.object_id.as_deref(),
                cr.scale.as_deref(),
                cr.suite.as_deref(),
                cr.box_size_kpc,
            )
            .await
        } else {
            None
        }
    } else {
        None
    };
    let format = req.format.trim().to_ascii_lowercase();

    let res = tokio::task::spawn_blocking(
        move || -> Result<(String, &'static str, &'static str), String> {
            let computed = match (req.result, req.cluster_request) {
                (Some(r), _) => r,
                (None, Some(cr)) => {
                    let (samples, rvir, source_label) = resolve_samples_for_ml(
                        loaded,
                        object_snap,
                        cr.preset,
                        cr.max_samples,
                        cr.seed,
                        cr.object_id.as_deref(),
                    );
                    run_ml_cluster_analysis(&samples, source_label, rvir, &cr)?
                }
                (None, None) => {
                    let cr = MlClusterRequest::default();
                    let (samples, rvir, source_label) = resolve_samples_for_ml(
                        loaded,
                        None,
                        cr.preset,
                        cr.max_samples,
                        cr.seed,
                        None,
                    );
                    run_ml_cluster_analysis(&samples, source_label, rvir, &cr)?
                }
            };

            match format.as_str() {
                "csv" => Ok((
                    format_ml_csv(&computed),
                    "text/csv; charset=utf-8",
                    "cgs_ml_phase_space_clusters.csv",
                )),
                "latex" | "tex" | "apj" => Ok((
                    format_ml_apj_latex(&computed),
                    "text/plain; charset=utf-8",
                    "cgs_ml_phase_space_clusters.tex",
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
            Json(serde_json::json!({ "error": format!("ML export task failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use tower::ServiceExt;

    fn test_router() -> axum::Router {
        let state = AppState::new("nonexistent-ui-dir", crate::test_temp::unique_test_dir("cgs-w51a-test"));
        build_router(state)
    }

    fn assert_json_all_finite(val: &serde_json::Value) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Non-finite number found in JSON: {f}");
                }
            }
            serde_json::Value::Array(arr) => {
                for item in arr {
                    assert_json_all_finite(item);
                }
            }
            serde_json::Value::Object(map) => {
                for v in map.values() {
                    assert_json_all_finite(v);
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn test_api_ml_cluster_anomalies_and_export_routes() {
        let app = test_router();

        // 1. POST /api/ml/cluster (k-Means++, GMM, DBSCAN)
        for algo in ["k_means", "gmm", "dbscan"] {
            let payload = serde_json::json!({
                "algorithm": algo,
                "preset": "cgm_multiphase",
                "scaling": "z_score",
                "k": 3,
                "auto_k": true,
                "max_samples": 260,
                "outlier_prior": 0.05,
                "seed": 5101
            });
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ml/cluster")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "algo {algo} failed");
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
            assert_json_all_finite(&json);
            assert!(json["clusters"].as_array().unwrap().len() >= 2);
            assert_eq!(json["points"].as_array().unwrap().len(), 260);
            assert!(!json["top_anomalies"].as_array().unwrap().is_empty());
        }

        // 2. POST /api/ml/anomalies
        let anom_payload = serde_json::json!({
            "preset": "cgm_multiphase",
            "scaling": "robust_iqr",
            "max_samples": 260,
            "outlier_prior": 0.05,
            "outlier_sigma": 4.0,
            "n_trees": 64,
            "top_k": 20,
            "seed": 5101
        });
        let resp_anom = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/ml/anomalies")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(anom_payload.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_anom.status(), StatusCode::OK);
        let j_anom: serde_json::Value = serde_json::from_slice(
            &resp_anom.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_json_all_finite(&j_anom);
        assert_eq!(j_anom["top_anomalies"].as_array().unwrap().len(), 20);
        assert!(j_anom["flagged_count"].as_u64().unwrap() >= 5);

        // 3. POST /api/ml/export (CSV & ApJ LaTeX)
        for (fmt, expected_substr) in [("csv", "bayesian_outlier_prob"), ("latex", r"\begin{deluxetable*}")] {
            let exp_payload = serde_json::json!({
                "format": fmt,
                "cluster_request": {
                    "algorithm": "gmm",
                    "preset": "cgm_multiphase",
                    "max_samples": 200,
                    "seed": 5101
                }
            });
            let resp_exp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/ml/export")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(exp_payload.to_string()))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(resp_exp.status(), StatusCode::OK, "export {fmt} failed");
            let text = String::from_utf8(
                resp_exp
                    .into_body()
                    .collect()
                    .await
                    .unwrap()
                    .to_bytes()
                    .to_vec(),
            )
            .unwrap();
            assert!(text.contains(expected_substr), "export {fmt} missing {expected_substr}");
        }
    }
}
