//! Maps from hosted cells, against a mock bundle host on loopback (no network).

use super::*;
use crate::maps_api::{render_inner, Outcome, RenderMode};
use axum::{
    body::Body,
    extract::State as AxState,
    http::{Method, Request, Uri},
    routing::any,
    Router,
};
use cgs_core::maps::{
    plan_map_memory_px, render_field_map_opts, tilt_camera, MapField, MapMethod, MapOpts, MapRequest, MapWeight,
};
use cgs_core::sph_deposit::Deposition;
use http_body_util::BodyExt;
use std::sync::atomic::AtomicUsize;
use std::time::Instant;
use tower::ServiceExt;

const SHARD: &str = "test-shard";
/// The `ETag` Hugging Face stored beside TNG50 488530 (its `x-xet-hash`; the file's SHA-256 is `8b92...cd1`).
const XET_KEY: &str = "0136baf9d74d1c10240a72a3361f2390ceb71bc49ef1b5bc6e25af532084c989";

/// Cells with a 50 kpc kernel support: any exact deposition at a few hundred pixels is far over the work budget.
// Every cell covers the whole map: at 4096 px the Exact estimate (1e12 pixel-cell evaluations) is far over
// the time budget on any machine, so the refusal path is exercised (the budget is time, not a fixed count).
fn wide_kernel_bundle(seed: u64) -> Vec<u8> {
    let mut snap = GasSnapshot::generate_synthetic_cgm(60_000, seed);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.box_size_kpc = 800.0;
    snap.meta.periodic = false;
    snap.hsml_kpc = vec![50.0; snap.len()];
    snap.to_cgs1_bytes().unwrap()
}

fn bundle_bytes(n: usize, seed: u64) -> Vec<u8> {
    let mut snap = GasSnapshot::generate_synthetic_cgm(n, seed);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.name = format!("tng50_sub{seed}_optionb");
    snap.meta.box_size_kpc = 800.0;
    snap.meta.rvir_kpc = 200.0;
    snap.meta.redshift = 0.0;
    snap.meta.periodic = false;
    snap.to_cgs1_bytes().expect("serialize fixture")
}

#[derive(Clone, Copy, PartialEq, Debug)]
enum Mode {
    Ok,
    Truncated,
    /// The download's `ETag` is 64 hex digits that are not the SHA-256 of the bytes; HEAD is silent.
    HexEtag,
    /// Hugging Face with Xet storage: HEAD publishes the SHA-256 (`x-linked-etag`), the download's
    /// `ETag` is the storage key, 64 hex digits of something else.
    Xet,
    /// HEAD publishes a SHA-256 that the bytes do not have (the Hugging Face way).
    BadLinkedEtag,
    /// HEAD publishes the right SHA-256.
    GoodLinkedEtag,
    Status(u16),
    /// HEAD reports 600 MiB.
    Huge,
    /// Wait this many ms before sending the body.
    Slow(u64),
    /// Stream in `chunks` equal slices, sleeping `gap_ms` before each chunk.
    Trickle { chunks: usize, gap_ms: u64 },
    /// Send nothing until `Mock::release`.
    Held,
    /// Send the first half of the bytes, then nothing until `Mock::release`.
    HeldAtHalf,
}

type Files = Arc<Mutex<HashMap<String, Arc<Vec<u8>>>>>;

/// What the mock saw of `Range` requests.
#[derive(Default)]
struct RangeLog {
    bytes: AtomicUsize,
    reqs: AtomicUsize,
    /// false: answer a range request with the whole file and 200 (a host that ignores `Range`)
    ignore: std::sync::atomic::AtomicBool,
    /// true once the held modes may send
    released: tokio::sync::watch::Sender<bool>,
}

type PathModes = Arc<Mutex<HashMap<String, Mode>>>;

struct Mock {
    prefix: String,
    gets: Arc<AtomicUsize>,
    mode: Arc<Mutex<Mode>>,
    path_modes: PathModes,
    files: Files,
    ranges: Arc<RangeLog>,
}

impl Mock {
    async fn start() -> Mock {
        let gets = Arc::new(AtomicUsize::new(0));
        let mode = Arc::new(Mutex::new(Mode::Ok));
        let path_modes: PathModes = Arc::default();
        let files: Files = Arc::default();
        let ranges: Arc<RangeLog> = Arc::default();
        #[derive(Clone)]
        struct S(Arc<AtomicUsize>, Arc<Mutex<Mode>>, PathModes, Files, Arc<RangeLog>);
        async fn serve(AxState(s): AxState<S>, method: Method, uri: Uri, headers: axum::http::HeaderMap) -> axum::response::Response {
            use axum::response::IntoResponse;
            let path = uri.path().to_string();
            let Some(bytes) = s.3.lock().unwrap().get(&path).cloned() else {
                return StatusCode::NOT_FOUND.into_response();
            };
            let mode = s.2.lock().unwrap().get(&path).copied().unwrap_or_else(|| *s.1.lock().unwrap());
            if let Mode::Status(c) = mode {
                return StatusCode::from_u16(c).unwrap().into_response();
            }
            if method == Method::HEAD {
                let size = if mode == Mode::Huge { 600 * (1u64 << 20) } else { bytes.len() as u64 };
                let sha = match mode {
                    Mode::BadLinkedEtag => Some("cd".repeat(32)),
                    Mode::GoodLinkedEtag | Mode::Xet => Some(cgs_core::derived_cache::sha256_hex(&bytes)),
                    _ => None,
                };
                let mut r = ([("x-linked-size", size.to_string())], StatusCode::OK).into_response();
                if let Some(h) = sha {
                    r.headers_mut().insert("x-linked-etag", format!("\"{h}\"").parse().unwrap());
                }
                return r;
            }
            s.0.fetch_add(1, SeqCst);
            if let Some(r) = headers.get("range").and_then(|v| v.to_str().ok()) {
                if !s.4.ignore.load(SeqCst) {
                    let (a, e) = r.trim_start_matches("bytes=").split_once('-').unwrap();
                    let a: usize = a.parse().unwrap();
                    let e: usize = if e.is_empty() { bytes.len() - 1 } else { e.parse().unwrap() };
                    s.4.bytes.fetch_add(e + 1 - a, SeqCst);
                    s.4.reqs.fetch_add(1, SeqCst);
                    return (StatusCode::PARTIAL_CONTENT, [("content-range", format!("bytes {a}-{e}/{}", bytes.len()))], bytes[a..=e].to_vec()).into_response();
                }
            }
            match mode {
                Mode::Truncated => {
                    // announces the full length, delivers 60% of it
                    let cut = bytes.len() * 6 / 10;
                    let stream = futures_util::stream::iter(vec![Ok::<_, std::io::Error>(bytes[..cut].to_vec())]);
                    let mut r = Body::from_stream(stream).into_response();
                    r.headers_mut().insert("content-length", bytes.len().to_string().parse().unwrap());
                    r
                }
                Mode::HexEtag | Mode::Xet => ([("etag", format!("\"{XET_KEY}\""))], (*bytes).clone()).into_response(),
                Mode::Slow(ms) => {
                    tokio::time::sleep(Duration::from_millis(ms)).await;
                    (*bytes).clone().into_response()
                }
                Mode::Held => {
                    let _ = s.4.released.subscribe().wait_for(|open| *open).await;
                    (*bytes).clone().into_response()
                }
                Mode::Trickle { chunks, gap_ms } => {
                    let len = bytes.len();
                    let step = len.div_ceil(chunks.max(1)).max(1);
                    let total_chunks = len.div_ceil(step);
                    let stream = futures_util::stream::unfold((0usize, bytes.clone()), move |(idx, data)| async move {
                        if idx >= total_chunks {
                            return None;
                        }
                        tokio::time::sleep(Duration::from_millis(gap_ms)).await;
                        let start = idx * step;
                        let end = ((idx + 1) * step).min(data.len());
                        Some((Ok::<_, std::io::Error>(data[start..end].to_vec()), (idx + 1, data)))
                    });
                    let mut r = Body::from_stream(stream).into_response();
                    r.headers_mut().insert("content-length", len.to_string().parse().unwrap());
                    r
                }
                Mode::HeldAtHalf => {
                    let len = bytes.len();
                    let cut = len / 2;
                    let log = s.4.clone();
                    let etag = format!("\"{}\"", cgs_core::derived_cache::sha256_hex(&bytes));
                    let stream = futures_util::stream::unfold((0u8, bytes.clone()), move |(step, data)| {
                        let log = log.clone();
                        async move { match step {
                            0 => Some((Ok::<_, std::io::Error>(data[..cut].to_vec()), (1, data))),
                            1 => {
                                let _ = log.released.subscribe().wait_for(|open| *open).await;
                                Some((Ok::<_, std::io::Error>(data[cut..].to_vec()), (2, data)))
                            }
                            _ => None,
                        } }
                    });
                    let mut r = Body::from_stream(stream).into_response();
                    r.headers_mut().insert("content-length", len.to_string().parse().unwrap());
                    r.headers_mut().insert("etag", etag.parse().unwrap());
                    r
                }
                _ => (*bytes).clone().into_response(),
            }
        }
        let app = Router::new().fallback(any(serve)).with_state(S(gets.clone(), mode.clone(), path_modes.clone(), files.clone(), ranges.clone()));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });
        Mock { prefix: format!("http://{addr}/datasets/tanmay-starslab/"), gets, mode, path_modes, files, ranges }
    }
    fn release(&self) {
        self.ranges.released.send_replace(true);
    }
    /// Start the load of `sel` and return once it is stuck: `gets` GETs sent, the size known and
    /// `bytes_done` bytes received. No caller is waiting for it then.
    async fn load_until_held(&self, state: &AppState, sel: &Selection, gets: usize, bytes_done: u64) {
        let (st, se) = (state.clone(), sel.clone());
        let first = tokio::spawn(async move { get_bundle_within(&st, &se, None, None, Duration::from_secs(600)).await.map(|_| ()) });
        let key = format!("{}\0{}", hosted_raycast::allowed_hf_prefix(state), sel.raw_id);
        let started = Instant::now();
        loop {
            let prog = lock(flights()).get(&key).map(|f| f.prog.snapshot());
            if let Some((phase, done, total, ..)) = prog {
                if self.gets.load(SeqCst) == gets && phase == PH_DOWNLOAD && total > 0 && done == bytes_done {
                    break;
                }
            }
            assert!(!first.is_finished(), "the load ended before it was held");
            assert!(started.elapsed() < Duration::from_secs(300), "the load was never held");
            tokio::time::sleep(Duration::from_millis(5)).await;
        }
        first.abort();
    }
    fn put(&self, raw_id: &str, bytes: Vec<u8>) -> Arc<Vec<u8>> {
        self.put_shard(SHARD, raw_id, bytes)
    }
    fn put_shard(&self, shard: &str, raw_id: &str, bytes: Vec<u8>) -> Arc<Vec<u8>> {
        let b = Arc::new(bytes);
        let path = format!("/datasets/tanmay-starslab/{shard}/resolve/main/{raw_id}/gas.cgs1");
        self.files.lock().unwrap().insert(path, b.clone());
        b
    }
    fn set_shard_mode(&self, shard: &str, raw_id: &str, mode: Mode) {
        let path = format!("/datasets/tanmay-starslab/{shard}/resolve/main/{raw_id}/gas.cgs1");
        self.path_modes.lock().unwrap().insert(path, mode);
    }
    /// Host the three files of a bricked pack for `raw_id` (no `gas.cgs1`).
    fn put_pack(&self, raw_id: &str, snap: &GasSnapshot, brick_cells: usize) -> u64 {
        self.put_pack_shard(SHARD, raw_id, snap, brick_cells)
    }
    fn put_pack_shard(&self, shard: &str, raw_id: &str, snap: &GasSnapshot, brick_cells: usize) -> u64 {
        let dir = crate::test_temp::unique_test_dir(&format!("maps-pack-{shard}-{raw_id}"));
        cgs_core::bricked::write_pack(snap, &dir, brick_cells).unwrap();
        for f in [cgs_core::bricked::DATA_FILE, cgs_core::bricked::INDEX_FILE, cgs_core::bricked::META_FILE] {
            let path = format!("/datasets/tanmay-starslab/{shard}/resolve/main/{raw_id}/{f}");
            self.files.lock().unwrap().insert(path, Arc::new(std::fs::read(dir.join(f)).unwrap()));
        }
        std::fs::metadata(dir.join(cgs_core::bricked::DATA_FILE)).unwrap().len()
    }
    fn state(&self, tag: &str) -> AppState {
        self.state_at(&crate::test_temp::unique_test_dir(tag))
    }
    /// A server process on the cache directory under `tmp`: nothing parsed in memory yet.
    fn state_at(&self, tmp: &std::path::Path) -> AppState {
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache")).with_hosted_raycast_prefix(&self.prefix);
        state.hosted_http_client = reqwest::Client::new();
        state.hosted_maps_http_client = reqwest::Client::new();
        let mut reg = (*state.registry).clone();
        for a in &mut reg.atlases {
            if a.scale == cgs_core::atlas::AtlasScale::Cgm {
                a.hf_shard_repos = vec![format!("tanmay-starslab/{SHARD}")];
            }
        }
        state.registry = Arc::new(reg);
        state
    }
}

fn req(body: Value) -> MapRenderRequest {
    serde_json::from_value(body).unwrap()
}

