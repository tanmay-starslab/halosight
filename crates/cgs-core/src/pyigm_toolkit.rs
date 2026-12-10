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
/// ln(10).
const LN_10: f64 = std::f64::consts::LN_10;
/// Hubble distance c / H_0 in Mpc.
const D_H_MPC: f64 = C_KMS / H0_KMS_MPC;
/// Prefactor for Omega_HI * 10^3 = (H_0 * m_p / (c * rho_crit,0)) * 10^3.
const OMEGA_HI_PREFACTOR_1E3: f64 =
    (((H0_KMS_MPC * 1.0e5) / MPC_TO_CM) * M_PROTON_G / ((C_KMS * 1.0e5) * RHO_CRIT_0_G_CM3))
        * 1.0e3;
const INOUE_N_C: f64 = 1.6e17;
const INV_INOUE_N_C: f64 = 1.0 / INOUE_N_C;
const INV_INOUE_1E21: f64 = 1.0e-21;
const INV_INOUE_3P5E21: f64 = 1.0 / 3.5e21;
/// Effective DLA kernel normalization calibrated so `Inoue2014` DLA Lyman-continuum
/// `dtau_LC/dz` matches Inoue et al. (2014) Eqs. 25-29 (`msaexp_toolkit::inoue14_igm_transmission`)
/// to <0.5% across all redshifts (exact `g_dla_raw` integral is `2.6127e18`, scaled by the
/// Lyman-continuum opacity fraction ratio `0.9613 / 0.6723 = 1.430`).
const INV_INOUE_DLA_NORM: f64 = 1.0 / 3.735_35e18;
const INV_3P4: f64 = 1.0 / 3.4;

/// Anchored knots `(log N_HI, log10 f(N_HI, X))` calibrated to Prochaska+14 Table 3 / Fig. 12
/// at `z ~ 2.4` (`Omega_HI ~ 0.87e-3`, `l(X)_LLS ~ 0.53`, `l(X)_DLA ~ 0.061`, `lambda_mfp(z=4) ~ 33 pMpc`).
const PROCHASKA_KNOTS: [(f64, f64); 8] = [
    (12.0, -10.05),
    (14.5, -13.95),
    (16.2, -16.70),
    (17.2, -18.30),
    (19.0, -20.10),
    (20.3, -21.55),
    (21.5, -23.80),
    (22.5, -27.00),
];

/// Precomputed linear slopes between consecutive `PROCHASKA_KNOTS`.
const PROCHASKA_SLOPES: [f64; 7] = [
    (PROCHASKA_KNOTS[1].1 - PROCHASKA_KNOTS[0].1) / (PROCHASKA_KNOTS[1].0 - PROCHASKA_KNOTS[0].0),
    (PROCHASKA_KNOTS[2].1 - PROCHASKA_KNOTS[1].1) / (PROCHASKA_KNOTS[2].0 - PROCHASKA_KNOTS[1].0),
    (PROCHASKA_KNOTS[3].1 - PROCHASKA_KNOTS[2].1) / (PROCHASKA_KNOTS[3].0 - PROCHASKA_KNOTS[2].0),
    (PROCHASKA_KNOTS[4].1 - PROCHASKA_KNOTS[3].1) / (PROCHASKA_KNOTS[4].0 - PROCHASKA_KNOTS[3].0),
    (PROCHASKA_KNOTS[5].1 - PROCHASKA_KNOTS[4].1) / (PROCHASKA_KNOTS[5].0 - PROCHASKA_KNOTS[4].0),
    (PROCHASKA_KNOTS[6].1 - PROCHASKA_KNOTS[5].1) / (PROCHASKA_KNOTS[6].0 - PROCHASKA_KNOTS[5].0),
    (PROCHASKA_KNOTS[7].1 - PROCHASKA_KNOTS[6].1) / (PROCHASKA_KNOTS[7].0 - PROCHASKA_KNOTS[6].0),
];

static INOUE_NORM_LAF: OnceLock<f64> = OnceLock::new();
static INOUE_HIGH_Z_PREFACTOR: OnceLock<f64> = OnceLock::new();

#[inline]
fn inoue_norm_laf() -> f64 {
    *INOUE_NORM_LAF.get_or_init(|| {
        let beta_laf = 1.7_f64;
        (beta_laf - 1.0) / (1.0e12_f64.powf(1.0 - beta_laf) - 1.0e23_f64.powf(1.0 - beta_laf))
    })
}

#[inline]
fn inoue_high_z_prefactor() -> f64 {
    *INOUE_HIGH_Z_PREFACTOR.get_or_init(|| 500.0 * (5.7 / 2.2_f64).powf(2.7))
}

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
            dpl_beta_1: 1.25,
            dpl_beta_2: 2.65,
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
    D_H_MPC / ((1.0 + z_safe) * hubble_e(z_safe))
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

/// Precomputed per-redshift CDDF & cosmology context hoisted across all N_HI integrals.
struct CddfZContext {
    model: CddfModel,
    dx_dz: f64,
    inv_dx_dz: f64,
    dl_dz: f64,
    horizon_pmpc: f64,
    // Prochaska+14 invariants
    gamma_minus_half: f64,
    log10_zp1_over_3p4: f64,
    // Inoue+14 invariants
    f_laf_z_norm: f64,
    f_dla_z_scaled: f64,
    // Double Power-Law invariants
    dpl_log_n_star: f64,
    dpl_beta_1: f64,
    dpl_delta_beta: f64,
    dpl_base_shift: f64,
    dpl_z_shift: f64,
}

impl CddfZContext {
    fn new(
        model: CddfModel,
        z: f64,
        gamma_z: f64,
        dpl_log_n_star: f64,
        dpl_beta_1: f64,
        dpl_beta_2: f64,
    ) -> Self {
        let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
        let zp1 = 1.0 + z_safe;
        let e_z = (OMEGA_M * zp1 * zp1 * zp1 + OMEGA_L).sqrt();
        let dx_dz = (zp1 * zp1) / e_z;
        let inv_dx_dz = 1.0 / dx_dz;
        let horizon_pmpc = D_H_MPC / e_z;
        let dl_dz = horizon_pmpc / zp1;
        let log10_zp1_over_3p4 = (zp1 * INV_3P4).log10();

        // Note: Inoue2014 uses the fixed literature redshift-evolution power laws
        // from Inoue et al. (2014, MNRAS, 442, 1805, Table 1) and does not scale with `gamma_z`.
        let (f_laf_z_norm, f_dla_z_scaled) = if model == CddfModel::Inoue2014 {
            let f_laf_z = if z_safe < 1.2 {
                500.0 * (zp1 / 2.2).powf(0.2)
            } else if z_safe < 4.7 {
                500.0 * (zp1 / 2.2).powf(2.7)
            } else {
                inoue_high_z_prefactor() * (zp1 / 5.7).powf(4.5)
            };
            let u_dla = zp1 / 3.0;
            let f_dla_z = if z_safe < 2.0 {
                1.1 * u_dla
            } else {
                1.1 * u_dla * u_dla
            };
            (f_laf_z * inoue_norm_laf(), f_dla_z * INV_INOUE_DLA_NORM)
        } else {
            (0.0, 0.0)
        };

        let dpl_log_f_star = -21.70 - 1.25 * (dpl_log_n_star - 20.5);
        let dpl_delta_beta = (dpl_beta_2 - dpl_beta_1).max(0.05);
        let dpl_z_shift = (gamma_z - 0.5) * 0.7 * log10_zp1_over_3p4;

        Self {
            model,
            dx_dz,
            inv_dx_dz,
            dl_dz,
            horizon_pmpc,
            gamma_minus_half: gamma_z - 0.5,
            log10_zp1_over_3p4,
            f_laf_z_norm,
            f_dla_z_scaled,
            dpl_log_n_star,
            dpl_beta_1,
            dpl_delta_beta,
            dpl_base_shift: dpl_log_f_star + dpl_z_shift,
            dpl_z_shift,
        }
    }

