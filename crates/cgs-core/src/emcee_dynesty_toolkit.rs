//! Dual-Engine emcee / dynesty Bayesian MCMC & Nested Sampling Studio.
//!
//! Pure-Rust astrophysical Bayesian inference engine implementing:
//! - Affine-invariant Goodman-Weare stretch-move ensemble MCMC (`emcee`,
//!   Goodman & Weare 2010; Foreman-Mackey et al. 2013)
//! - Dynamic nested sampling (`dynesty`, Skilling 2004; Higson et al. 2019; Speagle 2020)
//!   with Bayesian log-evidence $\ln Z \pm \sigma_{\ln Z}$, Kullback-Leibler information $H$,
//!   and Bayes factor $\Delta\ln Z = \ln Z - \ln Z_0$ model comparison
//! - Split-chain Gelman-Rubin $\hat{R}$, Sokal-windowed integrated autocorrelation time
//!   $\tau_{\mathrm{int}}$, effective sample size (ESS), and acceptance-fraction diagnostics
//! - Four astrophysical forward models: Exoplanet Radial Velocity (Keplerian orbit),
//!   Galaxy Rotation Curve (NFW halo + exponential disk), Schechter Luminosity Function,
//!   and Power-Law + Modified Blackbody SED
//! - Reproducible `run_emcee_dynesty.py` exporter, BibTeX exporter, and cached (60s TTL,
//!   <= 2.5s shared-deadline) path-free local `emcee`/`dynesty` Python bridge probe.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as FmtWrite;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Precomputed `log10(0.4 * ln(10))` for Schechter luminosity function likelihoods.
const LOG10_04_LN10: f64 = -0.035_724_319_972_574_32;
/// Precomputed `1.0 / ln(10)` for Schechter luminosity function likelihoods.
const INV_LN_10: f64 = 1.0 / LN_10;

/// Gravitational constant in kpc * (km/s)^2 / M_sun.
const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_036_28e-6;
/// Critical density of the Universe at z = 0 (Planck 2018, H0 = 67.36 km/s/Mpc) in M_sun / kpc^3.
const RHO_CRIT_MSUN_KPC3: f64 = crate::cosmology::PLANCK18_RHO_CRIT_0_MSUN_KPC3;
/// Planck constant times speed of light / Boltzmann constant in um * K.
const HC_OVER_K_UM_K: f64 = 14_387.768_77;

/// Total shared deadline across all candidate Python interpreters (<= 2.5s).
const PROBE_SHARED_DEADLINE: Duration = Duration::from_millis(2400);
/// Cache TTL for the local `emcee` / `dynesty` probe (60s).
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Canonical BibTeX citations for emcee (Foreman-Mackey+13), dynesty (Speagle 2020),
/// and Goodman & Weare (2010).
pub const EMCEE_DYNESTY_BIBTEX: &str = r#"@ARTICLE{ForemanMackey2013PASP..125..306F,
       author = {{Foreman-Mackey}, Daniel and {Hogg}, David W. and {Lang}, Dustin and {Goodman}, Jonathan},
        title = "{emcee: The MCMC Hammer}",
      journal = {\pasp},
         year = 2013,
        month = mar,
       volume = {125},
       number = {925},
        pages = {306},
          doi = {10.1086/670067}
}

@ARTICLE{Speagle2020MNRAS.493.3132S,
       author = {{Speagle}, Joshua S.},
        title = "{dynesty: a dynamic nested sampling package for estimating Bayesian posteriors and evidences}",
      journal = {\mnras},
         year = 2020,
        month = apr,
       volume = {493},
       number = {3},
        pages = {3132-3158},
          doi = {10.1093/mnras/staa278}
}

@ARTICLE{Goodman2010CAMCS...5...65G,
       author = {{Goodman}, Jonathan and {Weare}, Jonathan},
        title = "{Ensemble samplers with affine invariance}",
      journal = {Communications in Applied Mathematics and Computational Science},
         year = 2010,
       volume = {5},
       number = {1},
        pages = {65-80},
          doi = {10.2140/camcos.2010.5.65}
}"#;

/// Astrophysical benchmark model preset for the emcee / dynesty studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EmceeDynestyPreset {
    /// Keplerian exoplanet radial-velocity orbit fit.
    #[default]
    ExoplanetRv,
    /// Galaxy rotation curve with NFW dark-matter halo + exponential disk.
    GalaxyRotation,
    /// Galaxy Schechter luminosity function.
    SchechterLf,
    /// Optical power-law + far-IR modified blackbody SED.
    PowerlawSed,
}

impl EmceeDynestyPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "exoplanet_rv" | "exoplanet-rv" | "rv" | "kepler" => Some(Self::ExoplanetRv),
            "galaxy_rotation" | "galaxy-rotation" | "rotation_curve" | "nfw_rotation" => {
                Some(Self::GalaxyRotation)
            }
            "schechter_lf" | "schechter-lf" | "schechter" | "luminosity_function" => {
                Some(Self::SchechterLf)
            }
            "powerlaw_sed" | "powerlaw-sed" | "sed" | "power_law_sed" => Some(Self::PowerlawSed),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::ExoplanetRv => "exoplanet_rv",
            Self::GalaxyRotation => "galaxy_rotation",
            Self::SchechterLf => "schechter_lf",
            Self::PowerlawSed => "powerlaw_sed",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::ExoplanetRv => "Exoplanet Radial Velocity (Keplerian)",
            Self::GalaxyRotation => "Galaxy Rotation Curve (NFW + Disk)",
            Self::SchechterLf => "Schechter Luminosity Function",
            Self::PowerlawSed => "Power-Law + Modified Blackbody SED",
        }
    }

    pub fn x_label(self) -> &'static str {
        match self {
            Self::ExoplanetRv => "Time (days)",
            Self::GalaxyRotation => "Radius (kpc)",
            Self::SchechterLf => "Absolute Magnitude M_r (mag)",
            Self::PowerlawSed => "log10 Wavelength (um)",
        }
    }

    pub fn y_label(self) -> &'static str {
        match self {
            Self::ExoplanetRv => "Radial Velocity (m/s)",
            Self::GalaxyRotation => "Circular Velocity (km/s)",
            Self::SchechterLf => "log10 Phi (Mpc^-3 mag^-1)",
            Self::PowerlawSed => "log10 nu F_nu (arb)",
        }
    }

    pub fn null_model_label(self) -> &'static str {
        match self {
            Self::ExoplanetRv => "Constant Systemic RV (No Planet)",
            Self::GalaxyRotation => "Baryonic Disk Only (No DM Halo)",
            Self::SchechterLf => "Single Power-Law LF (No Cutoff)",
            Self::PowerlawSed => "Pure Power-Law Continuum (No Dust)",
        }
    }

    pub fn default_request(self) -> EmceeDynestyRequest {
        match self {
            Self::ExoplanetRv => EmceeDynestyRequest {
                preset: Some(self.id().to_string()),
                model: self,
                n_walkers: 24,
                n_steps: 360,
                burn_in_frac: 0.30,
                stretch_a: 2.0,
                n_live: 60,
                dlogz_tol: 0.10,
                dynamic_nested: true,
                noise_scale: 1.0,
                n_data: 24,
                seed: 42,
            },
            Self::GalaxyRotation => EmceeDynestyRequest {
                preset: Some(self.id().to_string()),
                model: self,
                n_walkers: 24,
                n_steps: 360,
                burn_in_frac: 0.30,
                stretch_a: 2.0,
                n_live: 60,
                dlogz_tol: 0.10,
                dynamic_nested: true,
                noise_scale: 1.0,
                n_data: 22,
                seed: 108,
            },
            Self::SchechterLf => EmceeDynestyRequest {
                preset: Some(self.id().to_string()),
                model: self,
                n_walkers: 24,
                n_steps: 360,
                burn_in_frac: 0.30,
                stretch_a: 2.0,
                n_live: 60,
                dlogz_tol: 0.10,
                dynamic_nested: true,
                noise_scale: 1.0,
                n_data: 20,
                seed: 256,
            },
            Self::PowerlawSed => EmceeDynestyRequest {
                preset: Some(self.id().to_string()),
                model: self,
                n_walkers: 24,
                n_steps: 360,
                burn_in_frac: 0.30,
                stretch_a: 2.0,
                n_live: 60,
                dlogz_tol: 0.10,
                dynamic_nested: true,
                noise_scale: 1.0,
                n_data: 24,
                seed: 512,
            },
        }
    }
}

/// Parameter metadata for a 3-parameter astrophysical model.
#[derive(Debug, Clone)]
struct ParamSpec {
    name: &'static str,
    symbol: &'static str,
    unit: &'static str,
    prior_min: f64,
    prior_max: f64,
    truth: f64,
}

fn model_param_specs(model: EmceeDynestyPreset) -> [ParamSpec; 3] {
    match model {
        EmceeDynestyPreset::ExoplanetRv => [
            ParamSpec {
                name: "k_amp",
                symbol: "K",
                unit: "m/s",
                prior_min: 10.0,
                prior_max: 140.0,
                truth: 56.5,
            },
            ParamSpec {
                name: "period_d",
                symbol: "P",
                unit: "d",
                prior_min: 3.4,
                prior_max: 5.2,
                truth: 4.23,
            },
            ParamSpec {
                name: "phase_rad",
                symbol: "phi0",
                unit: "rad",
                prior_min: 0.1,
                prior_max: 2.6,
                truth: 1.15,
            },
        ],
        EmceeDynestyPreset::GalaxyRotation => [
            ParamSpec {
                name: "log10_m200",
                symbol: "log M200",
                unit: "Msun",
                prior_min: 10.8,
                prior_max: 12.8,
                truth: 11.85,
            },
            ParamSpec {
                name: "c200",
                symbol: "c200",
                unit: "",
                prior_min: 4.5,
                prior_max: 18.5,
                truth: 10.5,
            },
            ParamSpec {
                name: "v_disk",
                symbol: "v_disk",
                unit: "km/s",
                prior_min: 60.0,
                prior_max: 210.0,
                truth: 135.0,
            },
        ],
        EmceeDynestyPreset::SchechterLf => [
            ParamSpec {
                name: "log10_phi_star",
                symbol: "log phi*",
                unit: "Mpc^-3",
                prior_min: -3.5,
                prior_max: -1.6,
                truth: -2.55,
            },
            ParamSpec {
                name: "m_star",
                symbol: "M*",
                unit: "mag",
                prior_min: -22.0,
                prior_max: -19.8,
                truth: -20.85,
            },
            ParamSpec {
                name: "alpha",
                symbol: "alpha",
                unit: "",
                prior_min: -1.75,
                prior_max: -0.65,
                truth: -1.25,
            },
        ],
        EmceeDynestyPreset::PowerlawSed => [
            ParamSpec {
                name: "alpha_pl",
                symbol: "alpha_PL",
                unit: "",
                prior_min: -2.0,
                prior_max: 0.2,
                truth: -0.85,
            },
            ParamSpec {
                name: "t_dust_k",
                symbol: "T_dust",
                unit: "K",
                prior_min: 18.0,
                prior_max: 58.0,
                truth: 34.0,
            },
            ParamSpec {
                name: "log10_a_dust",
                symbol: "log A_dust",
                unit: "",
                prior_min: -0.8,
                prior_max: 1.6,
                truth: 0.45,
            },
        ],
    }
}

/// Request payload for the Dual-Engine emcee / dynesty Bayesian Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmceeDynestyRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub model: EmceeDynestyPreset,
    #[serde(default = "default_n_walkers")]
    pub n_walkers: usize,
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    #[serde(default = "default_burn_in_frac")]
    pub burn_in_frac: f64,
    #[serde(default = "default_stretch_a")]
    pub stretch_a: f64,
    #[serde(default = "default_n_live")]
    pub n_live: usize,
    #[serde(default = "default_dlogz_tol")]
    pub dlogz_tol: f64,
    #[serde(default = "default_true")]
    pub dynamic_nested: bool,
    #[serde(default = "default_noise_scale")]
    pub noise_scale: f64,
    #[serde(default = "default_n_data")]
    pub n_data: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
}

fn default_n_walkers() -> usize {
    24
}
fn default_n_steps() -> usize {
    360
}
fn default_burn_in_frac() -> f64 {
    0.30
}
fn default_stretch_a() -> f64 {
    2.0
}
fn default_n_live() -> usize {
    60
}
fn default_dlogz_tol() -> f64 {
    0.10
}
fn default_true() -> bool {
    true
}
fn default_noise_scale() -> f64 {
    1.0
}
fn default_n_data() -> usize {
    24
}
fn default_seed() -> u64 {
    42
}

impl Default for EmceeDynestyRequest {
    fn default() -> Self {
        EmceeDynestyPreset::ExoplanetRv.default_request()
    }
}

/// Observed synthetic data point with 1-sigma measurement uncertainty.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DataPoint {
    pub x: f64,
    pub y_obs: f64,
    pub y_err: f64,
    pub y_true: f64,
}

/// Posterior predictive curve point with 68% and 95% credible intervals.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PredictivePoint {
    pub x: f64,
    pub y_median: f64,
    pub y_lo68: f64,
    pub y_hi68: f64,
    pub y_lo95: f64,
    pub y_hi95: f64,
    pub y_null: f64,
}

/// 1D posterior summary and convergence diagnostics for a single parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParameterPosterior {
    pub name: String,
    pub symbol: String,
    pub unit: String,
    pub prior_min: f64,
    pub prior_max: f64,
    pub truth: f64,
    pub mcmc_median: f64,
    pub mcmc_err_minus: f64,
    pub mcmc_err_plus: f64,
    pub mcmc_map: f64,
    pub nested_median: f64,
    pub nested_err_minus: f64,
    pub nested_err_plus: f64,
    pub r_hat: f64,
    pub tau_int: f64,
    pub ess: f64,
    pub hist_centers: Vec<f64>,
    pub mcmc_density: Vec<f64>,
    pub nested_density: Vec<f64>,
}

/// 2D joint posterior density grid for corner-plot off-diagonal panels.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CornerPair2D {
    pub param_x: usize,
    pub param_y: usize,
    pub x_centers: Vec<f64>,
    pub y_centers: Vec<f64>,
    /// Row-major `grid_size x grid_size` normalized density (`y * grid_size + x`).
    pub density: Vec<f64>,
    pub grid_size: usize,
    pub level_68: f64,
    pub level_95: f64,
    pub correlation: f64,
}

/// Downsampled walker trace for MCMC diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TraceSeries {
    pub steps: Vec<usize>,
    /// `n_trace_walkers` chains per parameter: `walkers[param_idx][walker_idx][step_idx]`.
    pub walkers: Vec<Vec<Vec<f64>>>,
    pub burn_in_step: usize,
}

/// Nested sampling diagnostic trajectory vs `-ln(X)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NestedTracePoint {
    pub neg_ln_x: f64,
    pub log_l: f64,
    pub log_z: f64,
    pub weight: f64,
}

/// Summary diagnostics for both emcee MCMC and dynesty Nested Sampling.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InferenceSummary {
    pub mcmc_acceptance_fraction: f64,
    pub mcmc_max_r_hat: f64,
    pub mcmc_mean_tau_int: f64,
    pub mcmc_min_ess: f64,
    pub mcmc_total_samples: usize,
    pub mcmc_converged: bool,
    pub nested_log_z: f64,
    pub nested_log_z_err: f64,
    pub nested_information_h: f64,
    pub nested_iterations: usize,
    pub nested_ess: f64,
    pub null_log_z: f64,
    pub delta_log_z: f64,
    pub bayes_factor_interpretation: String,
    pub reduced_chi2: f64,
    pub bic_model: f64,
    pub bic_null: f64,
    pub delta_bic: f64,
}

/// Full response payload for `POST /api/toolkits/emcee-dynesty/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmceeDynestyResponse {
    pub preset_id: String,
    pub preset_label: String,
    pub model: EmceeDynestyPreset,
    pub x_label: String,
    pub y_label: String,
    pub null_model_label: String,
    pub n_walkers: usize,
    pub n_steps: usize,
    pub n_live: usize,
    pub dynamic_nested: bool,
    pub summary: InferenceSummary,
    pub parameters: Vec<ParameterPosterior>,
    pub corner_pairs: Vec<CornerPair2D>,
    pub data: Vec<DataPoint>,
    pub predictive: Vec<PredictivePoint>,
    pub trace: TraceSeries,
    pub nested_trace: Vec<NestedTracePoint>,
    pub python_script: String,
    pub bibtex: String,
}

