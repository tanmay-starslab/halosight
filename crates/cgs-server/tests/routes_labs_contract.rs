//! Contract & negative-input integration tests for the 13 `routes_labs.rs` endpoints
//! previously uncovered by `full_observatory_contract.rs`:
//!
//!  1. `GET  /api/tng/spectra/archive/status`
//!  2. `POST /api/vo/samp/send`
//!  3. `POST /api/session/export`
//!  4. `POST /api/session/validate`
//!  5. `POST /api/nebular/bpt`
//!  6. `POST /api/bayes/infer-absorber`
//!  7. `POST /api/bayesian/export`
//!  8. `POST /api/outflows/loading`
//!  9. `POST /api/outflows/bernoulli`
//! 10. `POST /api/substructure/shmf`
//! 11. `POST /api/substructure/tbtf`
//! 12. `POST /api/dm/fit-profiles`
//! 13. `POST /api/compare/dual-volume`

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
    Router,
};
use cgs_core::vo_interop::{
    SessionCameraState, SessionInstrumentState, SessionSightlineState, SessionStatePayload,
};
use cgs_core::GasSnapshot;
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::collections::BTreeMap;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};
use tower::ServiceExt;

static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(label: &str) -> Self {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .expect("system clock after epoch")
            .as_nanos();
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        let dir = std::env::temp_dir().join(format!(
            "cgs_routes_labs_contract_{label}_{}_{nanos}_{seq}",
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).expect("create temp contract test cache dir");
        Self(dir)
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn build_demo_app(label: &str) -> (Router, TempDirGuard) {
    let cache_guard = TempDirGuard::new(label);
    let state = AppState::new("nonexistent-ui-dir", &cache_guard.0);
    let demo_snap =
        GasSnapshot::load_preset("demo-cgm", Some(2_048)).expect("demo-cgm preset must load");
    state.load_snapshot_blocking(demo_snap, "demo-cgm".to_string());
    (build_router(state), cache_guard)
}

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
                "route {route} emitted non-finite sentinel string at {path}: {s:?}"
            );
        }
        Value::Array(items) => {
            for (idx, item) in items.iter().enumerate() {
                assert_json_no_nan_or_inf(route, item, &format!("{path}[{idx}]"));
            }
        }
        Value::Object(map) => {
            for (k, v) in map {
                assert_json_no_nan_or_inf(route, v, &format!("{path}.{k}"));
            }
        }
        Value::Null | Value::Bool(_) => {}
    }
}

async fn send_raw(
    app: &Router,
    method: Method,
    uri: &str,
    content_type: Option<&str>,
    body: String,
) -> (StatusCode, Option<String>, String) {
    let mut builder = Request::builder().method(method.clone()).uri(uri);
    if let Some(ct) = content_type {
        builder = builder.header(header::CONTENT_TYPE, ct);
    }
    let req = builder
        .body(Body::from(body))
        .unwrap_or_else(|e| panic!("failed to build request {method} {uri}: {e}"));
    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("oneshot failed for {method} {uri}: {e}"));
    let status = resp.status();
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .map(str::to_string);
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("failed collecting body for {method} {uri}: {e}"))
        .to_bytes();
    let text = String::from_utf8(bytes.to_vec())
        .unwrap_or_else(|e| panic!("non-UTF-8 body for {method} {uri}: {e}"));
    (status, ct, text)
}

async fn send_json(app: &Router, method: Method, uri: &str, payload: Option<Value>) -> (StatusCode, Value) {
    let (ct, body) = match payload {
        Some(v) => (Some("application/json"), v.to_string()),
        None => (None, String::new()),
    };
    let (status, _, text) = send_raw(app, method.clone(), uri, ct, body).await;
    let parsed: Value = serde_json::from_str(&text).unwrap_or_else(|e| {
        let preview: String = text.chars().take(240).collect();
        panic!("invalid JSON from {method} {uri} (status {status}): {e}\npreview: {preview}");
    });
    (status, parsed)
}

