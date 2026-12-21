//! Offline R4 `platform.server` HTTP error-hygiene audit suite.
//!
//! Verifies across all seven core API route groups (`labs`, `volume`, `hosted`, `simulation`,
//! `backends`, `catalog`, `system`) that:
//! 1. Malformed JSON bodies (syntax errors, truncated JSON, invalid UTF-8, wrong JSON types,
//!    deeply nested payloads, wrong/missing `Content-Type`, and oversized bodies) return clean
//!    structured JSON 4xx responses — never 5xx panics or leaked Rust/serde internals.
//! 2. Wrong HTTP methods return clean structured JSON `405 Method Not Allowed`.
//! 3. Oversize and invalid query/path parameters return clean structured JSON 4xx without leaking
//!    internal filesystem paths, raw OS errors, or stack traces.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::path::{Path, PathBuf};
use tower::ServiceExt;

const OVERSIZE_LEN: usize = 16 * 1024;
const VERY_LARGE_LEN: usize = 48 * 1024;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let dir = std::env::temp_dir().join(format!(
            "cgs-r4-err-hygiene-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).expect("create temp dir");
        Self(dir)
    }

    fn path(&self) -> &Path {
        &self.0
    }
}

impl Drop for TempDirGuard {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.0);
    }
}

fn test_app(tag: &str) -> (axum::Router, TempDirGuard) {
    let tmp = TempDirGuard::new(tag);
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).expect("create cache dir");
    let state = AppState::new(tmp.path().join("no-ui"), &cache_dir).without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8791");
    (build_router(state), tmp)
}

fn leak_needles(tmp_root: &Path) -> Vec<String> {
    let mut needles = vec![
        "cgs_core::".to_string(),
        "cgs_server::".to_string(),
        "expected struct ".to_string(),
        "expected enum ".to_string(),
        "unknown variant `".to_string(),
        "missing field `".to_string(),
        "panicked at".to_string(),
        "stack backtrace".to_string(),
        "RUST_BACKTRACE".to_string(),
        "os error".to_string(),
        "crates/cgs-server/src/".to_string(),
        "crates/cgs-core/src/".to_string(),
        "/etc/passwd".to_string(),
        "/home/".to_string(),
        "/scratch/".to_string(),
        env!("CARGO_MANIFEST_DIR").to_string(),
        tmp_root.to_string_lossy().into_owned(),
    ];
    let temp_str = std::env::temp_dir().to_string_lossy().into_owned();
    if !temp_str.is_empty() && temp_str != "/" {
        needles.push(temp_str);
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if trimmed.len() > 2 {
            needles.push(trimmed.to_string());
        }
    }
    needles
}

fn assert_no_internal_leaks(msg: &str, tmp_root: &Path, context: &str) {
    for needle in leak_needles(tmp_root) {
        assert!(
            !msg.contains(&needle),
            "{context}: error leaked internal detail '{needle}': {msg}"
        );
    }
    // Reject obvious Rust source locations like `foo.rs:123`
    let lower = msg.to_ascii_lowercase();
    assert!(
        !lower.contains(".rs:"),
        "{context}: error leaked source file location: {msg}"
    );
    assert!(
        !lower.contains("traceback (most recent call last)"),
        "{context}: error leaked Python traceback: {msg}"
    );
}

async fn send_expect_json_error(
    app: &axum::Router,
    req: Request<Body>,
    tmp_root: &Path,
    context: &str,
) -> (StatusCode, String) {
    let resp = app
        .clone()
        .oneshot(req)
        .await
        .unwrap_or_else(|e| panic!("{context}: oneshot failed: {e:?}"));
    let status = resp.status();
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    let bytes = resp
        .into_body()
        .collect()
        .await
        .unwrap_or_else(|e| panic!("{context}: body collect failed: {e:?}"))
        .to_bytes();
    assert!(
        ct.to_ascii_lowercase().starts_with("application/json"),
        "{context}: expected application/json Content-Type (status={status}), got '{ct}', body={:?}",
        String::from_utf8_lossy(&bytes)
    );
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap_or_else(|e| {
        panic!(
            "{context}: expected valid JSON error body (status={status}, ct={ct}): {e}; raw={:?}",
            String::from_utf8_lossy(&bytes)
        )
    });
    let err = json
        .get("error")
        .and_then(|v| v.as_str())
        .unwrap_or_else(|| panic!("{context}: missing string 'error' field in {json}"))
        .to_string();
    assert!(!err.trim().is_empty(), "{context}: blank error message in {json}");
    assert_no_internal_leaks(&err, tmp_root, context);
    (status, err)
}

