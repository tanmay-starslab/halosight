//! Scientifically Exact CLOUDY c17.03 Line Emissivity & Surface Brightness Engine.
//!
//! Embeds the pre-computed CLOUDY c17.03 lookup table (FG11 UVB, GASS10 solar abundances,
//! `temet` `hydrogen.uvbPhotoionAtten` self-shielding) at $z = 0$ over 12 optical, NUV, FUV,
//! and X-ray emission lines:
//! - Grid shape: `(12 lines, 56 nH [-7.0..+4.0], 6 Z [-3.0..+1.0], 61 T [3.0..9.0])`
//! - Quantization: `u8` over `EPS_MIN = -48.0`, `EPS_MAX = -12.0` (`q == 0` -> `-60.0` negligible)
//! - Surface brightness conversion:
//!   $$\mathrm{SB} = \frac{1}{4\pi (1+z)^4 \cdot 4.254517\times 10^{10}} \int \epsilon \, ds_{\mathrm{cm}}
//!   \quad [\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}]$$

use serde::{Deserialize, Serialize};

/// Embedded CLOUDY c17.03 uint8 lookup table `(12, 56, 6, 61)` = 245,952 bytes.
static CLOUDY_LUT: &[u8] = include_bytes!("../data/cloudy_emissivity_z0.bin");

pub const NUM_LINES: usize = 12;
pub const NH_LEN: usize = 56;
pub const Z_LEN: usize = 6;
pub const T_LEN: usize = 61;

pub const NH_MIN: f64 = -7.0;
pub const NH_MAX: f64 = 4.0;
pub const Z_MIN: f64 = -3.0;
pub const Z_MAX: f64 = 1.0;
pub const T_MIN: f64 = 3.0;
pub const T_MAX: f64 = 9.0;

pub const EPS_MIN: f64 = -48.0;
pub const EPS_MAX: f64 = -12.0;
pub const EPS_NEGLIGIBLE: f64 = -60.0;
/// Width of the `nH` window used for the extrapolation slope beyond the table edges.
const NH_SLOPE_SPAN_DEX: f64 = 1.0;

/// $\log_{10}(4\pi \times 4.254517\times 10^{10}\,\mathrm{arcsec^2\,sr^{-1}})$.
pub const LOG10_4PI_ARCSEC2_PER_SR: f64 = 11.7280614585;
/// Solid angle conversion: $1\,\mathrm{sr} = 4.254517\times 10^{10}\,\mathrm{arcsec^2}$.
pub const ARCSEC2_PER_SR: f64 = 4.254517e10;
/// Centimeters per kiloparsec.
pub const CM_PER_KPC: f64 = 3.08567758e21;

pub const CLOUDY_PROVENANCE: &str =
    "CLOUDY c17.03 (z = 0 FG11 UVB, GASS10 solar abundances, temet self-shielding)";

/// Specification of one of the 12 embedded CLOUDY c17.03 emission lines.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct EmissionLineSpec {
    pub id: &'static str,
    pub label: &'static str,
    pub short: &'static str,
    pub wave_a: f64,
    pub band: &'static str,
    pub sb_min: f32,
    pub sb_max: f32,
}

/// All 12 CLOUDY c17.03 emission lines in exact LUT index order `0..12`.
pub const EMISSION_LINES: [EmissionLineSpec; NUM_LINES] = [
    EmissionLineSpec {
        id: "Ha_6563",
        label: "Hα 6563 Å",
        short: "Hα",
        wave_a: 6562.81,
        band: "Optical",
        sb_min: -21.5,
        sb_max: -14.5,
    },
    EmissionLineSpec {
        id: "Lya_1216",
        label: "Lyα 1216 Å",
        short: "Lyα",
        wave_a: 1215.67,
        band: "FUV",
        sb_min: -21.0,
        sb_max: -14.0,
    },
    EmissionLineSpec {
        id: "OII_3727",
        label: "[O II] 3727/29 Å",
        short: "[O II]",
        wave_a: 3727.42,
        band: "Optical",
        sb_min: -22.0,
        sb_max: -15.0,
    },
    EmissionLineSpec {
        id: "OIII_5007",
        label: "[O III] 5007 Å",
        short: "[O III]",
        wave_a: 5006.84,
        band: "Optical",
        sb_min: -22.0,
        sb_max: -15.0,
    },
    EmissionLineSpec {
        id: "NII_6583",
        label: "[N II] 6583 Å",
        short: "[N II]",
        wave_a: 6583.45,
        band: "Optical",
        sb_min: -22.5,
        sb_max: -15.5,
    },
    EmissionLineSpec {
        id: "MgII_2798",
        label: "Mg II 2796/03 Å",
        short: "Mg II",
        wave_a: 2798.0,
        band: "NUV",
        sb_min: -22.5,
        sb_max: -15.5,
    },
    EmissionLineSpec {
        id: "CIII_977",
        label: "C III 977 Å",
        short: "C III",
        wave_a: 977.02,
        band: "FUV",
        sb_min: -22.5,
        sb_max: -16.0,
    },
    EmissionLineSpec {
        id: "CIV_1548",
        label: "C IV 1548/51 Å",
        short: "C IV",
        wave_a: 1549.06,
        band: "FUV",
        sb_min: -23.0,
        sb_max: -16.5,
    },
    EmissionLineSpec {
        id: "OVI_1032",
        label: "O VI 1032/38 Å",
        short: "O VI",
        wave_a: 1033.82,
        band: "FUV",
        sb_min: -23.0,
        sb_max: -16.5,
    },
    EmissionLineSpec {
        id: "OVII_21.6",
        label: "O VII 21.6 Å",
        short: "O VII",
        wave_a: 21.602,
        band: "X-ray",
        sb_min: -24.0,
        sb_max: -17.5,
    },
    EmissionLineSpec {
        id: "OVIII_18.97",
        label: "O VIII 18.97 Å",
        short: "O VIII",
        wave_a: 18.971,
        band: "X-ray",
        sb_min: -24.0,
        sb_max: -17.0,
    },
    EmissionLineSpec {
        id: "FeXXV_1.85",
        label: "Fe XXV 1.85 Å",
        short: "Fe XXV",
        wave_a: 1.8504,
        band: "X-ray",
        sb_min: -24.5,
        sb_max: -16.5,
    },
];

