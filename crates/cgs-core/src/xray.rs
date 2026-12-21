//! Pure-Rust Mock X-Ray Microcalorimeter Synthesizer.
//!
//! Synthesizes high-resolution X-ray emission spectra for next-generation microcalorimeters
//! (**XRISM Resolve 5.0 eV**, **Athena X-IFU 2.5 eV**, **LEM 2.0 eV**) and CCD comparison
//! instruments (**eROSITA 80 eV**, **Chandra ACIS 130 eV**) directly from 3D gas cells.
//!
//! Physics included:
//! - Thermal bremsstrahlung continuum $\epsilon_{\rm ff}(E) \propto n_e n_{\rm H} T^{-1/2} \bar{g}_{\rm ff} e^{-E/k_B T}$
//! - Key CGM/ICM emission line complexes (`OVII`, `OVIII`, `FeXVII`, `FeXXV`, `FeXXVI`) with exact
//!   fine-structure multiplet energies (`r/i/f`, `w/x/y/z`, `Lyα1/2`, `3C/3D/3G`)
//! - Per-cell Doppler shift $E_i = E_0 (1 - v_{\rm los,i}/c) / (1+z)$ and total Gaussian width
//!   $\sigma_E = \sqrt{\sigma_{\rm th}^2 + \sigma_{\rm LSF}^2}$
//! - Automatic moment-initialized + Levenberg-Marquardt multiplet deconvolution recovering bulk
//!   velocity $v_{\rm bulk}$ and non-thermal turbulent dispersion $\sigma_{\rm turb}$, alongside
//!   exact Mazzotta+04 spectroscopic-like temperature $T_{\rm sl}$, mass/emission-weighted $T_{\rm mw}$,
//!   and integrated soft ($0.5\text{–}2\,\mathrm{keV}$) & hard ($2\text{–}10\,\mathrm{keV}$) luminosities.

use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

/// Speed of light [km/s].
pub const C_KMS: f64 = 299_792.458;
/// Boltzmann constant [keV / K].
pub const K_B_KEV_K: f64 = 8.617_333_262e-8;
/// Boltzmann constant [erg / K].
pub const K_B_ERG_K: f64 = 1.380_649e-16;
/// Proton rest energy [keV].
pub const M_P_KEV: f64 = 938_272.088_16;
/// Unified atomic mass unit rest energy [keV] (CODATA 2018, matching `xrism_sz::XRISM_AMU_KEV`).
pub const AMU_KEV: f64 = 931_494.102_42;
/// Conversion from Gaussian FWHM to standard deviation: `1 / (2 * sqrt(2 * ln 2))`.
pub const FWHM_TO_SIGMA: f64 = 1.0 / 2.354_820_045_030_949_3;
/// Parsec/kpc & mass constants matching `raycast.rs`.
pub const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
pub const KPC3_TO_CM3: f64 = KPC_TO_CM * KPC_TO_CM * KPC_TO_CM;
pub const M_P_G: f64 = 1.672_621_923_69e-24;
pub const MSUN_G: f64 = crate::cosmology::MSUN_G;
pub const X_HYDROGEN: f64 = 0.76;
/// 1 steradian in arcmin^2: `(180 * 60 / pi)^2`.
pub const ARCMIN2_PER_SR: f64 = 1.181_810_286_004_227e7;
/// Bremsstrahlung emissivity normalization [erg s^-1 cm^3 K^(1/2) keV^-1] for cosmic H+He plasma
/// (`X_HYDROGEN = 0.76`, `Y = 0.24`, fully ionized He^2+: `sum(Z_i^2 n_i) / n_H = 1 + Y/X = 1.3158`),
/// from Rybicki & Lightman (1979) Eq. (5.14b): `1.6544e-20 * 1.3158 = 2.177e-20`.
const BREMS_PREFACTOR_CGS: f64 = 2.177e-20;
/// `exp(0.5 keV / (10^6.45 K * k_B))` for soft-band (0.5-2.0 keV) metal-line Boltzmann cutoff.
const SOFT_LINE_BOLTZ_NORM: f64 = 7.835_907_949_936_925;
/// `exp(2.0 keV / (10^7.65 K * k_B))` for hard-band (2.0-10.0 keV) metal-line Boltzmann cutoff.
const HARD_LINE_BOLTZ_NORM: f64 = 1.681_267_814_494_025_2;
/// Minimum gas temperature [K] for thermal X-ray emission.
pub const XRAY_T_MIN_K: f64 = 1.0e5;
/// Minimum gas temperature [K] for Mazzotta et al. (2004) spectroscopic-like temperature weighting
/// (`T > 0.5 keV = 5.802e6 K`, matching `profiles::MAZZOTTA_MIN_TEMP_K`).
pub const TSL_T_MIN_K: f64 = 0.5 / K_B_KEV_K;

/// Supported X-ray microcalorimeter and CCD comparison instruments.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum XrayInstrument {
    /// XRISM Resolve microcalorimeter (FWHM = 5.0 eV, R ~ 1340 at 6.7 keV).
    XrismResolve,
    /// Athena X-IFU microcalorimeter (FWHM = 2.5 eV).
    AthenaXifu,
    /// Line Emission Mapper soft X-ray microcalorimeter (FWHM = 2.0 eV).
    Lem,
    /// eROSITA CCD (FWHM = 80.0 eV comparison).
    Erosita,
    /// Chandra ACIS CCD (FWHM = 130.0 eV comparison).
    ChandraAcis,
}

impl XrayInstrument {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "xrism" | "xrism_resolve" | "resolve" => Some(Self::XrismResolve),
            "athena" | "athena_xifu" | "xifu" | "x_ifu" => Some(Self::AthenaXifu),
            "lem" => Some(Self::Lem),
            "erosita" => Some(Self::Erosita),
            "chandra" | "chandra_acis" | "acis" => Some(Self::ChandraAcis),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::XrismResolve => "xrism_resolve",
            Self::AthenaXifu => "athena_xifu",
            Self::Lem => "lem",
            Self::Erosita => "erosita",
            Self::ChandraAcis => "chandra_acis",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::XrismResolve => "XRISM Resolve",
            Self::AthenaXifu => "Athena X-IFU",
            Self::Lem => "LEM",
            Self::Erosita => "eROSITA",
            Self::ChandraAcis => "Chandra ACIS",
        }
    }

    /// Instrumental Gaussian FWHM [eV].
    pub const fn fwhm_ev(self) -> f64 {
        match self {
            Self::XrismResolve => 5.0,
            Self::AthenaXifu => 2.5,
            Self::Lem => 2.0,
            Self::Erosita => 80.0,
            Self::ChandraAcis => 130.0,
        }
    }

    /// Instrumental Gaussian sigma [keV].
    #[inline]
    pub fn sigma_kev(self) -> f64 {
        (self.fwhm_ev() * 1.0e-3) * FWHM_TO_SIGMA
    }
}

/// Fine-structure line component within an X-ray emission complex.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct XrayLineComponent {
    pub label: &'static str,
    pub energy_kev: f64,
    pub rel_strength: f64,
}

/// Key CGM / ICM X-ray emission line complexes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
pub enum XrayLineComplex {
    /// O VII He-alpha triplet `r/i/f` (0.5740, 0.5686, 0.5610 keV; peak log T ~ 6.3).
    OVII,
    /// O VIII Ly-alpha (0.6536 keV; peak log T ~ 6.5).
    OVIII,
    /// Fe XVII 3C/3D/3G (0.8258, 0.8124, 0.7270 keV; peak log T ~ 6.7).
    FeXVII,
    /// Fe XXV He-alpha `w/x/y/z` quartet (6.7004, 6.6823, 6.6676, 6.6366 keV; peak log T ~ 7.6).
    FeXXV,
    /// Fe XXVI Ly-alpha doublet (6.9732, 6.9520 keV; peak log T ~ 7.9).
    FeXXVI,
}

const OVII_COMPONENTS: &[XrayLineComponent] = &[
    XrayLineComponent {
        label: "r",
        energy_kev: 0.5740,
        rel_strength: 1.00,
    },
    XrayLineComponent {
        label: "i",
        energy_kev: 0.5686,
        rel_strength: 0.18,
    },
    XrayLineComponent {
        label: "f",
        energy_kev: 0.5610,
        rel_strength: 0.78,
    },
];

const OVIII_COMPONENTS: &[XrayLineComponent] = &[XrayLineComponent {
    label: "Lyα",
    energy_kev: 0.6536,
    rel_strength: 1.00,
}];

const FEXVII_COMPONENTS: &[XrayLineComponent] = &[
    XrayLineComponent {
        label: "3C",
        energy_kev: 0.8258,
        rel_strength: 1.00,
    },
    XrayLineComponent {
        label: "3D",
        energy_kev: 0.8124,
        rel_strength: 0.32,
    },
    XrayLineComponent {
        label: "3G/M2",
        energy_kev: 0.7270,
        rel_strength: 0.85,
    },
];

const FEXXV_COMPONENTS: &[XrayLineComponent] = &[
    XrayLineComponent {
        label: "w",
        energy_kev: 6.7004,
        rel_strength: 1.00,
    },
    XrayLineComponent {
        label: "x",
        energy_kev: 6.6823,
        rel_strength: 0.26,
    },
    XrayLineComponent {
        label: "y",
        energy_kev: 6.6676,
        rel_strength: 0.29,
    },
    XrayLineComponent {
        label: "z",
        energy_kev: 6.6366,
        rel_strength: 0.55,
    },
];

const FEXXVI_COMPONENTS: &[XrayLineComponent] = &[
    XrayLineComponent {
        label: "Lyα1",
        energy_kev: 6.9732,
        rel_strength: 1.00,
    },
    XrayLineComponent {
        label: "Lyα2",
        energy_kev: 6.9520,
        rel_strength: 0.50,
    },
];

impl XrayLineComplex {
    pub fn from_name(raw: &str) -> Option<Self> {
        let norm: String = raw
            .trim()
            .to_ascii_lowercase()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric())
            .collect();
        match norm.as_str() {
            "ovii" | "o7" => Some(Self::OVII),
            "oviii" | "o8" => Some(Self::OVIII),
            "fexvii" | "fe17" => Some(Self::FeXVII),
            "fexxv" | "fe25" | "fek" | "feka" => Some(Self::FeXXV),
            "fexxvi" | "fe26" => Some(Self::FeXXVI),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::OVII => "OVII",
            Self::OVIII => "OVIII",
            Self::FeXVII => "FeXVII",
            Self::FeXXV => "FeXXV",
            Self::FeXXVI => "FeXXVI",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::OVII => "O VII He-α (0.574 keV)",
            Self::OVIII => "O VIII Ly-α (0.654 keV)",
            Self::FeXVII => "Fe XVII (0.826 keV)",
            Self::FeXXV => "Fe XXV He-α (6.700 keV)",
            Self::FeXXVI => "Fe XXVI Ly-α (6.973 keV)",
        }
    }

    /// Primary resonance-line rest energy $E_0$ [keV].
    pub const fn rest_energy_kev(self) -> f64 {
        match self {
            Self::OVII => 0.5740,
            Self::OVIII => 0.6536,
            Self::FeXVII => 0.8258,
            Self::FeXXV => 6.7004,
            Self::FeXXVI => 6.9732,
        }
    }

    /// Ion atomic mass [amu].
    pub const fn ion_mass_amu(self) -> f64 {
        match self {
            Self::OVII | Self::OVIII => 15.999,
            Self::FeXVII | Self::FeXXV | Self::FeXXVI => 55.845,
        }
    }

    /// Peak CIE emissivity temperature $\log_{10}(T / \mathrm{K})$.
    pub const fn peak_log_t(self) -> f64 {
        match self {
            Self::OVII => 6.30,
            Self::OVIII => 6.50,
            Self::FeXVII => 6.70,
            Self::FeXXV => 7.60,
            Self::FeXXVI => 7.90,
        }
    }

    /// CIE ionization emissivity log-temperature Gaussian width [dex].
    pub const fn sigma_log_t(self) -> f64 {
        match self {
            Self::OVII => 0.28,
            Self::OVIII => 0.30,
            Self::FeXVII => 0.25,
            Self::FeXXV => 0.32,
            Self::FeXXVI => 0.32,
        }
    }

    /// Peak total complex line cooling coefficient at solar metallicity [erg cm^3 s^-1].
    pub const fn peak_lambda_cgs(self) -> f64 {
        match self {
            Self::OVII => 4.2e-24,
            Self::OVIII => 5.2e-24,
            Self::FeXVII => 6.5e-24,
            Self::FeXXV => 7.5e-25,
            Self::FeXXVI => 4.5e-25,
        }
    }

    pub const fn components(self) -> &'static [XrayLineComponent] {
        match self {
            Self::OVII => OVII_COMPONENTS,
            Self::OVIII => OVIII_COMPONENTS,
            Self::FeXVII => FEXVII_COMPONENTS,
            Self::FeXXV => FEXXV_COMPONENTS,
            Self::FeXXVI => FEXXVI_COMPONENTS,
        }
    }

    /// Normalized relative weights summing to 1.0 across components.
    pub fn total_rel_strength(self) -> f64 {
        self.components().iter().map(|c| c.rel_strength).sum()
    }

    /// Representative [`crate::ionization::IonId`] carrying the emitting element (O or Fe)
    /// for [`GasSnapshot::tracked_abundance_scale`] lookup.
    pub const fn tracked_element_ion(self) -> crate::ionization::IonId {
        match self {
            Self::OVII => crate::ionization::IonId::OVII,
            Self::OVIII => crate::ionization::IonId::OVIII,
            Self::FeXVII | Self::FeXXV | Self::FeXXVI => crate::ionization::IonId::FeXVII,
        }
    }
}

const VOL_KPC3_PER_MSUN_PER_NH: f64 = (MSUN_G * X_HYDROGEN) / (M_P_G * KPC3_TO_CM3);

/// Physical gas cell volume [kpc^3] from `mass_msun / rho`, falling back to `4/3 pi (hsml/2)^3`
/// (`hsml` is the kernel support `2 r_cell`, the convention of `volume.rs` and the HDF5 bridge).
#[inline]
pub fn cell_volume_kpc3(snapshot: &GasSnapshot, i: usize) -> f64 {
    let nh = snapshot.nh_cm3[i] as f64;
    let mass = snapshot.mass_msun[i] as f64;
    if mass.is_finite() && mass > 0.0 && nh.is_finite() && nh > 0.0 {
        let vol_kpc3 = (mass / nh) * VOL_KPC3_PER_MSUN_PER_NH;
        if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            return vol_kpc3;
        }
    }
    let hsml = snapshot.hsml_kpc[i] as f64;
    let r = if hsml.is_finite() {
        (hsml * 0.5).max(1e-4)
    } else {
        1e-4
    };
    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
}

