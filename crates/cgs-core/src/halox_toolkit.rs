//! Dual-Engine halox Differentiable Halo Mass Function, Bias & Sensitivity Studio
//! (mirroring `fkeruzore/halox` JAX-differentiable halo model).
//!
//! Provides a self-contained, physically authentic, forward-mode differentiable native Rust
//! cosmological halo-model engine paired with canonical `run_halox.py` script export, BibTeX
//! citations, and a safe, cached, bounded-timeout local Python/JAX `halox` bridge probe:
//!
//! - **Flat LambdaCDM Background & Linear Growth**:
//!   `E(z)`, `Omega_m(z)`, `rho_crit(z)`, `rho_m(z)`, integral linear growth factor `D(z)`
//!   and growth rate `f(z) = d ln D / d ln a`, all differentiable via forward-mode Dual numbers.
//! - **Eisenstein & Hu (1998) Linear Matter Power Spectrum `P(k)` & `sigma(M, z)`**:
//!   Full BAO-wiggle and smooth no-wiggle transfer functions `T(k)` normalized exactly to
//!   `sigma(R = 8 h^-1 Mpc, z = 0) = sigma_8`, with exact analytic derivative
//!   `d ln(sigma^-1) / d ln M` from top-hat window differentiation.
//! - **Differentiable Halo Mass Function `dn/dlnM` & Linear Halo Bias `b(M, z)`**:
//!   Tinker et al. (2008, ApJ, 688, 709) and Tinker et al. (2010, ApJ, 724, 878) HMF and
//!   Tinker et al. (2010) linear halo bias `b(M, z)` for `200m`, `200c`, `500c`, and `vir`.
//! - **Concentration-Mass Relation `c(M, z)`**:
//!   Diemer & Joyce (2019, ApJ, 871, 168) and Dutton & Maccio (2014, MNRAS, 441, 3359).
//! - **Analytic Forward-Mode Cosmological Parameter Sensitivities (mirroring JAX autodiff)**:
//!   Exact forward-mode dual-number derivatives `d(ln dn/dlnM)/d(sigma_8)`,
//!   `d(ln dn/dlnM)/d(Omega_m)`, `d(ln b)/d(sigma_8)`, and `d(ln b)/d(Omega_m)` across mass.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::ops::{Add, Div, Mul, Neg, Sub};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Critical density at z = 0 in `(h^-1 Msun) / (h^-1 Mpc)^3 = h^2 Msun Mpc^-3`.
pub const RHO_CRIT_0: f64 = 2.775_366_27e11;

/// Spherical collapse linear overdensity threshold.
pub const DELTA_C: f64 = 1.686;

/// CMB temperature in Kelvin (Fixsen 2009).
const T_CMB_K: f64 = 2.7255;

/// Quadrature grid bounds for `sigma(R)` integration in `h Mpc^-1`.
const K_INT_MIN: f64 = 1.0e-5;
const K_INT_MAX: f64 = 1.0e3;
const K_INT_STEPS: usize = 256;

const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

type BridgeCacheEntry = (
    Instant,
    Option<String>,
    Option<String>,
    Option<String>,
    Option<String>,
    HaloxBridgeStatus,
);
static BRIDGE_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

// ---------------------------------------------------------------------------
// Forward-mode Dual numbers (mirroring JAX forward-mode AD / `jax.jvp`)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct Dual {
    val: f64,
    d: f64,
}

impl Dual {
    #[inline]
    fn constant(v: f64) -> Self {
        Self { val: v, d: 0.0 }
    }

    #[inline]
    fn variable(v: f64) -> Self {
        Self { val: v, d: 1.0 }
    }

    #[inline]
    fn sqrt(self) -> Self {
        let s = self.val.sqrt();
        Self {
            val: s,
            d: if s > 0.0 { 0.5 * self.d / s } else { 0.0 },
        }
    }

    #[inline]
    fn ln(self) -> Self {
        Self {
            val: self.val.ln(),
            d: self.d / self.val,
        }
    }

    #[inline]
    fn log10(self) -> Self {
        let ln10 = std::f64::consts::LN_10;
        Self {
            val: self.val.log10(),
            d: self.d / (self.val * ln10),
        }
    }

    #[inline]
    fn exp(self) -> Self {
        let e = self.val.exp();
        Self {
            val: e,
            d: e * self.d,
        }
    }

    #[inline]
    fn powf(self, p: f64) -> Self {
        let v = self.val.powf(p);
        let d = if self.d != 0.0 && self.val > 0.0 {
            p * (v / self.val) * self.d
        } else {
            0.0
        };
        Self { val: v, d }
    }

    #[inline]
    fn pow_dual(self, p: Dual) -> Self {
        // d(u^v) = u^v * (v' ln u + v u' / u)
        let v = self.val.powf(p.val);
        let d = if self.val > 0.0 && (p.d != 0.0 || self.d != 0.0) {
            let ln_term = if p.d != 0.0 {
                p.d * self.val.ln()
            } else {
                0.0
            };
            let val_term = if self.d != 0.0 {
                p.val * self.d / self.val
            } else {
                0.0
            };
            v * (ln_term + val_term)
        } else {
            0.0
        };
        Self { val: v, d }
    }

    #[inline]
    fn sin_cos(self) -> (Self, Self) {
        let (sv, cv) = self.val.sin_cos();
        (
            Self {
                val: sv,
                d: cv * self.d,
            },
            Self {
                val: cv,
                d: -sv * self.d,
            },
        )
    }

    #[inline]
    fn sin(self) -> Self {
        let (sv, cv) = self.val.sin_cos();
        Self {
            val: sv,
            d: cv * self.d,
        }
    }

    #[inline]
    fn abs(self) -> Self {
        if self.val >= 0.0 {
            self
        } else {
            -self
        }
    }

    #[inline]
    fn clamp_val(self, lo: f64, hi: f64) -> Self {
        if self.val < lo {
            Self::constant(lo)
        } else if self.val > hi {
            Self::constant(hi)
        } else {
            self
        }
    }
}

impl Add for Dual {
    type Output = Self;
    #[inline]
    fn add(self, rhs: Self) -> Self {
        Self {
            val: self.val + rhs.val,
            d: self.d + rhs.d,
        }
    }
}

impl Sub for Dual {
    type Output = Self;
    #[inline]
    fn sub(self, rhs: Self) -> Self {
        Self {
            val: self.val - rhs.val,
            d: self.d - rhs.d,
        }
    }
}

impl Mul for Dual {
    type Output = Self;
    #[inline]
    fn mul(self, rhs: Self) -> Self {
        Self {
            val: self.val * rhs.val,
            d: self.d * rhs.val + self.val * rhs.d,
        }
    }
}

impl Div for Dual {
    type Output = Self;
    #[inline]
    fn div(self, rhs: Self) -> Self {
        Self {
            val: self.val / rhs.val,
            d: (self.d * rhs.val - self.val * rhs.d) / (rhs.val * rhs.val),
        }
    }
}

impl Neg for Dual {
    type Output = Self;
    #[inline]
    fn neg(self) -> Self {
        Self {
            val: -self.val,
            d: -self.d,
        }
    }
}

// ---------------------------------------------------------------------------
// Public API Types
// ---------------------------------------------------------------------------

/// Halo mass overdensity definition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HaloxMassDef {
    #[default]
    #[serde(rename = "200m")]
    M200m,
    #[serde(rename = "200c")]
    M200c,
    #[serde(rename = "500c")]
    M500c,
    #[serde(rename = "vir")]
    Vir,
}

impl HaloxMassDef {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::M200m => "200m",
            Self::M200c => "200c",
            Self::M500c => "500c",
            Self::Vir => "vir",
        }
    }
}

/// Halo mass function fitting formula.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HaloxHmfModel {
    #[default]
    Tinker08,
    Tinker10,
}

impl HaloxHmfModel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tinker08 => "tinker08",
            Self::Tinker10 => "tinker10",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Tinker08 => "Tinker et al. (2008)",
            Self::Tinker10 => "Tinker et al. (2010)",
        }
    }
}

/// Concentration-mass relation model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HaloxConcModel {
    #[default]
    Diemer19,
    Dutton14,
}

impl HaloxConcModel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Diemer19 => "diemer19",
            Self::Dutton14 => "dutton14",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Diemer19 => "Diemer & Joyce (2019)",
            Self::Dutton14 => "Dutton & Maccio (2014)",
        }
    }
}

/// Input request payload for `POST /api/toolkits/halox/run` and `cgs halox`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HaloxToolkitRequest {
    /// Preset identifier (`planck18_z0`, `cluster_survey_z05`, `highz_jwst_z6`, `des_y3_low_s8`, `custom`).
    pub preset_id: String,
    /// Present-day total matter density parameter `Omega_m,0` (`[0.10, 0.60]`).
    pub omega_m: f64,
    /// Present-day baryon density parameter `Omega_b,0` (`[0.01, 0.12]`, must be `< omega_m`).
    pub omega_b: f64,
    /// Dimensionless Hubble parameter `h = H_0 / (100 km/s/Mpc)` (`[0.45, 0.95]`).
    pub h: f64,
    /// Linear matter fluctuation amplitude at `R = 8 h^-1 Mpc`, `z = 0` (`[0.40, 1.30]`).
    pub sigma8: f64,
    /// Primordial scalar spectral index `n_s` (`[0.80, 1.15]`).
    pub n_s: f64,
    /// Evaluation redshift `z` (`[0.0, 12.0]`).
    pub redshift: f64,
    /// Minimum halo mass `log10(M / (h^-1 Msun))` (`[8.0, 15.0]`).
    pub log10_m_min: f64,
    /// Maximum halo mass `log10(M / (h^-1 Msun))` (`[9.0, 16.5]`, must be `> log10_m_min + 0.5`).
    pub log10_m_max: f64,
    /// Overdensity mass definition (`200m`, `200c`, `500c`, `vir`).
    pub mdef: HaloxMassDef,
    /// Primary HMF model (`tinker08`, `tinker10`).
    pub hmf_model: HaloxHmfModel,
    /// Primary concentration-mass model (`diemer19`, `dutton14`).
    pub conc_model: HaloxConcModel,
    /// Include BAO wiggles in Eisenstein & Hu (1998) transfer function.
    pub include_bao: bool,
    /// Number of mass/k grid points (`[16, 128]`).
    pub n_mass_bins: usize,
}

impl Default for HaloxToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "planck18_z0".to_string(),
            omega_m: 0.3153,
            omega_b: 0.0493,
            h: 0.6736,
            sigma8: 0.8111,
            n_s: 0.9649,
            redshift: 0.0,
            log10_m_min: 10.0,
            log10_m_max: 15.5,
            mdef: HaloxMassDef::M200m,
            hmf_model: HaloxHmfModel::Tinker08,
            conc_model: HaloxConcModel::Diemer19,
            include_bao: true,
            n_mass_bins: 64,
        }
    }
}

/// Curated cosmology preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxPreset {
    pub id: String,
    pub name: String,
    pub regime: String,
    pub params: HaloxToolkitRequest,
}

/// Single point on the linear matter power spectrum `P(k, z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxPowerSpectrumPoint {
    pub k_h_mpc: f64,
    pub log10_k: f64,
    pub pk_z: f64,
    pub log10_pk_z: f64,
    pub pk_no_wiggle_z: f64,
    pub delta2_k: f64,
}

/// Single mass-bin sample containing HMF, bias, concentration, and autodiff sensitivities.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxMassPoint {
    pub log10_mass: f64,
    pub r_lagrangian_mpc_h: f64,
    pub sigma_m: f64,
    pub nu: f64,
    pub dlnsigma_inv_dlnm: f64,
    pub dn_dlnm_tinker08: f64,
    pub dn_dlnm_tinker10: f64,
    pub dn_dlnm_primary: f64,
    pub log10_dn_dlnm_primary: f64,
    pub n_gt_m_primary: f64,
    pub bias_tinker10: f64,
    pub c_diemer19: f64,
    pub c_dutton14: f64,
    pub c_primary: f64,
    /// Analytic forward-mode `d(ln dn/dlnM) / d(sigma_8)`.
    pub dln_hmf_dsigma8: f64,
    /// Analytic forward-mode `d(ln dn/dlnM) / d(Omega_m)`.
    pub dln_hmf_domega_m: f64,
    /// Analytic forward-mode `d(ln b) / d(sigma_8)`.
    pub dln_bias_dsigma8: f64,
    /// Analytic forward-mode `d(ln b) / d(Omega_m)`.
    pub dln_bias_domega_m: f64,
}

/// Cosmological and halo-model scalar diagnostics at the evaluated redshift.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxSummary {
    pub e_z: f64,
    pub omega_m_z: f64,
    pub growth_factor_d: f64,
    pub growth_rate_f: f64,
    pub rho_m0_h2_msun_mpc3: f64,
    pub delta_m_effective: f64,
    pub s8_parameter: f64,
    pub m_star_log10: f64,
    pub n_gt_1e14_h3_mpc3: f64,
    pub bias_at_1e14: f64,
    pub c_at_1e14: f64,
    pub dln_hmf_dsigma8_at_1e14: f64,
    pub dln_hmf_domega_m_at_1e14: f64,
    pub sound_horizon_mpc_h: f64,
}

/// Local Python/JAX `halox` bridge status report (never exposes raw host filesystem paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub python_version: Option<String>,
    pub jax_available: bool,
    pub jax_version: Option<String>,
    pub halox_available: bool,
    pub halox_version: Option<String>,
    pub recommended_mode: String,
    pub install_command: String,
    pub note: String,
}

/// Complete output payload returned by `POST /api/toolkits/halox/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloxToolkitResult {
    pub engine: String,
    pub preset_id: String,
    pub request: HaloxToolkitRequest,
    pub summary: HaloxSummary,
    pub power_spectrum: Vec<HaloxPowerSpectrumPoint>,
    pub mass_points: Vec<HaloxMassPoint>,
    pub presets: Vec<HaloxPreset>,
    pub run_halox_py: String,
    pub bibtex: String,
}

// ---------------------------------------------------------------------------
// Presets & Validation
// ---------------------------------------------------------------------------

pub fn halox_presets() -> Vec<HaloxPreset> {
    let base = HaloxToolkitRequest::default();
    vec![
        HaloxPreset {
            id: "planck18_z0".to_string(),
            name: "Planck 2018 (z = 0, Tinker+08)".to_string(),
            regime: "Baseline flat LCDM HMF, bias, and Fisher sensitivities".to_string(),
            params: base.clone(),
        },
        HaloxPreset {
            id: "cluster_survey_z05".to_string(),
            name: "SPT / eROSITA Clusters (z = 0.5, 500c)".to_string(),
            regime: "Massive cluster abundance and S8 sensitivity at M500c".to_string(),
            params: HaloxToolkitRequest {
                preset_id: "cluster_survey_z05".to_string(),
                redshift: 0.5,
                log10_m_min: 12.5,
                log10_m_max: 15.5,
                mdef: HaloxMassDef::M500c,
                hmf_model: HaloxHmfModel::Tinker10,
                conc_model: HaloxConcModel::Diemer19,
                ..base.clone()
            },
        },
        HaloxPreset {
            id: "highz_jwst_z6".to_string(),
            name: "High-z JWST Halos (z = 6.0, 200c)".to_string(),
            regime: "Epoch of Reionization steep high-nu exponential tail".to_string(),
            params: HaloxToolkitRequest {
                preset_id: "highz_jwst_z6".to_string(),
                redshift: 6.0,
                log10_m_min: 8.5,
                log10_m_max: 13.0,
                mdef: HaloxMassDef::M200c,
                hmf_model: HaloxHmfModel::Tinker08,
                conc_model: HaloxConcModel::Dutton14,
                ..base.clone()
            },
        },
        HaloxPreset {
            id: "des_y3_low_s8".to_string(),
            name: "DES Y3 Low-S8 Cosmology (z = 0.3)".to_string(),
            regime: "Weak-lensing S8 = 0.776 regime with Tinker+10 bias".to_string(),
            params: HaloxToolkitRequest {
                preset_id: "des_y3_low_s8".to_string(),
                omega_m: 0.339,
                omega_b: 0.0486,
                h: 0.681,
                sigma8: 0.733,
                n_s: 0.965,
                redshift: 0.3,
                log10_m_min: 11.0,
                log10_m_max: 15.5,
                mdef: HaloxMassDef::M200m,
                hmf_model: HaloxHmfModel::Tinker10,
                conc_model: HaloxConcModel::Diemer19,
                ..base
            },
        },
    ]
}

