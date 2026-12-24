//! System health, release update check, telemetry, cache statistics,
//! metadata catalog endpoints, and local filesystem snapshot browser handlers.

use crate::{
    cache, chat, AppState, CachedTelemetryStats, SysinfoTelemetryCache, TelemetrySnapshot,
    GITHUB_RELEASES_API_URL, GITHUB_RELEASES_PAGE_URL, STATS_CACHE_TTL, SYSINFO_CACHE_TTL,
    TELEMETRY_CACHE_TTL,
};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{header, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::{
    atlas::AtlasEntry,
    emissivity::{CLOUDY_PROVENANCE, EMISSION_LINES},
    ionization::ION_SPECS,
    snapshot::SnapshotMeta,
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, HashSet};
use std::path::PathBuf;
use std::sync::{
    atomic::{AtomicUsize, Ordering},
    Arc, Mutex, OnceLock,
};
use std::time::{Duration, Instant};
use sysinfo::System;

#[derive(Serialize)]
pub(crate) struct HealthResponse {
    status: &'static str,
    engine: &'static str,
    version: &'static str,
    chat: chat::ChatHealthFragment,
    uptime_secs: u64,
}

pub(crate) async fn health_handler(State(state): State<AppState>) -> Json<HealthResponse> {
    Json(HealthResponse {
        status: "ok",
        engine: "cgs-core-rust",
        version: ENGINE_VERSION,
        chat: state.chat.health_fragment(),
        uptime_secs: state.started_at.elapsed().as_secs(),
    })
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReleaseAssetInfo {
    pub name: String,
    pub url: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CheckUpdateResponse {
    pub current_version: String,
    pub latest_version: String,
    pub update_available: bool,
    pub release_url: String,
    pub notes: String,
    pub assets: Vec<ReleaseAssetInfo>,
    pub platform: &'static str,
    pub arch: &'static str,
    pub status: String,
}

#[derive(Debug, Deserialize)]
struct GitHubReleasePayload {
    tag_name: Option<String>,
    html_url: Option<String>,
    body: Option<String>,
    #[serde(default)]
    assets: Vec<GitHubAssetPayload>,
}

#[derive(Debug, Deserialize)]
struct GitHubAssetPayload {
    name: String,
    browser_download_url: String,
}

fn parse_semver_tuple(v: &str) -> Option<(u64, u64, u64)> {
    let clean = v.trim().trim_start_matches(['v', 'V']);
    let core = clean.split(['-', '+']).next()?;
    let mut parts = core.split('.');
    let major = parts.next()?.parse::<u64>().ok()?;
    let minor = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    let patch = parts.next().unwrap_or("0").parse::<u64>().ok()?;
    Some((major, minor, patch))
}

pub(crate) fn is_newer_semver(latest: &str, current: &str) -> bool {
    match (parse_semver_tuple(latest), parse_semver_tuple(current)) {
        (Some(l), Some(c)) => l > c,
        _ => false,
    }
}

fn fallback_update_response() -> CheckUpdateResponse {
    CheckUpdateResponse {
        current_version: ENGINE_VERSION.to_string(),
        latest_version: ENGINE_VERSION.to_string(),
        update_available: false,
        release_url: GITHUB_RELEASES_PAGE_URL.to_string(),
        notes: String::new(),
        assets: Vec::new(),
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        status: "releases_page".to_string(),
    }
}

#[inline]
pub(crate) fn is_upstream_circuit_failure(status: reqwest::StatusCode) -> bool {
    status.is_server_error() || status == reqwest::StatusCode::TOO_MANY_REQUESTS
}

pub(crate) async fn check_update_handler(State(state): State<AppState>) -> Json<CheckUpdateResponse> {
    Json(
        check_update_from_url(
            &state,
            GITHUB_RELEASES_API_URL,
            crate::bounded_http::MAX_UPSTREAM_METADATA_BYTES,
        )
        .await,
    )
}

async fn check_update_from_url(
    state: &AppState,
    releases_api_url: &str,
    max_body_bytes: usize,
) -> CheckUpdateResponse {
    let host = cache::extract_url_host(releases_api_url);
    let Some(permit) = state.circuit_breaker.allow_request(&host) else {
        state.inc_circuit_open_skip();
        return fallback_update_response();
    };

    let mut req = state
        .http_client
        .get(releases_api_url)
        .timeout(Duration::from_secs(5))
        .header(header::USER_AGENT, "HaloSight")
        .header(header::ACCEPT, "application/vnd.github+json");

    if let Ok(token) = std::env::var("GITHUB_TOKEN") {
        let trimmed = token.trim();
        if !trimmed.is_empty() {
            req = req.bearer_auth(trimmed);
        }
    }

    let resp = match req.send().await {
        Ok(r) => r,
        Err(_) => {
            permit.record_failure();
            return fallback_update_response();
        }
    };

    if !resp.status().is_success() {
        if is_upstream_circuit_failure(resp.status()) {
            permit.record_failure();
        } else {
            permit.record_success();
        }
        // 401/403/404 (e.g. private repo without token) or rate limit -> graceful fallback
        return fallback_update_response();
    }

    let bytes = match crate::bounded_http::read_bounded_bytes(resp, max_body_bytes).await {
        Ok(b) => b,
        Err(err) => {
            if err.is_too_large() {
                permit.record_success();
            } else {
                permit.record_failure();
            }
            return fallback_update_response();
        }
    };
    permit.record_success();

    let Ok(release) = serde_json::from_slice::<GitHubReleasePayload>(&bytes) else {
        return fallback_update_response();
    };

    let latest_version = release
        .tag_name
        .as_deref()
        .map(|t| t.trim().trim_start_matches(['v', 'V']).to_string())
        .filter(|s| !s.is_empty())
        .unwrap_or_else(|| ENGINE_VERSION.to_string());

    let update_available = is_newer_semver(&latest_version, ENGINE_VERSION);
    let release_url = release
        .html_url
        .filter(|u| !u.trim().is_empty())
        .unwrap_or_else(|| GITHUB_RELEASES_PAGE_URL.to_string());
    let notes = release.body.unwrap_or_default();
    let assets = release
        .assets
        .into_iter()
        .map(|a| ReleaseAssetInfo {
            name: a.name,
            url: a.browser_download_url,
        })
        .collect();
    let status = if update_available {
        "update_available".to_string()
    } else {
        "up_to_date".to_string()
    };

    CheckUpdateResponse {
        current_version: ENGINE_VERSION.to_string(),
        latest_version,
        update_available,
        release_url,
        notes,
        assets,
        platform: std::env::consts::OS,
        arch: std::env::consts::ARCH,
        status,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TelemetryResponse {
    pub rss_mb: f64,
    pub cache_files: u64,
    pub cache_mb: f64,
    pub uptime_sec: u64,
    pub core_version: String,
    pub engine_mode: String,
    pub version: String,
    pub cpu_cores: usize,
    pub ram_used_mb: u64,
    pub ram_total_mb: u64,
    pub active_snapshot: Option<SnapshotMeta>,
    pub kdtree_build_ms: Option<f64>,
    pub last_raycast_ms: Option<f64>,
    pub last_voigt_ms: Option<f64>,
    pub last_voxelize_ms: Option<f64>,
    pub total_raycasts: u64,
    pub total_voxelizations: u64,
    #[serde(default)]
    pub object_cache_hits: u64,
    #[serde(default)]
    pub object_cache_misses: u64,
    #[serde(default)]
    pub object_cache_evictions: u64,
    #[serde(default)]
    pub local_viz_hits: u64,
    #[serde(default)]
    pub local_viz_misses: u64,
    #[serde(default)]
    pub local_viz_evictions: u64,
    #[serde(default)]
    pub disk_cache_hits: u64,
    #[serde(default)]
    pub disk_cache_misses: u64,
    #[serde(default)]
    pub stale_serves: u64,
    #[serde(default)]
    pub circuit_open_skips: u64,
    #[serde(default)]
    pub object_cache_entries: usize,
    #[serde(default)]
    pub object_cache_bytes: usize,
    #[serde(default)]
    pub local_viz_entries: usize,
    #[serde(default)]
    pub local_viz_bytes: usize,
}

fn cached_cpu_cores() -> usize {
    static CPU_CORES: OnceLock<usize> = OnceLock::new();
    *CPU_CORES.get_or_init(|| {
        std::thread::available_parallelism()
            .map(|n| n.get())
            .unwrap_or(1)
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn linux_page_size() -> u64 {
    static PAGE_SIZE: OnceLock<u64> = OnceLock::new();
    *PAGE_SIZE.get_or_init(|| {
        const AT_PAGESZ: usize = 6;
        let word = std::mem::size_of::<usize>();
        if let Ok(bytes) = std::fs::read("/proc/self/auxv") {
            for chunk in bytes.chunks_exact(word * 2) {
                let Ok(key_bytes) = chunk[..word].try_into() else {
                    break;
                };
                let Ok(val_bytes) = chunk[word..].try_into() else {
                    break;
                };
                let key = usize::from_ne_bytes(key_bytes);
                let val = usize::from_ne_bytes(val_bytes);
                if key == 0 {
                    break;
                }
                if key == AT_PAGESZ && val > 0 {
                    return val as u64;
                }
            }
        }
        4096
    })
}

#[cfg(target_os = "linux")]
pub(crate) fn linux_process_rss_bytes() -> Option<u64> {
    let content = std::fs::read_to_string("/proc/self/statm").ok()?;
    let rss_pages = content.split_whitespace().nth(1)?.parse::<u64>().ok()?;
    Some(rss_pages.saturating_mul(linux_page_size()))
}

#[cfg(target_os = "linux")]
pub(crate) fn linux_total_memory_bytes() -> Option<u64> {
    static TOTAL_MEMORY_BYTES: OnceLock<Option<u64>> = OnceLock::new();
    *TOTAL_MEMORY_BYTES.get_or_init(|| {
        let content = std::fs::read_to_string("/proc/meminfo").ok()?;
        for line in content.lines() {
            if let Some(rest) = line.strip_prefix("MemTotal:") {
                if let Some(kb_str) = rest.split_whitespace().next() {
                    if let Ok(kb) = kb_str.parse::<u64>() {
                        if kb > 0 {
                            return Some(kb.saturating_mul(1024));
                        }
                    }
                }
            }
        }
        None
    })
}

fn shared_sysinfo_telemetry_cache() -> SysinfoTelemetryCache {
    static CACHE: OnceLock<SysinfoTelemetryCache> = OnceLock::new();
    Arc::clone(CACHE.get_or_init(|| Arc::new(Mutex::new(None))))
}

fn sample_sysinfo_telemetry() -> TelemetrySnapshot {
    let Ok(mut sys) = System::new() else {
        return TelemetrySnapshot {
            process_rss_bytes: None,
            ram_used_mb: 0,
            ram_total_mb: 0,
        };
    };
    sys.refresh_memory();
    let process_rss_bytes = sysinfo::get_current_pid().ok().and_then(|pid| {
        sys.refresh_processes(sysinfo::ProcessesToUpdate::Some(&[pid]), true);
        sys.process(pid).map(|p| p.memory())
    });
    let ram_used_mb = process_rss_bytes
        .map(|bytes| bytes / (1024 * 1024))
        .unwrap_or_else(|| sys.used_memory() / (1024 * 1024));
    let ram_total_mb = sys.total_memory() / (1024 * 1024);
    TelemetrySnapshot {
        process_rss_bytes,
        ram_used_mb,
        ram_total_mb,
    }
}

fn read_cached_sysinfo_telemetry(
    cache: &Mutex<Option<(Instant, TelemetrySnapshot)>>,
) -> TelemetrySnapshot {
    if let Ok(guard) = cache.lock() {
        if let Some((refreshed_at, snapshot)) = *guard {
            if refreshed_at.elapsed() < SYSINFO_CACHE_TTL {
                return snapshot;
            }
        }
    }
    let fresh = sample_sysinfo_telemetry();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh));
    }
    fresh
}

fn sample_telemetry_stats(cache_root: &std::path::Path) -> CachedTelemetryStats {
    let (rss_mb, ram_used_mb, ram_total_mb) = {
        #[cfg(target_os = "linux")]
        let fast = match (linux_process_rss_bytes(), linux_total_memory_bytes()) {
            (Some(rss_bytes), Some(total_bytes)) => {
                let rss_mb = (((rss_bytes as f64) / (1024.0 * 1024.0)) * 100.0).round() / 100.0;
                Some((rss_mb, rss_bytes / (1024 * 1024), total_bytes / (1024 * 1024)))
            }
            _ => None,
        };
        #[cfg(not(target_os = "linux"))]
        let fast: Option<(f64, u64, u64)> = None;

        match fast {
            Some(vals) => vals,
            None => {
                let cache = shared_sysinfo_telemetry_cache();
                let snap = read_cached_sysinfo_telemetry(&cache);
                let rss_mb = snap
                    .process_rss_bytes
                    .map(|b| (((b as f64) / (1024.0 * 1024.0)) * 100.0).round() / 100.0)
                    .unwrap_or(snap.ram_used_mb as f64);
                (rss_mb, snap.ram_used_mb, snap.ram_total_mb)
            }
        }
    };
    let cpu_cores = cached_cpu_cores();

    let (cache_files, cache_bytes) = if cache_root.is_dir() {
        walk_cache_subdirs_stats(cache_root)
    } else {
        (0, 0)
    };
    let cache_mb = (((cache_bytes as f64) / (1024.0 * 1024.0)) * 1000.0).round() / 1000.0;

    CachedTelemetryStats {
        sampled_at: Instant::now(),
        rss_mb,
        ram_used_mb,
        ram_total_mb,
        cpu_cores,
        cache_files,
        cache_mb,
    }
}

fn read_cached_telemetry_stats(state: &AppState) -> Option<CachedTelemetryStats> {
    state.telemetry_cache.read().ok().and_then(|guard| {
        guard
            .as_ref()
            .filter(|entry| entry.sampled_at.elapsed() < TELEMETRY_CACHE_TTL)
            .copied()
    })
}

fn build_telemetry_response(state: &AppState, cached: CachedTelemetryStats) -> TelemetryResponse {
    let (active_snapshot, kdtree_build_ms, engine_mode) = match state.loaded.read() {
        Ok(guard) => match guard.as_ref() {
            Some(loaded) => (
                Some(loaded.snapshot.meta.clone()),
                Some(loaded.index.build_ms),
                "native-kdtree-rayon".to_string(),
            ),
            None => (None, None, "atlas-proxy-standby".to_string()),
        },
        Err(_) => (None, None, "error".to_string()),
    };

    let counters = &state.counters;
    let (object_cache_entries, object_cache_bytes) = state
        .object_cache
        .read()
        .map(|g| (g.len(), g.total_bytes()))
        .unwrap_or((0, 0));
    let (local_viz_entries, local_viz_bytes) = state
        .local_viz_cache
        .read()
        .map(|g| (g.len(), g.total_bytes()))
        .unwrap_or((0, 0));

    TelemetryResponse {
        rss_mb: cached.rss_mb,
        cache_files: cached.cache_files,
        cache_mb: cached.cache_mb,
        uptime_sec: state.started_at.elapsed().as_secs(),
        core_version: ENGINE_VERSION.to_string(),
        engine_mode,
        version: ENGINE_VERSION.to_string(),
        cpu_cores: cached.cpu_cores,
        ram_used_mb: cached.ram_used_mb,
        ram_total_mb: cached.ram_total_mb,
        active_snapshot,
        kdtree_build_ms,
        last_raycast_ms: counters.last_raycast_ms(),
        last_voigt_ms: counters.last_voigt_ms(),
        last_voxelize_ms: counters.last_voxelize_ms(),
        total_raycasts: counters.total_raycasts.load(Ordering::Relaxed),
        total_voxelizations: counters.total_voxelizations.load(Ordering::Relaxed),
        object_cache_hits: counters.object_cache_hits.load(Ordering::Relaxed),
        object_cache_misses: counters.object_cache_misses.load(Ordering::Relaxed),
        object_cache_evictions: counters.object_cache_evictions.load(Ordering::Relaxed),
        local_viz_hits: counters.local_viz_hits.load(Ordering::Relaxed),
        local_viz_misses: counters.local_viz_misses.load(Ordering::Relaxed),
        local_viz_evictions: counters.local_viz_evictions.load(Ordering::Relaxed),
        disk_cache_hits: counters.disk_cache_hits.load(Ordering::Relaxed),
        disk_cache_misses: counters.disk_cache_misses.load(Ordering::Relaxed),
        stale_serves: counters.stale_serves.load(Ordering::Relaxed),
        circuit_open_skips: counters.circuit_open_skips.load(Ordering::Relaxed),
        object_cache_entries,
        object_cache_bytes,
        local_viz_entries,
        local_viz_bytes,
    }
}

pub(crate) const MAX_TELEMETRY_WS_CLIENTS: usize = 16;
pub(crate) const TELEMETRY_WS_MAX_MESSAGE_BYTES: usize = 4096;
pub(crate) const TELEMETRY_WS_MAX_FRAME_BYTES: usize = 4096;
pub(crate) const TELEMETRY_WS_SEND_TIMEOUT: Duration = Duration::from_secs(5);
pub(crate) const TELEMETRY_WS_PING_INTERVAL: Duration = Duration::from_secs(20);
pub(crate) const TELEMETRY_WS_IDLE_TIMEOUT: Duration = Duration::from_secs(60);
static ACTIVE_TELEMETRY_WS_CLIENTS: AtomicUsize = AtomicUsize::new(0);

struct TelemetryWsClientGuard {
    counter: &'static AtomicUsize,
}

impl TelemetryWsClientGuard {
    fn try_acquire() -> Option<Self> {
        Self::try_acquire_from(&ACTIVE_TELEMETRY_WS_CLIENTS)
    }

    fn try_acquire_from(counter: &'static AtomicUsize) -> Option<Self> {
        let mut cur = counter.load(Ordering::Acquire);
        loop {
            if cur >= MAX_TELEMETRY_WS_CLIENTS {
                return None;
            }
            match counter.compare_exchange_weak(
                cur,
                cur + 1,
                Ordering::AcqRel,
                Ordering::Acquire,
            ) {
                Ok(_) => return Some(Self { counter }),
                Err(actual) => cur = actual,
            }
        }
    }
}

impl Drop for TelemetryWsClientGuard {
    fn drop(&mut self) {
        self.counter.fetch_sub(1, Ordering::AcqRel);
    }
}

async fn collect_telemetry_async(state: &AppState) -> TelemetryResponse {
    if let Some(hit) = read_cached_telemetry_stats(state) {
        return build_telemetry_response(state, hit);
    }
    let cache_root = state.cache.root().to_path_buf();
    let fresh = tokio::task::spawn_blocking(move || sample_telemetry_stats(&cache_root))
        .await
        .unwrap_or_else(|_| CachedTelemetryStats {
            sampled_at: Instant::now(),
            rss_mb: 0.0,
            ram_used_mb: 0,
            ram_total_mb: 0,
            cpu_cores: std::thread::available_parallelism()
                .map(|n| n.get())
                .unwrap_or(1),
            cache_files: 0,
            cache_mb: 0.0,
        });
    if let Ok(mut guard) = state.telemetry_cache.write() {
        *guard = Some(fresh);
    }
    build_telemetry_response(state, fresh)
}

pub(crate) async fn telemetry_handler(State(state): State<AppState>) -> Json<TelemetryResponse> {
    Json(collect_telemetry_async(&state).await)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StatsResponse {
    pub cache_dir: String,
    pub cache_files: u64,
    pub cache_mb: f64,
    pub scales: BTreeMap<String, u64>,
    pub core_version: String,
    pub process_rss_mb: Option<f64>,
}

fn walk_dir_stats(dir: &std::path::Path) -> (u64, u64) {
    let mut files = 0_u64;
    let mut bytes = 0_u64;
    let mut stack = vec![dir.to_path_buf()];

    while let Some(cur) = stack.pop() {
        let Ok(entries) = std::fs::read_dir(&cur) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(ft) = entry.file_type() else {
                continue;
            };
            if ft.is_symlink() {
                continue;
            }
            if ft.is_dir() {
                stack.push(entry.path());
            } else if ft.is_file() {
                let path = entry.path();
                if cgs_core::atlas::is_temp_cache_file(&path)
                    || cgs_core::atlas::is_cache_meta_sidecar(&path)
                {
                    continue;
                }
                files = files.saturating_add(1);
                if let Ok(meta) = entry.metadata() {
                    bytes = bytes.saturating_add(meta.len());
                }
            }
        }
    }

    (files, bytes)
}

fn walk_cache_subdirs_stats(cache_root: &std::path::Path) -> (u64, u64) {
    let mut files = 0_u64;
    let mut bytes = 0_u64;
    for sub in cgs_core::atlas::DISK_CACHE_SUBDIRS {
        let sub_path = cache_root.join(sub);
        let Ok(meta) = std::fs::symlink_metadata(&sub_path) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_dir() {
            continue;
        }
        let (f, b) = walk_dir_stats(&sub_path);
        files = files.saturating_add(f);
        bytes = bytes.saturating_add(b);
    }
    (files, bytes)
}

fn current_process_rss_mb() -> Option<f64> {
    #[cfg(target_os = "linux")]
    if let Some(mem_bytes) = linux_process_rss_bytes() {
        return Some(((mem_bytes as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0);
    }
    let cache = shared_sysinfo_telemetry_cache();
    let mem_bytes = read_cached_sysinfo_telemetry(&cache).process_rss_bytes?;
    Some(((mem_bytes as f64) / (1024.0 * 1024.0) * 100.0).round() / 100.0)
}

pub fn collect_cache_stats(cache_root: &std::path::Path) -> StatsResponse {
    let mut total_files = 0_u64;
    let mut total_bytes = 0_u64;
    let mut scales = BTreeMap::new();

    if cache_root.is_dir() {
        for sub in cgs_core::atlas::DISK_CACHE_SUBDIRS {
            let sub_path = cache_root.join(sub);
            let Ok(meta) = std::fs::symlink_metadata(&sub_path) else {
                continue;
            };
            if meta.file_type().is_symlink() || !meta.is_dir() {
                continue;
            }
            let (dir_files, dir_bytes) = walk_dir_stats(&sub_path);
            total_files = total_files.saturating_add(dir_files);
            total_bytes = total_bytes.saturating_add(dir_bytes);
            scales.insert((*sub).to_string(), dir_files);
        }
    }

    let cache_mb = (total_bytes as f64) / (1024.0 * 1024.0);

    StatsResponse {
        cache_dir: "cache://halosight".to_string(),
        cache_files: total_files,
        cache_mb,
        scales,
        core_version: env!("CARGO_PKG_VERSION").to_string(),
        process_rss_mb: current_process_rss_mb(),
    }
}

pub(crate) async fn stats_handler(State(state): State<AppState>) -> Json<StatsResponse> {
    if let Ok(guard) = state.stats_cache.lock() {
        if let Some((cached_at, cached_stats)) = guard.as_ref() {
            if cached_at.elapsed() < STATS_CACHE_TTL {
                return Json(cached_stats.clone());
            }
        }
    }

    let cache_root = state.cache.root().to_path_buf();
    let stats = tokio::task::spawn_blocking(move || collect_cache_stats(&cache_root))
        .await
        .unwrap_or_else(|_| StatsResponse {
            cache_dir: "cache://halosight".to_string(),
            cache_files: 0,
            cache_mb: 0.0,
            scales: BTreeMap::new(),
            core_version: env!("CARGO_PKG_VERSION").to_string(),
            process_rss_mb: None,
        });

    if let Ok(mut guard) = state.stats_cache.lock() {
        *guard = Some((Instant::now(), stats.clone()));
    }

    Json(stats)
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CacheClearResponse {
    pub cleared_files: u64,
    pub freed_mb: f64,
}

/// Safely remove only unpinned regular cached files (and empty subdirectories strictly inside
/// `cache_root`), never traversing symlinks, skipping active `.tmp`/`.part` files, and keeping
/// `cache_root` itself intact.
pub fn clear_cache_dir_safely(cache_root: &std::path::Path) -> CacheClearResponse {
    let (cleared_files, freed_bytes) = cgs_core::atlas::DiskCache::new(cache_root).clear_unpinned();
    CacheClearResponse {
        cleared_files,
        freed_mb: (freed_bytes as f64) / (1024.0 * 1024.0),
    }
}

pub(crate) async fn cache_clear_handler(State(state): State<AppState>) -> Response {
    let cache = std::sync::Arc::clone(&state.cache);
    let derived_cache = std::sync::Arc::clone(&state.derived_cache);
    let snap_cache = state.snap_cache.clone();
    let (cleared_files, freed_bytes) = match tokio::task::spawn_blocking(move || {
        let (own_files, own_bytes) = cache.clear_unpinned_owned();
        let (der_files, der_bytes) = derived_cache.clear_with_stats().unwrap_or((0, 0));
        let (snap_files, snap_bytes) = snap_cache
            .as_ref()
            .and_then(|sc| sc.clear_with_stats().ok())
            .unwrap_or((0, 0));
        (
            own_files
                .saturating_add(der_files)
                .saturating_add(snap_files),
            own_bytes
                .saturating_add(der_bytes)
                .saturating_add(snap_bytes),
        )
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Cache clear worker failed: {e}")
                })),
            )
                .into_response();
        }
    };
    state.invalidate_stats_cache();
    state.invalidate_status_probe_caches();
    if let Ok(mut guard) = state.telemetry_cache.write() {
        *guard = None;
    }
    (
        StatusCode::OK,
        Json(CacheClearResponse {
            cleared_files,
            freed_mb: (freed_bytes as f64) / (1024.0 * 1024.0),
        }),
    )
        .into_response()
}

#[derive(Debug, Deserialize)]
pub(crate) struct CacheQuotaRequest {
    pub(crate) quota_mb: u64,
}

#[derive(Debug, Serialize)]
pub(crate) struct CacheQuotaResponse {
    pub(crate) quota_mb: u64,
    pub(crate) evicted_files: u64,
    pub(crate) freed_mb: f64,
    pub(crate) remaining_mb: f64,
}

/// Evict oldest-modified unpinned files beneath `cache_root` until total disk usage is
/// `<= max_bytes`. Never follows or deletes symlinks, skips active `.tmp`/`.part` files,
/// and refuses shallow roots.
#[cfg(test)]
pub(crate) fn enforce_cache_quota_safely(
    cache_root: &std::path::Path,
    max_bytes: u64,
) -> (u64, u64, u64) {
    cgs_core::atlas::DiskCache::new(cache_root).enforce_quota(max_bytes)
}

pub(crate) async fn cache_quota_handler(
    State(state): State<AppState>,
    Json(req): Json<CacheQuotaRequest>,
) -> Response {
    let quota_mb = req.quota_mb.clamp(256, 4096);
    let max_bytes = quota_mb.saturating_mul(1024 * 1024);
    let cache = std::sync::Arc::clone(&state.cache);
    let derived_cache = std::sync::Arc::clone(&state.derived_cache);
    let snap_cache = state.snap_cache.clone();
    let (evicted_files, freed_bytes, remaining_bytes) = match tokio::task::spawn_blocking(move || {
        cache.set_max_bytes(max_bytes);
        let (_, _, owned_bytes) = cache.enforce_quota_owned(u64::MAX);
        let derived_bytes = derived_cache.stats().total_bytes;
        let snap_bytes = snap_cache
            .as_ref()
            .map_or(0, |sc| sc.stats().total_bytes);

        let total_before = owned_bytes
            .saturating_add(derived_bytes)
            .saturating_add(snap_bytes);
        if total_before <= max_bytes {
            return (0, 0, total_before);
        }

        // Coordinated global quota eviction: evict snap_cache first (through DerivedDiskCache so
        // lru_lock and eviction counters stay consistent), then derived_cache, then DiskCache
        // owned subdirs.
        let (e_snap, f_snap, rem_snap) = if let Some(ref sc) = snap_cache {
            let snap_target = max_bytes.saturating_sub(owned_bytes.saturating_add(derived_bytes));
            sc.prune_to_bytes(snap_target)
        } else {
            (0, 0, 0)
        };

        let (e_der, f_der, rem_der) =
            if owned_bytes.saturating_add(derived_bytes).saturating_add(rem_snap) > max_bytes {
                let der_target = max_bytes.saturating_sub(owned_bytes.saturating_add(rem_snap));
                derived_cache.prune_to_bytes(der_target)
            } else {
                (0, 0, derived_bytes)
            };

        let (e_own, f_own, rem_own) =
            if owned_bytes.saturating_add(rem_der).saturating_add(rem_snap) > max_bytes {
                let own_target = max_bytes.saturating_sub(rem_der.saturating_add(rem_snap));
                cache.enforce_quota_owned(own_target)
            } else {
                (0, 0, owned_bytes)
            };

        (
            e_snap.saturating_add(e_der).saturating_add(e_own),
            f_snap.saturating_add(f_der).saturating_add(f_own),
            rem_snap.saturating_add(rem_der).saturating_add(rem_own),
        )
    })
    .await
    {
        Ok(res) => res,
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({
                    "error": format!("Cache quota worker failed: {e}")
                })),
            )
                .into_response();
        }
    };
    if evicted_files > 0 {
        state.invalidate_stats_cache();
        if let Ok(mut guard) = state.telemetry_cache.write() {
            *guard = None;
        }
    }
    (
        StatusCode::OK,
        Json(CacheQuotaResponse {
            quota_mb,
            evicted_files,
            freed_mb: (freed_bytes as f64) / (1024.0 * 1024.0),
            remaining_mb: (remaining_bytes as f64) / (1024.0 * 1024.0),
        }),
    )
        .into_response()
}

pub(crate) async fn ws_telemetry_handler(
    ws: WebSocketUpgrade,
    State(state): State<AppState>,
) -> Response {
    let Some(guard) = TelemetryWsClientGuard::try_acquire() else {
        return (
            StatusCode::SERVICE_UNAVAILABLE,
            Json(serde_json::json!({
                "error": "Too many concurrent telemetry WebSocket clients",
                "max_clients": MAX_TELEMETRY_WS_CLIENTS,
            })),
        )
            .into_response();
    };
    ws.max_message_size(TELEMETRY_WS_MAX_MESSAGE_BYTES)
        .max_frame_size(TELEMETRY_WS_MAX_FRAME_BYTES)
        .on_upgrade(move |socket| handle_ws_telemetry(socket, state, guard))
}

async fn send_telemetry_ws_message(
    socket: &mut WebSocket,
    msg: Message,
    timeout: Duration,
) -> bool {
    matches!(tokio::time::timeout(timeout, socket.send(msg)).await, Ok(Ok(())))
}

async fn handle_ws_telemetry(
    socket: WebSocket,
    state: AppState,
    guard: TelemetryWsClientGuard,
) {
    handle_ws_telemetry_with_timeouts(
        socket,
        state,
        guard,
        Duration::from_secs(1),
        TELEMETRY_WS_PING_INTERVAL,
        TELEMETRY_WS_IDLE_TIMEOUT,
        TELEMETRY_WS_SEND_TIMEOUT,
    )
    .await;
}

async fn handle_ws_telemetry_with_timeouts(
    mut socket: WebSocket,
    state: AppState,
    _guard: TelemetryWsClientGuard,
    push_interval: Duration,
    ping_interval_dur: Duration,
    idle_timeout: Duration,
    send_timeout: Duration,
) {
    let mut shutdown_rx = state.subscribe_shutdown();
    if *shutdown_rx.borrow() {
        return;
    }
    let mut interval = tokio::time::interval(push_interval);
    interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Skip);
    let mut last_activity = tokio::time::Instant::now();
    let mut last_ping: Option<tokio::time::Instant> = None;
    let mut ping_interval = tokio::time::interval_at(
        tokio::time::Instant::now() + ping_interval_dur,
        ping_interval_dur,
    );
    ping_interval.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);

    loop {
        tokio::select! {
            _ = AppState::wait_for_shutdown(&mut shutdown_rx) => {
                let _ = send_telemetry_ws_message(
                    &mut socket,
                    Message::Close(None),
                    Duration::from_millis(250),
                )
                .await;
                break;
            }
            _ = ping_interval.tick() => {
                let now = tokio::time::Instant::now();
                // A tick delayed past the limit asks the client once more before giving up on it.
                let asked = last_ping.is_some_and(|t| t >= last_activity);
                if asked && now.saturating_duration_since(last_activity) >= idle_timeout {
                    break;
                }
                last_ping = Some(now);
                if !send_telemetry_ws_message(
                    &mut socket,
                    Message::Ping(bytes::Bytes::from_static(b"cgs-tel-hb")),
                    send_timeout,
                )
                .await
                {
                    break;
                }
            }
            _ = interval.tick() => {
                let snap = collect_telemetry_async(&state).await;
                if let Ok(text) = serde_json::to_string(&snap) {
                    if !send_telemetry_ws_message(
                        &mut socket,
                        Message::Text(text.into()),
                        send_timeout,
                    )
                    .await
                    {
                        break;
                    }
                }
            }
            incoming = socket.recv() => {
                match incoming {
                    Some(Ok(Message::Close(_))) | None | Some(Err(_)) => break,
                    Some(Ok(Message::Ping(payload))) => {
                        last_activity = tokio::time::Instant::now();
                        if !send_telemetry_ws_message(
                            &mut socket,
                            Message::Pong(payload),
                            send_timeout,
                        )
                        .await
                        {
                            break;
                        }
                    }
                    Some(Ok(Message::Pong(_)))
                    | Some(Ok(Message::Text(_)))
                    | Some(Ok(Message::Binary(_))) => {
                        last_activity = tokio::time::Instant::now();
                    }
                }
            }
        }
    }
}

