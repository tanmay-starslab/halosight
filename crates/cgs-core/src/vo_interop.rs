//! Wave 42A — Virtual Observatory Interoperability, Reproducible `.cgs.json` Session Bundles,
//! IVOA SAMP 1.3 XML-RPC Protocol Helpers, and Context-Aware Auto-BibTeX Citation Engine.
//!
//! Zero external C dependencies: 100% pure Rust implementing:
//! 1. **IVOA VOTable 1.4 XML Writer & Parser**: Emits and parses schema-valid VOTable 1.4
//!    (`<VOTABLE version="1.4" xmlns="http://www.ivoa.net/xml/VOTable/v1.3">`) with `<COOSYS>`,
//!    `<PARAM>`, IVOA UCD1+ semantic tags, VOUnits, XML entity escaping, and `<TABLEDATA>` rows
//!    for sightline Voigt components, radial thermodynamic profiles, and galaxy catalogs.
//! 2. **IVOA SAMP 1.3 Standard Profile Helpers**: Parses `~/.samp` lockfiles, strictly enforces
//!    loopback-only hub endpoints (`127.0.0.1` / `localhost` / `[::1]`), and encodes/decodes
//!    XML-RPC requests and responses for `samp.hub.register`, `declareMetadata`,
//!    `getRegisteredClients`, `getMetadata`, `notifyAll`, and `unregister`.
//! 3. **Shareable `.cgs.json` Session Bundles (`CgsSessionBundleV1`)**: Deterministic schema with
//!    canonical SHA-256 fingerprinting and integrity validation for full studio state restore.
//! 4. **Dynamic Auto-BibTeX & AAS `\software{}` / Methods Generator**: Emits verified ADS BibTeX
//!    entries and ready-to-paste LaTeX Methods prose strictly matching the active simulation,
//!    radiative transfer / ionization tables, observational surveys, and diagnostic labs.

use crate::{
    catalog::{CatalogColumnDtype, CatalogTable},
    derived_cache::sha256_hex,
    profiles::RadialProfileResult,
    voigt::IonSpectrum,
    ENGINE_VERSION,
};
use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};
use std::collections::{BTreeMap, BTreeSet};
use std::fmt::Write as FmtWrite;

// ============================================================================
// 1. IVOA VOTable 1.4 Writer & Parser
// ============================================================================

/// IVOA VOTable 1.4 XML namespace (VOTable 1.4 intentionally preserves the v1.3 namespace per IVOA REC).
pub const VOTABLE_XMLNS: &str = "http://www.ivoa.net/xml/VOTable/v1.3";
pub const VOTABLE_VERSION: &str = "1.4";

/// IVOA VOTable primitive datatypes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum VotableDatatype {
    Char,
    Int,
    Long,
    Float,
    Double,
    Boolean,
}

impl VotableDatatype {
    pub fn as_xml_str(self) -> &'static str {
        match self {
            Self::Char => "char",
            Self::Int => "int",
            Self::Long => "long",
            Self::Float => "float",
            Self::Double => "double",
            Self::Boolean => "boolean",
        }
    }

    pub fn from_xml_str(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "int" | "short" | "unsignedbyte" => Self::Int,
            "long" => Self::Long,
            "float" => Self::Float,
            "double" => Self::Double,
            "boolean" | "bit" => Self::Boolean,
            _ => Self::Char,
        }
    }
}

/// IVOA `<COOSYS>` coordinate system metadata element.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VotableCoosys {
    pub id: String,
    pub system: String,
    pub epoch: Option<String>,
    pub equinox: Option<String>,
}

impl Default for VotableCoosys {
    fn default() -> Self {
        Self {
            id: "J2000".to_string(),
            system: "ICRS".to_string(),
            epoch: Some("J2000".to_string()),
            equinox: Some("J2000".to_string()),
        }
    }
}

/// IVOA `<PARAM>` table/resource metadata parameter.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VotableParam {
    pub name: String,
    pub value: String,
    pub datatype: VotableDatatype,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ucd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arraysize: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// IVOA `<FIELD>` column specification with UCD1+ and VOUnits.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VotableField {
    pub id: String,
    pub name: String,
    pub datatype: VotableDatatype,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub ucd: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub unit: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub arraysize: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub description: Option<String>,
}

/// Complete IVOA VOTable 1.4 document model.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct VotableDocument {
    pub resource_name: String,
    pub table_id: String,
    pub table_name: String,
    pub description: String,
    pub coosys: VotableCoosys,
    pub params: Vec<VotableParam>,
    pub fields: Vec<VotableField>,
    pub rows: Vec<Vec<String>>,
}

/// Append XML-1.0-escaped text/attribute content directly into `out` without intermediate
/// `String` allocation, copying clean contiguous spans in bulk.
#[inline]
fn push_escaped_xml(out: &mut String, input: &str) {
    let bytes = input.as_bytes();
    let mut last = 0usize;
    for (i, ch) in input.char_indices() {
        let repl: Option<&str> = match ch {
            '&' => Some("&amp;"),
            '<' => Some("&lt;"),
            '>' => Some("&gt;"),
            '"' => Some("&quot;"),
            '\'' => Some("&apos;"),
            c if (c.is_control() && c != '\n' && c != '\r' && c != '\t')
                || matches!(c, '\u{FFFE}' | '\u{FFFF}') =>
            {
                Some("")
            }
            _ => None,
        };
        if let Some(esc) = repl {
            if i > last {
                out.push_str(&input[last..i]);
            }
            out.push_str(esc);
            last = i + ch.len_utf8();
        }
    }
    if last < bytes.len() {
        out.push_str(&input[last..]);
    }
}

/// Escape text/attribute values safely for XML 1.0.
pub fn escape_xml(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    push_escaped_xml(&mut out, input);
    out
}

/// Escape text safely for LaTeX / AASTeX (`\`, `{`, `}`, `$`, `&`, `#`, `_`, `%`, `~`, `^`).
pub fn escape_latex(input: &str) -> String {
    crate::text_util::escape_latex(input)
}

/// Unescape standard XML entities and numeric character references in O(N) time.
pub fn unescape_xml(input: &str) -> String {
    if !input.as_bytes().contains(&b'&') {
        return input.to_owned();
    }
    let mut out = String::with_capacity(input.len());
    let bytes = input.as_bytes();
    let mut i = 0;
    while i < bytes.len() {
        if bytes[i] == b'&' {
            // Bound entity lookahead to 16 bytes so repeated '&' without ';' cannot cause O(N^2) scans.
            let mut end = (i + 1 + 16).min(bytes.len());
            while end < bytes.len() && !input.is_char_boundary(end) {
                end += 1;
            }
            if let Some(semi_rel) = input[i + 1..end].find(';') {
                let entity = &input[i + 1..i + 1 + semi_rel];
                let decoded = match entity {
                    "amp" => Some('&'),
                    "lt" => Some('<'),
                    "gt" => Some('>'),
                    "quot" => Some('"'),
                    "apos" => Some('\''),
                    _ if entity.starts_with("#x") || entity.starts_with("#X") => {
                        u32::from_str_radix(&entity[2..], 16)
                            .ok()
                            .and_then(char::from_u32)
                            .filter(is_valid_xml10_char)
                    }
                    _ if entity.starts_with('#') => entity[1..]
                        .parse::<u32>()
                        .ok()
                        .and_then(char::from_u32)
                        .filter(is_valid_xml10_char),
                    _ => None,
                };
                if let Some(ch) = decoded {
                    out.push(ch);
                    i += semi_rel + 2;
                    continue;
                }
            }
        }
        let ch = input[i..].chars().next().unwrap_or(' ');
        out.push(ch);
        i += ch.len_utf8();
    }
    out
}

/// Append a sanitized XML ID directly into `out` (contains only `[A-Za-z0-9_.-]`, so no XML
/// escaping is needed afterward).
#[inline]
fn push_sanitized_xml_id(out: &mut String, raw: &str) {
    let start_len = out.len();
    for (idx, ch) in raw.chars().enumerate() {
        let ok = if idx == 0 {
            ch.is_ascii_alphabetic() || ch == '_'
        } else {
            ch.is_ascii_alphanumeric() || ch == '_' || ch == '-' || ch == '.'
        };
        if ok {
            out.push(ch);
        } else if idx == 0 {
            out.push('_');
            if ch.is_ascii_alphanumeric() {
                out.push(ch);
            }
        } else {
            out.push('_');
        }
    }
    if out.len() == start_len {
        out.push_str("col");
    }
}

fn sanitize_xml_id(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len().max(3));
    push_sanitized_xml_id(&mut out, raw);
    out
}

#[inline]
fn is_valid_xml10_char(ch: &char) -> bool {
    let c = *ch;
    (!c.is_control() || matches!(c, '\n' | '\r' | '\t'))
        && !matches!(c, '\u{FFFE}' | '\u{FFFF}')
}

fn format_float_cell(v: f64, decimals: usize) -> String {
    if v.is_finite() {
        format!("{v:.decimals$}")
    } else {
        String::new()
    }
}

fn format_sci_cell(v: f64, decimals: usize) -> String {
    if v.is_finite() {
        format!("{v:.decimals$e}")
    } else {
        String::new()
    }
}

/// Serialize a [`VotableDocument`] to schema-valid IVOA VOTable 1.4 XML (`TABLEDATA`).
pub fn write_votable_xml(doc: &VotableDocument) -> String {
    let ncols = doc.fields.len();
    let est_row_bytes = 24 + ncols.saturating_mul(20);
    let mut xml = String::with_capacity(4096 + doc.rows.len().saturating_mul(est_row_bytes));
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<VOTABLE version=\"");
    xml.push_str(VOTABLE_VERSION);
    xml.push_str("\" xmlns=\"");
    xml.push_str(VOTABLE_XMLNS);
    xml.push_str("\" xmlns:xsi=\"http://www.w3.org/2001/XMLSchema-instance\">\n  <RESOURCE name=\"");
    push_escaped_xml(&mut xml, &doc.resource_name);
    xml.push_str("\" type=\"results\">\n    <DESCRIPTION>");
    push_escaped_xml(&mut xml, &doc.description);
    xml.push_str("</DESCRIPTION>\n    <COOSYS ID=\"");
    push_sanitized_xml_id(&mut xml, &doc.coosys.id);
    xml.push_str("\" system=\"");
    push_escaped_xml(&mut xml, &doc.coosys.system);
    xml.push('"');
    if let Some(ref epoch) = doc.coosys.epoch {
        xml.push_str(" epoch=\"");
        push_escaped_xml(&mut xml, epoch);
        xml.push('"');
    }
    if let Some(ref equinox) = doc.coosys.equinox {
        xml.push_str(" equinox=\"");
        push_escaped_xml(&mut xml, equinox);
        xml.push('"');
    }
    xml.push_str("/>\n");

    for param in &doc.params {
        xml.push_str("    <PARAM name=\"");
        push_escaped_xml(&mut xml, &param.name);
        xml.push_str("\" datatype=\"");
        xml.push_str(param.datatype.as_xml_str());
        xml.push_str("\" value=\"");
        push_escaped_xml(&mut xml, &param.value);
        xml.push('"');
        if let Some(ref arr) = param.arraysize {
            xml.push_str(" arraysize=\"");
            push_escaped_xml(&mut xml, arr);
            xml.push('"');
        } else if param.datatype == VotableDatatype::Char {
            xml.push_str(" arraysize=\"*\"");
        }
        if let Some(ref ucd) = param.ucd {
            xml.push_str(" ucd=\"");
            push_escaped_xml(&mut xml, ucd);
            xml.push('"');
        }
        if let Some(ref unit) = param.unit {
            xml.push_str(" unit=\"");
            push_escaped_xml(&mut xml, unit);
            xml.push('"');
        }
        if let Some(ref desc) = param.description {
            xml.push_str(">\n      <DESCRIPTION>");
            push_escaped_xml(&mut xml, desc);
            xml.push_str("</DESCRIPTION>\n    </PARAM>\n");
        } else {
            xml.push_str("/>\n");
        }
    }

    xml.push_str("    <TABLE ID=\"");
    push_sanitized_xml_id(&mut xml, &doc.table_id);
    xml.push_str("\" name=\"");
    push_escaped_xml(&mut xml, &doc.table_name);
    xml.push_str("\">\n      <DESCRIPTION>");
    push_escaped_xml(&mut xml, &doc.description);
    xml.push_str("</DESCRIPTION>\n");

    for field in &doc.fields {
        xml.push_str("      <FIELD ID=\"");
        push_sanitized_xml_id(&mut xml, &field.id);
        xml.push_str("\" name=\"");
        push_escaped_xml(&mut xml, &field.name);
        xml.push_str("\" datatype=\"");
        xml.push_str(field.datatype.as_xml_str());
        xml.push('"');
        if let Some(ref arr) = field.arraysize {
            xml.push_str(" arraysize=\"");
            push_escaped_xml(&mut xml, arr);
            xml.push('"');
        } else if field.datatype == VotableDatatype::Char {
            xml.push_str(" arraysize=\"*\"");
        }
        if let Some(ref ucd) = field.ucd {
            xml.push_str(" ucd=\"");
            push_escaped_xml(&mut xml, ucd);
            xml.push('"');
        }
        if let Some(ref unit) = field.unit {
            xml.push_str(" unit=\"");
            push_escaped_xml(&mut xml, unit);
            xml.push('"');
        }
        if let Some(ref desc) = field.description {
            xml.push_str(">\n        <DESCRIPTION>");
            push_escaped_xml(&mut xml, desc);
            xml.push_str("</DESCRIPTION>\n      </FIELD>\n");
        } else {
            xml.push_str("/>\n");
        }
    }

    xml.push_str("      <DATA>\n        <TABLEDATA>\n");
    for row in &doc.rows {
        xml.push_str("          <TR>");
        for idx in 0..ncols {
            let cell = row.get(idx).map(String::as_str).unwrap_or("");
            xml.push_str("<TD>");
            push_escaped_xml(&mut xml, cell);
            xml.push_str("</TD>");
        }
        xml.push_str("</TR>\n");
    }
    xml.push_str("        </TABLEDATA>\n      </DATA>\n    </TABLE>\n  </RESOURCE>\n</VOTABLE>\n");
    xml
}

/// Find the byte offset of an opening XML tag `<tag` enforcing a tag-name boundary
/// (whitespace, `>`, or `/`) so prefixes like `<TABLE>` never collide with `<TABLEDATA>`.
fn find_open_tag(xml: &str, tag: &str) -> Option<usize> {
    let bytes = xml.as_bytes();
    let needle = tag.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let rel = xml[pos..].find('<')?;
        let start = pos + rel;
        let name_start = start + 1;
        let name_end = name_start + needle.len();
        if name_end <= bytes.len() && &bytes[name_start..name_end] == needle {
            let next = bytes.get(name_end).copied();
            if matches!(next, Some(b) if b.is_ascii_whitespace() || b == b'>' || b == b'/') {
                return Some(start);
            }
        }
        pos = name_start;
    }
    None
}

/// Case-insensitive ASCII variant of [`find_open_tag`].
fn find_open_tag_ascii_ci(xml: &str, tag: &str) -> Option<usize> {
    let bytes = xml.as_bytes();
    let needle = tag.as_bytes();
    let mut pos = 0usize;
    while pos < bytes.len() {
        let rel = xml[pos..].find('<')?;
        let start = pos + rel;
        let name_start = start + 1;
        let name_end = name_start + needle.len();
        if name_end <= bytes.len() && bytes[name_start..name_end].eq_ignore_ascii_case(needle) {
            let next = bytes.get(name_end).copied();
            if matches!(next, Some(b) if b.is_ascii_whitespace() || b == b'>' || b == b'/') {
                return Some(start);
            }
        }
        pos = name_start;
    }
    None
}

/// Find the byte offset of the `>` closing an opening XML tag while skipping quoted attributes.
fn find_tag_end(slice: &str) -> Option<usize> {
    let bytes = slice.as_bytes();
    let mut quote: Option<u8> = None;
    for (i, &b) in bytes.iter().enumerate() {
        match quote {
            Some(q) => {
                if b == q {
                    quote = None;
                }
            }
            None => match b {
                b'"' | b'\'' => quote = Some(b),
                b'>' => return Some(i),
                _ => {}
            },
        }
    }
    None
}

/// Extract an attribute value (double or single quoted) from an XML opening tag slice
/// using quote-aware scanning so values inside other attributes cannot spoof a match.
pub(crate) fn extract_xml_attr_with_case(
    tag: &str,
    attr_name: &str,
    ignore_ascii_case: bool,
) -> Option<String> {
    let bytes = tag.as_bytes();
    let needle = attr_name.as_bytes();
    let mut i = 0usize;
    if bytes.first() == Some(&b'<') {
        i = 1;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
    }
    while i < bytes.len() {
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] == b'>' || bytes[i] == b'/' {
            break;
        }
        let name_start = i;
        while i < bytes.len()
            && !bytes[i].is_ascii_whitespace()
            && bytes[i] != b'='
            && bytes[i] != b'>'
            && bytes[i] != b'/'
        {
            i += 1;
        }
        if i == name_start {
            i += 1;
            continue;
        }
        let name_slice = &bytes[name_start..i];
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || bytes[i] != b'=' {
            continue;
        }
        i += 1;
        while i < bytes.len() && bytes[i].is_ascii_whitespace() {
            i += 1;
        }
        if i >= bytes.len() || (bytes[i] != b'"' && bytes[i] != b'\'') {
            continue;
        }
        let quote = bytes[i];
        let val_start = i + 1;
        let end_rel = tag[val_start..].find(quote as char)?;
        let val_end = val_start + end_rel;
        let matched = if ignore_ascii_case {
            name_slice.eq_ignore_ascii_case(needle)
        } else {
            name_slice == needle
        };
        if matched {
            return Some(unescape_xml(&tag[val_start..val_end]));
        }
        i = val_end + 1;
    }
    None
}

fn extract_xml_attr(tag: &str, attr_name: &str) -> Option<String> {
    extract_xml_attr_with_case(tag, attr_name, false)
}

fn find_tag_block<'a>(xml: &'a str, tag: &str) -> Option<&'a str> {
    let close_pat = format!("</{tag}>");
    let start = find_open_tag(xml, tag)?;
    let open_end = find_tag_end(&xml[start..])? + start + 1;
    if xml[start..open_end].trim_end().ends_with("/>") {
        return None;
    }
    let close_start = xml[open_end..].find(&close_pat)? + open_end;
    Some(&xml[open_end..close_start])
}

/// Maximum VOTable XML input size accepted by [`parse_votable_xml`] (512 KiB).
pub const MAX_VOTABLE_XML_BYTES: usize = 512 * 1024;
/// Maximum number of `<PARAM>` elements accepted by [`parse_votable_xml`].
pub const MAX_VOTABLE_PARAMS: usize = 512;
/// Maximum number of `<FIELD>` elements accepted by [`parse_votable_xml`].
pub const MAX_VOTABLE_FIELDS: usize = 512;
/// Maximum number of `<TR>` rows accepted by [`parse_votable_xml`].
pub const MAX_VOTABLE_ROWS: usize = 50_000;
/// Maximum total `<TD>` cells accepted by [`parse_votable_xml`].
pub const MAX_VOTABLE_CELLS: usize = 500_000;

/// Maximum row count accepted by dynamic catalog VOTable builders.
pub const MAX_DYNAMIC_CATALOG_ROWS: usize = 10_000;
/// Maximum distinct column count accepted by dynamic catalog VOTable builders.
pub const MAX_DYNAMIC_CATALOG_COLS: usize = 256;
/// Maximum `rows * cols` cell count accepted by dynamic catalog VOTable builders.
pub const MAX_DYNAMIC_CATALOG_CELLS: usize = 500_000;

