//! Field maps drawn from the real hosted gas cells (`source = hosted_cells` of `/api/maps/*`).
//!
//! An object id becomes its CGS1 bundle (same candidate URLs, disk cache and parsed-snapshot LRU
//! as `/api/hosted/raycast`), the existing map kernels run on it unchanged, and the answer says how
//! fine the cells really are (`provenance`). One load per object at a time: concurrent requests
//! wait on the same download and parse, and a client that goes away does not stop it.

use crate::routes_hosted::{
    apply_hf_token_if_hub, cached_sha256, confined_file_len, confined_upstream_url,
    ensure_confined_cache_file, fetch_and_cache_to_disk_capped_with_client, is_sha256_hex,
    part_paths_for_dest, record_cached_sha256, remove_confined_if_exists, safe_join_relative,
};
use crate::{hosted_raycast, maps_api::MapRenderRequest, AppState, LoadedSnapshot};
use axum::{
    extract::{Query, State},
    http::{header, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{GasSnapshot, SimFormat, SpatialIndex};
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};

pub(crate) const SOURCES: [&str; 3] = ["cube", "hosted_cells", "auto"];
const MIB: u64 = 1 << 20;
/// Pixel side cap for hosted maps when `CGS_MAX_MAP_PIX` is not set.
pub(crate) const HOSTED_MAX_PIX_DEFAULT: usize = 4096;
/// A sync `/render` or `/export` may download at most this much; larger bundles go through jobs.
pub(crate) const SYNC_MAX_DOWNLOAD_BYTES: u64 = 16 * MIB;
/// Bytes per gas cell in a CGS1 v4 bundle (21 f32 columns), for estimates from a file size.
const BYTES_PER_CELL: u64 = 84;
const ASSUMED_DOWNLOAD_BYTES_PER_S: f64 = 20.0e6;
const EST_S_PER_MCELL: f64 = 0.5;

fn env_u64(name: &str, default: u64) -> u64 {
    std::env::var(name).ok().and_then(|v| v.trim().parse::<u64>().ok()).filter(|v| *v > 0).unwrap_or(default)
}

/// Largest bundle file served from memory (`CGS_HOSTED_CELLS_MAX_MB`, default 512).
pub(crate) fn max_inmem_bytes() -> u64 {
    env_u64("CGS_HOSTED_CELLS_MAX_MB", 512) * MIB
}

/// Download idle timeout in seconds (no new bytes) before a request answers 504 (`CGS_HOSTED_CELLS_DOWNLOAD_TIMEOUT_S`, default 120).
pub(crate) fn download_timeout_s() -> u64 {
    env_u64("CGS_HOSTED_CELLS_DOWNLOAD_TIMEOUT_S", 120)
}

/// Per-chunk HTTP client read timeout for hosted-map bundle downloads. Always exceeds
/// `download_timeout_s()` so stalled transfers trigger 504 `bundle_download_timeout` and continue
/// in the background instead of aborting early with 502 `bundle_download_failed`.
pub(crate) fn client_read_timeout() -> Duration {
    Duration::from_secs(download_timeout_s().saturating_add(30))
        .max(crate::routes_hosted::HOSTED_HTTP_READ_TIMEOUT)
}

/// Side cap for hosted maps: `CGS_MAX_MAP_PIX` when set (it wins), else 4096.
pub(crate) fn hosted_max_pix() -> usize {
    if std::env::var("CGS_MAX_MAP_PIX").is_ok() {
        cgs_core::maps::api_max_map_pix()
    } else {
        HOSTED_MAX_PIX_DEFAULT
    }
}

// ---------------------------------------------------------------------------------------------
// errors

/// A contract error: `{"error": sentence, "code": snake_case, "detail": {...}}`.
#[derive(Clone, Debug)]
pub(crate) struct HostedErr {
    pub status: StatusCode,
    pub code: &'static str,
    pub msg: String,
    pub detail: Value,
    pub retry_after_s: Option<u64>,
}

impl HostedErr {
    pub(crate) fn new(status: StatusCode, code: &'static str, msg: impl Into<String>, detail: Value) -> Self {
        Self { status, code, msg: msg.into(), detail, retry_after_s: None }
    }
    pub(crate) fn body(&self) -> Value {
        json!({ "error": self.msg, "code": self.code, "detail": self.detail })
    }
    pub(crate) fn into_response(self) -> Box<Response> {
        let mut r = (self.status, Json(self.body())).into_response();
        if let Some(s) = self.retry_after_s {
            if let Ok(v) = HeaderValue::from_str(&s.to_string()) {
                r.headers_mut().insert(header::RETRY_AFTER, v);
            }
        }
        Box::new(r)
    }
    pub(crate) fn too_large(object_id: &str, bytes: u64) -> Self {
        Self::new(
            StatusCode::PAYLOAD_TOO_LARGE,
            "bundle_too_large_use_bricked",
            format!("The real cells of {object_id} are too large to hold in memory ({} MiB); use the cube preview", bytes / MIB),
            json!({ "object_id": object_id, "bytes": bytes, "max_bundle_bytes_inmem": max_inmem_bytes() }),
        )
    }
    fn not_found(object_id: &str) -> Self {
        Self::new(
            StatusCode::NOT_FOUND,
            "bundle_not_found",
            format!("No real cells are hosted for {object_id}"),
            json!({ "object_id": object_id }),
        )
    }
    fn download_failed(object_id: &str, http_status: u16, reason: &str, msg: String) -> Self {
        let mut e = Self::new(
            StatusCode::BAD_GATEWAY,
            "bundle_download_failed",
            msg,
            json!({ "object_id": object_id, "http_status": http_status, "retry_after_s": 5, "reason": reason }),
        );
        e.retry_after_s = Some(5);
        e
    }
    /// Name the time until the host of `url` is asked again, when its circuit is open.
    fn retry_when_open(mut self, state: &AppState, url: &str) -> Self {
        if let Some(wait) = state.circuit_breaker.open_for(&crate::cache::extract_url_host(url)) {
            let s = wait.as_secs_f64().ceil() as u64;
            self.retry_after_s = Some(s);
            self.detail["retry_after_s"] = s.into();
        }
        self
    }
}

pub(crate) fn too_large_err(object_id: &str, bytes: u64) -> HostedErr {
    HostedErr::too_large(object_id, bytes)
}

pub(crate) fn use_jobs_err(object_id: &str, bytes: u64) -> HostedErr {
    HostedErr::new(
        StatusCode::CONFLICT,
        "use_jobs",
        format!("The real cells of {object_id} are not on this server yet ({} MiB); start a job with POST /api/maps/jobs", bytes.div_ceil(MIB)),
        json!({ "preflight_url": format!("/api/maps/hosted/preflight?object_id={object_id}"), "bytes": bytes }),
    )
}

/// FITS cards `SOURCE OBJID BSHA256 NCELLS CELLP50 PIXKPC FINERCEL` from a provenance block
/// (nothing for a map that is not from hosted cells).
pub(crate) fn fits_cards(p: &Value) -> Vec<(String, String)> {
    if p["source"] != "hosted_cells" {
        return Vec::new();
    }
    let num = |v: &Value| v.as_f64().map_or_else(String::new, |x| format!("{x:.6e}"));
    vec![
        ("SOURCE".into(), "hosted_cells".into()),
        ("OBJID".into(), p["object_id"].as_str().unwrap_or("").into()),
        ("BSHA256".into(), p["bundle_sha256"].as_str().unwrap_or("").into()),
        ("NCELLS".into(), p["n_cells_total"].to_string()),
        ("CELLP50".into(), num(&p["cell_support_kpc"]["p50"])),
        ("PIXKPC".into(), num(&p["pixel_kpc"])),
        ("FINERCEL".into(), if p["finer_than_cells"] == true { "T" } else { "F" }.into()),
    ]
}

// ---------------------------------------------------------------------------------------------
// request selection

/// A request that asks for the real cells of one hosted object.
#[derive(Clone, Debug)]
pub(crate) struct Selection {
    pub object_id: String,
    pub raw_id: String,
    /// The `source` the client sent (`hosted_cells` or `auto`).
    pub requested: &'static str,
}

/// `Ok(None)` when the request is served from the server snapshot (no `source`, `cube`, or `auto`
/// without an `object_id`).
pub(crate) fn select(req: &MapRenderRequest) -> Result<Option<Selection>, HostedErr> {
    let Some(src) = req.source.as_deref() else { return Ok(None) };
    let src = src.trim().to_ascii_lowercase();
    let requested = match src.as_str() {
        "cube" => return Ok(None),
        "hosted_cells" => "hosted_cells",
        "auto" => "auto",
        other => {
            return Err(HostedErr::new(
                StatusCode::BAD_REQUEST,
                "invalid_source",
                format!("Unsupported source '{other}' ({})", SOURCES.join(", ")),
                json!({ "sources": SOURCES }),
            ))
        }
    };
    let object_id = req.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty());
    let Some(object_id) = object_id else {
        if requested == "auto" {
            return Ok(None);
        }
        return Err(HostedErr::new(StatusCode::UNPROCESSABLE_ENTITY, "missing_object_id", "source hosted_cells needs an object_id", json!({})));
    };
    let raw_id = hosted_raycast::normalize_hosted_object_id(object_id)
        .map_err(|m| HostedErr::new(StatusCode::BAD_REQUEST, "invalid_object_id", m, json!({ "object_id": object_id })))?;
    // bundles hold gas only
    let particle = req.particle.as_deref().unwrap_or("gas").trim().to_ascii_lowercase();
    let bad = std::iter::once(particle)
        .chain(req.particle_types.iter().flatten().map(|p| p.trim().to_ascii_lowercase()))
        .find(|p| p != "gas");
    if let Some(requested_type) = bad {
        return Err(HostedErr::new(
            StatusCode::UNPROCESSABLE_ENTITY,
            "particle_type_unavailable",
            format!("The hosted cells hold gas only, not {requested_type}"),
            json!({ "requested": requested_type, "available": ["gas"] }),
        ));
    }
    Ok(Some(Selection { object_id: object_id.to_string(), raw_id, requested }))
}

