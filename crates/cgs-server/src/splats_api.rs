//! Wave 96A & Wave 102C: Progressive `.cgs-splat` (`CGSSPLT1`) Prefix-Streaming
//! & Benchmark-Summary HTTP API (`GET /api/splats/status`, `GET /api/splats/prefix`,
//! `GET /api/splats/range`, `GET /api/splats/benchmark-summary`).
//!
//! Serves importance-sorted Astro-3DGS `.cgs-splat` files from an optional local
//! `CGS_SPLAT_DIR` with `O_NOFOLLOW` symlink defense, strict filename validation,
//! bounded concurrency, and `O(k)` progressive prefix reads for real-time 3D/2D
//! rendering (1D absorption spectroscopy remains strictly on native simulation
//! particles/Voronoi cells).

use crate::api_helpers::{bad_request, internal_error, json_error};
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::gaussian_splat::{
    decode_splat_record_bytes, encode_splat_pack_header, read_splat_pack_header, SplatError,
    SplatPackHeader, SplatPackLimits, SPLAT_PACK_HEADER_SIZE, SPLAT_RECORD_BYTES,
};
use cgs_core::packfile::{crc32_ieee, crc32_ieee_update};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::fs::{File, OpenOptions};
use std::io::{Read, Seek, SeekFrom};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::SystemTime;

/// Required file extension for Astro-3DGS splat packs served from `CGS_SPLAT_DIR`.
pub const SPLAT_PACK_EXTENSION: &str = ".cgs-splat";

/// Maximum accepted filename byte length for the `pack` query parameter.
const MAX_SPLAT_FILENAME_BYTES: usize = 255;

/// Minimum allowed progressive prefix fraction (`5%`).
pub const MIN_PREFIX_FRACTION: f64 = 0.05;

/// Maximum allowed progressive prefix fraction (`100%`).
pub const MAX_PREFIX_FRACTION: f64 = 1.0;

/// Default maximum number of concurrent blocking `.cgs-splat` prefix reads per server.
pub const MAX_CONCURRENT_SPLAT_STREAMS: usize = 4;

/// Maximum buffered response payload size (64 MiB, >1,000,000 splats) per prefix request.
pub const MAX_PREFIX_RESPONSE_BYTES: usize = 64 * 1024 * 1024;

/// Chunk size (64 KiB) used for streaming CRC32 verification during status scans.
const STATUS_CRC_CHUNK_BYTES: usize = 64 * 1024;

/// Maximum number of `.cgs-splat` files inspected in a single `GET /api/splats/status` scan.
pub const MAX_SPLAT_STATUS_SCAN_ENTRIES: usize = 256;

/// Maximum raw directory entries inspected per `GET /api/splats/status` call before
/// short-circuiting non-splat directory clutter.
const MAX_SPLAT_STATUS_RAW_SCAN_ENTRIES: usize = MAX_SPLAT_STATUS_SCAN_ENTRIES * 64;

/// Maximum number of cached `.cgs-splat` metadata entries retained per server.
const MAX_SPLAT_STATUS_CACHE_ENTRIES: usize = 512;

/// File metadata fingerprint used to invalidate cached `.cgs-splat` status entries
/// when a pack file is modified or atomically replaced on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash)]
pub struct SplatFileStamp {
    len: u64,
    modified: Option<SystemTime>,
    #[cfg(unix)]
    dev: u64,
    #[cfg(unix)]
    ino: u64,
    #[cfg(unix)]
    ctime: i64,
    #[cfg(unix)]
    ctime_nsec: i64,
}

impl SplatFileStamp {
    fn from_metadata(meta: &std::fs::Metadata) -> Self {
        #[cfg(unix)]
        use std::os::unix::fs::MetadataExt;

        Self {
            len: meta.len(),
            modified: meta.modified().ok(),
            #[cfg(unix)]
            dev: meta.dev(),
            #[cfg(unix)]
            ino: meta.ino(),
            #[cfg(unix)]
            ctime: meta.ctime(),
            #[cfg(unix)]
            ctime_nsec: meta.ctime_nsec(),
        }
    }
}

#[derive(Debug, Clone)]
struct CachedSplatStatus {
    stamp: SplatFileStamp,
    info: SplatFileInfo,
    last_used_seq: u64,
}

#[derive(Debug, Default)]
struct SplatStatusCacheInner {
    entries: HashMap<PathBuf, CachedSplatStatus>,
    seq: u64,
}

/// Metadata-validated LRU cache of verified `.cgs-splat` file status entries keyed by
/// canonical path and validated against `(len, mtime, dev, ino, ctime, ctime_nsec)` so
/// repeated `GET /api/splats/status` calls do not re-read or re-hash unchanged pack files.
#[derive(Debug, Default)]
pub struct SplatStatusCache {
    inner: Mutex<SplatStatusCacheInner>,
}

