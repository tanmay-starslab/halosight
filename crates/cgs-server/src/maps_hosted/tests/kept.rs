//! Saving the map of a job: written from the kept map, and only while a fresh render would be the same.
//! Maps are counted (`KeptSlot::renders`), never timed.

use super::*;

struct Server {
    state: AppState,
    app: Router,
}

impl Server {
    fn new(state: AppState) -> Self {
        Server { app: crate::build_router(state.clone()), state }
    }
    /// Make a map the way the interface does: job, wait, fetch, delete the job. Returns its id.
    async fn job(&self, body: &Value) -> String {
        let (s, j) = call_json(&self.app, "POST", "/api/maps/jobs", body.clone()).await;
        assert_eq!(s, StatusCode::ACCEPTED, "{j}");
        let id = j["id"].as_str().unwrap().to_string();
        wait_state(&self.app, &id, "done").await;
        let (s, _) = call_json(&self.app, "DELETE", &format!("/api/maps/jobs/{id}"), Value::Null).await;
        assert_eq!(s, StatusCode::OK);
        id
    }
    /// Save a map; also says how many maps were rendered for it.
    async fn save(&self, body: &Value, format: &str, job: Option<&str>) -> (Vec<u8>, u64) {
        let before = self.state.kept_map.renders.load(SeqCst);
        let mut b = with(body, json!({ "format": format }));
        if let Some(id) = job {
            b["job"] = id.into();
        }
        let (s, _, bytes) = call(&self.app, "POST", "/api/maps/export", b).await;
        assert_eq!(s, StatusCode::OK, "{}", String::from_utf8_lossy(&bytes));
        (bytes, self.state.kept_map.renders.load(SeqCst) - before)
    }
    /// All three formats: the kept map gives the files a fresh render gives.
    async fn assert_same_files(&self, body: &Value, job: &str) {
        for format in ["fits", "npy", "png"] {
            let (kept, n) = self.save(body, format, Some(job)).await;
            assert_eq!(n, 0, "{format}: saving rendered the map again");
            let (fresh, n) = self.save(body, format, None).await;
            assert_eq!(n, 1, "{format}: without the job id the map is rendered");
            if format == "png" {
                let ((a, ta), (b, tb)) = (png_parts(&kept), png_parts(&fresh));
                assert!(a == b, "the pixels differ");
                assert_eq!(ta, tb, "the settings in the PNG differ");
            } else {
                assert!(kept == fresh, "{format}: the files differ");
            }
        }
    }
}

fn with(body: &Value, extra: Value) -> Value {
    let mut b = body.clone();
    b.as_object_mut().unwrap().extend(extra.as_object().unwrap().clone());
    b
}

/// Every chunk of a PNG but its text, and the settings text without how long that one render took.
fn png_parts(png: &[u8]) -> (Vec<u8>, Value) {
    let (mut rest, mut settings, mut at) = (Vec::new(), Value::Null, 8);
    while at < png.len() {
        let len = u32::from_be_bytes(png[at..at + 4].try_into().unwrap()) as usize;
        let (kind, data) = (&png[at + 4..at + 8], &png[at + 8..at + 8 + len]);
        match data.strip_prefix(b"cgs-settings\0") {
            Some(text) if kind == b"tEXt" => settings = serde_json::from_slice(text).unwrap(),
            _ => rest.extend_from_slice(&png[at..at + 12 + len]),
        }
        at += 12 + len;
    }
    assert!(settings.is_object(), "the PNG carries its settings");
    if let Some(p) = settings.get_mut("provenance").and_then(Value::as_object_mut) {
        p.remove("elapsed_ms");
        p.remove("cache");
    }
    (rest, settings)
}

fn hosted(id: &str) -> Value {
    json!({ "source": "hosted_cells", "object_id": id, "field": "nH", "n_pix": 96, "half_extent_kpc": 60.3, "azimuth_deg": 33.3 })
}

fn local(n: usize, seed: u64) -> Arc<LoadedSnapshot> {
    let snapshot = GasSnapshot::generate_synthetic_cgm(n, seed);
    let index = SpatialIndex::build(&snapshot);
    Arc::new(LoadedSnapshot { snapshot, index, source: format!("local-{seed}"), version: 0 })
}

