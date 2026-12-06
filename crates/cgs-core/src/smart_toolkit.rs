//! Dual-Engine SMART Bayesian MCMC Radiative-Transfer SED Fitter
//! (Varnava & Efstathiou 2024, MNRAS, 531, 2304; Efstathiou et al. 2022, MNRAS, 512, 5183;
//! `ch-var/SMART`).
//!
//! Provides a self-contained, physically authentic native Rust radiative-transfer SED
//! synthesis and Bayesian MCMC posterior inference engine for JWST-era galaxies across
//! `z = 0..15`, paired with canonical `run_smart.py` export, BibTeX citations, and a
//! safe, cached, bounded-timeout local Python `SMART` bridge probe via `subprocess_probe`:
//!
//! - **Radiative-Transfer Template Library Synthesis**:
//!   Three physical components on a log-spaced rest-frame grid (`0.09..2500 um`) shifted
//!   to observed frame `lambda_obs = lambda_rest * (1 + z)` with flat LambdaCDM luminosity
//!   distance `d_L(z)` and Madau (1995) IGM Lyman-forest attenuation:
//!   1. **Starburst (SB) RT**: Young dusty molecular-cloud continuum, Calzetti/Charlot-Fall
//!      attenuation, mid-IR PAH bands (`3.3, 6.2, 7.7, 8.6, 11.3, 12.7 um`), 9.7 um silicate
//!      absorption, and warm modified-blackbody FIR dust (`T_sb ~ 42 K`, `beta = 1.8`).
//!   2. **AGN Torus RT**: Inclination-dependent dusty torus (`0 deg` Type 1 face-on accretion
//!      disk + silicate emission to `90 deg` Type 2 edge-on UV/optical obscuration + 9.7 um
//!      silicate trough + hot/warm torus continuum peaking at `6..25 um`).
//!   3. **Cirrus / Host RT**: Evolved stellar population (`1.6 um` H-minus bump + 4000 A break
//!      scaled by `M_star`) + diffuse cold ISM cirrus dust (`T_cir ~ 23 K`, `beta = 2.0`).
//! - **Broadband Photometry Bank**:
//!   HST (F435W..F160W), JWST NIRCam (F090W..F444W), JWST MIRI (F560W..F2550W), and
//!   ALMA (Band 7, Band 6, Band 4) filter synthesis and observed-flux fitting.
//! - **Seeded Ensemble MCMC Posterior Inference**:
//!   Deterministic Goodman-Weare affine-invariant stretch-move ensemble sampler over
//!   `(log10_m_star, log10_sfr, f_agn, tau_v, inclination_deg)` returning MAP best fit,
//!   reduced `chi^2`, AIC/BIC, 16th/50th/84th credible intervals, 1D marginal histograms,
//!   and thinned 2D posterior corner-plot samples.

use crate::subprocess_probe::{
    run_bounded_command_timeout, DEFAULT_PROBE_MAX_STDERR_BYTES, DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_PRESET_ID_LEN: usize = 64;
const MIN_WALKERS: usize = 8;
const MAX_WALKERS: usize = 32;
const MIN_STEPS: usize = 100;
const MAX_STEPS: usize = 1_200;
const MAX_PHOTOMETRY_BANDS: usize = 32;
const N_SED_GRID: usize = 160;
const MAX_CORNER_SAMPLES: usize = 240;

/// Speed of light in um * Hz (`2.99792458e14 um/s`).
const C_UM_S: f64 = 2.997_924_58e14;
/// Solar bolometric luminosity in erg/s.
const L_SUN_ERG_S: f64 = 3.828e33;
/// Megaparsec in cm.
const MPC_CM: f64 = 3.085_677_581_491_367e24;
/// Flat LambdaCDM Planck 2018 parameters.
const H0_KMS_MPC: f64 = 67.4;
const OMEGA_M: f64 = 0.315;
const OMEGA_L: f64 = 0.685;
const C_KMS: f64 = 299_792.458;

static BRIDGE_CACHE: OnceLock<
    Mutex<std::collections::HashMap<String, (Instant, SmartBridgeStatus)>>,
> = OnceLock::new();

/// Built-in photometric filter definition.
#[derive(Debug, Clone, Copy)]
pub struct FilterSpec {
    pub id: &'static str,
    pub instrument: &'static str,
    pub lambda_eff_um: f64,
    pub fwhm_um: f64,
}

pub const SMART_FILTERS: &[FilterSpec] = &[
    // HST ACS / WFC3
    FilterSpec { id: "HST_F435W", instrument: "HST/ACS", lambda_eff_um: 0.433, fwhm_um: 0.085 },
    FilterSpec { id: "HST_F606W", instrument: "HST/ACS", lambda_eff_um: 0.592, fwhm_um: 0.158 },
    FilterSpec { id: "HST_F814W", instrument: "HST/ACS", lambda_eff_um: 0.805, fwhm_um: 0.154 },
    FilterSpec { id: "HST_F125W", instrument: "HST/WFC3", lambda_eff_um: 1.249, fwhm_um: 0.285 },
    FilterSpec { id: "HST_F160W", instrument: "HST/WFC3", lambda_eff_um: 1.537, fwhm_um: 0.268 },
    // JWST NIRCam
    FilterSpec { id: "F090W", instrument: "JWST/NIRCam", lambda_eff_um: 0.902, fwhm_um: 0.194 },
    FilterSpec { id: "F115W", instrument: "JWST/NIRCam", lambda_eff_um: 1.154, fwhm_um: 0.225 },
    #[allow(clippy::approx_constant)]
    FilterSpec { id: "F150W", instrument: "JWST/NIRCam", lambda_eff_um: 1.501, fwhm_um: 0.318 },
    FilterSpec { id: "F200W", instrument: "JWST/NIRCam", lambda_eff_um: 1.989, fwhm_um: 0.461 },
    FilterSpec { id: "F277W", instrument: "JWST/NIRCam", lambda_eff_um: 2.762, fwhm_um: 0.672 },
    FilterSpec { id: "F356W", instrument: "JWST/NIRCam", lambda_eff_um: 3.568, fwhm_um: 0.787 },
    FilterSpec { id: "F444W", instrument: "JWST/NIRCam", lambda_eff_um: 4.421, fwhm_um: 1.024 },
    // JWST MIRI
    FilterSpec { id: "F560W", instrument: "JWST/MIRI", lambda_eff_um: 5.635, fwhm_um: 1.20 },
    FilterSpec { id: "F770W", instrument: "JWST/MIRI", lambda_eff_um: 7.639, fwhm_um: 1.95 },
    FilterSpec { id: "F1000W", instrument: "JWST/MIRI", lambda_eff_um: 9.953, fwhm_um: 1.80 },
    FilterSpec { id: "F1280W", instrument: "JWST/MIRI", lambda_eff_um: 12.810, fwhm_um: 2.47 },
    FilterSpec { id: "F1500W", instrument: "JWST/MIRI", lambda_eff_um: 15.064, fwhm_um: 2.92 },
    FilterSpec { id: "F1800W", instrument: "JWST/MIRI", lambda_eff_um: 17.984, fwhm_um: 2.95 },
    FilterSpec { id: "F2100W", instrument: "JWST/MIRI", lambda_eff_um: 20.795, fwhm_um: 4.58 },
    FilterSpec { id: "F2550W", instrument: "JWST/MIRI", lambda_eff_um: 25.365, fwhm_um: 3.67 },
    // ALMA
    FilterSpec { id: "ALMA_B7", instrument: "ALMA/Band7", lambda_eff_um: 870.0, fwhm_um: 85.0 },
    FilterSpec { id: "ALMA_B6", instrument: "ALMA/Band6", lambda_eff_um: 1250.0, fwhm_um: 120.0 },
    FilterSpec { id: "ALMA_B4", instrument: "ALMA/Band4", lambda_eff_um: 2000.0, fwhm_um: 180.0 },
];

pub fn lookup_filter(band: &str) -> Option<&'static FilterSpec> {
    let key = band.trim().to_ascii_uppercase();
    SMART_FILTERS
        .iter()
        .find(|f| f.id.eq_ignore_ascii_case(&key))
}

/// Optional user-supplied broadband photometry observation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartPhotometryInput {
    pub band: String,
    pub flux_ujy: f64,
    pub err_ujy: f64,
    #[serde(default)]
    pub wavelength_um: Option<f64>,
    #[serde(default)]
    pub instrument: Option<String>,
}

/// Physical model parameter vector.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
#[serde(default)]
pub struct SmartModelParams {
    /// Stellar mass `log10(M_star / M_sun)` in `[7.0, 12.5]`.
    pub log10_m_star: f64,
    /// Star formation rate `log10(SFR / (M_sun / yr))` in `[-1.5, 4.0]`.
    pub log10_sfr: f64,
    /// Bolometric AGN torus fraction `f_AGN` in `[0.0, 0.98]`.
    pub f_agn: f64,
    /// V-band dust optical depth `tau_V` in `[0.05, 25.0]`.
    pub tau_v: f64,
    /// Torus / disk viewing inclination in degrees `[0.0, 90.0]`.
    pub inclination_deg: f64,
}

impl Default for SmartModelParams {
    fn default() -> Self {
        Self {
            log10_m_star: 10.35,
            log10_sfr: 1.85,
            f_agn: 0.28,
            tau_v: 3.4,
            inclination_deg: 58.0,
        }
    }
}

/// Request payload for `POST /api/toolkits/smart/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SmartToolkitRequest {
    pub preset_id: String,
    /// Galaxy redshift `z` in `[0.0, 15.0]`.
    pub redshift: f64,
    /// Initial guess / synthetic-truth parameters when `photometry` is empty.
    pub initial_params: SmartModelParams,
    /// Optional user-supplied observed broadband photometry. If empty, mock JWST+HST+ALMA
    /// photometry is synthesized from `initial_params` at `snr_synth` with deterministic `seed`.
    pub photometry: Vec<SmartPhotometryInput>,
    /// Synthetic photometry SNR per band when `photometry` is empty (`[3.0, 100.0]`).
    pub snr_synth: f64,
    /// Number of affine-invariant ensemble MCMC walkers (`[8, 32]`, even).
    pub n_walkers: usize,
    /// Number of MCMC steps per walker (`[100, 1200]`).
    pub n_steps: usize,
    /// Burn-in fraction in `[0.1, 0.6]`.
    pub burn_in_frac: f64,
    /// Deterministic PRNG seed.
    pub seed: u64,
}

impl Default for SmartToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "ceers_obscured_agn".to_string(),
            redshift: 2.4,
            initial_params: SmartModelParams::default(),
            photometry: Vec::new(),
            snr_synth: 14.0,
            n_walkers: 16,
            n_steps: 320,
            burn_in_frac: 0.35,
            seed: 42,
        }
    }
}

/// Curated JWST-era astrophysical preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: SmartToolkitRequest,
}

/// Dual-Engine local bridge readiness status (`GET /api/toolkits/smart/status`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartBridgeStatus {
    pub toolkit_id: String,
    pub native_available: bool,
    pub native_engine: String,
    pub python_bridge_available: bool,
    pub smart_installed: bool,
    pub emcee_installed: bool,
    pub astropy_installed: bool,
    pub smart_version: Option<String>,
    pub install_command: String,
    pub probe_note: String,
}

/// Single wavelength point of the radiative-transfer SED decomposition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartSedPoint {
    pub wavelength_obs_um: f64,
    pub wavelength_rest_um: f64,
    pub total_ujy: f64,
    pub starburst_ujy: f64,
    pub agn_torus_ujy: f64,
    pub cirrus_host_ujy: f64,
}

/// Observed vs model broadband photometry row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartPhotometryPoint {
    pub band: String,
    pub instrument: String,
    pub wavelength_um: f64,
    pub obs_flux_ujy: f64,
    pub obs_err_ujy: f64,
    pub model_flux_ujy: f64,
    pub starburst_flux_ujy: f64,
    pub agn_flux_ujy: f64,
    pub cirrus_flux_ujy: f64,
    pub residual_sigma: f64,
    pub synthetic: bool,
}

/// 1D posterior marginal summary and histogram for one parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartParamPosterior {
    pub name: String,
    pub label: String,
    pub unit: String,
    pub best_fit: f64,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub mean: f64,
    pub std: f64,
    pub prior_min: f64,
    pub prior_max: f64,
    pub hist_centers: Vec<f64>,
    pub hist_density: Vec<f64>,
}

/// Thinned 5D posterior sample for corner-plot visualization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartPosteriorSample {
    pub log10_m_star: f64,
    pub log10_sfr: f64,
    pub f_agn: f64,
    pub tau_v: f64,
    pub inclination_deg: f64,
    pub log_prob: f64,
}

/// Goodness-of-fit and derived physical diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartFitDiagnostics {
    pub chi2: f64,
    pub dof: usize,
    pub reduced_chi2: f64,
    pub aic: f64,
    pub bic: f64,
    pub acceptance_rate: f64,
    pub n_walkers: usize,
    pub n_steps: usize,
    pub n_burn_in: usize,
    pub n_posterior_draws: usize,
    pub luminosity_distance_mpc: f64,
    pub log10_l_ir_lsun: f64,
    pub log10_l_agn_lsun: f64,
    pub log10_l_sb_lsun: f64,
    pub log10_ssfr_yr_inv: f64,
    pub silicate_9p7_strength: f64,
}