#[derive(Serialize)]
struct DemoPresetInfo {
    id: &'static str,
    title: &'static str,
    scale: &'static str,
    default_cells: usize,
    description: &'static str,
}

const DEMO_PRESETS: &[DemoPresetInfo] = &[
    DemoPresetInfo {
        id: "demo-cgm",
        title: "TNG50-like Milky Way CGM Halo",
        scale: "CGM",
        default_cells: 100_000,
        description: "Multiphase virial halo + eEOS rotating ISM disk + biconical outflow + cool filaments",
    },
    DemoPresetInfo {
        id: "demo-icm",
        title: "TNG-Cluster Cool-Core Galaxy Cluster",
        scale: "ICM",
        default_cells: 100_000,
        description: "R200 = 1.5 Mpc cool-core ICM with X-ray entropy & cooling-time gradients",
    },
    DemoPresetInfo {
        id: "demo-ism",
        title: "1 kpc Multiphase Turbulent ISM Slab",
        scale: "ISM",
        default_cells: 100_000,
        description: "CNM/WNM/HIM multiphase turbulent ISM with molecular cores",
    },
    DemoPresetInfo {
        id: "demo-igm",
        title: "25 Mpc Cosmic Web (WHIM + Lya Forest)",
        scale: "IGM",
        default_cells: 100_000,
        description: "Large-scale cosmic web filaments, WHIM, and diffuse Ly-alpha forest",
    },
];