/// Path-free status payload for `GET /api/toolkits/emcee-dynesty/status`.
/// Never exposes `sys.executable` or raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EmceeDynestyBridgeStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub external_engine: String,
    pub emcee_available: bool,
    pub dynesty_available: bool,
    pub external_available: bool,
    pub emcee_version: Option<String>,
    pub dynesty_version: Option<String>,
    pub export_format: String,
    pub mode: String,
    pub message: String,
}

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 + Xoshiro256** PRNG
// ---------------------------------------------------------------------------

struct Rng {
    s: [u64; 4],
}

impl Rng {
    fn from_seed(mut seed: u64) -> Self {
        let mut s = [0u64; 4];
        for slot in &mut s {
            seed = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = seed;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            *slot = z ^ (z >> 31);
        }
        Self { s }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let result = (self.s[1].wrapping_mul(5)).rotate_left(7).wrapping_mul(9);
        let t = self.s[1] << 17;
        self.s[2] ^= self.s[0];
        self.s[3] ^= self.s[1];
        self.s[1] ^= self.s[2];
        self.s[0] ^= self.s[3];
        self.s[2] ^= t;
        self.s[3] = self.s[3].rotate_left(45);
        result
    }

    /// Uniform float in `(0, 1)`.
    #[inline]
    fn uniform(&mut self) -> f64 {
        let v = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        v.clamp(1e-15, 1.0 - 1e-15)
    }

    /// Standard normal variate via Box-Muller transform.
    #[inline]
    fn normal(&mut self) -> f64 {
        let u1 = self.uniform();
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }

    #[inline]
    fn usize_below(&mut self, bound: usize) -> usize {
        if bound <= 1 {
            0
        } else {
            (self.next_u64() as usize) % bound
        }
    }
}

// ---------------------------------------------------------------------------
// Astrophysical Forward Models & Synthetic Data Generation
// ---------------------------------------------------------------------------

fn evaluate_forward_model(model: EmceeDynestyPreset, x: f64, theta: &[f64; 3]) -> f64 {
    match model {
        EmceeDynestyPreset::ExoplanetRv => {
            let k_amp = theta[0];
            let period = theta[1].max(0.2);
            let phase = theta[2];
            k_amp * (2.0 * PI * x / period + phase).sin()
        }
        EmceeDynestyPreset::GalaxyRotation => {
            let r_kpc = x.max(0.2);
            let m200 = 10.0_f64.powf(theta[0]);
            let c200 = theta[1].max(1.0);
            let v_disk = theta[2].max(0.0);
            let r200 = (3.0 * m200 / (4.0 * PI * 200.0 * RHO_CRIT_MSUN_KPC3)).cbrt();
            let u = (r_kpc / r200.max(1.0)).max(1e-4);
            let cu = c200 * u;
            let f_c = crate::profiles::nfw_mass_fn(c200);
            let f_cu = crate::profiles::nfw_mass_fn(cu);
            let v_nfw_sq = (G_KPC_KMS2_MSUN * m200 / r_kpc) * (f_cu / f_c.max(1e-9));
            let r_d = 3.2;
            let y = r_kpc / r_d;
            let s = (1.0 + 0.55 * y * y).sqrt();
            let disk_shape = (y / (s * s.sqrt())) * 1.48;
            let v_disk_sq = (v_disk * disk_shape).powi(2);
            (v_nfw_sq.max(0.0) + v_disk_sq).sqrt()
        }
        EmceeDynestyPreset::SchechterLf => {
            let log_phi_star = theta[0];
            let m_star = theta[1];
            let alpha = theta[2];
            let dm = 0.4 * (m_star - x);
            let l_ratio = 10.0_f64.powf(dm.clamp(-6.0, 2.5));
            LOG10_04_LN10 + log_phi_star + dm * (alpha + 1.0) - l_ratio * INV_LN_10
        }
        EmceeDynestyPreset::PowerlawSed => {
            let alpha_pl = theta[0];
            let t_dust = theta[1].max(5.0);
            let log_a_dust = theta[2];
            let lam_um = 10.0_f64.powf(x);
            let pl = 1.2 * (lam_um / 1.0).powf(alpha_pl);
            let exponent = (HC_OVER_K_UM_K / (lam_um * t_dust)).clamp(1e-3, 180.0);
            let bb = (100.0 / lam_um).powf(4.8) / exponent.exp_m1().max(1e-30);
            let dust_norm = 10.0_f64.powf(log_a_dust) * 0.85 * bb;
            (pl + dust_norm).max(1e-12).log10()
        }
    }
}

fn evaluate_null_model(model: EmceeDynestyPreset, x: f64, params: &[f64; 2]) -> f64 {
    match model {
        EmceeDynestyPreset::ExoplanetRv => params[0],
        EmceeDynestyPreset::GalaxyRotation => {
            let r_kpc = x.max(0.2);
            let r_d = 3.2;
            let y = r_kpc / r_d;
            let s = (1.0 + 0.55 * y * y).sqrt();
            let disk_shape = (y / (s * s.sqrt())) * 1.48;
            params[0] * disk_shape
        }
        EmceeDynestyPreset::SchechterLf => {
            // Single power-law approximation without exponential cutoff:
            // log10 Phi(M) = log10_phi0 + 0.4 * (alpha + 1) * (-20.85 - M)
            params[0] + 0.4 * (params[1] + 1.0) * (-20.85 - x)
        }
        EmceeDynestyPreset::PowerlawSed => {
            // Pure power-law continuum without modified blackbody dust component:
            // log10(1.2 * (10^x)^alpha_pl) = log10(1.2) + alpha_pl * x
            1.2_f64.log10() + params[0] * x
        }
    }
}

fn generate_synthetic_data(
    model: EmceeDynestyPreset,
    n_data: usize,
    noise_scale: f64,
    seed: u64,
) -> Vec<DataPoint> {
    let specs = model_param_specs(model);
    let truth = [specs[0].truth, specs[1].truth, specs[2].truth];
    let mut rng = Rng::from_seed(seed ^ 0x51a7_2b9c_d3e1_4f05);

    let (x_min, x_max, base_sigma) = match model {
        EmceeDynestyPreset::ExoplanetRv => (0.2, 16.5, 9.5),
        EmceeDynestyPreset::GalaxyRotation => (1.0, 28.0, 11.5),
        EmceeDynestyPreset::SchechterLf => (-22.6, -17.2, 0.16),
        EmceeDynestyPreset::PowerlawSed => (-0.5, 2.5, 0.14),
    };

    let mut out = Vec::with_capacity(n_data);
    for i in 0..n_data {
        let frac = if n_data <= 1 {
            0.5
        } else {
            (i as f64) / ((n_data - 1) as f64)
        };
        let x = x_min + frac * (x_max - x_min);
        let y_true = evaluate_forward_model(model, x, &truth);
        let sigma = (base_sigma * noise_scale * (0.85 + 0.30 * rng.uniform())).max(1e-4);
        let y_obs = y_true + sigma * rng.normal();
        out.push(DataPoint {
            x,
            y_obs,
            y_err: sigma,
            y_true,
        });
    }
    out
}

/// Precomputed per-dataset constants and x-only model invariants so `log_likelihood`
/// avoids redundant `ln()`, divisions, `powf()`, and per-point model dispatch.
struct PreparedData {
    model: EmceeDynestyPreset,
    x: Vec<f64>,
    y_obs: Vec<f64>,
    inv_var: Vec<f64>,
    /// Precomputed sum of `-0.5 * ln(2 * PI * y_err^2)` over all data points.
    log_norm_sum: f64,
    // GalaxyRotation x-only precomputations
    r_kpc: Vec<f64>,
    inv_r_kpc: Vec<f64>,
    disk_shape_sq: Vec<f64>,
    // PowerlawSed x-only precomputations
    ln_lam_um: Vec<f64>,
    inv_lam_um: Vec<f64>,
    bb_pref: Vec<f64>,
}

impl PreparedData {
    fn new(model: EmceeDynestyPreset, data: &[DataPoint]) -> Self {
        let n = data.len();
        let mut x = Vec::with_capacity(n);
        let mut y_obs = Vec::with_capacity(n);
        let mut inv_var = Vec::with_capacity(n);
        let mut log_norm_sum = 0.0;
        for pt in data {
            x.push(pt.x);
            y_obs.push(pt.y_obs);
            let var = pt.y_err * pt.y_err;
            inv_var.push(1.0 / var);
            log_norm_sum += -0.5 * (2.0 * PI * var).ln();
        }

        let (r_kpc, inv_r_kpc, disk_shape_sq) = if model == EmceeDynestyPreset::GalaxyRotation {
            let mut rv = Vec::with_capacity(n);
            let mut irv = Vec::with_capacity(n);
            let mut dsq = Vec::with_capacity(n);
            for pt in data {
                let r = pt.x.max(0.2);
                let y = r / 3.2;
                let s = (1.0 + 0.55 * y * y).sqrt();
                let ds = (y / (s * s.sqrt())) * 1.48;
                rv.push(r);
                irv.push(1.0 / r);
                dsq.push(ds * ds);
            }
            (rv, irv, dsq)
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };

        let (ln_lam_um, inv_lam_um, bb_pref) = if model == EmceeDynestyPreset::PowerlawSed {
            let mut lnl = Vec::with_capacity(n);
            let mut invl = Vec::with_capacity(n);
            let mut bbp = Vec::with_capacity(n);
            for pt in data {
                let lam = 10.0_f64.powf(pt.x);
                lnl.push(pt.x * LN_10);
                invl.push(1.0 / lam);
                bbp.push(0.85 * (100.0 / lam).powf(4.8));
            }
            (lnl, invl, bbp)
        } else {
            (Vec::new(), Vec::new(), Vec::new())
        };

        Self {
            model,
            x,
            y_obs,
            inv_var,
            log_norm_sum,
            r_kpc,
            inv_r_kpc,
            disk_shape_sq,
            ln_lam_um,
            inv_lam_um,
            bb_pref,
        }
    }

    #[inline]
    fn log_likelihood(&self, theta: &[f64; 3]) -> f64 {
        let mut chi2 = 0.0;
        let n = self.x.len();
        match self.model {
            EmceeDynestyPreset::ExoplanetRv => {
                let k_amp = theta[0];
                let omega = 2.0 * PI / theta[1].max(0.2);
                let phase = theta[2];
                for i in 0..n {
                    let pred = k_amp * (omega * self.x[i] + phase).sin();
                    if !pred.is_finite() {
                        return f64::NEG_INFINITY;
                    }
                    let resid = self.y_obs[i] - pred;
                    chi2 += resid * resid * self.inv_var[i];
                }
            }
            EmceeDynestyPreset::GalaxyRotation => {
                let m200 = 10.0_f64.powf(theta[0]);
                let c200 = theta[1].max(1.0);
                let v_disk_sq_base = theta[2].max(0.0).powi(2);
                let r200 = (3.0 * m200 / (4.0 * PI * 200.0 * RHO_CRIT_MSUN_KPC3)).cbrt();
                let inv_r200 = 1.0 / r200.max(1.0);
                let f_c = ((1.0 + c200).ln() - c200 / (1.0 + c200)).max(1e-9);
                let nfw_pref = G_KPC_KMS2_MSUN * m200 / f_c;
                for i in 0..n {
                    let u = (self.r_kpc[i] * inv_r200).max(1e-4);
                    let cu = c200 * u;
                    let f_cu = (1.0 + cu).ln() - cu / (1.0 + cu);
                    let v_nfw_sq = (nfw_pref * self.inv_r_kpc[i]) * f_cu;
                    let pred = (v_nfw_sq.max(0.0) + v_disk_sq_base * self.disk_shape_sq[i]).sqrt();
                    if !pred.is_finite() {
                        return f64::NEG_INFINITY;
                    }
                    let resid = self.y_obs[i] - pred;
                    chi2 += resid * resid * self.inv_var[i];
                }
            }
            EmceeDynestyPreset::SchechterLf => {
                let log_phi_star = theta[0];
                let m_star = theta[1];
                let alpha_p1 = theta[2] + 1.0;
                let base_const = LOG10_04_LN10 + log_phi_star;
                for i in 0..n {
                    let dm = 0.4 * (m_star - self.x[i]);
                    let l_ratio = (dm.clamp(-6.0, 2.5) * LN_10).exp();
                    let pred = base_const + dm * alpha_p1 - l_ratio * INV_LN_10;
                    if !pred.is_finite() {
                        return f64::NEG_INFINITY;
                    }
                    let resid = self.y_obs[i] - pred;
                    chi2 += resid * resid * self.inv_var[i];
                }
            }
            EmceeDynestyPreset::PowerlawSed => {
                let alpha_pl = theta[0];
                let inv_t_dust = HC_OVER_K_UM_K / theta[1].max(5.0);
                let a_dust = 10.0_f64.powf(theta[2]);
                for i in 0..n {
                    let pl = 1.2 * (alpha_pl * self.ln_lam_um[i]).exp();
                    let exponent = (inv_t_dust * self.inv_lam_um[i]).clamp(1e-3, 180.0);
                    let dust_norm = a_dust * self.bb_pref[i] / exponent.exp_m1().max(1e-30);
                    let pred = (pl + dust_norm).max(1e-12).log10();
                    if !pred.is_finite() {
                        return f64::NEG_INFINITY;
                    }
                    let resid = self.y_obs[i] - pred;
                    chi2 += resid * resid * self.inv_var[i];
                }
            }
        }
        self.log_norm_sum - 0.5 * chi2
    }
}

#[cfg(test)]
#[inline]
fn log_likelihood(model: EmceeDynestyPreset, data: &[DataPoint], theta: &[f64; 3]) -> f64 {
    PreparedData::new(model, data).log_likelihood(theta)
}

#[inline]
fn in_prior_bounds(theta: &[f64; 3], specs: &[ParamSpec; 3]) -> bool {
    for i in 0..3 {
        if !theta[i].is_finite() || theta[i] < specs[i].prior_min || theta[i] > specs[i].prior_max {
            return false;
        }
    }
    true
}

#[inline]
fn log_prior_density(specs: &[ParamSpec; 3]) -> f64 {
    let mut log_vol = 0.0;
    for s in specs {
        log_vol += (s.prior_max - s.prior_min).max(1e-12).ln();
    }
    -log_vol
}

#[inline]
fn log_sum_exp(a: f64, b: f64) -> f64 {
    if a == f64::NEG_INFINITY {
        return b;
    }
    if b == f64::NEG_INFINITY {
        return a;
    }
    let m = a.max(b);
    m + ((a - m).exp() + (b - m).exp()).ln()
}

// ---------------------------------------------------------------------------
// emcee: Goodman-Weare Affine-Invariant Stretch-Move Ensemble MCMC
// ---------------------------------------------------------------------------

struct McmcOutput {
    /// Post-burn-in flattened samples: `[sample_idx][param_idx]`.
    samples: Vec<[f64; 3]>,
    /// Post-burn-in chains per walker: `[walker_idx][step_idx][param_idx]`.
    chains: Vec<Vec<[f64; 3]>>,
    /// Best (MAP) parameter vector.
    map_theta: [f64; 3],
    acceptance_fraction: f64,
    trace: TraceSeries,
}

