//! A server that holds no data says so. Demo gas is answered only to a request that names the demo, and the answer
//! says it is a demo.

use axum::{
    body::Body,
    http::{header, Method, Request, StatusCode},
};
use cgs_core::{raycast::SpatialIndex, GasSnapshot, SimFormat};
use cgs_server::{build_router, AppState, LoadedSnapshot};
use http_body_util::BodyExt;
use serde_json::{json, Value};
use std::sync::Arc;
use tower::ServiceExt;

fn state(name: &str) -> AppState {
    let dir = std::env::temp_dir().join(format!("cgs-no-unasked-demo-{name}-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    AppState::new(&dir, &dir)
}

fn open(state: &AppState, snapshot: GasSnapshot, source: &str) {
    let index = SpatialIndex::build(&snapshot);
    let entry = LoadedSnapshot { snapshot, index, source: source.into(), version: 1 };
    *state.loaded.write().unwrap() = Some(Arc::new(entry));
}

async fn call(state: &AppState, method: Method, uri: &str, body: &Value) -> (StatusCode, String, Vec<u8>) {
    let resp = build_router(state.clone())
        .oneshot(
            Request::builder()
                .method(method)
                .uri(uri)
                .header(header::CONTENT_TYPE, "application/json")
                .body(if body.is_null() { Body::empty() } else { Body::from(body.to_string()) })
                .unwrap(),
        )
        .await
        .unwrap();
    let status = resp.status();
    let disposition = resp.headers().get(header::CONTENT_DISPOSITION).map_or("", |v| v.to_str().unwrap()).to_string();
    (status, disposition, resp.into_body().collect().await.unwrap().to_bytes().to_vec())
}

fn ray() -> Value {
    json!({ "origin_kpc": [30.0, 0.0, -150.0], "direction": [0.0, 0.0, 1.0], "length_kpc": 300.0 })
}

/// Every route that used to make gas, stars, spectra or maps up when it held none.
fn requests_without_data() -> Vec<(&'static str, Value, StatusCode, &'static str)> {
    let line = json!({ "x0": 4.0, "y0": 4.0, "x1": 40.0, "y1": 40.0, "width_px": 2.0 });
    let circle = json!({ "kind": "circle", "cx": 20.0, "cy": 20.0, "r": 6.0 });
    let none = StatusCode::CONFLICT;
    let closed = StatusCode::PRECONDITION_FAILED;
    let mut rows = vec![
        ("GET /api/local-viz/manifest_v2.json", Value::Null, none, "no_snapshot"),
        ("GET /api/local-viz/gas/L0/nH.u8.gz?n=16", Value::Null, none, "no_snapshot"),
        ("GET /api/history/active", Value::Null, none, "no_history"),
        ("POST /api/raycast", json!({ "ray": ray() }), closed, "no_snapshot"),
        ("POST /api/spectrum", json!({ "ray": ray() }), closed, "no_snapshot"),
        ("POST /api/export/fits-2d", json!({ "field": "nH", "axis": "z" }), closed, "no_snapshot"),
        ("POST /api/export/fits-cube", json!({ "field": "nH", "grid_n": 16 }), closed, "no_snapshot"),
        ("POST /api/maps/render", json!({ "field": "nH", "n_pix": 32 }), none, "no_snapshot"),
        ("POST /api/maps/render", json!({ "field": "nH", "n_pix": 32, "scale": "ICM" }), none, "no_snapshot"),
        ("POST /api/maps/export", json!({ "field": "nH", "n_pix": 32, "format": "fits" }), none, "no_snapshot"),
        ("POST /api/projections/map", json!({}), none, "no_snapshot"),
        ("POST /api/science/ppv/fits", json!({ "line": "Ha_6563" }), none, "no_snapshot"),
        ("POST /api/ifu/load", json!({}), none, "no_ifu_cube"),
        ("POST /api/ifu/load", json!({ "ppv": { "line": "Ha_6563" } }), none, "no_snapshot"),
        ("POST /api/regions/stats", json!({ "region": circle }), none, "no_ifu_cube"),
        ("POST /api/regions/contours", json!({}), none, "no_ifu_cube"),
        ("POST /api/regions/pv-slice", json!({ "slit": line }), closed, "no_ifu_cube"),
        ("POST /api/regions/pv-slice", json!({ "slit": line, "source_mode": "snapshot" }), none, "no_snapshot"),
        ("POST /api/analysis/radial-profiles", json!({}), none, "no_snapshot"),
        ("POST /api/analysis/galaxy-kinematics", json!({}), none, "no_snapshot"),
        ("POST /api/analysis/hih2", json!({}), none, "no_snapshot"),
        ("POST /api/analysis/morphology", json!({}), none, "no_snapshot"),
        ("POST /api/analysis/environment", json!({}), none, "no_snapshot"),
        ("POST /api/selection/evaluate", json!({}), none, "no_snapshot"),
        ("POST /api/selection/mask-volume", json!({}), none, "no_snapshot"),
        ("POST /api/selection/export", json!({}), none, "no_snapshot"),
        ("POST /api/ml/cluster", json!({ "preset": "active_snapshot" }), none, "no_snapshot"),
        ("POST /api/ml/anomalies", json!({ "preset": "active_snapshot" }), none, "no_snapshot"),
        ("POST /api/ml/export", json!({ "cluster_request": { "preset": "active_snapshot" } }), none, "no_snapshot"),
        ("POST /api/spectra/blind-find", json!({ "preset": "active_sightline" }), none, "no_snapshot"),
        ("POST /api/lya-mcrt/run-snapshot", json!({}), none, "no_snapshot"),
        ("POST /api/vo/votable", json!({ "kind": "components" }), none, "no_snapshot"),
        ("POST /api/volume/svo-manifest", json!({}), none, "no_snapshot"),
        ("POST /api/local-viz/clipmap", json!({ "field": "nH" }), none, "no_snapshot"),
        ("POST /api/import/columnar/export", json!({}), none, "no_snapshot"),
        ("POST /api/radio/synchrotron", json!({}), none, "no_snapshot"),
        ("POST /api/radio/hi21cm", json!({ "source": "active" }), none, "no_snapshot"),
        ("POST /api/nebular/sed", json!({}), none, "no_snapshot"),
        ("POST /api/mhd/analyze", json!({}), none, "no_snapshot"),
        ("POST /api/outflows/analyze", json!({}), none, "no_snapshot"),
        ("POST /api/shocks/analyze", json!({}), none, "no_snapshot"),
        ("POST /api/rps/analyze", json!({}), none, "no_snapshot"),
        ("POST /api/xray/cavities", json!({}), none, "no_snapshot"),
        ("POST /api/xray/microcalorimeter", json!({}), none, "no_snapshot"),
        ("POST /api/dm-halos/analyze", json!({ "source": "active" }), none, "no_snapshot"),
        ("POST /api/phase-space/analyze", json!({ "preset": "session_catalog" }), none, "no_catalog"),
        ("POST /api/lensing/analyze", json!({ "preset": "active" }), none, "no_snapshot"),
        ("POST /api/dust-pol/analyze", json!({ "preset": "active_snapshot" }), none, "no_snapshot"),
        ("POST /api/agn/scaling", json!({ "use_active_snapshot": true }), none, "no_snapshot"),
        ("POST /api/xrism/spectrum", json!({ "preset": "active_snapshot" }), none, "no_snapshot"),
        ("POST /api/chem/metal-budget", json!({ "source": "active" }), none, "no_snapshot"),
        ("POST /api/cr/transport", json!({ "preset": "active" }), none, "no_snapshot"),
        ("POST /api/sps/mock-image", json!({ "preset": "active_snapshot" }), none, "no_snapshot"),
        ("POST /api/igm/lya-p1d", json!({ "source": "active" }), none, "no_snapshot"),
    ];
    // an id is not a request for the demo (the FITS exports get the published cells of an id: see maps_hosted/tests.rs)
    for uri in [
        "POST /api/raycast",
        "POST /api/spectrum",
        "POST /api/volume/svo-manifest",
        "POST /api/vo/votable",
        "POST /api/lya-mcrt/run-snapshot",
        "POST /api/selection/evaluate",
    ] {
        let body = json!({ "object_id": "cgm-488530", "ray": ray(), "field": "nH", "axis": "z" });
        rows.push((uri, body, StatusCode::NOT_FOUND, "no_object_cells"));
    }
    let named = json!({ "halo_meta": { "name": "TNG50 488530", "scale": "CGM", "m200c": 1.2e12 } });
    rows.push(("POST /api/analysis/radial-profiles", named, StatusCode::NOT_FOUND, "no_object_cells"));
    rows.push(("GET /api/local-viz/manifest_v2.json?object_id=cgm-488530", Value::Null, StatusCode::NOT_FOUND, "no_object_cells"));
    rows
}

#[tokio::test]
async fn a_server_without_data_says_so_on_every_route() {
    let state = state("empty");
    let mut wrong = Vec::new();
    for (route, body, status, code) in requests_without_data() {
        let (method, uri) = route.split_once(' ').unwrap();
        let (got, _, bytes) = call(&state, method.parse().unwrap(), uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let keys = j.as_object().map_or(0, |o| o.len());
        // the code, and a sentence with the next step, and nothing else
        let words = j["error"].as_str().is_some_and(|e| e.contains(" first, or "));
        if got != status || j["code"] != code || !words || keys != 2 {
            wrong.push(format!("{route} {body}: {got} {}", String::from_utf8_lossy(&bytes[..bytes.len().min(160)])));
        }
    }
    assert!(wrong.is_empty(), "{} answers:\n{}", wrong.len(), wrong.join("\n"));
    assert!(state.loaded.read().unwrap().is_none(), "nor is a demo left behind as the opened snapshot");
}

#[tokio::test]
async fn a_demo_asked_for_by_name_is_answered_as_a_demo() {
    let state = state("named");
    let body = json!({ "object_id": "demo-cgm", "ray": ray() });
    let (status, _, bytes) = call(&state, Method::POST, "/api/spectrum", &body).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!((status, &j["synthetic"], &j["snapshot_source"]), (StatusCode::OK, &json!(true), &json!("demo-cgm")), "{j}");
    assert_eq!(j["data_provenance"], "procedural_stand_in");

    let (status, name, _) =
        call(&state, Method::POST, "/api/maps/export", &json!({ "field": "nH", "n_pix": 32, "format": "fits", "demo_scale": "cgm" })).await;
    assert_eq!(status, StatusCode::OK);
    assert!(name.contains("demo"), "{name}");
}

/// The demo opened as the snapshot flows into every file; each name says so, and the file of real cells does not.
#[tokio::test]
async fn files_made_from_an_opened_demo_are_named_demo() {
    let files = [
        ("/api/export/fits-2d", json!({ "field": "nH", "axis": "z", "nx": 32, "ny": 32 })),
        ("/api/export/fits-cube", json!({ "field": "nH", "grid_n": 16 })),
        ("/api/science/ppv/fits", json!({ "line": "Ha_6563", "n_pix": 16, "n_chan": 16 })),
        ("/api/selection/export", json!({ "format": "csv" })),
        ("/api/survey/absorber-catalog?format=csv", json!({ "num_rays": 8 })),
        ("/api/vo/votable", json!({ "kind": "radial_profiles" })),
        ("/api/maps/export", json!({ "field": "nH", "n_pix": 32, "format": "npy" })),
        ("/api/maps/fits", json!({ "field": "nH", "n_pix": 32 })),
        ("/api/projections/fits", json!({ "map": "xray_sb", "size": 32 })),
        ("/api/radio/fits", json!({ "source": "active" })),
        ("/api/nebular/fits", json!({ "source": "active" })),
        ("/api/import/columnar/export", json!({ "max_rows": 32, "dataset_name": "my table" })),
    ];
    for real in [false, true] {
        let state = state(if real { "real-files" } else { "demo-files" });
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
        if real {
            snap.meta.format = SimFormat::ArepoTng;
            snap.meta.name = "cutout_7".into();
        }
        open(&state, snap, if real { "cutout_7.hdf5" } else { "demo-cgm" });
        for (uri, body) in &files {
            let (status, name, bytes) = call(&state, Method::POST, uri, body).await;
            assert_eq!(status, StatusCode::OK, "{uri}: {}", String::from_utf8_lossy(&bytes[..bytes.len().min(200)]));
            assert_eq!(name.to_lowercase().contains("demo"), !real, "{uri} is named {name}");
            let text = String::from_utf8_lossy(&bytes).to_lowercase();
            // npy holds numbers only
            if !real && !name.contains(".npy") {
                assert!(text.contains("demo") || text.contains("synthetic"), "{uri}: nothing in the file says demo");
            }
        }
    }
}

/// The labs draw a stand-in galaxy or black hole where a real snapshot has none. That is an error, not a result.
#[tokio::test]
async fn a_snapshot_without_stars_gets_no_made_up_stars() {
    let state = state("no-stars");
    let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
    snap.meta.format = SimFormat::ArepoTng;
    let stars = snap.stars.take();
    snap.black_holes = None;
    open(&state, snap.clone(), "gas_only.hdf5");
    for (uri, body) in [
        ("/api/analysis/galaxy-kinematics", json!({})),
        ("/api/analysis/morphology", json!({})),
        ("/api/rps/analyze", json!({})),
        ("/api/dm-halos/analyze", json!({ "source": "active" })),
        ("/api/sps/mock-image", json!({ "preset": "active_snapshot" })),
        ("/api/sps/export", json!({ "params": { "preset": "active_snapshot" } })),
        ("/api/agn/scaling", json!({ "use_active_snapshot": true })),
        ("/api/chem/metal-budget", json!({ "source": "active" })),
        ("/api/nebular/sed", json!({})),
        ("/api/outflows/analyze", json!({})),
    ] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_stars")), "{uri}");
    }
    for uri in ["/api/volume?field=stars&resolution=16", "/api/local-viz/stars/S0/gri.rgba.gz?n=16"] {
        let (status, _, bytes) = call(&state, Method::GET, uri, &Value::Null).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_stars")), "{uri}");
    }
    // the 3D view reads the manifest to offer its star layer
    let (_, _, bytes) = call(&state, Method::GET, "/api/local-viz/manifest_v2.json", &Value::Null).await;
    let layer = serde_json::from_slice::<Value>(&bytes).unwrap()["stars"].clone();
    assert_eq!((&layer["levels"], &layer["cubes"]), (&json!([]), &json!({})), "the shape the viewer reads as no stars");
    // stars without ages carry no starlight model and no metal budget
    snap.stars = stars.clone();
    snap.stars.as_mut().unwrap().age_gyr.clear();
    open(&state, snap.clone(), "no_ages.hdf5");
    for (uri, body) in [("/api/nebular/sed", json!({})), ("/api/chem/metal-budget", json!({ "source": "active" }))] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_star_ages")), "{uri}");
    }
    snap.stars = stars;
    open(&state, snap, "no_holes.hdf5");
    let (status, _, bytes) = call(&state, Method::POST, "/api/agn/scaling", &json!({ "use_active_snapshot": true })).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_black_holes")));
}

/// Many simulations store no magnetic field, and a gas file may hold no star formation rates.
#[tokio::test]
async fn a_snapshot_without_a_field_or_star_formation_gets_neither() {
    let state = state("no-field");
    let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
    snap.meta.format = SimFormat::ArepoTng;
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    snap.temp_k.iter_mut().for_each(|t| *t = t.min(4.0e6)); // 0.34 keV, below what the X-ray lab models
    (snap.bx_ug, snap.by_ug, snap.bz_ug) = (Vec::new(), Vec::new(), Vec::new());
    open(&state, snap, "hydro_only.hdf5");
    for (uri, body, code) in [
        ("/api/mhd/analyze", json!({}), "no_bfield"),
        ("/api/mhd/lic-slice", json!({}), "no_bfield"),
        ("/api/mhd/rm-synthesis", json!({}), "no_bfield"),
        ("/api/dust-pol/analyze", json!({ "preset": "active_snapshot" }), "no_bfield"),
        ("/api/dust-pol/export", json!({ "params": { "preset": "active_snapshot" } }), "no_bfield"),
        ("/api/radio/synchrotron", json!({}), "no_bfield"),
        ("/api/radio/fits", json!({}), "no_bfield"),
        ("/api/xrism/spectrum", json!({ "preset": "active_snapshot" }), "no_hot_gas"),
        ("/api/xrism/sz-hydrostatic", json!({ "preset": "active_snapshot" }), "no_hot_gas"),
        ("/api/cr/transport", json!({ "preset": "active", "sfr_msun_yr": 2.0 }), "no_bfield"),
        ("/api/cr/transport", json!({ "preset": "active", "b0_ug": 1.0 }), "no_sfr"),
        ("/api/cr/export", json!({ "format": "csv", "request": { "preset": "active" } }), "no_bfield"),
        ("/api/export/fits-2d", json!({ "field": "Bmag", "axis": "z", "nx": 32, "ny": 32 }), "no_bfield"),
        ("/api/export/fits-cube", json!({ "field": "PlasmaBeta", "grid_n": 16 }), "no_bfield"),
        ("/api/volume/svo-manifest", json!({ "field": "Bmag" }), "no_bfield"),
        ("/api/maps/render", json!({ "field": "T", "weight": "Bmag", "n_pix": 32, "method": "weighted" }), "no_bfield"),
        ("/api/outflows/loading", json!({}), "no_sfr"),
        ("/api/outflows/loading", json!({ "sfr_override_msun_yr": 0.0 }), "no_sfr"),
        ("/api/outflows/analyze", json!({ "m_star_override_msun": 1.0e10 }), "no_sfr"),
    ] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!(code)), "{uri} {body}");
    }
    for uri in ["/api/volume?field=Bmag&resolution=16", "/api/local-viz/gas/L0/PlasmaBeta.u8.gz?n=16"] {
        let (status, _, bytes) = call(&state, Method::GET, uri, &Value::Null).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_bfield")), "{uri}");
    }
    let (status, _, _) = call(&state, Method::POST, "/api/maps/render", &json!({ "field": "Bmag", "n_pix": 32, "method": "weighted" })).await;
    assert_eq!(status, StatusCode::UNPROCESSABLE_ENTITY, "a map of a field that is not there");
    let (_, _, bytes) = call(&state, Method::GET, "/api/local-viz/manifest_v2.json", &Value::Null).await;
    let fields = serde_json::from_slice::<Value>(&bytes).unwrap()["gas"]["fields"].clone();
    assert!(fields.get("nH").is_some() && fields.get("Bmag").is_none(), "the 3D view is not offered it either");
    // recorded zeros are a galaxy that forms no stars; no record at all is nothing to draw lines from
    let quenched = call(&state, Method::POST, "/api/nebular/bpt", &json!({})).await;
    assert_eq!(quenched.0, StatusCode::OK);
    let mut unrecorded = state.loaded.read().unwrap().as_ref().unwrap().snapshot.clone();
    unrecorded.sfr_msun_yr = Vec::new();
    let other = self::state("no-sfr-record");
    open(&other, unrecorded, "no_record.hdf5");
    let (status, _, bytes) = call(&other, Method::POST, "/api/nebular/bpt", &json!({})).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
    assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_sfr")));
    // the potential and the spectrum need no rate
    for uri in ["/api/outflows/bernoulli", "/api/outflows/down-the-barrel"] {
        assert_eq!(call(&state, Method::POST, uri, &json!({})).await.0, StatusCode::OK, "{uri}");
    }
    let own = json!({ "sfr_override_msun_yr": 2.0 });
    assert_eq!(call(&state, Method::POST, "/api/outflows/analyze", &own).await.0, StatusCode::OK);
    // the caller's own field and rate are not made up
    let given = json!({ "preset": "active", "b0_ug": 1.0, "sfr_msun_yr": 2.0 });
    assert_eq!(call(&state, Method::POST, "/api/cr/transport", &given).await.0, StatusCode::OK);
    let (status, _, bytes) = call(&state, Method::POST, "/api/frb/halo-profile", &json!({})).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    let bin = &j["snapshot_curve"]["bins"][0];
    assert_eq!((status, &bin["rm_abs_rad_m2"]), (StatusCode::OK, &Value::Null), "{bin}");
    assert!(bin["dm_pc_cm3"].as_f64().is_some_and(|v| v > 0.0));
    let (status, _, bytes) = call(&state, Method::POST, "/api/analysis/environment", &json!({})).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!((status, &j["disperse"]), (StatusCode::OK, &Value::Null), "no catalogue, no distances");
}

