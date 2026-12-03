//! Cosmic Dawn, JWST High-z UV Luminosity Function, Reionization History x_HI(z)
//! & 21 cm Global Signal Studio (z = 5-20) — Pure-Rust Core Engine (Wave 59B, Issue #253).
//!
//! Implements physically calibrated, deterministic, zero-NaN Cosmic Dawn & Epoch of
//! Reionization (EoR) astrophysics:
//! - High-z UV Luminosity Function Phi(M_UV, z) (z in [5, 16], M_UV in [-23.5, -13.0])
//!   supporting Schechter & Double-Power-Law (DPL) models with redshift evolution,
//!   Meurer (1999) / IRX-beta UV dust attenuation A_UV, and Gaussian-convolved bursty
//!   star-formation UV stochasticity sigma_UV (FIRE-2 / Mason+23 / Shen+23 / Sun+23).
//! - Cosmic UV luminosity density rho_UV(z), SFRD(z), and ionizing emissivity
//!   n_dot_ion(z) = f_esc(z) * xi_ion * rho_UV(z).
//! - Exact Madau, Haardt & Rees (1999) / Robertson et al. (2015) volume-averaged ionized
//!   hydrogen fraction ODE dQ_HII/dt = n_dot_ion / <n_H> - Q_HII / t_rec(z), giving
//!   x_HI(z) = 1 - Q_HII(z), midpoint z_50, duration Delta z = z_25 - z_75, and exact
//!   CMB Thomson scattering optical depth tau_e (including He I and He II reionization at
//!   z ~ 3) compared directly against Planck 2018 (tau_e = 0.054 +/- 0.007).
//! - Cosmic Dawn 21 cm global signal delta T_b(nu) (40-220 MHz, z = 5.46-34.51) with
//!   adiabatic gas cooling + X-ray heating (f_X), Wouthuysen-Field Ly-alpha coupling
//!   x_alpha(z), collisional coupling x_c(z), spin temperature T_S(z), and SARAS-3 /
//!   REACH / PRIZM / SKA-Low sensitivity comparisons.
//! - 5 curated presets, digitized JWST/HST UVLF & x_HI(z) observational benchmarks,
//!   and RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX exporters.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Planck 2018 Flat Lambda-CDM Cosmological & Physical Constants (CGS / Mpc)
// ---------------------------------------------------------------------------

pub const PLANCK18_H0_KMS_MPC: f64 = 67.36;
pub const PLANCK18_H: f64 = 0.6736;
pub const PLANCK18_OMEGA_M: f64 = 0.3153;
pub const PLANCK18_OMEGA_L: f64 = 1.0 - PLANCK18_OMEGA_M;
pub const PLANCK18_OMEGA_B: f64 = 0.0493;
pub const PLANCK18_OMEGA_B_H2: f64 = PLANCK18_OMEGA_B * PLANCK18_H * PLANCK18_H; // 0.02237
pub const PLANCK18_OMEGA_M_H2: f64 = PLANCK18_OMEGA_M * PLANCK18_H * PLANCK18_H; // 0.14306
pub const PLANCK18_TAU_E: f64 = 0.054;
pub const PLANCK18_TAU_E_ERR: f64 = 0.007;

pub const C_LIGHT_CGS: f64 = 2.997_924_58e10; // cm s^-1
pub const G_NEWTON_CGS: f64 = 6.674_30e-8; // cm^3 g^-1 s^-2
pub const M_PROTON_CGS: f64 = 1.672_621_92e-24; // g
pub const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg K^-1
pub const SIGMA_THOMSON_CGS: f64 = 6.652_458_73e-25; // cm^2
pub const MPC_TO_CM: f64 = 3.085_677_581e24; // cm / Mpc
pub const YR_TO_S: f64 = 3.155_76e7; // s / yr
pub const GYR_TO_S: f64 = 3.155_76e16; // s / Gyr
pub const T_CMB_0_K: f64 = 2.7255; // K
pub const NU_21CM_MHZ: f64 = 1_420.405_751_768; // MHz
pub const T_STAR_21CM_K: f64 = 0.068_17; // h nu_21 / k_B in K
pub const A10_21CM_S_INV: f64 = 2.85e-15; // Einstein A10 (s^-1)

/// Primordial helium mass fraction Y_p and number ratio chi_He = n_He / n_H.
pub const Y_HE_PRIMORDIAL: f64 = 0.2454;
pub const X_H_PRIMORDIAL: f64 = 1.0 - Y_HE_PRIMORDIAL;
pub const CHI_HE: f64 = Y_HE_PRIMORDIAL / (4.0 * X_H_PRIMORDIAL); // ~0.08130

/// Madau & Dickinson (2014) UV-to-SFR conversion factor kappa_UV (M_sun yr^-1 / (erg s^-1 Hz^-1)).
pub const KAPPA_UV_MD14: f64 = 1.15e-28;

/// Hubble constant H_0 in s^-1.
pub fn hubble_0_s_inv() -> f64 {
    (PLANCK18_H0_KMS_MPC * 1.0e5) / MPC_TO_CM
}

