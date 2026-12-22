//! Wave 43B (GitHub Issue #179): Bayesian Photoionization & MCMC / Nested-Sampling
//! Absorber Inference Engine (`bayesian_absorber.rs`).
//!
//! Pure-Rust, zero-C-dependency, `rayon`-parallelized Bayesian inverse-modeling engine
//! operating directly on HaloSight's embedded 4D CLOUDY `c17.03 / FG11` and
//! `c23.01 / FG20` ionization grids (`crate::ionization`).
//!
//! Implements:
//! 1. **Censored Observational Log-Likelihood** (Fumagalli, O'Meara & Prochaska 2016,
//!    MNRAS 455, 4100; Prochaska et al. 2017, ApJ 837, 169) handling detections,
//!    non-detection upper limits, and saturated lower limits with an asymptotic
//!    `ln(0.5 * erfc(u))` tail expansion (zero `NaN` or `-inf` overflows).
//! 2. **Goodman & Weare (2010) Affine-Invariant Ensemble MCMC** (`emcee`-equivalent)
//!    with red-black parallel half-ensemble stretch moves, deterministic seeded PRNG,
//!    split Gelman-Rubin $\hat{R}$, acceptance fraction, integrated autocorrelation time
//!    $\tau_{\rm int}$, and effective sample size (ESS).
//! 3. **Skilling (2004) Nested Sampling** computing marginal likelihood
//!    $\ln \mathcal{Z} \pm \sigma_{\ln \mathcal{Z}}$, Kullback-Leibler information $H$,
//!    and Jeffreys-scale Bayes factors $\Delta \ln \mathcal{Z}$ comparing:
//!    - Single-Phase PIE (`CLOUDY c17.03 / FG11` vs `c23.01 / FG20`),
//!    - Two-Phase Multiphase (Cool PIE + Warm CIE/PIE in thermal pressure balance),
//!    - Pure Collisional Ionization Equilibrium (CIE).
//! 4. **Derived Physical Posteriors & Corner-Plot Statistics**: ionization parameter
//!    $\log U$, cloud thickness $\log(L/\mathrm{kpc})$, thermal pressure $\log(P/k_B)$,
//!    1D smooth KDE marginals, 2D 68%/95% HPD credible contour levels, posterior
//!    predictive column densities, and ApJ LaTeX / CSV exporters.

use crate::ionization::{
    log10_ion_fraction_with_model, FixedRedshiftCloudyLut, IonId, IonizationModel, LOGF_MIN,
    NH_MAX, NH_MIN, T_MAX, T_MIN, Z_MAX, Z_MIN,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, LN_2, LOG10_E, PI, SQRT_2};
use std::fmt::Write as _;

/// Speed of light in cm s^-1.
pub const C_LIGHT_CGS: f64 = 2.99792458e10;
/// Centimeters per kiloparsec.
pub const CM_PER_KPC: f64 = 3.085677581491367e21;
/// Log10(c [cm/s]).
const LOG10_C_CGS: f64 = 10.476820702927927;
/// Log10(cm / kpc).
const LOG10_CM_PER_KPC: f64 = 21.48935052651783;
/// Stretch-move scale parameter `a` (Goodman & Weare 2010 standard default).
const STRETCH_A: f64 = 2.0;

/// Measurement censoring flag for an observed ionic column density.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ObsCensorFlag {
    /// Gaussian detection $\log_{10} N_{\rm obs} \pm \sigma$.
    #[default]
    #[serde(alias = "det", alias = "detected")]
    Detection,
    /// Non-detection upper limit $\log_{10} N < \log_{10} N_{\rm lim}$ (1-sigma width $\sigma$).
    #[serde(alias = "upper", alias = "ul", alias = "ulim", alias = "<")]
    UpperLimit,
    /// Saturated lower limit $\log_{10} N > \log_{10} N_{\rm lim}$ (1-sigma width $\sigma$).
    #[serde(alias = "lower", alias = "ll", alias = "llim", alias = ">", alias = "saturated")]
    LowerLimit,
}

impl ObsCensorFlag {
    pub fn symbol(self) -> &'static str {
        match self {
            Self::Detection => "=",
            Self::UpperLimit => "<",
            Self::LowerLimit => ">",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Detection => "Detection",
            Self::UpperLimit => "Upper Limit (<)",
            Self::LowerLimit => "Lower Limit (> sat)",
        }
    }
}

/// A single observed ionic column-density constraint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonConstraint {
    /// Ion name (e.g. `"HI"`, `"MgII"`, `"SiII"`, `"SiIII"`, `"CIII"`, `"CIV"`, `"OVI"`).
    pub ion: String,
    /// Measured or limit $\log_{10}(N / \mathrm{cm}^{-2})$.
    pub log_n: f64,
    /// $1\sigma$ measurement uncertainty (or limit softness) in dex.
    #[serde(default = "default_sigma_dex")]
    pub sigma: f64,
    /// Censoring flag (`detection`, `upper_limit`, `lower_limit`).
    #[serde(default)]
    pub flag: ObsCensorFlag,
}

fn default_sigma_dex() -> f64 {
    0.10
}

/// Physical ionization model family for Bayesian inference & nested-sampling comparison.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AbsorberModelKind {
    /// Single-phase photoionization + collisional equilibrium slab on the CLOUDY grid.
    #[default]
    #[serde(alias = "single", alias = "single_phase", alias = "pie")]
    SinglePhasePie,
    /// Two-phase absorber: cool PIE cloud + warm CIE/PIE corona in pressure balance.
    #[serde(alias = "two_phase", alias = "multiphase", alias = "two_phase_pie")]
    TwoPhasePieCie,
    /// Pure collisional ionization equilibrium (high-density UVB-free limit).
    #[serde(alias = "cie", alias = "collisional")]
    PureCie,
}

impl AbsorberModelKind {
    pub fn id(self) -> &'static str {
        match self {
            Self::SinglePhasePie => "single_phase_pie",
            Self::TwoPhasePieCie => "two_phase_pie_cie",
            Self::PureCie => "pure_cie",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::SinglePhasePie => "Single-Phase PIE",
            Self::TwoPhasePieCie => "Two-Phase (Cool PIE + Warm CIE/PIE)",
            Self::PureCie => "Pure CIE",
        }
    }
}

/// Uniform prior box bounds for physical model parameters.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PriorBounds {
    #[serde(default = "default_nh_range")]
    pub log_nh: [f64; 2],
    #[serde(default = "default_z_range")]
    pub log_z: [f64; 2],
    #[serde(default = "default_t_range")]
    pub log_t: [f64; 2],
    #[serde(default = "default_nhi_range")]
    pub log_n_hi: [f64; 2],
    #[serde(default = "default_c_alpha_range")]
    pub c_alpha_dex: [f64; 2],
    #[serde(default = "default_t_warm_range")]
    pub log_t_warm: [f64; 2],
    #[serde(default = "default_nh_col_warm_range")]
    pub log_nh_col_warm: [f64; 2],
    #[serde(default = "default_nh_col_cie_range")]
    pub log_nh_col_cie: [f64; 2],
}

fn default_nh_range() -> [f64; 2] {
    [-5.5, 0.0]
}
fn default_z_range() -> [f64; 2] {
    [-3.0, 0.8]
}
fn default_t_range() -> [f64; 2] {
    [3.6, 5.2]
}
fn default_nhi_range() -> [f64; 2] {
    [13.0, 20.5]
}
fn default_c_alpha_range() -> [f64; 2] {
    [-0.8, 0.8]
}
fn default_t_warm_range() -> [f64; 2] {
    [4.9, 6.2]
}
fn default_nh_col_warm_range() -> [f64; 2] {
    [17.2, 21.2]
}
fn default_nh_col_cie_range() -> [f64; 2] {
    [16.0, 21.8]
}

impl Default for PriorBounds {
    fn default() -> Self {
        Self {
            log_nh: default_nh_range(),
            log_z: default_z_range(),
            log_t: default_t_range(),
            log_n_hi: default_nhi_range(),
            c_alpha_dex: default_c_alpha_range(),
            log_t_warm: default_t_warm_range(),
            log_nh_col_warm: default_nh_col_warm_range(),
            log_nh_col_cie: default_nh_col_cie_range(),
        }
    }
}

/// Request payload for `POST /api/bayesian/infer` (and `/api/bayes/infer-absorber`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BayesianInferRequest {
    /// Multi-ion observational column-density constraints.
    pub observations: Vec<IonConstraint>,
    /// Absorber redshift $z \in [0, 3]$.
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    /// CLOUDY grid identifier (`"c17-fg11"` or `"c23-fg20"`).
    #[serde(default = "default_cloudy_model")]
    pub cloudy_model: String,
    /// Physical model family (`single_phase_pie`, `two_phase_pie_cie`, `pure_cie`).
    #[serde(default)]
    pub model_kind: AbsorberModelKind,
    /// Optional non-solar $[\mathrm{C}/\alpha]$ abundance free parameter.
    #[serde(default)]
    pub fit_c_alpha: bool,
    /// Optional prior bounds override.
    #[serde(default)]
    pub priors: PriorBounds,
    /// Number of Goodman-Weare ensemble walkers (clamped to even integer in `[16, 128]`).
    #[serde(default = "default_n_walkers")]
    pub n_walkers: usize,
    /// Burn-in steps per walker (clamped to `[40, 2000]`).
    #[serde(default = "default_n_burn")]
    pub n_burn: usize,
    /// Production steps per walker (clamped to `[80, 4000]`).
    #[serde(default = "default_n_steps")]
    pub n_steps: usize,
    /// Deterministic PRNG seed.
    #[serde(default = "default_seed")]
    pub seed: u64,
    /// Whether to compute inline Skilling nested-sampling evidence for 1-phase vs 2-phase Bayes Factor.
    #[serde(default = "default_true")]
    pub compute_evidence: bool,
    /// Number of nested sampling live points when `compute_evidence` is true (clamped `[48, 400]`).
    #[serde(default = "default_n_live")]
    pub n_live: usize,
    /// Optional system label for table/export provenance.
    #[serde(default)]
    pub system_name: Option<String>,
}

fn default_redshift() -> f64 {
    0.20
}
fn default_cloudy_model() -> String {
    IonizationModel::Cloudy23Fg20.id().to_string()
}
fn default_n_walkers() -> usize {
    48
}
fn default_n_burn() -> usize {
    240
}
fn default_n_steps() -> usize {
    420
}
fn default_seed() -> u64 {
    42_043
}
fn default_true() -> bool {
    true
}
fn default_n_live() -> usize {
    120
}

/// Request payload for `POST /api/bayes/model-compare`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelCompareRequest {
    pub observations: Vec<IonConstraint>,
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    #[serde(default)]
    pub priors: PriorBounds,
    #[serde(default)]
    pub fit_c_alpha: bool,
    #[serde(default = "default_n_live_compare")]
    pub n_live: usize,
    #[serde(default = "default_seed")]
    pub seed: u64,
    #[serde(default)]
    pub system_name: Option<String>,
}

fn default_n_live_compare() -> usize {
    140
}

/// 1D marginalized posterior summary + KDE/histogram data for a single parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParameterPosterior {
    pub key: String,
    pub label: String,
    pub latex_label: String,
    pub unit: String,
    pub is_derived: bool,
    pub median: f64,
    pub mean: f64,
    pub std: f64,
    pub p16: f64,
    pub p84: f64,
    pub p025: f64,
    pub p975: f64,
    pub map_value: f64,
    pub r_hat: f64,
    pub ess: f64,
    pub tau_int: f64,
    /// Smooth 1D KDE evaluation coordinates (length 48).
    pub kde_x: Vec<f64>,
    /// Normalized 1D KDE density (peak = 1.0, length 48).
    pub kde_y: Vec<f64>,
    /// 28-bin histogram edges (length 29).
    pub hist_edges: Vec<f64>,
    /// Normalized 28-bin histogram heights (peak = 1.0, length 28).
    pub hist_counts: Vec<f64>,
}

/// 2D marginalized KDE grid + 68%/95% HPD contour levels for a corner-plot cell `(row_idx > col_idx)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CornerPair2D {
    /// Row parameter index (Y axis, `row_idx > col_idx`).
    pub row_idx: usize,
    /// Column parameter index (X axis).
    pub col_idx: usize,
    pub x_key: String,
    pub y_key: String,
    pub nx: usize,
    pub ny: usize,
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
    /// Flattened `ny * nx` row-major normalized KDE density in `[0, 1]`.
    pub density: Vec<f64>,
    /// Normalized density threshold enclosing 68.27% of posterior probability mass.
    pub level_68: f64,
    /// Normalized density threshold enclosing 95.45% of posterior probability mass.
    pub level_95: f64,
    /// Pearson correlation coefficient between X and Y across posterior samples.
    pub corr_r: f64,
}

/// Posterior predictive column-density check for a single observed ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonPredictiveCheck {
    pub ion: String,
    pub label: String,
    pub obs_log_n: f64,
    pub obs_sigma: f64,
    pub flag: ObsCensorFlag,
    pub pred_median: f64,
    pub pred_p16: f64,
    pub pred_p84: f64,
    pub pred_p025: f64,
    pub pred_p975: f64,
    pub pred_map: f64,
    /// Signed residual `(pred_median - obs_log_n) / obs_sigma` for detections;
    /// violation residual (`>= 0` when violating limit, `0` when satisfied) for upper/lower limits.
    pub residual_sigma: f64,
    pub satisfied: bool,
    /// Cool-phase median $\log N_i$ (populated for two-phase models).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase1_median: Option<f64>,
    /// Warm-phase median $\log N_i$ (populated for two-phase models).
    #[serde(skip_serializing_if = "Option::is_none")]
    pub phase2_median: Option<f64>,
}

/// MCMC convergence diagnostics summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct McmcDiagnostics {
    pub n_walkers: usize,
    pub n_burn: usize,
    pub n_steps: usize,
    pub n_samples_total: usize,
    pub acceptance_fraction: f64,
    pub max_r_hat: f64,
    pub min_ess: f64,
    pub max_tau_int: f64,
    pub converged: bool,
    pub log_likelihood_map: f64,
    pub chi2_detections_map: f64,
    pub n_detections: usize,
    pub n_upper_limits: usize,
    pub n_lower_limits: usize,
}

/// Thinned walker trace series for a single sampled parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParameterTrace {
    pub key: String,
    pub label: String,
    pub step_indices: Vec<usize>,
    /// `chains[walker_subset][step_idx]` (up to 16 walkers × up to 140 steps).
    pub chains: Vec<Vec<f64>>,
}

/// Skilling (2004) nested-sampling marginal likelihood result for one model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct NestedEvidenceResult {
    pub model_id: String,
    pub model_label: String,
    pub cloudy_model: String,
    pub model_kind: AbsorberModelKind,
    pub n_params: usize,
    pub n_live: usize,
    pub n_iterations: usize,
    pub ln_z: f64,
    pub ln_z_err: f64,
    pub information_h: f64,
    pub log_l_max: f64,
    pub delta_ln_z: f64,
    pub posterior_prob: f64,
    pub jeffreys_verdict: String,
}

/// Bayes-factor comparison summary across competing models.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ModelComparisonResult {
    pub system_name: String,
    pub redshift: f64,
    pub reference_model_id: String,
    pub best_model_id: String,
    pub best_model_label: String,
    /// $\Delta \ln \mathcal{Z} = \ln \mathcal{Z}_{\rm 2phase} - \ln \mathcal{Z}_{\rm 1phase}$ (when both present).
    pub delta_ln_z_two_vs_one: Option<f64>,
    pub delta_ln_z_two_vs_one_err: Option<f64>,
    pub verdict_summary: String,
    pub models: Vec<NestedEvidenceResult>,
    pub elapsed_ms: f64,
}

/// Full output payload from `infer_absorber`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BayesianInferResult {
    pub system_name: String,
    pub redshift: f64,
    pub cloudy_model: String,
    pub cloudy_model_label: String,
    pub cloudy_provenance: String,
    pub model_kind: AbsorberModelKind,
    pub model_label: String,
    pub fit_c_alpha: bool,
    pub seed: u64,
    /// Ordered list of parameters shown in the Corner Plot (sampled + derived).
    pub parameters: Vec<ParameterPosterior>,
    /// Additional derived physical scalars (e.g., thermal pressure $\log(P/k_B)$, total $\log N_{\rm H}$).
    pub extra_derived: Vec<ParameterPosterior>,
    /// Lower-triangle 2D KDE contour cells for `parameters`.
    pub corner_pairs: Vec<CornerPair2D>,
    /// Thinned posterior scatter points `[sample_idx][param_idx]` aligned with `parameters` (up to 400).
    pub scatter_samples: Vec<Vec<f64>>,
    /// Thinned walker traces for sampled parameters.
    pub traces: Vec<ParameterTrace>,
    /// Posterior predictive check per observed ion.
    pub predictive_checks: Vec<IonPredictiveCheck>,
    /// Convergence diagnostics.
    pub diagnostics: McmcDiagnostics,
    /// Optional inline single-phase vs two-phase nested-sampling evidence comparison.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub evidence_summary: Option<ModelComparisonResult>,
    /// Ready-to-paste ApJ `deluxetable*` LaTeX output.
    pub apj_latex: String,
    /// Exportable CSV of posterior summary & thinned chain samples.
    pub csv: String,
    pub elapsed_ms: f64,
}

/// Built-in benchmark absorber preset metadata + observations.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbsorberPreset {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub category: String,
    pub description: String,
    pub literature_ref: String,
    pub redshift: f64,
    pub cloudy_model: String,
    pub recommended_model: AbsorberModelKind,
    pub observations: Vec<IonConstraint>,
}

// ============================================================================
// Deterministic PRNG (SplitMix64 + Xoshiro256**)
// ============================================================================

#[derive(Debug, Clone)]
struct Rng64 {
    s: [u64; 4],
    spare_norm: Option<f64>,
}

impl Rng64 {
    fn from_seed(mut seed: u64) -> Self {
        let mut next_sm = || {
            seed = seed.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = seed;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        };
        Self {
            s: [next_sm(), next_sm(), next_sm(), next_sm()],
            spare_norm: None,
        }
    }

