//! Hugging Face disk-cached streaming proxy, offline portal asset serving,
//! TNGS v1/v2 binary sightline decoder, and hosted catalog/spectrum handlers.

use crate::{cache, routes_system::is_upstream_circuit_failure, AppState, HF_ALLOWED_PREFIX};
use axum::{
    body::Body,
    extract::{Path as AxumPath, Query, State},
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use bytes::Bytes;
use cgs_core::atlas::{DiskCache, DiskCacheEntryStatus};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::sync::{
    atomic::{AtomicU64, Ordering},
    Arc, Mutex,
};
use std::time::{Duration, SystemTime};
use tokio::io::{AsyncReadExt, AsyncWriteExt};
use tokio::sync::{watch, OwnedSemaphorePermit, Semaphore};
use tokio_util::io::ReaderStream;

fn is_precompressed_path(path: &str) -> bool {
    path.to_ascii_lowercase().ends_with(".gz")
}

/// Maximum number of concurrent upstream HF/hosted downloads across all clients.
pub const MAX_CONCURRENT_HF_DOWNLOADS: usize = 4;

/// Streaming read buffer size when serving cached files from disk (64 KiB).
const DISK_STREAM_CHUNK_BYTES: usize = 64 * 1024;

/// Maximum in-memory byte cap for hosted JSON catalogs and component manifests (16 MiB).
pub(crate) const MAX_HOSTED_JSON_ASSET_BYTES: usize = 16 * 1024 * 1024;

/// Maximum in-memory byte cap for bundled portal static assets (32 MiB).
const MAX_HOSTED_PORTAL_ASSET_BYTES: usize = 32 * 1024 * 1024;

/// Maximum in-memory byte cap for optional remote HF precomputed volume cubes (64 MiB).
pub(crate) const MAX_HOSTED_VOLUME_ASSET_BYTES: usize = 64 * 1024 * 1024;

async fn read_file_bounded(
    file: tokio::fs::File,
    max_bytes: usize,
) -> Result<Vec<u8>, (StatusCode, String)> {
    let mut bytes = Vec::new();
    let limit = (max_bytes as u64).saturating_add(1);
    file.take(limit).read_to_end(&mut bytes).await.map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed reading cached asset: {e}"),
        )
    })?;
    if bytes.len() > max_bytes {
        return Err((
            StatusCode::PAYLOAD_TOO_LARGE,
            format!("Asset exceeds maximum allowed size ({max_bytes} bytes)"),
        ));
    }
    Ok(bytes)
}

static STREAM_TMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Debug)]
enum SingleflightResult {
    Cached,
    /// `transient`: a later try can work.
    Failed { status: StatusCode, message: String, transient: bool },
    CircuitOpen { host: String },
}

struct SingleflightSlot {
    tx: watch::Sender<Option<SingleflightResult>>,
}

struct SingleflightLeaderGuard {
    coordinator: HfDownloadCoordinator,
    key: PathBuf,
    slot: Arc<SingleflightSlot>,
    settled: bool,
}

impl SingleflightLeaderGuard {
    fn finish(mut self, result: SingleflightResult) {
        self.settled = true;
        if let Ok(mut map) = self.coordinator.inflight.lock() {
            if map.get(&self.key).is_some_and(|s| Arc::ptr_eq(s, &self.slot)) {
                map.remove(&self.key);
            }
        }
        let _ = self.slot.tx.send_replace(Some(result));
    }
}

impl Drop for SingleflightLeaderGuard {
    fn drop(&mut self) {
        if !self.settled {
            if let Ok(mut map) = self.coordinator.inflight.lock() {
                if map.get(&self.key).is_some_and(|s| Arc::ptr_eq(s, &self.slot)) {
                    map.remove(&self.key);
                }
            }
            // Wake followers with `None` so they observe leader cancellation and retry/fallback.
            let _ = self.slot.tx.send_replace(None);
        }
    }
}

enum SingleflightRole {
    Leader(SingleflightLeaderGuard),
    Follower(watch::Receiver<Option<SingleflightResult>>),
}

/// Bounds concurrent upstream HF/hosted downloads and deduplicates concurrent
/// requests for the exact same cache path (per-path singleflight).
#[derive(Clone)]
pub struct HfDownloadCoordinator {
    semaphore: Arc<Semaphore>,
    inflight: Arc<Mutex<HashMap<PathBuf, Arc<SingleflightSlot>>>>,
}

impl Default for HfDownloadCoordinator {
    fn default() -> Self {
        Self::new()
    }
}

impl HfDownloadCoordinator {
    pub fn new() -> Self {
        Self::with_max_concurrent(MAX_CONCURRENT_HF_DOWNLOADS)
    }

    pub fn with_max_concurrent(max_concurrent: usize) -> Self {
        Self {
            semaphore: Arc::new(Semaphore::new(max_concurrent.max(1))),
            inflight: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    fn begin(&self, cache_path: &Path) -> SingleflightRole {
        let key = cache_path.to_path_buf();
        let mut map = self
            .inflight
            .lock()
            .unwrap_or_else(|poisoned| poisoned.into_inner());
        if let Some(existing) = map.get(&key) {
            return SingleflightRole::Follower(existing.tx.subscribe());
        }
        let (tx, _rx) = watch::channel(None);
        let slot = Arc::new(SingleflightSlot { tx });
        map.insert(key.clone(), Arc::clone(&slot));
        SingleflightRole::Leader(SingleflightLeaderGuard {
            coordinator: self.clone(),
            key,
            slot,
            settled: false,
        })
    }

    async fn acquire_download_permit(&self) -> Option<OwnedSemaphorePermit> {
        self.semaphore.clone().acquire_owned().await.ok()
    }
}

struct TempFileGuard {
    path: PathBuf,
    armed: bool,
}

impl TempFileGuard {
    fn new(path: PathBuf) -> Self {
        Self { path, armed: true }
    }

    fn disarm(&mut self) {
        self.armed = false;
    }
}

impl Drop for TempFileGuard {
    fn drop(&mut self) {
        if self.armed {
            let _ = std::fs::remove_file(&self.path);
        }
    }
}

pub(crate) async fn try_fetch_remote_hf_bytes(
    state: &AppState,
    scale: Option<&str>,
    rel_path: &str,
    max_bytes: usize,
) -> Option<Vec<u8>> {
    let scale_slug = scale?.trim().to_ascii_lowercase();
    let proxy_path = format!("{scale_slug}/{rel_path}");
    let (entry, rel, upstream_url) = resolve_confined_hf_url(state, &proxy_path)?;
    let cache_path = state.cache.safe_path(entry.scale, &rel)?;
    let (file, _hdr) = fetch_and_cache_to_disk_with_opts(
        state,
        &upstream_url,
        &cache_path,
        Some(Duration::from_secs(4)),
        false,
        expects_non_html_fallback_asset(&rel),
    )
    .await
    .ok()?;
    read_file_bounded(file, max_bytes).await.ok()
}

/// Resolve `{scale}/{rel}` like [`cgs_core::atlas::AtlasRegistry::resolve_hf_url`], but only
/// when the upstream URL stays inside that atlas's dataset after URL normalisation, names a file,
/// and does not target internal cache bookkeeping files.
fn resolve_confined_hf_url<'a>(
    state: &'a AppState,
    proxy_path: &str,
) -> Option<(&'a cgs_core::atlas::AtlasEntry, String, String)> {
    let (entry, rel, url) = state.registry.resolve_hf_url(proxy_path)?;
    if rel.ends_with('/') || is_reserved_hf_cache_path(&rel) {
        return None;
    }
    let url = confined_upstream_url(&url, &entry.hf_base_url)?;
    Some((entry, rel, url))
}

const MAX_HOSTED_REDIRECTS: usize = 5;

fn is_hf_hosted_domain(host: &str) -> bool {
    host == "huggingface.co"
        || host.ends_with(".huggingface.co")
        || host == "hf.co"
        || host.ends_with(".hf.co")
}

/// Allow only HTTPS standard-port redirects that stay on the same host, or move between
/// trusted Hugging Face hosts (`huggingface.co`, `*.huggingface.co`, `hf.co`, `*.hf.co`)
/// for LFS/Xet CDN downloads. Rejects arbitrary cross-host redirects, HTTP downgrades,
/// custom ports, IP literals, and loopback/metadata endpoints.
pub(crate) fn is_allowed_hosted_redirect(previous: &reqwest::Url, next: &reqwest::Url) -> bool {
    if previous.scheme() != "https" || next.scheme() != "https" || next.port().is_some() {
        return false;
    }
    let Some(prev_host) = previous.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    let Some(next_host) = next.host_str().map(str::to_ascii_lowercase) else {
        return false;
    };
    if next_host == "localhost"
        || next_host.ends_with(".localhost")
        || next_host.starts_with('[')
        || next_host.parse::<std::net::IpAddr>().is_ok()
    {
        return false;
    }
    if next_host == prev_host {
        return true;
    }
    is_hf_hosted_domain(&prev_host) && is_hf_hosted_domain(&next_host)
}

/// Redirect policy for hosted asset & Hugging Face fetches (`huggingface.co`,
/// `cdn-lfs*.huggingface.co`, `*.xethub.hf.co`, `*.hf.co`).
pub(crate) fn build_hosted_redirect_policy() -> reqwest::redirect::Policy {
    reqwest::redirect::Policy::custom(|attempt| {
        if attempt.previous().len() >= MAX_HOSTED_REDIRECTS {
            return attempt.error("hosted upstream redirect limit exceeded");
        }
        let Some(prev) = attempt.previous().last() else {
            return attempt.error("missing previous URL in hosted redirect");
        };
        if is_allowed_hosted_redirect(prev, attempt.url()) {
            attempt.follow()
        } else {
            attempt.error("hosted upstream cross-host redirect blocked")
        }
    })
}

/// Idle stream chunk read timeout for hosted HF/CDN downloads (30s).
/// Allows large valid multi-hundred-MB transfers over slow links while still bounding stalled sockets.
pub(crate) const HOSTED_HTTP_READ_TIMEOUT: Duration = Duration::from_secs(30);

/// Return `true` only for HTTPS requests targeting the Hugging Face Hub origin (`huggingface.co`),
/// ensuring `HF_TOKEN` is never sent to third-party hosts, plain HTTP, or CDN domains directly.
pub(crate) fn is_hf_hub_origin(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|u| {
        u.scheme() == "https"
            && u.host_str()
                .is_some_and(|h| h.eq_ignore_ascii_case("huggingface.co"))
    })
}

pub(crate) fn apply_hf_token_if_hub(
    req: reqwest::RequestBuilder,
    upstream_url: &str,
    hf_token: Option<&str>,
) -> reqwest::RequestBuilder {
    match hf_token {
        Some(tok) if !tok.is_empty() && is_hf_hub_origin(upstream_url) => req.bearer_auth(tok),
        _ => req,
    }
}

/// Dedicated redirect-safe HTTP client for hosted asset & Hugging Face fetches with an idle
/// chunk `read_timeout` (no fixed total-transfer cap on large streams).
pub(crate) fn build_hosted_http_client_with_read_timeout(read_timeout: Duration) -> reqwest::Client {
    reqwest::Client::builder()
        .user_agent(format!("halosight/{}", cgs_core::ENGINE_VERSION))
        .redirect(build_hosted_redirect_policy())
        .dns_resolver(crate::security::global_ip_dns_resolver())
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(read_timeout)
        .build()
        .expect("failed to build SSRF-safe hosted reqwest client")
}

/// Dedicated redirect-safe HTTP client for hosted asset & Hugging Face fetches.
/// Blocks arbitrary cross-host redirects while preserving HTTPS same-host and HF CDN redirects.
pub(crate) fn build_hosted_http_client() -> reqwest::Client {
    build_hosted_http_client_with_read_timeout(HOSTED_HTTP_READ_TIMEOUT)
}

/// Maximum accepted length for `?url=` on `/api/hf-cache`.
const MAX_HF_CACHE_URL_LEN: usize = 2048;

/// Maximum bytes read from a `.cgs-meta.json` or `.part.meta` sidecar file.
const MAX_HF_META_BYTES: u64 = 8 * 1024;

fn is_reserved_hf_cache_path(rel_path: &str) -> bool {
    rel_path.split('/').any(|seg| {
        let seg_path = Path::new(seg);
        cgs_core::atlas::is_temp_cache_file(seg_path)
            || cgs_core::atlas::is_cache_meta_sidecar(seg_path)
    })
}

/// Return `url` only if it lies under `base/` and is already in the URL parser's canonical form,
/// so no dot segment (`..`, `.`, `%2e%2e`, `\\`, inner `a/../b`) or empty segment (`//`) survives
/// and the disk-cache key derived from the raw path always names the fetched object. Any `?`, `#`,
/// `%`, or control character in the suffix is refused so query/fragment injection, double-encoded
/// traversal, and query-variant cache poisoning cannot reach upstream or pollute cache keys.
pub(crate) fn confined_upstream_url(url: &str, base: &str) -> Option<String> {
    let base = base.trim_end_matches('/');
    let suffix = url.strip_prefix(base)?.strip_prefix('/')?;
    let path_to_check = suffix.strip_suffix('/').unwrap_or(suffix);
    if path_to_check.is_empty()
        || suffix.contains(['?', '#', '%', '\0', '\r', '\n'])
        || suffix.chars().any(char::is_control)
        || path_to_check
            .split('/')
            .any(|seg| seg.is_empty() || seg == "." || seg == ".." || seg.contains('\\'))
    {
        return None;
    }
    let parsed = reqwest::Url::parse(url).ok()?;
    (parsed.as_str() == url).then(|| url.to_string())
}

/// The proxies relay third-party bytes from the app origin, so they must never be rendered
/// as an active document: no HTML/JS/SVG content types, no sniffing, and a sandboxed CSP.
fn proxy_content_type(path: &str) -> &'static str {
    match guess_content_type(path) {
        ct if ct.starts_with("text/html")
            || ct.starts_with("application/javascript")
            || ct.starts_with("image/svg") =>
        {
            "application/octet-stream"
        }
        ct => ct,
    }
}

fn harden_proxy_response(mut resp: Response) -> Response {
    let headers = resp.headers_mut();
    headers.insert(
        header::X_CONTENT_TYPE_OPTIONS,
        HeaderValue::from_static("nosniff"),
    );
    headers.insert(
        header::CONTENT_SECURITY_POLICY,
        HeaderValue::from_static("sandbox"),
    );
    resp
}

/// Local-disk-cached Hugging Face streaming proxy for all 4 public atlases:
/// `GET /api/hf/{scale}/{rel_path}` (e.g. `/api/hf/cgm/catalog.json`).
pub(crate) async fn hf_proxy_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(q): Query<HfProxyQuery>,
    AxumPath(path): AxumPath<String>,
) -> Response {
    harden_proxy_response(hf_proxy(state, req_headers, q, path).await)
}

#[derive(Debug, Default, Deserialize)]
pub(crate) struct HfProxyQuery {
    #[serde(default)]
    prefer_local: Option<String>,
}

fn is_truthy_param(val: Option<&str>) -> bool {
    val.map(|s| s.trim().to_ascii_lowercase())
        .is_some_and(|v| matches!(v.as_str(), "1" | "true" | "yes" | "on"))
}

async fn hf_proxy(
    state: AppState,
    req_headers: HeaderMap,
    q: HfProxyQuery,
    path: String,
) -> Response {
    let Some((entry, rel, upstream_url)) = resolve_confined_hf_url(&state, &path) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid HF proxy path. Expected /api/hf/{ism|cgm|icm|igm}/{file_path}"
            })),
        )
            .into_response();
    };

    let Some(cache_path) = state.cache.safe_path(entry.scale, &rel) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid HF cache path" })),
        )
            .into_response();
    };

    let content_type = proxy_content_type(&rel);
    let precompressed = is_precompressed_path(&rel);
    let prefer_local = is_truthy_param(q.prefer_local.as_deref());
    let reject_html = expects_non_html_fallback_asset(&rel);
    match fetch_and_cache_to_disk_with_opts(
        &state,
        &upstream_url,
        &cache_path,
        None,
        prefer_local,
        reject_html,
    )
    .await
    {
        Ok((file, cache_header)) => {
            serve_cached_hf_response(
                &req_headers,
                &state.cache,
                &cache_path,
                file,
                content_type,
                cache_header,
                precompressed,
            )
            .await
        }
        Err((status, msg)) => build_hf_error_response(status, msg, &upstream_url),
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct HfCacheQuery {
    url: String,
    #[serde(default)]
    prefer_local: Option<String>,
}

impl HfCacheQuery {
    fn prefer_local_enabled(&self) -> bool {
        is_truthy_param(self.prefer_local.as_deref())
    }
}

fn build_hf_error_response(status: StatusCode, msg: String, upstream_url: &str) -> Response {
    let lower = msg.to_ascii_lowercase();
    let (code, offline) = if lower.contains("circuit breaker open") {
        ("hf_circuit_open", true)
    } else if lower.contains("authentication required") {
        ("hf_upstream_auth_required", false)
    } else if lower.contains("redirect") {
        ("hf_redirect_blocked", false)
    } else if lower.contains("returned http") {
        ("hf_upstream_http_error", false)
    } else if lower.contains("unsafe hf cache path") {
        ("hf_unsafe_cache_path", false)
    } else if lower.contains("exceeds") {
        ("hf_body_too_large", false)
    } else if lower.contains("offline")
        || lower.contains("unreachable")
        || lower.contains("dns")
        || lower.contains("lookup")
        || lower.contains("timed out")
        || lower.contains("timeout")
        || lower.contains("connect")
    {
        ("hf_offline_cache_miss", true)
    } else {
        ("hf_upstream_error", false)
    };
    let mut headers = HeaderMap::new();
    headers.insert("x-cgs-cache", HeaderValue::from_static("MISS"));
    let hint = if offline {
        Some("Asset is not yet present in the local SSD cache (<cache_dir>/hf/). Connect to the internet once so HaloSight can download and cache it atomically on disk, or switch to a bundled local dataset.")
    } else {
        None
    };
    (
        status,
        headers,
        Json(serde_json::json!({
            "error": msg,
            "code": code,
            "offline": offline,
            "cached": false,
            "url": upstream_url,
            "hint": hint,
        })),
    )
        .into_response()
}

/// Largest upstream HF body the proxy will buffer (the biggest published cube is well under this).
pub(crate) const MAX_HF_BODY_BYTES: usize = 512 * 1024 * 1024;

/// Why an upstream body could not be read.
#[derive(Debug)]
enum BodyError {
    /// The body is over `MAX_HF_BODY_BYTES`; the host itself is healthy.
    TooLarge,
    /// The upstream response had a 0-byte body (e.g., 204 or empty 200); do not poison cache.
    Empty,
    /// The transfer failed; counts against the host's circuit breaker.
    Read(String),
}

impl std::fmt::Display for BodyError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::TooLarge => f.write_str("upstream body exceeds the size cap"),
            Self::Empty => write!(f, "upstream returned empty 0-byte response"),
            Self::Read(e) => f.write_str(e),
        }
    }
}

impl BodyError {
    /// Record the outcome on the circuit permit: a transport read failure counts against
    /// the host, whereas `TooLarge` / `Empty` prove the upstream host is reachable.
    fn record(&self, permit: cache::CircuitPermit) {
        match self {
            Self::Read(_) => permit.record_failure(),
            Self::TooLarge | Self::Empty => permit.record_success(),
        }
    }
}

/// Read an upstream body, refusing anything over `MAX_HF_BODY_BYTES` instead of buffering it.
#[cfg(test)]
async fn read_body_capped(resp: reqwest::Response) -> Result<Bytes, BodyError> {
    read_body_limited(resp, MAX_HF_BODY_BYTES).await
}

#[cfg(test)]
async fn read_body_limited(mut resp: reqwest::Response, cap: usize) -> Result<Bytes, BodyError> {
    if resp.status() == reqwest::StatusCode::NO_CONTENT
        || resp.content_length().is_some_and(|n| n == 0)
    {
        return Err(BodyError::Empty);
    }
    if resp.content_length().is_some_and(|n| n > cap as u64) {
        return Err(BodyError::TooLarge);
    }
    let mut buf = Vec::new();
    while let Some(chunk) = resp.chunk().await.map_err(|e| BodyError::Read(e.to_string()))? {
        if buf.len() + chunk.len() > cap {
            return Err(BodyError::TooLarge);
        }
        buf.extend_from_slice(&chunk);
    }
    Ok(Bytes::from(buf))
}

/// Validate that `path` lies strictly beneath `cache_root` with zero symlink components inside
/// `cache_root` (any child directory or `path` itself). `cache_root` itself may be a symlink
/// as long as it resolves to a real directory.
///
/// When `create_parents` is `true`, missing directories (including `cache_root` if absent) are
/// created one component at a time and re-verified against symlinks. When `create_parents` is
/// `false`, missing directories return `ErrorKind::NotFound` while symlink/escape attempts return
/// `ErrorKind::PermissionDenied`.
fn validate_cache_path_no_symlink(
    cache_root: &Path,
    path: &Path,
    create_parents: bool,
) -> std::io::Result<PathBuf> {
    use std::io::{Error, ErrorKind};
    use std::path::Component;

    // Normalize away any trailing slash/dot so symlink_metadata does not follow a
    // trailing-slash symlink on Unix (which would turn a broken symlink into NotFound/EEXIST).
    let cache_root_norm: PathBuf = cache_root.components().collect();
    let check_root = if cache_root_norm.as_os_str().is_empty() {
        cache_root
    } else {
        cache_root_norm.as_path()
    };

    if create_parents
        && matches!(
            std::fs::symlink_metadata(check_root),
            Err(ref e) if e.kind() == ErrorKind::NotFound
        )
    {
        std::fs::create_dir_all(check_root)?;
    }
    let canonical_root = std::fs::canonicalize(check_root).map_err(|e| {
        #[cfg(unix)]
        let is_loop = e.raw_os_error() == Some(libc::ELOOP);
        #[cfg(not(unix))]
        let is_loop = false;

        if e.kind() == ErrorKind::NotFound
            && std::fs::symlink_metadata(check_root)
                .map(|m| m.file_type().is_symlink())
                .unwrap_or(false)
        {
            Error::new(
                ErrorKind::PermissionDenied,
                "HF cache root symlink target does not exist",
            )
        } else if is_loop {
            Error::new(
                ErrorKind::PermissionDenied,
                "HF cache root contains a symlink loop",
            )
        } else {
            e
        }
    })?;
    let root_meta = std::fs::symlink_metadata(&canonical_root)?;
    if root_meta.file_type().is_symlink() || !root_meta.is_dir() {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "HF cache root is not a directory",
        ));
    }

    let rel = path
        .strip_prefix(cache_root)
        .or_else(|_| path.strip_prefix(&canonical_root))
        .map_err(|_| {
            Error::new(
                ErrorKind::PermissionDenied,
                "HF cache path escapes cache root",
            )
        })?;
    let file_name = rel.file_name().ok_or_else(|| {
        Error::new(ErrorKind::InvalidInput, "HF cache path has no file name")
    })?;
    let rel_parent = rel.parent().unwrap_or_else(|| Path::new(""));

    let mut cur = canonical_root.clone();
    for comp in rel_parent.components() {
        match comp {
            Component::CurDir => {}
            Component::Normal(seg) => {
                cur.push(seg);
                match std::fs::symlink_metadata(&cur) {
                    Ok(meta) => {
                        if meta.file_type().is_symlink() || !meta.is_dir() {
                            return Err(Error::new(
                                ErrorKind::PermissionDenied,
                                "Refusing symlink or non-directory in HF cache path",
                            ));
                        }
                    }
                    Err(e) if e.kind() == ErrorKind::NotFound && create_parents => {
                        match std::fs::create_dir(&cur) {
                            Ok(()) => {}
                            Err(ce) if ce.kind() == ErrorKind::AlreadyExists => {}
                            Err(ce) => return Err(ce),
                        }
                        let meta = std::fs::symlink_metadata(&cur)?;
                        if meta.file_type().is_symlink() || !meta.is_dir() {
                            return Err(Error::new(
                                ErrorKind::PermissionDenied,
                                "Refusing symlink or non-directory in HF cache path",
                            ));
                        }
                    }
                    Err(e) => return Err(e),
                }
            }
            Component::ParentDir | Component::RootDir | Component::Prefix(_) => {
                return Err(Error::new(
                    ErrorKind::PermissionDenied,
                    "Unsafe path component in HF cache path",
                ));
            }
        }
    }

    let canonical_parent = std::fs::canonicalize(&cur)?;
    if !canonical_parent.starts_with(&canonical_root) {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "HF cache parent escapes canonical cache root",
        ));
    }

    let target = canonical_parent.join(file_name);
    if let Ok(meta) = std::fs::symlink_metadata(&target) {
        if meta.file_type().is_symlink() {
            return Err(Error::new(
                ErrorKind::PermissionDenied,
                "Refusing symlink in HF cache path",
            ));
        }
        if meta.is_dir() {
            return Err(Error::new(
                ErrorKind::InvalidInput,
                "Refusing directory target in HF cache path",
            ));
        }
    }
    Ok(target)
}

/// Verify that `path` is confined under `cache_root` with no symlink components inside it.
pub(crate) fn ensure_confined_cache_file(
    cache_root: &Path,
    path: &Path,
) -> std::io::Result<PathBuf> {
    validate_cache_path_no_symlink(cache_root, path, false)
}

/// Return the regular-file byte length of `path` only when it is strictly confined under
/// `cache_root` and neither `path` nor any parent beneath `cache_root` is a symlink.
pub(crate) fn confined_file_len(cache_root: &Path, path: &Path) -> std::io::Result<Option<u64>> {
    let confined = match validate_cache_path_no_symlink(cache_root, path, false) {
        Ok(p) => p,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e),
    };
    match std::fs::symlink_metadata(&confined) {
        Ok(m) if !m.file_type().is_symlink() && m.is_file() => Ok(Some(m.len())),
        Ok(_) => Err(std::io::Error::new(
            std::io::ErrorKind::PermissionDenied,
            "HF cache target is not a regular file",
        )),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(None),
        Err(e) => Err(e),
    }
}

/// Open an existing cached file strictly confined inside `cache_root` without following
/// symlinks (`O_NOFOLLOW` on Unix) and verifying via the opened descriptor that it is a
/// regular file.
fn open_confined_cache_file_nofollow(
    cache_root: &Path,
    path: &Path,
) -> std::io::Result<std::fs::File> {
    use std::io::{Error, ErrorKind};

    let confined = validate_cache_path_no_symlink(cache_root, path, false)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts.open(&confined)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "HF cache target is not a regular file",
        ));
    }
    Ok(file)
}

/// Check local disk cache freshness asynchronously without reading file bytes into RAM,
/// rejecting symlinks and paths escaping `cache.root()`.
async fn check_cache_file_status(cache: &DiskCache, path: &Path) -> Option<DiskCacheEntryStatus> {
    let root = cache.root().to_path_buf();
    let target = path.to_path_buf();
    let ttl = cache.ttl_for_path(path);
    tokio::task::spawn_blocking(move || {
        let confined = validate_cache_path_no_symlink(&root, &target, false).ok()?;
        let meta = std::fs::symlink_metadata(&confined).ok()?;
        if meta.file_type().is_symlink() || !meta.is_file() {
            return None;
        }
        // Treat zero-byte files as corrupt/incomplete cache misses rather than serving empty 200 OK.
        if meta.len() == 0 {
            let _ = std::fs::remove_file(&confined);
            if let Some(sidecar) = cgs_core::atlas::cache_meta_sidecar_path(&confined) {
                remove_confined_if_exists(&root, &sidecar);
            }
            return None;
        }
        let age = meta
            .modified()
            .ok()
            .and_then(|mtime| SystemTime::now().duration_since(mtime).ok())
            .unwrap_or(Duration::ZERO);
        if age <= ttl {
            Some(DiskCacheEntryStatus::Fresh)
        } else {
            Some(DiskCacheEntryStatus::Stale)
        }
    })
    .await
    .ok()
    .flatten()
}

/// Stream an already-opened cached file directly from disk with bounded chunk memory
/// (`DISK_STREAM_CHUNK_BYTES`).
async fn stream_opened_file_response(
    file: tokio::fs::File,
    content_type: &'static str,
    cache_header: &'static str,
    cache_control: Option<&'static str>,
    precompressed: bool,
) -> Result<Response, std::io::Error> {
    let len = file.metadata().await?.len();
    let stream = ReaderStream::with_capacity(file, DISK_STREAM_CHUNK_BYTES);
    let mut headers = HeaderMap::new();
    headers.insert(header::CONTENT_TYPE, HeaderValue::from_static(content_type));
    headers.insert("x-cgs-cache", HeaderValue::from_static(cache_header));
    if let Ok(len_val) = HeaderValue::from_str(&len.to_string()) {
        headers.insert(header::CONTENT_LENGTH, len_val);
    }
    if let Some(cc) = cache_control {
        headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cc));
    }
    if precompressed {
        headers.insert("x-cgs-precompressed", HeaderValue::from_static("1"));
    }
    Ok((StatusCode::OK, headers, Body::from_stream(stream)).into_response())
}

/// Stream a cached file directly from disk with bounded chunk memory (`DISK_STREAM_CHUNK_BYTES`).
#[cfg(test)]
async fn stream_cached_file_response(
    path: &Path,
    content_type: &'static str,
    cache_header: &'static str,
    cache_control: Option<&'static str>,
) -> Result<Response, std::io::Error> {
    let file = tokio::fs::File::open(path).await?;
    let precompressed = path
        .to_str()
        .is_some_and(is_precompressed_path);
    stream_opened_file_response(file, content_type, cache_header, cache_control, precompressed)
        .await
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
struct HfCacheMeta {
    #[serde(default, skip_serializing_if = "Option::is_none")]
    etag: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    last_modified: Option<String>,
    /// SHA-256 of the cached bytes (lowercase hex), set by [`record_cached_sha256`] from a hash of
    /// the file. Never taken from a response header: on Hugging Face the download's `ETag` is the
    /// Xet storage key, not the content hash. Sidecars written before this field existed lack it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    sha256: Option<String>,
}

impl HfCacheMeta {
    fn is_empty(&self) -> bool {
        self.etag.is_none() && self.last_modified.is_none() && self.sha256.is_none()
    }

    fn if_range_value(&self) -> Option<&str> {
        self.etag.as_deref().or(self.last_modified.as_deref())
    }
}

/// 64 hexadecimal digits.
pub(crate) fn is_sha256_hex(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| b.is_ascii_hexdigit())
}

fn is_valid_hf_meta_header_value(s: &str) -> bool {
    !s.is_empty() && s.len() <= 512 && !s.contains(['\r', '\n', '\0']) && !s.chars().any(char::is_control)
}

fn has_part_validator_mismatch(expected: &HfCacheMeta, actual: &HfCacheMeta) -> bool {
    if let (Some(e), Some(a)) = (expected.etag.as_deref(), actual.etag.as_deref()) {
        return e != a;
    }
    if let (Some(e), Some(a)) = (
        expected.last_modified.as_deref(),
        actual.last_modified.as_deref(),
    ) {
        return e != a;
    }
    false
}

fn extract_hf_cache_meta(headers: &reqwest::header::HeaderMap) -> HfCacheMeta {
    let clean = |name: reqwest::header::HeaderName| {
        headers
            .get(name)
            .and_then(|v| v.to_str().ok())
            .map(str::trim)
            .filter(|s| is_valid_hf_meta_header_value(s))
            .map(ToString::to_string)
    };
    HfCacheMeta {
        etag: clean(reqwest::header::ETAG),
        last_modified: clean(reqwest::header::LAST_MODIFIED),
        sha256: None,
    }
}

pub(crate) fn part_paths_for_dest(confined_dest: &Path) -> (PathBuf, PathBuf) {
    let file_name = confined_dest
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("cache");
    (
        confined_dest.with_file_name(format!(".{file_name}.part")),
        confined_dest.with_file_name(format!(".{file_name}.part.meta")),
    )
}