impl SplatStatusCache {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn get(&self, path: &Path, stamp: &SplatFileStamp) -> Option<SplatFileInfo> {
        let mut guard = self.inner.lock().ok()?;
        let next_seq = guard.seq.wrapping_add(1);
        if let Some(entry) = guard.entries.get_mut(path) {
            if entry.stamp == *stamp {
                entry.last_used_seq = next_seq;
                let info = entry.info.clone();
                guard.seq = next_seq;
                return Some(info);
            }
        }
        None
    }

    pub fn insert(&self, path: PathBuf, stamp: SplatFileStamp, info: SplatFileInfo) {
        if let Ok(mut guard) = self.inner.lock() {
            if !guard.entries.contains_key(&path)
                && guard.entries.len() >= MAX_SPLAT_STATUS_CACHE_ENTRIES
            {
                if let Some(lru_key) = guard
                    .entries
                    .iter()
                    .min_by_key(|(_, entry)| entry.last_used_seq)
                    .map(|(k, _)| k.clone())
                {
                    guard.entries.remove(&lru_key);
                }
            }
            guard.seq = guard.seq.wrapping_add(1);
            let seq = guard.seq;
            guard.entries.insert(
                path,
                CachedSplatStatus {
                    stamp,
                    info,
                    last_used_seq: seq,
                },
            );
        }
    }

    pub fn len(&self) -> usize {
        self.inner.lock().map(|g| g.entries.len()).unwrap_or(0)
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }
}

/// Canonical response headers returned on successful `GET /api/splats/prefix` responses.
pub const HEADER_SPLAT_TOTAL: &str = "x-cgs-splat-total";
pub const HEADER_SPLAT_RETURNED: &str = "x-cgs-splat-returned";
pub const HEADER_SPLAT_FRACTION: &str = "x-cgs-splat-fraction";
/// First record index of a `GET /api/splats/range` slice.
pub const HEADER_SPLAT_START: &str = "x-cgs-splat-start";

/// Largest record count one `GET /api/splats/range` response may carry under
/// [`MAX_PREFIX_RESPONSE_BYTES`] (1,048,575). `astroSplatStageController.js` mirrors it.
pub const MAX_RANGE_RECORDS: u64 =
    ((MAX_PREFIX_RESPONSE_BYTES - SPLAT_PACK_HEADER_SIZE) / SPLAT_RECORD_BYTES as usize) as u64;

/// Metadata for a single discovered `.cgs-splat` file inside `CGS_SPLAT_DIR`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SplatFileInfo {
    pub filename: String,
    pub splat_count: u32,
    pub size_bytes: u64,
    pub version: u16,
    pub total_weight: f64,
    pub bounding_radius_kpc: f32,
    pub valid: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Response payload for `GET /api/splats/status`.
///
/// Intentionally omits the raw local `CGS_SPLAT_DIR` filesystem path so server
/// directory layout is never leaked to HTTP clients.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SplatsStatusResponse {
    pub splat_dir_configured: bool,
    pub splat_dir_exists: bool,
    pub files: Vec<SplatFileInfo>,
    pub file_count: usize,
    pub total_splats: u64,
    pub total_size_bytes: u64,
    pub ready: bool,
}

/// Cached in-memory summary of currently indexed `CGSSPLT1` `.cgs-splat` packfiles.
///
/// Updated asynchronously whenever `GET /api/splats/status` scans `CGS_SPLAT_DIR`,
/// so `GET /api/splats/benchmark-summary` can respond in `O(1)` without performing
/// blocking disk or CPU work on the request path.
#[derive(Debug, Clone, Default, Serialize, Deserialize, PartialEq, Eq)]
pub struct LoadedSplatPackfilesSummary {
    /// Number of valid `CGSSPLT1` splat packs currently indexed.
    pub count: usize,
    /// Total file size in bytes across currently indexed valid `CGSSPLT1` splat packs.
    pub total_bytes: u64,
    /// Maximum splat count among currently indexed valid `CGSSPLT1` splat packs (`0` if none).
    pub max_splats: u32,
}

impl LoadedSplatPackfilesSummary {
    /// Build a compact in-memory summary from a completed `GET /api/splats/status` scan,
    /// counting only validated `CGSSPLT1` packfiles.
    pub fn from_status(status: &SplatsStatusResponse) -> Self {
        let mut count = 0usize;
        let mut total_bytes = 0u64;
        let mut max_splats = 0u32;
        for file in &status.files {
            if file.valid {
                count = count.saturating_add(1);
                total_bytes = total_bytes.saturating_add(file.size_bytes);
                max_splats = max_splats.max(file.splat_count);
            }
        }
        Self {
            count,
            total_bytes,
            max_splats,
        }
    }
}

/// Response payload for `GET /api/splats/benchmark-summary`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct SplatsBenchmarkSummaryResponse {
    pub format: String,
    pub training_free: bool,
    pub moment_conservation_orders: Vec<u8>,
    pub scientific_scope: String,
    pub spectroscopy_1d_native_only: bool,
    pub supported_backends: Vec<String>,
    pub loaded_packfiles: LoadedSplatPackfilesSummary,
}