/// Parse an IVOA VOTable 1.3/1.4 XML string (`TABLEDATA`) into a [`VotableDocument`].
pub fn parse_votable_xml(xml: &str) -> Result<VotableDocument, String> {
    if xml.len() > MAX_VOTABLE_XML_BYTES {
        return Err(format!(
            "VOTable XML size ({} bytes) exceeds maximum allowed {} bytes",
            xml.len(),
            MAX_VOTABLE_XML_BYTES
        ));
    }
    if xml
        .as_bytes()
        .windows(8)
        .any(|w| w.eq_ignore_ascii_case(b"<!ENTITY"))
    {
        return Err("Custom XML DTD <!ENTITY declarations are not allowed in VOTable input".to_string());
    }
    if find_open_tag(xml, "VOTABLE").is_none() {
        return Err("Missing <VOTABLE> root element".to_string());
    }

    let resource_name = find_open_tag(xml, "RESOURCE")
        .and_then(|s| find_tag_end(&xml[s..]).map(|e| &xml[s..=s + e]))
        .and_then(|tag| extract_xml_attr(tag, "name"))
        .unwrap_or_else(|| "HaloSight".to_string());

    let table_tag = find_open_tag(xml, "TABLE")
        .and_then(|s| find_tag_end(&xml[s..]).map(|e| &xml[s..=s + e]))
        .ok_or_else(|| "Missing <TABLE> element in VOTable".to_string())?;
    let table_id = extract_xml_attr(table_tag, "ID").unwrap_or_else(|| "table_1".to_string());
    let table_name =
        extract_xml_attr(table_tag, "name").unwrap_or_else(|| table_id.clone());

    let description = find_tag_block(xml, "DESCRIPTION")
        .map(|s| unescape_xml(s.trim()))
        .unwrap_or_default();

    let coosys = find_open_tag(xml, "COOSYS")
        .and_then(|s| find_tag_end(&xml[s..]).map(|e| &xml[s..=s + e]))
        .map(|tag| VotableCoosys {
            id: extract_xml_attr(tag, "ID").unwrap_or_else(|| "J2000".to_string()),
            system: extract_xml_attr(tag, "system").unwrap_or_else(|| "ICRS".to_string()),
            epoch: extract_xml_attr(tag, "epoch"),
            equinox: extract_xml_attr(tag, "equinox"),
        })
        .unwrap_or_default();

    // Parse <PARAM> elements
    let mut params = Vec::new();
    let mut cursor = 0usize;
    let mut no_more_param_close = false;
    while let Some(rel) = find_open_tag(&xml[cursor..], "PARAM") {
        let start = cursor + rel;
        let Some(end_rel) = find_tag_end(&xml[start..]) else {
            break;
        };
        let tag_end = start + end_rel + 1;
        let tag = &xml[start..tag_end];
        let self_closing = tag.ends_with("/>");
        let param_desc = if !self_closing {
            if !no_more_param_close {
                if let Some(close_rel) = xml[tag_end..].find("</PARAM>") {
                    let inner = &xml[tag_end..tag_end + close_rel];
                    cursor = tag_end + close_rel + "</PARAM>".len();
                    find_tag_block(inner, "DESCRIPTION").map(|d| unescape_xml(d.trim()))
                } else {
                    no_more_param_close = true;
                    cursor = tag_end;
                    None
                }
            } else {
                cursor = tag_end;
                None
            }
        } else {
            cursor = tag_end;
            None
        };
        if let Some(name) = extract_xml_attr(tag, "name") {
            if params.len() >= MAX_VOTABLE_PARAMS {
                return Err(format!(
                    "VOTable <PARAM> count exceeds maximum allowed {MAX_VOTABLE_PARAMS}"
                ));
            }
            let value = extract_xml_attr(tag, "value").unwrap_or_default();
            let datatype = extract_xml_attr(tag, "datatype")
                .map(|d| VotableDatatype::from_xml_str(&d))
                .unwrap_or(VotableDatatype::Char);
            params.push(VotableParam {
                name,
                value,
                datatype,
                ucd: extract_xml_attr(tag, "ucd"),
                unit: extract_xml_attr(tag, "unit"),
                arraysize: extract_xml_attr(tag, "arraysize"),
                description: param_desc,
            });
        }
    }

    // Parse <FIELD> elements
    let mut fields = Vec::new();
    cursor = 0;
    let mut no_more_field_close = false;
    while let Some(rel) = find_open_tag(&xml[cursor..], "FIELD") {
        let start = cursor + rel;
        let Some(end_rel) = find_tag_end(&xml[start..]) else {
            break;
        };
        let tag_end = start + end_rel + 1;
        let tag = &xml[start..tag_end];
        let self_closing = tag.ends_with("/>");
        let field_desc = if !self_closing {
            if !no_more_field_close {
                if let Some(close_rel) = xml[tag_end..].find("</FIELD>") {
                    let inner = &xml[tag_end..tag_end + close_rel];
                    cursor = tag_end + close_rel + "</FIELD>".len();
                    find_tag_block(inner, "DESCRIPTION").map(|d| unescape_xml(d.trim()))
                } else {
                    no_more_field_close = true;
                    cursor = tag_end;
                    None
                }
            } else {
                cursor = tag_end;
                None
            }
        } else {
            cursor = tag_end;
            None
        };
        if fields.len() >= MAX_VOTABLE_FIELDS {
            return Err(format!(
                "VOTable <FIELD> count exceeds maximum allowed {MAX_VOTABLE_FIELDS}"
            ));
        }
        let name = extract_xml_attr(tag, "name")
            .or_else(|| extract_xml_attr(tag, "ID"))
            .unwrap_or_else(|| format!("col_{}", fields.len()));
        let id = extract_xml_attr(tag, "ID").unwrap_or_else(|| sanitize_xml_id(&name));
        let datatype = extract_xml_attr(tag, "datatype")
            .map(|d| VotableDatatype::from_xml_str(&d))
            .unwrap_or(VotableDatatype::Char);
        fields.push(VotableField {
            id,
            name,
            datatype,
            ucd: extract_xml_attr(tag, "ucd"),
            unit: extract_xml_attr(tag, "unit"),
            arraysize: extract_xml_attr(tag, "arraysize"),
            description: field_desc,
        });
    }

    if fields.is_empty() {
        return Err("VOTable contains no <FIELD> definitions".to_string());
    }

    if let Some(data_block) = find_tag_block(xml, "DATA") {
        if find_open_tag_ascii_ci(data_block, "TABLEDATA").is_none()
            && (find_open_tag_ascii_ci(data_block, "BINARY2").is_some()
                || find_open_tag_ascii_ci(data_block, "BINARY").is_some()
                || find_open_tag_ascii_ci(data_block, "FITS").is_some())
        {
            return Err(
                "Unsupported VOTable <DATA> encoding: only TABLEDATA serialization is supported (BINARY, BINARY2, and FITS encodings are not supported)"
                    .to_string(),
            );
        }
    }

    // Parse <TABLEDATA><TR><TD>...</TD></TR></TABLEDATA>
    let mut rows = Vec::new();
    let mut total_cells = 0usize;
    if let Some(td_block) = find_tag_block(xml, "TABLEDATA") {
        let mut tr_pos = 0usize;
        while let Some(tr_rel) = find_open_tag(&td_block[tr_pos..], "TR") {
            let tr_start = tr_pos + tr_rel;
            let Some(tr_open_end) = find_tag_end(&td_block[tr_start..]) else {
                break;
            };
            if rows.len() >= MAX_VOTABLE_ROWS {
                return Err(format!(
                    "VOTable <TR> row count exceeds maximum allowed {MAX_VOTABLE_ROWS}"
                ));
            }
            let tr_tag = &td_block[tr_start..=tr_start + tr_open_end];
            if tr_tag.ends_with("/>") {
                rows.push(Vec::new());
                tr_pos = tr_start + tr_open_end + 1;
                continue;
            }
            let tr_body_start = tr_start + tr_open_end + 1;
            let Some(tr_close_rel) = td_block[tr_body_start..].find("</TR>") else {
                break;
            };
            let tr_body = &td_block[tr_body_start..tr_body_start + tr_close_rel];
            tr_pos = tr_body_start + tr_close_rel + "</TR>".len();

            // Do not pre-allocate `fields.len()` per row: untrusted XML can pair many
            // <FIELD> tags with thousands of empty <TR></TR> rows to amplify memory.
            let mut row = Vec::new();
            let mut cell_pos = 0usize;
            while let Some(td_rel) = find_open_tag(&tr_body[cell_pos..], "TD") {
                let td_start = cell_pos + td_rel;
                let Some(td_open_end) = find_tag_end(&tr_body[td_start..]) else {
                    break;
                };
                if total_cells >= MAX_VOTABLE_CELLS {
                    return Err(format!(
                        "VOTable total <TD> cell count exceeds maximum allowed {MAX_VOTABLE_CELLS}"
                    ));
                }
                let td_tag = &tr_body[td_start..=td_start + td_open_end];
                if td_tag.ends_with("/>") {
                    row.push(String::new());
                    total_cells += 1;
                    cell_pos = td_start + td_open_end + 1;
                    continue;
                }
                let td_body_start = td_start + td_open_end + 1;
                let Some(td_close_rel) = tr_body[td_body_start..].find("</TD>") else {
                    break;
                };
                let cell_raw = &tr_body[td_body_start..td_body_start + td_close_rel];
                row.push(unescape_xml(cell_raw.trim()));
                total_cells += 1;
                cell_pos = td_body_start + td_close_rel + "</TD>".len();
            }
            rows.push(row);
        }
    }

    Ok(VotableDocument {
        resource_name,
        table_id,
        table_name,
        description,
        coosys,
        params,
        fields,
        rows,
    })
}

/// Row representation for Sightline Voigt Component VOTable export.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtComponentRow {
    pub sightline_id: String,
    pub ion: String,
    pub rest_wavelength_a: f64,
    pub component_index: usize,
    pub v_center_kms: f64,
    pub log_n_cm2: f64,
    pub b_doppler_kms: f64,
    pub ew_ma: f64,
    pub log_n_total_cm2: f64,
    pub reduced_chi2: f64,
    pub impact_b_kpc: f64,
    /// Verdict on the summed fitted column of the ion ([`crate::voigt_fit::fit_check::ColumnStatus`]); empty
    /// when no fit was judged.
    #[serde(default)]
    pub column_status: String,
    /// Lower limit of the ion's column when it is not a measurement [log cm^-2].
    #[serde(default)]
    pub log_n_limit_cm2: Option<f64>,
    /// What the fit could not establish.
    #[serde(default)]
    pub fit_warnings: String,
}

/// Build an IVOA VOTable 1.4 document for active sightline Voigt components & column densities.
pub fn build_voigt_components_votable(
    object_name: &str,
    suite: &str,
    redshift: f64,
    rows_data: &[VoigtComponentRow],
) -> VotableDocument {
    let fields = vec![
        VotableField {
            id: "sightline_id".into(),
            name: "sightline_id".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.id;meta.main".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("Unique sightline identifier".into()),
        },
        VotableField {
            id: "ion".into(),
            name: "ion".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("phys.atmol.ionStage".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("Ionic species transition identifier".into()),
        },
        VotableField {
            id: "rest_wavelength_a".into(),
            name: "rest_wavelength_a".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("em.wl".into()),
            unit: Some("AA".into()),
            arraysize: None,
            description: Some("Rest-frame transition wavelength in Angstroms".into()),
        },
        VotableField {
            id: "component_index".into(),
            name: "component_index".into(),
            datatype: VotableDatatype::Int,
            ucd: Some("meta.number".into()),
            unit: None,
            arraysize: None,
            description: Some("1-based Voigt component index along sightline".into()),
        },
        VotableField {
            id: "v_center_kms".into(),
            name: "v_center_kms".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.veloc".into()),
            unit: Some("km.s-1".into()),
            arraysize: None,
            description: Some("Line-of-sight component velocity centroid".into()),
        },
        VotableField {
            id: "log_n_cm2".into(),
            name: "log_n_cm2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.columnDensity".into()),
            unit: Some("cm-2".into()),
            arraysize: None,
            description: Some("Base-10 logarithm of component ionic column density".into()),
        },
        VotableField {
            id: "b_doppler_kms".into(),
            name: "b_doppler_kms".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.veloc.dispersion".into()),
            unit: Some("km.s-1".into()),
            arraysize: None,
            description: Some("Voigt Doppler broadening parameter b".into()),
        },
        VotableField {
            id: "ew_ma".into(),
            name: "ew_ma".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("spect.line.eqWidth".into()),
            unit: Some("mAA".into()),
            arraysize: None,
            description: Some("Rest-frame equivalent width of the ion transition".into()),
        },
        VotableField {
            id: "log_n_total_cm2".into(),
            name: "log_n_total_cm2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.columnDensity".into()),
            unit: Some("cm-2".into()),
            arraysize: None,
            description: Some("Total integrated sightline log10 column density".into()),
        },
        VotableField {
            id: "reduced_chi2".into(),
            name: "reduced_chi2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("stat.fit.chi2".into()),
            unit: None,
            arraysize: None,
            description: Some("Reduced chi-squared goodness-of-fit metric".into()),
        },
        VotableField {
            id: "impact_b_kpc".into(),
            name: "impact_b_kpc".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("pos.distance".into()),
            unit: Some("kpc".into()),
            arraysize: None,
            description: Some("Projected sightline impact parameter in physical kpc".into()),
        },
        VotableField {
            id: "column_status".into(),
            name: "column_status".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.code.qual".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("measured, lower_limit or not_detected: the summed fitted column of the ion, judged from the spectra alone".into()),
        },
        VotableField {
            id: "log_n_limit_cm2".into(),
            name: "log_n_limit_cm2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.columnDensity;stat.min".into()),
            unit: Some("cm-2".into()),
            arraysize: None,
            description: Some("Lower limit of the ion's log10 column density when it is not a measurement".into()),
        },
        VotableField {
            id: "fit_warnings".into(),
            name: "fit_warnings".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.note".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("What the fit could not establish".into()),
        },
    ];

    let rows = rows_data
        .iter()
        .map(|r| {
            vec![
                r.sightline_id.clone(),
                r.ion.clone(),
                format_float_cell(r.rest_wavelength_a, 4),
                r.component_index.to_string(),
                format_float_cell(r.v_center_kms, 3),
                format_float_cell(r.log_n_cm2, 4),
                format_float_cell(r.b_doppler_kms, 3),
                format_float_cell(r.ew_ma, 3),
                format_float_cell(r.log_n_total_cm2, 4),
                format_float_cell(r.reduced_chi2, 4),
                format_float_cell(r.impact_b_kpc, 3),
                r.column_status.clone(),
                r.log_n_limit_cm2.map_or(String::new(), |v| format_float_cell(v, 4)),
                r.fit_warnings.clone(),
            ]
        })
        .collect();

    let safe_z = if redshift.is_finite() { redshift } else { 0.0 };
    VotableDocument {
        resource_name: "HaloSight_SightlineVoigt".into(),
        table_id: "cgs_voigt_components".into(),
        table_name: format!("{object_name} Voigt Components"),
        description: format!(
            "Synthetic absorption-line Voigt components and column densities generated by HaloSight v{ENGINE_VERSION} for {object_name} ({suite}, z={safe_z:.4})."
        ),
        coosys: VotableCoosys::default(),
        params: vec![
            VotableParam {
                name: "OBJECT".into(),
                value: object_name.to_string(),
                datatype: VotableDatatype::Char,
                ucd: Some("meta.id;src".into()),
                unit: None,
                arraysize: Some("*".into()),
                description: Some("Active simulated halo or object label".into()),
            },
            VotableParam {
                name: "SUITE".into(),
                value: suite.to_string(),
                datatype: VotableDatatype::Char,
                ucd: Some("meta.dataset".into()),
                unit: None,
                arraysize: Some("*".into()),
                description: Some("Hydrodynamic simulation suite".into()),
            },
            VotableParam {
                name: "REDSHIFT".into(),
                value: format!("{safe_z:.5}"),
                datatype: VotableDatatype::Double,
                ucd: Some("src.redshift".into()),
                unit: None,
                arraysize: None,
                description: Some("Snapshot cosmological redshift".into()),
            },
        ],
        fields,
        rows,
    }
}

/// Extract [`VoigtComponentRow`] entries directly from synthesized [`IonSpectrum`] results.
pub fn voigt_rows_from_spectra(
    sightline_id: &str,
    impact_b_kpc: f64,
    spectra: &[IonSpectrum],
) -> Vec<VoigtComponentRow> {
    let mut rows = Vec::new();
    for spec in spectra {
        let ew_ma = spec.ew_angstrom * 1000.0;
        let comps = spec.voigt_fit.as_ref().map(|f| f.components.as_slice());
        let chi2 = spec.voigt_fit.as_ref().map_or(1.0, |f| f.reduced_chi2);
        let column = spec.voigt_fit.as_ref().and_then(|f| f.column.as_ref());
        let status = column.map_or("", |c| c.status.id());
        let warnings = spec.voigt_fit.as_ref().map_or(String::new(), |f| f.warnings.join(" "));
        match comps {
            Some(list) if !list.is_empty() => {
                for (idx, comp) in list.iter().enumerate() {
                    rows.push(VoigtComponentRow {
                        sightline_id: sightline_id.to_string(),
                        ion: spec.name.clone(),
                        rest_wavelength_a: spec.lambda_a,
                        component_index: idx + 1,
                        v_center_kms: comp.v_center_kms,
                        log_n_cm2: comp.log10_n_cm2,
                        b_doppler_kms: comp.b_kms,
                        ew_ma,
                        log_n_total_cm2: spec.log10_n_cm2,
                        reduced_chi2: chi2,
                        impact_b_kpc,
                        column_status: status.to_string(),
                        log_n_limit_cm2: column.and_then(|c| c.log10_n_limit),
                        fit_warnings: warnings.clone(),
                    });
                }
            }
            _ => {
                rows.push(VoigtComponentRow {
                    sightline_id: sightline_id.to_string(),
                    ion: spec.name.clone(),
                    rest_wavelength_a: spec.lambda_a,
                    component_index: 1,
                    v_center_kms: spec.v_centroid_kms,
                    log_n_cm2: spec.log10_n_cm2,
                    b_doppler_kms: (spec.dv90_kms * 0.3).max(8.0),
                    ew_ma,
                    log_n_total_cm2: spec.log10_n_cm2,
                    reduced_chi2: chi2,
                    impact_b_kpc,
                    column_status: status.to_string(),
                    log_n_limit_cm2: None,
                    fit_warnings: warnings,
                });
            }
        }
    }
    rows
}

/// Row representation for Active Absorber Summary VOTable export (1 row per ion species).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbsorberSummaryRow {
    pub sightline_id: String,
    pub ion: String,
    pub rest_wavelength_a: f64,
    pub log_n_total_cm2: f64,
    pub ew_ma: f64,
    pub n_components: usize,
    pub v_centroid_kms: f64,
    pub delta_v90_kms: f64,
    pub impact_b_kpc: f64,
    pub detection_flag: String,
}

/// Extract per-ion [`AbsorberSummaryRow`] entries directly from synthesized [`IonSpectrum`] results.
pub fn absorber_summary_rows_from_spectra(
    sightline_id: &str,
    impact_b_kpc: f64,
    spectra: &[IonSpectrum],
) -> Vec<AbsorberSummaryRow> {
    spectra
        .iter()
        .map(|spec| {
            let ew_ma = spec.ew_angstrom * 1000.0;
            let n_components = spec
                .voigt_fit
                .as_ref()
                .map_or(0, |f| f.components.len());
            let detection_flag = if ew_ma >= 30.0 {
                if spec.log10_n_cm2 >= 14.8 {
                    "SATURATED".to_string()
                } else {
                    "DETECTED".to_string()
                }
            } else {
                "UPPER_LIMIT".to_string()
            };
            AbsorberSummaryRow {
                sightline_id: sightline_id.to_string(),
                ion: spec.name.clone(),
                rest_wavelength_a: spec.lambda_a,
                log_n_total_cm2: spec.log10_n_cm2,
                ew_ma,
                n_components,
                v_centroid_kms: spec.v_centroid_kms,
                delta_v90_kms: spec.dv90_kms,
                impact_b_kpc,
                detection_flag,
            }
        })
        .collect()
}

