//! Wave 74H (Issue #1028): One-Click Export Paper Package (`.zip`) API (`cgs-server`).
//!
//! Endpoint:
//! - `POST /api/export/paper-package`: Accepts active object metadata, figure SVG/PNG payload,
//!   tabular measurements, active toolkit/model citations, and Python reproduction script, and
//!   returns a deterministic, standards-compliant ZIP archive containing:
//!   - `README.md`
//!   - `figures/<name>.png` and/or `figures/<name>.svg`
//!   - `tables/table1.tex` (ApJ AASTeX `deluxetable*`)
//!   - `tables/data.csv` (RFC-4180 CSV)
//!   - `reproduce.py`
//!   - `references.bib`
//!   - `provenance.json`

use axum::{
    http::{header, HeaderMap, HeaderValue, StatusCode},
    response::{IntoResponse, Response},
    Json,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::io::{Cursor, Write};
use std::sync::Arc;
use zip::{write::SimpleFileOptions, CompressionMethod, DateTime, ZipWriter};

/// Maximum HTTP body size for `POST /api/export/paper-package` (64 MiB).
pub const MAX_PAPER_PACKAGE_BODY_BYTES: usize = 64 * 1024 * 1024;
const MAX_PAPER_PACKAGE_CONCURRENCY: usize = 2;
const MAX_TABLE_ROWS: usize = 100_000;
const MAX_TABLE_COLUMNS: usize = 512;
const MAX_TABLE_CELLS: usize = 1_000_000;
const MAX_SVG_BYTES: usize = 16 * 1024 * 1024;
const MAX_PNG_B64_BYTES: usize = 48 * 1024 * 1024;
const MAX_CSV_DATA_BYTES: usize = 16 * 1024 * 1024;
const MAX_LATEX_TABLE_BYTES: usize = 4 * 1024 * 1024;
const MAX_REPRODUCE_SCRIPT_BYTES: usize = 1024 * 1024;
const MAX_CITATIONS_BIBTEX_BYTES: usize = 2 * 1024 * 1024;
const MAX_SESSION_METADATA_BYTES: usize = 2 * 1024 * 1024;
const MAX_METADATA_FIELD_BYTES: usize = 1024;
const MAX_TABLE_TITLE_BYTES: usize = 4096;
const MAX_TABLE_COLUMN_NAME_BYTES: usize = 256;
const MAX_ACTIVE_TOOLKITS: usize = 256;
const MAX_TOOLKIT_NAME_BYTES: usize = 128;
const MAX_SESSION_METADATA_DEPTH: usize = 64;
const MAX_PROVENANCE_JSON_BYTES: usize = MAX_SESSION_METADATA_BYTES + 1024 * 1024;
const MIN_PNG_BYTES: usize = 33; // 8-byte signature + 4-byte length + "IHDR" + 13-byte payload + 4-byte CRC
const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

#[derive(Debug)]
enum PackageError {
    BadRequest(String),
    PayloadTooLarge(String),
    Internal(String),
}

impl PackageError {
    fn into_parts(self) -> (StatusCode, String) {
        match self {
            Self::BadRequest(msg) => (StatusCode::BAD_REQUEST, msg),
            Self::PayloadTooLarge(msg) => (StatusCode::PAYLOAD_TOO_LARGE, msg),
            Self::Internal(msg) => (StatusCode::INTERNAL_SERVER_ERROR, msg),
        }
    }

    fn into_message(self) -> String {
        match self {
            Self::BadRequest(msg) | Self::PayloadTooLarge(msg) | Self::Internal(msg) => msg,
        }
    }
}

pub(crate) fn paper_package_export_semaphore() -> &'static Arc<tokio::sync::Semaphore> {
    static SEM: std::sync::OnceLock<Arc<tokio::sync::Semaphore>> = std::sync::OnceLock::new();
    SEM.get_or_init(|| Arc::new(tokio::sync::Semaphore::new(MAX_PAPER_PACKAGE_CONCURRENCY)))
}

/// Pre-body concurrency gate for `POST /api/export/paper-package`.
pub async fn limit_paper_package_concurrency(
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    limit_paper_package_concurrency_with_sem(
        Arc::clone(paper_package_export_semaphore()),
        req,
        next,
    )
    .await
}

async fn limit_paper_package_concurrency_with_sem(
    sem: Arc<tokio::sync::Semaphore>,
    req: axum::extract::Request,
    next: axum::middleware::Next,
) -> Response {
    let permit = match sem.try_acquire_owned() {
        Ok(p) => p,
        Err(_) => {
            return (
                StatusCode::TOO_MANY_REQUESTS,
                Json(serde_json::json!({
                    "error": "Too many concurrent paper package exports in progress; retry shortly"
                })),
            )
                .into_response();
        }
    };
    let resp = next.run(req).await;
    drop(permit);
    resp
}

/// Request payload for `POST /api/export/paper-package`.
#[derive(Debug, Default, Deserialize)]
pub struct PaperPackageRequest {
    #[serde(default)]
    pub object_id: Option<String>,
    #[serde(default, alias = "object_name", alias = "label")]
    pub galaxy_label: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub b_kpc: Option<f64>,
    #[serde(default)]
    pub r_vir_kpc: Option<f64>,
    #[serde(default)]
    pub active_field: Option<String>,
    #[serde(default)]
    pub active_tab: Option<String>,
    #[serde(default)]
    pub theme: Option<String>,
    /// Optional raw SVG markup (`<svg ...>...</svg>`).
    #[serde(default)]
    pub figure_svg: Option<String>,
    /// Optional base64-encoded PNG bytes (raw base64 or `data:image/png;base64,...`).
    #[serde(default)]
    pub figure_png_b64: Option<String>,
    /// Optional base filename for figures inside `figures/` (defaults to `"figure1"`).
    #[serde(default)]
    pub figure_filename: Option<String>,
    /// Optional caption for `tables/table1.tex`.
    #[serde(default)]
    pub table_title: Option<String>,
    /// Optional ordered column names for `tables/data.csv` and `tables/table1.tex`.
    #[serde(default)]
    pub table_columns: Option<Vec<String>>,
    /// Tabular measurements to serialize into CSV and ApJ `deluxetable*`.
    #[serde(default)]
    pub table_rows: Option<Vec<Map<String, Value>>>,
    /// Optional pre-formatted RFC-4180 CSV override.
    #[serde(default)]
    pub csv_data: Option<String>,
    /// Optional pre-formatted ApJ `deluxetable*` LaTeX override.
    #[serde(default)]
    pub latex_table: Option<String>,
    /// Optional BibTeX entries for active object, simulation, and atomic data.
    #[serde(default)]
    pub citations_bibtex: Option<String>,
    /// Optional list of active analysis toolkits/models used in this session.
    #[serde(default)]
    pub active_toolkits: Option<Vec<String>>,
    /// Optional reproducible Python script (`reproduce.py`).
    #[serde(default)]
    pub reproduce_script: Option<String>,
    /// Optional serialized workstation session metadata stored in `provenance.json`.
    #[serde(default)]
    pub session_metadata: Option<Value>,
    /// Optional ISO-8601 UTC timestamp string (omitted by default for byte-identical determinism).
    #[serde(default)]
    pub created_utc: Option<String>,
}

#[derive(Debug, Serialize)]
struct ProvenanceFileEntry {
    path: String,
    bytes: usize,
    crc32: String,
}

#[derive(Debug, Serialize)]
struct ProvenanceObject {
    object_id: String,
    galaxy_label: String,
    scale: String,
    suite: String,
    redshift: f64,
    #[serde(skip_serializing_if = "Option::is_none")]
    b_kpc: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    r_vir_kpc: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_field: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    active_tab: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    theme: Option<String>,
}

#[derive(Debug, Serialize)]
struct PaperPackageProvenance {
    schema: &'static str,
    halosight_version: &'static str,
    deterministic_zip: bool,
    created_utc: String,
    object: ProvenanceObject,
    active_toolkits: Vec<String>,
    figure_files: Vec<String>,
    table_columns: Vec<String>,
    table_row_count: usize,
    #[serde(skip_serializing_if = "Option::is_none")]
    session_metadata: Option<Value>,
    files: Vec<ProvenanceFileEntry>,
}

fn sanitize_slug(raw: &str, fallback: &str) -> String {
    let mut out = String::with_capacity(raw.len().min(48));
    let mut prev_dash = false;
    for ch in raw.trim().chars() {
        let lower = ch.to_ascii_lowercase();
        if lower.is_ascii_alphanumeric() {
            out.push(lower);
            prev_dash = false;
        } else if !prev_dash && !out.is_empty() {
            out.push('-');
            prev_dash = true;
        }
        if out.len() >= 48 {
            break;
        }
    }
    let trimmed = out.trim_matches('-');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Zero-dependency RFC 4648 base64 decoder (tolerates optional ASCII whitespace).
fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let cleaned: Vec<u8> = input
        .bytes()
        .filter(|b| !matches!(b, b' ' | b'\n' | b'\r' | b'\t'))
        .collect();
    if cleaned.is_empty() || !cleaned.len().is_multiple_of(4) {
        return Err(format!(
            "Invalid base64 payload length {} (must be non-empty multiple of 4)",
            cleaned.len()
        ));
    }

    let chunks = cleaned.as_chunks::<4>().0;
    let last_idx = chunks.len() - 1;
    let mut out = Vec::with_capacity(chunks.len() * 3);
    for (chunk_idx, chunk) in chunks.iter().enumerate() {
        let mut vals = [0u8; 4];
        let mut pad = 0usize;
        for (i, &c) in chunk.iter().enumerate() {
            vals[i] = match c {
                b'A'..=b'Z' => c - b'A',
                b'a'..=b'z' => c - b'a' + 26,
                b'0'..=b'9' => c - b'0' + 52,
                b'+' => 62,
                b'/' => 63,
                b'=' => {
                    if chunk_idx != last_idx || i < 2 || (i == 2 && chunk[3] != b'=') {
                        return Err("Misplaced base64 padding '='".to_string());
                    }
                    pad += 1;
                    0
                }
                _ => return Err(format!("Invalid base64 character byte 0x{c:02x}")),
            };
        }
        out.push((vals[0] << 2) | (vals[1] >> 4));
        if pad < 2 {
            out.push((vals[1] << 4) | (vals[2] >> 2));
        }
        if pad < 1 {
            out.push((vals[2] << 6) | vals[3]);
        }
    }
    Ok(out)
}