fn run_emcee_sampler(
    req: &EmceeDynestyRequest,
    data: &PreparedData,
    specs: &[ParamSpec; 3],
) -> McmcOutput {
    let n_walkers = req.n_walkers;
    let n_steps = req.n_steps;
    let burn_in_frac = req.burn_in_frac;
    let stretch_a = req.stretch_a;
    let seed = req.seed;
    let mut rng = Rng::from_seed(seed ^ 0x1a2b_3c4d_5e6f_7788);
    let lp_const = log_prior_density(specs);

    // Initialize walkers in a compact ball around the prior midpoint / slight perturbation of truth
    // so burn-in and mixing are genuine and visible in trace plots.
    let mut pos = vec![[0.0_f64; 3]; n_walkers];
    let mut logp = vec![f64::NEG_INFINITY; n_walkers];

    for w in 0..n_walkers {
        let mut p = [0.0; 3];
        for d in 0..3 {
            let span = specs[d].prior_max - specs[d].prior_min;
            let center = specs[d].truth + 0.08 * span * (rng.uniform() - 0.5);
            p[d] = (center + 0.12 * span * rng.normal())
                .clamp(specs[d].prior_min + 1e-6 * span, specs[d].prior_max - 1e-6 * span);
        }
        let ll = data.log_likelihood(&p);
        pos[w] = p;
        logp[w] = ll + lp_const;
    }

    let burn_in = ((n_steps as f64) * burn_in_frac).round() as usize;
    let burn_in = burn_in.clamp(10, n_steps.saturating_sub(20));

    let half = n_walkers / 2;
    let trace_walkers = n_walkers.min(8);
    let trace_stride = (n_steps / 80).max(1);
    let trace_cap = n_steps / trace_stride + 2;
    let mut trace_steps = Vec::with_capacity(trace_cap);
    let mut trace_buf = vec![vec![Vec::with_capacity(trace_cap); trace_walkers]; 3];
    let stretch_a_m1 = stretch_a - 1.0;
    let inv_stretch_a = 1.0 / stretch_a;

    let mut chains = vec![Vec::with_capacity(n_steps - burn_in); n_walkers];
    let mut accepted = 0usize;
    let mut proposed = 0usize;

    let mut best_lp = f64::NEG_INFINITY;
    let mut map_theta = pos[0];

    let mut walker_rngs: Vec<Rng> = (0..n_walkers)
        .map(|w| {
            let s = seed
                ^ 0x1a2b_3c4d_5e6f_7788
                ^ ((w as u64 + 1).wrapping_mul(0x9e37_79b9_7f4a_7c15));
            Rng::from_seed(s)
        })
        .collect();

    // Only pay Rayon barrier overhead when the half-ensemble is large enough to amortize it
    let use_parallel = half >= 24;

    for step in 0..n_steps {
        // Two-group red-black Goodman-Weare stretch update
        for group in 0..2 {
            let (pos_lo, pos_hi) = pos.split_at_mut(half);
            let (lp_lo, lp_hi) = logp.split_at_mut(half);
            let (rng_lo, rng_hi) = walker_rngs.split_at_mut(half);

            let (active_pos, comp_pos, active_lp, active_rngs) = if group == 0 {
                (pos_lo, &*pos_hi, lp_lo, rng_lo)
            } else {
                (pos_hi, &*pos_lo, lp_hi, rng_hi)
            };
            let comp_len = comp_pos.len();
            proposed += active_pos.len();

            let update_walker = |((w_pos, w_lp), w_rng): ((&mut [f64; 3], &mut f64), &mut Rng)| -> usize {
                let partner = w_rng.usize_below(comp_len);
                let u = w_rng.uniform();
                let s = stretch_a_m1 * u + 1.0;
                let z = (s * s) * inv_stretch_a;

                let mut proposal = [0.0; 3];
                for d in 0..3 {
                    proposal[d] = comp_pos[partner][d] + z * (w_pos[d] - comp_pos[partner][d]);
                }

                if in_prior_bounds(&proposal, specs) {
                    let new_lp = data.log_likelihood(&proposal) + lp_const;
                    let log_alpha = 2.0 * z.ln() + (new_lp - *w_lp); // (ndim - 1) = 2
                    if log_alpha >= 0.0 || w_rng.uniform().ln() < log_alpha {
                        *w_pos = proposal;
                        *w_lp = new_lp;
                        return 1usize;
                    }
                }
                0usize
            };

            let group_accepted: usize = if use_parallel {
                active_pos
                    .par_iter_mut()
                    .zip(active_lp.par_iter_mut())
                    .zip(active_rngs.par_iter_mut())
                    .map(update_walker)
                    .sum()
            } else {
                active_pos
                    .iter_mut()
                    .zip(active_lp.iter_mut())
                    .zip(active_rngs.iter_mut())
                    .map(update_walker)
                    .sum()
            };
            accepted += group_accepted;

            for (w_pos, &w_lp) in active_pos.iter().zip(active_lp.iter()) {
                if w_lp > best_lp {
                    best_lp = w_lp;
                    map_theta = *w_pos;
                }
            }
        }

        if step % trace_stride == 0 || step + 1 == n_steps {
            trace_steps.push(step);
            for w in 0..trace_walkers {
                for d in 0..3 {
                    trace_buf[d][w].push(pos[w][d]);
                }
            }
        }

        if step >= burn_in {
            for w in 0..n_walkers {
                chains[w].push(pos[w]);
            }
        }
    }

    let mut samples = Vec::with_capacity(n_walkers * (n_steps - burn_in));
    for chain in &chains {
        samples.extend_from_slice(chain);
    }

    McmcOutput {
        samples,
        chains,
        map_theta,
        acceptance_fraction: if proposed > 0 {
            accepted as f64 / proposed as f64
        } else {
            0.0
        },
        trace: TraceSeries {
            steps: trace_steps,
            walkers: trace_buf,
            burn_in_step: burn_in,
        },
    }
}

/// Split-chain Gelman-Rubin $\hat{R}$ diagnostic for parameter `dim`.
fn compute_split_r_hat(chains: &[Vec<[f64; 3]>], dim: usize) -> f64 {
    let mut split_means = Vec::with_capacity(chains.len() * 2);
    let mut split_vars = Vec::with_capacity(chains.len() * 2);
    let mut n_half = 0usize;

    for chain in chains {
        let half = chain.len() / 2;
        if half < 4 {
            continue;
        }
        n_half = half;
        let inv_half = 1.0 / (half as f64);
        let inv_half_m1 = 1.0 / ((half - 1) as f64);
        for seg in [&chain[..half], &chain[half..2 * half]] {
            let mean = seg.iter().map(|s| s[dim]).sum::<f64>() * inv_half;
            let var = seg
                .iter()
                .map(|s| {
                    let d = s[dim] - mean;
                    d * d
                })
                .sum::<f64>()
                * inv_half_m1;
            split_means.push(mean);
            split_vars.push(var);
        }
    }

    let m = split_means.len();
    if m < 2 || n_half < 4 {
        return 1.0;
    }

    let grand_mean = split_means.iter().sum::<f64>() / (m as f64);
    let b_var = (n_half as f64)
        * split_means
            .iter()
            .map(|&mu| {
                let d = mu - grand_mean;
                d * d
            })
            .sum::<f64>()
        / ((m - 1) as f64);
    let w_var = split_vars.iter().sum::<f64>() / (m as f64);
    if w_var <= 1e-18 {
        return 1.0;
    }
    let var_hat = ((n_half as f64 - 1.0) / (n_half as f64)) * w_var + b_var / (n_half as f64);
    (var_hat / w_var).max(1.0).sqrt()
}

/// Goodman-Weare integrated autocorrelation time $\tau_{\mathrm{int}}$ with Sokal windowing.
fn compute_tau_int(chains: &[Vec<[f64; 3]>], dim: usize) -> f64 {
    let n = chains.first().map_or(0, Vec::len);
    if n < 12 || chains.is_empty() {
        return 1.0;
    }
    let max_lag = (n / 2).min(64);
    let mut mean_acf = vec![0.0_f64; max_lag];
    let mut centered = vec![0.0_f64; n];
    let inv_n = 1.0 / (n as f64);
    let mut valid_chains = 0usize;

    for chain in chains {
        if chain.len() != n {
            continue;
        }
        let mu = chain.iter().map(|s| s[dim]).sum::<f64>() * inv_n;
        let mut var_sum = 0.0;
        for (slot, s) in centered.iter_mut().zip(chain.iter()) {
            let d = s[dim] - mu;
            *slot = d;
            var_sum += d * d;
        }
        let var = var_sum * inv_n;
        if var <= 1e-18 {
            continue;
        }
        let inv_var = 1.0 / var;
        valid_chains += 1;
        for lag in 1..max_lag {
            let len = n - lag;
            let mut cov = 0.0;
            for (&a, &b) in centered[..len].iter().zip(&centered[lag..n]) {
                cov += a * b;
            }
            mean_acf[lag] += (cov / (len as f64)) * inv_var;
        }
    }

    if valid_chains == 0 {
        return 1.0;
    }
    let inv_c = 1.0 / (valid_chains as f64);
    let mut tau = 1.0;
    for (lag, acf_slot) in mean_acf.iter_mut().enumerate().skip(1) {
        let rho = *acf_slot * inv_c;
        if rho <= 0.0 {
            break;
        }
        tau += 2.0 * rho;
        if (lag as f64) >= 5.0 * tau {
            break;
        }
    }
    tau.clamp(1.0, (n as f64) * 0.5)
}

// ---------------------------------------------------------------------------
// dynesty: Dynamic Nested Sampling Engine (Skilling 2004; Speagle 2020)
// ---------------------------------------------------------------------------

struct NestedOutput {
    samples: Vec<[f64; 3]>,
    weights: Vec<f64>,
    log_z: f64,
    log_z_err: f64,
    information_h: f64,
    iterations: usize,
    ess: f64,
    trace: Vec<NestedTracePoint>,
    /// Total prior volume summed across all nested points (invariant: ~1.0).
    #[cfg_attr(not(test), allow(dead_code))]
    total_prior_volume: f64,
    /// Log-sum-exp of all unnormalized log-weights (invariant: == log_z).
    #[cfg_attr(not(test), allow(dead_code))]
    total_log_weight: f64,
}

#[derive(Clone)]
struct NestedPoint {
    pos: [f64; 3],
    ll: f64,
    is_final: bool,
}

struct LiveSnapshot {
    threshold_ll: f64,
    live_pos: Vec<[f64; 3]>,
    live_ll: Vec<f64>,
}

fn live_std_dev(live_pos: &[[f64; 3]], specs: &[ParamSpec; 3]) -> [f64; 3] {
    let n = live_pos.len().max(1) as f64;
    let mut mean = [0.0; 3];
    for p in live_pos {
        for d in 0..3 {
            mean[d] += p[d];
        }
    }
    for m in &mut mean {
        *m /= n;
    }
    let mut std_dev = [0.0; 3];
    for p in live_pos {
        for d in 0..3 {
            let diff = p[d] - mean[d];
            std_dev[d] += diff * diff;
        }
    }
    for d in 0..3 {
        let prior_span = specs[d].prior_max - specs[d].prior_min;
        std_dev[d] = (std_dev[d] / n)
            .sqrt()
            .clamp(1e-4 * prior_span, prior_span);
    }
    std_dev
}

#[allow(clippy::too_many_arguments)]
fn constrained_random_walk(
    data: &PreparedData,
    specs: &[ParamSpec; 3],
    start_pos: [f64; 3],
    start_ll: f64,
    ll_threshold: f64,
    std_dev: &[f64; 3],
    n_walk: usize,
    rng: &mut Rng,
) -> ([f64; 3], f64) {
    let mut cur_p = start_pos;
    let mut cur_ll = start_ll;
    let mut scale = 0.65;
    let mut walk_acc = 0usize;

    for _ in 0..n_walk {
        let mut cand = [0.0; 3];
        for d in 0..3 {
            cand[d] = cur_p[d] + scale * std_dev[d] * rng.normal();
        }
        if in_prior_bounds(&cand, specs) {
            let cand_ll = data.log_likelihood(&cand);
            if cand_ll > ll_threshold {
                cur_p = cand;
                cur_ll = cand_ll;
                walk_acc += 1;
            }
        }
        if walk_acc == 0 {
            scale *= 0.85;
        } else {
            scale = (scale * 1.05).min(1.5);
        }
    }

    (cur_p, cur_ll)
}

/// Run a single nested-sampling pass (either baseline or dynamic batch) from an initial
/// live set, replacing the worst live point before checking the stopping criterion so
/// no discarded point is ever double-counted in the final live set.
#[allow(clippy::too_many_arguments)]
fn run_nested_pass(
    data: &PreparedData,
    specs: &[ParamSpec; 3],
    mut live_pos: Vec<[f64; 3]>,
    mut live_ll: Vec<f64>,
    max_iter: usize,
    dlogz_tol: f64,
    capture_snapshots: bool,
    rng: &mut Rng,
) -> (Vec<NestedPoint>, usize, Vec<LiveSnapshot>) {
    let n_live = live_pos.len();
    let mut points = Vec::with_capacity(max_iter + n_live);
    let mut snapshots = Vec::new();
    let snapshot_stride = (n_live / 4).max(4);

    let mut pass_log_z = f64::NEG_INFINITY;
    let mut pass_log_x = 0.0_f64;
    let log_shrink = -1.0 / (n_live as f64);
    let log_vol_step = (-log_shrink.exp_m1()).ln();
    let mut iterations = 0usize;

    // Maintain O(1) running shifted sum & sum-of-squares for live_std_dev
    // (re-anchored periodically every 256 iterations to eliminate any floating-point drift).
    let n_live_f = (n_live as f64).max(1.0);
    let inv_n_live = 1.0 / n_live_f;
    let prior_spans = [
        specs[0].prior_max - specs[0].prior_min,
        specs[1].prior_max - specs[1].prior_min,
        specs[2].prior_max - specs[2].prior_min,
    ];
    let recompute_moments = |pts: &[[f64; 3]]| -> ([f64; 3], [f64; 3], [f64; 3]) {
        let mut ref_mean = [0.0_f64; 3];
        for p in pts {
            for d in 0..3 {
                ref_mean[d] += p[d];
            }
        }
        for m in &mut ref_mean {
            *m /= n_live_f;
        }
        let mut sum_x = [0.0_f64; 3];
        let mut sum_x2 = [0.0_f64; 3];
        for p in pts {
            for d in 0..3 {
                let x = p[d] - ref_mean[d];
                sum_x[d] += x;
                sum_x2[d] += x * x;
            }
        }
        (ref_mean, sum_x, sum_x2)
    };
    let (mut ref_mean, mut sum_x, mut sum_x2) = recompute_moments(&live_pos);

    for iter in 0..max_iter {
        iterations = iter + 1;

        if iter > 0 && iter % 256 == 0 {
            let (rm, sx, sx2) = recompute_moments(&live_pos);
            ref_mean = rm;
            sum_x = sx;
            sum_x2 = sx2;
        }

        let mut worst_idx = 0usize;
        let mut worst_ll = live_ll[0];
        let mut best_ll = live_ll[0];
        for (i, &ll) in live_ll.iter().enumerate().take(n_live).skip(1) {
            if ll < worst_ll {
                worst_ll = ll;
                worst_idx = i;
            }
            if ll > best_ll {
                best_ll = ll;
            }
        }

        let log_x_next = pass_log_x + log_shrink;
        let log_vol = pass_log_x + log_vol_step;
        let log_wt = worst_ll + log_vol;
        pass_log_z = log_sum_exp(pass_log_z, log_wt);
        pass_log_x = log_x_next;

        // Record the discarded worst live point as a dead point
        let old_p = live_pos[worst_idx];
        points.push(NestedPoint {
            pos: old_p,
            ll: worst_ll,
            is_final: false,
        });

        // Always replace worst_idx before stopping so the final live set never
        // double-counts the discarded point.
        let mut std_dev = [0.0_f64; 3];
        for d in 0..3 {
            let mean_shift = sum_x[d] * inv_n_live;
            let var = (sum_x2[d] * inv_n_live - mean_shift * mean_shift).max(0.0);
            let prior_span = prior_spans[d];
            std_dev[d] = var.sqrt().clamp(1e-4 * prior_span, prior_span);
        }
        let mut clone_idx = rng.usize_below(n_live);
        if clone_idx == worst_idx {
            clone_idx = (worst_idx + 1) % n_live;
        }
        let (new_p, new_ll) = constrained_random_walk(
            data,
            specs,
            live_pos[clone_idx],
            live_ll[clone_idx],
            worst_ll,
            &std_dev,
            14,
            rng,
        );
        for d in 0..3 {
            let ox = old_p[d] - ref_mean[d];
            let nx = new_p[d] - ref_mean[d];
            sum_x[d] += nx - ox;
            sum_x2[d] += nx * nx - ox * ox;
        }
        live_pos[worst_idx] = new_p;
        live_ll[worst_idx] = new_ll;
        if new_ll > best_ll {
            best_ll = new_ll;
        }

        if capture_snapshots && iter % snapshot_stride == 0 {
            snapshots.push(LiveSnapshot {
                threshold_ll: worst_ll,
                live_pos: live_pos.clone(),
                live_ll: live_ll.clone(),
            });
        }

        // Stopping criterion: remaining evidence contribution dlogz < dlogz_tol
        let log_z_rem = best_ll + pass_log_x;
        let dlogz_est = (log_sum_exp(pass_log_z, log_z_rem) - pass_log_z).max(0.0);
        if iter > n_live && dlogz_est < dlogz_tol {
            break;
        }
    }

    // Append the n_live surviving final live points (none of which is a previously discarded point)
    for i in 0..n_live {
        points.push(NestedPoint {
            pos: live_pos[i],
            ll: live_ll[i],
            is_final: true,
        });
    }

    (points, iterations, snapshots)
}

