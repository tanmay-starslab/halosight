//! Pure-Rust Standards-Compliant FITS 4.0 (NASA/GSFC) 2D Image & 3D Datacube WCS Exporter.
//!
//! Zero external FITS C dependencies (no `cfitsio`). Produces strict FITS 4.0 Primary HDUs and
//! optional `IMAGE` extensions compatible with **SAOImageDS9**, **CARTA**, and **Astropy**
//! (`astropy.io.fits` / `astropy.wcs.WCS`):
//!
//! - Exact 80-byte printable ASCII header cards (`KEYWORD = VALUE / COMMENT`), with proper
//!   single-quote escaping (`''`), 8-character minimum padded strings, right-aligned logical
//!   (`T`/`F`), integer, and IEEE floating-point fixed-format values, multi-card `COMMENT` and
//!   `HISTORY` provenance wrapping, terminated by `END` and space-padded (`0x20`) to an exact
//!   multiple of **2880 bytes**.
//! - Exact big-endian IEEE-754 single-precision (`BITPIX = -32`) pixel/voxel payload in FITS
//!   Fortran order (`x` fastest: `idx = x + nx * (y + ny * z)`), null-padded (`0x00`) to an exact
//!   multiple of **2880 bytes**.
//! - Pure-Rust round-trip validator (`inspect_fits_header` and `read_fits_f32_pixels`) verifying
//!   block alignment, header syntax, WCS cards, and payload integrity.

use crate::emissivity::surface_brightness_cgs;
use crate::ionization::{ion_number_density, IonId};
use crate::snapshot::{GasSnapshot, SimFormat};
use crate::volume::{evaluate_cell_linear_snapshot, VolumeField};
use crate::xray::{
    cell_volume_kpc3, xray_cooling_hard_cgs, xray_cooling_soft_cgs, ARCMIN2_PER_SR, KPC_TO_CM,
    XRAY_T_MIN_K,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};

/// Standard FITS 4.0 logical block size in bytes.
pub const FITS_BLOCK_BYTES: usize = 2880;
/// Standard FITS 4.0 header card length in bytes.
pub const FITS_CARD_BYTES: usize = 80;
/// Number of 80-byte cards per 2880-byte header block.
pub const FITS_CARDS_PER_BLOCK: usize = FITS_BLOCK_BYTES / FITS_CARD_BYTES;
/// Default originator string for `ORIGIN` header card.
pub const FITS_DEFAULT_ORIGIN: &str = "HaloSight";

/// Physical WCS & astrophysical provenance metadata for FITS 4.0 2D images and 3D cubes.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FitsWcsMetadata {
    /// Target object / halo / cluster identifier (`OBJECT` card).
    pub object: String,
    /// Originating software (`ORIGIN` card, defaults to `"HaloSight"`).
    pub origin: String,
    /// Physical pixel / voxel brightness or quantity unit (`BUNIT` card).
    pub bunit: String,
    /// Axis coordinate types (`CTYPE1`, `CTYPE2`, `CTYPE3`), e.g. `["X-KPC", "Y-KPC", "Z-KPC"]`
    /// or `["RA---TAN", "DEC--TAN", "VRAD"]`.
    pub ctype: [String; 3],
    /// Reference pixel coordinates (1-indexed FITS convention: `CRPIX1`, `CRPIX2`, `CRPIX3`).
    pub crpix: [f64; 3],
    /// World coordinate values at reference pixel (`CRVAL1`, `CRVAL2`, `CRVAL3`).
    pub crval: [f64; 3],
    /// World coordinate pixel increments (`CDELT1`, `CDELT2`, `CDELT3`).
    pub cdelt: [f64; 3],
    /// Optional 2D linear transformation matrix `[CD1_1, CD1_2, CD2_1, CD2_2]` in `CUNIT` per pixel.
    /// When `Some` (finite and non-singular), emits `CD1_1`..`CD2_2` instead of `CDELT1`/`CDELT2`
    /// per FITS WCS Paper I (Greisen & Calabretta 2002, A&A 395, 1061, §2.1.2).
    #[serde(default)]
    pub cd: Option<[f64; 4]>,
    /// Physical coordinate units (`CUNIT1`, `CUNIT2`, `CUNIT3`), e.g. `["kpc", "kpc", "kpc"]`
    /// or `["deg", "deg", "km/s"]`.
    pub cunit: [String; 3],
    /// Cosmological redshift (`REDSHIFT` card).
    pub redshift: Option<f64>,
    /// Simulation code / dataset identifier (`SIMCODE` card, e.g. `"AREPO/IllustrisTNG"`).
    pub simcode: Option<String>,
    /// Physical field or layer identifier (`LAYER` card, e.g. `"nH"`, `"OVI"`, `"Xray"`).
    pub layer: Option<String>,
    /// Optional explicit `DATAMIN` override (auto-computed NaN-safely from finite data if `None`).
    pub datamin: Option<f64>,
    /// Optional explicit `DATAMAX` override (auto-computed NaN-safely from finite data if `None`).
    pub datamax: Option<f64>,
    /// Optional free-form `COMMENT` cards (automatically wrapped across 72-char cards).
    pub comments: Vec<String>,
    /// Optional provenance `HISTORY` cards (automatically wrapped across 72-char cards).
    pub history: Vec<String>,
}

impl Default for FitsWcsMetadata {
    fn default() -> Self {
        Self {
            object: "CGS-Snapshot".to_string(),
            origin: FITS_DEFAULT_ORIGIN.to_string(),
            bunit: String::new(),
            ctype: [
                "X-KPC".to_string(),
                "Y-KPC".to_string(),
                "Z-KPC".to_string(),
            ],
            crpix: [1.0, 1.0, 1.0],
            crval: [0.0, 0.0, 0.0],
            cdelt: [1.0, 1.0, 1.0],
            cd: None,
            cunit: ["kpc".to_string(), "kpc".to_string(), "kpc".to_string()],
            redshift: Some(0.0),
            simcode: Some("CGS".to_string()),
            layer: Some("nH".to_string()),
            datamin: None,
            datamax: None,
            comments: Vec::new(),
            history: Vec::new(),
        }
    }
}

impl FitsWcsMetadata {
    /// Construct centered physical Cartesian kpc WCS metadata for a 2D projected map.
    #[allow(clippy::too_many_arguments)]
    pub fn physical_kpc_2d(
        object: impl Into<String>,
        layer: impl Into<String>,
        bunit: impl Into<String>,
        simcode: impl Into<String>,
        nx: usize,
        ny: usize,
        half_extent_x_kpc: f64,
        half_extent_y_kpc: f64,
        center_xy_kpc: [f64; 2],
        axis_labels: [&str; 2],
        redshift: f64,
    ) -> Self {
        let safe_hx = if half_extent_x_kpc.is_finite() && half_extent_x_kpc > 0.0 {
            half_extent_x_kpc.max(1e-6)
        } else {
            1.0
        };
        let safe_hy = if half_extent_y_kpc.is_finite() && half_extent_y_kpc > 0.0 {
            half_extent_y_kpc.max(1e-6)
        } else {
            1.0
        };
        let dx = if nx > 0 { (2.0 * safe_hx) / (nx as f64) } else { 1.0 };
        let dy = if ny > 0 { (2.0 * safe_hy) / (ny as f64) } else { 1.0 };
        let cx = if center_xy_kpc[0].is_finite() { center_xy_kpc[0] } else { 0.0 };
        let cy = if center_xy_kpc[1].is_finite() { center_xy_kpc[1] } else { 0.0 };
        Self {
            object: object.into(),
            origin: FITS_DEFAULT_ORIGIN.to_string(),
            bunit: bunit.into(),
            ctype: [
                axis_labels[0].to_string(),
                axis_labels[1].to_string(),
                "Z-KPC".to_string(),
            ],
            crpix: [(nx as f64 + 1.0) * 0.5, (ny as f64 + 1.0) * 0.5, 1.0],
            crval: [cx, cy, 0.0],
            cdelt: [dx, dy, 1.0],
            cd: None,
            cunit: ["kpc".to_string(), "kpc".to_string(), "kpc".to_string()],
            redshift: Some(if redshift.is_finite() { redshift } else { 0.0 }),
            simcode: Some(simcode.into()),
            layer: Some(layer.into()),
            datamin: None,
            datamax: None,
            comments: Vec::new(),
            history: Vec::new(),
        }
    }

    /// Construct centered physical Cartesian kpc WCS metadata for a 3D datacube.
    #[allow(clippy::too_many_arguments)]
    pub fn physical_kpc_3d(
        object: impl Into<String>,
        layer: impl Into<String>,
        bunit: impl Into<String>,
        simcode: impl Into<String>,
        nx: usize,
        ny: usize,
        nz: usize,
        half_extent_kpc: f64,
        center_kpc: [f64; 3],
        redshift: f64,
    ) -> Self {
        let safe_h = if half_extent_kpc.is_finite() && half_extent_kpc > 0.0 {
            half_extent_kpc.max(1e-6)
        } else {
            1.0
        };
        let span = 2.0 * safe_h;
        let dx = if nx > 0 { span / (nx as f64) } else { 1.0 };
        let dy = if ny > 0 { span / (ny as f64) } else { 1.0 };
        let dz = if nz > 0 { span / (nz as f64) } else { 1.0 };
        let safe_center = [
            if center_kpc[0].is_finite() { center_kpc[0] } else { 0.0 },
            if center_kpc[1].is_finite() { center_kpc[1] } else { 0.0 },
            if center_kpc[2].is_finite() { center_kpc[2] } else { 0.0 },
        ];
        Self {
            object: object.into(),
            origin: FITS_DEFAULT_ORIGIN.to_string(),
            bunit: bunit.into(),
            ctype: [
                "X-KPC".to_string(),
                "Y-KPC".to_string(),
                "Z-KPC".to_string(),
            ],
            crpix: [
                (nx as f64 + 1.0) * 0.5,
                (ny as f64 + 1.0) * 0.5,
                (nz as f64 + 1.0) * 0.5,
            ],
            crval: safe_center,
            cdelt: [dx, dy, dz],
            cd: None,
            cunit: ["kpc".to_string(), "kpc".to_string(), "kpc".to_string()],
            redshift: Some(if redshift.is_finite() { redshift } else { 0.0 }),
            simcode: Some(simcode.into()),
            layer: Some(layer.into()),
            datamin: None,
            datamax: None,
            comments: Vec::new(),
            history: Vec::new(),
        }
    }

    /// Construct celestial gnomonic tangent-plane (`RA---TAN` / `DEC--TAN`) WCS metadata.
    #[allow(clippy::too_many_arguments)]
    pub fn sky_tan_2d(
        object: impl Into<String>,
        layer: impl Into<String>,
        bunit: impl Into<String>,
        nx: usize,
        ny: usize,
        ra_deg: f64,
        dec_deg: f64,
        pixel_scale_deg: f64,
        redshift: f64,
    ) -> Self {
        let scale = if pixel_scale_deg.is_finite() && pixel_scale_deg > 0.0 {
            pixel_scale_deg
        } else {
            1.0 / 3600.0
        };
        Self {
            object: object.into(),
            origin: FITS_DEFAULT_ORIGIN.to_string(),
            bunit: bunit.into(),
            ctype: [
                "RA---TAN".to_string(),
                "DEC--TAN".to_string(),
                "VELO".to_string(),
            ],
            crpix: [(nx as f64 + 1.0) * 0.5, (ny as f64 + 1.0) * 0.5, 1.0],
            crval: [
                if ra_deg.is_finite() { ra_deg } else { 0.0 },
                if dec_deg.is_finite() { dec_deg } else { 0.0 },
                0.0,
            ],
            cdelt: [-scale, scale, 1.0],
            cd: None,
            cunit: ["deg".to_string(), "deg".to_string(), "km/s".to_string()],
            redshift: Some(if redshift.is_finite() { redshift } else { 0.0 }),
            simcode: Some("CGS".to_string()),
            layer: Some(layer.into()),
            datamin: None,
            datamax: None,
            comments: Vec::new(),
            history: Vec::new(),
        }
    }

    /// Set the sign of `CDELT1` from whether camera `+right` points toward celestial East
    /// (`east_is_right = (right × up) · los > 0` for an observer at `-los`, `+los` receding).
    ///
    /// When `east_is_right` is `true`, `CDELT1 > 0` so RA grows with pixel `x` (matching
    /// `ppv_cube_fits`); when `false`, `CDELT1 < 0` (East-left).
    pub fn with_east_is_right(mut self, east_is_right: bool) -> Self {
        let mag = self.cdelt[0].abs();
        self.cdelt[0] = if east_is_right { mag } else { -mag };
        self
    }
}

/// Summary produced by [`inspect_fits_header`] when validating a FITS 4.0 byte stream.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FitsHeaderSummary {
    pub simple: bool,
    pub bitpix: i32,
    pub naxis: usize,
    pub axes: Vec<usize>,
    pub extend: bool,
    pub header_blocks: usize,
    pub data_blocks: usize,
    pub total_blocks: usize,
    pub header_cards: usize,
    pub data_offset_bytes: usize,
    pub expected_pixel_count: usize,
    pub object: String,
    pub origin: String,
    pub bunit: String,
    pub simcode: String,
    pub layer: String,
    pub redshift: Option<f64>,
    pub datamin: Option<f64>,
    pub datamax: Option<f64>,
    pub ctype: Vec<String>,
    pub cunit: Vec<String>,
    pub crpix: Vec<f64>,
    pub crval: Vec<f64>,
    pub cdelt: Vec<f64>,
    #[serde(default)]
    pub cd: Option<[f64; 4]>,
    pub comments: Vec<String>,
    pub history: Vec<String>,
}

/// Sanitize a string to strict printable 7-bit ASCII (`0x20..=0x7E`) for FITS 4.0 compliance.
fn sanitize_fits_ascii(raw: &str, max_len: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_len));
    for ch in raw.chars() {
        if out.len() >= max_len {
            break;
        }
        let code = ch as u32;
        if (0x20..=0x7E).contains(&code) {
            out.push(ch);
        } else if ch == '\t' || ch == '\n' || ch == '\r' {
            out.push(' ');
        }
    }
    out.trim().to_string()
}

/// Pad or truncate a raw card string to exactly 80 printable ASCII bytes.
fn finalize_card(card_str: &str) -> [u8; FITS_CARD_BYTES] {
    let mut buf = [b' '; FITS_CARD_BYTES];
    for (i, b) in card_str.bytes().take(FITS_CARD_BYTES).enumerate() {
        buf[i] = if (0x20..=0x7E).contains(&b) { b } else { b' ' };
    }
    buf
}

