//! Pure-Rust Zero-Dependency Columnar Binary / Apache Arrow IPC Stream Catalog Interop (Wave 58C).
//!
//! Provides a compact, self-describing, 8-byte-aligned columnar binary stream format
//! (`CGSARROW` + standard Arrow IPC `0xFFFF_FFFF` continuation framing and `0x0000_0000` EOS
//! sentinel) with zero external crate dependencies.
//!
//! Supported column data types:
//! - `Float64` (little-endian IEEE 754 `f64`)
//! - `Float32` (little-endian IEEE 754 `f32`)
//! - `Int64` (little-endian two's-complement `i64`)
//! - `Utf8` (Arrow-style `u32` byte offsets array `[n + 1]` followed by contiguous UTF-8 bytes)
//!
//! Designed for lossless round-trip exchange of astrophysical gas/star/halo catalogs
//! (`x, y, z, vx, vy, vz, density, temperature, metallicity, smoothing_length, mass`, plus
//! arbitrary simulation metadata headers such as `simulation_code`, `redshift`, and `units`).

use crate::snapshot::GasSnapshot;
use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
use std::io::Cursor;
use std::time::Instant;
use thiserror::Error;

/// 8-byte file/stream signature identifying a HaloSight Arrow-framed columnar stream.
pub const CGS_ARROW_MAGIC: &[u8; 8] = b"CGSARROW";
/// Current wire format version.
pub const CGS_ARROW_VERSION: u16 = 1;
/// Standard Apache Arrow IPC streaming continuation marker (`-1i32` / `0xFFFF_FFFF`).
pub const ARROW_IPC_CONTINUATION: u32 = 0xFFFF_FFFF;
/// Message type tag: Schema definition.
const MSG_TYPE_SCHEMA: u8 = 1;
/// Message type tag: Columnar RecordBatch.
const MSG_TYPE_RECORD_BATCH: u8 = 2;
/// Hard safety cap on column count per schema to prevent malformed-input OOM.
const MAX_COLUMNS: usize = 4_096;
/// Hard safety cap on rows per batch to prevent malformed-input OOM.
const MAX_ROWS_PER_BATCH: usize = 50_000_000;
/// Hard safety cap on record batches per stream to prevent malformed-input OOM.
const MAX_BATCHES_PER_STREAM: usize = 65_536;
/// Hard safety cap on cumulative rows across all batches in a stream.
const MAX_TOTAL_ROWS: usize = 50_000_000;
/// Hard safety cap on field names, unit strings, and metadata keys (bytes).
const MAX_NAME_BYTES: usize = 4_096;
/// Hard safety cap on a single schema metadata value (bytes).
const MAX_METADATA_VALUE_BYTES: usize = 1_048_576;
/// Minimum serialized byte size of one schema field entry (name_len + >=1 byte name + tag + nullable + unit_len).
const MIN_SCHEMA_FIELD_BYTES: usize = 11;
/// Hard cap on upfront `Vec` pre-allocation from untrusted iterator `size_hint()`.
const MAX_INITIAL_UTF8_OFFSET_RESERVE: usize = 1_048_576;
/// Hard cap on upfront `Vec` pre-allocation for UTF-8 byte buffer from `size_hint()`.
const MAX_INITIAL_UTF8_DATA_RESERVE: usize = 8 * 1024 * 1024;

/// Errors returned during columnar IPC encoding, decoding, or inspection.
#[derive(Debug, Error)]
pub enum ColumnarIpcError {
    #[error("I/O error while reading/writing columnar stream: {0}")]
    Io(#[from] std::io::Error),
    #[error("invalid columnar magic header (expected CGSARROW)")]
    InvalidMagic,
    #[error("unsupported columnar IPC version: {0}")]
    UnsupportedVersion(u16),
    #[error("truncated columnar IPC payload: {0}")]
    Truncated(String),
    #[error("corrupt columnar IPC framing: {0}")]
    CorruptFraming(String),
    #[error("schema/batch mismatch: {0}")]
    SchemaMismatch(String),
    #[error("invalid UTF-8 string in columnar payload: {0}")]
    InvalidUtf8(String),
}

/// Supported columnar primitive & variable-width data types.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ColumnarDtype {
    Float64,
    Float32,
    Int64,
    Utf8,
}

impl ColumnarDtype {
    #[inline]
    pub fn type_tag(self) -> u8 {
        match self {
            Self::Float64 => 1,
            Self::Float32 => 2,
            Self::Int64 => 3,
            Self::Utf8 => 4,
        }
    }

    #[inline]
    pub fn from_tag(tag: u8) -> Result<Self, ColumnarIpcError> {
        match tag {
            1 => Ok(Self::Float64),
            2 => Ok(Self::Float32),
            3 => Ok(Self::Int64),
            4 => Ok(Self::Utf8),
            other => Err(ColumnarIpcError::CorruptFraming(format!(
                "unknown column dtype tag {other}"
            ))),
        }
    }

    #[inline]
    pub fn arrow_type_name(self) -> &'static str {
        match self {
            Self::Float64 => "float64",
            Self::Float32 => "float32",
            Self::Int64 => "int64",
            Self::Utf8 => "utf8",
        }
    }
}

/// Metadata description of one column in a [`ColumnarSchema`].
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct ColumnarField {
    pub name: String,
    pub dtype: ColumnarDtype,
    #[serde(default)]
    pub unit: Option<String>,
    #[serde(default)]
    pub nullable: bool,
}

impl ColumnarField {
    pub fn new(name: impl Into<String>, dtype: ColumnarDtype, unit: Option<&str>) -> Self {
        Self {
            name: name.into(),
            dtype,
            unit: unit.map(String::from),
            nullable: false,
        }
    }
}

/// Schema header for a columnar IPC stream, including arbitrary astrophysical metadata.
#[derive(Debug, Clone, PartialEq, Eq, Default, Serialize, Deserialize)]
pub struct ColumnarSchema {
    pub fields: Vec<ColumnarField>,
    #[serde(default)]
    pub metadata: BTreeMap<String, String>,
}

/// Contiguous column array payload for one field within a [`ColumnarBatch`].
#[derive(Debug, Clone, PartialEq)]
pub enum ColumnarArray {
    Float64(Vec<f64>),
    Float32(Vec<f32>),
    Int64(Vec<i64>),
    /// Arrow-native contiguous UTF-8 buffer: `offsets` has length `num_rows + 1` (starting at 0),
    /// and row `i` is `&data[offsets[i] as usize..offsets[i + 1] as usize]`.
    Utf8 {
        offsets: Vec<u32>,
        data: Vec<u8>,
    },
}

impl ColumnarArray {
    /// Fallible constructor for an Arrow-native `Utf8` array from an iterator of string slices.
    /// Returns `Err(ColumnarIpcError::CorruptFraming)` instead of panicking if any string, row
    /// count, or the cumulative byte buffer exceeds bounds or memory allocation fails.
    pub fn try_utf8_from_iter<S: AsRef<str>>(
        iter: impl IntoIterator<Item = S>,
    ) -> Result<Self, ColumnarIpcError> {
        let iter = iter.into_iter();
        let (lower, _) = iter.size_hint();
        if lower > MAX_ROWS_PER_BATCH {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "utf8 row count {lower} exceeds limit {MAX_ROWS_PER_BATCH}"
            )));
        }
        let mut offsets = Vec::new();
        let initial_offsets = lower
            .saturating_add(1)
            .min(MAX_INITIAL_UTF8_OFFSET_RESERVE);
        offsets
            .try_reserve(initial_offsets)
            .map_err(|_| ColumnarIpcError::CorruptFraming("utf8 offsets allocation failed".into()))?;
        let mut data = Vec::new();
        let initial_data = lower
            .saturating_mul(8)
            .min(MAX_INITIAL_UTF8_DATA_RESERVE);
        data.try_reserve(initial_data)
            .map_err(|_| ColumnarIpcError::CorruptFraming("utf8 data allocation failed".into()))?;
        offsets.push(0u32);
        let mut acc = 0u32;
        let mut rows = 0usize;
        for s in iter {
            rows = rows.saturating_add(1);
            if rows > MAX_ROWS_PER_BATCH {
                return Err(ColumnarIpcError::CorruptFraming(format!(
                    "utf8 row count exceeds limit {MAX_ROWS_PER_BATCH}"
                )));
            }
            let bytes = s.as_ref().as_bytes();
            let len = u32::try_from(bytes.len()).map_err(|_| {
                ColumnarIpcError::CorruptFraming("utf8 string exceeds u32 length limit".into())
            })?;
            acc = acc.checked_add(len).ok_or_else(|| {
                ColumnarIpcError::CorruptFraming("utf8 column exceeds 4 GiB".into())
            })?;
            if data.capacity() - data.len() < bytes.len() {
                data.try_reserve(bytes.len()).map_err(|_| {
                    ColumnarIpcError::CorruptFraming("utf8 data allocation failed".into())
                })?;
            }
            if offsets.capacity() == offsets.len() {
                offsets.try_reserve(1).map_err(|_| {
                    ColumnarIpcError::CorruptFraming("utf8 offsets allocation failed".into())
                })?;
            }
            data.extend_from_slice(bytes);
            offsets.push(acc);
        }
        Ok(Self::Utf8 { offsets, data })
    }

    /// Construct an Arrow-native `Utf8` array from an iterator of string slices.
    /// Prefer [`Self::try_utf8_from_iter`] for untrusted or large inputs.
    pub fn utf8_from_iter<S: AsRef<str>>(iter: impl IntoIterator<Item = S>) -> Self {
        Self::try_utf8_from_iter(iter).expect("utf8 column exceeds 4 GiB")
    }

    /// Fallible constructor for an Arrow-native `Utf8` array repeating `val` `count` times without
    /// per-row heap allocations. Returns `Err(ColumnarIpcError::CorruptFraming)` instead of
    /// panicking if the string length, offset count, or total byte buffer exceeds bounds.
    pub fn try_utf8_repeated(val: &str, count: usize) -> Result<Self, ColumnarIpcError> {
        let bytes = val.as_bytes();
        let step = u32::try_from(bytes.len()).map_err(|_| {
            ColumnarIpcError::CorruptFraming("utf8 string exceeds u32 length limit".into())
        })?;
        let total_bytes = bytes.len().checked_mul(count).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("utf8 column exceeds addressable memory".into())
        })?;
        if u32::try_from(total_bytes).is_err() {
            return Err(ColumnarIpcError::CorruptFraming(
                "utf8 column exceeds 4 GiB".into(),
            ));
        }
        let offsets_len = count.checked_add(1).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("utf8 offsets count overflow".into())
        })?;
        if count > MAX_ROWS_PER_BATCH {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "utf8 row count {count} exceeds limit {MAX_ROWS_PER_BATCH}"
            )));
        }
        let mut offsets = Vec::new();
        offsets
            .try_reserve_exact(offsets_len)
            .map_err(|_| ColumnarIpcError::CorruptFraming("utf8 offsets allocation failed".into()))?;
        let mut acc = 0u32;
        offsets.push(0u32);
        for _ in 0..count {
            acc = acc.checked_add(step).ok_or_else(|| {
                ColumnarIpcError::CorruptFraming("utf8 column exceeds 4 GiB".into())
            })?;
            offsets.push(acc);
        }
        let mut data = Vec::new();
        data.try_reserve_exact(total_bytes)
            .map_err(|_| ColumnarIpcError::CorruptFraming("utf8 data allocation failed".into()))?;
        if !bytes.is_empty() && count > 0 {
            // Exponential doubling via `extend_from_within`: O(log count) bulk memcpys instead of O(count) tiny copies.
            data.extend_from_slice(bytes);
            while data.len() < total_bytes {
                let copy_len = data.len().min(total_bytes - data.len());
                data.extend_from_within(..copy_len);
            }
        }
        Ok(Self::Utf8 { offsets, data })
    }

    /// Construct an Arrow-native `Utf8` array repeating `val` `count` times without per-row heap allocations.
    /// Prefer [`Self::try_utf8_repeated`] for untrusted or large inputs.
    pub fn utf8_repeated(val: &str, count: usize) -> Self {
        Self::try_utf8_repeated(val, count).expect("utf8 column exceeds 4 GiB")
    }

    /// Borrow row `row_idx` as `&str` if this is a `Utf8` column.
    #[inline]
    pub fn utf8_get(&self, row_idx: usize) -> Option<&str> {
        match self {
            Self::Utf8 { offsets, data } => {
                let start = *offsets.get(row_idx)? as usize;
                let end = *offsets.get(row_idx.checked_add(1)?)? as usize;
                std::str::from_utf8(data.get(start..end)?).ok()
            }
            _ => None,
        }
    }

    #[inline]
    pub fn dtype(&self) -> ColumnarDtype {
        match self {
            Self::Float64(_) => ColumnarDtype::Float64,
            Self::Float32(_) => ColumnarDtype::Float32,
            Self::Int64(_) => ColumnarDtype::Int64,
            Self::Utf8 { .. } => ColumnarDtype::Utf8,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        match self {
            Self::Float64(v) => v.len(),
            Self::Float32(v) => v.len(),
            Self::Int64(v) => v.len(),
            Self::Utf8 { offsets, .. } => offsets.len().saturating_sub(1),
        }
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.len() == 0
    }

    /// Convert a single cell at `row_idx` to a JSON value (ensuring strictly finite numbers).
    pub fn value_to_json(&self, row_idx: usize) -> serde_json::Value {
        match self {
            Self::Float64(v) => {
                let x = v.get(row_idx).copied().unwrap_or(0.0);
                if x.is_finite() {
                    serde_json::json!(x)
                } else {
                    serde_json::Value::Null
                }
            }
            Self::Float32(v) => {
                let x = v.get(row_idx).copied().unwrap_or(0.0) as f64;
                if x.is_finite() {
                    serde_json::json!(x)
                } else {
                    serde_json::Value::Null
                }
            }
            Self::Int64(v) => serde_json::json!(v.get(row_idx).copied().unwrap_or(0)),
            Self::Utf8 { .. } => serde_json::json!(self.utf8_get(row_idx).unwrap_or_default()),
        }
    }

    /// Estimate the serialized ASCII CSV byte width of this array (excluding delimiters).
    fn estimated_csv_bytes(&self) -> usize {
        match self {
            Self::Float64(v) => {
                if v.is_empty() {
                    return 0;
                }
                let sample = v.len().min(256);
                let mut total = 0usize;
                for &x in &v[..sample] {
                    total = total.saturating_add(format!("{x:.6e}").len());
                }
                ((total as u128).saturating_mul(v.len() as u128) / sample as u128)
                    .min(usize::MAX as u128) as usize
            }
            Self::Float32(v) => {
                if v.is_empty() {
                    return 0;
                }
                let sample = v.len().min(256);
                let mut total = 0usize;
                for &x in &v[..sample] {
                    total = total.saturating_add(format!("{x:.5e}").len());
                }
                ((total as u128).saturating_mul(v.len() as u128) / sample as u128)
                    .min(usize::MAX as u128) as usize
            }
            Self::Int64(v) => {
                if v.is_empty() {
                    return 0;
                }
                let sample = v.len().min(256);
                let mut total = 0usize;
                for &x in &v[..sample] {
                    total = total.saturating_add(x.to_string().len());
                }
                ((total as u128).saturating_mul(v.len() as u128) / sample as u128)
                    .min(usize::MAX as u128) as usize
            }
            Self::Utf8 { offsets, data } => data
                .len()
                .saturating_add(offsets.len().saturating_sub(1).saturating_mul(2)),
        }
    }
}

/// One columnar record batch with equal-length arrays aligned to [`ColumnarSchema::fields`].
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnarBatch {
    pub num_rows: usize,
    pub columns: Vec<ColumnarArray>,
}

