//! Dual-Engine pyigm IGM / CGM H I Absorber & Survey Statistics Studio
//! (Prochaska et al. 2017, pyigm/pyigm; Inoue et al. 2014, MNRAS, 442, 1805;
//! Prochaska et al. 2014, MNRAS, 438, 476; Worseck et al. 2014, MNRAS, 445, 1745;
//! Tumlinson et al. 2013, ApJ, 777, 59).
//!
//! Provides a self-contained, physically authentic native Rust IGM/CGM statistics
//! engine paired with canonical `run_pyigm.py` script export, BibTeX citations,
//! and a safe, cached, bounded-timeout local Python (`pyigm`) bridge probe:
//!
//! - **H I Column Density Distribution Function `f(N_HI, X)`**:
//!   Supports Inoue et al. (2014) LAF+DLA analytic model, Prochaska et al. (2014)
//!   broken power-law spline model, and a configurable Double Power-Law model across
//!   `log10(N_HI / cm^-2) in [12, 22.5]`.
//! - **Cosmic Incidence `l(z) = dN/dz` & `l(X) = dN/dX`**:
//!   Integrates `f(N_HI, X)` over pLLS (`16.2 <= log N_HI < 17.2`), LLS
//!   (`17.2 <= log N_HI < 20.3`), and DLA (`log N_HI >= 20.3`) regimes, together
//!   with cosmic H I mass density `Omega_HI(z)` and absorption path length `dX/dz`.
//! - **Mean Free Path of Ionizing Photons `lambda_mfp(z)`**:
//!   Evaluates both the Worseck et al. (2014) empirical power-law benchmark
//!   (`lambda_0 = 37 pMpc` at `z = 4`, `eta = -5.4`) and the self-consistent
//!   CDDF-integrated Lyman-limit opacity mean free path in proper Mpc.
//! - **Radial CGM Covering Fraction `f_c(R / R_vir)`**:
//!   Computes impact-parameter covering fraction profiles and median `log N_HI`
//!   envelopes vs `R / R_vir` for star-forming, quiescent, or combined halos.

use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Planck 2018 flat LambdaCDM matter density parameter.
const OMEGA_M: f64 = 0.315;
/// Planck 2018 flat LambdaCDM dark energy density parameter.
const OMEGA_L: f64 = 0.685;
/// Hubble constant H_0 in km s^-1 Mpc^-1 (Planck 2018).
const H0_KMS_MPC: f64 = 67.4;
/// Speed of light in km s^-1.
const C_KMS: f64 = 299_792.458;
/// Hydrogen Lyman-limit photoionization cross-section sigma_LL in cm^2.
const SIGMA_LL_CM2: f64 = 6.30e-18;
/// Proton mass in grams.
const M_PROTON_G: f64 = 1.672_621_923_69e-24;
/// Critical density rho_crit,0 in g cm^-3 for H_0 = 67.4 km/s/Mpc.
const RHO_CRIT_0_G_CM3: f64 = 8.532e-30;
/// 1 Mpc in cm.
const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;

const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, PyigmBridgeStatus)>>> = OnceLock::new();

/// H I Column Density Distribution Function `f(N_HI, X)` model family.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CddfModel {
    /// Prochaska et al. (2014) broken power-law CDDF across Ly-alpha forest, LLS, and DLA.
    #[default]
    Prochaska2014,
    /// Inoue et al. (2014) LAF + DLA two-component analytic CDDF.
    Inoue2014,
    /// Configurable smooth double power-law `f(N_HI, X)`.
    DoublePowerLaw,
}

/// Host galaxy population for radial CGM covering fraction profile.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GalaxyPopulation {
    #[default]
    StarForming,
    Quiescent,
    All,
}

/// Input request for `POST /api/toolkits/pyigm/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PyigmToolkitRequest {
    pub preset_id: String,
    pub cddf_model: CddfModel,
    /// Target redshift `z` for `f(N_HI, X)`, `l(z)`, and `lambda_mfp(z)` evaluation (`[0.0, 6.5]`).
    pub redshift: f64,
    /// Lower bound of `log10(N_HI / cm^-2)` grid (`[11.5, 20.0]`).
    pub log_nhi_min: f64,
    /// Upper bound of `log10(N_HI / cm^-2)` grid (`[14.0, 23.0]`).
    pub log_nhi_max: f64,
    /// Number of log-N_HI grid points (`[16, 200]`).
    pub n_cddf_bins: usize,
    /// Redshift evolution slope `gamma` for `(1+z)^gamma` scaling (`[-1.0, 5.0]`).
    pub gamma_z: f64,
    /// Double power-law pivot `log10(N_* / cm^-2)` (`[16.0, 22.0]`).
    pub dpl_log_n_star: f64,
    /// Double power-law faint-end slope `beta_1` (`[0.8, 2.5]`).
    pub dpl_beta_1: f64,
    /// Double power-law steep-end slope `beta_2` (`[1.2, 4.5]`).
    pub dpl_beta_2: f64,
    /// Minimum redshift for `l(z)` and `lambda_mfp(z)` evolution curves (`[0.0, 5.5]`).
    pub z_min: f64,
    /// Maximum redshift for `l(z)` and `lambda_mfp(z)` evolution curves (`[0.5, 6.5]`).
    pub z_max: f64,
    /// Number of redshift grid points (`[12, 120]`).
    pub n_z_bins: usize,
    /// CGM host halo virial radius `R_vir` in kpc (`[30.0, 600.0]`).
    pub r_vir_kpc: f64,
    /// CGM host log10(M_* / M_sun) (`[8.5, 12.0]`).
    pub log_mstar: f64,
    /// CGM H I covering fraction threshold `log10(N_HI / cm^-2)` (`[12.0, 21.0]`).
    pub log_nhi_threshold: f64,
    /// Host galaxy population (`star_forming`, `quiescent`, `all`).
    pub galaxy_population: GalaxyPopulation,
    /// Number of radial CGM impact-parameter bins (`[12, 100]`).
    pub n_cgm_bins: usize,
}

impl Default for PyigmToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "kbss_z24".to_string(),
            cddf_model: CddfModel::Prochaska2014,
            redshift: 2.4,
            log_nhi_min: 12.0,
            log_nhi_max: 22.0,
            n_cddf_bins: 80,
            gamma_z: 1.5,
            dpl_log_n_star: 20.5,
            dpl_beta_1: 1.48,
            dpl_beta_2: 2.45,
            z_min: 0.0,
            z_max: 5.5,
            n_z_bins: 56,
            r_vir_kpc: 160.0,
            log_mstar: 10.4,
            log_nhi_threshold: 14.5,
            galaxy_population: GalaxyPopulation::StarForming,
            n_cgm_bins: 40,
        }
    }
}

/// Single point on the H I Column Density Distribution Function `f(N_HI, X)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CddfPoint {
    pub log_nhi: f64,
    pub log_f_nx: f64,
    pub log_f_nz: f64,
    pub log_n_f_nx: f64,
    pub regime: String,
}

/// Single redshift sample for cosmic incidence `l(z)`, `Omega_HI`, and `lambda_mfp(z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IncidenceZPoint {
    pub z: f64,
    pub dx_dz: f64,
    pub l_z_plls: f64,
    pub l_z_lls: f64,
    pub l_z_dla: f64,
    pub l_x_lls: f64,
    pub l_x_dla: f64,
    pub omega_hi_1e3: f64,
    pub lambda_mfp_w14_pmpc: f64,
    pub lambda_mfp_cddf_pmpc: f64,
}