#[tokio::test]
async fn hosted_files_are_the_same_and_two_objects_never_mix() {
    let mock = Mock::start().await;
    mock.put("910101", bundle_bytes(4000, 910101));
    mock.put("910102", bundle_bytes(4000, 910102));
    let s = Server::new(mock.state("maps-kept-hosted"));
    let (a, b) = (hosted("910101"), hosted("910102"));
    let ja = s.job(&a).await;
    s.assert_same_files(&a, &ja).await;

    // the other object's map is never given under this job, nor after it was replaced
    let (fits_a, _) = s.save(&a, "fits", None).await;
    let (fits_b, n) = s.save(&b, "fits", Some(&ja)).await;
    assert_eq!(n, 1, "a kept map of another object was used");
    assert!(fits_a != fits_b);
    let jb = s.job(&b).await;
    s.assert_same_files(&b, &jb).await;
    let (again, n) = s.save(&a, "fits", Some(&ja)).await;
    assert_eq!(n, 1, "only the last map is kept");
    assert!(again == fits_a);

    // evicted from memory: the map goes with its cells, and a save reads them again
    evict(&s.state, &mock, "910102");
    assert!(s.state.kept_map.get(&jb).is_none(), "the map outlived its cells");
    let (after, n) = s.save(&b, "fits", Some(&jb)).await;
    assert_eq!(n, 1);
    assert!(after == fits_b);
}

#[tokio::test]
async fn any_changed_setting_renders_again() {
    let s = Server::new(AppState::new("/nonexistent-ui", crate::test_temp::unique_test_dir("maps-kept-settings")));
    s.state.set_loaded_snapshot_arc(local(3000, 1));
    let body = json!({ "field": "nH", "n_pix": 64, "half_extent_kpc": 90.5, "azimuth_deg": 0.0 });
    let id = s.job(&body).await;
    s.assert_same_files(&body, &id).await;
    for change in [
        json!({ "field": "rho" }), json!({ "method": "weighted" }), json!({ "weight": "volume" }), json!({ "view": "edge" }),
        json!({ "n_pix": 65 }), json!({ "n_pix_x": 64, "n_pix_y": 32 }), json!({ "half_extent_kpc": 90.50000000000001 }),
        json!({ "depth_kpc": 20.0 }), json!({ "inclination_deg": 1.0 }), json!({ "center_shift_kpc": [1.0, 0.0] }),
        json!({ "hsml_fac": 1.25 }), json!({ "smoothing_preset": "temet" }), json!({ "smooth_fwhm_kpc": 5.0 }),
        json!({ "deposition": "exact_cubic" }), json!({ "model": "c17-fg11" }), json!({ "demo_scale": "cgm" }),
        json!({ "projection": "mollweide" }), json!({ "source": "cube" }),
        // equal as numbers, but the header card would read -0.0
        json!({ "azimuth_deg": -0.0 }),
    ] {
        let b = with(&body, change.clone());
        let (kept, n) = s.save(&b, "fits", Some(&id)).await;
        assert_eq!(n, 1, "the kept map was used for {change}");
        assert!(kept == s.save(&b, "fits", None).await.0, "{change}");
    }
    // the choices of the file itself are not settings of the map
    for file in [json!({ "vmin": 14.0, "vmax": 20.0, "colormap": "viridis" }), json!({ "raster_width": 128, "raster_height": 128, "resample": "bilinear" })] {
        let b = with(&body, file);
        let (kept, n) = s.save(&b, "png", Some(&id)).await;
        assert_eq!(n, 0);
        assert!(kept == s.save(&b, "png", None).await.0);
    }
    // and a request the server refuses is still refused
    let (st, _) = call_json(&s.app, "POST", "/api/maps/export", with(&body, json!({ "job": id, "n_pix": 99_999 }))).await;
    assert_eq!(st, StatusCode::PAYLOAD_TOO_LARGE);
}

