//! Offline router & middleware hardening regression suite (R4 `platform.server`).
//!
//! Exercises auth, `Origin`, `Host`, duplicate-header, CSRF/preflight, localhost-binding,
//! embed-session scoping, HTTP-method enforcement, and API error hygiene across core route
//! groups (`labs`, `volume`, `hosted`, `simulation`, `backends`, `system`, `health`).

use axum::body::Body;
use axum::http::{header, Method, Request, StatusCode};
use cgs_server::{build_router, build_router_with_cors_origins, parse_cors_origins_env, AppState};
use http_body_util::BodyExt;
use std::path::{Path, PathBuf};
use tower::ServiceExt;

struct TempDirGuard(PathBuf);

impl TempDirGuard {
    fn new(tag: &str) -> Self {
        let path = std::env::temp_dir().join(format!(
            "cgs-r4-router-{tag}-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&path).expect("create temp dir");
        Self(path)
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

fn create_fake_ui(root: &Path) -> PathBuf {
    let ui_dir = root.join("ui-dist");
    std::fs::create_dir_all(&ui_dir).expect("create ui dir");
    std::fs::write(
        ui_dir.join("index.html"),
        "<!doctype html><html><body>R4_SPA_INDEX</body></html>",
    )
    .expect("write index.html");
    ui_dir
}

async fn read_json_error(resp: axum::response::Response, context: &str) -> String {
    let ct = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("")
        .to_string();
    assert!(
        ct.to_ascii_lowercase().starts_with("application/json"),
        "{context}: expected application/json Content-Type, got '{ct}'"
    );
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes)
        .unwrap_or_else(|e| panic!("{context}: expected JSON error body ({e}), got: {bytes:?}"));
    json["error"]
        .as_str()
        .unwrap_or_else(|| panic!("{context}: missing string 'error' field in {json}"))
        .to_string()
}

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
    assert_eq!(ticket_resp.status(), StatusCode::OK);
    let ticket_bytes = ticket_resp.into_body().collect().await.unwrap().to_bytes();
    let ticket_json: serde_json::Value = serde_json::from_slice(&ticket_bytes).unwrap();
    let ticket = ticket_json["ticket"].as_str().expect("embed ticket");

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
    assert_eq!(redeem_resp.status(), StatusCode::SEE_OTHER);
    let set_cookie = redeem_resp
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .expect("Set-Cookie header");
    let pair = set_cookie
        .split(';')
        .next()
        .expect("cookie pair")
        .trim()
        .to_string();
    assert!(pair.starts_with("cgs_token=cgs_embed_"));
    pair
}

#[tokio::test]
async fn auth_middleware_blocks_missing_bad_and_query_tokens_across_route_groups() {
    let tmp = TempDirGuard::new("auth-groups");
    let ui_dir = create_fake_ui(tmp.path());
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let token = "r4-router-secret";
    let state = AppState::new(&ui_dir, &cache_dir)
        .with_auth_token(token)
        .without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8790");
    let app = build_router(state);

    let cases: &[(Method, &str)] = &[
        // labs
        (Method::GET, "/api/labs"),
        (Method::POST, "/api/labs/run"),
        (Method::GET, "/api/labs/jobs"),
        (Method::PUT, "/api/labs/sessions/s1"),
        // volume
        (Method::GET, "/api/volume"),
        (Method::POST, "/api/volume/voxelize"),
        (Method::POST, "/api/volume/compare"),
        (Method::GET, "/api/volume/multilevel"),
        // hosted
        (Method::GET, "/api/hosted/catalog"),
        (Method::GET, "/api/hosted/spectrum"),
        (Method::POST, "/api/hosted/raycast"),
        // simulation
        (Method::POST, "/api/simulation/inspect"),
        (Method::POST, "/api/simulation/open"),
        (Method::POST, "/api/simulation/recenter"),
        (Method::POST, "/api/snapshot/open"),
        // backends
        (Method::GET, "/api/backends/status"),
        (Method::POST, "/api/backends/mode"),
        (Method::POST, "/api/backends/install"),
        // system
        (Method::GET, "/api/stats"),
        (Method::GET, "/api/telemetry"),
        (Method::GET, "/api/catalogs"),
        (Method::POST, "/api/cache/clear"),
        (Method::POST, "/api/cache/quota"),
        (Method::GET, "/api/fs/list"),
        (Method::GET, "/api/fs/read"),
        // health
        (Method::GET, "/api/health"),
    ];

    for (method, uri) in cases {
        let missing = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(missing.status(), StatusCode::UNAUTHORIZED, "missing auth {method} {uri}");
        let err = read_json_error(missing, &format!("missing auth {method} {uri}")).await;
        assert!(err.contains("Unauthorized"), "unexpected error: {err}");

        let wrong_bearer = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::AUTHORIZATION, "Bearer wrong-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            wrong_bearer.status(),
            StatusCode::UNAUTHORIZED,
            "wrong bearer {method} {uri}"
        );

        let wrong_cookie = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::COOKIE, "cgs_token=wrong-token")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            wrong_cookie.status(),
            StatusCode::UNAUTHORIZED,
            "wrong cookie {method} {uri}"
        );