// ---------------------------------------------------------------------------------------------
// stages (job progress)

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum St {
    Pending,
    Running,
    Done,
    Skipped,
}

const STAGE_NAMES: [&str; 4] = ["download", "parse", "render", "encode"];
const STAGE_BANDS: [f64; 4] = [0.50, 0.10, 0.38, 0.02];
const STAGE_KINDS: [&str; 4] = ["measured", "estimated", "estimated", "none"];

struct StagesInner {
    st: [St; 4],
    started: [Option<Instant>; 4],
    bytes_done: u64,
    bytes_total: u64,
    est_s: [f64; 4],
    last: f64,
}

/// Progress of the four stages of a hosted-cell job.
pub(crate) struct Stages(Mutex<StagesInner>);

impl Stages {
    pub(crate) fn new(est_parse_s: f64, est_render_s: f64) -> Arc<Self> {
        Arc::new(Self(Mutex::new(StagesInner {
            st: [St::Pending; 4],
            started: [None; 4],
            bytes_done: 0,
            bytes_total: 0,
            est_s: [0.0, est_parse_s.max(0.05), est_render_s.max(0.05), 0.0],
            last: 0.0,
        })))
    }
    fn lock(&self) -> std::sync::MutexGuard<'_, StagesInner> {
        self.0.lock().unwrap_or_else(|p| p.into_inner())
    }
    pub(crate) fn begin(&self, i: usize) {
        let mut g = self.lock();
        if g.st[i] == St::Pending {
            g.st[i] = St::Running;
            g.started[i] = Some(Instant::now());
        }
    }
    pub(crate) fn finish(&self, i: usize) {
        let mut g = self.lock();
        g.st[i] = St::Done;
    }
    pub(crate) fn skip(&self, i: usize) {
        let mut g = self.lock();
        if matches!(g.st[i], St::Pending | St::Running) {
            g.st[i] = St::Skipped;
        }
    }
    pub(crate) fn set_bytes(&self, done: u64, total: u64) {
        let mut g = self.lock();
        g.bytes_done = done.max(g.bytes_done);
        g.bytes_total = total;
    }
    /// Copy the state of a shared load into this job.
    fn mirror(&self, p: &Prog) {
        let (phase, bytes_done, bytes_total, _, download_skipped) = p.snapshot();
        match phase {
            PH_DOWNLOAD => {
                self.begin(0);
                self.set_bytes(bytes_done, bytes_total);
            }
            PH_PARSE => {
                if download_skipped {
                    self.skip(0);
                } else {
                    self.set_bytes(bytes_total, bytes_total);
                    self.finish(0);
                }
                self.begin(1);
            }
            _ => {}
        }
    }
    fn stage_progress(g: &StagesInner, i: usize) -> f64 {
        match g.st[i] {
            St::Done => 1.0,
            St::Pending | St::Skipped => 0.0,
            St::Running if i == 0 => {
                if g.bytes_total > 0 {
                    (g.bytes_done as f64 / g.bytes_total as f64).min(1.0)
                } else {
                    0.0
                }
            }
            St::Running => {
                let e = g.started[i].map_or(0.0, |s| s.elapsed().as_secs_f64());
                (e / g.est_s[i].max(1e-3)).min(0.95)
            }
        }
    }
    /// `(current stage, stages array, overall progress)`. Progress is monotone, mapped from fixed
    /// bands over the stages that are not skipped, and 1 only when every one of them is done.
    pub(crate) fn view(&self) -> (Option<&'static str>, Value, f64) {
        let mut g = self.lock();
        let (mut num, mut den) = (0.0, 0.0);
        let mut running = None;
        let mut stages = Vec::with_capacity(4);
        for i in 0..4 {
            let p = Self::stage_progress(&g, i);
            if g.st[i] != St::Skipped {
                num += STAGE_BANDS[i] * p;
                den += STAGE_BANDS[i];
            }
            if g.st[i] == St::Running && running.is_none() {
                running = Some(STAGE_NAMES[i]);
            }
            let state = match g.st[i] {
                St::Pending => "pending",
                St::Running => "running",
                St::Done => "done",
                St::Skipped => "skipped",
            };
            let mut s = json!({ "name": STAGE_NAMES[i], "state": state });
            if matches!(g.st[i], St::Running | St::Done) {
                s["progress"] = json!(p);
                s["kind"] = json!(STAGE_KINDS[i]);
            }
            if i == 0 && matches!(g.st[i], St::Running | St::Done) {
                s["bytes_done"] = json!(g.bytes_done);
                s["bytes_total"] = json!(g.bytes_total);
            }
            stages.push(s);
        }
        let raw = if den > 0.0 { num / den } else { 1.0 };
        let all_done = g.st.iter().all(|s| matches!(s, St::Done | St::Skipped));
        let p = if all_done { 1.0 } else { raw.min(0.999) }.max(g.last);
        g.last = p;
        (running, Value::Array(stages), p)
    }
}