fn default_fraction() -> f64 {
    1.0
}

/// Query parameters for `GET /api/splats/prefix`.
#[derive(Debug, Clone, Deserialize)]
pub struct SplatsPrefixQuery {
    pub pack: String,
    #[serde(default = "default_fraction")]
    pub fraction: f64,
}

/// Strictly validate a `.cgs-splat` filename against path traversal, null bytes,
/// directory separators, and unsupported extensions.
pub fn validate_splat_filename(filename: &str) -> Result<(), &'static str> {
    if filename.is_empty() || filename.len() > MAX_SPLAT_FILENAME_BYTES {
        return Err("splat pack filename must be 1..=255 bytes");
    }
    if filename.contains('\0')
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
    {
        return Err("splat pack filename must not contain path separators or traversal sequences");
    }
    if !filename.ends_with(SPLAT_PACK_EXTENSION) || filename.len() == SPLAT_PACK_EXTENSION.len() {
        return Err("splat pack filename must end with .cgs-splat");
    }

    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err("splat pack filename must be a single plain filename"),
    }
}

/// Validate the requested progressive prefix fraction (`0.05..=1.0`).
pub fn validate_prefix_fraction(fraction: f64) -> Result<f64, &'static str> {
    if !fraction.is_finite() || !(MIN_PREFIX_FRACTION..=MAX_PREFIX_FRACTION).contains(&fraction) {
        return Err("query parameter 'fraction' must be a finite number in [0.05, 1.0]");
    }
    Ok(fraction)
}

enum OpenNoFollowError {
    NotFound,
    SymlinkOrTraversal,
    Io(std::io::Error),
}

/// Open a regular file strictly without following symlinks (`O_NOFOLLOW` on Unix).
fn open_file_nofollow(path: &Path) -> Result<File, OpenNoFollowError> {
    match std::fs::symlink_metadata(path) {
        Ok(meta) => {
            if meta.file_type().is_symlink() {
                return Err(OpenNoFollowError::SymlinkOrTraversal);
            }
            if !meta.file_type().is_file() {
                return Err(OpenNoFollowError::NotFound);
            }
        }
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(OpenNoFollowError::NotFound);
        }
        Err(err) => return Err(OpenNoFollowError::Io(err)),
    }

    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        opts.custom_flags(libc::O_NOFOLLOW);
    }

    let file = opts.open(path).map_err(|err| {
        #[cfg(unix)]
        if err.raw_os_error() == Some(libc::ELOOP) {
            return OpenNoFollowError::SymlinkOrTraversal;
        }
        if err.kind() == std::io::ErrorKind::NotFound {
            OpenNoFollowError::NotFound
        } else {
            OpenNoFollowError::Io(err)
        }
    })?;

    let meta = file.metadata().map_err(OpenNoFollowError::Io)?;
    if !meta.is_file() {
        return Err(OpenNoFollowError::NotFound);
    }
    Ok(file)
}

fn expected_pack_file_bytes(splat_count: u32) -> Option<u64> {
    (splat_count as u64)
        .checked_mul(SPLAT_RECORD_BYTES as u64)?
        .checked_add(SPLAT_PACK_HEADER_SIZE as u64)
}

fn verify_pack_payload_crc32(
    file: &mut File,
    expected_payload_bytes: u64,
    expected_crc32: u32,
) -> Result<(), String> {
    let mut buf = [0u8; STATUS_CRC_CHUNK_BYTES];
    let mut remaining = expected_payload_bytes;
    let mut crc = 0u32;

    while remaining > 0 {
        let to_read = (remaining as usize).min(buf.len());
        let n = file
            .read(&mut buf[..to_read])
            .map_err(|err| format!("failed to read CGSSPLT1 payload: {err}"))?;
        if n == 0 {
            return Err("truncated CGSSPLT1 payload before declared end of file".to_string());
        }
        crc = crc32_ieee_update(crc, &buf[..n]);
        remaining -= n as u64;
    }

    let mut trailing = [0u8; 1];
    let extra = file
        .read(&mut trailing)
        .map_err(|err| format!("failed to verify CGSSPLT1 EOF: {err}"))?;
    if extra > 0 {
        return Err("CGSSPLT1 file contains unexpected trailing bytes".to_string());
    }

    if crc != expected_crc32 {
        return Err(SplatError::PayloadCrcMismatch {
            expected: expected_crc32,
            actual: crc,
        }
        .to_string());
    }
    Ok(())
}

