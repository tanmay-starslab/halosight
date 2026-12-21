//! Wave 86B: Offline Packfile HTTP Endpoints (`GET /api/packfile/status`, `GET /api/packfile/entry`).
//!
//! Exposes fast local `.cgs-pack` (`CGSPACK1`) volume lookups backed by
//! [`cgs_core::packfile::PackfileReader`] so HaloSight can serve `64^3` offline
//! preview packs and `256^3` local volumetric bricks with microsecond/millisecond
//! latency and graceful 404 fallback when no local pack is installed.

use crate::api_helpers::{bad_request, internal_error, json_error};
use crate::AppState;
use axum::{
    extract::{Query, State},
    http::{header, HeaderMap, HeaderName, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use cgs_core::packfile::{
    PackDtype, PackTocEntry, PackfileError, PackfileHeader, PackfileLimits, PackfileReader,
    MAX_KEY_PART_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::{File, OpenOptions};
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime};

/// Primary file extension for offline packfiles served from `CGS_PACK_DIR`.
pub const PACKFILE_EXTENSION: &str = ".cgs-pack";

/// Accepted packfile extensions: the pack builder and DREAMS bundles write `volume.cgspack`.
pub const PACKFILE_EXTENSIONS: [&str; 2] = [PACKFILE_EXTENSION, ".cgspack"];

/// Maximum accepted filename byte length for the `pack` query parameter.
const MAX_PACK_FILENAME_BYTES: usize = 255;

/// Default maximum number of concurrent blocking packfile entry decodes per server.
pub const MAX_CONCURRENT_PACKFILE_DECODES: usize = 4;

/// Maximum number of validated packfile readers/TOCs kept cached in memory per server.
const MAX_CACHED_PACKFILES: usize = 32;

/// Tighter HTTP-layer safety bounds for `.cgs-pack` files served over the API.
/// Sized comfortably for `256^3` `f32` volumetric bricks (`64 MiB` raw) with headroom while
/// keeping peak per-request decode memory bounded.
pub const HTTP_PACKFILE_LIMITS: PackfileLimits = PackfileLimits {
    max_entries: 16_384,
    max_toc_bytes: 4 * 1024 * 1024,
    max_entry_raw_bytes: 128 * 1024 * 1024,
    max_entry_compressed_bytes: 128 * 1024 * 1024,
};

/// Open a canonicalized packfile path for reading without following symlinks on Unix,
/// verifying via the opened file descriptor that it is a regular file.
fn open_regular_nofollow(canonical_path: &Path) -> std::io::Result<File> {
    let mut opts = OpenOptions::new();
    opts.read(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        // O_NONBLOCK prevents blocking indefinitely if a FIFO is swapped in after stat.
        opts.custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK);
    }
    let file = opts.open(canonical_path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "packfile path is not a regular file",
        ));
    }
    Ok(file)
}

fn is_symlink_or_non_regular_io_err(err: &std::io::Error) -> bool {
    #[cfg(unix)]
    {
        err.kind() == std::io::ErrorKind::InvalidInput || err.raw_os_error() == Some(libc::ELOOP)
    }
    #[cfg(not(unix))]
    {
        err.kind() == std::io::ErrorKind::InvalidInput
    }
}

#[derive(Debug)]
enum OpenPackError {
    SymlinkOrNonRegular(std::io::Error),
    Packfile(PackfileError),
}

impl std::fmt::Display for OpenPackError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::SymlinkOrNonRegular(err) | Self::Packfile(PackfileError::Io(err)) => {
                write!(f, "I/O error: {err}")
            }
            Self::Packfile(err) => write!(f, "{err}"),
        }
    }
}

/// Canonical header names returned on successful `GET /api/packfile/entry` responses.
pub const HEADER_PACK_DIMS: &str = "x-cgs-pack-dims";
pub const HEADER_PACK_DTYPE: &str = "x-cgs-pack-dtype";
pub const HEADER_PACK_LOOKUP_US: &str = "x-cgs-pack-lookup-us";

/// File metadata fingerprint used to invalidate cached packfile indexes when a
/// `.cgs-pack` file is modified or atomically replaced on disk.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FileStamp {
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

impl FileStamp {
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

type SharedPackfileReader = Arc<Mutex<PackfileReader<File>>>;

/// Maximum number of TOC key summaries included per packfile in `GET /api/packfile/status`.
const MAX_STATUS_MANIFEST_ENTRIES_PER_FILE: usize = 128;

/// Maximum raw directory entries inspected per `GET /api/packfile/status` call before
/// short-circuiting non-packfile clutter.
const MAX_PACK_STATUS_RAW_SCAN_ENTRIES: usize = MAX_PACK_STATUS_SCAN_ENTRIES * 64;

struct CachedPackfile {
    stamp: FileStamp,
    header: PackfileHeader,
    entries: Vec<PackfileEntrySummary>,
    reader: SharedPackfileReader,
    last_used_seq: u64,
}

fn summarize_toc_entries_filtered(
    toc: &[PackTocEntry],
    query: &PackfileStatusQuery,
) -> (Vec<PackfileEntrySummary>, bool) {
    let object_filter = query
        .object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty());
    let offset = query.offset.unwrap_or(0);
    let limit = query
        .limit
        .unwrap_or(MAX_STATUS_MANIFEST_ENTRIES_PER_FILE)
        .clamp(1, MAX_STATUS_MANIFEST_ENTRIES_PER_FILE);

    let mut collected = Vec::with_capacity(limit);
    let mut truncated = false;
    let mut matched_idx = 0usize;

    for entry in toc {
        if let Some(obj_id) = object_filter {
            if entry.key.object_id != obj_id {
                continue;
            }
        }
        if matched_idx < offset {
            matched_idx += 1;
            continue;
        }
        if collected.len() >= limit {
            truncated = true;
            break;
        }
        collected.push(PackfileEntrySummary {
            object_id: entry.key.object_id.clone(),
            level: entry.key.level,
            field: entry.key.field.clone(),
            dims: entry.dims,
            dtype: dtype_header_value(entry.dtype).to_string(),
        });
        matched_idx += 1;
    }