impl ColumnarBatch {
    pub fn new(columns: Vec<ColumnarArray>) -> Result<Self, ColumnarIpcError> {
        let num_rows = columns.first().map_or(0, ColumnarArray::len);
        for (i, col) in columns.iter().enumerate() {
            if col.len() != num_rows {
                return Err(ColumnarIpcError::SchemaMismatch(format!(
                    "column {i} has {} rows, expected {num_rows}",
                    col.len()
                )));
            }
        }
        Ok(Self { num_rows, columns })
    }
}

/// Flattened numeric columns, physical unit annotations, and Arrow dtype names extracted
/// from a [`ColumnarTable`].
#[derive(Debug, Clone, Default)]
pub struct NumericColumnarData {
    pub columns: BTreeMap<String, Vec<f64>>,
    pub units: BTreeMap<String, String>,
    pub dtypes: BTreeMap<String, String>,
}

/// Complete decoded columnar stream: schema + 0 or more record batches.
#[derive(Debug, Clone, PartialEq)]
pub struct ColumnarTable {
    pub schema: ColumnarSchema,
    pub batches: Vec<ColumnarBatch>,
}

impl ColumnarTable {
    pub fn total_rows(&self) -> usize {
        self.batches
            .iter()
            .try_fold(0usize, |acc, b| acc.checked_add(b.num_rows))
            .unwrap_or(usize::MAX)
    }

    pub fn num_cols(&self) -> usize {
        self.schema.fields.len()
    }

    /// Validate that every batch matches the schema column count and dtypes.
    pub fn validate(&self) -> Result<(), ColumnarIpcError> {
        let n_cols = self.schema.fields.len();
        if n_cols > MAX_COLUMNS {
            return Err(ColumnarIpcError::SchemaMismatch(format!(
                "column count {n_cols} exceeds maximum {MAX_COLUMNS}"
            )));
        }
        if self.schema.metadata.len() > MAX_COLUMNS {
            return Err(ColumnarIpcError::SchemaMismatch(format!(
                "schema metadata entry count {} exceeds maximum {MAX_COLUMNS}",
                self.schema.metadata.len()
            )));
        }
        for (k, v) in &self.schema.metadata {
            validate_identifier(k, "metadata key")?;
            if v.len() > MAX_METADATA_VALUE_BYTES {
                return Err(ColumnarIpcError::CorruptFraming(format!(
                    "metadata value for '{k}' length {} exceeds limit {MAX_METADATA_VALUE_BYTES}",
                    v.len()
                )));
            }
        }
        let mut seen_names = std::collections::BTreeSet::new();
        for field in &self.schema.fields {
            validate_identifier(&field.name, "field name")?;
            if let Some(u) = &field.unit {
                if u.len() > MAX_NAME_BYTES {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "unit for field '{}' length {} exceeds limit {MAX_NAME_BYTES}",
                        field.name,
                        u.len()
                    )));
                }
            }
            if !seen_names.insert(field.name.as_str()) {
                return Err(ColumnarIpcError::SchemaMismatch(format!(
                    "duplicate column field name '{}'",
                    field.name
                )));
            }
        }
        if self.batches.len() > MAX_BATCHES_PER_STREAM {
            return Err(ColumnarIpcError::SchemaMismatch(format!(
                "batch count {} exceeds maximum {MAX_BATCHES_PER_STREAM}",
                self.batches.len()
            )));
        }
        let mut cumulative_rows: usize = 0;
        for (b_idx, batch) in self.batches.iter().enumerate() {
            if batch.columns.len() != n_cols {
                return Err(ColumnarIpcError::SchemaMismatch(format!(
                    "batch {b_idx} has {} columns, schema defines {n_cols}",
                    batch.columns.len()
                )));
            }
            if batch.num_rows > MAX_ROWS_PER_BATCH {
                return Err(ColumnarIpcError::SchemaMismatch(format!(
                    "batch {b_idx} row count {} exceeds maximum {MAX_ROWS_PER_BATCH}",
                    batch.num_rows
                )));
            }
            cumulative_rows = cumulative_rows.checked_add(batch.num_rows).ok_or_else(|| {
                ColumnarIpcError::SchemaMismatch("cumulative row count overflow".into())
            })?;
            if cumulative_rows > MAX_TOTAL_ROWS {
                return Err(ColumnarIpcError::SchemaMismatch(format!(
                    "cumulative row count {cumulative_rows} exceeds maximum {MAX_TOTAL_ROWS}"
                )));
            }
            for (c_idx, (field, col)) in self.schema.fields.iter().zip(&batch.columns).enumerate() {
                if col.dtype() != field.dtype {
                    return Err(ColumnarIpcError::SchemaMismatch(format!(
                        "batch {b_idx} column {c_idx} ('{}') has dtype {:?}, schema expects {:?}",
                        field.name,
                        col.dtype(),
                        field.dtype
                    )));
                }
                if col.len() != batch.num_rows {
                    return Err(ColumnarIpcError::SchemaMismatch(format!(
                        "batch {b_idx} column {c_idx} ('{}') length {} != batch num_rows {}",
                        field.name,
                        col.len(),
                        batch.num_rows
                    )));
                }
                if let ColumnarArray::Utf8 { offsets, data } = col {
                    validate_utf8_array(&field.name, batch.num_rows, offsets, data)?;
                }
            }
        }
        Ok(())
    }

    /// Flatten all numeric columns (`Float64`, `Float32`, `Int64`) across batches into
    /// `f64` vectors suitable for [`crate::universal_import::ParsedRawDataset`].
    pub fn to_numeric_columns(&self) -> NumericColumnarData {
        let mut columns: BTreeMap<String, Vec<f64>> = BTreeMap::new();
        let mut units: BTreeMap<String, String> = BTreeMap::new();
        let mut dtypes: BTreeMap<String, String> = BTreeMap::new();

        for (c_idx, field) in self.schema.fields.iter().enumerate() {
            if field.dtype == ColumnarDtype::Utf8 {
                continue;
            }
            let col_total: usize = self
                .batches
                .iter()
                .filter_map(|b| b.columns.get(c_idx))
                .map(ColumnarArray::len)
                .fold(0usize, usize::saturating_add);
            let mut out = Vec::with_capacity(col_total);
            for batch in &self.batches {
                if let Some(arr) = batch.columns.get(c_idx) {
                    match arr {
                        ColumnarArray::Float64(v) => out.extend_from_slice(v),
                        ColumnarArray::Float32(v) => out.extend(v.iter().map(|&x| x as f64)),
                        ColumnarArray::Int64(v) => out.extend(v.iter().map(|&x| x as f64)),
                        ColumnarArray::Utf8 { .. } => {}
                    }
                }
            }
            columns.insert(field.name.clone(), out);
            if let Some(u) = &field.unit {
                units.insert(field.name.clone(), u.clone());
            }
            dtypes.insert(field.name.clone(), field.dtype.arrow_type_name().to_string());
        }
        NumericColumnarData {
            columns,
            units,
            dtypes,
        }
    }

    /// Estimate equivalent uncompressed CSV byte size for compression-ratio telemetry.
    pub fn estimated_csv_bytes(&self) -> usize {
        let header_bytes: usize = self
            .schema
            .fields
            .iter()
            .fold(0usize, |acc, f| {
                acc.saturating_add(f.name.len().saturating_add(1))
            })
            .saturating_add(1);
        let mut data_bytes = 0usize;
        let n_cols = self.schema.fields.len();
        for batch in &self.batches {
            for col in &batch.columns {
                data_bytes = data_bytes.saturating_add(col.estimated_csv_bytes());
            }
            // Commas + newline per row
            data_bytes = data_bytes.saturating_add(batch.num_rows.saturating_mul(n_cols.max(1)));
        }
        header_bytes.saturating_add(data_bytes)
    }
}

/// Structured summary returned by [`inspect_columnar_bytes`] and `POST /api/import/columnar/inspect`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColumnarInspectReport {
    pub format: String,
    pub wire_version: u16,
    pub schema: ColumnarSchema,
    pub row_count: usize,
    pub col_count: usize,
    pub batch_count: usize,
    pub binary_bytes: usize,
    pub estimated_csv_bytes: usize,
    pub compression_ratio_vs_csv: f64,
    pub sample_rows: Vec<BTreeMap<String, serde_json::Value>>,
    pub elapsed_ms: f64,
}

/// Fast magic-header check for auto-detection in `universal_import.rs`.
#[inline]
pub fn is_columnar_ipc_bytes(bytes: &[u8]) -> bool {
    bytes.len() >= 16 && &bytes[..8] == CGS_ARROW_MAGIC
}

#[inline]
fn pad8(len: usize) -> usize {
    (8 - (len & 7)) & 7
}

fn write_padded_bytes(out: &mut Vec<u8>, data: &[u8]) {
    out.extend_from_slice(data);
    let pad = pad8(data.len());
    if pad > 0 {
        out.resize(out.len() + pad, 0u8);
    }
}

fn write_len_str(out: &mut Vec<u8>, s: &str) -> Result<(), ColumnarIpcError> {
    let bytes = s.as_bytes();
    let len = u32::try_from(bytes.len()).map_err(|_| {
        ColumnarIpcError::CorruptFraming("string exceeds u32 length limit".into())
    })?;
    out.write_u32::<LittleEndian>(len)?;
    out.extend_from_slice(bytes);
    Ok(())
}

fn validate_identifier(name: &str, label: &str) -> Result<(), ColumnarIpcError> {
    if name.trim().is_empty() {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "{label} must not be empty or whitespace-only"
        )));
    }
    if name.len() > MAX_NAME_BYTES {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "{label} length {} exceeds limit {MAX_NAME_BYTES}",
            name.len()
        )));
    }
    if name.chars().any(char::is_control) {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "{label} must not contain control characters"
        )));
    }
    Ok(())
}

fn validate_utf8_array(
    field_name: &str,
    num_rows: usize,
    offsets: &[u32],
    data: &[u8],
) -> Result<(), ColumnarIpcError> {
    let total_utf8 = u32::try_from(data.len())
        .map_err(|_| ColumnarIpcError::CorruptFraming(format!("column '{field_name}' Utf8 exceeds 4 GiB")))?
        as usize;
    let expected_offsets = num_rows.checked_add(1).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming(format!("column '{field_name}' utf8 offsets count overflow"))
    })?;
    if offsets.len() != expected_offsets {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "column '{field_name}' utf8 offsets length {} != num_rows + 1 ({expected_offsets})",
            offsets.len()
        )));
    }
    let first = offsets.first().copied().unwrap_or(0) as usize;
    if first != 0 {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "column '{field_name}' utf8 offsets must start at 0, got {first}"
        )));
    }
    let last = offsets.last().copied().unwrap_or(0) as usize;
    if last != total_utf8 {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "column '{field_name}' final utf8 offset {last} != data length {total_utf8}"
        )));
    }
    let whole_valid_utf8 = std::str::from_utf8(data).is_ok();
    for w in offsets.windows(2) {
        let start = w[0] as usize;
        let end = w[1] as usize;
        if start > end || end > total_utf8 {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "column '{field_name}' invalid utf8 offset range [{start}..{end}] (len={total_utf8})"
            )));
        }
        if whole_valid_utf8 {
            if (start < total_utf8 && (data[start] & 0xC0) == 0x80)
                || (end < total_utf8 && (data[end] & 0xC0) == 0x80)
            {
                return Err(ColumnarIpcError::InvalidUtf8(format!(
                    "column '{field_name}': offset splits UTF-8 codepoint"
                )));
            }
        } else {
            std::str::from_utf8(&data[start..end]).map_err(|e| {
                ColumnarIpcError::InvalidUtf8(format!("column '{field_name}': {e}"))
            })?;
        }
    }
    Ok(())
}

fn read_len_str(
    cur: &mut Cursor<&[u8]>,
    label: &str,
    max_len: usize,
) -> Result<String, ColumnarIpcError> {
    let raw_len = cur.read_u32::<LittleEndian>().map_err(|_| {
        ColumnarIpcError::Truncated(format!("missing length prefix for {label}"))
    })?;
    let len = usize::try_from(raw_len).map_err(|_| {
        ColumnarIpcError::CorruptFraming(format!("{label} length exceeds platform usize"))
    })?;
    if len > max_len {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "{label} length {len} exceeds limit {max_len}"
        )));
    }
    let pos = cur.position() as usize;
    let slice = cur.get_ref();
    let end = pos.checked_add(len).ok_or_else(|| {
        ColumnarIpcError::Truncated(format!("{label} offset overflow"))
    })?;
    if end > slice.len() {
        return Err(ColumnarIpcError::Truncated(format!(
            "{label} requires {len} bytes, only {} remaining",
            slice.len().saturating_sub(pos)
        )));
    }
    let raw = &slice[pos..end];
    cur.set_position(end as u64);
    std::str::from_utf8(raw)
        .map(str::to_owned)
        .map_err(|e| ColumnarIpcError::InvalidUtf8(format!("{label}: {e}")))
}

fn write_ipc_frame(out: &mut Vec<u8>, msg_type: u8, payload: &[u8]) -> Result<(), ColumnarIpcError> {
    let body_len = u32::try_from(1 + payload.len()).map_err(|_| {
        ColumnarIpcError::CorruptFraming("IPC message payload exceeds 4 GiB".into())
    })?;
    out.write_u32::<LittleEndian>(ARROW_IPC_CONTINUATION)?;
    out.write_u32::<LittleEndian>(body_len)?;
    out.push(msg_type);
    out.extend_from_slice(payload);
    let pad = pad8(1 + payload.len());
    if pad > 0 {
        out.resize(out.len() + pad, 0u8);
    }
    Ok(())
}

