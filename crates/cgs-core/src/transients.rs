//! Wave 57B (Issue #241): Supernova Feedback, Kilonovae (GW170817) & TDE Time-Domain
//! Multi-Messenger Studio (`ZTF`, `Rubin LSST`, `Swift`, `JWST`).
//!
//! 100% pure Rust, zero C dependencies (`Planck18` cosmology):
//! - **Arnett (1982) & Popov (1993) Supernova Light Curves ($ugrizy$ AB)**:
//!   Exact $^{56}\mathrm{Ni}\to{}^{56}\mathrm{Co}\to{}^{56}\mathrm{Fe}$ Bateman radioactive
//!   heating and stable diffusion quadrature for SN Ia and SN Ib/c, plus Popov (1993) / Kasen &
//!   Woosley (2009) hydrogen-recombination plateau model for SN II-P ($t_p \approx 90\text{--}110\ \mathrm{d}$),
//!   synthesizing bolometric $L(t)$, photospheric $T_{\rm eff}(t)$, and Rubin LSST $ugrizy$ AB
//!   magnitudes vs. 5-sigma single-visit depth horizons (Ivezić et al. 2019).
//! - **Metzger (2019) Two-Component $r$-Process Kilonova**:
//!   Blue lanthanide-poor ($\kappa_{\rm blue} \approx 0.5\ \mathrm{cm^2\,g^{-1}}$) + red
//!   lanthanide-rich ($\kappa_{\rm red} \approx 10\ \mathrm{cm^2\,g^{-1}}$) ejecta with
//!   $r$-process radioactive heating $\dot{\epsilon}_r(t) \propto t^{-1.3}$ (Korobkin et al. 2012)
//!   and Barnes et al. (2016) thermalization efficiency $f_{\rm th}(t)$, benchmarked directly
//!   against digitized AT2017gfo / GW170817 ($g, r, i, z, K_s$) photometry at $D = 40\ \mathrm{Mpc}$
//!   (Villar et al. 2017; Cowperthwaite et al. 2017).
//! - **Tidal Disruption Events (TDEs) & Hills Mass**:
//!   Exact tidal radius $R_t = R_\star (M_{\rm BH}/M_\star)^{1/3}$, Schwarzschild horizon
//!   $R_s = 2 G M_{\rm BH}/c^2$, exact Schwarzschild & Kerr-spin Hills capture mass
//!   $M_{\rm Hills}(R_\star, M_\star, a_\star)$ (Hills 1975; Kesden 2012), peak fallback rate
//!   $\dot{M}_{\rm peak} \propto M_{\rm BH}^{-1/2}$, and $L_{\rm TDE}(t) \propto (t/t_{\rm fb})^{-5/3}$
//!   compared against the Eddington luminosity $L_{\rm Edd}$ (Rees 1988; Gezari 2021).
//! - **Sedov–Taylor -> Pressure-Driven Snowplow SNR ISM Feedback**:
//!   Free expansion -> Sedov–Taylor ($R_{\rm ST} \propto (E_{\rm SN}/\rho_0)^{1/5} t^{2/5}$) ->
//!   shell-formation cooling time $t_{\rm sf}$ -> pressure-driven snowplow ($R \propto t^{2/7}$)
//!   and terminal radial momentum $p_{\rm term}(n_H, Z) = 2.8\times 10^5\ M_\odot\ \mathrm{km\,s^{-1}}\ E_{51}^{16/17} n_H^{-0.17} (Z/Z_\odot)^{-0.14}$
//!   (Kim & Ostriker 2015; Martizzi et al. 2015), extracting ambient $n_H$ and $Z$ directly from
//!   the active loaded `GasSnapshot` when available.

use crate::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::time::Instant;

// ============================================================================
// Physical & Cosmological Constants (CGS + Planck 2018)
// ============================================================================

const G_CGS: f64 = 6.67430e-8; // cm^3 g^-1 s^-2
const C_CGS: f64 = 2.99792458e10; // cm s^-1
const H_PLANCK_CGS: f64 = 6.62607015e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380649e-16; // erg K^-1
const SIGMA_SB_CGS: f64 = 5.670374419e-5; // erg cm^-2 s^-1 K^-4
const M_PROTON_CGS: f64 = 1.67262192369e-24; // g
const MSUN_G: f64 = 1.98847e33; // g
const RSUN_CM: f64 = 6.957e10; // cm
const PC_CM: f64 = 3.085677581491367e18; // cm
const MPC_CM: f64 = 1.0e6 * PC_CM; // cm
const DAY_S: f64 = 86400.0; // s
const YR_S: f64 = 365.25 * DAY_S; // s
const KMS_TO_CMS: f64 = 1.0e5; // cm s^-1 per km s^-1
const ERG_PER_E51: f64 = 1.0e51;

/// Exact Eddington luminosity per solar mass (pure ionized hydrogen Thomson cross-section).
pub const TRANSIENT_L_EDD_PER_MSUN_CGS: f64 = crate::cosmology::L_EDD_PER_MSUN_EXACT_CGS;

/// Radioactive decay lifetimes & specific heating rates (Nadyozhin 1994; Arnett 1982).
pub const TAU_NI56_DAYS: f64 = 8.77;
pub const TAU_CO56_DAYS: f64 = 111.3;
pub const EPS_NI56_CGS: f64 = 3.90e10; // erg g^-1 s^-1
pub const EPS_CO56_CGS: f64 = 6.78e9; // erg g^-1 s^-1
const ARNETT_BETA: f64 = 13.8;
const KAPPA_GAMMA_CGS: f64 = 0.027; // cm^2 g^-1 for 56Co gamma-rays

// Hoisted reciprocal & combined physical constants for hot inner loops
const H_OVER_K_CGS: f64 = H_PLANCK_CGS / K_BOLTZ_CGS;
const TWO_H_OVER_C2_CGS: f64 = (2.0 * H_PLANCK_CGS) / (C_CGS * C_CGS);
const INV_FOUR_PI_SIGMA_SB: f64 = 1.0 / (4.0 * PI * SIGMA_SB_CGS);
const INV_TAU_NI56_DAYS: f64 = 1.0 / TAU_NI56_DAYS;
const INV_TAU_CO56_DAYS: f64 = 1.0 / TAU_CO56_DAYS;
const CO56_DECAY_FACTOR: f64 = TAU_CO56_DAYS / (TAU_CO56_DAYS - TAU_NI56_DAYS);
const EPS_CO56_SCALED_CGS: f64 = EPS_CO56_CGS * CO56_DECAY_FACTOR;
const INV_PI: f64 = 1.0 / PI;
const INV_L_SUN_BOL_CGS: f64 = 1.0 / 3.828e33;
/// Rest-frame (z = 0) effective frequencies [Hz] for Rubin LSST u, g, r, i, z, y and Ks bands.
const TRANSIENT_BAND_NU0_HZ: [f64; 7] = [
    C_CGS / (3671.0 * 1.0e-8),
    C_CGS / (4827.0 * 1.0e-8),
    C_CGS / (6223.0 * 1.0e-8),
    C_CGS / (7546.0 * 1.0e-8),
    C_CGS / (8691.0 * 1.0e-8),
    C_CGS / (9712.0 * 1.0e-8),
    C_CGS / (21590.0 * 1.0e-8),
];

/// Sedov-Taylor dimensionless similarity constant for gamma = 5/3.
pub const SEDOV_XI0: f64 = 1.15167;

/// Kim & Ostriker (2015) fiducial terminal momentum [Msun km/s] at E51=1, nH=1, Z=1.
pub const KO15_P_TERM_FIDUCIAL_MSUN_KMS: f64 = 2.8e5;

/// Effective wavelengths [Angstrom] and Rubin LSST 5-sigma single-visit depths (Ivezic+19).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientFilterBand {
    pub id: String,
    pub label: String,
    pub survey: String,
    pub lambda_eff_a: f64,
    pub lsst_m5_single_visit: f64,
    pub ztf_m5_single_visit: Option<f64>,
    pub color_hex: String,
}

pub fn rubin_lsst_filter_bands() -> Vec<TransientFilterBand> {
    vec![
        TransientFilterBand {
            id: "u".into(),
            label: "LSST u".into(),
            survey: "Rubin LSST".into(),
            lambda_eff_a: 3671.0,
            lsst_m5_single_visit: 23.8,
            ztf_m5_single_visit: None,
            color_hex: "#818cf8".into(),
        },
        TransientFilterBand {
            id: "g".into(),
            label: "LSST / ZTF g".into(),
            survey: "Rubin LSST / ZTF".into(),
            lambda_eff_a: 4827.0,
            lsst_m5_single_visit: 24.8,
            ztf_m5_single_visit: Some(20.8),
            color_hex: "#38bdf8".into(),
        },
        TransientFilterBand {
            id: "r".into(),
            label: "LSST / ZTF r".into(),
            survey: "Rubin LSST / ZTF".into(),
            lambda_eff_a: 6223.0,
            lsst_m5_single_visit: 24.4,
            ztf_m5_single_visit: Some(20.6),
            color_hex: "#4ade80".into(),
        },
        TransientFilterBand {
            id: "i".into(),
            label: "LSST i".into(),
            survey: "Rubin LSST".into(),
            lambda_eff_a: 7546.0,
            lsst_m5_single_visit: 23.9,
            ztf_m5_single_visit: Some(20.0),
            color_hex: "#facc15".into(),
        },
        TransientFilterBand {
            id: "z".into(),
            label: "LSST z".into(),
            survey: "Rubin LSST".into(),
            lambda_eff_a: 8691.0,
            lsst_m5_single_visit: 23.3,
            ztf_m5_single_visit: None,
            color_hex: "#fb923c".into(),
        },
        TransientFilterBand {
            id: "y".into(),
            label: "LSST y".into(),
            survey: "Rubin LSST".into(),
            lambda_eff_a: 9712.0,
            lsst_m5_single_visit: 22.1,
            ztf_m5_single_visit: None,
            color_hex: "#f472b6".into(),
        },
        TransientFilterBand {
            id: "Ks".into(),
            label: "NIR Ks".into(),
            survey: "VISTA / Gemini / JWST".into(),
            lambda_eff_a: 21590.0,
            lsst_m5_single_visit: 21.5,
            ztf_m5_single_visit: None,
            color_hex: "#ef4444".into(),
        },
    ]
}

// ============================================================================
// Cosmology & Blackbody Photometry Helpers
// ============================================================================

/// Canonical Planck18 luminosity distance $D_L(z)$ in Mpc (delegated to `cosmology::PLANCK18`).
pub fn transient_luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Planck spectral radiance $B_\nu(\nu, T)$ in $\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}\,sr^{-1}}$.
#[inline]
pub fn planck_b_nu_cgs_transient(nu_hz: f64, temp_k: f64) -> f64 {
    if nu_hz <= 0.0 || temp_k <= 1.0 {
        return 0.0;
    }
    planck_b_nu_inv_t(nu_hz, H_OVER_K_CGS / temp_k)
}

#[inline]
fn planck_b_nu_inv_t(nu_hz: f64, h_over_kt: f64) -> f64 {
    let x = h_over_kt * nu_hz;
    if x > 700.0 {
        return 0.0;
    }
    let denom = if x < 1e-5 {
        x * (1.0 + 0.5 * x)
    } else {
        x.exp_m1()
    };
    (TWO_H_OVER_C2_CGS * (nu_hz * nu_hz * nu_hz)) / denom
}

/// Specific flux density $f_\nu$ [erg s^-1 cm^-2 Hz^-1] at observed wavelength $\lambda_{\rm obs}$ [A]
/// for a blackbody sphere of luminosity $L_{\rm bol}$ [erg/s] and effective temperature $T_{\rm eff}$ [K]
/// at redshift $z$ and luminosity distance $D_L$ [Mpc].
#[inline]
pub fn blackbody_fnu_cgs(
    l_bol_erg_s: f64,
    t_eff_k: f64,
    lambda_obs_a: f64,
    z: f64,
    d_l_mpc: f64,
) -> f64 {
    if l_bol_erg_s <= 0.0 || t_eff_k <= 10.0 || lambda_obs_a <= 0.0 || d_l_mpc <= 0.0 {
        return 0.0;
    }
    let t2 = t_eff_k * t_eff_k;
    let r_ph_sq = l_bol_erg_s * INV_FOUR_PI_SIGMA_SB / (t2 * t2);
    let one_plus_z = 1.0 + z;
    let nu_rest = (C_CGS / (lambda_obs_a * 1.0e-8)) * one_plus_z;
    let b_nu = planck_b_nu_inv_t(nu_rest, H_OVER_K_CGS / t_eff_k);
    let d_l_cm = d_l_mpc * MPC_CM;
    one_plus_z * PI * b_nu * r_ph_sq / (d_l_cm * d_l_cm)
}

#[inline]
fn band_rest_frequencies_hz(z: f64) -> [f64; 7] {
    let one_plus_z = 1.0 + z;
    [
        TRANSIENT_BAND_NU0_HZ[0] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[1] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[2] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[3] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[4] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[5] * one_plus_z,
        TRANSIENT_BAND_NU0_HZ[6] * one_plus_z,
    ]
}

#[inline]
fn bb_geom_prefactor(l_bol_erg_s: f64, t_eff_k: f64, one_plus_z_pi_over_dl2: f64) -> f64 {
    if l_bol_erg_s <= 0.0 || t_eff_k <= 10.0 {
        return 0.0;
    }
    let t2 = t_eff_k * t_eff_k;
    let r_ph_sq = l_bol_erg_s * INV_FOUR_PI_SIGMA_SB / (t2 * t2);
    one_plus_z_pi_over_dl2 * r_ph_sq
}

/// Convert specific flux $f_\nu$ [erg s^-1 cm^-2 Hz^-1] to AB magnitude (capped cleanly at 38.0).
#[inline]
pub fn fnu_to_ab_mag_capped(f_nu_cgs: f64) -> f64 {
    if !f_nu_cgs.is_finite() || f_nu_cgs <= 1.0e-35 {
        return 38.0;
    }
    let m = -2.5 * f_nu_cgs.log10() - 48.60;
    m.clamp(-10.0, 38.0)
}

// ============================================================================
// Presets & Request / Response Data Structures
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum TransientKind {
    #[default]
    SnIa,
    SnIip,
    SnIbc,
    Kilonova,
    Tde,
}

