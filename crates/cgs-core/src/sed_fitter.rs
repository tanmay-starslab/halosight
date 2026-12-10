//! Broadband SED Bayesian MCMC Fitter (Prospector / Bagpipes-style).
//!
//! Forward model:
//! - Delayed-$\tau$ star formation history: $\mathrm{SFR}(t) \propto t\,e^{-t/\tau}$
//! - Composite stellar population across stellar mass $M_*$, age $t_{\mathrm{age}}$,
//!   e-folding time $\tau$, and metallicity $\log_{10}(Z/Z_\odot)$
//! - Dust attenuation $A_V$: Calzetti (2000), SMC (Gordon et al. 2003), or Charlot & Fall (2000)
//! - Optional mid-IR clumpy torus AGN component ($f_{\mathrm{AGN}}$)
//! - Madau (1995) IGM Lyman-series and Lyman-continuum attenuation
//! - Broadband photometry across GALEX, SDSS, 2MASS, JWST NIRCam & MIRI, and Spitzer bands
//!
//! Inference:
//! - Affine-Invariant Ensemble MCMC (Goodman & Weare 2010 stretch move)
//! - Recovers `log_mstar`, `log_sfr`, `a_v`, `age_gyr`, `log_z_zsun` (plus `tau_gyr` and optional `f_agn`)
//!   with 16/50/84th percentile posteriors, reduced $\chi^2$, best-fit SED + residuals,
//!   and CSV / ApJ LaTeX `deluxetable*` export.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;

const INV_LN_10: f64 = 1.0 / LN_10;

// Physical constants (CGS)
const C_LIGHT_CGS: f64 = 2.997_924_58e10; // cm/s
const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg/K
const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
const L_SUN_CGS: f64 = 3.828e33; // erg/s
const UJY_TO_CGS: f64 = 1.0e-29; // 1 uJy = 1e-29 erg s^-1 cm^-2 Hz^-1

// Canonical Planck 2018 flat LCDM cosmology
const H0_KMS_MPC: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
const OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
const OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;

// ============================================================================
// Filter Catalog (GALEX, SDSS, 2MASS, JWST NIRCam & MIRI, Spitzer)
// ============================================================================

/// Broadband photometric filter definition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BroadbandFilter {
    pub id: String,
    pub survey: String,
    pub lambda_eff_um: f64,
    pub width_um: f64,
}

/// Returns the built-in catalog of 27 broadband filters across
/// GALEX, SDSS, 2MASS, JWST NIRCam & MIRI, and Spitzer.
#[allow(clippy::approx_constant)]
pub fn builtin_broadband_filters() -> Vec<BroadbandFilter> {
    let raw: &[(&str, &str, f64, f64)] = &[
        // GALEX
        ("GALEX_FUV", "GALEX", 0.1528, 0.0269),
        ("GALEX_NUV", "GALEX", 0.2271, 0.0616),
        // SDSS
        ("SDSS_u", "SDSS", 0.3551, 0.0558),
        ("SDSS_g", "SDSS", 0.4686, 0.1158),
        ("SDSS_r", "SDSS", 0.6166, 0.1111),
        ("SDSS_i", "SDSS", 0.7480, 0.1045),
        ("SDSS_z", "SDSS", 0.8932, 0.1124),
        // 2MASS
        ("2MASS_J", "2MASS", 1.235, 0.162),
        ("2MASS_H", "2MASS", 1.662, 0.251),
        ("2MASS_Ks", "2MASS", 2.159, 0.262),
        // JWST NIRCam
        ("NIRCam_F090W", "JWST NIRCam", 0.902, 0.194),
        ("NIRCam_F115W", "JWST NIRCam", 1.154, 0.225),
        ("NIRCam_F150W", "JWST NIRCam", 1.501, 0.318),
        ("NIRCam_F200W", "JWST NIRCam", 1.989, 0.457),
        ("NIRCam_F277W", "JWST NIRCam", 2.762, 0.683),
        ("NIRCam_F356W", "JWST NIRCam", 3.568, 0.781),
        ("NIRCam_F444W", "JWST NIRCam", 4.421, 1.029),
        // JWST MIRI
        ("MIRI_F560W", "JWST MIRI", 5.60, 1.20),
        ("MIRI_F770W", "JWST MIRI", 7.70, 2.20),
        ("MIRI_F1000W", "JWST MIRI", 10.00, 2.00),
        ("MIRI_F1500W", "JWST MIRI", 15.00, 3.00),
        ("MIRI_F2100W", "JWST MIRI", 21.00, 5.00),
        // Spitzer IRAC & MIPS
        ("Spitzer_IRAC1", "Spitzer", 3.550, 0.750),
        ("Spitzer_IRAC2", "Spitzer", 4.493, 1.015),
        ("Spitzer_IRAC3", "Spitzer", 5.731, 1.425),
        ("Spitzer_IRAC4", "Spitzer", 7.872, 2.905),
        ("Spitzer_MIPS24", "Spitzer", 23.68, 4.70),
    ];

    raw.iter()
        .map(|&(id, survey, lam, w)| BroadbandFilter {
            id: id.to_string(),
            survey: survey.to_string(),
            lambda_eff_um: lam,
            width_um: w,
        })
        .collect()
}

/// Look up a built-in filter by ID (case-insensitive, supports short aliases).
pub fn find_broadband_filter(id: &str) -> Option<BroadbandFilter> {
    let norm = id.trim().to_ascii_lowercase();
    builtin_broadband_filters().into_iter().find(|f| {
        f.id.to_ascii_lowercase() == norm
            || f.id
                .split('_')
                .nth(1)
                .map(|s| s.to_ascii_lowercase() == norm)
                .unwrap_or(false)
    })
}

// ============================================================================
// Public Request / Response Types
// ============================================================================

/// Dust attenuation law choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum DustLaw {
    #[default]
    Calzetti2000,
    Smc,
    CharlotFall2000,
}

impl DustLaw {
    pub fn label(self) -> &'static str {
        match self {
            DustLaw::Calzetti2000 => "Calzetti (2000)",
            DustLaw::Smc => "SMC (Gordon+03)",
            DustLaw::CharlotFall2000 => "Charlot & Fall (2000)",
        }
    }
}

/// Single observed photometric flux measurement.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotometryBandInput {
    /// Filter identifier (e.g. `"SDSS_g"`, `"NIRCam_F200W"`, `"GALEX_FUV"`).
    pub band: String,
    /// Observed flux density in microJanskys ($\mu\mathrm{Jy}$).
    pub flux_ujy: f64,
    /// $1\sigma$ flux uncertainty in microJanskys ($\mu\mathrm{Jy}$).
    pub flux_err_ujy: f64,
    /// Optional custom effective wavelength in $\mu\mathrm{m}$ (overrides catalog if provided).
    #[serde(default)]
    pub lambda_eff_um: Option<f64>,
    /// Optional custom bandwidth in $\mu\mathrm{m}$.
    #[serde(default)]
    pub width_um: Option<f64>,
}

/// Parameter vector for the broadband SED forward model.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SedModelParams {
    /// $\log_{10}(M_* / M_\odot)$
    pub log_mstar: f64,
    /// Stellar population age $t_{\mathrm{age}}$ in Gyr
    pub age_gyr: f64,
    /// Delayed-$\tau$ e-folding timescale $\tau$ in Gyr
    pub tau_gyr: f64,
    /// Metallicity $\log_{10}(Z / Z_\odot)$
    pub log_z_zsun: f64,
    /// V-band dust attenuation $A_V$ in magnitudes
    pub a_v: f64,
    /// Optional mid-IR torus AGN luminosity fraction $f_{\mathrm{AGN}} \in [0, 0.9]$
    #[serde(default)]
    pub f_agn: f64,
}

/// Prior bounds for SED MCMC inference.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedPriorBounds {
    #[serde(default = "default_log_mstar_bounds")]
    pub log_mstar: [f64; 2],
    #[serde(default = "default_age_gyr_bounds")]
    pub age_gyr: [f64; 2],
    #[serde(default = "default_tau_gyr_bounds")]
    pub tau_gyr: [f64; 2],
    #[serde(default = "default_log_z_bounds")]
    pub log_z_zsun: [f64; 2],
    #[serde(default = "default_av_bounds")]
    pub a_v: [f64; 2],
    #[serde(default = "default_f_agn_bounds")]
    pub f_agn: [f64; 2],
}

fn default_log_mstar_bounds() -> [f64; 2] {
    [7.0, 12.5]
}
fn default_age_gyr_bounds() -> [f64; 2] {
    [0.05, 13.0]
}
fn default_tau_gyr_bounds() -> [f64; 2] {
    [0.05, 10.0]
}
fn default_log_z_bounds() -> [f64; 2] {
    [-1.5, 0.4]
}
fn default_av_bounds() -> [f64; 2] {
    [0.0, 4.0]
}
fn default_f_agn_bounds() -> [f64; 2] {
    [0.0, 0.85]
}

impl Default for SedPriorBounds {
    fn default() -> Self {
        Self {
            log_mstar: default_log_mstar_bounds(),
            age_gyr: default_age_gyr_bounds(),
            tau_gyr: default_tau_gyr_bounds(),
            log_z_zsun: default_log_z_bounds(),
            a_v: default_av_bounds(),
            f_agn: default_f_agn_bounds(),
        }
    }
}

/// Request payload for `POST /api/sed-fitter/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedFitterRequest {
    /// Optional preset ID to populate photometry when `photometry` is empty.
    #[serde(default)]
    pub preset_id: Option<String>,
    /// Target spectroscopic or fixed redshift $z \ge 0.001$.
    /// When omitted (`None`), defaults to the selected preset's redshift if `preset_id` is given,
    /// otherwise `0.5`.
    #[serde(default)]
    pub redshift: Option<f64>,
    /// Dust attenuation law (`calzetti2000`, `smc`, `charlot_fall2000`).
    #[serde(default)]
    pub dust_law: DustLaw,
    /// Whether to include the mid-IR torus AGN component ($f_{\mathrm{AGN}}$) as a free parameter.
    #[serde(default)]
    pub include_agn: bool,
    /// Whether to apply Madau (1995) IGM Lyman-forest attenuation.
    #[serde(default = "default_true")]
    pub apply_igm: bool,
    /// Observed broadband photometry bands.
    #[serde(default)]
    pub photometry: Vec<PhotometryBandInput>,
    /// Prior bounds for MCMC parameters.
    #[serde(default)]
    pub priors: SedPriorBounds,
    /// Number of affine-invariant ensemble walkers (even, clamped to 16..=64).
    #[serde(default = "default_n_walkers")]
    pub n_walkers: usize,
    /// Total MCMC steps per walker (clamped to 120..=2000).
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    /// Fraction of steps discarded as burn-in (clamped to 0.15..=0.6).
    #[serde(default = "default_burn_frac")]
    pub burn_fraction: f64,
    /// Deterministic RNG seed.
    #[serde(default = "default_seed")]
    pub seed: u64,
}

fn default_redshift() -> f64 {
    0.5
}
fn default_true() -> bool {
    true
}
fn default_n_walkers() -> usize {
    32
}
fn default_n_steps() -> usize {
    450
}
fn default_burn_frac() -> f64 {
    0.35
}
fn default_seed() -> u64 {
    42_2025
}

impl Default for SedFitterRequest {
    fn default() -> Self {
        Self {
            preset_id: Some("star_forming_spiral".to_string()),
            redshift: None,
            dust_law: DustLaw::Calzetti2000,
            include_agn: false,
            apply_igm: true,
            photometry: Vec::new(),
            priors: SedPriorBounds::default(),
            n_walkers: default_n_walkers(),
            n_steps: default_n_steps(),
            burn_fraction: default_burn_frac(),
            seed: default_seed(),
        }
    }
}

/// Summary statistics for a single recovered parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedPosteriorSummary {
    pub name: String,
    pub label: String,
    pub unit: String,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub mean: f64,
    pub std: f64,
    pub map_value: f64,
    pub r_hat: f64,
}

/// Observed vs best-fit model photometry for a single band.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedBandResidual {
    pub band: String,
    pub survey: String,
    pub lambda_eff_um: f64,
    pub width_um: f64,
    pub flux_obs_ujy: f64,
    pub flux_err_ujy: f64,
    pub flux_model_ujy: f64,
    pub ab_mag_obs: f64,
    pub ab_mag_model: f64,
    pub residual_sigma: f64,
}

/// Single wavelength point on the best-fit SED curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedCurvePoint {
    pub lambda_obs_um: f64,
    pub lambda_rest_um: f64,
    pub flux_total_ujy: f64,
    pub flux_stellar_ujy: f64,
    pub flux_dust_ujy: f64,
    pub flux_agn_ujy: f64,
    pub flux_p16_ujy: f64,
    pub flux_p84_ujy: f64,
    pub igm_transmission: f64,
}

/// Thinned posterior sample for corner plots and diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedPosteriorSample {
    pub log_mstar: f64,
    pub log_sfr: f64,
    pub a_v: f64,
    pub age_gyr: f64,
    pub log_z_zsun: f64,
    pub tau_gyr: f64,
    pub f_agn: f64,
}

/// Built-in galaxy preset specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedPresetSpec {
    pub id: String,
    pub name: String,
    pub redshift: f64,
    pub dust_law: DustLaw,
    pub include_agn: bool,
    pub true_params: SedModelParams,
    pub snr: f64,
    pub photometry: Vec<PhotometryBandInput>,
}

/// Full output of the Broadband SED Bayesian MCMC Fitter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SedFitterResult {
    pub redshift: f64,
    pub cosmic_age_gyr: f64,
    pub luminosity_distance_mpc: f64,
    pub dust_law: DustLaw,
    pub include_agn: bool,
    pub apply_igm: bool,
    pub n_walkers: usize,
    pub n_steps: usize,
    pub burn_steps: usize,
    pub n_posterior_draws: usize,
    pub acceptance_fraction: f64,
    pub chi2_best: f64,
    pub dof: usize,
    pub reduced_chi2: f64,
    pub log_likelihood_best: f64,
    pub best_fit: SedModelParams,
    pub best_fit_log_sfr: f64,
    pub best_fit_mass_weighted_age_gyr: f64,
    pub posteriors: Vec<SedPosteriorSummary>,
    pub band_residuals: Vec<SedBandResidual>,
    pub sed_curve: Vec<SedCurvePoint>,
    pub samples: Vec<SedPosteriorSample>,
    pub csv_export: String,
    pub latex_export: String,
}

// ============================================================================
// Cosmology Helpers
// ============================================================================

/// Dimensionless Hubble parameter $E(z) = \sqrt{\Omega_m(1+z)^3 + \Omega_\Lambda}$.
pub fn cosmo_e_z(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    (OMEGA_M * zp1 * zp1 * zp1 + OMEGA_L).sqrt()
}

/// Luminosity distance $d_L(z)$ in Mpc (Planck18 flat $\Lambda$CDM, delegated to `cosmology::PLANCK18`).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Age of the Universe $t_{\mathrm{univ}}(z)$ in Gyr (Planck18 flat $\Lambda$CDM).
pub fn cosmic_age_gyr(z: f64) -> f64 {
    // Analytical flat LCDM cosmic time:
    // t(z) = (2 / (3 H0 sqrt(Omega_L))) * asinh(sqrt(Omega_L / Omega_m) * (1+z)^(-3/2))
    const H0_GYR_INV: f64 = H0_KMS_MPC / 977.792_221_673; // Gyr^-1
    let zp1 = 1.0 + z.max(0.0);
    let x = (OMEGA_L / OMEGA_M).sqrt() / (zp1 * zp1.sqrt());
    (2.0 / (3.0 * H0_GYR_INV * OMEGA_L.sqrt())) * x.asinh()
}