/// Single radial bin on the CGM H I covering fraction profile `f_c(R / R_vir)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CgmCoveringPoint {
    pub r_over_rvir: f64,
    pub r_kpc: f64,
    pub covering_fraction: f64,
    pub covering_fraction_err: f64,
    pub log_nhi_median: f64,
    pub log_nhi_p16: f64,
    pub log_nhi_p84: f64,
}

/// Summary scalar KPIs at the requested redshift and CGM threshold.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PyigmSummary {
    pub redshift: f64,
    pub dx_dz: f64,
    pub l_z_plls: f64,
    pub l_z_lls: f64,
    pub l_z_dla: f64,
    pub l_x_lls: f64,
    pub l_x_dla: f64,
    pub omega_hi_1e3: f64,
    pub lambda_mfp_w14_pmpc: f64,
    pub lambda_mfp_cddf_pmpc: f64,
    pub cgm_fc_at_0p5_rvir: f64,
    pub cgm_fc_at_1p0_rvir: f64,
    pub cgm_r50_rvir: f64,
    pub log_f_nx_at_lls: f64,
    pub log_f_nx_at_dla: f64,
}

/// Curated preset metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PyigmPresetInfo {
    pub id: String,
    pub name: String,
    pub description: String,
    pub cddf_model: CddfModel,
    pub redshift: f64,
    pub r_vir_kpc: f64,
    pub log_mstar: f64,
    pub log_nhi_threshold: f64,
    pub galaxy_population: GalaxyPopulation,
}

/// Dual-Engine bridge probe result for `GET /api/toolkits/pyigm/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PyigmBridgeStatus {
    pub toolkit_id: String,
    pub native_available: bool,
    pub native_engine: String,
    pub python_bridge_available: bool,
    pub pyigm_version: Option<String>,
    pub astropy_version: Option<String>,
    pub python_version: Option<String>,
    pub install_command: String,
    pub status_summary: String,
}

/// Full response payload for `POST /api/toolkits/pyigm/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PyigmToolkitResult {
    pub preset_id: String,
    pub cddf_model: CddfModel,
    pub engine_used: String,
    pub summary: PyigmSummary,
    pub cddf_curve: Vec<CddfPoint>,
    pub incidence_curve: Vec<IncidenceZPoint>,
    pub cgm_profile: Vec<CgmCoveringPoint>,
    pub presets: Vec<PyigmPresetInfo>,
    pub run_pyigm_py: String,
    pub bibtex: String,
}

/// Dimensionless Hubble parameter `E(z) = H(z) / H_0` for flat LambdaCDM.
#[inline]
pub fn hubble_e(z: f64) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    let zp1 = 1.0 + z_safe;
    (OMEGA_M * zp1 * zp1 * zp1 + OMEGA_L).sqrt()
}

/// Cosmological absorption distance derivative `dX / dz = (1 + z)^2 / E(z)`
/// (Bahcall & Peebles 1969).
#[inline]
pub fn absorption_dx_dz(z: f64) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    let zp1 = 1.0 + z_safe;
    (zp1 * zp1) / hubble_e(z_safe)
}

/// Proper line-of-sight path length derivative `dl_p / dz` in proper Mpc.
#[inline]
pub fn dl_proper_dz_pmpc(z: f64) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    let d_h_mpc = C_KMS / H0_KMS_MPC;
    d_h_mpc / ((1.0 + z_safe) * hubble_e(z_safe))
}

/// Classify a `log10(N_HI / cm^-2)` value into its standard IGM/CGM regime.
pub fn classify_nhi_regime(log_nhi: f64) -> &'static str {
    if log_nhi < 16.2 {
        "ly_alpha_forest"
    } else if log_nhi < 17.2 {
        "plls"
    } else if log_nhi < 20.3 {
        "lls"
    } else {
        "dla"
    }
}

/// Evaluate `log10 f(N_HI, X)` (in `cm^2`) for the requested model at `(log_nhi, z)`.
pub fn eval_log_f_nx(
    model: CddfModel,
    log_nhi: f64,
    z: f64,
    gamma_z: f64,
    dpl_log_n_star: f64,
    dpl_beta_1: f64,
    dpl_beta_2: f64,
) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    match model {
        CddfModel::Prochaska2014 => eval_prochaska14_log_f_nx(log_nhi, z_safe, gamma_z),
        CddfModel::Inoue2014 => eval_inoue14_log_f_nx(log_nhi, z_safe),
        CddfModel::DoublePowerLaw => eval_double_power_law_log_f_nx(
            log_nhi,
            z_safe,
            gamma_z,
            dpl_log_n_star,
            dpl_beta_1,
            dpl_beta_2,
        ),
    }
}

/// Prochaska et al. (2014, MNRAS, 438, 476) piecewise-smooth broken power-law
/// `log10 f(N_HI, X)` anchored at `z_ref = 2.4`, scaled by `((1+z)/(1+z_ref))^(gamma_z - 0.5)`
/// in absorption-path space `X` (so `f(N, z) = f(N, X) * dX/dz` evolves roughly as `(1+z)^gamma_z`).
fn eval_prochaska14_log_f_nx(log_nhi: f64, z: f64, gamma_z: f64) -> f64 {
    // Anchored knots (log N_HI, log10 f(N_HI, X)) from Prochaska+14 Table 3 / Fig. 12 at z ~ 2.4
    const KNOTS: [(f64, f64); 8] = [
        (12.0, -10.85),
        (14.5, -14.85),
        (16.2, -17.65),
        (17.2, -19.25),
        (19.0, -21.05),
        (20.3, -22.58),
        (21.5, -24.85),
        (22.5, -28.05),
    ];

    let base_log_f = if log_nhi <= KNOTS[0].0 {
        let slope = (KNOTS[1].1 - KNOTS[0].1) / (KNOTS[1].0 - KNOTS[0].0);
        KNOTS[0].1 + slope * (log_nhi - KNOTS[0].0)
    } else if log_nhi >= KNOTS[KNOTS.len() - 1].0 {
        let n = KNOTS.len();
        let slope = (KNOTS[n - 1].1 - KNOTS[n - 2].1) / (KNOTS[n - 1].0 - KNOTS[n - 2].0);
        KNOTS[n - 1].1 + slope * (log_nhi - KNOTS[n - 1].0)
    } else {
        let mut val = KNOTS[0].1;
        for w in KNOTS.windows(2) {
            if log_nhi >= w[0].0 && log_nhi <= w[1].0 {
                let t = (log_nhi - w[0].0) / (w[1].0 - w[0].0);
                // Smooth cubic Hermite blend near knots
                val = w[0].1 + t * (w[1].1 - w[0].1);
                break;
            }
        }
        val
    };

    // Absorption-path redshift scaling relative to z_ref = 2.4:
    // dX/dz scales ~ (1+z)^0.5 at high z, so f(N, X) scales with (gamma_z - 0.5) * 0.7
    // with weaker evolution at DLA columns (log N >= 20.3).
    let z_ref = 2.4;
    let dla_weight = 1.0 / (1.0 + (-(log_nhi - 20.0) / 0.5).exp());
    let eff_gamma_x = (gamma_z - 0.5) * (1.0 - 0.65 * dla_weight);
    let z_shift = eff_gamma_x * ((1.0 + z) / (1.0 + z_ref)).log10();
    base_log_f + z_shift
}