async fn run(state: &AppState, body: Value) -> Result<crate::maps_api::Rendered, (StatusCode, Value)> {
    match render_inner(state, req(body), RenderMode::Run).await {
        Ok(Outcome::Done(r, _)) => Ok(Arc::into_inner(r).unwrap()),
        Ok(_) => unreachable!(),
        Err(resp) => {
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            Err((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
        }
    }
}

/// Like `run`, as a job does (no sync download limit).
async fn run_job(state: &AppState, body: Value) -> Result<crate::maps_api::Rendered, (StatusCode, Value)> {
    let mode = RenderMode::Job(Arc::new(std::sync::atomic::AtomicBool::new(false)), None);
    match render_inner(state, req(body), mode).await {
        Ok(Outcome::Done(r, _)) => Ok(Arc::into_inner(r).unwrap()),
        Ok(_) => unreachable!(),
        Err(resp) => {
            let status = resp.status();
            let bytes = resp.into_body().collect().await.unwrap().to_bytes();
            Err((status, serde_json::from_slice(&bytes).unwrap_or(Value::Null)))
        }
    }
}

async fn call(app: &Router, method: &str, uri: &str, body: Value) -> (StatusCode, axum::http::HeaderMap, Vec<u8>) {
    let r = Request::builder()
        .method(method)
        .uri(uri)
        .header("content-type", "application/json")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(r).await.unwrap();
    let (status, headers) = (resp.status(), resp.headers().clone());
    (status, headers, resp.into_body().collect().await.unwrap().to_bytes().to_vec())
}

async fn call_json(app: &Router, method: &str, uri: &str, body: Value) -> (StatusCode, Value) {
    let (s, _, b) = call(app, method, uri, body).await;
    (s, serde_json::from_slice(&b).unwrap_or(Value::Null))
}

fn same_bits(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits())
}

/// The map the kernels give for the same cells loaded as a full snapshot, with the settings the
/// server uses for a hosted object (centre at the bundle origin).
#[allow(clippy::too_many_arguments)]
fn direct_map(bytes: &[u8], field: &str, method: &str, view: &str, half: f64, n: usize, shift: [f64; 3], incl: f64) -> Vec<f32> {
    direct_map_depth(bytes, field, method, view, half, n, shift, incl, None)
}

#[allow(clippy::too_many_arguments)]
fn direct_map_depth(bytes: &[u8], field: &str, method: &str, view: &str, half: f64, n: usize, shift: [f64; 3], incl: f64, depth: Option<f64>) -> Vec<f32> {
    let mut snap = GasSnapshot::from_cgs1_bytes(bytes, "direct".into()).unwrap();
    // what opening the same bytes as a local file does
    snap.apply_eeos_cold_phase();
    direct_map_of(&snap, field, method, view, half, n, shift, incl, depth)
}

#[allow(clippy::too_many_arguments)]
fn direct_map_of(snap: &GasSnapshot, field: &str, method: &str, view: &str, half: f64, n: usize, shift: [f64; 3], incl: f64, depth: Option<f64>) -> Vec<f32> {
    let cam = tilt_camera(crate::xray_maps_api::resolve_camera(snap, Some(view), None, None, None), incl, 0.0);
    let m = MapMethod::from_name(method, Some(0.2 * half)).unwrap();
    let (_, max_acc) = plan_map_memory_px((n * n) as u64, m, false, cgs_core::maps::map_mem_budget_bytes()).unwrap();
    let r = MapRequest {
        field: MapField::from_name(field).unwrap(),
        weight: MapWeight::Mass,
        method: m,
        camera: cam,
        half_extent_kpc: half,
        box_rvir: None,
        depth_kpc: depth,
        n_pix: n,
        deposition: Deposition::Fast,
        model: Default::default(),
    };
    let o = MapOpts {
        max_pix: hosted_max_pix(),
        max_accumulators: Some(max_acc),
        n_pix_y: Some(n),
        shift_kpc: shift,
        center_kpc: Some([0.0; 3]),
        ..Default::default()
    };
    render_field_map_opts(snap, &r, &o).unwrap().values
}

/// Hosted rays, hosted maps and bricked packs hold the gas state the same file has when it is opened
/// locally, or the one the object's suite states, and every reply names the rule.
#[tokio::test]
async fn hosted_cells_follow_the_cold_phase_rule_of_their_suite() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    // no SFR, as in the hosted files; a dense eEOS ball around the origin inside warm gas
    let mut snap = GasSnapshot::generate_synthetic_cgm(6000, 77);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.box_size_kpc = 800.0;
    snap.meta.rvir_kpc = 200.0;
    snap.sfr_msun_yr.clear();
    for i in 0..snap.len() {
        let r2 = (snap.x_kpc[i].powi(2) + snap.y_kpc[i].powi(2) + snap.z_kpc[i].powi(2)) as f64;
        snap.nh_cm3[i] = if r2 < 60.0 * 60.0 { 0.3 } else { 1.0e-4 };
        snap.temp_k[i] = 3.0e4;
        snap.x_hi[i] = 0.2;
    }
    let bytes = snap.to_cgs1_bytes().unwrap();
    let mut local = GasSnapshot::from_cgs1_bytes(&bytes, "local".into()).unwrap();
    assert!(local.apply_eeos_cold_phase() > 100);
    // gas that is not on an effective equation of state keeps its temperature and its recorded H I
    let mut stored = GasSnapshot::from_cgs1_bytes(&bytes, "stored".into()).unwrap();
    stored.meta.sf_gas = crate::hosted_raycast::hosted_gas_record("x/agora_arepo_mw/gas.cgs1").sf_gas;
    assert_eq!(stored.apply_eeos_cold_phase(), 0);
    let ray = cgs_core::raycast::RaySpec {
        origin_kpc: [2.0, 3.0, -300.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 600.0,
        step_kpc: None,
        num_samples: None,
        redshift: None,
        hubble_flow: false,
    };
    let columns = |s: &GasSnapshot| cgs_core::SpatialIndex::build(s).cast_ray(s, &ray).column_densities_cm2;
    let (rule, no_rule) = (columns(&local), columns(&stored));
    let hi = |c: &[f64]| c[cgs_core::IonId::HI.index()];
    assert!((hi(&rule) / hi(&no_rule)).log10().abs() > 0.1, "the rule must matter here");

    // object, whether it is served as a pack, the columns it must give, how its rule reads
    let cases = [
        ("940001", false, &rule, "sh03_eeos: cells with n_H >= 0.10 cm^-3"),
        ("940002", true, &rule, "sh03_eeos: cells with n_H >= 0.10 cm^-3"),
        ("agora_arepo_mw", false, &no_rule, "none: AGORA"),
        ("camels_gz28_0", false, &no_rule, "not applied: each GZ28 zoom"),
        ("camels_gz28_1", true, &no_rule, "not applied: each GZ28 zoom"),
    ];
    for (raw, pack, ..) in &cases {
        if *pack {
            mock.put_pack(raw, &snap, 256);
        } else {
            mock.put(raw, bytes.clone());
        }
    }
    let map_body = |raw: &str, field: &str| {
        json!({ "source": "hosted_cells", "object_id": format!("cgm-{raw}"), "field": field, "method": "column", "view": "face",
                "half_extent_kpc": 80.0, "n_pix": 48 })
    };
    for (raw, _, want, rule_text) in &cases {
        // each route on its own server process, so neither finds the other's parsed cells
        let ray_app = crate::build_router(mock.state("cold-phase-ray"));
        let base = format!("{}{SHARD}/resolve/main/{raw}/", mock.prefix);
        let (st, reply) = call_json(&ray_app, "POST", "/api/hosted/raycast", json!({
            "object_id": format!("cgm-{raw}"), "base_url": base, "p0": [2.0, 3.0, -300.0], "p1": [2.0, 3.0, 300.0] })).await;
        assert_eq!(st, StatusCode::OK, "{raw}: {reply}");
        assert!(reply["cold_phase"].as_str().unwrap().starts_with(rule_text), "{raw}: {}", reply["cold_phase"]);
        for (k, w) in want.iter().enumerate() {
            let got = reply["column_densities_cm2"][k].as_f64().unwrap();
            assert!((got / w - 1.0).abs() < 1e-6 || got == *w, "{raw} ion {k}: {got} {w}");
        }
        let state = mock.state("cold-phase-map");
        for field in ["HI", "MgII", "OVI"] {
            let got = run_job(&state, map_body(raw, field)).await.unwrap_or_else(|e| panic!("{raw} {field}: {e:?}"));
            assert!(got.map.cold_phase.starts_with(rule_text), "{raw}: {}", got.map.cold_phase);
            assert_eq!(got.settings["cold_phase"], json!(got.map.cold_phase));
            let cells = if std::ptr::eq(*want, &rule) { &local } else { &stored };
            let want_map = direct_map_of(cells, field, "column", "face", 80.0, 48, [0.0; 3], 0.0, None);
            assert!(close_maps(&got.map.values, &want_map), "{raw} {field}");
        }
        // hosted cells carry no rates either, and the map of them says what it shows
        let got = run_job(&state, map_body(raw, "SFR")).await.unwrap_or_else(|e| panic!("{raw} SFR: {e:?}"));
        assert_eq!(got.map.sfr_estimate, Some(cgs_core::SFR_ESTIMATE), "{raw}");
        assert_eq!(got.settings["sfr_estimate"], json!(cgs_core::SFR_ESTIMATE));
    }
}

// (a) a hosted-cell map is the map of the same cells loaded as a full snapshot
#[tokio::test]
async fn hosted_map_equals_the_full_snapshot_map_bit_for_bit() {
    let mock = Mock::start().await;
    let bytes = mock.put("910001", bundle_bytes(6000, 910001));
    let state = mock.state("maps-hosted-eq");
    for (field, method, view, half, shift, incl) in [
        ("nH", "column", "face", 120.0, [0.0; 3], 0.0),
        ("nH", "column", "edge", 60.0, [10.0, -5.0, 0.0], 0.0),
        ("T", "weighted", "face", 90.0, [0.0; 3], 33.0),
        ("nH", "maxip", "xz", 150.0, [0.0; 3], 0.0),
        ("T", "histo", "face", 80.0, [0.0, 0.0, 5.0], 0.0),
    ] {
        let got = run(
            &state,
            json!({ "source": "hosted_cells", "object_id": "cgm-910001", "field": field, "method": method, "view": view,
                    "half_extent_kpc": half, "n_pix": 96, "center_shift_kpc": shift, "inclination_deg": incl }),
        )
        .await
        .unwrap_or_else(|e| panic!("{field} {method} {view}: {e:?}"));
        let want = direct_map(&bytes, field, method, view, half, 96, shift, incl);
        assert!(same_bits(&got.map.values, &want), "{field} {method} {view} differs from the full-snapshot map");
        assert_eq!(got.provenance.as_ref().unwrap()["source"], "hosted_cells");
        // no radius in the label: ISM boxes are hosted too, and are far smaller than a galaxy cutout
        assert_eq!((got.settings["cell_set"].as_str(), got.settings["cell_set_label"].as_str()), (Some("all"), Some("All hosted cells")));
    }
}

// (b) frame: a cell at known disk-frame coordinates lands on the analytic pixel, face-on and edge-on
#[tokio::test]
async fn frame_places_a_known_cell_on_the_analytic_pixel() {
    let mut snap = GasSnapshot::generate_synthetic_cgm(1, 1);
    // one cell at (x, y, z) = (30, -20, 10) kpc; face: right = x, up = y; edge: right = x, up = z
    snap.x_kpc = vec![30.0];
    snap.y_kpc = vec![-20.0];
    snap.z_kpc = vec![10.0];
    snap.hsml_kpc = vec![1.0];
    snap.mass_msun = vec![1.0e6];
    snap.nh_cm3 = vec![1.0];
    snap.temp_k = vec![1.0e4];
    snap.vx_kms = vec![0.0];
    snap.vy_kms = vec![0.0];
    snap.vz_kms = vec![0.0];
    snap.metallicity_zsun = vec![1.0];
    for v in [&mut snap.x_hi, &mut snap.bx_ug, &mut snap.by_ug, &mut snap.bz_ug, &mut snap.ne_cm3, &mut snap.sfr_msun_yr, &mut snap.dust_msun] {
        v.truncate(1);
    }
    snap.stars = None;
    snap.black_holes = None;
    snap.element_abundances = None;
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.box_size_kpc = 800.0;
    snap.meta.periodic = false;
    snap.meta.center_kpc = [123.0, -77.0, 9.0]; // a box-frame centre must not matter
    let mock = Mock::start().await;
    mock.put("910002", snap.to_cgs1_bytes().unwrap());
    let state = mock.state("maps-hosted-frame");
    let (half, n) = (50.0, 100usize);
    for (view, want_u, want_v) in [("face", 30.0, -20.0), ("edge", 30.0, 10.0)] {
        let r = run(&state, json!({ "source": "hosted_cells", "object_id": "910002", "view": view, "half_extent_kpc": half, "n_pix": n }))
            .await
            .unwrap();
        let (mut best, mut at) = (f32::NEG_INFINITY, (0, 0));
        for (i, v) in r.map.values.iter().enumerate() {
            if v.is_finite() && *v > best {
                best = *v;
                at = (i % n, i / n);
            }
        }
        let pix = 2.0 * half / n as f64;
        let (px, py) = ((want_u + half) / pix, (want_v + half) / pix);
        assert!(
            (at.0 as f64 + 0.5 - px).abs() <= 1.0 && (at.1 as f64 + 0.5 - py).abs() <= 1.0,
            "{view}: peak at {at:?}, expected near ({px:.1}, {py:.1})"
        );
    }
}

// (c) ten parallel requests for one object download it once
#[tokio::test]
async fn ten_parallel_maps_download_the_bundle_once() {
    let mock = Mock::start().await;
    mock.put("910003", bundle_bytes(4000, 910003));
    *mock.mode.lock().unwrap() = Mode::Slow(300);
    let state = mock.state("maps-hosted-conc");
    let mut tasks = Vec::new();
    for i in 0..10 {
        let st = state.clone();
        tasks.push(tokio::spawn(async move {
            run(&st, json!({ "source": "hosted_cells", "object_id": "cgm-910003", "half_extent_kpc": 50.0 + i as f64, "n_pix": 32 })).await
        }));
    }
    let mut hits = 0;
    for t in tasks {
        let r = t.await.unwrap().expect("map");
        hits += usize::from(r.provenance.unwrap()["cache"]["hit"] == true);
    }
    assert_eq!(mock.gets.load(SeqCst), 1, "bundle fetched once");
    // the download is also deduplicated below this layer; what the shared load adds is one parse
    assert_eq!(state.counters.object_cache_misses.load(SeqCst), 1, "bundle parsed once");
    // the load is shared; callers that arrive once it is parsed see a hit, the first ones do not
    assert!(hits < 10, "at least the first caller paid for the load");
    // and a later request is a cache hit with no download or parse time
    let r = run(&state, json!({ "source": "hosted_cells", "object_id": "910003", "n_pix": 32, "half_extent_kpc": 40.0 })).await.unwrap();
    let p = r.provenance.unwrap();
    assert_eq!((p["cache"]["hit"].clone(), p["cache"]["bundle_download_ms"].clone(), p["cache"]["parse_ms"].clone()), (json!(true), json!(0), json!(0)));
    assert_eq!(mock.gets.load(SeqCst), 1);
}

// (d) failure injection
#[tokio::test]
async fn failures_have_contract_codes_and_leave_no_bad_bundle_behind() {
    let mock = Mock::start().await;
    let body = |id: &str| json!({ "source": "hosted_cells", "object_id": id, "n_pix": 32, "half_extent_kpc": 50.0 });
    let state = mock.state("maps-hosted-fail");

    // 404
    let (s, e) = run(&state, body("910404")).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::NOT_FOUND, Some("bundle_not_found")));
    assert_eq!(e["detail"]["object_id"], "910404");
    // auto with an id that has no bundle is the same answer, never the demo halo
    let (s, e) = run(&state, json!({ "source": "auto", "object_id": "910404", "n_pix": 32 })).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::NOT_FOUND, Some("bundle_not_found")));

    // truncated transfer: the length was promised, the body stops early
    mock.put("910005", bundle_bytes(3000, 910005));
    *mock.mode.lock().unwrap() = Mode::Truncated;
    let (s, e) = run(&state, body("910005")).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed")), "{e}");
    assert_eq!(e["detail"]["retry_after_s"], 5);
    // nothing broken is cached: once the host is healthy the same request works
    *mock.mode.lock().unwrap() = Mode::Ok;
    run(&state, body("910005")).await.expect("recovers after a truncated download");

    // an ETag is a validator, not a checksum: 64 hex digits that are not the SHA-256 fail nothing
    mock.put("910006", bundle_bytes(3000, 910006));
    *mock.mode.lock().unwrap() = Mode::HexEtag;
    run(&state, body("910006")).await.expect("an ETag is never compared with the SHA-256 of the bytes");

    // the published hash arrives with the HEAD answer, as on Hugging Face
    mock.put("910016", bundle_bytes(3000, 910016));
    *mock.mode.lock().unwrap() = Mode::BadLinkedEtag;
    let (s, e) = run(&state, body("910016")).await.err().unwrap();
    assert_eq!((s, e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("sha256_mismatch")), "{e}");
    *mock.mode.lock().unwrap() = Mode::GoodLinkedEtag;
    run(&state, body("910016")).await.expect("a matching published hash is accepted");

    // host answers 502
    mock.put("910007", bundle_bytes(3000, 910007));
    *mock.mode.lock().unwrap() = Mode::Status(502);
    let (s, e) = run(&state, body("910007")).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed")), "{e}");

    // a file that is not a bundle at all
    *mock.mode.lock().unwrap() = Mode::Ok;
    mock.put("910008", b"this is not a CGS1 bundle at all".to_vec());
    let (s, e) = run(&state, body("910008")).await.err().unwrap();
    assert_eq!((s, e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("corrupt_bundle")), "{e}");

    // too large for memory: refused from the size alone, nothing downloaded
    mock.put("910009", bundle_bytes(2000, 910009));
    *mock.mode.lock().unwrap() = Mode::Huge;
    let before = mock.gets.load(SeqCst);
    let (s, e) = run(&state, body("910009")).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("bundle_too_large_use_bricked")));
    assert_eq!(e["detail"]["max_bundle_bytes_inmem"], 512u64 << 20);
    assert_eq!(mock.gets.load(SeqCst), before);
}