/// Build an IVOA VOTable 1.4 document summarizing active sightline absorbers across all ions.
pub fn build_absorber_summary_votable(
    object_name: &str,
    suite: &str,
    redshift: f64,
    rows_data: &[AbsorberSummaryRow],
) -> VotableDocument {
    let fields = vec![
        VotableField {
            id: "sightline_id".into(),
            name: "sightline_id".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.id;meta.main".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("Unique sightline identifier".into()),
        },
        VotableField {
            id: "ion".into(),
            name: "ion".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("phys.atmol.ionStage".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("Ionic species identifier (HI through OVII)".into()),
        },
        VotableField {
            id: "rest_wavelength_a".into(),
            name: "rest_wavelength_a".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("em.wl".into()),
            unit: Some("AA".into()),
            arraysize: None,
            description: Some("Rest-frame transition wavelength in Angstroms".into()),
        },
        VotableField {
            id: "log_n_total_cm2".into(),
            name: "log_n_total_cm2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.columnDensity".into()),
            unit: Some("cm-2".into()),
            arraysize: None,
            description: Some("Total integrated log10 column density along sightline".into()),
        },
        VotableField {
            id: "ew_ma".into(),
            name: "ew_ma".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("spect.line.eqWidth".into()),
            unit: Some("mAA".into()),
            arraysize: None,
            description: Some("Rest-frame equivalent width in milli-Angstroms".into()),
        },
        VotableField {
            id: "n_components".into(),
            name: "n_components".into(),
            datatype: VotableDatatype::Int,
            ucd: Some("meta.number".into()),
            unit: None,
            arraysize: None,
            description: Some("Number of fitted Voigt velocity components".into()),
        },
        VotableField {
            id: "v_centroid_kms".into(),
            name: "v_centroid_kms".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.veloc".into()),
            unit: Some("km.s-1".into()),
            arraysize: None,
            description: Some("Column-density-weighted absorption velocity centroid".into()),
        },
        VotableField {
            id: "delta_v90_kms".into(),
            name: "delta_v90_kms".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.veloc.dispersion".into()),
            unit: Some("km.s-1".into()),
            arraysize: None,
            description: Some("Velocity width containing 90 percent of optical depth".into()),
        },
        VotableField {
            id: "impact_b_kpc".into(),
            name: "impact_b_kpc".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("pos.distance".into()),
            unit: Some("kpc".into()),
            arraysize: None,
            description: Some("Projected sightline impact parameter in physical kpc".into()),
        },
        VotableField {
            id: "detection_flag".into(),
            name: "detection_flag".into(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.code.qual".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: Some("Absorber detection / saturation classification flag".into()),
        },
    ];

    let rows = rows_data
        .iter()
        .map(|r| {
            vec![
                r.sightline_id.clone(),
                r.ion.clone(),
                format_float_cell(r.rest_wavelength_a, 4),
                format_float_cell(r.log_n_total_cm2, 4),
                format_float_cell(r.ew_ma, 3),
                r.n_components.to_string(),
                format_float_cell(r.v_centroid_kms, 3),
                format_float_cell(r.delta_v90_kms, 3),
                format_float_cell(r.impact_b_kpc, 3),
                r.detection_flag.clone(),
            ]
        })
        .collect();

    let safe_z = if redshift.is_finite() { redshift } else { 0.0 };
    VotableDocument {
        resource_name: "HaloSight_AbsorberSummary".into(),
        table_id: "cgs_absorber_summary".into(),
        table_name: format!("{object_name} Active Absorber Summary"),
        description: format!(
            "Per-ion sightline absorber summary (log N, W_lambda, N_comp, v_c, Delta v_90) generated by HaloSight v{ENGINE_VERSION} for {object_name} ({suite}, z={safe_z:.4})."
        ),
        coosys: VotableCoosys::default(),
        params: vec![
            VotableParam {
                name: "OBJECT".into(),
                value: object_name.to_string(),
                datatype: VotableDatatype::Char,
                ucd: Some("meta.id;src".into()),
                unit: None,
                arraysize: Some("*".into()),
                description: Some("Active simulated halo or object label".into()),
            },
            VotableParam {
                name: "SUITE".into(),
                value: suite.to_string(),
                datatype: VotableDatatype::Char,
                ucd: Some("meta.dataset".into()),
                unit: None,
                arraysize: Some("*".into()),
                description: Some("Hydrodynamic simulation suite".into()),
            },
            VotableParam {
                name: "REDSHIFT".into(),
                value: format!("{safe_z:.5}"),
                datatype: VotableDatatype::Double,
                ucd: Some("src.redshift".into()),
                unit: None,
                arraysize: None,
                description: Some("Snapshot cosmological redshift".into()),
            },
        ],
        fields,
        rows,
    }
}

/// Build an IVOA VOTable 1.4 document from a computed [`RadialProfileResult`].
pub fn build_radial_profiles_votable(
    object_name: &str,
    suite: &str,
    profile: &RadialProfileResult,
) -> VotableDocument {
    let fields = vec![
        VotableField {
            id: "r_kpc".into(),
            name: "r_kpc".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("pos.distance".into()),
            unit: Some("kpc".into()),
            arraysize: None,
            description: Some("Spherical shell center radius in physical kpc".into()),
        },
        VotableField {
            id: "r_over_r200c".into(),
            name: "r_over_r200c".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("pos.distance;arith.ratio".into()),
            unit: None,
            arraysize: None,
            description: Some("Radius normalized to halo virial radius R200c".into()),
        },
        VotableField {
            id: "n_e_cm3".into(),
            name: "n_e_cm3".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.density;phys.electron".into()),
            unit: Some("cm-3".into()),
            arraysize: None,
            description: Some("Volume-weighted electron number density".into()),
        },
        VotableField {
            id: "t_mw_k".into(),
            name: "t_mw_k".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.temperature".into()),
            unit: Some("K".into()),
            arraysize: None,
            description: Some("Mass-weighted gas temperature".into()),
        },
        VotableField {
            id: "t_sl_k".into(),
            name: "t_sl_k".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.temperature".into()),
            unit: Some("K".into()),
            arraysize: None,
            description: Some("Mazzotta+04 spectroscopic-like X-ray temperature".into()),
        },
        VotableField {
            id: "k_kev_cm2".into(),
            name: "k_kev_cm2".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.entropy".into()),
            unit: Some("keV.cm2".into()),
            arraysize: None,
            description: Some("Gas specific entropy K = kB T / n_e^(2/3)".into()),
        },
        VotableField {
            id: "p_th_kev_cm3".into(),
            name: "p_th_kev_cm3".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.pressure".into()),
            unit: Some("keV.cm-3".into()),
            arraysize: None,
            description: Some("Thermal gas pressure".into()),
        },
        VotableField {
            id: "t_cool_gyr".into(),
            name: "t_cool_gyr".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("time.cooling".into()),
            unit: Some("Gyr".into()),
            arraysize: None,
            description: Some("Radiative cooling timescale".into()),
        },
        VotableField {
            id: "tcool_over_tff".into(),
            name: "tcool_over_tff".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("time.cooling;arith.ratio".into()),
            unit: None,
            arraysize: None,
            description: Some("Voit+15 thermal instability precipitation ratio t_cool / t_ff".into()),
        },
        VotableField {
            id: "z_zsun".into(),
            name: "z_zsun".into(),
            datatype: VotableDatatype::Double,
            ucd: Some("phys.abund.Z".into()),
            unit: Some("Sun".into()),
            arraysize: None,
            description: Some("Mass-weighted gas metallicity in solar units".into()),
        },
        VotableField {
            id: "n_cells".into(),
            name: "n_cells".into(),
            datatype: VotableDatatype::Long,
            ucd: Some("meta.number".into()),
            unit: None,
            arraysize: None,
            description: Some("Number of Voronoi/SPH gas resolution elements in shell".into()),
        },
    ];

    let rows = profile
        .bins
        .iter()
        .map(|s| {
            let t_sl_k = s.t_sl_kev.map_or(f64::NAN, |kev| kev * 1.160_451_812e7);
            let p_th_kev_cm3 = s.pth_erg_cm3 / 1.602_176_634e-9;
            vec![
                format_float_cell(s.r_mid_kpc, 4),
                format_float_cell(s.r_over_r200, 5),
                format_sci_cell(s.ne_cm3, 5),
                format_sci_cell(s.t_mw_k, 5),
                format_sci_cell(t_sl_k, 5),
                format_float_cell(s.entropy_kev_cm2, 4),
                format_sci_cell(p_th_kev_cm3, 5),
                format_float_cell(s.tcool_gyr, 5),
                format_float_cell(s.tcool_over_tff, 4),
                format_float_cell(s.z_mw_zsun, 5),
                s.cell_count.to_string(),
            ]
        })
        .collect();

    let safe_r200 = if profile.r200c_kpc.is_finite() { profile.r200c_kpc } else { 0.0 };
    let safe_m200 = if profile.m200c_msun.is_finite() { profile.m200c_msun } else { 0.0 };
    VotableDocument {
        resource_name: "HaloSight_RadialProfiles".into(),
        table_id: "cgs_radial_profiles".into(),
        table_name: format!("{object_name} Radial Thermodynamic Profiles"),
        description: format!(
            "3D spherical radial thermodynamic profiles (n_e, T_mw, T_sl, K, P_th, t_cool/t_ff, Z) computed by HaloSight v{ENGINE_VERSION} for {object_name} ({suite})."
        ),
        coosys: VotableCoosys::default(),
        params: vec![
            VotableParam {
                name: "OBJECT".into(),
                value: object_name.to_string(),
                datatype: VotableDatatype::Char,
                ucd: Some("meta.id;src".into()),
                unit: None,
                arraysize: Some("*".into()),
                description: None,
            },
            VotableParam {
                name: "R200C_KPC".into(),
                value: format!("{safe_r200:.3}"),
                datatype: VotableDatatype::Double,
                ucd: Some("phys.size.radius".into()),
                unit: Some("kpc".into()),
                arraysize: None,
                description: Some("Virial radius R200c".into()),
            },
            VotableParam {
                name: "M200C_MSUN".into(),
                value: format!("{safe_m200:.4e}"),
                datatype: VotableDatatype::Double,
                ucd: Some("phys.mass".into()),
                unit: Some("solMass".into()),
                arraysize: None,
                description: Some("Virial mass M200c".into()),
            },
        ],
        fields,
        rows,
    }
}

/// Infer standard IVOA UCD1+ and VOUnit for common astrophysical catalog column names.
pub fn infer_column_ucd_unit(col_name: &str) -> (Option<String>, Option<String>) {
    let lower = col_name.trim().to_ascii_lowercase();
    if lower == "id"
        || lower == "ray_id"
        || lower == "sightline_id"
        || lower == "subhalo_id"
        || lower == "subhaloid"
        || lower == "object"
        || lower == "name"
    {
        return (Some("meta.id;meta.main".into()), None);
    }
    if lower.starts_with("logn") || lower.starts_with("log_n") || lower.contains("coldens") {
        return (Some("phys.columnDensity".into()), Some("cm-2".into()));
    }
    if lower.contains("b_kpc") || lower.contains("r200") || lower.ends_with("_kpc") || lower == "radius" {
        return (Some("pos.distance".into()), Some("kpc".into()));
    }
    if lower.contains("m200") || lower.contains("mstar") || lower.contains("mass") {
        return (Some("phys.mass".into()), Some("solMass".into()));
    }
    if lower.contains("sfr") {
        return (Some("phys.SFR".into()), Some("solMass.yr-1".into()));
    }
    if lower == "z" || lower == "redshift" {
        return (Some("src.redshift".into()), None);
    }
    if lower.contains("vel") || lower.contains("v_los") || lower.contains("sigma") {
        return (Some("phys.veloc".into()), Some("km.s-1".into()));
    }
    if lower.contains("angle") || lower.contains("azim") || lower.contains("inclin") || lower.ends_with("_deg") {
        return (Some("pos.posAng".into()), Some("deg".into()));
    }
    if lower.contains("temp") || lower == "log_t" {
        return (Some("phys.temperature".into()), Some("K".into()));
    }
    if lower.contains("metal") || lower == "log_z" {
        return (Some("phys.abund.Z".into()), Some("Sun".into()));
    }
    if lower.contains("chi2") {
        return (Some("stat.fit.chi2".into()), None);
    }
    if lower == "ra" || lower.ends_with("_ra") {
        return (Some("pos.eq.ra;meta.main".into()), Some("deg".into()));
    }
    if lower == "dec" || lower.ends_with("_dec") {
        return (Some("pos.eq.dec;meta.main".into()), Some("deg".into()));
    }
    (None, None)
}

/// Build an IVOA VOTable 1.4 document from an attached [`CatalogTable`].
pub fn build_catalog_table_votable(table: &CatalogTable, max_rows: usize) -> VotableDocument {
    let limit = max_rows.clamp(1, 25_000).min(table.row_count);
    let fields: Vec<VotableField> = table
        .columns
        .iter()
        .map(|col| {
            let datatype = match col.meta.dtype {
                CatalogColumnDtype::Float64 => VotableDatatype::Double,
                CatalogColumnDtype::Int64 => VotableDatatype::Long,
                CatalogColumnDtype::String => VotableDatatype::Char,
            };
            let (inferred_ucd, inferred_unit) = infer_column_ucd_unit(&col.meta.key);
            let unit = if col.meta.unit.is_empty() {
                inferred_unit
            } else {
                Some(col.meta.unit.clone())
            };
            VotableField {
                id: sanitize_xml_id(&col.meta.key),
                name: col.meta.key.clone(),
                datatype,
                ucd: inferred_ucd,
                unit,
                arraysize: if datatype == VotableDatatype::Char {
                    Some("*".into())
                } else {
                    None
                },
                description: if col.meta.description.is_empty() {
                    None
                } else {
                    Some(col.meta.description.clone())
                },
            }
        })
        .collect();

    let mut rows = Vec::with_capacity(limit);
    for r in 0..limit {
        let mut row = Vec::with_capacity(table.columns.len());
        for col in &table.columns {
            let cell = match col.meta.dtype {
                CatalogColumnDtype::Float64 => col
                    .values
                    .get(r)
                    .copied()
                    .filter(|v| v.is_finite())
                    .map(|v| format!("{v:.6}"))
                    .unwrap_or_default(),
                CatalogColumnDtype::Int64 => col
                    .int_values
                    .as_ref()
                    .and_then(|iv| iv.get(r).copied())
                    .map(|v| v.to_string())
                    .or_else(|| {
                        col.values
                            .get(r)
                            .copied()
                            .filter(|v| v.is_finite())
                            .map(f64::round)
                            .filter(|&v| v >= i64::MIN as f64 && v < 9_223_372_036_854_775_808.0)
                            .map(|v| format!("{}", v as i64))
                    })
                    .unwrap_or_default(),
                CatalogColumnDtype::String => col
                    .str_values
                    .as_ref()
                    .and_then(|sv| sv.get(r).cloned())
                    .unwrap_or_default(),
            };
            row.push(cell);
        }
        rows.push(row);
    }

    VotableDocument {
        resource_name: "HaloSight_Catalog".into(),
        table_id: sanitize_xml_id(&table.name),
        table_name: table.name.clone(),
        description: format!(
            "Galaxy/sightline catalog ({} rows, family {:?}) exported by HaloSight v{ENGINE_VERSION}.",
            rows.len(),
            table.family
        ),
        coosys: VotableCoosys::default(),
        params: vec![VotableParam {
            name: "SOURCE".into(),
            value: table.path.clone(),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.dataset".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: None,
        }],
        fields,
        rows,
    }
}

/// Validate dynamic catalog row/column/cell caps before materializing a dense VOTable.
pub fn validate_dynamic_catalog_rows(json_rows: &[Map<String, Value>]) -> Result<(), String> {
    if json_rows.len() > MAX_DYNAMIC_CATALOG_ROWS {
        return Err(format!(
            "catalog_rows count ({}) exceeds maximum allowed {MAX_DYNAMIC_CATALOG_ROWS}",
            json_rows.len()
        ));
    }
    let mut seen: BTreeSet<&str> = BTreeSet::new();
    for row in json_rows {
        for key in row.keys() {
            if seen.insert(key.as_str()) && seen.len() > MAX_DYNAMIC_CATALOG_COLS {
                return Err(format!(
                    "catalog_rows distinct column count exceeds maximum allowed {MAX_DYNAMIC_CATALOG_COLS}"
                ));
            }
        }
    }
    let cells = json_rows.len().saturating_mul(seen.len());
    if cells > MAX_DYNAMIC_CATALOG_CELLS {
        return Err(format!(
            "catalog_rows dense cell count ({} rows x {} cols = {cells}) exceeds maximum allowed {MAX_DYNAMIC_CATALOG_CELLS}",
            json_rows.len(),
            seen.len()
        ));
    }
    Ok(())
}

/// Fallible version of [`build_dynamic_catalog_votable`] that rejects inputs exceeding
/// [`MAX_DYNAMIC_CATALOG_ROWS`], [`MAX_DYNAMIC_CATALOG_COLS`], or [`MAX_DYNAMIC_CATALOG_CELLS`].
pub fn try_build_dynamic_catalog_votable(
    table_name: &str,
    description: &str,
    json_rows: &[Map<String, Value>],
) -> Result<VotableDocument, String> {
    validate_dynamic_catalog_rows(json_rows)?;
    Ok(build_dynamic_catalog_votable(
        table_name,
        description,
        json_rows,
    ))
}

/// Build an IVOA VOTable 1.4 document from dynamic JSON row objects (e.g., active sightline catalog or atlas slice).
/// Enforces strict row, column, and dense cell caps so untrusted inputs cannot trigger quadratic OOM.
pub fn build_dynamic_catalog_votable(
    table_name: &str,
    description: &str,
    json_rows: &[Map<String, Value>],
) -> VotableDocument {
    let capped_rows = &json_rows[..json_rows.len().min(MAX_DYNAMIC_CATALOG_ROWS)];
    let mut col_names: Vec<String> = Vec::new();
    let mut seen: BTreeSet<String> = BTreeSet::new();
    'outer: for row in capped_rows {
        for key in row.keys() {
            if seen.insert(key.clone()) {
                col_names.push(key.clone());
                if col_names.len() >= MAX_DYNAMIC_CATALOG_COLS {
                    break 'outer;
                }
            }
        }
    }
    let max_rows_for_cells = if col_names.is_empty() {
        capped_rows.len()
    } else {
        (MAX_DYNAMIC_CATALOG_CELLS / col_names.len()).min(capped_rows.len())
    };
    let effective_rows = &capped_rows[..max_rows_for_cells];

    let fields: Vec<VotableField> = col_names
        .iter()
        .map(|name| {
            let mut has_num = false;
            let mut has_str = false;
            let mut all_int = true;
            for row in effective_rows {
                match row.get(name) {
                    Some(Value::Number(n)) => {
                        has_num = true;
                        if n.as_i64().is_none() {
                            all_int = false;
                        }
                    }
                    Some(Value::String(s)) if !s.trim().is_empty() => {
                        has_str = true;
                        all_int = false;
                    }
                    _ => {}
                }
            }
            let datatype = if has_num && !has_str {
                if all_int {
                    VotableDatatype::Long
                } else {
                    VotableDatatype::Double
                }
            } else {
                VotableDatatype::Char
            };
            let (ucd, unit) = infer_column_ucd_unit(name);
            VotableField {
                id: sanitize_xml_id(name),
                name: name.clone(),
                datatype,
                ucd,
                unit,
                arraysize: if datatype == VotableDatatype::Char {
                    Some("*".into())
                } else {
                    None
                },
                description: None,
            }
        })
        .collect();

    let rows: Vec<Vec<String>> = effective_rows
        .iter()
        .map(|row| {
            col_names
                .iter()
                .map(|col| match row.get(col) {
                    Some(Value::String(s)) => s.clone(),
                    Some(Value::Number(n)) => n.to_string(),
                    Some(Value::Bool(b)) => b.to_string(),
                    _ => String::new(),
                })
                .collect()
        })
        .collect();

    VotableDocument {
        resource_name: "HaloSight_Catalog".into(),
        table_id: sanitize_xml_id(table_name),
        table_name: table_name.to_string(),
        description: description.to_string(),
        coosys: VotableCoosys::default(),
        params: vec![VotableParam {
            name: "GENERATOR".into(),
            value: format!("HaloSight v{ENGINE_VERSION}"),
            datatype: VotableDatatype::Char,
            ucd: Some("meta.software".into()),
            unit: None,
            arraysize: Some("*".into()),
            description: None,
        }],
        fields,
        rows,
    }
}

// ============================================================================
// 2. IVOA SAMP 1.3 Lockfile, Loopback Guard & XML-RPC Codec
// ============================================================================

/// Parsed IVOA SAMP Standard Profile lockfile (`~/.samp`).
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct SampLockfile {
    pub secret: String,
    pub hub_xmlrpc_url: String,
    pub profile_version: String,
}

fn unescape_java_properties_value(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    let mut chars = raw.chars();
    while let Some(c) = chars.next() {
        if c == '\\' {
            if let Some(next) = chars.next() {
                match next {
                    'n' => out.push('\n'),
                    'r' => out.push('\r'),
                    't' => out.push('\t'),
                    other => out.push(other),
                }
            }
        } else {
            out.push(c);
        }
    }
    out
}

/// Maximum accepted `~/.samp` lockfile size (64 KiB).
const MAX_SAMP_LOCKFILE_BYTES: usize = 64 * 1024;

/// Parse standard `~/.samp` key=value properties written by TOPCAT, Aladin, SAOImageDS9, or Astropy SAMP.
pub fn parse_samp_lockfile(content: &str) -> Result<SampLockfile, String> {
    if content.len() > MAX_SAMP_LOCKFILE_BYTES {
        return Err(format!(
            "SAMP lockfile size ({} bytes) exceeds maximum allowed {MAX_SAMP_LOCKFILE_BYTES} bytes",
            content.len()
        ));
    }
    let mut secret: Option<String> = None;
    let mut hub_url: Option<String> = None;
    let mut profile_version = "1.3".to_string();

    for line in content.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') || trimmed.starts_with('!') {
            continue;
        }
        if let Some((k, v)) = trimmed.split_once('=') {
            let key = k.trim();
            let val = unescape_java_properties_value(v.trim());
            match key {
                "samp.secret" => secret = Some(val),
                "samp.hub.xmlrpc.url" => hub_url = Some(val),
                "samp.profile.version" => profile_version = val,
                _ => {}
            }
        }
    }

    let secret = secret
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "SAMP lockfile missing samp.secret".to_string())?;
    if secret.chars().any(char::is_control) {
        return Err("SAMP lockfile samp.secret contains control characters".to_string());
    }
    if profile_version.chars().any(char::is_control) {
        return Err("SAMP lockfile samp.profile.version contains control characters".to_string());
    }
    let hub_xmlrpc_url = hub_url
        .filter(|s| !s.is_empty())
        .ok_or_else(|| "SAMP lockfile missing samp.hub.xmlrpc.url".to_string())?;

    validate_loopback_samp_url(&hub_xmlrpc_url)?;

    Ok(SampLockfile {
        secret,
        hub_xmlrpc_url,
        profile_version,
    })
}

/// Strictly enforce loopback-only SAMP hub URLs (`http://127.0.0.1[:port]/...`,
/// `http://localhost[:port]/...`, `http://[::1][:port]/...`). Rejects external hosts,
/// non-HTTP schemes, and credentialed URLs to prevent SSRF via tampered `~/.samp`.
pub fn validate_loopback_samp_url(url: &str) -> Result<(), String> {
    if url
        .chars()
        .any(|c| c.is_control() || (c.is_whitespace() && !matches!(c, ' ' | '\t')))
    {
        return Err("SAMP hub URL contains whitespace or control characters".to_string());
    }
    let trimmed = url.trim();
    if trimmed.is_empty()
        || trimmed
            .chars()
            .any(|c| c.is_whitespace() || c.is_control())
    {
        return Err("SAMP hub URL is empty or contains whitespace/control characters".to_string());
    }
    if trimmed.contains('\\') {
        return Err("SAMP hub URL must not contain backslashes".to_string());
    }
    let rest = trimmed
        .strip_prefix("http://")
        .ok_or_else(|| "SAMP hub URL must use plain loopback http:// scheme".to_string())?;
    let authority = rest.split('/').next().unwrap_or("");
    if authority.is_empty() || authority.contains('@') {
        return Err("SAMP hub URL authority is invalid or contains userinfo".to_string());
    }

    let (host, port_opt) = if let Some(after_bracket) = authority.strip_prefix('[') {
        let end = after_bracket
            .find(']')
            .ok_or_else(|| "Invalid IPv6 host in SAMP hub URL".to_string())?;
        let h = &after_bracket[..end];
        let tail = &after_bracket[end + 1..];
        let p = if let Some(port_s) = tail.strip_prefix(':') {
            Some(port_s)
        } else if tail.is_empty() {
            None
        } else {
            return Err("Invalid IPv6 authority suffix in SAMP hub URL".to_string());
        };
        (h.to_ascii_lowercase(), p)
    } else if let Some((h, p)) = authority.rsplit_once(':') {
        (h.to_ascii_lowercase(), Some(p))
    } else {
        (authority.to_ascii_lowercase(), None)
    };

    if !matches!(host.as_str(), "127.0.0.1" | "localhost" | "::1") {
        return Err(format!(
            "Refusing non-loopback SAMP hub host '{host}' (only 127.0.0.1, localhost, and ::1 are allowed)"
        ));
    }
    if let Some(p) = port_opt {
        let port = if !p.is_empty() && p.bytes().all(|b| b.is_ascii_digit()) {
            p.parse::<u16>().ok().filter(|&n| n > 0)
        } else {
            None
        };
        if port.is_none() {
            return Err(format!("Invalid TCP port '{p}' in SAMP hub URL"));
        }
    }
    Ok(())
}

/// Minimal pure-Rust XML-RPC value tree covering all IVOA SAMP 1.3 data types.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum XmlRpcValue {
    String(String),
    Int(i64),
    Bool(bool),
    Struct(BTreeMap<String, XmlRpcValue>),
    Array(Vec<XmlRpcValue>),
}

impl XmlRpcValue {
    pub fn as_str(&self) -> Option<&str> {
        match self {
            Self::String(s) => Some(s.as_str()),
            _ => None,
        }
    }

    pub fn as_struct(&self) -> Option<&BTreeMap<String, XmlRpcValue>> {
        match self {
            Self::Struct(map) => Some(map),
            _ => None,
        }
    }

    pub fn as_array(&self) -> Option<&[XmlRpcValue]> {
        match self {
            Self::Array(items) => Some(items.as_slice()),
            _ => None,
        }
    }

    fn write_xml(&self, out: &mut String) {
        out.push_str("<value>");
        match self {
            Self::String(s) => {
                out.push_str("<string>");
                push_escaped_xml(out, s);
                out.push_str("</string>");
            }
            Self::Int(n) => {
                let _ = write!(out, "<int>{n}</int>");
            }
            Self::Bool(b) => {
                out.push_str(if *b {
                    "<boolean>1</boolean>"
                } else {
                    "<boolean>0</boolean>"
                });
            }
            Self::Struct(map) => {
                out.push_str("<struct>");
                for (k, v) in map {
                    out.push_str("<member><name>");
                    push_escaped_xml(out, k);
                    out.push_str("</name>");
                    v.write_xml(out);
                    out.push_str("</member>");
                }
                out.push_str("</struct>");
            }
            Self::Array(items) => {
                out.push_str("<array><data>");
                for item in items {
                    item.write_xml(out);
                }
                out.push_str("</data></array>");
            }
        }
        out.push_str("</value>");
    }
}

/// Build an XML-RPC `<methodCall>` payload for SAMP 1.3 hub RPCs.
pub fn build_xmlrpc_call(method_name: &str, params: &[XmlRpcValue]) -> String {
    let mut xml = String::with_capacity(512);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n<methodCall><methodName>");
    push_escaped_xml(&mut xml, method_name);
    xml.push_str("</methodName><params>");
    for p in params {
        xml.push_str("<param>");
        p.write_xml(&mut xml);
        xml.push_str("</param>");
    }
    xml.push_str("</params></methodCall>");
    xml
}

/// Build an XML-RPC `<methodResponse>` payload (useful for mock SAMP hubs in tests).
pub fn build_xmlrpc_response(value: &XmlRpcValue) -> String {
    let mut xml = String::with_capacity(256);
    xml.push_str("<?xml version=\"1.0\" encoding=\"UTF-8\"?>\n");
    xml.push_str("<methodResponse><params><param>");
    value.write_xml(&mut xml);
    xml.push_str("</param></params></methodResponse>");
    xml
}