fn scan_splat_dir(
    splat_dir: Option<PathBuf>,
    cache: &SplatStatusCache,
) -> SplatsStatusResponse {
    let Some(dir) = splat_dir else {
        return SplatsStatusResponse {
            splat_dir_configured: false,
            splat_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_splats: 0,
            total_size_bytes: 0,
            ready: false,
        };
    };

    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else {
        return SplatsStatusResponse {
            splat_dir_configured: true,
            splat_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_splats: 0,
            total_size_bytes: 0,
            ready: false,
        };
    };
    if !canonical_dir.is_dir() {
        return SplatsStatusResponse {
            splat_dir_configured: true,
            splat_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_splats: 0,
            total_size_bytes: 0,
            ready: false,
        };
    }

    let Ok(read_dir) = std::fs::read_dir(&canonical_dir) else {
        return SplatsStatusResponse {
            splat_dir_configured: true,
            splat_dir_exists: true,
            files: Vec::new(),
            file_count: 0,
            total_splats: 0,
            total_size_bytes: 0,
            ready: false,
        };
    };

    let mut files = Vec::new();
    let mut total_splats: u64 = 0;
    let mut total_size_bytes: u64 = 0;

    for dir_entry in read_dir.flatten().take(MAX_SPLAT_STATUS_RAW_SCAN_ENTRIES) {
        let os_name = dir_entry.file_name();
        let Some(filename) = os_name.to_str() else {
            continue;
        };
        if validate_splat_filename(filename).is_err() {
            continue;
        }
        if files.len() >= MAX_SPLAT_STATUS_SCAN_ENTRIES {
            break;
        }
        let candidate = canonical_dir.join(filename);
        let Ok(mut file) = open_file_nofollow(&candidate) else {
            continue;
        };
        let meta = file.metadata().ok();
        let size_bytes = meta.as_ref().map(|m| m.len()).unwrap_or(0);
        let stamp = meta.as_ref().map(SplatFileStamp::from_metadata);
        total_size_bytes = total_size_bytes.saturating_add(size_bytes);

        if let Some(ref file_stamp) = stamp {
            if let Some(cached) = cache.get(&candidate, file_stamp) {
                if cached.valid {
                    total_splats = total_splats.saturating_add(cached.splat_count as u64);
                }
                files.push(cached);
                continue;
            }
        }

        let info = match read_splat_pack_header(&mut file, SplatPackLimits::default()) {
            Ok(hdr) => {
                let expected_file_bytes = expected_pack_file_bytes(hdr.splat_count);
                let payload_check = match expected_file_bytes {
                    Some(expected_len) if size_bytes == expected_len => {
                        let expected_payload = expected_len - SPLAT_PACK_HEADER_SIZE as u64;
                        verify_pack_payload_crc32(&mut file, expected_payload, hdr.payload_crc32)
                    }
                    Some(expected_len) => Err(format!(
                        "CGSSPLT1 file length mismatch: expected {expected_len} bytes for {} splats, found {size_bytes}",
                        hdr.splat_count
                    )),
                    None => Err("CGSSPLT1 declared file size overflow".to_string()),
                };

                match payload_check {
                    Ok(()) => SplatFileInfo {
                        filename: filename.to_owned(),
                        splat_count: hdr.splat_count,
                        size_bytes,
                        version: hdr.version,
                        total_weight: hdr.total_weight,
                        bounding_radius_kpc: hdr.bounding_radius_kpc,
                        valid: true,
                        error: None,
                    },
                    Err(err_msg) => SplatFileInfo {
                        filename: filename.to_owned(),
                        splat_count: 0,
                        size_bytes,
                        version: hdr.version,
                        total_weight: 0.0,
                        bounding_radius_kpc: 0.0,
                        valid: false,
                        error: Some(err_msg),
                    },
                }
            }
            Err(err) => SplatFileInfo {
                filename: filename.to_owned(),
                splat_count: 0,
                size_bytes,
                version: 0,
                total_weight: 0.0,
                bounding_radius_kpc: 0.0,
                valid: false,
                error: Some(err.to_string()),
            },
        };

        if info.valid {
            total_splats = total_splats.saturating_add(info.splat_count as u64);
        }
        if let Some(file_stamp) = stamp {
            cache.insert(candidate, file_stamp, info.clone());
        }
        files.push(info);
    }

    files.sort_by(|a, b| a.filename.cmp(&b.filename));
    let file_count = files.len();
    let ready = files.iter().any(|f| f.valid && f.splat_count > 0);

    SplatsStatusResponse {
        splat_dir_configured: true,
        splat_dir_exists: true,
        files,
        file_count,
        total_splats,
        total_size_bytes,
        ready,
    }
}

/// `GET /api/splats/status`
///
/// Acquires a bounded concurrency permit, inspects the configured `CGS_SPLAT_DIR`
/// (if any) on a blocking worker thread using `O_NOFOLLOW`, strict `.cgs-splat`
/// filename validation, and `(path, len, mtime)` metadata caching, reporting
/// discovered Astro-3DGS packs, splat counts, total size, and readiness without
/// exposing the raw local filesystem path.
pub async fn splats_status_handler(State(state): State<AppState>) -> Response {
    let permit = match Arc::clone(&state.splats_stream_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return internal_error("splats status semaphore closed"),
    };
    let splat_dir = state.splat_dir.clone();
    let cache = Arc::clone(&state.splats_status_cache);
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        scan_splat_dir(splat_dir, &cache)
    })
    .await
    {
        Ok(status) => {
            let summary = LoadedSplatPackfilesSummary::from_status(&status);
            if let Ok(mut guard) = state.splats_index_summary.write() {
                *guard = summary;
            }
            (StatusCode::OK, Json(status)).into_response()
        }
        Err(err) => internal_error(format!("splats status task failed: {err}")),
    }
}

