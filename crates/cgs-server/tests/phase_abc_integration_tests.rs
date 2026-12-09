//! End-to-end integration & HTTP contract tests covering the full Phase A + B + C stack.
//!
//! Boots the real Axum router via `cgs_server::build_router(AppState::new(...))` and verifies
//! that every Phase A, Phase B, and Phase C status/discovery/lifecycle endpoint returns a valid
//! HTTP 200 JSON contract with zero panics:
//!
//! - Phase A1: `GET /api/backends/status`
//! - Phase A2: `GET /api/upstream/browse`
//! - Phase A4: `GET /api/cluster/status`
//! - Phase A5/C3/C4: `GET /api/orchestrator/templates`
//! - Phase B1: `GET /api/yt-workbench/status`
//! - Phase B2: `GET /api/upstream-spec/status`
//! - Phase B3: `GET /api/upstream-rt/status`
//! - Phase B4: `GET /api/upstream-dynamics/status`
//! - Phase B5: `GET /api/upstream-sed/status`
//! - Phase C1: `GET /api/terminal/sessions`
//! - Phase C2: `GET /api/workers`

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::Value;
use std::path::PathBuf;
use tower::ServiceExt;

fn make_temp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "cgs-w75e-phase-abc-{tag}-{}",
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    let _ = std::fs::create_dir_all(&dir);
    dir
}

async fn get_json(app: &axum::Router, uri: &str) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("GET")
        .uri(uri)
        .body(Body::empty())
        .unwrap();
    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("Router error on GET {uri}: {e:?}"));
    let status = resp.status();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("Body read error on GET {uri}: {e:?}"))
        .to_bytes();
    let json: Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "Expected valid JSON on GET {uri} (status={status}), got {:?}: {e}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, json)
}

async fn post_json(app: &axum::Router, uri: &str, payload: &Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method("POST")
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(payload.to_string()))
        .unwrap();
    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("Router error on POST {uri}: {e:?}"));
    let status = resp.status();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("Body read error on POST {uri}: {e:?}"))
        .to_bytes();
    let json: Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "Expected valid JSON on POST {uri} (status={status}), got {:?}: {e}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, json)
}