fn strip_png_data_url_prefix(raw: &str) -> &str {
    const PREFIX: &str = "data:image/png;base64,";
    if raw.len() >= PREFIX.len()
        && raw.is_char_boundary(PREFIX.len())
        && raw[..PREFIX.len()].eq_ignore_ascii_case(PREFIX)
    {
        &raw[PREFIX.len()..]
    } else {
        raw
    }
}

fn is_valid_png_header(decoded: &[u8]) -> bool {
    decoded.len() >= MIN_PNG_BYTES
        && decoded[..PNG_MAGIC.len()] == PNG_MAGIC
        && decoded[8..12] == [0, 0, 0, 13]
        && &decoded[12..16] == b"IHDR"
}

fn skip_doctype(rest: &str) -> Option<&str> {
    // Caller verified `rest` starts with `<!doctype` (ASCII case-insensitive, 9 bytes).
    let bytes = rest.as_bytes();
    let mut i = 9usize;
    let mut bracket_depth = 0usize;
    let mut in_quote: Option<u8> = None;

    while i < bytes.len() {
        let b = bytes[i];
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
            i += 1;
            continue;
        }
        if bracket_depth > 0 && bytes[i..].starts_with(b"<!--") {
            let after_comment = &rest[i + 4..];
            let end = after_comment.find("-->")?;
            i += 4 + end + 3;
            continue;
        }
        if bracket_depth > 0 && bytes[i..].starts_with(b"<?") {
            let after_pi = &rest[i + 2..];
            let end = after_pi.find("?>")?;
            i += 2 + end + 2;
            continue;
        }
        match b {
            b'"' | b'\'' => in_quote = Some(b),
            b'[' => bracket_depth += 1,
            b']' => {
                if bracket_depth == 0 {
                    return None;
                }
                bracket_depth -= 1;
            }
            b'>' if bracket_depth == 0 => return Some(&rest[i + 1..]),
            _ => {}
        }
        i += 1;
    }
    None
}

fn find_svg_open_tag_end(after_tag: &str) -> Option<usize> {
    let bytes = after_tag.as_bytes();
    let mut in_quote: Option<u8> = None;
    for (i, &b) in bytes.iter().enumerate() {
        if let Some(q) = in_quote {
            if b == q {
                in_quote = None;
            }
            continue;
        }
        match b {
            b'"' | b'\'' => in_quote = Some(b),
            b'>' => return Some(i),
            _ => {}
        }
    }
    None
}

fn has_svg_root(raw: &str) -> bool {
    if raw.contains('\0') {
        return false;
    }
    let mut rest = raw.trim_start_matches('\u{feff}');
    loop {
        rest = rest.trim_start();
        if let Some(after) = rest.strip_prefix("<?") {
            let Some(end) = after.find("?>") else {
                return false;
            };
            rest = &after[end + 2..];
        } else if let Some(after) = rest.strip_prefix("<!--") {
            let Some(end) = after.find("-->") else {
                return false;
            };
            rest = &after[end + 3..];
        } else if rest.len() >= 9
            && rest.is_char_boundary(9)
            && rest[..9].eq_ignore_ascii_case("<!doctype")
        {
            let Some(after) = skip_doctype(rest) else {
                return false;
            };
            rest = after;
        } else {
            break;
        }
    }
    let Some(after_tag) = rest.strip_prefix("<svg") else {
        return false;
    };
    let Some(next) = after_tag.chars().next() else {
        return false;
    };
    if !(next.is_ascii_whitespace() || next == '>' || after_tag.starts_with("/>")) {
        return false;
    }
    let Some(open_end) = find_svg_open_tag_end(after_tag) else {
        return false;
    };
    if open_end > 0 && after_tag.as_bytes()[open_end - 1] == b'/' {
        return true;
    }
    after_tag[open_end + 1..].contains("</svg>")
}

fn validate_zip_entry_path(path: &str) -> Result<(), PackageError> {
    if path.is_empty()
        || path.starts_with('/')
        || path.starts_with('\\')
        || path.contains(['\\', '\0', ':'])
        || path.chars().any(char::is_control)
    {
        return Err(PackageError::BadRequest(format!(
            "Invalid ZIP entry path '{path}'"
        )));
    }
    for segment in path.split('/') {
        if segment.is_empty() || segment == "." || segment == ".." {
            return Err(PackageError::BadRequest(format!(
                "Unsafe ZIP entry path '{path}'"
            )));
        }
    }
    Ok(())
}

fn single_line_sanitized(raw: &str) -> String {
    raw.chars()
        .map(|c| if c == '\r' || c == '\n' || c.is_control() { ' ' } else { c })
        .collect()
}

fn sanitize_metadata_field(
    raw: Option<String>,
    field: &str,
    max_bytes: usize,
) -> Result<Option<String>, PackageError> {
    let Some(value) = raw else {
        return Ok(None);
    };
    let trimmed = value.trim();
    if trimmed.is_empty() {
        return Ok(None);
    }
    if trimmed.len() > max_bytes {
        return Err(PackageError::PayloadTooLarge(format!(
            "{field} exceeds maximum allowed length ({} > {max_bytes} bytes)",
            trimmed.len()
        )));
    }
    Ok(Some(trimmed.to_string()))
}

fn check_json_depth(val: &Value, max_depth: usize) -> Result<(), PackageError> {
    let mut stack = vec![(val, 0usize)];
    while let Some((node, depth)) = stack.pop() {
        if depth > max_depth {
            return Err(PackageError::BadRequest(format!(
                "session_metadata exceeds maximum nesting depth ({max_depth})"
            )));
        }
        match node {
            Value::Array(items) => {
                for item in items {
                    stack.push((item, depth + 1));
                }
            }
            Value::Object(map) => {
                for v in map.values() {
                    stack.push((v, depth + 1));
                }
            }
            _ => {}
        }
    }
    Ok(())
}

fn crc32_ieee(bytes: &[u8]) -> u32 {
    let mut crc: u32 = 0xFFFF_FFFF;
    for &b in bytes {
        crc ^= u32::from(b);
        for _ in 0..8 {
            let mask = (crc & 1).wrapping_neg();
            crc = (crc >> 1) ^ (0xEDB8_8320 & mask);
        }
    }
    !crc
}

fn escape_xml(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for ch in raw.chars() {
        match ch {
            '&' => out.push_str("&amp;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&apos;"),
            c if c < '\x20' && !matches!(c, '\t' | '\n' | '\r') => {}
            _ => out.push(ch),
        }
    }
    out
}

fn escape_latex_into(out: &mut String, raw: &str, max_bytes: usize) -> Result<(), PackageError> {
    for ch in raw.chars() {
        let piece = match ch {
            '\\' => "\\textbackslash{}",
            '{' => "\\{",
            '}' => "\\}",
            '$' => "\\$",
            '&' => "\\&",
            '#' => "\\#",
            '%' => "\\%",
            '_' => "\\_",
            '^' => "\\textasciicircum{}",
            '~' => "\\textasciitilde{}",
            '\n' | '\r' => " ",
            c if c.is_control() => " ",
            _ => {
                if out.len() + ch.len_utf8() > max_bytes {
                    return Err(PackageError::PayloadTooLarge(format!(
                        "generated latex_table exceeds maximum allowed length ({max_bytes} bytes)"
                    )));
                }
                out.push(ch);
                continue;
            }
        };
        if out.len() + piece.len() > max_bytes {
            return Err(PackageError::PayloadTooLarge(format!(
                "generated latex_table exceeds maximum allowed length ({max_bytes} bytes)"
            )));
        }
        out.push_str(piece);
    }
    Ok(())
}

fn escape_latex_bounded(raw: &str, max_bytes: usize) -> Result<String, PackageError> {
    let mut out = String::with_capacity(raw.len().min(max_bytes).saturating_add(8).min(max_bytes));
    escape_latex_into(&mut out, raw, max_bytes)?;
    Ok(out)
}

fn escape_csv_cell(raw: &str) -> String {
    let needs_quotes = raw.contains([',', '"', '\n', '\r']);
    if !needs_quotes {
        return raw.to_string();
    }
    let escaped = raw.replace('"', "\"\"");
    format!("\"{escaped}\"")
}