/// Look up an emission line index (`0..12`) by its exact ID (case-insensitive) or common shorthand.
pub fn line_index_by_id(id: &str) -> Option<usize> {
    let trimmed = id.trim();
    for (idx, spec) in EMISSION_LINES.iter().enumerate() {
        if spec.id.eq_ignore_ascii_case(trimmed) {
            return Some(idx);
        }
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "ha" | "halpha" | "h_alpha" => Some(0),
        "lya" | "lyalpha" | "hi" | "h1" => Some(1),
        "oii" | "o2" => Some(2),
        "oiii" | "o3" => Some(3),
        "nii" | "n2" => Some(4),
        "mgii" | "mg2" => Some(5),
        "ciii" | "c3" => Some(6),
        "civ" | "c4" => Some(7),
        "ovi" | "o6" => Some(8),
        "ovii" | "o7" | "xray" => Some(9),
        "oviii" | "o8" => Some(10),
        "fexxv" | "fe25" => Some(11),
        _ => None,
    }
}

#[inline]
fn decode_u8(q: u8) -> f64 {
    if q == 0 {
        EPS_NEGLIGIBLE
    } else {
        EPS_MIN + (q as f64 / 255.0) * (EPS_MAX - EPS_MIN)
    }
}

#[inline]
fn lut_val(line_idx: usize, i_nh: usize, i_z: usize, i_t: usize) -> f64 {
    let flat = (((line_idx * NH_LEN + i_nh) * Z_LEN + i_z) * T_LEN) + i_t;
    decode_u8(CLOUDY_LUT[flat])
}

/// Exact trilinear interpolation in `(log10 nH, log10 Z/Zsun, log10 T)` returning
/// `log10(epsilon [erg s^-1 cm^-3])`.
///
/// Below/above the `nH` and `Z` axes the value is extrapolated log-linearly: in `nH` with the
/// slope over the last 1 dex of the table, in `Z` with the edge-cell (0.8 dex) slope. Clamping
/// instead would, e.g., give `Z = 1e-6 Zsun` gas the metal-line emissivity of `1e-3 Zsun` gas.
/// Edges touching the `q == 0` table floor, and `T`, are clamped.
///
/// shortcut: the slopes are bounded to `0..2` in `nH` (a two-body `n_e n_ion` scaling) and `0..1`
/// in `Z`. These are not physical limits (above `nH_max` the table's own O VI, C IV and O III
/// slopes reach 3 to 6), so extrapolation above the grid is conservative; upgrade with a CLOUDY
/// table that covers the needed `nH` range.
///
/// The table is computed with the `z = 0` FG11 UVB; callers apply it at any redshift.
#[inline]
pub fn log10_emissivity(line_idx: usize, log_nh: f64, log_z_sun: f64, log_t: f64) -> f64 {
    if line_idx >= NUM_LINES {
        return EPS_NEGLIGIBLE;
    }

    let x_nh = ((log_nh.clamp(NH_MIN, NH_MAX) - NH_MIN) / (NH_MAX - NH_MIN)) * (NH_LEN - 1) as f64;
    let x_z = ((log_z_sun.clamp(Z_MIN, Z_MAX) - Z_MIN) / (Z_MAX - Z_MIN)) * (Z_LEN - 1) as f64;
    let x_t = ((log_t.clamp(T_MIN, T_MAX) - T_MIN) / (T_MAX - T_MIN)) * (T_LEN - 1) as f64;

    let i0 = (x_nh.floor() as usize).min(NH_LEN - 2);
    let j0 = (x_z.floor() as usize).min(Z_LEN - 2);
    let k0 = (x_t.floor() as usize).min(T_LEN - 2);

    let fx = (x_nh - i0 as f64).clamp(0.0, 1.0);
    let fy = (x_z - j0 as f64).clamp(0.0, 1.0);
    let fz = (x_t - k0 as f64).clamp(0.0, 1.0);

    let c000 = lut_val(line_idx, i0, j0, k0);
    let c001 = lut_val(line_idx, i0, j0, k0 + 1);
    let c010 = lut_val(line_idx, i0, j0 + 1, k0);
    let c011 = lut_val(line_idx, i0, j0 + 1, k0 + 1);
    let c100 = lut_val(line_idx, i0 + 1, j0, k0);
    let c101 = lut_val(line_idx, i0 + 1, j0, k0 + 1);
    let c110 = lut_val(line_idx, i0 + 1, j0 + 1, k0);
    let c111 = lut_val(line_idx, i0 + 1, j0 + 1, k0 + 1);

    let c00 = c000 + (c001 - c000) * fz;
    let c01 = c010 + (c011 - c010) * fz;
    let c10 = c100 + (c101 - c100) * fz;
    let c11 = c110 + (c111 - c110) * fz;

    let c0 = c00 + (c01 - c00) * fy;
    let c1 = c10 + (c11 - c10) * fy;

    let mut log_eps = c0 + (c1 - c0) * fx;
    let corners = [c000, c001, c010, c011, c100, c101, c110, c111];
    if corners.iter().all(|&c| c > EPS_NEGLIGIBLE) {
        let nh_edge = log_nh.clamp(NH_MIN, NH_MAX);
        let d_nh = log_nh - nh_edge;
        if d_nh.is_finite() && d_nh != 0.0 {
            // Slope fitted over 1 dex inside the edge: one 0.2-dex u8 cell quantizes it in 0.7 steps.
            let nh_in = nh_edge - NH_SLOPE_SPAN_DEX.copysign(d_nh);
            let inner = log10_emissivity(line_idx, nh_in, log_z_sun.clamp(Z_MIN, Z_MAX), log_t);
            if inner > EPS_NEGLIGIBLE {
                let slope = (log_eps - inner) / (nh_edge - nh_in);
                log_eps += slope.clamp(0.0, 2.0) * d_nh;
            }
        }
        let d_z = log_z_sun - log_z_sun.clamp(Z_MIN, Z_MAX);
        if d_z.is_finite() && d_z != 0.0 {
            let dy = (c01 - c00) + ((c11 - c10) - (c01 - c00)) * fx;
            let slope = dy * (Z_LEN - 1) as f64 / (Z_MAX - Z_MIN);
            log_eps += slope.clamp(0.0, 1.0) * d_z;
        }
    }
    log_eps.max(EPS_NEGLIGIBLE)
}