#[tokio::test]
async fn tng_spectra_archive_status_contract() {
    let (app, _guard) = build_demo_app("tng_archive_status");

    // Valid GET
    let (status, body) = send_json(&app, Method::GET, "/api/tng/spectra/archive/status", None).await;
    assert_eq!(status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/tng/spectra/archive/status", &body, "$");
    assert!(body["active_count"].is_u64());
    assert!(body["total_count"].is_u64());
    assert!(body["jobs"].is_array());

    // Malformed method (POST to GET-only route -> 405 Method Not Allowed)
    let (bad_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/tng/spectra/archive/status",
        Some("application/json"),
        "{}".to_string(),
    )
    .await;
    assert!(
        bad_status.is_client_error(),
        "expected 4xx for POST /api/tng/spectra/archive/status, got {bad_status}"
    );
}

#[tokio::test]
async fn vo_samp_send_and_session_roundtrip_contract() {
    let (app, _guard) = build_demo_app("vo_samp_session");

    // 2. POST /api/vo/samp/send — valid payload (returns 200 with structured status even without a local SAMP hub)
    let (status, samp_body) = send_json(
        &app,
        Method::POST,
        "/api/vo/samp/send",
        Some(json!({
            "mtype": "coord.pointAt.sky",
            "ra_deg": 180.0,
            "dec_deg": 45.0,
            "name": "Contract Test Pointing"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/vo/samp/send", &samp_body, "$");
    assert!(samp_body["ok"].is_boolean());
    assert!(samp_body["hub_detected"].is_boolean());
    assert_eq!(samp_body["mtype"], "coord.pointAt.sky");
    assert!(samp_body["status_message"].is_string());

    // Malformed /api/vo/samp/send (bad type -> 4xx)
    let (bad_samp_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/vo/samp/send",
        Some("application/json"),
        r#"{"ra_deg": "not-a-number"}"#.to_string(),
    )
    .await;
    assert!(
        bad_samp_status.is_client_error(),
        "expected 4xx for malformed /api/vo/samp/send, got {bad_samp_status}"
    );

    // 3. POST /api/session/export — valid payload
    let state_payload = SessionStatePayload {
        scale: "CGM".into(),
        object_id: "cgm-488530".into(),
        galaxy_label: "TNG50-1 #488530".into(),
        suite: "TNG50-1".into(),
        snapshot_source: Some("demo-cgm".into()),
        redshift: 0.25,
        r200c_kpc: Some(215.0),
        active_field: "OVI".into(),
        render_mode: "absorption".into(),
        active_emission_line: Some("OVI_1032".into()),
        theme: "dark".into(),
        layout_mode: "split".into(),
        active_tab: "spectra".into(),
        camera: SessionCameraState::default(),
        sightline: SessionSightlineState::default(),
        instrument: SessionInstrumentState::default(),
        layers: json!({ "gas": true }),
        transfer: json!({ "preset": "thor" }),
        active_overlays: vec!["COS-Halos".into()],
        active_modules: vec!["radial".into()],
        filters: json!({}),
        favorites: vec![],
        extra: BTreeMap::new(),
    };
    let (exp_status, bundle_json) = send_json(
        &app,
        Method::POST,
        "/api/session/export",
        Some(serde_json::to_value(&state_payload).unwrap()),
    )
    .await;
    assert_eq!(exp_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/session/export", &bundle_json, "$");
    assert_eq!(bundle_json["schemaVersion"], 1);
    assert_eq!(
        bundle_json["sha256_fingerprint"].as_str().map(str::len),
        Some(64)
    );

    // Malformed /api/session/export (bad JSON syntax -> 4xx)
    let (bad_exp_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/session/export",
        Some("application/json"),
        "{not-json".to_string(),
    )
    .await;
    assert!(
        bad_exp_status.is_client_error(),
        "expected 4xx for malformed /api/session/export, got {bad_exp_status}"
    );

    // 4. POST /api/session/validate — valid bundle from step 3
    let (val_status, val_body) = send_json(
        &app,
        Method::POST,
        "/api/session/validate",
        Some(bundle_json),
    )
    .await;
    assert_eq!(val_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/session/validate", &val_body, "$");
    assert_eq!(val_body["valid"], true);
    assert_eq!(val_body["integrity_verified"], true);

    // Malformed /api/session/validate (bad JSON syntax -> 4xx)
    let (bad_val_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/session/validate",
        Some("application/json"),
        "{not-json".to_string(),
    )
    .await;
    assert!(
        bad_val_status.is_client_error(),
        "expected 4xx for malformed /api/session/validate, got {bad_val_status}"
    );
}

#[tokio::test]
async fn nebular_bpt_contract() {
    let (app, _guard) = build_demo_app("nebular_bpt");

    // 5. POST /api/nebular/bpt — valid payload
    let (status, body) = send_json(
        &app,
        Method::POST,
        "/api/nebular/bpt",
        Some(json!({
            "source": "demo_nebular_disk",
            "size": 32,
            "redshift": 0.5,
            "dust_law": "calzetti2000"
        })),
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/nebular/bpt", &body, "$");
    assert_eq!(body["source"], "demo_nebular_disk");
    assert!(body.as_object().is_some_and(|m| m.len() > 2));

    // Malformed /api/nebular/bpt (unsupported dust_law -> 400 Bad Request)
    let (bad_status, bad_body) = send_json(
        &app,
        Method::POST,
        "/api/nebular/bpt",
        Some(json!({
            "source": "demo_nebular_disk",
            "dust_law": "nonexistent_dust_law_xyz"
        })),
    )
    .await;
    assert!(
        bad_status.is_client_error(),
        "expected 4xx for unsupported dust_law, got {bad_status}"
    );
    assert!(bad_body["error"].is_string());
}

#[tokio::test]
async fn bayesian_infer_absorber_and_export_contract() {
    let (app, _guard) = build_demo_app("bayesian_contract");

    // Fetch built-in preset observations so the inference payload matches exact schema
    let (preset_status, presets_json) =
        send_json(&app, Method::GET, "/api/bayesian/presets", None).await;
    assert_eq!(preset_status, StatusCode::OK);
    let first_preset = &presets_json["presets"][0];

    // 6. POST /api/bayes/infer-absorber — valid payload (fast MCMC budget)
    let (infer_status, infer_body) = send_json(
        &app,
        Method::POST,
        "/api/bayes/infer-absorber",
        Some(json!({
            "observations": first_preset["observations"],
            "redshift": first_preset["redshift"],
            "cloudy_model": "c23-fg20",
            "model_kind": "single_phase_pie",
            "n_walkers": 20,
            "n_burn": 40,
            "n_steps": 60,
            "seed": 4242,
            "compute_evidence": false,
            "system_name": first_preset["name"]
        })),
    )
    .await;
    assert_eq!(infer_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/bayes/infer-absorber", &infer_body, "$");
    assert_eq!(infer_body["parameters"].as_array().map(Vec::len), Some(6));
    assert!(infer_body["corner_pairs"].is_array());
    assert!(infer_body["apj_latex"].is_string());

    // Malformed /api/bayes/infer-absorber (wrong observations type -> 4xx)
    let (bad_infer_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/bayes/infer-absorber",
        Some("application/json"),
        r#"{"observations": "not-a-list"}"#.to_string(),
    )
    .await;
    assert!(
        bad_infer_status.is_client_error(),
        "expected 4xx for malformed /api/bayes/infer-absorber, got {bad_infer_status}"
    );

    // 7. POST /api/bayesian/export — valid payload (CSV export of inferred result)
    let (exp_status, exp_ct, exp_text) = send_raw(
        &app,
        Method::POST,
        "/api/bayesian/export",
        Some("application/json"),
        json!({
            "format": "csv",
            "result": infer_body
        })
        .to_string(),
    )
    .await;
    assert_eq!(exp_status, StatusCode::OK);
    assert!(
        exp_ct
            .as_deref()
            .is_some_and(|ct| ct.contains("text/csv")),
        "expected text/csv content-type, got {exp_ct:?}"
    );
    assert!(!exp_text.trim().is_empty());

    // Malformed /api/bayesian/export (missing both result and infer_request -> 400 Bad Request)
    let (bad_exp_status, bad_exp_body) = send_json(
        &app,
        Method::POST,
        "/api/bayesian/export",
        Some(json!({ "format": "csv" })),
    )
    .await;
    assert_eq!(bad_exp_status, StatusCode::BAD_REQUEST);
    assert!(bad_exp_body["error"].is_string());
}

#[tokio::test]
async fn outflows_loading_and_bernoulli_contract() {
    let (app, _guard) = build_demo_app("outflows_contract");

    // 8. POST /api/outflows/loading — valid payload
    let (load_status, load_body) = send_json(
        &app,
        Method::POST,
        "/api/outflows/loading",
        Some(json!({
            "source": "demo_starburst_wind",
            "cone_half_angle_deg": 55.0
        })),
    )
    .await;
    assert_eq!(load_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/outflows/loading", &load_body, "$");
    assert_eq!(load_body["source"], "demo_starburst_wind");
    assert!(load_body["source_label"].is_string());

    // Malformed /api/outflows/loading (bad type -> 4xx)
    let (bad_load_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/outflows/loading",
        Some("application/json"),
        r#"{"source": 12345}"#.to_string(),
    )
    .await;
    assert!(
        bad_load_status.is_client_error(),
        "expected 4xx for malformed /api/outflows/loading, got {bad_load_status}"
    );

    // 9. POST /api/outflows/bernoulli — valid payload
    let (bern_status, bern_body) = send_json(
        &app,
        Method::POST,
        "/api/outflows/bernoulli",
        Some(json!({
            "source": "demo_starburst_wind",
            "map_size": 32
        })),
    )
    .await;
    assert_eq!(bern_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/outflows/bernoulli", &bern_body, "$");
    assert_eq!(bern_body["source"], "demo_starburst_wind");
    assert!(bern_body["source_label"].is_string());

    // Malformed /api/outflows/bernoulli (bad JSON -> 4xx)
    let (bad_bern_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/outflows/bernoulli",
        Some("application/json"),
        "{not-json".to_string(),
    )
    .await;
    assert!(
        bad_bern_status.is_client_error(),
        "expected 4xx for malformed /api/outflows/bernoulli, got {bad_bern_status}"
    );
}

#[tokio::test]
async fn substructure_shmf_and_tbtf_contract() {
    let (app, _guard) = build_demo_app("substructure_contract");

    // 10. POST /api/substructure/shmf — valid payload
    let (shmf_status, shmf_body) = send_json(
        &app,
        Method::POST,
        "/api/substructure/shmf",
        Some(json!({
            "preset": "milky_way_tng50",
            "physics_mode": "baryonic",
            "n_mc": 50
        })),
    )
    .await;
    assert_eq!(shmf_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/substructure/shmf", &shmf_body, "$");
    assert!(shmf_body["preset"].is_string());
    assert!(shmf_body["physics_mode"].is_string());
    assert!(shmf_body["host_m200_msun"].is_number());
    assert!(shmf_body["host_r200_kpc"].is_number());
    assert!(shmf_body["shmf"].is_object());
    assert!(shmf_body["radial_bins"].is_array());
    assert!(shmf_body["inner_depletion_ratio"].is_number());

    // Malformed /api/substructure/shmf (unknown preset -> 400 Bad Request)
    let (bad_shmf_status, bad_shmf_body) = send_json(
        &app,
        Method::POST,
        "/api/substructure/shmf",
        Some(json!({ "preset": "nonexistent_preset_xyz" })),
    )
    .await;
    assert_eq!(bad_shmf_status, StatusCode::BAD_REQUEST);
    assert!(bad_shmf_body["error"].is_string());

    // 11. POST /api/substructure/tbtf — valid payload
    let (tbtf_status, tbtf_body) = send_json(
        &app,
        Method::POST,
        "/api/substructure/tbtf",
        Some(json!({
            "preset": "milky_way_tng50",
            "physics_mode": "baryonic",
            "n_mc": 50
        })),
    )
    .await;
    assert_eq!(tbtf_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/substructure/tbtf", &tbtf_body, "$");
    assert!(tbtf_body["preset"].is_string());
    assert!(tbtf_body["physics_mode"].is_string());
    assert!(tbtf_body["host_m200_msun"].is_number());
    assert!(tbtf_body["tbtf"].is_object());

    // Malformed /api/substructure/tbtf (unsupported physics_mode -> 400 Bad Request)
    let (bad_tbtf_status, bad_tbtf_body) = send_json(
        &app,
        Method::POST,
        "/api/substructure/tbtf",
        Some(json!({ "physics_mode": "invalid_physics_mode" })),
    )
    .await;
    assert_eq!(bad_tbtf_status, StatusCode::BAD_REQUEST);
    assert!(bad_tbtf_body["error"].is_string());
}

#[tokio::test]
async fn dm_fit_profiles_and_compare_dual_volume_contract() {
    let (app, _guard) = build_demo_app("dm_and_compare");

    // 12. POST /api/dm/fit-profiles — valid payload
    let (dm_status, dm_body) = send_json(
        &app,
        Method::POST,
        "/api/dm/fit-profiles",
        Some(json!({
            "source": "tng50_mw_nfw",
            "upsilon_disk": 0.5,
            "upsilon_bulge": 0.7
        })),
    )
    .await;
    assert_eq!(dm_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/dm/fit-profiles", &dm_body, "$");
    assert_eq!(dm_body["source"], "tng50_mw_nfw");
    assert!(dm_body["csv"].as_str().is_some_and(|s| !s.is_empty()));
    assert!(dm_body["apj_latex"].as_str().is_some_and(|s| !s.is_empty()));

    // Malformed /api/dm/fit-profiles (unparseable SPARC table -> 400 Bad Request)
    let (bad_dm_status, bad_dm_body) = send_json(
        &app,
        Method::POST,
        "/api/dm/fit-profiles",
        Some(json!({
            "sparc_table_text": "not a valid sparc rotation curve table"
        })),
    )
    .await;
    assert_eq!(bad_dm_status, StatusCode::BAD_REQUEST);
    assert!(bad_dm_body["error"].is_string());

    // 13. POST /api/compare/dual-volume — valid payload
    let (cmp_status, cmp_body) = send_json(
        &app,
        Method::POST,
        "/api/compare/dual-volume",
        Some(json!({
            "sim_a": {
                "id": "cgm-488530",
                "name": "Subhalo 488530",
                "suite": "TNG50-1",
                "scale": "CGM",
                "m200c_msun": 1.595e12,
                "r200c_kpc": 246.4
            },
            "sim_b": {
                "id": "cgm-m12i",
                "name": "Halo m12i",
                "suite": "FIRE-2",
                "scale": "CGM",
                "m200c_msun": 7.83e11,
                "r200c_kpc": 189.8
            },
            "field": "OVI",
            "scale_mode": "virial",
            "view": "face_on",
            "grid_size": 32
        })),
    )
    .await;
    assert_eq!(cmp_status, StatusCode::OK);
    assert_json_no_nan_or_inf("/api/compare/dual-volume", &cmp_body, "$");
    assert_eq!(cmp_body["grid_size"], 32);
    assert_eq!(cmp_body["map_a"].as_array().map(Vec::len), Some(32 * 32));
    assert_eq!(cmp_body["map_b"].as_array().map(Vec::len), Some(32 * 32));
    assert_eq!(
        cmp_body["residual_map"].as_array().map(Vec::len),
        Some(32 * 32)
    );
    assert!(cmp_body["covering_fractions"].is_array());
    assert!(cmp_body["scorecard"].is_object());

    // Malformed /api/compare/dual-volume (bad sim_a type -> 4xx)
    let (bad_cmp_status, _, _) = send_raw(
        &app,
        Method::POST,
        "/api/compare/dual-volume",
        Some("application/json"),
        r#"{"sim_a": "invalid"}"#.to_string(),
    )
    .await;
    assert!(
        bad_cmp_status.is_client_error(),
        "expected 4xx for malformed /api/compare/dual-volume, got {bad_cmp_status}"
    );
}

#[tokio::test]
async fn toolkit_upload_inspect_utf8_and_negative_contract() {
    let (app, _guard) = build_demo_app("toolkit_upload_contract");

    // 1. Valid CSV with multi-byte UTF-8 characters straddling byte 200
    let long_prefix = "x".repeat(199);
    let csv_body = format!("lambda_A,flux\n{long_prefix}Åμ—rest,1.23e-16\n");
    let (status, _, text) = send_raw(
        &app,
        Method::POST,
        "/api/toolkit-upload/inspect?toolkit=cloudy&filename=spectrum.csv",
        Some("text/csv"),
        csv_body,
    )
    .await;
    assert_eq!(status, StatusCode::OK);
    let parsed: Value = serde_json::from_str(&text).expect("valid JSON response");
    assert_json_no_nan_or_inf("/api/toolkit-upload/inspect", &parsed, "$");
    assert_eq!(parsed["toolkit"], "cloudy");
    assert_eq!(parsed["format"], "csv");
    assert!(parsed["upload_ref"]
        .as_str()
        .is_some_and(|s| s.starts_with("upload://cloudy/")));
    assert!(parsed["preview_lines"][1]
        .as_str()
        .is_some_and(|s| s.ends_with("...")));

    // 2. Unsupported toolkit -> 400 Bad Request
    let (bad_status, bad_body) = send_json(
        &app,
        Method::POST,
        "/api/toolkit-upload/inspect?toolkit=invalid_toolkit&filename=test.csv",
        None,
    )
    .await;
    assert_eq!(bad_status, StatusCode::BAD_REQUEST);
    assert!(bad_body["error"].is_string());
}
