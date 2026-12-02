//! Axum HTTP handlers for Wave 48A — Lyman-$\alpha$ Resonant-Line Monte Carlo
//! Radiative Transfer (MCRT) & Extended Fluorescent CGM Halo Studio:
//!
//! - `POST /api/lya-mcrt/run-shell`
//! - `POST /api/lya-mcrt/run-snapshot`
//! - `GET  /api/lya-mcrt/benchmarks`
//! - `POST /api/lya-mcrt/export` (CSV, ApJ LaTeX, and ADS BibTeX)

use crate::AppState;
use axum::{
    extract::State,
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::lya_mcrt::{
    builtin_lya_benchmarks, format_lya_mcrt_apj_latex, format_lya_mcrt_csv, run_lya_shell_mcrt,
    run_lya_snapshot_mcrt, LyaMcrtResult, LyaShellRequest, LyaSnapshotRequest,
};
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::sync::Arc;

/// Request payload for `POST /api/lya-mcrt/export`.
#[derive(Debug, Deserialize)]
pub struct LyaExportRequest {
    /// Export format: `"csv"`, `"latex"`, `"bibtex"`, or `"json"` (all three bundled).
    #[serde(default = "default_export_format")]
    pub format: String,
    /// Optional already-computed result from the UI; if omitted, computes from `shell` params.
    #[serde(default)]
    pub result: Option<LyaMcrtResult>,
    #[serde(default)]
    pub shell: Option<LyaShellRequest>,
}

fn default_export_format() -> String {
    "json".to_string()
}

#[derive(Debug, Serialize)]
pub struct LyaExportBundle {
    pub csv: String,
    pub latex: String,
    pub bibtex: String,
    pub filename_csv: String,
    pub filename_tex: String,
}

/// `POST /api/lya-mcrt/run-shell` — Run `rayon`-parallelized Ly$\alpha$ MCRT through an
/// expanding/infalling/static shell or clumpy multiphase CGM inside `spawn_blocking`.
pub async fn lya_mcrt_run_shell_handler(Json(req): Json<LyaShellRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || run_lya_shell_mcrt(&req)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Ly-alpha MCRT shell task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/lya-mcrt/run-snapshot` — Extract radial $n_{\rm HI}(r)$, $T(r)$, $v_r(r)$ shells
/// from the active CGS 3D `GasSnapshot` and run Ly$\alpha$ MCRT inside `spawn_blocking`.
pub async fn lya_mcrt_run_snapshot_handler(
    State(state): State<AppState>,
    Json(req): Json<LyaSnapshotRequest>,
) -> Response {
    let loaded = if let Some(oid) = req.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty())
    {
        state
            .get_or_build_object_snapshot_async(oid, req.scale.as_deref(), req.suite.as_deref(), None)
            .await
    } else if let Some(existing) = state.loaded.read().ok().and_then(|g| g.clone()) {
        existing
    } else {
        state
            .get_or_build_object_snapshot_async(
                "native-tng50-472",
                Some("CGM"),
                Some("TNG50-1"),
                Some(320.0),
            )
            .await
    };

    let res = tokio::task::spawn_blocking(move || run_lya_snapshot_mcrt(&loaded.snapshot, &req)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(json!({ "error": format!("Ly-alpha MCRT snapshot task failed: {e}") })),
        )
            .into_response(),
    }
}

/// `GET /api/lya-mcrt/benchmarks` — Return Izotov+18 / Flury+22 LzLCS LyC leakers,
/// VLT/MUSE (Leclercq+17; Wisotzki+18) & Keck/KCWI extended halo profiles, and BibTeX.
pub async fn lya_mcrt_benchmarks_handler() -> impl IntoResponse {
    (StatusCode::OK, Json(builtin_lya_benchmarks()))
}

/// `POST /api/lya-mcrt/export` — Export emergent Ly$\alpha$ MCRT spectrum as CSV, ApJ LaTeX,
/// and ADS BibTeX.
pub async fn lya_mcrt_export_handler(Json(req): Json<LyaExportRequest>) -> Response {
    let fmt = req.format.trim().to_ascii_lowercase();
    let result = match req.result {
        Some(r) => Ok(Arc::new(r)),
        None => {
            let shell_req = req.shell.unwrap_or_default();
            tokio::task::spawn_blocking(move || run_lya_shell_mcrt(&shell_req).map(Arc::new))
                .await
                .unwrap_or_else(|e| Err(format!("Export task failed: {e}")))
        }
    };

    let res = match result {
        Ok(r) => r,
        Err(msg) => {
            return (StatusCode::BAD_REQUEST, Json(json!({ "error": msg }))).into_response();
        }
    };

    let csv = format_lya_mcrt_csv(&res);
    let latex = format_lya_mcrt_apj_latex(&res);
    let bibtex = builtin_lya_benchmarks().bibtex;

    match fmt.as_str() {
        "csv" => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("text/csv; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-lya-mcrt-spectrum.csv\""),
            );
            (StatusCode::OK, headers, csv).into_response()
        }
        "latex" | "tex" => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/x-tex; charset=utf-8"),
            );
            headers.insert(
                header::CONTENT_DISPOSITION,
                HeaderValue::from_static("attachment; filename=\"cgs-lya-mcrt-table.tex\""),
            );
            (StatusCode::OK, headers, latex).into_response()
        }
        "bibtex" | "bib" => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/x-bibtex; charset=utf-8"),
            );
            (StatusCode::OK, headers, bibtex).into_response()
        }
        _ => (
            StatusCode::OK,
            Json(LyaExportBundle {
                csv,
                latex,
                bibtex,
                filename_csv: "cgs-lya-mcrt-spectrum.csv".into(),
                filename_tex: "cgs-lya-mcrt-table.tex".into(),
            }),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::{
        body::Body,
        http::{Request, StatusCode},
    };
    use cgs_core::lya_mcrt::{LyaBenchmarksBundle, LyaMcrtResult};
    use http_body_util::BodyExt;
    use serde_json::{json, Value};
    use tower::ServiceExt;

    fn test_state() -> AppState {
        AppState::new(
            crate::test_temp::unique_test_dir("cgs-lya-mcrt-test-ui"),
            crate::test_temp::unique_test_dir("cgs-lya-mcrt-test-cache"),
        )
    }

    fn assert_no_nan_or_inf(v: &Value) {
        match v {
            Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Found non-finite JSON number: {f}");
                }
            }
            Value::Array(arr) => {
                for item in arr {
                    assert_no_nan_or_inf(item);
                }
            }
            Value::Object(map) => {
                for val in map.values() {
                    assert_no_nan_or_inf(val);
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn lya_mcrt_all_four_routes_return_200_and_finite_physics() {
        let app = build_router(test_state());

        // 1. POST /api/lya-mcrt/run-shell
        let shell_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lya-mcrt/run-shell")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "preset": "outflow_starburst",
                            "log_nhi": 19.4,
                            "temp_k": 10000.0,
                            "v_exp_kms": 150.0,
                            "tau_dust": 0.2,
                            "n_photons": 1500,
                            "seed": 48001
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(shell_resp.status(), StatusCode::OK);
        let shell_bytes = shell_resp.into_body().collect().await.unwrap().to_bytes();
        let shell_val: Value = serde_json::from_slice(&shell_bytes).unwrap();
        assert_no_nan_or_inf(&shell_val);
        let shell_res: LyaMcrtResult = serde_json::from_value(shell_val).unwrap();
        assert!(shell_res.blue_to_red_ratio < 0.8);
        assert!(shell_res.f_esc_lya > 0.0 && shell_res.f_esc_lya <= 1.0);

        // 2. POST /api/lya-mcrt/run-snapshot
        let snap_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lya-mcrt/run-snapshot")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "object_id": "native-tng50-472",
                            "scale": "CGM",
                            "suite": "TNG50-1",
                            "n_shells": 10,
                            "n_photons": 1200,
                            "seed": 48002
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(snap_resp.status(), StatusCode::OK);
        let snap_bytes = snap_resp.into_body().collect().await.unwrap().to_bytes();
        let snap_val: Value = serde_json::from_slice(&snap_bytes).unwrap();
        assert_no_nan_or_inf(&snap_val);
        let snap_res: LyaMcrtResult = serde_json::from_value(snap_val).unwrap();
        assert_eq!(snap_res.mode, "snapshot");
        assert_eq!(snap_res.radial_shells.len(), 10);

        // 3. GET /api/lya-mcrt/benchmarks
        let bench_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/lya-mcrt/benchmarks")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bench_resp.status(), StatusCode::OK);
        let bench_bytes = bench_resp.into_body().collect().await.unwrap().to_bytes();
        let bench_val: Value = serde_json::from_slice(&bench_bytes).unwrap();
        assert_no_nan_or_inf(&bench_val);
        let bench: LyaBenchmarksBundle = serde_json::from_value(bench_val).unwrap();
        assert!(bench.lyc_leakers.len() >= 10);
        assert!(bench.bibtex.contains("@ARTICLE{Neufeld1990"));

        // 4. POST /api/lya-mcrt/export (JSON bundle with CSV, LaTeX, BibTeX)
        let exp_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/lya-mcrt/export")
                    .header("content-type", "application/json")
                    .body(Body::from(
                        json!({
                            "format": "json",
                            "result": shell_res
                        })
                        .to_string(),
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(exp_resp.status(), StatusCode::OK);
        let exp_bytes = exp_resp.into_body().collect().await.unwrap().to_bytes();
        let exp_val: Value = serde_json::from_slice(&exp_bytes).unwrap();
        assert!(exp_val["csv"].as_str().unwrap().contains("velocity_kms,flux_norm"));
        assert!(exp_val["latex"].as_str().unwrap().contains("\\begin{deluxetable}"));
        assert!(exp_val["bibtex"].as_str().unwrap().contains("@ARTICLE{Verhamme2015"));
    }
}