/// Full result payload returned by `POST /api/toolkits/smart/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SmartToolkitResult {
    pub toolkit_id: String,
    pub engine: String,
    pub preset_id: String,
    pub redshift: f64,
    pub synthetic_photometry_used: bool,
    pub best_fit: SmartModelParams,
    pub diagnostics: SmartFitDiagnostics,
    pub posteriors: Vec<SmartParamPosterior>,
    pub corner_samples: Vec<SmartPosteriorSample>,
    pub photometry: Vec<SmartPhotometryPoint>,
    pub sed_curve: Vec<SmartSedPoint>,
    pub presets: Vec<SmartPreset>,
    pub run_smart_py: String,
    pub bibtex: String,
}

/// Return the 5 curated JWST-era SMART presets.
pub fn smart_presets() -> Vec<SmartPreset> {
    vec![
        SmartPreset {
            id: "ceers_obscured_agn".to_string(),
            name: "CEERS z=2.4 Obscured AGN + Starburst".to_string(),
            summary: "Dust-obscured Type-2 AGN torus + starburst host with MIRI 9.7 um silicate trough".to_string(),
            request: SmartToolkitRequest {
                preset_id: "ceers_obscured_agn".to_string(),
                redshift: 2.4,
                initial_params: SmartModelParams {
                    log10_m_star: 10.65,
                    log10_sfr: 2.05,
                    f_agn: 0.42,
                    tau_v: 5.2,
                    inclination_deg: 72.0,
                },
                photometry: Vec::new(),
                snr_synth: 14.0,
                n_walkers: 16,
                n_steps: 320,
                burn_in_frac: 0.35,
                seed: 240,
            },
        },
        SmartPreset {
            id: "jwst_highz_starburst".to_string(),
            name: "REBELS z=6.8 Dusty Starburst".to_string(),
            summary: "High-z JWST NIRCam/MIRI + ALMA Band 6/7 dusty starburst with strong FIR emission".to_string(),
            request: SmartToolkitRequest {
                preset_id: "jwst_highz_starburst".to_string(),
                redshift: 6.8,
                initial_params: SmartModelParams {
                    log10_m_star: 9.85,
                    log10_sfr: 1.95,
                    f_agn: 0.08,
                    tau_v: 2.6,
                    inclination_deg: 42.0,
                },
                photometry: Vec::new(),
                snr_synth: 12.0,
                n_walkers: 16,
                n_steps: 320,
                burn_in_frac: 0.35,
                seed: 680,
            },
        },
        SmartPreset {
            id: "little_red_dot_z5".to_string(),
            name: "JWST z=5.2 Little Red Dot AGN".to_string(),
            summary: "Compact V-shaped UV+red-optical JWST AGN torus with moderately obscured broad-line host".to_string(),
            request: SmartToolkitRequest {
                preset_id: "little_red_dot_z5".to_string(),
                redshift: 5.2,
                initial_params: SmartModelParams {
                    log10_m_star: 9.60,
                    log10_sfr: 1.20,
                    f_agn: 0.68,
                    tau_v: 4.1,
                    inclination_deg: 48.0,
                },
                photometry: Vec::new(),
                snr_synth: 12.0,
                n_walkers: 16,
                n_steps: 320,
                burn_in_frac: 0.35,
                seed: 520,
            },
        },
        SmartPreset {
            id: "local_ulirg_arp220".to_string(),
            name: "Arp 220 z=0.018 Local ULIRG".to_string(),
            summary: "Extreme optical-depth starburst ULIRG with deep silicate absorption and cold cirrus".to_string(),
            request: SmartToolkitRequest {
                preset_id: "local_ulirg_arp220".to_string(),
                redshift: 0.018,
                initial_params: SmartModelParams {
                    log10_m_star: 10.90,
                    log10_sfr: 2.35,
                    f_agn: 0.14,
                    tau_v: 11.5,
                    inclination_deg: 64.0,
                },
                photometry: Vec::new(),
                snr_synth: 18.0,
                n_walkers: 16,
                n_steps: 320,
                burn_in_frac: 0.35,
                seed: 220,
            },
        },
        SmartPreset {
            id: "z11_primordial_break".to_string(),
            name: "JADES z=11.4 Lyman-Break Galaxy".to_string(),
            summary: "Ultra-high-redshift blue JWST galaxy with strong Madau IGM break and low dust opacity".to_string(),
            request: SmartToolkitRequest {
                preset_id: "z11_primordial_break".to_string(),
                redshift: 11.4,
                initial_params: SmartModelParams {
                    log10_m_star: 8.85,
                    log10_sfr: 1.15,
                    f_agn: 0.05,
                    tau_v: 0.35,
                    inclination_deg: 30.0,
                },
                photometry: Vec::new(),
                snr_synth: 10.0,
                n_walkers: 16,
                n_steps: 320,
                burn_in_frac: 0.35,
                seed: 1140,
            },
        },
    ]
}

// ---------------------------------------------------------------------------
// Deterministic PRNG (xorshift64* + Box-Muller Gaussian)
// ---------------------------------------------------------------------------

struct Rng64 {
    state: u64,
}