        // Non-WS HTTP routes must never accept `?token=` in the URL query string.
        let query_uri = format!("{uri}?token={token}");
        let query_tok = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(&query_uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            query_tok.status(),
            StatusCode::UNAUTHORIZED,
            "query token must be rejected on non-WS route {method} {uri}"
        );
    }
}

#[tokio::test]
async fn host_and_origin_guards_block_rebinding_csrf_and_duplicate_headers_across_route_groups() {
    let tmp = TempDirGuard::new("host-origin");
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let token = "r4-host-origin-secret";
    let state = AppState::new(tmp.path().join("no-ui"), &cache_dir)
        .with_auth_token(token)
        .without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8790");
    let app = build_router(state);

    let representatives: &[(Method, &str)] = &[
        (Method::GET, "/api/labs"),
        (Method::GET, "/api/volume"),
        (Method::GET, "/api/hosted/catalog"),
        (Method::POST, "/api/simulation/open"),
        (Method::GET, "/api/backends/status"),
        (Method::GET, "/api/stats"),
        (Method::GET, "/api/health"),
    ];

    let bad_origins = [
        "https://attacker.example",
        "null",
        "http://localhost.evil.example",
        "http://127.0.0.1.nip.io:8790",
        "http://localhost@evil.example",
        "http://0.0.0.0:8790",
    ];
    let bad_hosts = [
        "evil.example:8790",
        "0.0.0.0:8790",
        "127.0.0.1:99999",
        "[::1]evil:8790",
        "localhost@evil.example",
    ];

    for (method, uri) in representatives {
        for origin in bad_origins {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method.clone())
                        .uri(*uri)
                        .header(header::HOST, "127.0.0.1:8790")
                        .header(header::ORIGIN, origin)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "bad Origin '{origin}' on {method} {uri}"
            );
            let _ = read_json_error(resp, &format!("bad Origin {origin} on {uri}")).await;
        }

        for host in bad_hosts {
            let resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method(method.clone())
                        .uri(*uri)
                        .header(header::HOST, host)
                        .header(header::AUTHORIZATION, format!("Bearer {token}"))
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::FORBIDDEN,
                "bad Host '{host}' on {method} {uri}"
            );
            let _ = read_json_error(resp, &format!("bad Host {host} on {uri}")).await;
        }

        // Duplicate Host header (first valid, second attacker) must be rejected.
        let dup_host = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::HOST, "attacker.example:8790")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            dup_host.status(),
            StatusCode::FORBIDDEN,
            "duplicate Host header must be rejected on {method} {uri}"
        );

        // Duplicate Origin header (first valid, second attacker) must be rejected.
        let dup_origin = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "http://localhost:5173")
                    .header(header::ORIGIN, "https://attacker.example")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            dup_origin.status(),
            StatusCode::FORBIDDEN,
            "duplicate Origin header must be rejected on {method} {uri}"
        );

        // Preflight OPTIONS from disallowed origin must fail before CorsLayer.
        let bad_preflight = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::OPTIONS)
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "https://attacker.example")
                    .header(header::ACCESS_CONTROL_REQUEST_METHOD, method.as_str())
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_preflight.status(), StatusCode::FORBIDDEN);
        assert!(bad_preflight
            .headers()
            .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
            .is_none());
    }

    // Valid loopback and Tauri preflights remain intact.
    for allowed_origin in ["http://localhost:5173", "tauri://localhost", "https://tauri.localhost"] {
        let ok_preflight = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::OPTIONS)
                    .uri("/api/health")
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, allowed_origin)
                    .header(header::ACCESS_CONTROL_REQUEST_METHOD, "GET")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            ok_preflight.status(),
            StatusCode::OK,
            "allowed preflight for {allowed_origin}"
        );
        assert_eq!(
            ok_preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some(allowed_origin)
        );
        assert_eq!(
            ok_preflight
                .headers()
                .get(header::ACCESS_CONTROL_ALLOW_CREDENTIALS)
                .and_then(|v| v.to_str().ok()),
            Some("true")
        );
    }
}