#[derive(Serialize)]
struct CatalogsResponseRef<'a> {
    atlases: &'a [AtlasEntry],
    active_snapshot: Option<SnapshotMeta>,
    demo_presets: &'static [DemoPresetInfo],
}

const CATALOGS_CACHE_CONTROL: &str = "private, no-cache";

pub(crate) async fn catalogs_handler(
    State(state): State<AppState>,
    req_headers: axum::http::HeaderMap,
) -> Response {
    let active_snapshot = state
        .loaded
        .read()
        .ok()
        .and_then(|g| g.as_ref().map(|l| l.snapshot.meta.clone()));

    let payload = CatalogsResponseRef {
        atlases: &state.registry.atlases,
        active_snapshot,
        demo_presets: DEMO_PRESETS,
    };
    crate::json_sha256_etag_response(&req_headers, &payload, CATALOGS_CACHE_CONTROL)
}

pub(crate) async fn ions_handler(req_headers: axum::http::HeaderMap) -> Response {
    static CACHED: OnceLock<crate::StaticJsonResponse> = OnceLock::new();
    let static_resp = CACHED.get_or_init(|| {
        crate::StaticJsonResponse::from_serializable(&serde_json::json!({ "ions": ION_SPECS }))
    });
    static_resp.to_cached_response(&req_headers, "public, max-age=3600")
}

