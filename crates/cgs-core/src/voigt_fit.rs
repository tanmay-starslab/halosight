//! Jdaviz / Specviz-Grade Interactive Voigt Fitting Lab Engine (`voigt_fit`):
//!
//! 1. **Offline Rest-Wavelength Atomic Line-ID Catalog** (`LINE_ID_CATALOG`, 54 UV/EUV/Optical/X-ray
//!    absorption & emission transitions with Morton 2003 / NIST / Cashman+17 $\lambda_0$, $f_{\rm osc}$,
//!    $\gamma$, $m_{\rm amu}$, and doublet pairings) + instant redshift/line-ID matcher.
//! 2. **Damped Levenberg-Marquardt Multi-Component & Joint-Multiplet Voigt Fitter** (`fit_voigt_lm`):
//!    - Supports 1..=8 Voigt components `(v_c, log10_N, b)` with per-parameter `fix_*` and
//!      component `tie_v_to` / `tie_b_to` constraints.
//!    - Joint doublet / Lyman-series simultaneous fitting sharing `(v_c, log10_N, b)` across
//!      multiple transitions to break optical-depth saturation degeneracy.
//!    - Exact 4-wide SIMD FP64 Weideman Faddeeva kernel (`crate::voigt::voigt_profile_slice`) +
//!      configurable Gaussian LSF convolution ($R = \lambda / \mathrm{FWHM}$).
//!    - Central-difference Jacobian $J$, adaptive damped LM updates, physical parameter bounds,
//!      and true Jacobian covariance $\mathrm{Cov} = (J^T W J)^{-1} \cdot \max(1, \chi^2_\nu)$
//!      yielding exact $1\sigma$ uncertainties, $\chi^2_\nu$, AIC, and BIC.
//! 3. **Savage & Sembach (1991) Apparent Optical Depth $N_a(v)$ Saturation Diagnostic**
//!    (`compute_aod_profile`): exact $\tau_a(v)$, $N_a(v)$, integrated $\log_{10} N_a \pm \sigma$,
//!    and strong-vs-weak doublet hidden unresolved saturation detection.
//! 4. **Real Observed 1D Spectrum Importer** (`parse_observed_spectrum`): parses ASCII / CSV / TSV /
//!    VPFIT / linetools tables and 1D FITS (`NAXIS=1`, `NAXIS=2` multi-row, and `BINTABLE`
//!    including HST/COS `x1d` vector cells), plus monotone cubic Hermite (PCHIP) continuum spline
//!    normalization (`normalize_continuum_nodes`).
//! 5. **Built-in Benchmark Doublet Spectra** (`build_demo_spectrum`: HST/COS O VI 1032+1038 &
//!    Keck/HIRES Mg II 2796+2803) and **ApJ LaTeX `deluxetable`** / **CSV** exporters.

