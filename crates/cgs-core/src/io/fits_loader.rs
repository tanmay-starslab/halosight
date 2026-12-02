//! Zero-dependency pure-Rust FITS 2D/3D/4D datacube header inspector & loader.
//!
//! Supports standard 2880-byte FITS header blocks, `BITPIX = -32 / -64 / 16 / 32 / 8`,
//! `BSCALE`/`BZERO` physical scaling, big-endian IEEE decoding (parallelized with `rayon`),
//! WCS axis metadata (`CRVAL*`, `CDELT*`, `CRPIX*`, `CTYPE*`, `CUNIT*`), and automatic
//! squeezing of degenerate trailing axes (such as `NAXIS4 = 1` Stokes I cubes).

use super::IoError;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, Cursor, Read};
use std::path::Path;

/// Standard FITS logical block size in bytes.
pub const FITS_BLOCK_BYTES: usize = 2880;
/// Standard FITS header card size in bytes.
pub const FITS_CARD_BYTES: usize = 80;
/// Guard against corrupted files lacking an `END` card (1024 blocks = 2.95 MB header max).
const MAX_HEADER_BLOCKS: usize = 1024;
/// Upper bound on FITS pixel payload allocation (512 MiB) to prevent OOM DoS from crafted headers.
pub const MAX_FITS_PAYLOAD_BYTES: u64 = 512 * 1024 * 1024;
/// Upper bound on skipped MEF HDU payload blocks (512 MiB).
const MAX_SKIP_HDU_BLOCKS: usize = (MAX_FITS_PAYLOAD_BYTES as usize) / FITS_BLOCK_BYTES;

fn default_cd_matrix() -> [[f64; 3]; 3] {
    [[1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]]
}

/// Parsed primary-HDU FITS header metadata (zero pixel payload read).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FitsHeader {
    pub naxis: usize,
    pub axes: Vec<usize>,
    /// Effective `[nx, ny, nz]` dimensions after squeezing degenerate trailing axes (`1`)
    /// and promoting 2D images to `nz = 1`.
    pub dims_3d: [usize; 3],
    pub bitpix: i32,
    pub bscale: f64,
    pub bzero: f64,
    #[serde(default)]
    pub blank: Option<i64>,
    pub data_offset_bytes: u64,
    pub data_bytes: u64,
    pub ctype: [String; 3],
    pub cunit: [String; 3],
    pub crval: [f64; 3],
    pub cdelt: [f64; 3],
    pub crpix: [f64; 3],
    /// Full 3x3 WCS linear transformation matrix (`CDi_j` or `CDELTi * PCi_j`), preserving
    /// sky position angle (PA) and non-square spaxel aspect ratios (e.g. Keck/KCWI slicers).
    #[serde(default = "default_cd_matrix")]
    pub cd_matrix: [[f64; 3]; 3],
    #[serde(default)]
    pub extname: String,
    #[serde(default)]
    pub extver: Option<i64>,
    pub unit: String,
    pub object: String,
    pub telescope: String,
    pub rest_freq_hz: Option<f64>,
    #[serde(default)]
    pub rest_wav_m: Option<f64>,
}

impl FitsHeader {
    /// Bytes per pixel from `BITPIX`.
    pub fn bytes_per_pixel(&self) -> Result<usize, IoError> {
        bitpix_bytes(self.bitpix)
    }

    /// Data type label for manifests.
    pub fn dtype_label(&self) -> &'static str {
        match self.bitpix {
            -32 => "f32",
            -64 => "f64",
            16 => "i16",
            32 => "i32",
            64 => "i64",
            8 => "u8",
            _ => "unknown",
        }
    }
}

/// Loaded 3D FITS datacube in native FITS Fortran layout (`x` fastest: `idx = x + nx * (y + ny * z)`).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct FitsCube3D {
    pub nx: usize,
    pub ny: usize,
    pub nz: usize,
    pub data: Vec<f32>,
    pub vmin: f32,
    pub vmax: f32,
    pub finite_count: usize,
    pub ctype: [String; 3],
    pub cunit: [String; 3],
    pub crval: [f64; 3],
    pub cdelt: [f64; 3],
    pub crpix: [f64; 3],
    /// Full 3x3 WCS linear transformation matrix (`CDi_j` or `CDELTi * PCi_j`).
    #[serde(default = "default_cd_matrix")]
    pub cd_matrix: [[f64; 3]; 3],
    pub unit: String,
    pub object: String,
    #[serde(default)]
    pub telescope: String,
    #[serde(default)]
    pub rest_freq_hz: Option<f64>,
    #[serde(default)]
    pub rest_wav_m: Option<f64>,
    /// Optional 1-sigma uncertainty cube from companion `ERR` / `STAT` / `VAR` / `VCUBE` HDU.
    #[serde(default)]
    pub err_data: Option<Vec<f32>>,
    /// Optional data-quality bitmask cube from companion `DQ` / `MASK` / `FLAGS` / `MCUBE` HDU.
    #[serde(default)]
    pub dq_data: Option<Vec<u32>>,
    /// Optional FITS WCS Paper III `-TAB` spectral coordinate lookup table (`WCS-TAB` HDU).
    #[serde(default)]
    pub wcs_tab_wave: Option<Vec<f64>>,
}

impl FitsCube3D {
    /// Sample voxel `(x, y, z)` in FITS Fortran order (`x` fastest).
    #[inline]
    pub fn get(&self, x: usize, y: usize, z: usize) -> Option<f32> {
        if x < self.nx && y < self.ny && z < self.nz {
            Some(self.data[x + self.nx * (y + self.ny * z)])
        } else {
            None
        }
    }

    /// Total number of voxels (`nx * ny * nz`).
    #[inline]
    pub fn voxel_count(&self) -> usize {
        self.nx * self.ny * self.nz
    }

    /// Transform 0-indexed pixel coordinates `(x, y, z)` to world coordinates
    /// `(world0_deg_or_x, world1_deg_or_y, world2_spec)` using the full 3x3 `cd_matrix`
    /// and standard FITS WCS Paper II gnomonic (`-TAN`) or orthographic (`-SIN`) sky projection.
    pub fn pixel_to_world(&self, x: f64, y: f64, z: f64) -> (f64, f64, f64) {
        // FITS CRPIX is 1-indexed
        let dx = (x + 1.0) - self.crpix[0];
        let dy = (y + 1.0) - self.crpix[1];
        let dz = (z + 1.0) - self.crpix[2];

        let xi = self.cd_matrix[0][0] * dx + self.cd_matrix[0][1] * dy + self.cd_matrix[0][2] * dz;
        let eta = self.cd_matrix[1][0] * dx + self.cd_matrix[1][1] * dy + self.cd_matrix[1][2] * dz;
        let spec = if let Some(ref tab) = self.wcs_tab_wave {
            if !tab.is_empty() {
                let idx = z.round().clamp(0.0, (tab.len() - 1) as f64) as usize;
                tab[idx]
            } else {
                self.crval[2]
                    + self.cd_matrix[2][0] * dx
                    + self.cd_matrix[2][1] * dy
                    + self.cd_matrix[2][2] * dz
            }
        } else {
            self.crval[2]
                + self.cd_matrix[2][0] * dx
                + self.cd_matrix[2][1] * dy
                + self.cd_matrix[2][2] * dz
        };

        let c0 = self.ctype[0].to_ascii_uppercase();
        let c1 = self.ctype[1].to_ascii_uppercase();
        let is_tan = c0.ends_with("-TAN") || c1.ends_with("-TAN");
        let is_sin = c0.ends_with("-SIN") || c1.ends_with("-SIN");

        if is_tan || is_sin {
            let alpha0 = self.crval[0].to_radians();
            let delta0 = self.crval[1].to_radians();
            let xi_r = xi.to_radians();
            let eta_r = eta.to_radians();
            let rho = (xi_r * xi_r + eta_r * eta_r).sqrt();
            if rho < 1e-15 {
                return (self.crval[0], self.crval[1], spec);
            }
            let c_ang = if is_tan {
                rho.atan()
            } else {
                rho.min(1.0).asin()
            };
            let (sin_c, cos_c) = c_ang.sin_cos();
            let (sin_d0, cos_d0) = delta0.sin_cos();
            let sin_d = (cos_c * sin_d0 + (eta_r * sin_c * cos_d0) / rho).clamp(-1.0, 1.0);
            let delta = sin_d.asin();
            let alpha = alpha0
                + (xi_r * sin_c).atan2(rho * cos_d0 * cos_c - eta_r * sin_d0 * sin_c);
            let ra_deg = alpha.to_degrees().rem_euclid(360.0);
            let dec_deg = delta.to_degrees();
            (ra_deg, dec_deg, spec)
        } else {
            (self.crval[0] + xi, self.crval[1] + eta, spec)
        }
    }
}

fn bitpix_bytes(bitpix: i32) -> Result<usize, IoError> {
    match bitpix {
        8 => Ok(1),
        16 => Ok(2),
        32 | -32 => Ok(4),
        64 | -64 => Ok(8),
        other => Err(IoError::InvalidFits(format!(
            "unsupported BITPIX={other} (expected -32, -64, 8, 16, 32, or 64)"
        ))),
    }
}

