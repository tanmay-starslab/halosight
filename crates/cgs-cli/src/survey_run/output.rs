//! Output writers for `cgs survey run`: one in-memory table that is written both as RFC-4180 CSV and as
//! Parquet (so the two never disagree), NPZ spectra, and a LaTeX table.
//!
//! Parquet is written by a small purpose-built writer (PLAIN encoding, uncompressed, one row group,
//! `INT64` / `DOUBLE` / UTF-8 `BYTE_ARRAY` columns, optional columns via RLE definition levels).
//! The `parquet` crate is not used: it pulls `tiny-keccak` (CC0-1.0) through `ahash`, which `deny.toml`
//! does not allow.

use std::io::Write;
use std::path::Path;

#[derive(Debug, Clone)]
pub enum Col {
    Str(Vec<String>),
    /// NaN is written as null (empty CSV cell, Parquet null).
    F64(Vec<f64>),
    I64(Vec<i64>),
}

impl Col {
    pub fn len(&self) -> usize {
        match self {
            Col::Str(v) => v.len(),
            Col::F64(v) => v.len(),
            Col::I64(v) => v.len(),
        }
    }
}

#[derive(Debug, Clone, Default)]
pub struct Table {
    pub names: Vec<String>,
    pub cols: Vec<Col>,
}

impl Table {
    pub fn push(&mut self, name: &str, col: Col) {
        if let Some(first) = self.cols.first() {
            assert_eq!(first.len(), col.len(), "column '{name}' length differs");
        }
        self.names.push(name.to_string());
        self.cols.push(col);
    }

    pub fn rows(&self) -> usize {
        self.cols.first().map_or(0, Col::len)
    }

    pub fn to_csv(&self) -> String {
        let mut s = self
            .names
            .iter()
            .map(|n| csv_cell(n))
            .collect::<Vec<_>>()
            .join(",");
        s.push('\n');
        for r in 0..self.rows() {
            let line: Vec<String> = self
                .cols
                .iter()
                .map(|c| match c {
                    Col::Str(v) => csv_cell(&v[r]),
                    Col::F64(v) => {
                        if v[r].is_finite() {
                            format!("{}", v[r])
                        } else {
                            String::new()
                        }
                    }
                    Col::I64(v) => v[r].to_string(),
                })
                .collect();
            s.push_str(&line.join(","));
            s.push('\n');
        }
        s
    }

    pub fn write_csv(&self, path: &Path) -> std::io::Result<()> {
        write_atomic(path, self.to_csv().as_bytes())
    }

    pub fn write_parquet(&self, path: &Path) -> std::io::Result<()> {
        write_atomic(path, &parquet_bytes(self))
    }
}

pub fn csv_cell(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Write through a temp file and rename, so an interrupted run never leaves a half-written file.
pub fn write_atomic(path: &Path, bytes: &[u8]) -> std::io::Result<()> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    {
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(bytes)?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, path)
}

// ---------------------------------------------------------------- Parquet

fn varint(buf: &mut Vec<u8>, mut v: u64) {
    while v >= 0x80 {
        buf.push((v as u8 & 0x7f) | 0x80);
        v >>= 7;
    }
    buf.push(v as u8);
}

fn zigzag(v: i64) -> u64 {
    ((v << 1) ^ (v >> 63)) as u64
}

/// Thrift compact protocol struct writer (just what the Parquet metadata needs).
struct Th {
    buf: Vec<u8>,
    last: Vec<i16>,
}

const T_I32: u8 = 5;
const T_I64: u8 = 6;
const T_BIN: u8 = 8;
const T_LIST: u8 = 9;
const T_STRUCT: u8 = 12;