/// Linear volume emissivity $\epsilon$ in `erg s^-1 cm^-3`.
#[inline]
pub fn emissivity_cgs(line_idx: usize, log_nh: f64, log_z_sun: f64, log_t: f64) -> f64 {
    let log_eps = log10_emissivity(line_idx, log_nh, log_z_sun, log_t);
    if log_eps <= EPS_NEGLIGIBLE + 0.5 {
        0.0
    } else {
        10.0_f64.powf(log_eps)
    }
}

/// Exact surface brightness `SB` in `erg s^-1 cm^-2 arcsec^-2` from a sightline integral
/// `integral_eps_ds_cgs = integral(epsilon * ds_cm)` at redshift `z`:
///
/// `SB = integral(epsilon * ds_cm) / (4 * pi * (1 + z)^4 * 4.254517e10)`
#[inline]
pub fn surface_brightness_cgs(integral_eps_ds_cgs: f64, redshift: f64) -> f64 {
    if integral_eps_ds_cgs <= 0.0 {
        return 0.0;
    }
    let zp1 = 1.0 + redshift.max(0.0);
    let denom = 4.0 * std::f64::consts::PI * zp1.powi(4) * ARCSEC2_PER_SR;
    integral_eps_ds_cgs / denom
}

/// Exact `log10(SB [erg s^-1 cm^-2 arcsec^-2])` from `integral(epsilon * ds_cm)` at redshift `z`.
#[inline]
pub fn log10_surface_brightness(integral_eps_ds_cgs: f64, redshift: f64) -> f64 {
    if integral_eps_ds_cgs <= 0.0 {
        return EPS_NEGLIGIBLE;
    }
    let zp1 = 1.0 + redshift.max(0.0);
    integral_eps_ds_cgs.log10() - LOG10_4PI_ARCSEC2_PER_SR - 4.0 * zp1.log10()
}

/// Compute `log10(SB [erg s^-1 cm^-2 arcsec^-2])` for a uniform slab of path length `ds_kpc`.
#[inline]
pub fn slab_log10_surface_brightness(
    line_idx: usize,
    log_nh: f64,
    log_z_sun: f64,
    log_t: f64,
    ds_kpc: f64,
    redshift: f64,
) -> f64 {
    let eps = emissivity_cgs(line_idx, log_nh, log_z_sun, log_t);
    log10_surface_brightness(eps * ds_kpc.max(0.0) * CM_PER_KPC, redshift)
}

/// Single CLOUDY c17.03 emission line prediction with projected surface brightness
/// and reference flagship facility detectability (`5-sigma` surface brightness threshold).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmissionLinePrediction {
    pub id: String,
    pub label: String,
    pub wavelength_a: f64,
    pub band: String,
    pub log_emissivity: f64,
    pub log_sb: f64,
    pub reference_facility: String,
    pub facility_limit_log_sb: f64,
    pub detectable: bool,
}

/// Complete 12-line CLOUDY c17.03 volume emissivity & projected surface brightness evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyEmissivitiesResponse {
    pub log_nh: f64,
    pub log_t: f64,
    pub log_z_sun: f64,
    pub path_kpc: f64,
    #[serde(default)]
    pub redshift: f64,
    pub provenance: String,
    pub lines: Vec<EmissionLinePrediction>,
}