/// Parse a FITS card value field (bytes 10..80), handling single-quoted strings
/// (including embedded `/` and `''` escaped quotes) and unquoted numeric/logical values.
fn parse_fits_value(raw: &str) -> String {
    let trimmed = raw.trim_start();
    if let Some(after_open) = trimmed.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = after_open.chars().peekable();
        while let Some(c) = chars.next() {
            if c == '\'' {
                if chars.peek() == Some(&'\'') {
                    chars.next();
                    out.push('\'');
                } else {
                    break;
                }
            } else {
                out.push(c);
            }
        }
        return out.trim().to_string();
    }

    // Unquoted value: strip trailing `/ comment`
    let before_comment = match trimmed.find('/') {
        Some(pos) => &trimmed[..pos],
        None => trimmed,
    };
    before_comment.trim().to_string()
}

fn parse_fits_f64(raw: &str) -> Option<f64> {
    let s = parse_fits_value(raw);
    if s.is_empty() {
        return None;
    }
    if let Ok(v) = s.parse::<f64>() {
        return v.is_finite().then_some(v);
    }
    // Support legacy Fortran 'D' exponents (e.g. 1.25D-03)
    s.replace(['D', 'd'], "E")
        .parse::<f64>()
        .ok()
        .filter(|v| v.is_finite())
}

fn parse_fits_i64(raw: &str) -> Option<i64> {
    let s = parse_fits_value(raw);
    s.parse::<i64>().ok()
}

/// Inspect a FITS file's primary header in `< 2 ms` without reading any pixel data.
pub fn inspect_fits_header(path: &Path) -> Result<FitsHeader, IoError> {
    let file = File::open(path)?;
    let mut reader = BufReader::with_capacity(FITS_BLOCK_BYTES * 2, file);
    parse_fits_header_from_reader(&mut reader)
}

const MAX_MEF_HDUS: usize = 64;
/// FITS Standard §4.4.1.1 permits `NAXIS` in `0..=999`.
const MAX_FITS_NAXIS: usize = 999;

/// Parse a 2-index FITS matrix keyword suffix like `"1_2"` -> `(0, 1)` for axes `1..=4`.
fn parse_matrix_indices(suffix: &str) -> Option<(usize, usize)> {
    let (i_str, j_str) = suffix.split_once('_')?;
    let i = i_str.parse::<usize>().ok()?;
    let j = j_str.parse::<usize>().ok()?;
    if (1..=4).contains(&i) && (1..=4).contains(&j) {
        Some((i - 1, j - 1))
    } else {
        None
    }
}

struct RawHduHeader {
    simple_ok: bool,
    xtension: Option<String>,
    extname: String,
    extver: Option<i64>,
    bitpix: Option<i32>,
    naxis: Option<usize>,
    axis_lens: Vec<usize>,
    pcount: u64,
    gcount: u64,
    bscale: f64,
    bzero: f64,
    blank: Option<i64>,
    ctype: [String; 4],
    cunit: [String; 4],
    crval: [f64; 4],
    cdelt: [f64; 4],
    cdelt_seen: [bool; 4],
    cd_matrix: [[Option<f64>; 4]; 4],
    pc_matrix: [[Option<f64>; 4]; 4],
    crpix: [f64; 4],
    unit: String,
    object: String,
    telescope: String,
    rest_freq_hz: Option<f64>,
    rest_wav_m: Option<f64>,
    tform: Vec<String>,
    header_blocks: usize,
}

fn read_raw_hdu_header<R: Read>(
    reader: &mut R,
    is_primary: bool,
) -> Result<Option<RawHduHeader>, IoError> {
    let mut simple_ok = false;
    let mut xtension: Option<String> = None;
    let mut extname = String::new();
    let mut extver: Option<i64> = None;
    let mut bitpix: Option<i32> = None;
    let mut naxis: Option<usize> = None;
    let mut axis_lens: Vec<usize> = Vec::new();
    let mut pcount = 0u64;
    let mut gcount = 1u64;
    let mut bscale = 1.0f64;
    let mut bzero = 0.0f64;
    let mut blank: Option<i64> = None;

    let mut ctype = [String::new(), String::new(), String::new(), String::new()];
    let mut cunit = [String::new(), String::new(), String::new(), String::new()];
    let mut crval = [0.0f64; 4];
    let mut cdelt = [1.0f64; 4];
    let mut cdelt_seen = [false; 4];
    let mut cd_matrix = [[None::<f64>; 4]; 4];
    let mut pc_matrix = [[None::<f64>; 4]; 4];
    let mut crpix = [1.0f64; 4];

    let mut unit = String::new();
    let mut object = String::new();
    let mut telescope = String::new();
    let mut rest_freq_hz: Option<f64> = None;
    let mut rest_wav_m: Option<f64> = None;
    let mut tform: Vec<String> = Vec::new();

    let mut block = [0u8; FITS_BLOCK_BYTES];
    let mut blocks_read = 0usize;
    let mut found_end = false;

    while blocks_read < MAX_HEADER_BLOCKS {
        match reader.read_exact(&mut block) {
            Ok(()) => {}
            Err(e) if e.kind() == std::io::ErrorKind::UnexpectedEof => {
                if !is_primary && blocks_read == 0 {
                    return Ok(None);
                }
                return Err(IoError::InvalidFits(
                    "unexpected EOF while reading FITS header blocks".into(),
                ));
            }
            Err(e) => return Err(IoError::Io(e)),
        }
        blocks_read += 1;

        for card_idx in 0..(FITS_BLOCK_BYTES / FITS_CARD_BYTES) {
            let start = card_idx * FITS_CARD_BYTES;
            let card_bytes = &block[start..start + FITS_CARD_BYTES];
            let trimmed_len = card_bytes
                .iter()
                .rposition(|&b| b != 0)
                .map_or(0, |idx| idx + 1);
            let card_bytes = &card_bytes[..trimmed_len];
            if card_bytes.len() < 3 {
                continue;
            }

            let key_bytes = &card_bytes[..8.min(card_bytes.len())];
            let Ok(key_raw) = std::str::from_utf8(key_bytes) else {
                continue;
            };
            let key = key_raw.trim();
            let has_value_indicator =
                card_bytes.len() >= 10 && &card_bytes[8..10] == b"= ";
            if key == "END" && !has_value_indicator {
                found_end = true;
                break;
            }

            if !has_value_indicator {
                continue;
            }
            let Ok(val_slice) = std::str::from_utf8(&card_bytes[10..]) else {
                continue;
            };

            match key {
                "SIMPLE" => {
                    simple_ok = parse_fits_value(val_slice) == "T";
                }
                "XTENSION" => {
                    xtension = Some(parse_fits_value(val_slice));
                }
                "EXTNAME" => {
                    extname = parse_fits_value(val_slice);
                }
                "EXTVER" => {
                    extver = parse_fits_i64(val_slice);
                }
                "BITPIX" => {
                    bitpix = parse_fits_i64(val_slice).and_then(|v| i32::try_from(v).ok());
                }
                "NAXIS" => {
                    if let Some(n) = parse_fits_i64(val_slice) {
                        if n >= 0 {
                            naxis = Some(n as usize);
                        }
                    }
                }
                "PCOUNT" => {
                    if let Some(v) = parse_fits_i64(val_slice) {
                        if v >= 0 {
                            pcount = v as u64;
                        }
                    }
                }
                "GCOUNT" => {
                    if let Some(v) = parse_fits_i64(val_slice) {
                        if v >= 1 {
                            gcount = v as u64;
                        }
                    }
                }
                "BSCALE" => {
                    if let Some(v) = parse_fits_f64(val_slice) {
                        bscale = v;
                    }
                }
                "BZERO" => {
                    if let Some(v) = parse_fits_f64(val_slice) {
                        bzero = v;
                    }
                }
                "BLANK" => {
                    blank = parse_fits_i64(val_slice);
                }
                "BUNIT" => {
                    unit = parse_fits_value(val_slice);
                }
                "OBJECT" => {
                    object = parse_fits_value(val_slice);
                }
                "TELESCOP" => {
                    telescope = parse_fits_value(val_slice);
                }
                "RESTFRQ" | "RESTFREQ" => {
                    rest_freq_hz = parse_fits_f64(val_slice);
                }
                "RESTWAV" | "RESTWAVE" => {
                    rest_wav_m = parse_fits_f64(val_slice);
                }
                _ => {
                    if let Some(rest) = key.strip_prefix("NAXIS") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_NAXIS).contains(&idx) {
                                if let Some(v) = parse_fits_i64(val_slice) {
                                    if v >= 0 {
                                        if axis_lens.len() < idx {
                                            axis_lens.resize(idx, 0);
                                        }
                                        axis_lens[idx - 1] = v as usize;
                                    }
                                }
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("CD") {
                        if let Some((i, j)) = parse_matrix_indices(rest) {
                            cd_matrix[i][j] = parse_fits_f64(val_slice);
                        } else if let Some(rest) = key.strip_prefix("CDELT") {
                            if let Ok(idx) = rest.parse::<usize>() {
                                if (1..=4).contains(&idx) {
                                    if let Some(v) = parse_fits_f64(val_slice) {
                                        cdelt[idx - 1] = v;
                                        cdelt_seen[idx - 1] = true;
                                    }
                                }
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("PC") {
                        if let Some((i, j)) = parse_matrix_indices(rest) {
                            pc_matrix[i][j] = parse_fits_f64(val_slice);
                        }
                    } else if let Some(rest) = key.strip_prefix("CTYPE") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=4).contains(&idx) {
                                ctype[idx - 1] = parse_fits_value(val_slice);
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("CUNIT") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=4).contains(&idx) {
                                cunit[idx - 1] = parse_fits_value(val_slice);
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("CRVAL") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=4).contains(&idx) {
                                if let Some(v) = parse_fits_f64(val_slice) {
                                    crval[idx - 1] = v;
                                }
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("CRPIX") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=4).contains(&idx) {
                                if let Some(v) = parse_fits_f64(val_slice) {
                                    crpix[idx - 1] = v;
                                }
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("TFORM") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=64).contains(&idx) {
                                if tform.len() < idx {
                                    tform.resize(idx, String::new());
                                }
                                tform[idx - 1] = parse_fits_value(val_slice).to_ascii_uppercase();
                            }
                        }
                    }
                }
            }
        }

        if found_end {
            break;
        }
    }

    if !found_end {
        return Err(IoError::InvalidFits(
            "FITS header END card not found within header limit".into(),
        ));
    }

    Ok(Some(RawHduHeader {
        simple_ok,
        xtension,
        extname,
        extver,
        bitpix,
        naxis,
        axis_lens,
        pcount,
        gcount,
        bscale,
        bzero,
        blank,
        ctype,
        cunit,
        crval,
        cdelt,
        cdelt_seen,
        cd_matrix,
        pc_matrix,
        crpix,
        unit,
        object,
        telescope,
        rest_freq_hz,
        rest_wav_m,
        tform,
        header_blocks: blocks_read,
    }))
}