impl Th {
    fn new() -> Self {
        Th {
            buf: Vec::new(),
            last: vec![0],
        }
    }
    fn field(&mut self, id: i16, ty: u8) {
        let last = *self.last.last().unwrap();
        let delta = id - last;
        if (1..=15).contains(&delta) {
            self.buf.push(((delta as u8) << 4) | ty);
        } else {
            self.buf.push(ty);
            varint(&mut self.buf, zigzag(id as i64));
        }
        *self.last.last_mut().unwrap() = id;
    }
    fn i32(&mut self, id: i16, v: i32) {
        self.field(id, T_I32);
        varint(&mut self.buf, zigzag(v as i64));
    }
    fn i64(&mut self, id: i16, v: i64) {
        self.field(id, T_I64);
        varint(&mut self.buf, zigzag(v));
    }
    fn bin(&mut self, id: i16, b: &[u8]) {
        self.field(id, T_BIN);
        varint(&mut self.buf, b.len() as u64);
        self.buf.extend_from_slice(b);
    }
    fn begin(&mut self, id: i16) {
        self.field(id, T_STRUCT);
        self.last.push(0);
    }
    fn begin_in_list(&mut self) {
        self.last.push(0);
    }
    fn end(&mut self) {
        self.buf.push(0);
        self.last.pop();
    }
    fn list(&mut self, id: i16, elem: u8, n: usize) {
        self.field(id, T_LIST);
        if n < 15 {
            self.buf.push(((n as u8) << 4) | elem);
        } else {
            self.buf.push(0xF0 | elem);
            varint(&mut self.buf, n as u64);
        }
    }
    fn list_i32(&mut self, id: i16, vals: &[i32]) {
        self.list(id, T_I32, vals.len());
        for v in vals {
            varint(&mut self.buf, zigzag(*v as i64));
        }
    }
    fn list_bin(&mut self, id: i16, vals: &[&str]) {
        self.list(id, T_BIN, vals.len());
        for v in vals {
            varint(&mut self.buf, v.len() as u64);
            self.buf.extend_from_slice(v.as_bytes());
        }
    }
}

/// Definition levels (bit width 1) as one RLE-run sequence, preceded by its 4-byte length.
fn def_levels(valid: &[bool]) -> Vec<u8> {
    let mut runs = Vec::new();
    let mut i = 0;
    while i < valid.len() {
        let v = valid[i];
        let mut j = i;
        while j < valid.len() && valid[j] == v {
            j += 1;
        }
        varint(&mut runs, ((j - i) as u64) << 1);
        runs.push(v as u8);
        i = j;
    }
    let mut out = (runs.len() as u32).to_le_bytes().to_vec();
    out.extend(runs);
    out
}