fn bundle_path(state: &AppState, raw_id: &str) -> std::path::PathBuf {
    state.cache.root().join(format!("hf/{SHARD}/resolve/main/{raw_id}/gas.cgs1"))
}
/// The sidecar of a cached bundle as JSON (`null` when there is none).
fn sidecar_json(state: &AppState, raw_id: &str) -> Value {
    let side = cgs_core::atlas::cache_meta_sidecar_path(&bundle_path(state, raw_id)).unwrap();
    std::fs::read(side).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or(Value::Null)
}
/// Drop the parsed bundle from memory, as 30 idle minutes or the byte budget do.
fn evict(state: &AppState, mock: &Mock, raw_id: &str) {
    let url = format!("{}{SHARD}/resolve/main/{raw_id}/gas.cgs1", mock.prefix);
    assert!(state.object_cache.write().unwrap().remove(&mem_key(&url)).is_some(), "the bundle was in memory");
}
/// Put a bundle and a sidecar in the cache as an older server left them: the ETag alone.
fn seed_old_cache(state: &AppState, raw_id: &str, bytes: &[u8]) {
    let path = bundle_path(state, raw_id);
    std::fs::create_dir_all(path.parent().unwrap()).unwrap();
    std::fs::write(&path, bytes).unwrap();
    let side = cgs_core::atlas::cache_meta_sidecar_path(&path).unwrap();
    std::fs::write(side, format!(r#"{{"etag":"\"{XET_KEY}\""}}"#)).unwrap();
}

// a bundle that left memory (idle, evicted, or the server restarted) is read again from disk
#[tokio::test]
async fn a_bundle_that_left_memory_is_reread_from_disk_without_a_download() {
    let mock = Mock::start().await;
    let bytes = mock.put("910030", bundle_bytes(3000, 910030));
    let sha = cgs_core::derived_cache::sha256_hex(&bytes);
    *mock.mode.lock().unwrap() = Mode::Xet;
    let tmp = crate::test_temp::unique_test_dir("maps-hosted-reread");
    let state = mock.state_at(&tmp);
    let body = json!({ "source": "hosted_cells", "object_id": "910030", "n_pix": 32, "half_extent_kpc": 50.0 });

    let first = run(&state, body.clone()).await.expect("first map");
    assert_eq!(mock.gets.load(SeqCst), 1);
    // beside the file: the host's ETag as it came, and the SHA-256 of the bytes in its own field
    assert_eq!(sidecar_json(&state, "910030"), json!({ "etag": format!("\"{XET_KEY}\""), "sha256": sha }));

    let reread = |r: crate::maps_api::Rendered, what: &str| {
        let p = r.provenance.unwrap();
        assert_eq!((p["cache"]["hit"].clone(), p["cache"]["bundle_download_ms"].clone()), (json!(false), json!(0)), "{what}: parsed again, not downloaded");
        assert_eq!(p["bundle_sha256"], json!(sha), "{what}");
        assert!(same_bits(&r.map.values, &first.map.values), "{what}: the map changed");
        assert_eq!(mock.gets.load(SeqCst), 1, "{what}: no second download");
        assert!(bundle_path(&state, "910030").exists(), "{what}: the cached file was deleted");
    };
    // evicted from memory
    evict(&state, &mock, "910030");
    reread(run(&state, body.clone()).await.expect("map after eviction"), "eviction");
    // a restart: a new process on the same cache directory
    reread(run(&mock.state_at(&tmp), body.clone()).await.expect("map after a restart"), "restart");
    // and with the host unreachable: the recorded hash needs no network
    *mock.mode.lock().unwrap() = Mode::Status(503);
    reread(run(&mock.state_at(&tmp), body.clone()).await.expect("map after a restart, offline"), "offline restart");
}

// a cache written by an older server has no recorded hash: the host is asked once, nothing is deleted
#[tokio::test]
async fn an_old_sidecar_is_checked_with_the_host_and_never_read_as_a_hash() {
    let mock = Mock::start().await;
    let state = mock.state("maps-hosted-old-sidecar");
    let body = |id: &str| json!({ "source": "hosted_cells", "object_id": id, "n_pix": 32, "half_extent_kpc": 50.0 });
    let old = json!({ "etag": format!("\"{XET_KEY}\"") });

    // the host confirms the bytes: served from disk, and the hash is recorded for the next time
    let bytes = mock.put("910031", bundle_bytes(3000, 910031));
    let sha = cgs_core::derived_cache::sha256_hex(&bytes);
    seed_old_cache(&state, "910031", &bytes);
    *mock.mode.lock().unwrap() = Mode::Xet;
    let r = run(&state, body("910031")).await.expect("an old cache entry is a cache hit");
    assert_eq!(r.provenance.unwrap()["cache"]["bundle_download_ms"], 0);
    assert_eq!(sidecar_json(&state, "910031"), json!({ "etag": format!("\"{XET_KEY}\""), "sha256": sha }));
    // from now on without the host
    *mock.mode.lock().unwrap() = Mode::Status(503);
    evict(&state, &mock, "910031");
    run(&state, body("910031")).await.expect("the recorded hash needs no network");

    // the host cannot be asked: the file is used, and stays unconfirmed (no hash recorded)
    let bytes = mock.put("910032", bundle_bytes(3000, 910032));
    seed_old_cache(&state, "910032", &bytes);
    run(&state, body("910032")).await.expect("an old cache entry works offline");
    assert_eq!(sidecar_json(&state, "910032"), old);
    // a host that publishes no hash (HEAD without `x-linked-etag`): the same
    *mock.mode.lock().unwrap() = Mode::HexEtag;
    evict(&state, &mock, "910032");
    run(&state, body("910032")).await.expect("an old cache entry works when the host states no hash");
    assert_eq!(sidecar_json(&state, "910032"), old);

    // the host publishes another hash than the cached bytes have: that file is not the bundle
    let bytes = mock.put("910033", bundle_bytes(3000, 910033));
    seed_old_cache(&state, "910033", &bytes);
    *mock.mode.lock().unwrap() = Mode::BadLinkedEtag;
    let (s, e) = run(&state, body("910033")).await.err().unwrap();
    assert_eq!((s, e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("sha256_mismatch")), "{e}");
    assert!(!bundle_path(&state, "910033").exists());
    assert_eq!(sidecar_json(&state, "910033"), Value::Null);
    assert_eq!(mock.gets.load(SeqCst), 0, "nothing was downloaded in this test");
}

// a record that is wrong (the bytes are the host's) does not cost the file: the host decides, the record is corrected
#[tokio::test]
async fn a_wrong_record_beside_a_good_file_is_corrected_not_deleted() {
    let mock = Mock::start().await;
    let state = mock.state("maps-hosted-wrong-record");
    let bytes = mock.put("910038", bundle_bytes(3000, 910038));
    seed_old_cache(&state, "910038", &bytes);
    record_cached_sha256(state.cache.root(), &bundle_path(&state, "910038"), &"ef".repeat(32));
    *mock.mode.lock().unwrap() = Mode::Xet;
    let body = json!({ "source": "hosted_cells", "object_id": "910038", "n_pix": 32, "half_extent_kpc": 50.0 });
    run(&state, body).await.expect("the host confirms the bytes");
    assert_eq!(std::fs::read(bundle_path(&state, "910038")).unwrap(), *bytes);
    assert_eq!(sidecar_json(&state, "910038")["sha256"], json!(cgs_core::derived_cache::sha256_hex(&bytes)));
    assert_eq!(mock.gets.load(SeqCst), 0, "nothing was downloaded");
}

// a cached file past the disk TTL is downloaded again when the host sends new bytes: those are checked too
#[tokio::test]
async fn an_expired_file_downloaded_again_is_checked_against_the_published_hash() {
    let mock = Mock::start().await;
    let state = mock.state("maps-hosted-expired");
    let body = |id: &str| json!({ "source": "hosted_cells", "object_id": id, "n_pix": 32, "half_extent_kpc": 50.0 });
    for (id, mode, ok) in [("910039", Mode::Xet, true), ("910040", Mode::BadLinkedEtag, false)] {
        *mock.mode.lock().unwrap() = Mode::Xet;
        mock.put(id, bundle_bytes(3000, 910039));
        run(&state, body(id)).await.expect("first map");
        let path = bundle_path(&state, id);
        let old = std::time::SystemTime::now() - state.cache.binary_ttl() - Duration::from_secs(60);
        std::fs::File::options().write(true).open(&path).unwrap().set_modified(old).unwrap();
        evict(&state, &mock, id);
        // the host now has another bundle under this name
        let bytes = mock.put(id, bundle_bytes(3000, 910041));
        *mock.mode.lock().unwrap() = mode;
        let before = mock.gets.load(SeqCst);
        let r = run(&state, body(id)).await;
        assert_eq!(mock.gets.load(SeqCst), before + 1, "{id}: downloaded again");
        if ok {
            r.expect("the new bundle");
            assert_eq!(sidecar_json(&state, id)["sha256"], json!(cgs_core::derived_cache::sha256_hex(&bytes)), "{id}");
        } else {
            let (s, e) = r.err().expect("bytes that are not the published ones");
            assert_eq!((s, e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("sha256_mismatch")), "{id}: {e}");
            assert!(!path.exists(), "{id}");
        }
    }
}

// the protection stays: cached bytes that changed on disk are refused and removed
#[tokio::test]
async fn cached_bytes_that_changed_on_disk_are_refused() {
    let mock = Mock::start().await;
    let state = mock.state("maps-hosted-tamper");
    let body = |id: &str| json!({ "source": "hosted_cells", "object_id": id, "n_pix": 32, "half_extent_kpc": 50.0 });
    // (host mode at the reload, what happens to the file, the reason reported)
    let flip = |b: &mut Vec<u8>| *b.last_mut().unwrap() ^= 0x5a;
    let cut = |b: &mut Vec<u8>| b.truncate(b.len() * 6 / 10);
    type Case<'a> = (&'a str, Mode, &'a dyn Fn(&mut Vec<u8>), &'a str);
    let cases: [Case; 4] = [
        ("910034", Mode::Xet, &flip, "sha256_mismatch"),
        // offline: the recorded hash alone catches it
        ("910035", Mode::Status(503), &flip, "sha256_mismatch"),
        // a cut file does not get as far as the hash: its header promises more, the preflight removes it
        ("910036", Mode::Status(503), &cut, "preflight"),
        // a host that publishes no hash
        ("910037", Mode::HexEtag, &flip, "sha256_mismatch"),
    ];
    for (id, reload_mode, change, reason) in cases {
        let good = mock.put(id, bundle_bytes(3000, 910034));
        *mock.mode.lock().unwrap() = if reload_mode == Mode::HexEtag { Mode::HexEtag } else { Mode::Xet };
        run(&state, body(id)).await.expect("first map");
        let path = bundle_path(&state, id);
        let mut bytes = std::fs::read(&path).unwrap();
        assert_eq!(bytes, *good);
        change(&mut bytes);
        std::fs::write(&path, &bytes).unwrap();
        evict(&state, &mock, id);
        *mock.mode.lock().unwrap() = reload_mode;
        let (s, e) = run(&state, body(id)).await.err().unwrap();
        assert_eq!((s, e["code"].as_str(), e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed"), Some(reason)), "{id}: {e}");
        assert!(!path.exists(), "{id}: the changed file was removed");
        assert_eq!(sidecar_json(&state, id), Value::Null, "{id}: and its sidecar");
        // a healthy host serves it again
        *mock.mode.lock().unwrap() = Mode::Xet;
        run(&state, body(id)).await.expect("recovers with a fresh download");
        assert_eq!(std::fs::read(&path).unwrap(), *good, "{id}");
    }
}

// the wait for a bundle has a deadline, and the load goes on without the waiter
#[tokio::test]
async fn a_slow_download_times_out_but_keeps_going_for_the_next_request() {
    let mock = Mock::start().await;
    mock.put("910010", bundle_bytes(3000, 910010));
    *mock.mode.lock().unwrap() = Mode::Held;
    let state = mock.state("maps-hosted-timeout");
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910010" }))).unwrap().unwrap();
    mock.load_until_held(&state, &sel, 1, 0).await;
    let e = get_bundle_within(&state, &sel, None, None, Duration::from_millis(300)).await.err().unwrap();
    assert_eq!((e.status, e.code), (StatusCode::GATEWAY_TIMEOUT, "bundle_download_timeout"));
    assert!(e.detail["bytes_total"].as_u64().unwrap() > 0 && e.retry_after_s == Some(5));
    // the same load finishes; the next request gets it without a second download
    mock.release();
    let b = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.unwrap();
    assert_eq!(b.info.n_cells, 3000);
    assert_eq!(mock.gets.load(SeqCst), 1);
}

#[tokio::test]
async fn slow_trickle_making_steady_progress_exceeding_idle_timeout_succeeds() {
    let mock = Mock::start().await;
    let bytes = mock.put("910020", bundle_bytes(3000, 910020));
    // 60 gaps of 200 ms are 12 s in total, over the 10 s idle limit, while one gap is 50 times below it.
    *mock.mode.lock().unwrap() = Mode::Trickle { chunks: 60, gap_ms: 200 };
    let state = mock.state("maps-hosted-trickle");
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910020" }))).unwrap().unwrap();
    let stages = Stages::new(0.2, 0.2);
    let b = get_bundle_within(&state, &sel, Some(&stages), None, Duration::from_secs(10))
        .await
        .expect("steady progress > idle timeout must succeed");
    assert_eq!(b.info.n_cells, 3000);
    assert_eq!(b.info.bytes, bytes.len() as u64);
    assert_eq!(mock.gets.load(SeqCst), 1);
    let (_, list, _) = stages.view();
    assert_eq!(list[0]["state"], "done");
    assert_eq!(list[0]["bytes_done"], bytes.len() as u64);
}

#[tokio::test]
async fn stalled_download_after_partial_progress_times_out_and_keeps_going() {
    let mock = Mock::start().await;
    let bytes = mock.put("910021", bundle_bytes(3000, 910021));
    *mock.mode.lock().unwrap() = Mode::HeldAtHalf;
    let state = mock.state("maps-hosted-stall-after");
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910021" }))).unwrap().unwrap();
    mock.load_until_held(&state, &sel, 1, bytes.len() as u64 / 2).await;
    let e = get_bundle_within(&state, &sel, None, None, Duration::from_millis(800)).await.err().unwrap();
    assert_eq!((e.status, e.code), (StatusCode::GATEWAY_TIMEOUT, "bundle_download_timeout"));
    let done = e.detail["bytes_done"].as_u64().unwrap();
    assert!(done > 0 && done < bytes.len() as u64, "expected partial progress in detail, got {}", e.detail);
    assert_eq!(e.detail["bytes_total"].as_u64(), Some(bytes.len() as u64));
    assert_eq!(e.retry_after_s, Some(5));
    // Background transfer completes once the stall clears; next caller gets the bundle without a second GET.
    mock.release();
    let b = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.unwrap();
    assert_eq!(b.info.n_cells, 3000);
    assert_eq!(mock.gets.load(SeqCst), 1);
}

#[tokio::test]
async fn stalled_transfer_with_client_read_timeout_resumes_from_part_file() {
    let mock = Mock::start().await;
    let bytes = mock.put("910022", bundle_bytes(3000, 910022));
    *mock.mode.lock().unwrap() = Mode::HeldAtHalf;
    let mut state = mock.state("maps-hosted-resume-part");
    state.hosted_maps_http_client = crate::routes_hosted::build_hosted_http_client_with_read_timeout(Duration::from_secs(5));
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910022" }))).unwrap().unwrap();

    // First attempt hits per-chunk read_timeout after receiving the first half; .part stays on disk.
    let e = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.err().unwrap();
    assert_eq!((e.status, e.code), (StatusCode::BAD_GATEWAY, "bundle_download_failed"), "{e:?}");
    let url = &candidate_urls(&state, &sel.object_id, &sel.raw_id).unwrap()[0];
    let cache_path = cache_path_for(&state, url).unwrap();
    let (part_path, part_meta_path) = part_paths_for_dest(&cache_path);
    let expected_cut = bytes.len() / 2;
    assert_eq!(std::fs::metadata(&part_path).unwrap().len() as usize, expected_cut);
    assert!(part_meta_path.exists());

    // Once the host recovers, the retry resumes from the .part offset via Range/206.
    *mock.mode.lock().unwrap() = Mode::Ok;
    let b = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.unwrap();
    assert_eq!(b.info.n_cells, 3000);
    assert_eq!(mock.ranges.reqs.load(SeqCst), 1);
    assert_eq!(mock.ranges.bytes.load(SeqCst), bytes.len() - expected_cut);
    assert!(!part_path.exists());
    assert!(!part_meta_path.exists());
}

#[tokio::test]
async fn client_read_timeout_exceeds_download_timeout_so_stalls_return_504_and_continue() {
    // Production config keeps hosted_maps_http_client read_timeout strictly above download_timeout_s().
    assert!(client_read_timeout() > Duration::from_secs(download_timeout_s()));
    assert!(client_read_timeout() >= crate::routes_hosted::HOSTED_HTTP_READ_TIMEOUT);

    let mock = Mock::start().await;
    let bytes = mock.put("910024", bundle_bytes(3000, 910024));
    // Client read_timeout (120 s) exceeds idle_timeout (500 ms), so a stall answers 504
    // while keeping the transfer alive to finish in the background.
    *mock.mode.lock().unwrap() = Mode::HeldAtHalf;
    let mut state = mock.state("maps-hosted-504-continues");
    state.hosted_maps_http_client = crate::routes_hosted::build_hosted_http_client_with_read_timeout(Duration::from_secs(120));
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910024" }))).unwrap().unwrap();

    mock.load_until_held(&state, &sel, 1, bytes.len() as u64 / 2).await;
    let e = get_bundle_within(&state, &sel, None, None, Duration::from_millis(500)).await.err().unwrap();
    assert_eq!((e.status, e.code), (StatusCode::GATEWAY_TIMEOUT, "bundle_download_timeout"), "{e:?}");
    let done = e.detail["bytes_done"].as_u64().unwrap();
    assert!(done > 0 && done < bytes.len() as u64, "expected partial progress in detail, got {}", e.detail);

    mock.release();
    let b = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.unwrap();
    assert_eq!(b.info.n_cells, 3000);
    assert_eq!(mock.gets.load(SeqCst), 1);
}

#[tokio::test]
async fn candidate_url_failover_resets_phase_and_keeps_idle_timeout_active() {
    let mock = Mock::start().await;
    let corrupt_shard = "bad-shard";
    mock.put_shard(corrupt_shard, "910025", b"not a valid cgs1 bundle".to_vec());
    mock.set_shard_mode(corrupt_shard, "910025", Mode::Ok);
    mock.put_shard(SHARD, "910025", bundle_bytes(3000, 910025));
    mock.set_shard_mode(SHARD, "910025", Mode::Held);

    let mut state = mock.state("maps-hosted-failover");
    let mut reg = (*state.registry).clone();
    for a in &mut reg.atlases {
        if a.scale == cgs_core::atlas::AtlasScale::Cgm {
            a.hf_shard_repos = vec![format!("tanmay-starslab/{corrupt_shard}"), format!("tanmay-starslab/{SHARD}")];
        }
    }
    state.registry = Arc::new(reg);
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "910025" }))).unwrap().unwrap();

    // Candidate 1 reaches PH_PARSE and fails corrupt_bundle; candidate 2 must reset to PH_DOWNLOAD
    // so the 500 ms idle timeout still triggers 504 while candidate 2 stalls.
    mock.load_until_held(&state, &sel, 2, 0).await;
    let e = get_bundle_within(&state, &sel, None, None, Duration::from_millis(500)).await.err().unwrap();
    assert_eq!((e.status, e.code), (StatusCode::GATEWAY_TIMEOUT, "bundle_download_timeout"), "{e:?}");

    mock.release();
    let b = get_bundle_within(&state, &sel, None, None, Duration::from_secs(60)).await.unwrap();
    assert_eq!(b.info.n_cells, 3000);
}