// ---------------------------------------------------------------------------------------------
// bundle load: one flight per object

const PH_DOWNLOAD: u8 = 0;
const PH_PARSE: u8 = 1;
const PH_DONE: u8 = 2;

struct ProgState {
    phase: u8,
    bytes_done: u64,
    bytes_total: u64,
    /// Bumped whenever `bytes_done` or `phase` changes so waiters reset their idle timer on any real progress.
    progress_seq: u64,
    download_skipped: bool,
    active_gen: u64,
    polling_gen: Option<u64>,
}

/// Shared progress of one load.
struct Prog {
    inner: Mutex<ProgState>,
    notify: tokio::sync::Notify,
}

impl Prog {
    fn new() -> Arc<Self> {
        Arc::new(Self {
            inner: Mutex::new(ProgState {
                phase: PH_DOWNLOAD,
                bytes_done: 0,
                bytes_total: 0,
                progress_seq: 0,
                download_skipped: false,
                active_gen: 0,
                polling_gen: None,
            }),
            notify: tokio::sync::Notify::new(),
        })
    }

    fn lock_state(&self) -> std::sync::MutexGuard<'_, ProgState> {
        self.inner.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn snapshot(&self) -> (u8, u64, u64, u64, bool) {
        let g = self.lock_state();
        (g.phase, g.bytes_done, g.bytes_total, g.progress_seq, g.download_skipped)
    }

    /// Reset phase and byte counters before attempting another candidate URL.
    fn reset_for_attempt(&self) {
        {
            let mut g = self.lock_state();
            g.phase = PH_DOWNLOAD;
            g.bytes_done = 0;
            g.bytes_total = 0;
            g.download_skipped = false;
            g.active_gen += 1;
            g.polling_gen = None;
            g.progress_seq += 1;
        }
        self.notify.notify_waiters();
    }

    fn start_download(&self, total: u64) -> u64 {
        let dl_gen = {
            let mut g = self.lock_state();
            g.phase = PH_DOWNLOAD;
            g.bytes_done = 0;
            g.bytes_total = total;
            g.download_skipped = false;
            g.active_gen += 1;
            let dl_gen = g.active_gen;
            g.polling_gen = Some(dl_gen);
            g.progress_seq += 1;
            dl_gen
        };
        self.notify.notify_waiters();
        dl_gen
    }

    fn stop_polling(&self, dl_gen: u64) {
        let mut g = self.lock_state();
        if g.polling_gen == Some(dl_gen) {
            g.polling_gen = None;
        }
    }

    fn set_bytes_done_for(&self, dl_gen: u64, n: u64) {
        let changed = {
            let mut g = self.lock_state();
            if g.polling_gen == Some(dl_gen) && g.phase == PH_DOWNLOAD && n > g.bytes_done {
                g.bytes_done = n;
                g.progress_seq += 1;
                true
            } else {
                false
            }
        };
        if changed {
            self.notify.notify_waiters();
        }
    }

    fn finish_download(&self, bytes: u64, skipped: bool) {
        let changed = {
            let mut g = self.lock_state();
            g.polling_gen = None;
            if skipped {
                g.download_skipped = true;
            }
            g.bytes_total = bytes;
            if bytes != g.bytes_done {
                g.bytes_done = bytes;
                g.progress_seq += 1;
                true
            } else {
                false
            }
        };
        if changed {
            self.notify.notify_waiters();
        }
    }

    fn set_download_skipped(&self) {
        self.lock_state().download_skipped = true;
    }

    fn set_phase(&self, phase: u8) {
        {
            let mut g = self.lock_state();
            g.polling_gen = None;
            g.phase = phase;
            g.progress_seq += 1;
        }
        self.notify.notify_waiters();
    }
}

struct PollerGuard {
    handle: tokio::task::AbortHandle,
    prog: Arc<Prog>,
    dl_gen: u64,
}

impl Drop for PollerGuard {
    fn drop(&mut self) {
        self.prog.stop_polling(self.dl_gen);
        self.handle.abort();
    }
}

/// What is known about a bundle once it has been read.
#[derive(Debug)]
pub(crate) struct Info {
    pub bytes: u64,
    pub sha256: String,
    pub n_cells: u64,
}

#[derive(Clone)]
pub(crate) struct Bundle {
    pub loaded: Arc<LoadedSnapshot>,
    pub info: Arc<Info>,
    pub cache_hit: bool,
    pub download_ms: u64,
    pub parse_ms: u64,
}

type FlightResult = Result<Bundle, HostedErr>;

struct Flight {
    tx: tokio::sync::watch::Sender<Option<FlightResult>>,
    prog: Arc<Prog>,
}

static FLIGHTS: OnceLock<Mutex<HashMap<String, Arc<Flight>>>> = OnceLock::new();
/// url -> what was learned when the bundle was read (survives LRU eviction; small).
static INFOS: OnceLock<Mutex<HashMap<String, Arc<Info>>>> = OnceLock::new();
/// raw object id -> the bundle url that served it.
static RESOLVED: OnceLock<Mutex<HashMap<String, String>>> = OnceLock::new();

fn flights() -> &'static Mutex<HashMap<String, Arc<Flight>>> {
    FLIGHTS.get_or_init(Default::default)
}
fn infos() -> &'static Mutex<HashMap<String, Arc<Info>>> {
    INFOS.get_or_init(Default::default)
}
fn resolved() -> &'static Mutex<HashMap<String, String>> {
    RESOLVED.get_or_init(Default::default)
}
fn resolved_key(state: &AppState, raw_id: &str) -> String {
    format!("{}\0{raw_id}", hosted_raycast::allowed_hf_prefix(state))
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|p| p.into_inner())
}

