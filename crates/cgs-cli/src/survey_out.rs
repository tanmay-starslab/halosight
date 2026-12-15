//! `cgs survey run` outputs: typed tables (CSV and Parquet), NumPy `.npz` spectra, the covering-fraction
//! table (CSV and LaTeX), a quick-look SVG, and atomic file writes.

use parquet::basic::Compression;
use parquet::column::writer::ColumnWriter;
use parquet::data_type::ByteArray;
use parquet::file::properties::WriterProperties;
use parquet::file::writer::SerializedFileWriter;
use parquet::schema::parser::parse_message_type;
use std::fmt::Write as _;
use std::io::Write as _;
use std::path::Path;
use std::sync::Arc;

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Ty {
    Str,
    F64,
    I64,
    Bool,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Cell {
    S(String),
    F(f64),
    I(i64),
    B(bool),
    Null,
}

impl Cell {
    /// Non-finite floats are stored as null (empty CSV field, Parquet null) rather than "NaN".
    pub fn f(v: f64) -> Cell {
        if v.is_finite() {
            Cell::F(v)
        } else {
            Cell::Null
        }
    }
    pub fn s(v: impl Into<String>) -> Cell {
        Cell::S(v.into())
    }
    pub fn of(v: Option<f64>) -> Cell {
        v.map_or(Cell::Null, Cell::f)
    }
}

#[derive(Debug, Clone)]
pub struct Table {
    pub schema: Vec<(&'static str, Ty)>,
    pub rows: Vec<Vec<Cell>>,
}

impl Table {
    pub fn new(schema: &[(&'static str, Ty)]) -> Self {
        Self {
            schema: schema.to_vec(),
            rows: Vec::new(),
        }
    }

    pub fn push(&mut self, row: Vec<Cell>) {
        debug_assert_eq!(row.len(), self.schema.len());
        self.rows.push(row);
    }

    pub fn col(&self, name: &str) -> usize {
        self.schema
            .iter()
            .position(|(n, _)| *n == name)
            .unwrap_or_else(|| panic!("no column {name}"))
    }

    pub fn to_csv(&self) -> String {
        let mut out = String::new();
        out.push_str(
            &self
                .schema
                .iter()
                .map(|(n, _)| *n)
                .collect::<Vec<_>>()
                .join(","),
        );
        out.push('\n');
        for row in &self.rows {
            for (i, c) in row.iter().enumerate() {
                if i > 0 {
                    out.push(',');
                }
                match c {
                    Cell::S(s) => out.push_str(&csv_escape(s)),
                    Cell::F(v) => {
                        let _ = write!(out, "{v}");
                    }
                    Cell::I(v) => {
                        let _ = write!(out, "{v}");
                    }
                    Cell::B(v) => out.push_str(if *v { "true" } else { "false" }),
                    Cell::Null => {}
                }
            }
            out.push('\n');
        }
        out
    }

    pub fn write_csv(&self, path: &Path) -> Result<(), String> {
        write_atomic(path, self.to_csv().as_bytes())
    }

    pub fn write_parquet(&self, path: &Path) -> Result<(), String> {
        let mut msg = String::from("message survey {\n");
        for (name, ty) in &self.schema {
            let t = match ty {
                Ty::Str => "BYTE_ARRAY",
                Ty::F64 => "DOUBLE",
                Ty::I64 => "INT64",
                Ty::Bool => "BOOLEAN",
            };
            let logical = if *ty == Ty::Str { " (UTF8)" } else { "" };
            let _ = writeln!(msg, "  OPTIONAL {t} {name}{logical};");
        }
        msg.push_str("}\n");
        let schema =
            Arc::new(parse_message_type(&msg).map_err(|e| format!("parquet schema: {e}"))?);
        let props = Arc::new(
            WriterProperties::builder()
                .set_compression(Compression::UNCOMPRESSED)
                .set_created_by("cgs survey".to_string())
                .build(),
        );
        let tmp = tmp_path(path);
        let file =
            std::fs::File::create(&tmp).map_err(|e| format!("create {}: {e}", tmp.display()))?;
        let perr =
            |e: parquet::errors::ParquetError| format!("parquet write {}: {e}", path.display());
        let mut writer = SerializedFileWriter::new(file, schema, props).map_err(perr)?;
        let mut rg = writer.next_row_group().map_err(perr)?;
        for ci in 0..self.schema.len() {
            let mut col = rg
                .next_column()
                .map_err(perr)?
                .ok_or_else(|| "parquet: fewer columns than the schema".to_string())?;
            let defs: Vec<i16> = self
                .rows
                .iter()
                .map(|r| i16::from(!matches!(r[ci], Cell::Null)))
                .collect();
            match col.untyped() {
                ColumnWriter::ByteArrayColumnWriter(w) => {
                    let vals: Vec<ByteArray> = self
                        .rows
                        .iter()
                        .filter_map(|r| match &r[ci] {
                            Cell::S(s) => Some(ByteArray::from(s.as_str())),
                            _ => None,
                        })
                        .collect();
                    w.write_batch(&vals, Some(&defs), None).map_err(perr)?;
                }
                ColumnWriter::DoubleColumnWriter(w) => {
                    let vals: Vec<f64> = self
                        .rows
                        .iter()
                        .filter_map(|r| {
                            if let Cell::F(v) = r[ci] {
                                Some(v)
                            } else {
                                None
                            }
                        })
                        .collect();
                    w.write_batch(&vals, Some(&defs), None).map_err(perr)?;
                }
                ColumnWriter::Int64ColumnWriter(w) => {
                    let vals: Vec<i64> = self
                        .rows
                        .iter()
                        .filter_map(|r| {
                            if let Cell::I(v) = r[ci] {
                                Some(v)
                            } else {
                                None
                            }
                        })
                        .collect();
                    w.write_batch(&vals, Some(&defs), None).map_err(perr)?;
                }
                ColumnWriter::BoolColumnWriter(w) => {
                    let vals: Vec<bool> = self
                        .rows
                        .iter()
                        .filter_map(|r| {
                            if let Cell::B(v) = r[ci] {
                                Some(v)
                            } else {
                                None
                            }
                        })
                        .collect();
                    w.write_batch(&vals, Some(&defs), None).map_err(perr)?;
                }
                _ => return Err("parquet: unexpected column type".to_string()),
            }
            col.close().map_err(perr)?;
        }
        rg.close().map_err(perr)?;
        writer.close().map_err(perr)?;
        std::fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))
    }
}

pub fn csv_escape(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

fn tmp_path(path: &Path) -> std::path::PathBuf {
    let mut name = path
        .file_name()
        .map(|n| n.to_os_string())
        .unwrap_or_default();
    name.push(format!(".tmp{}", std::process::id()));
    path.with_file_name(name)
}

/// Write via a temporary file and rename, so an interrupted run never leaves a truncated record behind.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let tmp = tmp_path(path);
    std::fs::write(&tmp, bytes).map_err(|e| format!("write {}: {e}", tmp.display()))?;
    std::fs::rename(&tmp, path).map_err(|e| format!("rename to {}: {e}", path.display()))
}

// ---------------------------------------------------------------------------------------------
// NPZ
// ---------------------------------------------------------------------------------------------

fn npy_f64(values: &[f64]) -> Vec<u8> {
    let mut header = format!(
        "{{'descr': '<f8', 'fortran_order': False, 'shape': ({},), }}",
        values.len()
    );
    while (10 + header.len() + 1) % 64 != 0 {
        header.push(' ');
    }
    header.push('\n');
    let mut out = b"\x93NUMPY\x01\x00".to_vec();
    out.extend_from_slice(&(header.len() as u16).to_le_bytes());
    out.extend_from_slice(header.as_bytes());
    for v in values {
        out.extend_from_slice(&v.to_le_bytes());
    }
    out
}

/// One `.npz` (stored, uncompressed zip of `.npy` float64 vectors), readable with `numpy.load`.
pub fn write_npz(path: &Path, arrays: &[(String, Vec<f64>)]) -> Result<(), String> {
    let mut buf = std::io::Cursor::new(Vec::new());
    {
        let mut zw = zip::ZipWriter::new(&mut buf);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Stored);
        for (name, vals) in arrays {
            zw.start_file(format!("{name}.npy"), opts)
                .map_err(|e| format!("npz: {e}"))?;
            zw.write_all(&npy_f64(vals))
                .map_err(|e| format!("npz: {e}"))?;
        }
        zw.finish().map_err(|e| format!("npz: {e}"))?;
    }
    write_atomic(path, &buf.into_inner())
}

// ---------------------------------------------------------------------------------------------
// Covering fractions
// ---------------------------------------------------------------------------------------------

/// One ion in one ray, reduced to what the covering fraction needs.
#[derive(Debug, Clone)]
pub struct CoverPoint {
    pub validity: &'static str,
    pub ion: String,
    pub b_value: f64,
    pub detected: bool,
}

pub fn covering_edges(explicit: &Option<Vec<f64>>, n_bins: usize, b_values: &[f64]) -> Vec<f64> {
    if let Some(e) = explicit {
        return e.clone();
    }
    let lo = b_values.iter().copied().fold(f64::INFINITY, f64::min);
    let hi = b_values.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    if !lo.is_finite() || !hi.is_finite() {
        return vec![0.0, 1.0];
    }
    if hi <= lo {
        return vec![lo, lo];
    }
    (0..=n_bins)
        .map(|i| lo + (hi - lo) * i as f64 / n_bins as f64)
        .collect()
}

pub const COVER_SCHEMA: &[(&str, Ty)] = &[
    ("validity", Ty::Str),
    ("ion", Ty::Str),
    ("b_unit", Ty::Str),
    ("b_lo", Ty::F64),
    ("b_hi", Ty::F64),
    ("n_rays", Ty::I64),
    ("n_detected", Ty::I64),
    ("covering_fraction", Ty::F64),
    ("ci68_lo", Ty::F64),
    ("ci68_hi", Ty::F64),
];

/// Covering fraction per (validity, ion, bin) with 68% Wilson intervals. Real-cell and stand-in rays are
/// never pooled: each validity class gets its own rows. The last bin includes its upper edge.
pub fn covering_table(points: &[CoverPoint], edges: &[f64], b_unit: &str) -> Table {
    let mut t = Table::new(COVER_SCHEMA);
    let mut groups: Vec<(&'static str, String)> =
        points.iter().map(|p| (p.validity, p.ion.clone())).collect();
    groups.sort();
    groups.dedup();
    let nbins = edges.len().saturating_sub(1);
    for (validity, ion) in groups {
        for bi in 0..nbins {
            let (lo, hi) = (edges[bi], edges[bi + 1]);
            let last = bi + 1 == nbins;
            let (mut n, mut k) = (0usize, 0usize);
            for p in points
                .iter()
                .filter(|p| p.validity == validity && p.ion == ion)
            {
                if p.b_value >= lo && (p.b_value < hi || (last && p.b_value <= hi)) {
                    n += 1;
                    k += usize::from(p.detected);
                }
            }
            let (clo, chi) = cgs_core::wilson_ci68(k, n);
            t.push(vec![
                Cell::s(validity),
                Cell::s(ion.clone()),
                Cell::s(b_unit),
                Cell::f(lo),
                Cell::f(hi),
                Cell::I(n as i64),
                Cell::I(k as i64),
                if n == 0 {
                    Cell::Null
                } else {
                    Cell::f(k as f64 / n as f64)
                },
                if n == 0 { Cell::Null } else { Cell::f(clo) },
                if n == 0 { Cell::Null } else { Cell::f(chi) },
            ]);
        }
    }
    t
}

pub fn escape_tex(s: &str) -> String {
    let mut o = String::new();
    for c in s.chars() {
        match c {
            '\\' => o.push_str("\\textbackslash{}"),
            '_' | '%' | '&' | '#' | '$' | '{' | '}' => {
                o.push('\\');
                o.push(c);
            }
            '~' => o.push_str("\\textasciitilde{}"),
            '^' => o.push_str("\\textasciicircum{}"),
            _ => o.push(c),
        }
    }
    o
}

/// AAS-style deluxetable of the covering table. A Data column appears only when stand-in rays are present.
pub fn covering_latex(t: &Table, name: &str, criterion: &str) -> String {
    let (v, i, u, lo, hi, n, k, f, cl, ch) = (
        t.col("validity"),
        t.col("ion"),
        t.col("b_unit"),
        t.col("b_lo"),
        t.col("b_hi"),
        t.col("n_rays"),
        t.col("n_detected"),
        t.col("covering_fraction"),
        t.col("ci68_lo"),
        t.col("ci68_hi"),
    );
    let mixed = t.rows.iter().any(|r| r[v] != Cell::s("real_cells"));
    let unit = t.rows.first().and_then(|r| {
        if let Cell::S(s) = &r[u] {
            Some(s.as_str())
        } else {
            None
        }
    });
    let unit_tex = match unit {
        Some("r200c") => "$R_{200c}$",
        _ => "kpc",
    };
    let num = |c: &Cell, d: usize| match c {
        Cell::F(x) => format!("{x:.d$}"),
        _ => "\\nodata".to_string(),
    };
    let cnt = |c: &Cell| match c {
        Cell::I(x) => x.to_string(),
        _ => String::new(),
    };
    let text = |c: &Cell| match c {
        Cell::S(s) => escape_tex(s),
        _ => String::new(),
    };
    let mut o = String::new();
    o.push_str("% Generated by cgs survey run\n");
    let cols = if mixed { "llccccc" } else { "lccccc" };
    let _ = writeln!(o, "\\begin{{deluxetable}}{{{cols}}}");
    let _ = writeln!(
        o,
        "\\tablecaption{{Covering fraction by impact parameter for {} ({}). \\label{{tab:cover_{}}}}}",
        escape_tex(name),
        escape_tex(criterion),
        name.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_lowercase()
    );
    o.push_str("\\tablehead{\n");
    let data_head = if mixed { "\\colhead{Data} & " } else { "" };
    let _ = writeln!(
        o,
        "{data_head}\\colhead{{Ion}} & \\colhead{{$b$ ({unit_tex})}} & \\colhead{{$N_{{\\rm rays}}$}} & \\colhead{{$N_{{\\rm det}}$}} & \\colhead{{$f_c$}} & \\colhead{{68\\% Wilson CI}}"
    );
    o.push_str("}\n\\startdata\n");
    for r in &t.rows {
        let data = if mixed {
            format!("{} & ", text(&r[v]))
        } else {
            String::new()
        };
        let ci = match (&r[cl], &r[ch]) {
            (Cell::F(a), Cell::F(b)) => format!("{a:.2}--{b:.2}"),
            _ => "\\nodata".to_string(),
        };
        let _ = writeln!(
            o,
            "{data}{} & {}--{} & {} & {} & {} & {ci} \\\\",
            text(&r[i]),
            num(&r[lo], 3).trim_end_matches('0').trim_end_matches('.'),
            num(&r[hi], 3).trim_end_matches('0').trim_end_matches('.'),
            cnt(&r[n]),
            cnt(&r[k]),
            num(&r[f], 2),
        );
    }
    o.push_str("\\enddata\n\\end{deluxetable}\n");
    o
}

// ---------------------------------------------------------------------------------------------
// Quick-look SVG
// ---------------------------------------------------------------------------------------------

/// One plotted detection point: log N_AOD against b.
pub struct LogNPoint {
    pub ion: String,
    pub b_value: f64,
    pub log_n: f64,
    pub detected: bool,
    pub stand_in: bool,
}

const PALETTE: [&str; 8] = [
    "#0072B2", "#D55E00", "#009E73", "#CC79A7", "#E69F00", "#56B4E9", "#000000", "#F0E442",
];

/// Two panels: covering fraction with Wilson bars, and log N of every ray. Pure text SVG, no dependencies.
pub fn quicklook_svg(cover: &Table, points: &[LogNPoint], b_unit: &str, title: &str) -> String {
    let (w, h) = (900.0_f64, 410.0_f64);
    let mut ions: Vec<String> = points.iter().map(|p| p.ion.clone()).collect();
    ions.sort();
    ions.dedup();
    let color =
        |ion: &str| PALETTE[ions.iter().position(|i| i == ion).unwrap_or(0) % PALETTE.len()];
    let stand_in = points.iter().any(|p| p.stand_in);
    let bs: Vec<f64> = points
        .iter()
        .map(|p| p.b_value)
        .filter(|v| v.is_finite())
        .collect();
    let (bmin, bmax) = (
        bs.iter().copied().fold(f64::INFINITY, f64::min),
        bs.iter().copied().fold(f64::NEG_INFINITY, f64::max),
    );
    let (bmin, bmax) = if bmin.is_finite() && bmax > bmin {
        (bmin, bmax)
    } else {
        (0.0, 1.0)
    };
    let ns: Vec<f64> = points
        .iter()
        .map(|p| p.log_n)
        .filter(|v| v.is_finite() && *v > 0.0)
        .collect();
    let (nmin, nmax) = (
        ns.iter().copied().fold(f64::INFINITY, f64::min).floor(),
        ns.iter().copied().fold(f64::NEG_INFINITY, f64::max).ceil(),
    );
    let (nmin, nmax) = if nmin.is_finite() && nmax > nmin {
        (nmin, nmax)
    } else {
        (10.0, 16.0)
    };
    let mut o = String::new();
    let _ = writeln!(
        o,
        "<svg xmlns=\"http://www.w3.org/2000/svg\" width=\"{w}\" height=\"{h}\" viewBox=\"0 0 {w} {h}\" font-family=\"sans-serif\" font-size=\"12\">"
    );
    let _ = writeln!(o, "<rect width=\"{w}\" height=\"{h}\" fill=\"#ffffff\"/>");
    let _ = writeln!(
        o,
        "<text x=\"{}\" y=\"20\" font-size=\"14\">{}</text>",
        20,
        xml(title)
    );
    if stand_in {
        let _ = writeln!(
            o,
            "<text x=\"{}\" y=\"20\" fill=\"#b00020\" font-size=\"14\" text-anchor=\"end\">STAND-IN RAYS INCLUDED, NOT SIMULATION CELLS</text>",
            w - 20.0
        );
    }
    // panel geometry: (x0, x1, y0(top), y1(bottom))
    let panels = [(70.0, 430.0, 50.0, 320.0), (510.0, 870.0, 50.0, 320.0)];
    let sx =
        |p: usize, b: f64| panels[p].0 + (b - bmin) / (bmax - bmin) * (panels[p].1 - panels[p].0);
    let sy_frac = |f: f64| panels[0].3 - f.clamp(0.0, 1.0) * (panels[0].3 - panels[0].2);
    let sy_n = |n: f64| panels[1].3 - (n - nmin) / (nmax - nmin) * (panels[1].3 - panels[1].2);
    for (pi, p) in panels.iter().enumerate() {
        let _ = writeln!(
            o,
            "<rect x=\"{}\" y=\"{}\" width=\"{}\" height=\"{}\" fill=\"none\" stroke=\"#444\"/>",
            p.0,
            p.2,
            p.1 - p.0,
            p.3 - p.2
        );
        let _ = writeln!(
            o,
            "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\">b ({})</text>",
            (p.0 + p.1) / 2.0,
            p.3 + 32.0,
            xml(b_unit)
        );
        for tick in 0..=4 {
            let b = bmin + (bmax - bmin) * f64::from(tick) / 4.0;
            let _ = writeln!(
                o,
                "<text x=\"{}\" y=\"{}\" text-anchor=\"middle\">{}</text>",
                sx(pi, b),
                p.3 + 14.0,
                trim_num(b)
            );
        }
    }
    for tick in 0..=4 {
        let f = f64::from(tick) / 4.0;
        let _ = writeln!(
            o,
            "<text x=\"{}\" y=\"{}\" text-anchor=\"end\">{f:.2}</text>",
            panels[0].0 - 6.0,
            sy_frac(f) + 4.0
        );
        let n = nmin + (nmax - nmin) * f;
        let _ = writeln!(
            o,
            "<text x=\"{}\" y=\"{}\" text-anchor=\"end\">{}</text>",
            panels[1].0 - 6.0,
            sy_n(n) + 4.0,
            trim_num(n)
        );
    }
    let _ = writeln!(o, "<text x=\"20\" y=\"185\" transform=\"rotate(-90 20 185)\" text-anchor=\"middle\">covering fraction</text>");
    let _ = writeln!(o, "<text x=\"460\" y=\"185\" transform=\"rotate(-90 460 185)\" text-anchor=\"middle\">log N (cm^-2)</text>");
    // covering fraction: marker and Wilson bar per bin centre, one polyline per (validity, ion)
    let (v, i, lo, hi, f, cl, ch) = (
        cover.col("validity"),
        cover.col("ion"),
        cover.col("b_lo"),
        cover.col("b_hi"),
        cover.col("covering_fraction"),
        cover.col("ci68_lo"),
        cover.col("ci68_hi"),
    );
    for ion in &ions {
        for validity in ["real_cells", "stand_in"] {
            let mut path = String::new();
            for r in cover
                .rows
                .iter()
                .filter(|r| r[i] == Cell::s(ion.clone()) && r[v] == Cell::s(validity))
            {
                if let (Cell::F(a), Cell::F(b), Cell::F(fv), Cell::F(l), Cell::F(u)) =
                    (&r[lo], &r[hi], &r[f], &r[cl], &r[ch])
                {
                    let x = sx(0, 0.5 * (a + b));
                    let dash = if validity == "stand_in" {
                        " stroke-dasharray=\"4 3\""
                    } else {
                        ""
                    };
                    let _ = writeln!(
                        o,
                        "<line x1=\"{x}\" y1=\"{}\" x2=\"{x}\" y2=\"{}\" stroke=\"{}\"{dash}/>",
                        sy_frac(*l),
                        sy_frac(*u),
                        color(ion)
                    );
                    let _ = write!(path, "{x},{} ", sy_frac(*fv));
                }
            }
            if !path.is_empty() {
                let dash = if validity == "stand_in" {
                    " stroke-dasharray=\"4 3\""
                } else {
                    ""
                };
                let _ = writeln!(
                    o,
                    "<polyline points=\"{}\" fill=\"none\" stroke=\"{}\"{dash}/>",
                    path.trim_end(),
                    color(ion)
                );
            }
        }
    }
    for p in points
        .iter()
        .filter(|p| p.log_n.is_finite() && p.log_n > 0.0)
    {
        let (x, y) = (sx(1, p.b_value), sy_n(p.log_n.clamp(nmin, nmax)));
        let c = color(&p.ion);
        let (fill, extra) = if p.detected { (c, "") } else { ("none", "") };
        if p.stand_in {
            let _ = writeln!(o, "<rect x=\"{}\" y=\"{}\" width=\"6\" height=\"6\" fill=\"{fill}\" stroke=\"{c}\"{extra}/>", x - 3.0, y - 3.0);
        } else {
            let _ = writeln!(
                o,
                "<circle cx=\"{x}\" cy=\"{y}\" r=\"3\" fill=\"{fill}\" stroke=\"{c}\"{extra}/>"
            );
        }
    }
    for (k, ion) in ions.iter().enumerate() {
        let y = 372.0;
        let x = 70.0 + 90.0 * k as f64;
        let _ = writeln!(
            o,
            "<rect x=\"{x}\" y=\"{}\" width=\"10\" height=\"10\" fill=\"{}\"/><text x=\"{}\" y=\"{}\">{}</text>",
            y + 8.0,
            color(ion),
            x + 14.0,
            y + 17.0,
            xml(ion)
        );
    }
    o.push_str("</svg>\n");
    o
}

fn trim_num(v: f64) -> String {
    let s = format!("{v:.2}");
    s.trim_end_matches('0').trim_end_matches('.').to_string()
}

fn xml(s: &str) -> String {
    s.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Table {
        let mut t = Table::new(&[
            ("name", Ty::Str),
            ("x", Ty::F64),
            ("n", Ty::I64),
            ("ok", Ty::Bool),
        ]);
        t.push(vec![
            Cell::s("a,b"),
            Cell::f(1.5),
            Cell::I(2),
            Cell::B(true),
        ]);
        t.push(vec![
            Cell::s("q\"r"),
            Cell::f(f64::NAN),
            Cell::Null,
            Cell::B(false),
        ]);
        t
    }

    #[test]
    fn csv_quotes_and_nulls_non_finite() {
        assert_eq!(
            sample().to_csv(),
            "name,x,n,ok\n\"a,b\",1.5,2,true\n\"q\"\"r\",,,false\n"
        );
    }

    #[test]
    fn parquet_round_trips_values_and_nulls() {
        use parquet::file::reader::{FileReader, SerializedFileReader};
        let dir = std::env::temp_dir().join(format!("cgs-pq-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("t.parquet");
        sample().write_parquet(&path).unwrap();
        let reader = SerializedFileReader::new(std::fs::File::open(&path).unwrap()).unwrap();
        assert_eq!(reader.metadata().file_metadata().num_rows(), 2);
        let rows: Vec<String> = reader
            .get_row_iter(None)
            .unwrap()
            .map(|r| r.unwrap().to_string())
            .collect();
        assert!(
            rows[0].contains("name: \"a,b\"")
                && rows[0].contains("x: 1.5")
                && rows[0].contains("n: 2"),
            "{rows:?}"
        );
        assert!(
            rows[1].contains("x: null") && rows[1].contains("n: null"),
            "{rows:?}"
        );
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn npz_is_a_zip_of_aligned_float64_npy_vectors() {
        let dir = std::env::temp_dir().join(format!("cgs-npz-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let path = dir.join("s.npz");
        write_npz(
            &path,
            &[("OVI_velocity_kms".to_string(), vec![-1.0, 0.0, 2.5])],
        )
        .unwrap();
        let mut zr = zip::ZipArchive::new(std::fs::File::open(&path).unwrap()).unwrap();
        let mut f = zr.by_name("OVI_velocity_kms.npy").unwrap();
        let mut bytes = Vec::new();
        std::io::Read::read_to_end(&mut f, &mut bytes).unwrap();
        assert_eq!(&bytes[..6], b"\x93NUMPY");
        let hlen = u16::from_le_bytes([bytes[8], bytes[9]]) as usize;
        assert_eq!((10 + hlen) % 64, 0);
        let header = std::str::from_utf8(&bytes[10..10 + hlen]).unwrap();
        assert!(
            header.contains("'<f8'") && header.contains("(3,)"),
            "{header}"
        );
        let data: Vec<f64> = bytes[10 + hlen..]
            .chunks(8)
            .map(|c| f64::from_le_bytes(c.try_into().unwrap()))
            .collect();
        assert_eq!(data, vec![-1.0, 0.0, 2.5]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn covering_counts_wilson_and_never_pools_validity_classes() {
        let pts = |validity: &'static str, bs: &[(f64, bool)]| -> Vec<CoverPoint> {
            bs.iter()
                .map(|(b, d)| CoverPoint {
                    validity,
                    ion: "OVI".into(),
                    b_value: *b,
                    detected: *d,
                })
                .collect()
        };
        let mut p = pts(
            "real_cells",
            &[(10.0, true), (20.0, true), (30.0, false), (100.0, false)],
        );
        p.extend(pts("stand_in", &[(10.0, false)]));
        let edges = covering_edges(&None, 2, &[10.0, 100.0]);
        assert_eq!(edges, vec![10.0, 55.0, 100.0]);
        let t = covering_table(&p, &edges, "kpc");
        // rows: real_cells bin0, real_cells bin1, stand_in bin0, stand_in bin1
        assert_eq!(t.rows.len(), 4);
        let (n, k) = (t.col("n_rays"), t.col("n_detected"));
        assert_eq!(
            (t.rows[0][n].clone(), t.rows[0][k].clone()),
            (Cell::I(3), Cell::I(2))
        );
        assert_eq!(
            (t.rows[1][n].clone(), t.rows[1][k].clone()),
            (Cell::I(1), Cell::I(0)),
            "upper edge belongs to last bin"
        );
        assert_eq!(
            (t.rows[2][n].clone(), t.rows[2][k].clone()),
            (Cell::I(1), Cell::I(0))
        );
        let (lo, hi) = cgs_core::wilson_ci68(2, 3);
        assert_eq!(t.rows[0][t.col("ci68_lo")], Cell::f(lo));
        assert_eq!(t.rows[0][t.col("ci68_hi")], Cell::f(hi));
        let tex = covering_latex(&t, "demo_run", "log N >= 13.5");
        assert!(
            tex.contains("\\begin{deluxetable}{llccccc}") && tex.contains("stand\\_in"),
            "{tex}"
        );
        let only_real = covering_table(&p[..4], &edges, "kpc");
        assert!(covering_latex(&only_real, "x", "c").contains("{lccccc}"));
    }

    #[test]
    fn quicklook_marks_stand_in_runs() {
        let cover = covering_table(
            &[CoverPoint {
                validity: "stand_in",
                ion: "HI".into(),
                b_value: 1.0,
                detected: true,
            }],
            &[0.0, 2.0],
            "kpc",
        );
        let pts = vec![LogNPoint {
            ion: "HI".into(),
            b_value: 1.0,
            log_n: 14.0,
            detected: true,
            stand_in: true,
        }];
        let svg = quicklook_svg(&cover, &pts, "kpc", "t");
        assert!(svg.starts_with("<svg") && svg.contains("STAND-IN RAYS INCLUDED"));
        let real = quicklook_svg(
            &cover,
            &[LogNPoint {
                stand_in: false,
                ..pts.into_iter().next().unwrap()
            }],
            "kpc",
            "t",
        );
        assert!(!real.contains("STAND-IN"));
    }
}