/// Convert flux density in $\mu\mathrm{Jy}$ to AB magnitude.
pub fn ujy_to_ab_mag(flux_ujy: f64) -> f64 {
    if !flux_ujy.is_finite() || flux_ujy <= 1.0e-12 {
        35.0
    } else {
        23.9 - 2.5 * flux_ujy.log10()
    }
}

// ============================================================================
// Dust Attenuation Laws & Madau (1995) IGM Transmission
// ============================================================================

/// Ratio $A(\lambda) / A_V$ for a given rest-frame wavelength $\lambda_{\mathrm{rest}}$ in $\mu\mathrm{m}$.
pub fn dust_attenuation_ratio(lambda_rest_um: f64, law: DustLaw, is_young_birth_cloud: bool) -> f64 {
    if lambda_rest_um.is_nan() {
        return 0.0;
    }
    let lam = lambda_rest_um.clamp(0.05, 50.0);
    match law {
        DustLaw::Calzetti2000 => {
            // Calzetti et al. (2000), R_V = 4.05
            const RV: f64 = 4.05;
            const INV_RV: f64 = 1.0 / RV;
            const K_012: f64 =
                2.659 * (-2.156 + 1.509 / 0.12 - 0.198 / (0.12 * 0.12) + 0.011 / (0.12 * 0.12 * 0.12)) + RV;
            const K_22: f64 = 2.659 * (-1.857 + 1.040 / 2.20) + RV;
            const K_22_CLAMPED: f64 = if K_22 > 0.05 { K_22 } else { 0.05 };
            let k_lam = if lam < 0.12 {
                // Smooth UV extrapolation below 0.12 um
                K_012 * (0.12 / lam).powf(0.85)
            } else if lam <= 0.63 {
                let inv_lam = 1.0 / lam;
                2.659 * (-2.156 + inv_lam * (1.509 + inv_lam * (-0.198 + 0.011 * inv_lam))) + RV
            } else if lam <= 2.20 {
                2.659 * (-1.857 + 1.040 / lam) + RV
            } else {
                // Smooth power-law tail into mid-IR
                K_22_CLAMPED * (2.20 / lam).powf(1.6)
            };
            (k_lam * INV_RV).max(0.0)
        }
        DustLaw::Smc => {
            // Gordon et al. (2003) SMC Bar average (steep UV, no 2175 A bump)
            if lam <= 2.20 {
                (0.55 / lam).powf(1.22)
            } else {
                (0.55 / 2.20_f64).powf(1.22) * (2.20 / lam).powf(1.7)
            }
        }
        DustLaw::CharlotFall2000 => {
            // Charlot & Fall (2000) two-component power-law:
            // diffuse ISM (t > 10 Myr) has index -0.7; birth clouds (t <= 10 Myr) have 2.5x optical depth
            let base = (0.55 / lam).powf(0.7);
            if is_young_birth_cloud {
                2.5 * base
            } else {
                base
            }
        }
    }
}

/// Madau (1995) IGM Lyman-series and Lyman-continuum transmission $T_{\mathrm{IGM}} \in [0, 1]$.
pub fn madau1995_igm_transmission(lambda_obs_um: f64, z: f64) -> f64 {
    if !lambda_obs_um.is_finite() || !z.is_finite() || z <= 1.0e-4 {
        return 1.0;
    }
    if lambda_obs_um <= 0.0 {
        return 0.0;
    }
    let lam_obs_a = lambda_obs_um * 1.0e4;
    let zp1 = 1.0 + z;
    let lam_rest_a = lam_obs_a / zp1;
    if lam_rest_a >= 1215.67 {
        return 1.0;
    }

    // Lyman series line blanketing (Ly-alpha through Ly-delta, Madau 1995 Table 1)
    const LY_LINES: [(f64, f64); 4] = [
        (1215.67, 0.0036),
        (1025.72, 0.0017),
        (972.54, 0.0012),
        (949.74, 0.00093),
    ];

    let mut tau = 0.0;
    for &(lam_j, a_j) in &LY_LINES {
        if lam_obs_a < lam_j * zp1 && lam_obs_a > lam_j {
            tau += a_j * (lam_obs_a / lam_j).powf(3.46);
        }
    }

    // Photoelectric Lyman-continuum absorption (lambda_rest < 911.75 A, Madau 1995 Eq. 16)
    const LAM_L: f64 = 911.75;
    if lam_obs_a < LAM_L * zp1 {
        let x_c = (lam_obs_a / LAM_L).max(1.0);
        let x_em = zp1;
        let x_c3 = x_c * x_c * x_c;
        let x_c15 = x_c * x_c.sqrt();
        let ln_xc = x_c.ln();
        let ln_xem = x_em.ln();
        let tau_cont = 0.25 * x_c3 * ((0.46 * ln_xem).exp() - (0.46 * ln_xc).exp())
            + 9.4 * x_c15 * ((0.18 * ln_xem).exp() - (0.18 * ln_xc).exp())
            - 0.7 * x_c3 * ((-1.32 * ln_xc).exp() - (-1.32 * ln_xem).exp())
            - 0.023 * ((1.68 * ln_xem).exp() - (1.68 * ln_xc).exp());
        tau += tau_cont.max(0.0);
    }

    (-tau.clamp(0.0, 50.0)).exp()
}

// ============================================================================
// Delayed-Tau SFH & Composite Stellar Population Forward Model
// ============================================================================

/// Chabrier (2003) IMF surviving stellar mass fraction for age `age_gyr`.
pub fn surviving_mass_fraction(age_gyr: f64) -> f64 {
    let f = 1.0 - 0.055 * (1.0 + age_gyr.max(1.0e-4) / 0.0014).ln();
    f.clamp(0.56, 1.0)
}

/// Instantaneous SFR ($M_\odot\,\mathrm{yr}^{-1}$) and mass-weighted age (Gyr)
/// for a delayed-$\tau$ SFH normalized to surviving stellar mass $M_* = 10^{\log M_*}$.
pub fn delayed_tau_sfr_and_mw_age(log_mstar: f64, age_gyr: f64, tau_gyr: f64) -> (f64, f64) {
    let m_star = (log_mstar * LN_10).exp();
    let age = age_gyr.max(1.0e-3);
    let tau = tau_gyr.max(1.0e-3);
    let x = age / tau;
    let ex = (-x).exp();

    // Integral I_1 = int_0^age t e^(-t/tau) dt = tau^2 [1 - (1 + x) e^(-x)]
    let denom = if x < 1.0e-3 {
        0.5 * x * x - x * x * x / 3.0
    } else {
        1.0 - (1.0 + x) * ex
    };
    let i1 = tau * tau * denom.max(1.0e-12);

    // Surviving fraction
    let f_surv = surviving_mass_fraction(age);
    let m_formed = m_star / f_surv;
    let norm_a = m_formed / i1; // M_sun / Gyr^2
    let sfr_msun_yr = (norm_a * age * ex) / 1.0e9;

    // Mean formation time <t_form> = (int_0^age t^2 e^(-t/tau) dt) / I_1
    // int_0^age t^2 e^(-t/tau) dt = tau^3 [2 - (2 + 2x + x^2) e^(-x)]
    let num2 = if x < 1.0e-3 {
        x * x * x / 3.0 - 0.25 * x.powi(4)
    } else {
        2.0 - (2.0 + 2.0 * x + x * x) * ex
    };
    let mean_t_form = tau * (num2 / denom.max(1.0e-12));
    let mw_age = (age - mean_t_form).clamp(0.0, age);

    (sfr_msun_yr.max(1.0e-6), mw_age)
}

/// Normalized Planck function $B_\nu(\lambda, T)$ scaled so $\int B_\nu d\nu = 1$
/// (returns $\pi B_\nu / (\sigma T^4)$ in $\mathrm{Hz}^{-1}$).
#[inline]
fn normalized_planck_nu(lambda_um: f64, temp_k: f64) -> f64 {
    if !lambda_um.is_finite() || lambda_um <= 0.0 {
        return 0.0;
    }
    let t = if temp_k.is_finite() {
        temp_k.max(10.0)
    } else {
        10.0
    };
    let lam_cm = lambda_um * 1.0e-4;
    let nu = C_LIGHT_CGS / lam_cm;
    let h_over_kt = H_PLANCK_CGS / (K_BOLTZ_CGS * t);
    let x = h_over_kt * nu;
    if !x.is_finite() || x <= 0.0 || x > 700.0 {
        return 0.0;
    }
    // Normalization: int_0^inf x^3 / (e^x - 1) dx = pi^4 / 15
    // Cancellation-free Rayleigh-Jeans branch avoids 0/0 as x -> 0.
    let x3_over_expm1 = if x < 1.0e-5 {
        (x * x) / (1.0 + 0.5 * x)
    } else {
        (x * x * x) / x.exp_m1()
    };
    let out = (15.0 / PI.powi(4)) * h_over_kt * x3_over_expm1;
    if out.is_finite() && out > 0.0 { out } else { 0.0 }
}

/// Dust re-emission template (modified blackbody + PAH bands at 6.2, 7.7, 8.6, 11.3 um)
/// normalized to unit frequency integral ($\mathrm{Hz}^{-1}$).
fn dust_reemission_nu(lambda_rest_um: f64, t_dust_k: f64) -> f64 {
    if lambda_rest_um < 2.5 {
        return 0.0;
    }
    // Warm + cold dust modified blackbody mixture (unit frequency integral)
    let cold = 0.82 * normalized_planck_nu(lambda_rest_um, t_dust_k);
    let warm = 0.18 * normalized_planck_nu(lambda_rest_um, (t_dust_k * 2.8).min(180.0));
    // PAH emission features in MIR (6.2, 7.7, 8.6, 11.3 um)
    let pah_peaks = [(6.2, 0.25, 0.20), (7.7, 0.45, 0.42), (8.6, 0.25, 0.16), (11.3, 0.35, 0.22)];
    let mut pah = 0.0;
    for &(lam0, sig, amp) in &pah_peaks {
        let g = (-0.5 * ((lambda_rest_um - lam0) / sig).powi(2)).exp();
        pah += amp * g;
    }
    // Exact frequency integral of the raw PAH sum over lambda >= 2.5 um [Hz], so the convex
    // combination `(1 - f_pah)*(cold + warm) + f_pah*(pah / PAH_RAW_INT_HZ)` integrates to 1.0.
    const PAH_RAW_INT_HZ: f64 = 4.264_625_12e12;
    const F_PAH: f64 = 0.096;
    (1.0 - F_PAH) * (cold + warm) + F_PAH * (pah / PAH_RAW_INT_HZ)
}

/// Clumpy mid-IR AGN torus template (Nenkova et al. 2008 / Fritz et al. 2006 style),
/// normalized to unit frequency integral ($\mathrm{Hz}^{-1}$).
fn agn_torus_nu(lambda_rest_um: f64) -> f64 {
    // Multi-temperature graphite/silicate torus (T = 1100 K, 520 K, 230 K)
    let hot = 0.28 * normalized_planck_nu(lambda_rest_um, 1_100.0);
    let mid = 0.48 * normalized_planck_nu(lambda_rest_um, 520.0);
    let cool = 0.24 * normalized_planck_nu(lambda_rest_um, 230.0);
    // Mild 9.7 um silicate absorption trough; renormalize by exact frequency integral (0.9635737)
    // so `int agn_torus_nu dnu = 1.0`.
    const AGN_TORUS_NORM: f64 = 0.963_573_7;
    let sil_abs = 1.0 - 0.28 * (-0.5 * ((lambda_rest_um - 9.7) / 1.1).powi(2)).exp();
    (hot + mid + cool) * sil_abs / AGN_TORUS_NORM
}

/// Precomputed age- and metallicity-dependent properties for a single SSP quadrature bin,
/// hoisted out of the wavelength/node loop so 8+ transcendentals and Planck prefactors
/// (`l_bol_cgs * f * PLANCK_NORM_CONST * (h/kT)^4`) are evaluated once per likelihood call
/// instead of `3 * N_bands` times.
#[derive(Debug, Clone, Copy, Default)]
struct SspBinProps {
    is_young: bool,
    h_over_kt_ms: f64,
    h_over_kt_rgb: f64,
    /// `l_bol_cgs * f_ms * PLANCK_NORM_CONST * h_over_kt_ms^4`
    ms_planck_coeff: f64,
    /// `l_bol_cgs * f_rgb * PLANCK_NORM_CONST * h_over_kt_rgb^4`
    rgb_planck_coeff: f64,
    break_amp: f64,
    /// `0.22 * h_bump_age`
    h_bump_age_scaled: f64,
}

/// Precomputed quadrature weights and SSP properties for a delayed-$\tau$ SFH at given
/// `(log_mstar, age_gyr, tau_gyr, log_z_zsun)`.
struct SfhQuadrature {
    /// Precomputed age/Z-only SSP properties per quadrature bin
    bins: [SspBinProps; 10],
    /// Clamped metallicity shift `log_z_zsun.clamp(-2.0, 0.6)`
    z_shift: f64,
    /// Total bolometric stellar luminosity (erg/s) for dust energy balance
    total_bol_lum_cgs: f64,
}

const PLANCK_NORM_CONST: f64 = 15.0 / (PI * PI * PI * PI);

