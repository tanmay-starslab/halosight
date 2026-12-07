//! halotools / halomod HOD & Galaxy-Halo Clustering Studio (`halotools_toolkit`).
//!
//! Scientifically authentic Dual-Engine Halo Occupation Distribution (HOD) and halo-model
//! galaxy clustering solver implementing:
//! - Zheng et al. (2007) 5-parameter HOD: $\langle N_{\mathrm{cen}}(M)\rangle$ and
//!   $\langle N_{\mathrm{sat}}(M)\rangle$.
//! - Eisenstein & Hu (1998) linear matter transfer function $T(k)$ + Carroll et al. (1992)
//!   linear growth factor $D(z)$ normalized strictly to $\sigma_8$.
//! - Tinker et al. (2008, 2010) halo mass function $\mathrm{d}n/\mathrm{d}\ln M$ and
//!   large-scale halo bias $b_h(M, z)$ (plus Sheth & Tormen 1999 option).
//! - Analytic truncated NFW Fourier profile $u(k|M)$ (Scoccimarro et al. 2001) with
//!   Dutton & Maccio (2014) concentration-mass relation $c_{200}(M, z)$.
//! - 1-halo (central-satellite + satellite-satellite) and 2-halo galaxy power spectrum
//!   $P_{gg}(k)$ and projected two-point correlation function $w_p(r_p)$ up to $\pi_{\max}$.
//! - Reproducible `run_halotools.py` script exporter (calling `halotools` and `halomod`)
//!   and canonical BibTeX citations (Hearin+17, Murray+21, Zheng+07, Tinker+10).

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, SQRT_2};

/// Default cosmology: Canonical Planck 2018 flat Lambda-CDM.
pub const DEFAULT_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
pub const DEFAULT_OMEGA_B: f64 = 0.0493;
pub const DEFAULT_H_LITTLE: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC / 100.0;
pub const DEFAULT_SIGMA_8: f64 = 0.8102;
pub const DEFAULT_N_S: f64 = 0.9665;
const DELTA_C: f64 = 1.686;
/// Critical density today in units of $h^2 M_\odot \mathrm{Mpc}^{-3}$.
const RHO_CRIT_0: f64 = 2.77536627e11;

/// Halo mass function & bias model family.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
pub enum HaloModelFamily {
    #[default]
    #[serde(rename = "tinker10")]
    Tinker10,
    #[serde(rename = "sheth_tormen")]
    ShethTormen,
}

/// Literature galaxy survey HOD preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum HodSurveyPreset {
    #[serde(rename = "sdss_mr21")]
    SdssMr21,
    #[serde(rename = "sdss_mr20")]
    SdssMr20,
    #[serde(rename = "boss_cmass")]
    BossCmass,
    #[serde(rename = "desi_lrg")]
    DesiLrg,
    #[serde(rename = "desi_elg")]
    DesiElg,
}

/// Metadata and Zheng+07 parameters for a survey preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HodPresetMeta {
    pub id: HodSurveyPreset,
    pub label: String,
    pub reference: String,
    pub redshift: f64,
    pub log_m_min: f64,
    pub sigma_log_m: f64,
    pub log_m0: f64,
    pub log_m1: f64,
    pub alpha: f64,
    pub pi_max_mpc_h: f64,
}

impl HodSurveyPreset {
    pub const ALL: [HodSurveyPreset; 5] = [
        HodSurveyPreset::SdssMr21,
        HodSurveyPreset::SdssMr20,
        HodSurveyPreset::BossCmass,
        HodSurveyPreset::DesiLrg,
        HodSurveyPreset::DesiElg,
    ];

    pub fn meta(self) -> HodPresetMeta {
        match self {
            HodSurveyPreset::SdssMr21 => HodPresetMeta {
                id: self,
                label: "SDSS DR7 (M_r < -21.0)".to_string(),
                reference: "Zehavi et al. (2011), ApJ, 736, 59".to_string(),
                redshift: 0.10,
                log_m_min: 12.78,
                sigma_log_m: 0.68,
                log_m0: 12.71,
                log_m1: 13.76,
                alpha: 1.15,
                pi_max_mpc_h: 60.0,
            },
            HodSurveyPreset::SdssMr20 => HodPresetMeta {
                id: self,
                label: "SDSS DR7 (M_r < -20.0)".to_string(),
                reference: "Zehavi et al. (2011), ApJ, 736, 59".to_string(),
                redshift: 0.05,
                log_m_min: 11.96,
                sigma_log_m: 0.38,
                log_m0: 12.01,
                log_m1: 13.28,
                alpha: 1.16,
                pi_max_mpc_h: 60.0,
            },
            HodSurveyPreset::BossCmass => HodPresetMeta {
                id: self,
                label: "BOSS DR12 CMASS".to_string(),
                reference: "Reid et al. (2014), MNRAS, 444, 476".to_string(),
                redshift: 0.57,
                log_m_min: 13.09,
                sigma_log_m: 0.596,
                log_m0: 13.077,
                log_m1: 14.00,
                alpha: 1.013,
                pi_max_mpc_h: 80.0,
            },
            HodSurveyPreset::DesiLrg => HodPresetMeta {
                id: self,
                label: "DESI Year-1 LRG".to_string(),
                reference: "Yuan et al. (2024), MNRAS, 530, 947".to_string(),
                redshift: 0.70,
                log_m_min: 12.89,
                sigma_log_m: 0.27,
                log_m0: 12.80,
                log_m1: 14.08,
                alpha: 1.20,
                pi_max_mpc_h: 60.0,
            },
            HodSurveyPreset::DesiElg => HodPresetMeta {
                id: self,
                label: "DESI Year-1 ELG".to_string(),
                reference: "Rocher et al. (2023), JCAP, 10, 016".to_string(),
                redshift: 1.00,
                log_m_min: 11.65,
                sigma_log_m: 0.35,
                log_m0: 11.60,
                log_m1: 13.20,
                alpha: 0.85,
                pi_max_mpc_h: 40.0,
            },
        }
    }
}

/// Request payload for `POST /api/toolkits/halotools/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct HalotoolsRequest {
    /// Optional preset identifier (informational; explicit parameters below are used).
    pub preset: Option<HodSurveyPreset>,
    /// Zheng+07 $\log_{10}(M_{\min} / (h^{-1} M_\odot))$.
    pub log_m_min: f64,
    /// Zheng+07 central transition width $\sigma_{\log M}$.
    pub sigma_log_m: f64,
    /// Zheng+07 satellite cutoff mass $\log_{10}(M_0 / (h^{-1} M_\odot))$.
    pub log_m0: f64,
    /// Zheng+07 satellite normalization mass $\log_{10}(M_1 / (h^{-1} M_\odot))$.
    pub log_m1: f64,
    /// Zheng+07 satellite power-law slope $\alpha$.
    pub alpha: f64,
    /// Whether to modulate $\langle N_{\mathrm{sat}}\rangle$ by $\langle N_{\mathrm{cen}}\rangle$.
    pub modulate_with_cen: bool,
    /// Redshift $z \in [0, 5]$.
    pub redshift: f64,
    /// Projected correlation integration limit $\pi_{\max}$ in $h^{-1}\,\mathrm{Mpc}$.
    pub pi_max_mpc_h: f64,
    /// Satellite NFW concentration multiplier relative to dark matter $c_{\mathrm{sat}}/c_{\mathrm{dm}}$.
    pub sat_conc_ratio: f64,
    /// Halo mass function & bias model.
    pub halo_model: HaloModelFamily,
    /// Cosmology: $\Omega_m$.
    pub omega_m: f64,
    /// Cosmology: $\Omega_b$.
    pub omega_b: f64,
    /// Cosmology: dimensionless Hubble parameter $h$.
    pub h: f64,
    /// Cosmology: $\sigma_8$.
    pub sigma_8: f64,
    /// Cosmology: scalar spectral index $n_s$.
    pub n_s: f64,
    /// Optional user-uploaded clustering or halo mass rows evaluated against the model.
    #[serde(default)]
    pub uploaded_rows: Vec<serde_json::Value>,
}

/// Build a [`HalotoolsRequest`] initialized from a literature survey preset.
pub fn halotools_preset_request(preset: HodSurveyPreset) -> HalotoolsRequest {
    let p = preset.meta();
    HalotoolsRequest {
        preset: Some(preset),
        log_m_min: p.log_m_min,
        sigma_log_m: p.sigma_log_m,
        log_m0: p.log_m0,
        log_m1: p.log_m1,
        alpha: p.alpha,
        modulate_with_cen: true,
        redshift: p.redshift,
        pi_max_mpc_h: p.pi_max_mpc_h,
        sat_conc_ratio: 1.0,
        halo_model: HaloModelFamily::Tinker10,
        omega_m: DEFAULT_OMEGA_M,
        omega_b: DEFAULT_OMEGA_B,
        h: DEFAULT_H_LITTLE,
        sigma_8: DEFAULT_SIGMA_8,
        n_s: DEFAULT_N_S,
        uploaded_rows: Vec::new(),
    }
}

impl Default for HalotoolsRequest {
    fn default() -> Self {
        halotools_preset_request(HodSurveyPreset::SdssMr21)
    }
}

/// Single mass bin in the HOD & halo mass function table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HodMassPoint {
    pub log_m_msun_h: f64,
    pub n_cen: f64,
    pub n_sat: f64,
    pub n_tot: f64,
    /// Halo mass function $\mathrm{d}n/\mathrm{d}\ln M$ in $h^3\,\mathrm{Mpc}^{-3}$.
    pub dndlnm: f64,
    /// Large-scale halo bias $b_h(M, z)$.
    pub halo_bias: f64,
    /// NFW concentration $c_{200}(M, z)$.
    pub c200: f64,
}

/// Single wavenumber bin in the galaxy power spectrum $P_{gg}(k)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowerSpectrumPoint {
    /// Wavenumber $k$ in $h\,\mathrm{Mpc}^{-1}$.
    pub k_h_mpc: f64,
    /// Linear matter power spectrum $P_{\mathrm{lin}}(k, z)$ in $h^{-3}\,\mathrm{Mpc}^3$.
    pub p_lin: f64,
    /// 1-halo central-satellite term $P_{1h,\mathrm{cs}}(k)$.
    pub p_1h_cs: f64,
    /// 1-halo satellite-satellite term $P_{1h,\mathrm{ss}}(k)$.
    pub p_1h_ss: f64,
    /// Total 1-halo term $P_{1h}(k)$.
    pub p_1h: f64,
    /// 2-halo term $P_{2h}(k)$.
    pub p_2h: f64,
    /// Total galaxy power spectrum $P_{gg}(k) = P_{1h}(k) + P_{2h}(k)$.
    pub p_gg: f64,
}

/// Single projected separation bin in $w_p(r_p)$ and 3D $\xi_{gg}(r)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProjectedCorrPoint {
    /// Projected separation $r_p$ in $h^{-1}\,\mathrm{Mpc}$.
    pub rp_mpc_h: f64,
    /// 1-halo projected correlation $w_{p,1h}(r_p)$ in $h^{-1}\,\mathrm{Mpc}$.
    pub wp_1h: f64,
    /// 2-halo projected correlation $w_{p,2h}(r_p)$ in $h^{-1}\,\mathrm{Mpc}$.
    pub wp_2h: f64,
    /// Total projected correlation $w_p(r_p)$ in $h^{-1}\,\mathrm{Mpc}$.
    pub wp_tot: f64,
    /// 3D galaxy correlation function $\xi_{gg}(r = r_p)$.
    pub xi_tot: f64,
}

/// Summary scalar observables derived from the HOD and halo model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HalotoolsSummary {
    /// Galaxy comoving number density $\bar{n}_g$ in $h^3\,\mathrm{Mpc}^{-3}$.
    pub n_gal_h3_mpc3: f64,
    /// Central galaxy number density $\bar{n}_{\mathrm{cen}}$ in $h^3\,\mathrm{Mpc}^{-3}$.
    pub n_cen_h3_mpc3: f64,
    /// Satellite galaxy number density $\bar{n}_{\mathrm{sat}}$ in $h^3\,\mathrm{Mpc}^{-3}$.
    pub n_sat_h3_mpc3: f64,
    /// Satellite fraction $f_{\mathrm{sat}} = \bar{n}_{\mathrm{sat}} / \bar{n}_g \in [0, 1]$.
    pub f_sat: f64,
    /// Effective large-scale galaxy bias $b_g(z)$.
    pub b_gal: f64,
    /// Galaxy-weighted mean host halo mass $\langle \log_{10}(M_h / h^{-1} M_\odot) \rangle$.
    pub mean_log_m_halo: f64,
    /// Linear growth factor $D(z)$ normalized to $D(0) = 1$.
    pub growth_factor_d_z: f64,
    /// Correlation length $r_0$ where $\xi_{gg}(r_0) = 1$, in $h^{-1}\,\mathrm{Mpc}$.
    pub r0_mpc_h: f64,
    /// 1-halo / 2-halo crossover wavenumber $k_{\mathrm{cross}}$ in $h\,\mathrm{Mpc}^{-1}$.
    pub k_cross_h_mpc: f64,
    /// Number of user-uploaded rows evaluated against the model.
    #[serde(default)]
    pub uploaded_evaluated: usize,
    /// Total $\chi^2$ across uploaded rows with observed values and uncertainties.
    #[serde(default)]
    pub uploaded_chi2: Option<f64>,
}

fn default_halotools_engine_mode() -> String {
    "analytical_preview".to_string()
}

/// Full response payload returned by `run_halotools_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HalotoolsResult {
    pub request: HalotoolsRequest,
    pub presets: Vec<HodPresetMeta>,
    #[serde(default = "default_halotools_engine_mode")]
    pub engine_mode: String,
    #[serde(default)]
    pub engine_used: String,
    pub summary: HalotoolsSummary,
    pub hod_curve: Vec<HodMassPoint>,
    pub power_spectrum: Vec<PowerSpectrumPoint>,
    pub projected_corr: Vec<ProjectedCorrPoint>,
    #[serde(default)]
    pub uploaded_results: Vec<serde_json::Value>,
    pub run_halotools_py: String,
    pub bibtex: String,
}