/// Reference flagship observatory/instrument and 5-sigma surface brightness limit
/// (`log10(erg s^-1 cm^-2 arcsec^-2)`) for each of the 12 embedded CLOUDY c17.03 lines.
fn reference_facility_for_line(line_id: &str) -> (&'static str, f64) {
    match line_id {
        "Ha_6563" | "OIII_5007" | "OII_3727" | "NII_6583" => ("MUSE / KCWI", -19.0),
        "Lya_1216" => ("KCWI / MUSE", -19.0),
        "MgII_2798" => ("KCWI", -19.2),
        "CIII_977" | "CIV_1548" | "OVI_1032" => ("Aspera / HWO", -18.5),
        "OVII_21.6" | "OVIII_18.97" | "FeXXV_1.85" => ("Athena X-IFU", -20.0),
        _ => ("MUSE / KCWI", -19.0),
    }
}

/// Evaluate all 12 CLOUDY c17.03 emission lines at `(log10 nH, log10 T, log10 Z/Zsun)` over a
/// uniform path length `path_kpc` at cosmological redshift `redshift` from the exact embedded
/// `cloudy_emissivity_z0.bin` 4D lookup table.
///
/// - The embedded CLOUDY table already encodes metallicity dependence along its `Z` axis
///   (`Z_MIN = -3.0` to `Z_MAX = +1.0` dex solar): metal lines scale with `10^log_z_sun` while
///   the hydrogen recombination lines (`Ha_6563`, `Lya_1216`) remain invariant.
/// - Projected surface brightness in `erg s^-1 cm^-2 arcsec^-2` applies exact cosmological
///   $(1 + z)^{-4}$ Tolman surface-brightness dimming (Tolman 1930, PNAS 16, 511) directly in
///   log space before evaluating facility detectability:
///   `log_sb = log_emissivity + log10(path_kpc * CM_PER_KPC) - LOG10_4PI_ARCSEC2_PER_SR - 4 * log10(1 + z)`.
/// - `log_t` is clamped to `[T_MIN, T_MAX]`, while `log_nh` and `log_z_sun` are guarded to wide
///   finite ranges (`[-12.0, 8.0]` and `[-10.0, 2.0]`) so [`log10_emissivity`] can perform
///   log-linear extrapolation outside the CLOUDY table edges (e.g., primordial `Z = 10^-5 Z_sun`).
///   Non-positive or non-finite `path_kpc` defaults safely to `1.0` kpc; negative or non-finite
///   `redshift` clamps safely to `0.0`.
pub fn evaluate_all_emissivities_at_z(
    log_nh: f64,
    log_t: f64,
    log_z_sun: f64,
    path_kpc: f64,
    redshift: f64,
) -> CloudyEmissivitiesResponse {
    let log_nh_eff = if log_nh.is_finite() {
        log_nh.clamp(-12.0, 8.0)
    } else {
        NH_MIN
    };
    let log_t_eff = if log_t.is_finite() {
        log_t.clamp(T_MIN, T_MAX)
    } else {
        T_MIN
    };
    let log_z_eff = if log_z_sun.is_finite() {
        log_z_sun.clamp(-10.0, 2.0)
    } else {
        0.0
    };
    let path_kpc_eff = if path_kpc.is_finite() && path_kpc > 0.0 {
        path_kpc
    } else {
        1.0
    };
    let redshift_eff = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };

    let log_path_cm = (path_kpc_eff * CM_PER_KPC).log10();
    // Exact cosmological (1 + z)^-4 Tolman surface-brightness dimming (Tolman 1930, PNAS 16, 511).
    let tolman_dim_dex = 4.0 * (1.0 + redshift_eff).log10();
    let mut lines = Vec::with_capacity(NUM_LINES);

    for (idx, spec) in EMISSION_LINES.iter().enumerate() {
        let log_emissivity = log10_emissivity(idx, log_nh_eff, log_z_eff, log_t_eff);
        let log_sb = log_emissivity + log_path_cm - LOG10_4PI_ARCSEC2_PER_SR - tolman_dim_dex;
        let (facility, limit_log_sb) = reference_facility_for_line(spec.id);
        lines.push(EmissionLinePrediction {
            id: spec.id.to_string(),
            label: spec.label.to_string(),
            wavelength_a: spec.wave_a,
            band: spec.band.to_string(),
            log_emissivity,
            log_sb,
            reference_facility: facility.to_string(),
            facility_limit_log_sb: limit_log_sb,
            detectable: log_sb >= limit_log_sb,
        });
    }

    CloudyEmissivitiesResponse {
        log_nh: log_nh_eff,
        log_t: log_t_eff,
        log_z_sun: log_z_eff,
        path_kpc: path_kpc_eff,
        redshift: redshift_eff,
        provenance: CLOUDY_PROVENANCE.to_string(),
        lines,
    }
}

