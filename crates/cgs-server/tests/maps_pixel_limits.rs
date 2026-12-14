//! `POST /api/maps/render` pixel cap, explicit 413/422 errors, new method and options, and limits.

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

#[tokio::test]
async fn pixel_cap_errors_and_options() {
    let tmp = std::env::temp_dir().join(format!("cgs-maps-pix-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let app = build_router(AppState::new(tmp.join("no-ui"), tmp.clone()));
    let render = |b: Value| call(&app, "POST", "/api/maps/render", b);

    let (s, lim) = call(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!((lim["min_pix"].as_u64(), lim["max_pix"].as_u64()), (Some(16), Some(2048)));

    // legacy behaviour: default size, and an explicit 512
    let (s, m) = render(json!({ "field": "nH", "demo_scale": "cgm" })).await;
    assert_eq!((s, m["width"].as_u64()), (StatusCode::OK, Some(256)));
    for n in [16u64, 17, 255, 512, 1024] {
        let (s, m) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": n })).await;
        assert_eq!(s, StatusCode::OK, "n_pix {n}");
        assert_eq!((m["width"].as_u64(), m["height"].as_u64()), (Some(n), Some(n)));
        assert_eq!(m["values"].as_array().map_or(0, |v| v.len()) as u64, n * n);
    }
    // explicit errors, never a silent clamp
    for n in [json!(0), json!(15)] {
        let (s, e) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": n })).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "n_pix {n}");
        assert!(e["error"].is_string() || e.is_null());
    }
    for n in [json!(-1), json!("abc"), json!(1.5), json!(null)] {
        let (s, _) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": n })).await;
        assert!(s == StatusCode::UNPROCESSABLE_ENTITY || s == StatusCode::OK, "n_pix {n} gave {s}");
        if !n.is_null() {
            assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "n_pix {n}");
        }
    }
    let (s, e) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 2049 })).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);
    assert_eq!((e["requested"].as_u64(), e["max"].as_u64()), (Some(2049), Some(2048)));
    let (s, _) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 4_000_000_000u64 })).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE);

    // new options
    let (s, m) = render(json!({ "field": "nH", "demo_scale": "cgm", "method": "histo" })).await;
    assert_eq!((s, m["method"].as_str(), m["deposition"].as_str()), (StatusCode::OK, Some("histo"), Some("nearest")));
    let (s, m) = render(json!({ "field": "nH", "demo_scale": "cgm", "hsml_fac": 2.0, "smooth_fwhm_kpc": 5.0 })).await;
    assert_eq!((s, m["width"].as_u64()), (StatusCode::OK, Some(256)));
    for bad in [json!({"hsml_fac": 0.0}), json!({"hsml_fac": -2.0}), json!({"smooth_fwhm_kpc": -1.0})] {
        let mut b = json!({ "field": "nH", "demo_scale": "cgm" });
        b.as_object_mut().unwrap().extend(bad.as_object().unwrap().clone());
        let (s, _) = render(b).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    }
    // smoothing a max-intensity map is refused by the core (400)
    let (s, _) = render(json!({ "field": "T", "demo_scale": "cgm", "method": "maxip", "smooth_fwhm_kpc": 3.0 })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);

    // memory budget (set last: environment is process wide)
    std::env::set_var("CGS_MAP_MEM_MB", "8");
    let (s, e) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 2048 })).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{e}");
    assert_eq!(e["budget_mb"].as_u64(), Some(8));
    let (s, _) = render(json!({ "field": "nH", "demo_scale": "cgm", "n_pix": 512 })).await;
    assert_eq!(s, StatusCode::OK);
    std::env::remove_var("CGS_MAP_MEM_MB");
    let _ = std::fs::remove_dir_all(&tmp);
}
