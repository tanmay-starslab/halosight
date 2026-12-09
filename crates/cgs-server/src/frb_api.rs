//! Axum HTTP handlers for Wave 47B:
//! - `POST /api/frb/macquart` — Planck18 Macquart relation, $P(\Delta_{\rm DM})$ scatter bands,
//!   and 2D $(f_{\rm IGM}, f_{\rm CGM})$ cosmic baryon partition posterior.
//! - `POST /api/frb/halo-profile` — Multi-sightline free-electron halo ray tracer ($\mathrm{DM}_{\rm halo}$,
//!   Faraday $\mathrm{RM}_{\rm FRB}$, scattering $\tau_{\rm sc}(\nu)$) across $\rho/R_{200} \in [0.05, 3.0]$
//!   for the loaded active `GasSnapshot` and 5 feedback regimes.
//! - `GET /api/frb/catalog` — Curated localized FRB benchmark catalog + BibTeX references.
//! - `POST /api/frb/export` — Publication CSV, ApJ LaTeX `deluxetable`, and BibTeX export.

use crate::AppState;
use axum::{
    extract::State,
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use std::sync::OnceLock;
use cgs_core::frb_tomography::{
    builtin_frb_catalog, compute_halo_profile_analysis, compute_macquart_analysis,
    format_frb_apj_latex, format_frb_csv, frb_bibtex_entries, HaloProfileRequest,
    HaloProfileResult, MacquartAnalysisResult, MacquartRequest,
};
use serde::{Deserialize, Serialize};

/// `POST /api/frb/macquart`
pub async fn frb_macquart_handler(Json(req): Json<MacquartRequest>) -> Response {
    let res = tokio::task::spawn_blocking(move || -> Result<MacquartAnalysisResult, String> {
        compute_macquart_analysis(&req)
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
            Json(serde_json::json!({ "error": format!("FRB Macquart solver failed: {e}") })),
        )
            .into_response(),
    }
}

/// `POST /api/frb/halo-profile`
pub async fn frb_halo_profile_handler(
    State(state): State<AppState>,
    Json(req): Json<HaloProfileRequest>,
) -> Response {
    let loaded = state.loaded.read().ok().and_then(|g| g.clone());
    let res = tokio::task::spawn_blocking(move || -> Result<HaloProfileResult, String> {
        let snap_ref = loaded
            .as_ref()
            .map(|l| (&l.snapshot, &l.index, l.source.as_str()));
        compute_halo_profile_analysis(snap_ref, &req)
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
            Json(serde_json::json!({ "error": format!("FRB halo profiler failed: {e}") })),
        )
            .into_response(),
    }
}

#[derive(Debug, Serialize)]
pub struct FrbCatalogResponse {
    pub count: usize,
    pub surveys: Vec<String>,
    pub catalog: Vec<cgs_core::frb_tomography::LocalizedFrbEntry>,
    pub bibtex: String,
}

const FRB_CATALOG_CACHE_CONTROL: &str = "private, no-cache";

/// `GET /api/frb/catalog`
pub async fn frb_catalog_handler(req_headers: HeaderMap) -> Response {
    static CACHED: OnceLock<(axum::body::Bytes, String)> = OnceLock::new();
    let (bytes, etag) = CACHED.get_or_init(|| {
        let catalog = builtin_frb_catalog();
        let mut surveys: Vec<String> = Vec::new();
        for entry in &catalog {
            if !surveys.contains(&entry.survey) {
                surveys.push(entry.survey.clone());
            }
        }
        let payload = FrbCatalogResponse {
            count: catalog.len(),
            surveys,
            catalog,
            bibtex: frb_bibtex_entries(),
        };
        let raw = serde_json::to_vec(&payload).unwrap_or_else(|_| b"{}".to_vec());
        let etag = crate::compute_sha256_etag(&raw);
        (axum::body::Bytes::from(raw), etag)
    });
    crate::bytes_sha256_etag_response(
        &req_headers,
        bytes.clone(),
        etag,
        FRB_CATALOG_CACHE_CONTROL,
    )
}

#[derive(Debug, Deserialize)]
pub struct FrbExportRequest {
    #[serde(default = "default_f_d")]
    pub f_d: f64,
    #[serde(default = "default_f_feedback")]
    pub f_feedback: f64,
    #[serde(default = "default_dm_host")]
    pub dm_host_rest: f64,
    #[serde(default)]
    pub surveys: Vec<String>,
}

fn default_f_d() -> f64 {
    0.83
}
fn default_f_feedback() -> f64 {
    0.32
}
fn default_dm_host() -> f64 {
    100.0
}

#[derive(Debug, Serialize)]
pub struct FrbExportResponse {
    pub count: usize,
    pub csv: String,
    pub latex: String,
    pub bibtex: String,
}

/// `POST /api/frb/export`
pub async fn frb_export_handler(Json(req): Json<FrbExportRequest>) -> Response {
    if !req.f_d.is_finite() || !req.f_feedback.is_finite() || !req.dm_host_rest.is_finite() {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Export model parameters must be finite" })),
        )
            .into_response();
    }

    let res = tokio::task::spawn_blocking(move || {
        let full = builtin_frb_catalog();
        let selected = if req.surveys.is_empty() {
            full
        } else {
            let allowed: Vec<String> = req
                .surveys
                .iter()
                .map(|s| s.trim().to_ascii_lowercase())
                .collect();
            let filtered: Vec<_> = full
                .iter()
                .filter(|e| allowed.iter().any(|a| e.survey.to_ascii_lowercase() == *a))
                .cloned()
                .collect();
            if filtered.is_empty() { full } else { filtered }
        };
        let csv = format_frb_csv(&selected, req.f_d, req.dm_host_rest);
        let latex = format_frb_apj_latex(&selected, req.f_d, req.f_feedback, req.dm_host_rest);
        let bibtex = frb_bibtex_entries();
        FrbExportResponse {
            count: selected.len(),
            csv,
            latex,
            bibtex,
        }
    })
    .await;

    match res {
        Ok(payload) => (StatusCode::OK, Json(payload)).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("FRB export task failed: {e}") })),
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

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w47b-frb-test"),
        );
        build_router(state)
    }

    fn assert_no_nan_or_inf(val: &serde_json::Value, path: &str) {
        match val {
            serde_json::Value::Number(n) => {
                if let Some(f) = n.as_f64() {
                    assert!(f.is_finite(), "Non-finite number at {path}: {f}");
                }
            }
            serde_json::Value::Array(arr) => {
                for (i, v) in arr.iter().enumerate() {
                    assert_no_nan_or_inf(v, &format!("{path}[{i}]"));
                }
            }
            serde_json::Value::Object(map) => {
                for (k, v) in map {
                    assert_no_nan_or_inf(v, &format!("{path}.{k}"));
                }
            }
            _ => {}
        }
    }

    #[tokio::test]
    async fn api_frb_all_four_endpoints_return_200_and_finite() {
        let app = test_router();

        // 1. POST /api/frb/macquart
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/frb/macquart")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"f_d":0.83,"f_feedback":0.32,"dm_host_rest":100.0}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let j1: serde_json::Value =
            serde_json::from_slice(&r1.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_no_nan_or_inf(&j1, "macquart");
        let dm_z1 = j1["dm_cosmic_z1"].as_f64().unwrap();
        assert!((850.0..=1000.0).contains(&dm_z1));
        assert!((j1["pdf_integral"].as_f64().unwrap() - 1.0).abs() < 1.0e-3);
        assert!(!j1["curve"].as_array().unwrap().is_empty());
        assert!(!j1["posterior"]["grid"].as_array().unwrap().is_empty());

        // 2. POST /api/frb/halo-profile
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/frb/halo-profile")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"log_m200c":12.0,"z_halo":0.0,"freq_ghz":1.0,"n_bins":16,"n_azimuth":8}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        let j2: serde_json::Value =
            serde_json::from_slice(&r2.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_no_nan_or_inf(&j2, "halo_profile");
        assert_eq!(j2["regime_curves"].as_array().unwrap().len(), 5);
        assert_eq!(j2["snapshot_curve"]["bins"].as_array().unwrap().len(), 16);
        assert!(!j2["observed_foreground_points"].as_array().unwrap().is_empty());

        // 3. GET /api/frb/catalog
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/frb/catalog")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::OK);
        let j3: serde_json::Value =
            serde_json::from_slice(&r3.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_no_nan_or_inf(&j3, "catalog");
        assert!(j3["count"].as_u64().unwrap() >= 25);
        assert!(j3["bibtex"].as_str().unwrap().contains("Macquart2020"));

        // 4. POST /api/frb/export
        let r4 = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/frb/export")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"f_d":0.83,"f_feedback":0.32,"dm_host_rest":100.0}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        let j4: serde_json::Value =
            serde_json::from_slice(&r4.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_no_nan_or_inf(&j4, "export");
        assert!(j4["csv"].as_str().unwrap().contains("FRB 20181112A"));
        assert!(j4["latex"].as_str().unwrap().contains("\\begin{deluxetable*}"));
        assert!(j4["bibtex"].as_str().unwrap().contains("Khrykin2024FLIMFLAM"));
    }

    #[tokio::test]
    async fn frb_catalog_handler_supports_rfc9110_etag_and_304() {
        let state = AppState::new(
            crate::test_temp::unique_test_dir("cgs-frb-etag-ui"),
            crate::test_temp::unique_test_dir("cgs-frb-etag-cache"),
        );
        let app = build_router(state);

        // 1. Initial GET -> 200 OK with quoted strong SHA-256 ETag and MISS
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/frb/catalog")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/frb/catalog must emit ETag")
            .to_string();
        assert!(
            etag.starts_with('"') && etag.ends_with('"') && etag.len() == 34,
            "expected quoted 32-hex SHA-256 ETag, got {etag}"
        );
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let j1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        assert!(j1["count"].as_u64().unwrap() >= 25);

        // 2. Conditional GET with exact If-None-Match -> 304 Not Modified with empty body
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/frb/catalog")
                    .header(header::IF_NONE_MATCH, &etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            r2.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        assert_eq!(
            r2.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r2.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        let b2 = r2.into_body().collect().await.unwrap().to_bytes();
        assert!(b2.is_empty(), "304 response must have empty body");

        // 3. Weak If-None-Match -> 304 Not Modified per RFC 9110 §13.1.2
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/frb/catalog")
                    .header(header::IF_NONE_MATCH, format!("W/{etag}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::NOT_MODIFIED);
        assert!(r3.into_body().collect().await.unwrap().to_bytes().is_empty());

        // 4. Non-matching If-None-Match -> 200 OK with MISS and identical ETag
        let r4 = app
            .oneshot(
                Request::builder()
                    .method("GET")
                    .uri("/api/frb/catalog")
                    .header(header::IF_NONE_MATCH, "\"00000000000000000000000000000000\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(
            r4.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        assert_eq!(
            r4.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        let b4 = r4.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(b4, b1);
    }
}