impl Rng64 {
    fn new(seed: u64) -> Self {
        let s = if seed == 0 {
            0x9e37_79b9_7f4a_7c15
        } else {
            seed ^ 0x517c_c1b7_2722_0a95
        };
        Self { state: s }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        // Uniform in (0, 1)
        let u = (self.next_u64() >> 11) as f64 / ((1u64 << 53) as f64);
        u.clamp(1.0e-12, 1.0 - 1.0e-12)
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ---------------------------------------------------------------------------
// Cosmology & Radiative-Transfer SED Physics
// ---------------------------------------------------------------------------

/// Flat LambdaCDM luminosity distance in Mpc (with low-z floor for z = 0).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() {
        return 0.0;
    }
    let z_eff = z.max(0.002);
    // 16-point composite Simpson quadrature over [0, z_eff]
    let n = 64usize;
    let h = z_eff / (n as f64);
    let mut sum = 0.0;
    for i in 0..=n {
        let zi = (i as f64) * h;
        let ez = (OMEGA_M * (1.0 + zi).powi(3) + OMEGA_L).sqrt();
        let w = if i == 0 || i == n {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        sum += w / ez;
    }
    let dc_mpc = (C_KMS / H0_KMS_MPC) * (h / 3.0) * sum;
    dc_mpc * (1.0 + z_eff)
}

/// Calzetti+2000-like normalized dust attenuation curve k(lambda_um) / k(0.55 um).
#[inline]
fn dust_k_lambda(lambda_rest_um: f64) -> f64 {
    let l = lambda_rest_um.clamp(0.08, 30.0);
    if l < 0.63 {
        let x = 1.0 / l;
        (0.656 + 0.372 * x + 0.042 * x * x).max(0.05) / 1.46
    } else if l < 5.0 {
        (0.55 / l).powf(1.35)
    } else {
        // 9.7 um & 18 um amorphous silicate absorption features
        let base = (0.55 / l).powf(1.65);
        let sil_97 = 0.62 * (-0.5 * ((l - 9.7) / 1.35).powi(2)).exp();
        let sil_18 = 0.22 * (-0.5 * ((l - 18.0) / 3.2).powi(2)).exp();
        base + sil_97 + sil_18
    }
}

/// Madau (1995) IGM transmission below Ly-alpha (0.1216 um) and Lyman limit (0.0912 um),
/// evaluating the Ly-alpha / Ly-beta forest optical depth at absorber redshift `z_abs`.
#[inline]
fn igm_transmission(lambda_rest_um: f64, z: f64) -> f64 {
    if !z.is_finite() || !lambda_rest_um.is_finite() || z <= 0.05 || lambda_rest_um >= 0.1216 {
        return 1.0;
    }
    if lambda_rest_um <= 0.0912 {
        return (-12.0 * (1.0 + z).powf(1.5)).exp().max(1.0e-6);
    }
    // Madau (1995, ApJ 441, 18, Eqs. 15-16): absorber redshift 1 + z_abs = (lam_rest / lam_line) * (1 + z)
    let z_abs_lya = (lambda_rest_um / 0.1216) * (1.0 + z) - 1.0;
    let tau_lya = if z_abs_lya > 0.0 {
        0.0036 * (1.0 + z_abs_lya).powf(3.46)
    } else {
        0.0
    };
    let tau_lyb = if lambda_rest_um < 0.1026 {
        let z_abs_lyb = (lambda_rest_um / 0.1026) * (1.0 + z) - 1.0;
        if z_abs_lyb > 0.0 {
            0.0017 * (1.0 + z_abs_lyb).powf(3.46)
        } else {
            0.0
        }
    } else {
        0.0
    };
    (-(tau_lya + tau_lyb)).exp().clamp(1.0e-5, 1.0)
}

/// da Cunha et al. (2013, ApJ 766, 13) CMB radiative-equilibrium floor for dust temperature:
/// `T_eff = (T_0^(4+beta) + T_CMB,0^(4+beta) * ((1 + z)^(4+beta) - 1))^(1/(4+beta))`.
#[inline]
fn dust_temp_with_cmb_floor(t_zero_k: f64, z: f64, beta: f64) -> f64 {
    const T_CMB0_K: f64 = 2.7255;
    let z_pos = if z.is_finite() { z.max(0.0) } else { 0.0 };
    let p = 4.0 + beta;
    let t0 = t_zero_k.max(T_CMB0_K);
    let t_eff_p = t0.powf(p) + T_CMB0_K.powf(p) * ((1.0 + z_pos).powf(p) - 1.0);
    t_eff_p.powf(1.0 / p)
}

/// Lanczos approximation to `Gamma(s)` for `s > 0.5` (accurate to ~1e-14).
#[inline]
fn gamma_positive(s: f64) -> f64 {
    const P: [f64; 9] = [
        0.999_999_999_999_809_9,
        676.520_368_121_885_1,
        -1_259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    let z = s - 1.0;
    let mut x = P[0];
    for (i, &c) in P.iter().enumerate().skip(1) {
        x += c / (z + i as f64);
    }
    let t = z + 7.5;
    (2.0 * PI).sqrt() * t.powf(z + 0.5) * (-t).exp() * x
}

/// Riemann zeta `zeta(s)` for `s >= 3.0` via 15-term direct sum + Euler-Maclaurin tail (< 1e-13 error).
#[inline]
fn zeta_gt3(s: f64) -> f64 {
    let mut sum = 0.0;
    for k in 1..=15 {
        sum += (k as f64).powf(-s);
    }
    let n = 16.0_f64;
    sum + n.powf(1.0 - s) / (s - 1.0) + 0.5 * n.powf(-s) + (s / 12.0) * n.powf(-s - 1.0)
}

/// Exact analytical integral `int_0^inf modified_blackbody_nu(nu; T, beta) d(nu / nu_ref)`
/// where `nu_ref = c / (30 um)`, ensuring unit bolometric normalization for any `(T, beta)`.
#[inline]
fn mbb_integral_norm(temp_k: f64, beta: f64) -> f64 {
    const C2_UM_K: f64 = 14_387.768_77;
    let t = temp_k.max(2.7255);
    let s = 4.0 + beta;
    let alpha = 100.0 * t / C2_UM_K;
    (0.3 * alpha.powf(s) * gamma_positive(s) * zeta_gt3(s)).max(1.0e-30)
}

/// Bolometrically normalized modified blackbody `int_0^inf NMBB(nu; T, beta) d(nu / nu_ref) = 1`.
#[cfg(test)]
#[inline]
fn normalized_modified_blackbody_nu(lambda_rest_um: f64, temp_k: f64, beta: f64) -> f64 {
    modified_blackbody_nu(lambda_rest_um, temp_k, beta) / mbb_integral_norm(temp_k, beta)
}

/// Exact frequency integral `int_0^inf pah_emission_template(nu) d(nu / nu_ref)` over the 7 Drude bands.
const PAH_INTEGRAL_NORM: f64 = 2.43196;

/// Modified blackbody B_nu(lambda_um, T_K) * (lambda_0 / lambda)^beta in arbitrary units
/// normalized cleanly so numerical overflow/underflow never occurs.
#[cfg(test)]
#[inline]
fn modified_blackbody_nu(lambda_rest_um: f64, temp_k: f64, beta: f64) -> f64 {
    // h * c / (k_B * lambda_um * T_K) = 14387.76877 / (lambda_um * T_K)
    let x = 14_387.768_77 / (lambda_rest_um.max(0.5) * temp_k.max(8.0));
    if x > 120.0 {
        return 0.0;
    }
    let nu_cubed = (100.0 / lambda_rest_um.max(0.5)).powi(3);
    let planck = nu_cubed / (x.exp_m1().max(1.0e-12));
    let emissivity = (100.0 / lambda_rest_um.max(0.5)).powf(beta);
    planck * emissivity
}

/// Mid-IR PAH emission template (Draine & Li 2007 / Efstathiou+ 2000 bands).
#[inline]
fn pah_emission_template(lambda_rest_um: f64) -> f64 {
    if !(2.5..=22.0).contains(&lambda_rest_um) {
        return 0.0;
    }
    const BANDS: &[(f64, f64, f64)] = &[
        (3.29, 0.12, 0.25),
        (6.22, 0.24, 0.72),
        (7.70, 0.48, 1.35),
        (8.61, 0.26, 0.58),
        (11.26, 0.30, 0.92),
        (12.68, 0.42, 0.55),
        (17.00, 0.95, 0.35),
    ];
    let mut val = 0.0;
    for &(center, sigma, amp) in BANDS {
        let d = (lambda_rest_um - center) / sigma;
        val += amp / (1.0 + d * d);
    }
    val
}

/// Precomputed redshift-only constants and fixed-component MBB normalizations
/// invariant across all wavelengths and MCMC parameter proposals.
#[derive(Debug, Clone, Copy)]
struct PreparedRedshiftContext {
    z_safe: f64,
    t_cir: f64,
    z_sb_term: f64,
    norm_scale: f64,
    cmb_term_sb: f64,
    mbb_norm_prefactor_sb: f64,
    inv_norm_sb_hot: f64,
    inv_norm_agn_hot: f64,
    inv_norm_agn_warm: f64,
    inv_norm_agn_cool: f64,
    inv_norm_cirrus: f64,
}

impl PreparedRedshiftContext {
    fn new(z: f64, dl_mpc: f64) -> Self {
        const T_CMB0_K: f64 = 2.7255;
        const C2_UM_K: f64 = 14_387.768_77;
        const S_SB: f64 = 5.8; // 4.0 + beta_sb (1.8)
        let z_safe = if z.is_finite() { z.max(0.0) } else { 0.0 };
        let one_p_z = 1.0 + z_safe;
        let ln_1pz = one_p_z.ln();
        let t_cir_raw = 21.0 + 4.5 * (0.15 * ln_1pz).exp().min(1.5);
        let t_cir = dust_temp_with_cmb_floor(t_cir_raw, z_safe, 2.0);
        let z_sb_term = 12.0 * (0.18 * ln_1pz).exp().min(1.6);
        let norm_scale = sed_norm_scale(z_safe, dl_mpc);
        let cmb_term_sb = T_CMB0_K.powf(S_SB) * ((S_SB * ln_1pz).exp() - 1.0);
        let mbb_norm_prefactor_sb =
            0.3 * (100.0 / C2_UM_K).powf(S_SB) * gamma_positive(S_SB) * zeta_gt3(S_SB);
        Self {
            z_safe,
            t_cir,
            z_sb_term,
            norm_scale,
            cmb_term_sb,
            mbb_norm_prefactor_sb,
            inv_norm_sb_hot: 1.0 / mbb_integral_norm(115.0, 1.50),
            inv_norm_agn_hot: 1.0 / mbb_integral_norm(1050.0, 0.2),
            inv_norm_agn_warm: 1.0 / mbb_integral_norm(310.0, 0.6),
            inv_norm_agn_cool: 1.0 / mbb_integral_norm(110.0, 1.2),
            inv_norm_cirrus: 1.0 / mbb_integral_norm(t_cir, 2.0),
        }
    }
}

/// Precomputed wavelength- and redshift-only RT-SED terms invariant across MCMC evaluations.
#[derive(Debug, Clone, Copy)]
struct PreparedWavelength {
    inv_l_clamped_mbb: f64,
    k_l: f64,
    sb_uv_igm: f64,
    sb_fir_mbb_prefactor: f64,
    sb_fir_hot: f64,
    sb_sil_gauss: f64,
    pah_sb: f64,
    agn_disk_igm: f64,
    agn_hot_base: f64,
    agn_warm_cool: f64,
    sil_profile: f64,
    host_stellar_igm: f64,
    host_cirrus: f64,
}

impl PreparedWavelength {
    fn new_with_ctx(lambda_rest_um: f64, ctx: &PreparedRedshiftContext) -> Self {
        let l = lambda_rest_um.max(0.08);
        let l_clamped_mbb = l.max(0.5);
        let inv_l_clamped_mbb = 1.0 / l_clamped_mbb;
        let igm = igm_transmission(l, ctx.z_safe);
        let k_l = dust_k_lambda(l);

        let ln_l_025 = (l * 4.0).ln();
        let balmer_sb = if l < 0.365 { 0.72 } else { 1.0 };
        let sb_uv_igm =
            balmer_sb * (0.35 * ln_l_025).exp() * (-((l / 1.4).powf(2.2))).exp() * igm;

        let nu_ref = 100.0 * inv_l_clamped_mbb;
        let nu_ref_3 = nu_ref * nu_ref * nu_ref;
        let ln_nu_ref = nu_ref.ln();
        // Bolometrically normalized starburst cool MBB (0.85), hot MBB (0.12), and PAH (0.03) -> sum = 1.0
        let sb_fir_mbb_prefactor = 0.85 * nu_ref_3 * (1.80 * ln_nu_ref).exp();
        let mbb_at = |temp_k: f64, beta: f64| -> f64 {
            let x = 14_387.768_77 * inv_l_clamped_mbb / temp_k.max(8.0);
            if x > 120.0 {
                0.0
            } else {
                (nu_ref_3 / x.exp_m1().max(1.0e-12)) * (beta * ln_nu_ref).exp()
            }
        };
        let sb_fir_hot = 0.12 * mbb_at(115.0, 1.50) * ctx.inv_norm_sb_hot;
        let d_sb_sil = (l - 9.7) * (1.0 / 1.25);
        let sb_sil_gauss = (-0.5 * d_sb_sil * d_sb_sil).exp();
        let pah = pah_emission_template(l);
        let pah_sb = (0.03 / PAH_INTEGRAL_NORM) * pah;

        let agn_disk_igm =
            (0.45 * ln_l_025).exp() * (-((l / 1.8).powf(1.8))).exp() * igm;
        let agn_hot_base = 0.25 * mbb_at(1050.0, 0.2) * ctx.inv_norm_agn_hot;
        let agn_warm_cool = 0.30 * mbb_at(310.0, 0.6) * ctx.inv_norm_agn_warm
            + 0.45 * mbb_at(110.0, 1.2) * ctx.inv_norm_agn_cool;
        let d_agn_sil = (l - 9.7) * (1.0 / 1.30);
        let sil_profile = (-0.5 * d_agn_sil * d_agn_sil).exp();

        let break_4000 = if l < 0.40 { 0.22 } else { 1.0 };
        let l_over_16 = l * (1.0 / 1.6);
        let host_stellar_igm =
            break_4000 * l_over_16.powf(1.35) * (-1.15 * l_over_16).exp() * igm;
        // Bolometrically normalized host cirrus MBB (0.95) + PAH (0.05) -> sum = 1.0
        let host_cirrus =
            0.95 * mbb_at(ctx.t_cir, 2.0) * ctx.inv_norm_cirrus + (0.05 / PAH_INTEGRAL_NORM) * pah;

        Self {
            inv_l_clamped_mbb,
            k_l,
            sb_uv_igm,
            sb_fir_mbb_prefactor,
            sb_fir_hot,
            sb_sil_gauss,
            pah_sb,
            agn_disk_igm,
            agn_hot_base,
            agn_warm_cool,
            sil_profile,
            host_stellar_igm,
            host_cirrus,
        }
    }
}

/// Precomputed parameter-only RT-SED terms invariant across bands and wavelength bins.
#[derive(Debug, Clone, Copy)]
struct PreparedParams {
    sb_scale: f64,
    agn_scale: f64,
    host_scale: f64,
    sb_atten_coeff: f64,
    sb_uv_weight: f64,
    dust_reproc_frac: f64,
    inv_t_sb: f64,
    inv_sb_mbb_norm: f64,
    sb_sil_coeff: f64,
    agn_disk_atten_coeff: f64,
    agn_hot_weight: f64,
    cos_i: f64,
    agn_sil_abs_coeff: f64,
    host_atten_coeff: f64,
    host_dust_frac: f64,
}

impl PreparedParams {
    #[inline]
    fn new_with_ctx(p: &SmartModelParams, ctx: &PreparedRedshiftContext) -> Self {
        const T_CMB0_K: f64 = 2.7255;
        const S_SB: f64 = 5.8;
        const INV_S_SB: f64 = 1.0 / S_SB;
        const LN_10: f64 = std::f64::consts::LN_10;

        let m_star = (p.log10_m_star * LN_10).exp();
        let sfr = (p.log10_sfr * LN_10).exp();
        let f_agn = p.f_agn.clamp(0.0, 0.98);
        let tau_v = p.tau_v.clamp(0.05, 25.0);
        let inc_rad = p.inclination_deg.clamp(0.0, 90.0).to_radians();
        let (sin_i, cos_i) = inc_rad.sin_cos();

        let l_sb_bol_lsun = 1.0e10 * sfr;
        let l_host_bol_lsun = 1.4 * m_star;
        let l_sf_tot = l_sb_bol_lsun + l_host_bol_lsun;
        let l_agn_bol_lsun = l_sf_tot * (f_agn / (1.0 - f_agn).max(0.02));

        let dust_reproc_frac = (1.0 - (-0.55 * tau_v).exp()).clamp(0.08, 0.99);
        let t_sb_raw = 36.0 + ctx.z_sb_term + 2.5 * (tau_v * 0.1).min(1.5);
        let t0 = t_sb_raw.max(T_CMB0_K);
        // t_eff_p = t_sb^(4+1.8) directly gives both t_sb and mbb_integral_norm(t_sb, 1.8)
        // without re-evaluating Gamma(5.8), Zeta(5.8), or an extra powf(5.8).
        let t_eff_p = t0.powf(S_SB) + ctx.cmb_term_sb;
        let t_sb = t_eff_p.powf(INV_S_SB);
        let inv_sb_mbb_norm = 1.0 / (ctx.mbb_norm_prefactor_sb * t_eff_p).max(1.0e-30);
        let torus_tau_los = tau_v * (0.25 + 2.1 * sin_i.powf(2.2));
        let host_tau_eff = 0.22 * tau_v * (0.6 + 0.4 * sin_i);
        let host_dust_frac = (-(-host_tau_eff).exp_m1()).clamp(0.0, 1.0);

        Self {
            sb_scale: l_sb_bol_lsun * ctx.norm_scale,
            agn_scale: l_agn_bol_lsun * ctx.norm_scale,
            host_scale: l_host_bol_lsun * ctx.norm_scale,
            sb_atten_coeff: -0.52 * tau_v,
            sb_uv_weight: (1.0 - 0.75 * dust_reproc_frac) * 0.18,
            dust_reproc_frac,
            inv_t_sb: 14_387.768_77 / t_sb.max(T_CMB0_K),
            inv_sb_mbb_norm,
            sb_sil_coeff: -0.18 * tau_v,
            agn_disk_atten_coeff: -0.65 * torus_tau_los,
            agn_hot_weight: 0.35 + 0.65 * cos_i,
            cos_i,
            agn_sil_abs_coeff: -0.35 * torus_tau_los.min(18.0) * (0.55 - cos_i),
            host_atten_coeff: -host_tau_eff,
            host_dust_frac,
        }
    }
}

#[inline]
fn sed_norm_scale(z: f64, dl_mpc: f64) -> f64 {
    if !z.is_finite() || !dl_mpc.is_finite() {
        return 0.0;
    }
    let z_safe = z.max(0.0);
    let dl_cm = dl_mpc.max(1.0e-6) * MPC_CM;
    let geom = (1.0 + z_safe) * L_SUN_ERG_S / (4.0 * PI * dl_cm * dl_cm * 1.0e-29);
    geom / (C_UM_S / 30.0)
}

#[inline]
fn evaluate_prepared_ujy(w: &PreparedWavelength, pp: &PreparedParams) -> (f64, f64, f64, f64) {
    let sb_uv = w.sb_uv_igm * (pp.sb_atten_coeff * w.k_l).exp();
    let x_sb = pp.inv_t_sb * w.inv_l_clamped_mbb;
    let sb_fir_cool = if x_sb > 120.0 {
        0.0
    } else {
        (w.sb_fir_mbb_prefactor / x_sb.exp_m1().max(1.0e-12)) * pp.inv_sb_mbb_norm
    };
    let sb_fir = sb_fir_cool + w.sb_fir_hot;
    let sb_sil_abs = if w.sb_sil_gauss > 0.0 {
        (pp.sb_sil_coeff * w.sb_sil_gauss).exp()
    } else {
        1.0
    };
    let sb_shape = pp.sb_uv_weight * sb_uv
        + pp.dust_reproc_frac * ((sb_fir + w.pah_sb) * sb_sil_abs);

    let agn_disk = w.agn_disk_igm * (pp.agn_disk_atten_coeff * w.k_l).exp();
    let agn_hot = pp.agn_hot_weight * w.agn_hot_base;
    let agn_sil_factor = if pp.cos_i > 0.55 {
        1.0 + 0.35 * (pp.cos_i - 0.55) * w.sil_profile
    } else if w.sil_profile > 0.0 {
        (pp.agn_sil_abs_coeff * w.sil_profile).exp()
    } else {
        1.0
    };
    let agn_shape = 0.14 * agn_disk + (agn_hot + w.agn_warm_cool) * agn_sil_factor;

    let host_stellar = w.host_stellar_igm * (pp.host_atten_coeff * w.k_l).exp();
    let cirrus_shape = 0.42 * host_stellar + pp.host_dust_frac * w.host_cirrus;

    let sb_ujy = (pp.sb_scale * sb_shape).clamp(1.0e-9, 1.0e12);
    let agn_ujy = (pp.agn_scale * agn_shape).clamp(0.0, 1.0e12);
    let cir_ujy = (pp.host_scale * cirrus_shape).clamp(1.0e-9, 1.0e12);
    let tot_ujy = (sb_ujy + agn_ujy + cir_ujy).clamp(1.0e-9, 1.0e12);

    (tot_ujy, sb_ujy, agn_ujy, cir_ujy)
}

/// Evaluate the 3 radiative-transfer SED components in `uJy` at a single rest-frame wavelength.
///
/// Returns `(total_ujy, starburst_ujy, agn_torus_ujy, cirrus_host_ujy)`.
pub fn evaluate_rt_sed_components_ujy(
    lambda_rest_um: f64,
    z: f64,
    dl_mpc: f64,
    p: &SmartModelParams,
) -> (f64, f64, f64, f64) {
    if !lambda_rest_um.is_finite() || !z.is_finite() || !dl_mpc.is_finite() {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let ctx = PreparedRedshiftContext::new(z, dl_mpc);
    let w = PreparedWavelength::new_with_ctx(lambda_rest_um, &ctx);
    let pp = PreparedParams::new_with_ctx(p, &ctx);
    evaluate_prepared_ujy(&w, &pp)
}

/// Evaluate model photometry for a filter by 3-point trapezoidal integration over `[lam - 0.5*fwhm, lam + 0.5*fwhm]`.
fn evaluate_band_flux_ujy(
    lambda_obs_um: f64,
    fwhm_um: f64,
    z: f64,
    dl_mpc: f64,
    p: &SmartModelParams,
) -> (f64, f64, f64, f64) {
    let half = 0.45 * fwhm_um.max(0.02 * lambda_obs_um);
    let l1 = ((lambda_obs_um - half).max(0.10)) / (1.0 + z);
    let l2 = lambda_obs_um / (1.0 + z);
    let l3 = (lambda_obs_um + half) / (1.0 + z);
    let a = evaluate_rt_sed_components_ujy(l1, z, dl_mpc, p);
    let b = evaluate_rt_sed_components_ujy(l2, z, dl_mpc, p);
    let c = evaluate_rt_sed_components_ujy(l3, z, dl_mpc, p);
    (
        0.25 * a.0 + 0.5 * b.0 + 0.25 * c.0,
        0.25 * a.1 + 0.5 * b.1 + 0.25 * c.1,
        0.25 * a.2 + 0.5 * b.2 + 0.25 * c.2,
        0.25 * a.3 + 0.5 * b.3 + 0.25 * c.3,
    )
}

// ---------------------------------------------------------------------------
// Input Validation
// ---------------------------------------------------------------------------

fn validate_preset_id(preset_id: &str) -> Result<(), String> {
    if preset_id.is_empty() || preset_id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} ASCII characters"
        ));
    }
    if !preset_id
        .bytes()
        .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
    {
        return Err("preset_id may only contain ASCII letters, digits, '_' or '-'".to_string());
    }
    Ok(())
}