fn mem_key(url: &str) -> String {
    format!("hosted-option-b:{url}")
}

fn mem_get(state: &AppState, url: &str) -> Option<Arc<LoadedSnapshot>> {
    state.object_cache.write().ok().and_then(|mut g| g.get(&mem_key(url)).cloned())
}

/// Candidate bundle URLs for an object: the ones `/api/hosted/raycast` tries (including
/// `tng-illustris-z0-web-0` for the 20 TNG300-1 ICM halos, `icm-cells-0` for the 362
/// TNG-Cluster + SIMBA-100 bricked ICM packs, and `ism-the-well-web-0` for the live CC-BY-4.0
/// 3D ISM & MHD bundles including `wibking_mhd570_solar_circle`,
/// `wibking_hydro1000_solar_circle`, `cosmicgrain_cg10_z0`, `bundle_dhandha_m57_s1000`, and `bundle_dhandha_s57_s1000`), then every shard repo of the CGM atlas
/// (`<repo>/resolve/main/<id>/gas.cgs1`); the url that served it last first.
pub(crate) fn candidate_urls(state: &AppState, object_id: &str, raw_id: &str) -> Result<Vec<String>, HostedErr> {
    let mut v = hosted_raycast::resolve_option_b_candidate_urls(state, object_id, raw_id, None, None, None)
        .map_err(|m| HostedErr::new(StatusCode::BAD_REQUEST, "invalid_object_id", m, json!({ "object_id": object_id })))?;
    let prefix = hosted_raycast::allowed_hf_prefix(state).to_string();
    let is_cgm = !object_id.starts_with("icm-")
        && !object_id.starts_with("igm-")
        && !object_id.starts_with("ism-")
        && !hosted_raycast::is_icm_cells_live_raw_id(raw_id)
        && !hosted_raycast::is_ism_the_well_live_raw_id(raw_id)
        && !hosted_raycast::is_ism_catalog_raw_id(raw_id);
    if let (true, Some(entry)) = (is_cgm, state.registry.get(cgs_core::atlas::AtlasScale::Cgm)) {
        for repo in &entry.hf_shard_repos {
            let name = repo.rsplit('/').next().unwrap_or(repo);
            let url = format!("{prefix}{name}/resolve/main/{raw_id}/gas.cgs1");
            if confined_upstream_url(&url, &prefix).is_some() && !v.contains(&url) {
                v.push(url);
            }
        }
    }
    if let Some(known) = lock(resolved()).get(&resolved_key(state, raw_id)).cloned() {
        if confined_upstream_url(&known, &prefix).is_some() {
            v.retain(|u| *u != known);
            v.insert(0, known);
        }
    }
    Ok(v)
}

enum Head {
    /// Size in bytes and the published SHA-256 of the file, when the host states them.
    Found(Option<u64>, Option<String>),
    NotFound,
    Failed(u16),
}

/// A client that does not follow redirects: Hugging Face answers a `resolve` URL with a redirect
/// whose own headers carry the file size and its SHA-256 (`x-linked-size`, `x-linked-etag`).
fn head_client() -> &'static reqwest::Client {
    static C: OnceLock<reqwest::Client> = OnceLock::new();
    C.get_or_init(|| {
        reqwest::Client::builder().redirect(reqwest::redirect::Policy::none()).build().unwrap_or_default()
    })
}

async fn head(state: &AppState, url: &str) -> Head {
    let Some(permit) = state.circuit_breaker.allow_request(&crate::cache::extract_url_host(url)) else {
        return Head::Failed(503);
    };
    let rb = apply_hf_token_if_hub(head_client().head(url), url, state.hf_token.as_deref());
    match rb.timeout(Duration::from_secs(15)).send().await {
        Ok(r) => {
            let s = r.status();
            if s == StatusCode::NOT_FOUND {
                return Head::NotFound;
            }
            if s.is_success() || s.is_redirection() {
                let h = |name: &str| r.headers().get(name).and_then(|v| v.to_str().ok()).map(|v| v.trim().to_string());
                let n = |name: &str| h(name).and_then(|v| v.parse::<u64>().ok());
                let sha = h("x-linked-etag").map(|e| e.trim_start_matches("W/").trim_matches('"').to_ascii_lowercase());
                let sha = sha.filter(|e| is_sha256_hex(e));
                let size = n("x-linked-size").or_else(|| if s.is_success() { n("content-length") } else { None });
                return Head::Found(size.filter(|n| *n > 0), sha);
            }
            if s == StatusCode::TOO_MANY_REQUESTS {
                let wait = crate::routes_hosted::upstream_wait(s, r.headers());
                permit.record_retry_after(wait.unwrap_or(crate::cache::DEFAULT_CB_COOLDOWN));
            }
            Head::Failed(s.as_u16())
        }
        Err(_) => Head::Failed(0),
    }
}

fn cache_path_for(state: &AppState, url: &str) -> Option<std::path::PathBuf> {
    let prefix = hosted_raycast::allowed_hf_prefix(state);
    safe_join_relative(&state.cache.root().join("hf"), url.strip_prefix(prefix)?)
}

async fn confined_disk_len(
    cache_root: &std::path::Path,
    path: &std::path::Path,
) -> std::io::Result<Option<u64>> {
    let root = cache_root.to_path_buf();
    let target = path.to_path_buf();
    tokio::task::spawn_blocking(move || confined_file_len(&root, &target))
        .await
        .map_err(std::io::Error::other)?
}