    /// Derive independent deterministic `xoshiro256**` walker RNG streams from a master
    /// SplitMix64 seeder so adjacent walkers never share overlapping 64-bit state words.
    fn derive_walker_rngs(seed: u64, n_walkers: usize) -> Vec<Self> {
        let mut seeder = seed ^ 0xd1b5_4a32_d192_ed03;
        let mut next_sm = || {
            seeder = seeder.wrapping_add(0x9e37_79b9_7f4a_7c15);
            let mut z = seeder;
            z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
            z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
            z ^ (z >> 31)
        };
        (0..n_walkers)
            .map(|_| Self::from_seed(next_sm()))
            .collect()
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

    /// Uniform float in `(0, 1)` strictly away from 0 and 1.
    #[inline]
    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    /// Standard normal $\mathcal{N}(0, 1)$ via Box-Muller transform.
    #[inline]
    fn next_normal(&mut self) -> f64 {
        if let Some(z) = self.spare_norm.take() {
            return z;
        }
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = 2.0 * PI * u2;
        self.spare_norm = Some(r * theta.sin());
        r * theta.cos()
    }

    #[inline]
    fn next_usize(&mut self, upper: usize) -> usize {
        if upper <= 1 {
            return 0;
        }
        (self.next_u64() as usize) % upper
    }

    /// Sample $Z \sim g(z) \propto z^{-1/2}$ on $[1/a, a]$ (Goodman & Weare 2010).
    #[inline]
    fn next_stretch(&mut self, a: f64) -> f64 {
        let u = self.next_f64();
        let root = (a - 1.0) * u + 1.0;
        (root * root) / a
    }
}

// ============================================================================
// High-Precision Special Functions & Censored Log-Likelihood
// ============================================================================

/// High-accuracy complementary error function $\mathrm{erfc}(x)$ (max relative error $< 1.5 \times 10^{-7}$
/// across all real $x$, exact asymptotic tail for large positive $x$).
#[inline]
pub fn erfc_approx(x: f64) -> f64 {
    if x.is_nan() {
        return f64::NAN;
    }
    if !x.is_finite() {
        return if x.is_sign_positive() { 0.0 } else { 2.0 };
    }
    let ax = x.abs();
    if ax > 27.0 {
        return if x >= 0.0 { 0.0 } else { 2.0 };
    }
    // Press et al. (Numerical Recipes) Chebyshev approximation for erfc(|x|), accuracy ~1.2e-7
    let t = 1.0 / (1.0 + 0.5 * ax);
    let poly = t
        * (-ax * ax - 1.26551223
            + t * (1.00002368
                + t * (0.37409196
                    + t * (0.09678418
                        + t * (-0.18628806
                            + t * (0.27886807
                                + t * (-1.13520398
                                    + t * (1.48851587
                                        + t * (-0.82215223 + t * 0.17087277)))))))))
            .exp();
    if x >= 0.0 {
        poly.clamp(0.0, 2.0)
    } else {
        (2.0 - poly).clamp(0.0, 2.0)
    }
}

/// Numerically stable $\ln\left(\frac{1}{2}\mathrm{erfc}(u)\right)$ for all finite $u \in (-\infty, +\infty)$.
///
/// Uses direct evaluation for $u \le 4.0$ and the exact Laplace continued-fraction asymptotic
/// expansion for $u > 4.0$, guaranteeing smooth monotonicity and zero `NaN`/`-inf` overflows
/// even at $100\sigma$ limit violations.
#[inline]
pub fn ln_half_erfc(u: f64) -> f64 {
    if u.is_nan() {
        return f64::NAN;
    }
    if !u.is_finite() {
        return if u.is_sign_positive() { -1.0e12 } else { 0.0 };
    }
    if u <= -4.0 {
        // 0.5 * erfc(u) = 1 - 0.5 * erfc(|u|) -> ln(1 - eps) ~ -eps
        let eps = 0.5 * erfc_approx(-u);
        return (-eps).ln_1p();
    }
    if u <= 4.0 {
        let val = (0.5 * erfc_approx(u)).max(1.0e-300);
        return val.ln();
    }
    // Asymptotic expansion for u > 4.0:
    // erfc(u) = exp(-u^2) / (u * sqrt(pi)) * R(u)
    // where R(u) via Laplace continued fraction:
    // R(u) = 1 / (1 + (1/2)/u^2 / (1 + (2/2)/u^2 / (1 + (3/2)/u^2 / ...)))
    let inv_u2 = 1.0 / (u * u);
    let mut cf = 1.0;
    for k in (1..=12).rev() {
        cf = 1.0 + (0.5 * k as f64 * inv_u2) / cf;
    }
    let r_u = (1.0 / cf).max(1.0e-12);
    // ln(0.5 * erfc(u)) = -u^2 - ln(2 * sqrt(pi)) - ln(u) + ln(R(u))
    let ln_2_sqrt_pi = LN_2 + 0.5 * PI.ln();
    let val = -u * u - ln_2_sqrt_pi - u.ln() + r_u.ln();
    if !val.is_finite() || val < -1.0e12 {
        -1.0e12
    } else {
        val
    }
}

/// Evaluate censored log-likelihood contribution for a single ion observation
/// (Fumagalli et al. 2016, MNRAS 455, 4100; Prochaska et al. 2017, ApJ 837, 169).
#[inline]
pub fn censored_ion_log_likelihood(
    log_n_model: f64,
    log_n_obs: f64,
    sigma: f64,
    flag: ObsCensorFlag,
) -> f64 {
    if !log_n_obs.is_finite() || !log_n_model.is_finite() || !sigma.is_finite() || sigma <= 0.0 {
        return -1.0e12;
    }
    let sig = sigma.max(0.01);
    let model = log_n_model.clamp(4.0, 26.0);
    match flag {
        ObsCensorFlag::Detection => {
            let z = (model - log_n_obs) / sig;
            let val = -0.5 * (z * z + (2.0 * PI * sig * sig).ln());
            if val.is_finite() { val } else { -1.0e12 }
        }
        ObsCensorFlag::UpperLimit => {
            // P(y_obs < y_lim | model) = Phi((y_lim - model)/sig) = 0.5 * erfc((model - y_lim)/(sqrt(2)*sig))
            let u = (model - log_n_obs) / (SQRT_2 * sig);
            let val = ln_half_erfc(u);
            if val.is_finite() { val } else { -1.0e12 }
        }
        ObsCensorFlag::LowerLimit => {
            // P(y_obs > y_lim | model) = 1 - Phi((y_lim - model)/sig) = 0.5 * erfc((y_lim - model)/(sqrt(2)*sig))
            let u = (log_n_obs - model) / (SQRT_2 * sig);
            let val = ln_half_erfc(u);
            if val.is_finite() { val } else { -1.0e12 }
        }
    }
}

/// Fast censored log-likelihood using precomputed sigma constants in `ParsedObs`.
#[inline]
fn censored_ion_log_likelihood_precomputed(log_n_model: f64, o: &ParsedObs) -> f64 {
    if !log_n_model.is_finite() {
        return -1.0e12;
    }
    let model = log_n_model.clamp(4.0, 26.0);
    match o.flag {
        ObsCensorFlag::Detection => {
            let z = (model - o.log_n) * o.inv_sigma;
            let val = -0.5 * (z * z + o.ln_2pi_sigma2);
            if val.is_finite() { val } else { -1.0e12 }
        }
        ObsCensorFlag::UpperLimit => {
            let u = (model - o.log_n) * o.inv_sqrt2_sigma;
            let val = ln_half_erfc(u);
            if val.is_finite() { val } else { -1.0e12 }
        }
        ObsCensorFlag::LowerLimit => {
            let u = (o.log_n - model) * o.inv_sqrt2_sigma;
            let val = ln_half_erfc(u);
            if val.is_finite() { val } else { -1.0e12 }
        }
    }
}

/// Stable $\log_{10}(10^a + 10^b)$.
#[inline]
fn log10_add(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == f64::NEG_INFINITY {
        return b;
    }
    if b == f64::NEG_INFINITY {
        return a;
    }
    if a == f64::INFINITY || b == f64::INFINITY {
        return f64::INFINITY;
    }
    let hi = a.max(b);
    let lo = a.min(b);
    let diff = lo - hi;
    if diff < -30.0 {
        hi
    } else {
        hi + (diff * LN_10).exp().ln_1p() * LOG10_E
    }
}

/// Stable $\ln(e^a + e^b)$.
#[inline]
fn ln_add(a: f64, b: f64) -> f64 {
    if a.is_nan() || b.is_nan() {
        return f64::NAN;
    }
    if a == f64::NEG_INFINITY {
        return b;
    }
    if b == f64::NEG_INFINITY {
        return a;
    }
    if a == f64::INFINITY || b == f64::INFINITY {
        return f64::INFINITY;
    }
    let hi = a.max(b);
    let lo = a.min(b);
    hi + (lo - hi).exp().ln_1p()
}

/// $\log_{10}\Phi_{\rm H}$ at $z = 0, 0.5, 1, 2, 3$ from the FG11 (Dec 2011) spectra.
/// Cross-check: $\Gamma_{\rm HI}$ from the same spectra matches `TREECOOL_fg_dec11` to 4% at z = 0
/// and 0.6% at z >= 0.5.
pub const UVB_LOG10_PHI_H_FG11: [f64; 5] = [4.1546, 4.7359, 5.1292, 5.4419, 5.4203];
/// $\log_{10}\Phi_{\rm H}$ at $z = 0, 0.5, 1, 2, 3$ from the FG20 spectrum.
/// Cross-check: CLOUDY c23.01 run on the `cloudy_c23_fg20_grid.py` deck prints
/// `U(1.0----)` = 0.4302, 3.010, 8.769, 14.94, 12.11 at log nH = -6, i.e. these values to 0.0003 dex.
pub const UVB_LOG10_PHI_H_FG20: [f64; 5] = [4.1102, 4.9551, 5.4195, 5.6511, 5.5598];

// ============================================================================
// UVB Flux & CLOUDY Forward Model
// ============================================================================

/// Hydrogen-ionizing photon flux $\log_{10}(\Phi_{\rm H} / [\mathrm{cm}^{-2}\,\mathrm{s}^{-1}])$
/// as a function of redshift $z$ for FG11 (`c17-fg11`) and FG20 (`c23-fg20`).
///
/// $\Phi_{\rm H} = \int_{1\,\rm Ryd}^{\infty} 4\pi J_\nu / (h\nu)\, d\nu$, the quantity CLOUDY
/// uses in `U(1.0----)`, integrated by `scripts/uvb_photon_flux.py` from the same UVB files
/// that built the embedded tables: Faucher-Giguere et al. (2009, ApJ 703, 1416; Dec 2011
/// update) `fg_uvb_dec11_z_*.dat` and Faucher-Giguere (2020, MNRAS 493, 1614)
/// `fg20_spec_nu.dat`; the script checks every file's sha256 (FG20 `d0c04468...`).
#[inline]
pub fn log10_uvb_phi_h(redshift: f64, model: IonizationModel) -> f64 {
    let z = if redshift.is_finite() {
        redshift.clamp(0.0, 3.0)
    } else {
        0.0
    };
    const Z_NODES: [f64; 5] = [0.0, 0.5, 1.0, 2.0, 3.0];
    let table = match model {
        IonizationModel::Cloudy17Fg11 => &UVB_LOG10_PHI_H_FG11,
        IonizationModel::Cloudy23Fg20 => &UVB_LOG10_PHI_H_FG20,
    };
    for k in 0..4 {
        if z <= Z_NODES[k + 1] {
            let t = ((z - Z_NODES[k]) / (Z_NODES[k + 1] - Z_NODES[k])).clamp(0.0, 1.0);
            return table[k] + (table[k + 1] - table[k]) * t;
        }
    }
    table[4]
}

/// Ionization parameter $\log_{10} U = \log_{10}(\Phi_{\rm H} / (n_{\rm H} c))$.
#[inline]
pub fn log10_ionization_param(log_nh: f64, redshift: f64, model: IonizationModel) -> f64 {
    log10_uvb_phi_h(redshift, model) - LOG10_C_CGS - log_nh
}

/// Parsed ion observation ready for inner-loop evaluation.
#[derive(Debug, Clone, Copy)]
struct ParsedObs {
    ion: IonId,
    log_n: f64,
    sigma: f64,
    inv_sigma: f64,
    inv_sqrt2_sigma: f64,
    ln_2pi_sigma2: f64,
    flag: ObsCensorFlag,
    log10_solar_abund: f64,
    scales_with_z: bool,
    is_carbon: bool,
}

/// Validate absorber redshift lies within the embedded CLOUDY UVB grid `[0.0, 3.0]`.
fn validate_redshift(redshift: f64) -> Result<f64, String> {
    if !redshift.is_finite() || !(0.0..=3.0).contains(&redshift) {
        return Err(format!(
            "Invalid redshift ({redshift}): must be finite and within [0.0, 3.0]"
        ));
    }
    Ok(redshift)
}

/// Validate a `[lo, hi]` prior interval and intersect it with `[min_v, max_v]`.
fn validate_prior_pair(
    name: &str,
    pair: [f64; 2],
    min_v: f64,
    max_v: f64,
) -> Result<(f64, f64), String> {
    if !pair[0].is_finite() || !pair[1].is_finite() {
        return Err(format!("Invalid {name} prior bounds: values must be finite"));
    }
    if pair[1] <= pair[0] + 0.05 {
        return Err(format!(
            "Invalid {name} prior [{:.4}, {:.4}]: upper bound must exceed lower bound by more than 0.05",
            pair[0], pair[1]
        ));
    }
    let a = pair[0].max(min_v);
    let b = pair[1].min(max_v);
    if b <= a + 0.05 {
        return Err(format!(
            "Invalid {name} prior [{:.4}, {:.4}]: intersection with valid domain [{:.4}, {:.4}] is narrower than 0.05",
            pair[0], pair[1], min_v, max_v
        ));
    }
    Ok((a, b))
}

impl ParsedObs {
    fn from_constraint(c: &IonConstraint) -> Result<Self, String> {
        let ion = IonId::from_name(&c.ion)
            .ok_or_else(|| format!("Unknown ion '{}' in observations", c.ion))?;
        if !c.log_n.is_finite() || !(6.0..=24.0).contains(&c.log_n) {
            return Err(format!(
                "Invalid log N ({}) for ion '{}': must be finite and within [6.0, 24.0]",
                c.log_n, c.ion
            ));
        }
        if !c.sigma.is_finite() || c.sigma <= 0.0 {
            return Err(format!(
                "Invalid uncertainty sigma ({}) for ion '{}': must be finite and > 0",
                c.sigma, c.ion
            ));
        }
        let sigma = c.sigma.clamp(0.01, 2.0);
        let sig = sigma.max(0.01);
        let spec = ion.spec();
        let is_carbon = matches!(ion, IonId::CII | IonId::CIII | IonId::CIV);
        Ok(Self {
            ion,
            log_n: c.log_n,
            sigma,
            inv_sigma: 1.0 / sig,
            inv_sqrt2_sigma: 1.0 / (SQRT_2 * sig),
            ln_2pi_sigma2: (2.0 * PI * sig * sig).ln(),
            flag: c.flag,
            log10_solar_abund: spec.solar_abundance.max(1e-12).log10(),
            scales_with_z: spec.scales_with_z,
            is_carbon,
        })
    }
}

/// Parameter schema descriptor for a specific model configuration.
#[derive(Debug, Clone)]
struct ParamDef {
    key: &'static str,
    label: &'static str,
    latex_label: &'static str,
    unit: &'static str,
    lo: f64,
    hi: f64,
}

/// Encapsulated forward model + likelihood + prior for MCMC and Nested Sampling.
#[derive(Debug, Clone)]
struct ForwardModel {
    obs: Vec<ParsedObs>,
    redshift: f64,
    cloudy_model: IonizationModel,
    lut: FixedRedshiftCloudyLut,
    model_kind: AbsorberModelKind,
    fit_c_alpha: bool,
    params: Vec<ParamDef>,
}

impl ForwardModel {
    fn new(
        obs: Vec<ParsedObs>,
        redshift: f64,
        cloudy_model: IonizationModel,
        model_kind: AbsorberModelKind,
        fit_c_alpha: bool,
        priors: &PriorBounds,
    ) -> Result<Self, String> {
        let redshift = validate_redshift(redshift)?;
        let (nh_lo, nh_hi) = validate_prior_pair("log_nh", priors.log_nh, NH_MIN, NH_MAX)?;
        let (z_lo, z_hi) = validate_prior_pair("log_z", priors.log_z, Z_MIN, Z_MAX)?;
        let (t_lo, t_hi) = validate_prior_pair("log_t", priors.log_t, T_MIN, T_MAX)?;
        let (nhi_lo, nhi_hi) = validate_prior_pair("log_n_hi", priors.log_n_hi, 10.0, 22.5)?;
        let (ca_lo, ca_hi) = validate_prior_pair("c_alpha_dex", priors.c_alpha_dex, -1.5, 1.5)?;
        let (tw_lo, tw_hi) = validate_prior_pair("log_t_warm", priors.log_t_warm, 4.5, 6.8)?;
        let (nhw_lo, nhw_hi) =
            validate_prior_pair("log_nh_col_warm", priors.log_nh_col_warm, 15.5, 22.5)?;
        let (nhc_lo, nhc_hi) =
            validate_prior_pair("log_nh_col_cie", priors.log_nh_col_cie, 15.0, 23.0)?;

        let mut params = Vec::new();
        match model_kind {
            AbsorberModelKind::SinglePhasePie => {
                params.push(ParamDef {
                    key: "log_nh",
                    label: "log n_H",
                    latex_label: "\\log(n_{\\rm H}/\\mathrm{cm}^{-3})",
                    unit: "cm^-3",
                    lo: nh_lo,
                    hi: nh_hi,
                });
                params.push(ParamDef {
                    key: "log_z",
                    label: "[Z/H]",
                    latex_label: "[Z/\\mathrm{H}]",
                    unit: "dex",
                    lo: z_lo,
                    hi: z_hi,
                });
                params.push(ParamDef {
                    key: "log_t",
                    label: "log T",
                    latex_label: "\\log(T/\\mathrm{K})",
                    unit: "K",
                    lo: t_lo,
                    hi: t_hi,
                });
                params.push(ParamDef {
                    key: "log_n_hi",
                    label: "log N_HI",
                    latex_label: "\\log(N_{\\rm HI}/\\mathrm{cm}^{-2})",
                    unit: "cm^-2",
                    lo: nhi_lo,
                    hi: nhi_hi,
                });
                if fit_c_alpha {
                    params.push(ParamDef {
                        key: "c_alpha",
                        label: "[C/α]",
                        latex_label: "[\\mathrm{C}/\\alpha]",
                        unit: "dex",
                        lo: ca_lo,
                        hi: ca_hi,
                    });
                }
            }
            AbsorberModelKind::TwoPhasePieCie => {
                params.push(ParamDef {
                    key: "log_nh",
                    label: "log n_H",
                    latex_label: "\\log(n_{\\rm H,1}/\\mathrm{cm}^{-3})",
                    unit: "cm^-3",
                    lo: nh_lo,
                    hi: nh_hi,
                });
                params.push(ParamDef {
                    key: "log_z",
                    label: "[Z/H]",
                    latex_label: "[Z/\\mathrm{H}]",
                    unit: "dex",
                    lo: z_lo,
                    hi: z_hi,
                });
                params.push(ParamDef {
                    key: "log_t",
                    label: "log T_1",
                    latex_label: "\\log(T_1/\\mathrm{K})",
                    unit: "K",
                    lo: t_lo,
                    hi: t_hi.min(4.85).max(t_lo + 0.3).min(t_hi),
                });
                params.push(ParamDef {
                    key: "log_n_hi",
                    label: "log N_HI,1",
                    latex_label: "\\log(N_{\\rm HI,1}/\\mathrm{cm}^{-2})",
                    unit: "cm^-2",
                    lo: nhi_lo,
                    hi: nhi_hi,
                });
                params.push(ParamDef {
                    key: "log_t_warm",
                    label: "log T_2",
                    latex_label: "\\log(T_2/\\mathrm{K})",
                    unit: "K",
                    lo: tw_lo,
                    hi: tw_hi,
                });
                params.push(ParamDef {
                    key: "log_nh_col_warm",
                    label: "log N_H,2",
                    latex_label: "\\log(N_{\\rm H,2}/\\mathrm{cm}^{-2})",
                    unit: "cm^-2",
                    lo: nhw_lo,
                    hi: nhw_hi,
                });
                if fit_c_alpha {
                    params.push(ParamDef {
                        key: "c_alpha",
                        label: "[C/α]",
                        latex_label: "[\\mathrm{C}/\\alpha]",
                        unit: "dex",
                        lo: ca_lo,
                        hi: ca_hi,
                    });
                }
            }
            AbsorberModelKind::PureCie => {
                params.push(ParamDef {
                    key: "log_z",
                    label: "[Z/H]",
                    latex_label: "[Z/\\mathrm{H}]",
                    unit: "dex",
                    lo: z_lo,
                    hi: z_hi,
                });
                params.push(ParamDef {
                    key: "log_t",
                    label: "log T",
                    latex_label: "\\log(T/\\mathrm{K})",
                    unit: "K",
                    lo: t_lo.min(4.0),
                    hi: t_hi.max(6.4),
                });
                params.push(ParamDef {
                    key: "log_nh_col",
                    label: "log N_H",
                    latex_label: "\\log(N_{\\rm H}/\\mathrm{cm}^{-2})",
                    unit: "cm^-2",
                    lo: nhc_lo,
                    hi: nhc_hi,
                });
                if fit_c_alpha {
                    params.push(ParamDef {
                        key: "c_alpha",
                        label: "[C/α]",
                        latex_label: "[\\mathrm{C}/\\alpha]",
                        unit: "dex",
                        lo: ca_lo,
                        hi: ca_hi,
                    });
                }
            }
        }

        if model_kind == AbsorberModelKind::TwoPhasePieCie && params[4].hi <= params[2].lo + 0.25 {
            return Err(format!(
                "Infeasible TwoPhasePieCie temperature priors: log_t_warm upper bound ({:.3}) must exceed log_t lower bound ({:.3}) + 0.25",
                params[4].hi, params[2].lo
            ));
        }

        let ion_ids: Vec<IonId> = obs.iter().map(|o| o.ion).collect();
        let lut = FixedRedshiftCloudyLut::new(redshift, cloudy_model, &ion_ids);

        Ok(Self {
            obs,
            redshift,
            cloudy_model,
            lut,
            model_kind,
            fit_c_alpha,
            params,
        })
    }

    #[inline]
    fn dim(&self) -> usize {
        self.params.len()
    }

    #[inline]
    fn in_prior(&self, theta: &[f64]) -> bool {
        if theta.len() != self.params.len() {
            return false;
        }
        for (x, p) in theta.iter().zip(self.params.iter()) {
            if !x.is_finite() || *x < p.lo || *x > p.hi {
                return false;
            }
        }
        if self.model_kind == AbsorberModelKind::TwoPhasePieCie && theta[4] <= theta[2] + 0.25 {
            // Enforce label-switching break: warm phase strictly hotter than cool phase
            return false;
        }
        true
    }

    /// Evaluate modeled `log10 N(ion)` and optional `(phase1_log_n, phase2_log_n)` for one ion.
    #[inline]
    fn predict_ion_components(&self, theta: &[f64], o: &ParsedObs) -> (f64, Option<f64>, Option<f64>) {
        match self.model_kind {
            AbsorberModelKind::SinglePhasePie => {
                let log_nh = theta[0];
                let log_z = theta[1];
                let log_t = theta[2];
                let log_n_hi = theta[3];
                let c_alpha = if self.fit_c_alpha { theta[4] } else { 0.0 };

                if o.ion == IonId::HI {
                    return (log_n_hi, None, None);
                }
                let log_f_hi = self.lut.log10_ion_fraction_clamped(IonId::HI, log_nh, log_z, log_t);
                let log_n_h = log_n_hi - log_f_hi;
                let log_f_ion = self.lut.log10_ion_fraction_clamped(o.ion, log_nh, log_z, log_t);
                let ca_shift = if o.is_carbon { c_alpha } else { 0.0 };
                let log_n = log_n_h
                    + o.log10_solar_abund
                    + if o.scales_with_z { log_z } else { 0.0 }
                    + ca_shift
                    + log_f_ion;
                (log_n, None, None)
            }
            AbsorberModelKind::TwoPhasePieCie => {
                let log_nh_1 = theta[0];
                let log_z = theta[1];
                let log_t_1 = theta[2];
                let log_n_hi_1 = theta[3];
                let log_t_2 = theta[4];
                let log_n_h_2 = theta[5];
                let c_alpha = if self.fit_c_alpha { theta[6] } else { 0.0 };

                // Phase 1 (Cool PIE)
                let log_f_hi_1 = self.lut.log10_ion_fraction_clamped(IonId::HI, log_nh_1, log_z, log_t_1);
                let log_n_h_1 = log_n_hi_1 - log_f_hi_1;
                let ca_shift = if o.is_carbon { c_alpha } else { 0.0 };
                let log_n_1 = if o.ion == IonId::HI {
                    log_n_hi_1
                } else {
                    let log_f_1 = self.lut.log10_ion_fraction_clamped(o.ion, log_nh_1, log_z, log_t_1);
                    log_n_h_1
                        + o.log10_solar_abund
                        + if o.scales_with_z { log_z } else { 0.0 }
                        + ca_shift
                        + log_f_1
                };

                // Phase 2 (Warm CIE/PIE in approximate thermal pressure equilibrium: n_H,2 = n_H,1 * T_1 / T_2)
                let log_nh_2 = (log_nh_1 + log_t_1 - log_t_2).clamp(-6.0, -1.0);
                let log_f_2 = self.lut.log10_ion_fraction_clamped(o.ion, log_nh_2, log_z, log_t_2);
                let log_n_2 = log_n_h_2
                    + o.log10_solar_abund
                    + if o.scales_with_z { log_z } else { 0.0 }
                    + ca_shift
                    + log_f_2;

                (log10_add(log_n_1, log_n_2), Some(log_n_1), Some(log_n_2))
            }
            AbsorberModelKind::PureCie => {
                let log_z = theta[0];
                let log_t = theta[1];
                let log_n_h = theta[2];
                let c_alpha = if self.fit_c_alpha { theta[3] } else { 0.0 };
                // Evaluate at the high-density coronal/CIE limit (log n_H = NH_MAX = 4.0)
                // where residual UVB photoionization is negligible across all grid redshifts.
                let log_f_ion = self.lut.log10_ion_fraction_clamped(o.ion, NH_MAX, log_z, log_t);
                let ca_shift = if o.is_carbon { c_alpha } else { 0.0 };
                let log_n = log_n_h
                    + o.log10_solar_abund
                    + if o.scales_with_z { log_z } else { 0.0 }
                    + ca_shift
                    + log_f_ion;
                (log_n, None, None)
            }
        }
    }