    #[inline]
    fn eval_prochaska14_log_f_nx(&self, log_nhi: f64) -> f64 {
        let base_log_f = if log_nhi <= PROCHASKA_KNOTS[0].0 {
            PROCHASKA_KNOTS[0].1 + PROCHASKA_SLOPES[0] * (log_nhi - PROCHASKA_KNOTS[0].0)
        } else if log_nhi >= PROCHASKA_KNOTS[7].0 {
            PROCHASKA_KNOTS[7].1 + PROCHASKA_SLOPES[6] * (log_nhi - PROCHASKA_KNOTS[7].0)
        } else {
            let mut idx = 0usize;
            while idx < 6 && log_nhi > PROCHASKA_KNOTS[idx + 1].0 {
                idx += 1;
            }
            PROCHASKA_KNOTS[idx].1 + PROCHASKA_SLOPES[idx] * (log_nhi - PROCHASKA_KNOTS[idx].0)
        };
        let dla_weight = 1.0 / (1.0 + (-2.0 * (log_nhi - 20.0)).exp());
        let eff_gamma_x = self.gamma_minus_half * (1.0 - 0.65 * dla_weight);
        base_log_f + eff_gamma_x * self.log10_zp1_over_3p4
    }

    #[inline]
    fn eval_inoue14_f_nx_from_nhi(&self, nhi: f64) -> f64 {
        let g_laf_scaled =
            self.f_laf_z_norm * nhi.powf(-1.7) * (-(nhi * INV_INOUE_1E21).powf(1.2)).exp();
        let x_c = nhi * INV_INOUE_N_C;
        let g_dla_raw = x_c.powf(-0.9) * (-(nhi * INV_INOUE_3P5E21)).exp() * (1.0 - (-x_c).exp());
        let d2n_dndz = (g_laf_scaled + self.f_dla_z_scaled * g_dla_raw.max(0.0)).max(1.0e-40);
        (d2n_dndz * self.inv_dx_dz).max(1.0e-40)
    }

    #[inline]
    fn eval_dpl_log_f_nx(&self, log_nhi: f64) -> f64 {
        let x = log_nhi - self.dpl_log_n_star;
        let u = self.dpl_delta_beta * x;
        let log10_denom = if u > 20.0 {
            u
        } else if u < -20.0 {
            0.0
        } else {
            (1.0 + (LN_10 * u).exp()).log10()
        };
        self.dpl_base_shift - self.dpl_beta_1 * x - log10_denom
    }

    #[inline]
    fn eval_log_f_nx(&self, log_nhi: f64) -> f64 {
        match self.model {
            CddfModel::Prochaska2014 => self.eval_prochaska14_log_f_nx(log_nhi),
            CddfModel::Inoue2014 => {
                let nhi = (LN_10 * log_nhi).exp();
                self.eval_inoue14_f_nx_from_nhi(nhi).log10()
            }
            CddfModel::DoublePowerLaw => self.eval_dpl_log_f_nx(log_nhi),
        }
    }