/// Thermal bremsstrahlung free-free Gaunt factor approximation $\bar{g}_{\rm ff}(E, T)$.
#[inline]
pub fn brems_gaunt_factor(energy_kev: f64, temp_kev: f64) -> f64 {
    if !energy_kev.is_finite() || !temp_kev.is_finite() || energy_kev <= 0.0 || temp_kev <= 0.0 {
        return 1.0;
    }
    let ratio = (temp_kev / energy_kev.max(1e-4)).clamp(1e-3, 1e3);
    (1.0 * ratio.powf(0.30)).clamp(0.75, 2.5)
}

/// Differential thermal bremsstrahlung emissivity $\epsilon_{\rm ff}(E)$ [erg s^-1 cm^-3 keV^-1].
#[inline]
pub fn bremsstrahlung_emissivity_cgs(ne: f64, nh: f64, temp_k: f64, energy_kev: f64) -> f64 {
    if !temp_k.is_finite()
        || !ne.is_finite()
        || !nh.is_finite()
        || !energy_kev.is_finite()
        || temp_k < XRAY_T_MIN_K
        || ne <= 0.0
        || nh <= 0.0
        || energy_kev <= 0.0
    {
        return 0.0;
    }
    let t_kev = temp_k * K_B_KEV_K;
    let x = energy_kev / t_kev;
    if x > 80.0 {
        return 0.0;
    }
    let g_ff = brems_gaunt_factor(energy_kev, t_kev);
    let val = BREMS_PREFACTOR_CGS * ne * nh * temp_k.sqrt().recip() * g_ff * (-x).exp();
    if val.is_finite() { val } else { 0.0 }
}

/// Soft X-ray (0.5-2.0 keV) cooling function $\Lambda_{\rm soft}(T, Z)$ [erg cm^3 s^-1].
#[inline]
pub fn xray_cooling_soft_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    if !temp_k.is_finite() || temp_k < XRAY_T_MIN_K {
        return 0.0;
    }
    let t_kev = temp_k * K_B_KEV_K;
    let g_ff = brems_gaunt_factor(1.0, t_kev);
    let e_lo = (-0.5 / t_kev).exp();
    // Use exp(-0.5/T) * (1 - exp(-1.5/T)) via exp_m1 to avoid catastrophic cancellation at high T.
    let band_factor = e_lo * (-(-1.5 / t_kev).exp_m1()).max(0.0);
    let lam_ff = BREMS_PREFACTOR_CGS * temp_k.sqrt().recip() * g_ff * t_kev * band_factor;

    let log_t = temp_k.log10();
    let z = if z_zsun.is_finite() {
        z_zsun.max(0.0)
    } else {
        0.0
    };
    let d1 = (log_t - 6.45) * (1.0 / 0.42);
    let d2 = (log_t - 7.05) * (1.0 / 0.35);
    let boltz_soft = (e_lo * SOFT_LINE_BOLTZ_NORM).min(1.0);
    let lam_lines = z
        * boltz_soft
        * (2.8e-23 * (-0.5 * d1 * d1).exp() + 1.6e-23 * (-0.5 * d2 * d2).exp());
    let total = lam_ff + lam_lines;
    if total.is_finite() { total } else { 0.0 }
}

/// Hard X-ray (2.0-10.0 keV) cooling function $\Lambda_{\rm hard}(T, Z)$ [erg cm^3 s^-1].
#[inline]
pub fn xray_cooling_hard_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    if !temp_k.is_finite() || temp_k < XRAY_T_MIN_K {
        return 0.0;
    }
    let t_kev = temp_k * K_B_KEV_K;
    let g_ff = brems_gaunt_factor(4.5, t_kev);
    let e_lo = (-2.0 / t_kev).exp();
    // Use exp(-2.0/T) * (1 - exp(-8.0/T)) via exp_m1 to avoid catastrophic cancellation at high T.
    let band_factor = e_lo * (-(-8.0 / t_kev).exp_m1()).max(0.0);
    let lam_ff = BREMS_PREFACTOR_CGS * temp_k.sqrt().recip() * g_ff * t_kev * band_factor;

    let log_t = temp_k.log10();
    let z = if z_zsun.is_finite() {
        z_zsun.max(0.0)
    } else {
        0.0
    };
    let d1 = (log_t - 7.65) * (1.0 / 0.35);
    let boltz_hard = (e_lo * HARD_LINE_BOLTZ_NORM).min(1.0);
    let lam_lines = z * boltz_hard * 4.5e-24 * (-0.5 * d1 * d1).exp();
    let total = lam_ff + lam_lines;
    if total.is_finite() { total } else { 0.0 }
}

/// Total volume emissivity [erg s^-1 cm^-3] for a specific X-ray emission line complex.
#[inline]
pub fn line_complex_emissivity_cgs(
    complex: XrayLineComplex,
    ne: f64,
    nh: f64,
    temp_k: f64,
    z_zsun: f64,
) -> f64 {
    if !temp_k.is_finite()
        || !ne.is_finite()
        || !nh.is_finite()
        || !z_zsun.is_finite()
        || temp_k < XRAY_T_MIN_K
        || ne <= 0.0
        || nh <= 0.0
        || z_zsun <= 0.0
    {
        return 0.0;
    }
    let log_t = temp_k.log10();
    let dt = (log_t - complex.peak_log_t()) / complex.sigma_log_t();
    if dt.abs() > 6.5 {
        return 0.0;
    }
    let cie_curve = (-0.5 * dt * dt).exp();
    let eps = ne * nh * z_zsun * complex.peak_lambda_cgs() * cie_curve;
    if eps.is_finite() { eps } else { 0.0 }
}

/// Single gas cell inside an X-ray microcalorimeter extraction beam.
#[derive(Debug, Clone, Copy)]
pub struct XrayBeamCell {
    pub ne_cm3: f64,
    pub nh_cm3: f64,
    pub temp_k: f64,
    /// Total gas-phase metallicity [Zsun] used for broadband X-ray cooling.
    pub metallicity_zsun: f64,
    /// Line-emitting element metallicity [Zsun] (total Z scaled by tracked O/Fe abundance when
    /// available) used for line-complex emission.
    pub line_metallicity_zsun: f64,
    pub v_los_kms: f64,
    /// Physical gas cell volume within the beam [cm^3].
    pub vol_cm3: f64,
}

/// Line marker metadata for UI overlays & scientific provenance.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayLineMarker {
    pub label: String,
    pub energy_kev: f64,
    pub obs_energy_kev: f64,
    pub rel_strength: f64,
}

/// Configuration for synthesizing a mock X-ray microcalorimeter spectrum.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct XraySynthesisConfig {
    pub instrument: XrayInstrument,
    pub line_complex: XrayLineComplex,
    pub redshift: f64,
    /// Number of energy bins across the spectral window (default 640).
    pub num_bins: usize,
}

impl Default for XraySynthesisConfig {
    fn default() -> Self {
        Self {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.0,
            num_bins: 640,
        }
    }
}

/// Synthesized X-ray microcalorimeter spectrum & kinematic recovery summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrayMicrocalorimeterSpectrum {
    pub energy_kev: Vec<f64>,
    /// Instrument-convolved total specific luminosity/flux [erg s^-1 keV^-1] (or normalized SB).
    pub flux: Vec<f64>,
    /// Intrinsic (un-convolved, thermal + Doppler only) total profile for direct visual comparison.
    pub intrinsic_flux: Vec<f64>,
    /// Thermal bremsstrahlung continuum baseline.
    pub continuum: Vec<f64>,
    pub instrument: String,
    pub instrument_label: String,
    pub fwhm_ev: f64,
    pub line_complex: String,
    pub line_label: String,
    pub rest_energy_kev: f64,
    pub redshift: f64,
    pub line_markers: Vec<XrayLineMarker>,
    pub recovered_v_bulk_kms: f64,
    pub recovered_sigma_turb_kms: f64,
    pub true_v_bulk_kms: f64,
    pub true_sigma_turb_kms: f64,
    pub t_sl_kev: f64,
    pub t_mw_kev: f64,
    pub lx_soft_erg_s: f64,
    pub lx_hard_erg_s: f64,
    pub beam_cells: usize,
    pub elapsed_ms: f64,
}

/// Result of cylindrical beam cell extraction, including adaptive aperture metadata.
#[derive(Debug, Clone)]
pub struct XrayBeamExtraction {
    pub cells: Vec<XrayBeamCell>,
    /// Aperture radius originally requested by the caller [kpc].
    pub requested_aperture_kpc: f64,
    /// Effective aperture radius actually used after any sparse-pixel adaptive expansion [kpc].
    pub effective_aperture_kpc: f64,
    /// Expansion factor (`effective_aperture_kpc / requested_aperture_kpc`: `1.0`, `2.25`, or `5.0`).
    pub expansion_factor: f64,
}

/// Extract all gas cells inside a cylindrical sky beam centered at `(x_kpc, y_kpc)` with radius
/// `aperture_kpc` under orthonormal projection basis `(right, up, los)`.
///
/// - Excludes star-forming eEOS ISM cells (`snapshot.is_eeos_star_forming(i)`).
/// - Subtracts the halo systemic velocity (`snapshot.bulk_velocity_kms()`) so `v_los_kms` is in
///   the halo rest frame.
/// - Drops any cell with non-finite coordinates, velocities, density, temperature, metallicity, or
///   volume.
/// - Optionally bounds line-of-sight depth to `|w| <= los_half_depth_kpc` (matching `cast_ray`'s
///   `2 * half_extent` path) and populates `line_metallicity_zsun` using tracked element
///   abundances (`GFM_Metals` / EAGLE / FIRE-2 O or Fe) for `line_complex` while keeping total
///   `metallicity_zsun` intact for broadband soft/hard X-ray cooling.
/// - Wraps cell displacements using `snapshot.delta_kpc` on periodic boxes.
/// - Reports the effective aperture radius and expansion factor if sparse-pixel adaptive widening
///   (`2.25x` or `5.0x`) was triggered.
#[allow(clippy::too_many_arguments)]
pub fn extract_beam_cells_with_options(
    snapshot: &GasSnapshot,
    right: [f64; 3],
    up: [f64; 3],
    los: [f64; 3],
    x_kpc: f64,
    y_kpc: f64,
    aperture_kpc: f64,
    los_half_depth_kpc: Option<f64>,
    line_complex: Option<XrayLineComplex>,
) -> XrayBeamExtraction {
    let center = snapshot.effective_center_kpc();
    let v_bulk = snapshot.bulk_velocity_kms();
    let r_ap = if aperture_kpc.is_finite() {
        aperture_kpc.max(1e-3)
    } else {
        1e-3
    };
    let x_beam = if x_kpc.is_finite() { x_kpc } else { 0.0 };
    let y_beam = if y_kpc.is_finite() { y_kpc } else { 0.0 };
    let los_limit = los_half_depth_kpc.filter(|d| d.is_finite() && *d > 0.0);
    let r_ap2 = r_ap * r_ap;

    let collect_with_radius = |rad2: f64| -> Vec<XrayBeamCell> {
        (0..snapshot.len())
            .into_par_iter()
            .filter_map(|i| {
                if snapshot.is_eeos_star_forming(i) {
                    return None;
                }
                let [dx, dy, dz] = snapshot.delta_kpc(
                    [
                        snapshot.x_kpc[i] as f64,
                        snapshot.y_kpc[i] as f64,
                        snapshot.z_kpc[i] as f64,
                    ],
                    center,
                );
                let u = dx * right[0] + dy * right[1] + dz * right[2];
                let v = dx * up[0] + dy * up[1] + dz * up[2];
                if !u.is_finite() || !v.is_finite() {
                    return None;
                }
                if let Some(half_depth) = los_limit {
                    let w = dx * los[0] + dy * los[1] + dz * los[2];
                    if !w.is_finite() || w.abs() > half_depth {
                        return None;
                    }
                }
                let du = u - x_beam;
                let dv = v - y_beam;
                if du * du + dv * dv <= rad2 {
                    let vx = snapshot.vx_kms[i] as f64;
                    let vy = snapshot.vy_kms[i] as f64;
                    let vz = snapshot.vz_kms[i] as f64;
                    if !vx.is_finite() || !vy.is_finite() || !vz.is_finite() {
                        return None;
                    }
                    let v_los = (vx - v_bulk[0]) * los[0]
                        + (vy - v_bulk[1]) * los[1]
                        + (vz - v_bulk[2]) * los[2];
                    if !v_los.is_finite() {
                        return None;
                    }
                    let ne_cm3 = snapshot.electron_density(i);
                    let nh_raw = snapshot.nh_cm3[i] as f64;
                    let temp_raw = snapshot.temp_k[i] as f64;
                    let z_raw = snapshot.metallicity_zsun[i] as f64;
                    let vol_cm3 = cell_volume_kpc3(snapshot, i) * KPC3_TO_CM3;
                    if !ne_cm3.is_finite()
                        || !nh_raw.is_finite()
                        || !temp_raw.is_finite()
                        || !z_raw.is_finite()
                        || !vol_cm3.is_finite()
                    {
                        return None;
                    }
                    let metallicity_zsun = z_raw.max(0.0);
                    let mut line_metallicity_zsun = metallicity_zsun;
                    if let Some(complex) = line_complex {
                        let scale = snapshot.tracked_abundance_scale(
                            i,
                            complex.tracked_element_ion(),
                            metallicity_zsun,
                        );
                        if scale.is_finite() && scale >= 0.0 {
                            let scaled = line_metallicity_zsun * scale;
                            if scaled.is_finite() {
                                line_metallicity_zsun = scaled;
                            }
                        }
                    }
                    Some(XrayBeamCell {
                        ne_cm3: ne_cm3.max(0.0),
                        nh_cm3: nh_raw.max(0.0),
                        temp_k: temp_raw.max(0.0),
                        metallicity_zsun,
                        line_metallicity_zsun,
                        v_los_kms: v_los,
                        vol_cm3,
                    })
                } else {
                    None
                }
            })
            .collect()
    };

    let mut cells = collect_with_radius(r_ap2);
    let mut expansion_factor = 1.0_f64;
    // Adaptive expansion if the user clicks a sparse outer pixel
    if cells.len() < 16 {
        expansion_factor = 2.25;
        cells = collect_with_radius((r_ap * expansion_factor).powi(2));
    }
    if cells.len() < 8 {
        expansion_factor = 5.0;
        cells = collect_with_radius((r_ap * expansion_factor).powi(2));
    }
    XrayBeamExtraction {
        cells,
        requested_aperture_kpc: r_ap,
        effective_aperture_kpc: r_ap * expansion_factor,
        expansion_factor,
    }
}

/// Extract all gas cells inside a cylindrical sky beam centered at `(x_kpc, y_kpc)` with radius
/// `aperture_kpc` under orthonormal projection basis `(right, up, los)`.
pub fn extract_beam_cells(
    snapshot: &GasSnapshot,
    right: [f64; 3],
    up: [f64; 3],
    los: [f64; 3],
    x_kpc: f64,
    y_kpc: f64,
    aperture_kpc: f64,
) -> Vec<XrayBeamCell> {
    extract_beam_cells_with_options(
        snapshot,
        right,
        up,
        los,
        x_kpc,
        y_kpc,
        aperture_kpc,
        None,
        None,
    )
    .cells
}