/// Read, check and parse the bundle at `url`; fills the caches. `Ok(None)` means this url has no
/// bundle (try the next one).
async fn load_one(state: &AppState, object_id: &str, url: &str, prog: &Arc<Prog>) -> Result<Option<Bundle>, HostedErr> {
    let max = max_inmem_bytes();
    let Some(cache_path) = cache_path_for(state, url) else { return Ok(None) };
    let cache_root = state.cache.root().to_path_buf();
    if let Some(loaded) = mem_get(state, url) {
        let known = lock(infos()).get(url).cloned();
        let info = match known {
            Some(i) => i,
            None => describe_from_disk(&cache_root, &cache_path, url, loaded.snapshot.len() as u64).await,
        };
        prog.set_download_skipped();
        return Ok(Some(Bundle { loaded, info, cache_hit: true, download_ms: 0, parse_ms: 0 }));
    }
    let local = match confined_disk_len(&cache_root, &cache_path).await {
        Ok(len) => len,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(HostedErr::download_failed(
                object_id,
                StatusCode::FORBIDDEN.as_u16(),
                "unsafe_cache_path",
                format!("Refusing unsafe cache path for {object_id}: {e}"),
            ));
        }
        Err(_) => None,
    };
    let mut expect_sha: Option<String> = None;
    let total = match local {
        Some(n) => n,
        None => match head(state, url).await {
            Head::NotFound => return Ok(None),
            Head::Found(n, sha) => {
                expect_sha = sha;
                n.unwrap_or(0)
            }
            // the transfer itself will say what is wrong
            Head::Failed(_) => 0,
        },
    };
    if total > max {
        return Err(HostedErr::too_large(object_id, total));
    }
    let dl_gen = prog.start_download(total);
    // bytes of a running download: the size of its partial file
    let poller = {
        let part = part_paths_for_dest(&cache_path).0;
        let poll_root = cache_root.clone();
        let prog_poll = Arc::clone(prog);
        let h = tokio::spawn(async move {
            let mut last = 0u64;
            loop {
                if let Ok(Some(n)) = confined_disk_len(&poll_root, &part).await {
                    if n > last {
                        last = n;
                        prog_poll.set_bytes_done_for(dl_gen, n);
                    }
                }
                tokio::time::sleep(Duration::from_millis(100)).await;
            }
        });
        PollerGuard { handle: h.abort_handle(), prog: Arc::clone(prog), dl_gen }
    };
    let t_dl = Instant::now();
    let fetched = fetch_and_cache_to_disk_capped_with_client(
        state,
        url,
        &cache_path,
        None,
        false,
        true,
        max as usize,
        &state.hosted_maps_http_client,
    )
    .await;
    drop(poller);
    let cache_header = match fetched {
        Ok((_file, hdr)) => hdr,
        Err((StatusCode::NOT_FOUND, _)) => return Ok(None),
        Err((StatusCode::PAYLOAD_TOO_LARGE, _)) => return Err(HostedErr::too_large(object_id, total.max(max + 1))),
        Err((status, msg)) => {
            let e = HostedErr::download_failed(object_id, status.as_u16(), "transfer", format!("Could not fetch the real cells of {object_id}: {msg}"));
            return Err(e.retry_when_open(state, url));
        }
    };
    let download_ms = if cache_header == "HIT" { 0 } else { t_dl.elapsed().as_millis() as u64 };
    let bytes = match confined_disk_len(&cache_root, &cache_path).await {
        Ok(Some(n)) => n,
        Ok(None) => 0,
        Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
            return Err(HostedErr::download_failed(
                object_id,
                StatusCode::FORBIDDEN.as_u16(),
                "unsafe_cache_path",
                format!("Refusing unsafe cache path for {object_id}: {e}"),
            ));
        }
        Err(_) => 0,
    };
    prog.finish_download(bytes, cache_header == "HIT");
    if bytes > max {
        return Err(HostedErr::too_large(object_id, bytes));
    }
    prog.set_phase(PH_PARSE);
    let t_parse = Instant::now();
    let discard = |reason: &str, msg: String| {
        remove_confined_if_exists(&cache_root, &cache_path);
        if let Some(side) = cgs_core::atlas::cache_meta_sidecar_path(&cache_path) {
            remove_confined_if_exists(&cache_root, &side);
        }
        HostedErr::download_failed(object_id, 200, reason, msg)
    };
    // header first: a bundle too big to parse is refused before anything is allocated
    let probe_root = cache_root.clone();
    let probe_path = cache_path.clone();
    let header = tokio::task::spawn_blocking(move || {
        let confined = ensure_confined_cache_file(&probe_root, &probe_path)
            .map_err(|e| (false, format!("unsafe cache path: {e}")))?;
        GasSnapshot::inspect_cgs1_header(&confined).map_err(|e| (true, e.to_string()))
    })
    .await;
    let header = match header {
        Ok(Ok(h)) => h,
        Ok(Err((true, e))) => return Err(discard("corrupt_bundle", format!("The downloaded cells of {object_id} are not a valid bundle: {e}"))),
        Ok(Err((false, e))) => return Err(HostedErr::download_failed(object_id, StatusCode::FORBIDDEN.as_u16(), "unsafe_cache_path", format!("Refusing unsafe cache path for {object_id}: {e}"))),
        Err(e) => return Err(HostedErr::download_failed(object_id, 500, "worker_panic", e.to_string())),
    };
    let resident = hosted_raycast::resident_estimate(
        header.num_cells,
        header.num_stars,
        bytes,
        hosted_raycast::hosted_gas_kernel(url).is_some_and(|g| g.has_tree()),
    );
    if resident > hosted_raycast::hosted_limits(state.cache.max_bytes()).max_resident_bytes as u64 {
        return Err(HostedErr::too_large(object_id, bytes));
    }
    // checksum of the bytes served, and the one recorded beside a file that was already on disk
    // (after a download the old record, if its rewrite failed, would describe other bytes)
    let fresh = cache_header == "MISS";
    let sum_root = cache_root.clone();
    let sum_path = cache_path.clone();
    let (sha256, recorded) = match tokio::task::spawn_blocking(move || {
        let confined = ensure_confined_cache_file(&sum_root, &sum_path)
            .map_err(|e| (false, format!("unsafe cache path: {e}")))?;
        let sum = cgs_core::derived_cache::sha256_file_hex(&confined).map_err(|e| (true, e.to_string()))?;
        Ok((sum, if fresh { None } else { cached_sha256(&sum_root, &sum_path) }))
    })
    .await
    {
        Ok(Ok(s)) => s,
        Ok(Err((true, e))) => return Err(discard("unreadable", format!("Could not read the downloaded cells of {object_id}: {e}"))),
        Ok(Err((false, e))) => return Err(HostedErr::download_failed(object_id, StatusCode::FORBIDDEN.as_u16(), "unsafe_cache_path", format!("Refusing unsafe cache path for {object_id}: {e}"))),
        Err(e) => return Err(HostedErr::download_failed(object_id, 500, "worker_panic", e.to_string())),
    };
    // What the bytes must hash to: the host's own statement (the HEAD answer), else the recorded
    // hash. The stored ETag is never read as one: on Hugging Face it is the Xet storage key. A file
    // on disk without a matching record (cached by an older version or by the raycast route) is
    // checked with the host once; when the host cannot say, a missing record is not a mismatch.
    // So is a file that was on disk past the cache TTL and has just been downloaded again.
    let unchanged = recorded.as_deref() == Some(sha256.as_str());
    if local.is_some() && !unchanged {
        if let Head::Found(_, sha) = head(state, url).await {
            expect_sha = sha;
        }
    }
    // record what was just downloaded or what the host confirmed, once the bundle has parsed
    let record = (!unchanged && (fresh || expect_sha.is_some())).then(|| sha256.clone());
    if expect_sha.or(recorded).is_some_and(|p| !p.eq_ignore_ascii_case(&sha256)) {
        return Err(discard("sha256_mismatch", format!("The cells of {object_id} do not match their SHA-256")));
    }
    let (load_root, load_path, label) = (cache_root.clone(), cache_path.clone(), format!("hf-option-b:{url}"));
    let parsed = tokio::task::spawn_blocking(move || {
        let confined = ensure_confined_cache_file(&load_root, &load_path)
            .map_err(|e| (false, format!("unsafe cache path: {e}")))?;
        let snap = crate::hosted_raycast::load_hosted_cgs1(&confined, &label).map_err(|e| (true, e.to_string()))?;
        if snap.is_empty() {
            return Err((true, "the bundle holds no gas cells".to_string()));
        }
        if snap.meta.format == SimFormat::Synthetic {
            return Err((true, "the bundle is marked synthetic, not real simulation cells".to_string()));
        }
        if let Some(sha256) = record {
            record_cached_sha256(&load_root, &load_path, &sha256);
        }
        let index = SpatialIndex::build(&snap);
        Ok::<_, (bool, String)>(Arc::new(LoadedSnapshot { snapshot: snap, index, source: label, version: 0 }))
    })
    .await;
    let loaded = match parsed {
        Ok(Ok(l)) => l,
        Ok(Err((true, e))) => return Err(discard("corrupt_bundle", format!("The cells of {object_id} could not be read: {e}"))),
        Ok(Err((false, e))) => return Err(HostedErr::download_failed(object_id, StatusCode::FORBIDDEN.as_u16(), "unsafe_cache_path", format!("Refusing unsafe cache path for {object_id}: {e}"))),
        Err(e) => return Err(HostedErr::download_failed(object_id, 500, "worker_panic", e.to_string())),
    };
    if let Ok(mut g) = state.object_cache.write() {
        g.insert(mem_key(url), loaded.clone(), crate::estimate_loaded_snapshot_bytes(&loaded));
        state.inc_object_cache_miss();
    }
    let info = Arc::new(Info { bytes, sha256, n_cells: loaded.snapshot.len() as u64 });
    lock(infos()).insert(url.to_string(), info.clone());
    Ok(Some(Bundle { loaded, info, cache_hit: false, download_ms, parse_ms: t_parse.elapsed().as_millis() as u64 }))
}

