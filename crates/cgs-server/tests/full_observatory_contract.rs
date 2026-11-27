//! Wave 57C — Full-Observatory Axum API Contract Regression Suite (`Closes #242`).
//!
//! Boots the real `build_router(AppState)` in-process (backed by a lightweight synthetic
//! CGM snapshot) and systematically exercises 55+ major GET and POST observatory routes across
//! Waves 1–56 via `tower::ServiceExt::oneshot`, verifying:
//! 1. `HTTP 200 OK` status code on every valid observatory endpoint.
//! 2. Valid UTF-8 JSON payloads with strictly zero `NaN` / `Infinity` numeric leaks.
//! 3. Generous CI-safe latency bounds (`< 5.0 s` per route even in debug builds).
//! 4. Security & error contract: path traversal and invalid identifiers on file/cache routes
//!    always return `400` / `403` / `404` and never `500 Internal Server Error`.

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use cgs_core::GasSnapshot;
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::path::PathBuf;
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

/// Generous CI-safe per-route latency ceiling for unoptimized debug test binaries.
const MAX_ROUTE_LATENCY_MS: f64 = 5_000.0;

fn unique_temp_cache_dir(label: &str) -> PathBuf {
    let nanos = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .expect("system clock after epoch")
        .as_nanos();
    let dir = std::env::temp_dir().join(format!(
        "cgs_w57c_contract_{label}_{}_{nanos}",
        std::process::id()
    ));
    std::fs::create_dir_all(&dir).expect("create temp contract test cache dir");
    dir
}

fn build_demo_app(label: &str) -> (Router, PathBuf) {
    let cache_dir = unique_temp_cache_dir(label);
    let state = AppState::new("nonexistent-ui-dir", &cache_dir);
    let demo_snap =
        GasSnapshot::load_preset("demo-cgm", Some(2_048)).expect("demo-cgm preset must load");
    state.load_snapshot_blocking(demo_snap, "demo-cgm".to_string());
    (build_router(state), cache_dir)
}

/// Recursively audit a parsed JSON payload for non-finite numeric leaks (`NaN`/`Inf`).
fn assert_json_no_nan_or_inf(route: &str, value: &Value, path: &str) {
    match value {
        Value::Number(n) => {
            if let Some(f) = n.as_f64() {
                assert!(
                    f.is_finite(),
                    "route {route} emitted non-finite number at {path}: {n}"
                );
            }
        }
        Value::String(s) => {
            let trimmed = s.trim();
            assert!(
                !matches!(
                    trimmed,
                    "NaN" | "-NaN" | "Infinity" | "-Infinity" | "inf" | "-inf"
                ),
                "route {route} emitted non-finite numeric sentinel string at {path}: {s:?}"
            );
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                let child_path = format!("{path}[{idx}]");
                assert_json_no_nan_or_inf(route, item, &child_path);
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                let child_path = format!("{path}.{k}");
                assert_json_no_nan_or_inf(route, v, &child_path);
            }
        }
        Value::Null | Value::Bool(_) => {}
    }
}

async fn send_json_request(
    app: &Router,
    method: Method,
    uri: &str,
    payload: Option<Value>,
) -> (StatusCode, Value, f64) {
    let t0 = Instant::now();
    let mut builder = Request::builder().method(method.clone()).uri(uri);
    let body = if let Some(val) = payload {
        builder = builder.header(header::CONTENT_TYPE, "application/json");
        Body::from(val.to_string())
    } else {
        Body::empty()
    };
    let req = builder
        .body(body)
        .unwrap_or_else(|e| panic!("failed to build request {method} {uri}: {e}"));

    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("oneshot failed for {method} {uri}: {e}"));
    let status = resp.status();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("failed to collect response body for {method} {uri}: {e}"))
        .to_bytes();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let raw_str = std::str::from_utf8(&bytes).unwrap_or_else(|e| {
        panic!("non-UTF-8 response from {method} {uri} (status {status}): {e}")
    });
    assert!(
        !raw_str.contains(":NaN")
            && !raw_str.contains(":Infinity")
            && !raw_str.contains(":-Infinity"),
        "route {method} {uri} contained raw non-finite JSON token"
    );

    let json_val: Value = serde_json::from_str(raw_str).unwrap_or_else(|e| {
        let preview: String = raw_str.chars().take(240).collect();
        panic!(
            "invalid JSON from {method} {uri} (status {status}): {e}\nbody preview: {preview}"
        );
    });

    (status, json_val, elapsed_ms)
}