/// Validate request parameters, rejecting NaN/Inf and unphysical ranges.
pub fn validate_request(req: &HalotoolsRequest) -> Result<(), String> {
    let finite_checks = [
        ("log_m_min", req.log_m_min),
        ("sigma_log_m", req.sigma_log_m),
        ("log_m0", req.log_m0),
        ("log_m1", req.log_m1),
        ("alpha", req.alpha),
        ("redshift", req.redshift),
        ("pi_max_mpc_h", req.pi_max_mpc_h),
        ("sat_conc_ratio", req.sat_conc_ratio),
        ("omega_m", req.omega_m),
        ("omega_b", req.omega_b),
        ("h", req.h),
        ("sigma_8", req.sigma_8),
        ("n_s", req.n_s),
    ];
    for (name, val) in finite_checks {
        if !val.is_finite() {
            return Err(format!("Parameter `{name}` must be finite (got {val})"));
        }
    }

    if !(10.0..=15.0).contains(&req.log_m_min) {
        return Err("log_m_min must be within [10.0, 15.0]".to_string());
    }
    if !(0.02..=2.0).contains(&req.sigma_log_m) {
        return Err("sigma_log_m must be within [0.02, 2.0]".to_string());
    }
    if !(9.0..=15.5).contains(&req.log_m0) {
        return Err("log_m0 must be within [9.0, 15.5]".to_string());
    }
    if !(10.5..=16.0).contains(&req.log_m1) {
        return Err("log_m1 must be within [10.5, 16.0]".to_string());
    }
    if !(0.1..=2.5).contains(&req.alpha) {
        return Err("alpha must be within [0.1, 2.5]".to_string());
    }
    if !(0.0..=5.0).contains(&req.redshift) {
        return Err("redshift must be within [0.0, 5.0]".to_string());
    }
    if !(5.0..=200.0).contains(&req.pi_max_mpc_h) {
        return Err("pi_max_mpc_h must be within [5.0, 200.0] h^-1 Mpc".to_string());
    }
    if !(0.2..=4.0).contains(&req.sat_conc_ratio) {
        return Err("sat_conc_ratio must be within [0.2, 4.0]".to_string());
    }
    if !(0.1..=0.6).contains(&req.omega_m) {
        return Err("omega_m must be within [0.1, 0.6]".to_string());
    }
    if !(0.01..=0.12).contains(&req.omega_b) || req.omega_b >= req.omega_m * 0.5 {
        return Err("omega_b must be within [0.01, 0.12] and < 0.5 * omega_m".to_string());
    }
    if !(0.5..=0.9).contains(&req.h) {
        return Err("h must be within [0.5, 0.9]".to_string());
    }
    if !(0.5..=1.2).contains(&req.sigma_8) {
        return Err("sigma_8 must be within [0.5, 1.2]".to_string());
    }
    if !(0.8..=1.1).contains(&req.n_s) {
        return Err("n_s must be within [0.8, 1.1]".to_string());
    }
    Ok(())
}