/// Evaluate all 12 CLOUDY c17.03 emission lines at `z = 0.0`.
///
/// Backwards-compatible wrapper around [`evaluate_all_emissivities_at_z`].
pub fn evaluate_all_emissivities(
    log_nh: f64,
    log_t: f64,
    log_z_sun: f64,
    path_kpc: f64,
) -> CloudyEmissivitiesResponse {
    evaluate_all_emissivities_at_z(log_nh, log_t, log_z_sun, path_kpc, 0.0)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_lut_dimensions_and_metadata() {
        assert_eq!(CLOUDY_LUT.len(), NUM_LINES * NH_LEN * Z_LEN * T_LEN);
        assert_eq!(EMISSION_LINES.len(), 12);
        assert_eq!(line_index_by_id("Ha_6563"), Some(0));
        assert_eq!(line_index_by_id("OVII_21.6"), Some(9));
        assert_eq!(line_index_by_id("FeXXV_1.85"), Some(11));
        assert_eq!(line_index_by_id("oviii_18.97"), Some(10));
    }

    #[test]
    fn test_cloudy_physical_benchmarks() {
        // H-alpha 6563 A at (nH = 1 cm^-3, T = 10^4.2 K, Z = Zsun) ~ -24.17 +/- 0.3
        let ha = log10_emissivity(0, 0.0, 0.0, 4.2);
        assert!(
            (ha - (-24.17)).abs() <= 0.3,
            "Ha_6563 log10(eps) = {ha:.4}, expected -24.17 +/- 0.3"
        );

        // O VII 21.6 A at (nH = 1e-3 cm^-3, T = 2e6 K, Z = Zsun) ~ -29.68 +/- 0.3
        let ovii = log10_emissivity(9, -3.0, 0.0, (2.0e6_f64).log10());
        assert!(
            (ovii - (-29.68)).abs() <= 0.3,
            "OVII_21.6 log10(eps) = {ovii:.4}, expected -29.68 +/- 0.3"
        );

        // Fe XXV 1.85 A at (nH = 1e-3 cm^-3, T = 3e7 K, Z = Zsun) ~ -30.59 +/- 0.3
        let fexxv = log10_emissivity(11, -3.0, 0.0, (3.0e7_f64).log10());
        assert!(
            (fexxv - (-30.59)).abs() <= 0.3,
            "FeXXV_1.85 log10(eps) = {fexxv:.4}, expected -30.59 +/- 0.3"
        );
    }

    #[test]
    fn test_surface_brightness_conversion_exact() {
        // Verify log10(4*pi*4.254517e10) consistency and (1+z)^-4 dimming
        let integral = 1.0e-5; // erg s^-1 cm^-2
        let sb_z0 = surface_brightness_cgs(integral, 0.0);
        let log_sb_z0 = log10_surface_brightness(integral, 0.0);
        assert!((sb_z0.log10() - log_sb_z0).abs() < 1e-5);

        // At z = 1, surface brightness dims by (1+1)^4 = 16 -> -1.20412 dex
        let log_sb_z1 = log10_surface_brightness(integral, 1.0);
        let expected_dim = 4.0 * 2.0_f64.log10();
        assert!(((log_sb_z0 - log_sb_z1) - expected_dim).abs() < 1e-9);

        // Slab helper: 10 kpc of H-alpha emitting gas at nH=1, T=10^4.2, Z=Zsun
        let slab_sb = slab_log10_surface_brightness(0, 0.0, 0.0, 4.2, 10.0, 0.0);
        // eps ~ 10^-24.17, ds = 3.08568e22 cm -> integral ~ 10^-1.68 -> SB ~ 10^-13.41
        assert!(slab_sb > -15.0 && slab_sb < -12.0, "Unexpected Ha slab SB: {slab_sb}");
    }

    #[test]
    fn test_evaluate_all_emissivities_returns_12_finite_lines() {
        let resp = evaluate_all_emissivities(-2.5, 4.5, -0.5, 15.0);
        assert_eq!(resp.lines.len(), NUM_LINES);
        assert!((resp.log_nh - (-2.5)).abs() < 1e-12);
        assert!((resp.log_t - 4.5).abs() < 1e-12);
        assert!((resp.log_z_sun - (-0.5)).abs() < 1e-12);
        assert!((resp.path_kpc - 15.0).abs() < 1e-12);
        assert_eq!(resp.provenance, CLOUDY_PROVENANCE);

        for (line, spec) in resp.lines.iter().zip(EMISSION_LINES.iter()) {
            assert_eq!(line.id, spec.id);
            assert_eq!(line.label, spec.label);
            assert!((line.wavelength_a - spec.wave_a).abs() < 1e-12);
            assert_eq!(line.band, spec.band);
            assert!(
                line.log_emissivity.is_finite(),
                "non-finite log_emissivity for {}",
                line.id
            );
            assert!(line.log_sb.is_finite(), "non-finite log_sb for {}", line.id);
            assert!(!line.reference_facility.is_empty());
            assert!(line.facility_limit_log_sb.is_finite());
            assert_eq!(line.detectable, line.log_sb >= line.facility_limit_log_sb);
        }
    }

    #[test]
    fn test_cool_warm_ionized_gas_strong_ha_and_lya() {
        let resp = evaluate_all_emissivities(-1.0, 4.1, 0.0, 10.0);
        let ha = resp.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        let lya = resp.lines.iter().find(|l| l.id == "Lya_1216").unwrap();

        assert!(
            ha.log_sb > -20.0,
            "Expected strong Ha_6563 SB > -20.0 for cool ionized gas, got {:.3}",
            ha.log_sb
        );
        assert!(
            lya.log_sb > -20.0,
            "Expected strong Lya_1216 SB > -20.0 for cool ionized gas, got {:.3}",
            lya.log_sb
        );
        assert!(ha.detectable, "Expected Ha_6563 detectable by MUSE / KCWI");
        assert!(lya.detectable, "Expected Lya_1216 detectable by KCWI / MUSE");
    }

    #[test]
    fn test_warm_hot_gas_strong_ovi_vs_cool_gas() {
        let warm_hot = evaluate_all_emissivities(-3.0, 5.45, -0.5, 10.0);
        let cool = evaluate_all_emissivities(-3.0, 4.0, -0.5, 10.0);

        let ovi_wh = warm_hot.lines.iter().find(|l| l.id == "OVI_1032").unwrap();
        let ovi_cool = cool.lines.iter().find(|l| l.id == "OVI_1032").unwrap();

        assert!(
            ovi_wh.log_emissivity > ovi_cool.log_emissivity + 10.0,
            "Expected OVI_1032 in warm-hot gas ({:.3}) >> cool gas ({:.3})",
            ovi_wh.log_emissivity,
            ovi_cool.log_emissivity
        );
        assert!(
            ovi_wh.log_sb > ovi_cool.log_sb + 10.0,
            "Expected OVI_1032 SB in warm-hot gas ({:.3}) >> cool gas ({:.3})",
            ovi_wh.log_sb,
            ovi_cool.log_sb
        );
        assert!(ovi_wh.detectable, "Expected warm-hot OVI_1032 detectable");
        assert!(!ovi_cool.detectable, "Expected cool OVI_1032 not detectable");
    }

    #[test]
    fn test_metallicity_scaling_metals_linear_hydrogen_invariant() {
        // Test OIII_5007 at warm photoionized T=10^4.5 K, OVI_1032 at T=10^5.45 K,
        // OVII_21.6 at hot halo T=10^6.3 K, and Ha_6563 at cool ionized T=10^4.1 K.
        // Note: u8 LUT quantization is 36/255 = 0.141 dex per step, so a +1.0 dex Z shift
        // scales metal lines by +1.0 +/- 0.1 dex while H lines remain invariant (< 0.05 dex).
        let metal_cases = [
            ("OIII_5007", -2.0, 4.5),
            ("OVI_1032", -3.0, 5.45),
            ("OVII_21.6", -3.0, 6.3),
        ];

        for (line_id, log_nh, log_t) in metal_cases {
            let low_z = evaluate_all_emissivities(log_nh, log_t, -1.0, 10.0);
            let solar_z = evaluate_all_emissivities(log_nh, log_t, 0.0, 10.0);
            let l_low = low_z.lines.iter().find(|l| l.id == line_id).unwrap();
            let l_sol = solar_z.lines.iter().find(|l| l.id == line_id).unwrap();
            let delta_eps = l_sol.log_emissivity - l_low.log_emissivity;
            let delta_sb = l_sol.log_sb - l_low.log_sb;
            assert!(
                (delta_eps - 1.0).abs() < 0.1,
                "{line_id}: expected +1.0 dex emissivity scaling for +1.0 dex Z, got {delta_eps:+.4}"
            );
            assert!(
                (delta_sb - 1.0).abs() < 0.1,
                "{line_id}: expected +1.0 dex SB scaling for +1.0 dex Z, got {delta_sb:+.4}"
            );
        }

        let ha_low = evaluate_all_emissivities(-1.0, 4.1, -1.0, 10.0);
        let ha_sol = evaluate_all_emissivities(-1.0, 4.1, 0.0, 10.0);
        for h_id in ["Ha_6563", "Lya_1216"] {
            let l_low = ha_low.lines.iter().find(|l| l.id == h_id).unwrap();
            let l_sol = ha_sol.lines.iter().find(|l| l.id == h_id).unwrap();
            let delta = (l_sol.log_emissivity - l_low.log_emissivity).abs();
            assert!(
                delta < 0.05,
                "{h_id}: expected H line invariant with metallicity (< 0.05 dex), got {delta:.4}"
            );
        }
    }

    #[test]
    fn test_path_length_doubling_exact_log10_2_shift() {
        let r1 = evaluate_all_emissivities(-2.0, 4.5, -0.5, 10.0);
        let r2 = evaluate_all_emissivities(-2.0, 4.5, -0.5, 20.0);
        let expected_shift = 2.0_f64.log10(); // 0.3010299956639812

        assert_eq!(r1.lines.len(), NUM_LINES);
        assert_eq!(r2.lines.len(), NUM_LINES);
        for (l1, l2) in r1.lines.iter().zip(r2.lines.iter()) {
            assert_eq!(l1.id, l2.id);
            assert!(
                (l2.log_emissivity - l1.log_emissivity).abs() < 1e-12,
                "{}: volume emissivity must not depend on path_kpc",
                l1.id
            );
            let delta_sb = l2.log_sb - l1.log_sb;
            assert!(
                (delta_sb - expected_shift).abs() < 1e-6,
                "{}: doubling path_kpc shifted log_sb by {delta_sb:.9}, expected {expected_shift:.9}",
                l1.id
            );
        }
    }

    #[test]
    fn test_hot_icm_xray_lines_and_domain_clamping() {
        let hot = evaluate_all_emissivities(-3.0, 7.5, 0.0, 100.0);
        let cool = evaluate_all_emissivities(-3.0, 4.2, 0.0, 100.0);
        let fexxv_hot = hot.lines.iter().find(|l| l.id == "FeXXV_1.85").unwrap();
        let fexxv_cool = cool.lines.iter().find(|l| l.id == "FeXXV_1.85").unwrap();
        assert_eq!(fexxv_hot.reference_facility, "Athena X-IFU");
        assert!(
            fexxv_hot.log_emissivity > fexxv_cool.log_emissivity + 15.0,
            "Expected FeXXV_1.85 much stronger at 10^7.5 K ({:.3}) than 10^4.2 K ({:.3})",
            fexxv_hot.log_emissivity,
            fexxv_cool.log_emissivity
        );

        let clamped = evaluate_all_emissivities(-99.0, 15.0, 9.0, 10.0);
        assert!((clamped.log_nh - (-12.0)).abs() < 1e-12);
        assert!((clamped.log_t - T_MAX).abs() < 1e-12);
        assert!((clamped.log_z_sun - 2.0).abs() < 1e-12);
    }

    #[test]
    fn test_extrapolates_below_metallicity_and_density_grid() {
        // Metal lines scale ~Z below the Z = 1e-3 Zsun grid edge; H lines do not (was clamped).
        let ovi = line_index_by_id("OVI_1032").unwrap();
        let edge = log10_emissivity(ovi, -3.0, Z_MIN, 5.45);
        let below = log10_emissivity(ovi, -3.0, Z_MIN - 3.0, 5.45);
        assert!(
            (edge - below) > 2.0 && (edge - below) <= 3.0 + 1e-9,
            "OVI should drop ~3 dex for 3 dex lower Z: edge {edge:.3}, below {below:.3}"
        );
        let ha = line_index_by_id("Ha_6563").unwrap();
        let ha_edge = log10_emissivity(ha, -1.0, Z_MIN, 4.1);
        let ha_below = log10_emissivity(ha, -1.0, Z_MIN - 3.0, 4.1);
        assert!((ha_edge - ha_below).abs() < 0.3, "Ha {ha_edge:.3} vs {ha_below:.3}");

        // Below the nH grid each line continues with the table's own slope over its last 1 dex,
        // bounded to 0..2 (clamping, as on main, gave no drop at all).
        for (id, t) in [("Ha_6563", 4.0), ("OVII_21.6", 6.3), ("OVI_1032", 5.45)] {
            let li = line_index_by_id(id).unwrap();
            let lo = log10_emissivity(li, NH_MIN, 0.0, t);
            let table_slope = log10_emissivity(li, NH_MIN + 1.0, 0.0, t) - lo;
            let drop = lo - log10_emissivity(li, NH_MIN - 1.0, 0.0, t);
            assert!(drop > 0.5, "{id}: nH extrapolation should drop, got {drop:.3}");
            assert!(
                (drop - table_slope.clamp(0.0, 2.0)).abs() < 1e-9,
                "{id}: drop {drop:.3} vs 1-dex table slope {table_slope:.3}"
            );
        }
        // Non-finite inputs stay finite.
        assert!(log10_emissivity(ha, f64::NAN, 0.0, 4.1).is_finite());
        assert!(log10_emissivity(ha, -1.0, f64::NEG_INFINITY, 4.1).is_finite());
    }

    #[test]
    fn test_evaluate_all_emissivities_at_z_tolman_dimming_exact() {
        // Tolman (1930, PNAS 16, 511): SB_obs = SB_rest / (1 + z)^4
        // => log10 SB(z) = log10 SB(0) - 4 * log10(1 + z)
        let r0 = evaluate_all_emissivities(-2.0, 4.5, -0.5, 10.0);
        let r0_at_z = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 0.0);
        let r1 = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 1.0);
        let r2 = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 2.0);
        let r3 = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 3.0);

        assert!((r0.redshift - 0.0).abs() < 1e-12);
        assert!((r0_at_z.redshift - 0.0).abs() < 1e-12);
        assert!((r1.redshift - 1.0).abs() < 1e-12);
        assert!((r2.redshift - 2.0).abs() < 1e-12);
        assert!((r3.redshift - 3.0).abs() < 1e-12);

        let dim_z1 = 4.0 * 2.0_f64.log10(); // 1.2041199826559248 dex
        let dim_z2 = 4.0 * 3.0_f64.log10(); // 1.9084850188786497 dex
        let dim_z3 = 4.0 * 4.0_f64.log10(); // 2.4082399653118496 dex

        for i in 0..NUM_LINES {
            let l0 = &r0.lines[i];
            let l0z = &r0_at_z.lines[i];
            let l1 = &r1.lines[i];
            let l2 = &r2.lines[i];
            let l3 = &r3.lines[i];

            assert!((l0.log_sb - l0z.log_sb).abs() < 1e-12);
            // Intrinsic volume emissivity must not depend on redshift z
            assert!((l1.log_emissivity - l0.log_emissivity).abs() < 1e-12);
            assert!((l2.log_emissivity - l0.log_emissivity).abs() < 1e-12);
            assert!((l3.log_emissivity - l0.log_emissivity).abs() < 1e-12);

            // Exact (1 + z)^-4 Tolman dimming to < 1e-6 dex
            assert!(
                ((l0.log_sb - l1.log_sb) - dim_z1).abs() < 1e-6,
                "{}: z=1 dimming = {:.9}, expected {dim_z1:.9}",
                l0.id,
                l0.log_sb - l1.log_sb
            );
            assert!(
                ((l0.log_sb - l2.log_sb) - dim_z2).abs() < 1e-6,
                "{}: z=2 dimming = {:.9}, expected {dim_z2:.9}",
                l0.id,
                l0.log_sb - l2.log_sb
            );
            assert!(
                ((l0.log_sb - l3.log_sb) - dim_z3).abs() < 1e-6,
                "{}: z=3 dimming = {:.9}, expected {dim_z3:.9}",
                l0.id,
                l0.log_sb - l3.log_sb
            );

            // Detectability flag must match dimmed log_sb >= facility_limit_log_sb
            assert_eq!(l1.detectable, l1.log_sb >= l1.facility_limit_log_sb);
            assert_eq!(l2.detectable, l2.log_sb >= l2.facility_limit_log_sb);
            assert_eq!(l3.detectable, l3.log_sb >= l3.facility_limit_log_sb);
        }

        // Negative or non-finite redshift clamps safely to 0.0
        let r_neg = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, -1.5);
        let r_nan = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, f64::NAN);
        assert!((r_neg.redshift - 0.0).abs() < 1e-12);
        assert!((r_nan.redshift - 0.0).abs() < 1e-12);
        assert!((r_neg.lines[0].log_sb - r0.lines[0].log_sb).abs() < 1e-12);
        assert!((r_nan.lines[0].log_sb - r0.lines[0].log_sb).abs() < 1e-12);
    }

    #[test]
    fn test_tolman_dimming_flips_facility_detectability_at_high_z() {
        // Calibrate path length so Ha_6563 is ~0.5 dex above the MUSE/KCWI limit (-19.0) at z = 0,
        // meaning it is detectable at z = 0 but drops ~0.7 dex below the limit at z = 1
        // (-1.20412 dex dimming) and ~1.9 dex below at z = 3 (-2.40824 dex dimming).
        let base = evaluate_all_emissivities_at_z(-2.0, 4.2, 0.0, 1.0, 0.0);
        let ha_base = base.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        let target_log_sb_z0 = ha_base.facility_limit_log_sb + 0.5;
        let path_kpc = 10.0_f64.powf(target_log_sb_z0 - ha_base.log_sb);

        let at_z0 = evaluate_all_emissivities_at_z(-2.0, 4.2, 0.0, path_kpc, 0.0);
        let at_z1 = evaluate_all_emissivities_at_z(-2.0, 4.2, 0.0, path_kpc, 1.0);
        let at_z3 = evaluate_all_emissivities_at_z(-2.0, 4.2, 0.0, path_kpc, 3.0);

        let ha0 = at_z0.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        let ha1 = at_z1.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        let ha3 = at_z3.lines.iter().find(|l| l.id == "Ha_6563").unwrap();

        assert!(ha0.detectable, "Ha_6563 should be detectable at z=0 (log_sb={:.3})", ha0.log_sb);
        assert!(
            !ha1.detectable,
            "Ha_6563 should flip to undetectable at z=1 after -1.204 dex dimming (log_sb={:.3})",
            ha1.log_sb
        );
        assert!(
            !ha3.detectable,
            "Ha_6563 should remain undetectable at z=3 after -2.408 dex dimming (log_sb={:.3})",
            ha3.log_sb
        );
    }

    #[test]
    fn test_evaluate_all_emissivities_at_z_extrapolates_primordial_metallicity() {
        // At log_z_sun = -5.0 (10^-5 Z_sun), metal lines must extrapolate ~2 dex below Z_MIN = -3.0
        // rather than clamping to -3.0, while H lines remain invariant.
        let at_z_m3 = evaluate_all_emissivities_at_z(-2.0, 4.8, -3.0, 10.0, 15.0);
        let at_z_m5 = evaluate_all_emissivities_at_z(-2.0, 4.8, -5.0, 10.0, 15.0);
        assert!((at_z_m5.log_z_sun - (-5.0)).abs() < 1e-12);

        let oiii_m3 = at_z_m3.lines.iter().find(|l| l.id == "OIII_5007").unwrap();
        let oiii_m5 = at_z_m5.lines.iter().find(|l| l.id == "OIII_5007").unwrap();
        let drop_dex = oiii_m3.log_emissivity - oiii_m5.log_emissivity;
        assert!(
            drop_dex > 1.5 && drop_dex < 2.5,
            "OIII_5007 should drop by ~2 dex from Z=1e-3 to 1e-5 Z_sun, got drop={drop_dex:.3} dex"
        );

        let ha_m3 = at_z_m3.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        let ha_m5 = at_z_m5.lines.iter().find(|l| l.id == "Ha_6563").unwrap();
        assert!(
            (ha_m3.log_emissivity - ha_m5.log_emissivity).abs() < 0.05,
            "Ha_6563 should remain invariant with metallicity: {} vs {}",
            ha_m3.log_emissivity,
            ha_m5.log_emissivity
        );
    }
}