fn validate_params(p: &SmartModelParams) -> Result<(), String> {
    let checks = [
        ("log10_m_star", p.log10_m_star, 7.0, 12.5),
        ("log10_sfr", p.log10_sfr, -1.5, 4.0),
        ("f_agn", p.f_agn, 0.0, 0.98),
        ("tau_v", p.tau_v, 0.05, 25.0),
        ("inclination_deg", p.inclination_deg, 0.0, 90.0),
    ];
    for (name, val, lo, hi) in checks {
        if !val.is_finite() || val < lo || val > hi {
            return Err(format!("{name} must be finite and within [{lo}, {hi}]"));
        }
    }
    Ok(())
}

const MIN_CUSTOM_PHOTOMETRY_BANDS: usize = 6;
const MIN_ERR_UJY: f64 = 1.0e-9;

fn validate_request(req: &SmartToolkitRequest) -> Result<(), String> {
    validate_preset_id(&req.preset_id)?;
    if !req.redshift.is_finite() || !(0.0..=15.0).contains(&req.redshift) {
        return Err("redshift must be finite and within [0.0, 15.0]".to_string());
    }
    validate_params(&req.initial_params)?;
    if !req.snr_synth.is_finite() || !(3.0..=100.0).contains(&req.snr_synth) {
        return Err("snr_synth must be finite and within [3.0, 100.0]".to_string());
    }
    if !(MIN_WALKERS..=MAX_WALKERS).contains(&req.n_walkers) || !req.n_walkers.is_multiple_of(2) {
        return Err(format!(
            "n_walkers must be an even integer within [{MIN_WALKERS}, {MAX_WALKERS}]"
        ));
    }
    if !(MIN_STEPS..=MAX_STEPS).contains(&req.n_steps) {
        return Err(format!(
            "n_steps must be within [{MIN_STEPS}, {MAX_STEPS}]"
        ));
    }
    if !req.burn_in_frac.is_finite() || !(0.1..=0.6).contains(&req.burn_in_frac) {
        return Err("burn_in_frac must be finite and within [0.1, 0.6]".to_string());
    }
    if !req.photometry.is_empty() && req.photometry.len() < MIN_CUSTOM_PHOTOMETRY_BANDS {
        return Err(format!(
            "custom photometry must contain at least {MIN_CUSTOM_PHOTOMETRY_BANDS} bands for a 5-parameter MCMC fit (dof >= 1)"
        ));
    }
    if req.photometry.len() > MAX_PHOTOMETRY_BANDS {
        return Err(format!(
            "photometry may contain at most {MAX_PHOTOMETRY_BANDS} bands"
        ));
    }
    for (idx, band) in req.photometry.iter().enumerate() {
        if band.band.trim().is_empty()
            || band.band.len() > 32
            || !band
                .band
                .bytes()
                .all(|b| b.is_ascii_graphic() || b == b' ')
        {
            return Err(format!(
                "photometry[{idx}].band must be 1..=32 printable ASCII characters"
            ));
        }
        if !band.flux_ujy.is_finite() || band.flux_ujy <= 0.0 || band.flux_ujy > 1.0e12 {
            return Err(format!(
                "photometry[{idx}].flux_ujy must be finite and in (0, 1e12]"
            ));
        }
        if !band.err_ujy.is_finite() || band.err_ujy < MIN_ERR_UJY || band.err_ujy > 1.0e12 {
            return Err(format!(
                "photometry[{idx}].err_ujy must be finite and in [1e-9, 1e12]"
            ));
        }
        if let Some(w) = band.wavelength_um {
            if !w.is_finite() || !(0.1..=10_000.0).contains(&w) {
                return Err(format!(
                    "photometry[{idx}].wavelength_um must be finite and in [0.1, 10000]"
                ));
            }
        } else if lookup_filter(&band.band).is_none() {
            return Err(format!(
                "unknown filter '{}' without explicit wavelength_um",
                band.band
            ));
        }
    }
    Ok(())
}

// ---------------------------------------------------------------------------
// Ensemble MCMC Sampler (Goodman & Weare 2010 Affine-Invariant Stretch Move)
// ---------------------------------------------------------------------------

struct ObsBand {
    band: String,
    instrument: String,
    wavelength_um: f64,
    fwhm_um: f64,
    flux_ujy: f64,
    err_ujy: f64,
    synthetic: bool,
}

/// Precomputed 3-point quadrature wavelengths and inverse uncertainty for fast MCMC likelihoods.
struct PreparedObsBand {
    q1: PreparedWavelength,
    q2: PreparedWavelength,
    q3: PreparedWavelength,
    flux_ujy: f64,
    inv_err_ujy: f64,
}

impl PreparedObsBand {
    fn from_obs(b: &ObsBand, ctx: &PreparedRedshiftContext) -> Self {
        let half = 0.45 * b.fwhm_um.max(0.02 * b.wavelength_um);
        let inv_1pz = 1.0 / (1.0 + ctx.z_safe);
        let l1 = (b.wavelength_um - half).max(0.10) * inv_1pz;
        let l2 = b.wavelength_um * inv_1pz;
        let l3 = (b.wavelength_um + half) * inv_1pz;
        Self {
            q1: PreparedWavelength::new_with_ctx(l1, ctx),
            q2: PreparedWavelength::new_with_ctx(l2, ctx),
            q3: PreparedWavelength::new_with_ctx(l3, ctx),
            flux_ujy: b.flux_ujy,
            inv_err_ujy: 1.0 / b.err_ujy.max(MIN_ERR_UJY),
        }
    }

    #[inline]
    fn eval_components(&self, pp: &PreparedParams) -> (f64, f64, f64, f64) {
        let a = evaluate_prepared_ujy(&self.q1, pp);
        let b = evaluate_prepared_ujy(&self.q2, pp);
        let c = evaluate_prepared_ujy(&self.q3, pp);
        (
            0.25 * a.0 + 0.5 * b.0 + 0.25 * c.0,
            0.25 * a.1 + 0.5 * b.1 + 0.25 * c.1,
            0.25 * a.2 + 0.5 * b.2 + 0.25 * c.2,
            0.25 * a.3 + 0.5 * b.3 + 0.25 * c.3,
        )
    }
}

const PARAM_BOUNDS: [(f64, f64); 5] = [
    (7.0, 12.5),  // log10_m_star
    (-1.5, 4.0),  // log10_sfr
    (0.0, 0.98),  // f_agn
    (0.05, 25.0), // tau_v
    (0.0, 90.0),  // inclination_deg
];

#[inline]
fn vec_to_params(theta: &[f64; 5]) -> SmartModelParams {
    SmartModelParams {
        log10_m_star: theta[0],
        log10_sfr: theta[1],
        f_agn: theta[2],
        tau_v: theta[3],
        inclination_deg: theta[4],
    }
}

#[inline]
fn params_to_vec(p: &SmartModelParams) -> [f64; 5] {
    [
        p.log10_m_star,
        p.log10_sfr,
        p.f_agn,
        p.tau_v,
        p.inclination_deg,
    ]
}

fn log_posterior_prepared(
    theta: &[f64; 5],
    bands: &[PreparedObsBand],
    ctx: &PreparedRedshiftContext,
) -> f64 {
    for i in 0..5 {
        let (lo, hi) = PARAM_BOUNDS[i];
        if !theta[i].is_finite() || theta[i] < lo || theta[i] > hi {
            return f64::NEG_INFINITY;
        }
    }
    let p = vec_to_params(theta);
    let pp = PreparedParams::new_with_ctx(&p, ctx);
    let mut chi2 = 0.0;
    for b in bands {
        let (model_flux, _, _, _) = b.eval_components(&pp);
        let diff = (b.flux_ujy - model_flux) * b.inv_err_ujy;
        let sq = diff * diff;
        if !sq.is_finite() {
            return f64::NEG_INFINITY;
        }
        chi2 += sq;
    }
    if !chi2.is_finite() {
        return f64::NEG_INFINITY;
    }
    // Weakly informative Gaussian inclination prior centered at 52 deg (sigma = 38 deg)
    let d_inc = (theta[4] - 52.0) * (1.0 / 38.0);
    let log_prior = -0.5 * d_inc * d_inc;
    -0.5 * chi2 + log_prior
}

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    let frac = pos - (lo as f64);
    sorted[lo] * (1.0 - frac) + sorted[hi] * frac
}

fn build_param_posterior(
    name: &str,
    label: &str,
    unit: &str,
    best_fit: f64,
    prior_min: f64,
    prior_max: f64,
    values: &[f64],
) -> SmartParamPosterior {
    let mut sorted = values.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len().max(1) as f64;
    let mean = sorted.iter().sum::<f64>() / n;
    let var = sorted.iter().map(|v| (v - mean).powi(2)).sum::<f64>() / n;
    let std = var.sqrt();
    let p16 = quantile_sorted(&sorted, 0.16);
    let p50 = quantile_sorted(&sorted, 0.50);
    let p84 = quantile_sorted(&sorted, 0.84);

    // 18-bin normalized histogram spanning [min_val, max_val]
    let n_bins = 18usize;
    let vmin = sorted.first().copied().unwrap_or(prior_min);
    let vmax = sorted.last().copied().unwrap_or(prior_max);
    let span = (vmax - vmin).max(1.0e-4);
    let width = span / (n_bins as f64);
    let mut counts = vec![0usize; n_bins];
    for &v in &sorted {
        let idx = (((v - vmin) / width).floor() as isize).clamp(0, (n_bins - 1) as isize) as usize;
        counts[idx] += 1;
    }
    let max_count = counts.iter().copied().max().unwrap_or(1).max(1) as f64;
    let hist_centers = (0..n_bins)
        .map(|i| vmin + (i as f64 + 0.5) * width)
        .collect();
    let hist_density = counts.into_iter().map(|c| (c as f64) / max_count).collect();

    SmartParamPosterior {
        name: name.to_string(),
        label: label.to_string(),
        unit: unit.to_string(),
        best_fit,
        p16,
        p50,
        p84,
        mean,
        std,
        prior_min,
        prior_max,
        hist_centers,
        hist_density,
    }
}

/// Build the default 14-band JWST NIRCam + MIRI + HST + ALMA filter suite for a given redshift.
fn default_band_ids_for_redshift(z: f64) -> &'static [&'static str] {
    if z >= 5.0 {
        &[
            "F090W", "F115W", "F150W", "F200W", "F277W", "F356W", "F444W", "F560W", "F770W",
            "F1280W", "F1800W", "ALMA_B7", "ALMA_B6",
        ]
    } else {
        &[
            "HST_F435W",
            "HST_F606W",
            "HST_F814W",
            "F115W",
            "F150W",
            "F200W",
            "F277W",
            "F356W",
            "F444W",
            "F770W",
            "F1000W",
            "F1500W",
            "F2100W",
            "ALMA_B7",
            "ALMA_B6",
        ]
    }
}