    (collected, truncated)
}

fn summarize_toc_entries(toc: &[PackTocEntry]) -> Vec<PackfileEntrySummary> {
    summarize_toc_entries_filtered(toc, &PackfileStatusQuery::default()).0
}

#[derive(Default)]
struct PackfileCacheInner {
    entries: HashMap<PathBuf, CachedPackfile>,
    seq: u64,
}

/// Per-server LRU cache of validated `CGSPACK1` packfile indexes/readers keyed by
/// canonical file path and automatically invalidated on file metadata changes.
#[derive(Default)]
pub struct PackfileCache {
    inner: Mutex<PackfileCacheInner>,
}

impl PackfileCache {
    pub fn new() -> Self {
        Self::default()
    }

    /// Number of currently cached packfile readers (primarily for diagnostics/tests).
    pub fn len(&self) -> usize {
        self.inner
            .lock()
            .unwrap_or_else(|p| p.into_inner())
            .entries
            .len()
    }

    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Return a cached `(PackfileHeader, reader)` if the file metadata matches,
    /// otherwise open with `O_NOFOLLOW`, stamp from the opened file descriptor,
    /// validate with HTTP-layer limits, and cache the packfile.
    fn get_or_open(
        &self,
        canonical_path: &Path,
    ) -> Result<(PackfileHeader, SharedPackfileReader), OpenPackError> {
        // Fast path: inspect without following symlinks so cache hits avoid open().
        let stat_meta = std::fs::symlink_metadata(canonical_path)
            .map_err(|err| OpenPackError::Packfile(PackfileError::Io(err)))?;
        if stat_meta.file_type().is_symlink() || !stat_meta.is_file() {
            return Err(OpenPackError::SymlinkOrNonRegular(std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "packfile path is not a regular file or is a symlink",
            )));
        }
        let stat_stamp = FileStamp::from_metadata(&stat_meta);

        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            let next_seq = guard.seq.wrapping_add(1);
            if let Some(entry) = guard.entries.get_mut(canonical_path) {
                if entry.stamp == stat_stamp {
                    entry.last_used_seq = next_seq;
                    let result = (entry.header, Arc::clone(&entry.reader));
                    guard.seq = next_seq;
                    return Ok(result);
                }
            }
        }

        // Open once with O_NOFOLLOW and compute FileStamp from the opened FD so the cached
        // stamp always matches the exact reader handle (eliminating TOCTOU races).
        let file = match open_regular_nofollow(canonical_path) {
            Ok(file) => file,
            Err(err) => {
                self.remove(canonical_path);
                return Err(if is_symlink_or_non_regular_io_err(&err) {
                    OpenPackError::SymlinkOrNonRegular(err)
                } else {
                    OpenPackError::Packfile(PackfileError::Io(err))
                });
            }
        };
        let fd_meta = match file.metadata() {
            Ok(meta) => meta,
            Err(err) => {
                self.remove(canonical_path);
                return Err(OpenPackError::Packfile(PackfileError::Io(err)));
            }
        };
        let fd_stamp = FileStamp::from_metadata(&fd_meta);

        // Validate TOC and CRC outside the cache lock so concurrent requests to other
        // packfiles are never blocked by disk I/O.
        let reader = match PackfileReader::from_reader_with_limits(file, HTTP_PACKFILE_LIMITS) {
            Ok(reader) => reader,
            Err(err) => {
                self.remove(canonical_path);
                return Err(OpenPackError::Packfile(err));
            }
        };
        let header = *reader.header();
        let entries = summarize_toc_entries(reader.entries());
        let reader_arc = Arc::new(Mutex::new(reader));

        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            let next_seq = guard.seq.wrapping_add(1);
            if let Some(existing) = guard.entries.get_mut(canonical_path) {
                if existing.stamp == fd_stamp {
                    existing.last_used_seq = next_seq;
                    let result = (existing.header, Arc::clone(&existing.reader));
                    guard.seq = next_seq;
                    return Ok(result);
                }
                let existing_stamp = existing.stamp;
                // Avoid letting a slower/older concurrent open overwrite a newer entry that
                // already matches the current on-disk file.
                let current_on_disk = std::fs::symlink_metadata(canonical_path)
                    .ok()
                    .filter(|m| !m.file_type().is_symlink() && m.is_file())
                    .map(|m| FileStamp::from_metadata(&m));
                if current_on_disk == Some(existing_stamp) {
                    return Ok((header, reader_arc));
                }
            } else if guard.entries.len() >= MAX_CACHED_PACKFILES {
                if let Some(evict_key) = guard
                    .entries
                    .iter()
                    .min_by_key(|(_, v)| v.last_used_seq)
                    .map(|(k, _)| k.clone())
                {
                    guard.entries.remove(&evict_key);
                }
            }
            guard.seq = next_seq;
            guard.entries.insert(
                canonical_path.to_path_buf(),
                CachedPackfile {
                    stamp: fd_stamp,
                    header,
                    entries,
                    reader: Arc::clone(&reader_arc),
                    last_used_seq: next_seq,
                },
            );
        }

        Ok((header, reader_arc))
    }

    fn get_cached_summary(
        &self,
        canonical_path: &Path,
        stamp: FileStamp,
    ) -> Option<(PackfileHeader, Vec<PackfileEntrySummary>, SharedPackfileReader)> {
        let guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .entries
            .get(canonical_path)
            .filter(|entry| entry.stamp == stamp)
            .map(|entry| (entry.header, entry.entries.clone(), Arc::clone(&entry.reader)))
    }

    fn remove(&self, canonical_path: &Path) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.entries.remove(canonical_path);
    }

    fn remove_if_same(&self, canonical_path: &Path, reader: &SharedPackfileReader) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        let matches = guard
            .entries
            .get(canonical_path)
            .is_some_and(|entry| Arc::ptr_eq(&entry.reader, reader));
        if matches {
            guard.entries.remove(canonical_path);
        }
    }

    fn retain_in_dir(&self, canonical_dir: &Path, active_files: &HashSet<PathBuf>) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .entries
            .retain(|path, _| !path.starts_with(canonical_dir) || active_files.contains(path));
    }
}