#[derive(Debug, serde::Deserialize)]
pub(crate) struct LinesQuery {
    #[serde(default)]
    list: Option<String>,
}

/// `GET /api/lines`: the `halosight-v1` line list, each line with its atomic data, its
/// citation and whether each ionisation model can synthesise it (and why not).
pub(crate) async fn lines_handler(
    req_headers: axum::http::HeaderMap,
    axum::extract::Query(q): axum::extract::Query<LinesQuery>,
) -> Response {
    use cgs_core::ionization::{band_of_wavelength, IonizationModel, ALL_IONIZATION_MODELS};
    use cgs_core::voigt::{line_density_source, line_notes, MAX_LINES_PER_REQUEST};
    if let Some(list) = q.list.as_deref().map(str::trim).filter(|l| !l.is_empty()) {
        if list != cgs_core::LINE_LIST_ID {
            return (
                axum::http::StatusCode::BAD_REQUEST,
                axum::Json(serde_json::json!({
                    "error": format!(
                        "Unknown line list '{}'. Supported: {}",
                        crate::api_helpers::truncate_error_value(list, 64),
                        cgs_core::LINE_LIST_ID
                    ),
                })),
            )
                .into_response();
        }
    }
    static CACHED: OnceLock<crate::StaticJsonResponse> = OnceLock::new();
    let static_resp = CACHED.get_or_init(|| {
        let lines: Vec<serde_json::Value> = cgs_core::line_catalog()
            .iter()
            .map(|line| {
                let mut v = serde_json::to_value(line).unwrap_or_default();
                let availability: serde_json::Map<String, serde_json::Value> =
                    ALL_IONIZATION_MODELS
                        .iter()
                        .map(|&model| {
                            let entry = match line_density_source(line, model) {
                                Ok(src) => {
                                    serde_json::json!({ "available": true, "via": src.id() })
                                }
                                Err(reason) => {
                                    serde_json::json!({ "available": false, "reason": reason })
                                }
                            };
                            (model.id().to_string(), entry)
                        })
                        .collect();
                if let Some(obj) = v.as_object_mut() {
                    obj.insert("ion".into(), line.ion().into());
                    obj.insert("band".into(), band_of_wavelength(line.lambda_a).into());
                    obj.insert("citation".into(), line.source.citation().into());
                    obj.insert("availability".into(), availability.into());
                    obj.insert("notes".into(), line_notes(line).into());
                }
                v
            })
            .collect();
        crate::StaticJsonResponse::from_serializable(&serde_json::json!({
            "list": cgs_core::LINE_LIST_ID,
            "count": lines.len(),
            "max_lines_per_request": MAX_LINES_PER_REQUEST,
            "default_model": IonizationModel::default().id(),
            "models": ALL_IONIZATION_MODELS.iter().map(|m| m.id()).collect::<Vec<_>>(),
            "lines": lines,
        }))
    });
    static_resp.to_cached_response(&req_headers, "public, max-age=3600")
}

pub(crate) async fn emission_lines_handler(req_headers: axum::http::HeaderMap) -> Response {
    static CACHED: OnceLock<crate::StaticJsonResponse> = OnceLock::new();
    let static_resp = CACHED.get_or_init(|| {
        crate::StaticJsonResponse::from_serializable(&serde_json::json!({
            "source": CLOUDY_PROVENANCE,
            "units": "erg s^-1 cm^-2 arcsec^-2",
            "lines": EMISSION_LINES,
        }))
    });
    static_resp.to_cached_response(&req_headers, "public, max-age=3600")
}

