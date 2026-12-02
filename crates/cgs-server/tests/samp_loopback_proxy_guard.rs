//! Integration tests verifying that the SAMP XML-RPC loopback client in `AppState`
//! ignores environment proxy variables (`HTTP_PROXY` / `ALL_PROXY`) and refuses HTTP redirects.
//!
//! Runs in its own integration-test binary, and serializes all process-wide environment
//! mutations behind an async `Mutex` + RAII restore guard so tests never race or leak env state.

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
    routing::post,
    Router,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::ffi::OsString;
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicU64, AtomicUsize, Ordering},
    Arc, OnceLock,
};
use tokio::sync::Mutex;
use tower::ServiceExt;

static ENV_MUTEX: OnceLock<Mutex<()>> = OnceLock::new();
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

fn env_mutex() -> &'static Mutex<()> {
    ENV_MUTEX.get_or_init(|| Mutex::new(()))
}

/// RAII guard that restores modified process environment variables on drop (including panics).
struct EnvGuard {
    saved: Vec<(&'static str, Option<OsString>)>,
}

impl EnvGuard {
    fn apply(changes: &[(&'static str, Option<&str>)]) -> Self {
        let mut saved = Vec::with_capacity(changes.len());
        for &(key, val) in changes {
            saved.push((key, std::env::var_os(key)));
            match val {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
        Self { saved }
    }
}

impl Drop for EnvGuard {
    fn drop(&mut self) {
        for (key, prev) in self.saved.iter().rev() {
            match prev {
                Some(v) => std::env::set_var(key, v),
                None => std::env::remove_var(key),
            }
        }
    }
}

/// RAII temp file/directory cleanup guard scoped by PID + atomic counter.
struct TempPathGuard(PathBuf);

impl TempPathGuard {
    fn unique(prefix: &str) -> Self {
        let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
        Self(std::env::temp_dir().join(format!("{prefix}-{}-{seq}", std::process::id())))
    }
}

impl Drop for TempPathGuard {
    fn drop(&mut self) {
        if self.0.is_dir() {
            let _ = std::fs::remove_dir_all(&self.0);
        } else {
            let _ = std::fs::remove_file(&self.0);
        }
    }
}

fn xmlrpc_struct_response(pairs: &[(&str, &str)]) -> String {
    let mut members = String::new();
    for (k, v) in pairs {
        members.push_str(&format!(
            "<member><name>{k}</name><value><string>{v}</string></value></member>"
        ));
    }
    format!(
        "<?xml version=\"1.0\"?><methodResponse><params><param><value><struct>{members}</struct></value></param></params></methodResponse>"
    )
}

#[tokio::test]
async fn samp_loopback_client_ignores_env_proxies() {
    let _env_lock = env_mutex().lock().await;

    // 1. Mock HTTP proxy that counts any attempt to route SAMP traffic through it.
    let proxy_hits = Arc::new(AtomicUsize::new(0));
    let proxy_hits_srv = proxy_hits.clone();
    let proxy_app = Router::new().fallback(move || {
        let hits = proxy_hits_srv.clone();
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            (StatusCode::BAD_GATEWAY, "proxy should never be contacted")
        }
    });
    let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_addr = proxy_listener.local_addr().unwrap();
    let proxy_handle = tokio::spawn(async move {
        let _ = axum::serve(proxy_listener, proxy_app).await;
    });

    // 2. Mock loopback SAMP hub.
    let hub_hits = Arc::new(AtomicUsize::new(0));
    let hub_hits_srv = hub_hits.clone();
    let hub_app = Router::new().route(
        "/xmlrpc",
        post(move |body: String| {
            let hits = hub_hits_srv.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                let xml = if body.contains("samp.hub.register") {
                    xmlrpc_struct_response(&[
                        ("samp.private-key", "priv-no-proxy"),
                        ("samp.self-id", "cgs-self"),
                    ])
                } else if body.contains("samp.hub.getRegisteredClients") {
                    "<?xml version=\"1.0\"?><methodResponse><params><param><value><array><data></data></array></value></param></params></methodResponse>".to_string()
                } else {
                    "<?xml version=\"1.0\"?><methodResponse><params><param><value><string>ok</string></value></param></params></methodResponse>".to_string()
                };
                (StatusCode::OK, [(header::CONTENT_TYPE, "text/xml")], xml)
            }
        }),
    );
    let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub_addr = hub_listener.local_addr().unwrap();
    let hub_handle = tokio::spawn(async move {
        let _ = axum::serve(hub_listener, hub_app).await;
    });

    let lockfile = TempPathGuard::unique("cgs-samp-proxy-guard.samp");
    std::fs::write(
        &lockfile.0,
        format!(
            "samp.secret=proxy-guard-secret\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
            hub_addr.port()
        ),
    )
    .unwrap();
    let lockfile_str = lockfile.0.to_string_lossy().into_owned();
    let proxy_url = format!("http://127.0.0.1:{}", proxy_addr.port());

    // Configure poison proxy env vars BEFORE constructing AppState so default reqwest clients
    // would honor them while `samp_http_client` (.no_proxy()) must bypass them.
    let _env_guard = EnvGuard::apply(&[
        ("HTTP_PROXY", Some(&proxy_url)),
        ("http_proxy", Some(&proxy_url)),
        ("ALL_PROXY", Some(&proxy_url)),
        ("all_proxy", Some(&proxy_url)),
        ("NO_PROXY", None),
        ("no_proxy", None),
        ("CGS_SAMP_LOCKFILE", Some(&lockfile_str)),
    ]);

    let cache_dir = TempPathGuard::unique("cgs-samp-proxy-guard-cache");
    let state = AppState::new("ui/dist", &cache_dir.0);
    let app = build_router(state.clone());

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/vo/samp/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        json["hub_detected"], true,
        "expected hub_detected=true: {json}"
    );
    assert_eq!(json["connected"], true, "expected connected=true: {json}");
    assert_eq!(
        proxy_hits.load(Ordering::SeqCst),
        0,
        "SAMP loopback client must never send requests to HTTP_PROXY/ALL_PROXY"
    );
    assert!(
        hub_hits.load(Ordering::SeqCst) >= 2,
        "expected direct loopback XML-RPC calls to reach the mock hub"
    );

    proxy_handle.abort();
    hub_handle.abort();
}

#[tokio::test]
async fn samp_loopback_client_refuses_http_redirects() {
    let _env_lock = env_mutex().lock().await;

    // 1. Sentinel listener that must NEVER be contacted via redirect.
    let sentinel_hits = Arc::new(AtomicUsize::new(0));
    let sentinel_hits_srv = sentinel_hits.clone();
    let sentinel_app = Router::new().fallback(move || {
        let hits = sentinel_hits_srv.clone();
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            (StatusCode::OK, "sentinel should never be reached")
        }
    });
    let sentinel_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let sentinel_addr = sentinel_listener.local_addr().unwrap();
    let sentinel_handle = tokio::spawn(async move {
        let _ = axum::serve(sentinel_listener, sentinel_app).await;
    });