    #[inline]
    fn log_likelihood(&self, theta: &[f64]) -> f64 {
        let mut ll = 0.0_f64;
        match self.model_kind {
            AbsorberModelKind::SinglePhasePie => {
                let log_nh = theta[0];
                let log_z = theta[1];
                let log_t = theta[2];
                let log_n_hi = theta[3];
                let c_alpha = if self.fit_c_alpha { theta[4] } else { 0.0 };
                // Hoist HI lookup and total H column density once outside the ion loop
                let log_f_hi = self.lut.log10_ion_fraction_clamped(IonId::HI, log_nh, log_z, log_t);
                let log_n_h = log_n_hi - log_f_hi;
                for o in &self.obs {
                    let pred = if o.ion == IonId::HI {
                        log_n_hi
                    } else {
                        let log_f_ion =
                            self.lut.log10_ion_fraction_clamped(o.ion, log_nh, log_z, log_t);
                        log_n_h
                            + o.log10_solar_abund
                            + if o.scales_with_z { log_z } else { 0.0 }
                            + if o.is_carbon { c_alpha } else { 0.0 }
                            + log_f_ion
                    };
                    ll += censored_ion_log_likelihood_precomputed(pred, o);
                }
            }
            AbsorberModelKind::TwoPhasePieCie => {
                let log_nh_1 = theta[0];
                let log_z = theta[1];
                let log_t_1 = theta[2];
                let log_n_hi_1 = theta[3];
                let log_t_2 = theta[4];
                let log_n_h_2 = theta[5];
                let c_alpha = if self.fit_c_alpha { theta[6] } else { 0.0 };
                // Hoist Phase 1 HI lookup and Phase 2 pressure-balance density once outside the ion loop
                let log_f_hi_1 =
                    self.lut.log10_ion_fraction_clamped(IonId::HI, log_nh_1, log_z, log_t_1);
                let log_n_h_1 = log_n_hi_1 - log_f_hi_1;
                let log_nh_2 = (log_nh_1 + log_t_1 - log_t_2).clamp(-6.0, -1.0);
                for o in &self.obs {
                    let z_shift = if o.scales_with_z { log_z } else { 0.0 };
                    let ca_shift = if o.is_carbon { c_alpha } else { 0.0 };
                    let log_n_1 = if o.ion == IonId::HI {
                        log_n_hi_1
                    } else {
                        let log_f_1 =
                            self.lut.log10_ion_fraction_clamped(o.ion, log_nh_1, log_z, log_t_1);
                        log_n_h_1 + o.log10_solar_abund + z_shift + ca_shift + log_f_1
                    };
                    let log_f_2 =
                        self.lut.log10_ion_fraction_clamped(o.ion, log_nh_2, log_z, log_t_2);
                    let log_n_2 = log_n_h_2 + o.log10_solar_abund + z_shift + ca_shift + log_f_2;
                    ll += censored_ion_log_likelihood_precomputed(log10_add(log_n_1, log_n_2), o);
                }
            }
            AbsorberModelKind::PureCie => {
                let log_z = theta[0];
                let log_t = theta[1];
                let log_n_h = theta[2];
                let c_alpha = if self.fit_c_alpha { theta[3] } else { 0.0 };
                for o in &self.obs {
                    let log_f_ion =
                        self.lut.log10_ion_fraction_clamped(o.ion, NH_MAX, log_z, log_t);
                    let pred = log_n_h
                        + o.log10_solar_abund
                        + if o.scales_with_z { log_z } else { 0.0 }
                        + if o.is_carbon { c_alpha } else { 0.0 }
                        + log_f_ion;
                    ll += censored_ion_log_likelihood_precomputed(pred, o);
                }
            }
        }
        ll
    }

    #[inline]
    fn log_posterior(&self, theta: &[f64]) -> f64 {
        if !self.in_prior(theta) {
            return f64::NEG_INFINITY;
        }
        self.log_likelihood(theta)
    }

    /// Compute derived physical quantities `(log_u, log_l_kpc, log_p_kb, log_n_h_total)` from `theta`.
    fn derived_physics(&self, theta: &[f64]) -> (f64, f64, f64, f64) {
        match self.model_kind {
            AbsorberModelKind::SinglePhasePie | AbsorberModelKind::TwoPhasePieCie => {
                let log_nh = theta[0];
                let log_z = theta[1];
                let log_t = theta[2];
                let log_n_hi = theta[3];
                let lf_hi = self.lut.log10_ion_fraction_clamped(IonId::HI, log_nh, log_z, log_t);
                let log_u = log10_ionization_param(log_nh, self.redshift, self.cloudy_model);
                if !lf_hi.is_finite() {
                    return (log_u, f64::NAN, f64::NAN, f64::NAN);
                }
                let f_hi = 10.0_f64.powf(lf_hi).clamp(0.0, 1.0);
                let log_n_h = log_n_hi - lf_hi;
                let log_l_kpc = log_n_h - log_nh - LOG10_CM_PER_KPC;
                let n_tot_factor = 1.1 + 1.2 * (1.0 - f_hi);
                let log_p_kb = n_tot_factor.log10() + log_nh + log_t;
                (log_u, log_l_kpc, log_p_kb, log_n_h)
            }
            AbsorberModelKind::PureCie => {
                let log_z = theta[0];
                let log_t = theta[1];
                let log_n_h = theta[2];
                let lf_hi = self.lut.log10_ion_fraction_clamped(IonId::HI, NH_MAX, log_z, log_t);
                let log_n_hi = log_n_h + lf_hi;
                // Pure CIE is density-independent: log U, log L_cloud, and log (P/k_B) are
                // physically unconstrained (N/A) rather than fabricated from a nominal n_H.
                (f64::NAN, f64::NAN, f64::NAN, log_n_hi)
            }
        }
    }

    /// Sample a valid point uniformly from the prior hypercube.
    fn sample_prior(&self, rng: &mut Rng64) -> Vec<f64> {
        let d = self.dim();
        let mut x = vec![0.0; d];
        for _ in 0..512 {
            for (j, p) in self.params.iter().enumerate() {
                x[j] = p.lo + (p.hi - p.lo) * rng.next_f64();
            }
            if self.in_prior(&x) {
                return x;
            }
        }
        // Guaranteed fallback for two-phase ordering when uniform rejection misses
        if self.model_kind == AbsorberModelKind::TwoPhasePieCie && x[4] <= x[2] + 0.25 {
            let max_t1 = (self.params[4].hi - 0.30).clamp(self.params[2].lo, self.params[2].hi);
            x[2] = x[2].min(max_t1);
            let min_t2 = (x[2] + 0.26).clamp(self.params[4].lo, self.params[4].hi);
            x[4] = min_t2 + (self.params[4].hi - min_t2) * rng.next_f64();
        }
        x
    }

    /// Coordinate pattern-search refinement from a starting point `(x, lp)`,
    /// strictly rolling back any rejected coordinate trial so `lp == log_posterior(&x)`
    /// holds as a loop invariant.
    fn pattern_search_refine(&self, mut x: Vec<f64>, mut lp: f64) -> (Vec<f64>, f64) {
        let d = self.dim();
        let mut step_frac = 0.10_f64;
        for _iter in 0..32 {
            let mut any_improved = false;
            for j in 0..d {
                let delta = (self.params[j].hi - self.params[j].lo) * step_frac;
                let orig = x[j];
                let mut coord_improved = false;
                for &sgn in &[-1.0, 1.0] {
                    x[j] = orig + sgn * delta;
                    let cand = self.log_posterior(&x);
                    if cand > lp {
                        lp = cand;
                        coord_improved = true;
                        any_improved = true;
                        break;
                    }
                }
                if !coord_improved {
                    x[j] = orig;
                }
            }
            if !any_improved {
                step_frac *= 0.5;
                if step_frac < 1e-4 {
                    break;
                }
            }
        }
        (x, lp)
    }

    /// Fast multi-start global + coordinate refinement returning `(best_x, best_lp)`.
    fn find_initial_map_with_lp(&self, seed: u64) -> (Vec<f64>, f64) {
        let n_starts = 384usize;
        // Deterministic parallel exploration across the prior
        let candidates: Vec<(f64, Vec<f64>)> = (0..n_starts)
            .into_par_iter()
            .map(|i| {
                let mut rng = Rng64::from_seed(seed ^ ((i as u64).wrapping_mul(0x517c_c1b7_2722_0a95)));
                let mut x = self.sample_prior(&mut rng);
                // Anchor log_n_hi near observed HI detection if present for faster convergence
                if matches!(
                    self.model_kind,
                    AbsorberModelKind::SinglePhasePie | AbsorberModelKind::TwoPhasePieCie
                ) && i % 2 == 0
                {
                    if let Some(hi) = self
                        .obs
                        .iter()
                        .find(|o| o.ion == IonId::HI && o.flag == ObsCensorFlag::Detection)
                    {
                        x[3] = (hi.log_n + rng.next_normal() * hi.sigma.max(0.15))
                            .clamp(self.params[3].lo, self.params[3].hi);
                    }
                }
                let lp = self.log_posterior(&x);
                (lp, x)
            })
            .collect();

        // Take top 6 distinct candidates and run quick pattern-search local refinement
        let mut sorted = candidates;
        sorted.sort_by(|a, b| b.0.total_cmp(&a.0));

        let mut best_lp = f64::NEG_INFINITY;
        let mut best_x = self.sample_prior(&mut Rng64::from_seed(seed));

        for (init_lp, init_x) in sorted.into_iter().take(6) {
            let (x, lp) = self.pattern_search_refine(init_x, init_lp);
            if lp > best_lp {
                best_lp = lp;
                best_x = x;
            }
        }
        (best_x, best_lp)
    }

    /// Fast multi-start global + coordinate refinement to locate a strong initial MAP mode
    /// before launching Goodman-Weare ensemble walkers.
    fn find_initial_map(&self, seed: u64) -> Vec<f64> {
        self.find_initial_map_with_lp(seed).0
    }
}

// ============================================================================
// Goodman & Weare (2010) Affine-Invariant Ensemble MCMC
// ============================================================================

struct EnsembleResult {
    /// Single contiguous post-burn-in buffer laid out as `[walker * n_steps + step][dim]`.
    chain_data: Vec<f64>,
    n_walkers: usize,
    n_steps: usize,
    dim: usize,
    /// MAP parameter vector observed during sampling.
    map_theta: Vec<f64>,
    /// MAP log-posterior.
    map_logp: f64,
    /// Overall production acceptance fraction.
    acceptance_fraction: f64,
}

impl EnsembleResult {
    #[inline]
    fn n_samples(&self) -> usize {
        self.n_walkers * self.n_steps
    }

    #[inline]
    fn sample(&self, walker: usize, step: usize) -> &[f64] {
        let base = (walker * self.n_steps + step) * self.dim;
        &self.chain_data[base..base + self.dim]
    }

    #[inline]
    fn flat_sample(&self, idx: usize) -> &[f64] {
        let base = idx * self.dim;
        &self.chain_data[base..base + self.dim]
    }
}

fn run_goodman_weare(
    model: &ForwardModel,
    n_walkers: usize,
    n_burn: usize,
    n_steps: usize,
    seed: u64,
) -> EnsembleResult {
    let d = model.dim();
    let nw = (n_walkers.clamp(16, 128) / 2) * 2;
    let half = nw / 2;

    let map_init = model.find_initial_map(seed);
    let mut init_rng = Rng64::from_seed(seed ^ 0xa24b_aed4_963e_e407);

    // Initialize ensemble: tight ball around MAP + 15% wider spread for multi-mode safety
    let mut walkers: Vec<Vec<f64>> = Vec::with_capacity(nw);
    let mut logp: Vec<f64> = Vec::with_capacity(nw);
    for w in 0..nw {
        let spread = if w < (nw * 85) / 100 { 0.04 } else { 0.14 };
        let mut x = map_init.clone();
        let mut found = false;
        for _attempt in 0..64 {
            for j in 0..d {
                let width = (model.params[j].hi - model.params[j].lo) * spread;
                x[j] = (map_init[j] + init_rng.next_normal() * width)
                    .clamp(model.params[j].lo + 1e-6, model.params[j].hi - 1e-6);
            }
            if model.in_prior(&x) {
                found = true;
                break;
            }
        }
        if !found {
            x.copy_from_slice(&map_init);
        }
        let lp = model.log_posterior(&x);
        walkers.push(x);
        logp.push(lp);
    }

    // Per-walker deterministic RNG streams (independent 256-bit initial states)
    let mut walker_rngs = Rng64::derive_walker_rngs(seed, nw);

    let total_steps = n_burn + n_steps;
    // Single flat [walker][step][dim] allocation eliminates up to >1M per-step Vec clones
    let mut chain_data = vec![0.0_f64; nw * n_steps * d];

    let mut map_theta = map_init;
    let mut map_logp = model.log_posterior(&map_theta);
    for (x, &lp) in walkers.iter().zip(logp.iter()) {
        if lp > map_logp {
            map_logp = lp;
            map_theta = x.clone();
        }
    }

    let mut prod_accepts = 0usize;
    let mut prod_proposals = 0usize;

    for step in 0..total_steps {
        let is_prod = step >= n_burn;
        // Red-black half-ensemble stretch updates (Goodman & Weare 2010, eq. 9)
        for group in 0..2 {
            let (first_w, second_w) = walkers.split_at_mut(half);
            let (first_lp, second_lp) = logp.split_at_mut(half);
            let (first_rng, second_rng) = walker_rngs.split_at_mut(half);
            let (active_w, comp_w, active_lp, active_rng) = if group == 0 {
                (first_w, &*second_w, first_lp, first_rng)
            } else {
                (second_w, &*first_w, second_lp, second_rng)
            };

            let group_accepts: usize = active_w
                .par_iter_mut()
                .zip(active_lp.par_iter_mut())
                .zip(active_rng.par_iter_mut())
                .map(|((current, cur_lp), rng)| {
                    let partner_idx = rng.next_usize(half);
                    let partner = &comp_w[partner_idx];
                    let z = rng.next_stretch(STRETCH_A);

                    let mut stack_prop = [0.0_f64; 16];
                    let mut heap_prop = Vec::new();
                    let proposal: &mut [f64] = if d <= stack_prop.len() {
                        &mut stack_prop[..d]
                    } else {
                        heap_prop.resize(d, 0.0);
                        &mut heap_prop[..d]
                    };
                    for j in 0..d {
                        proposal[j] = partner[j] + z * (current[j] - partner[j]);
                    }
                    let prop_lp = model.log_posterior(proposal);
                    let accepted = if prop_lp.is_finite() {
                        let log_alpha = (d as f64 - 1.0) * z.ln() + (prop_lp - *cur_lp);
                        log_alpha >= 0.0 || rng.next_f64().ln() < log_alpha
                    } else {
                        false
                    };
                    if accepted {
                        current.copy_from_slice(proposal);
                        *cur_lp = prop_lp;
                        1usize
                    } else {
                        0usize
                    }
                })
                .sum();

            if is_prod {
                prod_proposals += half;
                prod_accepts += group_accepts;
            }
            for (w_vec, &lp) in active_w.iter().zip(active_lp.iter()) {
                if lp > map_logp {
                    map_logp = lp;
                    map_theta.copy_from_slice(w_vec);
                }
            }
        }

        if is_prod {
            let prod_step = step - n_burn;
            for (w, w_vec) in walkers.iter().enumerate() {
                let dst = (w * n_steps + prod_step) * d;
                chain_data[dst..dst + d].copy_from_slice(w_vec);
            }
        }
    }

    let acceptance_fraction = if prod_proposals > 0 {
        prod_accepts as f64 / prod_proposals as f64
    } else {
        0.0
    };

    EnsembleResult {
        chain_data,
        n_walkers: nw,
        n_steps,
        dim: d,
        map_theta,
        map_logp,
        acceptance_fraction,
    }
}

// ============================================================================
// Skilling (2004) Nested Sampling Engine
// ============================================================================

/// Generic Skilling (2004) Nested Sampling output.
#[derive(Debug, Clone)]
pub struct GenericNestedOutput {
    pub ln_z: f64,
    pub ln_z_err: f64,
    pub information_h: f64,
    pub log_l_max: f64,
    pub n_iterations: usize,
}

/// Run Skilling (2004) nested sampling on an arbitrary prior box `[lo, hi]^d` and log-likelihood
/// function `log_l`. Exposed as `pub` so unit tests can directly validate analytical Gaussian
/// marginal likelihood recovery $\ln \mathcal{Z}$!
pub fn nested_sample_box<F>(
    bounds: &[(f64, f64)],
    in_domain: impl Fn(&[f64]) -> bool + Sync,
    log_l: F,
    n_live: usize,
    max_iter: usize,
    tol_remaining: f64,
    seed: u64,
) -> GenericNestedOutput
where
    F: Fn(&[f64]) -> f64 + Sync,
{
    nested_sample_box_with_live(bounds, in_domain, log_l, n_live, max_iter, tol_remaining, seed).0
}

fn nested_sample_box_with_live<F>(
    bounds: &[(f64, f64)],
    in_domain: impl Fn(&[f64]) -> bool + Sync,
    log_l: F,
    n_live: usize,
    max_iter: usize,
    tol_remaining: f64,
    seed: u64,
) -> (GenericNestedOutput, Vec<Vec<f64>>)
where
    F: Fn(&[f64]) -> f64 + Sync,
{
    let d = bounds.len();
    if d == 0
        || max_iter == 0
        || bounds
            .iter()
            .any(|&(lo, hi)| !lo.is_finite() || !hi.is_finite() || hi < lo)
    {
        return (
            GenericNestedOutput {
                ln_z: f64::NAN,
                ln_z_err: f64::NAN,
                information_h: f64::NAN,
                log_l_max: f64::NAN,
                n_iterations: 0,
            },
            Vec::new(),
        );
    }
    let nl = n_live.clamp(32, 600);
    let mut rng = Rng64::from_seed(seed);

    // Draw initial live points uniformly from prior box into a single flat [nl * d] buffer,
    // strictly enforcing `in_domain` via rejection sampling + in-domain jitter fallback.
    let mut live_x = vec![0.0_f64; nl * d];
    let mut valid_indices: Vec<usize> = Vec::with_capacity(nl);
    let mut cand_init = vec![0.0_f64; d];
    for i in 0..nl {
        let mut found = false;
        for _attempt in 0..4096 {
            for j in 0..d {
                cand_init[j] = bounds[j].0 + (bounds[j].1 - bounds[j].0) * rng.next_f64();
            }
            if in_domain(&cand_init) {
                live_x[i * d..(i + 1) * d].copy_from_slice(&cand_init);
                valid_indices.push(i);
                found = true;
                break;
            }
        }
        if !found && !valid_indices.is_empty() {
            // Seed from a previously found valid live point and jitter inside `in_domain`.
            let src_idx = valid_indices[rng.next_usize(valid_indices.len())];
            let mut cur = live_x[src_idx * d..(src_idx + 1) * d].to_vec();
            for _step in 0..32 {
                let mut inside = true;
                for j in 0..d {
                    let w = (bounds[j].1 - bounds[j].0) * 0.05;
                    cand_init[j] = cur[j] + rng.next_normal() * w;
                    if !cand_init[j].is_finite()
                        || cand_init[j] < bounds[j].0
                        || cand_init[j] > bounds[j].1
                    {
                        inside = false;
                        break;
                    }
                }
                if inside && in_domain(&cand_init) {
                    cur.copy_from_slice(&cand_init);
                }
            }
            live_x[i * d..(i + 1) * d].copy_from_slice(&cur);
            valid_indices.push(i);
        }
    }

    if valid_indices.is_empty() {
        return (
            GenericNestedOutput {
                ln_z: f64::NEG_INFINITY,
                ln_z_err: 0.0,
                information_h: 0.0,
                log_l_max: f64::NEG_INFINITY,
                n_iterations: 0,
            },
            Vec::new(),
        );
    }

    // Defense-in-depth: never let an out-of-domain or NaN point contribute finite likelihood.
    let raw_live_l: Vec<f64> = live_x
        .par_chunks_exact(d)
        .map(|pt| {
            if in_domain(pt) {
                log_l(pt)
            } else {
                f64::NEG_INFINITY
            }
        })
        .collect();
    if raw_live_l.iter().any(|v| v.is_nan()) && !raw_live_l.iter().any(|v| v.is_finite()) {
        return (
            GenericNestedOutput {
                ln_z: f64::NAN,
                ln_z_err: f64::NAN,
                information_h: f64::NAN,
                log_l_max: f64::NAN,
                n_iterations: 0,
            },
            Vec::new(),
        );
    }
    // Continue into the replacement loop even if all initial draws evaluate to -Inf:
    // narrow-support models can miss all initial live points and still be discovered
    // during MCMC exploration from worst_l = -Inf.
    let mut live_l: Vec<f64> = raw_live_l
        .into_iter()
        .map(|v| if v.is_nan() { f64::NEG_INFINITY } else { v })
        .collect();

    let mut ln_z = f64::NEG_INFINITY;
    let mut h_info = 0.0_f64;
    let mut log_x_prev = 0.0_f64; // X_0 = 1
    let mut log_l_max = live_l.iter().copied().fold(f64::NEG_INFINITY, f64::max);

    let mut n_iter = 0usize;
    let step_decay = -(1.0 / (nl as f64)); // ln(X_k / X_{k-1}) = -1 / N_live
    let ln_one_minus_exp_step = (-step_decay.exp_m1()).max(1e-300).ln();
    let mut scale_factor = 0.85_f64;

    // Hoisted scratch buffers (zero per-iteration heap allocations)
    let mut ref_mean = vec![0.0_f64; d];
    let mut sum_x = vec![0.0_f64; d];
    let mut sum_x2 = vec![0.0_f64; d];
    let mut std_dev = vec![0.0_f64; d];
    let mut cur_x = vec![0.0_f64; d];
    let mut cand = vec![0.0_f64; d];
    let inv_nl = 1.0 / (nl as f64);
    let mcmc_steps = (18 + 3 * d).min(40);
    let inv_mcmc_steps = 1.0 / (mcmc_steps as f64);
    let de_base_gamma = 2.38 / ((2.0 * d as f64).sqrt());
    let rw_base_step = (2.38 / (d as f64).sqrt()) * 0.65;
    let ln_tol_remaining = if tol_remaining.is_finite() && tol_remaining > 0.0 {
        tol_remaining.ln()
    } else {
        f64::NEG_INFINITY
    };

    let recompute_moments = |pts: &[f64], ref_m: &mut [f64], sx: &mut [f64], sx2: &mut [f64]| {
        ref_m.fill(0.0);
        for i in 0..nl {
            let row = &pts[i * d..(i + 1) * d];
            for j in 0..d {
                ref_m[j] += row[j];
            }
        }
        for m in ref_m.iter_mut() {
            *m *= inv_nl;
        }
        sx.fill(0.0);
        sx2.fill(0.0);
        for i in 0..nl {
            let row = &pts[i * d..(i + 1) * d];
            for j in 0..d {
                let diff = row[j] - ref_m[j];
                sx[j] += diff;
                sx2[j] += diff * diff;
            }
        }
    };
    recompute_moments(&live_x, &mut ref_mean, &mut sum_x, &mut sum_x2);

    for iter in 1..=max_iter {
        n_iter = iter;
        // Periodically re-anchor shifted moments to prevent floating-point drift
        if iter % 256 == 0 {
            recompute_moments(&live_x, &mut ref_mean, &mut sum_x, &mut sum_x2);
        }

        // Find worst live point, breaking likelihood ties uniformly at random via reservoir sampling
        // so all points on a likelihood plateau rotate instead of always replacing index 0.
        let mut worst_idx = 0usize;
        let mut worst_l = live_l[0];
        let mut tie_count = 1usize;
        for (i, &lv) in live_l.iter().enumerate().skip(1) {
            if lv < worst_l {
                worst_l = lv;
                worst_idx = i;
                tie_count = 1;
            } else if lv == worst_l {
                tie_count += 1;
                if rng.next_usize(tie_count) == 0 {
                    worst_idx = i;
                }
            }
        }

        // Prior volume element: log(Delta X_k) = log(X_{k-1} - X_k)
        let log_x_curr = (iter as f64) * step_decay;
        let log_dx = log_x_prev + ln_one_minus_exp_step;
        let log_w_l = log_dx + worst_l;

        let ln_z_new = ln_add(ln_z, log_w_l);
        if ln_z_new.is_finite() {
            let term1 = if worst_l.is_finite() {
                (log_w_l - ln_z_new).exp() * worst_l
            } else {
                0.0
            };
            let term2 = if ln_z.is_finite() {
                (ln_z - ln_z_new).exp() * (h_info + ln_z)
            } else {
                0.0
            };
            let h_next = term1 + term2 - ln_z_new;
            if h_next.is_finite() {
                h_info = h_next.max(0.0);
            }
        }
        ln_z = ln_z_new;
        log_x_prev = log_x_curr;

        // O(d) coordinate standard deviations from running shifted moments
        for j in 0..d {
            let mean_shift = sum_x[j] * inv_nl;
            let var = (sum_x2[j] * inv_nl - mean_shift * mean_shift).max(0.0);
            let box_w = bounds[j].1 - bounds[j].0;
            std_dev[j] = var.sqrt().max(box_w * 1e-4);
        }

        // Replace worst live point with a new point satisfying L(theta) >= worst_l
        // (non-strict inequality allows free mixing across flat/censored likelihood plateaus
        // instead of collapsing live points onto exact duplicates of `copy_idx`).
        let mut copy_idx = rng.next_usize(nl);
        if copy_idx == worst_idx {
            copy_idx = (copy_idx + 1) % nl;
        }
        cur_x.copy_from_slice(&live_x[copy_idx * d..(copy_idx + 1) * d]);
        let mut cur_l = live_l[copy_idx];

        let mut accepted = 0usize;
        for m in 0..mcmc_steps {
            if m % 2 == 0 && nl >= 4 {
                // Differential Evolution move along difference of two random live points (handles correlated ridges!)
                let a_idx = rng.next_usize(nl);
                let mut b_idx = rng.next_usize(nl);
                if b_idx == a_idx {
                    b_idx = (b_idx + 1) % nl;
                }
                let gamma = de_base_gamma * scale_factor * (0.5 + rng.next_f64());
                let row_a = &live_x[a_idx * d..(a_idx + 1) * d];
                let row_b = &live_x[b_idx * d..(b_idx + 1) * d];
                for j in 0..d {
                    cand[j] = cur_x[j] + gamma * (row_a[j] - row_b[j]);
                }
            } else {
                // Axis-aligned scaled Gaussian step
                let step_s = scale_factor * rw_base_step;
                for j in 0..d {
                    cand[j] = cur_x[j] + rng.next_normal() * std_dev[j] * step_s;
                }
            }

            let mut inside = true;
            for j in 0..d {
                if !cand[j].is_finite() || cand[j] < bounds[j].0 || cand[j] > bounds[j].1 {
                    inside = false;
                    break;
                }
            }
            if inside && in_domain(&cand) {
                let cl = log_l(&cand);
                if !cl.is_nan() && cl >= worst_l {
                    cur_x.copy_from_slice(&cand);
                    cur_l = cl;
                    accepted += 1;
                }
            }
        }

        // Adapt step scale toward ~35% acceptance
        let acc_rate = (accepted as f64) * inv_mcmc_steps;
        if acc_rate > 0.45 {
            scale_factor = (scale_factor * 1.08).min(2.5);
        } else if acc_rate < 0.20 {
            scale_factor = (scale_factor * 0.88).max(0.05);
        }

        // O(d) update of shifted moments when replacing worst_idx
        let worst_row = &mut live_x[worst_idx * d..(worst_idx + 1) * d];
        for j in 0..d {
            let ox = worst_row[j] - ref_mean[j];
            let nx = cur_x[j] - ref_mean[j];
            sum_x[j] += nx - ox;
            sum_x2[j] += nx * nx - ox * ox;
        }
        worst_row.copy_from_slice(&cur_x);
        live_l[worst_idx] = cur_l;
        if cur_l > log_l_max {
            log_l_max = cur_l;
        }

        // Stopping criterion: remaining evidence fraction < tol_remaining
        let log_z_rem = log_l_max + log_x_curr;
        if iter > nl && (log_z_rem - ln_z) < ln_tol_remaining {
            break;
        }
    }

    // Add final contribution of remaining live points: (X_final / N_live) * sum(L_i)
    let log_w_final = log_x_prev - (nl as f64).ln();
    for &lv in &live_l {
        if lv.is_finite() {
            let log_w_l = log_w_final + lv;
            let ln_z_new = ln_add(ln_z, log_w_l);
            if ln_z_new.is_finite() && ln_z.is_finite() {
                let h_next = (log_w_l - ln_z_new).exp() * lv
                    + (ln_z - ln_z_new).exp() * (h_info + ln_z)
                    - ln_z_new;
                if h_next.is_finite() {
                    h_info = h_next.max(0.0);
                }
            }
            ln_z = ln_z_new;
        }
    }

    let ln_z_err = (h_info.max(0.05) / (nl as f64)).sqrt();
    let final_live: Vec<Vec<f64>> = live_x.chunks_exact(d).map(|c| c.to_vec()).collect();

    (
        GenericNestedOutput {
            ln_z,
            ln_z_err,
            information_h: h_info,
            log_l_max,
            n_iterations: n_iter,
        },
        final_live,
    )
}

/// Interpret Bayes factor $|\Delta \ln \mathcal{Z}|$ on the Kass & Raftery (1995) / Trotta (2008)
/// Jeffreys scale.
pub fn jeffreys_scale_label(abs_delta_ln_z: f64) -> &'static str {
    if !abs_delta_ln_z.is_finite() || abs_delta_ln_z < 1.0 {
        "Inconclusive"
    } else if abs_delta_ln_z < 2.5 {
        "Weak"
    } else if abs_delta_ln_z < 5.0 {
        "Moderate"
    } else if abs_delta_ln_z < 10.0 {
        "Strong"
    } else {
        "Decisive"
    }
}