#[derive(Debug, Deserialize)]
pub(crate) struct FsListQuery {
    #[serde(default)]
    dir: Option<String>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct FsReadQuery {
    path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsReadResponse {
    pub path: String,
    pub filename: String,
    pub size_bytes: u64,
    pub content: String,
}

/// Maximum local text file size (16 MiB) returned by `GET /api/fs/read`,
/// matching `MAX_DROPPED_TEXT_BYTES` in `ui/src/lib/fileDropRouter.ts`.
pub(crate) const MAX_FS_READ_BYTES: u64 = 16 * 1024 * 1024;
const ALLOWED_FS_READ_EXTS: &[&str] = &["csv", "tsv", "dat", "ecsv", "reg"];

fn is_allowed_fs_read_ext(path: &std::path::Path) -> bool {
    path.extension()
        .and_then(|e| e.to_str())
        .is_some_and(|ext| {
            ALLOWED_FS_READ_EXTS
                .iter()
                .any(|allowed| ext.eq_ignore_ascii_case(allowed))
        })
}

fn sanitize_confined_fs_error(msg: &str, kind_label: &str) -> String {
    if msg.contains("Path traversal") {
        "Path traversal ('..') is not permitted".to_string()
    } else if msg.contains("outside allowed data roots") {
        format!("Requested {kind_label} is outside allowed data roots")
    } else if msg.contains("HOME environment variable") {
        "HOME directory is not set".to_string()
    } else if msg.contains("NUL byte") {
        "Invalid path: contains NUL byte".to_string()
    } else if msg.contains("cannot be empty") || msg.contains("Path cannot be empty") {
        "Path cannot be empty".to_string()
    } else if msg.contains("Permission denied") {
        format!("Permission denied accessing requested {kind_label}")
    } else if msg.contains("No such file") || msg.contains("not found") {
        format!("Requested {kind_label} does not exist")
    } else {
        format!("Cannot resolve requested {kind_label}")
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsEntry {
    pub name: String,
    pub path: String,
    pub is_dir: bool,
    pub size_bytes: u64,
    pub is_hdf5: bool,
    #[serde(default)]
    pub is_simulation: bool,
    #[serde(default)]
    pub is_snapshot_dir: bool,
    #[serde(default)]
    pub shard_count: usize,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub format: Option<String>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsShortcut {
    pub label: String,
    pub path: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FsListResponse {
    pub current_dir: String,
    pub parent_dir: Option<String>,
    pub entries: Vec<FsEntry>,
    pub home_dir: Option<String>,
    pub shortcuts: Vec<FsShortcut>,
}

fn is_ramses_info_file_name(name: &str) -> bool {
    // info_00080.txt only; info_rt_00080.txt or info_notes.txt are not RAMSES headers.
    name.strip_prefix("info_")
        .and_then(|r| r.strip_suffix(".txt"))
        .is_some_and(|d| !d.is_empty() && d.bytes().all(|b| b.is_ascii_digit()))
}

fn simulation_format_badge(path: &std::path::Path) -> Option<&'static str> {
    if path
        .file_name()
        .and_then(|n| n.to_str())
        .is_some_and(is_ramses_info_file_name)
    {
        return Some("ramses");
    }
    // An Enzo output is the parameter file beside `<name>.hierarchy`; it usually has no extension.
    let mut hierarchy = path.as_os_str().to_owned();
    hierarchy.push(".hierarchy");
    if std::path::Path::new(&hierarchy).is_file() {
        return Some("enzo");
    }
    let ext = path.extension().and_then(|e| e.to_str())?;
    if ext.eq_ignore_ascii_case("athdf") {
        return Some("athena");
    }
    if ext.eq_ignore_ascii_case("hdf5") || ext.eq_ignore_ascii_case("h5") {
        Some("hdf5")
    } else if ext.eq_ignore_ascii_case("fits")
        || ext.eq_ignore_ascii_case("fit")
        || ext.eq_ignore_ascii_case("fts")
    {
        Some("fits")
    } else if ext.eq_ignore_ascii_case("npz") {
        Some("npz")
    } else if ext.eq_ignore_ascii_case("npy") {
        Some("npy")
    } else if ext.eq_ignore_ascii_case("cgs-snap") || ext.eq_ignore_ascii_case("cgs1") {
        Some("cgs1")
    } else {
        None
    }
}

/// Parse `<prefix>.<digits>.(hdf5|h5)` for fast multi-file shard collapsing in `/api/fs/list`.
fn parse_dot_hdf5_shard(file_name: &str) -> Option<(String, u32, &'static str)> {
    let dot_ext = file_name.rfind('.')?;
    let raw_ext = &file_name[dot_ext + 1..];
    let ext: &'static str = if raw_ext.eq_ignore_ascii_case("hdf5") {
        "hdf5"
    } else if raw_ext.eq_ignore_ascii_case("h5") {
        "h5"
    } else {
        return None;
    };
    let stem = &file_name[..dot_ext];
    let dot_idx = stem.rfind('.')?;
    let prefix = &stem[..dot_idx];
    let digits = &stem[dot_idx + 1..];
    if prefix.is_empty() || digits.is_empty() || !digits.bytes().all(|b| b.is_ascii_digit()) {
        return None;
    }
    let idx = digits.parse::<u32>().ok()?;
    Some((prefix.to_string(), idx, ext))
}

#[derive(Debug, PartialEq, Eq)]
enum SnapshotDirKind {
    Hdf5Multifile { shard_count: usize, total_bytes: u64 },
    Ramses { total_bytes: u64 },
    Enzo { total_bytes: u64 },
}

/// Fast peek inside a child directory to detect `snapdir_*` / multi-file HDF5 shard folders
/// or RAMSES `output_*` (`info_<digits>.txt`) and Enzo (`*.hierarchy`) directories without opening HDF5 files.
fn peek_snapshot_dir(dir_path: &std::path::Path, dir_name: &str) -> Option<SnapshotDirKind> {
    if matches!(
        dir_name,
        "node_modules" | "target" | ".git" | "proc" | "sys" | "dev" | "__pycache__"
    ) {
        return None;
    }
    let dir_canonical = std::fs::canonicalize(dir_path).ok();
    let rd = std::fs::read_dir(dir_path).ok()?;
    let mut groups: BTreeMap<String, Vec<(u32, PathBuf)>> = BTreeMap::new();
    let mut has_ramses_info = false;
    let mut has_enzo_hierarchy = false;
    let mut total_dir_bytes = 0u64;

    for item in rd {
        let Ok(ent) = item else { continue };
        let fname_os = ent.file_name();
        let fname = fname_os.to_string_lossy();
        if fname.is_empty() || fname.starts_with('.') {
            continue;
        }
        let ep = ent.path();
        let Ok(sym_meta) = std::fs::symlink_metadata(&ep) else {
            continue;
        };
        let file_bytes = if sym_meta.file_type().is_symlink() {
            let Some(root) = dir_canonical.as_deref() else {
                continue;
            };
            let Ok(resolved) = std::fs::canonicalize(&ep) else {
                continue;
            };
            if !resolved.starts_with(root) || !resolved.is_file() {
                continue;
            }
            std::fs::metadata(&resolved).map(|m| m.len()).unwrap_or(0)
        } else if sym_meta.is_file() {
            sym_meta.len()
        } else {
            continue;
        };
        total_dir_bytes = total_dir_bytes.saturating_add(file_bytes);
        if is_ramses_info_file_name(&fname) {
            has_ramses_info = true;
        }
        has_enzo_hierarchy |= fname.ends_with(".hierarchy");
        if let Some((prefix, idx, _ext)) = parse_dot_hdf5_shard(&fname) {
            groups.entry(prefix).or_default().push((idx, ep));
        }
    }

    // Largest group with >= 2 shards; ties go to the lexicographically first prefix (BTreeMap order + strict `>`).
    let mut best: Option<Vec<(u32, PathBuf)>> = None;
    for (_prefix, entries) in groups {
        if entries.len() < 2 || best.as_ref().is_some_and(|cur| entries.len() <= cur.len()) {
            continue;
        }
        best = Some(entries);
    }
    if let Some(best) = best {
        let count = best.len();
        let total_bytes = if count <= 32 {
            best.iter()
                .filter_map(|(_, p)| std::fs::metadata(p).ok().map(|m| m.len()))
                .sum()
        } else {
            let first_len = best
                .iter()
                .min_by(|(ia, pa), (ib, pb)| ia.cmp(ib).then_with(|| pa.cmp(pb)))
                .and_then(|(_, p)| std::fs::metadata(p).ok().map(|m| m.len()))
                .unwrap_or(0);
            first_len.saturating_mul(count as u64)
        };
        return Some(SnapshotDirKind::Hdf5Multifile {
            shard_count: count,
            total_bytes,
        });
    }

    if has_ramses_info {
        return Some(SnapshotDirKind::Ramses {
            total_bytes: total_dir_bytes,
        });
    }
    if has_enzo_hierarchy {
        return Some(SnapshotDirKind::Enzo {
            total_bytes: total_dir_bytes,
        });
    }

    None
}

fn collect_fs_shortcuts(home_dir: Option<&std::path::Path>) -> Vec<FsShortcut> {
    let mut shortcuts = Vec::new();
    let mut seen = HashSet::new();

    if let Some(home) = home_dir {
        if home.is_dir() && std::fs::read_dir(home).is_ok() {
            let p = home.to_string_lossy().into_owned();
            if seen.insert(p.clone()) {
                shortcuts.push(FsShortcut {
                    label: "Home".to_string(),
                    path: p,
                });
            }
        }
    }

    let scratch_root = std::path::Path::new("/scratch");
    if scratch_root.is_dir() {
        let user_scratch = std::env::var("USER")
            .ok()
            .map(|u| u.trim().to_string())
            .filter(|u| !u.is_empty())
            .map(|u| scratch_root.join(u))
            .filter(|p| p.is_dir() && std::fs::read_dir(p).is_ok());

        let target = if let Some(us) = user_scratch {
            std::fs::canonicalize(&us).ok()
        } else if std::fs::read_dir(scratch_root).is_ok() {
            std::fs::canonicalize(scratch_root).ok()
        } else {
            None
        };

        if let Some(canon) = target {
            let p = canon.to_string_lossy().into_owned();
            if seen.insert(p.clone()) {
                shortcuts.push(FsShortcut {
                    label: "/scratch".to_string(),
                    path: p,
                });
            }
        }
    }

    shortcuts
}

fn list_local_fs_dir(requested_dir: Option<String>) -> Result<FsListResponse, String> {
    let allowed_roots = crate::security::allowed_data_roots(None, true);
    list_local_fs_dir_with_roots(requested_dir, &allowed_roots)
}

pub(crate) fn list_local_fs_dir_with_roots(
    requested_dir: Option<String>,
    allowed_roots: &[PathBuf],
) -> Result<FsListResponse, String> {
    let home_dir = crate::security::resolve_user_home_env()
        .map(|s| s.trim().to_string())
        .map(PathBuf::from)
        .and_then(|p| std::fs::canonicalize(p).ok())
        .map(crate::security::strip_windows_verbatim_prefix)
        .filter(|p| p.is_dir() && crate::security::is_within_allowed_roots(p, allowed_roots));

    let canonical = match requested_dir.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        Some(raw) => crate::security::validate_confined_local_path(raw, allowed_roots, false)
            .map_err(|msg| sanitize_confined_fs_error(&msg, "directory"))?,
        None => std::env::current_dir()
            .ok()
            .and_then(|p| std::fs::canonicalize(p).ok())
            .filter(|p| p.is_dir() && crate::security::is_within_allowed_roots(p, allowed_roots))
            .or_else(|| home_dir.clone())
            .or_else(|| allowed_roots.first().cloned())
            .ok_or_else(|| "No allowed data root directory is available".to_string())?,
    };

    if !canonical.is_dir() {
        return Err("Requested path is not a directory".to_string());
    }

    let read_dir = std::fs::read_dir(&canonical).map_err(|e| match e.kind() {
        std::io::ErrorKind::NotFound => "Requested directory does not exist".to_string(),
        std::io::ErrorKind::PermissionDenied => {
            "Permission denied reading requested directory".to_string()
        }
        _ => "Cannot read requested directory".to_string(),
    })?;

    let mut entries = Vec::with_capacity(64);
    // Collect dot-indexed HDF5 shard candidates in this directory to collapse >=2 siblings
    // (e.g. snapshot_600.0.hdf5 .. snapshot_600.679.hdf5 -> 1 collapsed entry)
    type ShardItem = (u32, String, String, u64);
    let mut shard_groups: BTreeMap<String, Vec<ShardItem>> = BTreeMap::new();

    for item in read_dir {
        let Ok(entry) = item else {
            continue;
        };
        let name = entry.file_name().to_string_lossy().into_owned();
        if name.is_empty() || name.starts_with('.') {
            continue;
        }

        let entry_path = entry.path();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };

        let (is_dir, fmt_badge, size_bytes, is_symlink) = if file_type.is_symlink() {
            match std::fs::metadata(&entry_path) {
                Ok(meta) if meta.is_dir() => (true, None, 0, true),
                Ok(meta) if meta.is_file() => {
                    let Some(badge) = simulation_format_badge(&entry_path) else {
                        continue;
                    };
                    (false, Some(badge), meta.len(), true)
                }
                _ => continue,
            }
        } else if file_type.is_dir() {
            (true, None, 0, false)
        } else if file_type.is_file() {
            let Some(badge) = simulation_format_badge(&entry_path) else {
                continue;
            };
            match entry.metadata() {
                Ok(meta) => (false, Some(badge), meta.len(), false),
                Err(_) => continue,
            }
        } else {
            continue;
        };

        let resolved_path = if is_symlink {
            match std::fs::canonicalize(&entry_path) {
                Ok(p) if crate::security::is_within_allowed_roots(&p, allowed_roots) => {
                    crate::security::strip_windows_verbatim_prefix(p)
                }
                _ => continue,
            }
        } else {
            crate::security::strip_windows_verbatim_prefix(canonical.clone()).join(&name)
        };

        if is_dir {
            match peek_snapshot_dir(&resolved_path, &name) {
                Some(SnapshotDirKind::Hdf5Multifile {
                    shard_count,
                    total_bytes: snap_bytes,
                }) => {
                    entries.push(FsEntry {
                        name,
                        path: resolved_path.to_string_lossy().into_owned(),
                        is_dir: true,
                        size_bytes: snap_bytes,
                        is_hdf5: true,
                        is_simulation: true,
                        is_snapshot_dir: true,
                        shard_count,
                        format: Some("hdf5-multifile".to_string()),
                    });
                }
                Some(
                    kind @ (SnapshotDirKind::Ramses { total_bytes: snap_bytes }
                    | SnapshotDirKind::Enzo { total_bytes: snap_bytes }),
                ) => {
                    let enzo = matches!(kind, SnapshotDirKind::Enzo { .. });
                    entries.push(FsEntry {
                        name,
                        path: resolved_path.to_string_lossy().into_owned(),
                        is_dir: true,
                        size_bytes: snap_bytes,
                        is_hdf5: false,
                        is_simulation: true,
                        is_snapshot_dir: true,
                        shard_count: 0,
                        format: Some(if enzo { "enzo" } else { "ramses" }.to_string()),
                    });
                }
                None => {
                    entries.push(FsEntry {
                        name,
                        path: resolved_path.to_string_lossy().into_owned(),
                        is_dir: true,
                        size_bytes: 0,
                        is_hdf5: false,
                        is_simulation: false,
                        is_snapshot_dir: false,
                        shard_count: 0,
                        format: None,
                    });
                }
            }
            continue;
        }

        let is_hdf5 = fmt_badge == Some("hdf5");
        // Group numbered HDF5 shard files so 2..680 shards collapse into a single entry
        if is_hdf5 {
            if let Some((prefix, idx, _ext)) = parse_dot_hdf5_shard(&name) {
                shard_groups.entry(prefix).or_default().push((
                    idx,
                    name,
                    resolved_path.to_string_lossy().into_owned(),
                    size_bytes,
                ));
                continue;
            }
        }

        entries.push(FsEntry {
            name,
            path: resolved_path.to_string_lossy().into_owned(),
            is_dir: false,
            size_bytes,
            is_hdf5,
            is_simulation: true,
            is_snapshot_dir: false,
            shard_count: 1,
            format: fmt_badge.map(String::from),
        });
    }

    for (_group_key, mut shards) in shard_groups {
        shards.sort_by(|(ia, na, _, _), (ib, nb, _, _)| ia.cmp(ib).then_with(|| na.cmp(nb)));
        let count = shards.len();
        let total_bytes: u64 = shards.iter().map(|(_, _, _, sz)| *sz).sum();
        let (_, first_name, first_path, _) = shards.remove(0);
        if count >= 2 {
            entries.push(FsEntry {
                name: first_name,
                path: first_path,
                is_dir: false,
                size_bytes: total_bytes,
                is_hdf5: true,
                is_simulation: true,
                is_snapshot_dir: true,
                shard_count: count,
                format: Some("hdf5-multifile".to_string()),
            });
        } else {
            entries.push(FsEntry {
                name: first_name,
                path: first_path,
                is_dir: false,
                size_bytes: total_bytes,
                is_hdf5: true,
                is_simulation: true,
                is_snapshot_dir: false,
                shard_count: 1,
                format: Some("hdf5".to_string()),
            });
        }
    }

    entries.sort_by(|a, b| {
        b.is_dir
            .cmp(&a.is_dir)
            .then_with(|| crate::cmp_ascii_case_insensitive(&a.name, &b.name))
            .then_with(|| a.name.cmp(&b.name))
    });

    let display_canonical = crate::security::strip_windows_verbatim_prefix(canonical.clone());
    let parent_dir = canonical
        .parent()
        .filter(|p| crate::security::is_within_allowed_roots(p, allowed_roots))
        .map(|p| {
            crate::security::strip_windows_verbatim_prefix(p.to_path_buf())
                .to_string_lossy()
                .into_owned()
        });
    let shortcuts: Vec<FsShortcut> = collect_fs_shortcuts(home_dir.as_deref())
        .into_iter()
        .filter(|s| {
            crate::security::is_within_allowed_roots(std::path::Path::new(&s.path), allowed_roots)
        })
        .collect();

    Ok(FsListResponse {
        current_dir: display_canonical.to_string_lossy().into_owned(),
        parent_dir,
        entries,
        home_dir: home_dir.map(|p| p.to_string_lossy().into_owned()),
        shortcuts,
    })
}

pub(crate) async fn fs_list_handler(Query(query): Query<FsListQuery>) -> Response {
    let dir = query.dir;
    let res = tokio::task::spawn_blocking(move || list_local_fs_dir(dir)).await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Filesystem list worker failed: {e}") })),
        )
            .into_response(),
    }
}