/// CSV cell: numbers keep serde_json's shortest round-trip form, so `data.csv` is lossless.
fn json_cell_to_string(val: &Value) -> String {
    match val {
        Value::Null => String::new(),
        Value::Bool(b) => b.to_string(),
        Value::Number(n) => n.to_string(),
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

fn trim_decimal_zeros(s: &str) -> &str {
    if s.contains('.') {
        s.trim_end_matches('0').trim_end_matches('.')
    } else {
        s
    }
}

/// TeX display value: in [1e-3, 1e5) at least 4 significant figures and at least the 4 decimals
/// the table used before (trailing zeros trimmed), so b, angles and velocities keep their digits;
/// `$m\times10^{e}$` with 4 significant figures outside that range.
/// Display only: the full-precision value stays in `tables/data.csv`.
fn tex_number(f: f64) -> String {
    if f == 0.0 {
        return "0".to_string();
    }
    let exp = f.abs().log10().floor() as i32;
    if (-3..5).contains(&exp) {
        let prec = (3 - exp).max(4) as usize;
        trim_decimal_zeros(&format!("{f:.prec$}")).to_string()
    } else {
        let sci = format!("{f:.3e}");
        let (mantissa, e) = sci.split_once('e').unwrap_or((sci.as_str(), "0"));
        format!("${}\\times10^{{{e}}}$", trim_decimal_zeros(mantissa))
    }
}

/// TeX cell: non-integer numbers go through [`tex_number`], everything else is escaped text.
fn json_cell_to_tex(val: &Value, max_bytes: usize) -> Result<String, PackageError> {
    match val {
        Value::Number(n) if !(n.is_i64() || n.is_u64()) => match n.as_f64() {
            Some(f) if f.is_finite() => {
                let s = tex_number(f);
                if s.len() > max_bytes {
                    Err(PackageError::PayloadTooLarge(format!(
                        "generated latex_table exceeds maximum allowed length ({max_bytes} bytes)"
                    )))
                } else {
                    Ok(s)
                }
            }
            _ => escape_latex_bounded(&n.to_string(), max_bytes),
        },
        other => escape_latex_bounded(&json_cell_to_string(other), max_bytes),
    }
}

fn resolve_table_columns(
    explicit_cols: Option<&[String]>,
    rows: &[Map<String, Value>],
) -> Result<Vec<String>, PackageError> {
    if let Some(cols) = explicit_cols {
        if cols.len() > MAX_TABLE_COLUMNS {
            return Err(PackageError::PayloadTooLarge(format!(
                "table_columns exceeds maximum allowed size ({} > {MAX_TABLE_COLUMNS})",
                cols.len()
            )));
        }
        let mut filtered = Vec::with_capacity(cols.len());
        for c in cols {
            let trimmed = c.trim();
            if trimmed.is_empty() {
                continue;
            }
            if trimmed.len() > MAX_TABLE_COLUMN_NAME_BYTES {
                return Err(PackageError::PayloadTooLarge(format!(
                    "table_columns entry exceeds maximum allowed length ({} > {MAX_TABLE_COLUMN_NAME_BYTES} bytes)",
                    trimmed.len()
                )));
            }
            filtered.push(trimmed.to_string());
        }
        if !filtered.is_empty() {
            return Ok(filtered);
        }
    }

    let mut seen = BTreeSet::new();
    for row in rows {
        for key in row.keys() {
            if !seen.contains(key) {
                if seen.len() >= MAX_TABLE_COLUMNS {
                    return Err(PackageError::PayloadTooLarge(format!(
                        "inferred table columns exceed maximum allowed size (> {MAX_TABLE_COLUMNS})"
                    )));
                }
                if key.len() > MAX_TABLE_COLUMN_NAME_BYTES {
                    return Err(PackageError::PayloadTooLarge(format!(
                        "inferred table column exceeds maximum allowed length ({} > {MAX_TABLE_COLUMN_NAME_BYTES} bytes)",
                        key.len()
                    )));
                }
                seen.insert(key.clone());
            }
        }
    }
    Ok(seen.into_iter().collect())
}

fn build_csv(
    columns: &[String],
    rows: &[Map<String, Value>],
    obj: &ProvenanceObject,
) -> Result<String, PackageError> {
    if columns.is_empty() || rows.is_empty() {
        let mut lines = vec!["parameter,value".to_string()];
        lines.push(format!("object_id,{}", escape_csv_cell(&obj.object_id)));
        lines.push(format!("galaxy_label,{}", escape_csv_cell(&obj.galaxy_label)));
        lines.push(format!("scale,{}", escape_csv_cell(&obj.scale)));
        lines.push(format!("suite,{}", escape_csv_cell(&obj.suite)));
        lines.push(format!("redshift,{}", obj.redshift));
        if let Some(b) = obj.b_kpc {
            lines.push(format!("b_kpc,{b}"));
        }
        if let Some(rv) = obj.r_vir_kpc {
            lines.push(format!("r_vir_kpc,{rv}"));
        }
        let out = format!("{}\r\n", lines.join("\r\n"));
        if out.len() > MAX_CSV_DATA_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            )));
        }
        return Ok(out);
    }

    let total_cells = rows.len().saturating_mul(columns.len());
    if total_cells > MAX_TABLE_CELLS {
        return Err(PackageError::PayloadTooLarge(format!(
            "table_rows x table_columns exceeds maximum allowed cells ({total_cells} > {MAX_TABLE_CELLS})"
        )));
    }

    let mut out = String::new();
    for (idx, col) in columns.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str(&escape_csv_cell(col));
        if out.len() > MAX_CSV_DATA_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            )));
        }
    }
    out.push_str("\r\n");

    for row in rows {
        for (idx, col) in columns.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            if let Some(val) = row.get(col) {
                let raw = json_cell_to_string(val);
                out.push_str(&escape_csv_cell(&raw));
            }
            if out.len() > MAX_CSV_DATA_BYTES {
                return Err(PackageError::PayloadTooLarge(format!(
                    "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
                )));
            }
        }
        out.push_str("\r\n");
        if out.len() > MAX_CSV_DATA_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            )));
        }
    }
    Ok(out)
}

fn build_apj_deluxetable(
    title: &str,
    columns: &[String],
    rows: &[Map<String, Value>],
    obj: &ProvenanceObject,
) -> Result<String, PackageError> {
    let caption = escape_latex_bounded(title, MAX_LATEX_TABLE_BYTES)?;
    let label_slug = sanitize_slug(&obj.object_id, "halosight");

    if columns.is_empty() || rows.is_empty() {
        let mut body_rows = vec![
            format!("Object ID & {} \\\\", escape_latex_bounded(&obj.object_id, MAX_LATEX_TABLE_BYTES)?),
            format!("Galaxy / Target & {} \\\\", escape_latex_bounded(&obj.galaxy_label, MAX_LATEX_TABLE_BYTES)?),
            format!("Astrophysical Scale & {} \\\\", escape_latex_bounded(&obj.scale, MAX_LATEX_TABLE_BYTES)?),
            format!("Simulation / Survey Suite & {} \\\\", escape_latex_bounded(&obj.suite, MAX_LATEX_TABLE_BYTES)?),
            format!("Redshift ($z$) & {:.4} \\\\", obj.redshift),
        ];
        if let Some(b) = obj.b_kpc {
            body_rows.push(format!("Impact Parameter ($b$, kpc) & {b:.2} \\\\"));
        }
        if let Some(rv) = obj.r_vir_kpc {
            body_rows.push(format!("Virial Radius ($R_{{200c}}$, kpc) & {rv:.1} \\\\"));
        }
        let tex = format!(
            "\\begin{{deluxetable*}}{{lr}}\n\
\\tabletypesize{{\\footnotesize}}\n\
\\tablewidth{{0pt}}\n\
\\tablecaption{{{caption}\\label{{tab:{label_slug}}}}}\n\
\\tablehead{{\\colhead{{Parameter}} & \\colhead{{Value}}}}\n\
\\startdata\n\
{}\n\
\\enddata\n\
\\tablecomments{{Generated automatically by HaloSight Paper Package Exporter. Full tabular archive is provided in \\texttt{{tables/data.csv}}.}}\n\
\\end{{deluxetable*}}\n",
            body_rows.join("\n")
        );
        if tex.len() > MAX_LATEX_TABLE_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "generated latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
            )));
        }
        return Ok(tex);
    }

    // Cap LaTeX display columns to 8 so the deluxetable compiles cleanly on an ApJ two-column page,
    // while keeping all columns intact in tables/data.csv.
    let display_cols: Vec<&String> = columns.iter().take(8).collect();
    let col_spec = format!("l{}", "r".repeat(display_cols.len().saturating_sub(1)));
    let mut running_bytes = caption.len();
    let mut col_head_parts = Vec::with_capacity(display_cols.len());
    for c in &display_cols {
        let escaped = escape_latex_bounded(c, MAX_LATEX_TABLE_BYTES.saturating_sub(running_bytes))?;
        running_bytes = running_bytes.saturating_add(escaped.len() + 14);
        col_head_parts.push(format!("\\colhead{{{escaped}}}"));
    }
    let col_heads = col_head_parts.join(" & ");

    let max_tex_rows = 50usize;
    let mut data_lines = Vec::with_capacity(rows.len().min(max_tex_rows));
    for row in rows.iter().take(max_tex_rows) {
        let mut cells = Vec::with_capacity(display_cols.len());
        for c in &display_cols {
            let remaining = MAX_LATEX_TABLE_BYTES.saturating_sub(running_bytes);
            let cell = match row.get(*c) {
                Some(val) => {
                    let rendered = json_cell_to_tex(val, remaining)?;
                    if rendered.is_empty() {
                        "\\nodata".to_string()
                    } else {
                        rendered
                    }
                }
                None => "\\nodata".to_string(),
            };
            running_bytes = running_bytes.saturating_add(cell.len() + 4);
            if running_bytes > MAX_LATEX_TABLE_BYTES {
                return Err(PackageError::PayloadTooLarge(format!(
                    "generated latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
                )));
            }
            cells.push(cell);
        }
        data_lines.push(format!("{} \\\\", cells.join(" & ")));
    }

    let truncation_note = if rows.len() > max_tex_rows || columns.len() > display_cols.len() {
        format!(
            " Showing first {} of {} rows and {} of {} columns; complete machine-readable table is in \\texttt{{tables/data.csv}}.",
            rows.len().min(max_tex_rows),
            rows.len(),
            display_cols.len(),
            columns.len()
        )
    } else {
        " Complete machine-readable table is provided in \\texttt{tables/data.csv}.".to_string()
    };

    let tex = format!(
        "\\begin{{deluxetable*}}{{{col_spec}}}\n\
\\tabletypesize{{\\footnotesize}}\n\
\\tablewidth{{0pt}}\n\
\\tablecaption{{{caption}\\label{{tab:{label_slug}}}}}\n\
\\tablehead{{{col_heads}}}\n\
\\startdata\n\
{}\n\
\\enddata\n\
\\tablecomments{{Generated by HaloSight Paper Package Exporter for {} ({}, {}).{truncation_note}}}\n\
\\end{{deluxetable*}}\n",
        data_lines.join("\n"),
        escape_latex_bounded(&obj.galaxy_label, MAX_LATEX_TABLE_BYTES)?,
        escape_latex_bounded(&obj.suite, MAX_LATEX_TABLE_BYTES)?,
        escape_latex_bounded(&obj.scale, MAX_LATEX_TABLE_BYTES)?,
    );
    if tex.len() > MAX_LATEX_TABLE_BYTES {
        return Err(PackageError::PayloadTooLarge(format!(
            "generated latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
        )));
    }
    Ok(tex)
}

