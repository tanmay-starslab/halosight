//! Wave 149 API Hardening & Fuzz Regression Tests.
//!
//! Covers:
//! - Redacted error responses (no leaked host filesystem paths in `movie_api` or fs endpoints)
//! - Finite/non-negative validation on `GET /api/spectrum?z_obs=...` and `synthesis.redshift`
//! - Finite/positive `box_size` and `n >= 1` validation on `/api/local-viz/*`
//! - Malformed JSON, deeply nested JSON, oversized payloads, path traversal, symlinks, NUL bytes
//! - Missing snapshots, invalid query parameters, WS/SSE upgrade/error handling, and concurrency.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::path::PathBuf;
use tower::ServiceExt;

fn unique_temp_dir(prefix: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "{prefix}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).unwrap();
    dir
}

fn test_app() -> (axum::Router, PathBuf) {
    let tmp = unique_temp_dir("cgs-w149-fuzz");
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    (app, tmp)
}

async fn send_json(
    app: &axum::Router,
    req: Request<Body>,
) -> (StatusCode, String, serde_json::Value) {
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "Expected JSON body (status={status}, ct={ct}), got {:?}: {e}",
            String::from_utf8_lossy(&bytes)
        )
    });
    (status, ct, json)
}

#[tokio::test]
async fn spectrum_rejects_non_finite_and_negative_z_obs_and_synthesis_redshift() {
    let (app, tmp) = test_app();

    for uri in [
        "/api/spectrum?z_obs=NaN",
        "/api/spectrum?z_obs=Infinity",
        "/api/spectrum?z_obs=-Infinity",
        "/api/spectrum?z_obs=-0.5",
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, ct, json) = send_json(&app, req).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri}, json={json}");
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(
            json["error"]
                .as_str()
                .is_some_and(|m| m.contains("redshift")),
            "uri={uri}, json={json}"
        );
    }

    // POST /api/spectrum with negative synthesis.redshift
    let mut synth = serde_json::to_value(cgs_core::SynthesisConfig::default()).unwrap();
    synth["redshift"] = serde_json::json!(-2.0);
    let body = serde_json::json!({ "synthesis": synth }).to_string();
    let req = Request::builder()
        .method("POST")
        .uri("/api/spectrum")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body))
        .unwrap();
    let (status, ct, json) = send_json(&app, req).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "json={json}");
    assert!(ct.starts_with("application/json"), "ct={ct}");
    assert!(
        json["error"]
            .as_str()
            .is_some_and(|m| m.contains("synthesis.redshift")),
        "json={json}"
    );

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn local_viz_endpoints_reject_non_finite_or_non_positive_box_size_and_zero_n() {
    let (app, tmp) = test_app();

    let bad_uris = [
        "/api/local-viz/manifest_v2.json?box_size=NaN",
        "/api/local-viz/manifest_v2.json?box_size=Infinity",
        "/api/local-viz/manifest_v2.json?box_size=-10",
        "/api/local-viz/manifest_v2.json?box_size=0",
        "/api/local-viz/manifest_v2.json?n=0",
        "/api/local-viz/gas/L0/nH.u8.gz?box_size=NaN",
        "/api/local-viz/gas/L0/nH.u8.gz?n=0",
        "/api/local-viz/stars/S0/gri.rgba.gz?box_size=-5",
        "/api/local-viz/stars/S0/gri.rgba.gz?n=0",
    ];

    for uri in bad_uris {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, ct, json) = send_json(&app, req).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri}, json={json}");
        assert!(ct.starts_with("application/json"), "uri={uri}, ct={ct}");
        assert!(json["error"].is_string(), "uri={uri}, json={json}");
    }

    let _ = std::fs::remove_dir_all(&tmp);
}

#[cfg(unix)]
#[tokio::test]
async fn movie_frame_error_redacts_host_directory_path_on_symlink_rejection() {
    use std::os::unix::fs::MetadataExt;
    let (app, tmp) = test_app();
    let uid = std::fs::metadata(&tmp).unwrap().uid();
    let movie_root = std::env::temp_dir().join(format!("halosight-movies-u{uid}"));
    let _ = std::fs::create_dir_all(&movie_root);
    let job_id = format!("w149_symlink_job_{}", std::process::id());
    let link_path = movie_root.join(&job_id);
    let target_dir = tmp.join("outside_target");
    std::fs::create_dir_all(&target_dir).unwrap();
    let _ = std::fs::remove_file(&link_path);
    std::os::unix::fs::symlink(&target_dir, &link_path).unwrap();

    // Minimal valid PNG header so PNG magic validation passes and hits dir preparation.
    let png_stub: &[u8] = &[0x89, b'P', b'N', b'G', 0x0D, 0x0A, 0x1A, 0x0A, 0, 0, 0, 0];
    let req = Request::builder()
        .method("POST")
        .uri(format!("/api/movie/frame?job={job_id}&index=0"))
        .header(header::CONTENT_TYPE, "image/png")
        .body(Body::from(png_stub))
        .unwrap();
    let (status, ct, json) = send_json(&app, req).await;
    let _ = std::fs::remove_file(&link_path);
    let _ = std::fs::remove_dir_all(&tmp);

    assert_eq!(status, StatusCode::FORBIDDEN, "json={json}");
    assert!(ct.starts_with("application/json"), "ct={ct}");
    let err = json["error"].as_str().unwrap_or("");
    let root_str = movie_root.to_string_lossy();
    assert!(
        !err.contains(root_str.as_ref()),
        "movie_frame error leaked host directory path '{root_str}': {err}"
    );
}