#[test]
fn prog_poller_generation_ignores_stale_reads_and_zero_regressions() {
    let prog = Prog::new();
    let g1 = prog.start_download(1000);
    prog.set_bytes_done_for(g1, 0);
    // 0 bytes when bytes_done == 0 does not count as progress.
    let (phase, done, _, seq0, _) = prog.snapshot();
    assert_eq!((phase, done), (PH_DOWNLOAD, 0));

    prog.set_bytes_done_for(g1, 400);
    let (_, done1, _, seq1, _) = prog.snapshot();
    assert_eq!(done1, 400);
    assert!(seq1 > seq0);

    // Regression or duplicate read on the same generation is ignored.
    prog.set_bytes_done_for(g1, 200);
    assert_eq!(prog.snapshot().1, 400);
    assert_eq!(prog.snapshot().3, seq1);

    // Once polling stops or phase changes, stale reads from g1 cannot mutate prog.
    prog.stop_polling(g1);
    prog.set_bytes_done_for(g1, 800);
    assert_eq!(prog.snapshot().1, 400);

    prog.set_phase(PH_PARSE);
    assert_eq!(prog.snapshot().0, PH_PARSE);
    prog.set_bytes_done_for(g1, 900);
    assert_eq!(prog.snapshot().1, 400);

    // Failover resets phase back to PH_DOWNLOAD and starts a new generation.
    prog.reset_for_attempt();
    assert_eq!((prog.snapshot().0, prog.snapshot().1), (PH_DOWNLOAD, 0));
    prog.set_bytes_done_for(g1, 999);
    assert_eq!(prog.snapshot().1, 0);
}

// (e) provenance against brute force, and the region flags
#[tokio::test]
async fn provenance_counts_and_support_match_brute_force() {
    let mock = Mock::start().await;
    let bytes = mock.put("910011", bundle_bytes(8000, 910011));
    let state = mock.state("maps-hosted-prov");
    let snap = GasSnapshot::from_cgs1_bytes(&bytes, "x".into()).unwrap();
    let (half, depth) = (40.0f64, 30.0f64);
    let r = run(&state, json!({ "source": "hosted_cells", "object_id": "910011", "half_extent_kpc": half, "depth_kpc": depth, "n_pix": 64 }))
        .await
        .unwrap();
    let p = r.provenance.unwrap();
    // brute force over the plain columns: face view, centre at the origin
    let mut hs: Vec<f64> = (0..snap.len())
        .filter_map(|i| {
            let (_, h) = cgs_core::volume::cell_volume_and_h_kpc_pub(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            let (x, y, z) = (snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64);
            (z.abs() - h <= 0.5 * depth && x.abs() - h <= half && y.abs() - h <= half).then_some(h)
        })
        .collect();
    hs.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let q = |pc: f64| hs[(pc / 100.0 * (hs.len() as f64 - 1.0)).round() as usize];
    assert_eq!(p["n_cells_in_view"], hs.len());
    assert_eq!(p["cell_support_kpc"]["p10"].as_f64().unwrap(), q(10.0));
    assert_eq!(p["cell_support_kpc"]["p50"].as_f64().unwrap(), q(50.0));
    assert_eq!(p["cell_support_kpc"]["p90"].as_f64().unwrap(), q(90.0));
    assert_eq!(p["n_cells_total"], 8000);
    let pix = 2.0 * half / 64.0;
    assert_eq!(p["pixel_kpc"].as_f64().unwrap(), pix);
    assert_eq!(p["finer_than_cells"], pix < q(50.0));
    assert_eq!(p["bundle_sha256"].as_str().unwrap(), cgs_core::derived_cache::sha256_hex(&bytes));
    assert_eq!(p["bundle_bytes"].as_u64().unwrap(), bytes.len() as u64);
    assert_eq!(p["region"], json!({ "kind": "cutout_400kpc", "outside_bundle": false }));
    assert_eq!((p["particle_types"].clone(), p["requested_source"].clone(), p["deposition"].clone()), (json!(["gas"]), json!("hosted_cells"), json!("fast")));
    // a pixel between the p10 and p50 support is still "finer than the cells": it separates p50 from p10
    let wide_view = |n: usize| json!({ "source": "hosted_cells", "object_id": "910011", "half_extent_kpc": 300.0, "depth_kpc": depth, "n_pix": n });
    let probe = run(&state, wide_view(64)).await.unwrap().provenance.unwrap();
    let (p10, p50) = (probe["cell_support_kpc"]["p10"].as_f64().unwrap(), probe["cell_support_kpc"]["p50"].as_f64().unwrap());
    let n_mid = (600.0 / (0.5 * (p10 + p50))).round().max(16.0) as usize; // the support does not depend on the pixel count
    let mid = run(&state, wide_view(n_mid)).await.unwrap().provenance.unwrap();
    let (m10, m50, mp) = (mid["cell_support_kpc"]["p10"].as_f64().unwrap(), mid["cell_support_kpc"]["p50"].as_f64().unwrap(), mid["pixel_kpc"].as_f64().unwrap());
    assert!(m10 < mp && mp < m50, "setup: pixel {mp} should lie between p10 {m10} and p50 {m50}");
    assert_eq!(mid["finer_than_cells"], true);
    // pixels smaller than the median cell are flagged; a field wider than the cutout is partly outside
    // (small maps only: the memory reservation of big ones is shared by every test in the process)
    let fine = run(&state, json!({ "source": "hosted_cells", "object_id": "910011", "half_extent_kpc": 20.0, "n_pix": 64, "hsml_fac": 100.0 })).await.unwrap();
    let fp = fine.provenance.unwrap();
    assert!(fp["n_cells_in_view"].as_u64().unwrap() > 0);
    assert_eq!(fp["finer_than_cells"], true);
    assert!(fp["pixel_kpc"].as_f64().unwrap() < fp["cell_support_kpc"]["p50"].as_f64().unwrap());
    let wide = run(&state, json!({ "source": "auto", "object_id": "910011", "half_extent_kpc": 500.0, "n_pix": 64 })).await.unwrap();
    let wp = wide.provenance.unwrap();
    assert_eq!((wp["region"]["outside_bundle"].clone(), wp["requested_source"].clone()), (json!(true), json!("auto")));
    // wholly outside: 422 out_of_region
    let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "910011", "half_extent_kpc": 50.0, "n_pix": 64, "center_shift_kpc": [2000.0, 0.0] }))
        .await
        .err()
        .unwrap();
    assert_eq!((s, e["code"].as_str(), e["detail"]["max_radius_kpc"].as_f64()), (StatusCode::UNPROCESSABLE_ENTITY, Some("out_of_region"), Some(400.0)));
}

#[test]
fn footprint_against_the_cutout() {
    // centred: inside; a half width past the radius: partly outside; shifted far away: wholly outside
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, 50.0, f64::INFINITY, 400.0), (false, false));
    assert_eq!(footprint_vs_cutout([0.0; 3], 500.0, 500.0, f64::INFINITY, 400.0), (false, true));
    assert_eq!(footprint_vs_cutout([2000.0, 0.0, 0.0], 50.0, 50.0, f64::INFINITY, 400.0), (true, true));
    // a thin window far along the line of sight
    assert_eq!(footprint_vs_cutout([0.0, 0.0, 600.0], 10.0, 10.0, 20.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0, 0.0, 0.0], 10.0, 10.0, 20.0, 400.0), (false, false));
    // the far corner needs all three axes: 250 x 250 across (354 from the axis) is inside, with a 250 deep half window (433) it is not
    assert_eq!(footprint_vs_cutout([0.0; 3], 250.0, 250.0, f64::INFINITY, 400.0), (false, false));
    assert_eq!(footprint_vs_cutout([0.0; 3], 250.0, 250.0, 250.0, 400.0), (false, true));
}

/// Large (4096 px) tests share the process-wide `IN_FLIGHT_MAP_BYTES` reservation.
static LARGE_MAP_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

#[tokio::test]
async fn request_errors_use_contract_codes() {
    let mock = Mock::start().await;
    mock.put("910012", wide_kernel_bundle(910012));
    let state = mock.state("maps-hosted-req");
    let code = |r: Result<crate::maps_api::Rendered, (StatusCode, Value)>| {
        let (s, e) = r.err().expect("an error");
        (s.as_u16(), e["code"].as_str().unwrap_or("").to_string())
    };
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells" })).await), (422, "missing_object_id".into()));
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells", "object_id": "910012", "particle_types": ["gas", "star"] })).await), (422, "particle_type_unavailable".into()));
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells", "object_id": "910012", "particle": "star" })).await), (422, "particle_type_unavailable".into()));
    assert_eq!(code(run(&state, json!({ "source": "nope", "object_id": "910012" })).await), (400, "invalid_source".into()));
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells", "object_id": "a/b" })).await), (400, "invalid_object_id".into()));
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells", "object_id": "910012", "n_pix": 5000 })).await), (413, "map_too_large".into()));
    assert_eq!(code(run(&state, json!({ "source": "hosted_cells", "object_id": "910012", "fov_width": 3.0, "fov_unit": "arcsec" })).await), (422, "invalid_fov".into()));
    // exact deposition over the work budget (retry brief 503 if parallel tests hold >64 MiB of the shared 2 GiB map budget)
    let _large_guard = LARGE_MAP_LOCK.lock().await;
    let exact_req = json!({ "source": "hosted_cells", "object_id": "910012", "deposition": "exact_cubic", "n_pix": 4096, "half_extent_kpc": 25.0 });
    let (s, e) = {
        let mut tries = 0usize;
        loop {
            let res = run(&state, exact_req.clone()).await.err().unwrap();
            if res.0 != StatusCode::SERVICE_UNAVAILABLE || tries >= 200 {
                break res;
            }
            tries += 1;
            tokio::time::sleep(Duration::from_millis(25)).await;
        }
    };
    drop(_large_guard);
    assert_eq!((s.as_u16(), e["code"].as_str()), (413, Some("exact_budget_exceeded")), "{e}");
    assert_eq!(e["detail"]["suggestion"], "fast");
    assert_eq!(e["detail"]["budget"].as_u64(), Some(cgs_core::sph_deposit::exact_2d_eval_budget()));
    assert_eq!(e["detail"]["budget_s"].as_f64(), Some(cgs_core::sph_deposit::exact_2d_time_budget_s()));
    assert_eq!(e["detail"]["threads"].as_u64(), Some(rayon::current_num_threads() as u64));
    assert!(e["detail"]["pixel_cell_evals"].as_u64().unwrap() > e["detail"]["budget"].as_u64().unwrap(), "{e}");
    assert!(e["detail"]["estimated_s"].as_f64().unwrap() > e["detail"]["budget_s"].as_f64().unwrap(), "{e}");
    assert!(e["error"].as_str().unwrap().contains("CGS_MAP_EXACT_BUDGET"), "{e}");
    // without `source` the opened snapshot is meant: an error when none is, never a demo halo
    for ask in [json!({ "n_pix": 32, "object_id": "910012" }), json!({ "n_pix": 32, "source": "cube", "object_id": "910012" })] {
        let (s, e) = run(&state, ask).await.err().unwrap();
        assert_eq!((s, &e["code"]), (StatusCode::CONFLICT, &json!("no_snapshot")), "{e}");
    }
    let state = state.with_demo();
    let plain = run(&state, json!({ "n_pix": 32, "object_id": "910012" })).await.unwrap();
    assert!(plain.provenance.is_none());
    assert_ne!(plain.map.snapshot_name, "tng50_sub910012_optionb");
    let cube = run(&state, json!({ "n_pix": 32, "source": "cube", "object_id": "910012" })).await.unwrap();
    assert_eq!(cube.provenance.unwrap(), json!({ "source": "server_snapshot" }));
}

#[tokio::test]
async fn sync_render_of_an_uncached_big_bundle_asks_for_a_job() {
    let mock = Mock::start().await;
    // a bundle just over the 16 MiB sync limit
    mock.put("910013", bundle_bytes(450_000, 910013));
    let state = mock.state("maps-hosted-usejobs");
    let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "910013", "n_pix": 32, "half_extent_kpc": 50.0 })).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::CONFLICT, Some("use_jobs")), "{e}");
    assert!(e["detail"]["bytes"].as_u64().unwrap() > SYNC_MAX_DOWNLOAD_BYTES);
    assert_eq!(mock.gets.load(SeqCst), 0, "nothing was downloaded");
}

async fn wait_state(app: &Router, id: &str, want: &str) -> Value {
    loop {
        let (_, j) = call_json(app, "GET", &format!("/api/maps/jobs/{id}?result=false"), Value::Null).await;
        if j["state"] == want {
            return j;
        }
        assert!(!matches!(j["state"].as_str(), Some("failed" | "cancelled" | "done")) || want == j["state"], "job ended as {}: {j}", j["state"]);
        tokio::time::sleep(Duration::from_millis(20)).await;
    }
}