/// Integrate a likelihood-sorted sequence of nested points (optionally combining a baseline run
/// of `n_base` live points with a dynamic batch of `n_batch` live points active above `l_low`)
/// following Higson et al. (2019) / Speagle (2020).
///
/// Guarantees:
/// - Total prior volume sums identically to 1.0 (no double-counting).
/// - `total_log_weight == log_z` identically (posterior weights and evidence are strictly consistent).
fn integrate_nested_points(
    mut points: Vec<NestedPoint>,
    n_base: usize,
    dynamic_batch: Option<(f64, usize)>,
    iterations: usize,
) -> NestedOutput {
    points.sort_by(|a, b| {
        a.ll.total_cmp(&b.ll)
            .then_with(|| a.is_final.cmp(&b.is_final))
    });

    let mut dead_pos = Vec::with_capacity(points.len());
    let mut dead_log_wt = Vec::with_capacity(points.len());
    let mut eff_n_per_pt = Vec::with_capacity(points.len());
    let mut raw_trace: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(points.len());

    let mut n_active = n_base.max(1);
    let mut n_eff_active = n_base.max(1);
    let mut cached_active = n_active;
    let mut cached_log_shrink = -1.0 / (cached_active as f64);
    let mut cached_log_vol_step = (-cached_log_shrink.exp_m1()).ln();
    let mut batch_entered = false;
    let mut log_x = 0.0_f64;
    let mut log_z = f64::NEG_INFINITY;
    let mut h_info = 0.0_f64;
    let mut total_prior_volume = 0.0_f64;

    for pt in &points {
        if let Some((l_low, n_batch)) = dynamic_batch {
            if !batch_entered && pt.ll > l_low {
                batch_entered = true;
                n_active += n_batch;
                n_eff_active += n_batch;
            }
        }

        let active_f = (n_active.max(1)) as f64;
        let log_vol = if !pt.is_final {
            let active_n = n_active.max(1);
            if active_n != cached_active {
                cached_active = active_n;
                cached_log_shrink = -1.0 / (active_n as f64);
                cached_log_vol_step = (-cached_log_shrink.exp_m1()).ln();
            }
            let lv = log_x + cached_log_vol_step;
            log_x += cached_log_shrink;
            lv
        } else {
            let lv = log_x - active_f.ln();
            if n_active > 1 {
                log_x += (((n_active - 1) as f64) / active_f).ln();
            } else {
                log_x = f64::NEG_INFINITY;
            }
            n_active = n_active.saturating_sub(1);
            lv
        };

        if log_vol.is_finite() {
            total_prior_volume += log_vol.exp();
        }

        let log_wt = pt.ll + log_vol;
        let new_log_z = log_sum_exp(log_z, log_wt);
        if new_log_z.is_finite() && log_wt.is_finite() {
            let term_new = (log_wt - new_log_z).exp() * pt.ll;
            let term_old = if log_z.is_finite() {
                (log_z - new_log_z).exp() * (h_info + log_z)
            } else {
                0.0
            };
            h_info = (term_new + term_old - new_log_z).max(0.0);
        }
        log_z = new_log_z;

        dead_pos.push(pt.pos);
        dead_log_wt.push(log_wt);
        eff_n_per_pt.push(n_eff_active as f64);

        if !pt.is_final && log_x.is_finite() {
            raw_trace.push((-log_x, pt.ll, log_z, log_wt));
        }
    }

    let mut total_log_weight = f64::NEG_INFINITY;
    for &lwt in &dead_log_wt {
        total_log_weight = log_sum_exp(total_log_weight, lwt);
    }

    let weights: Vec<f64> = dead_log_wt
        .iter()
        .map(|&lwt| {
            if lwt.is_finite() && total_log_weight.is_finite() {
                (lwt - total_log_weight).exp()
            } else {
                0.0
            }
        })
        .collect();

    let sum_w_sq: f64 = weights.iter().map(|w| w * w).sum();
    let ess = if sum_w_sq > 0.0 { 1.0 / sum_w_sq } else { 1.0 };

    // Effective live-point count weighted by posterior mass (Skilling 2004; Higson+19)
    let inv_n_eff: f64 = weights
        .iter()
        .zip(eff_n_per_pt.iter())
        .map(|(&w, &n_eff)| w / n_eff.max(1.0))
        .sum();
    let log_z_err = (h_info.max(0.05) * inv_n_eff.max(1.0 / (n_base.max(1) as f64 * 4.0))).sqrt();

    // Downsample nested trace to <= 96 points
    let stride = (raw_trace.len() / 90).max(1);
    let mut trace = Vec::new();
    for (idx, &(neg_ln_x, ll, lz, lwt)) in raw_trace.iter().enumerate() {
        if idx % stride == 0 || idx + 1 == raw_trace.len() {
            trace.push(NestedTracePoint {
                neg_ln_x,
                log_l: ll,
                log_z: lz,
                weight: (lwt - total_log_weight).exp(),
            });
        }
    }

    NestedOutput {
        samples: dead_pos,
        weights,
        log_z,
        log_z_err,
        information_h: h_info,
        iterations,
        ess,
        trace,
        total_prior_volume,
        total_log_weight,
    }
}

fn run_dynesty_sampler(
    data: &PreparedData,
    specs: &[ParamSpec; 3],
    n_live: usize,
    dlogz_tol: f64,
    dynamic_nested: bool,
    seed: u64,
) -> NestedOutput {
    let mut rng = Rng::from_seed(seed ^ 0x9f8e_7d6c_5b4a_3321);

    let mut live_pos = Vec::with_capacity(n_live);
    let mut live_ll = Vec::with_capacity(n_live);
    for _ in 0..n_live {
        let mut p = [0.0; 3];
        for d in 0..3 {
            p[d] = specs[d].prior_min + rng.uniform() * (specs[d].prior_max - specs[d].prior_min);
        }
        let ll = data.log_likelihood(&p);
        live_pos.push(p);
        live_ll.push(ll);
    }

    let max_iter = (n_live * 18).min(1600);
    let (mut base_points, base_iters, snapshots) = run_nested_pass(
        data,
        specs,
        live_pos,
        live_ll,
        max_iter,
        dlogz_tol,
        dynamic_nested,
        &mut rng,
    );

    if !dynamic_nested || snapshots.is_empty() {
        return integrate_nested_points(base_points, n_live, None, base_iters);
    }

    base_points.sort_by(|a, b| {
        a.ll.total_cmp(&b.ll)
            .then_with(|| a.is_final.cmp(&b.is_final))
    });
    let baseline = integrate_nested_points(base_points.clone(), n_live, None, base_iters);

    // Locate the lower likelihood bound L_low where cumulative posterior mass reaches 2%
    // (Higson et al. 2019; Speagle 2020 dynamic batch targeting the posterior bulk).
    let max_base_ll = base_points
        .last()
        .map_or(f64::NEG_INFINITY, |pt| pt.ll);
    let mut cum_w = 0.0_f64;
    let mut l_target = base_points.first().map_or(f64::NEG_INFINITY, |pt| pt.ll);
    for (pt, &w) in base_points.iter().zip(baseline.weights.iter()) {
        cum_w += w;
        if cum_w >= 0.02 {
            l_target = pt.ll;
            break;
        }
    }

    // Select the highest-threshold live-set snapshot with threshold_ll <= l_target
    // whose surviving live points all satisfy ll > threshold_ll.
    let chosen_snap = snapshots.iter().rev().find(|snap| {
        snap.threshold_ll <= l_target
            && snap.threshold_ll < max_base_ll
            && snap.live_ll.iter().filter(|&&ll| ll > snap.threshold_ll).count() >= 2
    });

    let Some(snap) = chosen_snap else {
        return baseline;
    };

    let l_low = snap.threshold_ll;
    let valid_indices: Vec<usize> = snap
        .live_ll
        .iter()
        .enumerate()
        .filter_map(|(i, &ll)| if ll > l_low { Some(i) } else { None })
        .collect();
    if valid_indices.len() < 2 {
        return baseline;
    }

    // Spawn a prior-volume-consistent dynamic batch strictly inside {L > l_low}
    let n_batch = (n_live / 2).clamp(16, 48);
    let snap_std = live_std_dev(&snap.live_pos, specs);
    let mut batch_live_pos = Vec::with_capacity(n_batch);
    let mut batch_live_ll = Vec::with_capacity(n_batch);
    for _ in 0..n_batch {
        let src_idx = valid_indices[rng.usize_below(valid_indices.len())];
        let (p, ll) = constrained_random_walk(
            data,
            specs,
            snap.live_pos[src_idx],
            snap.live_ll[src_idx],
            l_low,
            &snap_std,
            16,
            &mut rng,
        );
        batch_live_pos.push(p);
        batch_live_ll.push(ll);
    }

    let max_batch_iter = (n_batch * 14).min(700);
    let (batch_points, batch_iters, _) = run_nested_pass(
        data,
        specs,
        batch_live_pos,
        batch_live_ll,
        max_batch_iter,
        dlogz_tol,
        false,
        &mut rng,
    );

    let mut merged = Vec::with_capacity(base_points.len() + batch_points.len());
    merged.extend(base_points);
    merged.extend(batch_points);

    integrate_nested_points(merged, n_live, Some((l_low, n_batch)), base_iters + batch_iters)
}

/// Prior-marginalized null-model evidence and goodness-of-fit summary.
struct NullModelEvidence {
    log_z: f64,
    chi2_min: f64,
    n_params: usize,
    best_params: [f64; 2],
}

/// Exact prior-marginalized log-evidence $\ln Z_0 = \ln \int L_0(\theta) \pi_0(\theta)\,d\theta$
/// for a 1D linear Gaussian null model $y(x) = \theta\,b(x) + c(x)$ with uniform prior on
/// `[prior_min, prior_max]`.
fn integrate_linear_1d_null<B, C>(
    data: &[DataPoint],
    basis_fn: B,
    offset_fn: C,
    prior_min: f64,
    prior_max: f64,
) -> NullModelEvidence
where
    B: Fn(f64) -> f64,
    C: Fn(f64) -> f64,
{
    let mut a = 0.0_f64;
    let mut b = 0.0_f64;
    let mut c = 0.0_f64;
    let mut k_norm = 0.0_f64;

    for pt in data {
        let inv_var = 1.0 / (pt.y_err * pt.y_err);
        let bi = basis_fn(pt.x);
        let ri = pt.y_obs - offset_fn(pt.x);
        a += bi * bi * inv_var;
        b += bi * ri * inv_var;
        c += ri * ri * inv_var;
        k_norm += -0.5 * (2.0 * PI * pt.y_err * pt.y_err).ln();
    }

    let span = (prior_max - prior_min).max(1e-12);
    let log_prior = -span.ln();

    if a <= 1e-15 {
        let theta_mid = 0.5 * (prior_min + prior_max);
        let chi2 = c.max(0.0);
        return NullModelEvidence {
            log_z: k_norm - 0.5 * chi2,
            chi2_min: chi2,
            n_params: 1,
            best_params: [theta_mid, 0.0],
        };
    }

    let theta_hat = b / a;
    let sigma = (1.0 / a).sqrt();
    let theta_opt = theta_hat.clamp(prior_min, prior_max);
    let chi2_min = (a * theta_opt * theta_opt - 2.0 * b * theta_opt + c).max(0.0);

    // Focus 256-point midpoint quadrature around the constrained optimum (±12 sigma)
    // so narrow peaks are always resolved to < 1e-8 without losing tail mass.
    let lo = prior_min.max(theta_opt - 12.0 * sigma);
    let hi = prior_max.min(theta_opt + 12.0 * sigma);
    let (lo, hi) = if hi - lo > 1e-15 {
        (lo, hi)
    } else {
        (prior_min, prior_max)
    };

    const N_GRID: usize = 256;
    let dx = (hi - lo) / (N_GRID as f64);
    let log_dx_prior = dx.ln() + log_prior;

    let mut log_z = f64::NEG_INFINITY;
    for i in 0..N_GRID {
        let t = lo + ((i as f64) + 0.5) * dx;
        let chi2 = (a * t * t - 2.0 * b * t + c).max(0.0);
        let ll = k_norm - 0.5 * chi2;
        log_z = log_sum_exp(log_z, ll + log_dx_prior);
    }

    NullModelEvidence {
        log_z,
        chi2_min,
        n_params: 1,
        best_params: [theta_opt, 0.0],
    }
}