/// Run the full Dual-Engine SMART Bayesian MCMC radiative-transfer SED fit.
pub fn run_smart_toolkit(req: &SmartToolkitRequest) -> Result<SmartToolkitResult, String> {
    validate_request(req)?;

    let z = req.redshift;
    let dl_mpc = luminosity_distance_mpc(z);
    let mut rng = Rng64::new(req.seed);

    // 1. Assemble observed or synthetic photometry
    let synthetic_used = req.photometry.is_empty();
    let obs_bands: Vec<ObsBand> = if synthetic_used {
        let mut out = Vec::new();
        for &bid in default_band_ids_for_redshift(z) {
            if let Some(f) = lookup_filter(bid) {
                let (true_flux, _, _, _) =
                    evaluate_band_flux_ujy(f.lambda_eff_um, f.fwhm_um, z, dl_mpc, &req.initial_params);
                // Add realistic 5% calibration floor + SNR photon noise
                let sigma = (true_flux / req.snr_synth).max(0.05 * true_flux).max(1.0e-6);
                let noisy = (true_flux + sigma * rng.next_normal()).max(0.15 * sigma);
                out.push(ObsBand {
                    band: f.id.to_string(),
                    instrument: f.instrument.to_string(),
                    wavelength_um: f.lambda_eff_um,
                    fwhm_um: f.fwhm_um,
                    flux_ujy: noisy,
                    err_ujy: sigma,
                    synthetic: true,
                });
            }
        }
        out
    } else {
        let mut out = Vec::with_capacity(req.photometry.len());
        for item in &req.photometry {
            let spec = lookup_filter(&item.band);
            let lam = item
                .wavelength_um
                .or_else(|| spec.map(|s| s.lambda_eff_um))
                .ok_or_else(|| format!("missing wavelength_um for band '{}'", item.band))?;
            let fwhm = spec.map(|s| s.fwhm_um).unwrap_or(0.2 * lam);
            let inst = item
                .instrument
                .clone()
                .or_else(|| spec.map(|s| s.instrument.to_string()))
                .unwrap_or_else(|| "Custom".to_string());
            out.push(ObsBand {
                band: item.band.trim().to_string(),
                instrument: inst,
                wavelength_um: lam,
                fwhm_um: fwhm,
                flux_ujy: item.flux_ujy,
                err_ujy: item.err_ujy,
                synthetic: false,
            });
        }
        out.sort_by(|a, b| a.wavelength_um.total_cmp(&b.wavelength_um));
        out
    };

    // 2. Precompute band quadrature wavelengths & redshift constants once for the MCMC loop
    let ctx = PreparedRedshiftContext::new(z, dl_mpc);
    let prepared_bands: Vec<PreparedObsBand> = obs_bands
        .iter()
        .map(|b| PreparedObsBand::from_obs(b, &ctx))
        .collect();

    // Initialize ensemble walkers in a tight ball around initial_params
    let n_walkers = req.n_walkers;
    let n_steps = req.n_steps;
    let n_burn_in = ((n_steps as f64) * req.burn_in_frac).round() as usize;
    let center = params_to_vec(&req.initial_params);
    let init_scales = [0.18, 0.18, 0.08, 0.45, 7.5];

    let mut walkers: Vec<[f64; 5]> = Vec::with_capacity(n_walkers);
    let mut log_probs: Vec<f64> = Vec::with_capacity(n_walkers);
    for w in 0..n_walkers {
        let mut theta = [0.0; 5];
        for d in 0..5 {
            let (lo, hi) = PARAM_BOUNDS[d];
            let jitter = if w == 0 {
                0.0
            } else {
                init_scales[d] * rng.next_normal()
            };
            theta[d] = (center[d] + jitter).clamp(lo + 1.0e-5, hi - 1.0e-5);
        }
        let lp = log_posterior_prepared(&theta, &prepared_bands, &ctx);
        walkers.push(theta);
        log_probs.push(lp);
    }

    // Track MAP best fit
    let mut best_theta = walkers[0];
    let mut best_lp = log_probs[0];
    for (w, &lp) in log_probs.iter().enumerate() {
        if lp > best_lp {
            best_lp = lp;
            best_theta = walkers[w];
        }
    }

    // 3. Affine-invariant Goodman-Weare stretch moves (a = 2.0)
    let a_stretch = 2.0_f64;
    let half_w = n_walkers / 2;
    let mut accepted = 0usize;
    let mut total_props = 0usize;
    let mut chain_draws: Vec<([f64; 5], f64)> =
        Vec::with_capacity(n_walkers * n_steps.saturating_sub(n_burn_in));

    for step in 0..n_steps {
        for subset in 0..2 {
            let (start_i, end_i, comp_start) = if subset == 0 {
                (0, half_w, half_w)
            } else {
                (half_w, n_walkers, 0)
            };
            for i in start_i..end_i {
                let j = comp_start + ((rng.next_u64() as usize) % half_w);
                let u = rng.next_f64();
                // g(z) ~ 1/sqrt(z) on [1/a, a] => z = ((a - 1)*u + 1)^2 / a
                let z_stretch = ((a_stretch - 1.0) * u + 1.0).powi(2) / a_stretch;
                let mut prop = [0.0; 5];
                for d in 0..5 {
                    prop[d] = walkers[j][d] + z_stretch * (walkers[i][d] - walkers[j][d]);
                }
                let prop_lp = log_posterior_prepared(&prop, &prepared_bands, &ctx);
                total_props += 1;
                if prop_lp.is_finite() {
                    // Metropolis-Hastings acceptance with Jacobian z^(dim - 1), dim = 5
                    let log_acc = 4.0 * z_stretch.ln() + (prop_lp - log_probs[i]);
                    if log_acc >= 0.0 || rng.next_f64().ln() < log_acc {
                        walkers[i] = prop;
                        log_probs[i] = prop_lp;
                        accepted += 1;
                        if prop_lp > best_lp {
                            best_lp = prop_lp;
                            best_theta = prop;
                        }
                    }
                }
            }
        }
        if step >= n_burn_in {
            for w in 0..n_walkers {
                chain_draws.push((walkers[w], log_probs[w]));
            }
        }
    }

    let acceptance_rate = if total_props > 0 {
        (accepted as f64) / (total_props as f64)
    } else {
        0.0
    };
    let best_fit = vec_to_params(&best_theta);

    // 4. Posterior marginals & thinned corner samples
    let n_draws = chain_draws.len();
    let mut col_vals: [Vec<f64>; 5] = std::array::from_fn(|_| Vec::with_capacity(n_draws));
    for (th, _) in &chain_draws {
        for d in 0..5 {
            col_vals[d].push(th[d]);
        }
    }
    let meta = [
        ("log10_m_star", "Stellar Mass log10(M*)", "M_sun"),
        ("log10_sfr", "Star Formation Rate log10(SFR)", "M_sun/yr"),
        ("f_agn", "Bolometric AGN Fraction f_AGN", "fraction"),
        ("tau_v", "V-band Dust Optical Depth tau_V", "mag"),
        ("inclination_deg", "Torus/Disk Inclination i", "deg"),
    ];
    let posteriors: Vec<SmartParamPosterior> = (0..5)
        .map(|d| {
            build_param_posterior(
                meta[d].0,
                meta[d].1,
                meta[d].2,
                best_theta[d],
                PARAM_BOUNDS[d].0,
                PARAM_BOUNDS[d].1,
                &col_vals[d],
            )
        })
        .collect();

    let stride = (chain_draws.len() / MAX_CORNER_SAMPLES).max(1);
    let corner_samples: Vec<SmartPosteriorSample> = chain_draws
        .iter()
        .step_by(stride)
        .take(MAX_CORNER_SAMPLES)
        .map(|(th, lp)| SmartPosteriorSample {
            log10_m_star: th[0],
            log10_sfr: th[1],
            f_agn: th[2],
            tau_v: th[3],
            inclination_deg: th[4],
            log_prob: *lp,
        })
        .collect();

    // 5. Evaluate best-fit photometry residuals and goodness-of-fit
    let best_pp = PreparedParams::new_with_ctx(&best_fit, &ctx);
    let mut chi2 = 0.0;
    let mut photometry_out = Vec::with_capacity(obs_bands.len());
    for (b, pb) in obs_bands.iter().zip(prepared_bands.iter()) {
        let (tot, sb, agn, cir) = pb.eval_components(&best_pp);
        let resid = (b.flux_ujy - tot) / b.err_ujy;
        chi2 += resid * resid;
        photometry_out.push(SmartPhotometryPoint {
            band: b.band.clone(),
            instrument: b.instrument.clone(),
            wavelength_um: b.wavelength_um,
            obs_flux_ujy: b.flux_ujy,
            obs_err_ujy: b.err_ujy,
            model_flux_ujy: tot,
            starburst_flux_ujy: sb,
            agn_flux_ujy: agn,
            cirrus_flux_ujy: cir,
            residual_sigma: resid,
            synthetic: b.synthetic,
        });
    }

    let n_obs = obs_bands.len();
    let k_params = 5usize;
    if n_obs <= k_params {
        return Err(format!(
            "insufficient photometry bands ({n_obs}) for {k_params}-parameter fit (need at least {})",
            k_params + 1
        ));
    }
    let dof = n_obs - k_params;
    let reduced_chi2 = chi2 / (dof as f64);
    let aic = chi2 + 2.0 * (k_params as f64);
    let bic = chi2 + (k_params as f64) * (n_obs as f64).ln();

    // 6. High-resolution RT-SED curve (rest-frame 0.09..2500 um so low-z ALMA B6/B4 lie on curve)
    let log_lmin = 0.09_f64.ln();
    let log_lmax = 2500.0_f64.ln();
    let d_log_l = (log_lmax - log_lmin) / ((N_SED_GRID - 1) as f64);
    let one_p_z = 1.0 + z;
    let mut sed_curve = Vec::with_capacity(N_SED_GRID);
    for i in 0..N_SED_GRID {
        let lam_rest = (log_lmin + (i as f64) * d_log_l).exp();
        let lam_obs = lam_rest * one_p_z;
        let w = PreparedWavelength::new_with_ctx(lam_rest, &ctx);
        let (tot, sb, agn, cir) = evaluate_prepared_ujy(&w, &best_pp);
        sed_curve.push(SmartSedPoint {
            wavelength_obs_um: lam_obs,
            wavelength_rest_um: lam_rest,
            total_ujy: tot,
            starburst_ujy: sb,
            agn_torus_ujy: agn,
            cirrus_host_ujy: cir,
        });
    }

    // Derived luminosities & 9.7 um silicate strength S_9.7 = ln(F_9.7 / F_cont)
    let l_sb_lsun = 1.0e10 * (best_fit.log10_sfr * std::f64::consts::LN_10).exp();
    let l_host_lsun = 1.4 * (best_fit.log10_m_star * std::f64::consts::LN_10).exp();
    let l_agn_lsun = (l_sb_lsun + l_host_lsun)
        * (best_fit.f_agn / (1.0 - best_fit.f_agn).max(0.02));
    let dust_frac = (1.0 - (-0.55 * best_fit.tau_v).exp()).clamp(0.08, 0.99);
    let (best_sin_i, best_cos_i) = best_fit.inclination_deg.clamp(0.0, 90.0).to_radians().sin_cos();
    let host_tau_eff_best = 0.22 * best_fit.tau_v * (0.6 + 0.4 * best_sin_i);
    let host_dust_frac = (-(-host_tau_eff_best).exp_m1()).clamp(0.0, 1.0);
    // Match agn_shape torus bolometric weight: 0.75 (warm/cool) + 0.25 * (0.35 + 0.65 * cos_i) (hot)
    let agn_ir_frac = (0.75 + 0.25 * (0.35 + 0.65 * best_cos_i)).clamp(0.0, 1.0);
    let l_ir_lsun =
        (l_sb_lsun * dust_frac + agn_ir_frac * l_agn_lsun + host_dust_frac * l_host_lsun).max(1.0);

    let f_7p0 = evaluate_prepared_ujy(&PreparedWavelength::new_with_ctx(7.0, &ctx), &best_pp).0;
    let f_14p0 = evaluate_prepared_ujy(&PreparedWavelength::new_with_ctx(14.0, &ctx), &best_pp).0;
    let f_9p7 = evaluate_prepared_ujy(&PreparedWavelength::new_with_ctx(9.7, &ctx), &best_pp).0;
    let f_cont_9p7 = (f_7p0.max(1.0e-9) * f_14p0.max(1.0e-9)).sqrt();
    let silicate_9p7_strength = (f_9p7.max(1.0e-9) / f_cont_9p7).ln();

    let diagnostics = SmartFitDiagnostics {
        chi2,
        dof,
        reduced_chi2,
        aic,
        bic,
        acceptance_rate,
        n_walkers,
        n_steps,
        n_burn_in,
        n_posterior_draws: chain_draws.len(),
        luminosity_distance_mpc: dl_mpc,
        log10_l_ir_lsun: l_ir_lsun.log10(),
        log10_l_agn_lsun: l_agn_lsun.max(1.0).log10(),
        log10_l_sb_lsun: l_sb_lsun.max(1.0).log10(),
        log10_ssfr_yr_inv: best_fit.log10_sfr - best_fit.log10_m_star,
        silicate_9p7_strength,
    };

    let run_smart_py = generate_run_smart_py(req, &best_fit, &photometry_out);
    let bibtex = smart_bibtex().to_string();

    Ok(SmartToolkitResult {
        toolkit_id: "smart".to_string(),
        engine: "HaloSight Native Rust SMART RT-SED + Ensemble MCMC".to_string(),
        preset_id: req.preset_id.clone(),
        redshift: z,
        synthetic_photometry_used: synthetic_used,
        best_fit,
        diagnostics,
        posteriors,
        corner_samples,
        photometry: photometry_out,
        sed_curve,
        presets: smart_presets(),
        run_smart_py,
        bibtex,
    })
}

// ---------------------------------------------------------------------------
// Canonical Python Script & BibTeX Export
// ---------------------------------------------------------------------------