#[tokio::test]
async fn preflight_limits_and_job_stages_follow_the_contract() {
    let mock = Mock::start().await;
    let bytes = mock.put("910014", bundle_bytes(5000, 910014));
    mock.put("910017", wide_kernel_bundle(910017));
    let app = crate::build_router(mock.state("maps-hosted-api"));

    let (s, lim) = call_json(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    assert_eq!((lim["capabilities"]["hosted_cells"].clone(), lim["capabilities"]["hosted_preflight"].clone()), (json!(true), json!(true)));
    let h = &lim["hosted_cells"];
    assert_eq!(h["max_bundle_bytes_inmem"], 536_870_912u64);
    assert!(h["lru_bytes"].as_u64().unwrap() > 0);
    assert_eq!(h["exact_budget_s"].as_f64(), Some(cgs_core::sph_deposit::exact_2d_time_budget_s()));
    assert_eq!(h["exact_budget_pixel_cells"].as_u64(), Some(cgs_core::sph_deposit::exact_2d_eval_budget()));
    assert_ne!(h["exact_budget_pixel_cells"], 40_000_000u64, "the legacy fixed cap is no longer reported");
    assert!(h["exact_ns_per_eval"].as_f64().unwrap() > 0.0 && h["exact_threads"].as_u64().unwrap() == rayon::current_num_threads() as u64);
    assert_eq!((h["max_pix"].clone(), h["max_pix_default"].clone(), h["sync_max_download_bytes"].clone()), (json!(4096), json!(4096), json!(16_777_216u64)));
    assert_eq!((h["sources"].clone(), h["particle_types"].clone(), h["region"].clone()), (json!(["cube", "hosted_cells", "auto"]), json!(["gas"]), json!("cutout_400kpc")));
    assert_eq!(h["download_timeout_s"].as_u64(), Some(download_timeout_s()));
    assert_eq!(lim["async_jobs"]["hosted_always_async"], true);
    assert_eq!(lim["async_jobs"]["threshold_mpix"], 4.0);

    // preflight before the first map
    let (s, pf) = call_json(&app, "GET", "/api/maps/hosted/preflight?object_id=cgm-910014", Value::Null).await;
    assert_eq!(s, StatusCode::OK, "{pf}");
    assert_eq!((pf["available"].clone(), pf["cached"].clone(), pf["bytes"].clone(), pf["n_cells_exact"].clone()), (json!(true), json!(false), json!(bytes.len()), json!(false)));
    assert_eq!((pf["route"].clone(), pf["fits_in_memory"].clone(), pf["n_cells"].clone()), (json!("cells"), json!(true), json!(bytes.len() / 84)));
    assert!(pf["est_download_s"].is_number() && pf["est_render_s"].is_number() && pf["estimate_basis"].is_string());
    let (s, e) = call_json(&app, "GET", "/api/maps/hosted/preflight?object_id=910404", Value::Null).await;
    assert_eq!((s, e["code"].as_str()), (StatusCode::NOT_FOUND, Some("bundle_not_found")));
    assert!(e.get("available").is_none());
    let (s, e) = call_json(&app, "GET", "/api/maps/hosted/preflight", Value::Null).await;
    assert_eq!((s, e["code"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("missing_object_id")));

    // a job: stages, monotone progress, provenance in the result
    let job = json!({ "source": "hosted_cells", "object_id": "cgm-910014", "n_pix": 64, "half_extent_kpc": 60.0 });
    let (s, created) = call_json(&app, "POST", "/api/maps/jobs", job.clone()).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{created}");
    assert_eq!(created["source"], "hosted_cells");
    assert_eq!(created["estimate"]["download_bytes"], bytes.len());
    let id = created["id"].as_str().unwrap().to_string();
    let mut last = 0.0f64;
    let done = loop {
        let (_, j) = call_json(&app, "GET", &format!("/api/maps/jobs/{id}?result=false"), Value::Null).await;
        let p = j["progress"].as_f64().unwrap();
        assert!(p >= last, "progress went back: {last} -> {p}");
        last = p;
        let names: Vec<_> = j["stages"].as_array().unwrap().iter().map(|s| s["name"].as_str().unwrap().to_string()).collect();
        assert_eq!(names, ["download", "parse", "render", "encode"]);
        assert_eq!(j["progress_kind"], "mixed");
        if j["state"] == "queued" {
            assert!(j.get("stage").is_none());
        }
        if matches!(j["state"].as_str(), Some("done" | "failed")) {
            break j;
        }
        tokio::time::sleep(Duration::from_millis(5)).await;
    };
    assert_eq!((done["state"].clone(), done["progress"].clone()), (json!("done"), json!(1.0)));
    let states: Vec<_> = done["stages"].as_array().unwrap().iter().map(|s| s["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, ["done", "done", "done", "done"]);
    let (_, full) = call_json(&app, "GET", &format!("/api/maps/jobs/{id}"), Value::Null).await;
    assert_eq!(full["result"]["provenance"]["source"], "hosted_cells");
    assert_eq!(full["result"]["width"], 64);
    assert_eq!(full["settings"]["provenance"]["object_id"], "cgm-910014");

    // second job: cached, download and parse skipped, download_bytes 0
    let (_, created2) = call_json(&app, "POST", "/api/maps/jobs", job).await;
    assert_eq!(created2["estimate"]["download_bytes"], 0);
    let id2 = created2["id"].as_str().unwrap().to_string();
    let done2 = wait_state(&app, &id2, "done").await;
    let states2: Vec<_> = done2["stages"].as_array().unwrap().iter().map(|s| s["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states2, ["skipped", "skipped", "done", "done"]);
    assert_eq!(mock.gets.load(SeqCst), 1);

    // an unknown object fails at job creation with its code (nothing to wait for)
    let (s, e) = call_json(&app, "POST", "/api/maps/jobs", json!({ "source": "hosted_cells", "object_id": "910404", "n_pix": 64 })).await;
    assert_eq!((s, e["code"].as_str()), (StatusCode::NOT_FOUND, Some("bundle_not_found")));

    // a job that fails while running carries error_code and error_detail
    let _large_guard = LARGE_MAP_LOCK.lock().await;
    let (_, created3) = call_json(
        &app,
        "POST",
        "/api/maps/jobs",
        json!({ "source": "hosted_cells", "object_id": "910017", "n_pix": 4096, "half_extent_kpc": 25.0, "deposition": "exact_cubic" }),
    )
    .await;
    let id3 = created3["id"].as_str().unwrap().to_string();
    let failed = wait_state(&app, &id3, "failed").await;
    drop(_large_guard);
    assert_eq!((failed["error_status"].clone(), failed["error_code"].clone()), (json!(413), json!("exact_budget_exceeded")));
    assert_eq!(failed["error_detail"]["suggestion"], "fast");
    assert_eq!(failed["error_detail"]["budget"], h["exact_budget_pixel_cells"]);
    assert_eq!(failed["error_detail"]["budget_s"], h["exact_budget_s"]);
    assert_eq!(failed["error_detail"]["threads"], h["exact_threads"]);
}

#[tokio::test]
async fn exact_budget_allows_requests_above_legacy_cap_when_under_time_budget() {
    let mut snap = GasSnapshot::generate_synthetic_cgm(4000, 910023);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.box_size_kpc = 800.0;
    snap.meta.periodic = false;
    // Place all 4000 cells at the origin with hsml = 20 kpc; at n_pix = 256, half_extent_kpc = 50
    // (inv_pix = 2.56), h_pix = 51.2 -> 104 x 104 = 10,816 pixel-cell evals per cell, or 43,264,000
    // total (exceeding the legacy 4e7 cap) while staying well under the calibrated 30 s budget.
    for i in 0..snap.len() {
        snap.x_kpc[i] = 0.0;
        snap.y_kpc[i] = 0.0;
        snap.z_kpc[i] = 0.0;
        snap.hsml_kpc[i] = 20.0;
        snap.nh_cm3[i] = 1.0;
        snap.mass_msun[i] = 1e5;
    }
    let per_cell_evals = cgs_core::sph_deposit::exact_2d_pixel_evals(128.0, 128.0, 51.2, 256);
    let evals = snap.len() as u64 * per_cell_evals;
    assert_eq!(evals, 43_264_000);
    assert!(
        evals > cgs_core::sph_deposit::DEFAULT_EXACT_2D_EVAL_BUDGET,
        "test workload ({evals}) must exceed legacy 4e7 cap"
    );
    let mock = Mock::start().await;
    mock.put("910023", snap.to_cgs1_bytes().unwrap());
    let app = crate::build_router(mock.state("maps-hosted-above-legacy"));
    let (s, lim) = call_json(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(s, StatusCode::OK);
    let eval_budget = lim["hosted_cells"]["exact_budget_pixel_cells"].as_u64().unwrap();

    let (s, resp) = call_json(
        &app,
        "POST",
        "/api/maps/render",
        json!({ "source": "hosted_cells", "object_id": "910023", "deposition": "exact_cubic", "n_pix": 256, "half_extent_kpc": 50.0 }),
    )
    .await;
    if evals <= eval_budget {
        assert_eq!(s, StatusCode::OK, "expected 200 above legacy 4e7 cap ({evals}) and under time budget ({eval_budget}): {resp}");
        assert_eq!(resp["provenance"]["deposition"], "exact_cubic");
    } else {
        // On a very slow / single-threaded runner where 30 s is below 43.264M evals, verify the
        // exact-budget contract rather than hard-assuming hardware speed.
        assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "{resp}");
        assert_eq!(resp["code"], "exact_budget_exceeded");
        assert_eq!(resp["detail"]["pixel_cell_evals"], evals);
        assert_eq!(resp["detail"]["budget"], eval_budget);
    }
}

#[tokio::test]
async fn render_response_and_exports_carry_provenance() {
    let mock = Mock::start().await;
    mock.put("910015", bundle_bytes(5000, 910015));
    let app = crate::build_router(mock.state("maps-hosted-export"));
    let body = json!({ "source": "hosted_cells", "object_id": "910015", "n_pix": 48, "half_extent_kpc": 60.0 });
    let (s, j) = call_json(&app, "POST", "/api/maps/render", body.clone()).await;
    assert_eq!(s, StatusCode::OK, "{j}");
    assert_eq!(j["provenance"]["object_id"], "910015");
    assert_eq!(j["width"], 48);
    assert_eq!(j["values"].as_array().unwrap().len(), 48 * 48);
    // binary payload keeps the provenance next to the arrays
    let r = Request::builder()
        .method("POST")
        .uri("/api/maps/render")
        .header("content-type", "application/json")
        .header("accept", "application/x-cgs-bin")
        .body(Body::from(body.to_string()))
        .unwrap();
    let resp = app.clone().oneshot(r).await.unwrap();
    let bin = resp.into_body().collect().await.unwrap().to_bytes();
    assert!(bin.starts_with(b"CGSBIN01") && bin.windows(10).any(|w| w == b"provenance"));

    for fmt in ["png", "fits", "npy"] {
        let mut b = body.clone();
        b["format"] = fmt.into();
        let (s, h, bytes) = call(&app, "POST", "/api/maps/export", b).await;
        assert_eq!(s, StatusCode::OK, "{fmt}");
        let settings: Value = serde_json::from_str(h.get("x-cgs-map-settings").unwrap().to_str().unwrap()).unwrap();
        assert_eq!(settings["provenance"]["source"], "hosted_cells", "{fmt} header");
        match fmt {
            "png" => assert!(bytes.windows(12).any(|w| w == b"cgs-settings") && bytes.windows(10).any(|w| w == b"provenance")),
            "fits" => {
                let text = String::from_utf8_lossy(&bytes[..2880 * 2]).to_string();
                for k in ["SOURCE", "OBJID", "BSHA256", "NCELLS", "CELLP50", "PIXKPC", "FINERCEL"] {
                    assert!(text.contains(&format!("{k:<8}=")), "FITS card {k}");
                }
                assert!(text.contains(settings["provenance"]["bundle_sha256"].as_str().unwrap()));
            }
            _ => {}
        }
    }
    // a map without `source` is exactly as before
    let (_, plain) = call_json(&app, "POST", "/api/maps/render", json!({ "n_pix": 32 })).await;
    assert!(plain.get("provenance").is_none());
}

#[tokio::test]
async fn fits_route_and_raster_limit_follow_the_source() {
    let mock = Mock::start().await;
    mock.put("910016", bundle_bytes(2000, 910016));
    let app = crate::build_router(mock.state("maps-hosted-fits-limit"));
    let body = json!({ "source": "hosted_cells", "object_id": "910016", "n_pix": 32, "half_extent_kpc": 60.0 });
    // /api/maps/fits carries the same provenance cards as /export
    let (s, _, bytes) = call(&app, "POST", "/api/maps/fits", body.clone()).await;
    assert_eq!(s, StatusCode::OK);
    let text = String::from_utf8_lossy(&bytes[..2880 * 2]).to_string();
    for k in ["SOURCE", "OBJID", "BSHA256", "NCELLS", "CELLP50"] {
        assert!(text.contains(&format!("{k:<8}=")), "FITS card {k}");
    }
    assert!(text.contains("910016"));
    // raster size: hosted cells allow the hosted cap (4096), the cube keeps the 2048 limit
    let mut hosted = body.clone();
    hosted["raster_width"] = 4096.into();
    let (s, _, _) = call(&app, "POST", "/api/maps/export", hosted).await;
    assert_eq!(s, StatusCode::OK, "hosted raster_width 4096");
    let (s, _, _) = call(&app, "POST", "/api/maps/export", json!({ "n_pix": 32, "raster_width": 4096 })).await;
    assert_eq!(s, StatusCode::PAYLOAD_TOO_LARGE, "cube raster_width 4096");
}

#[test]
fn stages_progress_is_monotone_and_rescales_over_skipped_stages() {
    let st = Stages::new(1.0, 1.0);
    let (stage, _, p0) = st.view();
    assert_eq!((stage, p0), (None, 0.0));
    st.begin(0);
    st.set_bytes(50, 100);
    let (stage, list, p1) = st.view();
    assert_eq!(stage, Some("download"));
    assert!((p1 - 0.25).abs() < 1e-9, "half of a 0.5 band: {p1}");
    assert_eq!(list[0]["bytes_done"], 50);
    // skipping a stage shrinks the denominator: the raw value would drop, the reported one must not
    let st2 = Stages::new(1.0, 1.0);
    st2.begin(0);
    st2.set_bytes(100, 100);
    let before = st2.view().2;
    st2.skip(0);
    assert!(st2.view().2 >= before, "progress went back after a skip");
    st.finish(0);
    st.finish(1);
    st.begin(2);
    let (_, _, p2) = st.view();
    assert!(p2 >= p1 && p2 < 1.0);
    st.finish(2);
    st.finish(3);
    assert_eq!(st.view().2, 1.0);
    // cache hit: download and parse skipped, the remaining bands are rescaled to 1
    let st = Stages::new(1.0, 1.0);
    st.skip(0);
    st.skip(1);
    st.finish(2);
    let (_, list, p) = st.view();
    assert!((p - 0.38 / 0.40).abs() < 1e-9, "{p}");
    assert_eq!(list[0]["state"], "skipped");
}

/// Real bundle check, run by hand: `CGS_HOSTED_REAL_BUNDLE=/path/gas.cgs1 CGS_HOSTED_REAL_OUT=/dir cargo test ... -- --ignored real_bundle`.
/// Serves the file as object 488530, checks hosted maps against the full-snapshot maps bit for bit,
/// times 2048 and 4096 pixel maps, and writes 256 pixel face-on and edge-on column maps (f32, row 0 =
/// bottom) for the cube comparison.
#[tokio::test]
#[ignore]
async fn real_bundle() {
    let (Ok(path), Ok(out)) = (std::env::var("CGS_HOSTED_REAL_BUNDLE"), std::env::var("CGS_HOSTED_REAL_OUT")) else {
        panic!("set CGS_HOSTED_REAL_BUNDLE and CGS_HOSTED_REAL_OUT");
    };
    let bytes = std::fs::read(&path).unwrap();
    let mock = Mock::start().await;
    mock.put("488530", bytes.clone());
    let state = mock.state("maps-hosted-real");
    {
        let snap = GasSnapshot::from_cgs1_bytes(&bytes, "x".into()).unwrap();
        let m = &snap.meta;
        println!("meta: xhat {:?} yhat {:?} lhat {:?} periodic {} box {} rvir {} centre {:?} cells {}", m.xhat, m.yhat, m.lhat, m.periodic, m.box_size_kpc, m.rvir_kpc, m.center_kpc, snap.len());
        let (mut lo, mut hi) = ([f32::MAX; 3], [f32::MIN; 3]);
        for i in 0..snap.len() {
            for (k, v) in [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]].into_iter().enumerate() {
                lo[k] = lo[k].min(v);
                hi[k] = hi[k].max(v);
            }
        }
        println!("positions span {lo:?} .. {hi:?}");
    }
    // a 163 MiB bundle is not served by a sync render until it is on the server: load it as a job would
    let sel = select(&req(json!({ "source": "hosted_cells", "object_id": "cgm-488530" }))).unwrap().unwrap();
    let t = Instant::now();
    let b = get_bundle(&state, &sel, None, None).await.unwrap();
    println!("load from loopback (download, sha256, parse): {:.2?}; download {} ms parse {} ms sha {}", t.elapsed(), b.download_ms, b.parse_ms, b.info.sha256);
    let t = Instant::now();
    let first = run(&state, json!({ "source": "hosted_cells", "object_id": "cgm-488530", "n_pix": 64, "half_extent_kpc": 100.0 })).await.unwrap();
    println!("first map (loopback download, hash, parse, render): {:.2?}; provenance {}", t.elapsed(), first.provenance.unwrap());
    // 256 pixel maps for the cube comparison: whole 200 kpc depth window of level L1. `xy`, `xz`, `yz`
    // are the disk-frame axes themselves; `face`, `edge` go through the bundle's own meta axes.
    for view in ["face", "edge", "xy", "xz", "yz"] {
        let r = run(
            &state,
            json!({ "source": "hosted_cells", "object_id": "488530", "view": view, "half_extent_kpc": 100.0, "depth_kpc": 200.0, "n_pix": 256 }),
        )
        .await
        .unwrap();
        println!("{view}: field {} unit {} log {} p5 {} p99 {}", r.map.field, r.map.unit, r.map.log, r.map.p5, r.map.p99);
        let raw: Vec<u8> = r.map.values.iter().flat_map(|v| v.to_le_bytes()).collect();
        std::fs::write(format!("{out}/hosted_{view}_256.f32"), raw).unwrap();
        let want = direct_map(&bytes, "nH", "column", view, 100.0, 256, [0.0; 3], 0.0);
        let full = run(&state, json!({ "source": "hosted_cells", "object_id": "488530", "view": view, "half_extent_kpc": 100.0, "n_pix": 256 })).await.unwrap();
        assert!(same_bits(&full.map.values, &want), "{view}: hosted map differs from the full-snapshot map");
        println!("{view}: bit-for-bit equal to the full-snapshot map at 256 px");
    }
    for (half, n) in [(200.0, 2048usize), (200.0, 4096), (20.0, 2048)] {
        let t = Instant::now();
        let r = run(&state, json!({ "source": "hosted_cells", "object_id": "488530", "half_extent_kpc": half, "n_pix": n })).await.unwrap();
        let p = r.provenance.unwrap();
        println!("half {half} n {n}: {:.2?} total; {} ; support {} finer {}", t.elapsed(), p["elapsed_ms"], p["cell_support_kpc"], p["finer_than_cells"]);
    }
}


// ---------------------------------------------------------------------------------------------
// bricked packs: the real cells of objects too big for one bundle

/// Saving the map of a job: written from the kept map, and only while a fresh render would be the same.
/// Maps are counted (`KeptSlot::renders`), never timed.
mod kept {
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
            let (bytes, _, n) = self.save_with_header(body, format, job).await;
            (bytes, n)
        }
        /// `save`, with the settings of the response header.
        async fn save_with_header(&self, body: &Value, format: &str, job: Option<&str>) -> (Vec<u8>, Value, u64) {
            let before = self.state.kept_map.renders.load(SeqCst);
            let mut b = with(body, json!({ "format": format }));
            if let Some(id) = job {
                b["job"] = id.into();
            }
            // 503: tests running beside this one hold the shared map memory
            let mut tries = 0;
            let (s, h, bytes) = loop {
                let r = call(&self.app, "POST", "/api/maps/export", b.clone()).await;
                tries += 1;
                if r.0 != StatusCode::SERVICE_UNAVAILABLE || tries == 600 {
                    break r;
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            };
            assert_eq!(s, StatusCode::OK, "{}", String::from_utf8_lossy(&bytes));
            let header = serde_json::from_str(h["x-cgs-map-settings"].to_str().unwrap()).unwrap();
            (bytes, untimed(header), self.state.kept_map.renders.load(SeqCst) - before)
        }
        /// All three formats: the kept map gives the files a fresh render gives.
        async fn assert_same_files(&self, body: &Value, job: &str) {
            for format in ["fits", "npy", "png"] {
                let (kept, header, n) = self.save_with_header(body, format, Some(job)).await;
                assert_eq!(n, 0, "{format}: saving rendered the map again");
                let (fresh, fresh_header, n) = self.save_with_header(body, format, None).await;
                assert_eq!(n, 1, "{format}: without the job id the map is rendered");
                assert_eq!(header, fresh_header, "{format}: the settings in the header differ");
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

    /// Settings without how long that one render took.
    fn untimed(mut settings: Value) -> Value {
        if let Some(p) = settings.get_mut("provenance").and_then(Value::as_object_mut) {
            p.remove("elapsed_ms");
            p.remove("cache");
        }
        settings
    }

    /// Every chunk of a PNG but its text, and the settings text (`untimed`).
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
        (rest, untimed(settings))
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
}

/// Bricked tests share one view cap override and one set of range counters.
static BRICKED_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn pack_world(n: usize, seed: u64) -> GasSnapshot {
    let mut snap = GasSnapshot::generate_synthetic_cgm(n, seed);
    snap.meta.format = SimFormat::ArepoTng;
    snap.meta.name = format!("tng50_sub{seed}_optionb");
    snap.meta.box_size_kpc = 800.0;
    snap.meta.rvir_kpc = 200.0;
    snap.meta.redshift = 0.0;
    snap.meta.periodic = false;
    // cell sizes that grow with radius like a halo's (the kernel support H = 1.5 + 0.03 r kpc), so a
    // zoom touches few bricks; the synthetic cloud's own sizes are all large
    for i in 0..snap.len() {
        let r = (snap.x_kpc[i].powi(2) + snap.y_kpc[i].powi(2) + snap.z_kpc[i].powi(2)).sqrt();
        snap.hsml_kpc[i] = 0.5;
        snap.nh_cm3[i] = 1e-3;
        snap.mass_msun[i] = 1e5;
        let (_, h0) = cgs_core::volume::cell_volume_and_h_kpc_pub(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
        snap.mass_msun[i] *= ((1.5 + 0.03 * r as f64) / h0).powi(3) as f32;
    }
    snap
}

/// Equal up to the float summation order (a pack keeps its cells in Morton order, a bundle in file order).
fn close_maps(a: &[f32], b: &[f32]) -> bool {
    a.len() == b.len() && a.iter().zip(b).all(|(x, y)| x.to_bits() == y.to_bits() || (x - y).abs() <= 2e-5 * x.abs().max(y.abs()))
}

fn bricks(p: &Value) -> (u64, u64, u64) {
    let b = &p["bricked"];
    (b["bricks_used"].as_u64().unwrap(), b["bricks_total"].as_u64().unwrap(), b["bytes_downloaded"].as_u64().unwrap())
}

// (e) a pack with no bundle file gives the map of the same cells as a bundle, reads only the bricks of the view, and says so
#[tokio::test]
async fn bricked_map_equals_the_bundle_map_and_reads_only_the_view() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(60_000, 920001);
    let bundle = snap.to_cgs1_bytes().unwrap();
    mock.put("920002", bundle.clone()); // the same cells as a bundle, for the provenance comparison
    let pack_bytes = mock.put_pack("920001", &snap, 256);
    let state = mock.state("maps-bricked-eq");
    let mut table = Vec::new();
    for (field, method, view, half, shift, incl) in [
        ("nH", "column", "face", 25.0, [0.0; 3], 0.0),
        ("nH", "column", "edge", 60.0, [10.0, -5.0, 0.0], 0.0),
        ("T", "weighted", "face", 40.0, [0.0; 3], 33.0),
        ("nH", "maxip", "xz", 150.0, [0.0; 3], 0.0),
        ("T", "histo", "face", 80.0, [0.0, 0.0, 5.0], 0.0),
        ("nH", "column", "face", 300.0, [0.0; 3], 0.0),
        ("Bmag", "weighted", "face", 40.0, [0.0; 3], 0.0),
    ] {
        // depth window of twice the half width, except the last two maps, which take the whole depth
        let depth = if half < 100.0 { json!(2.0 * half) } else { Value::Null };
        let body = |id: &str| json!({ "source": "hosted_cells", "object_id": id, "field": field, "method": method, "view": view,
                    "half_extent_kpc": half, "n_pix": 96, "center_shift_kpc": shift, "inclination_deg": incl, "depth_kpc": depth });
        let got = run(&state, body("cgm-920001")).await.unwrap_or_else(|e| panic!("{field} {method} {view} {half}: {e:?}"));
        let want = direct_map_depth(&bundle, field, method, view, half, 96, shift, incl, depth.as_f64());
        assert!(close_maps(&got.map.values, &want), "{field} {method} {view} {half}: differs from the bundle map");
        let p = got.provenance.unwrap();
        assert_eq!((p["source"].clone(), p["route"].clone(), p["n_cells_total"].clone(), p["bundle_bytes"].clone()), (json!("hosted_cells"), json!("bricked"), json!(60_000), json!(pack_bytes)));
        assert_eq!(p["bundle_sha256"].as_str().map(str::len), Some(64));
        // the identity is the hash of the pack's metadata and index as served
        let key = |f: &str| format!("/datasets/tanmay-starslab/{SHARD}/resolve/main/920001/{f}");
        let mut both = mock.files.lock().unwrap()[&key(cgs_core::bricked::META_FILE)].to_vec();
        both.extend_from_slice(&mock.files.lock().unwrap()[&key(cgs_core::bricked::INDEX_FILE)]);
        assert_eq!(p["bundle_sha256"], json!(cgs_core::derived_cache::sha256_hex(&both)));
        // the same view of the same cells as a bundle: the same count in view and the same cell sizes
        let b = run(&state, body("cgm-920002")).await.unwrap().provenance.unwrap();
        assert_eq!((&p["n_cells_in_view"], &p["cell_support_kpc"]), (&b["n_cells_in_view"], &b["cell_support_kpc"]), "{field} {method} {view} {half}");
        let (used, total, _) = bricks(&p);
        table.push((half, used, total, p["bricked"]["bytes_in_view"].as_u64().unwrap()));
    }
    // a zoom reads fewer bricks than the full field, which reads (nearly) the whole pack
    println!("half_kpc bricks_used bricks_total bytes_in_view of {pack_bytes}: {table:?}");
    assert!(table[0].1 * 2 < table[0].2, "a 25 kpc zoom read {} of {} bricks", table[0].1, table[0].2);
    assert!(table[0].1 < table[1].1 && table[1].1 < table[5].1, "{table:?}");
    assert!(table[5].1 * 10 >= table[5].2 * 9, "the full field reads the pack: {table:?}");
}

// (f) the read is counted exactly, cached bricks are not read twice, a job shows the range read as its download
#[tokio::test]
async fn bricked_reads_are_counted_cached_and_shown_as_job_stages() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(40_000, 920003);
    let pack_bytes = mock.put_pack("920003", &snap, 256);
    let app = crate::build_router(mock.state("maps-bricked-job"));
    let (s, pf) = call_json(&app, "GET", "/api/maps/hosted/preflight?object_id=cgm-920003", Value::Null).await;
    assert_eq!(s, StatusCode::OK, "{pf}");
    assert_eq!((pf["route"].clone(), pf["servable"].clone(), pf["fits_in_memory"].clone(), pf["n_cells_exact"].clone()), (json!("bricked"), json!(true), json!(false), json!(true)));
    assert_eq!((pf["bytes"].clone(), pf["n_cells"].clone(), pf["bricked"]["pack_bytes"].clone()), (json!(pack_bytes), json!(40_000), json!(pack_bytes)));
    assert!(pf["bricked"]["bricks_total"].as_u64().unwrap() > 100 && pf["bricked"]["max_view_bytes"].as_u64().unwrap() > 0);
    let (_, lim) = call_json(&app, "GET", "/api/maps/limits", Value::Null).await;
    assert_eq!(lim["capabilities"]["hosted_cells_bricked"], true);
    assert_eq!(lim["hosted_cells"]["bricked"]["methods_unavailable"], json!(["voronoi_slice"]));

    let job = json!({ "source": "hosted_cells", "object_id": "cgm-920003", "n_pix": 64, "half_extent_kpc": 30.0, "depth_kpc": 60.0 });
    let (s, created) = call_json(&app, "POST", "/api/maps/jobs", job.clone()).await;
    assert_eq!(s, StatusCode::ACCEPTED, "{created}");
    let planned = created["estimate"]["download_bytes"].as_u64().unwrap();
    assert!(planned > 0 && planned < pack_bytes / 2, "planned {planned} of {pack_bytes}");
    let id = created["id"].as_str().unwrap().to_string();
    let done = wait_state(&app, &id, "done").await;
    let states: Vec<_> = done["stages"].as_array().unwrap().iter().map(|s| s["state"].as_str().unwrap().to_string()).collect();
    assert_eq!(states, ["done", "done", "done", "done"]);
    assert_eq!(done["stages"][0]["bytes_total"].as_u64().unwrap(), planned);
    let (_, full) = call_json(&app, "GET", &format!("/api/maps/jobs/{id}"), Value::Null).await;
    let p = &full["result"]["provenance"];
    // bytes the server reported equal bytes the host served (merged ranges may add small gaps)
    let served = mock.ranges.bytes.load(SeqCst) as u64;
    assert_eq!(p["bricked"]["bytes_downloaded"].as_u64().unwrap(), served);
    assert_eq!(p["bricked"]["range_requests"].as_u64().unwrap() as usize, mock.ranges.reqs.load(SeqCst));
    assert!(served >= planned && served <= planned + planned / 4 + 65_536 * p["bricked"]["range_requests"].as_u64().unwrap(), "served {served} planned {planned}");
    assert_eq!(p["cache"]["hit"], false);
    // the same view again: every brick is cached, the host sees nothing
    let reqs = mock.ranges.reqs.load(SeqCst);
    let (_, created2) = call_json(&app, "POST", "/api/maps/jobs", job).await;
    let id2 = created2["id"].as_str().unwrap().to_string();
    wait_state(&app, &id2, "done").await;
    let (_, full2) = call_json(&app, "GET", &format!("/api/maps/jobs/{id2}"), Value::Null).await;
    assert_eq!(full2["result"]["provenance"]["bricked"]["bytes_downloaded"], 0);
    assert_eq!(full2["result"]["provenance"]["cache"]["hit"], true);
    assert_eq!(mock.ranges.reqs.load(SeqCst), reqs);
    assert_eq!(full["result"]["values"], full2["result"]["values"]);
}

// (g) an oversize bundle with a pack is served from the pack; without one the old answer stands
#[tokio::test]
async fn an_oversize_bundle_with_a_pack_is_served_from_the_pack() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(20_000, 920004);
    let bundle = snap.to_cgs1_bytes().unwrap();
    mock.put("920004", bundle.clone());
    mock.put("920005", bundle.clone());
    mock.put_pack("920004", &snap, 128);
    *mock.mode.lock().unwrap() = Mode::Huge; // HEAD says 600 MiB, over the in-memory limit
    let state = mock.state("maps-bricked-huge");
    let r = run(&state, json!({ "source": "hosted_cells", "object_id": "920004", "n_pix": 48, "half_extent_kpc": 30.0 })).await.unwrap();
    assert_eq!(r.provenance.unwrap()["route"], "bricked");
    assert!(close_maps(&r.map.values, &direct_map(&bundle, "nH", "column", "face", 30.0, 48, [0.0; 3], 0.0)));
    let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "920005", "n_pix": 48 })).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("bundle_too_large_use_bricked")), "{e}");
    let app = crate::build_router(mock.state("maps-bricked-huge-pf"));
    let (_, a) = call_json(&app, "GET", "/api/maps/hosted/preflight?object_id=920004", Value::Null).await;
    let (_, b) = call_json(&app, "GET", "/api/maps/hosted/preflight?object_id=920005", Value::Null).await;
    assert_eq!((a["route"].clone(), a["servable"].clone()), (json!("bricked"), json!(true)));
    assert_eq!((b["route"].clone(), b["servable"].clone(), b.get("bricked").is_none()), (json!("bricked"), json!(false), true));
}

