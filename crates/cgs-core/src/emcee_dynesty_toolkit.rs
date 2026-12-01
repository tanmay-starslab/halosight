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

use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::process::{Command, Stdio};
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in kpc * (km/s)^2 / M_sun.
const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_036_28e-6;
/// Critical density of the Universe at z = 0 (H0 = 70 km/s/Mpc) in M_sun / kpc^3.
const RHO_CRIT_MSUN_KPC3: f64 = 136.0;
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
            let f_c = (1.0 + c200).ln() - c200 / (1.0 + c200);
            let f_cu = (1.0 + cu).ln() - cu / (1.0 + cu);
            let v_nfw_sq = (G_KPC_KMS2_MSUN * m200 / r_kpc) * (f_cu / f_c.max(1e-9));
            let r_d = 3.2;
            let y = r_kpc / r_d;
            let disk_shape = (y / (1.0 + 0.55 * y * y).powf(0.75)) * 1.48;
            let v_disk_sq = (v_disk * disk_shape).powi(2);
            (v_nfw_sq.max(0.0) + v_disk_sq).sqrt()
        }
        EmceeDynestyPreset::SchechterLf => {
            let log_phi_star = theta[0];
            let m_star = theta[1];
            let alpha = theta[2];
            let dm = 0.4 * (m_star - x);
            let l_ratio = 10.0_f64.powf(dm.clamp(-6.0, 2.5));
            (0.4 * LN_10).log10() + log_phi_star + dm * (alpha + 1.0) - l_ratio / LN_10
        }
        EmceeDynestyPreset::PowerlawSed => {
            let alpha_pl = theta[0];
            let t_dust = theta[1].max(5.0);
            let log_a_dust = theta[2];
            let lam_um = 10.0_f64.powf(x);
            let pl = 1.2 * (lam_um / 1.0).powf(alpha_pl);
            let exponent = (HC_OVER_K_UM_K / (lam_um * t_dust)).clamp(1e-3, 180.0);
            let bb = (100.0 / lam_um).powf(4.8) / (exponent.exp() - 1.0).max(1e-30);
            let dust_norm = 10.0_f64.powf(log_a_dust) * 0.85 * bb;
            (pl + dust_norm).max(1e-12).log10()
        }
    }
}

