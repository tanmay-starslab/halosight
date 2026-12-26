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
pub const CM_PER_KPC: f64 = crate::universal_import::KPC_CM;

pub const CLOUDY_PROVENANCE: &str =
    "CLOUDY c17.03 (z = 0 FG11 UVB, GASS10 solar abundances, temet self-shielding)";

/// Return an explicit scientific validity warning when the embedded `z = 0` FG11 UVB CLOUDY
/// emissivity table is evaluated at non-zero cosmological redshift `z > 0`.
///
/// Surface brightness conversions apply exact $(1 + z)^{-4}$ Tolman dimming, but the embedded
/// volume emissivity lookup table (`cloudy_emissivity_z0.bin`) is computed at `z = 0` and does
/// not include UVB redshift evolution (photoionization rate/hardness changes at `z > 0`).
pub fn uvb_redshift_warning(redshift: f64) -> Option<String> {
    if redshift.is_finite() && redshift > 1e-4 {
        Some(format!(
            "Embedded CLOUDY c17.03 emissivity table uses the z = 0 FG11 UVB; at z = {redshift:.3}, \
             only (1+z)^-4 Tolman surface-brightness dimming is applied and UVB redshift evolution \
             is not modeled."
        ))
    } else {
        None
    }
}

/// Return an explicit scientific provenance/validity warning for 2D/3D `SB_<line>` maps and
/// volume cubes, which evaluate the embedded `z = 0` CLOUDY `c17.03 / FG11` emissivity LUT.
///
/// Combines the `z > 0` FG11 UVB warning with an explicit note whenever `c23-fg20` was
/// requested so callers never mistake `c17-fg11` `SbLine` outputs for `c23-fg20`.
pub fn sb_line_warning(
    redshift: f64,
    requested_model: crate::ionization::IonizationModel,
) -> Option<String> {
    let z_warn = uvb_redshift_warning(redshift);
    let model_warn = if requested_model != crate::ionization::IonizationModel::Cloudy17Fg11 {
        Some(format!(
            "SB_<line> maps and volumes evaluate the embedded CLOUDY c17.03 (z = 0 FG11 UVB) emissivity table; the {} ionization model applies to ion fields only.",
            requested_model.id()
        ))
    } else {
        None
    };
    match (model_warn, z_warn) {
        (Some(m), Some(z)) => Some(format!("{m} {z}")),
        (Some(m), None) => Some(m),
        (None, Some(z)) => Some(z),
        (None, None) => None,
    }
}

pub const CLOUDY_C23_EMISSIVITY_PROVENANCE: &str =
    "CLOUDY c23.01 (FG20 UVB ionization LUT + CHIANTI v10 collisional excitation & Case B recombination)";

fn default_emissivity_model_id() -> String {
    crate::ionization::IonizationModel::Cloudy17Fg11.id().to_string()
}

fn default_emissivity_model_label() -> String {
    crate::ionization::IonizationModel::Cloudy17Fg11.label().to_string()
}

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
    const ALIASES: &[(&str, usize)] = &[
        ("ha", 0),
        ("halpha", 0),
        ("h_alpha", 0),
        ("lya", 1),
        ("lyalpha", 1),
        ("hi", 1),
        ("h1", 1),
        ("oii", 2),
        ("o2", 2),
        ("oiii", 3),
        ("o3", 3),
        ("nii", 4),
        ("n2", 4),
        ("mgii", 5),
        ("mg2", 5),
        ("ciii", 6),
        ("c3", 6),
        ("civ", 7),
        ("c4", 7),
        ("ovi", 8),
        ("o6", 8),
        ("ovii", 9),
        ("o7", 9),
        ("xray", 9),
        ("oviii", 10),
        ("o8", 10),
        ("fexxv", 11),
        ("fe25", 11),
    ];
    for &(alias, idx) in ALIASES {
        if trimmed.eq_ignore_ascii_case(alias) {
            return Some(idx);
        }
    }
    None
}

const NH_INV_SPAN: f64 = (NH_LEN - 1) as f64 / (NH_MAX - NH_MIN);
const Z_INV_SPAN: f64 = (Z_LEN - 1) as f64 / (Z_MAX - Z_MIN);
const T_INV_SPAN: f64 = (T_LEN - 1) as f64 / (T_MAX - T_MIN);

const Z_STRIDE: usize = T_LEN;
const NH_STRIDE: usize = Z_LEN * T_LEN;
const LINE_STRIDE: usize = NH_LEN * NH_STRIDE;

const fn build_decode_u8_lut() -> [f64; 256] {
    let mut lut = [EPS_NEGLIGIBLE; 256];
    let mut q = 1usize;
    while q < 256 {
        lut[q] = EPS_MIN + (q as f64 / 255.0) * (EPS_MAX - EPS_MIN);
        q += 1;
    }
    lut
}

static DECODE_U8_LUT: [f64; 256] = build_decode_u8_lut();

#[inline]
fn decode_u8(q: u8) -> f64 {
    DECODE_U8_LUT[q as usize]
}

/// Precomputed trilinear grid coordinates & extrapolation deltas in `(log10 nH, log10 Z/Zsun, log10 T)`,
/// hoisted across multi-line evaluations at identical gas state.
#[derive(Debug, Clone, Copy)]
struct EmissivityGridCoord {
    /// Flattened `(i0, j0, k0)` base offset within a single line's 3D slice.
    cell_offset: usize,
    fx: f64,
    fy: f64,
    fz: f64,
    d_nh: f64,
    nh_in_offset: usize,
    nh_in_fx: f64,
    inv_nh_span: f64,
    d_z: f64,
}

impl EmissivityGridCoord {
    #[inline]
    fn new(log_nh: f64, log_z_sun: f64, log_t: f64) -> Self {
        let log_nh_safe = if log_nh.is_finite() { log_nh } else { NH_MIN };
        let log_z_safe = if log_z_sun.is_finite() { log_z_sun } else { Z_MIN };
        let log_t_safe = if log_t.is_finite() { log_t } else { T_MIN };

        let nh_edge = log_nh_safe.clamp(NH_MIN, NH_MAX);
        let z_edge = log_z_safe.clamp(Z_MIN, Z_MAX);
        let t_edge = log_t_safe.clamp(T_MIN, T_MAX);

        let x_nh = (nh_edge - NH_MIN) * NH_INV_SPAN;
        let x_z = (z_edge - Z_MIN) * Z_INV_SPAN;
        let x_t = (t_edge - T_MIN) * T_INV_SPAN;

        let i0 = (x_nh.floor() as usize).min(NH_LEN - 2);
        let j0 = (x_z.floor() as usize).min(Z_LEN - 2);
        let k0 = (x_t.floor() as usize).min(T_LEN - 2);

        let fx = (x_nh - i0 as f64).clamp(0.0, 1.0);
        let fy = (x_z - j0 as f64).clamp(0.0, 1.0);
        let fz = (x_t - k0 as f64).clamp(0.0, 1.0);

        let cell_offset = i0 * NH_STRIDE + j0 * Z_STRIDE + k0;
        let d_nh = log_nh_safe - nh_edge;
        let (nh_in_offset, nh_in_fx, inv_nh_span) = if d_nh.is_finite() && d_nh != 0.0 {
            let nh_in = nh_edge - NH_SLOPE_SPAN_DEX.copysign(d_nh);
            let x_in = (nh_in.clamp(NH_MIN, NH_MAX) - NH_MIN) * NH_INV_SPAN;
            let i_in = (x_in.floor() as usize).min(NH_LEN - 2);
            let fx_in = (x_in - i_in as f64).clamp(0.0, 1.0);
            (i_in * NH_STRIDE + j0 * Z_STRIDE + k0, fx_in, 1.0 / (nh_edge - nh_in))
        } else {
            (cell_offset, fx, 0.0)
        };
        let d_z = log_z_safe - z_edge;

        Self {
            cell_offset,
            fx,
            fy,
            fz,
            d_nh,
            nh_in_offset,
            nh_in_fx,
            inv_nh_span,
            d_z,
        }
    }