/// Compact TOC entry summary exposed in `GET /api/packfile/status` so clients can
/// discover contained `(object_id, level, field)` entries without probing blind.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackfileEntrySummary {
    pub object_id: String,
    pub level: u16,
    pub field: String,
    pub dims: [u32; 3],
    pub dtype: String,
}

/// Optional query parameters for `GET /api/packfile/status` manifest filtering and pagination.
#[derive(Debug, Clone, Default, Deserialize)]
pub struct PackfileStatusQuery {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub offset: Option<usize>,
    #[serde(default)]
    pub limit: Option<usize>,
}

impl PackfileStatusQuery {
    fn is_default(&self) -> bool {
        self.object_id
            .as_deref()
            .map(str::trim)
            .is_none_or(str::is_empty)
            && self.offset.is_none()
            && self.limit.is_none()
    }
}

/// Metadata for a single discovered `.cgs-pack` file inside `CGS_PACK_DIR`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackfileFileInfo {
    pub filename: String,
    pub entry_count: u32,
    pub size_bytes: u64,
    pub version: u16,
    pub valid: bool,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub entries: Vec<PackfileEntrySummary>,
    #[serde(default)]
    pub entries_truncated: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Maximum number of directory entries inspected per `GET /api/packfile/status` call.
pub const MAX_PACK_STATUS_SCAN_ENTRIES: usize = 256;

/// Response payload for `GET /api/packfile/status`.
///
/// Intentionally omits the raw local `CGS_PACK_DIR` filesystem path so server
/// directory layout is never leaked to HTTP clients.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackfileStatusResponse {
    pub pack_dir_configured: bool,
    pub pack_dir_exists: bool,
    pub files: Vec<PackfileFileInfo>,
    pub file_count: usize,
    pub total_entries: u64,
    pub total_size_bytes: u64,
    pub offline_ready: bool,
    /// True when `CGS_PACK_DIR` contained more than `MAX_PACK_STATUS_SCAN_ENTRIES`
    /// directory entries and the scan was capped before inspecting the entire directory.
    #[serde(default)]
    pub scan_truncated: bool,
}

/// Query parameters for `GET /api/packfile/entry`.
///
/// Accepts either a direct `object_id` (e.g. `halo-0000` or `TNG50-1/099`) or a
/// `(sim, snap)` pair for backwards compatibility.
#[derive(Debug, Clone, Deserialize)]
pub struct PackfileEntryQuery {
    pub pack: String,
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default)]
    pub sim: Option<String>,
    #[serde(default)]
    pub snap: Option<String>,
    pub field: String,
    #[serde(default)]
    pub lod: u16,
}

/// Build the canonical `CGSPACK1` `object_id` from simulation and snapshot identifiers.
pub fn packfile_object_id(sim: &str, snap: &str) -> String {
    format!("{sim}/{snap}")
}

/// Format a [`PackDtype`] as a lowercase wire header value matching `X-CGS-Dtype` conventions.
pub const fn dtype_header_value(dtype: PackDtype) -> &'static str {
    match dtype {
        PackDtype::Bytes => "bytes",
        PackDtype::U8 => "u8",
        PackDtype::F32Le => "f32",
        PackDtype::F64Le => "f64",
        PackDtype::U16Le => "u16",
    }
}

/// Strictly validate a `.cgs-pack` filename against path traversal, null bytes,
/// directory separators, and unsupported extensions.
pub fn validate_pack_filename(filename: &str) -> Result<(), &'static str> {
    if filename.is_empty() || filename.len() > MAX_PACK_FILENAME_BYTES {
        return Err("pack filename must be 1..=255 bytes");
    }
    if filename.contains('\0')
        || filename.contains('/')
        || filename.contains('\\')
        || filename.contains("..")
        || filename.chars().any(char::is_control)
    {
        return Err("pack filename must not contain path separators, control chars, or traversal sequences");
    }
    if !PACKFILE_EXTENSIONS
        .iter()
        .any(|ext| filename.ends_with(ext) && filename.len() > ext.len())
    {
        return Err("pack filename must end with .cgs-pack or .cgspack");
    }

    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err("pack filename must be a single plain filename"),
    }
}

/// Validate a non-empty bounded query key component (`object_id`, `sim`, `snap`, `field`).
fn validate_key_part(name: &'static str, value: &str) -> Result<(), String> {
    if value.chars().any(char::is_control) {
        return Err(format!(
            "query parameter '{name}' contains invalid control character"
        ));
    }
    if value.len() > MAX_KEY_PART_BYTES.saturating_mul(2) {
        return Err(format!(
            "query parameter '{name}' must be 1..={MAX_KEY_PART_BYTES} bytes"
        ));
    }
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_KEY_PART_BYTES {
        return Err(format!(
            "query parameter '{name}' must be 1..={MAX_KEY_PART_BYTES} bytes"
        ));
    }
    Ok(())
}

/// Validate optional `GET /api/packfile/status` query parameters while keeping
/// empty/whitespace-only `object_id` equivalent to no filter.
fn validate_status_query(query: &PackfileStatusQuery) -> Result<(), String> {
    if let Some(raw_obj_id) = query.object_id.as_deref() {
        if raw_obj_id.chars().any(char::is_control) {
            return Err("query parameter 'object_id' contains invalid control character".to_string());
        }
        if raw_obj_id.len() > MAX_KEY_PART_BYTES.saturating_mul(2) {
            return Err(format!(
                "query parameter 'object_id' must be <= {MAX_KEY_PART_BYTES} bytes"
            ));
        }
        let trimmed = raw_obj_id.trim();
        if trimmed.len() > MAX_KEY_PART_BYTES {
            return Err(format!(
                "query parameter 'object_id' must be <= {MAX_KEY_PART_BYTES} bytes"
            ));
        }
    }
    Ok(())
}

