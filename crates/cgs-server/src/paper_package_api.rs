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
const PNG_MAGIC: [u8; 8] = [0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A];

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

    let mut out = Vec::with_capacity((cleaned.len() / 4) * 3);
    for chunk in cleaned.as_chunks::<4>().0 {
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
                    if i < 2 || (i == 2 && chunk[3] != b'=') {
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
            _ => out.push(ch),
        }
    }
    out
}

fn escape_latex(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len() + 8);
    for ch in raw.chars() {
        match ch {
            '\\' => out.push_str("\\textbackslash{}"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '$' => out.push_str("\\$"),
            '&' => out.push_str("\\&"),
            '#' => out.push_str("\\#"),
            '%' => out.push_str("\\%"),
            '_' => out.push_str("\\_"),
            '^' => out.push_str("\\textasciicircum{}"),
            '~' => out.push_str("\\textasciitilde{}"),
            '\n' | '\r' => out.push(' '),
            _ => out.push(ch),
        }
    }
    out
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
fn json_cell_to_tex(val: &Value) -> String {
    match val {
        Value::Number(n) if !(n.is_i64() || n.is_u64()) => match n.as_f64() {
            Some(f) if f.is_finite() => tex_number(f),
            _ => escape_latex(&n.to_string()),
        },
        other => escape_latex(&json_cell_to_string(other)),
    }
}

fn resolve_table_columns(
    explicit_cols: Option<&[String]>,
    rows: &[Map<String, Value>],
) -> Result<Vec<String>, String> {
    if let Some(cols) = explicit_cols {
        if cols.len() > MAX_TABLE_COLUMNS {
            return Err(format!(
                "table_columns exceeds maximum allowed size ({} > {MAX_TABLE_COLUMNS})",
                cols.len()
            ));
        }
        let filtered: Vec<String> = cols
            .iter()
            .map(|c| c.trim().to_string())
            .filter(|c| !c.is_empty())
            .collect();
        if !filtered.is_empty() {
            return Ok(filtered);
        }
    }

    let mut seen = BTreeSet::new();
    for row in rows {
        for key in row.keys() {
            if !seen.contains(key) {
                if seen.len() >= MAX_TABLE_COLUMNS {
                    return Err(format!(
                        "inferred table columns exceed maximum allowed size (> {MAX_TABLE_COLUMNS})"
                    ));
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
) -> Result<String, String> {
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
            return Err(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            ));
        }
        return Ok(out);
    }

    let total_cells = rows.len().saturating_mul(columns.len());
    if total_cells > MAX_TABLE_CELLS {
        return Err(format!(
            "table_rows x table_columns exceeds maximum allowed cells ({total_cells} > {MAX_TABLE_CELLS})"
        ));
    }

    let mut out = String::new();
    for (idx, col) in columns.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str(&escape_csv_cell(col));
        if out.len() > MAX_CSV_DATA_BYTES {
            return Err(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            ));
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
                return Err(format!(
                    "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
                ));
            }
        }
        out.push_str("\r\n");
        if out.len() > MAX_CSV_DATA_BYTES {
            return Err(format!(
                "generated CSV exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            ));
        }
    }
    Ok(out)
}

fn build_apj_deluxetable(
    title: &str,
    columns: &[String],
    rows: &[Map<String, Value>],
    obj: &ProvenanceObject,
) -> String {
    let caption = escape_latex(title);
    let label_slug = sanitize_slug(&obj.object_id, "halosight");

    if columns.is_empty() || rows.is_empty() {
        let mut body_rows = vec![
            format!("Object ID & {} \\\\", escape_latex(&obj.object_id)),
            format!("Galaxy / Target & {} \\\\", escape_latex(&obj.galaxy_label)),
            format!("Astrophysical Scale & {} \\\\", escape_latex(&obj.scale)),
            format!("Simulation / Survey Suite & {} \\\\", escape_latex(&obj.suite)),
            format!("Redshift ($z$) & {:.4} \\\\", obj.redshift),
        ];
        if let Some(b) = obj.b_kpc {
            body_rows.push(format!("Impact Parameter ($b$, kpc) & {b:.2} \\\\"));
        }
        if let Some(rv) = obj.r_vir_kpc {
            body_rows.push(format!("Virial Radius ($R_{{200c}}$, kpc) & {rv:.1} \\\\"));
        }
        return format!(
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
    }

    // Cap LaTeX display columns to 8 so the deluxetable compiles cleanly on an ApJ two-column page,
    // while keeping all columns intact in tables/data.csv.
    let display_cols: Vec<&String> = columns.iter().take(8).collect();
    let col_spec = format!("l{}", "r".repeat(display_cols.len().saturating_sub(1)));
    let col_heads = display_cols
        .iter()
        .map(|c| format!("\\colhead{{{}}}", escape_latex(c)))
        .collect::<Vec<_>>()
        .join(" & ");

    let max_tex_rows = 50usize;
    let mut data_lines = Vec::with_capacity(rows.len().min(max_tex_rows));
    for row in rows.iter().take(max_tex_rows) {
        let cells: Vec<String> = display_cols
            .iter()
            .map(|c| {
                match row.get(*c).map(json_cell_to_tex) {
                    Some(cell) if !cell.is_empty() => cell,
                    _ => "\\nodata".to_string(),
                }
            })
            .collect();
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

    format!(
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
        escape_latex(&obj.galaxy_label),
        escape_latex(&obj.suite),
        escape_latex(&obj.scale),
    )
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
        let safe_label: String = obj
            .galaxy_label
            .chars()
            .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
            .collect();
        let safe_suite: String = obj
            .suite
            .chars()
            .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
            .collect();
        let safe_toolkits: Vec<String> = toolkits
            .iter()
            .map(|t| {
                t.chars()
                    .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
                    .collect()
            })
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
        toolkits.join(", ")
    };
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
        label = obj.galaxy_label,
        oid = obj.object_id,
        scale = obj.scale,
        suite = obj.suite,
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
    let galaxy_label = req
        .galaxy_label
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("HaloSight Target")
        .to_string();
    let object_id = req
        .object_id
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| sanitize_slug(&galaxy_label, "target"));
    let scale = req
        .scale
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("CGM")
        .to_string();
    let suite = req
        .suite
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("HaloSight")
        .to_string();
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
        active_field: req.active_field.filter(|s| !s.trim().is_empty()),
        active_tab: req.active_tab.filter(|s| !s.trim().is_empty()),
        theme: req.theme.filter(|s| !s.trim().is_empty()),
    };

    let rows = req.table_rows.unwrap_or_default();
    if rows.len() > MAX_TABLE_ROWS {
        return Err(format!(
            "table_rows exceeds maximum allowed size ({} > {MAX_TABLE_ROWS})",
            rows.len()
        ));
    }

    let fig_base = sanitize_slug(
        req.figure_filename.as_deref().unwrap_or("figure1"),
        "figure1",
    );

    let mut figure_entries: Vec<(String, Vec<u8>)> = Vec::new();
    if let Some(raw_png) = req.figure_png_b64.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if raw_png.len() > MAX_PNG_B64_BYTES {
            return Err(format!(
                "figure_png_b64 exceeds maximum allowed length ({MAX_PNG_B64_BYTES} bytes)"
            ));
        }
        let stripped = raw_png
            .strip_prefix("data:image/png;base64,")
            .unwrap_or(raw_png);
        let decoded = decode_base64(stripped)?;
        if decoded.len() < PNG_MAGIC.len() || decoded[..PNG_MAGIC.len()] != PNG_MAGIC {
            return Err("Decoded figure_png_b64 does not begin with a valid PNG signature".to_string());
        }
        figure_entries.push((format!("figures/{fig_base}.png"), decoded));
    }

    if let Some(raw_svg) = req.figure_svg.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        if raw_svg.len() > MAX_SVG_BYTES {
            return Err(format!(
                "figure_svg exceeds maximum allowed length ({MAX_SVG_BYTES} bytes)"
            ));
        }
        if !raw_svg.contains("<svg") {
            return Err("figure_svg must contain a valid <svg> root element".to_string());
        }
        figure_entries.push((format!("figures/{fig_base}.svg"), raw_svg.as_bytes().to_vec()));
    }

    if figure_entries.is_empty() {
        let fallback_svg = build_fallback_svg(&obj);
        figure_entries.push((format!("figures/{fig_base}.svg"), fallback_svg.into_bytes()));
    }

    let columns = resolve_table_columns(req.table_columns.as_deref(), &rows)?;
    let total_cells = rows.len().saturating_mul(columns.len());
    if total_cells > MAX_TABLE_CELLS {
        return Err(format!(
            "table_rows x table_columns exceeds maximum allowed cells ({total_cells} > {MAX_TABLE_CELLS})"
        ));
    }
    let table_title = req
        .table_title
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| format!("HaloSight Measurements for {}", obj.galaxy_label));

    if let Some(ref csv) = req.csv_data {
        if csv.len() > MAX_CSV_DATA_BYTES {
            return Err(format!(
                "csv_data exceeds maximum allowed length ({MAX_CSV_DATA_BYTES} bytes)"
            ));
        }
    }
    if let Some(ref latex) = req.latex_table {
        if latex.len() > MAX_LATEX_TABLE_BYTES {
            return Err(format!(
                "latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
            ));
        }
    }
    if let Some(ref script) = req.reproduce_script {
        if script.len() > MAX_REPRODUCE_SCRIPT_BYTES {
            return Err(format!(
                "reproduce_script exceeds maximum allowed length ({MAX_REPRODUCE_SCRIPT_BYTES} bytes)"
            ));
        }
    }
    if let Some(ref bib) = req.citations_bibtex {
        if bib.len() > MAX_CITATIONS_BIBTEX_BYTES {
            return Err(format!(
                "citations_bibtex exceeds maximum allowed length ({MAX_CITATIONS_BIBTEX_BYTES} bytes)"
            ));
        }
    }
    if let Some(ref meta) = req.session_metadata {
        let meta_bytes = serde_json::to_vec(meta)
            .map_err(|e| format!("Failed to inspect session_metadata: {e}"))?;
        if meta_bytes.len() > MAX_SESSION_METADATA_BYTES {
            return Err(format!(
                "session_metadata exceeds maximum allowed length ({MAX_SESSION_METADATA_BYTES} bytes)"
            ));
        }
    }

    let csv_text = match req.csv_data.filter(|s| !s.trim().is_empty()) {
        Some(csv) => csv,
        None => build_csv(&columns, &rows, &obj)?,
    };

    let latex_text = req
        .latex_table
        .filter(|s| s.contains("\\begin{deluxetable"))
        .unwrap_or_else(|| build_apj_deluxetable(&table_title, &columns, &rows, &obj));
    if latex_text.len() > MAX_LATEX_TABLE_BYTES {
        return Err(format!(
            "generated latex_table exceeds maximum allowed length ({MAX_LATEX_TABLE_BYTES} bytes)"
        ));
    }

    let active_toolkits: Vec<String> = req
        .active_toolkits
        .unwrap_or_default()
        .into_iter()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty())
        .collect::<BTreeSet<_>>()
        .into_iter()
        .collect();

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
        created_utc: req
            .created_utc
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| "deterministic".to_string()),
        object: obj,
        active_toolkits,
        figure_files,
        table_columns: columns,
        table_row_count: rows.len(),
        session_metadata: req.session_metadata.map(canonicalize_json),
        files: manifest,
    };

    let provenance_json = serde_json::to_string_pretty(&provenance)
        .map_err(|e| format!("Failed to serialize provenance.json: {e}"))?;
    ordered_entries.push((
        "provenance.json".to_string(),
        format!("{provenance_json}\n").into_bytes(),
        0o644,
    ));

    let fixed_dt = DateTime::from_date_and_time(2026, 1, 1, 0, 0, 0)
        .map_err(|e| format!("Invalid fixed ZIP timestamp: {e}"))?;

    let entry_count = ordered_entries.len();
    let mut cursor = Cursor::new(Vec::new());
    {
        let mut zip = ZipWriter::new(&mut cursor);
        for (path, data, mode) in ordered_entries.into_iter() {
            let options = SimpleFileOptions::default()
                .compression_method(CompressionMethod::Deflated)
                .last_modified_time(fixed_dt)
                .unix_permissions(mode);
            zip.start_file(&path, options)
                .map_err(|e| format!("Failed to start ZIP entry '{path}': {e}"))?;
            zip.write_all(&data)
                .map_err(|e| format!("Failed to write ZIP entry '{path}': {e}"))?;
        }
        zip.finish()
            .map_err(|e| format!("Failed to finalize ZIP archive: {e}"))?;
    }

    let pkg_slug = sanitize_slug(&object_id, "halosight");
    let filename = format!("halosight-paper-package-{pkg_slug}.zip");
    Ok((cursor.into_inner(), filename, entry_count, rows.len()))
}