/// Info for a bundle that another route (the raycast) loaded: hash what is on disk.
async fn describe_from_disk(cache_root: &std::path::Path, path: &std::path::Path, url: &str, n_cells: u64) -> Arc<Info> {
    let root = cache_root.to_path_buf();
    let p = path.to_path_buf();
    let (bytes, sha256) = tokio::task::spawn_blocking(move || {
        let Ok(confined) = ensure_confined_cache_file(&root, &p) else {
            return (0, String::new());
        };
        let len = std::fs::symlink_metadata(&confined)
            .ok()
            .filter(|m| !m.file_type().is_symlink() && m.is_file())
            .map(|m| m.len())
            .unwrap_or(0);
        (len, cgs_core::derived_cache::sha256_file_hex(&confined).unwrap_or_default())
    })
    .await
    .unwrap_or_default();
    let info = Arc::new(Info { bytes, sha256, n_cells });
    lock(infos()).insert(url.to_string(), info.clone());
    info
}

async fn run_load(state: AppState, selection: Selection, prog: Arc<Prog>) -> FlightResult {
    let urls = candidate_urls(&state, &selection.object_id, &selection.raw_id)?;
    let mut err: Option<HostedErr> = None;
    for (idx, url) in urls.iter().enumerate() {
        if idx > 0 {
            prog.reset_for_attempt();
        }
        match load_one(&state, &selection.object_id, url, &prog).await {
            Ok(Some(b)) => {
                lock(resolved()).insert(resolved_key(&state, &selection.raw_id), url.clone());
                return Ok(b);
            }
            Ok(None) => {}
            // the bundle exists here but cannot be served: do not look elsewhere
            Err(e) => match e.code {
                "bundle_too_large_use_bricked" => return Err(e),
                _ => {
                    err.get_or_insert(e);
                }
            },
        }
    }
    Err(err.unwrap_or_else(|| HostedErr::not_found(&selection.object_id)))
}

/// A bundle already parsed in memory, with its info, without touching the network.
pub(crate) async fn peek_cached(state: &AppState, selection: &Selection) -> Option<Bundle> {
    let known = lock(resolved()).get(&resolved_key(state, &selection.raw_id)).cloned()?;
    confined_upstream_url(&known, hosted_raycast::allowed_hf_prefix(state))?;
    let loaded = mem_get(state, &known)?;
    let info = lock(infos()).get(&known).cloned()?;
    Some(Bundle { loaded, info, cache_hit: true, download_ms: 0, parse_ms: 0 })
}

/// The bundle of `selection`: from memory, or loaded once however many callers ask at the same
/// time. Gives up with 504 `bundle_download_timeout` if the download makes no progress for
/// `download_timeout_s` (the load carries on and the next request joins it), and with 409
/// `cancelled` when `cancel` is set. `stages` follows the load.
pub(crate) async fn get_bundle(
    state: &AppState,
    selection: &Selection,
    stages: Option<&Arc<Stages>>,
    cancel: Option<&AtomicBool>,
) -> Result<Bundle, HostedErr> {
    get_bundle_within(state, selection, stages, cancel, Duration::from_secs(download_timeout_s())).await
}

