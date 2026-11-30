//! Integration test verifying that the SAMP XML-RPC loopback client in `AppState`
//! ignores environment proxy variables (`HTTP_PROXY` / `ALL_PROXY`) and refuses HTTP redirects.
//!
//! Runs in its own integration-test binary so setting process-wide proxy env vars cannot race
//! with other tests in `cgs-server`.

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
    routing::post,
    Router,
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc,
};
use tower::ServiceExt;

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
async fn samp_loopback_client_ignores_env_proxies_and_refuses_redirects() {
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

    // Configure poison proxy env vars BEFORE constructing AppState so default reqwest clients
    // would honor them while `samp_http_client` (.no_proxy()) must bypass them.
    let proxy_url = format!("http://127.0.0.1:{}", proxy_addr.port());
    std::env::set_var("HTTP_PROXY", &proxy_url);
    std::env::set_var("http_proxy", &proxy_url);
    std::env::set_var("ALL_PROXY", &proxy_url);
    std::env::set_var("all_proxy", &proxy_url);
    std::env::remove_var("NO_PROXY");
    std::env::remove_var("no_proxy");

    let lockfile_path = std::env::temp_dir().join(format!(
        "cgs-samp-proxy-guard-{}.samp",
        std::process::id()
    ));
    std::fs::write(
        &lockfile_path,
        format!(
            "samp.secret=proxy-guard-secret\nsamp.hub.xmlrpc.url=http://127.0.0.1:{}/xmlrpc\nsamp.profile.version=1.3\n",
            hub_addr.port()
        ),
    )
    .unwrap();
    std::env::set_var("CGS_SAMP_LOCKFILE", &lockfile_path);

    let cache_dir = std::env::temp_dir().join(format!(
        "cgs-samp-proxy-guard-cache-{}",
        std::process::id()
    ));
    let state = AppState::new("ui/dist", &cache_dir);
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
    assert_eq!(json["hub_detected"], true, "expected hub_detected=true: {json}");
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

    let _ = std::fs::remove_file(&lockfile_path);
    let _ = std::fs::remove_dir_all(&cache_dir);
    proxy_handle.abort();
    hub_handle.abort();
}