async fn cleanup_part_files_async(cache: &Arc<DiskCache>, dest: &Path) {
    let root_cleanup = cache.root().to_path_buf();
    let dest_cleanup = dest.to_path_buf();
    let _ = tokio::task::spawn_blocking(move || {
        let (p, pm) = part_paths_for_dest(&dest_cleanup);
        remove_confined_if_exists(&root_cleanup, &p);
        remove_confined_if_exists(&root_cleanup, &pm);
    })
    .await;
}

fn read_hf_meta_confined(cache_root: &Path, meta_path: &Path) -> Option<HfCacheMeta> {
    let file = open_confined_cache_file_nofollow(cache_root, meta_path).ok()?;
    let mut bytes = Vec::new();
    file.take(MAX_HF_META_BYTES + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    if bytes.len() as u64 > MAX_HF_META_BYTES {
        return None;
    }
    let meta: HfCacheMeta = serde_json::from_slice(&bytes).ok()?;
    let sanitized = HfCacheMeta {
        etag: meta
            .etag
            .map(|s| s.trim().to_string())
            .filter(|s| is_valid_hf_meta_header_value(s)),
        last_modified: meta
            .last_modified
            .map(|s| s.trim().to_string())
            .filter(|s| is_valid_hf_meta_header_value(s)),
        sha256: meta
            .sha256
            .map(|s| s.trim().to_ascii_lowercase())
            .filter(|s| is_sha256_hex(s)),
    };
    (!sanitized.is_empty()).then_some(sanitized)
}

/// The SHA-256 recorded next to a cached download by [`record_cached_sha256`], if any. The stored
/// `ETag` is never a substitute, whatever it looks like.
pub(crate) fn cached_sha256(cache_root: &Path, cache_path: &Path) -> Option<String> {
    let sidecar = cgs_core::atlas::cache_meta_sidecar_path(cache_path)?;
    read_hf_meta_confined(cache_root, &sidecar)?.sha256
}

/// Record the SHA-256 of the cached bytes next to them, keeping the stored HTTP validators.
pub(crate) fn record_cached_sha256(cache_root: &Path, cache_path: &Path, sha256: &str) {
    let Some(sidecar) = cgs_core::atlas::cache_meta_sidecar_path(cache_path) else { return };
    let mut meta = read_hf_meta_confined(cache_root, &sidecar).unwrap_or_default();
    meta.sha256 = Some(sha256.to_ascii_lowercase());
    let _ = write_hf_meta_confined(cache_root, &sidecar, &meta);
}

fn write_hf_meta_confined(
    cache_root: &Path,
    meta_path: &Path,
    meta: &HfCacheMeta,
) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind, Write};

    let confined_meta = validate_cache_path_no_symlink(cache_root, meta_path, true)?;
    let bytes = serde_json::to_vec(meta)
        .map_err(|e| Error::new(ErrorKind::InvalidData, e.to_string()))?;
    let seq = STREAM_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
    let file_name = confined_meta
        .file_name()
        .and_then(|s| s.to_str())
        .unwrap_or("meta");
    let tmp_path = confined_meta.with_file_name(format!(".{file_name}.{}.{seq}.tmp", std::process::id()));
    let mut guard = TempFileGuard::new(tmp_path.clone());
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true).create_new(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let mut file = opts.open(&tmp_path)?;
    file.write_all(&bytes)?;
    file.flush()?;
    drop(file);
    std::fs::rename(&tmp_path, &confined_meta)?;
    guard.disarm();
    Ok(())
}

pub(crate) fn remove_confined_if_exists(cache_root: &Path, path: &Path) {
    if let Ok(confined) = validate_cache_path_no_symlink(cache_root, path, false) {
        if let Ok(meta) = std::fs::symlink_metadata(&confined) {
            if !meta.file_type().is_symlink() && meta.is_file() {
                let _ = std::fs::remove_file(&confined);
            }
        }
    }
}

fn touch_cache_file_mtime_confined(cache_root: &Path, path: &Path) -> std::io::Result<()> {
    use std::io::{Error, ErrorKind};

    let confined = validate_cache_path_no_symlink(cache_root, path, false)?;
    let mut opts = std::fs::OpenOptions::new();
    opts.write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }
    let file = opts.open(&confined)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(Error::new(
            ErrorKind::PermissionDenied,
            "HF cache target is not a regular file",
        ));
    }
    file.set_modified(SystemTime::now())
}

/// Strictly parse an RFC 9110 `Content-Range: bytes <start>-<end>/<total|*>` header.
/// Returns `(start, end, total)` only when bounds are valid (`start <= end`, and if `total`
/// is known, `total > 0 && end < total`).
fn parse_content_range(raw: &str) -> Option<(u64, u64, Option<u64>)> {
    let rest = raw.trim().strip_prefix("bytes ")?;
    let (range_part, total_part) = rest.split_once('/')?;
    let (start_str, end_str) = range_part.split_once('-')?;
    if start_str.is_empty()
        || end_str.is_empty()
        || total_part.is_empty()
        || !start_str.bytes().all(|b| b.is_ascii_digit())
        || !end_str.bytes().all(|b| b.is_ascii_digit())
    {
        return None;
    }
    let start = start_str.parse::<u64>().ok()?;
    let end = end_str.parse::<u64>().ok()?;
    if start > end {
        return None;
    }
    let total = if total_part == "*" {
        None
    } else {
        if !total_part.bytes().all(|b| b.is_ascii_digit()) {
            return None;
        }
        let t = total_part.parse::<u64>().ok()?;
        if t == 0 || end >= t {
            return None;
        }
        Some(t)
    };
    Some((start, end, total))
}

async fn compute_cached_hf_etag(
    cache: &DiskCache,
    cache_path: &Path,
    file: &tokio::fs::File,
) -> Option<String> {
    if let Some(sidecar_path) = cgs_core::atlas::cache_meta_sidecar_path(cache_path) {
        let root = cache.root().to_path_buf();
        if let Ok(Some(meta)) =
            tokio::task::spawn_blocking(move || read_hf_meta_confined(&root, &sidecar_path)).await
        {
            if let Some(etag) = meta.etag {
                return Some(etag);
            }
        }
    }
    let meta = file.metadata().await.ok()?;
    let len = meta.len();
    let mtime_ns = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(SystemTime::UNIX_EPOCH).ok())
        .map(|d| d.as_nanos())
        .unwrap_or(0);
    Some(format!("\"{len:x}-{mtime_ns:x}\""))
}

async fn serve_cached_hf_response(
    req_headers: &HeaderMap,
    cache: &DiskCache,
    cache_path: &Path,
    file: tokio::fs::File,
    content_type: &'static str,
    cache_header: &'static str,
    precompressed: bool,
) -> Response {
    let cache_control: &'static str = if DiskCache::is_mutable_json_path(cache_path) {
        "no-cache"
    } else if cache_header == "STALE" {
        "public, max-age=300"
    } else {
        "public, max-age=86400"
    };
    let etag = compute_cached_hf_etag(cache, cache_path, &file).await;

    if let Some(ref etag_str) = etag {
        if crate::if_none_match_matches(req_headers, etag_str) {
            let mut headers = HeaderMap::new();
            headers.insert("x-cgs-cache", HeaderValue::from_static(cache_header));
            headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
            if let Ok(val) = HeaderValue::from_str(etag_str) {
                headers.insert(header::ETAG, val);
            }
            return (StatusCode::NOT_MODIFIED, headers).into_response();
        }
    }

    match stream_opened_file_response(
        file,
        content_type,
        cache_header,
        Some(cache_control),
        precompressed,
    )
    .await
    {
        Ok(mut resp) => {
            if let Some(ref etag_str) = etag {
                if let Ok(val) = HeaderValue::from_str(etag_str) {
                    resp.headers_mut().insert(header::ETAG, val);
                }
            }
            resp
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Failed streaming cached HF asset: {e}")
            })),
        )
            .into_response(),
    }
}

/// Stream an upstream HTTP response body directly to a sibling temp file, enforce `cap` bytes,
/// atomically rename into `dest`, and trigger a throttled LRU quota prune sweep.
#[cfg(test)]
async fn stream_response_to_disk_cache(
    cache: &Arc<DiskCache>,
    dest: &Path,
    resp: reqwest::Response,
    cap: usize,
) -> Result<u64, BodyError> {
    stream_response_to_disk_cache_with_resume(cache, dest, resp, cap, false, 0).await
}

fn open_confined_stream_target(
    cache_root: &Path,
    dest: &Path,
    resumable: bool,
    append_offset: u64,
) -> std::io::Result<(PathBuf, PathBuf, Option<PathBuf>, std::fs::File)> {
    use std::io::{Error, ErrorKind};

    for attempt in 0..2 {
        let confined_dest = validate_cache_path_no_symlink(cache_root, dest, true)?;
        let (target_path, part_meta_path) = if resumable {
            let (part_path, meta_path) = part_paths_for_dest(&confined_dest);
            (part_path, Some(meta_path))
        } else {
            let seq = STREAM_TMP_COUNTER.fetch_add(1, Ordering::Relaxed);
            let file_name = confined_dest
                .file_name()
                .and_then(|s| s.to_str())
                .unwrap_or("cache");
            let tmp_name = format!(".{file_name}.{}.{seq}.tmp", std::process::id());
            (confined_dest.with_file_name(tmp_name), None)
        };

        let mut opts = std::fs::OpenOptions::new();
        if resumable && append_offset > 0 {
            let meta = std::fs::symlink_metadata(&target_path)?;
            if meta.file_type().is_symlink() || !meta.is_file() || meta.len() != append_offset {
                return Err(Error::new(
                    ErrorKind::InvalidInput,
                    "Existing partial HF download changed before resume",
                ));
            }
            opts.write(true).append(true);
        } else if resumable {
            if let Ok(meta) = std::fs::symlink_metadata(&target_path) {
                if meta.file_type().is_symlink() || meta.is_dir() {
                    return Err(Error::new(
                        ErrorKind::PermissionDenied,
                        "Refusing symlink or directory at HF partial path",
                    ));
                }
            }
            opts.write(true).create(true).truncate(true);
        } else {
            opts.write(true).create_new(true);
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::OpenOptionsExt;
            opts.custom_flags(libc::O_NOFOLLOW);
        }

        match opts.open(&target_path) {
            Ok(file) => return Ok((confined_dest, target_path, part_meta_path, file)),
            Err(e) if e.kind() == ErrorKind::NotFound && attempt == 0 => {
                // Concurrent DiskCache::prune_at_excluding may have removed empty parent dirs
                // right before open; recreate parent dirs and retry once in the same blocking turn.
                continue;
            }
            Err(e) => return Err(e),
        }
    }

    Err(Error::new(
        ErrorKind::NotFound,
        "Failed creating HF cache temp file after parent recreation",
    ))
}

async fn stream_response_to_disk_cache_with_resume(
    cache: &Arc<DiskCache>,
    dest: &Path,
    mut resp: reqwest::Response,
    cap: usize,
    resumable: bool,
    requested_offset: u64,
) -> Result<u64, BodyError> {
    let status = resp.status();
    if status == reqwest::StatusCode::NO_CONTENT {
        if resumable {
            cleanup_part_files_async(cache, dest).await;
        }
        return Err(BodyError::Empty);
    }

    let is_partial = resumable
        && requested_offset > 0
        && status == reqwest::StatusCode::PARTIAL_CONTENT;
    if !is_partial && status == reqwest::StatusCode::PARTIAL_CONTENT {
        if resumable {
            cleanup_part_files_async(cache, dest).await;
        }
        return Err(BodyError::Read(
            "Upstream returned unexpected 206 Partial Content".into(),
        ));
    }

    let has_non_identity_encoding = resp
        .headers()
        .get(reqwest::header::CONTENT_ENCODING)
        .and_then(|v| v.to_str().ok())
        .is_some_and(|enc| !enc.trim().eq_ignore_ascii_case("identity"));

    let (resume_offset, expected_final_len): (u64, Option<u64>) = if is_partial {
        let content_range = resp
            .headers()
            .get(reqwest::header::CONTENT_RANGE)
            .and_then(|v| v.to_str().ok())
            .and_then(parse_content_range);
        match content_range {
            Some((start, end, total)) if start == requested_offset => {
                if total.is_some_and(|t| t > cap as u64)
                    || end.saturating_add(1) > cap as u64
                    || resp
                        .content_length()
                        .is_some_and(|n| requested_offset.saturating_add(n) > cap as u64)
                {
                    cleanup_part_files_async(cache, dest).await;
                    return Err(BodyError::TooLarge);
                }
                if total.is_some_and(|t| end.saturating_add(1) != t) {
                    cleanup_part_files_async(cache, dest).await;
                    return Err(BodyError::Read(
                        "Upstream 206 Partial Content did not cover remainder of resource".into(),
                    ));
                }
                (requested_offset, Some(end.saturating_add(1)))
            }
            _ => {
                cleanup_part_files_async(cache, dest).await;
                return Err(BodyError::Read(
                    "Upstream 206 Partial Content returned unexpected Content-Range".into(),
                ));
            }
        }
    } else {
        if resp.content_length().is_some_and(|n| n == 0) {
            if resumable {
                cleanup_part_files_async(cache, dest).await;
            }
            return Err(BodyError::Empty);
        }
        if resp.content_length().is_some_and(|n| n > cap as u64) {
            if resumable {
                cleanup_part_files_async(cache, dest).await;
            }
            return Err(BodyError::TooLarge);
        }
        (0, None)
    };

    let resp_meta = extract_hf_cache_meta(resp.headers());
    let root_for_write = cache.root().to_path_buf();
    let dest_for_write = dest.to_path_buf();
    let resp_meta_for_part = resp_meta.clone();
    let (confined_dest, tmp_path, part_meta_path, std_file) = tokio::task::spawn_blocking(move || {
        let opened = open_confined_stream_target(&root_for_write, &dest_for_write, resumable, resume_offset)?;
        if resumable {
            if let Some(ref pm_path) = opened.2 {
                if !resp_meta_for_part.is_empty() {
                    let _ = write_hf_meta_confined(&root_for_write, pm_path, &resp_meta_for_part);
                } else if resume_offset == 0 {
                    remove_confined_if_exists(&root_for_write, pm_path);
                }
            }
        }
        Ok::<_, std::io::Error>(opened)
    })
    .await
    .map_err(|e| BodyError::Read(e.to_string()))?
    .map_err(|e| BodyError::Read(e.to_string()))?;

    let mut tmp_guard = TempFileGuard::new(tmp_path.clone());
    let mut part_meta_guard = part_meta_path.clone().map(TempFileGuard::new);
    let mut file = tokio::fs::File::from_std(std_file);
    let mut total_written: usize = resume_offset.min(cap as u64) as usize;

    loop {
        match resp.chunk().await {
            Ok(Some(chunk)) => {
                if total_written.saturating_add(chunk.len()) > cap {
                    return Err(BodyError::TooLarge);
                }
                if let Err(e) = file.write_all(&chunk).await {
                    return Err(BodyError::Read(e.to_string()));
                }
                total_written += chunk.len();
            }
            Ok(None) => break,
            Err(e) => {
                if resumable && total_written > 0 {
                    let _ = file.flush().await;
                    tmp_guard.disarm();
                    if let Some(ref mut g) = part_meta_guard {
                        g.disarm();
                    }
                }
                return Err(BodyError::Read(e.to_string()));
            }
        }
    }
    file.flush()
        .await
        .map_err(|e| BodyError::Read(e.to_string()))?;
    drop(file);

    if total_written == 0 {
        return Err(BodyError::Empty);
    }

    if let Some(expected_len) = expected_final_len {
        if !has_non_identity_encoding && (total_written as u64) != expected_len {
            return Err(BodyError::Read(
                "Upstream 206 Partial Content ended before Content-Range end".into(),
            ));
        }
    }

    if let Ok(meta) = tokio::fs::symlink_metadata(&confined_dest).await {
        if meta.file_type().is_symlink() || meta.is_dir() {
            return Err(BodyError::Read(
                "Refusing symlink or directory at HF cache destination".into(),
            ));
        }
    }

    tokio::fs::rename(&tmp_path, &confined_dest)
        .await
        .map_err(|e| BodyError::Read(e.to_string()))?;
    tmp_guard.disarm();

    let cache_clone = Arc::clone(cache);
    let dest_owned = confined_dest;
    let written_u64 = total_written as u64;
    let part_meta_cleanup = part_meta_path;
    let mut part_meta_guard_disarm = part_meta_guard;
    if let Some(ref mut g) = part_meta_guard_disarm {
        g.disarm();
    }
    tokio::task::spawn_blocking(move || {
        let root = cache_clone.root();
        if let Some(pm_path) = part_meta_cleanup {
            remove_confined_if_exists(root, &pm_path);
        }
        if let Some(sidecar_path) = cgs_core::atlas::cache_meta_sidecar_path(&dest_owned) {
            if resp_meta.is_empty() {
                remove_confined_if_exists(root, &sidecar_path);
            } else {
                let _ = write_hf_meta_confined(root, &sidecar_path, &resp_meta);
            }
        }
        cache_clone.record_bytes_written(written_u64);
        let _ = cache_clone.prune_if_due_excluding(Some(&dest_owned));
    })
    .await
    .ok();

    Ok(written_u64)
}

/// Ensure `cache_path` is populated from local disk cache or upstream HF/hosted URL,
/// using per-path singleflight deduplication, a global download concurrency semaphore,
/// and direct streaming to disk (zero full-file RAM buffering).
///
/// Pins `cache_path` against concurrent TTL/LRU pruning until the file descriptor is
/// opened, returning the open file handle alongside the cache header status
/// (`"HIT"`, `"MISS"`, or `"STALE"`).
/// True when a fallback asset path expects binary/JSON/data bytes rather than an HTML page,
/// so an upstream `text/html` soft-404 response must be rejected rather than cached.
fn expects_non_html_fallback_asset(path: &str) -> bool {
    let lower = path.to_ascii_lowercase();
    !lower.ends_with(".html") && !lower.ends_with(".htm")
}

#[cfg(test)]
async fn fetch_and_cache_to_disk(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
) -> Result<(tokio::fs::File, &'static str), (StatusCode, String)> {
    fetch_and_cache_to_disk_with_opts(state, upstream_url, cache_path, req_timeout, false, false)
        .await
}

pub(crate) async fn fetch_and_cache_to_disk_with_opts(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
    prefer_local: bool,
    reject_html_upstream: bool,
) -> Result<(tokio::fs::File, &'static str), (StatusCode, String)> {
    fetch_and_cache_to_disk_capped(
        state,
        upstream_url,
        cache_path,
        req_timeout,
        prefer_local,
        reject_html_upstream,
        MAX_HF_BODY_BYTES,
    )
    .await
}

/// [`fetch_and_cache_to_disk_with_opts`] with a caller-chosen body cap (the hosted raycast path
/// streams multi-GB bundles to disk, never into RAM). A body over `body_cap` is `413`.
pub(crate) async fn fetch_and_cache_to_disk_capped(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
    prefer_local: bool,
    reject_html_upstream: bool,
    body_cap: usize,
) -> Result<(tokio::fs::File, &'static str), (StatusCode, String)> {
    fetch_and_cache_to_disk_capped_with_client(
        state,
        upstream_url,
        cache_path,
        req_timeout,
        prefer_local,
        reject_html_upstream,
        body_cap,
        &state.hosted_http_client,
    )
    .await
}

/// Longest time after which [`fetch_bundle_to_disk`] starts another try. A longer wait is the
/// caller's choice: it gets the time to wait back at once.
const BUNDLE_PATIENCE: Duration = Duration::from_secs(20);

/// Outcome of one try to download a file.
#[derive(Default)]
struct Attempt {
    /// The caller tries again itself and reports one failure for the whole series.
    in_series: bool,
    /// The failure of a try in a series, not reported yet.
    held: Option<cache::CircuitPermit>,
    /// Set when the try failed in a way that a later one can work.
    transient: bool,
}

impl Attempt {
    fn fail(&mut self, permit: cache::CircuitPermit, wait: Option<Duration>) {
        self.transient = true;
        match wait {
            Some(w) => permit.record_retry_after(w),
            None if self.in_series => self.held = Some(permit),
            None => permit.record_failure(),
        }
    }
}

/// The wait an upstream asks for: `Retry-After` in seconds, or on `429` the reset time in the
/// `RateLimit` header, which is what Hugging Face sends (`"resolvers";r=0;t=143`).
// shortcut: `Retry-After` as a date is ignored, read it when a host in use sends one
pub(crate) fn upstream_wait(status: StatusCode, headers: &HeaderMap) -> Option<Duration> {
    let text = |name: &str| headers.get(name).and_then(|v| v.to_str().ok());
    let retry_after = text("retry-after").and_then(|v| v.trim().parse::<u64>().ok());
    let reset = || {
        text("ratelimit")
            .filter(|_| status == StatusCode::TOO_MANY_REQUESTS)?
            .split(';')
            .find_map(|part| part.trim().strip_prefix("t=")?.parse::<u64>().ok())
    };
    retry_after.or_else(reset).filter(|&s| s > 0).map(Duration::from_secs)
}

fn circuit_open_message(state: &AppState, host: &str) -> String {
    let next = state.circuit_breaker.open_for(host).map_or(0, |d| d.as_secs_f64().ceil() as u64);
    format!("Upstream circuit breaker open for host {host}, next try in {next} s")
}

/// Download a gas bundle, trying up to `tries` times when the failure is a short one. The third
/// part of an error is the number of seconds after which another request can work, `None` when
/// waiting does not help.
pub(crate) async fn fetch_bundle_to_disk(
    state: &AppState,
    url: &str,
    cache_path: &Path,
    prefer_local: bool,
    body_cap: usize,
    tries: u32,
) -> Result<&'static str, (StatusCode, String, Option<u64>)> {
    let host = cache::extract_url_host(url);
    let started = std::time::Instant::now();
    let mut n = 0;
    loop {
        n += 1;
        let mut attempt = Attempt { in_series: true, ..Attempt::default() };
        // No total deadline: bundles run from ~170 MB to several GB; the hosted client's
        // connect/read timeouts still stop a stalled transfer, and `None` keeps the download
        // resumable.
        let (status, msg) = match fetch_and_cache_to_disk_attempt(
            state, url, cache_path, None, prefer_local, true, body_cap, &state.hosted_http_client, &mut attempt,
        )
        .await
        {
            Ok((_file, hdr)) => return Ok(hdr),
            Err(e) => e,
        };
        let wait = state.circuit_breaker.open_for(&host).unwrap_or(Duration::from_secs(1 << n));
        let give_up = !attempt.transient || n >= tries || started.elapsed() + wait > BUNDLE_PATIENCE;
        if attempt.transient {
            tracing::warn!("download of {url} failed (try {n}, HTTP {}): {msg}", status.as_u16());
        }
        if give_up {
            if let Some(permit) = attempt.held {
                permit.record_failure();
            }
            if !attempt.transient {
                return Err((status, msg, None));
            }
            let wait = state.circuit_breaker.open_for(&host).unwrap_or(Duration::from_secs(5));
            return Err((status, msg, Some(wait.as_secs_f64().ceil() as u64)));
        }
        // an unsettled permit may be the host's only probe: free it for the next try
        drop(attempt);
        tokio::time::sleep(wait).await;
    }
}

/// [`fetch_and_cache_to_disk_capped`] using a caller-supplied [`reqwest::Client`] (used by
/// hosted maps so the per-chunk `read_timeout` stays above `CGS_HOSTED_CELLS_DOWNLOAD_TIMEOUT_S`).
#[allow(clippy::too_many_arguments)]
pub(crate) async fn fetch_and_cache_to_disk_capped_with_client(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
    prefer_local: bool,
    reject_html_upstream: bool,
    body_cap: usize,
    client: &reqwest::Client,
) -> Result<(tokio::fs::File, &'static str), (StatusCode, String)> {
    let mut only = Attempt::default();
    fetch_and_cache_to_disk_attempt(
        state, upstream_url, cache_path, req_timeout, prefer_local, reject_html_upstream, body_cap, client, &mut only,
    )
    .await
}

#[allow(clippy::too_many_arguments)]
async fn fetch_and_cache_to_disk_attempt(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
    prefer_local: bool,
    reject_html_upstream: bool,
    body_cap: usize,
    client: &reqwest::Client,
    attempt: &mut Attempt,
) -> Result<(tokio::fs::File, &'static str), (StatusCode, String)> {
    // Reject symlinks or escapes in cache_path or any existing parent directory up front.
    let root_check = state.cache.root().to_path_buf();
    let path_check = cache_path.to_path_buf();
    let precheck = tokio::task::spawn_blocking(move || {
        validate_cache_path_no_symlink(&root_check, &path_check, false)
    })
    .await
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("HF cache path check failed: {e}"),
        )
    })?;
    if let Err(err) = precheck {
        if err.kind() != std::io::ErrorKind::NotFound {
            let status = if err.kind() == std::io::ErrorKind::PermissionDenied {
                StatusCode::FORBIDDEN
            } else {
                StatusCode::BAD_REQUEST
            };
            return Err((status, format!("Unsafe HF cache path: {err}")));
        }
    }

    let _pin = state.cache.pin_path(cache_path);
    let cache_header = fetch_and_cache_to_disk_inner(
        state,
        upstream_url,
        cache_path,
        req_timeout,
        prefer_local,
        reject_html_upstream,
        body_cap,
        client,
        attempt,
    )
    .await?;

    let root_open = state.cache.root().to_path_buf();
    let path_open = cache_path.to_path_buf();
    let std_file = tokio::task::spawn_blocking(move || {
        open_confined_cache_file_nofollow(&root_open, &path_open)
    })
    .await
    .map_err(|e| {
        (
            StatusCode::INTERNAL_SERVER_ERROR,
            format!("Failed opening cached HF asset: {e}"),
        )
    })?
    .map_err(|e| {
        let status = if e.kind() == std::io::ErrorKind::PermissionDenied {
            StatusCode::FORBIDDEN
        } else {
            StatusCode::INTERNAL_SERVER_ERROR
        };
        (status, format!("Failed opening cached HF asset: {e}"))
    })?;
    Ok((tokio::fs::File::from_std(std_file), cache_header))
}

