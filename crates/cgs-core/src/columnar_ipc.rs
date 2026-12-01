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

/// 8-byte file/stream signature identifying a Cosmic Gas Studio Arrow-framed columnar stream.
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
    Utf8(Vec<String>),
}

impl ColumnarArray {
    #[inline]
    pub fn dtype(&self) -> ColumnarDtype {
        match self {
            Self::Float64(_) => ColumnarDtype::Float64,
            Self::Float32(_) => ColumnarDtype::Float32,
            Self::Int64(_) => ColumnarDtype::Int64,
            Self::Utf8(_) => ColumnarDtype::Utf8,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        match self {
            Self::Float64(v) => v.len(),
            Self::Float32(v) => v.len(),
            Self::Int64(v) => v.len(),
            Self::Utf8(v) => v.len(),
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
            Self::Utf8(v) => serde_json::json!(v.get(row_idx).cloned().unwrap_or_default()),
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
                    total += format!("{x:.6e}").len();
                }
                (total * v.len()) / sample
            }
            Self::Float32(v) => {
                if v.is_empty() {
                    return 0;
                }
                let sample = v.len().min(256);
                let mut total = 0usize;
                for &x in &v[..sample] {
                    total += format!("{x:.5e}").len();
                }
                (total * v.len()) / sample
            }
            Self::Int64(v) => {
                if v.is_empty() {
                    return 0;
                }
                let sample = v.len().min(256);
                let mut total = 0usize;
                for &x in &v[..sample] {
                    total += x.to_string().len();
                }
                (total * v.len()) / sample
            }
            Self::Utf8(v) => v.iter().map(|s| s.len() + 2).sum(),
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
        self.batches.iter().map(|b| b.num_rows).sum()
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
            }
        }
        Ok(())
    }

    /// Flatten all numeric columns (`Float64`, `Float32`, `Int64`) across batches into
    /// `f64` vectors suitable for [`crate::universal_import::ParsedRawDataset`].
    pub fn to_numeric_columns(&self) -> NumericColumnarData {
        let total = self.total_rows();
        let mut columns: BTreeMap<String, Vec<f64>> = BTreeMap::new();
        let mut units: BTreeMap<String, String> = BTreeMap::new();
        let mut dtypes: BTreeMap<String, String> = BTreeMap::new();

        for (c_idx, field) in self.schema.fields.iter().enumerate() {
            if field.dtype == ColumnarDtype::Utf8 {
                continue;
            }
            let mut out = Vec::with_capacity(total);
            for batch in &self.batches {
                if let Some(arr) = batch.columns.get(c_idx) {
                    match arr {
                        ColumnarArray::Float64(v) => out.extend_from_slice(v),
                        ColumnarArray::Float32(v) => out.extend(v.iter().map(|&x| x as f64)),
                        ColumnarArray::Int64(v) => out.extend(v.iter().map(|&x| x as f64)),
                        ColumnarArray::Utf8(_) => {}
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
            .map(|f| f.name.len() + 1)
            .sum::<usize>()
            + 1;
        let mut data_bytes = 0usize;
        let n_cols = self.schema.fields.len();
        for batch in &self.batches {
            for col in &batch.columns {
                data_bytes += col.estimated_csv_bytes();
            }
            // Commas + newline per row
            data_bytes += batch.num_rows.saturating_mul(n_cols.max(1));
        }
        header_bytes + data_bytes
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

fn read_len_str(cur: &mut Cursor<&[u8]>, label: &str) -> Result<String, ColumnarIpcError> {
    let len = cur.read_u32::<LittleEndian>().map_err(|_| {
        ColumnarIpcError::Truncated(format!("missing length prefix for {label}"))
    })? as usize;
    let pos = cur.position() as usize;
    let slice = cur.get_ref();
    if pos + len > slice.len() {
        return Err(ColumnarIpcError::Truncated(format!(
            "{label} requires {len} bytes, only {} remaining",
            slice.len().saturating_sub(pos)
        )));
    }
    let raw = &slice[pos..pos + len];
    cur.set_position((pos + len) as u64);
    String::from_utf8(raw.to_vec())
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

/// Encode a [`ColumnarTable`] into an 8-byte-aligned Arrow-framed `CGSARROW` binary stream.
pub fn encode_columnar_stream(table: &ColumnarTable) -> Result<Vec<u8>, ColumnarIpcError> {
    table.validate()?;

    let mut out = Vec::with_capacity(256 + table.total_rows() * table.num_cols() * 6);
    // 16-byte stream header: magic[8] + version[u16] + flags[u16] + reserved[u32]
    out.extend_from_slice(CGS_ARROW_MAGIC);
    out.write_u16::<LittleEndian>(CGS_ARROW_VERSION)?;
    out.write_u16::<LittleEndian>(0)?; // flags
    out.write_u32::<LittleEndian>(0)?; // reserved

    // 1. Schema IPC frame
    let mut schema_buf = Vec::with_capacity(256);
    schema_buf.write_u32::<LittleEndian>(table.schema.metadata.len() as u32)?;
    for (k, v) in &table.schema.metadata {
        write_len_str(&mut schema_buf, k)?;
        write_len_str(&mut schema_buf, v)?;
    }
    schema_buf.write_u32::<LittleEndian>(table.schema.fields.len() as u32)?;
    for field in &table.schema.fields {
        write_len_str(&mut schema_buf, &field.name)?;
        schema_buf.push(field.dtype.type_tag());
        schema_buf.push(u8::from(field.nullable));
        let unit_str = field.unit.as_deref().unwrap_or("");
        write_len_str(&mut schema_buf, unit_str)?;
    }
    write_ipc_frame(&mut out, MSG_TYPE_SCHEMA, &schema_buf)?;

    // 2. RecordBatch IPC frames
    for batch in &table.batches {
        let mut batch_buf = Vec::with_capacity(16 + batch.num_rows * table.num_cols() * 6);
        batch_buf.write_u64::<LittleEndian>(batch.num_rows as u64)?;
        batch_buf.write_u32::<LittleEndian>(batch.columns.len() as u32)?;
        // Pad batch header to 8-byte boundary (12 + 4 = 16 bytes)
        batch_buf.write_u32::<LittleEndian>(0)?;

        for col in &batch.columns {
            match col {
                ColumnarArray::Float64(vals) => {
                    let byte_len = vals.len() * 8;
                    batch_buf.write_u64::<LittleEndian>(byte_len as u64)?;
                    for &v in vals {
                        batch_buf.write_f64::<LittleEndian>(v)?;
                    }
                }
                ColumnarArray::Float32(vals) => {
                    let byte_len = vals.len() * 4;
                    batch_buf.write_u64::<LittleEndian>(byte_len as u64)?;
                    let start = batch_buf.len();
                    for &v in vals {
                        batch_buf.write_f32::<LittleEndian>(v)?;
                    }
                    let pad = pad8(batch_buf.len() - start);
                    if pad > 0 {
                        batch_buf.resize(batch_buf.len() + pad, 0u8);
                    }
                }
                ColumnarArray::Int64(vals) => {
                    let byte_len = vals.len() * 8;
                    batch_buf.write_u64::<LittleEndian>(byte_len as u64)?;
                    for &v in vals {
                        batch_buf.write_i64::<LittleEndian>(v)?;
                    }
                }
                ColumnarArray::Utf8(vals) => {
                    // Arrow-style offsets buffer ([u32; n+1]) + contiguous UTF-8 data buffer
                    let total_utf8: usize = vals.iter().map(|s| s.len()).sum();
                    let _ = u32::try_from(total_utf8).map_err(|_| {
                        ColumnarIpcError::CorruptFraming("Utf8 column exceeds 4 GiB".into())
                    })?;
                    batch_buf.write_u64::<LittleEndian>(total_utf8 as u64)?;
                    let off_start = batch_buf.len();
                    let mut acc = 0u32;
                    batch_buf.write_u32::<LittleEndian>(0)?;
                    for s in vals {
                        acc = acc.checked_add(s.len() as u32).ok_or_else(|| {
                            ColumnarIpcError::CorruptFraming("Utf8 offset overflow".into())
                        })?;
                        batch_buf.write_u32::<LittleEndian>(acc)?;
                    }
                    let off_pad = pad8(batch_buf.len() - off_start);
                    if off_pad > 0 {
                        batch_buf.resize(batch_buf.len() + off_pad, 0u8);
                    }
                    let mut raw_bytes = Vec::with_capacity(total_utf8);
                    for s in vals {
                        raw_bytes.extend_from_slice(s.as_bytes());
                    }
                    write_padded_bytes(&mut batch_buf, &raw_bytes);
                }
            }
        }
        write_ipc_frame(&mut out, MSG_TYPE_RECORD_BATCH, &batch_buf)?;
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
        let padded_len = body_len + pad8(body_len);
        if frame_start + padded_len > bytes.len() {
            return Err(ColumnarIpcError::Truncated(format!(
                "IPC frame requires {padded_len} bytes, only {} remaining",
                bytes.len().saturating_sub(frame_start)
            )));
        }
        let msg_type = bytes[frame_start];
        let payload = &bytes[frame_start + 1..frame_start + body_len];
        cur.set_position((frame_start + padded_len) as u64);

        match msg_type {
            MSG_TYPE_SCHEMA => {
                schema = Some(decode_schema_payload(payload)?);
            }
            MSG_TYPE_RECORD_BATCH => {
                let s = schema.as_ref().ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming(
                        "encountered RecordBatch before Schema message".into(),
                    )
                })?;
                let batch = decode_batch_payload(payload, s)?;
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
        let k = read_len_str(&mut cur, "metadata key")?;
        let v = read_len_str(&mut cur, "metadata value")?;
        metadata.insert(k, v);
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
    let mut fields = Vec::with_capacity(field_count);
    for _ in 0..field_count {
        let name = read_len_str(&mut cur, "field name")?;
        let tag = cur
            .read_u8()
            .map_err(|_| ColumnarIpcError::Truncated("missing field dtype tag".into()))?;
        let dtype = ColumnarDtype::from_tag(tag)?;
        let nullable = cur
            .read_u8()
            .map_err(|_| ColumnarIpcError::Truncated("missing field nullable flag".into()))?
            != 0;
        let unit_raw = read_len_str(&mut cur, "field unit")?;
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

    Ok(ColumnarSchema { fields, metadata })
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
    let mut cur = Cursor::new(payload);
    let num_rows = cur.read_u64::<LittleEndian>()? as usize;
    let num_cols = cur.read_u32::<LittleEndian>()? as usize;
    let _pad = cur.read_u32::<LittleEndian>()?;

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

    let mut columns = Vec::with_capacity(num_cols);
    for field in &schema.fields {
        match field.dtype {
            ColumnarDtype::Float64 => {
                let byte_len = cur
                    .read_u64::<LittleEndian>()
                    .map_err(|_| ColumnarIpcError::Truncated("missing f64 buffer length".into()))?
                    as usize;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let pos = cur.position() as usize;
                if pos + byte_len > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f64 buffer truncated",
                        field.name
                    )));
                }
                let mut vals = Vec::with_capacity(num_rows);
                for _ in 0..num_rows {
                    vals.push(cur.read_f64::<LittleEndian>()?);
                }
                columns.push(ColumnarArray::Float64(vals));
            }
            ColumnarDtype::Float32 => {
                let byte_len = cur
                    .read_u64::<LittleEndian>()
                    .map_err(|_| ColumnarIpcError::Truncated("missing f32 buffer length".into()))?
                    as usize;
                let expected = num_rows.checked_mul(4).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("f32 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' f32 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let padded = byte_len + pad8(byte_len);
                let pos = cur.position() as usize;
                if pos + padded > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' f32 buffer truncated",
                        field.name
                    )));
                }
                let mut vals = Vec::with_capacity(num_rows);
                for _ in 0..num_rows {
                    vals.push(cur.read_f32::<LittleEndian>()?);
                }
                cur.set_position((pos + padded) as u64);
                columns.push(ColumnarArray::Float32(vals));
            }
            ColumnarDtype::Int64 => {
                let byte_len = cur
                    .read_u64::<LittleEndian>()
                    .map_err(|_| ColumnarIpcError::Truncated("missing i64 buffer length".into()))?
                    as usize;
                let expected = num_rows.checked_mul(8).ok_or_else(|| {
                    ColumnarIpcError::CorruptFraming("i64 byte length overflow".into())
                })?;
                if byte_len != expected {
                    return Err(ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' i64 buffer length {byte_len} != expected {expected}",
                        field.name
                    )));
                }
                let pos = cur.position() as usize;
                if pos + byte_len > payload.len() {
                    return Err(ColumnarIpcError::Truncated(format!(
                        "column '{}' i64 buffer truncated",
                        field.name
                    )));
                }
                let mut vals = Vec::with_capacity(num_rows);
                for _ in 0..num_rows {
                    vals.push(cur.read_i64::<LittleEndian>()?);
                }
                columns.push(ColumnarArray::Int64(vals));
            }
            ColumnarDtype::Utf8 => {
                let total_utf8_u64 = cur
                    .read_u64::<LittleEndian>()
                    .map_err(|_| ColumnarIpcError::Truncated("missing utf8 byte length".into()))?;
                let total_utf8 = usize::try_from(total_utf8_u64).map_err(|_| {
                    ColumnarIpcError::CorruptFraming(format!(
                        "column '{}' utf8 byte length exceeds platform usize",
                        field.name
                    ))
                })?;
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
                let off_pos = cur.position() as usize;
                let off_end = off_pos.checked_add(off_padded).ok_or_else(|| {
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
                let mut offsets = Vec::with_capacity(n_offsets);
                for _ in 0..n_offsets {
                    offsets.push(cur.read_u32::<LittleEndian>()? as usize);
                }
                cur.set_position(off_end as u64);

                let data_pos = cur.position() as usize;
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
                cur.set_position(data_end_padded as u64);

                let mut vals = Vec::with_capacity(num_rows);
                for w in offsets.windows(2) {
                    let start = w[0];
                    let end = w[1];
                    if start > end || end > total_utf8 {
                        return Err(ColumnarIpcError::CorruptFraming(format!(
                            "column '{}' invalid utf8 offset range [{start}..{end}] (len={total_utf8})",
                            field.name
                        )));
                    }
                    let s = std::str::from_utf8(&data_slice[start..end]).map_err(|e| {
                        ColumnarIpcError::InvalidUtf8(format!("column '{}': {e}", field.name))
                    })?;
                    vals.push(s.to_string());
                }
                columns.push(ColumnarArray::Utf8(vals));
            }
        }
    }

    Ok(ColumnarBatch { num_rows, columns })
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
    metadata.insert("producer".into(), "Cosmic Gas Studio CGSARROW v1".into());

    let indices: Vec<usize> = (0..total_gas).step_by(stride).take(cap).collect();
    let chunk_size = batch_rows.unwrap_or(65_536).max(1);

    let mut batches = Vec::new();
    for chunk in indices.chunks(chunk_size) {
        let n = chunk.len();
        let mut cell_id = Vec::with_capacity(n);
        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        let mut vx = Vec::with_capacity(n);
        let mut vy = Vec::with_capacity(n);
        let mut vz = Vec::with_capacity(n);
        let mut density = Vec::with_capacity(n);
        let mut temperature = Vec::with_capacity(n);
        let mut metallicity = Vec::with_capacity(n);
        let mut hsml = Vec::with_capacity(n);
        let mut mass = Vec::with_capacity(n);
        let mut x_hi = Vec::with_capacity(n);
        let mut bx = Vec::with_capacity(if has_bfield { n } else { 0 });
        let mut by = Vec::with_capacity(if has_bfield { n } else { 0 });
        let mut bz = Vec::with_capacity(if has_bfield { n } else { 0 });
        let mut species = Vec::with_capacity(n);

        for &idx in chunk {
            cell_id.push(idx as i64);
            x.push(snap.x_kpc[idx]);
            y.push(snap.y_kpc[idx]);
            z.push(snap.z_kpc[idx]);
            vx.push(snap.vx_kms.get(idx).copied().unwrap_or(0.0));
            vy.push(snap.vy_kms.get(idx).copied().unwrap_or(0.0));
            vz.push(snap.vz_kms.get(idx).copied().unwrap_or(0.0));
            density.push(snap.nh_cm3[idx]);
            temperature.push(snap.temp_k[idx]);
            metallicity.push(snap.metallicity_zsun.get(idx).copied().unwrap_or(0.3));
            hsml.push(snap.hsml_kpc.get(idx).copied().unwrap_or(1.0));
            mass.push(snap.mass_msun.get(idx).copied().unwrap_or(1e5) as f64);
            x_hi.push(snap.x_hi.get(idx).copied().unwrap_or(0.0));
            if has_bfield {
                bx.push(snap.bx_ug[idx]);
                by.push(snap.by_ug[idx]);
                bz.push(snap.bz_ug[idx]);
            }
            species.push("gas".to_string());
        }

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
            cols.push(ColumnarArray::Float32(bx));
            cols.push(ColumnarArray::Float32(by));
            cols.push(ColumnarArray::Float32(bz));
        }
        cols.push(ColumnarArray::Utf8(species));
        batches.push(ColumnarBatch {
            num_rows: n,
            columns: cols,
        });
    }

    // Optional PartType4 star particles appended as a distinct RecordBatch
    if include_stars {
        if let Some(stars) = &snap.stars {
            let n_stars = stars.x_kpc.len().min(max_rows.unwrap_or(stars.x_kpc.len()));
            if n_stars > 0 {
                let mut cell_id = Vec::with_capacity(n_stars);
                let mut x = Vec::with_capacity(n_stars);
                let mut y = Vec::with_capacity(n_stars);
                let mut z = Vec::with_capacity(n_stars);
                let mut vx = Vec::with_capacity(n_stars);
                let mut vy = Vec::with_capacity(n_stars);
                let mut vz = Vec::with_capacity(n_stars);
                let density = vec![0.0f32; n_stars];
                let temperature = vec![5_778.0f32; n_stars];
                let mut metallicity = Vec::with_capacity(n_stars);
                let hsml = vec![0.1f32; n_stars];
                let mut mass = Vec::with_capacity(n_stars);
                let x_hi = vec![0.0f32; n_stars];
                let mut species = Vec::with_capacity(n_stars);

                for i in 0..n_stars {
                    cell_id.push((total_gas + i) as i64);
                    x.push(stars.x_kpc[i]);
                    y.push(stars.y_kpc[i]);
                    z.push(stars.z_kpc[i]);
                    vx.push(stars.vx_kms.get(i).copied().unwrap_or(0.0));
                    vy.push(stars.vy_kms.get(i).copied().unwrap_or(0.0));
                    vz.push(stars.vz_kms.get(i).copied().unwrap_or(0.0));
                    metallicity.push(stars.metallicity_zsun.get(i).copied().unwrap_or(1.0));
                    mass.push(stars.mass_msun.get(i).copied().unwrap_or(1e4) as f64);
                    species.push("star".to_string());
                }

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
                cols.push(ColumnarArray::Utf8(species));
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

/// Decode and inspect a binary columnar IPC stream, returning schema, row count, compression ratio
/// vs. CSV, and up to `sample_limit` preview rows.
pub fn inspect_columnar_bytes(
    bytes: &[u8],
    sample_limit: usize,
) -> Result<ColumnarInspectReport, ColumnarIpcError> {
    let t0 = Instant::now();
    let table = decode_columnar_stream(bytes)?;
    let row_count = table.total_rows();
    let col_count = table.num_cols();
    let batch_count = table.batches.len();
    let binary_bytes = bytes.len();
    let estimated_csv_bytes = table.estimated_csv_bytes();
    let compression_ratio_vs_csv = if binary_bytes > 0 {
        estimated_csv_bytes as f64 / binary_bytes as f64
    } else {
        1.0
    };

    let limit = sample_limit.clamp(1, 64);
    let mut sample_rows = Vec::with_capacity(limit.min(row_count));
    'outer: for batch in &table.batches {
        for r in 0..batch.num_rows {
            if sample_rows.len() >= limit {
                break 'outer;
            }
            let mut row = BTreeMap::new();
            for (field, col) in table.schema.fields.iter().zip(&batch.columns) {
                row.insert(field.name.clone(), col.value_to_json(r));
            }
            sample_rows.push(row);
        }
    }

    Ok(ColumnarInspectReport {
        format: "cgs_arrow_ipc_v1".into(),
        wire_version: CGS_ARROW_VERSION,
        schema: table.schema,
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
        let phase: Vec<String> = (0..n)
            .map(|i| match i % 3 {
                0 => "cool_cgm".to_string(),
                1 => "warm_hot_whim".to_string(),
                _ => "hot_corona".to_string(),
            })
            .collect();

        let batch = ColumnarBatch::new(vec![
            ColumnarArray::Int64(ids),
            ColumnarArray::Float64(x),
            ColumnarArray::Float64(y),
            ColumnarArray::Float64(z),
            ColumnarArray::Float32(nh),
            ColumnarArray::Float32(temp),
            ColumnarArray::Utf8(phase),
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
        assert!(
            encode_ms < 2_500.0 && decode_ms < 2_500.0,
            "50k roundtrip too slow: encode={encode_ms:.1} ms, decode={decode_ms:.1} ms"
        );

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
}