#[allow(clippy::too_many_arguments)]
fn evaluate_nested_model(
    model_id: &str,
    model_label: &str,
    obs: &[ParsedObs],
    redshift: f64,
    cloudy_model: IonizationModel,
    model_kind: AbsorberModelKind,
    fit_c_alpha: bool,
    priors: &PriorBounds,
    n_live: usize,
    seed: u64,
) -> Result<NestedEvidenceResult, String> {
    let fwd = ForwardModel::new(
        obs.to_vec(),
        redshift,
        cloudy_model,
        model_kind,
        fit_c_alpha,
        priors,
    )?;
    let bounds: Vec<(f64, f64)> = fwd.params.iter().map(|p| (p.lo, p.hi)).collect();
    let max_iter = (n_live * 28).clamp(800, 7500);
    let out = nested_sample_box(
        &bounds,
        |theta| fwd.in_prior(theta),
        |theta| fwd.log_posterior(theta),
        n_live,
        max_iter,
        0.02,
        seed,
    );
    Ok(NestedEvidenceResult {
        model_id: model_id.to_string(),
        model_label: model_label.to_string(),
        cloudy_model: cloudy_model.id().to_string(),
        model_kind,
        n_params: fwd.dim(),
        n_live,
        n_iterations: out.n_iterations,
        ln_z: out.ln_z,
        ln_z_err: out.ln_z_err,
        information_h: out.information_h,
        log_l_max: out.log_l_max,
        delta_ln_z: 0.0,
        posterior_prob: 0.0,
        jeffreys_verdict: String::new(),
    })
}

// ============================================================================
// Convergence Diagnostics, KDE & 2D HPD Contours
// ============================================================================

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * (sorted.len() - 1) as f64;
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let f = pos - lo as f64;
    sorted[lo] * (1.0 - f) + sorted[hi] * f
}

/// Split Gelman-Rubin $\hat{R}$ across walkers (splitting each walker chain in half).
fn split_gelman_rubin(walker_series: &[Vec<f64>]) -> f64 {
    let mut split_chains: Vec<&[f64]> = Vec::with_capacity(walker_series.len() * 2);
    for ch in walker_series {
        if ch.len() >= 8 {
            if ch.iter().any(|v| !v.is_finite()) {
                return f64::NAN;
            }
            let mid = ch.len() / 2;
            split_chains.push(&ch[..mid]);
            split_chains.push(&ch[mid..mid * 2]);
        }
    }
    let m = split_chains.len();
    if m < 4 {
        return 1.0;
    }
    let n = split_chains[0].len() as f64;
    let mut means = Vec::with_capacity(m);
    let mut vars = Vec::with_capacity(m);
    for ch in &split_chains {
        let mu = ch.iter().sum::<f64>() / n;
        let var = ch.iter().map(|v| (v - mu) * (v - mu)).sum::<f64>() / (n - 1.0).max(1.0);
        if !mu.is_finite() || !var.is_finite() {
            return f64::NAN;
        }
        means.push(mu);
        vars.push(var);
    }
    let grand_mean = means.iter().sum::<f64>() / (m as f64);
    let b = (n / ((m - 1) as f64))
        * means
            .iter()
            .map(|&mu| (mu - grand_mean) * (mu - grand_mean))
            .sum::<f64>();
    let w = vars.iter().sum::<f64>() / (m as f64);
    if !grand_mean.is_finite() || !b.is_finite() || !w.is_finite() {
        return f64::NAN;
    }
    if w <= 1e-15 {
        return 1.0;
    }
    let var_hat = ((n - 1.0) / n) * w + (1.0 / n) * b;
    if !var_hat.is_finite() {
        return f64::NAN;
    }
    (var_hat / w).max(1.0).sqrt()
}

/// Estimate integrated autocorrelation time $\tau_{\rm int}$ via Sokal windowing on the
/// ensemble-averaged autocorrelation function across walkers.
fn integrated_autocorr_time(walker_series: &[Vec<f64>]) -> f64 {
    if walker_series.is_empty() || walker_series[0].len() < 16 {
        return 1.0;
    }
    let n = walker_series[0].len();
    let max_lag = (n / 3).min(500);
    let mut chain_stats: Vec<(&[f64], f64, f64)> = Vec::with_capacity(walker_series.len());

    for ch in walker_series {
        if ch.len() < n || ch[..n].iter().any(|v| !v.is_finite()) {
            continue;
        }
        let mu = ch[..n].iter().sum::<f64>() / (n as f64);
        let var = ch[..n].iter().map(|&v| (v - mu) * (v - mu)).sum::<f64>() / (n as f64);
        if !mu.is_finite() || !var.is_finite() || var <= 1e-15 {
            continue;
        }
        chain_stats.push((&ch[..n], mu, 1.0 / var));
    }
    if chain_stats.is_empty() {
        return 1.0;
    }

    let inv_valid = 1.0 / (chain_stats.len() as f64);
    let mut tau = 1.0_f64;
    for lag in 1..=max_lag {
        let count = (n - lag) as f64;
        let mut rho_sum = 0.0_f64;
        for &(ch, mu, inv_var) in &chain_stats {
            let mut cov = 0.0_f64;
            for t in 0..(n - lag) {
                cov += (ch[t] - mu) * (ch[t + lag] - mu);
            }
            rho_sum += (cov / count) * inv_var;
        }
        let rho = rho_sum * inv_valid;
        if rho <= 0.0 {
            break;
        }
        tau += 2.0 * rho;
        if (lag as f64) >= 5.0 * tau {
            break;
        }
    }
    tau.max(1.0)
}

#[allow(clippy::too_many_arguments)]
fn build_parameter_posterior(
    key: &str,
    label: &str,
    latex_label: &str,
    unit: &str,
    is_derived: bool,
    samples: &[f64],
    walker_series: &[Vec<f64>],
    map_value: f64,
) -> ParameterPosterior {
    if samples.is_empty() {
        return ParameterPosterior {
            key: key.to_string(),
            label: label.to_string(),
            latex_label: latex_label.to_string(),
            unit: unit.to_string(),
            is_derived,
            median: f64::NAN,
            mean: f64::NAN,
            std: f64::NAN,
            p16: f64::NAN,
            p84: f64::NAN,
            p025: f64::NAN,
            p975: f64::NAN,
            map_value,
            r_hat: f64::NAN,
            ess: 0.0,
            tau_int: f64::NAN,
            kde_x: Vec::new(),
            kde_y: Vec::new(),
            hist_edges: Vec::new(),
            hist_counts: Vec::new(),
        };
    }
    let mut sorted = samples.to_vec();
    sorted.sort_by(|a, b| a.total_cmp(b));
    let n = sorted.len();
    let mean = sorted.iter().sum::<f64>() / (n as f64);
    let var = sorted.iter().map(|&v| (v - mean) * (v - mean)).sum::<f64>() / (n as f64);
    let std = var.sqrt();
    let median = quantile_sorted(&sorted, 0.50);
    let p16 = quantile_sorted(&sorted, 0.15865);
    let p84 = quantile_sorted(&sorted, 0.84135);
    let p025 = quantile_sorted(&sorted, 0.02275);
    let p975 = quantile_sorted(&sorted, 0.97725);

    let r_hat = split_gelman_rubin(walker_series);
    let tau_int = integrated_autocorr_time(walker_series);
    let ess = ((samples.len() as f64) / tau_int).clamp(1.0, samples.len() as f64);

    // Plotting range: robust 0.5th-99.5th percentile padded slightly
    let q_lo = quantile_sorted(&sorted, 0.005);
    let q_hi = quantile_sorted(&sorted, 0.995);
    let span = (q_hi - q_lo).max(std * 2.0).max(0.06);
    let x_min = q_lo - 0.12 * span;
    let x_max = q_hi + 0.12 * span;

    // 28-bin histogram
    const N_BINS: usize = 28;
    const N_KDE: usize = 48;
    if !x_min.is_finite() || !x_max.is_finite() || x_max <= x_min {
        return ParameterPosterior {
            key: key.to_string(),
            label: label.to_string(),
            latex_label: latex_label.to_string(),
            unit: unit.to_string(),
            is_derived,
            median,
            mean,
            std,
            p16,
            p84,
            p025,
            p975,
            map_value,
            r_hat,
            ess,
            tau_int,
            kde_x: Vec::new(),
            kde_y: Vec::new(),
            hist_edges: Vec::new(),
            hist_counts: Vec::new(),
        };
    }
    let mut hist_edges = Vec::with_capacity(N_BINS + 1);
    for i in 0..=N_BINS {
        hist_edges.push(x_min + (x_max - x_min) * (i as f64) / (N_BINS as f64));
    }
    let mut hist_counts = vec![0.0_f64; N_BINS];
    let inv_w = (N_BINS as f64) / (x_max - x_min).max(1e-9);
    for &v in samples {
        if v.is_finite() && v >= x_min && v <= x_max {
            let idx = (((v - x_min) * inv_w).floor() as usize).min(N_BINS - 1);
            hist_counts[idx] += 1.0;
        }
    }
    let max_c = hist_counts.iter().copied().fold(0.0_f64, f64::max).max(1.0);
    let inv_max_c = 1.0 / max_c;
    for c in &mut hist_counts {
        *c *= inv_max_c;
    }

    // 48-point smooth 1D Gaussian KDE (Silverman bandwidth on binned samples for O(N_grid^2) speed)
    let iqr = (quantile_sorted(&sorted, 0.75) - quantile_sorted(&sorted, 0.25)).max(1e-6);
    let sigma_rob = std.min(iqr / 1.349).max(span * 0.03);
    let bw = (1.06 * sigma_rob * (n as f64).powf(-0.2)).max((x_max - x_min) / 28.0);
    let kde_step = (x_max - x_min) / ((N_KDE - 1) as f64);
    let kde_x: Vec<f64> = (0..N_KDE).map(|i| x_min + kde_step * (i as f64)).collect();
    // Bin onto 96 fine cells then convolve with exact Gaussian kernel
    const N_FINE: usize = 96;
    let mut fine = [0.0_f64; N_FINE];
    let inv_fine = (N_FINE as f64) / (x_max - x_min).max(1e-9);
    for &v in samples {
        if v.is_finite() && v >= x_min && v <= x_max {
            let idx = (((v - x_min) * inv_fine).floor() as usize).min(N_FINE - 1);
            fine[idx] += 1.0;
        }
    }
    let fine_dx = (x_max - x_min) / (N_FINE as f64);
    let mut fine_centers = [0.0_f64; N_FINE];
    for (fi, fc) in fine_centers.iter_mut().enumerate() {
        *fc = x_min + (fi as f64 + 0.5) * fine_dx;
    }
    let mut kde_y = vec![0.0_f64; N_KDE];
    let neg_inv_2bw2 = -0.5 / (bw * bw);
    for (gi, &gx) in kde_x.iter().enumerate() {
        let mut acc = 0.0;
        for fi in 0..N_FINE {
            let cnt = fine[fi];
            if cnt == 0.0 {
                continue;
            }
            let dx = gx - fine_centers[fi];
            acc += cnt * (dx * dx * neg_inv_2bw2).exp();
        }
        kde_y[gi] = acc;
    }
    let max_k = kde_y.iter().copied().fold(0.0_f64, f64::max).max(1e-12);
    let inv_max_k = 1.0 / max_k;
    for y in &mut kde_y {
        *y *= inv_max_k;
    }

    ParameterPosterior {
        key: key.to_string(),
        label: label.to_string(),
        latex_label: latex_label.to_string(),
        unit: unit.to_string(),
        is_derived,
        median,
        mean,
        std,
        p16,
        p84,
        p025,
        p975,
        map_value,
        r_hat,
        ess,
        tau_int,
        kde_x,
        kde_y,
        hist_edges,
        hist_counts,
    }
}