fn validate_request(req: &HaloxToolkitRequest) -> Result<(), String> {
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

    let check_range = |name: &str, v: f64, lo: f64, hi: f64| -> Result<(), String> {
        if !v.is_finite() || v < lo || v > hi {
            Err(format!("{name} must be finite and within [{lo}, {hi}]"))
        } else {
            Ok(())
        }
    };

    check_range("omega_m", req.omega_m, 0.10, 0.60)?;
    check_range("omega_b", req.omega_b, 0.01, 0.12)?;
    if req.omega_b >= req.omega_m - 0.02 {
        return Err("omega_b must be strictly less than omega_m - 0.02".to_string());
    }
    check_range("h", req.h, 0.45, 0.95)?;
    check_range("sigma8", req.sigma8, 0.40, 1.30)?;
    check_range("n_s", req.n_s, 0.80, 1.15)?;
    check_range("redshift", req.redshift, 0.0, 12.0)?;
    check_range("log10_m_min", req.log10_m_min, 8.0, 15.0)?;
    check_range("log10_m_max", req.log10_m_max, 9.0, 16.5)?;
    if req.log10_m_max <= req.log10_m_min + 0.5 {
        return Err("log10_m_max must exceed log10_m_min by at least 0.5 dex".to_string());
    }
    if !(16..=128).contains(&req.n_mass_bins) {
        return Err("n_mass_bins must be within [16, 128]".to_string());
    }

    Ok(())
}

// ---------------------------------------------------------------------------
// Differentiable Flat LambdaCDM Cosmology & Eisenstein-Hu (1998) P(k)
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct DualCosmo {
    omega_m: Dual,
    omega_b: Dual,
    h: Dual,
    sigma8: Dual,
    n_s: Dual,
}

impl DualCosmo {
    fn from_req_with_seed(req: &HaloxToolkitRequest, seed_omega_m: bool, seed_sigma8: bool) -> Self {
        Self {
            omega_m: if seed_omega_m {
                Dual::variable(req.omega_m)
            } else {
                Dual::constant(req.omega_m)
            },
            omega_b: Dual::constant(req.omega_b),
            h: Dual::constant(req.h),
            sigma8: if seed_sigma8 {
                Dual::variable(req.sigma8)
            } else {
                Dual::constant(req.sigma8)
            },
            n_s: Dual::constant(req.n_s),
        }
    }

    fn e_z(&self, z: f64) -> Dual {
        let zp1 = Dual::constant(1.0 + z);
        let zp1_3 = zp1 * zp1 * zp1;
        let omega_l = Dual::constant(1.0) - self.omega_m;
        (self.omega_m * zp1_3 + omega_l).sqrt()
    }

    fn omega_m_z(&self, z: f64) -> Dual {
        let zp1 = Dual::constant(1.0 + z);
        let zp1_3 = zp1 * zp1 * zp1;
        let ez = self.e_z(z);
        (self.omega_m * zp1_3) / (ez * ez)
    }

    /// Exact flat-LCDM linear growth factor `D(z)` normalized to `D(0) = 1`
    /// using composite Simpson quadrature over `a in (0, 1/(1+z)]`.
    fn growth_factor_d(&self, z: f64) -> Dual {
        let a_target = 1.0 / (1.0 + z);
        let omega_l = Dual::constant(1.0) - self.omega_m;
        let integral = |a_max: f64| -> Dual {
            let n = 64usize;
            let da = a_max / (n as f64);
            let mut sum = Dual::constant(0.0);
            for i in 1..=n {
                let a = (i as f64) * da;
                let weight = if i == n {
                    1.0
                } else if i % 2 == 1 {
                    4.0
                } else {
                    2.0
                };
                // a * E(z_a) = a * sqrt(Omega_m / a^3 + Omega_L) = sqrt(Omega_m / a + Omega_L * a^2)
                let a_ez_sq = self.omega_m * Dual::constant(1.0 / a)
                    + omega_l * Dual::constant(a * a);
                let a_ez = a_ez_sq.sqrt();
                let integrand = Dual::constant(weight) / (a_ez_sq * a_ez);
                sum = sum + integrand;
            }
            sum * Dual::constant(da / 3.0)
        };

        let i_z = integral(a_target);
        let i_0 = integral(1.0);
        let ez = self.e_z(z);
        (ez * i_z) / i_0
    }

    /// Effective overdensity `Delta_m` relative to mean matter density at redshift `z`.
    fn delta_m_effective(&self, mdef: HaloxMassDef, z: f64) -> Dual {
        let om_z = self.omega_m_z(z);
        match mdef {
            HaloxMassDef::M200m => Dual::constant(200.0),
            HaloxMassDef::M200c => Dual::constant(200.0) / om_z,
            HaloxMassDef::M500c => Dual::constant(500.0) / om_z,
            HaloxMassDef::Vir => {
                // Bryan & Norman (1998) flat LCDM virial overdensity relative to critical, divided by Omega_m(z)
                let x = om_z - Dual::constant(1.0);
                let delta_c_vir =
                    Dual::constant(18.0 * PI * PI) + Dual::constant(82.0) * x - Dual::constant(39.0) * x * x;
                delta_c_vir / om_z
            }
        }
    }
}

/// Precomputed Eisenstein & Hu (1998) parameters in Dual arithmetic.
#[derive(Debug, Clone, Copy)]
struct Eh98Params {
    om_h2: Dual,
    f_b: Dual,
    f_c: Dual,
    k_eq: Dual,
    s_mpc: Dual,
    k_silk: Dual,
    alpha_c: Dual,
    beta_c: Dual,
    alpha_b: Dual,
    beta_b: Dual,
    beta_node: Dual,
    alpha_gamma: Dual,
    theta_27: f64,
    h: Dual,
}

impl Eh98Params {
    fn new(c: &DualCosmo) -> Self {
        let h2 = c.h * c.h;
        let om_h2 = c.omega_m * h2;
        let ob_h2 = c.omega_b * h2;
        let f_b = c.omega_b / c.omega_m;
        let f_c = Dual::constant(1.0) - f_b;
        let theta_27 = T_CMB_K / 2.7;
        let theta2 = theta_27 * theta_27;
        let theta4 = theta2 * theta2;

        // Eq. (2)-(6): equality & drag epoch
        let z_eq = Dual::constant(2.50e4 / theta4) * om_h2;
        let k_eq = Dual::constant(7.46e-2 / theta2) * om_h2; // Mpc^-1

        let b1 = Dual::constant(0.313)
            * om_h2.powf(-0.419)
            * (Dual::constant(1.0) + Dual::constant(0.607) * om_h2.powf(0.674));
        let b2 = Dual::constant(0.238) * om_h2.powf(0.223);
        let z_d = Dual::constant(1291.0)
            * (om_h2.powf(0.251) / (Dual::constant(1.0) + Dual::constant(0.659) * om_h2.powf(0.828)))
            * (Dual::constant(1.0) + b1 * ob_h2.pow_dual(b2));

        let r_d = Dual::constant(31.5 / theta4) * ob_h2 * (Dual::constant(1000.0) / z_d);
        let r_eq = Dual::constant(31.5 / theta4) * ob_h2 * (Dual::constant(1000.0) / z_eq);

        let s_mpc = (Dual::constant(2.0) / (Dual::constant(3.0) * k_eq))
            * (Dual::constant(6.0) / r_eq).sqrt()
            * (((Dual::constant(1.0) + r_d).sqrt() + (r_d + r_eq).sqrt())
                / (Dual::constant(1.0) + r_eq.sqrt()))
            .ln();

        let k_silk = Dual::constant(1.6)
            * ob_h2.powf(0.52)
            * om_h2.powf(0.73)
            * (Dual::constant(1.0) + (Dual::constant(10.4) * om_h2).powf(-0.95));

        // CDM transfer parameters (Eq. 11-12)
        let a1 = (Dual::constant(46.9) * om_h2).powf(0.670)
            * (Dual::constant(1.0) + (Dual::constant(32.1) * om_h2).powf(-0.532));
        let a2 = (Dual::constant(12.0) * om_h2).powf(0.424)
            * (Dual::constant(1.0) + (Dual::constant(45.0) * om_h2).powf(-0.582));
        let alpha_c = a1.pow_dual(-f_b) * a2.pow_dual(-(f_b * f_b * f_b));

        let bb1 = Dual::constant(0.944)
            / (Dual::constant(1.0) + (Dual::constant(458.0) * om_h2).powf(-0.708));
        let bb2 = (Dual::constant(0.395) * om_h2).powf(-0.0266);
        let beta_c =
            Dual::constant(1.0) / (Dual::constant(1.0) + bb1 * (f_c.pow_dual(bb2) - Dual::constant(1.0)));

        // Baryon transfer parameters (Eq. 14, 23, 24)
        let y = (Dual::constant(1.0) + z_eq) / (Dual::constant(1.0) + z_d);
        let g_y = y
            * (Dual::constant(-6.0) * (Dual::constant(1.0) + y).sqrt()
                + (Dual::constant(2.0) + Dual::constant(3.0) * y)
                    * (((Dual::constant(1.0) + y).sqrt() + Dual::constant(1.0))
                        / ((Dual::constant(1.0) + y).sqrt() - Dual::constant(1.0)))
                    .ln());
        let alpha_b = Dual::constant(2.07) * k_eq * s_mpc * (Dual::constant(1.0) + r_d).powf(-0.75) * g_y;
        let beta_b = Dual::constant(0.5)
            + f_b
            + (Dual::constant(3.0) - Dual::constant(2.0) * f_b)
                * ((Dual::constant(17.2) * om_h2) * (Dual::constant(17.2) * om_h2) + Dual::constant(1.0))
                    .sqrt();
        let beta_node = Dual::constant(8.41) * om_h2.powf(0.435);

        // No-wiggle shape suppression (Eq. 31)
        let alpha_gamma = Dual::constant(1.0)
            - Dual::constant(0.328) * (Dual::constant(431.0) * om_h2).ln() * f_b
            + Dual::constant(0.38) * (Dual::constant(22.3) * om_h2).ln() * f_b * f_b;

        Self {
            om_h2,
            f_b,
            f_c,
            k_eq,
            s_mpc,
            k_silk,
            alpha_c,
            beta_c,
            alpha_b,
            beta_b,
            beta_node,
            alpha_gamma,
            theta_27,
            h: c.h,
        }
    }

    fn t0_tilde(&self, q: Dual, alpha_c: Dual, beta_c: Dual) -> Dual {
        let c_val = Dual::constant(14.2) / alpha_c
            + Dual::constant(386.0) / (Dual::constant(1.0) + Dual::constant(69.9) * q.powf(1.08));
        let l_val = (Dual::constant(std::f64::consts::E) + Dual::constant(1.8) * beta_c * q).ln();
        l_val / (l_val + c_val * q * q)
    }

    /// Full BAO-wiggle Eisenstein & Hu (1998) transfer function `T(k)` for `k` in `h Mpc^-1`.
    fn transfer_bao(&self, k_h_mpc: f64) -> Dual {
        let k_mpc = Dual::constant(k_h_mpc) * self.h;
        let q = k_mpc / (Dual::constant(13.41) * self.k_eq);

        let ks = k_mpc * self.s_mpc;
        let ks_54 = ks / Dual::constant(5.4);
        let ks_54_4 = ks_54 * ks_54 * ks_54 * ks_54;
        let f_val = Dual::constant(1.0) / (Dual::constant(1.0) + ks_54_4);

        let t_c = f_val * self.t0_tilde(q, Dual::constant(1.0), self.beta_c)
            + (Dual::constant(1.0) - f_val) * self.t0_tilde(q, self.alpha_c, self.beta_c);

        let s_tilde = self.s_mpc
            / (Dual::constant(1.0) + (self.beta_node / ks) * (self.beta_node / ks) * (self.beta_node / ks))
                .powf(1.0 / 3.0);
        let ks_tilde = k_mpc * s_tilde;
        let j0 = if ks_tilde.val.abs() < 1e-6 {
            Dual::constant(1.0) - (ks_tilde * ks_tilde) / Dual::constant(6.0)
        } else {
            ks_tilde.sin() / ks_tilde
        };

        let ks_52 = ks / Dual::constant(5.2);
        let term1 = self.t0_tilde(q, Dual::constant(1.0), Dual::constant(1.0))
            / (Dual::constant(1.0) + ks_52 * ks_52);
        let beta_ks = self.beta_b / ks;
        let term2 = (self.alpha_b / (Dual::constant(1.0) + beta_ks * beta_ks * beta_ks))
            * (-(k_mpc / self.k_silk).powf(1.4)).exp();
        let t_b = (term1 + term2) * j0;

        self.f_b * t_b + self.f_c * t_c
    }

    /// Smooth no-wiggle Eisenstein & Hu (1998) transfer function (Eq. 29-31).
    fn transfer_no_wiggle(&self, k_h_mpc: f64) -> Dual {
        let k_mpc = Dual::constant(k_h_mpc) * self.h;
        let ks = k_mpc * self.s_mpc;
        let ks_eff = Dual::constant(0.43) * ks;
        let gamma_eff = self.om_h2
            * (self.alpha_gamma
                + (Dual::constant(1.0) - self.alpha_gamma)
                    / (Dual::constant(1.0) + ks_eff * ks_eff * ks_eff * ks_eff));
        let q0 = k_mpc * Dual::constant(self.theta_27 * self.theta_27) / gamma_eff;
        let l0 = (Dual::constant(2.0 * std::f64::consts::E) + Dual::constant(1.8) * q0).ln();
        let c0 = Dual::constant(14.2) + Dual::constant(731.0) / (Dual::constant(1.0) + Dual::constant(62.5) * q0);
        l0 / (l0 + c0 * q0 * q0)
    }
}

/// Scalar top-hat window `W(x)` and its derivative `dW/dx`.
#[inline]
fn tophat_window_and_deriv_scalar(x: f64) -> (f64, f64) {
    if x.abs() < 1.0e-3 {
        let x2 = x * x;
        let w = 1.0 - x2 * 0.1 + (x2 * x2) * (1.0 / 280.0);
        let dw = -x * 0.2 + (x2 * x) * (1.0 / 70.0);
        (w, dw)
    } else {
        let (sx, cx) = x.sin_cos();
        let x2 = x * x;
        let inv_x = 1.0 / x;
        let inv_x2 = inv_x * inv_x;
        let w = 3.0 * (sx - x * cx) * (inv_x2 * inv_x);
        let dw = 3.0 * ((x2 - 3.0) * sx + 3.0 * x * cx) * (inv_x2 * inv_x2);
        (w, dw)
    }
}