/// Resolve and canonicalize a validated `filename` strictly inside `pack_dir`,
/// rejecting symlinks and escapes outside `pack_dir` (matching `scan_pack_dir` and `open_regular_nofollow`).
fn resolve_pack_path(pack_dir: &Path, filename: &str) -> Result<PathBuf, ResolvePackError> {
    let canonical_dir = std::fs::canonicalize(pack_dir).map_err(|_| ResolvePackError::NotFound)?;
    if !canonical_dir.is_dir() {
        return Err(ResolvePackError::NotFound);
    }

    let candidate = canonical_dir.join(filename);
    let link_meta = match std::fs::symlink_metadata(&candidate) {
        Ok(meta) => meta,
        Err(err) if err.kind() == std::io::ErrorKind::NotFound => {
            return Err(ResolvePackError::NotFound);
        }
        Err(_) => return Err(ResolvePackError::NotFound),
    };
    if link_meta.file_type().is_symlink() {
        return Err(ResolvePackError::TraversalRejected);
    }
    if !link_meta.is_file() {
        return Err(ResolvePackError::NotFound);
    }
    let canonical_file =
        std::fs::canonicalize(&candidate).map_err(|_| ResolvePackError::NotFound)?;
    if !canonical_file.starts_with(&canonical_dir) {
        return Err(ResolvePackError::TraversalRejected);
    }
    if !canonical_file.is_file() {
        return Err(ResolvePackError::NotFound);
    }
    Ok(canonical_file)
}

enum ResolvePackError {
    NotFound,
    TraversalRejected,
}

fn scan_pack_dir(
    pack_dir: Option<PathBuf>,
    cache: Arc<PackfileCache>,
    query: PackfileStatusQuery,
) -> PackfileStatusResponse {
    let Some(dir) = pack_dir else {
        return PackfileStatusResponse {
            pack_dir_configured: false,
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
            scan_truncated: false,
        };
    };

    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else {
        return PackfileStatusResponse {
            pack_dir_configured: true,
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
            scan_truncated: false,
        };
    };
    if !canonical_dir.is_dir() {
        return PackfileStatusResponse {
            pack_dir_configured: true,
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
            scan_truncated: false,
        };
    }

    let Ok(read_dir) = std::fs::read_dir(&canonical_dir) else {
        return PackfileStatusResponse {
            pack_dir_configured: true,
            pack_dir_exists: true,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
            scan_truncated: false,
        };
    };

    let mut candidates: Vec<(String, PathBuf)> = Vec::new();
    let mut active_files = HashSet::new();
    let mut scan_truncated = false;

    for (raw_idx, dir_entry) in read_dir
        .flatten()
        .take(MAX_PACK_STATUS_RAW_SCAN_ENTRIES + 1)
        .enumerate()
    {
        if raw_idx >= MAX_PACK_STATUS_RAW_SCAN_ENTRIES {
            scan_truncated = true;
            break;
        }
        let os_name = dir_entry.file_name();
        let Some(filename) = os_name.to_str() else {
            continue;
        };
        if validate_pack_filename(filename).is_err() {
            continue;
        }
        let path = dir_entry.path();
        let Ok(link_meta) = std::fs::symlink_metadata(&path) else {
            continue;
        };
        if link_meta.file_type().is_symlink() || !link_meta.is_file() {
            continue;
        }
        let Ok(canonical_file) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_file.starts_with(&canonical_dir) || !canonical_file.is_file() {
            continue;
        }
        if !active_files.insert(canonical_file.clone()) {
            continue;
        }
        candidates.push((filename.to_owned(), canonical_file));
    }

    candidates.sort_by(|a, b| a.0.cmp(&b.0));
    if candidates.len() > MAX_PACK_STATUS_SCAN_ENTRIES {
        scan_truncated = true;
        candidates.truncate(MAX_PACK_STATUS_SCAN_ENTRIES);
    }

    // When the directory holds more packfiles than the LRU cache capacity, fully validate
    // uncached files without inserting them into the cache so status polls never thrash the
    // 32-entry LRU while still verifying TOC CRCs and payload bounds before reporting `valid`.
    let bypass_cache_insert = candidates.len() > MAX_CACHED_PACKFILES;
    let use_default_summary = query.is_default();

    let mut files = Vec::with_capacity(candidates.len());
    let mut total_entries: u64 = 0;
    let mut total_size_bytes: u64 = 0;

    for (filename, canonical_file) in candidates {
        let Ok(meta) = std::fs::symlink_metadata(&canonical_file) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let size_bytes = meta.len();
        let stamp = FileStamp::from_metadata(&meta);

        let inspect_result: Result<(PackfileHeader, Vec<PackfileEntrySummary>, bool), OpenPackError> =
            if bypass_cache_insert {
                if let Some((header, cached_entries, reader_arc)) =
                    cache.get_cached_summary(&canonical_file, stamp)
                {
                    if use_default_summary {
                        let truncated =
                            u64::from(header.entry_count) > cached_entries.len() as u64;
                        Ok((header, cached_entries, truncated))
                    } else {
                        let guard = reader_arc.lock().unwrap_or_else(|p| p.into_inner());
                        let (entries, truncated) =
                            summarize_toc_entries_filtered(guard.entries(), &query);
                        Ok((header, entries, truncated))
                    }
                } else {
                    open_regular_nofollow(&canonical_file)
                        .map_err(|err| {
                            if is_symlink_or_non_regular_io_err(&err) {
                                OpenPackError::SymlinkOrNonRegular(err)
                            } else {
                                OpenPackError::Packfile(PackfileError::Io(err))
                            }
                        })
                        .and_then(|file| {
                            PackfileReader::from_reader_with_limits(file, HTTP_PACKFILE_LIMITS)
                                .map(|reader| {
                                    let (entries, truncated) =
                                        summarize_toc_entries_filtered(reader.entries(), &query);
                                    (*reader.header(), entries, truncated)
                                })
                                .map_err(OpenPackError::Packfile)
                        })
                }
            } else {
                cache.get_or_open(&canonical_file).map(|(header, reader_arc)| {
                    if use_default_summary {
                        let entries = cache
                            .get_cached_summary(&canonical_file, stamp)
                            .map(|(_, e, _)| e)
                            .unwrap_or_else(|| {
                                let guard = reader_arc.lock().unwrap_or_else(|p| p.into_inner());
                                summarize_toc_entries(guard.entries())
                            });
                        let truncated = u64::from(header.entry_count) > entries.len() as u64;
                        (header, entries, truncated)
                    } else {
                        let guard = reader_arc.lock().unwrap_or_else(|p| p.into_inner());
                        let (entries, truncated) =
                            summarize_toc_entries_filtered(guard.entries(), &query);
                        (header, entries, truncated)
                    }
                })
            };

        match inspect_result {
            Ok((header, entries, entries_truncated)) => {
                total_entries = total_entries.saturating_add(header.entry_count as u64);
                total_size_bytes = total_size_bytes.saturating_add(size_bytes);
                files.push(PackfileFileInfo {
                    filename,
                    entry_count: header.entry_count,
                    size_bytes,
                    version: header.version,
                    valid: true,
                    entries,
                    entries_truncated,
                    error: None,
                });
            }
            Err(err) => {
                total_size_bytes = total_size_bytes.saturating_add(size_bytes);
                files.push(PackfileFileInfo {
                    filename,
                    entry_count: 0,
                    size_bytes,
                    version: 0,
                    valid: false,
                    entries: Vec::new(),
                    entries_truncated: false,
                    error: Some(err.to_string()),
                });
            }
        }
    }

    if !scan_truncated {
        cache.retain_in_dir(&canonical_dir, &active_files);
    }

    let file_count = files.len();
    let offline_ready = files.iter().any(|f| f.valid && f.entry_count > 0);

    PackfileStatusResponse {
        pack_dir_configured: true,
        pack_dir_exists: true,
        files,
        file_count,
        total_entries,
        total_size_bytes,
        offline_ready,
        scan_truncated,
    }
}