fn skip_hdu_payload<R: Read>(reader: &mut R, raw: &RawHduHeader) -> Result<usize, IoError> {
    let bitpix = raw
        .bitpix
        .ok_or_else(|| IoError::InvalidFits("FITS skipped HDU missing BITPIX keyword".into()))?;
    let elem_bytes = bitpix_bytes(bitpix)? as u64;
    let naxis = raw.naxis.unwrap_or(0);
    if naxis > MAX_FITS_NAXIS {
        return Err(IoError::InvalidFits(format!(
            "FITS skipped HDU NAXIS={naxis} exceeds maximum allowed ({MAX_FITS_NAXIS})"
        )));
    }
    let mut payload_elems = if naxis == 0 { 0u64 } else { 1u64 };
    for ax in 0..naxis {
        let dim = raw.axis_lens.get(ax).copied().unwrap_or(0);
        payload_elems = payload_elems
            .checked_mul(dim as u64)
            .ok_or_else(|| IoError::InvalidFits("FITS skipped HDU axis dimensions overflow".into()))?;
    }
    let raw_bytes = payload_elems
        .checked_add(raw.pcount)
        .and_then(|v| v.checked_mul(raw.gcount.max(1)))
        .and_then(|v| v.checked_mul(elem_bytes))
        .ok_or_else(|| IoError::InvalidFits("FITS skipped HDU byte size overflow".into()))?;
    let padded_blocks = usize::try_from(raw_bytes.div_ceil(FITS_BLOCK_BYTES as u64))
        .map_err(|_| IoError::InvalidFits("FITS skipped HDU payload exceeds addressable blocks".into()))?;
    if padded_blocks > MAX_SKIP_HDU_BLOCKS {
        return Err(IoError::InvalidFits(format!(
            "FITS skipped HDU payload ({raw_bytes} bytes) exceeds maximum allowed skip size ({MAX_FITS_PAYLOAD_BYTES} bytes)"
        )));
    }
    let mut scratch = [0u8; FITS_BLOCK_BYTES];
    for _ in 0..padded_blocks {
        reader.read_exact(&mut scratch).map_err(|e| {
            if e.kind() == std::io::ErrorKind::UnexpectedEof {
                IoError::InvalidFits("unexpected EOF while skipping FITS extension payload".into())
            } else {
                IoError::Io(e)
            }
        })?;
    }
    Ok(padded_blocks)
}

fn finalize_image_hdu(
    mut raw: RawHduHeader,
    total_blocks_read: usize,
) -> Result<FitsHeader, IoError> {
    let bitpix = raw
        .bitpix
        .ok_or_else(|| IoError::InvalidFits("missing BITPIX keyword".into()))?;
    let bpp = bitpix_bytes(bitpix)?;
    let naxis = raw
        .naxis
        .ok_or_else(|| IoError::InvalidFits("missing NAXIS keyword".into()))?;

    if !(2..=4).contains(&naxis) {
        return Err(IoError::InvalidFits(format!(
            "unsupported NAXIS={naxis} (expected 2D, 3D, or 4D cube)"
        )));
    }

    let axes: Vec<usize> = (0..naxis)
        .map(|ax| raw.axis_lens.get(ax).copied().unwrap_or(0))
        .collect();
    if axes.contains(&0) {
        return Err(IoError::InvalidFits(format!(
            "zero-length axis in FITS dimensions: {axes:?}"
        )));
    }

    // Squeeze degenerate axes (len == 1) when reducing 4D -> 3D, preferring trailing
    // degenerate axes first (e.g. NAXIS4 == 1) and also supporting [RA, DEC, STOKES=1, FREQ].
    let mut kept_axes: Vec<usize> = (0..naxis).collect();
    while kept_axes.len() > 3 {
        if let Some(pos) = kept_axes.iter().rposition(|&ax| axes[ax] == 1) {
            kept_axes.remove(pos);
        } else {
            return Err(IoError::InvalidFits(format!(
                "non-degenerate 4D cube with axes {axes:?} is not directly squeezable to 3D"
            )));
        }
    }

    let dims_3d = match kept_axes.len() {
        2 => [axes[kept_axes[0]], axes[kept_axes[1]], 1],
        3 => [axes[kept_axes[0]], axes[kept_axes[1]], axes[kept_axes[2]]],
        _ => unreachable!(),
    };

    let total_voxels = dims_3d[0]
        .checked_mul(dims_3d[1])
        .and_then(|v| v.checked_mul(dims_3d[2]))
        .ok_or_else(|| IoError::InvalidFits("FITS dimensions overflow usize".into()))?;
    let data_bytes = (total_voxels as u64)
        .checked_mul(bpp as u64)
        .ok_or_else(|| IoError::InvalidFits("FITS data byte size overflow".into()))?;

    // Resolve full 4x4 linear transformation matrix (`CDi_j` or `CDELTi * PCi_j`) using
    // the original header `CDELTi` values. Per FITS WCS Paper I, explicit `CDi_j` keywords
    // take precedence over `CDELT`/`PC` even when legacy `CDELTj` cards are also present.
    let orig_cdelt = raw.cdelt;
    let has_any_pc = raw
        .pc_matrix
        .iter()
        .any(|row| row.iter().any(Option::is_some));
    let mut full_cd = [[0.0f64; 4]; 4];
    for i in 0..4 {
        let has_cd_row = (0..4).any(|j| raw.cd_matrix[i][j].is_some());
        for j in 0..4 {
            let has_cd_col = (0..4).any(|r| raw.cd_matrix[r][j].is_some());
            if has_cd_row || has_cd_col {
                full_cd[i][j] = raw.cd_matrix[i][j].unwrap_or(0.0);
            } else if has_any_pc {
                let pc_ij = raw.pc_matrix[i][j].unwrap_or(if i == j { 1.0 } else { 0.0 });
                full_cd[i][j] = orig_cdelt[i] * pc_ij;
            } else {
                full_cd[i][j] = if i == j { orig_cdelt[i] } else { 0.0 };
            }
        }
    }

    // Resolve effective per-axis pixel scale (`cdelt`) from the resolved transformation matrix,
    // accounting for `CDi_j` (including off-diagonal rotation terms) and `PCi_j` + `CDELTi`.
    let mut effective_cdelt = orig_cdelt;
    for j in 0..4 {
        let has_cd_col = (0..4).any(|i| raw.cd_matrix[i][j].is_some());
        if has_cd_col {
            let sum_sq: f64 = (0..4).map(|i| full_cd[i][j] * full_cd[i][j]).sum();
            let norm = sum_sq.sqrt();
            if norm > 0.0 {
                let sign = match raw.cd_matrix[j][j] {
                    Some(d) if d < 0.0 => -1.0,
                    _ => 1.0,
                };
                effective_cdelt[j] = sign * norm;
            } else {
                effective_cdelt[j] = 0.0;
            }
        } else if raw.cdelt_seen[j] && has_any_pc {
            let sum_sq: f64 = (0..4).map(|i| full_cd[i][j] * full_cd[i][j]).sum();
            let norm = sum_sq.sqrt();
            if norm > 0.0 {
                let diag_pc = raw.pc_matrix[j][j].unwrap_or(1.0);
                let sign = if orig_cdelt[j] * diag_pc < 0.0 {
                    -1.0
                } else {
                    1.0
                };
                effective_cdelt[j] = sign * norm;
            }
        }
    }
    raw.cdelt = effective_cdelt;

    let mut ctype = [String::new(), String::new(), String::new()];
    let mut cunit = [String::new(), String::new(), String::new()];
    let mut crval = [0.0f64; 3];
    let mut cdelt = [1.0f64; 3];
    let mut crpix = [1.0f64; 3];
    let mut cd_matrix_3 = [[0.0f64; 3]; 3];
    cd_matrix_3[0][0] = 1.0;
    cd_matrix_3[1][1] = 1.0;
    cd_matrix_3[2][2] = 1.0;
    for (out_idx, &src_ax) in kept_axes.iter().enumerate() {
        ctype[out_idx] = raw.ctype[src_ax].clone();
        cunit[out_idx] = raw.cunit[src_ax].clone();
        crval[out_idx] = raw.crval[src_ax];
        cdelt[out_idx] = raw.cdelt[src_ax];
        crpix[out_idx] = raw.crpix[src_ax];
        for (out_j, &src_j) in kept_axes.iter().enumerate() {
            cd_matrix_3[out_idx][out_j] = full_cd[src_ax][src_j];
        }
    }

    let data_offset_bytes = (total_blocks_read as u64)
        .checked_mul(FITS_BLOCK_BYTES as u64)
        .ok_or_else(|| IoError::InvalidFits("FITS data offset overflow".into()))?;

    Ok(FitsHeader {
        naxis,
        axes,
        dims_3d,
        bitpix,
        bscale: raw.bscale,
        bzero: raw.bzero,
        blank: raw.blank,
        data_offset_bytes,
        data_bytes,
        ctype,
        cunit,
        crval,
        cdelt,
        crpix,
        cd_matrix: cd_matrix_3,
        extname: raw.extname,
        extver: raw.extver,
        unit: raw.unit,
        object: raw.object,
        telescope: raw.telescope,
        rest_freq_hz: raw.rest_freq_hz,
        rest_wav_m: raw.rest_wav_m,
    })
}

