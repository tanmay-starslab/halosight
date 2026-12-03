//! Wave 96A: Progressive `.cgs-splat` (`CGSSPLT1`) Prefix-Streaming HTTP API
//! (`GET /api/splats/status`, `GET /api/splats/prefix`).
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
    encode_splat_pack_header, read_splat_pack_header, SplatError, SplatPackLimits,
    SPLAT_PACK_HEADER_SIZE, SPLAT_RECORD_BYTES,
};
use cgs_core::packfile::crc32_ieee;
use serde::{Deserialize, Serialize};
use std::fs::{File, OpenOptions};
use std::io::Read;
use std::path::{Component, Path, PathBuf};
use std::sync::Arc;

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

/// Canonical response headers returned on successful `GET /api/splats/prefix` responses.
pub const HEADER_SPLAT_TOTAL: &str = "x-cgs-splat-total";
pub const HEADER_SPLAT_RETURNED: &str = "x-cgs-splat-returned";
pub const HEADER_SPLAT_FRACTION: &str = "x-cgs-splat-fraction";

#[cfg(all(
    target_os = "linux",
    any(target_arch = "aarch64", target_arch = "arm")
))]
const UNIX_O_NOFOLLOW: i32 = 0o100000;

#[cfg(all(
    target_os = "linux",
    not(any(
        target_arch = "aarch64",
        target_arch = "arm",
        target_arch = "mips",
        target_arch = "powerpc",
        target_arch = "powerpc64",
        target_arch = "sparc",
        target_arch = "sparc64"
    ))
))]
const UNIX_O_NOFOLLOW: i32 = 0o400000;

#[cfg(any(
    target_os = "macos",
    target_os = "freebsd",
    target_os = "ios",
    target_os = "openbsd",
    target_os = "netbsd",
    target_os = "dragonfly"
))]
const UNIX_O_NOFOLLOW: i32 = 0x0100;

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
#[derive(Debug, Clone, Serialize, Deserialize, PartialEq)]
pub struct SplatsStatusResponse {
    pub splat_dir: Option<String>,
    pub splat_dir_exists: bool,
    pub files: Vec<SplatFileInfo>,
    pub file_count: usize,
    pub total_splats: u64,
    pub total_size_bytes: u64,
    pub ready: bool,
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
        opts.custom_flags(UNIX_O_NOFOLLOW);
    }

    let file = opts.open(path).map_err(|err| {
        #[cfg(unix)]
        if err.raw_os_error() == Some(40) || err.raw_os_error() == Some(62) {
            // Linux ELOOP = 40, macOS/BSD ELOOP = 62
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

fn scan_splat_dir(splat_dir: Option<PathBuf>) -> SplatsStatusResponse {
    let Some(dir) = splat_dir else {
        return SplatsStatusResponse {
            splat_dir: None,
            splat_dir_exists: false,
            files: Vec::new(),
            file_count: 0,
            total_splats: 0,
            total_size_bytes: 0,
            ready: false,
        };
    };

    let splat_dir_str = dir.to_string_lossy().into_owned();
    let Ok(canonical_dir) = std::fs::canonicalize(&dir) else {
        return SplatsStatusResponse {
            splat_dir: Some(splat_dir_str),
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
            splat_dir: Some(splat_dir_str),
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
            splat_dir: Some(splat_dir_str),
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

    for dir_entry in read_dir.flatten() {
        let os_name = dir_entry.file_name();
        let Some(filename) = os_name.to_str() else {
            continue;
        };
        if validate_splat_filename(filename).is_err() {
            continue;
        }
        let candidate = canonical_dir.join(filename);
        let Ok(mut file) = open_file_nofollow(&candidate) else {
            continue;
        };
        let size_bytes = file.metadata().map(|m| m.len()).unwrap_or(0);
        total_size_bytes = total_size_bytes.saturating_add(size_bytes);

        match read_splat_pack_header(&mut file, SplatPackLimits::default()) {
            Ok(hdr) => {
                total_splats = total_splats.saturating_add(hdr.splat_count as u64);
                files.push(SplatFileInfo {
                    filename: filename.to_owned(),
                    splat_count: hdr.splat_count,
                    size_bytes,
                    version: hdr.version,
                    total_weight: hdr.total_weight,
                    bounding_radius_kpc: hdr.bounding_radius_kpc,
                    valid: true,
                    error: None,
                });
            }
            Err(err) => {
                files.push(SplatFileInfo {
                    filename: filename.to_owned(),
                    splat_count: 0,
                    size_bytes,
                    version: 0,
                    total_weight: 0.0,
                    bounding_radius_kpc: 0.0,
                    valid: false,
                    error: Some(err.to_string()),
                });
            }
        }
    }

    files.sort_by(|a, b| a.filename.cmp(&b.filename));
    let file_count = files.len();
    let ready = files.iter().any(|f| f.valid && f.splat_count > 0);

    SplatsStatusResponse {
        splat_dir: Some(splat_dir_str),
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
/// Inspects the configured `CGS_SPLAT_DIR` (if any) on a blocking worker thread using
/// `O_NOFOLLOW` and strict `.cgs-splat` filename validation, reporting discovered
/// Astro-3DGS packs, splat counts, total size, and readiness.
pub async fn splats_status_handler(State(state): State<AppState>) -> Response {
    let splat_dir = state.splat_dir.clone();
    match tokio::task::spawn_blocking(move || scan_splat_dir(splat_dir)).await {
        Ok(status) => (StatusCode::OK, Json(status)).into_response(),
        Err(err) => internal_error(format!("splats status task failed: {err}")),
    }
}

struct PrefixStreamOutcome {
    total_splats: u32,
    returned_splats: u32,
    fraction: f64,
    bytes: Vec<u8>,
}

enum PrefixReadError {
    NotFound(String),
    TraversalRejected,
    CorruptOrIo(String),
}

fn read_splat_prefix_blocking(
    splat_dir: Option<PathBuf>,
    filename: String,
    fraction: f64,
) -> Result<PrefixStreamOutcome, PrefixReadError> {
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

    let candidate = canonical_dir.join(&filename);
    let mut file = open_file_nofollow(&candidate).map_err(|err| match err {
        OpenNoFollowError::NotFound => {
            PrefixReadError::NotFound(format!("splat pack '{filename}' not found"))
        }
        OpenNoFollowError::SymlinkOrTraversal => PrefixReadError::TraversalRejected,
        OpenNoFollowError::Io(io_err) => {
            PrefixReadError::CorruptOrIo(format!("failed to open splat pack: {io_err}"))
        }
    })?;

    let header = read_splat_pack_header(&mut file, SplatPackLimits::default())
        .map_err(|err| PrefixReadError::CorruptOrIo(format!("invalid CGSSPLT1 header: {err}")))?;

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

    let mut out = vec![0u8; SPLAT_PACK_HEADER_SIZE + payload_bytes_len];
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

    let sealed_header = encode_splat_pack_header(
        returned as u32,
        payload_crc32,
        header.total_weight,
        header.bounding_radius_kpc,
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
        Ok(Err(PrefixReadError::NotFound(msg))) => json_error(StatusCode::NOT_FOUND, msg),
        Ok(Err(PrefixReadError::TraversalRejected)) => {
            bad_request("splat pack filename resolves to a symlink or outside configured directory")
        }
        Ok(Err(PrefixReadError::CorruptOrIo(msg))) => internal_error(msg),
        Err(err) => internal_error(format!("splats prefix task failed: {err}")),
    }
}
