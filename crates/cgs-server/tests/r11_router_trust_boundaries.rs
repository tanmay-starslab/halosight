//! Security & trust-boundary regression suite for Issue #1770 (audit r11 `platform.server`).
//!
//! Verifies:
//! 1. Unmatched `/api/*`, `/ws*`, `/live*` never bypass `auth_token_middleware` or fall back to
//!    `200 index.html` when `ui_dir.exists() == true`.
//! 2. Router-wide enumeration of every route registered in `core_routes` + `mount_science_lab_routes`
//!    for auth enforcement, disallowed `Origin` rejection, and `Host` enforcement on non-canonical
//!    IPv6 loopback binds (`[0:0:0:0:0:0:0:1]:8790`).
//! 3. Unauthenticated `/portals/*` remote fallback fetches are disabled when `CGS_AUTH_TOKEN` is set.
//! 4. Remote-bind (`0.0.0.0`) servers reject `http://localhost[:port]` CORS/Origin requests with
//!    credentials unless explicitly opted in, and `host_origin_guard` sits outside `CorsLayer` so
//!    preflight `OPTIONS` cannot bypass it.
//! 5. `serve()` fails closed on non-loopback binds without `CGS_AUTH_TOKEN`.
//! 6. Global HTTP rate-limiting layer returns `429 Too Many Requests` with `Retry-After`.

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use cgs_server::{
    build_router, build_router_with_cors_origins, parse_cors_origins_env, serve, AppState,
};
use http_body_util::BodyExt;
use std::collections::BTreeSet;
use std::path::PathBuf;
use tower::ServiceExt;