#[allow(clippy::too_many_arguments)]
async fn fetch_and_cache_to_disk_inner(
    state: &AppState,
    upstream_url: &str,
    cache_path: &Path,
    req_timeout: Option<Duration>,
    prefer_local: bool,
    reject_html_upstream: bool,
    body_cap: usize,
    client: &reqwest::Client,
    attempt: &mut Attempt,
) -> Result<&'static str, (StatusCode, String)> {
    let mut has_stale = false;
    if let Some(status) = check_cache_file_status(&state.cache, cache_path).await {
        match status {
            DiskCacheEntryStatus::Fresh => {
                state.inc_disk_cache_hit();
                return Ok("HIT");
            }
            DiskCacheEntryStatus::Stale => {
                if prefer_local {
                    state.inc_stale_serve();
                    return Ok("STALE");
                }
                has_stale = true;
            }
        }
    }

    for _attempt in 0..2 {
        match state.hf_downloads.begin(cache_path) {
            SingleflightRole::Follower(mut rx) => {
                let outcome = loop {
                    if let Some(res) = rx.borrow_and_update().clone() {
                        break Some(res);
                    }
                    if rx.changed().await.is_err() {
                        break rx.borrow().clone();
                    }
                };
                match outcome {
                    Some(SingleflightResult::Cached) => {
                        state.inc_disk_cache_hit();
                        return Ok("HIT");
                    }
                    Some(SingleflightResult::CircuitOpen { host }) => {
                        attempt.transient = true;
                        state.inc_circuit_open_skip();
                        if has_stale {
                            state.inc_stale_serve();
                            return Ok("STALE");
                        }
                        return Err((
                            StatusCode::SERVICE_UNAVAILABLE,
                            circuit_open_message(state, &host),
                        ));
                    }
                    Some(SingleflightResult::Failed { status, message, transient }) => {
                        attempt.transient = transient;
                        if has_stale {
                            state.inc_stale_serve();
                            return Ok("STALE");
                        }
                        return Err((status, message));
                    }
                    None => {
                        // Leader was cancelled before finishing; re-check disk cache or retry.
                        if matches!(
                            check_cache_file_status(&state.cache, cache_path).await,
                            Some(DiskCacheEntryStatus::Fresh)
                        ) {
                            state.inc_disk_cache_hit();
                            return Ok("HIT");
                        }
                        continue;
                    }
                }
            }
            SingleflightRole::Leader(leader_guard) => {
                if matches!(
                    check_cache_file_status(&state.cache, cache_path).await,
                    Some(DiskCacheEntryStatus::Fresh)
                ) {
                    leader_guard.finish(SingleflightResult::Cached);
                    state.inc_disk_cache_hit();
                    return Ok("HIT");
                }

                let Some(_dl_permit) = state.hf_downloads.acquire_download_permit().await else {
                    let msg = "Upstream download pool closed".to_string();
                    leader_guard.finish(SingleflightResult::Failed {
                        status: StatusCode::SERVICE_UNAVAILABLE,
                        message: msg.clone(),
                        transient: false,
                    });
                    return Err((StatusCode::SERVICE_UNAVAILABLE, msg));
                };

                let host = cache::extract_url_host(upstream_url);
                let Some(permit) = state.circuit_breaker.allow_request(&host) else {
                    attempt.transient = true;
                    state.inc_circuit_open_skip();
                    leader_guard.finish(SingleflightResult::CircuitOpen { host: host.clone() });
                    if has_stale {
                        state.inc_stale_serve();
                        return Ok("STALE");
                    }
                    return Err((
                        StatusCode::SERVICE_UNAVAILABLE,
                        circuit_open_message(state, &host),
                    ));
                };

                let stale_meta = if has_stale {
                    if let Some(sidecar_path) = cgs_core::atlas::cache_meta_sidecar_path(cache_path) {
                        let root = state.cache.root().to_path_buf();
                        tokio::task::spawn_blocking(move || read_hf_meta_confined(&root, &sidecar_path))
                            .await
                            .ok()
                            .flatten()
                    } else {
                        None
                    }
                } else {
                    None
                };

                let resumable_part = req_timeout.is_none();
                let mut resume_state: Option<(u64, Option<HfCacheMeta>)> = if !has_stale && resumable_part {
                    let root = state.cache.root().to_path_buf();
                    let dest_for_part = cache_path.to_path_buf();
                    tokio::task::spawn_blocking(move || {
                        let (part_path, part_meta_path) = part_paths_for_dest(&dest_for_part);
                        let file = open_confined_cache_file_nofollow(&root, &part_path).ok()?;
                        let len = file.metadata().ok()?.len();
                        if len == 0 || len >= body_cap as u64 {
                            return None;
                        }
                        let part_meta = read_hf_meta_confined(&root, &part_meta_path);
                        Some((len, part_meta))
                    })
                    .await
                    .ok()
                    .flatten()
                } else {
                    None
                };

                let mut resp_opt: Option<reqwest::Response> = None;
                for range_attempt in 0..2 {
                    let mut req = client.get(upstream_url);
                    req = apply_hf_token_if_hub(req, upstream_url, state.hf_token.as_deref());
                    if let Some(t) = req_timeout {
                        req = req.timeout(t);
                    }
                    if let Some(ref meta) = stale_meta {
                        if let Some(ref etag) = meta.etag {
                            req = req.header(reqwest::header::IF_NONE_MATCH, etag);
                        }
                        if let Some(ref lm) = meta.last_modified {
                            req = req.header(reqwest::header::IF_MODIFIED_SINCE, lm);
                        }
                    } else if let Some((offset, ref pmeta)) = resume_state {
                        req = req.header(reqwest::header::RANGE, format!("bytes={offset}-"));
                        if let Some(if_range) = pmeta.as_ref().and_then(|m| m.if_range_value()) {
                            req = req.header(reqwest::header::IF_RANGE, if_range);
                        }
                    }

                    let resp = match req.send().await {
                        Ok(r) => r,
                        Err(e) => {
                            attempt.fail(permit, None);
                            // a blocked redirect stays blocked
                            attempt.transient = !e.is_redirect();
                            let msg = if e.is_redirect() {
                                format!(
                                    "Upstream Hugging Face redirect blocked or exceeded limit for {upstream_url}: {e}"
                                )
                            } else if e.is_connect() || e.is_timeout() {
                                format!(
                                    "Hugging Face asset is not in local SSD cache and upstream is unreachable (offline or connection/DNS timeout) for {upstream_url}: {e}"
                                )
                            } else {
                                format!(
                                    "Hugging Face asset is not in local SSD cache and upstream fetch failed (offline or network error) for {upstream_url}: {e}"
                                )
                            };
                            leader_guard.finish(SingleflightResult::Failed {
                                status: StatusCode::BAD_GATEWAY,
                                message: msg.clone(),
                                transient: attempt.transient,
                            });
                            if has_stale {
                                state.inc_stale_serve();
                                return Ok("STALE");
                            }
                            return Err((StatusCode::BAD_GATEWAY, msg));
                        }
                    };

                    if resp.status() == reqwest::StatusCode::RANGE_NOT_SATISFIABLE
                        && resume_state.is_some()
                        && range_attempt == 0
                    {
                        cleanup_part_files_async(&state.cache, cache_path).await;
                        resume_state = None;
                        continue;
                    }

                    // If a misbehaving upstream returned 206 despite a changed ETag/Last-Modified,
                    // discard the stale partial file and retry cleanly from byte 0 without Range.
                    if resp.status() == reqwest::StatusCode::PARTIAL_CONTENT && range_attempt == 0 {
                        if let Some((_, Some(ref expected_meta))) = resume_state {
                            let actual_meta = extract_hf_cache_meta(resp.headers());
                            if has_part_validator_mismatch(expected_meta, &actual_meta) {
                                cleanup_part_files_async(&state.cache, cache_path).await;
                                resume_state = None;
                                continue;
                            }
                        }
                    }

                    resp_opt = Some(resp);
                    break;
                }

                let resp = resp_opt.expect("request loop always returns or breaks with response");

                if has_stale && resp.status() == reqwest::StatusCode::NOT_MODIFIED {
                    let mut resp_meta = extract_hf_cache_meta(resp.headers());
                    let kept_sha256 = stale_meta.as_ref().and_then(|m| m.sha256.clone());
                    let root = state.cache.root().to_path_buf();
                    let dest_touch = cache_path.to_path_buf();
                    let touched = tokio::task::spawn_blocking(move || {
                        touch_cache_file_mtime_confined(&root, &dest_touch)?;
                        if !resp_meta.is_empty() {
                            // same bytes: their recorded hash stays
                            resp_meta.sha256 = kept_sha256;
                            if let Some(sidecar_path) =
                                cgs_core::atlas::cache_meta_sidecar_path(&dest_touch)
                            {
                                let _ = write_hf_meta_confined(&root, &sidecar_path, &resp_meta);
                            }
                        }
                        Ok::<_, std::io::Error>(())
                    })
                    .await;
                    if matches!(touched, Ok(Ok(()))) {
                        permit.record_success();
                        state.inc_disk_cache_hit();
                        leader_guard.finish(SingleflightResult::Cached);
                        return Ok("HIT");
                    }
                }

                if !resp.status().is_success() || resp.status() == reqwest::StatusCode::NO_CONTENT {
                    if resume_state.is_some()
                        && matches!(
                            resp.status(),
                            reqwest::StatusCode::NO_CONTENT
                                | reqwest::StatusCode::NOT_FOUND
                                | reqwest::StatusCode::GONE
                        )
                    {
                        cleanup_part_files_async(&state.cache, cache_path).await;
                    }
                    let limited = resp.status() == reqwest::StatusCode::TOO_MANY_REQUESTS;
                    if is_upstream_circuit_failure(resp.status()) {
                        let wait = upstream_wait(resp.status(), resp.headers());
                        attempt.fail(permit, wait.or(limited.then_some(cache::DEFAULT_CB_COOLDOWN)));
                    } else {
                        permit.record_success();
                    }
                    let (st, msg) = if matches!(
                        resp.status(),
                        reqwest::StatusCode::UNAUTHORIZED | reqwest::StatusCode::FORBIDDEN
                    ) {
                        (
                            StatusCode::BAD_GATEWAY,
                            format!(
                                "Upstream HF authentication required (HTTP {}): configure HF_TOKEN for gated datasets",
                                resp.status().as_u16()
                            ),
                        )
                    } else {
                        let st = if resp.status() == reqwest::StatusCode::NO_CONTENT
                            || resp.status().is_redirection()
                        {
                            StatusCode::BAD_GATEWAY
                        } else {
                            StatusCode::from_u16(resp.status().as_u16())
                                .unwrap_or(StatusCode::BAD_GATEWAY)
                        };
                        let why = if limited {
                            ": too many requests from this network address, a token in HF_TOKEN raises the limit"
                        } else {
                            ""
                        };
                        (st, format!("Upstream HF returned HTTP {}{why}", resp.status()))
                    };
                    leader_guard.finish(SingleflightResult::Failed {
                        status: st,
                        message: msg.clone(),
                        transient: attempt.transient,
                    });
                    if has_stale {
                        state.inc_stale_serve();
                        return Ok("STALE");
                    }
                    return Err((st, msg));
                }

                if reject_html_upstream
                    && resp
                        .headers()
                        .get(reqwest::header::CONTENT_TYPE)
                        .and_then(|v| v.to_str().ok())
                        .is_some_and(|ct| ct.trim().to_ascii_lowercase().starts_with("text/html"))
                {
                    permit.record_success();
                    let msg = "Upstream returned text/html for non-HTML asset".to_string();
                    leader_guard.finish(SingleflightResult::Failed {
                        status: StatusCode::BAD_GATEWAY,
                        message: msg.clone(),
                        transient: attempt.transient,
                    });
                    if has_stale {
                        state.inc_stale_serve();
                        return Ok("STALE");
                    }
                    return Err((StatusCode::BAD_GATEWAY, msg));
                }

                let requested_offset = resume_state.map(|(off, _)| off).unwrap_or(0);
                if let Err(e) = stream_response_to_disk_cache_with_resume(
                    &state.cache,
                    cache_path,
                    resp,
                    body_cap,
                    resumable_part,
                    requested_offset,
                )
                .await
                {
                    if matches!(e, BodyError::Read(_)) {
                        attempt.fail(permit, None);
                    } else {
                        e.record(permit);
                    }
                    let (status, msg) = if matches!(e, BodyError::TooLarge) {
                        (
                            StatusCode::PAYLOAD_TOO_LARGE,
                            format!("upstream body exceeds the {body_cap}-byte cap"),
                        )
                    } else {
                        (StatusCode::BAD_GATEWAY, format!("Failed reading HF body: {e}"))
                    };
                    leader_guard.finish(SingleflightResult::Failed {
                        status,
                        message: msg.clone(),
                        transient: attempt.transient,
                    });
                    if has_stale {
                        state.inc_stale_serve();
                        return Ok("STALE");
                    }
                    return Err((status, msg));
                }

                permit.record_success();
                state.inc_disk_cache_miss();
                state.invalidate_stats_cache();
                leader_guard.finish(SingleflightResult::Cached);
                return Ok("MISS");
            }
        }
    }

    if has_stale {
        state.inc_stale_serve();
        return Ok("STALE");
    }
    Err((
        StatusCode::BAD_GATEWAY,
        "Upstream HF fetch cancelled before completion".to_string(),
    ))
}

/// Takes `Bytes` so callers hand the buffer over with a refcount bump, not a copy.
pub(crate) async fn atomic_write_disk_cache(cache: &Arc<DiskCache>, dest: &std::path::Path, bytes: Bytes) {
    let cache_clone = Arc::clone(cache);
    let dest_owned = dest.to_path_buf();
    let _ = tokio::task::spawn_blocking(move || {
        let _ = cache_clone.write_path_atomic(&dest_owned, &bytes);
    })
    .await;
}

/// Sanitize a relative path into safe normal components, rejecting path traversal (`..`, root, prefix).
pub(crate) fn safe_join_relative(base: &std::path::Path, rel: &str) -> Option<PathBuf> {
    let trimmed = rel.trim_start_matches('/');
    if trimmed.is_empty() || trimmed.contains('\0') || trimmed.contains('\\') {
        return None;
    }
    let mut out = base.to_path_buf();
    let mut has_normal = false;
    for comp in std::path::Path::new(trimmed).components() {
        match comp {
            std::path::Component::Normal(seg) => {
                out.push(seg);
                has_normal = true;
            }
            std::path::Component::CurDir => {}
            std::path::Component::ParentDir
            | std::path::Component::RootDir
            | std::path::Component::Prefix(_) => return None,
        }
    }
    if has_normal {
        Some(out)
    } else {
        None
    }
}

/// Canonicalize `base` and `candidate` asynchronously and verify that the resolved
/// target remains strictly inside `base`, blocking symlink escapes outside `portals_dir`.
async fn resolve_confined_path(
    base: &std::path::Path,
    candidate: &std::path::Path,
) -> Option<PathBuf> {
    let canonical_base = tokio::fs::canonicalize(base).await.ok()?;
    let canonical_target = tokio::fs::canonicalize(candidate).await.ok()?;
    if canonical_target.starts_with(&canonical_base) {
        Some(canonical_target)
    } else {
        None
    }
}

/// Validate an already-open file handle against `canonical_base` so a rename/symlink
/// swap between path canonicalization and `open()` cannot read a file outside `base`.
async fn verify_open_file_confined(
    file: &tokio::fs::File,
    canonical_base: &std::path::Path,
    canonical_target: &std::path::Path,
) -> bool {
    let Ok(fd_meta) = file.metadata().await else {
        return false;
    };
    if !fd_meta.is_file() {
        return false;
    }

    #[cfg(target_os = "linux")]
    {
        use std::os::fd::AsRawFd;
        let proc_fd = format!("/proc/self/fd/{}", file.as_raw_fd());
        if let Ok(fd_path) = tokio::fs::read_link(&proc_fd).await {
            return fd_path.starts_with(canonical_base);
        }
    }

    #[cfg(unix)]
    {
        use std::os::unix::fs::MetadataExt;
        let Ok(rechecked) = tokio::fs::canonicalize(canonical_target).await else {
            return false;
        };
        if !rechecked.starts_with(canonical_base) {
            return false;
        }
        let Ok(path_meta) = tokio::fs::metadata(&rechecked).await else {
            return false;
        };
        fd_meta.dev() == path_meta.dev() && fd_meta.ino() == path_meta.ino()
    }

    #[cfg(not(unix))]
    {
        let _ = (canonical_base, canonical_target);
        true
    }
}

/// Read a portal file after confirming both its canonical path and the opened file
/// handle remain strictly confined inside `base` (eliminating check/use races) and enforcing
/// an explicit `max_bytes` cap so oversized files return HTTP 413 instead of OOMing.
async fn read_confined_portal_file_bounded(
    base: &std::path::Path,
    candidate: &std::path::Path,
    max_bytes: usize,
) -> Result<Option<Vec<u8>>, (StatusCode, String)> {
    let Ok(canonical_base) = tokio::fs::canonicalize(base).await else {
        return Ok(None);
    };
    let Ok(canonical_target) = tokio::fs::canonicalize(candidate).await else {
        return Ok(None);
    };
    if !canonical_target.starts_with(&canonical_base) {
        return Ok(None);
    }
    let Ok(file) = tokio::fs::File::open(&canonical_target).await else {
        return Ok(None);
    };
    if !verify_open_file_confined(&file, &canonical_base, &canonical_target).await {
        return Ok(None);
    }
    read_file_bounded(file, max_bytes).await.map(Some)
}

async fn read_confined_portal_file(
    base: &std::path::Path,
    candidate: &std::path::Path,
) -> Option<Vec<u8>> {
    read_confined_portal_file_bounded(base, candidate, MAX_HOSTED_PORTAL_ASSET_BYTES)
        .await
        .ok()
        .flatten()
}

/// Transparent local SSD cache proxy for Hugging Face datasets under `tanmay-starslab`:
/// `GET /api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/...`
/// Downloads any 256^3 cube or spectrum once to `<cache_dir>/hf/` and serves subsequent
/// requests directly from local SSD in `< 2 ms`.
pub(crate) async fn hf_cache_query_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(q): Query<HfCacheQuery>,
) -> Response {
    harden_proxy_response(hf_cache_query(state, req_headers, q).await)
}

async fn hf_cache_query(state: AppState, req_headers: HeaderMap, q: HfCacheQuery) -> Response {
    if q.url.contains(['\r', '\n', '\0']) || q.url.chars().any(char::is_control) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid url: control characters are not permitted"
            })),
        )
            .into_response();
    }
    let raw_url = q.url.trim();
    if raw_url.len() > MAX_HF_CACHE_URL_LEN {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid url: exceeds maximum allowed length"
            })),
        )
            .into_response();
    }
    let Some(upstream_url) = confined_upstream_url(raw_url, HF_ALLOWED_PREFIX)
        .filter(|_| !raw_url.ends_with('/'))
    else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid url: must be a file URL under https://huggingface.co/datasets/tanmay-starslab/"
            })),
        )
            .into_response();
    };

    let suffix = &raw_url[HF_ALLOWED_PREFIX.len()..];
    let path_part = suffix;
    if is_reserved_hf_cache_path(path_part) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({
                "error": "Invalid Hugging Face cache path"
            })),
        )
            .into_response();
    }
    let hf_cache_root = state.cache.root().join("hf");
    let Some(cache_path) = safe_join_relative(&hf_cache_root, path_part) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid Hugging Face cache path" })),
        )
            .into_response();
    };

    let content_type = proxy_content_type(path_part);
    let precompressed = is_precompressed_path(path_part);
    let prefer_local = q.prefer_local_enabled();
    let reject_html = expects_non_html_fallback_asset(path_part);
    match fetch_and_cache_to_disk_with_opts(
        &state,
        &upstream_url,
        &cache_path,
        None,
        prefer_local,
        reject_html,
    )
    .await
    {
        Ok((file, cache_header)) => {
            serve_cached_hf_response(
                &req_headers,
                &state.cache,
                &cache_path,
                file,
                content_type,
                cache_header,
                precompressed,
            )
            .await
        }
        Err((status, msg)) => build_hf_error_response(status, msg, &upstream_url),
    }
}

/// Resolve an upstream fallback URL for large optional portal assets not bundled inside
/// `portals/` (e.g. `vendor/mediapipe/*` weights or static `data/s/*.bin` sightline files).
pub(crate) fn resolve_portal_fallback_url(portal: &str, rel_inside_portal: &str) -> Option<String> {
    if rel_inside_portal.ends_with('/') {
        return None;
    }
    if let Some(mp) = rel_inside_portal.strip_prefix("vendor/mediapipe/") {
        let base = "https://galaxies.tanmaysingh.uk/vendor/mediapipe";
        return confined_upstream_url(&format!("{base}/{mp}"), base);
    }
    if rel_inside_portal.starts_with("data/s/")
        || rel_inside_portal.starts_with("data/c/")
        || rel_inside_portal.starts_with("data/gal/")
        || rel_inside_portal == "data/components.json"
        || rel_inside_portal == "data/catalog.json"
    {
        if portal == "ism" {
            // Real cell bundles only: the synthetic presets of `ism-atlas-3d` were retired from the app.
            let base = "https://huggingface.co/datasets/tanmay-starslab/ism-the-well-web-0/resolve/main";
            // `data/gal/<object>/...` lives at `<object>/...`. The bare library paths (`data/catalog.json`,
            // `data/components.json`, `data/s/`, `data/c/`) have no upstream: no precomputed sightline
            // library exists for the real bundles, so there is nothing to fetch for them.
            let rel = rel_inside_portal.strip_prefix("data/gal/")?;
            return confined_upstream_url(&format!("{base}/{rel}"), base);
        }
        // The github.io project pages now 301 to `http://<scale>.tanmaysingh.uk`, which the hosted
        // redirect policy rejects (cross-host + HTTP downgrade), so point at the HTTPS hosts directly.
        let base = match portal {
            "cgm" => "https://galaxies.tanmaysingh.uk",
            "icm" => "https://icm.tanmaysingh.uk/tng50",
            "igm" => "https://igm.tanmaysingh.uk/igm",
            _ => return None,
        };
        return confined_upstream_url(&format!("{base}/{rel_inside_portal}"), base);
    }
    None
}

/// Serve bundled production web portals from `/portals/{cgm|icm|igm|ism|local3d|unified3d|learn}/*`
/// with transparent `portals/shared/js/*` fallback for deduplicated JS modules, root shared asset
/// aliases (`/portals/{js,fonts,img,data,favicon.ico,site.webmanifest}`) used by relative `../../`
/// imports from `/portals/learn/how-a-spectrum-is-made/`, and local-SSD-cached upstream fallback
/// for large optional assets.
pub(crate) async fn portals_asset_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    uri: axum::http::Uri,
    AxumPath(raw_path): AxumPath<String>,
) -> Response {
    let trimmed = raw_path.trim_start_matches('/');
    if trimmed.contains(['?', '#', '%', '\0', '\r', '\n']) {
        return (StatusCode::BAD_REQUEST, "Invalid portal asset path").into_response();
    }
    let query_suffix = uri
        .query()
        .map(|q| format!("?{q}"))
        .unwrap_or_default();

    // Redirect bare `/portals/{portal}` -> `/portals/{portal}/index.html` so relative URLs resolve cleanly
    if matches!(trimmed, "cgm" | "icm" | "igm" | "ism" | "local3d" | "unified3d") {
        let mut headers = HeaderMap::new();
        if let Ok(loc) =
            HeaderValue::from_str(&format!("/portals/{trimmed}/index.html{query_suffix}"))
        {
            headers.insert(header::LOCATION, loc);
        }
        return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
    }
    if trimmed == "index.html" || trimmed.is_empty() {
        let mut headers = HeaderMap::new();
        if let Ok(loc) = HeaderValue::from_str(&format!("/portals/cgm/index.html{query_suffix}")) {
            headers.insert(header::LOCATION, loc);
        }
        return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
    }

    // Serve root-level shared portal assets resolved via `../../` from `/portals/learn/<story>/`
    // (e.g. `/portals/js/*`, `/portals/fonts/*`, `/portals/img/*`, `/portals/data/*`,
    //  `/portals/favicon.ico`, `/portals/site.webmanifest`).
    if trimmed == "favicon.ico" || trimmed == "site.webmanifest" {
        if let Some(cgm_path) = safe_join_relative(&state.portals_dir.join("cgm"), trimmed) {
            if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &cgm_path).await {
                return crate::bytes_cached_with_etag(
                    &req_headers,
                    guess_content_type(trimmed),
                    "public, max-age=3600",
                    &[("x-cgs-portal-source", "bundled-cgm")],
                    bytes,
                );
            }
        }
    }

    let effective_rel = if trimmed.ends_with('/') {
        format!("{trimmed}index.html")
    } else {
        trimmed.to_string()
    };

    let mut parts = effective_rel.splitn(2, '/');
    let portal = parts.next().unwrap_or("");
    let inside = parts.next().unwrap_or("index.html");
    let precompressed = is_precompressed_path(&effective_rel);

    // Root-level shared prefixes resolved by relative `../../` paths inside `/portals/learn/*`
    if matches!(portal, "js" | "fonts" | "img" | "data") && !inside.is_empty() {
        let content_type = guess_content_type(&effective_rel);
        if portal == "js" {
            let candidates = [
                (
                    state.portals_dir.join("learn").join("shared").join("js"),
                    "bundled-learn-shared",
                ),
                (
                    state.portals_dir.join("shared").join("js"),
                    "bundled-shared",
                ),
                (state.portals_dir.join("cgm").join("js"), "bundled-cgm"),
            ];
            for (dir, source_tag) in candidates {
                if let Some(path) = safe_join_relative(&dir, inside) {
                    if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &path).await {
                        let extra: &[(&str, &str)] = if precompressed {
                            &[("x-cgs-portal-source", source_tag), ("x-cgs-precompressed", "1")]
                        } else {
                            &[("x-cgs-portal-source", source_tag)]
                        };
                        return crate::bytes_cached_with_etag(
                            &req_headers,
                            content_type,
                            "public, max-age=3600",
                            extra,
                            bytes,
                        );
                    }
                }
            }
        } else if portal == "data" {
            let candidates = [
                (
                    state.portals_dir.join("learn").join("shared").join("data"),
                    "bundled-learn-shared",
                ),
                (state.portals_dir.join("cgm").join("data"), "bundled-cgm"),
            ];
            for (dir, source_tag) in candidates {
                if let Some(path) = safe_join_relative(&dir, inside) {
                    if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &path).await {
                        let extra: &[(&str, &str)] = if precompressed {
                            &[("x-cgs-portal-source", source_tag), ("x-cgs-precompressed", "1")]
                        } else {
                            &[("x-cgs-portal-source", source_tag)]
                        };
                        return crate::bytes_cached_with_etag(
                            &req_headers,
                            content_type,
                            "public, max-age=3600",
                            extra,
                            bytes,
                        );
                    }
                }
            }
        } else if let Some(cgm_path) =
            safe_join_relative(&state.portals_dir.join("cgm").join(portal), inside)
        {
            if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &cgm_path).await {
                let extra: &[(&str, &str)] = if precompressed {
                    &[("x-cgs-portal-source", "bundled-cgm"), ("x-cgs-precompressed", "1")]
                } else {
                    &[("x-cgs-portal-source", "bundled-cgm")]
                };
                return crate::bytes_cached_with_etag(
                    &req_headers,
                    content_type,
                    "public, max-age=3600",
                    extra,
                    bytes,
                );
            }
        }
        return (StatusCode::NOT_FOUND, "Portal shared asset not found").into_response();
    }

    if !matches!(
        portal,
        "cgm" | "icm" | "igm" | "ism" | "local3d" | "unified3d" | "shared" | "learn"
    ) {
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": "Unknown portal" })),
        )
            .into_response();
    }

    let Some(local_path) = safe_join_relative(&state.portals_dir, &effective_rel) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid portal path" })),
        )
            .into_response();
    };

    let resolved_local = resolve_confined_path(&state.portals_dir, &local_path).await;
    if resolved_local.is_none() && tokio::fs::symlink_metadata(&local_path).await.is_ok() {
        return (
            StatusCode::FORBIDDEN,
            Json(serde_json::json!({ "error": "Portal path escapes portals directory" })),
        )
            .into_response();
    }

    // Redirect bare subdirectory URLs (e.g. `/portals/learn/how-a-spectrum-is-made` or `.../clean`)
    // to their trailing-slash URL so `<base href="../">` and relative fetches resolve cleanly.
    if !trimmed.ends_with('/') {
        if let Some(ref resolved_dir) = resolved_local {
            let is_dir = tokio::fs::metadata(resolved_dir)
                .await
                .map(|m| m.is_dir())
                .unwrap_or(false);
            if is_dir {
                let index_candidate = resolved_dir.join("index.html");
                let has_index = if let Some(resolved_index) =
                    resolve_confined_path(&state.portals_dir, &index_candidate).await
                {
                    tokio::fs::metadata(&resolved_index)
                        .await
                        .map(|m| m.is_file())
                        .unwrap_or(false)
                } else {
                    false
                };
                if has_index {
                    let mut headers = HeaderMap::new();
                    if let Ok(loc) =
                        HeaderValue::from_str(&format!("/portals/{trimmed}/{query_suffix}"))
                    {
                        headers.insert(header::LOCATION, loc);
                    }
                    return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
                }
            }
        }
    }

    let content_type = guess_content_type(&effective_rel);
    let is_html = content_type.starts_with("text/html")
        || effective_rel.to_ascii_lowercase().ends_with(".html");
    let portal_fresh_cc = if is_html {
        "no-cache"
    } else {
        "public, max-age=3600"
    };

    let make_portal_resp =
        |extra_name: &'static str, extra_val: &'static str, cache_control: &'static str, bytes: Vec<u8>| {
            let extra: &[(&str, &str)] = if precompressed && is_html {
                &[
                    (extra_name, extra_val),
                    ("x-cgs-precompressed", "1"),
                    ("referrer-policy", "same-origin"),
                ]
            } else if precompressed {
                &[(extra_name, extra_val), ("x-cgs-precompressed", "1")]
            } else if is_html {
                &[(extra_name, extra_val), ("referrer-policy", "same-origin")]
            } else {
                &[(extra_name, extra_val)]
            };
            crate::bytes_cached_with_etag(&req_headers, content_type, cache_control, extra, bytes)
        };

    // 1. Serve directly from bundled portals/ directory (strictly confined inside portals_dir)
    if let Some(resolved_file) = resolved_local {
        if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &resolved_file).await {
            return make_portal_resp(
                "x-cgs-portal-source",
                "bundled",
                portal_fresh_cc,
                bytes,
            );
        }
    }

    // 1b. For `local3d` and `unified3d`, transparently share static data/css/fonts/vendor assets from `portals/cgm/`
    if portal == "local3d" || portal == "unified3d" {
        if let Some(cgm_path) = safe_join_relative(&state.portals_dir.join("cgm"), inside) {
            if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &cgm_path).await {
                return make_portal_resp(
                    "x-cgs-portal-source",
                    "bundled-cgm",
                    portal_fresh_cc,
                    bytes,
                );
            }
        }
    }

    // 1c. Transparent fallback for deduplicated shared JS modules (`portals/shared/js/<name>`)
    //     so relative `import "./..."` inside every portal works without import-path rewrites.
    if portal != "shared" {
        if let Some(js_rel) = inside.strip_prefix("js/") {
            if !js_rel.is_empty() {
                if let Some(shared_path) =
                    safe_join_relative(&state.portals_dir.join("shared").join("js"), js_rel)
                {
                    if let Some(bytes) =
                        read_confined_portal_file(&state.portals_dir, &shared_path).await
                    {
                        return make_portal_resp(
                            "x-cgs-portal-source",
                            "bundled-shared",
                            portal_fresh_cc,
                            bytes,
                        );
                    }
                }
            }
        }
    }

    // 1d. Transparent fallback & redirect for relative `learn/...` references inside scale portals
    //     (e.g. `tier_worker.js` importing `../learn/how-a-spectrum-is-made/js/stage/glcheck.js`,
    //     or relative `learn/how-a-spectrum-is-made/` story handoff links).
    if portal != "learn" && (inside == "learn" || inside.starts_with("learn/")) {
        let raw_inside = trimmed
            .split_once('/')
            .map(|(_, rest)| rest)
            .unwrap_or("learn/index.html");
        let learn_candidate = safe_join_relative(&state.portals_dir, inside);
        let is_learn_dir = if let Some(ref lp) = learn_candidate {
            if let Some(resolved_lp) = resolve_confined_path(&state.portals_dir, lp).await {
                tokio::fs::metadata(&resolved_lp)
                    .await
                    .map(|m| m.is_dir())
                    .unwrap_or(false)
            } else {
                false
            }
        } else {
            false
        };
        if is_html || is_learn_dir {
            let target_rel = if raw_inside.ends_with('/') || raw_inside.to_ascii_lowercase().ends_with(".html") {
                raw_inside.to_string()
            } else {
                format!("{raw_inside}/")
            };
            let mut headers = HeaderMap::new();
            if let Ok(loc) = HeaderValue::from_str(&format!("/portals/{target_rel}{query_suffix}")) {
                headers.insert(header::LOCATION, loc);
            }
            return (StatusCode::TEMPORARY_REDIRECT, headers).into_response();
        }
        if let Some(learn_path) = learn_candidate {
            if let Some(bytes) = read_confined_portal_file(&state.portals_dir, &learn_path).await {
                return make_portal_resp(
                    "x-cgs-portal-source",
                    "bundled-learn",
                    portal_fresh_cc,
                    bytes,
                );
            }
        }
    }

    // 2. Fallback: check local SSD cache, then fetch optional large asset from upstream with single-flight coalescing.
    //    When `CGS_AUTH_TOKEN` is configured, never perform outbound HTTPS fetches or write into
    //    `<cache_dir>/portals-fallback` on behalf of unauthenticated requests.
    if let Some(upstream_url) = resolve_portal_fallback_url(portal, inside) {
        if state.is_auth_enabled() && !state.is_request_authenticated(&req_headers) {
            return (
                StatusCode::UNAUTHORIZED,
                axum::Json(serde_json::json!({
                    "error": "Unauthorized: remote portal fallback fetch requires authentication when CGS_AUTH_TOKEN is set"
                })),
            )
                .into_response();
        }
        let fallback_root = state.cache.root().join("portals-fallback");
        if let Some(cache_path) = safe_join_relative(&fallback_root, &effective_rel) {
            let reject_html = expects_non_html_fallback_asset(inside);
            if let Ok((file, cache_header)) = fetch_and_cache_to_disk_with_opts(
                &state,
                &upstream_url,
                &cache_path,
                None,
                false,
                reject_html,
            )
            .await
            {
                let cc = if cache_header == "STALE" {
                    Some("public, max-age=300")
                } else {
                    Some(portal_fresh_cc)
                };
                let content_type = if inside.starts_with("vendor/mediapipe/")
                    && (inside.ends_with(".js") || inside.ends_with(".mjs"))
                {
                    "application/javascript; charset=utf-8"
                } else {
                    proxy_content_type(inside)
                };
                if let Ok(resp) = stream_opened_file_response(
                    file,
                    content_type,
                    cache_header,
                    cc,
                    precompressed,
                )
                .await
                {
                    return harden_proxy_response(resp);
                }
            }
        }
    }

    (StatusCode::NOT_FOUND, "Portal asset not found").into_response()
}

// =================================================================================================
// Real Hosted Sightline Catalogs, TNGS v1/v2 Binary Decoder & Voigt Component Limit Annotator
// =================================================================================================

pub const TNGS_REGISTRY_KEYS: [&str; 12] = [
    "HI", "MgII", "SiII", "CII", "SiIII", "CIII", "SiIV", "CIV", "NV", "OVI", "NeVIII", "OVII",
];
const TNGS_MAX_WEB_N: usize = 20_001;
pub(crate) const C_KMS: f64 = 299_792.458;

pub const COMP_FLAG_SAT: u32 = 1;
pub const COMP_FLAG_BOUND: u32 = 2;
pub const COMP_FLAG_MAXCOMP: u32 = 4;
pub const COMP_FLAG_POORFIT: u32 = 8;
pub const COMP_FLAG_EDGE: u32 = 16;
pub const COMP_FLAG_NOERR: u32 = 32;
pub const COMP_FLAG_DAMPED: u32 = 64;
pub const COMP_FLAG_BUDGET: u32 = 128;