/// Build a smooth 36×36 2D Gaussian-KDE density grid + exact 68.27% / 95.45% HPD contour thresholds.
fn build_corner_pair_2d(
    row_idx: usize,
    col_idx: usize,
    x_param: &ParameterPosterior,
    y_param: &ParameterPosterior,
    xs: &[f64],
    ys: &[f64],
) -> CornerPair2D {
    const NX: usize = 36;
    const NY: usize = 36;
    let x_min = *x_param.hist_edges.first().unwrap_or(&0.0);
    let x_max = *x_param.hist_edges.last().unwrap_or(&1.0);
    let y_min = *y_param.hist_edges.first().unwrap_or(&0.0);
    let y_max = *y_param.hist_edges.last().unwrap_or(&1.0);

    // 2D histogram on NX × NY (stack-allocated scratch, zero per-pair heap allocs)
    let mut hist = [0.0_f64; NX * NY];
    let n = xs.len().min(ys.len());
    if n == 0 || !x_min.is_finite() || !x_max.is_finite() || !y_min.is_finite() || !y_max.is_finite() {
        return CornerPair2D {
            row_idx,
            col_idx,
            x_key: x_param.key.clone(),
            y_key: y_param.key.clone(),
            nx: NX,
            ny: NY,
            x_min,
            x_max,
            y_min,
            y_max,
            density: vec![0.0_f64; NX * NY],
            level_68: 0.0,
            level_95: 0.0,
            corr_r: 0.0,
        };
    }
    let inv_wx = (NX as f64) / (x_max - x_min).max(1e-9);
    let inv_wy = (NY as f64) / (y_max - y_min).max(1e-9);

    let mut sum_x = 0.0;
    let mut sum_y = 0.0;
    let mut n_finite = 0usize;
    for i in 0..n {
        let x = xs[i];
        let y = ys[i];
        if !x.is_finite() || !y.is_finite() {
            continue;
        }
        sum_x += x;
        sum_y += y;
        n_finite += 1;
        if x >= x_min && x <= x_max && y >= y_min && y <= y_max {
            let ix = (((x - x_min) * inv_wx).floor() as usize).min(NX - 1);
            let iy = (((y - y_min) * inv_wy).floor() as usize).min(NY - 1);
            hist[iy * NX + ix] += 1.0;
        }
    }
    let corr_r = if n_finite > 0 {
        let inv_nf = 1.0 / (n_finite as f64);
        let mx = sum_x * inv_nf;
        let my = sum_y * inv_nf;
        let mut cov = 0.0;
        let mut vx = 0.0;
        let mut vy = 0.0;
        for i in 0..n {
            let x = xs[i];
            let y = ys[i];
            if !x.is_finite() || !y.is_finite() {
                continue;
            }
            let dx = x - mx;
            let dy = y - my;
            cov += dx * dy;
            vx += dx * dx;
            vy += dy * dy;
        }
        if vx > 1e-15 && vy > 1e-15 {
            (cov / (vx * vy).sqrt()).clamp(-1.0, 1.0)
        } else {
            0.0
        }
    } else {
        0.0
    };

    // Separable Gaussian smoothing (sigma = 1.35 bins) -> crisp publication contours
    const RADIUS: isize = 4;
    const KLEN: usize = (2 * RADIUS + 1) as usize;
    let sigma_bin = 1.35_f64;
    let neg_inv_2s2 = -0.5 / (sigma_bin * sigma_bin);
    let mut kernel = [0.0_f64; KLEN];
    let mut ksum = 0.0;
    for k in -RADIUS..=RADIUS {
        let kf = k as f64;
        let w = (kf * kf * neg_inv_2s2).exp();
        kernel[(k + RADIUS) as usize] = w;
        ksum += w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in &mut kernel {
        *w *= inv_ksum;
    }

    let mut tmp = [0.0_f64; NX * NY];
    for iy in 0..NY {
        let row_off = iy * NX;
        for ix in 0..NX {
            let mut acc = 0.0;
            for k in -RADIUS..=RADIUS {
                let jx = (ix as isize + k).clamp(0, (NX - 1) as isize) as usize;
                acc += hist[row_off + jx] * kernel[(k + RADIUS) as usize];
            }
            tmp[row_off + ix] = acc;
        }
    }
    let mut density = vec![0.0_f64; NX * NY];
    for iy in 0..NY {
        let row_off = iy * NX;
        for ix in 0..NX {
            let mut acc = 0.0;
            for k in -RADIUS..=RADIUS {
                let jy = (iy as isize + k).clamp(0, (NY - 1) as isize) as usize;
                acc += tmp[jy * NX + ix] * kernel[(k + RADIUS) as usize];
            }
            density[row_off + ix] = acc;
        }
    }

    let max_d = density.iter().copied().fold(0.0_f64, f64::max).max(1e-12);
    let inv_max_d = 1.0 / max_d;
    for d in &mut density {
        *d *= inv_max_d;
    }

    // Compute exact HPD density thresholds enclosing 68.27% and 95.45% of total mass
    let mut sorted_d = density.clone();
    sorted_d.sort_by(|a, b| b.total_cmp(a));
    let total_mass = sorted_d.iter().sum::<f64>().max(1e-12);
    let thresh_68 = 0.6827 * total_mass;
    let thresh_95 = 0.9545 * total_mass;
    let mut cum = 0.0;
    let mut level_68 = 0.35;
    let mut level_95 = 0.08;
    let mut found_68 = false;
    for &val in &sorted_d {
        cum += val;
        if !found_68 && cum >= thresh_68 {
            level_68 = val;
            found_68 = true;
        }
        if cum >= thresh_95 {
            level_95 = val;
            break;
        }
    }
    if level_95 >= level_68 {
        level_95 = level_68 * 0.35;
    }

    CornerPair2D {
        row_idx,
        col_idx,
        x_key: x_param.key.clone(),
        y_key: y_param.key.clone(),
        nx: NX,
        ny: NY,
        x_min,
        x_max,
        y_min,
        y_max,
        density,
        level_68,
        level_95,
        corr_r,
    }
}

// ============================================================================
// High-Level Public API: Inference, Model Comparison, Presets, Exporters
// ============================================================================

/// Hard upper bound on ion column-density constraints per Bayesian inference / model comparison
/// request to prevent multi-billion-iteration Cloudy interpolation CPU starvation.
pub const MAX_BAYESIAN_OBSERVATIONS: usize = 64;

/// Run Goodman-Weare affine-invariant ensemble MCMC on multi-ion absorber column densities,
/// compute 1D/2D corner-plot posteriors, derived physical quantities, posterior predictive
/// checks, optional inline Bayes Factor ($\Delta \ln \mathcal{Z}$), and ApJ LaTeX + CSV exports.
pub fn infer_absorber(req: &BayesianInferRequest) -> Result<BayesianInferResult, String> {
    let t0 = std::time::Instant::now();
    if req.observations.is_empty() {
        return Err("At least one ion column-density constraint is required".into());
    }
    if req.observations.len() > MAX_BAYESIAN_OBSERVATIONS {
        return Err(format!(
            "Too many ion column-density constraints ({}, maximum allowed is {MAX_BAYESIAN_OBSERVATIONS})",
            req.observations.len()
        ));
    }
    let parsed_obs: Vec<ParsedObs> = req
        .observations
        .iter()
        .map(ParsedObs::from_constraint)
        .collect::<Result<Vec<_>, _>>()?;

    let cloudy_model: IonizationModel = req.cloudy_model.parse()?;
    let redshift = validate_redshift(req.redshift)?;
    let n_walkers = (req.n_walkers.clamp(16, 128) / 2) * 2;
    let n_burn = req.n_burn.clamp(40, 2000);
    let n_steps = req.n_steps.clamp(80, 4000);
    let system_name = req
        .system_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("CGM Absorber System")
        .to_string();

    let fwd = ForwardModel::new(
        parsed_obs.clone(),
        redshift,
        cloudy_model,
        req.model_kind,
        req.fit_c_alpha,
        &req.priors,
    )?;

    let ens = run_goodman_weare(&fwd, n_walkers, n_burn, n_steps, req.seed);
    let n_samples = ens.n_samples();
    let d = fwd.dim();

    // Assemble sampled + derived parameter columns for Corner Plot from the flat chain buffer
    let mut corner_cols: Vec<Vec<f64>> = (0..d)
        .map(|j| {
            (0..n_samples)
                .map(|idx| ens.flat_sample(idx)[j])
                .collect()
        })
        .collect();
    let mut corner_walker_series: Vec<Vec<Vec<f64>>> = (0..d)
        .map(|j| {
            (0..ens.n_walkers)
                .map(|w| {
                    (0..ens.n_steps)
                        .map(|s| ens.sample(w, s)[j])
                        .collect()
                })
                .collect()
        })
        .collect();

    // Compute derived_physics ONCE over all nw * n_steps samples (eliminates 50% duplicate CLOUDY work)
    let derived_flat: Vec<(f64, f64, f64, f64)> = ens
        .chain_data
        .par_chunks_exact(d)
        .map(|s| fwd.derived_physics(s))
        .collect();
    let map_derived = fwd.derived_physics(&ens.map_theta);

    let log_u_flat: Vec<f64> = derived_flat.iter().map(|v| v.0).collect();
    let log_l_flat: Vec<f64> = derived_flat.iter().map(|v| v.1).collect();
    let log_p_flat: Vec<f64> = derived_flat.iter().map(|v| v.2).collect();
    let log_nh_or_hi_flat: Vec<f64> = derived_flat.iter().map(|v| v.3).collect();

    let log_u_chains: Vec<Vec<f64>> = (0..ens.n_walkers)
        .map(|w| {
            let base = w * ens.n_steps;
            derived_flat[base..base + ens.n_steps]
                .iter()
                .map(|v| v.0)
                .collect()
        })
        .collect();
    let log_l_chains: Vec<Vec<f64>> = (0..ens.n_walkers)
        .map(|w| {
            let base = w * ens.n_steps;
            derived_flat[base..base + ens.n_steps]
                .iter()
                .map(|v| v.1)
                .collect()
        })
        .collect();
    let log_p_chains: Vec<Vec<f64>> = (0..ens.n_walkers)
        .map(|w| {
            let base = w * ens.n_steps;
            derived_flat[base..base + ens.n_steps]
                .iter()
                .map(|v| v.2)
                .collect()
        })
        .collect();
    let log_nh_or_hi_chains: Vec<Vec<f64>> = (0..ens.n_walkers)
        .map(|w| {
            let base = w * ens.n_steps;
            derived_flat[base..base + ens.n_steps]
                .iter()
                .map(|v| v.3)
                .collect()
        })
        .collect();

    let mut parameters: Vec<ParameterPosterior> = Vec::new();
    for j in 0..d {
        let p = &fwd.params[j];
        parameters.push(build_parameter_posterior(
            p.key,
            p.label,
            p.latex_label,
            p.unit,
            false,
            &corner_cols[j],
            &corner_walker_series[j],
            ens.map_theta[j],
        ));
    }

    let mut extra_derived: Vec<ParameterPosterior> = Vec::new();
    match req.model_kind {
        AbsorberModelKind::SinglePhasePie => {
            // Put log U and log L_cloud directly in the 6x6 Corner Plot!
            corner_cols.push(log_u_flat.clone());
            corner_walker_series.push(log_u_chains.clone());
            parameters.push(build_parameter_posterior(
                "log_u",
                "log U",
                "\\log U",
                "",
                true,
                &log_u_flat,
                &log_u_chains,
                map_derived.0,
            ));

            corner_cols.push(log_l_flat.clone());
            corner_walker_series.push(log_l_chains.clone());
            parameters.push(build_parameter_posterior(
                "log_l_kpc",
                "log L_cloud",
                "\\log(L_{\\rm cloud}/\\mathrm{kpc})",
                "kpc",
                true,
                &log_l_flat,
                &log_l_chains,
                map_derived.1,
            ));

            extra_derived.push(build_parameter_posterior(
                "log_p_kb",
                "log (P/k_B)",
                "\\log(P/k_{\\rm B})",
                "K cm^-3",
                true,
                &log_p_flat,
                &log_p_chains,
                map_derived.2,
            ));
            extra_derived.push(build_parameter_posterior(
                "log_n_h_total",
                "log N_H",
                "\\log(N_{\\rm H}/\\mathrm{cm}^{-2})",
                "cm^-2",
                true,
                &log_nh_or_hi_flat,
                &log_nh_or_hi_chains,
                map_derived.3,
            ));
        }
        AbsorberModelKind::TwoPhasePieCie => {
            // 6 sampled params already fill the 6x6 corner cleanly; put log U, log L, log P/kB, log N_H,1 in extra_derived
            extra_derived.push(build_parameter_posterior(
                "log_u",
                "log U_1",
                "\\log U_1",
                "",
                true,
                &log_u_flat,
                &log_u_chains,
                map_derived.0,
            ));
            extra_derived.push(build_parameter_posterior(
                "log_l_kpc",
                "log L_1",
                "\\log(L_1/\\mathrm{kpc})",
                "kpc",
                true,
                &log_l_flat,
                &log_l_chains,
                map_derived.1,
            ));
            extra_derived.push(build_parameter_posterior(
                "log_p_kb",
                "log (P/k_B)",
                "\\log(P/k_{\\rm B})",
                "K cm^-3",
                true,
                &log_p_flat,
                &log_p_chains,
                map_derived.2,
            ));
            extra_derived.push(build_parameter_posterior(
                "log_n_h_total",
                "log N_H,1",
                "\\log(N_{\\rm H,1}/\\mathrm{cm}^{-2})",
                "cm^-2",
                true,
                &log_nh_or_hi_flat,
                &log_nh_or_hi_chains,
                map_derived.3,
            ));
        }
        AbsorberModelKind::PureCie => {
            // Add derived log N_HI into the 4x4 Corner Plot.
            // Density-dependent quantities (log U, log L_cloud, log P/k_B) are omitted
            // because pure collisional ionization equilibrium does not constrain n_H.
            corner_cols.push(log_nh_or_hi_flat.clone());
            corner_walker_series.push(log_nh_or_hi_chains.clone());
            parameters.push(build_parameter_posterior(
                "log_n_hi",
                "log N_HI",
                "\\log(N_{\\rm HI}/\\mathrm{cm}^{-2})",
                "cm^-2",
                true,
                &log_nh_or_hi_flat,
                &log_nh_or_hi_chains,
                map_derived.3,
            ));
        }
    }

    // Build all lower-triangle 2D KDE contour cells in parallel
    let n_corner = parameters.len();
    let mut pair_indices = Vec::new();
    for row in 1..n_corner {
        for col in 0..row {
            pair_indices.push((row, col));
        }
    }
    let corner_pairs: Vec<CornerPair2D> = pair_indices
        .into_par_iter()
        .map(|(row, col)| {
            build_corner_pair_2d(
                row,
                col,
                &parameters[col],
                &parameters[row],
                &corner_cols[col],
                &corner_cols[row],
            )
        })
        .collect();

    // Thinned scatter samples (up to 400 evenly spaced points)
    let max_scatter = 400usize;
    let scatter_stride = (n_samples / max_scatter).max(1);
    let mut scatter_samples = Vec::with_capacity(max_scatter);
    let mut idx = 0usize;
    while idx < n_samples && scatter_samples.len() < max_scatter {
        let mut pt = Vec::with_capacity(n_corner);
        for col in &corner_cols {
            pt.push((col[idx] * 10_000.0).round() / 10_000.0);
        }
        scatter_samples.push(pt);
        idx += scatter_stride;
    }

    // Thinned walker traces (up to 16 walkers × up to 140 steps)
    let trace_walkers = n_walkers.min(16);
    let trace_stride = (n_steps / 140).max(1);
    let step_indices: Vec<usize> = (0..n_steps).step_by(trace_stride).collect();
    let traces: Vec<ParameterTrace> = (0..d)
        .map(|j| {
            let chains = (0..trace_walkers)
                .map(|w| {
                    step_indices
                        .iter()
                        .map(|&s| (ens.sample(w, s)[j] * 10_000.0).round() / 10_000.0)
                        .collect()
                })
                .collect();
            ParameterTrace {
                key: fwd.params[j].key.to_string(),
                label: fwd.params[j].label.to_string(),
                step_indices: step_indices.clone(),
                chains,
            }
        })
        .collect();

    // Posterior predictive checks across a thinned draw of up to 500 samples
    let pp_stride = (n_samples / 500).max(1);
    let pp_indices: Vec<usize> = (0..n_samples).step_by(pp_stride).collect();
    let mut chi2_det = 0.0_f64;
    let mut n_det = 0usize;
    let mut n_ul = 0usize;
    let mut n_ll = 0usize;

    let predictive_checks: Vec<IonPredictiveCheck> = parsed_obs
        .iter()
        .map(|o| {
            let mut preds = Vec::with_capacity(pp_indices.len());
            let mut p1s = Vec::new();
            let mut p2s = Vec::new();
            for &si in &pp_indices {
                let (pred, p1, p2) = fwd.predict_ion_components(ens.flat_sample(si), o);
                preds.push(pred);
                if let Some(v1) = p1 {
                    p1s.push(v1);
                }
                if let Some(v2) = p2 {
                    p2s.push(v2);
                }
            }
            preds.sort_by(|a, b| a.total_cmp(b));
            let (pred_map, _, _) = fwd.predict_ion_components(&ens.map_theta, o);
            let pred_median = quantile_sorted(&preds, 0.50);
            let pred_p16 = quantile_sorted(&preds, 0.15865);
            let pred_p84 = quantile_sorted(&preds, 0.84135);
            let pred_p025 = quantile_sorted(&preds, 0.02275);
            let pred_p975 = quantile_sorted(&preds, 0.97725);

            let (residual_sigma, satisfied) = match o.flag {
                ObsCensorFlag::Detection => {
                    n_det += 1;
                    let r_map = (pred_map - o.log_n) / o.sigma;
                    chi2_det += r_map * r_map;
                    let r = (pred_median - o.log_n) / o.sigma;
                    (r, r.abs() <= 2.0)
                }
                ObsCensorFlag::UpperLimit => {
                    n_ul += 1;
                    let excess = (pred_median - o.log_n) / o.sigma;
                    (excess.max(0.0), pred_median <= o.log_n + o.sigma)
                }
                ObsCensorFlag::LowerLimit => {
                    n_ll += 1;
                    let deficit = (o.log_n - pred_median) / o.sigma;
                    (-deficit.max(0.0), pred_median >= o.log_n - o.sigma)
                }
            };

            let phase1_median = if !p1s.is_empty() {
                p1s.sort_by(|a, b| a.total_cmp(b));
                Some(quantile_sorted(&p1s, 0.50))
            } else {
                None
            };
            let phase2_median = if !p2s.is_empty() {
                p2s.sort_by(|a, b| a.total_cmp(b));
                Some(quantile_sorted(&p2s, 0.50))
            } else {
                None
            };

            IonPredictiveCheck {
                ion: o.ion.spec().name.to_string(),
                label: o.ion.spec().label.to_string(),
                obs_log_n: o.log_n,
                obs_sigma: o.sigma,
                flag: o.flag,
                pred_median,
                pred_p16,
                pred_p84,
                pred_p025,
                pred_p975,
                pred_map,
                residual_sigma,
                satisfied,
                phase1_median,
                phase2_median,
            }
        })
        .collect();

    // Convergence metrics over sampled parameters (propagate NaN instead of masking it)
    let max_r_hat = parameters
        .iter()
        .filter(|p| !p.is_derived)
        .map(|p| p.r_hat)
        .fold(1.0_f64, |acc, r| {
            if acc.is_nan() || r.is_nan() {
                f64::NAN
            } else {
                acc.max(r)
            }
        });
    let min_ess = parameters
        .iter()
        .filter(|p| !p.is_derived)
        .map(|p| p.ess)
        .fold(f64::INFINITY, f64::min);
    let max_tau_int = parameters
        .iter()
        .filter(|p| !p.is_derived)
        .map(|p| p.tau_int)
        .fold(1.0_f64, |acc, t| {
            if acc.is_nan() || t.is_nan() {
                f64::NAN
            } else {
                acc.max(t)
            }
        });

    let diagnostics = McmcDiagnostics {
        n_walkers,
        n_burn,
        n_steps,
        n_samples_total: n_samples,
        acceptance_fraction: ens.acceptance_fraction,
        max_r_hat,
        min_ess: if min_ess.is_finite() { min_ess } else { 1.0 },
        max_tau_int,
        converged: max_r_hat < 1.15 && ens.acceptance_fraction > 0.08,
        log_likelihood_map: ens.map_logp,
        chi2_detections_map: chi2_det,
        n_detections: n_det,
        n_upper_limits: n_ul,
        n_lower_limits: n_ll,
    };

    // Optional inline nested-sampling Bayes factor (1-phase PIE vs 2-phase PIE+CIE)
    let evidence_summary = if req.compute_evidence {
        let nl = req.n_live.clamp(48, 240);
        let (m1, m2) = rayon::join(
            || {
                evaluate_nested_model(
                    "single_phase_pie",
                    &format!("Single-Phase PIE ({})", cloudy_model.label()),
                    &parsed_obs,
                    redshift,
                    cloudy_model,
                    AbsorberModelKind::SinglePhasePie,
                    req.fit_c_alpha,
                    &req.priors,
                    nl,
                    req.seed ^ 0x1111_2222_3333_4444,
                )
            },
            || {
                evaluate_nested_model(
                    "two_phase_pie_cie",
                    &format!("Two-Phase PIE+CIE ({})", cloudy_model.label()),
                    &parsed_obs,
                    redshift,
                    cloudy_model,
                    AbsorberModelKind::TwoPhasePieCie,
                    req.fit_c_alpha,
                    &req.priors,
                    nl,
                    req.seed ^ 0x5555_6666_7777_8888,
                )
            },
        );
        Some(finalize_model_comparison(
            &system_name,
            redshift,
            vec![m1?, m2?],
            t0.elapsed().as_secs_f64() * 1000.0,
        ))
    } else {
        None
    };

    let mut result = BayesianInferResult {
        system_name,
        redshift,
        cloudy_model: cloudy_model.id().to_string(),
        cloudy_model_label: cloudy_model.label().to_string(),
        cloudy_provenance: cloudy_model.provenance().to_string(),
        model_kind: req.model_kind,
        model_label: req.model_kind.label().to_string(),
        fit_c_alpha: req.fit_c_alpha,
        seed: req.seed,
        parameters,
        extra_derived,
        corner_pairs,
        scatter_samples,
        traces,
        predictive_checks,
        diagnostics,
        evidence_summary,
        apj_latex: String::new(),
        csv: String::new(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };

    result.apj_latex = format_bayesian_apj_latex(&result);
    result.csv = format_bayesian_csv(&result);
    Ok(result)
}

/// Run full 4-model Skilling (2004) Nested Sampling comparison across:
/// 1. Single-Phase PIE (`CLOUDY c17.03 / FG11`),
/// 2. Single-Phase PIE (`CLOUDY c23.01 / FG20`),
/// 3. Two-Phase Multiphase (`Cool PIE + Warm CIE/PIE`, `CLOUDY c23.01 / FG20`),
/// 4. Pure Collisional Ionization Equilibrium (`CIE`).
pub fn compare_absorber_models(req: &ModelCompareRequest) -> Result<ModelComparisonResult, String> {
    let t0 = std::time::Instant::now();
    if req.observations.is_empty() {
        return Err("At least one ion column-density constraint is required".into());
    }
    if req.observations.len() > MAX_BAYESIAN_OBSERVATIONS {
        return Err(format!(
            "Too many ion column-density constraints ({}, maximum allowed is {MAX_BAYESIAN_OBSERVATIONS})",
            req.observations.len()
        ));
    }
    let parsed_obs: Vec<ParsedObs> = req
        .observations
        .iter()
        .map(ParsedObs::from_constraint)
        .collect::<Result<Vec<_>, _>>()?;
    let redshift = validate_redshift(req.redshift)?;
    let n_live = req.n_live.clamp(48, 400);
    let system_name = req
        .system_name
        .as_deref()
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("CGM Absorber System")
        .to_string();

    let specs = [
        (
            "pie_c17_fg11",
            "Single-Phase PIE (c17.03 / FG11)",
            IonizationModel::Cloudy17Fg11,
            AbsorberModelKind::SinglePhasePie,
            req.seed ^ 0x1010_1010,
        ),
        (
            "pie_c23_fg20",
            "Single-Phase PIE (c23.01 / FG20)",
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::SinglePhasePie,
            req.seed ^ 0x2020_2020,
        ),
        (
            "two_phase_pie_cie",
            "Two-Phase (Cool PIE + Warm CIE/PIE)",
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::TwoPhasePieCie,
            req.seed ^ 0x3030_3030,
        ),
        (
            "pure_cie",
            "Pure Collisional (CIE)",
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::PureCie,
            req.seed ^ 0x4040_4040,
        ),
    ];

    let models: Vec<NestedEvidenceResult> = specs
        .into_par_iter()
        .map(|(id, label, cm, mk, sd)| {
            evaluate_nested_model(
                id,
                label,
                &parsed_obs,
                redshift,
                cm,
                mk,
                req.fit_c_alpha,
                &req.priors,
                n_live,
                sd,
            )
        })
        .collect::<Result<Vec<_>, _>>()?;

    Ok(finalize_model_comparison(
        &system_name,
        redshift,
        models,
        t0.elapsed().as_secs_f64() * 1000.0,
    ))
}

fn finalize_model_comparison(
    system_name: &str,
    redshift: f64,
    mut models: Vec<NestedEvidenceResult>,
    elapsed_ms: f64,
) -> ModelComparisonResult {
    if models.is_empty() {
        return ModelComparisonResult {
            system_name: system_name.to_string(),
            redshift,
            reference_model_id: String::new(),
            best_model_id: String::new(),
            best_model_label: String::new(),
            delta_ln_z_two_vs_one: None,
            delta_ln_z_two_vs_one_err: None,
            verdict_summary: "No models evaluated".to_string(),
            models,
            elapsed_ms,
        };
    }
    // Reference = primary single-phase PIE model (prefer FG20 or first model)
    let ref_idx = models
        .iter()
        .position(|m| m.model_id == "pie_c23_fg20" || m.model_id == "single_phase_pie")
        .unwrap_or(0);
    let ref_ln_z = models[ref_idx].ln_z;
    let ref_id = models[ref_idx].model_id.clone();

    // Posterior model probabilities under equal model prior
    let mut log_norm = f64::NEG_INFINITY;
    for m in &models {
        log_norm = ln_add(log_norm, m.ln_z);
    }

    let mut best_idx: Option<usize> = None;
    let mut best_ln_z = f64::NEG_INFINITY;
    for (i, m) in models.iter_mut().enumerate() {
        m.delta_ln_z = m.ln_z - ref_ln_z;
        m.posterior_prob = if log_norm.is_finite() && m.ln_z.is_finite() {
            (m.ln_z - log_norm).exp().clamp(0.0, 1.0)
        } else if log_norm.is_finite() && m.ln_z == f64::NEG_INFINITY {
            0.0
        } else {
            f64::NAN
        };
        m.jeffreys_verdict = jeffreys_scale_label(m.delta_ln_z.abs()).to_string();
        if log_norm.is_finite() && m.ln_z.is_finite() && m.ln_z > best_ln_z {
            best_ln_z = m.ln_z;
            best_idx = Some(i);
        }
    }

    let two_opt = models
        .iter()
        .find(|m| m.model_kind == AbsorberModelKind::TwoPhasePieCie);
    let one_opt = models.get(ref_idx);

    let (delta_two_vs_one, delta_two_vs_one_err, verdict_summary) =
        if let (Some(two), Some(one)) = (two_opt, one_opt) {
            let dz = two.ln_z - one.ln_z;
            let err = (two.ln_z_err * two.ln_z_err + one.ln_z_err * one.ln_z_err).sqrt();
            let dir = if !dz.is_finite() || !err.is_finite() {
                "Inconclusive: non-finite marginal likelihood difference".to_string()
            } else {
                let scale = jeffreys_scale_label(dz.abs());
                if dz >= 1.0 {
                    format!("{scale} evidence for 2-phase absorber (Δln Z = {dz:+.2} ± {err:.2})")
                } else if dz <= -1.0 {
                    format!("{scale} evidence favoring 1-phase PIE (Δln Z = {dz:+.2} ± {err:.2})")
                } else {
                    format!("Inconclusive between 1-phase and 2-phase (Δln Z = {dz:+.2} ± {err:.2})")
                }
            };
            (Some(dz), Some(err), dir)
        } else {
            let summary = if let Some(bi) = best_idx {
                format!("Preferred model: {}", models[bi].model_label)
            } else {
                "Inconclusive: non-finite marginal likelihood".to_string()
            };
            (None, None, summary)
        };

    let (best_model_id, best_model_label) = if let Some(bi) = best_idx {
        (models[bi].model_id.clone(), models[bi].model_label.clone())
    } else {
        (String::new(), String::new())
    };

    ModelComparisonResult {
        system_name: system_name.to_string(),
        redshift,
        reference_model_id: ref_id,
        best_model_id,
        best_model_label,
        delta_ln_z_two_vs_one: delta_two_vs_one,
        delta_ln_z_two_vs_one_err: delta_two_vs_one_err,
        verdict_summary,
        models,
        elapsed_ms,
    }
}

/// Generate synthetic noise-free CLOUDY column densities for a 1-phase PIE absorber (useful for
/// presets and synthetic recovery unit tests).
pub fn synthesize_single_phase_columns(
    ions: &[IonId],
    log_nh: f64,
    log_z: f64,
    log_t: f64,
    log_n_hi: f64,
    redshift: f64,
    cloudy_model: IonizationModel,
) -> Vec<(IonId, f64)> {
    let lf_hi = log10_ion_fraction_with_model(IonId::HI, log_nh, log_z, log_t, redshift, cloudy_model)
        .max(LOGF_MIN);
    let log_n_h = log_n_hi - lf_hi;
    ions.iter()
        .map(|&ion| {
            if ion == IonId::HI {
                (ion, log_n_hi)
            } else {
                let spec = ion.spec();
                let lf = log10_ion_fraction_with_model(ion, log_nh, log_z, log_t, redshift, cloudy_model)
                    .max(LOGF_MIN);
                let val = log_n_h
                    + spec.solar_abundance.max(1e-12).log10()
                    + if spec.scales_with_z { log_z } else { 0.0 }
                    + lf;
                (ion, val)
            }
        })
        .collect()
}

/// Generate synthetic noise-free CLOUDY column densities for a 2-phase (Cool PIE + Warm CIE/PIE) absorber.
#[allow(clippy::too_many_arguments)]
pub fn synthesize_two_phase_columns(
    ions: &[IonId],
    log_nh_1: f64,
    log_z: f64,
    log_t_1: f64,
    log_n_hi_1: f64,
    log_t_2: f64,
    log_n_h_2: f64,
    redshift: f64,
    cloudy_model: IonizationModel,
) -> Vec<(IonId, f64)> {
    let lf_hi_1 = log10_ion_fraction_with_model(
        IonId::HI,
        log_nh_1,
        log_z,
        log_t_1,
        redshift,
        cloudy_model,
    )
    .max(LOGF_MIN);
    let log_n_h_1 = log_n_hi_1 - lf_hi_1;
    let log_nh_2 = (log_nh_1 + log_t_1 - log_t_2).clamp(-6.0, -1.0);
    ions.iter()
        .map(|&ion| {
            let spec = ion.spec();
            let log_n_1 = if ion == IonId::HI {
                log_n_hi_1
            } else {
                let lf1 = log10_ion_fraction_with_model(
                    ion,
                    log_nh_1,
                    log_z,
                    log_t_1,
                    redshift,
                    cloudy_model,
                )
                .max(LOGF_MIN);
                log_n_h_1
                    + spec.solar_abundance.max(1e-12).log10()
                    + if spec.scales_with_z { log_z } else { 0.0 }
                    + lf1
            };
            let lf2 = log10_ion_fraction_with_model(
                ion,
                log_nh_2,
                log_z,
                log_t_2,
                redshift,
                cloudy_model,
            )
            .max(LOGF_MIN);
            let log_n_2 = log_n_h_2
                + spec.solar_abundance.max(1e-12).log10()
                + if spec.scales_with_z { log_z } else { 0.0 }
                + lf2;
            (ion, log10_add(log_n_1, log_n_2))
        })
        .collect()
}

/// Built-in benchmark CGM/IGM absorber presets calibrated against CGS's CLOUDY grids.
pub fn builtin_absorber_presets() -> Vec<AbsorberPreset> {
    let round2 = |v: f64| (v * 100.0).round() / 100.0;

    // 1. COS-Halos Cool LLS (z = 0.22): single-phase PIE with saturated CIII & upper limits on OI/OVI
    let lls_ions = [
        IonId::HI,
        IonId::OI,
        IonId::MgII,
        IonId::SiII,
        IonId::CII,
        IonId::SiIII,
        IonId::CIII,
        IonId::SiIV,
        IonId::CIV,
        IonId::OVI,
    ];
    let lls_cols = synthesize_single_phase_columns(
        &lls_ions,
        -2.65,
        -0.65,
        4.10,
        17.35,
        0.22,
        IonizationModel::Cloudy23Fg20,
    );
    let lls_obs: Vec<IonConstraint> = lls_cols
        .into_iter()
        .map(|(ion, val)| match ion {
            IonId::OI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2((val + 0.55).max(13.40)),
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonId::OVI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2((val + 0.65).max(13.50)),
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonId::CIII => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val - 0.35),
                sigma: 0.12,
                flag: ObsCensorFlag::LowerLimit,
            },
            IonId::HI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.08,
                flag: ObsCensorFlag::Detection,
            },
            _ => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.10,
                flag: ObsCensorFlag::Detection,
            },
        })
        .collect();

    // 2. COS-Halos Warm-Hot Multiphase O VI CGM (z = 0.20): Cool PIE + Warm CIE/PIE
    let ovi_ions = [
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
    ];
    let ovi_cols = synthesize_two_phase_columns(
        &ovi_ions,
        -2.45,
        -0.45,
        4.08,
        16.40,
        5.48,
        19.65,
        0.20,
        IonizationModel::Cloudy23Fg20,
    );
    let ovi_obs: Vec<IonConstraint> = ovi_cols
        .into_iter()
        .map(|(ion, val)| match ion {
            IonId::NV => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val + 0.35),
                sigma: 0.14,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonId::CIII => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val - 0.30),
                sigma: 0.12,
                flag: ObsCensorFlag::LowerLimit,
            },
            IonId::HI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.08,
                flag: ObsCensorFlag::Detection,
            },
            _ => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.09,
                flag: ObsCensorFlag::Detection,
            },
        })
        .collect();

    // 3. Metal-Poor High-z pLLS (z = 1.80, CCC / KODIAQ): low metallicity [Z/H] ~ -1.80
    let plls_ions = [
        IonId::HI,
        IonId::OI,
        IonId::MgII,
        IonId::SiII,
        IonId::SiIII,
        IonId::CIII,
        IonId::SiIV,
        IonId::CIV,
    ];
    let plls_cols = synthesize_single_phase_columns(
        &plls_ions,
        -2.75,
        -1.75,
        4.22,
        16.65,
        1.80,
        IonizationModel::Cloudy23Fg20,
    );
    let plls_obs: Vec<IonConstraint> = plls_cols
        .into_iter()
        .map(|(ion, val)| match ion {
            IonId::OI | IonId::MgII => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2((val + 0.55).max(12.20)),
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonId::HI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.07,
                flag: ObsCensorFlag::Detection,
            },
            _ => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.10,
                flag: ObsCensorFlag::Detection,
            },
        })
        .collect();

    // 4. High-z KODIAQ Dense Metal System (z = 2.40): saturated low ions + high-ion constraints
    let kodiaq_ions = [
        IonId::HI,
        IonId::OI,
        IonId::MgII,
        IonId::FeII,
        IonId::SiII,
        IonId::CII,
        IonId::SiIV,
        IonId::CIV,
        IonId::OVI,
    ];
    let kodiaq_cols = synthesize_single_phase_columns(
        &kodiaq_ions,
        -1.95,
        -0.55,
        4.05,
        18.10,
        2.40,
        IonizationModel::Cloudy17Fg11,
    );
    let kodiaq_obs: Vec<IonConstraint> = kodiaq_cols
        .into_iter()
        .map(|(ion, val)| match ion {
            IonId::CII => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val - 0.35),
                sigma: 0.12,
                flag: ObsCensorFlag::LowerLimit,
            },
            IonId::OVI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2((val + 0.60).max(13.40)),
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonId::HI => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.08,
                flag: ObsCensorFlag::Detection,
            },
            _ => IonConstraint {
                ion: ion.spec().name.into(),
                log_n: round2(val),
                sigma: 0.10,
                flag: ObsCensorFlag::Detection,
            },
        })
        .collect();

    vec![
        AbsorberPreset {
            id: "cos_halos_lls".into(),
            name: "COS-Halos Cool LLS (z = 0.22)".into(),
            short_label: "COS-Halos LLS".into(),
            category: "Low-z CGM".into(),
            description: "Cool photoionized Lyman Limit System (log N_HI = 17.35) with saturated C III lower limit and non-detection upper limits on O I and O VI.".into(),
            literature_ref: "Prochaska et al. (2017), ApJ 837, 169".into(),
            redshift: 0.22,
            cloudy_model: IonizationModel::Cloudy23Fg20.id().into(),
            recommended_model: AbsorberModelKind::SinglePhasePie,
            observations: lls_obs,
        },
        AbsorberPreset {
            id: "cos_halos_ovi_multiphase".into(),
            name: "Warm-Hot O VI CGM (z = 0.20)".into(),
            short_label: "Warm-Hot O VI CGM".into(),
            category: "Multiphase CGM".into(),
            description: "Co-spatial cool photoionized cloud (Mg II, Si II, Si III) and warm collisionally ionized corona (T ~ 3e5 K, strong O VI + C IV) decisively favoring a two-phase model.".into(),
            literature_ref: "Werk et al. (2016), ApJ 833, 54; Tumlinson et al. (2011)".into(),
            redshift: 0.20,
            cloudy_model: IonizationModel::Cloudy23Fg20.id().into(),
            recommended_model: AbsorberModelKind::TwoPhasePieCie,
            observations: ovi_obs,
        },
        AbsorberPreset {
            id: "ccc_metal_poor_plls".into(),
            name: "Metal-Poor High-z pLLS (z = 1.80)".into(),
            short_label: "Metal-Poor High-z pLLS".into(),
            category: "High-z CGM / IGM".into(),
            description: "Pristine metal-poor partial Lyman Limit System ([Z/H] ~ -1.75) constrained by intermediate/high-ion detections and informative O I / Mg II upper limits.".into(),
            literature_ref: "Lehner et al. (2019), ApJ 887, 5 (CCC); Fumagalli et al. (2016)".into(),
            redshift: 1.80,
            cloudy_model: IonizationModel::Cloudy23Fg20.id().into(),
            recommended_model: AbsorberModelKind::SinglePhasePie,
            observations: plls_obs,
        },
        AbsorberPreset {
            id: "highz_kodiaq_metal".into(),
            name: "High-z KODIAQ Metal LLS (z = 2.40)".into(),
            short_label: "High-z KODIAQ".into(),
            category: "High-z LLS".into(),
            description: "Dense enriched high-redshift LLS with saturated C II lower limit, low-ion O I / Fe II / Mg II detections, and hard-UVB C IV / Si IV diagnostics.".into(),
            literature_ref: "Lehner et al. (2016), ApJ 833, 283 (KODIAQ)".into(),
            redshift: 2.40,
            cloudy_model: IonizationModel::Cloudy17Fg11.id().into(),
            recommended_model: AbsorberModelKind::SinglePhasePie,
            observations: kodiaq_obs,
        },
    ]
}

