//! Wave 57C + Wave 59A + Wave 64C + Wave 65C — Full-Observatory Axum API Contract Regression Suite (`Closes #242`, `#252`, `#284`, `#290`).
//!
//! Boots the real `build_router(AppState)` in-process (backed by a lightweight synthetic
//! CGM snapshot) and systematically exercises 95+ major GET and POST observatory routes across
//! Waves 1–64 via `tower::ServiceExt::oneshot`, verifying:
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

/// Per-route latency ceiling for unoptimized debug test binaries, enforced only with CGS_PERF_ASSERTS=1.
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
        "/api/lss/benchmarks",
        "/api/exoplanet/benchmarks",
        "/api/reionization/benchmarks",
        "/api/neutron-star/benchmarks",
        "/api/stellar-evo/benchmarks",
        "/api/project/templates",
        "/api/cmb/benchmarks",
        "/api/cosmo-evo/benchmarks",
        "/api/galactic-dynamics/benchmarks",
        "/api/xray-binary/benchmarks",
        "/api/grb/benchmarks",
        "/api/stellar-wind/benchmarks",
        "/api/blazar-neutrino/benchmarks",
        "/api/pdr/benchmarks",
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
        cgs_core::perf_accel::budget::check_ms(&format!("GET {uri}"), elapsed_ms, MAX_ROUTE_LATENCY_MS);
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
        (
            "/api/lss/analyze",
            json!({ "preset": "planck18_tng300", "n_k": 96, "rsd_grid_size": 48 }),
        ),
        (
            "/api/lss/export",
            json!({
                "format": "csv",
                "params": { "preset": "planck18_tng300", "n_k": 96, "rsd_grid_size": 48 }
            }),
        ),
        (
            "/api/exoplanet/analyze",
            json!({ "preset": "wasp39b", "instrument": "nirspec_prism" }),
        ),
        (
            "/api/exoplanet/export",
            json!({
                "format": "csv",
                "params": { "preset": "wasp39b", "instrument": "nirspec_prism" }
            }),
        ),
        (
            "/api/reionization/analyze",
            json!({ "preset": "fiducial_jwst_planck" }),
        ),
        (
            "/api/reionization/export",
            json!({
                "format": "csv",
                "params": { "preset": "fiducial_jwst_planck" }
            }),
        ),
        (
            "/api/neutron-star/analyze",
            json!({
                "eos_preset": "sly4",
                "stiffness_scale": 1.0,
                "target_mass_msun": 1.4,
                "pulsar_id": "crab",
                "dm_pc_cm3": 56.77
            }),
        ),
        (
            "/api/neutron-star/export",
            json!({
                "format": "csv",
                "params": { "eos_preset": "sly4" }
            }),
        ),
        ("/api/stellar-evo/analyze", json!({ "preset": "m67" })),
        (
            "/api/stellar-evo/export",
            json!({
                "format": "csv",
                "params": { "preset": "m67" }
            }),
        ),
        (
            "/api/cmb/analyze",
            json!({ "preset": "planck18_lcdm" }),
        ),
        (
            "/api/cmb/export",
            json!({
                "format": "csv",
                "params": { "preset": "planck18_lcdm" }
            }),
        ),
        (
            "/api/cosmo-evo/analyze",
            json!({ "preset": "fire2_m12i_mw" }),
        ),
        (
            "/api/cosmo-evo/export",
            json!({
                "format": "csv",
                "params": { "preset": "fire2_m12i_mw" }
            }),
        ),
        (
            "/api/galactic-dynamics/integrate",
            json!({ "preset": "gd1_stream" }),
        ),
        (
            "/api/galactic-dynamics/export",
            json!({
                "format": "csv",
                "params": { "preset": "gd1_stream" }
            }),
        ),
        (
            "/api/xray-binary/analyze",
            json!({ "preset": "cygnus_x1" }),
        ),
        (
            "/api/xray-binary/export",
            json!({
                "format": "csv",
                "params": { "preset": "cygnus_x1" }
            }),
        ),
        (
            "/api/grb/analyze",
            json!({ "preset": "grb170817a_gw" }),
        ),
        (
            "/api/grb/export",
            json!({
                "format": "csv",
                "params": { "preset": "grb170817a_gw" }
            }),
        ),
        (
            "/api/stellar-wind/analyze",
            json!({ "preset": "earth_sun_1au" }),
        ),
        (
            "/api/stellar-wind/export",
            json!({
                "format": "csv",
                "params": { "preset": "subneptune_valley" }
            }),
        ),
        (
            "/api/blazar-neutrino/analyze",
            json!({ "preset": "txs0506_056" }),
        ),
        (
            "/api/blazar-neutrino/export",
            json!({
                "format": "csv",
                "params": { "preset": "txs0506_056" }
            }),
        ),
        (
            "/api/pdr/analyze",
            json!({ "preset": "orion_bar_pdr" }),
        ),
        (
            "/api/pdr/export",
            json!({
                "format": "csv",
                "params": { "preset": "orion_bar_pdr" }
            }),
        ),
        (
            "/api/svo/benchmark",
            json!({
                "max_depth": 4,
                "brick_size": 16,
                "brick_count": 12,
                "ray_count": 16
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
        cgs_core::perf_accel::budget::check_ms(&format!("POST {uri}"), elapsed_ms, MAX_ROUTE_LATENCY_MS);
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
    cgs_core::perf_accel::budget::check_ms("columnar export", t_exp.elapsed().as_secs_f64() * 1000.0, MAX_ROUTE_LATENCY_MS);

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
    cgs_core::perf_accel::budget::check_ms("columnar inspect", t_insp.elapsed().as_secs_f64() * 1000.0, MAX_ROUTE_LATENCY_MS);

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
            Method::POST,
            "/api/cosmo-evo/scan-dir",
            Some(json!({ "directory": "../../../etc" })),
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

#[tokio::test]
async fn wave58a_lss_bao_rsd_full_contract() {
    let (app, cache_dir) = build_demo_app("wave58a_lss");

    // 1. GET /api/lss/benchmarks -> HTTP 200, non-empty presets & DESI/BOSS benchmarks
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/lss/benchmarks", None).await;
    assert_eq!(status_bm, StatusCode::OK, "GET /api/lss/benchmarks failed: {bm_val}");
    assert_json_no_nan_or_inf("GET /api/lss/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);

    let presets = bm_val["presets"]
        .as_array()
        .expect("lss benchmarks missing presets array");
    assert!(
        !presets.is_empty(),
        "GET /api/lss/benchmarks returned empty presets"
    );
    let baryon_models = bm_val["baryon_models"]
        .as_array()
        .expect("lss benchmarks missing baryon_models array");
    assert!(!baryon_models.is_empty());
    let desi_bao = bm_val["desi_bao_points"]
        .as_array()
        .expect("lss benchmarks missing desi_bao_points array");
    assert!(
        !desi_bao.is_empty(),
        "GET /api/lss/benchmarks returned empty DESI BAO benchmarks"
    );
    let fsigma8_pts = bm_val["fsigma8_points"]
        .as_array()
        .expect("lss benchmarks missing fsigma8_points array");
    assert!(
        !fsigma8_pts.is_empty(),
        "GET /api/lss/benchmarks returned empty BOSS/DESI f*sigma8 benchmarks"
    );

    // 2. POST /api/lss/analyze -> HTTP 200, finite r_d, pk_lin, pk_hydro, xi_bao, hmf, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/lss/analyze",
        Some(json!({
            "preset": "desi_y1_w0wa",
            "n_k": 96,
            "rsd_grid_size": 48
        })),
    )
    .await;
    assert_eq!(status_an, StatusCode::OK, "POST /api/lss/analyze failed: {an_val}");
    assert_json_no_nan_or_inf("POST /api/lss/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let r_d_mpc = an_val["r_d_mpc"]
        .as_f64()
        .expect("missing finite sound horizon r_d_mpc");
    assert!(
        r_d_mpc.is_finite() && r_d_mpc > 100.0 && r_d_mpc < 200.0,
        "unexpected BAO sound horizon r_d_mpc={r_d_mpc}"
    );
    let r_d_hmpc = an_val["r_d_hmpc"]
        .as_f64()
        .expect("missing finite sound horizon r_d_hmpc");
    assert!(r_d_hmpc.is_finite() && r_d_hmpc > 50.0);

    let pk_spectrum = an_val["pk_spectrum"]
        .as_array()
        .expect("missing pk_spectrum array");
    assert_eq!(pk_spectrum.len(), 96);
    for (idx, pt) in pk_spectrum.iter().enumerate() {
        let p_lin = pt["p_lin"]
            .as_f64()
            .unwrap_or_else(|| panic!("pk_spectrum[{idx}].p_lin missing"));
        let p_hydro = pt["p_hydro"]
            .as_f64()
            .unwrap_or_else(|| panic!("pk_spectrum[{idx}].p_hydro missing"));
        assert!(p_lin.is_finite() && p_lin > 0.0, "invalid p_lin at [{idx}]: {p_lin}");
        assert!(
            p_hydro.is_finite() && p_hydro > 0.0,
            "invalid p_hydro at [{idx}]: {p_hydro}"
        );
    }

    let xi_profile = an_val["xi_profile"]
        .as_array()
        .expect("missing xi_profile array");
    assert!(!xi_profile.is_empty());
    for (idx, pt) in xi_profile.iter().enumerate() {
        let xi_bao = pt["xi_bao"]
            .as_f64()
            .unwrap_or_else(|| panic!("xi_profile[{idx}].xi_bao missing"));
        assert!(xi_bao.is_finite(), "non-finite xi_bao at [{idx}]: {xi_bao}");
    }

    let hmf_curve = an_val["hmf_curve"]
        .as_array()
        .expect("missing hmf_curve array");
    assert!(!hmf_curve.is_empty());
    for (idx, pt) in hmf_curve.iter().enumerate() {
        let dn = pt["dn_dlog10m_z"]
            .as_f64()
            .unwrap_or_else(|| panic!("hmf_curve[{idx}].dn_dlog10m_z missing"));
        let bias = pt["bias_tinker10_z"]
            .as_f64()
            .unwrap_or_else(|| panic!("hmf_curve[{idx}].bias_tinker10_z missing"));
        assert!(dn.is_finite() && dn >= 0.0, "invalid HMF dn at [{idx}]: {dn}");
        assert!(
            bias.is_finite() && bias > 0.0,
            "invalid Tinker+10 bias at [{idx}]: {bias}"
        );
    }

    // 3. POST /api/lss/export (CSV / LaTeX / BibTeX) -> HTTP 200, non-empty payload
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/lss/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "desi_y1_w0wa", "n_k": 96, "rsd_grid_size": 48 }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/lss/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/lss/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("lss export missing content string");
        assert!(!content.trim().is_empty(), "empty lss export content for {fmt}");
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "lss export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"]
                .as_str()
                .unwrap_or_default()
                .is_empty(),
            "lss export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave58b_exoplanet_jwst_spectroscopy_full_contract() {
    let (app, cache_dir) = build_demo_app("wave58b_exoplanet");

    // 1. GET /api/exoplanet/benchmarks -> HTTP 200, 5 curated JWST targets
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/exoplanet/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/exoplanet/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/exoplanet/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);

    let presets = bm_val["presets"]
        .as_array()
        .expect("exoplanet benchmarks missing presets array");
    assert_eq!(
        presets.len(),
        5,
        "expected 5 curated JWST target presets, got {}",
        presets.len()
    );
    let benchmarks = bm_val["benchmarks"]
        .as_array()
        .expect("exoplanet benchmarks missing benchmarks array");
    assert_eq!(
        benchmarks.len(),
        5,
        "expected 5 curated JWST target benchmarks, got {}",
        benchmarks.len()
    );

    // 2. POST /api/exoplanet/analyze -> HTTP 200, finite transmission spectrum ppm,
    //    scale height, secondary eclipse, detection significances, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/exoplanet/analyze",
        Some(json!({
            "preset": "wasp39b",
            "instrument": "nirspec_prism"
        })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/exoplanet/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/exoplanet/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let scale_height_km = an_val["scale_height_km"]
        .as_f64()
        .expect("missing scale_height_km");
    assert!(
        scale_height_km.is_finite() && scale_height_km > 0.0,
        "invalid scale_height_km={scale_height_km}"
    );
    let scale_height_signal_ppm = an_val["scale_height_signal_ppm"]
        .as_f64()
        .expect("missing scale_height_signal_ppm");
    assert!(scale_height_signal_ppm.is_finite() && scale_height_signal_ppm > 0.0);
    let mean_eclipse_ppm = an_val["mean_eclipse_ppm"]
        .as_f64()
        .expect("missing mean_eclipse_ppm");
    assert!(mean_eclipse_ppm.is_finite() && mean_eclipse_ppm >= 0.0);
    let peak_eclipse_ppm = an_val["peak_eclipse_ppm"]
        .as_f64()
        .expect("missing peak_eclipse_ppm");
    assert!(peak_eclipse_ppm.is_finite() && peak_eclipse_ppm >= mean_eclipse_ppm);

    let spectrum = an_val["spectrum"]
        .as_array()
        .expect("missing transmission/eclipse spectrum array");
    assert!(!spectrum.is_empty());
    for (idx, pt) in spectrum.iter().enumerate() {
        let depth = pt["transit_depth_ppm"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectrum[{idx}].transit_depth_ppm missing"));
        let eclipse = pt["eclipse_depth_ppm"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectrum[{idx}].eclipse_depth_ppm missing"));
        assert!(
            depth.is_finite() && depth > 0.0,
            "invalid transit_depth_ppm at [{idx}]: {depth}"
        );
        assert!(
            eclipse.is_finite() && eclipse >= 0.0,
            "invalid eclipse_depth_ppm at [{idx}]: {eclipse}"
        );
    }

    let species = an_val["species_breakdown"]
        .as_array()
        .expect("missing species_breakdown array");
    assert!(!species.is_empty());
    for (idx, sp) in species.iter().enumerate() {
        let sigma = sp["detection_sigma"]
            .as_f64()
            .unwrap_or_else(|| panic!("species_breakdown[{idx}].detection_sigma missing"));
        assert!(
            sigma.is_finite() && sigma >= 0.0,
            "invalid detection_sigma at [{idx}]: {sigma}"
        );
    }

    // 3. POST /api/exoplanet/export (CSV / LaTeX / BibTeX) -> HTTP 200, non-empty payload
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/exoplanet/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "wasp39b", "instrument": "nirspec_prism" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/exoplanet/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/exoplanet/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("exoplanet export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty exoplanet export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "exoplanet export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"]
                .as_str()
                .unwrap_or_default()
                .is_empty(),
            "exoplanet export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave59b_reionization_cosmic_dawn_full_contract() {
    let (app, cache_dir) = build_demo_app("wave59b_reionization");

    // 1. GET /api/reionization/benchmarks -> HTTP 200, 5 presets, JWST UVLF, x_HI & 21 cm benchmarks
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/reionization/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/reionization/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/reionization/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"].as_array().expect("missing presets").len(),
        5
    );
    assert!(
        bm_val["uvlf_points"]
            .as_array()
            .expect("missing uvlf_points")
            .len()
            >= 15
    );
    assert!(
        bm_val["xhi_constraints"]
            .as_array()
            .expect("missing xhi_constraints")
            .len()
            >= 8
    );

    // 2. POST /api/reionization/analyze -> HTTP 200, finite history, UVLF slices, 21 cm global signal
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/reionization/analyze",
        Some(json!({ "preset": "fiducial_jwst_planck" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/reionization/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/reionization/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let tau_e = an_val["tau_e"].as_f64().expect("missing tau_e");
    assert!(
        tau_e.is_finite() && tau_e > 0.01 && tau_e < 0.20,
        "unexpected optical depth tau_e={tau_e}"
    );
    assert!(
        !an_val["history"]
            .as_array()
            .expect("missing history")
            .is_empty()
    );
    assert!(
        !an_val["uvlf_slices"]
            .as_array()
            .expect("missing uvlf_slices")
            .is_empty()
    );
    assert!(
        !an_val["global_21cm"]
            .as_array()
            .expect("missing global_21cm")
            .is_empty()
    );

    // 3. POST /api/reionization/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/reionization/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "fiducial_jwst_planck" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/reionization/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/reionization/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("reionization export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty reionization export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "reionization export ({fmt}) leaked non-finite token"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave60c_project_bundler_full_contract() {
    let (app, cache_dir) = build_demo_app("wave60c_project_bundler");

    // 1. GET /api/project/templates -> HTTP 200, 5 curated reproducible starter projects
    let (status_tpl, tpl_val, elapsed_tpl) =
        send_json_request(&app, Method::GET, "/api/project/templates", None).await;
    assert_eq!(
        status_tpl,
        StatusCode::OK,
        "GET /api/project/templates failed: {tpl_val}"
    );
    assert_json_no_nan_or_inf("GET /api/project/templates", &tpl_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_tpl", elapsed_tpl, MAX_ROUTE_LATENCY_MS);
    assert_eq!(tpl_val["count"].as_u64(), Some(5));
    let templates = tpl_val["templates"]
        .as_array()
        .expect("missing templates array");
    assert_eq!(templates.len(), 5);

    // 2. POST /api/project/validate -> validates every starter template & detects tampering
    for tpl in templates {
        let bundle = tpl["bundle"].clone();
        let (status_val, val_json, elapsed_val) = send_json_request(
            &app,
            Method::POST,
            "/api/project/validate",
            Some(bundle),
        )
        .await;
        assert_eq!(status_val, StatusCode::OK);
        assert_json_no_nan_or_inf("POST /api/project/validate", &val_json, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_val", elapsed_val, MAX_ROUTE_LATENCY_MS);
        assert_eq!(val_json["valid"].as_bool(), Some(true));
        assert_eq!(val_json["fingerprint_verified"].as_bool(), Some(true));
        assert_eq!(val_json["tamper_detected"].as_bool(), Some(false));
        assert!(val_json["deep_link_query"]
            .as_str()
            .unwrap_or_default()
            .starts_with("?mode="));
    }

    // Tamper check on first template
    let mut tampered = templates[0]["bundle"].clone();
    tampered["dataset"]["halo_id"] = json!("TamperedHalo999");
    let (status_tamper, tamper_json, _) = send_json_request(
        &app,
        Method::POST,
        "/api/project/validate",
        Some(tampered),
    )
    .await;
    assert_eq!(status_tamper, StatusCode::OK);
    assert_eq!(tamper_json["valid"].as_bool(), Some(false));
    assert_eq!(tamper_json["tamper_detected"].as_bool(), Some(true));

    // 3. POST /api/project/export-citation -> markdown, bibtex, methods
    for (fmt, ext, needle) in [
        ("markdown", ".md", "# HaloSight Reproducibility Card"),
        ("bibtex", ".bib", "@software{HaloSight_v"),
        ("methods", ".txt", "HaloSight"),
    ] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/project/export-citation",
            Some(json!({
                "format": fmt,
                "bundle": templates[0]["bundle"]
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/project/export-citation ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf("POST /api/project/export-citation", &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let filename = ex_val["filename"].as_str().unwrap_or_default();
        assert!(filename.ends_with(ext), "unexpected filename {filename}");
        let content = ex_val["content"].as_str().unwrap_or_default();
        assert!(
            content.contains(needle),
            "export-citation ({fmt}) missing expected marker '{needle}'"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave60a_neutron_star_tov_pulsar_full_contract() {
    let (app, cache_dir) = build_demo_app("wave60a_neutron_star");

    // 1. GET /api/neutron-star/benchmarks -> HTTP 200, 5 EoS presets, NICER/GW170817, 14 pulsars
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/neutron-star/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/neutron-star/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/neutron-star/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);

    let eos_presets = bm_val["eos_presets"]
        .as_array()
        .expect("neutron-star benchmarks missing eos_presets");
    assert_eq!(eos_presets.len(), 5);
    let pulsars = bm_val["pulsars"]
        .as_array()
        .expect("neutron-star benchmarks missing pulsars");
    assert!(
        pulsars.len() >= 14,
        "expected >= 14 curated ATNF/McGill pulsars, got {}",
        pulsars.len()
    );
    let constraints = bm_val["nicer_gw_constraints"]
        .as_array()
        .expect("neutron-star benchmarks missing nicer_gw_constraints");
    assert!(!constraints.is_empty());

    // 2. POST /api/neutron-star/analyze -> finite m_tov_msun, r_14_km, lambda_14, non-empty mr_sequence
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/neutron-star/analyze",
        Some(json!({
            "eos_preset": "sly4",
            "stiffness_scale": 1.0,
            "target_mass_msun": 1.4,
            "pulsar_id": "crab",
            "dm_pc_cm3": 56.77,
            "pulse_width_ms": 3.0
        })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/neutron-star/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/neutron-star/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let m_tov = an_val["m_tov_msun"].as_f64().expect("missing m_tov_msun");
    assert!(
        m_tov.is_finite() && m_tov > 1.8 && m_tov < 3.0,
        "unexpected m_tov_msun={m_tov}"
    );
    let r_14 = an_val["r_14_km"].as_f64().expect("missing r_14_km");
    assert!(
        r_14.is_finite() && r_14 > 8.0 && r_14 < 16.0,
        "unexpected r_14_km={r_14}"
    );
    let lambda_14 = an_val["lambda_14"].as_f64().expect("missing lambda_14");
    assert!(
        lambda_14.is_finite() && lambda_14 > 10.0 && lambda_14 < 3000.0,
        "unexpected lambda_14={lambda_14}"
    );
    let mr_curve = an_val["mr_sequence"]
        .as_array()
        .expect("missing mr_sequence array");
    assert!(
        mr_curve.len() >= 15,
        "expected >= 15 TOV M(R) sequence points, got {}",
        mr_curve.len()
    );
    assert_eq!(
        an_val["comparison_eos"]
            .as_array()
            .expect("missing comparison_eos")
            .len(),
        5
    );
    assert!(
        !an_val["interior_profile"]
            .as_array()
            .expect("missing interior_profile")
            .is_empty()
    );
    assert!(an_val["selected_pulsar"]["name"]
        .as_str()
        .map(|s| !s.trim().is_empty())
        .unwrap_or(false));

    // 3. POST /api/neutron-star/export (csv, latex, bibtex) -> HTTP 200, non-empty finite payload
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/neutron-star/export",
            Some(json!({
                "format": fmt,
                "params": { "eos_preset": "sly4", "target_mass_msun": 1.4 }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/neutron-star/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/neutron-star/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("neutron-star export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty neutron-star export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "neutron-star export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"]
                .as_str()
                .unwrap_or_default()
                .is_empty(),
            "neutron-star export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave60b_stellar_evo_gaia_seismo_full_contract() {
    let (app, cache_dir) = build_demo_app("wave60b_stellar_evo");

    // 1. GET /api/stellar-evo/benchmarks -> HTTP 200, 5 Gaia DR3 clusters & Kepler seismic giants
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/stellar-evo/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/stellar-evo/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/stellar-evo/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);

    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("stellar-evo benchmarks missing presets")
            .len(),
        5
    );
    assert!(
        bm_val["seismic_giants"]
            .as_array()
            .expect("stellar-evo benchmarks missing seismic_giants")
            .len()
            >= 90
    );
    assert_eq!(
        bm_val["cluster_comparison"]
            .as_array()
            .expect("stellar-evo benchmarks missing cluster_comparison")
            .len(),
        5
    );

    // 2. POST /api/stellar-evo/analyze -> finite turnoff_mass_msun, delta_nu_uhz, nu_max_uhz,
    //    delta_pi1_s, non-empty isochrone, tracks, and asteroseismology PSD
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/stellar-evo/analyze",
        Some(json!({ "preset": "m67" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/stellar-evo/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/stellar-evo/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let turnoff_mass = an_val["turnoff_mass_msun"]
        .as_f64()
        .expect("missing turnoff_mass_msun");
    assert!(
        turnoff_mass.is_finite() && turnoff_mass > 0.5 && turnoff_mass < 5.0,
        "unexpected turnoff_mass_msun={turnoff_mass}"
    );

    let seismo_star = &an_val["asteroseismology"]["star"];
    let delta_nu = seismo_star["delta_nu_uhz"]
        .as_f64()
        .expect("missing asteroseismology.star.delta_nu_uhz");
    let nu_max = seismo_star["nu_max_uhz"]
        .as_f64()
        .expect("missing asteroseismology.star.nu_max_uhz");
    let delta_pi1 = seismo_star["delta_pi1_s"]
        .as_f64()
        .expect("missing asteroseismology.star.delta_pi1_s");
    assert!(delta_nu.is_finite() && delta_nu > 0.0, "invalid delta_nu_uhz={delta_nu}");
    assert!(nu_max.is_finite() && nu_max > 0.0, "invalid nu_max_uhz={nu_max}");
    assert!(
        delta_pi1.is_finite() && delta_pi1 > 0.0,
        "invalid delta_pi1_s={delta_pi1}"
    );

    let isochrone = an_val["isochrone"]
        .as_array()
        .expect("missing isochrone array");
    assert!(
        isochrone.len() >= 100,
        "expected >= 100 isochrone points, got {}",
        isochrone.len()
    );
    assert_eq!(
        an_val["tracks"]
            .as_array()
            .expect("missing tracks array")
            .len(),
        6
    );
    assert!(
        !an_val["asteroseismology"]["psd"]
            .as_array()
            .expect("missing asteroseismology.psd")
            .is_empty()
    );

    // 3. POST /api/stellar-evo/export (csv, latex, bibtex) -> HTTP 200, non-empty finite payload
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/stellar-evo/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "m67" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/stellar-evo/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/stellar-evo/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("stellar-evo export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty stellar-evo export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "stellar-evo export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"]
                .as_str()
                .unwrap_or_default()
                .is_empty(),
            "stellar-evo export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave61a_cmb_spectra_full_contract() {
    let (app, cache_dir) = build_demo_app("wave61a_cmb");

    // 1. GET /api/cmb/benchmarks -> HTTP 200, 5 presets, Planck/ACT/SPT/BK18 bandpowers & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/cmb/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/cmb/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/cmb/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("cmb benchmarks missing presets")
            .len(),
        5
    );
    assert!(
        bm_val["planck18_tt"]
            .as_array()
            .expect("cmb benchmarks missing planck18_tt")
            .len()
            >= 25
    );
    assert!(
        bm_val["bicep_keck_bk18_bb"]
            .as_array()
            .expect("cmb benchmarks missing bicep_keck_bk18_bb")
            .len()
            >= 9
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("cmb benchmarks missing bibtex_refs")
            .len()
            >= 9
    );

    // 2. POST /api/cmb/analyze -> finite theta_star_100, ell_a, ell_d, r_s_mpc, d_tt/d_te/d_ee/d_bb
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/cmb/analyze",
        Some(json!({ "preset": "inflation_r003_bicep" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/cmb/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/cmb/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let geom = &an_val["geometry"];
    let theta_star_100 = geom["hundred_theta_star"]
        .as_f64()
        .expect("missing geometry.hundred_theta_star");
    let ell_a = geom["ell_a"].as_f64().expect("missing geometry.ell_a");
    let ell_d = geom["ell_d_silk"]
        .as_f64()
        .expect("missing geometry.ell_d_silk");
    let r_s_mpc = geom["r_s_star_mpc"]
        .as_f64()
        .expect("missing geometry.r_s_star_mpc");

    assert!(
        theta_star_100.is_finite() && theta_star_100 > 0.9 && theta_star_100 < 1.2,
        "unexpected 100*theta_star={theta_star_100}"
    );
    assert!(
        ell_a.is_finite() && ell_a > 250.0 && ell_a < 360.0,
        "unexpected ell_a={ell_a}"
    );
    assert!(
        ell_d.is_finite() && ell_d > 800.0 && ell_d < 3000.0,
        "unexpected ell_d_silk={ell_d}"
    );
    assert!(
        r_s_mpc.is_finite() && r_s_mpc > 120.0 && r_s_mpc < 170.0,
        "unexpected r_s_star_mpc={r_s_mpc}"
    );

    let spectra = an_val["spectra"]
        .as_array()
        .expect("cmb analyze missing spectra array");
    assert!(spectra.len() >= 300);
    for (idx, pt) in spectra.iter().enumerate() {
        let d_tt = pt["dl_tt_uk2"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectra[{idx}].dl_tt_uk2 missing"));
        let d_te = pt["dl_te_uk2"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectra[{idx}].dl_te_uk2 missing"));
        let d_ee = pt["dl_ee_uk2"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectra[{idx}].dl_ee_uk2 missing"));
        let d_bb = pt["dl_bb_uk2"]
            .as_f64()
            .unwrap_or_else(|| panic!("spectra[{idx}].dl_bb_uk2 missing"));
        assert!(d_tt.is_finite() && d_tt >= 0.0, "invalid d_tt at [{idx}]: {d_tt}");
        assert!(d_te.is_finite(), "invalid d_te at [{idx}]: {d_te}");
        assert!(d_ee.is_finite() && d_ee >= 0.0, "invalid d_ee at [{idx}]: {d_ee}");
        assert!(d_bb.is_finite() && d_bb >= 0.0, "invalid d_bb at [{idx}]: {d_bb}");
    }

    // 3. POST /api/cmb/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/cmb/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "planck18_lcdm" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/cmb/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/cmb/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("cmb export missing content string");
        assert!(!content.trim().is_empty(), "empty cmb export content for {fmt}");
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "cmb export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "cmb export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave61b_cosmo_evolution_full_contract() {
    let (app, cache_dir) = build_demo_app("wave61b_cosmo_evo");

    // 1. GET /api/cosmo-evo/benchmarks -> HTTP 200, 5 simulation presets, SHMR & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/cosmo-evo/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/cosmo-evo/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/cosmo-evo/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("cosmo-evo benchmarks missing presets")
            .len(),
        5
    );
    assert!(
        !bm_val["shmr_curve"]
            .as_array()
            .expect("cosmo-evo benchmarks missing shmr_curve")
            .is_empty()
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("cosmo-evo benchmarks missing bibtex_refs")
            .len()
            >= 9
    );

    // 2. POST /api/cosmo-evo/analyze -> finite 90-epoch assembly, baryon closure < 1%, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/cosmo-evo/analyze",
        Some(json!({ "preset": "fire2_m12i_mw" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/cosmo-evo/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/cosmo-evo/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let max_err = an_val["max_baryon_conservation_err"]
        .as_f64()
        .expect("missing max_baryon_conservation_err");
    assert!(
        max_err.is_finite() && max_err < 0.01,
        "baryon closure error exceeded 1%: {max_err}"
    );
    let steps = an_val["steps"]
        .as_array()
        .expect("cosmo-evo analyze missing steps array");
    assert_eq!(steps.len(), 90);
    for (idx, step) in steps.iter().enumerate() {
        let closure = step["baryon_closure_ratio"]
            .as_f64()
            .unwrap_or_else(|| panic!("steps[{idx}].baryon_closure_ratio missing"));
        let z = step["z"]
            .as_f64()
            .unwrap_or_else(|| panic!("steps[{idx}].z missing"));
        let m_vir = step["m_vir_msun"]
            .as_f64()
            .unwrap_or_else(|| panic!("steps[{idx}].m_vir_msun missing"));
        assert!(z.is_finite() && z >= 0.0, "invalid z at [{idx}]: {z}");
        assert!(m_vir.is_finite() && m_vir > 0.0, "invalid m_vir at [{idx}]: {m_vir}");
        assert!(
            closure.is_finite() && (closure - 1.0).abs() < 0.01,
            "baryon closure out of <1% tolerance at [{idx}]: {closure}"
        );
    }

    // 3. POST /api/cosmo-evo/scan-dir -> rejects `..` traversal AND scans valid snapshot dir
    for bad_dir in ["../../../etc", "/tmp/cgs_invalid/../secret", ""] {
        let (status_bad, bad_val, _) = send_json_request(
            &app,
            Method::POST,
            "/api/cosmo-evo/scan-dir",
            Some(json!({ "directory": bad_dir })),
        )
        .await;
        assert_ne!(
            status_bad,
            StatusCode::INTERNAL_SERVER_ERROR,
            "scan-dir traversal probe {bad_dir:?} must never return 500"
        );
        assert_eq!(
            status_bad,
            StatusCode::BAD_REQUEST,
            "scan-dir traversal probe {bad_dir:?} should return 400, got {status_bad}: {bad_val}"
        );
    }

    let valid_scan_dir = cache_dir.join("mock_sim_sequence");
    std::fs::create_dir_all(valid_scan_dir.join("snapdir_600")).unwrap();
    std::fs::write(valid_scan_dir.join("snap_m50n512_143.hdf5"), vec![0u8; 512]).unwrap();
    let (status_ok, scan_val, elapsed_scan) = send_json_request(
        &app,
        Method::POST,
        "/api/cosmo-evo/scan-dir",
        Some(json!({ "directory": valid_scan_dir.to_string_lossy() })),
    )
    .await;
    assert_eq!(
        status_ok,
        StatusCode::OK,
        "POST /api/cosmo-evo/scan-dir valid dir failed: {scan_val}"
    );
    assert_json_no_nan_or_inf("POST /api/cosmo-evo/scan-dir", &scan_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_scan", elapsed_scan, MAX_ROUTE_LATENCY_MS);
    assert_eq!(scan_val["matched_count"].as_u64(), Some(2));

    // 4. POST /api/cosmo-evo/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/cosmo-evo/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "fire2_m12i_mw" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/cosmo-evo/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/cosmo-evo/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("cosmo-evo export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty cosmo-evo export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "cosmo-evo export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "cosmo-evo export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave62c_svo_benchmark_contract() {
    let (app, cache_dir) = build_demo_app("wave62c_svo_bench");

    let (status, val, elapsed_ms) = send_json_request(
        &app,
        Method::POST,
        "/api/svo/benchmark",
        Some(json!({
            "max_depth": 4,
            "brick_size": 16,
            "brick_count": 16,
            "ray_count": 16
        })),
    )
    .await;
    assert_eq!(
        status,
        StatusCode::OK,
        "POST /api/svo/benchmark failed: {val}"
    );
    assert_json_no_nan_or_inf("POST /api/svo/benchmark", &val, "$");
    cgs_core::perf_accel::budget::check_ms("POST /api/svo/benchmark", elapsed_ms, MAX_ROUTE_LATENCY_MS);

    let octree_build_ms = val["octree_build_ms"]
        .as_f64()
        .expect("missing octree_build_ms");
    let brick_build_ms = val["brick_build_ms"]
        .as_f64()
        .expect("missing brick_build_ms");
    let brick_mcells_per_sec = val["brick_mcells_per_sec"]
        .as_f64()
        .expect("missing brick_mcells_per_sec");
    let active_leaf_bricks = val["active_leaf_bricks"]
        .as_u64()
        .expect("missing active_leaf_bricks");
    let empty_skip = val["empty_space_skip_fraction"]
        .as_f64()
        .expect("missing empty_space_skip_fraction");
    let dense_mb = val["dense_equivalent_mb"]
        .as_f64()
        .expect("missing dense_equivalent_mb");
    let sparse_mb = val["svo_sparse_mb"]
        .as_f64()
        .expect("missing svo_sparse_mb");
    let compression = val["memory_compression_ratio"]
        .as_f64()
        .expect("missing memory_compression_ratio");
    let sightline_us = val["sightline_traversal_us"]
        .as_f64()
        .expect("missing sightline_traversal_us");
    let dense_us = val["dense_traversal_us"]
        .as_f64()
        .expect("missing dense_traversal_us");

    assert!(
        octree_build_ms.is_finite() && octree_build_ms > 0.0,
        "invalid octree_build_ms={octree_build_ms}"
    );
    assert!(
        brick_build_ms.is_finite() && brick_build_ms > 0.0,
        "invalid brick_build_ms={brick_build_ms}"
    );
    assert!(
        brick_mcells_per_sec.is_finite() && brick_mcells_per_sec > 0.0,
        "invalid brick_mcells_per_sec={brick_mcells_per_sec}"
    );
    assert!(active_leaf_bricks >= 1, "expected >= 1 active leaf brick");
    assert!(
        empty_skip.is_finite() && (0.0..=1.0).contains(&empty_skip),
        "empty_space_skip_fraction out of [0, 1]: {empty_skip}"
    );
    assert!(dense_mb.is_finite() && dense_mb > 0.0);
    assert!(sparse_mb.is_finite() && sparse_mb > 0.0);
    assert!(
        compression.is_finite() && compression >= 1.0,
        "memory_compression_ratio must be >= 1.0, got {compression}"
    );
    assert!(
        sightline_us.is_finite() && sightline_us > 0.0,
        "invalid sightline_traversal_us={sightline_us}"
    );
    assert!(
        dense_us.is_finite() && dense_us > 0.0,
        "invalid dense_traversal_us={dense_us}"
    );
    assert_eq!(val["ray_count"].as_u64(), Some(16));

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave62a_galactic_dynamics_full_contract() {
    let (app, cache_dir) = build_demo_app("wave62a_galactic_dynamics");

    // 1. GET /api/galactic-dynamics/benchmarks -> HTTP 200, 5 presets, 12 Gaia DR3 benchmarks, Eilers+19 & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/galactic-dynamics/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/galactic-dynamics/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/galactic-dynamics/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("galactic-dynamics benchmarks missing presets")
            .len(),
        5
    );
    assert_eq!(
        bm_val["gaia_benchmarks"]
            .as_array()
            .expect("galactic-dynamics benchmarks missing gaia_benchmarks")
            .len(),
        12
    );
    assert!(
        !bm_val["eilers19_obs"]
            .as_array()
            .expect("galactic-dynamics benchmarks missing eilers19_obs")
            .is_empty()
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("galactic-dynamics benchmarks missing bibtex_refs")
            .len()
            >= 9
    );

    // 2. POST /api/galactic-dynamics/integrate -> finite symplectic energy drift < 1e-5, r_peri, r_apo,
    //    eccentricity, non-empty orbit & tidal stream, zero NaN/Inf
    let (status_int, int_val, elapsed_int) = send_json_request(
        &app,
        Method::POST,
        "/api/galactic-dynamics/integrate",
        Some(json!({ "preset": "gd1_stream" })),
    )
    .await;
    assert_eq!(
        status_int,
        StatusCode::OK,
        "POST /api/galactic-dynamics/integrate failed: {int_val}"
    );
    assert_json_no_nan_or_inf("POST /api/galactic-dynamics/integrate", &int_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_int", elapsed_int, MAX_ROUTE_LATENCY_MS);

    let diag = &int_val["diagnostics"];
    let energy_drift_rel = diag["max_rel_energy_err"]
        .as_f64()
        .expect("missing diagnostics.max_rel_energy_err");
    let r_peri_kpc = diag["r_peri_kpc"]
        .as_f64()
        .expect("missing diagnostics.r_peri_kpc");
    let r_apo_kpc = diag["r_apo_kpc"]
        .as_f64()
        .expect("missing diagnostics.r_apo_kpc");
    let eccentricity = diag["eccentricity"]
        .as_f64()
        .expect("missing diagnostics.eccentricity");

    assert!(
        energy_drift_rel.is_finite() && (0.0..1e-5).contains(&energy_drift_rel),
        "symplectic Yoshida-4 energy drift exceeded 1e-5: {energy_drift_rel}"
    );
    assert!(
        r_peri_kpc.is_finite() && r_peri_kpc > 0.0,
        "invalid r_peri_kpc={r_peri_kpc}"
    );
    assert!(
        r_apo_kpc.is_finite() && r_apo_kpc >= r_peri_kpc,
        "invalid r_apo_kpc={r_apo_kpc} < r_peri_kpc={r_peri_kpc}"
    );
    assert!(
        eccentricity.is_finite() && (0.0..1.0).contains(&eccentricity),
        "invalid bound orbital eccentricity={eccentricity}"
    );

    let orbit = int_val["orbit_points"]
        .as_array()
        .expect("missing orbit_points array");
    let stream = int_val["stream_particles"]
        .as_array()
        .expect("missing stream_particles array");
    assert!(orbit.len() >= 100, "expected >= 100 orbit points, got {}", orbit.len());
    assert!(
        stream.len() >= 120,
        "expected >= 120 stream particles, got {}",
        stream.len()
    );

    // 3. POST /api/galactic-dynamics/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/galactic-dynamics/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "gd1_stream" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/galactic-dynamics/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(
            &format!("POST /api/galactic-dynamics/export ({fmt})"),
            &ex_val,
            "$",
        );
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("galactic-dynamics export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty galactic-dynamics export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "galactic-dynamics export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "galactic-dynamics export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave62b_xray_binary_full_contract() {
    let (app, cache_dir) = build_demo_app("wave62b_xray_binary");

    // 1. GET /api/xray-binary/benchmarks -> HTTP 200, 5 BHXRB presets, Fundamental Plane & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/xray-binary/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/xray-binary/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/xray-binary/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("xray-binary benchmarks missing presets")
            .len(),
        5
    );
    assert!(
        bm_val["fundamental_plane_anchors"]
            .as_array()
            .expect("xray-binary benchmarks missing fundamental_plane_anchors")
            .len()
            >= 10
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("xray-binary benchmarks missing bibtex_refs")
            .len()
            >= 9
    );

    // 2. POST /api/xray-binary/analyze -> finite r_isco_rg, efficiency, fe_ew_ev, non-empty fe_line & sed
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/xray-binary/analyze",
        Some(json!({ "preset": "cygnus_x1" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/xray-binary/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/xray-binary/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let r_isco_rg = an_val["r_isco_rg"].as_f64().expect("missing r_isco_rg");
    let efficiency = an_val["eta_efficiency"]
        .as_f64()
        .expect("missing eta_efficiency");
    let fe_ew_ev = an_val["fe_ew_ev"].as_f64().expect("missing fe_ew_ev");

    assert!(
        r_isco_rg.is_finite() && (1.0..=9.0).contains(&r_isco_rg),
        "unexpected Kerr r_isco_rg={r_isco_rg}"
    );
    assert!(
        efficiency.is_finite() && (0.03..0.45).contains(&efficiency),
        "unexpected radiative efficiency={efficiency}"
    );
    assert!(
        fe_ew_ev.is_finite() && fe_ew_ev > 0.0,
        "unexpected Fe K-alpha equivalent width fe_ew_ev={fe_ew_ev}"
    );

    let fe_line = an_val["fe_line_profile"]
        .as_array()
        .expect("missing fe_line_profile array");
    let sed = an_val["sed"].as_array().expect("missing sed array");
    assert!(
        !fe_line.is_empty(),
        "POST /api/xray-binary/analyze returned empty fe_line_profile"
    );
    assert!(
        !sed.is_empty(),
        "POST /api/xray-binary/analyze returned empty sed"
    );

    // 3. POST /api/xray-binary/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/xray-binary/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "cygnus_x1" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/xray-binary/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(
            &format!("POST /api/xray-binary/export ({fmt})"),
            &ex_val,
            "$",
        );
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("xray-binary export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty xray-binary export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "xray-binary export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "xray-binary export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave63a_grb_afterglow_full_contract() {
    let (app, cache_dir) = build_demo_app("wave63a_grb_afterglow");

    // 1. GET /api/grb/benchmarks -> HTTP 200, 5 GRB presets, 14 Amati entries, GW170817 obs & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/grb/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/grb/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/grb/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("grb benchmarks missing presets")
            .len(),
        5
    );
    assert_eq!(
        bm_val["amati_catalog"]
            .as_array()
            .expect("grb benchmarks missing amati_catalog")
            .len(),
        14
    );
    assert!(
        bm_val["gw170817_obs_points"]
            .as_array()
            .expect("grb benchmarks missing gw170817_obs_points")
            .len()
            >= 14
    );
    assert!(
        !bm_val["observatories"]
            .as_array()
            .expect("grb benchmarks missing observatories")
            .is_empty()
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("grb benchmarks missing bibtex_refs")
            .len()
            >= 9
    );

    // 2. POST /api/grb/analyze -> finite e_true_erg, t_jet_days, t_peak_radio_days,
    //    non-empty light_curves & sed, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/grb/analyze",
        Some(json!({ "preset": "grb170817a_gw" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/grb/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/grb/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let log10_e_true_erg = an_val["log10_e_true_erg"]
        .as_f64()
        .expect("missing log10_e_true_erg");
    let e_true_erg = 10f64.powf(log10_e_true_erg);
    let t_jet_break_days = an_val["t_jet_days"]
        .as_f64()
        .expect("missing t_jet_days");
    let peak_time_days = an_val["t_peak_radio_days"]
        .as_f64()
        .expect("missing t_peak_radio_days");

    assert!(
        log10_e_true_erg.is_finite()
            && (45.0..=55.0).contains(&log10_e_true_erg)
            && e_true_erg.is_finite()
            && e_true_erg > 0.0,
        "unexpected beaming-corrected GRB energy: log10_e_true_erg={log10_e_true_erg}, e_true_erg={e_true_erg}"
    );
    assert!(
        t_jet_break_days.is_finite() && t_jet_break_days > 0.0,
        "unexpected t_jet_days={t_jet_break_days}"
    );
    assert!(
        peak_time_days.is_finite() && peak_time_days > 0.0,
        "unexpected t_peak_radio_days={peak_time_days}"
    );

    let light_curves = an_val["light_curves"]
        .as_array()
        .expect("missing light_curves array");
    let sed = an_val["sed"].as_array().expect("missing sed array");
    assert!(
        !light_curves.is_empty(),
        "POST /api/grb/analyze returned empty light_curves"
    );
    assert!(
        !sed.is_empty(),
        "POST /api/grb/analyze returned empty sed"
    );
    assert!(
        !an_val["jet_profile"]
            .as_array()
            .expect("missing jet_profile array")
            .is_empty()
    );
    assert!(
        !an_val["closure_table"]
            .as_array()
            .expect("missing closure_table array")
            .is_empty()
    );

    // 3. POST /api/grb/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/grb/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "grb170817a_gw" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/grb/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/grb/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("grb export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty grb export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "grb export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "grb export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave63b_stellar_wind_full_contract() {
    let (app, cache_dir) = build_demo_app("wave63b_stellar_wind");

    // 1. GET /api/stellar-wind/benchmarks -> HTTP 200, 5 presets, 5 benchmark rows & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/stellar-wind/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/stellar-wind/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/stellar-wind/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("stellar-wind benchmarks missing presets")
            .len(),
        5
    );
    assert_eq!(
        bm_val["benchmarks"]
            .as_array()
            .expect("stellar-wind benchmarks missing benchmarks")
            .len(),
        5
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("stellar-wind benchmarks missing bibtex_refs")
            .len()
            >= 8
    );

    // 2. POST /api/stellar-wind/analyze -> exact Parker max_parker_residual < 1e-10,
    //    finite v_wind_orbit_kms, r_mp_rp, mach_alfven_orbit, non-empty wind profile & evolution track
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/stellar-wind/analyze",
        Some(json!({ "preset": "earth_sun_1au" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/stellar-wind/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/stellar-wind/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let summary = &an_val["summary"];
    let max_parker_residual = summary["max_parker_residual"]
        .as_f64()
        .expect("missing summary.max_parker_residual");
    let wind_speed_at_planet_kms = summary["v_wind_orbit_kms"]
        .as_f64()
        .expect("missing summary.v_wind_orbit_kms");
    let r_mp_rp = summary["r_mp_rp"]
        .as_f64()
        .expect("missing summary.r_mp_rp");
    let alfven_mach = summary["mach_alfven_orbit"]
        .as_f64()
        .expect("missing summary.mach_alfven_orbit");

    assert!(
        max_parker_residual.is_finite() && (0.0..1e-10).contains(&max_parker_residual),
        "Parker transonic solver residual exceeded 1e-10: {max_parker_residual}"
    );
    assert!(
        wind_speed_at_planet_kms.is_finite() && wind_speed_at_planet_kms > 0.0,
        "unexpected v_wind_orbit_kms={wind_speed_at_planet_kms}"
    );
    assert!(
        r_mp_rp.is_finite() && r_mp_rp > 1.0,
        "unexpected Earth magnetopause standoff r_mp_rp={r_mp_rp}"
    );
    assert!(
        alfven_mach.is_finite() && alfven_mach > 0.0,
        "unexpected mach_alfven_orbit={alfven_mach}"
    );

    let radial_profile = an_val["radial_profile"]
        .as_array()
        .expect("missing radial_profile array");
    let photoevap_track = an_val["photoevap_track"]
        .as_array()
        .expect("missing photoevap_track array");
    assert!(
        radial_profile.len() >= 100,
        "expected >= 100 radial wind profile points, got {}",
        radial_profile.len()
    );
    assert!(
        photoevap_track.len() >= 50,
        "expected >= 50 photoevaporation evolution track points, got {}",
        photoevap_track.len()
    );
    assert!(
        !an_val["fulton_population"]
            .as_array()
            .expect("missing fulton_population array")
            .is_empty()
    );

    // 3. POST /api/stellar-wind/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/stellar-wind/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "subneptune_valley" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/stellar-wind/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(
            &format!("POST /api/stellar-wind/export ({fmt})"),
            &ex_val,
            "$",
        );
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("stellar-wind export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty stellar-wind export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "stellar-wind export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "stellar-wind export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave64a_blazar_neutrino_full_contract() {
    let (app, cache_dir) = build_demo_app("wave64a_blazar_neutrino");

    // 1. GET /api/blazar-neutrino/benchmarks -> HTTP 200, 5 presets, Blazar Sequence, IceCube obs & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/blazar-neutrino/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/blazar-neutrino/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/blazar-neutrino/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing presets")
            .len(),
        5
    );
    assert!(
        bm_val["sequence_catalog"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing sequence_catalog")
            .len()
            >= 10
    );
    assert!(
        !bm_val["sequence_track"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing sequence_track")
            .is_empty()
    );
    assert!(
        bm_val["neutrino_obs_points"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing neutrino_obs_points")
            .len()
            >= 6
    );
    assert!(
        !bm_val["sensitivities"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing sensitivities")
            .is_empty()
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("blazar-neutrino benchmarks missing bibtex_refs")
            .len()
            >= 7
    );

    // 2. POST /api/blazar-neutrino/analyze -> finite doppler_delta_d, expected_numu_events_per_yr,
    //    compton_dominance, non-empty photon SED & neutrino spectrum, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/blazar-neutrino/analyze",
        Some(json!({ "preset": "txs0506_056" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/blazar-neutrino/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/blazar-neutrino/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let doppler_factor = an_val["doppler_delta_d"]
        .as_f64()
        .expect("missing doppler_delta_d");
    let expected_events_per_yr = an_val["expected_numu_events_per_yr"]
        .as_f64()
        .expect("missing expected_numu_events_per_yr");
    let compton_dominance = an_val["compton_dominance"]
        .as_f64()
        .expect("missing compton_dominance");

    assert!(
        doppler_factor.is_finite() && doppler_factor > 1.0,
        "unexpected TXS 0506+056 doppler_delta_d={doppler_factor}"
    );
    assert!(
        expected_events_per_yr.is_finite() && expected_events_per_yr > 0.0,
        "unexpected expected_numu_events_per_yr={expected_events_per_yr}"
    );
    assert!(
        compton_dominance.is_finite() && compton_dominance > 0.0,
        "unexpected compton_dominance={compton_dominance}"
    );

    let sed = an_val["sed"].as_array().expect("missing sed array");
    let neutrino_spectrum = an_val["neutrino_spectrum"]
        .as_array()
        .expect("missing neutrino_spectrum array");
    assert!(
        !sed.is_empty(),
        "POST /api/blazar-neutrino/analyze returned empty photon SED"
    );
    assert!(
        !neutrino_spectrum.is_empty(),
        "POST /api/blazar-neutrino/analyze returned empty neutrino_spectrum"
    );
    for (idx, pt) in sed.iter().enumerate() {
        let freq = pt["freq_hz"]
            .as_f64()
            .unwrap_or_else(|| panic!("sed[{idx}].freq_hz missing"));
        let flux = pt["nu_fnu_total_obs_cgs"]
            .as_f64()
            .unwrap_or_else(|| panic!("sed[{idx}].nu_fnu_total_obs_cgs missing"));
        assert!(freq.is_finite() && freq > 0.0, "invalid sed[{idx}].freq_hz={freq}");
        assert!(flux.is_finite() && flux >= 0.0, "invalid sed[{idx}].nu_fnu_total_obs_cgs={flux}");
    }
    for (idx, pt) in neutrino_spectrum.iter().enumerate() {
        let e_gev = pt["energy_gev"]
            .as_f64()
            .unwrap_or_else(|| panic!("neutrino_spectrum[{idx}].energy_gev missing"));
        let numu = pt["e2_phi_numu_cgs"]
            .as_f64()
            .unwrap_or_else(|| panic!("neutrino_spectrum[{idx}].e2_phi_numu_cgs missing"));
        assert!(
            e_gev.is_finite() && e_gev > 0.0,
            "invalid neutrino_spectrum[{idx}].energy_gev={e_gev}"
        );
        assert!(
            numu.is_finite() && numu >= 0.0,
            "invalid neutrino_spectrum[{idx}].e2_phi_numu_cgs={numu}"
        );
    }
    assert!(
        !an_val["doppler_curve"]
            .as_array()
            .expect("missing doppler_curve array")
            .is_empty()
    );
    assert!(
        !an_val["ebl_horizon"]
            .as_array()
            .expect("missing ebl_horizon array")
            .is_empty()
    );
    assert_eq!(
        an_val["benchmark_scorecard"]
            .as_array()
            .expect("missing benchmark_scorecard array")
            .len(),
        5
    );

    // 3. POST /api/blazar-neutrino/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/blazar-neutrino/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "txs0506_056" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/blazar-neutrino/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(
            &format!("POST /api/blazar-neutrino/export ({fmt})"),
            &ex_val,
            "$",
        );
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("blazar-neutrino export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty blazar-neutrino export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "blazar-neutrino export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "blazar-neutrino export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}

#[tokio::test]
async fn wave64b_pdr_astrochem_full_contract() {
    let (app, cache_dir) = build_demo_app("wave64b_pdr_astrochem");

    // 1. GET /api/pdr/benchmarks -> HTTP 200, 5 presets, ALMA/Herschel obs, 3 SLED templates & BibTeX
    let (status_bm, bm_val, elapsed_bm) =
        send_json_request(&app, Method::GET, "/api/pdr/benchmarks", None).await;
    assert_eq!(
        status_bm,
        StatusCode::OK,
        "GET /api/pdr/benchmarks failed: {bm_val}"
    );
    assert_json_no_nan_or_inf("GET /api/pdr/benchmarks", &bm_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_bm", elapsed_bm, MAX_ROUTE_LATENCY_MS);
    assert_eq!(
        bm_val["presets"]
            .as_array()
            .expect("pdr benchmarks missing presets")
            .len(),
        5
    );
    assert_eq!(
        bm_val["sled_templates"]
            .as_array()
            .expect("pdr benchmarks missing sled_templates")
            .len(),
        3
    );
    assert!(
        bm_val["obs_benchmarks"]
            .as_array()
            .expect("pdr benchmarks missing obs_benchmarks")
            .len()
            >= 8
    );
    assert!(
        bm_val["bibtex_refs"]
            .as_array()
            .expect("pdr benchmarks missing bibtex_refs")
            .len()
            >= 8
    );

    // 2. POST /api/pdr/analyze -> finite alpha_co, co_dark_h2_fraction, co_j_peak,
    //    non-empty depth stratification & 10-transition CO SLED, zero NaN/Inf
    let (status_an, an_val, elapsed_an) = send_json_request(
        &app,
        Method::POST,
        "/api/pdr/analyze",
        Some(json!({ "preset": "orion_bar_pdr" })),
    )
    .await;
    assert_eq!(
        status_an,
        StatusCode::OK,
        "POST /api/pdr/analyze failed: {an_val}"
    );
    assert_json_no_nan_or_inf("POST /api/pdr/analyze", &an_val, "$");
    cgs_core::perf_accel::budget::check_ms("elapsed_an", elapsed_an, MAX_ROUTE_LATENCY_MS);

    let alpha_co = an_val["alpha_co"].as_f64().expect("missing alpha_co");
    let co_dark_h2_fraction = an_val["co_dark_h2_fraction"]
        .as_f64()
        .expect("missing co_dark_h2_fraction");
    let j_peak = an_val["co_j_peak"].as_u64().expect("missing co_j_peak");

    assert!(
        alpha_co.is_finite() && alpha_co > 0.0,
        "unexpected alpha_co={alpha_co}"
    );
    assert!(
        co_dark_h2_fraction.is_finite() && (0.0..=1.0).contains(&co_dark_h2_fraction),
        "unexpected co_dark_h2_fraction={co_dark_h2_fraction}"
    );
    assert!(
        (1..=10).contains(&j_peak),
        "unexpected CO SLED co_j_peak={j_peak}"
    );

    let slabs = an_val["slabs"].as_array().expect("missing slabs array");
    let co_sled = an_val["co_sled"].as_array().expect("missing co_sled array");
    assert!(
        !slabs.is_empty(),
        "POST /api/pdr/analyze returned empty depth stratification slabs"
    );
    assert_eq!(
        co_sled.len(),
        10,
        "expected 10-transition CO SLED (J=1-0..10-9), got {}",
        co_sled.len()
    );
    for (idx, slab) in slabs.iter().enumerate() {
        let av = slab["av_mag"]
            .as_f64()
            .unwrap_or_else(|| panic!("slabs[{idx}].av_mag missing"));
        let t_gas = slab["t_gas_k"]
            .as_f64()
            .unwrap_or_else(|| panic!("slabs[{idx}].t_gas_k missing"));
        let f_h2 = slab["f_h2"]
            .as_f64()
            .unwrap_or_else(|| panic!("slabs[{idx}].f_h2 missing"));
        let f_co = slab["f_co"]
            .as_f64()
            .unwrap_or_else(|| panic!("slabs[{idx}].f_co missing"));
        assert!(av.is_finite() && av > 0.0, "invalid slabs[{idx}].av_mag={av}");
        assert!(t_gas.is_finite() && t_gas > 0.0, "invalid slabs[{idx}].t_gas_k={t_gas}");
        assert!(f_h2.is_finite() && (0.0..=1.0001).contains(&f_h2), "invalid f_h2={f_h2}");
        assert!(f_co.is_finite() && (0.0..=1.0001).contains(&f_co), "invalid f_co={f_co}");
    }
    for (idx, tr) in co_sled.iter().enumerate() {
        let j_upper = tr["j_upper"]
            .as_u64()
            .unwrap_or_else(|| panic!("co_sled[{idx}].j_upper missing"));
        let intensity = tr["intensity_w_m2_sr"]
            .as_f64()
            .unwrap_or_else(|| panic!("co_sled[{idx}].intensity_w_m2_sr missing"));
        let t_ex = tr["t_ex_k"]
            .as_f64()
            .unwrap_or_else(|| panic!("co_sled[{idx}].t_ex_k missing"));
        assert_eq!(j_upper, (idx + 1) as u64);
        assert!(intensity.is_finite() && intensity >= 0.0, "invalid intensity={intensity}");
        assert!(t_ex.is_finite() && t_ex > 0.0, "invalid t_ex_k={t_ex}");
    }
    assert_eq!(
        an_val["benchmark_scorecard"]
            .as_array()
            .expect("missing benchmark_scorecard array")
            .len(),
        5
    );

    // 3. POST /api/pdr/export (csv, latex, bibtex) -> HTTP 200, non-empty finite content
    for fmt in ["csv", "latex", "bibtex"] {
        let (status_ex, ex_val, elapsed_ex) = send_json_request(
            &app,
            Method::POST,
            "/api/pdr/export",
            Some(json!({
                "format": fmt,
                "params": { "preset": "orion_bar_pdr" }
            })),
        )
        .await;
        assert_eq!(
            status_ex,
            StatusCode::OK,
            "POST /api/pdr/export ({fmt}) failed: {ex_val}"
        );
        assert_json_no_nan_or_inf(&format!("POST /api/pdr/export ({fmt})"), &ex_val, "$");
        cgs_core::perf_accel::budget::check_ms("elapsed_ex", elapsed_ex, MAX_ROUTE_LATENCY_MS);
        let content = ex_val["content"]
            .as_str()
            .expect("pdr export missing content string");
        assert!(
            !content.trim().is_empty(),
            "empty pdr export content for {fmt}"
        );
        assert!(
            !content.contains("NaN") && !content.contains("Infinity"),
            "pdr export ({fmt}) leaked non-finite token"
        );
        assert!(
            !ex_val["filename"].as_str().unwrap_or_default().is_empty(),
            "pdr export missing filename for {fmt}"
        );
    }

    let _ = std::fs::remove_dir_all(&cache_dir);
}