#[tokio::test]
async fn malformed_json_bodies_return_clean_4xx_across_all_core_route_groups() {
    let (app, tmp) = test_app("malformed-json");

    // Exhaustive JSON-accepting mutating endpoints spanning all 7 route groups.
    let routes: &[(Method, &str, &str)] = &[
        // labs
        (Method::POST, "/api/labs/run", "labs"),
        (Method::PUT, "/api/labs/sessions/valid_session_01", "labs"),
        // volume
        (Method::POST, "/api/volume", "volume"),
        (Method::POST, "/api/volume/voxelize", "volume"),
        (Method::POST, "/api/volume/compare", "volume"),
        (Method::POST, "/api/volume/multilevel", "volume"),
        (Method::POST, "/api/local-viz/superres", "volume"),
        (Method::POST, "/api/local-viz/clipmap", "volume"),
        (Method::POST, "/api/volume/svo-manifest", "volume"),
        (Method::POST, "/api/volume/svo-bricks", "volume"),
        (Method::POST, "/api/volume/svo-zoom-plan", "volume"),
        (Method::POST, "/api/svo/benchmark", "volume"),
        // hosted
        (Method::POST, "/api/hosted/raycast", "hosted"),
        // simulation
        (Method::POST, "/api/simulation/inspect", "simulation"),
        (Method::POST, "/api/simulation/open", "simulation"),
        (Method::POST, "/api/simulation/cast-survey", "simulation"),
        (Method::POST, "/api/survey/absorber-catalog", "simulation"),
        (Method::POST, "/api/simulation/recenter", "simulation"),
        (Method::POST, "/api/hdf5/open", "simulation"),
        (Method::POST, "/api/snapshot/open", "simulation"),
        // backends
        (Method::POST, "/api/backends/mode", "backends"),
        (Method::POST, "/api/backends/install", "backends"),
        // catalog
        (Method::POST, "/api/catalog/inspect", "catalog"),
        (Method::POST, "/api/catalog/load", "catalog"),
        (Method::POST, "/api/catalog/query", "catalog"),
        // system
        (Method::POST, "/api/cache/quota", "system"),
    ];

    let deep_json = format!("{}{}", "[".repeat(256), "]".repeat(256));
    let invalid_utf8: Vec<u8> = vec![0x7b, 0x22, 0xff, 0xfe, 0x22, 0x7d];
    let bad_payloads: Vec<(&str, &str, Vec<u8>)> = vec![
        ("syntax_error", "application/json", b"{not-valid-json".to_vec()),
        ("truncated", "application/json", b"{\"id\":".to_vec()),
        ("invalid_utf8", "application/json", invalid_utf8),
        ("array_instead_of_object", "application/json", b"[1,2,3]".to_vec()),
        ("scalar_null", "application/json", b"null".to_vec()),
        ("deeply_nested", "application/json", deep_json.into_bytes()),
    ];

    for (method, uri, group) in routes {
        for (case, ct, body) in &bad_payloads {
            let ctx = format!("[{group}] {method} {uri} ({case})");
            let req = Request::builder()
                .method(method.clone())
                .uri(*uri)
                .header(header::CONTENT_TYPE, *ct)
                .body(Body::from(body.clone()))
                .unwrap();
            let (status, _err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
            assert!(
                status.is_client_error(),
                "{ctx}: expected 4xx, got {status}"
            );
            assert_ne!(status, StatusCode::METHOD_NOT_ALLOWED, "{ctx}: unexpected 405");
        }

        // Wrong / missing Content-Type must be rejected cleanly with 4xx on typed JSON routes.
        // (`lab_session_put_handler` reads raw `Bytes` directly, so skip Content-Type check there.)
        if *uri != "/api/labs/sessions/valid_session_01" {
            let ctx = format!("[{group}] {method} {uri} (wrong_content_type)");
            let req = Request::builder()
                .method(method.clone())
                .uri(*uri)
                .header(header::CONTENT_TYPE, "text/plain")
                .body(Body::from("plain text"))
                .unwrap();
            let (status, _err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
            assert_eq!(
                status,
                StatusCode::UNSUPPORTED_MEDIA_TYPE,
                "{ctx}: expected 415, got {status}"
            );
        }
    }

    // Oversized JSON payload (>2 MiB default Axum limit) -> 413 Payload Too Large across groups.
    let huge = format!("{{\"x\":\"{}\"}}", "a".repeat(2 * 1024 * 1024 + 4096));
    for (method, uri, group) in [
        (Method::POST, "/api/labs/run", "labs"),
        (Method::POST, "/api/volume/voxelize", "volume"),
        (Method::POST, "/api/hosted/raycast", "hosted"),
        (Method::POST, "/api/simulation/open", "simulation"),
        (Method::POST, "/api/backends/mode", "backends"),
        (Method::POST, "/api/catalog/query", "catalog"),
        (Method::POST, "/api/cache/quota", "system"),
    ] {
        let ctx = format!("[{group}] {method} {uri} (oversize_body)");
        let req = Request::builder()
            .method(method)
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(huge.clone()))
            .unwrap();
        let (status, _err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
        assert_eq!(
            status,
            StatusCode::PAYLOAD_TOO_LARGE,
            "{ctx}: expected 413, got {status}"
        );
    }

    // Wrong field types / invalid JSON values on routes that deserialize optional or typed fields.
    let wrong_types: &[(&str, &str, &str)] = &[
        ("labs", "/api/labs/run", r#"{"toolkit":123,"action":true,"options":"bad"}"#),
        ("volume", "/api/volume", r#"{"resolution":"many","cx":{}}"#),
        ("volume", "/api/volume/multilevel", r#"{"resolution":-5,"half_width_kpc":"big"}"#),
        ("volume", "/api/volume/compare", r#"{"resolution":"nope"}"#),
        ("volume", "/api/local-viz/superres", r#"{"target_kpc":"not-an-array"}"#),
        ("volume", "/api/local-viz/clipmap", r#"{"center_kpc":"oops"}"#),
        ("hosted", "/api/hosted/raycast", r#"{"ray":"bad"}"#),
        ("simulation", "/api/simulation/inspect", r#"{"path_or_preset":42}"#),
        ("simulation", "/api/simulation/cast-survey", r#"{"n_rays":"ten"}"#),
        ("simulation", "/api/survey/absorber-catalog", r#"{"num_rays":-1}"#),
        ("simulation", "/api/simulation/recenter", r#"{"center":"origin"}"#),
        ("simulation", "/api/snapshot/open", r#"{"path":[]}"#),
        ("backends", "/api/backends/mode", r#"{"reset":"yes","modes":[1,2]}"#),
        ("backends", "/api/backends/install", r#"{"id":999}"#),
        ("catalog", "/api/catalog/inspect", r#"{"path":false}"#),
        ("catalog", "/api/catalog/load", r#"{"path":123}"#),
        ("catalog", "/api/catalog/query", r#"{"limit":"all"}"#),
        ("system", "/api/cache/quota", r#"{"quota_mb":"lots"}"#),
        ("system", "/api/cache/quota", r#"{"quota_mb":-1}"#),
        ("system", "/api/cache/quota", r#"{"quota_mb":99999999999999999999999}"#),
    ];
    for (group, uri, payload) in wrong_types {
        let ctx = format!("[{group}] POST {uri} (wrong_type)");
        let req = Request::builder()
            .method(Method::POST)
            .uri(*uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(*payload))
            .unwrap();
        let (status, _err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
        assert!(
            matches!(
                status,
                StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
            ),
            "{ctx}: expected 400 or 422, got {status}"
        );
    }
}

#[tokio::test]
async fn wrong_http_methods_return_405_cleanly_across_all_core_route_groups() {
    let (app, tmp) = test_app("wrong-methods");

    // Every registered route across the 7 core groups paired with disallowed HTTP methods.
    let cases: &[(&str, Method, &str)] = &[
        // labs
        ("labs", Method::POST, "/api/labs"),
        ("labs", Method::DELETE, "/api/labs"),
        ("labs", Method::GET, "/api/labs/run"),
        ("labs", Method::DELETE, "/api/labs/run"),
        ("labs", Method::POST, "/api/labs/jobs"),
        ("labs", Method::DELETE, "/api/labs/jobs/lab-1-0"),
        ("labs", Method::GET, "/api/labs/jobs/lab-1-0/cancel"),
        ("labs", Method::POST, "/api/labs/jobs/lab-1-0/log"),
        ("labs", Method::POST, "/api/labs/jobs/lab-1-0/export"),
        ("labs", Method::POST, "/api/labs/jobs/lab-1-0/files/run.py"),
        ("labs", Method::POST, "/api/labs/sessions"),
        ("labs", Method::DELETE, "/api/labs/sessions/valid_session_01"),
        ("labs", Method::GET, "/api/labs/sessions/valid_session_01/inputs/table"),
        ("labs", Method::POST, "/api/labs/pyneb"),
        ("labs", Method::GET, "/api/toolkit-upload/inspect"),
        // volume
        ("volume", Method::PUT, "/api/volume"),
        ("volume", Method::DELETE, "/api/volume"),
        ("volume", Method::GET, "/api/volume/voxelize"),
        ("volume", Method::GET, "/api/volume/compare"),
        ("volume", Method::DELETE, "/api/volume/multilevel"),
        ("volume", Method::POST, "/api/local-viz/manifest_v2.json"),
        ("volume", Method::POST, "/api/local-viz/gas/L0/nH.u8.gz"),
        ("volume", Method::POST, "/api/local-viz/stars/S0/gri.rgba.gz"),
        ("volume", Method::POST, "/api/local-viz/luts/luts.json"),
        ("volume", Method::POST, "/api/local-viz/cloudy_emissivity_z0.bin"),
        ("volume", Method::POST, "/api/local-viz/cloudy_emissivity_meta.json"),
        ("volume", Method::GET, "/api/local-viz/superres"),
        ("volume", Method::GET, "/api/local-viz/clipmap"),
        ("volume", Method::GET, "/api/volume/push-raw"),
        ("volume", Method::GET, "/api/volume/svo-manifest"),
        ("volume", Method::GET, "/api/volume/svo-bricks"),
        ("volume", Method::GET, "/api/volume/svo-zoom-plan"),
        ("volume", Method::GET, "/api/svo/benchmark"),
        // hosted
        ("hosted", Method::POST, "/api/hf-cache"),
        ("hosted", Method::POST, "/api/hf/cgm/catalog.json"),
        ("hosted", Method::POST, "/api/hosted/catalog"),
        ("hosted", Method::POST, "/api/hosted/spectrum"),
        ("hosted", Method::GET, "/api/hosted/raycast"),
        ("hosted", Method::PATCH, "/api/hosted/raycast"),
        // simulation
        ("simulation", Method::GET, "/api/simulation/inspect"),
        ("simulation", Method::GET, "/api/simulation/open"),
        ("simulation", Method::GET, "/api/simulation/cast-survey"),
        ("simulation", Method::GET, "/api/survey/absorber-catalog"),
        ("simulation", Method::GET, "/api/simulation/recenter"),
        ("simulation", Method::GET, "/api/hdf5/open"),
        ("simulation", Method::GET, "/api/snapshot/open"),
        ("simulation", Method::DELETE, "/api/simulation/open"),
        // backends
        ("backends", Method::POST, "/api/backends/status"),
        ("backends", Method::DELETE, "/api/backends/status"),
        ("backends", Method::GET, "/api/backends/mode"),
        ("backends", Method::PUT, "/api/backends/mode"),
        ("backends", Method::GET, "/api/backends/install"),
        ("backends", Method::DELETE, "/api/backends/install"),
        // catalog
        ("catalog", Method::GET, "/api/catalog/inspect"),
        ("catalog", Method::GET, "/api/catalog/load"),
        ("catalog", Method::POST, "/api/catalog/columns"),
        ("catalog", Method::GET, "/api/catalog/query"),
        ("catalog", Method::POST, "/api/catalog/subhalo/123"),
        ("catalog", Method::DELETE, "/api/catalog/subhalo/123"),
        ("catalog", Method::GET, "/api/catalog/clear"),
        // system
        ("system", Method::POST, "/api/health"),
        ("system", Method::DELETE, "/api/health"),
        ("system", Method::POST, "/api/check-update"),
        ("system", Method::POST, "/api/telemetry"),
        ("system", Method::POST, "/api/stats"),
        ("system", Method::GET, "/api/cache/clear"),
        ("system", Method::GET, "/api/cache/quota"),
        ("system", Method::POST, "/api/catalogs"),
        ("system", Method::POST, "/api/ions"),
        ("system", Method::POST, "/api/emission-lines"),
        ("system", Method::POST, "/api/fs/list"),
        ("system", Method::DELETE, "/api/fs/read"),
    ];

    for (group, method, uri) in cases {
        let ctx = format!("[{group}] {method} {uri}");
        let req = Request::builder()
            .method(method.clone())
            .uri(*uri)
            .body(Body::empty())
            .unwrap();
        let (status, err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
        assert_eq!(
            status,
            StatusCode::METHOD_NOT_ALLOWED,
            "{ctx}: expected 405, got {status} (err={err})"
        );
        assert!(
            err.to_ascii_lowercase().contains("method not allowed"),
            "{ctx}: unexpected 405 error message: {err}"
        );
    }

    // `/portals/*` is outside `/api/*`, so verify 405 cleanly without leaking internals.
    let portal_resp = app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/portals/cgm/index.html")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(portal_resp.status(), StatusCode::METHOD_NOT_ALLOWED);
    let portal_body = portal_resp.into_body().collect().await.unwrap().to_bytes();
    assert_no_internal_leaks(
        &String::from_utf8_lossy(&portal_body),
        tmp.path(),
        "[hosted] POST /portals/cgm/index.html",
    );
}

#[tokio::test]
async fn oversize_and_invalid_query_or_path_params_return_clean_4xx_without_leaks() {
    let (app, tmp) = test_app("query-params");
    let big = "a".repeat(OVERSIZE_LEN);
    let huge = "b".repeat(VERY_LARGE_LEN);

    let cases: Vec<(&str, Method, String, Option<&str>)> = vec![
        // labs: invalid/oversize path & query params
        ("labs", Method::GET, format!("/api/labs/{big}"), None),
        ("labs", Method::GET, "/api/labs/..%2F..%2Fetc%2Fpasswd".into(), None),
        ("labs", Method::GET, "/api/labs/bad%00id".into(), None),
        ("labs", Method::GET, "/api/labs/jobs/../../etc/passwd".into(), None),
        ("labs", Method::GET, format!("/api/labs/jobs/{big}"), None),
        ("labs", Method::POST, format!("/api/labs/jobs/{big}/cancel"), None),
        ("labs", Method::GET, format!("/api/labs/jobs/{big}/log"), None),
        ("labs", Method::GET, format!("/api/labs/jobs/{big}/export"), None),
        ("labs", Method::GET, "/api/labs/jobs/lab-1-0/files/..%2F..%2Fetc%2Fpasswd".into(), None),
        ("labs", Method::GET, format!("/api/labs/sessions/{big}"), None),
        ("labs", Method::GET, "/api/labs/sessions/short".into(), None),
        (
            "labs",
            Method::POST,
            format!("/api/labs/sessions/valid_session_01/inputs/table?toolkit={big}&name=a.txt"),
            Some("hello"),
        ),
        (
            "labs",
            Method::POST,
            "/api/labs/sessions/valid_session_01/inputs/table?toolkit=pyneb&name=..%2F..%2Fevil.exe".into(),
            Some("hello"),
        ),
        (
            "labs",
            Method::POST,
            "/api/labs/sessions/valid_session_01/inputs/table?name=only_name.txt".into(),
            Some("hello"),
        ),
        (
            "labs",
            Method::POST,
            format!("/api/toolkit-upload/inspect?toolkit={big}&filename=test.csv"),
            Some("a,b\n1,2\n"),
        ),
        (
            "labs",
            Method::POST,
            "/api/toolkit-upload/inspect?toolkit=cloudy&filename=..%2F..%2Fsecret.csv".into(),
            Some("a,b\n1,2\n"),
        ),
        (
            "labs",
            Method::POST,
            format!("/api/toolkit-upload/inspect?toolkit=cloudy&filename={big}.csv"),
            Some("a,b\n1,2\n"),
        ),
        (
            "labs",
            Method::POST,
            "/api/toolkit-upload/inspect?toolkit=cloudy".into(),
            Some("a,b\n1,2\n"),
        ),
        // volume: non-finite, malformed, out-of-range, invalid enum/UTF-8, and oversize query params
        ("volume", Method::GET, "/api/volume?resolution=not_a_num".into(), None),
        ("volume", Method::GET, "/api/volume?resolution=99999999999999999999999".into(), None),
        ("volume", Method::GET, "/api/volume?cx=NaN&cy=0&cz=0".into(), None),
        ("volume", Method::GET, "/api/volume?redshift=inf".into(), None),
        ("volume", Method::GET, "/api/volume?half_width_kpc=-10".into(), None),
        ("volume", Method::GET, "/api/volume?field=%ff".into(), None),
        ("volume", Method::GET, format!("/api/volume?field={big}"), None),
        ("volume", Method::GET, format!("/api/volume?model={big}"), None),
        ("volume", Method::GET, format!("/api/volume?encoding={big}"), None),
        ("volume", Method::GET, format!("/api/volume?deposition={big}"), None),
        ("volume", Method::GET, "/api/volume/multilevel?resolution=-1".into(), None),
        ("volume", Method::GET, "/api/volume/multilevel?cx=-inf".into(), None),
        ("volume", Method::GET, format!("/api/volume/multilevel?field={big}"), None),
        ("volume", Method::GET, format!("/api/volume/multilevel?encoding={big}"), None),
        ("volume", Method::GET, "/api/local-viz/manifest_v2.json?box_size=NaN".into(), None),
        ("volume", Method::GET, "/api/local-viz/manifest_v2.json?n=0".into(), None),
        ("volume", Method::GET, "/api/local-viz/manifest_v2.json?n=abc".into(), None),
        ("volume", Method::GET, format!("/api/local-viz/manifest_v2.json?model={big}"), None),
        ("volume", Method::GET, format!("/api/local-viz/gas/L0/{big}.u8.gz"), None),
        ("volume", Method::GET, "/api/local-viz/gas/L99/nH.u8.gz".into(), None),
        ("volume", Method::GET, "/api/local-viz/gas/L0/..%2F..%2Fetc%2Fpasswd".into(), None),
        ("volume", Method::GET, "/api/local-viz/stars/S99/gri.rgba.gz".into(), None),
        // hosted: invalid, traversal, non-finite, and oversize URL/base_url query params (offline!)
        ("hosted", Method::GET, format!("/api/hf-cache?url=https://evil.example/{big}"), None),
        ("hosted", Method::GET, "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/%2e%2e/other/file".into(), None),
        ("hosted", Method::GET, "/api/hf-cache?url=foo%00bar".into(), None),
        ("hosted", Method::GET, "/api/hf-cache".into(), None),
        ("hosted", Method::GET, "/api/hf/..%2F..%2Fetc%2Fpasswd".into(), None),
        ("hosted", Method::GET, format!("/api/hf/{big}"), None),
        ("hosted", Method::GET, format!("/api/hosted/catalog?base_url=https://evil.example/{big}"), None),
        ("hosted", Method::GET, "/api/hosted/catalog?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm/%2e%2e/other".into(), None),
        ("hosted", Method::GET, "/api/hosted/catalog".into(), None),
        ("hosted", Method::GET, format!("/api/hosted/spectrum?base_url=https://evil.example/{big}"), None),
        ("hosted", Method::GET, "/api/hosted/spectrum?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm&half_box_kpc=NaN".into(), None),
        ("hosted", Method::GET, "/api/hosted/spectrum?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm&half_box_kpc=-5".into(), None),
        ("hosted", Method::GET, "/api/hosted/spectrum?base_url=https://huggingface.co/datasets/tanmay-starslab/cgm&impact_b=notanumber".into(), None),
        ("hosted", Method::GET, "/api/hosted/spectrum".into(), None),
        // simulation: invalid/oversize format query param alongside valid JSON body shell
        (
            "simulation",
            Method::POST,
            format!("/api/survey/absorber-catalog?format={big}"),
            Some(r#"{"num_rays":0}"#),
        ),
        (
            "simulation",
            Method::POST,
            "/api/survey/absorber-catalog?format=%ff".into(),
            Some(r#"{}"#),
        ),
        // catalog: invalid/overflow path param
        ("catalog", Method::GET, "/api/catalog/subhalo/not_an_integer".into(), None),
        ("catalog", Method::GET, "/api/catalog/subhalo/999999999999999999999999999".into(), None),
        ("catalog", Method::GET, format!("/api/catalog/subhalo/{big}"), None),
        ("catalog", Method::GET, "/api/catalog/subhalo/123456".into(), None),
        // system: traversal, NUL bytes, missing params, and oversize fs paths
        ("system", Method::GET, "/api/fs/list?dir=../../etc".into(), None),
        ("system", Method::GET, "/api/fs/list?dir=bad%00dir".into(), None),
        ("system", Method::GET, "/api/fs/list?dir=%ff".into(), None),
        ("system", Method::GET, format!("/api/fs/list?dir=/{big}"), None),
        ("system", Method::GET, format!("/api/fs/list?dir=/{huge}"), None),
        ("system", Method::GET, "/api/fs/read?path=../../etc/passwd".into(), None),
        ("system", Method::GET, "/api/fs/read?path=../../secret.csv".into(), None),
        ("system", Method::GET, "/api/fs/read?path=bad%00.csv".into(), None),
        ("system", Method::GET, "/api/fs/read?path=%ff.csv".into(), None),
        ("system", Method::GET, format!("/api/fs/read?path=/{big}.csv"), None),
        ("system", Method::GET, "/api/fs/read".into(), None),
    ];

    let mut failures = Vec::new();
    for (group, method, uri, body_opt) in cases {
        let label_uri = if uri.len() > 140 {
            format!("{}...<{} bytes>", &uri[..100], uri.len())
        } else {
            uri.clone()
        };
        let ctx = format!("[{group}] {method} {label_uri}");
        let mut builder = Request::builder().method(method.clone()).uri(&uri);
        let body = if let Some(b) = body_opt {
            if uri.starts_with("/api/survey/") {
                builder = builder.header(header::CONTENT_TYPE, "application/json");
            }
            Body::from(b)
        } else {
            Body::empty()
        };
        let req = builder.body(body).unwrap();
        let (status, err) = send_expect_json_error(&app, req, tmp.path(), &ctx).await;
        if !status.is_client_error() {
            failures.push(format!("{ctx}: expected 4xx, got {status} (err={err})"));
        } else if err.len() > 512 {
            failures.push(format!(
                "{ctx}: error message unexpectedly echoed oversize payload ({} bytes)",
                err.len()
            ));
        } else if err.chars().any(char::is_control) {
            failures.push(format!("{ctx}: error message contained unstripped control chars: {err:?}"));
        }
    }
    // Backends mode endpoint with oversize toolkit/mode values: must never reflect unbounded input.
    let big_mode_payload = serde_json::json!({ "toolkit": big, "mode": "preview" }).to_string();
    let req_mode_id = Request::builder()
        .method(Method::POST)
        .uri("/api/backends/mode")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(big_mode_payload))
        .unwrap();
    let (st_id, err_id) = send_expect_json_error(
        &app,
        req_mode_id,
        tmp.path(),
        "[backends] POST /api/backends/mode (oversize toolkit)",
    )
    .await;
    if !st_id.is_client_error() {
        failures.push(format!("POST /api/backends/mode oversize toolkit: expected 4xx, got {st_id}"));
    } else if err_id.len() > 1024 {
        failures.push(format!(
            "[backends] POST /api/backends/mode (oversize toolkit): error echoed oversize payload ({} bytes)",
            err_id.len()
        ));
    }

    let big_mode_val = serde_json::json!({ "toolkit": "pyneb", "mode": big }).to_string();
    let req_mode_val = Request::builder()
        .method(Method::POST)
        .uri("/api/backends/mode")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(big_mode_val))
        .unwrap();
    let (st_val, err_val) = send_expect_json_error(
        &app,
        req_mode_val,
        tmp.path(),
        "[backends] POST /api/backends/mode (oversize mode)",
    )
    .await;
    if !st_val.is_client_error() {
        failures.push(format!("POST /api/backends/mode oversize mode: expected 4xx, got {st_val}"));
    } else if err_val.len() > 1024 {
        failures.push(format!(
            "[backends] POST /api/backends/mode (oversize mode): error echoed oversize payload ({} bytes)",
            err_val.len()
        ));
    }

    // Backends mode endpoint with oversize map key/value in `modes`.
    let mut big_map = serde_json::Map::new();
    big_map.insert(big.clone(), serde_json::Value::String("preview".to_string()));
    let req_modes_key = Request::builder()
        .method(Method::POST)
        .uri("/api/backends/mode")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(serde_json::json!({ "modes": big_map }).to_string()))
        .unwrap();
    let (st_mk, err_mk) = send_expect_json_error(
        &app,
        req_modes_key,
        tmp.path(),
        "[backends] POST /api/backends/mode (oversize modes key)",
    )
    .await;
    if !st_mk.is_client_error() || err_mk.len() > 1024 {
        failures.push(format!(
            "[backends] POST /api/backends/mode (oversize modes key): status={st_mk}, err_len={}",
            err_mk.len()
        ));
    }

    let req_modes_val = Request::builder()
        .method(Method::POST)
        .uri("/api/backends/mode")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(
            serde_json::json!({ "modes": { "pyneb": big } }).to_string(),
        ))
        .unwrap();
    let (st_mv, err_mv) = send_expect_json_error(
        &app,
        req_modes_val,
        tmp.path(),
        "[backends] POST /api/backends/mode (oversize modes value)",
    )
    .await;
    if !st_mv.is_client_error() || err_mv.len() > 1024 {
        failures.push(format!(
            "[backends] POST /api/backends/mode (oversize modes value): status={st_mv}, err_len={}",
            err_mv.len()
        ));
    }

    // `local-viz/stars` with oversize file name
    let req_star = Request::builder()
        .method(Method::GET)
        .uri(format!("/api/local-viz/stars/S0/{big}"))
        .body(Body::empty())
        .unwrap();
    let (st_star, err_star) = send_expect_json_error(
        &app,
        req_star,
        tmp.path(),
        "[volume] GET /api/local-viz/stars/S0/<oversize>",
    )
    .await;
    if !st_star.is_client_error() || err_star.len() > 1024 {
        failures.push(format!(
            "[volume] GET /api/local-viz/stars/S0/<oversize>: status={st_star}, err_len={}",
            err_star.len()
        ));
    }

    // Oversize + control-char field/encoding/deposition/model inputs on volume and hosted POST endpoints
    // must be truncated and stripped of control characters in error responses.
    let big_ctrl = format!("prefix\n\x00\x1b{}", "x".repeat(OVERSIZE_LEN));
    for (group, uri, payload) in [
        ("volume", "/api/volume", serde_json::json!({ "encoding": big_ctrl })),
        ("volume", "/api/volume", serde_json::json!({ "deposition": big_ctrl })),
        ("volume", "/api/volume/voxelize", serde_json::json!({ "encoding": big_ctrl })),
        ("volume", "/api/volume/voxelize", serde_json::json!({ "deposition": big_ctrl })),
        ("volume", "/api/volume/compare", serde_json::json!({ "field_a": big_ctrl })),
        ("volume", "/api/volume/compare", serde_json::json!({ "field_a": "nH", "field_b": big_ctrl })),
        ("volume", "/api/volume/compare", serde_json::json!({ "field_a": "nH", "encoding": big_ctrl })),
        ("volume", "/api/volume/multilevel", serde_json::json!({ "encoding": big_ctrl })),
        ("volume", "/api/local-viz/superres", serde_json::json!({ "field": big_ctrl })),
        ("volume", "/api/local-viz/clipmap", serde_json::json!({ "field": big_ctrl })),
        ("hosted", "/api/hosted/raycast", serde_json::json!({ "object_id": "cgm-488530", "model": big_ctrl })),
        ("hosted", "/api/hosted/raycast", serde_json::json!({ "object_id": "cgm-488530", "hi_model": big_ctrl })),
    ] {
        let req_post = Request::builder()
            .method(Method::POST)
            .uri(uri)
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.to_string()))
            .unwrap();
        let ctx_post = format!("[{group}] POST {uri} (oversize/ctrl input)");
        let (st_post, err_post) = send_expect_json_error(&app, req_post, tmp.path(), &ctx_post).await;
        if !st_post.is_client_error() || err_post.len() > 512 || err_post.chars().any(char::is_control) {
            failures.push(format!(
                "{ctx_post}: status={st_post}, err_len={}, has_ctrl={}",
                err_post.len(),
                err_post.chars().any(char::is_control)
            ));
        }
    }

    // Seed the backends probe cache on an isolated AppState so `/api/backends/status?refresh=%ff`
    // and `/api/backends/install` run 100% deterministically offline without spawning host Python.
    let seeded_tmp = TempDirGuard::new("backends-seeded");
    let seeded_cache = seeded_tmp.path().join("cache");
    std::fs::create_dir_all(&seeded_cache).expect("create seeded cache dir");
    let seeded_state = AppState::new(seeded_tmp.path().join("no-ui"), &seeded_cache)
        .without_http_rate_limit()
        .with_terminal_enabled(true);
    seeded_state.notebook.set_bind_addr("127.0.0.1:8791");
    seeded_state.seed_offline_backends_probe_cache();
    let seeded_app = build_router(seeded_state);

    // Invalid UTF-8 query param on `/api/backends/status`: `serde_urlencoded` may either
    // reject with 400 JSON or lossily decode to a falsy `refresh` value (200 JSON from cache)
    // — never 5xx, never spawning host Python, and never leaking internal details.
    let bad_backends_q = Request::builder()
        .method(Method::GET)
        .uri("/api/backends/status?refresh=%ff")
        .body(Body::empty())
        .unwrap();
    let backends_resp = seeded_app.clone().oneshot(bad_backends_q).await.unwrap();
    let backends_status = backends_resp.status();
    let backends_ct = backends_resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    assert!(
        backends_ct.to_ascii_lowercase().starts_with("application/json"),
        "expected JSON Content-Type for /api/backends/status?refresh=%ff, got '{backends_ct}'"
    );
    assert!(
        !backends_status.is_server_error(),
        "/api/backends/status?refresh=%ff returned 5xx: {backends_status}"
    );
    let backends_bytes = backends_resp.into_body().collect().await.unwrap().to_bytes();
    let backends_json: serde_json::Value = serde_json::from_slice(&backends_bytes).unwrap_or_else(|e| {
        panic!(
            "expected valid JSON body for /api/backends/status?refresh=%ff (status={backends_status}): {e}"
        )
    });
    if backends_status.is_success() {
        assert_eq!(backends_json.get("ok").and_then(|v| v.as_bool()), Some(true));
        if let Some(pe) = backends_json.get("probe_error").and_then(|v| v.as_str()) {
            assert_no_internal_leaks(pe, seeded_tmp.path(), "/api/backends/status?refresh=%ff probe_error");
        }
        if let Some(pw) = backends_json.get("probe_warning").and_then(|v| v.as_str()) {
            assert_no_internal_leaks(pw, seeded_tmp.path(), "/api/backends/status?refresh=%ff probe_warning");
        }
        if let Some(py) = backends_json.get("python_executable").and_then(|v| v.as_str()) {
            assert_no_internal_leaks(py, seeded_tmp.path(), "/api/backends/status?refresh=%ff python_executable");
        }
    } else {
        let err_msg = backends_json
            .get("error")
            .and_then(|v| v.as_str())
            .expect("error string on non-2xx /api/backends/status?refresh=%ff");
        assert_no_internal_leaks(err_msg, seeded_tmp.path(), "/api/backends/status?refresh=%ff error");
    }

    // Oversize + control-char backend id on `POST /api/backends/install` -> 404 truncated JSON error.
    let req_install = Request::builder()
        .method(Method::POST)
        .uri("/api/backends/install")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(serde_json::json!({ "id": big_ctrl }).to_string()))
        .unwrap();
    let (st_inst, err_inst) = send_expect_json_error(
        &seeded_app,
        req_install,
        seeded_tmp.path(),
        "[backends] POST /api/backends/install (oversize/ctrl id)",
    )
    .await;
    if st_inst != StatusCode::NOT_FOUND
        || err_inst.len() > 512
        || err_inst.chars().any(char::is_control)
    {
        failures.push(format!(
            "[backends] POST /api/backends/install (oversize/ctrl id): status={st_inst}, err_len={}, has_ctrl={}",
            err_inst.len(),
            err_inst.chars().any(char::is_control)
        ));
    }
    assert!(
        failures.is_empty(),
        "Query/path hygiene failures ({}):\n  {}",
        failures.len(),
        failures.join("\n  ")
    );
}

#[tokio::test]
async fn concurrent_error_hygiene_burst_never_panics_or_500s() {
    let (app, tmp) = test_app("concurrent-burst");
    let big = "x".repeat(OVERSIZE_LEN);
    let mut handles = Vec::with_capacity(28);

    for i in 0..28usize {
        let app_clone = app.clone();
        let big_clone = big.clone();
        handles.push(tokio::spawn(async move {
            let (method, uri, ct, body): (Method, String, Option<&str>, Body) = match i % 7 {
                0 => (Method::POST, "/api/labs/run".into(), Some("application/json"), Body::from("{bad")),
                1 => (Method::GET, format!("/api/volume?field={big_clone}"), None, Body::empty()),
                2 => (Method::GET, format!("/api/hosted/catalog?base_url=https://evil.example/{big_clone}"), None, Body::empty()),
                3 => (Method::GET, "/api/simulation/open".into(), None, Body::empty()),
                4 => (Method::POST, "/api/backends/mode".into(), Some("application/json"), Body::from("{bad")),
                5 => (Method::GET, "/api/catalog/subhalo/not_an_int".into(), None, Body::empty()),
                _ => (Method::GET, format!("/api/fs/read?path=/{big_clone}.csv"), None, Body::empty()),
            };
            let mut req = Request::builder().method(method).uri(uri);
            if let Some(c) = ct {
                req = req.header(header::CONTENT_TYPE, c);
            }
            let resp = app_clone.oneshot(req.body(body).unwrap()).await.unwrap();
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            (i, status, bytes)
        }));
    }

    for h in handles {
        let (i, status, bytes) = h.await.expect("concurrent error-hygiene request panicked");
        assert!(
            status.is_client_error(),
            "burst item {i}: expected 4xx, got {status}"
        );
        let text = String::from_utf8_lossy(&bytes);
        let json: serde_json::Value = serde_json::from_slice(&bytes)
            .unwrap_or_else(|e| panic!("burst item {i}: invalid JSON ({e}): {text}"));
        let err = json["error"].as_str().expect("string error field");
        assert!(
            err.len() <= 1024,
            "burst item {i}: error unexpectedly echoed oversize payload ({} bytes)",
            err.len()
        );
        assert_no_internal_leaks(err, tmp.path(), &format!("burst item {i}"));
    }
}