/// `POST /api/export/paper-package` — Build and stream a deterministic reproducible paper `.zip`.
pub async fn export_paper_package_handler(Json(req): Json<PaperPackageRequest>) -> Response {
    match tokio::task::spawn_blocking(move || build_paper_package_zip(req)).await {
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
        Ok(Err(msg)) => (
            StatusCode::BAD_REQUEST,
            Json(serde_json::json!({ "error": msg })),
        )
            .into_response(),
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
        let app = test_router();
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

        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(body.to_string()))
                    .unwrap(),
            )
            .await
            .unwrap();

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

        let b1 = test_router()
            .oneshot(req1)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();
        let b2 = test_router()
            .oneshot(req2)
            .await
            .unwrap()
            .into_body()
            .collect()
            .await
            .unwrap()
            .to_bytes();

        assert_eq!(b1, b2, "identical paper package requests must produce byte-identical ZIPs");
    }

    #[tokio::test]
    async fn test_api_export_paper_package_minimal_defaults() {
        let app = test_router();
        let resp = app
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from("{}"))
                    .unwrap(),
            )
            .await
            .unwrap();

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
        let bad_png = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"figure_png_b64":"bm90LWEtcG5n"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_png.status(), StatusCode::BAD_REQUEST);

        let bad_svg = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(r#"{"figure_svg":"<html>not svg</html>"}"#))
                    .unwrap(),
            )
            .await
            .unwrap();
        assert_eq!(bad_svg.status(), StatusCode::BAD_REQUEST);
    }

    #[tokio::test]
    async fn test_api_export_paper_package_sanitizes_path_traversal_filename() {
        let resp = test_router()
            .oneshot(
                Request::builder()
                    .method("POST")
                    .uri("/api/export/paper-package")
                    .header(header::CONTENT_TYPE, "application/json")
                    .body(Body::from(
                        r#"{"figure_filename":"../../etc/passwd","object_id":"../evil/id"}"#,
                    ))
                    .unwrap(),
            )
            .await
            .unwrap();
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
}