/// The X-ray maps need 128 cells; below that they would be drawn from the preset cluster.
#[tokio::test]
async fn a_handful_of_hot_cells_is_no_cluster() {
    for (n, want) in [(200, StatusCode::OK), (100, StatusCode::UNPROCESSABLE_ENTITY)] {
        let state = state(&format!("hot-{n}"));
        let mut snap = GasSnapshot::load_preset("demo-icm", Some(n)).unwrap();
        snap.meta.format = SimFormat::ArepoTng;
        snap.temp_k = vec![5.0e7; snap.len()];
        // all inside the core
        for v in [&mut snap.x_kpc, &mut snap.y_kpc, &mut snap.z_kpc] {
            v.iter_mut().for_each(|x| *x *= 0.01);
        }
        open(&state, snap, "hot.hdf5");
        let got = call(&state, Method::POST, "/api/xrism/spectrum", &json!({ "preset": "active_snapshot" })).await.0;
        assert_eq!(got, want, "{n} cells");
    }
}

/// A misspelt name is an error, not the default model.
#[tokio::test]
async fn an_unknown_model_name_is_an_error() {
    let state = state("wrong-name");
    for (uri, body) in [
        ("/api/lensing/analyze", json!({ "preset": "zzz" })),
        ("/api/cr/transport", json!({ "preset": "zzz" })),
        ("/api/spectra/blind-find", json!({ "preset": "zzz" })),
        ("/api/analysis/morphology", json!({ "preset": "zzz" })),
        ("/api/analysis/environment", json!({ "preset": "zzz" })),
    ] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        assert_eq!(status, StatusCode::BAD_REQUEST, "{uri} {}", String::from_utf8_lossy(&bytes[..bytes.len().min(120)]));
    }
}

