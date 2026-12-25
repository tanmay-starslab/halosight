//! Asynchronous field maps: `POST /api/maps/jobs`, `GET` and `DELETE /api/maps/jobs/{id}`, plus
//! `GET /api/maps/estimate`. Jobs reuse the `/api/maps/render` pipeline and its memory budget.
//!
//! The core renderer has no progress or cancel hook, so progress is an estimate from elapsed time
//! against the time estimate (never above 0.95 until done) and cancelling a running job discards
//! its result at once while the render itself runs to the end and then frees its memory.
//!
//! The map of the last finished job outlives its job for a while ([`KeptSlot`]), so that saving the map
//! on screen does not render it again.

use crate::maps_api::{render_inner, reserve_map_bytes, MadeFrom, MapRenderRequest, MemReservation, Outcome, RenderMode, Rendered};
use crate::maps_hosted::Stages;
use crate::AppState;
use axum::{
    extract::{Path, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::maps::{api_max_map_pix, map_mem_budget_bytes, plan_map_memory_px, MapField, MapMethod};
use serde::Serialize;
use serde_json::{json, Value};
use std::collections::HashMap;
use std::sync::atomic::{AtomicBool, Ordering::SeqCst};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::{Duration, Instant};
use tokio::sync::{Notify, Semaphore};

/// Rough render time per megapixel on the demo snapshots (8 threads). A heuristic, not a promise:
/// real time also grows with the number of gas cells in view.
pub(crate) const SEC_PER_MPIX: f64 = 0.5;
const TIME_BASIS: &str = "rough: 0.5 s per megapixel on demo snapshots; grows with cells in view";
const RESULT_TTL: Duration = Duration::from_secs(600);
const MAX_KEPT_RESULTS: usize = 8;

fn env_num(name: &str, default: f64) -> f64 {
    std::env::var(name).ok().and_then(|v| v.trim().parse::<f64>().ok()).filter(|v| *v >= 0.0).unwrap_or(default)
}

/// Maps above this many megapixels are meant for the job endpoint (`CGS_MAP_ASYNC_MPIX`, default 4).
pub(crate) fn async_threshold_mpix() -> f64 {
    env_num("CGS_MAP_ASYNC_MPIX", 4.0)
}

fn max_running() -> usize {
    env_num("CGS_MAP_JOBS", 2.0).max(1.0) as usize
}

fn max_active() -> usize {
    env_num("CGS_MAP_JOBS_QUEUE", 16.0).max(1.0) as usize
}

#[derive(Clone, Copy, PartialEq, Eq, Serialize, Debug)]
#[serde(rename_all = "lowercase")]
enum JobState {
    Queued,
    Running,
    Done,
    Failed,
    Cancelled,
}

struct Job {
    state: JobState,
    cancel: Arc<AtomicBool>,
    wake: Arc<Notify>,
    started: Option<Instant>,
    finished: Option<Instant>,
    created: Instant,
    mpix: f64,
    est_mb: u64,
    time_s: f64,
    frozen_progress: f64,
    result: Option<Arc<Rendered>>,
    error: Option<(u16, Value)>,
    /// Download, parse, render, encode of a hosted-cell job.
    stages: Option<Arc<Stages>>,
}

impl Job {
    fn progress(&self) -> f64 {
        match self.state {
            JobState::Queued => 0.0,
            JobState::Running if self.stages.is_some() => self.stages.as_ref().map_or(0.0, |s| s.view().2),
            JobState::Running => {
                let e = self.started.map_or(0.0, |s| s.elapsed().as_secs_f64());
                (0.05 + 0.9 * e / self.time_s.max(1e-3)).min(0.95)
            }
            JobState::Done => 1.0,
            JobState::Failed | JobState::Cancelled => self.frozen_progress,
        }
    }
    fn active(&self) -> bool {
        matches!(self.state, JobState::Queued | JobState::Running)
    }
    fn finish(&mut self, state: JobState) {
        self.frozen_progress = self.progress();
        self.state = state;
        self.finished = Some(Instant::now());
    }
}

fn registry() -> &'static Mutex<HashMap<String, Job>> {
    static R: OnceLock<Mutex<HashMap<String, Job>>> = OnceLock::new();
    R.get_or_init(Default::default)
}

/// The map of a finished job, kept for `POST /api/maps/export`.
pub(crate) struct KeptMap {
    /// The job id. It is random and only the client that made the map was told it.
    id: String,
    pub map: Arc<Rendered>,
    pub made_from: MadeFrom,
    at: Instant,
    /// Its bytes count against the map memory budget.
    _held: MemReservation,
}

/// Room for one map: the last one a job of this server finished.
#[derive(Default)]
pub(crate) struct KeptSlot {
    slot: Mutex<Option<Arc<KeptMap>>>,
    /// Maps rendered by this server.
    #[cfg(test)]
    pub renders: std::sync::atomic::AtomicU64,
}

impl KeptSlot {
    fn lock(&self) -> std::sync::MutexGuard<'_, Option<Arc<KeptMap>>> {
        self.slot.lock().unwrap_or_else(|p| p.into_inner())
    }

    /// Keep `map` in place of the last one, unless its snapshot is gone or the memory budget is taken.
    fn keep(self: &Arc<Self>, id: &str, map: &Arc<Rendered>, made_from: MadeFrom) {
        let mut slot = self.lock();
        *slot = None;
        if made_from.snapshot.strong_count() == 0 {
            return;
        }
        let bytes = std::mem::size_of_val(map.map.values.as_slice()) as u64;
        let Some(held) = reserve_map_bytes(bytes, map_mem_budget_bytes()) else { return };
        *slot = Some(Arc::new(KeptMap { id: id.to_string(), map: map.clone(), made_from, at: Instant::now(), _held: held }));
        // give the memory back without waiting for another request
        let (me, id) = (Arc::downgrade(self), id.to_string());
        tokio::spawn(async move {
            loop {
                tokio::time::sleep(Duration::from_secs(5)).await;
                if me.upgrade().is_none_or(|s| s.get(&id).is_none()) {
                    return;
                }
            }
        });
    }

    /// The map job `id` made, if it is still kept. Drops a map that is too old or whose snapshot was
    /// closed or evicted.
    pub(crate) fn get(&self, id: &str) -> Option<Arc<KeptMap>> {
        let mut slot = self.lock();
        if slot.as_ref().is_some_and(|k| k.at.elapsed() >= RESULT_TTL || k.made_from.snapshot.strong_count() == 0) {
            *slot = None;
        }
        slot.as_ref().filter(|k| k.id == id).cloned()
    }

    /// Drop the kept map; false when there was none.
    pub(crate) fn clear(&self) -> bool {
        self.lock().take().is_some()
    }
}