const MAX_XMLRPC_BYTES: usize = 16 * 1024 * 1024;
const MAX_XMLRPC_DEPTH: usize = 64;
const MAX_XMLRPC_COLLECTION_LEN: usize = 100_000;
const MAX_XMLRPC_NODES: usize = 200_000;

struct XmlCursor<'a> {
    src: &'a str,
    pos: usize,
    remaining_nodes: usize,
}

impl<'a> XmlCursor<'a> {
    fn new(src: &'a str) -> Self {
        Self {
            src,
            pos: 0,
            remaining_nodes: MAX_XMLRPC_NODES,
        }
    }

    fn rest(&self) -> &'a str {
        &self.src[self.pos..]
    }

    fn skip_ws(&mut self) {
        while let Some(ch) = self.rest().chars().next() {
            if ch.is_whitespace() {
                self.pos += ch.len_utf8();
            } else {
                break;
            }
        }
    }

    fn consume_literal(&mut self, lit: &str) -> bool {
        self.skip_ws();
        if self.rest().starts_with(lit) {
            self.pos += lit.len();
            true
        } else {
            false
        }
    }

    fn read_until(&mut self, needle: &str) -> Option<&'a str> {
        let rel = self.rest().find(needle)?;
        let slice = &self.src[self.pos..self.pos + rel];
        self.pos += rel + needle.len();
        Some(slice)
    }

    fn parse_value(&mut self, depth: usize) -> Result<XmlRpcValue, String> {
        if depth > MAX_XMLRPC_DEPTH {
            return Err(format!(
                "XML-RPC nesting depth exceeds maximum allowed ({MAX_XMLRPC_DEPTH})"
            ));
        }
        if self.remaining_nodes == 0 {
            return Err(format!(
                "XML-RPC value node count exceeds maximum allowed ({MAX_XMLRPC_NODES})"
            ));
        }
        self.remaining_nodes -= 1;
        if !self.consume_literal("<value>") {
            return Err("Expected <value> in XML-RPC payload".to_string());
        }
        self.skip_ws();
        let val = if self.consume_literal("<string>") {
            let s = self
                .read_until("</string>")
                .ok_or_else(|| "Unterminated <string>".to_string())?;
            XmlRpcValue::String(unescape_xml(s))
        } else if self.consume_literal("<string/>") {
            XmlRpcValue::String(String::new())
        } else if self.consume_literal("<int>") {
            let s = self
                .read_until("</int>")
                .ok_or_else(|| "Unterminated <int>".to_string())?;
            let n = s
                .trim()
                .parse::<i64>()
                .map_err(|_| format!("Invalid <int> value '{}'", s.trim()))?;
            XmlRpcValue::Int(n)
        } else if self.consume_literal("<i4>") {
            let s = self
                .read_until("</i4>")
                .ok_or_else(|| "Unterminated <i4>".to_string())?;
            let n = s
                .trim()
                .parse::<i64>()
                .map_err(|_| format!("Invalid <i4> value '{}'", s.trim()))?;
            XmlRpcValue::Int(n)
        } else if self.consume_literal("<boolean>") {
            let s = self
                .read_until("</boolean>")
                .ok_or_else(|| "Unterminated <boolean>".to_string())?;
            let b = match s.trim() {
                "1" | "true" => true,
                "0" | "false" => false,
                other => return Err(format!("Invalid <boolean> value '{other}'")),
            };
            XmlRpcValue::Bool(b)
        } else if self.consume_literal("<struct>") {
            let mut map = BTreeMap::new();
            loop {
                self.skip_ws();
                if self.consume_literal("</struct>") {
                    break;
                }
                if map.len() >= MAX_XMLRPC_COLLECTION_LEN {
                    return Err(format!(
                        "XML-RPC <struct> exceeds maximum member count ({MAX_XMLRPC_COLLECTION_LEN})"
                    ));
                }
                if !self.consume_literal("<member>") {
                    return Err("Expected <member> inside <struct>".to_string());
                }
                if !self.consume_literal("<name>") {
                    return Err("Expected <name> inside <member>".to_string());
                }
                let key = self
                    .read_until("</name>")
                    .ok_or_else(|| "Unterminated <name>".to_string())?;
                let v = self.parse_value(depth + 1)?;
                if !self.consume_literal("</member>") {
                    return Err("Expected </member>".to_string());
                }
                map.insert(unescape_xml(key.trim()), v);
            }
            XmlRpcValue::Struct(map)
        } else if self.consume_literal("<struct/>") {
            XmlRpcValue::Struct(BTreeMap::new())
        } else if self.consume_literal("<array>") {
            let mut items = Vec::new();
            if self.consume_literal("<data>") {
                loop {
                    self.skip_ws();
                    if self.consume_literal("</data>") {
                        break;
                    }
                    if items.len() >= MAX_XMLRPC_COLLECTION_LEN {
                        return Err(format!(
                            "XML-RPC <array> exceeds maximum element count ({MAX_XMLRPC_COLLECTION_LEN})"
                        ));
                    }
                    items.push(self.parse_value(depth + 1)?);
                }
            } else {
                let _ = self.consume_literal("<data/>");
            }
            if !self.consume_literal("</array>") {
                return Err("Expected </array>".to_string());
            }
            XmlRpcValue::Array(items)
        } else {
            // XML-RPC spec allows bare text inside <value>...</value> as implicit string
            let raw = self
                .read_until("</value>")
                .ok_or_else(|| "Unterminated bare <value>".to_string())?;
            return Ok(XmlRpcValue::String(unescape_xml(raw.trim())));
        };
        if !self.consume_literal("</value>") {
            return Err("Expected </value>".to_string());
        }
        Ok(val)
    }
}

/// Parse an XML-RPC `<methodResponse>` string into an [`XmlRpcValue`], propagating `<fault>` errors.
pub fn parse_xmlrpc_response(xml: &str) -> Result<XmlRpcValue, String> {
    if xml.len() > MAX_XMLRPC_BYTES {
        return Err(format!(
            "XML-RPC response ({} bytes) exceeds maximum allowed size ({MAX_XMLRPC_BYTES} bytes)",
            xml.len()
        ));
    }
    let is_fault = match (xml.find("<fault>"), xml.find("<params>")) {
        (Some(f), Some(p)) => f < p,
        (Some(_), None) => true,
        _ => false,
    };
    if is_fault {
        if let Some(fault_pos) = xml.find("<fault>") {
            let mut cur = XmlCursor::new(&xml[fault_pos + "<fault>".len()..]);
            if let Ok(XmlRpcValue::Struct(map)) = cur.parse_value(0) {
                let msg = map
                    .get("faultString")
                    .and_then(XmlRpcValue::as_str)
                    .unwrap_or("SAMP hub returned XML-RPC fault");
                return Err(format!("SAMP XML-RPC fault: {msg}"));
            }
            return Err("SAMP hub returned XML-RPC fault".to_string());
        }
    }
    let param_pos = xml
        .find("<value>")
        .ok_or_else(|| "XML-RPC response missing <value>".to_string())?;
    let mut cur = XmlCursor::new(&xml[param_pos..]);
    cur.parse_value(0)
}

/// Build the SAMP 1.3 `samp.hub.notifyAll` message struct for `table.load.votable`,
/// `image.load.fits`, `spectrum.load.ssa-generic`, or `coord.pointAt.sky`.
pub fn build_samp_message(
    mtype: &str,
    url: Option<&str>,
    name: &str,
    table_id: Option<&str>,
    ra_deg: Option<f64>,
    dec_deg: Option<f64>,
) -> XmlRpcValue {
    let mut params = BTreeMap::new();
    match mtype {
        "coord.pointAt.sky" => {
            let safe_ra = ra_deg.filter(|v| v.is_finite()).unwrap_or(0.0);
            let safe_dec = dec_deg.filter(|v| v.is_finite()).unwrap_or(0.0);
            params.insert("ra".into(), XmlRpcValue::String(format!("{safe_ra:.6}")));
            params.insert("dec".into(), XmlRpcValue::String(format!("{safe_dec:.6}")));
        }
        _ => {
            if let Some(u) = url {
                params.insert("url".into(), XmlRpcValue::String(u.to_string()));
            }
            params.insert("name".into(), XmlRpcValue::String(name.to_string()));
            if let Some(tid) = table_id {
                params.insert("table-id".into(), XmlRpcValue::String(tid.to_string()));
            }
            if mtype == "spectrum.load.ssa-generic" {
                let mut meta = BTreeMap::new();
                meta.insert("Title".into(), XmlRpcValue::String(name.to_string()));
                params.insert("meta".into(), XmlRpcValue::Struct(meta));
            }
        }
    }
    let mut msg = BTreeMap::new();
    msg.insert("samp.mtype".into(), XmlRpcValue::String(mtype.to_string()));
    msg.insert("samp.params".into(), XmlRpcValue::Struct(params));
    XmlRpcValue::Struct(msg)
}

// ============================================================================
// 3. Shareable Reproducible `.cgs.json` Session Bundle (`CgsSessionBundleV1`)
// ============================================================================

pub const SESSION_BUNDLE_SCHEMA: &str = "cgs-session-bundle";
pub const SESSION_BUNDLE_VERSION: &str = "1.0";

/// Camera state captured inside a reproducible `.cgs.json` session bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionCameraState {
    #[serde(default = "default_cam_projection")]
    pub projection: String,
    #[serde(default = "default_cam_fov")]
    pub fov: f64,
    #[serde(default = "default_cam_az")]
    pub azimuth_deg: f64,
    #[serde(default = "default_cam_el")]
    pub elevation_deg: f64,
    #[serde(default = "default_cam_dist")]
    pub distance: f64,
}

fn default_cam_projection() -> String {
    "perspective".to_string()
}
fn default_cam_fov() -> f64 {
    45.0
}
fn default_cam_az() -> f64 {
    38.0
}
fn default_cam_el() -> f64 {
    26.0
}
fn default_cam_dist() -> f64 {
    1.85
}

impl Default for SessionCameraState {
    fn default() -> Self {
        Self {
            projection: default_cam_projection(),
            fov: default_cam_fov(),
            azimuth_deg: default_cam_az(),
            elevation_deg: default_cam_el(),
            distance: default_cam_dist(),
        }
    }
}

/// Sightline geometry captured in a `.cgs.json` session bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionSightlineState {
    #[serde(default = "default_impact_b")]
    pub impact_b: f64,
    #[serde(default)]
    pub b_kpc: f64,
    #[serde(default)]
    pub azimuth_deg: f64,
    #[serde(default = "default_inclination")]
    pub inclination_deg: f64,
    #[serde(default)]
    pub selected_sightline_id: Option<String>,
    #[serde(default)]
    pub custom_ray_active: bool,
}

fn default_impact_b() -> f64 {
    0.28
}
fn default_inclination() -> f64 {
    60.0
}

impl Default for SessionSightlineState {
    fn default() -> Self {
        Self {
            impact_b: default_impact_b(),
            b_kpc: 45.0,
            azimuth_deg: 0.0,
            inclination_deg: default_inclination(),
            selected_sightline_id: None,
            custom_ray_active: false,
        }
    }
}

/// Spectrograph / instrument configuration captured in a `.cgs.json` session bundle.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionInstrumentState {
    #[serde(default = "default_ruv")]
    pub r_uv: f64,
    #[serde(default = "default_reuv")]
    pub r_euv: f64,
    #[serde(default = "default_rxray")]
    pub r_xray: f64,
    #[serde(default = "default_snr")]
    pub snr: f64,
    #[serde(default = "default_vel_window")]
    pub vel_window_kms: f64,
    /// Turbulent broadening [km/s]; absent in a bundle saved before it was stored, which leaves the
    /// fingerprint of that bundle unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b_turb_kms: Option<f64>,
    /// Requested sightline estimator (`auto`, `kernel`, `nearest_cell`); absent in an older bundle, as above.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub estimator: Option<String>,
    #[serde(default = "default_cloudy_model")]
    pub cloudy_model: String,
    #[serde(default = "default_true")]
    pub show_intrinsic: bool,
    #[serde(default = "default_true")]
    pub show_noise: bool,
    #[serde(default = "default_true")]
    pub show_voigt_fit: bool,
}

fn default_ruv() -> f64 {
    18_000.0
}
fn default_reuv() -> f64 {
    10_000.0
}
fn default_rxray() -> f64 {
    2_000.0
}
fn default_snr() -> f64 {
    25.0
}
fn default_vel_window() -> f64 {
    600.0
}
/// Bundles without the field predate it and were made with c17.03 / FG11, whatever the default is
/// today (the rule of `default_model_id` in `ionization.rs`).
fn default_cloudy_model() -> String {
    crate::ionization::IonizationModel::Cloudy17Fg11.id().to_string()
}
fn default_true() -> bool {
    true
}

impl Default for SessionInstrumentState {
    fn default() -> Self {
        Self {
            r_uv: default_ruv(),
            r_euv: default_reuv(),
            r_xray: default_rxray(),
            snr: default_snr(),
            vel_window_kms: default_vel_window(),
            b_turb_kms: None,
            estimator: None,
            cloudy_model: default_cloudy_model(),
            show_intrinsic: true,
            show_noise: true,
            show_voigt_fit: true,
        }
    }
}

/// Deterministic core payload of a `.cgs.json` session bundle (hashed with SHA-256).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SessionStatePayload {
    pub scale: String,
    pub object_id: String,
    pub galaxy_label: String,
    pub suite: String,
    #[serde(default)]
    pub snapshot_source: Option<String>,
    #[serde(default)]
    pub redshift: f64,
    #[serde(default)]
    pub r200c_kpc: Option<f64>,
    #[serde(default = "default_field")]
    pub active_field: String,
    #[serde(default = "default_render_mode")]
    pub render_mode: String,
    #[serde(default)]
    pub active_emission_line: Option<String>,
    #[serde(default = "default_theme")]
    pub theme: String,
    #[serde(default = "default_layout")]
    pub layout_mode: String,
    #[serde(default = "default_active_tab")]
    pub active_tab: String,
    #[serde(default)]
    pub camera: SessionCameraState,
    #[serde(default)]
    pub sightline: SessionSightlineState,
    #[serde(default)]
    pub instrument: SessionInstrumentState,
    #[serde(default)]
    pub layers: Value,
    #[serde(default)]
    pub transfer: Value,
    #[serde(default)]
    pub active_overlays: Vec<String>,
    #[serde(default)]
    pub active_modules: Vec<String>,
    #[serde(default)]
    pub filters: Value,
    #[serde(default)]
    pub favorites: Vec<String>,
    #[serde(default)]
    pub extra: BTreeMap<String, Value>,
}

fn default_field() -> String {
    "OVI".to_string()
}
fn default_render_mode() -> String {
    "absorption".to_string()
}
fn default_theme() -> String {
    "dark".to_string()
}
fn default_layout() -> String {
    "split".to_string()
}
fn default_active_tab() -> String {
    "spectra".to_string()
}

/// Complete shareable `.cgs.json` session bundle with schema version and SHA-256 integrity hash.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CgsSessionBundleV1 {
    pub schema: String,
    #[serde(rename = "schemaVersion")]
    pub schema_version: u32,
    pub bundle_version: String,
    pub cgs_version: String,
    pub created_at_utc: String,
    pub sha256_fingerprint: String,
    pub state: SessionStatePayload,
}

/// Validation report returned by [`validate_session_bundle`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SessionValidationReport {
    pub valid: bool,
    pub integrity_verified: bool,
    pub computed_sha256: String,
    pub declared_sha256: Option<String>,
    pub warnings: Vec<String>,
    pub errors: Vec<String>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub normalized_bundle: Option<CgsSessionBundleV1>,
}

/// Canonicalize a JSON value recursively by sorting object keys deterministically.
fn canonicalize_json(value: &Value) -> Value {
    match value {
        Value::Object(map) => {
            let mut sorted: BTreeMap<&str, Value> = BTreeMap::new();
            for (k, v) in map {
                sorted.insert(k.as_str(), canonicalize_json(v));
            }
            let mut out = Map::new();
            for (k, v) in sorted {
                out.insert(k.to_string(), v);
            }
            Value::Object(out)
        }
        Value::Array(arr) => Value::Array(arr.iter().map(canonicalize_json).collect()),
        other => other.clone(),
    }
}

/// Compute deterministic SHA-256 hex digest over the canonical JSON serialization of [`SessionStatePayload`].
pub fn compute_session_fingerprint(state: &SessionStatePayload) -> String {
    let val = serde_json::to_value(state).unwrap_or(Value::Null);
    let canon = canonicalize_json(&val);
    let bytes = serde_json::to_vec(&canon).unwrap_or_default();
    sha256_hex(&bytes)
}

/// Build a signed, versioned [`CgsSessionBundleV1`] from a [`SessionStatePayload`].
pub fn export_session_bundle(
    state: SessionStatePayload,
    created_at_utc: impl Into<String>,
) -> CgsSessionBundleV1 {
    let sha256_fingerprint = compute_session_fingerprint(&state);
    CgsSessionBundleV1 {
        schema: SESSION_BUNDLE_SCHEMA.to_string(),
        schema_version: 1,
        bundle_version: SESSION_BUNDLE_VERSION.to_string(),
        cgs_version: ENGINE_VERSION.to_string(),
        created_at_utc: created_at_utc.into(),
        sha256_fingerprint,
        state,
    }
}

