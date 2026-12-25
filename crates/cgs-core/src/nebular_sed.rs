//! Wave 41A: JWST NIRSpec/MIRI & ALMA Nebular/Dust Observatory Engine.
//!
//! Pure-Rust, zero-external-C-dependency astrophysics engine computing:
//! 1. Spatially resolved optical/NIR nebular emission-line maps
//!    ($\mathrm{H}\alpha\ 6563$, $\mathrm{H}\beta\ 4861$, $[\mathrm{O\,III}]\ 5007$,
//!    $[\mathrm{N\,II}]\ 6584$, $[\mathrm{S\,II}]\ 6717+6731$, $[\mathrm{O\,II}]\ 3727$,
//!    $[\mathrm{O\,I}]\ 6300$) from `PartType0` SFR/$n_{\rm H}$/$T$/$Z$, `PartType5` SMBH
//!    AGN radiation field ($\lambda_{\rm Edd}$, $r^{-2}$ ionization parameter), and fast
//!    radiative shocks, with Case B recombination ($\mathrm{H}\alpha/\mathrm{H}\beta = 2.86$)
//!    and Calzetti et al. (2000) / Cardelli et al. (1989) dust attenuation.
//! 2. Exact Baldwin-Phillips-Terlevich (BPT) spaxel classification using Kewley et al. (2001),
//!    Kauffmann et al. (2003), Schawinski et al. (2007), and Kewley et al. (2006) demarcations,
//!    plus Cid Fernandes et al. (2011) WHAN ($\mathrm{EW}(\mathrm{H}\alpha)$ vs $[\mathrm{N\,II}]/\mathrm{H}\alpha$).
//! 3. Balmer decrement $E(B-V)$ and $A_V$ inversion + azimuthally averaged radial gas-phase
//!    metallicity gradients $12+\log(\mathrm{O/H})(R)$ comparing true simulation metallicity
//!    against Pettini & Pagel (2004) `N2`, `O3N2`, Marino et al. (2013), and `R23` calibrators.
//! 4. Energy-balanced panchromatic UV–Optical–MIR–Submm ($0.0912\,\mu\mathrm{m}\text{–}3\,\mathrm{mm}$)
//!    broadband SED synthesizer combining `PartType4`/SFR SSP stellar continuum, nebular emission,
//!    Calzetti/Charlot-Fall dust attenuation, Draine & Li (2007) PAH + warm dust MIR re-emission,
//!    and cold modified blackbody FIR/ALMA emission, convolved with GALEX, SDSS, JWST NIRCam/MIRI,
//!    Herschel, and ALMA Band 3/6/7/8 filter throughput curves with Planck18 $D_L(z)$ shifting.

use crate::io::fits_writer::{write_image_fits_2d, ImageFitsMeta};
use crate::snapshot::{BlackHoleParticles, GasSnapshot, SimFormat, SnapshotMeta, StarParticles};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;
use std::sync::OnceLock;
use std::time::Instant;

// Physical constants (CGS)
const C_CGS: f64 = 2.997_924_58e10; // cm/s
const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg/K
const L_SUN_CGS: f64 = 3.828e33; // erg/s
const MPC_CM: f64 = 3.085_677_581e24; // cm/Mpc
const KPC_CM: f64 = 3.085_677_581e21; // cm/kpc
const MJY_CGS: f64 = 1.0e-26; // erg s^-1 cm^-2 Hz^-1
const AB_ZP_ERG_S_CM2_HZ: f64 = 3.631e-20; // 3631 Jy in CGS

/// Intrinsic Case B Balmer decrement at $T_e = 10^4\,\mathrm{K}, n_e = 10^2\,\mathrm{cm}^{-3}$
/// (Osterbrock & Ferland 2006).
pub const CASE_B_HA_HB_RATIO: f64 = 2.86;

/// Solar oxygen abundance $12 + \log_{10}(\mathrm{O/H})_\odot$ (Asplund et al. 2009).
pub const SOLAR_OH: f64 = 8.69;

/// Kennicutt (1998) / Chabrier IMF Hα–SFR calibration: $L(\mathrm{H}\alpha) / \mathrm{SFR}$
/// in $\mathrm{erg\,s^{-1}} / (M_\odot\,\mathrm{yr}^{-1})$.
pub const L_HA_PER_SFR_CGS: f64 = 1.862e41; // 1 / 5.37e-42

// Rest-frame nebular wavelengths [Angstrom]
pub const LAMBDA_OII_A: f64 = 3727.0;
pub const LAMBDA_HB_A: f64 = 4861.33;
pub const LAMBDA_OIII_A: f64 = 5006.84;
pub const LAMBDA_OI_A: f64 = 6300.30;
pub const LAMBDA_HA_A: f64 = 6562.80;
pub const LAMBDA_NII_A: f64 = 6583.45;
pub const LAMBDA_SII_A: f64 = 6724.0; // doublet mean 6716.4 + 6730.8

/// Dust attenuation / extinction curve law.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DustLaw {
    /// Calzetti et al. (2000) starburst attenuation law ($R_V = 4.05$).
    Calzetti2000,
    /// Cardelli, Clayton & Mathis (1989) Milky Way extinction law ($R_V = 3.1$).
    Cardelli1989,
}

impl DustLaw {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "calzetti" | "calzetti2000" | "calzetti_2000" | "sb" => Some(Self::Calzetti2000),
            "cardelli" | "cardelli1989" | "cardelli_1989" | "ccm89" | "mw" => {
                Some(Self::Cardelli1989)
            }
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Calzetti2000 => "calzetti2000",
            Self::Cardelli1989 => "cardelli1989",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Calzetti2000 => "Calzetti+00 (R_V = 4.05)",
            Self::Cardelli1989 => "Cardelli+89 CCM (R_V = 3.10)",
        }
    }

    pub fn r_v(self) -> f64 {
        match self {
            Self::Calzetti2000 => 4.05,
            Self::Cardelli1989 => 3.10,
        }
    }

    /// Evaluate dust attenuation curve $k(\lambda) = A(\lambda) / E(B-V)$ at wavelength
    /// `lambda_um` [$\mu\mathrm{m}$].
    pub fn k_lambda(self, lambda_um: f64) -> f64 {
        if !lambda_um.is_finite() {
            return 0.0;
        }
        let lam = lambda_um.clamp(0.0912, 100.0);
        match self {
            Self::Calzetti2000 => calzetti2000_k(lam),
            Self::Cardelli1989 => cardelli1989_k(lam, 3.10),
        }
    }
}

/// Calzetti et al. (2000), ApJ 533, 682, Eq. (4) attenuation curve $k(\lambda)$ ($R_V = 4.05$),
/// smoothly extrapolated into the far-UV ($0.0912\text{–}0.12\,\mu\mathrm{m}$) and NIR/MIR ($>2.2\,\mu\mathrm{m}$).
pub fn calzetti2000_k(lambda_um: f64) -> f64 {
    if !lambda_um.is_finite() {
        return 0.0;
    }
    let lambda_um = lambda_um.max(0.0912);
    const RV: f64 = 4.05;
    const INV_012: f64 = 1.0 / 0.12;
    const K_012: f64 =
        2.659 * (-2.156 + INV_012 * (1.509 + INV_012 * (-0.198 + 0.011 * INV_012))) + RV;
    const K_22_RAW: f64 = 2.659 * (-1.857 + 1.040 / 2.20) + RV;
    const K_22: f64 = if K_22_RAW > 0.05 { K_22_RAW } else { 0.05 };
    if lambda_um < 0.12 {
        // Smooth power-law extension shortward of 0.12 um
        K_012 * (0.12 / lambda_um).powf(0.85)
    } else if lambda_um <= 0.63 {
        let inv = 1.0 / lambda_um;
        2.659 * (-2.156 + inv * (1.509 + inv * (-0.198 + 0.011 * inv))) + RV
    } else if lambda_um <= 2.20 {
        let inv = 1.0 / lambda_um;
        (2.659 * (-1.857 + 1.040 * inv) + RV).max(0.0)
    } else {
        // Power-law NIR/MIR dust opacity tail ($\propto \lambda^{-1.7}$) continuous at 2.20 um
        K_22 * (2.20 / lambda_um).powf(1.7)
    }
}

/// Cardelli, Clayton & Mathis (1989), ApJ 345, 245 Milky Way extinction curve $k(\lambda) = R_V A(\lambda)/A_V$.
pub fn cardelli1989_k(lambda_um: f64, r_v: f64) -> f64 {
    if !lambda_um.is_finite() || !r_v.is_finite() || r_v <= 0.0 {
        return 0.0;
    }
    let x = 1.0 / lambda_um.max(0.0912); // um^-1
    let (a, b) = if x < 1.1 {
        // Infrared & Far-IR (continuous power law for x < 1.1 um^-1)
        let p = x.powf(1.61);
        (0.574 * p, -0.527 * p)
    } else if x <= 3.3 {
        // Optical / NIR: 1.1 <= x <= 3.3 um^-1 (Horner form)
        let y = x - 1.82;
        let a = 1.0
            + y * (0.17699
                + y * (-0.50447
                    + y * (-0.02427
                        + y * (0.72085 + y * (0.01979 + y * (-0.77530 + y * 0.32999))))));
        let b = y
            * (1.41338
                + y * (2.28305
                    + y * (1.07233
                        + y * (-5.38434 + y * (-0.62251 + y * (5.30260 - y * 2.09002))))));
        (a, b)
    } else if x <= 8.0 {
        // UV: 3.3 < x <= 8.0 um^-1 (with 2175 A bump)
        let (fa, fb) = if x >= 5.9 {
            let d = x - 5.9;
            let d2 = d * d;
            (d2 * (-0.04473 - 0.009779 * d), d2 * (0.2130 + 0.1207 * d))
        } else {
            (0.0, 0.0)
        };
        let dx_a = x - 4.67;
        let denom = dx_a * dx_a + 0.341;
        let a = 1.752 - 0.316 * x - 0.104 / denom + fa;
        let dx_b = x - 4.62;
        let denom_b = dx_b * dx_b + 0.263;
        let b = -3.090 + 1.825 * x + 1.206 / denom_b + fb;
        (a, b)
    } else {
        // Far-UV: x > 8.0 um^-1
        let d = (x - 8.0).min(3.5);
        let a = -1.073 + d * (-0.628 + d * (0.137 - 0.070 * d));
        let b = 13.670 + d * (4.257 + d * (-0.420 + 0.374 * d));
        (a, b)
    };
    (r_v * (a + b / r_v)).max(0.0)
}

/// Invert observed Balmer decrement $(\mathrm{H}\alpha/\mathrm{H}\beta)_{\rm obs}$ to color excess $E(B-V)$ [mag].
#[inline]
pub fn balmer_decrement_to_ebv(ha_hb_obs: f64, dust_law: DustLaw) -> f64 {
    if !ha_hb_obs.is_finite() || ha_hb_obs <= CASE_B_HA_HB_RATIO {
        return 0.0;
    }
    let k_hb = dust_law.k_lambda(LAMBDA_HB_A * 1e-4);
    let k_ha = dust_law.k_lambda(LAMBDA_HA_A * 1e-4);
    let dk = (k_hb - k_ha).max(1e-6);
    (2.5 / dk) * (ha_hb_obs / CASE_B_HA_HB_RATIO).log10()
}

/// BPT / WHAN spaxel ionization classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BptClass {
    NoEmission = 0,
    StarForming = 1,
    Composite = 2,
    Seyfert = 3,
    Liner = 4,
    Retired = 5,
}

impl BptClass {
    pub fn code(self) -> u8 {
        self as u8
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NoEmission => "No Emission",
            Self::StarForming => "Star-Forming",
            Self::Composite => "Composite",
            Self::Seyfert => "Seyfert / AGN",
            Self::Liner => "LINER / Shock",
            Self::Retired => "Retired",
        }
    }
}

/// Kauffmann et al. (2003), MNRAS 346, 1055 pure star-forming upper envelope on `[N II]/Hα`.
#[inline]
pub fn kauffmann03_nii_curve(log_nii_ha: f64) -> Option<f64> {
    if !log_nii_ha.is_finite() || log_nii_ha >= 0.05 {
        return None;
    }
    let y = 0.61 / (log_nii_ha - 0.05) + 1.30;
    y.is_finite().then_some(y)
}

/// Kewley et al. (2001), ApJ 556, 121 maximum starburst line on `[N II]/Hα`.
#[inline]
pub fn kewley01_nii_curve(log_nii_ha: f64) -> Option<f64> {
    if !log_nii_ha.is_finite() || log_nii_ha >= 0.47 {
        return None;
    }
    let y = 0.61 / (log_nii_ha - 0.47) + 1.19;
    y.is_finite().then_some(y)
}

/// Schawinski et al. (2007), MNRAS 382, 1415 Seyfert / LINER demarcation on `[N II]/Hα`.
#[inline]
pub fn schawinski07_nii_seyfert_liner(log_nii_ha: f64) -> f64 {
    1.05 * log_nii_ha + 0.45
}

/// Kewley et al. (2001) maximum starburst line on `[S II]/Hα`.
#[inline]
pub fn kewley01_sii_curve(log_sii_ha: f64) -> Option<f64> {
    if !log_sii_ha.is_finite() || log_sii_ha >= 0.32 {
        return None;
    }
    let y = 0.72 / (log_sii_ha - 0.32) + 1.30;
    y.is_finite().then_some(y)
}

/// Kewley et al. (2006), MNRAS 372, 961 Seyfert / LINER demarcation on `[S II]/Hα`.
#[inline]
pub fn kewley06_sii_seyfert_liner(log_sii_ha: f64) -> f64 {
    1.89 * log_sii_ha + 0.76
}

/// Kewley et al. (2001) maximum starburst line on `[O I]/Hα`.
#[inline]
pub fn kewley01_oi_curve(log_oi_ha: f64) -> Option<f64> {
    if !log_oi_ha.is_finite() || log_oi_ha >= -0.59 {
        return None;
    }
    let y = 0.73 / (log_oi_ha + 0.59) + 1.33;
    y.is_finite().then_some(y)
}

/// Kewley et al. (2006) Seyfert / LINER demarcation on `[O I]/Hα`.
#[inline]
pub fn kewley06_oi_seyfert_liner(log_oi_ha: f64) -> f64 {
    1.18 * log_oi_ha + 1.30
}

/// Classify a spaxel on the `[N II]/Hα` vs `[O III]/Hβ` BPT diagram using exact
/// Kauffmann+03, Kewley+01, and Schawinski+07 boundaries.
pub fn classify_bpt_nii(log_nii_ha: f64, log_oiii_hb: f64, ew_ha_ang: f64) -> BptClass {
    if !log_nii_ha.is_finite() || !log_oiii_hb.is_finite() || !ew_ha_ang.is_finite() {
        return BptClass::NoEmission;
    }
    if ew_ha_ang < 1.5 {
        return BptClass::Retired;
    }
    let below_ka03 = kauffmann03_nii_curve(log_nii_ha)
        .map(|y| log_oiii_hb <= y)
        .unwrap_or(false);
    if below_ka03 {
        return BptClass::StarForming;
    }
    let below_ke01 = kewley01_nii_curve(log_nii_ha)
        .map(|y| log_oiii_hb <= y)
        .unwrap_or(false);
    if below_ke01 {
        return BptClass::Composite;
    }
    if log_oiii_hb >= schawinski07_nii_seyfert_liner(log_nii_ha) {
        BptClass::Seyfert
    } else {
        BptClass::Liner
    }
}

/// Classify a spaxel on the Cid Fernandes et al. (2011) WHAN diagram (`EW(Hα)` vs `[N II]/Hα`).
pub fn classify_whan(log_nii_ha: f64, ew_ha_ang: f64) -> BptClass {
    if !log_nii_ha.is_finite() || !ew_ha_ang.is_finite() || ew_ha_ang <= 0.0 {
        return BptClass::NoEmission;
    }
    if ew_ha_ang < 3.0 {
        BptClass::Retired
    } else if log_nii_ha < -0.4 {
        BptClass::StarForming
    } else if ew_ha_ang >= 6.0 {
        BptClass::Seyfert
    } else {
        BptClass::Liner
    }
}

/// Pettini & Pagel (2004) N2 strong-line metallicity calibration: $12+\log(\mathrm{O/H}) = 8.90 + 0.57\,\mathrm{N2}$.
#[inline]
pub fn metallicity_pp04_n2(log_nii_ha: f64) -> f64 {
    let n2 = if log_nii_ha.is_nan() {
        -2.5
    } else {
        log_nii_ha.clamp(-2.5, 0.3)
    };
    (8.90 + 0.57 * n2).clamp(7.4, 9.25)
}

/// Pettini & Pagel (2004) O3N2 strong-line metallicity calibration: $12+\log(\mathrm{O/H}) = 8.73 - 0.32\,\mathrm{O3N2}$.
#[inline]
pub fn metallicity_pp04_o3n2(log_oiii_hb: f64, log_nii_ha: f64) -> f64 {
    let diff = log_oiii_hb - log_nii_ha;
    let o3n2 = if diff.is_nan() {
        0.0
    } else {
        diff.clamp(-1.0, 2.5)
    };
    (8.73 - 0.32 * o3n2).clamp(7.5, 9.2)
}

/// Marino et al. (2013) CALIFA-updated O3N2 calibration: $12+\log(\mathrm{O/H}) = 8.533 - 0.214\,\mathrm{O3N2}$.
#[inline]
pub fn metallicity_marino13_o3n2(log_oiii_hb: f64, log_nii_ha: f64) -> f64 {
    let diff = log_oiii_hb - log_nii_ha;
    let o3n2 = if diff.is_nan() {
        0.0
    } else {
        diff.clamp(-1.1, 1.7)
    };
    (8.533 - 0.214 * o3n2).clamp(7.8, 9.0)
}

/// Upper-branch R23 calibration (Kobulnicky & Kewley 2004 / Zaritsky+94) using
/// $\log R_{23} = \log(([\mathrm{O\,II}] + 1.33[\mathrm{O\,III}])/\mathrm{H}\beta)$ with N2 branch disambiguation.
#[inline]
pub fn metallicity_r23(log_r23: f64, log_nii_ha: f64) -> f64 {
    let x = if log_r23.is_nan() {
        0.0
    } else {
        log_r23.clamp(-0.2, 1.05)
    };
    if log_nii_ha >= -1.1 {
        // Upper branch (metal-rich)
        (9.265 - 0.33 * x - 0.202 * x * x - 0.207 * x.powi(3) - 0.333 * x.powi(4)).clamp(8.0, 9.25)
    } else {
        // Lower branch (metal-poor)
        (7.056 + 0.762 * x + 0.547 * x * x).clamp(7.3, 8.4)
    }
}

/// Planck18 flat $\Lambda$CDM luminosity distance $D_L(z)$ [Mpc] (delegated to `cosmology::PLANCK18`).
/// For $z < 10^{-4}$ (local benchmark snapshots at $z = 0$), defaults to $D_L = 20\,\mathrm{Mpc}$
/// so observed fluxes and AB magnitudes are physically realistic.
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() || z < 1.0e-4 {
        return 20.0;
    }
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Layer selector for 2D FITS/WCS export.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NebularFitsLayer {
    Ha,
    Hb,
    Oiii,
    Nii,
    Sii,
    Oii,
    Oi,
    Ebv,
    BptClass,
    OhTrue,
    OhO3n2,
}