    #[inline]
    fn lambda_mfp_worseck14_pmpc(&self, z_safe: f64) -> f64 {
        let raw = 37.0 * ((1.0 + z_safe) * 0.2).powf(-5.4);
        if !raw.is_finite() || raw <= 0.0 {
            return self.horizon_pmpc;
        }
        let combined = (raw * self.horizon_pmpc) / (raw + self.horizon_pmpc);
        if combined.is_finite() {
            combined
        } else {
            self.horizon_pmpc
        }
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
    let ctx = CddfZContext::new(model, z, gamma_z, dpl_log_n_star, dpl_beta_1, dpl_beta_2);
    ctx.eval_log_f_nx(log_nhi)
}

/// Worseck et al. (2014, MNRAS, 445, 1745, Eq. 7) mean free path of ionizing photons
/// in proper Mpc: `lambda_mfp(z) = 37 * ((1+z) / 5)^(-5.4)` (smoothly capped at low `z`
/// where horizon/recombination limits apply so values stay finite and physically sensible).
pub fn lambda_mfp_worseck14_pmpc(z: f64) -> f64 {
    let z_safe = if z.is_finite() { z.max(-0.999_999) } else { 0.0 };
    // Smooth harmonic cap against the Hubble horizon c / H(z)
    let horizon_pmpc = D_H_MPC / hubble_e(z_safe);
    let raw = 37.0 * ((1.0 + z_safe) * 0.2).powf(-5.4);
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

/// Precomputed redshift-independent quadrature node for fixed `log10(N_HI)` grids.
#[derive(Clone, Copy)]
struct CddfQuadNode {
    log_n: f64,
    w_scale: f64,
    w_nhi: f64,
    w_nhi2: f64,
    w_ll: f64,
    w_nhi_ll: f64,
    p14_base_log_f: f64,
    p14_gamma_factor: f64,
    i14_g_laf_base: f64,
    i14_g_dla_raw: f64,
}

impl CddfQuadNode {
    fn build_grid(log_lo: f64, log_hi: f64, steps: usize) -> Vec<Self> {
        let dn = (log_hi - log_lo) / (steps as f64);
        let ln10_dn = LN_10 * dn;
        let mut nodes = Vec::with_capacity(steps + 1);
        for i in 0..=steps {
            let log_n = log_lo + dn * (i as f64);
            let nhi = (LN_10 * log_n).exp();
            let w = if i == 0 || i == steps { 0.5 } else { 1.0 };

            // Prochaska+14 z-independent base & DLA evolution weight
            let p14_base_log_f = if log_n <= PROCHASKA_KNOTS[0].0 {
                PROCHASKA_KNOTS[0].1 + PROCHASKA_SLOPES[0] * (log_n - PROCHASKA_KNOTS[0].0)
            } else if log_n >= PROCHASKA_KNOTS[7].0 {
                PROCHASKA_KNOTS[7].1 + PROCHASKA_SLOPES[6] * (log_n - PROCHASKA_KNOTS[7].0)
            } else {
                let mut idx = 0usize;
                while idx < 6 && log_n > PROCHASKA_KNOTS[idx + 1].0 {
                    idx += 1;
                }
                PROCHASKA_KNOTS[idx].1 + PROCHASKA_SLOPES[idx] * (log_n - PROCHASKA_KNOTS[idx].0)
            };
            let dla_weight = 1.0 / (1.0 + (-2.0 * (log_n - 20.0)).exp());
            let p14_gamma_factor = 1.0 - 0.65 * dla_weight;

            // Inoue+14 z-independent LAF and DLA N_HI kernels
            let i14_g_laf_base = nhi.powf(-1.7) * (-(nhi * INV_INOUE_1E21).powf(1.2)).exp();
            let x_c = nhi * INV_INOUE_N_C;
            let i14_g_dla_raw =
                (x_c.powf(-0.9) * (-(nhi * INV_INOUE_3P5E21)).exp() * (1.0 - (-x_c).exp()))
                    .max(0.0);

            // Lyman-limit opacity factor (1 - exp(-N_HI * sigma_LL))
            let tau = nhi * SIGMA_LL_CM2;
            let ll_absorp = if tau > 50.0 { 1.0 } else { 1.0 - (-tau).exp() };
            let w_scale = w * ln10_dn;
            let w_nhi = w_scale * nhi;

            nodes.push(Self {
                log_n,
                w_scale,
                w_nhi,
                w_nhi2: w_nhi * nhi,
                w_ll: w_scale * ll_absorp,
                w_nhi_ll: w_nhi * ll_absorp,
                p14_base_log_f,
                p14_gamma_factor,
                i14_g_laf_base,
                i14_g_dla_raw,
            });
        }
        nodes
    }
}

struct PyigmFixedGrids {
    plls_24: Vec<CddfQuadNode>,
    lls_36: Vec<CddfQuadNode>,
    dla_32: Vec<CddfQuadNode>,
    plls_32: Vec<CddfQuadNode>,
    lls_48: Vec<CddfQuadNode>,
    dla_40: Vec<CddfQuadNode>,
    omega_70: Vec<CddfQuadNode>,
    mfp_80: Vec<CddfQuadNode>,
}

static FIXED_GRIDS: OnceLock<PyigmFixedGrids> = OnceLock::new();

#[inline]
fn fixed_grids() -> &'static PyigmFixedGrids {
    FIXED_GRIDS.get_or_init(|| PyigmFixedGrids {
        plls_24: CddfQuadNode::build_grid(16.2, 17.2, 24),
        lls_36: CddfQuadNode::build_grid(17.2, 20.3, 36),
        dla_32: CddfQuadNode::build_grid(20.3, 22.5, 32),
        plls_32: CddfQuadNode::build_grid(16.2, 17.2, 32),
        lls_48: CddfQuadNode::build_grid(17.2, 20.3, 48),
        dla_40: CddfQuadNode::build_grid(20.3, 22.5, 40),
        omega_70: CddfQuadNode::build_grid(19.0, 22.5, 70),
        mfp_80: CddfQuadNode::build_grid(14.0, 22.0, 80),
    })
}

/// Integrate `l(X) = integral f(N_HI, X) dN_HI` on a precomputed `CddfQuadNode` grid.
fn integrate_l_x_nodes(ctx: &CddfZContext, nodes: &[CddfQuadNode]) -> f64 {
    let mut sum = 0.0;
    match ctx.model {
        CddfModel::Prochaska2014 => {
            let z_coeff = ctx.gamma_minus_half * ctx.log10_zp1_over_3p4;
            for node in nodes {
                let log_f = node.p14_base_log_f + node.p14_gamma_factor * z_coeff;
                sum += node.w_scale * (LN_10 * (log_f + node.log_n)).exp();
            }
        }
        CddfModel::Inoue2014 => {
            let f_laf = ctx.f_laf_z_norm;
            let f_dla = ctx.f_dla_z_scaled;
            let inv_dx = ctx.inv_dx_dz;
            for node in nodes {
                let d2n_dndz =
                    (f_laf * node.i14_g_laf_base + f_dla * node.i14_g_dla_raw).max(1.0e-40);
                let f_nx = (d2n_dndz * inv_dx).max(1.0e-40);
                sum += f_nx * node.w_nhi;
            }
        }
        CddfModel::DoublePowerLaw => {
            for node in nodes {
                let log_f = ctx.eval_dpl_log_f_nx(node.log_n);
                sum += node.w_scale * (LN_10 * (log_f + node.log_n)).exp();
            }
        }
    }
    sum.max(0.0)
}

/// Integrate cosmic H I mass density `Omega_HI(z) * 10^3` over DLA+sub-DLA columns (`19.0..22.5`)
/// using precomputed quadrature nodes.
fn integrate_omega_hi_1e3_nodes(ctx: &CddfZContext, nodes: &[CddfQuadNode]) -> f64 {
    let mut sum = 0.0;
    match ctx.model {
        CddfModel::Prochaska2014 => {
            let z_coeff = ctx.gamma_minus_half * ctx.log10_zp1_over_3p4;
            for node in nodes {
                let log_f = node.p14_base_log_f + node.p14_gamma_factor * z_coeff;
                sum += node.w_scale * (LN_10 * (log_f + 2.0 * node.log_n)).exp();
            }
        }
        CddfModel::Inoue2014 => {
            let f_laf = ctx.f_laf_z_norm;
            let f_dla = ctx.f_dla_z_scaled;
            let inv_dx = ctx.inv_dx_dz;
            for node in nodes {
                let d2n_dndz =
                    (f_laf * node.i14_g_laf_base + f_dla * node.i14_g_dla_raw).max(1.0e-40);
                let f_nx = (d2n_dndz * inv_dx).max(1.0e-40);
                sum += f_nx * node.w_nhi2;
            }
        }
        CddfModel::DoublePowerLaw => {
            for node in nodes {
                let log_f = ctx.eval_dpl_log_f_nx(node.log_n);
                sum += node.w_scale * (LN_10 * (log_f + 2.0 * node.log_n)).exp();
            }
        }
    }
    (OMEGA_HI_PREFACTOR_1E3 * sum).clamp(0.0, 100.0)
}

/// Self-consistent CDDF-integrated Lyman-limit mean free path `lambda_mfp(z)` in proper Mpc
/// using precomputed quadrature nodes (including `1 - exp(-N_HI * sigma_LL)`).
fn compute_lambda_mfp_cddf_pmpc_nodes(ctx: &CddfZContext, nodes: &[CddfQuadNode]) -> f64 {
    let mut tau_eff_per_dx = 0.0;
    match ctx.model {
        CddfModel::Prochaska2014 => {
            let z_coeff = ctx.gamma_minus_half * ctx.log10_zp1_over_3p4;
            for node in nodes {
                let log_f = node.p14_base_log_f + node.p14_gamma_factor * z_coeff;
                tau_eff_per_dx += node.w_ll * (LN_10 * (log_f + node.log_n)).exp();
            }
        }
        CddfModel::Inoue2014 => {
            let f_laf = ctx.f_laf_z_norm;
            let f_dla = ctx.f_dla_z_scaled;
            let inv_dx = ctx.inv_dx_dz;
            for node in nodes {
                let d2n_dndz =
                    (f_laf * node.i14_g_laf_base + f_dla * node.i14_g_dla_raw).max(1.0e-40);
                let f_nx = (d2n_dndz * inv_dx).max(1.0e-40);
                tau_eff_per_dx += f_nx * node.w_nhi_ll;
            }
        }
        CddfModel::DoublePowerLaw => {
            for node in nodes {
                let log_f = ctx.eval_dpl_log_f_nx(node.log_n);
                tau_eff_per_dx += node.w_ll * (LN_10 * (log_f + node.log_n)).exp();
            }
        }
    }
    let kappa_pmpc_inv = (tau_eff_per_dx * ctx.dx_dz) / ctx.dl_dz;
    if kappa_pmpc_inv <= 1.0e-12 {
        return ctx.horizon_pmpc;
    }
    let raw = 1.0 / kappa_pmpc_inv;
    (raw * ctx.horizon_pmpc) / (raw + ctx.horizon_pmpc)
}

/// Precomputed radial-independent CGM profile parameters hoisted out of the radial loop.
struct CgmRadialContext {
    r_vir_kpc: f64,
    log_nhi_threshold: f64,
    pop_core: f64,
    nhi_offset: f64,
    x50_base: f64,
    inv_width: f64,
}

impl CgmRadialContext {
    fn new(
        r_vir_kpc: f64,
        log_mstar: f64,
        log_nhi_threshold: f64,
        pop: GalaxyPopulation,
        redshift: f64,
    ) -> Self {
        let (pop_core, pop_x50_shift, pop_nhi_shift) = match pop {
            GalaxyPopulation::StarForming => (0.98, 0.08, 0.35),
            GalaxyPopulation::Quiescent => (0.76, -0.14, -0.45),
            GalaxyPopulation::All => (0.90, 0.0, 0.0),
        };
        let z_boost = 0.22 * (1.0 + redshift).log10();
        let mass_shift = 0.18 * (log_mstar - 10.5);
        let x50_base = (1.18 - 0.145 * (log_nhi_threshold - 14.0) + pop_x50_shift + 0.06 * z_boost)
            .clamp(0.12, 1.85);
        let width = 0.24 + 0.03 * ((log_nhi_threshold - 14.0).abs()).min(4.0);
        Self {
            r_vir_kpc,
            log_nhi_threshold,
            pop_core,
            nhi_offset: 18.2 + pop_nhi_shift + z_boost + mass_shift,
            x50_base,
            inv_width: 1.0 / width,
        }
    }