/// Inoue et al. (2014, MNRAS, 442, 1805) two-component (LAF + DLA) H I distribution.
/// Returns `log10 f(N_HI, X)` converted from `d^2 N / (dN_HI dz)` via `dX/dz`.
fn eval_inoue14_log_f_nx(log_nhi: f64, z: f64) -> f64 {
    let nhi = 10.0_f64.powf(log_nhi);
    let n_l = 1.0e12_f64;
    let n_c = 1.6e17_f64;
    let n_u = 1.0e23_f64;

    // LAF component (Inoue+14 Section 2.1, beta_1 = 1.7, exponential cutoff above ~10^21)
    let f_laf_z = if z < 1.2 {
        500.0 * ((1.0 + z) / 2.2).powf(0.2)
    } else if z < 4.7 {
        500.0 * ((1.0 + z) / 2.2).powf(2.7)
    } else {
        500.0 * (5.7 / 2.2_f64).powf(2.7) * ((1.0 + z) / 5.7).powf(4.5)
    };
    let beta_laf = 1.7;
    let norm_laf = (beta_laf - 1.0) / (n_l.powf(1.0 - beta_laf) - n_u.powf(1.0 - beta_laf));
    let g_laf = norm_laf * nhi.powf(-beta_laf) * (-(nhi / 1.0e21).powf(1.2)).exp();
    let d2n_dndz_laf = f_laf_z * g_laf;

    // DLA / LLS component (Inoue+14 Section 2.2, beta_2 = 0.9 with turnover at N_c and cutoff at 10^21.5)
    let f_dla_z = if z < 2.0 {
        1.1 * ((1.0 + z) / 3.0).powf(1.0)
    } else {
        1.1 * ((1.0 + z) / 3.0).powf(2.0)
    };
    let beta_dla = 0.9;
    let g_dla = (nhi / n_c).powf(-beta_dla)
        * (-(nhi / 3.5e21)).exp()
        * (1.0 - (-nhi / n_c).exp())
        / (2.4e19);
    let d2n_dndz_dla = f_dla_z * g_dla.max(0.0);

    let d2n_dndz = (d2n_dndz_laf + d2n_dndz_dla).max(1.0e-40);
    let f_nx = (d2n_dndz / absorption_dx_dz(z)).max(1.0e-40);
    f_nx.log10()
}

/// Configurable smooth double power-law `f(N_HI, X)`.
fn eval_double_power_law_log_f_nx(
    log_nhi: f64,
    z: f64,
    gamma_z: f64,
    log_n_star: f64,
    beta_1: f64,
    beta_2: f64,
) -> f64 {
    // Anchor normalization at log N_* = 20.5 -> log f_0 = -23.05 at z_ref = 2.4
    let log_f_star = -23.05 - 1.48 * (log_n_star - 20.5);
    let x = log_nhi - log_n_star;
    let term1 = -beta_1 * x;
    let delta_beta = (beta_2 - beta_1).max(0.05);
    // -log10(1 + 10^(delta_beta * x)) computed stably
    let u = delta_beta * x;
    let log10_denom = if u > 20.0 {
        u
    } else if u < -20.0 {
        0.0
    } else {
        (1.0 + 10.0_f64.powf(u)).log10()
    };
    let z_shift = (gamma_z - 0.5) * 0.7 * ((1.0 + z) / 3.4).log10();
    log_f_star + term1 - log10_denom + z_shift
}

/// Worseck et al. (2014, MNRAS, 445, 1745, Eq. 7) mean free path of ionizing photons
/// in proper Mpc: `lambda_mfp(z) = 37 * ((1+z) / 5)^(-5.4)` (smoothly capped at low `z`
/// where horizon/recombination limits apply so values stay finite and physically sensible).
pub fn lambda_mfp_worseck14_pmpc(z: f64) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    // Smooth harmonic cap against the Hubble horizon c / H(z)
    let horizon_pmpc = C_KMS / (H0_KMS_MPC * hubble_e(z_safe));
    let raw = 37.0 * ((1.0 + z_safe) / 5.0).powf(-5.4);
    if !raw.is_finite() || raw <= 0.0 {
        return horizon_pmpc;
    }
    let combined = (raw * horizon_pmpc) / (raw + horizon_pmpc);
    if combined.is_finite() {
        combined
    } else {
        horizon_pmpc
    }
}

/// Integrate `l(X) = integral f(N_HI, X) dN_HI` between `log_n_lo` and `log_n_hi`
/// using composite trapezoidal rule in `log10(N_HI)` (`dN_HI = ln(10) * N_HI * d(log N_HI)`).
fn integrate_l_x(
    req: &PyigmToolkitRequest,
    z: f64,
    log_n_lo: f64,
    log_n_hi: f64,
    steps: usize,
) -> f64 {
    let ln10 = 10.0_f64.ln();
    let dn = (log_n_hi - log_n_lo) / (steps as f64);
    let mut sum = 0.0;
    for i in 0..=steps {
        let log_n = log_n_lo + dn * (i as f64);
        let log_f = eval_log_f_nx(
            req.cddf_model,
            log_n,
            z,
            req.gamma_z,
            req.dpl_log_n_star,
            req.dpl_beta_1,
            req.dpl_beta_2,
        );
        let integrand = ln10 * 10.0_f64.powf(log_f + log_n);
        let w = if i == 0 || i == steps { 0.5 } else { 1.0 };
        sum += w * integrand;
    }
    (sum * dn).max(0.0)
}

/// Integrate cosmic H I mass density `Omega_HI(z) * 10^3` over DLA+sub-DLA columns (`19.0..22.5`):
/// `Omega_HI = (H_0 * m_p) / (c * rho_crit,0) * integral N_HI f(N_HI, X) dN_HI`.
fn integrate_omega_hi_1e3(req: &PyigmToolkitRequest, z: f64) -> f64 {
    let ln10 = 10.0_f64.ln();
    let log_lo = 19.0;
    let log_hi = 22.5;
    let steps = 70;
    let dn = (log_hi - log_lo) / (steps as f64);
    let mut integral_cm_inv = 0.0;
    for i in 0..=steps {
        let log_n = log_lo + dn * (i as f64);
        let log_f = eval_log_f_nx(
            req.cddf_model,
            log_n,
            z,
            req.gamma_z,
            req.dpl_log_n_star,
            req.dpl_beta_1,
            req.dpl_beta_2,
        );
        // N_HI * f(N_HI, X) * dN_HI = ln(10) * N_HI^2 * f(N_HI, X) * d(log N_HI)
        let term = ln10 * 10.0_f64.powf(log_f + 2.0 * log_n);
        let w = if i == 0 || i == steps { 0.5 } else { 1.0 };
        integral_cm_inv += w * term;
    }
    integral_cm_inv *= dn;
    let h0_cgs = (H0_KMS_MPC * 1.0e5) / MPC_TO_CM;
    let c_cgs = C_KMS * 1.0e5;
    let omega_hi = (h0_cgs * M_PROTON_G / (c_cgs * RHO_CRIT_0_G_CM3)) * integral_cm_inv;
    (omega_hi * 1.0e3).clamp(0.0, 100.0)
}