/// `GET /api/splats/benchmark-summary`
///
/// Lightweight read-only metadata endpoint describing HaloSight's training-free
/// Astro-3DGS (`CGSSPLT1`) format, moment-conservation orders, strict 3D/2D
/// rendering boundary (1D QSO absorption spectroscopy stays 100% on native
/// simulation particles/Voronoi cells), supported GPU backends, and currently
/// indexed `CGSSPLT1` packfile counts without performing blocking disk or CPU
/// work on the request path.
pub async fn splats_benchmark_summary_handler(State(state): State<AppState>) -> Response {
    let loaded_packfiles = state
        .splats_index_summary
        .read()
        .map(|guard| guard.clone())
        .unwrap_or_default();

    let payload = SplatsBenchmarkSummaryResponse {
        format: "CGSSPLT1".to_string(),
        training_free: true,
        moment_conservation_orders: vec![0, 1, 2],
        scientific_scope: "3d_2d_rendering_only".to_string(),
        spectroscopy_1d_native_only: true,
        supported_backends: vec![
            "webgpu_compute_ewa".to_string(),
            "webgl2_instanced_fallback".to_string(),
        ],
        loaded_packfiles,
    };

    (StatusCode::OK, Json(payload)).into_response()
}

struct PrefixStreamOutcome {
    total_splats: u32,
    returned_splats: u32,
    fraction: f64,
    bytes: Vec<u8>,
}

#[derive(Debug)]
enum PrefixReadError {
    NotFound(String),
    TraversalRejected,
    BadRange(String),
    PayloadTooLarge(String),
    CorruptOrIo(String),
}

/// Open `<splat_dir>/<filename>` without following symlinks, validate its `CGSSPLT1`
/// header and exact file length, and return the file positioned at the first record
/// together with the parsed header and its verbatim 40 bytes.
fn open_validated_pack(
    splat_dir: Option<PathBuf>,
    filename: &str,
) -> Result<(File, SplatPackHeader, [u8; SPLAT_PACK_HEADER_SIZE]), PrefixReadError> {
    let Some(dir) = splat_dir else {
        return Err(PrefixReadError::NotFound(
            "splat pack directory (CGS_SPLAT_DIR) is not configured".to_string(),
        ));
    };

    let canonical_dir = std::fs::canonicalize(&dir)
        .map_err(|_| PrefixReadError::NotFound("splat pack directory does not exist".to_string()))?;
    if !canonical_dir.is_dir() {
        return Err(PrefixReadError::NotFound(
            "splat pack directory does not exist".to_string(),
        ));
    }

    let candidate = canonical_dir.join(filename);
    let mut file = open_file_nofollow(&candidate).map_err(|err| match err {
        OpenNoFollowError::NotFound => {
            PrefixReadError::NotFound(format!("splat pack '{filename}' not found"))
        }
        OpenNoFollowError::SymlinkOrTraversal => PrefixReadError::TraversalRejected,
        OpenNoFollowError::Io(io_err) => {
            PrefixReadError::CorruptOrIo(format!("failed to open splat pack: {io_err}"))
        }
    })?;

    let file_len = file
        .metadata()
        .map_err(|err| PrefixReadError::CorruptOrIo(format!("failed to stat splat pack: {err}")))?
        .len();

    let mut header_bytes = [0u8; SPLAT_PACK_HEADER_SIZE];
    file.read_exact(&mut header_bytes)
        .map_err(|err| PrefixReadError::CorruptOrIo(format!("invalid CGSSPLT1 header: {err}")))?;
    let header = read_splat_pack_header(&mut &header_bytes[..], SplatPackLimits::default())
        .map_err(|err| PrefixReadError::CorruptOrIo(format!("invalid CGSSPLT1 header: {err}")))?;

    let expected_full_len = expected_pack_file_bytes(header.splat_count).ok_or_else(|| {
        PrefixReadError::CorruptOrIo("CGSSPLT1 declared file size overflow".to_string())
    })?;
    if file_len != expected_full_len {
        return Err(PrefixReadError::CorruptOrIo(format!(
            "CGSSPLT1 file length mismatch: expected {expected_full_len} bytes for {} splats, found {file_len}",
            header.splat_count
        )));
    }
    Ok((file, header, header_bytes))
}

