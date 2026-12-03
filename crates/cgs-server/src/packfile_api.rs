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
    PackDtype, PackTocEntry, PackfileError, PackfileHeader, PackfileReader, MAX_KEY_PART_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::{HashMap, HashSet};
use std::fs::File;
use std::path::{Component, Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Instant, SystemTime};

/// Required file extension for offline packfiles served from `CGS_PACK_DIR`.
pub const PACKFILE_EXTENSION: &str = ".cgs-pack";

/// Maximum accepted filename byte length for the `pack` query parameter.
const MAX_PACK_FILENAME_BYTES: usize = 255;

/// Default maximum number of concurrent blocking packfile entry decodes per server.
pub const MAX_CONCURRENT_PACKFILE_DECODES: usize = 4;

/// Maximum number of validated packfile readers/TOCs kept cached in memory per server.
const MAX_CACHED_PACKFILES: usize = 32;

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

struct CachedPackfile {
    stamp: FileStamp,
    header: PackfileHeader,
    reader: SharedPackfileReader,
    last_used_seq: u64,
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
    /// otherwise open, validate, and cache the packfile.
    fn get_or_open(
        &self,
        canonical_path: &Path,
    ) -> Result<(PackfileHeader, SharedPackfileReader), PackfileError> {
        let meta = std::fs::metadata(canonical_path)?;
        let stamp = FileStamp::from_metadata(&meta);

        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if guard
                .entries
                .get(canonical_path)
                .is_some_and(|entry| entry.stamp == stamp)
            {
                guard.seq = guard.seq.wrapping_add(1);
                let seq = guard.seq;
                let entry = guard.entries.get_mut(canonical_path).expect("checked above");
                entry.last_used_seq = seq;
                return Ok((entry.header, Arc::clone(&entry.reader)));
            }
        }

        // Open and CRC-validate outside the cache lock so concurrent requests to other
        // packfiles are never blocked by disk I/O.
        let reader = match PackfileReader::open(canonical_path) {
            Ok(reader) => reader,
            Err(err) => {
                self.remove(canonical_path);
                return Err(err);
            }
        };
        let header = *reader.header();
        let reader_arc = Arc::new(Mutex::new(reader));

        {
            let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
            if !guard.entries.contains_key(canonical_path)
                && guard.entries.len() >= MAX_CACHED_PACKFILES
            {
                if let Some(evict_key) = guard
                    .entries
                    .iter()
                    .min_by_key(|(_, v)| v.last_used_seq)
                    .map(|(k, _)| k.clone())
                {
                    guard.entries.remove(&evict_key);
                }
            }
            guard.seq = guard.seq.wrapping_add(1);
            let seq = guard.seq;
            guard.entries.insert(
                canonical_path.to_path_buf(),
                CachedPackfile {
                    stamp,
                    header,
                    reader: Arc::clone(&reader_arc),
                    last_used_seq: seq,
                },
            );
        }

        Ok((header, reader_arc))
    }

    fn remove(&self, canonical_path: &Path) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard.entries.remove(canonical_path);
    }

    fn retain_in_dir(&self, canonical_dir: &Path, active_files: &HashSet<PathBuf>) {
        let mut guard = self.inner.lock().unwrap_or_else(|p| p.into_inner());
        guard
            .entries
            .retain(|path, _| !path.starts_with(canonical_dir) || active_files.contains(path));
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
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<String>,
}

/// Response payload for `GET /api/packfile/status`.
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq, Eq)]
pub struct PackfileStatusResponse {
    pub pack_dir: Option<String>,
    pub pack_dir_exists: bool,
    pub files: Vec<PackfileFileInfo>,
    pub file_count: usize,
    pub total_entries: u64,
    pub total_size_bytes: u64,
    pub offline_ready: bool,
}

/// Query parameters for `GET /api/packfile/entry`.
#[derive(Debug, Clone, Deserialize)]
pub struct PackfileEntryQuery {
    pub pack: String,
    pub sim: String,
    pub snap: String,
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
    {
        return Err("pack filename must not contain path separators or traversal sequences");
    }
    if !filename.ends_with(PACKFILE_EXTENSION) || filename.len() == PACKFILE_EXTENSION.len() {
        return Err("pack filename must end with .cgs-pack");
    }

    let mut components = Path::new(filename).components();
    match (components.next(), components.next()) {
        (Some(Component::Normal(_)), None) => Ok(()),
        _ => Err("pack filename must be a single plain filename"),
    }
}

/// Validate a non-empty bounded query key component (`sim`, `snap`, `field`).
fn validate_key_part(name: &'static str, value: &str) -> Result<(), String> {
    let trimmed = value.trim();
    if trimmed.is_empty() || trimmed.len() > MAX_KEY_PART_BYTES {
        return Err(format!(
            "query parameter '{name}' must be 1..={MAX_KEY_PART_BYTES} bytes"
        ));
    }
    if trimmed.contains('\0') {
        return Err(format!("query parameter '{name}' contains invalid null byte"));
    }
    Ok(())
}

