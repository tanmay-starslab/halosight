//! Deterministic offline volume packfile engine (`CGSPACK1` binary format).
//!
//! Stores multi-object, multi-LOD astrophysical volume datasets (such as `64^3`
//! coarse offline preview packs and `256^3` volumetric bricks) in a single
//! self-contained binary packfile with:
//!
//! - Deterministic 40-byte `CGSPACK1` magic header with TOC integrity CRC32.
//! - Strictly sorted Table of Contents (TOC) keyed by `(object_id, level, field)`.
//! - Zero-allocation `O(log N)` binary-search TOC lookup.
//! - Bounded safety validation on open: rejects invalid magic/version/flags,
//!   truncated files, oversized TOC/entries, unsorted or duplicate TOC keys,
//!   out-of-bounds payloads, and overlapping payload byte ranges.
//! - End-to-end IEEE 802.3 CRC32 verification on both the TOC and every decoded
//!   payload, plus decompression-bomb protection (`take(raw_len + 1)`).
//! - Lossless round-trip read/write for raw bytes, `u8` quantized cubes, and
//!   `f32` scientific volumes (`64^3` previews, `256^3` bricks, and arbitrary
//!   3D dimensions) with optional `flate2` zlib compression.

use flate2::read::ZlibDecoder;
use flate2::write::ZlibEncoder;
use flate2::Compression;
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::File;
use std::io::{self, Read, Seek, SeekFrom, Write};
use std::path::Path;
use thiserror::Error;

/// 8-byte magic header identifying the `CGSPACK1` binary packfile format.
pub const PACKFILE_MAGIC: [u8; 8] = *b"CGSPACK1";

/// Current `CGSPACK1` format version.
pub const PACKFILE_VERSION: u16 = 1;

/// Fixed byte length of the `CGSPACK1` file header.
pub const PACKFILE_HEADER_SIZE: u64 = 40;

/// Standard side length for coarse offline preview volumes (`64^3` = 262,144 voxels).
pub const COARSE_PREVIEW_DIM: u32 = 64;

/// Standard side length for full-resolution volumetric bricks (`256^3` = 16,777,216 voxels).
pub const BRICK_DIM: u32 = 256;

/// Default maximum number of TOC entries accepted when opening a packfile.
pub const DEFAULT_MAX_PACKFILE_ENTRIES: u32 = 262_144;

/// Default maximum serialized TOC byte length accepted when opening a packfile (64 MiB).
pub const DEFAULT_MAX_TOC_BYTES: u64 = 64 * 1024 * 1024;

/// Default maximum uncompressed payload size per entry (512 MiB).
pub const DEFAULT_MAX_ENTRY_RAW_BYTES: u64 = 512 * 1024 * 1024;

/// Default maximum compressed payload size per entry (512 MiB).
pub const DEFAULT_MAX_ENTRY_COMPRESSED_BYTES: u64 = 512 * 1024 * 1024;

/// Maximum UTF-8 byte length of `object_id` or `field` in a TOC key.
pub const MAX_KEY_PART_BYTES: usize = 256;

/// Minimum serialized byte length of a single TOC entry:
/// `2 (obj_len) + 1 (obj) + 2 (level) + 2 (fld_len) + 1 (fld) + 42 (tail) = 50`.
const MIN_TOC_ENTRY_BYTES: u64 = 50;

/// Configurable safety bounds enforced while opening and reading a packfile.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct PackfileLimits {
    pub max_entries: u32,
    pub max_toc_bytes: u64,
    pub max_entry_raw_bytes: u64,
    pub max_entry_compressed_bytes: u64,
}

impl Default for PackfileLimits {
    fn default() -> Self {
        Self {
            max_entries: DEFAULT_MAX_PACKFILE_ENTRIES,
            max_toc_bytes: DEFAULT_MAX_TOC_BYTES,
            max_entry_raw_bytes: DEFAULT_MAX_ENTRY_RAW_BYTES,
            max_entry_compressed_bytes: DEFAULT_MAX_ENTRY_COMPRESSED_BYTES,
        }
    }
}

/// Payload compression codec recorded in each TOC entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum CompressionCodec {
    /// Raw uncompressed payload bytes.
    None = 0,
    /// RFC 1950 zlib-compressed payload (fast default level via `flate2`).
    Zlib = 1,
}

impl CompressionCodec {
    fn from_u8(v: u8) -> Result<Self, PackfileError> {
        match v {
            0 => Ok(Self::None),
            1 => Ok(Self::Zlib),
            other => Err(PackfileError::UnsupportedCodec(other)),
        }
    }
}

/// Element representation recorded in each TOC entry.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[repr(u8)]
pub enum PackDtype {
    /// Opaque byte buffer (`dims` typically `[len, 1, 1]`).
    Bytes = 0,
    /// Quantized unsigned 8-bit volume (`1` byte per voxel).
    U8 = 1,
    /// Little-endian IEEE 754 `f32` volume (`4` bytes per voxel).
    F32Le = 2,
    /// Little-endian IEEE 754 `f64` volume (`8` bytes per voxel).
    F64Le = 3,
    /// Little-endian unsigned 16-bit volume (`2` bytes per voxel).
    U16Le = 4,
}

impl PackDtype {
    fn from_u8(v: u8) -> Result<Self, PackfileError> {
        match v {
            0 => Ok(Self::Bytes),
            1 => Ok(Self::U8),
            2 => Ok(Self::F32Le),
            3 => Ok(Self::F64Le),
            4 => Ok(Self::U16Le),
            other => Err(PackfileError::UnsupportedDtype(other)),
        }
    }

    /// Bytes per scalar element for this dtype.
    pub const fn elem_size(self) -> usize {
        match self {
            Self::Bytes | Self::U8 => 1,
            Self::U16Le => 2,
            Self::F32Le => 4,
            Self::F64Le => 8,
        }
    }
}

/// Canonical TOC lookup key: `(object_id, level, field)`.
#[derive(Debug, Clone, PartialEq, Eq, PartialOrd, Ord, Hash, Serialize, Deserialize)]
pub struct PackKey {
    pub object_id: String,
    pub level: u16,
    pub field: String,
}

impl PackKey {
    pub fn new(object_id: impl Into<String>, level: u16, field: impl Into<String>) -> Self {
        Self {
            object_id: object_id.into(),
            level,
            field: field.into(),
        }
    }

    fn validate(&self) -> Result<(), PackfileError> {
        validate_key_part("object_id", &self.object_id)?;
        validate_key_part("field", &self.field)?;
        Ok(())
    }
}

fn validate_key_part(label: &str, value: &str) -> Result<(), PackfileError> {
    if value.is_empty() || value.len() > MAX_KEY_PART_BYTES {
        return Err(PackfileError::InvalidKey(format!(
            "{label} length {} out of bounds (1..={MAX_KEY_PART_BYTES})",
            value.len()
        )));
    }
    if value.contains('\0') {
        return Err(PackfileError::InvalidKey(format!(
            "{label} must not contain NUL bytes"
        )));
    }
    if value.trim().is_empty() {
        return Err(PackfileError::InvalidKey(format!(
            "{label} must not be whitespace-only"
        )));
    }
    if value.chars().any(char::is_control) {
        return Err(PackfileError::InvalidKey(format!(
            "{label} must not contain control characters"
        )));
    }
    Ok(())
}

/// Decoded `CGSPACK1` file header metadata.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackfileHeader {
    pub version: u16,
    pub flags: u16,
    pub entry_count: u32,
    pub toc_offset: u64,
    pub toc_len: u64,
    pub toc_crc32: u32,
}

/// Single Table of Contents record mapping `(object_id, level, field)` to its payload range.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackTocEntry {
    pub key: PackKey,
    pub codec: CompressionCodec,
    pub dtype: PackDtype,
    pub dims: [u32; 3],
    pub offset: u64,
    pub compressed_len: u64,
    pub raw_len: u64,
    pub crc32: u32,
}

/// Summary produced by [`PackfileReader::verify_all`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct PackfileVerifyReport {
    pub entry_count: usize,
    pub total_compressed_bytes: u64,
    pub total_raw_bytes: u64,
}