pub fn parquet_bytes(t: &Table) -> Vec<u8> {
    let n = t.rows();
    let mut out = b"PAR1".to_vec();
    struct Chunk {
        ty: i32,
        offset: i64,
        size: i64,
        name: String,
    }
    let mut chunks = Vec::new();
    if n > 0 {
        for (name, col) in t.names.iter().zip(&t.cols) {
            let (ty, _optional, mut body) = match col {
                Col::Str(v) => {
                    let mut b = Vec::new();
                    for s in v {
                        b.extend((s.len() as u32).to_le_bytes());
                        b.extend(s.as_bytes());
                    }
                    (6, false, b)
                }
                Col::I64(v) => (2, false, v.iter().flat_map(|x| x.to_le_bytes()).collect()),
                Col::F64(v) => {
                    let valid: Vec<bool> = v.iter().map(|x| x.is_finite()).collect();
                    let optional = valid.iter().any(|x| !x);
                    let vals: Vec<u8> = v
                        .iter()
                        .filter(|x| x.is_finite())
                        .flat_map(|x| x.to_le_bytes())
                        .collect();
                    let mut b = if optional {
                        def_levels(&valid)
                    } else {
                        Vec::new()
                    };
                    b.extend(vals);
                    (5, optional, b)
                }
            };
            let mut hdr = Th::new();
            hdr.i32(1, 0); // DATA_PAGE
            hdr.i32(2, body.len() as i32);
            hdr.i32(3, body.len() as i32);
            hdr.begin(5);
            hdr.i32(1, n as i32);
            hdr.i32(2, 0); // PLAIN
            hdr.i32(3, 3); // definition levels: RLE
            hdr.i32(4, 3); // repetition levels: RLE
            hdr.end();
            hdr.buf.push(0); // end PageHeader
            let offset = out.len() as i64;
            out.extend(&hdr.buf);
            out.append(&mut body);
            chunks.push(Chunk {
                ty,
                offset,
                size: out.len() as i64 - offset,
                name: name.clone(),
            });
        }
    }

    let mut m = Th::new();
    m.i32(1, 1);
    m.list(2, T_STRUCT, t.cols.len() + 1);
    m.begin_in_list();
    m.bin(4, b"schema");
    m.i32(5, t.cols.len() as i32);
    m.end();
    for (name, col) in t.names.iter().zip(&t.cols) {
        m.begin_in_list();
        let (ty, optional) = match col {
            Col::Str(_) => (6, false),
            Col::I64(_) => (2, false),
            Col::F64(v) => (5, v.iter().any(|x| !x.is_finite())),
        };
        m.i32(1, ty);
        m.i32(3, optional as i32);
        m.bin(4, name.as_bytes());
        if matches!(col, Col::Str(_)) {
            m.i32(6, 0); // UTF8
        }
        m.end();
    }
    m.i64(3, n as i64);
    if n > 0 {
        m.list(4, T_STRUCT, 1);
        m.begin_in_list();
        m.list(1, T_STRUCT, chunks.len());
        for c in &chunks {
            m.begin_in_list();
            m.i64(2, c.offset);
            m.begin(3);
            m.i32(1, c.ty);
            m.list_i32(2, &[0, 3]);
            m.list_bin(3, &[c.name.as_str()]);
            m.i32(4, 0); // UNCOMPRESSED
            m.i64(5, n as i64);
            m.i64(6, c.size);
            m.i64(7, c.size);
            m.i64(9, c.offset);
            m.end();
            m.end();
        }
        m.i64(2, chunks.iter().map(|c| c.size).sum());
        m.i64(3, n as i64);
        m.end();
    } else {
        m.list(4, T_STRUCT, 0);
    }
    m.bin(6, b"cgs survey run");
    m.buf.push(0);
    let len = m.buf.len() as u32;
    out.extend(m.buf);
    out.extend(len.to_le_bytes());
    out.extend(b"PAR1");
    out
}

// ---------------------------------------------------------------- NPZ

pub enum NpyArray {
    /// Row-major float64 with the given shape.
    F64(Vec<usize>, Vec<f64>),
    /// Fixed-width byte strings (`|S<w>`), one per row.
    Bytes(Vec<String>),
}

fn npy_bytes(a: &NpyArray) -> Vec<u8> {
    let (descr, shape, data): (String, Vec<usize>, Vec<u8>) = match a {
        NpyArray::F64(shape, v) => (
            "<f8".into(),
            shape.clone(),
            v.iter().flat_map(|x| x.to_le_bytes()).collect(),
        ),
        NpyArray::Bytes(v) => {
            let w = v.iter().map(String::len).max().unwrap_or(1).max(1);
            let mut d = Vec::with_capacity(w * v.len());
            for s in v {
                d.extend(s.as_bytes());
                d.extend(std::iter::repeat_n(0u8, w - s.len()));
            }
            (format!("|S{w}"), vec![v.len()], d)
        }
    };
    let shape_s = match shape.len() {
        1 => format!("({},)", shape[0]),
        _ => format!(
            "({})",
            shape
                .iter()
                .map(usize::to_string)
                .collect::<Vec<_>>()
                .join(", ")
        ),
    };
    let mut header =
        format!("{{'descr': '{descr}', 'fortran_order': False, 'shape': {shape_s}, }}");
    // Magic (6) + version (2) + header length (2) + header must be a multiple of 64, ending in '\n'.
    let pad = (64 - (10 + header.len() + 1) % 64) % 64;
    header.push_str(&" ".repeat(pad));
    header.push('\n');
    let mut out = b"\x93NUMPY\x01\x00".to_vec();
    out.extend((header.len() as u16).to_le_bytes());
    out.extend(header.as_bytes());
    out.extend(data);
    out
}

