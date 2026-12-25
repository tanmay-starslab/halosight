//! A kept map counts against `CGS_MAP_MEM_MB` and gives way to a map being made. Alone in its file: the
//! budget is an environment variable and its counter belongs to the process.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

async fn call(app: &axum::Router, method: &str, uri: &str, body: Value) -> (StatusCode, Vec<u8>) {
    let req = Request::builder().method(method).uri(uri).header(header::CONTENT_TYPE, "application/json").body(Body::from(body.to_string())).unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    (resp.status(), resp.into_body().collect().await.unwrap().to_bytes().to_vec())
}

async fn json_of(app: &axum::Router, method: &str, uri: &str, body: Value) -> Value {
    serde_json::from_slice(&call(app, method, uri, body).await.1).unwrap()
}

async fn in_flight_mb(app: &axum::Router) -> u64 {
    json_of(app, "GET", "/api/maps/limits", Value::Null).await["in_flight_mb"].as_u64().unwrap()
}

#[tokio::test]
async fn a_kept_map_never_stands_in_the_way_of_a_render() {
    // a 512 px column map needs all of 3 MB (1 MB of pixels, 2 MB to add them up)
    std::env::set_var("CGS_MAP_MEM_MB", "3");
    let tmp = std::env::temp_dir().join(format!("cgs-maps-kept-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    let body = json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 512 });
    let id = json_of(&app, "POST", "/api/maps/jobs", body.clone()).await["id"].as_str().unwrap().to_string();
    loop {
        let j = json_of(&app, "GET", &format!("/api/maps/jobs/{id}?result=false"), Value::Null).await;
        match j["state"].as_str().unwrap() {
            "done" => break,
            "queued" | "running" => tokio::time::sleep(std::time::Duration::from_millis(20)).await,
            _ => panic!("{j}"),
        }
    }
    assert_eq!(in_flight_mb(&app).await, 1, "the kept map is counted");

    let mut save = body.clone();
    save["format"] = "fits".into();
    let mut save_kept = save.clone();
    save_kept["job"] = id.clone().into();
    let (s, kept) = call(&app, "POST", "/api/maps/export", save_kept.clone()).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(in_flight_mb(&app).await, 1, "saving it needs no memory and leaves it kept");

    // a render needs the whole budget: it gets it, not a 503
    let (s, _) = call(&app, "POST", "/api/maps/render", body).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!(in_flight_mb(&app).await, 0, "the kept map gave way");
    // and saving afterwards renders the same file
    let (s, fresh) = call(&app, "POST", "/api/maps/export", save_kept).await;
    assert_eq!(s, StatusCode::OK);
    assert!(kept == fresh);
    let _ = std::fs::remove_dir_all(&tmp);
}