/// Parse a FITS primary (or Multi-Extension FITS `IMAGE`) header from any `Read` stream,
/// stopping right at the 2880-byte block boundary immediately preceding the pixel data payload.
pub fn parse_fits_header_from_reader<R: Read>(reader: &mut R) -> Result<FitsHeader, IoError> {
    let primary = read_raw_hdu_header(reader, true)?
        .ok_or_else(|| IoError::InvalidFits("unexpected EOF while reading FITS primary header".into()))?;
    if !primary.simple_ok {
        return Err(IoError::InvalidFits(
            "FITS primary HDU missing SIMPLE = T".into(),
        ));
    }

    let mut total_blocks_read = primary.header_blocks;
    let primary_naxis = primary
        .naxis
        .ok_or_else(|| IoError::InvalidFits("missing NAXIS keyword".into()))?;

    if primary_naxis == 0 {
        let primary_object = primary.object.clone();
        let primary_telescope = primary.telescope.clone();
        let primary_rest_freq_hz = primary.rest_freq_hz;
        let primary_rest_wav_m = primary.rest_wav_m;

        total_blocks_read += skip_hdu_payload(reader, &primary)?;

        for _ in 0..MAX_MEF_HDUS {
            let Some(mut ext) = read_raw_hdu_header(reader, false)? else {
                break;
            };
            total_blocks_read += ext.header_blocks;
            let is_image = ext
                .xtension
                .as_deref()
                .is_some_and(|x| x.trim().eq_ignore_ascii_case("IMAGE"));
            let ext_naxis = ext.naxis.unwrap_or(0);
            let ext_name_u = ext.extname.trim().to_ascii_uppercase();
            let is_non_science_ext = matches!(
                ext_name_u.as_str(),
                "ERR" | "STAT" | "VAR" | "VCUBE" | "DQ" | "MASK" | "FLAGS" | "MCUBE" | "WMAP" | "CON" | "WEIGHT"
            );
            if is_image && (2..=4).contains(&ext_naxis) && !is_non_science_ext {
                if ext.object.is_empty() {
                    ext.object = primary_object;
                }
                if ext.telescope.is_empty() {
                    ext.telescope = primary_telescope;
                }
                if ext.rest_freq_hz.is_none() {
                    ext.rest_freq_hz = primary_rest_freq_hz;
                }
                if ext.rest_wav_m.is_none() {
                    ext.rest_wav_m = primary_rest_wav_m;
                }
                return finalize_image_hdu(ext, total_blocks_read);
            }
            total_blocks_read += skip_hdu_payload(reader, &ext)?;
        }

        return Err(IoError::InvalidFits(
            "FITS primary HDU has NAXIS=0 and no subsequent 2D-4D IMAGE HDU was found".into(),
        ));
    }

    finalize_image_hdu(primary, total_blocks_read)
}

/// Load a full 2D/3D/4D (with degenerate `NAXIS4=1`) FITS cube from disk into `FitsCube3D`.
pub fn load_fits_cube(path: &Path) -> Result<FitsCube3D, IoError> {
    let file = File::open(path)?;
    let known_total_bytes = file.metadata().ok().map(|m| m.len());
    let mut reader = BufReader::with_capacity(1 << 20, file);
    load_fits_cube_from_reader(&mut reader, known_total_bytes)
}

/// Parse a FITS cube directly from an in-memory byte slice.
pub fn parse_fits_cube_from_bytes(bytes: &[u8]) -> Result<FitsCube3D, IoError> {
    let mut cursor = Cursor::new(bytes);
    load_fits_cube_from_reader(&mut cursor, Some(bytes.len() as u64))
}