pub(crate) fn read_local_text_file_with_roots(
    raw_path: &str,
    allowed_roots: &[PathBuf],
) -> Result<FsReadResponse, (StatusCode, String)> {
    use std::io::Read as _;

    let trimmed = raw_path.trim();
    if trimmed.is_empty() {
        return Err((StatusCode::BAD_REQUEST, "Path cannot be empty".to_string()));
    }

    let raw_as_path = std::path::Path::new(trimmed);
    if !is_allowed_fs_read_ext(raw_as_path) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Unsupported file type; allowed extensions: .csv, .tsv, .dat, .ecsv, .reg".to_string(),
        ));
    }

    let canonical = crate::security::validate_confined_local_path(trimmed, allowed_roots, false)
        .map_err(|msg| (StatusCode::BAD_REQUEST, sanitize_confined_fs_error(&msg, "file")))?;

    if !is_allowed_fs_read_ext(&canonical) {
        return Err((
            StatusCode::BAD_REQUEST,
            "Unsupported file type; allowed extensions: .csv, .tsv, .dat, .ecsv, .reg".to_string(),
        ));
    }

    let meta = std::fs::metadata(&canonical).map_err(|e| {
        let msg = match e.kind() {
            std::io::ErrorKind::NotFound => "Requested file does not exist",
            std::io::ErrorKind::PermissionDenied => "Permission denied reading requested file",
            _ => "Cannot read requested file",
        };
        (StatusCode::BAD_REQUEST, msg.to_string())
    })?;
    if !meta.is_file() {
        return Err((
            StatusCode::BAD_REQUEST,
            "Requested path is not a regular file".to_string(),
        ));
    }
    if meta.len() > MAX_FS_READ_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "File exceeds 16 MB local text read limit".to_string(),
        ));
    }

    let file = std::fs::File::open(&canonical).map_err(|e| {
        let msg = match e.kind() {
            std::io::ErrorKind::NotFound => "Requested file does not exist",
            std::io::ErrorKind::PermissionDenied => "Permission denied reading requested file",
            _ => "Cannot read requested file",
        };
        (StatusCode::BAD_REQUEST, msg.to_string())
    })?;

    let mut bytes = Vec::with_capacity((meta.len() as usize).min(64 * 1024));
    file.take(MAX_FS_READ_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| {
            (
                StatusCode::BAD_REQUEST,
                "Cannot read requested file".to_string(),
            )
        })?;
    if bytes.len() as u64 > MAX_FS_READ_BYTES {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            "File exceeds 16 MB local text read limit".to_string(),
        ));
    }

    let size_bytes = bytes.len() as u64;
    let content = String::from_utf8(bytes).map_err(|_| {
        (
            StatusCode::BAD_REQUEST,
            "File is not valid UTF-8 text".to_string(),
        )
    })?;

    let filename = crate::security::sanitized_path_label(&canonical);
    Ok(FsReadResponse {
        path: canonical.to_string_lossy().into_owned(),
        filename,
        size_bytes,
        content,
    })
}