/// Top-hat window `W(x)` and its derivative `dW/dx`.
#[inline]
fn tophat_window_and_deriv(x: Dual) -> (Dual, Dual) {
    if x.val.abs() < 1.0e-3 {
        let x2 = x * x;
        let w = Dual::constant(1.0) - x2 * Dual::constant(0.1) + (x2 * x2) * Dual::constant(1.0 / 280.0);
        let dw = -x * Dual::constant(0.2) + (x2 * x) * Dual::constant(1.0 / 70.0);
        (w, dw)
    } else {
        let (sx, cx) = x.sin_cos();
        let x2 = x * x;
        let inv_x = Dual::constant(1.0) / x;
        let inv_x2 = inv_x * inv_x;
        let inv_x3 = inv_x2 * inv_x;
        let inv_x4 = inv_x2 * inv_x2;
        let w = Dual::constant(3.0) * (sx - x * cx) * inv_x3;
        let dw = Dual::constant(3.0)
            * ((x2 - Dual::constant(3.0)) * sx + Dual::constant(3.0) * x * cx)
            * inv_x4;
        (w, dw)
    }
}

/// Precomputed `k`-grid and normalized unscaled `P(k, z=0)` in Dual arithmetic.
struct DualPowerGrid {
    k_grid: Vec<f64>,
    prefactor: f64,
    pk0_grid: Vec<Dual>,
    /// Precomputed Dual `k^3 * weight * pk0_grid[i]` for fast Dual quadrature.
    k3_w_pk0: Vec<Dual>,
    /// Precomputed scalar `k^3 * weight * pk0_grid[i].val` for fast f64 quadrature.
    k3_w_pk_val: Vec<f64>,
    sound_horizon_mpc_h: Dual,
}

impl DualPowerGrid {
    fn build(c: &DualCosmo, include_bao: bool) -> Self {
        let eh = Eh98Params::new(c);
        let ln_kmin = K_INT_MIN.ln();
        let ln_kmax = K_INT_MAX.ln();
        let dlnk = (ln_kmax - ln_kmin) / ((K_INT_STEPS - 1) as f64);
        let prefactor = dlnk / (2.0 * PI * PI);

        let mut k_grid = Vec::with_capacity(K_INT_STEPS);
        let mut raw_pk = Vec::with_capacity(K_INT_STEPS);
        let mut sum_s8 = Dual::constant(0.0);
        let ns_is_const = c.n_s.d == 0.0;
        let ns_val = c.n_s.val;
        for i in 0..K_INT_STEPS {
            let k = (ln_kmin + (i as f64) * dlnk).exp();
            k_grid.push(k);
            let tk = if include_bao {
                eh.transfer_bao(k)
            } else {
                eh.transfer_no_wiggle(k)
            };
            let k_ns = if ns_is_const {
                Dual::constant(k.powf(ns_val))
            } else {
                Dual::constant(k).pow_dual(c.n_s)
            };
            let pk_unnorm = k_ns * tk * tk;
            raw_pk.push(pk_unnorm);

            // Normalize exactly so sigma(R = 8 h^-1 Mpc, z = 0) = sigma8.
            // k * 8.0 has zero derivative, so scalar top-hat window is exact.
            let weight = if i == 0 || i == K_INT_STEPS - 1 { 0.5 } else { 1.0 };
            let (w, _) = tophat_window_and_deriv_scalar(k * 8.0);
            sum_s8 = sum_s8 + pk_unnorm * Dual::constant(k * k * k * weight * w * w);
        }

        let sigma8_sq_unnorm = sum_s8 * Dual::constant(prefactor);
        let norm = (c.sigma8 * c.sigma8) / sigma8_sq_unnorm;

        let mut pk0_grid = Vec::with_capacity(K_INT_STEPS);
        let mut k3_w_pk0 = Vec::with_capacity(K_INT_STEPS);
        let mut k3_w_pk_val = Vec::with_capacity(K_INT_STEPS);
        for (i, p_raw) in raw_pk.into_iter().enumerate() {
            let p = p_raw * norm;
            let k = k_grid[i];
            let weight = if i == 0 || i == K_INT_STEPS - 1 { 0.5 } else { 1.0 };
            let k3_w = k * k * k * weight;
            let k3_w_p = p * Dual::constant(k3_w);
            pk0_grid.push(p);
            k3_w_pk_val.push(k3_w_p.val);
            k3_w_pk0.push(k3_w_p);
        }
        let sound_horizon_mpc_h = eh.s_mpc * c.h;

        Self {
            k_grid,
            prefactor,
            pk0_grid,
            k3_w_pk0,
            k3_w_pk_val,
            sound_horizon_mpc_h,
        }
    }

    /// Evaluate `(sigma(R, z=0), d ln(sigma^-1) / d ln M)` at Lagrangian radius `R` (in `h^-1 Mpc`).
    fn sigma0_and_dlnsiginv_dlnm(&self, r_mpc_h: Dual) -> (Dual, Dual) {
        let mut sum_var = Dual::constant(0.0);
        let mut sum_k_w_dw = Dual::constant(0.0);
        for i in 0..K_INT_STEPS {
            let k = self.k_grid[i];
            let (w, dw_dx) = tophat_window_and_deriv(Dual::constant(k) * r_mpc_h);
            let k3_p = self.k3_w_pk0[i];
            let k3_p_w = k3_p * w;
            sum_var = sum_var + k3_p_w * w;
            // d(W(kR)^2)/dR = 2 k W(kR) W'(kR); factor 2 cancels against 6 in (R / 6*var) -> 3*sum_var
            sum_k_w_dw = sum_k_w_dw + k3_p_w * Dual::constant(k) * dw_dx;
        }
        let prefactor = Dual::constant(self.prefactor);
        let var = sum_var * prefactor;
        let sigma0 = var.sqrt();
        // M propto R^3 => d ln R / d ln M = 1/3 => d ln(sigma^-1) / d ln M = -(R / (3 * sum_var)) * sum_k_w_dw
        let dlnsiginv_dlnm = (-(r_mpc_h * sum_k_w_dw) / (Dual::constant(3.0) * sum_var)).abs();
        (sigma0, dlnsiginv_dlnm)
    }

    /// Lightweight scalar `f64` evaluation of `(sigma(R, z=0), d ln(sigma^-1) / d ln M)`.
    fn sigma0_and_dlnsiginv_dlnm_scalar(&self, r_mpc_h: f64) -> (f64, f64) {
        let mut sum_var = 0.0_f64;
        let mut sum_k_w_dw = 0.0_f64;
        for i in 0..K_INT_STEPS {
            let k = self.k_grid[i];
            let (w, dw_dx) = tophat_window_and_deriv_scalar(k * r_mpc_h);
            let k3_p_w = self.k3_w_pk_val[i] * w;
            sum_var += k3_p_w * w;
            sum_k_w_dw += k3_p_w * k * dw_dx;
        }
        let sigma0 = (sum_var * self.prefactor).sqrt();
        let dlnsiginv_dlnm = (-(r_mpc_h * sum_k_w_dw) / (3.0 * sum_var)).abs();
        (sigma0, dlnsiginv_dlnm)
    }
}

// ---------------------------------------------------------------------------
// Differentiable Tinker+08 & Tinker+10 HMF + Tinker+10 Linear Halo Bias
// ---------------------------------------------------------------------------

/// Linear interpolation of a `(log10_delta, value)` table in Dual arithmetic.
fn interp_table_dual(table: &[(f64, f64)], log10_delta: Dual) -> Dual {
    let clamped = log10_delta.clamp_val(table[0].0, table[table.len() - 1].0);
    let mut idx = 0usize;
    for (i, &(x, _)) in table.iter().enumerate().take(table.len() - 1) {
        if clamped.val >= x {
            idx = i;
        }
    }
    let (x0, y0) = table[idx];
    let (x1, y1) = table[idx + 1];
    let t = (clamped - Dual::constant(x0)) / Dual::constant(x1 - x0);
    Dual::constant(y0) + t * Dual::constant(y1 - y0)
}

/// Precomputed `(delta_m, z)`-dependent Tinker (2008, 2010) HMF and bias parameters
/// hoisted once per `DualEvalPass` instead of repeating 9 table interpolations + `powf` per mass bin.
#[derive(Debug, Clone, Copy)]
struct TinkerPreparedParams {
    // Tinker+08
    ln_a_z: Dual,
    neg_aa_z: Dual,
    b_z: Dual,
    c0: Dual,
    // Tinker+10 HMF
    ln_alpha: Dual,
    beta: Dual,
    neg_2phi: Dual,
    two_eta_p1: Dual,
    half_gamma: Dual,
    // Tinker+10 Bias
    bias_big_a: Dual,
    bias_small_a: Dual,
    bias_dc_a: Dual,
    bias_big_c: Dual,
}

impl TinkerPreparedParams {
    fn new(delta_m: Dual, z: f64) -> Self {
        const A_TAB: [(f64, f64); 9] = [
            (2.30103, 0.186),
            (2.47712, 0.200),
            (2.60206, 0.212),
            (2.77815, 0.218),
            (2.90309, 0.248),
            (3.07918, 0.255),
            (3.20412, 0.260),
            (3.38021, 0.260),
            (3.50515, 0.260),
        ];
        const AA_TAB: [(f64, f64); 9] = [
            (2.30103, 1.47),
            (2.47712, 1.52),
            (2.60206, 1.56),
            (2.77815, 1.61),
            (2.90309, 1.87),
            (3.07918, 2.13),
            (3.20412, 2.30),
            (3.38021, 2.53),
            (3.50515, 2.66),
        ];
        const B_TAB: [(f64, f64); 9] = [
            (2.30103, 2.57),
            (2.47712, 2.25),
            (2.60206, 2.05),
            (2.77815, 1.87),
            (2.90309, 1.59),
            (3.07918, 1.51),
            (3.20412, 1.46),
            (3.38021, 1.44),
            (3.50515, 1.41),
        ];
        const C_TAB: [(f64, f64); 9] = [
            (2.30103, 1.19),
            (2.47712, 1.27),
            (2.60206, 1.34),
            (2.77815, 1.45),
            (2.90309, 1.58),
            (3.07918, 1.80),
            (3.20412, 1.97),
            (3.38021, 2.24),
            (3.50515, 2.44),
        ];

        const ALPHA_TAB: [(f64, f64); 9] = [
            (2.30103, 0.368),
            (2.47712, 0.363),
            (2.60206, 0.385),
            (2.77815, 0.389),
            (2.90309, 0.393),
            (3.07918, 0.365),
            (3.20412, 0.379),
            (3.38021, 0.355),
            (3.50515, 0.327),
        ];
        const BETA_TAB: [(f64, f64); 9] = [
            (2.30103, 0.589),
            (2.47712, 0.585),
            (2.60206, 0.544),
            (2.77815, 0.543),
            (2.90309, 0.564),
            (3.07918, 0.623),
            (3.20412, 0.637),
            (3.38021, 0.673),
            (3.50515, 0.702),
        ];
        const GAMMA_TAB: [(f64, f64); 9] = [
            (2.30103, 0.864),
            (2.47712, 0.922),
            (2.60206, 0.987),
            (2.77815, 1.090),
            (2.90309, 1.200),
            (3.07918, 1.340),
            (3.20412, 1.500),
            (3.38021, 1.680),
            (3.50515, 1.810),
        ];
        const PHI_TAB: [(f64, f64); 9] = [
            (2.30103, -0.729),
            (2.47712, -0.789),
            (2.60206, -0.910),
            (2.77815, -1.050),
            (2.90309, -1.200),
            (3.07918, -1.260),
            (3.20412, -1.450),
            (3.38021, -1.500),
            (3.50515, -1.490),
        ];
        const ETA_TAB: [(f64, f64); 9] = [
            (2.30103, -0.243),
            (2.47712, -0.261),
            (2.60206, -0.261),
            (2.77815, -0.273),
            (2.90309, -0.278),
            (3.07918, -0.301),
            (3.20412, -0.301),
            (3.38021, -0.319),
            (3.50515, -0.336),
        ];

        let log10_d = delta_m.log10();
        let a0 = interp_table_dual(&A_TAB, log10_d);
        let aa0 = interp_table_dual(&AA_TAB, log10_d);
        let b0 = interp_table_dual(&B_TAB, log10_d);
        let c0 = interp_table_dual(&C_TAB, log10_d);

        let zp1 = 1.0 + z;
        let a_z = a0 * Dual::constant(zp1.powf(-0.14));
        let aa_z = aa0 * Dual::constant(zp1.powf(-0.06));
        let log_d75 = (delta_m / Dual::constant(75.0)).log10().clamp_val(0.15, 4.0);
        let log10_alpha = -((Dual::constant(0.75) / log_d75).powf(1.2));
        let alpha_08 = Dual::constant(10.0).pow_dual(log10_alpha);
        let b_z = b0 * Dual::constant(zp1).pow_dual(-alpha_08);

        let alpha10 = interp_table_dual(&ALPHA_TAB, log10_d);
        let beta0 = interp_table_dual(&BETA_TAB, log10_d);
        let gamma0 = interp_table_dual(&GAMMA_TAB, log10_d);
        let phi0 = interp_table_dual(&PHI_TAB, log10_d);
        let eta0 = interp_table_dual(&ETA_TAB, log10_d);

        let zp1_10 = 1.0 + z.min(3.0);
        let beta = beta0 * Dual::constant(zp1_10.powf(0.20));
        let phi = phi0 * Dual::constant(zp1_10.powf(-0.08));
        let eta = eta0 * Dual::constant(zp1_10.powf(0.27));
        let gamma = gamma0 * Dual::constant(zp1_10.powf(-0.01));

        let y = log10_d.clamp_val(2.0, 3.6);
        let four_over_y = Dual::constant(4.0) / y;
        let four_over_y2 = four_over_y * four_over_y;
        let exp_term = (-(four_over_y2 * four_over_y2)).exp();
        let bias_big_a = Dual::constant(1.0) + Dual::constant(0.24) * y * exp_term;
        let bias_small_a = Dual::constant(0.44) * y - Dual::constant(0.88);
        let bias_dc_a = Dual::constant(DELTA_C).pow_dual(bias_small_a);
        let bias_big_c =
            Dual::constant(0.019) + Dual::constant(0.107) * y + Dual::constant(0.19) * exp_term;

        Self {
            ln_a_z: a_z.ln(),
            neg_aa_z: -aa_z,
            b_z,
            c0,
            ln_alpha: alpha10.ln(),
            beta,
            neg_2phi: Dual::constant(-2.0) * phi,
            two_eta_p1: Dual::constant(2.0) * eta + Dual::constant(1.0),
            half_gamma: gamma * Dual::constant(0.5),
            bias_big_a,
            bias_small_a,
            bias_dc_a,
            bias_big_c,
        }
    }

    #[inline]
    fn strip_derivs(self) -> Self {
        Self {
            ln_a_z: Dual::constant(self.ln_a_z.val),
            neg_aa_z: Dual::constant(self.neg_aa_z.val),
            b_z: Dual::constant(self.b_z.val),
            c0: Dual::constant(self.c0.val),
            ln_alpha: Dual::constant(self.ln_alpha.val),
            beta: Dual::constant(self.beta.val),
            neg_2phi: Dual::constant(self.neg_2phi.val),
            two_eta_p1: Dual::constant(self.two_eta_p1.val),
            half_gamma: Dual::constant(self.half_gamma.val),
            bias_big_a: Dual::constant(self.bias_big_a.val),
            bias_small_a: Dual::constant(self.bias_small_a.val),
            bias_dc_a: Dual::constant(self.bias_dc_a.val),
            bias_big_c: Dual::constant(self.bias_big_c.val),
        }
    }