fn build_sfh_quadrature(log_mstar: f64, age_gyr: f64, tau_gyr: f64, log_z_zsun: f64) -> SfhQuadrature {
    // 10-point Gauss-Legendre nodes/weights on [0, 1], mapped with power-law spacing
    // u -> s = u^2 so young populations (small t_ssp) are finely resolved.
    // Pre-squared `GL_S = u^2` and Jacobian-weighted `GL_2XW = 2*u*w` avoid per-call multiplies.
    const GL_S: [f64; 10] = [
        0.013_046_735_741_414_14 * 0.013_046_735_741_414_14,
        0.067_468_316_655_507_75 * 0.067_468_316_655_507_75,
        0.160_295_215_850_487_8 * 0.160_295_215_850_487_8,
        0.283_302_302_935_376_4 * 0.283_302_302_935_376_4,
        0.425_562_830_509_184_4 * 0.425_562_830_509_184_4,
        0.574_437_169_490_815_6 * 0.574_437_169_490_815_6,
        0.716_697_697_064_623_6 * 0.716_697_697_064_623_6,
        0.839_704_784_149_512_2 * 0.839_704_784_149_512_2,
        0.932_531_683_344_492_3 * 0.932_531_683_344_492_3,
        0.986_953_264_258_585_9 * 0.986_953_264_258_585_9,
    ];
    const GL_2XW: [f64; 10] = [
        2.0 * 0.013_046_735_741_414_14 * 0.033_335_672_154_344_07,
        2.0 * 0.067_468_316_655_507_75 * 0.074_725_674_575_290_3,
        2.0 * 0.160_295_215_850_487_8 * 0.109_543_181_257_991_02,
        2.0 * 0.283_302_302_935_376_4 * 0.134_633_359_654_998_18,
        2.0 * 0.425_562_830_509_184_4 * 0.147_762_112_357_376_44,
        2.0 * 0.574_437_169_490_815_6 * 0.147_762_112_357_376_44,
        2.0 * 0.716_697_697_064_623_6 * 0.134_633_359_654_998_18,
        2.0 * 0.839_704_784_149_512_2 * 0.109_543_181_257_991_02,
        2.0 * 0.932_531_683_344_492_3 * 0.074_725_674_575_290_3,
        2.0 * 0.986_953_264_258_585_9 * 0.033_335_672_154_344_07,
    ];

    let age = age_gyr.max(0.01);
    let tau = tau_gyr.max(0.01);
    let inv_tau = 1.0 / tau;
    let m_star = (log_mstar * LN_10).exp();
    let m_formed = m_star / surviving_mass_fraction(age);

    let mut ssp_ages = [0.0_f64; 10];
    let mut raw_w = [0.0_f64; 10];
    let mut w_sum = 0.0;

    for i in 0..10 {
        let t_ssp = (GL_S[i] * age).max(0.002);
        let t_form = (age - t_ssp).max(0.0);
        let w = t_form * (-t_form * inv_tau).exp() * GL_2XW[i];
        ssp_ages[i] = t_ssp;
        raw_w[i] = w;
        w_sum += w;
    }

    let scale = if w_sum > 1.0e-30 {
        m_formed / w_sum
    } else {
        m_formed * 0.1
    };
    let mut bins = [SspBinProps::default(); 10];
    let mut total_bol_lum_cgs = 0.0;
    let z_shift = log_z_zsun.clamp(-2.0, 0.6);
    let z_ln10 = z_shift * LN_10;
    let z_factor = (-0.14 * z_ln10).exp();
    let z_t_ms = (-0.075 * z_ln10).exp();
    let z_t_rgb = 3_550.0 * (-0.045 * z_ln10).exp();
    let z_break = 0.14 * (z_shift + 0.5).clamp(-0.8, 1.0);
    const H_OVER_K: f64 = H_PLANCK_CGS / K_BOLTZ_CGS;
    let l_bol_prefactor = 1.15 * z_factor * L_SUN_CGS;
    let t_ms_prefactor = 6_600.0 * z_t_ms;

    for i in 0..10 {
        let mw = if w_sum > 1.0e-30 {
            raw_w[i] * scale
        } else {
            scale
        };
        let t = ssp_ages[i];
        let ln_t = t.ln();
        let l_bol_cgs = mw * (-0.82 * ln_t).exp() * l_bol_prefactor;
        total_bol_lum_cgs += l_bol_cgs;

        let log_t = ln_t * INV_LN_10;
        let t_ms = (t_ms_prefactor * (-0.26 * ln_t).exp()).clamp(3_900.0, 34_000.0);
        let t_rgb = (z_t_rgb * (1.0 - 0.04 * log_t.clamp(-2.0, 1.1))).clamp(2_850.0, 4_100.0);
        let f_rgb = (0.12 + 0.56 / (1.0 + (-2.4 * (log_t + 0.85)).exp())).clamp(0.08, 0.72);
        let f_ms = 1.0 - f_rgb;
        let break_amp = (0.15 + 0.52 / (1.0 + (-2.2 * (log_t + 0.55)).exp()) + z_break)
            .clamp(0.05, 0.82);
        let h_bump_age = 1.0 / (1.0 + (-3.0 * (log_t + 1.0)).exp());

        let h_over_kt_ms = H_OVER_K / t_ms;
        let h_over_kt_rgb = H_OVER_K / t_rgb;
        let h_ms2 = h_over_kt_ms * h_over_kt_ms;
        let h_rgb2 = h_over_kt_rgb * h_over_kt_rgb;
        let l_bol_planck = l_bol_cgs * PLANCK_NORM_CONST;

        bins[i] = SspBinProps {
            is_young: t <= 0.01,
            h_over_kt_ms,
            h_over_kt_rgb,
            ms_planck_coeff: l_bol_planck * f_ms * (h_ms2 * h_ms2),
            rgb_planck_coeff: l_bol_planck * f_rgb * (h_rgb2 * h_rgb2),
            break_amp,
            h_bump_age_scaled: 0.22 * h_bump_age,
        };
    }

    SfhQuadrature {
        bins,
        z_shift,
        total_bol_lum_cgs,
    }
}

/// Evaluate rest-frame SED components (stellar attenuated, dust IR, AGN torus)
/// at observed wavelength `lambda_obs_um`, returning fluxes in $\mu\mathrm{Jy}$.
pub fn evaluate_sed_flux_components_ujy(
    lambda_obs_um: f64,
    redshift: f64,
    params: &SedModelParams,
    dust_law: DustLaw,
    apply_igm: bool,
    dl_cm: f64,
) -> (f64, f64, f64, f64) {
    let quad = build_sfh_quadrature(params.log_mstar, params.age_gyr, params.tau_gyr, params.log_z_zsun);
    evaluate_sed_flux_components_with_quad(
        lambda_obs_um,
        redshift,
        params,
        dust_law,
        apply_igm,
        dl_cm,
        &quad,
    )
}

fn evaluate_sed_flux_components_with_quad(
    lambda_obs_um: f64,
    redshift: f64,
    params: &SedModelParams,
    dust_law: DustLaw,
    apply_igm: bool,
    dl_cm: f64,
    quad: &SfhQuadrature,
) -> (f64, f64, f64, f64) {
    if !lambda_obs_um.is_finite() || lambda_obs_um <= 0.0 || !dl_cm.is_finite() || dl_cm <= 0.0 {
        return (0.0, 0.0, 0.0, 1.0);
    }
    let z_eff = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    let zp1 = 1.0 + z_eff;
    let lam_rest = lambda_obs_um / zp1;

    // 1. Attenuated stellar continuum
    let a_ratio_old = dust_attenuation_ratio(lam_rest, dust_law, false);
    let a_ratio_young = dust_attenuation_ratio(lam_rest, dust_law, true);
    let neg_04_av_ln10 = -0.4 * params.a_v.max(0.0) * LN_10;
    let atten_old = (neg_04_av_ln10 * a_ratio_old).exp();
    let atten_young = (neg_04_av_ln10 * a_ratio_young).exp();

    let nu_rest = C_LIGHT_CGS / (lam_rest * 1.0e-4);
    let nu_rest3 = nu_rest * nu_rest * nu_rest;
    let step_4000 = 1.0 / (1.0 + ((lam_rest - 0.388) / 0.018).exp());
    let h_bump_gauss = (-0.5 * ((lam_rest - 1.62) / 0.28).powi(2)).exp();
    let uv_scale = if lam_rest < 0.45 {
        let uv_weight = ((0.45 - lam_rest) / 0.30).clamp(0.0, 1.0);
        (-0.22 * LN_10 * quad.z_shift * uv_weight).exp()
    } else {
        1.0
    };
    let lyman_scale = if lam_rest < 0.0912 { 0.01 } else { 1.0 };

    let mut l_nu_young = 0.0;
    let mut l_nu_old = 0.0;
    for bin in &quad.bins {
        let x_ms = bin.h_over_kt_ms * nu_rest;
        let p_ms = if x_ms.is_finite() && x_ms > 0.0 && x_ms <= 700.0 {
            let em1 = if x_ms < 1.0e-5 {
                x_ms * (1.0 + 0.5 * x_ms)
            } else {
                x_ms.exp_m1()
            };
            if em1 > 0.0 {
                bin.ms_planck_coeff / em1
            } else {
                0.0
            }
        } else {
            0.0
        };
        let x_rgb = bin.h_over_kt_rgb * nu_rest;
        let p_rgb = if x_rgb.is_finite() && x_rgb > 0.0 && x_rgb <= 700.0 {
            let em1 = if x_rgb < 1.0e-5 {
                x_rgb * (1.0 + 0.5 * x_rgb)
            } else {
                x_rgb.exp_m1()
            };
            if em1 > 0.0 {
                bin.rgb_planck_coeff / em1
            } else {
                0.0
            }
        } else {
            0.0
        };
        let contrib = (p_ms + p_rgb)
            * (1.0 - bin.break_amp * step_4000)
            * (1.0 + bin.h_bump_age_scaled * h_bump_gauss);
        if bin.is_young {
            l_nu_young += contrib;
        } else {
            l_nu_old += contrib;
        }
    }
    let l_nu_stellar =
        (l_nu_young * atten_young + l_nu_old * atten_old) * (uv_scale * lyman_scale * nu_rest3);

    // 2. Energy-balanced dust re-emission (approximate absorbed fraction from A_V)
    let f_abs = (1.0 - (-0.75 * params.a_v.max(0.0)).exp()).clamp(0.0, 0.96);
    let l_dust_bol = quad.total_bol_lum_cgs * f_abs;
    let t_dust_k = (26.0 + 4.0 * redshift.min(5.0)).clamp(24.0, 50.0);
    let l_nu_dust = l_dust_bol * dust_reemission_nu(lam_rest, t_dust_k);

    // 3. Optional clumpy torus AGN component
    let f_agn = params.f_agn.clamp(0.0, 0.9);
    let l_nu_agn = if f_agn > 1.0e-6 {
        let l_agn_bol = (f_agn / (1.0 - f_agn).max(0.1)) * quad.total_bol_lum_cgs * 0.35;
        l_agn_bol * agn_torus_nu(lam_rest)
    } else {
        0.0
    };

    // 4. Madau (1995) IGM transmission
    let igm_t = if apply_igm {
        madau1995_igm_transmission(lambda_obs_um, redshift)
    } else {
        1.0
    };

    let geom = (zp1 * igm_t) / (4.0 * PI * dl_cm * dl_cm * UJY_TO_CGS);
    (
        l_nu_stellar * geom,
        l_nu_dust * geom,
        l_nu_agn * geom,
        igm_t,
    )
}

/// Predict broadband flux in $\mu\mathrm{Jy}$ for a filter using 3-point passband quadrature.
#[allow(clippy::too_many_arguments)]
fn predict_band_flux_ujy(
    lambda_eff_um: f64,
    width_um: f64,
    redshift: f64,
    params: &SedModelParams,
    dust_law: DustLaw,
    apply_igm: bool,
    dl_cm: f64,
    quad: &SfhQuadrature,
) -> f64 {
    let hw = (0.32 * width_um).min(0.45 * lambda_eff_um);
    let nodes = [
        (lambda_eff_um - hw, 0.25),
        (lambda_eff_um, 0.50),
        (lambda_eff_um + hw, 0.25),
    ];
    let mut flux = 0.0;
    for &(lam, w) in &nodes {
        let (fs, fd, fa, _) = evaluate_sed_flux_components_with_quad(
            lam.max(0.05),
            redshift,
            params,
            dust_law,
            apply_igm,
            dl_cm,
            quad,
        );
        flux += w * (fs + fd + fa);
    }
    flux
}

/// Synthesize mock broadband photometry for a given set of filters and true parameters.
#[allow(clippy::too_many_arguments)]
pub fn synthesize_mock_photometry(
    band_ids: &[&str],
    redshift: f64,
    true_params: &SedModelParams,
    dust_law: DustLaw,
    apply_igm: bool,
    snr: f64,
    add_noise: bool,
    seed: u64,
) -> Vec<PhotometryBandInput> {
    let dl_cm = luminosity_distance_mpc(redshift) * MPC_TO_CM;
    let quad = build_sfh_quadrature(
        true_params.log_mstar,
        true_params.age_gyr,
        true_params.tau_gyr,
        true_params.log_z_zsun,
    );
    let mut rng = SplitMix64::new(seed);
    let snr = snr.max(1.0);
    let mut out = Vec::with_capacity(band_ids.len());

    for &band_id in band_ids {
        if let Some(filt) = find_broadband_filter(band_id) {
            let f_true = predict_band_flux_ujy(
                filt.lambda_eff_um,
                filt.width_um,
                redshift,
                true_params,
                dust_law,
                apply_igm,
                dl_cm,
                &quad,
            );
            let f_err = (f_true / snr).max(1.0e-4);
            let f_obs = if add_noise {
                (f_true + f_err * rng.normal()).max(1.0e-5)
            } else {
                f_true
            };
            out.push(PhotometryBandInput {
                band: filt.id,
                flux_ujy: f_obs,
                flux_err_ujy: f_err,
                lambda_eff_um: Some(filt.lambda_eff_um),
                width_um: Some(filt.width_um),
            });
        }
    }
    out
}

/// Built-in galaxy presets covering UV-to-MIR surveys.
pub fn builtin_sed_presets() -> Vec<SedPresetSpec> {
    let mut presets = Vec::new();

    // 1. z = 0.25 Star-Forming Spiral (GALEX + SDSS + 2MASS + Spitzer)
    let p1 = SedModelParams {
        log_mstar: 10.35,
        age_gyr: 4.2,
        tau_gyr: 2.5,
        log_z_zsun: -0.05,
        a_v: 0.65,
        f_agn: 0.0,
    };
    presets.push(SedPresetSpec {
        id: "star_forming_spiral".to_string(),
        name: "Star-Forming Spiral (z = 0.25)".to_string(),
        redshift: 0.25,
        dust_law: DustLaw::Calzetti2000,
        include_agn: false,
        true_params: p1,
        snr: 18.0,
        photometry: synthesize_mock_photometry(
            &[
                "GALEX_FUV",
                "GALEX_NUV",
                "SDSS_u",
                "SDSS_g",
                "SDSS_r",
                "SDSS_i",
                "SDSS_z",
                "2MASS_J",
                "2MASS_H",
                "2MASS_Ks",
                "Spitzer_IRAC1",
                "Spitzer_IRAC2",
                "Spitzer_IRAC4",
            ],
            0.25,
            &p1,
            DustLaw::Calzetti2000,
            true,
            18.0,
            true,
            101,
        ),
    });

    // 2. z = 0.60 Quiescent Massive Elliptical
    let p2 = SedModelParams {
        log_mstar: 11.15,
        age_gyr: 5.8,
        tau_gyr: 0.35,
        log_z_zsun: 0.15,
        a_v: 0.15,
        f_agn: 0.0,
    };
    presets.push(SedPresetSpec {
        id: "quiescent_elliptical".to_string(),
        name: "Quiescent Elliptical (z = 0.60)".to_string(),
        redshift: 0.60,
        dust_law: DustLaw::Calzetti2000,
        include_agn: false,
        true_params: p2,
        snr: 20.0,
        photometry: synthesize_mock_photometry(
            &[
                "SDSS_u",
                "SDSS_g",
                "SDSS_r",
                "SDSS_i",
                "SDSS_z",
                "NIRCam_F115W",
                "NIRCam_F150W",
                "NIRCam_F200W",
                "NIRCam_F277W",
                "NIRCam_F356W",
                "NIRCam_F444W",
            ],
            0.60,
            &p2,
            DustLaw::Calzetti2000,
            true,
            20.0,
            true,
            202,
        ),
    });

    // 3. z = 1.50 Dusty Starburst with Torus AGN (JWST NIRCam + MIRI)
    let p3 = SedModelParams {
        log_mstar: 10.75,
        age_gyr: 1.8,
        tau_gyr: 1.2,
        log_z_zsun: 0.0,
        a_v: 1.85,
        f_agn: 0.32,
    };
    presets.push(SedPresetSpec {
        id: "dusty_agn_starburst".to_string(),
        name: "Dusty AGN Host (z = 1.50)".to_string(),
        redshift: 1.50,
        dust_law: DustLaw::CharlotFall2000,
        include_agn: true,
        true_params: p3,
        snr: 16.0,
        photometry: synthesize_mock_photometry(
            &[
                "SDSS_g",
                "SDSS_r",
                "SDSS_i",
                "NIRCam_F090W",
                "NIRCam_F115W",
                "NIRCam_F150W",
                "NIRCam_F200W",
                "NIRCam_F277W",
                "NIRCam_F356W",
                "NIRCam_F444W",
                "MIRI_F770W",
                "MIRI_F1000W",
                "MIRI_F1500W",
                "MIRI_F2100W",
            ],
            1.50,
            &p3,
            DustLaw::CharlotFall2000,
            true,
            16.0,
            true,
            303,
        ),
    });

    // 4. z = 5.50 JWST High-z Lyman-Break Galaxy (Madau IGM dropout + SMC dust)
    let p4 = SedModelParams {
        log_mstar: 9.45,
        age_gyr: 0.45,
        tau_gyr: 0.30,
        log_z_zsun: -0.75,
        a_v: 0.35,
        f_agn: 0.0,
    };
    presets.push(SedPresetSpec {
        id: "jwst_highz_lbg".to_string(),
        name: "JWST High-z LBG (z = 5.50)".to_string(),
        redshift: 5.50,
        dust_law: DustLaw::Smc,
        include_agn: false,
        true_params: p4,
        snr: 15.0,
        photometry: synthesize_mock_photometry(
            &[
                "SDSS_g",
                "SDSS_r",
                "NIRCam_F090W",
                "NIRCam_F115W",
                "NIRCam_F150W",
                "NIRCam_F200W",
                "NIRCam_F277W",
                "NIRCam_F356W",
                "NIRCam_F444W",
                "MIRI_F770W",
            ],
            5.50,
            &p4,
            DustLaw::Smc,
            true,
            15.0,
            true,
            404,
        ),
    });

    presets
}