/// A FITS cube is opened as cells whose density and temperature stand for brightness. It is drawn, never computed with.
#[tokio::test]
async fn a_fits_cube_is_not_read_as_gas() {
    let state = state("fits-cube");
    let mut snap = GasSnapshot::load_preset("demo-cgm", Some(500)).unwrap();
    snap.meta.format = SimFormat::FitsCube;
    open(&state, snap, "m61_co21.fits");
    for (uri, body) in [
        ("/api/raycast", json!({ "ray": ray() })),
        ("/api/spectrum", json!({ "ray": ray() })),
        ("/api/export/fits-2d", json!({ "field": "nH", "axis": "z" })),
        ("/api/maps/render", json!({ "field": "nH", "n_pix": 32 })),
        ("/api/projections/map", json!({})),
        ("/api/analysis/radial-profiles", json!({})),
        ("/api/analysis/hih2", json!({})),
        ("/api/selection/evaluate", json!({})),
        ("/api/import/columnar/export", json!({})),
    ] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("not_gas")), "{uri} {j}");
    }
    let (status, _, _) = call(&state, Method::GET, "/api/volume?field=nH&resolution=16", &Value::Null).await;
    assert_eq!(status, StatusCode::OK, "it is still drawn");
}

#[tokio::test]
async fn a_missing_file_is_named_in_plain_words() {
    let state = state("missing-file");
    let path = std::env::temp_dir().join("cgs-no-such-folder").join("gone.hdf5");
    let body = json!({ "path": path.to_str().unwrap() });
    for uri in ["/api/simulation/open", "/api/snapshot/open", "/api/simulation/inspect"] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        let e = j["error"].as_str().unwrap_or_default();
        assert!(status.is_client_error(), "{uri} {status}");
        assert!(e.contains("'gone.hdf5' was not found") && !e.contains("os error") && !e.contains("no-such-folder"), "{uri}: {e}");
    }
}