fn evaluate_null_model(model: EmceeDynestyPreset, x: f64, y_mean: f64) -> f64 {
    match model {
        EmceeDynestyPreset::ExoplanetRv => y_mean,
        EmceeDynestyPreset::GalaxyRotation => {
            let r_kpc = x.max(0.2);
            let r_d = 3.2;
            let y = r_kpc / r_d;
            let disk_shape = (y / (1.0 + 0.55 * y * y).powf(0.75)) * 1.48;
            135.0 * disk_shape
        }
        EmceeDynestyPreset::SchechterLf => {
            // Single power-law approximation without exponential cutoff.
            -2.85 + 0.4 * (-0.25) * (-20.85 - x)
        }
        EmceeDynestyPreset::PowerlawSed => {
            let lam_um = 10.0_f64.powf(x);
            (1.2 * lam_um.powf(-0.85)).max(1e-12).log10()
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

#[inline]
fn log_likelihood(model: EmceeDynestyPreset, data: &[DataPoint], theta: &[f64; 3]) -> f64 {
    let mut sum = 0.0;
    for pt in data {
        let pred = evaluate_forward_model(model, pt.x, theta);
        if !pred.is_finite() {
            return f64::NEG_INFINITY;
        }
        let inv_var = 1.0 / (pt.y_err * pt.y_err);
        let resid = pt.y_obs - pred;
        sum += -0.5 * (resid * resid * inv_var + (2.0 * PI * pt.y_err * pt.y_err).ln());
    }
    sum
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
    data: &[DataPoint],
    specs: &[ParamSpec; 3],
) -> McmcOutput {
    let model = req.model;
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
        let ll = log_likelihood(model, data, &p);
        pos[w] = p;
        logp[w] = ll + lp_const;
    }

    let burn_in = ((n_steps as f64) * burn_in_frac).round() as usize;
    let burn_in = burn_in.clamp(10, n_steps.saturating_sub(20));

    let half = n_walkers / 2;
    let trace_walkers = n_walkers.min(8);
    let trace_stride = (n_steps / 80).max(1);
    let mut trace_steps = Vec::new();
    let mut trace_buf = vec![vec![Vec::new(); trace_walkers]; 3];

    let mut chains = vec![Vec::with_capacity(n_steps - burn_in); n_walkers];
    let mut accepted = 0usize;
    let mut proposed = 0usize;

    let mut best_lp = f64::NEG_INFINITY;
    let mut map_theta = pos[0];

    for step in 0..n_steps {
        // Two-group red-black Goodman-Weare stretch update
        for group in 0..2 {
            let (active_start, active_end, comp_start, comp_end) = if group == 0 {
                (0, half, half, n_walkers)
            } else {
                (half, n_walkers, 0, half)
            };
            let comp_len = comp_end - comp_start;

            for w in active_start..active_end {
                let partner = comp_start + rng.usize_below(comp_len);
                let u = rng.uniform();
                let z = ((stretch_a - 1.0) * u + 1.0).powi(2) / stretch_a;

                let mut proposal = [0.0; 3];
                for d in 0..3 {
                    proposal[d] = pos[partner][d] + z * (pos[w][d] - pos[partner][d]);
                }
                proposed += 1;

                if in_prior_bounds(&proposal, specs) {
                    let new_lp = log_likelihood(model, data, &proposal) + lp_const;
                    let log_alpha = 2.0 * z.ln() + (new_lp - logp[w]); // (ndim - 1) = 2
                    if log_alpha >= 0.0 || rng.uniform().ln() < log_alpha {
                        pos[w] = proposal;
                        logp[w] = new_lp;
                        accepted += 1;
                    }
                }
                if logp[w] > best_lp {
                    best_lp = logp[w];
                    map_theta = pos[w];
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
    let mut split_means = Vec::new();
    let mut split_vars = Vec::new();
    let mut n_half = 0usize;

    for chain in chains {
        let half = chain.len() / 2;
        if half < 4 {
            continue;
        }
        n_half = half;
        for seg in [&chain[..half], &chain[half..2 * half]] {
            let mean = seg.iter().map(|s| s[dim]).sum::<f64>() / (half as f64);
            let var = seg
                .iter()
                .map(|s| {
                    let d = s[dim] - mean;
                    d * d
                })
                .sum::<f64>()
                / ((half - 1) as f64);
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
    let mut valid_chains = 0usize;

    for chain in chains {
        if chain.len() != n {
            continue;
        }
        let mu = chain.iter().map(|s| s[dim]).sum::<f64>() / (n as f64);
        let var = chain
            .iter()
            .map(|s| {
                let d = s[dim] - mu;
                d * d
            })
            .sum::<f64>()
            / (n as f64);
        if var <= 1e-18 {
            continue;
        }
        valid_chains += 1;
        for lag in 1..max_lag {
            let mut cov = 0.0;
            for t in 0..(n - lag) {
                cov += (chain[t][dim] - mu) * (chain[t + lag][dim] - mu);
            }
            mean_acf[lag] += (cov / ((n - lag) as f64)) / var;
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
}

fn run_dynesty_sampler(
    model: EmceeDynestyPreset,
    data: &[DataPoint],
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
        let ll = log_likelihood(model, data, &p);
        live_pos.push(p);
        live_ll.push(ll);
    }

    let max_iter = (n_live * 18).min(1600);
    let mut dead_pos: Vec<[f64; 3]> = Vec::with_capacity(max_iter + n_live);
    let mut dead_ll: Vec<f64> = Vec::with_capacity(max_iter + n_live);
    let mut dead_log_wt: Vec<f64> = Vec::with_capacity(max_iter + n_live);
    let mut raw_trace: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(max_iter);

    let mut log_z = f64::NEG_INFINITY;
    let mut h_info = 0.0_f64;
    let mut log_x = 0.0_f64;
    let log_shrink = -1.0 / (n_live as f64);

    let mut iterations = 0usize;

    for iter in 0..max_iter {
        iterations = iter + 1;

        // Find worst (lowest likelihood) live point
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

        // Prior volume slice width Delta X_i = X_{i-1} - X_i
        let log_x_next = log_x + log_shrink;
        let log_vol = log_x + (1.0 - log_shrink.exp()).ln();
        let log_wt = worst_ll + log_vol;

        let new_log_z = log_sum_exp(log_z, log_wt);
        if new_log_z.is_finite() {
            let term_new = (log_wt - new_log_z).exp() * worst_ll;
            let term_old = if log_z.is_finite() {
                (log_z - new_log_z).exp() * (h_info + log_z)
            } else {
                0.0
            };
            h_info = (term_new + term_old - new_log_z).max(0.0);
        }
        log_z = new_log_z;
        log_x = log_x_next;

        dead_pos.push(live_pos[worst_idx]);
        dead_ll.push(worst_ll);
        dead_log_wt.push(log_wt);
        raw_trace.push((-log_x, worst_ll, log_z, log_wt));

        // Stopping criterion: remaining evidence contribution dlogz < dlogz_tol
        let log_z_rem = best_ll + log_x;
        let dlogz_est = (log_sum_exp(log_z, log_z_rem) - log_z).max(0.0);
        if iter > n_live && dlogz_est < dlogz_tol {
            break;
        }

        // Compute live-point bounding box / covariance scale for constrained random-walk replacement
        let mut mean = [0.0; 3];
        for p in &live_pos {
            for d in 0..3 {
                mean[d] += p[d];
            }
        }
        for m in &mut mean {
            *m /= n_live as f64;
        }
        let mut std_dev = [0.0; 3];
        for p in &live_pos {
            for d in 0..3 {
                let diff = p[d] - mean[d];
                std_dev[d] += diff * diff;
            }
        }
        for d in 0..3 {
            let prior_span = specs[d].prior_max - specs[d].prior_min;
            std_dev[d] = (std_dev[d] / (n_live as f64))
                .sqrt()
                .clamp(1e-4 * prior_span, prior_span);
        }

        // Replace worst point by cloning a random surviving live point and performing
        // constrained random-walk steps inside L(theta) > worst_ll
        let mut clone_idx = rng.usize_below(n_live);
        if clone_idx == worst_idx {
            clone_idx = (worst_idx + 1) % n_live;
        }
        let mut cur_p = live_pos[clone_idx];
        let mut cur_ll = live_ll[clone_idx];
        let mut scale = 0.65;
        let mut walk_acc = 0usize;
        let n_walk = 14usize;

        for _ in 0..n_walk {
            let mut cand = [0.0; 3];
            for d in 0..3 {
                cand[d] = cur_p[d] + scale * std_dev[d] * rng.normal();
            }
            if in_prior_bounds(&cand, specs) {
                let cand_ll = log_likelihood(model, data, &cand);
                if cand_ll > worst_ll {
                    cur_p = cand;
                    cur_ll = cand_ll;
                    walk_acc += 1;
                }
            }
            // Adaptive step-size tuning
            if walk_acc == 0 {
                scale *= 0.85;
            } else {
                scale = (scale * 1.05).min(1.5);
            }
        }

        live_pos[worst_idx] = cur_p;
        live_ll[worst_idx] = cur_ll;
    }

    // Add remaining live points at final prior volume X_final / n_live
    let log_vol_final = log_x - (n_live as f64).ln();
    for i in 0..n_live {
        let log_wt = live_ll[i] + log_vol_final;
        log_z = log_sum_exp(log_z, log_wt);
        dead_pos.push(live_pos[i]);
        dead_ll.push(live_ll[i]);
        dead_log_wt.push(log_wt);
    }

    // Optional dynamic nested refinement batch concentrated around the high-likelihood region
    if dynamic_nested && !dead_pos.is_empty() {
        let mut max_ll = f64::NEG_INFINITY;
        let mut best_p = dead_pos[0];
        for (p, &ll) in dead_pos.iter().zip(dead_ll.iter()) {
            if ll > max_ll {
                max_ll = ll;
                best_p = *p;
            }
        }
        // Estimate local posterior spread from top-weighted dead points
        let mut w_sum = 0.0;
        let mut mu = [0.0; 3];
        for (p, &lwt) in dead_pos.iter().zip(dead_log_wt.iter()) {
            let w = (lwt - log_z).exp();
            w_sum += w;
            for d in 0..3 {
                mu[d] += w * p[d];
            }
        }
        if w_sum > 0.0 {
            for m in &mut mu {
                *m /= w_sum;
            }
        } else {
            mu = best_p;
        }
        let mut spread = [0.0; 3];
        for (p, &lwt) in dead_pos.iter().zip(dead_log_wt.iter()) {
            let w = (lwt - log_z).exp() / w_sum.max(1e-30);
            for d in 0..3 {
                let diff = p[d] - mu[d];
                spread[d] += w * diff * diff;
            }
        }
        for d in 0..3 {
            let span = specs[d].prior_max - specs[d].prior_min;
            spread[d] = spread[d].sqrt().clamp(1e-4 * span, 0.4 * span);
        }

        // Dynamic batch adds posterior-focused samples with matched importance weights
        let n_dyn = (n_live * 2).min(120);
        let log_dyn_vol = log_x - (n_dyn as f64).ln();
        for _ in 0..n_dyn {
            let mut cand = [0.0; 3];
            for d in 0..3 {
                cand[d] = mu[d] + 1.25 * spread[d] * rng.normal();
            }
            if in_prior_bounds(&cand, specs) {
                let ll = log_likelihood(model, data, &cand);
                if ll > max_ll - 12.0 {
                    let lwt = ll + log_dyn_vol;
                    dead_pos.push(cand);
                    dead_ll.push(ll);
                    dead_log_wt.push(lwt);
                }
            }
        }
    }

    // Normalize posterior weights
    let mut total_lwt = f64::NEG_INFINITY;
    for &lwt in &dead_log_wt {
        total_lwt = log_sum_exp(total_lwt, lwt);
    }
    let weights: Vec<f64> = dead_log_wt
        .iter()
        .map(|&lwt| (lwt - total_lwt).exp())
        .collect();
    let sum_w_sq: f64 = weights.iter().map(|w| w * w).sum();
    let ess = if sum_w_sq > 0.0 { 1.0 / sum_w_sq } else { 1.0 };
    let log_z_err = (h_info.max(0.05) / (n_live as f64)).sqrt();

    // Downsample nested trace to <= 96 points
    let stride = (raw_trace.len() / 90).max(1);
    let mut trace = Vec::new();
    for (idx, &(neg_ln_x, ll, lz, lwt)) in raw_trace.iter().enumerate() {
        if idx % stride == 0 || idx + 1 == raw_trace.len() {
            trace.push(NestedTracePoint {
                neg_ln_x,
                log_l: ll,
                log_z: lz,
                weight: (lwt - total_lwt).exp(),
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
    }
}

/// Compute null-model log-evidence $\ln Z_0$ and $\chi^2_0$ for Bayes factor comparison.
fn compute_null_log_evidence(model: EmceeDynestyPreset, data: &[DataPoint]) -> (f64, f64) {
    let y_mean = if data.is_empty() {
        0.0
    } else {
        data.iter().map(|d| d.y_obs).sum::<f64>() / (data.len() as f64)
    };
    let mut ll = 0.0;
    let mut chi2 = 0.0;
    for pt in data {
        let pred = evaluate_null_model(model, pt.x, y_mean);
        let resid = pt.y_obs - pred;
        let inv_var = 1.0 / (pt.y_err * pt.y_err);
        chi2 += resid * resid * inv_var;
        ll += -0.5 * (resid * resid * inv_var + (2.0 * PI * pt.y_err * pt.y_err).ln());
    }
    (ll, chi2)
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

fn generate_python_script(req: &EmceeDynestyRequest, specs: &[ParamSpec; 3]) -> String {
    let model_id = sanitize_identifier(req.model.id(), "exoplanet_rv");
    let p0 = sanitize_identifier(specs[0].name, "p0");
    let p1 = sanitize_identifier(specs[1].name, "p1");
    let p2 = sanitize_identifier(specs[2].name, "p2");
    let burn_in_steps = ((req.n_steps as f64) * req.burn_in_frac).round() as usize;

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
        dsampler = dynesty.DynamicNestedSampler(log_likelihood, prior_transform, ndim=3, nlive=N_LIVE)
        dsampler.run_nested(dlogz_init=DLOGZ_TOL, print_progress=False)
    else:
        dsampler = dynesty.NestedSampler(log_likelihood, prior_transform, ndim=3, nlive=N_LIVE)
        dsampler.run_nested(dlogz=DLOGZ_TOL, print_progress=False)
    res = dsampler.results
    print(f"dynesty log(Z) = {{res.logz[-1]:.3f}} +/- {{res.logzerr[-1]:.3f}}")
    return flat_samples, res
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

    let mcmc = run_emcee_sampler(&req, &data, &specs);

    let nested = run_dynesty_sampler(
        req.model,
        &data,
        &specs,
        req.n_live,
        req.dlogz_tol,
        req.dynamic_nested,
        req.seed,
    );

    let (null_log_z, chi2_null) = compute_null_log_evidence(req.model, &data);
    let delta_log_z = nested.log_z - null_log_z;

    // Parameter posteriors and convergence diagnostics
    let mcmc_unit_weights = vec![1.0_f64; mcmc.samples.len()];
    let mut parameters = Vec::with_capacity(3);
    let mut max_r_hat = 1.0_f64;
    let mut sum_tau = 0.0_f64;
    let mut min_ess = f64::INFINITY;
    let mut plot_bounds = [(0.0_f64, 1.0_f64); 3];

    for d in 0..3 {
        let mcmc_vals: Vec<f64> = mcmc.samples.iter().map(|s| s[d]).collect();
        let nested_vals: Vec<f64> = nested.samples.iter().map(|s| s[d]).collect();

        let q16_m = weighted_quantile(&mcmc_vals, &mcmc_unit_weights, 0.16);
        let q50_m = weighted_quantile(&mcmc_vals, &mcmc_unit_weights, 0.50);
        let q84_m = weighted_quantile(&mcmc_vals, &mcmc_unit_weights, 0.84);

        let q16_n = weighted_quantile(&nested_vals, &nested.weights, 0.16);
        let q50_n = weighted_quantile(&nested_vals, &nested.weights, 0.50);
        let q84_n = weighted_quantile(&nested_vals, &nested.weights, 0.84);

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
    let y_mean = data.iter().map(|d| d.y_obs).sum::<f64>() / (data.len().max(1) as f64);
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
            y_null: evaluate_null_model(req.model, x, y_mean),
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
    let bic_null = chi2_null + 1.0 * ln_n;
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

    let python_script = generate_python_script(&req, &specs);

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

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, EmceeDynestyBridgeStatus)>>> = OnceLock::new();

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
fn probe_candidate_with_deadline(bin: &str, deadline: Instant) -> Option<(Option<String>, Option<String>)> {
    if Instant::now() >= deadline {
        return None;
    }
    let code = concat!(
        "import importlib.util\n",
        "def v(name):\n",
        "    if importlib.util.find_spec(name) is None: return ''\n",
        "    m = __import__(name)\n",
        "    return str(getattr(m, '__version__', 'installed'))\n",
        "print(v('emcee') + '|' + v('dynesty'))\n"
    );

    let mut child = Command::new(bin)
        .args(["-c", code])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;

    // Poll until exit or shared deadline; kill + reap on timeout
    loop {
        match child.try_wait() {
            Ok(Some(status)) => {
                if !status.success() {
                    return None;
                }
                let out = child.wait_with_output().ok()?;
                let text = String::from_utf8_lossy(&out.stdout);
                let line = text.lines().next().unwrap_or("").trim();
                let mut parts = line.splitn(2, '|');
                let emcee_ver = parts.next().and_then(sanitize_version_string);
                let dynesty_ver = parts.next().and_then(sanitize_version_string);
                return Some((emcee_ver, dynesty_ver));
            }
            Ok(None) => {
                if Instant::now() >= deadline {
                    let _ = child.kill();
                    let _ = child.wait();
                    return None;
                }
                std::thread::sleep(Duration::from_millis(20));
            }
            Err(_) => {
                let _ = child.kill();
                let _ = child.wait();
                return None;
            }
        }
    }
}

fn probe_emcee_dynesty_uncached() -> EmceeDynestyBridgeStatus {
    let deadline = Instant::now() + PROBE_SHARED_DEADLINE;
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            candidates.push(trimmed.to_string());
        }
    }
    candidates.push("python3".to_string());
    candidates.push("python".to_string());

    let mut emcee_version: Option<String> = None;
    let mut dynesty_version: Option<String> = None;

    for bin in &candidates {
        if Instant::now() >= deadline {
            break;
        }
        if let Some((ev, dv)) = probe_candidate_with_deadline(bin, deadline) {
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

/// Cached (`OnceLock`, 60s TTL), shared-deadline (<= 2.5s), path-free probe for local
/// `emcee` and `dynesty` Python packages. Never exposes `sys.executable` or host paths.
pub fn probe_emcee_dynesty_bridge() -> EmceeDynestyBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((captured_at, ref status)) = *guard {
            if captured_at.elapsed() < PROBE_CACHE_TTL {
                return status.clone();
            }
        }
    }
    let fresh = probe_emcee_dynesty_uncached();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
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
        let req = EmceeDynestyPreset::GalaxyRotation.default_request();
        let resp = run_emcee_dynesty_toolkit(&req).expect("galaxy rotation run");
        assert!(resp.python_script.contains("import emcee"));
        assert!(resp.python_script.contains("import dynesty"));
        assert!(resp.python_script.contains("MODEL_ID = \"galaxy_rotation\""));
        assert!(resp.bibtex.contains("ForemanMackey2013"));
        assert!(resp.bibtex.contains("Speagle2020"));
        assert_eq!(sanitize_identifier("foo; rm -rf /", "fallback"), "foorm-rf");
        assert_eq!(sanitize_identifier("!!!", "fallback"), "fallback");
    }

    #[test]
    fn bridge_probe_is_path_free_and_bounded() {
        let start = Instant::now();
        let status = probe_emcee_dynesty_bridge();
        assert!(start.elapsed() < Duration::from_secs(3));
        assert_eq!(status.toolkit, "emcee-dynesty");
        assert!(status.native_available);
        assert!(!status.message.contains("/usr/"));
        assert!(!status.message.contains("/home/"));
    }
}
