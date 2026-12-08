//! Bounded, thread-safe TTL cache for server backend & toolkit status probes.
//!
//! Caches `GET /api/toolkits/<id>/status` responses (and coordinates invalidation with
//! `GET /api/backends/status`) using `std::sync::RwLock` and `std::time::Instant` with
//! zero additional Cargo dependencies.
//!
//! Features:
//! - Bounded entry count (`DEFAULT_STATUS_CACHE_MAX_ENTRIES = 128`) with expired-first,
//!   oldest-next eviction.
//! - Configurable TTL (`DEFAULT_STATUS_CACHE_TTL = 60s`).
//! - Bypass & refresh via `?refresh=true` / `?refresh=1` / `?nocache=1` / `?nocache=true`.
//! - Automatic invalidation on environment mutations (`/api/envs/*`, `/api/backends/install`,
//!   `/api/cache/clear`) via both explicit `invalidate_all()` and an environment fingerprint
//!   (`EnvsManager::generation()` + `EnvsManager::installed_envs()` + resolved Python path).
//! - Exposes `x-cgs-cache: HIT` / `MISS` response header for direct latency observability.

use std::collections::HashMap;
use std::sync::RwLock;
use std::time::{Duration, Instant};

use axum::{
    body::{Body, Bytes},
    extract::{Request, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, Method, StatusCode, Uri},
    middleware::Next,
    response::Response,
};

use crate::backends_api::resolve_python_executable;
use crate::AppState;

/// Default TTL for cached toolkit & backend status probe responses.
pub const DEFAULT_STATUS_CACHE_TTL: Duration = Duration::from_secs(60);

/// Maximum number of distinct status endpoints stored in `StatusProbeCache`.
pub const DEFAULT_STATUS_CACHE_MAX_ENTRIES: usize = 128;

/// Maximum response payload size (512 KiB) eligible for caching.
pub const MAX_CACHED_STATUS_BODY_BYTES: usize = 512 * 1024;

/// Response header indicating cache hit or miss (`HIT` / `MISS`).
pub const X_CGS_CACHE_HEADER: HeaderName = HeaderName::from_static("x-cgs-cache");

/// Snapshot of the environment state that affects Python/binary probe outcomes.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct StatusEnvFingerprint {
    pub env_gen: u64,
    pub installed_envs: Vec<(&'static str, String)>,
    pub python_exe: String,
}

impl StatusEnvFingerprint {
    /// Capture the current environment fingerprint without spawning subprocesses.
    pub fn capture(state: &AppState) -> Self {
        Self {
            env_gen: state.envs.generation(),
            installed_envs: state.envs.installed_envs(),
            python_exe: resolve_python_executable(),
        }
    }
}

#[derive(Debug, Clone)]
struct CachedStatusEntry {
    body: Bytes,
    headers: HeaderMap,
    captured_at: Instant,
    fingerprint: StatusEnvFingerprint,
}

#[derive(Debug, Default)]
struct StatusCacheInner {
    epoch: u64,
    entries: HashMap<String, CachedStatusEntry>,
}

/// Thread-safe, bounded TTL cache for status probe HTTP responses.
#[derive(Debug)]
pub struct StatusProbeCache {
    inner: RwLock<StatusCacheInner>,
    ttl: Duration,
    max_entries: usize,
}

impl Default for StatusProbeCache {
    fn default() -> Self {
        Self::new()
    }
}

impl StatusProbeCache {
    /// Create a cache with the default 60s TTL and 128-entry bound.
    pub fn new() -> Self {
        Self::with_ttl_and_capacity(DEFAULT_STATUS_CACHE_TTL, DEFAULT_STATUS_CACHE_MAX_ENTRIES)
    }

    /// Create a cache with a custom TTL and the default 128-entry bound.
    pub fn with_ttl(ttl: Duration) -> Self {
        Self::with_ttl_and_capacity(ttl, DEFAULT_STATUS_CACHE_MAX_ENTRIES)
    }