const DEFAULT_COMP_KEYS: [&str; 9] = [
    "v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW",
];

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TngsLine {
    pub n: usize,
    pub u0: f64,
    pub du: f64,
    pub rest: f64,
    pub flux: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DecodedTngs {
    pub version: u8,
    pub v_sys: Option<f64>,
    pub skipped: Vec<String>,
    pub lines: HashMap<String, TngsLine>,
}

/// Maximum decompressed size (32 MiB) accepted by `decode_tngs_bytes` to prevent gzip zip-bomb OOM.
pub const MAX_DECOMPRESSED_TNGS_BYTES: usize = 32 * 1024 * 1024;

/// Decode a raw or gzip-wrapped `s/<sid>.bin` TNGS sightline binary (versions 1 and 2).
/// Matches `portals/cgm/js/fit.js::decodeTNGS` byte-for-byte, including header validation,
/// trailing-NUL key stripping, UTF-8 non-ASCII -> U+FFFD mapping, duplicate key rejection,
/// unknown key skipping, and exact EOF check.
pub fn decode_tngs_bytes(bytes: &[u8], registry_keys: Option<&[&str]>) -> Result<DecodedTngs, String> {
    let owned_raw: Vec<u8>;
    let raw: &[u8] = if bytes.len() >= 2 && bytes[0] == 0x1f && bytes[1] == 0x8b {
        let mut limited = flate2::read::GzDecoder::new(bytes)
            .take((MAX_DECOMPRESSED_TNGS_BYTES as u64).saturating_add(1));
        let mut decompressed = Vec::new();
        limited
            .read_to_end(&mut decompressed)
            .map_err(|e| format!("failed to gzip-decompress TNGS binary: {e}"))?;
        if decompressed.len() > MAX_DECOMPRESSED_TNGS_BYTES {
            return Err(format!(
                "gzip-decompressed TNGS binary exceeds maximum allowed size ({MAX_DECOMPRESSED_TNGS_BYTES} bytes)"
            ));
        }
        owned_raw = decompressed;
        &owned_raw
    } else {
        if bytes.len() > MAX_DECOMPRESSED_TNGS_BYTES {
            return Err(format!(
                "TNGS binary exceeds maximum allowed size ({MAX_DECOMPRESSED_TNGS_BYTES} bytes)"
            ));
        }
        bytes
    };

    let len = raw.len();
    if len < 8 || &raw[0..4] != b"TNGS" {
        return Err("not a TNGS sightline binary".to_string());
    }

    let reg: HashSet<&str> = match registry_keys {
        Some(keys) if !keys.is_empty() => keys.iter().copied().collect(),
        _ => TNGS_REGISTRY_KEYS.iter().copied().collect(),
    };
    let ver = raw[4];
    let nl = raw[5] as usize;
    let mut lines: HashMap<String, TngsLine> = HashMap::new();
    let mut skipped: Vec<String> = Vec::new();

    fn read_u16_le(buf: &[u8], off: usize) -> Result<u16, String> {
        let end = off
            .checked_add(2)
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        let slice = buf
            .get(off..end)
            .and_then(|s| <[u8; 2]>::try_from(s).ok())
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        Ok(u16::from_le_bytes(slice))
    }

    fn read_u32_le(buf: &[u8], off: usize) -> Result<u32, String> {
        let end = off
            .checked_add(4)
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        let slice = buf
            .get(off..end)
            .and_then(|s| <[u8; 4]>::try_from(s).ok())
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        Ok(u32::from_le_bytes(slice))
    }

    fn read_f64_le(buf: &[u8], off: usize) -> Result<f64, String> {
        let end = off
            .checked_add(8)
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        let slice = buf
            .get(off..end)
            .and_then(|s| <[u8; 8]>::try_from(s).ok())
            .ok_or_else(|| "truncated TNGS binary".to_string())?;
        Ok(f64::from_le_bytes(slice))
    }

    if ver == 1 {
        const V1_KEYS: [&str; 3] = ["OVI", "HILyb", "CIII"];
        if nl != 3 {
            return Err(format!("TNGS v1: expected 3 lines, got {nl}"));
        }
        let mut o = 8usize;
        for &k in &V1_KEYS {
            if o.checked_add(36).is_none_or(|end| end > len) {
                return Err("truncated TNGS binary".to_string());
            }
            let n = read_u32_le(raw, o)? as usize;
            let lam0 = read_f64_le(raw, o + 4)?;
            let dlg = read_f64_le(raw, o + 12)?;
            let rest = read_f64_le(raw, o + 20)?;
            o += 36;
            if !(1..=TNGS_MAX_WEB_N).contains(&n) {
                return Err(format!(
                    "TNGS v1: line {k:?} has n {n} outside 1..{TNGS_MAX_WEB_N}"
                ));
            }
            if !(lam0.is_finite() && dlg.is_finite() && rest.is_finite()) {
                return Err(format!(
                    "TNGS v1: line {k:?} has non-finite lam0, dlg or rest"
                ));
            }
            if !(rest > 0.0 && dlg > 0.0) {
                return Err(format!(
                    "TNGS v1: line {k:?} has non-positive rest ({rest}) or dlg ({dlg})"
                ));
            }
            let payload_bytes = n.checked_mul(2).ok_or_else(|| "TNGS v1 size overflow".to_string())?;
            if o.checked_add(payload_bytes).is_none_or(|end| end > len) {
                return Err("truncated TNGS binary".to_string());
            }
            let u0 = C_KMS * (lam0 / rest - 1.0);
            let du = C_KMS * dlg / rest;
            if !u0.is_finite() || !du.is_finite() || du <= 0.0 {
                return Err(format!(
                    "TNGS v1: line {k:?} produced invalid grid (u0={u0}, du={du})"
                ));
            }
            if k == "HILyb" || !reg.contains(k) {
                skipped.push(k.to_string());
            } else {
                let mut flux = Vec::with_capacity(n);
                for i in 0..n {
                    let q = read_u16_le(raw, o + 2 * i)?;
                    flux.push(f64::from(q) / 65535.0);
                }
                lines.insert(k.to_string(), TngsLine { n, u0, du, rest, flux });
            }
            o += payload_bytes;
        }
        if o != len {
            return Err("trailing bytes in TNGS binary".to_string());
        }
        return Ok(DecodedTngs {
            version: 1,
            v_sys: None,
            skipped,
            lines,
        });
    }

    if ver != 2 {
        return Err(format!("unsupported TNGS version {ver}"));
    }
    if len < 16 {
        return Err("truncated TNGS binary".to_string());
    }
    if !(1..=255).contains(&nl) {
        return Err(format!("TNGS v2: nlines {nl} outside 1..255"));
    }
    let v_sys = read_f64_le(raw, 8)?;
    if !v_sys.is_finite() {
        return Err("TNGS v2: v_sys not finite".to_string());
    }

    let mut o = 16usize;
    let mut seen: HashSet<String> = HashSet::with_capacity(nl);
    for _ in 0..nl {
        if o.checked_add(40).is_none_or(|end| end > len) {
            return Err("truncated TNGS binary".to_string());
        }
        let key_bytes = &raw[o..o + 8];
        let mut end = 8usize;
        while end > 0 && key_bytes[end - 1] == 0 {
            end -= 1;
        }
        let mut key = String::with_capacity(end);
        for &b in &key_bytes[..end] {
            if b < 128 {
                key.push(b as char);
            } else {
                key.push('\u{FFFD}');
            }
        }

        let n = read_u32_le(raw, o + 8)? as usize;
        let u0 = read_f64_le(raw, o + 16)?;
        let du = read_f64_le(raw, o + 24)?;
        let rest = read_f64_le(raw, o + 32)?;
        o += 40;

        if !seen.insert(key.clone()) {
            return Err(format!("duplicate line key {key:?} in TNGS binary"));
        }
        if !(1..=TNGS_MAX_WEB_N).contains(&n) {
            return Err(format!(
                "TNGS v2: line {key:?} has n {n} outside 1..{TNGS_MAX_WEB_N}"
            ));
        }
        if !(u0.is_finite() && du.is_finite() && rest.is_finite()) {
            return Err(format!(
                "TNGS v2: line {key:?} has a non-finite u0, du or rest"
            ));
        }
        if du <= 0.0 {
            return Err(format!("TNGS v2: line {key:?} has du {du} <= 0"));
        }
        if rest <= 0.0 {
            return Err(format!("TNGS v2: line {key:?} has non-positive rest {rest}"));
        }

        let payload_bytes = n.checked_mul(2).ok_or_else(|| "TNGS v2 size overflow".to_string())?;
        if o.checked_add(payload_bytes).is_none_or(|end| end > len) {
            return Err("truncated TNGS binary".to_string());
        }
        if !reg.contains(key.as_str()) {
            skipped.push(key);
        } else {
            let mut flux = Vec::with_capacity(n);
            for i in 0..n {
                let q = read_u16_le(raw, o + 2 * i)?;
                flux.push(f64::from(q) / 65535.0);
            }
            lines.insert(key, TngsLine { n, u0, du, rest, flux });
        }
        o += payload_bytes;
    }

    if o != len {
        return Err("trailing bytes in TNGS binary".to_string());
    }

    Ok(DecodedTngs {
        version: 2,
        v_sys: Some(v_sys),
        skipped,
        lines,
    })
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedIonSummary {
    #[serde(default)]
    pub n_comp: Option<i32>,
    #[serde(default)]
    pub min_flux: Option<f64>,
    #[serde(default)]
    pub showcase: Option<bool>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedSightlineEntry {
    pub id: String,
    #[serde(default)]
    pub orientation: String,
    #[serde(default)]
    pub b_kpc: f64,
    #[serde(default)]
    pub azimuth_deg: f64,
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    #[serde(default)]
    pub seed: Option<serde_json::Value>,
    #[serde(default)]
    pub v_sys: f64,
    #[serde(default)]
    pub source: String,
    #[serde(default)]
    pub data_version: Option<i32>,
    #[serde(default)]
    pub lines: Vec<String>,
    #[serde(default, rename = "W_kms")]
    pub w_kms: HashMap<String, Option<f64>>,
    #[serde(default, rename = "logN")]
    pub log_n: HashMap<String, Option<f64>>,
    #[serde(default, rename = "logN_aod")]
    pub log_n_aod: HashMap<String, Option<f64>>,
    #[serde(default)]
    pub ions: HashMap<String, HostedIonSummary>,
    #[serde(default)]
    pub has_components: bool,
    #[serde(default)]
    pub rank: Option<i32>,
    #[serde(default)]
    pub score: Option<f64>,
    #[serde(default)]
    pub n_showcase_ions: Option<i32>,
    #[serde(default)]
    pub star: Option<bool>,
    #[serde(default)]
    pub p0: Option<[f64; 3]>,
    #[serde(default)]
    pub p1: Option<[f64; 3]>,
    #[serde(default)]
    pub n_fit: HashMap<String, Option<i32>>,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedCatalog {
    #[serde(default)]
    pub version: Option<i32>,
    #[serde(default)]
    pub registry_tag: Option<String>,
    #[serde(default)]
    pub scoring: Option<String>,
    #[serde(default)]
    pub generation: Option<serde_json::Value>,
    #[serde(default)]
    pub galaxy: Option<serde_json::Value>,
    #[serde(default)]
    pub ions: Vec<String>,
    #[serde(default)]
    pub spectra_source: Option<serde_json::Value>,
    #[serde(default)]
    pub entries: Vec<HostedSightlineEntry>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HostedVoigtComponent {
    pub v: f64,
    pub dv: Option<f64>,
    #[serde(rename = "logN")]
    pub log_n: f64,
    #[serde(rename = "dlogN")]
    pub dlog_n: Option<f64>,
    pub b: f64,
    pub db: Option<f64>,
    pub region: i32,
    pub flag: u32,
    #[serde(rename = "EW")]
    pub ew: Option<f64>,
    #[serde(rename = "logN_lo", skip_serializing_if = "Option::is_none")]
    pub log_n_lo: Option<f64>,
    pub is_lower_limit: bool,
}

#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HostedComponentsParsed {
    pub params_tag: Option<String>,
    pub fitter: Option<String>,
    pub params: Option<serde_json::Value>,
    pub ions: HashMap<String, Vec<HostedVoigtComponent>>,
}

fn round_half_away_from_zero(x: f64, decimals: i32) -> f64 {
    let p = 10_f64.powi(decimals);
    let r = x.signum() * (x.abs() * p + 0.5).floor() / p;
    if r == 0.0 {
        0.0
    } else {
        r
    }
}

pub fn is_component_lower_limit(flag: u32) -> bool {
    (flag & COMP_FLAG_NOERR) != 0 || ((flag & COMP_FLAG_SAT) != 0 && (flag & COMP_FLAG_DAMPED) == 0)
}

fn json_as_finite_f64(v: Option<&serde_json::Value>) -> Option<f64> {
    v.and_then(|x| x.as_f64()).filter(|x| x.is_finite())
}

fn parse_single_component(
    val: &serde_json::Value,
    comp_keys: &[String],
) -> Option<HostedVoigtComponent> {
    let mut map: HashMap<&str, &serde_json::Value> = HashMap::new();
    if let Some(arr) = val.as_array() {
        for (i, k) in comp_keys.iter().enumerate() {
            if let Some(cell) = arr.get(i) {
                map.insert(k.as_str(), cell);
            }
        }
    } else {
        let obj = val.as_object()?;
        for (k, cell) in obj {
            map.insert(k.as_str(), cell);
        }
    }

    let v = json_as_finite_f64(map.get("v").copied())?;
    let log_n = json_as_finite_f64(map.get("logN").copied())?;
    let b = json_as_finite_f64(map.get("b").copied())?;
    let dv = json_as_finite_f64(map.get("dv").copied());
    let dlog_n = json_as_finite_f64(map.get("dlogN").copied());
    let db = json_as_finite_f64(map.get("db").copied());
    let ew = json_as_finite_f64(map.get("EW").copied());
    let region = map
        .get("region")
        .and_then(|x| x.as_i64())
        .unwrap_or(0) as i32;
    let flag = map
        .get("flag")
        .and_then(|x| x.as_u64())
        .unwrap_or(0) as u32;

    Some(HostedVoigtComponent {
        v,
        dv,
        log_n,
        dlog_n,
        b,
        db,
        region,
        flag,
        ew,
        log_n_lo: None,
        is_lower_limit: is_component_lower_limit(flag),
    })
}

/// Mirror of `portals/cgm/js/state.js::annotateLimits` + `shareLimits`.
/// Computes `logN_lo` (rounded half-away-from-zero to 3 decimals) for lower-limit components
/// by distributing each region's `logN_aod` minus measured components' linear `N` in proportion
/// to `10^logN`.
pub fn annotate_component_limits(
    ions: &mut HashMap<String, Vec<HostedVoigtComponent>>,
    aod_map: Option<&serde_json::Map<String, serde_json::Value>>,
) {
    let Some(aod_obj) = aod_map else {
        return;
    };

    for (ion_key, comps) in ions.iter_mut() {
        let mut reg_aod: HashMap<i32, f64> = HashMap::new();
        if let Some(ent) = aod_obj.get(ion_key).and_then(|v| v.as_array()) {
            if let Some(regions) = ent.get(1).and_then(|v| v.as_array()) {
                for g in regions {
                    if let Some(g_arr) = g.as_array() {
                        if g_arr.len() >= 4 {
                            if let (Some(reg_id), Some(aod_val)) = (
                                g_arr[0].as_i64(),
                                g_arr[3].as_f64().filter(|x| x.is_finite()),
                            ) {
                                reg_aod.insert(reg_id as i32, aod_val);
                            }
                        }
                    }
                }
            }
        }
        if reg_aod.is_empty() {
            continue;
        }

        let mut by_region: HashMap<i32, Vec<usize>> = HashMap::new();
        for (idx, c) in comps.iter().enumerate() {
            if reg_aod.contains_key(&c.region) {
                by_region.entry(c.region).or_default().push(idx);
            }
        }

        for (region_id, idxs) in by_region {
            let Some(&a_log) = reg_aod.get(&region_id) else {
                continue;
            };
            let mut m_lin = 0.0_f64;
            let mut w_lin = 0.0_f64;
            for &idx in &idxs {
                let c = &comps[idx];
                if !c.log_n.is_finite() {
                    continue;
                }
                let n_lin = 10_f64.powf(c.log_n);
                if c.is_lower_limit {
                    w_lin += n_lin;
                } else {
                    m_lin += n_lin;
                }
            }
            if w_lin <= 0.0 || !w_lin.is_finite() {
                continue;
            }
            let n_tot = 10_f64.powf(a_log);
            let pool = if n_tot - m_lin > 0.0 {
                n_tot - m_lin
            } else {
                n_tot * w_lin / (w_lin + m_lin)
            };
            if pool <= 0.0 || !pool.is_finite() {
                continue;
            }
            let lp = pool.log10();
            let lw = w_lin.log10();
            for &idx in &idxs {
                let c = &mut comps[idx];
                if c.is_lower_limit && c.log_n.is_finite() {
                    let lo = lp + c.log_n - lw;
                    if lo.is_finite() {
                        c.log_n_lo = Some(round_half_away_from_zero(lo, 3));
                    }
                }
            }
        }
    }
}

/// Extract & annotate a single sightline's components from either a full `components.json`
/// or a per-sightline slice `c/<sid>.json`.
pub fn parse_components_for_sightline(
    raw_json: &serde_json::Value,
    sid: &str,
) -> Option<HostedComponentsParsed> {
    let root = raw_json.as_object()?;
    let comp_keys: Vec<String> = root
        .get("comp_keys")
        .and_then(|v| v.as_array())
        .map(|arr| {
            arr.iter()
                .filter_map(|s| s.as_str().map(String::from))
                .collect::<Vec<_>>()
        })
        .filter(|v| !v.is_empty())
        .unwrap_or_else(|| DEFAULT_COMP_KEYS.iter().map(|s| s.to_string()).collect());

    let entry_val = root
        .get("entries")
        .and_then(|e| e.as_object())
        .and_then(|m| m.get(sid))
        .or_else(|| root.get("components"))?;
    let entry_obj = entry_val.as_object()?;

    let mut ions: HashMap<String, Vec<HostedVoigtComponent>> = HashMap::new();
    for (k, val) in entry_obj {
        if k == "aod" {
            continue;
        }
        let Some(arr) = val.as_array() else {
            continue;
        };
        let parsed: Vec<HostedVoigtComponent> = arr
            .iter()
            .filter_map(|item| parse_single_component(item, &comp_keys))
            .collect();
        ions.insert(k.clone(), parsed);
    }

    let is_single_sightline_slice = root.get("components").is_some();
    let aod_for_sid = root
        .get("aod")
        .and_then(|a| a.as_object())
        .and_then(|m| {
            m.get(sid)
                .and_then(|v| v.as_object())
                .or_else(|| is_single_sightline_slice.then_some(m))
        })
        .or_else(|| entry_obj.get("aod").and_then(|v| v.as_object()));
    annotate_component_limits(&mut ions, aod_for_sid);

    Some(HostedComponentsParsed {
        params_tag: root
            .get("params_tag")
            .and_then(|v| v.as_str())
            .map(String::from),
        fitter: root.get("fitter").and_then(|v| v.as_str()).map(String::from),
        params: root.get("params").cloned(),
        ions,
    })
}

fn is_valid_sightline_id(sid: &str) -> bool {
    !sid.is_empty()
        && sid != "."
        && sid.len() <= 128
        && !sid.contains("..")
        && !sid.contains('/')
        && !sid.contains('\\')
        && sid
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-' | b'.'))
}

pub(crate) fn normalize_hosted_base_url(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty()
        || trimmed.contains(['\0', '\r', '\n', '?', '#'])
        || trimmed.chars().any(char::is_control)
    {
        return None;
    }
    let with_slash = if trimmed.ends_with('/') {
        trimmed.to_string()
    } else {
        format!("{trimmed}/")
    };
    if let Some(confined) = confined_upstream_url(&with_slash, HF_ALLOWED_PREFIX) {
        let suffix = &confined[HF_ALLOWED_PREFIX.len()..];
        safe_join_relative(std::path::Path::new("/"), suffix)?;
        return Some(confined);
    }
    if let Some(rest) = with_slash.strip_prefix("/portals/") {
        let portal = rest.split('/').next().unwrap_or("");
        if matches!(portal, "cgm" | "icm" | "igm" | "ism") && !rest.contains('%') {
            safe_join_relative(std::path::Path::new("/"), rest)?;
            return Some(with_slash);
        }
    }
    None
}

pub(crate) async fn fetch_hosted_asset_bytes(
    state: &AppState,
    base_url: &str,
    rel_path: &str,
    max_bytes: usize,
) -> Result<(Vec<u8>, &'static str), (StatusCode, String)> {
    let rel_clean = rel_path.trim_start_matches('/');
    if rel_clean.is_empty()
        || rel_clean.ends_with('/')
        || rel_clean.contains(['?', '#', '%', '\\', '\0', '\r', '\n'])
        || rel_clean.chars().any(char::is_control)
    {
        return Err((StatusCode::BAD_REQUEST, "Invalid hosted asset path".to_string()));
    }
    let reject_html = expects_non_html_fallback_asset(rel_clean);
    if base_url.starts_with(HF_ALLOWED_PREFIX) {
        let raw_full_url = format!("{base_url}{rel_clean}");
        let full_url = confined_upstream_url(&raw_full_url, HF_ALLOWED_PREFIX)
            .filter(|u| !u.contains(['\r', '\n', '\0']) && !u.ends_with('/'))
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid hosted upstream URL".to_string()))?;
        let suffix = &full_url[HF_ALLOWED_PREFIX.len()..];
        let path_part = suffix.split(['?', '#']).next().unwrap_or("");
        let hf_cache_root = state.cache.root().join("hf");
        let cache_path = safe_join_relative(&hf_cache_root, path_part)
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid HF cache path".to_string()))?;

        let (file, cache_header) =
            fetch_and_cache_to_disk_with_opts(state, &full_url, &cache_path, None, false, reject_html)
                .await?;
        let bytes = read_file_bounded(file, max_bytes).await?;
        return Ok((bytes, cache_header));
    }

    if let Some(portal_rel_base) = base_url.strip_prefix("/portals/") {
        let effective_rel = format!("{portal_rel_base}{rel_clean}");
        let mut parts = effective_rel.splitn(2, '/');
        let portal = parts.next().unwrap_or("");
        let inside = parts.next().unwrap_or("");
        if !matches!(portal, "cgm" | "icm" | "igm" | "ism") {
            return Err((StatusCode::BAD_REQUEST, "Invalid portal".to_string()));
        }
        let local_path = safe_join_relative(&state.portals_dir, &effective_rel)
            .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid portal asset path".to_string()))?;

        if let Some(bytes) =
            read_confined_portal_file_bounded(&state.portals_dir, &local_path, max_bytes).await?
        {
            return Ok((bytes, "BUNDLED"));
        }

        if let Some(upstream_url) = resolve_portal_fallback_url(portal, inside) {
            let fallback_root = state.cache.root().join("portals-fallback");
            let cache_path = safe_join_relative(&fallback_root, &effective_rel)
                .ok_or_else(|| (StatusCode::BAD_REQUEST, "Invalid fallback cache path".to_string()))?;
            if let Ok((file, cache_header)) = fetch_and_cache_to_disk_with_opts(
                state,
                &upstream_url,
                &cache_path,
                None,
                false,
                reject_html,
            )
            .await
            {
                let bytes = read_file_bounded(file, max_bytes).await?;
                return Ok((bytes, cache_header));
            }
        }
        return Err((StatusCode::NOT_FOUND, format!("Portal asset not found: {effective_rel}")));
    }

    Err((StatusCode::BAD_REQUEST, "Unsupported base_url".to_string()))
}

#[derive(Debug, Deserialize)]
pub(crate) struct HostedCatalogQuery {
    base_url: String,
}

fn compute_hosted_spectrum_etag(
    base_url: &str,
    sid: &str,
    cat_bytes: &[u8],
    bin_bytes: &[u8],
    comp_source: Option<(&str, &[u8])>,
) -> String {
    let cat_hash = cgs_core::derived_cache::sha256_hex(cat_bytes);
    let bin_hash = cgs_core::derived_cache::sha256_hex(bin_bytes);
    let (comp_tag, comp_hash) = match comp_source {
        Some((tag, bytes)) => (tag, cgs_core::derived_cache::sha256_hex(bytes)),
        None => ("none", String::new()),
    };
    let composite = format!(
        "v1:{base_url}:{sid}:{cat_hash}:{bin_hash}:{comp_tag}:{comp_hash}"
    );
    crate::compute_sha256_etag(composite.as_bytes())
}

pub(crate) async fn hosted_catalog_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(q): Query<HostedCatalogQuery>,
) -> Response {
    let Some(base_url) = normalize_hosted_base_url(&q.base_url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid hosted base_url" })),
        )
            .into_response();
    };
    match fetch_hosted_asset_bytes(&state, &base_url, "catalog.json", MAX_HOSTED_JSON_ASSET_BYTES)
        .await
    {
        Ok((bytes, cache_status)) => match serde_json::from_slice::<HostedCatalog>(&bytes) {
            Ok(catalog) => {
                let etag = crate::compute_sha256_etag(&bytes);
                let cache_control = match cache_status {
                    "STALE" => "public, max-age=300",
                    "BUNDLED" => "public, max-age=3600",
                    _ => "no-cache",
                };
                if crate::if_none_match_matches(&req_headers, &etag) {
                    return crate::not_modified_response(&etag, cache_control);
                }
                let mut headers = HeaderMap::new();
                headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
                headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
                if let Ok(val) = HeaderValue::from_str(&etag) {
                    headers.insert(header::ETAG, val);
                }
                (StatusCode::OK, headers, Json(catalog)).into_response()
            }
            Err(e) => (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Invalid catalog.json: {e}") })),
            )
                .into_response(),
        },
        Err((status, msg)) => (status, Json(serde_json::json!({ "error": msg }))).into_response(),
    }
}

#[derive(Debug, Deserialize)]
pub(crate) struct HostedSpectrumQuery {
    base_url: String,
    #[serde(default)]
    sid: Option<String>,
    #[serde(default)]
    impact_b: Option<f64>,
    #[serde(default)]
    azimuth_deg: Option<f64>,
    #[serde(default)]
    inclination_deg: Option<f64>,
    #[serde(default)]
    half_box_kpc: Option<f64>,
}

#[derive(Debug, Serialize)]
struct HostedSpectrumResponse {
    provenance: String,
    cache_status: &'static str,
    sid: String,
    entry: HostedSightlineEntry,
    v_sys: f64,
    tngs_version: u8,
    skipped_lines: Vec<String>,
    lines: HashMap<String, TngsLine>,
    components: Option<HostedComponentsParsed>,
}

fn derive_hosted_provenance(catalog: &HostedCatalog, base_url: &str) -> String {
    let source_kind = if base_url.starts_with("/portals/") {
        "Bundled Portal"
    } else {
        "HF SSD"
    };
    let pick_str = |val: Option<&serde_json::Value>, keys: &[&str]| -> Option<String> {
        let v = val?;
        if let Some(s) = v.as_str().map(str::trim).filter(|s| !s.is_empty()) {
            return Some(s.to_string());
        }
        let obj = v.as_object()?;
        for k in keys {
            if let Some(s) = obj
                .get(*k)
                .and_then(|x| x.as_str())
                .map(str::trim)
                .filter(|s| !s.is_empty())
            {
                return Some(s.to_string());
            }
        }
        None
    };

    if let Some(explicit) = pick_str(
        catalog.spectra_source.as_ref(),
        &["provenance", "label", "description"],
    )
    .or_else(|| pick_str(catalog.generation.as_ref(), &["provenance", "label"]))
    {
        return format!("{explicit} ({source_kind})");
    }

    let sim = pick_str(catalog.galaxy.as_ref(), &["simulation", "suite", "name"])
        .or_else(|| pick_str(catalog.generation.as_ref(), &["simulation", "code"]))
        .or_else(|| pick_str(catalog.spectra_source.as_ref(), &["simulation", "source", "code"]));
    let cloudy = pick_str(
        catalog.generation.as_ref(),
        &["cloudy_version", "ionization_model", "cloudy"],
    )
    .or_else(|| {
        pick_str(
            catalog.spectra_source.as_ref(),
            &["cloudy_version", "ionization_model"],
        )
    });

    match (sim, cloudy) {
        (Some(s), Some(c)) => format!("{s} · {c} ({source_kind})"),
        (Some(s), None) => format!("{s} ({source_kind})"),
        (None, Some(c)) => format!("Hosted Atlas · {c} ({source_kind})"),
        (None, None) => format!("Hosted Atlas ({source_kind})"),
    }
}

/// Maximum accepted normalized impact parameter `b / half_box` for hosted spectrum lookup.
const MAX_HOSTED_SPECTRUM_IMPACT_B: f64 = 5.0;

fn select_hosted_entry<'a>(
    catalog: &'a HostedCatalog,
    requested_sid: Option<&str>,
    impact_b: Option<f64>,
    azimuth_deg: Option<f64>,
    inclination_deg: Option<f64>,
    requested_half_box_kpc: Option<f64>,
) -> Option<&'a HostedSightlineEntry> {
    if catalog.entries.is_empty() {
        return None;
    }
    if let Some(sid) = requested_sid.map(str::trim).filter(|s| !s.is_empty()) {
        return catalog.entries.iter().find(|e| e.id == sid);
    }

    let half_box_kpc = requested_half_box_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .or_else(|| {
            catalog.galaxy.as_ref().and_then(|g| {
                g.get("half_box_kpc")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or_else(|| {
                        g.get("box_size_kpc")
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .map(|b| b * 0.5)
                    })
                    .or_else(|| {
                        g.get("box_kpc")
                            .and_then(|v| v.as_f64())
                            .filter(|v| v.is_finite() && *v > 0.0)
                            .map(|b| b * 0.5)
                    })
                    .or_else(|| {
                        let is_icm_cluster = g
                            .get("subhalo_id")
                            .and_then(|v| v.as_str())
                            .is_some_and(|s| s.starts_with("tngc_") || s.starts_with("simba100_c"))
                            || g.get("sim")
                                .and_then(|v| v.as_str())
                                .is_some_and(|s| s.eq_ignore_ascii_case("TNG-Cluster"));
                        if is_icm_cluster {
                            Some(4000.0)
                        } else {
                            g.get("R200c_kpc")
                                .and_then(|v| v.as_f64())
                                .filter(|v| v.is_finite() && *v > 0.0)
                        }
                    })
            })
        })
        .unwrap_or(246.4);

    if let Some(target_b) = impact_b.filter(|x| x.is_finite()) {
        let target_az = azimuth_deg.filter(|x| x.is_finite()).unwrap_or(0.0);
        let target_inc = inclination_deg.filter(|x| x.is_finite());
        return catalog.entries.iter().min_by(|a, b| {
            let score_of = |e: &HostedSightlineEntry| -> f64 {
                if !e.b_kpc.is_finite()
                    || !e.azimuth_deg.is_finite()
                    || e.inclination_deg.is_some_and(|x| !x.is_finite())
                {
                    return f64::INFINITY;
                }
                let rho = e.b_kpc / half_box_kpc.max(1e-6);
                let db = (rho - target_b).abs() / 0.05;
                let daz = (((e.azimuth_deg - target_az + 540.0).rem_euclid(360.0)) - 180.0).abs() / 30.0;
                let dinc = match (target_inc, e.inclination_deg) {
                    (Some(ti), Some(ei)) => (ti - ei).abs() / 30.0 * 0.6,
                    _ => 0.0,
                };
                let score = db + daz + dinc;
                if score.is_finite() { score } else { f64::INFINITY }
            };
            score_of(a)
                .total_cmp(&score_of(b))
                .then_with(|| a.id.cmp(&b.id))
        });
    }

    // Default showcase selection: prioritize starred / showcase / low-rank entries with components
    catalog.entries.iter().max_by(|a, b| {
        let key = |e: &HostedSightlineEntry| {
            (
                i32::from(e.star.unwrap_or(false)),
                e.n_showcase_ions.unwrap_or(0),
                i32::from(e.has_components),
                -(e.rank.unwrap_or(1_000_000)),
            )
        };
        key(a).cmp(&key(b)).then_with(|| b.id.cmp(&a.id))
    })
}