fn unique_tmp_dir(tag: &str) -> PathBuf {
    let dir = std::env::temp_dir().join(format!(
        "cgs-r11-{tag}-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&dir).expect("create temp dir");
    dir
}

fn create_fake_ui_dir(root: &std::path::Path) -> PathBuf {
    let ui_dir = root.join("ui-dist");
    std::fs::create_dir_all(&ui_dir).expect("create ui dir");
    std::fs::write(
        ui_dir.join("index.html"),
        "<!doctype html><html><body>HALOSIGHT_SPA_INDEX</body></html>",
    )
    .expect("write index.html");
    ui_dir
}

/// Extract every `.route("...", ...)` path string from `src/lib.rs` and `src/routes_labs.rs`.
fn enumerate_registered_route_paths() -> Vec<String> {
    let manifest_dir = PathBuf::from(env!("CARGO_MANIFEST_DIR"));
    let files = [
        manifest_dir.join("src/lib.rs"),
        manifest_dir.join("src/routes_labs.rs"),
    ];
    let mut paths = BTreeSet::new();
    for file in files {
        let src = std::fs::read_to_string(&file)
            .unwrap_or_else(|e| panic!("failed reading {}: {e}", file.display()));
        let mut cursor = src.as_str();
        while let Some(idx) = cursor.find(".route(") {
            cursor = &cursor[idx + ".route(".len()..];
            let trimmed = cursor.trim_start();
            if let Some(after_quote) = trimmed.strip_prefix('"') {
                if let Some(end_quote) = after_quote.find('"') {
                    let route_path = &after_quote[..end_quote];
                    if route_path.starts_with('/') {
                        paths.insert(route_path.to_string());
                    }
                    cursor = &after_quote[end_quote + 1..];
                }
            }
        }
    }
    paths.into_iter().collect()
}

/// Replace Axum `{param}` / `{*wildcard}` segments with concrete safe probe segments.
fn materialize_route_probe(route: &str) -> String {
    let mut out = String::with_capacity(route.len());
    let mut rest = route;
    while let Some(open) = rest.find('{') {
        out.push_str(&rest[..open]);
        rest = &rest[open + 1..];
        let Some(close) = rest.find('}') else {
            break;
        };
        let param = &rest[..close];
        if param.starts_with('*') {
            out.push_str("probe/asset");
        } else {
            out.push_str("probe-id");
        }
        rest = &rest[close + 1..];
    }
    out.push_str(rest);
    out
}

#[tokio::test]
async fn unmatched_api_and_ws_paths_never_bypass_auth_or_serve_spa_index() {
    let root = unique_tmp_dir("static-fallback");
    let ui_dir = create_fake_ui_dir(&root);
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(&ui_dir, &cache_dir).with_auth_token("r11-root-token");
    let app = build_router(state);

    // 1. Unauthenticated unmatched /api/*, /ws/*, /live/* MUST return 401 JSON (never 200 index.html)
    for probe in [
        "/api/does-not-exist",
        "/api/nested/nonexistent/route",
        "/ws/does-not-exist",
        "/live/does-not-exist",
    ] {
        let resp = app
            .clone()
            .oneshot(Request::builder().uri(probe).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::UNAUTHORIZED,
            "unauthenticated probe {probe} must return 401, not SPA fallback"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let body_str = String::from_utf8_lossy(&bytes);
        assert!(
            !body_str.contains("HALOSIGHT_SPA_INDEX"),
            "probe {probe} leaked index.html"
        );
    }

    // 2. Authenticated unmatched /api/* and /ws/* MUST return 404 JSON (never 200 index.html)
    for probe in ["/api/does-not-exist", "/ws/does-not-exist"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(probe)
                    .header(header::AUTHORIZATION, "Bearer r11-root-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::NOT_FOUND,
            "authenticated unmatched probe {probe} must return 404 JSON, not 200 index.html"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes)
            .expect("authenticated 404 on /api/* or /ws/* must be JSON");
        assert!(json["error"].is_string());
    }

    // 3. Static SPA root (`/`) returns 200 index.html and SPA fallback (`/workbench`) serves index.html
    let root_resp = app
        .clone()
        .oneshot(Request::builder().uri("/").body(Body::empty()).unwrap())
        .await
        .unwrap();
    assert_eq!(root_resp.status(), StatusCode::OK, "SPA route /");
    let root_bytes = root_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(
        String::from_utf8_lossy(&root_bytes).contains("HALOSIGHT_SPA_INDEX"),
        "SPA route / should return index.html"
    );

    let spa_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .uri("/workbench")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    let spa_bytes = spa_resp.into_body().collect().await.unwrap().to_bytes();
    assert!(
        String::from_utf8_lossy(&spa_bytes).contains("HALOSIGHT_SPA_INDEX"),
        "SPA route /workbench should still serve index.html"
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn router_wide_enumeration_enforces_auth_and_host_origin_guards_on_every_route() {
    let routes = enumerate_registered_route_paths();
    assert!(
        routes.len() >= 400,
        "expected >= 400 registered routes across lib.rs + routes_labs.rs, found {}",
        routes.len()
    );

    let root = unique_tmp_dir("route-enum");
    let ui_dir = create_fake_ui_dir(&root);
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    // Use non-canonical IPv6 loopback bind to verify `is_loopback_bind_addr` + Host guard together!
    let state = AppState::new(&ui_dir, &cache_dir)
        .with_auth_token("enum-secret-token")
        .without_http_rate_limit();
    state.notebook.set_bind_addr("[0:0:0:0:0:0:0:1]:8790");
    let app = build_router(state);

    for raw_route in &routes {
        let probe = materialize_route_probe(raw_route);

        // 1. Disallowed Origin MUST be rejected with 403 Forbidden on EVERY route.
        let bad_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(&probe)
                    .header(header::HOST, "[::1]:8790")
                    .header(header::ORIGIN, "https://evil.example.org")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            bad_origin.status(),
            StatusCode::FORBIDDEN,
            "route {raw_route} ({probe}) failed Origin guard"
        );

        // 2. Disallowed Host on non-canonical IPv6 loopback MUST be rejected with 403 Forbidden.
        let bad_host = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(&probe)
                    .header(header::HOST, "rebound.attacker.example:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            bad_host.status(),
            StatusCode::FORBIDDEN,
            "route {raw_route} ({probe}) failed Host guard on [0:0:0:0:0:0:0:1]:8790"
        );

        // 3. Every /api/* and /ws/* route MUST reject unauthenticated requests with 401 Unauthorized.
        if probe.starts_with("/api/") || probe.starts_with("/ws/") {
            let unauth = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(Method::GET)
                        .uri(&probe)
                        .header(header::HOST, "[::1]:8790")
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                unauth.status(),
                StatusCode::UNAUTHORIZED,
                "unauthenticated request to {raw_route} ({probe}) must return 401"
            );
        }
    }

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn portals_remote_fallback_is_blocked_for_unauthenticated_requests_when_auth_enabled() {
    let root = unique_tmp_dir("portals-fallback-gate");
    let empty_portals = root.join("empty-portals");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&empty_portals).unwrap();
    std::fs::create_dir_all(&cache_dir).unwrap();

    let mut state = AppState::new(root.join("no-ui"), &cache_dir).with_auth_token("portal-secret");
    state.portals_dir = empty_portals;
    let app = build_router(state);

    // Request a known fallback-eligible portal asset (`cgm/data/catalog.json`) without auth:
    // must be rejected with 401 and must NOT create `<cache_dir>/portals-fallback`.
    let resp = app
        .oneshot(
            Request::builder()
                .uri("/portals/cgm/data/catalog.json")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::UNAUTHORIZED);
    assert!(
        !cache_dir.join("portals-fallback").exists(),
        "unauthenticated portal request must never write to portals-fallback cache"
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn remote_bind_restricts_localhost_cors_and_runs_host_guard_outside_cors() {
    let root = unique_tmp_dir("remote-cors");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(root.join("no-ui"), &cache_dir).with_auth_token("remote-secret");
    state.notebook.set_bind_addr("0.0.0.0:8790");
    let extra = parse_cors_origins_env("https://jupyter.example.org");
    let app = build_router_with_cors_origins(state, extra);

    // 1. On remote bind, localhost / 127.0.0.1 / [::1] origins are REJECTED on both OPTIONS and GET
    for origin in [
        "http://localhost:5173",
        "http://127.0.0.1:3000",
        "http://[::1]:8080",
        "https://evil.example.org",
    ] {
        let preflight = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::OPTIONS)
                    .uri("/api/health")
                    .header(header::ORIGIN, origin)
                    .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            preflight.status(),
            StatusCode::FORBIDDEN,
            "preflight OPTIONS from {origin} must be rejected by host_origin_guard before CorsLayer"
        );
        assert!(
            preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .is_none(),
            "rejected preflight must not emit Access-Control-Allow-Origin"
        );

        let get_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri("/api/health")
                    .header(header::ORIGIN, origin)
                    .header(header::AUTHORIZATION, "Bearer remote-secret")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            get_resp.status(),
            StatusCode::FORBIDDEN,
            "GET from {origin} on remote bind must be rejected"
        );
    }

    // 2. Explicit CGS_CORS_ORIGINS entry still works for preflight OPTIONS and credentialed GET
    let allowed_preflight = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::OPTIONS)
                .uri("/api/health")
                .header(header::ORIGIN, "https://jupyter.example.org")
                .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(allowed_preflight.status(), StatusCode::OK);
    assert_eq!(
        allowed_preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("https://jupyter.example.org")
    );
    assert_eq!(
        allowed_preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
            .and_then(|v| v.to_str().ok()),
        Some("true")
    );

    // 3. Explicit opt-in (`with_allow_localhost_cors_remote(true)`) allows localhost on remote bind
    let opt_in_state = AppState::new(root.join("no-ui"), &cache_dir)
        .with_auth_token("remote-secret")
        .with_allow_localhost_cors_remote(true);
    opt_in_state.notebook.set_bind_addr("0.0.0.0:8790");
    let opt_in_app = build_router(opt_in_state);
    let opt_in_resp = opt_in_app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::AUTHORIZATION, "Bearer remote-secret")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(opt_in_resp.status(), StatusCode::OK);
    assert_eq!(
        opt_in_resp
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .and_then(|v| v.to_str().ok()),
        Some("http://localhost:5173")
    );

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn serve_refuses_non_loopback_bind_without_auth_token() {
    let root = unique_tmp_dir("serve-fail-closed");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let mut state = AppState::new(root.join("no-ui"), &cache_dir);
    state.auth_token = None;

    let err = serve("0.0.0.0:0", state)
        .await
        .expect_err("serve() must refuse non-loopback bind without CGS_AUTH_TOKEN");
    assert_eq!(err.kind(), std::io::ErrorKind::PermissionDenied);
    assert!(err.to_string().contains("CGS_AUTH_TOKEN"));

    let _ = std::fs::remove_dir_all(&root);
}

#[tokio::test]
async fn global_http_rate_limit_layer_returns_429_with_retry_after() {
    let root = unique_tmp_dir("rate-limit");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(root.join("no-ui"), &cache_dir).with_http_rate_limit(0.5, 2.0);
    let app = build_router(state);

    for i in 0..2 {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "burst request {i} should pass");
    }

    let throttled = app
        .oneshot(
            Request::builder()
                .uri("/api/health")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(throttled.status(), StatusCode::TOO_MANY_REQUESTS);
    assert!(throttled.headers().get(header::RETRY_AFTER).is_some());
    let bytes = throttled.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert!(json["error"]
        .as_str()
        .unwrap_or("")
        .contains("rate limit"));

    let _ = std::fs::remove_dir_all(&root);
}

/// Mint a real scoped `/auth/embed` session cookie (`cgs_token=cgs_embed_<hex>`) via the
/// production `POST /api/auth/embed-ticket` -> `GET /auth/embed?ticket=...` flow.
async fn mint_embed_session_cookie(app: &axum::Router, root_token: &str) -> String {
    let ticket_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/auth/embed-ticket")
                .header(header::AUTHORIZATION, format!("Bearer {root_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        ticket_resp.status(),
        StatusCode::OK,
        "POST /api/auth/embed-ticket must succeed for root token"
    );
    let ticket_bytes = ticket_resp.into_body().collect().await.unwrap().to_bytes();
    let ticket_json: serde_json::Value = serde_json::from_slice(&ticket_bytes).unwrap();
    let ticket = ticket_json["ticket"]
        .as_str()
        .expect("embed ticket response must include ticket");

    let redeem_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/auth/embed?ticket={ticket}&next=%2F"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        redeem_resp.status(),
        StatusCode::SEE_OTHER,
        "GET /auth/embed must redirect and mint scoped embed cookie"
    );
    let set_cookie = redeem_resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .expect("GET /auth/embed must emit Set-Cookie");
    let cookie_pair = set_cookie
        .split(';')
        .next()
        .expect("Set-Cookie must start with name=value")
        .trim()
        .to_string();
    assert!(
        cookie_pair.starts_with("cgs_token=cgs_embed_"),
        "expected scoped cgs_embed_* cookie, got: {cookie_pair}"
    );
    cookie_pair
}

/// Issue #2014 (Cycle 2 security): Scoped `/auth/embed` session cookies must be rejected with
/// `403 Forbidden` on `/api/vo/samp/*`, `/api/vo/temp/*`, `/api/yt-workbench/*`,
/// `/api/upstream-*`, and `/api/labs/*`, even when local execution is enabled via desktop launch
/// token, while safe read/science routes remain accessible.
#[tokio::test]
async fn embed_session_cookie_blocks_samp_aliases_yt_workbench_upstream_variants_and_labs() {
    let root = unique_tmp_dir("c2-embed-boundary");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    // Enable desktop launch token so local Python execution is active on loopback; embed sessions
    // MUST still be blocked at `auth_token_middleware` before reaching any handler.
    let state = AppState::new(root.join("no-ui"), &cache_dir)
        .with_desktop_launch_token("c2-root-secret")
        .without_http_rate_limit();
    let app = build_router(state);

    let embed_cookie = mint_embed_session_cookie(&app, "c2-root-secret").await;

    let forbidden_cases: &[(Method, &str)] = &[
        // SAMP primary & /api/vo/samp + /api/vo/temp aliases
        (Method::GET, "/api/samp/status"),
        (Method::POST, "/api/samp/broadcast"),
        (Method::GET, "/api/vo/samp/status"),
        (Method::POST, "/api/vo/samp/broadcast"),
        (Method::POST, "/api/vo/samp/send"),
        (Method::GET, "/api/vo/samp/staged/probe-id"),
        (Method::GET, "/api/vo/temp/probe-id"),
        // yt Workbench (including /browse)
        (Method::GET, "/api/yt-workbench/status"),
        (Method::GET, "/api/yt-workbench/browse"),
        (Method::POST, "/api/yt-workbench/load"),
        (Method::POST, "/api/yt-workbench/execute"),
        // Upstream runner & hyphenated /api/upstream-* variants
        (Method::GET, "/api/upstream/browse"),
        (Method::GET, "/api/upstream-spec/status"),
        (Method::POST, "/api/upstream-spec/load-spectrum"),
        (Method::POST, "/api/upstream-spec/run-step"),
        (Method::GET, "/api/upstream-rt/status"),
        (Method::POST, "/api/upstream-rt/generate-deck"),
        (Method::POST, "/api/upstream-rt/upload-input"),
        (Method::POST, "/api/upstream-rt/run"),
        (Method::GET, "/api/upstream-dynamics/status"),
        (Method::POST, "/api/upstream-dynamics/load-ic"),
        (Method::POST, "/api/upstream-dynamics/upload-ic"),
        (Method::POST, "/api/upstream-dynamics/run"),
        (Method::GET, "/api/upstream-sed/status"),
        (Method::POST, "/api/upstream-sed/load-photometry"),
        (Method::POST, "/api/upstream-sed/run"),
        // Shared upstream labs framework
        (Method::GET, "/api/labs"),
        (Method::POST, "/api/labs/run"),
        (Method::GET, "/api/labs/jobs"),
        (Method::GET, "/api/labs/jobs/probe-id"),
        (Method::GET, "/api/labs/sessions"),
        (Method::GET, "/api/labs/probe-id"),
    ];

    for (method, uri) in forbidden_cases {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::COOKIE, &embed_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "embed session cookie must be rejected with 403 on {method} {uri}"
        );
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let json: serde_json::Value = serde_json::from_slice(&bytes)
            .unwrap_or_else(|_| panic!("403 response on {method} {uri} must be JSON"));
        assert!(
            json["error"]
                .as_str()
                .unwrap_or("")
                .contains("embed session tokens"),
            "403 on {method} {uri} must originate from embed session boundary guard, got: {json}"
        );
    }

    // Safe non-privileged routes (including non-SAMP /api/vo/* utilities) remain accessible to embed sessions.
    let health_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::COOKIE, &embed_cookie)
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        health_resp.status(),
        StatusCode::OK,
        "embed session cookie must still access /api/health"
    );

    let citations_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/vo/citations")
                .header(header::COOKIE, &embed_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(serde_json::json!({ "modules": ["core"] }).to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_ne!(
        citations_resp.status(),
        StatusCode::FORBIDDEN,
        "embed session cookie must not be over-blocked on non-SAMP /api/vo/citations"
    );

    // Root Bearer token retains access to /api/yt-workbench/browse when execution is allowed.
    let root_browse = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/yt-workbench/browse?path={}", root.display()))
                .header(header::AUTHORIZATION, "Bearer c2-root-secret")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        root_browse.status(),
        StatusCode::OK,
        "root token should still access /api/yt-workbench/browse when execution_policy allows it"
    );

    let _ = std::fs::remove_dir_all(&root);
}