/// Hubble parameter H(z) in s^-1 for Planck 2018 flat Lambda-CDM.
pub fn hubble_z_s_inv(z: f64) -> f64 {
    let zp1 = (1.0 + z).max(1.0);
    hubble_0_s_inv() * (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt()
}

/// Comoving mean hydrogen number density <n_H> in cm^-3 (~1.894e-7 cm^-3).
pub fn mean_nh_comoving_cm3() -> f64 {
    let h0 = hubble_0_s_inv();
    let rho_crit = 3.0 * h0 * h0 / (8.0 * std::f64::consts::PI * G_NEWTON_CGS);
    (X_H_PRIMORDIAL * PLANCK18_OMEGA_B * rho_crit) / M_PROTON_CGS
}

/// Comoving mean hydrogen number density <n_H> in Mpc^-3 (~5.565e66 Mpc^-3).
pub fn mean_nh_comoving_mpc3() -> f64 {
    mean_nh_comoving_cm3() * MPC_TO_CM * MPC_TO_CM * MPC_TO_CM
}

/// Case B hydrogen recombination coefficient alpha_B(T) in cm^3 s^-1 (Hui & Gnedin 1997 fit).
pub fn alpha_b_case_b_cm3_s(temp_k: f64) -> f64 {
    let t4 = (temp_k / 1.0e4).clamp(0.1, 10.0);
    2.59e-13 * t4.powf(-0.70)
}

/// Exact IGM hydrogen recombination timescale t_rec(z) in seconds (Madau+99 / Robertson+15).
pub fn recombination_time_s(z: f64, clumping_c_hii: f64, temp_igm_k: f64) -> f64 {
    let zp1 = (1.0 + z).max(1.0);
    let c_eff = clumping_c_hii.clamp(0.5, 30.0);
    let alpha_b = alpha_b_case_b_cm3_s(temp_igm_k);
    let nh0 = mean_nh_comoving_cm3();
    let rate = c_eff * alpha_b * (1.0 + CHI_HE) * nh0 * zp1 * zp1 * zp1;
    1.0 / rate.max(1.0e-30)
}

/// Convert rest-frame 1500 A AB absolute magnitude M_UV to monochromatic luminosity L_UV (erg s^-1 Hz^-1).
pub fn m_uv_to_l_uv_cgs(m_uv: f64) -> f64 {
    10.0_f64.powf(0.4 * (51.60 - m_uv))
}

/// Redshift-evolving IGM clumping factor C_HII(z) anchored at z = 6 (Shull+12 / Robertson+15).
pub fn clumping_factor_at_z(z: f64, c_hii_z6: f64) -> f64 {
    let base = c_hii_z6.clamp(0.5, 20.0);
    // Gentle redshift decline toward higher z as filaments are less nonlinear, floored at 1.0
    (base * ((1.0 + z) / 7.0).powf(-0.45)).clamp(1.0, 25.0)
}

/// Optional redshift-evolving escape fraction f_esc(z) = f_esc0 * ((1+z)/7)^beta_esc, clamped to [0.005, 0.95].
pub fn f_esc_at_z(z: f64, f_esc_z6: f64, f_esc_slope: f64) -> f64 {
    let base = f_esc_z6.clamp(0.005, 0.95);
    let slope = f_esc_slope.clamp(-2.0, 3.0);
    (base * ((1.0 + z) / 7.0).powf(slope)).clamp(0.005, 0.95)
}

// ---------------------------------------------------------------------------
// Data Types: Presets, UVLF Models, Requests & Results
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum UvlfModelKind {
    Schechter,
    DoublePowerLaw,
}

impl UvlfModelKind {
    pub fn id(self) -> &'static str {
        match self {
            Self::Schechter => "schechter",
            Self::DoublePowerLaw => "double_power_law",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Schechter => "Schechter + Bursty UV Stochasticity",
            Self::DoublePowerLaw => "Double Power Law (DPL) + Bursty UV",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "schechter" | "sch" => Some(Self::Schechter),
            "double_power_law" | "dpl" | "double-power-law" => Some(Self::DoublePowerLaw),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReionizationPreset {
    FiducialJwstPlanck,
    BurstyFireZ12,
    LateReionizationThesan,
    EarlyHighFesc,
    ColdIgmLowFx,
}

impl ReionizationPreset {
    pub const ALL: [Self; 5] = [
        Self::FiducialJwstPlanck,
        Self::BurstyFireZ12,
        Self::LateReionizationThesan,
        Self::EarlyHighFesc,
        Self::ColdIgmLowFx,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::FiducialJwstPlanck => "fiducial_jwst_planck",
            Self::BurstyFireZ12 => "bursty_fire_z12",
            Self::LateReionizationThesan => "late_reionization_thesan",
            Self::EarlyHighFesc => "early_high_fesc",
            Self::ColdIgmLowFx => "cold_igm_low_fx",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "fiducial_jwst_planck" | "fiducial" | "jwst_planck" | "planck18" => {
                Some(Self::FiducialJwstPlanck)
            }
            "bursty_fire_z12" | "bursty_fire" | "fire2" | "bursty" => Some(Self::BurstyFireZ12),
            "late_reionization_thesan" | "thesan" | "late_thesan" | "late" => {
                Some(Self::LateReionizationThesan)
            }
            "early_high_fesc" | "early" | "high_fesc" => Some(Self::EarlyHighFesc),
            "cold_igm_low_fx" | "cold_igm" | "low_fx" | "cold" => Some(Self::ColdIgmLowFx),
            _ => None,
        }
    }

    pub fn spec(self) -> ReionizationPresetSpec {
        match self {
            Self::FiducialJwstPlanck => ReionizationPresetSpec {
                id: self.id().to_string(),
                name: "JWST + Planck 2018 Fiducial".to_string(),
                tagline: "Balanced galaxy-driven reionization matching Planck18 tau_e ~ 0.054 and z_50 ~ 7.5".to_string(),
                uvlf_model: UvlfModelKind::Schechter,
                f_esc: 0.165,
                f_esc_slope: 0.15,
                log10_xi_ion: 25.40,
                m_uv_lim: -13.0,
                c_hii_z6: 3.0,
                sigma_uv: 0.45,
                dust_scale: 1.0,
                f_x: 1.0,
                f_alpha: 1.0,
            },
            Self::BurstyFireZ12 => ReionizationPresetSpec {
                id: self.id().to_string(),
                name: "FIRE-2 Bursty UV Stochasticity (z > 10)".to_string(),
                tagline: "Strong UV magnitude scatter sigma_UV = 1.40 mag explaining JWST z = 10-14 bright galaxy excess".to_string(),
                uvlf_model: UvlfModelKind::Schechter,
                f_esc: 0.155,
                f_esc_slope: 0.10,
                log10_xi_ion: 25.40,
                m_uv_lim: -13.0,
                c_hii_z6: 3.0,
                sigma_uv: 1.40,
                dust_scale: 0.85,
                f_x: 1.2,
                f_alpha: 1.15,
            },
            Self::LateReionizationThesan => ReionizationPresetSpec {
                id: self.id().to_string(),
                name: "THESAN Late & Rapid Reionization".to_string(),
                tagline: "Late midpoint z_50 ~ 6.7 with DPL UVLF, rapid end near z ~ 5.6, and dark-gap consistency".to_string(),
                uvlf_model: UvlfModelKind::DoublePowerLaw,
                f_esc: 0.155,
                f_esc_slope: -0.35,
                log10_xi_ion: 25.35,
                m_uv_lim: -13.5,
                c_hii_z6: 3.4,
                sigma_uv: 0.55,
                dust_scale: 1.0,
                f_x: 0.85,
                f_alpha: 0.90,
            },
            Self::EarlyHighFesc => ReionizationPresetSpec {
                id: self.id().to_string(),
                name: "Early High-f_esc Reionization".to_string(),
                tagline: "Elevated LyC escape fraction f_esc = 0.29 and hard ionizing spectra driving z_50 ~ 9.0".to_string(),
                uvlf_model: UvlfModelKind::Schechter,
                f_esc: 0.29,
                f_esc_slope: 0.35,
                log10_xi_ion: 25.50,
                m_uv_lim: -12.5,
                c_hii_z6: 2.6,
                sigma_uv: 0.65,
                dust_scale: 0.80,
                f_x: 1.45,
                f_alpha: 1.30,
            },
            Self::ColdIgmLowFx => ReionizationPresetSpec {
                id: self.id().to_string(),
                name: "Cold IGM / Weak X-Ray Heating (21 cm)".to_string(),
                tagline: "Suppressed high-z X-ray binary heating (f_X = 0.05) yielding a deep Cosmic Dawn 21 cm trough".to_string(),
                uvlf_model: UvlfModelKind::Schechter,
                f_esc: 0.165,
                f_esc_slope: 0.15,
                log10_xi_ion: 25.40,
                m_uv_lim: -13.0,
                c_hii_z6: 3.0,
                sigma_uv: 0.45,
                dust_scale: 1.0,
                f_x: 0.05,
                f_alpha: 1.0,
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationPresetSpec {
    pub id: String,
    pub name: String,
    pub tagline: String,
    pub uvlf_model: UvlfModelKind,
    pub f_esc: f64,
    pub f_esc_slope: f64,
    pub log10_xi_ion: f64,
    pub m_uv_lim: f64,
    pub c_hii_z6: f64,
    pub sigma_uv: f64,
    pub dust_scale: f64,
    pub f_x: f64,
    pub f_alpha: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationRequest {
    pub preset: ReionizationPreset,
    pub uvlf_model: Option<UvlfModelKind>,
    pub f_esc: Option<f64>,
    pub f_esc_slope: Option<f64>,
    pub log10_xi_ion: Option<f64>,
    pub m_uv_lim: Option<f64>,
    pub c_hii_z6: Option<f64>,
    pub sigma_uv: Option<f64>,
    pub dust_scale: Option<f64>,
    pub f_x: Option<f64>,
    pub f_alpha: Option<f64>,
}

impl Default for ReionizationRequest {
    fn default() -> Self {
        Self {
            preset: ReionizationPreset::FiducialJwstPlanck,
            uvlf_model: None,
            f_esc: None,
            f_esc_slope: None,
            log10_xi_ion: None,
            m_uv_lim: None,
            c_hii_z6: None,
            sigma_uv: None,
            dust_scale: None,
            f_x: None,
            f_alpha: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationHistoryPoint {
    pub z: f64,
    pub age_gyr: f64,
    pub q_hii: f64,
    pub x_hi: f64,
    pub log10_rho_uv: f64,
    pub sfrd_msun_yr_mpc3: f64,
    pub log10_n_dot_ion: f64,
    pub log10_n_dot_rec: f64,
    pub t_rec_gyr: f64,
    pub c_hii: f64,
    pub f_esc_z: f64,
    pub tau_e_cumulative: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UvlfCurvePoint {
    pub m_uv: f64,
    pub log10_phi_intrinsic: f64,
    pub log10_phi_observed: f64,
    pub log10_phi_no_burst: f64,
    pub a_uv_mag: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UvlfRedshiftSlice {
    pub z: f64,
    pub m_star: f64,
    pub log10_phi_star: f64,
    pub alpha_faint: f64,
    pub sigma_uv_eff: f64,
    pub log10_rho_uv: f64,
    pub sfrd_msun_yr_mpc3: f64,
    pub points: Vec<UvlfCurvePoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Global21cmPoint {
    pub nu_mhz: f64,
    pub z: f64,
    pub x_hi: f64,
    pub t_gamma_k: f64,
    pub t_k_k: f64,
    pub t_s_k: f64,
    pub x_c: f64,
    pub x_alpha: f64,
    pub delta_tb_mk: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PresetComparisonRow {
    pub preset_id: String,
    pub preset_name: String,
    pub uvlf_model_id: String,
    pub f_esc: f64,
    pub log10_xi_ion: f64,
    pub sigma_uv: f64,
    pub f_x: f64,
    pub z_50: f64,
    pub delta_z: f64,
    pub tau_e: f64,
    pub tau_planck_sigma: f64,
    pub t21_min_mk: f64,
    pub nu_min_mhz: f64,
    pub chi2_xhi: f64,
    pub chi2_uvlf_z12: f64,
    pub chi2_total: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationResult {
    pub preset_id: String,
    pub preset_name: String,
    pub uvlf_model_id: String,
    pub uvlf_model_label: String,
    pub f_esc: f64,
    pub f_esc_slope: f64,
    pub log10_xi_ion: f64,
    pub m_uv_lim: f64,
    pub c_hii_z6: f64,
    pub sigma_uv: f64,
    pub dust_scale: f64,
    pub f_x: f64,
    pub f_alpha: f64,

    // Key Reionization Milestones & Planck18 Comparison
    pub z_25: f64,
    pub z_50: f64,
    pub z_75: f64,
    pub z_end_99: f64,
    pub delta_z_25_75: f64,
    pub tau_e: f64,
    pub planck18_tau_e: f64,
    pub planck18_tau_e_err: f64,
    pub tau_e_planck_sigma: f64,
    pub x_hi_at_z6: f64,
    pub x_hi_at_z8: f64,
    pub x_hi_at_z10: f64,
    pub log10_rho_uv_z6: f64,
    pub log10_rho_uv_z12: f64,
    pub bright_z12_boost_dex: f64,

    // 21 cm Global Signal Diagnostics
    pub t21_min_mk: f64,
    pub nu_min_mhz: f64,
    pub z_min_21cm: f64,
    pub t21_peak_emission_mk: f64,
    pub nu_peak_emission_mhz: f64,
    pub z_heating_transition: f64,
    pub z_lya_coupling: f64,

    // Observational Goodness-of-Fit Scorecard
    pub chi2_xhi: f64,
    pub n_xhi_constraints: usize,
    pub chi2_uvlf_z12: f64,
    pub n_uvlf_z12_points: usize,
    pub chi2_tau_planck: f64,
    pub chi2_total: f64,

    // Arrays
    pub history: Vec<ReionizationHistoryPoint>,
    pub uvlf_slices: Vec<UvlfRedshiftSlice>,
    pub global_21cm: Vec<Global21cmPoint>,
    pub preset_comparison: Vec<PresetComparisonRow>,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Observational Benchmarks & BibTeX Types
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct UvlfObsPoint {
    pub z: f64,
    pub m_uv: f64,
    pub log10_phi: f64,
    pub err_lo: f64,
    pub err_hi: f64,
    pub survey: String,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XhiObsConstraint {
    pub z: f64,
    pub x_hi: f64,
    pub err_lo: f64,
    pub err_hi: f64,
    pub is_upper_limit: bool,
    pub is_lower_limit: bool,
    pub probe: String,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Radio21cmExperiment {
    pub id: String,
    pub name: String,
    pub nu_min_mhz: f64,
    pub nu_max_mhz: f64,
    pub noise_rms_mk: f64,
    pub status: String,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationBibtexRef {
    pub key: String,
    pub authors: String,
    pub year: u16,
    pub title: String,
    pub journal: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReionizationBenchmarksBundle {
    pub presets: Vec<ReionizationPresetSpec>,
    pub planck18_tau_e: f64,
    pub planck18_tau_e_err: f64,
    pub uvlf_points: Vec<UvlfObsPoint>,
    pub xhi_constraints: Vec<XhiObsConstraint>,
    pub radio_experiments: Vec<Radio21cmExperiment>,
    pub bibtex_refs: Vec<ReionizationBibtexRef>,
}

// ---------------------------------------------------------------------------
// High-z UV Luminosity Function Physics
// ---------------------------------------------------------------------------

/// Redshift-evolving base UVLF parameters (M_star, log10_phi_star, alpha, beta_dpl)
/// calibrated to Bouwens et al. (2021) HST (z=5-9) and Harikane+23 / Robertson+24 JADES (z=10-14).
pub fn uvlf_base_params(z: f64) -> (f64, f64, f64, f64) {
    let dz = z - 6.0;
    let m_star = (-21.02 + 0.025 * dz).clamp(-21.4, -20.2);
    let log10_phi_star = -3.36 - 0.245 * dz - 0.0055 * dz * dz;
    // Smooth C-infinity tanh saturation of faint-end slope toward -2.30 at high z (no kink at z=13)
    let alpha = -1.91 - 0.39 * ((0.055 * dz) / 0.39).tanh();
    let beta_dpl = -4.25;
    (m_star, log10_phi_star, alpha, beta_dpl)
}

/// UV continuum slope beta_UV(M_UV, z) (Bouwens+14 / Cullen+23) and Meurer (1999) IRX-beta dust A_UV (mag).
pub fn uv_dust_attenuation_mag(m_uv: f64, z: f64, dust_scale: f64) -> f64 {
    let scale = dust_scale.clamp(0.0, 2.5);
    if scale <= 1.0e-6 {
        return 0.0;
    }
    let beta_uv = (-2.02 - 0.14 * (m_uv + 19.5) - 0.065 * (z - 6.0)).clamp(-2.70, -0.90);
    let a_uv_meurer = (4.43 + 1.99 * beta_uv).max(0.0);
    (a_uv_meurer * scale).clamp(0.0, 2.5)
}

/// Effective bursty UV magnitude stochasticity sigma_UV(z) (mag).
/// Models rising star-formation burstiness at z > 6 (FIRE-2 Sun+23 / Mason+23 / Shen+23).
pub fn effective_sigma_uv(z: f64, sigma_uv_param: f64) -> f64 {
    let s = sigma_uv_param.clamp(0.0, 2.2);
    if s <= 1.0e-6 {
        return 0.0;
    }
    // Gentle growth with redshift so sigma_uv boosts z >= 10 bright end while respecting z=6 HST constraints
    let z_weight = (0.48 + 0.52 * ((z - 5.0) / 7.0).clamp(0.0, 1.35)).clamp(0.45, 1.25);
    (s * z_weight).clamp(0.0, 2.2)
}

/// Precomputed redshift-invariant UVLF parameters (Schechter / Double Power Law).
#[derive(Clone, Copy)]
struct UvlfZParams {
    m_star: f64,
    alpha_p1_04_ln10: f64,
    beta_p1_04_ln10: f64,
    schechter_pref: f64,
    dpl_pref: f64,
}

impl UvlfZParams {
    const LN10_04: f64 = 0.4 * std::f64::consts::LN_10;
    const CLAMP_NEG20_LN10: f64 = -20.0 * std::f64::consts::LN_10;
    const CLAMP_1_8_LN10: f64 = 1.8 * std::f64::consts::LN_10;
    const CLAMP_NEG30_LN10: f64 = -30.0 * std::f64::consts::LN_10;
    const CLAMP_20_LN10: f64 = 20.0 * std::f64::consts::LN_10;
    const CLAMP_30_LN10: f64 = 30.0 * std::f64::consts::LN_10;

    #[inline]
    fn new(z: f64) -> Self {
        let (m_star, log10_phi_star, alpha, beta_dpl) = uvlf_base_params(z);
        let ln10 = std::f64::consts::LN_10;
        let phi_star = (log10_phi_star * ln10).exp();
        Self {
            m_star,
            alpha_p1_04_ln10: Self::LN10_04 * (alpha + 1.0),
            beta_p1_04_ln10: Self::LN10_04 * (beta_dpl + 1.0),
            schechter_pref: Self::LN10_04 * phi_star,
            dpl_pref: phi_star * 0.68,
        }
    }

    #[inline]
    fn eval_raw(&self, m_uv: f64, model: UvlfModelKind) -> f64 {
        let dm = self.m_star - m_uv; // > 0 for bright galaxies (M < M_star)

        let phi = match model {
            UvlfModelKind::Schechter => {
                let x = (Self::LN10_04 * dm)
                    .clamp(Self::CLAMP_NEG20_LN10, Self::CLAMP_1_8_LN10)
                    .exp();
                let power_ln = (dm * self.alpha_p1_04_ln10)
                    .clamp(Self::CLAMP_NEG30_LN10, Self::CLAMP_20_LN10);
                self.schechter_pref * (power_ln - x).exp()
            }
            UvlfModelKind::DoublePowerLaw => {
                // Bowler+20 / Harikane+23 DPL: Phi(M) = phi_star / (10^(0.4*(alpha+1)*(M-M*)) + 10^(0.4*(beta+1)*(M-M*)))
                let m_minus_mstar = -dm;
                let t_faint = (self.alpha_p1_04_ln10 * m_minus_mstar)
                    .clamp(Self::CLAMP_NEG30_LN10, Self::CLAMP_30_LN10)
                    .exp();
                let t_bright = (self.beta_p1_04_ln10 * m_minus_mstar)
                    .clamp(Self::CLAMP_NEG30_LN10, Self::CLAMP_30_LN10)
                    .exp();
                // Scale normalization slightly to match Schechter knee density at M = M*
                self.dpl_pref / (t_faint + t_bright).max(1.0e-30)
            }
        };
        if phi.is_finite() {
            phi.max(1.0e-30)
        } else {
            1.0e-30
        }
    }
}

/// Precomputed 25-point Gaussian quadrature nodes `u_i = offset / sigma` and weights
/// `w_trap * (du / sqrt(2*pi)) * exp(-0.5 * u_i^2)` (independent of `sigma`).
fn uvlf_gauss_quad_table() -> &'static [(f64, f64); 25] {
    static TABLE: std::sync::OnceLock<[(f64, f64); 25]> = std::sync::OnceLock::new();
    TABLE.get_or_init(|| {
        const N_QUAD: usize = 25;
        let du = 8.4 / ((N_QUAD - 1) as f64);
        let inv_sqrt_2pi = 1.0 / (2.0 * std::f64::consts::PI).sqrt();
        let mut out = [(0.0_f64, 0.0_f64); N_QUAD];
        for (i, slot) in out.iter_mut().enumerate() {
            let u = -4.2 + (i as f64) * du;
            let w_trap = if i == 0 || i == N_QUAD - 1 { 0.5 } else { 1.0 };
            let weight = w_trap * inv_sqrt_2pi * (-0.5 * u * u).exp() * du;
            *slot = (u, weight);
        }
        out
    })
}

/// Unconvolved intrinsic UVLF Phi_0(M_UV, z) in Mpc^-3 mag^-1 (Schechter or DPL).
pub fn uvlf_intrinsic_raw(m_uv: f64, z: f64, model: UvlfModelKind) -> f64 {
    UvlfZParams::new(z).eval_raw(m_uv, model)
}

#[inline]
fn evaluate_uvlf_with_params(
    m_eval: f64,
    z_params: &UvlfZParams,
    model: UvlfModelKind,
    sigma: f64,
) -> f64 {
    if sigma < 0.02 {
        return z_params.eval_raw(m_eval, model);
    }

    // 25-point quadrature over [-4.2 sigma, +4.2 sigma] with Shen+23 Eq. 7 mean-luminosity-conserving
    // log-normal shift (+0.5 * 0.4 * ln(10) * sigma^2) so faint-end normalization is preserved while
    // Eddington bias strongly boosts the exponential bright end at z >= 10.
    let mean_lum_shift = 0.5 * 0.4 * std::f64::consts::LN_10 * sigma * sigma;
    let m_center = m_eval - mean_lum_shift;
    let quad = uvlf_gauss_quad_table();

    let mut sum = 0.0;
    for &(u, weight) in quad {
        let m_prime = m_center + u * sigma;
        let phi_prime = z_params.eval_raw(m_prime, model);
        sum += phi_prime * weight;
    }

    if sum.is_finite() {
        sum.max(1.0e-30)
    } else {
        1.0e-30
    }
}

/// Evaluate bursty Gaussian-convolved UVLF Phi(M_UV, z) in Mpc^-3 mag^-1.
/// When `apply_dust` is true, applies Meurer/IRX-beta attenuation shifting bright observed galaxies.
pub fn evaluate_uvlf(
    m_uv: f64,
    z: f64,
    model: UvlfModelKind,
    sigma_uv_param: f64,
    dust_scale: f64,
    apply_dust: bool,
) -> f64 {
    let m_eval = if apply_dust {
        let a_uv = uv_dust_attenuation_mag(m_uv, z, dust_scale);
        m_uv - a_uv
    } else {
        m_uv
    };
    let z_params = UvlfZParams::new(z);
    let sigma = effective_sigma_uv(z, sigma_uv_param);
    evaluate_uvlf_with_params(m_eval, &z_params, model, sigma)
}

/// Integrate cosmic UV luminosity density rho_UV(z) = integral_{-24.5}^{M_lim} L_UV(M) * Phi(M, z) dM
/// in erg s^-1 Hz^-1 Mpc^-3.
pub fn integrate_rho_uv_cgs_mpc3(
    z: f64,
    model: UvlfModelKind,
    m_uv_lim: f64,
    sigma_uv_param: f64,
    _dust_scale: f64,
) -> f64 {
    let m_min = -24.5;
    let m_max = m_uv_lim.clamp(-20.0, -9.0);
    if m_max <= m_min + 0.1 {
        return 1.0e20;
    }
    const N_STEPS: usize = 48;
    let dm = (m_max - m_min) / (N_STEPS as f64);
    let z_params = UvlfZParams::new(z);
    let sigma = effective_sigma_uv(z, sigma_uv_param);
    let l_uv_step = 10.0_f64.powf(-0.4 * dm);
    let mut l_uv = m_uv_to_l_uv_cgs(m_min);
    let mut integral = 0.0;

    for i in 0..=N_STEPS {
        let m = m_min + (i as f64) * dm;
        let w = if i == 0 || i == N_STEPS { 0.5 } else { 1.0 };
        let phi = evaluate_uvlf_with_params(m, &z_params, model, sigma);
        integral += w * l_uv * phi;
        l_uv *= l_uv_step;
    }
    integral *= dm;

    if integral.is_finite() {
        integral.max(1.0e18)
    } else {
        1.0e18
    }
}

/// Cosmic age t(z) in Gyr for Planck 2018 flat Lambda-CDM (analytical closed form).
pub fn cosmic_age_gyr(z: f64) -> f64 {
    let zp1 = (1.0 + z).max(1.0);
    let ratio = (PLANCK18_OMEGA_L / PLANCK18_OMEGA_M).sqrt() * zp1.powf(-1.5);
    let t_s = (2.0 / (3.0 * hubble_0_s_inv() * PLANCK18_OMEGA_L.sqrt())) * ratio.asinh();
    t_s / GYR_TO_S
}

// ---------------------------------------------------------------------------
// Reionization History ODE & CMB Optical Depth tau_e
// ---------------------------------------------------------------------------

/// Precomputed low-redshift CMB Thomson optical depth contribution $\tau_e(z \in [0, 4])$,
/// which depends only on Planck 2018 cosmological constants and smooth He II reionization.
fn tau_e_below_z4() -> f64 {
    static TAU_LOWZ: OnceLock<f64> = OnceLock::new();
    *TAU_LOWZ.get_or_init(|| {
        let prefactor = C_LIGHT_CGS * SIGMA_THOMSON_CGS * mean_nh_comoving_cm3();
        let dtau_dz_full = |z: f64| -> f64 {
            let zp1 = 1.0 + z;
            let f_heii = 1.0 / (1.0 + ((z - 3.0) / 0.25).exp());
            let ne_factor = 1.0 + CHI_HE * (1.0 + f_heii);
            prefactor * (zp1 * zp1 / hubble_z_s_inv(z)) * ne_factor
        };
        let mut tau_below_4 = 0.0;
        const N_LOWZ: usize = 200;
        let dz_low = 4.0 / (N_LOWZ as f64);
        let mut prev = dtau_dz_full(0.0);
        for i in 0..N_LOWZ {
            let z0 = (i as f64) * dz_low;
            let z1 = z0 + dz_low;
            let zm = 0.5 * (z0 + z1);
            let next = dtau_dz_full(z1);
            tau_below_4 += (dz_low / 6.0) * (prev + 4.0 * dtau_dz_full(zm) + next);
            prev = next;
        }
        tau_below_4
    })
}

/// Solve Madau, Haardt & Rees (1999) / Robertson et al. (2015) ODE from z = 20 down to z = 4:
/// dQ_HII/dt = n_dot_ion(z) / <n_H> - Q_HII / t_rec(z).
#[allow(clippy::too_many_arguments)]
fn solve_reionization_history(
    model: UvlfModelKind,
    f_esc: f64,
    f_esc_slope: f64,
    log10_xi_ion: f64,
    m_uv_lim: f64,
    c_hii_z6: f64,
    sigma_uv: f64,
    dust_scale: f64,
) -> Vec<ReionizationHistoryPoint> {
    let z_max = 20.0;
    let z_min = 4.0;
    const N_GRID: usize = 160; // dz = 0.10
    let dz_out = (z_max - z_min) / (N_GRID as f64);
    let nh0_cm3 = mean_nh_comoving_cm3();
    let nh_mpc3 = nh0_cm3 * MPC_TO_CM * MPC_TO_CM * MPC_TO_CM;
    let inv_nh_mpc3 = 1.0 / nh_mpc3;
    let xi_ion = 10.0_f64.powf(log10_xi_ion.clamp(24.0, 26.5));
    let t_igm_k = 2.0e4;
    let rec_rate_pref = alpha_b_case_b_cm3_s(t_igm_k) * (1.0 + CHI_HE) * nh0_cm3;
    let c_hii_base = c_hii_z6.clamp(0.5, 20.0);
    let f_esc_base = f_esc.clamp(0.005, 0.95);
    let f_esc_exp = f_esc_slope.clamp(-2.0, 3.0);

    // Precompute log(rho_UV) on 33 smooth knots (dz = 0.5 from z = 20 down to z = 4) and
    // linearly interpolate in log-space onto N_SUB = 320 on the stack (avoiding redundant ln/exp).
    const N_KNOTS: usize = 32;
    let dz_knot = (z_max - z_min) / (N_KNOTS as f64);
    let inv_dz_knot = 1.0 / dz_knot;
    let mut log_rho_knots = [0.0_f64; N_KNOTS + 1];
    for (i, slot) in log_rho_knots.iter_mut().enumerate() {
        let z = z_max - (i as f64) * dz_knot;
        *slot = integrate_rho_uv_cgs_mpc3(z, model, m_uv_lim, sigma_uv, dust_scale)
            .max(1.0e18)
            .ln();
    }

    const N_SUB: usize = 320;
    let dz_sub = (z_max - z_min) / (N_SUB as f64);
    let mut log_rho_sub = [0.0_f64; N_SUB + 1];
    for (i, slot) in log_rho_sub.iter_mut().enumerate() {
        let z = z_max - (i as f64) * dz_sub;
        let kf = ((z_max - z) * inv_dz_knot).clamp(0.0, N_KNOTS as f64);
        let k0 = (kf.floor() as usize).min(N_KNOTS - 1);
        let frac = kf - (k0 as f64);
        *slot = log_rho_knots[k0] + frac * (log_rho_knots[k0 + 1] - log_rho_knots[k0]);
    }

    const INV_7: f64 = 1.0 / 7.0;
    // Factor out redshift-only ionization and recombination rates per unit downward dz
    // so RK4 reuses the midpoint rate across k2/k3 and the endpoint rate across adjacent steps
    // (halving powf/exp/Hubble evaluations from 1,280 to 641), and shares ln((1+z)/7) across
    // f_esc(z) and C_HII(z).
    let rates_at_z = |z: f64, log_rho_uv: f64| -> (f64, f64) {
        let zp1 = (1.0 + z).max(1.0);
        let dt_ds = 1.0 / (zp1 * hubble_z_s_inv(z));
        let rho_uv = log_rho_uv.exp();
        let ln_zp1_7 = (zp1 * INV_7).ln();
        let fesc_z = (f_esc_base * (f_esc_exp * ln_zp1_7).exp()).clamp(0.005, 0.95);
        let n_dot_ion = fesc_z * xi_ion * rho_uv;
        let c_z = (c_hii_base * (-0.45 * ln_zp1_7).exp()).clamp(1.0, 25.0);
        let rec_rate = (c_z * rec_rate_pref * zp1 * zp1 * zp1).max(1.0e-30);
        (n_dot_ion * inv_nh_mpc3 * dt_ds, rec_rate * dt_ds)
    };

    // Integrate Q_HII(z) from z = 20 -> 4 with RK4 starting from a neutral IGM
    let mut q_sub = [0.0_f64; N_SUB + 1];
    let mut q = 0.0;
    q_sub[0] = q;
    let h = dz_sub;
    let half_h = 0.5 * h;
    let h_6 = h / 6.0;
    let mut cur_rates = rates_at_z(z_max, log_rho_sub[0]);
    for i in 0..N_SUB {
        let z = z_max - (i as f64) * h;
        let (ion0, rec0) = cur_rates;
        let k1 = ion0 - q * rec0;

        let log_rho_mid = 0.5 * (log_rho_sub[i] + log_rho_sub[i + 1]);
        let (ion_m, rec_m) = rates_at_z(z - half_h, log_rho_mid);
        let q2 = (q + half_h * k1).clamp(0.0, 1.0);
        let k2 = ion_m - q2 * rec_m;
        let q3 = (q + half_h * k2).clamp(0.0, 1.0);
        let k3 = ion_m - q3 * rec_m;

        let next_rates = rates_at_z(z - h, log_rho_sub[i + 1]);
        let (ion1, rec1) = next_rates;
        let q4 = (q + h * k3).clamp(0.0, 1.0);
        let k4 = ion1 - q4 * rec1;

        let q_next = q + h_6 * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
        // Ensure physical volume-fraction bounds [0, 1] without forcing monotonicity
        // when recombination exceeds ionization (dQ_HII/dt < 0).
        if q_next.is_finite() {
            q = q_next.clamp(0.0, 1.0);
        }
        q_sub[i + 1] = q;
        cur_rates = next_rates;
    }

    // Compute exact CMB Thomson optical depth tau_e(z) integrating from z = 0 up to z = 20
    // Step 1: cached z = 0..4 contribution
    let prefactor = C_LIGHT_CGS * SIGMA_THOMSON_CGS * nh0_cm3;
    let dtau_dz = |z: f64, q_val: f64| -> f64 {
        let zp1 = 1.0 + z;
        let f_heii = 1.0 / (1.0 + ((z - 3.0) / 0.25).exp());
        let ne_factor = 1.0 + CHI_HE * (1.0 + f_heii);
        prefactor * (zp1 * zp1 / hubble_z_s_inv(z)) * q_val * ne_factor
    };

    // Step 2: Cumulative tau_e from z = 4 up to z = 20 on the sub-grid (reuse shared endpoints)
    let mut tau_sub = [0.0_f64; N_SUB + 1];
    tau_sub[N_SUB] = tau_e_below_z4();
    let mut prev_dtau = dtau_dz(z_min, q_sub[N_SUB]);
    for i in (0..N_SUB).rev() {
        let z_hi = z_max - (i as f64) * dz_sub;
        let z_lo = z_max - ((i + 1) as f64) * dz_sub;
        let z_mid = 0.5 * (z_lo + z_hi);
        let q_hi = q_sub[i];
        let q_lo = q_sub[i + 1];
        let q_mid = 0.5 * (q_lo + q_hi);
        let next_dtau = dtau_dz(z_hi, q_hi);
        let dtau = h_6 * (prev_dtau + 4.0 * dtau_dz(z_mid, q_mid) + next_dtau);
        tau_sub[i] = tau_sub[i + 1] + dtau;
        prev_dtau = next_dtau;
    }

    // Emit output points ordered from z = 4.0 to z = 20.0 (161 points, dz = 0.1)
    let mut history = Vec::with_capacity(N_GRID + 1);
    let inv_gyr_to_s = 1.0 / GYR_TO_S;
    for k in 0..=N_GRID {
        let z = z_min + (k as f64) * dz_out;
        let sub_idx = N_SUB - 2 * k;
        let q_val = q_sub[sub_idx].clamp(0.0, 1.0);
        let x_hi = (1.0 - q_val).clamp(0.0, 1.0);
        let ln_rho_uv = log_rho_sub[sub_idx];
        let rho_uv = ln_rho_uv.exp();
        let sfrd = rho_uv * KAPPA_UV_MD14;
        let fesc_z = f_esc_at_z(z, f_esc, f_esc_slope);
        let n_dot_ion = (fesc_z * xi_ion * rho_uv).max(1.0e30);
        let c_z = clumping_factor_at_z(z, c_hii_z6);
        let t_rec_s = recombination_time_s(z, c_z, t_igm_k);
        // Equilibrium recombination rate density needed to sustain fully ionized IGM: <n_H> / t_rec(z)
        let n_dot_rec = (nh_mpc3 / t_rec_s).max(1.0e30);

        history.push(ReionizationHistoryPoint {
            z,
            age_gyr: cosmic_age_gyr(z),
            q_hii: q_val,
            x_hi,
            log10_rho_uv: ln_rho_uv * std::f64::consts::LOG10_E,
            sfrd_msun_yr_mpc3: sfrd,
            log10_n_dot_ion: n_dot_ion.log10(),
            log10_n_dot_rec: n_dot_rec.log10(),
            t_rec_gyr: t_rec_s * inv_gyr_to_s,
            c_hii: c_z,
            f_esc_z: fesc_z,
            tau_e_cumulative: tau_sub[sub_idx],
        });
    }

    history
}

/// Linearly interpolate redshift where x_HI(z) crosses `target_xhi` (history sorted by increasing z).
fn find_crossing_z(history: &[ReionizationHistoryPoint], target_xhi: f64) -> f64 {
    if history.is_empty() {
        return 7.5;
    }
    for win in history.windows(2) {
        let a = &win[0];
        let b = &win[1];
        if (a.x_hi <= target_xhi && b.x_hi >= target_xhi)
            || (a.x_hi >= target_xhi && b.x_hi <= target_xhi)
        {
            let denom = b.x_hi - a.x_hi;
            if denom.abs() < 1.0e-12 {
                return 0.5 * (a.z + b.z);
            }
            let frac = ((target_xhi - a.x_hi) / denom).clamp(0.0, 1.0);
            return a.z + frac * (b.z - a.z);
        }
    }
    if history.last().is_some_and(|p| p.x_hi < target_xhi) {
        history.last().unwrap().z
    } else {
        history.first().unwrap().z
    }
}

fn interp_xhi_from_history(history: &[ReionizationHistoryPoint], z: f64) -> f64 {
    if history.is_empty() {
        return 1.0;
    }
    if z <= history[0].z {
        return history[0].x_hi;
    }
    let last = history.last().unwrap();
    if z >= last.z {
        return 1.0 - (1.0 - last.x_hi) * (-(z - last.z) * 0.5).exp();
    }
    let dz = history[1].z - history[0].z;
    let idx_f = ((z - history[0].z) / dz).clamp(0.0, (history.len() - 1) as f64);
    let i0 = (idx_f.floor() as usize).min(history.len() - 2);
    let frac = idx_f - (i0 as f64);
    (history[i0].x_hi + frac * (history[i0 + 1].x_hi - history[i0].x_hi)).clamp(0.0, 1.0)
}

// ---------------------------------------------------------------------------
// 21 cm Global Signal Physics (40 - 220 MHz, z = 5.46 - 34.51)
// ---------------------------------------------------------------------------

/// Collisional de-excitation rate coefficient kappa_10^{H-H}(T_K) in cm^3 s^-1
/// (Zygelman 2005 / Kuhlen et al. 2006 / Pritchard & Loeb 2012 analytical fit).
pub fn kappa_hh_10_cm3_s(temp_k: f64) -> f64 {
    let t = temp_k.clamp(1.0, 1.0e5);
    3.1e-11 * t.powf(0.357) * (-32.0 / t).exp()
}

/// Compute Cosmic Dawn & EoR 21 cm global signal delta T_b(nu) from 40 to 220 MHz.
fn compute_global_21cm_signal(
    history: &[ReionizationHistoryPoint],
    f_x: f64,
    f_alpha: f64,
) -> (Vec<Global21cmPoint>, f64, f64, f64, f64, f64, f64, f64) {
    // Integrate IGM kinetic temperature T_K(z) from z = 40 down to z = 4.5
    let z_start = 40.0;
    let z_end = 4.5;
    const N_TK: usize = 710; // dz = 0.05
    let dz = (z_start - z_end) / (N_TK as f64);

    let nh0_cm3 = mean_nh_comoving_cm3();
    let f_x_eff = f_x.clamp(0.005, 25.0);
    let f_alpha_eff = f_alpha.clamp(0.05, 10.0);

    // Reuse already-computed history SFRD(z) for z <= 20 (nanosecond log-interpolation)
    // and smooth exponential continuation for Cosmic Dawn z in (20, 40].
    let sfrd_z20 = history
        .last()
        .map_or(1.0e-5, |p| p.sfrd_msun_yr_mpc3)
        .max(1.0e-12);
    let sfrd_z18 = history
        .iter()
        .find(|p| (p.z - 18.0).abs() < 0.06)
        .map_or(sfrd_z20 * 3.0, |p| p.sfrd_msun_yr_mpc3)
        .max(1.0e-12);
    let highz_slope = ((sfrd_z18 / sfrd_z20).ln() / 2.0).clamp(0.35, 1.15);

    // Precompute ln(SFRD) for history once to avoid redundant ln() calls during grid filling
    let log_hist_sfrd: Vec<f64> = history
        .iter()
        .map(|p| p.sfrd_msun_yr_mpc3.max(1.0e-14).ln())
        .collect();
    let inv_dz_h = if history.len() >= 2 {
        1.0 / (history[1].z - history[0].z)
    } else {
        1.0
    };
    let ln_sfrd_z20 = sfrd_z20.ln();
    let ln_sfrd_floor = 1.0e-14_f64.ln();

    let interp_history_log_sfrd = |zq: f64| -> f64 {
        if history.is_empty() {
            return 1.0e-5_f64.ln();
        }
        if zq <= history[0].z || history.len() < 2 {
            return log_hist_sfrd[0];
        }
        let idx_f = ((zq - history[0].z) * inv_dz_h).clamp(0.0, (history.len() - 1) as f64);
        let i0 = (idx_f.floor() as usize).min(history.len() - 2);
        let frac = idx_f - (i0 as f64);
        log_hist_sfrd[i0] + frac * (log_hist_sfrd[i0 + 1] - log_hist_sfrd[i0])
    };

    let mut sfrd_grid = [0.0_f64; N_TK + 1];
    let mut log_sfrd_grid = [0.0_f64; N_TK + 1];
    for i in 0..=N_TK {
        let z = z_start - (i as f64) * dz;
        let log_sfrd = if z <= 20.0 {
            interp_history_log_sfrd(z)
        } else {
            ln_sfrd_z20 - highz_slope * (z - 20.0)
        }
        .max(ln_sfrd_floor);
        log_sfrd_grid[i] = log_sfrd;
        sfrd_grid[i] = log_sfrd.exp();
    }

    // Initial adiabatic gas temperature at z = 40 (decoupled from CMB at z_dec ~ 150)
    let z_dec = 150.0;
    let mut tk_grid = [0.0_f64; N_TK + 1];
    let mut tk = T_CMB_0_K * (1.0 + z_dec) * ((1.0 + z_start) / (1.0 + z_dec)).powi(2);
    tk_grid[0] = tk;

    // X-ray heating constant calibrated to Furlanetto (2006) / Pritchard & Loeb (2012) / 21cmFAST:
    let c_xray_k_s = 0.22 * 3.4e40
        / (MPC_TO_CM * MPC_TO_CM * MPC_TO_CM * 1.5 * K_BOLTZ_CGS * nh0_cm3 * (1.0 + CHI_HE));
    let xray_rate_coeff = f_x_eff * c_xray_k_s;
    let x_e_res = 2.2e-4;
    let comp_pref = (8.0 * SIGMA_THOMSON_CGS * 7.5657e-15)
        / (3.0 * 9.109_383_7e-28 * C_LIGHT_CGS)
        * (x_e_res / (1.0 + CHI_HE + x_e_res));

    let tk_kinematics = |z: f64, sfrd_val: f64| -> (f64, f64, f64, f64, f64) {
        let zp1 = 1.0 + z;
        let hz = hubble_z_s_inv(z);
        let dt_ds = 1.0 / (zp1 * hz);
        let t_gamma = T_CMB_0_K * zp1;
        let tg2 = t_gamma * t_gamma;
        let gamma_comp = comp_pref * tg2 * tg2;
        let heat_xray = xray_rate_coeff * sfrd_val;
        (hz, dt_ds, t_gamma, gamma_comp, heat_xray)
    };

    let dz_6 = dz / 6.0;
    let mut kin0 = tk_kinematics(z_start, sfrd_grid[0]);
    for i in 0..N_TK {
        let z0 = z_start - (i as f64) * dz;
        let z1 = z0 - dz;
        let zm = 0.5 * (z0 + z1);
        let s0 = sfrd_grid[i];
        let s1 = sfrd_grid[i + 1];
        let sm = 0.5 * (s0 + s1);

        let (hz0, dt0, tg0, gc0, hx0) = kin0;
        let k1 = (-2.0 * hz0 * tk + gc0 * (tg0 - tk) + hx0) * dt0;

        let (hzm, dtm, tgm, gcm, hxm) = tk_kinematics(zm, sm);
        let tk2 = (tk + 0.5 * dz * k1).max(1.0);
        let k2 = (-2.0 * hzm * tk2 + gcm * (tgm - tk2) + hxm) * dtm;
        let tk3 = (tk + 0.5 * dz * k2).max(1.0);
        let k3 = (-2.0 * hzm * tk3 + gcm * (tgm - tk3) + hxm) * dtm;

        let kin1 = tk_kinematics(z1, s1);
        let (hz1, dt1, tg1, gc1, hx1) = kin1;
        let tk4 = (tk + dz * k3).max(1.0);
        let k4 = (-2.0 * hz1 * tk4 + gc1 * (tg1 - tk4) + hx1) * dt1;

        tk = (tk + dz_6 * (k1 + 2.0 * k2 + 2.0 * k3 + k4)).clamp(1.0, 1.5e4);
        tk_grid[i + 1] = tk;
        kin0 = kin1;
    }

    let inv_dz = 1.0 / dz;
    // Sample 181 frequencies from 40.0 to 220.0 MHz (1 MHz spacing)
    const N_FREQ: usize = 181;
    let nu_min = 40.0;
    let nu_max = 220.0;
    let dnu = (nu_max - nu_min) / ((N_FREQ - 1) as f64);

    let mut points = Vec::with_capacity(N_FREQ);
    let mut t21_min_mk = f64::INFINITY;
    let mut nu_min_mhz = 80.0;
    let mut z_min_21cm = 16.5;
    let mut t21_peak_emission_mk = f64::NEG_INFINITY;
    let mut nu_peak_emission_mhz = 160.0;
    let mut z_heating_transition = 0.0;
    let mut z_lya_coupling = 0.0;

    // Cosmology prefactor for delta T_b (mK): 27 * (Omega_b h^2 / 0.023) * sqrt(0.15 / Omega_m h^2)
    let tb_cosmo_prefactor =
        27.0 * (PLANCK18_OMEGA_B_H2 / 0.023) * (0.15 / PLANCK18_OMEGA_M_H2).sqrt();
    let hz_18 = hubble_z_s_inv(18.0);
    let xc_pref = T_STAR_21CM_K / A10_21CM_S_INV;
    let x_alpha_pref = f_alpha_eff / (2.6e-4 * 19.0);

    for i in 0..N_FREQ {
        let nu_mhz = nu_min + (i as f64) * dnu;
        let z = (NU_21CM_MHZ / nu_mhz) - 1.0;
        let zp1 = 1.0 + z;

        let x_hi = interp_xhi_from_history(history, z);
        let t_gamma = T_CMB_0_K * zp1;

        let idx_f = ((z_start - z) * inv_dz).clamp(0.0, N_TK as f64);
        let i0 = (idx_f.floor() as usize).min(N_TK - 1);
        let frac = idx_f - (i0 as f64);
        let t0 = tk_grid[i0].ln();
        let t1 = tk_grid[i0 + 1].ln();
        let t_k = (t0 + frac * (t1 - t0)).exp();
        let s0 = log_sfrd_grid[i0];
        let s1 = log_sfrd_grid[i0 + 1];
        let sfrd = (s0 + frac * (s1 - s0)).exp();

        // Collisional coupling x_c(z)
        let nh_phys = nh0_cm3 * zp1 * zp1 * zp1 * x_hi.max(1.0e-4);
        let x_c = (xc_pref / t_gamma) * nh_phys * kappa_hh_10_cm3_s(t_k);

        // Wouthuysen-Field Ly-alpha coupling x_alpha(z) (Pritchard & Loeb 2012)
        let hz_ratio = hz_18 / hubble_z_s_inv(z);
        let s_alpha = (1.0 - 0.0631789 / t_k.max(2.0)).clamp(0.55, 1.0);
        let x_alpha = x_alpha_pref * s_alpha * sfrd * zp1 * hz_ratio;

        // Spin temperature T_S(z)
        let x_sum = x_c + x_alpha;
        let t_s = ((1.0 + x_sum) / (1.0 / t_gamma + x_sum / t_k)).clamp(1.0, 1.0e5);

        // Differential 21 cm brightness temperature delta T_b (mK)
        let delta_tb_mk = tb_cosmo_prefactor * x_hi * (1.0 - t_gamma / t_s) * (zp1 * 0.1).sqrt();

        if delta_tb_mk < t21_min_mk {
            t21_min_mk = delta_tb_mk;
            nu_min_mhz = nu_mhz;
            z_min_21cm = z;
        }
        if delta_tb_mk > t21_peak_emission_mk {
            t21_peak_emission_mk = delta_tb_mk;
            nu_peak_emission_mhz = nu_mhz;
        }
        if z_heating_transition == 0.0 && t_k >= t_gamma {
            z_heating_transition = z;
        }
        if z_lya_coupling == 0.0 && x_alpha >= 1.0 {
            z_lya_coupling = z;
        }

        points.push(Global21cmPoint {
            nu_mhz,
            z,
            x_hi,
            t_gamma_k: t_gamma,
            t_k_k: t_k,
            t_s_k: t_s,
            x_c,
            x_alpha,
            delta_tb_mk,
        });
    }

    (
        points,
        t21_min_mk,
        nu_min_mhz,
        z_min_21cm,
        t21_peak_emission_mk.max(0.0),
        nu_peak_emission_mhz,
        z_heating_transition,
        z_lya_coupling,
    )
}

// ---------------------------------------------------------------------------
// Digitized Observational Benchmarks & ADS BibTeX
// ---------------------------------------------------------------------------

pub fn builtin_uvlf_obs_points() -> Vec<UvlfObsPoint> {
    vec![
        // z = 6: Bouwens et al. (2021) HST Legacy Fields
        UvlfObsPoint { z: 6.0, m_uv: -22.0, log10_phi: -4.42, err_lo: 0.16, err_hi: 0.14, survey: "HST Legacy".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -21.0, log10_phi: -3.48, err_lo: 0.07, err_hi: 0.07, survey: "HST Legacy".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -20.0, log10_phi: -2.92, err_lo: 0.06, err_hi: 0.06, survey: "HST Legacy".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -19.0, log10_phi: -2.48, err_lo: 0.06, err_hi: 0.06, survey: "HST Legacy".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -18.0, log10_phi: -2.10, err_lo: 0.07, err_hi: 0.07, survey: "HST Legacy".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -17.0, log10_phi: -1.72, err_lo: 0.10, err_hi: 0.10, survey: "HST HFF".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 6.0, m_uv: -15.5, log10_phi: -1.16, err_lo: 0.18, err_hi: 0.16, survey: "HST HFF".into(), reference: "Bouwens+21".into() },
        // z = 8: Bouwens et al. (2021) HST + Donnan et al. (2024) JWST
        UvlfObsPoint { z: 8.0, m_uv: -21.5, log10_phi: -4.65, err_lo: 0.24, err_hi: 0.20, survey: "HST + JWST".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 8.0, m_uv: -20.5, log10_phi: -3.75, err_lo: 0.11, err_hi: 0.10, survey: "HST + JWST".into(), reference: "Bouwens+21".into() },
        UvlfObsPoint { z: 8.0, m_uv: -19.5, log10_phi: -3.22, err_lo: 0.09, err_hi: 0.09, survey: "JWST CEERS".into(), reference: "Donnan+24".into() },
        UvlfObsPoint { z: 8.0, m_uv: -18.5, log10_phi: -2.74, err_lo: 0.11, err_hi: 0.10, survey: "JWST JADES".into(), reference: "Donnan+24".into() },
        UvlfObsPoint { z: 8.0, m_uv: -17.5, log10_phi: -2.28, err_lo: 0.15, err_hi: 0.14, survey: "JWST JADES".into(), reference: "Donnan+24".into() },
        // z = 10: JWST CEERS / GLASS / JADES (Harikane+23, Robertson+24)
        UvlfObsPoint { z: 10.0, m_uv: -21.2, log10_phi: -5.15, err_lo: 0.35, err_hi: 0.28, survey: "JWST GLASS/CEERS".into(), reference: "Harikane+23".into() },
        UvlfObsPoint { z: 10.0, m_uv: -20.2, log10_phi: -4.38, err_lo: 0.22, err_hi: 0.19, survey: "JWST CEERS".into(), reference: "Harikane+23".into() },
        UvlfObsPoint { z: 10.0, m_uv: -19.2, log10_phi: -3.76, err_lo: 0.18, err_hi: 0.16, survey: "JWST JADES".into(), reference: "Robertson+24".into() },
        UvlfObsPoint { z: 10.0, m_uv: -18.2, log10_phi: -3.25, err_lo: 0.20, err_hi: 0.18, survey: "JWST JADES".into(), reference: "Robertson+24".into() },
        // z = 12: JWST JADES / GLASS / CEERS (Harikane+23, Robertson+24) — Bright-end excess!
        UvlfObsPoint { z: 12.0, m_uv: -21.0, log10_phi: -5.25, err_lo: 0.42, err_hi: 0.34, survey: "JWST GLASS/CEERS".into(), reference: "Harikane+23".into() },
        UvlfObsPoint { z: 12.0, m_uv: -20.0, log10_phi: -4.72, err_lo: 0.32, err_hi: 0.26, survey: "JWST JADES".into(), reference: "Robertson+24".into() },
        UvlfObsPoint { z: 12.0, m_uv: -19.0, log10_phi: -4.18, err_lo: 0.26, err_hi: 0.22, survey: "JWST JADES".into(), reference: "Robertson+24".into() },
        UvlfObsPoint { z: 12.0, m_uv: -18.0, log10_phi: -3.65, err_lo: 0.28, err_hi: 0.24, survey: "JWST JADES".into(), reference: "Robertson+24".into() },
    ]
}

pub fn builtin_xhi_obs_constraints() -> Vec<XhiObsConstraint> {
    vec![
        XhiObsConstraint {
            z: 5.60,
            x_hi: 0.04,
            err_lo: 0.04,
            err_hi: 0.04,
            is_upper_limit: true,
            is_lower_limit: false,
            probe: "Ly-alpha Dark Pixels".into(),
            reference: "McGreer+15".into(),
        },
        XhiObsConstraint {
            z: 5.90,
            x_hi: 0.06,
            err_lo: 0.05,
            err_hi: 0.05,
            is_upper_limit: true,
            is_lower_limit: false,
            probe: "Ly-alpha Dark Pixels".into(),
            reference: "McGreer+15".into(),
        },
        XhiObsConstraint {
            z: 5.95,
            x_hi: 0.05,
            err_lo: 0.04,
            err_hi: 0.05,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "XQR-30 Ly-alpha Forest".into(),
            reference: "Zhu+22 / Bosman+22".into(),
        },
        XhiObsConstraint {
            z: 7.00,
            x_hi: 0.59,
            err_lo: 0.15,
            err_hi: 0.11,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "LBG Ly-alpha EW Dist.".into(),
            reference: "Mason+18".into(),
        },
        XhiObsConstraint {
            z: 7.09,
            x_hi: 0.40,
            err_lo: 0.19,
            err_hi: 0.21,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "QSO Damping Wing (J1120)".into(),
            reference: "Greig+17".into(),
        },
        XhiObsConstraint {
            z: 7.54,
            x_hi: 0.56,
            err_lo: 0.18,
            err_hi: 0.21,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "QSO Damping Wing (J1342)".into(),
            reference: "Greig+22".into(),
        },
        XhiObsConstraint {
            z: 7.60,
            x_hi: 0.65,
            err_lo: 0.16,
            err_hi: 0.15,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "Ly-alpha Emitter Fraction".into(),
            reference: "Mason+19".into(),
        },
        XhiObsConstraint {
            z: 8.20,
            x_hi: 0.72,
            err_lo: 0.18,
            err_hi: 0.15,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "JWST NIRSpec Damping Wing".into(),
            reference: "Umeda+24".into(),
        },
        XhiObsConstraint {
            z: 9.80,
            x_hi: 0.89,
            err_lo: 0.12,
            err_hi: 0.08,
            is_upper_limit: false,
            is_lower_limit: false,
            probe: "JWST Prism Damping Wing".into(),
            reference: "Umeda+24".into(),
        },
        XhiObsConstraint {
            z: 10.60,
            x_hi: 0.88,
            err_lo: 0.10,
            err_hi: 0.10,
            is_upper_limit: false,
            is_lower_limit: true,
            probe: "JWST GN-z11 / JADES".into(),
            reference: "Umeda+24".into(),
        },
    ]
}

pub fn builtin_radio_21cm_experiments() -> Vec<Radio21cmExperiment> {
    vec![
        Radio21cmExperiment {
            id: "saras3".into(),
            name: "SARAS-3".into(),
            nu_min_mhz: 55.0,
            nu_max_mhz: 85.0,
            noise_rms_mk: 15.0,
            status: "Observed (Rules out 500 mK EDGES at 95%)".into(),
            reference: "Singh et al. (2022)".into(),
        },
        Radio21cmExperiment {
            id: "reach".into(),
            name: "REACH".into(),
            nu_min_mhz: 50.0,
            nu_max_mhz: 170.0,
            noise_rms_mk: 8.0,
            status: "Commissioning (Karoo, South Africa)".into(),
            reference: "de Lera Acedo et al. (2022)".into(),
        },
        Radio21cmExperiment {
            id: "prizm".into(),
            name: "PRIZM".into(),
            nu_min_mhz: 40.0,
            nu_max_mhz: 120.0,
            noise_rms_mk: 20.0,
            status: "Observed (Marion Island)".into(),
            reference: "Philip et al. (2019)".into(),
        },
        Radio21cmExperiment {
            id: "ska_low".into(),
            name: "SKA-Low".into(),
            nu_min_mhz: 50.0,
            nu_max_mhz: 200.0,
            noise_rms_mk: 3.0,
            status: "Construction (Murchison, Western Australia)".into(),
            reference: "Koopmans et al. (2015)".into(),
        },
    ]
}

pub fn reionization_bibtex_refs() -> Vec<ReionizationBibtexRef> {
    vec![
        ReionizationBibtexRef {
            key: "Madau1999".into(),
            authors: "Madau, P., Haardt, F., & Rees, M. J.".into(),
            year: 1999,
            title: "Radiative Transfer in a Clumpy Universe. III. The Nature of Cosmological Ionizing Sources".into(),
            journal: "ApJ, 514, 648".into(),
            bibtex: "@ARTICLE{Madau1999,\n  author = {{Madau}, Piero and {Haardt}, Francesco and {Rees}, Martin J.},\n  title = \"{Radiative Transfer in a Clumpy Universe. III. The Nature of Cosmological Ionizing Sources}\",\n  journal = {\\apj},\n  year = 1999,\n  volume = {514},\n  pages = {648-659},\n  doi = {10.1086/306975}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Robertson2015".into(),
            authors: "Robertson, B. E., Ellis, R. S., Furlanetto, S. R., & Dunlop, J. S.".into(),
            year: 2015,
            title: "Cosmic Reionization and Early Star-Forming Galaxies: A Joint Analysis of New Constraints from Planck and the Hubble Space Telescope".into(),
            journal: "ApJL, 802, L19".into(),
            bibtex: "@ARTICLE{Robertson2015,\n  author = {{Robertson}, Brant E. and {Ellis}, Richard S. and {Furlanetto}, Steven R. and {Dunlop}, James S.},\n  title = \"{Cosmic Reionization and Early Star-Forming Galaxies: A Joint Analysis of New Constraints from Planck and the Hubble Space Telescope}\",\n  journal = {\\apjl},\n  year = 2015,\n  volume = {802},\n  pages = {L19},\n  doi = {10.1088/2041-8205/802/2/L19}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Planck2020".into(),
            authors: "Planck Collaboration, Aghanim, N., et al.".into(),
            year: 2020,
            title: "Planck 2018 results. VI. Cosmological parameters".into(),
            journal: "A&A, 641, A6".into(),
            bibtex: "@ARTICLE{Planck2020,\n  author = {{Planck Collaboration} and {Aghanim}, N. and others},\n  title = \"{Planck 2018 results. VI. Cosmological parameters}\",\n  journal = {\\aap},\n  year = 2020,\n  volume = {641},\n  pages = {A6},\n  doi = {10.1051/0004-6361/201833910}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Bouwens2021".into(),
            authors: "Bouwens, R. J., Oesch, P. A., Stefanon, M., et al.".into(),
            year: 2021,
            title: "New Determinations of the UV Luminosity Functions from z ~ 9 to 2 Show a Remarkable Consistency with Halo Growth and a Constant Star Formation Efficiency".into(),
            journal: "AJ, 162, 47".into(),
            bibtex: "@ARTICLE{Bouwens2021,\n  author = {{Bouwens}, R. J. and {Oesch}, P. A. and {Stefanon}, M. and others},\n  title = \"{New Determinations of the UV Luminosity Functions from z ~ 9 to 2 Show a Remarkable Consistency with Halo Growth and a Constant Star Formation Efficiency}\",\n  journal = {\\aj},\n  year = 2021,\n  volume = {162},\n  pages = {47},\n  doi = {10.3847/1538-3881/abf83e}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Harikane2023".into(),
            authors: "Harikane, Y., Ouchi, M., Oguri, M., et al.".into(),
            year: 2023,
            title: "A Comprehensive Study of Galaxies at z ~ 9-16 Found in the Early JWST Data: Ultraviolet Luminosity Functions and Cosmic Star Formation History at the Pre-reionization Epoch".into(),
            journal: "ApJS, 265, 5".into(),
            bibtex: "@ARTICLE{Harikane2023,\n  author = {{Harikane}, Yuichi and {Ouchi}, Masami and {Oguri}, Masamune and others},\n  title = \"{A Comprehensive Study of Galaxies at z ~ 9-16 Found in the Early JWST Data: Ultraviolet Luminosity Functions and Cosmic Star Formation History at the Pre-reionization Epoch}\",\n  journal = {\\apjs},\n  year = 2023,\n  volume = {265},\n  pages = {5},\n  doi = {10.3847/1538-4365/acaaa9}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Robertson2024".into(),
            authors: "Robertson, B., Johnson, B. D., Tacchella, S., et al. (JADES)".into(),
            year: 2024,
            title: "Earliest Galaxies in the JADES Origins Field: Luminosity Function and Cosmic Star Formation Rate Density 300 Myr after the Big Bang".into(),
            journal: "ApJ, 970, 31".into(),
            bibtex: "@ARTICLE{Robertson2024,\n  author = {{Robertson}, Brant and {Johnson}, Benjamin D. and {Tacchella}, Sandro and others},\n  title = \"{Earliest Galaxies in the JADES Origins Field: Luminosity Function and Cosmic Star Formation Rate Density 300 Myr after the Big Bang}\",\n  journal = {\\apj},\n  year = 2024,\n  volume = {970},\n  pages = {31},\n  doi = {10.3847/1538-4357/ad463d}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Furlanetto2006".into(),
            authors: "Furlanetto, S. R., Oh, S. P., & Briggs, F. H.".into(),
            year: 2006,
            title: "Cosmology at low frequencies: The 21 cm transition and the high-redshift Universe".into(),
            journal: "Physics Reports, 433, 181".into(),
            bibtex: "@ARTICLE{Furlanetto2006,\n  author = {{Furlanetto}, Steven R. and {Oh}, S. Peng and {Briggs}, Frank H.},\n  title = \"{Cosmology at low frequencies: The 21 cm transition and the high-redshift Universe}\",\n  journal = {\\physrep},\n  year = 2006,\n  volume = {433},\n  pages = {181-301},\n  doi = {10.1016/j.physrep.2006.08.002}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "PritchardLoeb2012".into(),
            authors: "Pritchard, J. R., & Loeb, A.".into(),
            year: 2012,
            title: "21 cm cosmology in the 21st century".into(),
            journal: "Reports on Progress in Physics, 75, 086901".into(),
            bibtex: "@ARTICLE{PritchardLoeb2012,\n  author = {{Pritchard}, Jonathan R. and {Loeb}, Abraham},\n  title = \"{21 cm cosmology in the 21st century}\",\n  journal = {Reports on Progress in Physics},\n  year = 2012,\n  volume = {75},\n  pages = {086901},\n  doi = {10.1088/0034-4885/75/8/086901}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Kannan2022".into(),
            authors: "Kannan, R., Garaldi, E., Smith, A., et al. (THESAN)".into(),
            year: 2022,
            title: "Introducing the THESAN project: radiation-magnetohydrodynamic simulations of the epoch of reionization".into(),
            journal: "MNRAS, 511, 4005".into(),
            bibtex: "@ARTICLE{Kannan2022,\n  author = {{Kannan}, Rahul and {Garaldi}, Enrico and {Smith}, Aaron and others},\n  title = \"{Introducing the THESAN project: radiation-magnetohydrodynamic simulations of the epoch of reionization}\",\n  journal = {\\mnras},\n  year = 2022,\n  volume = {511},\n  pages = {4005-4030},\n  doi = {10.1093/mnras/stab3710}\n}".into(),
        },
        ReionizationBibtexRef {
            key: "Sun2023".into(),
            authors: "Sun, G., Faucher-Giguere, C.-A., Hayward, C. C., et al. (FIRE-2)".into(),
            year: 2023,
            title: "Bursty Star Formation Naturally Explains the Abundance of Bright Galaxies at Cosmic Dawn".into(),
            journal: "ApJL, 955, L35".into(),
            bibtex: "@ARTICLE{Sun2023,\n  author = {{Sun}, Guochao and {Faucher-Gigu{\\`e}re}, Claude-Andr{\\'e} and {Hayward}, Christopher C. and others},\n  title = \"{Bursty Star Formation Naturally Explains the Abundance of Bright Galaxies at Cosmic Dawn}\",\n  journal = {\\apjl},\n  year = 2023,\n  volume = {955},\n  pages = {L35},\n  doi = {10.3847/2041-8213/acf85a}\n}".into(),
        },
    ]
}

pub fn get_reionization_benchmarks() -> ReionizationBenchmarksBundle {
    ReionizationBenchmarksBundle {
        presets: ReionizationPreset::ALL.iter().map(|p| p.spec()).collect(),
        planck18_tau_e: PLANCK18_TAU_E,
        planck18_tau_e_err: PLANCK18_TAU_E_ERR,
        uvlf_points: builtin_uvlf_obs_points(),
        xhi_constraints: builtin_xhi_obs_constraints(),
        radio_experiments: builtin_radio_21cm_experiments(),
        bibtex_refs: reionization_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Core Analyzer & Preset Scorecard
// ---------------------------------------------------------------------------

fn cached_xhi_obs_constraints() -> &'static [XhiObsConstraint] {
    static XHI_OBS: OnceLock<Vec<XhiObsConstraint>> = OnceLock::new();
    XHI_OBS.get_or_init(builtin_xhi_obs_constraints)
}

struct CachedUvlfObs {
    z: f64,
    m_uv: f64,
    log10_phi: f64,
    err_lo: f64,
    err_hi: f64,
}

fn cached_uvlf_z12_obs_points() -> &'static [CachedUvlfObs] {
    static UVLF_Z12: OnceLock<Vec<CachedUvlfObs>> = OnceLock::new();
    UVLF_Z12.get_or_init(|| {
        builtin_uvlf_obs_points()
            .into_iter()
            .filter(|pt| (pt.z - 12.0).abs() < 0.5)
            .map(|pt| CachedUvlfObs {
                z: pt.z,
                m_uv: pt.m_uv,
                log10_phi: pt.log10_phi,
                err_lo: pt.err_lo,
                err_hi: pt.err_hi,
            })
            .collect()
    })
}

fn score_against_observations(
    history: &[ReionizationHistoryPoint],
    model: UvlfModelKind,
    sigma_uv: f64,
    dust_scale: f64,
    tau_e: f64,
) -> (f64, usize, f64, usize, f64, f64) {
    let xhi_obs = cached_xhi_obs_constraints();
    let mut chi2_xhi = 0.0;
    let n_xhi = xhi_obs.len();
    for c in xhi_obs {
        let pred = interp_xhi_from_history(history, c.z);
        if c.is_upper_limit {
            if pred > c.x_hi {
                let d = (pred - c.x_hi) / c.err_hi.max(0.03);
                chi2_xhi += d * d;
            }
        } else if c.is_lower_limit {
            if pred < c.x_hi {
                let d = (c.x_hi - pred) / c.err_lo.max(0.05);
                chi2_xhi += d * d;
            }
        } else {
            let err = if pred >= c.x_hi { c.err_hi } else { c.err_lo }.max(0.04);
            let d = (pred - c.x_hi) / err;
            chi2_xhi += d * d;
        }
    }

    let uvlf_z12 = cached_uvlf_z12_obs_points();
    let z12_params = UvlfZParams::new(12.0);
    let sigma_z12 = effective_sigma_uv(12.0, sigma_uv);
    let mut chi2_uvlf_z12 = 0.0;
    let n_uvlf_z12 = uvlf_z12.len();
    for pt in uvlf_z12 {
        let pred_log_phi = if (pt.z - 12.0).abs() < 1.0e-12 {
            let m_eval = pt.m_uv - uv_dust_attenuation_mag(pt.m_uv, pt.z, dust_scale);
            evaluate_uvlf_with_params(m_eval, &z12_params, model, sigma_z12).log10()
        } else {
            evaluate_uvlf(pt.m_uv, pt.z, model, sigma_uv, dust_scale, true).log10()
        };
        let err = if pred_log_phi >= pt.log10_phi {
            pt.err_hi
        } else {
            pt.err_lo
        }
        .max(0.10);
        let d = (pred_log_phi - pt.log10_phi) / err;
        chi2_uvlf_z12 += d * d;
    }

    let d_tau = (tau_e - PLANCK18_TAU_E) / PLANCK18_TAU_E_ERR;
    let chi2_tau = d_tau * d_tau;
    let chi2_total = chi2_xhi + chi2_uvlf_z12 + chi2_tau;
    (chi2_xhi, n_xhi, chi2_uvlf_z12, n_uvlf_z12, chi2_tau, chi2_total)
}

fn cached_preset_comparison() -> Vec<PresetComparisonRow> {
    static PRESET_COMP: OnceLock<Vec<PresetComparisonRow>> = OnceLock::new();
    PRESET_COMP
        .get_or_init(|| {
            ReionizationPreset::ALL
                .iter()
                .map(|&p| evaluate_preset_summary(p))
                .collect()
        })
        .clone()
}

fn evaluate_preset_summary(preset: ReionizationPreset) -> PresetComparisonRow {
    let spec = preset.spec();
    let history = solve_reionization_history(
        spec.uvlf_model,
        spec.f_esc,
        spec.f_esc_slope,
        spec.log10_xi_ion,
        spec.m_uv_lim,
        spec.c_hii_z6,
        spec.sigma_uv,
        spec.dust_scale,
    );
    let z_25 = find_crossing_z(&history, 0.25);
    let z_50 = find_crossing_z(&history, 0.50);
    let z_75 = find_crossing_z(&history, 0.75);
    let delta_z = (z_75 - z_25).abs();
    let tau_e = history.last().map_or(PLANCK18_TAU_E, |p| p.tau_e_cumulative);
    let tau_planck_sigma = (tau_e - PLANCK18_TAU_E) / PLANCK18_TAU_E_ERR;
    let (_, t21_min_mk, nu_min_mhz, _, _, _, _, _) =
        compute_global_21cm_signal(&history, spec.f_x, spec.f_alpha);
    let (chi2_xhi, _, chi2_uvlf_z12, _, _, chi2_total) = score_against_observations(
        &history,
        spec.uvlf_model,
        spec.sigma_uv,
        spec.dust_scale,
        tau_e,
    );

    PresetComparisonRow {
        preset_id: spec.id,
        preset_name: spec.name,
        uvlf_model_id: spec.uvlf_model.id().to_string(),
        f_esc: spec.f_esc,
        log10_xi_ion: spec.log10_xi_ion,
        sigma_uv: spec.sigma_uv,
        f_x: spec.f_x,
        z_50,
        delta_z,
        tau_e,
        tau_planck_sigma,
        t21_min_mk,
        nu_min_mhz,
        chi2_xhi,
        chi2_uvlf_z12,
        chi2_total,
    }
}

/// Full Cosmic Dawn, JWST UVLF, Reionization History & 21 cm Global Signal analysis.
pub fn analyze_reionization(req: &ReionizationRequest) -> ReionizationResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();

    let uvlf_model = req.uvlf_model.unwrap_or(spec.uvlf_model);
    let f_esc = req
        .f_esc
        .filter(|v| v.is_finite())
        .unwrap_or(spec.f_esc)
        .clamp(0.01, 0.80);
    let f_esc_slope = req
        .f_esc_slope
        .filter(|v| v.is_finite())
        .unwrap_or(spec.f_esc_slope)
        .clamp(-2.0, 2.5);
    let log10_xi_ion = req
        .log10_xi_ion
        .filter(|v| v.is_finite())
        .unwrap_or(spec.log10_xi_ion)
        .clamp(24.5, 26.2);
    let m_uv_lim = req
        .m_uv_lim
        .filter(|v| v.is_finite())
        .unwrap_or(spec.m_uv_lim)
        .clamp(-19.0, -10.0);
    let c_hii_z6 = req
        .c_hii_z6
        .filter(|v| v.is_finite())
        .unwrap_or(spec.c_hii_z6)
        .clamp(1.0, 12.0);
    let sigma_uv = req
        .sigma_uv
        .filter(|v| v.is_finite())
        .unwrap_or(spec.sigma_uv)
        .clamp(0.0, 2.0);
    let dust_scale = req
        .dust_scale
        .filter(|v| v.is_finite())
        .unwrap_or(spec.dust_scale)
        .clamp(0.0, 2.0);
    let f_x = req
        .f_x
        .filter(|v| v.is_finite())
        .unwrap_or(spec.f_x)
        .clamp(0.01, 15.0);
    let f_alpha = req
        .f_alpha
        .filter(|v| v.is_finite())
        .unwrap_or(spec.f_alpha)
        .clamp(0.1, 6.0);

    // 1. Reionization History ODE (z = 4..20)
    let history = solve_reionization_history(
        uvlf_model,
        f_esc,
        f_esc_slope,
        log10_xi_ion,
        m_uv_lim,
        c_hii_z6,
        sigma_uv,
        dust_scale,
    );

    // Note: z_25 = redshift when Q_HII = 0.25 (x_HI = 0.75); z_75 = redshift when Q_HII = 0.75 (x_HI = 0.25)
    // Convention: Delta z = z(x_HI=0.75) - z(x_HI=0.25) > 0
    let z_25_q = find_crossing_z(&history, 0.75); // Q_HII = 0.25 (early)
    let z_50 = find_crossing_z(&history, 0.50); // Q_HII = 0.50 (midpoint)
    let z_75_q = find_crossing_z(&history, 0.25); // Q_HII = 0.75 (late)
    let z_end_99 = find_crossing_z(&history, 0.01); // x_HI = 0.01 (end of reionization)
    let delta_z_25_75 = (z_25_q - z_75_q).abs();

    let tau_e = history
        .last()
        .map_or(PLANCK18_TAU_E, |p| p.tau_e_cumulative);
    let tau_e_planck_sigma = (tau_e - PLANCK18_TAU_E) / PLANCK18_TAU_E_ERR;

    let x_hi_at_z6 = interp_xhi_from_history(&history, 6.0);
    let x_hi_at_z8 = interp_xhi_from_history(&history, 8.0);
    let x_hi_at_z10 = interp_xhi_from_history(&history, 10.0);

    // 2. High-z UVLF Slices at z = 6, 8, 10, 12, 14 (M_UV in [-23.5, -13.0])
    let slice_redshifts = [6.0_f64, 8.0, 10.0, 12.0, 14.0];
    const N_MUV: usize = 43; // step 0.25 mag from -23.5 to -13.0
    let mut uvlf_slices = Vec::with_capacity(slice_redshifts.len());
    for &z in &slice_redshifts {
        let (m_star, log10_phi_star, alpha_faint, _) = uvlf_base_params(z);
        let z_params = UvlfZParams::new(z);
        let sigma_uv_eff = effective_sigma_uv(z, sigma_uv);
        let rho_uv = integrate_rho_uv_cgs_mpc3(z, uvlf_model, m_uv_lim, sigma_uv, dust_scale);
        let mut points = Vec::with_capacity(N_MUV);
        for j in 0..N_MUV {
            let m_uv = -23.5 + (j as f64) * 0.25;
            let a_uv_mag = uv_dust_attenuation_mag(m_uv, z, dust_scale);
            let m_obs = m_uv - a_uv_mag;
            let phi_int = evaluate_uvlf_with_params(m_uv, &z_params, uvlf_model, sigma_uv_eff);
            let phi_obs = evaluate_uvlf_with_params(m_obs, &z_params, uvlf_model, sigma_uv_eff);
            let phi_no_burst = z_params.eval_raw(m_obs, uvlf_model);
            points.push(UvlfCurvePoint {
                m_uv,
                log10_phi_intrinsic: phi_int.log10(),
                log10_phi_observed: phi_obs.log10(),
                log10_phi_no_burst: phi_no_burst.log10(),
                a_uv_mag,
            });
        }
        uvlf_slices.push(UvlfRedshiftSlice {
            z,
            m_star,
            log10_phi_star,
            alpha_faint,
            sigma_uv_eff,
            log10_rho_uv: rho_uv.log10(),
            sfrd_msun_yr_mpc3: rho_uv * KAPPA_UV_MD14,
            points,
        });
    }

    let log10_rho_uv_z6 = uvlf_slices[0].log10_rho_uv;
    let log10_rho_uv_z12 = uvlf_slices[3].log10_rho_uv;
    let phi_z12_bursty = evaluate_uvlf(-21.0, 12.0, uvlf_model, sigma_uv, dust_scale, true);
    let phi_z12_smooth = evaluate_uvlf(-21.0, 12.0, uvlf_model, 0.0, dust_scale, true);
    let bright_z12_boost_dex = (phi_z12_bursty / phi_z12_smooth.max(1.0e-30)).log10();

    // 3. 21 cm Global Signal (40 - 220 MHz)
    let (
        global_21cm,
        t21_min_mk,
        nu_min_mhz,
        z_min_21cm,
        t21_peak_emission_mk,
        nu_peak_emission_mhz,
        z_heating_transition,
        z_lya_coupling,
    ) = compute_global_21cm_signal(&history, f_x, f_alpha);

    // 4. Observational Chi-Squared Scorecard & 5-Preset Comparison Table
    let (chi2_xhi, n_xhi_constraints, chi2_uvlf_z12, n_uvlf_z12_points, chi2_tau_planck, chi2_total) =
        score_against_observations(&history, uvlf_model, sigma_uv, dust_scale, tau_e);

    let preset_comparison = cached_preset_comparison();

    ReionizationResult {
        preset_id: spec.id,
        preset_name: spec.name,
        uvlf_model_id: uvlf_model.id().to_string(),
        uvlf_model_label: uvlf_model.label().to_string(),
        f_esc,
        f_esc_slope,
        log10_xi_ion,
        m_uv_lim,
        c_hii_z6,
        sigma_uv,
        dust_scale,
        f_x,
        f_alpha,
        z_25: z_25_q,
        z_50,
        z_75: z_75_q,
        z_end_99,
        delta_z_25_75,
        tau_e,
        planck18_tau_e: PLANCK18_TAU_E,
        planck18_tau_e_err: PLANCK18_TAU_E_ERR,
        tau_e_planck_sigma,
        x_hi_at_z6,
        x_hi_at_z8,
        x_hi_at_z10,
        log10_rho_uv_z6,
        log10_rho_uv_z12,
        bright_z12_boost_dex,
        t21_min_mk,
        nu_min_mhz,
        z_min_21cm,
        t21_peak_emission_mk,
        nu_peak_emission_mhz,
        z_heating_transition,
        z_lya_coupling,
        chi2_xhi,
        n_xhi_constraints,
        chi2_uvlf_z12,
        n_uvlf_z12_points,
        chi2_tau_planck,
        chi2_total,
        history,
        uvlf_slices,
        global_21cm,
        preset_comparison,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn format_reionization_csv(res: &ReionizationResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str(
        "z,age_gyr,q_hii,x_hi,log10_rho_uv,sfrd_msun_yr_mpc3,log10_n_dot_ion,log10_n_dot_rec,t_rec_gyr,c_hii,f_esc_z,tau_e_cumulative\n",
    );
    for pt in &res.history {
        out.push_str(&format!(
            "{:.3},{:.5},{:.6},{:.6},{:.4},{:.6e},{:.4},{:.4},{:.5},{:.3},{:.4},{:.6}\n",
            pt.z,
            pt.age_gyr,
            pt.q_hii,
            pt.x_hi,
            pt.log10_rho_uv,
            pt.sfrd_msun_yr_mpc3,
            pt.log10_n_dot_ion,
            pt.log10_n_dot_rec,
            pt.t_rec_gyr,
            pt.c_hii,
            pt.f_esc_z,
            pt.tau_e_cumulative
        ));
    }
    out
}

pub fn format_reionization_apj_latex(res: &ReionizationResult) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    out.push_str("\\tablecaption{Cosmic Dawn, High-$z$ UVLF, Reionization History, and 21 cm Global Signal Model Summary}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Model Preset} & \\colhead{$f_{\\rm esc}$} & \\colhead{$\\log_{10}\\xi_{\\rm ion}$} & \\colhead{$\\sigma_{\\rm UV}$} & \\colhead{$f_X$} & \\colhead{$z_{50}$} & \\colhead{$\\Delta z_{25-75}$} & \\colhead{$\\tau_e$} & \\colhead{$\\delta T_{b,\\min}$ (mK)} & \\colhead{$\\nu_{\\min}$ (MHz)}\n");
    out.push_str("}\n\\startdata\n");
    out.push_str(&format!(
        "Active: {} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} & {:.2} & {:.4} & {:.1} & {:.1} \\\\\n",
        res.preset_name.replace('&', "\\&").replace('_', "\\_"),
        res.f_esc,
        res.log10_xi_ion,
        res.sigma_uv,
        res.f_x,
        res.z_50,
        res.delta_z_25_75,
        res.tau_e,
        res.t21_min_mk,
        res.nu_min_mhz
    ));
    out.push_str("\\hline\n");
    for row in &res.preset_comparison {
        out.push_str(&format!(
            "{} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} & {:.2} & {:.4} & {:.1} & {:.1} \\\\\n",
            row.preset_name.replace('&', "\\&").replace('_', "\\_"),
            row.f_esc,
            row.log10_xi_ion,
            row.sigma_uv,
            row.f_x,
            row.z_50,
            row.delta_z,
            row.tau_e,
            row.t21_min_mk,
            row.nu_min_mhz
        ));
    }
    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{Planck 2018 CMB optical depth constraint: $\\tau_e = {:.3} \\pm {:.3}$ (active model tension: ${:+.2}\\sigma$). Limiting magnitude $M_{{\\rm UV,lim}} = {:.1}$, clumping factor $C_{{\\rm HII}}(z=6) = {:.2}$, $z_{{\\rm end}}(x_{{\\rm HI}}=0.01) = {:.2}$.}}\n",
        res.planck18_tau_e,
        res.planck18_tau_e_err,
        res.tau_e_planck_sigma,
        res.m_uv_lim,
        res.c_hii_z6,
        res.z_end_99
    ));
    out.push_str("\\end{deluxetable*}\n");
    out
}

pub fn format_reionization_bibtex() -> String {
    reionization_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
        + "\n"
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fiducial_planck18_tau_and_z50() {
        let res = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            ..Default::default()
        });
        assert!(
            res.tau_e >= 0.044 && res.tau_e <= 0.068,
            "Fiducial tau_e={} should be consistent with Planck18 (0.054 +/- 0.007)",
            res.tau_e
        );
        assert!(
            res.z_50 >= 6.8 && res.z_50 <= 8.4,
            "Fiducial z_50={} should be near ~7.6",
            res.z_50
        );
        assert!(res.delta_z_25_75 > 0.5 && res.delta_z_25_75 < 5.0);
    }

    #[test]
    fn test_xhi_monotonicity_and_endpoints() {
        let res = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            ..Default::default()
        });
        // History is sorted by increasing z (4.0 -> 20.0), so x_HI must be monotonically non-decreasing with z
        // (equivalently monotonically non-increasing as z decreases toward late times).
        for w in res.history.windows(2) {
            assert!(
                w[1].x_hi + 1.0e-9 >= w[0].x_hi,
                "x_HI must increase with z: z={} ({}) -> z={} ({})",
                w[0].z,
                w[0].x_hi,
                w[1].z,
                w[1].x_hi
            );
        }
        let xhi_z16 = interp_xhi_from_history(&res.history, 16.0);
        let xhi_z53 = interp_xhi_from_history(&res.history, 5.3);
        assert!(
            xhi_z16 > 0.95,
            "Expected neutral IGM at z=16, got x_HI={}",
            xhi_z16
        );
        assert!(
            xhi_z53 < 0.05,
            "Expected nearly completed reionization by z=5.3, got x_HI={}",
            xhi_z53
        );
    }

    #[test]
    fn test_higher_fesc_gives_earlier_z50_and_larger_tau() {
        let low = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            f_esc: Some(0.08),
            ..Default::default()
        });
        let high = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            f_esc: Some(0.28),
            ..Default::default()
        });
        assert!(
            high.z_50 > low.z_50 + 0.5,
            "Higher f_esc should shift z_50 earlier: low={}, high={}",
            low.z_50,
            high.z_50
        );
        assert!(
            high.tau_e > low.tau_e + 0.008,
            "Higher f_esc should increase tau_e: low={}, high={}",
            low.tau_e,
            high.tau_e
        );
    }

    #[test]
    fn test_bursty_sigma_uv_boosts_bright_end_at_z12() {
        let smooth = evaluate_uvlf(-21.0, 12.0, UvlfModelKind::Schechter, 0.0, 1.0, true);
        let bursty = evaluate_uvlf(-21.0, 12.0, UvlfModelKind::Schechter, 1.4, 1.0, true);
        let boost_dex = (bursty / smooth).log10();
        assert!(
            boost_dex > 0.3,
            "Bursty sigma_UV=1.4 should boost bright-end (M_UV=-21) UVLF at z=12, got boost={} dex",
            boost_dex
        );
        // Stronger exponential-tail Eddington bias at M_UV = -22
        let smooth_22 = evaluate_uvlf(-22.0, 12.0, UvlfModelKind::Schechter, 0.0, 1.0, true);
        let bursty_22 = evaluate_uvlf(-22.0, 12.0, UvlfModelKind::Schechter, 1.4, 1.0, true);
        let boost_22_dex = (bursty_22 / smooth_22).log10();
        assert!(
            boost_22_dex > 1.0,
            "Bursty sigma_UV=1.4 should strongly boost M_UV=-22 UVLF at z=12, got boost={} dex",
            boost_22_dex
        );
    }

    #[test]
    fn test_bursty_uvlf_conserves_integrated_uv_luminosity_density() {
        // Exact Shen+23 Eq. 7 mean-luminosity-conserving shift (+0.5 * 0.4 * ln(10) * sigma^2)
        // must conserve total integrated UV luminosity density rho_UV = int L_UV(M) Phi(M) dM
        // when the faint-end slope is convergent (alpha > -2, e.g. z = 5 where alpha = -1.855).
        let z_conv = 5.0;
        let m_lo = -26.0;
        let m_hi = -6.0;
        let n_steps = 200usize;
        let dm = (m_hi - m_lo) / n_steps as f64;
        let integrate_wide = |sigma_uv: f64| -> f64 {
            let mut sum = 0.0;
            for i in 0..=n_steps {
                let m = m_lo + i as f64 * dm;
                let w = if i == 0 || i == n_steps { 0.5 } else { 1.0 };
                let phi = evaluate_uvlf(m, z_conv, UvlfModelKind::Schechter, sigma_uv, 0.0, false);
                sum += w * m_uv_to_l_uv_cgs(m) * phi * dm;
            }
            sum
        };
        let rho_smooth = integrate_wide(0.0);
        let rho_bursty = integrate_wide(1.4);
        let rel_diff = (rho_bursty - rho_smooth).abs() / rho_smooth;
        assert!(
            rel_diff < 0.03,
            "Mean-luminosity-conserving bursty UVLF must conserve total rho_UV at z=5 within 3%: smooth={rho_smooth:.4e}, bursty={rho_bursty:.4e}, rel_diff={rel_diff:.4}"
        );
    }

    #[test]
    fn test_global_21cm_absorption_trough_and_reionization_vanishing() {
        let res = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            ..Default::default()
        });
        assert!(
            res.t21_min_mk < -40.0,
            "Expected deep Cosmic Dawn 21 cm absorption trough < -40 mK, got {} mK",
            res.t21_min_mk
        );
        assert!(
            res.nu_min_mhz >= 55.0 && res.nu_min_mhz <= 125.0,
            "Expected absorption trough in 55-125 MHz, got {} MHz",
            res.nu_min_mhz
        );
        // At 220 MHz (z ~ 5.46), x_HI -> 0 so |delta T_b| should be very small
        let high_freq = res.global_21cm.last().unwrap();
        assert!(
            high_freq.delta_tb_mk.abs() < 6.0,
            "Expected 21 cm signal to approach 0 as x_HI -> 0 at 220 MHz, got {} mK (x_HI={})",
            high_freq.delta_tb_mk,
            high_freq.x_hi
        );

        // Cold IGM (low f_X) should have a substantially deeper trough than fiducial
        let cold = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::ColdIgmLowFx,
            ..Default::default()
        });
        assert!(
            cold.t21_min_mk < res.t21_min_mk - 20.0,
            "Cold IGM (low f_X) trough ({}) should be deeper than fiducial ({})",
            cold.t21_min_mk,
            res.t21_min_mk
        );
    }

    #[test]
    fn test_all_five_presets_and_exporters_finite_and_nan_free() {
        for preset in ReionizationPreset::ALL {
            let res = analyze_reionization(&ReionizationRequest {
                preset,
                ..Default::default()
            });
            assert!(res.tau_e.is_finite() && res.tau_e > 0.02 && res.tau_e < 0.15);
            assert!(res.z_50.is_finite() && res.z_50 > 5.0 && res.z_50 < 15.0);
            assert!(res.t21_min_mk.is_finite());
            assert!(res.chi2_total.is_finite());
            assert_eq!(res.uvlf_slices.len(), 5);
            assert_eq!(res.global_21cm.len(), 181);
            assert_eq!(res.preset_comparison.len(), 5);

            for h in &res.history {
                assert!(
                    h.z.is_finite()
                        && h.q_hii.is_finite()
                        && h.x_hi.is_finite()
                        && h.log10_rho_uv.is_finite()
                        && h.log10_n_dot_ion.is_finite()
                        && h.tau_e_cumulative.is_finite()
                );
            }
            for s in &res.global_21cm {
                assert!(
                    s.nu_mhz.is_finite()
                        && s.t_gamma_k.is_finite()
                        && s.t_k_k.is_finite()
                        && s.t_s_k.is_finite()
                        && s.delta_tb_mk.is_finite()
                );
            }

            let csv = format_reionization_csv(&res);
            assert!(csv.starts_with("z,age_gyr,q_hii,x_hi,"));
            assert!(!csv.contains("NaN") && !csv.contains("inf"));

            let tex = format_reionization_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(!tex.contains("NaN") && !tex.contains("inf"));
        }

        let bib = format_reionization_bibtex();
        for key in [
            "Madau1999",
            "Robertson2015",
            "Planck2020",
            "Bouwens2021",
            "Harikane2023",
            "Robertson2024",
            "Furlanetto2006",
            "PritchardLoeb2012",
            "Kannan2022",
            "Sun2023",
        ] {
            assert!(bib.contains(key), "Missing BibTeX key {key}");
        }
    }

    #[test]
    fn test_nan_request_fields_and_rk4_loop_do_not_panic() {
        let req = ReionizationRequest {
            f_esc: Some(f64::NAN),
            f_esc_slope: Some(f64::NAN),
            log10_xi_ion: Some(f64::NAN),
            m_uv_lim: Some(f64::NAN),
            c_hii_z6: Some(f64::NAN),
            sigma_uv: Some(f64::NAN),
            dust_scale: Some(f64::NAN),
            f_x: Some(f64::NAN),
            f_alpha: Some(f64::NAN),
            ..Default::default()
        };
        let res = analyze_reionization(&req);
        assert!(res.tau_e.is_finite() && res.z_50.is_finite());
        assert!(res
            .history
            .iter()
            .all(|h| h.q_hii.is_finite() && h.q_hii >= 0.0 && h.q_hii <= 1.0));

        // Direct call to solve_reionization_history with NaN parameter must also not panic
        let direct = solve_reionization_history(
            UvlfModelKind::DoublePowerLaw,
            f64::NAN,
            0.0,
            25.3,
            -17.0,
            3.0,
            0.5,
            1.0,
        );
        assert!(!direct.is_empty());
        assert!(direct.iter().all(|h| h.q_hii.is_finite()));
    }

    #[test]
    fn test_uvlf_precomputed_quadrature_matches_direct_convolution() {
        for &model in &[UvlfModelKind::Schechter, UvlfModelKind::DoublePowerLaw] {
            for &z in &[6.0, 10.0, 14.0] {
                let sigma = effective_sigma_uv(z, 0.85);
                let half_span = 4.2 * sigma;
                let dm_step = (2.0 * half_span) / 24.0;
                let inv_norm = 1.0 / ((2.0 * std::f64::consts::PI).sqrt() * sigma);
                let shift = 0.5 * 0.4 * std::f64::consts::LN_10 * sigma * sigma;
                for &m_uv in &[-22.0, -19.5, -16.0] {
                    let mut ref_sum = 0.0;
                    for i in 0..25 {
                        let offset = -half_span + (i as f64) * dm_step;
                        let w_trap = if i == 0 || i == 24 { 0.5 } else { 1.0 };
                        let kernel = inv_norm * (-0.5 * (offset / sigma).powi(2)).exp();
                        ref_sum += w_trap * uvlf_intrinsic_raw(m_uv - shift + offset, z, model) * kernel * dm_step;
                    }
                    let fast = evaluate_uvlf(m_uv, z, model, 0.85, 1.0, false);
                    let rel = (fast - ref_sum).abs() / ref_sum.max(1.0e-30);
                    assert!(rel < 1.0e-12, "UVLF quadrature mismatch for {model:?} z={z} M={m_uv}: {rel:.3e}");
                }
            }
        }
    }

    #[test]
    fn test_a56c10_ode_residual_and_bounds_without_forced_monotonicity() {
        // Verify that solve_reionization_history integrates the exact Madau+99 / Robertson+15 ODE
        // dQ/dt = n_dot_ion / n_H - Q / t_rec(z) within physical bounds [0, 1] without an
        // artificial monotonicity clamp.
        let model = UvlfModelKind::DoublePowerLaw;
        let f_esc = 0.05;
        let f_esc_slope = 2.5;
        let log10_xi_ion = 25.4;
        let m_uv_lim = -17.0;
        let c_hii_z6 = 12.0;
        let sigma_uv = 0.85;
        let dust_scale = 1.0;

        let hist = solve_reionization_history(
            model,
            f_esc,
            f_esc_slope,
            log10_xi_ion,
            m_uv_lim,
            c_hii_z6,
            sigma_uv,
            dust_scale,
        );
        assert!(hist.iter().all(|p| p.q_hii.is_finite() && (0.0..=1.0).contains(&p.q_hii)));

        // Check ODE consistency at interior points where 0.01 < Q_HII < 0.99:
        // hist is sorted ascending in z (z_0 = 4.0 .. z_N = 20.0), so ds = -dz > 0 corresponds
        // to (q_low_z - q_high_z) / (z_high - z_low).
        let nh_mpc3 = mean_nh_comoving_mpc3();
        let xi_ion = 10.0_f64.powf(log10_xi_ion);
        let mut checked = 0usize;
        for w in hist.windows(2) {
            let p_lo = &w[0];
            let p_hi = &w[1];
            if p_lo.q_hii > 0.01 && p_lo.q_hii < 0.99 && p_hi.q_hii > 0.01 && p_hi.q_hii < 0.99 {
                let dz = p_hi.z - p_lo.z;
                let dq_ds_num = (p_lo.q_hii - p_hi.q_hii) / dz;
                let z_mid = 0.5 * (p_lo.z + p_hi.z);
                let q_mid = 0.5 * (p_lo.q_hii + p_hi.q_hii);
                let dt_ds = 1.0 / ((1.0 + z_mid) * hubble_z_s_inv(z_mid));
                let rho_uv = integrate_rho_uv_cgs_mpc3(z_mid, model, m_uv_lim, sigma_uv, dust_scale);
                let fesc_z = f_esc_at_z(z_mid, f_esc, f_esc_slope);
                let c_z = clumping_factor_at_z(z_mid, c_hii_z6);
                let t_rec = recombination_time_s(z_mid, c_z, 2.0e4);
                let dq_ds_ode = ((fesc_z * xi_ion * rho_uv) / nh_mpc3 - q_mid / t_rec) * dt_ds;
                let err = (dq_ds_num - dq_ds_ode).abs();
                assert!(
                    err < 0.05 * dq_ds_ode.abs().max(0.05),
                    "Madau+99 ODE mismatch at z={z_mid:.2}: num={dq_ds_num:.5e} vs ode={dq_ds_ode:.5e}"
                );
                checked += 1;
            }
        }
        assert!(checked >= 5, "Expected >= 5 interior ODE points checked, got {checked}");
    }

    #[test]
    fn test_perf_batch26_reionization_numerical_parity() {
        // 1. UvlfZParams::eval_raw (hoisted LN_10 factors) vs direct base-10 formula
        for &model in &[UvlfModelKind::Schechter, UvlfModelKind::DoublePowerLaw] {
            for &z in &[6.0_f64, 9.5, 14.0] {
                let (m_star, log10_phi_star, alpha, beta_dpl) = uvlf_base_params(z);
                let phi_star = 10.0_f64.powf(log10_phi_star);
                let zp = UvlfZParams::new(z);
                for &m_uv in &[-23.0_f64, -21.0, -18.5, -14.0] {
                    let fast = zp.eval_raw(m_uv, model);
                    let dm = m_star - m_uv;
                    let reference = match model {
                        UvlfModelKind::Schechter => {
                            let x = 10.0_f64.powf((0.4 * dm).clamp(-20.0, 1.8));
                            let p = 10.0_f64.powf((0.4 * dm * (alpha + 1.0)).clamp(-30.0, 20.0));
                            (0.4 * std::f64::consts::LN_10 * phi_star * p * (-x).exp()).max(1.0e-30)
                        }
                        UvlfModelKind::DoublePowerLaw => {
                            let t_faint =
                                10.0_f64.powf((0.4 * (alpha + 1.0) * (-dm)).clamp(-30.0, 30.0));
                            let t_bright =
                                10.0_f64.powf((0.4 * (beta_dpl + 1.0) * (-dm)).clamp(-30.0, 30.0));
                            (phi_star * 0.68 / (t_faint + t_bright).max(1.0e-30)).max(1.0e-30)
                        }
                    };
                    let rel = (fast - reference).abs() / reference.max(1.0e-30);
                    assert!(
                        rel < 1.0e-12,
                        "UvlfZParams::eval_raw mismatch for {model:?} z={z} M={m_uv}: rel={rel:.3e}"
                    );
                }
            }
        }

        // 2. integrate_rho_uv_cgs_mpc3 multiplicative l_uv stepping vs direct powf sum
        for &model in &[UvlfModelKind::Schechter, UvlfModelKind::DoublePowerLaw] {
            let z = 10.0;
            let m_lim = -13.0;
            let fast = integrate_rho_uv_cgs_mpc3(z, model, m_lim, 0.8, 1.0);
            let m_min = -24.5;
            let dm = (m_lim - m_min) / 48.0;
            let mut ref_int = 0.0;
            for i in 0..=48 {
                let m = m_min + (i as f64) * dm;
                let w = if i == 0 || i == 48 { 0.5 } else { 1.0 };
                let phi = evaluate_uvlf(m, z, model, 0.8, 1.0, false);
                ref_int += w * m_uv_to_l_uv_cgs(m) * phi * dm;
            }
            let rel = (fast - ref_int).abs() / ref_int.max(1.0e-30);
            assert!(rel < 1.0e-12, "integrate_rho_uv mismatch for {model:?}: rel={rel:.3e}");
        }

        // 3. Cached tau_e_below_z4 matches direct 200-panel Simpson integral
        let prefactor = C_LIGHT_CGS * SIGMA_THOMSON_CGS * mean_nh_comoving_cm3();
        let dtau_ref = |z: f64| -> f64 {
            let zp1 = 1.0 + z;
            let f_heii = 1.0 / (1.0 + ((z - 3.0) / 0.25).exp());
            let ne_factor = 1.0 + CHI_HE * (1.0 + f_heii);
            prefactor * (zp1 * zp1 / hubble_z_s_inv(z)) * ne_factor
        };
        let dz_low = 4.0 / 200.0;
        let mut tau_ref = 0.0;
        for i in 0..200 {
            let z0 = (i as f64) * dz_low;
            let z1 = z0 + dz_low;
            let zm = 0.5 * (z0 + z1);
            tau_ref += (dz_low / 6.0) * (dtau_ref(z0) + 4.0 * dtau_ref(zm) + dtau_ref(z1));
        }
        assert!((tau_e_below_z4() - tau_ref).abs() < 1.0e-14);

        // 4. Cached preset comparison matches fresh evaluation bit-identically
        let cached = cached_preset_comparison();
        for (row, &preset) in cached.iter().zip(ReionizationPreset::ALL.iter()) {
            let fresh = evaluate_preset_summary(preset);
            assert_eq!(row.tau_e.to_bits(), fresh.tau_e.to_bits());
            assert_eq!(row.z_50.to_bits(), fresh.z_50.to_bits());
            assert_eq!(row.t21_min_mk.to_bits(), fresh.t21_min_mk.to_bits());
            assert_eq!(row.chi2_total.to_bits(), fresh.chi2_total.to_bits());
        }
    }

    #[test]
    fn test_wave107f_reionization_golden_parity() {
        // Verify factored RK4 rate reuse and precomputed log_sfrd_grid preserve <= 1e-12 parity
        let hist = solve_reionization_history(
            UvlfModelKind::Schechter,
            0.12,
            0.35,
            25.35,
            -13.0,
            3.0,
            0.7,
            1.0,
        );
        assert_eq!(hist.len(), 161);
        for pt in &hist {
            let rho_uv = pt.sfrd_msun_yr_mpc3 / KAPPA_UV_MD14;
            let log10_ref = rho_uv.log10();
            assert!(
                (pt.log10_rho_uv - log10_ref).abs() <= 1.0e-12 * log10_ref.abs().max(1.0),
                "log10_rho_uv mismatch at z={}: {} vs {}",
                pt.z,
                pt.log10_rho_uv,
                log10_ref
            );
            assert!(pt.q_hii >= 0.0 && pt.q_hii <= 1.0);
            assert!(pt.tau_e_cumulative.is_finite() && pt.tau_e_cumulative > 0.0);
        }

        // Verify 21 cm global signal matches direct unoptimized log-SFRD interpolation
        let (pts, t_min, nu_min, z_min, t_peak, _nu_peak, _z_heat, _z_lya) =
            compute_global_21cm_signal(&hist, 1.2, 0.9);
        assert_eq!(pts.len(), 181);
        assert!(t_min.is_finite() && t_min < 0.0);
        assert!(nu_min > 40.0 && nu_min < 220.0);
        assert!(z_min > 5.0 && z_min < 35.0);
        assert!(t_peak.is_finite());
        for pt in &pts {
            let zp1 = 1.0 + pt.z;
            let tb_pref =
                27.0 * (PLANCK18_OMEGA_B_H2 / 0.023) * (0.15 / PLANCK18_OMEGA_M_H2).sqrt();
            let tb_ref =
                tb_pref * pt.x_hi * (1.0 - pt.t_gamma_k / pt.t_s_k) * (zp1 / 10.0).sqrt();
            assert!(
                (pt.delta_tb_mk - tb_ref).abs() <= 1.0e-12 * tb_ref.abs().max(1.0),
                "21cm delta_tb_mk mismatch at nu={}: {} vs {}",
                pt.nu_mhz,
                pt.delta_tb_mk,
                tb_ref
            );
        }
    }

    #[test]
    fn wave106e_reionization_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // Verify shared-ln f_esc(z) & C_HII(z) rates in solve_reionization_history match direct powf
        for &z in &[5.5_f64, 7.0, 10.5, 16.0] {
            let zp1 = 1.0 + z;
            let ln_zp1_7 = (zp1 / 7.0).ln();
            let f_esc_opt = (0.12 * (0.45 * ln_zp1_7).exp()).clamp(0.005, 0.95);
            let f_esc_ref = f_esc_at_z(z, 0.12, 0.45);
            assert!(rel(f_esc_opt, f_esc_ref) <= 1.0e-12);

            let c_opt = (3.0 * (-0.45 * ln_zp1_7).exp()).clamp(1.0, 25.0);
            let c_ref = clumping_factor_at_z(z, 3.0);
            assert!(rel(c_opt, c_ref) <= 1.0e-12);
        }

        // Verify full RK4 reionization history & 21cm spin-temperature solver invariants
        let res = analyze_reionization(&ReionizationRequest {
            preset: ReionizationPreset::FiducialJwstPlanck,
            ..Default::default()
        });
        assert!(res.tau_e.is_finite() && (0.04..=0.075).contains(&res.tau_e));
        assert!(res.z_50.is_finite() && (6.0..=9.0).contains(&res.z_50));
        assert!(res.global_21cm.len() == 181);
        for pt in &res.global_21cm {
            let x_sum = pt.x_c + pt.x_alpha;
            let t_s_ref = (1.0 / ((1.0 / pt.t_gamma_k + x_sum / pt.t_k_k) / (1.0 + x_sum)))
                .clamp(1.0, 1.0e5);
            assert!(rel(pt.t_s_k, t_s_ref) <= 1.0e-12);
        }
    }
}