fn write_le_slice_f64(out: &mut Vec<u8>, vals: &[f64]) {
    #[cfg(target_endian = "little")]
    if !vals.is_empty() {
        // SAFETY: `f64` has no padding and any initialized slice can be viewed as its raw LE bytes.
        let raw = unsafe {
            std::slice::from_raw_parts(vals.as_ptr().cast::<u8>(), std::mem::size_of_val(vals))
        };
        out.extend_from_slice(raw);
    }
    #[cfg(not(target_endian = "little"))]
    for &v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_le_slice_f32(out: &mut Vec<u8>, vals: &[f32]) {
    #[cfg(target_endian = "little")]
    if !vals.is_empty() {
        // SAFETY: `f32` has no padding and any initialized slice can be viewed as its raw LE bytes.
        let raw = unsafe {
            std::slice::from_raw_parts(vals.as_ptr().cast::<u8>(), std::mem::size_of_val(vals))
        };
        out.extend_from_slice(raw);
    }
    #[cfg(not(target_endian = "little"))]
    for &v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_le_slice_i64(out: &mut Vec<u8>, vals: &[i64]) {
    #[cfg(target_endian = "little")]
    if !vals.is_empty() {
        // SAFETY: `i64` has no padding and any initialized slice can be viewed as its raw LE bytes.
        let raw = unsafe {
            std::slice::from_raw_parts(vals.as_ptr().cast::<u8>(), std::mem::size_of_val(vals))
        };
        out.extend_from_slice(raw);
    }
    #[cfg(not(target_endian = "little"))]
    for &v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn write_le_slice_u32(out: &mut Vec<u8>, vals: &[u32]) {
    #[cfg(target_endian = "little")]
    if !vals.is_empty() {
        // SAFETY: `u32` has no padding and any initialized slice can be viewed as its raw LE bytes.
        let raw = unsafe {
            std::slice::from_raw_parts(vals.as_ptr().cast::<u8>(), std::mem::size_of_val(vals))
        };
        out.extend_from_slice(raw);
    }
    #[cfg(not(target_endian = "little"))]
    for &v in vals {
        out.extend_from_slice(&v.to_le_bytes());
    }
}

fn compute_batch_payload_len(batch: &ColumnarBatch) -> Result<usize, ColumnarIpcError> {
    let mut len = 16usize; // num_rows (8) + num_cols (4) + pad (4)
    for col in &batch.columns {
        let col_bytes = match col {
            ColumnarArray::Float64(vals) => 8usize
                .checked_add(vals.len().checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f64 column byte length overflow".into())
                })?)
                .ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("batch payload length overflow".into())
                })?,
            ColumnarArray::Float32(vals) => {
                let raw = vals.len().checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f32 column byte length overflow".into())
                })?;
                8usize
                    .checked_add(raw)
                    .and_then(|v| v.checked_add(pad8(raw)))
                    .ok_or_else(|| {
                        ColumnarIpcError::CorruptFraming("batch payload length overflow".into())
                    })?
            }
            ColumnarArray::Int64(vals) => 8usize
                .checked_add(vals.len().checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("i64 column byte length overflow".into())
                })?)
                .ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("batch payload length overflow".into())
                })?,
            ColumnarArray::Utf8 { offsets, data } => {
                let _ = u32::try_from(data.len()).map_err(|_| {
                    ColumnarIpcError::CorruptFraming("Utf8 column exceeds 4 GiB".into())
                })?;
                let expected_offsets = batch.num_rows.checked_add(1).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("Utf8 offsets count overflow".into())
                })?;
                if offsets.len() != expected_offsets {
                    return Err(ColumnarIpcError::SchemaMismatch(format!(
                        "Utf8 offsets length {} != num_rows + 1 ({expected_offsets})",
                        offsets.len()
                    )));
                }
                let off_bytes = offsets.len().checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("Utf8 offsets byte length overflow".into())
                })?;
                let off_padded = off_bytes.checked_add(pad8(off_bytes)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("Utf8 offsets padding overflow".into())
                })?;
                let data_padded = data.len().checked_add(pad8(data.len())).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("Utf8 data padding overflow".into())
                })?;
                8usize
                    .checked_add(off_padded)
                    .and_then(|v| v.checked_add(data_padded))
                    .ok_or_else(|| {
                        ColumnarIpcError::CorruptFraming("batch payload length overflow".into())
                    })?
            }
        };
        len = len.checked_add(col_bytes).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("batch payload length overflow".into())
        })?;
    }
    Ok(len)
}

/// Encode a [`ColumnarTable`] into an 8-byte-aligned Arrow-framed `CGSARROW` binary stream.
pub fn encode_columnar_stream(table: &ColumnarTable) -> Result<Vec<u8>, ColumnarIpcError> {
    table.validate()?;

    // 1. Serialize compact Schema payload first so we can compute exact total stream size.
    let mut schema_buf = Vec::with_capacity(256);
    let meta_count = u32::try_from(table.schema.metadata.len()).map_err(|_| {
        ColumnarIpcError::CorruptFraming("metadata count exceeds u32".into())
    })?;
    schema_buf.write_u32::<LittleEndian>(meta_count)?;
    for (k, v) in &table.schema.metadata {
        write_len_str(&mut schema_buf, k)?;
        write_len_str(&mut schema_buf, v)?;
    }
    let field_count = u32::try_from(table.schema.fields.len()).map_err(|_| {
        ColumnarIpcError::CorruptFraming("field count exceeds u32".into())
    })?;
    schema_buf.write_u32::<LittleEndian>(field_count)?;
    for field in &table.schema.fields {
        write_len_str(&mut schema_buf, &field.name)?;
        schema_buf.push(field.dtype.type_tag());
        schema_buf.push(u8::from(field.nullable));
        let unit_str = field.unit.as_deref().unwrap_or("");
        write_len_str(&mut schema_buf, unit_str)?;
    }

    let mut batch_payload_lens = Vec::with_capacity(table.batches.len());
    let schema_body_len = 1usize.checked_add(schema_buf.len()).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("schema frame length overflow".into())
    })?;
    let _ = u32::try_from(schema_body_len).map_err(|_| {
        ColumnarIpcError::CorruptFraming("IPC message payload exceeds 4 GiB".into())
    })?;
    let mut total_bytes = 16usize // stream header
        .checked_add(8) // schema frame header
        .and_then(|v| v.checked_add(schema_body_len))
        .and_then(|v| v.checked_add(pad8(schema_body_len)))
        .and_then(|v| v.checked_add(8)) // EOS sentinel
        .ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("encoded stream exceeds addressable memory".into())
        })?;
    for batch in &table.batches {
        let payload_len = compute_batch_payload_len(batch)?;
        let body_len = 1usize.checked_add(payload_len).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("IPC message payload exceeds 4 GiB".into())
        })?;
        let _ = u32::try_from(body_len).map_err(|_| {
            ColumnarIpcError::CorruptFraming("IPC message payload exceeds 4 GiB".into())
        })?;
        let frame_total = 8usize
            .checked_add(body_len)
            .and_then(|v| v.checked_add(pad8(body_len)))
            .ok_or_else(|| {
                ColumnarIpcError::CorruptFraming("IPC frame length overflow".into())
            })?;
        total_bytes = total_bytes.checked_add(frame_total).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("encoded stream exceeds addressable memory".into())
        })?;
        batch_payload_lens.push(payload_len);
    }

    // Single exact allocation for the entire stream — no intermediate `batch_buf` or `raw_bytes`.
    let mut out = Vec::new();
    out.try_reserve_exact(total_bytes).map_err(|_| {
        ColumnarIpcError::CorruptFraming("encoded stream allocation failed".into())
    })?;
    // 16-byte stream header: magic[8] + version[u16] + flags[u16] + reserved[u32]
    out.extend_from_slice(CGS_ARROW_MAGIC);
    out.write_u16::<LittleEndian>(CGS_ARROW_VERSION)?;
    out.write_u16::<LittleEndian>(0)?; // flags
    out.write_u32::<LittleEndian>(0)?; // reserved

    // 1. Schema IPC frame
    write_ipc_frame(&mut out, MSG_TYPE_SCHEMA, &schema_buf)?;

    // 2. RecordBatch IPC frames streamed directly into `out`
    for (batch, payload_len) in table.batches.iter().zip(batch_payload_lens) {
        let body_len = (1 + payload_len) as u32;
        out.write_u32::<LittleEndian>(ARROW_IPC_CONTINUATION)?;
        out.write_u32::<LittleEndian>(body_len)?;
        out.push(MSG_TYPE_RECORD_BATCH);

        out.write_u64::<LittleEndian>(batch.num_rows as u64)?;
        out.write_u32::<LittleEndian>(batch.columns.len() as u32)?;
        // Pad batch header to 8-byte boundary (12 + 4 = 16 bytes)
        out.write_u32::<LittleEndian>(0)?;

        for col in &batch.columns {
            match col {
                ColumnarArray::Float64(vals) => {
                    let byte_len = vals.len() * 8;
                    out.write_u64::<LittleEndian>(byte_len as u64)?;
                    write_le_slice_f64(&mut out, vals);
                }
                ColumnarArray::Float32(vals) => {
                    let byte_len = vals.len() * 4;
                    out.write_u64::<LittleEndian>(byte_len as u64)?;
                    write_le_slice_f32(&mut out, vals);
                    let pad = pad8(byte_len);
                    if pad > 0 {
                        out.resize(out.len() + pad, 0u8);
                    }
                }
                ColumnarArray::Int64(vals) => {
                    let byte_len = vals.len() * 8;
                    out.write_u64::<LittleEndian>(byte_len as u64)?;
                    write_le_slice_i64(&mut out, vals);
                }
                ColumnarArray::Utf8 { offsets, data } => {
                    // Arrow-style offsets buffer ([u32; n+1]) + contiguous UTF-8 data buffer
                    out.write_u64::<LittleEndian>(data.len() as u64)?;
                    write_le_slice_u32(&mut out, offsets);
                    let off_pad = pad8(offsets.len() * 4);
                    if off_pad > 0 {
                        out.resize(out.len() + off_pad, 0u8);
                    }
                    write_padded_bytes(&mut out, data);
                }
            }
        }
        let frame_pad = pad8(1 + payload_len);
        if frame_pad > 0 {
            out.resize(out.len() + frame_pad, 0u8);
        }
    }

    // 3. Standard Arrow IPC end-of-stream marker: continuation (0xFFFF_FFFF) + metadata_len (0)
    out.write_u32::<LittleEndian>(ARROW_IPC_CONTINUATION)?;
    out.write_u32::<LittleEndian>(0)?;

    Ok(out)
}

/// Decode a `CGSARROW` Arrow-framed binary columnar stream into a [`ColumnarTable`].
pub fn decode_columnar_stream(bytes: &[u8]) -> Result<ColumnarTable, ColumnarIpcError> {
    if bytes.len() < 16 {
        return Err(ColumnarIpcError::Truncated(
            "stream shorter than 16-byte CGSARROW header".into(),
        ));
    }
    if &bytes[..8] != CGS_ARROW_MAGIC {
        return Err(ColumnarIpcError::InvalidMagic);
    }

    let mut cur = Cursor::new(bytes);
    cur.set_position(8);
    let version = cur.read_u16::<LittleEndian>()?;
    if version != CGS_ARROW_VERSION {
        return Err(ColumnarIpcError::UnsupportedVersion(version));
    }
    let _flags = cur.read_u16::<LittleEndian>()?;
    let _reserved = cur.read_u32::<LittleEndian>()?;

    let mut schema: Option<ColumnarSchema> = None;
    let mut batches: Vec<ColumnarBatch> = Vec::new();
    let mut total_rows: usize = 0;
    let mut saw_eos = false;

    while (cur.position() as usize) < bytes.len() {
        let rem = bytes.len() - cur.position() as usize;
        if rem < 8 {
            return Err(ColumnarIpcError::Truncated(
                "truncated IPC frame header".into(),
            ));
        }
        let marker = cur.read_u32::<LittleEndian>()?;
        if marker != ARROW_IPC_CONTINUATION {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "expected Arrow IPC continuation 0xFFFFFFFF, got 0x{marker:08X}"
            )));
        }
        let body_len = cur.read_u32::<LittleEndian>()? as usize;
        if body_len == 0 {
            saw_eos = true;
            break;
        }
        let frame_start = cur.position() as usize;
        let padded_len = body_len.checked_add(pad8(body_len)).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("IPC frame length overflow".into())
        })?;
        let frame_end = frame_start.checked_add(padded_len).ok_or_else(|| {
            ColumnarIpcError::Truncated("IPC frame offset overflow".into())
        })?;
        if frame_end > bytes.len() {
            return Err(ColumnarIpcError::Truncated(format!(
                "IPC frame requires {padded_len} bytes, only {} remaining",
                bytes.len().saturating_sub(frame_start)
            )));
        }
        let msg_type = bytes[frame_start];
        let payload = &bytes[frame_start + 1..frame_start + body_len];
        cur.set_position(frame_end as u64);

        match msg_type {
            MSG_TYPE_SCHEMA => {
                if schema.is_some() {
                    return Err(ColumnarIpcError::CorruptFraming(
                        "duplicate Schema message in columnar IPC stream".into(),
                    ));
                }
                schema = Some(decode_schema_payload(payload)?);
            }
            MSG_TYPE_RECORD_BATCH => {
                if batches.len() >= MAX_BATCHES_PER_STREAM {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "record batch count exceeds maximum {MAX_BATCHES_PER_STREAM}"
                    )));
                }
                let s = schema.as_ref().ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(
                        "encountered RecordBatch before Schema message".into(),
                    )
                })?;
                let batch = decode_batch_payload(payload, s)?;
                total_rows = total_rows.checked_add(batch.num_rows).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("cumulative row count overflow".into())
                })?;
                if total_rows > MAX_TOTAL_ROWS {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "cumulative row count {total_rows} exceeds maximum {MAX_TOTAL_ROWS}"
                    )));
                }
                batches.push(batch);
            }
            other => {
                return Err(ColumnarIpcError::CorruptFraming(format!(
                    "unknown IPC message type {other}"
                )));
            }
        }
    }

    if !saw_eos {
        return Err(ColumnarIpcError::Truncated(
            "missing Arrow IPC end-of-stream sentinel".into(),
        ));
    }
    let schema = schema.ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("stream did not contain a Schema message".into())
    })?;

    Ok(ColumnarTable { schema, batches })
}

fn decode_schema_payload(payload: &[u8]) -> Result<ColumnarSchema, ColumnarIpcError> {
    let mut cur = Cursor::new(payload);
    let meta_count = cur
        .read_u32::<LittleEndian>()
        .map_err(|_| ColumnarIpcError::Truncated("missing schema metadata count".into()))?
        as usize;
    if meta_count > MAX_COLUMNS {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "excessive schema metadata entries: {meta_count}"
        )));
    }
    let mut metadata = BTreeMap::new();
    for _ in 0..meta_count {
        let k = read_len_str(&mut cur, "metadata key", MAX_NAME_BYTES)?;
        validate_identifier(&k, "metadata key")?;
        let v = read_len_str(&mut cur, "metadata value", MAX_METADATA_VALUE_BYTES)?;
        if metadata.insert(k, v).is_some() {
            return Err(ColumnarIpcError::CorruptFraming(
                "duplicate schema metadata key".into(),
            ));
        }
    }

    let field_count = cur
        .read_u32::<LittleEndian>()
        .map_err(|_| ColumnarIpcError::Truncated("missing schema field count".into()))?
        as usize;
    if field_count > MAX_COLUMNS {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "field count {field_count} exceeds limit {MAX_COLUMNS}"
        )));
    }
    let rem = payload.len().saturating_sub(cur.position() as usize);
    let mut fields = Vec::new();
    fields
        .try_reserve(field_count.min(rem / MIN_SCHEMA_FIELD_BYTES))
        .map_err(|_| ColumnarIpcError::CorruptFraming("schema fields allocation failed".into()))?;
    let mut seen_names = std::collections::BTreeSet::new();
    for _ in 0..field_count {
        let name = read_len_str(&mut cur, "field name", MAX_NAME_BYTES)?;
        validate_identifier(&name, "field name")?;
        if !seen_names.insert(name.clone()) {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "duplicate column field name '{name}'"
            )));
        }
        let tag = cur
            .read_u8()
            .map_err(|_| ColumnarIpcError::Truncated("missing field dtype tag".into()))?;
        let dtype = ColumnarDtype::from_tag(tag)?;
        let nullable = cur
            .read_u8()
            .map_err(|_| ColumnarIpcError::Truncated("missing field nullable flag".into()))?
            != 0;
        let unit_raw = read_len_str(&mut cur, "field unit", MAX_NAME_BYTES)?;
        let unit = if unit_raw.is_empty() {
            None
        } else {
            Some(unit_raw)
        };
        fields.push(ColumnarField {
            name,
            dtype,
            unit,
            nullable,
        });
    }
    if cur.position() as usize != payload.len() {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "schema payload has {} trailing bytes",
            payload.len().saturating_sub(cur.position() as usize)
        )));
    }

    Ok(ColumnarSchema { fields, metadata })
}

#[inline]
fn read_u64_le_slice(payload: &[u8], pos: &mut usize, label: &str) -> Result<u64, ColumnarIpcError> {
    let end = pos
        .checked_add(8)
        .ok_or_else(|| ColumnarIpcError::Truncated(format!("offset overflow for {label}")))?;
    let bytes: [u8; 8] = payload
        .get(*pos..end)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| ColumnarIpcError::Truncated(format!("missing {label}")))?;
    *pos = end;
    Ok(u64::from_le_bytes(bytes))
}