/// Format an uppercase 8-byte FITS keyword field (bytes 0..8) on the stack with zero heap allocation.
#[inline]
fn format_keyword_bytes(keyword: &str) -> [u8; 8] {
    let mut buf = [b' '; 8];
    let mut len = 0usize;
    for b in keyword.bytes() {
        if b.is_ascii_alphanumeric() || b == b'-' || b == b'_' {
            buf[len] = b.to_ascii_uppercase();
            len += 1;
            if len == 8 {
                break;
            }
        }
    }
    buf
}

/// Write sanitized printable ASCII bytes into `dst` starting at `offset`, returning the new offset.
#[inline]
fn write_card_ascii(buf: &mut [u8; FITS_CARD_BYTES], mut pos: usize, s: &str) -> usize {
    for &b in s.as_bytes() {
        if pos >= FITS_CARD_BYTES {
            break;
        }
        buf[pos] = if (0x20..=0x7E).contains(&b) { b } else { b' ' };
        pos += 1;
    }
    pos
}

/// Build a FITS 4.0 logical card (`T` / `F` right-aligned at column 30) with zero heap allocation.
fn card_logical(keyword: &str, val: bool, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let mut buf = [b' '; FITS_CARD_BYTES];
    buf[..8].copy_from_slice(&format_keyword_bytes(keyword));
    buf[8] = b'=';
    buf[29] = if val { b'T' } else { b'F' };
    buf[31] = b'/';
    write_card_ascii(&mut buf, 33, comment);
    buf
}

/// Build a FITS 4.0 integer card (right-aligned in columns 11..=30) with zero heap allocation.
fn card_int(keyword: &str, val: i64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    use std::io::Write;
    let mut buf = [b' '; FITS_CARD_BYTES];
    buf[..8].copy_from_slice(&format_keyword_bytes(keyword));
    buf[8] = b'=';
    let mut num_buf = [0u8; 24];
    let mut cursor = std::io::Cursor::new(&mut num_buf[..]);
    let _ = write!(cursor, "{val}");
    let nlen = cursor.position() as usize;
    let start = if nlen < 20 { 10 + (20 - nlen) } else { 10 };
    let copy_len = nlen.min(FITS_CARD_BYTES - start);
    buf[start..start + copy_len].copy_from_slice(&num_buf[..copy_len]);
    let slash_pos = (start + copy_len).max(30) + 1;
    if slash_pos + 2 <= FITS_CARD_BYTES {
        buf[slash_pos] = b'/';
        write_card_ascii(&mut buf, slash_pos + 2, comment);
    }
    buf
}

/// Format an IEEE-754 floating-point number cleanly within 20 characters for FITS fixed format.
fn format_fits_f64(val: f64) -> String {
    let v = if val.is_finite() { val } else { 0.0 };
    if v == 0.0 {
        return "0.0".to_string();
    }
    // Shortest round-trip forms first, so WCS values keep full f64 precision
    // (a fixed 6 decimals turned CDELT = 5.4128e-4 deg into 0.000541).
    let plain = format!("{v}");
    let plain = if plain.contains('.') { plain } else { format!("{plain}.0") };
    if plain.len() <= 20 {
        return plain;
    }
    let exp = format!("{v:E}");
    if exp.len() <= 20 {
        return exp;
    }
    (1..=14)
        .rev()
        .map(|p| format!("{v:.p$E}"))
        .find(|s| s.len() <= 20)
        .unwrap_or_else(|| format!("{v:.10E}"))
}

/// Build a FITS 4.0 floating-point card (right-aligned in columns 11..=30).
fn card_float(keyword: &str, val: f64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let mut buf = [b' '; FITS_CARD_BYTES];
    buf[..8].copy_from_slice(&format_keyword_bytes(keyword));
    buf[8] = b'=';
    let num = format_fits_f64(val);
    let nbytes = num.as_bytes();
    let start = if nbytes.len() < 20 {
        10 + (20 - nbytes.len())
    } else {
        10
    };
    let copy_len = nbytes.len().min(FITS_CARD_BYTES - start);
    buf[start..start + copy_len].copy_from_slice(&nbytes[..copy_len]);
    let slash_pos = (start + copy_len).max(30) + 1;
    if slash_pos + 2 <= FITS_CARD_BYTES {
        buf[slash_pos] = b'/';
        write_card_ascii(&mut buf, slash_pos + 2, comment);
    }
    buf
}

/// Build a FITS 4.0 string card (single-quoted, internal `'` escaped as `''`, min 8 chars).
fn card_string(keyword: &str, val: &str, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw_bytes = format_keyword_bytes(keyword);
    let kw = std::str::from_utf8(&kw_bytes).unwrap_or("        ");
    // Max content length inside quotes so `KEYWORD = '...'` never exceeds 80 bytes
    let clean = sanitize_fits_ascii(val, 64);
    let mut escaped = String::with_capacity(clean.len());
    for ch in clean.chars() {
        if ch == '\'' {
            if escaped.len() + 2 > 66 {
                break;
            }
            escaped.push_str("''");
        } else {
            if escaped.len() + 1 > 66 {
                break;
            }
            escaped.push(ch);
        }
    }
    let mut buf = [b' '; FITS_CARD_BYTES];
    buf[..8].copy_from_slice(&kw_bytes);
    buf[8] = b'=';
    buf[10] = b'\'';
    let mut pos = write_card_ascii(&mut buf, 11, &escaped);
    let padded_end = 11 + escaped.len().max(8);
    if pos < padded_end && padded_end < FITS_CARD_BYTES {
        pos = padded_end;
    }
    if pos < FITS_CARD_BYTES {
        buf[pos] = b'\'';
        pos += 1;
    }
    let quoted_len = pos - 10;
    if quoted_len < 20 {
        buf[31] = b'/';
        write_card_ascii(&mut buf, 33, comment);
    } else if !comment.is_empty() && kw.len() + 2 + quoted_len + 3 < FITS_CARD_BYTES {
        buf[pos + 1] = b'/';
        write_card_ascii(&mut buf, pos + 3, comment);
    }
    buf
}

/// Append one or more 80-byte `COMMENT ` or `HISTORY ` cards, wrapping at 72 chars per card.
fn push_commentary_cards(cards: &mut Vec<[u8; FITS_CARD_BYTES]>, kind: &str, text: &str) {
    let prefix = format_keyword_bytes(kind);
    let clean = sanitize_fits_ascii(text, 512);
    if clean.is_empty() {
        return;
    }
    for chunk in clean.as_bytes().chunks(72) {
        let mut buf = [b' '; FITS_CARD_BYTES];
        buf[..8].copy_from_slice(&prefix);
        for (i, &b) in chunk.iter().enumerate() {
            buf[8 + i] = if (0x20..=0x7E).contains(&b) { b } else { b' ' };
        }
        cards.push(buf);
    }
}

/// Compute NaN-safe finite `(min, max)` over an `f32` slice.
fn finite_min_max(data: &[f32]) -> Option<(f64, f64)> {
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;
    let mut any = false;
    for &v in data {
        if v.is_finite() {
            let vf = v as f64;
            if vf < min_v {
                min_v = vf;
            }
            if vf > max_v {
                max_v = vf;
            }
            any = true;
        }
    }
    if any {
        Some((min_v, max_v))
    } else {
        None
    }
}

/// Build the complete header + big-endian IEEE-754 `BITPIX = -32` data bytes for a Primary HDU
/// or `IMAGE` extension.
fn build_hdu_bytes(
    data: &[f32],
    axes: &[usize],
    meta: &FitsWcsMetadata,
    extname: Option<&str>,
) -> Result<Vec<u8>, String> {
    let naxis = axes.len();
    if naxis != 2 && naxis != 3 {
        return Err(format!(
            "Unsupported FITS NAXIS={naxis}: expected 2 (image) or 3 (datacube)"
        ));
    }
    let mut expected_len: usize = 1;
    for (idx, &dim) in axes.iter().enumerate() {
        if dim == 0 {
            return Err(format!(
                "Invalid FITS axis dimension NAXIS{} = 0 (must be >= 1)",
                idx + 1
            ));
        }
        expected_len = expected_len
            .checked_mul(dim)
            .ok_or_else(|| "FITS axis dimensions overflow usize".to_string())?;
    }
    if data.len() != expected_len {
        return Err(format!(
            "FITS data length mismatch: got {} elements, expected {} for shape {:?}",
            data.len(),
            expected_len,
            axes
        ));
    }

    const NAXIS_KW: [&str; 3] = ["NAXIS1", "NAXIS2", "NAXIS3"];
    const NAXIS_COMMENT: [&str; 3] = [
        "Length of data axis 1",
        "Length of data axis 2",
        "Length of data axis 3",
    ];
    const CTYPE_KW: [&str; 3] = ["CTYPE1", "CTYPE2", "CTYPE3"];
    const CTYPE_COMMENT: [&str; 3] = [
        "Axis 1 coordinate type",
        "Axis 2 coordinate type",
        "Axis 3 coordinate type",
    ];
    const CRPIX_KW: [&str; 3] = ["CRPIX1", "CRPIX2", "CRPIX3"];
    const CRPIX_COMMENT: [&str; 3] = [
        "Axis 1 reference pixel (1-indexed)",
        "Axis 2 reference pixel (1-indexed)",
        "Axis 3 reference pixel (1-indexed)",
    ];
    const CRVAL_KW: [&str; 3] = ["CRVAL1", "CRVAL2", "CRVAL3"];
    const CRVAL_COMMENT: [&str; 3] = [
        "Axis 1 coordinate at reference pixel",
        "Axis 2 coordinate at reference pixel",
        "Axis 3 coordinate at reference pixel",
    ];
    const CDELT_KW: [&str; 3] = ["CDELT1", "CDELT2", "CDELT3"];
    const CDELT_COMMENT: [&str; 3] = [
        "Axis 1 coordinate increment per pixel",
        "Axis 2 coordinate increment per pixel",
        "Axis 3 coordinate increment per pixel",
    ];
    const CUNIT_KW: [&str; 3] = ["CUNIT1", "CUNIT2", "CUNIT3"];
    const CUNIT_COMMENT: [&str; 3] = [
        "Axis 1 physical coordinate unit",
        "Axis 2 physical coordinate unit",
        "Axis 3 physical coordinate unit",
    ];

    let mut cards: Vec<[u8; FITS_CARD_BYTES]> = Vec::with_capacity(32 + meta.comments.len() + meta.history.len());

    if let Some(ext) = extname {
        cards.push(card_string("XTENSION", "IMAGE", "FITS 4.0 IMAGE extension"));
        cards.push(card_int("BITPIX", -32, "IEEE-754 32-bit floating point"));
        cards.push(card_int("NAXIS", naxis as i64, "Number of data array dimensions"));
        for (i, &dim) in axes.iter().enumerate() {
            cards.push(card_int(NAXIS_KW[i], dim as i64, NAXIS_COMMENT[i]));
        }
        cards.push(card_int("PCOUNT", 0, "Number of random group parameters"));
        cards.push(card_int("GCOUNT", 1, "Number of random groups"));
        let ext_clean = if ext.trim().is_empty() { "IMAGE" } else { ext.trim() };
        cards.push(card_string("EXTNAME", ext_clean, "Extension name"));
    } else {
        cards.push(card_logical("SIMPLE", true, "Conforms to FITS 4.0 standard"));
        cards.push(card_int("BITPIX", -32, "IEEE-754 32-bit floating point"));
        cards.push(card_int("NAXIS", naxis as i64, "Number of data array dimensions"));
        for (i, &dim) in axes.iter().enumerate() {
            cards.push(card_int(NAXIS_KW[i], dim as i64, NAXIS_COMMENT[i]));
        }
        cards.push(card_logical("EXTEND", true, "FITS dataset may contain extensions"));
    }

    let object_str = if meta.object.trim().is_empty() {
        "CGS-Snapshot"
    } else {
        meta.object.trim()
    };
    let origin_str = if meta.origin.trim().is_empty() {
        FITS_DEFAULT_ORIGIN
    } else {
        meta.origin.trim()
    };
    // An empty BUNIT is the FITS spelling of a dimensionless quantity; astropy rejects 'dimensionless'.
    let bunit_trimmed = meta.bunit.trim();
    let bunit_str = if bunit_trimmed.eq_ignore_ascii_case("dimensionless") {
        ""
    } else {
        bunit_trimmed
    };

    cards.push(card_string("OBJECT", object_str, "Target astrophysical object"));
    cards.push(card_string("ORIGIN", origin_str, "FITS file originator"));
    cards.push(card_string("BUNIT", bunit_str, "Physical unit of pixel values"));

    // Standard WCS coordinate cards for axes 1..=NAXIS.
    // When a valid 2x2 CD matrix is supplied, emit CD1_1..CD2_2 in place of CDELT1/CDELT2
    // per FITS WCS Paper I (Greisen & Calabretta 2002, §2.1.2).
    let valid_cd = meta.cd.filter(|&[c11, c12, c21, c22]| {
        c11.is_finite()
            && c12.is_finite()
            && c21.is_finite()
            && c22.is_finite()
            && (c11 * c22 - c12 * c21) != 0.0
    });
    let default_ctypes = ["X-KPC", "Y-KPC", "Z-KPC"];
    for i in 0..naxis {
        let ct = if meta.ctype[i].trim().is_empty() {
            default_ctypes[i]
        } else {
            meta.ctype[i].trim()
        };
        let cu = if meta.cunit[i].trim().is_empty() {
            "kpc"
        } else {
            meta.cunit[i].trim()
        };
        let crpix = if meta.crpix[i].is_finite() {
            meta.crpix[i]
        } else {
            (axes[i] as f64 + 1.0) * 0.5
        };
        let crval = if meta.crval[i].is_finite() {
            meta.crval[i]
        } else {
            0.0
        };
        let cdelt = if meta.cdelt[i].is_finite() && meta.cdelt[i] != 0.0 {
            meta.cdelt[i]
        } else {
            1.0
        };

        cards.push(card_string(CTYPE_KW[i], ct, CTYPE_COMMENT[i]));
        cards.push(card_float(CRPIX_KW[i], crpix, CRPIX_COMMENT[i]));
        cards.push(card_float(CRVAL_KW[i], crval, CRVAL_COMMENT[i]));
        if valid_cd.is_none() {
            cards.push(card_float(CDELT_KW[i], cdelt, CDELT_COMMENT[i]));
        }
        cards.push(card_string(CUNIT_KW[i], cu, CUNIT_COMMENT[i]));
    }
    if let Some([cd11, cd12, cd21, cd22]) = valid_cd {
        cards.push(card_float("CD1_1", cd11, "WCS linear transformation matrix (1,1)"));
        cards.push(card_float("CD1_2", cd12, "WCS linear transformation matrix (1,2)"));
        cards.push(card_float("CD2_1", cd21, "WCS linear transformation matrix (2,1)"));
        cards.push(card_float("CD2_2", cd22, "WCS linear transformation matrix (2,2)"));
        if naxis >= 3 {
            let cd33 = if meta.cdelt[2].is_finite() && meta.cdelt[2] != 0.0 {
                meta.cdelt[2]
            } else {
                1.0
            };
            cards.push(card_float("CD3_3", cd33, "WCS linear transformation matrix (3,3)"));
        }
    }

    if let Some(z) = meta.redshift.filter(|v| v.is_finite()) {
        cards.push(card_float("REDSHIFT", z, "Cosmological redshift"));
    }
    if let Some(sim) = meta.simcode.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cards.push(card_string("SIMCODE", sim, "Hydrodynamic simulation code"));
    }
    if let Some(layer) = meta.layer.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
        cards.push(card_string("LAYER", layer, "Physical field or ion layer"));
    }

    // NaN-safe DATAMIN / DATAMAX (skip full data scan if caller provided both finite bounds)
    let explicit_min = meta.datamin.filter(|v| v.is_finite());
    let explicit_max = meta.datamax.filter(|v| v.is_finite());
    let auto_mm = if explicit_min.is_some() && explicit_max.is_some() {
        None
    } else {
        finite_min_max(data)
    };
    let datamin = explicit_min.or_else(|| auto_mm.map(|(lo, _)| lo));
    let datamax = explicit_max.or_else(|| auto_mm.map(|(_, hi)| hi));
    if let Some(lo) = datamin {
        cards.push(card_float("DATAMIN", lo, "Minimum finite pixel value"));
    }
    if let Some(hi) = datamax {
        cards.push(card_float("DATAMAX", hi, "Maximum finite pixel value"));
    }

    for comment in &meta.comments {
        push_commentary_cards(&mut cards, "COMMENT", comment);
    }
    for hist in &meta.history {
        push_commentary_cards(&mut cards, "HISTORY", hist);
    }

    cards.push(finalize_card("END"));

    let header_raw_bytes = cards
        .len()
        .checked_mul(FITS_CARD_BYTES)
        .ok_or_else(|| "FITS header byte size overflows usize".to_string())?;
    let header_blocks = header_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let header_padded_bytes = header_blocks
        .checked_mul(FITS_BLOCK_BYTES)
        .ok_or_else(|| "FITS padded header byte size overflows usize".to_string())?;

    let data_raw_bytes = expected_len
        .checked_mul(std::mem::size_of::<f32>())
        .ok_or_else(|| "FITS payload byte size overflows usize".to_string())?;
    let data_blocks = data_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let data_padded_bytes = data_blocks
        .checked_mul(FITS_BLOCK_BYTES)
        .ok_or_else(|| "FITS padded data byte size overflows usize".to_string())?;

    let total_bytes = header_padded_bytes
        .checked_add(data_padded_bytes)
        .ok_or_else(|| "FITS total byte size overflows usize".to_string())?;

    let mut out = Vec::with_capacity(total_bytes);
    for card in &cards {
        out.extend_from_slice(card);
    }
    // Pad header block remainder with ASCII spaces (0x20)
    out.resize(header_padded_bytes, b' ');

    // Write big-endian IEEE-754 float32 pixels, mapping any non-finite value (NaN or ±Inf)
    // to canonical IEEE NaN per FITS 4.0 §4.4.1 / §5.3 so ±Inf never leaks into FITS files.
    for &val in data {
        let safe = if val.is_finite() { val } else { f32::NAN };
        out.extend_from_slice(&safe.to_be_bytes());
    }
    // Pad data block remainder with null bytes (0x00)
    out.resize(total_bytes, 0u8);

    Ok(out)
}