pub(crate) async fn hosted_spectrum_handler(
    State(state): State<AppState>,
    req_headers: HeaderMap,
    Query(q): Query<HostedSpectrumQuery>,
) -> Response {
    let Some(base_url) = normalize_hosted_base_url(&q.base_url) else {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid hosted base_url" })),
        )
            .into_response();
    };

    if let Some(raw_sid) = q.sid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !is_valid_sightline_id(raw_sid) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": "Invalid sightline ID parameter 'sid'" })),
            )
                .into_response();
        }
    }
    if let Some(b) = q.impact_b {
        if !b.is_finite() || b < 0.0 || b > MAX_HOSTED_SPECTRUM_IMPACT_B {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("impact_b must be a finite number in [0, {MAX_HOSTED_SPECTRUM_IMPACT_B}], got {b}")
                })),
            )
                .into_response();
        }
    }
    if let Some(az) = q.azimuth_deg {
        if !az.is_finite() || !(-360.0..=360.0).contains(&az) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("azimuth_deg must be a finite angle in [-360, 360], got {az}")
                })),
            )
                .into_response();
        }
    }
    if let Some(inc) = q.inclination_deg {
        if !inc.is_finite() || !(-180.0..=180.0).contains(&inc) {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({
                    "error": format!("inclination_deg must be a finite angle in [-180, 180], got {inc}")
                })),
            )
                .into_response();
        }
    }
    if let Some(hb) = q.half_box_kpc {
        if !hb.is_finite() || hb <= 0.0 {
            return (
                StatusCode::BAD_REQUEST,
                Json(serde_json::json!({ "error": format!("half_box_kpc must be a finite positive number, got {hb}") })),
            )
                .into_response();
        }
    }

    let (cat_bytes, cat_cache) = match fetch_hosted_asset_bytes(
        &state,
        &base_url,
        "catalog.json",
        MAX_HOSTED_JSON_ASSET_BYTES,
    )
    .await
    {
        Ok(v) => v,
        Err((st, msg)) => return (st, Json(serde_json::json!({ "error": msg }))).into_response(),
    };
    let catalog: HostedCatalog = match serde_json::from_slice(&cat_bytes) {
        Ok(c) => c,
        Err(e) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Invalid catalog.json: {e}") })),
            )
                .into_response();
        }
    };

    let resolved_half_box_kpc = q.half_box_kpc.or_else(|| {
        let lower_base = base_url.to_ascii_lowercase();
        let has_explicit_box = catalog.galaxy.as_ref().is_some_and(|g| {
            g.get("half_box_kpc").and_then(|v| v.as_f64()).is_some_and(|v| v.is_finite() && v > 0.0)
                || g.get("box_size_kpc").and_then(|v| v.as_f64()).is_some_and(|v| v.is_finite() && v > 0.0)
                || g.get("box_kpc").and_then(|v| v.as_f64()).is_some_and(|v| v.is_finite() && v > 0.0)
        });
        if !has_explicit_box && (lower_base.contains("/icm/") || lower_base.contains("icm-atlas")) {
            Some(4000.0)
        } else {
            None
        }
    });

    let Some(entry) = select_hosted_entry(
        &catalog,
        q.sid.as_deref(),
        q.impact_b,
        q.azimuth_deg,
        q.inclination_deg,
        resolved_half_box_kpc,
    )
    .cloned()
    else {
        let msg = match q.sid.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            Some(sid) => format!(
                "Sightline '{}' not found in catalog",
                crate::api_helpers::truncate_error_value(sid, 64)
            ),
            None => "Catalog has no sightline entries".to_string(),
        };
        return (
            StatusCode::NOT_FOUND,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response();
    };

    if !is_valid_sightline_id(&entry.id) {
        return (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": "Invalid sightline ID in catalog" })),
        )
            .into_response();
    }

    let bin_rel = format!("s/{}.bin", entry.id);
    let (bin_bytes, bin_cache) = match fetch_hosted_asset_bytes(
        &state,
        &base_url,
        &bin_rel,
        MAX_DECOMPRESSED_TNGS_BYTES,
    )
    .await
    {
        Ok(v) => v,
        Err((st, msg)) => return (st, Json(serde_json::json!({ "error": msg }))).into_response(),
    };

    // Try lightweight per-sightline slice `c/<sid>.json` first, then fall back to `components.json`
    let slice_rel = format!("c/{}.json", entry.id);
    let (comp_raw, comp_cache, comp_degraded) = match fetch_hosted_asset_bytes(
        &state,
        &base_url,
        &slice_rel,
        MAX_HOSTED_JSON_ASSET_BYTES,
    )
    .await
    {
        Ok((bytes, c)) => (Some(("slice", bytes)), Some(c), false),
        Err((st1, _)) => match fetch_hosted_asset_bytes(
            &state,
            &base_url,
            "components.json",
            MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await
        {
            Ok((bytes, c)) => (Some(("full", bytes)), Some(c), false),
            Err((st2, _)) => (
                None,
                None,
                entry.has_components
                    || st1 != StatusCode::NOT_FOUND
                    || st2 != StatusCode::NOT_FOUND,
            ),
        },
    };

    let cache_status =
        if bin_cache == "STALE" || cat_cache == "STALE" || comp_cache == Some("STALE") {
            "STALE"
        } else if bin_cache == "HIT" || cat_cache == "HIT" {
            "HIT"
        } else {
            bin_cache
        };
    let cache_control = if comp_degraded {
        "no-cache"
    } else if cache_status == "STALE" {
        "public, max-age=300"
    } else {
        "public, max-age=86400"
    };
    let etag = compute_hosted_spectrum_etag(
        &base_url,
        &entry.id,
        &cat_bytes,
        &bin_bytes,
        comp_raw.as_ref().map(|(tag, bytes)| (*tag, bytes.as_slice())),
    );
    if crate::if_none_match_matches(&req_headers, &etag) {
        return crate::not_modified_response(&etag, cache_control);
    }

    let keys_owned: Vec<String> = if catalog.ions.is_empty() {
        TNGS_REGISTRY_KEYS.iter().map(|s| (*s).to_string()).collect()
    } else {
        catalog.ions.clone()
    };
    let decoded = match tokio::task::spawn_blocking(move || {
        let key_refs: Vec<&str> = keys_owned.iter().map(String::as_str).collect();
        decode_tngs_bytes(&bin_bytes, Some(&key_refs))
    })
    .await
    {
        Ok(Ok(d)) => d,
        Ok(Err(e)) => {
            return (
                StatusCode::BAD_GATEWAY,
                Json(serde_json::json!({ "error": format!("Failed decoding {bin_rel}: {e}") })),
            )
                .into_response();
        }
        Err(e) => {
            return (
                StatusCode::INTERNAL_SERVER_ERROR,
                Json(serde_json::json!({ "error": format!("TNGS decode task failed: {e}") })),
            )
                .into_response();
        }
    };

    let components = comp_raw.and_then(|(_, bytes)| {
        serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| parse_components_for_sightline(&v, &entry.id))
    });

    let v_sys = decoded.v_sys.unwrap_or(entry.v_sys);

    let mut headers = HeaderMap::new();
    headers.insert("x-cgs-cache", HeaderValue::from_static(cache_status));
    headers.insert(header::CACHE_CONTROL, HeaderValue::from_static(cache_control));
    if let Ok(val) = HeaderValue::from_str(&etag) {
        headers.insert(header::ETAG, val);
    }
    let payload = HostedSpectrumResponse {
        provenance: derive_hosted_provenance(&catalog, &base_url),
        cache_status,
        sid: entry.id.clone(),
        entry,
        v_sys,
        tngs_version: decoded.version,
        skipped_lines: decoded.skipped,
        lines: decoded.lines,
        components,
    };
    (StatusCode::OK, headers, Json(payload)).into_response()
}