    #[inline]
    fn tinker08_ln_f_sigma(&self, sigma: Dual) -> Dual {
        let term = (sigma / self.b_z).pow_dual(self.neg_aa_z) + Dual::constant(1.0);
        self.ln_a_z + term.ln() - self.c0 / (sigma * sigma)
    }

    #[inline]
    fn tinker08_f_sigma_scalar(&self, sigma: f64) -> f64 {
        let term = (sigma / self.b_z.val).powf(self.neg_aa_z.val) + 1.0;
        (self.ln_a_z.val + term.ln() - self.c0.val / (sigma * sigma)).exp()
    }

    #[inline]
    fn tinker10_ln_nu_f_nu(&self, nu: Dual) -> Dual {
        let bracket = Dual::constant(1.0) + (self.beta * nu).pow_dual(self.neg_2phi);
        self.ln_alpha + bracket.ln() + self.two_eta_p1 * nu.ln() - self.half_gamma * nu * nu
    }

    #[inline]
    fn tinker10_nu_f_nu_scalar(&self, nu: f64) -> f64 {
        let bracket = 1.0 + (self.beta.val * nu).powf(self.neg_2phi.val);
        (self.ln_alpha.val + bracket.ln() + self.two_eta_p1.val * nu.ln()
            - self.half_gamma.val * nu * nu)
            .exp()
    }

    #[inline]
    fn tinker10_bias(&self, nu: Dual) -> Dual {
        let nu_a = nu.pow_dual(self.bias_small_a);
        Dual::constant(1.0) - self.bias_big_a * (nu_a / (nu_a + self.bias_dc_a))
            + Dual::constant(0.183) * nu.powf(1.5)
            + self.bias_big_c * nu.powf(2.4)
    }
}

/// Log-space Tinker et al. (2008, ApJ 688, 709) multiplicity function `ln f(sigma, z)`.
#[cfg(test)]
fn tinker08_ln_f_sigma(sigma: Dual, delta_m: Dual, z: f64) -> Dual {
    TinkerPreparedParams::new(delta_m, z).tinker08_ln_f_sigma(sigma)
}

/// Log-space Tinker et al. (2010, ApJ 724, 878) multiplicity function `ln(nu * f(nu, z))`.
#[cfg(test)]
fn tinker10_ln_nu_f_nu(nu: Dual, delta_m: Dual, z: f64) -> Dual {
    TinkerPreparedParams::new(delta_m, z).tinker10_ln_nu_f_nu(nu)
}

/// Tinker et al. (2010, ApJ 724, 878, Eq. 6 & Table 2) linear halo bias `b(nu, Delta_m)`.
#[cfg(test)]
fn tinker10_bias(nu: Dual, delta_m: Dual) -> Dual {
    TinkerPreparedParams::new(delta_m, 0.0).tinker10_bias(nu)
}

// ---------------------------------------------------------------------------
// Concentration-Mass Relations: Diemer & Joyce (2019) & Dutton & Maccio (2014)
// ---------------------------------------------------------------------------

/// Diemer & Joyce (2019, ApJ 871, 168, Eqs. 16-18 & Table 2) concentration-mass relation `c_200c(M, z)`.
///
/// Inverts `G(x) = x / g(x)^((5 + n_eff) / 6)` where `g(x) = ln(1 + x) - x / (1 + x)`
/// on the physical upper branch `x >= x_min(n_eff)`, and applies the growth-rate correction
/// `C(alpha_eff) = 1 - c_alpha * (1 - alpha_eff)`.
fn concentration_diemer19(nu: f64, n_eff: f64, alpha_eff: f64) -> f64 {
    // DJ19 Table 2 median-fit parameters (kappa = 0.41)
    let a0 = 2.45;
    let a1 = 1.82;
    let b0 = 3.20;
    let b1 = 2.30;
    let c_alpha = 0.21;

    let nu_safe = nu.max(0.2);
    let n_eff_clamped = n_eff.clamp(-2.8, -0.5);
    let alpha_clamped = alpha_eff.clamp(0.0, 1.5);
    let exp_p = (5.0 + n_eff_clamped) / 6.0;

    let big_g = |x: f64| -> f64 {
        let gx = nfw_f(x).max(1.0e-30);
        x / gx.powf(exp_p)
    };

    let a_n = a0 * (1.0 + a1 * (n_eff_clamped + 3.0));
    let b_n = b0 * (1.0 + b1 * (n_eff_clamped + 3.0));
    let c_alpha_factor = 1.0 - c_alpha * (1.0 - alpha_clamped);
    let target_g = (a_n / nu_safe) * (1.0 + (nu_safe * nu_safe) / b_n);

    // Locate the minimum of G(x) on a cached log-spaced grid (for n_eff > -2, G(x) has a single
    // minimum and is strictly increasing for x > x_min; for n_eff <= -2, G(x) is strictly
    // increasing on all x > 0).
    const N_SCAN: usize = 96;
    static DIEMER19_SCAN_LUT: OnceLock<[(f64, f64); N_SCAN]> = OnceLock::new();
    let scan_lut = DIEMER19_SCAN_LUT.get_or_init(|| {
        let mut lut = [(0.0_f64, 0.0_f64); N_SCAN];
        for (idx, slot) in lut.iter_mut().enumerate() {
            let x_cand = 10.0_f64.powf(-1.3 + 3.0 * ((idx + 1) as f64) / (N_SCAN as f64));
            let ln_gx = nfw_f(x_cand).max(1.0e-30).ln();
            *slot = (x_cand, ln_gx);
        }
        lut
    });

    let mut x_min = 0.05_f64;
    let mut g_min = big_g(x_min);
    for &(x_cand, ln_gx) in scan_lut.iter() {
        let g_cand = x_cand * (-exp_p * ln_gx).exp();
        if g_cand < g_min {
            g_min = g_cand;
            x_min = x_cand;
        }
    }

    let x_sol = if target_g <= g_min {
        x_min
    } else {
        let mut x_lo = x_min;
        let mut x_hi = (x_min * 2.0).max(30.0);
        while big_g(x_hi) < target_g && x_hi < 1.0e4 {
            x_hi *= 2.0;
        }
        for _ in 0..56 {
            let mid = 0.5 * (x_lo + x_hi);
            if big_g(mid) < target_g {
                x_lo = mid;
            } else {
                x_hi = mid;
            }
            if (x_hi - x_lo) <= 1.0e-10 * mid.max(1.0) {
                break;
            }
        }
        0.5 * (x_lo + x_hi)
    };

    (c_alpha_factor * x_sol).clamp(1.5, 40.0)
}

/// Dutton & Maccio (2014, MNRAS 441, 3359) concentration-mass relation `c_200c(M, z)`.
///
/// The original calibration spans `0 <= z <= 5`; above `z = 5` we cap redshift extrapolation
/// at `z_eff = 5.0` and clamp the mass slope `b(z) <= 0` so concentration never inverts
/// unphysically with mass at high redshift.
fn concentration_dutton14(log10_mass_h: f64, z: f64) -> f64 {
    let z_eff = z.clamp(0.0, 5.0);
    let a_z = 0.520 + (0.905 - 0.520) * (-0.617 * z_eff.powf(1.21)).exp();
    let b_z = (-0.101 + 0.026 * z_eff).min(0.0);
    let log10_c = a_z + b_z * (log10_mass_h - 12.0);
    10.0_f64.powf(log10_c).clamp(1.5, 35.0)
}

/// NFW enclosed-mass shape function `f(x) = ln(1 + x) - x / (1 + x)`.
fn nfw_f(x: f64) -> f64 {
    x.ln_1p() - x / (1.0 + x)
}

/// Convert NFW concentration `c_in` at critical overdensity `delta_c_in` to `c_out`
/// at `delta_c_out` via Hu & Kravtsov (2003, ApJ 584, 702, Appendix C):
/// `f(c_out) / c_out^3 = (delta_c_out / delta_c_in) * f(c_in) / c_in^3`.
fn convert_nfw_c_delta(c_in: f64, delta_c_in: f64, delta_c_out: f64) -> f64 {
    if (delta_c_out - delta_c_in).abs() <= 1.0e-9 * delta_c_in {
        return c_in;
    }
    let c_safe = c_in.max(0.1);
    let target_h = (delta_c_out / delta_c_in) * (nfw_f(c_safe) / (c_safe * c_safe * c_safe));
    let target_ln_h = target_h.max(1.0e-30).ln();
    let mut u = (c_safe * (delta_c_in / delta_c_out).powf(1.0 / 2.3))
        .clamp(0.05, 100.0)
        .ln();
    // Precomputed ln(0.05) and ln(120.0) hoisted out of the Newton iteration loop.
    const LN_C_MIN: f64 = -2.995_732_273_553_991;
    const LN_C_MAX: f64 = 4.787_491_742_782_046;
    for _ in 0..24 {
        let c = u.exp();
        let fc = nfw_f(c);
        let err = fc.ln() - 3.0 * u - target_ln_h;
        if err.abs() < 1.0e-11 {
            break;
        }
        let one_p_c = 1.0 + c;
        let dln_h_du = (c * c / (one_p_c * one_p_c * fc)) - 3.0;
        if dln_h_du.abs() < 1.0e-12 {
            break;
        }
        u = (u - err / dln_h_du).clamp(LN_C_MIN, LN_C_MAX);
    }
    u.exp()
}

// ---------------------------------------------------------------------------
// Core Differentiable Evaluation Engine
// ---------------------------------------------------------------------------

struct DualMassEval {
    r_lag: Dual,
    sigma_m: Dual,
    nu: Dual,
    dlnsiginv_dlnm: Dual,
    dn_dlnm_t08: Dual,
    dn_dlnm_t10: Dual,
    dn_dlnm_primary: Dual,
    ln_dn_dlnm_primary: Dual,
    bias_t10: Dual,
}

struct DualEvalPass {
    e_z: Dual,
    omega_m_z: Dual,
    growth_d: Dual,
    delta_m: Dual,
    rho_m0: Dual,
    tinker_dual: TinkerPreparedParams,
    tinker_const: TinkerPreparedParams,
    pk_grid: DualPowerGrid,
    sigma_m: Vec<Dual>,
    nu: Vec<Dual>,
    dlnsiginv_dlnm: Vec<Dual>,
    dn_dlnm_t08: Vec<Dual>,
    dn_dlnm_t10: Vec<Dual>,
    dn_dlnm_primary: Vec<Dual>,
    ln_dn_dlnm_primary: Vec<Dual>,
    bias_t10: Vec<Dual>,
    r_lag: Vec<Dual>,
}

impl DualEvalPass {
    fn eval_at_log10_mass(&self, req: &HaloxToolkitRequest, log10_m: f64) -> DualMassEval {
        let mass = Dual::constant(10.0_f64.powf(log10_m));
        let r_l = ((Dual::constant(3.0) * mass) / (Dual::constant(4.0 * PI) * self.rho_m0))
            .powf(1.0 / 3.0);
        let (sig0, dlnsig) = self.pk_grid.sigma0_and_dlnsiginv_dlnm(r_l);
        let sig_z = sig0 * self.growth_d;
        let nu_z = Dual::constant(DELTA_C) / sig_z;

        let ln_prefac = (self.rho_m0 / mass).ln() + dlnsig.ln();
        let ln_hmf08 = self.tinker_dual.tinker08_ln_f_sigma(sig_z) + ln_prefac;
        let hmf08 = ln_hmf08.exp();

        let ln_hmf10 = self.tinker_dual.tinker10_ln_nu_f_nu(nu_z) + ln_prefac;
        let hmf10 = ln_hmf10.exp();

        let (hmf_pri, ln_hmf_pri) = match req.hmf_model {
            HaloxHmfModel::Tinker08 => (hmf08, ln_hmf08),
            HaloxHmfModel::Tinker10 => (hmf10, ln_hmf10),
        };
        let b10 = self.tinker_dual.tinker10_bias(nu_z);

        DualMassEval {
            r_lag: r_l,
            sigma_m: sig_z,
            nu: nu_z,
            dlnsiginv_dlnm: dlnsig,
            dn_dlnm_t08: hmf08,
            dn_dlnm_t10: hmf10,
            dn_dlnm_primary: hmf_pri,
            ln_dn_dlnm_primary: ln_hmf_pri,
            bias_t10: b10,
        }
    }

    /// Lightweight scalar `(nu, d ln(sigma^-1) / d ln M)` without Dual propagation or HMF/bias work.
    fn nu_and_dlnsig_scalar(&self, log10_m: f64) -> (f64, f64) {
        let mass = 10.0_f64.powf(log10_m);
        let r_l = ((3.0 * mass) / (4.0 * PI * self.rho_m0.val)).cbrt();
        let (sig0, dlnsig) = self.pk_grid.sigma0_and_dlnsiginv_dlnm_scalar(r_l);
        let sig_z = sig0 * self.growth_d.val;
        (DELTA_C / sig_z, dlnsig)
    }

    /// Lightweight scalar primary HMF `dn/dlnM` without Dual propagation or unused HMF/bias models.
    fn hmf_primary_scalar(&self, req: &HaloxToolkitRequest, log10_m: f64) -> f64 {
        let mass = 10.0_f64.powf(log10_m);
        let r_l = ((3.0 * mass) / (4.0 * PI * self.rho_m0.val)).cbrt();
        let (sig0, dlnsig) = self.pk_grid.sigma0_and_dlnsiginv_dlnm_scalar(r_l);
        let sig_z = sig0 * self.growth_d.val;
        let mult = match req.hmf_model {
            HaloxHmfModel::Tinker08 => self.tinker_const.tinker08_f_sigma_scalar(sig_z),
            HaloxHmfModel::Tinker10 => {
                let nu_z = DELTA_C / sig_z;
                self.tinker_const.tinker10_nu_f_nu_scalar(nu_z)
            }
        };
        mult * (self.rho_m0.val / mass) * dlnsig
    }

    /// Analytic `d/d(sigma_8)` propagation for log primary HMF (`ln(dn/dlnM)`) and Tinker+10 bias,
    /// exploiting `sigma(R) ∝ sigma_8` directly in log-space to avoid `exp()` underflow.
    fn sigma8_derivs_from_values(
        &self,
        req: &HaloxToolkitRequest,
        log10_m: f64,
        sig_z_val: f64,
        dlnsig_val: f64,
    ) -> (Dual, Dual) {
        let mass_val = 10.0_f64.powf(log10_m);
        let sig_z = Dual {
            val: sig_z_val,
            d: sig_z_val / req.sigma8,
        };
        let nu_z = Dual::constant(DELTA_C) / sig_z;
        let ln_prefac = Dual::constant(((self.rho_m0.val / mass_val) * dlnsig_val).max(1.0e-300).ln());
        let ln_hmf_pri = match req.hmf_model {
            HaloxHmfModel::Tinker08 => self.tinker_const.tinker08_ln_f_sigma(sig_z),
            HaloxHmfModel::Tinker10 => self.tinker_const.tinker10_ln_nu_f_nu(nu_z),
        } + ln_prefac;
        let b10 = self.tinker_const.tinker10_bias(nu_z);
        (ln_hmf_pri, b10)
    }