#[tokio::test]
async fn full_observatory_get_routes_contract() {
    let (app, cache_dir) = build_demo_app("get_routes");

    // 37 major observatory GET routes spanning Waves 1–56
    let get_routes: &[&str] = &[
        "/api/health",
        "/api/telemetry",
        "/api/perf/telemetry",
        "/api/stats",
        "/api/chat/status",
        "/api/catalogs",
        "/api/catalog/columns",
        "/api/ions",
        "/api/emission-lines",
        "/api/cloudy/models",
        "/api/obs/surveys",
        "/api/archive/providers",
        "/api/import/formats",
        "/api/spectra/finder-presets",
        "/api/voigt/line-catalog",
        "/api/bayesian/presets",
        "/api/agn/benchmarks",
        "/api/gw/benchmarks",
        "/api/starforge/presets",
        "/api/xrism/benchmarks",
        "/api/dust-pol/benchmarks",
        "/api/sps/benchmarks",
        "/api/proto-disk/benchmarks",
        "/api/transients/benchmarks",
        "/api/cr/benchmarks",
        "/api/chem/benchmarks",
        "/api/lya-mcrt/benchmarks",
        "/api/igm/benchmarks",
        "/api/frb/catalog",
        "/api/outflows/benchmarks",
        "/api/dm/sparc-benchmarks",
        "/api/substructure/benchmarks",
        "/api/notebook/status",
        "/api/notebook/snippets",
        "/api/tng/cache",
        "/api/tng/simulations",
        "/api/tng/search-fields",
        "/api/vo/samp/status",
        "/api/remote/status",
    ];

    for &uri in get_routes {
        let (status, val, elapsed_ms) = send_json_request(&app, Method::GET, uri, None).await;
        assert_eq!(
            status,
            StatusCode::OK,
            "GET {uri} returned {status} instead of 200 OK; body: {val}"
        );
        assert!(
            val.is_object() || val.is_array(),
            "GET {uri} expected JSON object/array, got {val}"
        );
        assert_json_no_nan_or_inf(&format!("GET {uri}"), &val, "$");
        assert!(
            elapsed_ms < MAX_ROUTE_LATENCY_MS,
            "GET {uri} exceeded latency ceiling ({elapsed_ms:.1} ms >= {MAX_ROUTE_LATENCY_MS:.0} ms)"
        );
    }

    // Verify rolling latency tracker recorded our requests on /api/perf/telemetry
    let (status, perf_val, _) =
        send_json_request(&app, Method::GET, "/api/perf/telemetry", None).await;
    assert_eq!(status, StatusCode::OK);
    let tracked = perf_val["total_tracked_requests"].as_u64().unwrap_or(0);
    assert!(
        tracked >= 20,
        "expected latency tracker to record >= 20 API calls, got {tracked}"
    );

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn full_observatory_post_routes_contract() {
    let (app, cache_dir) = build_demo_app("post_routes");

    // 19 representative compute POST routes spanning Waves 1–56 (compact CI-safe parameters)
    let post_routes: Vec<(&str, Value)> = vec![
        ("/api/perf/benchmark", json!({ "n_cells": 2048 })),
        ("/api/perf/hdf5-plan", json!({})),
        (
            "/api/volume/svo-manifest",
            json!({
                "max_depth": 2,
                "brick_size": 8,
                "slice_res": 32,
                "compare_origin_pinned": false
            }),
        ),
        (
            "/api/ml/cluster",
            json!({
                "preset": "cgm_multiphase",
                "algorithm": "k_means",
                "k": 3,
                "auto_k": false,
                "max_samples": 120,
                "n_trees": 16
            }),
        ),
        (
            "/api/dust-pol/synthesize",
            json!({ "map_size": 24, "los_steps": 16 }),
        ),
        (
            "/api/sps/mock-image",
            json!({
                "image_size": 32,
                "n_radial_bins": 6,
                "apply_psf": true,
                "apply_noise": false
            }),
        ),
        (
            "/api/spectra/blind-find",
            json!({
                "preset": "cos_ovi_civ",
                "auto_deblend_top": false
            }),
        ),
        ("/api/gw/analyze", json!({})),
        ("/api/xrism/spectrum", json!({})),
        ("/api/agn/sed", json!({})),
        ("/api/starforge/analyze", json!({})),
        ("/api/frb/macquart", json!({})),
        ("/api/igm/lya-p1d", json!({})),
        ("/api/outflows/analyze", json!({})),
        ("/api/dm-halos/analyze", json!({})),
        ("/api/substructure/analyze", json!({})),
        ("/api/cr/transport", json!({})),
        ("/api/chem/evolve", json!({})),
        ("/api/mhd/analyze", json!({})),
        (
            "/api/proto-disk/synthesize",
            json!({ "preset": "hd163296", "grid_size": 48, "n_radial": 64 }),
        ),
        (
            "/api/proto-disk/export",
            json!({
                "format": "csv",
                "params": { "preset": "hd163296", "grid_size": 48, "n_radial": 64 }
            }),
        ),
        (
            "/api/transients/lightcurve",
            json!({ "kind": "kilonova", "n_points": 48 }),
        ),
        (
            "/api/transients/snr-feedback",
            json!({ "use_snapshot_ism": true, "n_points": 48 }),
        ),
        (
            "/api/transients/export",
            json!({
                "format": "csv",
                "lightcurve": { "kind": "sn_ia", "n_points": 32 },
                "snr": { "use_snapshot_ism": true, "n_points": 32 }
            }),
        ),
    ];

    for (uri, payload) in post_routes {
        let (status, val, elapsed_ms) =
            send_json_request(&app, Method::POST, uri, Some(payload)).await;
        assert_eq!(
            status,
            StatusCode::OK,
            "POST {uri} returned {status} instead of 200 OK; body: {val}"
        );
        assert!(
            val.is_object(),
            "POST {uri} expected JSON object, got {val}"
        );
        assert_json_no_nan_or_inf(&format!("POST {uri}"), &val, "$");
        assert!(
            elapsed_ms < MAX_ROUTE_LATENCY_MS,
            "POST {uri} exceeded latency ceiling ({elapsed_ms:.1} ms >= {MAX_ROUTE_LATENCY_MS:.0} ms)"
        );
    }

    // Wave 58C: Pure-Rust Arrow IPC Columnar export -> inspect binary round-trip contract
    let t_exp = Instant::now();
    let exp_req = Request::builder()
        .method(Method::POST)
        .uri("/api/import/columnar/export")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            json!({ "max_rows": 512, "batch_rows": 256 }).to_string(),
        ))
        .unwrap();
    let exp_resp = app.clone().oneshot(exp_req).await.unwrap();
    assert_eq!(exp_resp.status(), StatusCode::OK);
    let exp_ct = exp_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        exp_ct.contains("application/vnd.apache.arrow.stream"),
        "expected Arrow IPC content-type, got {exp_ct:?}"
    );
    let rows_hdr: u64 = exp_resp
        .headers()
        .get("x-cgs-columnar-rows")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .expect("missing X-CGS-Columnar-Rows header");
    let cols_hdr: u64 = exp_resp
        .headers()
        .get("x-cgs-columnar-cols")
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse().ok())
        .expect("missing X-CGS-Columnar-Cols header");
    assert_eq!(rows_hdr, 512);
    assert!(cols_hdr >= 14);
    let arrow_bytes = exp_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(arrow_bytes.starts_with(b"CGSARROW"));
    assert!(t_exp.elapsed().as_secs_f64() * 1000.0 < MAX_ROUTE_LATENCY_MS);

    let t_insp = Instant::now();
    let insp_req = Request::builder()
        .method(Method::POST)
        .uri("/api/import/columnar/inspect")
        .header(header::CONTENT_TYPE, "application/vnd.apache.arrow.stream")
        .body(Body::from(arrow_bytes))
        .unwrap();
    let insp_resp = app.clone().oneshot(insp_req).await.unwrap();
    assert_eq!(insp_resp.status(), StatusCode::OK);
    let insp_bytes = insp_resp.into_body().collect().await.unwrap().to_bytes();
    let insp_val: Value = serde_json::from_slice(&insp_bytes).unwrap();
    assert_json_no_nan_or_inf("POST /api/import/columnar/inspect", &insp_val, "$");
    assert_eq!(insp_val["row_count"].as_u64(), Some(512));
    assert_eq!(insp_val["col_count"].as_u64(), Some(cols_hdr));
    assert!(insp_val["compression_ratio_vs_csv"].as_f64().unwrap_or(0.0) > 1.2);
    assert!(!insp_val["sample_rows"].as_array().unwrap().is_empty());
    assert!(t_insp.elapsed().as_secs_f64() * 1000.0 < MAX_ROUTE_LATENCY_MS);

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn observatory_security_and_error_contract_rejects_traversal_without_500() {
    let (app, cache_dir) = build_demo_app("security_contract");

    let cases: Vec<(Method, &str, Option<Value>)> = vec![
        (
            Method::POST,
            "/api/simulation/inspect",
            Some(json!({ "path": "../../../etc/passwd" })),
        ),
        (
            Method::POST,
            "/api/simulation/inspect",
            Some(json!({ "path": "" })),
        ),
        (
            Method::POST,
            "/api/simulation/inspect",
            Some(json!({ "path": "/nonexistent/cgs_traversal_guard/../secret.hdf5" })),
        ),
        (
            Method::POST,
            "/api/perf/hdf5-plan",
            Some(json!({ "path": "../../../etc/passwd" })),
        ),
        (
            Method::DELETE,
            "/api/tng/cache/..%2F..%2Fetc/99/1",
            None,
        ),
        (
            Method::DELETE,
            "/api/tng/cache/NotARealTngSim/99/1",
            None,
        ),
        (Method::GET, "/api/hf/..%2F..%2Fetc/passwd", None),
        (Method::GET, "/portals/..%2F..%2Fetc/passwd", None),
    ];

    for (method, uri, payload) in cases {
        let mut builder = Request::builder().method(method.clone()).uri(uri);
        let body = if let Some(val) = payload {
            builder = builder.header(header::CONTENT_TYPE, "application/json");
            Body::from(val.to_string())
        } else {
            Body::empty()
        };
        let resp = app
            .clone()
            .oneshot(builder.body(body).unwrap())
            .await
            .unwrap_or_else(|e| panic!("oneshot failed for {method} {uri}: {e}"));
        let status = resp.status();

        assert_ne!(
            status,
            StatusCode::INTERNAL_SERVER_ERROR,
            "security probe {method} {uri} must NEVER return 500"
        );
        assert!(
            matches!(
                status,
                StatusCode::BAD_REQUEST | StatusCode::FORBIDDEN | StatusCode::NOT_FOUND
            ),
            "security probe {method} {uri} expected 400/403/404, got {status}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}