const SFR_ESTIMATE: &str = "Star formation rate estimated from gas density";

/// Rates made from dense, cool gas are a model of the user's own gas: they are answered, and named as an estimate in
/// the reply, the header, the text and the name of every file. Rates the file records are left as they were.
#[tokio::test]
async fn an_estimated_star_formation_rate_is_named_everywhere() {
    let map = |field: &str, weight: &str| json!({ "field": field, "weight": weight, "n_pix": 32 });
    let export = |format: &str| json!({ "field": "SFR", "n_pix": 32, "format": format, "vmin": -8.0, "vmax": 0.0 });
    let posts = [
        ("/api/maps/render", map("SFR", "mass")),
        ("/api/maps/render", json!({ "field": "T", "weight": "SFR", "n_pix": 32, "method": "weighted" })),
        ("/api/maps/panel-grid", json!({ "panels": ["nH", "SFR"], "resolution": 32 })),
        ("/api/maps/fits", map("SFR", "mass")),
        ("/api/maps/export", export("fits")),
        ("/api/maps/export", export("png")),
        ("/api/maps/export", export("npy")),
        ("/api/export/fits-2d", json!({ "field": "SFR", "axis": "z", "nx": 32, "ny": 32 })),
        ("/api/export/fits-cube", json!({ "field": "SFR", "grid_n": 16 })),
        ("/api/volume", json!({ "field": "SFR", "resolution": 16, "encoding": "json" })),
        ("/api/volume/multilevel", json!({ "field": "SFR", "resolution": 16, "encoding": "json" })),
        ("/api/volume/compare", json!({ "field_a": "nH", "field_b": "SFR", "resolution": 16 })),
        ("/api/volume/svo-manifest", json!({ "field": "SFR", "max_depth": 2 })),
        ("/api/volume/svo-bricks", json!({ "field": "SFR", "max_depth": 2 })),
        ("/api/volume/svo-zoom-plan", json!({ "field": "SFR", "max_depth": 2 })),
        ("/api/local-viz/clipmap", json!({ "field": "SFR", "dim": 16, "half_size_kpc": 20.0 })),
        ("/api/local-viz/superres", json!({ "field": "SFR", "width": 16, "height": 16, "eye_kpc": [0.0, 0.0, 200.0], "target_kpc": [0.0, 0.0, 0.0] })),
        ("/api/analysis/hih2", json!({ "model": "K13" })),
    ];
    let cubes = ["/api/volume?field=SFR&resolution=16&encoding=u8", "/api/local-viz/gas/L0/SFR.u8.gz?n=16"];
    for (record, estimated) in [("none", true), ("rates", false), ("zeros", false)] {
        let state = state(&format!("sfr-{record}"));
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
        snap.meta.format = SimFormat::ArepoTng;
        snap.meta.name = "cutout_7".into();
        match record {
            "none" => snap.sfr_msun_yr.clear(),
            "zeros" => snap.sfr_msun_yr.fill(0.0),
            _ => {}
        }
        open(&state, snap, "cutout_7.hdf5");
        for (uri, body) in &posts {
            let (status, name, bytes) = call(&state, Method::POST, uri, body).await;
            let text = String::from_utf8_lossy(&bytes);
            assert_eq!(status, StatusCode::OK, "{record} {uri}: {}", &text[..text.len().min(200)]);
            if !name.contains(".npy") {
                assert_eq!(text.contains(SFR_ESTIMATE), estimated, "{record} {uri} {body}");
            }
            if !name.is_empty() {
                assert_eq!(name.contains("SFR_estimated_from_gas_density"), estimated, "{record} {uri} is named {name}");
            }
            if let Some(j) = serde_json::from_slice::<Value>(&bytes).ok().filter(|_| !uri.ends_with("panel-grid")) {
                assert_eq!(j["sfr_estimate"], if estimated { json!(SFR_ESTIMATE) } else { Value::Null }, "{record} {uri}");
            }
            if uri.ends_with("hih2") {
                assert_eq!(j_str(&bytes, "csv").contains(SFR_ESTIMATE), estimated, "{record}");
            }
        }
        for uri in cubes {
            let resp = build_router(state.clone()).oneshot(Request::get(uri).body(Body::empty()).unwrap()).await.unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri}");
            let note = resp.headers().get("x-cgs-sfr-estimate").map(|v| v.to_str().unwrap());
            assert_eq!(note, estimated.then_some(SFR_ESTIMATE), "{record} {uri}");
        }
        let (_, _, bytes) = call(&state, Method::GET, "/api/local-viz/manifest_v2.json", &Value::Null).await;
        let field = serde_json::from_slice::<Value>(&bytes).unwrap()["gas"]["fields"]["SFR"].clone();
        assert_eq!(field["label"], if estimated { SFR_ESTIMATE } else { "SFR" }, "{record}: the legend of the 3D view");
        // nothing else is called an estimate
        let (_, _, bytes) = call(&state, Method::POST, "/api/maps/render", &map("nH", "mass")).await;
        assert!(!String::from_utf8_lossy(&bytes).contains(SFR_ESTIMATE));
    }
}