// (h) refusals and failure injection
#[tokio::test]
async fn bricked_refusals_and_failures_have_codes() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(20_000, 920006);
    mock.put_pack("920006", &snap, 128);
    let state = mock.state("maps-bricked-fail");
    let ask = |extra: Value| {
        let mut b = json!({ "source": "hosted_cells", "object_id": "920006", "n_pix": 48, "half_extent_kpc": 40.0 });
        for (k, v) in extra.as_object().unwrap() {
            b[k] = v.clone();
        }
        b
    };
    // methods and projections that need every cell
    for extra in [json!({ "method": "voronoi_slice" }), json!({ "projection": "mollweide" })] {
        let (s, e) = run(&state, ask(extra.clone())).await.err().unwrap();
        assert_eq!((s, e["code"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("bricked_view_unsupported")), "{extra} {e}");
    }
    // a view above the cap is refused before any download
    let before = mock.ranges.reqs.load(SeqCst);
    bricked::CAP_OVERRIDE.store(50_000, SeqCst);
    let r = run(&state, ask(json!({ "half_extent_kpc": 400.0 }))).await;
    bricked::CAP_OVERRIDE.store(0, SeqCst);
    let (s, e) = r.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("bricked_view_too_large")), "{e}");
    assert_eq!(e["detail"]["max_view_bytes"], 50_000);
    assert!(e["detail"]["bytes"].as_u64().unwrap() > 50_000 && e["detail"]["suggestion"] == "smaller_view");
    assert_eq!(mock.ranges.reqs.load(SeqCst), before, "nothing was read");
    // a host that ignores Range
    mock.ranges.ignore.store(true, SeqCst);
    let (s, e) = run(&state, ask(json!({ "half_extent_kpc": 20.0 }))).await.err().unwrap();
    assert_eq!((s, e["code"].as_str(), e["detail"]["reason"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed"), Some("range_read")), "{e}");
    mock.ranges.ignore.store(false, SeqCst);
    // the data file vanishes
    let key = format!("/datasets/tanmay-starslab/{SHARD}/resolve/main/920006/gas.cgsb");
    let data = mock.files.lock().unwrap().remove(&key).unwrap();
    let (s, e) = run(&state, ask(json!({ "half_extent_kpc": 21.0 }))).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed")), "{e}");
    mock.files.lock().unwrap().insert(key, data);
    // and everything works again, with no bad brick left in the cache
    let ok = run(&state, ask(json!({ "half_extent_kpc": 20.0 }))).await.unwrap();
    assert!(ok.map.values.iter().any(|v| v.is_finite()));
    // a pack written before maps were supported says so and stays on the old answer
    let meta_key = format!("/datasets/tanmay-starslab/{SHARD}/resolve/main/920007/gas.cgsb.json");
    mock.put_pack("920007", &snap, 128);
    let mut meta: Value = serde_json::from_slice(&mock.files.lock().unwrap()[&meta_key]).unwrap();
    meta["brick_max_map_h_kpc"] = json!([]);
    mock.files.lock().unwrap().insert(meta_key, Arc::new(serde_json::to_vec(&meta).unwrap()));
    let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "920007", "n_pix": 48 })).await.err().unwrap();
    assert_eq!((s, e["code"].as_str(), e["detail"]["bricked_pack"].as_str()), (StatusCode::NOT_FOUND, Some("bundle_not_found"), Some("pack_without_map_index")), "{e}");
}