/// Accumulate `amp * exp(-inv_2s2 * ((e_min + j * de) - mu)^2)` for `j in j0..=j1` on a uniform grid
/// using a peak-centered outward multiplicative recurrence with 32-bin re-anchoring.
/// Eliminates >93% of `f64::exp` calls while guaranteeing `<= 1e-12` relative parity.
#[inline]
#[allow(clippy::too_many_arguments)]
fn add_gaussian_recurrence(
    out: &mut [f64],
    e_min: f64,
    de: f64,
    inv_de: f64,
    j0: usize,
    j1: usize,
    mu: f64,
    amp: f64,
    inv_2s2: f64,
) {
    if j0 > j1 || !amp.is_finite() || amp == 0.0 {
        return;
    }
    let e_min_minus_mu = e_min - mu;
    if j1 - j0 <= 4 {
        for (k, slot) in out[j0..=j1].iter_mut().enumerate() {
            let d = e_min_minus_mu + ((j0 + k) as f64) * de;
            *slot += amp * (-d * d * inv_2s2).exp();
        }
        return;
    }

    let j_mid = (((mu - e_min) * inv_de).round() as isize).clamp(j0 as isize, j1 as isize) as usize;
    let d_mid = e_min_minus_mu + (j_mid as f64) * de;
    let g_mid = amp * (-d_mid * d_mid * inv_2s2).exp();
    out[j_mid] += g_mid;

    let step = (-2.0 * inv_2s2 * de * de).exp();

    if j_mid < j1 {
        let mut g = g_mid;
        let mut ratio = (-inv_2s2 * de * (2.0 * d_mid + de)).exp();
        for (step_idx, slot) in out[(j_mid + 1)..=j1].iter_mut().enumerate() {
            let steps = step_idx + 1;
            if steps & 31 == 0 {
                let d = e_min_minus_mu + ((j_mid + steps) as f64) * de;
                g = amp * (-d * d * inv_2s2).exp();
                ratio = (-inv_2s2 * de * (2.0 * d + de)).exp();
                *slot += g;
            } else {
                g *= ratio;
                *slot += g;
                ratio *= step;
            }
        }
    }

    if j_mid > j0 {
        let mut g = g_mid;
        let mut ratio = (-inv_2s2 * de * (-2.0 * d_mid + de)).exp();
        for (step_idx, slot) in out[j0..j_mid].iter_mut().rev().enumerate() {
            let steps = step_idx + 1;
            if steps & 31 == 0 {
                let d = e_min_minus_mu + ((j_mid - steps) as f64) * de;
                g = amp * (-d * d * inv_2s2).exp();
                ratio = (-inv_2s2 * de * (-2.0 * d + de)).exp();
                *slot += g;
            } else {
                g *= ratio;
                *slot += g;
                ratio *= step;
            }
        }
    }
}