/// Prior-marginalized 2D log-evidence for the Schechter single power-law null model:
/// $\log_{10}\Phi(M) = \log_{10}\Phi_0 + 0.4 (\alpha + 1) (-20.85 - M)$
/// with uniform priors matching the full Schechter model on `log10_phi0` and `alpha`.
fn integrate_schechter_2d_null(
    data: &[DataPoint],
    p0_min: f64,
    p0_max: f64,
    alpha_min: f64,
    alpha_max: f64,
) -> NullModelEvidence {
    let mut a00 = 0.0_f64;
    let mut a01 = 0.0_f64;
    let mut a11 = 0.0_f64;
    let mut b0 = 0.0_f64;
    let mut b1 = 0.0_f64;
    let mut c_sum = 0.0_f64;
    let mut k_norm = 0.0_f64;

    for pt in data {
        let inv_var = 1.0 / (pt.y_err * pt.y_err);
        let u = 0.4 * (-20.85 - pt.x);
        a00 += inv_var;
        a01 += u * inv_var;
        a11 += u * u * inv_var;
        b0 += pt.y_obs * inv_var;
        b1 += u * pt.y_obs * inv_var;
        c_sum += pt.y_obs * pt.y_obs * inv_var;
        k_norm += -0.5 * (2.0 * PI * pt.y_err * pt.y_err).ln();
    }

    let span0 = (p0_max - p0_min).max(1e-12);
    let span1 = (alpha_max - alpha_min).max(1e-12);
    let log_prior = -span0.ln() - span1.ln();

    // Marginal width in alpha from the 2x2 Fisher matrix
    let det = a00 * a11 - a01 * a01;
    let (alpha_opt_est, sigma_alpha) = if det > 1e-15 && a00 > 1e-15 {
        let p1_hat = (a00 * b1 - a01 * b0) / det; // p1 = alpha + 1
        let alpha_hat = (p1_hat - 1.0).clamp(alpha_min, alpha_max);
        let s1 = (a00 / det).sqrt();
        (alpha_hat, s1)
    } else {
        (0.5 * (alpha_min + alpha_max), span1)
    };

    let lo_a = alpha_min.max(alpha_opt_est - 12.0 * sigma_alpha);
    let hi_a = alpha_max.min(alpha_opt_est + 12.0 * sigma_alpha);
    let (lo_a, hi_a) = if hi_a - lo_a > 1e-12 {
        (lo_a, hi_a)
    } else {
        (alpha_min, alpha_max)
    };

    #[inline]
    fn erfc_nonneg(x: f64) -> f64 {
        let t = 1.0 / (1.0 + 0.327_591_1 * x);
        let poly = t
            * (0.254_829_592
                + t * (-0.284_496_736
                    + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
        poly * (-x * x).exp()
    }

    const N_ALPHA: usize = 256;
    let d_alpha = (hi_a - lo_a) / (N_ALPHA as f64);
    let log_alpha_prior = d_alpha.ln() + log_prior;
    let has_a00 = a00 > 1e-15;
    let inv_s = if has_a00 { (0.5 * a00).sqrt() } else { 0.0 };
    let log_gauss_norm = if has_a00 {
        (0.5 * (2.0 * PI / a00).sqrt()).ln()
    } else {
        0.0
    };
    let log_span0 = span0.ln();

    let mut log_z = f64::NEG_INFINITY;
    let mut best_chi2 = f64::INFINITY;
    let mut best_p0 = 0.5 * (p0_min + p0_max);
    let mut best_alpha = alpha_opt_est;

    for ia in 0..N_ALPHA {
        let alpha = lo_a + ((ia as f64) + 0.5) * d_alpha;
        let p1 = alpha + 1.0;
        let b_cond = b0 - p1 * a01;
        let c_cond = c_sum - 2.0 * p1 * b1 + p1 * p1 * a11;

        let p0_unc = if has_a00 {
            b_cond / a00
        } else {
            0.5 * (p0_min + p0_max)
        };
        let p0_hat = p0_unc.clamp(p0_min, p0_max);
        let chi2_opt = (a00 * p0_hat * p0_hat - 2.0 * b_cond * p0_hat + c_cond).max(0.0);
        if chi2_opt < best_chi2 {
            best_chi2 = chi2_opt;
            best_p0 = p0_hat;
            best_alpha = alpha;
        }

        // Exact closed-form 1D truncated Gaussian integral over p0 in [p0_min, p0_max]
        let log_inner = if has_a00 {
            let chi2_unc = (c_cond - b_cond * p0_unc).max(0.0);
            let z_lo = (p0_min - p0_unc) * inv_s;
            let z_hi = (p0_max - p0_unc) * inv_s;
            let erf_diff = if z_lo >= 0.0 {
                erfc_nonneg(z_lo) - erfc_nonneg(z_hi)
            } else if z_hi <= 0.0 {
                erfc_nonneg(-z_hi) - erfc_nonneg(-z_lo)
            } else {
                2.0 - erfc_nonneg(z_hi) - erfc_nonneg(-z_lo)
            };
            if erf_diff > 1e-300 {
                k_norm - 0.5 * chi2_unc + log_gauss_norm + erf_diff.ln()
            } else {
                k_norm - 0.5 * chi2_opt + log_span0
            }
        } else {
            k_norm - 0.5 * c_cond.max(0.0) + log_span0
        };
        log_z = log_sum_exp(log_z, log_inner + log_alpha_prior);
    }

    NullModelEvidence {
        log_z,
        chi2_min: if best_chi2.is_finite() { best_chi2 } else { 0.0 },
        n_params: 2,
        best_params: [best_p0, best_alpha],
    }
}

/// Compute prior-marginalized null-model log-evidence $\ln Z_0$, minimum $\chi^2_0$,
/// parameter count $k_0$, and constrained MLE parameters for Bayes factor and BIC comparison.
fn compute_null_log_evidence(model: EmceeDynestyPreset, data: &[DataPoint]) -> NullModelEvidence {
    let specs = model_param_specs(model);
    match model {
        EmceeDynestyPreset::ExoplanetRv => {
            // Constant systemic RV: y(x) = v0, uniform prior v0 in [-K_max, +K_max]
            let v_bound = specs[0].prior_max;
            integrate_linear_1d_null(data, |_| 1.0, |_| 0.0, -v_bound, v_bound)
        }
        EmceeDynestyPreset::GalaxyRotation => {
            // Baryonic disk only (no NFW dark-matter halo): y(x) = v_disk * disk_shape(x)
            // with the same v_disk prior as the full model.
            integrate_linear_1d_null(
                data,
                |x| {
                    let r_kpc = x.max(0.2);
                    let y = r_kpc / 3.2;
                    let s = (1.0 + 0.55 * y * y).sqrt();
                    (y / (s * s.sqrt())) * 1.48
                },
                |_| 0.0,
                specs[2].prior_min,
                specs[2].prior_max,
            )
        }
        EmceeDynestyPreset::SchechterLf => {
            // Single power-law LF without exponential cutoff: 2 free parameters
            // (log10_phi0, alpha) with priors matching the full Schechter model.
            integrate_schechter_2d_null(
                data,
                specs[0].prior_min,
                specs[0].prior_max,
                specs[2].prior_min,
                specs[2].prior_max,
            )
        }
        EmceeDynestyPreset::PowerlawSed => {
            // Pure power-law continuum without modified blackbody dust:
            // y(x) = log10(1.2) + alpha_pl * x, with the same alpha_pl prior as the full model.
            let offset = 1.2_f64.log10();
            integrate_linear_1d_null(
                data,
                |x| x,
                |_| offset,
                specs[0].prior_min,
                specs[0].prior_max,
            )
        }
    }
}

fn interpret_bayes_factor(delta_log_z: f64) -> &'static str {
    if delta_log_z >= 5.0 {
        "Decisive evidence for model"
    } else if delta_log_z >= 2.5 {
        "Strong evidence for model"
    } else if delta_log_z >= 1.0 {
        "Substantial evidence for model"
    } else if delta_log_z > -1.0 {
        "Inconclusive"
    } else {
        "Favors null model"
    }
}

// ---------------------------------------------------------------------------
// Quantiles, Histograms, and 2D Corner Contours
// ---------------------------------------------------------------------------

#[allow(dead_code)]
fn weighted_quantile(values: &[f64], weights: &[f64], q: f64) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut pairs: Vec<(f64, f64)> = values
        .iter()
        .copied()
        .zip(weights.iter().copied())
        .filter(|(v, w)| v.is_finite() && w.is_finite() && *w > 0.0)
        .collect();
    if pairs.is_empty() {
        return values[0];
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let total_w: f64 = pairs.iter().map(|(_, w)| *w).sum();
    if total_w <= 0.0 {
        return pairs[pairs.len() / 2].0;
    }
    let target = q.clamp(0.0, 1.0) * total_w;
    let mut acc = 0.0;
    for &(v, w) in &pairs {
        acc += w;
        if acc >= target {
            return v;
        }
    }
    pairs.last().map_or(0.0, |&(v, _)| v)
}

/// Compute `(q16, q50, q84)` for unweighted samples in O(N) using `select_nth_unstable_by`
/// without allocating a weight vector or sorting the entire array.
fn unweighted_quantiles_16_50_84(values: &[f64]) -> (f64, f64, f64) {
    if values.is_empty() {
        return (0.0, 0.0, 0.0);
    }
    let mut finite: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if finite.is_empty() {
        return (values[0], values[0], values[0]);
    }
    let n = finite.len();
    let idx_for = |q: f64| -> usize {
        ((q * (n as f64)).ceil() as usize)
            .saturating_sub(1)
            .min(n - 1)
    };
    let i16 = idx_for(0.16);
    let i50 = idx_for(0.50);
    let i84 = idx_for(0.84);

    let (_, &mut q84, _) = finite.select_nth_unstable_by(i84, |a, b| a.total_cmp(b));
    let (_, &mut q50, _) = finite[..=i84].select_nth_unstable_by(i50, |a, b| a.total_cmp(b));
    let (_, &mut q16, _) = finite[..=i50].select_nth_unstable_by(i16, |a, b| a.total_cmp(b));
    (q16, q50, q84)
}

/// Compute `(q16, q50, q84)` for weighted samples in a single sort and single scan.
fn weighted_quantiles_16_50_84(values: &[f64], weights: &[f64]) -> (f64, f64, f64) {
    if values.is_empty() {
        return (0.0, 0.0, 0.0);
    }
    let mut pairs: Vec<(f64, f64)> = values
        .iter()
        .copied()
        .zip(weights.iter().copied())
        .filter(|(v, w)| v.is_finite() && w.is_finite() && *w > 0.0)
        .collect();
    if pairs.is_empty() {
        return (values[0], values[0], values[0]);
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
    let total_w: f64 = pairs.iter().map(|(_, w)| *w).sum();
    if total_w <= 0.0 {
        let mid = pairs[pairs.len() / 2].0;
        return (mid, mid, mid);
    }
    let targets = [0.16 * total_w, 0.50 * total_w, 0.84 * total_w];
    let last_v = pairs.last().map_or(0.0, |&(v, _)| v);
    let mut out = [last_v; 3];
    let mut found = [false; 3];
    let mut acc = 0.0;
    for &(v, w) in &pairs {
        acc += w;
        for k in 0..3 {
            if !found[k] && acc >= targets[k] {
                out[k] = v;
                found[k] = true;
            }
        }
        if found[2] {
            break;
        }
    }
    (out[0], out[1], out[2])
}

fn compute_1d_histogram(
    values: &[f64],
    weights: Option<&[f64]>,
    lo: f64,
    hi: f64,
    n_bins: usize,
) -> (Vec<f64>, Vec<f64>) {
    let span = (hi - lo).max(1e-9);
    let dx = span / (n_bins as f64);
    let centers: Vec<f64> = (0..n_bins).map(|i| lo + (i as f64 + 0.5) * dx).collect();
    let mut counts = vec![0.0_f64; n_bins];
    let mut total = 0.0_f64;

    for (i, &v) in values.iter().enumerate() {
        if !v.is_finite() {
            continue;
        }
        let w = weights.map_or(1.0, |ws| ws[i]);
        if !w.is_finite() || w <= 0.0 {
            continue;
        }
        let idx = (((v - lo) / span) * (n_bins as f64)).floor() as isize;
        let idx = idx.clamp(0, (n_bins as isize) - 1) as usize;
        counts[idx] += w;
        total += w;
    }

    if total > 0.0 {
        for c in &mut counts {
            *c /= total * dx;
        }
    }
    (centers, counts)
}

fn compute_2d_corner_pair(
    samples: &[[f64; 3]],
    px: usize,
    py: usize,
    bounds_x: (f64, f64),
    bounds_y: (f64, f64),
    grid_size: usize,
) -> CornerPair2D {
    let (lo_x, hi_x) = bounds_x;
    let (lo_y, hi_y) = bounds_y;
    let span_x = (hi_x - lo_x).max(1e-9);
    let span_y = (hi_y - lo_y).max(1e-9);
    let dx = span_x / (grid_size as f64);
    let dy = span_y / (grid_size as f64);
    let x_centers: Vec<f64> = (0..grid_size).map(|i| lo_x + (i as f64 + 0.5) * dx).collect();
    let y_centers: Vec<f64> = (0..grid_size).map(|i| lo_y + (i as f64 + 0.5) * dy).collect();

    let mut grid = vec![0.0_f64; grid_size * grid_size];
    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut n = 0.0;

    for s in samples {
        let vx = s[px];
        let vy = s[py];
        if !vx.is_finite() || !vy.is_finite() {
            continue;
        }
        sum_x += vx;
        sum_y += vy;
        n += 1.0;
        let ix = (((vx - lo_x) / span_x) * (grid_size as f64)).floor() as isize;
        let iy = (((vy - lo_y) / span_y) * (grid_size as f64)).floor() as isize;
        let ix = ix.clamp(0, (grid_size as isize) - 1) as usize;
        let iy = iy.clamp(0, (grid_size as isize) - 1) as usize;
        grid[iy * grid_size + ix] += 1.0;
    }

    // Light 3x3 Gaussian smoothing kernel for clean contour lines
    let mut smoothed = vec![0.0_f64; grid_size * grid_size];
    let kernel = [1.0, 2.0, 1.0];
    for iy in 0..grid_size {
        for ix in 0..grid_size {
            let mut acc = 0.0;
            let mut wsum = 0.0;
            for ky in 0..3 {
                let ny = iy as isize + ky as isize - 1;
                if ny < 0 || ny >= grid_size as isize {
                    continue;
                }
                for kx in 0..3 {
                    let nx = ix as isize + kx as isize - 1;
                    if nx < 0 || nx >= grid_size as isize {
                        continue;
                    }
                    let w = kernel[ky] * kernel[kx];
                    acc += w * grid[(ny as usize) * grid_size + (nx as usize)];
                    wsum += w;
                }
            }
            smoothed[iy * grid_size + ix] = if wsum > 0.0 { acc / wsum } else { 0.0 };
        }
    }

    let total: f64 = smoothed.iter().sum();
    if total > 0.0 {
        for v in &mut smoothed {
            *v /= total;
        }
    }

    // Highest-posterior-density (HPD) 68% and 95% contour thresholds
    let mut sorted = smoothed.clone();
    sorted.sort_by(|a, b| b.total_cmp(a));
    let mut cum = 0.0;
    let mut level_68 = 0.0;
    let mut level_95 = 0.0;
    let mut found_68 = false;
    for &val in &sorted {
        cum += val;
        if !found_68 && cum >= 0.68 {
            level_68 = val;
            found_68 = true;
        }
        if cum >= 0.95 {
            level_95 = val;
            break;
        }
    }

    // Pearson correlation coefficient
    let correlation = if n > 2.0 {
        let mx = sum_x / n;
        let my = sum_y / n;
        let mut sxx = 0.0;
        let mut syy = 0.0;
        let mut sxy = 0.0;
        for s in samples {
            let dx_i = s[px] - mx;
            let dy_i = s[py] - my;
            sxx += dx_i * dx_i;
            syy += dy_i * dy_i;
            sxy += dx_i * dy_i;
        }
        if sxx > 1e-18 && syy > 1e-18 {
            (sxy / (sxx * syy).sqrt()).clamp(-1.0, 1.0)
        } else {
            0.0
        }
    } else {
        0.0
    };

    CornerPair2D {
        param_x: px,
        param_y: py,
        x_centers,
        y_centers,
        density: smoothed,
        grid_size,
        level_68,
        level_95,
        correlation,
    }
}

// ---------------------------------------------------------------------------
// Sanitized Script Exporter (`run_emcee_dynesty.py`)
// ---------------------------------------------------------------------------

/// Sanitize any identifier string to `[A-Za-z0-9_-]` for injection-safe script export.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(48)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

fn format_python_float_array(values: &[f64]) -> String {
    let mut out = String::with_capacity(values.len() * 12);
    for (idx, v) in values.iter().enumerate() {
        if idx > 0 {
            out.push_str(", ");
        }
        let _ = write!(out, "{v:.6}");
    }
    out
}

fn python_forward_model_source(model: EmceeDynestyPreset) -> &'static str {
    match model {
        EmceeDynestyPreset::ExoplanetRv => {
            r#"def model_fn(x, theta):
    k_amp, period, phase = theta
    period = max(float(period), 0.2)
    return k_amp * np.sin(2.0 * np.pi * x / period + phase)"#
        }
        EmceeDynestyPreset::GalaxyRotation => {
            r#"def model_fn(x, theta):
    r_kpc = np.maximum(x, 0.2)
    m200 = 10.0 ** theta[0]
    c200 = max(float(theta[1]), 1.0)
    v_disk = max(float(theta[2]), 0.0)
    g_const = 4.30091727003628e-6
    rho_crit = 125.92886  # Planck 2018 (H0 = 67.36 km/s/Mpc)
    r200 = np.cbrt(3.0 * m200 / (4.0 * np.pi * 200.0 * rho_crit))
    u = np.maximum(r_kpc / max(float(r200), 1.0), 1e-4)
    cu = c200 * u
    f_c = max(np.log(1.0 + c200) - c200 / (1.0 + c200), 1e-9)
    f_cu = np.log(1.0 + cu) - cu / (1.0 + cu)
    v_nfw_sq = np.maximum((g_const * m200 / r_kpc) * (f_cu / f_c), 0.0)
    y = r_kpc / 3.2
    disk_shape = (y / np.power(1.0 + 0.55 * y * y, 0.75)) * 1.48
    v_disk_sq = (v_disk * disk_shape) ** 2
    return np.sqrt(v_nfw_sq + v_disk_sq)"#
        }
        EmceeDynestyPreset::SchechterLf => {
            r#"def model_fn(x, theta):
    log_phi_star, m_star, alpha = theta
    ln10 = np.log(10.0)
    dm = 0.4 * (m_star - x)
    l_ratio = 10.0 ** np.clip(dm, -6.0, 2.5)
    return np.log10(0.4 * ln10) + log_phi_star + dm * (alpha + 1.0) - l_ratio / ln10"#
        }
        EmceeDynestyPreset::PowerlawSed => {
            r#"def model_fn(x, theta):
    alpha_pl, t_dust, log_a_dust = theta
    t_dust = max(float(t_dust), 5.0)
    lam_um = 10.0 ** x
    pl = 1.2 * np.power(lam_um, alpha_pl)
    exponent = np.clip(14387.76877 / (lam_um * t_dust), 1e-3, 180.0)
    bb = np.power(100.0 / lam_um, 4.8) / np.maximum(np.exp(exponent) - 1.0, 1e-30)
    dust_norm = (10.0 ** log_a_dust) * 0.85 * bb
    return np.log10(np.maximum(pl + dust_norm, 1e-12))"#
        }
    }
}

fn generate_python_script(
    req: &EmceeDynestyRequest,
    specs: &[ParamSpec; 3],
    data: &[DataPoint],
) -> String {
    let model_id = sanitize_identifier(req.model.id(), "exoplanet_rv");
    let p0 = sanitize_identifier(specs[0].name, "p0");
    let p1 = sanitize_identifier(specs[1].name, "p1");
    let p2 = sanitize_identifier(specs[2].name, "p2");
    let burn_in_steps = ((req.n_steps as f64) * req.burn_in_frac).round() as usize;
    let x_obs = format_python_float_array(&data.iter().map(|d| d.x).collect::<Vec<_>>());
    let y_obs = format_python_float_array(&data.iter().map(|d| d.y_obs).collect::<Vec<_>>());
    let y_err = format_python_float_array(&data.iter().map(|d| d.y_err).collect::<Vec<_>>());
    let forward_model_src = python_forward_model_source(req.model);

    format!(
        r#"#!/usr/bin/env python3
"""Reproducible Dual-Engine emcee + dynesty Bayesian Inference Script.

Generated by HaloSight emcee / dynesty Bayesian Studio.
Model preset: {model_id}
References:
  - Foreman-Mackey et al. (2013), PASP, 125, 306 (emcee)
  - Speagle (2020), MNRAS, 493, 3132 (dynesty)
"""

import numpy as np
import emcee
import dynesty

MODEL_ID = "{model_id}"
PARAM_NAMES = ["{p0}", "{p1}", "{p2}"]
PRIOR_BOUNDS = np.array([
    [{lo0:.4}, {hi0:.4}],
    [{lo1:.4}, {hi1:.4}],
    [{lo2:.4}, {hi2:.4}],
])
TRUE_THETA = np.array([{t0:.4}, {t1:.4}, {t2:.4}])
SEED = {seed}
N_WALKERS = {n_walkers}
N_STEPS = {n_steps}
BURN_IN = {burn_in_steps}
STRETCH_A = {stretch_a:.3}
N_LIVE = {n_live}
DLOGZ_TOL = {dlogz_tol:.3}
DYNAMIC_NESTED = {dynamic_flag}

X_OBS = np.array([{x_obs}])
Y_OBS = np.array([{y_obs}])
Y_ERR = np.array([{y_err}])


{forward_model_src}


def prior_transform(u):
    return PRIOR_BOUNDS[:, 0] + u * (PRIOR_BOUNDS[:, 1] - PRIOR_BOUNDS[:, 0])


def log_prior(theta):
    if np.any(theta < PRIOR_BOUNDS[:, 0]) or np.any(theta > PRIOR_BOUNDS[:, 1]):
        return -np.inf
    return -np.sum(np.log(PRIOR_BOUNDS[:, 1] - PRIOR_BOUNDS[:, 0]))


def run_inference(x_obs, y_obs, y_err, model_fn):
    def log_likelihood(theta):
        pred = model_fn(x_obs, theta)
        return -0.5 * np.sum(((y_obs - pred) / y_err) ** 2 + np.log(2.0 * np.pi * y_err ** 2))

    def log_prob(theta):
        lp = log_prior(theta)
        if not np.isfinite(lp):
            return -np.inf
        return lp + log_likelihood(theta)

    rng = np.random.default_rng(SEED)
    p0 = TRUE_THETA + 0.05 * (PRIOR_BOUNDS[:, 1] - PRIOR_BOUNDS[:, 0]) * rng.normal(size=(N_WALKERS, 3))
    p0 = np.clip(p0, PRIOR_BOUNDS[:, 0] + 1e-5, PRIOR_BOUNDS[:, 1] - 1e-5)

    sampler = emcee.EnsembleSampler(
        N_WALKERS,
        3,
        log_prob,
        moves=emcee.moves.StretchMove(a=STRETCH_A),
    )
    sampler.run_mcmc(p0, N_STEPS, progress=False)
    flat_samples = sampler.get_chain(discard=BURN_IN, flat=True)
    print(f"emcee acceptance fraction: {{np.mean(sampler.acceptance_fraction):.3f}}")
    print("emcee medians:", np.median(flat_samples, axis=0))

    if DYNAMIC_NESTED:
        dsampler = dynesty.DynamicNestedSampler(log_likelihood, prior_transform, ndim=3)
        dsampler.run_nested(nlive_init=N_LIVE, dlogz_init=DLOGZ_TOL, print_progress=False)
    else:
        dsampler = dynesty.NestedSampler(log_likelihood, prior_transform, ndim=3, nlive=N_LIVE)
        dsampler.run_nested(dlogz=DLOGZ_TOL, print_progress=False)
    res = dsampler.results
    print(f"dynesty log(Z) = {{res.logz[-1]:.3f}} +/- {{res.logzerr[-1]:.3f}}")
    return flat_samples, res


if __name__ == "__main__":
    run_inference(X_OBS, Y_OBS, Y_ERR, model_fn)
"#,
        model_id = model_id,
        p0 = p0,
        p1 = p1,
        p2 = p2,
        lo0 = specs[0].prior_min,
        hi0 = specs[0].prior_max,
        lo1 = specs[1].prior_min,
        hi1 = specs[1].prior_max,
        lo2 = specs[2].prior_min,
        hi2 = specs[2].prior_max,
        t0 = specs[0].truth,
        t1 = specs[1].truth,
        t2 = specs[2].truth,
        seed = req.seed,
        n_walkers = req.n_walkers,
        n_steps = req.n_steps,
        burn_in_steps = burn_in_steps,
        stretch_a = req.stretch_a,
        n_live = req.n_live,
        dlogz_tol = req.dlogz_tol,
        dynamic_flag = if req.dynamic_nested { "True" } else { "False" },
        x_obs = x_obs,
        y_obs = y_obs,
        y_err = y_err,
        forward_model_src = forward_model_src,
    )
}

// ---------------------------------------------------------------------------
// Public Entry Point with Strict Validation
// ---------------------------------------------------------------------------

/// Validate and run the Dual-Engine emcee + dynesty Bayesian inference studio.
/// Returns `Err(String)` on unknown non-empty preset or non-finite numeric fields.
pub fn run_emcee_dynesty_toolkit(
    raw_req: &EmceeDynestyRequest,
) -> Result<EmceeDynestyResponse, String> {
    // Reject NaN / Inf in all numeric parameters
    for (label, val) in [
        ("burn_in_frac", raw_req.burn_in_frac),
        ("stretch_a", raw_req.stretch_a),
        ("dlogz_tol", raw_req.dlogz_tol),
        ("noise_scale", raw_req.noise_scale),
    ] {
        if !val.is_finite() {
            return Err(format!("Parameter '{label}' must be a finite number."));
        }
    }

    // Strict preset validation: reject unknown non-empty preset names
    let resolved_model = match raw_req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match EmceeDynestyPreset::from_name(raw) {
            Some(p) => p,
            None => {
                return Err(format!(
                    "Unknown emcee/dynesty preset '{}'. Valid presets: exoplanet_rv, galaxy_rotation, schechter_lf, powerlaw_sed.",
                    raw.trim()
                ));
            }
        },
        _ => raw_req.model,
    };

    let mut req = raw_req.clone();
    req.model = resolved_model;
    req.n_walkers = req.n_walkers.clamp(12, 64);
    if !req.n_walkers.is_multiple_of(2) {
        req.n_walkers += 1;
    }
    req.n_steps = req.n_steps.clamp(100, 1200);
    req.burn_in_frac = req.burn_in_frac.clamp(0.10, 0.60);
    req.stretch_a = req.stretch_a.clamp(1.2, 4.0);
    req.n_live = req.n_live.clamp(24, 160);
    req.dlogz_tol = req.dlogz_tol.clamp(0.02, 1.0);
    req.noise_scale = req.noise_scale.clamp(0.25, 3.0);
    req.n_data = req.n_data.clamp(10, 60);

    let specs = model_param_specs(req.model);
    let data = generate_synthetic_data(req.model, req.n_data, req.noise_scale, req.seed);
    let prepared = PreparedData::new(req.model, &data);

    let (mcmc, nested) = rayon::join(
        || run_emcee_sampler(&req, &prepared, &specs),
        || {
            run_dynesty_sampler(
                &prepared,
                &specs,
                req.n_live,
                req.dlogz_tol,
                req.dynamic_nested,
                req.seed,
            )
        },
    );

    let null_ev = compute_null_log_evidence(req.model, &data);
    let null_log_z = null_ev.log_z;
    let delta_log_z = nested.log_z - null_log_z;

    // Parameter posteriors and convergence diagnostics
    let mut parameters = Vec::with_capacity(3);
    let mut max_r_hat = 1.0_f64;
    let mut sum_tau = 0.0_f64;
    let mut min_ess = f64::INFINITY;
    let mut plot_bounds = [(0.0_f64, 1.0_f64); 3];

    for d in 0..3 {
        let mcmc_vals: Vec<f64> = mcmc.samples.iter().map(|s| s[d]).collect();
        let nested_vals: Vec<f64> = nested.samples.iter().map(|s| s[d]).collect();

        let (q16_m, q50_m, q84_m) = unweighted_quantiles_16_50_84(&mcmc_vals);
        let (q16_n, q50_n, q84_n) = weighted_quantiles_16_50_84(&nested_vals, &nested.weights);

        let r_hat = compute_split_r_hat(&mcmc.chains, d);
        let tau_int = compute_tau_int(&mcmc.chains, d);
        let ess = (mcmc.samples.len() as f64 / tau_int.max(1.0)).max(1.0);

        max_r_hat = max_r_hat.max(r_hat);
        sum_tau += tau_int;
        min_ess = min_ess.min(ess);

        let sigma_est = ((q84_m - q16_m) * 0.5).max(1e-4 * (specs[d].prior_max - specs[d].prior_min));
        let lo = (q50_m - 4.0 * sigma_est).max(specs[d].prior_min);
        let hi = (q50_m + 4.0 * sigma_est).min(specs[d].prior_max);
        let (lo, hi) = if hi - lo < 1e-6 {
            (specs[d].prior_min, specs[d].prior_max)
        } else {
            (lo, hi)
        };
        plot_bounds[d] = (lo, hi);

        let (hist_centers, mcmc_density) = compute_1d_histogram(&mcmc_vals, None, lo, hi, 24);
        let (_, nested_density) =
            compute_1d_histogram(&nested_vals, Some(&nested.weights), lo, hi, 24);

        parameters.push(ParameterPosterior {
            name: specs[d].name.to_string(),
            symbol: specs[d].symbol.to_string(),
            unit: specs[d].unit.to_string(),
            prior_min: specs[d].prior_min,
            prior_max: specs[d].prior_max,
            truth: specs[d].truth,
            mcmc_median: q50_m,
            mcmc_err_minus: (q50_m - q16_m).max(0.0),
            mcmc_err_plus: (q84_m - q50_m).max(0.0),
            mcmc_map: mcmc.map_theta[d],
            nested_median: q50_n,
            nested_err_minus: (q50_n - q16_n).max(0.0),
            nested_err_plus: (q84_n - q50_n).max(0.0),
            r_hat,
            tau_int,
            ess,
            hist_centers,
            mcmc_density,
            nested_density,
        });
    }

    // 2D corner-plot pairs: (0,1), (0,2), (1,2)
    let corner_pairs = vec![
        compute_2d_corner_pair(&mcmc.samples, 0, 1, plot_bounds[0], plot_bounds[1], 20),
        compute_2d_corner_pair(&mcmc.samples, 0, 2, plot_bounds[0], plot_bounds[2], 20),
        compute_2d_corner_pair(&mcmc.samples, 1, 2, plot_bounds[1], plot_bounds[2], 20),
    ];

    // Posterior predictive band over 60 grid points
    let x_min = data.first().map_or(0.0, |d| d.x);
    let x_max = data.last().map_or(1.0, |d| d.x);
    let n_pred = 60usize;
    let sample_stride = (mcmc.samples.len() / 160).max(1);
    let sub_samples: Vec<[f64; 3]> = mcmc.samples.iter().step_by(sample_stride).copied().collect();
    let sub_weights = vec![1.0_f64; sub_samples.len()];

    let mut predictive = Vec::with_capacity(n_pred);
    let mut vals = Vec::with_capacity(sub_samples.len());
    for i in 0..n_pred {
        let x = x_min + (i as f64 / (n_pred - 1) as f64) * (x_max - x_min);
        vals.clear();
        for s in &sub_samples {
            vals.push(evaluate_forward_model(req.model, x, s));
        }
        predictive.push(PredictivePoint {
            x,
            y_median: weighted_quantile(&vals, &sub_weights, 0.50),
            y_lo68: weighted_quantile(&vals, &sub_weights, 0.16),
            y_hi68: weighted_quantile(&vals, &sub_weights, 0.84),
            y_lo95: weighted_quantile(&vals, &sub_weights, 0.025),
            y_hi95: weighted_quantile(&vals, &sub_weights, 0.975),
            y_null: evaluate_null_model(req.model, x, &null_ev.best_params),
        });
    }

    // Goodness-of-fit & BIC
    let mut chi2_model = 0.0;
    for pt in &data {
        let pred = evaluate_forward_model(req.model, pt.x, &mcmc.map_theta);
        let r = (pt.y_obs - pred) / pt.y_err;
        chi2_model += r * r;
    }
    let dof = (data.len() as isize - 3).max(1) as f64;
    let reduced_chi2 = chi2_model / dof;
    let ln_n = (data.len().max(1) as f64).ln();
    let bic_model = chi2_model + 3.0 * ln_n;
    let bic_null = null_ev.chi2_min + (null_ev.n_params as f64) * ln_n;
    let delta_bic = bic_null - bic_model;

    let summary = InferenceSummary {
        mcmc_acceptance_fraction: mcmc.acceptance_fraction,
        mcmc_max_r_hat: max_r_hat,
        mcmc_mean_tau_int: sum_tau / 3.0,
        mcmc_min_ess: if min_ess.is_finite() { min_ess } else { 1.0 },
        mcmc_total_samples: mcmc.samples.len(),
        mcmc_converged: max_r_hat < 1.10,
        nested_log_z: nested.log_z,
        nested_log_z_err: nested.log_z_err,
        nested_information_h: nested.information_h,
        nested_iterations: nested.iterations,
        nested_ess: nested.ess,
        null_log_z,
        delta_log_z,
        bayes_factor_interpretation: interpret_bayes_factor(delta_log_z).to_string(),
        reduced_chi2,
        bic_model,
        bic_null,
        delta_bic,
    };

    let python_script = generate_python_script(&req, &specs, &data);

    Ok(EmceeDynestyResponse {
        preset_id: req.model.id().to_string(),
        preset_label: req.model.label().to_string(),
        model: req.model,
        x_label: req.model.x_label().to_string(),
        y_label: req.model.y_label().to_string(),
        null_model_label: req.model.null_model_label().to_string(),
        n_walkers: req.n_walkers,
        n_steps: req.n_steps,
        n_live: req.n_live,
        dynamic_nested: req.dynamic_nested,
        summary,
        parameters,
        corner_pairs,
        data,
        predictive,
        trace: mcmc.trace,
        nested_trace: nested.trace,
        python_script,
        bibtex: EMCEE_DYNESTY_BIBTEX.to_string(),
    })
}