/// Structured error type for `CGSPACK1` packfile operations.
#[derive(Debug, Error)]
pub enum PackfileError {
    #[error("I/O error: {0}")]
    Io(#[from] io::Error),

    #[error("invalid packfile magic header")]
    InvalidMagic,

    #[error("unsupported packfile version {0} (expected {PACKFILE_VERSION})")]
    UnsupportedVersion(u16),

    #[error("unsupported packfile header flags {0:#06x}")]
    UnsupportedFlags(u16),

    #[error("non-zero reserved header field {0:#010x}")]
    InvalidReservedField(u32),

    #[error("truncated packfile: {0}")]
    Truncated(String),

    #[error("oversized TOC: {0}")]
    OversizedToc(String),

    #[error("invalid TOC bounds: {0}")]
    InvalidTocBounds(String),

    #[error("TOC CRC32 mismatch: expected {expected:#010x}, computed {actual:#010x}")]
    TocCrcMismatch { expected: u32, actual: u32 },

    #[error("corrupt TOC: {0}")]
    CorruptToc(String),

    #[error("unsorted TOC entry at index {index}")]
    UnsortedToc { index: usize },

    #[error("duplicate TOC key: ({object_id}, level={level}, {field})")]
    DuplicateKey {
        object_id: String,
        level: u16,
        field: String,
    },

    #[error("invalid TOC key: {0}")]
    InvalidKey(String),

    #[error("unsupported compression codec id {0}")]
    UnsupportedCodec(u8),

    #[error("unsupported dtype id {0}")]
    UnsupportedDtype(u8),

    #[error("oversized entry payload: {0}")]
    OversizedEntry(String),

    #[error("entry payload out of bounds: {0}")]
    EntryOutOfBounds(String),

    #[error("overlapping payload ranges: previous ended at {prev_end}, next starts at {next_start}")]
    OverlappingEntries { prev_end: u64, next_start: u64 },

    #[error("entry not found: ({object_id}, level={level}, {field})")]
    NotFound {
        object_id: String,
        level: u16,
        field: String,
    },

    #[error("dtype mismatch: expected {expected:?}, found {found:?}")]
    DtypeMismatch {
        expected: PackDtype,
        found: PackDtype,
    },

    #[error("dimension/length mismatch: {0}")]
    DimensionMismatch(String),

    #[error("decompressed length mismatch: expected {expected} bytes, got {actual} bytes")]
    DecompressedLengthMismatch { expected: u64, actual: u64 },

    #[error("payload CRC32 mismatch for ({object_id}, level={level}, {field}): expected {expected:#010x}, computed {actual:#010x}")]
    PayloadCrcMismatch {
        object_id: String,
        level: u16,
        field: String,
        expected: u32,
        actual: u32,
    },

    #[error("packfile writer sink must be empty (found {0} existing bytes)")]
    NonEmptySink(u64),
}

// ── Pure-Rust IEEE 802.3 CRC32 (const lookup table, zero extra dependencies) ──

const fn build_crc32_slice8_tables() -> [[u32; 256]; 8] {
    let mut tables = [[0u32; 256]; 8];
    let mut i = 0usize;
    while i < 256 {
        let mut crc = i as u32;
        let mut bit = 0;
        while bit < 8 {
            if (crc & 1) != 0 {
                crc = (crc >> 1) ^ 0xEDB8_8320;
            } else {
                crc >>= 1;
            }
            bit += 1;
        }
        tables[0][i] = crc;
        i += 1;
    }
    let mut t = 1usize;
    while t < 8 {
        let mut j = 0usize;
        while j < 256 {
            let prev = tables[t - 1][j];
            tables[t][j] = (prev >> 8) ^ tables[0][(prev & 0xFF) as usize];
            j += 1;
        }
        t += 1;
    }
    tables
}

static CRC32_TABLES: [[u32; 256]; 8] = build_crc32_slice8_tables();

/// Incrementally update an IEEE 802.3 CRC32 checksum (pass `0` as initial `crc`)
/// using a compile-time Slice-by-8 lookup table.
pub fn crc32_ieee_update(crc: u32, data: &[u8]) -> u32 {
    let mut state = !crc;
    let (chunks, remainder) = data.as_chunks::<8>();
    for chunk in chunks {
        let lo = u32::from_le_bytes([chunk[0], chunk[1], chunk[2], chunk[3]]) ^ state;
        let hi = u32::from_le_bytes([chunk[4], chunk[5], chunk[6], chunk[7]]);
        state = CRC32_TABLES[7][(lo & 0xFF) as usize]
            ^ CRC32_TABLES[6][((lo >> 8) & 0xFF) as usize]
            ^ CRC32_TABLES[5][((lo >> 16) & 0xFF) as usize]
            ^ CRC32_TABLES[4][((lo >> 24) & 0xFF) as usize]
            ^ CRC32_TABLES[3][(hi & 0xFF) as usize]
            ^ CRC32_TABLES[2][((hi >> 8) & 0xFF) as usize]
            ^ CRC32_TABLES[1][((hi >> 16) & 0xFF) as usize]
            ^ CRC32_TABLES[0][((hi >> 24) & 0xFF) as usize];
    }
    for &byte in remainder {
        let idx = ((state ^ (byte as u32)) & 0xFF) as usize;
        state = (state >> 8) ^ CRC32_TABLES[0][idx];
    }
    !state
}

/// Compute the standard IEEE 802.3 CRC32 checksum of `data`.
pub fn crc32_ieee(data: &[u8]) -> u32 {
    crc32_ieee_update(0, data)
}

fn checked_voxel_count(dims: [u32; 3]) -> Result<u64, PackfileError> {
    (dims[0] as u64)
        .checked_mul(dims[1] as u64)
        .and_then(|v| v.checked_mul(dims[2] as u64))
        .ok_or_else(|| {
            PackfileError::DimensionMismatch(format!("dimensions {:?} overflow u64", dims))
        })
}

fn expected_raw_len_for_typed(dtype: PackDtype, dims: [u32; 3]) -> Result<Option<u64>, PackfileError> {
    if dims[0] == 0 || dims[1] == 0 || dims[2] == 0 {
        return Err(PackfileError::DimensionMismatch(format!(
            "dtype {:?} requires non-zero dims, got {:?}",
            dtype, dims
        )));
    }
    if dtype == PackDtype::Bytes {
        return Ok(None);
    }
    let count = checked_voxel_count(dims)?;
    let bytes = count
        .checked_mul(dtype.elem_size() as u64)
        .ok_or_else(|| {
            PackfileError::DimensionMismatch(format!(
                "dimensions {:?} with dtype {:?} overflow u64 byte length",
                dims, dtype
            ))
        })?;
    Ok(Some(bytes))
}

fn encode_header(header: &PackfileHeader) -> [u8; PACKFILE_HEADER_SIZE as usize] {
    let mut buf = [0u8; PACKFILE_HEADER_SIZE as usize];
    buf[0..8].copy_from_slice(&PACKFILE_MAGIC);
    buf[8..10].copy_from_slice(&header.version.to_le_bytes());
    buf[10..12].copy_from_slice(&header.flags.to_le_bytes());
    buf[12..16].copy_from_slice(&header.entry_count.to_le_bytes());
    buf[16..24].copy_from_slice(&header.toc_offset.to_le_bytes());
    buf[24..32].copy_from_slice(&header.toc_len.to_le_bytes());
    buf[32..36].copy_from_slice(&header.toc_crc32.to_le_bytes());
    buf[36..40].copy_from_slice(&0u32.to_le_bytes());
    buf
}

fn decode_header(buf: &[u8; PACKFILE_HEADER_SIZE as usize]) -> Result<PackfileHeader, PackfileError> {
    if buf[0..8] != PACKFILE_MAGIC {
        return Err(PackfileError::InvalidMagic);
    }
    let version = u16::from_le_bytes([buf[8], buf[9]]);
    if version != PACKFILE_VERSION {
        return Err(PackfileError::UnsupportedVersion(version));
    }
    let flags = u16::from_le_bytes([buf[10], buf[11]]);
    if flags != 0 {
        return Err(PackfileError::UnsupportedFlags(flags));
    }
    let entry_count = u32::from_le_bytes([buf[12], buf[13], buf[14], buf[15]]);
    let toc_offset = u64::from_le_bytes([
        buf[16], buf[17], buf[18], buf[19], buf[20], buf[21], buf[22], buf[23],
    ]);
    let toc_len = u64::from_le_bytes([
        buf[24], buf[25], buf[26], buf[27], buf[28], buf[29], buf[30], buf[31],
    ]);
    let toc_crc32 = u32::from_le_bytes([buf[32], buf[33], buf[34], buf[35]]);
    let reserved = u32::from_le_bytes([buf[36], buf[37], buf[38], buf[39]]);
    if reserved != 0 {
        return Err(PackfileError::InvalidReservedField(reserved));
    }
    Ok(PackfileHeader {
        version,
        flags,
        entry_count,
        toc_offset,
        toc_len,
        toc_crc32,
    })
}

fn serialize_toc(entries: &[PackTocEntry]) -> Vec<u8> {
    let exact_len: usize = entries
        .iter()
        .map(|e| 48usize + e.key.object_id.len() + e.key.field.len())
        .sum();
    let mut out = Vec::with_capacity(exact_len);
    for entry in entries {
        let obj_bytes = entry.key.object_id.as_bytes();
        let fld_bytes = entry.key.field.as_bytes();
        out.extend_from_slice(&(obj_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(obj_bytes);
        out.extend_from_slice(&entry.key.level.to_le_bytes());
        out.extend_from_slice(&(fld_bytes.len() as u16).to_le_bytes());
        out.extend_from_slice(fld_bytes);
        out.push(entry.codec as u8);
        out.push(entry.dtype as u8);
        out.extend_from_slice(&entry.dims[0].to_le_bytes());
        out.extend_from_slice(&entry.dims[1].to_le_bytes());
        out.extend_from_slice(&entry.dims[2].to_le_bytes());
        out.extend_from_slice(&entry.offset.to_le_bytes());
        out.extend_from_slice(&entry.compressed_len.to_le_bytes());
        out.extend_from_slice(&entry.raw_len.to_le_bytes());
        out.extend_from_slice(&entry.crc32.to_le_bytes());
    }
    out
}

fn take_slice<'a>(buf: &'a [u8], pos: &mut usize, n: usize) -> Result<&'a [u8], PackfileError> {
    let end = pos
        .checked_add(n)
        .ok_or_else(|| PackfileError::CorruptToc("TOC cursor overflow".to_string()))?;
    if end > buf.len() {
        return Err(PackfileError::CorruptToc(format!(
            "unexpected end of TOC at byte {} (needed {} bytes, len {})",
            *pos,
            n,
            buf.len()
        )));
    }
    let slice = &buf[*pos..end];
    *pos = end;
    Ok(slice)
}

fn take_u8(buf: &[u8], pos: &mut usize) -> Result<u8, PackfileError> {
    Ok(take_slice(buf, pos, 1)?[0])
}

fn take_u16(buf: &[u8], pos: &mut usize) -> Result<u16, PackfileError> {
    let s = take_slice(buf, pos, 2)?;
    Ok(u16::from_le_bytes([s[0], s[1]]))
}

fn take_u32(buf: &[u8], pos: &mut usize) -> Result<u32, PackfileError> {
    let s = take_slice(buf, pos, 4)?;
    Ok(u32::from_le_bytes([s[0], s[1], s[2], s[3]]))
}

fn take_u64(buf: &[u8], pos: &mut usize) -> Result<u64, PackfileError> {
    let s = take_slice(buf, pos, 8)?;
    Ok(u64::from_le_bytes([
        s[0], s[1], s[2], s[3], s[4], s[5], s[6], s[7],
    ]))
}

fn parse_and_validate_toc(
    toc_bytes: &[u8],
    header: &PackfileHeader,
    limits: PackfileLimits,
) -> Result<Vec<PackTocEntry>, PackfileError> {
    let count = header.entry_count as usize;
    let mut entries: Vec<PackTocEntry> = Vec::with_capacity(count.min(4096));
    let mut pos = 0usize;

    for idx in 0..count {
        let obj_len = take_u16(toc_bytes, &mut pos)? as usize;
        if obj_len == 0 || obj_len > MAX_KEY_PART_BYTES {
            return Err(PackfileError::InvalidKey(format!(
                "TOC entry {} has object_id length {} (allowed 1..={})",
                idx, obj_len, MAX_KEY_PART_BYTES
            )));
        }
        let obj_slice = take_slice(toc_bytes, &mut pos, obj_len)?;
        let object_id = std::str::from_utf8(obj_slice)
            .map_err(|_| PackfileError::CorruptToc(format!("non-UTF-8 object_id at entry {}", idx)))?
            .to_owned();

        let level = take_u16(toc_bytes, &mut pos)?;

        let fld_len = take_u16(toc_bytes, &mut pos)? as usize;
        if fld_len == 0 || fld_len > MAX_KEY_PART_BYTES {
            return Err(PackfileError::InvalidKey(format!(
                "TOC entry {} has field length {} (allowed 1..={})",
                idx, fld_len, MAX_KEY_PART_BYTES
            )));
        }
        let fld_slice = take_slice(toc_bytes, &mut pos, fld_len)?;
        let field = std::str::from_utf8(fld_slice)
            .map_err(|_| PackfileError::CorruptToc(format!("non-UTF-8 field at entry {}", idx)))?
            .to_owned();

        let codec = CompressionCodec::from_u8(take_u8(toc_bytes, &mut pos)?)?;
        let dtype = PackDtype::from_u8(take_u8(toc_bytes, &mut pos)?)?;
        let dims = [
            take_u32(toc_bytes, &mut pos)?,
            take_u32(toc_bytes, &mut pos)?,
            take_u32(toc_bytes, &mut pos)?,
        ];
        let offset = take_u64(toc_bytes, &mut pos)?;
        let compressed_len = take_u64(toc_bytes, &mut pos)?;
        let raw_len = take_u64(toc_bytes, &mut pos)?;
        let crc32 = take_u32(toc_bytes, &mut pos)?;

        let key = PackKey {
            object_id,
            level,
            field,
        };
        key.validate()?;

        // Enforce strict ascending sort order (guarantees O(log N) binary search and uniqueness).
        if let Some(prev) = entries.last() {
            match prev.key.cmp(&key) {
                std::cmp::Ordering::Less => {}
                std::cmp::Ordering::Equal => {
                    return Err(PackfileError::DuplicateKey {
                        object_id: key.object_id,
                        level: key.level,
                        field: key.field,
                    });
                }
                std::cmp::Ordering::Greater => {
                    return Err(PackfileError::UnsortedToc { index: idx });
                }
            }
        }

        // Enforce bounded payload sizes.
        if raw_len > limits.max_entry_raw_bytes {
            return Err(PackfileError::OversizedEntry(format!(
                "entry {} raw_len {} exceeds limit {}",
                idx, raw_len, limits.max_entry_raw_bytes
            )));
        }
        if compressed_len > limits.max_entry_compressed_bytes {
            return Err(PackfileError::OversizedEntry(format!(
                "entry {} compressed_len {} exceeds limit {}",
                idx, compressed_len, limits.max_entry_compressed_bytes
            )));
        }

        // Enforce codec/length consistency.
        if codec == CompressionCodec::None && compressed_len != raw_len {
            return Err(PackfileError::CorruptToc(format!(
                "uncompressed entry {} has compressed_len {} != raw_len {}",
                idx, compressed_len, raw_len
            )));
        }
        if codec == CompressionCodec::Zlib && compressed_len == 0 {
            return Err(PackfileError::CorruptToc(format!(
                "zlib entry {} has zero compressed_len",
                idx
            )));
        }

        // Enforce typed volume dimension consistency.
        if let Some(expected_bytes) = expected_raw_len_for_typed(dtype, dims)? {
            if raw_len != expected_bytes {
                return Err(PackfileError::DimensionMismatch(format!(
                    "entry {} dtype {:?} dims {:?} expects {} bytes, TOC has {}",
                    idx, dtype, dims, expected_bytes, raw_len
                )));
            }
        }

        // Enforce payload lies strictly inside [PACKFILE_HEADER_SIZE, header.toc_offset].
        if offset < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::EntryOutOfBounds(format!(
                "entry {} offset {} overlaps file header (< {})",
                idx, offset, PACKFILE_HEADER_SIZE
            )));
        }
        let end = offset.checked_add(compressed_len).ok_or_else(|| {
            PackfileError::EntryOutOfBounds(format!("entry {} offset + compressed_len overflow", idx))
        })?;
        if end > header.toc_offset {
            return Err(PackfileError::EntryOutOfBounds(format!(
                "entry {} range {}..{} exceeds toc_offset {}",
                idx, offset, end, header.toc_offset
            )));
        }

        entries.push(PackTocEntry {
            key,
            codec,
            dtype,
            dims,
            offset,
            compressed_len,
            raw_len,
            crc32,
        });
    }

    if pos != toc_bytes.len() {
        return Err(PackfileError::CorruptToc(format!(
            "TOC has {} trailing unconsumed bytes",
            toc_bytes.len() - pos
        )));
    }

    // Verify no two payload ranges overlap.
    let mut ranges: Vec<(u64, u64)> = Vec::with_capacity(entries.len());
    for (idx, e) in entries.iter().enumerate() {
        let end = e.offset.checked_add(e.compressed_len).ok_or_else(|| {
            PackfileError::EntryOutOfBounds(format!(
                "entry {} offset + compressed_len overflow",
                idx
            ))
        })?;
        ranges.push((e.offset, end));
    }
    ranges.sort_unstable_by_key(|&(start, end)| (start, end));
    for pair in ranges.windows(2) {
        let (_, prev_end) = pair[0];
        let (next_start, _) = pair[1];
        if prev_end > next_start {
            return Err(PackfileError::OverlappingEntries {
                prev_end,
                next_start,
            });
        }
    }

    Ok(entries)
}

/// Streaming writer for `CGSPACK1` offline volume packfiles.
///
/// Payloads are written sequentially to the underlying sink, and [`PackfileWriter::finish`]
/// writes the strictly sorted TOC + final `CGSPACK1` header with TOC CRC32.
pub struct PackfileWriter<W: Write + Seek> {
    writer: W,
    entries: Vec<PackTocEntry>,
    seen_keys: HashSet<PackKey>,
    cursor: u64,
    compression_level: Compression,
    limits: PackfileLimits,
}