/// Issue #2014 (Cycle 2 security): `GET /api/yt-workbench/browse` must enforce
/// `state.notebook.execution_policy()` even for root-authenticated callers on remote /
/// token-protected servers where local Python execution is disabled.
#[tokio::test]
async fn yt_workbench_browse_enforces_execution_policy_for_root_token_on_remote_bind() {
    let root = unique_tmp_dir("c2-yt-browse-policy");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(root.join("no-ui"), &cache_dir)
        .with_auth_token("c2-remote-secret")
        .without_http_rate_limit();
    state.notebook.set_bind_addr("0.0.0.0:8790");
    let app = build_router(state);

    let resp = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/api/yt-workbench/browse?path={}", root.display()))
                .header(header::AUTHORIZATION, "Bearer c2-remote-secret")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        resp.status(),
        StatusCode::FORBIDDEN,
        "GET /api/yt-workbench/browse must return 403 when execution_policy is disabled"
    );
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["code"], "EXECUTION_DISABLED");

    let _ = std::fs::remove_dir_all(&root);
}

/// Issue #2139 (Wave 159 Cycle 4 security): Scoped `/auth/embed` session cookies must be rejected
/// with `403 Forbidden` on newly added `/api/toolkits/*/upstream`, `/api/toolkits/*/upload`,
/// `/api/mcmc-sim/*`, and `/api/wave3d/*` routes (which spawn host Python workers or accept file
/// uploads), while pure-Rust analytical toolkit `/status` and `/run` remain accessible.
#[tokio::test]
async fn w159_embed_session_cookie_blocks_toolkit_upstream_upload_mcmc_and_wave3d_routes() {
    let root = unique_tmp_dir("w159-embed-upstream-boundary");
    let cache_dir = root.join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(root.join("no-ui"), &cache_dir)
        .with_desktop_launch_token("w159-root-secret")
        .without_http_rate_limit();
    let app = build_router(state);

    let embed_cookie = mint_embed_session_cookie(&app, "w159-root-secret").await;

    let forbidden_cases: &[(Method, &str)] = &[
        (Method::POST, "/api/toolkits/bagpipes/upstream"),
        (Method::POST, "/api/toolkits/prospector/upstream"),
        (Method::POST, "/api/toolkits/cigale/upstream"),
        (Method::POST, "/api/toolkits/galfit/upstream"),
        (Method::POST, "/api/toolkits/swift/upstream"),
        (Method::POST, "/api/toolkits/pynbody-tangos/upstream"),
        (Method::POST, "/api/toolkits/trident-yt/upstream"),
        (Method::POST, "/api/toolkits/athena/upstream"),
        (Method::POST, "/api/toolkits/colossus/upstream"),
        (Method::POST, "/api/toolkits/rockstar/upstream"),
        (Method::POST, "/api/toolkits/halotools/upstream"),
        (Method::POST, "/api/toolkits/voigtfit/upstream"),
        (Method::POST, "/api/toolkits/pyigm/upstream"),
        (Method::POST, "/api/toolkits/camb-class/upstream"),
        (Method::POST, "/api/toolkits/radex/upload"),
        (Method::POST, "/api/toolkits/phoebe/upload"),
        (Method::POST, "/api/toolkits/mesa/upload"),
        (Method::POST, "/api/toolkits/lenstronomy/upload"),
        (Method::POST, "/api/mcmc-sim/inspect-upload"),
        (Method::POST, "/api/mcmc-sim/upstream-run"),
        (Method::POST, "/api/wave3d/inspect-upload"),
        (Method::POST, "/api/wave3d/upstream-run"),
    ];

    for (method, uri) in forbidden_cases {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::COOKIE, &embed_cookie)
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "embed session cookie MUST be rejected with 403 Forbidden on {method} {uri}"
        );
    }

    // Pure-Rust analytical preview `/run` remains accessible to embed sessions.
    let preview_resp = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/toolkits/galfit/run")
                .header(header::COOKIE, &embed_cookie)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"preset":"exp_disk_n1"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(
        preview_resp.status(),
        StatusCode::OK,
        "embed session cookie should still access pure-Rust analytical preview POST /api/toolkits/galfit/run"
    );

    let _ = std::fs::remove_dir_all(&root);
}