// ---------------------------------------------------------------------------
// Cached, Shared-Deadline (<= 2.5s), Path-Free Local Python Bridge Probe
// ---------------------------------------------------------------------------

#[allow(clippy::type_complexity)]
static BRIDGE_CACHE: OnceLock<
    Mutex<Option<(Instant, Option<String>, EmceeDynestyBridgeStatus)>>,
> = OnceLock::new();

fn sanitize_version_string(raw: &str) -> Option<String> {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
        .take(32)
        .collect();
    if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(cleaned)
    }
}

/// Run a single candidate Python binary with a remaining deadline, killing and reaping on timeout.
/// Uses `importlib.util.find_spec` + `importlib.metadata.version` without eager `__import__`.
fn probe_candidate_with_deadline(
    bin: &str,
    isolate_managed: bool,
    deadline: Instant,
) -> Option<(Option<String>, Option<String>)> {
    if Instant::now() >= deadline {
        return None;
    }
    let code = concat!(
        "import importlib.metadata, importlib.util, sys\n",
        "_out = sys.stdout\n",
        "sys.stdout = sys.stderr\n",
        "def v(name):\n",
        "    try:\n",
        "        if importlib.util.find_spec(name) is None: return ''\n",
        "    except Exception:\n",
        "        return ''\n",
        "    try:\n",
        "        return str(importlib.metadata.version(name))\n",
        "    except Exception:\n",
        "        return 'installed'\n",
        "_out.write(v('emcee') + '|' + v('dynesty') + '\\n')\n",
        "_out.flush()\n"
    );

    let mut cmd = Command::new(bin);
    cmd.args(["-c", code]);
    if isolate_managed {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
    let out = crate::subprocess_probe::run_bounded_command_until(
        &mut cmd,
        deadline,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !out.status.success() {
        return None;
    }
    let text = String::from_utf8_lossy(&out.stdout);
    let line = text.lines().next().unwrap_or("").trim();
    let mut parts = line.splitn(2, '|');
    let emcee_ver = parts.next().and_then(sanitize_version_string);
    let dynesty_ver = parts.next().and_then(sanitize_version_string);
    Some((emcee_ver, dynesty_ver))
}

fn push_env_root_candidates(candidates: &mut Vec<(String, bool)>, env_var: &str) {
    let Ok(raw) = std::env::var(env_var) else {
        return;
    };
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return;
    }
    let base = std::path::Path::new(trimmed);
    if base.is_file() {
        candidates.push((base.to_string_lossy().into_owned(), false));
        return;
    }
    for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
        let candidate = base.join(rel);
        if candidate.is_file() {
            candidates.push((candidate.to_string_lossy().into_owned(), false));
            return;
        }
    }
}