/// Resolve and canonicalize a validated `filename` strictly inside `pack_dir`,
/// rejecting symlink escapes outside `pack_dir`.
fn resolve_pack_path(pack_dir: &Path, filename: &str) -> Result<PathBuf, ResolvePackError> {
    let canonical_dir = std::fs::canonicalize(pack_dir).map_err(|_| ResolvePackError::NotFound)?;
    if !canonical_dir.is_dir() {
        return Err(ResolvePackError::NotFound);
    }

    let candidate = canonical_dir.join(filename);
    if !candidate.exists() {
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

fn scan_pack_dir(pack_dir: Option<PathBuf>, cache: Arc<PackfileCache>) -> PackfileStatusResponse {
    let Some(dir) = pack_dir else {
        return PackfileStatusResponse {
            pack_dir: None,
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
        };
    };

    let pack_dir_str = dir.to_string_lossy().into_owned();
    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else {
        return PackfileStatusResponse {
            pack_dir: Some(pack_dir_str),
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
        };
    };
    if !canonical_dir.is_dir() {
        return PackfileStatusResponse {
            pack_dir: Some(pack_dir_str),
            pack_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
        };
    }

    let Ok(read_dir) = std::fs::read_dir(&canonical_dir) else {
        return PackfileStatusResponse {
            pack_dir: Some(pack_dir_str),
            pack_dir_exists: true,
            files: Vec::new(),
            file_count: 0,
            total_entries: 0,
            total_size_bytes: 0,
            offline_ready: false,
        };
    };

    let mut files = Vec::new();
    let mut active_files = HashSet::new();
    let mut total_entries: u64 = 0;
    let mut total_size_bytes: u64 = 0;

    for dir_entry in read_dir.flatten() {
        let os_name = dir_entry.file_name();
        let Some(filename) = os_name.to_str() else {
            continue;
        };
        if validate_pack_filename(filename).is_err() {
            continue;
        }
        let path = dir_entry.path();
        let Ok(canonical_file) = std::fs::canonicalize(&path) else {
            continue;
        };
        if !canonical_file.starts_with(&canonical_dir) || !canonical_file.is_file() {
            continue;
        }
        active_files.insert(canonical_file.clone());
        let size_bytes = std::fs::metadata(&canonical_file)
            .map(|m| m.len())
            .unwrap_or(0);

        match cache.get_or_open(&canonical_file) {
            Ok((header, _reader)) => {
                total_entries = total_entries.saturating_add(header.entry_count as u64);
                total_size_bytes = total_size_bytes.saturating_add(size_bytes);
                files.push(PackfileFileInfo {
                    filename: filename.to_owned(),
                    entry_count: header.entry_count,
                    size_bytes,
                    version: header.version,
                    valid: true,
                    error: None,
                });
            }
            Err(err) => {
                total_size_bytes = total_size_bytes.saturating_add(size_bytes);
                files.push(PackfileFileInfo {
                    filename: filename.to_owned(),
                    entry_count: 0,
                    size_bytes,
                    version: 0,
                    valid: false,
                    error: Some(err.to_string()),
                });
            }
        }
    }

    cache.retain_in_dir(&canonical_dir, &active_files);

    files.sort_by(|a, b| a.filename.cmp(&b.filename));
    let file_count = files.len();
    let offline_ready = files.iter().any(|f| f.valid && f.entry_count > 0);

    PackfileStatusResponse {
        pack_dir: Some(pack_dir_str),
        pack_dir_exists: true,
        files,
        file_count,
        total_entries,
        total_size_bytes,
        offline_ready,
    }
}

/// `GET /api/packfile/status`
///
/// Inspects the configured `CGS_PACK_DIR` (if any) on a blocking worker thread and
/// reports discovered `.cgs-pack` files, total entry count, total size in bytes,
/// and whether offline packfile lookups are ready.
pub async fn packfile_status_handler(State(state): State<AppState>) -> Response {
    let pack_dir = state.pack_dir.clone();
    let cache = Arc::clone(&state.packfile_cache);
    match tokio::task::spawn_blocking(move || scan_pack_dir(pack_dir, cache)).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!("packfile status task failed: {err}")),
    }
}

struct ReadEntryOutcome {
    entry: PackTocEntry,
    bytes: Vec<u8>,
    lookup_us: u128,
}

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
        PackfileError::Io(io_err) if io_err.kind() == std::io::ErrorKind::NotFound => {
            EntryLookupError::NotFound(format!("packfile '{}' not found", query.pack))
        }
        other => EntryLookupError::CorruptOrIo(format!("failed to open packfile: {other}")),
    })?;

    let mut reader = reader_arc.lock().unwrap_or_else(|p| p.into_inner());

    let sim = query.sim.trim();
    let snap = query.snap.trim();
    let field = query.field.trim();
    let lod = query.lod;

    let candidates = [
        packfile_object_id(sim, snap),
        format!("{sim}:{snap}"),
        format!("{sim}_{snap}"),
    ];

    let found_entry = candidates
        .iter()
        .find_map(|obj_id| reader.lookup(obj_id, lod, field).cloned())
        .ok_or_else(|| {
            EntryLookupError::NotFound(format!(
                "packfile entry not found for sim='{sim}', snap='{snap}', field='{field}', lod={lod}"
            ))
        })?;

    let bytes = reader.read_entry_bytes(&found_entry).map_err(|err| {
        drop(reader);
        cache.remove(&path);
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
    if let Err(msg) = validate_key_part("sim", &query.sim) {
        return bad_request(msg);
    }
    if let Err(msg) = validate_key_part("snap", &query.snap) {
        return bad_request(msg);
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
            bad_request("pack filename resolves outside configured pack directory")
        }
        Ok(Err(EntryLookupError::CorruptOrIo(msg))) => internal_error(msg),
        Err(err) => internal_error(format!("packfile entry task failed: {err}")),
    }
}