fn read_splat_prefix_blocking(
    splat_dir: Option<PathBuf>,
    filename: String,
    fraction: f64,
) -> Result<PrefixStreamOutcome, PrefixReadError> {
    let (mut file, header, _) = open_validated_pack(splat_dir, &filename)?;

    let total = header.splat_count as usize;
    let returned = if total == 0 {
        0usize
    } else {
        ((total as f64) * fraction)
            .ceil()
            .clamp(1.0, total as f64) as usize
    };

    let payload_bytes_len = returned
        .checked_mul(SPLAT_RECORD_BYTES as usize)
        .ok_or_else(|| PrefixReadError::CorruptOrIo("prefix payload size overflow".to_string()))?;
    let total_response_bytes = SPLAT_PACK_HEADER_SIZE
        .checked_add(payload_bytes_len)
        .ok_or_else(|| PrefixReadError::CorruptOrIo("prefix response size overflow".to_string()))?;
    if total_response_bytes > MAX_PREFIX_RESPONSE_BYTES {
        return Err(PrefixReadError::PayloadTooLarge(format!(
            "requested prefix ({returned} splats, {total_response_bytes} bytes) exceeds maximum response size of {MAX_PREFIX_RESPONSE_BYTES} bytes; request a smaller fraction"
        )));
    }

    let mut out = vec![0u8; total_response_bytes];
    file.read_exact(&mut out[SPLAT_PACK_HEADER_SIZE..])
        .map_err(|err| {
            PrefixReadError::CorruptOrIo(format!("truncated CGSSPLT1 prefix payload: {err}"))
        })?;

    let payload_crc32 = crc32_ieee(&out[SPLAT_PACK_HEADER_SIZE..]);
    if returned == total && payload_crc32 != header.payload_crc32 {
        return Err(PrefixReadError::CorruptOrIo(
            SplatError::PayloadCrcMismatch {
                expected: header.payload_crc32,
                actual: payload_crc32,
            }
            .to_string(),
        ));
    }

    // Recompute summary metadata from the exact returned records so the sealed prefix
    // pack is self-consistent as a standalone CGSSPLT1 buffer (even when fraction < 1.0).
    let mut prefix_total_weight = 0.0_f64;
    let mut prefix_bounding_radius = 0.0_f64;
    let (record_chunks, remainder) =
        out[SPLAT_PACK_HEADER_SIZE..].as_chunks::<{ SPLAT_RECORD_BYTES as usize }>();
    if !remainder.is_empty() {
        return Err(PrefixReadError::CorruptOrIo(
            "misaligned CGSSPLT1 record slice".to_string(),
        ));
    }
    for rec_bytes in record_chunks {
        let s = decode_splat_record_bytes(rec_bytes).map_err(|err| {
            PrefixReadError::CorruptOrIo(format!("invalid CGSSPLT1 record in prefix: {err}"))
        })?;
        prefix_total_weight += s.weight;
        let r = ((s.position_kpc[0] as f64).powi(2)
            + (s.position_kpc[1] as f64).powi(2)
            + (s.position_kpc[2] as f64).powi(2))
        .sqrt();
        let max_s = (s.scale_kpc[0] as f64)
            .max(s.scale_kpc[1] as f64)
            .max(s.scale_kpc[2] as f64);
        prefix_bounding_radius = prefix_bounding_radius.max(r + 3.0 * max_s);
    }

    let sealed_header = encode_splat_pack_header(
        returned as u32,
        payload_crc32,
        prefix_total_weight,
        prefix_bounding_radius as f32,
    )
    .map_err(|err| PrefixReadError::CorruptOrIo(format!("failed to encode CGSSPLT1 header: {err}")))?;
    out[..SPLAT_PACK_HEADER_SIZE].copy_from_slice(&sealed_header);

    Ok(PrefixStreamOutcome {
        total_splats: header.splat_count,
        returned_splats: returned as u32,
        fraction,
        bytes: out,
    })
}

/// `GET /api/splats/prefix?pack=<filename>&fraction=<0.05..1.0>`
///
/// Validates `<filename>` strictly against path traversal and `.cgs-splat` extension rules,
/// opens the target file with `O_NOFOLLOW`, acquires a bounded concurrency semaphore permit,
/// reads the top `ceil(N * fraction)` importance-sorted splats in `O(k)` I/O, and returns a
/// valid CRC32-sealed `CGSSPLT1` binary buffer with `X-CGS-Splat-Total`,
/// `X-CGS-Splat-Returned`, and `X-CGS-Splat-Fraction` response headers.
pub async fn splats_prefix_handler(
    State(state): State<AppState>,
    Query(query): Query<SplatsPrefixQuery>,
) -> Response {
    if let Err(msg) = validate_splat_filename(&query.pack) {
        return bad_request(msg);
    }
    let fraction = match validate_prefix_fraction(query.fraction) {
        Ok(f) => f,
        Err(msg) => return bad_request(msg),
    };

    let permit = match Arc::clone(&state.splats_stream_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return internal_error("splats prefix stream semaphore closed"),
    };

    let splat_dir = state.splat_dir.clone();
    let filename = query.pack;
    let task_result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read_splat_prefix_blocking(splat_dir, filename, fraction)
    })
    .await;

    match task_result {
        Ok(Ok(outcome)) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            if let Ok(val) = HeaderValue::from_str(&outcome.total_splats.to_string()) {
                headers.insert(HeaderName::from_static(HEADER_SPLAT_TOTAL), val);
            }
            if let Ok(val) = HeaderValue::from_str(&outcome.returned_splats.to_string()) {
                headers.insert(HeaderName::from_static(HEADER_SPLAT_RETURNED), val);
            }
            if let Ok(val) = HeaderValue::from_str(&format!("{:.6}", outcome.fraction)) {
                headers.insert(HeaderName::from_static(HEADER_SPLAT_FRACTION), val);
            }
            (StatusCode::OK, headers, outcome.bytes).into_response()
        }
        Ok(Err(err)) => read_error_response(err),
        Err(err) => internal_error(format!("splats prefix task failed: {err}")),
    }
}