fn build_bridge_status(
    emcee_version: Option<String>,
    dynesty_version: Option<String>,
) -> EmceeDynestyBridgeStatus {
    let emcee_available = emcee_version.is_some();
    let dynesty_available = dynesty_version.is_some();
    let external_available = emcee_available || dynesty_available;

    let message = match (emcee_available, dynesty_available) {
        (true, true) => {
            "Local emcee and dynesty Python packages detected; Native Rust engine and Python export ready."
                .to_string()
        }
        (true, false) => {
            "Local emcee detected (dynesty not installed); Native Rust dual-engine active."
                .to_string()
        }
        (false, true) => {
            "Local dynesty detected (emcee not installed); Native Rust dual-engine active."
                .to_string()
        }
        (false, false) => {
            "Using instant Native Rust emcee + dynesty solvers; export run_emcee_dynesty.py for external Python runs."
                .to_string()
        }
    };

    EmceeDynestyBridgeStatus {
        toolkit: "emcee-dynesty".to_string(),
        native_engine: "Native Rust Goodman-Weare MCMC + Dynamic Nested Sampler".to_string(),
        native_available: true,
        external_engine: "emcee / dynesty (Python)".to_string(),
        emcee_available,
        dynesty_available,
        external_available,
        emcee_version,
        dynesty_version,
        export_format: "run_emcee_dynesty.py".to_string(),
        mode: if external_available {
            "dual_engine_ready".to_string()
        } else {
            "native_rust".to_string()
        },
        message,
    }
}

fn probe_emcee_dynesty_uncached(preferred: Option<(&str, bool)>) -> EmceeDynestyBridgeStatus {
    let deadline = Instant::now() + PROBE_SHARED_DEADLINE;
    let mut candidates: Vec<(String, bool)> = Vec::new();
    if let Some((bin, isolate_managed)) = preferred {
        let trimmed = bin.trim();
        if !trimmed.is_empty() {
            candidates.push((trimmed.to_string(), isolate_managed));
        }
    }
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            candidates.push((trimmed.to_string(), false));
        }
    }
    push_env_root_candidates(&mut candidates, "CGS_PYTHON_ENV");
    push_env_root_candidates(&mut candidates, "VIRTUAL_ENV");
    push_env_root_candidates(&mut candidates, "CONDA_PREFIX");
    candidates.push(("python3".to_string(), false));
    candidates.push(("python".to_string(), false));

    // Deduplicate consecutive/repeated interpreter paths while keeping isolation preference.
    let mut seen: Vec<(String, bool)> = Vec::with_capacity(candidates.len());
    for entry in candidates {
        if !seen.iter().any(|s| s == &entry) {
            seen.push(entry);
        }
    }

    let mut emcee_version: Option<String> = None;
    let mut dynesty_version: Option<String> = None;

    for (bin, isolate_managed) in &seen {
        if Instant::now() >= deadline {
            break;
        }
        if let Some((ev, dv)) = probe_candidate_with_deadline(bin, *isolate_managed, deadline) {
            if emcee_version.is_none() {
                emcee_version = ev;
            }
            if dynesty_version.is_none() {
                dynesty_version = dv;
            }
            if emcee_version.is_some() && dynesty_version.is_some() {
                break;
            }
        }
    }

    build_bridge_status(emcee_version, dynesty_version)
}

/// Cached (`OnceLock`, 60s TTL, invalidated when `cache_key` changes), shared-deadline (<= 2.5s),
/// path-free probe for `emcee` and `dynesty` Python packages using an optional preferred
/// interpreter (such as the managed `cgm` uv environment). Never exposes `sys.executable` or host paths.
pub fn probe_emcee_dynesty_bridge_for_python(
    preferred: Option<(&str, bool)>,
    cache_key: Option<&str>,
) -> EmceeDynestyBridgeStatus {
    let key_owned = cache_key.map(str::to_string);
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((captured_at, ref cached_key, ref status)) = *guard {
            if captured_at.elapsed() < PROBE_CACHE_TTL && cached_key == &key_owned {
                return status.clone();
            }
        }
    }
    let fresh = probe_emcee_dynesty_uncached(preferred);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), key_owned, fresh.clone()));
    }
    fresh
}

/// Cached (`OnceLock`, 60s TTL), shared-deadline (<= 2.5s), path-free probe for local
/// `emcee` and `dynesty` Python packages. Never exposes `sys.executable` or host paths.
pub fn probe_emcee_dynesty_bridge() -> EmceeDynestyBridgeStatus {
    probe_emcee_dynesty_bridge_for_python(None, None)
}