#[tokio::test]
async fn phase_abc_all_eleven_endpoints_return_valid_200_json_contracts() {
    let tmp = make_temp_dir("all-11");
    let ui_dir = tmp.join("ui");
    let cache_dir = tmp.join("cache");
    let _ = std::fs::create_dir_all(&ui_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    // Seed a fixture file inside cache_dir so /api/upstream/browse sees a known file.
    let sample_fits = cache_dir.join("phase_abc_probe.fits");
    std::fs::write(&sample_fits, b"SIMPLE  =                    T").unwrap();

    let state = AppState::new(ui_dir, cache_dir.clone()).with_auth_token("");
    let app = build_router(state);

    // 1. Phase A1: GET /api/backends/status
    let (status, backends) = get_json(&app, "/api/backends/status").await;
    assert_eq!(status, StatusCode::OK, "/api/backends/status failed: {backends}");
    assert_eq!(backends["ok"], Value::Bool(true));
    assert!(
        backends["packages"].as_array().is_some_and(|p| p.len() >= 46),
        "expected >= 46 packages in /api/backends/status"
    );
    assert!(
        backends["python_executable"].as_str().is_some_and(|s| !s.is_empty()),
        "expected non-empty python_executable"
    );

    // 2. Phase A2: GET /api/upstream/browse (default root + explicit cache_dir)
    let (status, browse_default) = get_json(&app, "/api/upstream/browse").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/upstream/browse failed: {browse_default}"
    );
    assert!(
        browse_default["entries"].is_array(),
        "expected entries array in /api/upstream/browse"
    );
    let browse_uri = format!("/api/upstream/browse?dir={}", cache_dir.display());
    let (status, browse_cache) = get_json(&app, &browse_uri).await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/upstream/browse?dir=... failed: {browse_cache}"
    );
    assert!(
        browse_cache["entries"]
            .as_array()
            .is_some_and(|entries| entries.iter().any(|e| e["name"] == "phase_abc_probe.fits")),
        "expected seeded fixture file in /api/upstream/browse?dir=..."
    );

    // 3. Phase B1: GET /api/yt-workbench/status
    let (status, yt) = get_json(&app, "/api/yt-workbench/status").await;
    assert_eq!(status, StatusCode::OK, "/api/yt-workbench/status failed: {yt}");
    assert!(
        yt["supported_frontends"].as_array().is_some_and(|f| f.len() >= 8),
        "expected >= 8 supported_frontends in /api/yt-workbench/status"
    );
    assert_eq!(yt["install_command"], "pip install yt unyt");

    // 4. Phase B2: GET /api/upstream-spec/status
    let (status, spec) = get_json(&app, "/api/upstream-spec/status").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/upstream-spec/status failed: {spec}"
    );
    assert_eq!(spec["total_packages_count"], 8);
    for pkg in [
        "trident",
        "linetools",
        "VoigtFit",
        "rbcodes",
        "pyigm",
        "specutils",
        "salsa",
        "astropy",
    ] {
        assert!(
            spec["packages"].get(pkg).is_some(),
            "missing package '{pkg}' in /api/upstream-spec/status"
        );
    }

    // 5. Phase B3: GET /api/upstream-rt/status
    let (status, rt) = get_json(&app, "/api/upstream-rt/status").await;
    assert_eq!(status, StatusCode::OK, "/api/upstream-rt/status failed: {rt}");
    let rt_engines = rt["engines"]
        .as_array()
        .expect("expected engines array in /api/upstream-rt/status");
    assert_eq!(rt_engines.len(), 7);
    for engine_id in [
        "cloudy",
        "pyneb",
        "radmc3d",
        "rascas",
        "powderday",
        "thor",
        "smart",
    ] {
        assert!(
            rt_engines.iter().any(|e| e["id"] == engine_id),
            "missing engine '{engine_id}' in /api/upstream-rt/status"
        );
    }

    // 6. Phase B4: GET /api/upstream-dynamics/status
    let (status, dyn_status) = get_json(&app, "/api/upstream-dynamics/status").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/upstream-dynamics/status failed: {dyn_status}"
    );
    let dyn_libs = dyn_status["libraries"]
        .as_array()
        .expect("expected libraries array in /api/upstream-dynamics/status");
    for expected in [
        "agama", "galax", "gala", "galpy", "halox", "colossus", "emcee", "dynesty", "jax",
        "astropy",
    ] {
        assert!(
            dyn_libs.iter().any(|l| l["name"] == expected),
            "missing library '{expected}' in /api/upstream-dynamics/status"
        );
    }

    // 7. Phase B5: GET /api/upstream-sed/status
    let (status, sed) = get_json(&app, "/api/upstream-sed/status").await;
    assert_eq!(status, StatusCode::OK, "/api/upstream-sed/status failed: {sed}");
    assert_eq!(sed["total_count"], 11);
    let sed_pkgs = sed["packages"]
        .as_array()
        .expect("expected packages array in /api/upstream-sed/status");
    assert_eq!(sed_pkgs.len(), 11);
    for expected in [
        "msaexp",
        "grizli",
        "galapy",
        "dsps",
        "prospect",
        "bagpipes",
        "ppxf",
        "emcee",
        "dynesty",
        "nautilus",
        "astropy",
    ] {
        assert!(
            sed_pkgs.iter().any(|p| p["name"] == expected),
            "missing package '{expected}' in /api/upstream-sed/status"
        );
    }

    // 8. Phase A4: GET /api/cluster/status
    let (status, cluster) = get_json(&app, "/api/cluster/status").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/cluster/status failed: {cluster}"
    );
    assert!(
        cluster["slurm_available"].is_boolean(),
        "expected boolean slurm_available in /api/cluster/status"
    );
    assert!(
        cluster["partitions"].is_array(),
        "expected partitions array in /api/cluster/status"
    );
    assert!(
        cluster["active_jobs"].is_array(),
        "expected active_jobs array in /api/cluster/status"
    );

    // 9. Phase A5/C3/C4: GET /api/orchestrator/templates
    let (status, templates) = get_json(&app, "/api/orchestrator/templates").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/orchestrator/templates failed: {templates}"
    );
    assert!(
        templates["templates"].as_array().is_some_and(|t| t.len() >= 3),
        "expected >= 3 templates in /api/orchestrator/templates"
    );

    // 10. Phase C2: GET /api/workers
    let (status, workers) = get_json(&app, "/api/workers").await;
    assert_eq!(status, StatusCode::OK, "/api/workers failed: {workers}");
    assert!(
        workers["workers"].is_array(),
        "expected workers array in /api/workers"
    );

    // 11. Phase C1: GET /api/terminal/sessions
    let (status, sessions) = get_json(&app, "/api/terminal/sessions").await;
    assert_eq!(
        status,
        StatusCode::OK,
        "/api/terminal/sessions failed: {sessions}"
    );
    assert!(
        sessions["sessions"].is_array(),
        "expected sessions array in /api/terminal/sessions"
    );
    assert!(
        sessions["enabled"].is_boolean(),
        "expected boolean enabled flag in /api/terminal/sessions"
    );

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn phase_abc_cross_stack_security_and_lifecycle_contracts() {
    let tmp = make_temp_dir("lifecycle");
    let ui_dir = tmp.join("ui");
    let cache_dir = tmp.join("cache");
    let _ = std::fs::create_dir_all(&ui_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let state = AppState::new(ui_dir, cache_dir).with_auth_token("");
    let app = build_router(state);

    // Path traversal / outside-root guard on /api/upstream/browse
    let outside_dir = if cfg!(windows) {
        std::env::var("SystemRoot")
            .unwrap_or_else(|_| "C:/Windows".to_string())
            .replace('\\', "/")
    } else {
        "/etc".to_string()
    };
    let (status, _err) = get_json(&app, &format!("/api/upstream/browse?dir={outside_dir}")).await;
    assert_eq!(status, StatusCode::FORBIDDEN);

    // Cyclic DAG validation guard on /api/orchestrator/dags
    let cyclic = serde_json::json!({
        "name": "Phase ABC Cycle Guard",
        "nodes": [
            { "id": "a", "label": "Node A", "tool": "yt" },
            { "id": "b", "label": "Node B", "tool": "trident" }
        ],
        "edges": [
            { "from": "a", "to": "b" },
            { "from": "b", "to": "a" }
        ]
    });
    let (status, _err) = post_json(&app, "/api/orchestrator/dags", &cyclic).await;
    assert_eq!(status, StatusCode::BAD_REQUEST);

    // Worker health endpoint returns 200 JSON alongside /api/workers
    let (status, health) = get_json(&app, "/api/workers/health").await;
    assert_eq!(status, StatusCode::OK, "/api/workers/health failed: {health}");
    assert!(health.is_object());

    // Full orchestrator DAG lifecycle: create -> run -> approve -> slurm-status -> reject -> retry -> cancel
    let (status, created) = post_json(
        &app,
        "/api/orchestrator/dags",
        &serde_json::json!({ "template_id": "jwst-highz-sed-spec" }),
    )
    .await;
    assert_eq!(status, StatusCode::CREATED, "create jwst dag: {created}");
    let dag_id = created["dag"]["id"].as_str().unwrap().to_string();

    let (status, ran) = post_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/run"),
        &serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "run jwst dag: {ran}");
    assert_eq!(ran["dag"]["status"], "waiting_approval");

    let (status, approved) = post_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/nodes/galapy-dsps-sed/approve"),
        &serde_json::json!({ "approved": true, "auto_resume": true }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "approve galapy-dsps-sed: {approved}");
    assert_eq!(approved["dag"]["status"], "waiting_approval");

    let (status, slurm_st) = get_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/slurm-status"),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "slurm-status: {slurm_st}");
    assert_eq!(slurm_st["execution_target"], "slurm");

    let (status, rejected) = post_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/approve"),
        &serde_json::json!({ "approved": false, "note": "retry check" }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "reject prospector: {rejected}");
    assert_eq!(rejected["dag"]["status"], "failed");

    let (status, retried) = post_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/nodes/prospector-posterior/retry"),
        &serde_json::json!({ "params": { "sfh_bins": 8 }, "auto_resume": false }),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "retry prospector: {retried}");
    assert_eq!(retried["dag"]["status"], "idle");

    let (status, cancelled) = post_json(
        &app,
        &format!("/api/orchestrator/dags/{dag_id}/cancel"),
        &serde_json::json!({}),
    )
    .await;
    assert_eq!(status, StatusCode::OK, "cancel dag: {cancelled}");
    assert_eq!(cancelled["dag"]["status"], "cancelled");

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn orchestrator_mutating_endpoints_enforce_auth_token() {
    let tmp = make_temp_dir("orch-auth");
    let ui_dir = tmp.join("ui");
    let cache_dir = tmp.join("cache");
    let _ = std::fs::create_dir_all(&ui_dir);
    let _ = std::fs::create_dir_all(&cache_dir);

    let state = AppState::new(ui_dir, cache_dir).with_auth_token("secret-orchestrator-token");
    let app = build_router(state);

    // Unauthenticated POST /api/orchestrator/dags must be rejected with 401 Unauthorized.
    let (status, _body) = post_json(
        &app,
        "/api/orchestrator/dags",
        &serde_json::json!({ "template_id": "cgm-sightline-voigt-cloudy" }),
    )
    .await;
    assert_eq!(status, StatusCode::UNAUTHORIZED);

    // Authenticated POST /api/orchestrator/dags succeeds with 201 Created.
    let req = Request::builder()
        .method("POST")
        .uri("/api/orchestrator/dags")
        .header("content-type", "application/json")
        .header("authorization", "Bearer secret-orchestrator-token")
        .body(Body::from(
            serde_json::json!({ "template_id": "cgm-sightline-voigt-cloudy" }).to_string(),
        ))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::CREATED);

    let _ = std::fs::remove_dir_all(&tmp);
}