/// `GET /api/packfile/status`
///
/// Inspects the configured `CGS_PACK_DIR` (if any) on a blocking worker thread guarded by
/// `packfile_decode_sem` and reports discovered `.cgs-pack` files, total entry count, total
/// size in bytes, and whether offline packfile lookups are ready.
pub async fn packfile_status_handler(
    State(state): State<AppState>,
    Query(query): Query<PackfileStatusQuery>,
) -> Response {
    if let Err(msg) = validate_status_query(&query) {
        return bad_request(msg);
    }
    let permit = match Arc::clone(&state.packfile_decode_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return internal_error("packfile decode semaphore closed"),
    };
    let pack_dir = state.pack_dir.clone();
    let cache = Arc::clone(&state.packfile_cache);
    match tokio::task::spawn_blocking(move || {
        let _permit = permit;
        scan_pack_dir(pack_dir, cache, query)
    })
    .await
    {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!("packfile status task failed: {err}")),
    }
}

struct ReadEntryOutcome {
    entry: PackTocEntry,
    bytes: Vec<u8>,
    lookup_us: u128,
}

#[derive(Debug)]
enum EntryLookupError {
    NotFound(String),
    TraversalRejected,
    CorruptOrIo(String),
}

fn read_packfile_entry_blocking(
    pack_dir: Option<PathBuf>,
    cache: Arc<PackfileCache>,
    query: PackfileEntryQuery,
) -> Result<ReadEntryOutcome, EntryLookupError> {
    let Some(dir) = pack_dir else {
        return Err(EntryLookupError::NotFound(
            "offline packfile directory is not configured".to_string(),
        ));
    };

    let path = resolve_pack_path(&dir, &query.pack).map_err(|err| match err {
        ResolvePackError::NotFound => {
            EntryLookupError::NotFound(format!("packfile '{}' not found", query.pack))
        }
        ResolvePackError::TraversalRejected => EntryLookupError::TraversalRejected,
    })?;

    let started = Instant::now();
    let (_header, reader_arc) = cache.get_or_open(&path).map_err(|err| match err {
        OpenPackError::SymlinkOrNonRegular(_) => EntryLookupError::TraversalRejected,
        OpenPackError::Packfile(PackfileError::Io(io_err))
            if io_err.kind() == std::io::ErrorKind::NotFound =>
        {
            EntryLookupError::NotFound(format!("packfile '{}' not found", query.pack))
        }
        other => EntryLookupError::CorruptOrIo(format!("failed to open packfile: {other}")),
    })?;

    let mut reader = reader_arc.lock().unwrap_or_else(|p| p.into_inner());

    let field = query.field.trim();
    let lod = query.lod;

    let (candidates, lookup_desc): (Vec<String>, String) =
        if let Some(obj_id) = query.object_id.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            (
                vec![obj_id.to_string()],
                format!("object_id='{obj_id}', field='{field}', lod={lod}"),
            )
        } else {
            let sim = query.sim.as_deref().unwrap_or("").trim();
            let snap = query.snap.as_deref().unwrap_or("").trim();
            (
                vec![
                    packfile_object_id(sim, snap),
                    format!("{sim}:{snap}"),
                    format!("{sim}_{snap}"),
                ],
                format!("sim='{sim}', snap='{snap}', field='{field}', lod={lod}"),
            )
        };

    let found_entry = candidates
        .iter()
        .find_map(|obj_id| reader.lookup(obj_id, lod, field).cloned())
        .ok_or_else(|| {
            EntryLookupError::NotFound(format!("packfile entry not found for {lookup_desc}"))
        })?;

    let bytes = reader.read_entry_bytes(&found_entry).map_err(|err| {
        drop(reader);
        cache.remove_if_same(&path, &reader_arc);
        EntryLookupError::CorruptOrIo(format!("failed to read packfile entry: {err}"))
    })?;
    let lookup_us = started.elapsed().as_micros();

    Ok(ReadEntryOutcome {
        entry: found_entry,
        bytes,
        lookup_us,
    })
}