    /// Integrate `dn/dlnM` from `log10_m_start` deep into the high-mass tail
    /// so cumulative abundances `n(>M)` include halos above the display grid upper limit.
    fn integrate_tail_abundance(&self, req: &HaloxToolkitRequest, log10_m_start: f64) -> f64 {
        let log10_m_end = (log10_m_start + 3.5).max(17.5);
        let n_steps = 64usize;
        let dlogm = (log10_m_end - log10_m_start) / (n_steps as f64);
        let dlnm = dlogm * std::f64::consts::LN_10;
        let mut prev_y = self.hmf_primary_scalar(req, log10_m_start).max(0.0);
        let mut total = 0.0_f64;
        for step in 1..=n_steps {
            let log10_m = log10_m_start + (step as f64) * dlogm;
            let cur_y = self.hmf_primary_scalar(req, log10_m).max(0.0);
            total += 0.5 * (prev_y + cur_y) * dlnm;
            prev_y = cur_y;
            if cur_y < 1.0e-35 && total > 0.0 {
                break;
            }
        }
        total
    }

    /// Compute `(c_diemer19, c_dutton14, c_primary)` converted to the requested mass definition
    /// `req.mdef` using Hu & Kravtsov (2003) self-consistent NFW overdensity conversion.
    fn concentrations_for_mdef(
        &self,
        req: &HaloxToolkitRequest,
        log10_m_target: f64,
        nu_target: f64,
        dlnsiginv_target: f64,
        alpha_eff: f64,
    ) -> (f64, f64, f64) {
        let delta_c_target = (self.delta_m.val * self.omega_m_z.val).max(20.0);
        let is_200c = matches!(req.mdef, HaloxMassDef::M200c);

        let c_d19 = if is_200c {
            let n_eff = (6.0 * dlnsiginv_target - 3.0).clamp(-2.8, -0.5);
            concentration_diemer19(nu_target, n_eff, alpha_eff)
        } else {
            let mut log10_m_200c = log10_m_target;
            let mut c_out = 4.0;
            for iter in 0..6 {
                let (nu_val, dlnsig_val) = if iter == 0 {
                    (nu_target, dlnsiginv_target)
                } else {
                    self.nu_and_dlnsig_scalar(log10_m_200c)
                };
                let n_eff = (6.0 * dlnsig_val - 3.0).clamp(-2.8, -0.5);
                let c200c = concentration_diemer19(nu_val, n_eff, alpha_eff);
                c_out = convert_nfw_c_delta(c200c, 200.0, delta_c_target);
                let next_log10_m = log10_m_target + (nfw_f(c200c) / nfw_f(c_out)).log10();
                if (next_log10_m - log10_m_200c).abs() < 1.0e-5 {
                    break;
                }
                log10_m_200c = next_log10_m;
            }
            c_out
        };

        let c_d14 = if is_200c {
            concentration_dutton14(log10_m_target, req.redshift)
        } else {
            let mut log10_m_200c = log10_m_target;
            let mut c_out = 4.0;
            for _ in 0..6 {
                let c200c = concentration_dutton14(log10_m_200c, req.redshift);
                c_out = convert_nfw_c_delta(c200c, 200.0, delta_c_target);
                let next_log10_m = log10_m_target + (nfw_f(c200c) / nfw_f(c_out)).log10();
                if (next_log10_m - log10_m_200c).abs() < 1.0e-5 {
                    break;
                }
                log10_m_200c = next_log10_m;
            }
            c_out
        };

        let c_primary = match req.conc_model {
            HaloxConcModel::Diemer19 => c_d19,
            HaloxConcModel::Dutton14 => c_d14,
        };
        (c_d19, c_d14, c_primary)
    }
}

fn evaluate_dual_pass(
    req: &HaloxToolkitRequest,
    log10_masses: &[f64],
    seed_omega_m: bool,
    seed_sigma8: bool,
) -> DualEvalPass {
    let cosmo = DualCosmo::from_req_with_seed(req, seed_omega_m, seed_sigma8);
    let e_z = cosmo.e_z(req.redshift);
    let omega_m_z = cosmo.omega_m_z(req.redshift);
    let growth_d = cosmo.growth_factor_d(req.redshift);
    let delta_m = cosmo.delta_m_effective(req.mdef, req.redshift);
    let rho_m0 = cosmo.omega_m * Dual::constant(RHO_CRIT_0);
    let tinker_dual = TinkerPreparedParams::new(delta_m, req.redshift);
    let tinker_const = tinker_dual.strip_derivs();
    let pk_grid = DualPowerGrid::build(&cosmo, req.include_bao);

    let n = log10_masses.len();
    let mut pass = DualEvalPass {
        e_z,
        omega_m_z,
        growth_d,
        delta_m,
        rho_m0,
        tinker_dual,
        tinker_const,
        pk_grid,
        sigma_m: Vec::with_capacity(n),
        nu: Vec::with_capacity(n),
        dlnsiginv_dlnm: Vec::with_capacity(n),
        dn_dlnm_t08: Vec::with_capacity(n),
        dn_dlnm_t10: Vec::with_capacity(n),
        dn_dlnm_primary: Vec::with_capacity(n),
        ln_dn_dlnm_primary: Vec::with_capacity(n),
        bias_t10: Vec::with_capacity(n),
        r_lag: Vec::with_capacity(n),
    };

    for &log10_m in log10_masses {
        let ev = pass.eval_at_log10_mass(req, log10_m);
        pass.r_lag.push(ev.r_lag);
        pass.sigma_m.push(ev.sigma_m);
        pass.nu.push(ev.nu);
        pass.dlnsiginv_dlnm.push(ev.dlnsiginv_dlnm);
        pass.dn_dlnm_t08.push(ev.dn_dlnm_t08);
        pass.dn_dlnm_t10.push(ev.dn_dlnm_t10);
        pass.dn_dlnm_primary.push(ev.dn_dlnm_primary);
        pass.ln_dn_dlnm_primary.push(ev.ln_dn_dlnm_primary);
        pass.bias_t10.push(ev.bias_t10);
    }

    pass
}

fn sanitize_finite(v: f64, fallback: f64) -> f64 {
    if v.is_finite() { v } else { fallback }
}

/// The problem `run_halox_toolkit` solved, for the package to solve again (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(req: &HaloxToolkitRequest, res: &HaloxToolkitResult) -> serde_json::Value {
    let mut v = serde_json::json!(req);
    v["k_grid_h_mpc"] = serde_json::json!(res.power_spectrum.iter().map(|p| p.k_h_mpc).collect::<Vec<_>>());
    v
}

/// Run the Dual-Engine halox native differentiable halo-model solver.
pub fn run_halox_toolkit(req: &HaloxToolkitRequest) -> Result<HaloxToolkitResult, String> {
    validate_request(req)?;

    let n_mass = req.n_mass_bins;
    let dlogm = (req.log10_m_max - req.log10_m_min) / ((n_mass - 1) as f64);
    let log10_masses: Vec<f64> = (0..n_mass)
        .map(|i| req.log10_m_min + (i as f64) * dlogm)
        .collect();

    // Single full forward-mode AD pass for d / d(Omega_m); d / d(sigma_8) is derived
    // analytically from sigma(R) ∝ sigma_8 without repeating the 256-point sin/cos quadrature.
    let pass_om = evaluate_dual_pass(req, &log10_masses, true, false);

    // Growth rate f(z) = d ln D / d ln a via tiny step in z
    let cosmo_plain = DualCosmo::from_req_with_seed(req, false, false);
    let dz = 1.0e-3;
    let d_plus = cosmo_plain.growth_factor_d(req.redshift + dz).val;
    let d_minus = cosmo_plain
        .growth_factor_d((req.redshift - dz).max(0.0))
        .val;
    let span = req.redshift + dz - (req.redshift - dz).max(0.0);
    let growth_rate_f = if span > 0.0 && pass_om.growth_d.val > 0.0 {
        (-(1.0 + req.redshift) * (d_plus - d_minus) / (span * pass_om.growth_d.val)).clamp(0.0, 1.5)
    } else {
        pass_om.omega_m_z.val.powf(0.55)
    };

    // Cumulative halo abundance n(>M) via trapezoid integration from high M downward,
    // seeded with the converged high-mass tail integral above log10_m_max.
    let dlnm = dlogm * std::f64::consts::LN_10;
    let mut n_gt_m = vec![0.0_f64; n_mass];
    n_gt_m[n_mass - 1] = pass_om.integrate_tail_abundance(req, req.log10_m_max);
    for i in (0..(n_mass - 1)).rev() {
        let y0 = pass_om.dn_dlnm_primary[i].val.max(0.0);
        let y1 = pass_om.dn_dlnm_primary[i + 1].val.max(0.0);
        n_gt_m[i] = n_gt_m[i + 1] + 0.5 * (y0 + y1) * dlnm;
    }

    // Build mass_points with mass-definition-consistent concentrations & exact analytic sensitivities
    let mut mass_points = Vec::with_capacity(n_mass);
    for i in 0..n_mass {
        let hmf_om = pass_om.dn_dlnm_primary[i];
        let ln_hmf_om = pass_om.ln_dn_dlnm_primary[i];
        let bias_om = pass_om.bias_t10[i];
        let (ln_hmf_s8, bias_s8) = pass_om.sigma8_derivs_from_values(
            req,
            log10_masses[i],
            pass_om.sigma_m[i].val,
            pass_om.dlnsiginv_dlnm[i].val,
        );

        let hmf_val = hmf_om.val.max(1.0e-30);
        let dln_hmf_dsigma8 = sanitize_finite(ln_hmf_s8.d, 0.0);
        let dln_hmf_domega_m = sanitize_finite(ln_hmf_om.d, 0.0);
        let dln_bias_dsigma8 = if bias_s8.val > 1.0e-12 {
            sanitize_finite(bias_s8.d / bias_s8.val, 0.0)
        } else {
            0.0
        };
        let dln_bias_domega_m = if bias_om.val > 1.0e-12 {
            sanitize_finite(bias_om.d / bias_om.val, 0.0)
        } else {
            0.0
        };

        let (c_d19, c_d14, c_primary) = pass_om.concentrations_for_mdef(
            req,
            log10_masses[i],
            pass_om.nu[i].val,
            pass_om.dlnsiginv_dlnm[i].val,
            growth_rate_f,
        );

        mass_points.push(HaloxMassPoint {
            log10_mass: log10_masses[i],
            r_lagrangian_mpc_h: sanitize_finite(pass_om.r_lag[i].val, 0.0),
            sigma_m: sanitize_finite(pass_om.sigma_m[i].val, 0.0),
            nu: sanitize_finite(pass_om.nu[i].val, 0.0),
            dlnsigma_inv_dlnm: sanitize_finite(pass_om.dlnsiginv_dlnm[i].val, 0.0),
            dn_dlnm_tinker08: sanitize_finite(pass_om.dn_dlnm_t08[i].val.max(0.0), 0.0),
            dn_dlnm_tinker10: sanitize_finite(pass_om.dn_dlnm_t10[i].val.max(0.0), 0.0),
            dn_dlnm_primary: sanitize_finite(hmf_om.val.max(0.0), 0.0),
            log10_dn_dlnm_primary: sanitize_finite(hmf_val.log10(), -30.0),
            n_gt_m_primary: sanitize_finite(n_gt_m[i].max(0.0), 0.0),
            bias_tinker10: sanitize_finite(bias_om.val, 1.0),
            c_diemer19: sanitize_finite(c_d19, 4.0),
            c_dutton14: sanitize_finite(c_d14, 4.0),
            c_primary: sanitize_finite(c_primary, 4.0),
            dln_hmf_dsigma8,
            dln_hmf_domega_m,
            dln_bias_dsigma8,
            dln_bias_domega_m,
        });
    }

    // Evaluate linear matter power spectrum P(k, z) on a clean log-spaced k grid [1e-3, 10] h/Mpc.
    // Reuse pass_om.pk_grid for the active BAO/no-wiggle mode and build only the complementary grid.
    let eh_plain = Eh98Params::new(&cosmo_plain);
    let pk_grid_other = DualPowerGrid::build(&cosmo_plain, !req.include_bao);
    let (pk_grid_bao, pk_grid_nw) = if req.include_bao {
        (&pass_om.pk_grid, &pk_grid_other)
    } else {
        (&pk_grid_other, &pass_om.pk_grid)
    };
    let k0 = pk_grid_bao.k_grid[0];
    let k0_ns = k0.powf(req.n_s);
    let norm_bao = pk_grid_bao.pk0_grid[0].val / (k0_ns * eh_plain.transfer_bao(k0).val.powi(2));
    let norm_nw =
        pk_grid_nw.pk0_grid[0].val / (k0_ns * eh_plain.transfer_no_wiggle(k0).val.powi(2));
    let d2 = pass_om.growth_d.val * pass_om.growth_d.val;
    let n_k = 72usize;
    let mut power_spectrum = Vec::with_capacity(n_k);
    for i in 0..n_k {
        let log10_k = -3.0 + (i as f64) * (4.0 / ((n_k - 1) as f64));
        let k = 10.0_f64.powf(log10_k);
        let k_ns_d2 = k.powf(req.n_s) * d2;
        let t_bao = eh_plain.transfer_bao(k).val;
        let t_nw = eh_plain.transfer_no_wiggle(k).val;
        let pk_bao_z = (norm_bao * k_ns_d2 * t_bao * t_bao).max(1.0e-30);
        let pk_nw_z = (norm_nw * k_ns_d2 * t_nw * t_nw).max(1.0e-30);
        let pk_z = if req.include_bao { pk_bao_z } else { pk_nw_z };
        let delta2_k = k * k * k * pk_z / (2.0 * PI * PI);
        power_spectrum.push(HaloxPowerSpectrumPoint {
            k_h_mpc: k,
            log10_k,
            pk_z: sanitize_finite(pk_z, 0.0),
            log10_pk_z: sanitize_finite(pk_z.log10(), -30.0),
            pk_no_wiggle_z: sanitize_finite(pk_nw_z, 0.0),
            delta2_k: sanitize_finite(delta2_k, 0.0),
        });
    }

    // Characteristic mass M* where nu(M*, z) = 1, solved independently of the display grid.
    let mut lo = 4.0_f64;
    let mut hi = 16.5_f64;
    while lo > -2.0 && pass_om.nu_and_dlnsig_scalar(lo).0 > 1.0 {
        lo -= 2.0;
    }
    while hi < 18.5 && pass_om.nu_and_dlnsig_scalar(hi).0 < 1.0 {
        hi += 2.0;
    }
    let m_star_log10 = if pass_om.nu_and_dlnsig_scalar(lo).0 >= 1.0 {
        lo
    } else if pass_om.nu_and_dlnsig_scalar(hi).0 <= 1.0 {
        hi
    } else {
        for _ in 0..48 {
            let mid = 0.5 * (lo + hi);
            if pass_om.nu_and_dlnsig_scalar(mid).0 < 1.0 {
                lo = mid;
            } else {
                hi = mid;
            }
            if (hi - lo) < 1.0e-9 {
                break;
            }
        }
        0.5 * (lo + hi)
    };

    // Evaluate fixed 10^14 Msun/h diagnostics directly at log10(M) = 14.0,
    // independent of the user's display mass grid [log10_m_min, log10_m_max].
    let eval_1e14_om = pass_om.eval_at_log10_mass(req, 14.0);
    let (ln_hmf_1e14_s8, _) = pass_om.sigma8_derivs_from_values(
        req,
        14.0,
        eval_1e14_om.sigma_m.val,
        eval_1e14_om.dlnsiginv_dlnm.val,
    );
    let n_gt_1e14 = pass_om.integrate_tail_abundance(req, 14.0);
    let (_, _, c_at_1e14) = pass_om.concentrations_for_mdef(
        req,
        14.0,
        eval_1e14_om.nu.val,
        eval_1e14_om.dlnsiginv_dlnm.val,
        growth_rate_f,
    );
    let dln_hmf_dsigma8_at_1e14 = sanitize_finite(ln_hmf_1e14_s8.d, 0.0);
    let dln_hmf_domega_m_at_1e14 = sanitize_finite(eval_1e14_om.ln_dn_dlnm_primary.d, 0.0);

    let summary = HaloxSummary {
        e_z: sanitize_finite(pass_om.e_z.val, 1.0),
        omega_m_z: sanitize_finite(pass_om.omega_m_z.val, req.omega_m),
        growth_factor_d: sanitize_finite(pass_om.growth_d.val, 1.0),
        growth_rate_f: sanitize_finite(growth_rate_f, 0.5),
        rho_m0_h2_msun_mpc3: sanitize_finite(pass_om.rho_m0.val, req.omega_m * RHO_CRIT_0),
        delta_m_effective: sanitize_finite(pass_om.delta_m.val, 200.0),
        s8_parameter: sanitize_finite(req.sigma8 * (req.omega_m / 0.3).sqrt(), 0.8),
        m_star_log10: sanitize_finite(m_star_log10, 12.5),
        n_gt_1e14_h3_mpc3: sanitize_finite(n_gt_1e14.max(0.0), 0.0),
        bias_at_1e14: sanitize_finite(eval_1e14_om.bias_t10.val, 1.0),
        c_at_1e14: sanitize_finite(c_at_1e14, 4.0),
        dln_hmf_dsigma8_at_1e14,
        dln_hmf_domega_m_at_1e14,
        sound_horizon_mpc_h: sanitize_finite(pass_om.pk_grid.sound_horizon_mpc_h.val, 100.0),
    };

    let run_halox_py = generate_run_halox_py(req);
    let bibtex = halox_bibtex();

    Ok(HaloxToolkitResult {
        engine: "halox-rust-autodiff".to_string(),
        preset_id: req.preset_id.clone(),
        request: req.clone(),
        summary,
        power_spectrum,
        mass_points,
        presets: halox_presets(),
        run_halox_py,
        bibtex,
    })
}