    /// Create a cache with custom TTL and capacity bound (minimum 1).
    pub fn with_ttl_and_capacity(ttl: Duration, max_entries: usize) -> Self {
        Self {
            inner: RwLock::new(StatusCacheInner::default()),
            ttl,
            max_entries: max_entries.max(1),
        }
    }

    /// Configured TTL duration.
    pub fn ttl(&self) -> Duration {
        self.ttl
    }

    /// Current invalidation epoch, incremented atomically on every `invalidate_all()`.
    pub fn epoch(&self) -> u64 {
        self.inner.read().map(|g| g.epoch).unwrap_or(0)
    }

    /// Look up a cached response if present, unexpired, and matching `fingerprint`.
    pub fn get(
        &self,
        key: &str,
        fingerprint: &StatusEnvFingerprint,
    ) -> Option<(Bytes, HeaderMap)> {
        let guard = self.inner.read().ok()?;
        let entry = guard.entries.get(key)?;
        if entry.captured_at.elapsed() < self.ttl && entry.fingerprint == *fingerprint {
            Some((entry.body.clone(), entry.headers.clone()))
        } else {
            None
        }
    }

    /// Insert or refresh a cached response, enforcing the capacity bound.
    pub fn insert(
        &self,
        key: String,
        body: Bytes,
        headers: HeaderMap,
        fingerprint: StatusEnvFingerprint,
    ) {
        let epoch = self.epoch();
        let _ = self.insert_if_epoch(epoch, key, body, headers, fingerprint);
    }

    /// Atomically insert a cached response only if no `invalidate_all()` occurred since
    /// `expected_epoch` was captured before the probe started. Returns `true` if stored.
    pub fn insert_if_epoch(
        &self,
        expected_epoch: u64,
        key: String,
        body: Bytes,
        headers: HeaderMap,
        fingerprint: StatusEnvFingerprint,
    ) -> bool {
        let Ok(mut guard) = self.inner.write() else {
            return false;
        };
        if guard.epoch != expected_epoch {
            return false;
        }
        if !guard.entries.contains_key(&key) && guard.entries.len() >= self.max_entries {
            let ttl = self.ttl;
            guard
                .entries
                .retain(|_, entry| entry.captured_at.elapsed() < ttl);
            while guard.entries.len() >= self.max_entries {
                if let Some(oldest_key) = guard
                    .entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.captured_at)
                    .map(|(k, _)| k.clone())
                {
                    guard.entries.remove(&oldest_key);
                } else {
                    break;
                }
            }
        }
        guard.entries.insert(
            key,
            CachedStatusEntry {
                body,
                headers,
                captured_at: Instant::now(),
                fingerprint,
            },
        );
        true
    }

    /// Remove all cached entries and bump the invalidation epoch atomically so in-flight
    /// probes started before this clear cannot repopulate stale entries.
    pub fn invalidate_all(&self) {
        if let Ok(mut guard) = self.inner.write() {
            guard.epoch = guard.epoch.wrapping_add(1);
            guard.entries.clear();
        }
    }

    /// Current number of stored entries (including any not yet pruned).
    pub fn len(&self) -> usize {
        self.inner.read().map(|g| g.entries.len()).unwrap_or(0)
    }

    /// Returns `true` when no entries are stored.
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Returns `true` for canonical per-toolkit status paths (`/api/toolkits/<id>/status`).
pub fn is_toolkit_status_path(path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/api/toolkits/") else {
        return false;
    };
    let Some(toolkit_id) = rest.strip_suffix("/status") else {
        return false;
    };
    !toolkit_id.is_empty() && !toolkit_id.contains('/')
}

fn is_truthy_flag(val: &str) -> bool {
    let trimmed = val.trim();
    trimmed == "1"
        || trimmed.eq_ignore_ascii_case("true")
        || trimmed.eq_ignore_ascii_case("yes")
}