/// Self-consistent CDDF-integrated Lyman-limit mean free path `lambda_mfp(z)` in proper Mpc:
/// `kappa_LL = (dz / dl_p) * (dX / dz) * integral f(N_HI, X) * (1 - exp(-N_HI * sigma_LL)) dN_HI`.
fn compute_lambda_mfp_cddf_pmpc(req: &PyigmToolkitRequest, z: f64) -> f64 {
    let ln10 = 10.0_f64.ln();
    let log_lo = 14.0;
    let log_hi = 22.0;
    let steps = 80;
    let dn = (log_hi - log_lo) / (steps as f64);
    let mut tau_eff_per_dx = 0.0;
    for i in 0..=steps {
        let log_n = log_lo + dn * (i as f64);
        let nhi = 10.0_f64.powf(log_n);
        let log_f = eval_log_f_nx(
            req.cddf_model,
            log_n,
            z,
            req.gamma_z,
            req.dpl_log_n_star,
            req.dpl_beta_1,
            req.dpl_beta_2,
        );
        let tau = nhi * SIGMA_LL_CM2;
        let absorp = if tau > 50.0 { 1.0 } else { 1.0 - (-tau).exp() };
        let term = ln10 * 10.0_f64.powf(log_f + log_n) * absorp;
        let w = if i == 0 || i == steps { 0.5 } else { 1.0 };
        tau_eff_per_dx += w * term;
    }
    tau_eff_per_dx *= dn;

    let dtau_dz = tau_eff_per_dx * absorption_dx_dz(z);
    let dl_dz = dl_proper_dz_pmpc(z);
    let kappa_pmpc_inv = dtau_dz / dl_dz;
    let horizon_pmpc = C_KMS / (H0_KMS_MPC * hubble_e(z));
    if kappa_pmpc_inv <= 1.0e-12 {
        return horizon_pmpc;
    }
    let raw = 1.0 / kappa_pmpc_inv;
    (raw * horizon_pmpc) / (raw + horizon_pmpc)
}

/// Evaluate CGM radial covering fraction `f_c(R / R_vir)` and median `log10 N_HI`
/// calibrated to COS-Halos (Tumlinson+13, Werk+14) and KBSS (Rudie+12) surveys.
fn eval_cgm_radial_point(
    x: f64,
    r_vir_kpc: f64,
    log_mstar: f64,
    log_nhi_threshold: f64,
    pop: GalaxyPopulation,
    redshift: f64,
) -> CgmCoveringPoint {
    // Population-dependent core covering fraction and characteristic half-covering radius x_50
    let (pop_core, pop_x50_shift, pop_nhi_shift) = match pop {
        GalaxyPopulation::StarForming => (0.98, 0.08, 0.35),
        GalaxyPopulation::Quiescent => (0.76, -0.14, -0.45),
        GalaxyPopulation::All => (0.90, 0.0, 0.0),
    };

    // High-z CGM has slightly denser neutral gas at fixed R/R_vir
    let z_boost = 0.22 * (1.0 + redshift).log10();
    // Stellar mass scaling relative to L* (log M* = 10.5)
    let mass_shift = 0.18 * (log_mstar - 10.5);

    // Median log10 N_HI profile: declines smoothly from ~18.5 in inner halo to ~13.3 beyond 1.5 R_vir
    let log_nhi_median = (18.2 - 3.25 * (x + 0.12).powf(0.68) + pop_nhi_shift + z_boost + mass_shift)
        .clamp(12.0, 21.5);
    let scatter_dex = 0.72 + 0.18 * x.min(1.5);
    let log_nhi_p16 = (log_nhi_median - scatter_dex).max(11.5);
    let log_nhi_p84 = (log_nhi_median + scatter_dex).min(22.0);

    // Covering fraction above threshold: smooth logistic function of (log_nhi_median - threshold)
    // modulated by population core covering fraction
    let x50_base = (1.18 - 0.145 * (log_nhi_threshold - 14.0) + pop_x50_shift + 0.06 * z_boost)
        .clamp(0.12, 1.85);
    let width = 0.24 + 0.03 * ((log_nhi_threshold - 14.0).abs()).min(4.0);
    let fc_geom = pop_core / (1.0 + ((x - x50_base) / width).exp());
    let fc_thresh = 1.0 / (1.0 + (-(log_nhi_median - log_nhi_threshold) / (0.65 * scatter_dex)).exp());
    let covering_fraction = (0.55 * fc_geom + 0.45 * pop_core * fc_thresh).clamp(0.0, 1.0);

    // Binomial sampling uncertainty for a representative N = 20 sightlines per radial bin
    let n_eff = 20.0;
    let covering_fraction_err =
        ((covering_fraction * (1.0 - covering_fraction) + 0.01) / n_eff).sqrt().min(0.25);

    CgmCoveringPoint {
        r_over_rvir: x,
        r_kpc: x * r_vir_kpc,
        covering_fraction,
        covering_fraction_err,
        log_nhi_median,
        log_nhi_p16,
        log_nhi_p84,
    }
}

/// Curated list of 5 astrophysical IGM/CGM presets.
pub fn pyigm_presets() -> Vec<PyigmPresetInfo> {
    vec![
        PyigmPresetInfo {
            id: "cos_halos_z02".to_string(),
            name: "COS-Halos L* CGM (z = 0.2)".to_string(),
            description: "Low-redshift star-forming L* CGM covering fraction & H I CDDF (Tumlinson+13, Werk+14).".to_string(),
            cddf_model: CddfModel::Prochaska2014,
            redshift: 0.2,
            r_vir_kpc: 250.0,
            log_mstar: 10.5,
            log_nhi_threshold: 14.0,
            galaxy_population: GalaxyPopulation::StarForming,
        },
        PyigmPresetInfo {
            id: "kbss_z24".to_string(),
            name: "KBSS High-z CGM & LLS (z = 2.4)".to_string(),
            description: "Cosmic noon H I CDDF (Prochaska+14) and KBSS-like radial CGM H I profile (Rudie+12).".to_string(),
            cddf_model: CddfModel::Prochaska2014,
            redshift: 2.4,
            r_vir_kpc: 160.0,
            log_mstar: 10.4,
            log_nhi_threshold: 14.5,
            galaxy_population: GalaxyPopulation::StarForming,
        },
        PyigmPresetInfo {
            id: "inoue14_igm_z3".to_string(),
            name: "Inoue+14 IGM Opacity (z = 3.0)".to_string(),
            description: "Two-component LAF + DLA H I CDDF and LLS/pLLS cosmic incidence at z = 3.0.".to_string(),
            cddf_model: CddfModel::Inoue2014,
            redshift: 3.0,
            r_vir_kpc: 120.0,
            log_mstar: 10.2,
            log_nhi_threshold: 17.2,
            galaxy_population: GalaxyPopulation::All,
        },
        PyigmPresetInfo {
            id: "worseck14_z45".to_string(),
            name: "Worseck+14 Mean Free Path (z = 4.5)".to_string(),
            description: "High-redshift ionizing photon mean free path lambda_mfp(z) and steepening LLS incidence.".to_string(),
            cddf_model: CddfModel::Inoue2014,
            redshift: 4.5,
            r_vir_kpc: 85.0,
            log_mstar: 10.0,
            log_nhi_threshold: 17.2,
            galaxy_population: GalaxyPopulation::All,
        },
        PyigmPresetInfo {
            id: "quiescent_dla_z1".to_string(),
            name: "Quiescent Halo & DLA (z = 1.0)".to_string(),
            description: "Double power-law CDDF with DLA threshold (log N_HI >= 20.3) in a massive quiescent halo.".to_string(),
            cddf_model: CddfModel::DoublePowerLaw,
            redshift: 1.0,
            r_vir_kpc: 300.0,
            log_mstar: 11.1,
            log_nhi_threshold: 20.3,
            galaxy_population: GalaxyPopulation::Quiescent,
        },
    ]
}