fn build_fallback_svg(obj: &ProvenanceObject) -> String {
    let title = escape_xml(&obj.galaxy_label);
    let subtitle = escape_xml(&format!(
        "{} | {} | z = {:.3}",
        obj.suite, obj.scale, obj.redshift
    ));
    let meta = escape_xml(&format!(
        "Object: {} | HaloSight v{}",
        obj.object_id,
        env!("CARGO_PKG_VERSION")
    ));
    format!(
        "<svg xmlns=\"http://www.w3.org/2000/svg\" viewBox=\"0 0 960 540\" width=\"960\" height=\"540\">\n\
  <rect width=\"960\" height=\"540\" fill=\"#ffffff\"/>\n\
  <rect x=\"24\" y=\"24\" width=\"912\" height=\"492\" rx=\"8\" fill=\"#f8fafc\" stroke=\"#cbd5e1\" stroke-width=\"1.5\"/>\n\
  <text x=\"48\" y=\"78\" font-family=\"Helvetica, Arial, sans-serif\" font-size=\"24\" font-weight=\"700\" fill=\"#0f172a\">{title}</text>\n\
  <text x=\"48\" y=\"108\" font-family=\"monospace\" font-size=\"14\" fill=\"#334155\">{subtitle}</text>\n\
  <line x1=\"48\" y1=\"128\" x2=\"912\" y2=\"128\" stroke=\"#cbd5e1\" stroke-width=\"1\"/>\n\
  <text x=\"480\" y=\"280\" text-anchor=\"middle\" font-family=\"Helvetica, Arial, sans-serif\" font-size=\"16\" fill=\"#475569\">HaloSight Reproducible Figure Vector Summary</text>\n\
  <text x=\"48\" y=\"490\" font-family=\"monospace\" font-size=\"12\" fill=\"#64748b\">{meta}</text>\n\
</svg>\n"
    )
}

/// Python literal for an optional recorded number (`None` when the package did not record it).
fn py_opt_f64(v: Option<f64>) -> String {
    v.filter(|x| x.is_finite())
        .map_or_else(|| "None".to_string(), |x| format!("{x:?}"))
}

/// Server-side `reproduce.py` used when the client sends none. Every recorded value is a
/// JSON-encoded literal (a valid Python string literal), and nothing unrecorded is invented.
fn build_default_reproduce_script(obj: &ProvenanceObject, redshift: Option<f64>) -> String {
    let lit = |s: &str| serde_json::to_string(s).unwrap_or_else(|_| "\"\"".to_string());
    let lines = [
        "#!/usr/bin/env python3".to_string(),
        "\"\"\"Re-cast the sightline recorded in this HaloSight paper package.\"\"\"".to_string(),
        "import os".to_string(),
        String::new(),
        "from cgs_client import CgsClient".to_string(),
        String::new(),
        "# Values recorded in this package. None means the package did not record it.".to_string(),
        format!("OBJECT_ID = {}", lit(&obj.object_id)),
        format!("LABEL = {}", lit(&obj.galaxy_label)),
        format!("SCALE = {}", lit(&obj.scale)),
        format!("SUITE = {}", lit(&obj.suite)),
        format!("REDSHIFT = {}", py_opt_f64(redshift)),
        format!("IMPACT_B_KPC = {}", py_opt_f64(obj.b_kpc)),
        format!("R_VIR_KPC = {}", py_opt_f64(obj.r_vir_kpc)),
        "# Instrument: None gives the unconvolved, noiseless spectrum. Set your own R and S/N.".to_string(),
        "RESOLVING_POWER = None".to_string(),
        "SNR = None".to_string(),
        "# Sightline estimator: None is the server default (auto); kernel and nearest_cell are the others.".to_string(),
        "ESTIMATOR = None".to_string(),
        "# Turbulent broadening added to the thermal line widths [km/s]; 0 adds none.".to_string(),
        format!("B_TURB_KMS = {:?}", cgs_core::voigt::DEFAULT_B_TURB_KMS),
        String::new(),
        "BASE_URL = os.environ.get(\"HALOSIGHT_URL\", \"http://127.0.0.1:8790\")".to_string(),
        String::new(),
        String::new(),
        "def main() -> None:".to_string(),
        "    if IMPACT_B_KPC is None or R_VIR_KPC is None:".to_string(),
        "        raise SystemExit(\"Sightline geometry was not recorded; set IMPACT_B_KPC and R_VIR_KPC.\")".to_string(),
        "    # Chord through +-1.25 R_vir at impact parameter b along +x; edit if you used another.".to_string(),
        "    half_len = 1.25 * R_VIR_KPC".to_string(),
        "    with CgsClient(BASE_URL) as cgs:".to_string(),
        "        ray = cgs.cast_ray(".to_string(),
        "            object_id=OBJECT_ID or None,".to_string(),
        "            scale=SCALE or None,".to_string(),
        "            suite=SUITE or None,".to_string(),
        "            origin_kpc=[-half_len, IMPACT_B_KPC, 0.0],".to_string(),
        "            direction=[1.0, 0.0, 0.0],".to_string(),
        "            length_kpc=2.0 * half_len,".to_string(),
        "            redshift=REDSHIFT,".to_string(),
        "            resolving_power=RESOLVING_POWER,".to_string(),
        "            snr=SNR,".to_string(),
        "            estimator=ESTIMATOR,".to_string(),
        "            b_turb_kms=B_TURB_KMS,".to_string(),
        "        )".to_string(),
        "        for spec in ray.get(\"spectra\", []):".to_string(),
        "            print(spec.get(\"label\"), spec.get(\"log10_n_cm2\"), spec.get(\"ew_angstrom\"))".to_string(),
        String::new(),
        String::new(),
        "if __name__ == \"__main__\":".to_string(),
        "    main()".to_string(),
    ];
    lines.join("\n") + "\n"
}

fn build_default_bibtex(obj: &ProvenanceObject, toolkits: &[String]) -> String {
    let mut out = String::from(concat!(
        "@software{HaloSight2026,\n\
  author  = {Singh, Tanmay},\n\
  title   = {{HaloSight: Multi-Scale Astrophysical Gas, Spectroscopy, and Simulation Workstation}},\n\
  year    = {2026},\n\
  version = {",
        env!("CARGO_PKG_VERSION"),
        "},\n\
  url     = {https://github.com/tanmay-starslab/halosight}\n\
}\n\n\
@article{Ferland2017,\n\
  author  = {Ferland, G. J. and Chatzikos, M. and Guzm{\\'a}n, F. and others},\n\
  title   = {{The 2017 Release Cloudy}},\n\
  journal = {\\rmxaa},\n\
  year    = {2017},\n\
  volume  = {53},\n\
  pages   = {385--438}\n\
}\n",
    ));
    if !toolkits.is_empty() {
        let safe_label = single_line_sanitized(&obj.galaxy_label);
        let safe_suite = single_line_sanitized(&obj.suite);
        let safe_toolkits: Vec<String> = toolkits
            .iter()
            .map(|t| single_line_sanitized(t))
            .collect();
        out.push_str(&format!(
            "\n% Active toolkits/models recorded for {} ({}): {}\n",
            safe_label,
            safe_suite,
            safe_toolkits.join(", ")
        ));
    }
    out
}

fn build_readme(
    obj: &ProvenanceObject,
    figure_files: &[String],
    table_row_count: usize,
    toolkits: &[String],
) -> String {
    let fig_list = figure_files
        .iter()
        .map(|f| format!("- `{f}`"))
        .collect::<Vec<_>>()
        .join("\n");
    let tk_section = if toolkits.is_empty() {
        "None recorded".to_string()
    } else {
        toolkits
            .iter()
            .map(|t| single_line_sanitized(t))
            .collect::<Vec<_>>()
            .join(", ")
    };
    let label = single_line_sanitized(&obj.galaxy_label);
    let oid = single_line_sanitized(&obj.object_id).replace('`', "'");
    let scale = single_line_sanitized(&obj.scale);
    let suite = single_line_sanitized(&obj.suite);
    format!(
        "# HaloSight Reproducible Paper Package\n\n\
- **Object:** {label} (`{oid}`)\n\
- **Scale:** {scale}\n\
- **Suite:** {suite}\n\
- **Redshift:** `z = {z:.4}`\n\
- **Active Toolkits / Models:** {tk_section}\n\
- **Tabular Measurements:** {table_row_count} rows\n\n\
## Package Contents\n\n\
{fig_list}\n\
- `tables/table1.tex` — Publication-ready ApJ AASTeX `deluxetable*`\n\
- `tables/data.csv` — Machine-readable RFC-4180 CSV measurement table\n\
- `reproduce.py` — Standalone `cgs_client` Python reproduction script\n\
- `references.bib` — BibTeX citations for software, atomic data, and simulation suites\n\
- `provenance.json` — Deterministic archive manifest with byte lengths and IEEE CRC32 checksums\n\n\
## Quick Reproduction\n\n\
```bash\n\
python3 reproduce.py\n\
```\n",
        z = obj.redshift,
    )
}

fn canonicalize_json(val: Value) -> Value {
    match val {
        Value::Object(map) => {
            let mut sorted = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k, canonicalize_json(v));
            }
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k, v);
            }
            Value::Object(out)
        }
        Value::Array(items) => Value::Array(items.into_iter().map(canonicalize_json).collect()),
        other => other,
    }
}

/// Build a deterministic ZIP archive for a `PaperPackageRequest`.
pub fn build_paper_package_zip(req: PaperPackageRequest) -> Result<(Vec<u8>, String, usize, usize), String> {
    build_paper_package_zip_inner(req).map_err(PackageError::into_message)
}