/// Parse query string and return `(refresh_truthy, nocache_truthy)`.
fn parse_cache_bypass_flags(query: Option<&str>) -> (bool, bool) {
    let Some(q) = query else {
        return (false, false);
    };
    let mut refresh = false;
    let mut nocache = false;
    for pair in q.split('&') {
        if let Some((k, v)) = pair.split_once('=') {
            if k.eq_ignore_ascii_case("refresh") && is_truthy_flag(v) {
                refresh = true;
            } else if k.eq_ignore_ascii_case("nocache") && is_truthy_flag(v) {
                nocache = true;
            }
        }
    }
    (refresh, nocache)
}

/// Returns `true` when `?refresh=true|1|yes` or `?nocache=1|true|yes` is present.
pub fn is_refresh_query(query: Option<&str>) -> bool {
    let (refresh, nocache) = parse_cache_bypass_flags(query);
    refresh || nocache
}

/// Returns `true` when `refresh` or `nocache` Option string is truthy (`1`, `true`, `yes`).
pub fn is_truthy_query_option(val: Option<&str>) -> bool {
    val.is_some_and(is_truthy_flag)
}

fn append_refresh_query(uri: &Uri) -> Option<Uri> {
    let path = uri.path();
    let next_pq = match uri.query() {
        Some(q) if !q.is_empty() => format!("{path}?{q}&refresh=true"),
        _ => format!("{path}?refresh=true"),
    };
    let mut parts = uri.clone().into_parts();
    parts.path_and_query = next_pq.parse().ok();
    Uri::from_parts(parts).ok()
}