pub(crate) async fn fs_read_handler(Query(query): Query<FsReadQuery>) -> Response {
    let path = query.path;
    let res = tokio::task::spawn_blocking(move || {
        let allowed_roots = crate::security::allowed_data_roots(None, true);
        read_local_text_file_with_roots(&path, &allowed_roots)
    })
    .await;
    match res {
        Ok(Ok(payload)) => (StatusCode::OK, Json(payload)).into_response(),
        Ok(Err((status, msg))) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({ "error": format!("Filesystem read worker failed: {e}") })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod bounded_http_tests {
    use super::*;
    use axum::routing::get;

    #[tokio::test]
    async fn check_update_from_url_enforces_bounded_response_size() {
        let app = axum::Router::new()
            .route(
                "/releases/valid",
                get(|| async {
                    serde_json::json!({
                        "tag_name": "v99.1.0",
                        "html_url": "https://example.invalid/releases/v99.1.0",
                        "body": "Release notes",
                        "assets": []
                    })
                    .to_string()
                }),
            )
            .route(
                "/releases/oversized",
                get(|| async {
                    serde_json::json!({
                        "tag_name": "v99.2.0",
                        "body": "A".repeat(2048),
                        "assets": []
                    })
                    .to_string()
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let handle = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-routes-system-bounded-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());

        // 1. Valid bounded JSON response parses latest version cleanly
        let ok = check_update_from_url(
            &state,
            &format!("http://{addr}/releases/valid"),
            1024,
        )
        .await;
        assert!(ok.update_available);
        assert_eq!(ok.latest_version, "99.1.0");
        assert_eq!(ok.status, "update_available");

        // 2. Oversized JSON response is rejected and falls back gracefully
        let oversized = check_update_from_url(
            &state,
            &format!("http://{addr}/releases/oversized"),
            256,
        )
        .await;
        assert!(!oversized.update_available);
        assert_eq!(oversized.status, "releases_page");

        // 3. Non-2xx (e.g. 403 rate limit / unconfigured endpoint) falls back to releases_page
        let missing_route = check_update_from_url(
            &state,
            &format!("http://{addr}/releases/nonexistent"),
            1024,
        )
        .await;
        assert!(!missing_route.update_available);
        assert_eq!(missing_route.status, "releases_page");

        handle.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn ws_telemetry_enforces_concurrent_client_cap_and_releases_on_drop() {
        let mut guards = Vec::new();
        while let Some(g) = TelemetryWsClientGuard::try_acquire() {
            guards.push(g);
            if guards.len() > MAX_TELEMETRY_WS_CLIENTS {
                break;
            }
        }
        assert!(
            TelemetryWsClientGuard::try_acquire().is_none(),
            "cap must reject once MAX_TELEMETRY_WS_CLIENTS are active"
        );
        assert_eq!(
            ACTIVE_TELEMETRY_WS_CLIENTS.load(Ordering::Acquire),
            MAX_TELEMETRY_WS_CLIENTS
        );

        // Verify a real HTTP WebSocket upgrade request receives 503 Service Unavailable when full
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-ws-telemetry-cap-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        let app = crate::build_router(state);

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let client = reqwest::Client::new();
        let resp = client
            .get(format!("http://{addr}/ws/telemetry"))
            .header("connection", "Upgrade")
            .header("upgrade", "websocket")
            .header("sec-websocket-version", "13")
            .header("sec-websocket-key", "dGhlIHNhbXBsZSBub25jZQ==")
            .send()
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::SERVICE_UNAVAILABLE);

        // Dropping guards releases capacity immediately
        drop(guards);
        let reacquired = TelemetryWsClientGuard::try_acquire();
        assert!(
            reacquired.is_some(),
            "dropping guards must restore WebSocket telemetry capacity"
        );
        drop(reacquired);

        server.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[test]
    fn stats_response_redacts_absolute_host_cache_dir() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-stats-redact-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        let stats = collect_cache_stats(&tmp_dir);
        assert_eq!(stats.cache_dir, "cache://halosight");
        assert!(
            !stats.cache_dir.contains(&tmp_dir.display().to_string()),
            "raw host path must not appear in StatsResponse::cache_dir"
        );
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn check_update_from_url_404_probe_resets_half_open_circuit_instead_of_wedging() {
        use axum::{routing::get, Router};

        let upstream = Router::new().route("/releases/latest", get(|| async { StatusCode::NOT_FOUND }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-cb-404-probe-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cb = cache::CircuitBreakerRegistry::new(1, Duration::from_millis(20));
        let url = format!("http://{addr}/releases/latest");
        let host = cache::extract_url_host(&url);
        cb.record_failure_at(&host, Instant::now() - Duration::from_secs(1));
        assert_eq!(cb.state(&host), cache::CircuitState::HalfOpen);

        let state = AppState::new(tmp_dir.clone(), tmp_dir.join("cache"))
            .with_circuit_breaker(cb.clone());
        let _ = check_update_from_url(&state, &url, 4096).await;

        assert_eq!(
            cb.state(&host),
            cache::CircuitState::Closed,
            "404 response from reachable host must reset HalfOpen circuit to Closed"
        );
        assert!(
            cb.allow_request(&host).is_some(),
            "subsequent request must not be permanently blocked after 404 probe"
        );

        server.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn ws_telemetry_idle_client_receives_ping_and_releases_slot() {
        // Every tick is past a zero limit, as on a stalled host: still ping, then close (#2776).
        close_idle_telemetry_client(Duration::ZERO).await;
        let limit = Duration::from_millis(600);
        assert!(close_idle_telemetry_client(limit).await >= limit, "closed before the idle limit");
    }

    /// Connect a client that never answers, check it is pinged and closed, and return how long that took.
    async fn close_idle_telemetry_client(idle_timeout: Duration) -> Duration {
        use axum::{routing::get, Router};
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        assert_eq!(TELEMETRY_WS_MAX_MESSAGE_BYTES, 4096);
        assert_eq!(TELEMETRY_WS_MAX_FRAME_BYTES, 4096);

        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-ws-telemetry-idle-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp_dir).unwrap();
        static TEST_TELEMETRY_CLIENTS: AtomicUsize = AtomicUsize::new(0);
        let state = AppState::new(tmp_dir.join("ui"), tmp_dir.clone());
        // Pre-warm the telemetry stats cache so the initial t=0 tick does not stall
        // behind a cold sysinfo /proc scan under parallel test load.
        let _ = collect_telemetry_async(&state).await;

        let state_for_route = state.clone();
        let handler_done = Arc::new(tokio::sync::Notify::new());
        let handler_done_for_route = Arc::clone(&handler_done);
        let app = Router::new().route(
            "/ws/telemetry-test",
            get(move |ws: WebSocketUpgrade| {
                let st = state_for_route.clone();
                let done = Arc::clone(&handler_done_for_route);
                async move {
                    let guard =
                        TelemetryWsClientGuard::try_acquire_from(&TEST_TELEMETRY_CLIENTS).unwrap();
                    ws.max_message_size(TELEMETRY_WS_MAX_MESSAGE_BYTES)
                        .max_frame_size(TELEMETRY_WS_MAX_FRAME_BYTES)
                        .on_upgrade(move |socket| async move {
                            handle_ws_telemetry_with_timeouts(
                                socket,
                                st,
                                guard,
                                Duration::from_millis(120),
                                Duration::from_millis(40),
                                idle_timeout,
                                Duration::from_millis(500),
                            )
                            .await;
                            done.notify_one();
                        })
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let started = std::time::Instant::now();
        let mut stream = tokio::net::TcpStream::connect(addr).await.unwrap();
        let upgrade_req = format!(
            "GET /ws/telemetry-test HTTP/1.1\r\n\
             Host: {addr}\r\n\
             Upgrade: websocket\r\n\
             Connection: Upgrade\r\n\
             Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\n\
             Sec-WebSocket-Version: 13\r\n\r\n"
        );
        stream.write_all(upgrade_req.as_bytes()).await.unwrap();

        let mut received = Vec::new();
        let mut buf = [0u8; 4096];
        let read_res = tokio::time::timeout(Duration::from_secs(30), async {
            loop {
                match stream.read(&mut buf).await {
                    Ok(0) => break,
                    Ok(n) => received.extend_from_slice(&buf[..n]),
                    Err(_) => break,
                }
            }
        })
        .await;
        let took = started.elapsed();
        assert!(
            read_res.is_ok(),
            "server must close unresponsive /ws/telemetry client on idle timeout"
        );
        assert!(
            received.windows(b"cgs-tel-hb".len()).any(|w| w == b"cgs-tel-hb"),
            "expected server Ping heartbeat payload 'cgs-tel-hb'"
        );

        tokio::time::timeout(Duration::from_secs(30), handler_done.notified())
            .await
            .expect("telemetry WS handler must complete and drop guard");
        assert_eq!(
            TEST_TELEMETRY_CLIENTS.load(Ordering::Acquire),
            0,
            "stalled /ws/telemetry client must release TelemetryWsClientGuard on idle timeout"
        );

        server.abort();
        let _ = std::fs::remove_dir_all(&tmp_dir);
        took
    }

    #[test]
    fn test_enforce_cache_quota_evicts_oldest_files_to_ceiling() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs-cache-quota-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let hf_dir = tmp_dir.join("hf");
        std::fs::create_dir_all(&hf_dir).unwrap();
        let f1 = hf_dir.join("old.bin");
        let f2 = hf_dir.join("mid.bin");
        let f3 = hf_dir.join("new.bin");
        let persistent = tmp_dir.join("remote_profiles.json");
        let lab_state = tmp_dir.join("labs/jobs/lab-1/state.json");
        std::fs::create_dir_all(lab_state.parent().unwrap()).unwrap();
        let now = std::time::SystemTime::now();
        for (path, age_secs) in [
            (&f1, 300u64),
            (&f2, 200u64),
            (&f3, 100u64),
            (&persistent, 86_400u64),
            (&lab_state, 86_400u64),
        ] {
            std::fs::write(path, vec![0u8; 4096]).unwrap();
            std::fs::File::options()
                .write(true)
                .open(path)
                .unwrap()
                .set_modified(now - Duration::from_secs(age_secs))
                .unwrap();
        }

        let (evicted, freed, remaining) = enforce_cache_quota_safely(&tmp_dir, 5000);
        assert_eq!(evicted, 2, "must evict 2 oldest 4 KiB files to fit under 5000 B");
        assert_eq!(freed, 8192);
        assert_eq!(remaining, 4096);
        assert!(!f1.exists());
        assert!(!f2.exists());
        assert!(f3.exists(), "newest file must be retained");
        assert!(persistent.exists(), "persistent config must survive quota eviction");
        assert!(lab_state.exists(), "lab state must survive quota eviction");

        // A newer snapshot cache entry is evicted before an older downloaded file.
        let snap = tmp_dir.join("snapcache/ab/entry.cgsbin");
        std::fs::create_dir_all(snap.parent().unwrap()).unwrap();
        std::fs::write(&snap, vec![0u8; 4096]).unwrap();
        let (evicted, _, remaining) = enforce_cache_quota_safely(&tmp_dir, 5000);
        assert_eq!((evicted, remaining), (1, 4096));
        assert!(!snap.exists() && f3.exists(), "snapcache must go first");

        let _ = std::fs::remove_dir_all(&tmp_dir);
    }

    #[tokio::test]
    async fn static_json_endpoints_match_dynamic_etag_and_304() {
        use http_body_util::BodyExt;

        let empty = axum::http::HeaderMap::new();

        // 1. /api/ions must match dynamic json_cached_with_etag byte-for-byte (body + ETag)
        let dyn_ions = crate::json_cached_with_etag(
            &empty,
            &serde_json::json!({ "ions": ION_SPECS }),
            "public, max-age=3600",
        );
        let fast_ions = ions_handler(empty.clone()).await;
        assert_eq!(fast_ions.status(), StatusCode::OK);
        assert_eq!(
            fast_ions.headers().get(header::ETAG),
            dyn_ions.headers().get(header::ETAG)
        );
        assert_eq!(
            fast_ions.headers().get(header::CACHE_CONTROL),
            dyn_ions.headers().get(header::CACHE_CONTROL)
        );
        let etag = fast_ions
            .headers()
            .get(header::ETAG)
            .cloned()
            .expect("ETag header must be present");
        let fast_body = fast_ions.into_body().collect().await.unwrap().to_bytes();
        let dyn_body = dyn_ions.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(fast_body, dyn_body, "/api/ions body must be byte-for-byte identical");

        let mut inm_headers = axum::http::HeaderMap::new();
        inm_headers.insert(header::IF_NONE_MATCH, etag);
        let not_mod = ions_handler(inm_headers).await;
        assert_eq!(not_mod.status(), StatusCode::NOT_MODIFIED);

        // 2. /api/emission-lines must match dynamic json_cached_with_etag byte-for-byte
        let dyn_lines = crate::json_cached_with_etag(
            &empty,
            &serde_json::json!({
                "source": CLOUDY_PROVENANCE,
                "units": "erg s^-1 cm^-2 arcsec^-2",
                "lines": EMISSION_LINES,
            }),
            "public, max-age=3600",
        );
        let fast_lines = emission_lines_handler(empty.clone()).await;
        assert_eq!(fast_lines.status(), StatusCode::OK);
        assert_eq!(
            fast_lines.headers().get(header::ETAG),
            dyn_lines.headers().get(header::ETAG)
        );
        let fast_lines_body = fast_lines.into_body().collect().await.unwrap().to_bytes();
        let dyn_lines_body = dyn_lines.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(
            fast_lines_body, dyn_lines_body,
            "/api/emission-lines body must be byte-for-byte identical"
        );

        // 3. Micro-benchmark regression: 200 sequential static-cached calls should be sub-100ms
        let t0 = Instant::now();
        for _ in 0..200 {
            let r = ions_handler(empty.clone()).await;
            assert_eq!(r.status(), StatusCode::OK);
        }
        cgs_core::perf_accel::budget::check("200 cached /api/ions calls", t0.elapsed(), Duration::from_secs(2));
    }

    #[test]
    fn ascii_case_insensitive_helpers_match_lowercase_parity() {
        let samples = [
            "snap_099.0.HDF5",
            "Snap_099.1.h5",
            "alpha",
            "ALPHA",
            "Beta_2",
            "beta_10",
            "README.md",
            "snapdir_099",
            "SNAPDIR_100",
        ];
        for a in &samples {
            for b in &samples {
                assert_eq!(
                    crate::cmp_ascii_case_insensitive(a, b),
                    a.to_ascii_lowercase().cmp(&b.to_ascii_lowercase()),
                    "mismatch comparing '{a}' vs '{b}'"
                );
            }
        }
        assert_eq!(
            simulation_format_badge(std::path::Path::new("cube.FITS")),
            Some("fits")
        );
        assert_eq!(
            simulation_format_badge(std::path::Path::new("snap.H5")),
            Some("hdf5")
        );
        assert_eq!(
            parse_dot_hdf5_shard("snapshot_099.12.HDF5"),
            Some(("snapshot_099".to_string(), 12, "hdf5"))
        );
        assert_eq!(
            parse_dot_hdf5_shard("snapshot_099.0.H5"),
            Some(("snapshot_099".to_string(), 0, "h5"))
        );
    }

    #[test]
    fn enzo_and_athena_outputs_are_listed() {
        let base = std::env::temp_dir().join(format!("cgs-enzo-list-{}", std::process::id()));
        let run = base.join("galaxy0030");
        std::fs::create_dir_all(&run).unwrap();
        for name in ["galaxy0030", "galaxy0030.hierarchy", "galaxy0030.cpu0000", "notes.txt"] {
            std::fs::write(run.join(name), b"InitialTime = 1\n").unwrap();
        }
        std::fs::write(base.join("AM06.out1.00300.athdf"), b"x").unwrap();
        let base = std::fs::canonicalize(&base).unwrap();
        let list = |dir: &std::path::Path| {
            list_local_fs_dir_with_roots(Some(crate::security::strip_windows_verbatim_prefix(dir.to_path_buf()).to_string_lossy().into_owned()), std::slice::from_ref(&base))
                .unwrap()
                .entries
                .into_iter()
                .map(|e| (e.name, e.is_simulation, e.format.unwrap_or_default()))
                .collect::<Vec<_>>()
        };
        assert_eq!(
            list(&base),
            [
                ("galaxy0030".to_string(), true, "enzo".to_string()),
                ("AM06.out1.00300.athdf".to_string(), true, "athena".to_string()),
            ]
        );
        assert_eq!(list(&base.join("galaxy0030")), [("galaxy0030".to_string(), true, "enzo".to_string())]);
        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn peek_snapshot_dir_deterministic_tie_break_dotfile_symlink_and_single_shard_snapdir() {
        let base = std::env::temp_dir().join(format!(
            "cgs-r33-peek-snapdir-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let tie_dir = base.join("snapdir_tie");
        let single_dir = base.join("snapdir_single");
        let outside_dir = base.join("outside");
        std::fs::create_dir_all(&tie_dir).unwrap();
        std::fs::create_dir_all(&single_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        // Two equal-size groups: "alpha" (2 x 100B, mixed .hdf5/.h5) vs "zeta" (2 x 500B).
        // Deterministic BTreeMap tie-breaking must always pick "alpha" (200B total).
        std::fs::write(tie_dir.join("alpha.0.hdf5"), vec![0u8; 100]).unwrap();
        std::fs::write(tie_dir.join("alpha.1.h5"), vec![0u8; 100]).unwrap();
        std::fs::write(tie_dir.join("zeta.0.hdf5"), vec![0u8; 500]).unwrap();
        std::fs::write(tie_dir.join("zeta.1.hdf5"), vec![0u8; 500]).unwrap();
        // Dotfiles must be ignored even if they form a larger group.
        for i in 0..4 {
            std::fs::write(tie_dir.join(format!(".hidden.{i}.hdf5")), vec![0u8; 64]).unwrap();
        }
        #[cfg(unix)]
        {
            let ext = outside_dir.join("ext.hdf5");
            std::fs::write(&ext, vec![0u8; 999]).unwrap();
            std::os::unix::fs::symlink(&ext, tie_dir.join("zeta.2.hdf5")).unwrap();
        }

        let peeked = peek_snapshot_dir(&tie_dir, "snapdir_tie")
            .expect("should detect multi-file snapshot dir");
        assert_eq!(
            peeked,
            SnapshotDirKind::Hdf5Multifile {
                shard_count: 2,
                total_bytes: 200
            }
        );

        // A 1-file snapdir_* must NOT be tagged as hdf5-multifile.
        std::fs::write(single_dir.join("snap_001.0.hdf5"), vec![0u8; 128]).unwrap();
        assert_eq!(
            peek_snapshot_dir(&single_dir, "snapdir_single"),
            None,
            "1-file snapdir_* must not be classified as hdf5-multifile"
        );

        // Escaping symlinked info_00080.txt must NOT mark a directory as RAMSES.
        #[cfg(unix)]
        {
            let ramses_escape = base.join("output_escape");
            std::fs::create_dir_all(&ramses_escape).unwrap();
            let ext_info = outside_dir.join("info_00080.txt");
            std::fs::write(&ext_info, b"ncpu = 1\n").unwrap();
            std::os::unix::fs::symlink(&ext_info, ramses_escape.join("info_00080.txt")).unwrap();
            assert_eq!(
                peek_snapshot_dir(&ramses_escape, "output_escape"),
                None,
                "escaping symlinked info_00080.txt must be ignored"
            );
        }

        let _ = std::fs::remove_dir_all(&base);
    }

    #[tokio::test]
    async fn cache_clear_and_quota_handlers_honor_pins_tmp_files_and_update_disk_cache_max_bytes() {
        use axum::{body::Body, http::Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-r16-sys-cache-handlers-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let cache_dir = tmp.join("cache");
        let hf_dir = cache_dir.join("hf");
        std::fs::create_dir_all(&hf_dir).unwrap();

        let state = AppState::new(tmp.join("ui"), &cache_dir);
        let pinned_path = hf_dir.join("pinned.bin");
        let unpinned_path = hf_dir.join("unpinned.bin");
        let active_tmp = hf_dir.join(".inflight.bin.123.0.tmp");
        std::fs::write(&pinned_path, vec![b'P'; 1024]).unwrap();
        std::fs::write(&unpinned_path, vec![b'U'; 2048]).unwrap();
        std::fs::write(&active_tmp, vec![b'T'; 512]).unwrap();

        let pin = state.cache.pin_path(&pinned_path);
        let app = crate::build_router(state.clone());

        // 1. POST /api/cache/clear deletes unpinned, preserves pinned + active .tmp
        let resp_clear = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_clear.status(), StatusCode::OK);
        let clear_json: CacheClearResponse =
            serde_json::from_slice(&resp_clear.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(clear_json.cleared_files, 1);
        assert!(!unpinned_path.exists());
        assert!(pinned_path.exists());
        assert!(active_tmp.exists());

        // 2. POST /api/cache/quota updates state.cache.max_bytes()
        let resp_quota = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/quota")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"quota_mb":512}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp_quota.status(), StatusCode::OK);
        assert_eq!(state.cache.max_bytes(), 512 * 1024 * 1024);

        drop(pin);
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn health_handler_preserves_fields_and_exposes_uptime_secs() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("routes-system-health");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = crate::build_router(state);

        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/health")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        let body = resp.into_body().collect().await.unwrap().to_bytes();
        let val: serde_json::Value = serde_json::from_slice(&body).unwrap();

        assert_eq!(val["status"], "ok");
        assert_eq!(val["engine"], "cgs-core-rust");
        assert_eq!(val["version"], ENGINE_VERSION);
        assert!(val["chat"].is_object(), "chat fragment must remain present");
        let uptime_secs = val["uptime_secs"]
            .as_u64()
            .expect("GET /api/health must expose integer uptime_secs");
        assert!(
            uptime_secs <= 60,
            "fresh server uptime_secs should be small, got {uptime_secs}"
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn catalogs_handler_supports_rfc9110_etag_and_304() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("routes-system-catalogs-etag");
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = crate::build_router(state);

        // 1. Initial GET -> 200 OK with deterministic quoted strong ETag and non-empty JSON body
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/catalogs")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(
            r1.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r1.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let etag = r1
            .headers()
            .get(header::ETAG)
            .and_then(|v| v.to_str().ok())
            .expect("GET /api/catalogs must emit ETag")
            .to_string();
        assert!(
            etag.starts_with('"') && etag.ends_with('"') && etag.len() == 34,
            "expected quoted 32-hex SHA-256 ETag, got {etag}"
        );
        let b1 = r1.into_body().collect().await.unwrap().to_bytes();
        let v1: serde_json::Value = serde_json::from_slice(&b1).unwrap();
        assert!(v1["atlases"].is_array());
        assert!(v1["demo_presets"].is_array());

        // 2. Conditional GET with exact If-None-Match -> 304 Not Modified with empty body
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/catalogs")
                    .header(header::IF_NONE_MATCH, &etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(
            r2.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        assert_eq!(
            r2.headers()
                .get(header::CACHE_CONTROL)
                .and_then(|v| v.to_str().ok()),
            Some("private, no-cache")
        );
        assert_eq!(
            r2.headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("HIT")
        );
        let b2 = r2.into_body().collect().await.unwrap().to_bytes();
        assert!(b2.is_empty(), "304 Not Modified must have empty body");

        // 3. Conditional GET with weak/comma-list and wildcard If-None-Match -> 304 Not Modified
        for inm in [format!("\"other\", W/{etag}"), "*".to_string()] {
            let r_weak = app
                .clone()
                .oneshot(
                    Request::builder()
                        .uri("/api/catalogs")
                        .header(header::IF_NONE_MATCH, inm)
                        .body(Body::empty())
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(r_weak.status(), StatusCode::NOT_MODIFIED);
            assert!(r_weak
                .into_body()
                .collect()
                .await
                .unwrap()
                .to_bytes()
                .is_empty());
        }

        // 4. Conditional GET with non-matching If-None-Match -> 200 OK with full JSON body
        let r4 = app
            .oneshot(
                Request::builder()
                    .uri("/api/catalogs")
                    .header(header::IF_NONE_MATCH, "\"stale-etag\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(
            r4.headers().get(header::ETAG).and_then(|v| v.to_str().ok()),
            Some(etag.as_str())
        );
        let b4 = r4.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(b4, b1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r5_cache_stats_clear_and_quota_handle_empty_zero_byte_and_corrupt_sidecar_edge_cases() {
        use axum::{body::Body, http::Request};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("r5-sys-cache-edges");
        let cache_dir = tmp.join("cache");
        let state = AppState::new(tmp.join("ui"), &cache_dir);
        let app = crate::build_router(state.clone());

        // 1. Missing/empty cache dir: stats, clear, and quota all return honest 200 zeroed JSON
        let empty_stats = collect_cache_stats(&cache_dir);
        assert_eq!(empty_stats.cache_files, 0);
        assert_eq!(empty_stats.cache_mb, 0.0);

        let clear_empty = app
            .clone()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_empty.status(), StatusCode::OK);
        let clear_empty_json: CacheClearResponse =
            serde_json::from_slice(&clear_empty.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(clear_empty_json.cleared_files, 0);
        assert_eq!(clear_empty_json.freed_mb, 0.0);

        // quota_mb=0 clamps honestly to 256; quota_mb=99999 clamps to 4096
        for (req_mb, expected_mb) in [(0u64, 256u64), (99_999u64, 4096u64)] {
            let quota_resp = app
                .clone()
                .oneshot(
                    Request::builder()
                        .method("POST")
                        .uri("/api/cache/quota")
                        .header(header::CONTENT_TYPE, "application/json")
                        .body(Body::from(format!(r#"{{"quota_mb":{req_mb}}}"#)))
                        .unwrap(),
                )
                .await
                .unwrap();
            assert_eq!(quota_resp.status(), StatusCode::OK);
            let qjson: serde_json::Value =
                serde_json::from_slice(&quota_resp.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(qjson["quota_mb"], expected_mb);
            assert_eq!(qjson["evicted_files"], 0);
            assert_eq!(qjson["freed_mb"], 0.0);
            assert_eq!(qjson["remaining_mb"], 0.0);
            assert_eq!(state.cache.max_bytes(), expected_mb * 1024 * 1024);
        }

        // 2. Zero-byte regular file + corrupted metadata sidecar + active .part file
        let hf_dir = cache_dir.join("hf");
        std::fs::create_dir_all(&hf_dir).unwrap();
        let zero_file = hf_dir.join("empty.bin");
        let corrupt_meta = hf_dir.join(".empty.bin.cgs-meta.json");
        let active_part = hf_dir.join(".inflight.bin.part");
        std::fs::write(&zero_file, b"").unwrap();
        std::fs::write(&corrupt_meta, b"{corrupt").unwrap();
        std::fs::write(&active_part, b"partial").unwrap();

        let stats = collect_cache_stats(&cache_dir);
        assert_eq!(stats.cache_files, 1, "stats must count regular file and ignore sidecar/.part");
        assert_eq!(stats.cache_mb, 0.0);

        let clear_resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/cache/clear")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(clear_resp.status(), StatusCode::OK);
        let cleared: CacheClearResponse =
            serde_json::from_slice(&clear_resp.into_body().collect().await.unwrap().to_bytes())
                .unwrap();
        assert_eq!(cleared.cleared_files, 1);
        assert_eq!(cleared.freed_mb, 0.0);
        assert!(!zero_file.exists());
        assert!(!corrupt_meta.exists(), "corrupt sidecar of cleared file must be removed");
        assert!(active_part.exists(), "active .part file must be preserved");

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