fn generate_run_smart_py(
    req: &SmartToolkitRequest,
    best: &SmartModelParams,
    phot: &[SmartPhotometryPoint],
) -> String {
    use std::fmt::Write;
    let mut rows = String::with_capacity(phot.len() * 64);
    for p in phot {
        let band_lit =
            serde_json::to_string(&p.band).unwrap_or_else(|_| "\"BAND\"".to_string());
        let _ = writeln!(
            rows,
            "    ({}, {:.4}, {:.5e}, {:.5e}),",
            band_lit, p.wavelength_um, p.obs_flux_ujy, p.obs_err_ujy
        );
    }
    format!(
        r#"#!/usr/bin/env python3
"""HaloSight Dual-Engine SMART Radiative-Transfer Bayesian MCMC SED Fit.

Reproduces the JWST/HST/ALMA radiative-transfer SED decomposition (Starburst +
AGN Torus + Cirrus Host) using ch-var/SMART (Varnava & Efstathiou 2024, MNRAS)
or a live HaloSight server fallback (`cgs_client`).
Preset: {preset} | Redshift z = {z:.4}
"""
import csv
import json
from pathlib import Path
import numpy as np

# Photometry table: (band, lambda_obs_um, flux_uJy, err_uJy)
PHOTOMETRY = [
{rows}]

PRESET_ID = "{preset}"
REDSHIFT = {z:.4}
MCMC_WALKERS = {n_walkers}
MCMC_STEPS = {n_steps}
SEED = {seed}

# HaloSight Native Rust MAP Best-Fit Reference:
BEST_FIT = {{
    "log10_m_star": {m_star:.4},
    "log10_sfr": {sfr:.4},
    "f_agn": {f_agn:.4},
    "tau_v": {tau_v:.4},
    "inclination_deg": {inc:.2},
}}


def write_photometry_csv(path: Path) -> Path:
    with path.open("w", newline="", encoding="utf-8") as fh:
        writer = csv.writer(fh)
        writer.writerow(["band", "wavelength_um", "flux_uJy", "err_uJy"])
        for row in PHOTOMETRY:
            writer.writerow(row)
    return path


def run_reproduction(output_dir: Path = Path(".")) -> dict:
    phot_csv = write_photometry_csv(output_dir / "smart_photometry.csv")
    payload = {{
        "preset_id": PRESET_ID,
        "redshift": REDSHIFT,
        "n_walkers": MCMC_WALKERS,
        "n_steps": MCMC_STEPS,
        "seed": SEED,
        "initial_params": BEST_FIT,
        "photometry": [
            {{"band": b, "wavelength_um": lam, "flux_ujy": f, "err_ujy": e}}
            for (b, lam, f, e) in PHOTOMETRY
        ],
    }}

    # 1. Try native ch-var/SMART package if installed locally
    for mod_name in ("SMART", "smart"):
        try:
            smart_mod = __import__(mod_name)
            runner = getattr(smart_mod, "run_mcmc", None) or getattr(smart_mod, "fit_sed", None)
            if callable(runner):
                native_out = runner(
                    photometry_csv=str(phot_csv),
                    redshift=REDSHIFT,
                    n_walkers=MCMC_WALKERS,
                    n_steps=MCMC_STEPS,
                    seed=SEED,
                    initial_params=BEST_FIT,
                )
                result = {{"engine": f"native:{{mod_name}}", "config": payload, "result": native_out}}
                out_path = output_dir / "smart_fit_result.json"
                out_path.write_text(json.dumps(result, indent=2, default=str), encoding="utf-8")
                return result
        except Exception:
            pass

    # 2. Reproduce via local HaloSight Dual-Engine server if running
    try:
        from cgs_client import CgsClient
        client = CgsClient("http://127.0.0.1:8790")
        api_res = client.run_smart(**payload)
        result = {{"engine": "halosight-native-rust", "config": payload, "result": api_res}}
        out_path = output_dir / "smart_fit_result.json"
        out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
        return result
    except Exception:
        pass

    # 3. Offline reproducible summary with exported photometry CSV + MAP parameters
    lam_um = np.array([row[1] for row in PHOTOMETRY], dtype=float)
    flux_ujy = np.array([row[2] for row in PHOTOMETRY], dtype=float)
    err_ujy = np.array([row[3] for row in PHOTOMETRY], dtype=float)
    result = {{
        "engine": "offline-reference",
        "photometry_csv": str(phot_csv),
        "n_bands": int(len(PHOTOMETRY)),
        "wavelength_range_um": [float(lam_um.min()), float(lam_um.max())],
        "median_snr": float(np.median(flux_ujy / np.maximum(err_ujy, 1e-9))),
        "config": payload,
        "best_fit": BEST_FIT,
    }}
    out_path = output_dir / "smart_fit_result.json"
    out_path.write_text(json.dumps(result, indent=2), encoding="utf-8")
    return result


if __name__ == "__main__":
    summary = run_reproduction()
    print(f"SMART reproduction complete (engine={{summary['engine']}}) -> smart_fit_result.json")
    print("Best-fit parameters:", json.dumps(BEST_FIT))
"#,
        preset = req.preset_id,
        z = req.redshift,
        rows = rows,
        n_walkers = req.n_walkers,
        n_steps = req.n_steps,
        seed = req.seed,
        m_star = best.log10_m_star,
        sfr = best.log10_sfr,
        f_agn = best.f_agn,
        tau_v = best.tau_v,
        inc = best.inclination_deg,
    )
}

pub fn smart_bibtex() -> &'static str {
    r#"@article{Varnava2024SMART,
  author  = {Varnava, Charalambia and Efstathiou, Andreas},
  title   = {SMART: spectral energy distributions Markov chain analysis with radiative transfer models},
  journal = {Monthly Notices of the Royal Astronomical Society},
  year    = {2024},
  volume  = {531},
  pages   = {2304--2329},
  doi     = {10.1093/mnras/stae1141}
}

@article{Efstathiou2022CYGNUS,
  author  = {Efstathiou, Andreas and Farrah, Duncan and Afonso, Jos{\'e} and Clements, David L. and Gonz{\'a}lez-Alfonso, Eduardo and Lacy, Mark and Oliver, Seb and Lonsdale, Carol and Pitchford, Lura K. and Rowan-Robinson, Michael},
  title   = {A new look at local ultraluminous infrared galaxies: the atlas and radiative transfer models of their complex physics},
  journal = {Monthly Notices of the Royal Astronomical Society},
  year    = {2022},
  volume  = {512},
  pages   = {5183--5213},
  doi     = {10.1093/mnras/stab3642}
}"#
}

// ---------------------------------------------------------------------------
// Bounded, Cached Local Python Bridge Probe (via subprocess_probe)
// ---------------------------------------------------------------------------

fn resolve_default_python_candidates() -> Vec<String> {
    if let Ok(explicit) = std::env::var("CGS_PYTHON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return vec![trimmed.to_string()];
        }
    }
    for env_var in ["CGS_PYTHON_ENV", "VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(prefix) = std::env::var(env_var) {
            let trimmed = prefix.trim();
            if !trimmed.is_empty() {
                let p = std::path::Path::new(trimmed);
                let candidate = if p.is_file() {
                    p.to_path_buf()
                } else {
                    #[cfg(windows)]
                    let bin = p.join("Scripts").join("python.exe");
                    #[cfg(not(windows))]
                    let bin = p.join("bin").join("python");
                    bin
                };
                if candidate.is_file() {
                    return vec![candidate.to_string_lossy().into_owned()];
                }
            }
        }
    }
    vec!["python3".to_string(), "python".to_string()]
}

pub fn detect_local_smart_bridge() -> SmartBridgeStatus {
    detect_local_smart_bridge_for_python(None, false)
}