#[inline]
fn read_u32_le_slice(payload: &[u8], pos: &mut usize, label: &str) -> Result<u32, ColumnarIpcError> {
    let end = pos
        .checked_add(4)
        .ok_or_else(|| ColumnarIpcError::Truncated(format!("offset overflow for {label}")))?;
    let bytes: [u8; 4] = payload
        .get(*pos..end)
        .and_then(|s| s.try_into().ok())
        .ok_or_else(|| ColumnarIpcError::Truncated(format!("missing {label}")))?;
    *pos = end;
    Ok(u32::from_le_bytes(bytes))
}

fn bulk_decode_f64_le(raw: &[u8], count: usize) -> Result<Vec<f64>, ColumnarIpcError> {
    let byte_len = count.checked_mul(8).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("f64 decode byte length overflow".into())
    })?;
    if raw.len() < byte_len {
        return Err(ColumnarIpcError::Truncated("f64 decode slice too short".into()));
    }
    let mut vals = Vec::<f64>::new();
    vals.try_reserve_exact(count)
        .map_err(|_| ColumnarIpcError::CorruptFraming("f64 column allocation failed".into()))?;
    #[cfg(target_endian = "little")]
    if count > 0 {
        // SAFETY: `vals` has capacity for `count` `f64` values, `raw` has at least `count * 8`
        // readable bytes, byte pointers have alignment 1, and any 8-byte pattern is a valid `f64`
        // representation on LE targets.
        unsafe {
            std::ptr::copy_nonoverlapping(
                raw.as_ptr(),
                vals.as_mut_ptr().cast::<u8>(),
                byte_len,
            );
            vals.set_len(count);
        }
    }
    #[cfg(not(target_endian = "little"))]
    for c in raw[..byte_len].chunks_exact(8) {
        vals.push(f64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]));
    }
    Ok(vals)
}

fn bulk_decode_f32_le(raw: &[u8], count: usize) -> Result<Vec<f32>, ColumnarIpcError> {
    let byte_len = count.checked_mul(4).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("f32 decode byte length overflow".into())
    })?;
    if raw.len() < byte_len {
        return Err(ColumnarIpcError::Truncated("f32 decode slice too short".into()));
    }
    let mut vals = Vec::<f32>::new();
    vals.try_reserve_exact(count)
        .map_err(|_| ColumnarIpcError::CorruptFraming("f32 column allocation failed".into()))?;
    #[cfg(target_endian = "little")]
    if count > 0 {
        // SAFETY: `vals` has capacity for `count` `f32` values, `raw` has at least `count * 4`
        // readable bytes, byte pointers have alignment 1, and any 4-byte pattern is a valid `f32`
        // representation on LE targets.
        unsafe {
            std::ptr::copy_nonoverlapping(
                raw.as_ptr(),
                vals.as_mut_ptr().cast::<u8>(),
                byte_len,
            );
            vals.set_len(count);
        }
    }
    #[cfg(not(target_endian = "little"))]
    for c in raw[..byte_len].chunks_exact(4) {
        vals.push(f32::from_le_bytes([c[0], c[1], c[2], c[3]]));
    }
    Ok(vals)
}

fn bulk_decode_i64_le(raw: &[u8], count: usize) -> Result<Vec<i64>, ColumnarIpcError> {
    let byte_len = count.checked_mul(8).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("i64 decode byte length overflow".into())
    })?;
    if raw.len() < byte_len {
        return Err(ColumnarIpcError::Truncated("i64 decode slice too short".into()));
    }
    let mut vals = Vec::<i64>::new();
    vals.try_reserve_exact(count)
        .map_err(|_| ColumnarIpcError::CorruptFraming("i64 column allocation failed".into()))?;
    #[cfg(target_endian = "little")]
    if count > 0 {
        // SAFETY: `vals` has capacity for `count` `i64` values, `raw` has at least `count * 8`
        // readable bytes, byte pointers have alignment 1, and any 8-byte pattern is a valid `i64`
        // representation on LE targets.
        unsafe {
            std::ptr::copy_nonoverlapping(
                raw.as_ptr(),
                vals.as_mut_ptr().cast::<u8>(),
                byte_len,
            );
            vals.set_len(count);
        }
    }
    #[cfg(not(target_endian = "little"))]
    for c in raw[..byte_len].chunks_exact(8) {
        vals.push(i64::from_le_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]));
    }
    Ok(vals)
}

fn bulk_decode_u32_le(raw: &[u8], count: usize) -> Result<Vec<u32>, ColumnarIpcError> {
    let byte_len = count.checked_mul(4).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("u32 decode byte length overflow".into())
    })?;
    if raw.len() < byte_len {
        return Err(ColumnarIpcError::Truncated("u32 decode slice too short".into()));
    }
    let mut vals = Vec::<u32>::new();
    vals.try_reserve_exact(count)
        .map_err(|_| ColumnarIpcError::CorruptFraming("u32 column allocation failed".into()))?;
    #[cfg(target_endian = "little")]
    if count > 0 {
        // SAFETY: `vals` has capacity for `count` `u32` values, `raw` has at least `count * 4`
        // readable bytes, byte pointers have alignment 1, and any 4-byte pattern is a valid `u32`
        // representation on LE targets.
        unsafe {
            std::ptr::copy_nonoverlapping(
                raw.as_ptr(),
                vals.as_mut_ptr().cast::<u8>(),
                byte_len,
            );
            vals.set_len(count);
        }
    }
    #[cfg(not(target_endian = "little"))]
    for c in raw[..byte_len].chunks_exact(4) {
        vals.push(u32::from_le_bytes([c[0], c[1], c[2], c[3]]));
    }
    Ok(vals)
}

fn decode_batch_payload(
    payload: &[u8],
    schema: &ColumnarSchema,
) -> Result<ColumnarBatch, ColumnarIpcError> {
    if payload.len() < 16 {
        return Err(ColumnarIpcError::Truncated(
            "RecordBatch header shorter than 16 bytes".into(),
        ));
    }
    let mut pos = 0usize;
    let num_rows_u64 = read_u64_le_slice(payload, &mut pos, "RecordBatch num_rows")?;
    let num_rows = usize::try_from(num_rows_u64).map_err(|_| {
        ColumnarIpcError::CorruptFraming("RecordBatch row count exceeds platform usize".into())
    })?;
    let num_cols = read_u32_le_slice(payload, &mut pos, "RecordBatch num_cols")? as usize;
    let _pad = read_u32_le_slice(payload, &mut pos, "RecordBatch pad")?;

    if num_rows > MAX_ROWS_PER_BATCH {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "RecordBatch row count {num_rows} exceeds limit {MAX_ROWS_PER_BATCH}"
        )));
    }
    if num_cols != schema.fields.len() {
        return Err(ColumnarIpcError::SchemaMismatch(format!(
            "RecordBatch has {num_cols} columns, schema expects {}",
            schema.fields.len()
        )));
    }
    let min_col_header_bytes = num_cols.checked_mul(8).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("column header size overflow".into())
    })?;
    if payload.len().saturating_sub(pos) < min_col_header_bytes {
        return Err(ColumnarIpcError::Truncated(
            "RecordBatch payload too short for declared column headers".into(),
        ));
    }

    let mut columns = Vec::new();
    columns
        .try_reserve_exact(num_cols)
        .map_err(|_| ColumnarIpcError::CorruptFraming("batch columns allocation failed".into()))?;
    for field in &schema.fields {
        match field.dtype {
            ColumnarDtype::Float64 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "f64 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f64 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let end = pos.checked_add(byte_len).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' f64 buffer truncated", field.name))
                })?;
                if end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f64 buffer truncated",
                        field.name
                    )));
                }
                let vals = bulk_decode_f64_le(&payload[pos..end], num_rows)?;
                pos = end;
                columns.push(ColumnarArray::Float64(vals));
            }
            ColumnarDtype::Float32 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "f32 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f32 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let padded = byte_len.checked_add(pad8(byte_len)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 padded buffer length overflow",
                        field.name
                    ))
                })?;
                let end_padded = pos.checked_add(padded).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' f32 buffer truncated", field.name))
                })?;
                if end_padded > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f32 buffer truncated",
                        field.name
                    )));
                }
                let vals = bulk_decode_f32_le(&payload[pos..pos + byte_len], num_rows)?;
                pos = end_padded;
                columns.push(ColumnarArray::Float32(vals));
            }
            ColumnarDtype::Int64 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "i64 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' i64 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("i64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' i64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let end = pos.checked_add(byte_len).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' i64 buffer truncated", field.name))
                })?;
                if end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' i64 buffer truncated",
                        field.name
                    )));
                }
                let vals = bulk_decode_i64_le(&payload[pos..end], num_rows)?;
                pos = end;
                columns.push(ColumnarArray::Int64(vals));
            }
            ColumnarDtype::Utf8 => {
                let total_utf8_u64 = read_u64_le_slice(payload, &mut pos, "utf8 byte length")?;
                let total_utf8 = usize::try_from(total_utf8_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 byte length exceeds platform usize",
                        field.name
                    ))
                })?;
                if u32::try_from(total_utf8).is_err() {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 byte length exceeds 4 GiB",
                        field.name
                    )));
                }
                let n_offsets = num_rows.checked_add(1).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("utf8 offsets count overflow".into())
                })?;
                let off_bytes = n_offsets.checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("utf8 offsets byte length overflow".into())
                })?;
                let off_padded = off_bytes.checked_add(pad8(off_bytes)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 padded offsets length overflow",
                        field.name
                    ))
                })?;
                let off_end = pos.checked_add(off_padded).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 offsets end offset overflow",
                        field.name
                    ))
                })?;
                if off_end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 offsets truncated",
                        field.name
                    )));
                }
                let offsets = bulk_decode_u32_le(&payload[pos..pos + off_bytes], n_offsets)?;
                pos = off_end;

                let data_pos = pos;
                let data_padded = total_utf8.checked_add(pad8(total_utf8)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 padded data length overflow",
                        field.name
                    ))
                })?;
                let data_end_padded = data_pos.checked_add(data_padded).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 data buffer end offset overflow",
                        field.name
                    ))
                })?;
                if data_end_padded > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 data buffer truncated",
                        field.name
                    )));
                }
                let data_end = data_pos.checked_add(total_utf8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 slice end offset overflow",
                        field.name
                    ))
                })?;
                let data_slice = &payload[data_pos..data_end];
                pos = data_end_padded;

                validate_utf8_array(&field.name, num_rows, &offsets, data_slice)?;
                let mut data = Vec::new();
                data.try_reserve_exact(data_slice.len()).map_err(|_| {
                    ColumnarIpcError::CorruptFraming("utf8 data allocation failed".into())
                })?;
                data.extend_from_slice(data_slice);
                columns.push(ColumnarArray::Utf8 { offsets, data });
            }
        }
    }
    if pos != payload.len() {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "RecordBatch payload has {} trailing bytes",
            payload.len().saturating_sub(pos)
        )));
    }

    Ok(ColumnarBatch { num_rows, columns })
}

#[inline]
fn copy_f32_range_or_default(src: &[f32], start: usize, end: usize, default: f32) -> Vec<f32> {
    let n = end - start;
    if src.len() >= end {
        src[start..end].to_vec()
    } else if start >= src.len() {
        vec![default; n]
    } else {
        let mut out = Vec::with_capacity(n);
        out.extend_from_slice(&src[start..]);
        out.resize(n, default);
        out
    }
}

fn gather_strided_f32(
    src: &[f32],
    row_start: usize,
    row_end: usize,
    stride: usize,
    default: f32,
) -> Vec<f32> {
    let n = row_end.saturating_sub(row_start);
    if n == 0 {
        return Vec::new();
    }
    let last_idx = (row_end - 1).checked_mul(stride);
    let start_idx = row_start.checked_mul(stride);
    if let (Some(start), Some(last)) = (start_idx, last_idx) {
        if src.len() > last {
            let mut out = Vec::with_capacity(n);
            let mut idx = start;
            for _ in 0..n {
                out.push(src[idx]);
                idx = idx.saturating_add(stride);
            }
            return out;
        } else if src.len() <= start {
            return vec![default; n];
        }
    }
    let mut out = Vec::with_capacity(n);
    for r in row_start..row_end {
        let val = r
            .checked_mul(stride)
            .and_then(|idx| src.get(idx))
            .copied()
            .unwrap_or(default);
        out.push(val);
    }
    out
}

fn gather_strided_f32_to_f64(
    src: &[f32],
    row_start: usize,
    row_end: usize,
    stride: usize,
    default: f64,
) -> Vec<f64> {
    let n = row_end.saturating_sub(row_start);
    if n == 0 {
        return Vec::new();
    }
    let last_idx = (row_end - 1).checked_mul(stride);
    let start_idx = row_start.checked_mul(stride);
    if let (Some(start), Some(last)) = (start_idx, last_idx) {
        if src.len() > last {
            let mut out = Vec::with_capacity(n);
            let mut idx = start;
            for _ in 0..n {
                out.push(src[idx] as f64);
                idx = idx.saturating_add(stride);
            }
            return out;
        } else if src.len() <= start {
            return vec![default; n];
        }
    }
    let mut out = Vec::with_capacity(n);
    for r in row_start..row_end {
        let val = r
            .checked_mul(stride)
            .and_then(|idx| src.get(idx))
            .map(|&v| v as f64)
            .unwrap_or(default);
        out.push(val);
    }
    out
}