fn permits() -> Arc<Semaphore> {
    static S: OnceLock<Arc<Semaphore>> = OnceLock::new();
    S.get_or_init(|| Arc::new(Semaphore::new(max_running()))).clone()
}

/// Drops finished jobs past their TTL, and the oldest finished beyond `MAX_KEPT_RESULTS`.
fn prune(jobs: &mut HashMap<String, Job>) {
    jobs.retain(|_, j| j.active() || j.finished.is_some_and(|f| f.elapsed() < RESULT_TTL));
    let mut done: Vec<(Instant, String)> =
        jobs.iter().filter(|(_, j)| !j.active()).filter_map(|(k, j)| j.finished.map(|f| (f, k.clone()))).collect();
    if done.len() > MAX_KEPT_RESULTS {
        done.sort();
        for (_, k) in done.iter().take(done.len() - MAX_KEPT_RESULTS) {
            jobs.remove(k);
        }
    }
}

fn err(status: StatusCode, body: Value) -> Response {
    (status, Json(body)).into_response()
}

fn estimate_json(nx: usize, ny: usize, mem_bytes: u64, budget: u64) -> Value {
    let mpix = (nx as f64) * (ny as f64) / 1e6;
    json!({
        "n_pix_x": nx, "n_pix_y": ny, "megapixels": mpix,
        "memory_mb": mem_bytes.div_ceil(1 << 20), "budget_mb": budget >> 20,
        "time_s": mpix * SEC_PER_MPIX,
        "time_basis": TIME_BASIS,
        "async_recommended": mpix > async_threshold_mpix(),
        "async_threshold_mpix": async_threshold_mpix(),
    })
}

#[derive(serde::Deserialize)]
pub struct EstimateQuery {
    n_pix: Option<usize>,
    n_pix_x: Option<usize>,
    n_pix_y: Option<usize>,
    method: Option<String>,
    field: Option<String>,
}