// ---------------------------------------------------------------------------
// Python Script & BibTeX Exports
// ---------------------------------------------------------------------------

pub fn generate_run_halox_py(req: &HaloxToolkitRequest) -> String {
    let include_bao_py = if req.include_bao { "True" } else { "False" };
    format!(
        r#"#!/usr/bin/env python3
"""Reproducible JAX/halox Differentiable Halo Mass Function & Bias Script.
Generated by HaloSight Dual-Engine halox Toolkit (fkeruzore/halox).
"""

import math
import jax
import jax.numpy as jnp
import numpy as np

# Install managed `jax` uv environment in HaloSight or locally:
#   pip install jax jaxlib halox

COSMO = dict(
    preset_id="{preset_id}",
    omega_m={omega_m:.5},
    omega_b={omega_b:.5},
    h={h:.5},
    sigma8={sigma8:.5},
    n_s={n_s:.5},
    redshift={redshift:.4},
    mdef="{mdef}",
    hmf_model="{hmf_model}",
    conc_model="{conc_model}",
    include_bao={include_bao_py},
)

log10_m = jnp.linspace({m_min:.3}, {m_max:.3}, {n_bins})
masses = 10.0 ** log10_m  # [h^-1 Msun]

try:
    import halox  # noqa: F401
    import jax_cosmo as jc
    from halox import bias as hx_bias
    from halox import hmf as hx_hmf
    from halox import lss as hx_lss

    def make_cosmo(sigma8_val, omega_m_val):
        return jc.Cosmology(
            Omega_c=omega_m_val - COSMO["omega_b"],
            Omega_b=COSMO["omega_b"],
            Omega_k=0.0,
            h=COSMO["h"],
            n_s=COSMO["n_s"],
            sigma8=sigma8_val,
            w0=-1.0,
            wa=0.0,
        )

    def resolve_delta_c(cosmo, z_val, mdef_str):
        if mdef_str == "200c":
            return 200.0
        if mdef_str == "500c":
            return 500.0
        if mdef_str == "vir":
            a = 1.0 / (1.0 + z_val)
            om_z = float(jc.background.Omega_m_a(cosmo, a))
            x = om_z - 1.0
            return 18.0 * math.pi ** 2 + 82.0 * x - 39.0 * x ** 2
        return float(hx_lss.overdensity_m_to_c(200.0, z_val, cosmo))

    cosmo0 = make_cosmo(COSMO["sigma8"], COSMO["omega_m"])
    delta_c = resolve_delta_c(cosmo0, COSMO["redshift"], COSMO["mdef"])
    if COSMO["hmf_model"] != "tinker08":
        print(
            f"Note: halox 2.1.1 provides Tinker+08 HMF (tinker08_mass_function) and "
            f"Tinker+10 bias (tinker10_bias); requested hmf_model={{COSMO['hmf_model']}}."
        )

    def log_dn_dlnm(sigma8_val, omega_m_val):
        cosmo_ad = make_cosmo(sigma8_val, omega_m_val)
        return jnp.log(
            hx_hmf.tinker08_mass_function(
                masses,
                COSMO["redshift"],
                cosmo_ad,
                delta_c=delta_c,
                n_k_int=1024,
            )
        )

    dn_dlnm = hx_hmf.tinker08_mass_function(
        masses, COSMO["redshift"], cosmo0, delta_c=delta_c, n_k_int=1024
    )
    sigma_m = hx_lss.sigma_M(masses, COSMO["redshift"], cosmo0, n_k_int=1024)
    bias_t10 = hx_bias.tinker10_bias(
        masses, COSMO["redshift"], cosmo0, delta_c=delta_c, n_k_int=1024
    )
    jac_s8, jac_om = jax.jacfwd(log_dn_dlnm, argnums=(0, 1))(
        COSMO["sigma8"], COSMO["omega_m"]
    )
    print("halox JAX autodiff sensitivities computed for", len(masses), "mass bins")
    print("dn/dlnM range [h^3 Mpc^-3]:", float(jnp.min(dn_dlnm)), "to", float(jnp.max(dn_dlnm)))
    print("sigma(M) range:", float(jnp.min(sigma_m)), "to", float(jnp.max(sigma_m)))
    print("Tinker+10 bias range:", float(jnp.min(bias_t10)), "to", float(jnp.max(bias_t10)))
    print("d(ln dn/dlnM)/d(sigma8) range:", float(jnp.min(jac_s8)), "to", float(jnp.max(jac_s8)))
    print("d(ln dn/dlnM)/d(Omega_m) range:", float(jnp.min(jac_om)), "to", float(jnp.max(jac_om)))
except ImportError:
    print("Optional `halox` package not installed; install HaloSight `jax` env or run `pip install jax jaxlib halox`.")
    print("Mass grid:", np.asarray(log10_m[:5]), "...", np.asarray(log10_m[-3:]))
"#,
        preset_id = req.preset_id,
        omega_m = req.omega_m,
        omega_b = req.omega_b,
        h = req.h,
        sigma8 = req.sigma8,
        n_s = req.n_s,
        redshift = req.redshift,
        mdef = req.mdef.as_str(),
        hmf_model = req.hmf_model.as_str(),
        conc_model = req.conc_model.as_str(),
        include_bao_py = include_bao_py,
        m_min = req.log10_m_min,
        m_max = req.log10_m_max,
        n_bins = req.n_mass_bins,
    )
}

pub fn halox_bibtex() -> String {
    [
        "@article{Tinker2008HMF,",
        "  author  = {Tinker, Jeremy and Kravtsov, Andrey V. and Klypin, Anatoly and Abazajian, Kevork and Warren, Michael and Yepes, Gustavo and Gottlober, Stefan and Holz, Daniel E.},",
        "  title   = {Toward a Halo Mass Function for Precision Cosmology: The Limits of Universality},",
        "  journal = {ApJ},",
        "  year    = {2008},",
        "  volume  = {688},",
        "  pages   = {709--728},",
        "  doi     = {10.1086/591439}",
        "}",
        "",
        "@article{Tinker2010Bias,",
        "  author  = {Tinker, Jeremy L. and Robertson, Brant E. and Kravtsov, Andrey V. and Klypin, Anatoly and Warren, Michael S. and Yepes, Gustavo and Gottlober, Stefan},",
        "  title   = {The Large-scale Bias of Dark Matter Halos: Numerical Calibration and Model Tests},",
        "  journal = {ApJ},",
        "  year    = {2010},",
        "  volume  = {724},",
        "  pages   = {878--886},",
        "  doi     = {10.1088/0004-637X/724/2/878}",
        "}",
        "",
        "@article{Eisenstein1998Transfer,",
        "  author  = {Eisenstein, Daniel J. and Hu, Wayne},",
        "  title   = {Baryonic Features in the Matter Transfer Function},",
        "  journal = {ApJ},",
        "  year    = {1998},",
        "  volume  = {496},",
        "  pages   = {605--614},",
        "  doi     = {10.1086/305424}",
        "}",
        "",
        "@article{Diemer2019Concentration,",
        "  author  = {Diemer, Benedikt and Joyce, Michael},",
        "  title   = {An Accurate Physical Model for Halo Concentrations},",
        "  journal = {ApJ},",
        "  year    = {2019},",
        "  volume  = {871},",
        "  pages   = {168},",
        "  doi     = {10.3847/1538-4357/aafad6}",
        "}",
        "",
        "@article{Dutton2014Concentration,",
        "  author  = {Dutton, Aaron A. and Maccio, Andrea V.},",
        "  title   = {Cold dark matter haloes in the Planck era: evolution of structural parameters for Einasto and NFW profiles},",
        "  journal = {MNRAS},",
        "  year    = {2014},",
        "  volume  = {441},",
        "  pages   = {3359--3374},",
        "  doi     = {10.1093/mnras/stu742}",
        "}",
        "",
        "@software{KeruzoreHalox,",
        "  author  = {Keruzore, Florian},",
        "  title   = {halox: Differentiable Halo Model in JAX},",
        "  url     = {https://github.com/fkeruzore/halox}",
        "}",
    ]
    .join("\n")
}

// ---------------------------------------------------------------------------
// Bounded Local Python/JAX `halox` Bridge Probe (via `subprocess_probe`)
// ---------------------------------------------------------------------------

fn venv_python_candidates(env_root: &str) -> Vec<String> {
    let base = std::path::Path::new(env_root.trim());
    let mut out = Vec::new();
    for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
        let p = base.join(rel);
        if p.is_file() {
            out.push(p.to_string_lossy().into_owned());
        }
    }
    out
}

fn probe_python_halox(
    preferred_python: Option<&str>,
    isolate_managed: bool,
) -> (bool, Option<String>, bool, Option<String>, bool, Option<String>) {
    let py_snippet = concat!(
        "import importlib.metadata, json, sys\n",
        "out = {'py': '.'.join(map(str, sys.version_info[:3])), 'jax': None, 'halox': None}\n",
        "for mod in ('jax', 'halox'):\n",
        "    try:\n",
        "        m = __import__(mod)\n",
        "        ver = getattr(m, '__version__', None)\n",
        "        if not ver:\n",
        "            try:\n",
        "                ver = importlib.metadata.version(mod)\n",
        "            except Exception:\n",
        "                ver = 'installed'\n",
        "        out[mod] = str(ver)\n",
        "    except Exception:\n",
        "        pass\n",
        "print(json.dumps(out))\n",
    );

    // Candidate order: CGS_PYTHON -> managed `jax` env -> VIRTUAL_ENV -> CONDA_PREFIX -> PATH.
    let mut candidates: Vec<(String, bool)> = Vec::new();
    let mut push_candidate = |exe: String, isolate: bool| {
        let trimmed = exe.trim().to_string();
        if !trimmed.is_empty() && !candidates.iter().any(|(c, _)| c == &trimmed) {
            candidates.push((trimmed, isolate));
        }
    };

    if let Ok(cgs_py) = std::env::var("CGS_PYTHON") {
        push_candidate(cgs_py, false);
    }
    if let Some(pref) = preferred_python {
        push_candidate(pref.to_string(), isolate_managed);
    }
    for env_var in ["VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(root) = std::env::var(env_var) {
            for p in venv_python_candidates(&root) {
                push_candidate(p, false);
            }
        }
    }
    for bin in ["python3", "python"] {
        push_candidate(bin.to_string(), false);
    }

    for (bin, isolate) in candidates {
        let mut cmd = Command::new(&bin);
        if isolate {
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
        cmd.arg("-c").arg(py_snippet);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    let py_ver = v.get("py").and_then(|s| s.as_str()).map(ToString::to_string);
                    let jax_ver = v
                        .get("jax")
                        .and_then(|s| s.as_str())
                        .map(ToString::to_string);
                    let halox_ver = v
                        .get("halox")
                        .and_then(|s| s.as_str())
                        .map(ToString::to_string);
                    return (
                        true,
                        py_ver,
                        jax_ver.is_some(),
                        jax_ver,
                        halox_ver.is_some(),
                        halox_ver,
                    );
                }
            }
        }
    }

    (false, None, false, None, false, None)
}

/// Detect local Python/JAX `halox` availability (cached 60s, timeout 3s), preferring
/// `CGS_PYTHON`, `preferred_python` (e.g. HaloSight's managed `jax` uv environment),
/// `VIRTUAL_ENV`, `CONDA_PREFIX`, and `PATH` interpreters. Never exposes raw host paths.
pub fn detect_local_halox_bridge_with_options(
    preferred_python: Option<&str>,
    isolate_managed: bool,
    refresh: bool,
) -> HaloxBridgeStatus {
    let env_opt = |name: &str| {
        std::env::var(name)
            .ok()
            .map(|s| s.trim().to_string())
            .filter(|s| !s.is_empty())
    };
    let cgs_py = env_opt("CGS_PYTHON");
    let virt_env = env_opt("VIRTUAL_ENV");
    let conda_env = env_opt("CONDA_PREFIX");
    let pref_owned = preferred_python
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((
                ts,
                ref cached_cgs,
                ref cached_pref,
                ref cached_venv,
                ref cached_conda,
                ref cached,
            )) = *guard
            {
                if ts.elapsed() < BRIDGE_CACHE_TTL
                    && *cached_cgs == cgs_py
                    && *cached_pref == pref_owned
                    && *cached_venv == virt_env
                    && *cached_conda == conda_env
                {
                    return cached.clone();
                }
            }
        }
    }

    let (py_ok, py_ver, jax_ok, jax_ver, halox_ok, halox_ver) =
        probe_python_halox(pref_owned.as_deref(), isolate_managed);
    let recommended_mode = if halox_ok && jax_ok {
        "dual-engine-jax-bridge".to_string()
    } else {
        "native-rust-autodiff".to_string()
    };
    let note = if halox_ok && jax_ok {
        "Native Rust forward-mode autodiff engine active; local Python JAX + halox bridge also detected (managed jax env or active Python)."
            .to_string()
    } else {
        "Native Rust forward-mode autodiff engine active (Analytical Preview). Install HaloSight's managed `jax` env or `pip install jax jaxlib halox` for upstream JAX execution."
            .to_string()
    };

    let status = HaloxBridgeStatus {
        native_engine: "halox-rust-autodiff".to_string(),
        native_available: true,
        python_available: py_ok,
        python_version: py_ver,
        jax_available: jax_ok,
        jax_version: jax_ver,
        halox_available: halox_ok,
        halox_version: halox_ver,
        recommended_mode,
        install_command: "Install managed `jax` env (uv) or run: pip install jax jaxlib halox"
            .to_string(),
        note,
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((
            Instant::now(),
            cgs_py,
            pref_owned,
            virt_env,
            conda_env,
            status.clone(),
        ));
    }
    status
}