/// Real oversize object, run by hand:
/// `CGS_BRICKED_REAL_PACK=<pack dir> CGS_BRICKED_REAL_CGS1=<gas.cgs1> cargo test -p cgs-server --lib --release -- --ignored real_pack`.
/// Serves the pack from loopback with `Range`, draws maps through the server route and compares them with the same
/// cells read from the bundle file; prints bricks, bytes and range requests per view.
#[tokio::test]
#[ignore]
async fn real_pack() {
    let (Ok(pack_dir), Ok(cgs1)) = (std::env::var("CGS_BRICKED_REAL_PACK"), std::env::var("CGS_BRICKED_REAL_CGS1")) else {
        eprintln!("set CGS_BRICKED_REAL_PACK and CGS_BRICKED_REAL_CGS1");
        return;
    };
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    for f in [cgs_core::bricked::DATA_FILE, cgs_core::bricked::INDEX_FILE, cgs_core::bricked::META_FILE] {
        let path = format!("/datasets/tanmay-starslab/{SHARD}/resolve/main/930001/{f}");
        mock.files.lock().unwrap().insert(path, Arc::new(std::fs::read(format!("{pack_dir}/{f}")).unwrap()));
    }
    let bytes = std::fs::read(&cgs1).unwrap();
    let state = mock.state("maps-bricked-real");
    let rvir = GasSnapshot::from_cgs1_bytes(&bytes, "x".into()).unwrap().meta.rvir_kpc;
    for (half, depth, n) in [(0.05 * rvir, Some(0.1 * rvir), 512usize), (0.25 * rvir, Some(0.5 * rvir), 512), (rvir, None, 256), (400.0, None, 256)] {
        let (r0, b0) = (mock.ranges.reqs.load(SeqCst), mock.ranges.bytes.load(SeqCst));
        let t = Instant::now();
        let got = run_job(&state, json!({ "source": "hosted_cells", "object_id": "930001", "half_extent_kpc": half, "depth_kpc": depth, "n_pix": n })).await;
        let got = match got {
            Ok(g) => g,
            // the whole pack is over the view cap: refused before any read
            Err((s, e)) => {
                assert_eq!((s, e["code"].as_str()), (StatusCode::PAYLOAD_TOO_LARGE, Some("bricked_view_too_large")), "{e}");
                assert_eq!(mock.ranges.reqs.load(SeqCst), r0);
                println!("half {half:.1} depth {depth:?} n {n}: refused, needs {} MiB, limit {} MiB, nothing read", e["detail"]["bytes"].as_u64().unwrap() >> 20, e["detail"]["max_view_bytes"].as_u64().unwrap() >> 20);
                continue;
            }
        };
        let ms = t.elapsed().as_millis();
        let want = direct_map_depth(&bytes, "nH", "column", "face", half, n, [0.0; 3], 0.0, depth);
        assert!(close_maps(&got.map.values, &want), "half {half}: differs from the bundle map");
        let p = got.provenance.unwrap();
        println!(
            "half {half:.1} depth {depth:?} n {n}: {ms} ms, bricks {}/{}, {:.1} MiB read, {} range requests (server saw {} bytes, {} requests); cells in view {}, support {}, finer {}",
            p["bricked"]["bricks_used"], p["bricked"]["bricks_total"], p["bricked"]["bytes_downloaded"].as_f64().unwrap() / 1048576.0,
            p["bricked"]["range_requests"], mock.ranges.bytes.load(SeqCst) - b0, mock.ranges.reqs.load(SeqCst) - r0, p["n_cells_in_view"], p["cell_support_kpc"], p["finer_than_cells"]
        );
    }
}

// (i) a sync render of a view that needs more than 16 MiB of bricks asks for a job and reads nothing; a small view is served at once
#[tokio::test]
async fn bricked_sync_render_of_a_big_view_asks_for_a_job() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(450_000, 920010);
    mock.put_pack("920010", &snap, 256);
    let state = mock.state("maps-bricked-sync");
    let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "920010", "n_pix": 32, "half_extent_kpc": 400.0 })).await.err().unwrap();
    assert_eq!((s, e["code"].as_str()), (StatusCode::CONFLICT, Some("use_jobs")), "{e}");
    assert!(e["detail"]["bytes"].as_u64().unwrap() > SYNC_MAX_DOWNLOAD_BYTES);
    assert_eq!(mock.ranges.reqs.load(SeqCst), 0, "nothing was read");
    let ok = run(&state, json!({ "source": "hosted_cells", "object_id": "920010", "n_pix": 32, "half_extent_kpc": 10.0, "depth_kpc": 20.0 })).await.unwrap();
    assert!(ok.provenance.unwrap()["bricked"]["bytes_in_view"].as_u64().unwrap() <= SYNC_MAX_DOWNLOAD_BYTES);
    assert!(mock.ranges.reqs.load(SeqCst) > 0);
}

#[tokio::test]
async fn tng300_icm_objects_route_to_live_tng_illustris_bundles_for_maps() {
    let mock = Mock::start().await;
    let raw_id = "tng300_sub1338052";
    let object_id = "icm-tng300_sub1338052";
    let bytes = bundle_bytes(4000, 1338052);
    let path = format!("/datasets/tanmay-starslab/tng-illustris-z0-web-0/resolve/main/{raw_id}/gas.cgs1");
    mock.files.lock().unwrap().insert(path, Arc::new(bytes.clone()));

    let state = mock.state("maps-tng300-icm-routing");
    let urls = candidate_urls(&state, object_id, raw_id).unwrap();
    assert_eq!(
        urls.first(),
        Some(&format!("{}tng-illustris-z0-web-0/resolve/main/{raw_id}/gas.cgs1", mock.prefix))
    );
    assert!(!urls.iter().any(|u| u.contains("icm-cells-0")));

    let sel = Selection { object_id: object_id.into(), raw_id: raw_id.into(), requested: "hosted_cells" };
    let pf = preflight_info(&state, &sel).await.unwrap();
    assert_eq!(pf.bytes, bytes.len() as u64);

    let got = run(
        &state,
        json!({ "source": "hosted_cells", "object_id": object_id, "field": "nH", "method": "column", "view": "face", "half_extent_kpc": 120.0, "n_pix": 64 }),
    )
    .await
    .unwrap();
    let want = direct_map(&bytes, "nH", "column", "face", 120.0, 64, [0.0; 3], 0.0);
    assert!(same_bits(&got.map.values, &want));

    let tngc_urls = candidate_urls(&state, "icm-tngc_h14258311", "tngc_h14258311").unwrap();
    assert_eq!(
        tngc_urls.first(),
        Some(&format!("{}icm-cells-0/resolve/main/tngc_h14258311/gas.cgs1", mock.prefix))
    );
    assert!(!tngc_urls.iter().any(|u| u.contains("tng-illustris-z0-web-0")));

    let simba_urls = candidate_urls(&state, "icm-simba100_c10_h12", "simba100_c10_h12").unwrap();
    assert_eq!(
        simba_urls.first(),
        Some(&format!("{}icm-cells-0/resolve/main/simba100_c10_h12/gas.cgs1", mock.prefix))
    );
    assert!(!simba_urls.iter().any(|u| u.contains("tng-illustris-z0-web-0")));
}

#[tokio::test]
async fn icm_cells_bricked_packs_preflight_and_render_maps() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = pack_world(20_000, 920099);
    let bundle = snap.to_cgs1_bytes().unwrap();
    let direct = |b: &[u8]| direct_map_depth(b, "nH", "column", "face", 25.0, 64, [0.0; 3], 0.0, Some(50.0));
    let cells = direct(&bundle);
    // SIMBA is particle data: its registry record, not the file, gives the kernel, and the packed
    // brick bound was written without it.
    let mut particles = snap.clone();
    particles.meta.gas_kernel = crate::hosted_raycast::hosted_gas_kernel("x/simba100_c10_h12/gas.cgsb");
    assert!(particles.meta.gas_kernel.is_some());
    let kernel = direct(&particles.to_cgs1_bytes().unwrap());
    assert!(!close_maps(&cells, &kernel), "the kernel must matter here");

    for raw in ["tngc_h0", "simba100_c10_h12"] {
        mock.put_pack_shard("icm-cells-0", raw, &snap, 256);
    }
    // Even if icm-atlas-web-0 has an old pack without brick_max_map_h_kpc, icm-cells-0 wins first.
    let old_dir = crate::test_temp::unique_test_dir("maps-pack-old-web0-tngc_h0");
    cgs_core::bricked::write_pack(&snap, &old_dir, 256).unwrap();
    let mut old_meta: Value = serde_json::from_slice(&std::fs::read(old_dir.join(cgs_core::bricked::META_FILE)).unwrap()).unwrap();
    old_meta["brick_max_map_h_kpc"] = json!([]);
    mock.files.lock().unwrap().insert(
        "/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main/tngc_h0/gas.cgsb.json".into(),
        Arc::new(serde_json::to_vec(&old_meta).unwrap()),
    );
    mock.files.lock().unwrap().insert(
        "/datasets/tanmay-starslab/icm-atlas-web-0/resolve/main/tngc_h0/gas.cgsb-idx".into(),
        Arc::new(std::fs::read(old_dir.join(cgs_core::bricked::INDEX_FILE)).unwrap()),
    );

    let state = mock.state("maps-icm-cells-bricked");
    let app = crate::build_router(state.clone());
    for (object_id, preset, want) in [("icm-tngc_h0", "halosight", &cells), ("icm-simba100_c10_h12", "kernel", &kernel)] {
        let (s, pf) = call_json(&app, "GET", &format!("/api/maps/hosted/preflight?object_id={object_id}"), Value::Null).await;
        assert_eq!(s, StatusCode::OK, "{object_id}: {pf}");
        assert_eq!(
            (pf["available"].clone(), pf["route"].clone(), pf["servable"].clone()),
            (json!(true), json!("bricked"), json!(true)),
            "{object_id}: {pf}"
        );
        assert!(pf["bricked"]["bricks_total"].as_u64().unwrap() > 0, "{object_id}: {pf}");

        let got = run(
            &state,
            json!({
                "source": "hosted_cells",
                "object_id": object_id,
                "field": "nH",
                "method": "column",
                "view": "face",
                "half_extent_kpc": 25.0,
                "depth_kpc": 50.0,
                "n_pix": 64
            }),
        )
        .await
        .unwrap_or_else(|e| panic!("{object_id}: {e:?}"));
        assert_eq!(got.settings["smoothing_preset"], preset, "{object_id}");
        let p = got.provenance.unwrap();
        assert_eq!(p["route"], "bricked", "{object_id}: {p}");
        assert!(p["bricked"]["bricks_used"].as_u64().unwrap() > 0, "{object_id}: {p}");
        assert!(got.map.values.iter().any(|v| v.is_finite()), "{object_id}");
        assert!(close_maps(&got.map.values, want), "{object_id}: differs from bundle map");
    }
}

#[tokio::test]
async fn provenance_propagates_support_capped_cells_and_maxmin_wide_coverage() {
    let mock = Mock::start().await;
    mock.put("910020", wide_kernel_bundle(910020));
    let app = crate::build_router(mock.state("maps-hosted-capped-prov"));

    // 1. Velocity-dispersion map still caps wide cells at 24 px; provenance must emit the real count.
    let sigma_body = json!({
        "source": "hosted_cells",
        "object_id": "910020",
        "field": "velsigma_los",
        "method": "weighted",
        "half_extent_kpc": 20.0,
        "n_pix": 64
    });
    let (s, j) = call_json(&app, "POST", "/api/maps/render", sigma_body.clone()).await;
    assert_eq!(s, StatusCode::OK, "{j}");
    let capped = j["support_capped_cells"].as_u64().unwrap();
    assert!(capped > 0, "expected capped cells for wide-kernel velsigma_los: {j}");
    assert_eq!(j["provenance"]["support_capped_cells"].as_u64(), Some(capped));

    // Export settings header carries the same provenance.support_capped_cells count.
    let mut export_body = sigma_body;
    export_body["format"] = "npy".into();
    let (s, h, _) = call(&app, "POST", "/api/maps/export", export_body).await;
    assert_eq!(s, StatusCode::OK);
    let settings: Value = serde_json::from_str(h.get("x-cgs-map-settings").unwrap().to_str().unwrap()).unwrap();
    assert_eq!(settings["provenance"]["support_capped_cells"].as_u64(), Some(capped));

    // 2. Hosted Fast maxip/minip on wide cells at fine pixels use coarse levels (0% blank, 0 capped).
    // Keep n_pix=128 (pixel ~0.078 kpc, cell >=50 kpc => >640 px) so MAP_BYTES_IN_FLIGHT stays tiny
    // alongside parallel 4096-px budget tests.
    for method in ["maxip", "minip"] {
        let body = json!({
            "source": "hosted_cells",
            "object_id": "910020",
            "field": "nH",
            "method": method,
            "half_extent_kpc": 5.0,
            "n_pix": 128
        });
        let (s, j) = call_json(&app, "POST", "/api/maps/render", body).await;
        assert_eq!(s, StatusCode::OK, "{method}: {j}");
        assert_eq!(j["support_capped_cells"].as_u64(), Some(0), "{method}");
        assert_eq!(j["provenance"]["support_capped_cells"].as_u64(), Some(0), "{method}");
        assert!(j["coarse_cells"].as_u64().unwrap() > 0, "{method} should take coarse levels");
        let vals = j["values"].as_array().unwrap();
        let blank = vals.iter().filter(|v| v.is_null()).count();
        assert_eq!(blank, 0, "{method} left {blank}/{} blank pixels", vals.len());
    }
}

#[tokio::test]
async fn ism_the_well_bundles_route_to_ism_the_well_web_0_for_maps() {
    let mock = Mock::start().await;
    let state = mock.state("maps-ism-the-well-routing");
    for raw_id in [
        "supernova_explosion_64_t29",
        "supernova_explosion_64_t58",
        "turbulence_gravity_cooling_rho4p45_Z1_T100_t49",
        "turbulence_gravity_cooling_rho44p5_Z0p1_T100_t49",
        "turbulence_gravity_cooling_rho0p445_Z1_T1000_t49",
        "wibking_mhd570_solar_circle",
        "wibking_hydro1000_solar_circle",
        "cosmicgrain_cg10_z0",
        "bundle_dhandha_m57_s1000",
        "bundle_dhandha_s57_s1000",
    ] {
        let want = format!("{}ism-the-well-web-0/resolve/main/{raw_id}/gas.cgs1", mock.prefix);
        for object_id in [format!("ism-{raw_id}"), raw_id.to_string()] {
            let urls = candidate_urls(&state, &object_id, raw_id).unwrap();
            assert_eq!(urls.first(), Some(&want), "{object_id}: {urls:?}");
            assert!(!urls.iter().any(|u| u.contains("ism-atlas-3d")), "{object_id}: {urls:?}");
            assert!(!urls.iter().any(|u| u.contains("cgm-")), "{object_id}: {urls:?}");
        }
    }
}

#[test]
fn r4_maps_hosted_rejects_disallowed_object_ids_and_invalid_footprint() {
    for bad_id in [".", "cgm-.", "%2e%2e", "cgm-1&foo=bar", "cgm-1\u{0007}"] {
        let r = req(json!({ "source": "hosted_cells", "object_id": bad_id }));
        let err = select(&r).unwrap_err();
        assert_eq!(err.status, StatusCode::BAD_REQUEST, "id={bad_id:?}");
        assert_eq!(err.code, "invalid_object_id", "id={bad_id:?}");
    }

    assert_eq!(footprint_vs_cutout([f64::NAN, 0.0, 0.0], 50.0, 50.0, 50.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([f64::INFINITY, 0.0, 0.0], 50.0, 50.0, 50.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], -1.0, 50.0, 50.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, f64::NAN, 50.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, 50.0, f64::NAN, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, 50.0, -5.0, 400.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, 50.0, 50.0, -10.0), (true, true));
    assert_eq!(footprint_vs_cutout([0.0; 3], 50.0, 50.0, f64::INFINITY, 400.0), (false, false));
}

#[tokio::test]
async fn r4_maps_hosted_candidate_urls_ignores_unconfined_resolved_entry() {
    let mock = Mock::start().await;
    let state = mock.state("maps-r4-confined-resolved");
    let raw_id = "919903";
    let key = resolved_key(&state, raw_id);
    lock(resolved()).insert(
        key.clone(),
        "https://evil.example/datasets/tanmay-starslab/919903/gas.cgs1".to_string(),
    );
    let urls = candidate_urls(&state, "cgm-919903", raw_id).unwrap();
    let sel = Selection {
        object_id: "cgm-919903".to_string(),
        raw_id: raw_id.to_string(),
        requested: "hosted_cells",
    };
    assert!(peek_cached(&state, &sel).await.is_none());
    lock(resolved()).remove(&key);
    assert!(
        urls.iter().all(|u| u.starts_with(&mock.prefix)),
        "unconfined URL leaked into candidates: {urls:?}"
    );
}

