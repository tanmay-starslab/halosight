//! `/api/maps/jobs` and `/api/maps/estimate`: lifecycle, monotonic progress, cancel, 413/422.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_server::{build_router, AppState};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use tower::ServiceExt;

async fn call(app: &axum::Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let req = Request::builder()
        .method(method)
        .uri(uri)
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    let status = resp.status();
    let bytes = resp.into_body().collect().await.unwrap().to_bytes();
    (status, serde_json::from_slice(&bytes).unwrap_or(Value::Null))
}

async fn wait_done(app: &axum::Router, id: &str, trace: &mut Vec<f64>) -> Value {
    for _ in 0..600 {
        let (s, j) = call(app, "GET", &format!("/api/maps/jobs/{id}"), Value::Null).await;
        assert_eq!(s, StatusCode::OK);
        trace.push(j["progress"].as_f64().unwrap());
        if matches!(j["state"].as_str(), Some("done" | "failed" | "cancelled")) {
            return j;
        }
        tokio::time::sleep(std::time::Duration::from_millis(50)).await;
    }
    panic!("job did not finish");
}

#[tokio::test]
async fn estimate_limits_and_job_lifecycle() {
    let tmp = std::env::temp_dir().join(format!("cgs-maps-jobs-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));

    // limits advertise the feature
    let (_, lim) = call(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(lim["capabilities"]["async_jobs"], json!(true));
    assert_eq!(lim["capabilities"]["size_estimate"], json!(true));

    // estimate
    let (s, e) = call(&app, "GET", "/api/maps/estimate?n_pix_x=1024&n_pix_y=512", Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    assert!((e["megapixels"].as_f64().unwrap() - 0.524288).abs() < 1e-9);
    assert!(e["memory_mb"].as_u64().unwrap() >= 1);
    assert!(e["time_s"].as_f64().unwrap() > 0.0);
    let (s, e) = call(&app, "GET", "/api/maps/estimate?n_pix_x=2048&n_pix_y=2048", Value::Null).await;
    assert_eq!((s, e["async_recommended"].as_bool()), (StatusCode::OK, Some(true)));
    let (s, _) = call(&app, "GET", "/api/maps/estimate?n_pix_x=8", Value::Null).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = call(&app, "GET", "/api/maps/estimate?n_pix_x=8&n_pix_y=512", Value::Null).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, e) = call(&app, "GET", "/api/maps/estimate?n_pix_x=99999&n_pix_y=512", Value::Null).await;
    assert_eq!((s, e["max"].as_u64()), (StatusCode::PAYLOAD_TOO_LARGE, Some(2048)));

    // job validation is synchronous: 422 and 413 like /render
    let base = json!({ "field": "nH", "demo_scale": "cgm" });
    let with = |extra: Value| {
        let mut b = base.clone();
        b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
        b
    };
    let (s, _) = call(&app, "POST", "/api/maps/jobs", with(json!({ "n_pix": 8 }))).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    let (s, _) = call(&app, "POST", "/api/maps/jobs", with(json!({ "n_pix": 4096 }))).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    let (s, _) = call(&app, "POST", "/api/maps/jobs", with(json!({ "method": "nope" }))).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = call(&app, "GET", "/api/maps/jobs/doesnotexist", Value::Null).await;
    assert_eq!(s, StatusCode::NOT_FOUND);
    let (s, _) = call(&app, "DELETE", "/api/maps/jobs/doesnotexist", Value::Null).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // lifecycle: result equals the synchronous render
    let (s, c) = call(&app, "POST", "/api/maps/jobs", with(json!({ "n_pix": 128 }))).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{c}");
    let id = c["id"].as_str().unwrap().to_string();
    assert_eq!(c["status_url"], json!(format!("/api/maps/jobs/{id}")));
    let mut trace = vec![];
    let j = wait_done(&app, &id, &mut trace).await;
    assert_eq!(j["state"], json!("done"));
    assert!(trace.windows(2).all(|w| w[0] <= w[1]), "progress must not decrease: {trace:?}");
    assert_eq!(j["progress"].as_f64(), Some(1.0));
    let (_, sync) = call(&app, "POST", "/api/maps/render", with(json!({ "n_pix": 128 }))).await;
    assert_eq!(j["result"]["values"], sync["values"]);
    let (_, light) = call(&app, "GET", &format!("/api/maps/jobs/{id}?result=false"), Value::Null).await;
    assert!(light.get("result").is_none());
    // finished job: DELETE removes it
    let (s, d) = call(&app, "DELETE", &format!("/api/maps/jobs/{id}"), Value::Null).await;
    assert_eq!((s, d["state"].as_str()), (StatusCode::OK, Some("deleted")));
    let (s, _) = call(&app, "GET", &format!("/api/maps/jobs/{id}"), Value::Null).await;
    assert_eq!(s, StatusCode::NOT_FOUND);

    // cancel: queue more jobs than run at once, cancel the last (queued) and one running
    let mut ids = vec![];
    for _ in 0..5 {
        let (s, c) = call(&app, "POST", "/api/maps/jobs", with(json!({ "n_pix": 1024, "method": "slice" }))).await;
        assert_eq!(s, StatusCode::ACCEPTED);
        ids.push(c["id"].as_str().unwrap().to_string());
    }
    let last = ids.last().unwrap();
    let (s, d) = call(&app, "DELETE", &format!("/api/maps/jobs/{last}"), Value::Null).await;
    assert_eq!((s, d["state"].as_str()), (StatusCode::OK, Some("cancelled")));
    let (_, g) = call(&app, "GET", &format!("/api/maps/jobs/{last}"), Value::Null).await;
    assert_eq!(g["state"], json!("cancelled"));
    assert!(g.get("result").is_none());
    let (_, first) = call(&app, "GET", &format!("/api/maps/jobs/{}", ids[0]), Value::Null).await;
    let (s, d) = call(&app, "DELETE", &format!("/api/maps/jobs/{}", ids[0]), Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    // already finished before the DELETE lands is also fine
    assert!(matches!(d["state"].as_str(), Some("cancelled" | "deleted")), "{first} {d}");
    for id in &ids[1..4] {
        let mut t = vec![];
        let j = wait_done(&app, id, &mut t).await;
        assert_eq!(j["state"], json!("done"));
        assert!(t.windows(2).all(|w| w[0] <= w[1]));
    }
    let _ = std::fs::remove_dir_all(&tmp);
}