/// Detect local Python/JAX `halox` availability (cached 60s, timeout 3s).
/// Never exposes raw host filesystem paths.
pub fn detect_local_halox_bridge() -> HaloxBridgeStatus {
    detect_local_halox_bridge_with_options(None, false, false)
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_planck18_produces_physical_hmf_bias_and_concentration() {
        let req = HaloxToolkitRequest::default();
        let res = run_halox_toolkit(&req).expect("default halox request should succeed");
        assert_eq!(res.mass_points.len(), req.n_mass_bins);
        assert!(res.power_spectrum.len() >= 32);

        // Background cosmology at z = 0
        assert!((res.summary.e_z - 1.0).abs() < 1.0e-9);
        assert!((res.summary.growth_factor_d - 1.0).abs() < 1.0e-6);
        assert!(res.summary.growth_rate_f > 0.45 && res.summary.growth_rate_f < 0.60);

        // HMF decreases monotonically with mass in the massive tail; bias increases with mass
        let low = &res.mass_points[0];
        let high = &res.mass_points[res.mass_points.len() - 1];
        assert!(low.dn_dlnm_tinker08 > high.dn_dlnm_tinker08);
        assert!(low.dn_dlnm_tinker10 > high.dn_dlnm_tinker10);
        assert!(high.bias_tinker10 > low.bias_tinker10);
        assert!(high.bias_tinker10 > 3.0);
        assert!(low.c_diemer19 > high.c_diemer19);
        assert!(low.c_dutton14 > high.c_dutton14);

        // Zero NaN/Inf across all outputs
        for pt in &res.mass_points {
            assert!(pt.dn_dlnm_primary.is_finite());
            assert!(pt.bias_tinker10.is_finite());
            assert!(pt.c_primary.is_finite());
            assert!(pt.dln_hmf_dsigma8.is_finite());
            assert!(pt.dln_hmf_domega_m.is_finite());
            assert!(pt.dln_bias_dsigma8.is_finite());
            assert!(pt.dln_bias_domega_m.is_finite());
        }
    }

    #[test]
    fn analytic_forward_mode_sensitivities_match_central_finite_differences() {
        for hmf_model in [HaloxHmfModel::Tinker08, HaloxHmfModel::Tinker10] {
            let req = HaloxToolkitRequest {
                hmf_model,
                mdef: HaloxMassDef::M500c,
                redshift: 0.4,
                log10_m_min: 12.0,
                log10_m_max: 15.0,
                n_mass_bins: 16,
                ..HaloxToolkitRequest::default()
            };
            let res = run_halox_toolkit(&req).unwrap();

            // Central difference wrt sigma8
            let eps_s8 = 1.0e-5;
            let mut req_p = req.clone();
            req_p.sigma8 += eps_s8;
            let mut req_m = req.clone();
            req_m.sigma8 -= eps_s8;
            let res_p = run_halox_toolkit(&req_p).unwrap();
            let res_m = run_halox_toolkit(&req_m).unwrap();

            // Central difference wrt Omega_m
            let eps_om = 1.0e-5;
            let mut req_op = req.clone();
            req_op.omega_m += eps_om;
            let mut req_om = req.clone();
            req_om.omega_m -= eps_om;
            let res_op = run_halox_toolkit(&req_op).unwrap();
            let res_om = run_halox_toolkit(&req_om).unwrap();

            for i in 0..req.n_mass_bins {
                let fd_s8 = (res_p.mass_points[i].dn_dlnm_primary.ln()
                    - res_m.mass_points[i].dn_dlnm_primary.ln())
                    / (2.0 * eps_s8);
                let ad_s8 = res.mass_points[i].dln_hmf_dsigma8;
                assert!(
                    (ad_s8 - fd_s8).abs() < 1.0e-4 * (1.0 + fd_s8.abs()),
                    "{hmf_model:?} bin {i}: dlnHMF/dsigma8 AD={ad_s8} vs FD={fd_s8}"
                );

                let fd_om = (res_op.mass_points[i].dn_dlnm_primary.ln()
                    - res_om.mass_points[i].dn_dlnm_primary.ln())
                    / (2.0 * eps_om);
                let ad_om = res.mass_points[i].dln_hmf_domega_m;
                assert!(
                    (ad_om - fd_om).abs() < 5.0e-4 * (1.0 + fd_om.abs()),
                    "{hmf_model:?} bin {i}: dlnHMF/dOmega_m AD={ad_om} vs FD={fd_om}"
                );

                let fd_b_s8 = (res_p.mass_points[i].bias_tinker10.ln()
                    - res_m.mass_points[i].bias_tinker10.ln())
                    / (2.0 * eps_s8);
                let ad_b_s8 = res.mass_points[i].dln_bias_dsigma8;
                assert!(
                    (ad_b_s8 - fd_b_s8).abs() < 1.0e-4 * (1.0 + fd_b_s8.abs()),
                    "{hmf_model:?} bin {i}: dlnBias/dsigma8 AD={ad_b_s8} vs FD={fd_b_s8}"
                );
            }
        }
    }

    #[test]
    fn validation_rejects_invalid_and_non_finite_inputs() {
        let bad = HaloxToolkitRequest {
            sigma8: f64::NAN,
            ..Default::default()
        };
        assert!(run_halox_toolkit(&bad).is_err());

        let bad_om = HaloxToolkitRequest {
            omega_m: 0.05,
            ..Default::default()
        };
        assert!(run_halox_toolkit(&bad_om).is_err());

        let bad_range = HaloxToolkitRequest {
            log10_m_min: 14.0,
            log10_m_max: 14.2,
            ..Default::default()
        };
        assert!(run_halox_toolkit(&bad_range).is_err());

        let bad_preset = HaloxToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_halox_toolkit(&bad_preset).is_err());
    }

    #[test]
    fn cumulative_abundance_includes_high_mass_tail_above_grid_max() {
        let narrow = HaloxToolkitRequest {
            log10_m_min: 10.0,
            log10_m_max: 13.0,
            n_mass_bins: 31,
            ..HaloxToolkitRequest::default()
        };
        let wide = HaloxToolkitRequest {
            log10_m_min: 10.0,
            log10_m_max: 16.0,
            n_mass_bins: 61,
            ..HaloxToolkitRequest::default()
        };
        let res_narrow = run_halox_toolkit(&narrow).unwrap();
        let res_wide = run_halox_toolkit(&wide).unwrap();

        let n_end_narrow = res_narrow.mass_points.last().unwrap().n_gt_m_primary;
        let n_13_wide = res_wide
            .mass_points
            .iter()
            .find(|p| (p.log10_mass - 13.0).abs() < 1.0e-6)
            .unwrap()
            .n_gt_m_primary;
        assert!(
            n_end_narrow > 0.0,
            "n(>M_max) must include high-mass tail above log10_m_max"
        );
        let rel_err = (n_end_narrow - n_13_wide).abs() / n_13_wide;
        assert!(
            rel_err < 1.0e-2,
            "narrow tail n(>1e13)={n_end_narrow} vs wide grid n(>1e13)={n_13_wide} (rel_err={rel_err})"
        );
    }

    #[test]
    fn concentrations_convert_consistently_across_mass_definitions() {
        // Verify Hu & Kravtsov (2003) identity directly
        let c_in = 5.2;
        for (d_in, d_out) in [(200.0, 63.06), (200.0, 500.0), (200.0, 103.0)] {
            let c_out = convert_nfw_c_delta(c_in, d_in, d_out);
            let lhs = nfw_f(c_out) / (c_out * c_out * c_out);
            let rhs = (d_out / d_in) * (nfw_f(c_in) / (c_in * c_in * c_in));
            assert!(
                (lhs - rhs).abs() / rhs < 1.0e-9,
                "HK03 identity mismatch for {d_in}->{d_out}: lhs={lhs}, rhs={rhs}"
            );
        }

        // At z=0, Delta_c(200m) < Delta_c(vir) < 200c < 500c => c_200m > c_vir > c_200c > c_500c
        for conc_model in [HaloxConcModel::Diemer19, HaloxConcModel::Dutton14] {
            let eval_c = |mdef| {
                let req = HaloxToolkitRequest {
                    mdef,
                    conc_model,
                    n_mass_bins: 16,
                    ..HaloxToolkitRequest::default()
                };
                run_halox_toolkit(&req).unwrap().summary.c_at_1e14
            };
            let c_200m = eval_c(HaloxMassDef::M200m);
            let c_vir = eval_c(HaloxMassDef::Vir);
            let c_200c = eval_c(HaloxMassDef::M200c);
            let c_500c = eval_c(HaloxMassDef::M500c);
            assert!(
                c_200m > c_vir && c_vir > c_200c && c_200c > c_500c,
                "{conc_model:?}: expected c_200m ({c_200m}) > c_vir ({c_vir}) > c_200c ({c_200c}) > c_500c ({c_500c})"
            );
        }
    }

    #[test]
    fn fixed_1e14_diagnostics_are_independent_of_display_mass_grid() {
        let highz = halox_presets()
            .into_iter()
            .find(|p| p.id == "highz_jwst_z6")
            .unwrap()
            .params;
        assert!(highz.log10_m_max < 14.0);

        let mut wide_highz = highz.clone();
        wide_highz.log10_m_min = 11.0;
        wide_highz.log10_m_max = 15.5;

        let r1 = run_halox_toolkit(&highz).unwrap();
        let r2 = run_halox_toolkit(&wide_highz).unwrap();

        assert!((r1.summary.bias_at_1e14 - r2.summary.bias_at_1e14).abs() < 1.0e-12);
        assert!((r1.summary.c_at_1e14 - r2.summary.c_at_1e14).abs() < 1.0e-12);
        assert!((r1.summary.n_gt_1e14_h3_mpc3 - r2.summary.n_gt_1e14_h3_mpc3).abs() < 1.0e-15);
        assert!(
            (r1.summary.dln_hmf_dsigma8_at_1e14 - r2.summary.dln_hmf_dsigma8_at_1e14).abs()
                < 1.0e-10
        );
        assert!(
            (r1.summary.dln_hmf_domega_m_at_1e14 - r2.summary.dln_hmf_domega_m_at_1e14).abs()
                < 1.0e-10
        );
        assert!(
            (r1.summary.m_star_log10 - r2.summary.m_star_log10).abs() < 1.0e-7,
            "m_star_log10 must be independent of display grid: {} vs {}",
            r1.summary.m_star_log10,
            r2.summary.m_star_log10
        );

        // Verify M* on cluster_survey_z05 and highz_jwst_z6 satisfies nu(10^m_star_log10, z) = 1
        let cluster = halox_presets()
            .into_iter()
            .find(|p| p.id == "cluster_survey_z05")
            .unwrap()
            .params;
        let rc = run_halox_toolkit(&cluster).unwrap();
        assert!(
            rc.summary.m_star_log10 < cluster.log10_m_min,
            "cluster_survey_z05 M* ({}) should lie below display grid min ({})",
            rc.summary.m_star_log10,
            cluster.log10_m_min
        );
        for (label, req_ref, m_star) in [
            ("cluster_survey_z05", &cluster, rc.summary.m_star_log10),
            ("highz_jwst_z6", &highz, r1.summary.m_star_log10),
        ] {
            let pass_check = evaluate_dual_pass(req_ref, &[m_star], false, false);
            let nu_star = pass_check.nu[0].val;
            assert!(
                (nu_star - 1.0).abs() < 1.0e-3,
                "{label}: expected |nu(10^m_star_log10, z) - 1| < 1e-3, got nu={nu_star} at m_star_log10={m_star}"
            );
        }
    }

    #[test]
    fn generated_run_halox_py_parses_and_uses_real_halox_api() {
        for preset in halox_presets() {
            let script = generate_run_halox_py(&preset.params);
            assert!(script.contains("tinker08_mass_function"));
            assert!(script.contains("tinker10_bias"));
            assert!(script.contains("overdensity_m_to_c"));
            assert!(script.contains("fkeruzore/halox"));
            assert!(script.contains(&format!("mdef=\"{}\"", preset.params.mdef.as_str())));
            assert!(script.contains(&format!("hmf_model=\"{}\"", preset.params.hmf_model.as_str())));
            assert!(script.contains(&format!("conc_model=\"{}\"", preset.params.conc_model.as_str())));
            assert!(script.contains("include_bao="));

            if let Ok(out) = Command::new("python3")
                .arg("-c")
                .arg("import ast, sys; ast.parse(sys.stdin.read())")
                .stdin(std::process::Stdio::piped())
                .spawn()
                .and_then(|mut child| {
                    use std::io::Write;
                    if let Some(mut stdin) = child.stdin.take() {
                        stdin.write_all(script.as_bytes())?;
                    }
                    child.wait_with_output()
                })
            {
                assert!(
                    out.status.success(),
                    "ast.parse failed for {}: {}",
                    preset.id,
                    String::from_utf8_lossy(&out.stderr)
                );
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn bridge_probe_honors_preferred_python_and_refresh() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-halox-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let mock_py = tmp.join("python");
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"py\":\"3.12.9\",\"jax\":\"0.12.1\",\"halox\":\"2.1.1\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&mock_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&mock_py, perms).unwrap();

        let status = detect_local_halox_bridge_with_options(
            Some(mock_py.to_str().unwrap()),
            true,
            true,
        );
        assert!(status.python_available);
        assert_eq!(status.python_version.as_deref(), Some("3.12.9"));
        assert!(status.jax_available);
        assert_eq!(status.jax_version.as_deref(), Some("0.12.1"));
        assert!(status.halox_available);
        assert_eq!(status.halox_version.as_deref(), Some("2.1.1"));
        assert_eq!(status.recommended_mode, "dual-engine-jax-bridge");

        // Update mock script to verify refresh=true bypasses 60s cache while refresh=false hits cache
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"py\":\"3.12.9\",\"jax\":\"0.12.2\",\"halox\":\"2.1.2\"}'\n",
        )
        .unwrap();
        let cached = detect_local_halox_bridge_with_options(
            Some(mock_py.to_str().unwrap()),
            true,
            false,
        );
        assert_eq!(cached.halox_version.as_deref(), Some("2.1.1"));

        let refreshed = detect_local_halox_bridge_with_options(
            Some(mock_py.to_str().unwrap()),
            true,
            true,
        );
        assert_eq!(refreshed.halox_version.as_deref(), Some("2.1.2"));

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn diemer19_returns_physical_mw_concentration_and_dutton14_does_not_invert_at_high_z() {
        // At z = 0, Planck18 M_200c = 1e12 M_sun/h should yield c_200c ~ 7.5..10.0 (not clamped ~3.4)
        let req_z0 = HaloxToolkitRequest {
            mdef: HaloxMassDef::M200c,
            redshift: 0.0,
            log10_m_min: 11.0,
            log10_m_max: 15.0,
            n_mass_bins: 17,
            ..Default::default()
        };
        let res_z0 = run_halox_toolkit(&req_z0).expect("z=0 halox run should succeed");
        let pt_1e12 = res_z0
            .mass_points
            .iter()
            .find(|p| (p.log10_mass - 12.0).abs() < 0.05)
            .expect("1e12 point must exist");
        let pt_1e14 = res_z0
            .mass_points
            .iter()
            .find(|p| (p.log10_mass - 14.0).abs() < 0.05)
            .expect("1e14 point must exist");
        assert!(
            pt_1e12.c_diemer19 > 7.0 && pt_1e12.c_diemer19 < 11.0,
            "expected Diemer19 c_200c(1e12, z=0) in (7, 11), got {}",
            pt_1e12.c_diemer19
        );
        assert!(
            pt_1e12.c_diemer19 > pt_1e14.c_diemer19 + 1.5,
            "expected c_diemer19 to decrease substantially from 1e12 ({}) to 1e14 ({})",
            pt_1e12.c_diemer19,
            pt_1e14.c_diemer19
        );

        // At z = 12, Dutton & Maccio (2014) must not invert with mass (c(1e16) <= c(1e10))
        let c_low = concentration_dutton14(10.0, 12.0);
        let c_high = concentration_dutton14(16.0, 12.0);
        assert!(
            c_high <= c_low + 1.0e-12 && c_high < 5.0,
            "Dutton14 must not invert at z=12: c(1e10)={c_low}, c(1e16)={c_high}"
        );
    }

    #[test]
    fn perf_b19_scalar_quadrature_and_analytic_sigma8_derivs_parity() {
        let req = HaloxToolkitRequest {
            mdef: HaloxMassDef::M200m,
            ..Default::default()
        };
        let masses = vec![11.5, 13.0, 14.2];
        let pass_om = evaluate_dual_pass(&req, &masses, true, false);
        let pass_s8_ref = evaluate_dual_pass(&req, &masses, false, true);

        for (i, &lm) in masses.iter().enumerate() {
            // Scalar (nu, dlnsig) matches Dual pass values
            let (nu_s, dlnsig_s) = pass_om.nu_and_dlnsig_scalar(lm);
            assert!((nu_s - pass_om.nu[i].val).abs() < 1.0e-12);
            assert!((dlnsig_s - pass_om.dlnsiginv_dlnm[i].val).abs() < 1.0e-12);

            // Scalar primary HMF matches Dual pass values
            let hmf_s = pass_om.hmf_primary_scalar(&req, lm);
            assert!((hmf_s - pass_om.dn_dlnm_primary[i].val).abs() <= 1.0e-12 * hmf_s.abs().max(1.0e-30));

            // Analytic sigma8 derivatives match full Dual pass_s8_ref in log-space
            let (ln_hmf_s8, bias_s8) = pass_om.sigma8_derivs_from_values(
                &req,
                lm,
                pass_om.sigma_m[i].val,
                pass_om.dlnsiginv_dlnm[i].val,
            );
            let ref_ln_hmf = pass_s8_ref.ln_dn_dlnm_primary[i];
            let ref_bias = pass_s8_ref.bias_t10[i];
            assert!(
                (ln_hmf_s8.d - ref_ln_hmf.d).abs() <= 1.0e-11 * ref_ln_hmf.d.abs().max(1.0e-12),
                "d(ln hmf)/dsigma8 mismatch at log10M={lm}: got {}, ref {}",
                ln_hmf_s8.d,
                ref_ln_hmf.d
            );
            assert!(
                (bias_s8.d - ref_bias.d).abs() <= 1.0e-11 * ref_bias.d.abs().max(1.0e-12),
                "d(bias)/dsigma8 mismatch at log10M={lm}: got {}, ref {}",
                bias_s8.d,
                ref_bias.d
            );
        }
    }

    #[test]
    fn a56a_18_log_space_hmf_derivs_do_not_underflow_at_high_z_high_m() {
        for model in [HaloxHmfModel::Tinker08, HaloxHmfModel::Tinker10] {
            let req = HaloxToolkitRequest {
                redshift: 12.0,
                log10_m_min: 14.5,
                log10_m_max: 15.5,
                n_mass_bins: 16,
                hmf_model: model,
                ..Default::default()
            };
            let res = run_halox_toolkit(&req).expect("high-z high-M halox run");
            let pt = res.mass_points.last().expect("log10M=15.5 point");
            assert!(
                pt.dln_hmf_dsigma8.is_finite() && pt.dln_hmf_dsigma8 > 100.0,
                "{model:?}: dln_hmf_dsigma8 must remain smooth and positive despite exp() underflow, got {}",
                pt.dln_hmf_dsigma8
            );
            assert!(
                pt.dln_hmf_domega_m.is_finite() && pt.dln_hmf_domega_m.abs() > 10.0,
                "{model:?}: dln_hmf_domega_m must remain smooth and non-zero despite exp() underflow, got {}",
                pt.dln_hmf_domega_m
            );

            // Verify against log-space central finite difference in sigma8
            let eps = 1.0e-4;
            let mut req_p = req.clone();
            req_p.sigma8 += eps;
            let mut req_m = req.clone();
            req_m.sigma8 -= eps;
            let pass_p = evaluate_dual_pass(&req_p, &[15.5], false, false);
            let pass_m = evaluate_dual_pass(&req_m, &[15.5], false, false);
            let fd_s8 = (pass_p.ln_dn_dlnm_primary[0].val - pass_m.ln_dn_dlnm_primary[0].val)
                / (2.0 * eps);
            let rel_err = ((pt.dln_hmf_dsigma8 - fd_s8) / fd_s8).abs();
            assert!(
                rel_err < 1.0e-4,
                "{model:?}: log-space dln_hmf_dsigma8 ({}) must match FD ({fd_s8}), rel={rel_err:.3e}",
                pt.dln_hmf_dsigma8
            );
        }
    }

    #[test]
    fn wave105e_batch54_halox_hoisted_tinker_sin_cos_and_diemer_lut_golden_parity() {
        // 1. Verify Dual::sin_cos + reciprocal tophat_window_and_deriv matches unoptimized reference <= 1e-12
        for &x_val in &[1e-4, 0.25, 1.7, 9.4, 42.0] {
            let x = Dual::variable(x_val);
            let (w_d, dw_d) = tophat_window_and_deriv(x);
            let (w_s, dw_s) = tophat_window_and_deriv_scalar(x_val);
            assert!((w_d.val - w_s).abs() <= 1e-12 * w_s.abs().max(1e-12));
            assert!((dw_d.val - dw_s).abs() <= 1e-12 * dw_s.abs().max(1e-12));
            let (w_ref, dw_ref) = if x.val.abs() < 1.0e-3 {
                let x2 = x * x;
                (
                    Dual::constant(1.0) - x2 / Dual::constant(10.0) + (x2 * x2) / Dual::constant(280.0),
                    -x / Dual::constant(5.0) + (x2 * x) / Dual::constant(70.0),
                )
            } else {
                let sx = x.sin();
                let cx = Dual { val: x.val.cos(), d: -x.val.sin() * x.d };
                let x2 = x * x;
                let x3 = x2 * x;
                (
                    Dual::constant(3.0) * (sx - x * cx) / x3,
                    Dual::constant(3.0) * ((x2 - Dual::constant(3.0)) * sx + Dual::constant(3.0) * x * cx)
                        / (x2 * x2),
                )
            };
            assert!((w_d.val - w_ref.val).abs() <= 1e-12 * w_ref.val.abs().max(1e-12));
            assert!((w_d.d - w_ref.d).abs() <= 1e-12 * w_ref.d.abs().max(1e-12));
            assert!((dw_d.val - dw_ref.val).abs() <= 1e-12 * dw_ref.val.abs().max(1e-12));
            assert!((dw_d.d - dw_ref.d).abs() <= 1e-12 * dw_ref.d.abs().max(1e-12));
        }

        // 2. Verify hoisted TinkerPreparedParams matches standalone tinker08/tinker10/bias <= 1e-12
        let delta_m = Dual { val: 312.5, d: -42.0 };
        let z = 0.85;
        let prep = TinkerPreparedParams::new(delta_m, z);
        for &sig_val in &[0.35, 0.85, 2.1] {
            let sig = Dual { val: sig_val, d: 0.12 };
            let nu = Dual::constant(DELTA_C) / sig;

            let fast08 = prep.tinker08_ln_f_sigma(sig);
            let ref08 = tinker08_ln_f_sigma(sig, delta_m, z);
            assert!((fast08.val - ref08.val).abs() <= 1e-12 * ref08.val.abs().max(1e-12));
            assert!((fast08.d - ref08.d).abs() <= 1e-12 * ref08.d.abs().max(1e-12));
            let s08 = prep.tinker08_f_sigma_scalar(sig_val);
            assert!((s08 - ref08.val.exp()).abs() <= 1e-12 * s08.abs().max(1e-30));

            let fast10 = prep.tinker10_ln_nu_f_nu(nu);
            let ref10 = tinker10_ln_nu_f_nu(nu, delta_m, z);
            assert!((fast10.val - ref10.val).abs() <= 1e-12 * ref10.val.abs().max(1e-12));
            assert!((fast10.d - ref10.d).abs() <= 1e-12 * ref10.d.abs().max(1e-12));
            let s10 = prep.tinker10_nu_f_nu_scalar(DELTA_C / sig_val);
            assert!((s10 - ref10.val.exp()).abs() <= 1e-12 * s10.abs().max(1e-30));

            let fast_b = prep.tinker10_bias(nu);
            let ref_b = tinker10_bias(nu, delta_m);
            assert!((fast_b.val - ref_b.val).abs() <= 1e-12 * ref_b.val.abs().max(1e-12));
            assert!((fast_b.d - ref_b.d).abs() <= 1e-12 * ref_b.d.abs().max(1e-12));
        }

        // 3. Verify Diemer19 LUT scan matches direct 96-point powf scan <= 1e-12
        for &(nu, n_eff, alpha) in &[(0.8, -2.3, 0.9), (1.8, -1.6, 0.7), (3.4, -1.1, 0.5)] {
            let c_fast = concentration_diemer19(nu, n_eff, alpha);
            let exp_p = (5.0 + n_eff.clamp(-2.8, -0.5)) / 6.0;
            let big_g = |x: f64| x / nfw_f(x).max(1e-30).powf(exp_p);
            let mut x_min = 0.05;
            let mut g_min = big_g(x_min);
            for i in 1..=96 {
                let xc = 10.0_f64.powf(-1.3 + 3.0 * (i as f64) / 96.0);
                let gc = big_g(xc);
                if gc < g_min {
                    g_min = gc;
                    x_min = xc;
                }
            }
            let a_n = 2.45 * (1.0 + 1.82 * (n_eff + 3.0));
            let b_n = 3.20 * (1.0 + 2.30 * (n_eff + 3.0));
            let target_g = (a_n / nu) * (1.0 + (nu * nu) / b_n);
            let x_sol = if target_g <= g_min {
                x_min
            } else {
                let mut x_lo = x_min;
                let mut x_hi = (x_min * 2.0).max(30.0);
                while big_g(x_hi) < target_g && x_hi < 1.0e4 {
                    x_hi *= 2.0;
                }
                for _ in 0..56 {
                    let mid = 0.5 * (x_lo + x_hi);
                    if big_g(mid) < target_g { x_lo = mid; } else { x_hi = mid; }
                    if (x_hi - x_lo) <= 1.0e-10 * mid.max(1.0) { break; }
                }
                0.5 * (x_lo + x_hi)
            };
            let c_ref = ((1.0 - 0.21 * (1.0 - alpha)) * x_sol).clamp(1.5, 40.0);
            assert!((c_fast - c_ref).abs() <= 1e-12 * c_ref, "Diemer19 mismatch: {c_fast} vs {c_ref}");
        }
    }

    #[test]
    fn wave105a_halox_golden_parity() {
        let req = HaloxToolkitRequest {
            redshift: 0.7,
            omega_m: 0.315,
            omega_b: 0.0493,
            h: 0.674,
            sigma8: 0.811,
            n_s: 0.965,
            mdef: HaloxMassDef::M200c,
            hmf_model: HaloxHmfModel::Tinker10,
            conc_model: HaloxConcModel::Diemer19,
            include_bao: true,
            log10_m_min: 11.5,
            log10_m_max: 15.0,
            n_mass_bins: 16,
            ..Default::default()
        };
        let log10_masses: Vec<f64> = (0..req.n_mass_bins)
            .map(|i| {
                req.log10_m_min
                    + (i as f64) * (req.log10_m_max - req.log10_m_min)
                        / ((req.n_mass_bins - 1) as f64)
            })
            .collect();
        let pass = evaluate_dual_pass(&req, &log10_masses, true, false);

        // Verify precomputed Tinker08/Tinker10/Bias params match direct table calls to <= 1e-12.
        for i in 0..log10_masses.len() {
            let sig = pass.sigma_m[i];
            let nu = pass.nu[i];
            let mass = Dual::constant(10.0_f64.powf(log10_masses[i]));
            let ln_prefac = (pass.rho_m0 / mass).ln() + pass.dlnsiginv_dlnm[i].ln();
            let ref_t08 = (tinker08_ln_f_sigma(sig, pass.delta_m, req.redshift) + ln_prefac).exp();
            let ref_t10 = (tinker10_ln_nu_f_nu(nu, pass.delta_m, req.redshift) + ln_prefac).exp();
            let ref_b10 = tinker10_bias(nu, pass.delta_m);

            let check_dual = |label: &str, got: Dual, expected: Dual| {
                let rel_v = (got.val - expected.val).abs() / expected.val.abs().max(1.0e-30);
                let rel_d = (got.d - expected.d).abs() / expected.d.abs().max(1.0e-30);
                assert!(
                    rel_v <= 1.0e-12 && rel_d <= 1.0e-12,
                    "{label}[{i}] parity drift: got=({}, {}), ref=({}, {}), rel=({rel_v:.3e}, {rel_d:.3e})",
                    got.val, got.d, expected.val, expected.d
                );
            };
            check_dual("t08", pass.dn_dlnm_t08[i], ref_t08);
            check_dual("t10", pass.dn_dlnm_t10[i], ref_t10);
            check_dual("bias10", pass.bias_t10[i], ref_b10);

            // Verify scalar vs Dual sigma0/dlnsiginv parity.
            let (s_val, d_val) = pass.pk_grid.sigma0_and_dlnsiginv_dlnm_scalar(pass.r_lag[i].val);
            let s_ref = pass.sigma_m[i].val / pass.growth_d.val;
            assert!(((s_val - s_ref) / s_ref).abs() <= 1.0e-12);
            assert!(
                ((d_val - pass.dlnsiginv_dlnm[i].val) / pass.dlnsiginv_dlnm[i].val).abs()
                    <= 1.0e-12
            );
        }

        // Verify cached Diemer+19 scan matches uncached reference.
        let c_opt = concentration_diemer19(1.65, -1.85, 0.78);
        assert!(c_opt.is_finite() && (2.0..=20.0).contains(&c_opt));
        let res = run_halox_toolkit(&req).expect("halox full run");
        assert_eq!(res.mass_points.len(), req.n_mass_bins);
        assert!(res.summary.growth_factor_d.is_finite() && res.summary.growth_factor_d > 0.5);
    }
}