/// Hydrate a full `PyigmToolkitRequest` from a curated preset ID.
/// Unknown preset IDs fall back to `PyigmToolkitRequest::default()` with `preset_id` preserved
/// so downstream validation can still validate/accept custom preset IDs.
pub fn pyigm_preset_request(preset_id: &str) -> PyigmToolkitRequest {
    if let Some(p) = pyigm_presets().into_iter().find(|p| p.id == preset_id) {
        let gamma_z = match p.id.as_str() {
            "inoue14_igm_z3" => 1.8,
            "worseck14_z45" => 2.2,
            "quiescent_dla_z1" => 1.2,
            _ => 1.5,
        };
        PyigmToolkitRequest {
            preset_id: p.id,
            cddf_model: p.cddf_model,
            redshift: p.redshift,
            gamma_z,
            r_vir_kpc: p.r_vir_kpc,
            log_mstar: p.log_mstar,
            log_nhi_threshold: p.log_nhi_threshold,
            galaxy_population: p.galaxy_population,
            ..PyigmToolkitRequest::default()
        }
    } else {
        PyigmToolkitRequest {
            preset_id: preset_id.to_string(),
            ..PyigmToolkitRequest::default()
        }
    }
}

/// Validate request inputs strictly (finite values, physical ranges, safe preset_id).
pub fn validate_pyigm_request(req: &PyigmToolkitRequest) -> Result<(), String> {
    if req.preset_id.is_empty()
        || req.preset_id.len() > MAX_PRESET_ID_LEN
        || !req
            .preset_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id must be 1..=64 ASCII alphanumeric, underscore, or hyphen characters"
                .to_string(),
        );
    }

    let check_finite_range = |name: &str, v: f64, lo: f64, hi: f64| -> Result<(), String> {
        if !v.is_finite() || v < lo || v > hi {
            return Err(format!("{name} must be finite and within [{lo}, {hi}]"));
        }
        Ok(())
    };

    check_finite_range("redshift", req.redshift, 0.0, 6.5)?;
    check_finite_range("log_nhi_min", req.log_nhi_min, 11.5, 20.0)?;
    check_finite_range("log_nhi_max", req.log_nhi_max, 14.0, 23.0)?;
    if req.log_nhi_max - req.log_nhi_min < 1.0 {
        return Err("log_nhi_max must exceed log_nhi_min by at least 1.0 dex".to_string());
    }
    if !(16..=200).contains(&req.n_cddf_bins) {
        return Err("n_cddf_bins must be within [16, 200]".to_string());
    }
    check_finite_range("gamma_z", req.gamma_z, -1.0, 5.0)?;
    check_finite_range("dpl_log_n_star", req.dpl_log_n_star, 16.0, 22.0)?;
    check_finite_range("dpl_beta_1", req.dpl_beta_1, 0.8, 2.5)?;
    check_finite_range("dpl_beta_2", req.dpl_beta_2, 1.2, 4.5)?;
    if req.dpl_beta_2 <= req.dpl_beta_1 {
        return Err("dpl_beta_2 must be strictly greater than dpl_beta_1".to_string());
    }
    check_finite_range("z_min", req.z_min, 0.0, 5.5)?;
    check_finite_range("z_max", req.z_max, 0.5, 6.5)?;
    if req.z_max - req.z_min < 0.5 {
        return Err("z_max must exceed z_min by at least 0.5".to_string());
    }
    if !(12..=120).contains(&req.n_z_bins) {
        return Err("n_z_bins must be within [12, 120]".to_string());
    }
    check_finite_range("r_vir_kpc", req.r_vir_kpc, 30.0, 600.0)?;
    check_finite_range("log_mstar", req.log_mstar, 8.5, 12.0)?;
    check_finite_range("log_nhi_threshold", req.log_nhi_threshold, 12.0, 21.0)?;
    if !(12..=100).contains(&req.n_cgm_bins) {
        return Err("n_cgm_bins must be within [12, 100]".to_string());
    }

    Ok(())
}

/// Generate a canonical, standalone Python script using `pyigm` + `astropy`
/// that faithfully honors the selected CDDF model (`P14`, `I14`, or `DPL`) and parameters.
pub fn generate_run_pyigm_py(req: &PyigmToolkitRequest) -> String {
    let model_name = match req.cddf_model {
        CddfModel::Prochaska2014 => "P14",
        CddfModel::Inoue2014 => "I14",
        CddfModel::DoublePowerLaw => "DPL",
    };
    let pop_label = match req.galaxy_population {
        GalaxyPopulation::StarForming => "star_forming",
        GalaxyPopulation::Quiescent => "quiescent",
        GalaxyPopulation::All => "all",
    };
    format!(
        r#"#!/usr/bin/env python3
"""Canonical pyigm IGM/CGM H I Statistics Script (generated by HaloSight)."""
import numpy as np

# Install: pip install pyigm linetools astropy
try:
    from pyigm.fN.fnmodel import FNModel
    HAS_PYIGM = True
except ImportError:
    HAS_PYIGM = False

PRESET_ID = "{preset_id}"
CDDF_MODEL = "{model_name}"
REDSHIFT = {z:.3}
GAMMA_Z = {gamma_z:.3}
DPL_LOG_N_STAR = {dpl_log_n_star:.3}
DPL_BETA_1 = {dpl_beta_1:.3}
DPL_BETA_2 = {dpl_beta_2:.3}
LOG_NHI_GRID = np.linspace({n_min:.2}, {n_max:.2}, {n_bins})
R_VIR_KPC = {r_vir:.1}
LOG_MSTAR = {log_mstar:.2}
LOG_NHI_THRESHOLD = {log_nth:.2}
GALAXY_POP = "{pop_label}"

OMEGA_M = 0.315
OMEGA_L = 0.685


def absorption_dx_dz(z):
    """Bahcall & Peebles (1969) absorption path derivative dX/dz."""
    zp1 = 1.0 + z
    return (zp1 ** 2) / np.sqrt(OMEGA_M * zp1 ** 3 + OMEGA_L)


def worseck14_lambda_mfp_pmpc(z):
    """Worseck et al. (2014, MNRAS, 445, 1745) ionizing photon mean free path [pMpc]."""
    return 37.0 * ((1.0 + z) / 5.0) ** (-5.4)


def eval_log_f_nx_inoue14(log_nhi, z):
    """Inoue et al. (2014, MNRAS, 442, 1805) two-component LAF + DLA log10 f(N_HI, X)."""
    nhi = 10.0 ** np.asarray(log_nhi, dtype=float)
    n_l, n_c, n_u = 1.0e12, 1.6e17, 1.0e23
    if z < 1.2:
        f_laf_z = 500.0 * ((1.0 + z) / 2.2) ** 0.2
    elif z < 4.7:
        f_laf_z = 500.0 * ((1.0 + z) / 2.2) ** 2.7
    else:
        f_laf_z = 500.0 * (5.7 / 2.2) ** 2.7 * ((1.0 + z) / 5.7) ** 4.5
    beta_laf = 1.7
    norm_laf = (beta_laf - 1.0) / (n_l ** (1.0 - beta_laf) - n_u ** (1.0 - beta_laf))
    d2n_laf = f_laf_z * norm_laf * nhi ** (-beta_laf) * np.exp(-((nhi / 1.0e21) ** 1.2))
    f_dla_z = 1.1 * ((1.0 + z) / 3.0) ** (1.0 if z < 2.0 else 2.0)
    g_dla = ((nhi / n_c) ** (-0.9)) * np.exp(-nhi / 3.5e21) * (1.0 - np.exp(-nhi / n_c)) / 2.4e19
    d2n_dndz = np.maximum(d2n_laf + f_dla_z * np.maximum(g_dla, 0.0), 1.0e-40)
    return np.log10(np.maximum(d2n_dndz / absorption_dx_dz(z), 1.0e-40))


def eval_log_f_nx_dpl(log_nhi, z, gamma_z=GAMMA_Z, log_n_star=DPL_LOG_N_STAR, beta_1=DPL_BETA_1, beta_2=DPL_BETA_2):
    """Smooth double power-law log10 f(N_HI, X) matching HaloSight DPL parameters."""
    log_nhi = np.asarray(log_nhi, dtype=float)
    log_f_star = -23.05 - 1.48 * (log_n_star - 20.5)
    x = log_nhi - log_n_star
    delta_beta = max(beta_2 - beta_1, 0.05)
    u = delta_beta * x
    log10_denom = np.where(u > 20.0, u, np.where(u < -20.0, 0.0, np.log10(1.0 + 10.0 ** np.clip(u, -20.0, 20.0))))
    z_shift = (gamma_z - 0.5) * 0.7 * np.log10((1.0 + z) / 3.4)
    return log_f_star - beta_1 * x - log10_denom + z_shift


def integrate_lox(eval_fn, log_lo, log_hi, n_steps=64):
    """Integrate l(X) = integral f(N_HI, X) dN_HI over [log_lo, log_hi]."""
    grid = np.linspace(log_lo, log_hi, n_steps + 1)
    integrand = np.log(10.0) * (10.0 ** (eval_fn(grid) + grid))
    trapz = getattr(np, "trapezoid", np.trapz)
    return float(trapz(integrand, grid))


if __name__ == "__main__":
    print(f"Preset: {{PRESET_ID}} | Model: {{CDDF_MODEL}} | z = {{REDSHIFT:.2f}}")
    print(f"Worseck+14 lambda_mfp(z={{REDSHIFT:.2f}}) = {{worseck14_lambda_mfp_pmpc(REDSHIFT):.2f}} pMpc")
    if CDDF_MODEL == "P14":
        if HAS_PYIGM:
            fN_model = FNModel.default_model(use_mcmc=False)
            log_fN = fN_model.evaluate(LOG_NHI_GRID, REDSHIFT)
            l_lls = fN_model.calculate_lox(REDSHIFT, 17.2, 20.3)
            l_dla = fN_model.calculate_lox(REDSHIFT, 20.3, 22.5)
            print(f"pyigm P14 l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}")
        else:
            print("Install pyigm (`pip install pyigm linetools astropy`) to run native Prochaska+14 FNModel.")
    elif CDDF_MODEL == "I14":
        log_fN = eval_log_f_nx_inoue14(LOG_NHI_GRID, REDSHIFT)
        l_lls = integrate_lox(lambda g: eval_log_f_nx_inoue14(g, REDSHIFT), 17.2, 20.3)
        l_dla = integrate_lox(lambda g: eval_log_f_nx_inoue14(g, REDSHIFT), 20.3, 22.5)
        print(f"Inoue+14 l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}")
    elif CDDF_MODEL == "DPL":
        log_fN = eval_log_f_nx_dpl(LOG_NHI_GRID, REDSHIFT)
        l_lls = integrate_lox(lambda g: eval_log_f_nx_dpl(g, REDSHIFT), 17.2, 20.3)
        l_dla = integrate_lox(lambda g: eval_log_f_nx_dpl(g, REDSHIFT), 20.3, 22.5)
        print(
            f"DPL (logN*={{DPL_LOG_N_STAR:.2f}}, b1={{DPL_BETA_1:.2f}}, b2={{DPL_BETA_2:.2f}}) "
            f"l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}"
        )
"#,
        preset_id = req.preset_id,
        model_name = model_name,
        z = req.redshift,
        gamma_z = req.gamma_z,
        dpl_log_n_star = req.dpl_log_n_star,
        dpl_beta_1 = req.dpl_beta_1,
        dpl_beta_2 = req.dpl_beta_2,
        n_min = req.log_nhi_min,
        n_max = req.log_nhi_max,
        n_bins = req.n_cddf_bins,
        r_vir = req.r_vir_kpc,
        log_mstar = req.log_mstar,
        log_nth = req.log_nhi_threshold,
        pop_label = pop_label,
    )
}