fn j_str(bytes: &[u8], key: &str) -> String {
    serde_json::from_slice::<Value>(bytes).unwrap()[key].as_str().unwrap_or_default().to_string()
}

/// The reader gives stars without formation times 5 Gyr, so that their masses and motions can be used. A spectrum or
/// a metal budget must not be made from that age.
#[tokio::test]
async fn stars_of_an_hdf5_file_without_ages_have_no_spectrum_and_no_metal_budget() {
    let root = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
    let file = std::env::temp_dir().join(format!("cgs-star-ages-{}.hdf5", std::process::id()));
    let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
    let run = |args: &[&std::ffi::OsStr]| std::process::Command::new(&python).args(args).output();
    let written = run(&[root.join("scripts/tests/hdf5_fixture.py").as_os_str(), file.as_os_str(), "tng".as_ref(), "2000".as_ref()]);
    if !written.as_ref().is_ok_and(|o| o.status.success()) {
        assert!(std::env::var_os("CGS_REQUIRE_H5").is_none(), "no fixture: {written:?}");
        eprintln!("skipping (needs python3 + h5py): {written:?}");
        return;
    }
    for ages in [true, false] {
        if !ages {
            let drop = "import h5py, sys; f = h5py.File(sys.argv[1], 'a'); del f['PartType4/GFM_StellarFormationTime']";
            assert!(run(&["-c".as_ref(), drop.as_ref(), file.as_os_str()]).unwrap().status.success());
        }
        let (mut snap, _) = cgs_core::load_hdf5_subvolume(&file, &cgs_core::SubvolumeFilter::default()).unwrap();
        assert_eq!(snap.star_ages_assumed(), !ages);
        // the fixture has no rates, which the nebular lab refuses first
        snap.sfr_msun_yr = vec![0.1; snap.len()];
        // a saved snapshot remembers it
        let saved = GasSnapshot::from_cgs1_bytes(&snap.to_cgs1_bytes().unwrap(), "saved".into()).unwrap();
        for (snap, kind) in [(snap, "opened"), (saved, "saved")] {
            let state = state(&format!("ages-{ages}-{kind}"));
            open(&state, snap, "cutout.hdf5");
            for (uri, body) in [
                ("/api/nebular/sed", json!({})),
                ("/api/nebular-sed/analyze", json!({ "size": 32 })),
                ("/api/chem/metal-budget", json!({ "source": "active" })),
                ("/api/chem/evolve", json!({ "source": "active" })),
            ] {
                let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
                let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
                if ages {
                    assert_eq!(status, StatusCode::OK, "{kind} {uri}: {}", j["error"]);
                } else {
                    assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_star_ages")), "{kind} {uri}");
                    assert!(j["error"].as_str().unwrap().contains("ages of its stars"), "{j}");
                }
            }
            star_ages_are_named(&state, !ages, &format!("{kind}, ages {ages}")).await;
            // what needs no ages still works
            for (uri, body) in [
                ("/api/nebular/bpt", json!({ "size": 32 })),
                ("/api/analysis/galaxy-kinematics", json!({})),
                ("/api/dm-halos/analyze", json!({ "source": "active" })),
                ("/api/maps/render", json!({ "particle": "star", "field": "mass", "n_pix": 32 })),
            ] {
                let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
                assert_eq!(status, StatusCode::OK, "{kind} {uri}: {}", String::from_utf8_lossy(&bytes[..bytes.len().min(200)]));
            }
        }
    }
    std::fs::remove_file(&file).ok();
}