    // 2. Mock loopback SAMP hub that responds with 302 Found pointing to the sentinel listener.
    let redirect_hits = Arc::new(AtomicUsize::new(0));
    let redirect_hits_srv = redirect_hits.clone();
    let sentinel_target = format!("http://127.0.0.1:{}/ssrf-sentinel", sentinel_addr.port());
    let hub_app = Router::new().route(
        "/xmlrpc",
        post(move || {
            let hits = redirect_hits_srv.clone();
            let loc = sentinel_target.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                (StatusCode::FOUND, [(header::LOCATION, loc)], "")
            }
        }),
    );
    let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub_addr = hub_listener.local_addr().unwrap();
    let hub_handle = tokio::spawn(async move {
        let _ = axum::serve(hub_listener, hub_app).await;
    });

    let lockfile = TempPathGuard::unique("cgs-samp-redirect-guard.samp");
    std::fs::write(
        &lockfile.0,
        format!(
            "samp.secret=redirect-guard-secret\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
            hub_addr.port()
        ),
    )
    .unwrap();
    let lockfile_str = lockfile.0.to_string_lossy().into_owned();

    let _env_guard = EnvGuard::apply(&[("CGS_SAMP_LOCKFILE", Some(&lockfile_str))]);

    let cache_dir = TempPathGuard::unique("cgs-samp-redirect-guard-cache");
    let state = AppState::new("ui/dist", &cache_dir.0);
    let app = build_router(state);