pub fn write_npz(path: &Path, arrays: &[(String, NpyArray)]) -> Result<(), String> {
    let mut tmp = path.as_os_str().to_owned();
    tmp.push(".tmp");
    let tmp = std::path::PathBuf::from(tmp);
    {
        let f = std::fs::File::create(&tmp).map_err(|e| e.to_string())?;
        let mut zw = zip::ZipWriter::new(f);
        let opts = zip::write::SimpleFileOptions::default()
            .compression_method(zip::CompressionMethod::Deflated)
            .last_modified_time(zip::DateTime::default());
        for (name, a) in arrays {
            zw.start_file(format!("{name}.npy"), opts)
                .map_err(|e| e.to_string())?;
            zw.write_all(&npy_bytes(a)).map_err(|e| e.to_string())?;
        }
        zw.finish().map_err(|e| e.to_string())?;
    }
    std::fs::rename(&tmp, path).map_err(|e| e.to_string())
}

// ---------------------------------------------------------------- tests

#[cfg(test)]
mod tests {
    use super::*;

    fn sample() -> Table {
        let mut t = Table::default();
        t.push(
            "name",
            Col::Str(vec!["a,b".into(), "c\"d".into(), "plain".into()]),
        );
        t.push("x", Col::F64(vec![1.5, f64::NAN, -2.0]));
        t.push("n", Col::I64(vec![1, 2, 3]));
        t
    }

    #[test]
    fn csv_quotes_and_nulls() {
        let c = sample().to_csv();
        assert_eq!(c, "name,x,n\n\"a,b\",1.5,1\n\"c\"\"d\",,2\nplain,-2,3\n");
    }

    #[test]
    fn parquet_has_magic_footer_and_row_count() {
        let b = parquet_bytes(&sample());
        assert_eq!(&b[..4], b"PAR1");
        assert_eq!(&b[b.len() - 4..], b"PAR1");
        let flen = u32::from_le_bytes(b[b.len() - 8..b.len() - 4].try_into().unwrap()) as usize;
        assert!(flen > 0 && flen < b.len());
        // The footer starts with FileMetaData.version (thrift field 1, i32, value 1): this fails if the length is off.
        assert_eq!(&b[b.len() - 8 - flen..][..2], &[0x15, 0x02]);
        // The footer is not compressed: column names must be readable in it.
        let footer = &b[b.len() - 8 - flen..b.len() - 8];
        assert!(footer.windows(4).any(|w| w == b"name") && footer.windows(1).any(|w| w == b"x"));
        // Empty tables still produce a well-formed file.
        let mut e = Table::default();
        e.push("a", Col::I64(vec![]));
        let eb = parquet_bytes(&e);
        assert_eq!(&eb[..4], b"PAR1");
    }

    #[test]
    fn npy_header_is_aligned_and_data_follows() {
        let b = npy_bytes(&NpyArray::F64(
            vec![2, 3],
            vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0],
        ));
        assert_eq!(&b[..6], b"\x93NUMPY");
        let hl = u16::from_le_bytes([b[8], b[9]]) as usize;
        assert_eq!((10 + hl) % 64, 0);
        assert_eq!(b.len(), 10 + hl + 48);
        assert_eq!(b[10 + hl - 1], b'\n');
        let s = npy_bytes(&NpyArray::Bytes(vec!["ab".into(), "c".into()]));
        assert!(String::from_utf8_lossy(&s).contains("|S2"));
    }
}