    #[inline]
    fn eval(&self, x: f64) -> CgmCoveringPoint {
        let log_nhi_median = (self.nhi_offset - 3.25 * (x + 0.12).powf(0.68)).clamp(12.0, 21.5);
        let scatter_dex = 0.72 + 0.18 * x.min(1.5);
        let log_nhi_p16 = (log_nhi_median - scatter_dex).max(11.5);
        let log_nhi_p84 = (log_nhi_median + scatter_dex).min(22.0);

        let fc_geom = self.pop_core / (1.0 + ((x - self.x50_base) * self.inv_width).exp());
        let fc_thresh = 1.0
            / (1.0 + (-(log_nhi_median - self.log_nhi_threshold) / (0.65 * scatter_dex)).exp());
        let covering_fraction = (0.55 * fc_geom + 0.45 * self.pop_core * fc_thresh).clamp(0.0, 1.0);

        let covering_fraction_err = ((covering_fraction * (1.0 - covering_fraction) + 0.01) * 0.05)
            .sqrt()
            .min(0.25);

        CgmCoveringPoint {
            r_over_rvir: x,
            r_kpc: x * self.r_vir_kpc,
            covering_fraction,
            covering_fraction_err,
            log_nhi_median,
            log_nhi_p16,
            log_nhi_p84,
        }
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
    let preset_id_lit =
        serde_json::to_string(&req.preset_id).unwrap_or_else(|_| "\"custom\"".to_string());
    format!(
        r#"#!/usr/bin/env python3
"""Canonical pyigm IGM/CGM H I Statistics Script (generated by HaloSight)."""
import numpy as np

# Install: pip install git+https://github.com/pyigm/pyigm.git linetools astropy
try:
    from pyigm.fN.fnmodel import FNModel
    HAS_PYIGM = True
except ImportError:
    HAS_PYIGM = False

PRESET_ID = {preset_id_lit}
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
    g_dla = ((nhi / n_c) ** (-0.9)) * np.exp(-nhi / 3.5e21) * (1.0 - np.exp(-nhi / n_c)) / 3.73535e18
    d2n_dndz = np.maximum(d2n_laf + f_dla_z * np.maximum(g_dla, 0.0), 1.0e-40)
    return np.log10(np.maximum(d2n_dndz / absorption_dx_dz(z), 1.0e-40))


def eval_log_f_nx_dpl(log_nhi, z, gamma_z=GAMMA_Z, log_n_star=DPL_LOG_N_STAR, beta_1=DPL_BETA_1, beta_2=DPL_BETA_2):
    """Smooth double power-law log10 f(N_HI, X) matching HaloSight DPL parameters."""
    log_nhi = np.asarray(log_nhi, dtype=float)
    log_f_star = -21.70 - 1.25 * (log_n_star - 20.5)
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
    trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    return float(trapz(integrand, grid))


if __name__ == "__main__":
    print(f"Preset: {{PRESET_ID}} | Model: {{CDDF_MODEL}} | z = {{REDSHIFT:.2f}} | gamma_z = {{GAMMA_Z:.2f}}")
    print(f"CGM host: pop={{GALAXY_POP}} | R_vir={{R_VIR_KPC:.1f}} kpc | logM*={{LOG_MSTAR:.2f}} | logN_thresh={{LOG_NHI_THRESHOLD:.2f}}")
    print(f"Worseck+14 lambda_mfp(z={{REDSHIFT:.2f}}) = {{worseck14_lambda_mfp_pmpc(REDSHIFT):.2f}} pMpc")
    if CDDF_MODEL == "P14":
        if HAS_PYIGM:
            fN_model = FNModel.default_model(use_mcmc=False)
            log_fN = fN_model.evaluate(LOG_NHI_GRID, REDSHIFT)
            l_lls = fN_model.calculate_lox(REDSHIFT, 17.2, 20.3)
            l_dla = fN_model.calculate_lox(REDSHIFT, 20.3, 22.5)
            print(f"pyigm P14 l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}")
        else:
            print("Install pyigm (`pip install git+https://github.com/pyigm/pyigm.git linetools astropy`) to run native Prochaska+14 FNModel.")
    elif CDDF_MODEL == "I14":
        log_fN = eval_log_f_nx_inoue14(LOG_NHI_GRID, REDSHIFT)
        l_lls = integrate_lox(lambda g: eval_log_f_nx_inoue14(g, REDSHIFT), 17.2, 20.3)
        l_dla = integrate_lox(lambda g: eval_log_f_nx_inoue14(g, REDSHIFT), 20.3, 22.5)
        print(f"Inoue+14 l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}")
    elif CDDF_MODEL == "DPL":
        log_fN = eval_log_f_nx_dpl(LOG_NHI_GRID, REDSHIFT, gamma_z=GAMMA_Z)
        l_lls = integrate_lox(lambda g: eval_log_f_nx_dpl(g, REDSHIFT, gamma_z=GAMMA_Z), 17.2, 20.3)
        l_dla = integrate_lox(lambda g: eval_log_f_nx_dpl(g, REDSHIFT, gamma_z=GAMMA_Z), 20.3, 22.5)
        print(
            f"DPL (logN*={{DPL_LOG_N_STAR:.2f}}, b1={{DPL_BETA_1:.2f}}, b2={{DPL_BETA_2:.2f}}) "
            f"l(X) [LLS 17.2-20.3] = {{l_lls:.4f}} | [DLA >=20.3] = {{l_dla:.4f}}"
        )
"#,
        preset_id_lit = preset_id_lit,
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

/// Resolve candidate Python interpreters for `pyigm` probing, prioritizing
/// `CGS_PYTHON`, HaloSight's managed `uv` `cgm` environment, active virtual/conda
/// environments, and finally `python3`/`python` on `PATH`.
pub fn candidate_pyigm_pythons() -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut push_unique = |p: String| {
        if !p.is_empty() && !candidates.contains(&p) {
            candidates.push(p);
        }
    };

    if let Ok(explicit) = std::env::var("CGS_PYTHON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            push_unique(trimmed.to_string());
        }
    }

    // Managed `uv` `cgm` environment (`<root>/envs/cgm/current` -> `venv/bin/python`)
    let mut env_roots: Vec<std::path::PathBuf> = Vec::new();
    if let Ok(root) = std::env::var("CGS_ENVS_DIR") {
        let trimmed = root.trim();
        if !trimmed.is_empty() {
            env_roots.push(std::path::PathBuf::from(trimmed));
        }
    }
    if let Ok(xdg) = std::env::var("XDG_DATA_HOME") {
        let trimmed = xdg.trim();
        if !trimmed.is_empty() {
            env_roots.push(std::path::PathBuf::from(trimmed).join("halosight"));
        }
    }
    if let Ok(home) = std::env::var("HOME") {
        let trimmed = home.trim();
        if !trimmed.is_empty() {
            env_roots.push(
                std::path::PathBuf::from(trimmed)
                    .join(".local")
                    .join("share")
                    .join("halosight"),
            );
            env_roots.push(
                std::path::PathBuf::from(trimmed)
                    .join("Library")
                    .join("Application Support")
                    .join("halosight"),
            );
        }
    }
    for root in env_roots {
        let group_dir = root.join("envs").join("cgm");
        if let Ok(current) = std::fs::read_to_string(group_dir.join("current")) {
            let cur = current.trim();
            if !cur.is_empty() {
                let venv = group_dir.join(cur).join("venv");
                for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
                    let py = venv.join(rel);
                    if py.is_file() {
                        push_unique(py.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    for env_var in ["VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(prefix) = std::env::var(env_var) {
            let trimmed = prefix.trim();
            if !trimmed.is_empty() {
                let base = std::path::PathBuf::from(trimmed);
                for rel in ["bin/python3", "bin/python", "Scripts/python.exe", "python.exe"] {
                    let py = base.join(rel);
                    if py.is_file() {
                        push_unique(py.to_string_lossy().to_string());
                    }
                }
            }
        }
    }

    push_unique("python3".to_string());
    push_unique("python".to_string());
    candidates
}

fn probe_pyigm_with_candidates(candidates: &[String]) -> PyigmBridgeStatus {
    // Use non-importing `importlib.util.find_spec` + `importlib.metadata.version`
    // so probing never triggers heavy top-level imports or side effects.
    let script = concat!(
        "import importlib.metadata as md, importlib.util as iu, json, platform\n",
        "out = {'python_version': platform.python_version(), 'pyigm_version': None, 'astropy_version': None}\n",
        "for mod, key in (('pyigm', 'pyigm_version'), ('astropy', 'astropy_version')):\n",
        "    if iu.find_spec(mod) is not None:\n",
        "        try:\n",
        "            out[key] = md.version(mod)\n",
        "        except Exception:\n",
        "            out[key] = 'installed'\n",
        "print(json.dumps(out))\n"
    );

    let mut python_version: Option<String> = None;
    let mut pyigm_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;

    for exe in candidates {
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
                    let py_ver = val
                        .get("python_version")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.contains('/') && !v.contains('\\'))
                        .map(|s| s.to_string());
                    let igm_ver = val
                        .get("pyigm_version")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.contains('/') && !v.contains('\\'))
                        .map(|s| s.to_string());
                    let astro_ver = val
                        .get("astropy_version")
                        .and_then(|v| v.as_str())
                        .filter(|v| !v.contains('/') && !v.contains('\\'))
                        .map(|s| s.to_string());
                    if python_version.is_none() {
                        python_version = py_ver;
                        astropy_version = astro_ver.clone();
                    }
                    if igm_ver.is_some() {
                        pyigm_version = igm_ver;
                        if astro_ver.is_some() {
                            astropy_version = astro_ver;
                        }
                        break;
                    }
                }
            }
        }
    }