/// Axum middleware providing bounded TTL caching and `x-cgs-cache: HIT|MISS` headers
/// for all `GET /api/toolkits/<id>/status` endpoints.
pub async fn status_probe_cache_middleware(
    State(state): State<AppState>,
    mut req: Request,
    next: Next,
) -> Response {
    if req.method() != Method::GET || !is_toolkit_status_path(req.uri().path()) {
        return next.run(req).await;
    }

    let path_key = req.uri().path().to_string();
    let (refresh_flag, nocache_flag) = parse_cache_bypass_flags(req.uri().query());
    let force_refresh = refresh_flag || nocache_flag;
    let cache_epoch = state.status_probe_cache.epoch();
    let fingerprint = StatusEnvFingerprint::capture(&state);

    if !force_refresh {
        if let Some((body, mut headers)) = state.status_probe_cache.get(&path_key, &fingerprint) {
            headers.insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("HIT"));
            let mut resp = Response::new(Body::from(body));
            *resp.status_mut() = StatusCode::OK;
            *resp.headers_mut() = headers;
            return resp;
        }
    } else if nocache_flag && !refresh_flag {
        // Ensure inner toolkit handlers that only check `?refresh=...` also bypass any
        // module-local cache when the caller passed `?nocache=1`.
        if let Some(rewritten) = append_refresh_query(req.uri()) {
            *req.uri_mut() = rewritten;
        }
    }

    let mut resp = next.run(req).await;

    if resp.status() != StatusCode::OK {
        resp.headers_mut()
            .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
        return resp;
    }

    let content_type = resp
        .headers()
        .get(header::CONTENT_TYPE)
        .cloned()
        .unwrap_or_else(|| HeaderValue::from_static("application/json"));
    let is_json = content_type
        .to_str()
        .is_ok_and(|ct| ct.to_ascii_lowercase().starts_with("application/json"));
    let exceeds_hint = resp
        .headers()
        .get(header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|s| s.parse::<usize>().ok())
        .is_some_and(|len| len > MAX_CACHED_STATUS_BODY_BYTES);

    if !is_json || exceeds_hint {
        resp.headers_mut()
            .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
        return resp;
    }

    let (mut parts, body) = resp.into_parts();
    match axum::body::to_bytes(body, MAX_CACHED_STATUS_BODY_BYTES).await {
        Ok(bytes) => {
            // Only populate the cache if neither an env mutation nor an explicit
            // invalidation (`invalidate_status_probe_caches`) raced with the in-flight probe.
            if state.envs.generation() == fingerprint.env_gen {
                let mut cached_headers = parts.headers.clone();
                cached_headers.remove(X_CGS_CACHE_HEADER);
                cached_headers.remove(header::CONTENT_LENGTH);
                state.status_probe_cache.insert_if_epoch(
                    cache_epoch,
                    path_key,
                    bytes.clone(),
                    cached_headers,
                    fingerprint,
                );
            }
            parts
                .headers
                .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
            Response::from_parts(parts, Body::from(bytes))
        }
        Err(_) => {
            let mut err_resp = Response::new(Body::from(
                r#"{"error":"Status response exceeded cacheable size limit"}"#,
            ));
            *err_resp.status_mut() = StatusCode::INTERNAL_SERVER_ERROR;
            err_resp.headers_mut().insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/json"),
            );
            err_resp
                .headers_mut()
                .insert(X_CGS_CACHE_HEADER, HeaderValue::from_static("MISS"));
            err_resp
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    use axum::{routing::get, Json, Router};
    use tower::ServiceExt;

    fn sample_fingerprint(env_gen: u64) -> StatusEnvFingerprint {
        StatusEnvFingerprint {
            env_gen,
            installed_envs: Vec::new(),
            python_exe: "python3".to_string(),
        }
    }

    #[test]
    fn unit_path_and_query_matchers() {
        assert!(is_toolkit_status_path("/api/toolkits/rebound/status"));
        assert!(is_toolkit_status_path("/api/toolkits/emcee-dynesty/status"));
        assert!(!is_toolkit_status_path("/api/toolkits//status"));
        assert!(!is_toolkit_status_path("/api/toolkits/rebound/run"));
        assert!(!is_toolkit_status_path("/api/toolkits/a/b/status"));
        assert!(!is_toolkit_status_path("/api/backends/status"));

        assert!(is_refresh_query(Some("refresh=true")));
        assert!(is_refresh_query(Some("refresh=1")));
        assert!(is_refresh_query(Some("refresh=YES")));
        assert!(is_refresh_query(Some("nocache=1")));
        assert!(is_refresh_query(Some("foo=bar&nocache=true")));
        assert!(!is_refresh_query(None));
        assert!(!is_refresh_query(Some("refresh=0")));
        assert!(!is_refresh_query(Some("refresh=false")));
        assert!(!is_refresh_query(Some("nocache=0")));
    }

    fn json_headers() -> HeaderMap {
        let mut h = HeaderMap::new();
        h.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
        h
    }

    #[test]
    fn unit_cache_hit_miss_bounded_eviction_and_invalidate() {
        let cache = StatusProbeCache::with_ttl_and_capacity(Duration::from_secs(60), 2);
        let fp = sample_fingerprint(0);
        let headers = json_headers();

        assert!(cache.get("/api/toolkits/a/status", &fp).is_none());

        cache.insert(
            "/api/toolkits/a/status".into(),
            Bytes::from_static(br#"{"id":"a"}"#),
            headers.clone(),
            fp.clone(),
        );
        std::thread::sleep(Duration::from_millis(5));
        cache.insert(
            "/api/toolkits/b/status".into(),
            Bytes::from_static(br#"{"id":"b"}"#),
            headers.clone(),
            fp.clone(),
        );
        assert_eq!(cache.len(), 2);

        // Inserting a 3rd entry evicts the oldest ("a") to honor the 2-entry cap.
        std::thread::sleep(Duration::from_millis(5));
        cache.insert(
            "/api/toolkits/c/status".into(),
            Bytes::from_static(br#"{"id":"c"}"#),
            headers,
            fp.clone(),
        );
        assert_eq!(cache.len(), 2);
        assert!(cache.get("/api/toolkits/a/status", &fp).is_none());
        assert_eq!(
            cache.get("/api/toolkits/b/status", &fp).unwrap().0,
            Bytes::from_static(br#"{"id":"b"}"#)
        );
        assert_eq!(
            cache.get("/api/toolkits/c/status", &fp).unwrap().0,
            Bytes::from_static(br#"{"id":"c"}"#)
        );

        // Fingerprint mismatch behaves as a miss.
        assert!(cache
            .get("/api/toolkits/b/status", &sample_fingerprint(1))
            .is_none());

        cache.invalidate_all();
        assert!(cache.is_empty());
    }

    #[test]
    fn unit_in_flight_insert_rejected_after_invalidate() {
        let cache = StatusProbeCache::new();
        let fp = sample_fingerprint(0);
        let pre_probe_epoch = cache.epoch();

        // Explicit invalidation (e.g. POST /api/backends/install or /api/cache/clear)
        // happens while the probe is in flight.
        cache.invalidate_all();

        let stored = cache.insert_if_epoch(
            pre_probe_epoch,
            "/api/toolkits/rebound/status".into(),
            Bytes::from_static(br#"{"stale":true}"#),
            json_headers(),
            fp.clone(),
        );
        assert!(!stored, "stale in-flight probe must not repopulate cache");
        assert!(cache.get("/api/toolkits/rebound/status", &fp).is_none());
    }

    #[test]
    fn unit_cache_ttl_expiry() {
        let cache = StatusProbeCache::with_ttl(Duration::from_millis(25));
        let fp = sample_fingerprint(0);
        cache.insert(
            "/api/toolkits/a/status".into(),
            Bytes::from_static(br#"{"ok":true}"#),
            json_headers(),
            fp.clone(),
        );
        assert!(cache.get("/api/toolkits/a/status", &fp).is_some());
        std::thread::sleep(Duration::from_millis(40));
        assert!(cache.get("/api/toolkits/a/status", &fp).is_none());
    }

    fn build_mock_status_router(
        state: AppState,
        counter: Arc<AtomicUsize>,
    ) -> Router {
        let counter_for_handler = counter;
        Router::new()
            .route(
                "/api/toolkits/mock-probe/status",
                get(move || {
                    let c = Arc::clone(&counter_for_handler);
                    async move {
                        let n = c.fetch_add(1, Ordering::SeqCst) + 1;
                        Json(serde_json::json!({
                            "toolkit_id": "mock-probe",
                            "probe_run": n,
                        }))
                    }
                }),
            )
            .layer(axum::middleware::from_fn_with_state(
                state,
                status_probe_cache_middleware,
            ))
    }

    #[tokio::test]
    async fn middleware_cache_hit_avoids_rerunning_probe_and_returns_identical_payload() {
        let tmp = crate::test_temp::unique_test_dir("status_cache_hit");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let counter = Arc::new(AtomicUsize::new(0));
        let app = build_mock_status_router(state, Arc::clone(&counter));

        // 1st call: MISS, executes probe once.
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let b1 = axum::body::to_bytes(r1.into_body(), 64 * 1024).await.unwrap();
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // 2nd call: HIT, does NOT re-run probe, returns identical payload.
        let r2 = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        let b2 = axum::body::to_bytes(r2.into_body(), 64 * 1024).await.unwrap();
        assert_eq!(counter.load(Ordering::SeqCst), 1);
        assert_eq!(b1, b2);
    }

    #[tokio::test]
    async fn middleware_ttl_expiry_triggers_fresh_probe() {
        let tmp = crate::test_temp::unique_test_dir("status_cache_ttl");
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        state.status_probe_cache = Arc::new(StatusProbeCache::with_ttl(Duration::from_millis(35)));
        let counter = Arc::new(AtomicUsize::new(0));
        let app = build_mock_status_router(state, Arc::clone(&counter));

        // 1st call: MISS -> probe_run = 1
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // Immediate 2nd call: HIT -> probe_run still 1
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // Wait for TTL expiry -> 3rd call: MISS -> probe_run = 2
        tokio::time::sleep(Duration::from_millis(55)).await;
        let r3 = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let v3: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v3["probe_run"], 2);
        assert_eq!(counter.load(Ordering::SeqCst), 2);
    }

    #[tokio::test]
    async fn middleware_refresh_and_nocache_bypass_and_update_cache() {
        let tmp = crate::test_temp::unique_test_dir("status_cache_refresh");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let counter = Arc::new(AtomicUsize::new(0));
        let app = build_mock_status_router(state, Arc::clone(&counter));

        // Seed cache (probe_run = 1)
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

        // ?refresh=true bypasses cache and updates it (probe_run = 2)
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status?refresh=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let v2: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r2.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v2["probe_run"], 2);

        // Plain GET now hits the updated entry (probe_run = 2)
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        let v3: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v3["probe_run"], 2);

        // ?nocache=1 also bypasses cache and updates it (probe_run = 3)
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status?nocache=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let v4: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r4.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v4["probe_run"], 3);

        // Subsequent plain GET hits probe_run = 3
        let r5 = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r5.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        let v5: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r5.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v5["probe_run"], 3);
        assert_eq!(counter.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn middleware_env_mutation_invalidates_cache() {
        let tmp = crate::test_temp::unique_test_dir("status_cache_env_inv");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let counter = Arc::new(AtomicUsize::new(0));
        let app = build_mock_status_router(state.clone(), Arc::clone(&counter));

        // 1st call: MISS -> probe_run = 1
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

        // 2nd call: HIT -> probe_run = 1
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        assert_eq!(counter.load(Ordering::SeqCst), 1);

        // Simulate env mutation (as triggered by EnvsManager::commit/remove/clear_cache)
        state.envs.bump_generation();

        // 3rd call: MISS -> probe_run = 2
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let v3: serde_json::Value =
            serde_json::from_slice(&axum::body::to_bytes(r3.into_body(), 64 * 1024).await.unwrap())
                .unwrap();
        assert_eq!(v3["probe_run"], 2);

        // Explicit invalidation via AppState::invalidate_status_probe_caches
        state.invalidate_status_probe_caches();
        let r4 = app
            .oneshot(
                Request::builder()
                    .uri("/api/toolkits/mock-probe/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        assert_eq!(counter.load(Ordering::SeqCst), 3);
    }

    #[tokio::test]
    async fn backends_status_emits_cache_headers_and_respects_refresh_and_env_invalidation() {
        let tmp = crate::test_temp::unique_test_dir("backends_status_cache_e2e");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = crate::build_router(state.clone());

        // 1. Cold GET /api/backends/status -> MISS
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(r1.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
        let b1 = axum::body::to_bytes(r1.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let s1: crate::backends_api::BackendsStatusResponse = serde_json::from_slice(&b1).unwrap();
        assert!(!s1.probe_cached);

        // 2. Warm GET /api/backends/status -> HIT
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        assert_eq!(r2.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "HIT");
        let b2 = axum::body::to_bytes(r2.into_body(), 1024 * 1024)
            .await
            .unwrap();
        let s2: crate::backends_api::BackendsStatusResponse = serde_json::from_slice(&b2).unwrap();
        assert!(s2.probe_cached);
        assert_eq!(s1.packages.len(), s2.packages.len());

        // 3. ?refresh=true -> MISS
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status?refresh=true")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::OK);
        assert_eq!(r3.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

        // 4. ?nocache=1 -> MISS
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status?nocache=1")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(r4.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");

        // 5. Env mutation invalidates cache -> next plain GET is MISS
        state.envs.bump_generation();
        let r5 = app
            .oneshot(
                Request::builder()
                    .uri("/api/backends/status")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r5.status(), StatusCode::OK);
        assert_eq!(r5.headers().get(&X_CGS_CACHE_HEADER).unwrap(), "MISS");
    }
}