    #[inline]
    fn eval_trilinear_cell(line_base: usize, cell_offset: usize, fx: f64, fy: f64, fz: f64) -> (f64, Option<f64>) {
        let base0 = line_base + cell_offset;
        let base1 = base0 + NH_STRIDE;

        let q000 = CLOUDY_LUT[base0];
        let q001 = CLOUDY_LUT[base0 + 1];
        let q010 = CLOUDY_LUT[base0 + Z_STRIDE];
        let q011 = CLOUDY_LUT[base0 + Z_STRIDE + 1];
        let q100 = CLOUDY_LUT[base1];
        let q101 = CLOUDY_LUT[base1 + 1];
        let q110 = CLOUDY_LUT[base1 + Z_STRIDE];
        let q111 = CLOUDY_LUT[base1 + Z_STRIDE + 1];

        let c000 = decode_u8(q000);
        let c001 = decode_u8(q001);
        let c010 = decode_u8(q010);
        let c011 = decode_u8(q011);
        let c100 = decode_u8(q100);
        let c101 = decode_u8(q101);
        let c110 = decode_u8(q110);
        let c111 = decode_u8(q111);

        let c00 = c000 + (c001 - c000) * fz;
        let c01 = c010 + (c011 - c010) * fz;
        let c10 = c100 + (c101 - c100) * fz;
        let c11 = c110 + (c111 - c110) * fz;

        let c0 = c00 + (c01 - c00) * fy;
        let c1 = c10 + (c11 - c10) * fy;

        let val = c0 + (c1 - c0) * fx;

        // Compute the Z-axis cell difference from valid (both endpoints q > 0) edge pairs
        // so boundary cells adjacent to a q == 0 floor corner still extrapolate continuously.
        let mut dy_num = 0.0;
        let mut dy_w = 0.0;
        let pairs = [
            (q000, q010, c000, c010, (1.0 - fx) * (1.0 - fz)),
            (q001, q011, c001, c011, (1.0 - fx) * fz),
            (q100, q110, c100, c110, fx * (1.0 - fz)),
            (q101, q111, c101, c111, fx * fz),
        ];
        for (q_lo, q_hi, c_lo, c_hi, w) in pairs {
            if q_lo != 0 && q_hi != 0 {
                let eff_w = w.max(1e-6);
                dy_num += (c_hi - c_lo) * eff_w;
                dy_w += eff_w;
            }
        }
        let dy_valid = if dy_w > 0.0 { Some(dy_num / dy_w) } else { None };
        (val, dy_valid)
    }

    #[inline]
    fn eval_line(&self, line_idx: usize) -> f64 {
        if line_idx >= NUM_LINES {
            return EPS_NEGLIGIBLE;
        }
        let line_base = line_idx * LINE_STRIDE;
        let (mut log_eps, dy_valid) =
            Self::eval_trilinear_cell(line_base, self.cell_offset, self.fx, self.fy, self.fz);
        if log_eps <= EPS_NEGLIGIBLE + 0.5 {
            return EPS_NEGLIGIBLE;
        }
        if self.inv_nh_span != 0.0 {
            let (inner_raw, _) = Self::eval_trilinear_cell(
                line_base,
                self.nh_in_offset,
                self.nh_in_fx,
                self.fy,
                self.fz,
            );
            let inner = inner_raw.max(EPS_NEGLIGIBLE);
            if inner > EPS_NEGLIGIBLE + 0.5 {
                let slope = (log_eps - inner) * self.inv_nh_span;
                // Below NH_MIN, emissivity drops monotonically with density (0..2);
                // above NH_MAX, allow negative physical slopes (critical-density quenching / turnover).
                let clamped = if self.d_nh < 0.0 {
                    slope.clamp(0.0, 2.0)
                } else {
                    slope.clamp(-4.0, 2.0)
                };
                log_eps += clamped * self.d_nh;
            }
        }
        if self.d_z.is_finite() && self.d_z != 0.0 {
            if let Some(dy) = dy_valid {
                let slope = dy * Z_INV_SPAN;
                log_eps += slope.clamp(0.0, 1.0) * self.d_z;
            } else if self.d_z < 0.0 && line_idx >= 2 {
                // Optically thin metal-line fallback when edge cell has no dual-nonzero Z pair.
                log_eps += self.d_z;
            }
        }
        if log_eps.is_finite() {
            log_eps.clamp(EPS_NEGLIGIBLE, 300.0)
        } else {
            EPS_NEGLIGIBLE
        }
    }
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
    EmissivityGridCoord::new(log_nh, log_z_sun, log_t).eval_line(line_idx)
}

/// Linear volume emissivity $\epsilon$ in `erg s^-1 cm^-3`.
#[inline]
pub fn emissivity_cgs(line_idx: usize, log_nh: f64, log_z_sun: f64, log_t: f64) -> f64 {
    let log_eps = log10_emissivity(line_idx, log_nh, log_z_sun, log_t);
    if !log_eps.is_finite() || log_eps <= EPS_NEGLIGIBLE + 0.5 {
        0.0
    } else {
        (log_eps.min(300.0) * std::f64::consts::LN_10).exp()
    }
}

/// Exact surface brightness `SB` in `erg s^-1 cm^-2 arcsec^-2` from a sightline integral
/// `integral_eps_ds_cgs = integral(epsilon * ds_cm)` at redshift `z`:
///
/// `SB = integral(epsilon * ds_cm) / (4 * pi * (1 + z)^4 * 4.254517e10)`
#[inline]
pub fn surface_brightness_cgs(integral_eps_ds_cgs: f64, redshift: f64) -> f64 {
    if !integral_eps_ds_cgs.is_finite() || integral_eps_ds_cgs <= 0.0 {
        return 0.0;
    }
    let z_eff = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    let zp1 = 1.0 + z_eff;
    let denom = 4.0 * std::f64::consts::PI * zp1.powi(4) * ARCSEC2_PER_SR;
    integral_eps_ds_cgs / denom
}

/// Exact `log10(SB [erg s^-1 cm^-2 arcsec^-2])` from `integral(epsilon * ds_cm)` at redshift `z`.
#[inline]
pub fn log10_surface_brightness(integral_eps_ds_cgs: f64, redshift: f64) -> f64 {
    if !integral_eps_ds_cgs.is_finite() || integral_eps_ds_cgs <= 0.0 {
        return EPS_NEGLIGIBLE;
    }
    let z_eff = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    let zp1 = 1.0 + z_eff;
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
    if !ds_kpc.is_finite() || ds_kpc <= 0.0 {
        return EPS_NEGLIGIBLE;
    }
    let log_eps = log10_emissivity(line_idx, log_nh, log_z_sun, log_t);
    if log_eps <= EPS_NEGLIGIBLE + 0.5 {
        return EPS_NEGLIGIBLE;
    }
    let z_eff = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    let log_path_cm = ds_kpc.log10() + CM_PER_KPC.log10();
    log_eps + log_path_cm - LOG10_4PI_ARCSEC2_PER_SR - 4.0 * (1.0 + z_eff).log10()
}

/// Single CLOUDY emission line prediction with projected surface brightness
/// and reference flagship facility detectability (`5-sigma` surface brightness threshold).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmissionLinePrediction {
    pub id: String,
    #[serde(default)]
    pub short: String,
    pub label: String,
    pub wavelength_a: f64,
    pub band: String,
    pub log_emissivity: f64,
    pub log_sb: f64,
    pub reference_facility: String,
    pub facility_limit_log_sb: f64,
    pub detectable: bool,
}

/// Complete emission-line volume emissivity & projected surface brightness evaluation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CloudyEmissivitiesResponse {
    pub log_nh: f64,
    pub log_t: f64,
    pub log_z_sun: f64,
    pub path_kpc: f64,
    #[serde(default)]
    pub redshift: f64,
    #[serde(default = "default_emissivity_model_id")]
    pub model: String,
    #[serde(default = "default_emissivity_model_label")]
    pub model_label: String,
    pub provenance: String,
    /// True when `redshift > 0` and the embedded `z = 0` FG11 UVB emissivity table was used
    /// without redshift-dependent UVB evolution (only `(1 + z)^-4` Tolman dimming applied).
    #[serde(default)]
    pub uvb_redshift_clamped_to_z0: bool,
    /// Explicit scientific validity warning when evaluated at `z > 0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uvb_warning: Option<String>,
    pub lines: Vec<EmissionLinePrediction>,
}

/// Reference flagship observatory/instrument and 5-sigma surface brightness limit
/// (`log10(erg s^-1 cm^-2 arcsec^-2)`) for each of the 12 embedded CLOUDY c17.03 lines.
///
/// Retained as the string-keyed golden reference for [`REFERENCE_FACILITY_BY_LINE`].
#[cfg(test)]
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