/// `GET /api/maps/estimate?n_pix_x=..&n_pix_y=..` (or `n_pix=..`; optional `method`, `field`):
/// megapixels, peak memory and a rough time, with the same 422 and 413 the render would give.
pub async fn maps_estimate_handler(Query(q): Query<EstimateQuery>) -> Response {
    let (nx, ny) = match (q.n_pix_x, q.n_pix_y, q.n_pix) {
        (Some(x), Some(y), _) => (x, y),
        (None, None, Some(n)) => (n, n),
        (None, None, None) => (256, 256),
        _ => return err(StatusCode::UNPROCESSABLE_ENTITY, json!({ "error": "n_pix_x and n_pix_y must be given together" })),
    };
    let max_pix = api_max_map_pix();
    for (name, v) in [("n_pix_x", nx), ("n_pix_y", ny)] {
        if v < 16 {
            return err(StatusCode::UNPROCESSABLE_ENTITY, json!({ "error": format!("{name} must be at least 16, got {v}"), "min": 16 }));
        }
        if v > max_pix {
            return err(
                StatusCode::PAYLOAD_TOO_LARGE,
                json!({ "error": format!("{name} {v} exceeds the server limit {max_pix}"), "requested": v, "max": max_pix }),
            );
        }
    }
    let Some(method) = MapMethod::from_name(q.method.as_deref().unwrap_or("column"), Some(1.0)) else {
        return err(StatusCode::BAD_REQUEST, json!({ "error": "Unsupported map method" }));
    };
    let sigma = q.field.as_deref().and_then(MapField::from_name) == Some(MapField::VelSigmaLos);
    let budget = map_mem_budget_bytes();
    match plan_map_memory_px((nx as u64) * (ny as u64), method, sigma, rayon::current_num_threads(), budget) {
        Some((est, _)) => Json(estimate_json(nx, ny, est, budget)).into_response(),
        None => err(
            StatusCode::PAYLOAD_TOO_LARGE,
            json!({ "error": format!("a {nx} x {ny} map does not fit the memory budget of {} MB", budget >> 20), "budget_mb": budget >> 20 }),
        ),
    }
}

/// `POST /api/maps/jobs` takes the `/api/maps/render` body. Validation errors (400, 413, 422)
/// come back now; otherwise 202 with the job id.
pub async fn maps_job_create_handler(State(state): State<AppState>, Json(req): Json<MapRenderRequest>) -> Response {
    let (est_bytes, mpix, hosted) = match render_inner(&state, req.clone(), RenderMode::Plan).await {
        Ok(Outcome::Planned { est_bytes, mpix, hosted }) => (est_bytes, mpix, hosted),
        Ok(Outcome::Done(..)) => unreachable!("RenderMode::Plan never renders"),
        Err(resp) => return *resp,
    };
    let id = {
        let mut b = [0u8; 8];
        let _ = getrandom::fill(&mut b);
        b.iter().map(|x| format!("{x:02x}")).collect::<String>()
    };
    // a hosted job also parses the bundle: about 0.3 s per million cells
    let stages = hosted.map(|h| Stages::new(h.n_cells as f64 * 0.3e-6, mpix * SEC_PER_MPIX));
    let cancel = Arc::new(AtomicBool::new(false));
    let wake = Arc::new(Notify::new());
    {
        let mut jobs = registry().lock().unwrap();
        prune(&mut jobs);
        if jobs.values().filter(|j| j.active()).count() >= max_active() {
            let mut r = err(StatusCode::TOO_MANY_REQUESTS, json!({ "error": "too many map jobs queued; retry shortly", "max_active": max_active() }));
            r.headers_mut().insert(header::RETRY_AFTER, HeaderValue::from_static("5"));
            return r;
        }
        jobs.insert(
            id.clone(),
            Job {
                state: JobState::Queued, cancel: cancel.clone(), wake: wake.clone(), started: None, finished: None,
                created: Instant::now(), mpix, est_mb: est_bytes.div_ceil(1 << 20), time_s: mpix * SEC_PER_MPIX,
                frozen_progress: 0.0, result: None, error: None, stages: stages.clone(),
            },
        );
    }
    let task_id = id.clone();
    tokio::spawn(async move {
        let permit = tokio::select! {
            p = permits().acquire_owned() => p.ok(),
            _ = wake.notified() => None,
        };
        let go = permit.is_some() && {
            let mut jobs = registry().lock().unwrap();
            match jobs.get_mut(&task_id) {
                Some(j) if j.state == JobState::Queued => {
                    j.state = JobState::Running;
                    j.started = Some(Instant::now());
                    true
                }
                _ => false,
            }
        };
        if !go {
            return;
        }
        let task_stages = stages.clone();
        let out = match render_inner(&state, req, RenderMode::Job(cancel, stages)).await {
            Ok(Outcome::Done(r, made_from)) => {
                if let Some(st) = &task_stages {
                    st.finish(2);
                    st.begin(3);
                    st.finish(3);
                }
                Ok((r, made_from))
            }
            Ok(Outcome::Planned { .. }) => unreachable!(),
            Err(resp) => {
                let status = resp.status().as_u16();
                let body = axum::body::to_bytes(resp.into_body(), 1 << 20).await.ok().and_then(|b| serde_json::from_slice(&b).ok());
                Err((status, body.unwrap_or(Value::Null)))
            }
        };
        drop(permit);
        let mut jobs = registry().lock().unwrap();
        let Some(j) = jobs.get_mut(&task_id) else { return };
        if j.state != JobState::Running {
            return; // cancelled meanwhile: drop the result
        }
        match out {
            Ok((r, made_from)) => {
                state.kept_map.keep(&task_id, &r, made_from);
                j.result = Some(r);
                j.finish(JobState::Done);
            }
            Err(e) => {
                j.error = Some(e);
                j.finish(JobState::Failed);
            }
        }
    });
    let mut resp = (
        StatusCode::ACCEPTED,
        Json(json!({
            "id": id, "state": JobState::Queued, "progress": 0.0, "status_url": format!("/api/maps/jobs/{id}"),
            "estimate": { "megapixels": mpix, "memory_mb": est_bytes.div_ceil(1 << 20), "time_s": mpix * SEC_PER_MPIX,
                          "time_basis": TIME_BASIS, "download_bytes": hosted.map(|h| h.download_bytes) },
            "source": if hosted.is_some() { "hosted_cells" } else { "cube" },
        })),
    )
        .into_response();
    if let Ok(v) = HeaderValue::from_str(&format!("/api/maps/jobs/{id}")) {
        resp.headers_mut().insert(header::LOCATION, v);
    }
    resp
}