#[tokio::test]
async fn a_map_is_only_saved_for_the_session_that_made_it_and_the_snapshot_it_shows() {
    let s = Server::new(AppState::new("/nonexistent-ui", crate::test_temp::unique_test_dir("maps-kept-sessions")));
    let first = local(3000, 2);
    s.state.set_loaded_snapshot_arc(first.clone());
    let body = json!({ "field": "nH", "n_pix": 64, "half_extent_kpc": 90.0 });
    let mine = s.job(&body).await;
    let (fits, n) = s.save(&body, "fits", Some(&mine)).await;
    assert_eq!(n, 0);
    // another session asks for the very same map: it does not know the id, or guesses one
    for other in [None, Some(""), Some("0000000000000000")] {
        assert_eq!(s.save(&body, "fits", other).await.1, 1, "{other:?} was given the map of another session");
    }
    // another server in the same process
    let elsewhere = Server::new(AppState::new("/nonexistent-ui", crate::test_temp::unique_test_dir("maps-kept-other")));
    elsewhere.state.set_loaded_snapshot_arc(first.clone());
    assert_eq!(elsewhere.save(&body, "fits", Some(&mine)).await.1, 1);
    // the other session makes its own: each id only ever stands for its own map
    let theirs = s.job(&body).await;
    assert_eq!(s.save(&body, "fits", Some(&theirs)).await.1, 0);
    assert_eq!(s.save(&body, "fits", Some(&mine)).await.1, 1);

    // how the open file was thinned is written in the header, and can be noted after the map was made
    let stats = cgs_core::io::StreamingLoadStats { stride_factor: Some(4.0), ..Default::default() };
    s.state.note_load_sampling(&first.source, first.snapshot.len(), Some(&stats));
    let (noted, n) = s.save(&body, "fits", Some(&theirs)).await;
    assert_eq!(n, 1);
    assert!(noted != fits);
    s.state.note_load_sampling(&first.source, first.snapshot.len(), None);
    assert_eq!(s.save(&body, "fits", Some(&theirs)).await.1, 0);

    // another snapshot put in place without telling the slot: the pointer alone must tell
    let second = local(3000, 3);
    *s.state.loaded.write().unwrap() = Some(second.clone());
    let (other, n) = s.save(&body, "fits", Some(&theirs)).await;
    assert_eq!(n, 1, "the map of a closed snapshot was saved");
    assert!(other != fits);
    // opening one the usual way frees the memory at once
    s.state.set_loaded_snapshot_arc(first.clone());
    assert!(s.state.kept_map.get(&theirs).is_none());
    // a recentred snapshot is another one, and keeping a map does not get in its way
    let id = s.job(&body).await;
    let ver = s.state.loaded.read().unwrap().as_ref().unwrap().version;
    let frame = cgs_core::frame::GalaxyFrame {
        center_kpc: [5.0, 0.0, 0.0],
        vsys_kms: [0.0; 3],
        xhat: [1.0, 0.0, 0.0],
        yhat: [0.0, 1.0, 0.0],
        lhat: [0.0, 0.0, 1.0],
        inclination_deg: 0.0,
        tracer: cgs_core::frame::FrameTracer::Stars,
        n_tracer: 100,
    };
    drop(first);
    assert!(s.state.recenter_loaded_snapshot_if_version(ver, &frame).is_some());
    assert_eq!(s.save(&body, "fits", Some(&id)).await.1, 1);
}

#[tokio::test]
async fn a_cancelled_render_is_never_kept() {
    let s = Server::new(AppState::new("/nonexistent-ui", crate::test_temp::unique_test_dir("maps-kept-cancel")));
    s.state.set_loaded_snapshot_arc(local(20_000, 4));
    let shown = json!({ "field": "nH", "n_pix": 64, "half_extent_kpc": 90.0 });
    let kept = s.job(&shown).await;
    // a job task holds a clone of the state until it ends
    let idle = Arc::strong_count(&s.state.counters);
    let big = with(&shown, json!({ "n_pix": 1024 }));
    // cancel while the renderer works; a render that won the race is tried again
    let cancelled = loop {
        let before = s.state.kept_map.renders.load(SeqCst);
        let (_, j) = call_json(&s.app, "POST", "/api/maps/jobs", big.clone()).await;
        let id = j["id"].as_str().unwrap().to_string();
        while s.state.kept_map.renders.load(SeqCst) == before {
            tokio::time::sleep(Duration::from_millis(1)).await;
        }
        let (_, d) = call_json(&s.app, "DELETE", &format!("/api/maps/jobs/{id}"), Value::Null).await;
        while Arc::strong_count(&s.state.counters) > idle {
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        if d["state"] == "cancelled" {
            break id;
        }
        s.job(&shown).await;
    };
    assert!(s.state.kept_map.get(&cancelled).is_none(), "a cancelled map was kept");
    assert_eq!(s.save(&big, "fits", Some(&cancelled)).await.1, 1);
    // the map still on screen is still there, unless a lost race replaced it
    if s.state.kept_map.get(&kept).is_some() {
        s.assert_same_files(&shown, &kept).await;
    }
}

#[tokio::test]
async fn a_bricked_view_is_not_kept() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    mock.put_pack("920101", &pack_world(8000, 920101), 256);
    let s = Server::new(mock.state("maps-kept-bricked"));
    let body = json!({ "source": "hosted_cells", "object_id": "cgm-920101", "n_pix": 64, "half_extent_kpc": 30.0, "depth_kpc": 60.0 });
    let id = s.job(&body).await;
    assert!(s.state.kept_map.get(&id).is_none());
    assert_eq!(s.save(&body, "fits", Some(&id)).await.1, 1);
}