fn load_fits_cube_from_reader<R: Read>(
    reader: &mut R,
    known_total_bytes: Option<u64>,
) -> Result<FitsCube3D, IoError> {
    let hdr = parse_fits_header_from_reader(reader)?;
    if hdr.data_bytes > MAX_FITS_PAYLOAD_BYTES {
        return Err(IoError::InvalidFits(format!(
            "FITS payload size ({} bytes) exceeds maximum allowed ({MAX_FITS_PAYLOAD_BYTES} bytes)",
            hdr.data_bytes
        )));
    }
    let data_len = usize::try_from(hdr.data_bytes)
        .map_err(|_| IoError::InvalidFits("FITS payload exceeds addressable memory".into()))?;

    let bpp = hdr.bytes_per_pixel()?;
    let total_voxels = data_len / bpp;
    let scale_identity = (hdr.bscale - 1.0).abs() <= f64::EPSILON && hdr.bzero == 0.0;
    let bscale = hdr.bscale;
    let bzero = hdr.bzero;
    let blank = hdr.blank;

    // Stream-decode payload in bounded 1 MiB chunks directly into `Vec<f32>`.
    // When the backing file/slice length is known to cover the full payload, pre-allocate
    // `total_voxels` once to eliminate exponential Vec doubling (3x peak RAM).
    const STREAM_CHUNK_BYTES: usize = 1 << 20; // divisible by all valid bpp (1, 2, 4, 8)
    let mut chunk_buf = vec![0u8; data_len.min(STREAM_CHUNK_BYTES)];
    let payload_verified = known_total_bytes.is_some_and(|total| {
        hdr.data_offset_bytes
            .checked_add(hdr.data_bytes)
            .is_some_and(|req| total >= req)
    });
    let initial_cap = if payload_verified {
        total_voxels
    } else {
        total_voxels.min(STREAM_CHUNK_BYTES / bpp)
    };
    let mut data: Vec<f32> = Vec::with_capacity(initial_cap);
    let mut bytes_read = 0usize;
    let mut vmin = f32::INFINITY;
    let mut vmax = f32::NEG_INFINITY;
    let mut finite_count = 0usize;

    while bytes_read < data_len {
        let to_read = (data_len - bytes_read).min(chunk_buf.len());
        let mut filled = 0usize;
        while filled < to_read {
            match reader.read(&mut chunk_buf[filled..to_read]) {
                Ok(0) => {
                    return Err(IoError::InvalidFits(format!(
                        "truncated FITS data payload: expected {data_len} bytes, got {}",
                        bytes_read + filled
                    )));
                }
                Ok(n) => filled += n,
                Err(e) if e.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(IoError::Io(e)),
            }
        }
        bytes_read += filled;
        let slice = &chunk_buf[..filled];
        let chunk_start = data.len();

        match hdr.bitpix {
            -32 => data.par_extend(slice.par_chunks_exact(4).map(|c| {
                let v = f32::from_be_bytes([c[0], c[1], c[2], c[3]]);
                if scale_identity {
                    v
                } else {
                    ((v as f64) * bscale + bzero) as f32
                }
            })),
            -64 => data.par_extend(slice.par_chunks_exact(8).map(|c| {
                let v = f64::from_be_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
                if scale_identity {
                    v as f32
                } else {
                    (v * bscale + bzero) as f32
                }
            })),
            16 => data.par_extend(slice.par_chunks_exact(2).map(|c| {
                let raw = i16::from_be_bytes([c[0], c[1]]);
                if blank == Some(raw as i64) {
                    f32::NAN
                } else {
                    ((raw as f64) * bscale + bzero) as f32
                }
            })),
            32 => data.par_extend(slice.par_chunks_exact(4).map(|c| {
                let raw = i32::from_be_bytes([c[0], c[1], c[2], c[3]]);
                if blank == Some(raw as i64) {
                    f32::NAN
                } else {
                    ((raw as f64) * bscale + bzero) as f32
                }
            })),
            64 => data.par_extend(slice.par_chunks_exact(8).map(|c| {
                let raw = i64::from_be_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]);
                if blank == Some(raw) {
                    f32::NAN
                } else {
                    ((raw as f64) * bscale + bzero) as f32
                }
            })),
            8 => data.par_extend(slice.par_iter().map(|&b| {
                if blank == Some(b as i64) {
                    f32::NAN
                } else {
                    ((b as f64) * bscale + bzero) as f32
                }
            })),
            other => {
                return Err(IoError::InvalidFits(format!(
                    "unsupported BITPIX={other}"
                )));
            }
        }

        // Fuse min/max/finite reduction while the 1 MiB chunk is still hot in L2/L3 cache.
        let (c_min, c_max, c_cnt) = data[chunk_start..]
            .par_iter()
            .fold(
                || (f32::INFINITY, f32::NEG_INFINITY, 0usize),
                |(mn, mx, cnt), &v| {
                    if v.is_finite() {
                        (mn.min(v), mx.max(v), cnt + 1)
                    } else {
                        (mn, mx, cnt)
                    }
                },
            )
            .reduce(
                || (f32::INFINITY, f32::NEG_INFINITY, 0usize),
                |(mn1, mx1, c1), (mn2, mx2, c2)| (mn1.min(mn2), mx1.max(mx2), c1 + c2),
            );
        vmin = vmin.min(c_min);
        vmax = vmax.max(c_max);
        finite_count += c_cnt;
    }

    let (vmin, vmax) = if finite_count > 0 {
        (vmin, vmax)
    } else {
        (0.0, 0.0)
    };

    // Advance past trailing FITS 2880-byte block padding of the science HDU so we can inspect
    // companion MEF extensions (`ERR`/`STAT`/`VAR`, `DQ`/`MASK`/`FLAGS`, `WCS-TAB`).
    let pad_rem = data_len % FITS_BLOCK_BYTES;
    let mut err_data: Option<Vec<f32>> = None;
    let mut dq_data: Option<Vec<u32>> = None;
    let mut wcs_tab_wave: Option<Vec<f64>> = None;
    let can_scan_mef = if pad_rem > 0 {
        let mut pad_buf = vec![0u8; FITS_BLOCK_BYTES - pad_rem];
        reader.read_exact(&mut pad_buf).is_ok()
    } else {
        true
    };

    if can_scan_mef {
        for _ in 0..MAX_MEF_HDUS {
            let Ok(Some(ext)) = read_raw_hdu_header(reader, false) else {
                break;
            };
            let ext_name_u = ext.extname.trim().to_ascii_uppercase();
            let is_image = ext
                .xtension
                .as_deref()
                .is_some_and(|x| x.trim().eq_ignore_ascii_case("IMAGE"));
            let is_bintable = ext
                .xtension
                .as_deref()
                .is_some_and(|x| x.trim().eq_ignore_ascii_case("BINTABLE"));

            let is_err_ext = matches!(ext_name_u.as_str(), "ERR" | "STAT" | "VAR" | "VCUBE");
            let is_dq_ext = matches!(ext_name_u.as_str(), "DQ" | "MASK" | "FLAGS" | "MCUBE");
            let is_wcstab = ext_name_u == "WCS-TAB" || ext_name_u.contains("WCS-TAB");

            if is_image && (is_err_ext || is_dq_ext) {
                let ext_bp = ext.bitpix.unwrap_or(0);
                let ext_bpp = bitpix_bytes(ext_bp).unwrap_or(0);
                let mut ext_elems = if ext.naxis.unwrap_or(0) == 0 { 0usize } else { 1usize };
                for &l in &ext.axis_lens {
                    ext_elems = ext_elems.saturating_mul(l);
                }
                let ext_bytes = ext_elems.saturating_mul(ext_bpp);
                if ext_elems == total_voxels
                    && ext_bytes > 0
                    && (ext_bytes as u64) <= MAX_FITS_PAYLOAD_BYTES
                {
                    let mut raw_buf = vec![0u8; ext_bytes];
                    if reader.read_exact(&mut raw_buf).is_ok() {
                        let rem = ext_bytes % FITS_BLOCK_BYTES;
                        if rem > 0 {
                            let mut pad = vec![0u8; FITS_BLOCK_BYTES - rem];
                            let _ = reader.read_exact(&mut pad);
                        }
                        let bsc = ext.bscale;
                        let bzr = ext.bzero;
                        if is_err_ext && err_data.is_none() {
                            let is_variance = matches!(ext_name_u.as_str(), "STAT" | "VAR" | "VCUBE")
                                || ext.unit.contains("**2")
                                || ext.unit.contains("^2");
                            let decoded: Vec<f32> = match ext_bp {
                                -32 => raw_buf
                                    .par_chunks_exact(4)
                                    .map(|c| {
                                        let v = (f32::from_be_bytes([c[0], c[1], c[2], c[3]]) as f64) * bsc + bzr;
                                        if is_variance { v.max(0.0).sqrt() as f32 } else { v as f32 }
                                    })
                                    .collect(),
                                -64 => raw_buf
                                    .par_chunks_exact(8)
                                    .map(|c| {
                                        let v = f64::from_be_bytes([c[0], c[1], c[2], c[3], c[4], c[5], c[6], c[7]]) * bsc + bzr;
                                        if is_variance { v.max(0.0).sqrt() as f32 } else { v as f32 }
                                    })
                                    .collect(),
                                _ => Vec::new(),
                            };
                            if decoded.len() == total_voxels {
                                err_data = Some(decoded);
                            }
                        } else if is_dq_ext && dq_data.is_none() {
                            let decoded: Vec<u32> = match ext_bp {
                                8 => raw_buf
                                    .iter()
                                    .map(|&b| ((b as f64) * bsc + bzr).max(0.0) as u32)
                                    .collect(),
                                16 => raw_buf
                                    .as_chunks::<2>()
                                    .0
                                    .iter()
                                    .map(|c| ((i16::from_be_bytes(*c) as f64) * bsc + bzr).max(0.0) as u32)
                                    .collect(),
                                32 => raw_buf
                                    .as_chunks::<4>()
                                    .0
                                    .iter()
                                    .map(|c| ((i32::from_be_bytes(*c) as f64) * bsc + bzr).max(0.0) as u32)
                                    .collect(),
                                _ => Vec::new(),
                            };
                            if decoded.len() == total_voxels {
                                dq_data = Some(decoded);
                            }
                        }
                        continue;
                    } else {
                        break;
                    }
                }
            } else if is_bintable && is_wcstab && wcs_tab_wave.is_none() {
                let row_bytes = ext.axis_lens.first().copied().unwrap_or(0);
                let n_rows = ext.axis_lens.get(1).copied().unwrap_or(0);
                let tbl_bytes = row_bytes
                    .saturating_mul(n_rows)
                    .saturating_add(ext.pcount as usize);
                if tbl_bytes > 0 && tbl_bytes <= 16 * 1024 * 1024 {
                    let mut raw_buf = vec![0u8; tbl_bytes];
                    if reader.read_exact(&mut raw_buf).is_ok() {
                        let rem = tbl_bytes % FITS_BLOCK_BYTES;
                        if rem > 0 {
                            let mut pad = vec![0u8; FITS_BLOCK_BYTES - rem];
                            let _ = reader.read_exact(&mut pad);
                        }
                        // Decode first D/E vector column matching the spectral axis length (or any axis)
                        let mut col_off = 0usize;
                        for tf in &ext.tform {
                            let s = tf.trim();
                            let Some(pos) = s.find(|c: char| c.is_ascii_alphabetic()) else {
                                break;
                            };
                            let rep = if pos == 0 { 1 } else { s[..pos].parse::<usize>().unwrap_or(0) };
                            let code = s.as_bytes()[pos] as char;
                            let (eb, col_w) = match code {
                                'L' | 'B' | 'A' => (1, rep),
                                'X' => (0, rep.div_ceil(8)),
                                'I' => (2, rep * 2),
                                'J' | 'E' => (4, rep * 4),
                                'K' | 'D' | 'C' | 'P' => (8, rep * 8),
                                'M' | 'Q' => (16, rep * 16),
                                _ => break,
                            };
                            if (code == 'D' || code == 'E')
                                && rep == hdr.dims_3d[2]
                                && col_off + col_w <= raw_buf.len()
                            {
                                let mut tab = Vec::with_capacity(rep);
                                for k in 0..rep {
                                    let p = col_off + k * eb;
                                    let v = if code == 'D' {
                                        f64::from_be_bytes([
                                            raw_buf[p], raw_buf[p + 1], raw_buf[p + 2], raw_buf[p + 3],
                                            raw_buf[p + 4], raw_buf[p + 5], raw_buf[p + 6], raw_buf[p + 7],
                                        ])
                                    } else {
                                        f32::from_be_bytes([
                                            raw_buf[p], raw_buf[p + 1], raw_buf[p + 2], raw_buf[p + 3],
                                        ]) as f64
                                    };
                                    tab.push(v);
                                }
                                wcs_tab_wave = Some(tab);
                                break;
                            }
                            col_off += col_w;
                        }
                        continue;
                    } else {
                        break;
                    }
                }
            }

            if skip_hdu_payload(reader, &ext).is_err() {
                break;
            }
        }
    }

    Ok(FitsCube3D {
        nx: hdr.dims_3d[0],
        ny: hdr.dims_3d[1],
        nz: hdr.dims_3d[2],
        data,
        vmin,
        vmax,
        finite_count,
        ctype: hdr.ctype,
        cunit: hdr.cunit,
        crval: hdr.crval,
        cdelt: hdr.cdelt,
        crpix: hdr.crpix,
        cd_matrix: hdr.cd_matrix,
        unit: hdr.unit,
        object: hdr.object,
        telescope: hdr.telescope,
        rest_freq_hz: hdr.rest_freq_hz,
        rest_wav_m: hdr.rest_wav_m,
        err_data,
        dq_data,
        wcs_tab_wave,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    fn build_fits_bytes(cards: &[&str], payload: &[u8]) -> Vec<u8> {
        let mut hdr = Vec::new();
        for &c in cards {
            let mut card = [b' '; FITS_CARD_BYTES];
            let bytes = c.as_bytes();
            let n = bytes.len().min(FITS_CARD_BYTES);
            card[..n].copy_from_slice(&bytes[..n]);
            hdr.extend_from_slice(&card);
        }
        let mut end_card = [b' '; FITS_CARD_BYTES];
        end_card[..3].copy_from_slice(b"END");
        hdr.extend_from_slice(&end_card);

        let rem = hdr.len() % FITS_BLOCK_BYTES;
        if rem != 0 {
            hdr.resize(hdr.len() + (FITS_BLOCK_BYTES - rem), b' ');
        }

        let mut out = hdr;
        out.extend_from_slice(payload);
        let drem = payload.len() % FITS_BLOCK_BYTES;
        if drem != 0 {
            out.resize(out.len() + (FITS_BLOCK_BYTES - drem), 0u8);
        }
        out
    }

    #[test]
    fn test_parse_synthetic_4d_degenerate_stokes_f32_cube() {
        let (nx, ny, nz) = (4, 3, 2);
        let mut payload = Vec::with_capacity(nx * ny * nz * 4);
        for z in 0..nz {
            for y in 0..ny {
                for x in 0..nx {
                    let val = (x as f32) + 10.0 * (y as f32) + 100.0 * (z as f32);
                    payload.extend_from_slice(&val.to_be_bytes());
                }
            }
        }

        let fits = build_fits_bytes(
            &[
                "SIMPLE  =                    T / Standard FITS",
                "BITPIX  =                  -32 / IEEE float32",
                "NAXIS   =                    4",
                "NAXIS1  =                    4",
                "NAXIS2  =                    3",
                "NAXIS3  =                    2",
                "NAXIS4  =                    1",
                "BUNIT   = 'Jy/beam '           / Brightness unit",
                "OBJECT  = 'M61-TEST'           / Target name",
                "CTYPE1  = 'RA---SIN'",
                "CTYPE2  = 'DEC--SIN'",
                "CTYPE3  = 'VOPT    '",
                "CUNIT1  = 'deg     '",
                "CUNIT2  = 'deg     '",
                "CUNIT3  = 'm/s     '",
                "CRVAL1  =   1.854787500000E+02",
                "CDELT1  =  -2.777777777778E-03",
                "CRPIX1  =   2.000000000000E+00",
            ],
            &payload,
        );

        let cube = parse_fits_cube_from_bytes(&fits).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (4, 3, 2));
        assert_eq!(cube.data.len(), 24);
        assert_eq!(cube.finite_count, 24);
        assert_eq!(cube.unit, "Jy/beam");
        assert_eq!(cube.object, "M61-TEST");
        assert_eq!(cube.ctype, ["RA---SIN", "DEC--SIN", "VOPT"]);
        assert_eq!(cube.cunit, ["deg", "deg", "m/s"]);
        assert!((cube.crval[0] - 185.47875).abs() < 1e-6);
        assert_eq!(cube.get(3, 2, 1), Some(123.0));
        assert_eq!(cube.vmin, 0.0);
        assert_eq!(cube.vmax, 123.0);
    }

    #[test]
    fn test_parse_bitpix_16_bscale_bzero_and_bitpix_neg64() {
        // BITPIX = 16 with BSCALE = 0.5, BZERO = 100.0
        let raw_i16 = [0i16, 10i16, -20i16, 40i16];
        let mut payload16 = Vec::new();
        for v in raw_i16 {
            payload16.extend_from_slice(&v.to_be_bytes());
        }
        let fits16 = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                   16",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "BSCALE  =                  0.5",
                "BZERO   =                100.0",
            ],
            &payload16,
        );
        let cube16 = parse_fits_cube_from_bytes(&fits16).unwrap();
        assert_eq!((cube16.nx, cube16.ny, cube16.nz), (2, 2, 1));
        assert_eq!(cube16.data, vec![100.0, 105.0, 90.0, 120.0]);
        assert_eq!(cube16.vmin, 90.0);
        assert_eq!(cube16.vmax, 120.0);

        // BITPIX = -64 with NaN ignored in vmin/vmax
        let raw_f64 = [1.5f64, f64::NAN, -2.5f64, 4.25f64];
        let mut payload64 = Vec::new();
        for v in raw_f64 {
            payload64.extend_from_slice(&v.to_be_bytes());
        }
        let fits64 = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -64",
                "NAXIS   =                    3",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "NAXIS3  =                    1",
            ],
            &payload64,
        );
        let cube64 = parse_fits_cube_from_bytes(&fits64).unwrap();
        assert_eq!(cube64.finite_count, 3);
        assert_eq!(cube64.vmin, -2.5);
        assert_eq!(cube64.vmax, 4.25);
    }

    #[test]
    fn test_parse_mef_primary_naxis0_skips_bintable_and_loads_image_ext() {
        // HDU 0: Primary HDU with NAXIS = 0 (common in MUSE/JWST/HST MEF cubes)
        let hdu0 = build_fits_bytes(
            &[
                "SIMPLE  =                    T / Standard FITS",
                "BITPIX  =                    8",
                "NAXIS   =                    0",
                "EXTEND  =                    T",
                "OBJECT  = 'NGC-4254-MEF'       / Primary metadata",
                "TELESCOP= 'VLT-MUSE'",
            ],
            &[],
        );

        // HDU 1: BINTABLE extension to be skipped
        let hdu1 = build_fits_bytes(
            &[
                "XTENSION= 'BINTABLE'           / Binary table extension",
                "BITPIX  =                    8",
                "NAXIS   =                    2",
                "NAXIS1  =                    8",
                "NAXIS2  =                    2",
                "PCOUNT  =                    0",
                "GCOUNT  =                    1",
            ],
            &[0u8; 16],
        );

        // HDU 2: 3D IMAGE extension with actual cube payload
        let (nx, ny, nz) = (2, 2, 2);
        let mut payload = Vec::with_capacity(nx * ny * nz * 4);
        for v in [1.0f32, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0] {
            payload.extend_from_slice(&v.to_be_bytes());
        }
        let hdu2 = build_fits_bytes(
            &[
                "XTENSION= 'IMAGE   '           / Image extension",
                "BITPIX  =                  -32",
                "NAXIS   =                    3",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "NAXIS3  =                    2",
                "PCOUNT  =                    0",
                "GCOUNT  =                    1",
                "BUNIT   = '1e-20 erg/s/cm2/A'",
            ],
            &payload,
        );

        let mut mef = Vec::new();
        mef.extend_from_slice(&hdu0);
        mef.extend_from_slice(&hdu1);
        mef.extend_from_slice(&hdu2);

        let cube = parse_fits_cube_from_bytes(&mef).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (2, 2, 2));
        assert_eq!(cube.data, vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0]);
        assert_eq!(cube.object, "NGC-4254-MEF");
        assert_eq!(cube.telescope, "VLT-MUSE");
        assert_eq!(cube.unit, "1e-20 erg/s/cm2/A");
        assert_eq!(cube.get(1, 1, 1), Some(8.0));

        // Primary NAXIS=0 with no IMAGE extension must return InvalidFits error
        let mut no_img = Vec::new();
        no_img.extend_from_slice(&hdu0);
        no_img.extend_from_slice(&hdu1);
        assert!(parse_fits_cube_from_bytes(&no_img).is_err());
    }

    #[test]
    fn test_fits_loader_rejects_oversized_payload_and_truncating_bitpix() {
        // Header claiming 100000 x 100000 x 8 bytes (~80 GB) must fail immediately without OOM
        let huge = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -64",
                "NAXIS   =                    2",
                "NAXIS1  =               100000",
                "NAXIS2  =               100000",
            ],
            &[],
        );
        let err = parse_fits_cube_from_bytes(&huge).unwrap_err();
        assert!(
            err.to_string().contains("exceeds maximum allowed"),
            "unexpected error: {err}"
        );

        // Truncated header claiming 200 MiB (under cap) must fail cleanly without allocating 200 MiB
        let truncated_big = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                10000",
                "NAXIS2  =                 5000",
            ],
            &[],
        );
        let err2 = parse_fits_cube_from_bytes(&truncated_big).unwrap_err();
        assert!(
            err2.to_string().contains("truncated FITS data payload"),
            "unexpected error: {err2}"
        );

        // 64-bit integer BITPIX that would wrap to -32 via `as i32` must be rejected
        let wrapped_bitpix = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =           4294967264",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
            ],
            &[0u8; 16],
        );
        assert!(parse_fits_cube_from_bytes(&wrapped_bitpix).is_err());
    }

    #[test]
    fn test_fits_loader_ignores_non_finite_header_floats() {
        let mut payload = Vec::new();
        for v in [1.0f32, 2.0, 3.0, 4.0] {
            payload.extend_from_slice(&v.to_be_bytes());
        }
        let fits = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "BSCALE  =                  NaN",
                "BZERO   =                  inf",
                "CRVAL1  =                  NaN",
                "CDELT1  =                 -inf",
            ],
            &payload,
        );
        let cube = parse_fits_cube_from_bytes(&fits).unwrap();
        assert_eq!(cube.data, vec![1.0, 2.0, 3.0, 4.0]);
        assert!(cube.crval[0].is_finite());
        assert!(cube.cdelt[0].is_finite());
    }

    #[test]
    fn test_fits_loader_handles_multibyte_utf8_cards_without_panic() {
        let mut payload = Vec::new();
        for v in [1.0f32, 2.0, 3.0, 4.0] {
            payload.extend_from_slice(&v.to_be_bytes());
        }
        // Build a FITS header with multi-byte UTF-8 chars straddling byte offsets 8 and 10
        let mut header = vec![b' '; FITS_BLOCK_BYTES];
        let cards: [&[u8]; 8] = [
            b"SIMPLE  =                    T",
            b"BITPIX  =                  -32",
            b"NAXIS   =                    2",
            b"NAXIS1  =                    2",
            b"NAXIS2  =                    2",
            // 7 ASCII bytes + 2-byte 'Å' (0xC3 0x85) -> straddles byte offset 8
            "1234567Å rest of comment".as_bytes(),
            // 9 ASCII bytes + 2-byte 'λ' (0xCE 0xBB) -> straddles byte offset 10
            "COMMENT  λ=1215.67".as_bytes(),
            b"END",
        ];
        for (i, card) in cards.iter().enumerate() {
            let start = i * FITS_CARD_BYTES;
            header[start..start + card.len()].copy_from_slice(card);
        }
        let mut fits = header;
        fits.extend_from_slice(&payload);
        let pad = (FITS_BLOCK_BYTES - (payload.len() % FITS_BLOCK_BYTES)) % FITS_BLOCK_BYTES;
        fits.extend(std::iter::repeat_n(0u8, pad));

        let cube = parse_fits_cube_from_bytes(&fits).unwrap();
        assert_eq!(cube.data, vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn test_fits_header_multibyte_utf8_across_card_boundaries_does_not_panic() {
        // Construct a FITS header with multi-byte UTF-8 ('é' = 0xC3 0xA9) spanning byte 8
        // and byte 10 of comment/unknown cards — previously panicked on `&card[..8]` / `&card[8..10]`.
        let mut hdr = Vec::new();
        let push_card_raw = |out: &mut Vec<u8>, bytes: &[u8]| {
            let mut card = [b' '; FITS_CARD_BYTES];
            let n = bytes.len().min(FITS_CARD_BYTES);
            card[..n].copy_from_slice(&bytes[..n]);
            out.extend_from_slice(&card);
        };
        push_card_raw(&mut hdr, b"SIMPLE  =                    T");
        push_card_raw(&mut hdr, b"BITPIX  =                  -32");
        push_card_raw(&mut hdr, b"NAXIS   =                    2");
        push_card_raw(&mut hdr, b"NAXIS1  =                    2");
        push_card_raw(&mut hdr, b"NAXIS2  =                    1");
        // 2-byte UTF-8 char straddling byte index 8 (bytes 7..9)
        push_card_raw(&mut hdr, b"AAAAAAA\xc3\xa9= 'ignored'");
        // 2-byte UTF-8 char straddling byte index 10 (bytes 9..11)
        push_card_raw(&mut hdr, b"COMMENT  \xc3\xa9 straddles byte 10");
        // Valid UTF-8 in OBJECT value (after byte 10)
        push_card_raw(&mut hdr, "OBJECT  = 'NGC-4254-é'".as_bytes());
        push_card_raw(&mut hdr, b"END");
        let rem = hdr.len() % FITS_BLOCK_BYTES;
        if rem != 0 {
            hdr.resize(hdr.len() + (FITS_BLOCK_BYTES - rem), b' ');
        }
        let mut payload = Vec::new();
        for v in [3.5f32, -1.25f32] {
            payload.extend_from_slice(&v.to_be_bytes());
        }
        let mut fits = hdr;
        fits.extend_from_slice(&payload);
        let drem = payload.len() % FITS_BLOCK_BYTES;
        if drem != 0 {
            fits.resize(fits.len() + (FITS_BLOCK_BYTES - drem), 0u8);
        }

        let cube = parse_fits_cube_from_bytes(&fits).expect("UTF-8 cards must not panic");
        assert_eq!(cube.data, vec![3.5, -1.25]);
        assert_eq!(cube.object, "NGC-4254-é");
    }

    #[test]
    fn test_fits_stream_decode_multi_chunk() {
        // 512 x 512 x 2 f32 = 2 MiB payload, exercising multi-chunk (1 MiB) streaming decode
        let (nx, ny, nz) = (512usize, 512usize, 2usize);
        let total = nx * ny * nz;
        let mut payload = Vec::with_capacity(total * 4);
        for i in 0..total {
            payload.extend_from_slice(&((i % 97) as f32).to_be_bytes());
        }
        let fits = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    3",
                "NAXIS1  =                  512",
                "NAXIS2  =                  512",
                "NAXIS3  =                    2",
            ],
            &payload,
        );
        let cube = parse_fits_cube_from_bytes(&fits).expect("multi-chunk stream decode must pass");
        assert_eq!(cube.data.len(), total);
        assert_eq!(
            cube.data.capacity(),
            total,
            "verified payload must pre-allocate exact capacity without Vec doubling"
        );
        assert_eq!(cube.vmin, 0.0);
        assert_eq!(cube.vmax, 96.0);
        assert_eq!(cube.finite_count, total);
        assert_eq!(cube.data[total - 1], ((total - 1) % 97) as f32);
    }

    #[test]
    fn test_fits_fused_chunk_stats_parity_with_nans() {
        let (nx, ny, nz) = (512usize, 512usize, 2usize);
        let total = nx * ny * nz;
        let mut payload = Vec::with_capacity(total * 4);
        let mut expected_min = f32::INFINITY;
        let mut expected_max = f32::NEG_INFINITY;
        let mut expected_finite = 0usize;
        for i in 0..total {
            let v = if i % 10_007 == 0 {
                f32::NAN
            } else if i % 20_011 == 0 {
                f32::INFINITY
            } else {
                let x = ((i as f32) * 0.001).sin() * 42.5 - 3.25;
                expected_min = expected_min.min(x);
                expected_max = expected_max.max(x);
                expected_finite += 1;
                x
            };
            payload.extend_from_slice(&v.to_be_bytes());
        }
        let fits = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    3",
                "NAXIS1  =                  512",
                "NAXIS2  =                  512",
                "NAXIS3  =                    2",
            ],
            &payload,
        );
        let cube = parse_fits_cube_from_bytes(&fits).expect("multi-chunk NaN cube must pass");
        assert_eq!(cube.data.capacity(), total);
        assert_eq!(cube.finite_count, expected_finite);
        assert_eq!(cube.vmin.to_bits(), expected_min.to_bits());
        assert_eq!(cube.vmax.to_bits(), expected_max.to_bits());
    }

    #[test]
    fn test_fits_blank_keyword_and_bitpix64() {
        // 1. BITPIX=16 with BLANK=-32768 and BSCALE/BZERO
        let mut p16 = Vec::new();
        for v in [-32768i16, 10, 20, -32768] {
            p16.extend_from_slice(&v.to_be_bytes());
        }
        let fits16 = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                   16",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "BLANK   =               -32768",
                "BSCALE  =                  2.0",
                "BZERO   =                  1.0",
            ],
            &p16,
        );
        let c16 = parse_fits_cube_from_bytes(&fits16).expect("BITPIX=16 with BLANK must pass");
        assert!(c16.data[0].is_nan());
        assert_eq!(c16.data[1], 21.0);
        assert_eq!(c16.data[2], 41.0);
        assert!(c16.data[3].is_nan());
        assert_eq!(c16.finite_count, 2);
        assert_eq!(c16.vmin, 21.0);
        assert_eq!(c16.vmax, 41.0);

        // 2. BITPIX=64 with BLANK
        let mut p64 = Vec::new();
        for v in [i64::MIN, 5i64, 15i64, 25i64] {
            p64.extend_from_slice(&v.to_be_bytes());
        }
        let fits64 = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                   64",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "BLANK   = -9223372036854775808",
            ],
            &p64,
        );
        let hdr64 = parse_fits_header_from_reader(&mut Cursor::new(&fits64)).unwrap();
        assert_eq!(hdr64.dtype_label(), "i64");
        assert_eq!(hdr64.bytes_per_pixel().unwrap(), 8);
        let c64 = parse_fits_cube_from_bytes(&fits64).expect("BITPIX=64 with BLANK must pass");
        assert!(c64.data[0].is_nan());
        assert_eq!(c64.finite_count, 3);
        assert_eq!(c64.vmin, 5.0);
        assert_eq!(c64.vmax, 25.0);
    }

    #[test]
    fn test_fits_4d_stokes_axis3_squeeze_and_rotated_cd_pc() {
        // 1. 4D [RA, DEC, STOKES=1, FREQ=3] cube preserves axis-4 WCS onto axis 2
        let mut payload = Vec::new();
        for i in 0..12 {
            payload.extend_from_slice(&(i as f32).to_be_bytes());
        }
        let fits = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    4",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "NAXIS3  =                    1",
                "NAXIS4  =                    3",
                "CTYPE1  = 'RA---SIN'",
                "CTYPE2  = 'DEC--SIN'",
                "CTYPE3  = 'STOKES  '",
                "CTYPE4  = 'FREQ    '",
                "CUNIT4  = 'Hz      '",
                "CRVAL4  =          1.4204E+09",
                "CDELT4  =          1.0000E+05",
                "CRPIX4  =                  1.0",
            ],
            &payload,
        );
        let cube = parse_fits_cube_from_bytes(&fits).expect("4D [RA,DEC,STOKES=1,FREQ] must load");
        assert_eq!((cube.nx, cube.ny, cube.nz), (2, 2, 3));
        assert_eq!(cube.ctype[2], "FREQ");
        assert_eq!(cube.cunit[2], "Hz");
        assert!((cube.crval[2] - 1.4204e9).abs() < 1.0);
        assert!((cube.cdelt[2] - 1.0e5).abs() < 1e-6);

        // 2. 90-degree rotated CD matrix (CD1_1 = 0, CD1_2 = -s, CD2_1 = s, CD2_2 = 0)
        let fits_cd = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "CD1_1   =                  0.0",
                "CD1_2   =              -0.0002",
                "CD2_1   =               0.0002",
                "CD2_2   =                  0.0",
            ],
            &[0u8; 16],
        );
        let hdr_cd = parse_fits_header_from_reader(&mut Cursor::new(&fits_cd)).unwrap();
        assert!(
            (hdr_cd.cdelt[0].abs() - 0.0002).abs() < 1e-12,
            "rotated CD must not yield cdelt[0]=0, got {}",
            hdr_cd.cdelt[0]
        );
        assert!((hdr_cd.cdelt[1].abs() - 0.0002).abs() < 1e-12);

        // 3. 90-degree rotated PC matrix with CDELT
        let fits_pc = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "CDELT1  =              -0.0003",
                "CDELT2  =               0.0003",
                "PC1_1   =                  0.0",
                "PC1_2   =                 -1.0",
                "PC2_1   =                  1.0",
                "PC2_2   =                  0.0",
            ],
            &[0u8; 16],
        );
        let hdr_pc = parse_fits_header_from_reader(&mut Cursor::new(&fits_pc)).unwrap();
        assert!((hdr_pc.cdelt[0].abs() - 0.0003).abs() < 1e-12);
        assert!((hdr_pc.cdelt[1].abs() - 0.0003).abs() < 1e-12);
    }

    #[test]
    fn test_fits_mef_skip_rejects_invalid_bitpix_and_handles_naxis_gt_8() {
        // 1. Invalid BITPIX=0 in skipped extension HDU must be rejected
        let mut bad_mef = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                    8",
                "NAXIS   =                    0",
            ],
            &[],
        );
        let bad_ext = build_fits_bytes(
            &[
                "XTENSION= 'BINTABLE'",
                "BITPIX  =                    0",
                "NAXIS   =                    2",
                "NAXIS1  =                   16",
                "NAXIS2  =                    4",
            ],
            &[0u8; 64],
        );
        bad_mef.extend_from_slice(&bad_ext);
        let err = parse_fits_header_from_reader(&mut Cursor::new(&bad_mef)).unwrap_err();
        assert!(
            err.to_string().contains("BITPIX=0"),
            "expected BITPIX=0 rejection, got {err}"
        );

        // 2. Skipped extension HDU with NAXIS=9 (axis 9 = 3000 -> 3000 bytes -> 2 FITS blocks)
        let mut mef_9 = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                    8",
                "NAXIS   =                    0",
            ],
            &[],
        );
        let ext_9 = build_fits_bytes(
            &[
                "XTENSION= 'UNKNOWN '",
                "BITPIX  =                    8",
                "NAXIS   =                    9",
                "NAXIS1  =                    1",
                "NAXIS2  =                    1",
                "NAXIS3  =                    1",
                "NAXIS4  =                    1",
                "NAXIS5  =                    1",
                "NAXIS6  =                    1",
                "NAXIS7  =                    1",
                "NAXIS8  =                    1",
                "NAXIS9  =                 3000",
            ],
            &vec![0xAAu8; 3000],
        );
        let mut img_payload = Vec::new();
        for v in [1.0f32, 2.0, 3.0, 4.0] {
            img_payload.extend_from_slice(&v.to_be_bytes());
        }
        let img_ext = build_fits_bytes(
            &[
                "XTENSION= 'IMAGE   '",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
            ],
            &img_payload,
        );
        mef_9.extend_from_slice(&ext_9);
        mef_9.extend_from_slice(&img_ext);
        let cube = parse_fits_cube_from_bytes(&mef_9)
            .expect("MEF skipping NAXIS=9 extension must locate subsequent IMAGE HDU");
        assert_eq!(cube.data, vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn test_cd_takes_precedence_over_cdelt_and_pc_uses_original_cdelt() {
        // 1. Explicit rotated CD matrix alongside legacy CDELT1/CDELT2 must preserve rotation
        let fits_cd_and_cdelt = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "CDELT1  =              -0.0005",
                "CDELT2  =               0.0005",
                "CD1_1   =                  0.0",
                "CD1_2   =              -0.0002",
                "CD2_1   =               0.0002",
                "CD2_2   =                  0.0",
            ],
            &[0u8; 16],
        );
        let hdr1 = parse_fits_header_from_reader(&mut Cursor::new(&fits_cd_and_cdelt)).unwrap();
        assert!(hdr1.cd_matrix[0][0].abs() < 1e-12);
        assert!((hdr1.cd_matrix[0][1] - (-0.0002)).abs() < 1e-12);
        assert!((hdr1.cd_matrix[1][0] - 0.0002).abs() < 1e-12);
        assert!(hdr1.cd_matrix[1][1].abs() < 1e-12);

        // 2. 45-degree rotated PC matrix with unequal CDELT1=-0.0002, CDELT2=0.0004
        // must build full_cd[i][j] = orig_cdelt[i] * PC[i][j] (not collapsed column norms).
        let s = std::f64::consts::FRAC_1_SQRT_2;
        let fits_pc_aniso = build_fits_bytes(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -32",
                "NAXIS   =                    2",
                "NAXIS1  =                    2",
                "NAXIS2  =                    2",
                "CDELT1  =              -0.0002",
                "CDELT2  =               0.0004",
                "PC1_1   =    0.707106781186548",
                "PC1_2   =   -0.707106781186548",
                "PC2_1   =    0.707106781186548",
                "PC2_2   =    0.707106781186548",
            ],
            &[0u8; 16],
        );
        let hdr2 = parse_fits_header_from_reader(&mut Cursor::new(&fits_pc_aniso)).unwrap();
        assert!((hdr2.cd_matrix[0][0] - (-0.0002 * s)).abs() < 1e-12);
        assert!((hdr2.cd_matrix[0][1] - (0.0002 * s)).abs() < 1e-12);
        assert!((hdr2.cd_matrix[1][0] - (0.0004 * s)).abs() < 1e-12);
        assert!((hdr2.cd_matrix[1][1] - (0.0004 * s)).abs() < 1e-12);
    }
}