#[tokio::test]
async fn method_enforcement_and_error_hygiene_across_route_groups() {
    let tmp = TempDirGuard::new("methods-errors");
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let token = "r4-method-secret";
    let state = AppState::new(tmp.path().join("no-ui"), &cache_dir)
        .with_auth_token(token)
        .without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8790");
    let app = build_router(state);

    let wrong_methods: &[(Method, &str)] = &[
        // labs
        (Method::DELETE, "/api/labs"),
        (Method::GET, "/api/labs/run"),
        // volume
        (Method::DELETE, "/api/volume"),
        (Method::GET, "/api/volume/voxelize"),
        // hosted
        (Method::POST, "/api/hosted/catalog"),
        (Method::GET, "/api/hosted/raycast"),
        // simulation
        (Method::GET, "/api/simulation/open"),
        (Method::GET, "/api/simulation/inspect"),
        (Method::DELETE, "/api/simulation/recenter"),
        // backends
        (Method::POST, "/api/backends/status"),
        (Method::GET, "/api/backends/mode"),
        (Method::GET, "/api/backends/install"),
        // system
        (Method::POST, "/api/stats"),
        (Method::GET, "/api/cache/clear"),
        (Method::DELETE, "/api/fs/list"),
        // health
        (Method::POST, "/api/health"),
        (Method::DELETE, "/api/health"),
    ];

    for (method, uri) in wrong_methods {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::METHOD_NOT_ALLOWED,
            "expected 405 for {method} {uri}"
        );
        let err = read_json_error(resp, &format!("405 {method} {uri}")).await;
        assert!(
            err.to_ascii_lowercase().contains("method not allowed"),
            "unexpected 405 error message on {method} {uri}: {err}"
        );
    }

    // Malformed JSON and missing Content-Type rejections must stay sanitized JSON envelopes.
    let mutating_routes = [
        "/api/labs/run",
        "/api/volume/compare",
        "/api/hosted/raycast",
        "/api/simulation/open",
        "/api/backends/mode",
    ];
    for uri in mutating_routes {
        let malformed = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{not-valid-json"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert!(
            matches!(
                malformed.status(),
                StatusCode::BAD_REQUEST | StatusCode::UNPROCESSABLE_ENTITY
            ),
            "malformed JSON on {uri} returned {}",
            malformed.status()
        );
        let msg = read_json_error(malformed, &format!("malformed JSON {uri}")).await;
        for leak in ["cgs_core::", "cgs_server::", "expected struct ", "missing field `"] {
            assert!(!msg.contains(leak), "error on {uri} leaked '{leak}': {msg}");
        }

        let wrong_ct = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::POST)
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .header(header::CONTENT_TYPE, "text/plain")
                    .body(Body::from("hello"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            wrong_ct.status(),
            StatusCode::UNSUPPORTED_MEDIA_TYPE,
            "wrong Content-Type on {uri}"
        );
        let ct_msg = read_json_error(wrong_ct, &format!("wrong Content-Type {uri}")).await;
        assert!(ct_msg.contains("application/json"), "got: {ct_msg}");
    }

    // Offline hosted base_url validation rejects arbitrary external hosts.
    let bad_hosted = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/hosted/catalog?base_url=https://evil.example/data")
                .header(header::HOST, "127.0.0.1:8790")
                .header(header::AUTHORIZATION, format!("Bearer {token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_hosted.status(), StatusCode::BAD_REQUEST);
    let _ = read_json_error(bad_hosted, "bad hosted base_url").await;
}

#[tokio::test]
async fn embed_session_blocks_upload_scandir_and_movie_routes_while_keeping_reads_open() {
    let tmp = TempDirGuard::new("embed-hardening");
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let root_token = "r4-desktop-root";
    let state = AppState::new(tmp.path().join("no-ui"), &cache_dir)
        .with_desktop_launch_token(root_token)
        .without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8790");
    let app = build_router(state);

    let embed_cookie = mint_embed_session_cookie(&app, root_token).await;

    let blocked: &[(Method, &str)] = &[
        (
            Method::POST,
            "/api/toolkit-upload/inspect?toolkit=cloudy&filename=test.in",
        ),
        (Method::POST, "/api/cosmo-evo/scan-dir"),
        (Method::POST, "/api/movie/frame?job=testjob123&index=0"),
        (Method::POST, "/api/movie/finish"),
        (Method::GET, "/api/movie/mp4?job=testjob123"),
        (Method::DELETE, "/api/movie/job?job=testjob123"),
    ];

    for (method, uri) in blocked {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(method.clone())
                    .uri(*uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::COOKIE, &embed_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(
            resp.status(),
            StatusCode::FORBIDDEN,
            "embed session must be forbidden on {method} {uri}"
        );
        let msg = read_json_error(resp, &format!("embed block {method} {uri}")).await;
        assert!(
            msg.contains("embed session tokens"),
            "expected embed boundary error on {method} {uri}, got: {msg}"
        );
    }

    // Safe non-privileged read/compute routes stay accessible to embed sessions.
    for uri in ["/api/health", "/api/catalogs", "/api/cosmo-evo/benchmarks"] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::COOKIE, &embed_cookie)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "embed session read {uri}");
    }
}

