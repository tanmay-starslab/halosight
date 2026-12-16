//! Star maps on `POST /api/maps/render`, `/export`, jobs, and `particle_types` of `/api/maps/limits`.

use axum::body::Body;
use axum::http::{header, Request, StatusCode};
use cgs_core::snapshot::{GasSnapshot, StarParticles};
use cgs_core::raycast::SpatialIndex;
use cgs_server::{build_router, AppState, LoadedSnapshot};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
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

fn app_with(stars: Option<StarParticles>) -> axum::Router {
    let tmp = std::env::temp_dir().join(format!("cgs-maps-part-{}-{}", std::process::id(), stars.is_some()));
    std::fs::create_dir_all(&tmp).unwrap();
    let state = AppState::new(tmp.join("no-ui"), tmp.clone());
    let mut snap = GasSnapshot::generate_synthetic_cgm(3000, 5);
    snap.stars = stars;
    let index = SpatialIndex::build(&snap);
    *state.loaded.write().unwrap() =
        Some(Arc::new(LoadedSnapshot { snapshot: snap, index, source: "test".into(), version: 1 }));
    build_router(state)
}

/// 20 x 20 stars on a 2 kpc lattice around the origin, ages 0..19 Gyr by column.
fn lattice(mass: f32, with_age: bool) -> StarParticles {
    let (mut x, mut y, mut age) = (vec![], vec![], vec![]);
    for j in 0..20 {
        for i in 0..20 {
            x.push((i as f32 - 9.5) * 2.0);
            y.push((j as f32 - 9.5) * 2.0);
            age.push(i as f32);
        }
    }
    let n = x.len();
    StarParticles {
        x_kpc: x,
        y_kpc: y,
        z_kpc: vec![0.0; n],
        hsml_kpc: vec![2.0; n],
        lum_g: vec![1.0; n],
        lum_r: vec![1.0; n],
        lum_i: vec![1.0; n],
        mass_msun: vec![mass; n],
        age_gyr: if with_age { age } else { Vec::new() },
        metallicity_zsun: Vec::new(),
        ..Default::default()
    }
}