#[tokio::test]
async fn r4_maps_hosted_preflight_evicts_corrupt_cached_bundle_and_blocks_symlink() {
    let mock = Mock::start().await;
    let state = mock.state("maps-r4-corrupt-preflight");

    // 1. Corrupt/partial cached gas.cgs1 + sidecar is evicted by preflight instead of reporting cached=true
    let raw_corrupt = "919901";
    let sel_corrupt = Selection {
        object_id: format!("cgm-{raw_corrupt}"),
        raw_id: raw_corrupt.to_string(),
        requested: "hosted_cells",
    };
    let corrupt_path = state
        .cache
        .root()
        .join(format!("hf/{SHARD}/resolve/main/{raw_corrupt}/gas.cgs1"));
    std::fs::create_dir_all(corrupt_path.parent().unwrap()).unwrap();
    std::fs::write(&corrupt_path, b"CGS1partial").unwrap();
    let sidecar = cgs_core::atlas::cache_meta_sidecar_path(&corrupt_path).unwrap();
    std::fs::write(&sidecar, br#"{"etag":"\"abc\""}"#).unwrap();

    let err = preflight_info(&state, &sel_corrupt).await.err().unwrap();
    assert_eq!(err.status, StatusCode::NOT_FOUND);
    assert!(!corrupt_path.exists(), "corrupt cached bundle must be evicted");
    assert!(!sidecar.exists(), "corrupt cached sidecar must be evicted");

    // When upstream serves a healthy copy, preflight recovers with cached=false
    let good = mock.put(raw_corrupt, bundle_bytes(100, 919901));
    let pf = preflight_info(&state, &sel_corrupt).await.unwrap();
    assert!(!pf.cached);
    assert_eq!(pf.bytes, good.len() as u64);

    // 2. Symlink placed inside cache root pointing outside is refused without reading target
    #[cfg(unix)]
    {
        use std::os::unix::fs::symlink;
        let raw_sym = "919902";
        let sel_sym = Selection {
            object_id: format!("cgm-{raw_sym}"),
            raw_id: raw_sym.to_string(),
            requested: "hosted_cells",
        };
        let outside = crate::test_temp::unique_test_dir("maps-r4-outside").join("secret.cgs1");
        std::fs::create_dir_all(outside.parent().unwrap()).unwrap();
        std::fs::write(&outside, bundle_bytes(50, 919902)).unwrap();
        let sym_path = state
            .cache
            .root()
            .join(format!("hf/{SHARD}/resolve/main/{raw_sym}/gas.cgs1"));
        std::fs::create_dir_all(sym_path.parent().unwrap()).unwrap();
        symlink(&outside, &sym_path).unwrap();

        let pf_err = preflight_info(&state, &sel_sym).await.err().unwrap();
        assert_eq!(pf_err.status, StatusCode::FORBIDDEN);
        assert_eq!(pf_err.code, "unsafe_cache_path");

        let url = format!("{}{SHARD}/resolve/main/{raw_sym}/gas.cgs1", mock.prefix);
        let load_err = load_one(&state, &sel_sym.object_id, &url, &Prog::new())
            .await
            .err()
            .unwrap();
        assert_eq!(load_err.detail["reason"], "unsafe_cache_path");
        assert!(std::fs::symlink_metadata(&sym_path).is_ok());
        assert!(outside.exists());
    }
}

/// `m^3` cells of side `box / m`, each eighth of them split in eight, all at one density, with the
/// stored centres times `stretch`.
fn grid_world(m: usize, box_kpc: f64, stretch: f64) -> GasSnapshot {
    let mut cells = Vec::new();
    for i in 0..m * m * m {
        let side = box_kpc / m as f64;
        let c = [i % m, i / m % m, i / (m * m)].map(|k| (k as f64 + 0.5) * side - 0.5 * box_kpc);
        if stretch == 1.0 && i % 8 == 3 {
            cells.extend((0..8).map(|k| ([0, 1, 2].map(|a| c[a] + 0.25 * side * if k >> a & 1 == 1 { 1.0 } else { -1.0 }), 0.5 * side)));
        } else {
            cells.push((c.map(|v| v * stretch), side));
        }
    }
    let mut s = GasSnapshot::generate_synthetic_cgm(cells.len(), 7);
    s.meta.format = SimFormat::AthenaPP;
    s.meta.box_size_kpc = box_kpc;
    s.meta.rvir_kpc = 0.5 * box_kpc;
    (s.meta.redshift, s.meta.periodic, s.meta.vsys_kms) = (0.0, false, Some([0.0; 3]));
    for (i, (c, side)) in cells.into_iter().enumerate() {
        (s.x_kpc[i], s.y_kpc[i], s.z_kpc[i], s.hsml_kpc[i]) = (c[0] as f32, c[1] as f32, c[2] as f32, side as f32);
        s.nh_cm3[i] = 1.0;
        s.mass_msun[i] = (3.2518e7 * side.powi(3)) as f32;
    }
    s
}

/// Hosted grids take the record of their suite and are drawn as boxes, from a bundle and from a pack,
/// Fast and Exact, and every export names the method. A box of one density is flat.
#[tokio::test]
async fn hosted_grids_are_drawn_as_boxes() {
    let _g = BRICKED_LOCK.lock().await;
    let mock = Mock::start().await;
    let snap = grid_world(24, 0.512, 1.0);
    mock.put_shard("ism-tigress-web-0", "tigress_r8_4pc_s0240_midplane", snap.to_cgs1_bytes().unwrap());
    mock.put_pack_shard("ism-tigress-web-0", "tigress_r8_4pc_s0280_midplane", &snap, 64);
    mock.put_shard("ism-the-well-web-0", "supernova_explosion_64_t29", grid_world(24, 0.06, 24.0 / 23.0).to_cgs1_bytes().unwrap());
    mock.put_shard("ism-silcc-web-0", "silcc_s100_swrc_s2000", snap.to_cgs1_bytes().unwrap());
    let state = mock.state("maps-hosted-grid");
    let body = |id: &str, half: f64, more: Value| {
        let mut b = json!({ "source": "hosted_cells", "object_id": format!("ism-{id}"), "n_pix": 77, "half_extent_kpc": half });
        b.as_object_mut().unwrap().extend(more.as_object().unwrap().clone());
        b
    };
    for more in [json!({}), json!({ "deposition": "exact_cubic" }), json!({ "depth_kpc": 0.1, "center_shift_kpc": [0.01, 0.02, 0.03] })] {
        for (id, half) in [("tigress_r8_4pc_s0240_midplane", 0.2), ("tigress_r8_4pc_s0280_midplane", 0.05), ("supernova_explosion_64_t29", 0.03)] {
            let depth: f64 = if id.starts_with("super") { 0.06 } else { 0.512 };
            let more = if id.starts_with("super") && more["depth_kpc"].is_number() { json!({}) } else { more.clone() };
            let r = run(&state, body(id, half, more.clone())).await.unwrap_or_else(|e| panic!("{id}: {e:?}"));
            assert_eq!((r.map.deposition.as_str(), &r.settings["smoothing_preset"]), ("grid_cells_exact", &json!("none")), "{id}");
            assert!(r.map.max - r.map.min < 1e-6, "{id} {more}: {} {}", r.map.min, r.map.max);
            let path = more["depth_kpc"].as_f64().unwrap_or(depth);
            assert!((r.map.max - (path * 3.0856775814913673e21).log10()).abs() < 2e-6, "{id}: {}", r.map.max);
        }
    }
    let p = run(&state, body("tigress_r8_4pc_s0280_midplane", 0.05, json!({ "depth_kpc": 0.05 }))).await.unwrap().provenance.unwrap();
    assert!(p["route"] == "bricked" && bricks(&p).0 < bricks(&p).1 / 2, "{p}");
    let tilted = run(&state, body("tigress_r8_4pc_s0280_midplane", 0.05, json!({ "depth_kpc": 0.05, "inclination_deg": 30.0 }))).await.unwrap();
    assert_eq!(tilted.map.deposition, "grid_cells_tilted");
    assert!(tilted.map.max - tilted.map.min < 1e-6 && (tilted.map.max - (0.05 * 3.0856775814913673e21_f64).log10()).abs() < 2e-6);

    // the one object whose cells are not cubes, and a preset, keep the kernel and say why
    let round = run(&state, body("silcc_s100_swrc_s2000", 0.2, json!({}))).await.unwrap();
    assert!(round.map.deposition == "fast" && round.settings["deposition_reason"].as_str().unwrap().contains("shorter in z"));
    assert!(round.map.max - round.map.min > 0.05, "round kernels leave dots: {}", round.map.max - round.map.min);
    let temet = run(&state, body("tigress_r8_4pc_s0240_midplane", 0.2, json!({ "smoothing_preset": "temet" }))).await.unwrap();
    assert!(temet.map.deposition == "fast" && temet.settings["smoothing_preset"] == "temet" && temet.settings["deposition_reason"].is_string());

    let app = crate::build_router(state);
    for (id, card) in [("tigress_r8_4pc_s0240_midplane", "DEPOSIT = 'grid_cells_exact'"), ("silcc_s100_swrc_s2000", "DEPWHY  = '")] {
        let (s, _, bytes) = call(&app, "POST", "/api/maps/fits", body(id, 0.2, json!({}))).await;
        assert!(s == StatusCode::OK && String::from_utf8_lossy(&bytes[..2880 * 2]).contains(card), "{id}: {card}");
    }
    for fmt in ["png", "npy"] {
        let (s, h, text) = call(&app, "POST", "/api/maps/export", body("tigress_r8_4pc_s0240_midplane", 0.2, json!({ "format": fmt }))).await;
        assert!(s == StatusCode::OK, "{fmt}: {}", String::from_utf8_lossy(&text[..text.len().min(300)]));
        let settings: Value = serde_json::from_str(h.get("x-cgs-map-settings").unwrap().to_str().unwrap()).unwrap();
        assert_eq!(settings["deposition"], "grid_cells_exact", "{fmt}");
    }
}

// Multi-Sim Compare: both sides are the hosted cells themselves, and no cells means no comparison
#[tokio::test]
async fn compare_draws_the_hosted_cells_and_refuses_the_rest() {
    use cgs_core::multisim_compare::{compare_two_snapshots, meta_from_loaded_snapshot, MultiSimCompareRequest};
    let mock = Mock::start().await;
    let bytes = [mock.put("910071", bundle_bytes(5000, 910071)), mock.put("910072", bundle_bytes(3000, 910072))];
    let app = crate::build_router(mock.state("compare-hosted"));
    let body = |a: &str, b: &str, r200: f64| {
        json!({ "sim_a": { "id": a, "name": "A", "suite": "TNG50-1", "r200c_kpc": r200 },
                "sim_b": { "id": b, "name": "B", "suite": "SIMBA-100", "r200c_kpc": 200.0 },
                "field": "T", "grid_size": 48 })
    };
    let ask = body("cgm-910071", "cgm-910072", 200.0);
    let (status, got) = call_json(&app, "POST", "/api/compare/multisim", ask.clone()).await;
    assert_eq!(status, StatusCode::OK, "{got}");

    let r: MultiSimCompareRequest = serde_json::from_value(ask).unwrap();
    let snaps = bytes.map(|b| {
        let mut snap = GasSnapshot::from_cgs1_bytes(&b, "direct".into()).unwrap();
        snap.apply_eeos_cold_phase(); // as the bundles of a hosted object are read
        snap
    });
    let (ma, mb) = (meta_from_loaded_snapshot(&snaps[0], "", &r.sim_a), meta_from_loaded_snapshot(&snaps[1], "", &r.sim_b));
    // through text, as the answer went
    let want = serde_json::to_string(&compare_two_snapshots(&snaps[0], ma, &snaps[1], mb, &r)).unwrap();
    let want: Value = serde_json::from_str(&want).unwrap();
    for key in ["map_a", "map_b", "residual_map", "scorecard", "radial_profiles", "phase_diff"] {
        assert_eq!(got[key], want[key], "{key} is not what the hosted cells give");
    }
    assert_eq!((got["sim_a"]["num_cells"].as_u64(), got["sim_b"]["num_cells"].as_u64()), (Some(5000), Some(3000)));
    assert_eq!((got["sim_a"]["suite"].as_str(), got["sim_a"]["is_active_snapshot"].as_bool()), (Some("TNG50-1"), Some(false)));
    let csv = got["csv_summary"].as_str().unwrap();
    assert!(csv.contains("cgm-910071") && csv.contains("5000 real gas cells"), "{csv}");

    for (a, r200, want_status, code) in [
        ("cgm-910079", 200.0, StatusCode::NOT_FOUND, "bundle_not_found"),
        ("cgm-910071", 330.0, StatusCode::UNPROCESSABLE_ENTITY, "out_of_region"),
    ] {
        let (status, j) = call_json(&app, "POST", "/api/compare/multisim", body(a, "cgm-910072", r200)).await;
        assert_eq!((status, j["code"].as_str()), (want_status, Some(code)), "{j}");
        assert!(j["map_a"].is_null());
    }
    // asked by id alone: named by its id, and what the cells do not hold is null
    let ids = json!({ "sim_a": { "id": "cgm-910071" }, "sim_b": { "id": "cgm-910072" }, "grid_size": 48 });
    let (status, j) = call_json(&app, "POST", "/api/compare/multisim", ids).await;
    assert_eq!((status, j["sim_a"]["name"].as_str()), (StatusCode::OK, Some("cgm-910071")), "{j}");
    assert!(j["sim_a"]["mstar_msun"].is_null() && j["sim_a"]["sfr_msun_yr"].is_null());
    // wider than the 400 kpc cutout: the missing gas must not count as empty space
    for (key, value) in [("half_extent_r200", 2.5), ("half_extent_kpc", 1000.0)] {
        let mut wide = body("cgm-910071", "cgm-910072", 200.0);
        wide[key] = json!(value);
        wide["scale_mode"] = json!(if key == "half_extent_kpc" { "physical" } else { "virial" });
        let (status, j) = call_json(&app, "POST", "/api/compare/multisim", wide).await;
        assert_eq!((status, j["code"].as_str()), (StatusCode::UNPROCESSABLE_ENTITY, Some("out_of_region")), "{key}: {j}");
    }
}

#[tokio::test]
async fn a_rate_limited_map_download_says_how_long_the_host_stays_closed() {
    let mock = Mock::start().await;
    let state = mock.state("maps-hosted-rate-limit");
    mock.put("910090", bundle_bytes(3000, 910090));
    *mock.mode.lock().unwrap() = Mode::Status(429);
    for first in [true, false] {
        let (s, e) = run(&state, json!({ "source": "hosted_cells", "object_id": "910090", "n_pix": 32 })).await.err().unwrap();
        assert_eq!((s, e["code"].as_str()), (StatusCode::BAD_GATEWAY, Some("bundle_download_failed")), "{e}");
        assert!((50..=60).contains(&e["detail"]["retry_after_s"].as_u64().unwrap()), "{e}");
        assert_eq!(e["detail"]["http_status"], if first { 429 } else { 503 }, "{e}");
        assert_eq!(mock.gets.load(SeqCst), 0, "the size check was refused, so no download starts");
    }
}

#[tokio::test]
async fn fits_export_writes_the_cells_of_a_hosted_object() {
    let mock = Mock::start().await;
    mock.put("910077", bundle_bytes(6000, 910077));
    let app = crate::build_router(mock.state("maps-hosted-fits-export"));
    let post = |uri: &'static str, id: &str| {
        let body = json!({ "object_id": id, "scale": "cgm", "suite": "TNG50-1", "field": "nH", "nx": 16, "ny": 16, "grid_n": 16 });
        let req = axum::http::Request::post(uri)
            .header(axum::http::header::CONTENT_TYPE, "application/json")
            .body(axum::body::Body::from(body.to_string()))
            .unwrap();
        let app = app.clone();
        async move {
            let resp = app.oneshot(req).await.unwrap();
            (resp.status(), resp.into_body().collect().await.unwrap().to_bytes())
        }
    };
    for uri in ["/api/export/fits-2d", "/api/export/fits-cube"] {
        let (status, bytes) = post(uri, "cgm-910077").await;
        assert_eq!(status, StatusCode::OK, "{uri}: {}", String::from_utf8_lossy(&bytes));
        let head = String::from_utf8_lossy(&bytes[..2880 * 2]);
        assert!(head.starts_with("SIMPLE"), "{uri}");
        assert!(head.contains("hosted_cells") && head.contains("cgm-910077"), "{uri} names its source: {head}");
        let (status, _) = post(uri, "cgm-910078").await;
        assert_eq!(status, StatusCode::NOT_FOUND, "{uri}: an object without published cells");
    }
}