async fn get_bundle_within(
    state: &AppState,
    selection: &Selection,
    stages: Option<&Arc<Stages>>,
    cancel: Option<&AtomicBool>,
    idle_timeout: Duration,
) -> Result<Bundle, HostedErr> {
    if let Some(b) = peek_cached(state, selection).await {
        if let Some(s) = stages {
            s.skip(0);
            s.skip(1);
        }
        return Ok(b);
    }
    let flight_key = format!(
        "{}\0{}",
        hosted_raycast::allowed_hf_prefix(state),
        selection.raw_id
    );
    let flight = {
        let mut map = lock(flights());
        match map.get(&flight_key) {
            Some(f) => f.clone(),
            None => {
                let (tx, _rx) = tokio::sync::watch::channel(None);
                let prog = Prog::new();
                let f = Arc::new(Flight { tx, prog: prog.clone() });
                map.insert(flight_key.clone(), f.clone());
                let (st, sel, fl, key_owned) = (state.clone(), selection.clone(), f.clone(), flight_key.clone());
                tokio::spawn(async move {
                    let res = run_load(st, sel, prog.clone()).await;
                    prog.set_phase(PH_DONE);
                    {
                        let mut map = lock(flights());
                        if map.get(&key_owned).is_some_and(|cur| Arc::ptr_eq(cur, &fl)) {
                            map.remove(&key_owned);
                        }
                    }
                    let _ = fl.tx.send_replace(Some(res));
                });
                f
            }
        }
    };
    let mut rx = flight.tx.subscribe();
    let mut last_seq = flight.prog.snapshot().3;
    let mut idle_deadline = Instant::now() + idle_timeout;
    loop {
        if let Some(s) = stages {
            s.mirror(&flight.prog);
        }
        if let Some(res) = rx.borrow().clone() {
            if let (Some(s), Ok(b)) = (stages, &res) {
                if b.cache_hit {
                    s.skip(0);
                    s.skip(1);
                } else {
                    s.finish(0);
                    s.finish(1);
                }
            }
            return res;
        }
        if cancel.is_some_and(|c| c.load(SeqCst)) {
            return Err(HostedErr::new(StatusCode::CONFLICT, "cancelled", "cancelled", json!({})));
        }
        // Register notification before reading progress_seq so no wakeup is missed between the check and select.
        let notified = flight.prog.notify.notified();
        tokio::pin!(notified);
        notified.as_mut().enable();

        let (phase, bytes_done, bytes_total, seq, _) = flight.prog.snapshot();
        if seq != last_seq {
            last_seq = seq;
            idle_deadline = Instant::now() + idle_timeout;
        }
        let now = Instant::now();
        if phase == PH_DOWNLOAD && now >= idle_deadline {
            let mut e = HostedErr::new(
                StatusCode::GATEWAY_TIMEOUT,
                "bundle_download_timeout",
                format!(
                    "The real cells of {} made no download progress for {} s; the transfer continues, retry shortly",
                    selection.object_id,
                    idle_timeout.as_secs_f64().round()
                ),
                json!({
                    "object_id": selection.object_id,
                    "bytes_done": bytes_done,
                    "bytes_total": bytes_total,
                    "download_timeout_s": idle_timeout.as_secs_f64().round() as u64,
                }),
            );
            e.retry_after_s = Some(5);
            return Err(e);
        }
        let wait_for = if phase == PH_DOWNLOAD {
            idle_deadline.saturating_duration_since(now).min(Duration::from_millis(100))
        } else {
            Duration::from_millis(100)
        };
        tokio::select! {
            _ = rx.changed() => {}
            _ = &mut notified => {}
            _ = tokio::time::sleep(wait_for) => {}
        }
    }
}

// ---------------------------------------------------------------------------------------------
// preflight

pub(crate) struct Preflight {
    pub bytes: u64,
    pub cached: bool,
    pub n_cells: u64,
    pub n_cells_exact: bool,
}

/// What a map from this object would cost, without downloading it.
pub(crate) async fn preflight_info(state: &AppState, selection: &Selection) -> Result<Preflight, HostedErr> {
    if let Some(b) = peek_cached(state, selection).await {
        return Ok(Preflight { bytes: b.info.bytes, cached: true, n_cells: b.info.n_cells, n_cells_exact: true });
    }
    let mut failed: Option<u16> = None;
    let cache_root = state.cache.root().to_path_buf();
    for url in candidate_urls(state, &selection.object_id, &selection.raw_id)? {
        let Some(cache_path) = cache_path_for(state, &url) else { continue };
        let local_bytes = match confined_disk_len(&cache_root, &cache_path).await {
            Ok(len) => len,
            Err(e) if e.kind() == std::io::ErrorKind::PermissionDenied => {
                return Err(HostedErr::new(
                    StatusCode::FORBIDDEN,
                    "unsafe_cache_path",
                    format!("Refusing unsafe cache path for {}: {e}", selection.object_id),
                    json!({ "object_id": selection.object_id }),
                ));
            }
            Err(_) => None,
        };
        if let Some(bytes) = local_bytes {
            let root_p = cache_root.clone();
            let p = cache_path.clone();
            let probed = tokio::task::spawn_blocking(move || {
                let confined = ensure_confined_cache_file(&root_p, &p)
                    .map_err(|e| (false, e.to_string()))?;
                GasSnapshot::inspect_cgs1_header(&confined)
                    .map(|h| h.num_cells)
                    .map_err(|e| (true, e.to_string()))
            })
            .await;
            match probed {
                Ok(Ok(cells)) => {
                    return Ok(Preflight {
                        bytes,
                        cached: true,
                        n_cells: cells,
                        n_cells_exact: true,
                    });
                }
                Ok(Err((false, e))) => {
                    return Err(HostedErr::new(
                        StatusCode::FORBIDDEN,
                        "unsafe_cache_path",
                        format!("Refusing unsafe cache path for {}: {e}", selection.object_id),
                        json!({ "object_id": selection.object_id }),
                    ));
                }
                Ok(Err((true, _))) => {
                    // Evict corrupt/partial cached bundle so preflight consults upstream instead
                    // of reporting a broken file as cached and available.
                    remove_confined_if_exists(&cache_root, &cache_path);
                    if let Some(side) = cgs_core::atlas::cache_meta_sidecar_path(&cache_path) {
                        remove_confined_if_exists(&cache_root, &side);
                    }
                }
                Err(_) => failed = Some(500),
            }
        }
        match head(state, &url).await {
            Head::Found(Some(bytes), _) => {
                return Ok(Preflight { bytes, cached: false, n_cells: bytes / BYTES_PER_CELL, n_cells_exact: false })
            }
            Head::Found(None, _) => failed = Some(502),
            Head::NotFound => {}
            Head::Failed(s) => {
                failed.get_or_insert(s);
            }
        }
    }
    match failed {
        Some(s) => {
            let e = HostedErr::download_failed(&selection.object_id, s, "preflight", format!("Could not ask the host about {}", selection.object_id));
            Err(e.retry_when_open(state, hosted_raycast::allowed_hf_prefix(state)))
        }
        None => Err(HostedErr::not_found(&selection.object_id)),
    }
}

#[derive(serde::Deserialize)]
pub struct PreflightQuery {
    object_id: Option<String>,
}

