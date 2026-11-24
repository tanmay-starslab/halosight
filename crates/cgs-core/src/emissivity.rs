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

use serde::Serialize;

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

/// $\log_{10}(4\pi \times 4.254517\times 10^{10}\,\mathrm{arcsec^2\,sr^{-1}})$.
pub const LOG10_4PI_ARCSEC2_PER_SR: f64 = 11.7280614585;
/// Solid angle conversion: $1\,\mathrm{sr} = 4.254517\times 10^{10}\,\mathrm{arcsec^2}$.
pub const ARCSEC2_PER_SR: f64 = 4.254517e10;
/// Centimeters per kiloparsec.
pub const CM_PER_KPC: f64 = 3.08567758e21;

pub const CLOUDY_PROVENANCE: &str =
    "CLOUDY c17.03 (FG11 UVB, GASS10 solar abundances, temet self-shielding)";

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
/// Out-of-bounds coordinates are clamped to the CLOUDY table domain.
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

    c0 + (c1 - c0) * fx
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
}