/// Build a [`ColumnarTable`] from an active [`GasSnapshot`], optionally chunked into multiple
/// Arrow IPC record batches and optionally including `PartType4` star rows.
pub fn columnar_from_gas_snapshot(
    snap: &GasSnapshot,
    max_rows: Option<usize>,
    batch_rows: Option<usize>,
    include_stars: bool,
) -> ColumnarTable {
    let total_gas = snap.len();
    let cap = max_rows.unwrap_or(total_gas).min(total_gas);
    let stride = if cap > 0 && cap < total_gas {
        (total_gas / cap).max(1)
    } else {
        1
    };

    let has_bfield = snap.has_bfield();
    let mut fields = vec![
        ColumnarField::new("cell_id", ColumnarDtype::Int64, Some("index")),
        ColumnarField::new("x", ColumnarDtype::Float32, Some("kpc")),
        ColumnarField::new("y", ColumnarDtype::Float32, Some("kpc")),
        ColumnarField::new("z", ColumnarDtype::Float32, Some("kpc")),
        ColumnarField::new("vx", ColumnarDtype::Float32, Some("km/s")),
        ColumnarField::new("vy", ColumnarDtype::Float32, Some("km/s")),
        ColumnarField::new("vz", ColumnarDtype::Float32, Some("km/s")),
        ColumnarField::new("density", ColumnarDtype::Float32, Some("cm^-3")),
        ColumnarField::new("temperature", ColumnarDtype::Float32, Some("K")),
        ColumnarField::new("metallicity", ColumnarDtype::Float32, Some("Z_sun")),
        ColumnarField::new("smoothing_length", ColumnarDtype::Float32, Some("kpc")),
        ColumnarField::new("mass", ColumnarDtype::Float64, Some("Msun")),
        ColumnarField::new("x_hi", ColumnarDtype::Float32, Some("fraction")),
    ];
    if has_bfield {
        fields.push(ColumnarField::new("bx", ColumnarDtype::Float32, Some("uG")));
        fields.push(ColumnarField::new("by", ColumnarDtype::Float32, Some("uG")));
        fields.push(ColumnarField::new("bz", ColumnarDtype::Float32, Some("uG")));
    }
    fields.push(ColumnarField::new("species", ColumnarDtype::Utf8, None));

    let mut metadata = BTreeMap::new();
    metadata.insert("dataset_name".into(), snap.meta.name.clone());
    metadata.insert("simulation_code".into(), format!("{:?}", snap.meta.format));
    metadata.insert("redshift".into(), format!("{:.6}", snap.meta.redshift));
    metadata.insert("box_size_kpc".into(), format!("{:.4}", snap.meta.box_size_kpc));
    metadata.insert("rvir_kpc".into(), format!("{:.4}", snap.meta.rvir_kpc));
    metadata.insert("units".into(), "kpc,km/s,cm^-3,K,Z_sun,Msun,uG".into());
    metadata.insert("producer".into(), "HaloSight CGSARROW v1".into());

    let num_gas_out = if cap == 0 || total_gas == 0 {
        0
    } else {
        ((total_gas - 1) / stride + 1).min(cap)
    };
    let chunk_size = batch_rows.unwrap_or(65_536).clamp(1, MAX_ROWS_PER_BATCH);

    let mut batches = Vec::with_capacity(num_gas_out.div_ceil(chunk_size) + usize::from(include_stars));
    let mut row_start = 0usize;
    while row_start < num_gas_out {
        let row_end = row_start.saturating_add(chunk_size).min(num_gas_out);
        let n = row_end - row_start;

        let cols = if stride == 1 {
            let cell_id: Vec<i64> = (row_start as i64..row_end as i64).collect();
            let x = copy_f32_range_or_default(&snap.x_kpc, row_start, row_end, 0.0);
            let y = copy_f32_range_or_default(&snap.y_kpc, row_start, row_end, 0.0);
            let z = copy_f32_range_or_default(&snap.z_kpc, row_start, row_end, 0.0);
            let vx = copy_f32_range_or_default(&snap.vx_kms, row_start, row_end, 0.0);
            let vy = copy_f32_range_or_default(&snap.vy_kms, row_start, row_end, 0.0);
            let vz = copy_f32_range_or_default(&snap.vz_kms, row_start, row_end, 0.0);
            let density = copy_f32_range_or_default(&snap.nh_cm3, row_start, row_end, 0.0);
            let temperature = copy_f32_range_or_default(&snap.temp_k, row_start, row_end, 0.0);
            let metallicity =
                copy_f32_range_or_default(&snap.metallicity_zsun, row_start, row_end, 0.3);
            let hsml = copy_f32_range_or_default(&snap.hsml_kpc, row_start, row_end, 1.0);
            let mass: Vec<f64> = if snap.mass_msun.len() >= row_end {
                snap.mass_msun[row_start..row_end]
                    .iter()
                    .map(|&m| m as f64)
                    .collect()
            } else {
                (row_start..row_end)
                    .map(|idx| snap.mass_msun.get(idx).copied().unwrap_or(1e5) as f64)
                    .collect()
            };
            let x_hi = copy_f32_range_or_default(&snap.x_hi, row_start, row_end, 0.0);
            let mut cols = vec![
                ColumnarArray::Int64(cell_id),
                ColumnarArray::Float32(x),
                ColumnarArray::Float32(y),
                ColumnarArray::Float32(z),
                ColumnarArray::Float32(vx),
                ColumnarArray::Float32(vy),
                ColumnarArray::Float32(vz),
                ColumnarArray::Float32(density),
                ColumnarArray::Float32(temperature),
                ColumnarArray::Float32(metallicity),
                ColumnarArray::Float32(hsml),
                ColumnarArray::Float64(mass),
                ColumnarArray::Float32(x_hi),
            ];
            if has_bfield {
                cols.push(ColumnarArray::Float32(copy_f32_range_or_default(
                    &snap.bx_ug,
                    row_start,
                    row_end,
                    0.0,
                )));
                cols.push(ColumnarArray::Float32(copy_f32_range_or_default(
                    &snap.by_ug,
                    row_start,
                    row_end,
                    0.0,
                )));
                cols.push(ColumnarArray::Float32(copy_f32_range_or_default(
                    &snap.bz_ug,
                    row_start,
                    row_end,
                    0.0,
                )));
            }
            cols.push(ColumnarArray::utf8_repeated("gas", n));
            cols
        } else {
            let cell_id: Vec<i64> = (row_start..row_end)
                .map(|r| r.saturating_mul(stride) as i64)
                .collect();
            let x = gather_strided_f32(&snap.x_kpc, row_start, row_end, stride, 0.0);
            let y = gather_strided_f32(&snap.y_kpc, row_start, row_end, stride, 0.0);
            let z = gather_strided_f32(&snap.z_kpc, row_start, row_end, stride, 0.0);
            let vx = gather_strided_f32(&snap.vx_kms, row_start, row_end, stride, 0.0);
            let vy = gather_strided_f32(&snap.vy_kms, row_start, row_end, stride, 0.0);
            let vz = gather_strided_f32(&snap.vz_kms, row_start, row_end, stride, 0.0);
            let density = gather_strided_f32(&snap.nh_cm3, row_start, row_end, stride, 0.0);
            let temperature = gather_strided_f32(&snap.temp_k, row_start, row_end, stride, 0.0);
            let metallicity =
                gather_strided_f32(&snap.metallicity_zsun, row_start, row_end, stride, 0.3);
            let hsml = gather_strided_f32(&snap.hsml_kpc, row_start, row_end, stride, 1.0);
            let mass = gather_strided_f32_to_f64(&snap.mass_msun, row_start, row_end, stride, 1e5);
            let x_hi = gather_strided_f32(&snap.x_hi, row_start, row_end, stride, 0.0);

            let mut cols = Vec::with_capacity(if has_bfield { 17 } else { 14 });
            cols.push(ColumnarArray::Int64(cell_id));
            cols.push(ColumnarArray::Float32(x));
            cols.push(ColumnarArray::Float32(y));
            cols.push(ColumnarArray::Float32(z));
            cols.push(ColumnarArray::Float32(vx));
            cols.push(ColumnarArray::Float32(vy));
            cols.push(ColumnarArray::Float32(vz));
            cols.push(ColumnarArray::Float32(density));
            cols.push(ColumnarArray::Float32(temperature));
            cols.push(ColumnarArray::Float32(metallicity));
            cols.push(ColumnarArray::Float32(hsml));
            cols.push(ColumnarArray::Float64(mass));
            cols.push(ColumnarArray::Float32(x_hi));
            if has_bfield {
                cols.push(ColumnarArray::Float32(gather_strided_f32(
                    &snap.bx_ug,
                    row_start,
                    row_end,
                    stride,
                    0.0,
                )));
                cols.push(ColumnarArray::Float32(gather_strided_f32(
                    &snap.by_ug,
                    row_start,
                    row_end,
                    stride,
                    0.0,
                )));
                cols.push(ColumnarArray::Float32(gather_strided_f32(
                    &snap.bz_ug,
                    row_start,
                    row_end,
                    stride,
                    0.0,
                )));
            }
            cols.push(ColumnarArray::utf8_repeated("gas", n));
            cols
        };

        batches.push(ColumnarBatch {
            num_rows: n,
            columns: cols,
        });
        row_start = row_end;
    }

    // Optional PartType4 star particles appended as a distinct RecordBatch
    if include_stars {
        if let Some(stars) = &snap.stars {
            let n_stars = stars.x_kpc.len().min(max_rows.unwrap_or(stars.x_kpc.len()));
            if n_stars > 0 {
                let cell_id: Vec<i64> = (0..n_stars).map(|i| (total_gas + i) as i64).collect();
                let x = copy_f32_range_or_default(&stars.x_kpc, 0, n_stars, 0.0);
                let y = copy_f32_range_or_default(&stars.y_kpc, 0, n_stars, 0.0);
                let z = copy_f32_range_or_default(&stars.z_kpc, 0, n_stars, 0.0);
                let vx = copy_f32_range_or_default(&stars.vx_kms, 0, n_stars, 0.0);
                let vy = copy_f32_range_or_default(&stars.vy_kms, 0, n_stars, 0.0);
                let vz = copy_f32_range_or_default(&stars.vz_kms, 0, n_stars, 0.0);
                let density = vec![0.0f32; n_stars];
                let temperature = vec![5_778.0f32; n_stars];
                let metallicity =
                    copy_f32_range_or_default(&stars.metallicity_zsun, 0, n_stars, 1.0);
                let hsml = vec![0.1f32; n_stars];
                let mass: Vec<f64> = if stars.mass_msun.len() >= n_stars {
                    stars.mass_msun[..n_stars].iter().map(|&m| m as f64).collect()
                } else {
                    (0..n_stars)
                        .map(|i| stars.mass_msun.get(i).copied().unwrap_or(1e4) as f64)
                        .collect()
                };
                let x_hi = vec![0.0f32; n_stars];

                let mut cols = vec![
                    ColumnarArray::Int64(cell_id),
                    ColumnarArray::Float32(x),
                    ColumnarArray::Float32(y),
                    ColumnarArray::Float32(z),
                    ColumnarArray::Float32(vx),
                    ColumnarArray::Float32(vy),
                    ColumnarArray::Float32(vz),
                    ColumnarArray::Float32(density),
                    ColumnarArray::Float32(temperature),
                    ColumnarArray::Float32(metallicity),
                    ColumnarArray::Float32(hsml),
                    ColumnarArray::Float64(mass),
                    ColumnarArray::Float32(x_hi),
                ];
                if has_bfield {
                    cols.push(ColumnarArray::Float32(vec![0.0; n_stars]));
                    cols.push(ColumnarArray::Float32(vec![0.0; n_stars]));
                    cols.push(ColumnarArray::Float32(vec![0.0; n_stars]));
                }
                cols.push(ColumnarArray::utf8_repeated("star", n_stars));
                batches.push(ColumnarBatch {
                    num_rows: n_stars,
                    columns: cols,
                });
            }
        }
    }

    ColumnarTable {
        schema: ColumnarSchema { fields, metadata },
        batches,
    }
}

/// Inspect a single RecordBatch payload without decoding full column arrays: validates framing,
/// accumulates CSV byte estimate from at most 256 sampled values per column, and extracts only
/// up to `rows_needed` preview rows into `sample_rows`.
fn inspect_batch_payload(
    payload: &[u8],
    schema: &ColumnarSchema,
    rows_needed: usize,
    sample_rows: &mut Vec<BTreeMap<String, serde_json::Value>>,
) -> Result<(usize, usize), ColumnarIpcError> {
    if payload.len() < 16 {
        return Err(ColumnarIpcError::Truncated(
            "RecordBatch header shorter than 16 bytes".into(),
        ));
    }
    let mut pos = 0usize;
    let num_rows_u64 = read_u64_le_slice(payload, &mut pos, "RecordBatch num_rows")?;
    let num_rows = usize::try_from(num_rows_u64).map_err(|_| {
        ColumnarIpcError::CorruptFraming("RecordBatch row count exceeds platform usize".into())
    })?;
    let num_cols = read_u32_le_slice(payload, &mut pos, "RecordBatch num_cols")? as usize;
    let _pad = read_u32_le_slice(payload, &mut pos, "RecordBatch pad")?;

    if num_rows > MAX_ROWS_PER_BATCH {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "RecordBatch row count {num_rows} exceeds limit {MAX_ROWS_PER_BATCH}"
        )));
    }
    if num_cols != schema.fields.len() {
        return Err(ColumnarIpcError::SchemaMismatch(format!(
            "RecordBatch has {num_cols} columns, schema expects {}",
            schema.fields.len()
        )));
    }
    let min_col_header_bytes = num_cols.checked_mul(8).ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("column header size overflow".into())
    })?;
    if payload.len().saturating_sub(pos) < min_col_header_bytes {
        return Err(ColumnarIpcError::Truncated(
            "RecordBatch payload too short for declared column headers".into(),
        ));
    }

    let take_rows = rows_needed.min(num_rows);
    let base_idx = sample_rows.len();
    for _ in 0..take_rows {
        sample_rows.push(BTreeMap::new());
    }

    let mut csv_bytes = num_rows.saturating_mul(schema.fields.len().max(1));
    let csv_sample = num_rows.min(256);

    for field in &schema.fields {
        match field.dtype {
            ColumnarDtype::Float64 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "f64 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f64 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let end = pos.checked_add(byte_len).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' f64 buffer truncated", field.name))
                })?;
                if end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f64 buffer truncated",
                        field.name
                    )));
                }
                let raw = &payload[pos..end];
                if csv_sample > 0 {
                    let mut total = 0usize;
                    for r in 0..csv_sample {
                        let b: [u8; 8] = raw[r * 8..r * 8 + 8].try_into().map_err(|_| {
                            ColumnarIpcError::Truncated(format!(
                                "column '{}' f64 buffer truncated",
                                field.name
                            ))
                        })?;
                        let x = f64::from_le_bytes(b);
                        total = total.saturating_add(format!("{x:.6e}").len());
                    }
                    let est = ((total as u128).saturating_mul(num_rows as u128)
                        / csv_sample as u128)
                        .min(usize::MAX as u128) as usize;
                    csv_bytes = csv_bytes.saturating_add(est);
                }
                for r in 0..take_rows {
                    let b: [u8; 8] = raw[r * 8..r * 8 + 8].try_into().map_err(|_| {
                        ColumnarIpcError::Truncated(format!(
                            "column '{}' f64 buffer truncated",
                            field.name
                        ))
                    })?;
                    let x = f64::from_le_bytes(b);
                    let jv = if x.is_finite() {
                        serde_json::json!(x)
                    } else {
                        serde_json::Value::Null
                    };
                    sample_rows[base_idx + r].insert(field.name.clone(), jv);
                }
                pos = end;
            }
            ColumnarDtype::Float32 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "f32 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f32 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let padded = byte_len.checked_add(pad8(byte_len)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 padded buffer length overflow",
                        field.name
                    ))
                })?;
                let end_padded = pos.checked_add(padded).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' f32 buffer truncated", field.name))
                })?;
                if end_padded > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f32 buffer truncated",
                        field.name
                    )));
                }
                let raw = &payload[pos..pos + byte_len];
                if csv_sample > 0 {
                    let mut total = 0usize;
                    for r in 0..csv_sample {
                        let b: [u8; 4] = raw[r * 4..r * 4 + 4].try_into().map_err(|_| {
                            ColumnarIpcError::Truncated(format!(
                                "column '{}' f32 buffer truncated",
                                field.name
                            ))
                        })?;
                        let x = f32::from_le_bytes(b);
                        total = total.saturating_add(format!("{x:.5e}").len());
                    }
                    let est = ((total as u128).saturating_mul(num_rows as u128)
                        / csv_sample as u128)
                        .min(usize::MAX as u128) as usize;
                    csv_bytes = csv_bytes.saturating_add(est);
                }
                for r in 0..take_rows {
                    let b: [u8; 4] = raw[r * 4..r * 4 + 4].try_into().map_err(|_| {
                        ColumnarIpcError::Truncated(format!(
                            "column '{}' f32 buffer truncated",
                            field.name
                        ))
                    })?;
                    let x = f32::from_le_bytes(b) as f64;
                    let jv = if x.is_finite() {
                        serde_json::json!(x)
                    } else {
                        serde_json::Value::Null
                    };
                    sample_rows[base_idx + r].insert(field.name.clone(), jv);
                }
                pos = end_padded;
            }
            ColumnarDtype::Int64 => {
                let byte_len_u64 = read_u64_le_slice(payload, &mut pos, "i64 buffer length")?;
                let byte_len = usize::try_from(byte_len_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' i64 buffer length exceeds platform usize",
                        field.name
                    ))
                })?;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("i64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' i64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let end = pos.checked_add(byte_len).ok_or_else(|| {
                    ColumnarIpcError::Truncated(format!("column '{}' i64 buffer truncated", field.name))
                })?;
                if end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' i64 buffer truncated",
                        field.name
                    )));
                }
                let raw = &payload[pos..end];
                if csv_sample > 0 {
                    let mut total = 0usize;
                    for r in 0..csv_sample {
                        let b: [u8; 8] = raw[r * 8..r * 8 + 8].try_into().map_err(|_| {
                            ColumnarIpcError::Truncated(format!(
                                "column '{}' i64 buffer truncated",
                                field.name
                            ))
                        })?;
                        let x = i64::from_le_bytes(b);
                        total = total.saturating_add(x.to_string().len());
                    }
                    let est = ((total as u128).saturating_mul(num_rows as u128)
                        / csv_sample as u128)
                        .min(usize::MAX as u128) as usize;
                    csv_bytes = csv_bytes.saturating_add(est);
                }
                for r in 0..take_rows {
                    let b: [u8; 8] = raw[r * 8..r * 8 + 8].try_into().map_err(|_| {
                        ColumnarIpcError::Truncated(format!(
                            "column '{}' i64 buffer truncated",
                            field.name
                        ))
                    })?;
                    let x = i64::from_le_bytes(b);
                    sample_rows[base_idx + r].insert(field.name.clone(), serde_json::json!(x));
                }
                pos = end;
            }
            ColumnarDtype::Utf8 => {
                let total_utf8_u64 = read_u64_le_slice(payload, &mut pos, "utf8 byte length")?;
                let total_utf8 = usize::try_from(total_utf8_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 byte length exceeds platform usize",
                        field.name
                    ))
                })?;
                if u32::try_from(total_utf8).is_err() {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 byte length exceeds 4 GiB",
                        field.name
                    )));
                }
                let n_offsets = num_rows.checked_add(1).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("utf8 offsets count overflow".into())
                })?;
                let off_bytes = n_offsets.checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("utf8 offsets byte length overflow".into())
                })?;
                let off_padded = off_bytes.checked_add(pad8(off_bytes)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 padded offsets length overflow",
                        field.name
                    ))
                })?;
                let off_end = pos.checked_add(off_padded).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 offsets end offset overflow",
                        field.name
                    ))
                })?;
                if off_end > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 offsets truncated",
                        field.name
                    )));
                }
                let off_raw = &payload[pos..pos + off_bytes];
                pos = off_end;

                let data_padded = total_utf8.checked_add(pad8(total_utf8)).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 padded data length overflow",
                        field.name
                    ))
                })?;
                let data_end_padded = pos.checked_add(data_padded).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 data buffer end offset overflow",
                        field.name
                    ))
                })?;
                if data_end_padded > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 data buffer truncated",
                        field.name
                    )));
                }
                let data_slice = &payload[pos..pos + total_utf8];
                pos = data_end_padded;

                csv_bytes = csv_bytes
                    .saturating_add(total_utf8)
                    .saturating_add(num_rows.saturating_mul(2));
                let first_b: [u8; 4] = off_raw[0..4].try_into().map_err(|_| {
                    ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 offsets truncated",
                        field.name
                    ))
                })?;
                let first_off = u32::from_le_bytes(first_b) as usize;
                if first_off != 0 {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 offsets must start at 0, got {first_off}",
                        field.name
                    )));
                }
                let last_pos = num_rows * 4;
                let last_b: [u8; 4] = off_raw[last_pos..last_pos + 4].try_into().map_err(|_| {
                    ColumnarIpcError::Truncated(format!(
                        "column '{}' utf8 offsets truncated",
                        field.name
                    ))
                })?;
                let last_off = u32::from_le_bytes(last_b) as usize;
                if last_off != total_utf8 {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' final utf8 offset {last_off} != data length {total_utf8}",
                        field.name
                    )));
                }
                // Validate every row's UTF-8 offset monotonicity, bounds, and UTF-8 validity
                // (matching `decode_batch_payload`) while only allocating JSON preview values
                // for the first `take_rows` rows.
                let whole_valid_utf8 = std::str::from_utf8(data_slice).is_ok();
                for r in 0..num_rows {
                    let s_b: [u8; 4] = off_raw[r * 4..r * 4 + 4].try_into().map_err(|_| {
                        ColumnarIpcError::Truncated(format!(
                            "column '{}' utf8 offsets truncated",
                            field.name
                        ))
                    })?;
                    let e_b: [u8; 4] = off_raw[(r + 1) * 4..(r + 1) * 4 + 4]
                        .try_into()
                        .map_err(|_| {
                            ColumnarIpcError::Truncated(format!(
                                "column '{}' utf8 offsets truncated",
                                field.name
                            ))
                        })?;
                    let start = u32::from_le_bytes(s_b) as usize;
                    let end = u32::from_le_bytes(e_b) as usize;
                    if start > end || end > total_utf8 {
                        return Err(ColumnarIpcError::CorruptFraming(format!(
                            "column '{}' invalid utf8 offset range [{start}..{end}] (len={total_utf8})",
                            field.name
                        )));
                    }
                    let validated_str = if whole_valid_utf8 {
                        if (start < total_utf8 && (data_slice[start] & 0xC0) == 0x80)
                            || (end < total_utf8 && (data_slice[end] & 0xC0) == 0x80)
                        {
                            return Err(ColumnarIpcError::InvalidUtf8(format!(
                                "column '{}': offset splits UTF-8 codepoint",
                                field.name
                            )));
                        }
                        if r < take_rows {
                            Some(std::str::from_utf8(&data_slice[start..end]).map_err(|e| {
                                ColumnarIpcError::InvalidUtf8(format!("column '{}': {e}", field.name))
                            })?)
                        } else {
                            None
                        }
                    } else {
                        let s = std::str::from_utf8(&data_slice[start..end]).map_err(|e| {
                            ColumnarIpcError::InvalidUtf8(format!("column '{}': {e}", field.name))
                        })?;
                        if r < take_rows { Some(s) } else { None }
                    };
                    if let Some(s) = validated_str {
                        sample_rows[base_idx + r].insert(field.name.clone(), serde_json::json!(s));
                    }
                }
            }
        }
    }
    if pos != payload.len() {
        return Err(ColumnarIpcError::CorruptFraming(format!(
            "RecordBatch payload has {} trailing bytes",
            payload.len().saturating_sub(pos)
        )));
    }

    Ok((num_rows, csv_bytes))
}