fn build_paper_package_zip_inner(
    req: PaperPackageRequest,
) -> Result<(Vec<u8>, String, usize, usize), PackageError> {
    let galaxy_label = sanitize_metadata_field(
        req.galaxy_label,
        "galaxy_label",
        MAX_METADATA_FIELD_BYTES,
    )?
    .unwrap_or_else(|| "HaloSight Target".to_string());
    let object_id = sanitize_metadata_field(req.object_id, "object_id", MAX_METADATA_FIELD_BYTES)?
        .unwrap_or_else(|| sanitize_slug(&galaxy_label, "target"));
    let scale = sanitize_metadata_field(req.scale, "scale", MAX_METADATA_FIELD_BYTES)?
        .unwrap_or_else(|| "CGM".to_string());
    let suite = sanitize_metadata_field(req.suite, "suite", MAX_METADATA_FIELD_BYTES)?
        .unwrap_or_else(|| "HaloSight".to_string());
    let req_redshift = req.redshift.filter(|z| z.is_finite());
    let redshift = req_redshift.unwrap_or(0.0);

    let obj = ProvenanceObject {
        object_id: object_id.clone(),
        galaxy_label: galaxy_label.clone(),
        scale,
        suite,
        redshift,
        b_kpc: req.b_kpc.filter(|v| v.is_finite()),
        r_vir_kpc: req.r_vir_kpc.filter(|v| v.is_finite()),
        active_field: sanitize_metadata_field(
            req.active_field,
            "active_field",
            MAX_METADATA_FIELD_BYTES,
        )?,
        active_tab: sanitize_metadata_field(
            req.active_tab,
            "active_tab",
            MAX_METADATA_FIELD_BYTES,
        )?,
        theme: sanitize_metadata_field(req.theme, "theme", MAX_METADATA_FIELD_BYTES)?,
    };

    let created_utc = sanitize_metadata_field(
        req.created_utc,
        "created_utc",
        MAX_METADATA_FIELD_BYTES,
    )?
    .unwrap_or_else(|| "deterministic".to_string());
    let raw_figure_filename = sanitize_metadata_field(
        req.figure_filename,
        "figure_filename",
        MAX_METADATA_FIELD_BYTES,
    )?;
    let table_title = sanitize_metadata_field(
        req.table_title,
        "table_title",
        MAX_TABLE_TITLE_BYTES,
    )?
    .unwrap_or_else(|| format!("HaloSight Measurements for {}", obj.galaxy_label));

    let rows = req.table_rows.unwrap_or_default();
    if rows.len() > MAX_TABLE_ROWS {
        return Err(PackageError::PayloadTooLarge(format!(
            "table_rows exceeds maximum allowed size ({} > {MAX_TABLE_ROWS})",
            rows.len()
        )));
    }

    let columns = resolve_table_columns(req.table_columns.as_deref(), &rows)?;
    let total_cells = rows.len().saturating_mul(columns.len());
    if total_cells > MAX_TABLE_CELLS {
        return Err(PackageError::PayloadTooLarge(format!(
            "table_rows x table_columns exceeds maximum allowed cells ({total_cells} > {MAX_TABLE_CELLS})"
        )));
    }

    let raw_toolkits = req.active_toolkits.unwrap_or_default();
    if raw_toolkits.len() > MAX_ACTIVE_TOOLKITS {
        return Err(PackageError::PayloadTooLarge(format!(
            "active_toolkits exceeds maximum allowed size ({} > {MAX_ACTIVE_TOOLKITS})",
            raw_toolkits.len()
        )));
    }
    let mut toolkit_set = BTreeSet::new();
    for tk in raw_toolkits {
        let trimmed = tk.trim();
        if trimmed.is_empty() {
            continue;
        }
        if trimmed.len() > MAX_TOOLKIT_NAME_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "active_toolkits entry exceeds maximum allowed length ({} > {MAX_TOOLKIT_NAME_BYTES} bytes)",
                trimmed.len()
            )));
        }
        toolkit_set.insert(trimmed.to_string());
    }
    let active_toolkits: Vec<String> = toolkit_set.into_iter().collect();

    if let Some(ref csv) = req.csv_data {
        if csv.len() > MAX_CSV_DATA_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "csv_data exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            )));
        }
    }
    if let Some(ref latex) = req.latex_table {
        if latex.len() > MAX_LATEX_TABLE_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
            )));
        }
    }
    if let Some(ref script) = req.reproduce_script {
        if script.len() > MAX_REPRODUCE_SCRIPT_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "reproduce_script exceeds maximum allowed length ({MAX_REPRODUCE_SCRIPT_BYTES} bytes)"
            )));
        }
    }
    if let Some(ref bib) = req.citations_bibtex {
        if bib.len() > MAX_CITATIONS_BIBTEX_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "citations_bibtex exceeds maximum allowed length ({MAX_CITATIONS_BIBTEX_BYTES} bytes)"
            )));
        }
    }
    if let Some(ref meta) = req.session_metadata {
        check_json_depth(meta, MAX_SESSION_METADATA_DEPTH)?;
        let meta_bytes = serde_json::to_vec(meta)
            .map_err(|e| PackageError::BadRequest(format!("Failed to inspect session_metadata: {e}")))?;
        if meta_bytes.len() > MAX_SESSION_METADATA_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "session_metadata exceeds maximum allowed length ({MAX_SESSION_METADATA_BYTES} bytes)"
            )));
        }
    }
    if let Some(raw_png) = req.figure_png_b64.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if raw_png.len() > MAX_PNG_B64_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "figure_png_b64 exceeds maximum allowed length ({MAX_PNG_B64_BYTES} bytes)"
            )));
        }
    }
    if let Some(raw_svg) = req.figure_svg.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if raw_svg.len() > MAX_SVG_BYTES {
            return Err(PackageError::PayloadTooLarge(format!(
                "figure_svg exceeds maximum allowed length ({MAX_SVG_BYTES} bytes)"
            )));
        }
    }

    let fig_base = sanitize_slug(
        raw_figure_filename.as_deref().unwrap_or("figure1"),
        "figure1",
    );

    let mut figure_entries: Vec<(String, Vec<u8>)> = Vec::new();
    if let Some(raw_png) = req.figure_png_b64.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        let stripped = strip_png_data_url_prefix(raw_png);
        let decoded = decode_base64(stripped).map_err(PackageError::BadRequest)?;
        if !is_valid_png_header(&decoded) {
            return Err(PackageError::BadRequest(
                "Decoded figure_png_b64 does not begin with a valid PNG signature and IHDR header"
                    .to_string(),
            ));
        }
        figure_entries.push((format!("figures/{fig_base}.png"), decoded));
    }

    if let Some(raw_svg) = req.figure_svg.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if !has_svg_root(raw_svg) {
            return Err(PackageError::BadRequest(
                "figure_svg must contain a valid <svg> root element".to_string(),
            ));
        }
        figure_entries.push((format!("figures/{fig_base}.svg"), raw_svg.as_bytes().to_vec()));
    }

    if figure_entries.is_empty() {
        let fallback_svg = build_fallback_svg(&obj);
        figure_entries.push((format!("figures/{fig_base}.svg"), fallback_svg.into_bytes()));
    }

    let csv_text = match req.csv_data.filter(|s| !s.trim().is_empty()) {
        Some(csv) => csv,
        None => build_csv(&columns, &rows, &obj)?,
    };

    let latex_text = match req.latex_table.filter(|s| s.contains("\\begin{deluxetable")) {
        Some(latex) => latex,
        None => build_apj_deluxetable(&table_title, &columns, &rows, &obj)?,
    };
    if latex_text.len() > MAX_LATEX_TABLE_BYTES {
        return Err(PackageError::PayloadTooLarge(format!(
            "generated latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
        )));
    }

    let reproduce_py = req
        .reproduce_script
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| build_default_reproduce_script(&obj, req_redshift));

    let references_bib = req
        .citations_bibtex
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| build_default_bibtex(&obj, &active_toolkits));

    let figure_files: Vec<String> = figure_entries.iter().map(|(p, _)| p.clone()).collect();
    let readme_md = build_readme(&obj, &figure_files, rows.len(), &active_toolkits);

    let mut ordered_entries: Vec<(String, Vec<u8>, u32)> = Vec::new();
    ordered_entries.push(("README.md".to_string(), readme_md.into_bytes(), 0o644));
    for (path, bytes) in figure_entries {
        ordered_entries.push((path, bytes, 0o644));
    }
    ordered_entries.push(("tables/table1.tex".to_string(), latex_text.into_bytes(), 0o644));
    ordered_entries.push(("tables/data.csv".to_string(), csv_text.into_bytes(), 0o644));
    ordered_entries.push(("reproduce.py".to_string(), reproduce_py.into_bytes(), 0o755));
    ordered_entries.push(("references.bib".to_string(), references_bib.into_bytes(), 0o644));

    let manifest: Vec<ProvenanceFileEntry> = ordered_entries
        .iter()
        .map(|(path, bytes, _)| ProvenanceFileEntry {
            path: path.clone(),
            bytes: bytes.len(),
            crc32: format!("{:08x}", crc32_ieee(bytes)),
        })
        .collect();

    let provenance = PaperPackageProvenance {
        schema: "halosight-paper-package/v1",
        halosight_version: env!("CARGO_PKG_VERSION"),
        deterministic_zip: true,
        created_utc,
        object: obj,
        active_toolkits,
        figure_files,
        table_columns: columns,
        table_row_count: rows.len(),
        session_metadata: req.session_metadata.map(canonicalize_json),
        files: manifest,
    };

    let provenance_json = serde_json::to_string_pretty(&provenance)
        .map_err(|e| PackageError::Internal(format!("Failed to serialize provenance.json: {e}")))?;
    if provenance_json.len() > MAX_PROVENANCE_JSON_BYTES {
        return Err(PackageError::PayloadTooLarge(format!(
            "provenance.json exceeds maximum allowed length ({MAX_PROVENANCE_JSON_BYTES} bytes)"
        )));
    }
    ordered_entries.push((
        "provenance.json".to_string(),
        format!("{provenance_json}\n").into_bytes(),
        0o644,
    ));

    let fixed_dt = DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0)
        .map_err(|e| PackageError::Internal(format!("Invalid fixed ZIP timestamp: {e}")))?;

    let entry_count = ordered_entries.len();
    let mut seen_paths = BTreeSet::new();
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        for (path, data, mode) in ordered_entries.into_iter() {
            validate_zip_entry_path(&path)?;
            if !seen_paths.insert(path.clone()) {
                return Err(PackageError::BadRequest(format!(
                    "Duplicate ZIP entry path '{path}'"
                )));
            }
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .last_modified_time(fixed_dt)
                .unix_permissions(mode);
            zip.start_file(&path, options)
                .map_err(|e| PackageError::Internal(format!("Failed to start ZIP entry '{path}': {e}")))?;
            zip.write_all(&data)
                .map_err(|e| PackageError::Internal(format!("Failed to write ZIP entry '{path}': {e}")))?;
        }
        zip.finish()
            .map_err(|e| PackageError::Internal(format!("Failed to finalize ZIP archive: {e}")))?;
    }

    let pkg_slug = sanitize_slug(&object_id, "halosight");
    let filename = format!("halosight-paper-package-{pkg_slug}.zip");
    Ok((cursor.into_inner(), filename, entry_count, rows.len()))
}