/// `GET /api/maps/hosted/preflight?object_id=...`
pub async fn maps_hosted_preflight_handler(State(state): State<AppState>, Query(q): Query<PreflightQuery>) -> Response {
    let req = MapRenderRequest {
        source: Some("hosted_cells".into()),
        object_id: q.object_id,
        ..MapRenderRequest::default()
    };
    let sel = match select(&req) {
        Ok(Some(s)) => s,
        Ok(None) => unreachable!("hosted_cells always selects"),
        Err(e) => return *e.into_response(),
    };
    let pf = preflight_info(&state, &sel).await;
    // too large for memory, or no single file at all: a bricked pack may still serve maps
    let (pf, pack) = match pf {
        Ok(p) if p.bytes <= max_inmem_bytes() => (Some(p), None),
        Ok(p) => {
            let first = HostedErr::too_large(&sel.object_id, p.bytes);
            (Some(p), bricked::fallback(&state, &sel, first).await.ok())
        }
        Err(e) => match bricked::fallback(&state, &sel, e).await {
            Ok(pr) => (None, Some(pr)),
            Err(e) => return *e.into_response(),
        },
    };
    let (bytes, cached, n_cells, n_cells_exact) = match (&pf, &pack) {
        (Some(p), _) => (p.bytes, p.cached, p.n_cells, p.n_cells_exact),
        (None, Some(pr)) => (pr.bytes(), false, pr.pack.meta.n_cells, true),
        (None, None) => unreachable!("an error returned above"),
    };
    let fits = pf.as_ref().is_some_and(|p| p.bytes <= max_inmem_bytes());
    let est_download = if cached { 0.0 } else { (bytes as f64 / ASSUMED_DOWNLOAD_BYTES_PER_S * 10.0).round() / 10.0 };
    let mut out = json!({
        "object_id": sel.object_id,
        "available": true,
        "bytes": bytes,
        "cached": cached,
        "n_cells": n_cells,
        "n_cells_exact": n_cells_exact,
        "fits_in_memory": fits,
        "route": if fits { "cells" } else { "bricked" },
        "servable": fits || pack.is_some(),
        "est_download_s": est_download,
        "est_render_s": (n_cells as f64 / 1e6 * EST_S_PER_MCELL * 10.0).round() / 10.0,
        "estimate_basis": "bytes/20 MB/s download; 0.5 s/Mcell parse+render heuristic",
    });
    if let Some(pr) = &pack {
        // a bricked map reads only the bricks of its view; the download is a share of the pack
        out["bytes"] = json!(pr.bytes());
        out["cached"] = json!(false);
        out["est_download_s"] = json!(null);
        out["est_render_s"] = json!(null);
        out["bricked"] = json!({
            "bricks_total": pr.pack.dir.bricks.len(),
            "n_cells": pr.pack.meta.n_cells,
            "pack_bytes": pr.bytes(),
            "max_view_bytes": bricked::PackRef::view_cap_bytes(),
        });
    }
    Json(out).into_response()
}

// ---------------------------------------------------------------------------------------------
// limits

/// The `hosted_cells` block of `GET /api/maps/limits`.
pub(crate) fn limits_json(state: &AppState) -> Value {
    let lru = state.object_cache.read().map(|g| g.max_bytes()).unwrap_or(0);
    json!({
        "max_bundle_bytes_inmem": max_inmem_bytes(),
        "lru_bytes": lru,
        // Exact deposition is limited by estimated time, not a fixed count: the seconds are the contract,
        // the cell count is the same limit on this server's thread pool (deprecated alias, kept for older UIs).
        "exact_budget_s": cgs_core::sph_deposit::exact_2d_time_budget_s(),
        "exact_budget_pixel_cells": cgs_core::sph_deposit::exact_2d_eval_budget(),
        "exact_ns_per_eval": cgs_core::sph_deposit::exact_2d_ns_per_eval(),
        "exact_threads": rayon::current_num_threads(),
        "max_pix": hosted_max_pix(),
        "max_pix_default": HOSTED_MAX_PIX_DEFAULT,
        "sync_max_download_bytes": SYNC_MAX_DOWNLOAD_BYTES,
        "download_timeout_s": download_timeout_s(),
        "sources": SOURCES,
        "particle_types": ["gas"],
        "region": "cutout_400kpc",
        "bricked": {
            "max_view_bytes": bricked::PackRef::view_cap_bytes(),
            "methods_unavailable": ["voronoi_slice"],
            "projections_unavailable": "sky",
        },
    })
}

// ---------------------------------------------------------------------------------------------
// provenance

pub(crate) struct ProvenanceInput<'a> {
    pub selection: &'a Selection,
    pub bundle: &'a Bundle,
    pub n_in_view: usize,
    pub support: Option<[f64; 3]>,
    pub pixel_kpc: f64,
    pub support_capped_cells: usize,
    pub outside_bundle: bool,
    pub deposition: &'a str,
    pub total_ms: u64,
    pub render_ms: u64,
    /// Present when the cells were read from a bricked pack.
    pub bricked: Option<Value>,
}

pub(crate) fn provenance_json(p: &ProvenanceInput) -> Value {
    let mut out = provenance_base(p);
    if let (Some(b), Some(o)) = (&p.bricked, out.as_object_mut()) {
        o.insert("route".into(), json!("bricked"));
        o.insert("bricked".into(), b.clone());
    }
    out
}

fn provenance_base(p: &ProvenanceInput) -> Value {
    let (support, finer) = match p.support {
        Some([a, b, c]) => (json!({ "p10": a, "p50": b, "p90": c }), p.pixel_kpc < b),
        None => (Value::Null, false),
    };
    json!({
        "source": "hosted_cells",
        "requested_source": p.selection.requested,
        "object_id": p.selection.object_id,
        "bundle_sha256": p.bundle.info.sha256,
        "bundle_bytes": p.bundle.info.bytes,
        "n_cells_total": p.bundle.info.n_cells,
        "n_cells_in_view": p.n_in_view,
        "cell_support_kpc": support,
        "pixel_kpc": p.pixel_kpc,
        "finer_than_cells": finer,
        "support_capped_cells": p.support_capped_cells,
        "region": { "kind": "cutout_400kpc", "outside_bundle": p.outside_bundle },
        "particle_types": ["gas"],
        "deposition": p.deposition,
        "elapsed_ms": {
            "total": p.total_ms, "download": p.bundle.download_ms, "parse": p.bundle.parse_ms,
            "render": p.render_ms, "encode": 0,
        },
        "cache": { "hit": p.bundle.cache_hit, "bundle_download_ms": p.bundle.download_ms, "parse_ms": p.bundle.parse_ms },
    })
}

/// `(wholly_outside, partly_outside)` of the view box against the cutout sphere around the bundle
/// origin. The box is `|u| <= half_x`, `|v| <= half_y`, `|w| <= half_depth` about the shifted
/// centre (camera frame); it is partly outside when its farthest corner lies farther than the radius from the origin.
pub(crate) fn footprint_vs_cutout(shift: [f64; 3], half_x: f64, half_y: f64, half_depth: f64, radius: f64) -> (bool, bool) {
    if !shift.iter().all(|v| v.is_finite())
        || !half_x.is_finite()
        || half_x < 0.0
        || !half_y.is_finite()
        || half_y < 0.0
        || half_depth.is_nan()
        || half_depth < 0.0
        || !radius.is_finite()
        || radius < 0.0
    {
        return (true, true);
    }
    // origin in the camera frame, relative to the view centre
    let o = [-shift[0], -shift[1], -shift[2]];
    let gap = |c: f64, half: f64| (c.abs() - half).max(0.0);
    let dw = if half_depth.is_finite() { gap(o[2], half_depth) } else { 0.0 };
    let nearest = (gap(o[0], half_x).powi(2) + gap(o[1], half_y).powi(2) + dw.powi(2)).sqrt();
    let corner = |a: f64, b: f64| (a * a + b * b).sqrt();
    let far_t = corner(o[0].abs() + half_x, o[1].abs() + half_y);
    let far_w = if half_depth.is_finite() { o[2].abs() + half_depth } else { 0.0 };
    (nearest > radius, far_t.hypot(far_w) > radius)
}

pub(crate) mod bricked;

#[cfg(test)]
mod tests;