const STAR_AGES_NOTE: &str = "Star ages not recorded, 5 billion years assumed";

/// The star age map is refused, and the models made from the assumed age name it, in the open snapshot of `state`.
async fn star_ages_are_named(state: &AppState, assumed: bool, what: &str) {
    let map = json!({ "particle": "star", "field": "age", "method": "weighted", "n_pix": 32 });
    let export = |format: &str| {
        let mut body = map.clone();
        body["format"] = format.into();
        body
    };
    for (uri, body, ok) in [
        ("/api/maps/render", map.clone(), StatusCode::OK),
        ("/api/maps/fits", map.clone(), StatusCode::OK),
        ("/api/maps/export", export("png"), StatusCode::OK),
        ("/api/maps/export", export("fits"), StatusCode::OK),
        ("/api/maps/export", export("npy"), StatusCode::OK),
        ("/api/maps/jobs", map.clone(), StatusCode::ACCEPTED),
    ] {
        let (status, _, bytes) = call(state, Method::POST, uri, &body).await;
        if assumed {
            let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
            assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_star_ages")), "{what} {uri} {body}");
        } else {
            assert_eq!(status, ok, "{what} {uri} {body}");
        }
    }

    let sps = json!({ "preset": "active_snapshot", "image_size": 32 });
    let (status, _, bytes) = call(state, Method::POST, "/api/sps/mock-image", &sps).await;
    assert_eq!(status, StatusCode::OK, "{what}: {}", String::from_utf8_lossy(&bytes));
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    let note = if assumed { json!(STAR_AGES_NOTE) } else { Value::Null };
    assert_eq!(j["star_ages_note"], note, "{what}");
    assert_eq!(j.get("star_ages_note").is_some(), assumed, "{what}: the reply of a file with ages has no new key");
    for part in std::iter::once(&j).chain(j["radial_bins"].as_array().unwrap()) {
        for key in ["mass_weighted_age_gyr", "light_weighted_age_gyr"] {
            assert_eq!(part.get(key).and_then(Value::as_f64).is_some(), !assumed, "{what} {key}");
            assert_eq!(part.get(key).is_some(), !assumed, "{what} {key}");
        }
    }
    for format in ["csv", "latex"] {
        let (_, _, bytes) = call(state, Method::POST, "/api/sps/export", &json!({ "format": format, "params": sps })).await;
        let text = j_str(&bytes, "content");
        assert_eq!(text.contains(STAR_AGES_NOTE), assumed, "{what} {format}");
        if format == "csv" {
            assert_eq!(text.starts_with(&format!("# {STAR_AGES_NOTE}\nr_kpc,")), assumed, "{what}");
            let row = text.lines().last().unwrap().split(',').collect::<Vec<_>>();
            assert_eq!((row.len(), row[2].is_empty(), row[3].is_empty()), (12, assumed, assumed), "{what} {row:?}");
        } else {
            assert_eq!(text.matches("\\nodata").count() > 1, assumed, "{what}: age cells of the table");
            assert!(!text.contains("NaN"), "{what}");
        }
    }

    let (status, _, bytes) = call(state, Method::POST, "/api/analysis/morphology", &json!({})).await;
    assert_eq!(status, StatusCode::OK, "{what}");
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!(j["photometry"].get("star_ages_note"), assumed.then_some(&note), "{what}");
}