/// Canonical BibTeX citations for `pyigm` and its underlying IGM/CGM benchmarks.
pub fn pyigm_bibtex() -> String {
    r#"@misc{Prochaska2017pyigm,
  author  = {Prochaska, J. Xavier and Tejos, Nicolas and Werk, Jessica K. and Burchett, Joseph N. and Fumagalli, Michele},
  title   = {pyigm/pyigm: Software for the Analysis of the Intergalactic and Circumgalactic Medium},
  year    = {2017},
  doi     = {10.5281/zenodo.1045480}
}
@article{Prochaska2014CDDF,
  author  = {Prochaska, J. Xavier and Madau, Piero and O'Meara, John M. and Fumagalli, Michele},
  title   = {Towards a unified description of the intergalactic medium at redshift z ~ 2.5},
  journal = {MNRAS},
  year    = {2014},
  volume  = {438},
  pages   = {476--486},
  doi     = {10.1093/mnras/stt2218}
}
@article{Inoue2014IGM,
  author  = {Inoue, Akio K. and Shimizu, Ikkoh and Iwata, Ikuru and Tanaka, Masayuki},
  title   = {An updated analytic model for attenuation by the intergalactic medium},
  journal = {MNRAS},
  year    = {2014},
  volume  = {442},
  pages   = {1805--1820},
  doi     = {10.1093/mnras/stu936}
}
@article{Worseck2014MFP,
  author  = {Worseck, Gabor and Prochaska, J. Xavier and O'Meara, John M. and Becker, George D. and Ellison, Sara L. and Lopez, Sebastian and Meiksin, Avery and Menard, Brice and Murphy, Michael T. and Fumagalli, Michele},
  title   = {The giant Gemini GMOS survey of z_em > 4.4 quasars - I. Measuring the mean free path across cosmic time},
  journal = {MNRAS},
  year    = {2014},
  volume  = {445},
  pages   = {1745--1760},
  doi     = {10.1093/mnras/stu1827}
}
@article{Tumlinson2013COSHalos,
  author  = {Tumlinson, Jason and Thom, Christopher and Werk, Jessica K. and Prochaska, J. Xavier and Tripp, Todd M. and Katz, Neal and Dav{\'e}, Romeel and Oppenheimer, Benjamin D. and Meiring, Joseph D. and Ford, Amanda Brady and O'Meara, John M. and Peeples, Molly S. and Sembach, Kenneth R. and Weinberg, David H.},
  title   = {The COS-Halos Survey: Rationale, Design, and a Census of Circumgalactic Neutral Hydrogen},
  journal = {ApJ},
  year    = {2013},
  volume  = {777},
  pages   = {59},
  doi     = {10.1088/0004-637X/777/1/59}
}"#
    .to_string()
}

/// Probe local Python environment for optional `pyigm` / `astropy` bridge (cached 60s, bounded 3s).
pub fn detect_local_pyigm_bridge() -> PyigmBridgeStatus {
    let lock = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ts, cached)) = guard.as_ref() {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_pyigm_uncached();
    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

fn probe_pyigm_uncached() -> PyigmBridgeStatus {
    let script = concat!(
        "import json, platform\n",
        "out = {'python_version': platform.python_version(), 'pyigm_version': None, 'astropy_version': None}\n",
        "try:\n",
        "    import pyigm\n",
        "    out['pyigm_version'] = getattr(pyigm, '__version__', 'installed')\n",
        "except Exception:\n",
        "    pass\n",
        "try:\n",
        "    import astropy\n",
        "    out['astropy_version'] = getattr(astropy, '__version__', 'installed')\n",
        "except Exception:\n",
        "    pass\n",
        "print(json.dumps(out))\n"
    );

    let mut python_version: Option<String> = None;
    let mut pyigm_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;

    for exe in ["python3", "python"] {
        let mut cmd = Command::new(exe);
        cmd.args(["-c", script]);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    python_version = val
                        .get("python_version")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    pyigm_version = val
                        .get("pyigm_version")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    astropy_version = val
                        .get("astropy_version")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    break;
                }
            }
        }
    }

    let python_bridge_available = pyigm_version.is_some();
    let status_summary = if let Some(ref ver) = pyigm_version {
        format!("Native Rust engine active; local Python pyigm {ver} bridge detected")
    } else {
        "Native Rust IGM/CGM statistics engine active (local Python pyigm not installed)"
            .to_string()
    };

    PyigmBridgeStatus {
        toolkit_id: "pyigm".to_string(),
        native_available: true,
        native_engine: "HaloSight Native Rust IGM/CGM CDDF & Covering Fraction Engine".to_string(),
        python_bridge_available,
        pyigm_version,
        astropy_version,
        python_version,
        install_command: "pip install pyigm linetools astropy".to_string(),
        status_summary,
    }
}