fn guess_content_type(path: &str) -> &'static str {
    let lower = path.to_ascii_lowercase();
    if lower.ends_with(".html") || lower.ends_with(".htm") {
        "text/html; charset=utf-8"
    } else if lower.ends_with(".js") || lower.ends_with(".mjs") {
        "application/javascript; charset=utf-8"
    } else if lower.ends_with(".css") {
        "text/css; charset=utf-8"
    } else if lower.ends_with(".json") || lower.ends_with(".webmanifest") {
        "application/json"
    } else if lower.ends_with(".wasm") {
        "application/wasm"
    } else if lower.ends_with(".svg") {
        "image/svg+xml"
    } else if lower.ends_with(".png") {
        "image/png"
    } else if lower.ends_with(".webp") {
        "image/webp"
    } else if lower.ends_with(".jpg") || lower.ends_with(".jpeg") {
        "image/jpeg"
    } else if lower.ends_with(".ico") {
        "image/x-icon"
    } else if lower.ends_with(".woff2") {
        "font/woff2"
    } else if lower.ends_with(".woff") {
        "font/woff"
    } else if lower.ends_with(".ttf") {
        "font/ttf"
    } else if lower.ends_with(".mp3") {
        "audio/mpeg"
    } else if lower.ends_with(".m4a") || lower.ends_with(".mp4") {
        "audio/mp4"
    } else if lower.ends_with(".wav") {
        "audio/wav"
    } else if lower.ends_with(".ogg") {
        "audio/ogg"
    } else if lower.ends_with(".vtt") {
        "text/vtt; charset=utf-8"
    } else if lower.ends_with(".csv") {
        "text/csv"
    } else {
        "application/octet-stream"
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::io::{AsyncReadExt, AsyncWriteExt};

    /// Serve one raw HTTP response and return its URL.
    async fn one_shot(head: &'static str, body: &'static [u8]) -> String {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            let (mut sock, _) = listener.accept().await.unwrap();
            let mut req = [0u8; 1024];
            let _ = sock.read(&mut req).await;
            let _ = sock.write_all(head.as_bytes()).await;
            let _ = sock.write_all(body).await;
        });
        format!("http://{addr}/")
    }

    #[tokio::test]
    async fn upstream_body_over_cap_is_refused_before_buffering() {
        // Claims 1 TB; must be rejected from the header, not allocated.
        let url = one_shot("HTTP/1.1 200 OK\r\nContent-Length: 1000000000000\r\n\r\n", b"").await;
        let resp = reqwest::get(&url).await.unwrap();
        assert!(matches!(read_body_capped(resp).await, Err(BodyError::TooLarge)));

        let url = one_shot("HTTP/1.1 200 OK\r\nContent-Length: 5\r\n\r\n", b"hello").await;
        let resp = reqwest::get(&url).await.unwrap();
        assert_eq!(read_body_capped(resp).await.unwrap(), &b"hello"[..]);
    }

    #[tokio::test]
    async fn chunked_body_without_length_is_capped_while_streaming() {
        const HEAD: &str = "HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n";
        const BODY: &[u8] = b"6\r\nhello \r\n5\r\nworld\r\n0\r\n\r\n";
        let resp = reqwest::get(&one_shot(HEAD, BODY).await).await.unwrap();
        assert_eq!(resp.content_length(), None);
        assert!(matches!(read_body_limited(resp, 8).await, Err(BodyError::TooLarge)));

        let resp = reqwest::get(&one_shot(HEAD, BODY).await).await.unwrap();
        assert_eq!(read_body_limited(resp, 64).await.unwrap(), &b"hello world"[..]);
    }

    #[test]
    fn normalize_hosted_base_url_rejects_encoded_traversal_and_off_prefix() {
        assert_eq!(
            normalize_hosted_base_url(
                "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main"
            ),
            Some(
                "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/"
                    .to_string()
            )
        );
        assert_eq!(
            normalize_hosted_base_url("/portals/cgm/data"),
            Some("/portals/cgm/data/".to_string())
        );

        for bad in [
            // Encoded and double-encoded traversal escapes
            "https://huggingface.co/datasets/tanmay-starslab/%2e%2e/attacker/repo/resolve/main",
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/%2e%2e/%2e%2e/attacker/repo",
            "https://huggingface.co/datasets/tanmay-starslab/%252e%252e/attacker/repo",
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/..\\..\\attacker",
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/../other-repo",
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas?foo=bar",
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas#frag",
            // Off-prefix and wrong-scheme URLs
            "https://huggingface.co/datasets/other-user/cgm-atlas/resolve/main",
            "https://huggingface.co/datasets/tanmay-starslab-evil/cgm-atlas/resolve/main",
            "http://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main",
            "https://evil.example/datasets/tanmay-starslab/cgm-atlas/resolve/main",
            "http://169.254.169.254/latest/meta-data/",
            // Portal path traversal
            "/portals/cgm/%2e%2e/secret",
            "/portals/unknown/data",
        ] {
            assert_eq!(
                normalize_hosted_base_url(bad),
                None,
                "expected normalize_hosted_base_url to reject {bad}"
            );
        }
    }

    #[tokio::test]
    async fn fetch_hosted_asset_bytes_rejects_encoded_traversal_and_off_prefix() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-hosted-ssrf-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&tmp);
        let state = AppState::new(&tmp, &tmp);

        // Encoded traversal in base_url
        let err = fetch_hosted_asset_bytes(
            &state,
            "https://huggingface.co/datasets/tanmay-starslab/%2e%2e/attacker/repo/resolve/main/",
            "catalog.json",
            MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await
        .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);

        // Encoded traversal in rel_path
        let err = fetch_hosted_asset_bytes(
            &state,
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/",
            "%2e%2e/%2e%2e/%2e%2e/attacker/secret.json",
            MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await
        .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);

        // Off-prefix URL
        let err = fetch_hosted_asset_bytes(
            &state,
            "https://evil.example/datasets/tanmay-starslab/cgm-atlas/",
            "catalog.json",
            MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await
        .unwrap_err();
        assert_eq!(err.0, StatusCode::BAD_REQUEST);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn hosted_redirect_policy_blocks_arbitrary_cross_host_and_downgrades() {
        let hf = reqwest::Url::parse(
            "https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json",
        )
        .unwrap();
        let hf_same = reqwest::Url::parse("https://huggingface.co/other/path").unwrap();
        let hf_cdn = reqwest::Url::parse("https://cas-bridge.xethub.hf.co/blob/123").unwrap();
        let hf_lfs = reqwest::Url::parse("https://cdn-lfs.huggingface.co/blob/123").unwrap();
        assert!(is_allowed_hosted_redirect(&hf, &hf_same));
        assert!(is_allowed_hosted_redirect(&hf, &hf_cdn));
        assert!(is_allowed_hosted_redirect(&hf, &hf_lfs));

        let portal = reqwest::Url::parse("https://galaxies.tanmaysingh.uk/data/catalog.json").unwrap();
        let portal_same = reqwest::Url::parse("https://galaxies.tanmaysingh.uk/data/v2/catalog.json").unwrap();
        assert!(is_allowed_hosted_redirect(&portal, &portal_same));
        // Non-HF portal cannot redirect to HF or any other host
        assert!(!is_allowed_hosted_redirect(&portal, &hf_cdn));

        for blocked in [
            "https://evil.example/pwn",
            "https://huggingface.co.evil.example/pwn",
            "http://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json",
            "https://huggingface.co:8443/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json",
            "https://169.254.169.254/latest/meta-data/",
            "https://127.0.0.1/admin",
            "https://[::1]/admin",
            "https://localhost/admin",
        ] {
            let next = reqwest::Url::parse(blocked).unwrap();
            assert!(
                !is_allowed_hosted_redirect(&hf, &next),
                "expected redirect to {blocked} to be blocked"
            );
        }
    }

    #[tokio::test]
    async fn hosted_http_client_refuses_cross_host_redirect() {
        let url = one_shot(
            "HTTP/1.1 302 Found\r\nLocation: https://evil.example/secret\r\nContent-Length: 0\r\n\r\n",
            b"",
        )
        .await;
        let client = build_hosted_http_client();
        let err = client.get(&url).send().await.unwrap_err();
        assert!(
            err.is_redirect(),
            "expected redirect error from hosted_http_client, got: {err}"
        );
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn portals_asset_handler_blocks_symlink_escape_outside_portals_dir() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-portal-symlink-test-{uniq}"));
        let portals_dir = root.join("portals");
        let cgm_dir = portals_dir.join("cgm");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&cgm_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let secret_file = outside_dir.join("secret.txt");
        std::fs::write(&secret_file, b"TOP_SECRET_OUTSIDE_PORTALS").unwrap();
        std::fs::write(cgm_dir.join("ok.txt"), b"SAFE_PORTAL_CONTENT").unwrap();
        std::os::unix::fs::symlink(&secret_file, cgm_dir.join("escape.txt")).unwrap();

        let state = crate::AppState::new(root.join("ui"), root.join("cache"))
            .with_portals_dir(&portals_dir);
        let app = crate::build_router(state);

        // 1. Legitimate bundled asset succeeds
        let ok_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/ok.txt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        let ok_body = ok_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&ok_body[..], b"SAFE_PORTAL_CONTENT");

        // 2. Symlink escaping portals_dir is blocked with 403 Forbidden and never leaks secret
        let esc_resp = app
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/escape.txt")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(esc_resp.status(), StatusCode::FORBIDDEN);
        let esc_body = esc_resp.into_body().collect().await.unwrap().to_bytes();
        assert!(
            !String::from_utf8_lossy(&esc_body).contains("TOP_SECRET_OUTSIDE_PORTALS"),
            "symlink escape leaked outside file"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn verify_open_file_confined_rejects_handle_outside_portals_base() {
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-portal-fd-confine-{uniq}"));
        let portals_dir = root.join("portals");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&portals_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let inside_file = portals_dir.join("ok.txt");
        let outside_file = outside_dir.join("secret.txt");
        std::fs::write(&inside_file, b"INSIDE").unwrap();
        std::fs::write(&outside_file, b"OUTSIDE").unwrap();

        let canonical_base = tokio::fs::canonicalize(&portals_dir).await.unwrap();
        let canonical_inside = tokio::fs::canonicalize(&inside_file).await.unwrap();

        let ok_handle = tokio::fs::File::open(&canonical_inside).await.unwrap();
        assert!(
            verify_open_file_confined(&ok_handle, &canonical_base, &canonical_inside).await,
            "in-tree open file handle must be accepted"
        );

        // Simulate a TOCTOU swap where the opened fd actually points to an outside file
        // even though the previously validated path was inside canonical_base.
        let escaped_handle = tokio::fs::File::open(&outside_file).await.unwrap();
        assert!(
            !verify_open_file_confined(&escaped_handle, &canonical_base, &canonical_inside).await,
            "open file handle pointing outside portals_dir must be rejected"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn body_error_too_large_settles_half_open_circuit_permit_as_success() {
        let t0 = std::time::Instant::now();
        let cb = cache::CircuitBreakerRegistry::new(2, Duration::from_secs(30));
        let host = "huggingface.co";
        cb.record_failure_at(host, t0);
        cb.record_failure_at(host, t0 + Duration::from_secs(1));
        let t_probe = t0 + Duration::from_secs(32);
        let permit = cb.allow_request_at(host, t_probe).expect("half-open probe permitted");
        BodyError::TooLarge.record(permit);
        assert_eq!(cb.state_at(host, t_probe), cache::CircuitState::Closed);
        assert!(cb.allow_request_at(host, t_probe).is_some());
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn fetch_hosted_asset_bytes_and_favicon_block_symlink_escape() {
        use axum::{body::Body, http::Request};
        use http_body_util::BodyExt;
        use std::os::unix::fs::symlink;
        use tower::ServiceExt;

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-hosted-symlink-escape-{uniq}"));
        let portals_dir = root.join("portals");
        let cgm_dir = portals_dir.join("cgm");
        let cgm_data_dir = cgm_dir.join("data");
        let outside_dir = root.join("outside");
        let cache_dir = root.join("cache");
        std::fs::create_dir_all(&cgm_data_dir).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let secret = outside_dir.join("secret.txt");
        std::fs::write(&secret, b"SUPER_SECRET_HOST_DATA").unwrap();
        symlink(&secret, cgm_dir.join("favicon.ico")).unwrap();
        symlink(&secret, cgm_data_dir.join("escape.json")).unwrap();

        let mut state = AppState::new(root.join("ui"), cache_dir);
        state.portals_dir = portals_dir;

        // 1. fetch_hosted_asset_bytes must NOT follow symlinks outside portals_dir
        let fetch_res = fetch_hosted_asset_bytes(
            &state,
            "/portals/cgm/",
            "data/escape.json",
            MAX_HOSTED_JSON_ASSET_BYTES,
        )
        .await;
        assert!(
            fetch_res.is_err(),
            "fetch_hosted_asset_bytes must block symlink escape outside portals_dir"
        );

        // 2. /portals/favicon.ico fast-path must NOT follow symlinks outside portals_dir
        let app = crate::build_router(state);
        let fav_resp = app
            .oneshot(
                Request::builder()
                    .uri("/portals/favicon.ico")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_ne!(fav_resp.status(), StatusCode::OK);
        let fav_body = fav_resp.into_body().collect().await.unwrap().to_bytes();
        assert!(
            !String::from_utf8_lossy(&fav_body).contains("SUPER_SECRET_HOST_DATA"),
            "favicon fast-path leaked outside symlink target"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn decode_tngs_bytes_rejects_gzip_zip_bomb_above_decompressed_cap() {
        use std::io::Write;
        // Compress (MAX_DECOMPRESSED_TNGS_BYTES + 4096) zero bytes into a tiny gzip stream
        // (~32 KiB compressed) and verify decode_tngs_bytes rejects it cleanly via Read::take cap.
        let mut encoder = flate2::write::GzEncoder::new(Vec::new(), flate2::Compression::fast());
        let chunk = vec![0u8; 64 * 1024];
        let target = MAX_DECOMPRESSED_TNGS_BYTES + 4096;
        let mut written = 0usize;
        while written < target {
            let n = (target - written).min(chunk.len());
            encoder.write_all(&chunk[..n]).unwrap();
            written += n;
        }
        let compressed = encoder.finish().unwrap();
        assert!(
            compressed.len() < 1024 * 1024,
            "compressed bomb should be small (<1 MiB), got {} bytes",
            compressed.len()
        );

        let err = decode_tngs_bytes(&compressed, None).unwrap_err();
        assert!(
            err.contains("exceeds maximum allowed size"),
            "expected decompressed size cap error, got: {err}"
        );
    }

    #[tokio::test]
    async fn hf_stream_response_to_disk_cache_streams_and_enforces_cap() {
        use axum::{routing::get, Router};

        let app = Router::new()
            .route("/ok", get(|| async { "chunked-payload-data-0123456789" }))
            .route("/big", get(|| async { "0123456789abcdef0123456789abcdef" }));

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-hf-stream-disk-{uniq}"));
        let cache = Arc::new(DiskCache::new(&root));
        let client = reqwest::Client::new();

        // 1. Streaming within cap writes atomically and leaves no .tmp files
        let dest = root.join("cgm").join("cube.bin");
        let resp = client.get(format!("http://{addr}/ok")).send().await.unwrap();
        let n = stream_response_to_disk_cache(&cache, &dest, resp, 1024)
            .await
            .expect("stream within cap must succeed");
        assert_eq!(n as usize, b"chunked-payload-data-0123456789".len());
        assert_eq!(std::fs::read(&dest).unwrap(), b"chunked-payload-data-0123456789");

        // 2. Streaming over cap fails with TooLarge and cleans up any temp file
        let big_dest = root.join("cgm").join("too_big.bin");
        let big_resp = client.get(format!("http://{addr}/big")).send().await.unwrap();
        assert!(matches!(
            stream_response_to_disk_cache(&cache, &big_dest, big_resp, 16).await,
            Err(BodyError::TooLarge)
        ));
        assert!(!big_dest.exists());
        let leftover_tmps: Vec<_> = std::fs::read_dir(root.join("cgm"))
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftover_tmps.is_empty(), "temp files must be cleaned up on error");

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn hf_cache_hit_streams_from_disk_with_content_length() {
        use http_body_util::BodyExt;

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-hf-stream-hit-{uniq}"));
        std::fs::create_dir_all(&root).unwrap();
        let cached = root.join("sample.bin");
        let payload = vec![0xAB_u8; 128 * 1024 + 17];
        std::fs::write(&cached, &payload).unwrap();

        let resp = stream_cached_file_response(
            &cached,
            "application/octet-stream",
            "HIT",
            Some("public, max-age=86400"),
        )
        .await
        .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(resp.headers().get("x-cgs-cache").unwrap(), "HIT");
        assert_eq!(
            resp.headers().get(header::CONTENT_LENGTH).unwrap(),
            &payload.len().to_string()
        );
        let streamed = resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&streamed[..], &payload[..]);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn hf_download_coordinator_singleflight_deduplicates_and_caps_concurrency() {
        use axum::{routing::get, Router};
        use std::sync::atomic::AtomicUsize;

        let upstream_hits = Arc::new(AtomicUsize::new(0));
        let hits_for_route = Arc::clone(&upstream_hits);
        let app = Router::new().route(
            "/cube.bin",
            get(move || {
                let hits = Arc::clone(&hits_for_route);
                async move {
                    hits.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    "SINGLEFLIGHT_CUBE_PAYLOAD"
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-hf-singleflight-{uniq}"));
        let state = AppState::new(root.join("ui"), root.join("cache"));
        let url = format!("http://{addr}/cube.bin");
        let cache_path = root.join("cache").join("hf").join("cube.bin");

        let mut handles = Vec::new();
        for _ in 0..6 {
            let st = state.clone();
            let u = url.clone();
            let p = cache_path.clone();
            handles.push(tokio::spawn(async move {
                fetch_and_cache_to_disk(&st, &u, &p, None).await
            }));
        }

        let mut misses = 0usize;
        let mut hits = 0usize;
        for h in handles {
            let (mut file, hdr) = h.await.unwrap().unwrap();
            let mut body = Vec::new();
            file.read_to_end(&mut body).await.unwrap();
            assert_eq!(body, b"SINGLEFLIGHT_CUBE_PAYLOAD");
            match hdr {
                "MISS" => misses += 1,
                "HIT" => hits += 1,
                other => panic!("unexpected cache header: {other}"),
            }
        }
        assert_eq!(
            upstream_hits.load(Ordering::SeqCst),
            1,
            "singleflight must coalesce 6 concurrent downloads into 1 upstream fetch"
        );
        assert_eq!(misses, 1);
        assert_eq!(hits, 5);
        assert_eq!(
            std::fs::read(&cache_path).unwrap(),
            b"SINGLEFLIGHT_CUBE_PAYLOAD"
        );

        // Concurrency semaphore cap verification
        let coord = HfDownloadCoordinator::with_max_concurrent(2);
        let p1 = coord.acquire_download_permit().await.unwrap();
        let p2 = coord.acquire_download_permit().await.unwrap();
        assert!(
            tokio::time::timeout(Duration::from_millis(30), coord.acquire_download_permit())
                .await
                .is_err(),
            "third concurrent download must wait while 2 permits are held"
        );
        drop(p1);
        assert!(
            tokio::time::timeout(Duration::from_millis(100), coord.acquire_download_permit())
                .await
                .is_ok(),
            "releasing a permit must unblock waiting downloader"
        );
        drop(p2);

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn hf_download_larger_than_cache_quota_remains_readable_for_leader_and_followers() {
        use axum::{routing::get, Router};

        let payload = vec![0x5A_u8; 4096];
        let payload_for_route = payload.clone();
        let app = Router::new().route(
            "/oversize.bin",
            get(move || {
                let body = payload_for_route.clone();
                async move {
                    tokio::time::sleep(Duration::from_millis(40)).await;
                    body
                }
            }),
        );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let server = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-hf-prune-protect-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        // Force a cache quota smaller than the 4 KiB asset and zero prune interval so
        // pruning runs immediately on every write.
        state.cache = Arc::new(
            DiskCache::new(root.join("cache"))
                .with_max_bytes(64)
                .with_prune_interval(Duration::ZERO),
        );
        let url = format!("http://{addr}/oversize.bin");
        let cache_path = root.join("cache").join("hf").join("oversize.bin");

        let mut handles = Vec::new();
        for _ in 0..4 {
            let st = state.clone();
            let u = url.clone();
            let p = cache_path.clone();
            handles.push(tokio::spawn(async move {
                fetch_and_cache_to_disk(&st, &u, &p, None).await
            }));
        }

        for h in handles {
            let (mut file, _hdr) = h
                .await
                .unwrap()
                .expect("active download must not be pruned before readers open it");
            let mut got = Vec::new();
            file.read_to_end(&mut got).await.unwrap();
            assert_eq!(got, payload);
        }

        // Once all pin guards are dropped, a subsequent prune sweep can evict the oversized entry.
        let report = state.cache.prune_now();
        assert_eq!(report.lru_removed, 1);

        server.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn fetch_hosted_asset_bytes_enforces_max_bytes_with_413() {
        let root = std::env::temp_dir().join(format!(
            "cgs-hosted-cap-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let portals_dir = root.join("portals");
        let cgm_data = portals_dir.join("cgm").join("data");
        std::fs::create_dir_all(&cgm_data).unwrap();
        let payload = vec![b'x'; 256];
        std::fs::write(cgm_data.join("sample.json"), &payload).unwrap();

        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        state.portals_dir = portals_dir;

        let err = fetch_hosted_asset_bytes(&state, "/portals/cgm/", "data/sample.json", 64)
            .await
            .expect_err("file exceeding max_bytes must fail with 413");
        assert_eq!(err.0, StatusCode::PAYLOAD_TOO_LARGE);

        let (bytes, tag) =
            fetch_hosted_asset_bytes(&state, "/portals/cgm/", "data/sample.json", 256)
                .await
                .expect("file within max_bytes must succeed");
        assert_eq!(tag, "BUNDLED");
        assert_eq!(bytes.len(), 256);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn decode_tngs_v1_enforces_max_web_n_and_handles_truncated_buffers() {
        // Construct a TNGS v1 header whose first line declares n = TNGS_MAX_WEB_N + 1.
        let mut buf = Vec::new();
        buf.extend_from_slice(b"TNGS");
        buf.push(1); // version 1
        buf.push(3); // 3 lines
        buf.extend_from_slice(&[0u8; 2]);
        let oversized_n = (TNGS_MAX_WEB_N as u32) + 1;
        buf.extend_from_slice(&oversized_n.to_le_bytes());
        buf.extend_from_slice(&1031.9_f64.to_le_bytes()); // lam0
        buf.extend_from_slice(&0.01_f64.to_le_bytes()); // dlg
        buf.extend_from_slice(&1031.9_f64.to_le_bytes()); // rest
        buf.extend_from_slice(&[0u8; 8]); // remaining header padding to 36 bytes

        let err = decode_tngs_bytes(&buf, None).expect_err("TNGS v1 oversized n must be rejected");
        assert!(
            err.contains("outside 1.."),
            "expected TNGS v1 n range error, got: {err}"
        );

        // Truncated v1 and v2 buffers must return Err without panicking.
        assert!(decode_tngs_bytes(b"TNGS\x01\x03\x00\x00\x01\x00", None).is_err());
        assert!(decode_tngs_bytes(b"TNGS\x02\x01\x00\x00\x00\x00\x00\x00\x00\x00\x00\x00", None).is_err());
    }

    #[test]
    fn hf_redirect_policy_allows_all_hf_lfs_and_xethub_cdn_hops() {
        let origin = reqwest::Url::parse(
            "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/gas/L0/nH.webp",
        )
        .unwrap();
        let hops = [
            "https://huggingface.co/api/resolve-cache/datasets/tanmay-starslab/tng50-sub488530-viz/rev/gas/L0/nH.webp",
            "https://cdn-lfs.huggingface.co/repos/ab/cd/blob123",
            "https://cdn-lfs-us-1.huggingface.co/repos/ab/cd/blob123",
            "https://cdn-lfs-eu-1.hf.co/repos/ab/cd/blob123",
            "https://cas-bridge.xethub.hf.co/xet-bridge-us/blob123",
            "https://us.aws.cdn.hf.co/xet-bridge-us/blob123",
        ];
        let mut prev = origin.clone();
        for raw_next in hops {
            let next = reqwest::Url::parse(raw_next).unwrap();
            assert!(
                is_allowed_hosted_redirect(&origin, &next),
                "origin -> {raw_next} must be allowed"
            );
            assert!(
                is_allowed_hosted_redirect(&prev, &next),
                "chained HF CDN hop {} -> {raw_next} must be allowed",
                prev
            );
            prev = next;
        }
    }

    #[tokio::test]
    async fn hf_cache_follows_302_redirects_caches_atomically_and_reports_clear_offline_diagnostics() {
        use axum::{body::Body, http::Request, routing::get, Router};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let cdn_payload = b"HF_XETHUB_LFS_CUBE_PAYLOAD_W112C".to_vec();
        let cdn_payload_route = cdn_payload.clone();
        let cdn_app = Router::new().route(
            "/xet-bridge/cube.bin",
            get(move || {
                let body = cdn_payload_route.clone();
                async move { body }
            }),
        );
        let cdn_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cdn_addr = cdn_listener.local_addr().unwrap();
        let cdn_server = tokio::spawn(async move {
            let _ = axum::serve(cdn_listener, cdn_app).await;
        });

        let redirect_loc = format!("http://{cdn_addr}/xet-bridge/cube.bin");
        let hub_app = Router::new().route(
            "/datasets/tanmay-starslab/test-viz/resolve/main/cube.bin",
            get(move || {
                let loc = redirect_loc.clone();
                async move {
                    let mut headers = HeaderMap::new();
                    headers.insert(header::LOCATION, HeaderValue::from_str(&loc).unwrap());
                    (StatusCode::FOUND, headers, Body::empty())
                }
            }),
        );
        let hub_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let hub_addr = hub_listener.local_addr().unwrap();
        let hub_server = tokio::spawn(async move {
            let _ = axum::serve(hub_listener, hub_app).await;
        });

        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-w112c-hf-302-offline-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache"))
            .with_auth_token("w112c-desktop-tok");
        state.hosted_http_client = reqwest::Client::builder()
            .redirect(reqwest::redirect::Policy::limited(MAX_HOSTED_REDIRECTS))
            .connect_timeout(Duration::from_millis(400))
            .timeout(Duration::from_secs(2))
            .build()
            .unwrap();

        // 1. Exercise 302 redirect hop -> atomic disk cache write -> HIT -> offline STALE
        let cache_file = root
            .join("cache")
            .join("hf")
            .join("test-viz/resolve/main/cube.json");
        let upstream_redirect_url =
            format!("http://{hub_addr}/datasets/tanmay-starslab/test-viz/resolve/main/cube.bin");
        let (mut f_miss, hdr_miss) = fetch_and_cache_to_disk_with_opts(
            &state,
            &upstream_redirect_url,
            &cache_file,
            None,
            false,
            false,
        )
        .await
        .expect("302 redirect hop must stream and cache atomically");
        assert_eq!(hdr_miss, "MISS");
        let mut got = Vec::new();
        f_miss.read_to_end(&mut got).await.unwrap();
        assert_eq!(got, cdn_payload);
        assert_eq!(std::fs::read(&cache_file).unwrap(), cdn_payload);

        // Verify zero leftover .tmp files in parent directory
        let leftovers: Vec<_> = std::fs::read_dir(cache_file.parent().unwrap())
            .unwrap()
            .filter_map(|e| e.ok())
            .filter(|e| e.file_name().to_string_lossy().ends_with(".tmp"))
            .collect();
        assert!(leftovers.is_empty(), "atomic rename must leave zero .tmp files");

        // Shut down both mock servers to simulate offline desktop mode
        hub_server.abort();
        cdn_server.abort();

        // Backdate cached JSON mtime so it is Stale, and verify prefer_local=1 serves STALE
        // immediately via cookie-free Bearer auth on /api/hf-cache without touching network.
        let stale_mtime = SystemTime::now() - Duration::from_secs(86_400 * 30);
        std::fs::File::options()
            .write(true)
            .open(&cache_file)
            .unwrap()
            .set_modified(stale_mtime)
            .unwrap();

        let app = crate::build_router(state);
        let prefer_local_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Ftanmay-starslab%2Ftest-viz%2Fresolve%2Fmain%2Fcube.json&prefer_local=1")
                    .header(header::AUTHORIZATION, "Bearer w112c-desktop-tok")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(prefer_local_resp.status(), StatusCode::OK);
        assert_eq!(
            prefer_local_resp
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("STALE")
        );
        let body_bytes = prefer_local_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body_bytes[..], &cdn_payload[..]);

        // 2. Verify uncached /api/hf-cache request when upstream is unreachable/offline returns
        //    structured JSON error diagnostics (code, offline, cached=false, hint, x-cgs-cache=MISS).
        let closed_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let closed_addr = closed_listener.local_addr().unwrap();
        drop(closed_listener);

        let offline_state = {
            let mut s = AppState::new(root.join("ui"), root.join("cache2"));
            s.hosted_http_client = reqwest::Client::builder()
                .connect_timeout(Duration::from_millis(300))
                .timeout(Duration::from_millis(500))
                .build()
                .unwrap();
            s
        };
        let uncached_path = root.join("cache2/hf/uncached.bin");
        let err = fetch_and_cache_to_disk_with_opts(
            &offline_state,
            &format!("http://{closed_addr}/datasets/tanmay-starslab/missing.bin"),
            &uncached_path,
            Some(Duration::from_millis(300)),
            true,
            false,
        )
        .await
        .expect_err("offline uncached HF fetch must fail cleanly");
        assert_eq!(err.0, StatusCode::BAD_GATEWAY);
        let diag_resp = build_hf_error_response(
            err.0,
            err.1,
            "https://huggingface.co/datasets/tanmay-starslab/missing/resolve/main/cube.bin",
        );
        assert_eq!(diag_resp.status(), StatusCode::BAD_GATEWAY);
        assert_eq!(
            diag_resp
                .headers()
                .get("x-cgs-cache")
                .and_then(|v| v.to_str().ok()),
            Some("MISS")
        );
        let diag_json: serde_json::Value = serde_json::from_slice(
            &diag_resp.into_body().collect().await.unwrap().to_bytes(),
        )
        .unwrap();
        assert_eq!(diag_json["code"], "hf_offline_cache_miss");
        assert_eq!(diag_json["offline"], true);
        assert_eq!(diag_json["cached"], false);
        assert!(
            diag_json["hint"]
                .as_str()
                .is_some_and(|h| h.contains("local SSD cache")),
            "offline error must include actionable SSD cache hint: {diag_json}"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn all_portals_serve_cookie_free_with_same_origin_referrer_policy_and_learn_fallbacks() {
        use axum::{body::Body, http::Request};
        use tower::ServiceExt;

        let portals_root = PathBuf::from(env!("CARGO_MANIFEST_DIR"))
            .join("..")
            .join("..")
            .join("portals");
        if !portals_root.join("cgm/index.html").exists() {
            return;
        }
        let uniq = std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!("cgs-w112c-all-portals-{uniq}"));
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"))
            .with_portals_dir(&portals_root)
            .with_auth_token("w112c-secret-tok");
        let app = crate::build_router(state);

        // 1. Every embedded portal HTML loads HTTP 200 without cookies and sets Referrer-Policy: same-origin
        for uri in [
            "/portals/cgm/index.html?token=w112c-secret-tok",
            "/portals/icm/index.html?token=w112c-secret-tok",
            "/portals/igm/index.html?token=w112c-secret-tok",
            "/portals/ism/index.html?token=w112c-secret-tok",
            "/portals/local3d/index.html?token=w112c-secret-tok",
            "/portals/unified3d/index.html?token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/clean/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/damped/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/empty/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/hot/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/multiphase/index.html?embed=1&token=w112c-secret-tok",
            "/portals/learn/how-a-spectrum-is-made/render.html?token=w112c-secret-tok",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{uri} must load cookie-free");
            assert_eq!(
                resp.headers()
                    .get(header::REFERRER_POLICY)
                    .and_then(|v| v.to_str().ok()),
                Some("same-origin"),
                "{uri} must carry Referrer-Policy: same-origin"
            );
        }

        // 2. Relative `../learn/...` JS module imports inside scale workers (`tier_worker.js`) resolve cleanly
        for worker_dep in [
            "/portals/cgm/learn/how-a-spectrum-is-made/js/stage/glcheck.js",
            "/portals/icm/learn/how-a-spectrum-is-made/js/stage/glcheck.js",
            "/portals/igm/learn/how-a-spectrum-is-made/js/stage/glcheck.js",
            "/portals/ism/learn/how-a-spectrum-is-made/js/stage/glcheck.js",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(worker_dep).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::OK, "{worker_dep} must resolve to bundled learn module");
        }

        // 3. Relative `/portals/{scale}/learn/how-a-spectrum-is-made` redirects to `/portals/learn/...` preserving `?token=`
        let redir = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/learn/how-a-spectrum-is-made?token=w112c-secret-tok")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(redir.status(), StatusCode::TEMPORARY_REDIRECT);
        assert_eq!(
            redir
                .headers()
                .get(header::LOCATION)
                .and_then(|v| v.to_str().ok()),
            Some("/portals/learn/how-a-spectrum-is-made/?token=w112c-secret-tok")
        );

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r8_rejects_query_fragment_injection_and_cache_poisoning() {
        use axum::http::Request;
        use tower::ServiceExt;

        let tmp = std::env::temp_dir().join(format!("cgs-r8-inj-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        let app = crate::build_router(state);

        for uri in [
            "/api/hf/cgm/catalog.json%3ffoo=1",
            "/api/hf/cgm/catalog.json%23frag",
            "/portals/cgm/data/s/a.bin%3fx=1",
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json%3fx=1",
            "/api/hf-cache?url=https%3A%2F%2Fhuggingface.co%2Fdatasets%2Ftanmay-starslab%2Fcgm-atlas%2Fresolve%2Fmain%2Fcatalog.json%3Frev%3Dother",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "URI {uri} must be rejected with 400 Bad Request"
            );
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r8_portal_fallback_hardens_html_and_rejects_empty_and_html_soft404() {
        use axum::http::Request;
        use axum::routing::get;
        use tower::ServiceExt;

        let upstream = axum::Router::new()
            .route(
                "/ok.html",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                        "<html><script>alert(1)</script></html>",
                    )
                }),
            )
            .route("/empty200", get(|| async { (StatusCode::OK, "") }))
            .route("/empty204", get(|| async { StatusCode::NO_CONTENT }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp = std::env::temp_dir().join(format!("cgs-r8-fallback-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&tmp);
        std::fs::create_dir_all(&tmp).unwrap();
        let mut state = AppState::new(tmp.join("ui"), tmp.join("cache"));
        state.hosted_http_client = reqwest::Client::new();

        // 1. stream_response_to_disk_cache / fetch_and_cache_to_disk rejects 0-byte 200 and 204
        let empty200_path = tmp.join("cache/hf/empty200.bin");
        let err200 = fetch_and_cache_to_disk(
            &state,
            &format!("http://{addr}/empty200"),
            &empty200_path,
            None,
        )
        .await
        .expect_err("0-byte 200 response must not be cached");
        assert_eq!(err200.0, StatusCode::BAD_GATEWAY);
        assert!(!empty200_path.exists());

        let empty204_path = tmp.join("cache/hf/empty204.bin");
        let err204 = fetch_and_cache_to_disk(
            &state,
            &format!("http://{addr}/empty204"),
            &empty204_path,
            None,
        )
        .await
        .expect_err("204 No Content response must not be cached");
        assert_eq!(err204.0, StatusCode::BAD_GATEWAY);
        assert!(!empty204_path.exists());

        // 2. Non-HTML fallback fetch rejects upstream text/html soft-404
        let soft404_path = tmp.join("cache/portals-fallback/cgm/data/s/soft404.bin");
        let err_html = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/ok.html"),
            &soft404_path,
            None,
            false,
            expects_non_html_fallback_asset("data/s/soft404.bin"),
        )
        .await
        .expect_err("text/html soft-404 for .bin fallback must be rejected");
        assert_eq!(err_html.0, StatusCode::BAD_GATEWAY);
        assert!(!soft404_path.exists());

        // 3. Cached HTML fallback served via portals_asset_handler is sandboxed + nosniff + octet-stream
        let fallback_html = state
            .cache
            .root()
            .join("portals-fallback/cgm/data/s/test.html");
        std::fs::create_dir_all(fallback_html.parent().unwrap()).unwrap();
        std::fs::write(&fallback_html, b"<html><script>alert(1)</script></html>").unwrap();

        let app = crate::build_router(state);
        let resp = app
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/data/s/test.html")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_SECURITY_POLICY)
                .and_then(|v| v.to_str().ok()),
            Some("sandbox")
        );
        assert_eq!(
            resp.headers()
                .get(header::X_CONTENT_TYPE_OPTIONS)
                .and_then(|v| v.to_str().ok()),
            Some("nosniff")
        );
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/octet-stream")
        );

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn r8_tngs_v1_and_v2_validation_and_hosted_sightline_selection() {
        // 1. TNGS v2 with 12 lines decoded using a 2-ion subset -> 2 decoded + 10 skipped
        let mut v2 = Vec::new();
        v2.extend_from_slice(b"TNGS");
        v2.push(2); // ver
        v2.push(12); // nl
        v2.extend_from_slice(&[0u8; 2]);
        v2.extend_from_slice(&10.0f64.to_le_bytes()); // v_sys
        for &ion in &TNGS_REGISTRY_KEYS {
            let mut key_buf = [0u8; 8];
            let bytes = ion.as_bytes();
            key_buf[..bytes.len()].copy_from_slice(bytes);
            v2.extend_from_slice(&key_buf);
            v2.extend_from_slice(&4u32.to_le_bytes()); // n
            v2.extend_from_slice(&[0u8; 4]); // pad
            v2.extend_from_slice(&(-50.0f64).to_le_bytes()); // u0
            v2.extend_from_slice(&1.0f64.to_le_bytes()); // du
            v2.extend_from_slice(&1215.67f64.to_le_bytes()); // rest
            for _ in 0..4 {
                v2.extend_from_slice(&65535u16.to_le_bytes());
            }
        }
        let decoded = decode_tngs_bytes(&v2, Some(&["HI", "OVI"]))
            .expect("12-line TNGS v2 binary must decode cleanly with 2-ion subset");
        assert_eq!(decoded.lines.len(), 2);
        assert_eq!(decoded.skipped.len(), 10);

        // 2. TNGS v1 with rest = 0 must be rejected
        let build_v1 = |n: u32, rest: f64| {
            let mut buf = Vec::new();
            buf.extend_from_slice(b"TNGS");
            buf.push(1);
            buf.push(3);
            buf.extend_from_slice(&[0u8; 2]);
            for _ in 0..3 {
                buf.extend_from_slice(&n.to_le_bytes());
                buf.extend_from_slice(&1031.9f64.to_le_bytes()); // lam0
                buf.extend_from_slice(&0.01f64.to_le_bytes()); // dlg
                buf.extend_from_slice(&rest.to_le_bytes()); // rest
                buf.extend_from_slice(&0.0f64.to_le_bytes()); // pad
                for _ in 0..n {
                    buf.extend_from_slice(&65535u16.to_le_bytes());
                }
            }
            buf
        };
        assert!(decode_tngs_bytes(&build_v1(4, 0.0), None).is_err());
        assert!(decode_tngs_bytes(&build_v1(0, 1031.9), None).is_err());

        // 3. select_hosted_entry: missing explicit sid returns None; half_box_kpc != R200c_kpc matches TS
        let catalog = HostedCatalog {
            galaxy: Some(serde_json::json!({
                "simulation": "TNG50-1",
                "R200c_kpc": 200.0,
                "half_box_kpc": 500.0,
            })),
            entries: vec![
                HostedSightlineEntry {
                    id: "sl_inner".to_string(),
                    b_kpc: 50.0, // rho = 50/500 = 0.10 (vs 50/200 = 0.25)
                    azimuth_deg: 0.0,
                    inclination_deg: Some(45.0),
                    ..Default::default()
                },
                HostedSightlineEntry {
                    id: "sl_mid".to_string(),
                    b_kpc: 125.0, // rho = 125/500 = 0.25 (vs 125/200 = 0.625)
                    azimuth_deg: 0.0,
                    inclination_deg: Some(45.0),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        assert!(select_hosted_entry(&catalog, Some("does_not_exist"), None, None, None, None).is_none());
        let picked = select_hosted_entry(&catalog, None, Some(0.25), Some(0.0), Some(45.0), None)
            .expect("must pick closest entry by half_box_kpc");
        assert_eq!(picked.id, "sl_mid");

        let prov = derive_hosted_provenance(&catalog, "https://huggingface.co/datasets/tanmay-starslab/cgm/");
        assert!(prov.contains("TNG50-1"), "provenance must reflect catalog metadata, got {prov}");
    }

    #[test]
    fn r13_tngs_v1_v2_rest_du_u0_empty_keys_and_icm_half_box_matching() {
        // 1. TNGS v2 rejects rest <= 0
        let build_v2 = |rest: f64| {
            let mut v2 = Vec::new();
            v2.extend_from_slice(b"TNGS");
            v2.push(2);
            v2.push(1);
            v2.extend_from_slice(&[0u8; 2]);
            v2.extend_from_slice(&0.0f64.to_le_bytes());
            let mut key_buf = [0u8; 8];
            key_buf[..2].copy_from_slice(b"HI");
            v2.extend_from_slice(&key_buf);
            v2.extend_from_slice(&4u32.to_le_bytes());
            v2.extend_from_slice(&[0u8; 4]);
            v2.extend_from_slice(&(-50.0f64).to_le_bytes());
            v2.extend_from_slice(&1.0f64.to_le_bytes());
            v2.extend_from_slice(&rest.to_le_bytes());
            for _ in 0..4 {
                v2.extend_from_slice(&65535u16.to_le_bytes());
            }
            v2
        };
        assert!(decode_tngs_bytes(&build_v2(0.0), None).is_err());
        assert!(decode_tngs_bytes(&build_v2(-1215.67), None).is_err());

        // 2. Some(&[]) aligns with TS keys=[] -> uses TNGS_REGISTRY_KEYS
        let dec_empty_keys = decode_tngs_bytes(&build_v2(1215.67), Some(&[]))
            .expect("empty registry_keys slice should default to TNGS_REGISTRY_KEYS");
        assert_eq!(dec_empty_keys.lines.len(), 1);

        // 3. TNGS v1 rejects du underflow (du == 0) and u0 overflow (u0 == Infinity)
        let build_v1_grid = |lam0: f64, dlg: f64, rest: f64| {
            let mut buf = Vec::new();
            buf.extend_from_slice(b"TNGS");
            buf.push(1);
            buf.push(3);
            buf.extend_from_slice(&[0u8; 2]);
            for _ in 0..3 {
                buf.extend_from_slice(&4u32.to_le_bytes());
                buf.extend_from_slice(&lam0.to_le_bytes());
                buf.extend_from_slice(&dlg.to_le_bytes());
                buf.extend_from_slice(&rest.to_le_bytes());
                buf.extend_from_slice(&0.0f64.to_le_bytes());
                for _ in 0..4 {
                    buf.extend_from_slice(&65535u16.to_le_bytes());
                }
            }
            buf
        };
        assert!(decode_tngs_bytes(&build_v1_grid(1031.9, 1e-320, 1e10), None).is_err());
        assert!(decode_tngs_bytes(&build_v1_grid(1e308, 0.01, 1e-10), None).is_err());

        // 4. ICM catalog without half_box_kpc/box_size_kpc resolves 4000 kpc instead of R200c_kpc (1877.06)
        let icm_catalog = HostedCatalog {
            galaxy: Some(serde_json::json!({
                "sim": "TNG-Cluster",
                "subhalo_id": "tngc_h14258311",
                "R200c_kpc": 1877.0611754271847,
            })),
            entries: vec![
                HostedSightlineEntry {
                    id: "sl_r200".to_string(),
                    b_kpc: 469.265, // 0.25 * 1877.06
                    azimuth_deg: 0.0,
                    inclination_deg: Some(45.0),
                    ..Default::default()
                },
                HostedSightlineEntry {
                    id: "sl_halfbox".to_string(),
                    b_kpc: 1000.0, // 0.25 * 4000.0
                    azimuth_deg: 0.0,
                    inclination_deg: Some(45.0),
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let picked_icm = select_hosted_entry(&icm_catalog, None, Some(0.25), Some(0.0), Some(45.0), None)
            .expect("must pick ICM entry using 4000 kpc half-box, not R200c_kpc");
        assert_eq!(picked_icm.id, "sl_halfbox");
    }

    #[cfg(unix)]
    #[tokio::test]
    async fn hf_cache_blocks_symlink_file_and_parent_dir_traversal() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "cgs-hf-symlink-test-{}-{nonce}",
            std::process::id()
        ));
        let cache_dir = root.join("cache");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(cache_dir.join("hf/test-repo/resolve/main")).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();

        let secret_payload = b"TOP-SECRET-OUTSIDE-BYTES";
        let outside_file = outside_dir.join("secret.bin");
        std::fs::write(&outside_file, secret_payload).unwrap();

        // 1. Direct file symlink inside <cache_dir>/hf/...
        let file_link = cache_dir.join("hf/test-repo/resolve/main/secret.bin");
        std::os::unix::fs::symlink(&outside_file, &file_link).unwrap();

        // 2. Parent directory symlink inside <cache_dir>/hf/...
        let dir_link = cache_dir.join("hf/evil-repo");
        std::os::unix::fs::symlink(&outside_dir, &dir_link).unwrap();

        let state = AppState::new(root.join("ui"), &cache_dir);
        let app = crate::build_router(state);

        let url1 = "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/test-repo/resolve/main/secret.bin";
        let resp1 = app
            .clone()
            .oneshot(Request::builder().uri(url1).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp1.status(),
            StatusCode::FORBIDDEN,
            "direct file symlink in HF cache must be rejected with 403"
        );
        let body1 = resp1.into_body().collect().await.unwrap().to_bytes();
        assert!(
            !body1.windows(secret_payload.len()).any(|w| w == secret_payload),
            "outside secret bytes must never be leaked"
        );

        let url2 = "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/evil-repo/secret.bin";
        let resp2 = app
            .oneshot(Request::builder().uri(url2).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(
            resp2.status(),
            StatusCode::FORBIDDEN,
            "parent directory symlink in HF cache must be rejected with 403"
        );
        let body2 = resp2.into_body().collect().await.unwrap().to_bytes();
        assert!(
            !body2.windows(secret_payload.len()).any(|w| w == secret_payload),
            "outside secret bytes must never be leaked via parent symlink"
        );

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn desktop_embedded_portals_handler_serves_authenticated_mediapipe_assets() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let nonce = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "cgs-mediapipe-auth-test-{}-{nonce}",
            std::process::id()
        ));
        let empty_portals = root.join("empty-portals");
        let cache_dir = root.join("cache");
        let mp_cache = cache_dir.join("portals-fallback/cgm/vendor/mediapipe");
        std::fs::create_dir_all(&empty_portals).unwrap();
        std::fs::create_dir_all(mp_cache.join("wasm")).unwrap();
        std::fs::write(mp_cache.join("vision_bundle.js"), b"window.Vision = {};").unwrap();
        std::fs::write(mp_cache.join("wasm/vision_wasm_internal.wasm"), b"\0asm\x01\x00\x00\x00").unwrap();
        std::fs::write(mp_cache.join("face_landmarker.task"), b"TFL3").unwrap();

        let token = "desktop-launch-secret";
        let mut state = AppState::without_ui_dir(&cache_dir).with_desktop_launch_token(token);
        state.portals_dir = empty_portals;
        let app = crate::build_router(state);

        let unauth = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/vendor/mediapipe/vision_bundle.js")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(unauth.status(), StatusCode::UNAUTHORIZED);

        let auth_js = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/vendor/mediapipe/vision_bundle.js")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_js.status(), StatusCode::OK);
        assert_eq!(
            auth_js
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/javascript; charset=utf-8")
        );
        let js_bytes = auth_js.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(js_bytes.as_ref(), b"window.Vision = {};");

        let auth_wasm = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/vendor/mediapipe/wasm/vision_wasm_internal.wasm")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_wasm.status(), StatusCode::OK);
        assert_eq!(
            auth_wasm
                .headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/wasm")
        );

        let auth_task = app
            .oneshot(
                Request::builder()
                    .uri("/portals/cgm/vendor/mediapipe/face_landmarker.task")
                    .header(header::AUTHORIZATION, format!("Bearer {token}"))
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(auth_task.status(), StatusCode::OK);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn r16_hosted_http_client_read_timeout_allows_slow_trickle_and_supports_part_range_resume() {
        use axum::{body::Body, routing::get, Router};
        use futures_util::stream;
        use std::convert::Infallible;
        use std::sync::atomic::AtomicUsize;

        let trickle_app = Router::new().route(
            "/trickle.bin",
            get(|| async {
                let s = stream::unfold(0u8, |idx| async move {
                    if idx >= 6 {
                        return None;
                    }
                    tokio::time::sleep(Duration::from_millis(55)).await;
                    Some((Ok::<Bytes, Infallible>(Bytes::from(vec![b'A' + idx; 16])), idx + 1))
                });
                (StatusCode::OK, Body::from_stream(s))
            }),
        );
        let trickle_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let trickle_addr = trickle_listener.local_addr().unwrap();
        let trickle_srv = tokio::spawn(async move {
            let _ = axum::serve(trickle_listener, trickle_app).await;
        });

        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-r16-read-timeout-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        // Total trickle takes ~330ms (> 180ms read_timeout), while each chunk gap (~55ms) < 180ms.
        state.hosted_http_client =
            build_hosted_http_client_with_read_timeout(Duration::from_millis(180));

        let trickle_cache = root.join("cache/hf/trickle.bin");
        let (mut f, hdr) = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{trickle_addr}/trickle.bin"),
            &trickle_cache,
            None,
            false,
            true,
        )
        .await
        .expect("trickle stream exceeding read_timeout total duration must succeed");
        assert_eq!(hdr, "MISS");
        let mut got = Vec::new();
        f.read_to_end(&mut got).await.unwrap();
        assert_eq!(got.len(), 6 * 16);
        assert_eq!(
            state.circuit_breaker.state(&trickle_addr.ip().to_string()),
            cache::CircuitState::Closed
        );
        trickle_srv.abort();

        // Resumable .part Range/206 test: first response sends 10 bytes + ETag then stalls (> read_timeout);
        // second request sends Range: bytes=10- + If-Range and receives 206 Partial Content with remaining 12 bytes.
        let attempts = Arc::new(AtomicUsize::new(0));
        let seen_range = Arc::new(Mutex::new(None::<String>));
        let seen_if_range = Arc::new(Mutex::new(None::<String>));
        let attempts_route = Arc::clone(&attempts);
        let seen_range_route = Arc::clone(&seen_range);
        let seen_if_range_route = Arc::clone(&seen_if_range);
        let full_payload = b"0123456789abcdefghijkl".to_vec();
        let full_payload_route = full_payload.clone();

        let range_app = Router::new().route(
            "/resume.bin",
            get(move |req_headers: HeaderMap| {
                let n = attempts_route.fetch_add(1, Ordering::SeqCst);
                let sr = Arc::clone(&seen_range_route);
                let sir = Arc::clone(&seen_if_range_route);
                let payload = full_payload_route.clone();
                async move {
                    if let Some(r) = req_headers.get(header::RANGE).and_then(|v| v.to_str().ok()) {
                        *sr.lock().unwrap() = Some(r.to_string());
                    }
                    if let Some(ir) = req_headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()) {
                        *sir.lock().unwrap() = Some(ir.to_string());
                    }
                    if n == 0 {
                        let s = stream::unfold(0u8, move |step| {
                            let first_chunk = payload[..10].to_vec();
                            async move {
                                match step {
                                    0 => Some((Ok::<Bytes, Infallible>(Bytes::from(first_chunk)), 1)),
                                    1 => {
                                        tokio::time::sleep(Duration::from_millis(350)).await;
                                        None
                                    }
                                    _ => None,
                                }
                            }
                        });
                        let mut headers = HeaderMap::new();
                        headers.insert(header::ETAG, HeaderValue::from_static("\"resume-v1\""));
                        (StatusCode::OK, headers, Body::from_stream(s)).into_response()
                    } else {
                        let range_hdr = req_headers
                            .get(header::RANGE)
                            .and_then(|v| v.to_str().ok())
                            .unwrap_or("");
                        assert_eq!(range_hdr, "bytes=10-");
                        let mut headers = HeaderMap::new();
                        headers.insert(header::ETAG, HeaderValue::from_static("\"resume-v1\""));
                        headers.insert(
                            header::CONTENT_RANGE,
                            HeaderValue::from_static("bytes 10-21/22"),
                        );
                        (
                            StatusCode::PARTIAL_CONTENT,
                            headers,
                            Bytes::from(payload[10..].to_vec()),
                        )
                            .into_response()
                    }
                }
            }),
        );
        let range_listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let range_addr = range_listener.local_addr().unwrap();
        let range_srv = tokio::spawn(async move {
            let _ = axum::serve(range_listener, range_app).await;
        });

        let resume_cache = root.join("cache/hf/resume.bin");
        let resume_url = format!("http://{range_addr}/resume.bin");
        let err1 = fetch_and_cache_to_disk_with_opts(
            &state,
            &resume_url,
            &resume_cache,
            None,
            false,
            true,
        )
        .await
        .expect_err("first stalled transfer should time out after partial write");
        assert_eq!(err1.0, StatusCode::BAD_GATEWAY);
        let (part_path, part_meta_path) = part_paths_for_dest(&resume_cache);
        assert_eq!(std::fs::read(&part_path).unwrap(), &full_payload[..10]);
        assert!(part_meta_path.exists());

        let (mut f2, hdr2) = fetch_and_cache_to_disk_with_opts(
            &state,
            &resume_url,
            &resume_cache,
            None,
            false,
            true,
        )
        .await
        .expect("second attempt must resume via Range/206");
        assert_eq!(hdr2, "MISS");
        let mut assembled = Vec::new();
        f2.read_to_end(&mut assembled).await.unwrap();
        assert_eq!(assembled, full_payload);
        assert_eq!(seen_range.lock().unwrap().as_deref(), Some("bytes=10-"));
        assert_eq!(seen_if_range.lock().unwrap().as_deref(), Some("\"resume-v1\""));
        assert!(!part_path.exists(), ".part file must be renamed on completion");
        assert!(!part_meta_path.exists(), ".part.meta must be cleaned up on completion");

        range_srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn r16_hf_proxy_rejects_html_soft404_and_trailing_slash_prefix_poisoning() {
        use axum::{body::Body, http::Request, routing::get, Router};
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let upstream = Router::new()
            .route(
                "/datasets/tanmay-starslab/cgm-atlas",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                        "<html><body>Hugging Face Dataset Repo Page</body></html>",
                    )
                }),
            )
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "application/json")],
                        r#"{"objects":[]}"#,
                    )
                }),
            )
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/soft404.json",
                get(|| async {
                    (
                        StatusCode::OK,
                        [(header::CONTENT_TYPE, "text/html; charset=utf-8")],
                        "<html><body>Not Found Soft 404</body></html>",
                    )
                }),
            )
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/volumes/cube.bin",
                get(|| async {
                    (
                        StatusCode::OK,
                        [
                            (header::CONTENT_TYPE, "application/octet-stream"),
                            (header::ETAG, "\"cube-etag-1\""),
                        ],
                        "VOLUME_CUBE_BYTES",
                    )
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-r16-html-prefix-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        state.hosted_http_client = reqwest::Client::new();

        // Point CGM AtlasRegistry entry at our mock upstream for /api/hf/* and try_fetch_remote_hf_bytes tests.
        let mut reg = cgs_core::atlas::AtlasRegistry::new();
        for entry in &mut reg.atlases {
            if entry.scale == cgs_core::atlas::AtlasScale::Cgm {
                entry.hf_base_url = format!(
                    "http://{addr}/datasets/tanmay-starslab/cgm-atlas/resolve/main"
                );
            }
        }
        state.registry = Arc::new(reg);

        // 1. Direct fetch of repo prefix returning 200 text/html must be rejected and NOT poison child paths.
        let prefix_cache = root.join("cache/hf/cgm-atlas");
        let prefix_err = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/datasets/tanmay-starslab/cgm-atlas"),
            &prefix_cache,
            None,
            false,
            expects_non_html_fallback_asset("cgm-atlas"),
        )
        .await
        .expect_err("HTML dataset page must not be cached at repo prefix");
        assert_eq!(prefix_err.0, StatusCode::BAD_GATEWAY);
        assert!(!prefix_cache.exists());

        // Child path beneath that prefix still caches cleanly!
        let child_cache = root.join("cache/hf/cgm-atlas/resolve/main/catalog.json");
        let (_f, hdr) = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json"),
            &child_cache,
            None,
            false,
            expects_non_html_fallback_asset("cgm-atlas/resolve/main/catalog.json"),
        )
        .await
        .expect("child path beneath unpoisoned prefix must succeed");
        assert_eq!(hdr, "MISS");

        // Now that `hf/cgm-atlas` is a directory, validate_cache_path_no_symlink must reject it with InvalidInput (400).
        let dir_target_err = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/datasets/tanmay-starslab/cgm-atlas"),
            &prefix_cache,
            None,
            false,
            true,
        )
        .await
        .expect_err("directory target must be refused before upstream fetch");
        assert_eq!(dir_target_err.0, StatusCode::BAD_REQUEST);

        let app = crate::build_router(state.clone());

        // 2. Trailing-slash directory URLs rejected with 400 on both /api/hf-cache and /api/hf/*
        for bad_uri in [
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/",
            "/api/hf/cgm/volumes/",
        ] {
            let r = app
                .clone()
                .oneshot(Request::builder().uri(bad_uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(r.status(), StatusCode::BAD_REQUEST, "{bad_uri} must return 400");
        }

        // 3. /api/hf/* soft-404 text/html is rejected with 502 and never cached
        let html_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/soft404.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(html_resp.status(), StatusCode::BAD_GATEWAY);
        assert!(!root.join("cache/cgm/soft404.json").exists());

        // 4. Live /api/hf/* miss -> disk -> hit + try_fetch_remote_hf_bytes. The proxy names no ion model: the
        // object's own manifest does.
        let miss_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/volumes/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(miss_resp.status(), StatusCode::OK);
        assert_eq!(miss_resp.headers().get("x-cgs-cache").unwrap(), "MISS");
        assert!(miss_resp.headers().get("x-cgs-ionization-model").is_none());
        let etag = miss_resp
            .headers()
            .get(header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert_eq!(etag, "\"cube-etag-1\"");
        let body = miss_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"VOLUME_CUBE_BYTES");

        let hit_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/volumes/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(hit_resp.status(), StatusCode::OK);
        assert_eq!(hit_resp.headers().get("x-cgs-cache").unwrap(), "HIT");

        let fetched_bytes =
            try_fetch_remote_hf_bytes(&state, Some("cgm"), "catalog.json", 1024)
                .await
                .expect("try_fetch_remote_hf_bytes must succeed against mock upstream");
        assert_eq!(fetched_bytes, br#"{"objects":[]}"#);
        assert!(
            try_fetch_remote_hf_bytes(&state, Some("cgm"), "soft404.json", 1024)
                .await
                .is_none(),
            "try_fetch_remote_hf_bytes must reject text/html soft-404"
        );

        srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn r16_hf_etag_304_revalidation_hf_token_scoping_and_upstream_auth_502() {
        use axum::{body::Body, http::Request, routing::get, Router};
        use http_body_util::BodyExt;
        use std::sync::atomic::AtomicUsize;
        use tower::ServiceExt;

        let reval_hits = Arc::new(AtomicUsize::new(0));
        let reval_hits_route = Arc::clone(&reval_hits);
        let seen_inm = Arc::new(Mutex::new(Vec::<String>::new()));
        let seen_inm_route = Arc::clone(&seen_inm);

        let hub_app = Router::new()
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json",
                get(move |req_headers: HeaderMap| {
                    let count = reval_hits_route.fetch_add(1, Ordering::SeqCst);
                    let inm_log = Arc::clone(&seen_inm_route);
                    async move {
                        if let Some(v) = req_headers.get(header::IF_NONE_MATCH).and_then(|h| h.to_str().ok()) {
                            inm_log.lock().unwrap().push(v.to_string());
                        }
                        if count == 0 {
                            let mut headers = HeaderMap::new();
                            headers.insert(header::ETAG, HeaderValue::from_static("\"cat-v1\""));
                            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
                            (StatusCode::OK, headers, r#"{"v":1}"#).into_response()
                        } else if count == 1 {
                            let mut headers = HeaderMap::new();
                            headers.insert(header::ETAG, HeaderValue::from_static("\"cat-v1\""));
                            (StatusCode::NOT_MODIFIED, headers, Body::empty()).into_response()
                        } else {
                            let mut headers = HeaderMap::new();
                            headers.insert(header::ETAG, HeaderValue::from_static("\"cat-v2\""));
                            headers.insert(header::CONTENT_TYPE, HeaderValue::from_static("application/json"));
                            (StatusCode::OK, headers, r#"{"v":2}"#).into_response()
                        }
                    }
                }),
            )
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/gated.bin",
                get(|| async { (StatusCode::UNAUTHORIZED, "HF gating error") }),
            )
            .route(
                "/datasets/tanmay-starslab/cgm-atlas/resolve/main/forbidden.bin",
                get(|| async { (StatusCode::FORBIDDEN, "HF forbidden") }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, hub_app).await;
        });

        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-r16-etag-auth-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache")).with_hf_token("hf_secret_test");
        state.hosted_http_client = reqwest::Client::new();
        let mut reg = cgs_core::atlas::AtlasRegistry::new();
        for entry in &mut reg.atlases {
            if entry.scale == cgs_core::atlas::AtlasScale::Cgm {
                entry.hf_base_url = format!(
                    "http://{addr}/datasets/tanmay-starslab/cgm-atlas/resolve/main"
                );
            }
        }
        state.registry = Arc::new(reg);

        // 1. Verify HF_TOKEN scoping helper strictly limits bearer auth to https://huggingface.co/...
        assert!(is_hf_hub_origin("https://huggingface.co/datasets/tanmay-starslab/cgm-atlas/resolve/main/catalog.json"));
        assert!(!is_hf_hub_origin("https://cdn-lfs.huggingface.co/blob"));
        assert!(!is_hf_hub_origin("https://cas-bridge.xethub.hf.co/blob"));
        assert!(!is_hf_hub_origin("http://huggingface.co/datasets/tanmay-starslab/cgm-atlas"));
        assert!(!is_hf_hub_origin("https://evil.example/datasets/tanmay-starslab/x"));

        // Verify reqwest strips Authorization on cross-host/port redirect (hub port A -> cdn port B)
        let cdn_auth_seen = Arc::new(Mutex::new(None::<String>));
        let cdn_auth_route = Arc::clone(&cdn_auth_seen);
        let cdn_app = Router::new().route(
            "/cdn/blob",
            get(move |h: HeaderMap| {
                *cdn_auth_route.lock().unwrap() = h
                    .get(header::AUTHORIZATION)
                    .and_then(|v| v.to_str().ok())
                    .map(ToString::to_string);
                async { "CDN_OK" }
            }),
        );
        let cdn_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let cdn_addr = cdn_l.local_addr().unwrap();
        let cdn_srv = tokio::spawn(async move {
            let _ = axum::serve(cdn_l, cdn_app).await;
        });
        let redir_app = Router::new().route(
            "/hub",
            get(move || async move {
                let mut h = HeaderMap::new();
                h.insert(
                    header::LOCATION,
                    HeaderValue::from_str(&format!("http://{cdn_addr}/cdn/blob")).unwrap(),
                );
                (StatusCode::FOUND, h, Body::empty())
            }),
        );
        let redir_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let redir_addr = redir_l.local_addr().unwrap();
        let redir_srv = tokio::spawn(async move {
            let _ = axum::serve(redir_l, redir_app).await;
        });
        let redir_resp = state
            .hosted_http_client
            .get(format!("http://{redir_addr}/hub"))
            .bearer_auth("hf_secret_test")
            .send()
            .await
            .unwrap();
        assert_eq!(redir_resp.status(), StatusCode::OK);
        assert_eq!(
            *cdn_auth_seen.lock().unwrap(),
            None,
            "Authorization header must never leak across CDN redirects"
        );
        cdn_srv.abort();
        redir_srv.abort();

        let app = crate::build_router(state.clone());

        // 2. ETag sidecar + stale If-None-Match 304 revalidation + re-upload replacement
        let r1 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        assert_eq!(r1.headers().get("x-cgs-cache").unwrap(), "MISS");
        assert_eq!(r1.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");
        assert_eq!(r1.headers().get(header::ETAG).unwrap(), "\"cat-v1\"");
        assert_eq!(&r1.into_body().collect().await.unwrap().to_bytes()[..], br#"{"v":1}"#);

        // Age cached file past JSON TTL so next request revalidates with If-None-Match
        let cache_file = state
            .cache
            .safe_path(cgs_core::atlas::AtlasScale::Cgm, "catalog.json")
            .unwrap();
        let stale_time = SystemTime::now() - Duration::from_secs(48 * 3600);
        std::fs::File::options()
            .write(true)
            .open(&cache_file)
            .unwrap()
            .set_modified(stale_time)
            .unwrap();

        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::OK);
        assert_eq!(r2.headers().get("x-cgs-cache").unwrap(), "HIT");
        assert_eq!(&r2.into_body().collect().await.unwrap().to_bytes()[..], br#"{"v":1}"#);

        // Age again -> upstream returns 200 with new ETag "cat-v2" -> cache updates
        std::fs::File::options()
            .write(true)
            .open(&cache_file)
            .unwrap()
            .set_modified(stale_time)
            .unwrap();
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/hf/cgm/catalog.json")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::OK);
        assert_eq!(r3.headers().get("x-cgs-cache").unwrap(), "MISS");
        assert_eq!(r3.headers().get(header::ETAG).unwrap(), "\"cat-v2\"");
        assert_eq!(&r3.into_body().collect().await.unwrap().to_bytes()[..], br#"{"v":2}"#);
        assert_eq!(
            seen_inm.lock().unwrap().as_slice(),
            &["\"cat-v1\"".to_string(), "\"cat-v1\"".to_string()]
        );

        // 3. Upstream 401 and 403 map to 502 Bad Gateway with code: "hf_upstream_auth_required"
        for uri in ["/api/hf/cgm/gated.bin", "/api/hf/cgm/forbidden.bin"] {
            let auth_err = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(auth_err.status(), StatusCode::BAD_GATEWAY);
            let json: serde_json::Value =
                serde_json::from_slice(&auth_err.into_body().collect().await.unwrap().to_bytes())
                    .unwrap();
            assert_eq!(json["code"], "hf_upstream_auth_required");
        }

        srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn r16_singleflight_multi_waiter_leader_cancel_and_concurrent_prune_clear_safety() {
        use axum::{body::Body, routing::get, Router};
        use futures_util::stream;
        use std::convert::Infallible;
        use std::sync::atomic::AtomicUsize;

        // 1. Singleflight leader cancellation with 4 concurrent waiters (>=3)
        let hits = Arc::new(AtomicUsize::new(0));
        let hits_route = Arc::clone(&hits);
        let leader_started = Arc::new(tokio::sync::Notify::new());
        let leader_started_route = Arc::clone(&leader_started);
        let app = Router::new().route(
            "/cancel.bin",
            get(move || {
                let n = hits_route.fetch_add(1, Ordering::SeqCst);
                let notify = Arc::clone(&leader_started_route);
                async move {
                    if n == 0 {
                        notify.notify_waiters();
                        tokio::time::sleep(Duration::from_millis(500)).await;
                    }
                    "RECOVERED_AFTER_LEADER_CANCEL"
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, app).await;
        });

        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-r16-cancel-prune-{uniq}"));
        let mut state = AppState::new(root.join("ui"), root.join("cache"));
        state.hosted_http_client = reqwest::Client::new();

        let url = format!("http://{addr}/cancel.bin");
        let dest = root.join("cache/hf/cancel.bin");
        let st_leader = state.clone();
        let u_leader = url.clone();
        let d_leader = dest.clone();
        let leader_handle = tokio::spawn(async move {
            fetch_and_cache_to_disk(&st_leader, &u_leader, &d_leader, None).await
        });

        leader_started.notified().await;
        // Spawn 4 followers while leader is mid-flight, then abort leader!
        let mut followers = Vec::new();
        for _ in 0..4 {
            let st_f = state.clone();
            let u_f = url.clone();
            let d_f = dest.clone();
            followers.push(tokio::spawn(async move {
                fetch_and_cache_to_disk(&st_f, &u_f, &d_f, None).await
            }));
        }
        tokio::time::sleep(Duration::from_millis(20)).await;
        leader_handle.abort();
        let _ = leader_handle.await;

        for fh in followers {
            let (mut file, _hdr) = fh
                .await
                .unwrap()
                .expect("followers must recover when leader task is cancelled");
            let mut buf = Vec::new();
            file.read_to_end(&mut buf).await.unwrap();
            assert_eq!(buf, b"RECOVERED_AFTER_LEADER_CANCEL");
        }
        assert!(hits.load(Ordering::SeqCst) >= 2);
        srv.abort();

        // 2. Concurrent stream_response_to_disk_cache + prune_now + clear_unpinned + enforce_quota
        let stream_started = Arc::new(tokio::sync::Notify::new());
        let stream_release = Arc::new(tokio::sync::Notify::new());
        let started_r = Arc::clone(&stream_started);
        let release_r = Arc::clone(&stream_release);
        let slow_app = Router::new().route(
            "/inflight.bin",
            get(move || {
                let st_n = Arc::clone(&started_r);
                let rel_n = Arc::clone(&release_r);
                async move {
                    let s = stream::unfold(0u8, move |step| {
                        let st_i = Arc::clone(&st_n);
                        let rel_i = Arc::clone(&rel_n);
                        async move {
                            match step {
                                0 => Some((Ok::<Bytes, Infallible>(Bytes::from_static(b"HEAD_")), 1)),
                                1 => {
                                    st_i.notify_waiters();
                                    rel_i.notified().await;
                                    Some((Ok::<Bytes, Infallible>(Bytes::from_static(b"TAIL")), 2))
                                }
                                _ => None,
                            }
                        }
                    });
                    (StatusCode::OK, Body::from_stream(s))
                }
            }),
        );
        let slow_l = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let slow_addr = slow_l.local_addr().unwrap();
        let slow_srv = tokio::spawn(async move {
            let _ = axum::serve(slow_l, slow_app).await;
        });

        let inflight_dest = root.join("cache/hf/deep/nested/inflight.bin");
        let pinned_existing = root.join("cache/hf/pinned_existing.bin");
        state
            .cache
            .write_path_atomic(&pinned_existing, b"KEEP_PINNED_BYTES")
            .unwrap();
        let _pin_existing = state.cache.pin_path(&pinned_existing);

        let st_dl = state.clone();
        let dl_dest = inflight_dest.clone();
        let dl_handle = tokio::spawn(async move {
            fetch_and_cache_to_disk_with_opts(
                &st_dl,
                &format!("http://{slow_addr}/inflight.bin"),
                &dl_dest,
                None,
                false,
                true,
            )
            .await
        });

        stream_started.notified().await;
        // Run prune_now(), clear_unpinned(), and enforce_quota(1) while download is mid-stream!
        let _ = state.cache.prune_now();
        let _ = state.cache.clear_unpinned();
        let _ = state.cache.enforce_quota(1);
        assert_eq!(state.cache.max_bytes(), 1);
        assert!(
            pinned_existing.exists(),
            "pinned cache entry must survive clear_unpinned and enforce_quota"
        );

        stream_release.notify_waiters();
        let (mut fin_file, fin_hdr) = dl_handle
            .await
            .unwrap()
            .expect("in-flight download must survive concurrent prune/clear/quota sweeps");
        assert_eq!(fin_hdr, "MISS");
        let mut fin_bytes = Vec::new();
        fin_file.read_to_end(&mut fin_bytes).await.unwrap();
        assert_eq!(fin_bytes, b"HEAD_TAIL");

        slow_srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn validate_cache_path_accepts_canonical_root_prefix_and_rejects_outside() {
        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!("cgs-r25-canon-root-{uniq}"));
        let cache_root = root.join("cache");
        std::fs::create_dir_all(&cache_root).unwrap();
        let canonical_root = std::fs::canonicalize(&cache_root).unwrap();
        let meta_via_canon = canonical_root.join("cgm/.catalog.json.cgs-meta.json");

        let confined = validate_cache_path_no_symlink(&cache_root, &meta_via_canon, true)
            .expect("canonical-root-prefixed sidecar must stay confined");
        assert!(confined.starts_with(&canonical_root));
        write_hf_meta_confined(
            &cache_root,
            &confined,
            &HfCacheMeta {
                etag: Some("\"canon-v1\"".to_string()),
                ..Default::default()
            },
        )
        .expect("write_hf_meta_confined must accept canonicalized path");
        let loaded = read_hf_meta_confined(&cache_root, &cache_root.join("cgm/.catalog.json.cgs-meta.json"))
            .expect("sidecar written via canonical prefix must be readable via cache_root");
        assert_eq!(loaded.etag.as_deref(), Some("\"canon-v1\""));

        let outside = canonical_root.parent().unwrap().join("escape.json");
        assert!(validate_cache_path_no_symlink(&cache_root, &outside, false).is_err());

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn validate_cache_path_allows_symlink_root_dir_but_rejects_inside_symlinks_and_bad_roots() {
        use std::io::ErrorKind;
        use std::os::unix::fs::symlink;

        let uniq = SystemTime::now()
            .duration_since(SystemTime::UNIX_EPOCH)
            .unwrap()
            .as_nanos();
        let root = std::env::temp_dir().join(format!(
            "cgs-hf-symlink-root-{}-{uniq}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&root);

        let real_cache = root.join("scratch/huggingface");
        let link_cache = root.join("home/.cache/huggingface");
        let outside_dir = root.join("outside");
        std::fs::create_dir_all(&real_cache).unwrap();
        std::fs::create_dir_all(link_cache.parent().unwrap()).unwrap();
        std::fs::create_dir_all(&outside_dir).unwrap();
        symlink(&real_cache, &link_cache).unwrap();

        let outside_file = outside_dir.join("secret.bin");
        std::fs::write(&outside_file, b"TOP-SECRET").unwrap();

        // (a) Symlinked cache root directory works for creating, writing, and opening confined files
        //     (via both symlink-root-prefixed and canonical-root-prefixed paths)
        let canonical_real_cache = std::fs::canonicalize(&real_cache).unwrap();
        let valid_target = link_cache.join("hf/cgm-atlas/resolve/main/bundle.cgs1");
        let confined = validate_cache_path_no_symlink(&link_cache, &valid_target, true)
            .expect("symlinked HF cache root resolving to a real directory must succeed");
        assert!(confined.starts_with(&canonical_real_cache));
        std::fs::write(&confined, b"REAL-BUNDLE").unwrap();
        let opened = open_confined_cache_file_nofollow(&link_cache, &valid_target)
            .expect("open_confined_cache_file_nofollow must succeed under symlinked root");
        drop(opened);

        let canonical_target = canonical_real_cache.join("hf/cgm-atlas/resolve/main/bundle.cgs1");
        let confined_via_canon = validate_cache_path_no_symlink(&link_cache, &canonical_target, false)
            .expect("canonical-root-prefixed path under symlinked root must succeed");
        assert_eq!(confined_via_canon, confined);

        // (b) Escaping symlinks and `..` traversal INSIDE the symlinked cache root are STILL rejected
        let inner_file_link = real_cache.join("hf/cgm-atlas/resolve/main/escape.bin");
        symlink(&outside_file, &inner_file_link).unwrap();
        let err_file =
            validate_cache_path_no_symlink(&link_cache, &link_cache.join("hf/cgm-atlas/resolve/main/escape.bin"), false)
                .expect_err("file symlink inside symlinked cache root must be rejected");
        assert_eq!(err_file.kind(), ErrorKind::PermissionDenied);

        let inner_dir_link = real_cache.join("hf/evil-repo");
        symlink(&outside_dir, &inner_dir_link).unwrap();
        let err_dir =
            validate_cache_path_no_symlink(&link_cache, &link_cache.join("hf/evil-repo/secret.bin"), false)
                .expect_err("dir symlink inside symlinked cache root must be rejected");
        assert_eq!(err_dir.kind(), ErrorKind::PermissionDenied);

        let err_parent_escape =
            validate_cache_path_no_symlink(&link_cache, &link_cache.join("hf/../../outside/secret.bin"), false)
                .expect_err(".. traversal inside symlinked cache root must be rejected");
        assert_eq!(err_parent_escape.kind(), ErrorKind::PermissionDenied);

        // (c) Non-directory, symlink-to-file, broken symlink (incl. trailing slash / create_parents),
        //     symlink loop, and missing root fail cleanly
        let regular_file = root.join("not_a_dir");
        std::fs::write(&regular_file, b"plain-file").unwrap();
        let err_reg =
            validate_cache_path_no_symlink(&regular_file, &regular_file.join("hf/a.bin"), false)
                .expect_err("regular-file cache root must fail");
        assert_eq!(err_reg.kind(), ErrorKind::PermissionDenied);

        let link_to_file = root.join("link_to_file");
        symlink(&regular_file, &link_to_file).unwrap();
        let err_link_file =
            validate_cache_path_no_symlink(&link_to_file, &link_to_file.join("hf/a.bin"), false)
                .expect_err("symlink-to-file cache root must fail");
        assert_eq!(err_link_file.kind(), ErrorKind::PermissionDenied);

        let broken_link = root.join("broken_link");
        symlink(root.join("does_not_exist_target"), &broken_link).unwrap();
        let err_broken =
            validate_cache_path_no_symlink(&broken_link, &broken_link.join("hf/a.bin"), false)
                .expect_err("broken symlink cache root must fail");
        assert_eq!(err_broken.kind(), ErrorKind::PermissionDenied);

        let err_broken_create =
            validate_cache_path_no_symlink(&broken_link, &broken_link.join("hf/a.bin"), true)
                .expect_err("broken symlink cache root with create_parents=true must fail");
        assert_eq!(err_broken_create.kind(), ErrorKind::PermissionDenied);

        let broken_link_slash = PathBuf::from(format!("{}/", broken_link.display()));
        let err_broken_slash =
            validate_cache_path_no_symlink(&broken_link_slash, &broken_link_slash.join("hf/a.bin"), true)
                .expect_err("trailing-slash broken symlink cache root must fail");
        assert_eq!(err_broken_slash.kind(), ErrorKind::PermissionDenied);

        let loop_a = root.join("loop_a");
        let loop_b = root.join("loop_b");
        symlink(&loop_b, &loop_a).unwrap();
        symlink(&loop_a, &loop_b).unwrap();
        let err_loop =
            validate_cache_path_no_symlink(&loop_a, &loop_a.join("hf/a.bin"), false)
                .expect_err("symlink loop cache root must fail with PermissionDenied");
        assert_eq!(err_loop.kind(), ErrorKind::PermissionDenied);

        let missing_root = root.join("missing_cache_root");
        let err_missing =
            validate_cache_path_no_symlink(&missing_root, &missing_root.join("hf/a.bin"), false)
                .expect_err("missing cache root with create_parents=false must fail cleanly");
        assert_eq!(err_missing.kind(), ErrorKind::NotFound);

        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn test_invalid_206_content_range_cleans_stale_part_and_recovers() {
        use axum::{routing::get, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::AsyncReadExt;

        let root = std::env::temp_dir().join(format!(
            "cgs-invalid-206-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let cache_dir = root.join("cache");
        let state = AppState::new("ui/dist", &cache_dir);

        // Seed a stale `.part` file so the first request sends `Range: bytes=4-`
        let dest = cache_dir.join("hf/repo/resolve/main/cube.bin");
        let (part_path, part_meta_path) = part_paths_for_dest(&dest);
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::write(&part_path, b"PART").unwrap();
        std::fs::write(&part_meta_path, b"{}").unwrap();

        let attempts = Arc::new(AtomicUsize::new(0));
        let saw_range_on_second = Arc::new(AtomicUsize::new(0));
        let attempts_c = Arc::clone(&attempts);
        let saw_range_c = Arc::clone(&saw_range_on_second);
        let mock = Router::new().route(
            "/cube.bin",
            get(move |headers: axum::http::HeaderMap| {
                let att = Arc::clone(&attempts_c);
                let saw = Arc::clone(&saw_range_c);
                async move {
                    let n = att.fetch_add(1, Ordering::SeqCst);
                    if n == 0 {
                        // Upstream returns 206 with mismatched Content-Range start (bytes 0-3/10 instead of 4-...)
                        (
                            StatusCode::PARTIAL_CONTENT,
                            [(axum::http::header::CONTENT_RANGE, "bytes 0-3/10")],
                            "PART",
                        )
                            .into_response()
                    } else {
                        if headers.contains_key(axum::http::header::RANGE) {
                            saw.fetch_add(1, Ordering::SeqCst);
                        }
                        (StatusCode::OK, "CLEAN_FULL_PAYLOAD").into_response()
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let url = format!("http://{addr}/cube.bin");
        let first = fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, false, true).await;
        assert!(
            first.is_err(),
            "first request with mismatched 206 Content-Range must fail"
        );
        assert!(
            !part_path.exists(),
            "stale .part file must be removed on invalid 206 Content-Range"
        );
        assert!(
            !part_meta_path.exists(),
            "stale .part.meta file must be removed on invalid 206 Content-Range"
        );

        let (mut file, hdr) =
            fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, false, true)
                .await
                .expect("retry after invalid 206 must recover cleanly from byte 0");
        assert_eq!(hdr, "MISS");
        assert_eq!(
            saw_range_on_second.load(Ordering::SeqCst),
            0,
            "retry must not send stale Range header"
        );
        let mut out = Vec::new();
        file.read_to_end(&mut out).await.unwrap();
        assert_eq!(out, b"CLEAN_FULL_PAYLOAD");

        srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn sidecar_sha256_is_its_own_field_and_an_etag_is_never_read_as_one() {
        let tmp = crate::test_temp::unique_test_dir("cgs-sidecar-sha256");
        let dest = tmp.join("hf/repo/resolve/main/gas.cgs1");
        std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
        std::fs::write(&dest, b"bundle").unwrap();
        let sidecar = cgs_core::atlas::cache_meta_sidecar_path(&dest).unwrap();
        let sha = cgs_core::derived_cache::sha256_hex(b"bundle");
        // a sidecar written before the field existed: Hugging Face's Xet key as the ETag, 64 hex digits
        let xet = "0136baf9d74d1c10240a72a3361f2390ceb71bc49ef1b5bc6e25af532084c989";
        std::fs::write(&sidecar, format!(r#"{{"etag":"\"{xet}\""}}"#)).unwrap();
        assert_eq!(cached_sha256(&tmp, &dest), None, "an ETag is not a content hash");

        // recording keeps the validators and is read back
        record_cached_sha256(&tmp, &dest, &sha.to_ascii_uppercase());
        assert_eq!(cached_sha256(&tmp, &dest), Some(sha.clone()));
        let meta = read_hf_meta_confined(&tmp, &sidecar).unwrap();
        assert_eq!(meta.etag, Some(format!("\"{xet}\"")));
        let on_disk: serde_json::Value = serde_json::from_slice(&std::fs::read(&sidecar).unwrap()).unwrap();
        assert_eq!(on_disk, serde_json::json!({ "etag": format!("\"{xet}\""), "sha256": sha }));

        // no sidecar yet (the host sent no validators): one with the hash alone is written and read
        std::fs::remove_file(&sidecar).unwrap();
        record_cached_sha256(&tmp, &dest, &sha);
        assert_eq!(cached_sha256(&tmp, &dest), Some(sha.clone()));

        // a value that is not 64 hex digits is ignored, the rest of the sidecar still counts
        for bad in ["", "abc", &"g".repeat(64), &"a".repeat(63), &"a".repeat(65)] {
            std::fs::write(&sidecar, serde_json::json!({ "etag": "\"v1\"", "sha256": bad }).to_string()).unwrap();
            assert_eq!(cached_sha256(&tmp, &dest), None, "{bad:?}");
            assert_eq!(read_hf_meta_confined(&tmp, &sidecar).unwrap().etag.as_deref(), Some("\"v1\""));
        }
        // unreadable sidecars read as "no hash"
        std::fs::write(&sidecar, b"not json").unwrap();
        assert_eq!(cached_sha256(&tmp, &dest), None);
    }

    #[tokio::test]
    async fn test_hf_cache_upstream_miss_hit_prefer_local_and_etag_revalidation() {
        use axum::{routing::get, Router};
        use std::sync::{
            atomic::{AtomicUsize, Ordering},
            Arc,
        };
        use tokio::io::AsyncReadExt;

        let root = std::env::temp_dir().join(format!(
            "cgs-hf-cache-flow-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        ));
        let _ = std::fs::remove_dir_all(&root);
        let cache_dir = root.join("cache");
        let state = AppState::new("ui/dist", &cache_dir)
            .with_disk_cache(
                cgs_core::atlas::DiskCache::new(&cache_dir)
                    .with_ttls(Duration::from_secs(60), Duration::from_secs(60)),
            )
            .with_hf_token("hf_secret_test_token");

        let upstream_hits = Arc::new(AtomicUsize::new(0));
        let reval_304_hits = Arc::new(AtomicUsize::new(0));
        let auth_leaked = Arc::new(AtomicUsize::new(0));
        let hits_c = Arc::clone(&upstream_hits);
        let r304_c = Arc::clone(&reval_304_hits);
        let leak_c = Arc::clone(&auth_leaked);

        let mock = Router::new().route(
            "/catalog.json",
            get(move |headers: axum::http::HeaderMap| {
                let h = Arc::clone(&hits_c);
                let r = Arc::clone(&r304_c);
                let l = Arc::clone(&leak_c);
                async move {
                    h.fetch_add(1, Ordering::SeqCst);
                    if headers.contains_key(axum::http::header::AUTHORIZATION) {
                        // Localhost mock is not huggingface.co, so hf_token must NOT be forwarded!
                        l.fetch_add(1, Ordering::SeqCst);
                    }
                    if headers
                        .get(axum::http::header::IF_NONE_MATCH)
                        .and_then(|v| v.to_str().ok())
                        == Some("\"etag-v1\"")
                    {
                        r.fetch_add(1, Ordering::SeqCst);
                        return (
                            StatusCode::NOT_MODIFIED,
                            [(axum::http::header::ETAG, "\"etag-v1\"")],
                        )
                            .into_response();
                    }
                    (
                        StatusCode::OK,
                        [(axum::http::header::ETAG, "\"etag-v1\"")],
                        r#"{"items":[1,2,3]}"#,
                    )
                        .into_response()
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, mock).await;
        });

        let url = format!("http://{addr}/catalog.json");
        let dest = cache_dir.join("hf/test/catalog.json");

        // 1. Cold fetch -> MISS
        let (mut f1, hdr1) =
            fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, false, false)
                .await
                .unwrap();
        assert_eq!(hdr1, "MISS");
        let mut b1 = Vec::new();
        f1.read_to_end(&mut b1).await.unwrap();
        assert_eq!(b1, br#"{"items":[1,2,3]}"#);
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
        assert_eq!(
            auth_leaked.load(Ordering::SeqCst),
            0,
            "hf_token must never be forwarded to non-huggingface.co hosts"
        );

        // 2. Warm fetch -> HIT without contacting upstream
        let (_, hdr2) =
            fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, false, false)
                .await
                .unwrap();
        assert_eq!(hdr2, "HIT");
        assert_eq!(upstream_hits.load(Ordering::SeqCst), 1);
        // a download stores the validators only; the content hash is recorded by whoever hashed the file
        assert_eq!(cached_sha256(&cache_dir, &dest), None);
        let sha = cgs_core::derived_cache::sha256_hex(&b1);
        record_cached_sha256(&cache_dir, &dest, &sha);

        // 3. Age the cached file past TTL -> with prefer_local=true, serves STALE offline without upstream
        let stale_time = std::time::SystemTime::now() - Duration::from_secs(300);
        std::fs::OpenOptions::new()
            .write(true)
            .open(&dest)
            .unwrap()
            .set_modified(stale_time)
            .unwrap();
        let (_, hdr3) =
            fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, true, false)
                .await
                .unwrap();
        assert_eq!(hdr3, "STALE");
        assert_eq!(
            upstream_hits.load(Ordering::SeqCst),
            1,
            "prefer_local must serve stale cached file without hitting upstream"
        );

        // 4. With prefer_local=false, revalidates via If-None-Match -> 304 -> HIT (refreshed)
        let (_, hdr4) =
            fetch_and_cache_to_disk_with_opts(&state, &url, &dest, None, false, false)
                .await
                .unwrap();
        assert_eq!(hdr4, "HIT");
        assert_eq!(reval_304_hits.load(Ordering::SeqCst), 1);
        // 304: the bytes are the same, so their recorded hash survives the sidecar rewrite
        assert_eq!(cached_sha256(&cache_dir, &dest), Some(sha));
        let sidecar = cgs_core::atlas::cache_meta_sidecar_path(&dest).unwrap();
        assert_eq!(read_hf_meta_confined(&cache_dir, &sidecar).unwrap().etag.as_deref(), Some("\"etag-v1\""));

        srv.abort();
        let _ = std::fs::remove_dir_all(&root);
    }

    #[test]
    fn test_if_none_match_rfc9110_unit() {
        let make_headers = |vals: &[&str]| -> HeaderMap {
            let mut h = HeaderMap::new();
            for v in vals {
                h.append(header::IF_NONE_MATCH, HeaderValue::from_str(v).unwrap());
            }
            h
        };

        // Exact strong quoted match
        assert!(crate::if_none_match_matches(
            &make_headers(&["\"abc123\""]),
            "\"abc123\""
        ));
        // Mismatched tag
        assert!(!crate::if_none_match_matches(
            &make_headers(&["\"other\""]),
            "\"abc123\""
        ));
        // Weak comparison: W/"..." matches strong "..." and vice versa (RFC 9110 §8.8.3.2)
        assert!(crate::if_none_match_matches(
            &make_headers(&["W/\"abc123\""]),
            "\"abc123\""
        ));
        assert!(crate::if_none_match_matches(
            &make_headers(&["\"abc123\""]),
            "W/\"abc123\""
        ));
        assert!(crate::if_none_match_matches(
            &make_headers(&["W/\"abc123\""]),
            "W/\"abc123\""
        ));
        // Case-sensitive weak prefix: lowercase w/ does not match strong tag per RFC 9110 §8.8.3
        assert!(!crate::if_none_match_matches(
            &make_headers(&["w/\"abc123\""]),
            "\"abc123\""
        ));
        // Comma-separated list with weak tag
        assert!(crate::if_none_match_matches(
            &make_headers(&["\"first\", W/\"abc123\", \"last\""]),
            "\"abc123\""
        ));
        // Embedded comma inside double-quoted entity-tag
        assert!(crate::if_none_match_matches(
            &make_headers(&["\"x,y\", \"a,b\""]),
            "\"a,b\""
        ));
        assert!(!crate::if_none_match_matches(
            &make_headers(&["\"a,b\""]),
            "\"a\""
        ));
        // Wildcard *
        assert!(crate::if_none_match_matches(
            &make_headers(&["*"]),
            "\"anything\""
        ));
        // Multiple If-None-Match header lines
        assert!(crate::if_none_match_matches(
            &make_headers(&["\"first\"", "W/\"abc123\""]),
            "\"abc123\""
        ));
        // Empty header / empty target never match
        assert!(!crate::if_none_match_matches(&HeaderMap::new(), "\"abc123\""));
        assert!(!crate::if_none_match_matches(&make_headers(&["\"\""]), ""));
    }

    #[tokio::test]
    async fn test_hosted_catalog_and_spectrum_etag_304_conditional_caching() {
        use axum::body::Body;
        use axum::http::Request;
        use flate2::{write::GzEncoder, Compression};
        use http_body_util::BodyExt;
        use std::io::Write;
        use tower::ServiceExt;

        let tmp_cache_guard =
            crate::test_temp::TestTempDir::new("cgs-server-test-hosted-etag-304");
        let tmp_cache = tmp_cache_guard.path().to_path_buf();
        let hf_obj_dir = tmp_cache.join("hf/tng50-mwm31-web-3/resolve/main/900001");
        std::fs::create_dir_all(hf_obj_dir.join("s")).unwrap();

        let catalog_json = serde_json::json!({
            "version": 2,
            "ions": ["HI", "OVI"],
            "galaxy": { "sim": "TNG50-1", "subhalo_id": 900001, "R200c_kpc": 350.0 },
            "entries": [{
                "id": "rand_b045_a120_s99",
                "orientation": "random",
                "b_kpc": 45.2,
                "azimuth_deg": 120.0,
                "v_sys": 12.5,
                "source": "library",
                "lines": ["HI", "OVI"],
                "logN": { "HI": 17.4, "OVI": 14.55 },
                "has_components": true,
                "rank": 1,
                "n_showcase_ions": 2,
                "star": true
            }]
        });
        std::fs::write(
            hf_obj_dir.join("catalog.json"),
            serde_json::to_vec(&catalog_json).unwrap(),
        )
        .unwrap();

        // Minimal valid TNGS v2 binary payload (2 lines: HI, OVI)
        let mut raw_bin = Vec::new();
        raw_bin.extend_from_slice(b"TNGS");
        raw_bin.push(2u8); // version
        raw_bin.push(2u8); // n_lines
        raw_bin.extend_from_slice(&[0u8, 0u8]);
        raw_bin.extend_from_slice(&12.5f64.to_le_bytes()); // v_sys
        for (key, lam, flux) in [
            (b"HI\0\0\0\0\0\0", 1215.67f64, [65535u16, 16384, 65535]),
            (b"OVI\0\0\0\0\0", 1031.926f64, [65535u16, 32768, 65535]),
        ] {
            raw_bin.extend_from_slice(key);
            raw_bin.extend_from_slice(&(flux.len() as u32).to_le_bytes());
            raw_bin.extend_from_slice(&[0u8; 4]);
            raw_bin.extend_from_slice(&(-500.0f64).to_le_bytes()); // u0
            raw_bin.extend_from_slice(&1.0f64.to_le_bytes()); // du
            raw_bin.extend_from_slice(&lam.to_le_bytes()); // rest
            for sample in flux {
                raw_bin.extend_from_slice(&sample.to_le_bytes());
            }
        }
        let mut gz = GzEncoder::new(Vec::new(), Compression::default());
        gz.write_all(&raw_bin).unwrap();
        std::fs::write(
            hf_obj_dir.join("s/rand_b045_a120_s99.bin"),
            gz.finish().unwrap(),
        )
        .unwrap();

        let comps_json = serde_json::json!({
            "comp_keys": ["v", "dv", "logN", "dlogN", "b", "db", "region", "flag", "EW"],
            "entries": {
                "rand_b045_a120_s99": {
                    "OVI": [[10.0, 0.8, 14.55, 0.04, 24.0, 1.2, 0, 0, 195.0]]
                }
            }
        });
        std::fs::write(
            hf_obj_dir.join("components.json"),
            serde_json::to_vec(&comps_json).unwrap(),
        )
        .unwrap();

        let state = AppState::new("ui/dist", &tmp_cache);
        let app = crate::build_router(state.clone());
        let base_url =
            "https://huggingface.co/datasets/tanmay-starslab/tng50-mwm31-web-3/resolve/main/900001/";

        // --- 1. GET /api/hosted/catalog ---
        let cat_uri = format!("/api/hosted/catalog?base_url={base_url}");
        let r1 = app
            .clone()
            .oneshot(Request::builder().uri(&cat_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(r1.status(), StatusCode::OK);
        let cat_etag = r1
            .headers()
            .get(header::ETAG)
            .expect("catalog response must include ETag")
            .to_str()
            .unwrap()
            .to_string();
        assert!(cat_etag.starts_with('"') && cat_etag.ends_with('"'));
        assert!(r1.headers().get(header::CACHE_CONTROL).is_some());
        let r1_body = r1.into_body().collect().await.unwrap().to_bytes();
        assert!(!r1_body.is_empty());

        // Exact If-None-Match -> 304 Not Modified with empty body + matching ETag + x-cgs-cache: HIT
        let r2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&cat_uri)
                    .header(header::IF_NONE_MATCH, &cat_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(r2.headers().get(header::ETAG).unwrap(), cat_etag.as_str());
        assert!(r2.headers().get(header::CACHE_CONTROL).is_some());
        assert_eq!(r2.headers().get("x-cgs-cache").unwrap(), "HIT");
        let r2_body = r2.into_body().collect().await.unwrap().to_bytes();
        assert!(r2_body.is_empty(), "304 body must be empty");

        // Weak W/"<etag>" and comma-separated If-None-Match list -> 304 Not Modified
        let weak_list = format!("\"other\", W/{cat_etag}, \"another\"");
        let r3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&cat_uri)
                    .header(header::IF_NONE_MATCH, &weak_list)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r3.status(), StatusCode::NOT_MODIFIED);
        assert!(r3.into_body().collect().await.unwrap().to_bytes().is_empty());

        // Wildcard If-None-Match: * -> 304 Not Modified
        let r_star = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&cat_uri)
                    .header(header::IF_NONE_MATCH, "*")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r_star.status(), StatusCode::NOT_MODIFIED);

        // Mismatched If-None-Match -> 200 OK with full body
        let r4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&cat_uri)
                    .header(header::IF_NONE_MATCH, "\"stale-etag\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(r4.status(), StatusCode::OK);
        assert_eq!(r4.headers().get(header::ETAG).unwrap(), cat_etag.as_str());
        let r4_body = r4.into_body().collect().await.unwrap().to_bytes();
        assert!(!r4_body.is_empty());

        // --- 2. GET /api/hosted/spectrum ---
        let spec_uri = format!(
            "/api/hosted/spectrum?base_url={base_url}&sid=rand_b045_a120_s99"
        );
        let s1 = app
            .clone()
            .oneshot(Request::builder().uri(&spec_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(s1.status(), StatusCode::OK);
        let spec_etag = s1
            .headers()
            .get(header::ETAG)
            .expect("spectrum response must include ETag")
            .to_str()
            .unwrap()
            .to_string();
        assert!(spec_etag.starts_with('"') && spec_etag.ends_with('"'));
        assert_eq!(
            s1.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=86400"
        );
        let s1_body = s1.into_body().collect().await.unwrap().to_bytes();
        assert!(!s1_body.is_empty());

        // Exact If-None-Match -> 304 Not Modified with empty body + matching ETag + x-cgs-cache: HIT
        let s2 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&spec_uri)
                    .header(header::IF_NONE_MATCH, &spec_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(s2.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(s2.headers().get(header::ETAG).unwrap(), spec_etag.as_str());
        assert_eq!(
            s2.headers().get(header::CACHE_CONTROL).unwrap(),
            "public, max-age=86400"
        );
        assert_eq!(s2.headers().get("x-cgs-cache").unwrap(), "HIT");
        assert!(s2.into_body().collect().await.unwrap().to_bytes().is_empty());

        // Weak + comma-separated list on spectrum -> 304 Not Modified
        let s3 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&spec_uri)
                    .header(
                        header::IF_NONE_MATCH,
                        format!("\"nope\", W/{spec_etag}"),
                    )
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(s3.status(), StatusCode::NOT_MODIFIED);
        assert!(s3.into_body().collect().await.unwrap().to_bytes().is_empty());

        // Mismatched If-None-Match -> 200 OK with full body and deterministic identical ETag
        let s4 = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri(&spec_uri)
                    .header(header::IF_NONE_MATCH, "\"wrong-etag\"")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(s4.status(), StatusCode::OK);
        assert_eq!(s4.headers().get(header::ETAG).unwrap(), spec_etag.as_str());
        let s4_body = s4.into_body().collect().await.unwrap().to_bytes();
        assert!(!s4_body.is_empty());

        // Degraded component retrieval (entry.has_components == true, components.json missing,
        // and upstream circuit open): requires revalidation (`no-cache`) instead of 24h max-age,
        // emits a new ETag, and still honors If-None-Match -> 304 Not Modified without network I/O.
        std::fs::remove_file(hf_obj_dir.join("components.json")).unwrap();
        for _ in 0..5 {
            state.circuit_breaker.record_failure("huggingface.co");
        }
        let s5 = app
            .clone()
            .oneshot(Request::builder().uri(&spec_uri).body(Body::empty()).unwrap())
            .await
            .unwrap();
        assert_eq!(s5.status(), StatusCode::OK);
        assert_eq!(
            s5.headers().get(header::CACHE_CONTROL).unwrap(),
            "no-cache",
            "degraded spectrum with missing components must require revalidation"
        );
        let degraded_etag = s5
            .headers()
            .get(header::ETAG)
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        assert_ne!(degraded_etag, spec_etag);
        let s6 = app
            .oneshot(
                Request::builder()
                    .uri(&spec_uri)
                    .header(header::IF_NONE_MATCH, &degraded_etag)
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(s6.status(), StatusCode::NOT_MODIFIED);
        assert_eq!(s6.headers().get(header::CACHE_CONTROL).unwrap(), "no-cache");
        assert!(s6.into_body().collect().await.unwrap().to_bytes().is_empty());
    }

    #[tokio::test]
    async fn r4_hosted_spectrum_rejects_invalid_params_traversal_sid_and_base_url() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("cgs-r4-hosted-spectrum");
        let ui_dir = tmp.join("ui");
        let data_dir = ui_dir.join("portals/cgm/data");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::write(data_dir.join("catalog.json"), r#"{"entries":[]}"#).unwrap();
        let state = AppState::new(&ui_dir, tmp.join("cache"));
        let app = crate::build_router(state.clone());

        for uri in [
            "/api/hosted/spectrum?base_url=/portals/cgm/data&impact_b=-0.1",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&impact_b=NaN",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&impact_b=inf",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&impact_b=-inf",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&impact_b=50.0",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&azimuth_deg=NaN",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&azimuth_deg=inf",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&azimuth_deg=400",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&azimuth_deg=-400",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&inclination_deg=NaN",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&inclination_deg=-inf",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&inclination_deg=181",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&inclination_deg=-181",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&half_box_kpc=0",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&half_box_kpc=-1",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&half_box_kpc=NaN",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&sid=../etc/passwd",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&sid=a/b",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&sid=%2e%2e",
            "/api/hosted/spectrum?base_url=/portals/cgm/data&sid=.",
            "/api/hosted/spectrum?base_url=http://169.254.169.254/latest/meta-data/",
            "/api/hosted/spectrum?base_url=https://evil.example/x",
            "/api/hosted/spectrum?base_url=/portals/cgm/%2e%2e/",
        ] {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            let status = resp.status();
            let body = resp.into_body().collect().await.unwrap().to_bytes();
            let json: serde_json::Value = serde_json::from_slice(&body)
                .unwrap_or_else(|e| panic!("uri={uri} status={status} non-JSON: {e}"));
            assert_eq!(status, StatusCode::BAD_REQUEST, "uri={uri} json={json}");
            assert!(json["error"].as_str().is_some_and(|s| !s.is_empty()));
        }

        // Control chars rejected by confined_upstream_url / normalize_hosted_base_url
        let base = "https://huggingface.co/datasets/tanmay-starslab";
        assert_eq!(confined_upstream_url(&format!("{base}/a\u{0007}b"), base), None);
        assert_eq!(normalize_hosted_base_url(&format!("{base}/cgm\u{001b}")), None);

        // fetch_hosted_asset_bytes rejects query/fragment/encoded/backslash/control chars in rel_path
        for rel in ["a?x=1", "a#frag", "%2e%2e/x", "a\\b", "a\u{0007}b"] {
            let err = fetch_hosted_asset_bytes(&state, "/portals/cgm/data/", rel, 1024)
                .await
                .unwrap_err();
            assert_eq!(err.0, StatusCode::BAD_REQUEST, "rel={rel:?}");
        }

        // Non-finite catalog entry must never beat a finite sightline entry
        let catalog = HostedCatalog {
            galaxy: Some(serde_json::json!({ "half_box_kpc": 200.0 })),
            entries: vec![
                HostedSightlineEntry {
                    id: "bad_nan".to_string(),
                    b_kpc: f64::NAN,
                    azimuth_deg: 0.0,
                    ..Default::default()
                },
                HostedSightlineEntry {
                    id: "good".to_string(),
                    b_kpc: 50.0,
                    azimuth_deg: 0.0,
                    ..Default::default()
                },
            ],
            ..Default::default()
        };
        let picked = select_hosted_entry(&catalog, None, Some(0.25), Some(0.0), None, None).unwrap();
        assert_eq!(picked.id, "good");

        // confined_file_len handles missing, regular, and escaping symlink paths
        let root = state.cache.root();
        assert_eq!(confined_file_len(root, &root.join("missing.cgs1")).unwrap(), None);
        let ok_file = root.join("hf/ok/gas.cgs1");
        std::fs::create_dir_all(ok_file.parent().unwrap()).unwrap();
        std::fs::write(&ok_file, b"abcd").unwrap();
        assert_eq!(confined_file_len(root, &ok_file).unwrap(), Some(4));
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            let outside = tmp.join("outside.cgs1");
            std::fs::write(&outside, b"secret").unwrap();
            let sym = root.join("hf/sym/gas.cgs1");
            std::fs::create_dir_all(sym.parent().unwrap()).unwrap();
            symlink(&outside, &sym).unwrap();
            assert_eq!(
                confined_file_len(root, &sym).unwrap_err().kind(),
                std::io::ErrorKind::PermissionDenied
            );
        }
    }

    #[tokio::test]
    async fn r5_hf_cache_rejects_traversal_double_slashes_control_oversize_and_reserved_names() {
        use axum::body::Body;
        use axum::http::Request;
        use http_body_util::BodyExt;
        use tower::ServiceExt;

        let tmp = crate::test_temp::unique_test_dir("r5-hf-cache-traversal");
        let cache_dir = tmp.join("cache");
        let valid_file = cache_dir.join("hf/valid-repo/resolve/main/cube.bin");
        std::fs::create_dir_all(valid_file.parent().unwrap()).unwrap();
        std::fs::write(&valid_file, b"VALID_HF_BYTES").unwrap();

        let state = AppState::new(tmp.join("ui"), &cache_dir);
        let app = crate::build_router(state);

        let too_long = "a".repeat(MAX_HF_CACHE_URL_LEN);
        let bad_uris = vec![
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo//cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab//cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/./cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/../other/cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo%2f..%2fetc%2fpasswd".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo%2F%2Fcube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo%5ccube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/%2e%2e/cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/%252e%252e/cube.bin".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin%0a".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin%0d".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin%09".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/cube.bin%00".to_string(),
            format!("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/{too_long}.bin"),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.part".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.part.meta".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.cgs-meta.json".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.123.0.tmp".to_string(),
            "/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/repo/.cube.bin.cgs-tmp".to_string(),
            "/api/hf/cgm/.catalog.json.cgs-meta.json".to_string(),
            "/api/hf/cgm/.catalog.json.part".to_string(),
            "/api/hf/cgm/.catalog.json.1.2.tmp".to_string(),
        ];

        for uri in bad_uris {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(
                resp.status(),
                StatusCode::BAD_REQUEST,
                "expected 400 Bad Request for {uri}"
            );
            assert_eq!(
                resp.headers()
                    .get(header::X_CONTENT_TYPE_OPTIONS)
                    .and_then(|v| v.to_str().ok()),
                Some("nosniff")
            );
            assert_eq!(
                resp.headers()
                    .get(header::CONTENT_SECURITY_POLICY)
                    .and_then(|v| v.to_str().ok()),
                Some("sandbox")
            );
        }

        // Valid cached file remains completely intact
        let ok_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/hf-cache?url=https://huggingface.co/datasets/tanmay-starslab/valid-repo/resolve/main/cube.bin")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(ok_resp.status(), StatusCode::OK);
        assert_eq!(ok_resp.headers().get("x-cgs-cache").unwrap(), "HIT");
        let body = ok_resp.into_body().collect().await.unwrap().to_bytes();
        assert_eq!(&body[..], b"VALID_HF_BYTES");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r5_hf_cache_evicts_corrupt_zero_byte_entry_and_handles_oversized_or_corrupt_meta() {
        use axum::routing::get;
        use axum::Router;
        use tokio::io::AsyncReadExt;

        let upstream = Router::new().route("/zero.bin", get(|| async { (StatusCode::OK, "RECOVERED_DATA") }));
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp = crate::test_temp::unique_test_dir("r5-hf-cache-zero-meta");
        let cache_dir = tmp.join("cache");
        let mut state = AppState::new(tmp.join("ui"), &cache_dir);
        state.hosted_http_client = reqwest::Client::new();

        // 1. Corrupt 0-byte cached file + sidecar must not be served as HIT/STALE
        let zero_path = cache_dir.join("hf/test/zero.bin");
        std::fs::create_dir_all(zero_path.parent().unwrap()).unwrap();
        std::fs::write(&zero_path, b"").unwrap();
        let zero_sidecar = cgs_core::atlas::cache_meta_sidecar_path(&zero_path).unwrap();
        std::fs::write(&zero_sidecar, br#"{"etag":"\"stale-zero\""}"#).unwrap();

        assert_eq!(check_cache_file_status(&state.cache, &zero_path).await, None);
        assert!(!zero_path.exists(), "0-byte corrupt cache file must be removed");
        assert!(!zero_sidecar.exists(), "sidecar of 0-byte file must be removed");

        // Re-seed 0-byte file and confirm prefer_local=true refetches instead of serving empty 200
        std::fs::write(&zero_path, b"").unwrap();
        let (mut f, hdr) = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/zero.bin"),
            &zero_path,
            None,
            true,
            false,
        )
        .await
        .unwrap();
        assert_eq!(hdr, "MISS");
        let mut got = Vec::new();
        f.read_to_end(&mut got).await.unwrap();
        assert_eq!(got, b"RECOVERED_DATA");

        // 2. Corrupted JSON, oversized (>8 KiB), and control-char sidecar metadata return None safely
        let valid_path = cache_dir.join("hf/test/meta.bin");
        std::fs::write(&valid_path, b"NON_EMPTY").unwrap();
        let meta_path = cgs_core::atlas::cache_meta_sidecar_path(&valid_path).unwrap();

        std::fs::write(&meta_path, b"{not valid json").unwrap();
        assert!(read_hf_meta_confined(&cache_dir, &meta_path).is_none());

        let huge_meta = format!(r#"{{"etag":"\"{}\"","last_modified":null}}"#, "x".repeat(MAX_HF_META_BYTES as usize + 64));
        std::fs::write(&meta_path, huge_meta).unwrap();
        assert!(read_hf_meta_confined(&cache_dir, &meta_path).is_none());

        std::fs::write(&meta_path, "{\"etag\":\"\\\"bad\\r\\ninjected\\\"\"}").unwrap();
        assert!(read_hf_meta_confined(&cache_dir, &meta_path).is_none());

        // Fallback ETag computation still works cleanly despite corrupt sidecar
        let file = tokio::fs::File::open(&valid_path).await.unwrap();
        let fallback_etag = compute_cached_hf_etag(&state.cache, &valid_path, &file).await;
        assert!(fallback_etag.is_some());

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[tokio::test]
    async fn r5_hf_cache_partial_download_safety_content_range_validator_mismatch_and_cleanup() {
        use axum::{body::Body, routing::get, Router};
        use futures_util::stream;
        use http_body_util::BodyExt;
        use std::convert::Infallible;
        use std::sync::atomic::AtomicUsize;
        use tokio::io::AsyncReadExt;

        // 1. Strict Content-Range parsing unit checks
        assert_eq!(parse_content_range("bytes 10-19/20"), Some((10, 19, Some(20))));
        assert_eq!(parse_content_range("bytes 10-19/*"), Some((10, 19, None)));
        assert_eq!(parse_content_range("bytes 10-9/20"), None);
        assert_eq!(parse_content_range("bytes 10-20/20"), None);
        assert_eq!(parse_content_range("bytes 0-0/0"), None);
        assert_eq!(parse_content_range("bytes 10-/20"), None);
        assert_eq!(parse_content_range("bytes +10-19/20"), None);
        assert_eq!(parse_content_range("items 0-9/10"), None);

        let mismatch_hits = Arc::new(AtomicUsize::new(0));
        let mismatch_hits_r = Arc::clone(&mismatch_hits);
        let upstream = Router::new()
            .route(
                "/unexpected-206.bin",
                get(|| async {
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, "bytes 0-3/10")],
                        "PART",
                    )
                }),
            )
            .route(
                "/unexpected-304.bin",
                get(|| async { StatusCode::NOT_MODIFIED }),
            )
            .route(
                "/bad-range-window.bin",
                get(|| async {
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, "bytes 5-7/10")],
                        "567",
                    )
                }),
            )
            .route(
                "/truncated-206.bin",
                get(|| async {
                    // Chunked stream ends after 2 bytes while Content-Range promises 5 bytes (5..=9)
                    let body = Body::from_stream(stream::iter([Ok::<_, Infallible>(Bytes::from_static(b"56"))]));
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [(header::CONTENT_RANGE, "bytes 5-9/10")],
                        body,
                    )
                }),
            )
            .route(
                "/etag-mismatch.bin",
                get(move |headers: HeaderMap| {
                    let hits = Arc::clone(&mismatch_hits_r);
                    async move {
                        let n = hits.fetch_add(1, Ordering::SeqCst);
                        if n == 0 && headers.contains_key(header::RANGE) {
                            (
                                StatusCode::PARTIAL_CONTENT,
                                [
                                    (header::ETAG, "\"v2\""),
                                    (header::CONTENT_RANGE, "bytes 5-9/10"),
                                ],
                                "56789",
                            )
                                .into_response()
                        } else {
                            (StatusCode::OK, [(header::ETAG, "\"v2\"")], "NEW_FULL_V2")
                                .into_response()
                        }
                    }
                }),
            )
            .route(
                "/resume-404.bin",
                get(|| async { StatusCode::NOT_FOUND }),
            )
            .route(
                "/resume-204.bin",
                get(|| async { StatusCode::NO_CONTENT }),
            )
            .route(
                "/resume-ok.bin",
                get(|headers: HeaderMap| async move {
                    assert_eq!(
                        headers.get(header::RANGE).and_then(|v| v.to_str().ok()),
                        Some("bytes=5-")
                    );
                    assert_eq!(
                        headers.get(header::IF_RANGE).and_then(|v| v.to_str().ok()),
                        Some("\"v1\"")
                    );
                    (
                        StatusCode::PARTIAL_CONTENT,
                        [
                            (header::ETAG, "\"v1\""),
                            (header::CONTENT_RANGE, "bytes 5-9/10"),
                        ],
                        "56789",
                    )
                }),
            )
            .route(
                "/oversized-cl.bin",
                get(|| async { (StatusCode::OK, "0123456789ABCDEF") }),
            )
            .route(
                "/oversized-stream.bin",
                get(|| async {
                    let chunks = vec![
                        Ok::<_, Infallible>(Bytes::from_static(b"012345")),
                        Ok::<_, Infallible>(Bytes::from_static(b"6789AB")),
                    ];
                    (StatusCode::OK, Body::from_stream(stream::iter(chunks)))
                }),
            );

        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        let srv = tokio::spawn(async move {
            let _ = axum::serve(listener, upstream).await;
        });

        let tmp = crate::test_temp::unique_test_dir("r5-hf-cache-partial");
        let cache_dir = tmp.join("cache");
        let mut state = AppState::new(tmp.join("ui"), &cache_dir);
        state.hosted_http_client = reqwest::Client::new();

        let seed_part = |name: &str, bytes: &[u8], etag: Option<&str>| {
            let dest = cache_dir.join(format!("hf/test/{name}"));
            std::fs::create_dir_all(dest.parent().unwrap()).unwrap();
            let (part, part_meta) = part_paths_for_dest(&dest);
            std::fs::write(&part, bytes).unwrap();
            if let Some(tag) = etag {
                let meta = HfCacheMeta {
                    etag: Some(tag.to_string()),
                    ..Default::default()
                };
                write_hf_meta_confined(&cache_dir, &part_meta, &meta).unwrap();
            }
            (dest, part, part_meta)
        };

        // 2a. Unexpected 206 without Range is rejected with 502 and not cached
        let dest_u206 = cache_dir.join("hf/test/unexpected-206.bin");
        let err = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/unexpected-206.bin"),
            &dest_u206,
            None,
            false,
            false,
        )
        .await
        .expect_err("unexpected 206 must fail");
        assert_eq!(err.0, StatusCode::BAD_GATEWAY);
        assert!(!dest_u206.exists());
        let (p_u206, pm_u206) = part_paths_for_dest(&dest_u206);
        assert!(!p_u206.exists() && !pm_u206.exists());

        // 2b. Unexpected 304 without stale cache maps to 502 Bad Gateway
        let dest_u304 = cache_dir.join("hf/test/unexpected-304.bin");
        let err304 = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/unexpected-304.bin"),
            &dest_u304,
            None,
            false,
            false,
        )
        .await
        .expect_err("unexpected 304 must fail");
        assert_eq!(err304.0, StatusCode::BAD_GATEWAY);

        // 2c. Partial sub-window 206 (5-7/10) is rejected and cleans up .part/.part.meta
        let (dest_win, p_win, pm_win) = seed_part("bad-range-window.bin", b"01234", Some("\"v1\""));
        let err_win = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/bad-range-window.bin"),
            &dest_win,
            None,
            false,
            false,
        )
        .await
        .expect_err("sub-window 206 must be rejected");
        assert_eq!(err_win.0, StatusCode::BAD_GATEWAY);
        assert!(!dest_win.exists() && !p_win.exists() && !pm_win.exists());

        // 2d. Truncated 206 stream is rejected and cleans up .part/.part.meta
        let (dest_trunc, p_trunc, pm_trunc) = seed_part("truncated-206.bin", b"01234", Some("\"v1\""));
        let err_trunc = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/truncated-206.bin"),
            &dest_trunc,
            None,
            false,
            false,
        )
        .await
        .expect_err("truncated 206 stream must fail");
        assert_eq!(err_trunc.0, StatusCode::BAD_GATEWAY);
        assert!(!dest_trunc.exists() && !p_trunc.exists() && !pm_trunc.exists());

        // 2e. Mismatched ETag on 206 discards stale .part and refetches full v2 cleanly
        let (dest_mm, p_mm, pm_mm) = seed_part("etag-mismatch.bin", b"01234", Some("\"v1\""));
        let (mut f_mm, hdr_mm) = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/etag-mismatch.bin"),
            &dest_mm,
            None,
            false,
            false,
        )
        .await
        .expect("validator mismatch must retry cleanly from byte 0");
        assert_eq!(hdr_mm, "MISS");
        let mut mm_bytes = Vec::new();
        f_mm.read_to_end(&mut mm_bytes).await.unwrap();
        assert_eq!(mm_bytes, b"NEW_FULL_V2");
        assert!(!p_mm.exists() && !pm_mm.exists());
        assert_eq!(mismatch_hits.load(Ordering::SeqCst), 2);

        // 2f. Resume hitting 404 or 204 cleans up stale .part/.part.meta
        let (dest_404, p_404, pm_404) = seed_part("resume-404.bin", b"01234", Some("\"v1\""));
        let err_404 = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/resume-404.bin"),
            &dest_404,
            None,
            false,
            false,
        )
        .await
        .expect_err("resume 404 must fail");
        assert_eq!(err_404.0, StatusCode::NOT_FOUND);
        assert!(!p_404.exists() && !pm_404.exists());

        let (dest_204, p_204, pm_204) = seed_part("resume-204.bin", b"01234", Some("\"v1\""));
        let err_204 = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/resume-204.bin"),
            &dest_204,
            None,
            false,
            false,
        )
        .await
        .expect_err("resume 204 must fail");
        assert_eq!(err_204.0, StatusCode::BAD_GATEWAY);
        assert!(!p_204.exists() && !pm_204.exists());

        // 2g. Valid resume 206 appends, commits atomically, and cleans up .part/.part.meta
        let (dest_ok, p_ok, pm_ok) = seed_part("resume-ok.bin", b"01234", Some("\"v1\""));
        let (mut f_ok, hdr_ok) = fetch_and_cache_to_disk_with_opts(
            &state,
            &format!("http://{addr}/resume-ok.bin"),
            &dest_ok,
            None,
            false,
            false,
        )
        .await
        .expect("valid resume 206 must succeed");
        assert_eq!(hdr_ok, "MISS");
        let mut ok_bytes = Vec::new();
        f_ok.read_to_end(&mut ok_bytes).await.unwrap();
        assert_eq!(ok_bytes, b"0123456789");
        assert!(!p_ok.exists() && !pm_ok.exists());

        // 2h. Oversized Content-Length and chunked stream return 413 with hf_body_too_large and leave no temp files
        for path in ["oversized-cl.bin", "oversized-stream.bin"] {
            let dest = cache_dir.join(format!("hf/test/{path}"));
            let err_big = fetch_and_cache_to_disk_capped(
                &state,
                &format!("http://{addr}/{path}"),
                &dest,
                None,
                false,
                false,
                8,
            )
            .await
            .expect_err("oversized body must return 413");
            assert_eq!(err_big.0, StatusCode::PAYLOAD_TOO_LARGE);
            let resp = build_hf_error_response(err_big.0, err_big.1, "https://huggingface.co/datasets/tanmay-starslab/t/x.bin");
            assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
            let json: serde_json::Value =
                serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
            assert_eq!(json["code"], "hf_body_too_large");
            assert!(!dest.exists());
            let (p, pm) = part_paths_for_dest(&dest);
            assert!(!p.exists() && !pm.exists());
        }

        // Confirm error code for unsafe cache path is honest
        let unsafe_resp = build_hf_error_response(
            StatusCode::FORBIDDEN,
            "Unsafe HF cache path: Refusing symlink in HF cache path".to_string(),
            "https://huggingface.co/datasets/tanmay-starslab/t/x.bin",
        );
        let unsafe_json: serde_json::Value =
            serde_json::from_slice(&unsafe_resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert_eq!(unsafe_json["code"], "hf_unsafe_cache_path");

        srv.abort();
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