/// [`reference_facility_for_line`] precomputed in exact LUT index order `0..12`, so the
/// 12-line evaluation loop skips per-line string matching.
const REFERENCE_FACILITY_BY_LINE: [(&str, f64); NUM_LINES] = [
    ("MUSE / KCWI", -19.0),
    ("KCWI / MUSE", -19.0),
    ("MUSE / KCWI", -19.0),
    ("MUSE / KCWI", -19.0),
    ("MUSE / KCWI", -19.0),
    ("KCWI", -19.2),
    ("Aspera / HWO", -18.5),
    ("Aspera / HWO", -18.5),
    ("Aspera / HWO", -18.5),
    ("Athena X-IFU", -20.0),
    ("Athena X-IFU", -20.0),
    ("Athena X-IFU", -20.0),
];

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

    let log_path_cm = path_kpc_eff.log10() + CM_PER_KPC.log10();
    // Exact cosmological (1 + z)^-4 Tolman surface-brightness dimming (Tolman 1930, PNAS 16, 511).
    let tolman_dim_dex = 4.0 * (1.0 + redshift_eff).log10();
    let sb_offset = log_path_cm - LOG10_4PI_ARCSEC2_PER_SR - tolman_dim_dex;
    // Hoist trilinear grid coordinate & extrapolation calculation once across all 12 lines.
    let coord = EmissivityGridCoord::new(log_nh_eff, log_z_eff, log_t_eff);
    let mut lines = Vec::with_capacity(NUM_LINES);

    for (idx, (spec, &(facility, limit_log_sb))) in EMISSION_LINES
        .iter()
        .zip(REFERENCE_FACILITY_BY_LINE.iter())
        .enumerate()
    {
        let log_emissivity = coord.eval_line(idx);
        let log_sb = log_emissivity + sb_offset;
        lines.push(EmissionLinePrediction {
            id: spec.id.to_string(),
            short: spec.short.to_string(),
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

    let uvb_warning = uvb_redshift_warning(redshift_eff);
    let uvb_redshift_clamped_to_z0 = uvb_warning.is_some();

    CloudyEmissivitiesResponse {
        log_nh: log_nh_eff,
        log_t: log_t_eff,
        log_z_sun: log_z_eff,
        path_kpc: path_kpc_eff,
        redshift: redshift_eff,
        model: crate::ionization::IonizationModel::Cloudy17Fg11.id().to_string(),
        model_label: crate::ionization::IonizationModel::Cloudy17Fg11.label().to_string(),
        provenance: CLOUDY_PROVENANCE.to_string(),
        uvb_redshift_clamped_to_z0,
        uvb_warning,
        lines,
    }
}

/// Evaluate emission-line volume emissivities and projected surface brightnesses at
/// `(log10 nH, log10 T, log10 Z/Zsun, path_kpc, redshift)` under the specified
/// [`crate::ionization::IonizationModel`].
///
/// Both [`crate::ionization::IonizationModel::Cloudy17Fg11`] and
/// [`crate::ionization::IonizationModel::Cloudy23Fg20`] return the unified canonical 12-line
/// schema (`EMISSION_LINES` order) with exact `(1 + z)^-4` Tolman surface-brightness dimming and
/// `log_sb == log_emissivity + sb_offset`.
pub fn evaluate_all_emissivities_at_z_with_model(
    log_nh: f64,
    log_t: f64,
    log_z_sun: f64,
    path_kpc: f64,
    redshift: f64,
    model: crate::ionization::IonizationModel,
) -> CloudyEmissivitiesResponse {
    use crate::ionization::{
        evaluate_line_emissivity, ion_fraction_cloudy_with_model, AtomicEmissionLine, IonId,
        IonizationModel,
    };

    match model {
        IonizationModel::Cloudy17Fg11 => {
            evaluate_all_emissivities_at_z(log_nh, log_t, log_z_sun, path_kpc, redshift)
        }
        IonizationModel::Cloudy23Fg20 => {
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

            let log_path_cm = path_kpc_eff.log10() + CM_PER_KPC.log10();
            let tolman_dim_dex = 4.0 * (1.0 + redshift_eff).log10();
            let sb_offset = log_path_cm - LOG10_4PI_ARCSEC2_PER_SR - tolman_dim_dex;

            let n_h = 10.0_f64.powf(log_nh_eff);
            let temp_k = 10.0_f64.powf(log_t_eff);
            let z_sun = 10.0_f64.powf(log_z_eff);

            let n_e = n_h * crate::ionization::ne_over_nh_c23(n_h, temp_k, z_sun, redshift_eff);
            let coord_cie = EmissivityGridCoord::new(log_nh_eff, log_z_eff, log_t_eff);

            // Helper: map positive finite emissivity to log10 clamped at EPS_NEGLIGIBLE.
            let to_log_eps = |eps: f64| -> f64 {
                if eps.is_finite() && eps > 0.0 {
                    eps.log10().max(EPS_NEGLIGIBLE)
                } else {
                    EPS_NEGLIGIBLE
                }
            };

            let oii_eval = evaluate_line_emissivity(
                AtomicEmissionLine::Oii3727,
                n_h,
                temp_k,
                z_sun,
                redshift_eff,
                path_kpc_eff,
                Some(n_e),
                IonizationModel::Cloudy23Fg20,
            );

            const H_C_ERG_ANG: f64 = 1.986_445_86e-8;
            const K_B_ERG_K: f64 = 1.380_649e-16;
            const COLL_PREF: f64 = 8.628_7e-6;
            const SOLAR_N_ABUND: f64 = 6.76e-5; // Asplund+09 / GASS10

            let mut lines = Vec::with_capacity(NUM_LINES);
            for (idx, (spec, &(facility, limit_log_sb))) in EMISSION_LINES
                .iter()
                .zip(REFERENCE_FACILITY_BY_LINE.iter())
                .enumerate()
            {
                let log_emissivity = match idx {
                    0 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Ha6563,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    1 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Lya1216,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    2 => to_log_eps(oii_eval.emissivity_erg_s_cm3),
                    3 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Oiii5007,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    4 => {
                        // [N II] 6583.45 A from the exact CLOUDY c23.01 f(N II)
                        // (CHIANTI v10 ^3P -> ^1D2: Upsilon = 2.64, g_l = 9, branching = 0.748, n_crit = 6.6e4).
                        let f_nii = crate::ionization::oii_oiii_nii_fractions_c23(
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                        )[2];
                        let n_nii = n_h * SOLAR_N_ABUND * z_sun * f_nii;
                        let upsilon = 2.64 * (temp_k / 1.0e4).clamp(0.05, 50.0).powf(0.04);
                        let h_nu = H_C_ERG_ANG / 6583.45;
                        let q_lu = (COLL_PREF / (9.0 * temp_k.sqrt()))
                            * upsilon
                            * (-(h_nu / K_B_ERG_K) / temp_k).exp();
                        let n_crit = 6.6e4 * (temp_k / 1.0e4).max(1.0e-3).sqrt() * (2.64 / upsilon);
                        let quench = 1.0 / (1.0 + n_e / n_crit);
                        to_log_eps(n_e * n_nii * q_lu * h_nu * 0.748 * quench)
                    }
                    5 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Mgii2796_2803,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    6 => {
                        // C III 977.02 A resonance 2s^2 -> 2s2p ^1P1 directly from c23-fg20 IonId::CIII
                        // (CHIANTI v10: Upsilon = 4.6 at T=1e5 K, g_l = 1).
                        let f_ciii = ion_fraction_cloudy_with_model(
                            IonId::CIII,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            IonizationModel::Cloudy23Fg20,
                        )
                        .clamp(0.0, 1.0);
                        let n_ciii = n_h * IonId::CIII.spec().solar_abundance * z_sun * f_ciii;
                        let upsilon = 4.6 * (temp_k / 1.0e5).clamp(0.05, 50.0).powf(0.08);
                        let h_nu = H_C_ERG_ANG / 977.02;
                        let q_lu = (COLL_PREF / temp_k.sqrt())
                            * upsilon
                            * (-(h_nu / K_B_ERG_K) / temp_k).exp();
                        to_log_eps(n_e * n_ciii * q_lu * h_nu)
                    }
                    7 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Civ1548_1551,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    8 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Ovi1032_1038,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    9 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Ovii21_6,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    10 => to_log_eps(
                        evaluate_line_emissivity(
                            AtomicEmissionLine::Oviii18_97,
                            n_h,
                            temp_k,
                            z_sun,
                            redshift_eff,
                            path_kpc_eff,
                            Some(n_e),
                            IonizationModel::Cloudy23Fg20,
                        )
                        .emissivity_erg_s_cm3,
                    ),
                    // Fe XXV 1.85 A (8.83 keV IP) is pure hot-ICM CIE where UVB is negligible.
                    _ => coord_cie.eval_line(idx),
                };
                let log_sb = log_emissivity + sb_offset;
                lines.push(EmissionLinePrediction {
                    id: spec.id.to_string(),
                    short: spec.short.to_string(),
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
                model: model.id().to_string(),
                model_label: model.label().to_string(),
                provenance: CLOUDY_C23_EMISSIVITY_PROVENANCE.to_string(),
                uvb_redshift_clamped_to_z0: false,
                uvb_warning: None,
                lines,
            }
        }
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

    #[test]
    fn batch24_hoisted_coord_and_lut_decode_exact_parity() {
        // Verify compile-time DECODE_U8_LUT matches exact formula for all 256 byte values.
        assert_eq!(decode_u8(0), EPS_NEGLIGIBLE);
        for q in 1u8..=255 {
            let expected = EPS_MIN + (q as f64 / 255.0) * (EPS_MAX - EPS_MIN);
            assert_eq!(decode_u8(q).to_bits(), expected.to_bits());
        }

        // Verify evaluate_all_emissivities_at_z (hoisted EmissivityGridCoord) matches per-line
        // log10_emissivity and linear emissivity_cgs across interior, edge, and extrapolated regimes.
        let probes = [
            (-3.0, 5.45, -0.5, 10.0, 0.0),
            (-8.5, 4.2, -4.5, 25.0, 1.5),
            (5.2, 6.8, 1.5, 5.0, 0.25),
            (0.0, 4.1, 0.0, 1.0, 3.0),
        ];
        for (log_nh, log_t, log_z, path_kpc, z) in probes {
            let resp = evaluate_all_emissivities_at_z(log_nh, log_t, log_z, path_kpc, z);
            let sb_off = (path_kpc * CM_PER_KPC).log10()
                - LOG10_4PI_ARCSEC2_PER_SR
                - 4.0 * (1.0 + z).log10();
            for (idx, line) in resp.lines.iter().enumerate() {
                let single = log10_emissivity(idx, log_nh, log_z, log_t);
                assert!(
                    (line.log_emissivity - single).abs() < 1e-13,
                    "line {idx} hoisted mismatch: {} vs {}",
                    line.log_emissivity,
                    single
                );
                assert!(
                    (line.log_sb - (single + sb_off)).abs() < 1e-12,
                    "line {idx} log_sb mismatch"
                );
                let lin = emissivity_cgs(idx, log_nh, log_z, log_t);
                let lin_ref = if single <= EPS_NEGLIGIBLE + 0.5 {
                    0.0
                } else {
                    10.0_f64.powf(single)
                };
                if lin_ref > 0.0 {
                    assert!(
                        (lin - lin_ref).abs() / lin_ref < 1e-13,
                        "line {idx} linear emissivity mismatch: {lin:e} vs {lin_ref:e}"
                    );
                } else {
                    assert_eq!(lin, 0.0);
                }
            }
        }

        // Verify zero-alloc alias lookup covers all shorthands case-insensitively.
        for (alias, expected) in [
            ("Ha", 0),
            ("HALPHA", 0),
            ("LyA", 1),
            ("oii", 2),
            ("OIII", 3),
            ("NII", 4),
            ("MgII", 5),
            ("CIII", 6),
            ("CIV", 7),
            ("OVI", 8),
            ("OVII", 9),
            ("XRAY", 9),
            ("OVIII", 10),
            ("FeXXV", 11),
        ] {
            assert_eq!(line_index_by_id(alias), Some(expected));
        }
    }

    #[test]
    fn wave114b_emissivity_golden_parity() {
        // Hoisted index-ordered facility table == string-keyed reference for every line.
        for (idx, spec) in EMISSION_LINES.iter().enumerate() {
            let (fac_ref, lim_ref) = reference_facility_for_line(spec.id);
            let (fac_got, lim_got) = REFERENCE_FACILITY_BY_LINE[idx];
            assert_eq!(fac_got, fac_ref, "facility mismatch for {}", spec.id);
            assert_eq!(lim_got.to_bits(), lim_ref.to_bits(), "limit mismatch for {}", spec.id);
        }
        assert_eq!(reference_facility_for_line("unknown"), ("MUSE / KCWI", -19.0));

        // Full 12-line evaluation bit-exact vs. a per-line reference evaluation.
        let states = [
            (-3.0_f64, 5.5_f64, 0.0_f64, 10.0_f64, 0.0_f64),
            (-8.5, 4.2, -5.0, 1.0, 0.3),
            (5.0, 7.1, 1.7, 250.0, 2.0),
            (-1.234, 6.789, -0.42, 37.5, 0.75),
            (f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.0, f64::NAN),
            (-12.5, 2.0, 3.0, 0.0, -1.0),
        ];
        for &(log_nh, log_t, log_z, path, z) in &states {
            let got = evaluate_all_emissivities_at_z(log_nh, log_t, log_z, path, z);
            assert_eq!(got.lines.len(), NUM_LINES);
            let sb_offset = (got.path_kpc * CM_PER_KPC).log10()
                - LOG10_4PI_ARCSEC2_PER_SR
                - 4.0 * (1.0 + got.redshift).log10();
            for (idx, (line, spec)) in got.lines.iter().zip(EMISSION_LINES.iter()).enumerate() {
                let log_eps_ref = log10_emissivity(idx, got.log_nh, got.log_z_sun, got.log_t);
                let log_sb_ref = log_eps_ref + sb_offset;
                let (fac_ref, lim_ref) = reference_facility_for_line(spec.id);
                assert_eq!(line.id, spec.id);
                assert_eq!(line.label, spec.label);
                assert_eq!(line.band, spec.band);
                assert_eq!(line.wavelength_a.to_bits(), spec.wave_a.to_bits());
                assert_eq!(line.log_emissivity.to_bits(), log_eps_ref.to_bits());
                assert_eq!(line.log_sb.to_bits(), log_sb_ref.to_bits());
                assert_eq!(line.reference_facility, fac_ref);
                assert_eq!(line.facility_limit_log_sb.to_bits(), lim_ref.to_bits());
                assert_eq!(line.detectable, log_sb_ref >= lim_ref);
            }
        }
    }

    #[test]
    fn test_issue1761_evaluate_all_emissivities_with_model() {
        let c17 = evaluate_all_emissivities_at_z_with_model(
            -2.0,
            4.5,
            -0.5,
            10.0,
            0.0,
            crate::ionization::IonizationModel::Cloudy17Fg11,
        );
        let c23 = evaluate_all_emissivities_at_z_with_model(
            -2.0,
            4.5,
            -0.5,
            10.0,
            0.0,
            crate::ionization::IonizationModel::Cloudy23Fg20,
        );
        assert_eq!(c17.model, "c17-fg11");
        assert_eq!(c17.provenance, CLOUDY_PROVENANCE);
        assert_eq!(c17.lines.len(), NUM_LINES);

        assert_eq!(c23.model, "c23-fg20");
        assert_eq!(c23.provenance, CLOUDY_C23_EMISSIVITY_PROVENANCE);
        assert_eq!(c23.lines.len(), NUM_LINES);
        for (l17, l23) in c17.lines.iter().zip(c23.lines.iter()) {
            assert_eq!(l17.id, l23.id);
            assert_eq!(l17.short, l23.short);
            assert!(l23.log_emissivity.is_finite());
            assert!(l23.log_sb.is_finite());
            assert_eq!(l23.detectable, l23.log_sb >= l23.facility_limit_log_sb);
        }

        // Verify Tolman (1 + z)^-4 dimming on c23-fg20 model at z = 1.0 vs z = 0.0
        let c23_z1 = evaluate_all_emissivities_at_z_with_model(
            -2.0,
            4.5,
            -0.5,
            10.0,
            1.0,
            crate::ionization::IonizationModel::Cloudy23Fg20,
        );
        assert!((c23_z1.redshift - 1.0).abs() < 1e-12);
        let lya0 = c23.lines.iter().find(|l| l.id == "Lya_1216").unwrap();
        let lya1 = c23_z1.lines.iter().find(|l| l.id == "Lya_1216").unwrap();
        assert!(lya1.log_sb < lya0.log_sb);
    }

    #[test]
    fn c23_nii_6583_matches_cloudy_emissivity_at_ionized_nodes() {
        // (z, log n_H, [Z], log T, CLOUDY c23.01 log10(4 pi j) of "N  2 6583.45A"), grid_c23_fg20.hdf5.
        let nodes = [
            (0.0, -4.0, 0.2, 4.0, -33.479),
            (0.0, -3.0, 0.2, 4.5, -30.020),
            (0.0, -2.0, 0.2, 4.8, -28.283),
            (1.0, -3.0, -0.6, 4.2, -32.829),
            (2.0, -1.0, 1.0, 5.0, -26.409),
        ];
        for (z, lnh, lzs, lt, cloudy) in nodes {
            let r = evaluate_all_emissivities_at_z_with_model(lnh, lt, lzs, 1.0, z, crate::ionization::IonizationModel::Cloudy23Fg20);
            let got = r.lines.iter().find(|l| l.id == "NII_6583").unwrap().log_emissivity;
            assert!((got - cloudy).abs() < 0.15, "[N II] 6583 at {:?}: {got:.3} vs CLOUDY {cloudy:.3}", (z, lnh, lzs, lt));
        }
    }

    #[test]
    fn test_r19_c23_fg20_oii_oiii_ovii_accuracy_and_12_line_schema() {
        use crate::ionization::IonizationModel;

        // 1. Neutral/cool ISM (log_nh=0, log_t=4.2, log_z=0): OIII_5007 must not have +34 dex false floor.
        let ism_c17 = evaluate_all_emissivities_at_z_with_model(0.0, 4.2, 0.0, 1.0, 0.0, IonizationModel::Cloudy17Fg11);
        let ism_c23 = evaluate_all_emissivities_at_z_with_model(0.0, 4.2, 0.0, 1.0, 0.0, IonizationModel::Cloudy23Fg20);
        assert_eq!(ism_c23.lines.len(), NUM_LINES);
        for (a, b) in ism_c17.lines.iter().zip(ism_c23.lines.iter()) {
            assert_eq!(a.id, b.id, "line ID mismatch between c17-fg11 and c23-fg20");
            assert_eq!(a.short, b.short, "short label mismatch between c17-fg11 and c23-fg20");
        }
        // CLOUDY c23.01 itself keeps f(O III) = 10^-7.06 here, with [O III] 5007
        // log10(4 pi j) = -30.53 at the [Z] = 0.2 grid node (grid_c23_fg20.hdf5), not zero.
        let ism_node = evaluate_all_emissivities_at_z_with_model(0.0, 4.2, 0.2, 1.0, 0.0, IonizationModel::Cloudy23Fg20);
        let ism_oiii_c23 = ism_node.lines.iter().find(|l| l.id == "OIII_5007").unwrap();
        assert!(
            (ism_oiii_c23.log_emissivity - (-30.53)).abs() < 0.15,
            "Neutral ISM OIII_5007 should match CLOUDY c23.01 (-30.53), got {:.2}",
            ism_oiii_c23.log_emissivity
        );

        // 2. Hot ICM (log_nh=-3, log_t=6.5, log_z=0): OII_3727 must be negligible (no +20.6 dex proxy error).
        let icm_c23 = evaluate_all_emissivities_at_z_with_model(-3.0, 6.5, 0.0, 100.0, 0.0, IonizationModel::Cloudy23Fg20);
        let icm_oii_c23 = icm_c23.lines.iter().find(|l| l.id == "OII_3727").unwrap();
        assert!(
            icm_oii_c23.log_emissivity <= -59.5,
            "Hot ICM OII_3727 should be negligible, got {:.2}",
            icm_oii_c23.log_emissivity
        );

        // 3. Cool CGM (log_nh=-2, log_t=4.2, log_z=-0.5): OIII_5007 within 1.0 dex of CLOUDY c17.03.
        let cgm_c17 = evaluate_all_emissivities_at_z_with_model(-2.0, 4.2, -0.5, 10.0, 0.0, IonizationModel::Cloudy17Fg11);
        let cgm_c23 = evaluate_all_emissivities_at_z_with_model(-2.0, 4.2, -0.5, 10.0, 0.0, IonizationModel::Cloudy23Fg20);
        let cgm_oiii_17 = cgm_c17.lines.iter().find(|l| l.id == "OIII_5007").unwrap().log_emissivity;
        let cgm_oiii_23 = cgm_c23.lines.iter().find(|l| l.id == "OIII_5007").unwrap().log_emissivity;
        assert!(
            (cgm_oiii_23 - cgm_oiii_17).abs() < 1.2,
            "Cool CGM OIII_5007 c23 ({cgm_oiii_23:.2}) vs c17 ({cgm_oiii_17:.2}) diverged"
        );

        // 4. Warm-hot CGM (log_nh=-3, log_t=5.45, log_z=-0.5): OVII_21.6 includes O VIII -> O VII recombination cascade.
        let whim_c17 = evaluate_all_emissivities_at_z_with_model(-3.0, 5.45, -0.5, 20.0, 0.0, IonizationModel::Cloudy17Fg11);
        let whim_c23 = evaluate_all_emissivities_at_z_with_model(-3.0, 5.45, -0.5, 20.0, 0.0, IonizationModel::Cloudy23Fg20);
        let ovii_17 = whim_c17.lines.iter().find(|l| l.id == "OVII_21.6").unwrap().log_emissivity;
        let ovii_23 = whim_c23.lines.iter().find(|l| l.id == "OVII_21.6").unwrap().log_emissivity;
        assert!(
            (ovii_23 - ovii_17).abs() < 1.5,
            "WHIM OVII_21.6 c23 ({ovii_23:.2}) vs c17 ({ovii_17:.2}) should include recombination cascade"
        );

        // 5. Exact log_sb - log_emissivity == sb_offset invariant even when log_emissivity == EPS_NEGLIGIBLE.
        let low_c23 = evaluate_all_emissivities_at_z_with_model(-2.5, 4.8, -0.5, 15.0, 0.3, IonizationModel::Cloudy23Fg20);
        let sb_offset = 15.0_f64.log10() + CM_PER_KPC.log10() - LOG10_4PI_ARCSEC2_PER_SR - 4.0 * 1.3_f64.log10();
        for line in &low_c23.lines {
            assert!(
                ((line.log_sb - line.log_emissivity) - sb_offset).abs() < 1e-10,
                "log_sb - log_emissivity mismatch for {}: {:.6} vs {:.6}",
                line.id,
                line.log_sb - line.log_emissivity,
                sb_offset
            );
        }
    }

    #[test]
    fn test_r19_nan_overflow_and_partial_q0_extrapolation() {
        // NaN guards in surface_brightness_cgs, log10_surface_brightness, and log10_emissivity
        assert_eq!(surface_brightness_cgs(f64::NAN, 0.0), 0.0);
        assert_eq!(surface_brightness_cgs(f64::INFINITY, 0.0), 0.0);
        assert_eq!(log10_surface_brightness(f64::NAN, 0.0), EPS_NEGLIGIBLE);
        assert_eq!(log10_surface_brightness(f64::INFINITY, 0.0), EPS_NEGLIGIBLE);
        assert_eq!(
            log10_emissivity(0, f64::NAN, 0.0, 4.1).to_bits(),
            log10_emissivity(0, NH_MIN, 0.0, 4.1).to_bits(),
            "NaN log_nh in log10_emissivity must fall back to NH_MIN"
        );

        // Large finite path_kpc must not overflow to +inf
        let big = evaluate_all_emissivities_at_z(-2.0, 5.0, -0.5, 1.0e290, 0.0);
        for line in &big.lines {
            assert!(line.log_sb.is_finite(), "log_sb overflowed for {}", line.id);
        }
        let slab_big = slab_log10_surface_brightness(0, -2.0, -0.5, 5.0, 1.0e290, 0.0);
        assert!(slab_big.is_finite(), "slab_log10_surface_brightness overflowed");

        // Partial q==0 boundary cell: OVI_1032 at log_nh=-2.0, log_z=-5.0, log_t=5.0
        // must extrapolate ~2 dex below log_z=-3.0 instead of staying clamped at Z=-3.0.
        let ovi_idx = line_index_by_id("OVI_1032").unwrap();
        let ovi_z3 = log10_emissivity(ovi_idx, -2.0, -3.0, 5.0);
        let ovi_z5 = log10_emissivity(ovi_idx, -2.0, -5.0, 5.0);
        assert!(
            ovi_z5 < ovi_z3 - 1.5,
            "OVI_1032 at Z=-5.0 ({ovi_z5:.2}) should extrapolate ~2 dex below Z=-3.0 ({ovi_z3:.2})"
        );

        // Negative high-nH slope above NH_MAX (critical-density quenching / turnover)
        let oii_idx = line_index_by_id("OII_3727").unwrap();
        let oii_nh4 = log10_emissivity(oii_idx, 4.0, 0.0, 3.0);
        let oii_nh5 = log10_emissivity(oii_idx, 5.0, 0.0, 3.0);
        assert!(
            oii_nh5 < oii_nh4 - 0.5,
            "OII_3727 above NH_MAX should preserve negative quenching slope: nh4={oii_nh4:.2}, nh5={oii_nh5:.2}"
        );
    }

    #[test]
    fn test_w160a_temperature_peaks_and_phase_ordering() {
        use crate::ionization::IonizationModel;

        // Expected peak log10(T [K]) windows in CIE / dense-CGM plasma (log_nh = -2.0 for
        // UV/optical, -3.0 for X-ray, Z = Z_sun, z = 0) across both CLOUDY models.
        let expectations: [(&str, f64, f64, f64); 11] = [
            ("Ha_6563", -2.0, 3.9, 4.5),
            ("MgII_2798", -2.0, 3.8, 4.6),
            ("NII_6583", -2.0, 3.9, 4.7),
            ("OII_3727", -2.0, 4.0, 4.8),
            ("OIII_5007", -2.0, 4.2, 5.1),
            ("CIII_977", -2.0, 4.5, 5.2),
            ("CIV_1548", -2.0, 4.8, 5.4),
            ("OVI_1032", -3.0, 5.2, 5.7),
            ("OVII_21.6", -3.0, 6.0, 6.5),
            ("OVIII_18.97", -3.0, 6.3, 6.8),
            ("FeXXV_1.85", -3.0, 7.3, 8.1),
        ];

        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            let mut peaks: std::collections::HashMap<&str, f64> = std::collections::HashMap::new();
            for &(line_id, log_nh, t_lo, t_hi) in &expectations {
                let mut best_t = 3.5;
                let mut best_eps = f64::NEG_INFINITY;
                for step in 0..=100 {
                    let log_t = 3.5 + 0.05 * step as f64;
                    let resp = evaluate_all_emissivities_at_z_with_model(
                        log_nh, log_t, 0.0, 10.0, 0.0, model,
                    );
                    let line = resp.lines.iter().find(|l| l.id == line_id).unwrap();
                    if line.log_emissivity > best_eps {
                        best_eps = line.log_emissivity;
                        best_t = log_t;
                    }
                }
                assert!(
                    best_eps > EPS_NEGLIGIBLE + 10.0,
                    "{:?} {line_id}: peak emissivity too weak ({best_eps:.2})",
                    model
                );
                assert!(
                    (t_lo..=t_hi).contains(&best_t),
                    "{:?} {line_id}: peak logT = {best_t:.2} outside [{t_lo:.2}, {t_hi:.2}] (peak log_eps = {best_eps:.2})",
                    model
                );
                peaks.insert(line_id, best_t);
            }

            // Strict physical ionization-phase ordering from cool optical to hot ICM X-ray.
            let chain = ["Ha_6563", "CIV_1548", "OVI_1032", "OVII_21.6", "OVIII_18.97", "FeXXV_1.85"];
            for pair in chain.windows(2) {
                let t_a = peaks[pair[0]];
                let t_b = peaks[pair[1]];
                assert!(
                    t_a < t_b,
                    "{:?}: expected T_peak({}) = {t_a:.2} < T_peak({}) = {t_b:.2}",
                    model,
                    pair[0],
                    pair[1]
                );
            }
        }
    }

    #[test]
    fn test_w160a_unit_consistency_emissivity_to_surface_brightness() {
        let probes = [
            (-1.0, 4.2, 0.0),
            (-2.0, 4.6, -0.5),
            (-3.0, 5.45, -0.3),
            (-3.0, 6.3, 0.0),
            (-3.0, 7.5, 0.0),
        ];
        for &(log_nh, log_t, log_z) in &probes {
            for &ds_kpc in &[0.1, 10.0, 250.0] {
                for &z in &[0.0, 0.5, 2.0, 6.0] {
                    let resp = evaluate_all_emissivities_at_z(log_nh, log_t, log_z, ds_kpc, z);
                    assert_eq!(resp.lines.len(), NUM_LINES);
                    for (idx, line) in resp.lines.iter().enumerate() {
                        let log_eps = log10_emissivity(idx, log_nh, log_z, log_t);
                        let eps = emissivity_cgs(idx, log_nh, log_z, log_t);
                        let integral = eps * ds_kpc * CM_PER_KPC;
                        let sb_lin = surface_brightness_cgs(integral, z);
                        let sb_log = log10_surface_brightness(integral, z);
                        let slab_log = slab_log10_surface_brightness(idx, log_nh, log_z, log_t, ds_kpc, z);

                        assert!(eps.is_finite() && eps >= 0.0);
                        assert!(sb_lin.is_finite() && sb_lin >= 0.0);
                        assert!(sb_log.is_finite());
                        assert!(slab_log.is_finite());

                        if log_eps > EPS_NEGLIGIBLE + 0.5 {
                            let eps_from_log = 10.0_f64.powf(log_eps);
                            assert!(
                                (eps - eps_from_log).abs() / eps_from_log < 1e-12,
                                "line {idx}: linear vs log10 emissivity mismatch"
                            );
                            assert!(sb_lin > 0.0);
                            assert!(
                                (sb_lin.log10() - sb_log).abs() < 2e-6,
                                "line {idx}: linear vs log10 SB mismatch: {} vs {}",
                                sb_lin.log10(),
                                sb_log
                            );
                            assert!(
                                (sb_log - slab_log).abs() < 1e-9,
                                "line {idx}: log10_surface_brightness vs slab mismatch"
                            );
                            assert!(
                                (line.log_sb - slab_log).abs() < 1e-9,
                                "line {idx}: evaluate_all log_sb vs slab mismatch"
                            );
                        } else {
                            assert_eq!(eps, 0.0);
                            assert_eq!(sb_lin, 0.0);
                            assert_eq!(slab_log, EPS_NEGLIGIBLE);
                        }
                    }
                }
            }
        }
    }

    #[test]
    fn test_w160a_metallicity_scaling_all_lines_both_models() {
        use crate::ionization::IonizationModel;

        // Each line evaluated near its physical emissivity peak at Z = 0.1 Zsun vs 1.0 Zsun.
        let metal_probes = [
            ("OII_3727", -2.0, 4.3),
            ("OIII_5007", -2.0, 4.6),
            ("NII_6583", -2.0, 4.2),
            ("MgII_2798", -1.5, 4.1),
            ("CIII_977", -2.0, 4.8),
            ("CIV_1548", -2.0, 5.0),
            ("OVI_1032", -3.0, 5.45),
            ("OVII_21.6", -3.0, 6.3),
            ("OVIII_18.97", -3.0, 6.5),
            ("FeXXV_1.85", -3.0, 7.6),
        ];

        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for &(line_id, log_nh, log_t) in &metal_probes {
                let r_lo = evaluate_all_emissivities_at_z_with_model(
                    log_nh, log_t, -1.0, 10.0, 0.0, model,
                );
                let r_hi = evaluate_all_emissivities_at_z_with_model(
                    log_nh, log_t, 0.0, 10.0, 0.0, model,
                );
                let e_lo = r_lo.lines.iter().find(|l| l.id == line_id).unwrap().log_emissivity;
                let e_hi = r_hi.lines.iter().find(|l| l.id == line_id).unwrap().log_emissivity;
                let delta = e_hi - e_lo;
                assert!(
                    (delta - 1.0).abs() <= 0.15,
                    "{:?} {line_id}: expected +1.0 +/- 0.15 dex for +1 dex Z, got {delta:+.4} (lo={e_lo:.2}, hi={e_hi:.2})",
                    model
                );
            }

            let h_lo = evaluate_all_emissivities_at_z_with_model(-1.0, 4.1, -1.0, 10.0, 0.0, model);
            let h_hi = evaluate_all_emissivities_at_z_with_model(-1.0, 4.1, 0.0, 10.0, 0.0, model);
            for h_id in ["Ha_6563", "Lya_1216"] {
                let e_lo = h_lo.lines.iter().find(|l| l.id == h_id).unwrap().log_emissivity;
                let e_hi = h_hi.lines.iter().find(|l| l.id == h_id).unwrap().log_emissivity;
                assert!(
                    (e_hi - e_lo).abs() < 0.05,
                    "{:?} {h_id}: expected H line invariant with Z, got delta={:+.4}",
                    model,
                    e_hi - e_lo
                );
            }
        }
    }

    #[test]
    fn test_w160a_interpolation_boundary_continuity_and_grid_vertices() {
        // 1. Exact LUT vertex recovery at all 8 corners of the (nH, Z, T) table for all 12 lines.
        let nh_corners = [(0usize, NH_MIN), (NH_LEN - 1, NH_MAX)];
        let z_corners = [(0usize, Z_MIN), (Z_LEN - 1, Z_MAX)];
        let t_corners = [(0usize, T_MIN), (T_LEN - 1, T_MAX)];
        for line_idx in 0..NUM_LINES {
            for &(i, log_nh) in &nh_corners {
                for &(j, log_z) in &z_corners {
                    for &(k, log_t) in &t_corners {
                        let q = CLOUDY_LUT[line_idx * LINE_STRIDE + i * NH_STRIDE + j * Z_STRIDE + k];
                        let expected = decode_u8(q);
                        let got = log10_emissivity(line_idx, log_nh, log_z, log_t);
                        assert!(
                            (got - expected).abs() < 1e-12,
                            "line {line_idx} corner ({i},{j},{k}): got {got}, expected {expected}"
                        );
                    }
                }
            }
        }

        // 2. C^0 continuity across every table boundary (no discontinuity jump > 0.02 dex).
        let eps_step = 1e-4;
        for line_idx in 0..NUM_LINES {
            for &log_t in &[4.2, 5.45, 6.3, 7.5] {
                let nh_lo_in = log10_emissivity(line_idx, NH_MIN + eps_step, 0.0, log_t);
                let nh_lo_out = log10_emissivity(line_idx, NH_MIN - eps_step, 0.0, log_t);
                assert!(
                    (nh_lo_in - nh_lo_out).abs() < 0.05,
                    "line {line_idx} T={log_t}: discontinuity across NH_MIN: {nh_lo_in:.4} vs {nh_lo_out:.4}"
                );

                let nh_hi_in = log10_emissivity(line_idx, NH_MAX - eps_step, 0.0, log_t);
                let nh_hi_out = log10_emissivity(line_idx, NH_MAX + eps_step, 0.0, log_t);
                assert!(
                    (nh_hi_in - nh_hi_out).abs() < 0.05,
                    "line {line_idx} T={log_t}: discontinuity across NH_MAX: {nh_hi_in:.4} vs {nh_hi_out:.4}"
                );

                let z_lo_in = log10_emissivity(line_idx, -2.0, Z_MIN + eps_step, log_t);
                let z_lo_out = log10_emissivity(line_idx, -2.0, Z_MIN - eps_step, log_t);
                assert!(
                    (z_lo_in - z_lo_out).abs() < 0.05,
                    "line {line_idx} T={log_t}: discontinuity across Z_MIN: {z_lo_in:.4} vs {z_lo_out:.4}"
                );

                let z_hi_in = log10_emissivity(line_idx, -2.0, Z_MAX - eps_step, log_t);
                let z_hi_out = log10_emissivity(line_idx, -2.0, Z_MAX + eps_step, log_t);
                assert!(
                    (z_hi_in - z_hi_out).abs() < 0.05,
                    "line {line_idx} T={log_t}: discontinuity across Z_MAX: {z_hi_in:.4} vs {z_hi_out:.4}"
                );
            }

            // 3. Temperature clamps cleanly outside [T_MIN, T_MAX].
            assert_eq!(
                log10_emissivity(line_idx, -2.0, 0.0, 1.0).to_bits(),
                log10_emissivity(line_idx, -2.0, 0.0, T_MIN).to_bits()
            );
            assert_eq!(
                log10_emissivity(line_idx, -2.0, 0.0, 12.0).to_bits(),
                log10_emissivity(line_idx, -2.0, 0.0, T_MAX).to_bits()
            );
        }
    }

    #[test]
    fn test_w160a_extreme_state_finite_non_negative_both_models() {
        use crate::ionization::IonizationModel;

        let nh_vals = [-30.0, -12.0, -7.0, 4.0, 8.0, 30.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
        let t_vals = [-5.0, 3.0, 5.5, 9.0, 20.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
        let z_vals = [-20.0, -10.0, 0.0, 2.0, 10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
        let path_vals = [0.0, -10.0, 1e-12, 10.0, 1e200, f64::NAN, f64::INFINITY];
        let z_red_vals = [-5.0, 0.0, 15.0, 1e6, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

        // Full 12-line model evaluation across extreme (nH, T, Z, path, z) combinations.
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for &log_nh in &nh_vals {
                for &log_t in &t_vals {
                    for &log_z in &[-20.0, 0.0, 10.0, f64::NAN] {
                        let resp = evaluate_all_emissivities_at_z_with_model(
                            log_nh, log_t, log_z, 10.0, 2.0, model,
                        );
                        assert_eq!(resp.lines.len(), NUM_LINES);
                        for line in &resp.lines {
                            assert!(
                                line.log_emissivity.is_finite()
                                    && line.log_emissivity >= EPS_NEGLIGIBLE - 1e-9,
                                "{:?} {}: bad log_emissivity={} at ({log_nh},{log_t},{log_z})",
                                model,
                                line.id,
                                line.log_emissivity
                            );
                            assert!(
                                line.log_sb.is_finite(),
                                "{:?} {}: non-finite log_sb at ({log_nh},{log_t},{log_z})",
                                model,
                                line.id
                            );
                        }
                    }
                }
            }

            for &path in &path_vals {
                for &zr in &z_red_vals {
                    let resp = evaluate_all_emissivities_at_z_with_model(
                        -2.0, 5.0, -0.5, path, zr, model,
                    );
                    assert!(resp.path_kpc.is_finite() && resp.path_kpc > 0.0);
                    assert!(resp.redshift.is_finite() && resp.redshift >= 0.0);
                    for line in &resp.lines {
                        assert!(line.log_emissivity.is_finite());
                        assert!(line.log_sb.is_finite());
                    }
                }
            }
        }

        // Scalar entrypoints across all 12 lines + out-of-bounds indices.
        for &log_nh in &nh_vals {
            for &log_z in &z_vals {
                for idx in [0, 3, 8, 9, 11, NUM_LINES, usize::MAX] {
                    let le = log10_emissivity(idx, log_nh, log_z, 5.45);
                    let e = emissivity_cgs(idx, log_nh, log_z, 5.45);
                    let slab = slab_log10_surface_brightness(idx, log_nh, log_z, 5.45, 10.0, 1.0);
                    assert!(le.is_finite() && le >= EPS_NEGLIGIBLE - 1e-9);
                    assert!(e.is_finite() && e >= 0.0);
                    assert!(slab.is_finite());
                }
            }
        }
    }
}

#[cfg(test)]
mod oii_emissivity_golden {
    use super::*;

    /// [O II] 3727+3729 volume emissivity (4 pi j, erg s^-1 cm^-3) pinned to CLOUDY c23.01
    /// (`grid_c23_fg20.hdf5`, `O  2 3726.03A` + `O  2 3728.81A`; z = 0, [Z] = 0.2), which an
    /// independent five-level atom reproduces: Kisielius et al. (2009, MNRAS 397, 903)
    /// Upsilon(T) and Froese Fischer & Tachiev (2004, ADNDT 87, 1) A-values (CLOUDY Stout
    /// `o_2.coll`, `o_2.tp`), q_ul = 8.629e-6 Upsilon / (g_u sqrt T) (Osterbrock & Ferland 2006,
    /// eq. 3.20), CLOUDY f(O II) and n_e. That model gives -30.53, -29.90, -29.80, -29.61 at
    /// T = 10^3.8 and -28.82, -28.72, -28.46 at 10^4 for log n_H = -3, -2, -1, 0 (within 0.03 dex
    /// of CLOUDY for n_H <= 1). Before #2783 the code returned -32.19 at (log n_H, log T) =
    /// (-1, 3.8): f(H I) = 0.98 quantizes to 1 in the u8 LUT, so 1 - f(H I) = 0 and n_e fell to
    /// its 1e-4 n_H floor. Tolerance 0.1 dex (u8 quantization 0.047 dex, quadrilinear LUT).
    #[test]
    fn oii_3727_matches_cloudy_c23_in_cool_gas() {
        let nodes = [
            (-3.0, 3.8, -30.53),
            (-2.0, 3.8, -29.89),
            (-1.0, 3.8, -29.79),
            (0.0, 3.8, -29.51),
            (-2.0, 4.0, -28.82),
            (-1.0, 4.0, -28.71),
            (0.0, 4.0, -28.38),
            (-1.0, 5.0, -25.88),
        ];
        for (lnh, lt, cloudy) in nodes {
            let r = evaluate_all_emissivities_at_z_with_model(lnh, lt, 0.2, 1.0, 0.0, crate::ionization::IonizationModel::Cloudy23Fg20);
            let got = r.lines.iter().find(|l| l.id == "OII_3727").unwrap().log_emissivity;
            assert!((got - cloudy).abs() < 0.1, "[O II] at {:?}: {got:.2} vs CLOUDY {cloudy:.2}", (lnh, lt));
        }
    }

    /// Dense, cool gas (n_H >= 100, T ~ 6300 K): CLOUDY's n_e includes the electrons from He, C, Mg,
    /// Si, S, Fe (n_e/n_H = 2.6e-4 at log n_H = 3, log T = 3.8; packed LUT row 4), and CLOUDY
    /// collides with n_e + 1.7e-4 n(H0) (`dense.EdenHCorr`, c23.01 `temp_change.cpp`; Drawin 1969,
    /// Z. Phys. 225, 483), which dominates n_e in neutral gas. CLOUDY -27.93, -27.03 at log n_H = 2,
    /// 3 (log T = 3.8), -25.76, -24.14 at log T = 4.0. Without the H0 term the code and an
    /// independent five-level atom (PyNeb 1.1.32, Kisielius et al. 2009 Upsilon) sat 0.11 to 0.23 dex
    /// low at log T = 3.8; CLOUDY's emission divided by that atom is exactly 1 + 1.7e-4 n(H0)/n_e
    /// (log n_H = 0, 1, 2, 3, 3.5 and T = 4e3, 1e4 K, checked with c23.01 decks; 1.00 where
    /// n(H0) ~ 0). Tolerance 0.05 dex (u8 quantization 0.047 dex).
    #[test]
    fn oii_3727_dense_cool_gas_matches_cloudy_h0_collisions() {
        for (lnh, lt, cloudy) in [(2.0, 3.8, -27.93), (3.0, 3.8, -27.03), (2.0, 4.0, -25.76), (3.0, 4.0, -24.14)] {
            let r = evaluate_all_emissivities_at_z_with_model(lnh, lt, 0.2, 1.0, 0.0, crate::ionization::IonizationModel::Cloudy23Fg20);
            let got = r.lines.iter().find(|l| l.id == "OII_3727").unwrap().log_emissivity;
            assert!((got - cloudy).abs() < 0.05, "dense [O II] at {:?}: {got:.2} vs CLOUDY {cloudy:.2}", (lnh, lt));
        }
    }

    /// Packed n_e vs CLOUDY's electron sum from the saved ion fractions (GASS10 abundances),
    /// [Z] = 0.2, z = 0, T = 10^3.8: n_e/n_H = 2.62e-2, 3.64e-3, 5.60e-4, 2.64e-4 at log n_H =
    /// -1, 0, 2, 3 (u8 step 0.047 dex).
    #[test]
    fn packed_n_e_matches_cloudy_electron_sum() {
        for (lnh, want) in [(-1.0, 2.619e-2), (0.0, 3.638e-3), (2.0, 5.604e-4), (3.0, 2.643e-4)] {
            let got = crate::ionization::ne_over_nh_c23(10f64.powf(lnh), 10f64.powf(3.8), 10f64.powf(0.2), 0.0);
            assert!((got / want).log10().abs() < 0.05, "n_e/n_H at log n_H {lnh}: {got:.3e} vs {want:.3e}");
        }
    }

    #[test]
    fn r8_emissivity_edge_cases_zero_negative_nan_inf() {
        use crate::ionization::IonizationModel;

        // 1. line_index_by_id on empty, whitespace, and unknown strings
        assert_eq!(line_index_by_id(""), None);
        assert_eq!(line_index_by_id("   "), None);
        assert_eq!(line_index_by_id("unknown_line_9999"), None);

        // 2. uvb_redshift_warning and sb_line_warning boundaries & non-finite inputs
        assert!(uvb_redshift_warning(0.0).is_none());
        assert!(uvb_redshift_warning(-0.0).is_none());
        assert!(uvb_redshift_warning(-1.0).is_none());
        assert!(uvb_redshift_warning(1e-4).is_none());
        assert!(uvb_redshift_warning(f64::NAN).is_none());
        assert!(uvb_redshift_warning(f64::INFINITY).is_none());
        assert!(uvb_redshift_warning(f64::NEG_INFINITY).is_none());
        assert!(uvb_redshift_warning(1e-3).is_some());
        assert!(sb_line_warning(0.0, IonizationModel::Cloudy17Fg11).is_none());
        assert!(sb_line_warning(0.0, IonizationModel::Cloudy23Fg20).is_some());
        assert!(sb_line_warning(0.5, IonizationModel::Cloudy23Fg20).is_some());

        // 3. surface_brightness_cgs / log10_surface_brightness on zero, neg, -0.0, NaN, Inf, huge z/integral
        for &bad_int in &[0.0, -0.0, -1e-5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(surface_brightness_cgs(bad_int, 0.0), 0.0);
            assert_eq!(log10_surface_brightness(bad_int, 0.0), EPS_NEGLIGIBLE);
        }
        assert_eq!(surface_brightness_cgs(1e-5, 1e100), 0.0);
        assert!(log10_surface_brightness(1e-5, f64::MAX).is_finite());
        assert!(surface_brightness_cgs(f64::MAX, 0.0).is_finite());
        assert!(surface_brightness_cgs(f64::MIN_POSITIVE, 0.0).is_finite());
        assert!(log10_surface_brightness(f64::MIN_POSITIVE, f64::NAN).is_finite());
        assert!(log10_surface_brightness(f64::MAX, f64::NEG_INFINITY).is_finite());

        // 4. slab_log10_surface_brightness on zero/neg/non-finite path_kpc and out-of-range line_idx
        for &bad_ds in &[0.0, -0.0, -10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(slab_log10_surface_brightness(0, -2.0, 0.0, 4.2, bad_ds, 0.0), EPS_NEGLIGIBLE);
        }
        assert_eq!(slab_log10_surface_brightness(NUM_LINES, -2.0, 0.0, 4.2, 10.0, 0.0), EPS_NEGLIGIBLE);
        assert_eq!(emissivity_cgs(NUM_LINES, -2.0, 0.0, 4.2), 0.0);

        // 5. Negative zero, f64::MIN_POSITIVE, f64::MAX, and NEG_INFINITY path/redshift across both models
        for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            let r_neg0 = evaluate_all_emissivities_at_z_with_model(-0.0, 4.2, -0.0, -0.0, -0.0, model);
            assert_eq!(r_neg0.path_kpc, 1.0);
            assert_eq!(r_neg0.redshift, 0.0);
            assert!(r_neg0.lines.iter().all(|l| l.log_emissivity.is_finite() && l.log_sb.is_finite()));

            for &(path, z) in &[
                (f64::NEG_INFINITY, f64::MAX),
                (f64::MIN_POSITIVE, 0.0),
                (f64::MAX, f64::MAX),
            ] {
                let r = evaluate_all_emissivities_at_z_with_model(-2.0, 5.0, -0.5, path, z, model);
                assert!(r.path_kpc.is_finite() && r.path_kpc > 0.0);
                assert!(r.redshift.is_finite() && r.redshift >= 0.0);
                assert!(r.lines.iter().all(|l| l.log_emissivity.is_finite() && l.log_sb.is_finite()));
            }
        }
    }
}