/// The same without a file, so that it runs where h5py is missing.
#[tokio::test]
async fn an_assumed_star_age_is_refused_as_a_map_and_named_in_models() {
    let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3000)).unwrap();
    snap.meta.format = SimFormat::ArepoTng;
    let n = snap.stars.as_ref().unwrap().len();
    for assumed in [false, true] {
        if assumed {
            snap.stars.as_mut().unwrap().age_gyr = vec![5.0; n];
            snap.meta.sanitized_counts.insert("stars.age_gyr".into(), n);
        }
        let state = state(&format!("star-ages-{assumed}"));
        open(&state, snap.clone(), "cutout.hdf5");
        star_ages_are_named(&state, assumed, "in memory").await;
    }
    // a CGS1 file without the star velocity, mass and age columns
    let mut old = snap.clone();
    old.meta.sanitized_counts.clear();
    let s = old.stars.as_mut().unwrap();
    for column in [&mut s.vx_kms, &mut s.vy_kms, &mut s.vz_kms, &mut s.mass_msun, &mut s.age_gyr, &mut s.metallicity_zsun] {
        column.clear();
    }
    let state = state("star-ages-no-column");
    open(&state, old, "cutout.cgs1");
    let sps = json!({ "preset": "active_snapshot", "image_size": 32 });
    for (uri, body) in [
        ("/api/maps/render", json!({ "particle": "star", "field": "age", "method": "weighted", "n_pix": 32 })),
        ("/api/sps/mock-image", sps.clone()),
        ("/api/sps/export", json!({ "format": "csv", "params": sps })),
    ] {
        let (status, _, bytes) = call(&state, Method::POST, uri, &body).await;
        let j: Value = serde_json::from_slice(&bytes).unwrap_or(Value::Null);
        assert_eq!((status, &j["code"]), (StatusCode::UNPROCESSABLE_ENTITY, &json!("no_star_ages")), "{uri}");
    }
    let (status, _, bytes) = call(&state, Method::POST, "/api/analysis/morphology", &json!({})).await;
    let j: Value = serde_json::from_slice(&bytes).unwrap();
    assert_eq!((status, &j["photometry"]["star_ages_note"]), (StatusCode::OK, &json!(STAR_AGES_NOTE)));

    // a model asked for by name does not use the stars of the file
    let model = cgs_core::mock_sps::MockSpsRequest { image_size: 32, ..Default::default() };
    let r = cgs_core::mock_sps::synthesize_mock_sps(&model, Some(&snap));
    assert!(!r.used_active_snapshot && r.star_ages_note.is_none() && r.mass_weighted_age_gyr.is_finite());
}