/// Synthesize a mock X-ray microcalorimeter spectrum from a slice of [`XrayBeamCell`]s and
/// perform automatic moment + multiplet Gaussian-deconvolved recovery of `v_bulk` and `sigma_turb`.
pub fn synthesize_xray_microcalorimeter(
    cells: &[XrayBeamCell],
    cfg: &XraySynthesisConfig,
) -> XrayMicrocalorimeterSpectrum {
    let t0 = Instant::now();
    let z = if cfg.redshift.is_finite() {
        cfg.redshift.max(0.0)
    } else {
        0.0
    };
    let inv_1pz = 1.0 / (1.0 + z);
    let complex = cfg.line_complex;
    let instrument = cfg.instrument;
    let comps = complex.components();
    let rel_sum = complex.total_rel_strength().max(1e-12);
    let e0_rest = complex.rest_energy_kev();
    let e0_obs = e0_rest * inv_1pz;
    let sigma_lsf = instrument.sigma_kev();
    let ion_mass_kev = complex.ion_mass_amu() * AMU_KEV;
    let n_bins = cfg.num_bins.clamp(64, 2048);

    // Build adaptive energy grid covering all multiplet components + Doppler/LSF wings
    let mut e_comp_min = f64::INFINITY;
    let mut e_comp_max = f64::NEG_INFINITY;
    for c in comps {
        let eo = c.energy_kev * inv_1pz;
        e_comp_min = e_comp_min.min(eo);
        e_comp_max = e_comp_max.max(eo);
    }
    let half_margin = (0.012 * e0_obs)
        .max(4.5 * sigma_lsf)
        .max(0.008 * e0_obs + 2.5 * sigma_lsf);
    let e_min = (e_comp_min - half_margin).max(1e-3);
    let e_max = e_comp_max + half_margin;
    let de = (e_max - e_min) / ((n_bins - 1) as f64);
    let energy_kev: Vec<f64> = (0..n_bins).map(|j| e_min + (j as f64) * de).collect();

    let line_markers: Vec<XrayLineMarker> = comps
        .iter()
        .map(|c| XrayLineMarker {
            label: c.label.to_string(),
            energy_kev: c.energy_kev,
            obs_energy_kev: c.energy_kev * inv_1pz,
            rel_strength: c.rel_strength,
        })
        .collect();

    if cells.is_empty() {
        return XrayMicrocalorimeterSpectrum {
            energy_kev,
            flux: vec![0.0; n_bins],
            intrinsic_flux: vec![0.0; n_bins],
            continuum: vec![0.0; n_bins],
            instrument: instrument.id().to_string(),
            instrument_label: instrument.label().to_string(),
            fwhm_ev: instrument.fwhm_ev(),
            line_complex: complex.id().to_string(),
            line_label: complex.label().to_string(),
            rest_energy_kev: e0_rest,
            redshift: z,
            line_markers,
            recovered_v_bulk_kms: 0.0,
            recovered_sigma_turb_kms: 0.0,
            true_v_bulk_kms: 0.0,
            true_sigma_turb_kms: 0.0,
            t_sl_kev: 0.0,
            t_mw_kev: 0.0,
            lx_soft_erg_s: 0.0,
            lx_hard_erg_s: 0.0,
            beam_cells: 0,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        };
    }

    // Parallel accumulation of convolved line, intrinsic line, continuum, and exact beam moments
    #[derive(Clone)]
    struct Acc {
        conv_line: Vec<f64>,
        intr_line: Vec<f64>,
        cont: Vec<f64>,
        w_line_sum: f64,
        w_v_sum: f64,
        w_v2_sum: f64,
        w_t_line_sum: f64,
        tsl_num: f64,
        tsl_den: f64,
        tmw_num: f64,
        tmw_den: f64,
        lx_soft: f64,
        lx_hard: f64,
    }

    let init_acc = || Acc {
        conv_line: vec![0.0; n_bins],
        intr_line: vec![0.0; n_bins],
        cont: vec![0.0; n_bins],
        w_line_sum: 0.0,
        w_v_sum: 0.0,
        w_v2_sum: 0.0,
        w_t_line_sum: 0.0,
        tsl_num: 0.0,
        tsl_den: 0.0,
        tmw_num: 0.0,
        tmw_den: 0.0,
        lx_soft: 0.0,
        lx_hard: 0.0,
    };

    let inv_sqrt_2pi = 1.0 / (2.0 * std::f64::consts::PI).sqrt();
    let sigma_lsf2 = sigma_lsf * sigma_lsf;
    let one_plus_z = 1.0 + z;
    let e_rest_0 = e_min * one_plus_z;
    let de_rest = de * one_plus_z;
    let inv_de = 1.0 / de;
    let e_rest_pow_neg03: Vec<f64> = energy_kev
        .iter()
        .map(|&e_obs| (e_obs * one_plus_z).max(1e-4).powf(-0.30))
        .collect();

    // Hoist line-complex constants and per-component weights/observed energies out of cell loop
    let peak_log_t = complex.peak_log_t();
    let inv_sigma_log_t = 1.0 / complex.sigma_log_t();
    let peak_lambda_cgs = complex.peak_lambda_cgs();
    let inv_c_kms = 1.0 / C_KMS;
    let inv_ion_mass_kev = 1.0 / ion_mass_kev;
    let hard_gaunt_e_pow = 4.5_f64.powf(-0.30);
    let min_sigma_intr = 0.45 * de;
    let inv_rel_sum = 1.0 / rel_sum;
    // All XrayLineComplex variants have <= 4 components
    let mut comp_obs_e = [0.0_f64; 4];
    let mut comp_weight = [0.0_f64; 4];
    let n_comps = comps.len();
    debug_assert!(n_comps <= 4);
    for (ci, c) in comps.iter().enumerate() {
        comp_obs_e[ci] = c.energy_kev * inv_1pz;
        comp_weight[ci] = c.rel_strength * inv_rel_sum;
    }

    let mut acc = cells
        .par_iter()
        .fold(init_acc, |mut a, cell| {
            let t_k = cell.temp_k;
            if !t_k.is_finite()
                || !cell.ne_cm3.is_finite()
                || !cell.nh_cm3.is_finite()
                || !cell.vol_cm3.is_finite()
                || t_k < XRAY_T_MIN_K
                || cell.ne_cm3 <= 0.0
                || cell.nh_cm3 <= 0.0
                || cell.vol_cm3 <= 0.0
            {
                return a;
            }
            let t_kev = t_k * K_B_KEV_K;
            let inv_t_kev = 1.0 / t_kev;
            let inv_sqrt_t = t_k.sqrt().recip();
            let t_pow = t_kev.powf(0.30);
            let log_t = t_k.log10();
            let ne_nh_v = cell.ne_cm3 * cell.nh_cm3 * cell.vol_cm3;
            if !ne_nh_v.is_finite() {
                return a;
            }
            let z_met = if cell.metallicity_zsun.is_finite() {
                cell.metallicity_zsun.max(0.0)
            } else {
                0.0
            };

            // Fused soft (0.5-2 keV) and hard (2-10 keV) cooling sharing inv_sqrt_t, t_pow, log_t,
            // using exp_m1 to avoid catastrophic cancellation at high T (T >> 10^9 K).
            let e_05 = (-0.5 * inv_t_kev).exp();
            let e_10_tmp = e_05 * e_05;
            let e_20 = e_10_tmp * e_10_tmp;
            let ff_base = BREMS_PREFACTOR_CGS * inv_sqrt_t * t_kev;
            let g_ff_soft = t_pow.clamp(0.75, 2.5);
            let g_ff_hard = (t_pow * hard_gaunt_e_pow).clamp(0.75, 2.5);
            let lam_ff_soft = ff_base * g_ff_soft * e_05 * (-(-1.5 * inv_t_kev).exp_m1()).max(0.0);
            let lam_ff_hard = ff_base * g_ff_hard * e_20 * (-(-8.0 * inv_t_kev).exp_m1()).max(0.0);
            let d_s1 = (log_t - 6.45) * (1.0 / 0.42);
            let d_s2 = (log_t - 7.05) * (1.0 / 0.35);
            let d_h1 = (log_t - 7.65) * (1.0 / 0.35);
            let boltz_soft = (e_05 * SOFT_LINE_BOLTZ_NORM).min(1.0);
            let boltz_hard = (e_20 * HARD_LINE_BOLTZ_NORM).min(1.0);
            let lam_lines_soft = z_met
                * boltz_soft
                * (2.8e-23 * (-0.5 * d_s1 * d_s1).exp() + 1.6e-23 * (-0.5 * d_s2 * d_s2).exp());
            let lam_lines_hard = z_met * boltz_hard * 4.5e-24 * (-0.5 * d_h1 * d_h1).exp();
            let soft_add = ne_nh_v * (lam_ff_soft + lam_lines_soft);
            let hard_add = ne_nh_v * (lam_ff_hard + lam_lines_hard);
            if soft_add.is_finite() {
                a.lx_soft += soft_add;
            }
            if hard_add.is_finite() {
                a.lx_hard += hard_add;
            }

            // Mazzotta+04 T_sl (hot X-ray plasma T >= 0.5 keV): T^(-0.75) = inv_sqrt_t * sqrt(inv_sqrt_t)
            if t_k >= TSL_T_MIN_K {
                let w_sl = ne_nh_v * (inv_sqrt_t * inv_sqrt_t.sqrt());
                let w_sl_t = w_sl * t_kev;
                if w_sl.is_finite() && w_sl_t.is_finite() {
                    a.tsl_num += w_sl_t;
                    a.tsl_den += w_sl;
                }
            }
            // Mass-weighted hot gas temperature
            let mass_proxy = cell.nh_cm3 * cell.vol_cm3;
            let mass_t = mass_proxy * t_kev;
            if mass_proxy.is_finite() && mass_t.is_finite() {
                a.tmw_num += mass_t;
                a.tmw_den += mass_proxy;
            }

            // Thermal bremsstrahlung continuum evaluated at rest energy E_rest = E_obs * (1 + z)
            // Using uniform energy grid recurrence for exp(-E_rest / T_keV) and separable Gaunt factor.
            let x_0 = e_rest_0 * inv_t_kev;
            if x_0.is_finite() && x_0 < 70.0 {
                let cont_pref = BREMS_PREFACTOR_CGS * ne_nh_v * inv_sqrt_t * one_plus_z;
                let dx = de_rest * inv_t_kev;
                if cont_pref.is_finite() && dx.is_finite() {
                    let exp_step = (-dx).exp();
                    let mut exp_val = (-x_0).exp();
                    let mut x = x_0;
                    for j in 0..n_bins {
                        if x >= 70.0 {
                            break;
                        }
                        let g_ff = (t_pow * e_rest_pow_neg03[j]).clamp(0.75, 2.5);
                        let cont_add = cont_pref * g_ff * exp_val;
                        if cont_add.is_finite() {
                            a.cont[j] += cont_add;
                        }
                        exp_val *= exp_step;
                        x += dx;
                    }
                }
            }

            // Line complex emission (reusing log_t and ne_nh_v; uses element-scaled line metallicity)
            let z_line = if cell.line_metallicity_zsun.is_finite() {
                cell.line_metallicity_zsun.max(0.0)
            } else {
                0.0
            };
            if z_line <= 0.0 || !cell.v_los_kms.is_finite() {
                return a;
            }
            let dt = (log_t - peak_log_t) * inv_sigma_log_t;
            if dt.abs() > 6.5 {
                return a;
            }
            let l_line = ne_nh_v * z_line * peak_lambda_cgs * (-0.5 * dt * dt).exp();
            if !l_line.is_finite() || l_line <= 0.0 {
                return a;
            }

            let lv = l_line * cell.v_los_kms;
            let lv2 = lv * cell.v_los_kms;
            let lt = l_line * t_kev;
            if lv.is_finite() && lv2.is_finite() && lt.is_finite() {
                a.w_line_sum += l_line;
                a.w_v_sum += lv;
                a.w_v2_sum += lv2;
                a.w_t_line_sum += lt;
            }

            let doppler = 1.0 - cell.v_los_kms * inv_c_kms;
            if !doppler.is_finite() {
                return a;
            }
            let th_frac = (t_kev * inv_ion_mass_kev).max(0.0).sqrt();

            for ci in 0..n_comps {
                let e_obs_c = comp_obs_e[ci];
                let l_comp = l_line * comp_weight[ci];
                let e_i = e_obs_c * doppler;
                if !l_comp.is_finite() || !e_i.is_finite() {
                    continue;
                }
                let sigma_th = e_obs_c * th_frac;
                let sigma_th2 = sigma_th * sigma_th;
                let sigma_tot = (sigma_th2 + sigma_lsf2).sqrt().max(1e-7);
                let sigma_intr = sigma_th.max(min_sigma_intr);

                // Convolved instrument profile
                let half_span_tot = 5.5 * sigma_tot;
                let j0_f = (e_i - half_span_tot - e_min) * inv_de;
                let j1_f = (e_i + half_span_tot - e_min) * inv_de;
                if j0_f.is_finite() && j1_f.is_finite() && j1_f >= 0.0 && j0_f <= (n_bins - 1) as f64 {
                    let j0 = (j0_f.floor() as isize).max(0) as usize;
                    let j1 = (j1_f.ceil() as isize)
                        .min((n_bins - 1) as isize)
                        .max(0) as usize;
                    let norm_tot = l_comp * inv_sqrt_2pi / sigma_tot;
                    let inv_2s2_tot = 0.5 / (sigma_tot * sigma_tot);
                    if norm_tot.is_finite() && inv_2s2_tot.is_finite() {
                        add_gaussian_recurrence(
                            &mut a.conv_line,
                            e_min,
                            de,
                            inv_de,
                            j0,
                            j1,
                            e_i,
                            norm_tot,
                            inv_2s2_tot,
                        );
                    }
                }

                // Intrinsic (un-convolved) thermal + Doppler profile
                let half_span_intr = 5.5 * sigma_intr;
                let k0_f = (e_i - half_span_intr - e_min) * inv_de;
                let k1_f = (e_i + half_span_intr - e_min) * inv_de;
                if k0_f.is_finite() && k1_f.is_finite() && k1_f >= 0.0 && k0_f <= (n_bins - 1) as f64 {
                    let k0 = (k0_f.floor() as isize).max(0) as usize;
                    let k1 = (k1_f.ceil() as isize)
                        .min((n_bins - 1) as isize)
                        .max(0) as usize;
                    let norm_intr = l_comp * inv_sqrt_2pi / sigma_intr;
                    let inv_2s2_intr = 0.5 / (sigma_intr * sigma_intr);
                    if norm_intr.is_finite() && inv_2s2_intr.is_finite() {
                        add_gaussian_recurrence(
                            &mut a.intr_line,
                            e_min,
                            de,
                            inv_de,
                            k0,
                            k1,
                            e_i,
                            norm_intr,
                            inv_2s2_intr,
                        );
                    }
                }
            }

            a
        })
        .reduce(init_acc, |mut a, b| {
            for j in 0..n_bins {
                a.conv_line[j] += b.conv_line[j];
                a.intr_line[j] += b.intr_line[j];
                a.cont[j] += b.cont[j];
            }
            a.w_line_sum += b.w_line_sum;
            a.w_v_sum += b.w_v_sum;
            a.w_v2_sum += b.w_v2_sum;
            a.w_t_line_sum += b.w_t_line_sum;
            a.tsl_num += b.tsl_num;
            a.tsl_den += b.tsl_den;
            a.tmw_num += b.tmw_num;
            a.tmw_den += b.tmw_den;
            a.lx_soft += b.lx_soft;
            a.lx_hard += b.lx_hard;
            a
        });

    let true_v_bulk_kms = if acc.w_line_sum.is_finite() && acc.w_line_sum > 0.0 {
        let v = acc.w_v_sum / acc.w_line_sum;
        if v.is_finite() { v } else { 0.0 }
    } else {
        0.0
    };
    let true_sigma_turb_kms = if acc.w_line_sum.is_finite() && acc.w_line_sum > 0.0 {
        let mean_v2 = acc.w_v2_sum / acc.w_line_sum;
        let s = (mean_v2 - true_v_bulk_kms * true_v_bulk_kms).max(0.0).sqrt();
        if s.is_finite() { s } else { 0.0 }
    } else {
        0.0
    };
    let t_line_kev = if acc.w_line_sum.is_finite() && acc.w_line_sum > 0.0 {
        let t = acc.w_t_line_sum / acc.w_line_sum;
        if t.is_finite() { t } else { 0.0 }
    } else if acc.tmw_den.is_finite() && acc.tmw_den > 0.0 {
        let t = acc.tmw_num / acc.tmw_den;
        if t.is_finite() { t } else { 0.0 }
    } else {
        0.0
    };
    let t_mw_kev = if acc.tmw_den.is_finite() && acc.tmw_den > 0.0 {
        let t = acc.tmw_num / acc.tmw_den;
        if t.is_finite() { t } else { t_line_kev }
    } else {
        t_line_kev
    };
    let t_sl_kev = if acc.tsl_den.is_finite() && acc.tsl_den > 0.0 {
        let t = acc.tsl_num / acc.tsl_den;
        if t.is_finite() { t } else { t_mw_kev }
    } else {
        t_mw_kev
    };

    // Automatic moment + multiplet Gaussian-deconvolved kinematic recovery
    let (recovered_v_bulk_kms, recovered_sigma_turb_kms) = recover_microcalorimeter_kinematics(
        &energy_kev,
        &acc.conv_line,
        complex,
        z,
        sigma_lsf,
        t_line_kev,
    );

    // Add continuum into line buffers in-place to avoid two extra n_bins Vec allocations.
    for j in 0..n_bins {
        let c = acc.cont[j];
        acc.conv_line[j] += c;
        acc.intr_line[j] += c;
    }

    XrayMicrocalorimeterSpectrum {
        energy_kev,
        flux: acc.conv_line,
        intrinsic_flux: acc.intr_line,
        continuum: acc.cont,
        instrument: instrument.id().to_string(),
        instrument_label: instrument.label().to_string(),
        fwhm_ev: instrument.fwhm_ev(),
        line_complex: complex.id().to_string(),
        line_label: complex.label().to_string(),
        rest_energy_kev: e0_rest,
        redshift: z,
        line_markers,
        recovered_v_bulk_kms,
        recovered_sigma_turb_kms,
        true_v_bulk_kms,
        true_sigma_turb_kms,
        t_sl_kev,
        t_mw_kev,
        lx_soft_erg_s: acc.lx_soft,
        lx_hard_erg_s: acc.lx_hard,
        beam_cells: cells.len(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Automatic moment-initialized + damped Gauss-Newton multiplet Gaussian deconvolution to recover
/// bulk velocity shift `v_bulk` [km/s] and non-thermal turbulent dispersion `sigma_turb` [km/s]
/// from the continuum-subtracted line spectrum.
fn recover_microcalorimeter_kinematics(
    energy_kev: &[f64],
    line_flux: &[f64],
    complex: XrayLineComplex,
    redshift: f64,
    sigma_lsf: f64,
    t_emit_kev: f64,
) -> (f64, f64) {
    let n = energy_kev.len().min(line_flux.len());
    if n < 8 {
        return (0.0, 0.0);
    }
    let peak_val = line_flux.iter().copied().fold(0.0_f64, f64::max);
    if !peak_val.is_finite() || peak_val <= 0.0 {
        return (0.0, 0.0);
    }

    let inv_1pz = 1.0 / (1.0 + redshift.max(0.0));
    let comps = complex.components();
    let rel_sum = complex.total_rel_strength().max(1e-12);
    let e0_rest = complex.rest_energy_kev();
    let e0_obs = e0_rest * inv_1pz;
    if !e0_obs.is_finite() || e0_obs <= 0.0 {
        return (0.0, 0.0);
    }
    let de = (energy_kev[n - 1] - energy_kev[0]) / ((n - 1) as f64);
    if !de.is_finite() || de <= 0.0 {
        return (0.0, 0.0);
    }
    let total_line_area: f64 = line_flux[..n].iter().sum::<f64>() * de;
    if !total_line_area.is_finite() || total_line_area <= 0.0 {
        return (0.0, 0.0);
    }

    // Normalize y to O(1) for clean numerical conditioning
    let inv_peak_val = 1.0 / peak_val;
    let y_norm: Vec<f64> = line_flux.iter().map(|&v| v * inv_peak_val).collect();
    let inv_sqrt_2pi = 1.0 / (2.0 * std::f64::consts::PI).sqrt();
    let sigma_lsf2 = sigma_lsf * sigma_lsf;
    let e_grid_min = energy_kev[0];
    let inv_de = 1.0 / de;
    let inv_c_kms = 1.0 / C_KMS;
    let inv_rel_sum = 1.0 / rel_sum;
    let inv_e0_rest = 1.0 / e0_rest;
    let n_comps = comps.len();
    debug_assert!(n_comps <= 4);
    let mut comp_weight_norm = [0.0_f64; 4];
    let mut comp_ratio2 = [0.0_f64; 4];
    let mut comp_e_obs = [0.0_f64; 4];
    for (ci, c) in comps.iter().enumerate() {
        let ratio = c.energy_kev * inv_e0_rest;
        comp_weight_norm[ci] = c.rel_strength * inv_rel_sum * inv_sqrt_2pi;
        comp_ratio2[ci] = ratio * ratio;
        comp_e_obs[ci] = c.energy_kev * inv_1pz;
    }

    // Evaluate multiplet Gaussian model M(E; amp, v_bulk, sigma_obs) with 8.5-sigma windowing
    // (exp(-0.5 * 8.5^2) ~ 2e-16 < f64 machine epsilon).
    let eval_model = |amp: f64, v_bulk: f64, sigma_obs: f64, out: &mut [f64]| {
        out.fill(0.0);
        let doppler = 1.0 - v_bulk * inv_c_kms;
        let non_lsf2 = (sigma_obs * sigma_obs - sigma_lsf2).max(0.0);
        for ci in 0..n_comps {
            let mu = comp_e_obs[ci] * doppler;
            let sig = (sigma_lsf2 + comp_ratio2[ci] * non_lsf2).sqrt().max(1e-7);
            let span = 8.5 * sig;
            let j0_f = (mu - span - e_grid_min) * inv_de;
            let j1_f = (mu + span - e_grid_min) * inv_de;
            if j1_f < 0.0 || j0_f > (n - 1) as f64 {
                continue;
            }
            let j0 = (j0_f.floor() as isize).max(0) as usize;
            let j1 = (j1_f.ceil() as isize).min((n - 1) as isize) as usize;
            let pref = amp * comp_weight_norm[ci] / sig;
            let inv_2s2 = 0.5 / (sig * sig);
            add_gaussian_recurrence(
                out,
                e_grid_min,
                de,
                inv_de,
                j0,
                j1,
                mu,
                pref,
                inv_2s2,
            );
        }
    };

    // Step 1: Coarse moment / matched-filter scan for (v_bulk, sigma_obs) initialization.
    // Because ||y - a*m||^2 = ||y||^2 + a*(a*mm - 2*ym) and ||y||^2 is constant across all
    // candidates, minimizing a*(a*mm - 2*ym) avoids a second O(n) residual pass in all 324 scans.
    let mut best_v = 0.0_f64;
    let mut best_s = (sigma_lsf * 1.4).max(e0_obs * 50.0 * inv_c_kms);
    let mut best_amp = total_line_area * inv_peak_val;
    let mut best_err_delta = f64::INFINITY;
    let mut m0 = vec![0.0_f64; n];

    let s_candidates = [
        (sigma_lsf2 + (e0_obs * 50.0 * inv_c_kms).powi(2)).sqrt(),
        (sigma_lsf2 + (e0_obs * 150.0 * inv_c_kms).powi(2)).sqrt(),
        (sigma_lsf2 + (e0_obs * 300.0 * inv_c_kms).powi(2)).sqrt(),
        (sigma_lsf2 + (e0_obs * 550.0 * inv_c_kms).powi(2)).sqrt(),
    ];

    for &s_try in &s_candidates {
        for iv in -40..=40 {
            let v_try = (iv as f64) * 35.0;
            eval_model(1.0, v_try, s_try, &mut m0);
            let mut ym = 0.0_f64;
            let mut mm = 0.0_f64;
            for j in 0..n {
                let mj = m0[j];
                ym += y_norm[j] * mj;
                mm += mj * mj;
            }
            if mm <= 1e-18 {
                continue;
            }
            let a_opt = (ym / mm).max(1e-12);
            let err_delta = a_opt * (a_opt * mm - 2.0 * ym);
            if err_delta < best_err_delta {
                best_err_delta = err_delta;
                best_v = v_try;
                best_s = s_try;
                best_amp = a_opt;
            }
        }
    }

    // Step 2: Damped Gauss-Newton (Levenberg-Marquardt) refinement in (amp, v_bulk, sigma_obs).
    // Evaluates `m0` once before the loop, swaps `m0` <-> `m_try` on accepted steps, and caches
    // the undamped normal equations `(h_base, g)` across rejected steps where parameters are unchanged.
    let mut amp = best_amp;
    let mut v_bulk = best_v;
    let mut sigma_obs = best_s;
    let mut lambda_lm = 1.0e-3_f64;
    eval_model(amp, v_bulk, sigma_obs, &mut m0);
    let mut cur_err = 0.0_f64;
    for j in 0..n {
        let r = y_norm[j] - m0[j];
        cur_err += r * r;
    }

    let mut mv = vec![0.0_f64; n];
    let mut ms = vec![0.0_f64; n];
    let mut m_try = vec![0.0_f64; n];
    let mut h_base = [[0.0_f64; 3]; 3];
    let mut g = [0.0_f64; 3];
    let mut need_jacobian = true;
    let lo_s = sigma_lsf * 0.995;
    let hi_s = (0.15 * e0_obs).max(lo_s * 1.5);

    for _iter in 0..30 {
        if need_jacobian {
            let dv = 1.0_f64; // 1 km/s finite-difference step
            let ds = (sigma_obs * 1.0e-3).max(1.0e-7);
            eval_model(amp, v_bulk + dv, sigma_obs, &mut mv);
            eval_model(amp, v_bulk, sigma_obs + ds, &mut ms);

            // Normal equations J^T J (symmetric 3x3) and J^T r (3)
            let inv_amp = 1.0 / amp.max(1e-12);
            let inv_ds = 1.0 / ds;
            let mut h00 = 0.0_f64;
            let mut h01 = 0.0_f64;
            let mut h02 = 0.0_f64;
            let mut h11 = 0.0_f64;
            let mut h12 = 0.0_f64;
            let mut h22 = 0.0_f64;
            g = [0.0_f64; 3];
            for j in 0..n {
                let m0j = m0[j];
                let r = y_norm[j] - m0j;
                let j0 = m0j * inv_amp;
                let j1 = mv[j] - m0j; // dv == 1.0
                let j2 = (ms[j] - m0j) * inv_ds;
                g[0] += j0 * r;
                g[1] += j1 * r;
                g[2] += j2 * r;
                h00 += j0 * j0;
                h01 += j0 * j1;
                h02 += j0 * j2;
                h11 += j1 * j1;
                h12 += j1 * j2;
                h22 += j2 * j2;
            }
            h_base = [[h00, h01, h02], [h01, h11, h12], [h02, h12, h22]];
            need_jacobian = false;
        }

        // Apply LM damping to a copy of h_base
        let mut h = h_base;
        for (p, row) in h.iter_mut().enumerate() {
            row[p] += lambda_lm * row[p].max(1e-12);
        }

        let Some(delta) = solve_3x3(h, g) else {
            break;
        };
        if !delta.iter().all(|v| v.is_finite()) {
            break;
        }

        let next_amp = (amp + delta[0]).max(1e-12);
        let next_v = (v_bulk + delta[1]).clamp(-3000.0, 3000.0);
        let next_s = (sigma_obs + delta[2]).clamp(lo_s, hi_s);

        eval_model(next_amp, next_v, next_s, &mut m_try);
        let mut next_err = 0.0_f64;
        for j in 0..n {
            let r = y_norm[j] - m_try[j];
            next_err += r * r;
        }

        if next_err < cur_err {
            let improved = cur_err - next_err;
            amp = next_amp;
            v_bulk = next_v;
            sigma_obs = next_s;
            cur_err = next_err;
            std::mem::swap(&mut m0, &mut m_try);
            need_jacobian = true;
            lambda_lm = (lambda_lm * 0.35).max(1e-9);
            if improved < 1e-12 * cur_err.max(1e-12) && delta[1].abs() < 1e-3 {
                break;
            }
        } else {
            lambda_lm = (lambda_lm * 5.0).min(1e6);
        }
    }

    // Step 3: Exact Gaussian deconvolution of thermal + instrumental LSF width
    let ion_mass_kev = complex.ion_mass_amu() * AMU_KEV;
    let sigma_th_mw = e0_obs * (t_emit_kev.max(0.0) / ion_mass_kev).sqrt();
    let sigma_turb_e2 = (sigma_obs * sigma_obs - sigma_th_mw * sigma_th_mw - sigma_lsf2).max(0.0);
    let sigma_turb_kms = C_KMS * sigma_turb_e2.sqrt() / e0_obs;

    (
        if v_bulk.is_finite() { v_bulk } else { 0.0 },
        if sigma_turb_kms.is_finite() {
            sigma_turb_kms
        } else {
            0.0
        },
    )
}

/// Solve a 3x3 linear system `A x = b` via Gaussian elimination with partial pivoting.
fn solve_3x3(mut a: [[f64; 3]; 3], mut b: [f64; 3]) -> Option<[f64; 3]> {
    for col in 0..3 {
        let mut piv = col;
        let mut max_abs = a[col][col].abs();
        for (row, a_row) in a.iter().enumerate().skip(col + 1) {
            if a_row[col].abs() > max_abs {
                max_abs = a_row[col].abs();
                piv = row;
            }
        }
        if max_abs < 1e-24 || !max_abs.is_finite() {
            return None;
        }
        if piv != col {
            a.swap(col, piv);
            b.swap(col, piv);
        }
        let diag = a[col][col];
        for row in (col + 1)..3 {
            let factor = a[row][col] / diag;
            for k in col..3 {
                a[row][k] -= factor * a[col][k];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = [0.0_f64; 3];
    for i in (0..3).rev() {
        let mut s = b[i];
        for k in (i + 1)..3 {
            s -= a[i][k] * x[k];
        }
        x[i] = s / a[i][i];
        if !x[i].is_finite() {
            return None;
        }
    }
    Some(x)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_extract_beam_cells_ignores_bridge_meta_center() {
        // HDF5 bridge (CGS1) snapshots: cells centred on [0, 0, 0], meta.center_kpc in box coords.
        let mut snap = GasSnapshot::generate_synthetic_cgm(20_000, 11);
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        let (r, u, l) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let local = extract_beam_cells(&snap, r, u, l, 0.0, 0.0, 30.0).len();
        snap.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        let bridged = extract_beam_cells(&snap, r, u, l, 0.0, 0.0, 30.0).len();
        assert!(local > 0);
        assert_eq!(local, bridged);
    }

    fn synthetic_turbulent_beam(
        n_cells: usize,
        v_bulk_kms: f64,
        sigma_turb_kms: f64,
        temp_kev: f64,
    ) -> Vec<XrayBeamCell> {
        // Deterministic quasi-exact Gaussian velocity sampling (zero-mean, exact unit variance)
        // via inverse normal quantile so sample mean == v_bulk and sample std == sigma_turb!
        let mut raw_z = Vec::with_capacity(n_cells);
        let mut state: u64 = 0x517C_C1B7_2722_0A95;
        let mut next_u = || -> f64 {
            state = state.wrapping_add(0x9E37_79B9_7F4A_7C15);
            let mut z = state;
            z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
            (((z ^ (z >> 31)) >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
        };
        for _ in 0..n_cells {
            let u1 = next_u().max(1e-12);
            let u2 = next_u();
            let g = (-2.0 * u1.ln()).sqrt() * (std::f64::consts::TAU * u2).cos();
            raw_z.push(g);
        }
        let mean = raw_z.iter().sum::<f64>() / (n_cells as f64);
        let var = raw_z
            .iter()
            .map(|&v| (v - mean) * (v - mean))
            .sum::<f64>()
            / (n_cells as f64);
        let std = var.sqrt();
        let temp_k = temp_kev / K_B_KEV_K;
        raw_z
            .into_iter()
            .map(|g| {
                let v_los = v_bulk_kms + sigma_turb_kms * ((g - mean) / std);
                XrayBeamCell {
                    ne_cm3: 0.012,
                    nh_cm3: 0.010,
                    temp_k,
                    metallicity_zsun: 0.5,
                    line_metallicity_zsun: 0.5,
                    v_los_kms: v_los,
                    vol_cm3: 1.0e64,
                }
            })
            .collect()
    }

    #[test]
    fn test_microcalorimeter_kinematic_recovery_xrism_xifu_lem() {
        let true_v = 180.0_f64;
        let true_sig = 220.0_f64;
        let temp_kev = 4.0_f64;
        let cells = synthetic_turbulent_beam(4_000, true_v, true_sig, temp_kev);

        for instrument in [
            XrayInstrument::XrismResolve,
            XrayInstrument::AthenaXifu,
            XrayInstrument::Lem,
        ] {
            let cfg = XraySynthesisConfig {
                instrument,
                line_complex: XrayLineComplex::FeXXV,
                redshift: 0.0,
                num_bins: 640,
            };
            let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
            assert!((spec.true_v_bulk_kms - true_v).abs() < 1e-6);
            assert!((spec.true_sigma_turb_kms - true_sig).abs() < 1e-6);
            assert!((spec.t_sl_kev - temp_kev).abs() < 1e-4);
            assert!(spec.lx_soft_erg_s > 0.0 && spec.lx_hard_erg_s > 0.0);

            let v_rel_err = ((spec.recovered_v_bulk_kms - true_v) / true_v).abs();
            let sig_rel_err = ((spec.recovered_sigma_turb_kms - true_sig) / true_sig).abs();
            assert!(
                v_rel_err < 0.05,
                "{}: v_bulk recovery error {:.2}% (got {:.2}, expected {:.2})",
                instrument.label(),
                v_rel_err * 100.0,
                spec.recovered_v_bulk_kms,
                true_v
            );
            assert!(
                sig_rel_err < 0.05,
                "{}: sigma_turb recovery error {:.2}% (got {:.2}, expected {:.2})",
                instrument.label(),
                sig_rel_err * 100.0,
                spec.recovered_sigma_turb_kms,
                true_sig
            );
        }
    }

    #[test]
    fn test_microcalorimeter_soft_cgm_ovii_triplet_recovery() {
        // Warm-hot CGM beam at T = 0.18 keV (~2.1e6 K) for LEM O VII triplet
        let true_v = -95.0_f64;
        let true_sig = 85.0_f64;
        let cells = synthetic_turbulent_beam(2_500, true_v, true_sig, 0.18);
        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::Lem,
            line_complex: XrayLineComplex::OVII,
            redshift: 0.0,
            num_bins: 640,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
        assert_eq!(spec.line_markers.len(), 3);
        assert!(((spec.recovered_v_bulk_kms - true_v) / true_v).abs() < 0.05);
        assert!(((spec.recovered_sigma_turb_kms - true_sig) / true_sig).abs() < 0.05);
    }

    #[test]
    fn test_ccd_vs_microcalorimeter_peak_contrast() {
        let cells = synthetic_turbulent_beam(1_000, 50.0, 140.0, 4.0);
        let xrism = synthesize_xray_microcalorimeter(
            &cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::XrismResolve,
                line_complex: XrayLineComplex::FeXXV,
                redshift: 0.0,
                num_bins: 640,
            },
        );
        let acis = synthesize_xray_microcalorimeter(
            &cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::ChandraAcis,
                line_complex: XrayLineComplex::FeXXV,
                redshift: 0.0,
                num_bins: 640,
            },
        );
        let peak_xrism = xrism.flux.iter().copied().fold(0.0_f64, f64::max);
        let peak_acis = acis.flux.iter().copied().fold(0.0_f64, f64::max);
        assert!(
            peak_xrism > peak_acis * 4.0,
            "XRISM 5 eV should show dramatically sharper Fe XXV peak than Chandra ACIS 130 eV ({peak_xrism} vs {peak_acis})"
        );
    }

    #[test]
    fn test_microcalorimeter_bremsstrahlung_recurrence_parity() {
        let cells = vec![
            XrayBeamCell {
                temp_k: 2.0e6,
                ne_cm3: 1.5e-3,
                nh_cm3: 1.2e-3,
                metallicity_zsun: 0.3,
                line_metallicity_zsun: 0.3,
                v_los_kms: -45.0,
                vol_cm3: 1.0e66,
            },
            XrayBeamCell {
                temp_k: 4.5e7,
                ne_cm3: 3.0e-3,
                nh_cm3: 2.5e-3,
                metallicity_zsun: 0.8,
                line_metallicity_zsun: 0.8,
                v_los_kms: 110.0,
                vol_cm3: 2.0e66,
            },
            XrayBeamCell {
                temp_k: 1.2e8,
                ne_cm3: 8.0e-4,
                nh_cm3: 7.0e-4,
                metallicity_zsun: 0.5,
                line_metallicity_zsun: 0.5,
                v_los_kms: 15.0,
                vol_cm3: 5.0e65,
            },
        ];
        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.25,
            num_bins: 2048,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
        assert_eq!(spec.energy_kev.len(), 2048);

        // Compute direct reference continuum using brems_gaunt_factor and (-x).exp() per bin
        let z = cfg.redshift;
        let mut ref_cont = vec![0.0_f64; spec.energy_kev.len()];
        for cell in &cells {
            let t_k = cell.temp_k;
            let t_kev = t_k * K_B_KEV_K;
            let ne_nh_v = cell.ne_cm3 * cell.nh_cm3 * cell.vol_cm3;
            let cont_pref = BREMS_PREFACTOR_CGS * ne_nh_v * t_k.sqrt().recip() * (1.0 + z);
            for (j, &e_obs) in spec.energy_kev.iter().enumerate() {
                let e_rest = e_obs * (1.0 + z);
                let x = e_rest / t_kev;
                if x < 70.0 {
                    let g_ff = brems_gaunt_factor(e_rest, t_kev);
                    ref_cont[j] += cont_pref * g_ff * (-x).exp();
                }
            }
        }

        let mut max_rel = 0.0_f64;
        for (&got, &expected) in spec.continuum.iter().zip(ref_cont.iter()) {
            let rel = (got - expected).abs() / expected.abs().max(1e-30);
            if rel > max_rel {
                max_rel = rel;
            }
        }
        assert!(
            max_rel <= 1e-12,
            "bremsstrahlung continuum recurrence parity exceeded 1e-12: max_rel={max_rel:.3e}"
        );
    }

    #[test]
    fn microcalorimeter_recovery_handles_broad_lsf_at_high_redshift() {
        let cells = vec![XrayBeamCell {
            temp_k: 2.5e6,
            ne_cm3: 2.0e-3,
            nh_cm3: 1.7e-3,
            metallicity_zsun: 0.6,
            line_metallicity_zsun: 0.6,
            v_los_kms: 45.0,
            vol_cm3: 1.0e66,
        }];
        for (instrument, redshift) in [
            (XrayInstrument::ChandraAcis, 0.8),
            (XrayInstrument::Erosita, 1.6),
        ] {
            let cfg = XraySynthesisConfig {
                instrument,
                line_complex: XrayLineComplex::OVII,
                redshift,
                num_bins: 512,
            };
            let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
            assert!(
                spec.recovered_v_bulk_kms.is_finite(),
                "v_bulk should be finite for {instrument:?} at z={redshift}"
            );
            assert!(
                spec.recovered_sigma_turb_kms.is_finite(),
                "sigma_turb should be finite for {instrument:?} at z={redshift}"
            );
        }
    }

    #[test]
    fn amu_kev_matches_xrism_sz_unified_atomic_mass_unit() {
        assert!(
            (AMU_KEV - crate::xrism_sz::XRISM_AMU_KEV).abs() < 1e-6,
            "xray::AMU_KEV={AMU_KEV} must match xrism_sz::XRISM_AMU_KEV={}",
            crate::xrism_sz::XRISM_AMU_KEV
        );
        // Verify Fe XXV thermal broadening uses AMU_KEV rather than M_P_KEV
        assert!((XrayLineComplex::FeXXV.ion_mass_amu() * AMU_KEV - crate::xrism_sz::XRISM_FE_MASS_KEV).abs() < 1e-3);
    }

    #[test]
    fn test_bremsstrahlung_emissivity_cgs_monotonic_and_guards() {
        assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1.0e4, 1.0), 0.0);
        assert_eq!(bremsstrahlung_emissivity_cgs(0.0, 1e-3, 1.0e7, 1.0), 0.0);
        assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1.0e7, -1.0), 0.0);

        let e_low = bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1.0e7, 1.0);
        let e_high = bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1.0e7, 5.0);
        assert!(e_low.is_finite() && e_low > 0.0);
        assert!(e_high.is_finite() && e_high > 0.0);
        assert!(e_low > e_high, "bremsstrahlung emissivity must decay with photon energy");
    }

    #[test]
    fn test_xray_fused_cooling_tsl_and_line_emissivity_parity() {
        let cells = vec![
            XrayBeamCell {
                temp_k: 2.5e5,
                ne_cm3: 4.0e-4,
                nh_cm3: 3.3e-4,
                metallicity_zsun: 0.25,
                line_metallicity_zsun: 0.25,
                v_los_kms: -60.0,
                vol_cm3: 1.5e65,
            },
            XrayBeamCell {
                temp_k: 2.1e6,
                ne_cm3: 1.8e-3,
                nh_cm3: 1.5e-3,
                metallicity_zsun: 0.6,
                line_metallicity_zsun: 0.6,
                v_los_kms: 35.0,
                vol_cm3: 2.0e66,
            },
            XrayBeamCell {
                temp_k: 4.8e7,
                ne_cm3: 3.2e-3,
                nh_cm3: 2.7e-3,
                metallicity_zsun: 0.85,
                line_metallicity_zsun: 0.85,
                v_los_kms: 145.0,
                vol_cm3: 3.0e66,
            },
            XrayBeamCell {
                temp_k: 1.8e8,
                ne_cm3: 9.0e-4,
                nh_cm3: 7.5e-4,
                metallicity_zsun: 0.4,
                line_metallicity_zsun: 0.4,
                v_los_kms: -120.0,
                vol_cm3: 8.0e65,
            },
        ];

        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.12,
            num_bins: 640,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);

        // Direct reference calculation using standalone public functions and powf(-0.75)
        let mut ref_lx_soft = 0.0_f64;
        let mut ref_lx_hard = 0.0_f64;
        let mut ref_tsl_num = 0.0_f64;
        let mut ref_tsl_den = 0.0_f64;
        let mut ref_w_line = 0.0_f64;
        let mut ref_w_v = 0.0_f64;
        for c in &cells {
            let ne_nh_v = c.ne_cm3 * c.nh_cm3 * c.vol_cm3;
            ref_lx_soft += ne_nh_v * xray_cooling_soft_cgs(c.temp_k, c.metallicity_zsun);
            ref_lx_hard += ne_nh_v * xray_cooling_hard_cgs(c.temp_k, c.metallicity_zsun);
            if c.temp_k >= TSL_T_MIN_K {
                let w_sl = ne_nh_v * c.temp_k.powf(-0.75);
                ref_tsl_num += w_sl * (c.temp_k * K_B_KEV_K);
                ref_tsl_den += w_sl;
            }
            let l_line = line_complex_emissivity_cgs(
                cfg.line_complex,
                c.ne_cm3,
                c.nh_cm3,
                c.temp_k,
                c.metallicity_zsun,
            ) * c.vol_cm3;
            ref_w_line += l_line;
            ref_w_v += l_line * c.v_los_kms;
        }
        let ref_tsl = ref_tsl_num / ref_tsl_den;
        let ref_v_bulk = ref_w_v / ref_w_line;

        assert!(
            ((spec.lx_soft_erg_s - ref_lx_soft) / ref_lx_soft).abs() <= 1e-13,
            "soft X-ray luminosity parity drift: got {} vs ref {}",
            spec.lx_soft_erg_s,
            ref_lx_soft
        );
        assert!(
            ((spec.lx_hard_erg_s - ref_lx_hard) / ref_lx_hard).abs() <= 1e-13,
            "hard X-ray luminosity parity drift: got {} vs ref {}",
            spec.lx_hard_erg_s,
            ref_lx_hard
        );
        assert!(
            ((spec.t_sl_kev - ref_tsl) / ref_tsl).abs() <= 1e-13,
            "T_sl parity drift: got {} vs ref {}",
            spec.t_sl_kev,
            ref_tsl
        );
        assert!(
            (spec.true_v_bulk_kms - ref_v_bulk).abs() <= 1e-11,
            "true_v_bulk_kms parity drift: got {} vs ref {}",
            spec.true_v_bulk_kms,
            ref_v_bulk
        );
    }

    #[test]
    fn test_wave108e_xray_batch64_golden_parity() {
        // 1. Soft & hard cooling power-of-exp parity vs direct exp calls
        for &(t_k, z_met) in &[(1.5e6, 0.3), (8.0e6, 0.8), (4.5e7, 0.5), (1.2e8, 1.0)] {
            let t_kev = t_k * K_B_KEV_K;
            let log_t = t_k.log10();
            let boltz_soft = ((-0.5 / t_kev).exp() * SOFT_LINE_BOLTZ_NORM).min(1.0);
            let soft_ref = BREMS_PREFACTOR_CGS
                * t_k.sqrt().recip()
                * brems_gaunt_factor(1.0, t_kev)
                * t_kev
                * ((-0.5 / t_kev).exp() - (-2.0 / t_kev).exp()).max(0.0)
                + z_met
                    * boltz_soft
                    * (2.8e-23 * (-0.5 * ((log_t - 6.45) / 0.42).powi(2)).exp()
                        + 1.6e-23 * (-0.5 * ((log_t - 7.05) / 0.35).powi(2)).exp());
            let soft_opt = xray_cooling_soft_cgs(t_k, z_met);
            assert!((soft_opt - soft_ref).abs() / soft_ref <= 1e-12);

            let boltz_hard = ((-2.0 / t_kev).exp() * HARD_LINE_BOLTZ_NORM).min(1.0);
            let hard_ref = BREMS_PREFACTOR_CGS
                * t_k.sqrt().recip()
                * brems_gaunt_factor(4.5, t_kev)
                * t_kev
                * ((-2.0 / t_kev).exp() - (-10.0 / t_kev).exp()).max(0.0)
                + z_met * boltz_hard * 4.5e-24 * (-0.5 * ((log_t - 7.65) / 0.35).powi(2)).exp();
            let hard_opt = xray_cooling_hard_cgs(t_k, z_met);
            assert!((hard_opt - hard_ref).abs() / hard_ref <= 1e-12);
        }

        // 2. Full synthesis + cached-LM kinematic recovery parity
        let cells: Vec<XrayBeamCell> = (0..64)
            .map(|i| {
                let phase = (i as f64 - 31.5) / 31.5;
                XrayBeamCell {
                    ne_cm3: 5.0e-3 * (1.0 + 0.2 * phase * phase),
                    nh_cm3: 4.3e-3 * (1.0 + 0.2 * phase * phase),
                    temp_k: 4.0e7 * (1.0 + 0.1 * phase),
                    metallicity_zsun: 0.45,
                    line_metallicity_zsun: 0.45,
                    v_los_kms: 180.0 + 210.0 * phase,
                    vol_cm3: 1.0e66,
                }
            })
            .collect();
        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.05,
            num_bins: 320,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
        assert_eq!(spec.flux.len(), 320);
        assert_eq!(spec.intrinsic_flux.len(), 320);
        assert!(spec.flux.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(
            (spec.recovered_v_bulk_kms - spec.true_v_bulk_kms).abs() < 15.0,
            "recovered v_bulk={} vs true={}",
            spec.recovered_v_bulk_kms,
            spec.true_v_bulk_kms
        );
        assert!(
            (spec.recovered_sigma_turb_kms - spec.true_sigma_turb_kms).abs() < 25.0,
            "recovered sigma_turb={} vs true={}",
            spec.recovered_sigma_turb_kms,
            spec.true_sigma_turb_kms
        );
    }

    #[test]
    fn test_wave108a_xray_golden_parity() {
        // Verify peak-centered outward Gaussian recurrence with 32-bin re-anchoring matches direct
        // exp() evaluation to <= 1e-12 across narrow, moderate, and 1024-bin wide profiles.
        let n = 1024usize;
        let e_min = 6.4_f64;
        let e_max = 6.9_f64;
        let de = (e_max - e_min) / ((n - 1) as f64);
        let inv_de = 1.0 / de;

        for &(mu, sigma, amp) in &[
            (6.7004_f64, 0.0012_f64, 1.75e-3_f64),
            (6.6521, 0.015, 4.2e-4),
            (6.4100, 0.045, 9.1e-5),
            (6.8950, 0.032, 3.3e-4),
        ] {
            let inv_2s2 = 0.5 / (sigma * sigma);
            let span = 8.5 * sigma;
            let j0 = (((mu - span - e_min) * inv_de).floor() as isize).max(0) as usize;
            let j1 = (((mu + span - e_min) * inv_de).ceil() as isize)
                .min((n - 1) as isize)
                .max(0) as usize;
            let mut opt = vec![0.0_f64; n];
            add_gaussian_recurrence(
                &mut opt,
                e_min,
                de,
                inv_de,
                j0,
                j1,
                mu,
                amp,
                inv_2s2,
            );
            let mut max_rel = 0.0_f64;
            for (k, &opt_v) in opt[j0..=j1].iter().enumerate() {
                let d = (e_min - mu) + ((j0 + k) as f64) * de;
                let ref_v = amp * (-d * d * inv_2s2).exp();
                let rel = (opt_v - ref_v).abs() / ref_v.max(amp * 1e-12);
                max_rel = max_rel.max(rel);
            }
            assert!(
                max_rel <= 1.0e-12,
                "Gaussian recurrence parity drift for mu={mu}, sigma={sigma}: max_rel={max_rel:e}"
            );
        }

        // End-to-end kinematic recovery & flux conservation check
        let cells = synthetic_turbulent_beam(600, 210.0, 185.0, 4.2);
        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.045,
            num_bins: 512,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
        assert_eq!(spec.flux.len(), 512);
        assert_eq!(spec.intrinsic_flux.len(), 512);
        assert!((spec.recovered_v_bulk_kms - spec.true_v_bulk_kms).abs() < 25.0);
        assert!((spec.recovered_sigma_turb_kms - spec.true_sigma_turb_kms).abs() < 40.0);
    }

    #[test]
    fn test_xray_batch66_golden_parity() {
        let cells: Vec<XrayBeamCell> = (0..48)
            .map(|i| {
                let frac = i as f64 / 47.0;
                XrayBeamCell {
                    ne_cm3: 3.0e-3 * (1.0 + 0.4 * frac),
                    nh_cm3: 2.6e-3 * (1.0 + 0.4 * frac),
                    temp_k: 2.5e7 * (0.7 + 0.6 * frac),
                    metallicity_zsun: 0.45 + 0.25 * frac,
                    line_metallicity_zsun: 0.45 + 0.25 * frac,
                    v_los_kms: 185.0 + 140.0 * ((i as f64 * 0.9).sin()),
                    vol_cm3: 2.0e64 * (1.0 + 0.2 * frac),
                }
            })
            .collect();
        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.05,
            num_bins: 512,
        };
        let spec = synthesize_xray_microcalorimeter(&cells, &cfg);

        // Verify soft/hard X-ray luminosities against scalar cooling functions to <= 1e-12
        let mut ref_lx_soft = 0.0;
        let mut ref_lx_hard = 0.0;
        for c in &cells {
            let ne_nh_v = c.ne_cm3 * c.nh_cm3 * c.vol_cm3;
            ref_lx_soft += ne_nh_v * xray_cooling_soft_cgs(c.temp_k, c.metallicity_zsun);
            ref_lx_hard += ne_nh_v * xray_cooling_hard_cgs(c.temp_k, c.metallicity_zsun);
        }
        assert!((spec.lx_soft_erg_s - ref_lx_soft).abs() / ref_lx_soft <= 1.0e-12);
        assert!((spec.lx_hard_erg_s - ref_lx_hard).abs() / ref_lx_hard <= 1.0e-12);

        // Verify flux >= continuum and continuum matches direct bremsstrahlung_emissivity_cgs to <= 1e-12
        let one_plus_z = 1.0 + cfg.redshift;
        for (j, &e_obs) in spec.energy_kev.iter().enumerate() {
            assert!(spec.flux[j] >= spec.continuum[j]);
            assert!(spec.intrinsic_flux[j] >= spec.continuum[j]);
            if j % 32 == 0 {
                let mut ref_cont = 0.0;
                let e_rest = e_obs * one_plus_z;
                for c in &cells {
                    ref_cont += bremsstrahlung_emissivity_cgs(c.ne_cm3, c.nh_cm3, c.temp_k, e_rest)
                        * c.vol_cm3
                        * one_plus_z;
                }
                assert!(
                    (spec.continuum[j] - ref_cont).abs() / ref_cont.max(1e-30) <= 1.0e-12,
                    "continuum parity mismatch at bin {}: got {}, ref {}",
                    j,
                    spec.continuum[j],
                    ref_cont
                );
            }
        }

        // Verify kinematic recovery agrees tightly with true beam bulk velocity and turbulence
        assert!((spec.recovered_v_bulk_kms - spec.true_v_bulk_kms).abs() < 5.0);
        assert!((spec.recovered_sigma_turb_kms - spec.true_sigma_turb_kms).abs() < 15.0);
    }

    #[test]
    fn test_r20_cooling_boltzmann_suppression_and_brems_prefactor() {
        // 1. Soft X-ray (0.5-2 keV) cooling must be strongly suppressed for warm 1e5-3.16e5 K gas
        // where kT <= 27 eV << 0.5 keV (0.5/kT >= 18.3).
        let peak_soft = xray_cooling_soft_cgs(10.0_f64.powf(6.45), 1.0);
        let warm_3e5_soft = xray_cooling_soft_cgs(10.0_f64.powf(5.5), 1.0);
        let warm_1e5_soft = xray_cooling_soft_cgs(1.0e5, 1.0);
        assert!(peak_soft > 2.0e-23, "peak soft cooling = {peak_soft:e}");
        assert!(
            warm_3e5_soft < 1.0e-6 * peak_soft,
            "3.16e5 K soft cooling must be suppressed << peak: got {warm_3e5_soft:e} vs {peak_soft:e}"
        );
        assert!(
            warm_1e5_soft < 1.0e-20 * peak_soft,
            "1e5 K soft cooling must be negligible: got {warm_1e5_soft:e}"
        );

        // 2. Hard X-ray (2-10 keV) cooling must be strongly suppressed at T = 1e6 K (kT = 86 eV << 2 keV).
        let peak_hard = xray_cooling_hard_cgs(10.0_f64.powf(7.65), 1.0);
        let cool_1e6_hard = xray_cooling_hard_cgs(1.0e6, 1.0);
        assert!(peak_hard > 4.0e-24, "peak hard cooling = {peak_hard:e}");
        assert!(
            cool_1e6_hard < 1.0e-10 * peak_hard,
            "1e6 K hard cooling must be suppressed << peak: got {cool_1e6_hard:e} vs {peak_hard:e}"
        );

        // 3. Cosmic H+He bremsstrahlung normalization matches Rybicki & Lightman Eq. (5.14b)
        // for X_H = 0.76, Y = 0.24: sum(Z_i^2 n_i)/n_H = 1 + Y/X = 1.3158 -> 2.177e-20.
        let rl_pure_h = 1.6544e-20_f64;
        let rl_cosmic = rl_pure_h * (1.0 + (1.0 - X_HYDROGEN) / X_HYDROGEN);
        let rel_diff = (BREMS_PREFACTOR_CGS - rl_cosmic).abs() / rl_cosmic;
        assert!(
            rel_diff < 1e-3,
            "BREMS_PREFACTOR_CGS ({BREMS_PREFACTOR_CGS:e}) should match Rybicki & Lightman cosmic H+He ({rl_cosmic:e}), diff={rel_diff:e}"
        );

        // 4. TSL_T_MIN_K matches Mazzotta+04 0.5 keV validity threshold (~5.802e6 K).
        let tsl_min_kev = TSL_T_MIN_K * K_B_KEV_K;
        assert!((tsl_min_kev - 0.5).abs() < 1e-9);
    }

    #[test]
    fn test_r20_non_finite_inputs_do_not_poison_outputs() {
        // Standalone helpers must return finite 0.0 (or 1.0 for Gaunt) on NaN / Inf.
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(bremsstrahlung_emissivity_cgs(bad, 1e-3, 1e7, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, bad, 1e7, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, bad, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1e7, bad), 0.0);
            assert_eq!(xray_cooling_soft_cgs(bad, 1.0), 0.0);
            assert_eq!(xray_cooling_hard_cgs(bad, 1.0), 0.0);
            assert!(xray_cooling_soft_cgs(1e7, bad).is_finite());
            assert!(xray_cooling_hard_cgs(4e7, bad).is_finite());
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, bad, 1e-3, 4e7, 1.0),
                0.0
            );
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e-3, 1e-3, bad, 1.0),
                0.0
            );
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e-3, 1e-3, 4e7, bad),
                0.0
            );
            assert!(brems_gaunt_factor(bad, 1.0).is_finite());
            assert!(brems_gaunt_factor(1.0, bad).is_finite());
        }

        // cell_volume_kpc3 hsml_kpc fallback with valid and non-finite hsml.
        let mut snap = GasSnapshot::generate_synthetic_icm(32, 99);
        snap.mass_msun[0] = 0.0;
        snap.hsml_kpc[0] = 4.0;
        let expected_v = (4.0 / 3.0) * std::f64::consts::PI * 2.0_f64.powi(3);
        assert!((cell_volume_kpc3(&snap, 0) - expected_v).abs() < 1e-9);
        snap.mass_msun[1] = 0.0;
        snap.hsml_kpc[1] = f32::INFINITY;
        let v_inf = cell_volume_kpc3(&snap, 1);
        assert!(v_inf.is_finite() && v_inf > 0.0);
        snap.mass_msun[2] = 0.0;
        snap.hsml_kpc[2] = f32::NAN;
        let v_nan = cell_volume_kpc3(&snap, 2);
        assert!(v_nan.is_finite() && v_nan > 0.0);

        // Poison snapshot cells with NaN/Inf velocities and thermo fields; extract_beam_cells must drop them.
        snap.vx_kms[3] = f32::NAN;
        snap.vy_kms[4] = f32::INFINITY;
        snap.temp_k[5] = f32::NAN;
        snap.nh_cm3[6] = f32::INFINITY;
        snap.metallicity_zsun[7] = f32::NAN;
        let extracted = extract_beam_cells(
            &snap,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            0.0,
            0.0,
            500.0,
        );
        assert!(!extracted.is_empty());
        for c in &extracted {
            assert!(c.ne_cm3.is_finite());
            assert!(c.nh_cm3.is_finite());
            assert!(c.temp_k.is_finite());
            assert!(c.metallicity_zsun.is_finite());
            assert!(c.v_los_kms.is_finite());
            assert!(c.vol_cm3.is_finite());
        }

        // Direct synthesis with poisoned XrayBeamCell entries alongside valid cells must stay finite.
        let mut cells = synthetic_turbulent_beam(128, 120.0, 180.0, 4.0);
        cells.push(XrayBeamCell {
            ne_cm3: f64::NAN,
            nh_cm3: 1e-3,
            temp_k: 4e7,
            metallicity_zsun: 0.5,
            line_metallicity_zsun: 0.5,
            v_los_kms: 0.0,
            vol_cm3: 1e65,
        });
        cells.push(XrayBeamCell {
            ne_cm3: 1e-3,
            nh_cm3: 1e-3,
            temp_k: f64::INFINITY,
            metallicity_zsun: 0.5,
            line_metallicity_zsun: 0.5,
            v_los_kms: 0.0,
            vol_cm3: 1e65,
        });
        cells.push(XrayBeamCell {
            ne_cm3: 1e-3,
            nh_cm3: 1e-3,
            temp_k: 4e7,
            metallicity_zsun: f64::INFINITY,
            line_metallicity_zsun: f64::INFINITY,
            v_los_kms: f64::NAN,
            vol_cm3: 1e65,
        });
        let spec = synthesize_xray_microcalorimeter(&cells, &XraySynthesisConfig::default());
        assert!(spec.flux.iter().all(|v| v.is_finite()));
        assert!(spec.intrinsic_flux.iter().all(|v| v.is_finite()));
        assert!(spec.continuum.iter().all(|v| v.is_finite()));
        assert!(spec.recovered_v_bulk_kms.is_finite());
        assert!(spec.recovered_sigma_turb_kms.is_finite());
        assert!(spec.true_v_bulk_kms.is_finite());
        assert!(spec.true_sigma_turb_kms.is_finite());
        assert!(spec.t_sl_kev.is_finite());
        assert!(spec.t_mw_kev.is_finite());
        assert!(spec.lx_soft_erg_s.is_finite());
        assert!(spec.lx_hard_erg_s.is_finite());
    }

    #[test]
    fn test_r20_eeos_exclusion_bulk_vel_los_bound_and_adaptive_aperture() {
        let mut snap = GasSnapshot::generate_synthetic_icm(64, 77);
        snap.meta.format = crate::snapshot::SimFormat::ArepoTng;
        snap.meta.vsys_kms = Some([0.0, 0.0, 2500.0]);
        snap.sfr_msun_yr = vec![0.0_f32; snap.len()];
        // Place 20 cells near origin with v_z = 2650 km/s (so halo-frame v_los = +150 km/s).
        for i in 0..20 {
            snap.x_kpc[i] = (i as f32) * 0.4;
            snap.y_kpc[i] = 0.0;
            snap.z_kpc[i] = (i as f32) * 2.0;
            snap.vx_kms[i] = 0.0;
            snap.vy_kms[i] = 0.0;
            snap.vz_kms[i] = 2650.0;
            snap.nh_cm3[i] = 1e-3;
            snap.temp_k[i] = 4.0e7;
            snap.metallicity_zsun[i] = 0.5;
        }
        // Mark cell 0 as eEOS star-forming (high nh + SFR > 0) — must be excluded.
        snap.nh_cm3[0] = 0.5;
        snap.sfr_msun_yr[0] = 1.0;
        assert!(snap.is_eeos_star_forming(0));

        // Place cell 19 far along LOS (z = 500 kpc) — excluded when los_half_depth_kpc = 100.
        snap.z_kpc[19] = 500.0;

        // Move remaining cells far away in sky plane so we can test adaptive aperture expansion.
        for i in 20..snap.len() {
            snap.x_kpc[i] = 5000.0;
            snap.y_kpc[i] = 5000.0;
        }

        let ext = extract_beam_cells_with_options(
            &snap,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            0.0,
            0.0,
            10.0,
            Some(100.0),
            Some(XrayLineComplex::FeXXV),
        );
        // 18 valid cells (cells 1..=18), so >= 16 -> no expansion needed.
        assert_eq!(ext.cells.len(), 18);
        assert!((ext.expansion_factor - 1.0).abs() < 1e-9);
        assert!((ext.effective_aperture_kpc - 10.0).abs() < 1e-9);
        assert!((ext.requested_aperture_kpc - 10.0).abs() < 1e-9);
        // Systemic velocity (2500 km/s) subtracted -> v_los == +150 km/s.
        for c in &ext.cells {
            assert!((c.v_los_kms - 150.0).abs() < 1e-4, "got v_los={}", c.v_los_kms);
        }

        // With a tiny requested aperture (1.0 kpc, only 2 cells inside), adaptive expansion triggers!
        let ext_sparse = extract_beam_cells_with_options(
            &snap,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            0.0,
            0.0,
            1.0,
            Some(100.0),
            None,
        );
        assert!(
            ext_sparse.expansion_factor > 1.5,
            "expected adaptive expansion > 1.5, got {}",
            ext_sparse.expansion_factor
        );
        assert!(
            (ext_sparse.effective_aperture_kpc
                - ext_sparse.requested_aperture_kpc * ext_sparse.expansion_factor)
                .abs()
                < 1e-9
        );
    }

    #[test]
    fn test_r20_parsers_all_complexes_empty_and_high_z_broad_lsf() {
        // 1. Instrument & line complex parser coverage
        assert_eq!(XrayInstrument::from_name("xrism"), Some(XrayInstrument::XrismResolve));
        assert_eq!(XrayInstrument::from_name("XRISM-Resolve"), Some(XrayInstrument::XrismResolve));
        assert_eq!(XrayInstrument::from_name("x-ifu"), Some(XrayInstrument::AthenaXifu));
        assert_eq!(XrayInstrument::from_name("lem"), Some(XrayInstrument::Lem));
        assert_eq!(XrayInstrument::from_name("eROSITA"), Some(XrayInstrument::Erosita));
        assert_eq!(XrayInstrument::from_name("Chandra ACIS"), Some(XrayInstrument::ChandraAcis));
        assert_eq!(XrayInstrument::from_name("unknown_inst"), None);

        assert_eq!(XrayLineComplex::from_name("O VII"), Some(XrayLineComplex::OVII));
        assert_eq!(XrayLineComplex::from_name("o8"), Some(XrayLineComplex::OVIII));
        assert_eq!(XrayLineComplex::from_name("Fe-XVII"), Some(XrayLineComplex::FeXVII));
        assert_eq!(XrayLineComplex::from_name("fe25"), Some(XrayLineComplex::FeXXV));
        assert_eq!(XrayLineComplex::from_name("fe_k"), Some(XrayLineComplex::FeXXV));
        assert_eq!(XrayLineComplex::from_name("Fe XXVI"), Some(XrayLineComplex::FeXXVI));
        assert_eq!(XrayLineComplex::from_name("NeX"), None);

        // 2. Empty beam returns clean finite zeros
        let empty = synthesize_xray_microcalorimeter(&[], &XraySynthesisConfig::default());
        assert_eq!(empty.beam_cells, 0);
        assert_eq!(empty.flux.len(), 640);
        assert!(empty.flux.iter().all(|&v| v == 0.0));
        assert_eq!(empty.recovered_v_bulk_kms, 0.0);
        assert_eq!(empty.t_sl_kev, 0.0);

        // 3. All 5 complexes synthesize cleanly and recover bulk velocity accurately
        let complex_temps_kev = [
            (XrayLineComplex::OVII, 0.17),
            (XrayLineComplex::OVIII, 0.27),
            (XrayLineComplex::FeXVII, 0.43),
            (XrayLineComplex::FeXXV, 3.5),
            (XrayLineComplex::FeXXVI, 6.5),
        ];
        for (complex, t_kev) in complex_temps_kev {
            let cells = synthetic_turbulent_beam(1_000, -140.0, 160.0, t_kev);
            let spec = synthesize_xray_microcalorimeter(
                &cells,
                &XraySynthesisConfig {
                    instrument: XrayInstrument::AthenaXifu,
                    line_complex: complex,
                    redshift: 0.02,
                    num_bins: 512,
                },
            );
            assert!(
                (spec.recovered_v_bulk_kms - spec.true_v_bulk_kms).abs() < 15.0,
                "{}: recovered v_bulk {} vs true {}",
                complex.id(),
                spec.recovered_v_bulk_kms,
                spec.true_v_bulk_kms
            );
            assert!(
                (spec.recovered_sigma_turb_kms - spec.true_sigma_turb_kms).abs() < 35.0,
                "{}: recovered sigma_turb {} vs true {}",
                complex.id(),
                spec.recovered_sigma_turb_kms,
                spec.true_sigma_turb_kms
            );
        }

        // 4. Broad-LSF CCD (eROSITA, Chandra ACIS) still recovers bulk velocity centroid accurately
        let hot_cells = synthetic_turbulent_beam(1_500, 260.0, 200.0, 4.0);
        for inst in [XrayInstrument::Erosita, XrayInstrument::ChandraAcis] {
            let spec = synthesize_xray_microcalorimeter(
                &hot_cells,
                &XraySynthesisConfig {
                    instrument: inst,
                    line_complex: XrayLineComplex::FeXXV,
                    redshift: 0.0,
                    num_bins: 512,
                },
            );
            assert!(
                (spec.recovered_v_bulk_kms - spec.true_v_bulk_kms).abs() < 30.0,
                "{}: broad-LSF v_bulk error too large: got {} vs {}",
                inst.label(),
                spec.recovered_v_bulk_kms,
                spec.true_v_bulk_kms
            );
        }

        // 5. High-z broad-LSF grid does not hard-clip e_min at 0.05 keV
        let ovii_cells = synthetic_turbulent_beam(200, 0.0, 100.0, 0.2);
        let high_z = synthesize_xray_microcalorimeter(
            &ovii_cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::ChandraAcis,
                line_complex: XrayLineComplex::OVII,
                redshift: 1.6,
                num_bins: 256,
            },
        );
        assert!(
            high_z.energy_kev[0] < 0.05,
            "high-z Chandra+OVII e_min should extend below 0.05 keV, got {}",
            high_z.energy_kev[0]
        );
        assert!(high_z.flux.iter().all(|v| v.is_finite() && *v >= 0.0));
    }

    #[test]
    fn tracked_element_abundances_do_not_corrupt_broadband_lx_and_line_tracks_element() {
        let mut snap = GasSnapshot::generate_synthetic_icm(64, 30);
        let n = snap.len();
        for i in 0..n {
            snap.x_kpc[i] = ((i % 4) as f32 - 1.5) * 2.0;
            snap.y_kpc[i] = (((i / 4) % 4) as f32 - 1.5) * 2.0;
            snap.z_kpc[i] = ((i / 16) as f32 - 1.5) * 5.0;
            snap.nh_cm3[i] = 2.0e-3;
            snap.ne_cm3[i] = 2.32e-3;
            snap.temp_k[i] = 3.5e7; // ~3 keV: both soft and hard bands active
            snap.metallicity_zsun[i] = 0.5;
            snap.sfr_msun_yr[i] = 0.0;
        }

        // Solar reference snapshot (no tracked element_abundances)
        let (r, u, l) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);
        let ext_solar_o = extract_beam_cells_with_options(
            &snap,
            r,
            u,
            l,
            0.0,
            0.0,
            25.0,
            None,
            Some(XrayLineComplex::OVII),
        );
        let spec_solar_o = synthesize_xray_microcalorimeter(
            &ext_solar_o.cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::XrismResolve,
                line_complex: XrayLineComplex::OVII,
                redshift: 0.0,
                num_bins: 256,
            },
        );
        let ext_solar_fe = extract_beam_cells_with_options(
            &snap,
            r,
            u,
            l,
            0.0,
            0.0,
            25.0,
            None,
            Some(XrayLineComplex::FeXXV),
        );
        let spec_solar_fe = synthesize_xray_microcalorimeter(
            &ext_solar_fe.cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::XrismResolve,
                line_complex: XrayLineComplex::FeXXV,
                redshift: 0.0,
                num_bins: 256,
            },
        );

        // Non-solar [O/Fe] != 0: 4x oxygen, 0.2x iron, same total Z = 0.5 Zsun
        let mut snap_ns = snap.clone();
        let o_spec = crate::ionization::IonId::OVII.spec();
        let fe_spec = crate::ionization::IonId::FeXVII.spec();
        let solar_o_at_05 = (0.5 * o_spec.solar_abundance * 0.76 * (o_spec.mass_amu / 1.00794)) as f32;
        let solar_fe_at_05 = (0.5 * fe_spec.solar_abundance * 0.76 * (fe_spec.mass_amu / 1.00794)) as f32;
        snap_ns.element_abundances = Some(crate::snapshot::ElementAbundances {
            c_frac: vec![0.001; n],
            n_frac: vec![0.0004; n],
            o_frac: vec![solar_o_at_05 * 4.0; n],
            ne_frac: vec![0.0006; n],
            mg_frac: vec![0.0003; n],
            si_frac: vec![0.0003; n],
            fe_frac: vec![solar_fe_at_05 * 0.2; n],
            h_frac: vec![0.76; n],
        });

        let ext_ns_o = extract_beam_cells_with_options(
            &snap_ns,
            r,
            u,
            l,
            0.0,
            0.0,
            25.0,
            None,
            Some(XrayLineComplex::OVII),
        );
        let spec_ns_o = synthesize_xray_microcalorimeter(
            &ext_ns_o.cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::XrismResolve,
                line_complex: XrayLineComplex::OVII,
                redshift: 0.0,
                num_bins: 256,
            },
        );
        let ext_ns_fe = extract_beam_cells_with_options(
            &snap_ns,
            r,
            u,
            l,
            0.0,
            0.0,
            25.0,
            None,
            Some(XrayLineComplex::FeXXV),
        );
        let spec_ns_fe = synthesize_xray_microcalorimeter(
            &ext_ns_fe.cells,
            &XraySynthesisConfig {
                instrument: XrayInstrument::XrismResolve,
                line_complex: XrayLineComplex::FeXXV,
                redshift: 0.0,
                num_bins: 256,
            },
        );

        // 1. Broadband lx_soft and lx_hard must remain invariant across OVII vs FeXXV and match total Z
        assert!(
            (spec_ns_o.lx_soft_erg_s - spec_ns_fe.lx_soft_erg_s).abs()
                <= 1e-12 * spec_ns_o.lx_soft_erg_s
        );
        assert!(
            (spec_ns_o.lx_hard_erg_s - spec_ns_fe.lx_hard_erg_s).abs()
                <= 1e-12 * spec_ns_o.lx_hard_erg_s
        );
        assert!(
            (spec_ns_o.lx_soft_erg_s - spec_solar_o.lx_soft_erg_s).abs()
                <= 1e-12 * spec_solar_o.lx_soft_erg_s
        );
        assert!(
            (spec_ns_fe.lx_hard_erg_s - spec_solar_fe.lx_hard_erg_s).abs()
                <= 1e-12 * spec_solar_fe.lx_hard_erg_s
        );

        // 2. Line-only emission (flux - continuum) must track O (~4x) and Fe (~0.2x)
        let line_int = |s: &XrayMicrocalorimeterSpectrum| -> f64 {
            s.flux
                .iter()
                .zip(&s.continuum)
                .map(|(f, c)| (f - c).max(0.0))
                .sum()
        };
        let o_ratio = line_int(&spec_ns_o) / line_int(&spec_solar_o);
        let fe_ratio = line_int(&spec_ns_fe) / line_int(&spec_solar_fe);
        assert!(
            (o_ratio - 4.0).abs() < 0.05,
            "OVII line flux should scale ~4x with O abundance, got {o_ratio}"
        );
        assert!(
            (fe_ratio - 0.2).abs() < 0.01,
            "FeXXV line flux should scale ~0.2x with Fe abundance, got {fe_ratio}"
        );
    }

    #[test]
    fn extract_beam_cells_wraps_periodic_box_seam() {
        let box_l = 100.0_f64;
        let build = |center: [f64; 3]| {
            let mut snap = GasSnapshot::generate_synthetic_icm(64, 31);
            snap.meta.periodic = true;
            snap.meta.box_size_kpc = box_l;
            snap.meta.center_kpc = center;
            snap.meta.vsys_kms = Some([0.0, 0.0, 0.0]);
            snap.sfr_msun_yr.fill(0.0);
            for i in 0..snap.len() {
                let lx = ((i % 4) as f64 - 1.5) * 3.0;
                let ly = (((i / 4) % 4) as f64 - 1.5) * 3.0;
                let lz = ((i / 16) as f64 - 1.5) * 6.0;
                snap.x_kpc[i] = (lx + center[0]).rem_euclid(box_l) as f32;
                snap.y_kpc[i] = (ly + center[1]).rem_euclid(box_l) as f32;
                snap.z_kpc[i] = (lz + center[2]).rem_euclid(box_l) as f32;
                snap.nh_cm3[i] = 1.5e-3;
                snap.ne_cm3[i] = 1.74e-3;
                snap.temp_k[i] = 4.0e7;
                snap.metallicity_zsun[i] = 0.4;
                snap.vx_kms[i] = 0.0;
                snap.vy_kms[i] = 0.0;
                snap.vz_kms[i] = 120.0;
            }
            snap
        };

        let centered = build([50.0, 50.0, 50.0]);
        let seam = build([1.0, 99.0, 1.0]);
        let (r, u, l) = ([1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]);

        let ext_c = extract_beam_cells_with_options(
            &centered,
            r,
            u,
            l,
            0.0,
            0.0,
            10.0,
            Some(25.0),
            Some(XrayLineComplex::FeXXV),
        );
        let ext_s = extract_beam_cells_with_options(
            &seam,
            r,
            u,
            l,
            0.0,
            0.0,
            10.0,
            Some(25.0),
            Some(XrayLineComplex::FeXXV),
        );
        assert_eq!(ext_c.cells.len(), 64);
        assert_eq!(ext_s.cells.len(), ext_c.cells.len());
        assert!((ext_s.expansion_factor - ext_c.expansion_factor).abs() < 1e-12);

        let cfg = XraySynthesisConfig {
            instrument: XrayInstrument::XrismResolve,
            line_complex: XrayLineComplex::FeXXV,
            redshift: 0.0,
            num_bins: 256,
        };
        let spec_c = synthesize_xray_microcalorimeter(&ext_c.cells, &cfg);
        let spec_s = synthesize_xray_microcalorimeter(&ext_s.cells, &cfg);
        assert!((spec_c.lx_soft_erg_s - spec_s.lx_soft_erg_s).abs() <= 1e-12 * spec_c.lx_soft_erg_s);
        assert!((spec_c.lx_hard_erg_s - spec_s.lx_hard_erg_s).abs() <= 1e-12 * spec_c.lx_hard_erg_s);
        assert!((spec_c.recovered_v_bulk_kms - spec_s.recovered_v_bulk_kms).abs() < 1e-6);
    }

    #[test]
    fn r8_xray_zero_negative_nan_inf_and_empty_edge_cases() {
        // 1. Empty snapshot extracts zero cells cleanly
        let mut empty_snap = GasSnapshot::generate_synthetic_icm(4, 1);
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        empty_snap.vx_kms.clear();
        empty_snap.vy_kms.clear();
        empty_snap.vz_kms.clear();
        empty_snap.nh_cm3.clear();
        empty_snap.temp_k.clear();
        empty_snap.metallicity_zsun.clear();
        empty_snap.hsml_kpc.clear();
        empty_snap.mass_msun.clear();
        empty_snap.x_hi.clear();
        empty_snap.ne_cm3.clear();
        empty_snap.sfr_msun_yr.clear();
        empty_snap.meta.num_cells = 0;
        let ext_empty = extract_beam_cells_with_options(
            &empty_snap,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            0.0,
            0.0,
            25.0,
            Some(100.0),
            Some(XrayLineComplex::FeXXV),
        );
        assert!(ext_empty.cells.is_empty());

        // 2. Non-finite/negative beam parameters still yield finite extraction
        let snap = GasSnapshot::generate_synthetic_icm(32, 7);
        let ext_bad_ap = extract_beam_cells_with_options(
            &snap,
            [1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, 0.0, 1.0],
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            Some(f64::NAN),
            Some(XrayLineComplex::OVII),
        );
        assert!(ext_bad_ap.requested_aperture_kpc.is_finite() && ext_bad_ap.requested_aperture_kpc > 0.0);
        assert!(ext_bad_ap.effective_aperture_kpc.is_finite() && ext_bad_ap.effective_aperture_kpc > 0.0);

        // 3. Zero/negative/NaN/Inf density, temperature, metallicity, and huge overflow scalars
        for &bad in &[0.0, -1.0, -0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(bremsstrahlung_emissivity_cgs(bad, 1e-3, 1e7, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, bad, 1e7, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, bad, 1.0), 0.0);
            assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, 1e7, bad), 0.0);
            assert_eq!(xray_cooling_soft_cgs(bad, 1.0), 0.0);
            assert_eq!(xray_cooling_hard_cgs(bad, 1.0), 0.0);
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, bad, 1e-3, 4e7, 1.0),
                0.0
            );
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e-3, bad, 4e7, 1.0),
                0.0
            );
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e-3, 1e-3, bad, 1.0),
                0.0
            );
            assert_eq!(
                line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e-3, 1e-3, 4e7, bad),
                0.0
            );
            assert!(xray_cooling_soft_cgs(1e7, bad).is_finite());
            assert!(xray_cooling_hard_cgs(4e7, bad).is_finite());
        }
        // Overflowing products return finite 0.0 rather than +Inf
        assert_eq!(bremsstrahlung_emissivity_cgs(1e200, 1e200, 1e7, 1.0), 0.0);
        assert_eq!(
            line_complex_emissivity_cgs(XrayLineComplex::FeXXV, 1e200, 1e200, 4e7, 1.0),
            0.0
        );
        assert!(xray_cooling_soft_cgs(f64::MAX, 1.0).is_finite());
        assert!(xray_cooling_hard_cgs(f64::MAX, 1.0).is_finite());

        // 4. All-zero / all-negative / primordial Z=0 / overflowing finite XrayBeamCell slices
        let degenerate_sets = [
            vec![XrayBeamCell {
                ne_cm3: 0.0,
                nh_cm3: 0.0,
                temp_k: 0.0,
                metallicity_zsun: 0.0,
                line_metallicity_zsun: 0.0,
                v_los_kms: 0.0,
                vol_cm3: 0.0,
            }],
            vec![XrayBeamCell {
                ne_cm3: -1e-3,
                nh_cm3: -1e-3,
                temp_k: -1e7,
                metallicity_zsun: -0.5,
                line_metallicity_zsun: -0.5,
                v_los_kms: 0.0,
                vol_cm3: -1e65,
            }],
            vec![XrayBeamCell {
                ne_cm3: 1e150,
                nh_cm3: 1e150,
                temp_k: f64::MAX,
                metallicity_zsun: f64::MAX,
                line_metallicity_zsun: f64::MAX,
                v_los_kms: 1e200,
                vol_cm3: 1.0,
            }],
            vec![XrayBeamCell {
                ne_cm3: 1e-100,
                nh_cm3: 1e200,
                temp_k: 4e7,
                metallicity_zsun: 1e250,
                line_metallicity_zsun: 1e250,
                v_los_kms: 1e200,
                vol_cm3: 1e200,
            }],
        ];
        for cells in &degenerate_sets {
            let spec = synthesize_xray_microcalorimeter(cells, &XraySynthesisConfig::default());
            assert!(spec.flux.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert!(spec.intrinsic_flux.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert!(spec.continuum.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert!(spec.recovered_v_bulk_kms.is_finite());
            assert!(spec.recovered_sigma_turb_kms.is_finite());
            assert!(spec.true_v_bulk_kms.is_finite());
            assert!(spec.true_sigma_turb_kms.is_finite());
            assert!(spec.t_sl_kev.is_finite());
            assert!(spec.t_mw_kev.is_finite());
            assert!(spec.lx_soft_erg_s.is_finite());
            assert!(spec.lx_hard_erg_s.is_finite());
        }

        // Primordial Z = 0 gas keeps bremsstrahlung continuum & cooling without line emission
        let primordial = vec![XrayBeamCell {
            ne_cm3: 2e-3,
            nh_cm3: 1.7e-3,
            temp_k: 4e7,
            metallicity_zsun: 0.0,
            line_metallicity_zsun: 0.0,
            v_los_kms: 50.0,
            vol_cm3: 1e66,
        }];
        let p_spec = synthesize_xray_microcalorimeter(&primordial, &XraySynthesisConfig::default());
        assert!(p_spec.lx_soft_erg_s > 0.0 && p_spec.lx_hard_erg_s > 0.0);
        assert_eq!(p_spec.flux, p_spec.continuum);
        assert_eq!(p_spec.true_v_bulk_kms, 0.0);
        assert_eq!(p_spec.recovered_v_bulk_kms, 0.0);

        // Extreme redshift (underflowing e0_obs) and NaN/Inf/negative redshift stay finite
        let valid = synthetic_turbulent_beam(64, 50.0, 120.0, 4.0);
        for &z in &[-1.0, -0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
            let spec = synthesize_xray_microcalorimeter(
                &valid,
                &XraySynthesisConfig {
                    instrument: XrayInstrument::Lem,
                    line_complex: XrayLineComplex::OVII,
                    redshift: z,
                    num_bins: 128,
                },
            );
            assert!(spec.flux.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert!(spec.recovered_v_bulk_kms.is_finite());
            assert!(spec.recovered_sigma_turb_kms.is_finite());
        }

        // Direct recover_microcalorimeter_kinematics guards on NaN flux and non-positive grid
        assert_eq!(
            recover_microcalorimeter_kinematics(&[], &[], XrayLineComplex::FeXXV, 0.0, 0.002, 4.0),
            (0.0, 0.0)
        );
        let e_grid: Vec<f64> = (0..32).map(|i| 6.5 + 0.01 * i as f64).collect();
        let mut nan_flux = vec![1.0_f64; 32];
        nan_flux[5] = f64::NAN;
        assert_eq!(
            recover_microcalorimeter_kinematics(&e_grid, &nan_flux, XrayLineComplex::FeXXV, 0.0, 0.002, 4.0),
            (0.0, 0.0)
        );
        assert_eq!(
            recover_microcalorimeter_kinematics(&vec![6.7; 32], &vec![1.0; 32], XrayLineComplex::FeXXV, 0.0, 0.002, 4.0),
            (0.0, 0.0)
        );
    }
}