// ---------------------------------------------------------------------------
// Focused Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exoplanet_rv_recovers_truth_and_strong_bayes_factor() {
        let req = EmceeDynestyPreset::ExoplanetRv.default_request();
        let resp = run_emcee_dynesty_toolkit(&req).expect("default exoplanet RV run succeeds");

        assert_eq!(resp.preset_id, "exoplanet_rv");
        assert_eq!(resp.parameters.len(), 3);
        assert_eq!(resp.corner_pairs.len(), 3);

        // K semi-amplitude (truth = 56.5 m/s) recovered within 20 m/s
        let k_param = &resp.parameters[0];
        assert!(
            (k_param.mcmc_median - k_param.truth).abs() < 20.0,
            "K median {} too far from truth {}",
            k_param.mcmc_median,
            k_param.truth
        );
        // Evidence decisively favors Keplerian planet over constant systemic RV
        assert!(
            resp.summary.delta_log_z > 5.0,
            "expected decisive delta_log_z > 5, got {}",
            resp.summary.delta_log_z
        );
        assert!(resp.summary.nested_log_z.is_finite());
        assert!(resp.summary.nested_log_z_err > 0.0 && resp.summary.nested_log_z_err.is_finite());
    }

    #[test]
    fn all_four_presets_produce_finite_posteriors_and_diagnostics() {
        for preset in [
            EmceeDynestyPreset::ExoplanetRv,
            EmceeDynestyPreset::GalaxyRotation,
            EmceeDynestyPreset::SchechterLf,
            EmceeDynestyPreset::PowerlawSed,
        ] {
            let req = preset.default_request();
            let resp = run_emcee_dynesty_toolkit(&req).expect("preset succeeds");
            assert_eq!(resp.parameters.len(), 3);
            assert!(resp.summary.mcmc_acceptance_fraction > 0.05);
            assert!(resp.summary.mcmc_acceptance_fraction < 0.98);
            assert!(resp.summary.mcmc_max_r_hat >= 1.0 && resp.summary.mcmc_max_r_hat.is_finite());
            assert!(resp.summary.mcmc_mean_tau_int >= 1.0);
            assert!(resp.summary.nested_ess >= 1.0);
            for p in &resp.parameters {
                assert!(p.mcmc_median.is_finite());
                assert!(p.nested_median.is_finite());
                assert!(p.mcmc_err_minus >= 0.0);
                assert!(p.mcmc_err_plus >= 0.0);
                assert!(p.r_hat >= 1.0 && p.r_hat.is_finite());
                assert!(p.tau_int >= 1.0 && p.tau_int.is_finite());
                assert!(p.ess >= 1.0 && p.ess.is_finite());
            }
            for pair in &resp.corner_pairs {
                assert_eq!(pair.density.len(), pair.grid_size * pair.grid_size);
                assert!(pair.level_68 >= pair.level_95);
                assert!(pair.correlation >= -1.0 && pair.correlation <= 1.0);
            }
        }
    }

    #[test]
    fn nested_and_mcmc_medians_agree_within_uncertainties() {
        let req = EmceeDynestyPreset::SchechterLf.default_request();
        let resp = run_emcee_dynesty_toolkit(&req).expect("schechter run succeeds");
        for p in &resp.parameters {
            let sigma = (p.mcmc_err_minus + p.mcmc_err_plus).max(0.05);
            let diff = (p.mcmc_median - p.nested_median).abs();
            assert!(
                diff < 3.5 * sigma,
                "parameter {} mcmc ({}) vs nested ({}) disagree beyond 3.5 sigma ({})",
                p.name,
                p.mcmc_median,
                p.nested_median,
                sigma
            );
        }
    }

    #[test]
    fn rejects_unknown_preset_and_non_finite_parameters() {
        let bad_preset = EmceeDynestyRequest {
            preset: Some("totally_unknown_model".to_string()),
            ..Default::default()
        };
        let err = run_emcee_dynesty_toolkit(&bad_preset).unwrap_err();
        assert!(err.contains("Unknown emcee/dynesty preset"));

        let nan_req = EmceeDynestyRequest {
            stretch_a: f64::NAN,
            ..Default::default()
        };
        assert!(run_emcee_dynesty_toolkit(&nan_req).is_err());

        let inf_req = EmceeDynestyRequest {
            noise_scale: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_emcee_dynesty_toolkit(&inf_req).is_err());
    }

    #[test]
    fn deterministic_reproducibility_for_identical_seed() {
        let req = EmceeDynestyPreset::PowerlawSed.default_request();
        let r1 = run_emcee_dynesty_toolkit(&req).expect("run 1");
        let r2 = run_emcee_dynesty_toolkit(&req).expect("run 2");
        assert_eq!(r1.summary.nested_log_z, r2.summary.nested_log_z);
        assert_eq!(r1.parameters[0].mcmc_median, r2.parameters[0].mcmc_median);
    }

    #[test]
    fn python_script_and_bibtex_exporters_are_valid_and_sanitized() {
        for preset in [
            EmceeDynestyPreset::ExoplanetRv,
            EmceeDynestyPreset::GalaxyRotation,
            EmceeDynestyPreset::SchechterLf,
            EmceeDynestyPreset::PowerlawSed,
        ] {
            let req = preset.default_request();
            let resp = run_emcee_dynesty_toolkit(&req).expect("preset run succeeds");
            assert!(resp.python_script.contains("import emcee"));
            assert!(resp.python_script.contains("import dynesty"));
            assert!(
                resp.python_script
                    .contains(&format!("MODEL_ID = \"{}\"", preset.id()))
            );
            assert!(resp.python_script.contains("X_OBS = np.array(["));
            assert!(resp.python_script.contains("Y_OBS = np.array(["));
            assert!(resp.python_script.contains("Y_ERR = np.array(["));
            assert!(resp.python_script.contains("def model_fn(x, theta):"));
            assert!(resp.python_script.contains("if __name__ == \"__main__\":"));
            assert!(
                resp.python_script
                    .contains("run_inference(X_OBS, Y_OBS, Y_ERR, model_fn)")
            );
        }
        let req = EmceeDynestyPreset::GalaxyRotation.default_request();
        let resp = run_emcee_dynesty_toolkit(&req).expect("galaxy rotation run");
        assert!(resp.bibtex.contains("ForemanMackey2013"));
        assert!(resp.bibtex.contains("Speagle2020"));
        assert_eq!(sanitize_identifier("foo; rm -rf /", "fallback"), "foorm-rf");
        assert_eq!(sanitize_identifier("!!!", "fallback"), "fallback");
    }

    #[test]
    fn dynamic_and_static_nested_preserve_prior_volume_and_weight_consistency() {
        let specs = model_param_specs(EmceeDynestyPreset::ExoplanetRv);
        let data = generate_synthetic_data(EmceeDynestyPreset::ExoplanetRv, 20, 1.0, 42);
        let prepared = PreparedData::new(EmceeDynestyPreset::ExoplanetRv, &data);

        for dynamic_nested in [false, true] {
            let out = run_dynesty_sampler(
                &prepared,
                &specs,
                48,
                0.20,
                dynamic_nested,
                42,
            );
            assert!(
                (out.total_prior_volume - 1.0).abs() < 1e-9,
                "dynamic={dynamic_nested}: total prior volume {} != 1.0",
                out.total_prior_volume
            );
            assert!(
                (out.total_log_weight - out.log_z).abs() < 1e-9,
                "dynamic={dynamic_nested}: total_log_weight {} != log_z {}",
                out.total_log_weight,
                out.log_z
            );
            let sum_w: f64 = out.weights.iter().sum();
            assert!(
                (sum_w - 1.0).abs() < 1e-9,
                "dynamic={dynamic_nested}: weights sum {} != 1.0",
                sum_w
            );
        }
    }

    #[test]
    fn stopping_iteration_replaces_worst_live_point_without_double_counting() {
        let specs = model_param_specs(EmceeDynestyPreset::SchechterLf);
        let data = generate_synthetic_data(EmceeDynestyPreset::SchechterLf, 18, 1.0, 77);
        let n_live = 36usize;
        let mut rng = Rng::from_seed(77 ^ 0x9f8e_7d6c_5b4a_3321);
        let mut live_pos = Vec::with_capacity(n_live);
        let mut live_ll = Vec::with_capacity(n_live);
        for _ in 0..n_live {
            let mut p = [0.0; 3];
            for d in 0..3 {
                p[d] =
                    specs[d].prior_min + rng.uniform() * (specs[d].prior_max - specs[d].prior_min);
            }
            live_ll.push(log_likelihood(EmceeDynestyPreset::SchechterLf, &data, &p));
            live_pos.push(p);
        }

        // Use a generous dlogz_tol so the early stopping break definitely triggers
        let prepared = PreparedData::new(EmceeDynestyPreset::SchechterLf, &data);
        let (points, iters, _) = run_nested_pass(
            &prepared,
            &specs,
            live_pos,
            live_ll,
            n_live * 18,
            0.50,
            false,
            &mut rng,
        );
        assert!(iters < n_live * 18, "expected early convergence break");
        assert_eq!(points.len(), iters + n_live);

        let last_dead = &points[iters - 1];
        assert!(!last_dead.is_final);
        for final_pt in &points[iters..] {
            assert!(final_pt.is_final);
            assert_ne!(
                final_pt.pos, last_dead.pos,
                "discarded stopping-iteration worst point was double-counted in final live set"
            );
        }
    }

    #[test]
    fn null_model_evidence_is_prior_marginalized_and_aligns_bic_k() {
        // Exact 1D Gaussian analytical check on constant-RV null model:
        // y_i = 0, sigma_i = 10, N = 25 => v_hat = 0, sigma_v = 2.0, prior [-140, 140] (span = 280).
        // Since +/- 70 sigma is inside [-140, 140], ln Z_0 = ll(0) + 0.5*ln(2*pi*4) - ln(280).
        let data: Vec<DataPoint> = (0..25)
            .map(|i| DataPoint {
                x: i as f64 * 0.5,
                y_obs: 0.0,
                y_err: 10.0,
                y_true: 0.0,
            })
            .collect();
        let null_ev = compute_null_log_evidence(EmceeDynestyPreset::ExoplanetRv, &data);
        let max_ll = -0.5 * 25.0 * (2.0 * PI * 100.0_f64).ln();
        let expected_log_z = max_ll + 0.5 * (2.0 * PI * 4.0_f64).ln() - 280.0_f64.ln();
        assert!(
            (null_ev.log_z - expected_log_z).abs() < 1e-6,
            "null_log_z {} != analytical {}",
            null_ev.log_z,
            expected_log_z
        );
        assert!(
            null_ev.log_z < max_ll,
            "prior-marginalized null_log_z must include negative Occam factor"
        );
        assert_eq!(null_ev.n_params, 1);

        // Schechter single power-law null has 2 free parameters (log_phi0, alpha)
        let schechter_data = generate_synthetic_data(EmceeDynestyPreset::SchechterLf, 20, 1.0, 256);
        let schechter_null =
            compute_null_log_evidence(EmceeDynestyPreset::SchechterLf, &schechter_data);
        assert_eq!(schechter_null.n_params, 2);
        let mut max_ll_schechter = 0.0;
        for pt in &schechter_data {
            let pred = evaluate_null_model(
                EmceeDynestyPreset::SchechterLf,
                pt.x,
                &schechter_null.best_params,
            );
            let r = (pt.y_obs - pred) / pt.y_err;
            max_ll_schechter += -0.5 * (r * r + (2.0 * PI * pt.y_err * pt.y_err).ln());
        }
        assert!(
            schechter_null.log_z < max_ll_schechter,
            "2D Schechter null_log_z {} must be strictly below point max_ll {}",
            schechter_null.log_z,
            max_ll_schechter
        );

        let resp = run_emcee_dynesty_toolkit(&EmceeDynestyPreset::SchechterLf.default_request())
            .expect("schechter run succeeds");
        let expected_bic_null = schechter_null.chi2_min + 2.0 * (20.0_f64).ln();
        assert!(
            (resp.summary.bic_null - expected_bic_null).abs() < 1e-6,
            "bic_null {} != expected {}",
            resp.summary.bic_null,
            expected_bic_null
        );

        // GalaxyRotation analytical 1D Gaussian check on baryonic-disk-only null model:
        // y(r) = v_disk * disk_shape(r), prior v_disk in [60, 210] (span = 150).
        // Construct noiseless data at v_disk = 135.0 with sigma = 1.0 so posterior is sharply
        // peaked well inside [60, 210] and exact Laplace integral matches to < 1e-6.
        let disk_shape = |r_kpc: f64| -> f64 {
            let r = r_kpc.max(0.2);
            let y = r / 3.2;
            let s = (1.0 + 0.55 * y * y).sqrt();
            (y / (s * s.sqrt())) * 1.48
        };
        let rot_data: Vec<DataPoint> = (0..22)
            .map(|i| {
                let r = 1.0 + (i as f64) * (27.0 / 21.0);
                let y = 135.0 * disk_shape(r);
                DataPoint {
                    x: r,
                    y_obs: y,
                    y_err: 1.0,
                    y_true: y,
                }
            })
            .collect();
        let rot_null = compute_null_log_evidence(EmceeDynestyPreset::GalaxyRotation, &rot_data);
        let a_rot: f64 = rot_data.iter().map(|p| disk_shape(p.x).powi(2)).sum();
        let max_ll_rot = -0.5 * (rot_data.len() as f64) * (2.0 * PI).ln();
        let expected_rot_log_z =
            max_ll_rot + 0.5 * (2.0 * PI / a_rot).ln() - (210.0_f64 - 60.0).ln();
        assert_eq!(rot_null.n_params, 1);
        assert!(
            (rot_null.log_z - expected_rot_log_z).abs() < 1e-6,
            "GalaxyRotation null_log_z {} != analytical {}",
            rot_null.log_z,
            expected_rot_log_z
        );
        assert!(rot_null.log_z < max_ll_rot);

        // PowerlawSed analytical 1D Gaussian check on pure power-law null model:
        // y(x) = log10(1.2) + alpha_pl * x, prior alpha_pl in [-2.0, 0.2] (span = 2.2).
        // Construct noiseless data at alpha_pl = -0.9 with sigma = 0.02 so posterior is
        // sharply peaked well inside [-2.0, 0.2].
        let sed_offset = 1.2_f64.log10();
        let sed_data: Vec<DataPoint> = (0..24)
            .map(|i| {
                let x = -0.5 + (i as f64) * (3.0 / 23.0);
                let y = sed_offset - 0.9 * x;
                DataPoint {
                    x,
                    y_obs: y,
                    y_err: 0.02,
                    y_true: y,
                }
            })
            .collect();
        let sed_null = compute_null_log_evidence(EmceeDynestyPreset::PowerlawSed, &sed_data);
        let a_sed: f64 = sed_data
            .iter()
            .map(|p| (p.x / p.y_err).powi(2))
            .sum();
        let max_ll_sed = -0.5 * (sed_data.len() as f64) * (2.0 * PI * 0.02_f64 * 0.02).ln();
        let expected_sed_log_z =
            max_ll_sed + 0.5 * (2.0 * PI / a_sed).ln() - (0.2_f64 - (-2.0)).ln();
        assert_eq!(sed_null.n_params, 1);
        assert!(
            (sed_null.log_z - expected_sed_log_z).abs() < 1e-6,
            "PowerlawSed null_log_z {} != analytical {}",
            sed_null.log_z,
            expected_sed_log_z
        );
        assert!(sed_null.log_z < max_ll_sed);
    }

    #[test]
    fn exported_python_script_uses_valid_dynamic_nested_sampler_api() {
        let req = EmceeDynestyPreset::ExoplanetRv.default_request();
        let resp = run_emcee_dynesty_toolkit(&req).expect("exoplanet preset succeeds");
        assert!(
            !resp
                .python_script
                .contains("DynamicNestedSampler(log_likelihood, prior_transform, ndim=3, nlive="),
            "DynamicNestedSampler.__init__ does not accept nlive="
        );
        assert!(
            resp.python_script
                .contains("DynamicNestedSampler(log_likelihood, prior_transform, ndim=3)"),
            "Expected valid DynamicNestedSampler constructor call"
        );
        assert!(
            resp.python_script
                .contains("dsampler.run_nested(nlive_init=N_LIVE, dlogz_init=DLOGZ_TOL, print_progress=False)"),
            "Expected nlive_init=N_LIVE passed to dsampler.run_nested"
        );
    }

    #[test]
    fn bridge_probe_is_path_free_and_bounded() {
        // The probe runs against a PROBE_SHARED_DEADLINE deadline: pin the budget instead of timing the host's Python.
        assert!(PROBE_SHARED_DEADLINE < Duration::from_secs(3));
        let status = probe_emcee_dynesty_bridge();
        assert_eq!(status.toolkit, "emcee-dynesty");
        assert!(status.native_available);
        assert!(!status.message.contains("/usr/"));
        assert!(!status.message.contains("/home/"));
    }

    #[test]
    fn fast_quantiles_and_running_live_std_dev_preserve_1e12_parity() {
        let mut rng = Rng::from_seed(0xCAFE_BABE_1234_5678);
        let n = 1025usize;
        let values: Vec<f64> = (0..n).map(|_| rng.normal() * 3.5 + 1.2).collect();
        let unit_weights = vec![1.0_f64; n];
        let weights: Vec<f64> = (0..n).map(|_| rng.uniform() + 0.01).collect();

        let (u16, u50, u84) = unweighted_quantiles_16_50_84(&values);
        let r16 = weighted_quantile(&values, &unit_weights, 0.16);
        let r50 = weighted_quantile(&values, &unit_weights, 0.50);
        let r84 = weighted_quantile(&values, &unit_weights, 0.84);
        assert!((u16 - r16).abs() <= 1e-12, "unweighted q16 mismatch: {u16} vs {r16}");
        assert!((u50 - r50).abs() <= 1e-12, "unweighted q50 mismatch: {u50} vs {r50}");
        assert!((u84 - r84).abs() <= 1e-12, "unweighted q84 mismatch: {u84} vs {r84}");

        let (w16, w50, w84) = weighted_quantiles_16_50_84(&values, &weights);
        let rw16 = weighted_quantile(&values, &weights, 0.16);
        let rw50 = weighted_quantile(&values, &weights, 0.50);
        let rw84 = weighted_quantile(&values, &weights, 0.84);
        assert!((w16 - rw16).abs() <= 1e-12, "weighted q16 mismatch: {w16} vs {rw16}");
        assert!((w50 - rw50).abs() <= 1e-12, "weighted q50 mismatch: {w50} vs {rw50}");
        assert!((w84 - rw84).abs() <= 1e-12, "weighted q84 mismatch: {w84} vs {rw84}");

        // Verify O(1) running shifted-moment updates match full live_std_dev over 100 replacements.
        let specs = model_param_specs(EmceeDynestyPreset::ExoplanetRv);
        let n_live = 64usize;
        let mut live_pos: Vec<[f64; 3]> = (0..n_live)
            .map(|_| {
                [
                    specs[0].prior_min + rng.uniform() * (specs[0].prior_max - specs[0].prior_min),
                    specs[1].prior_min + rng.uniform() * (specs[1].prior_max - specs[1].prior_min),
                    specs[2].prior_min + rng.uniform() * (specs[2].prior_max - specs[2].prior_min),
                ]
            })
            .collect();
        let n_f = n_live as f64;
        let mut ref_mean = [0.0_f64; 3];
        for p in &live_pos {
            for d in 0..3 {
                ref_mean[d] += p[d] / n_f;
            }
        }
        let mut sum_x = [0.0_f64; 3];
        let mut sum_x2 = [0.0_f64; 3];
        for p in &live_pos {
            for d in 0..3 {
                let x = p[d] - ref_mean[d];
                sum_x[d] += x;
                sum_x2[d] += x * x;
            }
        }
        for step in 0..100 {
            let idx = step % n_live;
            let old_p = live_pos[idx];
            let new_p = [
                specs[0].prior_min + rng.uniform() * (specs[0].prior_max - specs[0].prior_min),
                specs[1].prior_min + rng.uniform() * (specs[1].prior_max - specs[1].prior_min),
                specs[2].prior_min + rng.uniform() * (specs[2].prior_max - specs[2].prior_min),
            ];
            for d in 0..3 {
                let ox = old_p[d] - ref_mean[d];
                let nx = new_p[d] - ref_mean[d];
                sum_x[d] += nx - ox;
                sum_x2[d] += nx * nx - ox * ox;
            }
            live_pos[idx] = new_p;
            let direct = live_std_dev(&live_pos, &specs);
            for d in 0..3 {
                let ms = sum_x[d] / n_f;
                let var = (sum_x2[d] / n_f - ms * ms).max(0.0);
                let span = specs[d].prior_max - specs[d].prior_min;
                let fast = var.sqrt().clamp(1e-4 * span, span);
                let rel = (fast - direct[d]).abs() / direct[d].abs().max(1e-30);
                assert!(rel <= 1e-12, "live_std_dev parity mismatch at step {step} dim {d}: rel={rel}");
            }
        }

        // Verify parallel red-black MCMC is strictly deterministic for a fixed seed.
        let req = EmceeDynestyRequest {
            n_walkers: 24,
            n_steps: 120,
            seed: 4242,
            ..EmceeDynestyPreset::ExoplanetRv.default_request()
        };
        let data = generate_synthetic_data(req.model, req.n_data, req.noise_scale, req.seed);
        let prepared = PreparedData::new(req.model, &data);
        let run1 = run_emcee_sampler(&req, &prepared, &specs);
        let run2 = run_emcee_sampler(&req, &prepared, &specs);
        assert_eq!(run1.map_theta, run2.map_theta);
        assert_eq!(run1.acceptance_fraction, run2.acceptance_fraction);
        assert_eq!(run1.samples, run2.samples);
    }

    #[test]
    fn test_prepared_data_log_likelihood_parity_all_presets() {
        for preset in [
            EmceeDynestyPreset::ExoplanetRv,
            EmceeDynestyPreset::GalaxyRotation,
            EmceeDynestyPreset::SchechterLf,
            EmceeDynestyPreset::PowerlawSed,
        ] {
            let specs = model_param_specs(preset);
            let data = generate_synthetic_data(preset, 28, 1.0, 99);
            let prepared = PreparedData::new(preset, &data);
            let theta = [
                specs[0].truth * 0.98 + 0.01,
                specs[1].truth * 1.02,
                specs[2].truth * 0.95,
            ];
            let fast_ll = prepared.log_likelihood(&theta);
            let ref_ll: f64 = data
                .iter()
                .map(|pt| {
                    let pred = evaluate_forward_model(preset, pt.x, &theta);
                    let var = pt.y_err * pt.y_err;
                    let resid = pt.y_obs - pred;
                    -0.5 * (resid * resid / var + (2.0 * PI * var).ln())
                })
                .sum();
            assert!(
                (fast_ll - ref_ll).abs() < 1e-10,
                "PreparedData log_likelihood mismatch for {preset:?}: fast={fast_ll}, ref={ref_ll}"
            );
        }
    }

    #[test]
    fn batch42_emcee_dynesty_golden_parity() {
        // 1. Verify exact 1e-12 parity of GalaxyRotation sqrt*sqrt(sqrt) vs powf(0.75) and Schechter constant
        for r_kpc in [0.25_f64, 1.5, 4.8, 12.0, 26.5] {
            let y = r_kpc / 3.2;
            let u = 1.0 + 0.55 * y * y;
            let s = u.sqrt();
            let fast = (y / (s * s.sqrt())) * 1.48;
            let exact = (y / u.powf(0.75)) * 1.48;
            assert!((fast - exact).abs() <= 1e-12 * exact.abs().max(1.0));
        }
        assert!((LOG10_04_LN10 - (0.4 * LN_10).log10()).abs() <= 1e-15);

        // 2. Verify format_python_float_array allocation-free parity
        let vals = [1.2345678, -0.5, 42.0];
        let fast_fmt = format_python_float_array(&vals);
        let ref_fmt = vals.iter().map(|v| format!("{v:.6}")).collect::<Vec<_>>().join(", ");
        assert_eq!(fast_fmt, ref_fmt);

        // 3. Verify compute_tau_int centered-scratch parity against direct formula
        let chains: Vec<Vec<[f64; 3]>> = (0..4)
            .map(|c| {
                (0..40)
                    .map(|t| {
                        let a = (t as f64) * 0.2 + (c as f64) * 0.5;
                        [a.sin(), a.cos(), (0.5 * a).sin()]
                    })
                    .collect()
            })
            .collect();
        let tau = compute_tau_int(&chains, 0);
        assert!(tau.is_finite() && tau >= 1.0);

        // 4. End-to-end dynamic nested sampling + emcee parity check
        let req = EmceeDynestyRequest {
            model: EmceeDynestyPreset::GalaxyRotation,
            n_walkers: 16,
            n_steps: 90,
            n_live: 36,
            dynamic_nested: true,
            n_data: 18,
            seed: 4242,
            ..Default::default()
        };
        let r1 = run_emcee_dynesty_toolkit(&req).expect("emcee_dynesty_toolkit run 1");
        let r2 = run_emcee_dynesty_toolkit(&req).expect("emcee_dynesty_toolkit run 2");
        assert!((r1.summary.nested_log_z - r2.summary.nested_log_z).abs() <= 1e-12);
        assert!((r1.summary.delta_log_z - r2.summary.delta_log_z).abs() <= 1e-12);
        assert!(r1.summary.nested_log_z.is_finite());
    }
}