/// Validate a `.cgs.json` bundle (accepts both `CgsSessionBundleV1` and legacy flat `cgs-session` v1 payloads).
pub fn validate_session_bundle(raw: &Value) -> SessionValidationReport {
    let Some(obj) = raw.as_object() else {
        return SessionValidationReport {
            valid: false,
            integrity_verified: false,
            computed_sha256: String::new(),
            declared_sha256: None,
            warnings: vec![],
            errors: vec!["Session bundle must be a JSON object.".to_string()],
            normalized_bundle: None,
        };
    };

    let mut warnings = Vec::new();
    let mut errors = Vec::new();

    if let Some(schema) = obj.get("schema").and_then(Value::as_str) {
        if !schema.to_ascii_lowercase().contains("cgs") {
            errors.push(format!("Unrecognized session schema '{schema}'."));
        }
    }

    let version_ok = obj
        .get("schemaVersion")
        .or_else(|| obj.get("schema_version"))
        .and_then(|v| {
            v.as_u64()
                .or_else(|| v.as_str().and_then(|s| s.trim_start_matches('v').split('.').next()?.parse::<u64>().ok()))
        })
        .or_else(|| {
            obj.get("schema")
                .and_then(Value::as_str)
                .and_then(|s| s.rsplit_once('/'))
                .and_then(|(_, ver)| ver.trim_start_matches('v').parse::<u64>().ok())
        });
    match version_ok {
        Some(1) => {}
        Some(v) => errors.push(format!("Unsupported schemaVersion v{v} (expected v1).")),
        None => errors.push("Missing schemaVersion field (expected 1).".to_string()),
    }

    // Try full CgsSessionBundleV1 first
    if obj.contains_key("state") {
        match serde_json::from_value::<CgsSessionBundleV1>(raw.clone()) {
            Ok(bundle) => {
                let scale_up = bundle.state.scale.trim().to_ascii_uppercase();
                if !matches!(scale_up.as_str(), "ISM" | "CGM" | "ICM" | "IGM") {
                    errors.push(format!("Invalid cosmic scale '{}'.", bundle.state.scale));
                }
                if bundle.state.object_id.trim().is_empty() {
                    errors.push("Session state missing object_id.".to_string());
                }
                if !bundle.state.sightline.impact_b.is_finite()
                    || bundle.state.sightline.impact_b < 0.0
                    || bundle.state.sightline.impact_b > 1.0
                {
                    warnings.push("Normalized impact_b outside [0, 1]; will clamp on restore.".to_string());
                }
                if !bundle.state.instrument.snr.is_finite() || bundle.state.instrument.snr <= 0.0 {
                    warnings.push("Instrument S/N non-positive; fallback S/N will apply.".to_string());
                }

                let computed = compute_session_fingerprint(&bundle.state);
                let declared = if bundle.sha256_fingerprint.trim().is_empty() {
                    None
                } else {
                    Some(bundle.sha256_fingerprint.clone())
                };
                let integrity_verified = declared
                    .as_deref()
                    .is_some_and(|d| d.eq_ignore_ascii_case(&computed));
                if declared.is_some() && !integrity_verified {
                    warnings.push(
                        "SHA-256 fingerprint mismatch: bundle was edited after export (state is still readable)."
                            .to_string(),
                    );
                }
                return SessionValidationReport {
                    valid: errors.is_empty(),
                    integrity_verified,
                    computed_sha256: computed,
                    declared_sha256: declared,
                    warnings,
                    errors,
                    normalized_bundle: Some(bundle),
                };
            }
            Err(e) => {
                errors.push(format!("Failed to parse CgsSessionBundleV1 state: {e}"));
                return SessionValidationReport {
                    valid: false,
                    integrity_verified: false,
                    computed_sha256: String::new(),
                    declared_sha256: None,
                    warnings,
                    errors,
                    normalized_bundle: None,
                };
            }
        }
    }

    // Legacy flat `cgs-session` v1 upgrade path
    let scale = obj
        .get("scale")
        .and_then(Value::as_str)
        .unwrap_or("CGM")
        .to_ascii_uppercase();
    let object_id = obj
        .get("objectId")
        .or_else(|| obj.get("object_id"))
        .and_then(Value::as_str)
        .unwrap_or("")
        .to_string();
    if object_id.is_empty() {
        errors.push("Legacy session missing objectId.".to_string());
    }
    if !matches!(scale.as_str(), "ISM" | "CGM" | "ICM" | "IGM") {
        errors.push(format!("Invalid cosmic scale '{scale}'."));
    }

    let ray = obj.get("ray").and_then(Value::as_object);
    let sc = obj.get("spectraControls").and_then(Value::as_object);
    let state = SessionStatePayload {
        scale,
        object_id,
        galaxy_label: obj
            .get("galaxyLabel")
            .and_then(Value::as_str)
            .unwrap_or("Halo")
            .to_string(),
        suite: obj
            .get("suite")
            .and_then(Value::as_str)
            .unwrap_or("TNG50-1")
            .to_string(),
        snapshot_source: None,
        redshift: obj.get("redshift").and_then(Value::as_f64).unwrap_or(0.0),
        r200c_kpc: obj.get("rVirKpc").and_then(Value::as_f64),
        active_field: obj
            .get("activeField")
            .and_then(Value::as_str)
            .unwrap_or("OVI")
            .to_string(),
        render_mode: obj
            .get("renderMode")
            .and_then(Value::as_str)
            .unwrap_or("absorption")
            .to_string(),
        active_emission_line: obj
            .get("activeEmissionLine")
            .and_then(Value::as_str)
            .map(String::from),
        theme: obj
            .get("theme")
            .and_then(Value::as_str)
            .unwrap_or("dark")
            .to_string(),
        layout_mode: obj
            .get("layoutMode")
            .and_then(Value::as_str)
            .unwrap_or("split")
            .to_string(),
        active_tab: obj
            .get("activeTab")
            .and_then(Value::as_str)
            .unwrap_or("spectra")
            .to_string(),
        camera: SessionCameraState::default(),
        sightline: SessionSightlineState {
            impact_b: ray
                .and_then(|r| r.get("impactB"))
                .and_then(Value::as_f64)
                .unwrap_or(0.28),
            b_kpc: obj.get("bKpc").and_then(Value::as_f64).unwrap_or(45.0),
            azimuth_deg: ray
                .and_then(|r| r.get("azimuthDeg"))
                .and_then(Value::as_f64)
                .unwrap_or(0.0),
            inclination_deg: ray
                .and_then(|r| r.get("inclinationDeg"))
                .and_then(Value::as_f64)
                .unwrap_or(60.0),
            selected_sightline_id: obj
                .get("selectedSightlineId")
                .and_then(Value::as_str)
                .map(String::from),
            custom_ray_active: obj
                .get("customRayActive")
                .and_then(Value::as_bool)
                .unwrap_or(false),
        },
        instrument: SessionInstrumentState {
            r_uv: sc.and_then(|s| s.get("rUV")).and_then(Value::as_f64).unwrap_or(18_000.0),
            r_euv: sc.and_then(|s| s.get("rEUV")).and_then(Value::as_f64).unwrap_or(10_000.0),
            r_xray: sc.and_then(|s| s.get("rXray")).and_then(Value::as_f64).unwrap_or(2_000.0),
            snr: sc.and_then(|s| s.get("snr")).and_then(Value::as_f64).unwrap_or(25.0),
            vel_window_kms: sc
                .and_then(|s| s.get("velWindow"))
                .and_then(Value::as_f64)
                .unwrap_or(600.0),
            b_turb_kms: sc.and_then(|s| s.get("bTurbKms")).and_then(Value::as_f64),
            estimator: sc.and_then(|s| s.get("estimator")).and_then(Value::as_str).map(String::from),
            cloudy_model: obj
                .get("analysis")
                .and_then(|a| a.get("cloudyModel"))
                .and_then(Value::as_str)
                .map_or_else(default_cloudy_model, String::from),
            show_intrinsic: sc
                .and_then(|s| s.get("showIntrinsic"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            show_noise: sc
                .and_then(|s| s.get("showNoise"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
            show_voigt_fit: sc
                .and_then(|s| s.get("showVoigtFit"))
                .and_then(Value::as_bool)
                .unwrap_or(true),
        },
        layers: obj.get("layers").cloned().unwrap_or(Value::Null),
        transfer: obj.get("transfer").cloned().unwrap_or(Value::Null),
        active_overlays: vec![],
        active_modules: vec![],
        filters: Value::Null,
        favorites: obj
            .get("favorites")
            .and_then(Value::as_array)
            .map(|a| a.iter().filter_map(Value::as_str).map(String::from).collect())
            .unwrap_or_default(),
        extra: BTreeMap::new(),
    };

    warnings.push("Upgraded legacy flat cgs-session v1 file to CgsSessionBundleV1.".to_string());
    let bundle = export_session_bundle(state, "upgraded-legacy");
    let computed = bundle.sha256_fingerprint.clone();

    SessionValidationReport {
        valid: errors.is_empty(),
        integrity_verified: false,
        computed_sha256: computed,
        declared_sha256: None,
        warnings,
        errors,
        normalized_bundle: Some(bundle),
    }
}

// ============================================================================
// 4. Dynamic Auto-BibTeX & AAS `\software{}` / Methods Generator
// ============================================================================

/// Active session context passed to [`generate_citations`].
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct CitationContext {
    #[serde(default)]
    pub suite: String,
    #[serde(default)]
    pub scale: String,
    #[serde(default)]
    pub galaxy_label: String,
    #[serde(default)]
    pub redshift: f64,
    #[serde(default)]
    pub cloudy_model: String,
    #[serde(default)]
    pub render_mode: String,
    #[serde(default)]
    pub active_overlays: Vec<String>,
    #[serde(default)]
    pub active_modules: Vec<String>,
    #[serde(default)]
    pub include_vo_interop: bool,
}

/// Single verified ADS BibTeX citation record.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub struct BibtexEntry {
    pub key: String,
    pub category: String,
    pub short_label: String,
    pub bibcode: String,
    pub reason: String,
    pub bibtex: String,
}

/// Complete generated citation package.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CitationsBundle {
    pub entries: Vec<BibtexEntry>,
    pub bibtex: String,
    pub methods_latex: String,
    pub software_latex: String,
}

struct StaticCitation {
    key: &'static str,
    category: &'static str,
    short_label: &'static str,
    bibcode: &'static str,
    bibtex: &'static str,
}

const CITATION_DB: &[StaticCitation] = &[
    // --- Simulations ---
    StaticCitation {
        key: "Pillepich2018",
        category: "Simulation",
        short_label: "Pillepich et al. (2018)",
        bibcode: "2018MNRAS.473.4077P",
        bibtex: "@ARTICLE{Pillepich2018,\n  author = {{Pillepich}, Annalisa and {Springel}, Volker and {Nelson}, Dylan and {Genel}, Shy and {Naiman}, Jill and {Pakmor}, R{\\\"u}diger and {Hernquist}, Lars and {Torrey}, Paul and {Vogelsberger}, Mark and {Weinberger}, Rainer and {Marinacci}, Federico},\n  title = \"{Simulating galaxy formation with the IllustrisTNG model}\",\n  journal = {\\mnras},\n  year = 2018,\n  month = jan,\n  volume = {473},\n  number = {3},\n  pages = {4077-4106},\n  doi = {10.1093/mnras/stx2656},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2018MNRAS.473.4077P}\n}",
    },
    StaticCitation {
        key: "Nelson2019",
        category: "Simulation",
        short_label: "Nelson et al. (2019)",
        bibcode: "2019ComAC...6....2N",
        bibtex: "@ARTICLE{Nelson2019,\n  author = {{Nelson}, Dylan and {Springel}, Volker and {Pillepich}, Annalisa and {Rodriguez-Gomez}, Vicente and {Torrey}, Paul and {Genel}, Shy and {Vogelsberger}, Mark and {Pakmor}, Ruediger and {Marinacci}, Federico and {Weinberger}, Rainer and {Kelley}, Luke and {Lovell}, Mark and {Diemer}, Benedikt and {Hernquist}, Lars},\n  title = \"{The IllustrisTNG simulations: public data release}\",\n  journal = {Computational Astrophysics and Cosmology},\n  year = 2019,\n  month = may,\n  volume = {6},\n  number = {1},\n  eid = {2},\n  pages = {2},\n  doi = {10.1186/s40668-019-0028-x},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2019ComAC...6....2N}\n}",
    },
    StaticCitation {
        key: "Pillepich2019",
        category: "Simulation",
        short_label: "Pillepich et al. (2019)",
        bibcode: "2019MNRAS.490.3196P",
        bibtex: "@ARTICLE{Pillepich2019,\n  author = {{Pillepich}, Annalisa and {Nelson}, Dylan and {Springel}, Volker and {Pakmor}, R{\\\"u}diger and {Torrey}, Paul and {Weinberger}, Rainer and {Vogelsberger}, Mark and {Marinacci}, Federico and {Genel}, Shy and {van der Wel}, Arjen and {Hernquist}, Lars},\n  title = \"{First results from the TNG50 simulation: the evolution of stellar and gaseous discs across cosmic time}\",\n  journal = {\\mnras},\n  year = 2019,\n  month = dec,\n  volume = {490},\n  number = {3},\n  pages = {3196-3233},\n  doi = {10.1093/mnras/stz2338},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2019MNRAS.490.3196P}\n}",
    },
    StaticCitation {
        key: "Grand2017",
        category: "Simulation",
        short_label: "Grand et al. (2017)",
        bibcode: "2017MNRAS.467..179G",
        bibtex: "@ARTICLE{Grand2017,\n  author = {{Grand}, Robert J.~J. and {G{\\'o}mez}, Facundo A. and {Marinacci}, Federico and {Pakmor}, R{\\\"u}diger and {Springel}, Volker and {Campbell}, David J.~R. and {Frenk}, Carlos S. and {Jenkins}, Adrian and {White}, Simon D.~M.},\n  title = \"{The Auriga Project: the properties and formation mechanisms of disc galaxies across cosmic time}\",\n  journal = {\\mnras},\n  year = 2017,\n  month = may,\n  volume = {467},\n  number = {1},\n  pages = {179-207},\n  doi = {10.1093/mnras/stx071},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2017MNRAS.467..179G}\n}",
    },
    StaticCitation {
        key: "Nelson2024",
        category: "Simulation",
        short_label: "Nelson et al. (2024)",
        bibcode: "2024A&A...686A.157N",
        bibtex: "@ARTICLE{Nelson2024,\n  author = {{Nelson}, Dylan and {Pillepich}, Annalisa and {Ayromlou}, Mohammadreza and {Lee}, Wonki and {Lehle}, Katrin and {Rohr}, Eric and {Truong}, Nhut},\n  title = \"{Introducing the TNG-Cluster simulation: Overview and the physical properties of the gaseous intracluster medium}\",\n  journal = {\\aap},\n  year = 2024,\n  month = jun,\n  volume = {686},\n  eid = {A157},\n  pages = {A157},\n  doi = {10.1051/0004-6361/202348608},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2024A&A...686A.157N}\n}",
    },
    StaticCitation {
        key: "Hopkins2018",
        category: "Simulation",
        short_label: "Hopkins et al. (2018)",
        bibcode: "2018MNRAS.480..800H",
        bibtex: "@ARTICLE{Hopkins2018,\n  author = {{Hopkins}, Philip F. and {Wetzel}, Andrew and {Kere{\\v{s}}}, Du{\\v{s}}an and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Quataert}, Eliot and {Boylan-Kolchin}, Michael and {Murray}, Norman and {Hayward}, Christopher C. and {Garrison-Kimmel}, Shea and {Hummels}, Cameron and {Feldmann}, Robert and {Torrey}, Paul and {Ma}, Xiangcheng and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Su}, Kung-Yi and {Orr}, Matthew and {Schmitz}, Denise and {Escala}, Ivanna and {Sanderson}, Robyn and {Grudi{\\'c}}, Michael Y. and {Hafen}, Zachary and {Kim}, Ji-Hoon and {Fitts}, Alex and {Bullock}, James S. and {Wheeler}, Coral and {Chan}, T.~K. and {Elbert}, Oliver D. and {Narayanan}, Desika},\n  title = \"{FIRE-2 simulations: physics versus numerics in galaxy formation}\",\n  journal = {\\mnras},\n  year = 2018,\n  month = oct,\n  volume = {480},\n  number = {1},\n  pages = {800-863},\n  doi = {10.1093/mnras/sty1690},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2018MNRAS.480..800H}\n}",
    },
    StaticCitation {
        key: "Wetzel2023",
        category: "Simulation",
        short_label: "Wetzel et al. (2023)",
        bibcode: "2023ApJS..265...44W",
        bibtex: "@ARTICLE{Wetzel2023,\n  author = {{Wetzel}, Andrew and {Hayward}, Christopher C. and {Sanderson}, Robyn E. and {Ma}, Xiangcheng and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Feldmann}, Robert and {Chan}, T.~K. and {El-Badry}, Kareem and {Wheeler}, Coral and {Garrison-Kimmel}, Shea and {Nikakhtar}, Farnik and {Panithanpaisal}, Nondh and {Arora}, Arpit and {Gurvich}, Alexander B. and {Samuel}, Jenna and {Sameie}, Omid and {Pandya}, Viraj and {Hafen}, Zachary and {Hummels}, Cameron and {Loebman}, Sarah and {Boylan-Kolchin}, Michael and {Bullock}, James S. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Kere{\\v{s}}}, Du{\\v{s}}an and {Quataert}, Eliot and {Hopkins}, Philip F.},\n  title = \"{Public Data Release of the FIRE-2 Cosmological Zoom-in Simulations of Galaxy Formation}\",\n  journal = {\\apjs},\n  year = 2023,\n  month = apr,\n  volume = {265},\n  number = {2},\n  eid = {44},\n  pages = {44},\n  doi = {10.3847/1538-4365/acb99a},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2023ApJS..265...44W}\n}",
    },
    StaticCitation {
        key: "Dave2019",
        category: "Simulation",
        short_label: "Davé et al. (2019)",
        bibcode: "2019MNRAS.486.2827D",
        bibtex: "@ARTICLE{Dave2019,\n  author = {{Dav{\\'e}}, Romeel and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Narayanan}, Desika and {Li}, Qi and {Rafieferantsoa}, Mika H. and {Appleby}, Sarah},\n  title = \"{SIMBA: Cosmological simulations with black hole growth and feedback}\",\n  journal = {\\mnras},\n  year = 2019,\n  month = jun,\n  volume = {486},\n  number = {2},\n  pages = {2827-2849},\n  doi = {10.1093/mnras/stz937},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2019MNRAS.486.2827D}\n}",
    },
    StaticCitation {
        key: "Schaye2015",
        category: "Simulation",
        short_label: "Schaye et al. (2015)",
        bibcode: "2015MNRAS.446..521S",
        bibtex: "@ARTICLE{Schaye2015,\n  author = {{Schaye}, Joop and {Crain}, Robert A. and {Bower}, Richard G. and {Furlong}, Michelle and {Schaller}, Matthieu and {Theuns}, Tom and {Dalla Vecchia}, Claudio and {Frenk}, Carlos S. and {McCarthy}, I.~G. and {Helly}, John C. and {Jenkins}, Adrian and {Rosas-Guevara}, Y.~M. and {White}, Simon D.~M. and {Baes}, Maarten and {Booth}, C.~M. and {Camps}, Peter and {Navarro}, Julio F. and {Qu}, Yan and {Rahmati}, Alireza and {Sawala}, Till and {Thomas}, Peter A. and {Trayford}, James},\n  title = \"{The EAGLE project: simulating the evolution and assembly of galaxies and their environments}\",\n  journal = {\\mnras},\n  year = 2015,\n  month = jan,\n  volume = {446},\n  number = {1},\n  pages = {521-554},\n  doi = {10.1093/mnras/stu2058},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2015MNRAS.446..521S}\n}",
    },
    StaticCitation {
        key: "VillaescusaNavarro2021",
        category: "Simulation",
        short_label: "Villaescusa-Navarro et al. (2021)",
        bibcode: "2021ApJ...915...71V",
        bibtex: "@ARTICLE{VillaescusaNavarro2021,\n  author = {{Villaescusa-Navarro}, Francisco and {Angl{\\'e}s-Alc{\\'a}zar}, Daniel and {Genel}, Shy and {Spergel}, David N. and {Somerville}, Rachel S. and {Dave}, Romeel and {Pillepich}, Annalisa and {Hernquist}, Lars and {Nelson}, Dylan and {Torrey}, Paul and {Narayanan}, Desika and {Li}, Yin and {Philcox}, Oliver and {La Torre}, Valentina and {Delgado}, Ana Maria and {Ho}, Shirley and {Hassan}, Sultan and {Burkhart}, Blakesley and {Wadekar}, Digvijay and {Battaglia}, Nicholas and {Contardo}, Gabriella and {Bryan}, Greg L.},\n  title = \"{The CAMELS Project: Cosmology and Astrophysics with Machine-learning Simulations}\",\n  journal = {\\apj},\n  year = 2021,\n  month = jul,\n  volume = {915},\n  number = {1},\n  eid = {71},\n  pages = {71},\n  doi = {10.3847/1538-4357/abf7ba},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2021ApJ...915...71V}\n}",
    },
    StaticCitation {
        key: "Kim2017",
        category: "Simulation",
        short_label: "Kim & Ostriker (2017)",
        bibcode: "2017ApJ...846..133K",
        bibtex: "@ARTICLE{Kim2017,\n  author = {{Kim}, Chang-Goo and {Ostriker}, Eve C.},\n  title = \"{Three-phase Interstellar Medium in Galaxies Resolving Evolution with Star Formation and Supernova Feedback (TIGRESS): Algorithms, Fiducial Model, and Convergence}\",\n  journal = {\\apj},\n  year = 2017,\n  month = sep,\n  volume = {846},\n  number = {2},\n  eid = {133},\n  pages = {133},\n  doi = {10.3847/1538-4357/aa8599},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ApJ...846..133K}\n}",
    },
    StaticCitation {
        key: "Grudic2021",
        category: "Simulation",
        short_label: "Grudić et al. (2021)",
        bibcode: "2021MNRAS.506.2199G",
        bibtex: "@ARTICLE{Grudic2021,\n  author = {{Grudi{\\'c}}, Michael Y. and {Guszejnov}, D{\\'a}vid and {Hopkins}, Philip F. and {Offner}, Stella S.~R. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e}},\n  title = \"{STARFORGE: Toward a comprehensive numerical model of star cluster formation and feedback}\",\n  journal = {\\mnras},\n  year = 2021,\n  month = sep,\n  volume = {506},\n  number = {2},\n  pages = {2199-2231},\n  doi = {10.1093/mnras/stab1347},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2021MNRAS.506.2199G}\n}",
    },
    StaticCitation {
        key: "Grudic2022",
        category: "Simulation",
        short_label: "Grudić et al. (2022)",
        bibcode: "2022MNRAS.512..216G",
        bibtex: "@ARTICLE{Grudic2022,\n  author = {{Grudi{\\'c}}, Michael Y. and {Guszejnov}, D{\\'a}vid and {Offner}, Stella S.~R. and {Rosen}, Anna L. and {Raju}, Arpit N. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Hopkins}, Philip F.},\n  title = \"{The dynamics and outcome of star formation with jets, radiation, winds, and supernovae in concert}\",\n  journal = {\\mnras},\n  year = 2022,\n  month = may,\n  volume = {512},\n  number = {1},\n  pages = {216-232},\n  doi = {10.1093/mnras/stac526},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2022MNRAS.512..216G}\n}",
    },
    StaticCitation {
        key: "Guszejnov2021",
        category: "Simulation",
        short_label: "Guszejnov et al. (2021)",
        bibcode: "2021MNRAS.502.3646G",
        bibtex: "@ARTICLE{Guszejnov2021,\n  author = {{Guszejnov}, D{\\'a}vid and {Grudi{\\'c}}, Michael Y. and {Hopkins}, Philip F. and {Offner}, Stella S.~R. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e}},\n  title = \"{STARFORGE: the effects of protostellar outflows on the IMF}\",\n  journal = {\\mnras},\n  year = 2021,\n  month = apr,\n  volume = {502},\n  number = {3},\n  pages = {3646-3663},\n  doi = {10.1093/mnras/stab278},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2021MNRAS.502.3646G}\n}",
    },
    StaticCitation {
        key: "Guszejnov2022",
        category: "Simulation",
        short_label: "Guszejnov et al. (2022)",
        bibcode: "2022MNRAS.515.4929G",
        bibtex: "@ARTICLE{Guszejnov2022,\n  author = {{Guszejnov}, D{\\'a}vid and {Grudi{\\'c}}, Michael Y. and {Offner}, Stella S.~R. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Hopkins}, Philip F. and {Rosen}, Anna L.},\n  title = \"{Effects of the environment and feedback physics on the initial mass function of stars in the STARFORGE simulations}\",\n  journal = {\\mnras},\n  year = 2022,\n  month = oct,\n  volume = {515},\n  number = {4},\n  pages = {4929-4952},\n  doi = {10.1093/mnras/stac2060},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2022MNRAS.515.4929G}\n}",
    },
    // --- Radiative Transfer, Ionization & Synthetic Spectroscopy ---
    StaticCitation {
        key: "Ferland2017",
        category: "Ionization & RT",
        short_label: "Ferland et al. (2017)",
        bibcode: "2017RMxAA..53..385F",
        bibtex: "@ARTICLE{Ferland2017,\n  author = {{Ferland}, G.~J. and {Chatzikos}, M. and {Guzm{\\'a}n}, F. and {Lykins}, M.~L. and {van Hoof}, P.~A.~M. and {Williams}, R.~J.~R. and {Abel}, N.~P. and {Badnell}, N.~R. and {Keenan}, F.~P. and {Porter}, R.~L. and {Stancil}, P.~C.},\n  title = \"{The 2017 Release Cloudy}\",\n  journal = {\\rmxaa},\n  year = 2017,\n  month = oct,\n  volume = {53},\n  pages = {385-438},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2017RMxAA..53..385F}\n}",
    },
    StaticCitation {
        key: "Gunasekera2023",
        category: "Ionization & RT",
        short_label: "Gunasekera et al. (2023)",
        bibcode: "2023RNAAS...7..246G",
        bibtex: "@ARTICLE{Gunasekera2023,\n  author = {{Gunasekera}, Chamani M. and {van Hoof}, Peter A.~M. and {Chatzikos}, Marios and {Ferland}, Gary J.},\n  title = \"{The 2023 Release of Cloudy}\",\n  journal = {Research Notes of the American Astronomical Society},\n  year = 2023,\n  month = nov,\n  volume = {7},\n  number = {11},\n  eid = {246},\n  pages = {246},\n  doi = {10.3847/2515-5172/ad0e75},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2023RNAAS...7..246G}\n}",
    },
    StaticCitation {
        key: "FaucherGiguere2020",
        category: "Ionization & RT",
        short_label: "Faucher-Giguère (2020)",
        bibcode: "2020MNRAS.493.1614F",
        bibtex: "@ARTICLE{FaucherGiguere2020,\n  author = {{Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e}},\n  title = \"{A cosmic UV/X-ray background model update}\",\n  journal = {\\mnras},\n  year = 2020,\n  month = apr,\n  volume = {493},\n  number = {2},\n  pages = {1614-1632},\n  doi = {10.1093/mnras/staa302},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2020MNRAS.493.1614F}\n}",
    },
    StaticCitation {
        key: "Hummels2017",
        category: "Synthetic Spectra",
        short_label: "Hummels et al. (2017)",
        bibcode: "2017ApJ...847...59H",
        bibtex: "@ARTICLE{Hummels2017,\n  author = {{Hummels}, Cameron B. and {Smith}, Britton D. and {Silvia}, Devin W.},\n  title = \"{Trident: A Universal Tool for Generating Synthetic Absorption Spectra from Astrophysical Simulations}\",\n  journal = {\\apj},\n  year = 2017,\n  month = sep,\n  volume = {847},\n  number = {1},\n  eid = {59},\n  pages = {59},\n  doi = {10.3847/1538-4357/aa7e2d},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ApJ...847...59H}\n}",
    },
    StaticCitation {
        key: "Boyd2020",
        category: "Synthetic Spectra",
        short_label: "Boyd et al. (2020)",
        bibcode: "2020JOSS....5.2581B",
        bibtex: "@ARTICLE{Boyd2020,\n  author = {{Boyd}, Brendan and {Silvia}, Devin and {O'Shea}, Brian and {Tumlinson}, Jason and {Peeples}, Molly and {Earl}, Nicholas},\n  title = \"{SALSA: A Python Package for Constructing Synthetic Quasar Absorption Line Catalogs from Astrophysical Hydrodynamic Simulations}\",\n  journal = {Journal of Open Source Software},\n  year = 2020,\n  month = aug,\n  volume = {5},\n  number = {52},\n  eid = {2581},\n  pages = {2581},\n  doi = {10.21105/joss.02581},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2020JOSS....5.2581B}\n}",
    },
    StaticCitation {
        key: "Nelson2026salsa",
        category: "Synthetic Spectra",
        short_label: "Nelson et al. (2026)",
        bibcode: "2025arXiv251019904N",
        bibtex: "@ARTICLE{Nelson2026salsa,\n  author = {{Nelson}, Dylan and {Peroux}, Celine and {Richter}, Philipp and {Pieri}, Matthew M. and {Lopez}, Sebastian and {Bordoloi}, Rongmon and {Zou}, Siwei and {Burchett}, Joseph N. and {Davies}, Rebecca L. and {Ramesh}, Rahul and {Smith}, Matthew C. and {Borthakur}, Sanchayeeta and {Churchill}, Christopher W.},\n  title = \"{The Synthetic Absorption Line Spectral Almanac (SALSA)}\",\n  journal = {The Open Journal of Astrophysics},\n  year = 2026,\n  volume = {9},\n  pages = {175274},\n  doi = {10.33232/001c.175274},\n  eprint = {2510.19904},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2025arXiv251019904N}\n}",
    },
    StaticCitation {
        key: "Byrohl2026",
        category: "Radiative Transfer",
        short_label: "Byrohl & Nelson (2026)",
        bibcode: "2025arXiv250711603B",
        bibtex: "@ARTICLE{Byrohl2026,\n  author = {{Byrohl}, Chris and {Nelson}, Dylan},\n  title = \"{THOR: A GPU-accelerated and MPI-parallel radiative transfer code}\",\n  journal = {\\aap},\n  year = 2026,\n  doi = {10.1051/0004-6361/202556517},\n  eprint = {2507.11603},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2025arXiv250711603B}\n}",
    },
    StaticCitation {
        key: "Morton2003",
        category: "Atomic Data",
        short_label: "Morton (2003)",
        bibcode: "2003ApJS..149..205M",
        bibtex: "@ARTICLE{Morton2003,\n  author = {{Morton}, Donald C.},\n  title = \"{Atomic Data for Resonance Absorption Lines. III. Wavelengths Longward of the Lyman Limit for the Elements Hydrogen to Gallium}\",\n  journal = {\\apjs},\n  year = 2003,\n  month = nov,\n  volume = {149},\n  number = {1},\n  pages = {205-238},\n  doi = {10.1086/377639},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2003ApJS..149..205M}\n}",
    },
    // --- Observational Surveys ---
    StaticCitation {
        key: "Tumlinson2013",
        category: "Observational Survey",
        short_label: "Tumlinson et al. (2013)",
        bibcode: "2013ApJ...777...59T",
        bibtex: "@ARTICLE{Tumlinson2013,\n  author = {{Tumlinson}, Jason and {Thom}, Christopher and {Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tripp}, Todd M. and {Katz}, Neal and {Dav{\\'e}}, Romeel and {Oppenheimer}, Benjamin D. and {Meiring}, Joseph D. and {Ford}, Amanda Brady and {O'Meara}, John M. and {Peeples}, Molly S. and {Sembach}, Kenneth R. and {Weinberg}, David H.},\n  title = \"{The COS-Halos Survey: Rationale, Design, and a Census of Circumgalactic Neutral Hydrogen}\",\n  journal = {\\apj},\n  year = 2013,\n  month = nov,\n  volume = {777},\n  number = {1},\n  eid = {59},\n  pages = {59},\n  doi = {10.1088/0004-637X/777/1/59},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2013ApJ...777...59T}\n}",
    },
    StaticCitation {
        key: "Werk2014",
        category: "Observational Survey",
        short_label: "Werk et al. (2014)",
        bibcode: "2014ApJ...792....8W",
        bibtex: "@ARTICLE{Werk2014,\n  author = {{Werk}, Jessica K. and {Prochaska}, J. Xavier and {Tumlinson}, Jason and {Peeples}, Molly S. and {Tripp}, Todd M. and {Fox}, Andrew J. and {Lehner}, Nicolas and {Thom}, Christopher and {O'Meara}, John M. and {Ford}, Amanda Brady and {Bordoloi}, Rongmon and {Katz}, Neal and {Tejos}, Nicolas and {Oppenheimer}, Benjamin D. and {Dav{\\'e}}, Romeel and {Weinberg}, David H.},\n  title = \"{The COS-Halos Survey: Physical Conditions and Baryonic Mass in the Low-redshift Circumgalactic Medium}\",\n  journal = {\\apj},\n  year = 2014,\n  month = sep,\n  volume = {792},\n  number = {1},\n  eid = {8},\n  pages = {8},\n  doi = {10.1088/0004-637X/792/1/8},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2014ApJ...792....8W}\n}",
    },
    StaticCitation {
        key: "Wilde2021",
        category: "Observational Survey",
        short_label: "Wilde et al. (2021)",
        bibcode: "2021ApJ...912....9W",
        bibtex: "@ARTICLE{Wilde2021,\n  author = {{Wilde}, Matthew C. and {Werk}, Jessica K. and {Burchett}, Joseph N. and {Prochaska}, J. Xavier and {Tchernyshyov}, Kirill and {Tripp}, Todd M. and {Tejos}, Nicolas and {Lehner}, Nicolas and {Bordoloi}, Rongmon and {O'Meara}, John M. and {Tumlinson}, Jason},\n  title = \"{CGM$^2$ I: The Extent of the Circumgalactic Medium Traced by Neutral Hydrogen}\",\n  journal = {\\apj},\n  year = 2021,\n  month = may,\n  volume = {912},\n  number = {1},\n  eid = {9},\n  pages = {9},\n  doi = {10.3847/1538-4357/abea14},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2021ApJ...912....9W}\n}",
    },
    StaticCitation {
        key: "Chen2020",
        category: "Observational Survey",
        short_label: "Chen et al. (2020)",
        bibcode: "2020MNRAS.497..498C",
        bibtex: "@ARTICLE{Chen2020,\n  author = {{Chen}, Hsiao-Wen and {Zahedy}, Fakhri S. and {Boettcher}, Erin and {Cooper}, Thomas M. and {Johnson}, Sean D. and {Rudie}, Gwen C. and {Chen}, Mandy C. and {Cantalupo}, Sebastiano and {Cooksey}, Kathy L. and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Greene}, Jenny E. and {Lopez}, Sebastian and {Mulchaey}, John S. and {Penton}, Steven V. and {Petitjean}, Patrick and {Putman}, Mary E. and {Rafelski}, Marc and {Rauch}, Michael and {Schaye}, Joop and {Simcoe}, Robert A. and {Walth}, Gregory L.},\n  title = \"{The Cosmic Ultraviolet Baryon Survey (CUBS) - I. Overview and the diverse environments of Lyman limit systems at z < 1}\",\n  journal = {\\mnras},\n  year = 2020,\n  month = sep,\n  volume = {497},\n  number = {1},\n  pages = {498-518},\n  doi = {10.1093/mnras/staa1773},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2020MNRAS.497..498C}\n}",
    },
    StaticCitation {
        key: "Cavagnolo2009",
        category: "Observational Survey",
        short_label: "Cavagnolo et al. (2009)",
        bibcode: "2009ApJS..182...12C",
        bibtex: "@ARTICLE{Cavagnolo2009,\n  author = {{Cavagnolo}, Kenneth W. and {Donahue}, Megan and {Voit}, G. Mark and {Sun}, Ming},\n  title = \"{Intracluster Medium Entropy Profiles for a Chandra Archival Sample of Galaxy Clusters}\",\n  journal = {\\apjs},\n  year = 2009,\n  month = may,\n  volume = {182},\n  number = {1},\n  pages = {12-32},\n  doi = {10.1088/0067-0049/182/1/12},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2009ApJS..182...12C}\n}",
    },
    StaticCitation {
        key: "Planck2013",
        category: "Observational Survey",
        short_label: "Planck Collaboration V (2013)",
        bibcode: "2013A&A...550A.131P",
        bibtex: "@ARTICLE{Planck2013,\n  author = {{Planck Collaboration} and {Ade}, P.~A.~R. and {Aghanim}, N. and {Arnaud}, M. and {Ashdown}, M. and {Atrio-Barandela}, F. and {Aumont}, J. and {Baccigalupi}, C. and {Balbi}, A. and {Banday}, A.~J.},\n  title = \"{Planck intermediate results. V. Pressure profiles of galaxy clusters from the Sunyaev-Zeldovich effect}\",\n  journal = {\\aap},\n  year = 2013,\n  month = feb,\n  volume = {550},\n  eid = {A131},\n  pages = {A131},\n  doi = {10.1051/0004-6361/201220040},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2013A&A...550A.131P}\n}",
    },
    StaticCitation {
        key: "Lelli2016",
        category: "Observational Survey",
        short_label: "Lelli et al. (2016)",
        bibcode: "2016AJ....152..157L",
        bibtex: "@ARTICLE{Lelli2016,\n  author = {{Lelli}, Federico and {McGaugh}, Stacy S. and {Schombert}, James M.},\n  title = \"{SPARC: Mass Models for 175 Disk Galaxies with Spitzer Photometry and Accurate Rotation Curves}\",\n  journal = {\\aj},\n  year = 2016,\n  month = dec,\n  volume = {152},\n  number = {6},\n  eid = {157},\n  pages = {157},\n  doi = {10.3847/0004-6256/152/6/157},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2016AJ....152..157L}\n}",
    },
    // --- Physics & Diagnostic Models ---
    StaticCitation {
        key: "Voit2015",
        category: "Diagnostic Model",
        short_label: "Voit et al. (2015)",
        bibcode: "2015Natur.519..203V",
        bibtex: "@ARTICLE{Voit2015,\n  author = {{Voit}, G. Mark and {Donahue}, Megan and {Bryan}, Greg L. and {McDonald}, Michael},\n  title = \"{Regulation of star formation in giant galaxies by precipitation, feedback and conduction}\",\n  journal = {\\nat},\n  year = 2015,\n  month = mar,\n  volume = {519},\n  number = {7542},\n  pages = {203-206},\n  doi = {10.1038/nature14167},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2015Natur.519..203V}\n}",
    },
    StaticCitation {
        key: "Mazzotta2004",
        category: "Diagnostic Model",
        short_label: "Mazzotta et al. (2004)",
        bibcode: "2004MNRAS.354...10M",
        bibtex: "@ARTICLE{Mazzotta2004,\n  author = {{Mazzotta}, P. and {Rasia}, E. and {Moscardini}, L. and {Tormen}, G.},\n  title = \"{Comparing the temperatures of galaxy clusters from hydrodynamical N-body simulations to Chandra and XMM-Newton observations}\",\n  journal = {\\mnras},\n  year = 2004,\n  month = oct,\n  volume = {354},\n  number = {1},\n  pages = {10-24},\n  doi = {10.1111/j.1365-2966.2004.08167.x},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2004MNRAS.354...10M}\n}",
    },
    StaticCitation {
        key: "Burn1966",
        category: "Diagnostic Model",
        short_label: "Burn (1966)",
        bibcode: "1966MNRAS.133...67B",
        bibtex: "@ARTICLE{Burn1966,\n  author = {{Burn}, B.~J.},\n  title = \"{On the depolarization of discrete radio sources by Faraday dispersion}\",\n  journal = {\\mnras},\n  year = 1966,\n  month = jan,\n  volume = {133},\n  pages = {67-83},\n  doi = {10.1093/mnras/133.1.67},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/1966MNRAS.133...67B}\n}",
    },
    StaticCitation {
        key: "GunnGott1972",
        category: "Diagnostic Model",
        short_label: "Gunn & Gott (1972)",
        bibcode: "1972ApJ...176....1G",
        bibtex: "@ARTICLE{GunnGott1972,\n  author = {{Gunn}, James E. and {Gott}, J. Richard, III},\n  title = \"{On the Infall of Matter Into Clusters of Galaxies and Some Effects on Their Evolution}\",\n  journal = {\\apj},\n  year = 1972,\n  month = aug,\n  volume = {176},\n  pages = {1},\n  doi = {10.1086/151605},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/1972ApJ...176....1G}\n}",
    },
    StaticCitation {
        key: "Kang2007",
        category: "Diagnostic Model",
        short_label: "Kang et al. (2007)",
        bibcode: "2007ApJ...669..729K",
        bibtex: "@ARTICLE{Kang2007,\n  author = {{Kang}, Hyesung and {Ryu}, Dongsu and {Cen}, Renyue and {Ostriker}, Jeremiah P.},\n  title = \"{Cosmological Shock Waves in the Large-Scale Structure of the Universe: Nongravitational Effects}\",\n  journal = {\\apj},\n  year = 2007,\n  month = nov,\n  volume = {669},\n  number = {2},\n  pages = {729-740},\n  doi = {10.1086/521717},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2007ApJ...669..729K}\n}",
    },
    StaticCitation {
        key: "BlitzRosolowsky2006",
        category: "Diagnostic Model",
        short_label: "Blitz & Rosolowsky (2006)",
        bibcode: "2006ApJ...650..933B",
        bibtex: "@ARTICLE{BlitzRosolowsky2006,\n  author = {{Blitz}, Leo and {Rosolowsky}, Erik},\n  title = \"{The Role of Pressure in GMC Formation II: The H2-Pressure Relation}\",\n  journal = {\\apj},\n  year = 2006,\n  month = oct,\n  volume = {650},\n  number = {2},\n  pages = {933-944},\n  doi = {10.1086/505417},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2006ApJ...650..933B}\n}",
    },
    StaticCitation {
        key: "Diemer2018",
        category: "Diagnostic Model",
        short_label: "Diemer (2018)",
        bibcode: "2018ApJS..239...35D",
        bibtex: "@ARTICLE{Diemer2018,\n  author = {{Diemer}, Benedikt},\n  title = \"{COLOSSUS: A Python Toolkit for Cosmology, Large-scale Structure, and Dark Matter Halos}\",\n  journal = {\\apjs},\n  year = 2018,\n  month = dec,\n  volume = {239},\n  number = {2},\n  eid = {35},\n  pages = {35},\n  doi = {10.3847/1538-4365/aaee8c},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2018ApJS..239...35D}\n}",
    },
    StaticCitation {
        key: "Lotz2004",
        category: "Diagnostic Model",
        short_label: "Lotz et al. (2004)",
        bibcode: "2004AJ....128..163L",
        bibtex: "@ARTICLE{Lotz2004,\n  author = {{Lotz}, Jennifer M. and {Primack}, Joel and {Madau}, Piero},\n  title = \"{A New Nonparametric Approach to Galaxy Morphological Classification}\",\n  journal = {\\aj},\n  year = 2004,\n  month = jul,\n  volume = {128},\n  number = {1},\n  pages = {163-182},\n  doi = {10.1086/421849},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2004AJ....128..163L}\n}",
    },
    StaticCitation {
        key: "Kewley2001",
        category: "Diagnostic Model",
        short_label: "Kewley et al. (2001)",
        bibcode: "2001ApJ...556..121K",
        bibtex: "@ARTICLE{Kewley2001,\n  author = {{Kewley}, L.~J. and {Dopita}, M.~A. and {Sutherland}, R.~S. and {Heisler}, C.~A. and {Trevena}, J.},\n  title = \"{Theoretical Modeling of Starburst Galaxies}\",\n  journal = {\\apj},\n  year = 2001,\n  month = jul,\n  volume = {556},\n  number = {1},\n  pages = {121-140},\n  doi = {10.1086/321545},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2001ApJ...556..121K}\n}",
    },
    StaticCitation {
        key: "Rhee2017",
        category: "Diagnostic Model",
        short_label: "Rhee et al. (2017)",
        bibcode: "2017ApJ...843..128R",
        bibtex: "@ARTICLE{Rhee2017,\n  author = {{Rhee}, Jinsu and {Smith}, Rory and {Choi}, Hoseung and {Yi}, Sukyoung K. and {Jaff{\\'e}}, Yara and {Candlish}, Graeme and {S{\\'a}nchez-J{\\'a}nssen}, Rub{\\'e}n},\n  title = \"{Phase-space Analysis in the Group and Cluster Environment: Time Since Infall and Tidal Mass Loss}\",\n  journal = {\\apj},\n  year = 2017,\n  month = jul,\n  volume = {843},\n  number = {2},\n  eid = {128},\n  pages = {128},\n  doi = {10.3847/1538-4357/aa6d6c},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2017ApJ...843..128R}\n}",
    },
    // --- Virtual Observatory Standards ---
    StaticCitation {
        key: "Ochsenbein2019",
        category: "VO Standard",
        short_label: "Ochsenbein et al. (2019)",
        bibcode: "2019ivoa.spec.1021O",
        bibtex: "@MISC{Ochsenbein2019,\n  author = {{Ochsenbein}, Fran{\\c{c}}ois and {Taylor}, Mark and {Donaldson}, Tom and {Williams}, Roy and {Davenhall}, Clive and {Durand}, Daniel and {Fernique}, Pierre and {Giaretta}, David and {Hanisch}, Robert and {McGlynn}, Tom and {Szalay}, Alex and {Wicenec}, Andreas},\n  title = \"{VOTable Format Definition Version 1.4}\",\n  howpublished = {IVOA Recommendation 21 October 2019},\n  year = 2019,\n  month = oct,\n  doi = {10.5479/ADS/bib/2019ivoa.spec.1021O},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2019ivoa.spec.1021O}\n}",
    },
    StaticCitation {
        key: "Taylor2015",
        category: "VO Standard",
        short_label: "Taylor et al. (2015)",
        bibcode: "2015A&C....11...81T",
        bibtex: "@ARTICLE{Taylor2015,\n  author = {{Taylor}, M.~B. and {Boch}, T. and {Taylor}, J.},\n  title = \"{SAMP, the Simple Application Messaging Protocol: Letting applications talk to each other}\",\n  journal = {Astronomy and Computing},\n  year = 2015,\n  month = jun,\n  volume = {11},\n  pages = {81-90},\n  doi = {10.1016/j.ascom.2014.12.007},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/2015A&C....11...81T}\n}",
    },
];

fn lookup_citation(key: &str) -> Option<&'static StaticCitation> {
    CITATION_DB.iter().find(|c| c.key == key)
}

/// Generate context-aware verified ADS BibTeX entries, AAS `\software{}` macro,
/// and a tailored LaTeX Methods paragraph strictly reflecting the active session.
pub fn generate_citations(ctx: &CitationContext) -> CitationsBundle {
    let mut selected: Vec<(&'static StaticCitation, String)> = Vec::new();
    let mut seen_keys: BTreeSet<&'static str> = BTreeSet::new();

    let mut add = |key: &'static str, reason: &str| {
        if seen_keys.insert(key) {
            if let Some(cit) = lookup_citation(key) {
                selected.push((cit, reason.to_string()));
            }
        }
    };

    let suite_l = ctx.suite.to_ascii_lowercase();
    let galaxy_l = ctx.galaxy_label.to_ascii_lowercase();
    let sim_haystack = format!("{suite_l} {galaxy_l}");

    // 1. Simulation suite (ONLY the active simulation)
    let mut sim_phrase: Vec<&str> = Vec::new();
    if sim_haystack.contains("tng-cluster") || sim_haystack.contains("tng_cluster") {
        add("Nelson2024", "Active TNG-Cluster simulation suite");
        add("Pillepich2018", "IllustrisTNG galaxy formation physics model");
        sim_phrase.push("TNG-Cluster \\citep{Nelson2024,Pillepich2018}");
    } else if sim_haystack.contains("tng50") {
        add("Pillepich2019", "Active TNG50 high-resolution magnetohydrodynamic simulation");
        add("Nelson2019", "Active IllustrisTNG public data release");
        add("Pillepich2018", "IllustrisTNG galaxy formation physics model");
        sim_phrase.push("TNG50 \\citep{Pillepich2019,Nelson2019}");
    } else if sim_haystack.contains("tng") || sim_haystack.contains("illustris") {
        add("Pillepich2018", "Active IllustrisTNG galaxy formation model");
        add("Nelson2019", "Active IllustrisTNG public data release");
        sim_phrase.push("IllustrisTNG \\citep{Pillepich2018,Nelson2019}");
    } else if sim_haystack.contains("auriga") {
        add("Grand2017", "Active Auriga cosmological zoom-in simulation suite");
        sim_phrase.push("Auriga \\citep{Grand2017}");
    } else if sim_haystack.contains("fire") {
        add("Hopkins2018", "Active FIRE-2 cosmological zoom-in suite");
        add("Wetzel2023", "FIRE-2 public data release");
        sim_phrase.push("FIRE-2 \\citep{Hopkins2018,Wetzel2023}");
    } else if sim_haystack.contains("simba") {
        add("Dave2019", "Active SIMBA hydrodynamic simulation suite");
        sim_phrase.push("SIMBA \\citep{Dave2019}");
    } else if sim_haystack.contains("eagle") {
        add("Schaye2015", "Active EAGLE cosmological simulation suite");
        sim_phrase.push("EAGLE \\citep{Schaye2015}");
    } else if sim_haystack.contains("camels") {
        add("VillaescusaNavarro2021", "Active CAMELS simulation suite");
        sim_phrase.push("CAMELS \\citep{VillaescusaNavarro2021}");
    } else if sim_haystack.contains("tigress") {
        add("Kim2017", "Active TIGRESS ISM disk patch simulation");
        sim_phrase.push("TIGRESS \\citep{Kim2017}");
    } else if sim_haystack.contains("starforge") {
        add("Grudic2021", "Active STARFORGE star-forming GMC numerical framework");
        add("Grudic2022", "Active STARFORGE fiducial full-physics M2e4 GMC suite");
        add("Guszejnov2021", "STARFORGE protostellar jet & IMF regulation study");
        add("Guszejnov2022", "STARFORGE cloud mass, metallicity & environment sweep");
        sim_phrase.push("STARFORGE \\citep{Grudic2021,Grudic2022,Guszejnov2021,Guszejnov2022} (CC-BY 4.0 attribution: D\\'avid Guszejnov, Mike Grudi\\'c, and the STARFORGE Project)");
    }

    // 2. Radiative transfer, CLOUDY ionization tables & synthetic spectroscopy
    let cloudy_l = ctx.cloudy_model.to_ascii_lowercase();
    let rt_phrase = if cloudy_l.contains("c23") || cloudy_l.contains("fg20") {
        add("Gunasekera2023", "Active CLOUDY c23.01 ionization table");
        add("FaucherGiguere2020", "Active FG20 UV/X-ray metagalactic background");
        "CLOUDY c23.01 \\citep{Gunasekera2023} with the FG20 ultraviolet background \\citep{FaucherGiguere2020}"
    } else {
        add("Ferland2017", "Active CLOUDY c17.03 CIE/PIE ionization & emissivity tables");
        "CLOUDY c17.03 \\citep{Ferland2017}"
    };
    add("Hummels2017", "Synthetic absorption-line modeling framework (Trident)");
    add("Boyd2020", "SALSA synthetic quasar absorption line catalog methodology");
    add("Nelson2026salsa", "SALSA-style Voronoi sightline ray-stepping & almanac");
    add("Morton2003", "UV resonance line wavelengths and oscillator strengths");

    let mut software_items: Vec<String> = vec![
        format!("HaloSight v{ENGINE_VERSION}"),
        if cloudy_l.contains("c23") || cloudy_l.contains("fg20") {
            "CLOUDY c23.01 \\citep{Gunasekera2023}".into()
        } else {
            "CLOUDY c17.03 \\citep{Ferland2017}".into()
        },
        "Trident \\citep{Hummels2017}".into(),
        "SALSA \\citep{Boyd2020,Nelson2026salsa}".into(),
    ];

    // 3. Observational overlays (strictly active overlays only)
    let mut obs_phrases: Vec<&str> = Vec::new();
    for ov in &ctx.active_overlays {
        let low = ov.to_ascii_lowercase();
        if low.contains("cos-halos") || low.contains("cos_halos") || low.contains("coshalos") {
            add("Tumlinson2013", "Active COS-Halos observational overlay");
            add("Werk2014", "Active COS-Halos CGM column density benchmark");
            obs_phrases.push("COS-Halos \\citep{Tumlinson2013,Werk2014}");
        }
        if low.contains("cgm2") || low.contains("cgm²") || low.contains("cgm^2") {
            add("Wilde2021", "Active CGM^2 circumgalactic absorption survey overlay");
            obs_phrases.push("CGM$^2$ \\citep{Wilde2021}");
        }
        if low.contains("cubs") {
            add("Chen2020", "Active CUBS absorption-line survey overlay");
            obs_phrases.push("CUBS \\citep{Chen2020}");
        }
        if low.contains("accept") {
            add("Cavagnolo2009", "Active ACCEPT Chandra ICM entropy benchmark");
            obs_phrases.push("ACCEPT \\citep{Cavagnolo2009}");
        }
        if low.contains("planck") || low.contains("sz") {
            add("Planck2013", "Active Planck universal cluster pressure profile");
            obs_phrases.push("Planck SZ pressure profiles \\citep{Planck2013}");
        }
        if low.contains("sparc") || low.contains("btfr") {
            add("Lelli2016", "Active SPARC Baryonic Tully-Fisher reference sample");
            obs_phrases.push("SPARC \\citep{Lelli2016}");
        }
    }

    // 4. Active diagnostic modules / labs (strictly active modules only)
    let mut mod_phrases: Vec<&str> = Vec::new();
    for m in &ctx.active_modules {
        let low = m.to_ascii_lowercase();
        if low.contains("thor") {
            add("Byrohl2026", "Active THOR GPU/MPI radiative-transfer code");
            mod_phrases.push("GPU/MPI Monte Carlo radiative transfer \\citep{Byrohl2026}");
        }
        if low.contains("voronoi") || low.contains("superres") {
            add("Nelson2026salsa", "SALSA-style unstructured Voronoi ray-stepping");
            mod_phrases.push("SALSA-style unstructured Voronoi ray-stepping \\citep{Nelson2026salsa}");
        }
        if low.contains("radial") || low.contains("profile") || low.contains("cool") || low.contains("icm") {
            add("Voit2015", "Active t_cool/t_ff precipitation instability diagnostic");
            add("Mazzotta2004", "Active spectroscopic-like X-ray temperature T_sl weighting");
            mod_phrases.push("radial thermodynamic and $t_{\\mathrm{cool}}/t_{\\mathrm{ff}}$ precipitation diagnostics \\citep{Mazzotta2004,Voit2015}");
        }
        if low.contains("radio") || low.contains("synchrotron") || low.contains("faraday") {
            add("Burn1966", "Active internal Faraday depolarization model");
            mod_phrases.push("polarized radio synchrotron and Faraday depolarization maps \\citep{Burn1966}");
        }
        if low.contains("hi21") || low.contains("btfr") {
            add("Lelli2016", "Active HI 21 cm BTFR comparison against SPARC");
            mod_phrases.push("HI 21 cm velocity widths benchmarked against SPARC \\citep{Lelli2016}");
        }
        if low.contains("shock") || low.contains("mach") {
            add("Kang2007", "Active diffusive shock acceleration efficiency parameterization");
            mod_phrases.push("Rankine-Hugoniot shock Mach-number spectra \\citep{Kang2007}");
        }
        if low.contains("rps") || low.contains("jellyfish") {
            add("GunnGott1972", "Active Gunn & Gott ram-pressure stripping criterion");
            mod_phrases.push("ram-pressure stripping maps \\citep{GunnGott1972}");
        }
        if low.contains("hih2") || low.contains("disk") || low.contains("ism") {
            add("BlitzRosolowsky2006", "Active midplane-pressure H2 fraction model (BR06)");
            mod_phrases.push("midplane-pressure HI/H$_2$ partitioning \\citep{BlitzRosolowsky2006}");
        }
        if low.contains("morph") || low.contains("gini") || low.contains("uvj") {
            add("Lotz2004", "Active non-parametric Gini-M20 optical morphology");
            mod_phrases.push("non-parametric Gini--$M_{20}$ optical morphology \\citep{Lotz2004}");
        }
        if low.contains("bpt") || low.contains("nebular") {
            add("Kewley2001", "Active Kewley+01 maximum starburst BPT demarcation");
            mod_phrases.push("BPT nebular ionization diagnostics \\citep{Kewley2001}");
        }
        if low.contains("phase_space") || low.contains("infall") {
            add("Rhee2017", "Active Rhee+17 cluster phase-space infall classifier");
            mod_phrases.push("projected cluster phase-space infall classification \\citep{Rhee2017}");
        }
        if low.contains("splashback") || low.contains("halo") {
            add("Diemer2018", "Active halo concentration and virial scaling relations");
            mod_phrases.push("halo concentration scaling relations \\citep{Diemer2018}");
        }
        if low.contains("starforge") || low.contains("gmc") {
            add("Grudic2021", "Active STARFORGE Sub-pc GMC & individual star-formation lab");
            add("Grudic2022", "STARFORGE fiducial full-physics GMC run (jets, radiation, winds, SNe)");
            add("Guszejnov2021", "STARFORGE protostellar outflow & IMF study");
            add("Guszejnov2022", "STARFORGE GMC environment & metallicity sweep");
            mod_phrases.push("STARFORGE sub-pc Giant Molecular Cloud IMF, $N$-PDF, and feedback diagnostics \\citep{Grudic2021,Grudic2022,Guszejnov2021,Guszejnov2022} (CC-BY 4.0 attribution: D\\'avid Guszejnov, Mike Grudi\\'c, and the STARFORGE Project)");
        }
    }

    if ctx.include_vo_interop {
        add("Ochsenbein2019", "IVOA VOTable 1.4 table serialization standard");
        add("Taylor2015", "IVOA SAMP 1.3 desktop interoperability protocol");
        software_items.push("IVOA VOTable 1.4 \\citep{Ochsenbein2019}".into());
        software_items.push("IVOA SAMP 1.3 \\citep{Taylor2015}".into());
    }

    let entries: Vec<BibtexEntry> = selected
        .into_iter()
        .map(|(cit, reason)| BibtexEntry {
            key: cit.key.to_string(),
            category: cit.category.to_string(),
            short_label: cit.short_label.to_string(),
            bibcode: cit.bibcode.to_string(),
            reason,
            bibtex: cit.bibtex.to_string(),
        })
        .collect();

    let bibtex = entries
        .iter()
        .map(|e| e.bibtex.as_str())
        .collect::<Vec<_>>()
        .join("\n\n");

    let safe_z = if ctx.redshift.is_finite() { ctx.redshift } else { 0.0 };
    let target_desc = if ctx.galaxy_label.trim().is_empty() {
        "the analyzed hydrodynamic halo".to_string()
    } else {
        format!(
            "{} ($z = {:.2}$)",
            escape_latex(ctx.galaxy_label.trim()),
            safe_z
        )
    };

    let sim_sentence = if !sim_phrase.is_empty() {
        format!(
            "We analyze {} drawn from the {} simulation suite using \\textsc{{HaloSight}} (v{}).",
            target_desc,
            sim_phrase.join(" and "),
            ENGINE_VERSION
        )
    } else {
        format!(
            "We analyze {} using \\textsc{{HaloSight}} (v{}).",
            target_desc, ENGINE_VERSION
        )
    };

    let rt_sentence = format!(
        "Ionic number densities and multi-ion absorption spectra are synthesized along exact 3D sightlines using {rt_phrase} with atomic transition parameters from \\citet{{Morton2003}}, following the synthetic absorption-line and SALSA-style Voronoi sightline methodology of \\citet{{Hummels2017}}, \\citet{{Boyd2020}}, and \\citet{{Nelson2026salsa}}."
    );

    let mut sentences = vec![sim_sentence, rt_sentence];
    if !mod_phrases.is_empty() {
        sentences.push(format!(
            "Additional physical diagnostics computed in this session include {}.",
            mod_phrases.join("; ")
        ));
    }
    if !obs_phrases.is_empty() {
        sentences.push(format!(
            "Simulated observables are directly compared against observational benchmarks from {}.",
            obs_phrases.join(", ")
        ));
    }
    if ctx.include_vo_interop {
        sentences.push(
            "Output catalogs and spectral tables are exported in IVOA VOTable 1.4 format \\citep{Ochsenbein2019} with Virtual Observatory SAMP desktop interoperability \\citep{Taylor2015}."
                .to_string(),
        );
    }

    let methods_latex = sentences.join(" ");
    let software_latex = format!("\\software{{{}}}", software_items.join(", "));

    CitationsBundle {
        entries,
        bibtex,
        methods_latex,
        software_latex,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::{
        profiles::{compute_radial_profiles, RadialProfileRequest},
        snapshot::GasSnapshot,
    };

    #[test]
    fn votable_voigt_components_round_trip_and_xml_escaping() {
        let rows = vec![
            VoigtComponentRow {
                sightline_id: "ray_001 <edge&test>".into(),
                ion: "OVI".into(),
                rest_wavelength_a: 1031.9261,
                component_index: 1,
                v_center_kms: -42.5,
                log_n_cm2: 14.32,
                b_doppler_kms: 28.4,
                ew_ma: 215.7,
                log_n_total_cm2: 14.48,
                reduced_chi2: 1.04,
                impact_b_kpc: 62.5,
                column_status: "lower_limit".into(),
                log_n_limit_cm2: Some(14.1),
                fit_warnings: "The line is saturated.".into(),
            },
            VoigtComponentRow {
                sightline_id: "ray_001 <edge&test>".into(),
                ion: "CIV".into(),
                rest_wavelength_a: 1548.204,
                component_index: 1,
                v_center_kms: 14.2,
                log_n_cm2: 13.85,
                b_doppler_kms: 19.1,
                ew_ma: 142.3,
                log_n_total_cm2: 13.85,
                reduced_chi2: 0.98,
                impact_b_kpc: 62.5,
                column_status: String::new(),
                log_n_limit_cm2: None,
                fit_warnings: String::new(),
            },
        ];

        let doc = build_voigt_components_votable("TNG50-1 #472 & Halo", "TNG50-1", 0.25, &rows);
        let xml = write_votable_xml(&doc);

        assert!(xml.contains("version=\"1.4\""));
        assert!(xml.contains(VOTABLE_XMLNS));
        assert!(xml.contains("<COOSYS "));
        assert!(xml.contains("ucd=\"meta.id;meta.main\""));
        assert!(xml.contains("ucd=\"phys.columnDensity\""));
        assert!(xml.contains("ucd=\"phys.veloc.dispersion\""));
        assert!(xml.contains("ucd=\"stat.fit.chi2\""));
        assert!(xml.contains("unit=\"cm-2\""));
        assert!(xml.contains("unit=\"km.s-1\""));
        assert!(xml.contains("ray_001 &lt;edge&amp;test&gt;"));

        let parsed = parse_votable_xml(&xml).expect("VOTable round-trip parse");
        assert_eq!(parsed.fields.len(), doc.fields.len());
        assert_eq!(parsed.rows.len(), 2);
        assert_eq!(parsed.rows[0][0], "ray_001 <edge&test>");
        assert_eq!(parsed.rows[0][1], "OVI");
        assert_eq!(parsed.rows[0][11..], ["lower_limit", "14.1000", "The line is saturated."].map(String::from));
        assert_eq!(parsed.rows[1][11..], ["", "", ""].map(String::from));
        assert_eq!(parsed.params.len(), 3);
        assert_eq!(parsed.coosys.system, "ICRS");
    }

    #[test]
    fn votable_radial_profiles_contains_thermodynamic_ucds() {
        let snap = GasSnapshot::generate_for_object(
            "native-tng50-472",
            Some("CGM"),
            Some("TNG50-1"),
            Some(320.0),
            2_000,
        );
        let prof = compute_radial_profiles(&snap, &RadialProfileRequest::default());
        let doc = build_radial_profiles_votable("TNG50-1 #472", "TNG50-1", &prof);
        let xml = write_votable_xml(&doc);
        assert!(xml.contains("ucd=\"phys.entropy\""));
        assert!(xml.contains("unit=\"keV.cm2\""));
        assert!(xml.contains("ucd=\"phys.temperature\""));
        let parsed = parse_votable_xml(&xml).expect("parse radial profile VOTable");
        assert_eq!(parsed.rows.len(), prof.bins.len());
    }

    #[test]
    fn samp_lockfile_parser_and_strict_loopback_enforcement() {
        let valid = "# SAMP lockfile\nsamp.secret=abc123xyz\nsamp.hub.xmlrpc.url=http\\://127.0.0.1\\:45678/xmlrpc\nsamp.profile.version=1.3\n";
        let lf = parse_samp_lockfile(valid).expect("valid loopback lockfile");
        assert_eq!(lf.secret, "abc123xyz");
        assert_eq!(lf.hub_xmlrpc_url, "http://127.0.0.1:45678/xmlrpc");
        assert_eq!(lf.profile_version, "1.3");

        assert!(validate_loopback_samp_url("http://localhost:21012/xmlrpc").is_ok());
        assert!(validate_loopback_samp_url("http://[::1]:21012/xmlrpc").is_ok());
        assert!(validate_loopback_samp_url("http://evil.example.com:21012/xmlrpc").is_err());
        assert!(validate_loopback_samp_url("https://127.0.0.1:21012/xmlrpc").is_err());
        assert!(validate_loopback_samp_url("http://127.0.0.1@evil.com/xmlrpc").is_err());
        assert!(validate_loopback_samp_url("http://169.254.169.254/latest/meta-data").is_err());
    }

    #[test]
    fn xmlrpc_call_and_response_round_trip() {
        let mut meta = BTreeMap::new();
        meta.insert("samp.name".into(), XmlRpcValue::String("HaloSight".into()));
        let call = build_xmlrpc_call(
            "samp.hub.declareMetadata",
            &[XmlRpcValue::String("priv-key".into()), XmlRpcValue::Struct(meta)],
        );
        assert!(call.contains("<methodName>samp.hub.declareMetadata</methodName>"));
        assert!(call.contains("HaloSight"));

        let mut reg = BTreeMap::new();
        reg.insert("samp.private-key".into(), XmlRpcValue::String("k-42".into()));
        reg.insert("samp.self-id".into(), XmlRpcValue::String("c-7".into()));
        let resp_xml = build_xmlrpc_response(&XmlRpcValue::Struct(reg.clone()));
        let parsed = parse_xmlrpc_response(&resp_xml).expect("parse xmlrpc response");
        assert_eq!(parsed, XmlRpcValue::Struct(reg));
    }

    /// A bundle saved before the field existed was made with c17.03 / FG11, not today's default.
    #[test]
    fn session_without_a_model_is_read_as_c17_fg11() {
        let old: SessionInstrumentState = serde_json::from_value(serde_json::json!({})).unwrap();
        assert_eq!(old.cloudy_model, "c17-fg11");
        assert_eq!(SessionInstrumentState::default().cloudy_model, "c17-fg11");
        // The app's own session file names its model under `analysis`.
        let model_of = |analysis: serde_json::Value| {
            let raw = serde_json::json!({ "schema": "cgs-session", "schemaVersion": 1, "scale": "CGM", "analysis": analysis });
            let bundle = validate_session_bundle(&raw).normalized_bundle.expect("normalized bundle");
            bundle.state.instrument.cloudy_model
        };
        assert_eq!(model_of(serde_json::json!({ "cloudyModel": "c23-fg20" })), "c23-fg20");
        assert_eq!(model_of(serde_json::json!({})), "c17-fg11");
    }

    /// Both session formats keep a stored turbulence and estimator; a bundle without one hashes as it always did.
    #[test]
    fn session_keeps_the_turbulence_and_estimator_it_stored() {
        let state = |instrument: Value| -> SessionStatePayload {
            serde_json::from_value(serde_json::json!({
                "scale": "CGM", "object_id": "o", "galaxy_label": "g", "suite": "s", "redshift": 0.0,
                "active_field": "OVI", "render_mode": "absorption", "theme": "dark",
                "layout_mode": "split", "active_tab": "spectra", "instrument": instrument
            }))
            .unwrap()
        };
        let b = serde_json::to_value(export_session_bundle(state(serde_json::json!({ "b_turb_kms": 5.0, "estimator": "nearest_cell" })), "t")).unwrap();
        assert_eq!(b["state"]["instrument"]["b_turb_kms"], 5.0);
        let back = validate_session_bundle(&b);
        assert!(back.integrity_verified);
        let kept = back.normalized_bundle.unwrap().state.instrument;
        assert_eq!((kept.b_turb_kms, kept.estimator.as_deref()), (Some(5.0), Some("nearest_cell")));
        let old = serde_json::to_value(export_session_bundle(state(serde_json::json!({})), "t")).unwrap();
        assert!(["b_turb_kms", "estimator"].iter().all(|k| old["state"]["instrument"].get(*k).is_none()));
        let flat = serde_json::json!({ "schema": "cgs-session", "schemaVersion": 1, "scale": "CGM", "spectraControls": { "bTurbKms": 5, "estimator": "nearest_cell" } });
        let bundle = validate_session_bundle(&flat).normalized_bundle.expect("normalized bundle");
        assert_eq!(bundle.state.instrument.b_turb_kms, Some(5.0));
        assert_eq!(bundle.state.instrument.estimator.as_deref(), Some("nearest_cell"));
    }

    #[test]
    fn session_bundle_round_trip_and_tamper_detection() {
        let state = SessionStatePayload {
            scale: "CGM".into(),
            object_id: "cgm-488530".into(),
            galaxy_label: "TNG50-1 #488530".into(),
            suite: "TNG50-1".into(),
            snapshot_source: Some("rust-object:cgm-488530".into()),
            redshift: 0.25,
            r200c_kpc: Some(215.0),
            active_field: "OVI".into(),
            render_mode: "absorption".into(),
            active_emission_line: Some("OVI_1032".into()),
            theme: "dark".into(),
            layout_mode: "split".into(),
            active_tab: "spectra".into(),
            camera: SessionCameraState::default(),
            sightline: SessionSightlineState::default(),
            instrument: SessionInstrumentState::default(),
            layers: serde_json::json!({ "gas": true, "stars": true }),
            transfer: serde_json::json!({ "preset": "thor", "gamma": 1.1 }),
            active_overlays: vec!["COS-Halos".into()],
            active_modules: vec!["radial".into()],
            filters: serde_json::json!({}),
            favorites: vec!["cgm-488530".into()],
            extra: BTreeMap::new(),
        };

        let bundle = export_session_bundle(state, "2026-11-26T18:00:00Z");
        assert_eq!(bundle.sha256_fingerprint.len(), 64);

        let val = serde_json::to_value(&bundle).unwrap();
        let report = validate_session_bundle(&val);
        assert!(report.valid);
        assert!(report.integrity_verified);
        assert_eq!(report.computed_sha256, bundle.sha256_fingerprint);

        // Tamper with redshift -> integrity_verified becomes false while schema stays readable
        let mut tampered = val.clone();
        tampered["state"]["redshift"] = serde_json::json!(1.5);
        let tampered_report = validate_session_bundle(&tampered);
        assert!(tampered_report.valid);
        assert!(!tampered_report.integrity_verified);
        assert!(!tampered_report.warnings.is_empty());
    }

    #[test]
    fn dynamic_bibtex_tailors_strictly_to_active_suite_and_surveys() {
        // Case 1: TNG50 + COS-Halos + CLOUDY c17
        let tng_ctx = CitationContext {
            suite: "TNG50-1".into(),
            scale: "CGM".into(),
            galaxy_label: "TNG50-1 #472".into(),
            redshift: 0.0,
            cloudy_model: "c17-fg11".into(),
            render_mode: "absorption".into(),
            active_overlays: vec!["COS-Halos".into()],
            active_modules: vec![],
            include_vo_interop: true,
        };
        let tng_bib = generate_citations(&tng_ctx);
        let tng_keys: BTreeSet<&str> = tng_bib.entries.iter().map(|e| e.key.as_str()).collect();
        assert!(tng_keys.contains("Pillepich2019"));
        assert!(tng_keys.contains("Pillepich2018"));
        assert!(tng_keys.contains("Nelson2019"));
        assert!(tng_keys.contains("Tumlinson2013"));
        assert!(tng_keys.contains("Werk2014"));
        assert!(tng_keys.contains("Ferland2017"));
        assert!(tng_keys.contains("Ochsenbein2019"));
        assert!(!tng_keys.contains("Hopkins2018"), "must not cite FIRE-2 when TNG is active");
        assert!(!tng_keys.contains("Lelli2016"), "must not cite SPARC when only COS-Halos is active");
        assert!(tng_bib.methods_latex.contains("TNG50"));
        assert!(tng_bib.methods_latex.contains("COS-Halos"));

        // Case 2: FIRE-2 + SPARC + Radio + CLOUDY c23-fg20
        let fire_ctx = CitationContext {
            suite: "FIRE-2".into(),
            scale: "CGM".into(),
            galaxy_label: "m12i".into(),
            redshift: 0.0,
            cloudy_model: "c23-fg20".into(),
            render_mode: "absorption".into(),
            active_overlays: vec!["SPARC".into()],
            active_modules: vec!["radio".into()],
            include_vo_interop: false,
        };
        let fire_bib = generate_citations(&fire_ctx);
        let fire_keys: BTreeSet<&str> = fire_bib.entries.iter().map(|e| e.key.as_str()).collect();
        assert!(fire_keys.contains("Hopkins2018"));
        assert!(fire_keys.contains("Wetzel2023"));
        assert!(fire_keys.contains("Lelli2016"));
        assert!(fire_keys.contains("Burn1966"));
        // The c23-fg20 grid is a CLOUDY c23.01 run, so it cites the c23 release, not c17.03.
        assert!(fire_keys.contains("Gunasekera2023") && !fire_keys.contains("Ferland2017"));
        assert!(fire_keys.contains("FaucherGiguere2020"));
        assert!(!fire_keys.contains("Pillepich2018"), "must not cite TNG when FIRE-2 is active");
        assert!(!fire_keys.contains("Tumlinson2013"), "must not cite COS-Halos when only SPARC is active");
        assert!(fire_bib.methods_latex.contains("FIRE-2"));
        assert!(fire_bib.methods_latex.contains("SPARC"));

        // Case 3: Auriga + CGM2 survey
        let auriga_ctx = CitationContext {
            suite: "Auriga".into(),
            scale: "CGM".into(),
            galaxy_label: "Au-6".into(),
            redshift: 0.1,
            cloudy_model: "c17-fg11".into(),
            render_mode: "absorption".into(),
            active_overlays: vec!["CGM²".into(), "CUBS".into()],
            active_modules: vec!["thor".into()],
            include_vo_interop: true,
        };
        let auriga_bib = generate_citations(&auriga_ctx);
        let auriga_keys: BTreeSet<&str> = auriga_bib.entries.iter().map(|e| e.key.as_str()).collect();
        assert!(auriga_keys.contains("Grand2017"));
        assert!(auriga_keys.contains("Wilde2021"));
        assert!(auriga_keys.contains("Chen2020"));
        assert!(auriga_keys.contains("Byrohl2026"));
        assert!(auriga_keys.contains("Boyd2020"));
        assert!(auriga_keys.contains("Nelson2026salsa"));
        assert!(!auriga_keys.contains("Pillepich2019"));

        // Case 4: STARFORGE Sub-pc GMC auto-BibTeX + CC-BY 4.0 attribution
        let sf_ctx = CitationContext {
            suite: "STARFORGE".into(),
            scale: "ISM".into(),
            galaxy_label: "M2e4 Fiducial GMC".into(),
            redshift: 0.0,
            cloudy_model: "c17-fg11".into(),
            render_mode: "volume".into(),
            active_overlays: vec![],
            active_modules: vec!["starforge_gmc".into()],
            include_vo_interop: false,
        };
        let sf_bib = generate_citations(&sf_ctx);
        let sf_keys: BTreeSet<&str> = sf_bib.entries.iter().map(|e| e.key.as_str()).collect();
        assert!(sf_keys.contains("Grudic2021"));
        assert!(sf_keys.contains("Grudic2022"));
        assert!(sf_keys.contains("Guszejnov2021"));
        assert!(sf_keys.contains("Guszejnov2022"));
        assert!(sf_bib.methods_latex.contains("STARFORGE Project"));
    }

    #[test]
    fn votable_absorber_summary_round_trip() {
        let rows = vec![AbsorberSummaryRow {
            sightline_id: "sl_042".into(),
            ion: "OVI".into(),
            rest_wavelength_a: 1031.9261,
            log_n_total_cm2: 14.42,
            ew_ma: 224.5,
            n_components: 2,
            v_centroid_kms: -18.3,
            delta_v90_kms: 94.2,
            impact_b_kpc: 55.0,
            detection_flag: "DETECTED".into(),
        }];
        let doc = build_absorber_summary_votable("TNG50-1 #472", "TNG50-1", 0.0, &rows);
        let xml = write_votable_xml(&doc);
        assert!(xml.contains("cgs_absorber_summary"));
        assert!(xml.contains("ucd=\"meta.code.qual\""));
        let parsed = parse_votable_xml(&xml).expect("parse absorber summary VOTable");
        assert_eq!(parsed.rows.len(), 1);
        assert_eq!(parsed.rows[0][1], "OVI");
        assert_eq!(parsed.rows[0][9], "DETECTED");
    }

    #[test]
    fn xmlrpc_rejects_deep_nesting_and_unescape_xml_handles_ampersand_flood() {
        // Deeply nested <array> must fail cleanly instead of overflowing the stack
        let mut nested = String::from("<methodResponse><params><param>");
        for _ in 0..200 {
            nested.push_str("<value><array><data>");
        }
        nested.push_str("<value><string>leaf</string></value>");
        for _ in 0..200 {
            nested.push_str("</data></array></value>");
        }
        nested.push_str("</param></params></methodResponse>");
        let err = parse_xmlrpc_response(&nested).unwrap_err();
        assert!(
            err.contains("nesting depth"),
            "expected nesting depth error, got: {err}"
        );

        // Repeated '&' without ';' must remain linear-time and preserve characters
        let amps = "&".repeat(10_000);
        assert_eq!(unescape_xml(&amps).len(), 10_000);
    }

    #[test]
    fn latex_escaping_and_nan_guards_in_citations_votable_and_samp() {
        assert_eq!(
            escape_latex(r"A_B 100% C&D $E #F {G} \H ~I ^J"),
            r"A\_B 100\% C\&D \$E \#F \{G\} \textbackslash{}H \textasciitilde{}I \textasciicircum{}J"
        );

        let ctx = CitationContext {
            suite: "TNG50-1".into(),
            scale: "CGM".into(),
            galaxy_label: r"TNG50_Subhalo #488530 (100% H&He $10^{12}$ \input{x})".into(),
            redshift: f64::NAN,
            cloudy_model: "c17-fg11".into(),
            render_mode: "absorption".into(),
            active_overlays: vec![],
            active_modules: vec![],
            include_vo_interop: false,
        };
        let bib = generate_citations(&ctx);
        assert!(bib.methods_latex.contains(r"\textsc{HaloSight}"));
        assert!(bib.software_latex.contains("HaloSight v"));
        assert!(bib.methods_latex.contains(r"TNG50\_Subhalo \#488530"));
        assert!(bib.methods_latex.contains(r"\textbackslash{}input\{x\}"));
        assert!(!bib.methods_latex.contains("NaN"));

        // VOTable & SAMP must sanitize NaN/Inf and emit HaloSight branding
        let doc = build_voigt_components_votable("Obj", "TNG50-1", f64::NAN, &[]);
        let xml = write_votable_xml(&doc);
        assert!(xml.contains("HaloSight v"));
        assert!(!xml.contains("NaN"));
        assert!(!xml.contains("Cosmic Gas Studio"));

        let samp = build_samp_message(
            "coord.pointAt.sky",
            None,
            "target",
            None,
            Some(f64::NAN),
            Some(f64::INFINITY),
        );
        let samp_xml = build_xmlrpc_call("samp.hub.notifyAll", &[samp]);
        assert!(!samp_xml.contains("NaN"));
        assert!(!samp_xml.contains("inf"));
    }

    #[test]
    fn test_wave101a_vo_interop_golden_parity() {
        // XML escape / unescape parity across clean spans, metachars, and control chars
        let tricky = "A & B < C > \"D\" 'E'\x01\t\nZ";
        let escaped = escape_xml(tricky);
        assert_eq!(escaped, "A &amp; B &lt; C &gt; &quot;D&quot; &apos;E&apos;\t\nZ");
        assert_eq!(unescape_xml(&escaped), "A & B < C > \"D\" 'E'\t\nZ");
        assert_eq!(unescape_xml("plain_clean_value_123.45"), "plain_clean_value_123.45");

        // VOTable write -> parse round-trip parity
        let rows = vec![VoigtComponentRow {
            sightline_id: "SL-001".into(),
            ion: "OVI".into(),
            rest_wavelength_a: 1031.9261,
            component_index: 1,
            v_center_kms: -42.5,
            log_n_cm2: 14.35,
            b_doppler_kms: 18.2,
            ew_ma: 112.4,
            log_n_total_cm2: 14.35,
            reduced_chi2: 1.04,
            impact_b_kpc: 55.0,
            column_status: String::new(),
            log_n_limit_cm2: None,
            fit_warnings: String::new(),
        }];
        let doc = build_voigt_components_votable("NGC 1234 & <CGM>", "TNG50-1", 0.25, &rows);
        let xml = write_votable_xml(&doc);
        let parsed = parse_votable_xml(&xml).expect("parse_votable_xml round-trip");
        assert_eq!(parsed.fields.len(), doc.fields.len());
        assert_eq!(parsed.rows, doc.rows);
        assert_eq!(parsed.table_name, doc.table_name);

        // XML-RPC serialization parity
        let mut map = BTreeMap::new();
        map.insert("id".into(), XmlRpcValue::Int(42));
        map.insert("flag".into(), XmlRpcValue::Bool(true));
        map.insert("label".into(), XmlRpcValue::String("O VI <1032> & H I".into()));
        let call = build_xmlrpc_call("samp.hub.register", &[XmlRpcValue::Struct(map)]);
        assert!(call.contains("<int>42</int>"));
        assert!(call.contains("<boolean>1</boolean>"));
        assert!(call.contains("<string>O VI &lt;1032&gt; &amp; H I</string>"));
    }

    #[test]
    fn test_wave102b_vo_interop_golden_parity() {
        // Verify chunked push_escaped_xml & fast-path unescape_xml exact parity
        let cases = [
            "14.2305",
            "plain_ascii_token",
            "A & B < C > D \"E\" 'F'",
            "ctrl\x00\x07\x1fkeep\t\n\rok",
            "unicode: α β γ λ=1031.9261 Å & O VI",
        ];
        for s in cases {
            let esc = escape_xml(s);
            assert!(!esc.contains('\x00') && !esc.contains('\x07') && !esc.contains('\x1f'));
            let unesc = unescape_xml(&esc);
            let expected_clean: String = s
                .chars()
                .filter(|c| !c.is_control() || matches!(c, '\n' | '\r' | '\t'))
                .collect();
            assert_eq!(unesc, expected_clean);
        }

        // Verify VOTable write -> parse roundtrip parity with special characters and numeric cells
        let doc = VotableDocument {
            resource_name: "CGM & IGM <Survey>".to_string(),
            description: "Synthetic \"Voigt\" & 'EW' table".to_string(),
            table_id: "123-bad id".to_string(),
            table_name: "abs_table".to_string(),
            coosys: VotableCoosys {
                id: "J2000".to_string(),
                system: "ICRS".to_string(),
                epoch: Some("J2015.5".to_string()),
                equinox: Some("J2000".to_string()),
            },
            params: vec![VotableParam {
                name: "suite".to_string(),
                datatype: VotableDatatype::Char,
                arraysize: None,
                value: "TNG50-1 & EAGLE".to_string(),
                ucd: Some("meta.dataset".to_string()),
                unit: None,
                description: Some("Simulation <suite>".to_string()),
            }],
            fields: vec![
                VotableField {
                    id: "ion_name".to_string(),
                    name: "ion".to_string(),
                    datatype: VotableDatatype::Char,
                    arraysize: None,
                    ucd: Some("phys.atmol.ionStage".to_string()),
                    unit: None,
                    description: Some("Ion & transition".to_string()),
                },
                VotableField {
                    id: "logN".to_string(),
                    name: "logN".to_string(),
                    datatype: VotableDatatype::Double,
                    arraysize: None,
                    ucd: Some("phys.columnDensity".to_string()),
                    unit: Some("cm-2".to_string()),
                    description: None,
                },
            ],
            rows: vec![
                vec!["O VI <1032>".to_string(), "14.3250".to_string()],
                vec!["C IV & Si IV".to_string(), "13.8125".to_string()],
            ],
        };
        let xml = write_votable_xml(&doc);
        assert!(xml.contains("ID=\"_123-bad_id\""));
        let parsed = parse_votable_xml(&xml).expect("round-trip parse must succeed");
        assert_eq!(parsed.fields.len(), 2);
        assert_eq!(parsed.rows, doc.rows);
        assert_eq!(parsed.params.len(), 1);
        assert_eq!(parsed.params[0].value, "TNG50-1 & EAGLE");
    }

    #[test]
    fn inapp_vo_citations_guard_against_wrong_dois_and_bibcodes() {
        const FORBIDDEN: &[&str] = &[
            "10.3847/1538-4357/acf4fb",
            "10.1016/j.ascom.2025.100938",
            "10.1051/0004-6361/202348241",
            "10.1051/0004-6361/202348400",
            "10.1093/mnras/stae419",
            "10.1093/mnras/stae372",
            "10.1093/mnras/stad118",
            "10.1086/338699",
            "10.3847/1538-4365/abbc19",
            "10.5281/zenodo.10887574",
            "Boyd2023",
            "Byrohl2025",
            "Byrohl2023THOR",
            "2023ApJ...956..124B",
            "2025A&C....5100938B",
        ];

        for cit in CITATION_DB {
            for bad in FORBIDDEN {
                assert!(
                    !cit.key.contains(bad)
                        && !cit.bibcode.contains(bad)
                        && !cit.bibtex.contains(bad),
                    "Forbidden stale citation token {bad:?} found in CITATION_DB entry {}",
                    cit.key
                );
            }
        }

        let ctx = CitationContext {
            suite: "TNG50-1".into(),
            scale: "CGM".into(),
            galaxy_label: "TNG50-1 #472".into(),
            redshift: 0.0,
            cloudy_model: "c17-fg11".into(),
            render_mode: "absorption".into(),
            active_overlays: vec![],
            active_modules: vec!["thor".into(), "voronoi".into()],
            include_vo_interop: true,
        };
        let bundle = generate_citations(&ctx);
        for bad in FORBIDDEN {
            assert!(
                !bundle.bibtex.contains(bad) && !bundle.methods_latex.contains(bad),
                "Forbidden stale citation token {bad:?} emitted in CitationBundle"
            );
        }
        assert!(bundle.bibtex.contains("10.21105/joss.02581"));
        assert!(bundle.bibtex.contains("10.33232/001c.175274"));
        assert!(bundle.bibtex.contains("10.1051/0004-6361/202556517"));
        assert!(bundle.methods_latex.contains("SALSA-style unstructured Voronoi ray-stepping \\citep{Nelson2026salsa}"));
        assert!(bundle.methods_latex.contains("\\citep{Byrohl2026}"));
    }

    #[test]
    fn r8_votable_xml_guards_prefix_collisions_attr_spoofing_dtd_and_self_closing_tr() {
        // 1. Tag prefix collision: <TABLEDATA> alone must not satisfy <TABLE>, <VOTABLE_FAKE> rejected
        let fake_root = r#"<VOTABLE_FAKE><TABLE><FIELD name="a" datatype="char"/></TABLE></VOTABLE_FAKE>"#;
        assert!(parse_votable_xml(fake_root).is_err());

        let missing_table = r#"<VOTABLE version="1.4"><TABLEDATA><FIELD name="a" datatype="char"/></TABLEDATA></VOTABLE>"#;
        assert!(parse_votable_xml(missing_table).is_err());

        // 2. DTD <!ENTITY declaration rejected
        let dtd = r#"<!DOCTYPE VOTABLE [<!ENTITY xxe "boom">]><VOTABLE version="1.4"><RESOURCE><TABLE><FIELD name="a" datatype="char"/></TABLE></RESOURCE></VOTABLE>"#;
        assert!(parse_votable_xml(dtd).unwrap_err().contains("ENTITY"));

        // 3. Attribute spoofing inside another attribute value, quoted '>', <PARAMETER>/<FIELDS> ignored, self-closing <TR/>
        let xml = r#"<?xml version="1.0"?>
<VOTABLE version="1.4">
  <RESOURCE name="R">
    <PARAM description="note name='spoof' value='bad'" name="real_p" datatype="char" value="a > b"/>
    <PARAMETER name="not_a_param" value="ignored"/>
    <TABLE ID="t1" name="T">
      <FIELD ID="f1" description="hint unit='spoof'" name="col_a" datatype="char"/>
      <FIELDS name="not_a_field"/>
      <DATA>
        <TABLEDATA>
          <TR/>
          <TR><TD>ok</TD></TR>
        </TABLEDATA>
      </DATA>
    </TABLE>
  </RESOURCE>
</VOTABLE>"#;
        let parsed = parse_votable_xml(xml).expect("hardened VOTable should parse");
        assert_eq!(parsed.params.len(), 1);
        assert_eq!(parsed.params[0].name, "real_p");
        assert_eq!(parsed.params[0].value, "a > b");
        assert_eq!(parsed.fields.len(), 1);
        assert_eq!(parsed.fields[0].name, "col_a");
        assert_eq!(parsed.fields[0].unit, None);
        assert_eq!(parsed.rows.len(), 2);
        assert!(parsed.rows[0].is_empty());
        assert_eq!(parsed.rows[1], vec!["ok"]);

        // 4. Illegal XML 1.0 noncharacters stripped on escape and NUL entity not decoded
        assert_eq!(escape_xml("a\u{FFFE}b\u{FFFF}c"), "abc");
        assert!(!unescape_xml("a&#0;b&#x0;c&#x1f;d&#xFFFE;e").contains('\0'));
        assert!(!unescape_xml("&#x1f;").contains('\x1f'));
        assert_eq!(unescape_xml("&#x41;"), "A");
    }

    #[test]
    fn r8_radial_profile_and_catalog_votables_guard_non_finite_and_i64_overflow() {
        let mut prof = crate::profiles::compute_radial_profiles(
            &crate::snapshot::GasSnapshot::generate_for_object(
                "native-tng50-472",
                Some("CGM"),
                Some("TNG50-1"),
                Some(320.0),
                500,
            ),
            &crate::profiles::RadialProfileRequest::default(),
        );
        if let Some(first) = prof.bins.first_mut() {
            first.ne_cm3 = f64::NAN;
            first.t_mw_k = f64::INFINITY;
            first.pth_erg_cm3 = f64::NEG_INFINITY;
        }
        let doc = build_radial_profiles_votable("Halo", "TNG50-1", &prof);
        let xml = write_votable_xml(&doc);
        assert!(!xml.contains("NaN"), "VOTable XML must not emit NaN: {xml}");
        assert!(!xml.contains("inf"), "VOTable XML must not emit inf: {xml}");

        let table = CatalogTable {
            id: "overflow_test".into(),
            name: "overflow_test".into(),
            path: "mem://test".into(),
            family: crate::catalog::CatalogFamily::GenericTabular,
            snapshot_num: None,
            id_column: "big_id".into(),
            row_ids: vec![0, 1],
            row_count: 2,
            columns: vec![crate::catalog::CatalogColumn {
                meta: crate::catalog::CatalogColumnMeta {
                    key: "big_id".into(),
                    label: "big_id".into(),
                    unit: String::new(),
                    description: String::new(),
                    family: crate::catalog::CatalogFamily::GenericTabular,
                    family_label: "Tabular Catalog".into(),
                    log_recommended: false,
                    dtype: CatalogColumnDtype::Int64,
                    min: Some(42.0),
                    max: Some(1e30),
                    finite_count: 2,
                },
                values: vec![42.0, 1e30],
                int_values: None,
                str_values: None,
            }],
        };
        let cat_doc = build_catalog_table_votable(&table, 10);
        assert_eq!(cat_doc.rows[0][0], "42");
        assert_eq!(cat_doc.rows[1][0], "");
    }

    #[test]
    fn r8_samp_lockfile_and_xmlrpc_reject_malformed_inputs() {
        // URL smuggling, port 0, backslashes, and control characters must fail
        for bad_url in [
            "http://127.0.0.1:0/xmlrpc",
            "http://[::1]:0/xmlrpc",
            "http://127.0.0.1\\@evil.com/xmlrpc",
            "http://127.0.0.1:8080/xmlrpc\r\nX-Injected: 1",
            "http://127.0.0.1:8080/xmlrpc\0",
            "http://127.0.0.1:8080/xmlrpc\u{00a0}",
        ] {
            assert!(
                validate_loopback_samp_url(bad_url).is_err(),
                "Expected URL '{bad_url:?}' to be rejected"
            );
        }

        // Control char in samp.secret and oversized lockfile must fail
        let ctrl_secret = "samp.secret=abc\\ndef\nsamp.hub.xmlrpc.url=http\\://127.0.0.1\\:1234/xmlrpc\n";
        assert!(parse_samp_lockfile(ctrl_secret).is_err());

        let huge_lockfile = format!(
            "samp.secret={}\nsamp.hub.xmlrpc.url=http\\://127.0.0.1\\:1234/xmlrpc\n",
            "a".repeat(MAX_SAMP_LOCKFILE_BYTES + 16)
        );
        assert!(parse_samp_lockfile(&huge_lockfile).is_err());

        // Malformed XML-RPC <int>, <i4>, <boolean> must return honest errors instead of silent defaults
        let bad_int = "<methodResponse><params><param><value><int>abc</int></value></param></params></methodResponse>";
        assert!(parse_xmlrpc_response(bad_int).unwrap_err().contains("<int>"));
        let bad_i4 = "<methodResponse><params><param><value><i4>999999999999999999999</i4></value></param></params></methodResponse>";
        assert!(parse_xmlrpc_response(bad_i4).unwrap_err().contains("<i4>"));
        let bad_bool = "<methodResponse><params><param><value><boolean>maybe</boolean></value></param></params></methodResponse>";
        assert!(parse_xmlrpc_response(bad_bool).unwrap_err().contains("<boolean>"));

        // Normal <params> response containing literal <fault> text (escaped and raw f > p) stays Ok,
        // while a <fault> whose faultString mentions <params> (f < p) still returns Err.
        let ok_resp = build_xmlrpc_response(&XmlRpcValue::String("not a <fault>".into()));
        assert_eq!(
            parse_xmlrpc_response(&ok_resp).unwrap(),
            XmlRpcValue::String("not a <fault>".into())
        );
        let raw_params_with_fault = "<methodResponse><params><param><value><string>ok</string></value></param><!-- <fault> --></params></methodResponse>";
        assert_eq!(
            parse_xmlrpc_response(raw_params_with_fault).unwrap(),
            XmlRpcValue::String("ok".into())
        );
        let fault_with_params = "<methodResponse><fault><value><struct><member><name>faultCode</name><value><int>1</int></value></member><member><name>faultString</name><value><string>bad <params> payload</string></value></member></struct></value></fault></methodResponse>";
        let fault_err = parse_xmlrpc_response(fault_with_params).unwrap_err();
        assert!(fault_err.contains("bad <params> payload"), "unexpected err: {fault_err}");
    }
}