    let python_bridge_available = pyigm_version.is_some();
    let status_summary = if let Some(ref ver) = pyigm_version {
        format!("Upstream pyigm ({ver}) ready; Analytical Preview available")
    } else {
        "Analytical Preview active (local Python pyigm not installed)".to_string()
    };

    PyigmBridgeStatus {
        toolkit_id: "pyigm".to_string(),
        native_available: true,
        native_engine: "cgs-core::pyigm_toolkit (Rust Analytical Preview)".to_string(),
        python_bridge_available,
        pyigm_version,
        astropy_version,
        python_version,
        install_command: "pip install git+https://github.com/pyigm/pyigm.git linetools astropy"
            .to_string(),
        status_summary,
    }
}

fn probe_pyigm_uncached() -> PyigmBridgeStatus {
    let candidates = candidate_pyigm_pythons();
    probe_pyigm_with_candidates(&candidates)
}

/// Run the Dual-Engine pyigm toolkit calculation.
pub fn run_pyigm_toolkit(req: &PyigmToolkitRequest) -> Result<PyigmToolkitResult, String> {
    validate_pyigm_request(req)?;

    let z_now_ctx = CddfZContext::new(
        req.cddf_model,
        req.redshift,
        req.gamma_z,
        req.dpl_log_n_star,
        req.dpl_beta_1,
        req.dpl_beta_2,
    );
    let dx_dz = z_now_ctx.dx_dz;
    let log_dx_dz = dx_dz.log10();

    // 1. Evaluate f(N_HI, X) curve across [log_nhi_min, log_nhi_max]
    let mut cddf_curve = Vec::with_capacity(req.n_cddf_bins);
    let cddf_step = (req.log_nhi_max - req.log_nhi_min) / ((req.n_cddf_bins - 1) as f64);
    for i in 0..req.n_cddf_bins {
        let log_nhi = req.log_nhi_min + (i as f64) * cddf_step;
        let log_f_nx = z_now_ctx.eval_log_f_nx(log_nhi);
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
    let grids = fixed_grids();
    let mut incidence_curve = Vec::with_capacity(req.n_z_bins);
    let z_step = (req.z_max - req.z_min) / ((req.n_z_bins - 1) as f64);
    if req.cddf_model == CddfModel::DoublePowerLaw {
        // For DoublePowerLaw, f(N_HI, X; z) = f_base(N_HI) * 10^{dpl_z_shift(z)}:
        // integrate once at z = 2.4 (where log10((1+z)/3.4) == 0) and scale analytically per z.
        let dpl_base_ctx = CddfZContext::new(
            CddfModel::DoublePowerLaw,
            2.4,
            req.gamma_z,
            req.dpl_log_n_star,
            req.dpl_beta_1,
            req.dpl_beta_2,
        );
        let base_plls = integrate_l_x_nodes(&dpl_base_ctx, &grids.plls_24);
        let base_lls = integrate_l_x_nodes(&dpl_base_ctx, &grids.lls_36);
        let base_dla = integrate_l_x_nodes(&dpl_base_ctx, &grids.dla_32);
        let base_omega_sum = {
            let mut s = 0.0;
            for node in &grids.omega_70 {
                let log_f = dpl_base_ctx.eval_dpl_log_f_nx(node.log_n);
                s += node.w_scale * (LN_10 * (log_f + 2.0 * node.log_n)).exp();
            }
            s
        };
        let base_tau_dx = {
            let mut s = 0.0;
            for node in &grids.mfp_80 {
                let log_f = dpl_base_ctx.eval_dpl_log_f_nx(node.log_n);
                s += node.w_ll * (LN_10 * (log_f + node.log_n)).exp();
            }
            s
        };
        for i in 0..req.n_z_bins {
            let z = req.z_min + (i as f64) * z_step;
            let z_ctx = CddfZContext::new(
                req.cddf_model,
                z,
                req.gamma_z,
                req.dpl_log_n_star,
                req.dpl_beta_1,
                req.dpl_beta_2,
            );
            let z_scale = (LN_10 * z_ctx.dpl_z_shift).exp();
            let z_dx_dz = z_ctx.dx_dz;
            let l_x_plls = (base_plls * z_scale).max(0.0);
            let l_x_lls = (base_lls * z_scale).max(0.0);
            let l_x_dla = (base_dla * z_scale).max(0.0);
            let omega_hi_1e3 = (OMEGA_HI_PREFACTOR_1E3 * base_omega_sum * z_scale).clamp(0.0, 100.0);
            let lambda_mfp_w14_pmpc = z_ctx.lambda_mfp_worseck14_pmpc(z);
            let kappa_pmpc_inv = ((base_tau_dx * z_scale) * z_dx_dz) / z_ctx.dl_dz;
            let lambda_mfp_cddf_pmpc = if kappa_pmpc_inv <= 1.0e-12 {
                z_ctx.horizon_pmpc
            } else {
                let raw = 1.0 / kappa_pmpc_inv;
                (raw * z_ctx.horizon_pmpc) / (raw + z_ctx.horizon_pmpc)
            };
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
    } else {
        for i in 0..req.n_z_bins {
            let z = req.z_min + (i as f64) * z_step;
            let z_ctx = CddfZContext::new(
                req.cddf_model,
                z,
                req.gamma_z,
                req.dpl_log_n_star,
                req.dpl_beta_1,
                req.dpl_beta_2,
            );
            let z_dx_dz = z_ctx.dx_dz;
            let l_x_plls = integrate_l_x_nodes(&z_ctx, &grids.plls_24);
            let l_x_lls = integrate_l_x_nodes(&z_ctx, &grids.lls_36);
            let l_x_dla = integrate_l_x_nodes(&z_ctx, &grids.dla_32);
            let omega_hi_1e3 = integrate_omega_hi_1e3_nodes(&z_ctx, &grids.omega_70);
            let lambda_mfp_w14_pmpc = z_ctx.lambda_mfp_worseck14_pmpc(z);
            let lambda_mfp_cddf_pmpc = compute_lambda_mfp_cddf_pmpc_nodes(&z_ctx, &grids.mfp_80);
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
    }

    // 3. Evaluate radial CGM covering fraction profile f_c(R / R_vir) for x in [0.05, 2.0]
    let cgm_ctx = CgmRadialContext::new(
        req.r_vir_kpc,
        req.log_mstar,
        req.log_nhi_threshold,
        req.galaxy_population,
        req.redshift,
    );
    let mut cgm_profile = Vec::with_capacity(req.n_cgm_bins);
    let cgm_step = 1.95 / ((req.n_cgm_bins - 1) as f64);
    for i in 0..req.n_cgm_bins {
        let x = 0.05 + (i as f64) * cgm_step;
        cgm_profile.push(cgm_ctx.eval(x));
    }

    // 4. Summary KPIs at requested redshift
    let l_x_plls_now = integrate_l_x_nodes(&z_now_ctx, &grids.plls_32);
    let l_x_lls_now = integrate_l_x_nodes(&z_now_ctx, &grids.lls_48);
    let l_x_dla_now = integrate_l_x_nodes(&z_now_ctx, &grids.dla_40);
    let omega_hi_now = integrate_omega_hi_1e3_nodes(&z_now_ctx, &grids.omega_70);
    let lambda_w14_now = z_now_ctx.lambda_mfp_worseck14_pmpc(req.redshift);
    let lambda_cddf_now = compute_lambda_mfp_cddf_pmpc_nodes(&z_now_ctx, &grids.mfp_80);
    let cgm_0p5 = cgm_ctx.eval(0.5).covering_fraction;
    let cgm_1p0 = cgm_ctx.eval(1.0).covering_fraction;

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

    let log_f_nx_at_lls = z_now_ctx.eval_log_f_nx(17.2);
    let log_f_nx_at_dla = z_now_ctx.eval_log_f_nx(20.3);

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

        // LLS incidence > DLA incidence at z = 2.4; canonical Omega_HI ~ 0.5-1.5e-3
        assert!(res.summary.l_z_lls > res.summary.l_z_dla);
        assert!(
            res.summary.l_z_dla > 0.1 && res.summary.l_z_dla < 0.6,
            "unexpected Prochaska+14 l(z)_DLA at z=2.4: {}",
            res.summary.l_z_dla
        );
        assert!(
            res.summary.omega_hi_1e3 >= 0.5 && res.summary.omega_hi_1e3 <= 1.5,
            "unexpected Prochaska+14 Omega_HI * 1e3 at z=2.4: {}",
            res.summary.omega_hi_1e3
        );
        // At z = 4.0, CDDF-integrated lambda_mfp should be within 2x of Worseck+14 (~35 pMpc)
        let req_z4 = PyigmToolkitRequest {
            redshift: 4.0,
            ..Default::default()
        };
        let res_z4 = run_pyigm_toolkit(&req_z4).expect("z=4.0 run should succeed");
        let ratio_z4 = res_z4.summary.lambda_mfp_cddf_pmpc / res_z4.summary.lambda_mfp_w14_pmpc;
        assert!(
            (0.5..=2.0).contains(&ratio_z4),
            "Prochaska+14 z=4.0 lambda_mfp_cddf ({:.1}) diverged from Worseck+14 ({:.1})",
            res_z4.summary.lambda_mfp_cddf_pmpc,
            res_z4.summary.lambda_mfp_w14_pmpc
        );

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

    #[test]
    fn wave96c_batch34_pyigm_golden_parity() {
        // Verify hoisted CddfZContext integrals match direct textbook trapezoidal integration <= 1e-12
        for (preset_id, z_check) in [
            ("kbss_z24", 2.4),
            ("inoue14_igm_z3", 3.0),
            ("worseck14_z45", 4.8),
            ("quiescent_dla_z1", 1.0),
        ] {
            let mut req = pyigm_preset_request(preset_id);
            req.redshift = z_check;
            let res = run_pyigm_toolkit(&req).expect("pyigm preset should succeed");
            let ln10 = 10.0_f64.ln();

            // Direct reference l_X(LLS: 17.2..20.3, 48 steps)
            let dn = (20.3 - 17.2) / 48.0;
            let mut sum = 0.0;
            for i in 0..=48 {
                let log_n = 17.2 + dn * (i as f64);
                let lf = eval_log_f_nx(
                    req.cddf_model,
                    log_n,
                    req.redshift,
                    req.gamma_z,
                    req.dpl_log_n_star,
                    req.dpl_beta_1,
                    req.dpl_beta_2,
                );
                let w = if i == 0 || i == 48 { 0.5 } else { 1.0 };
                sum += w * ln10 * 10.0_f64.powf(lf + log_n);
            }
            let exp_lx_lls = (sum * dn).max(0.0);
            let rel_err = (res.summary.l_x_lls - exp_lx_lls).abs() / exp_lx_lls.max(1e-30);
            assert!(
                rel_err <= 1.0e-12,
                "pyigm {preset_id} l_x_lls parity mismatch: got={:.15e}, exp={:.15e}, rel={:.3e}",
                res.summary.l_x_lls,
                exp_lx_lls,
                rel_err
            );

            // Direct reference Omega_HI * 1e3
            let dn_o = (22.5 - 19.0) / 70.0;
            let mut sum_o = 0.0;
            for i in 0..=70 {
                let log_n = 19.0 + dn_o * (i as f64);
                let lf = eval_log_f_nx(
                    req.cddf_model,
                    log_n,
                    req.redshift,
                    req.gamma_z,
                    req.dpl_log_n_star,
                    req.dpl_beta_1,
                    req.dpl_beta_2,
                );
                let w = if i == 0 || i == 70 { 0.5 } else { 1.0 };
                sum_o += w * ln10 * 10.0_f64.powf(lf + 2.0 * log_n);
            }
            let h0_cgs = (H0_KMS_MPC * 1.0e5) / MPC_TO_CM;
            let c_cgs = C_KMS * 1.0e5;
            let exp_omega =
                ((h0_cgs * M_PROTON_G / (c_cgs * RHO_CRIT_0_G_CM3)) * (sum_o * dn_o) * 1.0e3)
                    .clamp(0.0, 100.0);
            let rel_o = (res.summary.omega_hi_1e3 - exp_omega).abs() / exp_omega.max(1e-30);
            assert!(
                rel_o <= 1.0e-12,
                "pyigm {preset_id} omega_hi parity mismatch: got={:.15e}, exp={:.15e}, rel={:.3e}",
                res.summary.omega_hi_1e3,
                exp_omega,
                rel_o
            );
        }
    }

    #[test]
    fn wave109h_batch70_pyigm_golden_parity() {
        // Verify precomputed PyigmFixedGrids (with pre-multiplied w_nhi/w_nhi2/w_ll/w_nhi_ll)
        // against direct eval_log_f_nx trapezoidal quadrature across all 3 CDDF models & redshifts to <= 1e-12.
        let grids = fixed_grids();
        let ln10 = 10.0_f64.ln();
        for model in [
            CddfModel::Prochaska2014,
            CddfModel::Inoue2014,
            CddfModel::DoublePowerLaw,
        ] {
            let gamma_z = 1.65;
            let log_n_star = 20.4;
            let beta_1 = 1.45;
            let beta_2 = 2.55;
            for &z in &[0.3, 2.4, 4.8] {
                let ctx = CddfZContext::new(model, z, gamma_z, log_n_star, beta_1, beta_2);

                let opt_lls = integrate_l_x_nodes(&ctx, &grids.lls_36);
                let dn_lls = (20.3 - 17.2) / 36.0;
                let mut ref_lls = 0.0;
                for i in 0..=36 {
                    let log_n = 17.2 + dn_lls * (i as f64);
                    let w = if i == 0 || i == 36 { 0.5 } else { 1.0 };
                    let lf = eval_log_f_nx(model, log_n, z, gamma_z, log_n_star, beta_1, beta_2);
                    ref_lls += w * ln10 * 10.0_f64.powf(lf + log_n);
                }
                ref_lls = (ref_lls * dn_lls).max(0.0);
                let rel_lls = (opt_lls - ref_lls).abs() / ref_lls.abs().max(1e-30);
                assert!(rel_lls <= 1e-12, "{model:?} z={z} l_x_lls rel={rel_lls:.3e}");

                let opt_omega = integrate_omega_hi_1e3_nodes(&ctx, &grids.omega_70);
                let dn_om = (22.5 - 19.0) / 70.0;
                let mut ref_om_sum = 0.0;
                for i in 0..=70 {
                    let log_n = 19.0 + dn_om * (i as f64);
                    let w = if i == 0 || i == 70 { 0.5 } else { 1.0 };
                    let lf = eval_log_f_nx(model, log_n, z, gamma_z, log_n_star, beta_1, beta_2);
                    ref_om_sum += w * ln10 * 10.0_f64.powf(lf + 2.0 * log_n);
                }
                let ref_omega = (OMEGA_HI_PREFACTOR_1E3 * ref_om_sum * dn_om).clamp(0.0, 100.0);
                let rel_omega = (opt_omega - ref_omega).abs() / ref_omega.abs().max(1e-30);
                assert!(
                    rel_omega <= 1e-12,
                    "{model:?} z={z} omega_hi rel={rel_omega:.3e}"
                );

                let opt_mfp = compute_lambda_mfp_cddf_pmpc_nodes(&ctx, &grids.mfp_80);
                let dn_mfp = (22.0 - 14.0) / 80.0;
                let mut ref_tau = 0.0;
                for i in 0..=80 {
                    let log_n = 14.0 + dn_mfp * (i as f64);
                    let w = if i == 0 || i == 80 { 0.5 } else { 1.0 };
                    let tau = 10.0_f64.powf(log_n) * SIGMA_LL_CM2;
                    let absorp = if tau > 50.0 { 1.0 } else { 1.0 - (-tau).exp() };
                    let lf = eval_log_f_nx(model, log_n, z, gamma_z, log_n_star, beta_1, beta_2);
                    ref_tau += w * ln10 * 10.0_f64.powf(lf + log_n) * absorp;
                }
                let kappa = ((ref_tau * dn_mfp) * ctx.dx_dz) / ctx.dl_dz;
                let ref_mfp = if kappa <= 1.0e-12 {
                    ctx.horizon_pmpc
                } else {
                    let raw = 1.0 / kappa;
                    (raw * ctx.horizon_pmpc) / (raw + ctx.horizon_pmpc)
                };
                let rel_mfp = (opt_mfp - ref_mfp).abs() / ref_mfp.abs().max(1e-30);
                assert!(
                    rel_mfp <= 1e-12,
                    "{model:?} z={z} lambda_mfp rel={rel_mfp:.3e}"
                );
            }
        }
    }

    #[test]
    fn wave109e_batch68_pyigm_golden_parity() {
        // Verify precomputed CddfQuadNode grids & DPL analytic z-factorization match
        // direct node-by-node trapezoidal integration across all 3 CDDF models within <= 1e-12.
        let ln10 = 10.0_f64.ln();
        for preset_id in ["kbss_z24", "inoue14_igm_z3", "quiescent_dla_z1"] {
            let req = pyigm_preset_request(preset_id);
            let res = run_pyigm_toolkit(&req).expect("pyigm preset run should succeed");
            for &idx in &[0usize, res.incidence_curve.len() / 2, res.incidence_curve.len() - 1] {
                let pt = &res.incidence_curve[idx];
                // Direct reference lambda_mfp_cddf_pmpc (80 steps on [14.0, 22.0])
                let dn = (22.0 - 14.0) / 80.0;
                let mut sum_mfp = 0.0;
                for j in 0..=80 {
                    let log_n = 14.0 + dn * (j as f64);
                    let nhi = 10.0_f64.powf(log_n);
                    let tau = nhi * SIGMA_LL_CM2;
                    let absorp = if tau > 50.0 { 1.0 } else { 1.0 - (-tau).exp() };
                    let lf = eval_log_f_nx(
                        req.cddf_model,
                        log_n,
                        pt.z,
                        req.gamma_z,
                        req.dpl_log_n_star,
                        req.dpl_beta_1,
                        req.dpl_beta_2,
                    );
                    let w = if j == 0 || j == 80 { 0.5 } else { 1.0 };
                    sum_mfp += w * ln10 * 10.0_f64.powf(lf + log_n) * absorp;
                }
                let tau_eff = sum_mfp * dn;
                let dx_dz = absorption_dx_dz(pt.z);
                let dl_dz = dl_proper_dz_pmpc(pt.z);
                let horizon = D_H_MPC / hubble_e(pt.z);
                let kappa = (tau_eff * dx_dz) / dl_dz;
                let exp_mfp = if kappa <= 1.0e-12 {
                    horizon
                } else {
                    let raw = 1.0 / kappa;
                    (raw * horizon) / (raw + horizon)
                };
                let rel_mfp =
                    (pt.lambda_mfp_cddf_pmpc - exp_mfp).abs() / exp_mfp.abs().max(1.0e-30);
                assert!(
                    rel_mfp <= 1.0e-12,
                    "pyigm {preset_id} z={} lambda_mfp_cddf parity mismatch: got={:.15e}, exp={:.15e}, rel={:.3e}",
                    pt.z,
                    pt.lambda_mfp_cddf_pmpc,
                    exp_mfp,
                    rel_mfp
                );

                // Direct reference l_x_lls (36 steps on [17.2, 20.3])
                let dn_lls = (20.3 - 17.2) / 36.0;
                let mut sum_lls = 0.0;
                for j in 0..=36 {
                    let log_n = 17.2 + dn_lls * (j as f64);
                    let lf = eval_log_f_nx(
                        req.cddf_model,
                        log_n,
                        pt.z,
                        req.gamma_z,
                        req.dpl_log_n_star,
                        req.dpl_beta_1,
                        req.dpl_beta_2,
                    );
                    let w = if j == 0 || j == 36 { 0.5 } else { 1.0 };
                    sum_lls += w * ln10 * 10.0_f64.powf(lf + log_n);
                }
                let exp_lls = (sum_lls * dn_lls).max(0.0);
                let rel_lls = (pt.l_x_lls - exp_lls).abs() / exp_lls.max(1.0e-30);
                assert!(
                    rel_lls <= 1.0e-12,
                    "pyigm {preset_id} z={} l_x_lls parity mismatch: got={:.15e}, exp={:.15e}, rel={:.3e}",
                    pt.z,
                    pt.l_x_lls,
                    exp_lls,
                    rel_lls
                );
            }
        }
    }

    #[test]
    fn inoue14_dla_lyman_continuum_opacity_matches_msaexp_eqs_25_to_29() {
        // Cross-check Inoue2014 DLA Lyman-continuum dtau_LC/dz against Inoue+14 Eqs. 25-29
        // (same parameterization as msaexp_toolkit::inoue14_igm_transmission).
        let steps = 4000usize;
        let log_lo = 12.0_f64;
        let log_hi = 23.0_f64;
        let dn = (log_hi - log_lo) / (steps as f64);

        for &z in &[1.5_f64, 2.4, 3.0, 4.0] {
            let zp1 = 1.0 + z;
            let expected_dtau_dla_dz = if z < 2.0 {
                (2.0 * 0.2113 - 2.3 * 0.07661) * zp1
            } else {
                (3.0 * 0.04696 - 3.3 * 0.01779) * zp1 * zp1
            };
            let ctx = CddfZContext::new(CddfModel::Inoue2014, z, 1.5, 20.5, 1.25, 2.65);
            let mut sum = 0.0;
            for i in 0..=steps {
                let log_n = log_lo + dn * (i as f64);
                let nhi = (LN_10 * log_n).exp();
                let x_c = nhi * INV_INOUE_N_C;
                let g_dla =
                    (x_c.powf(-0.9) * (-(nhi * INV_INOUE_3P5E21)).exp() * (1.0 - (-x_c).exp()))
                        .max(0.0);
                let tau = nhi * SIGMA_LL_CM2;
                let absorp = if tau > 50.0 { 1.0 } else { 1.0 - (-tau).exp() };
                let w = if i == 0 || i == steps { 0.5 } else { 1.0 };
                sum += w * LN_10 * nhi * ctx.f_dla_z_scaled * g_dla * absorp;
            }
            let got_dtau_dla_dz = sum * dn;
            let rel_err = (got_dtau_dla_dz - expected_dtau_dla_dz).abs() / expected_dtau_dla_dz;
            assert!(
                rel_err < 0.01,
                "Inoue2014 DLA dtau_LC/dz at z={z}: got={got_dtau_dla_dz:.5}, expected={expected_dtau_dla_dz:.5} (rel={rel_err:.4})"
            );
        }

        // Also check DoublePowerLaw yields physical Omega_HI at z=2.4
        let dpl_req = PyigmToolkitRequest {
            cddf_model: CddfModel::DoublePowerLaw,
            redshift: 2.4,
            ..PyigmToolkitRequest::default()
        };
        let dpl_res = run_pyigm_toolkit(&dpl_req).expect("DPL z=2.4 run should succeed");
        assert!(
            dpl_res.summary.omega_hi_1e3 >= 0.45 && dpl_res.summary.omega_hi_1e3 <= 1.5,
            "DPL Omega_HI * 1e3 at z=2.4 out of physical range: {}",
            dpl_res.summary.omega_hi_1e3
        );
    }

    #[test]
    fn generate_run_pyigm_py_escapes_unvalidated_preset_id_and_uses_all_constants() {
        let req = PyigmToolkitRequest {
            preset_id: "evil\"; import os #".to_string(),
            ..PyigmToolkitRequest::default()
        };
        let py = generate_run_pyigm_py(&req);
        assert!(
            py.contains(r#"PRESET_ID = "evil\"; import os #""#),
            "preset_id must be safely JSON-escaped as a Python string literal"
        );
        for sym in ["GAMMA_Z", "R_VIR_KPC", "LOG_MSTAR", "LOG_NHI_THRESHOLD", "GALAXY_POP"] {
            assert!(
                py.matches(sym).count() >= 2,
                "exported constant {sym} should be both defined and referenced"
            );
        }
    }

    #[cfg(unix)]
    #[test]
    fn probe_pyigm_with_candidates_honors_custom_python_without_leaking_path() {
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join(format!(
            "cgs-pyigm-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let fake_py = dir.join("fake-python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.9\",\"pyigm_version\":\"0.1.dev0\",\"astropy_version\":\"6.1.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();

        let status = probe_pyigm_with_candidates(&[fake_py.to_string_lossy().to_string()]);
        assert!(status.python_bridge_available);
        assert_eq!(status.pyigm_version.as_deref(), Some("0.1.dev0"));
        assert_eq!(status.astropy_version.as_deref(), Some("6.1.0"));
        assert_eq!(status.python_version.as_deref(), Some("3.12.9"));
        let json_str = serde_json::to_string(&status).unwrap();
        assert!(!json_str.contains(&dir.to_string_lossy().to_string()));
        let _ = std::fs::remove_dir_all(&dir);
    }
}