/// `POST /api/export/paper-package` — Build and stream a deterministic reproducible paper `.zip`.
pub async fn export_paper_package_handler(Json(req): Json<PaperPackageRequest>) -> Response {
    match tokio::task::spawn_blocking(move || build_paper_package_zip_inner(req)).await {
        Ok(Ok((bytes, filename, file_count, row_count))) => {
            let mut headers = HeaderMap::new();
            headers.insert(
                header::CONTENT_TYPE,
                HeaderValue::from_static("application/zip"),
            );
            headers.insert(
                header::CACHE_CONTROL,
                HeaderValue::from_static("no-store"),
            );
            if let Ok(cd) = HeaderValue::from_str(&format!("attachment; filename=\"{filename}\"")) {
                headers.insert(header::CONTENT_DISPOSITION, cd);
            }
            if let Ok(fc) = HeaderValue::from_str(&file_count.to_string()) {
                headers.insert("x-cgs-package-files", fc);
            }
            if let Ok(rc) = HeaderValue::from_str(&row_count.to_string()) {
                headers.insert("x-cgs-package-rows", rc);
            }
            (StatusCode::OK, headers, bytes).into_response()
        }
        Ok(Err(err)) => {
            let (status, msg) = err.into_parts();
            (status, Json(serde_json::json!({ "error": msg }))).into_response()
        }
        Err(e) => (
            StatusCode::INTERNAL_SERVER_ERROR,
            Json(serde_json::json!({
                "error": format!("Paper package export worker failed: {e}")
            })),
        )
            .into_response(),
    }
}

#[cfg(test)]
mod tests {
    use crate::{build_router, AppState};
    use axum::body::Body;
    use axum::http::{header, Request, StatusCode};
    use http_body_util::BodyExt;
    use std::collections::HashMap;
    use std::io::{Cursor, Read};
    use tower::ServiceExt;
    use zip::ZipArchive;

    // Minimal valid 1x1 transparent PNG encoded as base64.
    const TINY_PNG_B64: &str =
        "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=";