#[derive(Serialize)]
struct JobView<'a> {
    id: &'a str,
    state: JobState,
    progress: f64,
    progress_kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    stage: Option<&'static str>,
    #[serde(skip_serializing_if = "Option::is_none")]
    stages: Option<Value>,
    elapsed_s: f64,
    megapixels: f64,
    memory_mb: u64,
    time_s: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    error: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_status: Option<u16>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_code: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    error_detail: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    settings: Option<&'a Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    result: Option<crate::maps_api::MapWithProvenance<'a>>,
}

/// `GET /api/maps/jobs/{id}`: state, progress (estimated), and the map in `result` once done
/// (`Accept: application/x-cgs-bin` as for `/render`; `?result=false` leaves the map out).
pub async fn maps_job_get_handler(Path(id): Path<String>, Query(q): Query<HashMap<String, String>>, headers: HeaderMap) -> Response {
    let (state, progress, elapsed, mpix, mb, time_s, error, result, stages) = {
        let mut jobs = registry().lock().unwrap();
        prune(&mut jobs);
        let Some(j) = jobs.get(&id) else {
            return err(StatusCode::NOT_FOUND, json!({ "error": "unknown or expired job", "id": id }));
        };
        let elapsed = j.finished.unwrap_or_else(Instant::now).duration_since(j.started.unwrap_or(j.created)).as_secs_f64();
        (j.state, j.progress(), elapsed, j.mpix, j.est_mb, j.time_s, j.error.clone(), j.result.clone(), j.stages.clone())
    };
    let want = q.get("result").map(|v| v != "false" && v != "0").unwrap_or(true);
    let view = JobView {
        id: &id, state, progress, progress_kind: "estimated", stage: None, stages: None, elapsed_s: elapsed, megapixels: mpix, memory_mb: mb, time_s,
        error: error.as_ref().map(|e| &e.1), error_status: error.as_ref().map(|e| e.0),
        error_code: error.as_ref().and_then(|e| e.1.get("code")), error_detail: error.as_ref().and_then(|e| e.1.get("detail")),
        settings: result.as_ref().filter(|_| want).map(|r| &r.settings),
        result: result.as_ref().filter(|_| want).map(|r| r.view()),
    };
    let mut view = view;
    if let Some(st) = &stages {
        let (stage, list, _) = st.view();
        view.progress_kind = "mixed";
        view.stage = if state == JobState::Running { stage } else { None };
        view.stages = Some(list);
    }
    crate::binary_payload::respond(&headers, view)
}

/// `DELETE /api/maps/jobs/{id}`: cancels a queued or running job (200, state `cancelled`); on a
/// finished job it removes the stored result (200, state `deleted`), all but the kept map of [`KeptSlot`].
pub async fn maps_job_delete_handler(Path(id): Path<String>) -> Response {
    let mut jobs = registry().lock().unwrap();
    let Some(j) = jobs.get_mut(&id) else {
        return err(StatusCode::NOT_FOUND, json!({ "error": "unknown or expired job", "id": id }));
    };
    if j.active() {
        j.cancel.store(true, SeqCst);
        j.wake.notify_one();
        j.finish(JobState::Cancelled);
        return Json(json!({ "id": id, "state": JobState::Cancelled, "progress": j.frozen_progress })).into_response();
    }
    jobs.remove(&id);
    Json(json!({ "id": id, "state": "deleted" })).into_response()
}