use crate::cos_lsf::CosLsf;
use crate::io::fits_loader::{FITS_BLOCK_BYTES, FITS_CARD_BYTES};
use crate::kinematics::{AOD_CONST, C_KMS};
use crate::transmission::transmission_into;
use crate::voigt::{
    apply_photon_noise, bin_subpixels, build_padded_vel_grid, normal_equations_into, subpixel_grid,
    frequency_offset, line_in_frequency, subsample_factor, voigt_profile_slice, wing_half_width, LsfPlan, MAX_FIT_PIXELS, SQRT_PI_E2_OVER_MEC,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;

pub mod fit_check;
mod influence;
pub use influence::*;

/// Minimum allowed flux floor when evaluating $\tau_a(v) = -\ln(\max(F, F_{\rm floor}))$.
const AOD_FLUX_FLOOR: f64 = 0.005;

/// Physical bounds for fitted Voigt parameters.
pub const V_BOUND_MARGIN_KMS: f64 = 80.0;
pub const LOG_N_MIN: f64 = 10.0;
pub const LOG_N_MAX: f64 = 22.5;
/// Below the thermal width of iron at 1000 K (b = 0.54 km/s), the narrowest line of the 16 ions in
/// gas above that temperature. Colder gas can be narrower; such a fit stops here and says so.
pub const B_KMS_MIN: f64 = 0.5;
pub const B_KMS_MAX: f64 = 250.0;
/// Most sub-pixel points a fit evaluates its model on per transition: at the 4096-pixel cap that is
/// 7 per pixel, which bounds the cost of a fit.
const MAX_FIT_FINE_PIXELS: usize = 32_768;
pub const MAX_VOIGT_COMPONENTS: usize = 8;
/// Maximum number of transitions allowed in a single [`fit_voigt_lm`] request.
pub const MAX_VOIGT_FIT_TRANSITIONS: usize = 16;
/// Maximum number of columns (`TFIELDS`) accepted in a FITS BINTABLE extension.
const MAX_FITS_TFIELDS: usize = 1024;

fn validate_redshift(z: f64) -> Result<f64, String> {
    if !z.is_finite() || z <= -0.99 {
        return Err(format!(
            "Invalid redshift z={z}: must be finite and greater than -0.99"
        ));
    }
    Ok(z)
}

// ============================================================================
// 1. Offline Rest-Wavelength Atomic Line-ID Catalog (54 transitions)
// ============================================================================

/// Atomic line transition metadata for absorption & emission line identification and Voigt fitting.
#[derive(Debug, Clone, Copy, Serialize)]
pub struct AtomicLineEntry {
    pub id: &'static str,
    pub ion: &'static str,
    pub label: &'static str,
    pub band: &'static str,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub mass_amu: f64,
    pub doublet_partner: Option<&'static str>,
    pub is_emission: bool,
}

/// Offline catalog of 54 canonical UV / EUV / Optical / X-ray absorption & emission lines
/// (Morton 2003, Cashman+17, Verner+96, NIST ASD).
pub const LINE_ID_CATALOG: &[AtomicLineEntry] = &[
    // --- Hydrogen Lyman series (FUV / EUV) ---
    AtomicLineEntry {
        id: "HI_1216",
        ion: "H I",
        label: "H I Lyα 1215.67",
        band: "UV",
        lambda_rest_a: 1215.6701,
        f_osc: 0.4164,
        gamma_s: 6.265e8,
        mass_amu: 1.008,
        doublet_partner: Some("HI_1026"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "HI_1026",
        ion: "H I",
        label: "H I Lyβ 1025.72",
        band: "UV",
        lambda_rest_a: 1025.7223,
        f_osc: 0.07912,
        gamma_s: 1.897e8,
        mass_amu: 1.008,
        doublet_partner: Some("HI_1216"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "HI_973",
        ion: "H I",
        label: "H I Lyγ 972.54",
        band: "UV",
        lambda_rest_a: 972.5368,
        f_osc: 0.02900,
        gamma_s: 8.127e7,
        mass_amu: 1.008,
        doublet_partner: Some("HI_1026"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "HI_950",
        ion: "H I",
        label: "H I Lyδ 949.74",
        band: "UV",
        lambda_rest_a: 949.7431,
        f_osc: 0.01394,
        gamma_s: 4.204e7,
        mass_amu: 1.008,
        doublet_partner: Some("HI_973"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "HI_938",
        ion: "H I",
        label: "H I Lyε 937.80",
        band: "UV",
        lambda_rest_a: 937.8035,
        f_osc: 0.007799,
        gamma_s: 2.450e7,
        mass_amu: 1.008,
        doublet_partner: Some("HI_950"),
        is_emission: false,
    },
    // --- O VI Doublet ---
    AtomicLineEntry {
        id: "OVI_1032",
        ion: "O VI",
        label: "O VI 1031.93",
        band: "UV",
        lambda_rest_a: 1031.9261,
        f_osc: 0.1325,
        gamma_s: 4.149e8,
        mass_amu: 15.999,
        doublet_partner: Some("OVI_1038"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "OVI_1038",
        ion: "O VI",
        label: "O VI 1037.62",
        band: "UV",
        lambda_rest_a: 1037.6167,
        f_osc: 0.06580,
        gamma_s: 4.076e8,
        mass_amu: 15.999,
        doublet_partner: Some("OVI_1032"),
        is_emission: false,
    },
    // --- C IV Doublet ---
    AtomicLineEntry {
        id: "CIV_1548",
        ion: "C IV",
        label: "C IV 1548.20",
        band: "UV",
        lambda_rest_a: 1548.2040,
        f_osc: 0.1899,
        gamma_s: 2.643e8,
        mass_amu: 12.011,
        doublet_partner: Some("CIV_1551"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "CIV_1551",
        ion: "C IV",
        label: "C IV 1550.78",
        band: "UV",
        lambda_rest_a: 1550.7810,
        f_osc: 0.09475,
        gamma_s: 2.628e8,
        mass_amu: 12.011,
        doublet_partner: Some("CIV_1548"),
        is_emission: false,
    },
    // --- Mg II Doublet ---
    AtomicLineEntry {
        id: "MgII_2796",
        ion: "Mg II",
        label: "Mg II 2796.35",
        band: "UV",
        lambda_rest_a: 2796.3543,
        f_osc: 0.6155,
        gamma_s: 2.625e8,
        mass_amu: 24.305,
        doublet_partner: Some("MgII_2803"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "MgII_2803",
        ion: "Mg II",
        label: "Mg II 2803.53",
        band: "UV",
        lambda_rest_a: 2803.5315,
        f_osc: 0.3058,
        gamma_s: 2.595e8,
        mass_amu: 24.305,
        doublet_partner: Some("MgII_2796"),
        is_emission: false,
    },
    // --- Si IV Doublet ---
    AtomicLineEntry {
        id: "SiIV_1394",
        ion: "Si IV",
        label: "Si IV 1393.76",
        band: "UV",
        lambda_rest_a: 1393.7602,
        f_osc: 0.513,
        gamma_s: 8.80e8,
        mass_amu: 28.085,
        doublet_partner: Some("SiIV_1403"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiIV_1403",
        ion: "Si IV",
        label: "Si IV 1402.77",
        band: "UV",
        lambda_rest_a: 1402.7729,
        f_osc: 0.254,
        gamma_s: 8.62e8,
        mass_amu: 28.085,
        doublet_partner: Some("SiIV_1394"),
        is_emission: false,
    },
    // --- N V Doublet ---
    AtomicLineEntry {
        id: "NV_1239",
        ion: "N V",
        label: "N V 1238.82",
        band: "UV",
        lambda_rest_a: 1238.821,
        f_osc: 0.1560,
        gamma_s: 3.40e8,
        mass_amu: 14.007,
        doublet_partner: Some("NV_1243"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NV_1243",
        ion: "N V",
        label: "N V 1242.80",
        band: "UV",
        lambda_rest_a: 1242.804,
        f_osc: 0.07770,
        gamma_s: 3.37e8,
        mass_amu: 14.007,
        doublet_partner: Some("NV_1239"),
        is_emission: false,
    },
    // --- Ne VIII & Mg X EUV Doublets ---
    AtomicLineEntry {
        id: "NeVIII_770",
        ion: "Ne VIII",
        label: "Ne VIII 770.41",
        band: "EUV",
        lambda_rest_a: 770.409,
        f_osc: 0.103,
        gamma_s: 5.79e8,
        mass_amu: 20.180,
        doublet_partner: Some("NeVIII_780"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NeVIII_780",
        ion: "Ne VIII",
        label: "Ne VIII 780.32",
        band: "EUV",
        lambda_rest_a: 780.324,
        f_osc: 0.0505,
        gamma_s: 5.57e8,
        mass_amu: 20.180,
        doublet_partner: Some("NeVIII_770"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "MgX_610",
        ion: "Mg X",
        label: "Mg X 609.79",
        band: "EUV",
        lambda_rest_a: 609.793,
        f_osc: 0.0842,
        gamma_s: 7.57e8,
        mass_amu: 24.305,
        doublet_partner: Some("MgX_625"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "MgX_625",
        ion: "Mg X",
        label: "Mg X 624.94",
        band: "EUV",
        lambda_rest_a: 624.941,
        f_osc: 0.0410,
        gamma_s: 7.03e8,
        mass_amu: 24.305,
        doublet_partner: Some("MgX_610"),
        is_emission: false,
    },
    // --- Low / Intermediate Metal UV Lines ---
    AtomicLineEntry {
        id: "CII_1335",
        ion: "C II",
        label: "C II 1334.53",
        band: "UV",
        lambda_rest_a: 1334.5323,
        f_osc: 0.1278,
        gamma_s: 2.88e8,
        mass_amu: 12.011,
        doublet_partner: Some("CII_1036"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "CII_1036",
        ion: "C II",
        label: "C II 1036.34",
        band: "UV",
        lambda_rest_a: 1036.3367,
        f_osc: 0.1180,
        gamma_s: 2.20e9, // Morton (2003, ApJS 149, 205) Table 2 (total Gamma = A_1036 + A_1037)
        mass_amu: 12.011,
        doublet_partner: Some("CII_1335"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "CIII_977",
        ion: "C III",
        label: "C III 977.02",
        band: "UV",
        lambda_rest_a: 977.0201,
        f_osc: 0.7570,
        gamma_s: 1.76e9,
        mass_amu: 12.011,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiII_1260",
        ion: "Si II",
        label: "Si II 1260.42",
        band: "UV",
        lambda_rest_a: 1260.4221,
        f_osc: 1.18,
        gamma_s: 2.95e9,
        mass_amu: 28.085,
        doublet_partner: Some("SiII_1193"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiII_1193",
        ion: "Si II",
        label: "Si II 1193.29",
        band: "UV",
        lambda_rest_a: 1193.2897,
        f_osc: 0.582,
        gamma_s: 4.07e9, // Morton (2003, ApJS 149, 205) Table 2, tabulated total Gamma of the 3s3p2 2P1/2 upper level (decays via 1193 and 1197)
        mass_amu: 28.085,
        doublet_partner: Some("SiII_1260"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiII_1190",
        ion: "Si II",
        label: "Si II 1190.42",
        band: "UV",
        lambda_rest_a: 1190.4158,
        f_osc: 0.292,
        gamma_s: 4.08e9, // Morton (2003, ApJS 149, 205) Table 2, tabulated total Gamma of the 3s3p2 2P3/2 upper level (decays via 1190 and 1194)
        mass_amu: 28.085,
        doublet_partner: Some("SiII_1260"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiII_1527",
        ion: "Si II",
        label: "Si II 1526.71",
        band: "UV",
        lambda_rest_a: 1526.7070,
        f_osc: 0.133,
        gamma_s: 1.13e9,
        mass_amu: 28.085,
        doublet_partner: Some("SiII_1260"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiII_1808",
        ion: "Si II",
        label: "Si II 1808.01",
        band: "UV",
        lambda_rest_a: 1808.0129,
        f_osc: 0.00208,
        gamma_s: 2.38e6,
        mass_amu: 28.085,
        doublet_partner: Some("SiII_1260"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "SiIII_1206",
        ion: "Si III",
        label: "Si III 1206.50",
        band: "UV",
        lambda_rest_a: 1206.500,
        f_osc: 1.63,
        gamma_s: 2.48e9,
        mass_amu: 28.085,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "OI_1302",
        ion: "O I",
        label: "O I 1302.17",
        band: "UV",
        lambda_rest_a: 1302.1685,
        f_osc: 0.0480,
        gamma_s: 5.65e8,
        mass_amu: 15.999,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NII_1084",
        ion: "N II",
        label: "N II 1083.99",
        band: "UV",
        lambda_rest_a: 1083.9937,
        f_osc: 0.111,
        gamma_s: 3.18e8,
        mass_amu: 14.007,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NIII_990",
        ion: "N III",
        label: "N III 989.80",
        band: "UV",
        lambda_rest_a: 989.799,
        f_osc: 0.123,
        gamma_s: 4.19e8,
        mass_amu: 14.007,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "AlII_1671",
        ion: "Al II",
        label: "Al II 1670.79",
        band: "UV",
        lambda_rest_a: 1670.7886,
        f_osc: 1.74,
        gamma_s: 1.41e9,
        mass_amu: 26.982,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "AlIII_1855",
        ion: "Al III",
        label: "Al III 1854.72",
        band: "UV",
        lambda_rest_a: 1854.7183,
        f_osc: 0.559,
        gamma_s: 5.42e8,
        mass_amu: 26.982,
        doublet_partner: Some("AlIII_1863"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "AlIII_1863",
        ion: "Al III",
        label: "Al III 1862.79",
        band: "UV",
        lambda_rest_a: 1862.7910,
        f_osc: 0.278,
        gamma_s: 5.35e8,
        mass_amu: 26.982,
        doublet_partner: Some("AlIII_1855"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "MgI_2853",
        ion: "Mg I",
        label: "Mg I 2852.96",
        band: "UV",
        lambda_rest_a: 2852.9631,
        f_osc: 1.83,
        gamma_s: 4.91e8,
        mass_amu: 24.305,
        doublet_partner: None,
        is_emission: false,
    },
    // --- Fe II Multiplet ---
    AtomicLineEntry {
        id: "FeII_2600",
        ion: "Fe II",
        label: "Fe II 2600.17",
        band: "UV",
        lambda_rest_a: 2600.1729,
        f_osc: 0.2394,
        gamma_s: 2.70e8, // Morton (2003, ApJS 149, 205) Table 2 (total Gamma = A_2600 + A_2626)
        mass_amu: 55.845,
        doublet_partner: Some("FeII_2383"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "FeII_2383",
        ion: "Fe II",
        label: "Fe II 2382.77",
        band: "UV",
        lambda_rest_a: 2382.7652,
        f_osc: 0.320,
        gamma_s: 3.13e8,
        mass_amu: 55.845,
        doublet_partner: Some("FeII_2600"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "FeII_2344",
        ion: "Fe II",
        label: "Fe II 2344.21",
        band: "UV",
        lambda_rest_a: 2344.2139,
        f_osc: 0.114,
        gamma_s: 2.68e8,
        mass_amu: 55.845,
        doublet_partner: Some("FeII_2600"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "FeII_2587",
        ion: "Fe II",
        label: "Fe II 2586.65",
        band: "UV",
        lambda_rest_a: 2586.6500,
        f_osc: 0.0691,
        gamma_s: 2.72e8,
        mass_amu: 55.845,
        doublet_partner: Some("FeII_2600"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "FeII_1608",
        ion: "Fe II",
        label: "Fe II 1608.45",
        band: "UV",
        lambda_rest_a: 1608.4511,
        f_osc: 0.0577,
        gamma_s: 2.74e8,
        mass_amu: 55.845,
        doublet_partner: Some("FeII_2600"),
        is_emission: false,
    },
    // --- DLA Refractory / Volatile Metallicity Tracers (Morton 2003, ApJS 149, 205, Table 2) ---
    AtomicLineEntry {
        id: "ZnII_2026",
        ion: "Zn II",
        label: "Zn II 2026.14",
        band: "UV",
        lambda_rest_a: 2026.1370,
        f_osc: 0.501,
        gamma_s: 4.07e8,
        mass_amu: 65.38,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "CrII_2056",
        ion: "Cr II",
        label: "Cr II 2056.26",
        band: "UV",
        lambda_rest_a: 2056.2569,
        f_osc: 0.103,
        gamma_s: 4.07e8,
        mass_amu: 51.996,
        doublet_partner: None,
        is_emission: false,
    },
    // --- Optical Absorption Doublets ---
    // Ca II f: Verner et al. 1996, the halosight-v1 value (docs/IONS_AND_LINES.md, section 6).
    AtomicLineEntry {
        id: "CaII_3935",
        ion: "Ca II",
        label: "Ca II K 3934.78",
        band: "Optical",
        lambda_rest_a: 3934.7750,
        f_osc: 0.650,
        gamma_s: 1.47e8,
        mass_amu: 40.078,
        doublet_partner: Some("CaII_3970"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "CaII_3970",
        ion: "Ca II",
        label: "Ca II H 3969.59",
        band: "Optical",
        lambda_rest_a: 3969.5901,
        f_osc: 0.322,
        gamma_s: 1.44e8,
        mass_amu: 40.078,
        doublet_partner: Some("CaII_3935"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NaI_5892",
        ion: "Na I",
        label: "Na I D2 5891.58",
        band: "Optical",
        lambda_rest_a: 5891.5833,
        f_osc: 0.6405,
        gamma_s: 6.16e7,
        mass_amu: 22.990,
        doublet_partner: Some("NaI_5898"),
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NaI_5898",
        ion: "Na I",
        label: "Na I D1 5897.56",
        band: "Optical",
        lambda_rest_a: 5897.5581,
        f_osc: 0.3199,
        gamma_s: 6.14e7,
        mass_amu: 22.990,
        doublet_partner: Some("NaI_5892"),
        is_emission: false,
    },
    // --- Optical Nebular Emission Lines (Line-ID Reference) ---
    AtomicLineEntry {
        id: "OII_3727",
        ion: "[O II]",
        label: "[O II] 3727.09",
        band: "Optical",
        lambda_rest_a: 3727.092,
        f_osc: 0.0,
        gamma_s: 0.0,
        mass_amu: 15.999,
        doublet_partner: Some("OII_3730"),
        is_emission: true,
    },
    AtomicLineEntry {
        id: "OII_3730",
        ion: "[O II]",
        label: "[O II] 3729.88",
        band: "Optical",
        lambda_rest_a: 3729.875,
        f_osc: 0.0,
        gamma_s: 0.0,
        mass_amu: 15.999,
        doublet_partner: Some("OII_3727"),
        is_emission: true,
    },
    AtomicLineEntry {
        id: "Hb_4863",
        ion: "H I",
        label: "Hβ 4862.68",
        band: "Optical",
        lambda_rest_a: 4862.683,
        f_osc: 0.1194,
        gamma_s: 8.42e7,
        mass_amu: 1.008,
        doublet_partner: None,
        is_emission: true,
    },
    AtomicLineEntry {
        id: "OIII_4960",
        ion: "[O III]",
        label: "[O III] 4960.30",
        band: "Optical",
        lambda_rest_a: 4960.295,
        f_osc: 0.0,
        gamma_s: 0.0,
        mass_amu: 15.999,
        doublet_partner: Some("OIII_5008"),
        is_emission: true,
    },
    AtomicLineEntry {
        id: "OIII_5008",
        ion: "[O III]",
        label: "[O III] 5008.24",
        band: "Optical",
        lambda_rest_a: 5008.240,
        f_osc: 0.0,
        gamma_s: 0.0,
        mass_amu: 15.999,
        doublet_partner: Some("OIII_4960"),
        is_emission: true,
    },
    AtomicLineEntry {
        id: "Ha_6565",
        ion: "H I",
        label: "Hα 6564.61",
        band: "Optical",
        lambda_rest_a: 6564.614,
        f_osc: 0.6407,
        gamma_s: 4.41e7,
        mass_amu: 1.008,
        doublet_partner: None,
        is_emission: true,
    },
    AtomicLineEntry {
        id: "NII_6585",
        ion: "[N II]",
        label: "[N II] 6585.27",
        band: "Optical",
        lambda_rest_a: 6585.27,
        f_osc: 0.0,
        gamma_s: 0.0,
        mass_amu: 14.007,
        doublet_partner: None,
        is_emission: true,
    },
    // --- X-Ray Resonance Absorption Lines ---
    AtomicLineEntry {
        id: "OVII_21.6",
        ion: "O VII",
        label: "O VII Heα 21.602",
        band: "X-ray",
        lambda_rest_a: 21.6019,
        f_osc: 0.696,
        gamma_s: 3.31e12,
        mass_amu: 15.999,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "OVIII_18.97",
        ion: "O VIII",
        label: "O VIII Lyα 18.969",
        band: "X-ray",
        lambda_rest_a: 18.9689,
        f_osc: 0.416,
        gamma_s: 2.57e12,
        mass_amu: 15.999,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "NeIX_13.45",
        ion: "Ne IX",
        label: "Ne IX Heα 13.447",
        band: "X-ray",
        lambda_rest_a: 13.4471,
        f_osc: 0.724,
        gamma_s: 8.87e12,
        mass_amu: 20.180,
        doublet_partner: None,
        is_emission: false,
    },
    AtomicLineEntry {
        id: "FeXVII_15.01",
        ion: "Fe XVII",
        label: "Fe XVII 15.014",
        band: "X-ray",
        lambda_rest_a: 15.014,
        f_osc: 2.31, // NIST ASD, same source as ionization::ION_SPECS
        gamma_s: 2.28e13,
        mass_amu: 55.845,
        doublet_partner: None,
        is_emission: false,
    },
];

/// Look up a transition in `LINE_ID_CATALOG` by id, ion name, or partial label (case-insensitive).
/// Allocation-free: normalizes ASCII case and `' '`/`'-'` separators on the fly.
pub fn lookup_line(query: &str) -> Option<&'static AtomicLineEntry> {
    let q = query.trim();
    if q.is_empty() {
        return None;
    }

    #[inline]
    fn norm_query_byte(b: u8) -> u8 {
        match b {
            b' ' | b'-' => b'_',
            _ => b.to_ascii_lowercase(),
        }
    }

    #[inline]
    fn eq_id_norm(id: &str, q: &str) -> bool {
        let ib = id.as_bytes();
        let qb = q.as_bytes();
        ib.len() == qb.len()
            && ib
                .iter()
                .zip(qb.iter())
                .all(|(&a, &b)| a.to_ascii_lowercase() == norm_query_byte(b))
    }

    #[inline]
    fn eq_ion_norm(ion: &str, q: &str) -> bool {
        let ib = ion.as_bytes();
        let qb = q.as_bytes();
        ib.len() == qb.len()
            && ib.iter().zip(qb.iter()).all(|(&a, &b)| {
                let a_norm = if a == b' ' {
                    b'_'
                } else {
                    a.to_ascii_lowercase()
                };
                a_norm == norm_query_byte(b)
            })
    }

    #[inline]
    fn eq_compact(target: &str, skip_byte: u8, q: &str) -> bool {
        let mut ti = target
            .bytes()
            .filter(|&b| b != skip_byte)
            .map(|b| b.to_ascii_lowercase());
        let mut qi = q
            .bytes()
            .filter(|&b| b != b' ' && b != b'-' && b != b'_')
            .map(|b| b.to_ascii_lowercase());
        loop {
            match (ti.next(), qi.next()) {
                (Some(a), Some(b)) if a == b => continue,
                (None, None) => return true,
                _ => return false,
            }
        }
    }

    if let Some(hit) = LINE_ID_CATALOG.iter().find(|e| eq_id_norm(e.id, q)) {
        return Some(hit);
    }
    if let Some(hit) = LINE_ID_CATALOG.iter().find(|e| eq_ion_norm(e.ion, q)) {
        return Some(hit);
    }
    LINE_ID_CATALOG
        .iter()
        .find(|e| eq_compact(e.id, b'_', q) || eq_compact(e.ion, b' ', q))
}

/// Astrophysical scale regime presets for curated absorption-line lists across
/// CGM, ICM, Cold-ISM, and IGM/WHIM sightlines.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ScaleLinePreset {
    /// Circumgalactic Medium (L* halo multiphase UV + EUV resonant lines).
    Cgm,
    /// Intracluster Medium (hot X-ray resonance transitions: O VII, O VIII, Fe XVII, Ne IX).
    Icm,
    /// Cold Interstellar Medium (neutral/low-ion UV + optical Na I D doublet).
    Ism,
    /// Intergalactic Medium / WHIM (H I Lyman series + warm-hot UV/X-ray tracers).
    Igm,
}

impl ScaleLinePreset {
    /// All four scale regimes in canonical order.
    pub const ALL: [ScaleLinePreset; 4] = [Self::Cgm, Self::Icm, Self::Ism, Self::Igm];

    /// Machine-readable identifier (`"cgm"`, `"icm"`, `"ism"`, `"igm"`).
    #[inline]
    pub const fn id(self) -> &'static str {
        match self {
            Self::Cgm => "cgm",
            Self::Icm => "icm",
            Self::Ism => "ism",
            Self::Igm => "igm",
        }
    }

    /// Human-readable preset label.
    #[inline]
    pub const fn label(self) -> &'static str {
        match self {
            Self::Cgm => "CGM Multiphase UV/EUV",
            Self::Icm => "ICM Hot X-Ray (XRISM / Athena)",
            Self::Ism => "Cold ISM UV & Optical",
            Self::Igm => "IGM Ly-alpha Forest & WHIM",
        }
    }

    /// Parse a scale preset name or demo snapshot preset identifier (case-insensitive).
    pub fn from_name(s: &str) -> Option<Self> {
        let key = s.trim().to_ascii_lowercase().replace([' ', '_'], "-");
        match key.as_str() {
            "cgm" | "demo-cgm" | "cgm-uv" => Some(Self::Cgm),
            "icm" | "demo-icm" | "icm-xray" | "xray" => Some(Self::Icm),
            "ism" | "demo-ism" | "cold-ism" | "ism-uv" => Some(Self::Ism),
            "igm" | "demo-igm" | "whim" | "igm-whim" => Some(Self::Igm),
            _ => None,
        }
    }

    /// Canonical `LINE_ID_CATALOG` transition IDs for this scale regime.
    pub const fn line_ids(self) -> &'static [&'static str] {
        match self {
            Self::Cgm => &[
                "HI_1216",
                "OVI_1032",
                "OVI_1038",
                "CIV_1548",
                "CIV_1551",
                "MgII_2796",
                "MgII_2803",
                "SiIV_1394",
                "SiIV_1403",
                "SiIII_1206",
                "SiII_1260",
                "CII_1335",
                "CIII_977",
                "NV_1239",
                "NeVIII_770",
            ],
            Self::Icm => &["OVII_21.6", "OVIII_18.97", "FeXVII_15.01", "NeIX_13.45"],
            Self::Ism => &[
                "OI_1302",
                "CII_1335",
                "SiII_1260",
                "FeII_2600",
                "MgII_2796",
                "MgII_2803",
                "NaI_5892",
                "NaI_5898",
            ],
            Self::Igm => &[
                "HI_1216",
                "HI_1026",
                "HI_973",
                "OVI_1032",
                "CIV_1548",
                "OVII_21.6",
                "OVIII_18.97",
            ],
        }
    }

    /// Resolve all canonical [`AtomicLineEntry`] records for this scale regime.
    pub fn lines(self) -> Vec<&'static AtomicLineEntry> {
        self.line_ids()
            .iter()
            .filter_map(|id| lookup_line(id))
            .collect()
    }

    /// Canonical `IonId` tracers supported by the 16-ion CLOUDY raycaster for this regime.
    pub const fn ion_ids(self) -> &'static [crate::ionization::IonId] {
        use crate::ionization::IonId;
        match self {
            Self::Cgm => &[
                IonId::HI,
                IonId::MgII,
                IonId::SiII,
                IonId::CII,
                IonId::SiIII,
                IonId::CIII,
                IonId::SiIV,
                IonId::CIV,
                IonId::NV,
                IonId::OVI,
                IonId::NeVIII,
            ],
            Self::Icm => &[IonId::OVII, IonId::OVIII, IonId::FeXVII],
            Self::Ism => &[
                IonId::HI,
                IonId::OI,
                IonId::CII,
                IonId::SiII,
                IonId::FeII,
                IonId::MgII,
            ],
            Self::Igm => &[IonId::HI, IonId::CIV, IonId::OVI, IonId::OVII, IonId::OVIII],
        }
    }

    /// Default sightline length [kpc] for this regime.
    ///
    /// CGM and ICM: a full halo traverse, `2 R` from `-R` to `+R` (pass `R_vir` for the CGM,
    /// `R_200c` for the ICM), clamped to the box when `box_size_kpc` is finite and positive.
    /// Cold ISM and IGM/WHIM: one crossing of the box (SALSA uses a fixed sightline length that
    /// crosses the simulation volume once; Nelson et al. 2025, arXiv:2510.19904, Sects. 2.6 and 3).
    /// Returns `0.0` when no finite positive length is available.
    pub fn sightline_length_kpc(self, r_halo_kpc: f64, box_size_kpc: f64) -> f64 {
        let ok = |x: f64| x.is_finite() && x > 0.0;
        let mut len = f64::INFINITY;
        if matches!(self, Self::Cgm | Self::Icm) && ok(r_halo_kpc) {
            len = 2.0 * r_halo_kpc;
        }
        if ok(box_size_kpc) {
            len = len.min(box_size_kpc);
        }
        if len.is_finite() {
            len
        } else {
            0.0
        }
    }
}

/// Candidate line identification match returned by [`identify_lines_at_wavelength`].
#[derive(Debug, Clone, Serialize)]
pub struct LineIdMatch {
    pub line: AtomicLineEntry,
    pub obs_wave_a: f64,
    pub rest_wave_query_a: f64,
    pub delta_lambda_rest_a: f64,
    pub delta_v_kms: f64,
    pub implied_z: f64,
}

/// Identify atomic transitions matching an observed wavelength `obs_wave_a` [Å] at trial
/// redshift `z_guess` within rest-frame tolerance `tol_a` [Å], sorted by `|Δλ_rest|`.
pub fn identify_lines_at_wavelength(
    obs_wave_a: f64,
    z_guess: f64,
    tol_a: f64,
) -> Vec<LineIdMatch> {
    if !obs_wave_a.is_finite() || obs_wave_a <= 0.0 || !z_guess.is_finite() || z_guess <= -0.99 {
        return Vec::new();
    }
    let tol = tol_a.abs().max(0.01);
    let rest_q = obs_wave_a / (1.0 + z_guess);
    let mut matches: Vec<LineIdMatch> = LINE_ID_CATALOG
        .iter()
        .filter_map(|&line| {
            let dlam = rest_q - line.lambda_rest_a;
            if dlam.abs() <= tol {
                let dv = C_KMS * dlam / line.lambda_rest_a;
                let implied_z = (obs_wave_a / line.lambda_rest_a) - 1.0;
                Some(LineIdMatch {
                    line,
                    obs_wave_a,
                    rest_wave_query_a: rest_q,
                    delta_lambda_rest_a: dlam,
                    delta_v_kms: dv,
                    implied_z,
                })
            } else {
                None
            }
        })
        .collect();

    matches.sort_by(|a, b| {
        a.delta_lambda_rest_a
            .abs()
            .partial_cmp(&b.delta_lambda_rest_a.abs())
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    matches
}

// ============================================================================
// 2. Damped Levenberg-Marquardt Multi-Component & Joint-Multiplet Voigt Fitter
// ============================================================================

/// One spectral transition supplied to [`fit_voigt_lm`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitionSpectrumInput {
    #[serde(default)]
    pub line_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub lambda_rest_a: Option<f64>,
    #[serde(default)]
    pub f_osc: Option<f64>,
    #[serde(default)]
    pub gamma_s: Option<f64>,
    pub vel_kms: Vec<f64>,
    pub flux: Vec<f64>,
    pub flux_err: Vec<f64>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    /// Optional tabulated HST/COS instrument LSF; when set and covering the observed-frame
    /// wavelength `(1 + redshift) * lambda_rest_a` via [`CosLsf::table_covers`], replaces the
    /// Gaussian `resolving_power` kernel.
    #[serde(default)]
    pub lsf: Option<CosLsf>,
    /// Optional absorber redshift `z` for observed-frame COS LSF gating (defaults to request
    /// `redshift` or `0.0`).
    #[serde(default)]
    pub redshift: Option<f64>,
}

/// Resolved atomic & spectral data for one transition inside the LM fitter.
#[derive(Debug, Clone)]
struct ResolvedTransition {
    line_id: String,
    label: String,
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s: f64,
    vel_kms: Vec<f64>,
    /// Padded velocity grid (`vel_kms.len() + 2 * lsf_plan.pad_radius()` pixels) so optical depth
    /// is evaluated beyond the window edges before LSF convolution, with `sub` points per pixel.
    vel_model: Vec<f64>,
    /// [`frequency_offset`] of `vel_model`, where a line's profile is a Voigt function.
    offset_model: Vec<f64>,
    /// Sub-pixel points per pixel of `vel_model` (odd). A spectrum's pixel holds the mean flux over
    /// the pixel, so a line narrower than about 3 pixels needs more than its centre value.
    sub: usize,
    dv_kms: f64,
    flux: Vec<f64>,
    flux_err: Vec<f64>,
    lsf_plan: LsfPlan,
    lsf_warning: Option<String>,
    mask: Vec<bool>,
    /// True if input velocity grid was descending and reversed to ascending for LSF convolution.
    reversed: bool,
}

/// Initial guess and tie/fix constraints for a single Voigt absorption component.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtComponentGuess {
    pub v_center_kms: f64,
    pub log10_n_cm2: f64,
    pub b_kms: f64,
    #[serde(default)]
    pub fixed: bool,
    #[serde(default)]
    pub fix_v: bool,
    #[serde(default)]
    pub fix_log_n: bool,
    #[serde(default)]
    pub fix_b: bool,
    #[serde(default)]
    pub tie_v_to: Option<usize>,
    #[serde(default)]
    pub tie_b_to: Option<usize>,
}

/// Request payload for [`fit_voigt_lm`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtLmRequest {
    pub transitions: Vec<TransitionSpectrumInput>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    /// Optional global tabulated HST/COS LSF applied to transitions whose observed-frame
    /// wavelength `(1 + redshift) * lambda_rest_a` is covered by [`CosLsf::table_covers`]
    /// (replaces the Gaussian `resolving_power` kernel).
    #[serde(default)]
    pub lsf: Option<CosLsf>,
    /// Optional global absorber redshift `z` used for observed-frame COS LSF gating (default `0.0`).
    #[serde(default, alias = "z_obs")]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub initial_components: Vec<VoigtComponentGuess>,
    #[serde(default)]
    pub max_iterations: Option<usize>,
    #[serde(default)]
    pub v_fit_min_kms: Option<f64>,
    #[serde(default)]
    pub v_fit_max_kms: Option<f64>,
    #[serde(default)]
    pub object_name: Option<String>,
}

/// Fitted Voigt component with exact Jacobian covariance $1\sigma$ uncertainties.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FittedVoigtComponent {
    pub index: usize,
    pub v_center_kms: f64,
    pub v_err_kms: f64,
    pub log10_n_cm2: f64,
    pub log_n_err_dex: f64,
    pub b_kms: f64,
    pub b_err_kms: f64,
    pub fixed_v: bool,
    pub fixed_log_n: bool,
    pub fixed_b: bool,
    pub tie_v_to: Option<usize>,
    pub tie_b_to: Option<usize>,
}

/// Fitted model curves & normalized residuals for a single transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransitionFitOutput {
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub vel_kms: Vec<f64>,
    pub flux_obs: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub model_flux: Vec<f64>,
    pub residuals_sigma: Vec<f64>,
    pub component_fluxes: Vec<Vec<f64>>,
}

/// Complete output of [`fit_voigt_lm`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtLmResult {
    pub converged: bool,
    pub iterations: usize,
    pub n_data: usize,
    pub n_free_params: usize,
    pub dof: usize,
    pub chi2: f64,
    pub chi2_red: f64,
    pub aic: f64,
    pub bic: f64,
    pub log10_n_total: f64,
    pub log10_n_total_err: f64,
    pub resolving_power: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsf: Option<CosLsf>,
    pub components: Vec<FittedVoigtComponent>,
    pub transitions: Vec<TransitionFitOutput>,
    pub covariance: Vec<Vec<f64>>,
    pub apj_latex: String,
    pub csv: String,
    /// Non-fatal scientific warnings (e.g., requested COS LSF outside grating table coverage).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

#[derive(Debug, Clone, Copy)]
struct CompState {
    v: f64,
    log_n: f64,
    b: f64,
}

#[derive(Debug, Clone, Copy)]
enum ParamSlot {
    V(usize),
    LogN(usize),
    B(usize),
}

impl ResolvedTransition {
    /// Sub-pixel points per pixel that resolve a line of Doppler parameter `b_kms`.
    fn sub_for(&self, b_kms: f64) -> usize {
        subsample_factor(self.dv_kms, b_kms, self.vel_model.len() / self.sub, MAX_FIT_FINE_PIXELS)
    }

    /// Re-grid the model for lines down to `b_kms` wide.
    fn resolve_b(&mut self, b_kms: f64) {
        let sub = self.sub_for(b_kms);
        if sub != self.sub {
            let centres: Vec<f64> =
                self.vel_model.iter().skip(self.sub / 2).step_by(self.sub).copied().collect();
            self.vel_model = subpixel_grid(&centres, sub);
            self.offset_model = offsets(&self.vel_model);
            self.sub = sub;
        }
    }

    /// Points of `vel_model` a component absorbs in: all of them on the pixel grid, and on a
    /// sub-pixel grid only where its tau exceeds 4e-7, which keeps the finer grid affordable.
    fn window(&self, v: f64, b_kms: f64, a_damp: f64, tau_0: f64) -> std::ops::Range<usize> {
        if self.sub == 1 {
            return 0..self.vel_model.len();
        }
        let half = wing_half_width(b_kms, a_damp, tau_0);
        let lo = self.vel_model.partition_point(|&x| x < v - half);
        lo..self.vel_model.partition_point(|&x| x <= v + half).max(lo)
    }

    /// Pixel means of a quantity on `vel_model`, then the LSF. `fine` holds the quantity on the points `win`
    /// and it is `rest` elsewhere; `pix` is scratch.
    fn observe(&self, fine: &[f64], win: std::ops::Range<usize>, rest: f64, pix: &mut [f64], out: &mut [f64]) {
        let pix = &mut pix[..self.vel_model.len() / self.sub];
        pix.fill(rest);
        let mut i = win.start;
        while i < win.end {
            let p = i / self.sub;
            let (first, last) = (p * self.sub, (p + 1) * self.sub);
            let at = |i: usize| if win.contains(&i) { fine[i - win.start] } else { rest };
            pix[p] = if self.sub == 1 { at(i) } else { (first..last).map(at).sum::<f64>() / self.sub as f64 };
            i = last;
        }
        self.lsf_plan.convolve_padded_into(pix, out);
    }

    /// The line of component `c` in this transition.
    fn line(&self, c: CompState) -> ComponentLine {
        let lambda_cm = self.lambda_rest_a * 1e-8;
        let b_kms = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
        let (x0, inv_b) = line_in_frequency(c.v, b_kms);
        let inv_b_cms = 1.0 / b_kms * 1e-5;
        let n_col = 10.0_f64.powf(c.log_n.clamp(LOG_N_MIN, LOG_N_MAX));
        let a_damp = (self.gamma_s * lambda_cm * (0.25 * std::f64::consts::FRAC_1_PI)) * inv_b_cms;
        let tau_0 = SQRT_PI_E2_OVER_MEC * self.f_osc * lambda_cm * n_col * inv_b_cms;
        ComponentLine { x0, inv_b, a_damp, tau_0, win: self.window(c.v, b_kms, a_damp, tau_0) }
    }
}

fn offsets(vel_kms: &[f64]) -> Vec<f64> {
    vel_kms.iter().map(|&v| frequency_offset(v)).collect()
}

/// One component's line in one transition: tau = tau_0 H((x - x0) inv_b, a) on the points `win`
/// ([`line_in_frequency`]).
struct ComponentLine {
    x0: f64,
    inv_b: f64,
    a_damp: f64,
    tau_0: f64,
    win: std::ops::Range<usize>,
}

impl ComponentLine {
    /// H on the points `win` of `offset_model`.
    fn profile<'a>(&self, offset_model: &[f64], u_buf: &mut [f64], h_buf: &'a mut [f64]) -> &'a [f64] {
        let n_w = self.win.len();
        for (u, &x) in u_buf.iter_mut().zip(&offset_model[self.win.clone()]) {
            *u = (x - self.x0) * self.inv_b;
        }
        voigt_profile_slice(&u_buf[..n_w], self.a_damp, &mut h_buf[..n_w]);
        &h_buf[..n_w]
    }
}

/// Points of one evaluation (model points times components, or derivatives) from which idle threads share it: about
/// 0.1 ms of work. Each thread writes its own arrays and sums keep their order, so the result has the same bits.
const MIN_PARALLEL_POINTS: usize = 8192;

/// Whether to share an evaluation of `points`. Only a thread of the pool does: a caller outside it would wait at every
/// evaluation for whatever fills the pool (a direct fit took 5 s instead of 0.1 s while maps rendered).
fn shares(points: usize) -> bool {
    points >= MIN_PARALLEL_POINTS && rayon::current_thread_index().is_some()
}

/// Work arrays of one thread, each as long as the largest model grid it has seen.
#[derive(Default)]
struct Scratch {
    u: Vec<f64>,
    h: Vec<f64>,
    tau_plus: Vec<f64>,
    tau_minus: Vec<f64>,
    fine: Vec<f64>,
    pix: Vec<f64>,
    m_diff: Vec<f64>,
}

fn with_scratch<T>(len: usize, f: impl FnOnce(&mut Scratch) -> T) -> T {
    thread_local!(static SCRATCH: std::cell::RefCell<Scratch> = std::cell::RefCell::default());
    SCRATCH.with_borrow_mut(|s| {
        if s.u.len() < len {
            for v in [&mut s.u, &mut s.h, &mut s.tau_plus, &mut s.tau_minus, &mut s.fine, &mut s.pix, &mut s.m_diff] {
                v.resize(len, 0.0);
            }
        }
        f(s)
    })
}

/// Optical depths of one transition for one set of components. The Jacobian at an accepted step starts from the arrays
/// that step was judged with.
#[derive(Default)]
struct TauState {
    /// tau of each component on its window; stale elsewhere.
    comp: Vec<Vec<f64>>,
    win: Vec<std::ops::Range<usize>>,
    total: Vec<f64>,
    /// exp(-total)
    flux: Vec<f64>,
}

impl TauState {
    fn new(n_comp: usize, n_model: usize) -> Self {
        Self {
            comp: vec![vec![0.0; n_model]; n_comp],
            win: vec![0..0; n_comp],
            total: vec![0.0; n_model],
            flux: vec![0.0; n_model],
        }
    }

    fn evaluate(&mut self, tr: &ResolvedTransition, comps: &[CompState]) {
        let one = |((&c, tau), win): ((&CompState, &mut Vec<f64>), &mut std::ops::Range<usize>), s: &mut Scratch| {
            let line = tr.line(c);
            let h = line.profile(&tr.offset_model, &mut s.u, &mut s.h);
            *win = line.win.clone();
            for (t, &h) in tau[win.clone()].iter_mut().zip(h) {
                *t = line.tau_0 * h;
            }
        };
        let len = self.total.len();
        if shares(len * comps.len()) {
            let lines = comps.par_iter().zip(&mut self.comp).zip(&mut self.win);
            lines.for_each(|line| with_scratch(len, |s| one(line, s)));
        } else {
            let lines = comps.iter().zip(&mut self.comp).zip(&mut self.win);
            with_scratch(len, |s| lines.for_each(|line| one(line, s)));
        }
        self.total.fill(0.0);
        for (tau, win) in self.comp.iter().zip(&self.win) {
            for (total, &t) in self.total[win.clone()].iter_mut().zip(&tau[win.clone()]) {
                *total += t;
            }
        }
        transmission_into(&self.total, &mut self.flux);
    }
}

fn resolve_transition(
    t: &TransitionSpectrumInput,
    global_r: Option<f64>,
    global_lsf: Option<CosLsf>,
    global_redshift: Option<f64>,
    v_fit_min: Option<f64>,
    v_fit_max: Option<f64>,
) -> Result<ResolvedTransition, String> {
    let n = t.vel_kms.len().min(t.flux.len());
    if n < 5 {
        return Err("Transition spectrum must have at least 5 velocity/flux pixels".into());
    }
    if n > MAX_FIT_PIXELS {
        return Err(format!(
            "Transition spectrum has {n} pixels, exceeding maximum allowed ({MAX_FIT_PIXELS})"
        ));
    }
    if !t.vel_kms[..n].iter().all(|v| v.is_finite()) {
        return Err("Transition velocity grid contains non-finite values".into());
    }
    let v_fit_min = v_fit_min.filter(|v| v.is_finite());
    let v_fit_max = v_fit_max.filter(|v| v.is_finite());
    let cat = t.line_id.as_deref().and_then(lookup_line);
    let lambda_rest_a = t
        .lambda_rest_a
        .filter(|x| x.is_finite() && *x > 0.0)
        .or_else(|| cat.map(|c| c.lambda_rest_a))
        .unwrap_or(1031.9261);
    let f_osc = t
        .f_osc
        .filter(|x| x.is_finite() && *x > 0.0)
        .or_else(|| cat.map(|c| c.f_osc))
        .filter(|x| *x > 0.0)
        .unwrap_or(0.1325);
    let gamma_s = t
        .gamma_s
        .filter(|x| x.is_finite() && *x >= 0.0)
        .or_else(|| cat.map(|c| c.gamma_s))
        .unwrap_or(4.149e8);
    let line_id = t
        .line_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cat.map(|c| c.id.to_string()))
        .unwrap_or_else(|| format!("LINE_{lambda_rest_a:.2}"));
    let label = t
        .label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cat.map(|c| c.label.to_string()))
        .unwrap_or_else(|| line_id.clone());

    const MAX_ABS_FLUX: f64 = 1.0e12;
    if t.flux[..n]
        .iter()
        .any(|&f| f.is_finite() && f.abs() > MAX_ABS_FLUX)
    {
        return Err(
            "Transition flux values exceed maximum supported magnitude (|flux| <= 1e12)".into(),
        );
    }
    let reversed = n >= 2 && t.vel_kms[0] > t.vel_kms[n - 1];
    let mut vel_kms: Vec<f64> = t.vel_kms[..n].to_vec();
    let mut flux_finite: Vec<bool> = t.flux[..n].iter().map(|f| f.is_finite()).collect();
    let mut flux: Vec<f64> = t.flux[..n]
        .iter()
        .map(|&f| if f.is_finite() { f } else { 1.0 })
        .collect();
    let mut flux_err: Vec<f64> = (0..n)
        .map(|i| {
            t.flux_err
                .get(i)
                .copied()
                .filter(|e| e.is_finite() && *e > 1e-4)
                .unwrap_or(0.03)
        })
        .collect();
    if reversed {
        vel_kms.reverse();
        flux_finite.reverse();
        flux.reverse();
        flux_err.reverse();
    }

    let dv_kms = ((vel_kms[n - 1] - vel_kms[0]).abs() / ((n - 1) as f64)).max(1e-3);
    let r = t.resolving_power.or(global_r).filter(|&v| v.is_finite() && v > 10.0);
    let cos_lsf = t.lsf.or(global_lsf);
    let z_eff = t
        .redshift
        .or(global_redshift)
        .filter(|&z| z.is_finite() && z >= 0.0)
        .unwrap_or(0.0);
    let lambda_obs_a = lambda_rest_a * (1.0 + z_eff);
    let lsf_warning = cos_lsf.and_then(|lsf| {
        if lsf.table_covers(lambda_obs_a) {
            None
        } else {
            Some(format!(
                "{line_id}: requested COS LSF {lsf:?} does not cover observed wavelength \
                 {lambda_obs_a:.2} A (rest {lambda_rest_a:.2} A at z={z_eff:.4}); fell back to Gaussian LSF."
            ))
        }
    });
    let lsf_plan = LsfPlan::build(n, dv_kms, lambda_obs_a, r, cos_lsf);
    let vel_model = build_padded_vel_grid(&vel_kms, dv_kms, lsf_plan.pad_radius());

    let mask: Vec<bool> = vel_kms
        .iter()
        .enumerate()
        .map(|(i, &v)| {
            let in_v = v_fit_min.is_none_or(|lo| v >= lo) && v_fit_max.is_none_or(|hi| v <= hi);
            let is_masked = flux_err[i] >= MASKED_FLUX_ERR * 0.5;
            in_v && flux_finite[i] && !is_masked
        })
        .collect();
    if !mask.iter().any(|&m| m) {
        return Err("No valid pixels fall within the requested velocity fitting window".into());
    }

    Ok(ResolvedTransition {
        line_id,
        label,
        lambda_rest_a,
        f_osc,
        gamma_s,
        vel_kms,
        offset_model: offsets(&vel_model),
        vel_model,
        sub: 1,
        dv_kms,
        flux,
        flux_err,
        lsf_plan,
        lsf_warning,
        mask,
        reversed,
    })
}

/// Evaluate exact multi-component Voigt model flux (with optional Gaussian LSF convolution)
/// for a given transition atomic spec and velocity grid.
pub fn evaluate_voigt_transition_flux(
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s: f64,
    vel_kms: &[f64],
    components: &[(f64, f64, f64)],
    resolving_power: Option<f64>,
) -> Vec<f64> {
    evaluate_voigt_transition_flux_with_lsf(
        lambda_rest_a,
        f_osc,
        gamma_s,
        vel_kms,
        components,
        resolving_power,
        None,
    )
}

/// Evaluate exact multi-component Voigt model flux with optional tabulated HST/COS LSF or
/// Gaussian LSF convolution at `z = 0`. For non-zero absorber redshift, use
/// [`evaluate_voigt_transition_flux_with_lsf_at_z`].
pub fn evaluate_voigt_transition_flux_with_lsf(
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s: f64,
    vel_kms: &[f64],
    components: &[(f64, f64, f64)],
    resolving_power: Option<f64>,
    lsf: Option<CosLsf>,
) -> Vec<f64> {
    evaluate_voigt_transition_flux_with_lsf_at_z(
        lambda_rest_a,
        f_osc,
        gamma_s,
        vel_kms,
        components,
        resolving_power,
        lsf,
        0.0,
    )
}

/// Evaluate exact multi-component Voigt model flux with optional tabulated HST/COS LSF
/// gated on observed-frame wavelength `(1 + redshift) * lambda_rest_a`.
#[allow(clippy::too_many_arguments)]
pub fn evaluate_voigt_transition_flux_with_lsf_at_z(
    lambda_rest_a: f64,
    f_osc: f64,
    gamma_s: f64,
    vel_kms: &[f64],
    components: &[(f64, f64, f64)],
    resolving_power: Option<f64>,
    lsf: Option<CosLsf>,
    redshift: f64,
) -> Vec<f64> {
    let n = vel_kms.len();
    if n == 0 {
        return Vec::new();
    }
    if !lambda_rest_a.is_finite()
        || lambda_rest_a <= 0.0
        || !f_osc.is_finite()
        || f_osc <= 0.0
        || !gamma_s.is_finite()
        || gamma_s < 0.0
    {
        return vec![1.0; n];
    }
    let first_finite = vel_kms.iter().copied().find(|v| v.is_finite());
    let last_finite = vel_kms.iter().rev().copied().find(|v| v.is_finite());
    let descending = match (first_finite, last_finite) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    };
    let vel_asc_owned: Vec<f64>;
    let vel_eval: &[f64] = if descending {
        vel_asc_owned = vel_kms.iter().rev().copied().collect();
        &vel_asc_owned
    } else {
        vel_kms
    };
    let (plan, vel_model) = if n >= 3 {
        let dv = ((vel_eval[n - 1] - vel_eval[0]).abs() / ((n - 1) as f64)).max(1e-3);
        let z_eff = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
        let lambda_obs_a = lambda_rest_a * (1.0 + z_eff);
        let plan = LsfPlan::build(n, dv, lambda_obs_a, resolving_power, lsf);
        let vel_model = build_padded_vel_grid(vel_eval, dv, plan.pad_radius());
        (plan, vel_model)
    } else {
        (LsfPlan::None, vel_eval.to_vec())
    };
    let b_min = components.iter().map(|c| c.2).filter(|b| b.is_finite()).fold(f64::INFINITY, f64::min);
    let dv = if n >= 2 { (vel_eval[n - 1] - vel_eval[0]).abs() / ((n - 1) as f64) } else { 0.0 };
    let sub = if vel_model.iter().all(|v| v.is_finite()) {
        subsample_factor(dv, b_min.clamp(B_KMS_MIN, B_KMS_MAX), vel_model.len(), MAX_FIT_FINE_PIXELS)
    } else {
        1
    };
    let vel_model = subpixel_grid(&vel_model, sub);
    let offset_model = offsets(&vel_model);
    let n_m = vel_model.len();
    let lambda_cm = lambda_rest_a * 1e-8;
    let coeff_tau = SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm;
    let mut tau = vec![0.0_f64; n_m];
    let mut u_buf = vec![0.0_f64; n_m];
    let mut h_buf = vec![0.0_f64; n_m];

    for &(vc, log_n, b_in) in components {
        if !vc.is_finite() || !log_n.is_finite() || !b_in.is_finite() {
            continue;
        }
        let b_kms = b_in.clamp(B_KMS_MIN, B_KMS_MAX);
        let b_cms = b_kms * 1e5;
        let (x0, inv_b) = line_in_frequency(vc, b_kms);
        let n_col = 10.0_f64.powf(log_n.clamp(LOG_N_MIN, LOG_N_MAX));
        let a_damp = (gamma_s * lambda_cm) / (4.0 * PI * b_cms);
        let tau_0 = coeff_tau * n_col / b_cms;
        if !a_damp.is_finite() || !tau_0.is_finite() || tau_0 <= 0.0 {
            continue;
        }
        for i in 0..n_m {
            u_buf[i] = (offset_model[i] - x0) * inv_b;
        }
        voigt_profile_slice(&u_buf, a_damp, &mut h_buf);
        for i in 0..n_m {
            tau[i] += tau_0 * h_buf[i];
        }
    }

    let mut flux: Vec<f64> = tau
        .into_iter()
        .map(|t| {
            let t_safe = if t.is_finite() {
                t.clamp(0.0, 500.0)
            } else if t.is_sign_positive() {
                500.0
            } else {
                0.0
            };
            (-t_safe).exp()
        })
        .collect();
    let binned = bin_subpixels(&mut flux, sub).len();
    flux.truncate(binned);
    if n >= 3 {
        let mut out = vec![0.0_f64; n];
        plan.convolve_padded_into(&flux, &mut out);
        if descending {
            out.reverse();
        }
        return out;
    }
    if descending {
        flux.reverse();
    }
    flux
}

/// Smallest H I column [log10 cm^-2] a damped start is tried for: below it the wings hide in the Doppler core.
const DAMPED_LOG_N: f64 = 18.5;

/// Start of a fit from the damping wings of an H I trough, where tau = K / v^2 and K gives N whatever b is. `None`
/// unless the line is hydrogen's and its widest trough is as wide as [`DAMPED_LOG_N`] makes it. A start from the
/// apparent optical depth is 5 dex too low there, and a fit from it fills the trough with saturated lines.
pub(crate) fn damped_start(t: &TransitionSpectrumInput) -> Option<VoigtComponentGuess> {
    let (lambda, f_osc, gamma) = (t.lambda_rest_a?, t.f_osc?, t.gamma_s?);
    if fit_check::listed_line(lambda)?.element != "H" {
        return None;
    }
    let px = fit_check::usable(t);
    let k = ((fit_check::fwhm_kms(t) / fit_check::pixel_kms(t)).round() as usize).max(5);
    if px.len() < 2 * k {
        return None;
    }
    // widest run of pixels whose running mean is below one half
    let deep = |w: &[usize]| w.iter().map(|&i| t.flux[i]).sum::<f64>() < 0.5 * k as f64;
    let (mut widest, mut run) = (0..0, 0..0);
    for (j, w) in px.windows(k).enumerate() {
        run = if deep(w) { if run.is_empty() { j..j + 1 } else { run.start..j + 1 } } else { 0..0 };
        if run.len() > widest.len() {
            widest = run.clone();
        }
    }
    if widest.is_empty() {
        return None;
    }
    let (v0, v1) = (t.vel_kms[px[widest.start + k / 2]], t.vel_kms[px[widest.end - 1 + k / 2]]);
    let wing_k = std::f64::consts::LN_2 * (0.5 * (v1 - v0)).powi(2);
    // K = tau_0 b a b / sqrt(pi) of the wing tau = tau_0 a / (sqrt(pi) u^2)
    let lambda_cm = lambda * 1e-8;
    let k_per_n = SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm * 1e-5 * gamma * lambda_cm * 1e-5 / (4.0 * PI * PI.sqrt());
    let log_n = (wing_k / k_per_n).log10();
    (log_n >= DAMPED_LOG_N).then_some(VoigtComponentGuess {
        v_center_kms: 0.5 * (v0 + v1),
        log10_n_cm2: log_n,
        b_kms: 20.0,
        ..FREE_COMPONENT
    })
}

/// Auto-seed 1..=4 initial Voigt components from apparent optical depth peaks when none are provided.
fn auto_seed_components(tr: &ResolvedTransition, max_k: usize) -> Vec<VoigtComponentGuess> {
    let n = tr.vel_kms.len();
    let lambda_cm = tr.lambda_rest_a * 1e-8;
    let coeff_tau = SQRT_PI_E2_OVER_MEC * tr.f_osc * lambda_cm;
    let tau_raw: Vec<f64> = tr
        .flux
        .iter()
        .enumerate()
        .map(|(i, &f)| {
            if tr.mask[i] {
                -(f.clamp(0.01, 1.0)).ln()
            } else {
                0.0
            }
        })
        .collect();
    let mut tau_sm = vec![0.0_f64; n];
    for (i, slot) in tau_sm.iter_mut().enumerate() {
        let i0 = i.saturating_sub(2);
        let i1 = (i + 2).min(n - 1);
        let mut s = 0.0;
        let mut cnt = 0usize;
        for j in i0..=i1 {
            if tr.mask[j] {
                s += tau_raw[j];
                cnt += 1;
            }
        }
        *slot = if cnt > 0 { s / (cnt as f64) } else { 0.0 };
    }

    let mut peaks: Vec<(usize, f64)> = Vec::new();
    for i in 2..(n - 2) {
        if !tr.mask[i] {
            continue;
        }
        let thresh = (3.5 * tr.flux_err[i]).max(0.10);
        if tau_sm[i] > thresh
            && tau_sm[i] >= tau_sm[i - 1]
            && tau_sm[i] >= tau_sm[i + 1]
            && tau_sm[i] >= tau_sm[i - 2]
            && tau_sm[i] >= tau_sm[i + 2]
        {
            peaks.push((i, tau_sm[i]));
        }
    }
    peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    let mut out = Vec::new();
    for (idx, tau_pk) in peaks {
        let vc = tr.vel_kms[idx];
        if out
            .iter()
            .any(|c: &VoigtComponentGuess| (c.v_center_kms - vc).abs() < 20.0)
        {
            continue;
        }
        let b_init = 18.0;
        let n_init = (tau_pk * (b_init * 1e5) / coeff_tau).max(1e11);
        out.push(VoigtComponentGuess {
            v_center_kms: vc,
            log10_n_cm2: n_init.log10().clamp(11.0, 20.0),
            b_kms: b_init,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        });
        if out.len() >= max_k {
            break;
        }
    }

    if out.is_empty() {
        // Fallback single component at deepest pixel
        let (min_idx, _) = tr
            .flux
            .iter()
            .enumerate()
            .filter(|(i, _)| tr.mask[*i])
            .min_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
            .unwrap_or((n / 2, &0.5));
        let tau_pk = (-(tr.flux[min_idx].clamp(0.05, 0.95)).ln()).max(0.2);
        let b_init = 20.0;
        let n_init = (tau_pk * (b_init * 1e5) / coeff_tau).max(1e12);
        out.push(VoigtComponentGuess {
            v_center_kms: tr.vel_kms[min_idx],
            log10_n_cm2: n_init.log10().clamp(11.0, 20.0),
            b_kms: b_init,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        });
    }

    out.sort_by(|a, b| {
        a.v_center_kms
            .partial_cmp(&b.v_center_kms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    out
}

/// Solve a linear system $M x = b$ ($n \times n$, row-major flat buffer) in-place via
use crate::math_util::solve_linear_system_flat;

/// Invert a symmetric positive-(semi)definite $n \times n$ Fisher matrix $H = J^T W J$
/// (row-major flat slice) via diagonally equilibrated Jacobi eigendecomposition.
///
/// Returns `(inv, rank_deficient_count)`:
/// - Parameters with negligible sensitivity ($H_{ii} < 10^{-8}$, e.g. deeply saturated
///   $\tau \ge 500$ cores or out-of-window components) are excluded from the active subspace
///   and assigned `0.0` variance rather than a fabricated $\sim 10^{12}$ ridge inverse.
/// - Collinear/coincident directions ($\lambda_k \le 10^{-10} \lambda_{\max}$ in the
///   equilibrated correlation matrix) are truncated via Moore-Penrose pseudoinverse so
///   uncertainties never blow up to $\sim 10^6$ dex or km/s.
fn invert_fisher_psd(n: usize, mat: &[f64]) -> (Vec<Vec<f64>>, usize) {
    if n == 0 || mat.len() < n * n {
        return (Vec::new(), 0);
    }
    const MIN_DIAG_SENSITIVITY: f64 = 1.0e-8;
    const REL_EIG_TOL: f64 = 1.0e-10;

    let mut active: Vec<usize> = Vec::with_capacity(n);
    let mut diag_sqrt = vec![0.0_f64; n];
    for i in 0..n {
        let d = mat[i * n + i];
        if d.is_finite() && d >= MIN_DIAG_SENSITIVITY {
            active.push(i);
            diag_sqrt[i] = d.sqrt();
        }
    }
    let mut inv = vec![vec![0.0_f64; n]; n];
    let m = active.len();
    let mut rank_deficient = n - m;
    if m == 0 {
        return (inv, rank_deficient);
    }

    // Build diagonally equilibrated symmetric matrix S (m x m, unit diagonal)
    let mut s = vec![0.0_f64; m * m];
    for a in 0..m {
        let ia = active[a];
        s[a * m + a] = 1.0;
        for b in (a + 1)..m {
            let ib = active[b];
            let v =
                0.5 * (mat[ia * n + ib] + mat[ib * n + ia]) / (diag_sqrt[ia] * diag_sqrt[ib]);
            let v = if v.is_finite() { v } else { 0.0 };
            s[a * m + b] = v;
            s[b * m + a] = v;
        }
    }

    // Symmetric Jacobi eigendecomposition: S = Q * diag(eig) * Q^T
    let mut q = vec![0.0_f64; m * m];
    for i in 0..m {
        q[i * m + i] = 1.0;
    }
    for _sweep in 0..64 {
        let mut max_off = 0.0_f64;
        for p in 0..m {
            for r in (p + 1)..m {
                let a_pr = s[p * m + r];
                let abs_pr = a_pr.abs();
                if abs_pr > max_off {
                    max_off = abs_pr;
                }
                if abs_pr <= 1.0e-15 {
                    continue;
                }
                let a_pp = s[p * m + p];
                let a_rr = s[r * m + r];
                let tau = (a_rr - a_pp) / (2.0 * a_pr);
                let t = if tau >= 0.0 {
                    1.0 / (tau + (1.0 + tau * tau).sqrt())
                } else {
                    -1.0 / (-tau + (1.0 + tau * tau).sqrt())
                };
                let c = 1.0 / (1.0 + t * t).sqrt();
                let sn = t * c;

                s[p * m + p] = a_pp - t * a_pr;
                s[r * m + r] = a_rr + t * a_pr;
                s[p * m + r] = 0.0;
                s[r * m + p] = 0.0;

                for k in 0..m {
                    if k == p || k == r {
                        continue;
                    }
                    let a_kp = s[k * m + p];
                    let a_kr = s[k * m + r];
                    let new_kp = c * a_kp - sn * a_kr;
                    let new_kr = sn * a_kp + c * a_kr;
                    s[k * m + p] = new_kp;
                    s[p * m + k] = new_kp;
                    s[k * m + r] = new_kr;
                    s[r * m + k] = new_kr;
                }
                for k in 0..m {
                    let q_kp = q[k * m + p];
                    let q_kr = q[k * m + r];
                    q[k * m + p] = c * q_kp - sn * q_kr;
                    q[k * m + r] = sn * q_kp + c * q_kr;
                }
            }
        }
        if max_off <= 1.0e-14 {
            break;
        }
    }

    let eig_max = (0..m).map(|k| s[k * m + k]).fold(0.0_f64, f64::max);
    let eig_tol = (eig_max * REL_EIG_TOL).max(1.0e-14);

    for k in 0..m {
        let lam = s[k * m + k];
        if !lam.is_finite() || lam <= eig_tol {
            rank_deficient += 1;
            continue;
        }
        let inv_lam = 1.0 / lam;
        for a in 0..m {
            let ia = active[a];
            let qa_w = (q[a * m + k] / diag_sqrt[ia]) * inv_lam;
            for b in a..m {
                let ib = active[b];
                let contrib = qa_w * (q[b * m + k] / diag_sqrt[ib]);
                inv[ia][ib] += contrib;
                if a != b {
                    inv[ib][ia] += contrib;
                }
            }
        }
    }

    (inv, rank_deficient)
}

fn resolve_tie_roots(
    n_comp: usize,
    ties: &[Option<usize>],
    kind: &str,
) -> Result<Vec<Option<usize>>, String> {
    let mut resolved = vec![None; n_comp];
    for i in 0..n_comp {
        let Some(first) = ties[i] else {
            continue;
        };
        if first >= n_comp || first == i {
            continue;
        }
        let mut visited = vec![false; n_comp];
        visited[i] = true;
        let mut cur = first;
        loop {
            if visited[cur] {
                return Err(format!(
                    "Cyclic {kind} tie detected involving Voigt component {i}"
                ));
            }
            visited[cur] = true;
            match ties[cur] {
                Some(next) if next < n_comp && next != cur => {
                    cur = next;
                }
                _ => {
                    resolved[i] = Some(cur);
                    break;
                }
            }
        }
    }
    Ok(resolved)
}

fn apply_ties(comps: &mut [CompState], guesses: &[VoigtComponentGuess]) {
    let k = comps.len();
    for i in 0..k {
        if let Some(target) = guesses[i].tie_v_to {
            if target < k && target != i {
                comps[i].v = comps[target].v;
            }
        }
        if let Some(target) = guesses[i].tie_b_to {
            if target < k && target != i {
                comps[i].b = comps[target].b;
            }
        }
    }
}

fn clamp_comp(c: &mut CompState, v_lo: f64, v_hi: f64) {
    let v_mid = 0.5 * (v_lo + v_hi);
    if !c.v.is_finite() {
        c.v = v_mid;
    }
    if !c.log_n.is_finite() {
        c.log_n = 14.0;
    }
    if !c.b.is_finite() {
        c.b = 20.0;
    }
    c.v = c.v.clamp(v_lo, v_hi);
    c.log_n = c.log_n.clamp(LOG_N_MIN, LOG_N_MAX);
    c.b = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
}

/// Run the Damped Levenberg-Marquardt Multi-Component & Joint-Multiplet Voigt Fitter.
pub fn fit_voigt_lm(req: &VoigtLmRequest) -> Result<VoigtLmResult, String> {
    fit_voigt_lm_with_max_components(req, None)
}

/// Run the Damped Levenberg-Marquardt Voigt Fitter with an optional cap on the number of
/// auto-seeded or initial velocity components (`1..=MAX_VOIGT_COMPONENTS`).
///
/// The first pass evaluates the model at pixel centres, which biases b by less than 1% for lines
/// wider than 3 pixels. If a fitted line is narrower, the fit continues from there with the model averaged over
/// each pixel, on a grid that resolves that line.
pub fn fit_voigt_lm_with_max_components(
    req: &VoigtLmRequest,
    max_components: Option<usize>,
) -> Result<VoigtLmResult, String> {
    // A narrow guess (or a restart from an earlier fit) needs the finer grid from the start.
    let guessed = req.initial_components.iter().map(|g| g.b_kms).filter(|b| b.is_finite());
    let mut b_res = guessed.fold(f64::INFINITY, f64::min).max(B_KMS_MIN);
    let (mut res, mut coarse) = fit_voigt_lm_on_grid(req, max_components, b_res)?;
    // Each pass may narrow a line by about a factor 3 before the grid has to follow it.
    for _ in 0..4 {
        if !coarse {
            break;
        }
        let mut next = req.clone();
        // It starts beside its solution and each step costs up to 13 times the first pass's.
        next.max_iterations = Some(req.max_iterations.unwrap_or(80).min(50));
        next.initial_components = res
            .components
            .iter()
            .enumerate()
            .map(|(i, c)| VoigtComponentGuess {
                v_center_kms: c.v_center_kms,
                log10_n_cm2: c.log10_n_cm2,
                b_kms: c.b_kms,
                ..req.initial_components.get(i).cloned().unwrap_or(FREE_COMPONENT)
            })
            .collect();
        b_res = res.components.iter().map(|c| c.b_kms).fold(b_res, f64::min);
        let before = res.iterations;
        (res, coarse) = fit_voigt_lm_on_grid(&next, max_components, b_res)?;
        res.iterations += before;
    }
    Ok(res)
}

pub(crate) const FREE_COMPONENT: VoigtComponentGuess = VoigtComponentGuess {
    v_center_kms: 0.0,
    log10_n_cm2: 0.0,
    b_kms: 0.0,
    fixed: false,
    fix_v: false,
    fix_log_n: false,
    fix_b: false,
    tie_v_to: None,
    tie_b_to: None,
};

/// One Levenberg-Marquardt run with the model grid resolving lines down to `b_res` km/s. The flag is
/// true when a fitted line came out too narrow for that grid.
fn fit_voigt_lm_on_grid(
    req: &VoigtLmRequest,
    max_components: Option<usize>,
    b_res: f64,
) -> Result<(VoigtLmResult, bool), String> {
    if req.transitions.is_empty() {
        return Err("At least one transition spectrum is required for Voigt fitting".into());
    }
    if req.transitions.len() > MAX_VOIGT_FIT_TRANSITIONS {
        return Err(format!(
            "Too many transitions ({}, maximum allowed is {MAX_VOIGT_FIT_TRANSITIONS})",
            req.transitions.len()
        ));
    }

    let mut transitions = Vec::with_capacity(req.transitions.len());
    for t in &req.transitions {
        transitions.push(resolve_transition(
            t,
            req.resolving_power,
            req.lsf,
            req.redshift,
            req.v_fit_min_kms,
            req.v_fit_max_kms,
        )?);
    }
    for t in &mut transitions {
        t.resolve_b(b_res);
    }
    // A line narrower than the model grid's step can hide between its points; the next pass has a
    // finer grid if the fit wants to go there.
    let b_lo = transitions
        .iter()
        .map(|t| t.dv_kms / t.sub as f64)
        .fold(0.0, f64::max)
        .clamp(B_KMS_MIN, 1.0);

    let v_lo = transitions
        .iter()
        .flat_map(|t| t.vel_kms.iter().copied())
        .fold(f64::INFINITY, f64::min)
        - V_BOUND_MARGIN_KMS;
    let v_hi = transitions
        .iter()
        .flat_map(|t| t.vel_kms.iter().copied())
        .fold(f64::NEG_INFINITY, f64::max)
        + V_BOUND_MARGIN_KMS;
    if !v_lo.is_finite() || !v_hi.is_finite() || v_lo > v_hi {
        return Err("Transition velocity grids do not form a finite velocity range".into());
    }

    let component_cap = max_components
        .map(|k| k.clamp(1, MAX_VOIGT_COMPONENTS))
        .unwrap_or(MAX_VOIGT_COMPONENTS);
    let auto_seed_cap = max_components
        .map(|k| k.clamp(1, MAX_VOIGT_COMPONENTS))
        .unwrap_or(4);
    let mut guesses: Vec<VoigtComponentGuess> = if req.initial_components.is_empty() {
        auto_seed_components(&transitions[0], auto_seed_cap)
    } else {
        req.initial_components
            .iter()
            .take(component_cap)
            .cloned()
            .collect()
    };

    if guesses.is_empty() {
        return Err("No Voigt components available to fit".into());
    }
    let n_comp = guesses.len();
    for (i, g) in guesses.iter().enumerate() {
        if (g.fixed || g.fix_v) && g.tie_v_to.is_some() {
            return Err(format!(
                "Conflicting constraints on Voigt component {i}: cannot both fix v and set tie_v_to"
            ));
        }
        if (g.fixed || g.fix_b) && g.tie_b_to.is_some() {
            return Err(format!(
                "Conflicting constraints on Voigt component {i}: cannot both fix b and set tie_b_to"
            ));
        }
    }
    let raw_v_ties: Vec<Option<usize>> = guesses.iter().map(|g| g.tie_v_to).collect();
    let raw_b_ties: Vec<Option<usize>> = guesses.iter().map(|g| g.tie_b_to).collect();
    let resolved_v_ties = resolve_tie_roots(n_comp, &raw_v_ties, "tie_v_to")?;
    let resolved_b_ties = resolve_tie_roots(n_comp, &raw_b_ties, "tie_b_to")?;
    for (i, g) in guesses.iter_mut().enumerate() {
        g.tie_v_to = resolved_v_ties[i];
        g.tie_b_to = resolved_b_ties[i];
    }

    // Build free parameter slot table
    let mut slots: Vec<ParamSlot> = Vec::new();
    for (i, g) in guesses.iter().enumerate() {
        if !g.fixed && !g.fix_v && g.tie_v_to.is_none() {
            slots.push(ParamSlot::V(i));
        }
        if !g.fixed && !g.fix_log_n {
            slots.push(ParamSlot::LogN(i));
        }
        if !g.fixed && !g.fix_b && g.tie_b_to.is_none() {
            slots.push(ParamSlot::B(i));
        }
    }
    let n_params = slots.len();

    let mut comps: Vec<CompState> = guesses
        .iter()
        .map(|g| {
            let mut c = CompState {
                v: g.v_center_kms,
                log_n: g.log10_n_cm2,
                b: g.b_kms,
            };
            clamp_comp(&mut c, v_lo, v_hi);
            c
        })
        .collect();
    apply_ties(&mut comps, &guesses);

    let max_pix = transitions
        .iter()
        .map(|t| t.vel_model.len())
        .max()
        .unwrap_or(16);
    // Precompute active masked (pixel_idx, inv_flux_err) pairs per transition once outside LM loop
    let masked_pixels_per_tr: Vec<Vec<(usize, f64)>> = transitions
        .iter()
        .map(|t| {
            t.mask
                .iter()
                .enumerate()
                .filter(|&(_, &m)| m)
                .map(|(i, _)| (i, 1.0 / t.flux_err[i]))
                .collect()
        })
        .collect();
    // Total active masked data points across all transitions
    let n_data: usize = masked_pixels_per_tr.iter().map(Vec::len).sum();

    // Pre-allocated scratch buffers hoisted outside the LM loop (zero per-iter/substep allocs)
    let mut jac_flat = vec![0.0_f64; n_params * n_data];
    let new_state =
        || -> Vec<TauState> { transitions.iter().map(|t| TauState::new(n_comp, t.vel_model.len())).collect() };
    let mut state = new_state();
    let mut trial_state = new_state();
    let mut jac_cols = vec![0.0_f64; n_params * n_data];
    let mut cand_comps = comps.clone();
    let mut h_flat = vec![0.0_f64; n_params * n_params];
    let mut damped_flat = vec![0.0_f64; n_params * n_params];
    let mut grad = vec![0.0_f64; n_params];
    let mut rhs_buf = vec![0.0_f64; n_params];
    let mut delta_buf = vec![0.0_f64; n_params];
    let mut residuals = vec![0.0_f64; n_data];
    let mut trial_res = vec![0.0_f64; n_data];
    let mut models: Vec<Vec<f64>> = transitions
        .iter()
        .map(|t| vec![0.0_f64; t.vel_kms.len()])
        .collect();
    let mut trial_models: Vec<Vec<f64>> = transitions
        .iter()
        .map(|t| vec![0.0_f64; t.vel_kms.len()])
        .collect();

    let eval_residuals_and_chi2_into = |c_state: &[CompState],
                                        states: &mut [TauState],
                                        res_out: &mut [f64],
                                        models_out: &mut [Vec<f64>]|
     -> f64 {
        let mut chi2 = 0.0_f64;
        let mut r_idx = 0usize;
        for (((tr, masked_px), m), st) in transitions
            .iter()
            .zip(masked_pixels_per_tr.iter())
            .zip(models_out.iter_mut())
            .zip(states)
        {
            st.evaluate(tr, c_state);
            with_scratch(max_pix, |s| tr.observe(&st.flux, 0..st.flux.len(), 1.0, &mut s.pix, m));
            for &(i, inv_err) in masked_px {
                let ri = (tr.flux[i] - m[i]) * inv_err;
                chi2 += ri * ri;
                res_out[r_idx] = ri;
                r_idx += 1;
            }
        }
        chi2
    };

    // One column of J per free parameter: col[data_idx] = (d M_i / d theta_p) / sigma_i
    // - LogN uses exact analytic derivative: dF/d(log10 N_k) = -ln(10) * tau_k * exp(-tau_tot)
    // - V/B replace only the changed component(s) in tau_total, where they absorb
    let jacobian_column = |c_state: &[CompState], states: &[TauState], slot: ParamSlot, col: &mut [f64], s: &mut Scratch| {
        col.fill(0.0);
        let mut d_offset = 0usize;
        for ((tr, masked_px), st) in transitions.iter().zip(masked_pixels_per_tr.iter()).zip(states) {
            let col_tr = &mut col[d_offset..d_offset + masked_px.len()];
            d_offset += masked_px.len();
            let (win, scale) = match slot {
                ParamSlot::LogN(idx) => {
                    // Exact analytic derivative: d(exp(-tau_tot))/d(log10 N_k) = -ln(10) * tau_k * exp(-tau_tot)
                    let win = st.win[idx].clone();
                    let terms = st.comp[idx][win.clone()].iter().zip(&st.total[win.clone()]).zip(&st.flux[win.clone()]);
                    for (d, ((&tau_k, &total), &flux)) in s.fine.iter_mut().zip(terms) {
                        *d = if total < 500.0 { -std::f64::consts::LN_10 * tau_k * flux } else { 0.0 };
                    }
                    (win, 1.0)
                }
                ParamSlot::V(idx) | ParamSlot::B(idx) => {
                    let (mut c_p, mut c_m) = (c_state.to_vec(), c_state.to_vec());
                    let step = match slot {
                        ParamSlot::V(_) => {
                            let h_step = 0.05;
                            c_p[idx].v = (c_state[idx].v + h_step).min(v_hi);
                            c_m[idx].v = (c_state[idx].v - h_step).max(v_lo);
                            apply_ties(&mut c_p, &guesses);
                            apply_ties(&mut c_m, &guesses);
                            c_p[idx].v - c_m[idx].v
                        }
                        ParamSlot::B(_) => {
                            let h_step = (0.005 * c_state[idx].b).clamp(0.02, 0.25);
                            c_p[idx].b = (c_state[idx].b + h_step).min(B_KMS_MAX);
                            c_m[idx].b = (c_state[idx].b - h_step).max(b_lo);
                            apply_ties(&mut c_p, &guesses);
                            apply_ties(&mut c_m, &guesses);
                            c_p[idx].b - c_m[idx].b
                        }
                        ParamSlot::LogN(_) => unreachable!(),
                    };
                    if step.abs() < 1e-12 {
                        continue;
                    }

                    let differs = |a: &CompState, b: &CompState| a.v != b.v || a.b != b.b;
                    let changed: Vec<(usize, [ComponentLine; 2])> = (0..n_comp)
                        .filter(|&ci| differs(&c_p[ci], &c_state[ci]) || differs(&c_m[ci], &c_state[ci]))
                        .map(|ci| (ci, [tr.line(c_p[ci]), tr.line(c_m[ci])]))
                        .collect();
                    // The two models differ only where a changed component absorbs.
                    let lines = || changed.iter().flat_map(|(_, pair)| pair);
                    let lo = lines().map(|l| l.win.start).min().unwrap_or(0);
                    let hi = lines().map(|l| l.win.end).max().unwrap_or(0).max(lo);

                    let tau_plus = &mut s.tau_plus[..hi - lo];
                    let tau_minus = &mut s.tau_minus[..hi - lo];
                    tau_plus.copy_from_slice(&st.total[lo..hi]);
                    for &(ci, _) in &changed {
                        let (from, to) = (st.win[ci].start.max(lo), st.win[ci].end.min(hi));
                        if from < to {
                            for (t, &own) in tau_plus[from - lo..to - lo].iter_mut().zip(&st.comp[ci][from..to]) {
                                *t = (*t - own).max(0.0);
                            }
                        }
                    }
                    tau_minus.copy_from_slice(tau_plus);
                    for (_, pair) in &changed {
                        for (line, tau) in pair.iter().zip([&mut *tau_plus, &mut *tau_minus]) {
                            let prof = line.profile(&tr.offset_model, &mut s.u, &mut s.h);
                            for (t, &h) in tau[line.win.start - lo..line.win.end - lo].iter_mut().zip(prof) {
                                *t += line.tau_0 * h;
                            }
                        }
                    }

                    let (fine, minus) = (&mut s.fine[..hi - lo], &mut s.h[..hi - lo]);
                    transmission_into(tau_plus, fine);
                    transmission_into(tau_minus, minus);
                    for (d, &m) in fine.iter_mut().zip(minus.iter()) {
                        *d -= m;
                    }
                    (lo..hi, 1.0 / step)
                }
            };
            let m_diff = &mut s.m_diff[..tr.vel_kms.len()];
            tr.observe(&s.fine, win, 0.0, &mut s.pix, m_diff);
            for (d, &(i, inv_err)) in col_tr.iter_mut().zip(masked_px) {
                *d = m_diff[i] * scale * inv_err;
            }
        }
    };
    let model_points: usize = transitions.iter().map(|t| t.vel_model.len()).sum();
    // The same derivatives with one row per data point, the order the normal matrix is summed in.
    let compute_jacobian_into = |c_state: &[CompState], states: &[TauState], cols: &mut [f64], jac: &mut [f64]| {
        if shares(model_points * n_params) {
            slots.par_iter().zip(cols.par_chunks_mut(n_data)).for_each(|(&slot, col)| {
                with_scratch(max_pix, |s| jacobian_column(c_state, states, slot, col, s));
            });
        } else {
            with_scratch(max_pix, |s| {
                for (&slot, col) in slots.iter().zip(cols.chunks_mut(n_data)) {
                    jacobian_column(c_state, states, slot, col, s);
                }
            });
        }
        for (p, col) in cols.chunks(n_data).enumerate() {
            for (row, &d) in jac.chunks_exact_mut(n_params).zip(col) {
                row[p] = d;
            }
        }
    };

    let mut chi2 = eval_residuals_and_chi2_into(
        &comps,
        &mut state,
        &mut residuals,
        &mut models,
    );

    let max_iter = req.max_iterations.unwrap_or(80).clamp(1, 200);
    let mut lambda = 1e-2_f64;
    let mut converged = n_params == 0;
    let mut iterations = 0usize;
    let mut h_valid = false;

    if n_params > 0 {
        for iter in 0..max_iter {
            iterations = iter + 1;
            // A rejected iteration leaves the components, so also the Jacobian, as they were.
            if !h_valid {
                compute_jacobian_into(&comps, &state, &mut jac_cols, &mut jac_flat);
                normal_equations_into(&jac_flat, &residuals, &mut h_flat, &mut grad);
                h_valid = true;
            }

            let mut accepted = false;
            for _sub in 0..12 {
                damped_flat.copy_from_slice(&h_flat);
                for p in 0..n_params {
                    let diag_scale = h_flat[p * n_params + p].abs().max(1e-4);
                    damped_flat[p * n_params + p] += lambda * diag_scale;
                }
                rhs_buf.copy_from_slice(&grad);
                if !solve_linear_system_flat(n_params, &mut damped_flat, &mut rhs_buf, &mut delta_buf)
                {
                    lambda = (lambda * 10.0).min(1e10);
                    continue;
                }

                // Clamp per-step trust region to prevent wild jumps on flat regions
                cand_comps.copy_from_slice(&comps);
                let mut max_rel_step = 0.0_f64;
                for (p, &slot) in slots.iter().enumerate() {
                    let d = delta_buf[p];
                    if !d.is_finite() {
                        continue;
                    }
                    match slot {
                        ParamSlot::V(idx) => {
                            let step = d.clamp(-40.0, 40.0);
                            cand_comps[idx].v = (cand_comps[idx].v + step).clamp(v_lo, v_hi);
                            max_rel_step = max_rel_step.max(step.abs() / 10.0);
                        }
                        ParamSlot::LogN(idx) => {
                            let step = d.clamp(-1.0, 1.0);
                            cand_comps[idx].log_n =
                                (cand_comps[idx].log_n + step).clamp(LOG_N_MIN, LOG_N_MAX);
                            max_rel_step = max_rel_step.max(step.abs());
                        }
                        ParamSlot::B(idx) => {
                            let step = d.clamp(-25.0, 25.0);
                            cand_comps[idx].b = (cand_comps[idx].b + step).clamp(b_lo, B_KMS_MAX);
                            max_rel_step = max_rel_step.max(step.abs() / 10.0);
                        }
                    }
                }
                apply_ties(&mut cand_comps, &guesses);

                let cand_chi2 = eval_residuals_and_chi2_into(
                    &cand_comps,
                    &mut trial_state,
                    &mut trial_res,
                    &mut trial_models,
                );
                if cand_chi2.is_finite() && cand_chi2 < chi2 {
                    let d_chi2 = chi2 - cand_chi2;
                    comps.copy_from_slice(&cand_comps);
                    std::mem::swap(&mut residuals, &mut trial_res);
                    std::mem::swap(&mut models, &mut trial_models);
                    std::mem::swap(&mut state, &mut trial_state);
                    chi2 = cand_chi2;
                    lambda = (lambda / 3.0).max(1e-9);
                    accepted = true;
                    h_valid = false;
                    if d_chi2 < 1e-7 * chi2.max(1.0) && max_rel_step < 1e-4 {
                        converged = true;
                    }
                    break;
                } else {
                    lambda = (lambda * 5.0).min(1e10);
                }
            }

            if converged || (!accepted && lambda >= 1e9) {
                break;
            }
        }
    }

    // Final Jacobian & true covariance matrix Cov = (J^T W J)^-1 * max(1, chi2_red)
    if !chi2.is_finite() {
        return Err(
            "Voigt fit chi2 overflowed to a non-finite value; check flux and flux_err scaling"
                .into(),
        );
    }
    let dof = n_data.saturating_sub(n_params).max(1);
    let chi2_red = chi2 / (dof as f64);
    let aic = chi2 + 2.0 * (n_params as f64);
    let bic = chi2 + (n_params as f64) * ((n_data.max(1) as f64).ln());

    let cov_scale = chi2_red.max(1.0);
    let mut rank_deficient_params = 0usize;
    let covariance: Vec<Vec<f64>> = if n_params > 0 {
        if !h_valid {
            compute_jacobian_into(&comps, &state, &mut jac_cols, &mut jac_flat);
            normal_equations_into(&jac_flat, &residuals, &mut h_flat, &mut grad);
        }
        let (mut inv, n_def) = invert_fisher_psd(n_params, &h_flat);
        rank_deficient_params = n_def;
        for row in &mut inv {
            for val in row.iter_mut() {
                let scaled = *val * cov_scale;
                if !scaled.is_finite() {
                    return Err(
                        "Voigt fit covariance overflowed to a non-finite value; check flux and flux_err scaling"
                            .into(),
                    );
                }
                *val = scaled;
            }
        }
        inv
    } else {
        Vec::new()
    };

    // Extract 1-sigma parameter errors from Cov diagonal
    let mut v_errs = vec![0.0_f64; n_comp];
    let mut logn_errs = vec![0.0_f64; n_comp];
    let mut b_errs = vec![0.0_f64; n_comp];
    for (p, &slot) in slots.iter().enumerate() {
        let sigma = covariance
            .get(p)
            .and_then(|row| row.get(p))
            .copied()
            .filter(|x| x.is_finite() && *x > 0.0)
            .map(f64::sqrt)
            .unwrap_or(0.0);
        match slot {
            ParamSlot::V(idx) => v_errs[idx] = sigma,
            ParamSlot::LogN(idx) => logn_errs[idx] = sigma,
            ParamSlot::B(idx) => b_errs[idx] = sigma,
        }
    }
    for (i, g) in guesses.iter().enumerate() {
        if let Some(t) = g.tie_v_to {
            v_errs[i] = v_errs[t];
        }
        if let Some(t) = g.tie_b_to {
            b_errs[i] = b_errs[t];
        }
    }

    // Total column density & full covariance error propagation:
    //   N_tot = sum_i 10^{logN_i}
    //   Var(N_tot) = sum_{p,q in LogN} (ln 10)^2 * N_{i(p)} * N_{i(q)} * Cov_{pq}
    //   sigma(log10 N_tot) = sqrt(max(0, Var(N_tot))) / (N_tot * ln 10)
    let ln10 = std::f64::consts::LN_10;
    let n_vals: Vec<f64> = comps.iter().map(|c| 10.0_f64.powf(c.log_n)).collect();
    let n_tot: f64 = n_vals.iter().sum();
    let logn_slots: Vec<(usize, usize)> = slots
        .iter()
        .enumerate()
        .filter_map(|(p, &slot)| match slot {
            ParamSlot::LogN(idx) => Some((p, idx)),
            _ => None,
        })
        .collect();
    let mut var_n_tot = 0.0_f64;
    for &(p, idx_p) in &logn_slots {
        let dp = n_vals[idx_p] * ln10;
        for &(q, idx_q) in &logn_slots {
            let cov_pq = covariance
                .get(p)
                .and_then(|row| row.get(q))
                .copied()
                .filter(|x| x.is_finite())
                .unwrap_or(0.0);
            let dq = n_vals[idx_q] * ln10;
            var_n_tot += dp * dq * cov_pq;
        }
    }
    let var_n_tot = var_n_tot.max(0.0);
    let log10_n_total = if n_tot > 0.0 { n_tot.log10() } else { 0.0 };
    let log10_n_total_err = if n_tot > 0.0 {
        var_n_tot.sqrt() / (n_tot * ln10)
    } else {
        0.0
    };
    if !log10_n_total_err.is_finite() {
        return Err(
            "Voigt fit total column uncertainty overflowed to a non-finite value; check flux and flux_err scaling"
                .into(),
        );
    }

    // Build fitted components list
    let fitted_components: Vec<FittedVoigtComponent> = (0..n_comp)
        .map(|i| FittedVoigtComponent {
            index: i + 1,
            v_center_kms: comps[i].v,
            v_err_kms: v_errs[i],
            log10_n_cm2: comps[i].log_n,
            log_n_err_dex: logn_errs[i],
            b_kms: comps[i].b,
            b_err_kms: b_errs[i],
            fixed_v: guesses[i].fixed || guesses[i].fix_v,
            fixed_log_n: guesses[i].fixed || guesses[i].fix_log_n,
            fixed_b: guesses[i].fixed || guesses[i].fix_b,
            tie_v_to: guesses[i].tie_v_to,
            tie_b_to: guesses[i].tie_b_to,
        })
        .collect();

    // Build per-transition output including individual component profiles
    let mut transition_outputs = Vec::with_capacity(transitions.len());
    for (ti, tr) in transitions.iter().enumerate() {
        let mut vel_out = tr.vel_kms.clone();
        let mut flux_obs_out = tr.flux.clone();
        let mut flux_err_out = tr.flux_err.clone();
        let mut model_flux = models[ti].clone();
        let mut residuals_sigma: Vec<f64> = (0..tr.vel_kms.len())
            .map(|i| (tr.flux[i] - model_flux[i]) / tr.flux_err[i])
            .collect();
        let mut component_fluxes: Vec<Vec<f64>> = (state[ti].comp.iter().zip(&state[ti].win))
            .map(|(tau, win)| {
                let mut cf = vec![0.0_f64; tr.vel_kms.len()];
                with_scratch(max_pix, |s| {
                    transmission_into(&tau[win.clone()], &mut s.fine);
                    tr.observe(&s.fine, win.clone(), 1.0, &mut s.pix, &mut cf);
                });
                cf
            })
            .collect();
        if tr.reversed {
            vel_out.reverse();
            flux_obs_out.reverse();
            flux_err_out.reverse();
            model_flux.reverse();
            residuals_sigma.reverse();
            for cf in &mut component_fluxes {
                cf.reverse();
            }
        }
        transition_outputs.push(TransitionFitOutput {
            line_id: tr.line_id.clone(),
            label: tr.label.clone(),
            lambda_rest_a: tr.lambda_rest_a,
            f_osc: tr.f_osc,
            gamma_s: tr.gamma_s,
            vel_kms: vel_out,
            flux_obs: flux_obs_out,
            flux_err: flux_err_out,
            model_flux,
            residuals_sigma,
            component_fluxes,
        });
    }

    let obj_name = req
        .object_name
        .as_deref()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or("Sightline");

    let mut warnings: Vec<String> = transitions
        .iter()
        .filter_map(|t| t.lsf_warning.clone())
        .collect();
    if rank_deficient_params > 0 {
        warnings.push(format!(
            "Fisher matrix was rank-deficient in {rank_deficient_params} parameter direction(s) \
             (e.g. saturated core, out-of-window, or coincident components); unconstrained \
             directions were truncated in the covariance pseudoinverse."
        ));
    }

    for (i, c) in fitted_components.iter().enumerate() {
        if !c.fixed_b && c.tie_b_to.is_none() && (c.b_kms <= b_lo + 1e-3 || c.b_err_kms > 0.5 * c.b_kms) {
            warnings.push(format!(
                "Component {} (v = {:.1} km/s): these data do not constrain b ({:.2} +/- {:.2} km/s). \
                 The line is unresolved, so log N can be wrong by more than its quoted error if it is saturated.",
                i + 1,
                c.v_center_kms,
                c.b_kms,
                c.b_err_kms
            ));
        }
    }

    let mut result = VoigtLmResult {
        converged,
        iterations,
        n_data,
        n_free_params: n_params,
        dof,
        chi2,
        chi2_red,
        aic,
        bic,
        log10_n_total,
        log10_n_total_err,
        resolving_power: req.resolving_power,
        lsf: req.lsf,
        components: fitted_components,
        transitions: transition_outputs,
        covariance,
        apj_latex: String::new(),
        csv: String::new(),
        warnings,
    };
    result.apj_latex = format_voigt_apj_latex(&result, obj_name);
    result.csv = format_voigt_csv(&result);
    let b_min = comps.iter().map(|c| c.b).fold(f64::INFINITY, f64::min);
    let coarse = transitions.iter().any(|t| t.sub_for(b_min) > t.sub);
    Ok((result, coarse))
}

// ============================================================================
// 3. Savage & Sembach (1991) Apparent Optical Depth N_a(v) Diagnostic
// ============================================================================

/// Single transition input for [`compute_aod_profile`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AodTransitionInput {
    #[serde(default)]
    pub line_id: Option<String>,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub lambda_rest_a: Option<f64>,
    #[serde(default)]
    pub f_osc: Option<f64>,
    pub vel_kms: Vec<f64>,
    pub flux: Vec<f64>,
    pub flux_err: Vec<f64>,
}

/// Request payload for [`compute_aod_profile`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AodRequest {
    pub strong: AodTransitionInput,
    #[serde(default)]
    pub weak: Option<AodTransitionInput>,
    #[serde(default)]
    pub v_min_kms: Option<f64>,
    #[serde(default)]
    pub v_max_kms: Option<f64>,
}

/// Savage & Sembach (1991) AOD profile for one transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AodLineProfile {
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub vel_kms: Vec<f64>,
    pub tau_a: Vec<f64>,
    pub na_v: Vec<f64>,
    pub na_v_err: Vec<f64>,
    pub n_a_total: f64,
    pub n_a_err: f64,
    pub log10_n_a: f64,
    pub log10_n_a_err: f64,
    pub min_flux: f64,
    pub saturated_pixels: usize,
}

/// Full Savage & Sembach (1991) AOD & Doublet Hidden-Saturation Result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AodResult {
    pub v_min_kms: f64,
    pub v_max_kms: f64,
    pub strong: AodLineProfile,
    pub weak: Option<AodLineProfile>,
    /// Difference $N_{a,\rm weak}(v) - N_{a,\rm strong}(v)$ evaluated on strong's velocity grid.
    pub delta_na_v: Option<Vec<f64>>,
    /// $\log_{10} N_{a,\rm weak} - \log_{10} N_{a,\rm strong}$ [dex] (positive implies hidden saturation).
    pub saturation_excess_dex: Option<f64>,
    /// Signal-to-noise significance of $(N_{a,\rm weak} - N_{a,\rm strong}) / \sigma$.
    pub saturation_sigma: Option<f64>,
    /// `true` if doublet comparison indicates hidden unresolved saturation (or strong line hits saturation floor).
    pub hidden_saturation: bool,
    pub diagnostic_label: String,
}

fn compute_single_aod(
    inp: &AodTransitionInput,
    v_min: f64,
    v_max: f64,
) -> Result<AodLineProfile, String> {
    let n = inp.vel_kms.len().min(inp.flux.len());
    if n < 3 {
        return Err("AOD profile requires at least 3 velocity/flux pixels".into());
    }
        if inp.vel_kms[..n].iter().any(|v| !v.is_finite()) {
            return Err("AOD profile vel_kms contains non-finite values".into());
        }
        let cat = inp.line_id.as_deref().and_then(lookup_line);
    let lambda_rest_a = inp
        .lambda_rest_a
        .filter(|x| x.is_finite() && *x > 0.0)
        .or_else(|| cat.map(|c| c.lambda_rest_a))
        .unwrap_or(1031.9261);
    let f_osc = inp
        .f_osc
        .filter(|x| x.is_finite() && *x > 0.0)
        .or_else(|| cat.map(|c| c.f_osc))
        .filter(|x| *x > 0.0)
        .unwrap_or(0.1325);
    let line_id = inp
        .line_id
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cat.map(|c| c.id.to_string()))
        .unwrap_or_else(|| format!("LINE_{lambda_rest_a:.2}"));
    let label = inp
        .label
        .clone()
        .filter(|s| !s.trim().is_empty())
        .or_else(|| cat.map(|c| c.label.to_string()))
        .unwrap_or_else(|| line_id.clone());

    let prefactor = AOD_CONST / (f_osc * lambda_rest_a);
    let mut tau_a = Vec::with_capacity(n);
    let mut na_v = Vec::with_capacity(n);
    let mut na_v_err = Vec::with_capacity(n);
    let mut min_flux = f64::INFINITY;
    let mut saturated_pixels = 0usize;

    let mut n_a_total = 0.0_f64;
    let mut var_n_a = 0.0_f64;
    for i in 0..n {
        let f_raw = if inp.flux[i].is_finite() {
            inp.flux[i]
        } else {
            1.0
        };
        let err_raw = inp
            .flux_err
            .get(i)
            .copied()
            .filter(|e| e.is_finite() && *e > 0.0)
            .unwrap_or(0.03);
        let is_masked = err_raw >= MASKED_FLUX_ERR * 0.5;
        let f_eff = f_raw.max(AOD_FLUX_FLOOR);
        let t = -f_eff.ln();
        let na_i = prefactor * t;
        let na_err_i = prefactor * (err_raw / f_eff);
        tau_a.push(t);
        na_v.push(na_i);
        na_v_err.push(na_err_i);

        let v = inp.vel_kms[i];
        if !is_masked && v >= v_min && v <= v_max {
            min_flux = min_flux.min(f_raw);
            if f_raw < 0.05 {
                saturated_pixels += 1;
            }
            let dv = if i == 0 {
                (inp.vel_kms[1] - inp.vel_kms[0]).abs()
            } else if i == n - 1 {
                (inp.vel_kms[n - 1] - inp.vel_kms[n - 2]).abs()
            } else {
                0.5 * (inp.vel_kms[i + 1] - inp.vel_kms[i - 1]).abs()
            };
            n_a_total += na_i * dv;
            let sig = na_err_i * dv;
            var_n_a += sig * sig;
        }
    }

    let n_a_err = var_n_a.sqrt();
    let ln10 = std::f64::consts::LN_10;
    let (log10_n_a, log10_n_a_err) = if n_a_total > 0.0 {
        (n_a_total.log10(), (n_a_err / (n_a_total * ln10)).min(2.0))
    } else {
        (0.0, 0.0)
    };

    Ok(AodLineProfile {
        line_id,
        label,
        lambda_rest_a,
        f_osc,
        vel_kms: inp.vel_kms[..n].to_vec(),
        tau_a,
        na_v,
        na_v_err,
        n_a_total: n_a_total.max(0.0),
        n_a_err,
        log10_n_a,
        log10_n_a_err,
        min_flux: if min_flux.is_finite() { min_flux } else { 1.0 },
        saturated_pixels,
    })
}

fn lerp_series(xs: &[f64], ys: &[f64], xq: f64) -> f64 {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return ys[0];
    }
    let descending = xs[0] > xs[n - 1];
    if descending {
        if xq >= xs[0] {
            return ys[0];
        }
        if xq <= xs[n - 1] {
            return ys[n - 1];
        }
        let mut lo = 0usize;
        let mut hi = n - 2;
        while lo < hi {
            let mid = (lo + hi) / 2;
            if xs[mid + 1] > xq {
                lo = mid + 1;
            } else {
                hi = mid;
            }
        }
        let span = xs[lo + 1] - xs[lo];
        let t = if span.abs() > 1e-12 {
            (xq - xs[lo]) / span
        } else {
            0.0
        };
        return ys[lo] + t * (ys[lo + 1] - ys[lo]);
    }
    if xq <= xs[0] {
        return ys[0];
    }
    if xq >= xs[n - 1] {
        return ys[n - 1];
    }
    let mut lo = 0usize;
    let mut hi = n - 2;
    while lo < hi {
        let mid = (lo + hi) / 2;
        if xs[mid + 1] < xq {
            lo = mid + 1;
        } else {
            hi = mid;
        }
    }
    let span = xs[lo + 1] - xs[lo];
    let t = if span.abs() > 1e-12 {
        (xq - xs[lo]) / span
    } else {
        0.0
    };
    ys[lo] + t * (ys[lo + 1] - ys[lo])
}

/// Compute Savage & Sembach (1991) Apparent Optical Depth $N_a(v)$ profile(s) and check
/// doublet saturation consistency.
pub fn compute_aod_profile(req: &AodRequest) -> Result<AodResult, String> {
    let n_s = req.strong.vel_kms.len();
    if n_s < 3 {
        return Err("Strong transition requires at least 3 velocity pixels".into());
    }
    let v_lo_default = req.strong.vel_kms.iter().copied().fold(f64::INFINITY, f64::min);
    let v_hi_default = req
        .strong
        .vel_kms
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    let v_min = req.v_min_kms.unwrap_or(v_lo_default);
    let v_max = req.v_max_kms.unwrap_or(v_hi_default);
    let (v_min, v_max) = if v_min <= v_max {
        (v_min, v_max)
    } else {
        (v_max, v_min)
    };

    let strong = compute_single_aod(&req.strong, v_min, v_max)?;
    let weak = match &req.weak {
        Some(w) if w.vel_kms.len() >= 3 && w.flux.len() >= 3 => {
            Some(compute_single_aod(w, v_min, v_max)?)
        }
        _ => None,
    };

    let (delta_na_v, saturation_excess_dex, saturation_sigma, hidden_saturation, diagnostic_label) =
        if let Some(ref w) = weak {
            let delta: Vec<f64> = strong
                .vel_kms
                .iter()
                .enumerate()
                .map(|(i, &v)| lerp_series(&w.vel_kms, &w.na_v, v) - strong.na_v[i])
                .collect();
            let excess = if w.log10_n_a > 0.0 && strong.log10_n_a > 0.0 {
                w.log10_n_a - strong.log10_n_a
            } else {
                0.0
            };
            let sigma_comb = (w.n_a_err * w.n_a_err + strong.n_a_err * strong.n_a_err).sqrt();
            let sig = if sigma_comb > 0.0 {
                (w.n_a_total - strong.n_a_total) / sigma_comb
            } else {
                0.0
            };
            let is_sat = (excess > 0.08 && sig > 2.0)
                || excess > 0.14
                || (strong.min_flux < 0.05 && excess > 0.05);
            let label = if is_sat {
                format!("Hidden Saturation (+{excess:.2} dex)")
            } else if strong.saturated_pixels > 0 {
                "Core Saturated (Lower Limit)".to_string()
            } else {
                "Optically Thin (Consistent)".to_string()
            };
            (Some(delta), Some(excess), Some(sig), is_sat, label)
        } else {
            let is_sat = strong.min_flux < 0.05 || strong.saturated_pixels >= 2;
            let label = if is_sat {
                "Core Saturated (Lower Limit)".to_string()
            } else {
                "Optically Thin".to_string()
            };
            (None, None, None, is_sat, label)
        };

    Ok(AodResult {
        v_min_kms: v_min,
        v_max_kms: v_max,
        strong,
        weak,
        delta_na_v,
        saturation_excess_dex,
        saturation_sigma,
        hidden_saturation,
        diagnostic_label,
    })
}

// ============================================================================
// 4. Real Observed 1D Spectrum Importer & Monotone Cubic Continuum Spline
// ============================================================================

/// Anchor node for interactive continuum spline normalization.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ContinuumNode {
    pub x: f64,
    pub y: f64,
}

/// Output of [`normalize_continuum_nodes`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinuumNormResult {
    pub continuum: Vec<f64>,
    pub flux_norm: Vec<f64>,
    pub err_norm: Vec<f64>,
}

/// Fritsch-Carlson monotone piecewise cubic Hermite (PCHIP) continuum spline normalization.
/// Never rings or overshoots between user continuum anchor nodes.
pub fn normalize_continuum_nodes(
    x: &[f64],
    flux: &[f64],
    err: &[f64],
    nodes: &[ContinuumNode],
) -> ContinuumNormResult {
    let n = x.len().min(flux.len());
    let mut clean_nodes: Vec<ContinuumNode> = nodes
        .iter()
        .copied()
        .filter(|nd| nd.x.is_finite() && nd.y.is_finite() && nd.y > 0.0)
        .collect();
    clean_nodes.sort_by(|a, b| a.x.partial_cmp(&b.x).unwrap_or(std::cmp::Ordering::Equal));
    // Deduplicate nearly identical x nodes
    let mut dedup: Vec<ContinuumNode> = Vec::with_capacity(clean_nodes.len());
    for nd in clean_nodes {
        if let Some(last) = dedup.last_mut() {
            if (nd.x - last.x).abs() < 1e-9 {
                last.y = 0.5 * (last.y + nd.y);
                continue;
            }
        }
        dedup.push(nd);
    }

    const CONTINUUM_FLOOR: f64 = 1e-30;
    let continuum: Vec<f64> = if dedup.is_empty() {
        vec![1.0; n]
    } else if dedup.len() == 1 {
        vec![dedup[0].y.max(CONTINUUM_FLOOR); n]
    } else if dedup.len() == 2 {
        let dx = dedup[1].x - dedup[0].x;
        let slope = (dedup[1].y - dedup[0].y) / dx;
        (0..n)
            .map(|i| {
                let xq = x[i].clamp(dedup[0].x, dedup[1].x);
                (dedup[0].y + slope * (xq - dedup[0].x)).max(CONTINUUM_FLOOR)
            })
            .collect()
    } else {
        // Fritsch-Carlson PCHIP slopes
        let m = dedup.len();
        let mut h = vec![0.0_f64; m - 1];
        let mut delta = vec![0.0_f64; m - 1];
        for k in 0..(m - 1) {
            h[k] = dedup[k + 1].x - dedup[k].x;
            delta[k] = (dedup[k + 1].y - dedup[k].y) / h[k];
        }
        let mut d = vec![0.0_f64; m];
        for k in 1..(m - 1) {
            if delta[k - 1] * delta[k] > 0.0 {
                let w1 = 2.0 * h[k] + h[k - 1];
                let w2 = h[k] + 2.0 * h[k - 1];
                d[k] = (w1 + w2) / (w1 / delta[k - 1] + w2 / delta[k]);
            }
        }
        // Endpoint derivatives (shape-preserving one-sided 3-point formula)
        d[0] = ((2.0 * h[0] + h[1]) * delta[0] - h[0] * delta[1]) / (h[0] + h[1]);
        if d[0].signum() != delta[0].signum() {
            d[0] = 0.0;
        } else if delta[0].signum() != delta[1].signum() && d[0].abs() > 3.0 * delta[0].abs() {
            d[0] = 3.0 * delta[0];
        }
        let last = m - 1;
        d[last] = ((2.0 * h[last - 1] + h[last - 2]) * delta[last - 1]
            - h[last - 1] * delta[last - 2])
            / (h[last - 1] + h[last - 2]);
        if d[last].signum() != delta[last - 1].signum() {
            d[last] = 0.0;
        } else if delta[last - 1].signum() != delta[last - 2].signum()
            && d[last].abs() > 3.0 * delta[last - 1].abs()
        {
            d[last] = 3.0 * delta[last - 1];
        }

        (0..n)
            .map(|i| {
                let xi = x[i];
                if xi <= dedup[0].x {
                    return dedup[0].y.max(CONTINUUM_FLOOR);
                }
                if xi >= dedup[last].x {
                    return dedup[last].y.max(CONTINUUM_FLOOR);
                }
                let mut lo = 0usize;
                let mut hi = last - 1;
                while lo < hi {
                    let mid = (lo + hi) / 2;
                    if dedup[mid + 1].x < xi {
                        lo = mid + 1;
                    } else {
                        hi = mid;
                    }
                }
                let t = (xi - dedup[lo].x) / h[lo];
                let t2 = t * t;
                let t3 = t2 * t;
                let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
                let h10 = t3 - 2.0 * t2 + t;
                let h01 = -2.0 * t3 + 3.0 * t2;
                let h11 = t3 - t2;
                let val = h00 * dedup[lo].y
                    + h10 * h[lo] * d[lo]
                    + h01 * dedup[lo + 1].y
                    + h11 * h[lo] * d[lo + 1];
                val.max(CONTINUUM_FLOOR)
            })
            .collect()
    };

    let mut flux_norm = Vec::with_capacity(n);
    let mut err_norm = Vec::with_capacity(n);
    for i in 0..n {
        let c = continuum[i].max(CONTINUUM_FLOOR);
        flux_norm.push(flux[i] / c);
        let e = err.get(i).copied().unwrap_or(0.03 * c);
        if !e.is_finite() || e >= MASKED_FLUX_ERR * 0.5 {
            err_norm.push(MASKED_FLUX_ERR);
        } else {
            err_norm.push((e / c).max(1e-4));
        }
    }

    ContinuumNormResult {
        continuum,
        flux_norm,
        err_norm,
    }
}

/// Parsed observed (or demo) 1D absorption spectrum ready for the Voigt Lab.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedObservedSpectrum {
    pub format: String,
    pub object_name: String,
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub redshift: f64,
    pub resolving_power: Option<f64>,
    pub x_axis_kind: String,
    pub vel_kms: Vec<f64>,
    pub wave_obs_a: Vec<f64>,
    pub flux_raw: Vec<f64>,
    pub flux_norm: Vec<f64>,
    pub flux_err: Vec<f64>,
    /// Unnormalized per-pixel flux uncertainties matching `flux_raw` (for idempotent re-normalization).
    #[serde(default)]
    pub flux_err_raw: Vec<f64>,
    pub continuum: Vec<f64>,
    pub default_continuum_nodes: Vec<ContinuumNode>,
    pub doublet_partner: Option<ParsedDoubletPartner>,
    pub initial_components: Vec<VoigtComponentGuess>,
}

/// Optional weaker doublet member attached to a parsed spectrum or demo dataset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedDoubletPartner {
    pub line_id: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub vel_kms: Vec<f64>,
    pub flux_norm: Vec<f64>,
    pub flux_err: Vec<f64>,
}

/// Parse an ASCII / CSV / TSV / VPFIT / linetools 1D spectrum string.
pub fn parse_ascii_spectrum(
    text: &str,
    filename: Option<&str>,
    lambda_rest_override: Option<f64>,
    redshift_override: Option<f64>,
    continuum_nodes: Option<&[ContinuumNode]>,
) -> Result<ParsedObservedSpectrum, String> {
    let mut header_object: Option<String> = None;
    let mut header_ion: Option<String> = None;
    let mut header_lam: Option<f64> = None;
    let mut header_z: Option<f64> = None;
    let mut header_r: Option<f64> = None;
    let mut col_names: Vec<String> = Vec::new();
    let mut rows: Vec<Vec<f64>> = Vec::new();

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty() {
            continue;
        }
        if line.starts_with('#') || line.starts_with('!') || line.starts_with("//") {
            let body = line.trim_start_matches(['#', '!', '/', ' ']);
            if let Some(rest) = body.strip_prefix("OBJECT:") {
                header_object = Some(rest.trim().to_string());
            } else if let Some(rest) = body.strip_prefix("ION:") {
                header_ion = Some(rest.trim().to_string());
            } else if let Some(rest) = body.strip_prefix("LAMREST_A:") {
                header_lam = rest.trim().parse::<f64>().ok();
            } else if let Some(rest) = body.strip_prefix("REDSHIFT:") {
                header_z = rest.trim().parse::<f64>().ok();
            } else if let Some(rest) = body.strip_prefix("RESOLV:") {
                header_r = rest.trim().parse::<f64>().ok();
            }
            continue;
        }

        let tokens: Vec<&str> = if line.contains(',') {
            line.split(',').map(str::trim).filter(|s| !s.is_empty()).collect()
        } else {
            line.split_whitespace().collect()
        };
        if tokens.len() < 2 {
            continue;
        }
        let parsed: Vec<Option<f64>> = tokens.iter().map(|t| t.parse::<f64>().ok()).collect();
        if parsed.iter().all(Option::is_some) {
            rows.push(parsed.into_iter().map(Option::unwrap).collect());
        } else if rows.is_empty() && col_names.is_empty() {
            col_names = tokens.iter().map(|s| s.to_ascii_lowercase()).collect();
        }
    }

    if rows.len() < 5 {
        return Err("ASCII/CSV spectrum must contain at least 5 numeric rows".into());
    }

    // Identify columns by header name or position
    let ncols = rows[0].len();
    let find_col = |needles: &[&str]| -> Option<usize> {
        col_names
            .iter()
            .position(|c| needles.iter().any(|n| c.contains(n)))
    };

    let vel_col = find_col(&["v_kms", "vel", "velocity"]);
    let wave_col = find_col(&["lambda_obs", "wave_obs", "wave", "wavelength", "lambda"]);
    let flux_col = find_col(&["flux", "fnorm", "norm_flux", "spec", "intensity"])
        .unwrap_or(if ncols >= 4 && vel_col == Some(0) && wave_col.is_some() { 3 } else { 1 });
    let err_col = find_col(&["err", "error", "sigma", "unc"]).or_else(|| {
        if flux_col + 1 < ncols {
            Some(flux_col + 1)
        } else {
            None
        }
    });
    let cont_col = find_col(&["cont", "continuum"]);

    let x_col = vel_col.or(wave_col).unwrap_or(0);
    let x_vals: Vec<f64> = rows.iter().filter_map(|r| r.get(x_col).copied()).collect();
    let flux_raw: Vec<f64> = rows.iter().filter_map(|r| r.get(flux_col).copied()).collect();
    let n = x_vals.len().min(flux_raw.len());
    if n < 5 {
        return Err("Could not extract valid x/flux columns from spectrum".into());
    }

    let x_is_vel = if vel_col.is_some() && x_col == vel_col.unwrap() {
        true
    } else if wave_col.is_some() && x_col == wave_col.unwrap() {
        false
    } else {
        // Heuristic: negative values or centered near 0 -> velocity [km/s]
        let x_min = x_vals[..n].iter().copied().fold(f64::INFINITY, f64::min);
        let x_max = x_vals[..n].iter().copied().fold(f64::NEG_INFINITY, f64::max);
        x_min < 0.0 && x_max > 0.0 && x_max < 5000.0
    };

    let z = validate_redshift(redshift_override.or(header_z).unwrap_or(0.0))?;
    let cat_line = header_ion.as_deref().and_then(lookup_line);
    let lambda_rest_a = lambda_rest_override
        .filter(|x| x.is_finite() && *x > 0.0)
        .or(header_lam)
        .or_else(|| cat_line.map(|c| c.lambda_rest_a))
        .unwrap_or_else(|| {
            if !x_is_vel {
                let mid = x_vals[n / 2];
                let rest_mid = mid / (1.0 + z);
                // Pick closest catalog line if within 15 Å, else use midpoint
                identify_lines_at_wavelength(mid, z, 15.0)
                    .first()
                    .map(|m| m.line.lambda_rest_a)
                    .unwrap_or(rest_mid.max(10.0))
            } else {
                1031.9261
            }
        });

    let (vel_kms, wave_obs_a) = if x_is_vel {
        let v = x_vals[..n].to_vec();
        let w: Vec<f64> = v
            .iter()
            .map(|&vi| lambda_rest_a * (1.0 + z) * (1.0 + vi / C_KMS))
            .collect();
        (v, w)
    } else {
        let w = x_vals[..n].to_vec();
        let v: Vec<f64> = w
            .iter()
            .map(|&wi| C_KMS * (wi / (1.0 + z) - lambda_rest_a) / lambda_rest_a)
            .collect();
        (v, w)
    };

    let err_raw: Vec<f64> = if let Some(ec) = err_col {
        rows[..n]
            .iter()
            .map(|r| r.get(ec).copied().filter(|e| e.is_finite() && *e > 0.0).unwrap_or(0.03))
            .collect()
    } else {
        let est = estimate_flux_rms(&flux_raw[..n]);
        vec![est; n]
    };

    let explicit_cont: Option<Vec<f64>> = cont_col.map(|cc| {
        rows[..n]
            .iter()
            .map(|r| r.get(cc).copied().filter(|c| c.is_finite() && *c > 0.0).unwrap_or(1.0))
            .collect()
    });

    finalize_parsed_spectrum(
        "ascii".to_string(),
        header_object
            .or_else(|| filename.map(str::to_string))
            .unwrap_or_else(|| "Observed 1D Spectrum".to_string()),
        cat_line,
        lambda_rest_a,
        z,
        header_r,
        if x_is_vel { "velocity" } else { "wavelength" },
        vel_kms,
        wave_obs_a,
        flux_raw[..n].to_vec(),
        err_raw,
        explicit_cont,
        continuum_nodes,
    )
}

fn estimate_flux_rms(flux: &[f64]) -> f64 {
    estimate_flux_rms_masked(flux, None)
}

fn estimate_flux_rms_masked(flux: &[f64], err: Option<&[f64]>) -> f64 {
    let mut sorted: Vec<f64> = flux
        .iter()
        .enumerate()
        .filter(|&(i, x)| {
            x.is_finite()
                && !err.is_some_and(|e| {
                    e.get(i)
                        .copied()
                        .is_some_and(|v| !v.is_finite() || v >= MASKED_FLUX_ERR * 0.5)
                })
        })
        .map(|(_, &x)| x)
        .collect();
    if sorted.len() < 4 {
        return 0.03;
    }
    sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let upper_start = (sorted.len() * 6) / 10;
    let upper = &sorted[upper_start..];
    let med = upper[upper.len() / 2];
    let mut devs: Vec<f64> = upper.iter().map(|&v| (v - med).abs()).collect();
    devs.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mad = devs[devs.len() / 2];
    let med_abs = med.abs();
    let floor = if med_abs > 0.0 { 0.01 * med_abs } else { 0.01 };
    (1.4826 * mad).max(floor)
}

fn default_continuum_anchors(
    vel_kms: &[f64],
    flux_raw: &[f64],
    err_raw: &[f64],
) -> Vec<ContinuumNode> {
    let n = vel_kms.len().min(flux_raw.len());
    if n < 4 {
        return vec![];
    }
    let n_bins = 5usize.min(n);
    let mut nodes = Vec::with_capacity(n_bins);
    for b in 0..n_bins {
        let i0 = (b * n) / n_bins;
        let i1 = (((b + 1) * n) / n_bins).max(i0 + 1).min(n);
        let mut vals: Vec<f64> = (i0..i1)
            .filter_map(|i| {
                let is_masked = err_raw
                    .get(i)
                    .copied()
                    .is_some_and(|e| !e.is_finite() || e >= MASKED_FLUX_ERR * 0.5);
                let v = flux_raw[i];
                if !is_masked && v.is_finite() && v > 0.0 {
                    Some(v)
                } else {
                    None
                }
            })
            .collect();
        if vals.is_empty() {
            continue;
        }
        vals.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        // 85th percentile tracks the continuum above absorption troughs
        let y = vals[(vals.len() - 1) * 85 / 100];
        let x = 0.5 * (vel_kms[i0] + vel_kms[i1 - 1]);
        nodes.push(ContinuumNode { x, y });
    }
    nodes
}

#[allow(clippy::too_many_arguments)]
fn finalize_parsed_spectrum(
    format: String,
    object_name: String,
    cat_line: Option<&'static AtomicLineEntry>,
    lambda_rest_a: f64,
    redshift: f64,
    resolving_power: Option<f64>,
    x_axis_kind: &str,
    mut vel_kms: Vec<f64>,
    mut wave_obs_a: Vec<f64>,
    mut flux_raw: Vec<f64>,
    mut err_raw: Vec<f64>,
    mut explicit_cont: Option<Vec<f64>>,
    continuum_nodes: Option<&[ContinuumNode]>,
) -> Result<ParsedObservedSpectrum, String> {
    // Ensure ascending velocity order
    let n = vel_kms.len();
    if n >= 2 && vel_kms[0] > vel_kms[n - 1] {
        vel_kms.reverse();
        wave_obs_a.reverse();
        flux_raw.reverse();
        err_raw.reverse();
        if let Some(ref mut c) = explicit_cont {
            c.reverse();
        }
    }

    let default_nodes = default_continuum_anchors(&vel_kms, &flux_raw, &err_raw);

    // Determine continuum normalization
    let (continuum, flux_norm, flux_err) = if let Some(nodes) = continuum_nodes.filter(|nd| !nd.is_empty()) {
        let normed = normalize_continuum_nodes(&vel_kms, &flux_raw, &err_raw, nodes);
        (normed.continuum, normed.flux_norm, normed.err_norm)
    } else if let Some(mut cont) = explicit_cont {
        if cont.len() == n && vel_kms.len() == n {
            let fn_v: Vec<f64> = (0..n).map(|i| flux_raw[i] / cont[i].max(1e-30)).collect();
            let en_v: Vec<f64> = (0..n)
                .map(|i| {
                    if !err_raw[i].is_finite() || err_raw[i] >= MASKED_FLUX_ERR * 0.5 {
                        MASKED_FLUX_ERR
                    } else {
                        (err_raw[i] / cont[i].max(1e-30)).max(1e-4)
                    }
                })
                .collect();
            (cont, fn_v, en_v)
        } else {
            cont.resize(n, 1.0);
            (cont, flux_raw.clone(), err_raw.clone())
        }
    } else {
        // Check if raw flux already looks continuum-normalized (85th percentile in [0.6, 1.4])
        let mut sorted: Vec<f64> = flux_raw
            .iter()
            .enumerate()
            .filter_map(|(i, &v)| {
                let is_masked = err_raw
                    .get(i)
                    .copied()
                    .is_some_and(|e| !e.is_finite() || e >= MASKED_FLUX_ERR * 0.5);
                if !is_masked && v.is_finite() {
                    Some(v)
                } else {
                    None
                }
            })
            .collect();
        sorted.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
        let p85 = sorted.get((sorted.len().saturating_sub(1)) * 85 / 100).copied().unwrap_or(1.0);
        if (0.6..=1.4).contains(&p85) {
            let cont = vec![1.0; n];
            let err_clean: Vec<f64> = err_raw
                .iter()
                .map(|&e| {
                    if !e.is_finite() || e >= MASKED_FLUX_ERR * 0.5 {
                        MASKED_FLUX_ERR
                    } else {
                        e.max(1e-4)
                    }
                })
                .collect();
            (cont, flux_raw.clone(), err_clean)
        } else {
            let normed = normalize_continuum_nodes(&vel_kms, &flux_raw, &err_raw, &default_nodes);
            (normed.continuum, normed.flux_norm, normed.err_norm)
        }
    };

    let matched_cat = cat_line.or_else(|| {
        identify_lines_at_wavelength(lambda_rest_a, 0.0, 2.0)
            .first()
            .map(|m| &LINE_ID_CATALOG[LINE_ID_CATALOG.iter().position(|e| e.id == m.line.id).unwrap()])
    });
    let line_id = matched_cat
        .map(|c| c.id.to_string())
        .unwrap_or_else(|| format!("LINE_{lambda_rest_a:.2}"));
    let label = matched_cat
        .map(|c| c.label.to_string())
        .unwrap_or_else(|| format!("λ {lambda_rest_a:.2} Å"));
    let f_osc = matched_cat.map(|c| c.f_osc).filter(|x| *x > 0.0).unwrap_or(0.1325);
    let gamma_s = matched_cat.map(|c| c.gamma_s).unwrap_or(4.149e8);

    // Auto-seed initial components for convenience
    let dummy_mask: Vec<bool> = (0..n)
        .map(|i| flux_norm[i].is_finite() && flux_err[i] < MASKED_FLUX_ERR * 0.5)
        .collect();
    let dummy_tr = ResolvedTransition {
        line_id: line_id.clone(),
        label: label.clone(),
        lambda_rest_a,
        f_osc,
        gamma_s,
        vel_kms: vel_kms.clone(),
        vel_model: vel_kms.clone(),
        offset_model: offsets(&vel_kms),
        sub: 1,
        dv_kms: 1.0,
        flux: flux_norm.clone(),
        flux_err: flux_err.clone(),
        lsf_plan: LsfPlan::None,
        lsf_warning: None,
        mask: dummy_mask,
        reversed: false,
    };
    let initial_components = auto_seed_components(&dummy_tr, 3);

    Ok(ParsedObservedSpectrum {
        format,
        object_name,
        line_id,
        label,
        lambda_rest_a,
        f_osc,
        gamma_s,
        redshift,
        resolving_power,
        x_axis_kind: x_axis_kind.to_string(),
        vel_kms,
        wave_obs_a,
        flux_raw,
        flux_norm,
        flux_err,
        flux_err_raw: err_raw,
        continuum,
        default_continuum_nodes: default_nodes,
        doublet_partner: None,
        initial_components,
    })
}

/// Large sentinel error assigned to masked pixels (`DQ_WGT <= 0` or flagged `DQ` bits)
/// so they contribute zero inverse-variance weight to continuum/Voigt fits.
pub const MASKED_FLUX_ERR: f64 = 1.0e6;
/// Maximum decompressed size for `.fits.gz` 1D spectrum payloads (64 MiB).
const MAX_GZIP_SPECTRUM_BYTES: u64 = 64 * 1024 * 1024;
/// Maximum number of extension HDUs scanned in a multi-extension FITS spectrum (supports JWST MSA).
const MAX_SPECTRUM_MEF_HDUS: usize = 256;

/// Pure-Rust FITS header card parser helper for 1D spectra (`NAXIS=1`, `NAXIS=2`, and `BINTABLE`).
struct SimpleFitsHduHeader {
    xtension: String,
    extname: String,
    bitpix: i32,
    naxis: usize,
    naxis1: usize,
    naxis2: usize,
    pcount: usize,
    gcount: usize,
    tfields: usize,
    bscale: f64,
    bzero: f64,
    crval1: Option<f64>,
    cdelt1: Option<f64>,
    crpix1: Option<f64>,
    ctype1: String,
    cunit1: String,
    object: String,
    ion: String,
    lamrest: Option<f64>,
    redshift: Option<f64>,
    resolv: Option<f64>,
    sdqflags: Option<u32>,
    instrume: String,
    opt_elem: String,
    cenwave: Option<f64>,
    life_adj: Option<i32>,
    ttype: Vec<String>,
    tform: Vec<String>,
    tunit: Vec<String>,
    tscal: Vec<f64>,
    tzero: Vec<f64>,
    header_bytes: usize,
}

fn parse_card_str_val(raw: &str) -> String {
    let t = raw.trim_start();
    if let Some(after) = t.strip_prefix('\'') {
        let mut out = String::new();
        let mut chars = after.chars().peekable();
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
    match t.find('/') {
        Some(p) => t[..p].trim().to_string(),
        None => t.trim().to_string(),
    }
}

fn parse_card_f64_val(raw: &str) -> Option<f64> {
    let s = parse_card_str_val(raw);
    s.parse::<f64>()
        .ok()
        .or_else(|| s.replace(['D', 'd'], "E").parse::<f64>().ok())
}

fn parse_hdu_header(bytes: &[u8], offset: usize) -> Result<SimpleFitsHduHeader, String> {
    if offset >= bytes.len() {
        return Err("Unexpected EOF before FITS HDU header".into());
    }
    let mut hdr = SimpleFitsHduHeader {
        xtension: String::new(),
        extname: String::new(),
        bitpix: 8,
        naxis: 0,
        naxis1: 0,
        naxis2: 0,
        pcount: 0,
        gcount: 1,
        tfields: 0,
        bscale: 1.0,
        bzero: 0.0,
        crval1: None,
        cdelt1: None,
        crpix1: None,
        ctype1: String::new(),
        cunit1: String::new(),
        object: String::new(),
        ion: String::new(),
        lamrest: None,
        redshift: None,
        resolv: None,
        sdqflags: None,
        instrume: String::new(),
        opt_elem: String::new(),
        cenwave: None,
        life_adj: None,
        ttype: Vec::new(),
        tform: Vec::new(),
        tunit: Vec::new(),
        tscal: Vec::new(),
        tzero: Vec::new(),
        header_bytes: 0,
    };

    let mut pos = offset;
    let mut found_end = false;
    while pos + FITS_BLOCK_BYTES <= bytes.len() {
        let block = &bytes[pos..pos + FITS_BLOCK_BYTES];
        pos += FITS_BLOCK_BYTES;
        for c in 0..(FITS_BLOCK_BYTES / FITS_CARD_BYTES) {
            let card_bytes = &block[c * FITS_CARD_BYTES..(c + 1) * FITS_CARD_BYTES];
            let Ok(key_raw) = std::str::from_utf8(&card_bytes[..8]) else {
                continue;
            };
            let key = key_raw.trim();
            let has_value_indicator = &card_bytes[8..10] == b"= ";
            if key == "END" && !has_value_indicator {
                found_end = true;
                break;
            }
            if !has_value_indicator {
                continue;
            }
            let Ok(val) = std::str::from_utf8(&card_bytes[10..]) else {
                continue;
            };
            match key {
                "XTENSION" => hdr.xtension = parse_card_str_val(val),
                "EXTNAME" => hdr.extname = parse_card_str_val(val),
                "BITPIX" => hdr.bitpix = parse_card_f64_val(val).unwrap_or(8.0) as i32,
                "NAXIS" => hdr.naxis = parse_card_f64_val(val).unwrap_or(0.0).max(0.0) as usize,
                "NAXIS1" => hdr.naxis1 = parse_card_f64_val(val).unwrap_or(0.0).max(0.0) as usize,
                "NAXIS2" => hdr.naxis2 = parse_card_f64_val(val).unwrap_or(0.0).max(0.0) as usize,
                "PCOUNT" => hdr.pcount = parse_card_f64_val(val).unwrap_or(0.0).max(0.0) as usize,
                "GCOUNT" => hdr.gcount = parse_card_f64_val(val).unwrap_or(1.0).max(1.0) as usize,
                "TFIELDS" => hdr.tfields = parse_card_f64_val(val).unwrap_or(0.0).max(0.0) as usize,
                "BSCALE" => {
                    if let Some(v) = parse_card_f64_val(val) {
                        hdr.bscale = v;
                    }
                }
                "BZERO" => {
                    if let Some(v) = parse_card_f64_val(val) {
                        hdr.bzero = v;
                    }
                }
                "CRVAL1" => hdr.crval1 = parse_card_f64_val(val),
                "CDELT1" | "CD1_1" => {
                    if hdr.cdelt1.is_none() || key == "CDELT1" {
                        hdr.cdelt1 = parse_card_f64_val(val);
                    }
                }
                "CRPIX1" => hdr.crpix1 = parse_card_f64_val(val),
                "CTYPE1" => hdr.ctype1 = parse_card_str_val(val),
                "CUNIT1" => hdr.cunit1 = parse_card_str_val(val),
                "OBJECT" => hdr.object = parse_card_str_val(val),
                "ION" => hdr.ion = parse_card_str_val(val),
                "LAMREST" => hdr.lamrest = parse_card_f64_val(val),
                "REDSHIFT" => hdr.redshift = parse_card_f64_val(val),
                "RESOLV" => hdr.resolv = parse_card_f64_val(val),
                "SDQFLAGS" => {
                    hdr.sdqflags = parse_card_f64_val(val)
                        .filter(|v| v.is_finite() && *v >= 0.0)
                        .map(|v| v as u32)
                }
                "INSTRUME" => hdr.instrume = parse_card_str_val(val),
                "OPT_ELEM" => hdr.opt_elem = parse_card_str_val(val),
                "CENWAVE" => hdr.cenwave = parse_card_f64_val(val),
                "LIFE_ADJ" => {
                    hdr.life_adj = parse_card_f64_val(val)
                        .filter(|v| v.is_finite())
                        .map(|v| v as i32)
                }
                _ => {
                    if let Some(rest) = key.strip_prefix("TTYPE") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_TFIELDS).contains(&idx) {
                                if hdr.ttype.len() < idx {
                                    hdr.ttype.resize(idx, String::new());
                                }
                                hdr.ttype[idx - 1] = parse_card_str_val(val).to_ascii_lowercase();
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("TFORM") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_TFIELDS).contains(&idx) {
                                if hdr.tform.len() < idx {
                                    hdr.tform.resize(idx, String::new());
                                }
                                hdr.tform[idx - 1] = parse_card_str_val(val).to_ascii_uppercase();
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("TUNIT") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_TFIELDS).contains(&idx) {
                                if hdr.tunit.len() < idx {
                                    hdr.tunit.resize(idx, String::new());
                                }
                                hdr.tunit[idx - 1] = parse_card_str_val(val);
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("TSCAL") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_TFIELDS).contains(&idx) {
                                if hdr.tscal.len() < idx {
                                    hdr.tscal.resize(idx, 1.0);
                                }
                                if let Some(v) = parse_card_f64_val(val) {
                                    hdr.tscal[idx - 1] = v;
                                }
                            }
                        }
                    } else if let Some(rest) = key.strip_prefix("TZERO") {
                        if let Ok(idx) = rest.parse::<usize>() {
                            if (1..=MAX_FITS_TFIELDS).contains(&idx) {
                                if hdr.tzero.len() < idx {
                                    hdr.tzero.resize(idx, 0.0);
                                }
                                if let Some(v) = parse_card_f64_val(val) {
                                    hdr.tzero[idx - 1] = v;
                                }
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
        return Err("FITS header END card not found".into());
    }
    hdr.header_bytes = pos - offset;
    Ok(hdr)
}

fn decode_fits_array(raw: &[u8], bitpix: i32, bscale: f64, bzero: f64) -> Result<Vec<f64>, String> {
    let out: Vec<f64> = match bitpix {
        -32 => raw
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| (f32::from_be_bytes(*c) as f64) * bscale + bzero)
            .collect(),
        -64 => raw
            .as_chunks::<8>()
            .0
            .iter()
            .map(|c| f64::from_be_bytes(*c) * bscale + bzero)
            .collect(),
        16 => raw
            .as_chunks::<2>()
            .0
            .iter()
            .map(|c| (i16::from_be_bytes(*c) as f64) * bscale + bzero)
            .collect(),
        32 => raw
            .as_chunks::<4>()
            .0
            .iter()
            .map(|c| (i32::from_be_bytes(*c) as f64) * bscale + bzero)
            .collect(),
        8 => raw.iter().map(|&b| (b as f64) * bscale + bzero).collect(),
        other => return Err(format!("Unsupported FITS BITPIX={other}")),
    };
    Ok(out)
}

/// FITS 4.0 Table 18 BINTABLE TFORM parser returning `(repeat, code, elem_bytes, col_bytes)`.
/// Handles bit arrays (`X` = ceil(r/8)), complex (`C`, `M`), and variable-length descriptors
/// (`P` = 8, `Q` = 16). Returns `None` on unrecognized TFORM codes so callers fail closed
/// instead of silently corrupting subsequent column offsets.
fn parse_tform(tform: &str) -> Option<(usize, char, usize, usize)> {
    let s = tform.trim();
    if s.is_empty() {
        return None;
    }
    let code_pos = s.find(|c: char| c.is_ascii_alphabetic())?;
    let repeat: usize = if code_pos == 0 {
        1
    } else {
        s[..code_pos].parse::<usize>().ok()?
    };
    let code = s.as_bytes()[code_pos].to_ascii_uppercase() as char;
    let (elem_bytes, col_bytes) = match code {
        'L' | 'B' | 'A' => (1usize, repeat),
        'X' => (0usize, repeat.div_ceil(8)),
        'I' => (2usize, repeat.checked_mul(2)?),
        'J' | 'E' => (4usize, repeat.checked_mul(4)?),
        'K' | 'D' | 'C' => (8usize, repeat.checked_mul(8)?),
        'P' => (8usize, repeat.checked_mul(8)?),
        'M' | 'Q' => (16usize, repeat.checked_mul(16)?),
        _ => return None,
    };
    Some((repeat, code, elem_bytes, col_bytes))
}

/// Convert a FITS `CUNIT1` or `TUNITn` wavelength unit string into multiplicative factor to Angstroms.
pub(crate) fn fits_wave_unit_to_angstrom(unit: &str) -> f64 {
    match unit.trim().to_ascii_lowercase().as_str() {
        "m" | "meter" | "meters" | "metre" | "metres" => 1.0e10,
        "um" | "µm" | "μm" | "micron" | "microns" | "micrometer" | "micrometers" | "micrometre"
        | "micrometres" => 1.0e4,
        "nm" | "nanometer" | "nanometers" | "nanometre" | "nanometres" => 10.0,
        _ => 1.0,
    }
}

/// Return multiplicative scale from flux density unit `TUNITn` to `Jy` when the column is
/// stored in flux-per-frequency (`MJy`, `kJy`, `Jy`, `mJy`, `uJy`, `nJy`); returns `None` for
/// `f_lambda` or unknown. Case-sensitive SI symbols are matched first per FITS Standard 4.0 Table 3.
pub(crate) fn fits_flux_unit_to_jy(unit: &str) -> Option<f64> {
    let trimmed = unit.trim();
    match trimmed {
        "MJy" => return Some(1.0e6),
        "kJy" => return Some(1.0e3),
        "Jy" => return Some(1.0),
        "mJy" => return Some(1.0e-3),
        "uJy" | "µJy" | "μJy" => return Some(1.0e-6),
        "nJy" => return Some(1.0e-9),
        _ => {}
    }
    match trimmed.to_ascii_lowercase().as_str() {
        "megajansky" => Some(1.0e6),
        "kilojansky" => Some(1.0e3),
        "jy" | "jansky" => Some(1.0),
        "mjy" | "millijansky" => Some(1.0e-3),
        "ujy" | "µjy" | "μjy" | "microjansky" => Some(1.0e-6),
        "njy" | "nanojansky" => Some(1.0e-9),
        _ => None,
    }
}

/// Convert `f_nu [Jy]` at wavelength `lambda_a [Angstrom]` to `f_lambda [erg s^-1 cm^-2 A^-1]`.
/// Exact relation: `f_lam = (c / lambda^2) * f_nu = 2.99792458e-5 * f_nu_jy / lambda_A^2`.
#[inline]
pub(crate) fn jy_to_flam(f_nu_jy: f64, lambda_a: f64) -> f64 {
    if lambda_a.is_finite() && lambda_a > 0.0 {
        2.997_924_58e-5 * f_nu_jy / (lambda_a * lambda_a)
    } else {
        f_nu_jy
    }
}

#[allow(clippy::too_many_arguments)]
fn read_bintable_col_f64(
    table_bytes: &[u8],
    row_stride: usize,
    n_rows: usize,
    col_offset: usize,
    repeat: usize,
    code: char,
    elem_bytes: usize,
    tscal: f64,
    tzero: f64,
) -> Vec<f64> {
    let mut out = Vec::new();
    let decode_one = |slice: &[u8]| -> f64 {
        let raw = match code {
            'E' if slice.len() >= 4 => {
                f32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]) as f64
            }
            'D' if slice.len() >= 8 => f64::from_be_bytes([
                slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
            ]),
            'J' if slice.len() >= 4 => {
                i32::from_be_bytes([slice[0], slice[1], slice[2], slice[3]]) as f64
            }
            'I' if slice.len() >= 2 => i16::from_be_bytes([slice[0], slice[1]]) as f64,
            'K' if slice.len() >= 8 => i64::from_be_bytes([
                slice[0], slice[1], slice[2], slice[3], slice[4], slice[5], slice[6], slice[7],
            ]) as f64,
            'B' if !slice.is_empty() => slice[0] as f64,
            _ => 0.0,
        };
        raw * tscal + tzero
    };

    if elem_bytes == 0 || row_stride == 0 || col_offset >= table_bytes.len() {
        return out;
    }

    // Iterate over ALL n_rows (crucial for multi-row HST/COS x1d/x1dsum BINTABLEs where
    // row 0 = FUVA and row 1 = FUVB, each carrying 16384-element vector columns).
    for r in 0..n_rows {
        let Some(row_base) = r
            .checked_mul(row_stride)
            .and_then(|off| off.checked_add(col_offset))
        else {
            break;
        };
        if row_base >= table_bytes.len() {
            break;
        }
        for k in 0..repeat {
            let Some(p) = k
                .checked_mul(elem_bytes)
                .and_then(|off| row_base.checked_add(off))
            else {
                break;
            };
            let Some(end) = p.checked_add(elem_bytes) else {
                break;
            };
            if end > table_bytes.len() {
                break;
            }
            out.push(decode_one(&table_bytes[p..end]));
        }
    }
    out
}

/// Parse a 1D FITS spectrum (`NAXIS=1` primary, `NAXIS=2` multi-row `[WAVE, FLUX, ERR, TAU]`,
/// or `BINTABLE` extension such as HST/COS `x1d.fits`, Keck/HIRES, VLT/UVES, JWST).
pub fn parse_fits_1d_spectrum(
    bytes: &[u8],
    filename: Option<&str>,
    lambda_rest_override: Option<f64>,
    redshift_override: Option<f64>,
    continuum_nodes: Option<&[ContinuumNode]>,
) -> Result<ParsedObservedSpectrum, String> {
    if bytes.len() < FITS_BLOCK_BYTES {
        return Err("FITS payload is shorter than one 2880-byte FITS block".into());
    }

    let primary = parse_hdu_header(bytes, 0)?;
    let primary_bpp = (primary.bitpix.unsigned_abs() as usize / 8).max(1);
    let primary_elems = match primary.naxis {
        0 => 0usize,
        1 => primary.naxis1,
        _ => primary
            .naxis1
            .checked_mul(primary.naxis2)
            .ok_or_else(|| "FITS primary HDU dimensions overflow".to_string())?,
    };
    let primary_data_bytes = primary_elems
        .checked_mul(primary_bpp)
        .ok_or_else(|| "FITS primary HDU byte size overflow".to_string())?;
    let primary_data_padded = primary_data_bytes
        .div_ceil(FITS_BLOCK_BYTES)
        .checked_mul(FITS_BLOCK_BYTES)
        .ok_or_else(|| "FITS primary HDU padded byte size overflow".to_string())?;

    let mut object = if !primary.object.is_empty() {
        primary.object.clone()
    } else {
        filename.unwrap_or("FITS 1D Spectrum").to_string()
    };
    let mut ion_str = primary.ion.clone();
    let mut hdr_lam = primary.lamrest;
    let mut hdr_z = primary.redshift;
    let mut hdr_r = primary.resolv;

    // 1. Check for a BINTABLE extension first if primary has NAXIS=0 or is empty
    let mut offset = primary
        .header_bytes
        .checked_add(primary_data_padded)
        .ok_or_else(|| "FITS primary HDU offset overflow".to_string())?;
    let mut hdu_scanned = 0usize;
    while offset
        .checked_add(FITS_BLOCK_BYTES)
        .is_some_and(|end| end <= bytes.len())
        && hdu_scanned < MAX_SPECTRUM_MEF_HDUS
    {
        hdu_scanned += 1;
        let Ok(ext) = parse_hdu_header(bytes, offset) else {
            break;
        };
        let ext_bpp = (ext.bitpix.unsigned_abs() as usize / 8).max(1);
        let ext_elems = match ext.naxis {
            0 => 0usize,
            1 => ext.naxis1,
            _ => ext
                .naxis1
                .checked_mul(ext.naxis2)
                .ok_or_else(|| "FITS extension HDU dimensions overflow".to_string())?,
        };
        let ext_data_raw = ext_elems
            .checked_add(ext.pcount)
            .and_then(|v| v.checked_mul(ext.gcount))
            .and_then(|v| v.checked_mul(ext_bpp))
            .ok_or_else(|| "FITS extension HDU byte size overflow".to_string())?;
        let ext_data_start = offset
            .checked_add(ext.header_bytes)
            .ok_or_else(|| "FITS extension HDU header offset overflow".to_string())?;
        let ext_data_end = ext_data_start
            .checked_add(ext_data_raw)
            .map_or(bytes.len(), |end| end.min(bytes.len()));

        if ext.xtension.eq_ignore_ascii_case("BINTABLE") && ext.tfields >= 2 && ext.naxis2 >= 1 {
            if ext.tfields > MAX_FITS_TFIELDS {
                return Err(format!(
                    "FITS BINTABLE TFIELDS={} exceeds maximum allowed ({MAX_FITS_TFIELDS})",
                    ext.tfields
                ));
            }
            if !ext.object.is_empty() {
                object = ext.object.clone();
            }
            if !ext.ion.is_empty() {
                ion_str = ext.ion.clone();
            }
            hdr_lam = hdr_lam.or(ext.lamrest);
            hdr_z = hdr_z.or(ext.redshift);
            hdr_r = hdr_r.or(ext.resolv);

            // Compute exact FITS 4.0 Table 18 byte offsets for each column (fail closed on unknown TFORM)
            let mut offsets = Vec::with_capacity(ext.tfields);
            let mut specs = Vec::with_capacity(ext.tfields);
            let mut cur = 0usize;
            let mut layout_ok = true;
            for c in 0..ext.tfields {
                let tf = ext.tform.get(c).map(String::as_str).unwrap_or("");
                let Some((rep, code, eb, col_bytes)) = parse_tform(tf) else {
                    layout_ok = false;
                    break;
                };
                offsets.push(cur);
                specs.push((rep, code, eb));
                let Some(next_cur) = cur.checked_add(col_bytes) else {
                    layout_ok = false;
                    break;
                };
                if next_cur > ext.naxis1 {
                    layout_ok = false;
                    break;
                }
                cur = next_cur;
            }
            if !layout_ok {
                let ext_data_padded = ext_data_raw
                    .div_ceil(FITS_BLOCK_BYTES)
                    .checked_mul(FITS_BLOCK_BYTES)
                    .ok_or_else(|| "FITS extension HDU padded byte size overflow".to_string())?;
                let next_offset = ext_data_start
                    .checked_add(ext_data_padded)
                    .ok_or_else(|| "FITS extension HDU next offset overflow".to_string())?;
                if next_offset <= offset {
                    return Err("FITS extension HDU offset failed to advance".into());
                }
                offset = next_offset;
                continue;
            }
            let find_col_exact_then_substr = |exact: &[&str], substr: &[&str]| -> Option<usize> {
                ext.ttype
                    .iter()
                    .take(ext.tfields)
                    .position(|name| exact.iter().any(|e| name == e))
                    .or_else(|| {
                        ext.ttype
                            .iter()
                            .take(ext.tfields)
                            .position(|name| substr.iter().any(|nd| name.contains(nd)))
                    })
            };
            // Note: do NOT substring-match "vel" because "wavelength" contains "vel"!
            let vel_c = find_col_exact_then_substr(
                &["vel", "v_kms", "velocity", "v_helio", "vrad", "vopt"],
                &["v_kms", "velocity"],
            );
            let wave_c =
                find_col_exact_then_substr(&["wavelength", "wave", "lambda", "lam", "loglam"], &["wave", "lam"]);
            let flux_c = find_col_exact_then_substr(
                &["flux", "normflux", "flux_norm", "flam", "spec", "surf_bright"],
                &["flux", "spec", "fnorm"],
            )
            .unwrap_or(1.min(ext.tfields - 1));
            let err_c = find_col_exact_then_substr(
                &["flux_error", "error", "flux_err", "err", "full_err", "sb_error", "sigma", "ivar"],
                &["err", "sigma", "unc"],
            );
            let cont_c = find_col_exact_then_substr(&["continuum", "cont"], &["cont"]);
            let dq_c = find_col_exact_then_substr(&["dq", "flags", "mask"], &[]);
            let dq_wgt_c = find_col_exact_then_substr(&["dq_wgt", "valid"], &[]);

            let x_c = vel_c.or(wave_c).unwrap_or(0);
            let tbl = &bytes[ext_data_start..ext_data_end];
            let read_c = |ci: usize| {
                if ci >= specs.len() || ci >= offsets.len() {
                    return Vec::new();
                }
                let (rep, code, eb) = specs[ci];
                let tscal = ext.tscal.get(ci).copied().unwrap_or(1.0);
                let tzero = ext.tzero.get(ci).copied().unwrap_or(0.0);
                read_bintable_col_f64(
                    tbl,
                    ext.naxis1,
                    ext.naxis2,
                    offsets[ci],
                    rep,
                    code,
                    eb,
                    tscal,
                    tzero,
                )
            };

            let x_is_vel = vel_c.is_some() && x_c == vel_c.unwrap();
            let mut x_vals = read_c(x_c);
            let is_loglam = ext.ttype.get(x_c).is_some_and(|n| n == "loglam");
            if !x_is_vel {
                let wave_scale = ext
                    .tunit
                    .get(x_c)
                    .map(|u| fits_wave_unit_to_angstrom(u))
                    .unwrap_or(1.0);
                for w in &mut x_vals {
                    let base = if is_loglam { 10.0_f64.powf(*w) } else { *w };
                    *w = base * wave_scale;
                }
            }
            let mut flux_raw = read_c(flux_c);
            let n = x_vals.len().min(flux_raw.len());
            if n >= 5 {
                let sdqflags = ext.sdqflags.or(primary.sdqflags).unwrap_or(0xFFFF);
                let dq_vals = dq_c.map(read_c).filter(|v| v.len() >= n);
                let dq_wgt_vals = dq_wgt_c.map(read_c).filter(|v| v.len() >= n);
                let is_dq_masked = |i: usize| -> bool {
                    let bad_dq = dq_vals
                        .as_ref()
                        .is_some_and(|dq| ((dq[i].max(0.0) as u32) & sdqflags) != 0);
                    let bad_wgt = dq_wgt_vals
                        .as_ref()
                        .is_some_and(|w| !w[i].is_finite() || w[i] <= 0.0);
                    bad_dq || bad_wgt
                };

                let is_ivar = err_c
                    .and_then(|ci| ext.ttype.get(ci))
                    .is_some_and(|name| name == "ivar");
                let mut err_raw = err_c
                    .map(read_c)
                    .filter(|v| v.len() >= n)
                    .map(|v| {
                        v[..n]
                            .iter()
                            .map(|&raw_e| {
                                if !raw_e.is_finite() || raw_e <= 0.0 {
                                    MASKED_FLUX_ERR
                                } else if is_ivar {
                                    1.0 / raw_e.sqrt()
                                } else {
                                    raw_e
                                }
                            })
                            .collect::<Vec<f64>>()
                    })
                    .unwrap_or_else(|| {
                        let dq_mask_err: Vec<f64> = (0..n)
                            .map(|i| if is_dq_masked(i) { MASKED_FLUX_ERR } else { 0.0 })
                            .collect();
                        let est = estimate_flux_rms_masked(&flux_raw[..n], Some(&dq_mask_err));
                        vec![est; n]
                    });
                let mut explicit_cont = cont_c
                    .map(read_c)
                    .filter(|v| v.len() >= n)
                    .map(|v| v[..n].to_vec());

                // Convert Jy / mJy / uJy flux & error columns to f_lambda [erg/s/cm^2/A]
                let flux_jy_scale = ext
                    .tunit
                    .get(flux_c)
                    .and_then(|u| fits_flux_unit_to_jy(u));
                if let (false, Some(jy_scale)) = (x_is_vel, flux_jy_scale) {
                    for i in 0..n {
                        let lam = x_vals[i];
                        flux_raw[i] = jy_to_flam(flux_raw[i] * jy_scale, lam);
                        if err_raw[i] < MASKED_FLUX_ERR * 0.5 {
                            err_raw[i] = jy_to_flam(err_raw[i] * jy_scale, lam);
                        }
                        if let Some(ref mut cvec) = explicit_cont {
                            cvec[i] = jy_to_flam(cvec[i] * jy_scale, lam);
                        }
                    }
                }

                // Apply HST/COS & JWST DQ / DQ_WGT masking respecting SDQFLAGS
                for (i, err_slot) in err_raw.iter_mut().enumerate().take(n) {
                    if is_dq_masked(i) {
                        *err_slot = MASKED_FLUX_ERR;
                    }
                }

                // Multi-row COS x1d (FUVA+FUVB) segments can be out of wavelength order: sort ascending
                let needs_sort = (1..n).any(|i| x_vals[i] < x_vals[i - 1]);
                if needs_sort {
                    let mut order: Vec<usize> = (0..n).collect();
                    order.sort_by(|&a, &b| x_vals[a].total_cmp(&x_vals[b]));
                    let x_sorted: Vec<f64> = order.iter().map(|&i| x_vals[i]).collect();
                    let f_sorted: Vec<f64> = order.iter().map(|&i| flux_raw[i]).collect();
                    let e_sorted: Vec<f64> = order.iter().map(|&i| err_raw[i]).collect();
                    x_vals = x_sorted;
                    flux_raw = f_sorted;
                    err_raw = e_sorted;
                    if let Some(cvec) = explicit_cont {
                        explicit_cont = Some(order.iter().map(|&i| cvec[i]).collect());
                    }
                }

                let cat_line = lookup_line(&ion_str);
                let z = validate_redshift(redshift_override.or(hdr_z).unwrap_or(0.0))?;
                let lam0 = lambda_rest_override
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .or(hdr_lam)
                    .or_else(|| cat_line.map(|c| c.lambda_rest_a))
                    .unwrap_or_else(|| {
                        if !x_is_vel {
                            identify_lines_at_wavelength(x_vals[n / 2], z, 15.0)
                                .first()
                                .map(|m| m.line.lambda_rest_a)
                                .unwrap_or((x_vals[n / 2] / (1.0 + z)).max(10.0))
                        } else {
                            1031.9261
                        }
                    });
                let (vel_kms, wave_obs_a) = if x_is_vel {
                    let v = x_vals[..n].to_vec();
                    let w = v
                        .iter()
                        .map(|&vi| lam0 * (1.0 + z) * (1.0 + vi / C_KMS))
                        .collect();
                    (v, w)
                } else {
                    let w = x_vals[..n].to_vec();
                    let v = w
                        .iter()
                        .map(|&wi| C_KMS * (wi / (1.0 + z) - lam0) / lam0)
                        .collect();
                    (v, w)
                };

                return finalize_parsed_spectrum(
                    "fits-bintable".to_string(),
                    object,
                    cat_line,
                    lam0,
                    z,
                    hdr_r,
                    if x_is_vel { "velocity" } else { "wavelength" },
                    vel_kms,
                    wave_obs_a,
                    flux_raw[..n].to_vec(),
                    err_raw,
                    explicit_cont,
                    continuum_nodes,
                );
            }
        }

        let ext_data_padded = ext_data_raw
            .div_ceil(FITS_BLOCK_BYTES)
            .checked_mul(FITS_BLOCK_BYTES)
            .ok_or_else(|| "FITS extension HDU padded byte size overflow".to_string())?;
        let next_offset = ext_data_start
            .checked_add(ext_data_padded)
            .ok_or_else(|| "FITS extension HDU next offset overflow".to_string())?;
        if next_offset <= offset {
            return Err("FITS extension HDU offset failed to advance".into());
        }
        offset = next_offset;
    }

    // 2. Otherwise parse Primary HDU NAXIS=1 or NAXIS=2 (e.g. CGS 4-row 1D spectrum FITS)
    if primary.naxis == 0 || primary.naxis1 < 5 {
        return Err("FITS file contains no readable 1D spectrum or BINTABLE extension".into());
    }
    let start = primary.header_bytes;
    let end = start
        .checked_add(primary_data_bytes)
        .map_or(bytes.len(), |e| e.min(bytes.len()));
    let arr = decode_fits_array(&bytes[start..end], primary.bitpix, primary.bscale, primary.bzero)?;
    let n = primary.naxis1;
    let cat_line = lookup_line(&ion_str);
    let z = validate_redshift(redshift_override.or(hdr_z).unwrap_or(0.0))?;

    if primary.naxis == 2
        && primary.naxis2 >= 2
        && n.checked_mul(2).is_some_and(|two_n| arr.len() >= two_n)
    {
        // Row 0 = WAVE_OBS (converted via CUNIT1 to Angstroms), Row 1 = FLUX, Row 2 (opt) = ERROR
        let wave_scale = fits_wave_unit_to_angstrom(&primary.cunit1);
        let wave_obs_a: Vec<f64> = arr[0..n].iter().map(|&w| w * wave_scale).collect();
        let row1 = &arr[n..2 * n];
        let row2 = if primary.naxis2 >= 3
            && n.checked_mul(3).is_some_and(|three_n| arr.len() >= three_n)
        {
            arr[2 * n..3 * n].to_vec()
        } else {
            vec![estimate_flux_rms(row1); n]
        };
        let lam0 = lambda_rest_override
            .filter(|v| v.is_finite() && *v > 0.0)
            .or(hdr_lam)
            .or_else(|| cat_line.map(|c| c.lambda_rest_a))
            .unwrap_or_else(|| {
                identify_lines_at_wavelength(wave_obs_a[n / 2], z, 15.0)
                    .first()
                    .map(|m| m.line.lambda_rest_a)
                    .unwrap_or((wave_obs_a[n / 2] / (1.0 + z)).max(10.0))
            });
        let vel_kms: Vec<f64> = match (
            primary.ctype1.to_ascii_uppercase().contains("VEL"),
            primary.crval1,
            primary.cdelt1,
        ) {
            (true, Some(crval), Some(cdelt)) => {
                let crpix = primary.crpix1.unwrap_or(1.0);
                (0..n)
                    .map(|i| crval + ((i as f64 + 1.0) - crpix) * cdelt)
                    .collect()
            }
            _ => wave_obs_a
                .iter()
                .map(|&wi| C_KMS * (wi / (1.0 + z) - lam0) / lam0)
                .collect(),
        };
        return finalize_parsed_spectrum(
            "fits-1d-multirow".to_string(),
            object,
            cat_line,
            lam0,
            z,
            hdr_r,
            "wavelength",
            vel_kms,
            wave_obs_a,
            row1.to_vec(),
            row2,
            None,
            continuum_nodes,
        );
    }

    // NAXIS=1 primary spectrum using WCS CRVAL1 / CDELT1 / CRPIX1
    let flux_raw = arr[..n.min(arr.len())].to_vec();
    let n = flux_raw.len();
    if n < 5 {
        return Err("FITS primary HDU data is truncated (fewer than 5 pixels)".into());
    }
    let crval1 = primary.crval1.unwrap_or(-300.0);
    let cdelt1 = primary.cdelt1.unwrap_or(2.0);
    let crpix1 = primary.crpix1.unwrap_or(1.0);
    let x_vals_raw: Vec<f64> = (0..n)
        .map(|i| crval1 + ((i as f64 + 1.0) - crpix1) * cdelt1)
        .collect();
    let x_is_vel = primary.ctype1.to_ascii_uppercase().contains("VEL")
        || (x_vals_raw[0] < 0.0 && x_vals_raw[n - 1] > 0.0);
    let x_vals: Vec<f64> = if x_is_vel {
        x_vals_raw
    } else {
        let wave_scale = fits_wave_unit_to_angstrom(&primary.cunit1);
        x_vals_raw.into_iter().map(|w| w * wave_scale).collect()
    };
    let lam0 = lambda_rest_override
        .filter(|v| v.is_finite() && *v > 0.0)
        .or(hdr_lam)
        .or_else(|| cat_line.map(|c| c.lambda_rest_a))
        .unwrap_or_else(|| {
            if !x_is_vel {
                identify_lines_at_wavelength(x_vals[n / 2], z, 15.0)
                    .first()
                    .map(|m| m.line.lambda_rest_a)
                    .unwrap_or((x_vals[n / 2] / (1.0 + z)).max(10.0))
            } else {
                1031.9261
            }
        });
    let (vel_kms, wave_obs_a) = if x_is_vel {
        let w = x_vals
            .iter()
            .map(|&vi| lam0 * (1.0 + z) * (1.0 + vi / C_KMS))
            .collect();
        (x_vals, w)
    } else {
        let v = x_vals
            .iter()
            .map(|&wi| C_KMS * (wi / (1.0 + z) - lam0) / lam0)
            .collect();
        (v, x_vals)
    };
    let err_raw = vec![estimate_flux_rms(&flux_raw); n];
    finalize_parsed_spectrum(
        "fits-1d-primary".to_string(),
        object,
        cat_line,
        lam0,
        z,
        hdr_r,
        if x_is_vel { "velocity" } else { "wavelength" },
        vel_kms,
        wave_obs_a,
        flux_raw,
        err_raw,
        None,
        continuum_nodes,
    )
}

/// Bounded gunzip helper for `.fits.gz` / `.gz` spectrum uploads.
pub fn maybe_gunzip_spectrum(raw_bytes: &[u8]) -> Result<std::borrow::Cow<'_, [u8]>, String> {
    if raw_bytes.len() >= 2 && raw_bytes[0] == 0x1f && raw_bytes[1] == 0x8b {
        use std::io::Read;
        let decoder = flate2::read::GzDecoder::new(raw_bytes);
        let mut out = Vec::new();
        decoder
            .take(MAX_GZIP_SPECTRUM_BYTES + 1)
            .read_to_end(&mut out)
            .map_err(|e| format!("Failed to decompress gzipped spectrum: {e}"))?;
        if out.len() as u64 > MAX_GZIP_SPECTRUM_BYTES {
            return Err(format!(
                "Decompressed gzip spectrum exceeds maximum allowed size ({MAX_GZIP_SPECTRUM_BYTES} bytes)"
            ));
        }
        Ok(std::borrow::Cow::Owned(out))
    } else {
        Ok(std::borrow::Cow::Borrowed(raw_bytes))
    }
}

/// Unified entry point for observed 1D spectra (ASCII/CSV/TSV/VPFIT, raw FITS, or `.fits.gz` bytes).
pub fn parse_observed_spectrum(
    raw_bytes: &[u8],
    filename: Option<&str>,
    lambda_rest_override: Option<f64>,
    redshift_override: Option<f64>,
    continuum_nodes: Option<&[ContinuumNode]>,
) -> Result<ParsedObservedSpectrum, String> {
    let decoded = maybe_gunzip_spectrum(raw_bytes)?;
    let bytes = decoded.as_ref();
    let looks_fits = bytes.len() >= 9 && bytes.starts_with(b"SIMPLE  =");
    if looks_fits {
        parse_fits_1d_spectrum(
            bytes,
            filename,
            lambda_rest_override,
            redshift_override,
            continuum_nodes,
        )
    } else {
        let text = std::str::from_utf8(bytes)
            .map_err(|_| "Uploaded file is neither valid FITS nor UTF-8 ASCII/CSV".to_string())?;
        parse_ascii_spectrum(
            text,
            filename,
            lambda_rest_override,
            redshift_override,
            continuum_nodes,
        )
    }
}

/// Zero-dependency standard Base64 decoder (for JSON FITS uploads in `voigt_api`).
pub fn decode_base64(input: &str) -> Result<Vec<u8>, String> {
    let mut out = Vec::with_capacity((input.len() * 3) / 4);
    let mut buf: u32 = 0;
    let mut bits: u32 = 0;
    for b in input.bytes() {
        let val = match b {
            b'A'..=b'Z' => (b - b'A') as u32,
            b'a'..=b'z' => (b - b'a' + 26) as u32,
            b'0'..=b'9' => (b - b'0' + 52) as u32,
            b'+' => 62,
            b'/' => 63,
            b'=' | b' ' | b'\n' | b'\r' | b'\t' => continue,
            _ => return Err(format!("Invalid base64 byte: 0x{b:02X}")),
        };
        buf = (buf << 6) | val;
        bits += 6;
        if bits >= 8 {
            bits -= 8;
            out.push(((buf >> bits) & 0xFF) as u8);
        }
    }
    Ok(out)
}

// ============================================================================
// 5. Built-In Synthetic HST/COS O VI & Keck/HIRES Mg II Doublet Benchmarks
// ============================================================================

/// Built-in demo doublet spectrum: `"demo_cos_ovi"` or `"demo_hires_mgii"`.
pub fn build_demo_spectrum(preset: &str) -> Result<ParsedObservedSpectrum, String> {
    match preset.trim().to_ascii_lowercase().as_str() {
        "demo_hires_mgii" | "mgii" | "hires_mgii" => Ok(build_demo_hires_mgii()),
        "demo_cos_ovi" | "ovi" | "cos_ovi" => Ok(build_demo_cos_ovi()),
        _ => Err("Unknown demo spectrum. Use demo_cos_ovi or demo_hires_mgii".to_string()),
    }
}

fn build_demo_cos_ovi() -> ParsedObservedSpectrum {
    let strong_spec = lookup_line("OVI_1032").unwrap();
    let weak_spec = lookup_line("OVI_1038").unwrap();
    let n = 241usize;
    let v_min = -240.0;
    let v_max = 240.0;
    let dv = (v_max - v_min) / ((n - 1) as f64);
    let vel_kms: Vec<f64> = (0..n).map(|i| v_min + (i as f64) * dv).collect();
    let r = 18_000.0;
    let snr = 25.0;
    let z = 0.2145;

    // Two physical CGM O VI components:
    // C1 has strong optical depth in 1032 (mildly unresolved hidden saturation at COS R=18k!)
    // C2 is a broad warm-hot wing
    let truth = [(-32.0, 14.88, 12.5), (48.0, 14.28, 32.0)];
    let f_strong_clean = evaluate_voigt_transition_flux(
        strong_spec.lambda_rest_a,
        strong_spec.f_osc,
        strong_spec.gamma_s,
        &vel_kms,
        &truth,
        Some(r),
    );
    let f_weak_clean = evaluate_voigt_transition_flux(
        weak_spec.lambda_rest_a,
        weak_spec.f_osc,
        weak_spec.gamma_s,
        &vel_kms,
        &truth,
        Some(r),
    );
    let snr_pix = crate::voigt::snr_per_pixel(snr, dv, Some(r));
    let (f_strong_obs, e_strong) = apply_photon_noise(&f_strong_clean, snr_pix, 401_032);
    let (f_weak_obs, e_weak) = apply_photon_noise(&f_weak_clean, snr_pix, 401_038);

    let wave_obs_a: Vec<f64> = vel_kms
        .iter()
        .map(|&v| strong_spec.lambda_rest_a * (1.0 + z) * (1.0 + v / C_KMS))
        .collect();

    // Slightly offset initial guesses so clicking "Fit LM" demonstrates genuine convergence
    let initial_components = vec![
        VoigtComponentGuess {
            v_center_kms: -28.0,
            log10_n_cm2: 14.55,
            b_kms: 18.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
        VoigtComponentGuess {
            v_center_kms: 54.0,
            log10_n_cm2: 14.05,
            b_kms: 26.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
    ];

    ParsedObservedSpectrum {
        format: "demo-hst-cos".to_string(),
        object_name: "COS-Halos J1133+0327 (z=0.2145)".to_string(),
        line_id: strong_spec.id.to_string(),
        label: strong_spec.label.to_string(),
        lambda_rest_a: strong_spec.lambda_rest_a,
        f_osc: strong_spec.f_osc,
        gamma_s: strong_spec.gamma_s,
        redshift: z,
        resolving_power: Some(r),
        x_axis_kind: "velocity".to_string(),
        vel_kms: vel_kms.clone(),
        wave_obs_a,
        flux_raw: f_strong_obs.clone(),
        flux_norm: f_strong_obs,
        flux_err: e_strong.clone(),
        flux_err_raw: e_strong,
        continuum: vec![1.0; n],
        default_continuum_nodes: vec![
            ContinuumNode { x: -240.0, y: 1.0 },
            ContinuumNode { x: -120.0, y: 1.0 },
            ContinuumNode { x: 0.0, y: 1.0 },
            ContinuumNode { x: 120.0, y: 1.0 },
            ContinuumNode { x: 240.0, y: 1.0 },
        ],
        doublet_partner: Some(ParsedDoubletPartner {
            line_id: weak_spec.id.to_string(),
            label: weak_spec.label.to_string(),
            lambda_rest_a: weak_spec.lambda_rest_a,
            f_osc: weak_spec.f_osc,
            gamma_s: weak_spec.gamma_s,
            vel_kms,
            flux_norm: f_weak_obs,
            flux_err: e_weak,
        }),
        initial_components,
    }
}

fn build_demo_hires_mgii() -> ParsedObservedSpectrum {
    let strong_spec = lookup_line("MgII_2796").unwrap();
    let weak_spec = lookup_line("MgII_2803").unwrap();
    let n = 281usize;
    let v_min = -180.0;
    let v_max = 180.0;
    let dv = (v_max - v_min) / ((n - 1) as f64);
    let vel_kms: Vec<f64> = (0..n).map(|i| v_min + (i as f64) * dv).collect();
    let r = 45_000.0;
    let snr = 35.0;
    let z = 0.7420;

    let truth = [
        (-66.0, 12.95, 8.5),
        (-8.0, 13.72, 10.5),
        (52.0, 12.65, 9.5),
    ];
    let f_strong_clean = evaluate_voigt_transition_flux(
        strong_spec.lambda_rest_a,
        strong_spec.f_osc,
        strong_spec.gamma_s,
        &vel_kms,
        &truth,
        Some(r),
    );
    let f_weak_clean = evaluate_voigt_transition_flux(
        weak_spec.lambda_rest_a,
        weak_spec.f_osc,
        weak_spec.gamma_s,
        &vel_kms,
        &truth,
        Some(r),
    );
    let snr_pix = crate::voigt::snr_per_pixel(snr, dv, Some(r));
    let (f_strong_obs, e_strong) = apply_photon_noise(&f_strong_clean, snr_pix, 402_796);
    let (f_weak_obs, e_weak) = apply_photon_noise(&f_weak_clean, snr_pix, 402_803);

    let wave_obs_a: Vec<f64> = vel_kms
        .iter()
        .map(|&v| strong_spec.lambda_rest_a * (1.0 + z) * (1.0 + v / C_KMS))
        .collect();

    let initial_components = vec![
        VoigtComponentGuess {
            v_center_kms: -62.0,
            log10_n_cm2: 12.75,
            b_kms: 11.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
        VoigtComponentGuess {
            v_center_kms: -5.0,
            log10_n_cm2: 13.45,
            b_kms: 13.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
        VoigtComponentGuess {
            v_center_kms: 55.0,
            log10_n_cm2: 12.45,
            b_kms: 12.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
    ];

    ParsedObservedSpectrum {
        format: "demo-keck-hires".to_string(),
        object_name: "Keck/HIRES Q1217+023 (z=0.7420)".to_string(),
        line_id: strong_spec.id.to_string(),
        label: strong_spec.label.to_string(),
        lambda_rest_a: strong_spec.lambda_rest_a,
        f_osc: strong_spec.f_osc,
        gamma_s: strong_spec.gamma_s,
        redshift: z,
        resolving_power: Some(r),
        x_axis_kind: "velocity".to_string(),
        vel_kms: vel_kms.clone(),
        wave_obs_a,
        flux_raw: f_strong_obs.clone(),
        flux_norm: f_strong_obs,
        flux_err: e_strong.clone(),
        flux_err_raw: e_strong,
        continuum: vec![1.0; n],
        default_continuum_nodes: vec![
            ContinuumNode { x: -180.0, y: 1.0 },
            ContinuumNode { x: -90.0, y: 1.0 },
            ContinuumNode { x: 0.0, y: 1.0 },
            ContinuumNode { x: 90.0, y: 1.0 },
            ContinuumNode { x: 180.0, y: 1.0 },
        ],
        doublet_partner: Some(ParsedDoubletPartner {
            line_id: weak_spec.id.to_string(),
            label: weak_spec.label.to_string(),
            lambda_rest_a: weak_spec.lambda_rest_a,
            f_osc: weak_spec.f_osc,
            gamma_s: weak_spec.gamma_s,
            vel_kms,
            flux_norm: f_weak_obs,
            flux_err: e_weak,
        }),
        initial_components,
    }
}

// ============================================================================
// 6. Publication-Grade ApJ LaTeX `deluxetable` & CSV Exporters
// ============================================================================

/// Format fitted Voigt components with $1\sigma$ Jacobian uncertainties as an ApJ `deluxetable`.
pub fn format_voigt_apj_latex(result: &VoigtLmResult, object_name: &str) -> String {
    let lines_label: String = result
        .transitions
        .iter()
        .map(|t| t.label.as_str())
        .collect::<Vec<_>>()
        .join(" + ");
    let r_label = match (result.lsf, result.resolving_power) {
        (Some(lsf), Some(r)) if r > 10.0 => {
            let lsf_name = match lsf {
                CosLsf::CosG130mLp4 => "HST/COS G130M LP4 LSF",
                CosLsf::CosG160mLp4 => "HST/COS G160M LP4 LSF",
            };
            format!("{lsf_name} (fallback R = {:.0})", r)
        }
        (Some(lsf), _) => match lsf {
            CosLsf::CosG130mLp4 => "HST/COS G130M LP4 LSF".to_string(),
            CosLsf::CosG160mLp4 => "HST/COS G160M LP4 LSF".to_string(),
        },
        (None, Some(r)) if r > 10.0 => format!("R = {:.0}", r),
        (None, _) => "unconvolved".to_string(),
    };
    let mut out = String::with_capacity(1024);
    let _ = writeln!(out, "\\begin{{deluxetable}}{{cccc}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{Joint Levenberg--Marquardt Voigt Profile Fit: {} ({})}}",
        crate::vo_interop::escape_latex(object_name),
        crate::vo_interop::escape_latex(&lines_label)
    );
    let _ = writeln!(
        out,
        "\\tablehead{{\\colhead{{Comp}} & \\colhead{{$v_c$ (km s$^{{-1}}$)}} & \\colhead{{$\\log(N / \\mathrm{{cm}}^{{-2}})$}} & \\colhead{{$b$ (km s$^{{-1}}$)}}}}"
    );
    let _ = writeln!(out, "\\startdata");
    for c in &result.components {
        let _ = write!(out, "{} & ", c.index);
        if c.fixed_v {
            let _ = write!(out, "${:.2}$ (fixed) & ", c.v_center_kms);
        } else {
            let _ = write!(out, "${:.2} \\pm {:.2}$ & ", c.v_center_kms, c.v_err_kms);
        }
        if c.fixed_log_n {
            let _ = write!(out, "${:.3}$ (fixed) & ", c.log10_n_cm2);
        } else {
            let _ = write!(out, "${:.3} \\pm {:.3}$ & ", c.log10_n_cm2, c.log_n_err_dex);
        }
        if c.fixed_b {
            let _ = writeln!(out, "${:.2}$ (fixed) \\\\", c.b_kms);
        } else {
            let _ = writeln!(out, "${:.2} \\pm {:.2}$ \\\\", c.b_kms, c.b_err_kms);
        }
    }
    let _ = writeln!(out, "\\hline");
    let _ = writeln!(
        out,
        "Total & \\nodata & ${:.3} \\pm {:.3}$ & \\nodata \\\\",
        result.log10_n_total, result.log10_n_total_err
    );
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(
        out,
        "\\tablecomments{{Damped Levenberg--Marquardt fit ({}; $N_{{\\rm pix}}={}$, dof $={}$, $\\chi^2_\\nu={:.3}$, $\\mathrm{{AIC}}={:.1}$, $\\mathrm{{BIC}}={:.1}$). Uncertainties are $1\\sigma$ from $(J^T W J)^{{-1}} \\max(1, \\chi^2_\\nu)$.{}}}",
        r_label, result.n_data, result.dof, result.chi2_red, result.aic, result.bic,
        result.warnings.iter().map(|w| format!(" {}", crate::vo_interop::escape_latex(w))).collect::<String>()
    );
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

/// Format fitted Voigt components with $1\sigma$ uncertainties as a clean CSV table.
pub fn format_voigt_csv(result: &VoigtLmResult) -> String {
    let mut out = String::with_capacity(512);
    let _ = writeln!(
        out,
        "# chi2_red={:.4}, aic={:.2}, bic={:.2}, dof={}, log10_n_total={:.4}+/-{:.4}",
        result.chi2_red,
        result.aic,
        result.bic,
        result.dof,
        result.log10_n_total,
        result.log10_n_total_err
    );
    for w in &result.warnings {
        let _ = writeln!(out, "# warning: {}", w.replace(['\r', '\n'], " "));
    }
    let _ = writeln!(
        out,
        "component,v_center_kms,v_err_kms,log10_n_cm2,log_n_err_dex,b_kms,b_err_kms,fixed_v,fixed_log_n,fixed_b"
    );
    for c in &result.components {
        let _ = writeln!(
            out,
            "{},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{},{},{}",
            c.index,
            c.v_center_kms,
            c.v_err_kms,
            c.log10_n_cm2,
            c.log_n_err_dex,
            c.b_kms,
            c.b_err_kms,
            c.fixed_v,
            c.fixed_log_n,
            c.fixed_b
        );
    }
    out
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::io::fits_writer::{write_spectrum_fits_1d, SpectrumExportMeta};

    #[test]
    fn test_line_id_catalog_coverage_and_matching() {
        assert!(
            LINE_ID_CATALOG.len() >= 45,
            "expected >= 45 transitions, got {}",
            LINE_ID_CATALOG.len()
        );
        // Check Ly alpha at z = 0.5 -> obs = 1823.505 A
        let obs = 1215.6701 * 1.5;
        let matches = identify_lines_at_wavelength(obs, 0.5, 2.0);
        assert!(!matches.is_empty());
        assert_eq!(matches[0].line.id, "HI_1216");
        assert!(matches[0].delta_v_kms.abs() < 1e-3);
        assert!((matches[0].implied_z - 0.5).abs() < 1e-6);

        // Check O VI doublet lookup
        let ovi = lookup_line("OVI_1032").unwrap();
        assert_eq!(ovi.doublet_partner, Some("OVI_1038"));
    }

    #[test]
    fn test_lm_two_component_noisy_recovery_within_3sigma() {
        let line = lookup_line("CIV_1548").unwrap();
        let n = 261usize;
        let vel: Vec<f64> = (0..n).map(|i| -200.0 + 1.5 * (i as f64)).collect();
        let r = 45_000.0;
        let snr = 30.0;
        let truth = [(-38.0, 13.75, 14.0), (26.0, 13.45, 22.0)];

        let clean = evaluate_voigt_transition_flux(
            line.lambda_rest_a,
            line.f_osc,
            line.gamma_s,
            &vel,
            &truth,
            Some(r),
        );
        let (flux_obs, flux_err) = apply_photon_noise(&clean, snr, 202_601);

        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("CIV_1548".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vel,
                flux: flux_obs,
                flux_err,
                resolving_power: Some(r),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(r),
            lsf: None,
            redshift: None,
            initial_components: vec![
                VoigtComponentGuess {
                    v_center_kms: -32.0,
                    log10_n_cm2: 13.4,
                    b_kms: 19.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 32.0,
                    log10_n_cm2: 13.2,
                    b_kms: 17.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
            ],
            max_iterations: Some(80),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("Synthetic-CIV".into()),
        };

        let res = fit_voigt_lm(&req).unwrap();
        assert!(res.converged, "LM should converge");
        assert!(
            (0.6..=1.5).contains(&res.chi2_red),
            "expected chi2_red in [0.6, 1.5], got {}",
            res.chi2_red
        );
        assert!(res.aic.is_finite() && res.bic > res.aic);
        assert_eq!(res.components.len(), 2);

        let mut fitted = res.components.clone();
        fitted.sort_by(|a, b| a.v_center_kms.partial_cmp(&b.v_center_kms).unwrap());

        for (comp, &(tv, tn, tb)) in fitted.iter().zip(truth.iter()) {
            assert!(
                comp.v_err_kms > 0.0 && comp.v_err_kms.is_finite(),
                "positive finite v_err expected"
            );
            assert!(
                comp.log_n_err_dex > 0.0 && comp.log_n_err_dex.is_finite(),
                "positive finite log_n_err expected"
            );
            assert!(
                comp.b_err_kms > 0.0 && comp.b_err_kms.is_finite(),
                "positive finite b_err expected"
            );
            let zv = (comp.v_center_kms - tv).abs() / comp.v_err_kms;
            let zn = (comp.log10_n_cm2 - tn).abs() / comp.log_n_err_dex;
            let zb = (comp.b_kms - tb).abs() / comp.b_err_kms;
            assert!(
                zv < 3.0 && zn < 3.0 && zb < 3.0,
                "component recovery outside 3 sigma: v={:.2}+/-{:.2} (true {tv}), logN={:.3}+/-{:.3} (true {tn}), b={:.2}+/-{:.2} (true {tb})",
                comp.v_center_kms, comp.v_err_kms, comp.log10_n_cm2, comp.log_n_err_dex, comp.b_kms, comp.b_err_kms
            );
        }
        assert!(res.apj_latex.contains("\\begin{deluxetable}"));
        assert!(res.csv.contains("v_center_kms,v_err_kms"));
    }

    #[test]
    fn test_joint_ovi_doublet_breaks_saturation_degeneracy() {
        let s_line = lookup_line("OVI_1032").unwrap();
        let w_line = lookup_line("OVI_1038").unwrap();
        let n = 221usize;
        let vel: Vec<f64> = (0..n).map(|i| -220.0 + 2.0 * (i as f64)).collect();
        let r = 18_000.0;
        let snr = 30.0;
        let truth = [(0.0, 14.90, 12.0)];

        let f_s_clean = evaluate_voigt_transition_flux(
            s_line.lambda_rest_a,
            s_line.f_osc,
            s_line.gamma_s,
            &vel,
            &truth,
            Some(r),
        );
        let f_w_clean = evaluate_voigt_transition_flux(
            w_line.lambda_rest_a,
            w_line.f_osc,
            w_line.gamma_s,
            &vel,
            &truth,
            Some(r),
        );
        let (f_s, e_s) = apply_photon_noise(&f_s_clean, snr, 991032);
        let (f_w, e_w) = apply_photon_noise(&f_w_clean, snr, 991038);

        let req = VoigtLmRequest {
            transitions: vec![
                TransitionSpectrumInput {
                    line_id: Some("OVI_1032".into()),
                    label: None,
                    lambda_rest_a: None,
                    f_osc: None,
                    gamma_s: None,
                    vel_kms: vel.clone(),
                    flux: f_s,
                    flux_err: e_s,
                    resolving_power: Some(r),
                    lsf: None,
                    redshift: None,
                },
                TransitionSpectrumInput {
                    line_id: Some("OVI_1038".into()),
                    label: None,
                    lambda_rest_a: None,
                    f_osc: None,
                    gamma_s: None,
                    vel_kms: vel,
                    flux: f_w,
                    flux_err: e_w,
                    resolving_power: Some(r),
                    lsf: None,
                    redshift: None,
                },
            ],
            resolving_power: Some(r),
            lsf: None,
            redshift: None,
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 4.0,
                log10_n_cm2: 14.4,
                b_kms: 18.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            max_iterations: Some(80),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("Joint-OVI".into()),
        };

        let res = fit_voigt_lm(&req).unwrap();
        assert!(res.converged);
        assert_eq!(res.transitions.len(), 2);
        let c = &res.components[0];
        assert!(
            (c.log10_n_cm2 - 14.90).abs() < 0.08,
            "joint doublet should recover saturated logN=14.90 cleanly, got {:.3} +/- {:.3}",
            c.log10_n_cm2,
            c.log_n_err_dex
        );
        assert!(
            (c.b_kms - 12.0).abs() < 2.0,
            "joint doublet should recover b=12.0 cleanly, got {:.2} +/- {:.2}",
            c.b_kms,
            c.b_err_kms
        );
    }

    #[test]
    fn test_savage_sembach_aod_thin_accuracy_and_hidden_saturation() {
        let s_line = lookup_line("OVI_1032").unwrap();
        let w_line = lookup_line("OVI_1038").unwrap();
        let n = 401usize;
        let vel: Vec<f64> = (0..n).map(|i| -200.0 + 1.0 * (i as f64)).collect();

        // 1. Optically thin line: logN_a must match true logN to < 0.02 dex
        let log_n_thin = 13.60;
        let f_thin = evaluate_voigt_transition_flux(
            s_line.lambda_rest_a,
            s_line.f_osc,
            s_line.gamma_s,
            &vel,
            &[(0.0, log_n_thin, 25.0)],
            None,
        );
        let f_thin_w = evaluate_voigt_transition_flux(
            w_line.lambda_rest_a,
            w_line.f_osc,
            w_line.gamma_s,
            &vel,
            &[(0.0, log_n_thin, 25.0)],
            None,
        );
        let aod_thin = compute_aod_profile(&AodRequest {
            strong: AodTransitionInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                vel_kms: vel.clone(),
                flux: f_thin,
                flux_err: vec![0.02; n],
            },
            weak: Some(AodTransitionInput {
                line_id: Some("OVI_1038".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                vel_kms: vel.clone(),
                flux: f_thin_w,
                flux_err: vec![0.02; n],
            }),
            v_min_kms: Some(-120.0),
            v_max_kms: Some(120.0),
        })
        .unwrap();
        assert!(
            (aod_thin.strong.log10_n_a - log_n_thin).abs() < 0.02,
            "thin AOD logN={:.4} vs true {log_n_thin}",
            aod_thin.strong.log10_n_a
        );
        assert!(
            !aod_thin.hidden_saturation,
            "optically thin doublet should NOT flag hidden saturation"
        );

        // 2. Narrow saturated doublet convolved with COS R=18,000 LSF -> hidden saturation!
        let f_sat_s = evaluate_voigt_transition_flux(
            s_line.lambda_rest_a,
            s_line.f_osc,
            s_line.gamma_s,
            &vel,
            &[(0.0, 14.95, 6.0)],
            Some(18_000.0),
        );
        let f_sat_w = evaluate_voigt_transition_flux(
            w_line.lambda_rest_a,
            w_line.f_osc,
            w_line.gamma_s,
            &vel,
            &[(0.0, 14.95, 6.0)],
            Some(18_000.0),
        );
        let aod_sat = compute_aod_profile(&AodRequest {
            strong: AodTransitionInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                vel_kms: vel.clone(),
                flux: f_sat_s,
                flux_err: vec![0.02; n],
            },
            weak: Some(AodTransitionInput {
                line_id: Some("OVI_1038".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                vel_kms: vel,
                flux: f_sat_w,
                flux_err: vec![0.02; n],
            }),
            v_min_kms: Some(-80.0),
            v_max_kms: Some(80.0),
        })
        .unwrap();
        assert!(
            aod_sat.hidden_saturation,
            "saturated unresolved COS doublet MUST trigger hidden_saturation (excess={:?})",
            aod_sat.saturation_excess_dex
        );
        assert!(aod_sat.saturation_excess_dex.unwrap_or(0.0) > 0.10);
    }

    #[test]
    fn test_parse_ascii_csv_fits_and_continuum_spline() {
        // 1. ASCII CSV with tilted unnormalized continuum
        let mut csv = String::from("# OBJECT: Test-QSO\n# ION: OVI_1032\nvel,flux,err\n");
        for i in 0..41 {
            let v = -200.0 + 10.0 * (i as f64);
            let cont = 10.0 + 0.01 * v;
            let abs = (-0.8 * (-(v / 25.0).powi(2)).exp()).exp();
            csv.push_str(&format!("{v:.2},{:.5},0.25\n", cont * abs));
        }
        let nodes = vec![
            ContinuumNode { x: -200.0, y: 8.0 },
            ContinuumNode { x: 0.0, y: 10.0 },
            ContinuumNode { x: 200.0, y: 12.0 },
        ];
        let parsed = parse_ascii_spectrum(&csv, Some("test.csv"), None, None, Some(&nodes)).unwrap();
        assert_eq!(parsed.vel_kms.len(), 41);
        assert!((parsed.flux_norm[0] - 1.0).abs() < 0.01);
        assert!((parsed.flux_norm[40] - 1.0).abs() < 0.01);
        assert!((parsed.flux_norm[20] - (-0.8_f64).exp()).abs() < 0.01);

        // 2. Round-trip 1D FITS spectrum written by fits_writer
        let vel: Vec<f64> = (0..61).map(|i| -150.0 + 5.0 * (i as f64)).collect();
        let flux: Vec<f64> = vel
            .iter()
            .map(|&v| (-0.7 * (-(v / 20.0).powi(2)).exp()).exp())
            .collect();
        let err = vec![0.03; 61];
        let tau: Vec<f64> = flux.iter().map(|&f| -f.ln()).collect();
        let meta = SpectrumExportMeta {
            object: "FITS-Test-QSO".into(),
            ion: "OVI_1032".into(),
            lambda_rest_a: 1031.9261,
            redshift: 0.15,
            resolving_power: 18_000.0,
            snr: 30.0,
            b_turb_kms: None,
            estimator: String::new(),
            cold_phase: String::new(),
            lsf: String::new(),
        };
        let fits_bytes = write_spectrum_fits_1d(&vel, &flux, &err, &tau, &meta).unwrap();
        let parsed_fits =
            parse_observed_spectrum(&fits_bytes, Some("test.fits"), None, None, None).unwrap();
        assert_eq!(parsed_fits.vel_kms.len(), 61);
        assert_eq!(parsed_fits.object_name, "FITS-Test-QSO");
        assert!((parsed_fits.flux_norm[30] - flux[30]).abs() < 1e-4);
    }

    #[test]
    fn test_lm_stalled_fit_returns_converged_false() {
        // Observed flux is uniformly above continuum (1.05 > 1.0) while the single
        // free component starts at the lower bound LOG_N_MIN. Any positive step in
        // logN deepens absorption (increasing chi2), while any negative step clamps
        // back to LOG_N_MIN (cand_chi2 == chi2). The LM damping factor therefore
        // saturates at lambda >= 1e9 with accepted == false and must report
        // converged == false rather than silently marking the stalled fit converged.
        let n = 81usize;
        let vel: Vec<f64> = (0..n).map(|i| -160.0 + 4.0 * (i as f64)).collect();
        let flux = vec![1.05; n];
        let flux_err = vec![0.02; n];

        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("CIV_1548".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vel,
                flux,
                flux_err,
                resolving_power: Some(18_000.0),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(18_000.0),
            lsf: None,
            redshift: None,
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 0.0,
                log10_n_cm2: LOG_N_MIN,
                b_kms: 20.0,
                fixed: false,
                fix_v: true,
                fix_log_n: false,
                fix_b: true,
                tie_v_to: None,
                tie_b_to: None,
            }],
            max_iterations: Some(40),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("Stalled-LM".into()),
        };

        let res = fit_voigt_lm(&req).unwrap();
        assert!(
            !res.converged,
            "stalled LM fit with saturated damping (lambda >= 1e9) must return converged = false"
        );
        assert!(
            res.iterations < 40,
            "expected early exit via lambda >= 1e9 stall guard before max_iterations=40, got {}",
            res.iterations
        );
    }

    #[test]
    fn test_lm_log10_n_total_err_includes_off_diagonal_covariance() {
        // Two heavily blended CIV 1548 components separated by less than their Doppler
        // width (dv = 10 km/s < b = 20 km/s). Their fitted column densities are strongly
        // anti-correlated (Cov(logN_0, logN_1) < 0), so full covariance propagation
        // must yield a strictly smaller total column uncertainty than the diagonal-only
        // quadrature sum and match sum_{i,j} Cov(N_i, N_j) to machine precision.
        let line = lookup_line("CIV_1548").unwrap();
        let n = 201usize;
        let vel: Vec<f64> = (0..n).map(|i| -200.0 + 2.0 * (i as f64)).collect();
        let r = 18_000.0;
        let snr = 35.0;
        let truth = [(-5.0, 13.70, 20.0), (5.0, 13.70, 20.0)];

        let clean = evaluate_voigt_transition_flux(
            line.lambda_rest_a,
            line.f_osc,
            line.gamma_s,
            &vel,
            &truth,
            Some(r),
        );
        let (flux, flux_err) = apply_photon_noise(&clean, snr, 421_1548);

        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("CIV_1548".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vel,
                flux,
                flux_err,
                resolving_power: Some(r),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(r),
            lsf: None,
            redshift: None,
            initial_components: vec![
                VoigtComponentGuess {
                    v_center_kms: -5.0,
                    log10_n_cm2: 13.65,
                    b_kms: 20.0,
                    fixed: false,
                    fix_v: true,
                    fix_log_n: false,
                    fix_b: true,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 5.0,
                    log10_n_cm2: 13.75,
                    b_kms: 20.0,
                    fixed: false,
                    fix_v: true,
                    fix_log_n: false,
                    fix_b: true,
                    tie_v_to: None,
                    tie_b_to: None,
                },
            ],
            max_iterations: Some(80),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("Blended-Cov-CIV".into()),
        };

        let res = fit_voigt_lm(&req).unwrap();
        assert!(res.converged, "blended 2-component LM fit should converge");
        assert_eq!(res.n_free_params, 2);
        assert_eq!(res.covariance.len(), 2);

        let cov_00 = res.covariance[0][0];
        let cov_11 = res.covariance[1][1];
        let cov_01 = res.covariance[0][1];
        let cov_10 = res.covariance[1][0];
        assert!(
            cov_01 < 0.0 && cov_10 < 0.0,
            "blended components must have negative off-diagonal Cov(logN_0, logN_1), got {cov_01}"
        );
        let rho = cov_01 / (cov_00 * cov_11).sqrt();
        assert!(
            rho < -0.5,
            "expected strong anti-correlation (rho < -0.5) for blended components, got rho={rho:.4}"
        );

        let ln10 = 10.0_f64.ln();
        let n0 = 10.0_f64.powf(res.components[0].log10_n_cm2);
        let n1 = 10.0_f64.powf(res.components[1].log10_n_cm2);
        let n_tot = n0 + n1;

        // Full error propagation: sigma^2(N_tot) = sum_{i,j} Cov(N_i, N_j)
        let var_n_full =
            (ln10 * ln10) * (n0 * n0 * cov_00 + n1 * n1 * cov_11 + n0 * n1 * (cov_01 + cov_10));
        let expected_err_full = var_n_full.max(0.0).sqrt() / (n_tot * ln10);

        // Diagonal-only (buggy) quadrature sum for comparison
        let var_n_diag = (ln10 * ln10) * (n0 * n0 * cov_00 + n1 * n1 * cov_11);
        let diag_only_err = var_n_diag.sqrt() / (n_tot * ln10);

        assert!(
            (res.log10_n_total_err - expected_err_full).abs() < 1e-12,
            "log10_n_total_err ({:.12}) must match full covariance propagation ({:.12})",
            res.log10_n_total_err,
            expected_err_full
        );
        assert!(
            res.log10_n_total_err < diag_only_err * 0.75,
            "off-diagonal anti-correlation must substantially reduce log10_n_total_err ({:.6}) below diagonal-only quadrature ({:.6})",
            res.log10_n_total_err,
            diag_only_err
        );
    }

    #[test]
    fn test_lm_cos_lsf_recovery_beats_gaussian_mismatch() {
        // Issue #446: Synthesize HST/COS G130M O VI 1032 + H I Ly-alpha 1216 absorption profiles
        // with the exact tabulated CosLsf::CosG130mLp4 kernel (which has broad non-Gaussian
        // scattering wings) and verify that fit_voigt_lm with lsf = Some(CosG130mLp4) recovers
        // (log10 N, b, v0) tightly and dramatically outperforms a mismatched Gaussian LSF
        // (R = 15_000, matching the ~20 km/s core FWHM) or no LSF.
        let cos = CosLsf::CosG130mLp4;
        let n = 251usize;
        let vel: Vec<f64> = (0..n).map(|i| -250.0 + 2.0 * (i as f64)).collect();
        let snr = 60.0;

        let cases = [
            ("OVI_1032", (15.0, 14.35, 16.0), (12.0, 14.10, 22.0), 446_1032u64),
            ("HI_1216", (-18.0, 13.80, 20.0), (-14.0, 13.55, 26.0), 446_1216u64),
        ];

        for (line_id, truth, guess, seed) in cases {
            let line = lookup_line(line_id).unwrap();
            // O VI 1032 requires z > 0.10 to fall inside COS G130M LP4 (1134 - 1430 A).
            let z_abs = if line.lambda_rest_a < 1134.0 { 0.2 } else { 0.0 };
            let clean = evaluate_voigt_transition_flux_with_lsf_at_z(
                line.lambda_rest_a,
                line.f_osc,
                line.gamma_s,
                &vel,
                &[truth],
                None,
                Some(cos),
                z_abs,
            );
            let (flux_obs, flux_err) = apply_photon_noise(&clean, snr, seed);

            let make_req = |r: Option<f64>, lsf: Option<CosLsf>| VoigtLmRequest {
                transitions: vec![TransitionSpectrumInput {
                    line_id: Some(line_id.into()),
                    label: None,
                    lambda_rest_a: None,
                    f_osc: None,
                    gamma_s: None,
                    vel_kms: vel.clone(),
                    flux: flux_obs.clone(),
                    flux_err: flux_err.clone(),
                    resolving_power: None,
                    lsf: None,
                    redshift: Some(z_abs),
                }],
                resolving_power: r,
                lsf,
                redshift: Some(z_abs),
                initial_components: vec![VoigtComponentGuess {
                    v_center_kms: guess.0,
                    log10_n_cm2: guess.1,
                    b_kms: guess.2,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                }],
                max_iterations: Some(80),
                v_fit_min_kms: None,
                v_fit_max_kms: None,
                object_name: Some(format!("COS-G130M-{line_id}")),
            };

            let fit_cos = fit_voigt_lm(&make_req(Some(15_000.0), Some(cos))).unwrap();
            let fit_cos_no_r = fit_voigt_lm(&make_req(None, Some(cos))).unwrap();
            let fit_gauss = fit_voigt_lm(&make_req(Some(15_000.0), None)).unwrap();
            let fit_none = fit_voigt_lm(&make_req(None, None)).unwrap();

            assert!(fit_cos.converged, "{line_id}: COS LM fit did not converge");
            assert_eq!(fit_cos.lsf, Some(cos));
            // CosLsf replaces Gaussian R, so passing R=15_000 vs R=None must give identical chi2
            assert!(
                (fit_cos.chi2_red - fit_cos_no_r.chi2_red).abs() < 1e-12,
                "{line_id}: COS fit with R=15k ({}) != COS fit with R=None ({})",
                fit_cos.chi2_red,
                fit_cos_no_r.chi2_red
            );

            let c = &fit_cos.components[0];
            let dv0 = (c.v_center_kms - truth.0).abs();
            let dlogn = (c.log10_n_cm2 - truth.1).abs();
            let db = (c.b_kms - truth.2).abs();
            assert!(dv0 < 0.5, "{line_id}: |dv0|={dv0:.3} >= 0.5 km/s");
            assert!(dlogn < 0.03, "{line_id}: |dlogN|={dlogn:.4} >= 0.03 dex");
            assert!(db < 1.0, "{line_id}: |db|={db:.3} >= 1.0 km/s");
            assert!(
                (fit_cos.chi2_red - 1.0).abs() < 0.35,
                "{line_id}: COS chi2_red={:.3} not near 1.0",
                fit_cos.chi2_red
            );

            let db_gauss = (fit_gauss.components[0].b_kms - truth.2).abs();
            let db_none = (fit_none.components[0].b_kms - truth.2).abs();
            assert!(
                fit_cos.chi2_red < fit_gauss.chi2_red * 0.85
                    && fit_gauss.chi2 - fit_cos.chi2 > 50.0,
                "{line_id}: COS chi2_red ({:.3}, chi2={:.1}) must be significantly tighter than Gaussian mismatch ({:.3}, chi2={:.1})",
                fit_cos.chi2_red,
                fit_cos.chi2,
                fit_gauss.chi2_red,
                fit_gauss.chi2
            );
            assert!(
                fit_cos.chi2_red < fit_none.chi2_red * 0.78
                    && fit_none.chi2 - fit_cos.chi2 > 80.0,
                "{line_id}: COS chi2_red ({:.3}, chi2={:.1}) must be significantly tighter than no-LSF ({:.3}, chi2={:.1})",
                fit_cos.chi2_red,
                fit_cos.chi2,
                fit_none.chi2_red,
                fit_none.chi2
            );
            assert!(
                db < db_gauss * 0.5 && db < db_none * 0.25,
                "{line_id}: COS |db|={db:.2} must strongly beat Gaussian ({db_gauss:.2}) and no-LSF ({db_none:.2})"
            );
        }
    }

    // The model evaluated the plain way, without reuse: the reference for the tests below.
    fn eval_single_component_tau_into(
        tr: &ResolvedTransition,
        c: CompState,
        lambda_cm: f64,
        coeff_tau: f64,
        u_buf: &mut [f64],
        h_buf: &mut [f64],
        tau_out: &mut [f64],
    ) {
        let n_m = tr.vel_model.len();
        let b_kms = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
        let (x0, inv_b) = line_in_frequency(c.v, b_kms);
        let inv_b_cms = 1.0 / b_kms * 1e-5;
        let n_col = 10.0_f64.powf(c.log_n.clamp(LOG_N_MIN, LOG_N_MAX));
        let a_damp = (tr.gamma_s * lambda_cm * (0.25 * std::f64::consts::FRAC_1_PI)) * inv_b_cms;
        let tau_0 = coeff_tau * n_col * inv_b_cms;
        let win = tr.window(c.v, b_kms, a_damp, tau_0);
        let n_w = win.len();
        for (u, &x) in u_buf.iter_mut().zip(&tr.offset_model[win.clone()]) {
            *u = (x - x0) * inv_b;
        }
        voigt_profile_slice(&u_buf[..n_w], a_damp, &mut h_buf[..n_w]);
        tau_out[..win.start].fill(0.0);
        tau_out[win.end..n_m].fill(0.0);
        for (t, &h) in tau_out[win].iter_mut().zip(h_buf.iter()) {
            *t = tau_0 * h;
        }
    }

    fn add_single_component_tau_into(
        tr: &ResolvedTransition,
        c: CompState,
        lambda_cm: f64,
        coeff_tau: f64,
        u_buf: &mut [f64],
        h_buf: &mut [f64],
        tau_acc: &mut [f64],
    ) -> std::ops::Range<usize> {
        let b_kms = c.b.clamp(B_KMS_MIN, B_KMS_MAX);
        let (x0, inv_b) = line_in_frequency(c.v, b_kms);
        let inv_b_cms = 1.0 / b_kms * 1e-5;
        let n_col = 10.0_f64.powf(c.log_n.clamp(LOG_N_MIN, LOG_N_MAX));
        let a_damp = (tr.gamma_s * lambda_cm * (0.25 * std::f64::consts::FRAC_1_PI)) * inv_b_cms;
        let tau_0 = coeff_tau * n_col * inv_b_cms;
        let win = tr.window(c.v, b_kms, a_damp, tau_0);
        let n_w = win.len();
        for (u, &x) in u_buf.iter_mut().zip(&tr.offset_model[win.clone()]) {
            *u = (x - x0) * inv_b;
        }
        voigt_profile_slice(&u_buf[..n_w], a_damp, &mut h_buf[..n_w]);
        for (t, &h) in tau_acc[win.clone()].iter_mut().zip(h_buf.iter()) {
            *t += tau_0 * h;
        }
        win
    }

    fn eval_transition_model_into(
        tr: &ResolvedTransition,
        comps: &[CompState],
        u_buf: &mut [f64],
        h_buf: &mut [f64],
        tau_buf: &mut [f64],
        flux_buf: &mut [f64],
        out_buf: &mut [f64],
    ) {
        let n = tr.vel_kms.len();
        let n_m = tr.vel_model.len();
        tau_buf[..n_m].fill(0.0);
        let lambda_cm = tr.lambda_rest_a * 1e-8;
        let coeff_tau = SQRT_PI_E2_OVER_MEC * tr.f_osc * lambda_cm;

        for &c in comps {
            add_single_component_tau_into(tr, c, lambda_cm, coeff_tau, u_buf, h_buf, tau_buf);
        }

        for i in 0..n_m {
            flux_buf[i] = (-tau_buf[i].min(500.0)).exp();
        }
        tr.lsf_plan.convolve_padded_into(bin_subpixels(&mut flux_buf[..n_m], tr.sub), &mut out_buf[..n]);
    }

    #[test]
    fn test_cached_jacobian_and_linear_lsf_match_uncached_reference_below_1e12() {
        // Multi-component (K=4), joint doublet (Si IV 1394 + 1403, covered by COS G130M)
        // with velocity/b ties and Gaussian / tabulated COS LSF
        let vel: Vec<f64> = (-200..=200).map(|i| i as f64 * 1.5).collect();
        let tr_defs = [
            ("SiIV_1394", 1393.7550, 0.513, 8.80e8),
            ("SiIV_1403", 1402.7700, 0.254, 8.63e8),
        ];
        let true_comps = [
            (-55.0, 13.5, 18.0),
            (-10.0, 13.9, 24.0),
            (35.0, 13.3, 15.0),
            (85.0, 13.6, 24.0),
        ];

        for lsf_opt in [None, Some(CosLsf::CosG130mLp4)] {
            let r_opt = if lsf_opt.is_some() { None } else { Some(20_000.0) };
            let mut transitions = Vec::new();
            for &(id, lam, f_osc, gamma) in &tr_defs {
                let clean = evaluate_voigt_transition_flux_with_lsf(
                    lam,
                    f_osc,
                    gamma,
                    &vel,
                    &true_comps,
                    r_opt,
                    lsf_opt,
                );
                let input = TransitionSpectrumInput {
                    line_id: Some(id.into()),
                    label: None,
                    lambda_rest_a: Some(lam),
                    f_osc: Some(f_osc),
                    gamma_s: Some(gamma),
                    vel_kms: vel.clone(),
                    flux: clean,
                    flux_err: vec![0.02; vel.len()],
                    resolving_power: r_opt,
                    lsf: lsf_opt,
                    redshift: None,
                };
                transitions.push(resolve_transition(&input, r_opt, lsf_opt, None, None, None).unwrap());
            }

            let guesses = vec![
                VoigtComponentGuess {
                    v_center_kms: -52.0,
                    log10_n_cm2: 13.4,
                    b_kms: 19.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: -12.0,
                    log10_n_cm2: 13.8,
                    b_kms: 22.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 32.0,
                    log10_n_cm2: 13.2,
                    b_kms: 15.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: true,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 82.0,
                    log10_n_cm2: 13.5,
                    b_kms: 22.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: Some(1), // tied b to component 1
                },
            ];

            let v_lo = vel[0] - V_BOUND_MARGIN_KMS;
            let v_hi = vel[vel.len() - 1] + V_BOUND_MARGIN_KMS;
            let mut slots = Vec::new();
            for (i, g) in guesses.iter().enumerate() {
                if !g.fixed && !g.fix_v && g.tie_v_to.is_none() {
                    slots.push(ParamSlot::V(i));
                }
                if !g.fixed && !g.fix_log_n {
                    slots.push(ParamSlot::LogN(i));
                }
                if !g.fixed && !g.fix_b && g.tie_b_to.is_none() {
                    slots.push(ParamSlot::B(i));
                }
            }
            let mut c_state: Vec<CompState> = guesses
                .iter()
                .map(|g| CompState {
                    v: g.v_center_kms,
                    log_n: g.log10_n_cm2,
                    b: g.b_kms,
                })
                .collect();
            apply_ties(&mut c_state, &guesses);

            let max_pix = transitions
                .iter()
                .map(|t| t.vel_model.len())
                .max()
                .unwrap_or(vel.len());
            let n_data: usize = transitions
                .iter()
                .map(|t| t.mask.iter().filter(|&&m| m).count())
                .sum();
            let mut u = vec![0.0_f64; max_pix];
            let mut h = vec![0.0_f64; max_pix];
            let mut tau_p = vec![0.0_f64; max_pix];
            let mut tau_m = vec![0.0_f64; max_pix];
            let mut flux_b = vec![0.0_f64; max_pix];
            let mut m_p = vec![0.0_f64; max_pix];
            let mut m_m = vec![0.0_f64; max_pix];

            // Reference naive uncached Jacobian (2 full model evals + 2 LSF convolutions per param)
            let mut jac_ref = vec![vec![0.0_f64; n_data]; slots.len()];
            let mut c_plus = c_state.clone();
            let mut c_minus = c_state.clone();
            for (p, &slot) in slots.iter().enumerate() {
                c_plus.copy_from_slice(&c_state);
                c_minus.copy_from_slice(&c_state);
                let step = match slot {
                    ParamSlot::V(idx) => {
                        c_plus[idx].v = (c_state[idx].v + 0.05).min(v_hi);
                        c_minus[idx].v = (c_state[idx].v - 0.05).max(v_lo);
                        apply_ties(&mut c_plus, &guesses);
                        apply_ties(&mut c_minus, &guesses);
                        c_plus[idx].v - c_minus[idx].v
                    }
                    ParamSlot::LogN(idx) => {
                        c_plus[idx].log_n = (c_state[idx].log_n + 1.5e-3).min(LOG_N_MAX);
                        c_minus[idx].log_n = (c_state[idx].log_n - 1.5e-3).max(LOG_N_MIN);
                        c_plus[idx].log_n - c_minus[idx].log_n
                    }
                    ParamSlot::B(idx) => {
                        let hs = (0.005 * c_state[idx].b).clamp(0.02, 0.25);
                        c_plus[idx].b = (c_state[idx].b + hs).min(B_KMS_MAX);
                        c_minus[idx].b = (c_state[idx].b - hs).max(B_KMS_MIN);
                        apply_ties(&mut c_plus, &guesses);
                        apply_ties(&mut c_minus, &guesses);
                        c_plus[idx].b - c_minus[idx].b
                    }
                };
                let inv_step = 1.0 / step;
                let mut d_idx = 0usize;
                for tr in &transitions {
                    let n_tr = tr.vel_kms.len();
                    eval_transition_model_into(tr, &c_plus, &mut u, &mut h, &mut tau_p, &mut flux_b, &mut m_p[..n_tr]);
                    eval_transition_model_into(tr, &c_minus, &mut u, &mut h, &mut tau_p, &mut flux_b, &mut m_m[..n_tr]);
                    for i in 0..n_tr {
                        if tr.mask[i] {
                            jac_ref[p][d_idx] = (m_p[i] - m_m[i]) * inv_step / tr.flux_err[i];
                            d_idx += 1;
                        }
                    }
                }
            }

            // Cached + single linear LSF Jacobian (same algorithm as fit_voigt_lm)
            let mut jac_opt = vec![vec![0.0_f64; n_data]; slots.len()];
            let mut comp_taus = vec![vec![0.0_f64; max_pix]; c_state.len()];
            let mut d_offset = 0usize;
            for tr in &transitions {
                let n_tr = tr.vel_kms.len();
                let n_m = tr.vel_model.len();
                let n_tr_masked = tr.mask.iter().filter(|&&m| m).count();
                let lambda_cm = tr.lambda_rest_a * 1e-8;
                let coeff_tau = SQRT_PI_E2_OVER_MEC * tr.f_osc * lambda_cm;
                for (ci, &c) in c_state.iter().enumerate() {
                    eval_single_component_tau_into(tr, c, lambda_cm, coeff_tau, &mut u, &mut h, &mut comp_taus[ci][..n_m]);
                }
                for (p, &slot) in slots.iter().enumerate() {
                    c_plus.copy_from_slice(&c_state);
                    c_minus.copy_from_slice(&c_state);
                    let step = match slot {
                        ParamSlot::V(idx) => {
                            c_plus[idx].v = (c_state[idx].v + 0.05).min(v_hi);
                            c_minus[idx].v = (c_state[idx].v - 0.05).max(v_lo);
                            apply_ties(&mut c_plus, &guesses);
                            apply_ties(&mut c_minus, &guesses);
                            c_plus[idx].v - c_minus[idx].v
                        }
                        ParamSlot::LogN(idx) => {
                            c_plus[idx].log_n = (c_state[idx].log_n + 1.5e-3).min(LOG_N_MAX);
                            c_minus[idx].log_n = (c_state[idx].log_n - 1.5e-3).max(LOG_N_MIN);
                            c_plus[idx].log_n - c_minus[idx].log_n
                        }
                        ParamSlot::B(idx) => {
                            let hs = (0.005 * c_state[idx].b).clamp(0.02, 0.25);
                            c_plus[idx].b = (c_state[idx].b + hs).min(B_KMS_MAX);
                            c_minus[idx].b = (c_state[idx].b - hs).max(B_KMS_MIN);
                            apply_ties(&mut c_plus, &guesses);
                            apply_ties(&mut c_minus, &guesses);
                            c_plus[idx].b - c_minus[idx].b
                        }
                    };
                    let inv_step = 1.0 / step;
                    tau_p[..n_m].fill(0.0);
                    match slot {
                        ParamSlot::LogN(idx) => {
                            for (ci, ct) in comp_taus.iter().enumerate() {
                                if ci != idx {
                                    for i in 0..n_m {
                                        tau_p[i] += ct[i];
                                    }
                                }
                            }
                            let base_n = 10.0_f64.powf(c_state[idx].log_n.clamp(LOG_N_MIN, LOG_N_MAX));
                            let sp = 10.0_f64.powf(c_plus[idx].log_n.clamp(LOG_N_MIN, LOG_N_MAX)) / base_n;
                            let sm = 10.0_f64.powf(c_minus[idx].log_n.clamp(LOG_N_MIN, LOG_N_MAX)) / base_n;
                            for i in 0..n_m {
                                let base = tau_p[i];
                                tau_p[i] = base + comp_taus[idx][i] * sp;
                                tau_m[i] = base + comp_taus[idx][i] * sm;
                            }
                        }
                        ParamSlot::V(_) | ParamSlot::B(_) => {
                            for (ci, ct) in comp_taus.iter().enumerate() {
                                if c_plus[ci].v == c_state[ci].v && c_plus[ci].b == c_state[ci].b && c_minus[ci].v == c_state[ci].v && c_minus[ci].b == c_state[ci].b {
                                    for i in 0..n_m {
                                        tau_p[i] += ct[i];
                                    }
                                }
                            }
                            tau_m[..n_m].copy_from_slice(&tau_p[..n_m]);
                            for ci in 0..c_state.len() {
                                if c_plus[ci].v != c_state[ci].v || c_plus[ci].b != c_state[ci].b || c_minus[ci].v != c_state[ci].v || c_minus[ci].b != c_state[ci].b {
                                    add_single_component_tau_into(tr, c_plus[ci], lambda_cm, coeff_tau, &mut u, &mut h, &mut tau_p[..n_m]);
                                    add_single_component_tau_into(tr, c_minus[ci], lambda_cm, coeff_tau, &mut u, &mut h, &mut tau_m[..n_m]);
                                }
                            }
                        }
                    }
                    for i in 0..n_m {
                        flux_b[i] = (-tau_p[i].min(500.0)).exp() - (-tau_m[i].min(500.0)).exp();
                    }
                    tr.lsf_plan.convolve_padded_into(&flux_b[..n_m], &mut m_p[..n_tr]);
                    let mut d_idx = d_offset;
                    for i in 0..n_tr {
                        if tr.mask[i] {
                            jac_opt[p][d_idx] = m_p[i] * inv_step / tr.flux_err[i];
                            d_idx += 1;
                        }
                    }
                }
                d_offset += n_tr_masked;
            }

            let mut max_rel_diff = 0.0_f64;
            let mut max_abs_diff = 0.0_f64;
            for p in 0..slots.len() {
                let row_scale = jac_ref[p]
                    .iter()
                    .map(|v| v.abs())
                    .fold(1.0_f64, f64::max);
                for d in 0..n_data {
                    let diff = (jac_opt[p][d] - jac_ref[p][d]).abs();
                    max_abs_diff = max_abs_diff.max(diff);
                    max_rel_diff = max_rel_diff.max(diff / row_scale);
                }
            }
            assert!(
                max_rel_diff < 5e-12,
                "lsf={lsf_opt:?}: cached/linear-LSF Jacobian max rel diff {max_rel_diff:.3e} >= 5e-12 (max abs {max_abs_diff:.3e})"
            );

            // End-to-end LM fit converges accurately on the 4-component tied doublet
            let req = VoigtLmRequest {
                transitions: tr_defs
                    .iter()
                    .map(|&(id, lam, f_osc, gamma)| TransitionSpectrumInput {
                        line_id: Some(id.into()),
                        label: None,
                        lambda_rest_a: Some(lam),
                        f_osc: Some(f_osc),
                        gamma_s: Some(gamma),
                        vel_kms: vel.clone(),
                        flux: evaluate_voigt_transition_flux_with_lsf(
                            lam,
                            f_osc,
                            gamma,
                            &vel,
                            &true_comps,
                            r_opt,
                            lsf_opt,
                        ),
                        flux_err: vec![0.02; vel.len()],
                        resolving_power: r_opt,
                        lsf: lsf_opt,
                        redshift: None,
                    })
                    .collect(),
                resolving_power: r_opt,
                lsf: lsf_opt,
                redshift: None,
                initial_components: guesses,
                max_iterations: Some(80),
                v_fit_min_kms: None,
                v_fit_max_kms: None,
                object_name: Some("jac-equiv-test".into()),
            };
            let fit = fit_voigt_lm(&req).unwrap();
            assert!(fit.converged, "lsf={lsf_opt:?}: 4-comp tied doublet did not converge");
            assert!(fit.chi2 < 1e-6, "lsf={lsf_opt:?}: noiseless chi2={} too large", fit.chi2);
            assert!(
                (fit.components[3].b_kms - fit.components[1].b_kms).abs() < 1e-12,
                "tied b constraint broken"
            );
        }
    }

    #[test]
    fn test_finalize_parsed_spectrum_reverses_explicit_continuum_with_descending_velocity() {
        let vel_desc = vec![200.0, 100.0, 0.0, -100.0, -200.0];
        let wave_desc: Vec<f64> = vel_desc
            .iter()
            .map(|&v| 1031.9261 * (1.0 + v / C_KMS))
            .collect();
        // Distinct continuum at each pixel; normalized flux should be [0.5, 0.8, 0.2, 0.9, 1.0] in descending order
        // and therefore [1.0, 0.9, 0.2, 0.8, 0.5] after reversing to ascending velocity.
        let cont_desc = vec![2.0, 4.0, 10.0, 5.0, 8.0];
        let norm_desc = vec![0.5, 0.8, 0.2, 0.9, 1.0];
        let flux_desc: Vec<f64> = cont_desc
            .iter()
            .zip(&norm_desc)
            .map(|(c, f)| c * f)
            .collect();
        let err_desc = vec![0.1; 5];

        let parsed = finalize_parsed_spectrum(
            "test".to_string(),
            "descending-cont".to_string(),
            None,
            1031.9261,
            0.0,
            Some(20_000.0),
            "velocity",
            vel_desc,
            wave_desc,
            flux_desc,
            err_desc,
            Some(cont_desc),
            None,
        )
        .unwrap();

        assert_eq!(parsed.vel_kms, vec![-200.0, -100.0, 0.0, 100.0, 200.0]);
        assert_eq!(parsed.continuum, vec![8.0, 5.0, 10.0, 4.0, 2.0]);
        let expected_norm = [1.0, 0.9, 0.2, 0.8, 0.5];
        for (got, exp) in parsed.flux_norm.iter().zip(expected_norm.iter()) {
            assert!((got - exp).abs() < 1e-12, "got {got}, expected {exp}");
        }
    }

    #[test]
    fn test_fit_voigt_lm_tie_chains_and_cycle_detection() {
        let vel: Vec<f64> = (-60..=60).map(|i| i as f64 * 2.5).collect();
        let lam = 1031.9261;
        let f_osc = 0.1325;
        let gamma = 4.17e8;
        let true_comps = vec![
            (15.0, 13.7, 22.0),
            (15.0, 13.8, 22.0),
            (15.0, 14.0, 22.0),
        ];
        let flux = evaluate_voigt_transition_flux_with_lsf(
            lam,
            f_osc,
            gamma,
            &vel,
            &true_comps,
            Some(20_000.0),
            None,
        );
        let mk_req = |initial_components: Vec<VoigtComponentGuess>| VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux: flux.clone(),
                flux_err: vec![0.02; vel.len()],
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            initial_components,
            max_iterations: Some(60),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("tie-chain-test".into()),
        };

        // 1. Cyclic tie_v_to (0 -> 1 -> 0) returns Err
        let cyc_v = mk_req(vec![
            VoigtComponentGuess {
                v_center_kms: 10.0,
                log10_n_cm2: 13.6,
                b_kms: 20.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: Some(1),
                tie_b_to: None,
            },
            VoigtComponentGuess {
                v_center_kms: 12.0,
                log10_n_cm2: 13.9,
                b_kms: 20.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: Some(0),
                tie_b_to: None,
            },
        ]);
        let err_v = fit_voigt_lm(&cyc_v).unwrap_err();
        assert!(err_v.to_lowercase().contains("cyclic"), "unexpected err: {err_v}");

        // 2. Cyclic tie_b_to (0 -> 1 -> 2 -> 1) returns Err
        let cyc_b = mk_req(vec![
            VoigtComponentGuess {
                v_center_kms: 10.0,
                log10_n_cm2: 13.6,
                b_kms: 20.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: Some(1),
            },
            VoigtComponentGuess {
                v_center_kms: 12.0,
                log10_n_cm2: 13.8,
                b_kms: 21.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: Some(2),
            },
            VoigtComponentGuess {
                v_center_kms: 14.0,
                log10_n_cm2: 14.0,
                b_kms: 22.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: Some(1),
            },
        ]);
        let err_b = fit_voigt_lm(&cyc_b).unwrap_err();
        assert!(err_b.to_lowercase().contains("cyclic"), "unexpected err: {err_b}");

        // 3. Acyclic chain 0 -> 1 -> 2 path-compresses to 0 -> 2, 1 -> 2
        let chain = mk_req(vec![
            VoigtComponentGuess {
                v_center_kms: -30.0,
                log10_n_cm2: 13.7,
                b_kms: 10.0,
                fixed: false,
                fix_v: false,
                fix_log_n: true,
                fix_b: false,
                tie_v_to: Some(1),
                tie_b_to: Some(1),
            },
            VoigtComponentGuess {
                v_center_kms: -10.0,
                log10_n_cm2: 13.8,
                b_kms: 15.0,
                fixed: false,
                fix_v: false,
                fix_log_n: true,
                fix_b: false,
                tie_v_to: Some(2),
                tie_b_to: Some(2),
            },
            VoigtComponentGuess {
                v_center_kms: 12.0,
                log10_n_cm2: 14.0,
                b_kms: 25.0,
                fixed: false,
                fix_v: false,
                fix_log_n: true,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            },
        ]);
        let fit = fit_voigt_lm(&chain).unwrap();
        assert!(fit.converged, "chained tie fit did not converge");
        assert_eq!(fit.components[0].tie_v_to, Some(2));
        assert_eq!(fit.components[1].tie_v_to, Some(2));
        assert_eq!(fit.components[2].tie_v_to, None);
        assert_eq!(fit.components[0].tie_b_to, Some(2));
        assert_eq!(fit.components[1].tie_b_to, Some(2));
        assert_eq!(fit.components[2].tie_b_to, None);
        for i in 0..2 {
            assert!((fit.components[i].v_center_kms - fit.components[2].v_center_kms).abs() < 1e-12);
            assert!((fit.components[i].b_kms - fit.components[2].b_kms).abs() < 1e-12);
            assert_eq!(fit.components[i].v_err_kms, fit.components[2].v_err_kms);
            assert_eq!(fit.components[i].b_err_kms, fit.components[2].b_err_kms);
        }
        assert!((fit.components[2].v_center_kms - 15.0).abs() < 0.05);
        assert!((fit.components[2].b_kms - 22.0).abs() < 0.1);
    }

    #[test]
    fn test_parse_fits_1d_spectrum_skips_multibyte_image_extension() {
        fn fits_header_block(cards: &[&str]) -> Vec<u8> {
            let mut hdr = vec![b' '; FITS_BLOCK_BYTES];
            for (i, card) in cards.iter().enumerate() {
                let bytes = card.as_bytes();
                let len = bytes.len().min(80);
                hdr[i * 80..i * 80 + len].copy_from_slice(&bytes[..len]);
            }
            let end_off = cards.len() * 80;
            hdr[end_off..end_off + 3].copy_from_slice(b"END");
            hdr
        }

        let mut payload = Vec::new();
        // Primary HDU: NAXIS=0
        payload.extend_from_slice(&fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    0",
            "EXTEND  =                    T",
        ]));

        // Non-BINTABLE IMAGE extension: BITPIX=-32 (4 bytes/elem), NAXIS=1, NAXIS1=1000
        // Data is 4000 bytes -> padded to 2 * 2880 = 5760 bytes.
        // Without (|BITPIX| / 8), skipping would only advance 1000 -> 2880 bytes and miss the BINTABLE.
        payload.extend_from_slice(&fits_header_block(&[
            "XTENSION= 'IMAGE   '",
            "BITPIX  =                  -32",
            "NAXIS   =                    1",
            "NAXIS1  =                 1000",
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
        ]));
        payload.extend_from_slice(&vec![0u8; 2 * FITS_BLOCK_BYTES]);

        // BINTABLE extension with 6 rows of (VEL: 1D, FLUX: 1D) -> NAXIS1 = 16, NAXIS2 = 6
        let n_rows = 6usize;
        payload.extend_from_slice(&fits_header_block(&[
            "XTENSION= 'BINTABLE'",
            "BITPIX  =                    8",
            "NAXIS   =                    2",
            "NAXIS1  =                   16",
            "NAXIS2  =                    6",
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
            "TFIELDS =                    2",
            "TTYPE1  = 'VEL     '",
            "TFORM1  = '1D      '",
            "TTYPE2  = 'FLUX    '",
            "TFORM2  = '1D      '",
        ]));
        let mut tbl = Vec::with_capacity(FITS_BLOCK_BYTES);
        for i in 0..n_rows {
            let v = -100.0 + i as f64 * 40.0;
            let f = 0.8 + i as f64 * 0.02;
            tbl.extend_from_slice(&v.to_be_bytes());
            tbl.extend_from_slice(&f.to_be_bytes());
        }
        tbl.resize(FITS_BLOCK_BYTES, 0);
        payload.extend_from_slice(&tbl);

        let parsed = parse_fits_1d_spectrum(&payload, Some("skip-img.fits"), None, None, None)
            .expect("should skip multi-byte IMAGE extension and parse BINTABLE");
        assert_eq!(parsed.format, "fits-bintable");
        assert_eq!(parsed.vel_kms.len(), n_rows);
        assert!((parsed.vel_kms[0] - (-100.0)).abs() < 1e-12);
        assert!((parsed.vel_kms[n_rows - 1] - 100.0).abs() < 1e-12);
    }

    #[test]
    fn test_format_voigt_apj_latex_escapes_special_characters() {
        let res = VoigtLmResult {
            converged: true,
            iterations: 5,
            n_data: 12,
            n_free_params: 2,
            dof: 10,
            chi2: 10.0,
            chi2_red: 1.0,
            aic: 16.0,
            bic: 17.0,
            log10_n_total: 14.2,
            log10_n_total_err: 0.05,
            resolving_power: Some(18_000.0),
            lsf: None,
            components: vec![],
            transitions: vec![TransitionFitOutput {
                line_id: "OVI_1032".into(),
                label: "O_VI 1032 & 100%".into(),
                lambda_rest_a: 1031.9261,
                f_osc: 0.1325,
                gamma_s: 4.17e8,
                vel_kms: vec![],
                flux_obs: vec![],
                flux_err: vec![],
                model_flux: vec![],
                residuals_sigma: vec![],
                component_fluxes: vec![],
            }],
            covariance: vec![],
            apj_latex: String::new(),
            csv: String::new(),
            warnings: Vec::new(),
        };
        let tex = format_voigt_apj_latex(&res, r"TNG50_Subhalo #488530 ($10^{12}$) \input{x}");
        assert!(tex.contains(r"TNG50\_Subhalo \#488530 (\$10\textasciicircum{}\{12\}\$) \textbackslash{}input\{x\}"));
        assert!(tex.contains(r"O\_VI 1032 \& 100\%"));
    }

    fn make_fits_header_block(cards: &[&str]) -> Vec<u8> {
        let mut hdr = vec![b' '; FITS_BLOCK_BYTES];
        for (i, card) in cards.iter().enumerate() {
            let bytes = card.as_bytes();
            let len = bytes.len().min(80);
            hdr[i * 80..i * 80 + len].copy_from_slice(&bytes[..len]);
        }
        let end_off = cards.len() * 80;
        hdr[end_off..end_off + 3].copy_from_slice(b"END");
        hdr
    }

    #[test]
    fn test_parse_fits_bintable_rejects_huge_tfields_and_bounds_loops() {
        // 1. Huge TFIELDS must return Err rather than OOM aborting
        let mut huge_tfields = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    0",
        ]);
        huge_tfields.extend_from_slice(&make_fits_header_block(&[
            "XTENSION= 'BINTABLE'",
            "BITPIX  =                    8",
            "NAXIS   =                    2",
            "NAXIS1  =                    8",
            "NAXIS2  =                    1",
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
            "TFIELDS =           1000000000",
        ]));
        let err = parse_fits_1d_spectrum(&huge_tfields, None, None, None, None)
            .expect_err("huge TFIELDS must be rejected");
        assert!(err.contains("TFIELDS"), "unexpected error: {err}");

        // 2. Huge NAXIS2 / TFORM repeat must terminate immediately without hanging
        let mut huge_naxis2 = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    0",
        ]);
        huge_naxis2.extend_from_slice(&make_fits_header_block(&[
            "XTENSION= 'BINTABLE'",
            "BITPIX  =                    8",
            "NAXIS   =                    2",
            "NAXIS1  =                    8",
            "NAXIS2  =        1000000000000",
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
            "TFIELDS =                    2",
            "TTYPE1  = 'WAVE    '",
            "TFORM1  = '1E      '",
            "TTYPE2  = 'FLUX    '",
            "TFORM2  = '1E      '",
        ]));
        assert!(parse_fits_1d_spectrum(&huge_naxis2, None, None, None, None).is_err());

        // 3. Direct read_bintable_col_f64 with huge repeat / n_rows / zero stride
        let tiny = [0u8; 16];
        assert!(read_bintable_col_f64(&tiny, 8, 1_000_000_000_000, 0, 1, 'E', 4, 1.0, 0.0).len() <= 2);
        assert!(read_bintable_col_f64(&tiny, 8, 1, 0, 1_000_000_000_000, 'E', 4, 1.0, 0.0).len() <= 4);
        assert!(read_bintable_col_f64(&tiny, 0, 1_000_000_000_000, 0, 1, 'E', 4, 1.0, 0.0).is_empty());

        // 4. Primary HDU overflow dimensions must return Err cleanly
        let overflow_primary = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                  -64",
            "NAXIS   =                    2",
            "NAXIS1  =  9999999999999999999",
            "NAXIS2  =  9999999999999999999",
        ]);
        assert!(parse_fits_1d_spectrum(&overflow_primary, None, None, None, None).is_err());
    }

    #[test]
    fn test_parse_fits_no_oob_on_ttype_gt_tfields_or_truncated_primary() {
        // 1. TTYPE5 = 'WAVE' when TFIELDS = 2 must not panic with OOB
        let mut ttype_gt_tfields = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                    8",
            "NAXIS   =                    0",
        ]);
        ttype_gt_tfields.extend_from_slice(&make_fits_header_block(&[
            "XTENSION= 'BINTABLE'",
            "BITPIX  =                    8",
            "NAXIS   =                    2",
            "NAXIS1  =                    8",
            "NAXIS2  =                    6",
            "PCOUNT  =                    0",
            "GCOUNT  =                    1",
            "TFIELDS =                    2",
            "TTYPE5  = 'WAVE    '",
            "TTYPE6  = 'FLUX    '",
            "TFORM1  = '1E      '",
            "TFORM2  = '1E      '",
        ]));
        let mut tbl = vec![0u8; FITS_BLOCK_BYTES];
        for r in 0..6 {
            let v = (-50.0f32 + r as f32 * 20.0).to_be_bytes();
            let f = 0.9f32.to_be_bytes();
            tbl[r * 8..r * 8 + 4].copy_from_slice(&v);
            tbl[r * 8 + 4..r * 8 + 8].copy_from_slice(&f);
        }
        ttype_gt_tfields.extend_from_slice(&tbl);
        let parsed = parse_fits_1d_spectrum(&ttype_gt_tfields, None, None, None, None)
            .expect("should ignore TTYPE > TFIELDS without panicking");
        assert_eq!(parsed.vel_kms.len(), 6);

        // 2. Truncated primary NAXIS=1 HDU (no data block after 2880-byte header) must return Err
        let truncated_primary = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =                    1",
            "NAXIS1  =                  100",
        ]);
        let err = parse_fits_1d_spectrum(&truncated_primary, None, None, None, None)
            .expect_err("truncated primary HDU must return Err instead of panicking");
        assert!(err.contains("truncated"), "unexpected error: {err}");
    }

    #[test]
    fn test_fit_voigt_lm_rejects_non_finite_vel_caps_inputs_and_sanitizes_guesses() {
        // 1. All-NaN vel_kms must return Err instead of panicking in f64::clamp
        let nan_req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vec![f64::NAN; 10],
                flux: vec![0.8; 10],
                flux_err: vec![0.05; 10],
                resolving_power: None,
                lsf: None,
                redshift: None,
            }],
            resolving_power: None,
            lsf: None,
            redshift: None,
            initial_components: vec![],
            max_iterations: Some(5),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        assert!(fit_voigt_lm(&nan_req).is_err());

        // 2. Non-finite initial_components must be sanitized and produce finite results
        let vel: Vec<f64> = (-20..=20).map(|i| i as f64 * 5.0).collect();
        let flux = evaluate_voigt_transition_flux(
            1031.9261,
            0.1325,
            4.149e8,
            &vel,
            &[(0.0, 14.2, 20.0)],
            Some(20_000.0),
        );
        let finite_req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vel.clone(),
                flux: flux.clone(),
                flux_err: vec![0.02; vel.len()],
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: f64::NAN,
                log10_n_cm2: f64::INFINITY,
                b_kms: f64::NEG_INFINITY,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            max_iterations: Some(15),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        let res = fit_voigt_lm(&finite_req).expect("sanitized initial guess should fit cleanly");
        assert!(res.chi2.is_finite());
        assert!(res.components[0].v_center_kms.is_finite());
        assert!(res.components[0].log10_n_cm2.is_finite());
        assert!(res.components[0].b_kms.is_finite());

        // 3. Exceeding MAX_FIT_PIXELS or MAX_VOIGT_FIT_TRANSITIONS must return Err
        let too_many_pix = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: (0..=MAX_FIT_PIXELS).map(|i| i as f64).collect(),
                flux: vec![1.0; MAX_FIT_PIXELS + 1],
                flux_err: vec![0.05; MAX_FIT_PIXELS + 1],
                resolving_power: None,
                lsf: None,
                redshift: None,
            }],
            resolving_power: None,
            lsf: None,
            redshift: None,
            initial_components: vec![],
            max_iterations: Some(5),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        assert!(fit_voigt_lm(&too_many_pix).is_err());

        let base_tr = TransitionSpectrumInput {
            line_id: Some("OVI_1032".into()),
            label: None,
            lambda_rest_a: None,
            f_osc: None,
            gamma_s: None,
            vel_kms: vel,
            flux,
            flux_err: vec![0.02; 41],
            resolving_power: None,
            lsf: None,
            redshift: None,
        };
        let too_many_tr = VoigtLmRequest {
            transitions: vec![base_tr; MAX_VOIGT_FIT_TRANSITIONS + 1],
            resolving_power: None,
            lsf: None,
            redshift: None,
            initial_components: vec![],
            max_iterations: Some(5),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        assert!(fit_voigt_lm(&too_many_tr).is_err());

        // 4. Fine-grid COS LSF uses LsfPlan::CosFft and preserves the exact full kernel
        let n_fine = 4096usize;
        let dv_fine = 0.1_f64;
        let lam = 1215.67_f64;
        let lsf = crate::cos_lsf::CosLsf::CosG130mLp4;
        let plan = LsfPlan::build(n_fine, dv_fine, lam, None, Some(lsf));
        assert!(
            matches!(plan, LsfPlan::CosFft { .. }),
            "expected CosFft plan for wide COS LSF kernel on fine grid, got {plan:?}"
        );
        let flux_fine: Vec<f64> = (0..n_fine)
            .map(|i| {
                let v = (i as f64 - (n_fine as f64) * 0.5) * dv_fine;
                1.0 - 0.8 * (-0.5 * (v / 8.0).powi(2)).exp()
            })
            .collect();
        let mut plan_out = vec![0.0; n_fine];
        plan.convolve_into(&flux_fine, &mut plan_out);
        let direct_ref = lsf.convolve(&flux_fine, dv_fine, lam);
        let max_diff = plan_out
            .iter()
            .zip(&direct_ref)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 1e-12,
            "LsfPlan::CosFft must match CosLsf::convolve to machine precision (max_diff={max_diff:.3e})"
        );
    }

    #[test]
    fn test_parse_spectrum_rejects_invalid_redshift_neg_one() {
        let ascii = "wave flux err\n1215.0 0.9 0.05\n1215.5 0.6 0.05\n1216.0 0.4 0.05\n1216.5 0.7 0.05\n1217.0 0.95 0.05\n";
        for bad_z in [-1.0, -0.99, -2.5, f64::NAN, f64::INFINITY] {
            assert!(
                parse_ascii_spectrum(ascii, None, None, Some(bad_z), None).is_err(),
                "ASCII parser must reject z={bad_z}"
            );
        }

        // Primary NAXIS=1 FITS with REDSHIFT = -1.0
        let mut fits = make_fits_header_block(&[
            "SIMPLE  =                    T",
            "BITPIX  =                  -32",
            "NAXIS   =                    1",
            "NAXIS1  =                    6",
            "CRVAL1  =               1215.0",
            "CDELT1  =                  0.5",
            "REDSHIFT=                 -1.0",
        ]);
        let mut data = Vec::with_capacity(FITS_BLOCK_BYTES);
        for _ in 0..6 {
            data.extend_from_slice(&0.8f32.to_be_bytes());
        }
        data.resize(FITS_BLOCK_BYTES, 0);
        fits.extend_from_slice(&data);
        assert!(parse_fits_1d_spectrum(&fits, None, None, None, None).is_err());
    }

    #[test]
    fn voigt_lm_flat_linear_algebra_and_analytic_logn_parity() {
        // 1. Flat linear system solver & matrix inverter parity (<= 1e-12)
        let n = 4usize;
        let a_orig = vec![
            4.0, 1.0, 0.5, 0.2,
            1.0, 3.5, 0.3, 0.1,
            0.5, 0.3, 2.5, 0.4,
            0.2, 0.1, 0.4, 2.0,
        ];
        let b_orig = vec![1.5, -2.0, 3.0, 0.5];
        let mut a = a_orig.clone();
        let mut b = b_orig.clone();
        let mut x = vec![0.0; n];
        assert!(solve_linear_system_flat(n, &mut a, &mut b, &mut x));
        for i in 0..n {
            let mut ax_i = 0.0;
            for j in 0..n {
                ax_i += a_orig[i * n + j] * x[j];
            }
            assert!(
                (ax_i - b_orig[i]).abs() <= 1e-12,
                "solve_linear_system_flat residual too large at row {i}: {ax_i} vs {}",
                b_orig[i]
            );
        }
        let (inv, n_def) = invert_fisher_psd(n, &a_orig);
        assert_eq!(n_def, 0);
        for i in 0..n {
            for j in 0..n {
                let mut prod = 0.0;
                for (k, inv_row) in inv.iter().enumerate() {
                    prod += a_orig[i * n + k] * inv_row[j];
                }
                let expected = if i == j { 1.0 } else { 0.0 };
                assert!(
                    (prod - expected).abs() <= 1e-12,
                    "invert_matrix_flat error at ({i},{j}): {prod} vs {expected}"
                );
            }
        }

        // 2. Analytic LogN derivative matches central finite difference to <= 1e-10
        //    and multi-component blended Voigt LM fit converges to true parameters
        let n_pix = 121usize;
        let vel: Vec<f64> = (0..n_pix).map(|i| -120.0 + 2.0 * (i as f64)).collect();
        let true_comps = [
            VoigtComponentGuess {
                v_center_kms: -18.0,
                log10_n_cm2: 14.1,
                b_kms: 16.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            },
            VoigtComponentGuess {
                v_center_kms: 22.0,
                log10_n_cm2: 13.7,
                b_kms: 24.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            },
        ];
        let lam = 1031.9261_f64; // O VI 1032
        let f_osc = 0.1325_f64;
        let gamma = 4.17e8_f64;
        let lsf_plan = LsfPlan::build(n_pix, 2.0, lam, Some(20_000.0), None);
        let vel_model = build_padded_vel_grid(&vel, 2.0, lsf_plan.pad_radius());
        let n_m = vel_model.len();
        let tr_state = ResolvedTransition {
            line_id: "OVI_1032".to_string(),
            label: "O VI 1032".to_string(),
            vel_kms: vel.clone(),
            offset_model: offsets(&vel_model),
        vel_model,
            sub: 1,
            dv_kms: 1.0,
            flux: vec![1.0; n_pix],
            flux_err: vec![0.02; n_pix],
            mask: vec![true; n_pix],
            lambda_rest_a: lam,
            f_osc,
            gamma_s: gamma,
            lsf_plan,
            lsf_warning: None,
            reversed: false,
        };
        let comp_states = [
            CompState { v: -18.0, log_n: 14.1, b: 16.0 },
            CompState { v: 22.0, log_n: 13.7, b: 24.0 },
        ];
        let mut u = vec![0.0; n_m];
        let mut h = vec![0.0; n_m];
        let mut tau = vec![0.0; n_m];
        let mut flux = vec![0.0; n_m];
        let mut synth_flux = vec![0.0; n_pix];
        eval_transition_model_into(
            &tr_state,
            &comp_states,
            &mut u,
            &mut h,
            &mut tau,
            &mut flux,
            &mut synth_flux,
        );

        // Verify analytic dF/d(log10 N) vs high-precision central difference (h = 1e-6)
        let h_fd = 1e-6;
        let mut c_p = comp_states;
        let mut c_m = comp_states;
        c_p[0].log_n += h_fd;
        c_m[0].log_n -= h_fd;
        let mut m_p = vec![0.0; n_pix];
        let mut m_m = vec![0.0; n_pix];
        eval_transition_model_into(&tr_state, &c_p, &mut u, &mut h, &mut tau, &mut flux, &mut m_p);
        eval_transition_model_into(&tr_state, &c_m, &mut u, &mut h, &mut tau, &mut flux, &mut m_m);
        let lambda_cm = lam * 1e-8;
        let coeff_tau = SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm;
        let mut tau0 = vec![0.0; n_m];
        let mut tau1 = vec![0.0; n_m];
        eval_single_component_tau_into(&tr_state, comp_states[0], lambda_cm, coeff_tau, &mut u, &mut h, &mut tau0);
        eval_single_component_tau_into(&tr_state, comp_states[1], lambda_cm, coeff_tau, &mut u, &mut h, &mut tau1);
        let raw_deriv: Vec<f64> = (0..n_m)
            .map(|i| {
                let tt = tau0[i] + tau1[i];
                -std::f64::consts::LN_10 * tau0[i] * (-tt).exp()
            })
            .collect();
        let mut analytic_deriv = vec![0.0; n_pix];
        tr_state.lsf_plan.convolve_padded_into(&raw_deriv, &mut analytic_deriv);
        for i in 0..n_pix {
            let fd_deriv = (m_p[i] - m_m[i]) / (2.0 * h_fd);
            assert!(
                (analytic_deriv[i] - fd_deriv).abs() <= 1e-9,
                "analytic LogN derivative mismatch at pixel {i}: analytic={} vs fd={}",
                analytic_deriv[i],
                fd_deriv
            );
        }

        // Run full LM fit from perturbed initial guesses
        let perturbed_guesses = vec![
            VoigtComponentGuess {
                v_center_kms: -14.0,
                log10_n_cm2: 13.8,
                b_kms: 20.0,
                ..true_comps[0].clone()
            },
            VoigtComponentGuess {
                v_center_kms: 26.0,
                log10_n_cm2: 13.4,
                b_kms: 19.0,
                ..true_comps[1].clone()
            },
        ];
        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".to_string()),
                label: Some("O VI 1032".to_string()),
                vel_kms: vel,
                flux: synth_flux,
                flux_err: vec![0.02; n_pix],
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            initial_components: perturbed_guesses,
            max_iterations: Some(80),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        let res = fit_voigt_lm(&req).expect("2-component Voigt LM fit should succeed");
        assert!(res.converged, "expected convergence");
        assert!(res.chi2 < 1e-6, "expected near-zero chi2 on noiseless data, got {}", res.chi2);
        assert!((res.components[0].v_center_kms - (-18.0)).abs() < 1e-3);
        assert!((res.components[0].log10_n_cm2 - 14.1).abs() < 1e-3);
        assert!((res.components[0].b_kms - 16.0).abs() < 1e-3);
        assert!((res.components[1].v_center_kms - 22.0).abs() < 1e-3);
        assert!((res.components[1].log10_n_cm2 - 13.7).abs() < 1e-3);
        assert!((res.components[1].b_kms - 24.0).abs() < 1e-3);
    }

    #[test]
    fn test_fit_voigt_lm_rejects_huge_flux_and_keeps_covariance_finite() {
        let n = 40;
        let vel: Vec<f64> = (0..n).map(|i| -100.0 + i as f64 * 5.0).collect();
        let req_huge = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: None,
                f_osc: None,
                gamma_s: None,
                vel_kms: vel.clone(),
                flux: vec![1.0e160; n],
                flux_err: vec![1.0e-4; n],
                resolving_power: None,
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 0.0,
                log10_n_cm2: 14.0,
                b_kms: 25.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            resolving_power: Some(18_000.0),
            lsf: None,
            redshift: None,
            max_iterations: Some(15),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: None,
        };
        assert!(
            fit_voigt_lm(&req_huge).is_err(),
            "extreme flux (1e160) must be rejected instead of overflowing chi2/covariance to Inf/NaN"
        );

        // Large but permitted flux (1e10) must still produce strictly finite stats & covariance
        let mut req_large = req_huge;
        req_large.transitions[0].flux = vec![1.0e10; n];
        let res = fit_voigt_lm(&req_large).expect("bounded large flux should fit cleanly");
        assert!(res.chi2.is_finite());
        assert!(res.chi2_red.is_finite() && res.chi2_red > 1.0e12);
        assert!(res.aic.is_finite());
        assert!(res.bic.is_finite());
        assert!(res.log10_n_total_err.is_finite());
        assert!(res
            .covariance
            .iter()
            .flat_map(|row| row.iter())
            .all(|v| v.is_finite()));
        let json = serde_json::to_string(&res).expect("serialize VoigtLmResult");
        let _: VoigtLmResult =
            serde_json::from_str(&json).expect("round-trip deserialize VoigtLmResult");
    }

    #[test]
    fn test_lookup_line_allocation_free_parity() {
        assert_eq!(lookup_line("").map(|e| e.id), None);
        assert_eq!(lookup_line("   ").map(|e| e.id), None);
        assert_eq!(lookup_line("unknown_9999").map(|e| e.id), None);
        assert_eq!(lookup_line("CIV_1548").map(|e| e.id), Some("CIV_1548"));
        assert_eq!(lookup_line("  civ-1548 ").map(|e| e.id), Some("CIV_1548"));
        assert_eq!(lookup_line("civ 1548").map(|e| e.id), Some("CIV_1548"));
        assert_eq!(lookup_line("CIV1548").map(|e| e.id), Some("CIV_1548"));
        assert_eq!(lookup_line("O VI").map(|e| e.id), Some("OVI_1032"));
        assert_eq!(lookup_line("o_vi").map(|e| e.id), Some("OVI_1032"));
        assert_eq!(lookup_line("ovi").map(|e| e.id), Some("OVI_1032"));
        assert_eq!(lookup_line("MgII-2796").map(|e| e.id), Some("MgII_2796"));
    }

    #[test]
    fn test_parse_hdu_header_multibyte_utf8_straddling_card_boundaries_no_panic() {
        let mut block = vec![b' '; FITS_BLOCK_BYTES];
        let write_card = |blk: &mut [u8], idx: usize, bytes: &[u8]| {
            let start = idx * FITS_CARD_BYTES;
            let len = bytes.len().min(FITS_CARD_BYTES);
            blk[start..start + len].copy_from_slice(&bytes[..len]);
        };
        // Card 0: valid SIMPLE header
        write_card(&mut block, 0, b"SIMPLE  =                    T");
        // Card 1: valid UTF-8 with 2-byte 'é' (0xC3 0xA9) straddling byte 8 (bytes 7..9)
        write_card(&mut block, 1, "ABCDEFGé= 12345".as_bytes());
        // Card 2: valid UTF-8 with 2-byte 'é' (0xC3 0xA9) straddling byte 10 (bytes 9..11)
        write_card(&mut block, 2, "KEY12345=é12345".as_bytes());
        // Card 3: valid NAXIS1 card after malformed UTF-8 cards
        write_card(&mut block, 3, b"NAXIS1  =                   64");
        // Card 4: END card
        write_card(&mut block, 4, b"END");

        let hdr = parse_hdu_header(&block, 0)
            .expect("multibyte UTF-8 straddling card offsets 8/10 must not panic");
        assert_eq!(hdr.naxis1, 64);
    }

    #[test]
    fn test_a56c01_cgs_flambda_continuum_and_rms_floor() {
        // HST/COS (~1.5e-15) and JWST (~2e-19) CGS f_lambda flux-calibrated spectra must not be
        // crushed by a 1e-12 continuum floor or a 1.0 RMS floor.
        for &c0 in &[1.5e-15_f64, 2.0e-19_f64] {
            let vel: Vec<f64> = (-20..=20).map(|i| i as f64 * 10.0).collect();
            let flux: Vec<f64> = vel
                .iter()
                .map(|&v| c0 * (1.0 - 0.4 * (-0.5 * (v / 25.0).powi(2)).exp()))
                .collect();
            let err: Vec<f64> = vec![0.02 * c0; vel.len()];
            let nodes = vec![
                ContinuumNode { x: -200.0, y: c0 },
                ContinuumNode { x: 0.0, y: c0 },
                ContinuumNode { x: 200.0, y: c0 },
            ];
            let res = normalize_continuum_nodes(&vel, &flux, &err, &nodes);
            assert!(
                (res.flux_norm[0] - 1.0).abs() < 1e-6,
                "continuum edge flux_norm should be ~1.0 at c0={c0:e}, got {}",
                res.flux_norm[0]
            );
            assert!(
                (res.flux_norm[20] - 0.6).abs() < 1e-6,
                "trough flux_norm should be ~0.6 at c0={c0:e}, got {}",
                res.flux_norm[20]
            );
            let rms = estimate_flux_rms(&flux);
            assert!(
                rms > 0.0 && rms < 0.1 * c0,
                "estimate_flux_rms at c0={c0:e} must scale with flux, got {rms:e}"
            );
            let parsed = finalize_parsed_spectrum(
                "test".into(),
                "QSO".into(),
                lookup_line("OVI_1032"),
                1031.9261,
                0.0,
                Some(20000.0),
                "velocity",
                vel.clone(),
                vel.iter()
                    .map(|&v| 1031.9261 * (1.0 + v / C_KMS))
                    .collect(),
                flux.clone(),
                err.clone(),
                Some(vec![c0; vel.len()]),
                None,
            )
            .expect("finalize_parsed_spectrum should succeed");
            assert!(
                (parsed.flux_norm[0] - 1.0).abs() < 1e-6,
                "explicit continuum normalization at c0={c0:e} failed: got {}",
                parsed.flux_norm[0]
            );
        }
    }

    #[test]
    fn test_a56c06_fits_primary_naxis1_naxis2_cunit1_conversion() {
        let make_card = |text: &str| -> [u8; 80] {
            let mut c = [b' '; 80];
            let b = text.as_bytes();
            let n = b.len().min(80);
            c[..n].copy_from_slice(&b[..n]);
            c
        };
        let build_fits = |cards: &[&str], payload: &[f64]| -> Vec<u8> {
            let mut hdr = vec![b' '; FITS_BLOCK_BYTES];
            for (i, &card) in cards.iter().enumerate() {
                hdr[i * 80..(i + 1) * 80].copy_from_slice(&make_card(card));
            }
            let mut data = Vec::with_capacity(payload.len() * 8);
            for &v in payload {
                data.extend_from_slice(&v.to_be_bytes());
            }
            let rem = data.len() % FITS_BLOCK_BYTES;
            if rem != 0 {
                data.resize(data.len() + (FITS_BLOCK_BYTES - rem), 0);
            }
            let mut out = hdr;
            out.extend_from_slice(&data);
            out
        };

        // 1. NAXIS=1 with CUNIT1='nm' centered on O VI 1031.9261 A = 103.19261 nm
        let n = 41usize;
        let flux: Vec<f64> = (0..n).map(|_| 1.0).collect();
        let fits_n1 = build_fits(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -64",
                "NAXIS   =                    1",
                "NAXIS1  =                   41",
                "CTYPE1  = 'WAVE    '          ",
                "CUNIT1  = 'nm      '          ",
                "CRPIX1  =                 21.0",
                "CRVAL1  =            103.19261",
                "CDELT1  =               0.0050",
                "END",
            ],
            &flux,
        );
        let parsed1 = parse_fits_1d_spectrum(&fits_n1, Some("OVI_1032"), Some(0.0), None, None)
            .expect("NAXIS=1 nm FITS should parse");
        assert!(
            (parsed1.wave_obs_a[20] - 1031.9261).abs() < 1e-4,
            "NAXIS=1 nm -> A conversion failed: got {}",
            parsed1.wave_obs_a[20]
        );
        assert!(parsed1.vel_kms[20].abs() < 1.0);

        // 2. NAXIS=2 with CUNIT1='um' (Row 0 = wavelength in microns, Row 1 = flux)
        let mut payload2 = Vec::with_capacity(2 * n);
        for i in 0..n {
            let w_um = 0.10319261 + ((i as f64) - 20.0) * 5.0e-6;
            payload2.push(w_um);
        }
        payload2.extend_from_slice(&flux);
        let fits_n2 = build_fits(
            &[
                "SIMPLE  =                    T",
                "BITPIX  =                  -64",
                "NAXIS   =                    2",
                "NAXIS1  =                   41",
                "NAXIS2  =                    2",
                "CUNIT1  = 'um      '          ",
                "END",
            ],
            &payload2,
        );
        let parsed2 = parse_fits_1d_spectrum(&fits_n2, Some("OVI_1032"), Some(0.0), None, None)
            .expect("NAXIS=2 um FITS should parse");
        assert!(
            (parsed2.wave_obs_a[20] - 1031.9261).abs() < 1e-4,
            "NAXIS=2 um -> A conversion failed: got {}",
            parsed2.wave_obs_a[20]
        );
        assert!(parsed2.vel_kms[20].abs() < 1.0);
    }

    #[test]
    fn test_a56c07_fits_flux_unit_case_sensitive_si_prefixes() {
        assert_eq!(fits_flux_unit_to_jy("MJy"), Some(1.0e6));
        assert_eq!(fits_flux_unit_to_jy("kJy"), Some(1.0e3));
        assert_eq!(fits_flux_unit_to_jy("Jy"), Some(1.0));
        assert_eq!(fits_flux_unit_to_jy("mJy"), Some(1.0e-3));
        assert_eq!(fits_flux_unit_to_jy("uJy"), Some(1.0e-6));
        assert_eq!(fits_flux_unit_to_jy("nJy"), Some(1.0e-9));
        assert_eq!(fits_flux_unit_to_jy("megajansky"), Some(1.0e6));
        assert_eq!(fits_flux_unit_to_jy("millijansky"), Some(1.0e-3));
    }

    #[test]
    fn test_a56c08_aod_skips_masked_pixels_and_rejects_non_finite_vel() {
        let vel: Vec<f64> = (-20..=20).map(|i| i as f64 * 5.0).collect();
        let flux: Vec<f64> = vel
            .iter()
            .map(|&v| (-0.8 * (-0.5 * (v / 25.0).powi(2)).exp()).exp())
            .collect();
        let err = vec![0.02; vel.len()];

        // Reject NaN velocity
        let mut bad_vel = vel.clone();
        bad_vel[10] = f64::NAN;
        let bad_inp = AodTransitionInput {
            line_id: Some("OVI_1032".into()),
            label: None,
            lambda_rest_a: None,
            f_osc: None,
            vel_kms: bad_vel,
            flux: flux.clone(),
            flux_err: err.clone(),
        };
        assert!(compute_single_aod(&bad_inp, -80.0, 80.0).is_err());

        // Masked pixel inside [v_min, v_max] with tiny flux and MASKED_FLUX_ERR must be skipped
        let mut flux_masked = flux.clone();
        let mut err_masked = err.clone();
        flux_masked[20] = 1e-4;
        err_masked[20] = MASKED_FLUX_ERR;
        let inp_masked = AodTransitionInput {
            line_id: Some("OVI_1032".into()),
            label: None,
            lambda_rest_a: None,
            f_osc: None,
            vel_kms: vel.clone(),
            flux: flux_masked,
            flux_err: err_masked,
        };
        let prof = compute_single_aod(&inp_masked, -80.0, 80.0)
            .expect("AOD with masked pixel should succeed");
        assert!(prof.n_a_err.is_finite() && prof.n_a_err < 1.0e14);
        assert_eq!(prof.saturated_pixels, 0);
        assert!(prof.min_flux > 0.3, "masked trough must not poison min_flux: {}", prof.min_flux);
    }

    #[test]
    fn test_wave100c_voigt_fit_golden_parity() {
        // 1. Verify multi-transition Voigt LM fit with precomputed masked_pixels_per_tr & inv_b_cms
        //    recovers exact synthetic O VI doublet parameters and produces valid allocation-free LaTeX/CSV.
        let vel: Vec<f64> = (-60..=60).map(|i| i as f64 * 2.5).collect();
        let truth = [(12.0_f64, 14.25_f64, 24.0_f64), (-22.0, 13.85, 16.0)];
        let f_1032 = evaluate_voigt_transition_flux_with_lsf(
            1031.9261,
            0.1325,
            4.16e8,
            &vel,
            &truth,
            Some(20_000.0),
            None,
        );
        let f_1038 = evaluate_voigt_transition_flux_with_lsf(
            1037.6167,
            0.0658,
            4.09e8,
            &vel,
            &truth,
            Some(20_000.0),
            None,
        );
        let err = vec![0.015; vel.len()];
        let req = VoigtLmRequest {
            transitions: vec![
                TransitionSpectrumInput {
                    line_id: Some("OVI_1032".into()),
                    label: None,
                    lambda_rest_a: None,
                    f_osc: None,
                    gamma_s: None,
                    vel_kms: vel.clone(),
                    flux: f_1032.clone(),
                    flux_err: err.clone(),
                    resolving_power: None,
                    lsf: None,
                    redshift: None,
                },
                TransitionSpectrumInput {
                    line_id: Some("OVI_1038".into()),
                    label: None,
                    lambda_rest_a: None,
                    f_osc: None,
                    gamma_s: None,
                    vel_kms: vel.clone(),
                    flux: f_1038.clone(),
                    flux_err: err.clone(),
                    resolving_power: None,
                    lsf: None,
                    redshift: None,
                },
            ],
            initial_components: vec![
                VoigtComponentGuess {
                    v_center_kms: 15.0,
                    log10_n_cm2: 14.0,
                    b_kms: 20.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: -20.0,
                    log10_n_cm2: 13.7,
                    b_kms: 18.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
            ],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            max_iterations: Some(60),
            v_fit_min_kms: Some(-150.0),
            v_fit_max_kms: Some(150.0),
            object_name: None,
        };
        let res = fit_voigt_lm(&req).expect("voigt LM doublet fit");
        assert!(res.chi2_red < 1e-4, "noiseless fit chi2_red={}", res.chi2_red);
        let true_log_ntot = (10.0_f64.powf(14.25) + 10.0_f64.powf(13.85)).log10();
        assert!(
            (res.log10_n_total - true_log_ntot).abs() < 1e-4,
            "total logN mismatch: got={}, ref={true_log_ntot}",
            res.log10_n_total
        );
        let latex = format_voigt_apj_latex(&res, "QSO_J1234");
        assert!(latex.contains("\\begin{deluxetable}{cccc}"));
        assert!(latex.contains("\\end{deluxetable}"));

        // 2. Verify fused single-pass compute_single_aod matches exact analytical AOD integral.
        let aod_inp = AodTransitionInput {
            line_id: Some("OVI_1032".into()),
            label: None,
            lambda_rest_a: None,
            f_osc: None,
            vel_kms: vel.clone(),
            flux: f_1032,
            flux_err: err,
        };
        let prof = compute_single_aod(&aod_inp, -120.0, 120.0).expect("aod profile");
        let prefactor = AOD_CONST / (0.1325 * 1031.9261);
        let mut ref_na_tot = 0.0_f64;
        for i in 0..vel.len() {
            if vel[i] >= -120.0 && vel[i] <= 120.0 {
                let dv = if i == 0 {
                    (vel[1] - vel[0]).abs()
                } else if i == vel.len() - 1 {
                    (vel[vel.len() - 1] - vel[vel.len() - 2]).abs()
                } else {
                    0.5 * (vel[i + 1] - vel[i - 1]).abs()
                };
                ref_na_tot += prefactor * (-aod_inp.flux[i].max(AOD_FLUX_FLOOR).ln()) * dv;
            }
        }
        let rel = (prof.n_a_total - ref_na_tot).abs() / ref_na_tot.abs().max(1.0);
        assert!(rel <= 1e-12, "AOD parity mismatch: rel={rel:.3e}");
    }

    #[test]
    fn r13_voigt_fit_narrow_window_edge_component_recovery_cos_g130m() {
        let dv = 2.0_f64;
        let vel_wide: Vec<f64> = (-450..=450).map(|i| i as f64 * dv).collect();
        let true_v = -160.0;
        let true_log_n = 14.15;
        let true_b = 18.0;
        let lam = 1215.6701;
        let f_osc = 0.4164;
        let gamma = 6.265e8;
        let flux_wide = evaluate_voigt_transition_flux_with_lsf_at_z(
            lam,
            f_osc,
            gamma,
            &vel_wide,
            &[(true_v, true_log_n, true_b)],
            None,
            Some(CosLsf::CosG130mLp4),
            0.0,
        );
        let vel_win: Vec<f64> = vel_wide[350..=550].to_vec();
        let flux_win: Vec<f64> = flux_wide[350..=550].to_vec();
        assert!((vel_win[0] - (-200.0)).abs() < 1e-9 && (vel_win[vel_win.len() - 1] - 200.0).abs() < 1e-9);

        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("HI_1216".into()),
                label: Some("H I 1216".into()),
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel_win.clone(),
                flux: flux_win,
                flux_err: vec![0.005; vel_win.len()],
                resolving_power: None,
                lsf: Some(CosLsf::CosG130mLp4),
                redshift: None,
            }],
            resolving_power: None,
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: Some(0.0),
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: -156.0,
                log10_n_cm2: 13.9,
                b_kms: 22.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            max_iterations: Some(80),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some("EdgeCOS".into()),
        };
        let res = fit_voigt_lm(&req).expect("narrow-window edge COS fit must converge");
        let c = &res.components[0];
        assert!((c.v_center_kms - true_v).abs() < 0.2, "v_center: {}", c.v_center_kms);
        assert!((c.log10_n_cm2 - true_log_n).abs() < 0.01, "logN: {}", c.log10_n_cm2);
        assert!((c.b_kms - true_b).abs() < 0.3, "b: {}", c.b_kms);
    }

    #[test]
    fn r24_masked_flux_err_excluded_from_fit_and_preserved_across_continuum_norm() {
        let vel: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let n = vel.len();
        let lam = 1031.9261;
        let f_osc = 0.1325;
        let gamma = 4.149e8;
        let true_flux = evaluate_voigt_transition_flux(
            lam,
            f_osc,
            gamma,
            &vel,
            &[(20.0, 14.1, 18.0)],
            Some(20_000.0),
        );
        let clean_err = vec![0.02; n];

        // Inject a 15-pixel detector gap at v in [-100, -72] with flux = 0.0, err = MASKED_FLUX_ERR
        let mut gapped_flux = true_flux.clone();
        let mut gapped_err = clean_err.clone();
        let mut n_masked = 0usize;
        for i in 0..n {
            if vel[i] >= -100.0 && vel[i] <= -72.0 {
                gapped_flux[i] = 0.0;
                gapped_err[i] = MASKED_FLUX_ERR;
                n_masked += 1;
            }
        }
        assert_eq!(n_masked, 15);

        // Fit with auto-seeding (empty initial_components): must NOT seed on the detector gap,
        // and n_data / dof must exclude the 15 masked pixels.
        let req_gapped = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux: gapped_flux,
                flux_err: gapped_err,
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(80),
            object_name: None,
        };
        let res = fit_voigt_lm(&req_gapped).expect("gapped fit must succeed");
        assert_eq!(res.n_data, n - n_masked, "masked pixels must be excluded from n_data");
        assert_eq!(
            res.dof,
            (n - n_masked).saturating_sub(res.n_free_params).max(1),
            "dof must exclude masked pixels"
        );
        assert!(
            res.components.iter().all(|c| (c.v_center_kms - (-86.0)).abs() > 25.0),
            "auto_seed_components must not place a component inside the masked gap: {:?}",
            res.components
        );
        assert!(
            res.components.iter().any(|c| (c.v_center_kms - 20.0).abs() < 1.0),
            "must recover the real absorber at +20 km/s: {:?}",
            res.components
        );

        // Verify finalize_parsed_spectrum with high continuum (1e4) preserves MASKED_FLUX_ERR
        // and populates flux_err_raw, so compute_single_aod still skips masked pixels.
        let cont_level = 1.0e4_f64;
        let flux_raw: Vec<f64> = true_flux
            .iter()
            .enumerate()
            .map(|(i, &f)| if vel[i] >= -100.0 && vel[i] <= -72.0 { 0.0 } else { f * cont_level })
            .collect();
        let err_raw: Vec<f64> = (0..n)
            .map(|i| {
                if vel[i] >= -100.0 && vel[i] <= -72.0 {
                    MASKED_FLUX_ERR
                } else {
                    0.02 * cont_level
                }
            })
            .collect();
        let parsed = finalize_parsed_spectrum(
            "test".into(),
            "HighCont".into(),
            lookup_line("OVI_1032"),
            lam,
            0.0,
            Some(20_000.0),
            "velocity",
            vel.clone(),
            vel.iter().map(|&v| lam * (1.0 + v / C_KMS)).collect(),
            flux_raw,
            err_raw.clone(),
            None,
            None,
        )
        .expect("finalize_parsed_spectrum");
        assert_eq!(parsed.flux_err_raw.len(), n);
        for i in 0..n {
            if vel[i] >= -100.0 && vel[i] <= -72.0 {
                assert!(
                    parsed.flux_err[i] >= MASKED_FLUX_ERR * 0.5,
                    "masked pixel {i} was unmasked by continuum={cont_level}: err={}",
                    parsed.flux_err[i]
                );
            }
        }
        // AOD on parsed spectrum must ignore the masked gap (flux=0.0)
        let aod_gap = compute_single_aod(
            &AodTransitionInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                vel_kms: parsed.vel_kms.clone(),
                flux: parsed.flux_norm.clone(),
                flux_err: parsed.flux_err.clone(),
            },
            -120.0,
            120.0,
        )
        .expect("aod on parsed spectrum");
        assert!(
            aod_gap.saturated_pixels == 0,
            "masked gap pixels with flux=0 must not be counted as saturated in AOD: {}",
            aod_gap.saturated_pixels
        );
    }

    #[test]
    fn r24_singular_saturated_and_bound_pinned_covariance_and_tie_fix_conflict() {
        let vel: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let lam = 1031.9261;
        let f_osc = 0.1325;
        let gamma = 4.149e8;
        let flux = evaluate_voigt_transition_flux(
            lam,
            f_osc,
            gamma,
            &vel,
            &[(0.0, 14.2, 18.0)],
            Some(20_000.0),
        );
        let err = vec![0.02; vel.len()];

        // (a) Two coincident components with identical (v, b) -> singular Fisher matrix
        let req_coinc = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux: flux.clone(),
                flux_err: err.clone(),
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![
                VoigtComponentGuess {
                    v_center_kms: 0.0,
                    log10_n_cm2: 13.9,
                    b_kms: 18.0,
                    fixed: false,
                    fix_v: true,
                    fix_log_n: false,
                    fix_b: true,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 0.0,
                    log10_n_cm2: 13.9,
                    b_kms: 18.0,
                    fixed: false,
                    fix_v: true,
                    fix_log_n: false,
                    fix_b: true,
                    tie_v_to: None,
                    tie_b_to: None,
                },
            ],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(30),
            object_name: None,
        };
        let res_coinc = fit_voigt_lm(&req_coinc).expect("coincident fit must not fail");
        for c in &res_coinc.components {
            assert!(
                c.log_n_err_dex < 100.0 && c.log_n_err_dex.is_finite(),
                "coincident component must not emit ~1e6 ridge blow-up error: {}",
                c.log_n_err_dex
            );
        }
        assert!(
            res_coinc.log10_n_total_err < 100.0 && res_coinc.log10_n_total_err.is_finite(),
            "total logN err must not blow up: {}",
            res_coinc.log10_n_total_err
        );

        // (b) Out-of-window component (zero sensitivity) alongside a real component
        let req_oow = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux: flux.clone(),
                flux_err: err.clone(),
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![
                VoigtComponentGuess {
                    v_center_kms: 0.0,
                    log10_n_cm2: 14.2,
                    b_kms: 18.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
                VoigtComponentGuess {
                    v_center_kms: 260.0,
                    log10_n_cm2: 12.0,
                    b_kms: 10.0,
                    fixed: false,
                    fix_v: false,
                    fix_log_n: false,
                    fix_b: false,
                    tie_v_to: None,
                    tie_b_to: None,
                },
            ],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            v_fit_min_kms: Some(-100.0),
            v_fit_max_kms: Some(100.0),
            max_iterations: Some(30),
            object_name: None,
        };
        let res_oow = fit_voigt_lm(&req_oow).expect("out-of-window fit must succeed");
        assert!(res_oow.components[1].v_err_kms < 1e3);
        assert!(res_oow.components[1].log_n_err_dex < 1e3);
        assert!(res_oow.components[1].b_err_kms < 1e3);
        assert!(res_oow.components[0].v_err_kms > 0.0 && res_oow.components[0].v_err_kms < 5.0);

        // (c) Deeply saturated core (tau >= 500 across entire window)
        let vel_narrow: Vec<f64> = (-20..=20).map(|i| i as f64 * 1.0).collect();
        let flux_sat = evaluate_voigt_transition_flux(
            1215.6701,
            0.4164,
            6.265e8,
            &vel_narrow,
            &[(0.0, 20.5, 10.0)],
            None,
        );
        let req_sat = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("HI_1216".into()),
                label: None,
                lambda_rest_a: Some(1215.6701),
                f_osc: Some(0.4164),
                gamma_s: Some(6.265e8),
                vel_kms: vel_narrow.clone(),
                flux: flux_sat,
                flux_err: vec![0.02; vel_narrow.len()],
                resolving_power: None,
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 0.0,
                log10_n_cm2: 20.5,
                b_kms: 10.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            resolving_power: None,
            lsf: None,
            redshift: None,
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(20),
            object_name: None,
        };
        let res_sat = fit_voigt_lm(&req_sat).expect("saturated fit must succeed");
        let cs = &res_sat.components[0];
        assert!(cs.v_err_kms < 1e4 && cs.log_n_err_dex < 1e4 && cs.b_err_kms < 1e4);
        assert!(res_sat.log10_n_total_err < 1e4);

        // (d) Conflicting fixed + tie_v_to must return Err
        let mut req_conflict = req_coinc.clone();
        req_conflict.initial_components[0].fixed = true;
        req_conflict.initial_components[0].tie_v_to = Some(1);
        assert!(
            fit_voigt_lm(&req_conflict).is_err(),
            "fixed + tie_v_to must be rejected"
        );
        let mut req_conflict_b = req_coinc;
        req_conflict_b.initial_components[0].fix_b = true;
        req_conflict_b.initial_components[0].tie_b_to = Some(1);
        assert!(
            fit_voigt_lm(&req_conflict_b).is_err(),
            "fix_b + tie_b_to must be rejected"
        );

        // (e) Bound-pinned component at B_KMS_MIN / LOG_N_MIN
        let req_bound = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux: vec![1.0; vel.len()],
                flux_err: err,
                resolving_power: Some(20_000.0),
                lsf: None,
                redshift: None,
            }],
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 0.0,
                log10_n_cm2: LOG_N_MIN,
                b_kms: B_KMS_MIN,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: None,
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(20),
            object_name: None,
        };
        let res_bound = fit_voigt_lm(&req_bound).expect("bound-pinned fit must succeed");
        let cb = &res_bound.components[0];
        assert!(cb.v_err_kms.is_finite() && cb.v_err_kms < 1e5);
        assert!(cb.log_n_err_dex.is_finite() && cb.log_n_err_dex < 1e5);
        assert!(cb.b_err_kms.is_finite() && cb.b_err_kms < 1e5);
    }

    #[test]
    fn r24_max_components_k8_voigt_fit() {
        let vel: Vec<f64> = (-280..=280).map(|i| i as f64 * 1.5).collect();
        let lam = 2796.3543;
        let f_osc = 0.6155;
        let gamma = 2.625e8;
        let truth: Vec<(f64, f64, f64)> = (0..MAX_VOIGT_COMPONENTS)
            .map(|k| (-210.0 + (k as f64) * 60.0, 12.6 + (k as f64) * 0.08, 10.0 + (k as f64)))
            .collect();
        let flux = evaluate_voigt_transition_flux(lam, f_osc, gamma, &vel, &truth, Some(45_000.0));
        let guesses: Vec<VoigtComponentGuess> = truth
            .iter()
            .map(|&(v, logn, b)| VoigtComponentGuess {
                v_center_kms: v + 2.0,
                log10_n_cm2: logn - 0.1,
                b_kms: b + 1.5,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            })
            .collect();
        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("MgII_2796".into()),
                label: None,
                lambda_rest_a: Some(lam),
                f_osc: Some(f_osc),
                gamma_s: Some(gamma),
                vel_kms: vel.clone(),
                flux,
                flux_err: vec![0.01; vel.len()],
                resolving_power: Some(45_000.0),
                lsf: None,
                redshift: None,
            }],
            initial_components: guesses,
            resolving_power: Some(45_000.0),
            lsf: None,
            redshift: None,
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(80),
            object_name: None,
        };
        let res = fit_voigt_lm(&req).expect("K=8 fit must converge");
        assert_eq!(res.components.len(), MAX_VOIGT_COMPONENTS);
        assert_eq!(res.n_free_params, 3 * MAX_VOIGT_COMPONENTS);
        assert!(res.chi2_red < 1e-4, "K=8 noiseless chi2_red={}", res.chi2_red);
        for (c, &(tv, tn, tb)) in res.components.iter().zip(&truth) {
            assert!((c.v_center_kms - tv).abs() < 0.2, "v: {} vs {tv}", c.v_center_kms);
            assert!((c.log10_n_cm2 - tn).abs() < 0.02, "logN: {} vs {tn}", c.log10_n_cm2);
            assert!((c.b_kms - tb).abs() < 0.3, "b: {} vs {tb}", c.b_kms);
            assert!(c.v_err_kms.is_finite() && c.log_n_err_dex.is_finite() && c.b_err_kms.is_finite());
        }
    }

    #[test]
    fn r24_descending_velocity_grid_parity_cos_lsf_and_aod() {
        let v_asc: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let v_desc: Vec<f64> = v_asc.iter().rev().copied().collect();
        let lam_s = 1215.6701;
        let f_s = 0.4164;
        let g_s = 6.265e8;
        let lam_w = 1025.7223;
        let f_w = 0.07912;
        let g_w = 1.897e8;
        let truth = [(15.0, 14.1, 16.0)];

        // 1. evaluate_voigt_transition_flux_with_lsf_at_z parity on ascending vs descending
        let f_asc = evaluate_voigt_transition_flux_with_lsf_at_z(
            lam_s,
            f_s,
            g_s,
            &v_asc,
            &truth,
            None,
            Some(CosLsf::CosG130mLp4),
            0.05,
        );
        let f_desc = evaluate_voigt_transition_flux_with_lsf_at_z(
            lam_s,
            f_s,
            g_s,
            &v_desc,
            &truth,
            None,
            Some(CosLsf::CosG130mLp4),
            0.05,
        );
        for (i, (&a, &d)) in f_asc.iter().zip(f_desc.iter().rev()).enumerate() {
            assert!(
                (a - d).abs() < 1e-12,
                "evaluate_voigt descending mismatch at {i}: {a} vs {d}"
            );
        }

        // 2. fit_voigt_lm parity on ascending vs descending with asymmetric COS LSF
        let err = vec![0.01; v_asc.len()];
        let make_req = |v: Vec<f64>, f: Vec<f64>| VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("HI_1216".into()),
                label: None,
                lambda_rest_a: Some(lam_s),
                f_osc: Some(f_s),
                gamma_s: Some(g_s),
                vel_kms: v,
                flux: f,
                flux_err: err.clone(),
                resolving_power: None,
                lsf: Some(CosLsf::CosG130mLp4),
                redshift: Some(0.05),
            }],
            initial_components: vec![VoigtComponentGuess {
                v_center_kms: 12.0,
                log10_n_cm2: 13.8,
                b_kms: 20.0,
                fixed: false,
                fix_v: false,
                fix_log_n: false,
                fix_b: false,
                tie_v_to: None,
                tie_b_to: None,
            }],
            resolving_power: None,
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: Some(0.05),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(80),
            object_name: None,
        };
        let fit_asc = fit_voigt_lm(&make_req(v_asc.clone(), f_asc.clone())).expect("asc fit");
        let fit_desc = fit_voigt_lm(&make_req(v_desc.clone(), f_desc.clone())).expect("desc fit");
        assert!((fit_asc.components[0].v_center_kms - fit_desc.components[0].v_center_kms).abs() < 1e-9);
        assert!((fit_asc.components[0].log10_n_cm2 - fit_desc.components[0].log10_n_cm2).abs() < 1e-9);
        assert!((fit_asc.components[0].b_kms - fit_desc.components[0].b_kms).abs() < 1e-9);
        assert_eq!(fit_desc.transitions[0].vel_kms, v_desc);
        for (&a, &d) in fit_asc.transitions[0]
            .model_flux
            .iter()
            .zip(fit_desc.transitions[0].model_flux.iter().rev())
        {
            assert!((a - d).abs() < 1e-10);
        }

        // 3. compute_aod_profile with descending weak transition must match ascending
        let fw_asc = evaluate_voigt_transition_flux_with_lsf_at_z(
            lam_w,
            f_w,
            g_w,
            &v_asc,
            &truth,
            Some(20_000.0),
            None,
            0.05,
        );
        let fw_desc: Vec<f64> = fw_asc.iter().rev().copied().collect();
        let aod_asc = compute_aod_profile(&AodRequest {
            strong: AodTransitionInput {
                line_id: Some("HI_1216".into()),
                label: None,
                lambda_rest_a: Some(lam_s),
                f_osc: Some(f_s),
                vel_kms: v_asc.clone(),
                flux: f_asc.clone(),
                flux_err: err.clone(),
            },
            weak: Some(AodTransitionInput {
                line_id: Some("HI_1026".into()),
                label: None,
                lambda_rest_a: Some(lam_w),
                f_osc: Some(f_w),
                vel_kms: v_asc.clone(),
                flux: fw_asc,
                flux_err: err.clone(),
            }),
            v_min_kms: Some(-80.0),
            v_max_kms: Some(80.0),
        })
        .expect("aod asc");
        let aod_desc_weak = compute_aod_profile(&AodRequest {
            strong: AodTransitionInput {
                line_id: Some("HI_1216".into()),
                label: None,
                lambda_rest_a: Some(lam_s),
                f_osc: Some(f_s),
                vel_kms: v_asc,
                flux: f_asc,
                flux_err: err.clone(),
            },
            weak: Some(AodTransitionInput {
                line_id: Some("HI_1026".into()),
                label: None,
                lambda_rest_a: Some(lam_w),
                f_osc: Some(f_w),
                vel_kms: v_desc,
                flux: fw_desc,
                flux_err: err,
            }),
            v_min_kms: Some(-80.0),
            v_max_kms: Some(80.0),
        })
        .expect("aod desc weak");
        let d_asc = aod_asc.delta_na_v.as_ref().unwrap();
        let d_desc = aod_desc_weak.delta_na_v.as_ref().unwrap();
        for (i, (&a, &d)) in d_asc.iter().zip(d_desc.iter()).enumerate() {
            assert!((a - d).abs() < 1e-6, "delta_na_v[{i}] mismatch: {a} vs {d}");
        }
    }

    #[test]
    fn r24_format_voigt_apj_latex_reports_cos_lsf_when_resolving_power_is_none() {
        let vel: Vec<f64> = (-100..=100).map(|i| i as f64 * 2.0).collect();
        let flux = evaluate_voigt_transition_flux_with_lsf_at_z(
            1215.6701,
            0.4164,
            6.265e8,
            &vel,
            &[(0.0, 13.8, 20.0)],
            None,
            Some(CosLsf::CosG130mLp4),
            0.0,
        );
        let req = VoigtLmRequest {
            transitions: vec![TransitionSpectrumInput {
                line_id: Some("HI_1216".into()),
                label: None,
                lambda_rest_a: Some(1215.6701),
                f_osc: Some(0.4164),
                gamma_s: Some(6.265e8),
                vel_kms: vel.clone(),
                flux,
                flux_err: vec![0.02; vel.len()],
                resolving_power: None,
                lsf: Some(CosLsf::CosG130mLp4),
                redshift: Some(0.0),
            }],
            initial_components: vec![],
            resolving_power: None,
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: Some(0.0),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            max_iterations: Some(40),
            object_name: Some("COS_Target".into()),
        };
        let res = fit_voigt_lm(&req).expect("cos fit");
        assert!(
            res.apj_latex.contains("HST/COS G130M LP4 LSF"),
            "expected COS LSF label in LaTeX: {}",
            res.apj_latex
        );
        assert!(
            !res.apj_latex.contains("unconvolved"),
            "must not say unconvolved when CosLsf is active: {}",
            res.apj_latex
        );
    }
}