pub fn detect_local_smart_bridge_for_python(
    python_override: Option<&str>,
    refresh: bool,
) -> SmartBridgeStatus {
    let candidates: Vec<String> = match python_override.map(str::trim).filter(|s| !s.is_empty()) {
        Some(py) => vec![py.to_string()],
        None => resolve_default_python_candidates(),
    };
    let cache_key = candidates.join("|");
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(std::collections::HashMap::new()));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < BRIDGE_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let status = probe_local_smart_bridge_uncached(&candidates);
    if let Ok(mut guard) = cache.lock() {
        if guard.len() >= 16 && !guard.contains_key(&cache_key) {
            guard.clear();
        }
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

fn probe_local_smart_bridge_uncached(candidates: &[String]) -> SmartBridgeStatus {
    let probe_code = r#"import json
out = {"smart": False, "emcee": False, "astropy": False, "version": None}
for mod in ("SMART", "smart"):
    try:
        m = __import__(mod)
        out["smart"] = True
        out["version"] = getattr(m, "__version__", "installed")
        break
    except Exception:
        pass
try:
    __import__("emcee")
    out["emcee"] = True
except Exception:
    pass
try:
    __import__("astropy")
    out["astropy"] = True
except Exception:
    pass
print(json.dumps(out))
"#;

    let mut smart_installed = false;
    let mut emcee_installed = false;
    let mut astropy_installed = false;
    let mut smart_version: Option<String> = None;

    for py in candidates {
        let mut cmd = Command::new(py);
        cmd.args(["-c", probe_code]);
        if let Ok(out) = run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            DEFAULT_PROBE_MAX_STDOUT_BYTES,
            DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if out.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    smart_installed = val["smart"].as_bool().unwrap_or(false);
                    emcee_installed = val["emcee"].as_bool().unwrap_or(false);
                    astropy_installed = val["astropy"].as_bool().unwrap_or(false);
                    smart_version = val["version"].as_str().map(ToString::to_string);
                    break;
                }
            }
        }
    }

    let python_bridge_available = smart_installed;
    let probe_note = if python_bridge_available {
        "Local Python SMART detected; native Rust RT-SED MCMC engine active with optional Python bridge.".to_string()
    } else {
        "Native Rust SMART RT-SED + Ensemble MCMC engine ready (local Python SMART optional).".to_string()
    };

    SmartBridgeStatus {
        toolkit_id: "smart".to_string(),
        native_available: true,
        native_engine: "HaloSight Pure-Rust RT-SED + Goodman-Weare Ensemble MCMC".to_string(),
        python_bridge_available,
        smart_installed,
        emcee_installed,
        astropy_installed,
        smart_version,
        install_command: "No pip package: install SMART from https://github.com/ch-var/SMART (not distributed on PyPI) with emcee and astropy"
            .to_string(),
        probe_note,
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn smart_presets_all_run_cleanly_with_finite_outputs() {
        for preset in smart_presets() {
            let res = run_smart_toolkit(&preset.request)
                .unwrap_or_else(|e| panic!("preset '{}' failed: {e}", preset.id));
            assert_eq!(res.toolkit_id, "smart");
            assert_eq!(res.preset_id, preset.id);
            assert_eq!(res.posteriors.len(), 5);
            assert!(!res.photometry.is_empty());
            assert_eq!(res.sed_curve.len(), N_SED_GRID);
            assert!(res.diagnostics.chi2.is_finite() && res.diagnostics.chi2 >= 0.0);
            assert!(res.diagnostics.reduced_chi2.is_finite());
            assert!(res.diagnostics.acceptance_rate > 0.05);
            assert!(res.diagnostics.luminosity_distance_mpc > 0.0);

            for p in &res.posteriors {
                assert!(p.p16 <= p.p50 && p.p50 <= p.p84);
                assert!(p.best_fit.is_finite() && p.mean.is_finite() && p.std.is_finite());
            }
            for pt in &res.sed_curve {
                assert!(pt.total_ujy.is_finite() && pt.total_ujy > 0.0);
                assert!(pt.starburst_ujy.is_finite());
                assert!(pt.agn_torus_ujy.is_finite());
                assert!(pt.cirrus_host_ujy.is_finite());
            }
        }
    }

    #[test]
    fn smart_mcmc_recovers_synthetic_parameters_deterministically() {
        let req = SmartToolkitRequest {
            preset_id: "ceers_obscured_agn".to_string(),
            redshift: 2.4,
            initial_params: SmartModelParams {
                log10_m_star: 10.6,
                log10_sfr: 2.0,
                f_agn: 0.40,
                tau_v: 5.0,
                inclination_deg: 70.0,
            },
            photometry: Vec::new(),
            snr_synth: 20.0,
            n_walkers: 16,
            n_steps: 300,
            burn_in_frac: 0.35,
            seed: 12345,
        };
        let r1 = run_smart_toolkit(&req).expect("first run");
        let r2 = run_smart_toolkit(&req).expect("second run");
        assert_eq!(r1.best_fit.log10_m_star, r2.best_fit.log10_m_star);
        assert_eq!(r1.diagnostics.chi2, r2.diagnostics.chi2);
        assert!(
            (r1.best_fit.log10_sfr - 2.0).abs() < 0.6,
            "expected recovered log10_sfr near 2.0, got {}",
            r1.best_fit.log10_sfr
        );
        assert!(
            r1.diagnostics.reduced_chi2 < 4.5,
            "expected reasonable reduced chi2, got {}",
            r1.diagnostics.reduced_chi2
        );
    }

    #[test]
    fn smart_custom_photometry_and_validation_reject_invalid_inputs() {
        let valid_custom = SmartToolkitRequest {
            preset_id: "custom_jwst".to_string(),
            redshift: 3.1,
            photometry: vec![
                SmartPhotometryInput {
                    band: "F150W".to_string(),
                    flux_ujy: 1.2,
                    err_ujy: 0.12,
                    wavelength_um: None,
                    instrument: None,
                },
                SmartPhotometryInput {
                    band: "F277W".to_string(),
                    flux_ujy: 3.8,
                    err_ujy: 0.35,
                    wavelength_um: None,
                    instrument: None,
                },
                SmartPhotometryInput {
                    band: "F444W".to_string(),
                    flux_ujy: 8.4,
                    err_ujy: 0.70,
                    wavelength_um: None,
                    instrument: None,
                },
                SmartPhotometryInput {
                    band: "F1500W".to_string(),
                    flux_ujy: 45.0,
                    err_ujy: 4.5,
                    wavelength_um: None,
                    instrument: None,
                },
                SmartPhotometryInput {
                    band: "ALMA_B7".to_string(),
                    flux_ujy: 950.0,
                    err_ujy: 95.0,
                    wavelength_um: None,
                    instrument: None,
                },
                SmartPhotometryInput {
                    band: "CUSTOM_3MM".to_string(),
                    flux_ujy: 120.0,
                    err_ujy: 20.0,
                    wavelength_um: Some(3000.0),
                    instrument: Some("NOEMA".to_string()),
                },
            ],
            ..Default::default()
        };
        let res = run_smart_toolkit(&valid_custom).expect("custom photometry should succeed");
        assert!(!res.synthetic_photometry_used);
        assert_eq!(res.photometry.len(), 6);

        // Reject out-of-range redshift, NaN, odd walker count, unsafe preset_id, bad flux
        let bad_z = SmartToolkitRequest {
            redshift: 18.0,
            ..Default::default()
        };
        assert!(run_smart_toolkit(&bad_z).is_err());

        let mut bad_nan = SmartToolkitRequest::default();
        bad_nan.initial_params.tau_v = f64::NAN;
        assert!(run_smart_toolkit(&bad_nan).is_err());

        let bad_walkers = SmartToolkitRequest {
            n_walkers: 15,
            ..Default::default()
        };
        assert!(run_smart_toolkit(&bad_walkers).is_err());

        let bad_preset = SmartToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_smart_toolkit(&bad_preset).is_err());

        let bad_band = SmartToolkitRequest {
            photometry: vec![SmartPhotometryInput {
                band: "UNKNOWN_BAND".to_string(),
                flux_ujy: 1.0,
                err_ujy: 0.1,
                wavelength_um: None,
                instrument: None,
            }],
            ..Default::default()
        };
        assert!(run_smart_toolkit(&bad_band).is_err());

        // Reject underdetermined custom photometry (<= 5 bands -> dof <= 0)
        let underdetermined = SmartToolkitRequest {
            photometry: valid_custom.photometry[..5].to_vec(),
            ..Default::default()
        };
        let err_under = run_smart_toolkit(&underdetermined).unwrap_err();
        assert!(
            err_under.contains("at least 6 bands"),
            "unexpected error for underdetermined photometry: {err_under}"
        );

        // Reject tiny uncertainties that would overflow chi-square to infinity
        let mut tiny_err = valid_custom.clone();
        tiny_err.photometry[0].err_ujy = 1.0e-300;
        let err_tiny = run_smart_toolkit(&tiny_err).unwrap_err();
        assert!(
            err_tiny.contains("err_ujy"),
            "unexpected error for tiny uncertainty: {err_tiny}"
        );

        // Verify generated run_smart.py writes photometry & results
        assert!(res.run_smart_py.contains("write_photometry_csv"));
        assert!(res.run_smart_py.contains("smart_fit_result.json"));
        assert!(res.run_smart_py.contains("run_reproduction"));
    }

    #[test]
    fn smart_bridge_status_is_native_ready() {
        let st = detect_local_smart_bridge();
        assert_eq!(st.toolkit_id, "smart");
        assert!(st.native_available);
        assert!(st.install_command.contains("SMART"));
    }

    #[test]
    fn prepared_rt_sed_matches_direct_reference_within_tolerance() {
        // Direct unfactored reference formula for evaluate_rt_sed_components_ujy
        let reference_eval = |lambda_rest_um: f64, z: f64, dl_mpc: f64, p: &SmartModelParams| {
            let l = lambda_rest_um.max(0.08);
            let m_star = 10.0_f64.powf(p.log10_m_star);
            let sfr = 10.0_f64.powf(p.log10_sfr);
            let f_agn = p.f_agn.clamp(0.0, 0.98);
            let tau_v = p.tau_v.clamp(0.05, 25.0);
            let inc_rad = p.inclination_deg.clamp(0.0, 90.0).to_radians();
            let sin_i = inc_rad.sin();
            let cos_i = inc_rad.cos();
            let igm = igm_transmission(l, z);
            let k_l = dust_k_lambda(l);
            let l_sb_bol = 1.0e10 * sfr;
            let balmer_sb = if l < 0.365 { 0.72 } else { 1.0 };
            let sb_uv = balmer_sb
                * (l / 0.25).powf(0.35)
                * (-((l / 1.4).powf(2.2))).exp()
                * (-0.52 * tau_v * k_l).exp()
                * igm;
            let dust_reproc_frac = (1.0 - (-0.55 * tau_v).exp()).clamp(0.08, 0.99);
            let t_sb_raw =
                36.0 + 12.0 * (1.0 + z).powf(0.18).min(1.6) + 2.5 * (tau_v / 10.0).min(1.5);
            let t_sb = dust_temp_with_cmb_floor(t_sb_raw, z, 1.8);
            let sb_fir = 0.85 * normalized_modified_blackbody_nu(l, t_sb, 1.80)
                + 0.12 * normalized_modified_blackbody_nu(l, 115.0, 1.50);
            let sb_sil_abs = (-0.18 * tau_v * (-0.5 * ((l - 9.7) / 1.25).powi(2)).exp()).exp();
            let sb_pah = (0.03 / PAH_INTEGRAL_NORM) * pah_emission_template(l) * sb_sil_abs;
            let sb_shape = (1.0 - 0.75 * dust_reproc_frac) * 0.18 * sb_uv
                + dust_reproc_frac * (sb_fir * sb_sil_abs + sb_pah);
            let l_host_bol = 1.4 * m_star;
            let l_agn_bol = (l_sb_bol + l_host_bol) * (f_agn / (1.0 - f_agn).max(0.02));
            let torus_tau_los = tau_v * (0.25 + 2.1 * sin_i.powf(2.2));
            let agn_disk = (l / 0.25).powf(0.45)
                * (-((l / 1.8).powf(1.8))).exp()
                * (-0.65 * torus_tau_los * k_l).exp()
                * igm;
            let agn_hot = (0.35 + 0.65 * cos_i)
                * 0.25
                * normalized_modified_blackbody_nu(l, 1050.0, 0.2);
            let agn_warm = 0.30 * normalized_modified_blackbody_nu(l, 310.0, 0.6);
            let agn_cool = 0.45 * normalized_modified_blackbody_nu(l, 110.0, 1.2);
            let sil_profile = (-0.5 * ((l - 9.7) / 1.30).powi(2)).exp();
            let agn_sil_factor = if cos_i > 0.55 {
                1.0 + 0.35 * (cos_i - 0.55) * sil_profile
            } else {
                (-0.35 * torus_tau_los.min(18.0) * (0.55 - cos_i) * sil_profile).exp()
            };
            let agn_shape = 0.14 * agn_disk + (agn_hot + agn_warm + agn_cool) * agn_sil_factor;
            let break_4000 = if l < 0.40 { 0.22 } else { 1.0 };
            let host_tau_eff = 0.22 * tau_v * (0.6 + 0.4 * sin_i);
            let host_dust_frac = (-(-host_tau_eff).exp_m1()).clamp(0.0, 1.0);
            let host_stellar = break_4000
                * (l / 1.6).powf(1.35)
                * (-1.15 * (l / 1.6)).exp()
                * (-host_tau_eff * k_l).exp()
                * igm;
            let t_cir_raw = 21.0 + 4.5 * (1.0 + z).powf(0.15).min(1.5);
            let t_cir = dust_temp_with_cmb_floor(t_cir_raw, z, 2.0);
            let host_cirrus = 0.95 * normalized_modified_blackbody_nu(l, t_cir, 2.0)
                + (0.05 / PAH_INTEGRAL_NORM) * pah_emission_template(l);
            let cirrus_shape = 0.42 * host_stellar + host_dust_frac * host_cirrus;
            let norm_scale = sed_norm_scale(z, dl_mpc);
            let sb_ujy = (l_sb_bol * norm_scale * sb_shape).clamp(1.0e-9, 1.0e12);
            let agn_ujy = (l_agn_bol * norm_scale * agn_shape).clamp(0.0, 1.0e12);
            let cir_ujy = (l_host_bol * norm_scale * cirrus_shape).clamp(1.0e-9, 1.0e12);
            let tot_ujy = (sb_ujy + agn_ujy + cir_ujy).clamp(1.0e-9, 1.0e12);
            (tot_ujy, sb_ujy, agn_ujy, cir_ujy)
        };

        let test_lambdas = [0.09, 0.11, 0.25, 0.55, 1.6, 3.3, 7.7, 9.7, 18.0, 100.0, 870.0];
        for preset in smart_presets() {
            let z = preset.request.redshift;
            let dl_mpc = luminosity_distance_mpc(z);
            let p = &preset.request.initial_params;
            for &lam in &test_lambdas {
                let opt = evaluate_rt_sed_components_ujy(lam, z, dl_mpc, p);
                let r = reference_eval(lam, z, dl_mpc, p);
                for (a, b) in [
                    (opt.0, r.0),
                    (opt.1, r.1),
                    (opt.2, r.2),
                    (opt.3, r.3),
                ] {
                    let tol = 1e-11 * b.abs().max(1.0);
                    assert!(
                        (a - b).abs() <= tol,
                        "SMART parity mismatch for {} at lam={lam}: opt={a}, ref={b}",
                        preset.id
                    );
                }
            }
        }
    }

    #[test]
    fn wave79e_cmb_floor_prevents_sub_cmb_dust_at_high_z() {
        // da Cunha et al. (2013): dust cannot cool below T_CMB(z) = 2.7255 * (1 + z) K
        for &z in &[9.5_f64, 11.4, 15.0] {
            let t_cmb = 2.7255 * (1.0 + z);
            let t_cir_raw = 21.0 + 4.5 * (1.0 + z).powf(0.15).min(1.5);
            let t_cir = dust_temp_with_cmb_floor(t_cir_raw, z, 2.0);
            assert!(
                t_cir > t_cmb,
                "at z={z}, cirrus T_dust ({t_cir:.2} K) must exceed T_CMB ({t_cmb:.2} K)"
            );
        }
        assert!((dust_temp_with_cmb_floor(25.0, 0.0, 2.0) - 25.0).abs() < 1e-12);
    }

    #[test]
    fn wave79e_normalized_mbb_conserves_unit_bolometric_integral_and_tau_energy_balance() {
        // Verify int_0^inf normalized_modified_blackbody_nu(nu; T, beta) d(nu / nu_ref) == 1
        // independent of T and beta.
        let n = 4000usize;
        let lmin = 0.5_f64.ln();
        let lmax = 20_000.0_f64.ln();
        let dl = (lmax - lmin) / (n as f64);
        for &(t_k, beta) in &[(25.0, 2.0), (45.0, 1.8), (110.0, 1.2), (310.0, 0.6)] {
            let mut integral = 0.0;
            for i in 0..=n {
                let lam = (lmin + (i as f64) * dl).exp();
                let w = if i == 0 || i == n { 0.5 } else { 1.0 };
                // d(nu / nu_ref) = (30 / lam) d(ln lam)
                integral += w * normalized_modified_blackbody_nu(lam, t_k, beta) * (30.0 / lam) * dl;
            }
            assert!(
                (integral - 1.0).abs() < 2.0e-3,
                "normalized MBB integral at T={t_k} K, beta={beta} should be 1.0, got {integral:.6}"
            );
        }

        // Verify host cirrus FIR emission increases monotonically with tau_v (dust energy balance)
        let p_low = SmartModelParams {
            tau_v: 0.05,
            inclination_deg: 0.0,
            ..Default::default()
        };
        let p_high = SmartModelParams {
            tau_v: 5.0,
            ..p_low
        };
        let dl_mpc = luminosity_distance_mpc(0.5);
        let cir_low = evaluate_rt_sed_components_ujy(100.0, 0.5, dl_mpc, &p_low).3;
        let cir_high = evaluate_rt_sed_components_ujy(100.0, 0.5, dl_mpc, &p_high).3;
        assert!(
            cir_high > cir_low * 10.0,
            "host cirrus 100 um flux should scale with absorbed fraction 1 - exp(-host_tau_eff): low={cir_low}, high={cir_high}"
        );
        // Check low-tau_v (0.05, face-on) uses exact ~0.66% absorbed fraction without a 2% floor
        let p_mid = SmartModelParams {
            tau_v: 0.2,
            ..p_low
        };
        let cir_mid = evaluate_rt_sed_components_ujy(100.0, 0.5, dl_mpc, &p_mid).3;
        let ratio_mid_low = cir_mid / cir_low;
        assert!(
            ratio_mid_low > 3.5,
            "cirrus flux at tau_v=0.2 vs 0.05 (face-on) should scale ~4x without floor clamp, got ratio={ratio_mid_low:.3}"
        );
    }

    #[test]
    fn wave79e_madau95_igm_uses_absorber_redshift_z_abs() {
        // Madau (1995, Eqs. 15-16): between Ly-beta (0.1026 um) and Ly-alpha (0.1216 um),
        // shorter rest wavelengths probe lower absorber redshifts z_abs, giving higher transmission.
        let z = 4.0;
        let t_105 = igm_transmission(0.105, z);
        let t_118 = igm_transmission(0.118, z);
        let z_abs_105 = (0.105 / 0.1216) * (1.0 + z) - 1.0;
        let expected_105 = (-0.0036 * (1.0 + z_abs_105).powf(3.46)).exp();
        assert!((t_105 - expected_105).abs() < 1e-12);
        assert!(
            t_105 > t_118,
            "Madau (1995) Ly-alpha forest must not be flat: T(0.105)={t_105} should exceed T(0.118)={t_118}"
        );
    }

    #[test]
    fn wave79e_public_helpers_guard_non_finite_and_zero_dl() {
        assert_eq!(luminosity_distance_mpc(f64::INFINITY), 0.0);
        assert_eq!(luminosity_distance_mpc(f64::NAN), 0.0);
        let p = SmartModelParams {
            f_agn: 0.0,
            ..Default::default()
        };
        let (tot, sb, agn, cir) = evaluate_rt_sed_components_ujy(10.0, 0.0, 0.0, &p);
        assert!(tot.is_finite() && sb.is_finite() && agn.is_finite() && cir.is_finite());
        let nan_out = evaluate_rt_sed_components_ujy(f64::NAN, 1.0, 100.0, &p);
        assert_eq!(nan_out, (0.0, 0.0, 0.0, 0.0));
    }

    #[test]
    fn test_smart_toolkit_perf_batch46_golden_parity() {
        // Verify PreparedRedshiftContext + hoisted MBB normalization matches direct reference
        // across UV, optical, mid-IR silicate/PAH, and sub-mm wavelengths to <= 1e-12 rel err.
        let z = 2.35;
        let dl_mpc = luminosity_distance_mpc(z);
        let p = SmartModelParams {
            log10_m_star: 10.72,
            log10_sfr: 2.15,
            f_agn: 0.34,
            tau_v: 6.8,
            inclination_deg: 64.0,
        };
        let wavelengths = [0.11, 0.25, 0.55, 1.6, 6.22, 9.7, 18.0, 100.0, 500.0];

        let ref_eval = |lam: f64| -> (f64, f64, f64, f64) {
            let l = lam.max(0.08);
            let l_mbb = l.max(0.5);
            let igm = igm_transmission(l, z);
            let k_l = dust_k_lambda(l);
            let t_cir_raw = 21.0 + 4.5 * (1.0 + z).powf(0.15).min(1.5);
            let t_cir = dust_temp_with_cmb_floor(t_cir_raw, z, 2.0);
            let z_sb_term = 12.0 * (1.0 + z).powf(0.18).min(1.6);
            let norm_scale = sed_norm_scale(z, dl_mpc);

            let m_star = 10.0_f64.powf(p.log10_m_star);
            let sfr = 10.0_f64.powf(p.log10_sfr);
            let f_agn = p.f_agn.clamp(0.0, 0.98);
            let tau_v = p.tau_v.clamp(0.05, 25.0);
            let inc = p.inclination_deg.clamp(0.0, 90.0).to_radians();
            let sin_i = inc.sin();
            let cos_i = inc.cos();
            let l_sb = 1.0e10 * sfr;
            let l_host = 1.4 * m_star;
            let l_agn = (l_sb + l_host) * (f_agn / (1.0 - f_agn).max(0.02));
            let dust_reproc = (1.0 - (-0.55 * tau_v).exp()).clamp(0.08, 0.99);
            let t_sb = dust_temp_with_cmb_floor(36.0 + z_sb_term + 2.5 * (tau_v / 10.0).min(1.5), z, 1.8);
            let torus_tau = tau_v * (0.25 + 2.1 * sin_i.powf(2.2));
            let host_tau = 0.22 * tau_v * (0.6 + 0.4 * sin_i);
            let host_dust = (-(-host_tau).exp_m1()).clamp(0.0, 1.0);

            let balmer_sb = if l < 0.365 { 0.72 } else { 1.0 };
            let sb_uv = balmer_sb * (l / 0.25).powf(0.35) * (-((l / 1.4).powf(2.2))).exp() * igm * (-0.52 * tau_v * k_l).exp();
            let sb_fir = 0.85 * normalized_modified_blackbody_nu(l_mbb, t_sb, 1.8)
                + 0.12 * normalized_modified_blackbody_nu(l, 115.0, 1.50);
            let sb_sil = (-0.18 * tau_v * (-0.5 * ((l - 9.7) / 1.25).powi(2)).exp()).exp();
            let pah = pah_emission_template(l);
            let sb_shape = (1.0 - 0.75 * dust_reproc) * 0.18 * sb_uv
                + dust_reproc * (sb_fir * sb_sil + (0.03 / PAH_INTEGRAL_NORM) * pah * sb_sil);

            let agn_disk = (l / 0.25).powf(0.45) * (-((l / 1.8).powf(1.8))).exp() * igm * (-0.65 * torus_tau * k_l).exp();
            let agn_hot = (0.35 + 0.65 * cos_i) * 0.25 * normalized_modified_blackbody_nu(l, 1050.0, 0.2);
            let agn_wc = 0.30 * normalized_modified_blackbody_nu(l, 310.0, 0.6)
                + 0.45 * normalized_modified_blackbody_nu(l, 110.0, 1.2);
            let sil_p = (-0.5 * ((l - 9.7) / 1.30).powi(2)).exp();
            let agn_sil = if cos_i > 0.55 {
                1.0 + 0.35 * (cos_i - 0.55) * sil_p
            } else {
                (-0.35 * torus_tau.min(18.0) * (0.55 - cos_i) * sil_p).exp()
            };
            let agn_shape = 0.14 * agn_disk + (agn_hot + agn_wc) * agn_sil;

            let break_4000 = if l < 0.40 { 0.22 } else { 1.0 };
            let host_st = break_4000 * (l / 1.6).powf(1.35) * (-1.15 * (l / 1.6)).exp() * igm * (-host_tau * k_l).exp();
            let host_cir = 0.95 * normalized_modified_blackbody_nu(l, t_cir, 2.0) + (0.05 / PAH_INTEGRAL_NORM) * pah;
            let cir_shape = 0.42 * host_st + host_dust * host_cir;

            let sb_u = (l_sb * norm_scale * sb_shape).clamp(1.0e-9, 1.0e12);
            let agn_u = (l_agn * norm_scale * agn_shape).clamp(0.0, 1.0e12);
            let cir_u = (l_host * norm_scale * cir_shape).clamp(1.0e-9, 1.0e12);
            let tot_u = (sb_u + agn_u + cir_u).clamp(1.0e-9, 1.0e12);
            (tot_u, sb_u, agn_u, cir_u)
        };

        for &lam in &wavelengths {
            let opt = evaluate_rt_sed_components_ujy(lam, z, dl_mpc, &p);
            let ref_v = ref_eval(lam);
            for (o, r) in [(opt.0, ref_v.0), (opt.1, ref_v.1), (opt.2, ref_v.2), (opt.3, ref_v.3)] {
                let rel = (o - r).abs() / r.abs().max(1.0e-12);
                assert!(
                    rel <= 1.0e-12,
                    "SMART SED parity mismatch at lam={lam} um: opt={o}, ref={r}, rel={rel:.3e}"
                );
            }
        }
    }

    #[test]
    fn pah_integral_norm_matches_numerical_integration() {
        let n = 20_000usize;
        let ln_min = 2.5_f64.ln();
        let ln_max = 22.0_f64.ln();
        let d_ln = (ln_max - ln_min) / (n as f64);
        let mut integral = 0.0;
        for i in 0..n {
            let l0 = (ln_min + (i as f64) * d_ln).exp();
            let l1 = (ln_min + ((i + 1) as f64) * d_ln).exp();
            let f0 = pah_emission_template(l0) * (30.0 / l0);
            let f1 = pah_emission_template(l1) * (30.0 / l1);
            integral += 0.5 * (f0 + f1) * d_ln;
        }
        let rel = (integral - PAH_INTEGRAL_NORM).abs() / integral;
        assert!(
            rel < 1.0e-4,
            "PAH_INTEGRAL_NORM ({PAH_INTEGRAL_NORM}) differs from numerical integral ({integral:.6}) by {:.4}%",
            rel * 100.0
        );
    }

    #[test]
    fn local_ulirg_arp220_sed_curve_covers_alma_bands() {
        let preset = smart_presets()
            .into_iter()
            .find(|p| p.id == "local_ulirg_arp220")
            .expect("local_ulirg_arp220 preset");
        let res = run_smart_toolkit(&preset.request).expect("local_ulirg_arp220 run");
        let max_obs_um = res
            .sed_curve
            .iter()
            .map(|pt| pt.wavelength_obs_um)
            .fold(0.0_f64, f64::max);
        assert!(
            max_obs_um >= 2000.0,
            "Expected Arp 220 sed_curve to reach ALMA_B4 (2000 um), got {max_obs_um}"
        );
    }

    #[test]
    fn validate_request_rejects_out_of_range_and_control_char_inputs() {
        let base = SmartToolkitRequest::default();

        let mut bad_mstar = base.clone();
        bad_mstar.initial_params.log10_m_star = 15.0;
        assert!(validate_request(&bad_mstar).is_err());

        let mut bad_sfr = base.clone();
        bad_sfr.initial_params.log10_sfr = -5.0;
        assert!(validate_request(&bad_sfr).is_err());

        let mut bad_fagn = base.clone();
        bad_fagn.initial_params.f_agn = 0.995;
        assert!(validate_request(&bad_fagn).is_err());

        let mut bad_inc = base.clone();
        bad_inc.initial_params.inclination_deg = 95.0;
        assert!(validate_request(&bad_inc).is_err());

        let mut bad_snr = base.clone();
        bad_snr.snr_synth = 1.0;
        assert!(validate_request(&bad_snr).is_err());

        let mut bad_burn = base.clone();
        bad_burn.burn_in_frac = 0.8;
        assert!(validate_request(&bad_burn).is_err());

        let mut bad_steps = base.clone();
        bad_steps.n_steps = 50;
        assert!(validate_request(&bad_steps).is_err());

        let mut too_many = base.clone();
        too_many.photometry = (0..33)
            .map(|i| SmartPhotometryInput {
                band: format!("B{i}"),
                flux_ujy: 1.0,
                err_ujy: 0.1,
                wavelength_um: Some(1.0 + i as f64),
                instrument: None,
            })
            .collect();
        assert!(validate_request(&too_many).is_err());

        let mut bad_band = base.clone();
        bad_band.photometry = (0..6)
            .map(|i| SmartPhotometryInput {
                band: if i == 0 {
                    "F444W\nimport os".to_string()
                } else {
                    format!("B{i}")
                },
                flux_ujy: 1.0,
                err_ujy: 0.1,
                wavelength_um: Some(1.0 + i as f64),
                instrument: None,
            })
            .collect();
        assert!(validate_request(&bad_band).is_err());
    }

    #[test]
    fn generate_run_smart_py_parses_in_python_with_edge_case_bands() {
        let req = SmartToolkitRequest {
            n_walkers: 8,
            n_steps: 100,
            photometry: [
                ("F090W", 0.902),
                ("F150W", 1.501),
                ("F277W", 2.762),
                ("F444W", 4.421),
                ("F770W", 7.639),
                ("BAND \"quoted\" 'test'", 15.0),
            ]
            .iter()
            .map(|(b, w)| SmartPhotometryInput {
                band: (*b).to_string(),
                flux_ujy: 10.0,
                err_ujy: 1.0,
                wavelength_um: Some(*w),
                instrument: Some("Custom".to_string()),
            })
            .collect(),
            ..Default::default()
        };
        let res = run_smart_toolkit(&req).expect("smart run with quoted band");
        let py_check = Command::new("python3")
            .args([
                "-c",
                "import ast, sys; ast.parse(sys.stdin.read())",
            ])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn();
        if let Ok(mut child) = py_check {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                stdin.write_all(res.run_smart_py.as_bytes()).unwrap();
            }
            let out = child.wait_with_output().unwrap();
            assert!(
                out.status.success(),
                "run_smart.py failed Python ast.parse: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn detect_local_smart_bridge_for_python_respects_override_and_refresh() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!(
            "cgs-smart-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let fake_py = dir.join("fake_python.sh");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"smart\": true, \"emcee\": true, \"astropy\": true, \"version\": \"1.2.3\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let py_str = fake_py.to_string_lossy().into_owned();
        let st = detect_local_smart_bridge_for_python(Some(&py_str), true);
        assert!(st.smart_installed);
        assert!(st.python_bridge_available);
        assert!(st.emcee_installed);
        assert!(st.astropy_installed);
        assert_eq!(st.smart_version.as_deref(), Some("1.2.3"));
        assert!(st.install_command.contains("https://github.com/ch-var/SMART"));

        // Update fake script and verify refresh=true picks up new state immediately
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"smart\": false, \"emcee\": false, \"astropy\": true, \"version\": null}'\n",
        )
        .unwrap();
        let st_cached = detect_local_smart_bridge_for_python(Some(&py_str), false);
        assert!(st_cached.smart_installed, "expected cached result without refresh");
        let st_refreshed = detect_local_smart_bridge_for_python(Some(&py_str), true);
        assert!(!st_refreshed.smart_installed, "expected refreshed result with refresh=true");
        assert!(st_refreshed.astropy_installed);

        let _ = std::fs::remove_dir_all(&dir);
    }
}