    async fn oneshot_paper_package(req: Request<Body>) -> axum::response::Response {
        static ROUTER_LOCK: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());
        let _guard = ROUTER_LOCK.lock().await;
        test_router().oneshot(req).await.unwrap()
    }

    fn test_router() -> axum::Router {
        let state = AppState::new(
            "nonexistent-ui-dir",
            crate::test_temp::unique_test_dir("cgs-w74h-paper-pkg-test"),
        );
        build_router(state)
    }

    fn read_zip_entries(bytes: &[u8]) -> (Vec<String>, HashMap<String, Vec<u8>>) {
        let mut archive = ZipArchive::new(Cursor::new(bytes)).expect("valid ZIP archive");
        let mut names = Vec::with_capacity(archive.len());
        let mut map = HashMap::with_capacity(archive.len());
        for i in 0..archive.len() {
            let mut file = archive.by_index(i).expect("readable ZIP entry");
            let name = file.name().expect("valid ZIP entry name").to_string();
            let mut buf = Vec::new();
            file.read_to_end(&mut buf).expect("read ZIP entry bytes");
            names.push(name.clone());
            map.insert(name, buf);
        }
        (names, map)
    }

    #[tokio::test]
    async fn test_api_export_paper_package_full_zip_integrity() {
        let body = serde_json::json!({
            "object_id": "tng50_halo_99",
            "galaxy_label": "TNG50-1 Halo 99 (MW-like)",
            "scale": "CGM",
            "suite": "TNG50-1",
            "redshift": 0.25,
            "b_kpc": 45.5,
            "r_vir_kpc": 215.0,
            "active_field": "OVI",
            "active_tab": "spectra",
            "theme": "light",
            "figure_png_b64": format!("data:image/png;base64,{TINY_PNG_B64}"),
            "figure_svg": "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"100\" height=\"100\"></svg>",
            "table_title": "O VI Sightline Measurements in TNG50-1 Halo 99",
            "table_columns": ["ray_id", "b_kpc", "logN_OVI"],
            "table_rows": [
                { "ray_id": "R001", "b_kpc": 25.0, "logN_OVI": 14.32 },
                { "ray_id": "R002", "b_kpc": 60.5, "logN_OVI": 13.85 }
            ],
            "citations_bibtex": "@article{Nelson2019, author={Nelson, D.}, year={2019}}\n",
            "active_toolkits": ["trident", "cloudy", "voigtfit"],
            "reproduce_script": "#!/usr/bin/env python3\nprint('reproduce halo 99')\n",
            "session_metadata": { "splitRatio": 0.42, "theme": "light" }
        });

        let resp = oneshot_paper_package(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(body.to_string()))
                .unwrap(),
        )
        .await;

        assert_eq!(resp.status(), StatusCode::OK);
        assert_eq!(
            resp.headers()
                .get(header::CONTENT_TYPE)
                .and_then(|v| v.to_str().ok()),
            Some("application/zip")
        );
        let cd = resp
            .headers()
            .get(header::CONTENT_DISPOSITION)
            .and_then(|v| v.to_str().ok())
            .unwrap();
        assert!(cd.contains("halosight-paper-package-tng50-halo-99.zip"));
        assert_eq!(
            resp.headers()
                .get("x-cgs-package-files")
                .and_then(|v| v.to_str().ok()),
            Some("8")
        );
        assert_eq!(
            resp.headers()
                .get("x-cgs-package-rows")
                .and_then(|v| v.to_str().ok()),
            Some("2")
        );

        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        assert!(bytes.starts_with(b"PK\x03\x04"), "must start with ZIP local header magic");

        let (names, entries) = read_zip_entries(&bytes);
        assert_eq!(
            names,
            vec![
                "README.md",
                "figures/figure1.png",
                "figures/figure1.svg",
                "tables/table1.tex",
                "tables/data.csv",
                "reproduce.py",
                "references.bib",
                "provenance.json",
            ]
        );

        let png = &entries["figures/figure1.png"];
        assert!(png.starts_with(&[0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]));

        let svg = std::str::from_utf8(&entries["figures/figure1.svg"]).unwrap();
        assert!(svg.contains("<svg"));

        let tex = std::str::from_utf8(&entries["tables/table1.tex"]).unwrap();
        assert!(tex.contains("\\begin{deluxetable*}{lrr}"));
        assert!(tex.contains("\\end{deluxetable*}"));
        assert!(tex.contains("R001 & 25 & 14.32 \\\\"));

        let csv = std::str::from_utf8(&entries["tables/data.csv"]).unwrap();
        assert!(csv.starts_with("ray_id,b_kpc,logN_OVI\r\n"));
        assert!(csv.contains("R001,25.0,14.32\r\n"));

        let py = std::str::from_utf8(&entries["reproduce.py"]).unwrap();
        assert!(py.contains("reproduce halo 99"));

        let bib = std::str::from_utf8(&entries["references.bib"]).unwrap();
        assert!(bib.contains("@article{Nelson2019"));

        let prov: serde_json::Value =
            serde_json::from_slice(&entries["provenance.json"]).expect("valid provenance.json");
        assert_eq!(prov["schema"], "halosight-paper-package/v1");
        assert_eq!(prov["deterministic_zip"], true);
        assert_eq!(prov["object"]["object_id"], "tng50_halo_99");
        assert_eq!(prov["table_row_count"], 2);
        assert_eq!(prov["files"].as_array().unwrap().len(), 7);
    }

    #[tokio::test]
    async fn test_api_export_paper_package_is_byte_deterministic() {
        let payload = serde_json::json!({
            "object_id": "m12i_fire2",
            "galaxy_label": "FIRE-2 m12i",
            "scale": "CGM",
            "suite": "FIRE-2",
            "redshift": 0.0,
            "figure_png_b64": TINY_PNG_B64,
            "table_rows": [
                { "ion": "OVI", "logN": 14.1, "b_kpc": 30.0 }
            ],
            "active_toolkits": ["yt", "cloudy"]
        })
        .to_string();

        let req1 = Request::builder()
            .method("POST")
            .uri("/api/export/paper-package")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload.clone()))
            .unwrap();
        let req2 = Request::builder()
            .method("POST")
            .uri("/api/export/paper-package")
            .header(header::CONTENT_TYPE, "application/json")
            .body(Body::from(payload))
            .unwrap();

        let b1 = oneshot_paper_package(req1)
            .await
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let b2 = oneshot_paper_package(req2)
            .await
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();

        assert_eq!(b1, b2, "identical paper package requests must produce byte-identical ZIPs");
    }

    #[tokio::test]
    async fn test_api_export_paper_package_minimal_defaults() {
        let resp = oneshot_paper_package(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from("{}"))
                .unwrap(),
        )
        .await;

        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let (names, entries) = read_zip_entries(&bytes);
        assert_eq!(
            names,
            vec![
                "README.md",
                "figures/figure1.svg",
                "tables/table1.tex",
                "tables/data.csv",
                "reproduce.py",
                "references.bib",
                "provenance.json",
            ]
        );
        let tex = std::str::from_utf8(&entries["tables/table1.tex"]).unwrap();
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("\\end{deluxetable*}"));
        let bib = std::str::from_utf8(&entries["references.bib"]).unwrap();
        assert!(bib.contains(concat!("version = {", env!("CARGO_PKG_VERSION"), "}")), "{bib}");
    }

    #[tokio::test]
    async fn test_api_export_paper_package_rejects_invalid_png_and_svg() {
        let bad_png = oneshot_paper_package(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"figure_png_b64":"bm90LWEtcG5n"}"#))
                .unwrap(),
        )
        .await;
        assert_eq!(bad_png.status(), StatusCode::BAD_REQUEST);

        let bad_svg = oneshot_paper_package(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(r#"{"figure_svg":"<html>not svg</html>"}"#))
                .unwrap(),
        )
        .await;
        assert_eq!(bad_svg.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_export_paper_package_sanitizes_path_traversal_filename() {
        let resp = oneshot_paper_package(
            Request::builder()
                .method("POST")
                .uri("/api/export/paper-package")
                .header(header::CONTENT_TYPE, "application/json")
                .body(Body::from(
                    r#"{"figure_filename":"../../etc/passwd","object_id":"../evil/id"}"#,
                ))
                .unwrap(),
        )
        .await;
        assert_eq!(resp.status(), StatusCode::OK);
        let bytes = resp.into_body().collect().await.unwrap().to_bytes();
        let (names, _) = read_zip_entries(&bytes);
        for name in &names {
            assert!(!name.contains(".."), "ZIP entry must never contain '..': {name}");
            assert!(!name.starts_with('/'), "ZIP entry must never be absolute: {name}");
        }
        assert!(names.contains(&"figures/etc-passwd.svg".to_string()));
    }

    #[tokio::test]
    async fn test_api_export_paper_package_caps_text_fields_and_concurrency() {
        let req = super::PaperPackageRequest {
            reproduce_script: Some("x".repeat(super::MAX_REPRODUCE_SCRIPT_BYTES + 1)),
            ..Default::default()
        };
        let err =
            super::build_paper_package_zip(req).expect_err("oversized reproduce_script must fail");
        assert!(err.contains("reproduce_script"));

        let req2 = super::PaperPackageRequest {
            citations_bibtex: Some("b".repeat(super::MAX_CITATIONS_BIBTEX_BYTES + 1)),
            ..Default::default()
        };
        let err2 =
            super::build_paper_package_zip(req2).expect_err("oversized citations_bibtex must fail");
        assert!(err2.contains("citations_bibtex"));

        // Exhaust an isolated semaphore -> 429 TOO_MANY_REQUESTS before reading JSON body
        // (using a local semaphore avoids racing with parallel paper-package tests).
        let sem = std::sync::Arc::new(tokio::sync::Semaphore::new(2));
        let p1 = sem.clone().try_acquire_owned().unwrap();
        let p2 = sem.clone().try_acquire_owned().unwrap();
        let sem_for_layer = std::sync::Arc::clone(&sem);
        let app = axum::Router::new().route(
            "/api/export/paper-package",
            axum::routing::post(super::export_paper_package_handler).layer(
                axum::middleware::from_fn(move |req, next| {
                    let s = std::sync::Arc::clone(&sem_for_layer);
                    async move { super::limit_paper_package_concurrency_with_sem(s, req, next).await }
                }),
            ),
        );
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{malformed"))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::TOO_MANY_REQUESTS);
        drop(p1);
        drop(p2);
    }

    /// Audit r1: CSV keeps full precision; only the TeX display table rounds.
    #[test]
    fn csv_is_lossless_and_tex_uses_significant_figures() {
        let req = super::PaperPackageRequest {
            table_columns: Some(vec!["ion".into(), "N_cm2".into(), "f_osc".into(), "sfr".into()]),
            table_rows: Some(vec![serde_json::from_value(serde_json::json!({
                "ion": "OVI", "N_cm2": 3.2e13, "f_osc": 1.33e-5, "sfr": 0.00042
            }))
            .unwrap()]),
            ..Default::default()
        };
        let zip = super::build_paper_package_zip(req).expect("package builds").0;
        let (_, entries) = read_zip_entries(&zip);
        let csv = std::str::from_utf8(&entries["tables/data.csv"]).unwrap();
        let row: Vec<&str> = csv.lines().nth(1).unwrap().split(',').collect();
        assert_eq!(row[0], "OVI");
        let parsed: Vec<f64> = row[1..].iter().map(|v| v.parse().unwrap()).collect();
        assert_eq!(parsed, vec![3.2e13, 1.33e-5, 0.00042], "{csv}");

        let tex = std::str::from_utf8(&entries["tables/table1.tex"]).unwrap();
        assert!(
            tex.contains("OVI & $3.2\\times10^{13}$ & $1.33\\times10^{-5}$ & $4.2\\times10^{-4}$ \\\\"),
            "{tex}"
        );
        assert_eq!(super::tex_number(14.325), "14.325");
        assert_eq!(super::tex_number(123.456), "123.456"); // b_kpc as the UI sends it (3 dp)
        assert_eq!(super::tex_number(-1234.56), "-1234.56"); // v_sys_kms (2 dp)
        assert_eq!(super::tex_number(0.0042), "0.0042");
        assert_eq!(super::tex_number(-0.5), "-0.5");
        assert_eq!(super::tex_number(123456.0), "$1.235\\times10^{5}$");
    }

    /// Audit r1: the server-default reproduce.py must parse, keep its indentation, encode
    /// values as literals (no code injection) and not invent geometry.
    #[test]
    fn default_reproduce_script_is_valid_python_without_invented_geometry() {
        let evil_id = "\\\"+str(__import__('os').system('echo pwned'))#\\";
        let evil_label = "Halo \"\"\" with quotes \\";
        let build = |b: Option<f64>, rv: Option<f64>| {
            let req = super::PaperPackageRequest {
                object_id: Some(evil_id.to_string()),
                galaxy_label: Some(evil_label.to_string()),
                b_kpc: b,
                r_vir_kpc: rv,
                ..Default::default()
            };
            let zip = super::build_paper_package_zip(req).expect("package builds").0;
            let (_, entries) = read_zip_entries(&zip);
            String::from_utf8(entries["reproduce.py"].clone()).unwrap()
        };

        let unknown = build(None, None);
        assert!(unknown.contains("IMPACT_B_KPC = None\nR_VIR_KPC = None\n"), "{unknown}");
        assert!(unknown.contains("REDSHIFT = None\n"), "{unknown}");
        assert!(unknown.contains("ESTIMATOR = None\n") && unknown.contains("B_TURB_KMS = 0.0\n"), "{unknown}");
        assert!(unknown.contains("estimator=ESTIMATOR") && unknown.contains("b_turb_kms=B_TURB_KMS"), "{unknown}");
        assert!(!unknown.contains("20000") && !unknown.contains("snr=30"), "{unknown}");
        let after_def = unknown.split("def main() -> None:\n").nth(1).unwrap();
        assert!(after_def.starts_with("    if "), "body must be indented: {after_def}");
        let id_lit = serde_json::to_string(evil_id).unwrap();
        assert!(unknown.contains(&format!("OBJECT_ID = {id_lit}\n")), "{unknown}");

        let known = build(Some(45.5), Some(215.0));
        assert!(known.contains("IMPACT_B_KPC = 45.5\nR_VIR_KPC = 215.0\n"), "{known}");

        let ci = std::env::var("CI").is_ok_and(|v| matches!(v.trim(), "1" | "true"));
        let check = "import ast, sys\n\
src = sys.stdin.read()\n\
tree = ast.parse(src)\n\
consts = {t.id: ast.literal_eval(n.value) for n in tree.body if isinstance(n, ast.Assign) \
for t in n.targets if isinstance(t, ast.Name) and t.id.isupper() and t.id != 'BASE_URL'}\n\
assert consts['OBJECT_ID'] == sys.argv[1], consts\n\
assert consts['LABEL'] == sys.argv[2], consts\n";
        for script in [&unknown, &known] {
            let child = std::process::Command::new("python3")
                .args(["-I", "-c", check, evil_id, evil_label])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn();
            let mut child = match child {
                Ok(c) => c,
                Err(e) if !ci => {
                    eprintln!("python3 unavailable ({e}); skipping ast check");
                    return;
                }
                Err(e) => panic!("CI is set but python3 is unavailable: {e}"),
            };
            use std::io::Write as _;
            child.stdin.take().unwrap().write_all(script.as_bytes()).unwrap();
            let out = child.wait_with_output().unwrap();
            assert!(
                out.status.success(),
                "reproduce.py failed the ast check: {}\n{script}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[test]
    fn test_paper_package_rejects_table_columns_and_cell_product_oom() {
        use super::*;
        // 1. Explicit 5,000 columns x 10,000 empty rows must be rejected before CSV allocation.
        let req_many_cols = PaperPackageRequest {
            table_columns: Some((0..5_000).map(|i| format!("c{i}")).collect()),
            table_rows: Some(vec![Map::new(); 10_000]),
            ..Default::default()
        };
        let err = build_paper_package_zip(req_many_cols).unwrap_err();
        assert!(
            err.contains("table_columns"),
            "expected table_columns cap error, got: {err}"
        );

        // 2. Column count within limit (200) x 10,000 rows = 2,000,000 cells > MAX_TABLE_CELLS.
        let req_many_cells = PaperPackageRequest {
            table_columns: Some((0..200).map(|i| format!("c{i}")).collect()),
            table_rows: Some(vec![Map::new(); 10_000]),
            ..Default::default()
        };
        let err_cells = build_paper_package_zip(req_many_cells).unwrap_err();
        assert!(
            err_cells.contains("cells"),
            "expected cell product cap error, got: {err_cells}"
        );

        // 3. Inferred columns from row keys (> MAX_TABLE_COLUMNS) must also be rejected.
        let mut wide_row = Map::new();
        for i in 0..=MAX_TABLE_COLUMNS {
            wide_row.insert(format!("k{i}"), Value::from(1));
        }
        let req_inferred = PaperPackageRequest {
            table_rows: Some(vec![wide_row]),
            ..Default::default()
        };
        let err_inferred = build_paper_package_zip(req_inferred).unwrap_err();
        assert!(
            err_inferred.contains("inferred table columns"),
            "expected inferred columns cap error, got: {err_inferred}"
        );
    }

    #[test]
    fn decode_base64_rejects_mid_stream_padding_and_bad_chars() {
        assert!(super::decode_base64("AAAA==AA").is_err());
        assert!(super::decode_base64("iVB=AAAA").is_err());
        assert!(super::decode_base64("AA=A").is_err());
        assert!(super::decode_base64("AA$A").is_err());
        assert!(super::decode_base64("").is_err());
        assert!(super::decode_base64("ABC").is_err());
        assert_eq!(super::decode_base64("YWJj\n").unwrap(), b"abc");
        assert_eq!(super::decode_base64("YWI=").unwrap(), b"ab");
        assert_eq!(super::decode_base64("YQ==").unwrap(), b"a");
    }

    #[test]
    fn has_svg_root_accepts_valid_svgs_and_rejects_spoofed_markup() {
        assert!(super::has_svg_root(
            "<svg xmlns=\"http://www.w3.org/2000/svg\"></svg>"
        ));
        assert!(super::has_svg_root(
            "\u{feff}<?xml version=\"1.0\"?><!-- chart --><!DOCTYPE svg PUBLIC \"x\" \"y\"><svg width=\"1\" height=\"1\"/>"
        ));
        assert!(super::has_svg_root(
            "<!DOCTYPE svg [<!ENTITY label \"Halo\">]><svg xmlns=\"http://www.w3.org/2000/svg\"><text>&label;</text></svg>"
        ));
        assert!(super::has_svg_root(
            "<!DOCTYPE svg PUBLIC \"-//W3C//DTD SVG 1.1//EN\" \"http://example.org/a>b.dtd\"><svg/>"
        ));
        assert!(super::has_svg_root(
            "<!DOCTYPE svg [<!ELEMENT svg ANY><!ENTITY x \"a]>b\"><!-- ]> --><svg/>]><svg><g/></svg>"
        ));
        assert!(super::has_svg_root("<svg><g/></svg>"));
        assert!(super::has_svg_root("<svg data-note=\">\"/>"));
        assert!(!super::has_svg_root("<svg data-note=\"/>\">"));
        assert!(!super::has_svg_root("<svg / >"));
        assert!(!super::has_svg_root("<svg/foo></svg/foo>"));
        assert!(!super::has_svg_root("<html><svg></svg></html>"));
        assert!(!super::has_svg_root("<!-- <svg></svg> -->"));
        assert!(!super::has_svg_root("<svgfoo></svgfoo>"));
        assert!(!super::has_svg_root("<svg width=\"1\">"));
        assert!(!super::has_svg_root("<!-- unclosed <svg></svg>"));
        assert!(!super::has_svg_root("<?xml unclosed <svg/>"));
        assert!(!super::has_svg_root("<!DOCTYPE unclosed <svg/>"));
        assert!(!super::has_svg_root("<!DOCTYPE svg [<!ENTITY unclosed \"x\"><svg/>"));
        assert!(!super::has_svg_root("<svg\0></svg>"));
    }

    #[test]
    fn png_data_url_prefix_and_min_header_validation() {
        assert_eq!(
            super::strip_png_data_url_prefix("DATA:IMAGE/PNG;BASE64,YWJj"),
            "YWJj"
        );
        let mut min_png = vec![0u8; 33];
        min_png[..8].copy_from_slice(&super::PNG_MAGIC);
        min_png[8..12].copy_from_slice(&[0, 0, 0, 13]);
        min_png[12..16].copy_from_slice(b"IHDR");
        assert!(super::is_valid_png_header(&min_png));
        assert!(!super::is_valid_png_header(&min_png[..32]));
    }

    #[test]
    fn validate_zip_entry_path_blocks_traversal_and_special_paths() {
        assert!(super::validate_zip_entry_path("README.md").is_ok());
        assert!(super::validate_zip_entry_path("figures/figure1.svg").is_ok());
        assert!(super::validate_zip_entry_path("tables/data.csv").is_ok());
        for bad in [
            "",
            "/etc/passwd",
            "\\windows\\system32",
            "../secret",
            "figures/../secret.svg",
            "figures/./figure1.svg",
            "figures//figure1.svg",
            "figures/",
            "C:/evil.svg",
            "figures\\evil.svg",
            "figures/a\0b.svg",
            "figures/a\nb.svg",
        ] {
            assert!(
                super::validate_zip_entry_path(bad).is_err(),
                "expected zip-slip path rejection for {bad:?}"
            );
        }
    }

    #[tokio::test]
    async fn export_paper_package_returns_413_for_oversized_fields_and_400_for_malformed() {
        // Call the handler router directly so parallel tests do not contend on the global 2-permit semaphore.
        let handler_app = || {
            axum::Router::new().route(
                "/api/export/paper-package",
                axum::routing::post(super::export_paper_package_handler),
            )
        };
        let oversized_script = serde_json::json!({
            "reproduce_script": "x".repeat(super::MAX_REPRODUCE_SCRIPT_BYTES + 1)
        });
        let resp = handler_app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(oversized_script.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp.status(), StatusCode::PAYLOAD_TOO_LARGE);
        let err_body: serde_json::Value =
            serde_json::from_slice(&resp.into_body().collect().await.unwrap().to_bytes()).unwrap();
        assert!(err_body["error"].as_str().unwrap().contains("reproduce_script"));

        let oversized_meta = serde_json::json!({
            "object_id": "a".repeat(super::MAX_METADATA_FIELD_BYTES + 1)
        });
        let resp2 = handler_app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(oversized_meta.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp2.status(), StatusCode::PAYLOAD_TOO_LARGE);

        // PNG signature alone (8 bytes, missing IHDR chunk) -> 400 BAD_REQUEST.
        let truncated_png = serde_json::json!({
            "figure_png_b64": "iVBORw0KGgo="
        });
        let resp3 = handler_app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(truncated_png.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp3.status(), StatusCode::BAD_REQUEST);

        // Spoofed SVG comment -> 400 BAD_REQUEST.
        let spoofed_svg = serde_json::json!({
            "figure_svg": "<script>x</script><!-- <svg></svg> -->"
        });
        let resp4 = handler_app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(spoofed_svg.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp4.status(), StatusCode::BAD_REQUEST);

        // Empty PNG data URL payload -> 400 BAD_REQUEST.
        let empty_data_url = serde_json::json!({
            "figure_png_b64": "data:image/png;base64,"
        });
        let resp5 = handler_app()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(empty_data_url.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(resp5.status(), StatusCode::BAD_REQUEST);
    }

    #[test]
    fn build_paper_package_zip_guards_metadata_depth_counts_and_latex_expansion() {
        use super::*;

        // Deeply nested session_metadata (> MAX_SESSION_METADATA_DEPTH) fails without stack overflow.
        let mut deep = Value::from(1);
        for _ in 0..=MAX_SESSION_METADATA_DEPTH + 10 {
            deep = Value::Array(vec![deep]);
        }
        let deep_req = PaperPackageRequest {
            session_metadata: Some(deep),
            ..Default::default()
        };
        let err = build_paper_package_zip(deep_req).unwrap_err();
        assert!(err.contains("nesting depth"), "got: {err}");

        // Too many active_toolkits.
        let tk_req = PaperPackageRequest {
            active_toolkits: Some((0..=MAX_ACTIVE_TOOLKITS).map(|i| format!("tk{i}")).collect()),
            ..Default::default()
        };
        let err_tk = build_paper_package_zip(tk_req).unwrap_err();
        assert!(err_tk.contains("active_toolkits"), "got: {err_tk}");

        // Overlong column name.
        let col_req = PaperPackageRequest {
            table_columns: Some(vec!["c".repeat(MAX_TABLE_COLUMN_NAME_BYTES + 1)]),
            ..Default::default()
        };
        let err_col = build_paper_package_zip(col_req).unwrap_err();
        assert!(err_col.contains("table_columns entry"), "got: {err_col}");

        // Backslash-heavy cell triggers bounded LaTeX expansion limit without OOM.
        let mut row = Map::new();
        row.insert(
            "text".to_string(),
            Value::String("\\".repeat(MAX_LATEX_TABLE_BYTES / 10)),
        );
        let latex_req = PaperPackageRequest {
            table_columns: Some(vec!["text".to_string()]),
            table_rows: Some(vec![row]),
            ..Default::default()
        };
        let err_tex = build_paper_package_zip(latex_req).unwrap_err();
        assert!(err_tex.contains("latex_table"), "got: {err_tex}");
    }

    #[test]
    fn build_paper_package_zip_sanitizes_xml_control_chars_and_readme_newlines() {
        let req = super::PaperPackageRequest {
            object_id: Some("id`with\nnewline\u{0007}".into()),
            galaxy_label: Some("Halo\n# Injected\u{0001}".into()),
            scale: Some("CGM\r\nExtra".into()),
            suite: Some("TNG50\u{0008}".into()),
            active_field: Some("  OVI  ".into()),
            active_tab: Some("  spectra  ".into()),
            theme: Some("  light  ".into()),
            active_toolkits: Some(vec!["cloudy\n# heading".into()]),
            created_utc: Some("  2026-01-01T00:00:00Z  ".into()),
            ..Default::default()
        };
        let (zip, _, _, _) = super::build_paper_package_zip(req).expect("package builds");
        let (_, entries) = read_zip_entries(&zip);

        let svg = std::str::from_utf8(&entries["figures/figure1.svg"]).unwrap();
        assert!(!svg.contains('\u{0001}') && !svg.contains('\u{0007}') && !svg.contains('\u{0008}'));

        let readme = std::str::from_utf8(&entries["README.md"]).unwrap();
        assert!(!readme.contains("\n# Injected"), "{readme}");
        assert!(!readme.contains("\n# heading"), "{readme}");
        assert!(!readme.contains("id`with"), "{readme}");

        let prov: serde_json::Value = serde_json::from_slice(&entries["provenance.json"]).unwrap();
        assert_eq!(prov["object"]["active_field"], "OVI");
        assert_eq!(prov["object"]["active_tab"], "spectra");
        assert_eq!(prov["object"]["theme"], "light");
        assert_eq!(prov["created_utc"], "2026-01-01T00:00:00Z");
    }
}