/// Write a standards-compliant 2D FITS 4.0 Primary HDU (`BITPIX = -32`, `NAXIS = 2`,
/// `NAXIS1 = nx`, `NAXIS2 = ny`) with physical WCS metadata.
///
/// Pixel order is FITS Fortran order (`x` fastest): `data[y * nx + x]`.
pub fn write_fits_2d(
    data: &[f32],
    nx: usize,
    ny: usize,
    meta: &FitsWcsMetadata,
) -> Result<Vec<u8>, String> {
    build_hdu_bytes(data, &[nx, ny], meta, None)
}

/// Write a standards-compliant 3D FITS 4.0 Primary HDU datacube (`BITPIX = -32`, `NAXIS = 3`,
/// `NAXIS1 = nx`, `NAXIS2 = ny`, `NAXIS3 = nz`) with physical 3D WCS metadata.
///
/// Voxel order is FITS Fortran order (`x` fastest): `data[x + nx * (y + ny * z)]`.
pub fn write_fits_3d(
    data: &[f32],
    nx: usize,
    ny: usize,
    nz: usize,
    meta: &FitsWcsMetadata,
) -> Result<Vec<u8>, String> {
    build_hdu_bytes(data, &[nx, ny, nz], meta, None)
}

/// Write a standards-compliant FITS 4.0 2D `IMAGE` Extension HDU (`XTENSION = 'IMAGE   '`)
/// that can be concatenated directly onto a Primary HDU with `EXTEND = T`.
pub fn write_fits_image_extension_2d(
    data: &[f32],
    nx: usize,
    ny: usize,
    extname: &str,
    meta: &FitsWcsMetadata,
) -> Result<Vec<u8>, String> {
    build_hdu_bytes(data, &[nx, ny], meta, Some(extname))
}

/// Parse a FITS string literal (`'...'` with `''` escapes) from the right-hand side of `=`.
fn parse_fits_string_value(rhs: &str) -> Option<String> {
    let trimmed = rhs.trim_start();
    if !trimmed.starts_with('\'') {
        return None;
    }
    let mut chars = trimmed[1..].chars().peekable();
    let mut out = String::new();
    let mut closed = false;
    while let Some(ch) = chars.next() {
        if ch == '\'' {
            if chars.peek() == Some(&'\'') {
                chars.next();
                out.push('\'');
            } else {
                closed = true;
                break;
            }
        } else {
            out.push(ch);
        }
    }
    if !closed {
        return None;
    }
    Some(out.trim_end().to_string())
}

/// Extract the value token before any `/` comment delimiter for non-string cards.
fn parse_fits_scalar_token(rhs: &str) -> &str {
    rhs.split('/').next().unwrap_or(rhs).trim()
}

/// Pure-Rust FITS 4.0 Primary HDU validator & header inspector.
///
/// Verifies:
/// 1. Byte length is a non-zero exact multiple of 2880 bytes.
/// 2. Header begins with `SIMPLE  =                    T`.
/// 3. All header cards are valid 80-byte printable ASCII terminated by an `END` card.
/// 4. `BITPIX`, `NAXIS`, and `NAXIS1..NAXISk` are present and consistent with the payload size.
pub fn inspect_fits_header(bytes: &[u8]) -> Result<FitsHeaderSummary, String> {
    if bytes.is_empty() || bytes.len() < FITS_BLOCK_BYTES {
        return Err(format!(
            "FITS payload too short: {} bytes (minimum {})",
            bytes.len(),
            FITS_BLOCK_BYTES
        ));
    }
    if !bytes.len().is_multiple_of(FITS_BLOCK_BYTES) {
        return Err(format!(
            "FITS file size {} is not a multiple of {} bytes",
            bytes.len(),
            FITS_BLOCK_BYTES
        ));
    }

    let first_card = std::str::from_utf8(&bytes[..FITS_CARD_BYTES])
        .map_err(|_| "FITS first header card is not valid ASCII/UTF-8".to_string())?;
    if !first_card.starts_with("SIMPLE  =") {
        return Err("Missing mandatory SIMPLE card at byte 0 of FITS Primary HDU".to_string());
    }

    let mut simple = false;
    let mut bitpix: Option<i32> = None;
    let mut naxis: Option<usize> = None;
    let mut axes_map: Vec<(usize, usize)> = Vec::new();
    let mut extend = false;
    let mut object = String::new();
    let mut origin = String::new();
    let mut bunit = String::new();
    let mut simcode = String::new();
    let mut layer = String::new();
    let mut redshift: Option<f64> = None;
    let mut datamin: Option<f64> = None;
    let mut datamax: Option<f64> = None;
    let mut ctype_map: Vec<(usize, String)> = Vec::new();
    let mut cunit_map: Vec<(usize, String)> = Vec::new();
    let mut crpix_map: Vec<(usize, f64)> = Vec::new();
    let mut crval_map: Vec<(usize, f64)> = Vec::new();
    let mut cdelt_map: Vec<(usize, f64)> = Vec::new();
    let mut cd11: Option<f64> = None;
    let mut cd12: Option<f64> = None;
    let mut cd21: Option<f64> = None;
    let mut cd22: Option<f64> = None;
    let mut comments: Vec<String> = Vec::new();
    let mut history: Vec<String> = Vec::new();

    let total_blocks = bytes.len() / FITS_BLOCK_BYTES;
    let mut found_end = false;
    let mut header_blocks = 0usize;
    let mut header_cards = 0usize;

    'blocks: for blk in 0..total_blocks {
        header_blocks = blk + 1;
        let blk_start = blk * FITS_BLOCK_BYTES;
        for c in 0..FITS_CARDS_PER_BLOCK {
            let offset = blk_start + c * FITS_CARD_BYTES;
            let raw = &bytes[offset..offset + FITS_CARD_BYTES];
            if !raw.iter().all(|&b| (0x20..=0x7E).contains(&b)) {
                return Err(format!(
                    "Non-printable ASCII byte in FITS header card at offset {offset}"
                ));
            }
            let card = std::str::from_utf8(raw).map_err(|_| "Invalid ASCII card".to_string())?;
            header_cards += 1;
            let kw = card[..8].trim();
            if kw == "END" && card[8..].trim().is_empty() {
                found_end = true;
                break 'blocks;
            }
            if kw == "COMMENT" {
                comments.push(card[8..].trim().to_string());
                continue;
            }
            if kw == "HISTORY" {
                history.push(card[8..].trim().to_string());
                continue;
            }
            if &card[8..10] != "= " {
                continue;
            }
            let rhs = &card[10..];
            match kw {
                "SIMPLE" => {
                    simple = parse_fits_scalar_token(rhs) == "T";
                }
                "EXTEND" => {
                    extend = parse_fits_scalar_token(rhs) == "T";
                }
                "BITPIX" => {
                    bitpix = parse_fits_scalar_token(rhs).parse::<i32>().ok();
                }
                "NAXIS" => {
                    naxis = parse_fits_scalar_token(rhs).parse::<usize>().ok();
                }
                "OBJECT" => {
                    if let Some(v) = parse_fits_string_value(rhs) {
                        object = v;
                    }
                }
                "ORIGIN" => {
                    if let Some(v) = parse_fits_string_value(rhs) {
                        origin = v;
                    }
                }
                "BUNIT" => {
                    if let Some(v) = parse_fits_string_value(rhs) {
                        bunit = v;
                    }
                }
                "SIMCODE" => {
                    if let Some(v) = parse_fits_string_value(rhs) {
                        simcode = v;
                    }
                }
                "LAYER" => {
                    if let Some(v) = parse_fits_string_value(rhs) {
                        layer = v;
                    }
                }
                "REDSHIFT" => {
                    redshift = parse_fits_f64_token(rhs);
                }
                "DATAMIN" => {
                    datamin = parse_fits_f64_token(rhs);
                }
                "DATAMAX" => {
                    datamax = parse_fits_f64_token(rhs);
                }
                "CD1_1" => {
                    cd11 = parse_fits_f64_token(rhs);
                }
                "CD1_2" => {
                    cd12 = parse_fits_f64_token(rhs);
                }
                "CD2_1" => {
                    cd21 = parse_fits_f64_token(rhs);
                }
                "CD2_2" => {
                    cd22 = parse_fits_f64_token(rhs);
                }
                _ => {
                    if let Some(rest) = kw.strip_prefix("NAXIS") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Ok(val) = parse_fits_scalar_token(rhs).parse::<usize>() {
                                axes_map.push((idx, val));
                            }
                        }
                    } else if let Some(rest) = kw.strip_prefix("CTYPE") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Some(v) = parse_fits_string_value(rhs) {
                                ctype_map.push((idx, v));
                            }
                        }
                    } else if let Some(rest) = kw.strip_prefix("CUNIT") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Some(v) = parse_fits_string_value(rhs) {
                                cunit_map.push((idx, v));
                            }
                        }
                    } else if let Some(rest) = kw.strip_prefix("CRPIX") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Some(v) = parse_fits_f64_token(rhs) {
                                crpix_map.push((idx, v));
                            }
                        }
                    } else if let Some(rest) = kw.strip_prefix("CRVAL") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Some(v) = parse_fits_f64_token(rhs) {
                                crval_map.push((idx, v));
                            }
                        }
                    } else if let Some(rest) = kw.strip_prefix("CDELT") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if let Some(v) = parse_fits_f64_token(rhs) {
                                cdelt_map.push((idx, v));
                            }
                        }
                    }
                }
            }
        }
    }

    if !found_end {
        return Err("FITS Primary HDU header missing mandatory END card".to_string());
    }
    if !simple {
        return Err("FITS Primary HDU SIMPLE card is not T".to_string());
    }

    let bitpix = bitpix.ok_or_else(|| "Missing mandatory BITPIX card".to_string())?;
    let bytes_per_pixel = match bitpix {
        8 => 1usize,
        16 => 2usize,
        32 | -32 => 4usize,
        64 | -64 => 8usize,
        other => return Err(format!("Unsupported FITS BITPIX value: {other}")),
    };
    let naxis = naxis.ok_or_else(|| "Missing mandatory NAXIS card".to_string())?;
    if naxis > 999 {
        return Err(format!(
            "FITS NAXIS value {naxis} exceeds FITS standard maximum (999)"
        ));
    }

    let mut axes = Vec::with_capacity(naxis.min(16));
    for ax in 1..=naxis {
        let dim = axes_map
            .iter()
            .find(|(k, _)| *k == ax)
            .map(|(_, v)| *v)
            .ok_or_else(|| format!("Missing mandatory NAXIS{ax} card"))?;
        axes.push(dim);
    }

    let expected_pixel_count: usize = if naxis == 0 {
        0
    } else {
        axes.iter().try_fold(1usize, |acc, &d| acc.checked_mul(d))
            .ok_or_else(|| "FITS pixel count overflow".to_string())?
    };

    let data_offset_bytes = header_blocks * FITS_BLOCK_BYTES;
    let raw_data_bytes = expected_pixel_count
        .checked_mul(bytes_per_pixel)
        .ok_or_else(|| "FITS data byte size overflow".to_string())?;
    let data_blocks = raw_data_bytes.div_ceil(FITS_BLOCK_BYTES);
    let required_bytes = data_blocks
        .checked_mul(FITS_BLOCK_BYTES)
        .and_then(|b| data_offset_bytes.checked_add(b))
        .ok_or_else(|| "FITS block size overflow".to_string())?;
    if bytes.len() < required_bytes {
        return Err(format!(
            "FITS data section truncated: have {} bytes, need at least {} bytes",
            bytes.len(),
            required_bytes
        ));
    }

    let ctype = (1..=naxis)
        .map(|ax| {
            ctype_map
                .iter()
                .find(|(k, _)| *k == ax)
                .map(|(_, v)| v.clone())
                .unwrap_or_default()
        })
        .collect();
    let cunit = (1..=naxis)
        .map(|ax| {
            cunit_map
                .iter()
                .find(|(k, _)| *k == ax)
                .map(|(_, v)| v.clone())
                .unwrap_or_default()
        })
        .collect();
    let crpix = (1..=naxis)
        .map(|ax| {
            crpix_map
                .iter()
                .find(|(k, _)| *k == ax)
                .map(|(_, v)| *v)
                .unwrap_or(1.0)
        })
        .collect();
    let crval = (1..=naxis)
        .map(|ax| {
            crval_map
                .iter()
                .find(|(k, _)| *k == ax)
                .map(|(_, v)| *v)
                .unwrap_or(0.0)
        })
        .collect();
    let cdelt = (1..=naxis)
        .map(|ax| {
            cdelt_map
                .iter()
                .find(|(k, _)| *k == ax)
                .map(|(_, v)| *v)
                .unwrap_or(1.0)
        })
        .collect();

    let cd = if cd11.is_some() || cd12.is_some() || cd21.is_some() || cd22.is_some() {
        Some([
            cd11.unwrap_or(0.0),
            cd12.unwrap_or(0.0),
            cd21.unwrap_or(0.0),
            cd22.unwrap_or(0.0),
        ])
    } else {
        None
    };

    Ok(FitsHeaderSummary {
        simple,
        bitpix,
        naxis,
        axes,
        extend,
        header_blocks,
        data_blocks,
        total_blocks,
        header_cards,
        data_offset_bytes,
        expected_pixel_count,
        object,
        origin,
        bunit,
        simcode,
        layer,
        redshift,
        datamin,
        datamax,
        ctype,
        cunit,
        crpix,
        crval,
        cdelt,
        cd,
        comments,
        history,
    })
}