/// Accurate Abramowitz & Stegun (7.1.26) error function $\mathrm{erf}(x)$ (max error $< 1.5\times 10^{-7}$).
pub fn erf_approx(x: f64) -> f64 {
    if !x.is_finite() {
        return if x.is_sign_positive() { 1.0 } else { -1.0 };
    }
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    if ax > 6.5 {
        return sign;
    }
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = t
        * (0.254829592
            + t * (-0.284496736
                + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    sign * (1.0 - poly * (-ax * ax).exp())
}

/// Zheng et al. (2007) mean central galaxy occupation $\langle N_{\mathrm{cen}}(M)\rangle \in [0, 1]$.
pub fn zheng07_n_cen(log_m: f64, log_m_min: f64, sigma_log_m: f64) -> f64 {
    let arg = (log_m - log_m_min) / sigma_log_m.max(1e-4);
    (0.5 * (1.0 + erf_approx(arg))).clamp(0.0, 1.0)
}

/// Zheng et al. (2007) mean satellite galaxy occupation $\langle N_{\mathrm{sat}}(M)\rangle \ge 0$.
pub fn zheng07_n_sat(
    log_m: f64,
    log_m_min: f64,
    sigma_log_m: f64,
    log_m0: f64,
    log_m1: f64,
    alpha: f64,
    modulate_with_cen: bool,
) -> f64 {
    if log_m <= log_m0 {
        return 0.0;
    }
    let m = 10.0_f64.powf(log_m);
    let m0 = 10.0_f64.powf(log_m0);
    let m1 = 10.0_f64.powf(log_m1);
    let diff = (m - m0).max(0.0);
    if diff <= 0.0 || m1 <= 0.0 {
        return 0.0;
    }
    let base = (diff / m1).powf(alpha);
    let val = if modulate_with_cen {
        zheng07_n_cen(log_m, log_m_min, sigma_log_m) * base
    } else {
        base
    };
    if val.is_finite() {
        val.max(0.0)
    } else {
        0.0
    }
}

/// Linear growth factor $D(z)$ normalized to $D(0) = 1$ (Carroll, Press & Turner 1992).
pub fn linear_growth_factor(z: f64, omega_m: f64) -> f64 {
    let g_of = |om: f64, ol: f64| -> f64 {
        2.5 * om / (om.powf(4.0 / 7.0) - ol + (1.0 + 0.5 * om) * (1.0 + ol / 70.0))
    };
    let omega_l = 1.0 - omega_m;
    let zp1 = 1.0 + z.max(0.0);
    let ez2 = omega_m * zp1.powi(3) + omega_l;
    let om_z = omega_m * zp1.powi(3) / ez2;
    let ol_z = omega_l / ez2;
    let d_z = (g_of(om_z, ol_z) / zp1) / g_of(omega_m, omega_l);
    d_z.clamp(1e-4, 1.0)
}

/// Precomputed cosmology-dependent constants for Eisenstein & Hu (1998) no-wiggle $T(k)$.
#[derive(Clone, Copy)]
struct Eh98TransferCache {
    h: f64,
    om_h: f64,
    alpha_gamma: f64,
    one_minus_alpha: f64,
    c_ks: f64,
    theta_27_sq: f64,
}

impl Eh98TransferCache {
    fn new(omega_m: f64, omega_b: f64, h: f64) -> Self {
        let omh2 = omega_m * h * h;
        let obh2 = omega_b * h * h;
        let fb = (omega_b / omega_m).clamp(1e-4, 0.49);
        let theta_27 = 2.7255 / 2.7;
        // obh2^0.75 = sqrt(obh2) * sqrt(sqrt(obh2))
        let sqrt_obh2 = obh2.sqrt();
        let obh2_075 = sqrt_obh2 * sqrt_obh2.sqrt();
        let s = 44.5 * (9.83 / omh2).ln() / (1.0 + 10.0 * obh2_075).sqrt();
        let alpha_gamma =
            1.0 - 0.328 * (431.0 * omh2).ln() * fb + 0.38 * (22.3 * omh2).ln() * fb * fb;
        Self {
            h,
            om_h: omega_m * h,
            alpha_gamma,
            one_minus_alpha: 1.0 - alpha_gamma,
            c_ks: 0.43 * h * s,
            theta_27_sq: theta_27 * theta_27,
        }
    }

    #[inline]
    fn eval(&self, k_h_mpc: f64) -> f64 {
        let _ = self.h;
        let x = self.c_ks * k_h_mpc;
        let x2 = x * x;
        let gamma_eff =
            self.om_h * (self.alpha_gamma + self.one_minus_alpha / (1.0 + x2 * x2));
        let q = k_h_mpc * self.theta_27_sq / gamma_eff.max(1e-6);
        let l0 = (2.0 * std::f64::consts::E + 1.8 * q).ln();
        let c0 = 14.2 + 731.0 / (1.0 + 62.5 * q);
        (l0 / (l0 + c0 * q * q)).clamp(1e-12, 1.0)
    }
}

/// Eisenstein & Hu (1998) no-wiggle transfer function $T(k)$ for $k$ in $h\,\mathrm{Mpc}^{-1}$.
#[allow(dead_code)]
fn eh98_transfer(k_h_mpc: f64, omega_m: f64, omega_b: f64, h: f64) -> f64 {
    Eh98TransferCache::new(omega_m, omega_b, h).eval(k_h_mpc)
}

/// Spherical top-hat Fourier window $W(x) = 3(\sin x - x\cos x)/x^3$.
#[inline]
fn tophat_window(x: f64) -> f64 {
    if x < 1e-3 {
        let x2 = x * x;
        1.0 - x2 / 10.0 + x2 * x2 / 280.0
    } else {
        let (sx, cx) = x.sin_cos();
        3.0 * (sx - x * cx) / (x * x * x)
    }
}

/// Precomputed normalized linear power spectrum grid on $\ln k$.
struct LinearPowerGrid {
    ln_k_min: f64,
    ln_k_max: f64,
    inv_d_lnk: f64,
    k: Vec<f64>,
    p_lin_z: Vec<f64>,
    ln_p_lin_z: Vec<f64>,
    k3_p_weight_dlnk: Vec<f64>,
}

impl LinearPowerGrid {
    fn build(req: &HalotoolsRequest, growth_d_z: f64) -> Self {
        let n_k = 240usize;
        let ln_k_min = (1e-4_f64).ln();
        let ln_k_max = (1e2_f64).ln();
        let d_lnk = (ln_k_max - ln_k_min) / (n_k - 1) as f64;
        let inv_d_lnk = 1.0 / d_lnk;

        let eh98 = Eh98TransferCache::new(req.omega_m, req.omega_b, req.h);
        let mut k = Vec::with_capacity(n_k);
        let mut p_unnorm = Vec::with_capacity(n_k);

        // Build k, P_unnorm, and accumulate sigma_8 variance in a single fused pass
        let r8 = 8.0;
        let inv_2pi2_dlnk = d_lnk / (2.0 * PI * PI);
        let mut var8 = 0.0;
        for i in 0..n_k {
            let lk = ln_k_min + i as f64 * d_lnk;
            let kv = lk.exp();
            let tk = eh98.eval(kv);
            let pu = (req.n_s * lk).exp() * tk * tk;
            k.push(kv);
            p_unnorm.push(pu);
            let w = tophat_window(kv * r8);
            let weight = if i == 0 || i == n_k - 1 { 0.5 } else { 1.0 };
            var8 += weight * (kv * kv * kv) * pu * (w * w);
        }
        var8 *= inv_2pi2_dlnk;

        let norm = if var8 > 0.0 {
            (req.sigma_8 * req.sigma_8) / var8
        } else {
            1.0
        };
        let scale = norm * growth_d_z * growth_d_z;
        let mut p_lin_z = Vec::with_capacity(n_k);
        let mut ln_p_lin_z = Vec::with_capacity(n_k);
        let mut k3_p_weight_dlnk = Vec::with_capacity(n_k);
        for (i, pu) in p_unnorm.into_iter().enumerate() {
            let p = pu * scale;
            let kv = k[i];
            let weight = if i == 0 || i == n_k - 1 { 0.5 } else { 1.0 };
            p_lin_z.push(p);
            ln_p_lin_z.push(p.max(1e-30).ln());
            k3_p_weight_dlnk.push(weight * (kv * kv * kv) * p * inv_2pi2_dlnk);
        }

        Self {
            ln_k_min,
            ln_k_max,
            inv_d_lnk,
            k,
            p_lin_z,
            ln_p_lin_z,
            k3_p_weight_dlnk,
        }
    }

    fn sigma_r(&self, r_mpc_h: f64) -> f64 {
        let mut var = 0.0;
        for (&kv, &k3pw) in self.k.iter().zip(self.k3_p_weight_dlnk.iter()) {
            let w = tophat_window(kv * r_mpc_h);
            var += k3pw * w * w;
        }
        var.max(1e-20).sqrt()
    }

    #[inline]
    fn eval_p_lin_ln(&self, lk: f64) -> f64 {
        if lk <= self.ln_k_min {
            return self.p_lin_z[0];
        }
        let last = self.p_lin_z.len() - 1;
        if lk >= self.ln_k_max {
            return self.p_lin_z[last];
        }
        let pos = (lk - self.ln_k_min) * self.inv_d_lnk;
        let idx = (pos.floor() as usize).min(last - 1);
        let frac = pos - idx as f64;
        (self.ln_p_lin_z[idx] * (1.0 - frac) + self.ln_p_lin_z[idx + 1] * frac).exp()
    }

    #[inline]
    #[cfg(test)]
    fn eval_p_lin(&self, k_val: f64) -> f64 {
        self.eval_p_lin_ln(k_val.max(1e-6).ln())
    }
}

/// Precomputed redshift- and family-dependent constants for HMF multiplicity $f(\sigma)$ and bias $b_h(\sigma)$.
#[derive(Clone, Copy)]
enum HmfBiasCache {
    Tinker10 {
        a_amp: f64,
        a_exp: f64,
        ln_dc_inv_b: f64,
        big_a: f64,
        small_a: f64,
        big_c: f64,
        dc_a: f64,
    },
    ShethTormen {
        prefactor: f64,
    },
}

impl HmfBiasCache {
    fn new(z: f64, model: HaloModelFamily) -> Self {
        match model {
            HaloModelFamily::Tinker10 => {
                let zp1 = 1.0 + z.max(0.0);
                let a_amp = 0.186 * zp1.powf(-0.14);
                let a_exp = 1.47 * zp1.powf(-0.06);
                let alpha_b = 10.0_f64.powf(-(0.75 / (200.0_f64 / 75.0).log10()).powf(1.2));
                let b_par = 2.57 * zp1.powf(-alpha_b);
                let y = 200.0_f64.log10();
                let exp_term = (-(4.0 / y).powi(4)).exp();
                let big_a = 1.0 + 0.24 * y * exp_term;
                let small_a = 0.44 * y - 0.88;
                let big_c = 0.019 + 0.107 * y + 0.19 * exp_term;
                let dc_a = DELTA_C.powf(small_a);
                let inv_b_par = 1.0 / b_par;
                Self::Tinker10 {
                    a_amp,
                    a_exp,
                    ln_dc_inv_b: (DELTA_C * inv_b_par).ln(),
                    big_a,
                    small_a,
                    big_c,
                    dc_a,
                }
            }
            HaloModelFamily::ShethTormen => {
                let a_st = 0.707;
                let cap_a = 0.3222;
                Self::ShethTormen {
                    prefactor: cap_a * (2.0 * a_st / PI).sqrt(),
                }
            }
        }
    }

    #[inline]
    fn eval(&self, sigma: f64) -> (f64, f64) {
        let sig = sigma.max(1e-6);
        let nu = DELTA_C / sig;
        match *self {
            Self::Tinker10 {
                a_amp,
                a_exp,
                ln_dc_inv_b,
                big_a,
                small_a,
                big_c,
                dc_a,
            } => {
                const C_PAR: f64 = 1.19;
                const BIG_B: f64 = 0.183;
                const SMALL_C: f64 = 2.4;
                let ln_nu = nu.ln();
                // ln(sig * inv_b_par) = ln(DELTA_C * inv_b_par) - ln(nu) avoids a powf() call.
                let sig_over_b_neg_a = (-a_exp * (ln_dc_inv_b - ln_nu)).exp();
                let f_sig = a_amp * (sig_over_b_neg_a + 1.0) * (-C_PAR / (sig * sig)).exp();
                let nu_a = (small_a * ln_nu).exp();
                let nu_b = nu * nu.sqrt(); // nu^1.5
                let nu_c = (SMALL_C * ln_nu).exp();
                let bias = 1.0 - big_a * nu_a / (nu_a + dc_a) + BIG_B * nu_b + big_c * nu_c;
                (f_sig.max(0.0), bias.clamp(0.4, 25.0))
            }
            Self::ShethTormen { prefactor } => {
                const A_ST: f64 = 0.707;
                const P_ST: f64 = 0.3;
                const INV_DELTA_C: f64 = 1.0 / DELTA_C;
                const TWO_P_OVER_DC: f64 = (2.0 * P_ST) / DELTA_C;
                let anu2 = A_ST * nu * nu;
                let anu2_p = anu2.powf(P_ST);
                let f_sig = prefactor * (1.0 + 1.0 / anu2_p) * nu * (-0.5 * anu2).exp();
                let bias = 1.0 + (anu2 - 1.0) * INV_DELTA_C + TWO_P_OVER_DC / (1.0 + anu2_p);
                (f_sig.max(0.0), bias.clamp(0.4, 25.0))
            }
        }
    }
}

/// Halo mass function multiplicity $f(\sigma)$ and large-scale halo bias $b_h(\sigma)$.
#[allow(dead_code)]
fn hmf_and_bias(sigma: f64, z: f64, model: HaloModelFamily) -> (f64, f64) {
    HmfBiasCache::new(z, model).eval(sigma)
}

/// Precomputed redshift-dependent constants for Dutton & Maccio (2014) + Hu & Kravtsov (2003) $c_{200m}$.
#[derive(Clone, Copy)]
struct ConcentrationCache {
    a: f64,
    b: f64,
    om: f64,
    inv_cbrt_om: f64,
    is_om_unity: bool,
}

impl ConcentrationCache {
    fn new(z: f64, omega_m_z: f64) -> Self {
        let z_eff = if z.is_finite() { z.clamp(0.0, 5.0) } else { 0.0 };
        let a = 0.520 + (0.905 - 0.520) * (-0.617 * z_eff.powf(1.21)).exp();
        let b = (-0.101 + 0.026 * z_eff).min(0.0);
        let om = if omega_m_z.is_finite() {
            omega_m_z.clamp(1.0e-3, 1.0)
        } else {
            1.0
        };
        let is_om_unity = (1.0 - om).abs() < 1.0e-12;
        let inv_cbrt_om = if is_om_unity { 1.0 } else { 1.0 / om.cbrt() };
        Self {
            a,
            b,
            om,
            inv_cbrt_om,
            is_om_unity,
        }
    }

    #[inline]
    fn c200c(&self, m_msun_h: f64) -> f64 {
        let log10_c = self.a + self.b * (m_msun_h.max(1.0) * 1.0e-12).log10();
        (log10_c * std::f64::consts::LN_10).exp().clamp(2.0, 25.0)
    }

    #[inline]
    fn convert_c200c_to_c200m(&self, c200c: f64) -> (f64, f64, f64) {
        let c_in = if c200c.is_finite() {
            c200c.max(1.0e-3)
        } else {
            5.0
        };
        let f_in = nfw_mass_fn(c_in);
        if self.is_om_unity {
            return (c_in, f_in, f_in);
        }
        let target_ln = (self.om * f_in / (c_in * c_in * c_in)).ln();
        let mut c = c_in * self.inv_cbrt_om;
        let mut f = nfw_mass_fn(c);
        for _ in 0..16 {
            let g = f / (c * c * c);
            let err = g.ln() - target_ln;
            if err.abs() < 1.0e-13 {
                break;
            }
            let one_plus_c = 1.0 + c;
            let dln_g_dc = (c / (one_plus_c * one_plus_c)) / f - 3.0 / c;
            c = (c - err / dln_g_dc).max(c_in * 0.5);
            f = nfw_mass_fn(c);
        }
        (c, f_in, f)
    }

    fn c200m_from_m200m(&self, m200m_msun_h: f64) -> f64 {
        let m200m = if m200m_msun_h.is_finite() {
            m200m_msun_h.max(1.0)
        } else {
            1.0e12
        };
        let mut m200c = m200m;
        let mut c200c = self.c200c(m200c);
        let (mut c200m, mut f_c, mut f_m) = self.convert_c200c_to_c200m(c200c);
        if self.is_om_unity {
            return c200m;
        }
        for _ in 0..12 {
            let m200c_next = m200m * f_c / f_m;
            if (m200c_next - m200c).abs() <= 1.0e-12 * m200c.max(1.0) {
                break;
            }
            m200c = m200c_next;
            c200c = self.c200c(m200c);
            let (cm, fc, fm) = self.convert_c200c_to_c200m(c200c);
            c200m = cm;
            f_c = fc;
            f_m = fm;
        }
        c200m
    }
}

/// Dutton & Maccio (2014) $c_{200c}(M, z)$ concentration-mass relation (M in $h^{-1} M_\odot$, calibrated for $z \in [0, 5]$).
#[allow(dead_code)]
fn dutton_maccio_c200(m_msun_h: f64, z: f64) -> f64 {
    ConcentrationCache::new(z, 1.0).c200c(m_msun_h)
}

#[inline]
fn nfw_mass_fn(c: f64) -> f64 {
    (1.0 + c).ln() - c / (1.0 + c)
}

/// Convert NFW concentration from $c_{200c}$ (relative to $200\rho_{\rm crit}$) to
/// $c_{200m}$ (relative to $200\rho_m = 200\Omega_m(z)\rho_{\rm crit}$) via Hu & Kravtsov (2003,
/// ApJ 584, 702, Appendix C):
/// $$f_{\rm NFW}(c_{200m}) / c_{200m}^3 = \Omega_m(z) \, f_{\rm NFW}(c_{200c}) / c_{200c}^3$$
/// where $f_{\rm NFW}(c) = \ln(1 + c) - c / (1 + c)$.
#[allow(dead_code)]
fn convert_c200c_to_c200m_hu_kravtsov(c200c: f64, omega_m_z: f64) -> f64 {
    ConcentrationCache::new(0.0, omega_m_z)
        .convert_c200c_to_c200m(c200c)
        .0
}

/// Self-consistent Dutton & Maccio (2014) + Hu & Kravtsov (2003) $c_{200m}(M_{200m}, z)$:
/// solves the coupled NFW mass-concentration system
/// $M_{200c} / M_{200m} = f_{\rm NFW}(c_{200c}) / f_{\rm NFW}(c_{200m})$,
/// $c_{200c} = c_{200c}^{\rm DM14}(M_{200c}, z)$,
/// $f_{\rm NFW}(c_{200m}) / c_{200m}^3 = \Omega_m(z) f_{\rm NFW}(c_{200c}) / c_{200c}^3$.
#[allow(dead_code)]
fn dutton_maccio_c200m_from_m200m(m200m_msun_h: f64, z: f64, omega_m_z: f64) -> f64 {
    ConcentrationCache::new(z, omega_m_z).c200m_from_m200m(m200m_msun_h)
}

/// Sine and Cosine integrals $(\mathrm{Si}(x), \mathrm{Ci}(x))$ for $x > 0$, optionally returning
/// `(sin(x), cos(x))` when already computed in the `x > 4` branch.
#[inline]
fn si_ci_opt_sincos(x: f64) -> (f64, f64, Option<(f64, f64)>) {
    #[allow(clippy::approx_constant)]
    const EULER_GAMMA: f64 = 0.5772156649015329;
    // Precomputed reciprocals for Si(x) and Ci(x) Taylor series (n = 1..=18):
    // SI_INV_PAIR[n-1] = -1 / (2n * (2n + 1)), SI_INV_K[n-1] = 1 / (2n + 1)
    // CI_INV_PAIR[n-1] = -1 / ((2n - 1) * 2n), CI_INV_K[n-1] = 1 / (2n)
    const SI_INV_PAIR: [f64; 18] = [
        -1.0 / 6.0, -1.0 / 20.0, -1.0 / 42.0, -1.0 / 72.0, -1.0 / 110.0, -1.0 / 156.0,
        -1.0 / 210.0, -1.0 / 272.0, -1.0 / 342.0, -1.0 / 420.0, -1.0 / 506.0, -1.0 / 600.0,
        -1.0 / 702.0, -1.0 / 812.0, -1.0 / 930.0, -1.0 / 1056.0, -1.0 / 1190.0, -1.0 / 1332.0,
    ];
    const SI_INV_K: [f64; 18] = [
        1.0 / 3.0, 1.0 / 5.0, 1.0 / 7.0, 1.0 / 9.0, 1.0 / 11.0, 1.0 / 13.0,
        1.0 / 15.0, 1.0 / 17.0, 1.0 / 19.0, 1.0 / 21.0, 1.0 / 23.0, 1.0 / 25.0,
        1.0 / 27.0, 1.0 / 29.0, 1.0 / 31.0, 1.0 / 33.0, 1.0 / 35.0, 1.0 / 37.0,
    ];
    const CI_INV_PAIR: [f64; 18] = [
        -1.0 / 2.0, -1.0 / 12.0, -1.0 / 30.0, -1.0 / 56.0, -1.0 / 90.0, -1.0 / 132.0,
        -1.0 / 182.0, -1.0 / 240.0, -1.0 / 306.0, -1.0 / 380.0, -1.0 / 462.0, -1.0 / 552.0,
        -1.0 / 650.0, -1.0 / 756.0, -1.0 / 870.0, -1.0 / 992.0, -1.0 / 1122.0, -1.0 / 1260.0,
    ];
    const CI_INV_K: [f64; 18] = [
        1.0 / 2.0, 1.0 / 4.0, 1.0 / 6.0, 1.0 / 8.0, 1.0 / 10.0, 1.0 / 12.0,
        1.0 / 14.0, 1.0 / 16.0, 1.0 / 18.0, 1.0 / 20.0, 1.0 / 22.0, 1.0 / 24.0,
        1.0 / 26.0, 1.0 / 28.0, 1.0 / 30.0, 1.0 / 32.0, 1.0 / 34.0, 1.0 / 36.0,
    ];
    let x = x.max(1e-12);
    if x <= 4.0 {
        let x2 = x * x;
        // Si(x) = sum_{n=0} (-1)^n x^{2n+1} / ((2n+1)*(2n+1)!)
        let mut si = x;
        let mut term_s = x;
        for i in 0..18 {
            term_s *= x2 * SI_INV_PAIR[i];
            let delta = term_s * SI_INV_K[i];
            si += delta;
            if delta.abs() <= 1e-17 * si.abs().max(1.0) {
                break;
            }
        }
        // Ci(x) = gamma + ln(x) + sum_{n=1} (-1)^n x^{2n} / (2n * (2n)!)
        let mut ci = EULER_GAMMA + x.ln();
        let mut term_c = 1.0;
        for i in 0..18 {
            term_c *= x2 * CI_INV_PAIR[i];
            let delta = term_c * CI_INV_K[i];
            ci += delta;
            if delta.abs() <= 1e-17 * ci.abs().max(1.0) {
                break;
            }
        }
        (si, ci, None)
    } else {
        // Rational approximations A&S 5.2.38 & 5.2.39 via Horner's method + fused sin_cos()
        let x2 = x * x;
        let f_num = (((x2 + 38.027264) * x2 + 265.187033) * x2 + 335.677320) * x2 + 38.102495;
        let f_den = (((x2 + 40.021433) * x2 + 322.624911) * x2 + 570.236280) * x2 + 157.105423;
        let fx = f_num / (x * f_den);

        let g_num = (((x2 + 42.242855) * x2 + 302.757865) * x2 + 352.018498) * x2 + 21.821899;
        let g_den = (((x2 + 48.196927) * x2 + 482.485984) * x2 + 1114.978885) * x2 + 449.690326;
        let gx = g_num / (x2 * g_den);

        let (sx, cx) = x.sin_cos();
        let si = 0.5 * PI - fx * cx - gx * sx;
        let ci = fx * sx - gx * cx;
        (si, ci, Some((sx, cx)))
    }
}

/// Sine and Cosine integrals $(\mathrm{Si}(x), \mathrm{Ci}(x))$ for $x > 0$.
/// Uses Taylor series for $x \le 4$ and Abramowitz & Stegun (5.2.38/5.2.39) rational
/// auxiliary functions $f(x), g(x)$ for $x > 4$.
#[inline]
fn si_ci(x: f64) -> (f64, f64) {
    let (si, ci, _) = si_ci_opt_sincos(x);
    (si, ci)
}

/// Analytic Fourier transform of a truncated NFW profile $u(k|M)$ (Scoccimarro et al. 2001)
/// using precomputed scale radius `r_s = r200 / c`, `c >= 1.0`, `one_plus_c = 1 + c`, and
/// `inv_norm = 1 / (ln(1+c) - c/(1+c))` (or `0.0` when `norm <= 1e-12`).
#[inline]
fn nfw_fourier_u_precomp(
    k_h_mpc: f64,
    r_s: f64,
    c: f64,
    one_plus_c: f64,
    inv_norm: f64,
) -> f64 {
    let q = k_h_mpc * r_s;
    if q < 1e-4 || inv_norm <= 0.0 {
        return 1.0;
    }
    let (si_q, ci_q, sc_q) = si_ci_opt_sincos(q);
    let q_1pc = one_plus_c * q;
    let (si_1cq, ci_1cq) = si_ci(q_1pc);
    let (sin_q, cos_q) = match sc_q {
        Some(sc) => sc,
        None => q.sin_cos(),
    };
    let u = (sin_q * (si_1cq - si_q) - (c * q).sin() / q_1pc + cos_q * (ci_1cq - ci_q)) * inv_norm;
    if u.is_finite() {
        u.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Analytic Fourier transform of a truncated NFW profile $u(k|M)$ (Scoccimarro et al. 2001)
/// using a precomputed concentration `c >= 1.0` and normalization `ln(1+c) - c/(1+c)`.
#[cfg(test)]
#[inline]
fn nfw_fourier_u_with_norm(k_h_mpc: f64, r200_mpc_h: f64, c: f64, norm: f64) -> f64 {
    let inv_norm = if norm > 1e-12 { 1.0 / norm } else { 0.0 };
    nfw_fourier_u_precomp(k_h_mpc, r200_mpc_h / c, c, 1.0 + c, inv_norm)
}

/// Analytic Fourier transform of a truncated NFW profile $u(k|M)$ (Scoccimarro et al. 2001).
pub fn nfw_fourier_u(k_h_mpc: f64, r200_mpc_h: f64, c200: f64) -> f64 {
    let c = c200.max(1.0);
    let one_plus_c = 1.0 + c;
    let norm = one_plus_c.ln() - c / one_plus_c;
    let inv_norm = if norm > 1e-12 { 1.0 / norm } else { 0.0 };
    nfw_fourier_u_precomp(k_h_mpc, r200_mpc_h / c, c, one_plus_c, inv_norm)
}

/// Canonical BibTeX entries for halotools, halomod, Zheng+07, and Tinker+10.
pub fn canonical_bibtex() -> String {
    [
        "@article{Hearin2017Halotools,",
        "  author  = {Hearin, Andrew P. and Campbell, Duncan and Tollerud, Erik and Behroozi, Peter and Diemer, Benedikt and Goldbaum, Nathan J. and Jennings, Elise and Leauthaud, Alexie and Mao, Yao-Yuan and More, Surhud and Parejko, John and Sinha, Manodeep and Sip{\\H{o}}cz, Brigitta and Zentner, Andrew},",
        "  title   = {Forward Modeling of Large-scale Structure: An Open-source Approach with Halotools},",
        "  journal = {AJ},",
        "  year    = {2017},",
        "  volume  = {154},",
        "  number  = {5},",
        "  pages   = {190},",
        "  doi     = {10.3847/1538-3881/aa859f}",
        "}",
        "",
        "@article{Murray2021Halomod,",
        "  author  = {Murray, Steven G. and Diemer, Benedikt and Chen, Zhaoting and Neuhold, Alexander G. and Schnapp, M. A. and Peruzzi, T. and Bramble, D.},",
        "  title   = {THEHALOMOD: An online calculator for the halo model},",
        "  journal = {Astronomy and Computing},",
        "  year    = {2021},",
        "  volume  = {36},",
        "  pages   = {100487},",
        "  doi     = {10.1016/j.ascom.2021.100487}",
        "}",
        "",
        "@article{Zheng2007HOD,",
        "  author  = {Zheng, Zheng and Coil, Alison L. and Zehavi, Idit},",
        "  title   = {Galaxy Evolution from Halo Occupation Distribution Modeling of DEEP2 and SDSS Galaxy Clustering},",
        "  journal = {ApJ},",
        "  year    = {2007},",
        "  volume  = {667},",
        "  number  = {2},",
        "  pages   = {760--779},",
        "  doi     = {10.1086/521074}",
        "}",
        "",
        "@article{Tinker2010Bias,",
        "  author  = {Tinker, Jeremy L. and Robertson, Brant E. and Kravtsov, Andrey V. and Klypin, Anatoly and Warren, Michael S. and Yepes, Gustavo and Gottl{\\\"o}ber, Stefan},",
        "  title   = {The Large-scale Bias of Dark Matter Halos: Numerical Calibration and Model Tests},",
        "  journal = {ApJ},",
        "  year    = {2010},",
        "  volume  = {724},",
        "  number  = {2},",
        "  pages   = {878--886},",
        "  doi     = {10.1088/0004-637X/724/2/878}",
        "}",
    ]
    .join("\n")
}

/// Generate a reproducible Python 3 script (`run_halotools.py`) reproducing the exact GUI
/// parameters using `halomod` (analytic halo model) and `halotools` (mock catalog + wp).
pub fn generate_halotools_script(req: &HalotoolsRequest) -> String {
    let hmf_name = match req.halo_model {
        HaloModelFamily::Tinker10 => "Tinker10",
        HaloModelFamily::ShethTormen => "SMT",
    };
    let bias_name = match req.halo_model {
        HaloModelFamily::Tinker10 => "Tinker10",
        HaloModelFamily::ShethTormen => "SMT01",
    };
    let modulate = if req.modulate_with_cen { "True" } else { "False" };

    format!(
        r#"#!/usr/bin/env python3
"""
Reproducible halotools / halomod HOD & Galaxy-Halo Clustering Script
Generated by HaloSight Dual-Engine Astronomy Toolkit
References: Hearin et al. (2017, AJ 154, 190); Murray et al. (2021, A&C 36, 100487);
            Zheng et al. (2007, ApJ 667, 760)
Install: pip install halotools halomod
"""
import numpy as np

# --- Zheng et al. (2007) 5-Parameter HOD ---
HOD_PARAMS = {{
    "logMmin": {log_m_min:.4},
    "sigma_logM": {sigma_log_m:.4},
    "logM0": {log_m0:.4},
    "logM1": {log_m1:.4},
    "alpha": {alpha:.4},
}}
REDSHIFT = {redshift:.4}
PI_MAX = {pi_max:.2}  # h^-1 Mpc
MODULATE_WITH_CEN = {modulate}

# --- Flat LambdaCDM Cosmology ---
OMEGA_M = {omega_m:.4}
OMEGA_B = {omega_b:.4}
H_LITTLE = {h:.4}
SIGMA_8 = {sigma_8:.4}
N_S = {n_s:.4}


def run_halomod_analytic():
    from astropy.cosmology import FlatLambdaCDM
    from halomod import TracerHaloModel

    cosmo = FlatLambdaCDM(H0=100.0 * H_LITTLE, Om0=OMEGA_M, Ob0=OMEGA_B)
    hm = TracerHaloModel(
        z=REDSHIFT,
        cosmo_model=cosmo,
        sigma_8=SIGMA_8,
        n=N_S,
        hmf_model="{hmf_name}",
        bias_model="{bias_name}",
        hod_model="Zheng05",
        hod_params={{
            "M_min": HOD_PARAMS["logMmin"],
            "sig_logm": HOD_PARAMS["sigma_logM"],
            "M_0": HOD_PARAMS["logM0"],
            "M_1": HOD_PARAMS["logM1"],
            "alpha": HOD_PARAMS["alpha"],
            "central": MODULATE_WITH_CEN,
        }},
    )
    print(f"[halomod] n_gal = {{hm.mean_tracer_den:.4e}} h^3 Mpc^-3")
    print(f"[halomod] f_sat = {{hm.satellite_fraction:.4f}}")
    print(f"[halomod] b_gal = {{hm.bias_effective_tracer:.4f}}")
    return hm


def run_halotools_mock():
    from halotools.empirical_models import PrebuiltHodModelFactory
    from halotools.mock_observables import wp
    from halotools.sim_manager import FakeSim

    model = PrebuiltHodModelFactory(
        "zheng07",
        redshift=REDSHIFT,
        modulate_with_cenocc=MODULATE_WITH_CEN,
    )
    model.param_dict.update(HOD_PARAMS)

    halocat = FakeSim(num_halos_per_massbin=1500, redshift=REDSHIFT)
    model.populate_mock(halocat)
    gals = model.mock.galaxy_table
    coords = np.vstack([gals["x"], gals["y"], gals["z"]]).T
    rp_bins = np.logspace(-1.0, 1.5, 16)
    wp_vals = wp(coords, rp_bins, PI_MAX, period=model.mock.Lbox)
    f_sat = np.mean(gals["gal_type"] == "satellites")
    print(f"[halotools] N_gal = {{len(gals)}}, f_sat = {{f_sat:.4f}}, wp[0] = {{wp_vals[0]:.2f}} h^-1 Mpc")
    return model, rp_bins, wp_vals


if __name__ == "__main__":
    try:
        run_halomod_analytic()
    except ImportError:
        print("halomod not installed: pip install halomod")
    try:
        run_halotools_mock()
    except ImportError:
        print("halotools not installed: pip install halotools")
"#,
        log_m_min = req.log_m_min,
        sigma_log_m = req.sigma_log_m,
        log_m0 = req.log_m0,
        log_m1 = req.log_m1,
        alpha = req.alpha,
        redshift = req.redshift,
        pi_max = req.pi_max_mpc_h,
        modulate = modulate,
        omega_m = req.omega_m,
        omega_b = req.omega_b,
        h = req.h,
        sigma_8 = req.sigma_8,
        n_s = req.n_s,
        hmf_name = hmf_name,
        bias_name = bias_name,
    )
}

/// Run the native Rust Zheng+07 HOD & 1h+2h Halo Model solver.
pub fn run_halotools_toolkit(req: &HalotoolsRequest) -> Result<HalotoolsResult, String> {
    validate_request(req)?;

    let growth_d_z = linear_growth_factor(req.redshift, req.omega_m);
    let plin_grid = LinearPowerGrid::build(req, growth_d_z);
    let rho_m0 = req.omega_m * RHO_CRIT_0; // h^2 M_sun / Mpc^3 -> mass in h^-1 M_sun gives R in h^-1 Mpc
    let zp1_3 = (1.0 + req.redshift).powi(3);
    let omega_m_z = (req.omega_m * zp1_3) / (req.omega_m * zp1_3 + (1.0 - req.omega_m));

    // 1. Dense halo mass grid: log10(M / (h^-1 M_sun)) in [10.0, 15.6]
    let n_m = 141usize;
    let log_m_min_grid = 10.0;
    let log_m_max_grid = 15.6;
    let d_log_m = (log_m_max_grid - log_m_min_grid) / (n_m - 1) as f64;
    let d_ln_m = d_log_m * 10.0_f64.ln();

    let mut log_m_arr = Vec::with_capacity(n_m);
    let mut m_arr = Vec::with_capacity(n_m);
    let mut r200_arr = Vec::with_capacity(n_m);
    let mut sigma_arr = Vec::with_capacity(n_m);
    let mut ln_sigma_arr = Vec::with_capacity(n_m);

    let inv_4pi_rho_3 = 3.0 / (4.0 * PI * rho_m0);
    let inv_cbrt_200 = 1.0 / 200.0_f64.cbrt();
    let m_step = d_ln_m.exp();
    let r_step = (d_ln_m / 3.0).exp();
    let mut m = 10.0_f64.powf(log_m_min_grid);
    let mut r_lagr = (m * inv_4pi_rho_3).cbrt();
    for i in 0..n_m {
        let lm = log_m_min_grid + i as f64 * d_log_m;
        if i > 0 {
            m *= m_step;
            r_lagr *= r_step;
        }
        // Virial / R200m radius: 4/3 pi R200^3 * (200 * rho_m0) = M => R200 = R_lagr / 200^(1/3)
        let r200 = r_lagr * inv_cbrt_200;
        let sig = plin_grid.sigma_r(r_lagr);
        log_m_arr.push(lm);
        m_arr.push(m);
        r200_arr.push(r200);
        sigma_arr.push(sig);
        ln_sigma_arr.push(sig.ln());
    }

    let hmf_cache = HmfBiasCache::new(req.redshift, req.halo_model);
    let conc_cache = ConcentrationCache::new(req.redshift, omega_m_z);
    let mut n_cen_arr = Vec::with_capacity(n_m);
    let mut sat_cond_arr = Vec::with_capacity(n_m);
    let mut n_sat_arr = Vec::with_capacity(n_m);
    let mut dndlnm_arr = Vec::with_capacity(n_m);
    let mut bias_arr = Vec::with_capacity(n_m);
    let mut c200_arr = Vec::with_capacity(n_m);

    // Hoist HOD mass thresholds and finite-difference reciprocals out of the 141-bin mass loop
    let inv_d_ln_m = 1.0 / d_ln_m;
    let inv_2d_ln_m = 0.5 * inv_d_ln_m;
    let inv_sigma_log_m = 1.0 / req.sigma_log_m.max(1e-4);
    let m0_sat = (req.log_m0 * std::f64::consts::LN_10).exp();
    let inv_m1_sat = 1.0 / (req.log_m1 * std::f64::consts::LN_10).exp().max(1e-30);

    for i in 0..n_m {
        // d ln(1/sigma) / d ln M == -d ln(sigma) / d ln M
        let d_ln_sig_inv = if i == 0 {
            (ln_sigma_arr[0] - ln_sigma_arr[1]) * inv_d_ln_m
        } else if i == n_m - 1 {
            (ln_sigma_arr[n_m - 2] - ln_sigma_arr[n_m - 1]) * inv_d_ln_m
        } else {
            (ln_sigma_arr[i - 1] - ln_sigma_arr[i + 1]) * inv_2d_ln_m
        }
        .max(0.0);

        let (f_sig, bh) = hmf_cache.eval(sigma_arr[i]);
        let dndlnm = (f_sig * (rho_m0 / m_arr[i]) * d_ln_sig_inv).max(0.0);
        let lm = log_m_arr[i];
        let nc = (0.5 * (1.0 + erf_approx((lm - req.log_m_min) * inv_sigma_log_m))).clamp(0.0, 1.0);
        let sat_cond = if lm <= req.log_m0 {
            0.0
        } else {
            let diff = (m_arr[i] - m0_sat).max(0.0);
            if diff <= 0.0 {
                0.0
            } else {
                let val = (diff * inv_m1_sat).powf(req.alpha);
                if val.is_finite() {
                    val.max(0.0)
                } else {
                    0.0
                }
            }
        };
        let ns = if req.modulate_with_cen {
            nc * sat_cond
        } else {
            sat_cond
        };
        let c200 = conc_cache.c200m_from_m200m(m_arr[i]) * req.sat_conc_ratio;

        n_cen_arr.push(nc);
        sat_cond_arr.push(sat_cond);
        n_sat_arr.push(ns);
        dndlnm_arr.push(dndlnm);
        bias_arr.push(bh);
        c200_arr.push(c200);
    }

    // 2. Integrate scalar HOD summary quantities
    let mut n_cen_tot = 0.0;
    let mut n_sat_tot = 0.0;
    let mut bias_num = 0.0;
    let mut mean_lm_num = 0.0;
    for i in 0..n_m {
        let w = if i == 0 || i == n_m - 1 { 0.5 } else { 1.0 } * d_ln_m;
        let dn = dndlnm_arr[i];
        let nc = n_cen_arr[i];
        let ns = n_sat_arr[i];
        let nt = nc + ns;
        n_cen_tot += w * dn * nc;
        n_sat_tot += w * dn * ns;
        bias_num += w * dn * bias_arr[i] * nt;
        mean_lm_num += w * dn * nt * log_m_arr[i];
    }

    let n_gal = (n_cen_tot + n_sat_tot).max(1e-18);
    let f_sat = (n_sat_tot / n_gal).clamp(0.0, 1.0);
    let b_gal = (bias_num / n_gal).clamp(0.3, 30.0);
    let mean_log_m_halo = (mean_lm_num / n_gal).clamp(log_m_min_grid, log_m_max_grid);

    // Subsample HOD curve cleanly to ~71 points (every 2nd mass bin) for compact JSON
    let mut hod_curve = Vec::with_capacity(71);
    for i in (0..n_m).step_by(2) {
        hod_curve.push(HodMassPoint {
            log_m_msun_h: log_m_arr[i],
            n_cen: n_cen_arr[i],
            n_sat: n_sat_arr[i],
            n_tot: n_cen_arr[i] + n_sat_arr[i],
            dndlnm: dndlnm_arr[i],
            halo_bias: bias_arr[i],
            c200: c200_arr[i],
        });
    }

    // 3. Evaluate 1-halo + 2-halo galaxy power spectrum P_gg(k) on a dense k grid
    let n_k_out = 96usize;
    let k_min = 1e-3_f64;
    let k_max = 30.0_f64;
    let ln_k_min = k_min.ln();
    let d_lnk_out = (k_max.ln() - ln_k_min) / (n_k_out - 1) as f64;

    let inv_ng = 1.0 / n_gal;
    let inv_ng2 = inv_ng * inv_ng;

    // Precompute k-independent active mass-bin weights and NFW constants once before the 96 x 141 k-loop.
    #[derive(Clone, Copy)]
    struct MassBinKWork {
        r_s: f64,
        c: f64,
        one_plus_c: f64,
        inv_norm: f64,
        w_cs: f64,
        w_ss: f64,
        w_2h_sat: f64,
    }
    let modulate_with_cen = req.modulate_with_cen;
    let mut w_2h_cen_sum = 0.0_f64;
    let mut active_bins: Vec<MassBinKWork> = Vec::with_capacity(n_m);
    for im in 0..n_m {
        let dn = dndlnm_arr[im];
        let nc = n_cen_arr[im];
        let ns = n_sat_arr[im];
        if dn <= 0.0 || (nc <= 0.0 && ns <= 0.0) {
            continue;
        }
        let w_dn = if im == 0 || im == n_m - 1 { 0.5 } else { 1.0 } * d_ln_m * dn;
        let c = c200_arr[im].max(1.0);
        let one_plus_c = 1.0 + c;
        let norm = one_plus_c.ln() - c / one_plus_c;
        let inv_norm = if norm > 1e-12 { 1.0 / norm } else { 0.0 };
        let (n_cs_pair, n_ss_pair) = if modulate_with_cen {
            let lambda = sat_cond_arr[im];
            // Enforced central condition: <N_cen N_sat> = n_c * lambda = n_s,
            // <N_sat (N_sat - 1)> = n_c * lambda^2.
            (ns, nc * lambda * lambda)
        } else {
            // Independent occupations: <N_cen N_sat> = n_c * n_s,
            // <N_sat (N_sat - 1)> = n_s^2.
            (nc * ns, ns * ns)
        };
        let w_dn_b = w_dn * bias_arr[im];
        w_2h_cen_sum += w_dn_b * nc;
        active_bins.push(MassBinKWork {
            r_s: r200_arr[im] / c,
            c,
            one_plus_c,
            inv_norm,
            w_cs: w_dn * n_cs_pair,
            w_ss: w_dn * n_ss_pair,
            w_2h_sat: w_dn_b * ns,
        });
    }

    let power_spectrum: Vec<PowerSpectrumPoint> = (0..n_k_out)
        .into_par_iter()
        .map(|ik| {
            let lk = ln_k_min + ik as f64 * d_lnk_out;
            let kv = lk.exp();
            let p_lin = plin_grid.eval_p_lin_ln(lk);

            let mut i_cs = 0.0;
            let mut i_ss = 0.0;
            let mut i_2h_sat = 0.0;
            for b in &active_bins {
                let u = nfw_fourier_u_precomp(kv, b.r_s, b.c, b.one_plus_c, b.inv_norm);
                i_cs += b.w_cs * u;
                i_ss += b.w_ss * u * u;
                i_2h_sat += b.w_2h_sat * u;
            }
            let i_2h = w_2h_cen_sum + i_2h_sat;

            let p_1h_cs = (2.0 * inv_ng2 * i_cs).max(0.0);
            let p_1h_ss = (inv_ng2 * i_ss).max(0.0);
            let p_1h = p_1h_cs + p_1h_ss;
            let b_eff_k = i_2h * inv_ng;
            let p_2h = (p_lin * b_eff_k * b_eff_k).max(0.0);
            let p_gg = p_1h + p_2h;

            PowerSpectrumPoint {
                k_h_mpc: kv,
                p_lin,
                p_1h_cs,
                p_1h_ss,
                p_1h,
                p_2h,
                p_gg,
            }
        })
        .collect();

    // Find 1h/2h crossover wavenumber k_cross where p_1h overtakes p_2h
    let mut k_cross_h_mpc = 0.5;
    for pair in power_spectrum.windows(2) {
        let d0 = pair[0].p_1h - pair[0].p_2h;
        let d1 = pair[1].p_1h - pair[1].p_2h;
        if d0 <= 0.0 && d1 >= 0.0 && (d1 - d0).abs() > 1e-30 {
            let frac = (-d0 / (d1 - d0)).clamp(0.0, 1.0);
            k_cross_h_mpc =
                (pair[0].k_h_mpc.ln() * (1.0 - frac) + pair[1].k_h_mpc.ln() * frac).exp();
            break;
        }
    }

    // 4. Compute 3D correlation function xi(r) via Filon-trapezoidal spherical Bessel transform
    //    of P(k), then projected correlation w_p(r_p) = 2 * int_0^{pi_max} xi(sqrt(rp^2 + pi^2)) d(pi).
    //    Rewriting xi(r) = int_{k_min}^{k_max} f(k) sin(kr) dk with
    //    f(k) = k P(k) exp(-k^2 / 25^2) / (2 pi^2 r) and integrating the piecewise-linear envelope
    //    against sin(kr) analytically eliminates Nyquist aliasing at large k*r.
    //    Precompute r-independent k damping weights and per-interval Filon coefficients once
    //    outside the 90-point r loop.
    let k_damp_inv2 = 1.0 / (25.0 * 25.0);
    let inv_2pi2 = 1.0 / (2.0 * PI * PI);
    struct FilonInterval {
        k1: f64,
        h: f64,
        inv_h: f64,
        wp1h_0: f64,
        wp1h_1: f64,
        wp2h_0: f64,
        wp2h_1: f64,
        small_c0_1h: f64,
        small_c1_1h: f64,
        small_c0_2h: f64,
        small_c1_2h: f64,
    }
    let w_k: Vec<f64> = power_spectrum
        .iter()
        .map(|pt| {
            let k = pt.k_h_mpc;
            k * (-k * k * k_damp_inv2).exp() * inv_2pi2
        })
        .collect();
    let filon_intervals: Vec<FilonInterval> = (1..power_spectrum.len())
        .map(|i| {
            let p0 = &power_spectrum[i - 1];
            let p1 = &power_spectrum[i];
            let k0 = p0.k_h_mpc;
            let k1 = p1.k_h_mpc;
            let h = k1 - k0;
            let w0 = w_k[i - 1];
            let w1 = w_k[i];
            let wp1h_0 = w0 * p0.p_1h;
            let wp1h_1 = w1 * p1.p_1h;
            let wp2h_0 = w0 * p0.p_2h;
            let wp2h_1 = w1 * p1.p_2h;
            let half_h_k0 = 0.5 * h * k0;
            let half_h_k1 = 0.5 * h * k1;
            FilonInterval {
                k1,
                h,
                inv_h: 1.0 / h,
                wp1h_0,
                wp1h_1,
                wp2h_0,
                wp2h_1,
                small_c0_1h: half_h_k0 * wp1h_0,
                small_c1_1h: half_h_k1 * wp1h_1,
                small_c0_2h: half_h_k0 * wp2h_0,
                small_c1_2h: half_h_k1 * wp2h_1,
            }
        })
        .collect();

    let k_start = power_spectrum.first().map_or(0.0, |p| p.k_h_mpc);
    let eval_xi_components = |r: f64| -> (f64, f64) {
        let mut xi_1h = 0.0;
        let mut xi_2h = 0.0;
        if filon_intervals.is_empty() {
            return (0.0, 0.0);
        }
        let inv_r = 1.0 / r;
        let inv_r2 = inv_r * inv_r;
        let inv_r3 = inv_r2 * inv_r;

        let mut theta0 = k_start * r;
        let (mut sin0, mut cos0) = theta0.sin_cos();

        for seg in &filon_intervals {
            let theta1 = seg.k1 * r;
            let (sin1, cos1) = theta1.sin_cos();
            let dtheta = r * seg.h;

            if dtheta < 1e-3 {
                // Small-angle fallback: trapezoidal rule on k^2 P(k) j0(kr) exp(-k^2/625) / (2 pi^2)
                let j0_0 = if theta0 < 1e-4 {
                    1.0 - theta0 * theta0 * (1.0 / 6.0)
                } else {
                    sin0 / theta0
                };
                let j0_1 = if theta1 < 1e-4 {
                    1.0 - theta1 * theta1 * (1.0 / 6.0)
                } else {
                    sin1 / theta1
                };
                xi_1h += seg.small_c0_1h * j0_0 + seg.small_c1_1h * j0_1;
                xi_2h += seg.small_c0_2h * j0_0 + seg.small_c1_2h * j0_1;
            } else {
                // Analytical Filon-trapezoidal quadrature of int_{k0}^{k1} [f0 + (f1-f0)(k-k0)/h] sin(kr) dk
                let ds_term = (sin1 - sin0) * inv_r3 * seg.inv_h;
                let a0 = cos0 * inv_r2 - ds_term;
                let a1 = -cos1 * inv_r2 + ds_term;
                xi_1h += a0 * seg.wp1h_0 + a1 * seg.wp1h_1;
                xi_2h += a0 * seg.wp2h_0 + a1 * seg.wp2h_1;
            }

            theta0 = theta1;
            sin0 = sin1;
            cos0 = cos1;
        }
        (xi_1h, xi_2h)
    };

    // Precompute xi_1h(r), xi_2h(r) on a dense 3D r grid for fast, smooth Abel/pi quadrature
    let n_r = 90usize;
    let r_min = 0.05_f64;
    let r_max = 220.0_f64;
    let ln_r_start = r_min.ln();
    let d_lnr = (r_max.ln() - ln_r_start) / (n_r - 1) as f64;
    let mut ln_r_grid = Vec::with_capacity(n_r);
    let mut xi_1h_grid = Vec::with_capacity(n_r);
    let mut xi_2h_grid = Vec::with_capacity(n_r);
    for ir in 0..n_r {
        let lr = ln_r_start + ir as f64 * d_lnr;
        let rv = lr.exp();
        let (x1, x2) = eval_xi_components(rv);
        ln_r_grid.push(lr);
        xi_1h_grid.push(x1);
        xi_2h_grid.push(x2);
    }

    let ln_r_min = ln_r_grid[0];
    let ln_r_max = ln_r_grid[n_r - 1];
    let inv_d_lnr = 1.0 / d_lnr;
    let last_r = n_r - 1;
    let interp_xi_pair_ln = |lr_raw: f64| -> (f64, f64) {
        if lr_raw <= ln_r_min {
            return (xi_1h_grid[0], xi_2h_grid[0]);
        }
        if lr_raw >= ln_r_max {
            return (0.0, 0.0);
        }
        let pos = (lr_raw - ln_r_min) * inv_d_lnr;
        let idx = (pos.floor() as usize).min(last_r - 1);
        let frac = pos - idx as f64;
        let omf = 1.0 - frac;
        (
            xi_1h_grid[idx] * omf + xi_1h_grid[idx + 1] * frac,
            xi_2h_grid[idx] * omf + xi_2h_grid[idx + 1] * frac,
        )
    };

    // Correlation length r0 where xi_tot(r0) = 1
    let mut r0_mpc_h = 5.0;
    for ir in 0..(n_r - 1) {
        let x0 = xi_1h_grid[ir] + xi_2h_grid[ir];
        let x1 = xi_1h_grid[ir + 1] + xi_2h_grid[ir + 1];
        if x0 >= 1.0 && x1 <= 1.0 && (x0 - x1).abs() > 1e-12 {
            let frac = ((x0 - 1.0) / (x0 - x1)).clamp(0.0, 1.0);
            r0_mpc_h = (ln_r_grid[ir] * (1.0 - frac) + ln_r_grid[ir + 1] * frac).exp();
            break;
        }
    }

    // Projected correlation function w_p(r_p) on 28 log-spaced bins from 0.1 to 40 h^-1 Mpc
    let n_rp = 28usize;
    let rp_min = 0.1_f64;
    let rp_max = 40.0_f64;
    let ln_rp_min = rp_min.ln();
    let d_lnrp = (rp_max.ln() - ln_rp_min) / (n_rp - 1) as f64;

    // Sinh-spaced pi quadrature on [0, pi_max] for high accuracy near pi = 0
    let n_pi = 80usize;
    let u_max = (req.pi_max_mpc_h / 0.25).asinh();
    let du = u_max / (n_pi - 1) as f64;
    let pi_nodes: Vec<(f64, f64)> = (0..n_pi)
        .map(|ip| {
            let u = ip as f64 * du;
            let pi_val = 0.25 * u.sinh();
            let dpi_du = 0.25 * u.cosh();
            let weight = if ip == 0 || ip == n_pi - 1 { 0.5 } else { 1.0 } * du * dpi_du;
            (pi_val * pi_val, 2.0 * weight)
        })
        .collect();

    let mut projected_corr = Vec::with_capacity(n_rp);
    for irp in 0..n_rp {
        let ln_rp = ln_rp_min + irp as f64 * d_lnrp;
        let rp = ln_rp.exp();
        let rp2 = rp * rp;
        let mut wp_1h = 0.0;
        let mut wp_2h = 0.0;
        for &(pi2, two_weight) in &pi_nodes {
            // ln(sqrt(rp^2 + pi^2)) == 0.5 * ln(rp^2 + pi^2) avoids 2,240 sqrt() calls
            let ln_r3d = 0.5 * (rp2 + pi2).ln();
            let (x1, x2) = interp_xi_pair_ln(ln_r3d);
            wp_1h += two_weight * x1;
            wp_2h += two_weight * x2;
        }
        let (xi_1h_rp, xi_2h_rp) = interp_xi_pair_ln(ln_rp);
        let xi_tot = xi_1h_rp + xi_2h_rp;
        projected_corr.push(ProjectedCorrPoint {
            rp_mpc_h: rp,
            wp_1h,
            wp_2h,
            wp_tot: wp_1h + wp_2h,
            xi_tot,
        });
    }

    let (uploaded_results, uploaded_chi2) = evaluate_uploaded_rows(
        &req.uploaded_rows,
        &hod_curve,
        &power_spectrum,
        &projected_corr,
    );

    let summary = HalotoolsSummary {
        n_gal_h3_mpc3: n_gal,
        n_cen_h3_mpc3: n_cen_tot,
        n_sat_h3_mpc3: n_sat_tot,
        f_sat,
        b_gal,
        mean_log_m_halo,
        growth_factor_d_z: growth_d_z,
        r0_mpc_h,
        k_cross_h_mpc,
        uploaded_evaluated: uploaded_results.len(),
        uploaded_chi2,
    };

    let presets = HodSurveyPreset::ALL.iter().map(|p| p.meta()).collect();
    let run_halotools_py = generate_halotools_script(req);
    let bibtex = canonical_bibtex();

    // Ensure SQRT_2 isn't unused if we keep imports clean
    let _ = SQRT_2;

    Ok(HalotoolsResult {
        request: req.clone(),
        presets,
        engine_mode: default_halotools_engine_mode(),
        engine_used: "native_rust (Analytical Preview)".to_string(),
        summary,
        hod_curve,
        power_spectrum,
        projected_corr,
        uploaded_results,
        run_halotools_py,
        bibtex,
    })
}

fn pick_uploaded_f64(obj: &serde_json::Map<String, serde_json::Value>, keys: &[&str]) -> Option<f64> {
    for k in keys {
        if let Some(v) = obj.get(*k) {
            if let Some(f) = v.as_f64().filter(|f| f.is_finite()) {
                return Some(f);
            }
            if let Some(s) = v.as_str() {
                if let Ok(f) = s.trim().parse::<f64>() {
                    if f.is_finite() {
                        return Some(f);
                    }
                }
            }
        }
    }
    None
}

fn interp_sorted_xy(xs: &[f64], ys: &[f64], xq: f64) -> f64 {
    if xs.is_empty() || ys.is_empty() {
        return 0.0;
    }
    if xq <= xs[0] {
        return ys[0];
    }
    let last = xs.len().min(ys.len()) - 1;
    if xq >= xs[last] {
        return ys[last];
    }
    let pos = xs.partition_point(|&v| v < xq);
    let i1 = pos.clamp(1, last);
    let i0 = i1 - 1;
    let dx = (xs[i1] - xs[i0]).max(1e-12);
    let frac = ((xq - xs[i0]) / dx).clamp(0.0, 1.0);
    ys[i0] * (1.0 - frac) + ys[i1] * frac
}

fn evaluate_uploaded_rows(
    rows: &[serde_json::Value],
    hod_curve: &[HodMassPoint],
    power_spectrum: &[PowerSpectrumPoint],
    projected_corr: &[ProjectedCorrPoint],
) -> (Vec<serde_json::Value>, Option<f64>) {
    if rows.is_empty() {
        return (Vec::new(), None);
    }
    let ln_rp: Vec<f64> = projected_corr.iter().map(|p| p.rp_mpc_h.ln()).collect();
    let wp_vals: Vec<f64> = projected_corr.iter().map(|p| p.wp_tot).collect();
    let xi_vals: Vec<f64> = projected_corr.iter().map(|p| p.xi_tot).collect();
    let ln_k: Vec<f64> = power_spectrum.iter().map(|p| p.k_h_mpc.ln()).collect();
    let ln_pgg: Vec<f64> = power_spectrum
        .iter()
        .map(|p| p.p_gg.max(1e-30).ln())
        .collect();
    let lm_grid: Vec<f64> = hod_curve.iter().map(|p| p.log_m_msun_h).collect();
    let nc_grid: Vec<f64> = hod_curve.iter().map(|p| p.n_cen).collect();
    let ns_grid: Vec<f64> = hod_curve.iter().map(|p| p.n_sat).collect();
    let nt_grid: Vec<f64> = hod_curve.iter().map(|p| p.n_tot).collect();
    let dn_grid: Vec<f64> = hod_curve.iter().map(|p| p.dndlnm).collect();
    let bh_grid: Vec<f64> = hod_curve.iter().map(|p| p.halo_bias).collect();

    let mut out = Vec::new();
    let mut chi2_sum = 0.0_f64;
    let mut chi2_count = 0usize;

    for row in rows.iter().take(250) {
        let Some(obj) = row.as_object() else {
            continue;
        };
        if let Some(rp) = pick_uploaded_f64(obj, &["rp_mpc_h", "rp", "r_p", "rp_h_mpc"])
            .filter(|&v| v > 0.0)
        {
            let lr = rp.ln();
            let model_wp = interp_sorted_xy(&ln_rp, &wp_vals, lr);
            let model_xi = interp_sorted_xy(&ln_rp, &xi_vals, lr);
            let mut entry = serde_json::json!({
                "kind": "projected_corr",
                "rp_mpc_h": rp,
                "model_wp": model_wp,
                "model_xi": model_xi,
            });
            if let Some(obs_wp) = pick_uploaded_f64(obj, &["wp_tot", "wp", "w_p", "wp_obs"]) {
                let resid = obs_wp - model_wp;
                entry["observed_wp"] = serde_json::json!(obs_wp);
                entry["residual_wp"] = serde_json::json!(resid);
                if let Some(err) =
                    pick_uploaded_f64(obj, &["wp_err", "err", "sigma_wp", "sigma"])
                        .filter(|&e| e > 0.0)
                {
                    let c2 = (resid / err).powi(2);
                    entry["chi2_contrib"] = serde_json::json!(c2);
                    chi2_sum += c2;
                    chi2_count += 1;
                }
            }
            out.push(entry);
        } else if let Some(k) =
            pick_uploaded_f64(obj, &["k_h_mpc", "k", "k_mpc_h"]).filter(|&v| v > 0.0)
        {
            let model_pk = interp_sorted_xy(&ln_k, &ln_pgg, k.ln()).exp();
            let mut entry = serde_json::json!({
                "kind": "power_spectrum",
                "k_h_mpc": k,
                "model_p_gg": model_pk,
            });
            if let Some(obs_pk) = pick_uploaded_f64(obj, &["p_gg", "pk", "P_gg", "P_k"]) {
                let resid = obs_pk - model_pk;
                entry["observed_p_gg"] = serde_json::json!(obs_pk);
                entry["residual_p_gg"] = serde_json::json!(resid);
                if let Some(err) =
                    pick_uploaded_f64(obj, &["pk_err", "p_err", "err", "sigma"])
                        .filter(|&e| e > 0.0)
                {
                    let c2 = (resid / err).powi(2);
                    entry["chi2_contrib"] = serde_json::json!(c2);
                    chi2_sum += c2;
                    chi2_count += 1;
                }
            }
            out.push(entry);
        } else if let Some(mut lm) = pick_uploaded_f64(
            obj,
            &["log_m_msun_h", "log10_mass", "log_m", "logM", "M_halo", "mass"],
        ) {
            if lm > 30.0 {
                lm = lm.log10();
            }
            let model_nt = interp_sorted_xy(&lm_grid, &nt_grid, lm);
            let mut entry = serde_json::json!({
                "kind": "halo_mass",
                "log_m_msun_h": lm,
                "model_n_cen": interp_sorted_xy(&lm_grid, &nc_grid, lm),
                "model_n_sat": interp_sorted_xy(&lm_grid, &ns_grid, lm),
                "model_n_tot": model_nt,
                "model_dndlnm": interp_sorted_xy(&lm_grid, &dn_grid, lm),
                "model_halo_bias": interp_sorted_xy(&lm_grid, &bh_grid, lm),
            });
            if let Some(obs_nt) = pick_uploaded_f64(obj, &["n_tot", "N_tot", "n_gal"]) {
                entry["observed_n_tot"] = serde_json::json!(obs_nt);
                entry["residual_n_tot"] = serde_json::json!(obs_nt - model_nt);
            }
            out.push(entry);
        }
    }

    (out, (chi2_count > 0).then_some(chi2_sum))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn zheng07_hod_limits_and_monotonicity() {
        // At M = M_min, <N_cen> = 0.5 exactly
        let nc_mid = zheng07_n_cen(12.5, 12.5, 0.4);
        assert!((nc_mid - 0.5).abs() < 1e-6, "N_cen(M_min) should be 0.5, got {nc_mid}");
        // Far below M_min -> 0, far above -> 1
        assert!(zheng07_n_cen(10.0, 12.5, 0.3) < 1e-6);
        assert!((zheng07_n_cen(15.0, 12.5, 0.3) - 1.0).abs() < 1e-6);

        // Satellites strictly 0 for M <= M_0, and strictly increasing above M_0
        assert_eq!(zheng07_n_sat(12.0, 12.0, 0.4, 12.5, 13.5, 1.1, true), 0.0);
        assert_eq!(zheng07_n_sat(12.5, 12.0, 0.4, 12.5, 13.5, 1.1, true), 0.0);
        let ns1 = zheng07_n_sat(13.2, 12.0, 0.4, 12.5, 13.5, 1.1, true);
        let ns2 = zheng07_n_sat(14.0, 12.0, 0.4, 12.5, 13.5, 1.1, true);
        assert!(ns1 > 0.0 && ns2 > ns1, "N_sat must increase monotonically above M_0");
    }

    #[test]
    fn nfw_fourier_profile_satisfies_physical_limits() {
        // u(k -> 0) = 1, u(k -> inf) -> 0, bounded in [0, 1]
        let u0 = nfw_fourier_u(1e-6, 0.5, 8.0);
        assert!((u0 - 1.0).abs() < 1e-5, "u(k->0) must approach 1, got {u0}");
        let u_mid = nfw_fourier_u(5.0, 0.5, 8.0);
        let u_hi = nfw_fourier_u(50.0, 0.5, 8.0);
        assert!(u_mid > 0.0 && u_mid < 1.0, "u_mid should be in (0, 1), got {u_mid}");
        assert!(u_hi < u_mid, "u(k) should decay at high k: {u_hi} vs {u_mid}");
    }

    #[test]
    fn default_sdss_mr21_run_produces_realistic_clustering_and_bias() {
        let req = HalotoolsRequest::default();
        let res = run_halotools_toolkit(&req).expect("default SDSS Mr<-21 run must succeed");

        // SDSS Mr < -21: n_gal ~ 0.5e-3 to 3e-3 h^3 Mpc^-3, f_sat ~ 0.10-0.35, b_g ~ 1.1-1.9
        assert!(
            res.summary.n_gal_h3_mpc3 > 1e-4 && res.summary.n_gal_h3_mpc3 < 1e-2,
            "n_gal out of realistic range: {}",
            res.summary.n_gal_h3_mpc3
        );
        assert!(
            res.summary.f_sat > 0.05 && res.summary.f_sat < 0.45,
            "f_sat out of realistic range: {}",
            res.summary.f_sat
        );
        assert!(
            res.summary.b_gal > 1.0 && res.summary.b_gal < 2.2,
            "b_gal out of realistic range: {}",
            res.summary.b_gal
        );
        assert!(
            res.summary.r0_mpc_h > 3.0 && res.summary.r0_mpc_h < 10.0,
            "r0 out of realistic range: {}",
            res.summary.r0_mpc_h
        );

        // Conservation: n_cen + n_sat == n_gal
        let sum = res.summary.n_cen_h3_mpc3 + res.summary.n_sat_h3_mpc3;
        assert!((sum - res.summary.n_gal_h3_mpc3).abs() / res.summary.n_gal_h3_mpc3 < 1e-9);

        // Large-scale limit: P_2h(k -> 0) ~ b_g^2 * P_lin(k -> 0)
        let first_pk = &res.power_spectrum[0];
        let ratio = first_pk.p_2h / (res.summary.b_gal * res.summary.b_gal * first_pk.p_lin);
        assert!(
            (ratio - 1.0).abs() < 0.03,
            "Large-scale P_2h must converge to b_g^2 P_lin (ratio={ratio})"
        );

        // Projected correlation function finite and positive at small scales
        assert!(res.projected_corr[0].wp_tot > 10.0);
        for pt in &res.projected_corr {
            assert!(pt.wp_tot.is_finite() && pt.wp_1h.is_finite() && pt.wp_2h.is_finite());
        }
    }

    #[test]
    fn higher_halo_mass_threshold_increases_bias_and_lowers_density() {
        let low_mass = HalotoolsRequest {
            log_m_min: 11.96,
            sigma_log_m: 0.38,
            log_m0: 12.01,
            log_m1: 13.28,
            ..HalotoolsRequest::default()
        };
        let high_mass = HalotoolsRequest {
            log_m_min: 13.09,
            sigma_log_m: 0.50,
            log_m0: 13.08,
            log_m1: 14.00,
            ..HalotoolsRequest::default()
        };
        let r_low = run_halotools_toolkit(&low_mass).unwrap();
        let r_high = run_halotools_toolkit(&high_mass).unwrap();

        assert!(
            r_high.summary.b_gal > r_low.summary.b_gal,
            "More massive halos must have higher galaxy bias: {} vs {}",
            r_high.summary.b_gal,
            r_low.summary.b_gal
        );
        assert!(
            r_high.summary.n_gal_h3_mpc3 < r_low.summary.n_gal_h3_mpc3,
            "Higher mass threshold must lower number density"
        );
    }

    #[test]
    fn validates_and_rejects_nan_inf_and_out_of_range_inputs() {
        let nan_req = HalotoolsRequest {
            log_m_min: f64::NAN,
            ..HalotoolsRequest::default()
        };
        assert!(run_halotools_toolkit(&nan_req).is_err());

        let inf_req = HalotoolsRequest {
            alpha: f64::INFINITY,
            ..HalotoolsRequest::default()
        };
        assert!(run_halotools_toolkit(&inf_req).is_err());

        let neg_z = HalotoolsRequest {
            redshift: -0.5,
            ..HalotoolsRequest::default()
        };
        assert!(run_halotools_toolkit(&neg_z).is_err());

        let bad_ob = HalotoolsRequest {
            omega_b: 0.25,
            omega_m: 0.30,
            ..HalotoolsRequest::default()
        };
        assert!(run_halotools_toolkit(&bad_ob).is_err());
    }

    #[test]
    fn python_script_and_bibtex_exporters_contain_canonical_symbols() {
        let req = HalotoolsRequest::default();
        let res = run_halotools_toolkit(&req).unwrap();
        assert!(res.run_halotools_py.contains("PrebuiltHodModelFactory"));
        assert!(res.run_halotools_py.contains("TracerHaloModel"));
        assert!(res.run_halotools_py.contains("hod_model=\"Zheng05\""));
        assert!(res.run_halotools_py.contains("\"central\": MODULATE_WITH_CEN"));
        assert!(!res.run_halotools_py.contains("hod_model=\"Zheng07\""));
        assert!(!res.run_halotools_py.contains("central_condition_inherent"));
        assert!(res.run_halotools_py.contains("12.7800"));
        assert!(res.bibtex.contains("Hearin2017Halotools"));
        assert!(res.bibtex.contains("Murray2021Halomod"));
        assert!(res.bibtex.contains("Zheng2007HOD"));
    }

    #[test]
    fn central_modulated_1h_moments_do_not_double_count_ncen() {
        // Broad central transition where 0 < <N_cen> < 1 overlaps strongly with satellites.
        let modulated_req = HalotoolsRequest {
            log_m_min: 12.80,
            sigma_log_m: 0.80,
            log_m0: 12.10,
            log_m1: 13.50,
            alpha: 1.10,
            modulate_with_cen: true,
            ..HalotoolsRequest::default()
        };
        let res_mod = run_halotools_toolkit(&modulated_req).unwrap();
        // Under the enforced central condition, <N_cen N_sat> = <N_sat>, so as k -> 0 (u -> 1):
        // P_1h_cs(k -> 0) == 2 * n_sat / n_gal^2.
        let expected_p1h_cs_k0 =
            2.0 * res_mod.summary.n_sat_h3_mpc3 / (res_mod.summary.n_gal_h3_mpc3.powi(2));
        let actual_p1h_cs_k0 = res_mod.power_spectrum[0].p_1h_cs;
        let rel_err = (actual_p1h_cs_k0 - expected_p1h_cs_k0).abs() / expected_p1h_cs_k0;
        assert!(
            rel_err < 1e-3,
            "Modulated P_1h_cs(k->0) must match 2*n_sat/n_gal^2 without double-counting N_cen \
             (actual={actual_p1h_cs_k0}, expected={expected_p1h_cs_k0}, rel_err={rel_err})"
        );

        // Without central modulation, <N_cen N_sat> = n_c * lambda < lambda = <N_sat> where n_c < 1.
        let unmodulated_req = HalotoolsRequest {
            modulate_with_cen: false,
            ..modulated_req
        };
        let res_unmod = run_halotools_toolkit(&unmodulated_req).unwrap();
        let upper_bound =
            2.0 * res_unmod.summary.n_sat_h3_mpc3 / (res_unmod.summary.n_gal_h3_mpc3.powi(2));
        assert!(
            res_unmod.power_spectrum[0].p_1h_cs < upper_bound * 0.99,
            "Unmodulated P_1h_cs(k->0) should be strictly below 2*n_sat/n_gal^2 when M_0 < M_min"
        );
    }

    #[test]
    fn projected_correlation_preserves_signed_large_scale_anticorrelation() {
        let req_100 = HalotoolsRequest {
            pi_max_mpc_h: 100.0,
            ..HalotoolsRequest::default()
        };
        let req_200 = HalotoolsRequest {
            pi_max_mpc_h: 200.0,
            ..HalotoolsRequest::default()
        };
        let res_100 = run_halotools_toolkit(&req_100).unwrap();
        let res_200 = run_halotools_toolkit(&req_200).unwrap();

        // Exact signed additivity: wp_tot == wp_1h + wp_2h everywhere (no premature clamping).
        for pt in &res_200.projected_corr {
            assert!(
                (pt.wp_tot - (pt.wp_1h + pt.wp_2h)).abs() < 1e-12,
                "wp_tot must equal signed wp_1h + wp_2h"
            );
        }

        // At large r_p (~40 h^-1 Mpc), integrating pi from 100 to 200 h^-1 Mpc crosses into
        // the physically negative large-scale two-halo anticorrelation regime (r > ~130 h^-1 Mpc),
        // reducing wp_2h compared to pi_max = 100 h^-1 Mpc.
        let wp2h_100 = res_100.projected_corr.last().unwrap().wp_2h;
        let wp2h_200 = res_200.projected_corr.last().unwrap().wp_2h;
        assert!(
            wp2h_200 < wp2h_100,
            "Signed projection through large-scale negative xi_2h must reduce wp_2h at pi_max=200 \
             relative to pi_max=100 (wp2h_200={wp2h_200}, wp2h_100={wp2h_100})"
        );
    }

    #[test]
    fn filon_bessel_transform_eliminates_nyquist_aliasing_in_one_halo_term() {
        let req = HalotoolsRequest::default();
        let res = run_halotools_toolkit(&req).unwrap();

        // Beyond typical halo virial diameters (~10 Mpc/h), the 1-halo projected correlation
        // wp_1h(r_p) must decay smoothly to near zero instead of aliasing to O(10-35) Mpc/h.
        for pt in &res.projected_corr {
            if pt.rp_mpc_h >= 10.0 {
                assert!(
                    pt.wp_1h.abs() < 1.0,
                    "1-halo wp_1h({}) = {} shows Nyquist aliasing (expected |wp_1h| < 1.0)",
                    pt.rp_mpc_h,
                    pt.wp_1h
                );
            }
        }
        // At r_p ~ 40 Mpc/h, wp_tot must be dominated by the 2-halo term (wp_1h ~ 0.08 vs wp_2h ~ 1.67).
        let outer = res.projected_corr.last().unwrap();
        assert!(
            outer.wp_1h.abs() < 0.10 * outer.wp_2h.abs().max(1.0),
            "Outer wp_1h ({}) should be negligible vs wp_2h ({})",
            outer.wp_1h,
            outer.wp_2h
        );
    }

    #[test]
    fn tinker08_redshift_evolution_uses_exact_alpha_for_delta_200m() {
        let sigma = 1.2;
        let alpha_expected = 10.0_f64.powf(-(0.75 / (200.0_f64 / 75.0).log10()).powf(1.2));
        assert!(
            (alpha_expected - 0.01067).abs() < 1e-4,
            "alpha(200) should be ~0.01067, got {alpha_expected}"
        );

        for z in [1.0, 5.0] {
            let (f_sig, _) = hmf_and_bias(sigma, z, HaloModelFamily::Tinker10);
            let zp1 = 1.0 + z;
            let a_amp = 0.186 * zp1.powf(-0.14);
            let a_exp = 1.47 * zp1.powf(-0.06);
            let b_par = 2.57 * zp1.powf(-alpha_expected);
            let f_expected = a_amp * ((sigma / b_par).powf(-a_exp) + 1.0) * (-1.19 / (sigma * sigma)).exp();
            assert!(
                (f_sig - f_expected).abs() < 1e-12,
                "Tinker08 f(sigma, z={z}) mismatch: got {f_sig}, expected {f_expected}"
            );
            // Verify high-z HMF is not artificially suppressed by the old 0.145 exponent
            let b_buggy = 2.57 * zp1.powf(-0.145);
            let f_buggy = a_amp * ((sigma / b_buggy).powf(-a_exp) + 1.0) * (-1.19 / (sigma * sigma)).exp();
            assert!(
                f_sig > f_buggy * 1.05,
                "Corrected Tinker08 f(sigma, z={z})={f_sig} should exceed buggy alpha=0.145 value {f_buggy}"
            );
        }
    }

    #[test]
    fn dutton_maccio_c200_extreme_z_and_mass_no_inversion_or_nan() {
        let masses = [1.0e8_f64, 1.0e12, 10.0_f64.powf(15.5)];
        for z in [-1.0_f64, 0.0, 3.0, 5.0, 15.0] {
            let cs: Vec<f64> = masses.iter().map(|&m| dutton_maccio_c200(m, z)).collect();
            for (&m, &c) in masses.iter().zip(cs.iter()) {
                assert!(c.is_finite() && (2.0..=25.0).contains(&c), "z={z} m={m:.2e} -> c={c}");
            }
            assert!(
                cs[0] >= cs[1] && cs[1] >= cs[2],
                "dutton_maccio_c200 inverted at z={z}: {:?}",
                cs
            );
        }
        assert!(dutton_maccio_c200(10.0_f64.powf(15.5), 15.0) < 5.0);
    }

    #[test]
    fn precomputed_nfw_filon_and_pi_quadrature_preserve_1e12_parity() {
        // 1. Verify nfw_fourier_u_with_norm parity against direct nfw_fourier_u.
        for &(k, r200, c200) in &[(0.01_f64, 0.5_f64, 8.0_f64), (1.5, 1.2, 4.5), (12.0, 0.8, 12.0)] {
            let c = c200.max(1.0);
            let norm = (1.0 + c).ln() - c / (1.0 + c);
            let fast = nfw_fourier_u_with_norm(k, r200, c, norm);
            let direct = nfw_fourier_u(k, r200, c200);
            let rel = (fast - direct).abs() / direct.abs().max(1e-30);
            assert!(rel <= 1e-12, "nfw_fourier_u parity mismatch: rel={rel}");
        }

        // 2. Verify full toolkit xi(r) / w_p(r_p) against direct unoptimized Filon & sinh quadrature.
        let req = HalotoolsRequest::default();
        let res = run_halotools_toolkit(&req).unwrap();
        let k_damp_inv2 = 1.0 / (25.0 * 25.0);
        let inv_2pi2 = 1.0 / (2.0 * PI * PI);

        let eval_xi_direct = |r: f64| -> (f64, f64) {
            let mut xi_1h = 0.0;
            let mut xi_2h = 0.0;
            let inv_r2 = 1.0 / (r * r);
            let inv_r3 = inv_r2 / r;
            for pair in res.power_spectrum.windows(2) {
                let k0 = pair[0].k_h_mpc;
                let k1 = pair[1].k_h_mpc;
                let h = k1 - k0;
                let w0 = k0 * (-k0 * k0 * k_damp_inv2).exp() * inv_2pi2;
                let w1 = k1 * (-k1 * k1 * k_damp_inv2).exp() * inv_2pi2;
                let dtheta = r * h;
                if dtheta < 1e-3 {
                    let kr0 = k0 * r;
                    let kr1 = k1 * r;
                    let j0_0 = if kr0 < 1e-4 { 1.0 - kr0 * kr0 / 6.0 } else { kr0.sin() / kr0 };
                    let j0_1 = if kr1 < 1e-4 { 1.0 - kr1 * kr1 / 6.0 } else { kr1.sin() / kr1 };
                    let c0 = 0.5 * h * w0 * k0 * j0_0;
                    let c1 = 0.5 * h * w1 * k1 * j0_1;
                    xi_1h += c0 * pair[0].p_1h + c1 * pair[1].p_1h;
                    xi_2h += c0 * pair[0].p_2h + c1 * pair[1].p_2h;
                } else {
                    let theta0 = k0 * r;
                    let theta1 = k1 * r;
                    let ds_term = (theta1.sin() - theta0.sin()) * inv_r3 / h;
                    let wt0 = w0 * (theta0.cos() * inv_r2 - ds_term);
                    let wt1 = w1 * (-theta1.cos() * inv_r2 + ds_term);
                    xi_1h += wt0 * pair[0].p_1h + wt1 * pair[1].p_1h;
                    xi_2h += wt0 * pair[0].p_2h + wt1 * pair[1].p_2h;
                }
            }
            (xi_1h, xi_2h)
        };

        let n_r = 90usize;
        let r_min = 0.05_f64;
        let r_max = 220.0_f64;
        let d_lnr = (r_max.ln() - r_min.ln()) / (n_r - 1) as f64;
        let mut ln_r_grid = Vec::with_capacity(n_r);
        let mut xi_1h_grid = Vec::with_capacity(n_r);
        let mut xi_2h_grid = Vec::with_capacity(n_r);
        for ir in 0..n_r {
            let lr = r_min.ln() + ir as f64 * d_lnr;
            let (x1, x2) = eval_xi_direct(lr.exp());
            ln_r_grid.push(lr);
            xi_1h_grid.push(x1);
            xi_2h_grid.push(x2);
        }
        let interp_xi = |r: f64, arr: &[f64]| -> f64 {
            let lr = r.max(r_min).ln();
            if lr <= ln_r_grid[0] {
                return arr[0];
            }
            let last = ln_r_grid.len() - 1;
            if lr >= ln_r_grid[last] {
                return 0.0;
            }
            let pos = (lr - ln_r_grid[0]) / d_lnr;
            let idx = (pos.floor() as usize).min(last - 1);
            let frac = pos - idx as f64;
            arr[idx] * (1.0 - frac) + arr[idx + 1] * frac
        };

        let n_pi = 80usize;
        let u_max = (req.pi_max_mpc_h / 0.25).asinh();
        let du = u_max / (n_pi - 1) as f64;
        for pt in &res.projected_corr {
            let rp = pt.rp_mpc_h;
            let mut wp_1h = 0.0;
            let mut wp_2h = 0.0;
            for ip in 0..n_pi {
                let u = ip as f64 * du;
                let pi_val = 0.25 * u.sinh();
                let dpi_du = 0.25 * u.cosh();
                let r3d = (rp * rp + pi_val * pi_val).sqrt();
                let weight = if ip == 0 || ip == n_pi - 1 { 0.5 } else { 1.0 } * du * dpi_du;
                wp_1h += 2.0 * weight * interp_xi(r3d, &xi_1h_grid);
                wp_2h += 2.0 * weight * interp_xi(r3d, &xi_2h_grid);
            }
            let err_1h = (pt.wp_1h - wp_1h).abs() / wp_1h.abs().max(1e-12);
            let err_2h = (pt.wp_2h - wp_2h).abs() / wp_2h.abs().max(1e-12);
            assert!(err_1h <= 1e-12, "wp_1h mismatch at rp={rp}: rel={err_1h}");
            assert!(err_2h <= 1e-12, "wp_2h mismatch at rp={rp}: rel={err_2h}");
        }
    }

    #[test]
    fn hu_kravtsov_c200c_to_c200m_satisfies_exact_nfw_overdensity_identity() {
        // Hu & Kravtsov (2003, ApJ 584, 702, Appendix C):
        // f_NFW(c_200m) / c_200m^3 = Omega_m(z) * f_NFW(c_200c) / c_200c^3
        let f_nfw = |c: f64| -> f64 { (1.0 + c).ln() - c / (1.0 + c) };
        let c200c = 8.0;
        let omega_m0 = 0.315;
        let c200m = convert_c200c_to_c200m_hu_kravtsov(c200c, omega_m0);

        let lhs = f_nfw(c200m) / c200m.powi(3);
        let rhs = omega_m0 * f_nfw(c200c) / c200c.powi(3);
        let rel_err = (lhs - rhs).abs() / rhs;
        assert!(
            rel_err < 1.0e-11,
            "Hu & Kravtsov (2003) identity violated: c200m={c200m:.6}, rel_err={rel_err:.3e}"
        );
        // At z = 0 (Omega_m = 0.315), c_200c = 8.0 converts to c_200m ~ 12.83 (~1.6x higher)
        assert!(
            (c200m - 12.83).abs() < 0.15,
            "Expected c_200m ~ 12.83 for c_200c=8.0 at Omega_m=0.315, got {c200m:.4}"
        );

        // At high redshift (Omega_m(z) -> 1), c_200m must converge to c_200c
        let c_high_z = convert_c200c_to_c200m_hu_kravtsov(c200c, 1.0);
        assert!((c_high_z - c200c).abs() < 1.0e-12);

        // Coupled M_200m <-> M_200c solver must evaluate Dutton-Maccio at M_200c < M_200m
        let m200m = 1.0e12;
        let c200m_coupled = dutton_maccio_c200m_from_m200m(m200m, 0.0, omega_m0);
        let c200m_uncoupled =
            convert_c200c_to_c200m_hu_kravtsov(dutton_maccio_c200(m200m, 0.0), omega_m0);
        assert!(
            c200m_coupled > c200m_uncoupled * 1.02,
            "Coupled M200m->M200c conversion should raise c200m by >2% over uncoupled at z=0: coupled={c200m_coupled:.4}, uncoupled={c200m_uncoupled:.4}"
        );
        // Verify fixed-point self-consistency: M_200c = M_200m * f(c200c) / f(c200m)
        // recovers c200m_coupled via DM14(M_200c) -> HK03
        let c200c_implied = (0..16).fold(8.0_f64, |c_c, _| {
            let m200c = m200m * nfw_mass_fn(c_c) / nfw_mass_fn(c200m_coupled);
            dutton_maccio_c200(m200c, 0.0)
        });
        let c200m_check = convert_c200c_to_c200m_hu_kravtsov(c200c_implied, omega_m0);
        assert!(
            (c200m_check - c200m_coupled).abs() / c200m_coupled < 1.0e-10,
            "Coupled c200m fixed-point self-consistency failed: {c200m_check:.8} vs {c200m_coupled:.8}"
        );
    }

    #[test]
    fn test_wave96d_halotools_golden_parity() {
        // 1. Eh98TransferCache parity vs direct EH98 formula
        let (om, ob, h) = (0.315, 0.049, 0.674);
        let cache = Eh98TransferCache::new(om, ob, h);
        for &k in &[1e-4, 1e-2, 0.1, 1.0, 15.0, 100.0] {
            let omh2 = om * h * h;
            let obh2 = ob * h * h;
            let fb = (ob / om).clamp(1e-4, 0.49);
            let theta_27 = 2.7255 / 2.7;
            let s = 44.5 * (9.83 / omh2).ln() / (1.0 + 10.0 * obh2.powf(0.75)).sqrt();
            let alpha_gamma =
                1.0 - 0.328 * (431.0 * omh2).ln() * fb + 0.38 * (22.3 * omh2).ln() * fb * fb;
            let gamma_eff =
                om * h * (alpha_gamma + (1.0 - alpha_gamma) / (1.0 + (0.43 * k * h * s).powi(4)));
            let q = k * theta_27 * theta_27 / gamma_eff.max(1e-6);
            let l0 = (2.0 * std::f64::consts::E + 1.8 * q).ln();
            let c0 = 14.2 + 731.0 / (1.0 + 62.5 * q);
            let t_ref = (l0 / (l0 + c0 * q * q)).clamp(1e-12, 1.0);
            let t_opt = cache.eval(k);
            let rel = (t_opt - t_ref).abs() / t_ref.abs().max(1e-30);
            assert!(rel <= 1e-12, "EH98 parity mismatch k={k}: rel={rel:.3e}");
        }

        // 2. HmfBiasCache parity for both Tinker10 and ShethTormen
        for model in [HaloModelFamily::Tinker10, HaloModelFamily::ShethTormen] {
            let hmf_c = HmfBiasCache::new(0.55, model);
            for &sig in &[0.35, 0.85, 1.75, 3.2] {
                let (f_opt, b_opt) = hmf_c.eval(sig);
                let (f_ref, b_ref) = hmf_and_bias(sig, 0.55, model);
                assert!((f_opt - f_ref).abs() <= 1e-12 * f_ref.abs().max(1e-30));
                assert!((b_opt - b_ref).abs() <= 1e-12 * b_ref.abs().max(1.0));
            }
        }

        // 3. si_ci early-exit Taylor + Horner parity vs full 18-term series and unfactored A&S
        for &x in &[1e-3, 0.25, 1.5, 3.9, 4.1, 12.0, 50.0] {
            let (si_opt, ci_opt) = si_ci(x);
            let (si_ref, ci_ref) = if x <= 4.0 {
                let x2 = x * x;
                let mut si = x;
                let mut ts = x;
                for n in 1..=18 {
                    let k = (2 * n + 1) as f64;
                    ts *= -x2 / ((2 * n) as f64 * k);
                    si += ts / k;
                }
                #[allow(clippy::approx_constant)]
                const EULER_GAMMA: f64 = 0.5772156649015329;
                let mut ci = EULER_GAMMA + x.ln();
                let mut tc = 1.0;
                for n in 1..=18 {
                    let k = (2 * n) as f64;
                    tc *= -x2 / ((k - 1.0) * k);
                    ci += tc / k;
                }
                (si, ci)
            } else {
                let x2 = x * x;
                let x4 = x2 * x2;
                let x6 = x4 * x2;
                let x8 = x4 * x4;
                let fx = (1.0 / x)
                    * ((x8 + 38.027264 * x6 + 265.187033 * x4 + 335.677320 * x2 + 38.102495)
                        / (x8 + 40.021433 * x6 + 322.624911 * x4 + 570.236280 * x2 + 157.105423));
                let gx = (1.0 / x2)
                    * ((x8 + 42.242855 * x6 + 302.757865 * x4 + 352.018498 * x2 + 21.821899)
                        / (x8 + 48.196927 * x6 + 482.485984 * x4 + 1114.978885 * x2 + 449.690326));
                (0.5 * PI - fx * x.cos() - gx * x.sin(), fx * x.sin() - gx * x.cos())
            };
            assert!(
                (si_opt - si_ref).abs() <= 1e-12 * si_ref.abs().max(1.0),
                "Si({x}) mismatch: opt={si_opt} ref={si_ref}"
            );
            assert!(
                (ci_opt - ci_ref).abs() <= 1e-12 * ci_ref.abs().max(1.0),
                "Ci({x}) mismatch: opt={ci_opt} ref={ci_ref}"
            );
        }

        // 4. End-to-end deterministic run_halotools_toolkit parity
        let req = HalotoolsRequest::default();
        let r1 = run_halotools_toolkit(&req).unwrap();
        let r2 = run_halotools_toolkit(&req).unwrap();
        assert!((r1.summary.n_gal_h3_mpc3 - r2.summary.n_gal_h3_mpc3).abs() <= 1e-12 * r1.summary.n_gal_h3_mpc3.max(1e-30));
        assert!((r1.summary.r0_mpc_h - r2.summary.r0_mpc_h).abs() <= 1e-12);
        assert!((r1.summary.k_cross_h_mpc - r2.summary.k_cross_h_mpc).abs() <= 1e-12);
    }

    #[test]
    fn wave109d_halotools_nfw_and_filon_golden_parity() {
        // Verify nfw_fourier_u_precomp matches nfw_fourier_u across k, r200, and concentration
        for &c in &[1.5_f64, 4.2, 8.7, 15.0] {
            let one_plus_c = 1.0_f64 + c;
            let norm = one_plus_c.ln() - c / one_plus_c;
            let inv_norm = 1.0 / norm;
            for &r200 in &[0.12_f64, 0.45, 1.8] {
                let r_s = r200 / c;
                for &k in &[1e-3_f64, 0.05, 0.4, 2.5, 18.0] {
                    let u_fast = nfw_fourier_u_precomp(k, r_s, c, one_plus_c, inv_norm);
                    let u_ref = nfw_fourier_u(k, r200, c);
                    assert!(
                        (u_fast - u_ref).abs() <= 1e-12 * u_ref.abs().max(1.0),
                        "NFW u(k={k}, r200={r200}, c={c}) mismatch: fast={u_fast}, ref={u_ref}"
                    );
                }
            }
        }

        // Verify ln(sigma) finite difference matches naive ln(1/sigma) difference to <= 1e-12
        let sigmas = [3.8_f64, 2.9, 2.1, 1.4, 0.85];
        let d_ln_m = 0.092_f64;
        let ln_s: Vec<f64> = sigmas.iter().map(|s| s.ln()).collect();
        for i in 1..(sigmas.len() - 1) {
            let opt = (ln_s[i - 1] - ln_s[i + 1]) / (2.0 * d_ln_m);
            let naive = ((1.0 / sigmas[i + 1]).ln() - (1.0 / sigmas[i - 1]).ln()) / (2.0 * d_ln_m);
            assert!((opt - naive).abs() <= 1e-12 * naive.abs().max(1.0));
        }

        // Verify full pipeline produces finite, positive clustering metrics
        let res = run_halotools_toolkit(&HalotoolsRequest::default()).unwrap();
        assert!(res.summary.n_gal_h3_mpc3.is_finite() && res.summary.n_gal_h3_mpc3 > 0.0);
        assert!(res.summary.r0_mpc_h.is_finite() && res.summary.r0_mpc_h > 0.5);
        assert!(res.projected_corr.iter().all(|p| p.wp_tot.is_finite()));
    }

    #[test]
    fn wave109h_batch70_halotools_golden_parity() {
        // Verify reciprocal Taylor si_ci, nfw_fourier_u_precomp, and Tinker10 log-space powf elimination
        // against direct unoptimized formulas to <= 1e-12 relative parity.
        let hmf_cache = HmfBiasCache::new(0.7, HaloModelFamily::Tinker10);
        let zp1 = 1.7_f64;
        let a_amp = 0.186 * zp1.powf(-0.14);
        let a_exp = 1.47 * zp1.powf(-0.06);
        let alpha_b = 10.0_f64.powf(-(0.75 / (200.0_f64 / 75.0).log10()).powf(1.2));
        let b_par = 2.57 * zp1.powf(-alpha_b);
        for &sig in &[0.25, 0.7, 1.4, 2.8, 4.5] {
            let (f_opt, _b_opt) = hmf_cache.eval(sig);
            let f_ref = (a_amp * ((sig / b_par).powf(-a_exp) + 1.0) * (-1.19 / (sig * sig)).exp())
                .max(0.0);
            let rel = (f_opt - f_ref).abs() / f_ref.abs().max(1e-30);
            assert!(rel <= 1e-12, "Tinker10 f(sigma={sig}) rel={rel:.3e}");
        }

        // Verify nfw_fourier_u_precomp vs direct formula across both Taylor (q<=4) and A&S (q>4) regimes
        for &(k, r200, c) in &[
            (0.01_f64, 0.4_f64, 8.5_f64),
            (1.2, 0.8, 6.2),
            (15.0, 1.1, 4.5),
            (28.0, 1.5, 3.8),
        ] {
            let norm = (1.0 + c).ln() - c / (1.0 + c);
            let u_opt = nfw_fourier_u_precomp(k, r200 / c, c, 1.0 + c, 1.0 / norm);
            let q = k * r200 / c;
            let (si_q, ci_q) = si_ci(q);
            let (si_1cq, ci_1cq) = si_ci((1.0 + c) * q);
            let u_ref = ((q.sin() * (si_1cq - si_q) - (c * q).sin() / ((1.0 + c) * q)
                + q.cos() * (ci_1cq - ci_q))
                / norm)
                .clamp(0.0, 1.0);
            let rel = (u_opt - u_ref).abs() / u_ref.abs().max(1e-12);
            assert!(
                rel <= 1e-12,
                "nfw_fourier_u_precomp(k={k}, r200={r200}, c={c}) rel={rel:.3e}"
            );
        }

        // Verify full solver parity for both Tinker10 and ShethTormen across mass, P(k), and w_p(r_p)
        for model in [HaloModelFamily::Tinker10, HaloModelFamily::ShethTormen] {
            let req = HalotoolsRequest {
                halo_model: model,
                ..Default::default()
            };
            let res = run_halotools_toolkit(&req).expect("halotools run must succeed");
            assert!(res.summary.n_gal_h3_mpc3.is_finite() && res.summary.n_gal_h3_mpc3 > 0.0);
            assert!(res.summary.b_gal.is_finite() && res.summary.b_gal > 0.5);
            assert!(res.summary.r0_mpc_h.is_finite() && res.summary.r0_mpc_h > 0.5);
            for pt in &res.projected_corr {
                assert!(pt.wp_tot.is_finite() && pt.xi_tot.is_finite());
            }
        }
    }

    #[test]
    fn test_wave109g_halotools_golden_parity() {
        let req = HalotoolsRequest::default();
        let growth = linear_growth_factor(req.redshift, req.omega_m);
        let plin = LinearPowerGrid::build(&req, growth);

        // 1. Verify eval_p_lin_ln matches eval_p_lin across the full k range
        for &k in &[1e-3_f64, 1e-2, 0.08, 0.35, 1.5, 12.0, 30.0] {
            let p_ln = plin.eval_p_lin_ln(k.ln());
            let p_val = plin.eval_p_lin(k);
            assert!(
                (p_ln - p_val).abs() <= 1e-12 * p_val.abs().max(1e-30),
                "eval_p_lin_ln parity mismatch at k={k}: {p_ln} vs {p_val}"
            );
        }

        // 2. Verify nfw_fourier_u_precomp matches nfw_fourier_u and hoisted zheng07_n_sat parity
        for &(k, r200, c) in &[(0.02_f64, 0.45_f64, 9.5_f64), (0.5, 0.85, 6.2), (8.0, 1.2, 4.1)] {
            let one_plus_c = 1.0 + c;
            let norm = one_plus_c.ln() - c / one_plus_c;
            let u_opt = nfw_fourier_u_precomp(k, r200 / c, c, one_plus_c, 1.0 / norm);
            let u_ref = nfw_fourier_u(k, r200, c);
            assert!(
                (u_opt - u_ref).abs() <= 1e-12 * u_ref.abs().max(1.0),
                "nfw_fourier_u_precomp mismatch at k={k}: {u_opt} vs {u_ref}"
            );
        }

        // 3. Verify hoisted satellite occupation matches zheng07_n_sat across HOD curve
        let res = run_halotools_toolkit(&req).expect("halotools run");
        for pt in &res.hod_curve {
            let ref_ns = zheng07_n_sat(
                pt.log_m_msun_h,
                req.log_m_min,
                req.sigma_log_m,
                req.log_m0,
                req.log_m1,
                req.alpha,
                req.modulate_with_cen,
            );
            assert!(
                (pt.n_sat - ref_ns).abs() <= 1e-12 * ref_ns.abs().max(1e-30),
                "n_sat parity mismatch at logM={}: {} vs {}",
                pt.log_m_msun_h,
                pt.n_sat,
                ref_ns
            );
        }
        assert!(res.projected_corr.iter().all(|p| p.wp_tot.is_finite() && p.xi_tot.is_finite()));
    }

    #[test]
    fn wave109e_batch68_halotools_golden_parity() {
        // 1. Precomputed NFW Fourier profile matches textbook nfw_fourier_u within <= 1e-12
        for &c200 in &[1.0_f64, 4.2, 8.7, 16.5] {
            let c = c200.max(1.0);
            let one_plus_c = 1.0 + c;
            let norm = one_plus_c.ln() - c / one_plus_c;
            let inv_norm = if norm > 1e-12 { 1.0 / norm } else { 0.0 };
            for &r200 in &[0.12, 0.55, 1.8] {
                for &k in &[1e-5, 0.05, 0.8, 5.0, 25.0] {
                    let u_opt = nfw_fourier_u_precomp(k, r200 / c, c, one_plus_c, inv_norm);
                    let u_ref = nfw_fourier_u(k, r200, c200);
                    let rel = (u_opt - u_ref).abs() / u_ref.abs().max(1e-30);
                    assert!(
                        rel <= 1e-12,
                        "NFW u(k={k}, r200={r200}, c={c200}) parity mismatch: opt={u_opt} ref={u_ref} rel={rel:.3e}"
                    );
                }
            }
        }

        // 2. Hoisted HOD satellite evaluation matches zheng07_n_sat across mass grid within <= 1e-12
        for preset in [
            HodSurveyPreset::SdssMr21,
            HodSurveyPreset::BossCmass,
            HodSurveyPreset::DesiElg,
        ] {
            let meta = preset.meta();
            let req = HalotoolsRequest {
                preset: Some(preset),
                log_m_min: meta.log_m_min,
                sigma_log_m: meta.sigma_log_m,
                log_m0: meta.log_m0,
                log_m1: meta.log_m1,
                alpha: meta.alpha,
                redshift: meta.redshift,
                pi_max_mpc_h: meta.pi_max_mpc_h,
                ..HalotoolsRequest::default()
            };
            let res = run_halotools_toolkit(&req).expect("preset run must succeed");
            for pt in &res.hod_curve {
                let nc_ref = zheng07_n_cen(pt.log_m_msun_h, req.log_m_min, req.sigma_log_m);
                let ns_ref = zheng07_n_sat(
                    pt.log_m_msun_h,
                    req.log_m_min,
                    req.sigma_log_m,
                    req.log_m0,
                    req.log_m1,
                    req.alpha,
                    req.modulate_with_cen,
                );
                let nc_rel = (pt.n_cen - nc_ref).abs() / nc_ref.abs().max(1e-30);
                let ns_rel = (pt.n_sat - ns_ref).abs() / ns_ref.abs().max(1e-30);
                assert!(
                    nc_rel <= 1e-12,
                    "n_cen parity mismatch at logM={}: rel={nc_rel:.3e}",
                    pt.log_m_msun_h
                );
                assert!(
                    ns_rel <= 1e-12,
                    "n_sat parity mismatch at logM={}: rel={ns_rel:.3e}",
                    pt.log_m_msun_h
                );
            }
            assert!(res.summary.n_gal_h3_mpc3.is_finite() && res.summary.n_gal_h3_mpc3 > 0.0);
            assert!(res.summary.r0_mpc_h.is_finite() && res.summary.r0_mpc_h > 0.0);
        }
    }

    #[test]
    fn generated_run_halotools_py_passes_python_ast_parse_across_models_and_presets() {
        use std::io::Write;
        use std::process::{Command, Stdio};

        let py_ok = Command::new("python3")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !py_ok {
            return;
        }

        for preset in [HodSurveyPreset::SdssMr20, HodSurveyPreset::DesiLrg] {
            for halo_model in [HaloModelFamily::Tinker10, HaloModelFamily::ShethTormen] {
                let mut req = halotools_preset_request(preset);
                req.halo_model = halo_model;
                req.modulate_with_cen = !matches!(halo_model, HaloModelFamily::ShethTormen);
                let res = run_halotools_toolkit(&req).expect("halotools preset run");
                assert!(res.summary.n_gal_h3_mpc3 > 0.0);
                assert_eq!(res.engine_used, "native_rust (Analytical Preview)");

                let mut child = Command::new("python3")
                    .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                    .stdin(Stdio::piped())
                    .stdout(Stdio::piped())
                    .stderr(Stdio::piped())
                    .spawn()
                    .expect("spawn python3 ast.parse");
                child
                    .stdin
                    .as_mut()
                    .unwrap()
                    .write_all(res.run_halotools_py.as_bytes())
                    .unwrap();
                let output = child.wait_with_output().unwrap();
                assert!(
                    output.status.success(),
                    "run_halotools.py for {:?}/{:?} failed ast.parse: {}",
                    preset,
                    halo_model,
                    String::from_utf8_lossy(&output.stderr)
                );
            }
        }
    }

    #[test]
    fn uploaded_rows_are_evaluated_against_wp_pk_and_hod_curves() {
        let mut req = halotools_preset_request(HodSurveyPreset::BossCmass);
        req.uploaded_rows = vec![
            serde_json::json!({ "rp_mpc_h": 1.0, "wp_tot": 120.0, "wp_err": 15.0 }),
            serde_json::json!({ "k_h_mpc": 0.2, "p_gg": 4500.0, "pk_err": 500.0 }),
            serde_json::json!({ "log_m_msun_h": 13.5, "n_tot": 1.1 }),
        ];
        let res = run_halotools_toolkit(&req).expect("uploaded rows run");
        assert_eq!(res.summary.uploaded_evaluated, 3);
        assert!(res.summary.uploaded_chi2.is_some_and(|c| c.is_finite() && c >= 0.0));
        assert_eq!(res.uploaded_results.len(), 3);
        assert_eq!(res.uploaded_results[0]["kind"], "projected_corr");
        assert_eq!(res.uploaded_results[1]["kind"], "power_spectrum");
        assert_eq!(res.uploaded_results[2]["kind"], "halo_mass");
    }
}