/// `GET /api/packfile/entry?pack=<filename>&sim=<sim>&snap=<snap>&field=<field>&lod=<lod>`
///
/// Validates `<filename>` strictly against path traversal and `.cgs-pack` extension rules,
/// acquires a bounded per-server decode semaphore permit, reads and CRC32-verifies the
/// requested volume entry via a cached [`PackfileReader`] inside `tokio::task::spawn_blocking`,
/// and returns raw payload bytes with `X-CGS-Pack-Dims`, `X-CGS-Pack-Dtype`, and
/// `X-CGS-Pack-Lookup-Us` headers (or a clean 404 JSON error).
pub async fn packfile_entry_handler(
    State(state): State<AppState>,
    Query(query): Query<PackfileEntryQuery>,
) -> Response {
    if let Err(msg) = validate_pack_filename(&query.pack) {
        return bad_request(msg);
    }
    if let Some(obj_id) = query.object_id.as_deref() {
        if let Err(msg) = validate_key_part("object_id", obj_id) {
            return bad_request(msg);
        }
    } else {
        let Some(sim) = query.sim.as_deref() else {
            return bad_request("query parameter 'object_id' or both 'sim' and 'snap' are required");
        };
        let Some(snap) = query.snap.as_deref() else {
            return bad_request("query parameter 'object_id' or both 'sim' and 'snap' are required");
        };
        if let Err(msg) = validate_key_part("sim", sim) {
            return bad_request(msg);
        }
        if let Err(msg) = validate_key_part("snap", snap) {
            return bad_request(msg);
        }
        if sim
            .trim()
            .len()
            .saturating_add(1)
            .saturating_add(snap.trim().len())
            > MAX_KEY_PART_BYTES
        {
            return bad_request(format!(
                "combined 'sim' and 'snap' object_id must be <= {MAX_KEY_PART_BYTES} bytes"
            ));
        }
    }
    if let Err(msg) = validate_key_part("field", &query.field) {
        return bad_request(msg);
    }

    let permit = match Arc::clone(&state.packfile_decode_sem).acquire_owned().await {
        Ok(permit) => permit,
        Err(_) => return internal_error("packfile decode semaphore closed"),
    };

    let pack_dir = state.pack_dir.clone();
    let cache = Arc::clone(&state.packfile_cache);
    let task_result = tokio::task::spawn_blocking(move || {
        let _permit = permit;
        read_packfile_entry_blocking(pack_dir, cache, query)
    })
    .await;

    match task_result {
        Ok(Ok(outcome)) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/octet-stream"),
            );
            let dims_str = format!(
                "{}x{}x{}",
                outcome.entry.dims[0], outcome.entry.dims[1], outcome.entry.dims[2]
            );
            if let Ok(val) = HeaderValue::from_str(&dims_str) {
                headers.insert(HeaderName::from_static(HEADER_PACK_DIMS), val);
            }
            headers.insert(
                HeaderName::from_static(HEADER_PACK_DTYPE),
                HeaderValue::from_static(dtype_header_value(outcome.entry.dtype)),
            );
            if let Ok(val) = HeaderValue::from_str(&outcome.lookup_us.to_string()) {
                headers.insert(HeaderName::from_static(HEADER_PACK_LOOKUP_US), val);
            }
            (StatusCode::OK, headers, outcome.bytes).into_response()
        }
        Ok(Err(EntryLookupError::NotFound(msg))) => json_error(StatusCode::NOT_FOUND, msg),
        Ok(Err(EntryLookupError::TraversalRejected)) => {
            bad_request("pack filename resolves to a symlink or outside configured pack directory")
        }
        Ok(Err(EntryLookupError::CorruptOrIo(msg))) => internal_error(msg),
        Err(err) => internal_error(format!("packfile entry task failed: {err}")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use cgs_core::packfile::{CompressionCodec, PackfileWriter};

    #[cfg(unix)]
    #[test]
    fn open_regular_nofollow_rejects_symlink_and_cache_handles_atomic_replace() {
        use std::os::unix::fs::symlink;

        let dir = crate::test_temp::TestTempDir::new("cgs-packfile-nofollow");
        let target_v1 = dir.path().join("v1.cgs-pack");
        let target_v2 = dir.path().join("v2.cgs-pack");
        let link_path = dir.path().join("alias.cgs-pack");

        for (path, fill) in [(&target_v1, 1u8), (&target_v2, 2u8)] {
            let mut w = PackfileWriter::create(path).unwrap();
            w.write_u8_volume(
                packfile_object_id("TNG50-1", "099"),
                0,
                "density",
                [2, 2, 2],
                &[fill; 8],
                CompressionCodec::None,
            )
            .unwrap();
            w.finish().unwrap();
        }
        symlink(&target_v1, &link_path).unwrap();

        // Direct open with O_NOFOLLOW must reject symlinks.
        assert!(open_regular_nofollow(&link_path).is_err());

        // Cache rejects symlink path and properly invalidates on atomic file replacement.
        let cache = PackfileCache::new();
        assert!(cache.get_or_open(&link_path).is_err());

        let live_path = dir.path().join("live.cgs-pack");
        std::fs::copy(&target_v1, &live_path).unwrap();
        let (_, r1) = cache.get_or_open(&live_path).unwrap();
        let b1 = r1
            .lock()
            .unwrap()
            .read_bytes(&packfile_object_id("TNG50-1", "099"), 0, "density")
            .unwrap();
        assert_eq!(b1, vec![1u8; 8]);

        // Atomic rename replacement with new inode must invalidate cached reader.
        std::fs::rename(&target_v2, &live_path).unwrap();
        let (_, r2) = cache.get_or_open(&live_path).unwrap();
        let b2 = r2
            .lock()
            .unwrap()
            .read_bytes(&packfile_object_id("TNG50-1", "099"), 0, "density")
            .unwrap();
        assert_eq!(b2, vec![2u8; 8]);
    }

    #[test]
    fn r8_scan_pack_dir_handles_many_non_pack_files_symlinks_and_single_segment_object_id() {
        let dir = crate::test_temp::TestTempDir::new("cgs-packfile-r8-scan");
        // Create >256 unrelated non-pack files so pre-filter truncation would miss real packs.
        for i in 0..300 {
            std::fs::write(dir.path().join(format!("notes_{i:04}.txt")), b"noise").unwrap();
        }
        let pack_path = dir.path().join("preview64.cgs-pack");
        {
            let mut w = PackfileWriter::create(&pack_path).unwrap();
            w.write_u8_volume(
                "halo-0000",
                0,
                "density",
                [2, 2, 2],
                &[7u8; 8],
                CompressionCodec::None,
            )
            .unwrap();
            w.finish().unwrap();
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::symlink;
            symlink(&pack_path, dir.path().join("alias_link.cgs-pack")).unwrap();
        }

        let cache = Arc::new(PackfileCache::new());
        let status = scan_pack_dir(
            Some(dir.path().to_path_buf()),
            Arc::clone(&cache),
            PackfileStatusQuery::default(),
        );
        assert!(status.offline_ready);
        assert!(!status.scan_truncated);
        assert_eq!(
            status.file_count, 1,
            "must discover real pack despite >256 non-pack files and must not double-count symlink"
        );
        assert_eq!(status.files[0].filename, "preview64.cgs-pack");
        assert_eq!(status.files[0].entries.len(), 1);
        assert_eq!(status.files[0].entries[0].object_id, "halo-0000");
        assert_eq!(status.files[0].entries[0].field, "density");

        // Single-segment object_id lookup works via PackfileEntryQuery.object_id.
        let outcome = read_packfile_entry_blocking(
            Some(dir.path().to_path_buf()),
            cache,
            PackfileEntryQuery {
                pack: "preview64.cgs-pack".to_string(),
                object_id: Some("halo-0000".to_string()),
                sim: None,
                snap: None,
                field: "density".to_string(),
                lod: 0,
            },
        )
        .expect("single-segment object_id lookup must succeed");
        assert_eq!(outcome.bytes, vec![7u8; 8]);
        assert_eq!(outcome.entry.dims, [2, 2, 2]);
    }

    #[test]
    fn validate_filename_key_part_and_status_query_reject_malformed_inputs() {
        let max_valid = format!("{}.cgs-pack", "a".repeat(255 - PACKFILE_EXTENSION.len()));
        assert_eq!(max_valid.len(), 255);
        assert!(validate_pack_filename(&max_valid).is_ok());

        let too_long = format!("{}.cgs-pack", "a".repeat(256 - PACKFILE_EXTENSION.len()));
        assert_eq!(too_long.len(), 256);
        assert!(validate_pack_filename(&too_long).is_err());

        for bad in [
            "",
            ".cgs-pack",
            ".cgspack",
            "foo.pack",
            "a/b.cgs-pack",
            "a\\b.cgs-pack",
            "a..b.cgs-pack",
            "../x.cgs-pack",
            "bad\0name.cgs-pack",
            "bad\nname.cgs-pack",
            "bad\rname.cgs-pack",
            "bad\x1bname.cgs-pack",
            "bad\x7fname.cgs-pack",
        ] {
            assert!(
                validate_pack_filename(bad).is_err(),
                "expected filename rejection for {bad:?}"
            );
        }

        // Key parts
        let max_key = "k".repeat(MAX_KEY_PART_BYTES);
        let over_key = "k".repeat(MAX_KEY_PART_BYTES + 1);
        assert!(validate_key_part("field", &max_key).is_ok());
        assert!(validate_key_part("field", &over_key).is_err());
        assert!(validate_key_part("field", "").is_err());
        assert!(validate_key_part("field", "   ").is_err());
        assert!(validate_key_part("field", "density\r\n").is_err());
        assert!(validate_key_part("field", "\0density").is_err());
        assert!(validate_key_part("field", "density\x1b").is_err());
        assert!(validate_key_part("field", &" ".repeat(MAX_KEY_PART_BYTES * 2 + 1)).is_err());

        // Status query: empty/whitespace allowed, control/oversized rejected
        assert!(validate_status_query(&PackfileStatusQuery::default()).is_ok());
        assert!(validate_status_query(&PackfileStatusQuery {
            object_id: Some("   ".to_string()),
            offset: None,
            limit: None,
        })
        .is_ok());
        assert!(validate_status_query(&PackfileStatusQuery {
            object_id: Some(max_key),
            offset: None,
            limit: None,
        })
        .is_ok());
        for bad in [
            over_key,
            "bad\0id".to_string(),
            "bad\nid".to_string(),
            " ".repeat(MAX_KEY_PART_BYTES * 2 + 1),
        ] {
            assert!(
                validate_status_query(&PackfileStatusQuery {
                    object_id: Some(bad.clone()),
                    offset: None,
                    limit: None,
                })
                .is_err(),
                "expected status query rejection for {bad:?}"
            );
        }
    }

    #[test]
    fn summarize_toc_entries_handles_extreme_offset_and_limit_bounds() {
        let make_entry = |id: &str| PackTocEntry {
            key: cgs_core::packfile::PackKey::new(id, 0, "density"),
            codec: CompressionCodec::None,
            dtype: PackDtype::U8,
            dims: [1, 1, 1],
            offset: 40,
            compressed_len: 1,
            raw_len: 1,
            crc32: 0,
        };
        let toc = vec![make_entry("a"), make_entry("b"), make_entry("c")];

        // offset = usize::MAX does not overflow or panic
        let (items, truncated) = summarize_toc_entries_filtered(
            &toc,
            &PackfileStatusQuery {
                object_id: None,
                offset: Some(usize::MAX),
                limit: Some(usize::MAX),
            },
        );
        assert!(items.is_empty());
        assert!(!truncated);

        // limit = 0 clamps to 1 and marks truncated when more entries exist
        let (items, truncated) = summarize_toc_entries_filtered(
            &toc,
            &PackfileStatusQuery {
                object_id: None,
                offset: Some(0),
                limit: Some(0),
            },
        );
        assert_eq!(items.len(), 1);
        assert_eq!(items[0].object_id, "a");
        assert!(truncated);

        // Exact end boundary reports truncated = false
        let (items, truncated) = summarize_toc_entries_filtered(
            &toc,
            &PackfileStatusQuery {
                object_id: None,
                offset: Some(1),
                limit: Some(2),
            },
        );
        assert_eq!(items.len(), 2);
        assert!(!truncated);

        // Non-matching filter returns empty without truncation
        let (items, truncated) = summarize_toc_entries_filtered(
            &toc,
            &PackfileStatusQuery {
                object_id: Some("missing".to_string()),
                offset: None,
                limit: None,
            },
        );
        assert!(items.is_empty());
        assert!(!truncated);
    }

    #[test]
    fn packfile_cache_bounds_capacity_and_remove_if_same_preserves_newer_reader() {
        let dir = crate::test_temp::TestTempDir::new("cgs-packfile-lru-bound");
        let cache = PackfileCache::new();
        let mut first_reader = None;
        let mut first_path = None;

        for i in 0..(MAX_CACHED_PACKFILES + 4) {
            let p = dir.path().join(format!("p_{i:02}.cgs-pack"));
            let mut w = PackfileWriter::create(&p).unwrap();
            w.write_u8_volume("h0", 0, "density", [1, 1, 1], &[i as u8], CompressionCodec::None)
                .unwrap();
            w.finish().unwrap();
            let (_, reader) = cache.get_or_open(&p).unwrap();
            assert!(cache.len() <= MAX_CACHED_PACKFILES);
            if i == 0 {
                first_reader = Some(reader);
                first_path = Some(p);
            }
        }
        assert_eq!(cache.len(), MAX_CACHED_PACKFILES);

        // Re-open p_00 and verify remove_if_same with stale Arc does NOT evict the new entry.
        let p0 = first_path.unwrap();
        let stale = first_reader.unwrap();
        let (_, current) = cache.get_or_open(&p0).unwrap();
        assert!(!Arc::ptr_eq(&stale, &current));
        cache.remove_if_same(&p0, &stale);
        assert_eq!(cache.len(), MAX_CACHED_PACKFILES);
        let (_, after) = cache.get_or_open(&p0).unwrap();
        assert!(Arc::ptr_eq(&current, &after));
        cache.remove_if_same(&p0, &current);
        assert_eq!(cache.len(), MAX_CACHED_PACKFILES - 1);
    }

    #[cfg(unix)]
    #[test]
    fn packfile_cache_classifies_symlink_and_directory_as_traversal_rejected() {
        use std::os::unix::fs::symlink;

        let dir = crate::test_temp::TestTempDir::new("cgs-packfile-symlink-err");
        let real = dir.path().join("real.cgs-pack");
        let mut w = PackfileWriter::create(&real).unwrap();
        w.write_u8_volume("h0", 0, "density", [1, 1, 1], &[1u8], CompressionCodec::None)
            .unwrap();
        w.finish().unwrap();
        let link = dir.path().join("sym.cgs-pack");
        symlink(&real, &link).unwrap();
        let fake_dir = dir.path().join("subdir.cgs-pack");
        std::fs::create_dir(&fake_dir).unwrap();

        let cache = PackfileCache::new();
        assert!(matches!(
            cache.get_or_open(&link),
            Err(OpenPackError::SymlinkOrNonRegular(_))
        ));
        assert!(matches!(
            cache.get_or_open(&fake_dir),
            Err(OpenPackError::SymlinkOrNonRegular(_))
        ));

        // Directory with .cgs-pack extension is ignored cleanly by scan_pack_dir
        let status = scan_pack_dir(
            Some(dir.path().to_path_buf()),
            Arc::new(PackfileCache::new()),
            PackfileStatusQuery::default(),
        );
        assert_eq!(status.file_count, 1);
        assert_eq!(status.files[0].filename, "real.cgs-pack");
    }

    #[tokio::test]
    async fn packfile_handlers_return_clean_4xx_and_recover_from_poisoned_cache_mutex() {
        use axum::body::Body;
        use axum::http::Request;
        use tower::ServiceExt;

        let tmp = crate::test_temp::TestTempDir::new("cgs-packfile-http-bounds");
        let pack_dir = tmp.path().join("packs");
        std::fs::create_dir_all(&pack_dir).unwrap();

        let state = AppState::new(tmp.path().join("no-ui"), tmp.path().join("cache"))
            .with_pack_dir_opt(Some(pack_dir.clone()));
        // Poison PackfileCache mutex to verify lock-poisoning recovery.
        let cache_clone = Arc::clone(&state.packfile_cache);
        let _ = std::thread::spawn(move || {
            let _guard = cache_clone.inner.lock().unwrap();
            panic!("intentional poison");
        })
        .join();
        let app = crate::build_router(state);

        let long_obj = "x".repeat(MAX_KEY_PART_BYTES + 1);
        let long_sim = "s".repeat(200);
        let long_snap = "n".repeat(100);
        let bad_uris = [
            format!("/api/packfile/status?object_id={long_obj}"),
            "/api/packfile/status?object_id=bad%00id".to_string(),
            "/api/packfile/status?offset=-1".to_string(),
            "/api/packfile/status?limit=abc".to_string(),
            format!("/api/packfile/entry?pack=a.cgs-pack&sim={long_sim}&snap={long_snap}&field=density"),
            "/api/packfile/entry?pack=a%0Ac.cgs-pack&object_id=h0&field=density".to_string(),
            "/api/packfile/entry?pack=a.cgs-pack&object_id=h0&field=density%0D%0A".to_string(),
            "/api/packfile/entry?pack=a.cgs-pack&object_id=h0&field=density&lod=99999".to_string(),
        ];
        for uri in bad_uris {
            let resp = app
                .clone()
                .oneshot(Request::builder().uri(&uri).body(Body::empty()).unwrap())
                .await
                .unwrap();
            assert_eq!(resp.status(), StatusCode::BAD_REQUEST, "expected 400 for {uri}");
        }

        // Huge offset and max u16 lod do not panic or overflow (recovering from poisoned mutex)
        let st_resp = app
            .clone()
            .oneshot(
                Request::builder()
                    .uri("/api/packfile/status?offset=18446744073709551615")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(st_resp.status(), StatusCode::OK);

        let en_resp = app
            .oneshot(
                Request::builder()
                    .uri("/api/packfile/entry?pack=missing.cgs-pack&object_id=h0&field=density&lod=65535")
                    .body(Body::empty())
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(en_resp.status(), StatusCode::NOT_FOUND);
    }
}