/// Escape special LaTeX characters in free-text metadata (e.g., `system_name`).
fn escape_latex(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 8);
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\textbackslash{}"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '$' => out.push_str("\\$"),
            '%' => out.push_str("\\%"),
            '&' => out.push_str("\\&"),
            '#' => out.push_str("\\#"),
            '_' => out.push_str("\\_"),
            '^' => out.push_str("\\textasciicircum{}"),
            '~' => out.push_str("\\textasciitilde{}"),
            '\r' | '\n' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Escape quotes and strip newlines for quoted CSV comment header metadata values.
fn escape_csv_header_value(s: &str) -> String {
    let mut out = String::with_capacity(s.len() + 4);
    for ch in s.chars() {
        match ch {
            '"' => out.push_str("\"\""),
            '\r' | '\n' => out.push(' '),
            c => out.push(c),
        }
    }
    out
}

/// Format publication-ready ApJ `deluxetable*` LaTeX summary of Bayesian absorber inference.
pub fn format_bayesian_apj_latex(res: &BayesianInferResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("% HaloSight — Wave 43B Bayesian Photoionization MCMC Posterior Table\n");
    out.push_str("\\begin{deluxetable*}{lccccc}\n");
    let _ = writeln!(
        out,
        "\\tablecaption{{Bayesian CLOUDY Photoionization Inference for {} ($z = {:.3}$, {})}}",
        escape_latex(&res.system_name),
        res.redshift,
        escape_latex(&res.cloudy_model_label)
    );
    out.push_str("\\tablehead{\n");
    out.push_str(
        "  \\colhead{Parameter} & \\colhead{Median} & \\colhead{$68\\%$ CI} & \\colhead{MAP} & \\colhead{$\\hat{R}$} & \\colhead{ESS}\n",
    );
    out.push_str("}\n\\startdata\n");

    for p in res.parameters.iter().chain(res.extra_derived.iter()) {
        let plus = p.p84 - p.median;
        let minus = p.median - p.p16;
        if p.unit.is_empty() {
            let _ = writeln!(
                out,
                "${}$ & ${:.2}^{{+{:.2}}}_{{-{:.2}}}$ & $[{:.2},\\,{:.2}]$ & ${:.2}$ & {:.3} & {:.0} \\\\",
                p.latex_label,
                p.median,
                plus,
                minus,
                p.p16,
                p.p84,
                p.map_value,
                p.r_hat,
                p.ess
            );
        } else {
            let _ = writeln!(
                out,
                "${}$ [{}] & ${:.2}^{{+{:.2}}}_{{-{:.2}}}$ & $[{:.2},\\,{:.2}]$ & ${:.2}$ & {:.3} & {:.0} \\\\",
                p.latex_label,
                p.unit,
                p.median,
                plus,
                minus,
                p.p16,
                p.p84,
                p.map_value,
                p.r_hat,
                p.ess
            );
        }
    }

    if let Some(ref ev) = res.evidence_summary {
        if let (Some(dz), Some(err)) = (ev.delta_ln_z_two_vs_one, ev.delta_ln_z_two_vs_one_err) {
            out.push_str("\\hline\n");
            let _ = writeln!(
                out,
                "\\multicolumn{{6}}{{l}}{{Skilling Nested Sampling Bayes Factor (2-Phase vs 1-Phase): $\\Delta\\ln\\mathcal{{Z}} = {:+.2} \\pm {:.2}$ ({})}} \\\\",
                dz, err, ev.verdict_summary
            );
        }
    }

    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Goodman \\& Weare (2010) ensemble MCMC ({} walkers, {} burn-in, {} production steps, acceptance = {:.1}\\%, $\\max\\hat{{R}} = {:.3}$). Censored likelihood per Fumagalli et al. (2016) with {} detections, {} upper limits, and {} lower limits.}}",
        res.diagnostics.n_walkers,
        res.diagnostics.n_burn,
        res.diagnostics.n_steps,
        res.diagnostics.acceptance_fraction * 100.0,
        res.diagnostics.max_r_hat,
        res.diagnostics.n_detections,
        res.diagnostics.n_upper_limits,
        res.diagnostics.n_lower_limits,
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format CSV export containing posterior summary metadata + thinned MCMC posterior samples.
pub fn format_bayesian_csv(res: &BayesianInferResult) -> String {
    let est_cap = 1024 + res.scatter_samples.len() * (res.parameters.len().max(1) * 12);
    let mut out = String::with_capacity(est_cap);
    let _ = writeln!(
        out,
        "# HaloSight Wave 43B Bayesian Absorber Inference\n# system=\"{}\", z={:.4}, model=\"{}\", cloudy=\"{}\", walkers={}, steps={}, acceptance={:.4}, max_r_hat={:.4}",
        escape_csv_header_value(&res.system_name),
        res.redshift,
        escape_csv_header_value(&res.model_label),
        escape_csv_header_value(&res.cloudy_model_label),
        res.diagnostics.n_walkers,
        res.diagnostics.n_steps,
        res.diagnostics.acceptance_fraction,
        res.diagnostics.max_r_hat
    );
    for p in res.parameters.iter().chain(res.extra_derived.iter()) {
        let _ = writeln!(
            out,
            "# summary,{},median={:.4},p16={:.4},p84={:.4},map={:.4},r_hat={:.4},ess={:.1}",
            p.key, p.median, p.p16, p.p84, p.map_value, p.r_hat, p.ess
        );
    }
    for (idx, p) in res.parameters.iter().enumerate() {
        if idx > 0 {
            out.push(',');
        }
        out.push_str(&p.key);
    }
    out.push('\n');
    for row in &res.scatter_samples {
        for (idx, v) in row.iter().enumerate() {
            if idx > 0 {
                out.push(',');
            }
            let _ = write!(out, "{v:.5}");
        }
        out.push('\n');
    }
    out
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    /// log10 Phi_H at the grid redshifts, pinned to the integral of the FG11 / FG20 spectra
    /// (`scripts/uvb_photon_flux.py`; FG20 file sha256 d0c04468...). FG20 matches CLOUDY c23.01's
    /// own `U(1.0----)` at log nH = -6 to 0.0003 dex.
    #[test]
    fn test_uvb_photon_flux_matches_integrated_fg11_fg20_spectra() {
        let fg11 = [4.1546, 4.7359, 5.1292, 5.4419, 5.4203];
        let fg20 = [4.1102, 4.9551, 5.4195, 5.6511, 5.5598];
        for (k, z) in [0.0, 0.5, 1.0, 2.0, 3.0].into_iter().enumerate() {
            assert_eq!(log10_uvb_phi_h(z, IonizationModel::Cloudy17Fg11), fg11[k]);
            assert_eq!(log10_uvb_phi_h(z, IonizationModel::Cloudy23Fg20), fg20[k]);
        }
        // CLOUDY c23.01 U(1.0----) = 0.4302 at z = 0, log nH = -6
        let log_u = log10_ionization_param(-6.0, 0.0, IonizationModel::Cloudy23Fg20);
        assert!((log_u - 0.4302_f64.log10()).abs() < 1e-3, "log U = {log_u}");
        // FG20 is harder than FG11 at z >= 0.5 (opposite sign to the retired offsets)
        assert!(log10_uvb_phi_h(1.0, IonizationModel::Cloudy23Fg20) > log10_uvb_phi_h(1.0, IonizationModel::Cloudy17Fg11));
    }

    #[test]
    fn test_unknown_cloudy_model_is_an_error_not_a_silent_default() {
        let req = BayesianInferRequest {
            system_name: None,
            redshift: 0.2,
            model_kind: AbsorberModelKind::SinglePhasePie,
            cloudy_model: "c99-hm05".to_string(),
            observations: vec![IonConstraint {
                ion: "OVI".into(),
                log_n: 14.0,
                sigma: 0.1,
                flag: ObsCensorFlag::default(),
            }],
            n_walkers: 16,
            n_burn: 40,
            n_steps: 80,
            seed: 1,
            compute_evidence: false,
            n_live: 32,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
        };
        let err = infer_absorber(&req).unwrap_err();
        assert!(err.contains("c99-hm05"), "{err}");
    }

    #[test]
    fn test_censored_likelihood_monotonicity_and_tail_stability() {
        let y_lim = 13.5;
        let sigma = 0.15;

        // Upper limit: model << y_lim -> ln L ~ 0; model >> y_lim -> smoothly decreasing, finite
        let ll_safe = censored_ion_log_likelihood(11.5, y_lim, sigma, ObsCensorFlag::UpperLimit);
        let ll_edge = censored_ion_log_likelihood(13.5, y_lim, sigma, ObsCensorFlag::UpperLimit);
        let ll_viol = censored_ion_log_likelihood(15.0, y_lim, sigma, ObsCensorFlag::UpperLimit);
        let ll_extreme = censored_ion_log_likelihood(22.0, y_lim, sigma, ObsCensorFlag::UpperLimit);

        assert!(ll_safe.is_finite() && ll_safe > -1e-4);
        assert!((ll_edge - (0.5_f64).ln()).abs() < 1e-4);
        assert!(ll_viol < ll_edge && ll_viol.is_finite());
        assert!(ll_extreme < ll_viol && ll_extreme.is_finite());

        // Lower limit (saturated): model >> y_lim -> ln L ~ 0; model << y_lim -> strongly penalized, finite
        let lo_safe = censored_ion_log_likelihood(16.0, y_lim, sigma, ObsCensorFlag::LowerLimit);
        let lo_edge = censored_ion_log_likelihood(13.5, y_lim, sigma, ObsCensorFlag::LowerLimit);
        let lo_viol = censored_ion_log_likelihood(12.0, y_lim, sigma, ObsCensorFlag::LowerLimit);
        let lo_extreme = censored_ion_log_likelihood(6.0, y_lim, sigma, ObsCensorFlag::LowerLimit);

        assert!(lo_safe.is_finite() && lo_safe > -1e-4);
        assert!((lo_edge - (0.5_f64).ln()).abs() < 1e-4);
        assert!(lo_viol < lo_edge && lo_viol.is_finite());
        assert!(lo_extreme < lo_viol && lo_extreme.is_finite());

        // Continuity across asymptotic transition u = 4.0
        let left = ln_half_erfc(3.999);
        let right = ln_half_erfc(4.001);
        assert!((left - right).abs() < 0.03, "left={left}, right={right}");
    }

    #[test]
    fn test_synthetic_single_phase_parameter_recovery_and_determinism() {
        let true_nh = -2.55;
        let true_z = -0.60;
        let true_t = 4.12;
        let true_nhi = 17.20;
        let z_red = 0.25;
        let ions = [
            IonId::HI,
            IonId::OI,
            IonId::MgII,
            IonId::SiII,
            IonId::CII,
            IonId::SiIII,
            IonId::CIII,
            IonId::SiIV,
            IonId::CIV,
            IonId::OVI,
        ];
        let cols = synthesize_single_phase_columns(
            &ions,
            true_nh,
            true_z,
            true_t,
            true_nhi,
            z_red,
            IonizationModel::Cloudy23Fg20,
        );
        let mut rng = Rng64::from_seed(9001);
        let obs: Vec<IonConstraint> = cols
            .into_iter()
            .map(|(ion, val)| {
                if ion == IonId::OVI {
                    IonConstraint {
                        ion: ion.spec().name.into(),
                        log_n: (val + 0.5).max(13.4),
                        sigma: 0.15,
                        flag: ObsCensorFlag::UpperLimit,
                    }
                } else {
                    let sig = if ion == IonId::HI { 0.06 } else { 0.08 };
                    let noisy = val + rng.next_normal() * (sig * 0.4);
                    IonConstraint {
                        ion: ion.spec().name.into(),
                        log_n: noisy,
                        sigma: sig,
                        flag: ObsCensorFlag::Detection,
                    }
                }
            })
            .collect();

        let req = BayesianInferRequest {
            observations: obs,
            redshift: z_red,
            cloudy_model: IonizationModel::Cloudy23Fg20.id().into(),
            model_kind: AbsorberModelKind::SinglePhasePie,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
            n_walkers: 40,
            n_burn: 220,
            n_steps: 360,
            seed: 12345,
            compute_evidence: false,
            n_live: 64,
            system_name: Some("Synthetic Recovery Test".into()),
        };

        let res1 = infer_absorber(&req).expect("infer should succeed");
        let res2 = infer_absorber(&req).expect("deterministic re-run should succeed");

        // Exact deterministic seeding check
        assert_eq!(res1.parameters.len(), res2.parameters.len());
        for (a, b) in res1.parameters.iter().zip(res2.parameters.iter()) {
            assert!(
                (a.median - b.median).abs() < 1e-12,
                "Non-deterministic median for {}",
                a.key
            );
        }

        // Check recovery within 2 sigma (and tight physical tolerance)
        let find_p = |k: &str| res1.parameters.iter().find(|p| p.key == k).unwrap();
        let p_nh = find_p("log_nh");
        let p_z = find_p("log_z");
        let p_t = find_p("log_t");
        let p_nhi = find_p("log_n_hi");

        assert!(
            (p_nh.median - true_nh).abs() < (2.0 * p_nh.std).max(0.25),
            "log_nh recovery: median={} std={} true={}",
            p_nh.median,
            p_nh.std,
            true_nh
        );
        assert!(
            (p_z.median - true_z).abs() < (2.0 * p_z.std).max(0.25),
            "log_z recovery: median={} std={} true={}",
            p_z.median,
            p_z.std,
            true_z
        );
        assert!(
            (p_t.median - true_t).abs() < (2.0 * p_t.std).max(0.25),
            "log_t recovery: median={} std={} true={}",
            p_t.median,
            p_t.std,
            true_t
        );
        assert!(
            (p_nhi.median - true_nhi).abs() < (2.0 * p_nhi.std).max(0.15),
            "log_nhi recovery: median={} std={} true={}",
            p_nhi.median,
            p_nhi.std,
            true_nhi
        );
        assert!(res1.diagnostics.acceptance_fraction > 0.12);
        assert!(res1.diagnostics.max_r_hat < 1.25);
        assert_eq!(res1.corner_pairs.len(), 6 * 5 / 2);
        assert!(res1.apj_latex.contains("\\begin{deluxetable*}"));
    }

    #[test]
    fn test_nested_sampling_recovers_analytical_gaussian_evidence() {
        // 2D isotropic Gaussian inside [-5, 5]^2 with sigma = 0.5:
        // Prior density pi = 1 / 100 => ln(pi) = -ln(100)
        // Integral of N(0, 0.5^2)^2 over [-5, 5]^2 = erf(5 / (0.5*sqrt(2)))^2 ~ 1.0 (to 1e-22)
        // Exact log-evidence: ln Z = -ln(100) = -4.605170186
        let sigma = 0.5_f64;
        let norm_const = -(2.0 * PI * sigma * sigma).ln(); // for 2D: 2 * (-0.5 * ln(2*pi*s^2))
        let bounds = [(-5.0, 5.0), (-5.0, 5.0)];
        let out = nested_sample_box(
            &bounds,
            |_| true,
            |x| norm_const - 0.5 * (x[0] * x[0] + x[1] * x[1]) / (sigma * sigma),
            180,
            4000,
            0.005,
            777,
        );
        let exact_ln_z = -(100.0_f64).ln();
        let err_sigma = (out.ln_z - exact_ln_z).abs() / out.ln_z_err.max(0.05);
        assert!(
            err_sigma < 3.0,
            "Nested sampling Gaussian ln Z mismatch: got {:.3} +- {:.3}, exact {:.3} ({:.2} sigma)",
            out.ln_z,
            out.ln_z_err,
            exact_ln_z,
            err_sigma
        );
    }

    #[test]
    fn test_two_phase_ovi_model_comparison_favors_two_phase() {
        // Use the built-in COS-Halos Warm-Hot O VI multiphase preset
        let presets = builtin_absorber_presets();
        let ovi_preset = presets
            .into_iter()
            .find(|p| p.id == "cos_halos_ovi_multiphase")
            .unwrap();
        let cmp = compare_absorber_models(&ModelCompareRequest {
            observations: ovi_preset.observations.clone(),
            redshift: ovi_preset.redshift,
            priors: PriorBounds::default(),
            fit_c_alpha: false,
            n_live: 100,
            seed: 4302,
            system_name: Some(ovi_preset.name),
        })
        .expect("model comparison should succeed");

        let dz = cmp
            .delta_ln_z_two_vs_one
            .expect("delta_ln_z_two_vs_one should be populated");
        assert!(
            dz > 5.0,
            "Expected decisive 2-phase preference (Delta ln Z > 5), got {dz:.2} (models: {:?})",
            cmp.models
                .iter()
                .map(|m| (&m.model_id, m.ln_z))
                .collect::<Vec<_>>()
        );
        assert_eq!(cmp.best_model_id, "two_phase_pie_cie");
    }

    #[test]
    fn test_synthetic_two_phase_parameter_recovery() {
        let true_nh1 = -2.45;
        let true_z = -0.45;
        let true_t1 = 4.08;
        let true_nhi1 = 16.40;
        let true_t2 = 5.48;
        let true_nh2 = 19.65;
        let z_red = 0.20;
        let ions = [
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
        ];
        let cols = synthesize_two_phase_columns(
            &ions,
            true_nh1,
            true_z,
            true_t1,
            true_nhi1,
            true_t2,
            true_nh2,
            z_red,
            IonizationModel::Cloudy23Fg20,
        );
        let obs: Vec<IonConstraint> = cols
            .into_iter()
            .map(|(ion, val)| IonConstraint {
                ion: ion.spec().name.into(),
                log_n: val,
                sigma: if ion == IonId::HI { 0.06 } else { 0.08 },
                flag: ObsCensorFlag::Detection,
            })
            .collect();

        let req = BayesianInferRequest {
            observations: obs,
            redshift: z_red,
            cloudy_model: IonizationModel::Cloudy23Fg20.id().into(),
            model_kind: AbsorberModelKind::TwoPhasePieCie,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
            n_walkers: 44,
            n_burn: 240,
            n_steps: 360,
            seed: 54321,
            compute_evidence: false,
            n_live: 64,
            system_name: Some("Synthetic Two-Phase Recovery".into()),
        };

        let res = infer_absorber(&req).expect("2-phase inference should succeed");
        let find_p = |k: &str| res.parameters.iter().find(|p| p.key == k).unwrap();
        let p_nh = find_p("log_nh");
        let p_z = find_p("log_z");
        let p_t2 = find_p("log_t_warm");
        assert!(
            (p_nh.median - true_nh1).abs() < (2.0 * p_nh.std).max(0.30),
            "2-phase log_nh recovery: median={} std={} true={}",
            p_nh.median,
            p_nh.std,
            true_nh1
        );
        assert!(
            (p_z.median - true_z).abs() < (2.0 * p_z.std).max(0.30),
            "2-phase log_z recovery: median={} std={} true={}",
            p_z.median,
            p_z.std,
            true_z
        );
        assert!(
            (p_t2.median - true_t2).abs() < (2.0 * p_t2.std).max(0.25),
            "2-phase log_t_warm recovery: median={} std={} true={}",
            p_t2.median,
            p_t2.std,
            true_t2
        );
    }

    #[test]
    fn test_find_initial_map_rolls_back_rejected_coordinate_steps() {
        // Construct a synthetic absorber whose true metallicity sits at the upper prior bound
        // so that when coordinate j=0 (log_nh) improves, coordinate j=1 (log_z) rejects both
        // -delta (worse fit) and +delta (outside prior -> -inf). Without a per-coordinate
        // `coord_improved` flag, x[1] would remain stuck at `orig + delta > params[1].hi`
        // while `lp` retains the stale finite log-posterior.
        let priors = PriorBounds::default();
        let z_red = 0.20;
        let true_nh1 = -2.60;
        let true_z = priors.log_z[1]; // exactly at upper prior bound
        let true_t1 = 4.10;
        let true_nhi1 = 16.40;
        let true_t2 = 5.50;
        let true_nh2 = 19.60;
        let ions = [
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
        ];
        let cols = synthesize_two_phase_columns(
            &ions,
            true_nh1,
            true_z,
            true_t1,
            true_nhi1,
            true_t2,
            true_nh2,
            z_red,
            IonizationModel::Cloudy23Fg20,
        );
        let parsed_obs: Vec<ParsedObs> = cols
            .into_iter()
            .map(|(ion, val)| {
                ParsedObs::from_constraint(&IonConstraint {
                    ion: ion.spec().name.into(),
                    log_n: val,
                    sigma: 0.05,
                    flag: ObsCensorFlag::Detection,
                })
                .expect("valid synthetic constraint")
            })
            .collect();

        let model_2p = ForwardModel::new(
            parsed_obs.clone(),
            z_red,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::TwoPhasePieCie,
            true,
            &priors,
        )
        .expect("valid two-phase model");

        // Start away from true_nh1 on j=0 (so j=0 accepts a step) and right at the upper
        // prior boundary on j=1 (so j=1 rejects both -delta and +delta).
        let init_x = vec![
            (true_nh1 + 0.8).clamp(model_2p.params[0].lo, model_2p.params[0].hi),
            model_2p.params[1].hi,
            true_t1,
            true_nhi1,
            true_t2,
            true_nh2,
            0.0,
        ];
        assert!(model_2p.in_prior(&init_x), "initial test point must be in prior");
        let initial_lp = model_2p.log_posterior(&init_x);
        assert!(initial_lp.is_finite());

        // Precondition check: verify j=0 improves at step_frac=0.10 and then j=1 rejects both
        // directions (with +delta exceeding params[1].hi), directly exercising the bug path.
        let mut probe_x = init_x.clone();
        let d0 = (model_2p.params[0].hi - model_2p.params[0].lo) * 0.10;
        let lp_j0_minus = {
            probe_x[0] = init_x[0] - d0;
            model_2p.log_posterior(&probe_x)
        };
        assert!(
            lp_j0_minus > initial_lp,
            "precondition: j=0 must improve at step_frac=0.10 ({lp_j0_minus} <= {initial_lp})"
        );
        let d1 = (model_2p.params[1].hi - model_2p.params[1].lo) * 0.10;
        probe_x[1] = init_x[1] - d1;
        assert!(
            model_2p.log_posterior(&probe_x) <= lp_j0_minus,
            "precondition: j=1 -delta must be rejected"
        );
        probe_x[1] = init_x[1] + d1;
        assert!(
            probe_x[1] > model_2p.params[1].hi && model_2p.log_posterior(&probe_x) == f64::NEG_INFINITY,
            "precondition: j=1 +delta must leave prior bounds"
        );

        // Pattern search must roll back every rejected coordinate trial and keep lp synchronized.
        let (refined_x, refined_lp) = model_2p.pattern_search_refine(init_x, initial_lp);
        assert!(
            model_2p.in_prior(&refined_x),
            "pattern_search_refine left rejected coordinate outside prior: {:?}",
            refined_x
        );
        for (j, (v, p)) in refined_x.iter().zip(model_2p.params.iter()).enumerate() {
            assert!(
                v.is_finite() && *v >= p.lo && *v <= p.hi,
                "coord {} ({}) out of bounds [{}, {}]: {}",
                j,
                p.key,
                p.lo,
                p.hi,
                v
            );
        }
        let eval_refined_lp = model_2p.log_posterior(&refined_x);
        assert!(eval_refined_lp.is_finite());
        assert!(
            (eval_refined_lp - refined_lp).abs() < 1e-12,
            "stale lp after pattern_search_refine: tracked={} vs evaluated={}",
            refined_lp,
            eval_refined_lp
        );
        assert!(
            refined_lp >= initial_lp,
            "pattern_search_refine degraded log_posterior: {} < {}",
            refined_lp,
            initial_lp
        );

        // Full find_initial_map check across all model kinds and multiple seeds.
        let models = [
            ForwardModel::new(
                parsed_obs.clone(),
                z_red,
                IonizationModel::Cloudy23Fg20,
                AbsorberModelKind::SinglePhasePie,
                false,
                &priors,
            )
            .expect("valid single-phase model"),
            model_2p,
            ForwardModel::new(
                parsed_obs,
                z_red,
                IonizationModel::Cloudy23Fg20,
                AbsorberModelKind::PureCie,
                false,
                &priors,
            )
            .expect("valid pure-cie model"),
        ];

        for model in &models {
            for &seed in &[7u64, 42, 465, 12345] {
                let init_sample = model.sample_prior(&mut Rng64::from_seed(seed));
                let init_sample_lp = model.log_posterior(&init_sample);

                let (map_x, map_lp) = model.find_initial_map_with_lp(seed);
                assert_eq!(model.find_initial_map(seed), map_x);
                assert!(
                    model.in_prior(&map_x),
                    "find_initial_map ({:?}, seed={}) returned out-of-prior point: {:?}",
                    model.model_kind,
                    seed,
                    map_x
                );
                for (j, (v, p)) in map_x.iter().zip(model.params.iter()).enumerate() {
                    assert!(
                        v.is_finite() && *v >= p.lo && *v <= p.hi,
                        "coord {} ({}) out of bounds [{}, {}]: {}",
                        j,
                        p.key,
                        p.lo,
                        p.hi,
                        v
                    );
                }
                let eval_lp = model.log_posterior(&map_x);
                assert!(eval_lp.is_finite());
                assert!(
                    (eval_lp - map_lp).abs() < 1e-12,
                    "find_initial_map ({:?}, seed={}) lp mismatch: tracked={} vs evaluated={}",
                    model.model_kind,
                    seed,
                    map_lp,
                    eval_lp
                );
                assert!(
                    map_lp >= init_sample_lp,
                    "find_initial_map ({:?}, seed={}) failed to beat initial prior sample: {} < {}",
                    model.model_kind,
                    seed,
                    map_lp,
                    init_sample_lp
                );
            }
        }
    }

    #[test]
    fn test_run_goodman_weare_inplace_determinism_and_parity() {
        let priors = PriorBounds::default();
        let obs = [
            IonConstraint {
                ion: "HI".to_string(),
                log_n: 15.2,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "SiIII".to_string(),
                log_n: 13.1,
                sigma: 0.15,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "CIV".to_string(),
                log_n: 13.8,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
        ];
        let parsed: Vec<ParsedObs> = obs
            .iter()
            .map(|c| ParsedObs::from_constraint(c).expect("valid obs"))
            .collect();
        let model = ForwardModel::new(
            parsed,
            0.25,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::SinglePhasePie,
            false,
            &priors,
        )
        .expect("valid single-phase model");

        let r1 = run_goodman_weare(&model, 16, 15, 25, 2026);
        let r2 = run_goodman_weare(&model, 16, 15, 25, 2026);
        assert_eq!(r1.chain_data, r2.chain_data);
        assert_eq!(r1.map_theta, r2.map_theta);
        assert_eq!(r1.map_logp, r2.map_logp);
        assert_eq!(r1.acceptance_fraction, r2.acceptance_fraction);
        assert_eq!(r1.n_samples(), 16 * 25);
        assert!(r1.map_logp.is_finite());
        assert!((r1.map_logp - model.log_posterior(&r1.map_theta)).abs() <= 1e-12);
    }

    #[test]
    fn test_walker_rngs_have_disjoint_xoshiro_states() {
        for &seed in &[0u64, 42, 2026, u64::MAX] {
            let mut rngs_a = Rng64::derive_walker_rngs(seed, 64);
            let rngs_b = Rng64::derive_walker_rngs(seed, 64);

            let mut seen_words = std::collections::HashSet::with_capacity(64 * 4);
            for (w, (ra, rb)) in rngs_a.iter().zip(rngs_b.iter()).enumerate() {
                assert_eq!(ra.s, rb.s, "walker {w} state must be deterministic");
                for &word in &ra.s {
                    assert!(
                        seen_words.insert(word),
                        "shared xoshiro256** state word across walkers at seed={seed}, walker={w}"
                    );
                }
            }

            // Also verify no overlapping output draws across walkers
            let mut seen_draws = std::collections::HashSet::with_capacity(64 * 16);
            for (w, rng) in rngs_a.iter_mut().enumerate() {
                for step in 0..16 {
                    assert!(
                        seen_draws.insert(rng.next_u64()),
                        "duplicate draw at seed={seed}, walker={w}, step={step}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_fixed_redshift_lut_and_hoisted_log_likelihood_parity() {
        let ions = [
            IonId::HI,
            IonId::MgII,
            IonId::SiII,
            IonId::SiIII,
            IonId::CII,
            IonId::CIV,
            IonId::OVI,
        ];
        for model_id in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
            for &z in &[0.0, 0.35, 1.4, 2.5] {
                let lut = FixedRedshiftCloudyLut::new(z, model_id, &ions);
                for &ion in &ions {
                    for &(lnh, lz, lt) in &[
                        (-3.5, -0.5, 4.1),
                        (-2.0, 0.0, 4.6),
                        (-4.5, -1.2, 5.4),
                        (0.0, -0.3, 5.8),
                    ] {
                        let fast = lut.log10_ion_fraction_clamped(ion, lnh, lz, lt);
                        let raw = log10_ion_fraction_with_model(ion, lnh, lz, lt, z, model_id);
                        let expected = if raw.is_finite() {
                            raw.max(LOGF_MIN)
                        } else {
                            LOGF_MIN
                        };
                        assert!(
                            (fast - expected).abs() < 1e-5,
                            "FixedRedshiftCloudyLut mismatch ({model_id:?}, z={z}, {ion:?}): fast={fast}, expected={expected}"
                        );
                    }
                }
            }
        }

        // Verify hoisted log_likelihood matches per-ion predict_ion_components + censored_ion_log_likelihood
        let obs: Vec<ParsedObs> = [
            IonConstraint { ion: "HI".into(), log_n: 16.2, sigma: 0.15, flag: ObsCensorFlag::Detection },
            IonConstraint { ion: "CII".into(), log_n: 13.8, sigma: 0.12, flag: ObsCensorFlag::Detection },
            IonConstraint { ion: "CIV".into(), log_n: 13.9, sigma: 0.14, flag: ObsCensorFlag::UpperLimit },
            IonConstraint { ion: "OVI".into(), log_n: 14.3, sigma: 0.10, flag: ObsCensorFlag::LowerLimit },
        ]
        .iter()
        .map(|c| ParsedObs::from_constraint(c).unwrap())
        .collect();
        let priors = PriorBounds::default();

        for (kind, theta) in [
            (AbsorberModelKind::SinglePhasePie, vec![-3.2, -0.6, 4.15, 16.2]),
            (AbsorberModelKind::TwoPhasePieCie, vec![-3.2, -0.6, 4.15, 16.1, 5.45, 18.8]),
            (AbsorberModelKind::PureCie, vec![-0.4, 5.5, 19.0]),
        ] {
            let fwd = ForwardModel::new(
                obs.clone(),
                0.42,
                IonizationModel::Cloudy23Fg20,
                kind,
                false,
                &priors,
            )
            .expect("valid forward model");
            let fast_ll = fwd.log_likelihood(&theta);
            let ref_ll: f64 = fwd
                .obs
                .iter()
                .map(|o| {
                    let (pred, _, _) = fwd.predict_ion_components(&theta, o);
                    censored_ion_log_likelihood(pred, o.log_n, o.sigma, o.flag)
                })
                .sum();
            assert!(
                (fast_ll - ref_ll).abs() < 1e-12,
                "Hoisted log_likelihood mismatch for {kind:?}: fast={fast_ll}, ref={ref_ll}"
            );
        }
    }

    #[test]
    fn test_log_likelihood_hoisted_hi_matches_per_ion_prediction() {
        let obs = [
            IonConstraint {
                ion: "HI".to_string(),
                log_n: 15.8,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "SiII".to_string(),
                log_n: 12.6,
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            },
            IonConstraint {
                ion: "SiIII".to_string(),
                log_n: 13.3,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "CIV".to_string(),
                log_n: 14.0,
                sigma: 0.10,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "OVI".to_string(),
                log_n: 14.3,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
        ];
        let parsed: Vec<ParsedObs> = obs
            .iter()
            .map(|c| ParsedObs::from_constraint(c).expect("valid obs"))
            .collect();
        let priors = PriorBounds::default();

        let cases: &[(AbsorberModelKind, bool, &[f64])] = &[
            (AbsorberModelKind::SinglePhasePie, false, &[-3.2, -0.6, 4.15, 15.8]),
            (AbsorberModelKind::SinglePhasePie, true, &[-3.2, -0.6, 4.15, 15.8, -0.15]),
            (
                AbsorberModelKind::TwoPhasePieCie,
                false,
                &[-3.1, -0.5, 4.1, 15.7, 5.45, 18.4],
            ),
            (
                AbsorberModelKind::TwoPhasePieCie,
                true,
                &[-3.1, -0.5, 4.1, 15.7, 5.45, 18.4, 0.12],
            ),
            (AbsorberModelKind::PureCie, false, &[-0.4, 5.5, 18.6]),
            (AbsorberModelKind::PureCie, true, &[-0.4, 5.5, 18.6, -0.1]),
        ];

        for &(kind, fit_ca, theta) in cases {
            let model = ForwardModel::new(
                parsed.clone(),
                0.25,
                IonizationModel::Cloudy23Fg20,
                kind,
                fit_ca,
                &priors,
            )
            .expect("valid forward model");
            let got = model.log_likelihood(theta);
            let expected: f64 = model
                .obs
                .iter()
                .map(|o| {
                    let (pred, _, _) = model.predict_ion_components(theta, o);
                    censored_ion_log_likelihood(pred, o.log_n, o.sigma, o.flag)
                })
                .sum();
            assert!(
                (got - expected).abs() <= 1e-12,
                "hoisted log_likelihood mismatch for {kind:?} (fit_ca={fit_ca}): got={got} vs expected={expected}"
            );
        }
    }

    #[test]
    fn nested_sample_box_flat_large_negative_likelihood_has_zero_kl_information() {
        // For a flat likelihood ln L(theta) = -1000 over the prior box, the posterior equals
        // the prior, so exact evidence is ln Z = -1000 and exact KL information is H = 0.
        // Previously gating term1 on `ln_z.is_finite()` corrupted iteration 1 and gave H ~ 10.
        let out = nested_sample_box(
            &[(0.0, 1.0), (0.0, 1.0)],
            |_| true,
            |_| -1000.0,
            64,
            400,
            1e-3,
            7204,
        );
        assert!(
            (out.ln_z - (-1000.0)).abs() < 0.05,
            "flat ln L=-1000 evidence mismatch: ln_z={}",
            out.ln_z
        );
        assert!(
            out.information_h < 0.05,
            "flat likelihood must have KL information H ~ 0, got H={}",
            out.information_h
        );
    }

    #[test]
    fn test_wave100c_bayesian_absorber_golden_parity() {
        // 1. Verify hoisted nested_sample_box matches exact analytical 2D Gaussian evidence.
        let sigma = 0.1_f64;
        let inv_2s2 = 0.5 / (sigma * sigma);
        let out = nested_sample_box(
            &[(0.0, 1.0), (0.0, 1.0)],
            |_| true,
            |x| -((x[0] - 0.5).powi(2) + (x[1] - 0.5).powi(2)) * inv_2s2,
            120,
            1500,
            1e-3,
            10043,
        );
        let exact_ln_z = (2.0 * PI * sigma * sigma).ln();
        assert!(
            (out.ln_z - exact_ln_z).abs() < 0.25,
            "2D Gaussian nested evidence mismatch: got={}, exact={exact_ln_z}",
            out.ln_z
        );

        // 2. Verify allocation-free CSV & ApJ LaTeX exporters and 1D/2D KDE parity on a compact MCMC run.
        let presets = builtin_absorber_presets();
        let preset = &presets[0];
        let req = BayesianInferRequest {
            system_name: Some(preset.name.clone()),
            redshift: preset.redshift,
            model_kind: AbsorberModelKind::SinglePhasePie,
            cloudy_model: "c17-fg11".to_string(),
            observations: preset.observations.clone(),
            n_walkers: 16,
            n_burn: 40,
            n_steps: 80,
            seed: 10043,
            compute_evidence: false,
            n_live: 32,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
        };
        let res = infer_absorber(&req).expect("compact bayesian inference");
        assert!(!res.parameters.is_empty());
        assert!(!res.corner_pairs.is_empty());
        for pair in &res.corner_pairs {
            assert!(pair.level_68 >= pair.level_95 && pair.level_95 > 0.0);
        }
        let csv = format_bayesian_csv(&res);
        assert!(csv.contains("# HaloSight Wave 43B Bayesian Absorber Inference"));
        assert_eq!(
            csv.lines().filter(|l| !l.starts_with('#')).count(),
            1 + res.scatter_samples.len()
        );
        let latex = format_bayesian_apj_latex(&res);
        assert!(latex.contains("\\begin{deluxetable*}{lccccc}"));
        assert!(latex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_nested_sample_box_plateau_does_not_collapse_live_points() {
        // 1. Constant likelihood plateau: live points must mix freely instead of collapsing
        // onto exact duplicates of `copy_idx`.
        let (out, live) = nested_sample_box_with_live(
            &[(0.0, 1.0), (0.0, 1.0)],
            |_| true,
            |_| -10.0,
            64,
            400,
            1e-3,
            16991,
        );
        assert!(
            (out.ln_z - (-10.0)).abs() < 0.05,
            "constant plateau ln_z mismatch: {}",
            out.ln_z
        );
        assert!(
            out.information_h < 0.05,
            "constant plateau H should be ~0, got {}",
            out.information_h
        );
        // Count unique live points (rounded to 1e-9 to catch exact clones)
        let mut unique = std::collections::HashSet::new();
        for pt in &live {
            unique.insert(((pt[0] * 1e9) as i64, (pt[1] * 1e9) as i64));
        }
        assert!(
            unique.len() >= 58,
            "live points collapsed on constant plateau: only {}/{} unique",
            unique.len(),
            live.len()
        );
        let mean0 = live.iter().map(|p| p[0]).sum::<f64>() / (live.len() as f64);
        let std0 = (live.iter().map(|p| (p[0] - mean0).powi(2)).sum::<f64>() / (live.len() as f64))
            .sqrt();
        assert!(
            std0 > 0.12,
            "live-point spread collapsed on constant plateau: std0={std0}"
        );

        // 2. TwoPhasePieCie with comfortably satisfied upper limits only (plateau at ln L = 0.0).
        let obs = vec![
            ParsedObs::from_constraint(&IonConstraint {
                ion: "CII".into(),
                log_n: 21.0,
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            })
            .unwrap(),
            ParsedObs::from_constraint(&IonConstraint {
                ion: "OVI".into(),
                log_n: 21.0,
                sigma: 0.15,
                flag: ObsCensorFlag::UpperLimit,
            })
            .unwrap(),
        ];
        let fwd = ForwardModel::new(
            obs,
            0.25,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::TwoPhasePieCie,
            false,
            &PriorBounds::default(),
        )
        .expect("valid two-phase model");
        let bounds: Vec<(f64, f64)> = fwd.params.iter().map(|p| (p.lo, p.hi)).collect();
        let (out2, live2) = nested_sample_box_with_live(
            &bounds,
            |theta| fwd.in_prior(theta),
            |theta| fwd.log_posterior(theta),
            48,
            300,
            1e-2,
            16992,
        );
        assert!(out2.ln_z.is_finite());
        let mut unique2 = std::collections::HashSet::new();
        for pt in &live2 {
            assert!(
                fwd.in_prior(pt),
                "TwoPhasePieCie live point violated in_prior: {pt:?}"
            );
            unique2.insert((
                (pt[0] * 1e7) as i64,
                (pt[2] * 1e7) as i64,
                (pt[4] * 1e7) as i64,
            ));
        }
        assert!(
            unique2.len() >= 42,
            "TwoPhasePieCie upper-limit plateau collapsed live points: {}/{} unique",
            unique2.len(),
            live2.len()
        );
    }

    #[test]
    fn test_nested_sample_box_enforces_narrow_domain_without_oob_points() {
        // Domain x[1] > x[0] + 0.85 on [0, 1]^2 has area 0.5 * 0.15^2 = 0.01125 (~1.1%).
        // With 64 retries, ~48% of initial points would be out-of-domain; with rejection +
        // in-domain jitter fallback, 100% must lie strictly inside `in_domain`.
        let in_dom = |x: &[f64]| x[1] > x[0] + 0.85;
        let (out, live) = nested_sample_box_with_live(
            &[(0.0, 1.0), (0.0, 1.0)],
            in_dom,
            |x| if in_dom(x) { -2.0 } else { 100.0 },
            48,
            250,
            1e-2,
            16993,
        );
        for pt in &live {
            assert!(in_dom(pt), "OOB live point retained: {pt:?}");
        }
        assert!(
            (out.ln_z - (-2.0)).abs() < 0.1,
            "OOB point contaminated ln_z: got {}",
            out.ln_z
        );

        // Infeasible TwoPhasePieCie priors must be rejected up front.
        let bad_priors = PriorBounds {
            log_t: [4.6, 5.2],
            log_t_warm: [4.5, 4.7],
            ..Default::default()
        };
        let obs = vec![ParsedObs::from_constraint(&IonConstraint {
            ion: "HI".into(),
            log_n: 15.0,
            sigma: 0.1,
            flag: ObsCensorFlag::Detection,
        })
        .unwrap()];
        let err = ForwardModel::new(
            obs,
            0.2,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::TwoPhasePieCie,
            false,
            &bad_priors,
        )
        .expect_err("infeasible two-phase temperature priors must error");
        assert!(err.contains("Infeasible TwoPhasePieCie"), "err={err}");
    }

    #[test]
    fn test_pure_cie_uvb_independence_and_no_fabricated_nominal_lnh() {
        let obs = vec![
            IonConstraint {
                ion: "HI".into(),
                log_n: 14.5,
                sigma: 0.15,
                flag: ObsCensorFlag::Detection,
            },
            IonConstraint {
                ion: "OVI".into(),
                log_n: 14.4,
                sigma: 0.12,
                flag: ObsCensorFlag::Detection,
            },
        ];
        let parsed: Vec<ParsedObs> = obs
            .iter()
            .map(|c| ParsedObs::from_constraint(c).unwrap())
            .collect();
        let priors = PriorBounds::default();

        // Compare PureCie HI and OVI predictions at z = 0.0 vs z = 2.0 at log T = 4.2 and 5.4.
        let fwd_z0 = ForwardModel::new(
            parsed.clone(),
            0.0,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::PureCie,
            false,
            &priors,
        )
        .expect("z=0 PureCie");
        let fwd_z2 = ForwardModel::new(
            parsed,
            2.0,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::PureCie,
            false,
            &priors,
        )
        .expect("z=2 PureCie");

        for &log_t in &[4.2, 5.4] {
            let theta = [-0.5, log_t, 19.0];
            for (o0, o2) in fwd_z0.obs.iter().zip(fwd_z2.obs.iter()) {
                let (p0, _, _) = fwd_z0.predict_ion_components(&theta, o0);
                let (p2, _, _) = fwd_z2.predict_ion_components(&theta, o2);
                assert!(
                    (p0 - p2).abs() < 0.05,
                    "PureCie {:?} at log T={log_t} showed UVB redshift dependence: z=0 -> {p0}, z=2 -> {p2}",
                    o0.ion
                );
            }
        }

        // derived_physics must not fabricate nominal_lnh = -4.0 for PureCie.
        let (log_u, log_l, log_p, log_nhi) = fwd_z0.derived_physics(&[-0.5, 5.4, 19.0]);
        assert!(log_u.is_nan(), "PureCie log_u should be NaN (N/A)");
        assert!(log_l.is_nan(), "PureCie log_l_kpc should be NaN (N/A)");
        assert!(log_p.is_nan(), "PureCie log_p_kb should be NaN (N/A)");
        assert!(log_nhi.is_finite(), "PureCie log_n_hi should be finite");

        // Full infer_absorber with PureCie must omit log_u, log_l_kpc, log_p_kb from outputs.
        let req = BayesianInferRequest {
            observations: obs,
            redshift: 0.2,
            cloudy_model: "c23-fg20".into(),
            model_kind: AbsorberModelKind::PureCie,
            fit_c_alpha: false,
            priors,
            n_walkers: 16,
            n_burn: 40,
            n_steps: 80,
            seed: 16994,
            compute_evidence: false,
            n_live: 48,
            system_name: Some("Pure CIE Test".into()),
        };
        let res = infer_absorber(&req).expect("PureCie inference succeeds");
        for p in res.parameters.iter().chain(res.extra_derived.iter()) {
            assert!(
                !matches!(p.key.as_str(), "log_u" | "log_l_kpc" | "log_p_kb"),
                "PureCie must not report fabricated density-dependent parameter '{}'",
                p.key
            );
        }
        assert!(
            res.parameters.iter().any(|p| p.key == "log_n_hi"),
            "PureCie should still report derived log_n_hi"
        );
    }

    #[test]
    fn test_validation_rejects_invalid_redshift_sigma_logn_and_priors() {
        let base_obs = vec![IonConstraint {
            ion: "HI".into(),
            log_n: 15.0,
            sigma: 0.1,
            flag: ObsCensorFlag::Detection,
        }];
        let base_req = || BayesianInferRequest {
            observations: base_obs.clone(),
            redshift: 0.2,
            cloudy_model: "c23-fg20".into(),
            model_kind: AbsorberModelKind::SinglePhasePie,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
            n_walkers: 16,
            n_burn: 40,
            n_steps: 80,
            seed: 16995,
            compute_evidence: false,
            n_live: 48,
            system_name: None,
        };

        // Invalid redshifts
        for bad_z in [-0.5, 3.5, f64::NAN, f64::INFINITY] {
            let mut r = base_req();
            r.redshift = bad_z;
            assert!(infer_absorber(&r).is_err(), "redshift={bad_z} should fail");

            let cmp = ModelCompareRequest {
                observations: base_obs.clone(),
                redshift: bad_z,
                fit_c_alpha: false,
                priors: PriorBounds::default(),
                n_live: 48,
                seed: 16995,
                system_name: None,
            };
            assert!(
                compare_absorber_models(&cmp).is_err(),
                "compare redshift={bad_z} should fail"
            );
        }

        // Invalid sigma and log_n
        for bad_sigma in [0.0, -0.1, f64::NAN, f64::INFINITY] {
            let mut r = base_req();
            r.observations[0].sigma = bad_sigma;
            assert!(infer_absorber(&r).is_err(), "sigma={bad_sigma} should fail");
        }
        for bad_log_n in [5.5, 24.5, f64::NAN, f64::NEG_INFINITY] {
            let mut r = base_req();
            r.observations[0].log_n = bad_log_n;
            assert!(infer_absorber(&r).is_err(), "log_n={bad_log_n} should fail");
        }

        // Invalid PriorBounds: inverted, narrow, NaN, out-of-domain
        let mut r_inv = base_req();
        r_inv.priors.log_nh = [0.0, -3.0];
        assert!(infer_absorber(&r_inv).is_err());

        let mut r_narrow = base_req();
        r_narrow.priors.log_z = [-1.0, -0.98];
        assert!(infer_absorber(&r_narrow).is_err());

        let mut r_nan = base_req();
        r_nan.priors.log_t = [f64::NAN, 5.0];
        assert!(infer_absorber(&r_nan).is_err());

        let mut r_oob = base_req();
        r_oob.priors.log_nh = [10.0, 20.0];
        assert!(infer_absorber(&r_oob).is_err());
    }

    #[test]
    fn test_latex_and_csv_escape_special_characters_in_system_name() {
        let presets = builtin_absorber_presets();
        let req = BayesianInferRequest {
            system_name: Some("J1234_56 & 100% $cost #1 {a} \\ \"quoted\"\ninjected,row".into()),
            redshift: presets[0].redshift,
            model_kind: AbsorberModelKind::SinglePhasePie,
            cloudy_model: "c23-fg20".into(),
            observations: presets[0].observations.clone(),
            n_walkers: 16,
            n_burn: 40,
            n_steps: 80,
            seed: 16996,
            compute_evidence: false,
            n_live: 48,
            fit_c_alpha: false,
            priors: PriorBounds::default(),
        };
        let res = infer_absorber(&req).expect("inference with special system_name");
        let latex = format_bayesian_apj_latex(&res);
        assert!(latex.contains("J1234\\_56 \\& 100\\% \\$cost \\#1 \\{a\\} \\textbackslash{}"));
        let caption_line = latex
            .lines()
            .find(|l| l.starts_with("\\tablecaption{"))
            .expect("tablecaption line");
        assert!(!caption_line.contains("injected\n"));

        let csv = format_bayesian_csv(&res);
        assert!(csv.contains("\"\"quoted\"\" injected,row"));
        // Newline in system_name must not create an un-commented data row
        assert_eq!(
            csv.lines().filter(|l| !l.starts_with('#')).count(),
            1 + res.scatter_samples.len()
        );
    }

    #[test]
    fn test_integrated_autocorr_time_does_not_clip_slow_ar1_chain() {
        // Synthetic AR(1) process x_t = phi * x_{t-1} + eps_t with phi = 0.992 has
        // theoretical tau_int = (1 + phi) / (1 - phi) = 249.
        // Previously capping max_lag = 80 strictly bounded tau_int <= 161 regardless of n_steps.
        let phi = 0.992_f64;
        let sigma_eps = (1.0 - phi * phi).sqrt();
        let n_steps = 4000usize;
        let n_walkers = 16usize;
        let mut rng = Rng64::from_seed(16997);
        let mut chains = Vec::with_capacity(n_walkers);
        for _ in 0..n_walkers {
            let mut ch = Vec::with_capacity(n_steps);
            let mut x = rng.next_normal();
            for _ in 0..n_steps {
                x = phi * x + sigma_eps * rng.next_normal();
                ch.push(x);
            }
            chains.push(ch);
        }
        let tau = integrated_autocorr_time(&chains);
        assert!(
            tau > 165.0 && tau < 320.0,
            "AR(1) phi=0.992 tau_int should exceed old 161 cap, got {tau}"
        );
    }

    #[test]
    fn test_special_functions_and_log_sum_exp_handle_nan_and_inf_honestly() {
        assert!(erfc_approx(f64::NAN).is_nan());
        assert!(erfc_approx(-f64::NAN).is_nan());
        assert_eq!(erfc_approx(f64::INFINITY), 0.0);
        assert_eq!(erfc_approx(f64::NEG_INFINITY), 2.0);

        assert!(ln_half_erfc(f64::NAN).is_nan());
        assert!(ln_half_erfc(-f64::NAN).is_nan());
        assert_eq!(ln_half_erfc(f64::INFINITY), -1.0e12);
        assert_eq!(ln_half_erfc(f64::NEG_INFINITY), 0.0);
        assert!(ln_half_erfc(1.0e200).is_finite());
        assert_eq!(ln_half_erfc(1.0e200), -1.0e12);

        // Censored likelihood rejects non-finite model/obs and non-finite or non-positive sigma
        // with the finite sentinel -1.0e12 (never silently substituting model=4.0 or sigma=0.1).
        for flag in [
            ObsCensorFlag::Detection,
            ObsCensorFlag::UpperLimit,
            ObsCensorFlag::LowerLimit,
        ] {
            for bad in [f64::NAN, -f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
                assert_eq!(censored_ion_log_likelihood(bad, 14.0, 0.1, flag), -1.0e12);
                assert_eq!(censored_ion_log_likelihood(14.0, bad, 0.1, flag), -1.0e12);
                assert_eq!(censored_ion_log_likelihood(14.0, 14.0, bad, flag), -1.0e12);
            }
            for bad_sig in [0.0, -0.05] {
                assert_eq!(censored_ion_log_likelihood(14.0, 14.0, bad_sig, flag), -1.0e12);
            }
        }
        let dummy_obs = ParsedObs::from_constraint(&IonConstraint {
            ion: "HI".into(),
            log_n: 14.0,
            sigma: 0.1,
            flag: ObsCensorFlag::UpperLimit,
        })
        .unwrap();
        assert_eq!(censored_ion_log_likelihood_precomputed(f64::NAN, &dummy_obs), -1.0e12);
        assert_eq!(censored_ion_log_likelihood_precomputed(f64::INFINITY, &dummy_obs), -1.0e12);

        // log10_add / ln_add must propagate NaN and handle +/-Inf properly.
        assert!(log10_add(f64::NAN, 14.0).is_nan());
        assert!(log10_add(14.0, f64::NAN).is_nan());
        assert_eq!(log10_add(f64::NEG_INFINITY, 14.0), 14.0);
        assert_eq!(log10_add(f64::INFINITY, 14.0), f64::INFINITY);
        assert_eq!(log10_add(f64::INFINITY, f64::INFINITY), f64::INFINITY);

        assert!(ln_add(f64::NAN, 1.0).is_nan());
        assert!(ln_add(1.0, f64::NAN).is_nan());
        assert_eq!(ln_add(f64::NEG_INFINITY, 1.0), 1.0);
        assert_eq!(ln_add(f64::INFINITY, 1.0), f64::INFINITY);
        assert_eq!(ln_add(f64::INFINITY, f64::INFINITY), f64::INFINITY);
    }

    #[test]
    fn test_nested_sample_box_handles_empty_invalid_and_degenerate_inputs() {
        // Empty bounds must not panic in par_chunks_exact(0) or divide by zero.
        let empty = nested_sample_box(&[], |_| true, |_| 0.0, 32, 100, 1e-2, 1);
        assert!(empty.ln_z.is_nan());
        assert_eq!(empty.n_iterations, 0);

        // Inverted or non-finite bounds.
        let inv = nested_sample_box(&[(2.0, 1.0)], |_| true, |_| 0.0, 32, 100, 1e-2, 1);
        assert!(inv.ln_z.is_nan());
        let nan_b = nested_sample_box(&[(f64::NAN, 1.0)], |_| true, |_| 0.0, 32, 100, 1e-2, 1);
        assert!(nan_b.ln_z.is_nan());

        // Zero max_iter.
        let zero_it = nested_sample_box(&[(0.0, 1.0)], |_| true, |_| 0.0, 32, 0, 1e-2, 1);
        assert!(zero_it.ln_z.is_nan());

        // Empty valid domain (in_domain always false) yields ln_z = -inf cleanly.
        let empty_dom = nested_sample_box(&[(0.0, 1.0)], |_| false, |_| 0.0, 32, 50, 1e-2, 1);
        assert_eq!(empty_dom.ln_z, f64::NEG_INFINITY);
        assert_eq!(empty_dom.n_iterations, 0);

        // All-NaN or mixed NaN/-Inf initial likelihoods yield NaN; all-NEG_INFINITY explores
        // the prior and exits with -inf and non-zero uncertainty (not 0.0).
        let all_nan = nested_sample_box(&[(0.0, 1.0)], |_| true, |_| f64::NAN, 32, 50, 1e-2, 1);
        assert!(all_nan.ln_z.is_nan());
        let mixed_nan_ninf = nested_sample_box(
            &[(0.0, 1.0)],
            |_| true,
            |pt| if pt[0] < 0.5 { f64::NAN } else { f64::NEG_INFINITY },
            32,
            50,
            1e-2,
            1,
        );
        assert!(mixed_nan_ninf.ln_z.is_nan());
        assert_eq!(mixed_nan_ninf.n_iterations, 0);

        let all_ninf =
            nested_sample_box(&[(0.0, 1.0)], |_| true, |_| f64::NEG_INFINITY, 32, 50, 1e-2, 1);
        assert_eq!(all_ninf.ln_z, f64::NEG_INFINITY);
        assert!(all_ninf.ln_z_err.is_finite() && all_ninf.ln_z_err > 0.0);
        assert!(all_ninf.n_iterations > 0);

        // Narrow-support likelihood that misses all 32 initial live points (seed 2) must
        // continue exploring via the replacement loop and recover finite evidence.
        let narrow = nested_sample_box(
            &[(0.0, 1.0)],
            |_| true,
            |pt| {
                if pt[0] >= 0.495 && pt[0] < 0.505 {
                    0.0
                } else {
                    f64::NEG_INFINITY
                }
            },
            32,
            400,
            1e-2,
            2,
        );
        assert!(narrow.ln_z.is_finite(), "narrow-support ln_z was {}", narrow.ln_z);
        assert!(narrow.n_iterations > 0);

        // Negative/NaN tolerance runs without NaN stopping comparison panics.
        let neg_tol = nested_sample_box(&[(0.0, 1.0)], |_| true, |_| -3.0, 32, 60, -1.0, 1);
        assert!(neg_tol.ln_z.is_finite());
    }

    #[test]
    fn test_diagnostics_kde_and_finalize_handle_empty_and_non_finite_inputs() {
        // Empty sample slice must not panic in build_parameter_posterior or build_corner_pair_2d.
        let empty_p = build_parameter_posterior("x", "x", "x", "", false, &[], &[], f64::NAN);
        assert!(empty_p.median.is_nan());
        assert!(empty_p.r_hat.is_nan());
        assert!(empty_p.hist_edges.is_empty());

        let pair = build_corner_pair_2d(1, 0, &empty_p, &empty_p, &[], &[]);
        assert_eq!(pair.corr_r, 0.0);
        assert_eq!(pair.level_68, 0.0);
        assert!(pair.density.iter().all(|&d| d == 0.0));

        // split_gelman_rubin must return NaN (not 1.0) on non-finite chains.
        let bad_chain = vec![
            vec![1.0, 2.0, f64::NAN, 4.0, 5.0, 6.0, 7.0, 8.0],
            vec![1.0, 2.0, 3.0, 4.0, 5.0, 6.0, 7.0, 8.0],
        ];
        assert!(split_gelman_rubin(&bad_chain).is_nan());

        // integrated_autocorr_time skips corrupted chains without poisoning tau.
        let mut mixed = vec![vec![f64::NAN; 32]];
        mixed.push((0..32).map(|i| (i as f64 * 0.7).sin()).collect());
        assert!(integrated_autocorr_time(&mixed).is_finite());

        // finalize_model_comparison on empty slice must not panic; NaN evidence must not get uniform prob.
        let empty_cmp = finalize_model_comparison("empty", 0.2, Vec::new(), 0.0);
        assert!(empty_cmp.models.is_empty());
        assert!(empty_cmp.delta_ln_z_two_vs_one.is_none());

        let mk_ev = |id: &str, kind: AbsorberModelKind, ln_z: f64| NestedEvidenceResult {
            model_id: id.into(),
            model_label: id.into(),
            cloudy_model: "c23-fg20".into(),
            model_kind: kind,
            n_params: 4,
            n_live: 48,
            n_iterations: 10,
            ln_z,
            ln_z_err: 0.2,
            information_h: 1.0,
            log_l_max: ln_z,
            delta_ln_z: 0.0,
            posterior_prob: 0.0,
            jeffreys_verdict: String::new(),
        };
        let nan_cmp = finalize_model_comparison(
            "nan",
            0.2,
            vec![
                mk_ev("single_phase_pie", AbsorberModelKind::SinglePhasePie, -5.0),
                mk_ev("two_phase_pie_cie", AbsorberModelKind::TwoPhasePieCie, f64::NAN),
            ],
            0.0,
        );
        assert!(nan_cmp.models.iter().all(|m| m.posterior_prob.is_nan()));
        assert!(nan_cmp.verdict_summary.contains("non-finite"));
        assert!(nan_cmp.best_model_id.is_empty());

        // TwoPhasePieCie cool-phase upper bound must not expand past caller's priors.log_t[1].
        let obs = vec![ParsedObs::from_constraint(&IonConstraint {
            ion: "HI".into(),
            log_n: 15.0,
            sigma: 0.1,
            flag: ObsCensorFlag::Detection,
        })
        .unwrap()];
        let priors = PriorBounds {
            log_t: [4.6, 4.75],
            log_t_warm: [5.0, 5.6],
            ..Default::default()
        };
        let fwd = ForwardModel::new(
            obs,
            0.2,
            IonizationModel::Cloudy23Fg20,
            AbsorberModelKind::TwoPhasePieCie,
            false,
            &priors,
        )
        .unwrap();
        assert!(fwd.params[2].hi <= 4.75);
    }
}