fn read_error_response(err: PrefixReadError) -> Response {
    match err {
        PrefixReadError::NotFound(msg) => json_error(StatusCode::NOT_FOUND, msg),
        PrefixReadError::TraversalRejected => {
            bad_request("splat pack filename resolves to a symlink or outside configured directory")
        }
        PrefixReadError::BadRange(msg) => bad_request(msg),
        PrefixReadError::PayloadTooLarge(msg) => json_error(StatusCode::PAYLOAD_TOO_LARGE, msg),
        PrefixReadError::CorruptOrIo(msg) => internal_error(msg),
    }
}

/// Query parameters for `GET /api/splats/range`.
#[derive(Debug, Clone, Deserialize)]
pub struct SplatsRangeQuery {
    pub pack: String,
    pub start: u64,
    pub count: u64,
}

/// Resolve the record slice `[start, end)` served for `start`/`count` on a pack of
/// `total` records. `end` is clamped to `total`; `start > total` is a bad request and a
/// clamped slice above [`MAX_RANGE_RECORDS`] is too large (HTTP 413).
fn range_bounds(total: u64, start: u64, count: u64) -> Result<(u64, u64), PrefixReadError> {
    if start > total {
        return Err(PrefixReadError::BadRange(format!(
            "query parameter 'start' ({start}) is beyond the end of the pack ({total} splats)"
        )));
    }
    let end = start.saturating_add(count).min(total);
    if end - start > MAX_RANGE_RECORDS {
        return Err(PrefixReadError::PayloadTooLarge(format!(
            "requested range ({} splats) exceeds the maximum of {MAX_RANGE_RECORDS} splats per response; request a smaller count",
            end - start
        )));
    }
    Ok((start, end))
}

struct RangeOutcome {
    total_splats: u32,
    start: u64,
    returned_splats: u64,
    bytes: Vec<u8>,
}

fn read_splat_range_blocking(
    splat_dir: Option<PathBuf>,
    filename: String,
    start: u64,
    count: u64,
) -> Result<RangeOutcome, PrefixReadError> {
    let (mut file, header, header_bytes) = open_validated_pack(splat_dir, &filename)?;
    let total = u64::from(header.splat_count);
    let (start, end) = range_bounds(total, start, count)?;
    let records = (end - start) as usize;

    let mut out = vec![0u8; SPLAT_PACK_HEADER_SIZE + records * SPLAT_RECORD_BYTES as usize];
    out[..SPLAT_PACK_HEADER_SIZE].copy_from_slice(&header_bytes);
    file.seek(SeekFrom::Start(
        SPLAT_PACK_HEADER_SIZE as u64 + start * u64::from(SPLAT_RECORD_BYTES),
    ))
    .and_then(|_| file.read_exact(&mut out[SPLAT_PACK_HEADER_SIZE..]))
    .map_err(|err| PrefixReadError::CorruptOrIo(format!("truncated CGSSPLT1 range payload: {err}")))?;

    let payload = &out[SPLAT_PACK_HEADER_SIZE..];
    let (record_chunks, _) = payload.as_chunks::<{ SPLAT_RECORD_BYTES as usize }>();
    for rec_bytes in record_chunks {
        decode_splat_record_bytes(rec_bytes).map_err(|err| {
            PrefixReadError::CorruptOrIo(format!("invalid CGSSPLT1 record in range: {err}"))
        })?;
    }
    if start == 0 && end == total && crc32_ieee(payload) != header.payload_crc32 {
        return Err(PrefixReadError::CorruptOrIo(
            SplatError::PayloadCrcMismatch {
                expected: header.payload_crc32,
                actual: crc32_ieee(payload),
            }
            .to_string(),
        ));
    }

    Ok(RangeOutcome {
        total_splats: header.splat_count,
        start,
        returned_splats: end - start,
        bytes: out,
    })
}

