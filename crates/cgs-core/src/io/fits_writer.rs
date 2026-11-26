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
    /// Continuum signal-to-noise ratio per pixel (`SNR` card).
    pub snr: f64,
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

/// Build a standard 80-byte FITS logical header card (`T` / `F` at column 30).
fn card_logical(keyword: &str, val: bool, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format!("{:<8}", &keyword[..keyword.len().min(8)]);
    let sym = if val { 'T' } else { 'F' };
    let line = format!("{kw}= {sym:>20} / {comment}");
    finalize_card(&line)
}

/// Build a standard 80-byte FITS integer header card (right-aligned in columns 11..=30).
fn card_int(keyword: &str, val: i64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format!("{:<8}", &keyword[..keyword.len().min(8)]);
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
    format!("{v:.10E}")
}

/// Build a standard 80-byte FITS floating-point header card (right-aligned in columns 11..=30).
fn card_float(keyword: &str, val: f64, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format!("{:<8}", &keyword[..keyword.len().min(8)]);
    let num = format_fits_f64(val);
    let line = format!("{kw}= {num:>20} / {comment}");
    finalize_card(&line)
}

/// Build a standard 80-byte FITS string header card (single-quoted, escaped `''`, min 8 chars).
fn card_string(keyword: &str, val: &str, comment: &str) -> [u8; FITS_CARD_BYTES] {
    let kw = format!("{:<8}", &keyword[..keyword.len().min(8)]);
    let clean = sanitize_fits_ascii(val, 40);
    let escaped = clean.replace('\'', "''");
    let padded = if escaped.len() < 8 {
        format!("{escaped:<8}")
    } else {
        escaped
    };
    let quoted = format!("'{padded}'");
    let line = if quoted.len() < 20 {
        format!("{kw}= {quoted:<20} / {comment}")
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
        1.0 / meta.snr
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
        let f = if flux[i].is_finite() { flux[i] } else { 1.0 };
        let e = error
            .get(i)
            .copied()
            .filter(|x| x.is_finite() && *x >= 0.0)
            .unwrap_or(default_err);
        let t = tau
            .get(i)
            .copied()
            .filter(|x| x.is_finite() && *x >= 0.0)
            .unwrap_or_else(|| {
                if f >= 1.0 {
                    0.0
                } else {
                    -(f.max(EXPORT_TAU_FLUX_FLOOR)).ln()
                }
            });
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

    let resolved = resolve_pixel_arrays(vel_kms, flux, error, tau, meta);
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
    let object_str = if meta.object.trim().is_empty() {
        "CGS-Sightline"
    } else {
        meta.object.trim()
    };
    let ion_str = if meta.ion.trim().is_empty() {
        "HI_1216"
    } else {
        meta.ion.trim()
    };

    let cards: Vec<[u8; FITS_CARD_BYTES]> = vec![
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
        card_float("RESOLV", r_card, "Spectral resolving power R = lambda / dlambda"),
        card_float("SNR", snr_card, "Continuum signal-to-noise ratio per pixel"),
        card_string("CTYPE1", "VELO", "Velocity coordinate along dispersion axis"),
        card_string("CUNIT1", "km/s", "Velocity unit"),
        card_float("CRPIX1", 1.0, "Reference pixel (1-indexed)"),
        card_float("CRVAL1", crval1, "[km/s] Velocity at reference pixel"),
        card_float("CDELT1", cdelt1, "[km/s] Velocity increment per pixel"),
        card_string("ROW1", "WAVE_OBS_A", "Row 1: Observed wavelength [Angstrom]"),
        card_string("ROW2", "FLUX", "Row 2: Continuum-normalized flux"),
        card_string("ROW3", "ERROR", "Row 3: 1-sigma flux uncertainty"),
        card_string("ROW4", "TAU", "Row 4: Optical depth tau(v)"),
        card_string("ORIGIN", "Cosmic Gas Studio", "FITS file originator"),
        finalize_card("END"),
    ];

    let header_raw_bytes = cards.len() * FITS_CARD_BYTES;
    let header_blocks = header_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let header_padded_bytes = header_blocks * FITS_BLOCK_BYTES;

    let data_raw_bytes = n * 4 * std::mem::size_of::<f32>();
    let data_blocks = data_raw_bytes.div_ceil(FITS_BLOCK_BYTES);
    let data_padded_bytes = data_blocks * FITS_BLOCK_BYTES;

    let mut out = Vec::with_capacity(header_padded_bytes + data_padded_bytes);
    for card in &cards {
        out.extend_from_slice(card);
    }
    out.resize(header_padded_bytes, b' ');

    // Write 4 rows x n_pix in FITS Fortran order (NAXIS1 fastest = pixel index along each row)
    for row in [lam_obs, f_arr, e_arr, t_arr] {
        for &val in row {
            let f = if val.is_finite() { val as f32 } else { 0.0_f32 };
            out.extend_from_slice(&f.to_be_bytes());
        }
    }
    out.resize(header_padded_bytes + data_padded_bytes, 0u8);

    Ok(out)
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
    let resolved = resolve_pixel_arrays(vel_kms, flux, error, tau, meta);
    let v_arr = &resolved.vel;
    let lam_rest = &resolved.lam_rest;
    let lam_obs = &resolved.lam_obs;
    let f_arr = &resolved.flux;
    let e_arr = &resolved.error;
    let t_arr = &resolved.tau;
    let n = v_arr.len();
    let object_str = if meta.object.trim().is_empty() {
        "CGS-Sightline"
    } else {
        meta.object.trim()
    };
    let ion_str = if meta.ion.trim().is_empty() {
        "HI_1216"
    } else {
        meta.ion.trim()
    };

    let mut out = String::with_capacity(512 + n * 64);
    let _ = writeln!(
        out,
        "# Cosmic Gas Studio -- 1D Absorption Spectrum (VPFIT / linetools ASCII)"
    );
    let _ = writeln!(out, "# OBJECT: {object_str}");
    let _ = writeln!(out, "# ION: {ion_str}");
    let _ = writeln!(out, "# LAMREST_A: {:.6}", meta.lambda_rest_a);
    let _ = writeln!(out, "# REDSHIFT: {:.6}", meta.redshift);
    let _ = writeln!(out, "# RESOLV: {:.1}", meta.resolving_power);
    let _ = writeln!(out, "# SNR: {:.2}", meta.snr);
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
        assert!(hdr_str.contains("ORIGIN  = 'Cosmic Gas Studio'"));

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
}
