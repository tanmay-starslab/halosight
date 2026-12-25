//! An archive that does not answer is an error. The made-up rows and spectra come only when they are asked for, and
//! carry no paper's name. One test, in its own process: the offline switches are environment variables.

use axum::{
    body::Body,
    http::{header, Request, StatusCode},
};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

#[tokio::test]
async fn an_unreachable_archive_is_an_error_and_a_demo_says_so() {
    std::env::set_var("CGS_TAP_OFFLINE_ONLY", "1");
    std::env::set_var("CGS_OBS_ARCHIVE_OFFLINE_ONLY", "1");
    let dir = std::env::temp_dir().join(format!("cgs-archive-offline-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let app = build_router(AppState::new(&dir, &dir));
    let post = |uri: &'static str, body: Value| {
        let app = app.clone();
        async move {
            let req = Request::post(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap();
            let resp = app.oneshot(req).await.unwrap();
            let status = resp.status();
            let j: Value = serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
            (status, j)
        }
    };
    for (uri, body) in [
        ("/api/archive/cone-search", json!({ "preset_id": "cos_halos_pairs" })),
        ("/api/archive/adql", json!({ "provider_id": "vizier", "adql": "SELECT TOP 5 * FROM basic" })),
        ("/api/obs-archive/fetch", json!({ "target_id": "cos_halos_j0910_p1014" })),
    ] {
        let (status, j) = post(uri, body.clone()).await;
        assert_eq!((status, &j["code"]), (StatusCode::SERVICE_UNAVAILABLE, &json!("archive_unreachable")), "{uri} {j}");
        assert!(j["rows"].is_null() && j["spectrum"].is_null());

        let mut ask = body;
        ask["prefer_offline"] = json!(true);
        let (status, j) = post(uri, ask).await;
        assert_eq!((status, &j["source_mode"]), (StatusCode::OK, &json!("demo")), "{uri} {j}");
        let name = j["title"].as_str().or(j["name"].as_str()).unwrap();
        assert!(name.starts_with("Demo: "), "{uri} {name}");
        assert_eq!((&j["bibcode"], &j["citation"]), (&json!(""), &json!("Demo: made-up example data, not from the archive")));
    }
    let (status, j) = post("/api/archive/crossmatch-pairs", json!({})).await;
    assert_eq!(status, StatusCode::BAD_REQUEST, "no rows sent, none made up: {j}");
}