#[tokio::test]
async fn limits_advertise_only_what_the_snapshot_has() {
    let app = app_with(Some(lattice(1e6, true)));
    let (s, lim) = call(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    let pt = lim["particle_types"].as_array().unwrap();
    let get = |id: &str| pt.iter().find(|p| p["id"] == id).unwrap().clone();
    assert_eq!(get("gas")["available"], true);
    assert_eq!((get("star")["available"].clone(), get("star")["count"].clone()), (json!(true), json!(400)));
    assert_eq!(get("star")["fields"], json!(["mass", "age", "luminosity"]));
    assert_eq!(get("dm")["available"], false);
    assert!(get("dm")["reason"].as_str().unwrap().contains("PartType1"));
    // every old key is still there
    assert!(lim["methods"].is_array() && lim["capabilities"]["export"] == true);

    let (_, lim) = call(&app_with(None), "GET", "/api/maps/limits", Value::Null).await;
    let star = lim["particle_types"].as_array().unwrap().iter().find(|p| p["id"] == "star").unwrap().clone();
    assert_eq!(star["available"], false);
    assert!(star["reason"].as_str().unwrap().contains("no star particles"));
}

#[tokio::test]
async fn star_mass_column_conserves_mass_and_age_map_reads_particle_ages() {
    let app = app_with(Some(lattice(1e6, true)));
    let body = json!({ "particle": "star", "field": "mass", "method": "column", "n_pix": 64,
        "fov_width": 60.0, "fov_unit": "kpc", "view": "xy" });
    let (s, m) = call(&app, "POST", "/api/maps/render", body.clone()).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    assert_eq!(m["unit"], "log10(Msun kpc^-2)");
    let pix = 60.0 / 64.0;
    let total: f64 = m["values"].as_array().unwrap().iter().filter_map(|v| v.as_f64()).map(|v| 10f64.powf(v) * pix * pix).sum();
    assert!((total / 4.0e8 - 1.0).abs() < 2e-3, "mass {total}");

    // age is the particle's own age where one star dominates; with hsml 2 on a 2 kpc lattice it is
    // the mass-weighted mean of neighbours, so the profile across x must rise monotonically
    let (s, a) = call(&app, "POST", "/api/maps/render", json!({ "particle": "star", "field": "age",
        "method": "weighted", "n_pix": 64, "fov_width": 60.0, "fov_unit": "kpc", "view": "xy" })).await;
    assert_eq!(s, StatusCode::OK, "{a}");
    assert_eq!(a["unit"], "Gyr");
    let row: Vec<f64> = (0..64).map(|x| a["values"][32 * 64 + x].as_f64().unwrap_or(f64::NAN)).collect();
    let inside: Vec<f64> = row.iter().copied().filter(|v| v.is_finite()).collect();
    assert!(inside.windows(2).all(|w| w[1] >= w[0] - 1e-6), "{inside:?}");
    assert!(inside[0] < 2.0 && *inside.last().unwrap() > 17.0, "{inside:?}");
}

#[tokio::test]
async fn refusals_say_why_and_gas_is_unchanged() {
    let app = app_with(Some(lattice(1e6, false)));
    let post = |b: Value| call(&app, "POST", "/api/maps/render", b);
    let (s, e) = post(json!({ "particle": "dm", "field": "mass" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(e["error"].as_str().unwrap().contains("no dark matter particles"));
    let (s, e) = post(json!({ "particle": "star", "field": "age", "method": "weighted" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(e["error"].as_str().unwrap().contains("carry no age"), "{e}");
    // a gas field as weight would read the star's age as a temperature: refused, for every method
    for w in ["temperature", "O VI"] {
        let (s, e) = post(json!({ "particle": "star", "field": "mass", "method": "weighted", "weight": w })).await;
        assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY, "{w}");
        assert!(e["error"].as_str().unwrap().contains("gas field cannot weight a star map"), "{e}");
    }
    let (s, _) = post(json!({ "particle": "star", "field": "mass", "method": "weighted", "weight": "volume", "n_pix": 32 })).await;
    assert_eq!(s, StatusCode::OK);
    let (s, _) = post(json!({ "particle": "star", "field": "nH" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, _) = post(json!({ "particle": "bh" })).await;
    assert_eq!(s, StatusCode::BAD_REQUEST);
    let (s, e) = call(&app_with(None), "POST", "/api/maps/render", json!({ "particle": "star" })).await;
    assert_eq!(s, StatusCode::UNPROCESSABLE_ENTITY);
    assert!(e["error"].as_str().unwrap().contains("no star particles"));
    // no particle key: the gas map as before; explicit gas equals it
    let (s, a) = post(json!({ "field": "nH", "n_pix": 32 })).await;
    let (s2, b) = post(json!({ "field": "nH", "n_pix": 32, "particle": "gas" })).await;
    assert_eq!((s, s2), (StatusCode::OK, StatusCode::OK));
    assert_eq!(a["values"], b["values"]);
}

#[tokio::test]
async fn star_maps_export_and_run_as_jobs() {
    let app = app_with(Some(lattice(1e6, true)));
    let body = json!({ "particle": "star", "field": "luminosity", "n_pix": 32, "format": "npy" });
    let req = Request::builder()
        .method("POST")
        .uri("/api/maps/export")
        .header(header::CONTENT_TYPE, "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(req).await.unwrap();
    assert_eq!(resp.status(), StatusCode::OK);
    let settings: Value = serde_json::from_str(resp.headers()["x-cgs-map-settings"].to_str().unwrap()).unwrap();
    assert_eq!(settings["particle"], "star");
    assert_eq!(settings["field"], "luminosity");

    let (s, j) = call(&app, "POST", "/api/maps/jobs", json!({ "particle": "star", "field": "mass", "n_pix": 32 })).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{j}");
    let uri = format!("/api/maps/jobs/{}", j["id"].as_str().unwrap());
    for _ in 0..100 {
        let (_, st) = call(&app, "GET", &uri, Value::Null).await;
        if st["state"] == "done" {
            assert_eq!(st["settings"]["particle"], "star");
            return;
        }
        assert_ne!(st["state"], "failed", "{st}");
        tokio::time::sleep(std::time::Duration::from_millis(100)).await;
    }
    panic!("job did not finish");
}

/// Stars all on one side of an off-origin gas centre: the map is framed on the gas centre, so the
/// stars land where they are, not at the middle of the star cloud.
#[tokio::test]
async fn star_map_is_framed_on_the_gas_centre() {
    let tmp = std::env::temp_dir().join(format!("cgs-maps-part-frame-{}", std::process::id()));
    std::fs::create_dir_all(&tmp).unwrap();
    let state = AppState::new(tmp.join("no-ui"), tmp.clone());
    let mut snap = GasSnapshot::generate_synthetic_cgm(3000, 5);
    for v in snap.x_kpc.iter_mut() {
        *v += 100.0;
    }
    snap.meta.center_kpc = [100.0, 0.0, 0.0];
    let c = snap.effective_center_kpc();
    assert_eq!(c, [100.0, 0.0, 0.0]);
    // three stars 10 to 20 kpc to the +x side of the gas centre; the star cloud's own middle is at +15
    let mut st = lattice(1e6, true);
    st.x_kpc = vec![110.0, 115.0, 120.0];
    st.y_kpc = vec![0.0; 3];
    st.z_kpc = vec![0.0; 3];
    st.hsml_kpc = vec![2.0; 3];
    st.lum_g.truncate(3);
    st.lum_r.truncate(3);
    st.lum_i.truncate(3);
    st.mass_msun.truncate(3);
    st.age_gyr.truncate(3);
    snap.stars = Some(st);
    let index = SpatialIndex::build(&snap);
    *state.loaded.write().unwrap() =
        Some(Arc::new(LoadedSnapshot { snapshot: snap, index, source: "test".into(), version: 1 }));
    let app = build_router(state);
    let n = 100usize;
    let (s, m) = call(&app, "POST", "/api/maps/render", json!({ "particle": "star", "field": "mass", "method": "column",
        "n_pix": n, "fov_width": 50.0, "fov_unit": "kpc", "view": "xy" })).await;
    assert_eq!(s, StatusCode::OK, "{m}");
    let pix = 50.0 / n as f64;
    let (mut tot, mut cx) = (0.0, 0.0);
    for (p, v) in m["values"].as_array().unwrap().iter().enumerate() {
        if let Some(v) = v.as_f64().filter(|v| v.is_finite()) {
            let q = 10f64.powf(v) * pix * pix;
            tot += q;
            cx += q * (((p % n) as f64 + 0.5) * pix - 25.0);
        }
    }
    assert!((tot / 3.0e6 - 1.0).abs() < 5e-3, "mass {tot}");
    assert!((cx / tot - 15.0).abs() < 0.1, "centroid x {} should be 15 kpc from the gas centre", cx / tot);
}