/// `GET /api/splats/range?pack=<filename>&start=<index>&count=<n>`
///
/// Returns the pack's verbatim 40-byte `CGSSPLT1` header followed by records
/// `[start, min(start + count, N))`. Packs are importance-sorted, so a client that writes
/// successive slices behind that header rebuilds the original file byte for byte and can
/// check the header's payload CRC32 once complete. This loads full packs whose prefix
/// would exceed [`MAX_PREFIX_RESPONSE_BYTES`]. `count=0` returns the header alone.
pub async fn splats_range_handler(
    State(state): State<AppState>,
    Query(query): Query<SplatsRangeQuery>,
) -> Response {
    if let Err(msg) = validate_splat_filename(&query.pack) {
        return bad_request(msg);
    }

    let permit = match Arc::clone(&state.splats_stream_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return internal_error("splats range stream semaphore closed"),
    };

    let splat_dir = state.splat_dir.clone();
    let task_result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read_splat_range_blocking(splat_dir, query.pack, query.start, query.count)
    })
    .await;

    match task_result {
        Ok(Ok(outcome)) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            for (name, value) in [
                (HEADER_SPLAT_TOTAL, u64::from(outcome.total_splats)),
                (HEADER_SPLAT_START, outcome.start),
                (HEADER_SPLAT_RETURNED, outcome.returned_splats),
            ] {
                headers.insert(HeaderName::from_static(name), HeaderValue::from(value));
            }
            (StatusCode::OK, headers, outcome.bytes).into_response()
        }
        Ok(Err(err)) => read_error_response(err),
        Err(err) => internal_error(format!("splats range task failed: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn range_cap_is_the_largest_slice_under_the_response_limit() {
        assert_eq!(MAX_RANGE_RECORDS, 1_048_575);
        let bytes = |n: u64| SPLAT_PACK_HEADER_SIZE as u64 + n * u64::from(SPLAT_RECORD_BYTES);
        assert!(bytes(MAX_RANGE_RECORDS) <= MAX_PREFIX_RESPONSE_BYTES as u64);
        assert!(bytes(MAX_RANGE_RECORDS + 1) > MAX_PREFIX_RESPONSE_BYTES as u64);
    }

    #[test]
    fn range_bounds_clamp_reject_and_cap() {
        // The 3.58M-splat pack from perf-scaling.md: 29.3 % is the most one prefix can carry.
        let total = 3_580_000;
        let ok = |s, c| range_bounds(total, s, c).ok();
        assert_eq!(ok(0, 0), Some((0, 0)));
        assert_eq!(ok(0, MAX_RANGE_RECORDS), Some((0, MAX_RANGE_RECORDS)));
        assert_eq!(ok(total - 10, 1_000), Some((total - 10, total)));
        assert_eq!(ok(total - 10, u64::MAX), Some((total - 10, total)));
        assert_eq!(ok(total, 5), Some((total, total)));
        assert!(matches!(range_bounds(total, total + 1, 1), Err(PrefixReadError::BadRange(_))));
        assert!(matches!(
            range_bounds(total, 0, MAX_RANGE_RECORDS + 1),
            Err(PrefixReadError::PayloadTooLarge(_))
        ));
        assert!(matches!(
            range_bounds(total, 7, u64::MAX),
            Err(PrefixReadError::PayloadTooLarge(_))
        ));

        // Slicing the whole pack at the cap needs ceil(3.58M / 1,048,575) = 4 requests.
        let mut start = 0;
        let mut slices = 0;
        while start < total {
            let (_, end) = range_bounds(total, start, MAX_RANGE_RECORDS).unwrap();
            assert!(end > start);
            start = end;
            slices += 1;
        }
        assert_eq!((start, slices), (total, 4));
    }

    #[test]
    fn loaded_packfiles_summary_counts_only_valid_packs() {
        let status = SplatsStatusResponse {
            splat_dir_configured: true,
            splat_dir_exists: true,
            files: vec![
                SplatFileInfo {
                    filename: "a.cgs-splat".to_string(),
                    splat_count: 100,
                    size_bytes: 6_464,
                    version: 1,
                    total_weight: 10.0,
                    bounding_radius_kpc: 50.0,
                    valid: true,
                    error: None,
                },
                SplatFileInfo {
                    filename: "corrupt.cgs-splat".to_string(),
                    splat_count: 999_999,
                    size_bytes: 99_999,
                    version: 1,
                    total_weight: 0.0,
                    bounding_radius_kpc: 0.0,
                    valid: false,
                    error: Some("bad crc".to_string()),
                },
                SplatFileInfo {
                    filename: "b.cgs-splat".to_string(),
                    splat_count: 250,
                    size_bytes: 16_064,
                    version: 1,
                    total_weight: 25.0,
                    bounding_radius_kpc: 120.0,
                    valid: true,
                    error: None,
                },
            ],
            file_count: 3,
            total_splats: 350,
            total_size_bytes: 122_527,
            ready: true,
        };

        let summary = LoadedSplatPackfilesSummary::from_status(&status);
        assert_eq!(
            summary,
            LoadedSplatPackfilesSummary {
                count: 2,
                total_bytes: 6_464 + 16_064,
                max_splats: 250,
            }
        );
    }
}