/// Parse a FITS floating-point scalar token, normalizing legacy Fortran `'D'`/`'d'` exponents.
fn parse_fits_f64_token(rhs: &str) -> Option<f64> {
    let tok = parse_fits_scalar_token(rhs);
    if tok.is_empty() {
        return None;
    }
    if let Ok(v) = tok.parse::<f64>() {
        return v.is_finite().then_some(v);
    }
    tok.replace(['D', 'd'], "E")
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}

/// Round-trip decode helper: validate the Primary HDU header and decode big-endian `BITPIX = -32`
/// pixels back into a `Vec<f32>`, applying non-trivial `BSCALE`/`BZERO` if present.
pub fn read_fits_f32_pixels(bytes: &[u8]) -> Result<(FitsHeaderSummary, Vec<f32>), String> {
    let summary = inspect_fits_header(bytes)?;
    if summary.bitpix != -32 {
        return Err(format!(
            "Expected BITPIX = -32 for f32 pixel decoding, got {}",
            summary.bitpix
        ));
    }
    let mut bscale = 1.0_f64;
    let mut bzero = 0.0_f64;
    let hdr_bytes = &bytes[..summary.data_offset_bytes];
    for card_raw in hdr_bytes.as_chunks::<FITS_CARD_BYTES>().0 {
        if let Ok(card) = std::str::from_utf8(card_raw) {
            if &card[8..10] == "= " {
                let kw = card[..8].trim();
                if kw == "BSCALE" {
                    if let Some(v) = parse_fits_f64_token(&card[10..]) {
                        bscale = v;
                    }
                } else if kw == "BZERO" {
                    if let Some(v) = parse_fits_f64_token(&card[10..]) {
                        bzero = v;
                    }
                }
            }
        }
    }
    let scale_identity = (bscale - 1.0).abs() <= f64::EPSILON && bzero == 0.0;
    let start = summary.data_offset_bytes;
    let count = summary.expected_pixel_count;
    let payload_bytes = count
        .checked_mul(4)
        .and_then(|n| start.checked_add(n))
        .ok_or_else(|| "Unexpected EOF decoding FITS f32 payload".to_string())?;
    let payload = bytes
        .get(start..payload_bytes)
        .ok_or_else(|| "Unexpected EOF decoding FITS f32 payload".to_string())?;
    let mut pixels = Vec::with_capacity(count);
    for &chunk in payload.as_chunks::<4>().0 {
        let v = f32::from_be_bytes(chunk);
        if scale_identity || !v.is_finite() {
            pixels.push(v);
        } else {
            pixels.push(((v as f64) * bscale + bzero) as f32);
        }
    }
    Ok((summary, pixels))
}

const MAX_FITS_2D_KERNEL_PIX: i32 = 16;

/// Principal line-of-sight axis for 2D FITS projection maps.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum FitsProjectionAxis {
    X,
    Y,
    Z,
}

impl FitsProjectionAxis {
    pub fn from_name(raw: Option<&str>) -> Result<Self, String> {
        let s = raw.unwrap_or("z").trim().to_ascii_lowercase();
        match s.as_str() {
            "" | "z" | "xy" | "face" | "face-on" | "face_on" => Ok(Self::Z),
            "y" | "xz" | "edge" | "edge-on" | "edge_on" => Ok(Self::Y),
            "x" | "yz" => Ok(Self::X),
            other => Err(format!(
                "Unsupported projection axis '{other}'. Expected 'x', 'y', or 'z'."
            )),
        }
    }

    pub const fn ctypes(self) -> [&'static str; 2] {
        match self {
            Self::Z => ["X-KPC", "Y-KPC"],
            Self::Y => ["X-KPC", "Z-KPC"],
            Self::X => ["Y-KPC", "Z-KPC"],
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::X => "x",
            Self::Y => "y",
            Self::Z => "z",
        }
    }
}

/// Supported physical fields for 2D FITS WCS projections on a `GasSnapshot`.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Fits2DField {
    NH,
    Temp,
    Metallicity,
    Ion(IonId),
    Xray,
    XrayHard,
    SbLine(usize),
    Derived(VolumeField),
}

impl Fits2DField {
    pub fn from_name(raw: &str) -> Option<Self> {
        let trimmed = raw.trim();
        let lower = trimmed.to_ascii_lowercase();
        let compact: String = lower
            .chars()
            .filter(|c| !matches!(c, ' ' | '_' | '-'))
            .collect();
        match compact.as_str() {
            "nh" | "lognh" | "density" => Some(Self::NH),
            "t" | "temp" | "temperature" | "logt" => Some(Self::Temp),
            "z" | "metallicity" | "logz" => Some(Self::Metallicity),
            "xray" | "xraysb" | "xraysoft" | "xraysoftsb" | "sxsoft" => Some(Self::Xray),
            "xrayhard" | "xrayhardsb" | "sxhard" => Some(Self::XrayHard),
            _ => match VolumeField::from_name(trimmed) {
                Some(VolumeField::Ion(ion)) => Some(Self::Ion(ion)),
                Some(VolumeField::NH) => Some(Self::NH),
                Some(VolumeField::T) => Some(Self::Temp),
                Some(VolumeField::Z) => Some(Self::Metallicity),
                Some(VolumeField::SbLine(idx)) => Some(Self::SbLine(idx)),
                Some(VolumeField::StarsGri) => None,
                Some(other) => Some(Self::Derived(other)),
                None => None,
            },
        }
    }

    pub fn layer_name(self) -> String {
        match self {
            Self::NH => "nH".to_string(),
            Self::Temp => "T".to_string(),
            Self::Metallicity => "Z".to_string(),
            Self::Ion(ion) => ion.spec().name.to_string(),
            Self::Xray => "Xray".to_string(),
            Self::XrayHard => "XrayHard".to_string(),
            Self::SbLine(idx) => VolumeField::SbLine(idx).canonical_name(),
            Self::Derived(vf) => vf.canonical_name(),
        }
    }

    pub fn bunit(self) -> &'static str {
        match self {
            Self::NH | Self::Ion(_) => "cm^-2",
            Self::Temp => "K",
            Self::Metallicity => "Zsun",
            Self::Xray | Self::XrayHard => "erg s^-1 cm^-2 arcmin^-2",
            Self::SbLine(_) => "erg s^-1 cm^-2 arcsec^-2",
            Self::Derived(vf) => match vf {
                VolumeField::NH | VolumeField::Ion(_) | VolumeField::H2 => "cm^-2",
                VolumeField::T => "K",
                VolumeField::Z => "Zsun",
                VolumeField::ComptonY | VolumeField::Mach => "",
                VolumeField::Sfr => "Msun yr^-1 kpc^-2",
                VolumeField::SbLine(_) => "erg s^-1 cm^-2 arcsec^-2",
                VolumeField::Ksz => "cm^-2 km/s",
                other => other.units(),
            },
        }
    }

    fn is_weighted_average(self) -> bool {
        match self {
            Self::NH | Self::Ion(_) | Self::Xray | Self::XrayHard | Self::SbLine(_) => false,
            Self::Temp | Self::Metallicity => true,
            Self::Derived(vf) => !(vf.is_extensive_density() || matches!(vf, VolumeField::Ksz)),
        }
    }

    fn is_log10_weighted(self) -> bool {
        matches!(
            self,
            Self::Derived(
                VolumeField::Pth
                    | VolumeField::K
                    | VolumeField::EM
                    | VolumeField::Tcool
                    | VolumeField::Bmag
                    | VolumeField::PlasmaBeta
            )
        )
    }
}

/// Human-readable `SIMCODE` header string for a `SimFormat`.
pub const fn fits_simcode_label(fmt: SimFormat) -> &'static str {
    match fmt {
        SimFormat::ArepoTng => "AREPO/IllustrisTNG",
        SimFormat::Gadget4 => "GADGET-4",
        SimFormat::GizmoFire => "GIZMO/FIRE",
        SimFormat::Simba => "SIMBA",
        SimFormat::Eagle => "EAGLE",
        SimFormat::Swift => "SWIFT",
        SimFormat::AthenaPP => "Athena++",
        SimFormat::Ramses => "RAMSES",
        SimFormat::Enzo => "Enzo",
        SimFormat::YtGeneric => "yt",
        SimFormat::FitsCube => "FITS",
        SimFormat::CgsBinary => "CGS1",
        SimFormat::NumpyNpz => "NumPy-NPZ",
        SimFormat::Synthetic => "CGS-Synthetic",
    }
}

#[inline]
fn m4_kernel_2d(q: f64) -> f64 {
    if q >= 1.0 {
        0.0
    } else if q < 0.5 {
        1.0 - 6.0 * q * q + 6.0 * q * q * q
    } else {
        let omq = 1.0 - q;
        2.0 * omq * omq * omq
    }
}