#[tokio::test]
async fn localhost_binding_remote_cors_cache_downgrade_and_cookie_login_behave_as_specified() {
    let tmp = TempDirGuard::new("bind-guards");
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    // 1. Remote bind with auth token: backends/install stays loopback-only, localhost Origin is
    //    rejected, while Tauri Origin and arbitrary remote Host with valid Bearer stay allowed.
    let remote_token = "r4-remote-secret";
    let remote_state = AppState::new(tmp.path().join("no-ui"), &cache_dir)
        .with_auth_token(remote_token)
        .without_http_rate_limit();
    remote_state.notebook.set_bind_addr("0.0.0.0:8790");
    let extra = parse_cors_origins_env("https://portal.example.org");
    let remote_app = build_router_with_cors_origins(remote_state, extra);

    let install_remote = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backends/install")
                .header(header::HOST, "hpc.example.edu:8790")
                .header(header::AUTHORIZATION, format!("Bearer {remote_token}"))
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"id":"pyneb"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(install_remote.status(), StatusCode::FORBIDDEN);
    let _ = read_json_error(install_remote, "remote backends/install").await;

    let remote_localhost_origin = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::HOST, "hpc.example.edu:8790")
                .header(header::ORIGIN, "http://localhost:5173")
                .header(header::AUTHORIZATION, format!("Bearer {remote_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(remote_localhost_origin.status(), StatusCode::FORBIDDEN);

    let remote_tauri = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::HOST, "hpc.example.edu:8790")
                .header(header::ORIGIN, "tauri://localhost")
                .header(header::AUTHORIZATION, format!("Bearer {remote_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(remote_tauri.status(), StatusCode::OK);

    let remote_host_ok = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/health")
                .header(header::HOST, "hpc.example.edu:8790")
                .header(header::AUTHORIZATION, format!("Bearer {remote_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(remote_host_ok.status(), StatusCode::OK);

    // 2. Token-protected responses downgrade Cache-Control: public -> private.
    let ions = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/ions")
                .header(header::HOST, "hpc.example.edu:8790")
                .header(header::AUTHORIZATION, format!("Bearer {remote_token}"))
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ions.status(), StatusCode::OK);
    let cc = ions
        .headers()
        .get(header::CACHE_CONTROL)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    assert!(
        cc.contains("private") && !cc.contains("public"),
        "expected private Cache-Control when auth enabled, got '{cc}'"
    );

    // 3. Browser cookie login `GET /?token=...` redirects cleanly without secret in Location.
    let bad_login = remote_app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/?token=wrong")
                .header(header::HOST, "hpc.example.edu:8790")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(bad_login.status(), StatusCode::UNAUTHORIZED);
    assert_eq!(
        bad_login
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );

    let ok_login = remote_app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri(format!("/?token={remote_token}"))
                .header(header::HOST, "hpc.example.edu:8790")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(ok_login.status(), StatusCode::SEE_OTHER);
    assert_eq!(
        ok_login
            .headers()
            .get(header::LOCATION)
            .and_then(|v| v.to_str().ok()),
        Some("/")
    );
    assert_eq!(
        ok_login
            .headers()
            .get(header::CACHE_CONTROL)
            .and_then(|v| v.to_str().ok()),
        Some("no-store")
    );
    assert_eq!(
        ok_login
            .headers()
            .get(header::REFERRER_POLICY)
            .and_then(|v| v.to_str().ok()),
        Some("no-referrer")
    );
    let set_cookie = ok_login
        .headers()
        .get(header::SET_COOKIE)
        .and_then(|v| v.to_str().ok())
        .expect("Set-Cookie");
    assert!(set_cookie.contains("HttpOnly"));
    assert!(set_cookie.contains("SameSite=Lax"));

    // 4. Unauthenticated loopback still refuses /api/backends/install without terminal opt-in.
    let open_state = AppState::new(tmp.path().join("no-ui"), &cache_dir)
        .with_terminal_enabled(false)
        .without_http_rate_limit();
    open_state.notebook.set_bind_addr("127.0.0.1:8790");
    let open_app = build_router(open_state);
    let install_no_tok = open_app
        .oneshot(
            Request::builder()
                .method(Method::POST)
                .uri("/api/backends/install")
                .header(header::HOST, "127.0.0.1:8790")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"id":"pyneb"}"#))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(install_no_tok.status(), StatusCode::FORBIDDEN);
}

#[tokio::test]
async fn open_local_dev_reads_and_spa_fallback_remain_unbroken() {
    let tmp = TempDirGuard::new("open-dev");
    let ui_dir = create_fake_ui(tmp.path());
    let cache_dir = tmp.path().join("cache");
    std::fs::create_dir_all(&cache_dir).unwrap();

    let state = AppState::new(&ui_dir, &cache_dir).without_http_rate_limit();
    state.notebook.set_bind_addr("127.0.0.1:8790");
    let app = build_router(state);

    for uri in [
        "/api/health",
        "/api/labs",
        "/api/stats",
        "/api/catalogs",
        "/api/ions",
        "/api/emission-lines",
    ] {
        let resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .method(Method::GET)
                    .uri(uri)
                    .header(header::HOST, "127.0.0.1:8790")
                    .header(header::ORIGIN, "http://localhost:5173")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK, "open local dev GET {uri}");
        assert_eq!(
            resp.headers()
                .get(header::ACCESS_CONTROL_ALLOW_ORIGIN)
                .and_then(|v| v.to_str().ok()),
            Some("http://localhost:5173")
        );
    }

    let missing_api = app
        .clone()
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/api/missing-r4")
                .header(header::HOST, "127.0.0.1:8790")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(missing_api.status(), StatusCode::NOT_FOUND);
    let _ = read_json_error(missing_api, "unmatched /api/missing-r4").await;

    let spa = app
        .oneshot(
            Request::builder()
                .method(Method::GET)
                .uri("/")
                .header(header::HOST, "127.0.0.1:8790")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(spa.status(), StatusCode::OK);
    let bytes = spa.into_body().collect().await.unwrap().to_bytes();
    assert!(String::from_utf8_lossy(&bytes).contains("R4_SPA_INDEX"));
}