    let resp = app
        .oneshot(
            Request::builder()
                .uri("/api/vo/samp/status")
                .body(Body::empty())
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        json["connected"], false,
        "SAMP client must report disconnected when hub responds with 302 redirect: {json}"
    );
    assert!(
        redirect_hits.load(Ordering::SeqCst) >= 1,
        "expected SAMP client to contact the redirecting mock hub"
    );
    assert_eq!(
        sentinel_hits.load(Ordering::SeqCst),
        0,
        "SAMP loopback client must refuse 302 redirects and never contact the redirect target"
    );

    sentinel_handle.abort();
    hub_handle.abort();
}

#[tokio::test]
async fn samp_send_write_path_ignores_env_proxies() {
    let _env_lock = env_mutex().lock().await;

    // 1. Mock HTTP proxy that counts any attempt to route SAMP write traffic through it.
    let proxy_hits = Arc::new(AtomicUsize::new(0));
    let proxy_hits_srv = proxy_hits.clone();
    let proxy_app = Router::new().fallback(move || {
        let hits = proxy_hits_srv.clone();
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            (StatusCode::BAD_GATEWAY, "proxy should never be contacted")
        }
    });
    let proxy_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let proxy_addr = proxy_listener.local_addr().unwrap();
    let proxy_handle = tokio::spawn(async move {
        let _ = axum::serve(proxy_listener, proxy_app).await;
    });

    // 2. Mock loopback SAMP hub handling register, declareMetadata, notifyAll, unregister.
    let hub_hits = Arc::new(AtomicUsize::new(0));
    let hub_hits_srv = hub_hits.clone();
    let hub_app = Router::new().route(
        "/xmlrpc",
        post(move |body: String| {
            let hits = hub_hits_srv.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                let xml = if body.contains("samp.hub.register") {
                    xmlrpc_struct_response(&[
                        ("samp.private-key", "priv-write-no-proxy"),
                        ("samp.self-id", "cgs-self"),
                    ])
                } else if body.contains("samp.hub.notifyAll") {
                    "<?xml version=\"1.0\"?><methodResponse><params><param><value><array><data><value><string>topcat-1</string></value></data></array></value></param></params></methodResponse>".to_string()
                } else {
                    "<?xml version=\"1.0\"?><methodResponse><params><param><value><string>ok</string></value></param></params></methodResponse>".to_string()
                };
                (StatusCode::OK, [(header::CONTENT_TYPE, "text/xml")], xml)
            }
        }),
    );
    let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub_addr = hub_listener.local_addr().unwrap();
    let hub_handle = tokio::spawn(async move {
        let _ = axum::serve(hub_listener, hub_app).await;
    });

    let lockfile = TempPathGuard::unique("cgs-samp-send-proxy-guard.samp");
    std::fs::write(
        &lockfile.0,
        format!(
            "samp.secret=send-proxy-guard-secret\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
            hub_addr.port()
        ),
    )
    .unwrap();
    let lockfile_str = lockfile.0.to_string_lossy().into_owned();
    let proxy_url = format!("http://127.0.0.1:{}", proxy_addr.port());

    let _env_guard = EnvGuard::apply(&[
        ("HTTP_PROXY", Some(&proxy_url)),
        ("http_proxy", Some(&proxy_url)),
        ("ALL_PROXY", Some(&proxy_url)),
        ("all_proxy", Some(&proxy_url)),
        ("NO_PROXY", None),
        ("no_proxy", None),
        ("CGS_SAMP_LOCKFILE", Some(&lockfile_str)),
    ]);

    let cache_dir = TempPathGuard::unique("cgs-samp-send-proxy-guard-cache");
    let state = AppState::new("ui/dist", &cache_dir.0);
    let app = build_router(state);

    let payload = serde_json::json!({
        "mtype": "coord.pointAt.sky",
        "ra_deg": 180.0,
        "dec_deg": 45.0,
        "name": "Loopback Write Guard Test"
    });
    let resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/vo/samp/send")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(json["ok"], true, "expected ok=true on direct loopback send: {json}");
    assert_eq!(
        json["hub_detected"], true,
        "expected hub_detected=true: {json}"
    );
    assert_eq!(json["mtype"], "coord.pointAt.sky");
    assert_eq!(
        proxy_hits.load(Ordering::SeqCst),
        0,
        "POST /api/vo/samp/send must never route SAMP traffic through HTTP_PROXY/ALL_PROXY"
    );
    assert!(
        hub_hits.load(Ordering::SeqCst) >= 3,
        "expected register + notifyAll + unregister XML-RPC calls on loopback hub"
    );

    proxy_handle.abort();
    hub_handle.abort();
}