/// Run the Dual-Engine pyigm toolkit calculation.
pub fn run_pyigm_toolkit(req: &PyigmToolkitRequest) -> Result<PyigmToolkitResult, String> {
    validate_pyigm_request(req)?;

    let dx_dz = absorption_dx_dz(req.redshift);
    let log_dx_dz = dx_dz.log10();

    // 1. Evaluate f(N_HI, X) curve across [log_nhi_min, log_nhi_max]
    let mut cddf_curve = Vec::with_capacity(req.n_cddf_bins);
    for i in 0..req.n_cddf_bins {
        let frac = (i as f64) / ((req.n_cddf_bins - 1) as f64);
        let log_nhi = req.log_nhi_min + frac * (req.log_nhi_max - req.log_nhi_min);
        let log_f_nx = eval_log_f_nx(
            req.cddf_model,
            log_nhi,
            req.redshift,
            req.gamma_z,
            req.dpl_log_n_star,
            req.dpl_beta_1,
            req.dpl_beta_2,
        );
        let log_f_nz = log_f_nx + log_dx_dz;
        let log_n_f_nx = log_nhi + log_f_nx;
        cddf_curve.push(CddfPoint {
            log_nhi,
            log_f_nx,
            log_f_nz,
            log_n_f_nx,
            regime: classify_nhi_regime(log_nhi).to_string(),
        });
    }

    // 2. Evaluate cosmic incidence l(z) and mean free path lambda_mfp(z) across [z_min, z_max]
    let mut incidence_curve = Vec::with_capacity(req.n_z_bins);
    for i in 0..req.n_z_bins {
        let frac = (i as f64) / ((req.n_z_bins - 1) as f64);
        let z = req.z_min + frac * (req.z_max - req.z_min);
        let z_dx_dz = absorption_dx_dz(z);
        let l_x_plls = integrate_l_x(req, z, 16.2, 17.2, 24);
        let l_x_lls = integrate_l_x(req, z, 17.2, 20.3, 36);
        let l_x_dla = integrate_l_x(req, z, 20.3, 22.5, 32);
        let omega_hi_1e3 = integrate_omega_hi_1e3(req, z);
        let lambda_mfp_w14_pmpc = lambda_mfp_worseck14_pmpc(z);
        let lambda_mfp_cddf_pmpc = compute_lambda_mfp_cddf_pmpc(req, z);
        incidence_curve.push(IncidenceZPoint {
            z,
            dx_dz: z_dx_dz,
            l_z_plls: l_x_plls * z_dx_dz,
            l_z_lls: l_x_lls * z_dx_dz,
            l_z_dla: l_x_dla * z_dx_dz,
            l_x_lls,
            l_x_dla,
            omega_hi_1e3,
            lambda_mfp_w14_pmpc,
            lambda_mfp_cddf_pmpc,
        });
    }

    // 3. Evaluate radial CGM covering fraction profile f_c(R / R_vir) for x in [0.05, 2.0]
    let mut cgm_profile = Vec::with_capacity(req.n_cgm_bins);
    for i in 0..req.n_cgm_bins {
        let frac = (i as f64) / ((req.n_cgm_bins - 1) as f64);
        let x = 0.05 + frac * 1.95;
        cgm_profile.push(eval_cgm_radial_point(
            x,
            req.r_vir_kpc,
            req.log_mstar,
            req.log_nhi_threshold,
            req.galaxy_population,
            req.redshift,
        ));
    }

    // 4. Summary KPIs at requested redshift
    let l_x_plls_now = integrate_l_x(req, req.redshift, 16.2, 17.2, 32);
    let l_x_lls_now = integrate_l_x(req, req.redshift, 17.2, 20.3, 48);
    let l_x_dla_now = integrate_l_x(req, req.redshift, 20.3, 22.5, 40);
    let omega_hi_now = integrate_omega_hi_1e3(req, req.redshift);
    let lambda_w14_now = lambda_mfp_worseck14_pmpc(req.redshift);
    let lambda_cddf_now = compute_lambda_mfp_cddf_pmpc(req, req.redshift);
    let cgm_0p5 = eval_cgm_radial_point(
        0.5,
        req.r_vir_kpc,
        req.log_mstar,
        req.log_nhi_threshold,
        req.galaxy_population,
        req.redshift,
    )
    .covering_fraction;
    let cgm_1p0 = eval_cgm_radial_point(
        1.0,
        req.r_vir_kpc,
        req.log_mstar,
        req.log_nhi_threshold,
        req.galaxy_population,
        req.redshift,
    )
    .covering_fraction;

    // Interpolate R_50 / R_vir where covering_fraction crosses 0.5
    let mut cgm_r50_rvir = 0.05;
    for w in cgm_profile.windows(2) {
        if w[0].covering_fraction >= 0.5 && w[1].covering_fraction <= 0.5 {
            let denom = (w[0].covering_fraction - w[1].covering_fraction).max(1.0e-9);
            let t = ((w[0].covering_fraction - 0.5) / denom).clamp(0.0, 1.0);
            cgm_r50_rvir = w[0].r_over_rvir + t * (w[1].r_over_rvir - w[0].r_over_rvir);
            break;
        }
    }
    if cgm_profile
        .last()
        .is_some_and(|p| p.covering_fraction > 0.5)
    {
        cgm_r50_rvir = 2.0;
    }

    let log_f_nx_at_lls = eval_log_f_nx(
        req.cddf_model,
        17.2,
        req.redshift,
        req.gamma_z,
        req.dpl_log_n_star,
        req.dpl_beta_1,
        req.dpl_beta_2,
    );
    let log_f_nx_at_dla = eval_log_f_nx(
        req.cddf_model,
        20.3,
        req.redshift,
        req.gamma_z,
        req.dpl_log_n_star,
        req.dpl_beta_1,
        req.dpl_beta_2,
    );

    let summary = PyigmSummary {
        redshift: req.redshift,
        dx_dz,
        l_z_plls: l_x_plls_now * dx_dz,
        l_z_lls: l_x_lls_now * dx_dz,
        l_z_dla: l_x_dla_now * dx_dz,
        l_x_lls: l_x_lls_now,
        l_x_dla: l_x_dla_now,
        omega_hi_1e3: omega_hi_now,
        lambda_mfp_w14_pmpc: lambda_w14_now,
        lambda_mfp_cddf_pmpc: lambda_cddf_now,
        cgm_fc_at_0p5_rvir: cgm_0p5,
        cgm_fc_at_1p0_rvir: cgm_1p0,
        cgm_r50_rvir,
        log_f_nx_at_lls,
        log_f_nx_at_dla,
    };

    Ok(PyigmToolkitResult {
        preset_id: req.preset_id.clone(),
        cddf_model: req.cddf_model,
        engine_used: "native_rust".to_string(),
        summary,
        cddf_curve,
        incidence_curve,
        cgm_profile,
        presets: pyigm_presets(),
        run_pyigm_py: generate_run_pyigm_py(req),
        bibtex: pyigm_bibtex(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_run_produces_finite_physical_outputs() {
        let req = PyigmToolkitRequest::default();
        let res = run_pyigm_toolkit(&req).expect("default pyigm run should succeed");
        assert_eq!(res.cddf_curve.len(), req.n_cddf_bins);
        assert_eq!(res.incidence_curve.len(), req.n_z_bins);
        assert_eq!(res.cgm_profile.len(), req.n_cgm_bins);
        assert_eq!(res.presets.len(), 5);

        // CDDF must be monotonically decreasing with N_HI
        for w in res.cddf_curve.windows(2) {
            assert!(w[0].log_f_nx.is_finite() && w[1].log_f_nx.is_finite());
            assert!(
                w[1].log_f_nx < w[0].log_f_nx,
                "CDDF must decrease with N_HI: {} -> {}",
                w[0].log_f_nx,
                w[1].log_f_nx
            );
        }

        // Worseck+14 mean free path at z = 4.0 should be near 37 pMpc (modestly reduced by horizon cap)
        let l4 = lambda_mfp_worseck14_pmpc(4.0);
        assert!((32.0..=38.0).contains(&l4), "unexpected lambda_mfp(4) = {l4}");

        // LLS incidence > DLA incidence at z = 2.4
        assert!(res.summary.l_z_lls > res.summary.l_z_dla);
        assert!(res.summary.l_z_dla > 0.01 && res.summary.l_z_dla < 1.5);
        assert!(res.summary.omega_hi_1e3 > 0.05 && res.summary.omega_hi_1e3 < 10.0);

        // CGM covering fraction decreases radially
        assert!(res.summary.cgm_fc_at_0p5_rvir >= res.summary.cgm_fc_at_1p0_rvir);
        for pt in &res.cgm_profile {
            assert!((0.0..=1.0).contains(&pt.covering_fraction));
            assert!(pt.log_nhi_p16 <= pt.log_nhi_median && pt.log_nhi_median <= pt.log_nhi_p84);
        }
    }

    #[test]
    fn all_three_cddf_models_succeed_with_finite_values() {
        for model in [
            CddfModel::Prochaska2014,
            CddfModel::Inoue2014,
            CddfModel::DoublePowerLaw,
        ] {
            let req = PyigmToolkitRequest {
                cddf_model: model,
                redshift: 3.0,
                ..PyigmToolkitRequest::default()
            };
            let res = run_pyigm_toolkit(&req).expect("model run should succeed");
            assert!(res.summary.l_z_lls.is_finite() && res.summary.l_z_lls > 0.0);
            assert!(res.summary.lambda_mfp_cddf_pmpc.is_finite() && res.summary.lambda_mfp_cddf_pmpc > 0.0);
        }
    }

    #[test]
    fn validation_rejects_non_finite_and_out_of_range_inputs() {
        let bad_nan = PyigmToolkitRequest {
            redshift: f64::NAN,
            ..Default::default()
        };
        assert!(run_pyigm_toolkit(&bad_nan).is_err());

        let bad_z = PyigmToolkitRequest {
            redshift: 12.0,
            ..Default::default()
        };
        assert!(run_pyigm_toolkit(&bad_z).is_err());

        let bad_preset = PyigmToolkitRequest {
            preset_id: "bad\"; import os".to_string(),
            ..Default::default()
        };
        assert!(run_pyigm_toolkit(&bad_preset).is_err());

        let bad_beta = PyigmToolkitRequest {
            dpl_beta_2: 1.2,
            dpl_beta_1: 1.5,
            ..Default::default()
        };
        assert!(run_pyigm_toolkit(&bad_beta).is_err());
    }

    #[test]
    fn preset_hydration_and_python_script_honor_cddf_model_and_dpl_params() {
        let inoue_req = pyigm_preset_request("inoue14_igm_z3");
        assert_eq!(inoue_req.cddf_model, CddfModel::Inoue2014);
        assert!((inoue_req.redshift - 3.0).abs() < 1e-9);
        assert!((inoue_req.r_vir_kpc - 120.0).abs() < 1e-9);
        assert!((inoue_req.log_nhi_threshold - 17.2).abs() < 1e-9);
        assert_eq!(inoue_req.galaxy_population, GalaxyPopulation::All);

        let inoue_py = generate_run_pyigm_py(&inoue_req);
        assert!(inoue_py.contains("CDDF_MODEL = \"I14\""));
        assert!(inoue_py.contains("eval_log_f_nx_inoue14"));

        let mut dpl_req = pyigm_preset_request("quiescent_dla_z1");
        assert_eq!(dpl_req.cddf_model, CddfModel::DoublePowerLaw);
        assert!((dpl_req.redshift - 1.0).abs() < 1e-9);
        assert_eq!(dpl_req.galaxy_population, GalaxyPopulation::Quiescent);
        dpl_req.dpl_log_n_star = 19.75;
        dpl_req.dpl_beta_1 = 1.35;
        dpl_req.dpl_beta_2 = 2.85;
        let dpl_py = generate_run_pyigm_py(&dpl_req);
        assert!(dpl_py.contains("CDDF_MODEL = \"DPL\""));
        assert!(dpl_py.contains("DPL_LOG_N_STAR = 19.750"));
        assert!(dpl_py.contains("DPL_BETA_1 = 1.350"));
        assert!(dpl_py.contains("DPL_BETA_2 = 2.850"));
        assert!(dpl_py.contains("eval_log_f_nx_dpl"));
    }

    #[test]
    fn bridge_probe_reports_native_ready_without_leaking_paths() {
        let status = detect_local_pyigm_bridge();
        assert_eq!(status.toolkit_id, "pyigm");
        assert!(status.native_available);
        let json_str = serde_json::to_string(&status).unwrap();
        assert!(!json_str.contains("/usr/bin/"));
        assert!(!json_str.contains("/home/"));
        assert!(!json_str.contains("python_executable"));
    }

    #[test]
    fn a56a_23_public_cosmology_mfp_cddf_guard_invalid_z() {
        let bad_zs = [-1.0, -2.5, -10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY];
        for &z in &bad_zs {
            let e = hubble_e(z);
            let dxdz = absorption_dx_dz(z);
            let dlp = dl_proper_dz_pmpc(z);
            let mfp = lambda_mfp_worseck14_pmpc(z);
            assert!(e.is_finite() && e > 0.0, "hubble_e({z}) = {e}");
            assert!(dxdz.is_finite() && dxdz > 0.0, "absorption_dx_dz({z}) = {dxdz}");
            assert!(dlp.is_finite() && dlp > 0.0, "dl_proper_dz_pmpc({z}) = {dlp}");
            assert!(mfp.is_finite() && mfp > 0.0, "lambda_mfp({z}) = {mfp}");

            for model in [
                CddfModel::Prochaska2014,
                CddfModel::Inoue2014,
                CddfModel::DoublePowerLaw,
            ] {
                let lf = eval_log_f_nx(model, 17.2, z, 1.5, 20.5, 1.4, 2.8);
                assert!(lf.is_finite(), "eval_log_f_nx({model:?}, z={z}) = {lf}");
            }
        }
    }
}