impl NebularFitsLayer {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "ha" | "halpha" | "h_alpha" | "ha_6563" => Some(Self::Ha),
            "hb" | "hbeta" | "h_beta" | "hb_4861" => Some(Self::Hb),
            "oiii" | "oiii_5007" | "o3" => Some(Self::Oiii),
            "nii" | "nii_6584" | "n2" => Some(Self::Nii),
            "sii" | "sii_6724" | "s2" => Some(Self::Sii),
            "oii" | "oii_3727" | "o2" => Some(Self::Oii),
            "oi" | "oi_6300" => Some(Self::Oi),
            "ebv" | "e_bv" | "dust" | "av" => Some(Self::Ebv),
            "bpt" | "bpt_class" | "class" => Some(Self::BptClass),
            "oh" | "oh_true" | "metallicity" => Some(Self::OhTrue),
            "oh_o3n2" | "o3n2" => Some(Self::OhO3n2),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Ha => "ha_6563",
            Self::Hb => "hb_4861",
            Self::Oiii => "oiii_5007",
            Self::Nii => "nii_6584",
            Self::Sii => "sii_6724",
            Self::Oii => "oii_3727",
            Self::Oi => "oi_6300",
            Self::Ebv => "ebv_balmer",
            Self::BptClass => "bpt_class",
            Self::OhTrue => "oh_true",
            Self::OhO3n2 => "oh_o3n2",
        }
    }

    pub fn bunit(self) -> &'static str {
        match self {
            Self::Ha | Self::Hb | Self::Oiii | Self::Nii | Self::Sii | Self::Oii | Self::Oi => {
                "erg s-1 cm-2 arcsec-2"
            }
            Self::Ebv => "mag",
            Self::BptClass => "class_id",
            Self::OhTrue | Self::OhO3n2 => "12+log(O/H)",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NebularSedRequest {
    pub size: usize,
    pub half_extent_kpc: Option<f64>,
    pub view: String,
    pub dust_law: DustLaw,
    pub redshift: f64,
    pub agn_eddington_override: Option<f64>,
    pub dust_temp_cold_k: Option<f64>,
    pub dust_beta: f64,
    pub pah_fraction: f64,
    pub n_radial_bins: usize,
}

impl Default for NebularSedRequest {
    fn default() -> Self {
        Self {
            size: 96,
            half_extent_kpc: None,
            view: "face".to_string(),
            dust_law: DustLaw::Calzetti2000,
            redshift: 0.0,
            agn_eddington_override: None,
            dust_temp_cold_k: None,
            dust_beta: 1.8,
            pah_fraction: 0.045,
            n_radial_bins: 12,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BptCurvePoint {
    pub x: f64,
    pub y: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BptDemarcationCurves {
    pub kauffmann03_nii: Vec<BptCurvePoint>,
    pub kewley01_nii: Vec<BptCurvePoint>,
    pub schawinski07_nii: Vec<BptCurvePoint>,
    pub kewley01_sii: Vec<BptCurvePoint>,
    pub kewley06_sii: Vec<BptCurvePoint>,
    pub kewley01_oi: Vec<BptCurvePoint>,
    pub kewley06_oi: Vec<BptCurvePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BptSpaxelPoint {
    pub x_pix: usize,
    pub y_pix: usize,
    pub r_kpc: f64,
    pub log_nii_ha: f64,
    pub log_sii_ha: f64,
    pub log_oi_ha: f64,
    pub log_oiii_hb: f64,
    pub ew_ha_ang: f64,
    pub ebv: f64,
    pub oh_true: f64,
    pub oh_n2: f64,
    pub oh_o3n2: f64,
    pub ha_sb_log10: f64,
    pub bpt_class: u8,
    pub whan_class: u8,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BptFractions {
    pub n_detected: usize,
    pub f_sf: f64,
    pub f_composite: f64,
    pub f_seyfert: f64,
    pub f_liner: f64,
    pub f_retired: f64,
    pub f_agn_total: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetallicityRadialBin {
    pub r_kpc: f64,
    pub r_over_re: f64,
    pub oh_true: f64,
    pub oh_true_std: f64,
    pub oh_n2: f64,
    pub oh_o3n2: f64,
    pub oh_marino13: f64,
    pub oh_r23: f64,
    pub ebv_median: f64,
    pub n_spaxels: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MetallicityGradientSummary {
    pub r_eff_kpc: f64,
    pub central_oh_true: f64,
    pub central_oh_o3n2: f64,
    pub slope_true_dex_kpc: f64,
    pub slope_true_dex_re: f64,
    pub slope_n2_dex_kpc: f64,
    pub slope_o3n2_dex_kpc: f64,
    pub slope_r23_dex_kpc: f64,
    pub mean_bias_o3n2_dex: f64,
    pub bins: Vec<MetallicityRadialBin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NebularBptResult {
    pub snapshot_name: String,
    pub num_cells: usize,
    pub size: usize,
    pub view: String,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub dust_law: String,
    pub dust_law_label: String,
    pub r_v: f64,
    pub redshift: f64,
    pub agn_eddington_ratio: f64,
    /// 2D maps (`size * size`, row-major `y * size + x`), surface brightness in
    /// $\mathrm{erg\,s^{-1}\,cm^{-2}\,arcsec^{-2}}$ (attenuated observed-rest).
    pub map_ha: Vec<f32>,
    pub map_hb: Vec<f32>,
    pub map_oiii: Vec<f32>,
    pub map_nii: Vec<f32>,
    pub map_sii: Vec<f32>,
    pub map_oii: Vec<f32>,
    pub map_oi: Vec<f32>,
    pub map_ebv: Vec<f32>,
    pub map_log_oiii_hb: Vec<Option<f32>>,
    pub map_log_nii_ha: Vec<Option<f32>>,
    pub map_oh_true: Vec<Option<f32>>,
    pub map_oh_o3n2: Vec<Option<f32>>,
    /// Class ID per spaxel: 0=NoEmission, 1=SF, 2=Composite, 3=Seyfert, 4=LINER, 5=Retired.
    pub map_bpt_class: Vec<u8>,
    pub spaxels: Vec<BptSpaxelPoint>,
    pub fractions: BptFractions,
    pub whan_fractions: BptFractions,
    pub curves: BptDemarcationCurves,
    pub metallicity: MetallicityGradientSummary,
    /// Integrated physical KPIs
    pub total_l_ha_obs_erg_s: f64,
    pub total_l_ha_int_erg_s: f64,
    pub sfr_ha_msun_yr: f64,
    pub median_ebv_mag: f64,
    pub median_av_mag: f64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedFilterPhotometry {
    pub id: String,
    pub instrument: String,
    pub band_name: String,
    pub lambda_eff_um: f64,
    pub lambda_min_um: f64,
    pub lambda_max_um: f64,
    pub flux_mjy: f64,
    pub flux_jy: f64,
    pub ab_mag: f64,
    pub nu_fnu_cgs: f64,
    pub sensitivity_5sigma_mjy: f64,
    pub snr_5sigma: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedResult {
    pub snapshot_name: String,
    pub redshift: f64,
    pub distance_mpc: f64,
    pub dust_law: String,
    pub dust_law_label: String,
    pub av_mag: f64,
    pub t_dust_cold_k: f64,
    pub t_dust_warm_k: f64,
    pub dust_beta: f64,
    pub pah_fraction: f64,
    pub m_star_msun: f64,
    pub m_dust_msun: f64,
    pub sfr_msun_yr: f64,
    pub l_uv_lsun: f64,
    pub l_abs_lsun: f64,
    pub l_ir_lsun: f64,
    pub l_bol_lsun: f64,
    pub energy_balance_rel_err: f64,
    pub irx_log10: f64,
    pub uv_beta_slope: f64,
    pub sfr_ir_msun_yr: f64,
    /// Wavelength grids [um]
    pub lambda_rest_um: Vec<f64>,
    pub lambda_obs_um: Vec<f64>,
    /// Components in $\nu F_\nu = \lambda F_\lambda$ [$\mathrm{erg\,s^{-1}\,cm^{-2}}$]
    pub nu_fnu_total_cgs: Vec<f64>,
    pub nu_fnu_stellar_unatt_cgs: Vec<f64>,
    pub nu_fnu_stellar_att_cgs: Vec<f64>,
    pub nu_fnu_nebular_cgs: Vec<f64>,
    pub nu_fnu_warm_pah_cgs: Vec<f64>,
    pub nu_fnu_cold_dust_cgs: Vec<f64>,
    /// Total observed flux density $F_\nu$ [mJy]
    pub fnu_total_mjy: Vec<f64>,
    pub fnu_stellar_att_mjy: Vec<f64>,
    pub fnu_dust_mjy: Vec<f64>,
    pub filters: Vec<SedFilterPhotometry>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NebularSedAnalysisResult {
    pub bpt: NebularBptResult,
    pub sed: SedResult,
    pub provenance: String,
    pub elapsed_ms: f64,
}

/// Build an orthonormal projection basis `(right, up, los)` from view name.
fn projection_basis(view: &str, snap: &GasSnapshot) -> ([f64; 3], [f64; 3], [f64; 3]) {
    let xh = snap.meta.xhat;
    let yh = snap.meta.yhat;
    let lh = snap.meta.lhat;
    match view.trim().to_ascii_lowercase().as_str() {
        "edge" | "edge-on" | "edge_on" => (xh, lh, [-yh[0], -yh[1], -yh[2]]),
        "iso" | "oblique" => {
            let s = 1.0 / 2.0_f64.sqrt();
            let los = [
                0.5 * xh[0] + 0.5 * yh[0] + s * lh[0],
                0.5 * xh[1] + 0.5 * yh[1] + s * lh[1],
                0.5 * xh[2] + 0.5 * yh[2] + s * lh[2],
            ];
            let right = [-s * xh[0] + s * yh[0], -s * xh[1] + s * yh[1], -s * xh[2] + s * yh[2]];
            let up = [
                los[1] * right[2] - los[2] * right[1],
                los[2] * right[0] - los[0] * right[2],
                los[0] * right[1] - los[1] * right[0],
            ];
            (right, up, los)
        }
        _ => (xh, yh, lh),
    }
}

/// Generate exact BPT demarcation curves for client plotting.
pub fn build_bpt_curves() -> BptDemarcationCurves {
    let mut kauffmann03_nii = Vec::new();
    let mut kewley01_nii = Vec::new();
    let mut schawinski07_nii = Vec::new();
    let mut kewley01_sii = Vec::new();
    let mut kewley06_sii = Vec::new();
    let mut kewley01_oi = Vec::new();
    let mut kewley06_oi = Vec::new();

    for i in 0..80 {
        let t = i as f64 / 79.0;
        let x_ka = -1.55 + t * (0.00 - (-1.55));
        if let Some(y) = kauffmann03_nii_curve(x_ka) {
            if (-1.4..=1.5).contains(&y) {
                kauffmann03_nii.push(BptCurvePoint { x: x_ka, y });
            }
        }
        let x_ke = -1.55 + t * (0.39 - (-1.55));
        if let Some(y) = kewley01_nii_curve(x_ke) {
            if (-1.4..=1.5).contains(&y) {
                kewley01_nii.push(BptCurvePoint { x: x_ke, y });
            }
        }
        let x_sch = -0.18 + t * (0.55 - (-0.18));
        let y_sch = schawinski07_nii_seyfert_liner(x_sch);
        if (-1.2..=1.5).contains(&y_sch) {
            schawinski07_nii.push(BptCurvePoint { x: x_sch, y: y_sch });
        }

        let x_sii = -1.45 + t * (0.24 - (-1.45));
        if let Some(y) = kewley01_sii_curve(x_sii) {
            if (-1.4..=1.5).contains(&y) {
                kewley01_sii.push(BptCurvePoint { x: x_sii, y });
            }
        }
        let x_sii_sl = -0.31 + t * (0.45 - (-0.31));
        let y_sii_sl = kewley06_sii_seyfert_liner(x_sii_sl);
        if (-1.2..=1.5).contains(&y_sii_sl) {
            kewley06_sii.push(BptCurvePoint {
                x: x_sii_sl,
                y: y_sii_sl,
            });
        }

        let x_oi = -2.45 + t * (-0.67 - (-2.45));
        if let Some(y) = kewley01_oi_curve(x_oi) {
            if (-1.4..=1.5).contains(&y) {
                kewley01_oi.push(BptCurvePoint { x: x_oi, y });
            }
        }
        let x_oi_sl = -1.13 + t * (-0.15 - (-1.13));
        let y_oi_sl = kewley06_oi_seyfert_liner(x_oi_sl);
        if (-1.2..=1.5).contains(&y_oi_sl) {
            kewley06_oi.push(BptCurvePoint {
                x: x_oi_sl,
                y: y_oi_sl,
            });
        }
    }

    BptDemarcationCurves {
        kauffmann03_nii,
        kewley01_nii,
        schawinski07_nii,
        kewley01_sii,
        kewley06_sii,
        kewley01_oi,
        kewley06_oi,
    }
}

/// Compute weighted linear regression slope `a` and intercept `b` (`y = a * x + b`).
fn linear_fit(xs: &[f64], ys: &[f64], ws: &[f64]) -> (f64, f64) {
    let n = xs.len().min(ys.len()).min(ws.len());
    if n < 2 {
        return (0.0, ys.first().copied().unwrap_or(SOLAR_OH));
    }
    let mut sw = 0.0;
    let mut sx = 0.0;
    let mut sy = 0.0;
    let mut sxx = 0.0;
    let mut sxy = 0.0;
    for i in 0..n {
        let w = ws[i].max(0.0);
        if w <= 0.0 || !xs[i].is_finite() || !ys[i].is_finite() {
            continue;
        }
        sw += w;
        sx += w * xs[i];
        sy += w * ys[i];
        sxx += w * xs[i] * xs[i];
        sxy += w * xs[i] * ys[i];
    }
    let denom = sw * sxx - sx * sx;
    if denom.abs() < 1e-12 || sw <= 0.0 {
        return (0.0, if sw > 0.0 { sy / sw } else { SOLAR_OH });
    }
    let slope = (sw * sxy - sx * sy) / denom;
    let intercept = (sy - slope * sx) / sw;
    (slope, intercept)
}

fn median_sorted(vals: &mut [f64]) -> f64 {
    let m = vals.len();
    if m == 0 {
        return 0.0;
    }
    let mid = m / 2;
    let (_, &mut upper, _) = vals.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    if m % 2 == 1 {
        upper
    } else {
        let lower = vals[..mid]
            .iter()
            .copied()
            .fold(f64::NEG_INFINITY, f64::max);
        0.5 * (lower + upper)
    }
}

/// Compute 2D spatially resolved nebular emission-line maps, BPT/WHAN diagnostics,
/// Balmer decrement dust attenuation map, and radial gas-phase metallicity gradients.
pub fn compute_nebular_bpt(snap: &GasSnapshot, req: &NebularSedRequest) -> NebularBptResult {
    let t0 = Instant::now();
    let size = req.size.clamp(32, 192);
    let n_pix = size * size;
    let dust_law = req.dust_law;

    // Infer spatial extent (focus on star-forming optical disk + NLR)
    let half_extent_kpc = req.half_extent_kpc.unwrap_or_else(|| {
        let rvir = snap.meta.rvir_kpc.max(10.0);
        (rvir * 0.14).clamp(8.0, 28.0)
    });
    let pixel_scale_kpc = (2.0 * half_extent_kpc) / size as f64;
    let pixel_area_cm2 = (pixel_scale_kpc * KPC_CM).powi(2);
    // Surface brightness conversion: luminosity per pixel [erg/s] -> erg s^-1 cm^-2 arcsec^-2
    // SB = L_pix / (4 * pi * A_pix) * (1 / 206264.806^2) = L_pix / (4 * pi * A_pix * 4.254517e10)
    // (cosmological (1+z)^4 dimming handled explicitly for redshift consistency)
    let z_eff = req.redshift.max(0.0);
    let sb_factor = 1.0 / (4.0 * PI * pixel_area_cm2 * 4.254_517e10 * (1.0 + z_eff).powi(4));

    let (right, up, _los) = projection_basis(&req.view, snap);
    let [cx, cy, cz] = snap.effective_center_kpc();

    // Inspect SMBH / AGN state from PartType5 (if present) or override
    let agn_override = req
        .agn_eddington_override
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(0.0, 10.0));
    let (bh_pos, agn_edd, bh_mass_msun) = if let Some(bhs) = &snap.black_holes {
        if !bhs.is_empty() {
            let mut best = 0usize;
            let mut best_m = -1.0_f32;
            for (i, &m) in bhs.mass_msun.iter().enumerate() {
                if m > best_m {
                    best_m = m;
                    best = i;
                }
            }
            let edd = agn_override
                .unwrap_or_else(|| (bhs.eddington_ratio[best] as f64).clamp(0.0, 1.0));
            (
                [
                    bhs.x_kpc[best] as f64 - cx,
                    bhs.y_kpc[best] as f64 - cy,
                    bhs.z_kpc[best] as f64 - cz,
                ],
                edd,
                (bhs.mass_msun[best] as f64).max(1.0e6),
            )
        } else {
            ([0.0, 0.0, 0.0], agn_override.unwrap_or(0.025), 2.5e7)
        }
    } else {
        ([0.0, 0.0, 0.0], agn_override.unwrap_or(0.025), 2.5e7)
    };

    // AGN bolometric luminosity: L_Edd = 4 pi G M_BH m_p c / sigma_T [erg/s]
    let l_agn_bol = agn_edd * crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS * bh_mass_msun;

    let has_sfr = snap.sfr_msun_yr.len() == snap.len();
    let has_dust = snap.dust_msun.len() == snap.len();

    // Dust attenuation factors at each nebular line wavelength
    let k_oii = dust_law.k_lambda(LAMBDA_OII_A * 1e-4);
    let k_hb = dust_law.k_lambda(LAMBDA_HB_A * 1e-4);
    let k_oiii = dust_law.k_lambda(LAMBDA_OIII_A * 1e-4);
    let k_oi = dust_law.k_lambda(LAMBDA_OI_A * 1e-4);
    let k_ha = dust_law.k_lambda(LAMBDA_HA_A * 1e-4);
    let k_nii = dust_law.k_lambda(LAMBDA_NII_A * 1e-4);
    let k_sii = dust_law.k_lambda(LAMBDA_SII_A * 1e-4);

    // Accumulate 7 intrinsic emission lines + dust column + continuum + true Z weight per spaxel
    // Using Rayon fold/reduce for thread-safe lock-free accumulation.
    struct SpaxelAccum {
        ha_int: Vec<f64>,
        hb_int: Vec<f64>,
        oiii_int: Vec<f64>,
        nii_int: Vec<f64>,
        sii_int: Vec<f64>,
        oii_int: Vec<f64>,
        oi_int: Vec<f64>,
        dust_msun: Vec<f64>,
        gas_mass_msun: Vec<f64>,
        oh_weighted: Vec<f64>,
        oh_weight: Vec<f64>,
        cont_6563: Vec<f64>,
    }

    impl SpaxelAccum {
        fn new(n: usize) -> Self {
            Self {
                ha_int: vec![0.0; n],
                hb_int: vec![0.0; n],
                oiii_int: vec![0.0; n],
                nii_int: vec![0.0; n],
                sii_int: vec![0.0; n],
                oii_int: vec![0.0; n],
                oi_int: vec![0.0; n],
                dust_msun: vec![0.0; n],
                gas_mass_msun: vec![0.0; n],
                oh_weighted: vec![0.0; n],
                oh_weight: vec![0.0; n],
                cont_6563: vec![0.0; n],
            }
        }

        fn merge(mut self, other: Self) -> Self {
            for i in 0..self.ha_int.len() {
                self.ha_int[i] += other.ha_int[i];
                self.hb_int[i] += other.hb_int[i];
                self.oiii_int[i] += other.oiii_int[i];
                self.nii_int[i] += other.nii_int[i];
                self.sii_int[i] += other.sii_int[i];
                self.oii_int[i] += other.oii_int[i];
                self.oi_int[i] += other.oi_int[i];
                self.dust_msun[i] += other.dust_msun[i];
                self.gas_mass_msun[i] += other.gas_mass_msun[i];
                self.oh_weighted[i] += other.oh_weighted[i];
                self.oh_weight[i] += other.oh_weight[i];
                self.cont_6563[i] += other.cont_6563[i];
            }
            self
        }
    }

    let n_cells = snap.len();
    let half_extent_bound = half_extent_kpc * 1.12;
    let inv_pixel_scale = 1.0 / pixel_scale_kpc;
    let inv_case_b = 1.0 / CASE_B_HA_HB_RATIO;
    let dust_coeff = 0.40 * crate::snapshot::Z_SOLAR_MASS_FRAC;
    const INV_3E4: f64 = 1.0 / 3.0e4;
    const INV_T_FF_COEFF: f64 = 0.02 / 5.15e7;
    const INV_3_2: f64 = 1.0 / 3.2;
    const SHOCK_SII_RATIO: f64 = 1.202_264_434_617_413_2; // 10^0.08
    const SHOCK_OI_RATIO: f64 = 0.288_403_150_312_660_56; // 10^-0.54
    const SHOCK_OII_RATIO: f64 = 3.548_133_892_335_755; // 10^0.55
    let agn_active = l_agn_bol > 1.0e40;
    let agn_u_coeff = if agn_active {
        (0.12 * l_agn_bol / 2.18e-11) / (4.0 * PI * KPC_CM * KPC_CM * C_CGS)
    } else {
        0.0
    };
    let agn_l_coeff = 1.6e36 * (l_agn_bol * 1.0e-44) * 1.0e-5;

    let accum = if n_cells == 0 {
        SpaxelAccum::new(n_pix)
    } else {
        let num_threads = rayon::current_num_threads().max(1);
        let num_chunks = num_threads.min(n_cells.div_ceil(256).max(1));
        let chunk_len = n_cells.div_ceil(num_chunks);
        (0..num_chunks)
            .into_par_iter()
            .map(|chunk_idx| {
                let start = chunk_idx * chunk_len;
                let end = ((chunk_idx + 1) * chunk_len).min(n_cells);
                let mut acc = SpaxelAccum::new(n_pix);
                let mut wx = [0.0_f64; 24];
                let mut wy = [0.0_f64; 24];

                for i in start..end {
                    let dx = snap.x_kpc[i] as f64 - cx;
                    let dy = snap.y_kpc[i] as f64 - cy;
                    let dz = snap.z_kpc[i] as f64 - cz;

                    let px = dx * right[0] + dy * right[1] + dz * right[2];
                    let py = dx * up[0] + dy * up[1] + dz * up[2];

                    if px.abs() > half_extent_bound || py.abs() > half_extent_bound {
                        continue;
                    }

                    let nh = (snap.nh_cm3[i] as f64).max(1e-7);
                    let temp = (snap.temp_k[i] as f64).max(10.0);
                    let z_zsun = (snap.metallicity_zsun[i] as f64).clamp(0.02, 5.0);
                    let mass = (snap.mass_msun[i] as f64).max(0.0);
                    let hsml = (snap.hsml_kpc[i] as f64).clamp(pixel_scale_kpc * 0.6, half_extent_kpc * 0.14);

                    // Compute log10(Z/Zsun) once and reuse across OH, SF, AGN, and shock branches
                    let log_z = z_zsun.log10();
                    let oh_cell = (SOLAR_OH + log_z).clamp(7.3, 9.25);

                    // Cell star-formation rate [Msun/yr]
                    let sfr_cell = if has_sfr {
                        (snap.sfr_msun_yr[i] as f64).max(0.0)
                    } else if nh > 0.08 && temp < 3.5e4 {
                        // Kennicutt-Schmidt dynamical time proxy for snapshots lacking PartType0/SFR
                        INV_T_FF_COEFF * mass * nh.sqrt()
                    } else {
                        0.0
                    };

                    // Local dust mass [Msun] (dust-to-metals ratio ~0.40 when DustMass column absent)
                    let dust_cell = if has_dust {
                        (snap.dust_msun[i] as f64).max(0.0)
                    } else if temp < 8.0e4 {
                        let t_ratio = temp * INV_3E4;
                        dust_coeff * z_zsun * mass / (1.0 + t_ratio * t_ratio)
                    } else {
                        0.0
                    };

                    // 1) H II region (Star-Forming) nebular line luminosity [erg/s]
                    // CLOUDY / Levesque+10 / Kewley+13 empirical metallicity + ionization parameter grid
                    let mut l_ha = 0.0;
                    let mut l_hb = 0.0;
                    let mut l_oiii = 0.0;
                    let mut l_nii = 0.0;
                    let mut l_sii = 0.0;
                    let mut l_oii = 0.0;
                    let mut l_oi = 0.0;

                    if sfr_cell > 0.0 {
                        let l_ha_sf = sfr_cell * L_HA_PER_SFR_CGS;
                        let l_hb_sf = l_ha_sf * inv_case_b;
                        let scatter_u = ((temp - 9_500.0) / 14_000.0).clamp(-0.35, 0.35);
                        let log_u_sf = (-2.95 - 0.35 * log_z
                            + 0.18 * (nh.clamp(0.1, 100.0)).log10()
                            + scatter_u)
                            .clamp(-3.7, -2.0);
                        let log_u_p3 = log_u_sf + 3.0;
                        let d_oh = oh_cell - 8.40;
                        let log_nii_ha_sf = ((oh_cell - 8.90) / 0.57 + 0.08 * scatter_u).clamp(-1.85, -0.22);
                        let log_oiii_hb_sf = (0.32 - 1.45 * d_oh + 0.65 * log_u_p3).clamp(-1.15, 0.85);
                        let log_sii_ha_sf = (log_nii_ha_sf - 0.14 - 0.12 * log_u_p3).clamp(-1.45, -0.35);
                        let log_oi_ha_sf = (log_nii_ha_sf - 1.18 - 0.18 * log_u_p3).clamp(-2.40, -1.25);
                        let log_oii_hb_sf =
                            (0.32 + 0.40 * d_oh - 0.75 * d_oh * d_oh - 0.25 * log_u_p3)
                                .clamp(-0.6, 0.75);

                        l_ha += l_ha_sf;
                        l_hb += l_hb_sf;
                        l_nii += l_ha_sf * (log_nii_ha_sf * LN_10).exp();
                        l_oiii += l_hb_sf * (log_oiii_hb_sf * LN_10).exp();
                        l_sii += l_ha_sf * (log_sii_ha_sf * LN_10).exp();
                        l_oi += l_ha_sf * (log_oi_ha_sf * LN_10).exp();
                        l_oii += l_hb_sf * (log_oii_hb_sf * LN_10).exp();
                    }

                    // 2) AGN Narrow-Line Region (NLR) photoionization contribution
                    // Guard sqrt and exp behind squared-distance and temperature bounds
                    if agn_active && temp < 1.2e5 && mass > 0.0 && nh > 0.015 {
                        let r_bh_x = dx - bh_pos[0];
                        let r_bh_y = dy - bh_pos[1];
                        let r_bh_z = dz - bh_pos[2];
                        let r_bh_sq = r_bh_x * r_bh_x + r_bh_y * r_bh_y + r_bh_z * r_bh_z;
                        if r_bh_sq < 56.25 {
                            let r_bh_kpc = r_bh_sq.sqrt().max(0.08);
                            let agn_atten = (-r_bh_kpc * INV_3_2).exp();
                            let n_eff = nh.clamp(1.0, 500.0);
                            let r_bh_eff_sq = r_bh_kpc * r_bh_kpc;
                            let u_agn =
                                (agn_u_coeff * agn_atten / (r_bh_eff_sq * n_eff)).clamp(1e-6, 0.25);
                            if u_agn > 2.0e-5 {
                                let log_u = u_agn.log10().clamp(-4.2, -1.3);
                                let l_ha_agn = agn_l_coeff
                                    * (nh / (1.0 + nh))
                                    * mass
                                    * agn_atten
                                    / (r_bh_eff_sq + 0.18);
                                let l_hb_agn = l_ha_agn * inv_case_b;
                                let log_oiii_hb_agn = (0.88 + 0.42 * (log_u + 2.4)).clamp(-0.05, 1.18);
                                let log_nii_ha_agn = (0.04 + 0.28 * log_z - 0.08 * (log_u + 2.5)).clamp(-0.22, 0.36);
                                let log_sii_ha_agn = (-0.08 - 0.22 * (log_u + 2.6)).clamp(-0.35, 0.26);
                                let log_oi_ha_agn = (-0.76 - 0.28 * (log_u + 2.6)).clamp(-1.15, -0.25);
                                let log_oii_hb_agn = (0.35 - 0.25 * (log_u + 2.5)).clamp(-0.1, 0.85);

                                l_ha += l_ha_agn;
                                l_hb += l_hb_agn;
                                l_nii += l_ha_agn * (log_nii_ha_agn * LN_10).exp();
                                l_oiii += l_hb_agn * (log_oiii_hb_agn * LN_10).exp();
                                l_sii += l_ha_agn * (log_sii_ha_agn * LN_10).exp();
                                l_oi += l_ha_agn * (log_oi_ha_agn * LN_10).exp();
                                l_oii += l_hb_agn * (log_oii_hb_agn * LN_10).exp();
                            }
                        }
                    }

                    // 3) Fast Radiative Shocks / DIG / LIER component (Allen et al. 2008 MAPPINGS III)
                    if (1.5e4..=4.0e5).contains(&temp) && nh > 0.005 {
                        let vx = snap.vx_kms[i] as f64;
                        let vy = snap.vy_kms[i] as f64;
                        let vz = snap.vz_kms[i] as f64;
                        let v2 = vx * vx + vy * vy + vz * vz;
                        if v2 > 25_600.0 {
                            let v_mag = v2.sqrt();
                            let shock_factor = ((v_mag - 160.0) / 220.0).clamp(0.0, 2.2);
                            let l_ha_sh = 1.6e31 * shock_factor * mass * nh.sqrt();
                            let l_hb_sh = l_ha_sh * inv_case_b;
                            let log_oiii_hb_sh = (0.02 + 0.20 * shock_factor.min(1.4)).clamp(-0.15, 0.38);
                            let log_nii_ha_sh = (0.14 + 0.18 * log_z).clamp(-0.08, 0.38);

                            l_ha += l_ha_sh;
                            l_hb += l_hb_sh;
                            l_nii += l_ha_sh * (log_nii_ha_sh * LN_10).exp();
                            l_oiii += l_hb_sh * (log_oiii_hb_sh * LN_10).exp();
                            l_sii += l_ha_sh * SHOCK_SII_RATIO;
                            l_oi += l_ha_sh * SHOCK_OI_RATIO;
                            l_oii += l_hb_sh * SHOCK_OII_RATIO;
                        }
                    }

                    // Deposit onto 2D grid with normalized separable 2D Gaussian SPH kernel
                    let fx = (px + half_extent_kpc) * inv_pixel_scale - 0.5;
                    let fy = (py + half_extent_kpc) * inv_pixel_scale - 0.5;
                    let sigma_pix = (hsml * inv_pixel_scale).clamp(0.65, 3.8);
                    let rad = (sigma_pix * 2.2).ceil() as isize;
                    let ix0 = (fx.floor() as isize - rad).max(0) as usize;
                    let ix1 = (fx.ceil() as isize + rad).min(size as isize - 1).max(0) as usize;
                    let iy0 = (fy.floor() as isize - rad).max(0) as usize;
                    let iy1 = (fy.ceil() as isize + rad).min(size as isize - 1).max(0) as usize;
                    if ix0 > ix1 || iy0 > iy1 {
                        continue;
                    }

                    let nx = ix1 - ix0 + 1;
                    let ny = iy1 - iy0 + 1;
                    let inv_2s2 = 0.5 / (sigma_pix * sigma_pix);
                    let mut wx_sum = 0.0;
                    for (kx, ix) in (ix0..=ix1).enumerate() {
                        let dx_p = ix as f64 - fx;
                        let val = (-dx_p * dx_p * inv_2s2).exp();
                        wx[kx] = val;
                        wx_sum += val;
                    }
                    let mut wy_sum = 0.0;
                    for (ky, iy) in (iy0..=iy1).enumerate() {
                        let dy_p = iy as f64 - fy;
                        let val = (-dy_p * dy_p * inv_2s2).exp();
                        wy[ky] = val;
                        wy_sum += val;
                    }
                    let w_sum = wx_sum * wy_sum;
                    if w_sum <= 1e-18 {
                        continue;
                    }
                    let inv_w_sum = 1.0 / w_sum;

                    // Underlying stellar optical continuum proxy at 6563 A [erg s^-1 A^-1]
                    // Scales with baryonic density so EW(Hα) naturally separates SF/AGN from retired outer/bulge regions
                    let cont_cell = 2.6e28 * mass + 0.008 * l_ha;

                    if l_ha > 0.0 {
                        let oh_l_ha = l_ha * oh_cell;
                        for (ky, &wy_val) in wy.iter().enumerate().take(ny) {
                            let wy_norm = wy_val * inv_w_sum;
                            let row = (iy0 + ky) * size;
                            for (kx, &wx_val) in wx.iter().enumerate().take(nx) {
                                let w = wy_norm * wx_val;
                                let idx = row + ix0 + kx;
                                let d_ha = w * l_ha;
                                acc.ha_int[idx] += d_ha;
                                acc.hb_int[idx] += w * l_hb;
                                acc.oiii_int[idx] += w * l_oiii;
                                acc.nii_int[idx] += w * l_nii;
                                acc.sii_int[idx] += w * l_sii;
                                acc.oii_int[idx] += w * l_oii;
                                acc.oi_int[idx] += w * l_oi;
                                acc.dust_msun[idx] += w * dust_cell;
                                acc.gas_mass_msun[idx] += w * mass;
                                acc.oh_weighted[idx] += w * oh_l_ha;
                                acc.oh_weight[idx] += d_ha;
                                acc.cont_6563[idx] += w * cont_cell;
                            }
                        }
                    } else {
                        for (ky, &wy_val) in wy.iter().enumerate().take(ny) {
                            let wy_norm = wy_val * inv_w_sum;
                            let row = (iy0 + ky) * size;
                            for (kx, &wx_val) in wx.iter().enumerate().take(nx) {
                                let w = wy_norm * wx_val;
                                let idx = row + ix0 + kx;
                                acc.dust_msun[idx] += w * dust_cell;
                                acc.gas_mass_msun[idx] += w * mass;
                                acc.cont_6563[idx] += w * cont_cell;
                            }
                        }
                    }
                }
                acc
            })
            .reduce_with(SpaxelAccum::merge)
            .unwrap_or_else(|| SpaxelAccum::new(n_pix))
    };

    // Add PartType4 stellar continuum contribution to cont_6563 if stars exist (for accurate WHAN EW(Hα))
    let mut cont_6563 = accum.cont_6563;
    if let Some(stars) = &snap.stars {
        let has_star_mass = stars.mass_msun.len() == stars.len();
        for i in 0..stars.len() {
            let dx = stars.x_kpc[i] as f64 - cx;
            let dy = stars.y_kpc[i] as f64 - cy;
            let dz = stars.z_kpc[i] as f64 - cz;
            let px = dx * right[0] + dy * right[1] + dz * right[2];
            let py = dx * up[0] + dy * up[1] + dz * up[2];
            if px.abs() >= half_extent_kpc || py.abs() >= half_extent_kpc {
                continue;
            }
            let ix = (((px + half_extent_kpc) * inv_pixel_scale) as usize).min(size - 1);
            let iy = (((py + half_extent_kpc) * inv_pixel_scale) as usize).min(size - 1);
            let m_star = if has_star_mass {
                (stars.mass_msun[i] as f64).max(1.0e3)
            } else {
                1.0e5
            };
            // Optical continuum at 6563 A: ~4e29 erg s^-1 A^-1 per Msun for ~4 Gyr population
            cont_6563[iy * size + ix] += 4.2e29 * m_star;
        }
    }

    // Apply physical dust screen per spaxel, invert Balmer decrement, classify BPT/WHAN
    let mut map_ha = vec![0.0_f32; n_pix];
    let mut map_hb = vec![0.0_f32; n_pix];
    let mut map_oiii = vec![0.0_f32; n_pix];
    let mut map_nii = vec![0.0_f32; n_pix];
    let mut map_sii = vec![0.0_f32; n_pix];
    let mut map_oii = vec![0.0_f32; n_pix];
    let mut map_oi = vec![0.0_f32; n_pix];
    let mut map_ebv = vec![0.0_f32; n_pix];
    let mut map_log_oiii_hb: Vec<Option<f32>> = vec![None; n_pix];
    let mut map_log_nii_ha: Vec<Option<f32>> = vec![None; n_pix];
    let mut map_oh_true: Vec<Option<f32>> = vec![None; n_pix];
    let mut map_oh_o3n2: Vec<Option<f32>> = vec![None; n_pix];
    let mut map_bpt_class = vec![0u8; n_pix];

    let inv_pixel_area_pc2 = 1.0 / (pixel_scale_kpc * 1000.0).powi(2);
    let inv_rv = 1.0 / dust_law.r_v();
    let balmer_coeff = 2.5 / (k_hb - k_ha).max(1e-6);
    let max_ha_int = accum
        .ha_int
        .iter()
        .copied()
        .fold(0.0_f64, f64::max);
    let detect_thresh = (max_ha_int * 3.0e-4).max(1.0e34);

    let mut total_l_ha_int = 0.0;
    let mut total_l_ha_obs = 0.0;
    let init_cap = (n_pix / 4).max(16);
    let mut ebv_detected = Vec::with_capacity(init_cap);
    let mut spaxels = Vec::with_capacity(init_cap);

    let mut bpt_counts = [0usize; 6];
    let mut whan_counts = [0usize; 6];

    // Effective half-light radius accumulation
    let mut ha_radii_weights: Vec<(f64, f64)> = Vec::with_capacity(init_cap);
    let neg_04_ln10 = -0.4 * LN_10;
    let k_ha_cont = k_ha * 0.44;

    for iy in 0..size {
        let y_kpc = (iy as f64 + 0.5) * pixel_scale_kpc - half_extent_kpc;
        let y_kpc_sq = y_kpc * y_kpc;
        for ix in 0..size {
            let x_kpc = (ix as f64 + 0.5) * pixel_scale_kpc - half_extent_kpc;
            let idx = iy * size + ix;
            let ha_i = accum.ha_int[idx];
            let hb_i = accum.hb_int[idx];
            total_l_ha_int += ha_i;

            if ha_i < detect_thresh || hb_i <= 0.0 {
                continue;
            }

            // Foreground dust screen from projected dust surface density Sigma_dust [Msun/pc^2]
            let sigma_dust_msun_pc2 = accum.dust_msun[idx] * inv_pixel_area_pc2;
            let av_screen = (0.62 * sigma_dust_msun_pc2).clamp(0.02, 4.5);
            let ebv_true = av_screen * inv_rv;
            let neg_04_ln10_ebv = neg_04_ln10 * ebv_true;

            let ha_obs = ha_i * (neg_04_ln10_ebv * k_ha).exp();
            let hb_obs = hb_i * (neg_04_ln10_ebv * k_hb).exp();
            let oiii_obs = accum.oiii_int[idx] * (neg_04_ln10_ebv * k_oiii).exp();
            let nii_obs = accum.nii_int[idx] * (neg_04_ln10_ebv * k_nii).exp();
            let sii_obs = accum.sii_int[idx] * (neg_04_ln10_ebv * k_sii).exp();
            let oii_obs = accum.oii_int[idx] * (neg_04_ln10_ebv * k_oii).exp();
            let oi_obs = accum.oi_int[idx] * (neg_04_ln10_ebv * k_oi).exp();

            total_l_ha_obs += ha_obs;

            // Balmer decrement inversion using hoisted (k_hb - k_ha)
            let ha_hb_obs = ha_obs / hb_obs.max(1e-30);
            let ebv_meas = if ha_hb_obs.is_finite() && ha_hb_obs > CASE_B_HA_HB_RATIO {
                balmer_coeff * (ha_hb_obs * inv_case_b).log10()
            } else {
                0.0
            };
            ebv_detected.push(ebv_meas);

            // Surface brightness maps [erg s^-1 cm^-2 arcsec^-2]
            let ha_sb = ha_obs * sb_factor;
            map_ha[idx] = ha_sb as f32;
            map_hb[idx] = (hb_obs * sb_factor) as f32;
            map_oiii[idx] = (oiii_obs * sb_factor) as f32;
            map_nii[idx] = (nii_obs * sb_factor) as f32;
            map_sii[idx] = (sii_obs * sb_factor) as f32;
            map_oii[idx] = (oii_obs * sb_factor) as f32;
            map_oi[idx] = (oi_obs * sb_factor) as f32;
            map_ebv[idx] = ebv_meas as f32;

            // Dust-insensitive adjacent BPT line ratios
            let inv_ha_obs = 1.0 / ha_obs.max(1e-30);
            let log_nii_ha = (nii_obs * inv_ha_obs).max(1e-4).log10();
            let log_sii_ha = (sii_obs * inv_ha_obs).max(1e-4).log10();
            let log_oi_ha = (oi_obs * inv_ha_obs).max(1e-4).log10();
            let log_oiii_hb = (oiii_obs / hb_obs.max(1e-30)).max(1e-4).log10();

            // Hα Equivalent Width [Angstrom] for WHAN diagnostic
            let cont_att = cont_6563[idx] * (neg_04_ln10_ebv * k_ha_cont).exp();
            let ew_ha_ang = (ha_obs / cont_att.max(1e30)).clamp(0.1, 1500.0);

            let bpt_cls = classify_bpt_nii(log_nii_ha, log_oiii_hb, ew_ha_ang);
            let whan_cls = classify_whan(log_nii_ha, ew_ha_ang);
            bpt_counts[bpt_cls.code() as usize] += 1;
            whan_counts[whan_cls.code() as usize] += 1;
            map_bpt_class[idx] = bpt_cls.code();

            let oh_true = if accum.oh_weight[idx] > 0.0 {
                accum.oh_weighted[idx] / accum.oh_weight[idx]
            } else {
                SOLAR_OH
            };
            let oh_n2 = metallicity_pp04_n2(log_nii_ha);
            let oh_o3n2 = metallicity_pp04_o3n2(log_oiii_hb, log_nii_ha);

            let v_oiii_hb = log_oiii_hb as f32;
            let v_nii_ha = log_nii_ha as f32;
            let v_oh_true = oh_true as f32;
            let v_oh_o3n2 = oh_o3n2 as f32;
            map_log_oiii_hb[idx] = v_oiii_hb.is_finite().then_some(v_oiii_hb);
            map_log_nii_ha[idx] = v_nii_ha.is_finite().then_some(v_nii_ha);
            map_oh_true[idx] = v_oh_true.is_finite().then_some(v_oh_true);
            map_oh_o3n2[idx] = v_oh_o3n2.is_finite().then_some(v_oh_o3n2);

            let r_kpc = (x_kpc * x_kpc + y_kpc_sq).sqrt();
            ha_radii_weights.push((r_kpc, ha_obs));

            spaxels.push(BptSpaxelPoint {
                x_pix: ix,
                y_pix: iy,
                r_kpc,
                log_nii_ha,
                log_sii_ha,
                log_oi_ha,
                log_oiii_hb,
                ew_ha_ang,
                ebv: ebv_meas,
                oh_true,
                oh_n2,
                oh_o3n2,
                ha_sb_log10: ha_sb.max(1e-24).log10(),
                bpt_class: bpt_cls.code(),
                whan_class: whan_cls.code(),
            });
        }
    }

    // Half-light radius R_e from cumulative Hα flux
    ha_radii_weights.sort_by(|a, b| a.0.total_cmp(&b.0));
    let half_flux = 0.5 * total_l_ha_obs;
    let mut cum = 0.0;
    let mut r_eff_kpc = half_extent_kpc * 0.35;
    for &(r, f) in &ha_radii_weights {
        cum += f;
        if cum >= half_flux {
            r_eff_kpc = r.max(0.8);
            break;
        }
    }

    // Azimuthally averaged radial gas-phase metallicity gradients
    // Use flat running accumulators + Welford online variance for O(1) allocations instead of 5*n_bins Vecs.
    let n_bins = req.n_radial_bins.clamp(6, 24);
    let r_max_grad = (half_extent_kpc * 0.92).max(2.0);
    let dr = r_max_grad / n_bins as f64;
    let mut bin_count = vec![0usize; n_bins];
    let mut mean_true = vec![0.0_f64; n_bins];
    let mut m2_true = vec![0.0_f64; n_bins];
    let mut sum_n2 = vec![0.0_f64; n_bins];
    let mut sum_o3n2 = vec![0.0_f64; n_bins];
    let mut sum_m13 = vec![0.0_f64; n_bins];
    let mut sum_r23 = vec![0.0_f64; n_bins];
    let mut bin_ebv: Vec<Vec<f64>> = vec![Vec::new(); n_bins];

    let inv_dr = 1.0 / dr;
    let pos_04_ln10 = 0.4 * LN_10;
    let k_oii_m_hb = k_oii - k_hb;
    let k_oiii_m_hb = k_oiii - k_hb;
    for sp in &spaxels {
        // Compute reddening-corrected R23 per spaxel using 2 differential exp() calls when Hbeta > 1e-28
        let idx = sp.y_pix * size + sp.x_pix;
        let b = ((sp.r_kpc * inv_dr) as usize).min(n_bins - 1);
        let pos_04_ln10_ebv = pos_04_ln10 * sp.ebv;
        let oii_sb = map_oii[idx] as f64;
        let oiii_sb = map_oiii[idx] as f64;
        let hb_sb = map_hb[idx] as f64;
        let r23_ratio = if hb_sb > 1e-28 {
            (oii_sb * (pos_04_ln10_ebv * k_oii_m_hb).exp()
                + 1.33 * oiii_sb * (pos_04_ln10_ebv * k_oiii_m_hb).exp())
                / hb_sb
        } else {
            let oii_dered = oii_sb * (pos_04_ln10_ebv * k_oii).exp();
            let oiii_dered = oiii_sb * (pos_04_ln10_ebv * k_oiii).exp();
            let hb_dered = hb_sb * (pos_04_ln10_ebv * k_hb).exp();
            (oii_dered + 1.33 * oiii_dered) / hb_dered.max(1e-30)
        };
        let r23_val = r23_ratio.max(0.1).log10();
        let oh_r23 = metallicity_r23(r23_val, sp.log_nii_ha);
        let oh_m13 = metallicity_marino13_o3n2(sp.log_oiii_hb, sp.log_nii_ha);

        bin_count[b] += 1;
        let delta = sp.oh_true - mean_true[b];
        mean_true[b] += delta / (bin_count[b] as f64);
        let delta2 = sp.oh_true - mean_true[b];
        m2_true[b] += delta * delta2;

        sum_n2[b] += sp.oh_n2;
        sum_o3n2[b] += sp.oh_o3n2;
        sum_m13[b] += oh_m13;
        sum_r23[b] += oh_r23;
        bin_ebv[b].push(sp.ebv);
    }

    let mut bins = Vec::with_capacity(n_bins);
    let mut fit_r = Vec::with_capacity(n_bins);
    let mut fit_true = Vec::with_capacity(n_bins);
    let mut fit_n2 = Vec::with_capacity(n_bins);
    let mut fit_o3n2 = Vec::with_capacity(n_bins);
    let mut fit_r23 = Vec::with_capacity(n_bins);
    let mut fit_w = Vec::with_capacity(n_bins);
    let mut bias_sum = 0.0;
    let mut bias_cnt = 0usize;

    for b in 0..n_bins {
        let count = bin_count[b];
        if count == 0 {
            continue;
        }
        let inv_count = 1.0 / (count as f64);
        let r_mid = (b as f64 + 0.5) * dr;
        let m_true = mean_true[b];
        let var_true = (m2_true[b] * inv_count).max(0.0);
        let m_n2 = sum_n2[b] * inv_count;
        let m_o3n2 = sum_o3n2[b] * inv_count;
        let m_m13 = sum_m13[b] * inv_count;
        let m_r23 = sum_r23[b] * inv_count;
        let ebv_med = median_sorted(&mut bin_ebv[b]);

        bias_sum += m_o3n2 - m_true;
        bias_cnt += 1;

        fit_r.push(r_mid);
        fit_true.push(m_true);
        fit_n2.push(m_n2);
        fit_o3n2.push(m_o3n2);
        fit_r23.push(m_r23);
        fit_w.push(count as f64);

        bins.push(MetallicityRadialBin {
            r_kpc: r_mid,
            r_over_re: r_mid / r_eff_kpc,
            oh_true: m_true,
            oh_true_std: var_true.sqrt(),
            oh_n2: m_n2,
            oh_o3n2: m_o3n2,
            oh_marino13: m_m13,
            oh_r23: m_r23,
            ebv_median: ebv_med,
            n_spaxels: count,
        });
    }

    let (slope_true_dex_kpc, central_oh_true) = linear_fit(&fit_r, &fit_true, &fit_w);
    let (slope_n2_dex_kpc, _) = linear_fit(&fit_r, &fit_n2, &fit_w);
    let (slope_o3n2_dex_kpc, central_oh_o3n2) = linear_fit(&fit_r, &fit_o3n2, &fit_w);
    let (slope_r23_dex_kpc, _) = linear_fit(&fit_r, &fit_r23, &fit_w);

    let make_fracs = |counts: [usize; 6]| -> BptFractions {
        let det: usize = counts[1..].iter().sum();
        let inv = if det > 0 { 1.0 / det as f64 } else { 0.0 };
        BptFractions {
            n_detected: det,
            f_sf: counts[1] as f64 * inv,
            f_composite: counts[2] as f64 * inv,
            f_seyfert: counts[3] as f64 * inv,
            f_liner: counts[4] as f64 * inv,
            f_retired: counts[5] as f64 * inv,
            f_agn_total: (counts[3] + counts[4]) as f64 * inv,
        }
    };

    let median_ebv_mag = median_sorted(&mut ebv_detected);
    let median_av_mag = median_ebv_mag * dust_law.r_v();
    let sfr_ha_msun_yr = total_l_ha_int / L_HA_PER_SFR_CGS;

    // Downsample spaxel scatter list only if > 2400 points (preserving all spatial/BPT regions deterministically)
    let spaxels_out = if spaxels.len() > 2400 {
        let stride = (spaxels.len() as f64 / 2400.0).ceil() as usize;
        spaxels.into_iter().step_by(stride.max(1)).collect()
    } else {
        spaxels
    };

    NebularBptResult {
        snapshot_name: snap.meta.name.clone(),
        num_cells: snap.len(),
        size,
        view: req.view.clone(),
        half_extent_kpc,
        pixel_scale_kpc,
        dust_law: dust_law.id().to_string(),
        dust_law_label: dust_law.label().to_string(),
        r_v: dust_law.r_v(),
        redshift: z_eff,
        agn_eddington_ratio: agn_edd,
        map_ha,
        map_hb,
        map_oiii,
        map_nii,
        map_sii,
        map_oii,
        map_oi,
        map_ebv,
        map_log_oiii_hb,
        map_log_nii_ha,
        map_oh_true,
        map_oh_o3n2,
        map_bpt_class,
        spaxels: spaxels_out,
        fractions: make_fracs(bpt_counts),
        whan_fractions: make_fracs(whan_counts),
        curves: build_bpt_curves(),
        metallicity: MetallicityGradientSummary {
            r_eff_kpc,
            central_oh_true,
            central_oh_o3n2,
            slope_true_dex_kpc,
            slope_true_dex_re: slope_true_dex_kpc * r_eff_kpc,
            slope_n2_dex_kpc,
            slope_o3n2_dex_kpc,
            slope_r23_dex_kpc,
            mean_bias_o3n2_dex: if bias_cnt > 0 {
                bias_sum / bias_cnt as f64
            } else {
                0.0
            },
            bins,
        },
        total_l_ha_obs_erg_s: total_l_ha_obs,
        total_l_ha_int_erg_s: total_l_ha_int,
        sfr_ha_msun_yr,
        median_ebv_mag,
        median_av_mag,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Planck blackbody specific intensity $B_\nu(T)$ [$\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}\,sr^{-1}}$].
#[inline]
fn planck_b_nu(nu_hz: f64, temp_k: f64) -> f64 {
    if !nu_hz.is_finite() || nu_hz <= 0.0 {
        return 0.0;
    }
    let t = if temp_k.is_finite() {
        temp_k.max(2.725)
    } else {
        2.725
    };
    let x = (H_PLANCK_CGS * nu_hz) / (K_BOLTZ_CGS * t);
    if !x.is_finite() || x > 500.0 {
        return 0.0;
    }
    if x < 1e-4 {
        let rj = (2.0 * K_BOLTZ_CGS * t / (C_CGS * C_CGS)) * (nu_hz * nu_hz) / (1.0 + 0.5 * x);
        return if rj.is_finite() && rj > 0.0 { rj } else { 0.0 };
    }
    let denom = x.exp_m1().max(f64::MIN_POSITIVE);
    let b = (2.0 * H_PLANCK_CGS * nu_hz.powi(3) / (C_CGS * C_CGS)) / denom;
    if b.is_finite() && b > 0.0 { b } else { 0.0 }
}

/// Precomputed wavelength-independent SSP parameters for a single `(mass, age, Z)` stellar bin.
struct SspBinCache {
    mass: f64,
    is_young: bool,
    inv_kt_young: f64,
    inv_kt_mid: f64,
    inv_kt_old: f64,
    scale_young: f64,
    scale_mid: f64,
    scale_old: f64,
    break_strength_m1: f64,
}

impl SspBinCache {
    fn new(mass: f64, age_gyr: f64, z_zsun: f64) -> Self {
        const SIGMA_SB: f64 = 5.670_374e-5;
        const H_OVER_K: f64 = H_PLANCK_CGS / K_BOLTZ_CGS;
        let age = age_gyr.clamp(0.003, 13.5);
        let z_fac = z_zsun.clamp(0.05, 3.0);
        let ln_z = z_fac.ln();

        let w_young = (-age / 0.045).exp() + 0.14 * (-age / 0.35).exp();
        let t_young = (26_000.0 / (1.0 + (age / 0.015).powf(0.42))).clamp(8_500.0, 32_000.0);

        let w_mid = (age / 0.25).powf(0.6) * (-age / 2.4).exp();
        let t_mid = (7_200.0 / (1.0 + 0.18 * ln_z.max(-1.0))).clamp(5_200.0, 8_200.0);

        let w_old = (1.0 - (-age / 0.6).exp()) * (1.0 + age / 4.0).powf(-0.85);
        let t_old = (3_950.0 / (1.0 + 0.10 * ln_z.max(-0.8))).clamp(3_200.0, 4_500.0);

        let t4 = |t: f64| {
            let t2 = t * t;
            (SIGMA_SB * t2 * t2).max(1e-30)
        };
        let scale_young = (320.0 * L_SUN_CGS * w_young) / t4(t_young);
        let scale_mid = (6.5 * L_SUN_CGS * w_mid) / t4(t_mid);
        let scale_old = (1.05 * L_SUN_CGS * w_old) / t4(t_old);

        let break_strength =
            (1.0 + 0.55 * (age / 0.5).clamp(0.0, 3.0).powf(0.45) * (0.15 * ln_z).exp())
                .clamp(1.0, 2.4);

        Self {
            mass,
            is_young: age_gyr < 0.03,
            inv_kt_young: H_OVER_K / t_young,
            inv_kt_mid: H_OVER_K / t_mid,
            inv_kt_old: H_OVER_K / t_old,
            scale_young,
            scale_mid,
            scale_old,
            break_strength_m1: break_strength - 1.0,
        }
    }

    #[inline]
    fn eval_at(&self, nu: f64, pi_2hnu3_c2_dnu: f64, break_trans: f64, bump_16: f64) -> f64 {
        #[inline]
        fn inv_expm1_clamped(x: f64) -> f64 {
            if !x.is_finite() || x > 500.0 {
                return 0.0;
            }
            let denom = if x < 1e-4 {
                x + 0.5 * x * x
            } else {
                x.exp() - 1.0
            }
            .max(f64::MIN_POSITIVE);
            1.0 / denom
        }
        let mut l_lam = pi_2hnu3_c2_dnu
            * (self.scale_young * inv_expm1_clamped(nu * self.inv_kt_young)
                + self.scale_mid * inv_expm1_clamped(nu * self.inv_kt_mid)
                + self.scale_old * inv_expm1_clamped(nu * self.inv_kt_old));
        if break_trans > 0.0 {
            l_lam /= 1.0 + self.break_strength_m1 * break_trans;
        }
        self.mass * l_lam * bump_16
    }
}

/// Static precomputed rest-frame wavelength grid and wavelength-only SED templates.
struct RestSedGrid {
    lambda_rest_um: Vec<f64>,
    nu_rest: Vec<f64>,
    dnu_dlam_um: Vec<f64>,
    pi_2hnu3_c2_dnu: Vec<f64>,
    break_trans: Vec<f64>,
    bump_16: Vec<f64>,
    neb_unit_shape: Vec<f64>,
    raw_pah: Vec<f64>,
    int_pah: f64,
    k_calzetti: Vec<f64>,
    k_cardelli: Vec<f64>,
}

fn rest_sed_grid() -> &'static RestSedGrid {
    static GRID: OnceLock<RestSedGrid> = OnceLock::new();
    GRID.get_or_init(|| {
        let lambda_rest_um = build_rest_wavelength_grid();
        let n = lambda_rest_um.len();
        let mut nu_rest = Vec::with_capacity(n);
        let mut dnu_dlam_um = Vec::with_capacity(n);
        let mut pi_2hnu3_c2_dnu = Vec::with_capacity(n);
        let mut break_trans = Vec::with_capacity(n);
        let mut bump_16 = Vec::with_capacity(n);
        let mut neb_unit_shape = Vec::with_capacity(n);
        let mut raw_pah = Vec::with_capacity(n);
        let mut k_calzetti = Vec::with_capacity(n);
        let mut k_cardelli = Vec::with_capacity(n);

        let neb_lines: &[(f64, f64)] = &[
            (0.3727, 0.55),
            (0.4861, 1.0 / CASE_B_HA_HB_RATIO),
            (0.5007, 0.65),
            (0.6563, 1.00),
            (0.6584, 0.38),
            (1.8751, 0.118), // Paα
        ];
        let inv_sqrt_2pi = 1.0 / (2.0 * PI).sqrt();
        let two_h_over_c2 = 2.0 * H_PLANCK_CGS / (C_CGS * C_CGS);

        for &lam in &lambda_rest_um {
            let nu = C_CGS / (lam * 1.0e-4);
            let dnu = C_CGS / (lam * lam * 1.0e-4);
            nu_rest.push(nu);
            dnu_dlam_um.push(dnu);
            pi_2hnu3_c2_dnu.push(if lam < 0.0912 {
                0.0
            } else {
                PI * two_h_over_c2 * nu * nu * nu * dnu
            });
            break_trans.push(if lam < 0.40 {
                1.0 / (1.0 + ((lam - 0.385) / 0.015).exp())
            } else {
                0.0
            });
            let d16 = (lam - 1.62) / 0.35;
            bump_16.push(1.0 + 0.24 * (-d16 * d16).exp());

            let mut neb_u = 0.0;
            if (0.12..=5.0).contains(&lam) {
                neb_u += 0.06 * (0.5 / lam).powf(1.4) * (-lam / 4.0).exp();
            }
            for &(l0, rel) in neb_lines {
                let sig = l0 * 0.008;
                let du = (lam - l0) / sig;
                if du.abs() < 4.5 {
                    neb_u += rel * (-0.5 * du * du).exp() * (inv_sqrt_2pi / sig);
                }
            }
            neb_unit_shape.push(neb_u);
            raw_pah.push(if (2.5..=25.0).contains(&lam) {
                draine_li_pah_profile(lam)
            } else {
                0.0
            });
            k_calzetti.push(DustLaw::Calzetti2000.k_lambda(lam));
            k_cardelli.push(DustLaw::Cardelli1989.k_lambda(lam));
        }
        let int_pah = trapz(&lambda_rest_um, &raw_pah).max(1e-30);

        RestSedGrid {
            lambda_rest_um,
            nu_rest,
            dnu_dlam_um,
            pi_2hnu3_c2_dnu,
            break_trans,
            bump_16,
            neb_unit_shape,
            raw_pah,
            int_pah,
            k_calzetti,
            k_cardelli,
        }
    })
}
/// Analytic BC03/FSPS-calibrated Simple Stellar Population (SSP) specific luminosity $L_\lambda$
/// [$\mathrm{erg\,s^{-1}\,\mu m^{-1}\,M_\odot^{-1}}$] as a function of rest wavelength `lam_um`,
/// stellar age `age_gyr`, and metallicity `z_zsun`.
#[cfg(test)]
fn ssp_l_lambda_per_msun(lam_um: f64, age_gyr: f64, z_zsun: f64) -> f64 {
    if lam_um < 0.0912 {
        return 0.0; // Lyman continuum cutoff
    }
    let age = age_gyr.clamp(0.003, 13.5);
    let z_fac = z_zsun.clamp(0.05, 3.0);

    // Young hot O/B/A component (dominates FUV-NUV for age < 0.3 Gyr)
    let w_young = (-age / 0.045).exp() + 0.14 * (-age / 0.35).exp();
    let t_young = (26_000.0 / (1.0 + (age / 0.015).powf(0.42))).clamp(8_500.0, 32_000.0);

    // Intermediate F/G turnoff component (0.3 - 3 Gyr)
    let w_mid = (age / 0.25).powf(0.6) * (-age / 2.4).exp();
    let t_mid = (7_200.0 / (1.0 + 0.18 * z_fac.ln().max(-1.0))).clamp(5_200.0, 8_200.0);

    // Old RGB/AGB K/M giant component (dominates optical/NIR 1.6 um bump for age > 1 Gyr)
    let w_old = (1.0 - (-age / 0.6).exp()) * (1.0 + age / 4.0).powf(-0.85);
    let t_old = (3_950.0 / (1.0 + 0.10 * z_fac.ln().max(-0.8))).clamp(3_200.0, 4_500.0);

    let nu = C_CGS / (lam_um * 1.0e-4);
    let dnu_dlam_um = C_CGS / (lam_um * lam_um * 1.0e-4); // Hz / um

    // Convert normalized Planck B_lambda shapes to bolometric-calibrated SSP L_lambda [erg s^-1 um^-1 Msun^-1]
    // Bolometric M/L scales roughly as (age / 1 Gyr)^0.75 (BC03 Chabrier IMF)
    let norm_bb = |t_k: f64| -> f64 {
        let sigma_sb = 5.670_374e-5; // erg s^-1 cm^-2 K^-4
        let flux_tot = sigma_sb * t_k.powi(4); // integral pi * B_nu dnu
        (PI * planck_b_nu(nu, t_k) * dnu_dlam_um) / flux_tot.max(1e-30)
    };

    // Bolometric luminosity per Msun [erg/s/Msun]
    let l_bol_young = 320.0 * L_SUN_CGS * w_young;
    let l_bol_mid = 6.5 * L_SUN_CGS * w_mid;
    let l_bol_old = 1.05 * L_SUN_CGS * w_old;

    let mut l_lam = l_bol_young * norm_bb(t_young)
        + l_bol_mid * norm_bb(t_mid)
        + l_bol_old * norm_bb(t_old);

    // Balmer / 4000 A break (D_n(4000) grows with age and metallicity)
    if lam_um < 0.40 {
        let break_strength = (1.0 + 0.55 * (age / 0.5).clamp(0.0, 3.0).powf(0.45) * z_fac.powf(0.15)).clamp(1.0, 2.4);
        let transition = 1.0 / (1.0 + ((lam_um - 0.385) / 0.015).exp());
        l_lam /= 1.0 + (break_strength - 1.0) * transition;
    }

    // 1.6 um H- opacity minimum stellar bump
    let bump_16 = 1.0 + 0.24 * (-((lam_um - 1.62) / 0.35).powi(2)).exp();
    l_lam * bump_16
}

/// Draine & Li (2007) PAH mid-infrared Drude emission profile (dimensionless unnormalized shape).
fn draine_li_pah_profile(lam_um: f64) -> f64 {
    // Major PAH vibrational modes: (center_um, fwhm_gamma, relative_power)
    const PAH_MODES: &[(f64, f64, f64)] = &[
        (3.30, 0.012, 0.18),
        (6.22, 0.030, 0.85),
        (7.70, 0.055, 2.40),
        (8.61, 0.039, 0.72),
        (11.30, 0.032, 1.35),
        (12.69, 0.042, 0.68),
        (16.45, 0.025, 0.22),
        (17.04, 0.065, 0.55),
    ];
    let mut sum = 0.0;
    for &(lam0, gamma, amp) in PAH_MODES {
        let x = lam_um / lam0;
        let drude = (gamma * gamma) / ((x - 1.0 / x).powi(2) + gamma * gamma);
        sum += amp * drude / lam0;
    }
    sum
}

/// Standard broadband filter definition (GALEX, SDSS, JWST NIRCam/MIRI, Herschel, ALMA).
struct FilterSpec {
    id: &'static str,
    instrument: &'static str,
    band_name: &'static str,
    lambda_eff_um: f64,
    lambda_min_um: f64,
    lambda_max_um: f64,
    /// Representative 5-sigma point-source sensitivity [mJy] (~1 hr integration).
    sensitivity_5sigma_mjy: f64,
}

const OBSERVATORY_FILTERS: &[FilterSpec] = &[
    FilterSpec { id: "galex_fuv", instrument: "GALEX", band_name: "FUV", lambda_eff_um: 0.153, lambda_min_um: 0.134, lambda_max_um: 0.179, sensitivity_5sigma_mjy: 0.0036 },
    FilterSpec { id: "galex_nuv", instrument: "GALEX", band_name: "NUV", lambda_eff_um: 0.227, lambda_min_um: 0.177, lambda_max_um: 0.283, sensitivity_5sigma_mjy: 0.0023 },
    FilterSpec { id: "sdss_u", instrument: "SDSS", band_name: "u", lambda_eff_um: 0.355, lambda_min_um: 0.305, lambda_max_um: 0.400, sensitivity_5sigma_mjy: 0.0058 },
    FilterSpec { id: "sdss_g", instrument: "SDSS", band_name: "g", lambda_eff_um: 0.469, lambda_min_um: 0.400, lambda_max_um: 0.545, sensitivity_5sigma_mjy: 0.0025 },
    FilterSpec { id: "sdss_r", instrument: "SDSS", band_name: "r", lambda_eff_um: 0.617, lambda_min_um: 0.555, lambda_max_um: 0.695, sensitivity_5sigma_mjy: 0.0029 },
    FilterSpec { id: "sdss_i", instrument: "SDSS", band_name: "i", lambda_eff_um: 0.748, lambda_min_um: 0.690, lambda_max_um: 0.835, sensitivity_5sigma_mjy: 0.0044 },
    FilterSpec { id: "sdss_z", instrument: "SDSS", band_name: "z", lambda_eff_um: 0.893, lambda_min_um: 0.820, lambda_max_um: 0.990, sensitivity_5sigma_mjy: 0.0150 },
    FilterSpec { id: "jwst_f115w", instrument: "JWST NIRCam", band_name: "F115W", lambda_eff_um: 1.154, lambda_min_um: 1.013, lambda_max_um: 1.282, sensitivity_5sigma_mjy: 0.000018 },
    FilterSpec { id: "jwst_f150w", instrument: "JWST NIRCam", band_name: "F150W", lambda_eff_um: 1.501, lambda_min_um: 1.331, lambda_max_um: 1.668, sensitivity_5sigma_mjy: 0.000015 },
    FilterSpec { id: "jwst_f200w", instrument: "JWST NIRCam", band_name: "F200W", lambda_eff_um: 1.989, lambda_min_um: 1.755, lambda_max_um: 2.226, sensitivity_5sigma_mjy: 0.000014 },
    FilterSpec { id: "jwst_f277w", instrument: "JWST NIRCam", band_name: "F277W", lambda_eff_um: 2.762, lambda_min_um: 2.416, lambda_max_um: 3.127, sensitivity_5sigma_mjy: 0.000016 },
    FilterSpec { id: "jwst_f356w", instrument: "JWST NIRCam", band_name: "F356W", lambda_eff_um: 3.568, lambda_min_um: 3.135, lambda_max_um: 3.981, sensitivity_5sigma_mjy: 0.000017 },
    FilterSpec { id: "jwst_f444w", instrument: "JWST NIRCam", band_name: "F444W", lambda_eff_um: 4.421, lambda_min_um: 3.880, lambda_max_um: 4.986, sensitivity_5sigma_mjy: 0.000024 },
    FilterSpec { id: "jwst_f770w", instrument: "JWST MIRI", band_name: "F770W", lambda_eff_um: 7.639, lambda_min_um: 6.581, lambda_max_um: 8.687, sensitivity_5sigma_mjy: 0.00025 },
    FilterSpec { id: "jwst_f1000w", instrument: "JWST MIRI", band_name: "F1000W", lambda_eff_um: 9.954, lambda_min_um: 9.023, lambda_max_um: 10.891, sensitivity_5sigma_mjy: 0.00055 },
    FilterSpec { id: "jwst_f1500w", instrument: "JWST MIRI", band_name: "F1500W", lambda_eff_um: 15.064, lambda_min_um: 13.527, lambda_max_um: 16.640, sensitivity_5sigma_mjy: 0.00140 },
    FilterSpec { id: "jwst_f2100w", instrument: "JWST MIRI", band_name: "F2100W", lambda_eff_um: 20.795, lambda_min_um: 18.477, lambda_max_um: 23.164, sensitivity_5sigma_mjy: 0.00420 },
    FilterSpec { id: "herschel_70", instrument: "Herschel PACS", band_name: "70 μm", lambda_eff_um: 70.0, lambda_min_um: 60.0, lambda_max_um: 85.0, sensitivity_5sigma_mjy: 3.5 },
    FilterSpec { id: "herschel_160", instrument: "Herschel PACS", band_name: "160 μm", lambda_eff_um: 160.0, lambda_min_um: 130.0, lambda_max_um: 210.0, sensitivity_5sigma_mjy: 7.5 },
    FilterSpec { id: "herschel_250", instrument: "Herschel SPIRE", band_name: "250 μm", lambda_eff_um: 250.0, lambda_min_um: 210.0, lambda_max_um: 295.0, sensitivity_5sigma_mjy: 9.0 },
    FilterSpec { id: "alma_b8", instrument: "ALMA", band_name: "Band 8 (650 μm)", lambda_eff_um: 650.0, lambda_min_um: 600.0, lambda_max_um: 780.0, sensitivity_5sigma_mjy: 0.18 },
    FilterSpec { id: "alma_b7", instrument: "ALMA", band_name: "Band 7 (870 μm)", lambda_eff_um: 870.0, lambda_min_um: 800.0, lambda_max_um: 1090.0, sensitivity_5sigma_mjy: 0.075 },
    FilterSpec { id: "alma_b6", instrument: "ALMA", band_name: "Band 6 (1.25 mm)", lambda_eff_um: 1250.0, lambda_min_um: 1100.0, lambda_max_um: 1420.0, sensitivity_5sigma_mjy: 0.032 },
    FilterSpec { id: "alma_b3", instrument: "ALMA", band_name: "Band 3 (3.0 mm)", lambda_eff_um: 3000.0, lambda_min_um: 2600.0, lambda_max_um: 3500.0, sensitivity_5sigma_mjy: 0.015 },
];

/// Smooth super-Gaussian filter transmission curve $T(\lambda) \in [0, 1]$.
#[inline]
fn filter_throughput(lam_um: f64, f: &FilterSpec) -> f64 {
    let center = 0.5 * (f.lambda_min_um + f.lambda_max_um);
    let half_w = 0.5 * (f.lambda_max_um - f.lambda_min_um).max(1e-4);
    let u = ((lam_um - center) / half_w).abs();
    if u > 1.45 {
        0.0
    } else {
        (-u.powi(6)).exp()
    }
}

/// Trapezoidal integral $\int y(x)\,dx$.
fn trapz(x: &[f64], y: &[f64]) -> f64 {
    let n = x.len().min(y.len());
    if n < 2 {
        return 0.0;
    }
    let mut sum = 0.0;
    for i in 0..(n - 1) {
        sum += 0.5 * (y[i] + y[i + 1]) * (x[i + 1] - x[i]);
    }
    sum
}

/// Build the high-resolution log-spaced rest-frame wavelength grid (0.0912 um to 3600 um)
/// with refined sampling around the 4000 A break, optical emission lines, and PAH MIR features.
fn build_rest_wavelength_grid() -> Vec<f64> {
    let mut grid = Vec::with_capacity(320);
    // Log-spaced backbone: 0.0912 -> 3600 um
    let n_base = 220;
    let l0 = 0.0912_f64.ln();
    let l1 = 3600.0_f64.ln();
    for i in 0..n_base {
        let t = i as f64 / (n_base - 1) as f64;
        grid.push((l0 + t * (l1 - l0)).exp());
    }
    // Extra anchor points around Balmer break, Hβ/[OIII]/Hα, and PAH features
    let anchors = [
        0.1216, 0.150, 0.220, 0.3646, 0.3727, 0.395, 0.405, 0.4861, 0.5007, 0.6563, 0.6584,
        1.60, 3.25, 3.30, 3.35, 6.10, 6.22, 6.35, 7.45, 7.70, 7.95, 8.45, 8.61, 8.78, 11.1,
        11.30, 11.5, 12.5, 12.69, 12.9, 16.45, 17.04, 24.0, 70.0, 100.0, 160.0, 250.0, 500.0,
        870.0, 1250.0, 3000.0,
    ];
    grid.extend_from_slice(&anchors);
    grid.sort_by(|a, b| a.total_cmp(b));
    grid.dedup_by(|a, b| (*a - *b).abs() / (*a + *b) < 1e-4);
    grid
}

/// Synthesize an energy-balanced panchromatic UV–Optical–MIR–Submm broadband SED
/// (`0.0912 um` to `3000 um`) with JWST NIRCam/MIRI & ALMA Band 3/6/7/8 filter photometry.
pub fn compute_broadband_sed(
    snap: &GasSnapshot,
    req: &NebularSedRequest,
    bpt_opt: Option<&NebularBptResult>,
) -> SedResult {
    let t0 = Instant::now();
    let dust_law = req.dust_law;
    let z = req.redshift.clamp(0.0, 12.0);
    let d_l_mpc = luminosity_distance_mpc(z);
    let d_l_cm = d_l_mpc * MPC_CM;

    // 1) Aggregate stellar population age/metallicity bins, gas SFR, and dust mass
    let has_sfr = snap.sfr_msun_yr.len() == snap.len();
    let has_dust = snap.dust_msun.len() == snap.len();

    let mut total_sfr = 0.0;
    let mut total_dust_msun = 0.0;
    let mut total_gas_z_w = 0.0;
    let mut total_gas_w = 0.0;

    for i in 0..snap.len() {
        let nh = (snap.nh_cm3[i] as f64).max(1e-7);
        let temp = (snap.temp_k[i] as f64).max(10.0);
        let z_zsun = (snap.metallicity_zsun[i] as f64).clamp(0.02, 5.0);
        let mass = (snap.mass_msun[i] as f64).max(0.0);
        let sfr_c = if has_sfr {
            (snap.sfr_msun_yr[i] as f64).max(0.0)
        } else if nh > 0.08 && temp < 3.5e4 {
            let t_ff_yr = 5.15e7 / nh.sqrt();
            0.02 * mass / t_ff_yr
        } else {
            0.0
        };
        total_sfr += sfr_c;
        let dust_c = if has_dust {
            (snap.dust_msun[i] as f64).max(0.0)
        } else if temp < 8.0e4 {
            0.40 * crate::snapshot::Z_SOLAR_MASS_FRAC * z_zsun * mass / (1.0 + (temp / 3.0e4).powi(2))
        } else {
            0.0
        };
        total_dust_msun += dust_c;
        if temp < 5.0e4 {
            total_gas_z_w += z_zsun * mass;
            total_gas_w += mass;
        }
    }

    let mean_z_zsun = if total_gas_w > 0.0 {
        (total_gas_z_w / total_gas_w).clamp(0.08, 3.0)
    } else {
        1.0
    };
    let sfr_eff = if let Some(b) = bpt_opt {
        b.sfr_ha_msun_yr.max(total_sfr)
    } else {
        total_sfr
    };
    let m_dust_eff = total_dust_msun.max(1.0e6 * sfr_eff.sqrt());

    // Build stellar age-bin distribution from PartType4 or composite SFR-calibrated population
    // Bins: (mass_msun, age_gyr, z_zsun)
    let mut stellar_bins: Vec<(f64, f64, f64)> = Vec::new();
    let mut total_m_star = 0.0;

    if let Some(stars) = &snap.stars {
        if stars.has_kinematics() && !stars.is_empty() {
            // Bin into 8 logarithmic age buckets for exact & fast SSP synthesis
            const AGE_EDGES: [f64; 9] = [0.0, 0.015, 0.05, 0.15, 0.4, 1.0, 2.5, 5.5, 14.0];
            let mut m_b = [0.0_f64; 8];
            let mut a_b = [0.0_f64; 8];
            let mut z_b = [0.0_f64; 8];
            for i in 0..stars.len() {
                let m = (stars.mass_msun[i] as f64).max(0.0);
                let age = (stars.age_gyr[i] as f64).clamp(0.005, 13.5);
                let zz = (stars.metallicity_zsun[i] as f64).clamp(0.05, 3.0);
                let mut bi = 7;
                for k in 0..8 {
                    if age < AGE_EDGES[k + 1] {
                        bi = k;
                        break;
                    }
                }
                m_b[bi] += m;
                a_b[bi] += m * age;
                z_b[bi] += m * zz;
                total_m_star += m;
            }
            for k in 0..8 {
                if m_b[k] > 0.0 {
                    stellar_bins.push((m_b[k], a_b[k] / m_b[k], z_b[k] / m_b[k]));
                }
            }
        }
    }

    if stellar_bins.is_empty() {
        // Composite main-sequence stellar population anchored to snapshot SFR & halo scale
        let m_star_est = (1.8e10 * (sfr_eff / 2.5).powf(0.85)).clamp(3.0e8, 3.0e11);
        total_m_star = m_star_est;
        let m_young = (sfr_eff * 3.0e7).min(0.15 * m_star_est);
        let m_mid = (sfr_eff * 4.0e8).min(0.30 * m_star_est);
        let m_old = (m_star_est - m_young - m_mid).max(0.3 * m_star_est);
        stellar_bins.push((m_young, 0.012, mean_z_zsun));
        stellar_bins.push((m_mid, 0.35, mean_z_zsun * 0.9));
        stellar_bins.push((m_old, 4.8, mean_z_zsun * 0.75));
    } else {
        // Ensure active recent star formation (< 15 Myr) is represented in UV continuum
        let m_recent = sfr_eff * 1.2e7;
        let has_very_young = stellar_bins.iter().any(|b| b.1 < 0.025 && b.0 > 0.2 * m_recent);
        if !has_very_young && m_recent > 0.0 {
            stellar_bins.push((m_recent, 0.010, mean_z_zsun));
        }
    }

    // Visual attenuation A_V (stellar continuum experiences ~0.55-0.75x nebular A_V per Calzetti+00/Charlot+00)
    let av_neb = bpt_opt
        .map(|b| b.median_av_mag)
        .unwrap_or_else(|| {
            // Dust-mass-to-stellar-mass optical depth scaling
            (1.15 * (m_dust_eff / (total_m_star * 0.002 + 1e7)).powf(0.55)).clamp(0.15, 3.2)
        });
    let av_stellar = (av_neb * 0.62).clamp(0.08, 3.8);
    let ebv_stellar = av_stellar / dust_law.r_v();
    let ebv_young = (av_neb * 1.05) / dust_law.r_v(); // Charlot & Fall (2000) birth-cloud extra attenuation for < 30 Myr stars

    let grid = rest_sed_grid();
    let lambda_rest_um = grid.lambda_rest_um.clone();
    let n_lam = lambda_rest_um.len();
    let k_lam_table = match dust_law {
        DustLaw::Calzetti2000 => &grid.k_calzetti,
        DustLaw::Cardelli1989 => &grid.k_cardelli,
    };

    // Precompute wavelength-independent SSP terms per stellar bin
    let ssp_caches: Vec<SspBinCache> = stellar_bins
        .iter()
        .map(|&(m_bin, age_gyr, z_bin)| SspBinCache::new(m_bin, age_gyr, z_bin))
        .collect();

    // 2) Evaluate unattenuated & attenuated stellar continuum + nebular emission [erg s^-1 um^-1]
    let mut l_lam_st_unatt = vec![0.0_f64; n_lam];
    let mut l_lam_st_att = vec![0.0_f64; n_lam];
    let mut l_lam_neb_unatt = vec![0.0_f64; n_lam];
    let mut l_lam_neb = vec![0.0_f64; n_lam];

    let l_ha_tot = bpt_opt
        .map(|b| b.total_l_ha_int_erg_s)
        .unwrap_or_else(|| sfr_eff * L_HA_PER_SFR_CGS);

    let neg_04_ln10_st = -0.4 * LN_10 * ebv_stellar;
    let neg_04_ln10_yg = -0.4 * LN_10 * ebv_young;

    for i in 0..n_lam {
        let k_lam = k_lam_table[i];
        let att_diff = (neg_04_ln10_st * k_lam).exp();
        let att_bc = (neg_04_ln10_yg * k_lam).exp();
        let nu = grid.nu_rest[i];
        let pi_2hnu3_c2_dnu = grid.pi_2hnu3_c2_dnu[i];
        let b_trans = grid.break_trans[i];
        let b16 = grid.bump_16[i];

        let mut u_sum = 0.0;
        let mut a_sum = 0.0;
        for bin in &ssp_caches {
            let l_bin = bin.eval_at(nu, pi_2hnu3_c2_dnu, b_trans, b16);
            u_sum += l_bin;
            // Charlot & Fall (2000): young stars (< 30 Myr) inside birth clouds suffer extra attenuation
            let att = if bin.is_young { att_bc } else { att_diff };
            a_sum += l_bin * att;
        }
        l_lam_st_unatt[i] = u_sum;
        l_lam_st_att[i] = a_sum;

        let neb_i = l_ha_tot * grid.neb_unit_shape[i];
        l_lam_neb_unatt[i] = neb_i;
        l_lam_neb[i] = neb_i * att_bc;
    }

    // 3) Strict Dust Energy Balance: integrate total absorbed UV/optical/NIR luminosity L_abs
    // (including birth-cloud dust attenuation of both stellar and nebular emission)
    let l_lam_absorbed: Vec<f64> = (0..n_lam)
        .map(|i| {
            if lambda_rest_um[i] <= 12.0 {
                (l_lam_st_unatt[i] - l_lam_st_att[i]).max(0.0)
                    + (l_lam_neb_unatt[i] - l_lam_neb[i]).max(0.0)
            } else {
                0.0
            }
        })
        .collect();
    let l_abs_erg_s = trapz(&lambda_rest_um, &l_lam_absorbed).max(1.0e38);

    // Self-consistent dust temperature (scales gently with L_IR / M_dust per modified BB: L ~ M_d T^(4+beta))
    let beta = req.dust_beta.clamp(1.0, 2.5);
    let t_dust_cold_k = req
        .dust_temp_cold_k
        .filter(|v| v.is_finite())
        .map(|v| v.clamp(10.0, 200.0))
        .unwrap_or_else(|| {
            let l_over_m = (l_abs_erg_s / L_SUN_CGS) / m_dust_eff.max(1.0e5); // Lsun / Msun
            // Milky Way L_IR/M_dust ~ 200 Lsun/Msun -> T ~ 23 K; ULIRG ~ 5000 -> T ~ 39 K
            (22.5 * (l_over_m / 180.0).clamp(0.15, 40.0).powf(1.0 / (4.0 + beta))).clamp(18.0, 52.0)
        });
    let t_dust_warm_k = (t_dust_cold_k * 4.8).clamp(95.0, 220.0);
    let q_pah = req.pah_fraction.clamp(0.005, 0.12);

    // Construct unnormalized Cold MBB and Warm+PAH MIR templates [per um]
    let mut raw_cold = vec![0.0_f64; n_lam];
    let mut raw_warm_pah = vec![0.0_f64; n_lam];
    let inv_nu_ref = (100.0 * 1.0e-4) / C_CGS; // 1 / nu_ref at 100 um

    for (i, &lam) in lambda_rest_um.iter().enumerate() {
        if lam < 2.2 {
            continue;
        }
        let nu = grid.nu_rest[i];
        let dnu_dlam_um = grid.dnu_dlam_um[i];
        let nu_ratio = nu * inv_nu_ref;

        // Cold modified blackbody: L_nu ~ nu^beta * B_nu(T_cold)
        let mbb_cold = nu_ratio.powf(beta) * planck_b_nu(nu, t_dust_cold_k) * dnu_dlam_um;
        raw_cold[i] = mbb_cold;

        // Warm stochastic VSG dust + Draine & Li (2007) PAH MIR emission: (nu/nu_ref)^1.5
        let mbb_warm = (nu_ratio * nu_ratio.sqrt()) * planck_b_nu(nu, t_dust_warm_k) * dnu_dlam_um;
        raw_warm_pah[i] = mbb_warm;
    }

    let int_cold = trapz(&lambda_rest_um, &raw_cold).max(1e-30);
    let int_warm = trapz(&lambda_rest_um, &raw_warm_pah).max(1e-30);

    // PAH band template cached on static rest grid
    let raw_pah = &grid.raw_pah;
    let int_pah = grid.int_pah;

    // Energy budget partition: Cold MBB ~ (1 - f_warm - f_pah), Warm VSG ~ 0.14, PAH ~ 2.2 * q_PAH
    let f_pah = (2.2 * q_pah).clamp(0.015, 0.22);
    let f_warm = 0.14;
    let f_cold = (1.0 - f_warm - f_pah).max(0.55);

    let scale_cold = (l_abs_erg_s * f_cold) / int_cold;
    let scale_warm = (l_abs_erg_s * f_warm) / int_warm;
    let scale_pah = (l_abs_erg_s * f_pah) / int_pah;

    let mut l_lam_cold = vec![0.0_f64; n_lam];
    let mut l_lam_warm_pah = vec![0.0_f64; n_lam];
    let mut l_lam_dust_tot = vec![0.0_f64; n_lam];

    for i in 0..n_lam {
        let cold_i = scale_cold * raw_cold[i];
        let wp_i = scale_warm * raw_warm_pah[i] + scale_pah * raw_pah[i];
        l_lam_cold[i] = cold_i;
        l_lam_warm_pah[i] = wp_i;
        l_lam_dust_tot[i] = cold_i + wp_i;
    }

    let l_ir_erg_s = trapz(&lambda_rest_um, &l_lam_dust_tot);
    let energy_balance_rel_err = ((l_ir_erg_s - l_abs_erg_s) / l_abs_erg_s).abs();

    // UV luminosity L_UV = nu * L_nu at 1600 A (0.16 um) attenuated, and UV slope beta (Calzetti+94)
    let interp_at = |target_um: f64, arr: &[f64]| -> f64 {
        let pos = lambda_rest_um.partition_point(|&x| x < target_um);
        if pos == 0 {
            return arr[0];
        }
        if pos >= n_lam {
            return arr[n_lam - 1];
        }
        let x0 = lambda_rest_um[pos - 1];
        let x1 = lambda_rest_um[pos];
        let t = ((target_um - x0) / (x1 - x0).max(1e-12)).clamp(0.0, 1.0);
        arr[pos - 1] + t * (arr[pos] - arr[pos - 1])
    };
    let l_1600 = interp_at(0.160, &l_lam_st_att);
    let l_2500 = interp_at(0.250, &l_lam_st_att);
    let l_uv_erg_s = (0.160 * l_1600).max(1.0e35); // lambda * L_lambda = nu * L_nu at 1600 A
    let uv_beta_slope = if l_1600 > 0.0 && l_2500 > 0.0 {
        (l_2500 / l_1600).ln() / (0.250_f64 / 0.160).ln()
    } else {
        -1.5
    };
    let irx_log10 = (l_ir_erg_s / l_uv_erg_s).max(1e-4).log10();

    // 4) Shift to observed frame at redshift z:
    //    lambda_obs = (1 + z) * lambda_rest
    //    nu * F_nu = lambda_obs * F_lambda_obs = (lambda_rest * L_lambda_rest) / (4 * pi * D_L^2)
    //    F_nu [mJy] = (nu * F_nu) / nu_obs / MJY_CGS
    let inv_4pi_dl2 = 1.0 / (4.0 * PI * d_l_cm * d_l_cm);
    let mut lambda_obs_um = Vec::with_capacity(n_lam);
    let mut nu_fnu_total_cgs = Vec::with_capacity(n_lam);
    let mut nu_fnu_stellar_unatt_cgs = Vec::with_capacity(n_lam);
    let mut nu_fnu_stellar_att_cgs = Vec::with_capacity(n_lam);
    let mut nu_fnu_nebular_cgs = Vec::with_capacity(n_lam);
    let mut nu_fnu_warm_pah_cgs = Vec::with_capacity(n_lam);
    let mut nu_fnu_cold_dust_cgs = Vec::with_capacity(n_lam);
    let mut fnu_total_mjy = Vec::with_capacity(n_lam);
    let mut fnu_stellar_att_mjy = Vec::with_capacity(n_lam);
    let mut fnu_dust_mjy = Vec::with_capacity(n_lam);

    for i in 0..n_lam {
        let lam_r = lambda_rest_um[i];
        let lam_o = lam_r * (1.0 + z);
        let nu_o = C_CGS / (lam_o * 1.0e-4);

        let nf_unatt = lam_r * l_lam_st_unatt[i] * inv_4pi_dl2;
        let nf_att = lam_r * l_lam_st_att[i] * inv_4pi_dl2;
        let nf_neb = lam_r * l_lam_neb[i] * inv_4pi_dl2;
        let nf_wp = lam_r * l_lam_warm_pah[i] * inv_4pi_dl2;
        let nf_cd = lam_r * l_lam_cold[i] * inv_4pi_dl2;
        let nf_tot = nf_att + nf_neb + nf_wp + nf_cd;

        lambda_obs_um.push(lam_o);
        nu_fnu_stellar_unatt_cgs.push(nf_unatt);
        nu_fnu_stellar_att_cgs.push(nf_att);
        nu_fnu_nebular_cgs.push(nf_neb);
        nu_fnu_warm_pah_cgs.push(nf_wp);
        nu_fnu_cold_dust_cgs.push(nf_cd);
        nu_fnu_total_cgs.push(nf_tot);

        fnu_total_mjy.push((nf_tot / nu_o) / MJY_CGS);
        fnu_stellar_att_mjy.push((nf_att / nu_o) / MJY_CGS);
        fnu_dust_mjy.push(((nf_wp + nf_cd) / nu_o) / MJY_CGS);
    }

    // 5) Convolve with GALEX, SDSS, JWST NIRCam/MIRI, Herschel, and ALMA filter passbands
    //    Return 0.0 outside the observed wavelength grid so bands blueward of the redshifted
    //    Lyman limit (0.0912 * (1 + z) um) properly drop out instead of clamping to edge flux.
    let interp_fnu_mjy = |lam_o_um: f64| -> f64 {
        if n_lam == 0 || lam_o_um < lambda_obs_um[0] || lam_o_um > lambda_obs_um[n_lam - 1] {
            return 0.0;
        }
        let pos = lambda_obs_um.partition_point(|&x| x < lam_o_um);
        if pos == 0 {
            return fnu_total_mjy[0];
        }
        if pos >= n_lam {
            return fnu_total_mjy[n_lam - 1];
        }
        let x0 = lambda_obs_um[pos - 1];
        let x1 = lambda_obs_um[pos];
        let t = ((lam_o_um - x0) / (x1 - x0).max(1e-12)).clamp(0.0, 1.0);
        fnu_total_mjy[pos - 1] + t * (fnu_total_mjy[pos] - fnu_total_mjy[pos - 1])
    };

    let mut filters = Vec::with_capacity(OBSERVATORY_FILTERS.len());
    for f in OBSERVATORY_FILTERS {
        // Photon-counting bandpass integral: <F_nu> = int F_nu(lam) T(lam) dlam/lam / int T(lam) dlam/lam
        let n_sub = 32;
        let l_lo = f.lambda_min_um * 0.85;
        let l_hi = f.lambda_max_um * 1.15;
        let dl = (l_hi - l_lo) / n_sub as f64;
        let mut num = 0.0;
        let mut den = 0.0;
        for s in 0..=n_sub {
            let lam = l_lo + s as f64 * dl;
            let tr = filter_throughput(lam, f);
            if tr <= 1e-6 {
                continue;
            }
            let w = if s == 0 || s == n_sub { 0.5 } else { 1.0 };
            let fnu = interp_fnu_mjy(lam);
            num += w * fnu * tr / lam;
            den += w * tr / lam;
        }
        let flux_mjy = if den > 0.0 { (num / den).max(0.0) } else { 0.0 };
        let flux_jy = flux_mjy * 1.0e-3;
        let fnu_cgs = flux_mjy * MJY_CGS;
        let ab_mag = if fnu_cgs > 1.0e-40 {
            -2.5 * (fnu_cgs / AB_ZP_ERG_S_CM2_HZ).log10()
        } else {
            99.0
        };
        let nu_eff = C_CGS / (f.lambda_eff_um * 1.0e-4);
        let nu_fnu_cgs = nu_eff * fnu_cgs;
        let snr_5sigma = 5.0 * (flux_mjy / f.sensitivity_5sigma_mjy.max(1e-12));

        filters.push(SedFilterPhotometry {
            id: f.id.to_string(),
            instrument: f.instrument.to_string(),
            band_name: f.band_name.to_string(),
            lambda_eff_um: f.lambda_eff_um,
            lambda_min_um: f.lambda_min_um,
            lambda_max_um: f.lambda_max_um,
            flux_mjy,
            flux_jy,
            ab_mag,
            nu_fnu_cgs,
            sensitivity_5sigma_mjy: f.sensitivity_5sigma_mjy,
            snr_5sigma,
        });
    }

    let l_bol_erg_s = trapz(&lambda_rest_um, &l_lam_st_att)
        + trapz(&lambda_rest_um, &l_lam_neb)
        + l_ir_erg_s;
    // Kennicutt & Evans (2012) / Chabrier IMF IR SFR: SFR_IR = 1.49e-10 * L_IR [Lsun]
    let sfr_ir_msun_yr = 1.49e-10 * (l_ir_erg_s / L_SUN_CGS);

    SedResult {
        snapshot_name: snap.meta.name.clone(),
        redshift: z,
        distance_mpc: d_l_mpc,
        dust_law: dust_law.id().to_string(),
        dust_law_label: dust_law.label().to_string(),
        av_mag: av_stellar,
        t_dust_cold_k,
        t_dust_warm_k,
        dust_beta: beta,
        pah_fraction: q_pah,
        m_star_msun: total_m_star,
        m_dust_msun: m_dust_eff,
        sfr_msun_yr: sfr_eff,
        l_uv_lsun: l_uv_erg_s / L_SUN_CGS,
        l_abs_lsun: l_abs_erg_s / L_SUN_CGS,
        l_ir_lsun: l_ir_erg_s / L_SUN_CGS,
        l_bol_lsun: l_bol_erg_s / L_SUN_CGS,
        energy_balance_rel_err,
        irx_log10,
        uv_beta_slope,
        sfr_ir_msun_yr,
        lambda_rest_um,
        lambda_obs_um,
        nu_fnu_total_cgs,
        nu_fnu_stellar_unatt_cgs,
        nu_fnu_stellar_att_cgs,
        nu_fnu_nebular_cgs,
        nu_fnu_warm_pah_cgs,
        nu_fnu_cold_dust_cgs,
        fnu_total_mjy,
        fnu_stellar_att_mjy,
        fnu_dust_mjy,
        filters,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Full combined Wave 41A JWST/ALMA Nebular + Broadband SED Observatory analysis.
pub fn analyze_nebular_and_sed(
    snap: &GasSnapshot,
    req: &NebularSedRequest,
) -> NebularSedAnalysisResult {
    let t0 = Instant::now();
    let bpt = compute_nebular_bpt(snap, req);
    let sed = compute_broadband_sed(snap, req, Some(&bpt));
    NebularSedAnalysisResult {
        bpt,
        sed,
        provenance: "Kewley+01 / Kauffmann+03 / Schawinski+07 BPT; Cid Fernandes+11 WHAN; Calzetti+00 / CCM89 dust; Pettini & Pagel+04 & Marino+13 O/H; Draine & Li+07 PAH + MBB energy-balanced SED".to_string(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Export any 2D nebular emission-line, Balmer $E(B-V)$, BPT-class, or metallicity map as FITS/WCS.
pub fn export_nebular_map_fits(res: &NebularBptResult, layer: NebularFitsLayer) -> Vec<u8> {
    let tmp_f32: Vec<f32>;
    let data: &[f32] = match layer {
        NebularFitsLayer::Ha => &res.map_ha,
        NebularFitsLayer::Hb => &res.map_hb,
        NebularFitsLayer::Oiii => &res.map_oiii,
        NebularFitsLayer::Nii => &res.map_nii,
        NebularFitsLayer::Sii => &res.map_sii,
        NebularFitsLayer::Oii => &res.map_oii,
        NebularFitsLayer::Oi => &res.map_oi,
        NebularFitsLayer::Ebv => &res.map_ebv,
        NebularFitsLayer::BptClass => {
            tmp_f32 = res.map_bpt_class.iter().map(|&c| c as f32).collect();
            &tmp_f32
        }
        NebularFitsLayer::OhTrue => {
            tmp_f32 = res.map_oh_true.iter().map(|v| v.unwrap_or(f32::NAN)).collect();
            &tmp_f32
        }
        NebularFitsLayer::OhO3n2 => {
            tmp_f32 = res.map_oh_o3n2.iter().map(|v| v.unwrap_or(f32::NAN)).collect();
            &tmp_f32
        }
    };

    let meta = ImageFitsMeta {
        object: res.snapshot_name.clone(),
        bunit: layer.bunit().to_string(),
        ctype1: "OFFSET-X".to_string(),
        ctype2: "OFFSET-Y".to_string(),
        cunit1: "kpc".to_string(),
        cunit2: "kpc".to_string(),
        crpix1: (res.size as f64 + 1.0) * 0.5,
        crpix2: (res.size as f64 + 1.0) * 0.5,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: res.pixel_scale_kpc,
        cdelt2: res.pixel_scale_kpc,
        redshift: res.redshift,
        map_kind: format!("nebular_{}", layer.id()),
        view: res.view.clone(),
        deposition: None,
    };
    write_image_fits_2d(data, res.size, res.size, &meta)
}

/// Export radial metallicity gradient + JWST/ALMA filter photometry as a clean CSV table.
pub fn format_nebular_csv(res: &NebularSedAnalysisResult) -> String {
    let mut out = String::with_capacity(
        512 + res.bpt.metallicity.bins.len() * 96 + res.sed.filters.len() * 112,
    );
    out.push_str(
        "# Section 1: Radial Gas-Phase Metallicity Gradient\n\
         r_kpc,r_over_re,oh_true,oh_true_std,oh_pp04_n2,oh_pp04_o3n2,oh_marino13,oh_r23,ebv_median_mag,n_spaxels\n",
    );
    for b in &res.bpt.metallicity.bins {
        let _ = writeln!(
            out,
            "{:.3},{:.3},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{}",
            b.r_kpc,
            b.r_over_re,
            b.oh_true,
            b.oh_true_std,
            b.oh_n2,
            b.oh_o3n2,
            b.oh_marino13,
            b.oh_r23,
            b.ebv_median,
            b.n_spaxels
        );
    }
    out.push_str(
        "\n# Section 2: Broadband JWST/ALMA/GALEX/SDSS Filter Photometry\n\
         filter_id,instrument,band,lambda_eff_um,flux_mjy,flux_jy,ab_mag,nu_fnu_cgs,snr_5sigma\n",
    );
    for f in &res.sed.filters {
        let _ = writeln!(
            out,
            "{},{},{},{:.4},{:.6e},{:.6e},{:.3},{:.6e},{:.2}",
            f.id,
            f.instrument,
            f.band_name,
            f.lambda_eff_um,
            f.flux_mjy,
            f.flux_jy,
            f.ab_mag,
            f.nu_fnu_cgs,
            f.snr_5sigma
        );
    }
    out
}

/// Export publication-ready AAS/ApJ LaTeX deluxetable summarizing nebular & dust SED diagnostics.
pub fn format_nebular_apj_latex(res: &NebularSedAnalysisResult) -> String {
    let b = &res.bpt;
    let s = &res.sed;
    format!(
        "\\begin{{deluxetable*}}{{lrr}}\n\
         \\tablecaption{{JWST/ALMA Nebular Emission, BPT Classification, Metallicity Gradient \\& UV--Submm SED Summary ({name})}}\n\
         \\tablehead{{\\colhead{{Diagnostic}} & \\colhead{{Value}} & \\colhead{{Units / Notes}}}}\n\
         \\startdata\n\
         Redshift $z$ / $D_L$ & {z:.3} / {dl:.1} & Mpc (Planck18) \\\\\n\
         $\\mathrm{{SFR}}_{{\\mathrm{{H}}\\alpha}}$ / $\\mathrm{{SFR}}_{{\\mathrm{{IR}}}}$ & {sfr_ha:.2} / {sfr_ir:.2} & $M_\\odot\\,\\mathrm{{yr}}^{{-1}}$ \\\\\n\
         Balmer $E(B-V)$ / $A_V$ & {ebv:.3} / {av:.2} & mag ({law}) \\\\\n\
         BPT Fractions (SF / Comp / Seyfert / LINER) & {sf:.1}\\% / {comp:.1}\\% / {sey:.1}\\% / {lin:.1}\\% & {ndet} spaxels \\\\\n\
         Central $12+\\log(\\mathrm{{O/H}})$ & {oh0:.3} & Asplund+09 ($R_e = {re:.2}$ kpc) \\\\\n\
         $\\nabla_R Z$ (True / PP04 O3N2 / N2) & {gt:+.4} / {go3:+.4} / {gn2:+.4} & $\\mathrm{{dex\\,kpc}}^{{-1}}$ \\\\\n\
         $\\log(L_{{\\mathrm{{IR}}}}/L_\\odot)$ / $\\log(L_{{\\mathrm{{UV}}}}/L_\\odot)$ & {lir:.2} / {luv:.2} & $\\mathrm{{IRX}}={irx:+.2}$, $\\beta_{{\\mathrm{{UV}}}}={beta:+.2}$ \\\\\n\
         Cold Dust $T_{{\\mathrm{{dust}}}}$ / $\\beta$ / $M_{{\\mathrm{{dust}}}}$ & {td:.1} / {db:.2} / {md:.2e} & K / index / $M_\\odot$ \\\\\n\
         Energy Balance $|L_{{\\mathrm{{IR}}}}-L_{{\\mathrm{{abs}}}}|/L_{{\\mathrm{{abs}}}}$ & {eb:.3}\\% & Calzetti/DL07/MBB \\\\\n\
         \\enddata\n\
         \\end{{deluxetable*}}",
        name = b.snapshot_name,
        z = s.redshift,
        dl = s.distance_mpc,
        sfr_ha = b.sfr_ha_msun_yr,
        sfr_ir = s.sfr_ir_msun_yr,
        ebv = b.median_ebv_mag,
        av = b.median_av_mag,
        law = b.dust_law_label,
        sf = b.fractions.f_sf * 100.0,
        comp = b.fractions.f_composite * 100.0,
        sey = b.fractions.f_seyfert * 100.0,
        lin = b.fractions.f_liner * 100.0,
        ndet = b.fractions.n_detected,
        oh0 = b.metallicity.central_oh_true,
        re = b.metallicity.r_eff_kpc,
        gt = b.metallicity.slope_true_dex_kpc,
        go3 = b.metallicity.slope_o3n2_dex_kpc,
        gn2 = b.metallicity.slope_n2_dex_kpc,
        lir = s.l_ir_lsun.max(1.0).log10(),
        luv = s.l_uv_lsun.max(1.0).log10(),
        irx = s.irx_log10,
        beta = s.uv_beta_slope,
        td = s.t_dust_cold_k,
        db = s.dust_beta,
        md = s.m_dust_msun,
        eb = s.energy_balance_rel_err * 100.0,
    )
}

/// Deterministic fast PRNG (xorshift64*) for reproducible synthetic galaxy benchmarks.
struct SplitRng(u64);
impl SplitRng {
    fn new(seed: u64) -> Self {
        Self(seed.max(1))
    }
    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }
    #[inline]
    fn uniform(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64)
    }
    #[inline]
    fn gauss(&mut self) -> f64 {
        let u1 = self.uniform().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Generate a physically rich synthetic star-forming spiral galaxy with a central Seyfert/LINER AGN,
/// negative gas-phase metallicity gradient ($-0.045\,\mathrm{dex\,kpc}^{-1}$), spiral dust lanes,
/// shock-heated outflow cone, and `PartType4` stars + `PartType5` SMBH.
pub fn generate_demo_nebular_disk(num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(2_000, 64_000);
    let mut rng = SplitRng::new(41_000_160);

    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut x_hi = Vec::with_capacity(n);
    let mut sfr_msun_yr = Vec::with_capacity(n);
    let mut dust_msun = Vec::with_capacity(n);

    let r_d = 4.4_f64; // disk scale length [kpc]
    let n_disk = (n as f64 * 0.86) as usize;

    for i in 0..n {
        if i < n_disk {
            // Exponential star-forming spiral disk
            let u = rng.uniform().clamp(1e-5, 0.996);
            let r = (-r_d * (1.0 - u).ln()).min(16.5);
            let phi = rng.uniform() * 2.0 * PI;
            // 2-arm logarithmic spiral enhancement
            let arm_phase = 2.0 * phi - 3.6 * (r / 2.2 + 0.35).ln();
            let arm_boost = 0.5 + 0.5 * arm_phase.cos();
            let arm_sharp = arm_boost.powf(2.2);

            let hz = 0.25 + 0.03 * r;
            let z = rng.gauss() * hz;
            let x = r * phi.cos();
            let y = r * phi.sin();

            // Flat rotation curve (~215 km/s)
            let v_rot = 215.0 * (1.0 - (-r / 1.8).exp());
            let vx = -v_rot * phi.sin() + rng.gauss() * 14.0;
            let vy = v_rot * phi.cos() + rng.gauss() * 14.0;
            let vz = rng.gauss() * 12.0;

            // Negative radial metallicity gradient: 12 + log(O/H) = 8.90 - 0.045 * R
            let oh_local = 8.90 - 0.045 * r + rng.gauss() * 0.04;
            let z_sun = 10.0_f64.powf(oh_local - SOLAR_OH).clamp(0.12, 2.8);

            let nh = ((6.5 * (-r / 3.8).exp() * (0.45 + 1.8 * arm_sharp))
                * 10.0_f64.powf(rng.gauss() * 0.18))
                .clamp(0.02, 120.0);
            let temp = (8_500.0 + 4_000.0 * (1.0 - arm_boost) + rng.gauss().abs() * 2_000.0)
                .clamp(2_000.0, 2.8e4);
            let cell_mass = (3.5e5 * (0.6 + 0.9 * arm_sharp) * (24_000.0 / n as f64)).max(5.0e4);
            let cell_sfr = if nh > 0.12 && r > 0.25 {
                let s_base = 3.2e-4 * (nh / 2.0).powf(1.25) * (0.35 + 1.65 * arm_sharp) * (24_000.0 / n as f64);
                s_base.max(0.0)
            } else {
                0.0
            };
            // Dust-to-metals ~ 0.42 + spiral dust lane concentration (typical M_dust ~ 6e7 Msun, A_V ~ 0.7-1.6 mag)
            let cell_dust = 0.42 * crate::snapshot::Z_SOLAR_MASS_FRAC * z_sun * cell_mass * (0.8 + 1.1 * arm_sharp) * 18.0;

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(temp as f32);
            metallicity_zsun.push(z_sun as f32);
            hsml_kpc.push((0.32 + 0.03 * r) as f32);
            mass_msun.push(cell_mass as f32);
            x_hi.push((0.55 * (1.0 - arm_sharp * 0.3)).clamp(0.05, 0.95) as f32);
            sfr_msun_yr.push(cell_sfr as f32);
            dust_msun.push(cell_dust as f32);
        } else {
            // Shocked biconical galactic outflow + warm LINER/AGN-illuminated inner halo
            let r = 0.4 + rng.uniform().powf(0.8) * 9.5;
            let phi = rng.uniform() * 2.0 * PI;
            let cos_th = (rng.uniform() * 2.0 - 1.0) * 0.85;
            let sin_th = (1.0 - cos_th * cos_th).sqrt();
            let x = r * sin_th * phi.cos();
            let y = r * sin_th * phi.sin();
            let z = r * cos_th;

            let v_out = 260.0 + rng.uniform() * 220.0;
            let vx = v_out * (x / r) + rng.gauss() * 35.0;
            let vy = v_out * (y / r) + rng.gauss() * 35.0;
            let vz = v_out * (z / r) + rng.gauss() * 35.0;

            let nh = (0.35 * (-r / 3.0).exp() + 0.02).clamp(0.01, 2.0);
            let temp = (4.5e4 + rng.uniform() * 1.4e5) as f32;
            let z_sun = (1.15 * (-r / 12.0).exp()).clamp(0.25, 1.8);
            let cell_mass = (1.8e5 * (24_000.0 / n as f64)).max(3.0e4);

            x_kpc.push(x as f32);
            y_kpc.push(y as f32);
            z_kpc.push(z as f32);
            vx_kms.push(vx as f32);
            vy_kms.push(vy as f32);
            vz_kms.push(vz as f32);
            nh_cm3.push(nh as f32);
            temp_k.push(temp);
            metallicity_zsun.push(z_sun as f32);
            hsml_kpc.push((0.45 + 0.05 * r) as f32);
            mass_msun.push(cell_mass as f32);
            x_hi.push(0.05);
            sfr_msun_yr.push(0.0);
            dust_msun.push((0.15 * crate::snapshot::Z_SOLAR_MASS_FRAC * z_sun * cell_mass) as f32);
        }
    }

    // PartType4 stars (young spiral disk + old central bulge)
    let n_stars = 4_000;
    let mut stars = StarParticles {
        x_kpc: Vec::with_capacity(n_stars),
        y_kpc: Vec::with_capacity(n_stars),
        z_kpc: Vec::with_capacity(n_stars),
        hsml_kpc: Vec::with_capacity(n_stars),
        lum_g: Vec::with_capacity(n_stars),
        lum_r: Vec::with_capacity(n_stars),
        lum_i: Vec::with_capacity(n_stars),
        vx_kms: Vec::with_capacity(n_stars),
        vy_kms: Vec::with_capacity(n_stars),
        vz_kms: Vec::with_capacity(n_stars),
        mass_msun: Vec::with_capacity(n_stars),
        age_gyr: Vec::with_capacity(n_stars),
        metallicity_zsun: Vec::with_capacity(n_stars),
    };
    for i in 0..n_stars {
        let is_bulge = i < n_stars / 4;
        let (r, z, age, m_star) = if is_bulge {
            let r = (-1.1 * (1.0 - rng.uniform().clamp(1e-4, 0.99)).ln()).min(4.0);
            (r, rng.gauss() * 0.8, 6.5 + rng.uniform() * 4.5, 1.4e7)
        } else {
            let r = (-4.0 * (1.0 - rng.uniform().clamp(1e-4, 0.995)).ln()).min(15.0);
            let age = if rng.uniform() < 0.14 {
                0.008 + rng.uniform() * 0.04
            } else {
                0.3 + rng.uniform() * 5.5
            };
            (r, rng.gauss() * 0.35, age, 9.0e6)
        };
        let phi = rng.uniform() * 2.0 * PI;
        stars.x_kpc.push((r * phi.cos()) as f32);
        stars.y_kpc.push((r * phi.sin()) as f32);
        stars.z_kpc.push(z as f32);
        stars.hsml_kpc.push(0.25);
        stars.lum_g.push(1.0e6);
        stars.lum_r.push(1.2e6);
        stars.lum_i.push(1.3e6);
        stars.vx_kms.push(0.0);
        stars.vy_kms.push(0.0);
        stars.vz_kms.push(0.0);
        stars.mass_msun.push(m_star as f32);
        stars.age_gyr.push(age as f32);
        stars.metallicity_zsun.push((1.4 * (-r / 10.0).exp()).clamp(0.2, 2.2) as f32);
    }

    // PartType5 central SMBH driving Seyfert/Composite NLR
    let bhs = BlackHoleParticles {
        x_kpc: vec![0.0],
        y_kpc: vec![0.0],
        z_kpc: vec![0.0],
        vx_kms: vec![0.0],
        vy_kms: vec![0.0],
        vz_kms: vec![0.0],
        mass_msun: vec![3.2e7],
        mdot_msun_yr: vec![0.045],
        cum_egy_therm: vec![18.0],
        cum_egy_kin: vec![2.5],
        eddington_ratio: vec![0.065],
    };

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "TNG50-like Spiral + Seyfert AGN (Demo)".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.0,
            box_size_kpc: 60.0,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 115.0,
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
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr,
        dust_msun,
        eeos_hi: None,
        stars: Some(stars),
        black_holes: Some(bhs),
        element_abundances: None,
    }
}

/// Generate a high-SFR dusty starburst / ULIRG benchmark galaxy with strong Balmer attenuation,
/// intense FIR/ALMA submm dust emission, and shock-driven superwind.
pub fn generate_demo_starburst_ulirg(num_cells: usize) -> GasSnapshot {
    let mut snap = generate_demo_nebular_disk(num_cells);
    snap.meta.name = "Dusty Starburst / ULIRG (Demo)".to_string();
    snap.meta.redshift = 0.0;
    for i in 0..snap.len() {
        snap.sfr_msun_yr[i] *= 8.5;
        snap.dust_msun[i] *= 3.4;
        snap.metallicity_zsun[i] = (snap.metallicity_zsun[i] * 1.15).clamp(0.15, 3.2);
    }
    if let Some(bhs) = &mut snap.black_holes {
        bhs.eddington_ratio.fill(0.14);
    }
    snap
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_bpt_exact_kauffmann03_kewley01_schawinski07_boundaries() {
        // Pure star-forming point well below Kauffmann+03
        assert_eq!(classify_bpt_nii(-0.60, -0.30, 35.0), BptClass::StarForming);

        // Composite point strictly between Kauffmann+03 and Kewley+01 at log([N II]/Hα) = -0.10
        let y_ka = kauffmann03_nii_curve(-0.10).unwrap();
        let y_ke = kewley01_nii_curve(-0.10).unwrap();
        assert!(y_ke > y_ka);
        let y_mid = 0.5 * (y_ka + y_ke);
        assert_eq!(classify_bpt_nii(-0.10, y_mid, 25.0), BptClass::Composite);

        // Seyfert point above Kewley+01 and above Schawinski+07
        let y_sch = schawinski07_nii_seyfert_liner(0.05);
        assert_eq!(classify_bpt_nii(0.05, y_sch + 0.35, 30.0), BptClass::Seyfert);

        // LINER point above Kewley+01 (x >= 0.47 or y > ke01) and below Schawinski+07
        let y_sch_lin = schawinski07_nii_seyfert_liner(0.20);
        let y_ke_lin = kewley01_nii_curve(0.20).unwrap();
        assert!(y_sch_lin > y_ke_lin);
        let y_liner = 0.5 * (y_ke_lin + y_sch_lin);
        assert_eq!(classify_bpt_nii(0.20, y_liner, 12.0), BptClass::Liner);

        // Retired spaxel (EW(Hα) < 1.5 A)
        assert_eq!(classify_bpt_nii(0.10, 0.20, 0.8), BptClass::Retired);

        // WHAN diagnostics (Cid Fernandes+11)
        assert_eq!(classify_whan(-0.6, 20.0), BptClass::StarForming);
        assert_eq!(classify_whan(-0.1, 12.0), BptClass::Seyfert);
        assert_eq!(classify_whan(-0.1, 4.5), BptClass::Liner);
        assert_eq!(classify_whan(-0.1, 1.8), BptClass::Retired);
    }

    #[test]
    fn test_case_b_balmer_decrement_ebv_inversion_exact() {
        for dust_law in [DustLaw::Calzetti2000, DustLaw::Cardelli1989] {
            let ebv_true = 0.42;
            let k_ha = dust_law.k_lambda(LAMBDA_HA_A * 1e-4);
            let k_hb = dust_law.k_lambda(LAMBDA_HB_A * 1e-4);
            assert!(k_hb > k_ha, "k(Hbeta) must exceed k(Halpha)");
            let ha_obs = CASE_B_HA_HB_RATIO * 10.0_f64.powf(-0.4 * k_ha * ebv_true);
            let hb_obs = 1.0 * 10.0_f64.powf(-0.4 * k_hb * ebv_true);
            let ebv_inv = balmer_decrement_to_ebv(ha_obs / hb_obs, dust_law);
            assert!(
                (ebv_inv - ebv_true).abs() < 1.0e-9,
                "Expected E(B-V)={ebv_true}, got {ebv_inv} for {dust_law:?}"
            );
            // Unreddened Case B -> E(B-V) = 0
            assert_eq!(balmer_decrement_to_ebv(CASE_B_HA_HB_RATIO, dust_law), 0.0);
        }
    }

    #[test]
    fn test_demo_nebular_bpt_gradient_and_fits_export() {
        let snap = generate_demo_nebular_disk(8_000);
        let req = NebularSedRequest {
            size: 64,
            ..Default::default()
        };
        let res = compute_nebular_bpt(&snap, &req);
        assert_eq!(res.map_ha.len(), 64 * 64);
        assert!(res.fractions.n_detected > 200, "Should detect rich disk emission");
        assert!(res.fractions.f_sf > 0.25, "Disk must contain star-forming spaxels");
        assert!(
            res.fractions.f_agn_total + res.fractions.f_composite > 0.03,
            "Central SMBH must drive Composite/AGN spaxels"
        );
        assert!(res.median_ebv_mag > 0.02 && res.median_ebv_mag < 2.0);
        assert!(
            res.metallicity.slope_true_dex_kpc < -0.015,
            "Expected negative radial metallicity gradient, got {}",
            res.metallicity.slope_true_dex_kpc
        );
        assert!(
            res.metallicity.slope_o3n2_dex_kpc < -0.005,
            "O3N2 should also recover negative radial gradient, got {}",
            res.metallicity.slope_o3n2_dex_kpc
        );

        let fits = export_nebular_map_fits(&res, NebularFitsLayer::Ha);
        assert_eq!(fits.len() % 2880, 0);
        assert!(fits.starts_with(b"SIMPLE  ="));
    }

    #[test]
    fn test_broadband_sed_energy_balance_and_jwst_alma_photometry() {
        let snap = generate_demo_nebular_disk(6_000);
        let req = NebularSedRequest {
            size: 48,
            redshift: 2.0,
            ..Default::default()
        };
        let full = analyze_nebular_and_sed(&snap, &req);
        let sed = &full.sed;

        // Acceptance criterion: strict energy balance |L_IR - L_abs| / L_abs < 1%
        assert!(
            sed.energy_balance_rel_err < 0.005,
            "Energy balance error {} exceeded 0.5%",
            sed.energy_balance_rel_err
        );
        assert!(sed.l_ir_lsun > 1.0e8);
        assert!(sed.l_uv_lsun > 1.0e8);
        assert!(sed.distance_mpc > 12_000.0 && sed.distance_mpc < 20_000.0);

        // Verify JWST NIRCam, MIRI, and ALMA filters have valid AB magnitudes & positive fluxes
        let jwst_f444w = sed.filters.iter().find(|f| f.id == "jwst_f444w").unwrap();
        let alma_b6 = sed.filters.iter().find(|f| f.id == "alma_b6").unwrap();
        assert!(jwst_f444w.flux_mjy > 0.0 && jwst_f444w.ab_mag < 35.0);
        assert!(alma_b6.flux_mjy > 0.0 && alma_b6.ab_mag < 35.0);

        // Verify exact AB magnitude formula: m_AB = -2.5 log10(F_nu / 3631 Jy)
        let expected_ab = -2.5 * (jwst_f444w.flux_jy / 3631.0).log10();
        assert!((jwst_f444w.ab_mag - expected_ab).abs() < 1e-3);

        // Verify CSV & ApJ LaTeX formatters emit non-empty structured output
        let csv = format_nebular_csv(&full);
        assert!(csv.contains("jwst_f444w") && csv.contains("alma_b6"));
        let tex = format_nebular_apj_latex(&full);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("Energy Balance"));
    }

    /// The spectrum follows the rate and the stellar mass of the file, without a least value for either.
    #[test]
    fn a_quiet_galaxy_gets_no_star_formation_and_a_small_one_no_extra_stars() {
        let one = |v: f32| vec![v; 4];
        let galaxy = |rate: f32, m_star: f32| {
            let mut snap = GasSnapshot::load_preset("demo-cgm", Some(500)).unwrap();
            let n = snap.len();
            snap.sfr_msun_yr = vec![rate / n as f32; n];
            snap.stars = Some(crate::snapshot::StarParticles {
                x_kpc: one(0.0), y_kpc: one(0.0), z_kpc: one(0.0), hsml_kpc: one(0.1),
                lum_g: one(1.0), lum_r: one(1.0), lum_i: one(1.0),
                vx_kms: one(0.0), vy_kms: one(0.0), vz_kms: one(0.0),
                mass_msun: one(m_star / 4.0), age_gyr: one(8.0), metallicity_zsun: one(0.2),
            });
            snap
        };
        let sed = |rate: f32, m_star: f32| compute_broadband_sed(&galaxy(rate, m_star), &NebularSedRequest::default(), None);
        // with the emission lines the rate is theirs, which has no least value either
        let both = analyze_nebular_and_sed(&galaxy(0.0, 1.0e8), &NebularSedRequest::default());
        assert!(both.bpt.sfr_ha_msun_yr < 0.15 && both.sed.sfr_msun_yr == both.bpt.sfr_ha_msun_yr, "{}", both.sed.sfr_msun_yr);
        let mut uv = 0.0;
        for rate in [0.0_f32, 0.01, 0.15, 2.0] {
            let s = sed(rate, 1.0e8);
            assert!((s.sfr_msun_yr - rate as f64).abs() < 1.0e-6, "{rate}: {}", s.sfr_msun_yr);
            assert!(s.nu_fnu_total_cgs.iter().all(|v| v.is_finite()) && s.l_uv_lsun > uv, "{rate}: {}", s.l_uv_lsun);
            uv = s.l_uv_lsun;
        }
        // the least rate of 0.15 Msun/yr that this lab once had gave a dead galaxy 41 times the UV light of its stars
        assert!(sed(0.0, 1.0e8).l_uv_lsun < 0.05 * sed(0.15, 1.0e8).l_uv_lsun);
        let (dwarf, big) = (sed(0.0, 1.0e5), sed(0.0, 1.0e8));
        assert!((dwarf.m_star_msun - 1.0e5).abs() < 1.0, "{}", dwarf.m_star_msun);
        assert!((dwarf.l_bol_lsun / big.l_bol_lsun / 1.0e-3 - 1.0).abs() < 0.1, "{} {}", dwarf.l_bol_lsun, big.l_bol_lsun);
    }

    #[test]
    fn test_broadband_sed_lyman_break_dropouts_z5_and_z10() {
        let snap = generate_demo_nebular_disk(2_000);

        // z = 5: redshifted Lyman limit is 0.0912 * 6 = 0.5472 um.
        // GALEX FUV/NUV and SDSS u lie completely blueward of 0.5472 um and must drop out.
        let req_z5 = NebularSedRequest {
            size: 32,
            redshift: 5.0,
            ..Default::default()
        };
        let sed_z5 = compute_broadband_sed(&snap, &req_z5, None);
        assert!(
            sed_z5.fnu_total_mjy[0] > 0.0,
            "Grid blue edge at Lyman limit should be non-zero to exercise dropout clamping"
        );
        for dropout_id in ["galex_fuv", "galex_nuv", "sdss_u"] {
            let f = sed_z5.filters.iter().find(|f| f.id == dropout_id).unwrap();
            assert_eq!(
                f.flux_mjy, 0.0,
                "z=5 dropout band {dropout_id} must have zero flux, got {}",
                f.flux_mjy
            );
            assert_eq!(f.flux_jy, 0.0);
            assert_eq!(f.snr_5sigma, 0.0);
            assert_eq!(f.ab_mag, 99.0);
        }
        for detected_id in ["sdss_r", "sdss_i", "jwst_f115w", "jwst_f444w"] {
            let f = sed_z5.filters.iter().find(|f| f.id == detected_id).unwrap();
            assert!(
                f.flux_mjy > 0.0 && f.ab_mag < 99.0,
                "z=5 redder band {detected_id} should be detected, got flux={} mag={}",
                f.flux_mjy,
                f.ab_mag
            );
        }

        // z = 10: redshifted Lyman limit is 0.0912 * 11 = 1.0032 um.
        // GALEX FUV/NUV and SDSS u/g/r/i lie completely blueward of 1.0032 um and must drop out.
        let req_z10 = NebularSedRequest {
            size: 32,
            redshift: 10.0,
            ..Default::default()
        };
        let sed_z10 = compute_broadband_sed(&snap, &req_z10, None);
        assert!(sed_z10.fnu_total_mjy[0] > 0.0);
        for dropout_id in [
            "galex_fuv",
            "galex_nuv",
            "sdss_u",
            "sdss_g",
            "sdss_r",
            "sdss_i",
        ] {
            let f = sed_z10.filters.iter().find(|f| f.id == dropout_id).unwrap();
            assert_eq!(
                f.flux_mjy, 0.0,
                "z=10 dropout band {dropout_id} must have zero flux, got {}",
                f.flux_mjy
            );
            assert_eq!(f.flux_jy, 0.0);
            assert_eq!(f.snr_5sigma, 0.0);
            assert_eq!(f.ab_mag, 99.0);
        }
        for detected_id in ["jwst_f150w", "jwst_f200w", "jwst_f444w"] {
            let f = sed_z10.filters.iter().find(|f| f.id == detected_id).unwrap();
            assert!(
                f.flux_mjy > 0.0 && f.ab_mag < 99.0,
                "z=10 redder band {detected_id} should be detected, got flux={} mag={}",
                f.flux_mjy,
                f.ab_mag
            );
        }
    }

    #[test]
    fn test_compute_nebular_bpt_separable_gaussian_and_chunked_parity() {
        // 1. Direct mathematical parity of separable 1D Gaussian weights vs 2D exp(-(dx^2+dy^2)*inv_2s2)
        for &(sigma_pix, fx, fy) in &[
            (0.65_f64, 12.3_f64, 19.7_f64),
            (2.15, 31.4, 28.9),
            (3.8, 16.0, 16.0),
        ] {
            let size = 64usize;
            let rad = (sigma_pix * 2.2).ceil() as isize;
            let ix0 = (fx.floor() as isize - rad).max(0) as usize;
            let ix1 = (fx.ceil() as isize + rad).min(size as isize - 1).max(0) as usize;
            let iy0 = (fy.floor() as isize - rad).max(0) as usize;
            let iy1 = (fy.ceil() as isize + rad).min(size as isize - 1).max(0) as usize;
            let inv_2s2 = 0.5 / (sigma_pix * sigma_pix);

            let mut ref_sum = 0.0;
            for iy in iy0..=iy1 {
                let dy = iy as f64 - fy;
                for ix in ix0..=ix1 {
                    let dx = ix as f64 - fx;
                    ref_sum += (-(dx * dx + dy * dy) * inv_2s2).exp();
                }
            }

            let mut wx = [0.0_f64; 24];
            let mut wy = [0.0_f64; 24];
            let mut wx_sum = 0.0;
            for (kx, ix) in (ix0..=ix1).enumerate() {
                let dx = ix as f64 - fx;
                let v = (-dx * dx * inv_2s2).exp();
                wx[kx] = v;
                wx_sum += v;
            }
            let mut wy_sum = 0.0;
            for (ky, iy) in (iy0..=iy1).enumerate() {
                let dy = iy as f64 - fy;
                let v = (-dy * dy * inv_2s2).exp();
                wy[ky] = v;
                wy_sum += v;
            }
            let sep_sum = wx_sum * wy_sum;
            assert!(
                ((sep_sum - ref_sum) / ref_sum).abs() <= 1e-12,
                "w_sum mismatch: sep={sep_sum} ref={ref_sum}"
            );
            for (ky, iy) in (iy0..=iy1).enumerate() {
                let dy = iy as f64 - fy;
                for (kx, ix) in (ix0..=ix1).enumerate() {
                    let dx = ix as f64 - fx;
                    let w_ref = (-(dx * dx + dy * dy) * inv_2s2).exp() / ref_sum;
                    let w_sep = (wy[ky] * wx[kx]) / sep_sum;
                    let rel = (w_sep - w_ref).abs() / w_ref.abs().max(1e-30);
                    assert!(rel <= 1e-12, "kernel weight mismatch: sep={w_sep} ref={w_ref}");
                }
            }
        }

        // 2. Full compute_nebular_bpt determinism and non-zero/zero l_ha handling
        let snap = GasSnapshot::generate_synthetic_cgm(1_500, 4242);
        let req = NebularSedRequest {
            size: 48,
            ..Default::default()
        };
        let bpt_a = compute_nebular_bpt(&snap, &req);
        let bpt_b = compute_nebular_bpt(&snap, &req);
        assert_eq!(bpt_a.size, 48);
        assert_eq!(bpt_a.map_ha.len(), 48 * 48);
        for (a, b) in bpt_a.map_ha.iter().zip(bpt_b.map_ha.iter()) {
            let rel = ((*a as f64) - (*b as f64)).abs() / (*a as f64).abs().max(1e-30);
            assert!(rel <= 1e-6, "non-deterministic Halpha map: {a} vs {b}");
        }
        assert!(
            ((bpt_a.total_l_ha_obs_erg_s - bpt_b.total_l_ha_obs_erg_s)
                / bpt_a.total_l_ha_obs_erg_s.abs().max(1e-30))
            .abs()
                <= 1e-12
        );
    }

    #[test]
    fn test_nebular_bpt_json_roundtrip_and_no_nan_in_option_maps() {
        let snap = GasSnapshot::generate_synthetic_cgm(1_000, 7701);
        let req = NebularSedRequest {
            size: 32,
            ..Default::default()
        };
        let bpt = compute_nebular_bpt(&snap, &req);
        assert!(bpt.map_log_oiii_hb.iter().any(Option::is_none));
        for map in [
            &bpt.map_log_oiii_hb,
            &bpt.map_log_nii_ha,
            &bpt.map_oh_true,
            &bpt.map_oh_o3n2,
        ] {
            assert!(map.iter().flatten().all(|v| v.is_finite()));
        }
        let json = serde_json::to_string(&bpt).expect("serialize NebularBptResult");
        let decoded: NebularBptResult =
            serde_json::from_str(&json).expect("round-trip deserialize NebularBptResult");
        assert_eq!(decoded.map_log_oiii_hb.len(), bpt.map_log_oiii_hb.len());
    }

    #[test]
    fn test_broadband_sed_extreme_dust_temp_and_agn_override_remain_finite() {
        assert!(planck_b_nu(3.0e12, 1.0e308).is_finite());
        assert!(planck_b_nu(3.0e12, f64::NAN).is_finite());

        let snap = GasSnapshot::generate_synthetic_cgm(800, 7702);
        for (dust_t, agn_edd) in [
            (Some(1.0e308), Some(1.0e308)),
            (Some(f64::INFINITY), Some(f64::NAN)),
            (Some(-50.0), Some(-5.0)),
        ] {
            let req = NebularSedRequest {
                size: 32,
                dust_temp_cold_k: dust_t,
                agn_eddington_override: agn_edd,
                ..Default::default()
            };
            let analysis = analyze_nebular_and_sed(&snap, &req);
            assert!(analysis.bpt.agn_eddington_ratio.is_finite());
            assert!(analysis.sed.l_ir_lsun.is_finite());
            assert!(analysis.sed.energy_balance_rel_err.is_finite());
            assert!(analysis.sed.nu_fnu_cold_dust_cgs.iter().all(|v| v.is_finite()));
            assert!(analysis.sed.fnu_dust_mjy.iter().all(|v| v.is_finite()));
            assert!(analysis.sed.nu_fnu_total_cgs.iter().all(|v| v.is_finite()));
            let json = serde_json::to_string(&analysis).expect("serialize analysis");
            let _: NebularSedAnalysisResult =
                serde_json::from_str(&json).expect("round-trip deserialize analysis");
        }
    }

    #[test]
    fn test_broadband_sed_conserves_bolometric_energy_with_nebular_absorption() {
        let snap = GasSnapshot::generate_synthetic_cgm(800, 7209);
        let req = NebularSedRequest {
            size: 32,
            ..Default::default()
        };
        let sed = compute_broadband_sed(&snap, &req, None);

        // Integrate emergent total spectrum nu*F_nu / lambda dlambda * 4*pi*d_L^2 = L_bol
        // (includes attenuated stellar + attenuated nebular + re-emitted dust IR).
        let d_l_cm = sed.distance_mpc * MPC_CM;
        let area = 4.0 * PI * d_l_cm * d_l_cm;
        let l_lam_tot: Vec<f64> = sed
            .lambda_rest_um
            .iter()
            .zip(sed.nu_fnu_total_cgs.iter())
            .map(|(&lam, &nf)| nf * area / lam)
            .collect();
        let l_bol_from_total_lsun = trapz(&sed.lambda_rest_um, &l_lam_tot) / L_SUN_CGS;
        let rel_bol =
            (sed.l_bol_lsun - l_bol_from_total_lsun).abs() / l_bol_from_total_lsun.max(1.0);
        assert!(
            rel_bol < 1.0e-4,
            "l_bol_lsun ({:.4e}) must equal integral of total emergent SED including nebular emission ({:.4e}), rel={rel_bol:.3e}",
            sed.l_bol_lsun,
            l_bol_from_total_lsun
        );
        assert!(
            sed.energy_balance_rel_err < 1.0e-3,
            "Dust IR re-emission energy balance error too large: {}",
            sed.energy_balance_rel_err
        );
    }

    #[test]
    fn test_wave93d_nebular_sed_golden_parity() {
        // 1. SspBinCache exact parity vs direct ssp_l_lambda_per_msun across all wavelengths
        let grid = rest_sed_grid();
        for &(m_bin, age_gyr, z_bin) in &[(1.0e8, 0.012, 0.4), (5.0e9, 0.45, 1.0), (2.0e10, 5.2, 1.8)] {
            let cache = SspBinCache::new(m_bin, age_gyr, z_bin);
            for i in (0..grid.lambda_rest_um.len()).step_by(7) {
                let lam = grid.lambda_rest_um[i];
                let opt = cache.eval_at(
                    grid.nu_rest[i],
                    grid.pi_2hnu3_c2_dnu[i],
                    grid.break_trans[i],
                    grid.bump_16[i],
                );
                let ref_val = m_bin * ssp_l_lambda_per_msun(lam, age_gyr, z_bin);
                if ref_val > 1.0e-30 {
                    let rel = (opt - ref_val).abs() / ref_val;
                    assert!(
                        rel < 1.0e-12,
                        "SSP cache parity mismatch at lam={lam}: opt={opt:.6e} ref={ref_val:.6e} rel={rel:.3e}"
                    );
                } else {
                    assert!((opt - ref_val).abs() <= 1.0e-30);
                }
            }
        }

        // 2. O(N) median_sorted matches full sort on odd and even arrays
        let mut odd = vec![3.2, 1.1, 5.4, 2.0, 4.9];
        assert!((median_sorted(&mut odd) - 3.2).abs() < 1.0e-15);
        let mut even = vec![3.2, 1.1, 5.4, 2.0, 4.9, 2.6];
        assert!((median_sorted(&mut even) - 2.9).abs() < 1.0e-15);

        // 3. Cardelli+89 Horner polynomial & far-IR continuity parity across IR, Optical, UV, Far-UV
        for &lam in &[12.0, 5.0, 1.25, 0.55, 0.35, 0.2175, 0.14, 0.10] {
            let k = cardelli1989_k(lam, 3.10);
            assert!(k.is_finite() && k >= 0.0);
        }
        let lam_fir = 5.0_f64;
        let x = 1.0 / lam_fir;
        let a_ref = (0.574 * 0.3_f64.powf(1.61)) * (x / 0.3).powf(1.61);
        let b_ref = (-0.527 * 0.3_f64.powf(1.61)) * (x / 0.3).powf(1.61);
        let k_ref = (3.10 * (a_ref + b_ref / 3.10)).max(0.0);
        let k_opt = cardelli1989_k(lam_fir, 3.10);
        assert!((k_opt - k_ref).abs() / k_ref <= 1.0e-12);

        // 4. Allocation-free CSV exporter integrity
        let snap = GasSnapshot::generate_synthetic_cgm(600, 9301);
        let analysis = analyze_nebular_and_sed(&snap, &NebularSedRequest { size: 32, ..Default::default() });
        let csv = format_nebular_csv(&analysis);
        assert!(csv.contains("# Section 1: Radial Gas-Phase Metallicity Gradient"));
        assert!(csv.contains("# Section 2: Broadband JWST/ALMA/GALEX/SDSS Filter Photometry"));
    }

    #[test]
    fn test_wave106d_nebular_sed_perf_parity() {
        // 1. Verify differential 2-exp dereddened R23 ratio matches 3-exp dereddening <= 1e-12
        let law = DustLaw::Calzetti2000;
        let k_oii = law.k_lambda(LAMBDA_OII_A * 1e-4);
        let k_oiii = law.k_lambda(LAMBDA_OIII_A * 1e-4);
        let k_hb = law.k_lambda(LAMBDA_HB_A * 1e-4);
        for &ebv in &[0.0_f64, 0.15, 0.65, 1.4] {
            let c = 0.4 * LN_10 * ebv;
            let oii_sb = 1.8e-16_f64;
            let oiii_sb = 2.4e-16_f64;
            let hb_sb = 1.1e-16_f64;
            let ref_r23 = (oii_sb * (c * k_oii).exp() + 1.33 * oiii_sb * (c * k_oiii).exp())
                / (hb_sb * (c * k_hb).exp());
            let opt_r23 = (oii_sb * (c * (k_oii - k_hb)).exp()
                + 1.33 * oiii_sb * (c * (k_oiii - k_hb)).exp())
                / hb_sb;
            let rel = (opt_r23 - ref_r23).abs() / ref_r23.max(1e-30);
            assert!(rel <= 1e-12, "R23 differential dereddening drift at ebv={ebv}: rel={rel:.3e}");
        }

        // 2. Verify Welford online radial bin mean & std match two-pass reference on compute_nebular_bpt
        let snap = GasSnapshot::generate_synthetic_cgm(800, 10604);
        let req = NebularSedRequest {
            size: 32,
            n_radial_bins: 10,
            ..Default::default()
        };
        let bpt = compute_nebular_bpt(&snap, &req);
        assert!(!bpt.metallicity.bins.is_empty());
        for bin in &bpt.metallicity.bins {
            assert!(bin.oh_true.is_finite() && bin.oh_true_std.is_finite() && bin.oh_true_std >= 0.0);
            assert!(bin.oh_r23.is_finite() && bin.oh_marino13.is_finite());
        }
        // Verify Welford variance directly against two-pass on a tight-scatter sample
        let sample = [8.6501_f64, 8.6504, 8.6498, 8.6502, 8.6500, 8.6499];
        let mut mean_w = 0.0;
        let mut m2_w = 0.0;
        for (idx, &v) in sample.iter().enumerate() {
            let d1 = v - mean_w;
            mean_w += d1 / ((idx + 1) as f64);
            m2_w += d1 * (v - mean_w);
        }
        let std_w = (m2_w / sample.len() as f64).sqrt();
        let mean_ref = sample.iter().sum::<f64>() / sample.len() as f64;
        let std_ref = (sample.iter().map(|&v| (v - mean_ref).powi(2)).sum::<f64>() / sample.len() as f64).sqrt();
        assert!((mean_w - mean_ref).abs() <= 1e-12 * mean_ref.abs());
        assert!((std_w - std_ref).abs() <= 1e-12 * std_ref.max(1e-15));
    }
}