#[tokio::test]
async fn samp_send_write_path_refuses_http_redirects() {
    let _env_lock = env_mutex().lock().await;

    // 1. Sentinel listener that must NEVER be contacted via redirect.
    let sentinel_hits = Arc::new(AtomicUsize::new(0));
    let sentinel_hits_srv = sentinel_hits.clone();
    let sentinel_app = Router::new().fallback(move || {
        let hits = sentinel_hits_srv.clone();
        async move {
            hits.fetch_add(1, Ordering::SeqCst);
            (StatusCode::OK, "sentinel should never be reached")
        }
    });
    let sentinel_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let sentinel_addr = sentinel_listener.local_addr().unwrap();
    let sentinel_handle = tokio::spawn(async move {
        let _ = axum::serve(sentinel_listener, sentinel_app).await;
    });

    // 2. Mock loopback SAMP hub returning 302 Found pointing to the sentinel listener.
    let redirect_hits = Arc::new(AtomicUsize::new(0));
    let redirect_hits_srv = redirect_hits.clone();
    let sentinel_target = format!("http://127.0.0.1:{}/ssrf-send-sentinel", sentinel_addr.port());
    let hub_app = Router::new().route(
        "/xmlrpc",
        post(move || {
            let hits = redirect_hits_srv.clone();
            let loc = sentinel_target.clone();
            async move {
                hits.fetch_add(1, Ordering::SeqCst);
                (StatusCode::FOUND, [(header::LOCATION, loc)], "")
            }
        }),
    );
    let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let hub_addr = hub_listener.local_addr().unwrap();
    let hub_handle = tokio::spawn(async move {
        let _ = axum::serve(hub_listener, hub_app).await;
    });

    let lockfile = TempPathGuard::unique("cgs-samp-send-redirect-guard.samp");
    std::fs::write(
        &lockfile.0,
        format!(
            "samp.secret=send-redirect-guard-secret\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
            hub_addr.port()
        ),
    )
    .unwrap();
    let lockfile_str = lockfile.0.to_string_lossy().into_owned();

    let _env_guard = EnvGuard::apply(&[("CGS_SAMP_LOCKFILE", Some(&lockfile_str))]);

    let cache_dir = TempPathGuard::unique("cgs-samp-send-redirect-guard-cache");
    let state = AppState::new("ui/dist", &cache_dir.0);
    let app = build_router(state);

    let payload = serde_json::json!({
        "mtype": "coord.pointAt.sky",
        "ra_deg": 180.0,
        "dec_deg": 45.0
    });
    let resp = app
        .oneshot(
            Request::builder()
                .method("POST")
                .uri("/api/vo/samp/send")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(payload.to_string()))
                .unwrap(),
        )
        .await
        .unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    let json: serde_json::Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(
        json["ok"], false,
        "POST /api/vo/samp/send must fail safely when hub responds with 302 redirect: {json}"
    );
    assert_eq!(
        json["hub_detected"], false,
        "expected hub_detected=false on redirect refusal: {json}"
    );
    assert!(
        redirect_hits.load(Ordering::SeqCst) >= 1,
        "expected SAMP write client to contact the redirecting mock hub"
    );
    assert_eq!(
        sentinel_hits.load(Ordering::SeqCst),
        0,
        "POST /api/vo/samp/send must refuse 302 redirects and never contact the redirect target"
    );

    sentinel_handle.abort();
    hub_handle.abort();
}