impl PackfileWriter<File> {
    /// Create a new packfile on disk at `path`.
    pub fn create(path: impl AsRef<Path>) -> Result<Self, PackfileError> {
        let file = File::create(path)?;
        Self::new(file)
    }
}

impl<W: Write + Seek> PackfileWriter<W> {
    /// Initialize a `CGSPACK1` writer over any empty `Write + Seek` sink (such as a newly created `File` or empty `Cursor<Vec<u8>>`).
    ///
    /// Returns [`PackfileError::NonEmptySink`] if the sink already contains bytes so stale
    /// trailing data cannot corrupt the finalized packfile.
    pub fn new(mut writer: W) -> Result<Self, PackfileError> {
        let existing_len = writer.seek(SeekFrom::End(0))?;
        if existing_len != 0 {
            return Err(PackfileError::NonEmptySink(existing_len));
        }
        writer.seek(SeekFrom::Start(0))?;
        let placeholder = [0u8; PACKFILE_HEADER_SIZE as usize];
        writer.write_all(&placeholder)?;
        Ok(Self {
            writer,
            entries: Vec::new(),
            seen_keys: HashSet::new(),
            cursor: PACKFILE_HEADER_SIZE,
            compression_level: Compression::fast(),
            limits: PackfileLimits::default(),
        })
    }

    /// Override the `flate2` zlib compression level used for `CompressionCodec::Zlib` entries.
    pub fn with_compression_level(mut self, level: Compression) -> Self {
        self.compression_level = level;
        self
    }

    /// Override safety limits enforced during writes.
    pub fn with_limits(mut self, limits: PackfileLimits) -> Self {
        self.limits = limits;
        self
    }

    fn validate_write_preconditions(
        &self,
        key: &PackKey,
        dtype: PackDtype,
        dims: [u32; 3],
        raw_len: u64,
    ) -> Result<(), PackfileError> {
        key.validate()?;
        if self.entries.len() >= self.limits.max_entries as usize {
            return Err(PackfileError::OversizedToc(format!(
                "entry count would exceed limit {}",
                self.limits.max_entries
            )));
        }
        if self.seen_keys.contains(key) {
            return Err(PackfileError::DuplicateKey {
                object_id: key.object_id.clone(),
                level: key.level,
                field: key.field.clone(),
            });
        }
        if raw_len > self.limits.max_entry_raw_bytes {
            return Err(PackfileError::OversizedEntry(format!(
                "raw_len {} exceeds limit {}",
                raw_len, self.limits.max_entry_raw_bytes
            )));
        }
        if let Some(expected) = expected_raw_len_for_typed(dtype, dims)? {
            if raw_len != expected {
                return Err(PackfileError::DimensionMismatch(format!(
                    "dtype {:?} dims {:?} expects {} bytes, got {}",
                    dtype, dims, expected, raw_len
                )));
            }
        }
        Ok(())
    }

    /// Write an opaque byte-slice entry into the packfile.
    pub fn write_entry(
        &mut self,
        key: PackKey,
        raw_bytes: &[u8],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        let dim0 = u32::try_from(raw_bytes.len()).map_err(|_| {
            PackfileError::OversizedEntry(format!(
                "opaque entry byte length {} exceeds u32::MAX",
                raw_bytes.len()
            ))
        })?;
        self.write_typed_entry(key, PackDtype::Bytes, [dim0, 1, 1], raw_bytes, codec)
    }

    /// Write a typed 3D volume payload into the packfile.
    pub fn write_typed_entry(
        &mut self,
        key: PackKey,
        dtype: PackDtype,
        dims: [u32; 3],
        raw_bytes: &[u8],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        let raw_len = raw_bytes.len() as u64;
        self.validate_write_preconditions(&key, dtype, dims, raw_len)?;

        let crc32 = crc32_ieee(raw_bytes);
        let offset = self.cursor;

        let (compressed_len, next_cursor) = match codec {
            CompressionCodec::None => {
                if raw_len > self.limits.max_entry_compressed_bytes {
                    return Err(PackfileError::OversizedEntry(format!(
                        "compressed_len {} exceeds limit {}",
                        raw_len, self.limits.max_entry_compressed_bytes
                    )));
                }
                let next_cursor = self.cursor.checked_add(raw_len).ok_or_else(|| {
                    PackfileError::EntryOutOfBounds("packfile byte offset overflow".to_string())
                })?;
                self.writer.write_all(raw_bytes)?;
                (raw_len, next_cursor)
            }
            CompressionCodec::Zlib => {
                let mut encoder = ZlibEncoder::new(Vec::new(), self.compression_level);
                encoder.write_all(raw_bytes)?;
                let compressed = encoder.finish()?;
                let clen = compressed.len() as u64;
                if clen > self.limits.max_entry_compressed_bytes {
                    return Err(PackfileError::OversizedEntry(format!(
                        "compressed_len {} exceeds limit {}",
                        clen, self.limits.max_entry_compressed_bytes
                    )));
                }
                let next_cursor = self.cursor.checked_add(clen).ok_or_else(|| {
                    PackfileError::EntryOutOfBounds("packfile byte offset overflow".to_string())
                })?;
                self.writer.write_all(&compressed)?;
                (clen, next_cursor)
            }
        };

        self.cursor = next_cursor;

        let entry = PackTocEntry {
            key: key.clone(),
            codec,
            dtype,
            dims,
            offset,
            compressed_len,
            raw_len,
            crc32,
        };
        self.seen_keys.insert(key);
        self.entries.push(entry.clone());
        Ok(entry)
    }

    /// Write a quantized `u8` 3D volume with arbitrary `dims`.
    pub fn write_u8_volume(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        dims: [u32; 3],
        voxels: &[u8],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        self.write_typed_entry(
            PackKey::new(object_id, level, field),
            PackDtype::U8,
            dims,
            voxels,
            codec,
        )
    }

    /// Write a little-endian `u16` 3D volume with arbitrary `dims`.
    pub fn write_u16_volume(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        dims: [u32; 3],
        voxels: &[u16],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        let key = PackKey::new(object_id, level, field);
        let raw_len = (voxels.len() as u64).checked_mul(2).ok_or_else(|| {
            PackfileError::DimensionMismatch("u16 volume byte length overflow".to_string())
        })?;
        self.validate_write_preconditions(&key, PackDtype::U16Le, dims, raw_len)?;
        let raw_cap = voxels.len().checked_mul(2).ok_or_else(|| {
            PackfileError::DimensionMismatch("u16 volume byte length overflow".to_string())
        })?;
        let mut raw = Vec::with_capacity(raw_cap);
        for &v in voxels {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        self.write_typed_entry(key, PackDtype::U16Le, dims, &raw, codec)
    }

    /// Write a little-endian `f64` 3D volume with arbitrary `dims`.
    pub fn write_f64_volume(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        dims: [u32; 3],
        voxels: &[f64],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        let key = PackKey::new(object_id, level, field);
        let raw_len = (voxels.len() as u64).checked_mul(8).ok_or_else(|| {
            PackfileError::DimensionMismatch("f64 volume byte length overflow".to_string())
        })?;
        self.validate_write_preconditions(&key, PackDtype::F64Le, dims, raw_len)?;
        let raw_cap = voxels.len().checked_mul(8).ok_or_else(|| {
            PackfileError::DimensionMismatch("f64 volume byte length overflow".to_string())
        })?;
        let mut raw = Vec::with_capacity(raw_cap);
        for &v in voxels {
            raw.extend_from_slice(&v.to_le_bytes());
        }
        self.write_typed_entry(key, PackDtype::F64Le, dims, &raw, codec)
    }

    /// Write a little-endian `f32` 3D volume with arbitrary `dims`.
    pub fn write_f32_volume(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        dims: [u32; 3],
        voxels: &[f32],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        let key = PackKey::new(object_id, level, field);
        let raw_len = (voxels.len() as u64).checked_mul(4).ok_or_else(|| {
            PackfileError::DimensionMismatch("f32 volume byte length overflow".to_string())
        })?;
        self.validate_write_preconditions(&key, PackDtype::F32Le, dims, raw_len)?;
        #[cfg(target_endian = "little")]
        {
            // SAFETY: `f32` has no padding and any initialized slice can be viewed as its raw LE bytes.
            let raw: &[u8] = if voxels.is_empty() {
                &[]
            } else {
                unsafe {
                    std::slice::from_raw_parts(
                        voxels.as_ptr().cast::<u8>(),
                        std::mem::size_of_val(voxels),
                    )
                }
            };
            self.write_typed_entry(key, PackDtype::F32Le, dims, raw, codec)
        }
        #[cfg(not(target_endian = "little"))]
        {
            let raw_cap = voxels.len().checked_mul(4).ok_or_else(|| {
                PackfileError::DimensionMismatch("f32 volume byte length overflow".to_string())
            })?;
            let mut raw = Vec::with_capacity(raw_cap);
            for &v in voxels {
                raw.extend_from_slice(&v.to_le_bytes());
            }
            self.write_typed_entry(key, PackDtype::F32Le, dims, &raw, codec)
        }
    }

    /// Write a `64^3` coarse offline preview pack (`u8` quantized voxels).
    pub fn write_coarse_preview_u8(
        &mut self,
        object_id: impl Into<String>,
        field: impl Into<String>,
        voxels: &[u8],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        self.write_u8_volume(
            object_id,
            0,
            field,
            [COARSE_PREVIEW_DIM; 3],
            voxels,
            codec,
        )
    }

    /// Write a `64^3` coarse offline preview pack (`f32` scientific voxels).
    pub fn write_coarse_preview_f32(
        &mut self,
        object_id: impl Into<String>,
        field: impl Into<String>,
        voxels: &[f32],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        self.write_f32_volume(
            object_id,
            0,
            field,
            [COARSE_PREVIEW_DIM; 3],
            voxels,
            codec,
        )
    }

    /// Write a `256^3` volumetric brick (`u8` quantized voxels).
    pub fn write_brick_u8(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        voxels: &[u8],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        self.write_u8_volume(object_id, level, field, [BRICK_DIM; 3], voxels, codec)
    }

    /// Write a `256^3` volumetric brick (`f32` scientific voxels).
    pub fn write_brick_f32(
        &mut self,
        object_id: impl Into<String>,
        level: u16,
        field: impl Into<String>,
        voxels: &[f32],
        codec: CompressionCodec,
    ) -> Result<PackTocEntry, PackfileError> {
        self.write_f32_volume(object_id, level, field, [BRICK_DIM; 3], voxels, codec)
    }

    /// Finalize the packfile: sort TOC entries deterministically by `(object_id, level, field)`,
    /// append the serialized TOC, seek back to byte 0 to write the `CGSPACK1` header, flush,
    /// and return `(inner_writer, header)`.
    pub fn finish(mut self) -> Result<(W, PackfileHeader), PackfileError> {
        self.entries.sort_by(|a, b| a.key.cmp(&b.key));
        let toc_bytes = serialize_toc(&self.entries);
        let toc_len = toc_bytes.len() as u64;
        if toc_len > self.limits.max_toc_bytes {
            return Err(PackfileError::OversizedToc(format!(
                "serialized TOC length {} exceeds limit {}",
                toc_len, self.limits.max_toc_bytes
            )));
        }

        let entry_count = u32::try_from(self.entries.len()).map_err(|_| {
            PackfileError::OversizedToc(format!(
                "entry count {} exceeds u32::MAX",
                self.entries.len()
            ))
        })?;
        let toc_offset = self.cursor;
        let _toc_end = toc_offset.checked_add(toc_len).ok_or_else(|| {
            PackfileError::InvalidTocBounds("toc_offset + toc_len overflow".to_string())
        })?;
        let toc_crc32 = crc32_ieee(&toc_bytes);
        self.writer.write_all(&toc_bytes)?;

        let header = PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count,
            toc_offset,
            toc_len,
            toc_crc32,
        };
        let header_bytes = encode_header(&header);
        self.writer.seek(SeekFrom::Start(0))?;
        self.writer.write_all(&header_bytes)?;
        self.writer.flush()?;

        Ok((self.writer, header))
    }
}

/// Indexed reader for `CGSPACK1` offline volume packfiles.
///
/// Validates the header, TOC CRC32, strict sort order, payload bounds, and
/// non-overlapping ranges on open, then serves `O(log N)` binary-search lookups
/// and CRC32-verified reads.
pub struct PackfileReader<R: Read + Seek> {
    reader: R,
    header: PackfileHeader,
    entries: Vec<PackTocEntry>,
    limits: PackfileLimits,
}

impl PackfileReader<File> {
    /// Open and validate a `CGSPACK1` packfile from disk with default safety limits.
    pub fn open(path: impl AsRef<Path>) -> Result<Self, PackfileError> {
        Self::open_with_limits(path, PackfileLimits::default())
    }

    /// Open and validate a `CGSPACK1` packfile from disk with custom safety limits.
    pub fn open_with_limits(
        path: impl AsRef<Path>,
        limits: PackfileLimits,
    ) -> Result<Self, PackfileError> {
        let file = File::open(path)?;
        Self::from_reader_with_limits(file, limits)
    }
}