/// Inspect a binary columnar IPC stream without decoding full column buffers, returning schema,
/// row count, compression ratio vs. CSV, and up to `sample_limit` preview rows.
pub fn inspect_columnar_bytes(
    bytes: &[u8],
    sample_limit: usize,
) -> Result<ColumnarInspectReport, ColumnarIpcError> {
    let t0 = Instant::now();
    if bytes.len() < 16 {
        return Err(ColumnarIpcError::Truncated(
            "stream shorter than 16-byte CGSARROW header".into(),
        ));
    }
    if &bytes[..8] != CGS_ARROW_MAGIC {
        return Err(ColumnarIpcError::InvalidMagic);
    }
    let version = u16::from_le_bytes([bytes[8], bytes[9]]);
    if version != CGS_ARROW_VERSION {
        return Err(ColumnarIpcError::UnsupportedVersion(version));
    }

    let limit = sample_limit.clamp(1, 64);
    let mut schema: Option<ColumnarSchema> = None;
    let mut row_count = 0usize;
    let mut batch_count = 0usize;
    let mut data_csv_bytes = 0usize;
    let mut sample_rows = Vec::with_capacity(limit);
    let mut saw_eos = false;
    let mut pos = 16usize;

    while pos < bytes.len() {
        let rem = bytes.len() - pos;
        if rem < 8 {
            return Err(ColumnarIpcError::Truncated(
                "truncated IPC frame header".into(),
            ));
        }
        let marker = read_u32_le_slice(bytes, &mut pos, "IPC frame continuation marker")?;
        let body_len = read_u32_le_slice(bytes, &mut pos, "IPC frame body length")? as usize;
        if marker != ARROW_IPC_CONTINUATION {
            return Err(ColumnarIpcError::CorruptFraming(format!(
                "expected Arrow IPC continuation 0xFFFFFFFF, got 0x{marker:08X}"
            )));
        }
        if body_len == 0 {
            saw_eos = true;
            break;
        }
        let padded_len = body_len.checked_add(pad8(body_len)).ok_or_else(|| {
            ColumnarIpcError::CorruptFraming("IPC frame length overflow".into())
        })?;
        let frame_end = pos.checked_add(padded_len).ok_or_else(|| {
            ColumnarIpcError::Truncated("IPC frame offset overflow".into())
        })?;
        if frame_end > bytes.len() {
            return Err(ColumnarIpcError::Truncated(format!(
                "IPC frame requires {padded_len} bytes, only {} remaining",
                bytes.len().saturating_sub(pos)
            )));
        }
        let msg_type = bytes[pos];
        let payload = &bytes[pos + 1..pos + body_len];
        pos = frame_end;

        match msg_type {
            MSG_TYPE_SCHEMA => {
                if schema.is_some() {
                    return Err(ColumnarIpcError::CorruptFraming(
                        "duplicate Schema message in columnar IPC stream".into(),
                    ));
                }
                schema = Some(decode_schema_payload(payload)?);
            }
            MSG_TYPE_RECORD_BATCH => {
                if batch_count >= MAX_BATCHES_PER_STREAM {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "record batch count exceeds maximum {MAX_BATCHES_PER_STREAM}"
                    )));
                }
                let s = schema.as_ref().ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(
                        "encountered RecordBatch before Schema message".into(),
                    )
                })?;
                let rows_needed = limit.saturating_sub(sample_rows.len());
                let (b_rows, b_csv) =
                    inspect_batch_payload(payload, s, rows_needed, &mut sample_rows)?;
                row_count = row_count.checked_add(b_rows).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("cumulative row count overflow".into())
                })?;
                if row_count > MAX_TOTAL_ROWS {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "cumulative row count {row_count} exceeds maximum {MAX_TOTAL_ROWS}"
                    )));
                }
                batch_count += 1;
                data_csv_bytes = data_csv_bytes.saturating_add(b_csv);
            }
            other => {
                return Err(ColumnarIpcError::CorruptFraming(format!(
                    "unknown IPC message type {other}"
                )));
            }
        }
    }

    if !saw_eos {
        return Err(ColumnarIpcError::Truncated(
            "missing Arrow IPC end-of-stream sentinel".into(),
        ));
    }
    let schema = schema.ok_or_else(|| {
        ColumnarIpcError::CorruptFraming("stream did not contain a Schema message".into())
    })?;

    let col_count = schema.fields.len();
    let header_bytes: usize = schema
        .fields
        .iter()
        .fold(0usize, |acc, f| {
            acc.saturating_add(f.name.len().saturating_add(1))
        })
        .saturating_add(1);
    let estimated_csv_bytes = header_bytes.saturating_add(data_csv_bytes);
    let binary_bytes = bytes.len();
    let compression_ratio_vs_csv = if binary_bytes > 0 {
        let ratio = estimated_csv_bytes as f64 / binary_bytes as f64;
        if ratio.is_finite() { ratio } else { 0.0 }
    } else {
        1.0
    };

    Ok(ColumnarInspectReport {
        format: "cgs_arrow_ipc_v1".into(),
        wire_version: CGS_ARROW_VERSION,
        schema,
        row_count,
        col_count,
        batch_count,
        binary_bytes,
        estimated_csv_bytes,
        compression_ratio_vs_csv,
        sample_rows,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::universal_import::{
        convert_to_gas_snapshot, detect_dataset_format, parse_dataset_bytes, suggest_schema_mapping,
        DatasetFormat,
    };

    fn sample_schema_and_batch(n: usize) -> ColumnarTable {
        let mut metadata = BTreeMap::new();
        metadata.insert("simulation_code".into(), "AREPO-TNG50".into());
        metadata.insert("redshift".into(), "0.25".into());
        metadata.insert("units".into(), "kpc,km/s,cm^-3,K,Z_sun,Msun".into());

        let fields = vec![
            ColumnarField::new("id", ColumnarDtype::Int64, None),
            ColumnarField::new("x", ColumnarDtype::Float64, Some("kpc")),
            ColumnarField::new("y", ColumnarDtype::Float64, Some("kpc")),
            ColumnarField::new("z", ColumnarDtype::Float64, Some("kpc")),
            ColumnarField::new("density", ColumnarDtype::Float32, Some("cm^-3")),
            ColumnarField::new("temperature", ColumnarDtype::Float32, Some("K")),
            ColumnarField::new("phase", ColumnarDtype::Utf8, None),
        ];

        let ids: Vec<i64> = (0..n).map(|i| 1_000_000 + i as i64).collect();
        let x: Vec<f64> = (0..n).map(|i| -50.0 + (i as f64) * 0.125).collect();
        let y: Vec<f64> = (0..n).map(|i| (i as f64 * 0.37).sin() * 40.0).collect();
        let z: Vec<f64> = (0..n).map(|i| (i as f64 * 0.19).cos() * 35.0).collect();
        let nh: Vec<f32> = (0..n).map(|i| 1e-4 * (1.0 + (i % 100) as f32)).collect();
        let temp: Vec<f32> = (0..n).map(|i| 1e4 + (i % 50) as f32 * 2e4).collect();
        let phase = ColumnarArray::utf8_from_iter((0..n).map(|i| match i % 3 {
            0 => "cool_cgm",
            1 => "warm_hot_whim",
            _ => "hot_corona",
        }));

        let batch = ColumnarBatch::new(vec![
            ColumnarArray::Int64(ids),
            ColumnarArray::Float64(x),
            ColumnarArray::Float64(y),
            ColumnarArray::Float64(z),
            ColumnarArray::Float32(nh),
            ColumnarArray::Float32(temp),
            phase,
        ])
        .unwrap();

        ColumnarTable {
            schema: ColumnarSchema { fields, metadata },
            batches: vec![batch],
        }
    }

    #[test]
    fn test_roundtrip_all_dtypes_exact() {
        let table = sample_schema_and_batch(17);
        let bytes = encode_columnar_stream(&table).expect("encode must succeed");
        assert!(is_columnar_ipc_bytes(&bytes));
        let decoded = decode_columnar_stream(&bytes).expect("decode must succeed");
        assert_eq!(decoded.schema, table.schema);
        assert_eq!(decoded.batches.len(), 1);
        assert_eq!(decoded.batches[0], table.batches[0]);
        assert_eq!(
            decoded.schema.metadata.get("simulation_code").map(String::as_str),
            Some("AREPO-TNG50")
        );
    }

    #[test]
    fn test_multi_batch_streaming_roundtrip() {
        let t1 = sample_schema_and_batch(11);
        let t2 = sample_schema_and_batch(23);
        let t3 = sample_schema_and_batch(7);
        let combined = ColumnarTable {
            schema: t1.schema.clone(),
            batches: vec![
                t1.batches[0].clone(),
                t2.batches[0].clone(),
                t3.batches[0].clone(),
            ],
        };
        let bytes = encode_columnar_stream(&combined).expect("multi-batch encode");
        let decoded = decode_columnar_stream(&bytes).expect("multi-batch decode");
        assert_eq!(decoded.batches.len(), 3);
        assert_eq!(decoded.total_rows(), 11 + 23 + 7);
        assert_eq!(decoded, combined);

        let extracted = decoded.to_numeric_columns();
        assert_eq!(extracted.columns["x"].len(), 41);
        assert_eq!(extracted.columns["density"].len(), 41);
        assert_eq!(extracted.units.get("x").map(String::as_str), Some("kpc"));
        assert_eq!(
            extracted.dtypes.get("temperature").map(String::as_str),
            Some("float32")
        );
        assert!(!extracted.columns.contains_key("phase"));
    }

    #[test]
    fn test_reject_corrupt_magic_and_truncated_payload() {
        let table = sample_schema_and_batch(12);
        let bytes = encode_columnar_stream(&table).unwrap();

        // 1. Corrupt magic
        let mut bad_magic = bytes.clone();
        bad_magic[0] = b'X';
        assert!(matches!(
            decode_columnar_stream(&bad_magic),
            Err(ColumnarIpcError::InvalidMagic)
        ));

        // 2. Unsupported version
        let mut bad_ver = bytes.clone();
        bad_ver[8] = 99;
        assert!(matches!(
            decode_columnar_stream(&bad_ver),
            Err(ColumnarIpcError::UnsupportedVersion(99))
        ));

        // 3. Truncated at various byte positions
        for cut in [4usize, 15, 24, bytes.len() / 2, bytes.len() - 4] {
            assert!(
                decode_columnar_stream(&bytes[..cut]).is_err(),
                "expected truncation error at byte {cut}"
            );
        }

        // 4. Corrupt continuation marker
        let mut bad_cont = bytes.clone();
        bad_cont[16] = 0x12;
        assert!(matches!(
            decode_columnar_stream(&bad_cont),
            Err(ColumnarIpcError::CorruptFraming(_))
        ));
    }

    #[test]
    fn test_50k_row_throughput_and_csv_compression() {
        let n = 50_000usize;
        let table = sample_schema_and_batch(n);

        let t0 = Instant::now();
        let encoded = encode_columnar_stream(&table).expect("50k encode");
        let encode_ms = t0.elapsed().as_secs_f64() * 1000.0;

        let t1 = Instant::now();
        let decoded = decode_columnar_stream(&encoded).expect("50k decode");
        let decode_ms = t1.elapsed().as_secs_f64() * 1000.0;

        assert_eq!(decoded.total_rows(), n);
        assert_eq!(decoded.num_cols(), 7);
        crate::perf_accel::budget::check_ms("50k columnar encode", encode_ms, 2_500.0);
        crate::perf_accel::budget::check_ms("50k columnar decode", decode_ms, 2_500.0);

        let report = inspect_columnar_bytes(&encoded, 5).expect("inspect 50k");
        assert_eq!(report.row_count, n);
        assert_eq!(report.sample_rows.len(), 5);
        assert!(
            report.compression_ratio_vs_csv > 1.3,
            "expected binary columnar stream to beat CSV size, got {:.2}x",
            report.compression_ratio_vs_csv
        );
    }

    #[test]
    fn test_snapshot_export_and_inspect_report() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(1_024)).expect("demo-cgm preset");
        let table = columnar_from_gas_snapshot(&snap, Some(512), Some(200), true);
        assert!(table.batches.len() >= 3);
        let bytes = encode_columnar_stream(&table).expect("encode snapshot columnar");
        let report = inspect_columnar_bytes(&bytes, 8).expect("inspect snapshot columnar");
        assert_eq!(report.row_count, table.total_rows());
        assert_eq!(report.col_count, table.num_cols());
        assert_eq!(report.sample_rows.len(), 8);
        assert!(report.schema.metadata.contains_key("redshift"));
        assert!(report.compression_ratio_vs_csv > 1.5);
    }

    #[test]
    fn test_universal_import_autodetect_and_parse_arrow() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(256)).expect("demo-cgm");
        let table = columnar_from_gas_snapshot(&snap, Some(256), None, false);
        let bytes = encode_columnar_stream(&table).expect("encode");

        let det = detect_dataset_format(Some("halo_catalog.arrow"), &bytes);
        assert_eq!(det.format, DatasetFormat::ArrowColumnar);
        assert!(det.confidence >= 0.95);

        let raw = parse_dataset_bytes(&bytes, Some("halo_catalog.arrow"))
            .expect("universal_import must parse CGSARROW stream");
        assert_eq!(raw.detection.format, DatasetFormat::ArrowColumnar);
        assert_eq!(raw.columns["x"].len(), 256);

        let col_names: Vec<String> = raw.columns.keys().cloned().collect();
        let mapping = suggest_schema_mapping(&col_names);
        let (rebuilt, diag) =
            convert_to_gas_snapshot(&raw, &mapping, &raw.inferred_units, Some("Arrow Halo"))
                .expect("convert arrow table to GasSnapshot");
        assert_eq!(rebuilt.len(), 256);
        assert_eq!(diag.num_gas_cells, 256);
    }

    #[test]
    fn test_decode_batch_payload_rejects_utf8_length_overflow() {
        let schema = ColumnarSchema {
            fields: vec![ColumnarField::new("name", ColumnarDtype::Utf8, None)],
            metadata: BTreeMap::new(),
        };
        for malicious_len in [u64::MAX, u64::MAX - 3, u64::MAX - 7] {
            let mut payload = Vec::new();
            payload.write_u64::<LittleEndian>(1).unwrap(); // num_rows = 1
            payload.write_u32::<LittleEndian>(1).unwrap(); // num_cols = 1
            payload.write_u32::<LittleEndian>(0).unwrap(); // pad
            payload.write_u64::<LittleEndian>(malicious_len).unwrap(); // total_utf8
            // offsets for 1 row: [0, 0] (8 bytes, already 8-byte aligned)
            payload.write_u32::<LittleEndian>(0).unwrap();
            payload.write_u32::<LittleEndian>(0).unwrap();

            let err = decode_batch_payload(&payload, &schema).unwrap_err();
            assert!(
                matches!(err, ColumnarIpcError::CorruptFraming(_)),
                "expected CorruptFraming for total_utf8={malicious_len}, got {err:?}"
            );
        }
    }

    #[test]
    fn test_inspect_columnar_bytes_exact_parity_with_full_decode() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(600)).expect("demo-cgm");
        // Test both stride == 1 and stride > 1, multi-batch, with stars
        for max_rows in [None, Some(250)] {
            let table = columnar_from_gas_snapshot(&snap, max_rows, Some(128), true);
            let bytes = encode_columnar_stream(&table).expect("encode");
            let decoded = decode_columnar_stream(&bytes).expect("decode");
            assert_eq!(decoded, table);

            let report = inspect_columnar_bytes(&bytes, 12).expect("inspect");
            assert_eq!(report.row_count, decoded.total_rows());
            assert_eq!(report.col_count, decoded.num_cols());
            assert_eq!(report.batch_count, decoded.batches.len());
            assert_eq!(report.estimated_csv_bytes, decoded.estimated_csv_bytes());
            assert_eq!(report.sample_rows.len(), 12);

            // Verify every preview row matches full-decode `value_to_json` bit-for-bit
            let mut row_idx = 0usize;
            'outer: for batch in &decoded.batches {
                for r in 0..batch.num_rows {
                    if row_idx >= report.sample_rows.len() {
                        break 'outer;
                    }
                    let mut expected_row = BTreeMap::new();
                    for (field, col) in decoded.schema.fields.iter().zip(&batch.columns) {
                        expected_row.insert(field.name.clone(), col.value_to_json(r));
                    }
                    assert_eq!(report.sample_rows[row_idx], expected_row);
                    row_idx += 1;
                }
            }
        }
    }

    #[test]
    fn test_inspect_columnar_bytes_rejects_corrupt_utf8_beyond_preview_limit() {
        let schema = ColumnarSchema {
            fields: vec![ColumnarField {
                name: "label".into(),
                dtype: ColumnarDtype::Utf8,
                unit: None,
                nullable: false,
            }],
            metadata: BTreeMap::new(),
        };
        let batch = ColumnarBatch::new(vec![ColumnarArray::utf8_from_iter(
            (0..8).map(|i| format!("row_{i:02}")),
        )])
        .unwrap();
        let table = ColumnarTable {
            schema,
            batches: vec![batch],
        };
        let valid_bytes = encode_columnar_stream(&table).expect("encode");

        // Locate the final offset (row 8 = 48u32) and corrupt it to exceed total_utf8 (48 -> 999)
        // Row 7 is beyond sample_limit = 2.
        let mut bad_offset_bytes = valid_bytes.clone();
        let needle = 48u32.to_le_bytes();
        let pos = bad_offset_bytes
            .windows(4)
            .rposition(|w| w == needle)
            .expect("find final utf8 offset");
        bad_offset_bytes[pos..pos + 4].copy_from_slice(&999u32.to_le_bytes());
        assert!(
            decode_columnar_stream(&bad_offset_bytes).is_err(),
            "decode must reject out-of-bounds trailing utf8 offset"
        );
        assert!(
            inspect_columnar_bytes(&bad_offset_bytes, 2).is_err(),
            "inspect must also reject out-of-bounds trailing utf8 offset beyond preview limit"
        );

        // Corrupt a UTF-8 byte in the last row ("row_07") beyond preview limit = 2
        let mut bad_utf8_bytes = valid_bytes;
        let row7_pos = bad_utf8_bytes
            .windows(6)
            .rposition(|w| w == b"row_07")
            .expect("find row_07");
        bad_utf8_bytes[row7_pos] = 0xFF;
        assert!(
            decode_columnar_stream(&bad_utf8_bytes).is_err(),
            "decode must reject invalid trailing utf8 bytes"
        );
        assert!(
            inspect_columnar_bytes(&bad_utf8_bytes, 2).is_err(),
            "inspect must also reject invalid trailing utf8 bytes beyond preview limit"
        );
    }

    #[test]
    fn test_reject_duplicate_schema_frame_and_cumulative_row_overflow() {
        let write_frame = |out: &mut Vec<u8>, msg_type: u8, payload: &[u8]| {
            let body_len = 1 + payload.len();
            out.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
            out.extend_from_slice(&(body_len as u32).to_le_bytes());
            out.push(msg_type);
            out.extend_from_slice(payload);
            for _ in 0..pad8(body_len) {
                out.push(0);
            }
        };

        // 1. Mid-stream duplicate MSG_TYPE_SCHEMA overwrite attack:
        //    0-col schema -> 0-col batch claiming 10_000_000 rows -> 1-col Float64 schema -> EOS
        let mut crafted = Vec::new();
        crafted.extend_from_slice(CGS_ARROW_MAGIC);
        crafted.extend_from_slice(&CGS_ARROW_VERSION.to_le_bytes());
        crafted.extend_from_slice(&0u16.to_le_bytes());
        crafted.extend_from_slice(&0u32.to_le_bytes());

        // 0-column schema payload: meta_count=0, field_count=0
        let empty_schema = [0u8; 8];
        write_frame(&mut crafted, MSG_TYPE_SCHEMA, &empty_schema);

        // 0-column batch payload: num_rows = 10_000_000, col_count = 0, pad = 0
        let mut zero_col_batch = Vec::new();
        zero_col_batch.extend_from_slice(&10_000_000u64.to_le_bytes());
        zero_col_batch.extend_from_slice(&0u32.to_le_bytes());
        zero_col_batch.extend_from_slice(&0u32.to_le_bytes());
        write_frame(&mut crafted, MSG_TYPE_RECORD_BATCH, &zero_col_batch);

        // Second schema payload with 1 Float64 column "x"
        let mut second_schema = Vec::new();
        second_schema.extend_from_slice(&0u32.to_le_bytes()); // meta_count = 0
        second_schema.extend_from_slice(&1u32.to_le_bytes()); // field_count = 1
        second_schema.extend_from_slice(&1u32.to_le_bytes()); // name len = 1
        second_schema.push(b'x');
        second_schema.push(1u8); // Float64 tag
        second_schema.push(0u8); // nullable = false
        second_schema.extend_from_slice(&0u32.to_le_bytes()); // unit len = 0
        write_frame(&mut crafted, MSG_TYPE_SCHEMA, &second_schema);

        // EOS sentinel
        crafted.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
        crafted.extend_from_slice(&0u32.to_le_bytes());

        let err = decode_columnar_stream(&crafted).unwrap_err();
        assert!(
            matches!(err, ColumnarIpcError::CorruptFraming(_))
                && err.to_string().contains("duplicate Schema"),
            "expected CorruptFraming for duplicate Schema message, got {err:?}"
        );
        let inspect_err = inspect_columnar_bytes(&crafted, 5).unwrap_err();
        assert!(
            matches!(inspect_err, ColumnarIpcError::CorruptFraming(_))
                && inspect_err.to_string().contains("duplicate Schema"),
            "expected inspect CorruptFraming for duplicate Schema message, got {inspect_err:?}"
        );

        // 2. Cumulative row cap across multiple 0-column batches exceeding MAX_TOTAL_ROWS
        let mut row_bomb = Vec::new();
        row_bomb.extend_from_slice(CGS_ARROW_MAGIC);
        row_bomb.extend_from_slice(&CGS_ARROW_VERSION.to_le_bytes());
        row_bomb.extend_from_slice(&0u16.to_le_bytes());
        row_bomb.extend_from_slice(&0u32.to_le_bytes());
        write_frame(&mut row_bomb, MSG_TYPE_SCHEMA, &empty_schema);

        let mut max_batch = Vec::new();
        max_batch.extend_from_slice(&(MAX_ROWS_PER_BATCH as u64).to_le_bytes());
        max_batch.extend_from_slice(&0u32.to_le_bytes());
        max_batch.extend_from_slice(&0u32.to_le_bytes());
        write_frame(&mut row_bomb, MSG_TYPE_RECORD_BATCH, &max_batch);
        write_frame(&mut row_bomb, MSG_TYPE_RECORD_BATCH, &max_batch);
        row_bomb.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
        row_bomb.extend_from_slice(&0u32.to_le_bytes());

        let err = decode_columnar_stream(&row_bomb).unwrap_err();
        assert!(
            matches!(err, ColumnarIpcError::CorruptFraming(_))
                && err.to_string().contains("cumulative row count"),
            "expected CorruptFraming for cumulative row cap, got {err:?}"
        );
        let inspect_err = inspect_columnar_bytes(&row_bomb, 5).unwrap_err();
        assert!(
            matches!(inspect_err, ColumnarIpcError::CorruptFraming(_))
                && inspect_err.to_string().contains("cumulative row count"),
            "expected inspect CorruptFraming for cumulative row cap, got {inspect_err:?}"
        );
    }

    #[test]
    fn try_utf8_constructors_enforce_bounds_without_panicking() {
        // Happy paths
        let arr = ColumnarArray::try_utf8_from_iter(["cgm", "ism", "igm"]).unwrap();
        assert_eq!(arr.len(), 3);
        assert_eq!(arr.utf8_get(0), Some("cgm"));
        assert_eq!(arr.utf8_get(2), Some("igm"));

        let rep = ColumnarArray::try_utf8_repeated("gas", 4).unwrap();
        assert_eq!(rep.len(), 4);
        assert_eq!(rep.utf8_get(3), Some("gas"));

        let empty_rep = ColumnarArray::try_utf8_repeated("", 0).unwrap();
        assert_eq!(empty_rep.len(), 0);

        // Overflow > 4 GiB total byte length fails cleanly with CorruptFraming without allocating
        let over_4gib_count = (u32::MAX as usize / 4) + 1;
        let err = ColumnarArray::try_utf8_repeated("abcd", over_4gib_count).unwrap_err();
        assert!(
            matches!(err, ColumnarIpcError::CorruptFraming(_))
                && err.to_string().contains("4 GiB"),
            "expected 4 GiB CorruptFraming error, got {err:?}"
        );

        // Multiplication overflow on usize::MAX fails cleanly
        let mul_err = ColumnarArray::try_utf8_repeated("ab", usize::MAX).unwrap_err();
        assert!(
            matches!(mul_err, ColumnarIpcError::CorruptFraming(_)),
            "expected CorruptFraming on multiplication overflow, got {mul_err:?}"
        );

        // Empty-string excessive row count fails cleanly without OOM
        let row_err = ColumnarArray::try_utf8_repeated("", MAX_ROWS_PER_BATCH + 1).unwrap_err();
        assert!(
            matches!(row_err, ColumnarIpcError::CorruptFraming(_)),
            "expected CorruptFraming on excessive row count, got {row_err:?}"
        );

        // Iterator with lower size_hint exceeding MAX_ROWS_PER_BATCH fails cleanly without allocating
        let iter_row_err =
            ColumnarArray::try_utf8_from_iter(std::iter::repeat_n("", MAX_ROWS_PER_BATCH + 1))
                .unwrap_err();
        assert!(
            matches!(iter_row_err, ColumnarIpcError::CorruptFraming(_)),
            "expected CorruptFraming on excessive iter row count, got {iter_row_err:?}"
        );
    }

    #[test]
    fn wave111d_columnar_ipc_golden_parity() {
        // 1. Exponential-doubling try_utf8_repeated across odd/even/power-of-two counts
        for count in [0usize, 1, 2, 3, 7, 16, 127, 1025] {
            let arr = ColumnarArray::try_utf8_repeated("gas", count).expect("utf8_repeated");
            assert_eq!(arr.len(), count);
            for i in 0..count {
                assert_eq!(arr.utf8_get(i), Some("gas"));
            }
            assert_eq!(arr.utf8_get(count), None);
        }

        // 2. Strided columnar_from_gas_snapshot + encode/decode round-trip bit-exact parity
        let snap = GasSnapshot::load_preset("demo-cgm", Some(500)).expect("demo-cgm");
        let table = columnar_from_gas_snapshot(&snap, Some(120), Some(37), true);
        let bytes = encode_columnar_stream(&table).expect("encode");
        let decoded = decode_columnar_stream(&bytes).expect("decode");
        assert_eq!(decoded.total_rows(), table.total_rows());
        assert_eq!(decoded.batches.len(), table.batches.len());
        for (b_orig, b_dec) in table.batches.iter().zip(decoded.batches.iter()) {
            assert_eq!(b_orig.num_rows, b_dec.num_rows);
            for (c_orig, c_dec) in b_orig.columns.iter().zip(b_dec.columns.iter()) {
                match (c_orig, c_dec) {
                    (ColumnarArray::Float64(a), ColumnarArray::Float64(b)) => {
                        assert_eq!(a.len(), b.len());
                        for (x, y) in a.iter().zip(b.iter()) {
                            assert_eq!(x.to_bits(), y.to_bits());
                        }
                    }
                    (ColumnarArray::Float32(a), ColumnarArray::Float32(b)) => {
                        assert_eq!(a.len(), b.len());
                        for (x, y) in a.iter().zip(b.iter()) {
                            assert_eq!(x.to_bits(), y.to_bits());
                        }
                    }
                    (ColumnarArray::Int64(a), ColumnarArray::Int64(b)) => assert_eq!(a, b),
                    (
                        ColumnarArray::Utf8 { offsets: o1, data: d1 },
                        ColumnarArray::Utf8 { offsets: o2, data: d2 },
                    ) => {
                        assert_eq!(o1, o2);
                        assert_eq!(d1, d2);
                    }
                    _ => panic!("column dtype mismatch"),
                }
            }
        }
    }

    #[test]
    fn test_hardened_schema_and_framing_validation() {
        let make_stream = |frames: &[(u8, &[u8])]| -> Vec<u8> {
            let mut out = Vec::new();
            out.extend_from_slice(CGS_ARROW_MAGIC);
            out.extend_from_slice(&CGS_ARROW_VERSION.to_le_bytes());
            out.extend_from_slice(&0u16.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            for &(msg_type, payload) in frames {
                let body_len = 1 + payload.len();
                out.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
                out.extend_from_slice(&(body_len as u32).to_le_bytes());
                out.push(msg_type);
                out.extend_from_slice(payload);
                out.resize(out.len() + pad8(body_len), 0u8);
            }
            out.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
            out.extend_from_slice(&0u32.to_le_bytes());
            out
        };
        let encode_schema_bytes = |meta: &[(&str, &str)], fields: &[(&str, u8, &str)]| -> Vec<u8> {
            let mut buf = Vec::new();
            buf.extend_from_slice(&(meta.len() as u32).to_le_bytes());
            for &(k, v) in meta {
                buf.extend_from_slice(&(k.len() as u32).to_le_bytes());
                buf.extend_from_slice(k.as_bytes());
                buf.extend_from_slice(&(v.len() as u32).to_le_bytes());
                buf.extend_from_slice(v.as_bytes());
            }
            buf.extend_from_slice(&(fields.len() as u32).to_le_bytes());
            for &(name, tag, unit) in fields {
                buf.extend_from_slice(&(name.len() as u32).to_le_bytes());
                buf.extend_from_slice(name.as_bytes());
                buf.push(tag);
                buf.push(0u8);
                buf.extend_from_slice(&(unit.len() as u32).to_le_bytes());
                buf.extend_from_slice(unit.as_bytes());
            }
            buf
        };

        // Duplicate field names rejected on encode, decode, and inspect
        let dup_table = ColumnarTable {
            schema: ColumnarSchema {
                fields: vec![
                    ColumnarField::new("x", ColumnarDtype::Float64, None),
                    ColumnarField::new("x", ColumnarDtype::Float64, None),
                ],
                metadata: BTreeMap::new(),
            },
            batches: vec![],
        };
        assert!(encode_columnar_stream(&dup_table).is_err());
        let dup_schema = encode_schema_bytes(&[], &[("x", 1, ""), ("x", 1, "")]);
        let dup_stream = make_stream(&[(MSG_TYPE_SCHEMA, &dup_schema)]);
        assert!(decode_columnar_stream(&dup_stream).is_err());
        assert!(inspect_columnar_bytes(&dup_stream, 4).is_err());

        // Empty, whitespace-only, and control-character field names rejected
        for bad_name in ["", "   ", "a\0b", "col\nname"] {
            let bad_table = ColumnarTable {
                schema: ColumnarSchema {
                    fields: vec![ColumnarField::new(bad_name, ColumnarDtype::Int64, None)],
                    metadata: BTreeMap::new(),
                },
                batches: vec![],
            };
            assert!(
                encode_columnar_stream(&bad_table).is_err(),
                "encode should reject field name {bad_name:?}"
            );
            let bad_schema = encode_schema_bytes(&[], &[(bad_name, 3, "")]);
            let bad_stream = make_stream(&[(MSG_TYPE_SCHEMA, &bad_schema)]);
            assert!(
                decode_columnar_stream(&bad_stream).is_err(),
                "decode should reject field name {bad_name:?}"
            );
            assert!(inspect_columnar_bytes(&bad_stream, 4).is_err());
        }

        // Duplicate metadata key and invalid metadata key rejected
        let dup_meta = encode_schema_bytes(&[("k", "1"), ("k", "2")], &[]);
        assert!(decode_columnar_stream(&make_stream(&[(MSG_TYPE_SCHEMA, &dup_meta)])).is_err());
        let bad_meta = encode_schema_bytes(&[("bad\0key", "1")], &[]);
        assert!(decode_columnar_stream(&make_stream(&[(MSG_TYPE_SCHEMA, &bad_meta)])).is_err());

        // Lying field_count on tiny schema payload fails cleanly without large allocation
        let mut lying_schema = Vec::new();
        lying_schema.extend_from_slice(&0u32.to_le_bytes()); // meta_count = 0
        lying_schema.extend_from_slice(&(MAX_COLUMNS as u32).to_le_bytes());
        assert!(decode_columnar_stream(&make_stream(&[(MSG_TYPE_SCHEMA, &lying_schema)])).is_err());

        // Trailing bytes inside schema payload and batch payload rejected
        let mut trailing_schema = encode_schema_bytes(&[], &[]);
        trailing_schema.extend_from_slice(&[0xAA, 0xBB]);
        assert!(
            decode_columnar_stream(&make_stream(&[(MSG_TYPE_SCHEMA, &trailing_schema)])).is_err()
        );
        assert!(
            inspect_columnar_bytes(&make_stream(&[(MSG_TYPE_SCHEMA, &trailing_schema)]), 4)
                .is_err()
        );

        let empty_schema = encode_schema_bytes(&[], &[]);
        let mut trailing_batch = vec![0u8; 16 + 8];
        trailing_batch[16] = 0x55;
        let trailing_batch_stream = make_stream(&[
            (MSG_TYPE_SCHEMA, &empty_schema),
            (MSG_TYPE_RECORD_BATCH, &trailing_batch),
        ]);
        assert!(decode_columnar_stream(&trailing_batch_stream).is_err());
        assert!(inspect_columnar_bytes(&trailing_batch_stream, 4).is_err());

        // u32::MAX frame body_len does not overflow `body_len + pad8(body_len)`
        let mut huge_frame = Vec::new();
        huge_frame.extend_from_slice(CGS_ARROW_MAGIC);
        huge_frame.extend_from_slice(&CGS_ARROW_VERSION.to_le_bytes());
        huge_frame.extend_from_slice(&0u16.to_le_bytes());
        huge_frame.extend_from_slice(&0u32.to_le_bytes());
        huge_frame.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
        huge_frame.extend_from_slice(&u32::MAX.to_le_bytes());
        huge_frame.push(MSG_TYPE_SCHEMA);
        assert!(decode_columnar_stream(&huge_frame).is_err());
        assert!(inspect_columnar_bytes(&huge_frame, 4).is_err());

        // Unknown message type, batch before schema, and empty stream without schema
        assert!(decode_columnar_stream(&make_stream(&[(99, &[0u8; 4])])).is_err());
        assert!(
            decode_columnar_stream(&make_stream(&[(MSG_TYPE_RECORD_BATCH, &[0u8; 16])])).is_err()
        );
        assert!(decode_columnar_stream(&make_stream(&[])).is_err());
    }

    #[test]
    fn test_utf8_offset_edge_cases_and_non_finite_floats() {
        // 1. Validate rejects empty offsets, non-zero start, trailing unreferenced bytes, and codepoint splits
        let schema = ColumnarSchema {
            fields: vec![ColumnarField::new("s", ColumnarDtype::Utf8, None)],
            metadata: BTreeMap::new(),
        };
        let bad_cases = [
            (0usize, vec![], vec![]),
            (0usize, vec![5], vec![]),
            (0usize, vec![0], b"abc".to_vec()),
            (1usize, vec![1, 3], b"abc".to_vec()),
            (1usize, vec![0, 2], b"abcd".to_vec()),
            (1usize, vec![0, 1], "é".as_bytes().to_vec()),
            (2usize, vec![0, 1, 2], "é".as_bytes().to_vec()),
        ];
        for (num_rows, offsets, data) in bad_cases {
            let tbl = ColumnarTable {
                schema: schema.clone(),
                batches: vec![ColumnarBatch {
                    num_rows,
                    columns: vec![ColumnarArray::Utf8 { offsets, data }],
                }],
            };
            assert!(
                encode_columnar_stream(&tbl).is_err(),
                "encode must reject malformed utf8 column for num_rows={num_rows}"
            );
        }

        // Also craft raw wire stream for 0-row Utf8 with non-zero offset and verify decode + inspect reject
        let mut s_buf = Vec::new();
        s_buf.extend_from_slice(&0u32.to_le_bytes()); // meta_count
        s_buf.extend_from_slice(&1u32.to_le_bytes()); // field_count
        s_buf.extend_from_slice(&1u32.to_le_bytes()); // name len
        s_buf.push(b's');
        s_buf.push(4u8); // Utf8
        s_buf.push(0u8);
        s_buf.extend_from_slice(&0u32.to_le_bytes()); // unit len
        let mut b_buf = Vec::new();
        b_buf.extend_from_slice(&0u64.to_le_bytes()); // num_rows = 0
        b_buf.extend_from_slice(&1u32.to_le_bytes()); // num_cols = 1
        b_buf.extend_from_slice(&0u32.to_le_bytes()); // pad
        b_buf.extend_from_slice(&0u64.to_le_bytes()); // total_utf8 = 0
        b_buf.extend_from_slice(&5u32.to_le_bytes()); // invalid offsets[0] = 5
        b_buf.extend_from_slice(&0u32.to_le_bytes()); // pad to 8 bytes
        let mut raw = Vec::new();
        raw.extend_from_slice(CGS_ARROW_MAGIC);
        raw.extend_from_slice(&CGS_ARROW_VERSION.to_le_bytes());
        raw.extend_from_slice(&0u16.to_le_bytes());
        raw.extend_from_slice(&0u32.to_le_bytes());
        for (mt, pl) in [(MSG_TYPE_SCHEMA, &s_buf[..]), (MSG_TYPE_RECORD_BATCH, &b_buf[..])] {
            let bl = 1 + pl.len();
            raw.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
            raw.extend_from_slice(&(bl as u32).to_le_bytes());
            raw.push(mt);
            raw.extend_from_slice(pl);
            raw.resize(raw.len() + pad8(bl), 0u8);
        }
        raw.extend_from_slice(&ARROW_IPC_CONTINUATION.to_le_bytes());
        raw.extend_from_slice(&0u32.to_le_bytes());
        assert!(decode_columnar_stream(&raw).is_err());
        assert!(inspect_columnar_bytes(&raw, 4).is_err());

        // 2. NaN / +Inf / -Inf round-trip bit-exactly and sanitize to JSON null
        let nf_table = ColumnarTable {
            schema: ColumnarSchema {
                fields: vec![
                    ColumnarField::new("f64v", ColumnarDtype::Float64, None),
                    ColumnarField::new("f32v", ColumnarDtype::Float32, None),
                ],
                metadata: BTreeMap::new(),
            },
            batches: vec![ColumnarBatch::new(vec![
                ColumnarArray::Float64(vec![f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.5]),
                ColumnarArray::Float32(vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY, -2.5]),
            ])
            .unwrap()],
        };
        let encoded = encode_columnar_stream(&nf_table).expect("encode non-finite floats");
        // Test unaligned slice decoding (&buf[1..])
        let mut unaligned = vec![0xEEu8];
        unaligned.extend_from_slice(&encoded);
        let decoded = decode_columnar_stream(&unaligned[1..]).expect("decode unaligned");
        if let ColumnarArray::Float64(v) = &decoded.batches[0].columns[0] {
            assert!(v[0].is_nan());
            assert_eq!(v[1], f64::INFINITY);
            assert_eq!(v[2], f64::NEG_INFINITY);
            assert_eq!(v[3], 1.5);
        } else {
            panic!("expected Float64");
        }
        let report = inspect_columnar_bytes(&unaligned[1..], 4).expect("inspect unaligned");
        assert_eq!(report.sample_rows[0]["f64v"], serde_json::Value::Null);
        assert_eq!(report.sample_rows[1]["f64v"], serde_json::Value::Null);
        assert_eq!(report.sample_rows[2]["f32v"], serde_json::Value::Null);
        assert_eq!(report.sample_rows[3]["f64v"], serde_json::json!(1.5));

        // 3. utf8_get(usize::MAX) returns None without overflow panic
        let arr = ColumnarArray::try_utf8_from_iter(["a"]).unwrap();
        assert_eq!(arr.utf8_get(usize::MAX), None);

        // 4. Lying iterator size_hint does not trigger huge reservation
        struct LyingEmptyIter;
        impl Iterator for LyingEmptyIter {
            type Item = &'static str;
            fn next(&mut self) -> Option<Self::Item> {
                None
            }
            fn size_hint(&self) -> (usize, Option<usize>) {
                (MAX_ROWS_PER_BATCH, None)
            }
        }
        let empty = ColumnarArray::try_utf8_from_iter(LyingEmptyIter).unwrap();
        assert_eq!(empty.len(), 0);

        // 5. columnar_from_gas_snapshot handles batch_rows = usize::MAX and mismatched column lengths
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).expect("demo-cgm");
        snap.nh_cm3.truncate(4);
        snap.temp_k.truncate(2);
        let safe_table = columnar_from_gas_snapshot(&snap, Some(16), Some(usize::MAX), false);
        assert_eq!(safe_table.total_rows(), 16);
        assert!(encode_columnar_stream(&safe_table).is_ok());
    }
}