impl TransientKind {
    pub fn id(self) -> &'static str {
        match self {
            Self::SnIa => "sn_ia",
            Self::SnIip => "sn_iip",
            Self::SnIbc => "sn_ibc",
            Self::Kilonova => "kilonova",
            Self::Tde => "tde",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sn_ia" | "snia" | "ia" | "type_ia" => Some(Self::SnIa),
            "sn_iip" | "sniip" | "iip" | "ii-p" | "type_iip" => Some(Self::SnIip),
            "sn_ibc" | "snibc" | "ibc" | "ib/c" | "ic" | "ib" => Some(Self::SnIbc),
            "kilonova" | "kn" | "gw170817" | "at2017gfo" | "bns" => Some(Self::Kilonova),
            "tde" | "tidal_disruption" | "asassn14li" | "hills" => Some(Self::Tde),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::SnIa => "Type Ia Supernova (Arnett 1982)",
            Self::SnIip => "Type II-P Plateau SN (Popov 1993)",
            Self::SnIbc => "Stripped-Envelope SN Ib/c (Arnett 1982)",
            Self::Kilonova => "r-Process Kilonova (Metzger 2019 / GW170817)",
            Self::Tde => "Tidal Disruption Event (Hills / t^-5/3)",
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::SnIa,
            Self::SnIip,
            Self::SnIbc,
            Self::Kilonova,
            Self::Tde,
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientPresetSpec {
    pub id: String,
    pub kind: TransientKind,
    pub label: String,
    pub tag: String,
    pub redshift: f64,
    pub distance_mpc: Option<f64>,
    pub m_ej_msun: f64,
    pub m_ni_msun: f64,
    pub e_kin_51: f64,
    pub kappa_cgs: f64,
    pub r0_rsun: f64,
    pub m_blue_msun: f64,
    pub v_blue_c: f64,
    pub kappa_blue_cgs: f64,
    pub m_red_msun: f64,
    pub v_red_c: f64,
    pub kappa_red_cgs: f64,
    pub log10_mbh_msun: f64,
    pub m_star_msun: f64,
    pub bh_spin: f64,
    pub description: String,
    pub citation: String,
}

impl TransientKind {
    pub fn preset_spec(self) -> TransientPresetSpec {
        match self {
            Self::SnIa => TransientPresetSpec {
                id: "sn_ia".into(),
                kind: Self::SnIa,
                label: "Type Ia Supernova (SN 2011fe-like, z = 0.05)".into(),
                tag: "Arnett 56Ni".into(),
                redshift: 0.05,
                distance_mpc: None,
                m_ej_msun: 1.40,
                m_ni_msun: 0.60,
                e_kin_51: 1.00,
                kappa_cgs: 0.13,
                r0_rsun: 0.01,
                m_blue_msun: 0.020,
                v_blue_c: 0.25,
                kappa_blue_cgs: 0.50,
                m_red_msun: 0.045,
                v_red_c: 0.12,
                kappa_red_cgs: 10.0,
                log10_mbh_msun: 6.4,
                m_star_msun: 1.0,
                bh_spin: 0.5,
                description: "Chandrasekhar-mass thermonuclear explosion powered by 0.60 M_sun of 56Ni -> 56Co -> 56Fe peaking at ~18 d.".into(),
                citation: "Arnett (1982); Nadyozhin (1994); Ivezic et al. (2019)".into(),
            },
            Self::SnIip => TransientPresetSpec {
                id: "sn_iip".into(),
                kind: Self::SnIip,
                label: "Type II-P Plateau SN (SN 1999em-like, z = 0.03)".into(),
                tag: "Popov H-Plateau".into(),
                redshift: 0.03,
                distance_mpc: None,
                m_ej_msun: 11.5,
                m_ni_msun: 0.055,
                e_kin_51: 1.00,
                kappa_cgs: 0.34,
                r0_rsun: 550.0,
                m_blue_msun: 0.020,
                v_blue_c: 0.25,
                kappa_blue_cgs: 0.50,
                m_red_msun: 0.045,
                v_red_c: 0.12,
                kappa_red_cgs: 10.0,
                log10_mbh_msun: 6.4,
                m_star_msun: 1.0,
                bh_spin: 0.5,
                description: "Red supergiant core-collapse explosion with a ~100-day hydrogen-recombination plateau transitioning onto the 56Co tail.".into(),
                citation: "Popov (1993); Kasen & Woosley (2009)".into(),
            },
            Self::SnIbc => TransientPresetSpec {
                id: "sn_ibc".into(),
                kind: Self::SnIbc,
                label: "Stripped-Envelope SN Ib/c (z = 0.05)".into(),
                tag: "Core-Collapse".into(),
                redshift: 0.05,
                distance_mpc: None,
                m_ej_msun: 3.50,
                m_ni_msun: 0.20,
                e_kin_51: 1.50,
                kappa_cgs: 0.07,
                r0_rsun: 2.0,
                m_blue_msun: 0.020,
                v_blue_c: 0.25,
                kappa_blue_cgs: 0.50,
                m_red_msun: 0.045,
                v_red_c: 0.12,
                kappa_red_cgs: 10.0,
                log10_mbh_msun: 6.4,
                m_star_msun: 1.0,
                bh_spin: 0.5,
                description: "Hydrogen-stripped Wolf-Rayet / binary core-collapse supernova with broader diffusion peak and lower 56Ni yield.".into(),
                citation: "Arnett (1982); Lyman et al. (2016)".into(),
            },
            Self::Kilonova => TransientPresetSpec {
                id: "kilonova".into(),
                kind: Self::Kilonova,
                label: "AT2017gfo / GW170817 r-Process Kilonova (40 Mpc)".into(),
                tag: "GW170817".into(),
                redshift: 0.0098,
                distance_mpc: Some(40.0),
                m_ej_msun: 0.065,
                m_ni_msun: 0.0,
                e_kin_51: 0.002,
                kappa_cgs: 0.50,
                r0_rsun: 0.0001,
                m_blue_msun: 0.020,
                v_blue_c: 0.25,
                kappa_blue_cgs: 0.50,
                m_red_msun: 0.045,
                v_red_c: 0.12,
                kappa_red_cgs: 10.0,
                log10_mbh_msun: 6.4,
                m_star_msun: 1.0,
                bh_spin: 0.5,
                description: "Binary neutron star merger ejecta combining lanthanide-poor blue (kappa = 0.5 cm^2/g) and lanthanide-rich red (kappa = 10 cm^2/g) r-process components.".into(),
                citation: "Metzger (2019); Villar et al. (2017); Cowperthwaite et al. (2017)".into(),
            },
            Self::Tde => TransientPresetSpec {
                id: "tde".into(),
                kind: Self::Tde,
                label: "SMBH Tidal Disruption Event (ASASSN-14li-like, z = 0.021)".into(),
                tag: "t^-5/3 TDE".into(),
                redshift: 0.0206,
                distance_mpc: None,
                m_ej_msun: 1.0,
                m_ni_msun: 0.0,
                e_kin_51: 1.0,
                kappa_cgs: 0.34,
                r0_rsun: 1.0,
                m_blue_msun: 0.020,
                v_blue_c: 0.25,
                kappa_blue_cgs: 0.50,
                m_red_msun: 0.045,
                v_red_c: 0.12,
                kappa_red_cgs: 10.0,
                log10_mbh_msun: 6.40,
                m_star_msun: 1.00,
                bh_spin: 0.50,
                description: "Solar-type star tidally shredded by a 2.5e6 M_sun SMBH outside the Hills horizon, powering a hot UV/optical t^-5/3 fallback flare.".into(),
                citation: "Hills (1975); Rees (1988); Kesden (2012); Gezari (2021)".into(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientLightcurveRequest {
    #[serde(default)]
    pub kind: TransientKind,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub distance_mpc: Option<f64>,
    // Supernova parameters
    #[serde(default)]
    pub m_ej_msun: Option<f64>,
    #[serde(default)]
    pub m_ni_msun: Option<f64>,
    #[serde(default)]
    pub e_kin_51: Option<f64>,
    #[serde(default)]
    pub kappa_cgs: Option<f64>,
    #[serde(default)]
    pub r0_rsun: Option<f64>,
    // Kilonova two-component parameters
    #[serde(default)]
    pub m_blue_msun: Option<f64>,
    #[serde(default)]
    pub v_blue_c: Option<f64>,
    #[serde(default)]
    pub kappa_blue_cgs: Option<f64>,
    #[serde(default)]
    pub m_red_msun: Option<f64>,
    #[serde(default)]
    pub v_red_c: Option<f64>,
    #[serde(default)]
    pub kappa_red_cgs: Option<f64>,
    // TDE parameters
    #[serde(default)]
    pub log10_mbh_msun: Option<f64>,
    #[serde(default)]
    pub m_star_msun: Option<f64>,
    #[serde(default)]
    pub bh_spin: Option<f64>,
    #[serde(default)]
    pub tde_efficiency: Option<f64>,
    #[serde(default)]
    pub n_points: Option<usize>,
}

impl Default for TransientLightcurveRequest {
    fn default() -> Self {
        Self {
            kind: TransientKind::SnIa,
            redshift: None,
            distance_mpc: None,
            m_ej_msun: None,
            m_ni_msun: None,
            e_kin_51: None,
            kappa_cgs: None,
            r0_rsun: None,
            m_blue_msun: None,
            v_blue_c: None,
            kappa_blue_cgs: None,
            m_red_msun: None,
            v_red_c: None,
            kappa_red_cgs: None,
            log10_mbh_msun: None,
            m_star_msun: None,
            bh_spin: None,
            tde_efficiency: None,
            n_points: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LightcurvePoint {
    pub time_days: f64,
    pub l_bol_erg_s: f64,
    pub l_input_erg_s: f64,
    pub l_blue_erg_s: f64,
    pub l_red_erg_s: f64,
    pub t_eff_k: f64,
    pub r_ph_cm: f64,
    pub m_bol_abs: f64,
    pub mag_u: f64,
    pub mag_g: f64,
    pub mag_r: f64,
    pub mag_i: f64,
    pub mag_z: f64,
    pub mag_y: f64,
    pub mag_ks: f64,
    pub color_g_minus_r: f64,
    pub color_g_minus_ks: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KilonovaDiagnostics {
    pub m_blue_msun: f64,
    pub v_blue_c: f64,
    pub kappa_blue_cgs: f64,
    pub tau_diff_blue_days: f64,
    pub m_red_msun: f64,
    pub v_red_c: f64,
    pub kappa_red_cgs: f64,
    pub tau_diff_red_days: f64,
    pub peak_r_mag_40mpc: f64,
    pub peak_r_time_days: f64,
    pub color_g_ks_1d: f64,
    pub color_g_ks_5d: f64,
    pub delta_g_ks_1_to_5d: f64,
    pub at2017gfo_chi2_red: f64,
    pub f_th_1d: f64,
    pub f_th_7d: f64,
    pub eps_r_1d_cgs: f64,
    pub ejecta_total_msun: f64,
    pub curve_40mpc: Vec<LightcurvePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TdeDiagnostics {
    pub m_bh_msun: f64,
    pub log10_mbh_msun: f64,
    pub m_star_msun: f64,
    pub r_star_rsun: f64,
    pub bh_spin: f64,
    pub r_tidal_cm: f64,
    pub r_schw_cm: f64,
    pub r_tidal_over_r_schw: f64,
    pub m_hills_schw_msun: f64,
    pub m_hills_kerr_msun: f64,
    pub is_direct_capture_schw: bool,
    pub is_direct_capture_kerr: bool,
    pub t_fallback_days: f64,
    pub mdot_peak_msun_yr: f64,
    pub mdot_edd_msun_yr: f64,
    pub eddington_ratio_peak: f64,
    pub l_edd_erg_s: f64,
    pub l_fb_peak_erg_s: f64,
    pub l_capped_peak_erg_s: f64,
    pub t_bb_k: f64,
    pub fallback_curve: Vec<TdeFallbackPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TdeFallbackPoint {
    pub time_days: f64,
    pub l_fallback_erg_s: f64,
    pub l_eddington_capped_erg_s: f64,
    pub l_edd_erg_s: f64,
    pub mdot_msun_yr: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientLightcurveResult {
    pub kind: TransientKind,
    pub kind_id: String,
    pub label: String,
    pub redshift: f64,
    pub distance_mpc: f64,
    pub distance_modulus: f64,
    pub m_ej_msun: f64,
    pub m_ni_msun: f64,
    pub e_kin_51: f64,
    pub kappa_cgs: f64,
    pub r0_rsun: f64,
    pub v_ej_kms: f64,
    pub tau_diff_days: f64,
    pub t_gamma_days: f64,
    pub plateau_days: Option<f64>,
    pub t_peak_days: f64,
    pub l_peak_erg_s: f64,
    pub l_rad_at_peak_erg_s: f64,
    pub m_bol_peak_abs: f64,
    pub peak_mag_g: f64,
    pub peak_mag_r: f64,
    pub peak_mag_i: f64,
    pub lsst_detectable_days_r: f64,
    pub ztf_detectable_days_r: f64,
    pub lsst_horizon_z_r: f64,
    pub lsst_horizon_mpc_r: f64,
    pub lightcurve: Vec<LightcurvePoint>,
    pub kilonova: KilonovaDiagnostics,
    pub tde: TdeDiagnostics,
    pub elapsed_ms: f64,
}

// ============================================================================
// Core Physics 1: Arnett (1982) & Popov (1993) Supernova Light Curves
// ============================================================================

/// Exact Bateman radioactive decay luminosity $L_{\rm rad}(t)$ [erg/s] for $^{56}\mathrm{Ni}\to{}^{56}\mathrm{Co}\to{}^{56}\mathrm{Fe}$.
#[inline]
pub fn radioactive_ni56_co56_lum_erg_s(t_days: f64, m_ni_msun: f64) -> f64 {
    if m_ni_msun <= 0.0 {
        return 0.0;
    }
    let t = t_days.max(0.0);
    let e_ni = (-t * INV_TAU_NI56_DAYS).exp();
    let e_co = (-t * INV_TAU_CO56_DAYS).exp();
    let eps_tot = EPS_NI56_CGS * e_ni + EPS_CO56_SCALED_CGS * (e_co - e_ni);
    (m_ni_msun * MSUN_G * eps_tot).max(0.0)
}

/// Stable Arnett (1982) radiative diffusion integral:
/// $L_{\rm diff}(t) = \int_0^t \frac{2 t'}{\tau_m^2} \exp\left(-\frac{t^2 - t'^2}{\tau_m^2}\right) L_{\rm heat}(t')\,dt'$.
///
/// Uses $t' = t w^2$ ($w \in [0, 1]$) for $t \le 3\tau_m$ so integrable power-law heating
/// ($L_{\rm heat} \propto t'^{-1.3}$ in $r$-process kilonovae) vanishes smoothly at $w = 0$,
/// and integrates over the active late-time support $[t_{\rm lo}, t]$ for $t > 3\tau_m$ with
/// Precomputed 96-panel Simpson nodes for the Arnett substitution `t' = t * w^2`:
/// `(w^2, simpson_weight * w^3, w^4 - 1.0)` for `i = 1..=96`.
const ARNETT_N: usize = 96;
const ARNETT_W_TABLE: [(f64, f64, f64); ARNETT_N] = {
    let mut table = [(0.0, 0.0, 0.0); ARNETT_N];
    let h = 1.0 / (ARNETT_N as f64);
    let mut idx = 0;
    while idx < ARNETT_N {
        let i = idx + 1;
        let w = (i as f64) * h;
        let w2 = w * w;
        let w3 = w2 * w;
        let w4_m1 = w2 * w2 - 1.0;
        let weight = if i == ARNETT_N {
            1.0
        } else if i & 1 == 1 {
            4.0
        } else {
            2.0
        };
        table[idx] = (w2, weight * w3, w4_m1);
        idx += 1;
    }
    table
};

/// Exact Arnett (1982) radiative diffusion convolution integral with `u = t' / tau_m`
/// and numerically stable `exp(-(t^2 - t'^2) / tau_m^2)` factoring so there is
/// zero overflow at arbitrarily late times.
pub fn arnett_diffusion_lum_erg_s<F>(t_days: f64, tau_m_days: f64, heat_fn: F) -> f64
where
    F: Fn(f64) -> f64,
{
    if t_days <= 0.0 || tau_m_days <= 0.0 {
        return 0.0;
    }
    let tau2 = tau_m_days * tau_m_days;
    let inv_tau2 = 1.0 / tau2;
    let t2 = t_days * t_days;

    if t_days <= 3.0 * tau_m_days {
        // Substitute t' = t * w^2, dt' = 2 * t * w dw => (2 t' / tau_m^2) dt' = (4 t^2 / tau_m^2) w^3 dw
        // At w = 0, w^3 * (t w^2)^(-1.3) ~ w^0.4 -> 0 smoothly!
        const H: f64 = 1.0 / (ARNETT_N as f64);
        let t2_inv_tau2 = t2 * inv_tau2;
        let coeff = (4.0 * t2_inv_tau2) * (H / 3.0);
        let mut s = 0.0;
        for &(w2, w3_wt, w4_m1) in &ARNETT_W_TABLE {
            s += w3_wt * (t2_inv_tau2 * w4_m1).exp() * heat_fn(t_days * w2);
        }
        (s * coeff).max(0.0)
    } else {
        // Only t' where (t^2 - t'^2)/tau_m^2 <= 36 contributes (e^-36 < 2.3e-16)
        let t_lo = (t2 - 36.0 * tau2).max(0.0).sqrt();
        const N: usize = ARNETT_N;
        let h = (t_days - t_lo) * (1.0 / (N as f64));
        let coeff = (2.0 * inv_tau2) * (h / 3.0);
        let eval_term = |tp: f64| -> f64 {
            if tp <= 0.0 {
                return 0.0;
            }
            tp * ((tp * tp - t2) * inv_tau2).exp() * heat_fn(tp)
        };
        let mut s_end = eval_term(t_lo) + eval_term(t_days);
        let mut s_odd = 0.0;
        let mut s_even = 0.0;
        let mut i = 1usize;
        while i < N {
            s_odd += eval_term(t_lo + (i as f64) * h);
            if i + 1 < N {
                s_even += eval_term(t_lo + ((i + 1) as f64) * h);
            }
            i += 2;
        }
        s_end += 4.0 * s_odd + 2.0 * s_even;
        (s_end * coeff).max(0.0)
    }
}

/// Arnett diffusion timescale $\tau_m$ [days].
pub fn arnett_tau_m_days(m_ej_msun: f64, v_ej_cms: f64, kappa_cgs: f64) -> f64 {
    let m_g = m_ej_msun.max(1e-4) * MSUN_G;
    let v = v_ej_cms.max(1e7);
    let k = kappa_cgs.max(0.01);
    let tau_s = ((2.0 * k * m_g) / (ARNETT_BETA * C_CGS * v)).sqrt();
    tau_s / DAY_S
}

/// Gamma-ray leakage timescale $t_\gamma$ [days] (Cappellaro+97; Khatami & Kasen 2019).
pub fn gamma_ray_trapping_days(m_ej_msun: f64, v_ej_cms: f64) -> f64 {
    let m_g = m_ej_msun.max(1e-4) * MSUN_G;
    let v = v_ej_cms.max(1e7);
    let t_s = ((3.0 * KAPPA_GAMMA_CGS * m_g) / (4.0 * PI * v * v)).sqrt();
    t_s / DAY_S
}

/// Popov (1993) + Kasen & Woosley (2009) SN II-P plateau luminosity [erg/s] and duration [days].
pub fn popov_sn_iip_plateau(
    e_kin_51: f64,
    m_ej_msun: f64,
    r0_rsun: f64,
    kappa_cgs: f64,
    m_ni_msun: f64,
) -> (f64, f64) {
    let e = e_kin_51.clamp(0.1, 20.0);
    let m10 = (m_ej_msun.clamp(3.0, 40.0)) * 0.1;
    let r500 = (r0_rsun.clamp(50.0, 2000.0)) * (1.0 / 500.0);
    let k34 = (kappa_cgs.clamp(0.1, 0.6)) * (1.0 / 0.34);
    let t_ion_ratio: f64 = 5500.0 / 5040.0;

    let e_1_6 = e.cbrt().sqrt();
    let e_sqrt = e.sqrt();
    let m10_sqrt = m10.sqrt();
    let r500_1_6 = r500.cbrt().sqrt();
    let r500_1_3 = r500_1_6 * r500_1_6;
    let k34_1_6 = k34.cbrt().sqrt();
    let k34_1_3 = k34_1_6 * k34_1_6;
    let t_ion_2_3 = {
        let c = t_ion_ratio.cbrt();
        c * c
    };

    // e^(5/6) = e / e^(1/6), r500^(2/3) = (r500^(1/3))^2, t_ion^(4/3) = (t_ion^(2/3))^2
    let l_p = 1.64e42
        * (e / e_1_6)
        * (1.0 / m10_sqrt)
        * (r500_1_3 * r500_1_3)
        * (1.0 / k34_1_3)
        * (t_ion_2_3 * t_ion_2_3);

    let t_p0 = 99.0 * (1.0 / e_1_6) * m10_sqrt * r500_1_6 * k34_1_6 * (1.0 / t_ion_2_3);

    // Kasen & Woosley (2009) 56Ni heating extension of recombination plateau
    let ni_boost = (1.0
        + 0.35 * (m_ni_msun.max(0.0) * (1.0 / 0.06)) * (m10_sqrt / (e_sqrt * r500)))
        .cbrt()
        .sqrt();
    (l_p, t_p0 * ni_boost)
}

// ============================================================================
// Core Physics 2: Metzger (2019) Two-Component r-Process Kilonova
// ============================================================================

/// Korobkin et al. (2012) / Metzger (2019) specific $r$-process radioactive heating rate [erg g^-1 s^-1].
#[inline]
pub fn kilonova_r_process_eps_cgs(t_days: f64) -> f64 {
    let t_s = (t_days * DAY_S).max(1.0);
    let arg = (t_s - 1.3) * (1.0 / 0.11);
    let bracket = (0.5 - arg.atan() * INV_PI).max(1e-18);
    4.0e18 * bracket.powf(1.3)
}

#[derive(Clone, Copy)]
struct KilonovaThermalCoeffs {
    a: f64,
    two_b: f64,
}

impl KilonovaThermalCoeffs {
    #[inline]
    fn new(m_ej_msun: f64, v_c: f64) -> Self {
        let inv_v = 0.1 / v_c.max(0.03);
        let density_scale = ((m_ej_msun * 100.0).clamp(0.2, 20.0)) * (inv_v * inv_v);
        let a = 0.56 / density_scale.sqrt().sqrt();
        let b = 0.17 / density_scale.powf(0.35);
        Self { a, two_b: 2.0 * b }
    }

    #[inline]
    fn eval(self, t_days: f64) -> f64 {
        let t = t_days.max(0.02);
        let x = self.two_b * t.powf(0.74);
        let term = if x < 1e-6 { 1.0 } else { x.ln_1p() / x };
        (0.36 * ((-self.a * t).exp() + term)).clamp(0.04, 0.85)
    }
}

/// Barnes et al. (2016) / Metzger (2019) thermalization efficiency $f_{\rm th}(t)$.
#[inline]
pub fn kilonova_thermalization_eff(t_days: f64, m_ej_msun: f64, v_c: f64) -> f64 {
    KilonovaThermalCoeffs::new(m_ej_msun, v_c).eval(t_days)
}

#[inline]
fn kilonova_component_state_cached(
    t_days: f64,
    v_cms: f64,
    tau_m_days: f64,
    m_g: f64,
    th: KilonovaThermalCoeffs,
    t_lo: f64,
) -> (f64, f64, f64) {
    let l_bol = m_g
        * arnett_diffusion_lum_erg_s(t_days, tau_m_days, |tp| {
            kilonova_r_process_eps_cgs(tp) * th.eval(tp)
        });
    let r_exp = v_cms * (t_days.max(0.02) * DAY_S);
    let t_exp = if l_bol > 0.0 && r_exp > 0.0 {
        (l_bol * INV_FOUR_PI_SIGMA_SB / (r_exp * r_exp)).sqrt().sqrt()
    } else {
        t_lo
    };
    let t_eff = if t_exp.is_finite() {
        t_exp.clamp(t_lo, 3.5e4)
    } else {
        t_lo
    };
    let r_ph = if l_bol > 0.0 {
        let t2 = t_eff * t_eff;
        (l_bol * INV_FOUR_PI_SIGMA_SB / (t2 * t2)).sqrt()
    } else {
        r_exp
    };
    (l_bol, t_eff, r_ph)
}

/// Single-component Metzger (2019) kilonova diffusion luminosity [erg/s], photospheric temperature [K],
/// and radius [cm] at time `t_days`.
pub fn kilonova_component_state(
    t_days: f64,
    m_ej_msun: f64,
    v_c: f64,
    kappa_cgs: f64,
    t_floor_k: f64,
) -> (f64, f64, f64) {
    let v_cms = v_c.clamp(0.03, 0.55) * C_CGS;
    let tau_m_days = arnett_tau_m_days(m_ej_msun, v_cms, kappa_cgs);
    let m_g = m_ej_msun.max(1e-4) * MSUN_G;
    let th = KilonovaThermalCoeffs::new(m_ej_msun, v_c);
    let t_lo = if t_floor_k.is_finite() {
        t_floor_k.clamp(100.0, 3.5e4)
    } else {
        1500.0
    };
    kilonova_component_state_cached(t_days, v_cms, tau_m_days, m_g, th, t_lo)
}

// ============================================================================
// Core Physics 3: Tidal Disruption Events (TDEs) & Hills Mass
// ============================================================================

/// Main-sequence stellar mass-radius relation $R_\star(M_\star)$ in $R_\odot$ (Kippenhahn & Weigert).
#[inline]
pub fn main_sequence_radius_rsun(m_star_msun: f64) -> f64 {
    let m = m_star_msun.clamp(0.08, 60.0);
    if m <= 1.0 {
        m.powf(0.80)
    } else {
        m.powf(0.57)
    }
}

/// Exact Newtonian tidal disruption radius $R_t = R_\star (M_{\rm BH}/M_\star)^{1/3}$ [cm].
#[inline]
pub fn tde_tidal_radius_cm(m_bh_msun: f64, m_star_msun: f64, r_star_rsun: f64) -> f64 {
    (r_star_rsun * RSUN_CM) * (m_bh_msun.max(10.0) / m_star_msun.max(0.05)).cbrt()
}

/// Exact Schwarzschild radius $R_s = 2 G M_{\rm BH} / c^2$ [cm].
#[inline]
pub fn schwarzschild_radius_cm(m_bh_msun: f64) -> f64 {
    2.0 * G_CGS * (m_bh_msun.max(1.0) * MSUN_G) / (C_CGS * C_CGS)
}

/// Exact Schwarzschild Hills mass where $R_t = R_s$ [$M_\odot$].
///
/// For $M_\star = 1\,M_\odot$, $R_\star = 1\,R_\odot$: $M_{\rm Hills} = 1.143\times 10^8\,M_\odot$.
pub fn tde_hills_mass_schwarzschild_msun(m_star_msun: f64, r_star_rsun: f64) -> f64 {
    const R_S_SUN: f64 = 2.0 * G_CGS * MSUN_G / (C_CGS * C_CGS);
    let ratio = (r_star_rsun * RSUN_CM) / (R_S_SUN * m_star_msun.max(0.05).cbrt());
    ratio * ratio.sqrt()
}

/// Relativistic Kerr prograde Hills capture mass $M_{\rm Hills}(R_\star, M_\star, a_\star)$ [$M_\odot$].
///
/// Reduces smoothly to the exact $R_t = R_s$ Schwarzschild Hills mass at $a_\star = 0$, and rises
/// to $\sim 7 \times 10^8\,M_\odot$ at maximal prograde spin $a_\star = 0.998$ (Kesden 2012).
pub fn tde_hills_mass_kerr_msun(m_star_msun: f64, r_star_rsun: f64, bh_spin: f64) -> f64 {
    let a = bh_spin.clamp(0.0, 0.998);
    let m_schw = tde_hills_mass_schwarzschild_msun(m_star_msun, r_star_rsun);
    // Horizon radius factor r_+(a) / R_s = (1 + sqrt(1 - a^2)) / 2
    // plus prograde Kerr tidal tensor enhancement (Kesden 2012, Fig. 4)
    let r_plus_over_rs = 0.5 * (1.0 + (1.0 - a * a).sqrt());
    let tidal_tensor_boost = 1.0 + 1.28 * a * a;
    m_schw * tidal_tensor_boost / (r_plus_over_rs * r_plus_over_rs.sqrt())
}

/// Fallback timescale $t_{\rm fb}$ [days] for the most tightly bound stellar debris (Rees 1988).
pub fn tde_fallback_time_days(m_bh_msun: f64, m_star_msun: f64, r_star_rsun: f64) -> f64 {
    let r_cm = r_star_rsun * RSUN_CM;
    let m_g = m_star_msun.max(0.05) * MSUN_G;
    let t_dyn_s = (r_cm.powi(3) / (G_CGS * m_g)).sqrt();
    let t_fb_s = (PI / 2.0_f64.sqrt()) * t_dyn_s * (m_bh_msun.max(10.0) / m_star_msun.max(0.05)).sqrt();
    t_fb_s / DAY_S
}

/// Peak fallback accretion rate $\dot{M}_{\rm peak} = M_\star / (3 t_{\rm fb})$ [$M_\odot\,\mathrm{yr}^{-1}$].
pub fn tde_mdot_peak_msun_yr(m_bh_msun: f64, m_star_msun: f64, r_star_rsun: f64) -> f64 {
    let t_fb_yr = tde_fallback_time_days(m_bh_msun, m_star_msun, r_star_rsun) / 365.25;
    (m_star_msun / (3.0 * t_fb_yr)).max(0.0)
}

/// Evaluate complete TDE diagnostics and fallback luminosity curve.
pub fn compute_tde_diagnostics(
    log10_mbh_msun: f64,
    m_star_msun: f64,
    bh_spin: f64,
    efficiency: f64,
) -> TdeDiagnostics {
    let log_m = log10_mbh_msun.clamp(4.5, 9.5);
    let m_bh = 10.0_f64.powf(log_m);
    let m_star = m_star_msun.clamp(0.1, 20.0);
    let r_star = main_sequence_radius_rsun(m_star);
    let a = bh_spin.clamp(0.0, 0.998);
    let eta = efficiency.clamp(0.01, 0.30);

    let r_tidal_cm = tde_tidal_radius_cm(m_bh, m_star, r_star);
    let r_schw_cm = schwarzschild_radius_cm(m_bh);
    let m_hills_schw = tde_hills_mass_schwarzschild_msun(m_star, r_star);
    let m_hills_kerr = tde_hills_mass_kerr_msun(m_star, r_star, a);
    let is_direct_capture_schw = r_tidal_cm <= r_schw_cm;
    let is_direct_capture_kerr = m_bh >= m_hills_kerr;

    let t_fb_days = tde_fallback_time_days(m_bh, m_star, r_star);
    let mdot_peak = tde_mdot_peak_msun_yr(m_bh, m_star, r_star);
    let l_edd = TRANSIENT_L_EDD_PER_MSUN_CGS * m_bh;
    let mdot_edd = (l_edd / (eta * C_CGS * C_CGS)) * (YR_S / MSUN_G);
    let edd_ratio = mdot_peak / mdot_edd.max(1e-12);

    let l_fb_peak = if is_direct_capture_kerr {
        0.0
    } else {
        eta * (mdot_peak * MSUN_G / YR_S) * C_CGS * C_CGS
    };
    let l_capped_peak = if l_fb_peak <= 0.0 {
        0.0
    } else if l_fb_peak > l_edd {
        l_edd * (1.0 + (l_fb_peak / l_edd).ln())
    } else {
        l_fb_peak
    };

    // Reprocessing photosphere temperature (Gezari 2021 ARA&A: ~2.0-4.0e4 K scaling gently with M_BH^-1/4)
    let t_bb_k = (2.8e4 * (m_bh / 1.0e6).powf(-0.18)).clamp(1.2e4, 5.5e4);

    let mut fallback_curve = Vec::with_capacity(90);
    let t_min = (0.15 * t_fb_days).max(1.0);
    let t_max = (18.0 * t_fb_days).max(365.0);
    let t_step = (t_max / t_min).powf(1.0 / 89.0);
    let inv_t_fb = 1.0 / t_fb_days;
    let inv_l_edd = 1.0 / l_edd;
    let mdot_to_l_fb = if is_direct_capture_kerr {
        0.0
    } else {
        eta * (MSUN_G / YR_S) * C_CGS * C_CGS
    };
    let mut t_d = t_min;
    for _ in 0..90 {
        let u = t_d * inv_t_fb;
        let shape = if u < 1.0 {
            u.powf(2.2) * (1.1 * (1.0 - u * u)).exp().min(1.0)
        } else {
            let u_cbrt = u.cbrt();
            1.0 / (u * u_cbrt * u_cbrt)
        };
        let mdot_t = mdot_peak * shape;
        let l_fb = mdot_t * mdot_to_l_fb;
        let l_cap = if l_fb <= 0.0 {
            0.0
        } else if l_fb > l_edd {
            l_edd * (1.0 + (l_fb * inv_l_edd).ln())
        } else {
            l_fb
        };
        fallback_curve.push(TdeFallbackPoint {
            time_days: t_d,
            l_fallback_erg_s: l_fb,
            l_eddington_capped_erg_s: l_cap,
            l_edd_erg_s: l_edd,
            mdot_msun_yr: mdot_t,
        });
        t_d *= t_step;
    }

    TdeDiagnostics {
        m_bh_msun: m_bh,
        log10_mbh_msun: log_m,
        m_star_msun: m_star,
        r_star_rsun: r_star,
        bh_spin: a,
        r_tidal_cm,
        r_schw_cm,
        r_tidal_over_r_schw: r_tidal_cm / r_schw_cm.max(1.0),
        m_hills_schw_msun: m_hills_schw,
        m_hills_kerr_msun: m_hills_kerr,
        is_direct_capture_schw,
        is_direct_capture_kerr,
        t_fallback_days: t_fb_days,
        mdot_peak_msun_yr: mdot_peak,
        mdot_edd_msun_yr: mdot_edd,
        eddington_ratio_peak: edd_ratio,
        l_edd_erg_s: l_edd,
        l_fb_peak_erg_s: l_fb_peak,
        l_capped_peak_erg_s: l_capped_peak,
        t_bb_k,
        fallback_curve,
    }
}

// ============================================================================
// Unified Multiband Light Curve Synthesizer (Tab 1 + Tab 2 + Tab 3)
// ============================================================================

struct KilonovaParams {
    m_blue: f64,
    v_blue: f64,
    k_blue: f64,
    m_red: f64,
    v_red: f64,
    k_red: f64,
}

fn evaluate_kilonova_curve(
    p: &KilonovaParams,
    z: f64,
    d_l_mpc: f64,
    times_days: &[f64],
) -> Vec<LightcurvePoint> {
    let mut pts = Vec::with_capacity(times_days.len());

    // Hoist per-component parameters & thermalization coefficients across all epochs & 96-pt quadratures
    let v_b_cms = p.v_blue.clamp(0.03, 0.55) * C_CGS;
    let tau_b = arnett_tau_m_days(p.m_blue, v_b_cms, p.k_blue);
    let m_b_g = p.m_blue.max(1e-4) * MSUN_G;
    let th_b = KilonovaThermalCoeffs::new(p.m_blue, p.v_blue);

    let v_r_cms = p.v_red.clamp(0.03, 0.55) * C_CGS;
    let tau_r = arnett_tau_m_days(p.m_red, v_r_cms, p.k_red);
    let m_r_g = p.m_red.max(1e-4) * MSUN_G;
    let th_r = KilonovaThermalCoeffs::new(p.m_red, p.v_red);

    let m_b_in_g = p.m_blue * MSUN_G;
    let m_r_in_g = p.m_red * MSUN_G;
    let nu_rest = band_rest_frequencies_hz(z);
    let d_l_cm = d_l_mpc * MPC_CM;
    let one_plus_z_pi_over_dl2 = if d_l_mpc > 0.0 {
        (1.0 + z) * PI / (d_l_cm * d_l_cm)
    } else {
        0.0
    };

    for &t_d in times_days {
        let (l_b, t_b, r_b) =
            kilonova_component_state_cached(t_d, v_b_cms, tau_b, m_b_g, th_b, 3500.0);
        let (l_r, t_r, r_r) =
            kilonova_component_state_cached(t_d, v_r_cms, tau_r, m_r_g, th_r, 2100.0);
        let l_tot = l_b + l_r;
        let l_in = (m_b_in_g * th_b.eval(t_d) + m_r_in_g * th_r.eval(t_d))
            * kilonova_r_process_eps_cgs(t_d);
        let t_eff = if l_tot > 0.0 {
            (l_b * t_b + l_r * t_r) / l_tot
        } else {
            2500.0
        };
        let r_ph = (r_b * r_b + r_r * r_r).sqrt();

        let geom_b = bb_geom_prefactor(l_b, t_b, one_plus_z_pi_over_dl2);
        let geom_r = bb_geom_prefactor(l_r, t_r, one_plus_z_pi_over_dl2);
        let h_kt_b = if geom_b > 0.0 { H_OVER_K_CGS / t_b } else { 0.0 };
        let h_kt_r = if geom_r > 0.0 { H_OVER_K_CGS / t_r } else { 0.0 };

        let mut mags = [38.0_f64; 7];
        for k in 0..7 {
            let nu = nu_rest[k];
            let f_b = if geom_b > 0.0 {
                geom_b * planck_b_nu_inv_t(nu, h_kt_b)
            } else {
                0.0
            };
            let f_r = if geom_r > 0.0 {
                geom_r * planck_b_nu_inv_t(nu, h_kt_r)
            } else {
                0.0
            };
            mags[k] = fnu_to_ab_mag_capped(f_b + f_r);
        }
        let m_bol_abs = if l_tot > 0.0 {
            4.74 - 2.5 * (l_tot * INV_L_SUN_BOL_CGS).log10()
        } else {
            10.0
        };

        pts.push(LightcurvePoint {
            time_days: t_d,
            l_bol_erg_s: l_tot,
            l_input_erg_s: l_in,
            l_blue_erg_s: l_b,
            l_red_erg_s: l_r,
            t_eff_k: t_eff,
            r_ph_cm: r_ph,
            m_bol_abs,
            mag_u: mags[0],
            mag_g: mags[1],
            mag_r: mags[2],
            mag_i: mags[3],
            mag_z: mags[4],
            mag_y: mags[5],
            mag_ks: mags[6],
            color_g_minus_r: mags[1] - mags[2],
            color_g_minus_ks: mags[1] - mags[6],
        });
    }
    pts
}

fn interpolate_kilonova_mag(curve: &[LightcurvePoint], t_days: f64, band: &str) -> f64 {
    if curve.is_empty() {
        return 30.0;
    }
    let get_m = |p: &LightcurvePoint| -> f64 {
        match band {
            "u" => p.mag_u,
            "g" => p.mag_g,
            "r" => p.mag_r,
            "i" => p.mag_i,
            "z" => p.mag_z,
            "y" => p.mag_y,
            "Ks" => p.mag_ks,
            _ => p.mag_r,
        }
    };
    if t_days <= curve[0].time_days {
        return get_m(&curve[0]);
    }
    let idx = curve.partition_point(|p| p.time_days < t_days);
    if idx == 0 {
        return get_m(&curve[0]);
    }
    if idx >= curve.len() {
        return get_m(&curve[curve.len() - 1]);
    }
    let p0 = &curve[idx - 1];
    let p1 = &curve[idx];
    let frac = (t_days - p0.time_days) / (p1.time_days - p0.time_days).max(1e-9);
    get_m(p0) + frac * (get_m(p1) - get_m(p0))
}

/// Compute complete kilonova diagnostics at $D = 40\ \mathrm{Mpc}$ including $\chi^2_\nu$ vs AT2017gfo.
pub fn compute_kilonova_diagnostics(
    m_blue_msun: f64,
    v_blue_c: f64,
    kappa_blue_cgs: f64,
    m_red_msun: f64,
    v_red_c: f64,
    kappa_red_cgs: f64,
) -> KilonovaDiagnostics {
    let mb = m_blue_msun.clamp(0.001, 0.12);
    let vb = v_blue_c.clamp(0.05, 0.45);
    let kb = kappa_blue_cgs.clamp(0.1, 3.0);
    let mr = m_red_msun.clamp(0.001, 0.20);
    let vr = v_red_c.clamp(0.03, 0.35);
    let kr = kappa_red_cgs.clamp(1.0, 30.0);

    let tau_blue = arnett_tau_m_days(mb, vb * C_CGS, kb);
    let tau_red = arnett_tau_m_days(mr, vr * C_CGS, kr);

    let mut times = Vec::with_capacity(96);
    let kn_t_step = (20.0 / 0.25_f64).powf(1.0 / 95.0);
    let mut t_cur = 0.25_f64;
    for _ in 0..96 {
        times.push(t_cur);
        t_cur *= kn_t_step;
    }
    let kn_params = KilonovaParams {
        m_blue: mb,
        v_blue: vb,
        k_blue: kb,
        m_red: mr,
        v_red: vr,
        k_red: kr,
    };
    let curve_40mpc = evaluate_kilonova_curve(&kn_params, 0.0098, 40.0, &times);

    let mut peak_r_mag = 38.0_f64;
    let mut peak_r_time = 1.0_f64;
    for p in &curve_40mpc {
        if p.mag_r < peak_r_mag {
            peak_r_mag = p.mag_r;
            peak_r_time = p.time_days;
        }
    }

    let g_1d = interpolate_kilonova_mag(&curve_40mpc, 1.0, "g");
    let ks_1d = interpolate_kilonova_mag(&curve_40mpc, 1.0, "Ks");
    let g_5d = interpolate_kilonova_mag(&curve_40mpc, 5.0, "g");
    let ks_5d = interpolate_kilonova_mag(&curve_40mpc, 5.0, "Ks");
    let color_1d = g_1d - ks_1d;
    let color_5d = g_5d - ks_5d;

    let obs = builtin_at2017gfo_photometry();
    let mut chi2 = 0.0;
    for pt in &obs {
        let m_mod = interpolate_kilonova_mag(&curve_40mpc, pt.time_days, &pt.band);
        // Include 0.35 mag systematic blackbody line-blanketing floor
        let sig = (pt.mag_err * pt.mag_err + 0.35 * 0.35).sqrt();
        let d = (m_mod - pt.mag_ab) / sig;
        chi2 += d * d;
    }
    let dof = (obs.len() as f64 - 4.0).max(1.0);

    KilonovaDiagnostics {
        m_blue_msun: mb,
        v_blue_c: vb,
        kappa_blue_cgs: kb,
        tau_diff_blue_days: tau_blue,
        m_red_msun: mr,
        v_red_c: vr,
        kappa_red_cgs: kr,
        tau_diff_red_days: tau_red,
        peak_r_mag_40mpc: peak_r_mag,
        peak_r_time_days: peak_r_time,
        color_g_ks_1d: color_1d,
        color_g_ks_5d: color_5d,
        delta_g_ks_1_to_5d: color_5d - color_1d,
        at2017gfo_chi2_red: chi2 / dof,
        f_th_1d: kilonova_thermalization_eff(1.0, mr, vr),
        f_th_7d: kilonova_thermalization_eff(7.0, mr, vr),
        eps_r_1d_cgs: kilonova_r_process_eps_cgs(1.0),
        ejecta_total_msun: mb + mr,
        curve_40mpc,
    }
}

/// Compute Rubin LSST $r$-band 5-sigma detection horizon ($z_{\max}$, $D_{L,\max}$ Mpc) via bisection.
fn compute_lsst_r_horizon(l_peak_erg_s: f64, t_eff_peak_k: f64) -> (f64, f64) {
    let m_lim = 24.4; // Rubin LSST single-visit r-band 5-sigma depth
    if l_peak_erg_s <= 0.0 || t_eff_peak_k <= 100.0 {
        return (0.001, 4.4);
    }
    let t2 = t_eff_peak_k * t_eff_peak_k;
    let pi_r_ph_sq_over_mpc2 =
        PI * (l_peak_erg_s * INV_FOUR_PI_SIGMA_SB / (t2 * t2)) / (MPC_CM * MPC_CM);
    let h_over_kt = H_OVER_K_CGS / t_eff_peak_k;
    const NU_R_OBS_HZ: f64 = C_CGS / (6223.0 * 1.0e-8);
    let mag_at_z = |z: f64| -> f64 {
        let dl = transient_luminosity_distance_mpc(z);
        if dl <= 0.0 {
            return 38.0;
        }
        let one_plus_z = 1.0 + z;
        let b_nu = planck_b_nu_inv_t(NU_R_OBS_HZ * one_plus_z, h_over_kt);
        let f_nu = one_plus_z * b_nu * pi_r_ph_sq_over_mpc2 / (dl * dl);
        fnu_to_ab_mag_capped(f_nu)
    };
    let mut lo = 0.0005_f64;
    let mut hi = 4.0_f64;
    if mag_at_z(lo) > m_lim {
        return (lo, transient_luminosity_distance_mpc(lo));
    }
    if mag_at_z(hi) < m_lim {
        return (hi, transient_luminosity_distance_mpc(hi));
    }
    for _ in 0..36 {
        let mid = 0.5 * (lo + hi);
        if mag_at_z(mid) <= m_lim {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let z_max = 0.5 * (lo + hi);
    (z_max, transient_luminosity_distance_mpc(z_max))
}

/// Primary unified entry point for `POST /api/transients/lightcurve`.
pub fn compute_transient_lightcurve(req: &TransientLightcurveRequest) -> TransientLightcurveResult {
    let t0 = Instant::now();
    let spec = req.kind.preset_spec();

    let z = req
        .redshift
        .filter(|v| v.is_finite())
        .unwrap_or(spec.redshift)
        .clamp(0.0005, 5.0);
    let d_l_mpc = req
        .distance_mpc
        .or(spec.distance_mpc)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| transient_luminosity_distance_mpc(z))
        .clamp(0.01, 1.0e6);
    let distance_modulus = 5.0 * (d_l_mpc.log10() + 5.0);

    let m_ej = req
        .m_ej_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_ej_msun)
        .clamp(0.01, 40.0);
    let m_ni = req
        .m_ni_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_ni_msun)
        .clamp(0.0, 5.0);
    let e_51 = req
        .e_kin_51
        .filter(|v| v.is_finite())
        .unwrap_or(spec.e_kin_51)
        .clamp(0.001, 30.0);
    let kappa = req
        .kappa_cgs
        .filter(|v| v.is_finite())
        .unwrap_or(spec.kappa_cgs)
        .clamp(0.02, 15.0);
    let r0_rsun = req
        .r0_rsun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.r0_rsun)
        .clamp(1e-4, 2500.0);

    let m_blue = req
        .m_blue_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_blue_msun)
        .clamp(0.001, 0.12);
    let v_blue = req
        .v_blue_c
        .filter(|v| v.is_finite())
        .unwrap_or(spec.v_blue_c)
        .clamp(0.05, 0.45);
    let k_blue = req
        .kappa_blue_cgs
        .filter(|v| v.is_finite())
        .unwrap_or(spec.kappa_blue_cgs)
        .clamp(0.1, 3.0);
    let m_red = req
        .m_red_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_red_msun)
        .clamp(0.001, 0.20);
    let v_red = req
        .v_red_c
        .filter(|v| v.is_finite())
        .unwrap_or(spec.v_red_c)
        .clamp(0.03, 0.35);
    let k_red = req
        .kappa_red_cgs
        .filter(|v| v.is_finite())
        .unwrap_or(spec.kappa_red_cgs)
        .clamp(1.0, 30.0);

    let log10_mbh = req
        .log10_mbh_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.log10_mbh_msun)
        .clamp(4.5, 9.5);
    let m_star = req
        .m_star_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_star_msun)
        .clamp(0.1, 20.0);
    let bh_spin = req
        .bh_spin
        .filter(|v| v.is_finite())
        .unwrap_or(spec.bh_spin)
        .clamp(0.0, 0.998);
    let tde_eff = req
        .tde_efficiency
        .filter(|v| v.is_finite())
        .unwrap_or(0.10)
        .clamp(0.01, 0.30);

    let n_pts = req.n_points.unwrap_or(110).clamp(40, 260);

    // Always compute companion kilonova & TDE diagnostics so Tabs 2 and 3 stay synchronized
    let kilonova = compute_kilonova_diagnostics(m_blue, v_blue, k_blue, m_red, v_red, k_red);
    let tde = compute_tde_diagnostics(log10_mbh, m_star, bh_spin, tde_eff);

    // Characteristic expansion velocity & diffusion/trapping timescales
    let v_ej_cms = ((10.0 * e_51 * ERG_PER_E51) / (3.0 * m_ej * MSUN_G)).sqrt();
    let v_ej_kms = v_ej_cms / KMS_TO_CMS;
    let tau_diff_days = arnett_tau_m_days(m_ej, v_ej_cms, kappa);
    let t_gamma_days = gamma_ray_trapping_days(m_ej, v_ej_cms);
    let mut plateau_days: Option<f64> = None;

    let nu_rest_bands = band_rest_frequencies_hz(z);
    let d_l_cm = d_l_mpc * MPC_CM;
    let one_plus_z_pi_over_dl2 = (1.0 + z) * PI / (d_l_cm * d_l_cm);
    let inv_n_minus_1 = 1.0 / ((n_pts - 1) as f64);

    let lightcurve: Vec<LightcurvePoint> = match req.kind {
        TransientKind::SnIa | TransientKind::SnIbc => {
            let t_max = 140.0_f64;
            let t_min = 0.5_f64;
            let mut pts = Vec::with_capacity(n_pts);
            let t_floor = if req.kind == TransientKind::SnIa {
                5200.0
            } else {
                4800.0
            };
            let r0_cm = r0_rsun * RSUN_CM;
            let v_ej_day_cm = v_ej_cms * DAY_S;
            let m_ni_g = m_ni * MSUN_G;
            for i in 0..n_pts {
                let frac = (i as f64) * inv_n_minus_1;
                // Dense sampling near peak, smooth out to 140 d
                let t_d = t_min + (t_max - t_min) * frac.powf(1.35);
                let l_in = radioactive_ni56_co56_lum_erg_s(t_d, m_ni);
                let l_diff = if m_ni > 0.0 {
                    m_ni_g
                        * arnett_diffusion_lum_erg_s(t_d, tau_diff_days, |tp| {
                            let t = tp.max(0.0);
                            let e_ni = (-t * INV_TAU_NI56_DAYS).exp();
                            let e_co = (-t * INV_TAU_CO56_DAYS).exp();
                            (EPS_NI56_CGS * e_ni + EPS_CO56_SCALED_CGS * (e_co - e_ni)).max(0.0)
                        })
                } else {
                    0.0
                };
                let tr = t_gamma_days / t_d;
                let trap = 1.0 - (-(tr * tr)).exp();
                // 3.5% positron kinetic energy from 56Co remains trapped at late times
                let f_dep = trap + 0.035 * (1.0 - trap);
                let l_bol = l_diff * f_dep;
                let r_exp = r0_cm + v_ej_day_cm * t_d;
                let t_exp = if l_bol > 0.0 {
                    (l_bol * INV_FOUR_PI_SIGMA_SB / (r_exp * r_exp)).sqrt().sqrt()
                } else {
                    t_floor
                };
                let t_eff = t_exp.clamp(t_floor, 2.2e4);
                let r_ph = if l_bol > 0.0 {
                    let t2 = t_eff * t_eff;
                    (l_bol * INV_FOUR_PI_SIGMA_SB / (t2 * t2)).sqrt()
                } else {
                    r_exp
                };
                pts.push(make_single_bb_point(
                    t_d,
                    l_bol,
                    l_in,
                    t_eff,
                    r_ph,
                    &nu_rest_bands,
                    one_plus_z_pi_over_dl2,
                ));
            }
            pts
        }
        TransientKind::SnIip => {
            let (l_p, t_p) = popov_sn_iip_plateau(e_51, m_ej, r0_rsun, kappa, m_ni);
            plateau_days = Some(t_p);
            let t_max = (t_p * 1.95).clamp(180.0, 320.0);
            let t_min = 0.5_f64;
            let mut pts = Vec::with_capacity(n_pts);
            for i in 0..n_pts {
                let frac = (i as f64) * inv_n_minus_1;
                let t_d = t_min + (t_max - t_min) * frac.powf(1.25);
                // Early shock cooling + Popov recombination plateau + smooth drop to 56Co tail
                let shock_cool = 1.0 + 1.6 * (-t_d * (1.0 / 6.5)).exp();
                let rise = 1.0 - (-t_d * (1.0 / 2.2)).exp();
                let drop = 1.0 / (1.0 + ((t_d - t_p) * (1.0 / 6.0)).exp());
                let l_plateau_t = l_p * rise * shock_cool * drop;
                let l_rad = radioactive_ni56_co56_lum_erg_s(t_d, m_ni);
                // Massive H envelope traps >95% of 56Co gamma-rays through 250 d
                let tr = 280.0 / t_d;
                let l_tail = l_rad * (1.0 - drop) * (1.0 - (-(tr * tr)).exp()).max(0.05);
                let l_bol = (l_plateau_t + l_tail).max(1e38);
                // Effective temperature cools from ~18,000 K (shock breakout/cooling) to ~5,600 K plateau
                let t_eff = (5550.0 + 13500.0 * (-t_d * (1.0 / 9.5)).exp()) * drop
                    + 4600.0 * (1.0 - drop);
                let t2 = t_eff * t_eff;
                let r_ph = (l_bol * INV_FOUR_PI_SIGMA_SB / (t2 * t2)).sqrt();
                pts.push(make_single_bb_point(
                    t_d,
                    l_bol,
                    l_rad,
                    t_eff,
                    r_ph,
                    &nu_rest_bands,
                    one_plus_z_pi_over_dl2,
                ));
            }
            pts
        }
        TransientKind::Kilonova => {
            let mut times = Vec::with_capacity(n_pts);
            let t_step = (20.0 / 0.25_f64).powf(inv_n_minus_1);
            let mut t_cur = 0.25_f64;
            for _ in 0..n_pts {
                times.push(t_cur);
                t_cur *= t_step;
            }
            let kn_params = KilonovaParams {
                m_blue,
                v_blue,
                k_blue,
                m_red,
                v_red,
                k_red,
            };
            evaluate_kilonova_curve(&kn_params, z, d_l_mpc, &times)
        }
        TransientKind::Tde => {
            let t_fb = tde.t_fallback_days;
            let inv_t_fb = 1.0 / t_fb;
            let inv_2t_fb = 0.5 * inv_t_fb;
            let inv_l_edd = 1.0 / tde.l_edd_erg_s;
            let t_min = (0.12 * t_fb).max(1.0);
            let t_max = (10.0 * t_fb).clamp(180.0, 900.0);
            let mut pts = Vec::with_capacity(n_pts);
            for i in 0..n_pts {
                let frac = (i as f64) * inv_n_minus_1;
                let t_d = t_min + (t_max - t_min) * frac.powf(1.35);
                let u = t_d * inv_t_fb;
                let shape = if u < 1.0 {
                    u.powf(2.2) * (1.1 * (1.0 - u * u)).exp().min(1.0)
                } else {
                    let u_cbrt = u.cbrt();
                    1.0 / (u * u_cbrt * u_cbrt)
                };
                let l_fb = tde.l_fb_peak_erg_s * shape;
                let l_bol = if l_fb <= 0.0 {
                    0.0
                } else if l_fb > tde.l_edd_erg_s {
                    tde.l_edd_erg_s * (1.0 + (l_fb * inv_l_edd).ln())
                } else {
                    l_fb
                };
                // Mild optical/UV cooling as flare evolves
                let t_eff = tde.t_bb_k * (1.0 + 0.12 * (-t_d * inv_2t_fb).exp());
                let r_ph = if l_bol > 0.0 {
                    let t2 = t_eff * t_eff;
                    (l_bol * INV_FOUR_PI_SIGMA_SB / (t2 * t2)).sqrt()
                } else {
                    tde.r_tidal_cm
                };
                pts.push(make_single_bb_point(
                    t_d,
                    l_bol,
                    l_fb,
                    t_eff,
                    r_ph,
                    &nu_rest_bands,
                    one_plus_z_pi_over_dl2,
                ));
            }
            pts
        }
    };

    // Peak summaries & LSST / ZTF detection windows
    let mut t_peak_days = 1.0_f64;
    let mut l_peak_erg_s = 0.0_f64;
    let mut l_rad_at_peak = 0.0_f64;
    let mut t_eff_at_peak = 8000.0_f64;
    let mut peak_mag_g = 38.0_f64;
    let mut peak_mag_r = 38.0_f64;
    let mut peak_mag_i = 38.0_f64;

    for p in &lightcurve {
        if p.l_bol_erg_s > l_peak_erg_s {
            l_peak_erg_s = p.l_bol_erg_s;
            t_peak_days = p.time_days;
            l_rad_at_peak = p.l_input_erg_s;
            t_eff_at_peak = p.t_eff_k;
        }
        peak_mag_g = peak_mag_g.min(p.mag_g);
        peak_mag_r = peak_mag_r.min(p.mag_r);
        peak_mag_i = peak_mag_i.min(p.mag_i);
    }

    let mut lsst_detectable_days_r = 0.0_f64;
    let mut ztf_detectable_days_r = 0.0_f64;
    for w in lightcurve.windows(2) {
        let dt = (w[1].time_days - w[0].time_days).max(0.0);
        let m_mid = 0.5 * (w[0].mag_r + w[1].mag_r);
        if m_mid <= 24.4 {
            lsst_detectable_days_r += dt;
        }
        if m_mid <= 20.6 {
            ztf_detectable_days_r += dt;
        }
    }

    let (lsst_horizon_z_r, lsst_horizon_mpc_r) =
        compute_lsst_r_horizon(l_peak_erg_s, t_eff_at_peak);
    let m_bol_peak_abs = if l_peak_erg_s > 0.0 {
        4.74 - 2.5 * (l_peak_erg_s / 3.828e33).log10()
    } else {
        10.0
    };

    TransientLightcurveResult {
        kind: req.kind,
        kind_id: req.kind.id().into(),
        label: req.kind.label().into(),
        redshift: z,
        distance_mpc: d_l_mpc,
        distance_modulus,
        m_ej_msun: m_ej,
        m_ni_msun: m_ni,
        e_kin_51: e_51,
        kappa_cgs: kappa,
        r0_rsun,
        v_ej_kms,
        tau_diff_days,
        t_gamma_days,
        plateau_days,
        t_peak_days,
        l_peak_erg_s,
        l_rad_at_peak_erg_s: l_rad_at_peak,
        m_bol_peak_abs,
        peak_mag_g,
        peak_mag_r,
        peak_mag_i,
        lsst_detectable_days_r,
        ztf_detectable_days_r,
        lsst_horizon_z_r,
        lsst_horizon_mpc_r,
        lightcurve,
        kilonova,
        tde,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

#[inline]
fn make_single_bb_point(
    t_days: f64,
    l_bol: f64,
    l_input: f64,
    t_eff: f64,
    r_ph: f64,
    nu_rest_bands: &[f64; 7],
    one_plus_z_pi_over_dl2: f64,
) -> LightcurvePoint {
    let geom = bb_geom_prefactor(l_bol, t_eff, one_plus_z_pi_over_dl2);
    let mut mags = [38.0_f64; 7];
    if geom > 0.0 {
        let h_kt = H_OVER_K_CGS / t_eff;
        for k in 0..7 {
            mags[k] = fnu_to_ab_mag_capped(geom * planck_b_nu_inv_t(nu_rest_bands[k], h_kt));
        }
    }
    let m_bol_abs = if l_bol > 0.0 {
        4.74 - 2.5 * (l_bol * INV_L_SUN_BOL_CGS).log10()
    } else {
        10.0
    };
    LightcurvePoint {
        time_days: t_days,
        l_bol_erg_s: l_bol,
        l_input_erg_s: l_input,
        l_blue_erg_s: l_bol,
        l_red_erg_s: 0.0,
        t_eff_k: t_eff,
        r_ph_cm: r_ph,
        m_bol_abs,
        mag_u: mags[0],
        mag_g: mags[1],
        mag_r: mags[2],
        mag_i: mags[3],
        mag_z: mags[4],
        mag_y: mags[5],
        mag_ks: mags[6],
        color_g_minus_r: mags[1] - mags[2],
        color_g_minus_ks: mags[1] - mags[6],
    }
}

// ============================================================================
// Core Physics 4: Sedov-Taylor -> Pressure-Driven Snowplow SNR ISM Feedback
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotIsmEnvironment {
    pub snapshot_name: String,
    pub num_cells_used: usize,
    pub median_nh_cm3: f64,
    pub p16_nh_cm3: f64,
    pub p84_nh_cm3: f64,
    pub median_z_zsun: f64,
    pub median_temp_k: f64,
    pub median_cs_kms: f64,
    pub central_mbh_msun: Option<f64>,
}

/// Extract ambient ISM density $n_H$, metallicity $Z/Z_\odot$, and sound speed from a loaded `GasSnapshot`.
pub fn extract_snapshot_ism_environment(snap: &GasSnapshot) -> SnapshotIsmEnvironment {
    let n = snap.len();
    let sample_cap = n.min(4096);
    let mut dense_nh = Vec::with_capacity(sample_cap);
    let mut all_nh = Vec::with_capacity(sample_cap);
    let mut dense_z = Vec::with_capacity(sample_cap);
    let mut all_z = Vec::with_capacity(sample_cap);
    let mut dense_t = Vec::with_capacity(sample_cap);
    let mut all_t = Vec::with_capacity(sample_cap);

    let stride = (n / 8192).max(1);
    let r_cut = (0.25 * snap.meta.rvir_kpc.max(20.0)) as f32;
    let r_cut_sq = r_cut * r_cut;
    let center = snap.effective_center_kpc();
    let cx = center[0] as f32;
    let cy = center[1] as f32;
    let cz = center[2] as f32;

    let mut i = 0usize;
    while i < n {
        let nh = snap.nh_cm3[i] as f64;
        let z = snap.metallicity_zsun[i] as f64;
        let t = snap.temp_k[i] as f64;
        if nh.is_finite() && nh > 0.0 && t.is_finite() && t > 0.0 {
            let dx = snap.x_kpc[i] - cx;
            let dy = snap.y_kpc[i] - cy;
            let dz = snap.z_kpc[i] - cz;
            let r_sq = dx * dx + dy * dy + dz * dz;
            let z_valid = z.is_finite() && z > 0.0;
            all_nh.push(nh);
            if z_valid {
                all_z.push(z);
            }
            all_t.push(t);
            if nh >= 1.0e-2 || r_sq <= r_cut_sq {
                dense_nh.push(nh);
                if z_valid {
                    dense_z.push(z);
                }
                dense_t.push(t);
            }
        }
        i += stride;
    }

    let nh_vec = if dense_nh.len() >= 16 {
        &mut dense_nh
    } else {
        &mut all_nh
    };
    let z_vec = if dense_z.len() >= 16 {
        &mut dense_z
    } else {
        &mut all_z
    };
    let t_vec = if dense_t.len() >= 16 {
        &mut dense_t
    } else {
        &mut all_t
    };

    // Sort nh_vec once for (p16, p50, p84); use O(N) select_nth_unstable_by for z/T medians.
    let (median_nh, p16_nh, p84_nh) = if nh_vec.is_empty() {
        (1.0, 0.3, 3.0)
    } else {
        nh_vec.sort_by(|a, b| a.total_cmp(b));
        let last = nh_vec.len() - 1;
        let q_at = |q: f64| nh_vec[(((last as f64) * q).round() as usize).min(last)];
        (
            q_at(0.50).clamp(1.0e-4, 1.0e4),
            q_at(0.16).clamp(1.0e-4, 1.0e4),
            q_at(0.84).clamp(1.0e-4, 1.0e4),
        )
    };
    let select_median = |v: &mut Vec<f64>, fallback: f64| -> f64 {
        if v.is_empty() {
            return fallback;
        }
        let idx = ((((v.len() - 1) as f64) * 0.50).round() as usize).min(v.len() - 1);
        let (_, nth, _) = v.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
        *nth
    };
    let median_z = select_median(z_vec, 1.0).clamp(0.01, 5.0);
    let median_t = select_median(t_vec, 8000.0).clamp(100.0, 1.0e7);
    // Adiabatic sound speed c_s = sqrt(gamma k_B T / (mu m_p))
    let cs_kms = ((5.0 / 3.0) * K_BOLTZ_CGS * median_t / (0.62 * M_PROTON_CGS)).sqrt() / KMS_TO_CMS;

    let central_mbh = snap.black_holes.as_ref().and_then(|bhs| {
        bhs.mass_msun
            .iter()
            .copied()
            .filter(|m| m.is_finite() && *m > 0.0)
            .map(|m| m as f64)
            .reduce(f64::max)
    });

    SnapshotIsmEnvironment {
        snapshot_name: snap.meta.name.clone(),
        num_cells_used: nh_vec.len(),
        median_nh_cm3: median_nh,
        p16_nh_cm3: p16_nh,
        p84_nh_cm3: p84_nh,
        median_z_zsun: median_z,
        median_temp_k: median_t,
        median_cs_kms: cs_kms.clamp(1.0, 300.0),
        central_mbh_msun: central_mbh,
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnrFeedbackRequest {
    #[serde(default)]
    pub e_sn_51: Option<f64>,
    #[serde(default)]
    pub m_ej_msun: Option<f64>,
    #[serde(default)]
    pub n_h_cm3: Option<f64>,
    #[serde(default)]
    pub metallicity_zsun: Option<f64>,
    #[serde(default)]
    pub c_s_kms: Option<f64>,
    #[serde(default)]
    pub use_snapshot_ism: bool,
    #[serde(default)]
    pub n_points: Option<usize>,
}

impl Default for SnrFeedbackRequest {
    fn default() -> Self {
        Self {
            e_sn_51: Some(1.0),
            m_ej_msun: Some(5.0),
            n_h_cm3: Some(1.0),
            metallicity_zsun: Some(1.0),
            c_s_kms: Some(10.0),
            use_snapshot_ism: false,
            n_points: Some(100),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnrEvolutionPoint {
    pub time_yr: f64,
    pub radius_pc: f64,
    pub v_shock_kms: f64,
    pub t_shock_k: f64,
    pub m_swept_msun: f64,
    pub p_radial_msun_kms: f64,
    pub e_thermal_51: f64,
    pub phase: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnrDensityScalingPoint {
    pub n_h_cm3: f64,
    pub p_term_z01_msun_kms: f64,
    pub p_term_z1_msun_kms: f64,
    pub p_term_z2_msun_kms: f64,
    pub r_sf_z1_pc: f64,
    pub t_sf_z1_kyr: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnrFeedbackResult {
    pub e_sn_51: f64,
    pub m_ej_msun: f64,
    pub n_h_cm3: f64,
    pub metallicity_zsun: f64,
    pub c_s_kms: f64,
    pub from_snapshot: bool,
    pub snapshot_env: Option<SnapshotIsmEnvironment>,
    pub t_st_yr: f64,
    pub r_st_pc: f64,
    pub t_sf_yr: f64,
    pub r_sf_pc: f64,
    pub t_merge_yr: f64,
    pub r_merge_pc: f64,
    pub m_sf_msun: f64,
    pub p_sf_msun_kms: f64,
    pub p_term_msun_kms: f64,
    pub p_boost_factor: f64,
    pub evolution: Vec<SnrEvolutionPoint>,
    pub density_scaling: Vec<SnrDensityScalingPoint>,
    pub elapsed_ms: f64,
}

/// Exact Sedov-Taylor shock radius $R_{\rm ST}(t) = \xi_0 (E_{\rm SN}/\rho_0)^{1/5} t^{2/5}$ [pc].
#[inline]
pub fn sedov_taylor_radius_pc(t_yr: f64, e_sn_51: f64, n_h_cm3: f64) -> f64 {
    let rho0 = 1.4 * M_PROTON_CGS * n_h_cm3.max(1e-5);
    let e_erg = e_sn_51.max(0.01) * ERG_PER_E51;
    let t_s = (t_yr.max(1e-4)) * YR_S;
    let r_cm = SEDOV_XI0 * (e_erg / rho0).powf(0.2) * t_s.powf(0.4);
    r_cm / PC_CM
}

/// Kim & Ostriker (2015) / Martizzi et al. (2015) terminal radial SNR momentum [$M_\odot\ \mathrm{km\,s^{-1}}$].
#[inline]
pub fn kim_ostriker_p_term_msun_kms(e_sn_51: f64, n_h_cm3: f64, z_zsun: f64) -> f64 {
    KO15_P_TERM_FIDUCIAL_MSUN_KMS
        * e_sn_51.max(0.01).powf(16.0 / 17.0)
        * n_h_cm3.max(1e-5).powf(-0.17)
        * z_zsun.max(0.01).powf(-0.14)
}

/// Shell-formation cooling time $t_{\rm sf}$ [yr] (Kim & Ostriker 2015; Martizzi+15).
#[inline]
pub fn snr_shell_formation_time_yr(e_sn_51: f64, n_h_cm3: f64, z_zsun: f64) -> f64 {
    4.4e4
        * e_sn_51.max(0.01).powf(0.22)
        * n_h_cm3.max(1e-5).powf(-0.55)
        * z_zsun.max(0.01).powf(-0.35)
}

/// Compute multi-phase SNR evolution (Free Expansion -> Sedov-Taylor -> PDS -> MCS) & density sweep.
pub fn compute_snr_feedback(
    req: &SnrFeedbackRequest,
    snapshot_env: Option<SnapshotIsmEnvironment>,
) -> SnrFeedbackResult {
    let t0 = Instant::now();
    let use_snap = req.use_snapshot_ism && snapshot_env.is_some();

    let e_sn_51 = req
        .e_sn_51
        .filter(|v| v.is_finite())
        .unwrap_or(1.0)
        .clamp(0.05, 50.0);
    let m_ej = req
        .m_ej_msun
        .filter(|v| v.is_finite())
        .unwrap_or(5.0)
        .clamp(0.5, 40.0);
    let (n_h, z_zsun, c_s_kms) = if let (true, Some(env)) = (use_snap, snapshot_env.as_ref()) {
        (
            req.n_h_cm3
                .filter(|v| v.is_finite())
                .unwrap_or(env.median_nh_cm3)
                .clamp(1e-4, 1e4),
            req.metallicity_zsun
                .filter(|v| v.is_finite())
                .unwrap_or(env.median_z_zsun)
                .clamp(0.01, 5.0),
            req.c_s_kms
                .filter(|v| v.is_finite())
                .unwrap_or(env.median_cs_kms)
                .clamp(1.0, 200.0),
        )
    } else {
        (
            req.n_h_cm3
                .filter(|v| v.is_finite())
                .unwrap_or(1.0)
                .clamp(1e-4, 1e4),
            req.metallicity_zsun
                .filter(|v| v.is_finite())
                .unwrap_or(1.0)
                .clamp(0.01, 5.0),
            req.c_s_kms
                .filter(|v| v.is_finite())
                .unwrap_or(10.0)
                .clamp(1.0, 200.0),
        )
    };

    let rho0 = 1.4 * M_PROTON_CGS * n_h;
    let e_erg = e_sn_51 * ERG_PER_E51;
    let v_ej_cms = (2.0 * e_erg / (m_ej * MSUN_G)).sqrt();
    let v_ej_kms = v_ej_cms / KMS_TO_CMS;

    // Free expansion -> Sedov-Taylor transition (M_swept = M_ej)
    let r_st_cm = (3.0 * m_ej * MSUN_G / (4.0 * PI * rho0)).cbrt();
    let r_st_pc = r_st_cm / PC_CM;
    let t_st_yr = (r_st_cm / v_ej_cms) / YR_S;

    // Shell formation (radiative cooling onset)
    let t_sf_yr = snr_shell_formation_time_yr(e_sn_51, n_h, z_zsun).max(t_st_yr * 1.5);
    let r_sf_pc = sedov_taylor_radius_pc(t_sf_yr, e_sn_51, n_h);
    let r_sf_cm = r_sf_pc * PC_CM;
    let m_sf_msun = (4.0 / 3.0) * PI * rho0 * r_sf_cm.powi(3) / MSUN_G;
    let v_sf_kms = (0.4 * r_sf_cm / (t_sf_yr * YR_S)) / KMS_TO_CMS;

    let p_term = kim_ostriker_p_term_msun_kms(e_sn_51, n_h, z_zsun);
    // At t_sf, radial momentum is ~0.68-0.72 of terminal momentum (Kim & Ostriker 2015)
    let p_sf_raw = 0.65 * m_sf_msun * v_sf_kms;
    let p_sf = p_sf_raw.min(0.82 * p_term);
    let p_init = m_ej * v_ej_kms;

    // Merge / fade time when PDS shock slows to ambient c_s (R ~ t^(2/7), v = (2/7) R/t)
    let v_pds_start_kms = (2.0 / 7.0) * (r_sf_cm / (t_sf_yr * YR_S)) / KMS_TO_CMS;
    let t_merge_yr = t_sf_yr * (v_pds_start_kms / c_s_kms).max(1.2).powf(7.0 / 5.0);
    let r_merge_pc = r_sf_pc * (t_merge_yr / t_sf_yr).powf(2.0 / 7.0);

    let n_pts = req.n_points.unwrap_or(100).clamp(40, 220);
    let t_min = (t_st_yr * 0.08).clamp(5.0, 200.0);
    let t_max = (t_merge_yr * 2.5).max(t_sf_yr * 40.0);

    let mut evolution = Vec::with_capacity(n_pts);
    let dln_t = (t_max / t_min).ln() / ((n_pts - 1) as f64);
    let t_step = dln_t.exp();
    let t_step_04 = (0.4 * dln_t).exp();
    let t_step_06 = (0.6 * dln_t).exp();
    let t_step_1_7 = (dln_t / 7.0).exp();
    let inv_t_st = 1.0 / t_st_yr;
    let inv_t_sf = 1.0 / t_sf_yr;
    let inv_t_merge = 1.0 / t_merge_yr;
    let e_th_st = 0.717 * e_sn_51;
    let e_th_merge = e_th_st * (t_merge_yr * inv_t_sf).powf(-4.0 / 7.0);
    let v_ej_pc_per_yr = (v_ej_cms * YR_S) / PC_CM;
    let sedov_r_prefactor = (SEDOV_XI0 / PC_CM) * (e_erg / rho0).powf(0.2);
    let pc_over_yr_kms = PC_CM / (YR_S * KMS_TO_CMS);
    let m_sw_coeff = (4.0 / 3.0) * PI * rho0 * (PC_CM * PC_CM * PC_CM) / MSUN_G;
    let t_shock_coeff = (3.0 / 16.0) * (0.62 * M_PROTON_CGS / K_BOLTZ_CGS) * (KMS_TO_CMS * KMS_TO_CMS);
    let c_s_floor = c_s_kms * 0.25;

    let mut t_yr = t_min;
    let mut t_s_04 = (t_min * YR_S).powf(0.4);
    let mut u_sf_06 = (t_min * inv_t_sf).powf(0.6);
    let mut u_sf_1_7 = (t_min * inv_t_sf).powf(1.0 / 7.0);
    for _ in 0..n_pts {
        let (r_pc, v_kms, p_r, e_th_51, phase) = if t_yr < t_st_yr {
            // Free expansion
            let frac_st = (t_yr * inv_t_st).clamp(0.0, 1.0);
            let e_th = e_th_st * frac_st * frac_st.sqrt();
            (v_ej_pc_per_yr * t_yr, v_ej_kms, p_init, e_th, "Free Expansion")
        } else if t_yr < t_sf_yr {
            // Exact Sedov-Taylor (R ~ t^(2/5), p_r ~ (t/t_sf)^(3/5))
            let r_pc = sedov_r_prefactor * t_s_04;
            let v_kms = 0.4 * r_pc * pc_over_yr_kms / t_yr;
            let p_r = p_init + (p_sf - p_init) * u_sf_06;
            (r_pc, v_kms, p_r, e_th_st, "Sedov-Taylor")
        } else if t_yr < t_merge_yr {
            // Pressure-Driven Snowplow (R ~ t^(2/7)): adiabatic γ=5/3 interior has
            // V ~ R^3 ~ u^(6/7), P ~ R^-5 ~ u^(-10/7), so E_th = (3/2) P V ~ R^-2 ~ u^(-4/7).
            let u_2_7 = u_sf_1_7 * u_sf_1_7;
            let inv_u_1_7 = 1.0 / u_sf_1_7;
            let inv_u_2_7 = inv_u_1_7 * inv_u_1_7;
            let r_pc = r_sf_pc * u_2_7;
            let v_kms = (2.0 / 7.0) * r_pc * pc_over_yr_kms / t_yr;
            let p_r = p_sf + (p_term - p_sf) * (1.0 - inv_u_2_7 * inv_u_1_7);
            let e_th = e_th_st * (inv_u_2_7 * inv_u_2_7);
            (r_pc, v_kms, p_r, e_th, "Pressure-Driven Snowplow")
        } else {
            // Momentum-Conserving Snowplow / Merged into ISM
            let u_m = t_yr * inv_t_merge;
            let u_m_sqrt = u_m.sqrt();
            let u_m_q = u_m_sqrt.sqrt();
            let r_pc = r_merge_pc * u_m_q;
            let v_kms = (c_s_kms / (u_m_sqrt * u_m_q)).max(c_s_floor);
            let e_th = e_th_merge / (u_m * u_m_sqrt);
            (r_pc, v_kms, p_term, e_th, "ISM Fade / MCS")
        };

        let m_sw = m_sw_coeff * (r_pc * r_pc * r_pc);
        let t_shock_k = (t_shock_coeff * (v_kms * v_kms)).clamp(100.0, 1.0e9);

        evolution.push(SnrEvolutionPoint {
            time_yr: t_yr,
            radius_pc: r_pc,
            v_shock_kms: v_kms,
            t_shock_k,
            m_swept_msun: m_sw,
            p_radial_msun_kms: p_r,
            e_thermal_51: e_th_51,
            phase: phase.into(),
        });
        t_yr *= t_step;
        t_s_04 *= t_step_04;
        u_sf_06 *= t_step_06;
        u_sf_1_7 *= t_step_1_7;
    }

    // Density sweep n_H in [1e-3, 1e4] cm^-3 for Kim & Ostriker (2015) scaling curve.
    // Because n_H steps geometrically and stays >= 1e-3 > 1e-5 with t_sf >= 1e2 yr >> 1e-4 yr,
    // all power-law scalings (t_sf ~ n^-0.55, r_sf ~ n^-0.42, p_term ~ n^-0.17) advance via
    // exact geometric recurrences (eliminating 224 in-loop powf calls).
    let mut density_scaling = Vec::with_capacity(56);
    let e_clamped = e_sn_51.max(0.01);
    let p_term_e = KO15_P_TERM_FIDUCIAL_MSUN_KMS * e_clamped.powf(16.0 / 17.0);
    let z01_fac = 0.1_f64.powf(-0.14);
    let z2_fac = 2.0_f64.powf(-0.14);
    let t_sf_e = 4.4e4 * e_clamped.powf(0.22);
    let sedov_e_fac = (SEDOV_XI0 / PC_CM) * (e_clamped * ERG_PER_E51 / (1.4 * M_PROTON_CGS)).powf(0.2);
    let dln_nh = (7.0 / 55.0) * std::f64::consts::LN_10;
    let nh_step = dln_nh.exp();
    let t_sf_step = (-0.55 * dln_nh).exp();
    let r_sf_step = (-0.42 * dln_nh).exp();
    let p_term_step = (-0.17 * dln_nh).exp();
    let mut nh_i = 1.0e-3_f64;
    let mut t_sf_1 = t_sf_e * nh_i.powf(-0.55);
    let mut r_sf_1 = sedov_e_fac * nh_i.powf(-0.2) * (t_sf_1.max(1e-4) * YR_S).powf(0.4);
    let mut p_term_z1 = p_term_e * nh_i.powf(-0.17);
    for _ in 0..56 {
        density_scaling.push(SnrDensityScalingPoint {
            n_h_cm3: nh_i,
            p_term_z01_msun_kms: p_term_z1 * z01_fac,
            p_term_z1_msun_kms: p_term_z1,
            p_term_z2_msun_kms: p_term_z1 * z2_fac,
            r_sf_z1_pc: r_sf_1,
            t_sf_z1_kyr: t_sf_1 * 1.0e-3,
        });
        nh_i *= nh_step;
        t_sf_1 *= t_sf_step;
        r_sf_1 *= r_sf_step;
        p_term_z1 *= p_term_step;
    }

    SnrFeedbackResult {
        e_sn_51,
        m_ej_msun: m_ej,
        n_h_cm3: n_h,
        metallicity_zsun: z_zsun,
        c_s_kms,
        from_snapshot: use_snap,
        snapshot_env,
        t_st_yr,
        r_st_pc,
        t_sf_yr,
        r_sf_pc,
        t_merge_yr,
        r_merge_pc,
        m_sf_msun,
        p_sf_msun_kms: p_sf,
        p_term_msun_kms: p_term,
        p_boost_factor: p_term / p_init.max(1.0),
        evolution,
        density_scaling,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// Observational Benchmarks (AT2017gfo / GW170817, Observed TDEs, Hills Curves)
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct At2017gfoObsPoint {
    pub time_days: f64,
    pub band: String,
    pub mag_ab: f64,
    pub mag_err: f64,
    pub reference: String,
}

/// Digitized dereddened AT2017gfo / GW170817 ($D = 40\ \mathrm{Mpc}$) optical/NIR photometry
/// compiled from Villar et al. (2017, ApJL 851, L21) and Cowperthwaite et al. (2017, ApJL 848, L17).
pub fn builtin_at2017gfo_photometry() -> Vec<At2017gfoObsPoint> {
    let raw: &[(f64, &str, f64, f64)] = &[
        // g-band (rapid blue-to-red decline)
        (0.49, "g", 17.28, 0.08),
        (1.05, "g", 18.02, 0.09),
        (1.48, "g", 18.78, 0.10),
        (2.47, "g", 20.12, 0.12),
        (3.48, "g", 21.15, 0.15),
        (4.49, "g", 21.95, 0.18),
        (6.48, "g", 23.15, 0.25),
        // r-band
        (0.47, "r", 17.16, 0.06),
        (1.04, "r", 17.55, 0.07),
        (1.47, "r", 17.98, 0.08),
        (2.46, "r", 18.92, 0.09),
        (3.47, "r", 19.72, 0.11),
        (4.48, "r", 20.48, 0.13),
        (6.47, "r", 21.65, 0.18),
        (8.47, "r", 22.65, 0.24),
        // i-band
        (0.48, "i", 17.24, 0.07),
        (1.47, "i", 17.64, 0.08),
        (2.47, "i", 18.30, 0.09),
        (4.47, "i", 19.52, 0.11),
        (6.47, "i", 20.55, 0.15),
        (9.46, "i", 21.80, 0.22),
        // z-band
        (0.50, "z", 17.45, 0.08),
        (1.48, "z", 17.55, 0.08),
        (3.47, "z", 18.42, 0.10),
        (5.48, "z", 19.25, 0.12),
        (8.48, "z", 20.45, 0.18),
        // Ks-band (peaks late due to lanthanide-rich red ejecta)
        (0.60, "Ks", 18.35, 0.12),
        (1.46, "Ks", 17.75, 0.10),
        (2.46, "Ks", 17.58, 0.09),
        (4.46, "Ks", 17.52, 0.09),
        (6.46, "Ks", 17.85, 0.11),
        (9.46, "Ks", 18.55, 0.14),
        (13.45, "Ks", 19.65, 0.20),
        (17.45, "Ks", 20.85, 0.28),
    ];
    raw.iter()
        .map(|&(t, b, m, e)| At2017gfoObsPoint {
            time_days: t,
            band: b.into(),
            mag_ab: m,
            mag_err: e,
            reference: "Villar et al. (2017); Cowperthwaite et al. (2017)".into(),
        })
        .collect()
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TdeObsBenchmark {
    pub name: String,
    pub redshift: f64,
    pub log10_mbh_msun: f64,
    pub m_star_est_msun: f64,
    pub log10_l_peak_erg_s: f64,
    pub t_bb_k: f64,
    pub class_tag: String,
    pub reference: String,
}

pub fn builtin_tde_benchmarks() -> Vec<TdeObsBenchmark> {
    vec![
        TdeObsBenchmark {
            name: "ASASSN-14li".into(),
            redshift: 0.0206,
            log10_mbh_msun: 6.40,
            m_star_est_msun: 1.0,
            log10_l_peak_erg_s: 44.0,
            t_bb_k: 3.5e4,
            class_tag: "H+He / X-ray bright".into(),
            reference: "Holoien et al. (2016)".into(),
        },
        TdeObsBenchmark {
            name: "AT2019dsg".into(),
            redshift: 0.0512,
            log10_mbh_msun: 6.70,
            m_star_est_msun: 1.2,
            log10_l_peak_erg_s: 44.5,
            t_bb_k: 3.9e4,
            class_tag: "Radio / Neutrino".into(),
            reference: "Stein et al. (2021)".into(),
        },
        TdeObsBenchmark {
            name: "AT2018hyz".into(),
            redshift: 0.0457,
            log10_mbh_msun: 6.10,
            m_star_est_msun: 0.8,
            log10_l_peak_erg_s: 44.1,
            t_bb_k: 2.2e4,
            class_tag: "Late Radio Outflow".into(),
            reference: "Gomez et al. (2020); Cendes et al. (2022)".into(),
        },
        TdeObsBenchmark {
            name: "AT2020neh".into(),
            redshift: 0.0620,
            log10_mbh_msun: 5.50,
            m_star_est_msun: 0.6,
            log10_l_peak_erg_s: 43.9,
            t_bb_k: 2.6e4,
            class_tag: "IMBH Fast-Rise TDE".into(),
            reference: "Angus et al. (2022)".into(),
        },
        TdeObsBenchmark {
            name: "ASASSN-15lh".into(),
            redshift: 0.2326,
            log10_mbh_msun: 8.30,
            m_star_est_msun: 1.5,
            log10_l_peak_erg_s: 45.3,
            t_bb_k: 2.1e4,
            class_tag: "Kerr Spin Candidate".into(),
            reference: "Leloudas et al. (2016)".into(),
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HillsPlaneCurvePoint {
    pub m_star_msun: f64,
    pub r_star_rsun: f64,
    pub m_hills_schw_msun: f64,
    pub m_hills_kerr_0998_msun: f64,
}

pub fn build_hills_mass_plane_curve() -> Vec<HillsPlaneCurvePoint> {
    let mut pts = Vec::with_capacity(48);
    for i in 0..48 {
        let log_m = -1.0 + 2.3 * (i as f64) / 47.0; // 0.1 to 20 Msun
        let m_star = 10.0_f64.powf(log_m);
        let r_star = main_sequence_radius_rsun(m_star);
        pts.push(HillsPlaneCurvePoint {
            m_star_msun: m_star,
            r_star_rsun: r_star,
            m_hills_schw_msun: tde_hills_mass_schwarzschild_msun(m_star, r_star),
            m_hills_kerr_0998_msun: tde_hills_mass_kerr_msun(m_star, r_star, 0.998),
        });
    }
    pts
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientBibtexRef {
    pub key: String,
    pub authors: String,
    pub year: u16,
    pub journal: String,
    pub title: String,
    pub bibtex: String,
}

pub fn transients_bibtex_refs() -> Vec<TransientBibtexRef> {
    vec![
        TransientBibtexRef {
            key: "Arnett1982".into(),
            authors: "Arnett, W. D.".into(),
            year: 1982,
            journal: "ApJ 253, 785".into(),
            title: "Type I supernovae. I - Analytic solutions for the early part of the light curve".into(),
            bibtex: "@article{Arnett1982,\n  author = {{Arnett}, W.~D.},\n  title = \"{Type I supernovae. I - Analytic solutions for the early part of the light curve}\",\n  journal = {\\apj},\n  year = 1982,\n  volume = {253},\n  pages = {785-797}\n}".into(),
        },
        TransientBibtexRef {
            key: "Popov1993".into(),
            authors: "Popov, D. V.".into(),
            year: 1993,
            journal: "ApJ 414, 712".into(),
            title: "An Analytical Model for the Plateau Stage of Type II Supernovae".into(),
            bibtex: "@article{Popov1993,\n  author = {{Popov}, D.~V.},\n  title = \"{An Analytical Model for the Plateau Stage of Type II Supernovae}\",\n  journal = {\\apj},\n  year = 1993,\n  volume = {414},\n  pages = {712}\n}".into(),
        },
        TransientBibtexRef {
            key: "Metzger2019".into(),
            authors: "Metzger, B. D.".into(),
            year: 2019,
            journal: "Living Reviews in Relativity 23, 1".into(),
            title: "Kilonovae".into(),
            bibtex: "@article{Metzger2019,\n  author = {{Metzger}, B.~D.},\n  title = \"{Kilonovae}\",\n  journal = {Living Reviews in Relativity},\n  year = 2019,\n  volume = {23},\n  pages = {1}\n}".into(),
        },
        TransientBibtexRef {
            key: "Villar2017".into(),
            authors: "Villar, V. A. et al.".into(),
            year: 2017,
            journal: "ApJL 851, L21".into(),
            title: "The Combined Ultraviolet, Optical, and Near-infrared Light Curves of the Kilonova Associated with the Binary Neutron Star Merger GW170817".into(),
            bibtex: "@article{Villar2017,\n  author = {{Villar}, V.~A. and others},\n  title = \"{The Combined Ultraviolet, Optical, and Near-infrared Light Curves of the Kilonova Associated with the Binary Neutron Star Merger GW170817}\",\n  journal = {\\apjl},\n  year = 2017,\n  volume = {851},\n  pages = {L21}\n}".into(),
        },
        TransientBibtexRef {
            key: "Hills1975".into(),
            authors: "Hills, J. G.".into(),
            year: 1975,
            journal: "Nature 254, 295".into(),
            title: "Possible power source of Seyfert galaxies and QSOs".into(),
            bibtex: "@article{Hills1975,\n  author = {{Hills}, J.~G.},\n  title = \"{Possible power source of Seyfert galaxies and QSOs}\",\n  journal = {\\nat},\n  year = 1975,\n  volume = {254},\n  pages = {295-298}\n}".into(),
        },
        TransientBibtexRef {
            key: "Rees1988".into(),
            authors: "Rees, M. J.".into(),
            year: 1988,
            journal: "Nature 333, 523".into(),
            title: "Tidal disruption of stars by black holes of 10^6-10^8 solar masses in nearby galaxies".into(),
            bibtex: "@article{Rees1988,\n  author = {{Rees}, M.~J.},\n  title = \"{Tidal disruption of stars by black holes of 10^6-10^8 solar masses in nearby galaxies}\",\n  journal = {\\nat},\n  year = 1988,\n  volume = {333},\n  pages = {523-528}\n}".into(),
        },
        TransientBibtexRef {
            key: "KimOstriker2015".into(),
            authors: "Kim, C.-G. & Ostriker, E. C.".into(),
            year: 2015,
            journal: "ApJ 802, 99".into(),
            title: "Momentum Injection by Supernovae in the Interstellar Medium".into(),
            bibtex: "@article{KimOstriker2015,\n  author = {{Kim}, C.-G. and {Ostriker}, E.~C.},\n  title = \"{Momentum Injection by Supernovae in the Interstellar Medium}\",\n  journal = {\\apj},\n  year = 2015,\n  volume = {802},\n  pages = {99}\n}".into(),
        },
        TransientBibtexRef {
            key: "Martizzi2015".into(),
            authors: "Martizzi, D., Faucher-Giguere, C.-A., & Quataert, E.".into(),
            year: 2015,
            journal: "MNRAS 450, 504".into(),
            title: "Supernova feedback in an inhomogeneous interstellar medium".into(),
            bibtex: "@article{Martizzi2015,\n  author = {{Martizzi}, D. and {Faucher-Giguere}, C.-A. and {Quataert}, E.},\n  title = \"{Supernova feedback in an inhomogeneous interstellar medium}\",\n  journal = {\\mnras},\n  year = 2015,\n  volume = {450},\n  pages = {504-522}\n}".into(),
        },
        TransientBibtexRef {
            key: "Ivezic2019".into(),
            authors: "Ivezic, Z. et al.".into(),
            year: 2019,
            journal: "ApJ 873, 111".into(),
            title: "LSST: From Science Drivers to Reference Design and Anticipated Data Products".into(),
            bibtex: "@article{Ivezic2019,\n  author = {{Ivezi{\\'c}}, {\\v{Z}}. and others},\n  title = \"{LSST: From Science Drivers to Reference Design and Anticipated Data Products}\",\n  journal = {\\apj},\n  year = 2019,\n  volume = {873},\n  pages = {111}\n}".into(),
        },
    ]
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TransientsBenchmarksBundle {
    pub presets: Vec<TransientPresetSpec>,
    pub filter_bands: Vec<TransientFilterBand>,
    pub at2017gfo_photometry: Vec<At2017gfoObsPoint>,
    pub tde_benchmarks: Vec<TdeObsBenchmark>,
    pub hills_plane_curve: Vec<HillsPlaneCurvePoint>,
    pub bibtex_refs: Vec<TransientBibtexRef>,
}

pub fn get_transients_benchmarks() -> TransientsBenchmarksBundle {
    TransientsBenchmarksBundle {
        presets: TransientKind::all()
            .into_iter()
            .map(|k| k.preset_spec())
            .collect(),
        filter_bands: rubin_lsst_filter_bands(),
        at2017gfo_photometry: builtin_at2017gfo_photometry(),
        tde_benchmarks: builtin_tde_benchmarks(),
        hills_plane_curve: build_hills_mass_plane_curve(),
        bibtex_refs: transients_bibtex_refs(),
    }
}

// ============================================================================
// Publication Exporters (CSV, ApJ deluxetable* LaTeX, ADS BibTeX)
// ============================================================================

pub fn format_transients_csv(lc: &TransientLightcurveResult, snr: &SnrFeedbackResult) -> String {
    let mut out = String::with_capacity(256 + lc.lightcurve.len() * 112);
    out.push_str("# Cosmic Gas Studio Wave 57B Time-Domain Multi-Messenger Transient Export\n");
    let _ = writeln!(
        out,
        "# Transient={}, z={:.4}, D_L_Mpc={:.2}, L_peak_erg_s={:.3e}, t_peak_d={:.2}, p_term_Msun_kms={:.3e}",
        lc.kind_id, lc.redshift, lc.distance_mpc, lc.l_peak_erg_s, lc.t_peak_days, snr.p_term_msun_kms
    );
    out.push_str(
        "time_days,l_bol_erg_s,l_input_erg_s,t_eff_k,r_ph_cm,mag_u,mag_g,mag_r,mag_i,mag_z,mag_y,mag_ks,g_minus_ks\n",
    );
    for p in &lc.lightcurve {
        let _ = writeln!(
            out,
            "{:.4},{:.4e},{:.4e},{:.1},{:.3e},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3},{:.3}",
            p.time_days,
            p.l_bol_erg_s,
            p.l_input_erg_s,
            p.t_eff_k,
            p.r_ph_cm,
            p.mag_u,
            p.mag_g,
            p.mag_r,
            p.mag_i,
            p.mag_z,
            p.mag_y,
            p.mag_ks,
            p.color_g_minus_ks
        );
    }
    out
}

pub fn format_transients_apj_latex(
    lc: &TransientLightcurveResult,
    snr: &SnrFeedbackResult,
) -> String {
    format!(
        "\\begin{{deluxetable*}}{{llcc}}\n\
\\tablecaption{{Time-Domain Multi-Messenger Transient \\& SNR ISM Feedback Summary ({})}}\n\
\\tablehead{{\\colhead{{Channel}} & \\colhead{{Physical Quantity}} & \\colhead{{Value}} & \\colhead{{Reference / Horizon}}}}\n\
\\startdata\n\
Light Curve & Peak Bolometric $L_{{\\rm peak}}$ & ${:.2e}\\ \\mathrm{{erg\\ s^{{-1}}}}$ & $t_{{\\rm peak}} = {:.2}\\ \\mathrm{{d}}$ \\\\\n\
Rubin LSST & Peak $r$-band AB Magnitude & ${:.2}\\ \\mathrm{{mag}}$ & $z_{{\\max,5\\sigma}} = {:.3}$ ($D_L = {:.0}\\ \\mathrm{{Mpc}}$) \\\\\n\
Kilonova & AT2017gfo $r$-band Peak (40 Mpc) & ${:.2}\\ \\mathrm{{mag}}$ & $\\Delta(g-K_s)_{{1\\to 5\\rm d}} = {:+.2}\\ \\mathrm{{mag}}$ \\\\\n\
TDE / Hills & Tidal-to-Horizon Ratio $R_t/R_s$ & ${:.2}$ & $M_{{\\rm Hills}}(a_\\star) = {:.2e}\\ M_\\odot$ \\\\\n\
SNR Feedback & Shell Cooling Time $t_{{\\rm sf}}$ & ${:.1}\\ \\mathrm{{kyr}}$ & $R_{{\\rm sf}} = {:.1}\\ \\mathrm{{pc}}$ ($n_H = {:.2}\\ \\mathrm{{cm^{{-3}}}}$) \\\\\n\
SNR Feedback & Terminal Momentum $p_{{\\rm term}}$ & ${:.2e}\\ M_\\odot\\ \\mathrm{{km\\ s^{{-1}}}}$ & Kim \\& Ostriker (2015) \\\\\n\
\\enddata\n\
\\end{{deluxetable*}}\n",
        lc.label,
        lc.l_peak_erg_s,
        lc.t_peak_days,
        lc.peak_mag_r,
        lc.lsst_horizon_z_r,
        lc.lsst_horizon_mpc_r,
        lc.kilonova.peak_r_mag_40mpc,
        lc.kilonova.delta_g_ks_1_to_5d,
        lc.tde.r_tidal_over_r_schw,
        lc.tde.m_hills_kerr_msun,
        snr.t_sf_yr / 1.0e3,
        snr.r_sf_pc,
        snr.n_h_cm3,
        snr.p_term_msun_kms
    )
}

pub fn format_transients_bibtex() -> String {
    transients_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ============================================================================
// Unit Tests (6 rigorous astrophysical verification tests)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_arnett_sn_ia_peak_timing_and_arnetts_rule() {
        let req = TransientLightcurveRequest {
            kind: TransientKind::SnIa,
            m_ej_msun: Some(1.40),
            m_ni_msun: Some(0.60),
            e_kin_51: Some(1.00),
            kappa_cgs: Some(0.13),
            redshift: Some(0.05),
            n_points: Some(160),
            ..Default::default()
        };
        let res = compute_transient_lightcurve(&req);
        // SN Ia bolometric peak should occur near 15-21 days post-explosion
        assert!(
            (14.0..=22.0).contains(&res.t_peak_days),
            "SN Ia peak time out of physical range: {} d",
            res.t_peak_days
        );
        // Peak luminosity for 0.6 Msun 56Ni should be ~1.0-1.6e43 erg/s
        assert!(
            (0.9e43..=1.8e43).contains(&res.l_peak_erg_s),
            "SN Ia peak luminosity out of range: {:.3e}",
            res.l_peak_erg_s
        );
        // Arnett's Rule: at peak, L_diff(t_peak) == L_rad(t_peak) within ~5%
        let l_diff_peak = arnett_diffusion_lum_erg_s(res.t_peak_days, res.tau_diff_days, |tp| {
            radioactive_ni56_co56_lum_erg_s(tp, 0.60)
        });
        let l_rad_peak = radioactive_ni56_co56_lum_erg_s(res.t_peak_days, 0.60);
        let rel_err = (l_diff_peak - l_rad_peak).abs() / l_rad_peak;
        assert!(
            rel_err < 0.06,
            "Arnett's Rule violated: L_diff={:.3e} vs L_rad={:.3e} (rel_err={:.3})",
            l_diff_peak,
            l_rad_peak,
            rel_err
        );
        // Rubin LSST r-band horizon for SN Ia should reach z > 0.6
        assert!(res.lsst_horizon_z_r > 0.55 && res.lsst_horizon_z_r < 2.0);
    }

    #[test]
    fn test_popov_sn_iip_plateau_duration_and_luminosity() {
        let req = TransientLightcurveRequest {
            kind: TransientKind::SnIip,
            m_ej_msun: Some(11.5),
            e_kin_51: Some(1.0),
            r0_rsun: Some(550.0),
            m_ni_msun: Some(0.055),
            ..Default::default()
        };
        let res = compute_transient_lightcurve(&req);
        let t_p = res.plateau_days.expect("SN II-P must report plateau_days");
        assert!(
            (90.0..=125.0).contains(&t_p),
            "Popov plateau duration out of range: {t_p} d"
        );
        // Check luminosity stays on a plateau around 1e42 - 3e42 erg/s at t ~ 50 d
        let p50 = res
            .lightcurve
            .iter()
            .min_by(|a, b| (a.time_days - 50.0).abs().total_cmp(&(b.time_days - 50.0).abs()))
            .unwrap();
        assert!(
            (1.0e42..=4.0e42).contains(&p50.l_bol_erg_s),
            "SN II-P plateau luminosity at 50 d unexpected: {:.3e}",
            p50.l_bol_erg_s
        );
    }

    #[test]
    fn test_kilonova_at2017gfo_peak_brightness_and_redward_evolution() {
        let kn = compute_kilonova_diagnostics(0.020, 0.25, 0.50, 0.045, 0.12, 10.0);
        // AT2017gfo peaked near r ~ 17.0-17.8 AB at D = 40 Mpc within ~1.5 days
        assert!(
            (16.3..=18.2).contains(&kn.peak_r_mag_40mpc),
            "AT2017gfo r-band peak mag unexpected: {:.2}",
            kn.peak_r_mag_40mpc
        );
        assert!(
            (0.25..=2.2).contains(&kn.peak_r_time_days),
            "AT2017gfo r-band peak time unexpected: {:.2} d",
            kn.peak_r_time_days
        );
        // Rapid redward g - Ks color evolution from day 1 to day 5 (Delta(g - Ks) > +2.0 mag)
        assert!(
            kn.delta_g_ks_1_to_5d > 2.0,
            "Expected rapid redward g - Ks evolution > +2.0 mag, got {:.2} (1d={:.2}, 5d={:.2})",
            kn.delta_g_ks_1_to_5d,
            kn.color_g_ks_1d,
            kn.color_g_ks_5d
        );
        assert!(kn.at2017gfo_chi2_red.is_finite() && kn.at2017gfo_chi2_red < 25.0);
    }

    #[test]
    fn test_tde_hills_mass_exact_rt_equals_rs_threshold() {
        let m_hills = tde_hills_mass_schwarzschild_msun(1.0, 1.0);
        // Solar-type star Schwarzschild Hills mass is ~1.143e8 Msun
        assert!(
            (m_hills - 1.1434e8).abs() / 1.1434e8 < 0.01,
            "Exact solar Hills mass mismatch: {:.4e}",
            m_hills
        );
        // At M_BH = M_Hills, R_t / R_s MUST equal 1.000000
        let r_t = tde_tidal_radius_cm(m_hills, 1.0, 1.0);
        let r_s = schwarzschild_radius_cm(m_hills);
        assert!(
            (r_t / r_s - 1.0).abs() < 1e-6,
            "At M_Hills, R_t/R_s must equal 1.0, got {:.8}",
            r_t / r_s
        );
        // Above Hills mass (a_* = 0): direct capture; spinning Kerr a_* = 0.998 rescues disruption
        let diag_schw = compute_tde_diagnostics(8.3, 1.0, 0.0, 0.10);
        assert!(diag_schw.is_direct_capture_schw);
        assert!(diag_schw.is_direct_capture_kerr);
        let diag_kerr = compute_tde_diagnostics(8.3, 1.0, 0.998, 0.10);
        assert!(diag_kerr.is_direct_capture_schw);
        assert!(
            !diag_kerr.is_direct_capture_kerr,
            "Maximally spinning Kerr SMBH at 2e8 Msun should disrupt 1 Msun star outside horizon"
        );
        // Verify Mdot_peak ~ M_BH^-1/2 scaling
        let mdot_6 = tde_mdot_peak_msun_yr(1.0e6, 1.0, 1.0);
        let mdot_7 = tde_mdot_peak_msun_yr(1.0e7, 1.0, 1.0);
        let ratio = mdot_6 / mdot_7;
        assert!((ratio - 10.0_f64.sqrt()).abs() < 1e-6);
    }

    #[test]
    fn test_sedov_taylor_t_two_fifths_and_kim_ostriker_terminal_momentum() {
        // Exact Sedov-Taylor R_ST ~ t^(2/5) scaling
        let r1 = sedov_taylor_radius_pc(1.0e3, 1.0, 1.0);
        let r2 = sedov_taylor_radius_pc(1.0e4, 1.0, 1.0);
        let slope = (r2 / r1).ln() / (10.0_f64).ln();
        assert!(
            (slope - 0.4).abs() < 1e-9,
            "Sedov-Taylor power law must be exact 2/5=0.4, got {slope}"
        );
        // Exact Kim & Ostriker (2015) fiducial p_term = 2.8e5 Msun km/s at E51=1, nH=1, Z=1
        let p_fid = kim_ostriker_p_term_msun_kms(1.0, 1.0, 1.0);
        assert!((p_fid - 2.8e5).abs() < 1.0);
        // Scaling with n_H^-0.17
        let p_100 = kim_ostriker_p_term_msun_kms(1.0, 100.0, 1.0);
        assert!(((p_100 / p_fid) - 100.0_f64.powf(-0.17)).abs() < 1e-9);

        let res = compute_snr_feedback(&SnrFeedbackRequest::default(), None);
        // Shell formation at nH=1, Z=1, E51=1: t_sf = 44 kyr, R_sf ~ 22.6 pc
        assert!((res.t_sf_yr - 4.4e4).abs() < 1.0);
        assert!((res.r_sf_pc - 22.6).abs() < 0.5);
        assert!(!res.evolution.is_empty());
        assert!(!res.density_scaling.is_empty());
    }

    #[test]
    fn test_snr_pds_thermal_energy_minus_four_sevenths_and_continuity() {
        let req = SnrFeedbackRequest {
            e_sn_51: Some(1.0),
            n_h_cm3: Some(1.0),
            metallicity_zsun: Some(1.0),
            c_s_kms: Some(10.0),
            n_points: Some(220),
            ..Default::default()
        };
        let res = compute_snr_feedback(&req, None);
        let e_th_sf = 0.717 * res.e_sn_51;

        let st_pts: Vec<_> = res
            .evolution
            .iter()
            .filter(|p| p.phase == "Sedov-Taylor")
            .collect();
        let pds_pts: Vec<_> = res
            .evolution
            .iter()
            .filter(|p| p.phase == "Pressure-Driven Snowplow")
            .collect();
        let mcs_pts: Vec<_> = res
            .evolution
            .iter()
            .filter(|p| p.phase == "ISM Fade / MCS")
            .collect();

        assert!(st_pts.len() >= 2, "Expected Sedov-Taylor points");
        assert!(pds_pts.len() >= 2, "Expected PDS points");
        assert!(mcs_pts.len() >= 2, "Expected MCS points");

        // Verify E_th(t) = 0.717 * E_SN * (t / t_sf)^(-4/7) across all PDS points
        for p in &pds_pts {
            let expected = e_th_sf * (p.time_yr / res.t_sf_yr).powf(-4.0 / 7.0);
            let rel_err = (p.e_thermal_51 - expected).abs() / expected;
            assert!(
                rel_err < 1e-12,
                "PDS E_th mismatch at t={:.3e} yr: got {:.6e}, expected {:.6e}",
                p.time_yr,
                p.e_thermal_51,
                expected
            );
        }

        // Verify exact log-log slope d ln(E_th) / d ln(t) = -4/7 across PDS
        let p_first = pds_pts.first().unwrap();
        let p_last = pds_pts.last().unwrap();
        let slope = (p_last.e_thermal_51 / p_first.e_thermal_51).ln()
            / (p_last.time_yr / p_first.time_yr).ln();
        assert!(
            (slope - (-4.0 / 7.0)).abs() < 1e-12,
            "PDS thermal energy slope must be -4/7, got {slope}"
        );

        // Continuity at t_sf: Sedov-Taylor limit matches PDS limit at t_sf
        let st_last = st_pts.last().unwrap();
        let pds_at_tsf = p_first.e_thermal_51 * (p_first.time_yr / res.t_sf_yr).powf(4.0 / 7.0);
        assert!(
            (st_last.e_thermal_51 - pds_at_tsf).abs() / e_th_sf < 1e-12,
            "Discontinuity at t_sf: ST={:.6e}, PDS(t_sf+)={:.6e}",
            st_last.e_thermal_51,
            pds_at_tsf
        );

        // Continuity at t_merge: PDS limit matches MCS limit at t_merge
        let mcs_first = mcs_pts.first().unwrap();
        let pds_at_tmerge =
            p_last.e_thermal_51 * (res.t_merge_yr / p_last.time_yr).powf(-4.0 / 7.0);
        let mcs_at_tmerge =
            mcs_first.e_thermal_51 * (mcs_first.time_yr / res.t_merge_yr).powf(1.5);
        assert!(
            (pds_at_tmerge - mcs_at_tmerge).abs() / pds_at_tmerge < 1e-12,
            "Discontinuity at t_merge: PDS(t_merge-)={:.6e}, MCS(t_merge+)={:.6e}",
            pds_at_tmerge,
            mcs_at_tmerge
        );
    }

    #[test]
    fn test_exports_and_benchmarks_are_complete_and_finite() {
        let lc = compute_transient_lightcurve(&TransientLightcurveRequest::default());
        let snr = compute_snr_feedback(&SnrFeedbackRequest::default(), None);
        let csv = format_transients_csv(&lc, &snr);
        let tex = format_transients_apj_latex(&lc, &snr);
        let bib = format_transients_bibtex();
        assert!(csv.contains("time_days,l_bol_erg_s"));
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(bib.contains("@article{Arnett1982"));
        assert!(bib.contains("@article{KimOstriker2015"));

        let bm = get_transients_benchmarks();
        assert_eq!(bm.presets.len(), 5);
        assert!(bm.at2017gfo_photometry.len() >= 25);
        assert!(bm.tde_benchmarks.len() >= 4);
        assert!(!bm.hills_plane_curve.is_empty());
    }

    #[test]
    fn test_kilonova_t_floor_and_nan_transient_requests_are_safe() {
        let (l1, t1, r1) = kilonova_component_state(1.0, 0.02, 0.25, 0.5, 5.0e4);
        assert!(l1.is_finite() && t1.is_finite() && r1.is_finite());
        let (l2, t2, r2) = kilonova_component_state(1.0, 0.02, 0.25, 0.5, f64::NAN);
        assert!(l2.is_finite() && t2.is_finite() && r2.is_finite());

        let lc_req = TransientLightcurveRequest {
            redshift: Some(f64::NAN),
            m_ej_msun: Some(f64::NAN),
            m_ni_msun: Some(f64::NAN),
            e_kin_51: Some(f64::NAN),
            kappa_cgs: Some(f64::NAN),
            r0_rsun: Some(f64::NAN),
            m_blue_msun: Some(f64::NAN),
            v_blue_c: Some(f64::NAN),
            kappa_blue_cgs: Some(f64::NAN),
            m_red_msun: Some(f64::NAN),
            v_red_c: Some(f64::NAN),
            kappa_red_cgs: Some(f64::NAN),
            log10_mbh_msun: Some(f64::NAN),
            m_star_msun: Some(f64::NAN),
            bh_spin: Some(f64::NAN),
            tde_efficiency: Some(f64::NAN),
            ..Default::default()
        };
        let lc = compute_transient_lightcurve(&lc_req);
        assert!(!lc.lightcurve.is_empty());
        assert!(lc
            .lightcurve
            .iter()
            .all(|p| p.l_bol_erg_s.is_finite() && p.m_bol_abs.is_finite()));

        let snr_req = SnrFeedbackRequest {
            e_sn_51: Some(f64::NAN),
            m_ej_msun: Some(f64::NAN),
            n_h_cm3: Some(f64::NAN),
            metallicity_zsun: Some(f64::NAN),
            c_s_kms: Some(f64::NAN),
            ..Default::default()
        };
        let snr = compute_snr_feedback(&snr_req, None);
        assert!(snr.p_term_msun_kms.is_finite() && snr.r_sf_pc.is_finite());
        assert!(snr.evolution.iter().all(|p| p.radius_pc.is_finite()));
    }

    #[test]
    fn extreme_distance_mpc_is_clamped_and_json_wire_safe() {
        let req = TransientLightcurveRequest {
            distance_mpc: Some(1.0e305),
            ..Default::default()
        };
        let lc = compute_transient_lightcurve(&req);
        assert!(lc.distance_mpc.is_finite() && lc.distance_mpc <= 1.0e6);
        assert!(lc.distance_modulus.is_finite());
        assert!(lc.peak_mag_g.is_finite());
        assert!(lc.peak_mag_r.is_finite());
        assert!(lc
            .lightcurve
            .iter()
            .all(|p| p.mag_u.is_finite()
                && p.mag_g.is_finite()
                && p.mag_r.is_finite()
                && p.mag_i.is_finite()
                && p.mag_z.is_finite()
                && p.mag_y.is_finite()));
        let json = serde_json::to_string(&lc).expect("serialize TransientLightcurveResult");
        let _: TransientLightcurveResult =
            serde_json::from_str(&json).expect("round-trip deserialize TransientLightcurveResult");

        // Lower clamp boundary (0.01 Mpc) and sub-floor positive values must clamp to 0.01 Mpc
        // rather than falling back to the redshift-derived luminosity distance.
        for d_in in [0.01, 0.005] {
            let req_lo = TransientLightcurveRequest {
                distance_mpc: Some(d_in),
                ..Default::default()
            };
            let lc_lo = compute_transient_lightcurve(&req_lo);
            assert!((lc_lo.distance_mpc - 0.01).abs() < 1e-12);
            assert!(lc_lo.distance_modulus.is_finite());
        }
    }

    #[test]
    fn schwarzschild_radius_matches_published_value() {
        // IAU 2015 / CODATA 2018: R_s(1 Msun) = 2 G Msun / c^2 = 2.95325 km = 2.95325e5 cm
        let rs_sun_cm = schwarzschild_radius_cm(1.0);
        let rs_sun_km = rs_sun_cm / 1.0e5;
        assert!(
            (rs_sun_km - 2.9533).abs() < 2.0e-4,
            "R_s(1 Msun) expected 2.9533 km (2.9533e5 cm), got {rs_sun_km:.6} km"
        );
        // Linear scaling with BH mass: M87* (~6.5e9 Msun -> ~1.92e15 cm)
        let rs_1e6_cm = schwarzschild_radius_cm(1.0e6);
        assert!(((rs_1e6_cm / rs_sun_cm) - 1.0e6).abs() < 1.0e-6);
    }

    #[test]
    fn wave92b_transients_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. Popov (1993) + Kasen & Woosley (2009) plateau parity vs powf reference
        let (e, m_ej, r0, kap, m_ni) = (1.4_f64, 12.5_f64, 650.0_f64, 0.34_f64, 0.075_f64);
        let (lp, tp) = popov_sn_iip_plateau(e, m_ej, r0, kap, m_ni);
        let m10 = m_ej / 10.0;
        let r500 = r0 / 500.0;
        let k34 = kap / 0.34;
        let t_ion: f64 = 5500.0 / 5040.0;
        let lp_ref = 1.64e42
            * e.powf(5.0 / 6.0)
            * m10.powf(-0.5)
            * r500.powf(2.0 / 3.0)
            * k34.powf(-1.0 / 3.0)
            * t_ion.powf(4.0 / 3.0);
        let tp_ref = 99.0
            * e.powf(-1.0 / 6.0)
            * m10.powf(0.5)
            * r500.powf(1.0 / 6.0)
            * k34.powf(1.0 / 6.0)
            * t_ion.powf(-2.0 / 3.0)
            * (1.0 + 0.35 * (m_ni / 0.06) * e.powf(-0.5) * m10.powf(0.5) * r500.powf(-1.0))
                .powf(1.0 / 6.0);
        assert!(rel(lp, lp_ref) <= 1e-12, "Popov L_p drift: {}", rel(lp, lp_ref));
        assert!(rel(tp, tp_ref) <= 1e-12, "Popov t_p drift: {}", rel(tp, tp_ref));

        // 2. Hills mass (Schwarzschild & Kerr) parity
        let m_schw = tde_hills_mass_schwarzschild_msun(1.2, 1.15);
        let r_s_sun = 2.0 * G_CGS * MSUN_G / (C_CGS * C_CGS);
        let ratio = (1.15 * RSUN_CM) / (r_s_sun * 1.2_f64.cbrt());
        assert!(rel(m_schw, ratio.powf(1.5)) <= 1e-12);
        let m_kerr = tde_hills_mass_kerr_msun(1.2, 1.15, 0.9);
        let r_plus = 0.5 * (1.0 + (1.0 - 0.81_f64).sqrt());
        let m_kerr_ref = m_schw * r_plus.powf(-1.5) * (1.0 + 1.28 * 0.81);
        assert!(rel(m_kerr, m_kerr_ref) <= 1e-12);

        // 3. Kilonova curve + blackbody photometry parity against uncached blackbody_fnu_cgs
        let lc_kn = compute_transient_lightcurve(&TransientLightcurveRequest {
            kind: TransientKind::Kilonova,
            n_points: Some(48),
            ..Default::default()
        });
        let mid = &lc_kn.lightcurve[24];
        let (l_b, t_b, _) = kilonova_component_state(
            mid.time_days,
            lc_kn.kilonova.m_blue_msun,
            lc_kn.kilonova.v_blue_c,
            lc_kn.kilonova.kappa_blue_cgs,
            3500.0,
        );
        let (l_r, t_r, _) = kilonova_component_state(
            mid.time_days,
            lc_kn.kilonova.m_red_msun,
            lc_kn.kilonova.v_red_c,
            lc_kn.kilonova.kappa_red_cgs,
            2100.0,
        );
        let f_ref_r = blackbody_fnu_cgs(l_b, t_b, 6223.0, lc_kn.redshift, lc_kn.distance_mpc)
            + blackbody_fnu_cgs(l_r, t_r, 6223.0, lc_kn.redshift, lc_kn.distance_mpc);
        let mag_r_ref = fnu_to_ab_mag_capped(f_ref_r);
        assert!(rel(mid.mag_r, mag_r_ref) <= 1e-12, "KN mag_r drift");

        // 4. SNR density scaling parity vs direct formula
        let snr = compute_snr_feedback(&SnrFeedbackRequest::default(), None);
        for pt in &snr.density_scaling {
            let p_ref = kim_ostriker_p_term_msun_kms(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let t_ref = snr_shell_formation_time_yr(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let r_ref = sedov_taylor_radius_pc(t_ref, snr.e_sn_51, pt.n_h_cm3);
            assert!(rel(pt.p_term_z1_msun_kms, p_ref) <= 1e-12);
            assert!(rel(pt.t_sf_z1_kyr, t_ref / 1.0e3) <= 1e-12);
            assert!(rel(pt.r_sf_z1_pc, r_ref) <= 1e-12);
        }

        // 5. CSV exporter parity
        let csv = format_transients_csv(&lc_kn, &snr);
        assert!(csv.starts_with("# Cosmic Gas Studio Wave 57B"));
        assert_eq!(csv.lines().count(), 3 + lc_kn.lightcurve.len());
    }

    #[test]
    fn test_wave108c_transients_perf_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1e-30) };

        // 1. Sedov-Taylor & 56-point geometric density sweep parity
        let snr = compute_snr_feedback(
            &SnrFeedbackRequest {
                e_sn_51: Some(1.5),
                m_ej_msun: Some(10.0),
                n_h_cm3: Some(0.5),
                metallicity_zsun: Some(0.8),
                c_s_kms: Some(12.0),
                n_points: Some(120),
                use_snapshot_ism: false,
            },
            None,
        );
        for pt in &snr.evolution {
            if pt.phase == "Sedov-Taylor" {
                let r_ref = sedov_taylor_radius_pc(pt.time_yr, snr.e_sn_51, snr.n_h_cm3);
                assert!(
                    rel(pt.radius_pc, r_ref) <= 1e-12,
                    "Sedov-Taylor r_pc drift: {} vs {}",
                    pt.radius_pc,
                    r_ref
                );
            }
        }
        for pt in &snr.density_scaling {
            let p_ref = kim_ostriker_p_term_msun_kms(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let t_ref = snr_shell_formation_time_yr(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let r_ref = sedov_taylor_radius_pc(t_ref, snr.e_sn_51, pt.n_h_cm3);
            assert!(rel(pt.p_term_z1_msun_kms, p_ref) <= 1e-12);
            assert!(rel(pt.t_sf_z1_kyr, t_ref * 1.0e-3) <= 1e-12);
            assert!(rel(pt.r_sf_z1_pc, r_ref) <= 1e-12);
        }

        // 2. extract_snapshot_ism_environment select_nth_unstable_by & r_cut_sq parity
        let snap = crate::radio::generate_demo_radio_disk(512);
        let env = extract_snapshot_ism_environment(&snap);
        assert!(env.num_cells_used > 0);
        assert!(env.p16_nh_cm3 <= env.median_nh_cm3);
        assert!(env.median_nh_cm3 <= env.p84_nh_cm3);
        assert!(env.median_temp_k.is_finite() && env.median_temp_k >= 100.0);
        assert!(env.median_cs_kms.is_finite() && env.median_cs_kms >= 1.0);
    }

    #[test]
    fn test_wave108e_transients_batch64_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. Arnett diffusion early & late-time branchless Simpson parity
        for &(t_d, tau_m) in &[(12.0, 14.5), (30.0, 14.5), (95.0, 14.5)] {
            let opt = arnett_diffusion_lum_erg_s(t_d, tau_m, |tp| {
                radioactive_ni56_co56_lum_erg_s(tp, 0.6)
            });
            // Direct unoptimized Simpson reference
            let tau2 = tau_m * tau_m;
            let t2 = t_d * t_d;
            let ref_val = if t_d <= 3.0 * tau_m {
                let h = 1.0 / 96.0;
                let mut s = 0.0;
                for i in 1..=96 {
                    let w = i as f64 * h;
                    let tp = t_d * w * w;
                    let weight = if i == 96 { 1.0 } else if i & 1 == 1 { 4.0 } else { 2.0 };
                    s += weight
                        * (w * w * w)
                        * ((tp * tp - t2) / tau2).exp()
                        * radioactive_ni56_co56_lum_erg_s(tp, 0.6);
                }
                (s * (4.0 * t2 / tau2) * (h / 3.0)).max(0.0)
            } else {
                let t_lo = (t2 - 36.0 * tau2).max(0.0).sqrt();
                let h = (t_d - t_lo) / 96.0;
                let mut s = 0.0;
                for i in 0..=96 {
                    let tp = t_lo + i as f64 * h;
                    if tp <= 0.0 {
                        continue;
                    }
                    let weight = if i == 0 || i == 96 { 1.0 } else if i & 1 == 1 { 4.0 } else { 2.0 };
                    s += weight
                        * tp
                        * ((tp * tp - t2) / tau2).exp()
                        * radioactive_ni56_co56_lum_erg_s(tp, 0.6);
                }
                (s * (2.0 / tau2) * (h / 3.0)).max(0.0)
            };
            assert!(rel(opt, ref_val) <= 1e-12, "arnett parity at t={t_d}: opt={opt} ref={ref_val}");
        }

        // 2. Hoisted LSST r-band horizon parity vs direct blackbody_fnu_cgs bisection
        let (z_opt, dl_opt) = compute_lsst_r_horizon(1.4e43, 9500.0);
        let mag_ref = |z: f64| {
            let dl = transient_luminosity_distance_mpc(z);
            fnu_to_ab_mag_capped(blackbody_fnu_cgs(1.4e43, 9500.0, 6223.0, z, dl))
        };
        let mut lo = 0.0005_f64;
        let mut hi = 4.0_f64;
        for _ in 0..36 {
            let mid = 0.5 * (lo + hi);
            if mag_ref(mid) <= 24.4 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let z_ref = 0.5 * (lo + hi);
        let dl_ref = transient_luminosity_distance_mpc(z_ref);
        assert!(rel(z_opt, z_ref) <= 1e-12);
        assert!(rel(dl_opt, dl_ref) <= 1e-12);

        // 3. SNR evolution (Sedov-Taylor & PDS geometric stepping) + density sweep parity
        let snr = compute_snr_feedback(
            &SnrFeedbackRequest {
                e_sn_51: Some(1.5),
                m_ej_msun: Some(8.0),
                n_h_cm3: Some(0.5),
                metallicity_zsun: Some(0.7),
                c_s_kms: Some(12.0),
                use_snapshot_ism: false,
                n_points: Some(120),
            },
            None,
        );
        for pt in &snr.evolution {
            if pt.phase == "Sedov-Taylor" {
                let r_ref = sedov_taylor_radius_pc(pt.time_yr, snr.e_sn_51, snr.n_h_cm3);
                assert!(rel(pt.radius_pc, r_ref) <= 1e-12);
            } else if pt.phase == "Pressure-Driven Snowplow" {
                let r_ref = snr.r_sf_pc * (pt.time_yr / snr.t_sf_yr).powf(2.0 / 7.0);
                assert!(rel(pt.radius_pc, r_ref) <= 1e-12);
            }
        }
        for pt in &snr.density_scaling {
            let t_ref = snr_shell_formation_time_yr(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let r_ref = sedov_taylor_radius_pc(t_ref, snr.e_sn_51, pt.n_h_cm3);
            let p_ref = kim_ostriker_p_term_msun_kms(snr.e_sn_51, pt.n_h_cm3, 1.0);
            assert!(rel(pt.t_sf_z1_kyr, t_ref * 1e-3) <= 1e-12);
            assert!(rel(pt.r_sf_z1_pc, r_ref) <= 1e-12);
            assert!(rel(pt.p_term_z1_msun_kms, p_ref) <= 1e-12);
        }

        // 4. Snapshot ISM environment single-sort / select_nth parity
        let snap = GasSnapshot::generate_synthetic_cgm(2048, 42);
        let env = extract_snapshot_ism_environment(&snap);
        assert!(env.median_nh_cm3.is_finite() && env.p16_nh_cm3 <= env.median_nh_cm3);
        assert!(env.median_nh_cm3 <= env.p84_nh_cm3);
        assert!(env.median_z_zsun.is_finite() && env.median_temp_k.is_finite());
    }

    #[test]
    fn wave108g_transients_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Arnett diffusion convolution parity (both t <= 3*tau_m and t > 3*tau_m branches)
        let heat = |tp: f64| {
            let t = tp.max(0.0);
            let e_ni = (-t * INV_TAU_NI56_DAYS).exp();
            let e_co = (-t * INV_TAU_CO56_DAYS).exp();
            (EPS_NI56_CGS * e_ni + EPS_CO56_SCALED_CGS * (e_co - e_ni)).max(0.0)
        };
        let tau_m = 12.5_f64;
        for &t_days in &[1.5, 14.0, 35.0, 55.0, 110.0] {
            let got = arnett_diffusion_lum_erg_s(t_days, tau_m, heat);
            let tau2 = tau_m * tau_m;
            let t2 = t_days * t_days;
            let ref_val = if t_days <= 3.0 * tau_m {
                const N: usize = 96;
                let h = 1.0 / (N as f64);
                let mut s = 0.0;
                for i in 1..=N {
                    let w = (i as f64) * h;
                    let tp = t_days * w * w;
                    let val = w.powi(3) * ((tp * tp - t2) / tau2).exp() * heat(tp);
                    let wt = if i == N { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
                    s += wt * val;
                }
                (s * (4.0 * t2 / tau2) * (h / 3.0)).max(0.0)
            } else {
                let t_lo = (t2 - 36.0 * tau2).max(0.0).sqrt();
                const N: usize = 96;
                let h = (t_days - t_lo) / (N as f64);
                let mut s = 0.0;
                for i in 0..=N {
                    let tp = t_lo + (i as f64) * h;
                    if tp <= 0.0 {
                        continue;
                    }
                    let val = tp * ((tp * tp - t2) / tau2).exp() * heat(tp);
                    let wt = if i == 0 || i == N { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
                    s += wt * val;
                }
                (s * (2.0 / tau2) * (h / 3.0)).max(0.0)
            };
            assert!(
                rel(got, ref_val) <= 1e-12,
                "arnett_diffusion parity at t={t_days}: got={got:.6e} ref={ref_val:.6e}"
            );
        }

        // 2. SNR evolution & density scaling multiplicative stepping parity against direct powf
        let snr = compute_snr_feedback(
            &SnrFeedbackRequest {
                e_sn_51: Some(1.5),
                m_ej_msun: Some(6.0),
                n_h_cm3: Some(2.5),
                metallicity_zsun: Some(0.8),
                c_s_kms: Some(12.0),
                use_snapshot_ism: false,
                n_points: Some(120),
            },
            None,
        );
        for pt in &snr.evolution {
            if pt.phase == "Sedov-Taylor" {
                let r_ref = sedov_taylor_radius_pc(pt.time_yr, snr.e_sn_51, snr.n_h_cm3);
                assert!(
                    rel(pt.radius_pc, r_ref) <= 1e-12,
                    "ST radius parity at t={}: got={} ref={}",
                    pt.time_yr,
                    pt.radius_pc,
                    r_ref
                );
            } else if pt.phase == "Pressure-Driven Snowplow" {
                let r_ref = snr.r_sf_pc * (pt.time_yr / snr.t_sf_yr).powf(2.0 / 7.0);
                assert!(
                    rel(pt.radius_pc, r_ref) <= 1e-12,
                    "PDS radius parity at t={}: got={} ref={}",
                    pt.time_yr,
                    pt.radius_pc,
                    r_ref
                );
            }
        }
        for pt in &snr.density_scaling {
            let p_ref = kim_ostriker_p_term_msun_kms(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let t_ref = snr_shell_formation_time_yr(snr.e_sn_51, pt.n_h_cm3, 1.0);
            let r_ref = sedov_taylor_radius_pc(t_ref, snr.e_sn_51, pt.n_h_cm3);
            assert!(rel(pt.p_term_z1_msun_kms, p_ref) <= 1e-12);
            assert!(rel(pt.t_sf_z1_kyr, t_ref * 1.0e-3) <= 1e-12);
            assert!(rel(pt.r_sf_z1_pc, r_ref) <= 1e-12);
        }

        // 3. Binary-search interpolate_kilonova_mag parity against linear scan
        let kn = compute_kilonova_diagnostics(0.02, 0.25, 0.5, 0.045, 0.12, 10.0);
        for &tq in &[0.1, 0.25, 1.0, 3.7, 9.2, 20.0, 25.0] {
            let got = interpolate_kilonova_mag(&kn.curve_40mpc, tq, "g");
            let lin_ref = if tq <= kn.curve_40mpc[0].time_days {
                kn.curve_40mpc[0].mag_g
            } else {
                kn.curve_40mpc
                    .windows(2)
                    .find(|w| tq <= w[1].time_days)
                    .map(|w| {
                        let f = (tq - w[0].time_days) / (w[1].time_days - w[0].time_days).max(1e-9);
                        w[0].mag_g + f * (w[1].mag_g - w[0].mag_g)
                    })
                    .unwrap_or_else(|| kn.curve_40mpc.last().unwrap().mag_g)
            };
            assert!(rel(got, lin_ref) <= 1e-12, "interp parity at t={tq}");
        }
    }
}