/// Rayon-parallel conservative M4 cubic-spline 2D projection of a [`GasSnapshot`] onto an
/// `nx × ny` grid along principal axis `x`, `y`, or `z`.
#[allow(clippy::too_many_arguments)]
pub fn project_snapshot_2d_fits_field(
    snapshot: &GasSnapshot,
    field: Fits2DField,
    axis: FitsProjectionAxis,
    nx: usize,
    ny: usize,
    half_extent_kpc: f64,
    center_kpc: [f64; 3],
    redshift: f64,
) -> Vec<f32> {
    if nx == 0 || ny == 0 {
        return Vec::new();
    }
    let Some(n_pix) = nx.checked_mul(ny) else {
        return Vec::new();
    };
    if !half_extent_kpc.is_finite()
        || half_extent_kpc <= 0.0
        || !center_kpc.iter().all(|c| c.is_finite())
    {
        return vec![0.0_f32; n_pix];
    }
    let safe_z = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    let pix_x = (2.0 * half_extent_kpc) / (nx as f64);
    let pix_y = (2.0 * half_extent_kpc) / (ny as f64);
    let pix_avg = 0.5 * (pix_x + pix_y);
    let half_pix_avg = 0.5 * pix_avg;
    let min_r_max = 1.35 * pix_avg;
    let max_r_max = (MAX_FITS_2D_KERNEL_PIX as f64) * pix_avg;
    let inv_pix_x = 1.0 / pix_x;
    let inv_pix_y = 1.0 / pix_y;
    let inv_pix_area = 1.0 / (pix_x * pix_y);
    let weighted = field.is_weighted_average();
    let log_weighted = field.is_log10_weighted();
    let sb_prefactor =
        1.0 / (4.0 * std::f64::consts::PI * (1.0 + safe_z).powi(4) * ARCMIN2_PER_SR);
    const INV_4PI_3: f64 = 3.0 / (4.0 * std::f64::consts::PI);
    let nx_i32 = nx as i32;
    let ny_i32 = ny as i32;
    let scratch_cap = ((2 * MAX_FITS_2D_KERNEL_PIX + 1) as usize).pow(2);
    // Recorded grid cells are drawn as their boxes.
    let boxes = crate::kernel_ray::CellBoxes::of(snapshot);
    let grid = boxes.clone().map(|b| {
        let (x, y, z) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let (right, up, los) = match axis {
            FitsProjectionAxis::Z => (x, y, z),
            FitsProjectionAxis::Y => (x, z, y),
            FitsProjectionAxis::X => (y, z, x),
        };
        let frame = crate::grid_deposit::Frame {
            camera: crate::projections::ProjectionCamera { right, up, los, view_label: "fits" },
            center: center_kpc,
            period: snapshot.periodic_box_kpc(),
            half_x: half_extent_kpc,
            half_y: half_extent_kpc,
            half_depth: f64::INFINITY,
            pix: pix_x,
            pix_y,
            gx: nx,
            gy: ny,
            with_blocks: false,
        };
        crate::grid_deposit::GridDeposit::new(b, frame, false)
    });

    let (num_grid, den_grid, _) = (0..snapshot.len())
        .into_par_iter()
        .fold(
            || {
                (
                    vec![0.0_f64; n_pix],
                    if weighted {
                        vec![0.0_f64; n_pix]
                    } else {
                        Vec::new()
                    },
                    (Vec::<(usize, f64)>::with_capacity(scratch_cap), crate::grid_deposit::Scratch::default()),
                )
            },
            |(mut num, mut den, mut scratch), i| {
                let [dx, dy, dz] = snapshot.delta_kpc(
                    [
                        snapshot.x_kpc[i] as f64,
                        snapshot.y_kpc[i] as f64,
                        snapshot.z_kpc[i] as f64,
                    ],
                    center_kpc,
                );
                if !dx.is_finite() || !dy.is_finite() || !dz.is_finite() {
                    return (num, den, scratch);
                }

                let (u, v) = match axis {
                    FitsProjectionAxis::Z => (dx, dy),
                    FitsProjectionAxis::Y => (dx, dz),
                    FitsProjectionAxis::X => (dy, dz),
                };

                // `hsml_kpc` is the full kernel support radius, as in `projections` and the voxelizer.
                let hsml_raw = snapshot.hsml_kpc[i] as f64;
                let h_kpc = if hsml_raw.is_finite() {
                    hsml_raw.max(half_pix_avg)
                } else {
                    half_pix_avg
                };
                let vol_kpc3 = boxes.as_ref().and_then(|b| b.side(snapshot, i)).map_or_else(|| cell_volume_kpc3(snapshot, i), |s| s * s * s);
                if !vol_kpc3.is_finite() || vol_kpc3 < 0.0 {
                    return (num, den, scratch);
                }
                let r_cell_kpc = (vol_kpc3 * INV_4PI_3).cbrt();
                let r_max_kpc = h_kpc
                    .max(crate::projections::MIN_KERNEL_SUPPORT_RCELL * r_cell_kpc)
                    .max(min_r_max)
                    .min(max_r_max);
                if !r_max_kpc.is_finite() || r_max_kpc <= 0.0 {
                    return (num, den, scratch);
                }

                if grid.is_none()
                    && (u + r_max_kpc < -half_extent_kpc
                        || u - r_max_kpc > half_extent_kpc
                        || v + r_max_kpc < -half_extent_kpc
                        || v - r_max_kpc > half_extent_kpc)
                {
                    return (num, den, scratch);
                }

                let nh_raw = snapshot.nh_cm3[i] as f64;
                let temp_raw = snapshot.temp_k[i] as f64;
                let z_raw = snapshot.metallicity_zsun[i] as f64;
                let nh_valid = nh_raw.is_finite();
                let temp_valid = temp_raw.is_finite();
                let z_valid = z_raw.is_finite();
                let nh = if nh_valid { nh_raw.max(0.0) } else { 0.0 };
                let temp_k = if temp_valid { temp_raw.max(0.0) } else { 0.0 };
                let z_met = if z_valid { z_raw.max(0.0) } else { 0.0 };
                let mass_raw = snapshot.mass_msun[i] as f64;
                let safe_w = if mass_raw.is_finite() {
                    mass_raw.max(1e-12)
                } else {
                    1e-12
                };

                let (val_num, val_den) = match field {
                    Fits2DField::NH => (nh * (vol_kpc3 * KPC_TO_CM), 0.0),
                    Fits2DField::Temp => (temp_k * safe_w, safe_w),
                    Fits2DField::Metallicity => (z_met * safe_w, safe_w),
                    Fits2DField::Ion(ion) => {
                        let n_ion = if ion == IonId::HI {
                            if let Some(x) = snapshot.snapshot_x_hi(i) {
                                nh * x
                            } else {
                                ion_number_density(
                                    IonId::HI,
                                    nh.max(1e-12),
                                    temp_k.max(10.0),
                                    z_met.max(1e-6),
                                    safe_z,
                                )
                            }
                        } else {
                            // tracked element fractions as on the in-app map and ray (#1448)
                            ion_number_density(ion, nh, temp_k, z_met, safe_z)
                                * snapshot.tracked_abundance_scale(i, ion, z_met)
                        };
                        (n_ion.max(0.0) * (vol_kpc3 * KPC_TO_CM), 0.0)
                    }
                    Fits2DField::Xray | Fits2DField::XrayHard => {
                        if nh_valid && temp_valid && z_valid && temp_k >= XRAY_T_MIN_K {
                            let ne = snapshot.electron_density(i);
                            if ne.is_finite() {
                                let cool = if matches!(field, Fits2DField::XrayHard) {
                                    xray_cooling_hard_cgs(temp_k, z_met)
                                } else {
                                    xray_cooling_soft_cgs(temp_k, z_met)
                                };
                                let eps = ne * nh * cool;
                                (eps * (vol_kpc3 * KPC_TO_CM) * sb_prefactor, 0.0)
                            } else {
                                (0.0, 0.0)
                            }
                        } else {
                            (0.0, 0.0)
                        }
                    }
                    Fits2DField::SbLine(line_idx) => {
                        if nh_valid && temp_valid && z_valid {
                            let eps = crate::emissivity::emissivity_cgs(
                                line_idx,
                                nh.max(1e-12).log10(),
                                z_met.max(1e-6).log10(),
                                temp_k.max(10.0).log10(),
                            )
                            .max(0.0);
                            (
                                crate::emissivity::surface_brightness_cgs(
                                    eps * (vol_kpc3 * KPC_TO_CM),
                                    safe_z,
                                ),
                                0.0,
                            )
                        } else {
                            (0.0, 0.0)
                        }
                    }
                    Fits2DField::Derived(VolumeField::Ksz) => {
                        let v_los = match axis {
                            FitsProjectionAxis::Z => snapshot.vz_kms[i] as f64,
                            FitsProjectionAxis::Y => snapshot.vy_kms[i] as f64,
                            FitsProjectionAxis::X => snapshot.vx_kms[i] as f64,
                        };
                        let ne = snapshot.electron_density(i);
                        if ne.is_finite() && v_los.is_finite() {
                            (ne * v_los * (vol_kpc3 * KPC_TO_CM), 0.0)
                        } else {
                            return (num, den, scratch);
                        }
                    }
                    Fits2DField::Derived(VolumeField::ComptonY) => {
                        let y_per_kpc = evaluate_cell_linear_snapshot(
                            VolumeField::ComptonY,
                            snapshot,
                            i,
                            safe_z,
                        );
                        (y_per_kpc * vol_kpc3, 0.0)
                    }
                    Fits2DField::Derived(
                        vf @ (VolumeField::NH | VolumeField::Ion(_) | VolumeField::H2),
                    ) => {
                        let n_dens = evaluate_cell_linear_snapshot(vf, snapshot, i, safe_z);
                        (n_dens * (vol_kpc3 * KPC_TO_CM), 0.0)
                    }
                    Fits2DField::Derived(VolumeField::Sfr) => {
                        let sfr_dens =
                            evaluate_cell_linear_snapshot(VolumeField::Sfr, snapshot, i, safe_z);
                        (sfr_dens * vol_kpc3, 0.0)
                    }
                    Fits2DField::Derived(VolumeField::SbLine(line_idx)) => {
                        let eps = evaluate_cell_linear_snapshot(
                            VolumeField::SbLine(line_idx),
                            snapshot,
                            i,
                            safe_z,
                        );
                        (surface_brightness_cgs(eps * (vol_kpc3 * KPC_TO_CM), safe_z), 0.0)
                    }
                    Fits2DField::Derived(vf) => {
                        let val = evaluate_cell_linear_snapshot(vf, snapshot, i, safe_z);
                        if val.is_finite() {
                            (val * safe_w, safe_w)
                        } else {
                            return (num, den, scratch);
                        }
                    }
                };

                if !val_num.is_finite() || !val_den.is_finite() || (!weighted && val_num == 0.0) {
                    return (num, den, scratch);
                }

                if let Some(grid) = &grid {
                    grid.deposit(snapshot, i, 0.0, &mut scratch.1, |p0, shares| {
                        for (p, f) in (p0..).zip(shares) {
                            num[p] += val_num * inv_pix_area * f;
                            if weighted {
                                den[p] += val_den * inv_pix_area * f;
                            }
                        }
                    });
                    return (num, den, scratch);
                }
                let px_f = (u + half_extent_kpc) * inv_pix_x - 0.5;
                let py_f = (v + half_extent_kpc) * inv_pix_y - 0.5;
                let rx_pix = (r_max_kpc * inv_pix_x).ceil() as i32;
                let ry_pix = (r_max_kpc * inv_pix_y).ceil() as i32;
                let cx = px_f.round() as i32;
                let cy = py_f.round() as i32;
                let inv_r_max = 1.0 / r_max_kpc;
                let inv_rx = pix_x * inv_r_max;
                let inv_ry = pix_y * inv_r_max;

                // Single-pass kernel evaluation with q^2 >= 1 early rejection and reusable scratch
                scratch.0.clear();
                let mut w_sum = 0.0_f64;
                for oy in -ry_pix..=ry_pix {
                    let iy = cy + oy;
                    let dy_q = (iy as f64 - py_f) * inv_ry;
                    let dy2 = dy_q * dy_q;
                    if dy2 >= 1.0 {
                        continue;
                    }
                    let y_in_bounds = iy >= 0 && iy < ny_i32;
                    let row_off = if y_in_bounds { (iy as usize) * nx } else { 0 };
                    for ox in -rx_pix..=rx_pix {
                        let ix = cx + ox;
                        let dx_q = (ix as f64 - px_f) * inv_rx;
                        let q2 = dx_q * dx_q + dy2;
                        if q2 >= 1.0 {
                            continue;
                        }
                        let kw = m4_kernel_2d(q2.sqrt());
                        if kw <= 0.0 {
                            continue;
                        }
                        w_sum += kw;
                        if y_in_bounds && ix >= 0 && ix < nx_i32 {
                            scratch.0.push((row_off + (ix as usize), kw));
                        }
                    }
                }
                if w_sum <= 1e-18 {
                    return (num, den, scratch);
                }
                let norm = inv_pix_area / w_sum;
                let scaled_num = val_num * norm;
                if weighted {
                    let scaled_den = val_den * norm;
                    for &(p, kw) in &scratch.0 {
                        num[p] += scaled_num * kw;
                        den[p] += scaled_den * kw;
                    }
                } else {
                    for &(p, kw) in &scratch.0 {
                        num[p] += scaled_num * kw;
                    }
                }

                (num, den, scratch)
            },
        )
        .reduce(
            || {
                (
                    vec![0.0_f64; n_pix],
                    if weighted {
                        vec![0.0_f64; n_pix]
                    } else {
                        Vec::new()
                    },
                    Default::default(),
                )
            },
            |(mut a_num, mut a_den, _), (b_num, b_den, _)| {
                for p in 0..n_pix {
                    a_num[p] += b_num[p];
                }
                if weighted {
                    for p in 0..n_pix {
                        a_den[p] += b_den[p];
                    }
                }
                (a_num, a_den, Default::default())
            },
        );

    let mut out = Vec::with_capacity(n_pix);
    if weighted {
        for p in 0..n_pix {
            let d = den_grid[p];
            let v = if d > 1e-30 {
                let mean = num_grid[p] / d;
                if log_weighted {
                    if mean > 0.0 && mean.is_finite() {
                        mean.log10()
                    } else {
                        0.0
                    }
                } else {
                    mean
                }
            } else {
                0.0
            };
            let f = v as f32;
            out.push(if f.is_finite() { f } else { 0.0 });
        }
    } else {
        for &v in &num_grid {
            let f = v as f32;
            out.push(if f.is_finite() { f } else { 0.0 });
        }
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn format_fits_f64_round_trips_within_20_chars_as_a_real() {
        // WCS-like values with at most 17 significant digits must survive exactly.
        for v in [1e20, 5e9, 0.1 + 0.2, 5.4128e-4, 1.25e-13, -6564.6170001, -1e-300, 2.0, 1e-4] {
            let s = format_fits_f64(v);
            assert!(s.len() <= 20, "{v}: '{s}'");
            assert!(s.contains('.') || s.contains('E'), "{v}: '{s}' must parse as a real");
            assert_eq!(s.parse::<f64>().unwrap(), v, "{v}: '{s}'");
        }
        // Longer mantissas are rounded, never overflow the 20-column field.
        let s = format_fits_f64(-f64::MAX);
        assert!(s.len() <= 20 && (s.parse::<f64>().unwrap() / -f64::MAX - 1.0).abs() < 1e-12, "{s}");
        assert_eq!(format_fits_f64(f64::NAN), "0.0");
    }

    #[test]
    fn test_fits_2d_block_alignment_and_header_cards() {
        let nx = 32;
        let ny = 24;
        let data: Vec<f32> = (0..nx * ny).map(|i| (i as f32) * 0.25 - 10.0).collect();
        let meta = FitsWcsMetadata::physical_kpc_2d(
            "TNG50-Subhalo-488530",
            "OVI",
            "cm^-2",
            "AREPO/IllustrisTNG",
            nx,
            ny,
            200.0,
            150.0,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            0.05,
        );
        let bytes = write_fits_2d(&data, nx, ny, &meta).expect("write_fits_2d should succeed");

        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        // Header fits in 1 block (2880 B); 32*24*4 = 3072 B -> 2 data blocks (5760 B) -> total 8640 B
        assert_eq!(bytes.len(), 3 * FITS_BLOCK_BYTES);

        // Verify exact SIMPLE card formatting (T at column 30, 1-indexed -> byte index 29)
        let first_card = std::str::from_utf8(&bytes[..FITS_CARD_BYTES]).unwrap();
        assert!(first_card.starts_with("SIMPLE  =                    T"));
        assert_eq!(bytes[29], b'T');

        // Verify header space padding (0x20) and data null padding (0x00)
        assert_eq!(bytes[FITS_BLOCK_BYTES - 1], b' ');
        assert_eq!(bytes[bytes.len() - 1], 0u8);

        let summary = inspect_fits_header(&bytes).expect("inspect_fits_header should succeed");
        assert!(summary.simple);
        assert!(summary.extend);
        assert_eq!(summary.bitpix, -32);
        assert_eq!(summary.naxis, 2);
        assert_eq!(summary.axes, vec![nx, ny]);
        assert_eq!(summary.header_blocks, 1);
        assert_eq!(summary.data_blocks, 2);
        assert_eq!(summary.total_blocks, 3);
        assert_eq!(summary.object, "TNG50-Subhalo-488530");
        assert_eq!(summary.origin, "HaloSight");
        assert_eq!(summary.bunit, "cm^-2");
        assert_eq!(summary.simcode, "AREPO/IllustrisTNG");
        assert_eq!(summary.layer, "OVI");
        assert_eq!(summary.ctype, vec!["X-KPC", "Y-KPC"]);
        assert_eq!(summary.cunit, vec!["kpc", "kpc"]);
        assert!((summary.redshift.unwrap() - 0.05).abs() < 1e-6);
        assert!((summary.crpix[0] - 16.5).abs() < 1e-6);
        assert!((summary.crpix[1] - 12.5).abs() < 1e-6);
        assert!((summary.cdelt[0] - 12.5).abs() < 1e-6);
        assert!((summary.cdelt[1] - 12.5).abs() < 1e-6);
    }

    #[test]
    fn test_fits_2d_big_endian_ieee754_roundtrip() {
        let nx = 5;
        let ny = 3;
        let data: Vec<f32> = vec![
            -1.234567e-5,
            0.0,
            1.0,
            std::f32::consts::PI,
            1.5e14,
            -42.75,
            3.1415927e-12,
            9.876543e20,
            0.00012345,
            -99999.5,
            1e-30,
            2.7182817,
            -0.5,
            4096.125,
            13.845,
        ];
        let meta = FitsWcsMetadata::default();
        let bytes = write_fits_2d(&data, nx, ny, &meta).unwrap();

        // Directly verify big-endian IEEE-754 byte order at data offset
        let data_off = FITS_BLOCK_BYTES;
        assert_eq!(
            &bytes[data_off + 12..data_off + 16],
            &std::f32::consts::PI.to_be_bytes()
        );

        let (summary, decoded) = read_fits_f32_pixels(&bytes).unwrap();
        assert_eq!(summary.axes, vec![nx, ny]);
        assert_eq!(decoded.len(), data.len());
        for (idx, (&orig, &got)) in data.iter().zip(decoded.iter()).enumerate() {
            let tol = (orig.abs() * 1e-7).max(1e-7);
            assert!(
                (orig - got).abs() <= tol,
                "pixel {idx} mismatch: orig={orig}, got={got}"
            );
        }
    }

    #[test]
    fn test_fits_nan_safe_datamin_datamax() {
        let data: Vec<f32> = vec![
            f32::NAN,
            -3.5,
            f32::INFINITY,
            12.25,
            f32::NEG_INFINITY,
            0.0,
            f32::NAN,
            4.75,
        ];
        let meta = FitsWcsMetadata::default();
        let bytes = write_fits_2d(&data, 4, 2, &meta).unwrap();

        let (summary, decoded) = read_fits_f32_pixels(&bytes).unwrap();
        assert!((summary.datamin.unwrap() - (-3.5)).abs() < 1e-6);
        assert!((summary.datamax.unwrap() - 12.25).abs() < 1e-6);
        assert!(decoded[0].is_nan());
        assert!((decoded[1] - (-3.5)).abs() < 1e-7);
        assert!((decoded[3] - 12.25).abs() < 1e-7);
    }

    #[test]
    fn test_fits_multiblock_header_wrapping() {
        let mut meta = FitsWcsMetadata::default();
        for i in 0..25 {
            meta.comments
                .push(format!("Provenance comment line {i}: CLOUDY c17.03 FG11 UVB table"));
        }
        meta.history.push(
            "Generated by HaloSight Wave 65A pure-Rust FITS 4.0 WCS exporter with long provenance line exceeding seventy-two ASCII characters to test automatic multi-card wrapping"
                .to_string(),
        );
        let data = vec![1.0_f32; 16];
        let bytes = write_fits_2d(&data, 4, 4, &meta).unwrap();

        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        let summary = inspect_fits_header(&bytes).unwrap();
        assert!(
            summary.header_cards > FITS_CARDS_PER_BLOCK,
            "Expected >36 cards, got {}",
            summary.header_cards
        );
        assert_eq!(summary.header_blocks, 2);
        assert_eq!(summary.data_offset_bytes, 2 * FITS_BLOCK_BYTES);
        assert_eq!(summary.comments.len(), 25);
        assert!(summary.history.len() >= 2);
    }

    #[test]
    fn test_fits_3d_cube_naxis3_shape_parity() {
        let (nx, ny, nz) = (6, 5, 4);
        let mut data = vec![0.0_f32; nx * ny * nz];
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let idx = x + nx * (y + ny * z);
                    data[idx] = (x as f32) + 10.0 * (y as f32) + 100.0 * (z as f32);
                }
            }
        }
        let meta = FitsWcsMetadata::physical_kpc_3d(
            "CGM-Halo-Demo",
            "nH",
            "log10(cm^-3)",
            "CGS-Synthetic",
            nx,
            ny,
            nz,
            250.0,
            [1.0, -2.0, 3.0],
            0.12,
        );
        let bytes = write_fits_3d(&data, nx, ny, nz, &meta).unwrap();
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);

        let (summary, decoded) = read_fits_f32_pixels(&bytes).unwrap();
        assert_eq!(summary.naxis, 3);
        assert_eq!(summary.axes, vec![nx, ny, nz]);
        assert_eq!(summary.ctype, vec!["X-KPC", "Y-KPC", "Z-KPC"]);
        assert_eq!(summary.cunit, vec!["kpc", "kpc", "kpc"]);
        assert!((summary.crval[0] - 1.0).abs() < 1e-6);
        assert!((summary.crval[1] - (-2.0)).abs() < 1e-6);
        assert!((summary.crval[2] - 3.0).abs() < 1e-6);
        assert_eq!(decoded.len(), nx * ny * nz);
        // Spot check voxel (x=4, y=3, z=2) -> 4 + 30 + 200 = 234.0
        let check_idx = 4 + nx * (3 + ny * 2);
        assert!((decoded[check_idx] - 234.0).abs() < 1e-7);
    }

    #[test]
    fn test_fits_rejects_mismatched_and_zero_sizes() {
        let meta = FitsWcsMetadata::default();
        assert!(write_fits_2d(&[1.0; 10], 4, 4, &meta).is_err());
        assert!(write_fits_2d(&[], 0, 4, &meta).is_err());
        assert!(write_fits_2d(&[], 4, 0, &meta).is_err());
        assert!(write_fits_3d(&[1.0; 20], 3, 3, 3, &meta).is_err());
        assert!(write_fits_3d(&[], 2, 2, 0, &meta).is_err());
    }

    #[test]
    fn test_fits_sky_tan_wcs_and_string_escaping() {
        let mut meta = FitsWcsMetadata::sky_tan_2d(
            "Barnard's Galaxy",
            "HI",
            "cm^-2",
            16,
            16,
            180.25,
            -12.5,
            1.0 / 3600.0,
            0.002,
        );
        meta.comments.push("Observer's gnomonic TAN projection".into());
        let data = vec![1e19_f32; 16 * 16];
        let bytes = write_fits_2d(&data, 16, 16, &meta).unwrap();
        let summary = inspect_fits_header(&bytes).unwrap();
        assert_eq!(summary.object, "Barnard's Galaxy");
        assert_eq!(summary.ctype, vec!["RA---TAN", "DEC--TAN"]);
        assert_eq!(summary.cunit, vec!["deg", "deg"]);
        assert!(summary.cdelt[0] < 0.0);
        assert!(summary.cdelt[1] > 0.0);
    }

    #[test]
    fn test_fits_image_extension_appends_cleanly() {
        let meta = FitsWcsMetadata::default();
        let mut combined = write_fits_2d(&vec![1.0_f32; 8 * 8], 8, 8, &meta).unwrap();
        let ext = write_fits_image_extension_2d(&vec![2.0_f32; 8 * 8], 8, 8, "VARIANCE", &meta)
            .unwrap();
        assert_eq!(ext.len() % FITS_BLOCK_BYTES, 0);
        let ext_first = std::str::from_utf8(&ext[..FITS_CARD_BYTES]).unwrap();
        assert!(ext_first.starts_with("XTENSION= 'IMAGE   '"));
        combined.extend_from_slice(&ext);
        assert_eq!(combined.len() % FITS_BLOCK_BYTES, 0);
        let primary = inspect_fits_header(&combined).unwrap();
        assert!(primary.extend);
        assert_eq!(primary.axes, vec![8, 8]);
    }

    #[test]
    fn test_inspect_fits_header_rejects_corrupt_inputs() {
        assert!(inspect_fits_header(&[]).is_err());
        assert!(inspect_fits_header(&[b' '; 100]).is_err());
        // Valid length, missing SIMPLE
        let mut bad = vec![b' '; FITS_BLOCK_BYTES];
        bad[..3].copy_from_slice(b"END");
        assert!(inspect_fits_header(&bad).is_err());
    }

    #[test]
    fn test_fits_simcode_label_enzo_and_athenapp_headers() {
        assert_eq!(fits_simcode_label(SimFormat::Enzo), "Enzo");
        assert_eq!(fits_simcode_label(SimFormat::AthenaPP), "Athena++");
        assert_eq!(fits_simcode_label(SimFormat::Ramses), "RAMSES");

        let enzo_meta = FitsWcsMetadata::physical_kpc_2d(
            "DD0046",
            "nH",
            "cm^-2",
            fits_simcode_label(SimFormat::Enzo),
            4,
            4,
            50.0,
            50.0,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            2.0,
        );
        let enzo_fits = write_fits_2d(&[1.0_f32; 16], 4, 4, &enzo_meta).unwrap();
        let enzo_hdr = inspect_fits_header(&enzo_fits).unwrap();
        assert_eq!(enzo_hdr.simcode, "Enzo");
        assert_ne!(enzo_hdr.simcode, "Athena++");

        let athena_meta = FitsWcsMetadata::physical_kpc_3d(
            "RTML-Athena",
            "T",
            "K",
            fits_simcode_label(SimFormat::AthenaPP),
            2,
            2,
            2,
            25.0,
            [0.0, 0.0, 0.0],
            0.0,
        );
        let athena_fits = write_fits_3d(&[1e4_f32; 8], 2, 2, 2, &athena_meta).unwrap();
        let athena_hdr = inspect_fits_header(&athena_fits).unwrap();
        assert_eq!(athena_hdr.simcode, "Athena++");
    }

    #[test]
    fn test_inspect_fits_header_rejects_excessive_naxis_and_block_overflow() {
        let make_block = |cards: &[&str]| -> Vec<u8> {
            let mut block = vec![b' '; FITS_BLOCK_BYTES];
            for (i, card) in cards.iter().enumerate() {
                let bytes = card.as_bytes();
                let start = i * FITS_CARD_BYTES;
                block[start..start + bytes.len()].copy_from_slice(bytes);
            }
            block
        };

        // 1. NAXIS > 999 must be rejected without allocating huge axes Vec
        let bad_naxis = make_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                 1000",
            "END",
        ]);
        let err = inspect_fits_header(&bad_naxis).unwrap_err();
        assert!(err.contains("NAXIS"), "unexpected error: {err}");

        // 2. NAXIS1 near usize::MAX causing data_blocks * FITS_BLOCK_BYTES overflow
        let near_max = usize::MAX - 10;
        let naxis1_card = format!("NAXIS1  = {near_max}");
        let overflow_blocks = make_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    1",
            &naxis1_card,
            "END",
        ]);
        let err = inspect_fits_header(&overflow_blocks).unwrap_err();
        assert!(
            err.contains("overflow"),
            "expected block size overflow error, got: {err}"
        );
    }

    #[test]
    fn test_inspect_fits_header_filters_non_finite_scalars_and_projection_guards() {
        let mut block = vec![b' '; FITS_BLOCK_BYTES];
        let cards = [
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =                    2",
            "NAXIS1  =                    2",
            "NAXIS2  =                    2",
            "REDSHIFT=                  NaN",
            "DATAMIN =                 -inf",
            "DATAMAX =                  inf",
            "CRPIX1  =                  NaN",
            "CRVAL1  =                  inf",
            "CDELT1  =                  NaN",
            "END",
        ];
        for (i, card) in cards.iter().enumerate() {
            let bytes = card.as_bytes();
            let start = i * FITS_CARD_BYTES;
            block[start..start + bytes.len()].copy_from_slice(bytes);
        }
        let mut fits = block;
        fits.resize(FITS_BLOCK_BYTES * 2, 0u8);
        let summary = inspect_fits_header(&fits).unwrap();
        assert_eq!(summary.redshift, None);
        assert_eq!(summary.datamin, None);
        assert_eq!(summary.datamax, None);
        assert!(summary.crpix.iter().all(|v| v.is_finite()));
        assert!(summary.crval.iter().all(|v| v.is_finite()));
        assert!(summary.cdelt.iter().all(|v| v.is_finite()));

        // Guard degenerate projection dimensions & non-finite inputs
        let snap = GasSnapshot::generate_for_object("test-nan", None, None, None, 16);
        assert!(project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            0,
            8,
            100.0,
            [0.0, 0.0, 0.0],
            0.0,
        )
        .is_empty());
        let zeros = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            4,
            4,
            f64::NAN,
            [0.0, 0.0, 0.0],
            f64::INFINITY,
        );
        assert_eq!(zeros.len(), 16);
        assert!(zeros.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_wave101a_fits_export_golden_parity() {
        let snap = GasSnapshot::generate_for_object("wave101a-fits", None, None, None, 128);
        let nx = 24;
        let ny = 24;
        let half = 120.0;
        let map_nh = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0, 0.0, 0.0],
            0.2,
        );
        let map_t = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Temp,
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0, 0.0, 0.0],
            0.2,
        );
        assert_eq!(map_nh.len(), nx * ny);
        assert_eq!(map_t.len(), nx * ny);
        assert!(map_nh.iter().any(|&v| v > 0.0));
        assert!(map_t.iter().any(|&v| v > 0.0));

        // Exact FITS 2D encode + decode bit-for-bit parity (with explicit and auto DATAMIN/MAX)
        let mut meta = FitsWcsMetadata::physical_kpc_2d(
            "wave101a-fits",
            "nH",
            "cm^-2",
            "CGS-Synthetic",
            nx,
            ny,
            half,
            half,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            0.2,
        );
        let fits_auto = write_fits_2d(&map_nh, nx, ny, &meta).expect("write_fits_2d auto");
        let (hdr_auto, decoded) = read_fits_f32_pixels(&fits_auto).expect("read_fits_f32_pixels");
        assert_eq!(decoded.len(), map_nh.len());
        for (a, b) in map_nh.iter().zip(decoded.iter()) {
            assert_eq!(a.to_bits(), b.to_bits());
        }
        assert_eq!(hdr_auto.axes, vec![nx, ny]);
        assert!(hdr_auto.datamin.is_some() && hdr_auto.datamax.is_some());

        meta.datamin = hdr_auto.datamin;
        meta.datamax = hdr_auto.datamax;
        let fits_explicit = write_fits_2d(&map_nh, nx, ny, &meta).expect("write_fits_2d explicit");
        assert_eq!(fits_auto, fits_explicit);
    }

    #[test]
    fn test_wave102b_fits_export_golden_parity() {
        // 1. Verify zero-alloc card builders match exact 80-byte FITS 4.0 formatting
        let c_log = card_logical("simple", true, "Conforms to FITS 4.0 standard");
        assert_eq!(
            std::str::from_utf8(&c_log).unwrap().trim_end(),
            "SIMPLE  =                    T / Conforms to FITS 4.0 standard"
        );
        let c_int = card_int("bitpix", -32, "IEEE-754 32-bit");
        assert_eq!(
            std::str::from_utf8(&c_int).unwrap().trim_end(),
            "BITPIX  =                  -32 / IEEE-754 32-bit"
        );
        let c_flt = card_float("crpix1", 64.5, "Ref pixel");
        assert_eq!(
            std::str::from_utf8(&c_flt).unwrap().trim_end(),
            "CRPIX1  =                 64.5 / Ref pixel"
        );
        let c_str = card_string("object", "TNG50's Halo", "Target");
        assert_eq!(
            std::str::from_utf8(&c_str).unwrap().trim_end(),
            "OBJECT  = 'TNG50''s Halo'      / Target"
        );

        // 2. Verify M4 2D projection golden parity (unweighted NH and weighted Temp)
        let snap = GasSnapshot::generate_for_object("w102b-fits", None, None, None, 64);
        let map_nh = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            16,
            16,
            120.0,
            [0.0, 0.0, 0.0],
            0.2,
        );
        let map_t = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Temp,
            FitsProjectionAxis::Y,
            16,
            16,
            120.0,
            [0.0, 0.0, 0.0],
            0.2,
        );
        assert_eq!(map_nh.len(), 256);
        assert_eq!(map_t.len(), 256);
        assert!(map_nh.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(map_nh.iter().any(|&v| v > 0.0));
        assert!(map_t.iter().any(|&v| v > 0.0));

        // 3. Round-trip FITS Primary HDU header inspection
        let meta = FitsWcsMetadata::physical_kpc_2d(
            "w102b-fits",
            "NH",
            "cm^-2",
            "TNG50-1",
            16,
            16,
            120.0,
            120.0,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            0.2,
        );
        let bytes = write_fits_2d(&map_nh, 16, 16, &meta).expect("write_fits_2d must succeed");
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        let summary = inspect_fits_header(&bytes).expect("inspect_fits_header must succeed");
        assert_eq!(summary.axes, vec![16, 16]);
        assert_eq!(summary.object, "w102b-fits");
    }

    #[test]
    fn test_fits_cd_matrix_and_custom_crpix_roundtrip() {
        // 30 deg sky rotation with off-center reference pixel (FITS WCS Paper I §2.1.2).
        let scale = 2.5e-4_f64;
        let theta = 30.0_f64.to_radians();
        let (s, c) = theta.sin_cos();
        let cd = [-scale * c, scale * s, scale * s, scale * c];
        let mut meta = FitsWcsMetadata::sky_tan_2d(
            "Rotated-Field",
            "SB",
            "erg s^-1 cm^-2 arcsec^-2",
            24,
            16,
            150.25,
            2.125,
            scale,
            0.1,
        );
        meta.crpix = [5.25, 11.75, 1.0];
        meta.cd = Some(cd);

        let bytes = write_fits_2d(&vec![1.0_f32; 24 * 16], 24, 16, &meta).unwrap();
        let summary = inspect_fits_header(&bytes).unwrap();
        assert_eq!(summary.ctype, vec!["RA---TAN", "DEC--TAN"]);
        assert!((summary.crpix[0] - 5.25).abs() < 1e-12);
        assert!((summary.crpix[1] - 11.75).abs() < 1e-12);
        let parsed_cd = summary.cd.expect("CD1_1..CD2_2 must round-trip");
        for (got, want) in parsed_cd.iter().zip(cd.iter()) {
            assert!((got - want).abs() < 1e-12, "CD mismatch: {got} vs {want}");
        }
        // Per FITS WCS Paper I §2.1.2, CDELT1/CDELT2 must not be emitted alongside CD1_1..CD2_2.
        let hdr_str = std::str::from_utf8(&bytes[..summary.data_offset_bytes]).unwrap();
        assert!(hdr_str.contains("CD1_1   ="), "{hdr_str}");
        assert!(hdr_str.contains("CD1_2   ="), "{hdr_str}");
        assert!(hdr_str.contains("CD2_1   ="), "{hdr_str}");
        assert!(hdr_str.contains("CD2_2   ="), "{hdr_str}");
        assert!(!hdr_str.contains("CDELT1  ="), "CDELT1 must not accompany CDi_j");
        assert!(!hdr_str.contains("CDELT2  ="), "CDELT2 must not accompany CDi_j");
    }

    #[test]
    fn test_fits_export_3d_cd3_3_fortran_d_and_bscale_bzero() {
        // 1. 3D cube with CD matrix emits CD3_3 instead of mixing CD1_1..CD2_2 with CDELT3
        let mut meta = FitsWcsMetadata::sky_tan_2d(
            "Cube3D",
            "FLUX",
            "Jy",
            2,
            2,
            180.0,
            0.0,
            0.001,
            0.1,
        );
        meta.ctype[2] = "VELO-LSR".to_string();
        meta.cunit[2] = "km/s".to_string();
        meta.cdelt[2] = 5.0;
        meta.cd = Some([-0.001, 0.0, 0.0, 0.001]);
        let bytes = write_fits_3d(&[1.0_f32; 8], 2, 2, 2, &meta).unwrap();
        let summary = inspect_fits_header(&bytes).unwrap();
        let hdr_str = std::str::from_utf8(&bytes[..summary.data_offset_bytes]).unwrap();
        assert!(hdr_str.contains("CD3_3   ="), "3D CD export must emit CD3_3: {hdr_str}");
        assert!(!hdr_str.contains("CDELT3  ="), "3D CD export must not mix CDELT3 with CDi_j");

        // 2. Fortran 'D' exponent in inspect_fits_header + BSCALE/BZERO in read_fits_f32_pixels
        let mut raw = Vec::new();
        let cards = [
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =                    2",
            "NAXIS1  =                    2",
            "NAXIS2  =                    1",
            "CRVAL1  =             1.5D+02",
            "BSCALE  =             2.0D+00",
            "BZERO   =             1.0D+01",
            "END",
        ];
        for c in cards {
            let mut card = [b' '; FITS_CARD_BYTES];
            card[..c.len()].copy_from_slice(c.as_bytes());
            raw.extend_from_slice(&card);
        }
        raw.resize(FITS_BLOCK_BYTES, b' ');
        raw.extend_from_slice(&3.0_f32.to_be_bytes());
        raw.extend_from_slice(&f32::NAN.to_be_bytes());
        raw.resize(FITS_BLOCK_BYTES * 2, 0u8);

        let (sum2, pix) = read_fits_f32_pixels(&raw).unwrap();
        assert!((sum2.crval[0] - 150.0).abs() < 1e-9, "Fortran 1.5D+02 must parse as 150.0");
        assert!((pix[0] - 16.0).abs() < 1e-6, "BSCALE=2, BZERO=10 on 3.0 must give 16.0, got {}", pix[0]);
        assert!(pix[1].is_nan(), "NaN must stay NaN under BSCALE/BZERO");
    }

    #[test]
    fn test_fits_dimensionless_bunit_normalized_to_empty_and_default_empty() {
        let def = FitsWcsMetadata::default();
        assert_eq!(def.bunit, "");
        assert_eq!(Fits2DField::Derived(VolumeField::Mach).bunit(), "");
        assert_eq!(Fits2DField::Derived(VolumeField::ComptonY).bunit(), "");

        // Passing literal "dimensionless" (any case) must serialize as BUNIT = '' (Astropy compliant).
        let mut meta_2d = FitsWcsMetadata::physical_kpc_2d(
            "TestObj",
            "Mach",
            "Dimensionless",
            "CGS",
            4,
            4,
            10.0,
            10.0,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            0.0,
        );
        let bytes_2d = write_fits_2d(&[1.5_f32; 16], 4, 4, &meta_2d).unwrap();
        let hdr_2d = inspect_fits_header(&bytes_2d).unwrap();
        assert_eq!(hdr_2d.bunit, "");
        let hdr_2d_str = std::str::from_utf8(&bytes_2d[..hdr_2d.data_offset_bytes]).unwrap();
        assert!(!hdr_2d_str.to_ascii_lowercase().contains("dimensionless"));

        meta_2d.bunit = "dimensionless".to_string();
        let bytes_3d = write_fits_3d(&[2.0_f32; 8], 2, 2, 2, &meta_2d).unwrap();
        let hdr_3d = inspect_fits_header(&bytes_3d).unwrap();
        assert_eq!(hdr_3d.bunit, "");
        let hdr_3d_str = std::str::from_utf8(&bytes_3d[..hdr_3d.data_offset_bytes]).unwrap();
        assert!(!hdr_3d_str.to_ascii_lowercase().contains("dimensionless"));
    }

    #[test]
    fn test_fits_image_extension_cards_and_payload_roundtrip() {
        let meta = FitsWcsMetadata::physical_kpc_2d(
            "ExtHost",
            "OVI",
            "cm^-2",
            "CGS",
            4,
            3,
            20.0,
            15.0,
            [0.0, 0.0],
            ["X-KPC", "Y-KPC"],
            0.1,
        );
        let primary_data: Vec<f32> = (0..12).map(|i| i as f32).collect();
        let ext_data: Vec<f32> = (0..12).map(|i| (i as f32) * 0.5 + 10.0).collect();

        let mut combined = write_fits_2d(&primary_data, 4, 3, &meta).unwrap();
        let ext = write_fits_image_extension_2d(&ext_data, 4, 3, "VARIANCE", &meta).unwrap();
        assert_eq!(ext.len() % FITS_BLOCK_BYTES, 0);

        let ext_hdr = std::str::from_utf8(&ext[..FITS_BLOCK_BYTES]).unwrap();
        assert!(ext_hdr.starts_with("XTENSION= 'IMAGE   '"), "{ext_hdr}");
        assert!(ext_hdr.contains("BITPIX  =                  -32"), "{ext_hdr}");
        assert!(ext_hdr.contains("NAXIS   =                    2"), "{ext_hdr}");
        assert!(ext_hdr.contains("NAXIS1  =                    4"), "{ext_hdr}");
        assert!(ext_hdr.contains("NAXIS2  =                    3"), "{ext_hdr}");
        assert!(ext_hdr.contains("PCOUNT  =                    0"), "{ext_hdr}");
        assert!(ext_hdr.contains("GCOUNT  =                    1"), "{ext_hdr}");
        assert!(ext_hdr.contains("EXTNAME = 'VARIANCE'"), "{ext_hdr}");

        // Decode big-endian f32 payload directly from extension data block.
        let ext_data_start = FITS_BLOCK_BYTES;
        let (chunks, rem) = ext[ext_data_start..ext_data_start + 12 * 4].as_chunks::<4>();
        assert!(rem.is_empty());
        let decoded_ext: Vec<f32> = chunks.iter().map(|b| f32::from_be_bytes(*b)).collect();
        assert_eq!(decoded_ext, ext_data);

        combined.extend_from_slice(&ext);
        assert_eq!(combined.len() % FITS_BLOCK_BYTES, 0);
        let primary = inspect_fits_header(&combined).unwrap();
        assert!(primary.extend);
        assert_eq!(primary.axes, vec![4, 3]);
    }

    struct SlabCellSpec {
        nh: f32,
        temp_k: f32,
        z_zsun: f32,
        vel: [f32; 3],
        b_ug: [f32; 3],
        ne_cm3: f32,
        x_hi: f32,
        sfr: f32,
        pos: [f32; 3],
        periodic: bool,
        box_size_kpc: f64,
    }

    fn make_uniform_slab_snapshot(spec: &SlabCellSpec) -> GasSnapshot {
        let vol_kpc3 = 1000.0_f64;
        let mass_msun = (spec.nh as f64)
            * vol_kpc3
            * crate::xray::KPC_TO_CM.powi(3)
            * 1.67262192369e-24
            / (0.76 * crate::cosmology::MSUN_G);
        GasSnapshot {
            meta: crate::snapshot::SnapshotMeta {
                name: "r31-fits-test".to_string(),
                format: SimFormat::Synthetic,
                num_cells: 1,
                redshift: 0.2,
                box_size_kpc: spec.box_size_kpc,
                periodic: spec.periodic,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: 100.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: vec![spec.pos[0]],
            y_kpc: vec![spec.pos[1]],
            z_kpc: vec![spec.pos[2]],
            vx_kms: vec![spec.vel[0]],
            vy_kms: vec![spec.vel[1]],
            vz_kms: vec![spec.vel[2]],
            nh_cm3: vec![spec.nh],
            temp_k: vec![spec.temp_k],
            metallicity_zsun: vec![spec.z_zsun],
            hsml_kpc: vec![6.0],
            mass_msun: vec![mass_msun as f32],
            x_hi: vec![spec.x_hi],
            bx_ug: vec![spec.b_ug[0]],
            by_ug: vec![spec.b_ug[1]],
            bz_ug: vec![spec.b_ug[2]],
            ne_cm3: vec![spec.ne_cm3],
            sfr_msun_yr: vec![spec.sfr],
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_project_2d_fits_derived_fields_snapshot_arrays_axis_and_periodic_wrap() {
        let base_spec = SlabCellSpec {
            nh: 0.25,
            temp_k: 2.0e6,
            z_zsun: 0.8,
            vel: [120.0, -80.0, 40.0],
            b_ug: [3.0, 4.0, 0.0], // |B| = 5.0 uG
            ne_cm3: 0.15,
            x_hi: 0.4,
            sfr: 2.5,
            pos: [0.0, 0.0, 0.0],
            periodic: false,
            box_size_kpc: 100.0,
        };
        let snap = make_uniform_slab_snapshot(&base_spec);

        let nx = 16;
        let ny = 16;
        let half = 20.0;
        let mid = (ny / 2) * nx + (nx / 2);

        // 1. Bmag must reflect snapshot bx/by/bz (log10(5.0) ≈ 0.699), NOT hardcoded -6.0.
        let bmag_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Bmag),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(
            (bmag_map[mid] as f64 - 5.0_f64.log10()).abs() < 1e-4,
            "Expected log10(5 uG), got {}",
            bmag_map[mid]
        );
        assert_eq!(Fits2DField::Derived(VolumeField::Bmag).bunit(), "log10(uG)");

        // 2. PlasmaBeta must respond to snapshot B-field & ne_cm3.
        let beta_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::PlasmaBeta),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let beta_expected = evaluate_cell_linear_snapshot(VolumeField::PlasmaBeta, &snap, 0, 0.2);
        assert!(
            (beta_map[mid] as f64 - beta_expected.log10()).abs() < 1e-4,
            "Expected PlasmaBeta {}, got {}",
            beta_expected.log10(),
            beta_map[mid]
        );

        // 3. Ksz must be column-integrated and axis-aware (X -> vx=120, Y -> vy=-80, Z -> vz=40).
        let ksz_x = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Ksz),
            FitsProjectionAxis::X,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let ksz_y = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Ksz),
            FitsProjectionAxis::Y,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let ksz_z = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Ksz),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(ksz_x[mid] > 0.0);
        assert!(ksz_y[mid] < 0.0);
        assert!(ksz_z[mid] > 0.0);
        assert!(((ksz_x[mid] / ksz_z[mid]) as f64 - (120.0 / 40.0)).abs() < 1e-4);
        assert!(((ksz_y[mid] / ksz_z[mid]) as f64 - (-80.0 / 40.0)).abs() < 1e-4);
        assert_eq!(Fits2DField::Derived(VolumeField::Ksz).bunit(), "cm^-2 km/s");

        // 4. Extensive fields: ComptonY, H2, Sfr, SbLine must be column-integrated with 2D BUNITs.
        let y_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::ComptonY),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        // H2 forms in cool gas (T <= 3e4 K) and must honor snapshot.x_hi.
        let cool_snap_hi = make_uniform_slab_snapshot(&SlabCellSpec {
            temp_k: 1.0e4,
            ne_cm3: 0.05,
            x_hi: 0.85,
            ..base_spec
        });
        let cool_snap_lo = make_uniform_slab_snapshot(&SlabCellSpec {
            temp_k: 1.0e4,
            ne_cm3: 0.05,
            x_hi: 0.10,
            ..base_spec
        });
        let h2_map = project_snapshot_2d_fits_field(
            &cool_snap_hi,
            Fits2DField::Derived(VolumeField::H2),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let h2_map_lo = project_snapshot_2d_fits_field(
            &cool_snap_lo,
            Fits2DField::Derived(VolumeField::H2),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let sfr_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Sfr),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let sb_map = project_snapshot_2d_fits_field(
            &cool_snap_hi,
            Fits2DField::Derived(VolumeField::SbLine(0)),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(y_map[mid] > 0.0 && y_map.iter().all(|v| v.is_finite()));
        assert!(h2_map[mid] > 0.0 && h2_map.iter().all(|v| v.is_finite()));
        assert!(
            h2_map[mid] > h2_map_lo[mid] * 4.0,
            "H2 must honor snapshot.x_hi: hi={} vs lo={}",
            h2_map[mid],
            h2_map_lo[mid]
        );
        assert!(sfr_map[mid] > 0.0 && sfr_map.iter().all(|v| v.is_finite()));
        assert!(sb_map[mid] > 0.0 && sb_map.iter().all(|v| v.is_finite()));
        // Total SFR surface density summed over pixels * pix_area must conserve cell sfr_msun_yr = 2.5.
        let pix_area = (2.0 * half / nx as f64).powi(2);
        let total_sfr: f64 = sfr_map.iter().map(|&v| v as f64).sum::<f64>() * pix_area;
        assert!(
            (total_sfr - 2.5).abs() < 0.05,
            "Expected conserved SFR = 2.5 Msun/yr, got {total_sfr}"
        );
        assert_eq!(Fits2DField::Derived(VolumeField::ComptonY).bunit(), "");
        assert_eq!(Fits2DField::Derived(VolumeField::H2).bunit(), "cm^-2");
        assert_eq!(
            Fits2DField::Derived(VolumeField::Sfr).bunit(),
            "Msun yr^-1 kpc^-2"
        );
        assert_eq!(
            Fits2DField::Derived(VolumeField::SbLine(0)).bunit(),
            "erg s^-1 cm^-2 arcsec^-2"
        );

        // 5. Remaining Derived + top-level variants: Xray, Metallicity, Pth, EM, Tcool, Mach, Vx.
        let xray_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Xray,
            FitsProjectionAxis::X,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let z_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Metallicity,
            FitsProjectionAxis::X,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let pth_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Pth),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let em_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::EM),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let tcool_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Tcool),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let mach_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Mach),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        let vx_map = project_snapshot_2d_fits_field(
            &snap,
            Fits2DField::Derived(VolumeField::Vx),
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(xray_map[mid] > 0.0);
        assert!((z_map[mid] - 0.8).abs() < 1e-4);
        let pth_exp = evaluate_cell_linear_snapshot(VolumeField::Pth, &snap, 0, 0.2).log10();
        let em_exp = evaluate_cell_linear_snapshot(VolumeField::EM, &snap, 0, 0.2).log10();
        let tc_exp = evaluate_cell_linear_snapshot(VolumeField::Tcool, &snap, 0, 0.2).log10();
        let mach_exp = evaluate_cell_linear_snapshot(VolumeField::Mach, &snap, 0, 0.2);
        assert!((pth_map[mid] as f64 - pth_exp).abs() < 1e-4);
        assert!((em_map[mid] as f64 - em_exp).abs() < 1e-4);
        assert!((tcool_map[mid] as f64 - tc_exp).abs() < 1e-4);
        assert!((mach_map[mid] as f64 - mach_exp).abs() < 1e-4);
        assert!((vx_map[mid] - 120.0).abs() < 1e-3);

        // 6. Periodic wrapping: cell at x = 99.0 in a periodic box of L = 100.0 wraps to dx = -1.0 around center [0,0,0].
        let periodic_snap = make_uniform_slab_snapshot(&SlabCellSpec {
            pos: [99.0, 0.0, 0.0],
            periodic: true,
            ..base_spec
        });
        let wrapped = project_snapshot_2d_fits_field(
            &periodic_snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(
            wrapped.iter().any(|&v| v > 0.0),
            "Periodic cell at x=99.0 must wrap to dx=-1.0 inside [-20, 20]"
        );

        let mut non_periodic_snap = periodic_snap;
        non_periodic_snap.meta.periodic = false;
        let unwrapped = project_snapshot_2d_fits_field(
            &non_periodic_snap,
            Fits2DField::NH,
            FitsProjectionAxis::Z,
            nx,
            ny,
            half,
            [0.0; 3],
            0.2,
        );
        assert!(
            unwrapped.iter().all(|&v| v == 0.0),
            "Non-periodic cell at x=99.0 must stay outside [-20, 20]"
        );
    }

    #[test]
    fn fits_2d_xray_soft_hard_and_sb_line_slab_tolman_periodic_and_nan_skipping() {
        // 1. Parser, layer_name, and BUNIT contracts
        let f_soft = Fits2DField::from_name("xray_soft").unwrap();
        let f_hard = Fits2DField::from_name("xray_hard").unwrap();
        let f_ovii = Fits2DField::from_name("SB_OVII").unwrap();
        assert_eq!(f_soft, Fits2DField::Xray);
        assert_eq!(f_hard, Fits2DField::XrayHard);
        assert!(matches!(f_ovii, Fits2DField::SbLine(_)));
        assert_eq!(f_soft.bunit(), "erg s^-1 cm^-2 arcmin^-2");
        assert_eq!(f_hard.bunit(), "erg s^-1 cm^-2 arcmin^-2");
        assert_eq!(f_ovii.bunit(), "erg s^-1 cm^-2 arcsec^-2");
        assert_eq!(f_hard.layer_name(), "XrayHard");
        assert!(f_ovii.layer_name().starts_with("SB_OVII"));

        // 2. Closed-form uniform slab at z = 0 and z = 0.5 ((1+z)^-4 Tolman dimming)
        let mut snap = GasSnapshot::generate_synthetic_icm(20 * 20 * 8, 42);
        let nx_cell = 20usize;
        let nz_cell = 8usize;
        let half_xy = 50.0_f64;
        let half_z = 40.0_f64;
        let dx_c = 2.0 * half_xy / nx_cell as f64;
        let dz_c = 2.0 * half_z / nz_cell as f64;
        let vol_c = dx_c * dx_c * dz_c;
        let nh_val = 1.0e-3_f64;
        let ne_val = 1.16e-3_f64;
        let temp_val = 3.5e7_f64;
        let z_val = 0.5_f64;
        let mass_c = (nh_val * crate::xray::M_P_G / crate::xray::X_HYDROGEN)
            * (vol_c * crate::xray::KPC3_TO_CM3)
            / crate::xray::MSUN_G;
        let mut idx = 0usize;
        for ix in 0..nx_cell {
            for iy in 0..nx_cell {
                for iz in 0..nz_cell {
                    snap.x_kpc[idx] = (-half_xy + (ix as f64 + 0.5) * dx_c) as f32;
                    snap.y_kpc[idx] = (-half_xy + (iy as f64 + 0.5) * dx_c) as f32;
                    snap.z_kpc[idx] = (-half_z + (iz as f64 + 0.5) * dz_c) as f32;
                    snap.nh_cm3[idx] = nh_val as f32;
                    snap.ne_cm3[idx] = ne_val as f32;
                    snap.temp_k[idx] = temp_val as f32;
                    snap.metallicity_zsun[idx] = z_val as f32;
                    snap.mass_msun[idx] = mass_c as f32;
                    snap.hsml_kpc[idx] = (1.5 * dx_c) as f32;
                    idx += 1;
                }
            }
        }
        let n_pix = 32usize;
        let mid = 16 * n_pix + 16;
        let length_cm = (2.0 * half_z) * KPC_TO_CM;

        for z_obs in [0.0_f64, 0.5_f64] {
            let tolman = (1.0 + z_obs).powi(-4);
            let xray_pref = tolman / (4.0 * std::f64::consts::PI * ARCMIN2_PER_SR);

            let soft_map = project_snapshot_2d_fits_field(
                &snap,
                Fits2DField::Xray,
                FitsProjectionAxis::Z,
                n_pix,
                n_pix,
                half_xy,
                [0.0, 0.0, 0.0],
                z_obs,
            );
            let expect_soft = ne_val * nh_val * xray_cooling_soft_cgs(temp_val, z_val) * length_cm * xray_pref;
            let got_soft = soft_map[mid] as f64;
            assert!(
                ((got_soft - expect_soft) / expect_soft).abs() < 0.03,
                "Xray soft z={z_obs}: got={got_soft:.4e} expect={expect_soft:.4e}"
            );

            let hard_map = project_snapshot_2d_fits_field(
                &snap,
                Fits2DField::XrayHard,
                FitsProjectionAxis::Z,
                n_pix,
                n_pix,
                half_xy,
                [0.0, 0.0, 0.0],
                z_obs,
            );
            let expect_hard = ne_val * nh_val * xray_cooling_hard_cgs(temp_val, z_val) * length_cm * xray_pref;
            let got_hard = hard_map[mid] as f64;
            assert!(
                ((got_hard - expect_hard) / expect_hard).abs() < 0.03,
                "Xray hard z={z_obs}: got={got_hard:.4e} expect={expect_hard:.4e}"
            );
        }

        // SB_<line> at warm CGM temperature (10^6.3 K for OVII) must export surface brightness (not emissivity)
        let mut warm_snap = snap.clone();
        warm_snap.temp_k.fill(2.0e6);
        let Fits2DField::SbLine(ovii_idx) = f_ovii else { panic!() };
        let sb_z0 = project_snapshot_2d_fits_field(
            &warm_snap,
            f_ovii,
            FitsProjectionAxis::Z,
            n_pix,
            n_pix,
            half_xy,
            [0.0, 0.0, 0.0],
            0.0,
        );
        let sb_z05 = project_snapshot_2d_fits_field(
            &warm_snap,
            f_ovii,
            FitsProjectionAxis::Z,
            n_pix,
            n_pix,
            half_xy,
            [0.0, 0.0, 0.0],
            0.5,
        );
        let eps_ovii = crate::emissivity::emissivity_cgs(
            ovii_idx,
            nh_val.log10(),
            z_val.log10(),
            2.0e6_f64.log10(),
        );
        let expect_sb_z0 = crate::emissivity::surface_brightness_cgs(eps_ovii * length_cm, 0.0);
        let got_sb_z0 = sb_z0[mid] as f64;
        assert!(got_sb_z0 > 0.0, "SB_OVII must not underflow f32, got {got_sb_z0}");
        assert!(
            ((got_sb_z0 - expect_sb_z0) / expect_sb_z0).abs() < 0.03,
            "SB_OVII z=0: got={got_sb_z0:.4e} expect={expect_sb_z0:.4e}"
        );
        let ratio_tolman = (sb_z0[mid] as f64) / (sb_z05[mid] as f64);
        let expect_tolman = 1.5_f64.powi(4);
        assert!(
            ((ratio_tolman - expect_tolman) / expect_tolman).abs() < 1e-4,
            "SB_OVII Tolman ratio: got={ratio_tolman:.5} expect={expect_tolman:.5}"
        );

        // 3. Periodic seam invariance for Xray and SB_OVII
        let box_l = 120.0_f64;
        let shift_periodic = |base: &GasSnapshot, center: [f64; 3]| {
            let mut s = base.clone();
            s.meta.periodic = true;
            s.meta.box_size_kpc = box_l;
            s.meta.center_kpc = center;
            for i in 0..s.len() {
                s.x_kpc[i] = (s.x_kpc[i] as f64 + center[0]).rem_euclid(box_l) as f32;
                s.y_kpc[i] = (s.y_kpc[i] as f64 + center[1]).rem_euclid(box_l) as f32;
                s.z_kpc[i] = (s.z_kpc[i] as f64 + center[2]).rem_euclid(box_l) as f32;
            }
            s
        };
        let p_center = [60.0, 60.0, 60.0];
        let p_seam = [2.0, 118.0, 2.0];
        let s_c = shift_periodic(&snap, p_center);
        let s_s = shift_periodic(&snap, p_seam);
        let m_c = project_snapshot_2d_fits_field(&s_c, Fits2DField::Xray, FitsProjectionAxis::Z, 16, 16, 40.0, p_center, 0.1);
        let m_s = project_snapshot_2d_fits_field(&s_s, Fits2DField::Xray, FitsProjectionAxis::Z, 16, 16, 40.0, p_seam, 0.1);
        for (p, (&a, &b)) in m_c.iter().zip(&m_s).enumerate() {
            assert!(((a - b) as f64).abs() <= 1e-4 * (a as f64).abs().max(1e-30), "periodic Xray pixel {p}: {a} vs {b}");
        }

        // 4. NaN metallicity/temp/nh cells must be skipped in Fits2DField::Xray (no Z=0 bremsstrahlung leak)
        let mut nan_snap = snap.clone();
        nan_snap.metallicity_zsun.fill(f32::NAN);
        let nan_z_map = project_snapshot_2d_fits_field(
            &nan_snap,
            Fits2DField::Xray,
            FitsProjectionAxis::Z,
            16,
            16,
            half_xy,
            [0.0, 0.0, 0.0],
            0.0,
        );
        assert!(
            nan_z_map.iter().all(|&v| v == 0.0),
            "cells with NaN metallicity must be skipped in Fits2DField::Xray"
        );
    }
}
