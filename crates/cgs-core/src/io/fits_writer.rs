//! Zero-dependency pure-Rust 1D absorption spectrum exporter:
//! - Standard FITS 4.0 Primary HDU (`BITPIX = -32`, `NAXIS = 2`, `NAXIS1 = n_pix`, `NAXIS2 = 4`)
//!   storing rows `[WAVE_OBS_A, FLUX, ERROR, TAU]` with full astrophysical WCS & provenance cards,
//!   strictly 2880-byte block-padded for `astropy.io.fits`, `linetools`, and `VPFIT`.
//! - Clean VPFIT / `linetools`-ready ASCII/TSV table (`.dat`) with `#` metadata header and
//!   columns `v_kms  lambda_rest_A  lambda_obs_A  flux  error  tau`.

use super::fits_loader::{FITS_BLOCK_BYTES, FITS_CARD_BYTES};
use super::IoError;
use crate::kinematics::C_KMS;
use serde::{Deserialize, Serialize};
use std::fmt::Write as FmtWrite;

/// Minimum normalized flux floor used when deriving fallback optical depth $\tau = -\ln F$.
const EXPORT_TAU_FLUX_FLOOR: f64 = 1e-4;

/// Astrophysical metadata attached to an exported 1D absorption spectrum.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumExportMeta {
    /// Target galaxy / sightline / object identifier (`OBJECT` card).
    pub object: String,
    /// Ion transition identifier or label (`ION` card, e.g. `"OVI 1032"` or `"HI_1216"`).
    pub ion: String,
    /// Rest-frame transition wavelength $\lambda_{\mathrm{rest}}\,[\text{\AA}]$ (`LAMREST` card).
    pub lambda_rest_a: f64,
    /// Systemic / absorber redshift $z$ (`REDSHIFT` card).
    pub redshift: f64,
    /// Spectral resolving power $R = \lambda / \Delta\lambda$ (`RESOLV` card).
    pub resolving_power: f64,
    /// Continuum signal-to-noise ratio per resolution element (`SNR` card).
    pub snr: f64,
    /// Turbulent broadening the spectrum was synthesized with [km/s] (`BTURB` card; `None` writes no
    /// card, for a spectrum whose value is not known).
    #[serde(default)]
    pub b_turb_kms: Option<f64>,
    /// Sightline estimator id (`ESTIMATR` card); empty when the caller does not say.
    #[serde(default)]
    pub estimator: String,
    /// Star-forming gas rule of the cells (`SFGAS` cards); empty when the caller does not say.
    #[serde(default)]
    pub cold_phase: String,
    /// LSF used instead of a Gaussian of `resolving_power` (`LSF` card in place of `RESOLV`): a tabulated LSF
    /// id, or `none`. Empty for the Gaussian.
    #[serde(default)]
    pub lsf: String,
}

/// A text too long for one card as `KEY`, `KEY2`, `KEY3`, ... of at most 64 characters each.
pub fn long_text_cards(key: &str, text: &str) -> Vec<(String, String)> {
    let clean: Vec<char> = sanitize_fits_ascii(text, 1024).chars().collect();
    clean
        .chunks(64)
        .enumerate()
        .map(|(i, c)| (if i == 0 { key.to_string() } else { format!("{key}{}", i + 1) }, c.iter().collect()))
        .collect()
}

/// Astrophysical WCS & provenance metadata for an exported 2D projected sky map FITS file.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ImageFitsMeta {
    /// Target object / halo / cluster name (`OBJECT` card).
    pub object: String,
    /// Physical brightness / integral unit (`BUNIT` card).
    pub bunit: String,
    /// Axis 1 coordinate type (`CTYPE1` card, e.g. `"OFFSET-X"`).
    pub ctype1: String,
    /// Axis 2 coordinate type (`CTYPE2` card, e.g. `"OFFSET-Y"`).
    pub ctype2: String,
    /// Axis 1 unit (`CUNIT1` card, default `"kpc"`).
    pub cunit1: String,
    /// Axis 2 unit (`CUNIT2` card, default `"kpc"`).
    pub cunit2: String,
    /// Axis 1 reference pixel (1-indexed, `CRPIX1` card).
    pub crpix1: f64,
    /// Axis 2 reference pixel (1-indexed, `CRPIX2` card).
    pub crpix2: f64,
    /// Axis 1 coordinate at reference pixel (`CRVAL1` card).
    pub crval1: f64,
    /// Axis 2 coordinate at reference pixel (`CRVAL2` card).
    pub crval2: f64,
    /// Axis 1 pixel increment (`CDELT1` card).
    pub cdelt1: f64,
    /// Axis 2 pixel increment (`CDELT2` card).
    pub cdelt2: f64,
    /// Systemic redshift (`REDSHIFT` card).
    pub redshift: f64,
    /// Multi-messenger map identifier (`MAPKIND` card).
    pub map_kind: String,
    /// Viewing orientation (`VIEW` card, e.g. `"face"`, `"edge"`, `"xy"`).
    pub view: String,
    /// Optional SPH kernel deposition (`DEPOSIT` card). Omitted for `"fast"` or `None` so fast
    /// FITS output remains byte-identical.
    #[serde(default)]
    pub deposition: Option<String>,
}

impl Default for ImageFitsMeta {
    fn default() -> Self {
        Self {
            object: "CGS-Projection".to_string(),
            bunit: String::new(),
            ctype1: "OFFSET-X".to_string(),
            ctype2: "OFFSET-Y".to_string(),
            cunit1: "kpc".to_string(),
            cunit2: "kpc".to_string(),
            crpix1: 1.0,
            crpix2: 1.0,
            crval1: 0.0,
            crval2: 0.0,
            cdelt1: 1.0,
            cdelt2: 1.0,
            redshift: 0.0,
            map_kind: "map".to_string(),
            view: "face".to_string(),
            deposition: None,
        }
    }
}

impl Default for SpectrumExportMeta {
    fn default() -> Self {
        Self {
            object: "CGS-Sightline".to_string(),
            ion: "HI_1216".to_string(),
            lambda_rest_a: 1215.6701,
            redshift: 0.0,
            resolving_power: 18_000.0,
            snr: 25.0,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        }
    }
}