// ============================================================================
// Deterministic PRNG (SplitMix64)
// ============================================================================

#[derive(Debug, Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn uniform(&mut self) -> f64 {
        let v = self.next_u64() >> 11;
        (v as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform().max(1.0e-15);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Derive independent deterministic `SplitMix64` RNG streams for each MCMC walker
/// using a master `SplitMix64` seeder so adjacent walkers never share shifted state streams.
fn derive_walker_rngs(seed: u64, n_walkers: usize) -> Vec<SplitMix64> {
    let mut seeder = SplitMix64::new(seed ^ 0xD1B5_4A32_D192_ED03);
    (0..n_walkers)
        .map(|_| SplitMix64::new(seeder.next_u64()))
        .collect()
}

// ============================================================================
// Resolved Photometry & Log-Posterior
// ============================================================================

struct ResolvedBand {
    band: String,
    survey: String,
    lambda_eff_um: f64,
    width_um: f64,
    flux_obs_ujy: f64,
    flux_err_ujy: f64,
}

const MAX_PHOTOMETRY_BANDS: usize = 128;

fn resolve_photometry(inputs: &[PhotometryBandInput]) -> Result<Vec<ResolvedBand>, String> {
    if inputs.len() < 3 {
        return Err("At least 3 photometric bands are required for SED fitting.".to_string());
    }
    if inputs.len() > MAX_PHOTOMETRY_BANDS {
        return Err(format!(
            "Too many photometric bands ({}): maximum allowed is {MAX_PHOTOMETRY_BANDS}.",
            inputs.len()
        ));
    }
    let mut bands = Vec::with_capacity(inputs.len());
    for item in inputs {
        if !item.flux_ujy.is_finite() || !item.flux_err_ujy.is_finite() || item.flux_err_ujy <= 0.0
        {
            return Err(format!(
                "Invalid flux or uncertainty for band '{}': flux={}, err={}",
                item.band, item.flux_ujy, item.flux_err_ujy
            ));
        }
        let catalog_hit = find_broadband_filter(&item.band);
        let (survey, lam, width) = match (catalog_hit, item.lambda_eff_um) {
            (Some(f), None) => (f.survey, f.lambda_eff_um, item.width_um.unwrap_or(f.width_um)),
            (Some(f), Some(l)) => (f.survey, l, item.width_um.unwrap_or(f.width_um)),
            (None, Some(l)) => (
                "Custom".to_string(),
                l,
                item.width_um.unwrap_or(0.2 * l),
            ),
            (None, None) => {
                return Err(format!(
                    "Unknown filter '{}' and no custom lambda_eff_um provided.",
                    item.band
                ));
            }
        };
        if !lam.is_finite() || lam <= 0.02 || lam > 1000.0 {
            return Err(format!("Invalid wavelength {} um for band '{}'.", lam, item.band));
        }
        bands.push(ResolvedBand {
            band: item.band.clone(),
            survey,
            lambda_eff_um: lam,
            width_um: width.max(0.01 * lam),
            flux_obs_ujy: item.flux_ujy,
            flux_err_ujy: item.flux_err_ujy,
        });
    }
    bands.sort_by(|a, b| {
        a.lambda_eff_um
            .partial_cmp(&b.lambda_eff_um)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    Ok(bands)
}

#[derive(Clone, Copy)]
struct InternalBounds {
    lo: [f64; 6],
    hi: [f64; 6],
    dim: usize,
}

fn validate_and_intersect_prior(
    name: &str,
    raw: [f64; 2],
    dom_min: f64,
    dom_max: f64,
) -> Result<[f64; 2], String> {
    if !raw[0].is_finite() || !raw[1].is_finite() {
        return Err(format!(
            "Invalid {name} prior bounds: values must be finite."
        ));
    }
    if raw[0] >= raw[1] {
        return Err(format!(
            "Invalid {name} prior [{:.4}, {:.4}]: lower bound must be strictly less than upper bound.",
            raw[0], raw[1]
        ));
    }
    let lo = raw[0].max(dom_min);
    let hi = raw[1].min(dom_max);
    if !lo.is_finite() || !hi.is_finite() || lo >= hi {
        return Err(format!(
            "Invalid {name} prior [{:.4}, {:.4}]: empty intersection with valid physical domain [{:.4}, {:.4}].",
            raw[0], raw[1], dom_min, dom_max
        ));
    }
    Ok([lo, hi])
}

impl InternalBounds {
    fn from_priors(priors: &SedPriorBounds, cosmic_age: f64, include_agn: bool) -> Result<Self, String> {
        const MIN_AGE_GYR: f64 = 0.01;
        if !cosmic_age.is_finite() || cosmic_age <= MIN_AGE_GYR {
            return Err(format!(
                "Invalid cosmic age {:.4} Gyr for SED prior bounds.",
                cosmic_age
            ));
        }

        let [log_mstar_lo, log_mstar_hi] =
            validate_and_intersect_prior("log_mstar", priors.log_mstar, 3.0, 15.0)?;
        let [age_lo, age_hi] =
            validate_and_intersect_prior("age_gyr", priors.age_gyr, MIN_AGE_GYR, cosmic_age)?;
        let [tau_gyr_lo, tau_gyr_hi] =
            validate_and_intersect_prior("tau_gyr", priors.tau_gyr, 0.01, 50.0)?;
        let [log_z_lo, log_z_hi] =
            validate_and_intersect_prior("log_z_zsun", priors.log_z_zsun, -3.0, 1.0)?;
        let [a_v_lo, a_v_hi] = validate_and_intersect_prior("a_v", priors.a_v, 0.0, 20.0)?;
        let [f_agn_lo, f_agn_hi] =
            validate_and_intersect_prior("f_agn", priors.f_agn, 0.0, 0.90)?;

        let tau_lo = tau_gyr_lo.log10();
        let tau_hi = tau_gyr_hi.log10();

        let lo = [log_mstar_lo, age_lo, tau_lo, log_z_lo, a_v_lo, f_agn_lo];
        let hi = [log_mstar_hi, age_hi, tau_hi, log_z_hi, a_v_hi, f_agn_hi];
        let dim = if include_agn { 6 } else { 5 };
        for d in 0..dim {
            if !lo[d].is_finite() || !hi[d].is_finite() || lo[d] >= hi[d] {
                return Err(format!("Invalid prior bounds for dimension {d}."));
            }
        }
        Ok(Self { lo, hi, dim })
    }

    #[inline]
    fn in_bounds(&self, theta: &[f64; 6]) -> bool {
        for d in 0..self.dim {
            if theta[d] < self.lo[d] || theta[d] > self.hi[d] {
                return false;
            }
        }
        true
    }
}

#[inline]
fn theta_to_params(theta: &[f64; 6], include_agn: bool) -> SedModelParams {
    SedModelParams {
        log_mstar: theta[0],
        age_gyr: theta[1],
        tau_gyr: (theta[2] * LN_10).exp(),
        log_z_zsun: theta[3],
        a_v: theta[4],
        f_agn: if include_agn { theta[5] } else { 0.0 },
    }
}

/// Precomputed invariant quantities for a single wavelength / passband quadrature node.
#[derive(Debug, Clone, Copy)]
struct PrecomputedBandNode {
    nu_rest: f64,
    nu_rest3: f64,
    step_4000: f64,
    uv_weight: f64,
    h_bump_gauss: f64,
    lyman_scale: f64,
    a_ratio_old: f64,
    a_ratio_young: f64,
    same_atten: bool,
    dust_reem_nu: f64,
    agn_nu: f64,
    igm_t: f64,
    geom: f64,
    weighted_geom: f64,
}

impl PrecomputedBandNode {
    #[allow(clippy::too_many_arguments)]
    fn new(
        lam_obs: f64,
        weight: f64,
        redshift: f64,
        zp1: f64,
        t_dust_k: f64,
        dust_law: DustLaw,
        apply_igm: bool,
        inv_area: f64,
    ) -> Self {
        let lam_obs_safe = lam_obs.max(0.05);
        let lam_rest = lam_obs_safe / zp1;
        let nu_rest = C_LIGHT_CGS / (lam_rest.max(0.01) * 1.0e-4);
        let nu_rest3 = nu_rest * nu_rest * nu_rest;
        let step_4000 = 1.0 / (1.0 + ((lam_rest - 0.388) / 0.018).exp());
        let uv_weight = if lam_rest < 0.45 {
            ((0.45 - lam_rest) / 0.30).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let h_bump_gauss = (-0.5 * ((lam_rest - 1.62) / 0.28).powi(2)).exp();
        let lyman_scale = if lam_rest < 0.0912 { 0.01 } else { 1.0 };
        let a_ratio_old = dust_attenuation_ratio(lam_rest, dust_law, false);
        let a_ratio_young = dust_attenuation_ratio(lam_rest, dust_law, true);
        let same_atten = (a_ratio_young - a_ratio_old).abs() <= 1.0e-12;
        let dust_reem_nu = dust_reemission_nu(lam_rest, t_dust_k);
        let agn_nu = agn_torus_nu(lam_rest);
        let igm_t = if apply_igm {
            madau1995_igm_transmission(lam_obs_safe, redshift)
        } else {
            1.0
        };
        let geom = (zp1 * igm_t) * inv_area;
        Self {
            nu_rest,
            nu_rest3,
            step_4000,
            uv_weight,
            h_bump_gauss,
            lyman_scale,
            a_ratio_old,
            a_ratio_young,
            same_atten,
            dust_reem_nu,
            agn_nu,
            igm_t,
            geom,
            weighted_geom: weight * geom,
        }
    }
}

/// Per-likelihood-evaluation hoisted scalar invariants shared across all bands and nodes.
#[derive(Debug, Clone, Copy)]
struct SedEvalContext {
    neg_04_av_ln10: f64,
    uv_z_coeff: f64,
    l_dust_bol: f64,
    l_agn_bol: f64,
    has_agn: bool,
}

impl SedEvalContext {
    #[inline]
    fn new(params: &SedModelParams, quad: &SfhQuadrature) -> Self {
        let a_v = params.a_v.max(0.0);
        let f_abs = (1.0 - (-0.75 * a_v).exp()).clamp(0.0, 0.96);
        let l_dust_bol = quad.total_bol_lum_cgs * f_abs;
        let f_agn = params.f_agn.clamp(0.0, 0.9);
        let has_agn = f_agn > 1.0e-6;
        let l_agn_bol = if has_agn {
            (f_agn / (1.0 - f_agn).max(0.1)) * quad.total_bol_lum_cgs * 0.35
        } else {
            0.0
        };
        Self {
            neg_04_av_ln10: -0.4 * a_v * std::f64::consts::LN_10,
            uv_z_coeff: -0.22 * quad.z_shift * std::f64::consts::LN_10,
            l_dust_bol,
            l_agn_bol,
            has_agn,
        }
    }
}

/// Evaluate raw rest-frame `(l_nu_stellar, l_nu_dust, l_nu_agn)` at a precomputed node.
#[inline]
fn eval_node_lnu(
    node: &PrecomputedBandNode,
    ctx: &SedEvalContext,
    quad: &SfhQuadrature,
) -> (f64, f64, f64) {
    let atten_old = (ctx.neg_04_av_ln10 * node.a_ratio_old).exp();
    let atten_young = if node.same_atten {
        atten_old
    } else {
        (ctx.neg_04_av_ln10 * node.a_ratio_young).exp()
    };

    // Node-level UV blanketing, Lyman break, and hoisted nu_rest^3 apply identically across all 10 SSP bins
    let node_uv_scale = if node.uv_weight > 0.0 {
        (ctx.uv_z_coeff * node.uv_weight).exp() * (node.lyman_scale * node.nu_rest3)
    } else {
        node.lyman_scale * node.nu_rest3
    };

    let mut l_nu_young = 0.0;
    let mut l_nu_old = 0.0;
    let nu_rest = node.nu_rest;
    let step_4000 = node.step_4000;
    let h_bump_gauss = node.h_bump_gauss;

    for bin in &quad.bins {
        let x_ms = bin.h_over_kt_ms * nu_rest;
        let p_ms = if x_ms.is_finite() && x_ms > 0.0 && x_ms <= 700.0 {
            let em1 = if x_ms < 1.0e-5 {
                x_ms * (1.0 + 0.5 * x_ms)
            } else {
                x_ms.exp_m1()
            };
            if em1 > 0.0 {
                bin.ms_planck_coeff / em1
            } else {
                0.0
            }
        } else {
            0.0
        };
        let x_rgb = bin.h_over_kt_rgb * nu_rest;
        let p_rgb = if x_rgb.is_finite() && x_rgb > 0.0 && x_rgb <= 700.0 {
            let em1 = if x_rgb < 1.0e-5 {
                x_rgb * (1.0 + 0.5 * x_rgb)
            } else {
                x_rgb.exp_m1()
            };
            if em1 > 0.0 {
                bin.rgb_planck_coeff / em1
            } else {
                0.0
            }
        } else {
            0.0
        };
        let contrib = (p_ms + p_rgb)
            * (1.0 - bin.break_amp * step_4000)
            * (1.0 + bin.h_bump_age_scaled * h_bump_gauss);
        if bin.is_young {
            l_nu_young += contrib;
        } else {
            l_nu_old += contrib;
        }
    }

    let l_nu_stellar = (l_nu_young * atten_young + l_nu_old * atten_old) * node_uv_scale;
    let l_nu_dust = ctx.l_dust_bol * node.dust_reem_nu;
    let l_nu_agn = if ctx.has_agn {
        ctx.l_agn_bol * node.agn_nu
    } else {
        0.0
    };
    (l_nu_stellar, l_nu_dust, l_nu_agn)
}

/// Evaluate `(f_stellar, f_dust, f_agn)` in uJy at a precomputed wavelength node.
#[inline]
fn eval_node_components(
    node: &PrecomputedBandNode,
    ctx: &SedEvalContext,
    quad: &SfhQuadrature,
) -> (f64, f64, f64) {
    let (ls, ld, la) = eval_node_lnu(node, ctx, quad);
    let g = node.geom;
    (ls * g, ld * g, la * g)
}

/// Precomputed per-band table holding all redshift/dust-law/IGM/filter invariants across MCMC.
#[derive(Debug, Clone)]
struct PrecomputedBand {
    flux_obs_ujy: f64,
    inv_flux_err: f64,
    nodes: [PrecomputedBandNode; 3],
}

fn precompute_bands(
    bands: &[ResolvedBand],
    redshift: f64,
    dust_law: DustLaw,
    apply_igm: bool,
    dl_cm: f64,
) -> Vec<PrecomputedBand> {
    let zp1 = 1.0 + redshift.max(0.0);
    let t_dust_k = (26.0 + 4.0 * redshift.min(5.0)).clamp(24.0, 50.0);
    let inv_area = 1.0 / (4.0 * PI * dl_cm * dl_cm * UJY_TO_CGS);

    bands
        .iter()
        .map(|b| {
            let hw = (0.32 * b.width_um).min(0.45 * b.lambda_eff_um);
            let nodes = [
                PrecomputedBandNode::new(
                    b.lambda_eff_um - hw,
                    0.25,
                    redshift,
                    zp1,
                    t_dust_k,
                    dust_law,
                    apply_igm,
                    inv_area,
                ),
                PrecomputedBandNode::new(
                    b.lambda_eff_um,
                    0.50,
                    redshift,
                    zp1,
                    t_dust_k,
                    dust_law,
                    apply_igm,
                    inv_area,
                ),
                PrecomputedBandNode::new(
                    b.lambda_eff_um + hw,
                    0.25,
                    redshift,
                    zp1,
                    t_dust_k,
                    dust_law,
                    apply_igm,
                    inv_area,
                ),
            ];
            PrecomputedBand {
                flux_obs_ujy: b.flux_obs_ujy,
                inv_flux_err: 1.0 / b.flux_err_ujy,
                nodes,
            }
        })
        .collect()
}

#[inline]
fn predict_band_flux_precomputed(
    band: &PrecomputedBand,
    ctx: &SedEvalContext,
    quad: &SfhQuadrature,
) -> f64 {
    let mut flux = 0.0;
    for node in &band.nodes {
        let (ls, ld, la) = eval_node_lnu(node, ctx, quad);
        flux += (ls + ld + la) * node.weighted_geom;
    }
    flux
}

fn log_likelihood_theta_precomputed(
    theta: &[f64; 6],
    bands: &[PrecomputedBand],
    include_agn: bool,
) -> (f64, f64) {
    let params = theta_to_params(theta, include_agn);
    let quad = build_sfh_quadrature(
        params.log_mstar,
        params.age_gyr,
        params.tau_gyr,
        params.log_z_zsun,
    );
    let ctx = SedEvalContext::new(&params, &quad);
    let mut chi2 = 0.0;
    for b in bands {
        let f_mod = predict_band_flux_precomputed(b, &ctx, &quad);
        if !f_mod.is_finite() {
            return (f64::NEG_INFINITY, f64::INFINITY);
        }
        let r = (b.flux_obs_ujy - f_mod) * b.inv_flux_err;
        let r2 = r * r;
        if !r2.is_finite() {
            return (f64::NEG_INFINITY, f64::INFINITY);
        }
        chi2 += r2;
    }
    let ll = -0.5 * chi2;
    if !ll.is_finite() || !chi2.is_finite() {
        return (f64::NEG_INFINITY, f64::INFINITY);
    }
    (ll, chi2)
}

#[cfg(test)]
fn log_likelihood_theta(
    theta: &[f64; 6],
    bands: &[ResolvedBand],
    redshift: f64,
    dust_law: DustLaw,
    include_agn: bool,
    apply_igm: bool,
    dl_cm: f64,
) -> (f64, f64) {
    let params = theta_to_params(theta, include_agn);
    let quad = build_sfh_quadrature(params.log_mstar, params.age_gyr, params.tau_gyr, params.log_z_zsun);
    let mut chi2 = 0.0;
    for b in bands {
        let f_mod = predict_band_flux_ujy(
            b.lambda_eff_um,
            b.width_um,
            redshift,
            &params,
            dust_law,
            apply_igm,
            dl_cm,
            &quad,
        );
        if !f_mod.is_finite() {
            return (f64::NEG_INFINITY, f64::INFINITY);
        }
        let r = (b.flux_obs_ujy - f_mod) / b.flux_err_ujy;
        let r2 = r * r;
        if !r2.is_finite() {
            return (f64::NEG_INFINITY, f64::INFINITY);
        }
        chi2 += r2;
    }
    let ll = -0.5 * chi2;
    if !ll.is_finite() || !chi2.is_finite() {
        return (f64::NEG_INFINITY, f64::INFINITY);
    }
    (ll, chi2)
}

/// Fast coarse search + coordinate refinement to find a strong MAP starting point.
fn find_map_seed(
    bands: &[PrecomputedBand],
    bounds: &InternalBounds,
    include_agn: bool,
) -> [f64; 6] {
    let mut best_theta = [0.0_f64; 6];
    for d in 0..bounds.dim {
        best_theta[d] = 0.5 * (bounds.lo[d] + bounds.hi[d]);
    }
    let mut best_ll = f64::NEG_INFINITY;

    // Coarse grid over (age, a_v, log_z, f_agn) with analytic log_mstar scaling
    let ages: [f64; 5] = [0.15, 0.45, 1.2, 3.0, 6.0];
    let avs: [f64; 4] = [0.1, 0.5, 1.2, 2.2];
    let log_taus: [f64; 3] = [-0.6, 0.0, 0.5];
    let log_zs: [f64; 2] = [-0.6, 0.0];
    let agn_grid: &[f64] = if include_agn { &[0.02, 0.25, 0.55] } else { &[0.0] };

    let mut ref_fluxes = vec![0.0_f64; bands.len()];
    for &age_raw in &ages {
        let age = age_raw.clamp(bounds.lo[1], bounds.hi[1]);
        for &lt_raw in &log_taus {
            let lt = lt_raw.clamp(bounds.lo[2], bounds.hi[2]);
            let tau_gyr = (lt * LN_10).exp();
            for &lz_raw in &log_zs {
                let lz = lz_raw.clamp(bounds.lo[3], bounds.hi[3]);
                // SFH quadrature depends only on (age, tau, log_z); hoist outside (a_v, f_agn).
                let quad = build_sfh_quadrature(10.0, age, tau_gyr, lz);
                for &av_raw in &avs {
                    let av = av_raw.clamp(bounds.lo[4], bounds.hi[4]);
                    for &fa_raw in agn_grid {
                        let fa = if include_agn {
                            fa_raw.clamp(bounds.lo[5], bounds.hi[5])
                        } else {
                            0.0
                        };
                        let ref_params = SedModelParams {
                            log_mstar: 10.0,
                            age_gyr: age,
                            tau_gyr,
                            log_z_zsun: lz,
                            a_v: av,
                            f_agn: fa,
                        };
                        let ctx = SedEvalContext::new(&ref_params, &quad);
                        let mut num = 0.0;
                        let mut den = 0.0;
                        for (idx, b) in bands.iter().enumerate() {
                            let f_ref = predict_band_flux_precomputed(b, &ctx, &quad);
                            ref_fluxes[idx] = f_ref;
                            let inv_var = b.inv_flux_err * b.inv_flux_err;
                            num += b.flux_obs_ujy * f_ref * inv_var;
                            den += f_ref * f_ref * inv_var;
                        }
                        if den <= 1.0e-30 || num <= 0.0 {
                            continue;
                        }
                        let scale = (num / den).clamp(1.0e-4, 1.0e4);
                        let lm = (10.0 + scale.log10()).clamp(bounds.lo[0], bounds.hi[0]);
                        // Model fluxes scale strictly linearly with M_* = 10^log_mstar,
                        // avoiding a redundant second SFH quadrature + band evaluation pass.
                        let mass_scale = ((lm - 10.0) * LN_10).exp();
                        let mut chi2 = 0.0;
                        let mut valid = true;
                        for (idx, b) in bands.iter().enumerate() {
                            let f_mod = ref_fluxes[idx] * mass_scale;
                            let r = (b.flux_obs_ujy - f_mod) * b.inv_flux_err;
                            let r2 = r * r;
                            if !r2.is_finite() {
                                valid = false;
                                break;
                            }
                            chi2 += r2;
                        }
                        if !valid {
                            continue;
                        }
                        let ll = -0.5 * chi2;
                        if ll.is_finite() && ll > best_ll {
                            best_ll = ll;
                            best_theta = [lm, age, lt, lz, av, fa];
                        }
                    }
                }
            }
        }
    }

    // Coordinate pattern-search polish (fast local convergence before ensemble initialization)
    let mut step: [f64; 6] = [0.25, 0.35, 0.25, 0.25, 0.25, 0.12];
    for _iter in 0..14 {
        let mut improved = false;
        for d in 0..bounds.dim {
            let s = step[d].min(0.25 * (bounds.hi[d] - bounds.lo[d]));
            for &dir in &[-1.0_f64, 1.0_f64] {
                let mut cand = best_theta;
                cand[d] = (cand[d] + dir * s).clamp(bounds.lo[d], bounds.hi[d]);
                let (ll, _) = log_likelihood_theta_precomputed(&cand, bands, include_agn);
                if ll.is_finite() && ll > best_ll {
                    best_ll = ll;
                    best_theta = cand;
                    improved = true;
                }
            }
        }
        if !improved {
            for s in &mut step {
                *s *= 0.5;
            }
        }
    }

    best_theta
}

// ============================================================================
// Statistics, Diagnostics & Export Formatters
// ============================================================================

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    let idx = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = idx.floor() as usize;
    let hi = idx.ceil() as usize;
    let frac = idx - (lo as f64);
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn compute_split_rhat(chains: &[Vec<f64>]) -> f64 {
    // Split each walker chain in half and compute Gelman-Rubin R-hat
    let mut halves: Vec<&[f64]> = Vec::with_capacity(chains.len() * 2);
    for ch in chains {
        if ch.len() >= 4 {
            let mid = ch.len() / 2;
            halves.push(&ch[..mid]);
            halves.push(&ch[mid..2 * mid]);
        }
    }
    let m = halves.len();
    if m < 2 {
        return 1.0;
    }
    let n = halves[0].len() as f64;
    let mut means = Vec::with_capacity(m);
    let mut vars = Vec::with_capacity(m);
    for h in &halves {
        let mu = h.iter().sum::<f64>() / n;
        let var = h.iter().map(|&v| (v - mu) * (v - mu)).sum::<f64>() / (n - 1.0).max(1.0);
        means.push(mu);
        vars.push(var);
    }
    let grand_mean = means.iter().sum::<f64>() / (m as f64);
    let b_var = n
        * means
            .iter()
            .map(|&mu| (mu - grand_mean) * (mu - grand_mean))
            .sum::<f64>()
        / ((m - 1) as f64);
    let w_var = vars.iter().sum::<f64>() / (m as f64);
    if w_var <= 1.0e-18 {
        return if b_var <= 1.0e-18 { 1.0 } else { 999.0 };
    }
    let var_hat = ((n - 1.0) / n) * w_var + (1.0 / n) * b_var;
    (var_hat / w_var).sqrt().max(1.0)
}

fn summarize_parameter(
    name: &str,
    label: &str,
    unit: &str,
    chains: &[Vec<f64>],
    map_value: f64,
) -> SedPosteriorSummary {
    let total_len: usize = chains.iter().map(Vec::len).sum();
    let mut all = Vec::with_capacity(total_len);
    for c in chains {
        all.extend_from_slice(c);
    }
    all.sort_unstable_by(|a, b| a.total_cmp(b));
    let n = all.len().max(1) as f64;
    let mean = all.iter().sum::<f64>() / n;
    let var = all.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / n;
    SedPosteriorSummary {
        name: name.to_string(),
        label: label.to_string(),
        unit: unit.to_string(),
        p16: quantile_sorted(&all, 0.16),
        p50: quantile_sorted(&all, 0.50),
        p84: quantile_sorted(&all, 0.84),
        mean,
        std: var.sqrt(),
        map_value,
        r_hat: compute_split_rhat(chains),
    }
}

/// Format posterior summary + photometry residuals as CSV.
pub fn format_sed_csv(result: &SedFitterResult) -> String {
    let mut out = String::with_capacity(
        512 + result.posteriors.len() * 96 + result.band_residuals.len() * 96,
    );
    out.push_str("# HaloSight Broadband SED Bayesian MCMC Summary\n");
    let _ = writeln!(
        out,
        "# redshift={:.4}, dust_law={}, reduced_chi2={:.3}, acceptance={:.3}",
        result.redshift,
        result.dust_law.label(),
        result.reduced_chi2,
        result.acceptance_fraction
    );
    out.push_str("parameter,unit,p16,p50,p84,mean,std,map,r_hat\n");
    for p in &result.posteriors {
        let _ = writeln!(
            out,
            "{},{},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.3}",
            p.name, p.unit, p.p16, p.p50, p.p84, p.mean, p.std, p.map_value, p.r_hat
        );
    }
    out.push_str("\n# Photometry Residuals\n");
    out.push_str("band,survey,lambda_eff_um,flux_obs_ujy,flux_err_ujy,flux_model_ujy,residual_sigma\n");
    for b in &result.band_residuals {
        let _ = writeln!(
            out,
            "{},{},{:.4},{:.5e},{:.5e},{:.5e},{:.3}",
            b.band,
            b.survey,
            b.lambda_eff_um,
            b.flux_obs_ujy,
            b.flux_err_ujy,
            b.flux_model_ujy,
            b.residual_sigma
        );
    }
    out
}

/// Format posterior summary as a publication-ready ApJ `deluxetable*`.
pub fn format_sed_apj_latex(result: &SedFitterResult) -> String {
    let mut out = String::with_capacity(512 + result.posteriors.len() * 96);
    out.push_str("\\begin{deluxetable*}{lccc}\n");
    out.push_str("\\tablecaption{Broadband SED Bayesian MCMC Posterior Summary ");
    let _ = writeln!(
        out,
        "($z = {:.3}$, {}, $\\chi^2_\\nu = {:.2}$)}}",
        result.redshift,
        result.dust_law.label(),
        result.reduced_chi2
    );
    out.push_str("\\tablehead{\\colhead{Parameter} & \\colhead{Median ($16\\text{--}84\\%$)} & \\colhead{MAP} & \\colhead{$\\hat{R}$}}\n");
    out.push_str("\\startdata\n");
    for p in &result.posteriors {
        let plus = p.p84 - p.p50;
        let minus = p.p50 - p.p16;
        let tex_name = match p.name.as_str() {
            "log_mstar" => "$\\log_{10}(M_* / M_\\odot)$",
            "log_sfr" => "$\\log_{10}(\\mathrm{SFR} / M_\\odot\\,\\mathrm{yr}^{-1})$",
            "a_v" => "$A_V$ (mag)",
            "age_gyr" => "$t_{\\mathrm{age}}$ (Gyr)",
            "log_z_zsun" => "$\\log_{10}(Z / Z_\\odot)$",
            "tau_gyr" => "$\\tau$ (Gyr)",
            "f_agn" => "$f_{\\mathrm{AGN}}$",
            _ => p.label.as_str(),
        };
        let _ = writeln!(
            out,
            "{} & ${:.3}^{{+{:.3}}}_{{-{:.3}}}$ & ${:.3}$ & ${:.3}$ \\\\",
            tex_name, p.p50, plus, minus, p.map_value, p.r_hat
        );
    }
    out.push_str("\\enddata\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ============================================================================
// Main Affine-Invariant Ensemble MCMC Driver (Goodman & Weare 2010)
// ============================================================================

/// Run the Broadband SED Bayesian MCMC Fitter.
pub fn run_sed_mcmc(req: &SedFitterRequest) -> Result<SedFitterResult, String> {
    // Resolve preset if provided (used for default redshift and/or default photometry)
    let preset = if let Some(pid) = &req.preset_id {
        Some(
            builtin_sed_presets()
                .into_iter()
                .find(|p| p.id == *pid)
                .ok_or_else(|| format!("Unknown SED preset_id '{pid}'."))?,
        )
    } else {
        None
    };

    let redshift = req
        .redshift
        .or_else(|| preset.as_ref().map(|p| p.redshift))
        .unwrap_or_else(default_redshift);

    if !redshift.is_finite() || !(0.001..=20.0).contains(&redshift) {
        return Err(format!(
            "Redshift must be in [0.001, 20.0], got {redshift}."
        ));
    }

    // Resolve photometry (either directly supplied or from preset_id)
    let raw_phot = if !req.photometry.is_empty() {
        req.photometry.clone()
    } else if let Some(p) = preset {
        p.photometry
    } else {
        return Err("Provide either photometry bands or a preset_id.".to_string());
    };

    let bands = resolve_photometry(&raw_phot)?;
    let cosmic_age = cosmic_age_gyr(redshift);
    let dl_mpc = luminosity_distance_mpc(redshift);
    let dl_cm = dl_mpc * MPC_TO_CM;

    let bounds = InternalBounds::from_priors(&req.priors, cosmic_age, req.include_agn)?;
    let dim = bounds.dim;

    // Clamp ensemble configuration
    let mut n_walkers = req.n_walkers.clamp(16, 64);
    if n_walkers % 2 == 1 {
        n_walkers += 1;
    }
    let n_steps = req.n_steps.clamp(120, 2000);
    let burn_frac = req.burn_fraction.clamp(0.15, 0.60);
    let burn_steps = ((n_steps as f64) * burn_frac).round() as usize;
    let keep_steps = n_steps.saturating_sub(burn_steps).max(1);

    let mut rng = SplitMix64::new(req.seed);
    let precomp_bands = precompute_bands(&bands, redshift, req.dust_law, req.apply_igm, dl_cm);

    // 1. Fast MAP initialization
    let map_seed = find_map_seed(&precomp_bands, &bounds, req.include_agn);

    // 2. Initialize walkers in a compact ball around MAP
    let init_sigma: [f64; 6] = [0.08, 0.12, 0.12, 0.12, 0.08, 0.04];
    let mut walkers = vec![[0.0_f64; 6]; n_walkers];
    let mut log_probs = vec![f64::NEG_INFINITY; n_walkers];
    let mut chi2s = vec![f64::INFINITY; n_walkers];
    let mut best_ll = f64::NEG_INFINITY;
    let mut best_chi2 = f64::INFINITY;
    let mut best_theta = map_seed;

    for w in 0..n_walkers {
        let mut th = map_seed;
        if w > 0 {
            for d in 0..dim {
                let s = init_sigma[d].min(0.15 * (bounds.hi[d] - bounds.lo[d]));
                th[d] = (map_seed[d] + s * rng.normal()).clamp(bounds.lo[d], bounds.hi[d]);
            }
        }
        let (ll, chi2) = log_likelihood_theta_precomputed(&th, &precomp_bands, req.include_agn);
        walkers[w] = th;
        log_probs[w] = ll;
        chi2s[w] = chi2;
        if ll.is_finite() && ll > best_ll {
            best_ll = ll;
            best_chi2 = chi2;
            best_theta = th;
        }
    }
    if !best_ll.is_finite() {
        return Err("Failed to evaluate a finite SED likelihood within the prior bounds.".to_string());
    }

    // 3. Goodman & Weare (2010) stretch-move ensemble MCMC (parallelized red-black half-steps)
    const STRETCH_A: f64 = 2.0;
    let half = n_walkers / 2;
    let mut n_accept = 0usize;
    let mut n_total = 0usize;
    let mut walker_rngs = derive_walker_rngs(req.seed, n_walkers);

    // Per-walker post-burn-in chains for each tracked parameter
    let mut ch_log_mstar = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_log_sfr = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_a_v = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_age_gyr = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_log_z = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_tau_gyr = vec![Vec::with_capacity(keep_steps); n_walkers];
    let mut ch_f_agn = vec![Vec::with_capacity(keep_steps); n_walkers];

    let include_agn = req.include_agn;
    for step in 0..n_steps {
        for sub in 0..2 {
            let (first_w, second_w) = walkers.split_at_mut(half);
            let (first_lp, second_lp) = log_probs.split_at_mut(half);
            let (first_c2, second_c2) = chi2s.split_at_mut(half);
            let (first_rng, second_rng) = walker_rngs.split_at_mut(half);
            let (active_w, comp_w, active_lp, active_c2, active_rng) = if sub == 0 {
                (first_w, &*second_w, first_lp, first_c2, first_rng)
            } else {
                (second_w, &*first_w, second_lp, second_c2, second_rng)
            };

            let sub_accepts: usize = active_w
                .par_iter_mut()
                .zip(active_lp.par_iter_mut())
                .zip(active_c2.par_iter_mut())
                .zip(active_rng.par_iter_mut())
                .map(|(((cur_w, cur_lp), cur_c2), wrng)| {
                    let partner = (wrng.next_u64() as usize) % half;
                    let partner_w = &comp_w[partner];
                    // Draw z from g(z) ~ 1/sqrt(z) on [1/a, a]
                    let u = wrng.uniform();
                    let z = ((STRETCH_A - 1.0) * u + 1.0).powi(2) / STRETCH_A;

                    let mut prop = [0.0_f64; 6];
                    for d in 0..dim {
                        prop[d] = partner_w[d] + z * (cur_w[d] - partner_w[d]);
                    }

                    if bounds.in_bounds(&prop) {
                        let (ll_prop, chi2_prop) =
                            log_likelihood_theta_precomputed(&prop, &precomp_bands, include_agn);
                        if ll_prop.is_finite() {
                            let log_acc = ((dim - 1) as f64) * z.ln() + (ll_prop - *cur_lp);
                            if log_acc.is_finite()
                                && (log_acc >= 0.0 || wrng.uniform().max(1.0e-15).ln() < log_acc)
                            {
                                *cur_w = prop;
                                *cur_lp = ll_prop;
                                *cur_c2 = chi2_prop;
                                return 1usize;
                            }
                        }
                    }
                    0usize
                })
                .sum();

            n_total += half;
            n_accept += sub_accepts;
            for ((w, &lp), &c2) in active_w
                .iter()
                .zip(active_lp.iter())
                .zip(active_c2.iter())
            {
                if lp > best_ll {
                    best_ll = lp;
                    best_chi2 = c2;
                    best_theta = *w;
                }
            }
        }

        if step >= burn_steps {
            for w in 0..n_walkers {
                let p = theta_to_params(&walkers[w], req.include_agn);
                let (sfr, _) = delayed_tau_sfr_and_mw_age(p.log_mstar, p.age_gyr, p.tau_gyr);
                ch_log_mstar[w].push(p.log_mstar);
                ch_log_sfr[w].push(sfr.log10());
                ch_a_v[w].push(p.a_v);
                ch_age_gyr[w].push(p.age_gyr);
                ch_log_z[w].push(p.log_z_zsun);
                ch_tau_gyr[w].push(p.tau_gyr);
                if req.include_agn {
                    ch_f_agn[w].push(p.f_agn);
                }
            }
        }
    }

    // 4. Posterior summaries
    let best_fit = theta_to_params(&best_theta, req.include_agn);
    let (best_sfr, best_mw_age) =
        delayed_tau_sfr_and_mw_age(best_fit.log_mstar, best_fit.age_gyr, best_fit.tau_gyr);
    let best_fit_log_sfr = best_sfr.log10();

    let mut posteriors = vec![
        summarize_parameter("log_mstar", "log₁₀(M* / M☉)", "dex", &ch_log_mstar, best_fit.log_mstar),
        summarize_parameter("log_sfr", "log₁₀(SFR)", "M☉ yr⁻¹", &ch_log_sfr, best_fit_log_sfr),
        summarize_parameter("a_v", "A_V", "mag", &ch_a_v, best_fit.a_v),
        summarize_parameter("age_gyr", "Age", "Gyr", &ch_age_gyr, best_fit.age_gyr),
        summarize_parameter("log_z_zsun", "log₁₀(Z / Z☉)", "dex", &ch_log_z, best_fit.log_z_zsun),
        summarize_parameter("tau_gyr", "τ", "Gyr", &ch_tau_gyr, best_fit.tau_gyr),
    ];
    if req.include_agn {
        posteriors.push(summarize_parameter(
            "f_agn",
            "f_AGN",
            "frac",
            &ch_f_agn,
            best_fit.f_agn,
        ));
    }

    // 5. Observed vs best-fit photometry residuals
    let best_quad = build_sfh_quadrature(
        best_fit.log_mstar,
        best_fit.age_gyr,
        best_fit.tau_gyr,
        best_fit.log_z_zsun,
    );
    let mut band_residuals = Vec::with_capacity(bands.len());
    for b in &bands {
        let f_mod = predict_band_flux_ujy(
            b.lambda_eff_um,
            b.width_um,
            redshift,
            &best_fit,
            req.dust_law,
            req.apply_igm,
            dl_cm,
            &best_quad,
        );
        band_residuals.push(SedBandResidual {
            band: b.band.clone(),
            survey: b.survey.clone(),
            lambda_eff_um: b.lambda_eff_um,
            width_um: b.width_um,
            flux_obs_ujy: b.flux_obs_ujy,
            flux_err_ujy: b.flux_err_ujy,
            flux_model_ujy: f_mod,
            ab_mag_obs: ujy_to_ab_mag(b.flux_obs_ujy),
            ab_mag_model: ujy_to_ab_mag(f_mod),
            residual_sigma: (b.flux_obs_ujy - f_mod) / b.flux_err_ujy,
        });
    }

    // 6. Thinned posterior samples (up to 360 draws) for corner plots & SED uncertainty envelope
    let total_draws = n_walkers * keep_steps;
    let target_samples = 360usize.min(total_draws);
    let stride = (total_draws / target_samples.max(1)).max(1);
    let mut samples = Vec::with_capacity(target_samples);
    let mut idx = 0usize;
    for s in 0..keep_steps {
        for w in 0..n_walkers {
            if idx.is_multiple_of(stride) && samples.len() < target_samples {
                samples.push(SedPosteriorSample {
                    log_mstar: ch_log_mstar[w][s],
                    log_sfr: ch_log_sfr[w][s],
                    a_v: ch_a_v[w][s],
                    age_gyr: ch_age_gyr[w][s],
                    log_z_zsun: ch_log_z[w][s],
                    tau_gyr: ch_tau_gyr[w][s],
                    f_agn: if req.include_agn { ch_f_agn[w][s] } else { 0.0 },
                });
            }
            idx += 1;
        }
    }

    // 7. Best-fit SED curve + 16-84th percentile posterior envelope (120 log-spaced points,
    //    precomputing per-wavelength dust/AGN/IGM nodes once and evaluating in parallel with Rayon)
    let env_count = samples.len().min(48);
    let env_step = (samples.len() / env_count.max(1)).max(1);
    let env_draws: Vec<(SedEvalContext, SfhQuadrature)> = samples
        .iter()
        .step_by(env_step)
        .take(env_count)
        .map(|s| {
            let p = SedModelParams {
                log_mstar: s.log_mstar,
                age_gyr: s.age_gyr,
                tau_gyr: s.tau_gyr,
                log_z_zsun: s.log_z_zsun,
                a_v: s.a_v,
                f_agn: s.f_agn,
            };
            let q = build_sfh_quadrature(p.log_mstar, p.age_gyr, p.tau_gyr, p.log_z_zsun);
            let ctx = SedEvalContext::new(&p, &q);
            (ctx, q)
        })
        .collect();
    let best_ctx = SedEvalContext::new(&best_fit, &best_quad);

    let n_wave = 120usize;
    let ln_lmin = 0.11_f64.ln();
    let d_ln_l = (30.0_f64.ln() - ln_lmin) / ((n_wave - 1) as f64);
    let zp1 = 1.0 + redshift.max(0.0);
    let inv_zp1 = 1.0 / (1.0 + redshift);
    let t_dust_k = (26.0 + 4.0 * redshift.min(5.0)).clamp(24.0, 50.0);
    let inv_area = 1.0 / (4.0 * PI * dl_cm * dl_cm * UJY_TO_CGS);
    let dust_law = req.dust_law;
    let apply_igm = req.apply_igm;

    let sed_curve: Vec<SedCurvePoint> = (0..n_wave)
        .into_par_iter()
        .map_init(
            || Vec::with_capacity(env_draws.len()),
            |env_buf, i| {
                let lam_obs = (ln_lmin + (i as f64) * d_ln_l).exp();
                let node = PrecomputedBandNode::new(
                    lam_obs, 1.0, redshift, zp1, t_dust_k, dust_law, apply_igm, inv_area,
                );
                let (fs, fd, fa) = eval_node_components(&node, &best_ctx, &best_quad);
                let f_tot = fs + fd + fa;

                env_buf.clear();
                for (ctx, q) in &env_draws {
                    let (es, ed, ea) = eval_node_lnu(&node, ctx, q);
                    env_buf.push((es + ed + ea) * node.geom);
                }
                env_buf.sort_unstable_by(|a, b| a.total_cmp(b));
                let p16 = if env_buf.is_empty() {
                    f_tot
                } else {
                    quantile_sorted(env_buf, 0.16)
                };
                let p84 = if env_buf.is_empty() {
                    f_tot
                } else {
                    quantile_sorted(env_buf, 0.84)
                };

                SedCurvePoint {
                    lambda_obs_um: lam_obs,
                    lambda_rest_um: lam_obs * inv_zp1,
                    flux_total_ujy: f_tot,
                    flux_stellar_ujy: fs,
                    flux_dust_ujy: fd,
                    flux_agn_ujy: fa,
                    flux_p16_ujy: p16,
                    flux_p84_ujy: p84,
                    igm_transmission: node.igm_t,
                }
            },
        )
        .collect();

    let dof = bands.len().saturating_sub(dim).max(1);
    let reduced_chi2 = best_chi2 / (dof as f64);
    let acceptance_fraction = (n_accept as f64) / (n_total.max(1) as f64);

    let mut result = SedFitterResult {
        redshift,
        cosmic_age_gyr: cosmic_age,
        luminosity_distance_mpc: dl_mpc,
        dust_law: req.dust_law,
        include_agn: req.include_agn,
        apply_igm: req.apply_igm,
        n_walkers,
        n_steps,
        burn_steps,
        n_posterior_draws: total_draws,
        acceptance_fraction,
        chi2_best: best_chi2,
        dof,
        reduced_chi2,
        log_likelihood_best: best_ll,
        best_fit,
        best_fit_log_sfr,
        best_fit_mass_weighted_age_gyr: best_mw_age,
        posteriors,
        band_residuals,
        sed_curve,
        samples,
        csv_export: String::new(),
        latex_export: String::new(),
    };
    result.csv_export = format_sed_csv(&result);
    result.latex_export = format_sed_apj_latex(&result);

    Ok(result)
}

// ============================================================================
// Unit Tests (Physics + Noiseless & Noisy Synthetic Recovery within 2-sigma)
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    fn find_post<'a>(res: &'a SedFitterResult, name: &str) -> &'a SedPosteriorSummary {
        res.posteriors
            .iter()
            .find(|p| p.name == name)
            .expect("posterior summary missing")
    }

    #[test]
    fn madau1995_igm_suppresses_lyman_forest_at_high_z() {
        // Above rest-frame Ly-alpha (1215.67 A), transmission is unity
        let t_red = madau1995_igm_transmission(1.0, 5.0); // rest = 1667 A
        assert!((t_red - 1.0).abs() < 1.0e-12);

        // In Lyman-alpha forest at z = 5 (obs = 0.65 um -> rest = 1083 A):
        // Madau (1995) Table 1 Ly-alpha optical depth tau = 0.0036 * (6500 / 1215.67)^3.46 = 1.1920 -> T = exp(-1.1920) = 0.3036
        let t_forest = madau1995_igm_transmission(0.65, 5.0);
        let tau_ly_a_expected = 0.0036 * (6500.0_f64 / 1215.67).powf(3.46);
        let t_forest_expected = (-tau_ly_a_expected).exp();
        assert!(
            (t_forest - t_forest_expected).abs() < 1.0e-6,
            "Madau (1995) Ly-alpha forest T(0.65um, z=5) expected {t_forest_expected:.6}, got {t_forest:.6}"
        );

        // Below Lyman limit at z = 5 (obs = 0.50 um -> rest = 833 A)
        let t_lyc = madau1995_igm_transmission(0.50, 5.0);
        assert!(t_lyc < 0.02, "t_lyc={t_lyc}");
    }

    #[test]
    fn dust_laws_monotonically_increase_toward_uv() {
        for law in [DustLaw::Calzetti2000, DustLaw::Smc, DustLaw::CharlotFall2000] {
            let k_uv = dust_attenuation_ratio(0.20, law, false);
            let k_v = dust_attenuation_ratio(0.55, law, false);
            let k_ir = dust_attenuation_ratio(2.00, law, false);
            assert!(k_uv > k_v && k_v > k_ir, "law={law:?}: {k_uv}, {k_v}, {k_ir}");
            assert!((k_v - 1.0).abs() < 0.05, "law={law:?} A_V norm={k_v}");
        }
        // Quantitative Calzetti et al. (2000, ApJ 533, 682, Eq. 4) anchors with R_V = 4.05:
        // k(0.55 um) / R_V = 0.9995, k(0.15 um) / R_V = 2.5515, k(1.25 um) / R_V = 0.3279
        let cal_v = dust_attenuation_ratio(0.55, DustLaw::Calzetti2000, false);
        assert!(
            (cal_v - 0.9995).abs() < 1.0e-3,
            "Calzetti (2000) k(0.55um)/R_V expected 0.9995, got {cal_v:.6}"
        );
        let cal_fuv = dust_attenuation_ratio(0.15, DustLaw::Calzetti2000, false);
        assert!(
            (cal_fuv - 2.5515).abs() < 2.0e-3,
            "Calzetti (2000) k(0.15um)/R_V expected 2.5515, got {cal_fuv:.6}"
        );
        let cal_j = dust_attenuation_ratio(1.25, DustLaw::Calzetti2000, false);
        assert!(
            (cal_j - 0.3279).abs() < 2.0e-3,
            "Calzetti (2000) k(1.25um)/R_V expected 0.3279, got {cal_j:.6}"
        );
        // Charlot & Fall birth clouds have 2.5x optical depth of diffuse ISM
        let cf_ism = dust_attenuation_ratio(0.55, DustLaw::CharlotFall2000, false);
        let cf_bc = dust_attenuation_ratio(0.55, DustLaw::CharlotFall2000, true);
        assert!((cf_bc / cf_ism - 2.5).abs() < 1.0e-9);
    }

    #[test]
    fn synthetic_recovery_noiseless_within_2sigma() {
        let true_params = SedModelParams {
            log_mstar: 10.40,
            age_gyr: 3.50,
            tau_gyr: 1.50,
            log_z_zsun: -0.10,
            a_v: 0.75,
            f_agn: 0.0,
        };
        let bands = [
            "GALEX_FUV",
            "GALEX_NUV",
            "SDSS_u",
            "SDSS_g",
            "SDSS_r",
            "SDSS_i",
            "SDSS_z",
            "2MASS_J",
            "2MASS_H",
            "2MASS_Ks",
            "Spitzer_IRAC1",
            "Spitzer_IRAC2",
            "Spitzer_IRAC4",
        ];
        let phot = synthesize_mock_photometry(
            &bands,
            0.30,
            &true_params,
            DustLaw::Calzetti2000,
            true,
            25.0,
            false, // noiseless
            77,
        );

        let req = SedFitterRequest {
            preset_id: None,
            redshift: Some(0.30),
            dust_law: DustLaw::Calzetti2000,
            include_agn: false,
            apply_igm: true,
            photometry: phot,
            priors: SedPriorBounds::default(),
            n_walkers: 32,
            n_steps: 1800,
            burn_fraction: 0.50,
            seed: 1234,
        };

        let res = run_sed_mcmc(&req).expect("noiseless SED MCMC failed");
        assert!(res.reduced_chi2 < 0.25, "reduced_chi2={}", res.reduced_chi2);
        assert!(
            res.acceptance_fraction > 0.15 && res.acceptance_fraction < 0.85,
            "acceptance={}",
            res.acceptance_fraction
        );
        for post in &res.posteriors {
            assert!(
                post.r_hat.is_finite() && post.r_hat < 1.5,
                "noiseless r_hat for {} is non-converged: {}",
                post.name,
                post.r_hat
            );
        }

        let p_mass = find_post(&res, "log_mstar");
        let p_av = find_post(&res, "a_v");
        let p_age = find_post(&res, "age_gyr");
        for post in [p_mass, p_av, p_age] {
            assert!(
                post.r_hat.is_finite() && post.r_hat < 1.35,
                "noiseless primary r_hat for {} did not converge: {}",
                post.name,
                post.r_hat
            );
        }

        let z_mass = (p_mass.p50 - true_params.log_mstar).abs() / p_mass.std.max(0.05);
        let z_av = (p_av.p50 - true_params.a_v).abs() / p_av.std.max(0.05);
        let z_age = (p_age.p50 - true_params.age_gyr).abs() / p_age.std.max(0.25);

        assert!(
            z_mass < 2.0,
            "log_mstar recovery > 2sigma: true={}, p50={}, std={}",
            true_params.log_mstar,
            p_mass.p50,
            p_mass.std
        );
        assert!(
            z_av < 2.0,
            "a_v recovery > 2sigma: true={}, p50={}, std={}",
            true_params.a_v,
            p_av.p50,
            p_av.std
        );
        assert!(
            z_age < 2.0,
            "age_gyr recovery > 2sigma: true={}, p50={}, std={}",
            true_params.age_gyr,
            p_age.p50,
            p_age.std
        );
        assert!(res.csv_export.contains("log_mstar"));
        assert!(res.latex_export.contains("\\begin{deluxetable*}"));
    }

    #[test]
    fn synthetic_recovery_noisy_with_agn_within_2sigma() {
        let true_params = SedModelParams {
            log_mstar: 10.70,
            age_gyr: 2.20,
            tau_gyr: 1.00,
            log_z_zsun: 0.0,
            a_v: 1.35,
            f_agn: 0.30,
        };
        let bands = [
            "SDSS_u",
            "SDSS_g",
            "SDSS_r",
            "SDSS_i",
            "NIRCam_F090W",
            "NIRCam_F115W",
            "NIRCam_F150W",
            "NIRCam_F200W",
            "NIRCam_F277W",
            "NIRCam_F356W",
            "NIRCam_F444W",
            "MIRI_F770W",
            "MIRI_F1000W",
            "MIRI_F1500W",
            "MIRI_F2100W",
        ];
        let phot = synthesize_mock_photometry(
            &bands,
            1.20,
            &true_params,
            DustLaw::CharlotFall2000,
            true,
            18.0,
            true, // noisy
            909,
        );

        let req = SedFitterRequest {
            preset_id: None,
            redshift: Some(1.20),
            dust_law: DustLaw::CharlotFall2000,
            include_agn: true,
            apply_igm: true,
            photometry: phot,
            priors: SedPriorBounds::default(),
            n_walkers: 32,
            n_steps: 1800,
            burn_fraction: 0.50,
            seed: 5678,
        };

        let res = run_sed_mcmc(&req).expect("noisy AGN SED MCMC failed");
        assert!(res.reduced_chi2 < 3.0, "reduced_chi2={}", res.reduced_chi2);
        for post in &res.posteriors {
            assert!(
                post.r_hat.is_finite() && post.r_hat < 1.5,
                "noisy r_hat for {} is non-converged: {}",
                post.name,
                post.r_hat
            );
        }

        let p_mass = find_post(&res, "log_mstar");
        let p_av = find_post(&res, "a_v");
        let p_age = find_post(&res, "age_gyr");
        let p_agn = find_post(&res, "f_agn");
        for post in [p_mass, p_av, p_age, p_agn] {
            assert!(
                post.r_hat.is_finite() && post.r_hat < 1.35,
                "noisy primary r_hat for {} did not converge: {}",
                post.name,
                post.r_hat
            );
        }

        let z_mass = (p_mass.p50 - true_params.log_mstar).abs() / p_mass.std.max(0.05);
        let z_av = (p_av.p50 - true_params.a_v).abs() / p_av.std.max(0.05);
        let z_age = (p_age.p50 - true_params.age_gyr).abs() / p_age.std.max(0.25);
        let z_agn = (p_agn.p50 - true_params.f_agn).abs() / p_agn.std.max(0.05);

        assert!(
            z_mass < 2.0,
            "noisy log_mstar > 2sigma: true={}, p50={}, std={}",
            true_params.log_mstar,
            p_mass.p50,
            p_mass.std
        );
        assert!(
            z_av < 2.0,
            "noisy a_v > 2sigma: true={}, p50={}, std={}",
            true_params.a_v,
            p_av.p50,
            p_av.std
        );
        assert!(
            z_age < 2.0,
            "noisy age_gyr > 2sigma: true={}, p50={}, std={}",
            true_params.age_gyr,
            p_age.p50,
            p_age.std
        );
        assert!(
            z_agn < 2.0,
            "noisy f_agn > 2sigma: true={}, p50={}, std={}",
            true_params.f_agn,
            p_agn.p50,
            p_agn.std
        );
    }

    #[test]
    fn impossible_age_prior_returns_error() {
        // 1. Lower bound above cosmic age at z = 5.5 (~1.03 Gyr)
        let cosmic_age_hi_z = cosmic_age_gyr(5.5);
        assert!(cosmic_age_hi_z < 1.5);
        let mut priors = SedPriorBounds {
            age_gyr: [2.0, 5.0],
            ..Default::default()
        };
        let err = InternalBounds::from_priors(&priors, cosmic_age_hi_z, false)
            .err()
            .expect("age prior above cosmic age must return Err");
        assert!(err.contains("age_gyr"), "unexpected error: {err}");

        // 2. Upper bound below minimum physical age (0.01 Gyr) — would previously go negative
        priors.age_gyr = [0.002, 0.008];
        assert!(
            InternalBounds::from_priors(&priors, 10.0, false).is_err(),
            "age prior below MIN_AGE_GYR must return Err"
        );

        // 3. Inverted bounds
        priors.age_gyr = [4.0, 1.0];
        assert!(
            InternalBounds::from_priors(&priors, 10.0, false).is_err(),
            "inverted age prior must return Err"
        );
    }

    #[test]
    fn split_rhat_flags_frozen_diverging_chains() {
        // Two walkers frozen at distinct values: w_var == 0, b_var > 0
        let diverging = vec![vec![1.0; 24], vec![2.5; 24]];
        let r_div = compute_split_rhat(&diverging);
        assert!(r_div.is_finite(), "sentinel must be finite/JSON-safe");
        assert!(r_div > 10.0, "frozen diverging chains must not look converged: r_hat={r_div}");
        let json = serde_json::to_string(&r_div).expect("r_hat must serialize cleanly to JSON");
        assert_ne!(json, "null");

        // Identical constant chains: both w_var == 0 and b_var == 0 -> 1.0
        let identical = vec![vec![1.0; 24], vec![1.0; 24]];
        let r_same = compute_split_rhat(&identical);
        assert!((r_same - 1.0).abs() < 1.0e-12, "identical chains r_hat={r_same}");
    }

    #[test]
    fn preset_id_without_redshift_defaults_to_preset_redshift() {
        let req: SedFitterRequest = serde_json::from_value(serde_json::json!({
            "preset_id": "jwst_highz_lbg",
            "n_walkers": 16,
            "n_steps": 120,
            "seed": 7
        }))
        .expect("deserialize request without redshift");
        assert!(req.redshift.is_none());
        let res = run_sed_mcmc(&req).expect("run_sed_mcmc with preset default redshift");
        assert!(
            (res.redshift - 5.50).abs() < 1.0e-9,
            "expected preset redshift 5.50, got {}",
            res.redshift
        );
    }

    #[test]
    fn resolve_photometry_enforces_max_band_limit() {
        let mk_band = |i: usize| PhotometryBandInput {
            band: format!("CUSTOM_{i}"),
            lambda_eff_um: Some(0.3 + 0.05 * (i as f64)),
            width_um: Some(0.05),
            flux_ujy: 10.0,
            flux_err_ujy: 1.0,
        };
        let ok_bands: Vec<_> = (0..MAX_PHOTOMETRY_BANDS).map(mk_band).collect();
        assert_eq!(resolve_photometry(&ok_bands).unwrap().len(), MAX_PHOTOMETRY_BANDS);

        let too_many: Vec<_> = (0..=MAX_PHOTOMETRY_BANDS).map(mk_band).collect();
        let err = resolve_photometry(&too_many)
            .err()
            .expect("exceeding MAX_PHOTOMETRY_BANDS must return Err");
        assert!(err.contains("128"), "unexpected error: {err}");
    }

    #[test]
    fn internal_bounds_validates_all_priors_and_rejects_nonfinite_or_invalid_ranges() {
        // 1. Negative / disjoint ranges must be rejected instead of silently widened
        let neg_av = SedPriorBounds {
            a_v: [-5.0, -1.0],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&neg_av, 10.0, false).is_err());

        let neg_fagn = SedPriorBounds {
            f_agn: [-0.5, -0.1],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&neg_fagn, 10.0, true).is_err());

        let tiny_tau = SedPriorBounds {
            tau_gyr: [-1.0, 0.005],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&tiny_tau, 10.0, false).is_err());

        // 2. Non-finite bounds on any field must fail before clamping
        let nan_mstar = SedPriorBounds {
            log_mstar: [f64::NAN, 12.0],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&nan_mstar, 10.0, false).is_err());

        let inf_tau = SedPriorBounds {
            tau_gyr: [0.1, f64::INFINITY],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&inf_tau, 10.0, false).is_err());

        let nan_logz = SedPriorBounds {
            log_z_zsun: [-1.0, f64::NAN],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&nan_logz, 10.0, false).is_err());

        // 3. Inverted bounds (lo >= hi) must be rejected before clamping
        let inv_mstar = SedPriorBounds {
            log_mstar: [12.0, 8.0],
            ..Default::default()
        };
        assert!(InternalBounds::from_priors(&inv_mstar, 10.0, false).is_err());

        // 4. Wide finite bounds intersecting physical domain are safely capped
        let wide = SedPriorBounds {
            log_mstar: [1.0, 20.0],
            age_gyr: [0.001, 20.0],
            tau_gyr: [0.001, 100.0],
            log_z_zsun: [-10.0, 5.0],
            a_v: [-1.0, 50.0],
            f_agn: [-0.2, 2.0],
        };
        let b = InternalBounds::from_priors(&wide, 10.0, true).expect("valid intersection");
        assert!((b.lo[0] - 3.0).abs() < 1e-12 && (b.hi[0] - 15.0).abs() < 1e-12);
        assert!((b.lo[1] - 0.01).abs() < 1e-12 && (b.hi[1] - 10.0).abs() < 1e-12);
        assert!((b.lo[2] - 0.01_f64.log10()).abs() < 1e-12 && (b.hi[2] - 50.0_f64.log10()).abs() < 1e-12);
        assert!((b.lo[3] - (-3.0)).abs() < 1e-12 && (b.hi[3] - 1.0).abs() < 1e-12);
        assert!((b.lo[4] - 0.0).abs() < 1e-12 && (b.hi[4] - 20.0).abs() < 1e-12);
        assert!((b.lo[5] - 0.0).abs() < 1e-12 && (b.hi[5] - 0.90).abs() < 1e-12);

        // 5. Non-finite likelihoods return (-inf, +inf) and are rejected
        let bands = resolve_photometry(&[
            PhotometryBandInput {
                band: "B1".to_string(),
                lambda_eff_um: Some(0.5),
                width_um: Some(0.1),
                flux_ujy: 1.0e300,
                flux_err_ujy: 1.0e-10,
            },
            PhotometryBandInput {
                band: "B2".to_string(),
                lambda_eff_um: Some(1.0),
                width_um: Some(0.2),
                flux_ujy: 1.0e300,
                flux_err_ujy: 1.0e-10,
            },
            PhotometryBandInput {
                band: "B3".to_string(),
                lambda_eff_um: Some(2.0),
                width_um: Some(0.3),
                flux_ujy: 1.0e300,
                flux_err_ujy: 1.0e-10,
            },
        ])
        .unwrap();
        let (ll, chi2) = log_likelihood_theta(
            &[10.0, 2.0, 0.0, 0.0, 0.5, 0.0],
            &bands,
            0.5,
            DustLaw::Calzetti2000,
            false,
            true,
            1.0e28,
        );
        assert_eq!(ll, f64::NEG_INFINITY);
        assert_eq!(chi2, f64::INFINITY);
    }

    #[test]
    fn test_precomputed_sed_likelihood_and_parallel_mcmc_parity() {
        let presets = builtin_sed_presets();
        let preset = &presets[0];
        let bands = resolve_photometry(&preset.photometry).expect("valid preset photometry");
        let dl_cm = luminosity_distance_mpc(preset.redshift) * MPC_TO_CM;

        let test_thetas: [[f64; 6]; 3] = [
            [10.35, 4.2, 0.1, -0.1, 0.45, 0.0],
            [9.80, 1.1, -0.3, -0.5, 1.20, 0.18],
            [11.05, 6.5, 0.4, 0.2, 0.15, 0.42],
        ];
        for dust_law in [DustLaw::Calzetti2000, DustLaw::Smc, DustLaw::CharlotFall2000] {
            for apply_igm in [false, true] {
                let precomp = precompute_bands(&bands, preset.redshift, dust_law, apply_igm, dl_cm);
                for include_agn in [false, true] {
                    for th in &test_thetas {
                        let (ll_ref, c2_ref) = log_likelihood_theta(
                            th,
                            &bands,
                            preset.redshift,
                            dust_law,
                            include_agn,
                            apply_igm,
                            dl_cm,
                        );
                        let (ll_fast, c2_fast) =
                            log_likelihood_theta_precomputed(th, &precomp, include_agn);
                        let rel_ll = (ll_fast - ll_ref).abs() / ll_ref.abs().max(1.0);
                        let rel_c2 = (c2_fast - c2_ref).abs() / c2_ref.abs().max(1.0);
                        assert!(
                            rel_ll <= 1e-12 && rel_c2 <= 1e-12,
                            "precomputed SED likelihood parity failed ({dust_law:?}, igm={apply_igm}, agn={include_agn}): ll={ll_fast} vs {ll_ref}"
                        );
                    }
                }
            }
        }

        // Parallel MCMC determinism check with identical seed
        let req = SedFitterRequest {
            preset_id: Some(preset.id.clone()),
            n_walkers: 16,
            n_steps: 120,
            seed: 4242,
            ..Default::default()
        };
        let res_a = run_sed_mcmc(&req).expect("MCMC run A");
        let res_b = run_sed_mcmc(&req).expect("MCMC run B");
        assert_eq!(res_a.acceptance_fraction, res_b.acceptance_fraction);
        assert_eq!(res_a.reduced_chi2, res_b.reduced_chi2);
        for (pa, pb) in res_a.posteriors.iter().zip(res_b.posteriors.iter()) {
            assert_eq!(pa.p50, pb.p50);
            assert_eq!(pa.map_value, pb.map_value);
        }
    }

    #[test]
    fn test_sed_mcmc_walker_rngs_are_independent_and_deterministic() {
        for &seed in &[0u64, 42, 4242, u64::MAX] {
            let mut rngs_a = derive_walker_rngs(seed, 64);
            let rngs_b = derive_walker_rngs(seed, 64);

            // Determinism: identical seeds yield identical initial states
            for (ra, rb) in rngs_a.iter().zip(rngs_b.iter()) {
                assert_eq!(ra.state, rb.state);
            }

            // Independence: collect 32 draws per walker and ensure no shifted/overlapping streams
            let mut seen = std::collections::HashSet::with_capacity(64 * 32);
            for (w, rng) in rngs_a.iter_mut().enumerate() {
                for step in 0..32 {
                    let val = rng.next_u64();
                    assert!(
                        seen.insert(val),
                        "PRNG stream collision detected at seed={seed}, walker={w}, step={step}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_precomputed_band_node_and_ssp_props_parity() {
        let params = SedModelParams {
            log_mstar: 10.4,
            age_gyr: 2.8,
            tau_gyr: 0.9,
            log_z_zsun: -0.25,
            a_v: 0.75,
            f_agn: 0.18,
        };
        let quad = build_sfh_quadrature(
            params.log_mstar,
            params.age_gyr,
            params.tau_gyr,
            params.log_z_zsun,
        );
        let ctx = SedEvalContext::new(&params, &quad);
        let z: f64 = 1.15;
        let zp1 = 1.0 + z;
        let dl_cm = luminosity_distance_mpc(z) * MPC_TO_CM;
        let inv_area = 1.0 / (4.0 * PI * dl_cm * dl_cm * UJY_TO_CGS);
        let t_dust_k = (26.0 + 4.0 * z.min(5.0)).clamp(24.0, 50.0);

        for dust_law in [DustLaw::Calzetti2000, DustLaw::CharlotFall2000, DustLaw::Smc] {
            for &lam_obs in &[0.18, 0.45, 0.85, 1.6, 3.6, 8.0, 24.0] {
                let node = PrecomputedBandNode::new(
                    lam_obs, 1.0, z, zp1, t_dust_k, dust_law, true, inv_area,
                );
                let (fs, fd, fa) = eval_node_components(&node, &ctx, &quad);
                let (rs, rd, ra, r_igm) = evaluate_sed_flux_components_with_quad(
                    lam_obs, z, &params, dust_law, true, dl_cm, &quad,
                );
                let fast_tot = fs + fd + fa;
                let ref_tot = rs + rd + ra;
                let rel = (fast_tot - ref_tot).abs() / ref_tot.abs().max(1e-30);
                assert!(
                    rel < 1e-11 && (node.igm_t - r_igm).abs() < 1e-14,
                    "PrecomputedBandNode parity mismatch ({dust_law:?}, lam={lam_obs}): fast={fast_tot}, ref={ref_tot}, rel={rel}"
                );
            }
        }
    }

    #[test]
    fn dust_reemission_and_agn_torus_integrate_to_unity_in_frequency() {
        let c_um_s = 2.997_924_58e14_f64;
        let integrate_nu = |f: &dyn Fn(f64) -> f64, lam_min: f64, lam_max: f64, n: usize| -> f64 {
            let l0 = lam_min.ln();
            let l1 = lam_max.ln();
            let dl = (l1 - l0) / (n as f64);
            let mut sum = 0.0;
            for i in 0..=n {
                let lam = (l0 + (i as f64) * dl).exp();
                let w = if i == 0 || i == n { 0.5 } else { 1.0 };
                // dnu = (c / lam^2) dlam = (c / lam) d(ln lam)
                sum += w * f(lam) * (c_um_s / lam) * dl;
            }
            sum
        };

        for &t_dust in &[25.0_f64, 45.0_f64] {
            let int_dust = integrate_nu(&|lam| dust_reemission_nu(lam, t_dust), 2.5, 5_000.0, 40_000);
            assert!(
                (int_dust - 1.0).abs() < 1.0e-3,
                "dust_reemission_nu(T={t_dust}K) frequency integral={int_dust:.6}, expected 1.0"
            );
        }
        let int_agn = integrate_nu(&agn_torus_nu, 0.2, 2_000.0, 40_000);
        assert!(
            (int_agn - 1.0).abs() < 1.0e-3,
            "agn_torus_nu frequency integral={int_agn:.6}, expected 1.0"
        );
    }

    #[test]
    fn test_sed_fitter_perf_golden_parity() {
        // 1. cosmic_age_gyr parity vs powf(-1.5)
        for &z in &[0.0_f64, 0.5, 2.0, 6.0, 11.0] {
            let h0_gyr_inv = H0_KMS_MPC / 977.792_221_673;
            let zp1 = 1.0 + z;
            let x_ref = (OMEGA_L / OMEGA_M).sqrt() * zp1.powf(-1.5);
            let age_ref = (2.0 / (3.0 * h0_gyr_inv * OMEGA_L.sqrt())) * x_ref.asinh();
            let age_opt = cosmic_age_gyr(z);
            assert!((age_opt - age_ref).abs() / age_ref <= 1.0e-12);
        }

        // 2. Madau 1995 IGM transmission parity vs naive powf
        for &(lam_obs_um, z) in &[(0.28_f64, 3.0_f64), (0.55, 5.5), (0.85, 7.5)] {
            let lam_obs_a = lam_obs_um * 1.0e4;
            let zp1 = 1.0 + z;
            let mut tau_ref = 0.0;
            for &(lam_j, a_j) in &[
                (1215.67, 0.0036),
                (1025.72, 0.0017),
                (972.54, 0.0012),
                (949.74, 0.00093),
            ] {
                if lam_obs_a < lam_j * zp1 && lam_obs_a > lam_j {
                    tau_ref += a_j * (lam_obs_a / lam_j).powf(3.46);
                }
            }
            if lam_obs_a < 911.75 * zp1 {
                let x_c = (lam_obs_a / 911.75).max(1.0);
                let x_em = zp1;
                let tau_cont = 0.25 * x_c.powi(3) * (x_em.powf(0.46) - x_c.powf(0.46))
                    + 9.4 * x_c.powf(1.5) * (x_em.powf(0.18) - x_c.powf(0.18))
                    - 0.7 * x_c.powi(3) * (x_c.powf(-1.32) - x_em.powf(-1.32))
                    - 0.023 * (x_em.powf(1.68) - x_c.powf(1.68));
                tau_ref += tau_cont.max(0.0);
            }
            let t_ref = (-tau_ref.clamp(0.0, 50.0)).exp();
            let t_opt = madau1995_igm_transmission(lam_obs_um, z);
            assert!(
                (t_opt - t_ref).abs() <= 1.0e-12,
                "madau1995 parity at lam={lam_obs_um}, z={z}: opt={t_opt} ref={t_ref}"
            );
        }

        // 3. Linear stellar mass scaling invariant exploited in find_map_seed
        let q10 = build_sfh_quadrature(10.0, 1.8, 0.7, -0.2);
        let q11 = build_sfh_quadrature(11.35, 1.8, 0.7, -0.2);
        let scale = 10.0_f64.powf(1.35);
        assert!(
            (q11.total_bol_lum_cgs - q10.total_bol_lum_cgs * scale).abs()
                / q11.total_bol_lum_cgs
                <= 1.0e-12
        );
    }

    #[test]
    fn test_wave108c_sed_fitter_perf_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1e-30) };

        // 1. Pre-folded Planck coefficient + hoisted nu_rest^3 parity vs direct evaluation
        let params = SedModelParams {
            log_mstar: 10.4,
            age_gyr: 2.1,
            tau_gyr: 0.8,
            log_z_zsun: -0.15,
            a_v: 0.65,
            f_agn: 0.18,
        };
        let z = 1.8;
        let dl_cm = luminosity_distance_mpc(z) * 3.085_677_581_491_367e24;
        let quad = build_sfh_quadrature(
            params.log_mstar,
            params.age_gyr,
            params.tau_gyr,
            params.log_z_zsun,
        );
        let ctx = SedEvalContext::new(&params, &quad);
        let zp1 = 1.0 + z;
        let t_dust_k = (26.0 + 4.0 * z.min(5.0)).clamp(24.0, 50.0);
        let inv_area = 1.0 / (4.0 * PI * dl_cm * dl_cm * UJY_TO_CGS);

        for &lam_obs in &[0.35_f64, 0.9, 1.5, 4.4, 15.0] {
            let (fs_dir, fd_dir, fa_dir, _) = evaluate_sed_flux_components_ujy(
                lam_obs,
                z,
                &params,
                DustLaw::Calzetti2000,
                true,
                dl_cm,
            );
            let node = PrecomputedBandNode::new(
                lam_obs,
                0.5,
                z,
                zp1,
                t_dust_k,
                DustLaw::Calzetti2000,
                true,
                inv_area,
            );
            let (fs_node, fd_node, fa_node) = eval_node_components(&node, &ctx, &quad);
            assert!(rel(fs_node, fs_dir) <= 1e-12, "stellar drift at lam={lam_obs}");
            assert!(rel(fd_node, fd_dir) <= 1e-12, "dust drift at lam={lam_obs}");
            assert!(rel(fa_node, fa_dir) <= 1e-12, "agn drift at lam={lam_obs}");

            // Verify weighted_geom single-multiply total flux matches component sum
            let (ls, ld, la) = eval_node_lnu(&node, &ctx, &quad);
            let w_tot = (ls + ld + la) * node.weighted_geom;
            let w_ref = 0.5 * (fs_node + fd_node + fa_node);
            assert!(rel(w_tot, w_ref) <= 1e-12, "weighted_geom drift at lam={lam_obs}");
        }
    }
}