impl<R: Read + Seek> PackfileReader<R> {
    /// Validate only the 40-byte `CGSPACK1` header and TOC bounds without reading or
    /// allocating the full Table of Contents (useful for high-count directory scans).
    pub fn inspect_header_with_limits(
        mut reader: R,
        limits: PackfileLimits,
    ) -> Result<PackfileHeader, PackfileError> {
        let file_len = reader.seek(SeekFrom::End(0))?;
        if file_len < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::Truncated(format!(
                "file length {} is smaller than {}-byte header",
                file_len, PACKFILE_HEADER_SIZE
            )));
        }

        reader.seek(SeekFrom::Start(0))?;
        let mut header_buf = [0u8; PACKFILE_HEADER_SIZE as usize];
        reader.read_exact(&mut header_buf).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                PackfileError::Truncated("unexpected EOF reading packfile header".to_string())
            } else {
                PackfileError::Io(e)
            }
        })?;
        let header = decode_header(&header_buf)?;

        if header.entry_count > limits.max_entries {
            return Err(PackfileError::OversizedToc(format!(
                "entry_count {} exceeds limit {}",
                header.entry_count, limits.max_entries
            )));
        }
        if header.toc_len > limits.max_toc_bytes {
            return Err(PackfileError::OversizedToc(format!(
                "toc_len {} exceeds limit {}",
                header.toc_len, limits.max_toc_bytes
            )));
        }
        let min_toc_len = u64::from(header.entry_count)
            .checked_mul(MIN_TOC_ENTRY_BYTES)
            .ok_or_else(|| {
                PackfileError::CorruptToc("entry_count * MIN_TOC_ENTRY_BYTES overflow".to_string())
            })?;
        if header.toc_len < min_toc_len || (header.entry_count == 0 && header.toc_len != 0) {
            return Err(PackfileError::CorruptToc(format!(
                "toc_len {} is inconsistent with entry_count {} (minimum {} bytes)",
                header.toc_len, header.entry_count, min_toc_len
            )));
        }
        if header.toc_offset < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::CorruptToc(format!(
                "toc_offset {} overlaps header (< {})",
                header.toc_offset, PACKFILE_HEADER_SIZE
            )));
        }
        let toc_end = header.toc_offset.checked_add(header.toc_len).ok_or_else(|| {
            PackfileError::CorruptToc("toc_offset + toc_len overflow".to_string())
        })?;
        if toc_end > file_len {
            return Err(PackfileError::Truncated(format!(
                "TOC range {}..{} exceeds file length {}",
                header.toc_offset, toc_end, file_len
            )));
        }
        if toc_end != file_len {
            return Err(PackfileError::InvalidTocBounds(format!(
                "TOC end {} does not match file length {}",
                toc_end, file_len
            )));
        }
        Ok(header)
    }

    /// Open and validate a `CGSPACK1` packfile from any `Read + Seek` source.
    pub fn from_reader(reader: R) -> Result<Self, PackfileError> {
        Self::from_reader_with_limits(reader, PackfileLimits::default())
    }

    /// Open and validate a `CGSPACK1` packfile from any `Read + Seek` source with custom limits.
    pub fn from_reader_with_limits(
        mut reader: R,
        limits: PackfileLimits,
    ) -> Result<Self, PackfileError> {
        let file_len = reader.seek(SeekFrom::End(0))?;
        if file_len < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::Truncated(format!(
                "file length {} is smaller than {}-byte header",
                file_len, PACKFILE_HEADER_SIZE
            )));
        }

        reader.seek(SeekFrom::Start(0))?;
        let mut header_buf = [0u8; PACKFILE_HEADER_SIZE as usize];
        reader.read_exact(&mut header_buf).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                PackfileError::Truncated("unexpected EOF reading packfile header".to_string())
            } else {
                PackfileError::Io(e)
            }
        })?;
        let header = decode_header(&header_buf)?;

        if header.entry_count > limits.max_entries {
            return Err(PackfileError::OversizedToc(format!(
                "entry_count {} exceeds limit {}",
                header.entry_count, limits.max_entries
            )));
        }
        if header.toc_len > limits.max_toc_bytes {
            return Err(PackfileError::OversizedToc(format!(
                "toc_len {} exceeds limit {}",
                header.toc_len, limits.max_toc_bytes
            )));
        }
        let min_toc_len = u64::from(header.entry_count)
            .checked_mul(MIN_TOC_ENTRY_BYTES)
            .ok_or_else(|| {
                PackfileError::CorruptToc("entry_count * MIN_TOC_ENTRY_BYTES overflow".to_string())
            })?;
        if header.toc_len < min_toc_len || (header.entry_count == 0 && header.toc_len != 0) {
            return Err(PackfileError::CorruptToc(format!(
                "toc_len {} is inconsistent with entry_count {} (minimum {} bytes)",
                header.toc_len, header.entry_count, min_toc_len
            )));
        }
        if header.toc_offset < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::InvalidTocBounds(format!(
                "toc_offset {} overlaps file header",
                header.toc_offset
            )));
        }
        let toc_end = header.toc_offset.checked_add(header.toc_len).ok_or_else(|| {
            PackfileError::InvalidTocBounds("toc_offset + toc_len overflow".to_string())
        })?;
        if toc_end > file_len {
            return Err(PackfileError::Truncated(format!(
                "TOC end {} exceeds file length {}",
                toc_end, file_len
            )));
        }
        if toc_end != file_len {
            return Err(PackfileError::InvalidTocBounds(format!(
                "TOC end {} does not match file length {}",
                toc_end, file_len
            )));
        }

        reader.seek(SeekFrom::Start(header.toc_offset))?;
        let toc_len_usize = usize::try_from(header.toc_len).map_err(|_| {
            PackfileError::OversizedToc(format!(
                "toc_len {} exceeds platform addressable size",
                header.toc_len
            ))
        })?;
        let mut toc_bytes = vec![0u8; toc_len_usize];
        reader.read_exact(&mut toc_bytes).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof {
                PackfileError::Truncated("unexpected EOF reading packfile TOC".to_string())
            } else {
                PackfileError::Io(e)
            }
        })?;

        let actual_toc_crc = crc32_ieee(&toc_bytes);
        if actual_toc_crc != header.toc_crc32 {
            return Err(PackfileError::TocCrcMismatch {
                expected: header.toc_crc32,
                actual: actual_toc_crc,
            });
        }

        let entries = parse_and_validate_toc(&toc_bytes, &header, limits)?;
        Ok(Self {
            reader,
            header,
            entries,
            limits,
        })
    }

    /// Return the parsed `CGSPACK1` file header.
    pub fn header(&self) -> &PackfileHeader {
        &self.header
    }

    /// Return the sorted slice of all TOC entries.
    pub fn entries(&self) -> &[PackTocEntry] {
        &self.entries
    }

    /// Number of indexed entries in the packfile.
    pub fn len(&self) -> usize {
        self.entries.len()
    }

    /// Returns `true` if the packfile contains no entries.
    pub fn is_empty(&self) -> bool {
        self.entries.is_empty()
    }

    /// Zero-allocation `O(log N)` binary-search lookup by `(object_id, level, field)`.
    pub fn lookup(&self, object_id: &str, level: u16, field: &str) -> Option<&PackTocEntry> {
        let idx = self
            .entries
            .binary_search_by(|entry| {
                entry
                    .key
                    .object_id
                    .as_str()
                    .cmp(object_id)
                    .then_with(|| entry.key.level.cmp(&level))
                    .then_with(|| entry.key.field.as_str().cmp(field))
            })
            .ok()?;
        self.entries.get(idx)
    }

    /// Read, decompress (if zlib-encoded), and CRC32-verify the raw bytes for `(object_id, level, field)`.
    pub fn read_bytes(
        &mut self,
        object_id: &str,
        level: u16,
        field: &str,
    ) -> Result<Vec<u8>, PackfileError> {
        let entry = self
            .lookup(object_id, level, field)
            .cloned()
            .ok_or_else(|| PackfileError::NotFound {
                object_id: object_id.to_owned(),
                level,
                field: field.to_owned(),
            })?;
        self.read_entry_bytes(&entry)
    }

    /// Read, decompress, and CRC32-verify the raw bytes for an already-located TOC entry.
    pub fn read_entry_bytes(&mut self, entry: &PackTocEntry) -> Result<Vec<u8>, PackfileError> {
        if entry.raw_len > self.limits.max_entry_raw_bytes {
            return Err(PackfileError::OversizedEntry(format!(
                "entry raw_len {} exceeds limit {}",
                entry.raw_len, self.limits.max_entry_raw_bytes
            )));
        }
        if entry.compressed_len > self.limits.max_entry_compressed_bytes {
            return Err(PackfileError::OversizedEntry(format!(
                "entry compressed_len {} exceeds limit {}",
                entry.compressed_len, self.limits.max_entry_compressed_bytes
            )));
        }
        if entry.codec == CompressionCodec::None && entry.compressed_len != entry.raw_len {
            return Err(PackfileError::CorruptToc(format!(
                "uncompressed entry has compressed_len {} != raw_len {}",
                entry.compressed_len, entry.raw_len
            )));
        }
        if entry.codec == CompressionCodec::Zlib && entry.compressed_len == 0 {
            return Err(PackfileError::CorruptToc(
                "zlib entry has zero compressed_len".to_string(),
            ));
        }
        if entry.offset < PACKFILE_HEADER_SIZE {
            return Err(PackfileError::EntryOutOfBounds(format!(
                "entry offset {} overlaps file header (< {})",
                entry.offset, PACKFILE_HEADER_SIZE
            )));
        }
        let end = entry.offset.checked_add(entry.compressed_len).ok_or_else(|| {
            PackfileError::EntryOutOfBounds("entry offset + compressed_len overflow".to_string())
        })?;
        if end > self.header.toc_offset {
            return Err(PackfileError::EntryOutOfBounds(format!(
                "entry range {}..{} exceeds toc_offset {}",
                entry.offset, end, self.header.toc_offset
            )));
        }

        let compressed_len_usize = usize::try_from(entry.compressed_len).map_err(|_| {
            PackfileError::OversizedEntry(format!(
                "entry compressed_len {} exceeds platform addressable size",
                entry.compressed_len
            ))
        })?;
        let raw_len_usize = usize::try_from(entry.raw_len).map_err(|_| {
            PackfileError::OversizedEntry(format!(
                "entry raw_len {} exceeds platform addressable size",
                entry.raw_len
            ))
        })?;

        self.reader.seek(SeekFrom::Start(entry.offset))?;

        let raw = match entry.codec {
            CompressionCodec::None => {
                let mut buf = vec![0u8; compressed_len_usize];
                self.reader.read_exact(&mut buf).map_err(|e| {
                    if e.kind() == io::ErrorKind::UnexpectedEof {
                        PackfileError::Truncated(format!(
                            "unexpected EOF reading payload for ({}, {}, {})",
                            entry.key.object_id, entry.key.level, entry.key.field
                        ))
                    } else {
                        PackfileError::Io(e)
                    }
                })?;
                buf
            }
            CompressionCodec::Zlib => {
                // Stream-decompress directly from the bounded compressed slice on the underlying
                // reader to avoid holding both encoded and decoded buffers simultaneously, while
                // capping output at `raw_len + 1` bytes to prevent decompression bombs.
                let limited_compressed = self.reader.by_ref().take(entry.compressed_len);
                let decoder = ZlibDecoder::new(limited_compressed);
                let mut bounded = decoder.take(entry.raw_len.saturating_add(1));
                let mut decoded = Vec::with_capacity(raw_len_usize.min(1024 * 1024));
                bounded.read_to_end(&mut decoded).map_err(|e| {
                    if e.kind() == io::ErrorKind::UnexpectedEof {
                        PackfileError::Truncated(format!(
                            "unexpected EOF reading zlib payload for ({}, {}, {})",
                            entry.key.object_id, entry.key.level, entry.key.field
                        ))
                    } else {
                        PackfileError::Io(e)
                    }
                })?;
                if decoded.len() as u64 != entry.raw_len {
                    return Err(PackfileError::DecompressedLengthMismatch {
                        expected: entry.raw_len,
                        actual: decoded.len() as u64,
                    });
                }
                let consumed_compressed = bounded.into_inner().total_in();
                if consumed_compressed != entry.compressed_len {
                    return Err(PackfileError::CorruptToc(format!(
                        "zlib payload for ({}, {}, {}) has {} trailing bytes after stream end",
                        entry.key.object_id,
                        entry.key.level,
                        entry.key.field,
                        entry.compressed_len.saturating_sub(consumed_compressed)
                    )));
                }
                decoded
            }
        };

        let actual_crc = crc32_ieee(&raw);
        if actual_crc != entry.crc32 {
            return Err(PackfileError::PayloadCrcMismatch {
                object_id: entry.key.object_id.clone(),
                level: entry.key.level,
                field: entry.key.field.clone(),
                expected: entry.crc32,
                actual: actual_crc,
            });
        }

        Ok(raw)
    }

    /// Read and CRC32-verify a quantized `u8` 3D volume, returning `(dims, voxels)`.
    pub fn read_u8_volume(
        &mut self,
        object_id: &str,
        level: u16,
        field: &str,
    ) -> Result<([u32; 3], Vec<u8>), PackfileError> {
        let entry = self
            .lookup(object_id, level, field)
            .cloned()
            .ok_or_else(|| PackfileError::NotFound {
                object_id: object_id.to_owned(),
                level,
                field: field.to_owned(),
            })?;
        if entry.dtype != PackDtype::U8 {
            return Err(PackfileError::DtypeMismatch {
                expected: PackDtype::U8,
                found: entry.dtype,
            });
        }
        let raw = self.read_entry_bytes(&entry)?;
        Ok((entry.dims, raw))
    }

    /// Read and CRC32-verify a little-endian `u16` 3D volume, returning `(dims, voxels)`.
    pub fn read_u16_volume(
        &mut self,
        object_id: &str,
        level: u16,
        field: &str,
    ) -> Result<([u32; 3], Vec<u16>), PackfileError> {
        let entry = self
            .lookup(object_id, level, field)
            .cloned()
            .ok_or_else(|| PackfileError::NotFound {
                object_id: object_id.to_owned(),
                level,
                field: field.to_owned(),
            })?;
        if entry.dtype != PackDtype::U16Le {
            return Err(PackfileError::DtypeMismatch {
                expected: PackDtype::U16Le,
                found: entry.dtype,
            });
        }
        let raw = self.read_entry_bytes(&entry)?;
        if !raw.len().is_multiple_of(2) {
            return Err(PackfileError::DimensionMismatch(format!(
                "u16 payload byte length {} is not divisible by 2",
                raw.len()
            )));
        }
        let mut voxels = Vec::with_capacity(raw.len() / 2);
        for chunk in raw.as_chunks::<2>().0 {
            voxels.push(u16::from_le_bytes(*chunk));
        }
        Ok((entry.dims, voxels))
    }

    /// Read and CRC32-verify a little-endian `f64` 3D volume, returning `(dims, voxels)`.
    pub fn read_f64_volume(
        &mut self,
        object_id: &str,
        level: u16,
        field: &str,
    ) -> Result<([u32; 3], Vec<f64>), PackfileError> {
        let entry = self
            .lookup(object_id, level, field)
            .cloned()
            .ok_or_else(|| PackfileError::NotFound {
                object_id: object_id.to_owned(),
                level,
                field: field.to_owned(),
            })?;
        if entry.dtype != PackDtype::F64Le {
            return Err(PackfileError::DtypeMismatch {
                expected: PackDtype::F64Le,
                found: entry.dtype,
            });
        }
        let raw = self.read_entry_bytes(&entry)?;
        if !raw.len().is_multiple_of(8) {
            return Err(PackfileError::DimensionMismatch(format!(
                "f64 payload byte length {} is not divisible by 8",
                raw.len()
            )));
        }
        let mut voxels = Vec::with_capacity(raw.len() / 8);
        for chunk in raw.as_chunks::<8>().0 {
            voxels.push(f64::from_le_bytes(*chunk));
        }
        Ok((entry.dims, voxels))
    }

    /// Read and CRC32-verify a little-endian `f32` 3D volume, returning `(dims, voxels)`.
    pub fn read_f32_volume(
        &mut self,
        object_id: &str,
        level: u16,
        field: &str,
    ) -> Result<([u32; 3], Vec<f32>), PackfileError> {
        let entry = self
            .lookup(object_id, level, field)
            .cloned()
            .ok_or_else(|| PackfileError::NotFound {
                object_id: object_id.to_owned(),
                level,
                field: field.to_owned(),
            })?;
        if entry.dtype != PackDtype::F32Le {
            return Err(PackfileError::DtypeMismatch {
                expected: PackDtype::F32Le,
                found: entry.dtype,
            });
        }
        let raw = self.read_entry_bytes(&entry)?;
        if !raw.len().is_multiple_of(4) {
            return Err(PackfileError::DimensionMismatch(format!(
                "f32 payload byte length {} is not divisible by 4",
                raw.len()
            )));
        }
        let count = raw.len() / 4;
        #[cfg(target_endian = "little")]
        let voxels = {
            let mut out = Vec::<f32>::with_capacity(count);
            if count > 0 {
                // SAFETY: `out` has capacity for `count` `f32` values, `raw.len() == count * 4`,
                // and any 4-byte pattern is a valid `f32` representation on LE targets.
                unsafe {
                    std::ptr::copy_nonoverlapping(
                        raw.as_ptr(),
                        out.as_mut_ptr().cast::<u8>(),
                        raw.len(),
                    );
                    out.set_len(count);
                }
            }
            out
        };
        #[cfg(not(target_endian = "little"))]
        let voxels = {
            let mut out = Vec::with_capacity(count);
            for chunk in raw.as_chunks::<4>().0 {
                out.push(f32::from_le_bytes(*chunk));
            }
            out
        };
        Ok((entry.dims, voxels))
    }

    /// Read and verify CRC32 integrity of every entry in the packfile.
    pub fn verify_all(&mut self) -> Result<PackfileVerifyReport, PackfileError> {
        let entries = self.entries.clone();
        let mut total_compressed_bytes = 0u64;
        let mut total_raw_bytes = 0u64;
        for entry in &entries {
            let _ = self.read_entry_bytes(entry)?;
            total_compressed_bytes = total_compressed_bytes.saturating_add(entry.compressed_len);
            total_raw_bytes = total_raw_bytes.saturating_add(entry.raw_len);
        }
        Ok(PackfileVerifyReport {
            entry_count: entries.len(),
            total_compressed_bytes,
            total_raw_bytes,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::Cursor;
    use std::time::Instant;

    #[test]
    fn test_crc32_ieee_known_vector() {
        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        assert_eq!(crc32_ieee(b""), 0x0000_0000);
    }

    #[test]
    fn test_round_trip_64_cubed_coarse_preview_u8_and_f32() {
        let n = (COARSE_PREVIEW_DIM as usize).pow(3);
        let u8_cube: Vec<u8> = (0..n).map(|i| ((i * 31 + 17) & 0xFF) as u8).collect();
        let f32_cube: Vec<f32> = (0..n)
            .map(|i| ((i % 1024) as f32) * 0.0125 - 6.4)
            .collect();

        let cursor = Cursor::new(Vec::<u8>::new());
        let mut writer = PackfileWriter::new(cursor).unwrap();
        // Insert out of sorted order to verify deterministic TOC sorting.
        writer
            .write_coarse_preview_f32("tng50_halo_001", "temperature", &f32_cube, CompressionCodec::Zlib)
            .unwrap();
        writer
            .write_coarse_preview_u8("tng50_halo_001", "density", &u8_cube, CompressionCodec::Zlib)
            .unwrap();
        writer
            .write_coarse_preview_u8("eagle_halo_000", "density", &u8_cube, CompressionCodec::None)
            .unwrap();

        let (cursor, header) = writer.finish().unwrap();
        assert_eq!(header.version, PACKFILE_VERSION);
        assert_eq!(header.entry_count, 3);

        let bytes = cursor.into_inner();
        assert_eq!(&bytes[0..8], &PACKFILE_MAGIC);

        let mut reader = PackfileReader::from_reader(Cursor::new(bytes)).unwrap();
        assert_eq!(reader.len(), 3);
        // TOC must be strictly sorted by (object_id, level, field).
        assert_eq!(reader.entries()[0].key.object_id, "eagle_halo_000");
        assert_eq!(reader.entries()[1].key.field, "density");
        assert_eq!(reader.entries()[2].key.field, "temperature");

        let (dims_u8, decoded_u8) = reader.read_u8_volume("tng50_halo_001", 0, "density").unwrap();
        assert_eq!(dims_u8, [64, 64, 64]);
        assert_eq!(decoded_u8, u8_cube);

        let (dims_f32, decoded_f32) = reader
            .read_f32_volume("tng50_halo_001", 0, "temperature")
            .unwrap();
        assert_eq!(dims_f32, [64, 64, 64]);
        assert_eq!(decoded_f32.len(), f32_cube.len());
        for (a, b) in decoded_f32.iter().zip(f32_cube.iter()) {
            assert_eq!(a.to_bits(), b.to_bits(), "bit-exact lossless f32 round-trip");
        }

        let report = reader.verify_all().unwrap();
        assert_eq!(report.entry_count, 3);
    }

    #[test]
    fn test_round_trip_256_cubed_brick_lossless() {
        let n = (BRICK_DIM as usize).pow(3); // 16,777,216 voxels (16 MiB u8 brick)
        let mut brick = vec![0u8; n];
        // Realistic structured halo gradient + deterministic filaments (compresses fast & well).
        for z in 0..256usize {
            let base = z * 256 * 256;
            for y in 0..256usize {
                let row = base + y * 256;
                let val_base = ((z ^ y) & 0x7F) as u8;
                for x in 0..256usize {
                    brick[row + x] = val_base.wrapping_add((x >> 3) as u8);
                }
            }
        }

        let mut writer = PackfileWriter::new(Cursor::new(Vec::<u8>::new())).unwrap();
        let meta = writer
            .write_brick_u8("tng50_subhalo_96762", 3, "density", &brick, CompressionCodec::Zlib)
            .unwrap();
        assert_eq!(meta.dims, [256, 256, 256]);
        assert_eq!(meta.raw_len, n as u64);
        assert!(meta.compressed_len < meta.raw_len);

        let (cursor, _) = writer.finish().unwrap();
        let mut reader = PackfileReader::from_reader(Cursor::new(cursor.into_inner())).unwrap();
        let (dims, decoded) = reader
            .read_u8_volume("tng50_subhalo_96762", 3, "density")
            .unwrap();
        assert_eq!(dims, [256, 256, 256]);
        assert_eq!(decoded, brick);
    }

    #[test]
    fn test_microsecond_binary_search_toc_lookup() {
        let mut writer = PackfileWriter::new(Cursor::new(Vec::<u8>::new())).unwrap();
        let payload = [42u8; 16];
        let n_entries = 4_096usize;
        for i in 0..n_entries {
            let obj = format!("halo_{:05}", i / 8);
            let level = (i % 4) as u16;
            let field = if (i / 4).is_multiple_of(2) { "density" } else { "temperature" };
            writer
                .write_entry(PackKey::new(obj, level, field), &payload, CompressionCodec::None)
                .unwrap();
        }
        let (cursor, _) = writer.finish().unwrap();
        let reader = PackfileReader::from_reader(Cursor::new(cursor.into_inner())).unwrap();
        assert_eq!(reader.len(), n_entries);

        // Warm lookup and verify accuracy across hits & misses.
        assert!(reader.lookup("halo_00255", 2, "temperature").is_some());
        assert!(reader.lookup("halo_99999", 0, "density").is_none());

        let queries = 2_000usize;
        let t0 = Instant::now();
        let mut hits = 0usize;
        for q in 0..queries {
            let idx = (q * 131) % n_entries;
            let obj = format!("halo_{:05}", idx / 8);
            let level = (idx % 4) as u16;
            let field = if (idx / 4).is_multiple_of(2) { "density" } else { "temperature" };
            if reader.lookup(&obj, level, field).is_some() {
                hits += 1;
            }
        }
        let elapsed = t0.elapsed();
        assert_eq!(hits, queries);
        let avg_us = elapsed.as_secs_f64() * 1e6 / (queries as f64);
        assert!(
            avg_us < 50.0,
            "expected microsecond O(log N) lookup, got avg {avg_us:.2} us/query"
        );
    }

    #[test]
    fn test_crc32_payload_and_toc_corruption_detection() {
        let mut writer = PackfileWriter::new(Cursor::new(Vec::<u8>::new())).unwrap();
        let data = b"astrophysical-cgm-packfile-integrity-check";
        let entry = writer
            .write_entry(
                PackKey::new("halo_01", 1, "density"),
                data,
                CompressionCodec::None,
            )
            .unwrap();
        let (cursor, header) = writer.finish().unwrap();
        let original = cursor.into_inner();

        // 1. Flip a single bit in the payload -> PayloadCrcMismatch on read.
        let mut corrupted_payload = original.clone();
        corrupted_payload[entry.offset as usize + 5] ^= 0x01;
        let mut reader = PackfileReader::from_reader(Cursor::new(corrupted_payload)).unwrap();
        let err = reader.read_bytes("halo_01", 1, "density").unwrap_err();
        assert!(matches!(err, PackfileError::PayloadCrcMismatch { .. }));

        // 2. Flip a single bit in the TOC -> TocCrcMismatch on open.
        let mut corrupted_toc = original;
        corrupted_toc[header.toc_offset as usize + 2] ^= 0x80;
        let err = PackfileReader::from_reader(Cursor::new(corrupted_toc))
            .err()
            .expect("expected TOC CRC mismatch");
        assert!(matches!(err, PackfileError::TocCrcMismatch { .. }));
    }

    #[test]
    fn test_truncation_rejection() {
        let mut writer = PackfileWriter::new(Cursor::new(Vec::<u8>::new())).unwrap();
        writer
            .write_entry(
                PackKey::new("halo_01", 0, "density"),
                &[7u8; 128],
                CompressionCodec::Zlib,
            )
            .unwrap();
        let (cursor, _) = writer.finish().unwrap();
        let full = cursor.into_inner();

        // Shorter than header.
        let err = PackfileReader::from_reader(Cursor::new(full[..12].to_vec()))
            .err()
            .expect("expected truncation error");
        assert!(matches!(err, PackfileError::Truncated(_)));

        // Truncated inside TOC.
        let err = PackfileReader::from_reader(Cursor::new(full[..full.len() - 5].to_vec()))
            .err()
            .expect("expected TOC truncation error");
        assert!(matches!(err, PackfileError::Truncated(_)));

        // Extra trailing garbage after TOC -> InvalidTocBounds.
        let mut with_trailing = full;
        with_trailing.push(0xAA);
        let err = PackfileReader::from_reader(Cursor::new(with_trailing))
            .err()
            .expect("expected invalid TOC bounds");
        assert!(matches!(err, PackfileError::InvalidTocBounds(_)));
    }

    #[test]
    fn test_rejects_oversized_unsorted_and_overlapping_toc_entries() {
        // Helper to assemble a raw packfile with custom TOC entries (for adversarial testing).
        fn assemble_raw(payload: &[u8], entries: &[PackTocEntry]) -> Vec<u8> {
            let toc = serialize_toc(entries);
            let toc_offset = PACKFILE_HEADER_SIZE + payload.len() as u64;
            let header = PackfileHeader {
                version: PACKFILE_VERSION,
                flags: 0,
                entry_count: entries.len() as u32,
                toc_offset,
                toc_len: toc.len() as u64,
                toc_crc32: crc32_ieee(&toc),
            };
            let mut out = Vec::new();
            out.extend_from_slice(&encode_header(&header));
            out.extend_from_slice(payload);
            out.extend_from_slice(&toc);
            out
        }

        let payload = vec![1u8; 64];

        // 1. Overlapping payload ranges: [40..60] and [50..70].
        let overlapping = vec![
            PackTocEntry {
                key: PackKey::new("a", 0, "density"),
                codec: CompressionCodec::None,
                dtype: PackDtype::Bytes,
                dims: [20, 1, 1],
                offset: PACKFILE_HEADER_SIZE,
                compressed_len: 20,
                raw_len: 20,
                crc32: crc32_ieee(&payload[0..20]),
            },
            PackTocEntry {
                key: PackKey::new("b", 0, "density"),
                codec: CompressionCodec::None,
                dtype: PackDtype::Bytes,
                dims: [20, 1, 1],
                offset: PACKFILE_HEADER_SIZE + 10,
                compressed_len: 20,
                raw_len: 20,
                crc32: crc32_ieee(&payload[10..30]),
            },
        ];
        let bytes = assemble_raw(&payload, &overlapping);
        let err = PackfileReader::from_reader(Cursor::new(bytes))
            .err()
            .expect("expected overlapping entries error");
        assert!(matches!(err, PackfileError::OverlappingEntries { .. }));

        // 2. Unsorted TOC entries ("z" before "a").
        let unsorted = vec![
            PackTocEntry {
                key: PackKey::new("z", 0, "density"),
                codec: CompressionCodec::None,
                dtype: PackDtype::Bytes,
                dims: [16, 1, 1],
                offset: PACKFILE_HEADER_SIZE,
                compressed_len: 16,
                raw_len: 16,
                crc32: crc32_ieee(&payload[0..16]),
            },
            PackTocEntry {
                key: PackKey::new("a", 0, "density"),
                codec: CompressionCodec::None,
                dtype: PackDtype::Bytes,
                dims: [16, 1, 1],
                offset: PACKFILE_HEADER_SIZE + 16,
                compressed_len: 16,
                raw_len: 16,
                crc32: crc32_ieee(&payload[16..32]),
            },
        ];
        let bytes = assemble_raw(&payload, &unsorted);
        let err = PackfileReader::from_reader(Cursor::new(bytes))
            .err()
            .expect("expected unsorted TOC error");
        assert!(matches!(err, PackfileError::UnsortedToc { index: 1 }));

        // 3. Oversized entry exceeding configured PackfileLimits.
        let valid_single = vec![PackTocEntry {
            key: PackKey::new("a", 0, "density"),
            codec: CompressionCodec::None,
            dtype: PackDtype::Bytes,
            dims: [64, 1, 1],
            offset: PACKFILE_HEADER_SIZE,
            compressed_len: 64,
            raw_len: 64,
            crc32: crc32_ieee(&payload),
        }];
        let bytes = assemble_raw(&payload, &valid_single);
        let tight_limits = PackfileLimits {
            max_entry_raw_bytes: 32,
            ..PackfileLimits::default()
        };
        let err = PackfileReader::from_reader_with_limits(Cursor::new(bytes), tight_limits)
            .err()
            .expect("expected oversized entry error");
        assert!(matches!(err, PackfileError::OversizedEntry(_)));
    }

    #[test]
    fn test_rejects_duplicate_key_on_write_and_file_round_trip() {
        let dir = std::env::temp_dir().join(format!("cgs_packfile_test_{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("test_offline.cgspack");

        {
            let mut writer = PackfileWriter::create(&path).unwrap();
            writer
                .write_entry(
                    PackKey::new("halo_disk", 0, "density"),
                    b"first",
                    CompressionCodec::None,
                )
                .unwrap();
            let dup_err = writer
                .write_entry(
                    PackKey::new("halo_disk", 0, "density"),
                    b"second",
                    CompressionCodec::None,
                )
                .unwrap_err();
            assert!(matches!(dup_err, PackfileError::DuplicateKey { .. }));
            writer.finish().unwrap();
        }

        let mut reader = PackfileReader::open(&path).unwrap();
        let got = reader.read_bytes("halo_disk", 0, "density").unwrap();
        assert_eq!(got, b"first");

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_writer_enforces_compressed_limit_for_raw_entries_and_rejects_non_empty_sink() {
        // 1. Non-empty sink must be rejected so stale trailing bytes cannot corrupt the packfile.
        let non_empty = Cursor::new(vec![0xFFu8; 128]);
        let err = PackfileWriter::new(non_empty)
            .err()
            .expect("expected NonEmptySink error");
        assert!(matches!(err, PackfileError::NonEmptySink(128)));

        // 2. Uncompressed entry exceeding max_entry_compressed_bytes (< max_entry_raw_bytes)
        // must be rejected on write so the resulting packfile can always be reopened with the
        // same PackfileLimits.
        let limits = PackfileLimits {
            max_entry_raw_bytes: 128,
            max_entry_compressed_bytes: 32,
            ..PackfileLimits::default()
        };
        let mut writer = PackfileWriter::new(Cursor::new(Vec::<u8>::new()))
            .unwrap()
            .with_limits(limits);
        let err = writer
            .write_entry(
                PackKey::new("halo_limit", 0, "density"),
                &[1u8; 64],
                CompressionCodec::None,
            )
            .unwrap_err();
        assert!(matches!(err, PackfileError::OversizedEntry(_)));
    }

    #[test]
    fn test_decompression_bomb_and_forged_entry_rejection() {
        // Compress a 64 KiB zero buffer, then craft a TOC claiming raw_len = 64 bytes.
        let bomb_raw = vec![0u8; 64 * 1024];
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::best());
        encoder.write_all(&bomb_raw).unwrap();
        let compressed = encoder.finish().unwrap();

        let claimed_raw_len = 64u64;
        let entry = PackTocEntry {
            key: PackKey::new("bomb_halo", 0, "density"),
            codec: CompressionCodec::Zlib,
            dtype: PackDtype::Bytes,
            dims: [claimed_raw_len as u32, 1, 1],
            offset: PACKFILE_HEADER_SIZE,
            compressed_len: compressed.len() as u64,
            raw_len: claimed_raw_len,
            crc32: crc32_ieee(&bomb_raw[..claimed_raw_len as usize]),
        };
        let toc = serialize_toc(&[entry]);
        let toc_offset = PACKFILE_HEADER_SIZE + compressed.len() as u64;
        let header = PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 1,
            toc_offset,
            toc_len: toc.len() as u64,
            toc_crc32: crc32_ieee(&toc),
        };
        let mut pack = Vec::new();
        pack.extend_from_slice(&encode_header(&header));
        pack.extend_from_slice(&compressed);
        pack.extend_from_slice(&toc);

        let mut reader = PackfileReader::from_reader(Cursor::new(pack)).unwrap();
        let err = reader.read_bytes("bomb_halo", 0, "density").unwrap_err();
        assert!(matches!(
            err,
            PackfileError::DecompressedLengthMismatch {
                expected: 64,
                actual: 65,
            }
        ));

        // Forged PackTocEntry with huge compressed_len/raw_len must be rejected without panicking.
        let forged = PackTocEntry {
            key: PackKey::new("forged", 0, "density"),
            codec: CompressionCodec::None,
            dtype: PackDtype::Bytes,
            dims: [1, 1, 1],
            offset: PACKFILE_HEADER_SIZE,
            compressed_len: u64::MAX,
            raw_len: u64::MAX,
            crc32: 0,
        };
        let err = reader.read_entry_bytes(&forged).unwrap_err();
        assert!(matches!(err, PackfileError::OversizedEntry(_)));
    }

    #[test]
    fn inspect_header_with_limits_validates_bounds_and_streaming_zlib_roundtrips() {
        let mut buf = Cursor::new(Vec::new());
        let mut writer = PackfileWriter::new(&mut buf).unwrap();
        let payload: Vec<u8> = (0..16_384u32).map(|i| ((i * 31) & 0xff) as u8).collect();
        writer
            .write_u8_volume("halo_stream", 0, "density", [32, 32, 16], &payload, CompressionCodec::Zlib)
            .unwrap();
        writer.finish().unwrap();

        let bytes = buf.into_inner();
        let header =
            PackfileReader::inspect_header_with_limits(Cursor::new(&bytes), PackfileLimits::default())
                .expect("header-only inspection should succeed");
        assert_eq!(header.entry_count, 1);
        assert_eq!(header.version, PACKFILE_VERSION);

        let tight = PackfileLimits {
            max_entries: 0,
            ..PackfileLimits::default()
        };
        assert!(matches!(
            PackfileReader::inspect_header_with_limits(Cursor::new(&bytes), tight),
            Err(PackfileError::OversizedToc(_))
        ));

        let mut reader = PackfileReader::from_reader(Cursor::new(bytes)).unwrap();
        let decoded = reader.read_bytes("halo_stream", 0, "density").unwrap();
        assert_eq!(decoded, payload);
    }

    #[test]
    fn wave111d_packfile_golden_parity() {
        // 1. Slice-by-8 CRC32 bit-exact parity against bitwise IEEE 802.3 reference
        let ref_crc32 = |data: &[u8]| -> u32 {
            let mut crc = !0u32;
            for &b in data {
                crc ^= b as u32;
                for _ in 0..8 {
                    if (crc & 1) != 0 {
                        crc = (crc >> 1) ^ 0xEDB8_8320;
                    } else {
                        crc >>= 1;
                    }
                }
            }
            !crc
        };

        assert_eq!(crc32_ieee(b"123456789"), 0xCBF4_3926);
        for len in 0..=64usize {
            let buf: Vec<u8> = (0..len).map(|i| ((i * 73 + 19) & 0xFF) as u8).collect();
            assert_eq!(crc32_ieee(&buf), ref_crc32(&buf), "CRC32 mismatch at len={len}");
        }
        let big: Vec<u8> = (0..4099usize).map(|i| ((i * 131 + 7) & 0xFF) as u8).collect();
        let expected_big = ref_crc32(&big);
        assert_eq!(crc32_ieee(&big), expected_big);
        // Incremental split update parity
        let split = crc32_ieee_update(crc32_ieee_update(0, &big[..137]), &big[137..]);
        assert_eq!(split, expected_big);

        // 2. Zero-copy write_f32_volume + bulk read_f32_volume + exact TOC round-trip parity
        let dims = [8u32, 8, 8];
        let voxels: Vec<f32> = (0..512)
            .map(|i| ((i as f32) * 0.125).sin() * 1e3 - 250.0)
            .collect();
        let mut cursor = Cursor::new(Vec::new());
        let mut writer = PackfileWriter::new(&mut cursor).unwrap();
        writer
            .write_f32_volume("mw_halo", 2, "temperature_k", dims, &voxels, CompressionCodec::None)
            .unwrap();
        writer
            .write_f32_volume("mw_halo", 3, "density_nh", dims, &voxels, CompressionCodec::Zlib)
            .unwrap();
        writer.finish().unwrap();

        let bytes = cursor.into_inner();
        let mut reader = PackfileReader::from_reader(Cursor::new(bytes)).unwrap();
        let report = reader.verify_all().unwrap();
        assert_eq!(report.entry_count, 2);
        let (d1, out1) = reader.read_f32_volume("mw_halo", 2, "temperature_k").unwrap();
        let (d2, out2) = reader.read_f32_volume("mw_halo", 3, "density_nh").unwrap();
        assert_eq!(d1, dims);
        assert_eq!(d2, dims);
        for ((orig, a), b) in voxels.iter().zip(out1.iter()).zip(out2.iter()) {
            assert_eq!(orig.to_bits(), a.to_bits());
            assert_eq!(orig.to_bits(), b.to_bits());
        }
    }

    #[test]
    fn r8_packfile_rejects_zero_dims_and_nul_keys() {
        let mut cursor = Cursor::new(Vec::new());
        let mut writer = PackfileWriter::new(&mut cursor).unwrap();

        // Zero-dimension typed volumes must be rejected.
        let err_dims = writer
            .write_u8_volume("halo-0000", 0, "density", [0, 4, 4], &[], CompressionCodec::None)
            .unwrap_err();
        assert!(
            matches!(err_dims, PackfileError::DimensionMismatch(_)),
            "expected DimensionMismatch for dims=[0, 4, 4], got {err_dims:?}"
        );

        // NUL bytes in object_id or field must be rejected.
        let err_obj = writer
            .write_u8_volume(
                "halo\0bad",
                0,
                "density",
                [2, 2, 2],
                &[1u8; 8],
                CompressionCodec::None,
            )
            .unwrap_err();
        assert!(
            matches!(err_obj, PackfileError::InvalidKey(_)),
            "expected InvalidKey for NUL in object_id, got {err_obj:?}"
        );

        let err_field = writer
            .write_u8_volume(
                "halo-0000",
                0,
                "dens\0ity",
                [2, 2, 2],
                &[1u8; 8],
                CompressionCodec::None,
            )
            .unwrap_err();
        assert!(
            matches!(err_field, PackfileError::InvalidKey(_)),
            "expected InvalidKey for NUL in field, got {err_field:?}"
        );
    }

    #[test]
    fn r14_u16_and_f64_volume_roundtrip_and_trailing_zlib_bytes_rejected() {
        let dims = [3u32, 2, 4];
        let u16_voxels: Vec<u16> = (0..24u16).map(|i| i * 1024 + 7).collect();
        let f64_voxels: Vec<f64> = (0..24).map(|i| (i as f64) * 0.3125 - 4.5).collect();

        let mut writer = PackfileWriter::new(Cursor::new(Vec::new())).unwrap();
        writer
            .write_u16_volume("TNG50-1/099", 0, "u16_none", dims, &u16_voxels, CompressionCodec::None)
            .unwrap();
        writer
            .write_u16_volume("TNG50-1/099", 1, "u16_zlib", dims, &u16_voxels, CompressionCodec::Zlib)
            .unwrap();
        writer
            .write_f64_volume("TNG50-1/099", 0, "f64_none", dims, &f64_voxels, CompressionCodec::None)
            .unwrap();
        writer
            .write_f64_volume("TNG50-1/099", 1, "f64_zlib", dims, &f64_voxels, CompressionCodec::Zlib)
            .unwrap();
        let (cursor, _) = writer.finish().unwrap();

        let mut reader = PackfileReader::from_reader(Cursor::new(cursor.into_inner())).unwrap();
        assert_eq!(
            reader.read_u16_volume("TNG50-1/099", 0, "u16_none").unwrap(),
            (dims, u16_voxels.clone())
        );
        assert_eq!(
            reader.read_u16_volume("TNG50-1/099", 1, "u16_zlib").unwrap(),
            (dims, u16_voxels)
        );
        let (d_f64_none, out_f64_none) = reader
            .read_f64_volume("TNG50-1/099", 0, "f64_none")
            .unwrap();
        let (d_f64_zlib, out_f64_zlib) = reader
            .read_f64_volume("TNG50-1/099", 1, "f64_zlib")
            .unwrap();
        assert_eq!(d_f64_none, dims);
        assert_eq!(d_f64_zlib, dims);
        for ((orig, a), b) in f64_voxels
            .iter()
            .zip(out_f64_none.iter())
            .zip(out_f64_zlib.iter())
        {
            assert_eq!(orig.to_bits(), a.to_bits());
            assert_eq!(orig.to_bits(), b.to_bits());
        }

        // Trailing bytes after a valid zlib stream inside `compressed_len` must be rejected.
        let raw = vec![42u8; 64];
        let mut encoder = ZlibEncoder::new(Vec::new(), Compression::fast());
        encoder.write_all(&raw).unwrap();
        let mut comp_with_junk = encoder.finish().unwrap();
        comp_with_junk.extend_from_slice(b"JUNK");

        let entry = PackTocEntry {
            key: PackKey::new("trailing-obj", 0, "density"),
            codec: CompressionCodec::Zlib,
            dtype: PackDtype::U8,
            dims: [4, 4, 4],
            offset: PACKFILE_HEADER_SIZE,
            compressed_len: comp_with_junk.len() as u64,
            raw_len: raw.len() as u64,
            crc32: crc32_ieee(&raw),
        };
        let toc = serialize_toc(&[entry]);
        let toc_offset = PACKFILE_HEADER_SIZE + comp_with_junk.len() as u64;
        let header = PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 1,
            toc_offset,
            toc_len: toc.len() as u64,
            toc_crc32: crc32_ieee(&toc),
        };
        let mut bad_pack = Vec::new();
        bad_pack.extend_from_slice(&encode_header(&header));
        bad_pack.extend_from_slice(&comp_with_junk);
        bad_pack.extend_from_slice(&toc);

        let mut bad_reader = PackfileReader::from_reader(Cursor::new(bad_pack)).unwrap();
        let err = bad_reader.read_bytes("trailing-obj", 0, "density").unwrap_err();
        assert!(
            matches!(err, PackfileError::CorruptToc(ref msg) if msg.contains("trailing bytes")),
            "expected trailing bytes error, got {err:?}"
        );
    }

    #[test]
    fn r14_python_rust_cgspack1_cross_language_roundtrip() {
        let python = std::env::var("CGS_PYTHON").unwrap_or_else(|_| "python3".into());
        let repo_root = Path::new(env!("CARGO_MANIFEST_DIR")).join("../..");
        let scripts_dir = repo_root.join("scripts");

        // Check python3 + numpy availability (always installed in CI `rust` job).
        let probe = std::process::Command::new(&python)
            .args(["-c", "import numpy"])
            .output();
        if !matches!(probe, Ok(ref out) if out.status.success()) {
            eprintln!("skipping Python<->Rust CGSPACK1 parity test (needs {python} with numpy)");
            return;
        }

        let dir = std::env::temp_dir().join(format!(
            "cgs-packfile-py-rust-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let py_pack = dir.join("from_python.cgspack");
        let rust_pack = dir.join("from_rust.cgspack");

        // 1. Build a CGSPACK1 archive in Python (with sim/snap key, u8 + RGBA bytes), read in Rust.
        let py_build = r#"
import sys
import numpy as np
sys.path.insert(0, sys.argv[1])
import build_offline_preview_pack as pack

u8_cube = pack.generate_synthetic_halo_cube(dim=16, channels=1, seed=11)
rgba_cube = pack.generate_synthetic_halo_cube(dim=16, channels=4, seed=22)
items = [
    pack.VolumeItem(object_id="TNG50-1/099", cube=u8_cube, level=0, field="density"),
    pack.VolumeItem(object_id="FIRE-2/m12f", cube=rgba_cube, level=0, field="rgba"),
]
pack.build_pack(items, sys.argv[2], target_dim=16, codec="zlib")
"#;
        let out = std::process::Command::new(&python)
            .args(["-c", py_build])
            .arg(&scripts_dir)
            .arg(&py_pack)
            .output()
            .expect("run python build_pack");
        assert!(
            out.status.success(),
            "Python build_pack failed: {}",
            String::from_utf8_lossy(&out.stderr)
        );

        let mut reader = PackfileReader::open(&py_pack).expect("Rust PackfileReader must open Python pack");
        let report = reader.verify_all().expect("Rust verify_all must pass on Python pack");
        assert_eq!(report.entry_count, 2);
        let (dims_u8, rust_u8) = reader.read_u8_volume("TNG50-1/099", 0, "density").unwrap();
        assert_eq!(dims_u8, [16, 16, 16]);
        assert_eq!(rust_u8.len(), 16 * 16 * 16);
        let rgba_entry = reader.lookup("FIRE-2/m12f", 0, "rgba").unwrap().clone();
        assert_eq!(rgba_entry.dtype, PackDtype::Bytes);
        assert_eq!(rgba_entry.dims, [16, 16, 16]);
        let rust_rgba = reader.read_entry_bytes(&rgba_entry).unwrap();
        assert_eq!(rust_rgba.len(), 16 * 16 * 16 * 4);

        // 2. Build a CGSPACK1 archive in Rust (sim/snap keys, u8, bytes, u16, f64), verify in Python.
        {
            let mut w = PackfileWriter::create(&rust_pack).unwrap();
            let u8_voxels: Vec<u8> = (0..27).map(|i| (i * 9) as u8).collect();
            let u16_voxels: Vec<u16> = (0..12).map(|i| (i * 2048) as u16).collect();
            let f64_voxels: Vec<f64> = (0..12).map(|i| (i as f64) * 0.25 - 1.5).collect();
            w.write_u8_volume("TNG50-1/099", 0, "density", [3, 3, 3], &u8_voxels, CompressionCodec::Zlib)
                .unwrap();
            w.write_u16_volume("TNG50-1/099", 1, "temp_u16", [3, 2, 2], &u16_voxels, CompressionCodec::Zlib)
                .unwrap();
            w.write_f64_volume("TNG50-1/099", 2, "pot_f64", [2, 3, 2], &f64_voxels, CompressionCodec::None)
                .unwrap();
            w.finish().unwrap();
        }

        let py_verify = r#"
import sys
import numpy as np
sys.path.insert(0, sys.argv[1])
import build_offline_preview_pack as pack

rep = pack.verify_pack(sys.argv[2], lookup_iterations=10)
assert rep.valid is True
assert rep.entry_count == 3
with pack.PackReader(sys.argv[2]) as r:
    cube = r.read_cube("TNG50-1/099/L0/density")
    assert cube.shape == (3, 3, 3)
    assert int(cube.reshape(-1)[5]) == 45
    u16_arr = np.frombuffer(r.read_bytes("TNG50-1/099/L1/temp_u16"), dtype="<u2")
    assert list(u16_arr[:4]) == [0, 2048, 4096, 6144]
    f64_arr = np.frombuffer(r.read_bytes("TNG50-1/099/L2/pot_f64"), dtype="<f8")
    assert np.allclose(f64_arr[:4], [-1.5, -1.25, -1.0, -0.75])
"#;
        let out2 = std::process::Command::new(&python)
            .args(["-c", py_verify])
            .arg(&scripts_dir)
            .arg(&rust_pack)
            .output()
            .expect("run python verify_pack");
        assert!(
            out2.status.success(),
            "Python verify_pack failed on Rust pack: {}",
            String::from_utf8_lossy(&out2.stderr)
        );

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn r24_parse_toc_rejects_nul_keys_and_bytes_zero_dims_on_read() {
        fn build_raw_pack(entry: PackTocEntry, payload: &[u8]) -> Vec<u8> {
            let toc = serialize_toc(&[entry]);
            let toc_offset = PACKFILE_HEADER_SIZE + payload.len() as u64;
            let header = PackfileHeader {
                version: PACKFILE_VERSION,
                flags: 0,
                entry_count: 1,
                toc_offset,
                toc_len: toc.len() as u64,
                toc_crc32: crc32_ieee(&toc),
            };
            let mut out = Vec::new();
            out.extend_from_slice(&encode_header(&header));
            out.extend_from_slice(payload);
            out.extend_from_slice(&toc);
            out
        }

        // 1. NUL byte in object_id rejected on read
        let nul_obj_pack = build_raw_pack(
            PackTocEntry {
                key: PackKey::new("bad\0obj", 0, "density"),
                codec: CompressionCodec::None,
                dtype: PackDtype::U8,
                dims: [1, 1, 1],
                offset: PACKFILE_HEADER_SIZE,
                compressed_len: 1,
                raw_len: 1,
                crc32: crc32_ieee(&[7]),
            },
            &[7],
        );
        let err = PackfileReader::from_reader(Cursor::new(nul_obj_pack))
            .err()
            .expect("expected InvalidKey for NUL object_id on read");
        assert!(matches!(err, PackfileError::InvalidKey(_)), "got {err:?}");

        // 2. NUL byte in field rejected on read
        let nul_fld_pack = build_raw_pack(
            PackTocEntry {
                key: PackKey::new("halo-0", 0, "dens\0ity"),
                codec: CompressionCodec::None,
                dtype: PackDtype::U8,
                dims: [1, 1, 1],
                offset: PACKFILE_HEADER_SIZE,
                compressed_len: 1,
                raw_len: 1,
                crc32: crc32_ieee(&[7]),
            },
            &[7],
        );
        let err = PackfileReader::from_reader(Cursor::new(nul_fld_pack))
            .err()
            .expect("expected InvalidKey for NUL field on read");
        assert!(matches!(err, PackfileError::InvalidKey(_)), "got {err:?}");

        // 3. Zero dims on PackDtype::Bytes rejected on read and write
        let zero_bytes_pack = build_raw_pack(
            PackTocEntry {
                key: PackKey::new("halo-0", 0, "rgba"),
                codec: CompressionCodec::None,
                dtype: PackDtype::Bytes,
                dims: [0, 2, 2],
                offset: PACKFILE_HEADER_SIZE,
                compressed_len: 4,
                raw_len: 4,
                crc32: crc32_ieee(&[1, 2, 3, 4]),
            },
            &[1, 2, 3, 4],
        );
        let err = PackfileReader::from_reader(Cursor::new(zero_bytes_pack))
            .err()
            .expect("expected DimensionMismatch for Bytes zero dims on read");
        assert!(matches!(err, PackfileError::DimensionMismatch(_)), "got {err:?}");

        let mut writer = PackfileWriter::new(Cursor::new(Vec::new())).unwrap();
        let write_err = writer
            .write_typed_entry(
                PackKey::new("halo-0", 0, "rgba"),
                PackDtype::Bytes,
                [2, 0, 2],
                &[1, 2, 3, 4],
                CompressionCodec::None,
            )
            .unwrap_err();
        assert!(matches!(write_err, PackfileError::DimensionMismatch(_)), "got {write_err:?}");
    }

    #[test]
    fn r8_t10_header_validation_and_empty_packfile_roundtrip() {
        // 1. Empty valid packfile round-trip (entry_count=0, toc_len=0, toc_crc32=0).
        let writer = PackfileWriter::new(Cursor::new(Vec::new())).unwrap();
        let (cursor, hdr) = writer.finish().unwrap();
        assert_eq!(hdr.entry_count, 0);
        assert_eq!(hdr.toc_len, 0);
        assert_eq!(hdr.toc_offset, PACKFILE_HEADER_SIZE);
        let empty_bytes = cursor.into_inner();
        assert_eq!(empty_bytes.len() as u64, PACKFILE_HEADER_SIZE);
        let inspected =
            PackfileReader::inspect_header_with_limits(Cursor::new(&empty_bytes), PackfileLimits::default())
                .unwrap();
        assert_eq!(inspected, hdr);
        let reader = PackfileReader::from_reader(Cursor::new(&empty_bytes)).unwrap();
        assert!(reader.is_empty());

        // 2. Invalid magic, version, flags, and reserved field.
        let mut bad_magic = empty_bytes.clone();
        bad_magic[0] = b'X';
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&bad_magic)),
            Err(PackfileError::InvalidMagic)
        ));

        let mut bad_version = empty_bytes.clone();
        bad_version[8..10].copy_from_slice(&2u16.to_le_bytes());
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&bad_version)),
            Err(PackfileError::UnsupportedVersion(2))
        ));

        let mut bad_flags = empty_bytes.clone();
        bad_flags[10..12].copy_from_slice(&0x0001u16.to_le_bytes());
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&bad_flags)),
            Err(PackfileError::UnsupportedFlags(1))
        ));

        let mut bad_reserved = empty_bytes.clone();
        bad_reserved[36..40].copy_from_slice(&0xDEADBEEFu32.to_le_bytes());
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&bad_reserved)),
            Err(PackfileError::InvalidReservedField(0xDEADBEEF))
        ));

        // 3. Forged header bounds: toc_offset < header, u64 overflow, entry_count * 50 > toc_len,
        //    entry_count == 0 with non-zero toc_len, and trailing bytes in inspect_header_with_limits.
        let make_header_bytes = |h: PackfileHeader| encode_header(&h).to_vec();

        let toc_before_hdr = make_header_bytes(PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 0,
            toc_offset: PACKFILE_HEADER_SIZE - 1,
            toc_len: 0,
            toc_crc32: 0,
        });
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&toc_before_hdr)),
            Err(PackfileError::InvalidTocBounds(_))
        ));

        let toc_overflow = make_header_bytes(PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 1,
            toc_offset: u64::MAX - 10,
            toc_len: MIN_TOC_ENTRY_BYTES,
            toc_crc32: 0,
        });
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&toc_overflow)),
            Err(PackfileError::InvalidTocBounds(_))
        ));
        assert!(matches!(
            PackfileReader::inspect_header_with_limits(
                Cursor::new(&toc_overflow),
                PackfileLimits::default()
            ),
            Err(PackfileError::CorruptToc(_))
        ));

        // Claims 2 entries (>= 100 TOC bytes required) with toc_len = 0.
        let impossible_count = make_header_bytes(PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 2,
            toc_offset: PACKFILE_HEADER_SIZE,
            toc_len: 0,
            toc_crc32: 0,
        });
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&impossible_count)),
            Err(PackfileError::CorruptToc(_))
        ));
        assert!(matches!(
            PackfileReader::inspect_header_with_limits(
                Cursor::new(&impossible_count),
                PackfileLimits::default()
            ),
            Err(PackfileError::CorruptToc(_))
        ));

        // Zero entries with non-zero toc_len.
        let mut zero_entries_nonzero_toc = make_header_bytes(PackfileHeader {
            version: PACKFILE_VERSION,
            flags: 0,
            entry_count: 0,
            toc_offset: PACKFILE_HEADER_SIZE,
            toc_len: 4,
            toc_crc32: crc32_ieee(&[1, 2, 3, 4]),
        });
        zero_entries_nonzero_toc.extend_from_slice(&[1, 2, 3, 4]);
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(&zero_entries_nonzero_toc)),
            Err(PackfileError::CorruptToc(_))
        ));
        assert!(matches!(
            PackfileReader::inspect_header_with_limits(
                Cursor::new(&zero_entries_nonzero_toc),
                PackfileLimits::default()
            ),
            Err(PackfileError::CorruptToc(_))
        ));

        // Trailing garbage rejected by inspect_header_with_limits (matches from_reader_with_limits).
        let mut with_trailing = empty_bytes;
        with_trailing.push(0x99);
        assert!(matches!(
            PackfileReader::inspect_header_with_limits(
                Cursor::new(&with_trailing),
                PackfileLimits::default()
            ),
            Err(PackfileError::InvalidTocBounds(_))
        ));
    }

    #[test]
    fn r8_t10_rejects_malformed_keys_duplicate_toc_and_bad_entry_metadata() {
        fn build_pack_from_toc(payload: &[u8], toc: &[u8], entry_count: u32) -> Vec<u8> {
            let toc_offset = PACKFILE_HEADER_SIZE + payload.len() as u64;
            let header = PackfileHeader {
                version: PACKFILE_VERSION,
                flags: 0,
                entry_count,
                toc_offset,
                toc_len: toc.len() as u64,
                toc_crc32: crc32_ieee(toc),
            };
            let mut out = Vec::with_capacity(encode_header(&header).len() + payload.len() + toc.len());
            out.extend_from_slice(&encode_header(&header));
            out.extend_from_slice(payload);
            out.extend_from_slice(toc);
            out
        }

        // 1. Writer rejects whitespace-only, control-char, empty, and >MAX_KEY_PART_BYTES names.
        let mut w = PackfileWriter::new(Cursor::new(Vec::new())).unwrap();
        let long_name = "a".repeat(MAX_KEY_PART_BYTES + 1);
        for (obj, fld) in [
            ("", "density"),
            ("halo", ""),
            ("   \t", "density"),
            ("halo", "  "),
            ("halo\n0", "density"),
            ("halo", "dens\rity"),
            ("halo\x7f", "density"),
            (long_name.as_str(), "density"),
            ("halo", long_name.as_str()),
        ] {
            let err = w
                .write_entry(PackKey::new(obj, 0, fld), b"ok", CompressionCodec::None)
                .unwrap_err();
            assert!(
                matches!(err, PackfileError::InvalidKey(_)),
                "expected InvalidKey for ({obj:?}, {fld:?}), got {err:?}"
            );
        }

        // 2. Writer validates typed volume dims/limits before allocation.
        let err_u16 = w
            .write_u16_volume("halo", 0, "temp", [2, 2, 2], &[1u16; 3], CompressionCodec::None)
            .unwrap_err();
        assert!(matches!(err_u16, PackfileError::DimensionMismatch(_)));
        let err_f64 = w
            .write_f64_volume("halo", 0, "pot", [2, 2, 2], &[1.0f64; 3], CompressionCodec::None)
            .unwrap_err();
        assert!(matches!(err_f64, PackfileError::DimensionMismatch(_)));
        let err_overflow_dims = w
            .write_typed_entry(
                PackKey::new("halo", 0, "huge"),
                PackDtype::F64Le,
                [u32::MAX, u32::MAX, u32::MAX],
                &[0u8; 8],
                CompressionCodec::None,
            )
            .unwrap_err();
        assert!(matches!(err_overflow_dims, PackfileError::DimensionMismatch(_)));

        // 3. Raw TOC rejects duplicate keys, control chars, non-UTF-8, unknown codec/dtype,
        //    zero-length zlib (even with raw_len=0), offset overlap with header, u64 offset overflow,
        //    and truncated/trailing TOC bytes.
        let payload = [1u8, 2, 3, 4];
        let valid_entry = PackTocEntry {
            key: PackKey::new("a", 0, "density"),
            codec: CompressionCodec::None,
            dtype: PackDtype::Bytes,
            dims: [4, 1, 1],
            offset: PACKFILE_HEADER_SIZE,
            compressed_len: 4,
            raw_len: 4,
            crc32: crc32_ieee(&payload),
        };

        // Duplicate key in TOC
        let dup_toc = serialize_toc(&[valid_entry.clone(), valid_entry.clone()]);
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &dup_toc, 2))),
            Err(PackfileError::DuplicateKey { .. })
        ));

        // Control char in TOC entry name
        let mut ctrl_entry = valid_entry.clone();
        ctrl_entry.key.object_id = "bad\nname".into();
        let ctrl_toc = serialize_toc(&[ctrl_entry]);
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &ctrl_toc, 1))),
            Err(PackfileError::InvalidKey(_))
        ));

        // Non-UTF-8 object_id in raw TOC
        let mut non_utf8_toc = serialize_toc(std::slice::from_ref(&valid_entry));
        non_utf8_toc[2] = 0xFF;
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &non_utf8_toc, 1))),
            Err(PackfileError::CorruptToc(_))
        ));

        // Unknown codec id (99) and dtype id (99)
        let mut bad_codec_toc = serialize_toc(std::slice::from_ref(&valid_entry));
        let codec_pos = 2 + 1 + 2 + 2 + "density".len();
        bad_codec_toc[codec_pos] = 99;
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &bad_codec_toc, 1))),
            Err(PackfileError::UnsupportedCodec(99))
        ));
        let mut bad_dtype_toc = serialize_toc(std::slice::from_ref(&valid_entry));
        bad_dtype_toc[codec_pos + 1] = 99;
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &bad_dtype_toc, 1))),
            Err(PackfileError::UnsupportedDtype(99))
        ));

        // Zlib entry with compressed_len == 0 and raw_len == 0
        let mut zero_zlib = valid_entry.clone();
        zero_zlib.codec = CompressionCodec::Zlib;
        zero_zlib.compressed_len = 0;
        zero_zlib.raw_len = 0;
        zero_zlib.crc32 = crc32_ieee(&[]);
        let zero_zlib_toc = serialize_toc(&[zero_zlib.clone()]);
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &zero_zlib_toc, 1))),
            Err(PackfileError::CorruptToc(_))
        ));

        // Entry offset inside header and offset + compressed_len overflow
        let mut in_hdr = valid_entry.clone();
        in_hdr.offset = 8;
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &serialize_toc(&[in_hdr.clone()]), 1))),
            Err(PackfileError::EntryOutOfBounds(_))
        ));

        let mut overflow_entry = valid_entry.clone();
        overflow_entry.offset = u64::MAX - 2;
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &serialize_toc(&[overflow_entry.clone()]), 1))),
            Err(PackfileError::EntryOutOfBounds(_))
        ));

        // Truncated TOC record and trailing unconsumed TOC bytes
        let mut trunc_toc = serialize_toc(std::slice::from_ref(&valid_entry));
        trunc_toc.push(0); // 51 bytes? No, make a real short entry with valid CRC.
        let short_toc = &trunc_toc[..trunc_toc.len() - 10];
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, short_toc, 1))),
            Err(PackfileError::CorruptToc(_))
        ));
        let mut trailing_toc = serialize_toc(std::slice::from_ref(&valid_entry));
        trailing_toc.push(0xAB);
        assert!(matches!(
            PackfileReader::from_reader(Cursor::new(build_pack_from_toc(&payload, &trailing_toc, 1))),
            Err(PackfileError::CorruptToc(_))
        ));

        // read_entry_bytes rejects forged zero-length zlib, header overlap, and overflow entries.
        let valid_pack = build_pack_from_toc(&payload, &serialize_toc(&[valid_entry]), 1);
        let mut reader = PackfileReader::from_reader(Cursor::new(valid_pack)).unwrap();
        assert!(matches!(
            reader.read_entry_bytes(&zero_zlib),
            Err(PackfileError::CorruptToc(_))
        ));
        assert!(matches!(
            reader.read_entry_bytes(&in_hdr),
            Err(PackfileError::EntryOutOfBounds(_))
        ));
        assert!(matches!(
            reader.read_entry_bytes(&overflow_entry),
            Err(PackfileError::EntryOutOfBounds(_))
        ));
    }
}