/// Sanitize a string to printable 7-bit ASCII (`0x20..=0x7E`) for strict FITS header compliance.
fn sanitize_fits_ascii(raw: &str, max_len: usize) -> String {
    let mut out = String::with_capacity(raw.len().min(max_len));
    for ch in raw.chars() {
        if out.len() >= max_len {
            break;
        }
        let code = ch as u32;
        if (0x20..=0x7E).contains(&code) {
            out.push(ch);
        } else if ch == '\t' {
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

/// Sanitize a FITS header keyword per FITS Standard §4.1.2.1 (`A-Z`, `0-9`, `-`, `_`, max 8 bytes).
fn sanitize_fits_keyword(keyword: &str) -> String {
    let mut out = String::with_capacity(8);
    for ch in keyword.chars() {
        if out.len() >= 8 {
            break;
        }
        let up = ch.to_ascii_uppercase();
        if up.is_ascii_uppercase() || up.is_ascii_digit() || up == '-' || up == '_' {
            out.push(up);
        }
    }
    out
}

/// Format a FITS header keyword into an exact 8-byte printable ASCII field without UTF-8 slicing.
fn format_fits_keyword(keyword: &str) -> String {
    format!("{:<8}", sanitize_fits_keyword(keyword))
}

/// Build a standard 80-byte FITS logical header card (`T` / `F` at column 30).
fn card_logical(keyword: &str, val: bool, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format_fits_keyword(keyword);
    let sym = if val { 'T' } else { 'F' };
    let line = format!("{kw}= {sym:>20} / {comment}");
    finalize_card(&line)
}

/// Build a standard 80-byte FITS integer header card (right-aligned in columns 11..=30).
fn card_int(keyword: &str, val: i64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format_fits_keyword(keyword);
    let line = format!("{kw}= {val:>20} / {comment}");
    finalize_card(&line)
}

/// Format a floating-point scalar cleanly into at most 20 characters for FITS fixed-format cards.
fn format_fits_f64(val: f64) -> String {
    let v = if val.is_finite() { val } else { 0.0 };
    if v == 0.0 {
        return "0.0".to_string();
    }
    let abs = v.abs();
    if (1e-4..1e9).contains(&abs) {
        let s = format!("{v:.6}");
        let trimmed = s.trim_end_matches('0');
        let normalized = if trimmed.ends_with('.') {
            format!("{trimmed}0")
        } else {
            trimmed.to_string()
        };
        if normalized.len() <= 20 {
            return normalized;
        }
    }
    let exp = format!("{v:.10E}");
    if exp.parse::<f64>().is_ok_and(f64::is_finite) {
        return exp;
    }
    // Near f64::MAX/MIN, rounding at 10 decimal digits can overflow f64 on parse-back.
    let exp_hi = format!("{v:.12E}");
    if exp_hi.len() <= 20 && exp_hi.parse::<f64>().is_ok_and(f64::is_finite) {
        return exp_hi;
    }
    if v.is_sign_negative() {
        "-1.7976931348E+308".to_string()
    } else {
        "1.7976931348E+308".to_string()
    }
}

/// Build a standard 80-byte FITS floating-point header card (right-aligned in columns 11..=30).
fn card_float(keyword: &str, val: f64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format_fits_keyword(keyword);
    let num = format_fits_f64(val);
    let line = format!("{kw}= {num:>20} / {comment}");
    finalize_card(&line)
}

/// Build a standard 80-byte FITS string header card (single-quoted, escaped `''`, min 8 chars).
fn card_string(keyword: &str, val: &str, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format_fits_keyword(keyword);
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
    let padded = if escaped.len() < 8 {
        format!("{escaped:<8}")
    } else {
        escaped
    };
    let quoted = format!("'{padded}'");
    let line = if quoted.len() < 20 {
        format!("{kw}= {quoted:<20} / {comment}")
    } else if comment.is_empty() || kw.len() + 2 + quoted.len() + 3 >= FITS_CARD_BYTES {
        format!("{kw}= {quoted}")
    } else {
        format!("{kw}= {quoted} / {comment}")
    };
    finalize_card(&line)
}

struct ResolvedSpectrumArrays {
    vel: Vec<f64>,
    lam_rest: Vec<f64>,
    lam_obs: Vec<f64>,
    flux: Vec<f64>,
    error: Vec<f64>,
    tau: Vec<f64>,
}

/// Resolve per-pixel fallback error and optical depth arrays aligned with `vel_kms` / `flux`.
fn resolve_pixel_arrays(
    vel_kms: &[f64],
    flux: &[f64],
    error: &[f64],
    tau: &[f64],
    meta: &SpectrumExportMeta,
    preserve_nan: bool,
) -> ResolvedSpectrumArrays {
    let n = vel_kms.len().min(flux.len());
    let lam0 = if meta.lambda_rest_a.is_finite() && meta.lambda_rest_a > 0.0 {
        meta.lambda_rest_a
    } else {
        1215.6701
    };
    let z = if meta.redshift.is_finite() {
        meta.redshift
    } else {
        0.0
    };
    let default_err = if meta.snr.is_finite() && meta.snr > 0.0 {
        let dv = if n > 1 {
            let d = (vel_kms[1] - vel_kms[0]).abs();
            if d.is_finite() { d } else { 0.0 }
        } else {
            0.0
        };
        let r_opt = if meta.resolving_power.is_finite() && meta.resolving_power > 0.0 {
            Some(meta.resolving_power)
        } else {
            None
        };
        let snr_pix = crate::voigt::snr_per_pixel(meta.snr, dv, r_opt);
        if snr_pix.is_finite() && snr_pix > 0.0 {
            1.0 / snr_pix
        } else {
            0.04
        }
    } else {
        0.04
    };

    let mut out_v = Vec::with_capacity(n);
    let mut out_lam_rest = Vec::with_capacity(n);
    let mut out_lam_obs = Vec::with_capacity(n);
    let mut out_flux = Vec::with_capacity(n);
    let mut out_err = Vec::with_capacity(n);
    let mut out_tau = Vec::with_capacity(n);

    for i in 0..n {
        let v = if vel_kms[i].is_finite() {
            vel_kms[i]
        } else {
            0.0
        };
        let f = if flux[i].is_finite() {
            flux[i]
        } else if preserve_nan {
            f64::NAN
        } else {
            1.0
        };
        let e = match error.get(i).copied() {
            Some(x) if x.is_finite() && x >= 0.0 => x,
            Some(_) if preserve_nan => f64::NAN,
            _ => default_err,
        };
        let t = match tau.get(i).copied() {
            Some(x) if x.is_finite() && x >= 0.0 => x,
            Some(_) if preserve_nan => f64::NAN,
            _ => {
                if !f.is_finite() && preserve_nan {
                    f64::NAN
                } else if f >= 1.0 {
                    0.0
                } else {
                    -(f.max(EXPORT_TAU_FLUX_FLOOR)).ln()
                }
            }
        };
        let lam_rest = lam0 * (1.0 + v / C_KMS);
        let lam_obs = lam_rest * (1.0 + z);

        out_v.push(v);
        out_lam_rest.push(lam_rest);
        out_lam_obs.push(lam_obs);
        out_flux.push(f);
        out_err.push(e);
        out_tau.push(t);
    }

    ResolvedSpectrumArrays {
        vel: out_v,
        lam_rest: out_lam_rest,
        lam_obs: out_lam_obs,
        flux: out_flux,
        error: out_err,
        tau: out_tau,
    }
}

/// Write a standards-compliant 1D absorption spectrum FITS file (zero external dependencies).
///
/// Primary HDU layout:
/// - `BITPIX = -32` (big-endian IEEE-754 `f32`)
/// - `NAXIS = 2`, `NAXIS1 = n_pix`, `NAXIS2 = 4`
/// - Row 0: `WAVE_OBS_A` ($\lambda_{\mathrm{obs}}(v) = \lambda_{\mathrm{rest}}(1+z)(1+v/c)$ in Å)
/// - Row 1: `FLUX` (continuum-normalized flux)
/// - Row 2: `ERROR` ($1\sigma$ per-pixel flux uncertainty)
/// - Row 3: `TAU` (optical depth $\tau(v)$)
///
/// Header and data segments are each padded to exact 2880-byte FITS logical blocks.
pub fn write_spectrum_fits_1d(
    vel_kms: &[f64],
    flux: &[f64],
    error: &[f64],
    tau: &[f64],
    meta: &SpectrumExportMeta,
) -> Result<Vec<u8>, IoError> {
    let n = vel_kms.len().min(flux.len());
    if n < 2 {
        return Err(IoError::InvalidFits(
            "spectrum export requires at least 2 velocity/flux pixels".into(),
        ));
    }

    let resolved = resolve_pixel_arrays(vel_kms, flux, error, tau, meta, true);
    let v_arr = &resolved.vel;
    let lam_obs = &resolved.lam_obs;
    let f_arr = &resolved.flux;
    let e_arr = &resolved.error;
    let t_arr = &resolved.tau;

    let crval1 = v_arr[0];
    let cdelt1 = (v_arr[n - 1] - v_arr[0]) / ((n - 1) as f64);
    let lam_rest_card = if meta.lambda_rest_a.is_finite() && meta.lambda_rest_a > 0.0 {
        meta.lambda_rest_a
    } else {
        1215.6701
    };
    let z_card = if meta.redshift.is_finite() {
        meta.redshift
    } else {
        0.0
    };
    let r_card = if meta.resolving_power.is_finite() && meta.resolving_power > 0.0 {
        meta.resolving_power
    } else {
        18_000.0
    };
    let snr_card = if meta.snr.is_finite() && meta.snr > 0.0 {
        meta.snr
    } else {
        25.0
    };
    let clean_object = sanitize_fits_ascii(&meta.object, 64);
    let object_str = if clean_object.is_empty() {
        "CGS-Sightline"
    } else {
        clean_object.as_str()
    };
    let clean_ion = sanitize_fits_ascii(&meta.ion, 64);
    let ion_str = if clean_ion.is_empty() {
        "HI_1216"
    } else {
        clean_ion.as_str()
    };

    let lsf = sanitize_fits_ascii(&meta.lsf, 64);
    let mut cards: Vec<[u8; FITS_CARD_BYTES]> = vec![
        card_logical("SIMPLE", true, "Conforms to FITS standard"),
        card_int("BITPIX", -32, "IEEE single-precision floating point"),
        card_int("NAXIS", 2, "2D spectral array [n_pix x 4 rows]"),
        card_int("NAXIS1", n as i64, "Number of spectral velocity pixels"),
        card_int("NAXIS2", 4, "Rows: WAVE_OBS_A, FLUX, ERROR, TAU"),
        card_logical("EXTEND", true, "FITS dataset may contain extensions"),
        card_string("OBJECT", object_str, "Target object identifier"),
        card_string("ION", ion_str, "Ion transition identifier"),
        card_float("LAMREST", lam_rest_card, "[Angstrom] Rest-frame transition wavelength"),
        card_float("REDSHIFT", z_card, "Absorber systemic redshift"),
        if lsf.is_empty() {
            card_float("RESOLV", r_card, "Spectral resolving power R = lambda / dlambda")
        } else {
            card_string("LSF", &lsf, "Tabulated LSF the flux has, or none")
        },
        card_float("SNR", snr_card, "Continuum S/N per resolution element"),
        card_string("CTYPE1", "VELO", "Velocity coordinate along dispersion axis"),
        card_string("CUNIT1", "km/s", "Velocity unit"),
        card_float("CRPIX1", 1.0, "Reference pixel (1-indexed)"),
        card_float("CRVAL1", crval1, "[km/s] Velocity at reference pixel"),
        card_float("CDELT1", cdelt1, "[km/s] Velocity increment per pixel"),
        card_string("ROW1", "WAVE_OBS_A", "Row 1: Observed wavelength [Angstrom]"),
        card_string("ROW2", "FLUX", "Row 2: Continuum-normalized flux"),
        card_string("ROW3", "ERROR", "Row 3: 1-sigma flux uncertainty"),
        card_string("ROW4", "TAU", "Row 4: Optical depth tau(v)"),
        card_string("ORIGIN", "HaloSight", "FITS file originator"),
        finalize_card("END"),
    ];
    if let Some(b) = meta.b_turb_kms.filter(|b| b.is_finite()) {
        cards.insert(cards.len() - 1, card_float("BTURB", b, "[km/s] Turbulent broadening added in synthesis"));
    }

    let estimator = sanitize_fits_ascii(&meta.estimator, 64);
    if !estimator.is_empty() {
        let end = cards.len() - 1;
        cards.insert(end, card_string("ESTIMATR", &estimator, "Sightline estimator"));
    }
    for (key, text) in long_text_cards("SFGAS", &meta.cold_phase) {
        cards.insert(cards.len() - 1, card_string(&key, &text, ""));
    }

    let header_raw_bytes = cards.len() * FITS_CARD_BYTES;
    let header_blocks = header_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let header_padded_bytes = header_blocks * FITS_BLOCK_BYTES;

    let data_raw_bytes = n
        .checked_mul(4)
        .and_then(|v| v.checked_mul(std::mem::size_of::<f32>()))
        .ok_or_else(|| IoError::InvalidFits("spectrum FITS byte size overflow".into()))?;
    let data_blocks = data_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let data_padded_bytes = data_blocks
        .checked_mul(FITS_BLOCK_BYTES)
        .ok_or_else(|| IoError::InvalidFits("spectrum FITS padded block size overflow".into()))?;
    let total_bytes = header_padded_bytes
        .checked_add(data_padded_bytes)
        .ok_or_else(|| IoError::InvalidFits("spectrum FITS total byte size overflow".into()))?;

    let mut out = Vec::with_capacity(total_bytes);
    for card in &cards {
        out.extend_from_slice(card);
    }
    out.resize(header_padded_bytes, b' ');

    // Write 4 rows x n_pix in FITS Fortran order (NAXIS1 fastest = pixel index along each row).
    // Preserve IEEE NaN for non-finite values per FITS Standard §4.4.1 / §5.3 (BITPIX = -32).
    for row in [lam_obs, f_arr, e_arr, t_arr] {
        for &val in row {
            let f = if val.is_finite() {
                let c = val as f32;
                if c.is_finite() { c } else { f32::NAN }
            } else {
                f32::NAN
            };
            out.extend_from_slice(&f.to_be_bytes());
        }
    }
    out.resize(header_padded_bytes + data_padded_bytes, 0u8);

    Ok(out)
}

/// Write a standards-compliant 2D projected sky map FITS file (`BITPIX = -32`, `NAXIS = 2`,
/// `NAXIS1 = width`, `NAXIS2 = height`) with full astrophysical WCS headers (`CTYPE1/2`,
/// `CRPIX1/2`, `CRVAL1/2`, `CDELT1/2`, `CUNIT1/2`, `BUNIT`, `OBJECT`, `ORIGIN='HaloSight'`),
/// big-endian IEEE-754 float32 payload, strictly padded to 2880-byte FITS logical blocks.
///
/// Pixel layout follows standard FITS Fortran order (`x` fastest: `data[y * width + x]`).
pub fn write_image_fits_2d(
    data: &[f32],
    width: usize,
    height: usize,
    meta: &ImageFitsMeta,
) -> Vec<u8> {
    write_image_fits_2d_with_cards(data, width, height, meta, &[])
}

fn sanitize_fits_or_default(raw: &str, default: &str) -> String {
    let clean = sanitize_fits_ascii(raw, 64);
    if clean.is_empty() {
        default.to_string()
    } else {
        clean
    }
}

fn is_reserved_image_extra_keyword(kw: &str) -> bool {
    const RESERVED_IMAGE_KEYWORDS: &[&str] = &[
        "SIMPLE",
        "BITPIX",
        "NAXIS",
        "EXTEND",
        "END",
        "CONTINUE",
        "COMMENT",
        "HISTORY",
        "PCOUNT",
        "GCOUNT",
        "BSCALE",
        "BZERO",
        "BLANK",
        "GROUPS",
        "XTENSION",
        // Primary WCS & metadata cards already emitted by write_image_fits_2d_with_cards.
        "OBJECT",
        "BUNIT",
        "CTYPE1",
        "CTYPE2",
        "CRPIX1",
        "CRPIX2",
        "CRVAL1",
        "CRVAL2",
        "CDELT1",
        "CDELT2",
        "CUNIT1",
        "CUNIT2",
        "REDSHIFT",
        "MAPKIND",
        "VIEW",
        "ORIGIN",
        "DEPOSIT",
    ];
    if RESERVED_IMAGE_KEYWORDS.contains(&kw) {
        return true;
    }
    kw.strip_prefix("NAXIS")
        .is_some_and(|rest| !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()))
}

/// [`write_image_fits_2d`] plus extra string cards `(keyword <= 8 chars, value)` before `END`
/// (render settings, etc.). With no extras the bytes are identical.
pub fn write_image_fits_2d_with_cards(
    data: &[f32],
    width: usize,
    height: usize,
    meta: &ImageFitsMeta,
    extra: &[(String, String)],
) -> Vec<u8> {
    let w = width.max(1);
    let h = height.max(1);
    let n_pix = w.saturating_mul(h);

    let object_str = sanitize_fits_or_default(&meta.object, "CGS-Projection");
    // An empty BUNIT is the FITS spelling of a dimensionless quantity; astropy rejects 'dimensionless'.
    let bunit_clean = sanitize_fits_ascii(&meta.bunit, 64);
    let bunit_str = if bunit_clean.eq_ignore_ascii_case("dimensionless") {
        String::new()
    } else {
        bunit_clean
    };
    let ctype1_str = sanitize_fits_or_default(&meta.ctype1, "OFFSET-X");
    let ctype2_str = sanitize_fits_or_default(&meta.ctype2, "OFFSET-Y");
    let cunit1_str = sanitize_fits_or_default(&meta.cunit1, "kpc");
    let cunit2_str = sanitize_fits_or_default(&meta.cunit2, "kpc");
    let map_kind_str = sanitize_fits_or_default(&meta.map_kind, "map");
    let view_str = sanitize_fits_or_default(&meta.view, "face");

    let crpix1 = if meta.crpix1.is_finite() {
        meta.crpix1
    } else {
        (w as f64 + 1.0) * 0.5
    };
    let crpix2 = if meta.crpix2.is_finite() {
        meta.crpix2
    } else {
        (h as f64 + 1.0) * 0.5
    };
    let crval1 = if meta.crval1.is_finite() {
        meta.crval1
    } else {
        0.0
    };
    let crval2 = if meta.crval2.is_finite() {
        meta.crval2
    } else {
        0.0
    };
    let cdelt1 = if meta.cdelt1.is_finite() && meta.cdelt1 != 0.0 {
        meta.cdelt1
    } else {
        1.0
    };
    let cdelt2 = if meta.cdelt2.is_finite() && meta.cdelt2 != 0.0 {
        meta.cdelt2
    } else {
        1.0
    };
    let redshift = if meta.redshift.is_finite() {
        meta.redshift
    } else {
        0.0
    };

    let mut cards: Vec<[u8; FITS_CARD_BYTES]> = vec![
        card_logical("SIMPLE", true, "Conforms to FITS standard"),
        card_int("BITPIX", -32, "IEEE single-precision floating point"),
        card_int("NAXIS", 2, "2D multi-messenger sky projection map"),
        card_int("NAXIS1", w as i64, "Image width in pixels"),
        card_int("NAXIS2", h as i64, "Image height in pixels"),
        card_logical("EXTEND", true, "FITS dataset may contain extensions"),
        card_string("BUNIT", &bunit_str, "Physical pixel unit"),
        card_string("CTYPE1", &ctype1_str, "Axis 1 spatial coordinate type"),
        card_string("CTYPE2", &ctype2_str, "Axis 2 spatial coordinate type"),
        card_float("CRPIX1", crpix1, "Axis 1 reference pixel (1-indexed)"),
        card_float("CRPIX2", crpix2, "Axis 2 reference pixel (1-indexed)"),
        card_float("CRVAL1", crval1, "Axis 1 coordinate at reference pixel"),
        card_float("CRVAL2", crval2, "Axis 2 coordinate at reference pixel"),
        card_float("CDELT1", cdelt1, "Axis 1 pixel scale"),
        card_float("CDELT2", cdelt2, "Axis 2 pixel scale"),
        card_string("CUNIT1", &cunit1_str, "Axis 1 physical unit"),
        card_string("CUNIT2", &cunit2_str, "Axis 2 physical unit"),
        card_string("OBJECT", &object_str, "Target object identifier"),
        card_float("REDSHIFT", redshift, "System cosmological redshift"),
        card_string("MAPKIND", &map_kind_str, "Projected physical observable"),
        card_string("VIEW", &view_str, "Projection viewing orientation"),
        card_string("ORIGIN", "HaloSight", "FITS file originator"),
    ];
    if let Some(dep) = meta
        .deposition
        .as_deref()
        .map(|s| sanitize_fits_ascii(s, 64))
        .filter(|s| !s.is_empty() && !s.eq_ignore_ascii_case("fast"))
    {
        let what = if dep.starts_with("grid_cells") { "Grid cells drawn as boxes" } else { "SPH kernel deposition method" };
        cards.push(card_string("DEPOSIT", &dep, what));
    }
    for (k, v) in extra {
        let sanitized = sanitize_fits_keyword(k);
        if sanitized.is_empty() || is_reserved_image_extra_keyword(&sanitized) {
            continue;
        }
        cards.push(card_string(&sanitized, v, "render setting"));
    }
    cards.push(finalize_card("END"));

    let header_raw_bytes = cards.len() * FITS_CARD_BYTES;
    let header_blocks = header_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let header_padded_bytes = header_blocks * FITS_BLOCK_BYTES;

    let data_raw_bytes = n_pix
        .checked_mul(std::mem::size_of::<f32>())
        .expect("2D FITS pixel buffer size overflow");
    let data_blocks = data_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let data_padded_bytes = data_blocks
        .checked_mul(FITS_BLOCK_BYTES)
        .expect("2D FITS padded block size overflow");
    let total_bytes = header_padded_bytes
        .checked_add(data_padded_bytes)
        .expect("2D FITS total byte size overflow");

    let mut out = Vec::with_capacity(total_bytes);
    for card in &cards {
        out.extend_from_slice(card);
    }
    out.resize(header_padded_bytes, b' ');

    for i in 0..n_pix {
        let v = data.get(i).copied().unwrap_or(f32::NAN);
        let safe = if v.is_finite() { v } else { f32::NAN };
        out.extend_from_slice(&safe.to_be_bytes());
    }
    out.resize(total_bytes, 0u8);

    out
}

/// Format a VPFIT / `linetools`-ready ASCII/TSV 1D spectrum (`.dat`) with `#` metadata header
/// and columns `v_kms  lambda_rest_A  lambda_obs_A  flux  error  tau`.
pub fn format_spectrum_ascii(
    vel_kms: &[f64],
    flux: &[f64],
    error: &[f64],
    tau: &[f64],
    meta: &SpectrumExportMeta,
) -> String {
    let resolved = resolve_pixel_arrays(vel_kms, flux, error, tau, meta, false);
    let v_arr = &resolved.vel;
    let lam_rest = &resolved.lam_rest;
    let lam_obs = &resolved.lam_obs;
    let f_arr = &resolved.flux;
    let e_arr = &resolved.error;
    let t_arr = &resolved.tau;
    let n = v_arr.len();
    let object_str = {
        let clean = sanitize_fits_ascii(&meta.object, 128);
        if clean.is_empty() {
            "CGS-Sightline".to_string()
        } else {
            clean
        }
    };
    let ion_str = {
        let clean = sanitize_fits_ascii(&meta.ion, 64);
        if clean.is_empty() {
            "HI_1216".to_string()
        } else {
            clean
        }
    };
    let lam_rest_val = if meta.lambda_rest_a.is_finite() && meta.lambda_rest_a > 0.0 {
        meta.lambda_rest_a
    } else {
        1215.6701
    };
    let z_val = if meta.redshift.is_finite() {
        meta.redshift
    } else {
        0.0
    };
    let r_val = if meta.resolving_power.is_finite() && meta.resolving_power > 0.0 {
        meta.resolving_power
    } else {
        18_000.0
    };
    let snr_val = if meta.snr.is_finite() && meta.snr > 0.0 {
        meta.snr
    } else {
        25.0
    };

    let mut out = String::with_capacity(512 + n * 64);
    let _ = writeln!(
        out,
        "# HaloSight -- 1D Absorption Spectrum (VPFIT / linetools ASCII)"
    );
    let _ = writeln!(out, "# OBJECT: {object_str}");
    let _ = writeln!(out, "# ION: {ion_str}");
    let _ = writeln!(out, "# LAMREST_A: {:.6}", lam_rest_val);
    let _ = writeln!(out, "# REDSHIFT: {:.6}", z_val);
    let lsf = sanitize_fits_ascii(&meta.lsf, 64);
    let _ = if lsf.is_empty() { writeln!(out, "# RESOLV: {r_val:.1}") } else { writeln!(out, "# LSF: {lsf}") };
    let _ = writeln!(out, "# SNR: {:.2}", snr_val);
    if let Some(b) = meta.b_turb_kms.filter(|b| b.is_finite()) {
        let _ = writeln!(out, "# BTURB_KMS: {b:.3}");
    }
    let estimator = sanitize_fits_ascii(&meta.estimator, 64);
    if !estimator.is_empty() {
        let _ = writeln!(out, "# Sightline estimator: {estimator}");
    }
    let cold_phase = sanitize_fits_ascii(&meta.cold_phase, 1024);
    if !cold_phase.is_empty() {
        let _ = writeln!(out, "# Star-forming gas: {cold_phase}");
    }
    let _ = writeln!(out, "# NPIX: {n}");
    let _ = writeln!(
        out,
        "# COLUMNS: v_kms  lambda_rest_A  lambda_obs_A  flux  error  tau"
    );
    let _ = writeln!(out, "v_kms\tlambda_rest_A\tlambda_obs_A\tflux\terror\ttau");

    for i in 0..n {
        let _ = writeln!(
            out,
            "{:.4}\t{:.6}\t{:.6}\t{:.6}\t{:.6}\t{:.6}",
            v_arr[i], lam_rest[i], lam_obs[i], f_arr[i], e_arr[i], t_arr[i]
        );
    }
    out
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::io::fits_loader::parse_fits_cube_from_bytes;

    #[test]
    fn exports_name_the_lsf_in_place_of_r_when_it_is_not_a_gaussian() {
        let (v, f) = ([-10.0, 0.0, 10.0], [1.0, 0.5, 1.0]);
        for (lsf, said, not_said) in [("", "RESOLV", "LSF"), ("cos_g130m_lp4", "LSF", "RESOLV"), ("none", "LSF", "RESOLV")] {
            let meta = SpectrumExportMeta { lsf: lsf.into(), ..SpectrumExportMeta::default() };
            let fits = write_spectrum_fits_1d(&v, &f, &[], &[], &meta).unwrap();
            let head = String::from_utf8_lossy(&fits[..FITS_BLOCK_BYTES]).into_owned();
            let ascii = format_spectrum_ascii(&v, &f, &[], &[], &meta);
            assert!(head.contains(&format!("{said:<8}=")) && head.contains(lsf), "{head}");
            assert!(!head.contains(&format!("{not_said:<8}=")), "{head}");
            assert!(ascii.contains(&format!("# {said}: {lsf}")) && !ascii.contains(&format!("# {not_said}:")), "{ascii}");
        }
    }

    #[test]
    fn exports_record_the_turbulent_broadening_and_the_estimator_when_they_are_known() {
        let (v, f) = ([-10.0, 0.0, 10.0], [1.0, 0.5, 1.0]);
        let files = |b_turb_kms: Option<f64>| {
            let estimator = b_turb_kms.map_or(String::new(), |_| "kernel_integral".into());
            let cold_phase = b_turb_kms.map_or(String::new(), |_| format!("{}end", "x".repeat(64)));
            let meta = SpectrumExportMeta { b_turb_kms, estimator, cold_phase, ..SpectrumExportMeta::default() };
            let fits = write_spectrum_fits_1d(&v, &f, &[], &[], &meta).unwrap();
            assert_eq!(fits.len() % FITS_BLOCK_BYTES, 0);
            (String::from_utf8_lossy(&fits[..FITS_BLOCK_BYTES]).into_owned(), format_spectrum_ascii(&v, &f, &[], &[], &meta))
        };
        let (fits, ascii) = files(Some(0.0));
        assert!(fits.contains("BTURB   =") && fits.contains("END"), "{fits}");
        assert!(ascii.contains("# BTURB_KMS: 0.000"), "{ascii}");
        assert!(fits.contains("ESTIMATR= 'kernel_integral'"), "{fits}");
        assert!(ascii.contains("# Sightline estimator: kernel_integral"), "{ascii}");
        assert!(fits.contains(&format!("SFGAS   = '{}'", "x".repeat(64))) && fits.contains("SFGAS2  = 'end"), "{fits}");
        assert!(ascii.contains("xend\n"), "{ascii}");
        assert!(files(Some(5.0)).1.contains("# BTURB_KMS: 5.000"));
        let (fits, ascii) = files(None);
        assert!(!fits.contains("BTURB") && !ascii.contains("BTURB"));
        assert!(!fits.contains("SFGAS") && !ascii.contains("Star-forming"));
    }

    #[test]
    fn test_write_spectrum_fits_1d_standard_compliance_and_roundtrip() {
        let n = 121usize;
        let vel: Vec<f64> = (0..n).map(|i| -300.0 + 5.0 * (i as f64)).collect();
        let flux: Vec<f64> = vel
            .iter()
            .map(|&v| (-1.2 * (-((v - 15.0) / 25.0).powi(2)).exp()).exp())
            .collect();
        let err = vec![0.04; n];
        let tau: Vec<f64> = flux.iter().map(|&f| -f.max(1e-4).ln()).collect();

        let meta = SpectrumExportMeta {
            object: "TNG50-Sub488530".to_string(),
            ion: "OVI 1032".to_string(),
            lambda_rest_a: 1031.9261,
            redshift: 0.25,
            resolving_power: 18_000.0,
            snr: 25.0,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };

        let bytes = write_spectrum_fits_1d(&vel, &flux, &err, &tau, &meta).unwrap();

        // Exact 2880-byte FITS logical block multiple
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        assert!(bytes.len() >= FITS_BLOCK_BYTES * 2);

        // Verify SIMPLE = T and required astrophysical header cards
        let hdr_str = std::str::from_utf8(&bytes[..FITS_BLOCK_BYTES]).unwrap();
        assert!(hdr_str.starts_with("SIMPLE  =                    T"));
        assert!(hdr_str.contains("BITPIX  =                  -32"));
        assert!(hdr_str.contains("NAXIS   =                    2"));
        assert!(hdr_str.contains("NAXIS1  =                  121"));
        assert!(hdr_str.contains("NAXIS2  =                    4"));
        assert!(hdr_str.contains("OBJECT  = 'TNG50-Sub488530'"));
        assert!(hdr_str.contains("ION     = 'OVI 1032'"));
        assert!(hdr_str.contains("LAMREST ="));
        assert!(hdr_str.contains("REDSHIFT="));
        assert!(hdr_str.contains("RESOLV  ="));
        assert!(hdr_str.contains("SNR     ="));
        assert!(hdr_str.contains("CTYPE1  = 'VELO    '"));
        assert!(hdr_str.contains("CUNIT1  = 'km/s    '"));
        assert!(hdr_str.contains("CRVAL1  ="));
        assert!(hdr_str.contains("CDELT1  ="));
        assert!(hdr_str.contains("ORIGIN  = 'HaloSight'"));

        // Round-trip via pure-Rust FITS parser
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!(cube.nx, n);
        assert_eq!(cube.ny, 4);
        assert_eq!(cube.nz, 1);
        assert_eq!(cube.object, "TNG50-Sub488530");
        assert_eq!(cube.ctype[0], "VELO");
        assert_eq!(cube.cunit[0], "km/s");
        assert!((cube.crval[0] - (-300.0)).abs() < 1e-4);
        assert!((cube.cdelt[0] - 5.0).abs() < 1e-4);

        // Check row values match expected WAVE_OBS_A, FLUX, ERROR, TAU
        for i in [0, 30, 60, 63, n - 1] {
            let expected_wave = meta.lambda_rest_a * (1.0 + meta.redshift) * (1.0 + vel[i] / C_KMS);
            let w = cube.get(i, 0, 0).unwrap() as f64;
            let f = cube.get(i, 1, 0).unwrap() as f64;
            let e = cube.get(i, 2, 0).unwrap() as f64;
            let t = cube.get(i, 3, 0).unwrap() as f64;
            assert!((w - expected_wave).abs() < 1e-3, "wave mismatch at {i}: {w} vs {expected_wave}");
            assert!((f - flux[i]).abs() < 1e-5, "flux mismatch at {i}: {f} vs {}", flux[i]);
            assert!((e - err[i]).abs() < 1e-5, "err mismatch at {i}: {e} vs {}", err[i]);
            assert!((t - tau[i]).abs() < 1e-4, "tau mismatch at {i}: {t} vs {}", tau[i]);
        }
    }

    #[test]
    fn test_format_spectrum_ascii_columns_and_metadata() {
        let vel = vec![-100.0, 0.0, 100.0];
        let flux = vec![1.0, 0.45, 0.98];
        let err = vec![0.03, 0.03, 0.03];
        let tau = vec![0.0, -0.45_f64.ln(), -0.98_f64.ln()];
        let meta = SpectrumExportMeta {
            object: "cgm-488530".to_string(),
            ion: "HI_1216".to_string(),
            lambda_rest_a: 1215.6701,
            redshift: 0.5,
            resolving_power: 20_000.0,
            snr: 33.3,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };

        let text = format_spectrum_ascii(&vel, &flux, &err, &tau, &meta);
        assert!(text.contains("# OBJECT: cgm-488530"));
        assert!(text.contains("# ION: HI_1216"));
        assert!(text.contains("# LAMREST_A: 1215.670100"));
        assert!(text.contains("# REDSHIFT: 0.500000"));
        assert!(text.contains("v_kms\tlambda_rest_A\tlambda_obs_A\tflux\terror\ttau"));

        let data_lines: Vec<&str> = text
            .lines()
            .filter(|l| !l.starts_with('#') && !l.starts_with("v_kms"))
            .collect();
        assert_eq!(data_lines.len(), 3);
        let cols: Vec<f64> = data_lines[1]
            .split('\t')
            .map(|s| s.parse::<f64>().unwrap())
            .collect();
        assert_eq!(cols.len(), 6);
        assert!((cols[0] - 0.0).abs() < 1e-4);
        assert!((cols[1] - 1215.6701).abs() < 1e-4);
        assert!((cols[2] - 1215.6701 * 1.5).abs() < 1e-4);
        assert!((cols[3] - 0.45).abs() < 1e-5);
        assert!((cols[4] - 0.03).abs() < 1e-5);
        assert!((cols[5] - (-0.45_f64.ln())).abs() < 1e-5);
    }

    #[test]
    fn test_write_spectrum_fits_1d_rejects_too_short() {
        let meta = SpectrumExportMeta::default();
        assert!(write_spectrum_fits_1d(&[0.0], &[1.0], &[], &[], &meta).is_err());
    }

    #[test]
    fn test_write_image_fits_2d_128x128_bit_exact_roundtrip() {
        let w = 128usize;
        let h = 128usize;
        let mut data = Vec::with_capacity(w * h);
        for y in 0..h {
            for x in 0..w {
                let fx = (x as f32 - 63.5) / 32.0;
                let fy = (y as f32 - 63.5) / 32.0;
                // Signed values (e.g., Faraday RM) + wide dynamic range
                data.push((fx * 125.5 - fy * 80.25) * (-0.2 * (fx * fx + fy * fy)).exp());
            }
        }
        let meta = ImageFitsMeta {
            object: "TNG-Cluster-001".to_string(),
            bunit: "rad m^-2".to_string(),
            ctype1: "OFFSET-X".to_string(),
            ctype2: "OFFSET-Y".to_string(),
            cunit1: "kpc".to_string(),
            cunit2: "kpc".to_string(),
            crpix1: 64.5,
            crpix2: 64.5,
            crval1: 0.0,
            crval2: 0.0,
            cdelt1: 23.4375,
            cdelt2: 23.4375,
            redshift: 0.05,
            map_kind: "faraday_rm".to_string(),
            view: "face".to_string(),
            deposition: None,
        };

        let bytes = write_image_fits_2d(&data, w, h, &meta);
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        assert_eq!(
            bytes.len(),
            FITS_BLOCK_BYTES + (w * h * 4).div_ceil(FITS_BLOCK_BYTES) * FITS_BLOCK_BYTES
        );

        let hdr_str = std::str::from_utf8(&bytes[..FITS_BLOCK_BYTES]).unwrap();
        assert!(hdr_str.starts_with("SIMPLE  =                    T"));
        assert!(hdr_str.contains("BITPIX  =                  -32"));
        assert!(hdr_str.contains("NAXIS   =                    2"));
        assert!(hdr_str.contains("NAXIS1  =                  128"));
        assert!(hdr_str.contains("NAXIS2  =                  128"));
        assert!(hdr_str.contains("BUNIT   = 'rad m^-2'"));
        assert!(hdr_str.contains("CUNIT1  = 'kpc     '"));
        assert!(hdr_str.contains("CUNIT2  = 'kpc     '"));
        assert!(hdr_str.contains("ORIGIN  = 'HaloSight'"));

        // Round-trip through pure-Rust fits_loader
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!((cube.nx, cube.ny, cube.nz), (w, h, 1));
        assert_eq!(cube.object, "TNG-Cluster-001");
        assert_eq!(cube.unit, "rad m^-2");
        assert_eq!(cube.ctype[0], "OFFSET-X");
        assert_eq!(cube.ctype[1], "OFFSET-Y");
        assert_eq!(cube.cunit[0], "kpc");
        assert_eq!(cube.cunit[1], "kpc");
        assert!((cube.crpix[0] - 64.5).abs() < 1e-6);
        assert!((cube.crpix[1] - 64.5).abs() < 1e-6);
        assert!((cube.crval[0] - 0.0).abs() < 1e-6);
        assert!((cube.cdelt[0] - 23.4375).abs() < 1e-4);
        assert!((cube.cdelt[1] - 23.4375).abs() < 1e-4);
        assert_eq!(cube.data.len(), w * h);

        // Verify bit-for-bit f32 pixel equality
        for y in 0..h {
            for x in 0..w {
                let expected = data[y * w + x];
                let got = cube.get(x, y, 0).unwrap();
                assert_eq!(
                    got.to_bits(),
                    expected.to_bits(),
                    "bit mismatch at ({x}, {y}): got {got} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn test_card_string_preserves_closing_quote_under_heavy_escaping() {
        let quotes = "'".repeat(50);
        let card = card_string("OBJECT", &quotes, "Target");
        let s = std::str::from_utf8(&card).unwrap();
        assert_eq!(s.len(), FITS_CARD_BYTES);
        let rhs = &s[10..];
        let trimmed = rhs.trim_end();
        assert!(trimmed.starts_with('\''));
        assert!(
            trimmed.ends_with('\''),
            "closing single quote was truncated: {s}"
        );
    }

    #[test]
    fn test_format_spectrum_ascii_sanitizes_non_finite_and_newlines() {
        let meta = SpectrumExportMeta {
            object: "Halo\nINJECTED_ROW".to_string(),
            ion: "OVI\r\n1032".to_string(),
            lambda_rest_a: f64::NAN,
            redshift: f64::INFINITY,
            resolving_power: f64::NEG_INFINITY,
            snr: f64::NAN,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };
        let text = format_spectrum_ascii(
            &[f64::NAN, f64::INFINITY],
            &[1.0, 0.5],
            &[],
            &[],
            &meta,
        );
        assert!(text.contains("# HaloSight -- 1D Absorption Spectrum"));
        assert!(!text.contains("NaN"));
        assert!(!text.contains("inf"));
        assert!(!text.lines().any(|l| l.starts_with("INJECTED_ROW")));
    }

    #[test]
    fn test_fits_card_builders_multibyte_utf8_keyword_no_panic() {
        // Multi-byte UTF-8 character straddling byte offset 8 (7 ASCII bytes + 2-byte 'é')
        let kw = "ABCDEFGéXYZ";
        for card in [
            card_logical(kw, true, "logical"),
            card_int(kw, 42, "int"),
            card_float(kw, 12.5, "float"),
            card_string(kw, "val", "string"),
        ] {
            let s = std::str::from_utf8(&card).expect("FITS card must be valid ASCII/UTF-8");
            assert_eq!(s.len(), FITS_CARD_BYTES);
            assert_eq!(&s[8..10], "= ");
        }
    }

    #[test]
    fn test_write_image_fits_2d_and_spectrum_1d_preserve_ieee_nan() {
        let data = vec![1.5_f32, f32::NAN, -2.0_f32, f32::INFINITY];
        let meta = ImageFitsMeta {
            object: "NaNTest".to_string(),
            bunit: "Jy".to_string(),
            ctype1: "RA---SIN".to_string(),
            ctype2: "DEC--SIN".to_string(),
            cunit1: "deg".to_string(),
            cunit2: "deg".to_string(),
            crpix1: 1.5,
            crpix2: 1.5,
            crval1: 180.0,
            crval2: -30.0,
            cdelt1: -0.001,
            cdelt2: 0.001,
            redshift: 0.0,
            map_kind: "flux".to_string(),
            view: "face".to_string(),
            deposition: None,
        };
        let bytes = write_image_fits_2d(&data, 2, 2, &meta);
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert!((cube.get(0, 0, 0).unwrap() - 1.5).abs() < 1e-6);
        assert!(cube.get(1, 0, 0).unwrap().is_nan(), "NaN pixel must be preserved as IEEE NaN");
        assert!((cube.get(0, 1, 0).unwrap() - (-2.0)).abs() < 1e-6);
        assert!(cube.get(1, 1, 0).unwrap().is_nan(), "Inf pixel must be encoded as IEEE NaN, not 0.0");

        let spec_meta = SpectrumExportMeta {
            object: "QSO".to_string(),
            ion: "HI".to_string(),
            lambda_rest_a: 1215.67,
            redshift: 0.1,
            resolving_power: 20000.0,
            snr: 10.0,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };
        let spec_bytes = write_spectrum_fits_1d(
            &[-10.0, 0.0, 10.0],
            &[1.0, f64::NAN, 0.5],
            &[0.1, 0.1, 0.1],
            &[0.0, f64::NAN, 0.69],
            &spec_meta,
        )
        .unwrap();
        let spec_cube = parse_fits_cube_from_bytes(&spec_bytes).unwrap();
        assert!(spec_cube.get(1, 1, 0).unwrap().is_nan(), "1D spectrum flux NaN must be preserved");
        assert!(spec_cube.get(1, 3, 0).unwrap().is_nan(), "1D spectrum tau NaN must be preserved");
    }

    #[test]
    fn test_fits_keyword_sanitization_and_reserved_extra_card_filtering() {
        // Every card produced from messy keywords stays strictly 80 printable ASCII bytes
        // with only [A-Z0-9_-] padded right with spaces in bytes 0..8.
        for raw_kw in [
            "lowerkey",
            "a=b/c'd",
            "foo bar",
            "VERY_LONG_KEYWORD_12345",
            "A\nB\tC\0D",
            "===",
            "",
        ] {
            for card in [
                card_logical(raw_kw, true, "c\nm"),
                card_int(raw_kw, i64::MIN, "min"),
                card_float(raw_kw, f64::MAX, "max"),
                card_string(raw_kw, "val/'with'quotes\n\té", "x".repeat(120).as_str()),
            ] {
                assert_eq!(card.len(), FITS_CARD_BYTES);
                assert!(card.iter().all(|&b| (0x20..=0x7E).contains(&b)));
                let kw_field = std::str::from_utf8(&card[..8]).unwrap();
                let trimmed = kw_field.trim_end_matches(' ');
                assert!(
                    trimmed
                        .bytes()
                        .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit() || b == b'-' || b == b'_'),
                    "invalid keyword bytes in '{kw_field}' from '{raw_kw}'"
                );
                assert_eq!(&card[8..10], b"= ");
            }
        }

        // write_image_fits_2d_with_cards drops empty/reserved extras and sanitizes valid extras
        let extras = vec![
            ("END".to_string(), "bad".to_string()),
            ("simple".to_string(), "F".to_string()),
            ("BITPIX".to_string(), "8".to_string()),
            ("NAXIS".to_string(), "0".to_string()),
            ("NAXIS1".to_string(), "999".to_string()),
            ("NAXIS2".to_string(), "999".to_string()),
            ("NAXIS3".to_string(), "1".to_string()),
            ("NAXIS999".to_string(), "1".to_string()),
            ("PCOUNT".to_string(), "0".to_string()),
            ("GCOUNT".to_string(), "1".to_string()),
            ("BSCALE".to_string(), "1.0".to_string()),
            ("BZERO".to_string(), "0.0".to_string()),
            ("BLANK".to_string(), "-1".to_string()),
            ("GROUPS".to_string(), "F".to_string()),
            ("XTENSION".to_string(), "IMAGE".to_string()),
            ("OBJECT".to_string(), "Override".to_string()),
            ("BUNIT".to_string(), "K".to_string()),
            ("CTYPE1".to_string(), "RA---TAN".to_string()),
            ("ORIGIN".to_string(), "Other".to_string()),
            ("DEPOSIT".to_string(), "cic".to_string()),
            ("EXTEND".to_string(), "F".to_string()),
            ("COMMENT".to_string(), "skip".to_string()),
            ("HISTORY".to_string(), "skip".to_string()),
            ("CONTINUE".to_string(), "skip".to_string()),
            ("===".to_string(), "skip".to_string()),
            ("my=key".to_string(), "ok'1".to_string()),
        ];
        let bytes = write_image_fits_2d_with_cards(
            &[1.0_f32, 2.0, 3.0, 4.0],
            2,
            2,
            &ImageFitsMeta {
                object: "\n\t\u{00e9}".to_string(),
                ..ImageFitsMeta::default()
            },
            &extras,
        );
        assert_eq!(bytes.len() % FITS_BLOCK_BYTES, 0);
        let hdr = std::str::from_utf8(&bytes[..FITS_BLOCK_BYTES]).unwrap();
        let cards: Vec<&str> = hdr
            .as_bytes()
            .as_chunks::<FITS_CARD_BYTES>()
            .0
            .iter()
            .map(|c| std::str::from_utf8(c).unwrap())
            .collect();
        assert_eq!(cards.iter().filter(|c| c.starts_with("SIMPLE  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("BITPIX  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("NAXIS   ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("NAXIS1  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("NAXIS2  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("OBJECT  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("BUNIT   ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("CTYPE1  ")).count(), 1);
        assert_eq!(cards.iter().filter(|c| c.starts_with("ORIGIN  ")).count(), 1);
        for dropped in [
            "NAXIS3  ", "NAXIS999", "PCOUNT  ", "GCOUNT  ", "BSCALE  ", "BZERO   ",
            "BLANK   ", "GROUPS  ", "XTENSION", "DEPOSIT ",
        ] {
            assert_eq!(
                cards.iter().filter(|c| c.starts_with(dropped)).count(),
                0,
                "reserved extra keyword '{dropped}' should be dropped"
            );
        }
        assert_eq!(cards.iter().filter(|c| c.starts_with("END     ")).count(), 1);
        assert!(cards.iter().any(|c| c.starts_with("MYKEY   = 'ok''1   '")));

        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!(cube.object, "CGS-Projection");
        assert_eq!(cube.data, vec![1.0, 2.0, 3.0, 4.0]);
    }

    #[test]
    fn test_card_string_roundtrip_escaping_and_format_f64_bounds() {
        // Exact round-trip for 33 single quotes (66 escaped bytes + 2 quotes = 68 <= 70)
        // and safe non-splitting truncation for 34 single quotes
        for (n_quotes, expected_roundtrip) in [(33usize, 33usize), (34usize, 33usize)] {
            let val = "'".repeat(n_quotes);
            let meta = ImageFitsMeta {
                object: val,
                bunit: "erg/s/cm2/A".to_string(),
                ..ImageFitsMeta::default()
            };
            let bytes = write_image_fits_2d(&[1.0_f32], 1, 1, &meta);
            let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
            assert_eq!(cube.object, "'".repeat(expected_roundtrip));
            assert_eq!(cube.unit, "erg/s/cm2/A");
        }

        // Embedded leading/trailing quotes + overlong string (>64 chars)
        let meta = ImageFitsMeta {
            object: "'NGC/1234'".to_string(),
            map_kind: "x".repeat(100),
            ..ImageFitsMeta::default()
        };
        let bytes = write_image_fits_2d(&[2.5_f32], 1, 1, &meta);
        assert!(bytes[..FITS_BLOCK_BYTES]
            .iter()
            .all(|&b| (0x20..=0x7E).contains(&b)));
        let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
        assert_eq!(cube.object, "'NGC/1234'");

        // format_fits_f64 always fits in 20 chars and sanitizes non-finite scalars
        for v in [
            0.0,
            -0.0,
            1e-4,
            9.99999999e8,
            f64::MAX,
            f64::MIN,
            f64::MIN_POSITIVE,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
        ] {
            let s = format_fits_f64(v);
            assert!(s.len() <= 20, "format_fits_f64({v}) exceeded 20 chars: '{s}'");
            assert!(s.parse::<f64>().unwrap().is_finite());
        }
        assert_eq!(format_fits_f64(-0.0), "0.0");
        assert_eq!(format_fits_f64(f64::NAN), "0.0");
        assert_eq!(format_fits_f64(f64::INFINITY), "0.0");
        assert_eq!(format_fits_f64(f64::NEG_INFINITY), "0.0");
    }

    #[test]
    fn test_writers_handle_empty_short_and_non_finite_roundtrips() {
        // 0x0 with empty slice clamps to 1x1 NaN valid FITS
        let empty_img = write_image_fits_2d(&[], 0, 0, &ImageFitsMeta::default());
        assert_eq!(empty_img.len(), FITS_BLOCK_BYTES * 2);
        let cube_empty = parse_fits_cube_from_bytes(&empty_img).unwrap();
        assert_eq!((cube_empty.nx, cube_empty.ny, cube_empty.nz), (1, 1, 1));
        assert!(cube_empty.data[0].is_nan());
        assert_eq!(cube_empty.finite_count, 0);

        // Short slice + -Inf/+Inf/NaN pads missing tail with NaN and never leaks ±Inf
        let partial_img = write_image_fits_2d(
            &[1.0_f32, f32::NEG_INFINITY, f32::INFINITY],
            2,
            2,
            &ImageFitsMeta {
                bunit: "DIMENSIONLESS".to_string(),
                crpix1: f64::NAN,
                crpix2: f64::INFINITY,
                crval1: f64::NEG_INFINITY,
                cdelt1: 0.0,
                cdelt2: f64::NAN,
                redshift: f64::INFINITY,
                ..ImageFitsMeta::default()
            },
        );
        let cube_p = parse_fits_cube_from_bytes(&partial_img).unwrap();
        assert_eq!(cube_p.unit, "");
        assert_eq!(cube_p.data[0], 1.0);
        assert!(cube_p.data[1].is_nan());
        assert!(cube_p.data[2].is_nan());
        assert!(cube_p.data[3].is_nan());
        assert!(cube_p.data.iter().all(|v| !v.is_infinite()));
        assert!(cube_p.crpix[0].is_finite() && cube_p.cdelt[0].is_finite());

        // 1D spectrum with non-ASCII-only metadata, negative/non-finite error, huge velocities
        let spec_meta = SpectrumExportMeta {
            object: "\n\t\u{00e9}".to_string(),
            ion: "\r\u{03bb}".to_string(),
            lambda_rest_a: 1e30,
            redshift: 1e20,
            resolving_power: f64::NAN,
            snr: -5.0,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };
        let spec_bytes = write_spectrum_fits_1d(
            &[-1e308, 0.0, 1e308],
            &[f64::NEG_INFINITY, 0.5, f64::INFINITY],
            &[-0.1, f64::INFINITY, 0.05],
            &[f64::NAN, 1e300, -1.0],
            &spec_meta,
        )
        .unwrap();
        let spec_cube = parse_fits_cube_from_bytes(&spec_bytes).unwrap();
        assert_eq!(spec_cube.object, "CGS-Sightline");
        assert!(spec_cube.data.iter().all(|v| !v.is_infinite()));
        assert!(spec_cube.get(0, 0, 0).unwrap().is_nan(), "f64->f32 overflow wavelength -> NaN");
        assert!(spec_cube.get(0, 1, 0).unwrap().is_nan(), "-Inf flux -> NaN");
        assert!((spec_cube.get(1, 1, 0).unwrap() - 0.5).abs() < 1e-6);
        assert!(spec_cube.get(2, 1, 0).unwrap().is_nan(), "+Inf flux -> NaN");
        assert!(spec_cube.get(0, 2, 0).unwrap().is_nan(), "negative error -> NaN");
        assert!(spec_cube.get(1, 2, 0).unwrap().is_nan(), "+Inf error -> NaN");
        assert!((spec_cube.get(2, 2, 0).unwrap() - 0.05).abs() < 1e-6);
        assert!(spec_cube.get(0, 3, 0).unwrap().is_nan(), "NaN tau -> NaN");
        assert!(spec_cube.get(1, 3, 0).unwrap().is_nan(), "overflow tau -> NaN");
        assert!(spec_cube.get(2, 3, 0).unwrap().is_nan(), "negative tau -> NaN");
        assert!(spec_cube.cdelt[0].is_finite());
    }
}