#[tokio::test]
async fn fuzz_malformed_json_oversized_traversal_missing_snapshots_and_ws_sse() {
    let (app, tmp) = test_app();

    // 1. Malformed & deeply nested JSON -> clean 4xx
    let deep_json = format!("{}{}", "[".repeat(300), "]".repeat(300));
    for (uri, payload) in [
        ("/api/ray/cast", "{not json"),
        ("/api/ray/cast", deep_json.as_str()),
        ("/api/simulation/open", "{not json"),
        ("/api/maps/render", deep_json.as_str()),
    ] {
        let req = Request::builder()
            .method("POST")
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, _, json) = send_json(&app, req).await;
        assert!(status.is_client_error(), "uri={uri}, status={status}");
        assert!(json["error"].is_string());
    }

    // 2. Oversized body (> 2MB default Axum limit) -> 413 Payload Too Large
    let big_body = format!("{{\"x\":\"{}\"}}", "a".repeat(2 * 1024 * 1024 + 4096));
    let req = Request::builder()
        .method("POST")
        .uri("/api/ray/cast")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(big_body))
        .unwrap();
    let (status, _, json) = send_json(&app, req).await;
    assert_eq!(status, StatusCode::PAYLOAD_TOO_LARGE, "json={json}");

    // 3. Path traversal, NUL bytes, and missing snapshots -> clean 4xx, zero leaked host paths
    for uri in [
        "/api/fs/list?dir=../../outside_w149",
        "/api/fs/list?dir=foo%00bar",
        "/api/fs/read?path=../../outside_w149.csv",
        "/api/fs/read?path=foo%00bar.csv",
        "/api/envs/ops/nonexistent_op_w149/events",
    ] {
        let req = Request::builder()
            .method("GET")
            .uri(uri)
            .body(Body::empty())
            .unwrap();
        let (status, _, json) = send_json(&app, req).await;
        assert!(status.is_client_error(), "uri={uri}, status={status}, json={json}");
        let err = json["error"].as_str().unwrap_or("");
        assert!(!err.contains(&tmp.to_string_lossy().to_string()));
    }

    for payload in [
        serde_json::json!({"path_or_preset": "../../missing_w149.hdf5"}),
        serde_json::json!({"path_or_preset": "bad\0snap.hdf5"}),
        serde_json::json!({"path_or_preset": "/nonexistent_dir_w149/missing.hdf5"}),
    ] {
        let req = Request::builder()
            .method("POST")
            .uri("/api/simulation/open")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let (status, _, json) = send_json(&app, req).await;
        assert!(status.is_client_error(), "payload={payload}, status={status}, json={json}");
    }

    // 4. Plain HTTP GET to WebSocket endpoints (missing Upgrade header) -> clean 4xx, never 500
    for ws_uri in ["/ws/telemetry", "/ws/live"] {
        let req = Request::builder()
            .method("GET")
            .uri(ws_uri)
            .body(Body::empty())
            .unwrap();
        let resp = app.clone().oneshot(req).await.unwrap();
        assert!(
            resp.status().is_client_error(),
            "ws_uri={ws_uri}, status={}",
            resp.status()
        );
    }

    let _ = std::fs::remove_dir_all(&tmp);
}

#[tokio::test]
async fn concurrent_mixed_fuzz_requests_never_panic_or_500() {
    let (app, tmp) = test_app();
    let mut handles = Vec::with_capacity(32);

    for i in 0..32usize {
        let app_clone = app.clone();
        handles.push(tokio::spawn(async move {
            let req = match i % 4 {
                0 => Request::builder()
                    .method("GET")
                    .uri("/api/spectrum?z_obs=NaN")
                    .body(Body::empty())
                    .unwrap(),
                1 => Request::builder()
                    .method("GET")
                    .uri("/api/local-viz/manifest_v2.json?box_size=Infinity")
                    .body(Body::empty())
                    .unwrap(),
                2 => Request::builder()
                    .method("POST")
                    .uri("/api/ray/cast")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{malformed"))
                    .unwrap(),
                _ => Request::builder()
                    .method("GET")
                    .uri("/api/fs/list?dir=../../escape")
                    .body(Body::empty())
                    .unwrap(),
            };
            let resp = app_clone.oneshot(req).await.unwrap();
            resp.status()
        }));
    }

    for h in handles {
        let status = h.await.expect("concurrent task panicked");
        assert!(
            status.is_client_error(),
            "expected clean 4xx under concurrent fuzz load, got {status}"
        );
    }

    let _ = std::fs::remove_dir_all(&tmp);
}
