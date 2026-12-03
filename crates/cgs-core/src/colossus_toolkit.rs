//! Dual-Engine COLOSSUS Cosmology, Concentration & Splashback Studio (Diemer 2018).
//!
//! Native Rust cosmological structure-formation engine implementing:
//! - Flat LambdaCDM background expansion $E(z)$, $\Omega_m(z)$, $\rho_{\rm crit}(z)$,
//!   $\rho_m(z)$, and exact integral linear growth factor $D(z)$ with growth rate $f(z)$.
//! - Eisenstein & Hu (1998) linear matter transfer function $T(k)$ (both full BAO-wiggle
//!   and smooth no-wiggle forms) and linear matter power spectrum $P(k, z)$ normalized
//!   exactly to $\sigma(R = 8\,h^{-1}\,\mathrm{Mpc}, z = 0) = \sigma_8$.
//! - Top-hat RMS density variance $\sigma(R, z)$, peak height $\nu(M, z) = \delta_c(z)/\sigma(M, z)$,
//!   and effective spectral slope $n_{\rm eff}(M)$.
//! - Halo mass function $dn/d\ln M$ for Tinker et al. (2008) and Despali et al. (2016)
//!   plus cumulative halo abundance $n(>M)$.
//! - Concentration-mass relation $c_{200c}(M, z)$ for Diemer & Joyce (2019), Dutton & Maccio (2014),
//!   and Ishiyama et al. (2021).
//! - Halo density profiles: NFW (1997), Einasto (1965), and Diemer & Kravtsov (2014; DK14)
//!   with splashback radius $R_{\rm sp}(\Gamma, \Omega_m)$ (More, Diemer & Kravtsov 2015 / Diemer 2020)
//!   and logarithmic density slope $\gamma(r) = d\ln \rho / d\ln r$.
//! - Reproducible `run_colossus.py` script exporter (calling the real `colossus` Python package
//!   with the exact GUI parameters) and BibTeX citation exporter.
//! - Safe, cached, bounded-timeout (`<= 3s`) read-only local `colossus` Python bridge detector.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Critical density at z = 0 in (h^-1 Msun) / (h^-1 Mpc)^3 = h^2 Msun Mpc^-3.
pub const RHO_CRIT_0: f64 = 2.775_366_27e11;

/// CMB temperature in Kelvin (Fixsen 2009).
const T_CMB_K: f64 = 2.7255;

/// Quadrature grid bounds for sigma(R) integration in h Mpc^-1.
const K_INT_MIN: f64 = 1.0e-5;
const K_INT_MAX: f64 = 1.0e3;
const K_INT_STEPS: usize = 320;

/// Precomputed log-R lookup table for ln(sigma(R, z=0)) and d ln sigma / d ln R.
const SIGMA_LUT_STEPS: usize = 128;
const SIGMA_LUT_R_MIN: f64 = 0.01;
const SIGMA_LUT_R_MAX: f64 = 200.0;

/// Probe cache TTL and timeout.
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
const BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_secs(3);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, ColossusExternalBridgeStatus)>>> =
    OnceLock::new();

/// Overdensity definition supported by COLOSSUS HMF and halo profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum MassDefinition {
    #[default]
    #[serde(rename = "200m")]
    M200m,
    #[serde(rename = "200c")]
    M200c,
    #[serde(rename = "vir")]
    Vir,
}

impl MassDefinition {
    pub fn as_colossus_str(self) -> &'static str {
        match self {
            Self::M200m => "200m",
            Self::M200c => "200c",
            Self::Vir => "vir",
        }
    }
}

/// Halo mass function model selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum HmfModel {
    #[default]
    Tinker08,
    Despali16,
}

impl HmfModel {
    pub fn as_colossus_str(self) -> &'static str {
        match self {
            Self::Tinker08 => "tinker08",
            Self::Despali16 => "despali16",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Tinker08 => "Tinker et al. (2008)",
            Self::Despali16 => "Despali et al. (2016)",
        }
    }
}

/// Concentration-mass relation model selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ConcentrationModel {
    #[default]
    Diemer19,
    Dutton14,
    Ishiyama21,
}

impl ConcentrationModel {
    pub fn as_colossus_str(self) -> &'static str {
        match self {
            Self::Diemer19 => "diemer19",
            Self::Dutton14 => "dutton14",
            Self::Ishiyama21 => "ishiyama21",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Diemer19 => "Diemer & Joyce (2019)",
            Self::Dutton14 => "Dutton & Maccio (2014)",
            Self::Ishiyama21 => "Ishiyama et al. (2021)",
        }
    }
}

/// Request payload for `POST /api/toolkits/colossus/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ColossusToolkitRequest {
    /// Cosmology preset identifier (`planck18`, `wmap9`, `bolshoi`, `custom`).
    pub cosmology_name: String,
    /// Present-day total matter density parameter Omega_m,0.
    pub omega_m: f64,
    /// Present-day baryon density parameter Omega_b,0.
    pub omega_b: f64,
    /// Dimensionless Hubble parameter h = H0 / (100 km/s/Mpc).
    pub h: f64,
    /// Linear RMS matter fluctuation amplitude at R = 8 h^-1 Mpc, z = 0.
    pub sigma8: f64,
    /// Primordial scalar spectral index n_s.
    pub n_s: f64,
    /// Evaluation redshift z.
    pub redshift: f64,
    /// Target halo mass log10(M / (h^-1 Msun)) for profile and splashback evaluation.
    pub log10_halo_mass: f64,
    /// Mass accretion rate Gamma = d ln M / d ln a (typical 0.2 to 5.0).
    pub gamma_accretion: f64,
    /// Mass definition (`200m`, `200c`, `vir`).
    pub mdef: MassDefinition,
    /// Primary HMF model (`tinker08`, `despali16`).
    pub hmf_model: HmfModel,
    /// Primary c(M, z) model (`diemer19`, `dutton14`, `ishiyama21`).
    pub conc_model: ConcentrationModel,
    /// Include BAO wiggles in Eisenstein & Hu (1998) transfer function.
    pub include_bao: bool,
    /// Number of sample points along each 1D curve (clamped to [24, 160]).
    pub grid_points: usize,
}

impl Default for ColossusToolkitRequest {
    fn default() -> Self {
        Self {
            cosmology_name: "planck18".to_string(),
            omega_m: crate::cosmology::PLANCK18_OMEGA_M,
            omega_b: 0.0493,
            h: crate::cosmology::PLANCK18_H0_KMS_MPC / 100.0,
            sigma8: 0.8102,
            n_s: 0.9665,
            redshift: 0.0,
            log10_halo_mass: 14.0,
            gamma_accretion: 2.0,
            mdef: MassDefinition::M200m,
            hmf_model: HmfModel::Tinker08,
            conc_model: ConcentrationModel::Diemer19,
            include_bao: true,
            grid_points: 72,
        }
    }
}

/// Preset definition returned to the UI.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColossusPreset {
    pub id: String,
    pub name: String,
    pub regime: String,
    pub params: ColossusToolkitRequest,
}

/// Single point on the linear matter power spectrum P(k, z).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PowerSpectrumPoint {
    pub k_h_mpc: f64,
    pub log10_k: f64,
    pub pk_z: f64,
    pub log10_pk_z: f64,
    pub pk_no_wiggle_z: f64,
    pub delta2_k: f64,
}

/// Single point on the halo mass function & peak-height curves.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HmfPoint {
    pub log10_mass: f64,
    pub r_lagrangian_mpc_h: f64,
    pub sigma_m: f64,
    pub nu: f64,
    pub dn_dlnm_tinker08: f64,
    pub dn_dlnm_despali16: f64,
    pub log10_dn_dlnm_primary: f64,
    pub n_gt_m_primary: f64,
}

/// Single point on the concentration-mass relation c(M, z).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConcentrationPoint {
    pub log10_mass: f64,
    pub nu: f64,
    pub n_eff: f64,
    pub c_diemer19: f64,
    pub c_dutton14: f64,
    pub c_ishiyama21: f64,
}

/// Single radial point on the NFW, Einasto, and DK14 halo density profiles.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProfilePoint {
    pub r_over_r200m: f64,
    pub r_kpc_h: f64,
    pub rho_nfw: f64,
    pub rho_einasto: f64,
    pub rho_dk14: f64,
    pub log10_rho_nfw: f64,
    pub log10_rho_einasto: f64,
    pub log10_rho_dk14: f64,
    pub slope_nfw: f64,
    pub slope_einasto: f64,
    pub slope_dk14: f64,
}

/// Local Python `colossus` bridge availability report.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColossusExternalBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_version: Option<String>,
    pub colossus_available: bool,
    pub colossus_version: Option<String>,
    pub numpy_available: bool,
    pub scipy_available: bool,
    pub external_bridge_ready: bool,
    pub engine_mode: String,
    pub install_command: String,
}

/// Full response payload for `POST /api/toolkits/colossus/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ColossusToolkitResponse {
    pub cosmology_name: String,
    pub omega_m: f64,
    pub omega_b: f64,
    pub omega_lambda: f64,
    pub h: f64,
    pub sigma8: f64,
    pub n_s: f64,
    pub redshift: f64,
    pub mdef: MassDefinition,
    pub hmf_model: HmfModel,
    pub conc_model: ConcentrationModel,
    pub log10_halo_mass: f64,
    pub gamma_accretion: f64,
    /// Cosmological background & target halo KPIs.
    pub growth_factor_d: f64,
    pub growth_rate_f: f64,
    pub omega_m_z: f64,
    pub delta_c_z: f64,
    pub delta_vir_z: f64,
    pub sigma_8_z: f64,
    pub target_sigma_m: f64,
    pub target_nu: f64,
    pub target_c200c: f64,
    pub target_c200m: f64,
    pub target_r200c_kpc_h: f64,
    pub target_r200m_kpc_h: f64,
    pub target_rs_kpc_h: f64,
    pub target_r_sp_kpc_h: f64,
    pub r_sp_over_r200m: f64,
    pub r_steep_over_r200m: f64,
    pub min_dk14_slope: f64,
    pub einasto_alpha: f64,
    /// Curves.
    pub power_spectrum: Vec<PowerSpectrumPoint>,
    pub hmf_curve: Vec<HmfPoint>,
    pub concentration_curve: Vec<ConcentrationPoint>,
    pub profile_curve: Vec<ProfilePoint>,
    /// Reproducible external code exports & presets.
    pub run_colossus_py: String,
    pub bibtex: String,
    pub presets: Vec<ColossusPreset>,
    pub elapsed_ms: f64,
}

/// Precomputed cosmology-only constants for Eisenstein & Hu (1998) transfer functions.
#[derive(Debug, Clone, Copy)]
struct Eh98Params {
    f_b: f64,
    f_c: f64,
    theta_27_sq: f64,
    // No-wiggle constants
    om_h: f64,
    c0_43_s_nw: f64,
    alpha_gamma: f64,
    one_minus_alpha_gamma: f64,
    // Full BAO constants
    inv_13_41_k_eq: f64,
    s_bao: f64,
    inv_k_silk: f64,
    #[cfg(test)]
    alpha_c: f64,
    c14_2_over_alpha_c: f64,
    #[cfg(test)]
    beta_c: f64,
    c1_8_beta_c: f64,
    alpha_b: f64,
    beta_node: f64,
    beta_b: f64,
}

impl Eh98Params {
    fn new(omega_m: f64, omega_b: f64, h: f64) -> Self {
        let omh2 = omega_m * h * h;
        let obh2 = omega_b * h * h;
        let f_b = (omega_b / omega_m).clamp(1e-4, 0.5);
        let f_c = (1.0 - f_b).max(1e-4);
        let theta_27 = T_CMB_K / 2.7;
        let theta_27_sq = theta_27 * theta_27;
        let theta_27_m4 = theta_27.powi(-4);

        let s_nw = 44.5 * (9.83 / omh2).ln() / (1.0 + 10.0 * obh2.powf(0.75)).sqrt();
        let alpha_gamma =
            1.0 - 0.328 * (431.0 * omh2).ln() * f_b + 0.38 * (22.3 * omh2).ln() * f_b * f_b;

        let z_eq = 2.50e4 * omh2 * theta_27_m4;
        let k_eq = 7.46e-2 * omh2 * theta_27.powi(-2);

        let b1 = 0.313 * omh2.powf(-0.419) * (1.0 + 0.607 * omh2.powf(0.674));
        let b2 = 0.238 * omh2.powf(0.223);
        let z_d = 1291.0 * omh2.powf(0.251) / (1.0 + 0.659 * omh2.powf(0.828))
            * (1.0 + b1 * obh2.powf(b2));

        let r_d = 31.5 * obh2 * theta_27_m4 * (1000.0 / z_d);
        let r_eq = 31.5 * obh2 * theta_27_m4 * (1000.0 / z_eq);

        let s_bao = (2.0 / (3.0 * k_eq))
            * (6.0 / r_eq).sqrt()
            * (((1.0 + r_d).sqrt() + (r_d + r_eq).sqrt()) / (1.0 + r_eq.sqrt())).ln();

        let k_silk = 1.6 * obh2.powf(0.52) * omh2.powf(0.73) * (1.0 + (10.4 * omh2).powf(-0.95));

        let a1 = (46.9 * omh2).powf(0.670) * (1.0 + (32.1 * omh2).powf(-0.532));
        let a2 = (12.0 * omh2).powf(0.424) * (1.0 + (45.0 * omh2).powf(-0.582));
        let alpha_c = a1.powf(-f_b) * a2.powf(-f_b.powi(3));

        let bb1 = 0.944 / (1.0 + (458.0 * omh2).powf(-0.708));
        let bb2 = (0.395 * omh2).powf(-0.0266);
        let beta_c = 1.0 / (1.0 + bb1 * (f_c.powf(bb2) - 1.0));

        let y = (1.0 + z_eq) / (1.0 + z_d);
        let sqrt_1py = (1.0 + y).sqrt();
        let g_y = y * (-6.0 * sqrt_1py + (2.0 + 3.0 * y) * ((sqrt_1py + 1.0) / (sqrt_1py - 1.0)).ln());
        let alpha_b = 2.07 * k_eq * s_bao * (1.0 + r_d).powf(-0.75) * g_y;
        let beta_node = 8.41 * omh2.powf(0.435);
        let beta_b = 0.5 + f_b + (3.0 - 2.0 * f_b) * ((17.2 * omh2).powi(2) + 1.0).sqrt();

        Self {
            f_b,
            f_c,
            theta_27_sq,
            om_h: omega_m * h,
            c0_43_s_nw: 0.43 * s_nw,
            alpha_gamma,
            one_minus_alpha_gamma: 1.0 - alpha_gamma,
            inv_13_41_k_eq: 1.0 / (13.41 * k_eq),
            s_bao,
            inv_k_silk: 1.0 / k_silk,
            #[cfg(test)]
            alpha_c,
            c14_2_over_alpha_c: 14.2 / alpha_c,
            #[cfg(test)]
            beta_c,
            c1_8_beta_c: 1.8 * beta_c,
            alpha_b,
            beta_node,
            beta_b,
        }
    }
}

/// Internal validated flat-LambdaCDM cosmology parameters.
#[derive(Debug, Clone)]
struct Cosmo {
    omega_m: f64,
    omega_lambda: f64,
    h: f64,
    sigma8: f64,
    n_s: f64,
    include_bao: bool,
    /// Precomputed normalization factor A_s so sigma(8 h^-1 Mpc, z=0) == sigma8.
    pk_norm: f64,
    /// Precomputed cosmology-only EH98 transfer constants.
    eh98: Eh98Params,
    /// Precomputed quadrature wavenumber grid k_i in h Mpc^-1.
    k_grid: [f64; K_INT_STEPS + 1],
    /// Precomputed normalized quadrature weights `weight * k^3 * P(k, z=0) * dlnk`.
    k3_pk_w: [f64; K_INT_STEPS + 1],
    /// Precomputed ln(sigma(R, z=0)) on a uniform ln(R) grid in [SIGMA_LUT_R_MIN, SIGMA_LUT_R_MAX].
    ln_sigma_lut: [f64; SIGMA_LUT_STEPS + 1],
    /// Precomputed d ln(sigma) / d(grid index) slopes for C1 cubic Hermite interpolation.
    dln_sigma_lut: [f64; SIGMA_LUT_STEPS + 1],
    ln_r_min: f64,
    inv_dlnr_lut: f64,
}

use crate::math_util::finite_clamp;

fn validate_and_sanitize(req: &ColossusToolkitRequest) -> Result<ColossusToolkitRequest, String> {
    let checks = [
        ("omega_m", req.omega_m),
        ("omega_b", req.omega_b),
        ("h", req.h),
        ("sigma8", req.sigma8),
        ("n_s", req.n_s),
        ("redshift", req.redshift),
        ("log10_halo_mass", req.log10_halo_mass),
        ("gamma_accretion", req.gamma_accretion),
    ];
    for (name, v) in checks {
        if !v.is_finite() {
            return Err(format!("Parameter '{name}' must be a finite number"));
        }
    }

    let omega_m = finite_clamp(req.omega_m, 0.08, 0.95, crate::cosmology::PLANCK18_OMEGA_M);
    let max_ob = (omega_m * 0.45).max(0.01);
    let omega_b = finite_clamp(req.omega_b, 0.005, max_ob, 0.0493_f64.min(max_ob));
    let h = finite_clamp(req.h, 0.45, 0.95, crate::cosmology::PLANCK18_H0_KMS_MPC / 100.0);
    let sigma8 = finite_clamp(req.sigma8, 0.40, 1.30, 0.8102);
    let n_s = finite_clamp(req.n_s, 0.80, 1.15, 0.9665);
    let redshift = finite_clamp(req.redshift, 0.0, 10.0, 0.0);
    let log10_halo_mass = finite_clamp(req.log10_halo_mass, 9.0, 15.8, 14.0);
    let gamma_accretion = finite_clamp(req.gamma_accretion, 0.1, 6.0, 2.0);
    let grid_points = req.grid_points.clamp(24, 160);

    let clean_name: String = req
        .cosmology_name
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
        .take(32)
        .collect();
    let cosmology_name = if clean_name.is_empty() {
        "planck18".to_string()
    } else {
        clean_name
    };

    Ok(ColossusToolkitRequest {
        cosmology_name,
        omega_m,
        omega_b,
        h,
        sigma8,
        n_s,
        redshift,
        log10_halo_mass,
        gamma_accretion,
        mdef: req.mdef,
        hmf_model: req.hmf_model,
        conc_model: req.conc_model,
        include_bao: req.include_bao,
        grid_points,
    })
}

impl Cosmo {
    fn new(req: &ColossusToolkitRequest) -> Self {
        let eh98 = Eh98Params::new(req.omega_m, req.omega_b, req.h);
        let ln_r_min = SIGMA_LUT_R_MIN.ln();
        let ln_r_max = SIGMA_LUT_R_MAX.ln();
        let dlnr_lut = (ln_r_max - ln_r_min) / (SIGMA_LUT_STEPS as f64);
        let mut c = Self {
            omega_m: req.omega_m,
            omega_lambda: (1.0 - req.omega_m).max(0.0),
            h: req.h,
            sigma8: req.sigma8,
            n_s: req.n_s,
            include_bao: req.include_bao,
            pk_norm: 1.0,
            eh98,
            k_grid: [0.0; K_INT_STEPS + 1],
            k3_pk_w: [0.0; K_INT_STEPS + 1],
            ln_sigma_lut: [0.0; SIGMA_LUT_STEPS + 1],
            dln_sigma_lut: [0.0; SIGMA_LUT_STEPS + 1],
            ln_r_min,
            inv_dlnr_lut: 1.0 / dlnr_lut,
        };

        let ln_k_min = K_INT_MIN.ln();
        let ln_k_max = K_INT_MAX.ln();
        let dlnk = (ln_k_max - ln_k_min) / (K_INT_STEPS as f64);
        let k_step = dlnk.exp();
        let k_ns_step = (dlnk * c.n_s).exp();
        let mut k = K_INT_MIN;
        let mut k_ns = K_INT_MIN.powf(c.n_s);

        for i in 0..=K_INT_STEPS {
            let tk = if c.include_bao {
                c.transfer_eh98_bao(k)
            } else {
                c.transfer_eh98_no_wiggle(k)
            };
            let pk_raw = k_ns * tk * tk;
            let weight = if i == 0 || i == K_INT_STEPS { 0.5 } else { 1.0 };
            c.k_grid[i] = k;
            c.k3_pk_w[i] = weight * (k * k * k * pk_raw) * dlnk;
            k *= k_step;
            k_ns *= k_ns_step;
        }

        let raw_s8 = c.sigma_r_z0_exact(8.0);
        if raw_s8 > 0.0 && raw_s8.is_finite() {
            c.pk_norm = (c.sigma8 / raw_s8).powi(2);
            for slot in &mut c.k3_pk_w {
                *slot *= c.pk_norm;
            }
        }

        // Precompute 129-point ln(sigma(R, z=0)) LUT in-place in parallel (zero extra heap alloc)
        let k_grid_ref = &c.k_grid;
        let k3_pk_w_ref = &c.k3_pk_w;
        c.ln_sigma_lut
            .par_iter_mut()
            .enumerate()
            .for_each(|(i, slot)| {
                let r = (ln_r_min + (i as f64) * dlnr_lut).exp();
                *slot = Self::sigma_r_z0_from_grid(k_grid_ref, k3_pk_w_ref, r).ln();
            });

        // Compute Hermite slopes (derivatives w.r.t. grid index u = (ln R - ln_r_min) / dlnr_lut)
        c.dln_sigma_lut[0] =
            -1.5 * c.ln_sigma_lut[0] + 2.0 * c.ln_sigma_lut[1] - 0.5 * c.ln_sigma_lut[2];
        for i in 1..SIGMA_LUT_STEPS {
            c.dln_sigma_lut[i] = 0.5 * (c.ln_sigma_lut[i + 1] - c.ln_sigma_lut[i - 1]);
        }
        c.dln_sigma_lut[SIGMA_LUT_STEPS] = 1.5 * c.ln_sigma_lut[SIGMA_LUT_STEPS]
            - 2.0 * c.ln_sigma_lut[SIGMA_LUT_STEPS - 1]
            + 0.5 * c.ln_sigma_lut[SIGMA_LUT_STEPS - 2];

        c
    }

    /// Dimensionless Hubble rate E(z) = H(z) / H_0 for flat LambdaCDM.
    fn ez(&self, z: f64) -> f64 {
        let zp1 = 1.0 + z;
        (self.omega_m * zp1.powi(3) + self.omega_lambda).sqrt()
    }

    /// Matter density parameter at redshift z.
    fn omega_m_z(&self, z: f64) -> f64 {
        let zp1 = 1.0 + z;
        let ez2 = self.omega_m * zp1.powi(3) + self.omega_lambda;
        (self.omega_m * zp1.powi(3) / ez2).clamp(1e-6, 1.0)
    }

    /// Virial overdensity relative to critical density (Bryan & Norman 1998).
    fn delta_vir_c(&self, z: f64) -> f64 {
        let x = self.omega_m_z(z) - 1.0;
        18.0 * PI * PI + 82.0 * x - 39.0 * x * x
    }

    /// Critical collapse overdensity delta_c(z) (Kitayama & Suto 1996).
    fn delta_c(&self, z: f64) -> f64 {
        1.686 * self.omega_m_z(z).powf(0.0055)
    }

    /// Exact flat-LambdaCDM linear growth factor D(z) normalized to D(0) = 1
    /// using Gauss-Legendre / Simpson quadrature of int_0^a da' / (a' E(a'))^3.
    fn growth_integral(&self, a: f64) -> f64 {
        let n = 128usize;
        let da = a / (n as f64);
        let mut sum = 0.0;
        let mut ap = 0.5 * da;
        for _ in 0..n {
            // (a' * E(a'))^2 = Omega_m / a' + Omega_Lambda * a'^2
            let ap_ez_sq = self.omega_m / ap + self.omega_lambda * ap * ap;
            let denom = ap_ez_sq * ap_ez_sq.sqrt();
            if denom > 0.0 && denom.is_finite() {
                sum += 1.0 / denom;
            }
            ap += da;
        }
        let ez_a = (self.omega_m / (a * a * a) + self.omega_lambda).sqrt();
        2.5 * self.omega_m * ez_a * (sum * da)
    }

    fn growth_factor(&self, z: f64) -> f64 {
        let a = 1.0 / (1.0 + z);
        let d0 = self.growth_integral(1.0);
        if d0 <= 0.0 || !d0.is_finite() {
            return 1.0 / (1.0 + z);
        }
        (self.growth_integral(a) / d0).clamp(1e-6, 1.0)
    }

    /// Linear growth rate f(z) = d ln D / d ln a.
    fn growth_rate_f(&self, z: f64) -> f64 {
        let a = 1.0 / (1.0 + z);
        let eps = 1.0e-3;
        let a_hi = (a * (1.0 + eps)).min(1.0);
        let a_lo = (a * (1.0 - eps)).max(1.0e-4);
        let d_hi = self.growth_integral(a_hi);
        let d_lo = self.growth_integral(a_lo);
        if d_hi > 0.0 && d_lo > 0.0 {
            ((d_hi / d_lo).ln() / (a_hi / a_lo).ln()).clamp(0.1, 1.2)
        } else {
            self.omega_m_z(z).powf(0.55)
        }
    }

    /// Eisenstein & Hu (1998) no-wiggle transfer function T_nw(k), k in h Mpc^-1.
    #[inline]
    fn transfer_eh98_no_wiggle(&self, k_h_mpc: f64) -> f64 {
        let p = &self.eh98;
        let x = p.c0_43_s_nw * (k_h_mpc * self.h);
        let x2 = x * x;
        let gamma_eff = p.om_h * (p.alpha_gamma + p.one_minus_alpha_gamma / (1.0 + x2 * x2));
        let q = k_h_mpc * p.theta_27_sq / gamma_eff.max(1e-6);
        let l0 = (2.0 * std::f64::consts::E + 1.8 * q).ln();
        let c0 = 14.2 + 731.0 / (1.0 + 62.5 * q);
        (l0 / (l0 + c0 * q * q)).clamp(1e-12, 1.0)
    }

    /// Eisenstein & Hu (1998) full BAO-wiggle transfer function T(k), k in h Mpc^-1.
    #[inline]
    fn transfer_eh98_bao(&self, k_h_mpc: f64) -> f64 {
        let p = &self.eh98;
        let k_mpc = k_h_mpc * self.h;
        let q = k_mpc * p.inv_13_41_k_eq;

        // Share q^2, q^1.08 term, and ln(e + 1.8 * beta_c * q) across all three T0_tilde evaluations.
        let q2 = q * q;
        let c_common = 386.0 / (1.0 + 69.9 * q.powf(1.08));
        let l_bc = (std::f64::consts::E + p.c1_8_beta_c * q).ln();
        let t0_1_bc = l_bc / (l_bc + (14.2 + c_common) * q2);
        let t0_ac_bc = l_bc / (l_bc + (p.c14_2_over_alpha_c + c_common) * q2);
        let l_1 = (std::f64::consts::E + 1.8 * q).ln();
        let t0_1_1 = l_1 / (l_1 + (14.2 + c_common) * q2);

        let ks = k_mpc * p.s_bao;
        let ks_54 = ks * (1.0 / 5.4);
        let ks_54_2 = ks_54 * ks_54;
        let f_weight = 1.0 / (1.0 + ks_54_2 * ks_54_2);
        let t_c = f_weight * t0_1_bc + (1.0 - f_weight) * t0_ac_bc;

        let inv_ks_safe = 1.0 / ks.max(1e-8);
        let bn_over_ks = p.beta_node * inv_ks_safe;
        let s_tilde = p.s_bao / (1.0 + bn_over_ks * bn_over_ks * bn_over_ks).cbrt();
        let ks_tilde = k_mpc * s_tilde;
        let j0 = if ks_tilde < 1e-4 {
            1.0 - ks_tilde * ks_tilde * (1.0 / 6.0)
        } else {
            ks_tilde.sin() / ks_tilde
        };
        let ks_52 = ks * (1.0 / 5.2);
        let bb_over_ks = p.beta_b * inv_ks_safe;
        let t_b = (t0_1_1 / (1.0 + ks_52 * ks_52)
            + p.alpha_b / (1.0 + bb_over_ks * bb_over_ks * bb_over_ks)
                * (-(k_mpc * p.inv_k_silk).powf(1.4)).exp())
            * j0;

        (p.f_b * t_b + p.f_c * t_c).abs().clamp(1e-12, 1.0)
    }

    /// Linear matter power spectrum P(k, z=0) in (h^-1 Mpc)^3.
    #[cfg(test)]
    fn pk_z0(&self, k_h_mpc: f64, with_bao: bool) -> f64 {
        let tk = if with_bao {
            self.transfer_eh98_bao(k_h_mpc)
        } else {
            self.transfer_eh98_no_wiggle(k_h_mpc)
        };
        self.pk_norm * k_h_mpc.powf(self.n_s) * tk * tk
    }

    /// Spherical top-hat Fourier window W(x) = 3(sin x - x cos x) / x^3.
    #[inline]
    fn tophat_window(x: f64) -> f64 {
        if x < 1.0e-3 {
            let x2 = x * x;
            1.0 - x2 / 10.0 + x2 * x2 / 280.0
        } else {
            let (s, c) = x.sin_cos();
            3.0 * (s - x * c) / (x * x * x)
        }
    }

    /// Direct 321-point quadrature for sigma(R, z=0) given precomputed `(k_grid, k3_pk_w)`.
    #[inline]
    fn sigma_r_z0_from_grid(
        k_grid: &[f64; K_INT_STEPS + 1],
        k3_pk_w: &[f64; K_INT_STEPS + 1],
        r_mpc_h: f64,
    ) -> f64 {
        const INV_2PI2: f64 = 1.0 / (2.0 * PI * PI);
        let mut integral = 0.0;
        for i in 0..=K_INT_STEPS {
            let w = Self::tophat_window(k_grid[i] * r_mpc_h);
            integral += k3_pk_w[i] * w * w;
        }
        (integral * INV_2PI2).max(1e-30).sqrt()
    }

    /// Direct 321-point quadrature for sigma(R, z=0) used to populate the log-R LUT
    /// and for out-of-range fallback queries.
    fn sigma_r_z0_exact(&self, r_mpc_h: f64) -> f64 {
        Self::sigma_r_z0_from_grid(&self.k_grid, &self.k3_pk_w, r_mpc_h)
    }

    /// Evaluate `(ln sigma(R, 0), d ln sigma / d ln R)` via O(1) cubic Hermite interpolation
    /// on the precomputed 128-interval log-R LUT, falling back to exact quadrature outside bounds.
    #[inline]
    fn ln_sigma_and_slope(&self, r_mpc_h: f64) -> Option<(f64, f64)> {
        if !(SIGMA_LUT_R_MIN..=SIGMA_LUT_R_MAX).contains(&r_mpc_h) {
            return None;
        }
        let u = (r_mpc_h.ln() - self.ln_r_min) * self.inv_dlnr_lut;
        let idx = (u.floor() as usize).min(SIGMA_LUT_STEPS - 1);
        let t = (u - idx as f64).clamp(0.0, 1.0);
        let t2 = t * t;
        let t3 = t2 * t;

        let y0 = self.ln_sigma_lut[idx];
        let y1 = self.ln_sigma_lut[idx + 1];
        let m0 = self.dln_sigma_lut[idx];
        let m1 = self.dln_sigma_lut[idx + 1];

        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        let val = h00 * y0 + h10 * m0 + h01 * y1 + h11 * m1;

        let dh00 = 6.0 * t2 - 6.0 * t;
        let dh10 = 3.0 * t2 - 4.0 * t + 1.0;
        let dh01 = -6.0 * t2 + 6.0 * t;
        let dh11 = 3.0 * t2 - 2.0 * t;
        let dval_du = dh00 * y0 + dh10 * m0 + dh01 * y1 + dh11 * m1;

        Some((val, dval_du * self.inv_dlnr_lut))
    }

    /// RMS matter variance sigma(R, z=0) via exact 321-point quadrature.
    #[cfg(test)]
    fn sigma_r_z0(&self, r_mpc_h: f64) -> f64 {
        self.sigma_r_z0_exact(r_mpc_h)
    }

    /// Fast O(1) RMS matter variance sigma(R, z=0) via cubic Hermite interpolation on the log-R LUT.
    #[inline]
    fn sigma_r_z0_lut(&self, r_mpc_h: f64) -> f64 {
        if let Some((ln_s, _)) = self.ln_sigma_and_slope(r_mpc_h) {
            ln_s.exp()
        } else {
            self.sigma_r_z0_exact(r_mpc_h)
        }
    }

    /// Lagrangian radius R_L(M) in h^-1 Mpc for M in h^-1 Msun.
    fn lagrangian_radius(&self, mass_h_msun: f64) -> f64 {
        let rho_m0 = self.omega_m * RHO_CRIT_0;
        (3.0 * mass_h_msun / (4.0 * PI * rho_m0)).cbrt()
    }

    /// Log derivative d ln sigma / d ln R at z = 0 (negative quantity).
    fn dlnsigma_dlnr(&self, r_mpc_h: f64) -> f64 {
        if let Some((_, slope)) = self.ln_sigma_and_slope(r_mpc_h) {
            slope
        } else {
            let eps = 0.02;
            let s_hi = self.sigma_r_z0_exact(r_mpc_h * (1.0 + eps));
            let s_lo = self.sigma_r_z0_exact(r_mpc_h * (1.0 - eps));
            (s_hi / s_lo).ln() / ((1.0 + eps) / (1.0 - eps)).ln()
        }
    }

    /// Effective spectral slope n_eff(R) = -2 d ln sigma / d ln R - 3 (Diemer & Joyce 2019).
    fn n_eff_at_r(&self, r_mpc_h: f64) -> f64 {
        (-2.0 * self.dlnsigma_dlnr(r_mpc_h) - 3.0).clamp(-2.95, 0.5)
    }

    /// Effective overdensity Delta_m relative to mean matter density at redshift z.
    fn delta_m(&self, mdef: MassDefinition, z: f64) -> f64 {
        let om_z = self.omega_m_z(z);
        match mdef {
            MassDefinition::M200m => 200.0,
            MassDefinition::M200c => 200.0 / om_z,
            MassDefinition::Vir => self.delta_vir_c(z) / om_z,
        }
    }
}

/// Tinker et al. (2008) Table 2 parameters interpolated in log10(Delta_m).
fn tinker08_params(delta_m: f64) -> (f64, f64, f64, f64) {
    // Table 2 of Tinker et al. (2008): (Delta, A, a, b, c)
    const TABLE: [(f64, f64, f64, f64, f64); 9] = [
        (200.0, 0.186, 1.47, 2.57, 1.19),
        (300.0, 0.200, 1.52, 2.25, 1.27),
        (400.0, 0.212, 1.56, 2.05, 1.34),
        (600.0, 0.218, 1.61, 1.87, 1.45),
        (800.0, 0.248, 1.87, 1.59, 1.58),
        (1200.0, 0.255, 2.13, 1.51, 1.80),
        (1600.0, 0.260, 2.30, 1.46, 1.97),
        (2400.0, 0.260, 2.53, 1.44, 2.24),
        (3200.0, 0.260, 2.66, 1.41, 2.44),
    ];

    let dm = delta_m.clamp(200.0, 3200.0);
    let ldm = dm.log10();
    for w in TABLE.windows(2) {
        let (d0, a0, al0, b0, c0) = w[0];
        let (d1, a1, al1, b1, c1) = w[1];
        if dm <= d1 {
            let t = ((ldm - d0.log10()) / (d1.log10() - d0.log10())).clamp(0.0, 1.0);
            return (
                a0 + t * (a1 - a0),
                al0 + t * (al1 - al0),
                b0 + t * (b1 - b0),
                c0 + t * (c1 - c0),
            );
        }
    }
    let (_, a, al, b, c) = TABLE[TABLE.len() - 1];
    (a, al, b, c)
}

/// Precomputed redshift- and overdensity-dependent Tinker (2008) constants.
struct Tinker08Precomp {
    a_z: f64,
    al_z: f64,
    inv_b_z: f64,
    neg_c: f64,
}

impl Tinker08Precomp {
    fn new(z: f64, delta_m: f64) -> Self {
        let (a0, al0, b0, c) = tinker08_params(delta_m);
        let zp1 = 1.0 + z;
        let dm_clamped = delta_m.max(200.0);
        let log_alpha = -(0.75 / (dm_clamped / 75.0).log10()).powf(1.2);
        let alpha_z = 10.0_f64.powf(log_alpha);
        let a_z = a0 * zp1.powf(-0.14);
        let al_z = al0 * zp1.powf(-0.06);
        let b_z = b0 * zp1.powf(-alpha_z);
        Self {
            a_z,
            al_z,
            inv_b_z: 1.0 / b_z,
            neg_c: -c,
        }
    }

    #[inline]
    fn eval(&self, sigma: f64) -> f64 {
        let s = sigma.max(1e-6);
        self.a_z * ((s * self.inv_b_z).powf(-self.al_z) + 1.0) * (self.neg_c / (s * s)).exp()
    }
}

/// Tinker et al. (2008) multiplicity function f(sigma, z).
pub fn f_sigma_tinker08(sigma: f64, z: f64, delta_m: f64) -> f64 {
    Tinker08Precomp::new(z, delta_m).eval(sigma)
}

/// Precomputed overdensity-dependent Despali (2016) constants.
struct Despali16Precomp {
    two_big_a_inv_sqrt_2pi: f64,
    a: f64,
    neg_p: f64,
}

impl Despali16Precomp {
    fn new(delta_m: f64, delta_vir_m: f64) -> Self {
        let x = (delta_m / delta_vir_m.max(1.0)).log10();
        let big_a = (-0.1362 * x + 0.3292).clamp(0.10, 0.55);
        let a = (0.4332 * x * x + 0.2263 * x + 0.7665).clamp(0.40, 1.40);
        let p = (-0.1151 * x * x + 0.2554 * x + 0.2488).clamp(0.05, 0.45);
        Self {
            two_big_a_inv_sqrt_2pi: 2.0 * big_a / (2.0 * PI).sqrt(),
            a,
            neg_p: -p,
        }
    }

    #[inline]
    fn eval(&self, sigma: f64, delta_c: f64) -> f64 {
        let nu_p = (delta_c / sigma.max(1e-6)).max(1e-4);
        let a_nu2 = self.a * nu_p * nu_p;
        self.two_big_a_inv_sqrt_2pi
            * a_nu2.sqrt()
            * (1.0 + a_nu2.powf(self.neg_p))
            * (-0.5 * a_nu2).exp()
    }
}

/// Despali et al. (2016) universal ellipsoidal-collapse multiplicity function f(sigma, z).
#[cfg(test)]
fn f_sigma_despali16(sigma: f64, delta_c: f64, delta_m: f64, delta_vir_m: f64) -> f64 {
    Despali16Precomp::new(delta_m, delta_vir_m).eval(sigma, delta_c)
}

/// Evaluate `F(x) = ln G(x) = ln(x) - p * ln(ln(1+x) - x/(1+x))` and its derivative `F'(x)`
/// without any `powf` calls.
#[inline]
fn dj19_ln_g_and_deriv(x: f64, exp_p: f64) -> (f64, f64) {
    let xp1 = 1.0 + x;
    let gx = crate::profiles::nfw_mass_fn(x).max(1e-12);
    let ln_g = x.ln() - exp_p * gx.ln();
    let dln_g = 1.0 / x - exp_p * x / (xp1 * xp1 * gx);
    (ln_g, dln_g)
}

/// Invert G(x) = target on the increasing branch x > x_min using safeguarded Newton-Raphson
/// on `ln G(x)` (zero `powf` calls).
fn invert_dj19_g(target: f64, n_eff: f64) -> f64 {
    let exp_p = (5.0 + n_eff) / 6.0;

    // 1. Find minimum x_min of G(x) on [0.2, 8.0] where F'(x) = 0,
    //    equivalently h(x) = (1 + x)^2 * g(x) - exp_p * x^2 = 0.
    //    For exp_p <= 0.5 (n_eff <= -2.0), F'(x) > 0 everywhere so x_min = 0.2.
    let x_min = if exp_p <= 0.5 {
        0.2
    } else {
        let mut lo_m = 0.2_f64;
        let mut hi_m = 8.0_f64;
        let h_eval = |x: f64| -> (f64, f64) {
            let xp1 = 1.0 + x;
            let gx = (xp1.ln() - x / xp1).max(1e-12);
            let h = xp1 * xp1 * gx - exp_p * x * x;
            let hp = 2.0 * xp1 * gx + (1.0 - 2.0 * exp_p) * x;
            (h, hp)
        };
        let (h_lo, _) = h_eval(lo_m);
        let (h_hi, _) = h_eval(hi_m);
        if h_lo >= 0.0 {
            lo_m
        } else if h_hi <= 0.0 {
            hi_m
        } else {
            let mut xm = 1.5_f64;
            for _ in 0..10 {
                let (hv, hp) = h_eval(xm);
                if hv < 0.0 {
                    lo_m = xm;
                } else {
                    hi_m = xm;
                }
                if hv.abs() < 1e-12 || (hi_m - lo_m) < 1e-10 {
                    break;
                }
                let cand = if hp.abs() > 1e-14 {
                    xm - hv / hp
                } else {
                    0.5 * (lo_m + hi_m)
                };
                xm = if cand > lo_m && cand < hi_m && cand.is_finite() {
                    cand
                } else {
                    0.5 * (lo_m + hi_m)
                };
            }
            xm
        }
    };

    let (ln_g_min, _) = dj19_ln_g_and_deriv(x_min, exp_p);
    if target <= 0.0 || !target.is_finite() {
        return x_min;
    }
    let ln_target = target.ln();
    if ln_target <= ln_g_min {
        return x_min;
    }

    // 2. Bracket root on the strictly increasing branch [x_min, hi]
    let mut lo = x_min;
    let mut hi = 250.0_f64;
    while dj19_ln_g_and_deriv(hi, exp_p).0 < ln_target && hi < 5000.0 {
        hi *= 2.0;
    }

    // 3. Safeguarded Newton-Raphson on F(x) - ln_target = 0 (converges in ~6-8 steps)
    let mut x = (lo + 1.0).max(target * 0.5).clamp(lo + 1e-6, hi - 1e-6);
    for _ in 0..20 {
        let (ln_g, dln_g) = dj19_ln_g_and_deriv(x, exp_p);
        let f = ln_g - ln_target;
        if f < 0.0 {
            lo = x;
        } else {
            hi = x;
        }
        if f.abs() < 1e-12 || (hi - lo) <= 1e-11 * (1.0 + x) {
            return x;
        }
        let cand = if dln_g > 1e-14 {
            x - f / dln_g
        } else {
            0.5 * (lo + hi)
        };
        x = if cand > lo && cand < hi && cand.is_finite() {
            cand
        } else {
            0.5 * (lo + hi)
        };
    }
    0.5 * (lo + hi)
}

/// Diemer & Joyce (2019) median c_200c(M, z) (Table 2, Planck18/median fit).
fn c200c_diemer19(nu: f64, n_eff: f64, alpha_eff: f64) -> f64 {
    const A0: f64 = 2.45;
    const A1: f64 = 1.82;
    const B0: f64 = 3.20;
    const B1: f64 = 2.30;
    const C_ALPHA: f64 = 0.21;

    let big_a = A0 * (1.0 + A1 * (n_eff + 3.0));
    let big_b = B0 * (1.0 + B1 * (n_eff + 3.0));
    let big_c = (1.0 - C_ALPHA * (1.0 - alpha_eff)).clamp(0.5, 1.2);

    let nu_safe = nu.max(0.2);
    let rhs = (big_a / nu_safe) * (1.0 + (nu_safe * nu_safe) / big_b.max(0.2));
    let x = invert_dj19_g(rhs, n_eff);
    (big_c * x).clamp(1.2, 60.0)
}

/// Ishiyama et al. (2021) Uchuu median c_200c(M, z) using the DJ19 functional form.
fn c200c_ishiyama21(nu: f64, n_eff: f64, alpha_eff: f64) -> f64 {
    const A0: f64 = 2.30;
    const A1: f64 = 1.64;
    const B0: f64 = 1.72;
    const B1: f64 = 3.60;
    const C_ALPHA: f64 = 0.32;

    let big_a = A0 * (1.0 + A1 * (n_eff + 3.0));
    let big_b = B0 * (1.0 + B1 * (n_eff + 3.0));
    let big_c = (1.0 - C_ALPHA * (1.0 - alpha_eff)).clamp(0.5, 1.2);

    let nu_safe = nu.max(0.2);
    let rhs = (big_a / nu_safe) * (1.0 + (nu_safe * nu_safe) / big_b.max(0.2));
    let x = invert_dj19_g(rhs, n_eff);
    (big_c * x).clamp(1.2, 60.0)
}

/// Dutton & Maccio (2014) c_200c(M, z) power-law relation (calibrated for z in [0, 5]).
pub fn c200c_dutton14(mass_h_msun: f64, z: f64) -> f64 {
    let z_eff = if z.is_finite() { z.clamp(0.0, 5.0) } else { 0.0 };
    let a_z = 0.520 + (0.905 - 0.520) * (-0.617 * z_eff.powf(1.21)).exp();
    let b_z = (-0.101 + 0.026 * z_eff).min(0.0);
    let log10_c = a_z + b_z * (mass_h_msun.max(1.0) / 1.0e12).log10();
    10.0_f64.powf(log10_c).clamp(1.2, 60.0)
}

/// Evaluate Planck18 `sigma(R = 8 h^-1 Mpc, z=0)`, linear growth factor `D(z) / D(0)`,
/// and logarithmic growth rate `f(z=0) = d ln D / d ln a`.
pub fn planck18_sigma8_and_growth(z: f64) -> (f64, f64, f64) {
    let req = ColossusToolkitRequest::default();
    let cosmo = Cosmo::new(&req);
    let sigma8 = cosmo.sigma_r_z0_lut(8.0);
    let d_z = cosmo.growth_factor(z);
    let f_0 = cosmo.growth_rate_f(0.0);
    (sigma8, d_z, f_0)
}

/// Convert an NFW halo concentration between two critical-density overdensity thresholds
/// `delta_c_from` and `delta_c_to` (Hu & Kravtsov 2003).
/// Returns `(c_to, r_to_over_r_from, m_to_over_m_from)`.
fn convert_nfw_overdensity(c_from: f64, delta_c_from: f64, delta_c_to: f64) -> (f64, f64, f64) {
    let g_nfw = crate::profiles::nfw_mass_fn;
    let f_nfw = |c: f64| g_nfw(c) / (c * c * c);
    let c_in = c_from.max(0.2);
    if (delta_c_to - delta_c_from).abs() < 1e-12 {
        return (c_in, 1.0, 1.0);
    }
    let ratio = (delta_c_to / delta_c_from.max(1e-6)).max(1e-6);
    let target = ratio * f_nfw(c_in);
    let mut lo = 0.05_f64;
    let mut hi = (c_in * 5.0).max(20.0);
    while f_nfw(lo) < target && lo > 1e-4 {
        lo *= 0.5;
    }
    while f_nfw(hi) > target && hi < 2000.0 {
        hi *= 1.5;
    }
    // Safeguarded Newton-Raphson on strictly decreasing f(c) = g(c) / c^3 = target
    // with exact derivative f'(c) = (c^2 / (1 + c)^2 - 3 g(c)) / c^4.
    let mut c = (c_in * ratio.powf(-0.33)).clamp(lo + 1e-9, hi - 1e-9);
    for _ in 0..24 {
        let gc = g_nfw(c);
        let c2 = c * c;
        let c3 = c2 * c;
        let fc = gc / c3;
        let err = fc - target;
        if err > 0.0 {
            lo = c;
        } else {
            hi = c;
        }
        if err.abs() <= 1e-14 * target.max(1e-30) || (hi - lo) <= 1e-13 * (1.0 + c) {
            break;
        }
        let cp1 = 1.0 + c;
        let dfc = (c2 / (cp1 * cp1) - 3.0 * gc) / (c3 * c);
        let cand = if dfc < -1e-30 && dfc.is_finite() {
            c - err / dfc
        } else {
            0.5 * (lo + hi)
        };
        c = if cand > lo && cand < hi && cand.is_finite() {
            cand
        } else {
            0.5 * (lo + hi)
        };
    }
    let c_to = c;
    let r_ratio = c_to / c_in;
    let m_ratio = g_nfw(c_to) / g_nfw(c_in).max(1e-12);
    (c_to, r_ratio, m_ratio)
}

/// Convert NFW concentration c_200c to c_200m assuming an NFW profile (Hu & Kravtsov 2003).
fn convert_c200c_to_c200m(c200c: f64, omega_m_z: f64) -> (f64, f64) {
    let (c200m, r200m_over_r200c, _) = convert_nfw_overdensity(c200c, 200.0, 200.0 * omega_m_z);
    (c200m, r200m_over_r200c)
}

/// Splashback radius ratio R_sp / R_200m (More, Diemer & Kravtsov 2015 / Diemer 2020).
pub fn splashback_ratio_r_sp_over_r200m(gamma_accretion: f64, omega_m_z: f64) -> f64 {
    let g = gamma_accretion.clamp(0.0, 8.0);
    let om = omega_m_z.clamp(0.05, 1.0);
    // More, Diemer & Kravtsov (2015) Eq. (5) for 75% apocenter / steepest-slope proxy
    0.54 * (1.0 + 0.53 * om) * (1.0 + 1.36 * (-g / 3.04).exp())
}

/// Return curated cosmology & halo presets for the COLOSSUS Studio.
pub fn colossus_presets() -> Vec<ColossusPreset> {
    vec![
        ColossusPreset {
            id: "planck18_cluster".to_string(),
            name: "Planck18 Cluster (z=0)".to_string(),
            regime: "10^14 h^-1 Msun, Gamma=2.0".to_string(),
            params: ColossusToolkitRequest::default(),
        },
        ColossusPreset {
            id: "mw_halo".to_string(),
            name: "Milky Way Halo (z=0)".to_string(),
            regime: "10^12.1 h^-1 Msun, Gamma=1.2".to_string(),
            params: ColossusToolkitRequest {
                cosmology_name: "planck18".to_string(),
                log10_halo_mass: 12.1,
                gamma_accretion: 1.2,
                redshift: 0.0,
                ..ColossusToolkitRequest::default()
            },
        },
        ColossusPreset {
            id: "high_z_cluster".to_string(),
            name: "Fast-Accreting Cluster (z=0.5)".to_string(),
            regime: "10^14.8 h^-1 Msun, Gamma=3.2".to_string(),
            params: ColossusToolkitRequest {
                cosmology_name: "planck18".to_string(),
                log10_halo_mass: 14.8,
                gamma_accretion: 3.2,
                redshift: 0.5,
                ..ColossusToolkitRequest::default()
            },
        },
        ColossusPreset {
            id: "wmap9_group".to_string(),
            name: "WMAP9 Galaxy Group (z=0.2)".to_string(),
            regime: "Omega_m=0.2865, h=0.6932".to_string(),
            params: ColossusToolkitRequest {
                cosmology_name: "wmap9".to_string(),
                omega_m: 0.2865,
                omega_b: 0.04628,
                h: 0.6932,
                sigma8: 0.8200,
                n_s: 0.9608,
                redshift: 0.2,
                log10_halo_mass: 13.3,
                gamma_accretion: 1.8,
                ..ColossusToolkitRequest::default()
            },
        },
        ColossusPreset {
            id: "bolshoi_highz".to_string(),
            name: "Bolshoi Protocluster (z=2.0)".to_string(),
            regime: "DJ19 High-nu Upturn Regime".to_string(),
            params: ColossusToolkitRequest {
                cosmology_name: "bolshoi".to_string(),
                omega_m: 0.2700,
                omega_b: 0.0469,
                h: 0.7000,
                sigma8: 0.8200,
                n_s: 0.9500,
                redshift: 2.0,
                log10_halo_mass: 13.5,
                gamma_accretion: 3.8,
                ..ColossusToolkitRequest::default()
            },
        },
    ]
}

/// Generate a reproducible `run_colossus.py` script calling the real `colossus` Python package.
pub fn generate_colossus_python_script(req: &ColossusToolkitRequest, target_c200c: f64) -> String {
    let mdef = req.mdef.as_colossus_str();
    let hmf = req.hmf_model.as_colossus_str();
    let cmod = req.conc_model.as_colossus_str();
    let ps_model = if req.include_bao {
        "eisenstein98"
    } else {
        "eisenstein98_zb"
    };

    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine Export: COLOSSUS Cosmology, Concentration & Splashback Studio
Reference: Diemer (2018), ApJS, 239, 35 (https://bdiemer.bitbucket.io/colossus/)
Install:   pip install colossus numpy scipy
"""

import numpy as np
from colossus.cosmology import cosmology
from colossus.lss import mass_function, peaks
from colossus.halo import (
    concentration,
    mass_adv,
    mass_defs,
    profile_dk14,
    profile_einasto,
    profile_nfw,
    splashback,
)

# 1. Configure exact flat LambdaCDM cosmology from HaloSight GUI
params = {{
    "flat": True,
    "H0": {h0:.4},
    "Om0": {om:.5},
    "Ob0": {ob:.5},
    "sigma8": {s8:.5},
    "ns": {ns:.5},
}}
cosmo = cosmology.setCosmology("halosight_{cname}", params)

z = {z:.4}
M_halo = 10.0 ** {logm:.3}  # h^-1 Msun in mdef="{mdef}"
Gamma = {gamma:.3}
mdef = "{mdef}"

# 2. Linear matter power spectrum P(k, z) and sigma(R)
k_grid = np.logspace(-3.0, 1.5, {npts})
Pk_z = cosmo.matterPowerSpectrum(k_grid, model="{ps_model}") * (cosmo.growthFactor(z) ** 2)
R_grid = np.logspace(-1.0, 2.0, {npts})
sigma_R = cosmo.sigma(R_grid, z=z)

# 3. Halo Mass Function dn/dlnM and peak height nu(M, z)
M_grid = np.logspace(10.0, 15.5, {npts})
nu_grid = peaks.peakHeight(M_grid, z)
dn_dlnM = mass_function.massFunction(
    M_grid, z, mdef=mdef, model="{hmf}", q_out="dndlnM"
)

# 4. Concentration-Mass Relation c(M, z) and consistent mass-definition conversion
c_grid = concentration.concentration(M_grid, "200c", z, model="{cmod}")
if mdef == "200c":
    M200c = M_halo
    c200c = float(concentration.concentration(M200c, "200c", z, model="{cmod}"))
else:
    M200c, _, c200c = mass_adv.changeMassDefinitionCModel(
        M_halo, z, mdef, "200c", c_model="{cmod}"
    )
    M200c = float(M200c)
    c200c = float(c200c)
M200m, R200m, c200m = mass_defs.changeMassDefinition(M200c, c200c, z, "200c", "200m")

# 5. Halo Density Profiles (NFW, Einasto, DK14) and Splashback Radius R_sp
p_nfw = profile_nfw.NFWProfile(M=M200c, c=c200c, z=z, mdef="200c")
p_ein = profile_einasto.EinastoProfile(M=M200c, c=c200c, z=z, mdef="200c")
p_dk14 = profile_dk14.getDK14ProfileWithOuterTerms(
    M=M200c, c=c200c, z=z, mdef="200c", outer_terms=["pl"]
)
R_sp_over_R200m, _ = splashback.splashbackModel(
    "RspR200m", Gamma=Gamma, z=z, model="diemer20", statistic="median"
)
R_sp_kpc, _ = splashback.splashbackRadius(
    z, mdef="200m", R=R200m, Gamma=Gamma, model="diemer20", statistic="median"
)

r_kpc = np.logspace(1.0, 3.8, {npts})  # physical kpc/h
rho_nfw = p_nfw.density(r_kpc)
rho_ein = p_ein.density(r_kpc)
rho_dk14 = p_dk14.density(r_kpc)

print(f"Cosmology: {cname} (Om0={{params['Om0']}}, h={{params['H0']/100:.4f}}, sigma8={{params['sigma8']}})")
print(f"Target Halo: log10(M_{mdef})={logm:.2} h^-1 Msun at z={{z:.2f}}, c200c={{c200c:.2f}} (native preview: {c_preview:.2})")
print(f"Splashback R_sp (Gamma={{Gamma:.2f}}): {{R_sp_kpc:.1f}} h^-1 kpc (R_sp / R_200m = {{R_sp_over_R200m:.3f}})")
"#,
        h0 = req.h * 100.0,
        om = req.omega_m,
        ob = req.omega_b,
        s8 = req.sigma8,
        ns = req.n_s,
        cname = req.cosmology_name,
        z = req.redshift,
        logm = req.log10_halo_mass,
        gamma = req.gamma_accretion,
        mdef = mdef,
        npts = req.grid_points,
        ps_model = ps_model,
        hmf = hmf,
        cmod = cmod,
        c_preview = target_c200c,
    )
}

/// Canonical BibTeX citations for COLOSSUS and implemented models.
pub fn colossus_bibtex() -> String {
    r#"@article{Diemer2018Colossus,
  author  = {Diemer, Benedikt},
  title   = {COLOSSUS: A Python Toolkit for Cosmology, Large-scale Structure, and Dark Matter Halos},
  journal = {ApJS},
  year    = {2018},
  volume  = {239},
  number  = {2},
  pages   = {35},
  doi     = {10.3847/1538-4365/aaee8c}
}

@article{Diemer2019Concentration,
  author  = {Diemer, Benedikt and Joyce, Michael},
  title   = {An Accurate Physical Model for Halo Concentrations},
  journal = {ApJ},
  year    = {2019},
  volume  = {871},
  number  = {2},
  pages   = {168},
  doi     = {10.3847/1538-4357/aafad6}
}

@article{Diemer2014DK14,
  author  = {Diemer, Benedikt and Kravtsov, Andrey V.},
  title   = {Dependence of the Outer Density Profiles of Halos on Their Mass Accretion Rate},
  journal = {ApJ},
  year    = {2014},
  volume  = {789},
  number  = {1},
  pages   = {1},
  doi     = {10.1088/0004-637X/789/1/1}
}

@article{Tinker2008HMF,
  author  = {Tinker, Jeremy and Kravtsov, Andrey V. and Klypin, Anatoly and Abazajian, Kevork and Warren, Michael and Yepes, Gustavo and Gottlober, Stefan and Holz, Daniel E.},
  title   = {Toward a Halo Mass Function for Precision Cosmology: The Limits of Universality},
  journal = {ApJ},
  year    = {2008},
  volume  = {688},
  number  = {2},
  pages   = {709--728},
  doi     = {10.1086/591439}
}

@article{Despali2016HMF,
  author  = {Despali, Giulia and Giocoli, Carlo and Angulo, Raul E. and Tormen, Giuseppe and Sheth, Ravi K. and Baso, Giacomo and Moscardini, Lauro},
  title   = {The universality of the virial halo mass function and models for non-universality of other halo definitions},
  journal = {MNRAS},
  year    = {2016},
  volume  = {456},
  number  = {3},
  pages   = {2486--2504},
  doi     = {10.1093/mnras/stv2842}
}"#
        .to_string()
}

/// Run the native Rust COLOSSUS Cosmology, Concentration & Splashback engine.
pub fn run_colossus_toolkit(req: &ColossusToolkitRequest) -> Result<ColossusToolkitResponse, String> {
    let started = Instant::now();
    let cfg = validate_and_sanitize(req)?;
    let cosmo = Cosmo::new(&cfg);

    let z = cfg.redshift;
    let d_z = cosmo.growth_factor(z);
    let f_z = cosmo.growth_rate_f(z);
    let om_z = cosmo.omega_m_z(z);
    let delta_c = cosmo.delta_c(z);
    let delta_vir_c = cosmo.delta_vir_c(z);
    let delta_vir_m = delta_vir_c / om_z;
    let delta_m = cosmo.delta_m(cfg.mdef, z);
    let rho_m0 = cosmo.omega_m * RHO_CRIT_0;
    let ez = cosmo.ez(z);
    let rho_crit_z = RHO_CRIT_0 * ez * ez;
    let rho_m_z = rho_crit_z * om_z;
    let n_pts = cfg.grid_points;

    // 1. Linear Matter Power Spectrum P(k, z) over log10(k) in [-3.0, 1.5]
    let inv_n_minus_1 = 1.0 / (n_pts.saturating_sub(1).max(1) as f64);
    let d_z_sq = d_z * d_z;
    let pk_norm_dz2 = cosmo.pk_norm * d_z_sq;
    let inv_2pi2 = 1.0 / (2.0 * PI * PI);
    let dln_k_ps = 4.5 * inv_n_minus_1 * std::f64::consts::LN_10;
    let k_ps_step = dln_k_ps.exp();
    let k_ps_ns_step = (dln_k_ps * cosmo.n_s).exp();
    let mut k_ps = 1.0e-3_f64;
    let mut k_ps_ns = k_ps.powf(cosmo.n_s);
    let mut power_spectrum = Vec::with_capacity(n_pts);
    for i in 0..n_pts {
        let frac = i as f64 * inv_n_minus_1;
        let log10_k = -3.0 + 4.5 * frac;
        let k = k_ps;
        let pref = pk_norm_dz2 * k_ps_ns;
        let tk_nw = cosmo.transfer_eh98_no_wiggle(k);
        let pk_nw_z = (pref * tk_nw * tk_nw).max(1e-30);
        let pk_z = if cfg.include_bao {
            let tk_bao = cosmo.transfer_eh98_bao(k);
            (pref * tk_bao * tk_bao).max(1e-30)
        } else {
            pk_nw_z
        };
        let delta2_k = k * k * k * pk_z * inv_2pi2;
        power_spectrum.push(PowerSpectrumPoint {
            k_h_mpc: k,
            log10_k,
            pk_z,
            log10_pk_z: pk_z.log10(),
            pk_no_wiggle_z: pk_nw_z,
            delta2_k,
        });
        k_ps *= k_ps_step;
        k_ps_ns *= k_ps_ns_step;
    }

    // 2. Halo Mass Function dn/dlnM & Concentration-Mass c(M, z) over log10(M) in [10.0, 15.5]
    let logm_min = 10.0;
    let logm_max = 15.5;
    let dlnm = ((logm_max - logm_min) * inv_n_minus_1) * std::f64::consts::LN_10;

    // Hoist redshift- and overdensity-only HMF/concentration constants outside the mass-bin loop
    let tinker_precomp = Tinker08Precomp::new(z, delta_m);
    let despali_precomp = Despali16Precomp::new(delta_m, delta_vir_m);
    let z_dut = if z.is_finite() { z.clamp(0.0, 5.0) } else { 0.0 };
    let dut_a_z = 0.520 + (0.905 - 0.520) * (-0.617 * z_dut.powf(1.21)).exp();
    let dut_b_z = (-0.101 + 0.026 * z_dut).min(0.0);
    let hmf_model = cfg.hmf_model;
    let r_l_prefactor = (3.0 / (4.0 * PI * rho_m0)).cbrt();
    let ln10_over_3 = std::f64::consts::LN_10 * (1.0 / 3.0);

    let (mut hmf_curve, concentration_curve): (Vec<HmfPoint>, Vec<ConcentrationPoint>) = (0..n_pts)
        .into_par_iter()
        .map(|i| {
            let frac = i as f64 * inv_n_minus_1;
            let log10_m = logm_min + (logm_max - logm_min) * frac;
            let m_cbrt = (log10_m * ln10_over_3).exp();
            let mass = m_cbrt * m_cbrt * m_cbrt;
            let r_l = r_l_prefactor * m_cbrt;
            let (sigma_0, dlns_dlnr) = if let Some((ln_s, slope)) = cosmo.ln_sigma_and_slope(r_l) {
                (ln_s.exp(), slope)
            } else {
                (cosmo.sigma_r_z0_exact(r_l), cosmo.dlnsigma_dlnr(r_l))
            };
            let sigma_m = (sigma_0 * d_z).max(1e-6);
            let nu = (delta_c / sigma_m).clamp(0.1, 20.0);

            // |d ln sigma^-1 / d ln M| = (1/3) * |d ln sigma / d ln R|
            let abs_dlnsinv_dlnm = (dlns_dlnr.abs() * (1.0 / 3.0)).max(1e-6);

            let f_tinker = tinker_precomp.eval(sigma_m);
            let f_despali = despali_precomp.eval(sigma_m, delta_c);
            let prefactor = (rho_m0 / mass) * abs_dlnsinv_dlnm;
            let dn_tinker = (f_tinker * prefactor).max(1e-30);
            let dn_despali = (f_despali * prefactor).max(1e-30);
            let primary = match hmf_model {
                HmfModel::Tinker08 => dn_tinker,
                HmfModel::Despali16 => dn_despali,
            };

            let hmf_pt = HmfPoint {
                log10_mass: log10_m,
                r_lagrangian_mpc_h: r_l,
                sigma_m,
                nu,
                dn_dlnm_tinker08: dn_tinker,
                dn_dlnm_despali16: dn_despali,
                log10_dn_dlnm_primary: primary.log10(),
                n_gt_m_primary: 0.0,
            };

            // DJ19 evaluates n_eff at R_kappa = kappa * R_L (kappa = 0.41)
            let n_eff = cosmo.n_eff_at_r(0.41 * r_l);
            let c_dj19 = c200c_diemer19(nu, n_eff, f_z);
            let c_dut14 = ((dut_a_z + dut_b_z * (log10_m - 12.0)) * std::f64::consts::LN_10)
                .exp()
                .clamp(1.2, 60.0);
            let c_ish21 = c200c_ishiyama21(nu, cosmo.n_eff_at_r(1.10 * r_l), f_z);

            let conc_pt = ConcentrationPoint {
                log10_mass: log10_m,
                nu,
                n_eff,
                c_diemer19: c_dj19,
                c_dutton14: c_dut14,
                c_ishiyama21: c_ish21,
            };

            (hmf_pt, conc_pt)
        })
        .unzip();

    // Cumulative halo abundance n(>M) integrated downward via trapezoidal rule
    let mut cum = 0.0;
    for i in (0..hmf_curve.len()).rev() {
        let cur = match cfg.hmf_model {
            HmfModel::Tinker08 => hmf_curve[i].dn_dlnm_tinker08,
            HmfModel::Despali16 => hmf_curve[i].dn_dlnm_despali16,
        };
        if i + 1 < hmf_curve.len() {
            let next = match cfg.hmf_model {
                HmfModel::Tinker08 => hmf_curve[i + 1].dn_dlnm_tinker08,
                HmfModel::Despali16 => hmf_curve[i + 1].dn_dlnm_despali16,
            };
            cum += 0.5 * (cur + next) * dlnm;
        }
        hmf_curve[i].n_gt_m_primary = cum.max(1e-30);
    }

    // 3. Target Halo Properties & Density Profiles (NFW, Einasto, DK14 + Splashback)
    // Interpret target_mass in the user's selected mass definition cfg.mdef (matching HMF),
    // and convert consistently to (M200c, c200c, R200c, R200m) via Hu & Kravtsov (2003).
    let target_mass = 10.0_f64.powf(cfg.log10_halo_mass);
    let target_rl = cosmo.lagrangian_radius(target_mass);
    let target_sigma = (cosmo.sigma_r_z0_lut(target_rl) * d_z).max(1e-6);
    let target_nu = (delta_c / target_sigma).clamp(0.1, 20.0);

    let eval_c200c = |m200c: f64| -> f64 {
        match cfg.conc_model {
            ConcentrationModel::Diemer19 => {
                let rl = cosmo.lagrangian_radius(m200c);
                let sig = (cosmo.sigma_r_z0_lut(rl) * d_z).max(1e-6);
                let nu_m = (delta_c / sig).clamp(0.1, 20.0);
                let neff = cosmo.n_eff_at_r(0.41 * rl);
                c200c_diemer19(nu_m, neff, f_z)
            }
            ConcentrationModel::Dutton14 => c200c_dutton14(m200c, z),
            ConcentrationModel::Ishiyama21 => {
                let rl = cosmo.lagrangian_radius(m200c);
                let sig = (cosmo.sigma_r_z0_lut(rl) * d_z).max(1e-6);
                let nu_m = (delta_c / sig).clamp(0.1, 20.0);
                c200c_ishiyama21(nu_m, cosmo.n_eff_at_r(1.10 * rl), f_z)
            }
        }
    };

    let delta_c_def = match cfg.mdef {
        MassDefinition::M200c => 200.0,
        MassDefinition::M200m => 200.0 * om_z,
        MassDefinition::Vir => delta_vir_c,
    };

    let mut target_m200c = target_mass;
    let mut target_c200c = eval_c200c(target_m200c);
    if cfg.mdef != MassDefinition::M200c {
        for _ in 0..10 {
            let (_, _, m_def_over_m200c) = convert_nfw_overdensity(target_c200c, 200.0, delta_c_def);
            let next_m200c = (target_mass / m_def_over_m200c.max(1e-6)).clamp(1.0e8, 1.0e17);
            let rel_err = (next_m200c - target_m200c).abs() / target_m200c.max(1e-30);
            target_m200c = next_m200c;
            target_c200c = eval_c200c(target_m200c);
            if rel_err < 1e-8 {
                break;
            }
        }
    }
    let (target_c200m, r200m_over_r200c) = convert_c200c_to_c200m(target_c200c, om_z);

    // Physical radii in h^-1 kpc (R200c from M200c = (4/3) pi 200 rho_crit(z) R200c^3)
    let r200c_mpc_h = (3.0 * target_m200c / (4.0 * PI * 200.0 * rho_crit_z)).cbrt();
    let r200c_kpc_h = r200c_mpc_h * 1000.0;
    let r200m_kpc_h = r200c_kpc_h * r200m_over_r200c;
    let rs_kpc_h = r200c_kpc_h / target_c200c.max(0.5);

    // Splashback radius (More, Diemer & Kravtsov 2015 / Diemer 2020)
    let r_sp_over_r200m = splashback_ratio_r_sp_over_r200m(cfg.gamma_accretion, om_z);
    let target_r_sp_kpc_h = r_sp_over_r200m * r200m_kpc_h;

    // NFW normalization: rho_s in (h^-1 Msun) / (h^-1 kpc)^3
    // Guarantees M_NFW(<R200c) == target_m200c and M_NFW(<R_mdef) == target_mass
    let g_c = crate::profiles::nfw_mass_fn(target_c200c);
    let rho_s_nfw = target_m200c / (4.0 * PI * rs_kpc_h.powi(3) * g_c.max(1e-8));

    // Einasto shape parameter alpha_E(nu) (Gao et al. 2008) & mass normalization
    let einasto_alpha = (0.155 + 0.0095 * target_nu * target_nu).clamp(0.10, 0.40);
    let inv_rs = 1.0 / rs_kpc_h;
    let neg_2_over_alpha = -2.0 / einasto_alpha;
    // Normalize Einasto so M_Ein(<R200c) == target_m200c (matching NFW)
    let ein_int_steps = 160usize;
    let mut ein_m_int = 0.0;
    let lnr_min = (1.0e-3 * r200c_kpc_h).ln();
    let lnr_max = r200c_kpc_h.ln();
    let dlnr_ein = (lnr_max - lnr_min) / (ein_int_steps as f64);
    let step_r = dlnr_ein.exp();
    let step_r_alpha = (dlnr_ein * einasto_alpha).exp();
    let x_min_alpha = 1e-6_f64.powf(einasto_alpha);
    let mut r_cur = lnr_min.exp();
    let mut x_alpha_cur = (r_cur * inv_rs).powf(einasto_alpha);
    for i in 0..=ein_int_steps {
        let w = if i == 0 || i == ein_int_steps { 0.5 } else { 1.0 };
        let ein_v = (neg_2_over_alpha * (x_alpha_cur.max(x_min_alpha) - 1.0)).exp();
        ein_m_int += w * r_cur * r_cur * r_cur * ein_v;
        r_cur *= step_r;
        x_alpha_cur *= step_r_alpha;
    }
    ein_m_int *= 4.0 * PI * dlnr_ein;
    let rho_s_einasto = target_m200c / ein_m_int.max(1e-30);

    // DK14 profile parameters (Diemer & Kravtsov 2014) coupled to R_sp
    let rho_m_z_kpc = rho_m_z * 1.0e-9; // (h^-1 Msun) / (h^-1 kpc)^3
    let rt_kpc_h = (r_sp_over_r200m * 1.08 * r200m_kpc_h).max(0.35 * r200m_kpc_h);
    let inv_rt = 1.0 / rt_kpc_h;
    let inv_5r200m = 1.0 / (5.0 * r200m_kpc_h);
    let dk14_beta = 6.0;
    let dk14_gamma = (4.0 + 1.2 * cfg.gamma_accretion).clamp(4.0, 9.5);
    let neg_gamma_over_beta = -dk14_gamma / dk14_beta;
    let dk14_be = (1.5 * (1.0 + 0.15 * target_nu)).clamp(0.8, 3.5);

    let rho_nfw_fn = |r_kpc: f64| -> f64 {
        let x = (r_kpc * inv_rs).max(1e-6);
        let xp1 = 1.0 + x;
        (rho_s_nfw / (x * xp1 * xp1)).max(1e-30)
    };
    let rho_dk14_from_ein = |r_kpc: f64, rho_ein_unclamped: f64| -> f64 {
        let u_rt = r_kpc * inv_rt;
        let u_rt2 = u_rt * u_rt;
        let f_trans = (1.0 + u_rt2 * u_rt2 * u_rt2).powf(neg_gamma_over_beta);
        let u_out = r_kpc * inv_5r200m;
        let rho_out = rho_m_z_kpc * (dk14_be / (u_out * u_out.sqrt()) + 1.0);
        (rho_ein_unclamped * f_trans + rho_out).max(1e-30)
    };

    // Sample profile over r / R200m in [0.02, 4.0]
    let mut profile_curve = Vec::with_capacity(n_pts);
    let dln_r_prof = (4.0_f64 / 0.02_f64).ln() * inv_n_minus_1;
    let r_ratio_step = dln_r_prof.exp();
    let x_alpha_prof_step = (dln_r_prof * einasto_alpha).exp();
    let eps: f64 = 0.015;
    let plus_eps = 1.0 + eps;
    let minus_eps = 1.0 - eps;
    let plus_eps_alpha = plus_eps.powf(einasto_alpha);
    let minus_eps_alpha = minus_eps.powf(einasto_alpha);
    let inv_dl = 1.0 / (plus_eps / minus_eps).ln();
    let mut min_dk14_slope = 0.0_f64;
    let mut r_steep_over_r200m = r_sp_over_r200m;

    let mut r_ratio = 0.02_f64;
    let mut x_alpha = (r_ratio * r200m_kpc_h * inv_rs).powf(einasto_alpha);
    for _ in 0..n_pts {
        let r_kpc = r_ratio * r200m_kpc_h;
        let r_hi = r_kpc * plus_eps;
        let r_lo = r_kpc * minus_eps;

        let rn = rho_nfw_fn(r_kpc);
        let re_raw = rho_s_einasto * (neg_2_over_alpha * (x_alpha.max(x_min_alpha) - 1.0)).exp();
        let re = re_raw.max(1e-30);
        let rd = rho_dk14_from_ein(r_kpc, re_raw);

        let re_hi_raw = rho_s_einasto
            * (neg_2_over_alpha * ((x_alpha * plus_eps_alpha).max(x_min_alpha) - 1.0)).exp();
        let re_lo_raw = rho_s_einasto
            * (neg_2_over_alpha * ((x_alpha * minus_eps_alpha).max(x_min_alpha) - 1.0)).exp();
        let slope_nfw = (rho_nfw_fn(r_hi) / rho_nfw_fn(r_lo)).ln() * inv_dl;
        let slope_einasto = (re_hi_raw.max(1e-30) / re_lo_raw.max(1e-30)).ln() * inv_dl;
        let slope_dk14 =
            (rho_dk14_from_ein(r_hi, re_hi_raw) / rho_dk14_from_ein(r_lo, re_lo_raw)).ln() * inv_dl;

        if (0.35..=2.8).contains(&r_ratio) && slope_dk14 < min_dk14_slope {
            min_dk14_slope = slope_dk14;
            r_steep_over_r200m = r_ratio;
        }

        profile_curve.push(ProfilePoint {
            r_over_r200m: r_ratio,
            r_kpc_h: r_kpc,
            rho_nfw: rn,
            rho_einasto: re,
            rho_dk14: rd,
            log10_rho_nfw: rn.log10(),
            log10_rho_einasto: re.log10(),
            log10_rho_dk14: rd.log10(),
            slope_nfw,
            slope_einasto,
            slope_dk14,
        });
        r_ratio *= r_ratio_step;
        x_alpha *= x_alpha_prof_step;
    }

    let run_colossus_py = generate_colossus_python_script(&cfg, target_c200c);
    let bibtex = colossus_bibtex();
    let presets = colossus_presets();

    Ok(ColossusToolkitResponse {
        cosmology_name: cfg.cosmology_name,
        omega_m: cfg.omega_m,
        omega_b: cfg.omega_b,
        omega_lambda: cosmo.omega_lambda,
        h: cfg.h,
        sigma8: cfg.sigma8,
        n_s: cfg.n_s,
        redshift: z,
        mdef: cfg.mdef,
        hmf_model: cfg.hmf_model,
        conc_model: cfg.conc_model,
        log10_halo_mass: cfg.log10_halo_mass,
        gamma_accretion: cfg.gamma_accretion,
        growth_factor_d: d_z,
        growth_rate_f: f_z,
        omega_m_z: om_z,
        delta_c_z: delta_c,
        delta_vir_z: delta_vir_c,
        sigma_8_z: cfg.sigma8 * d_z,
        target_sigma_m: target_sigma,
        target_nu,
        target_c200c,
        target_c200m,
        target_r200c_kpc_h: r200c_kpc_h,
        target_r200m_kpc_h: r200m_kpc_h,
        target_rs_kpc_h: rs_kpc_h,
        target_r_sp_kpc_h,
        r_sp_over_r200m,
        r_steep_over_r200m,
        min_dk14_slope,
        einasto_alpha,
        power_spectrum,
        hmf_curve,
        concentration_curve,
        profile_curve,
        run_colossus_py,
        bibtex,
        presets,
        elapsed_ms: started.elapsed().as_secs_f64() * 1000.0,
    })
}

#[derive(Debug, Deserialize)]
struct PyColossusProbe {
    python_version: Option<String>,
    colossus: Option<String>,
    numpy: bool,
    scipy: bool,
}

fn fallback_native_bridge_status() -> ColossusExternalBridgeStatus {
    ColossusExternalBridgeStatus {
        native_engine: "cgs-core::colossus_toolkit (Rust)".to_string(),
        native_available: true,
        python_version: None,
        colossus_available: false,
        colossus_version: None,
        numpy_available: false,
        scipy_available: false,
        external_bridge_ready: false,
        engine_mode: "native_rust".to_string(),
        install_command: "pip install colossus numpy scipy".to_string(),
    }
}

/// Run a fixed, read-only Python probe with bounded wall-clock timeout (<= 3s)
/// and zero user-controlled shell interpolation.
pub fn probe_colossus_python_bounded(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<ColossusExternalBridgeStatus> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let parsed: PyColossusProbe = serde_json::from_slice(&output.stdout).ok()?;
    let colossus_available = parsed.colossus.is_some();
    Some(ColossusExternalBridgeStatus {
        native_engine: "cgs-core::colossus_toolkit (Rust)".to_string(),
        native_available: true,
        python_version: parsed.python_version,
        colossus_available,
        colossus_version: parsed.colossus,
        numpy_available: parsed.numpy,
        scipy_available: parsed.scipy,
        external_bridge_ready: colossus_available,
        engine_mode: if colossus_available {
            "dual_engine".to_string()
        } else {
            "native_rust".to_string()
        },
        install_command: "pip install colossus numpy scipy".to_string(),
    })
}

/// Safe, cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 3s`) read-only detector
/// for a local Python `colossus` installation.
pub fn detect_local_colossus_bridge() -> ColossusExternalBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref status)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return status.clone();
            }
        }
    }

    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json, platform
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"python_version": platform.python_version(), "colossus": pkg_ver("colossus"), "numpy": iu.find_spec("numpy") is not None, "scipy": iu.find_spec("scipy") is not None}))"#;

    let status = probe_colossus_python_bounded(
        "python3",
        &["-I", "-c", PROBE_CODE],
        BRIDGE_PROBE_TIMEOUT,
    )
    .unwrap_or_else(fallback_native_bridge_status);

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sigma8_normalization_and_monotonic_variance() {
        let req = ColossusToolkitRequest::default();
        let cosmo = Cosmo::new(&req);
        let s8 = cosmo.sigma_r_z0(8.0);
        assert!(
            (s8 - req.sigma8).abs() < 1e-6,
            "sigma(8 h^-1 Mpc, z=0) should match sigma8 exactly, got {s8} vs {}",
            req.sigma8
        );

        let s1 = cosmo.sigma_r_z0(1.0);
        let s20 = cosmo.sigma_r_z0(20.0);
        assert!(s1 > s8 && s8 > s20, "sigma(R) must decrease monotonically with R");
    }

    #[test]
    fn growth_factor_and_peak_height_invariants() {
        let req0 = ColossusToolkitRequest {
            redshift: 0.0,
            ..ColossusToolkitRequest::default()
        };
        let req2 = ColossusToolkitRequest {
            redshift: 2.0,
            ..ColossusToolkitRequest::default()
        };
        let res0 = run_colossus_toolkit(&req0).expect("z=0 run succeeds");
        let res2 = run_colossus_toolkit(&req2).expect("z=2 run succeeds");

        assert!((res0.growth_factor_d - 1.0).abs() < 1e-6, "D(z=0) must be 1");
        assert!(
            res2.growth_factor_d > 0.35 && res2.growth_factor_d < 0.55,
            "D(z=2) for Planck18 should be ~0.42, got {}",
            res2.growth_factor_d
        );
        assert!(
            res2.target_nu > res0.target_nu,
            "Peak height nu(M, z) must increase with redshift"
        );
        for w in res0.hmf_curve.windows(2) {
            assert!(
                w[1].nu > w[0].nu,
                "Peak height nu(M) must increase monotonically with halo mass"
            );
        }
    }

    #[test]
    fn hmf_positivity_high_mass_cutoff_and_model_agreement() {
        let res = run_colossus_toolkit(&ColossusToolkitRequest::default()).expect("default run");
        assert!(res.hmf_curve.len() == 72);
        let first = &res.hmf_curve[0];
        let last = &res.hmf_curve[res.hmf_curve.len() - 1];
        assert!(first.dn_dlnm_tinker08 > 0.0 && first.dn_dlnm_despali16 > 0.0);
        assert!(
            first.dn_dlnm_tinker08 > last.dn_dlnm_tinker08 * 1e6,
            "HMF must exhibit strong exponential cutoff at cluster masses"
        );
        // At 10^12 - 10^14 Msun, Tinker08 and Despali16 should agree within a factor of 2.5
        let mid = &res.hmf_curve[res.hmf_curve.len() / 2];
        let ratio = mid.dn_dlnm_tinker08 / mid.dn_dlnm_despali16;
        assert!(
            ratio > 0.4 && ratio < 2.5,
            "Tinker08 and Despali16 should agree closely at intermediate mass, ratio={ratio}"
        );
    }

    #[test]
    fn diemer19_concentration_physical_values_and_high_z_upturn() {
        let res0 = run_colossus_toolkit(&ColossusToolkitRequest {
            redshift: 0.0,
            log10_halo_mass: 12.0,
            ..ColossusToolkitRequest::default()
        })
        .expect("z=0 MW halo");
        assert!(
            res0.target_c200c > 6.0 && res0.target_c200c < 12.0,
            "DJ19 c200c(10^12, z=0) should be ~8-9, got {}",
            res0.target_c200c
        );

        let res_cluster = run_colossus_toolkit(&ColossusToolkitRequest {
            redshift: 0.0,
            log10_halo_mass: 14.5,
            ..ColossusToolkitRequest::default()
        })
        .expect("z=0 cluster");
        assert!(
            res_cluster.target_c200c < res0.target_c200c && res_cluster.target_c200c > 3.0,
            "Cluster c200c should be lower than MW halo at z=0, got {}",
            res_cluster.target_c200c
        );

        // At z = 3, DJ19 should exhibit a high-mass upturn (c at 10^15 > minimum c)
        let res_z3 = run_colossus_toolkit(&ColossusToolkitRequest {
            redshift: 3.0,
            ..ColossusToolkitRequest::default()
        })
        .expect("z=3 run");
        let min_c = res_z3
            .concentration_curve
            .iter()
            .map(|p| p.c_diemer19)
            .fold(f64::INFINITY, f64::min);
        let high_m_c = res_z3.concentration_curve.last().unwrap().c_diemer19;
        assert!(
            high_m_c > min_c,
            "DJ19 should exhibit high-nu concentration upturn at z=3 (high_m_c={high_m_c}, min_c={min_c})"
        );
    }

    #[test]
    fn density_profiles_and_splashback_accretion_dependence() {
        let res_low_g = run_colossus_toolkit(&ColossusToolkitRequest {
            gamma_accretion: 0.8,
            ..ColossusToolkitRequest::default()
        })
        .expect("low Gamma");
        let res_high_g = run_colossus_toolkit(&ColossusToolkitRequest {
            gamma_accretion: 3.5,
            ..ColossusToolkitRequest::default()
        })
        .expect("high Gamma");

        assert!(
            res_high_g.r_sp_over_r200m < res_low_g.r_sp_over_r200m,
            "Higher accretion rate Gamma must shrink R_sp/R_200m"
        );
        assert!(
            res_high_g.min_dk14_slope < -3.0,
            "DK14 splashback feature must steepen below -3, got {}",
            res_high_g.min_dk14_slope
        );
        for pt in &res_high_g.profile_curve {
            assert!(pt.rho_nfw.is_finite() && pt.rho_nfw > 0.0);
            assert!(pt.rho_einasto.is_finite() && pt.rho_einasto > 0.0);
            assert!(pt.rho_dk14.is_finite() && pt.rho_dk14 > 0.0);
        }
    }

    #[test]
    fn rejects_nan_and_inf_and_exports_valid_python_and_bibtex() {
        let bad = ColossusToolkitRequest {
            omega_m: f64::NAN,
            ..ColossusToolkitRequest::default()
        };
        assert!(run_colossus_toolkit(&bad).is_err());

        let bad_inf = ColossusToolkitRequest {
            redshift: f64::INFINITY,
            ..ColossusToolkitRequest::default()
        };
        assert!(run_colossus_toolkit(&bad_inf).is_err());

        let res = run_colossus_toolkit(&ColossusToolkitRequest::default()).expect("default run");
        assert!(res.run_colossus_py.contains("from colossus.cosmology import cosmology"));
        assert!(res.run_colossus_py.contains("splashback.splashbackRadius("));
        assert!(res.run_colossus_py.contains("R=R200m"));
        assert!(res.run_colossus_py.contains("R_sp_kpc, _ = splashback.splashbackRadius("));
        assert!(res.run_colossus_py.contains("splashback.splashbackModel("));
        assert!(res.run_colossus_py.contains("mass_adv.changeMassDefinitionCModel"));
        assert!(res.run_colossus_py.contains("mass_defs.changeMassDefinition"));
        assert!(
            !res.run_colossus_py.contains("R_sp, M_sp, _"),
            "Exported script must unpack 2-tuple from splashbackRadius, not 3-tuple"
        );
        assert!(res.bibtex.contains("Diemer2018Colossus"));
        assert!(res.bibtex.contains("Diemer2019Concentration"));
    }

    #[test]
    fn target_halo_profiles_honor_selected_mdef() {
        let base = ColossusToolkitRequest {
            redshift: 0.0,
            log10_halo_mass: 14.0,
            ..ColossusToolkitRequest::default()
        };
        let res_200m = run_colossus_toolkit(&ColossusToolkitRequest {
            mdef: MassDefinition::M200m,
            ..base.clone()
        })
        .expect("200m run");
        let res_vir = run_colossus_toolkit(&ColossusToolkitRequest {
            mdef: MassDefinition::Vir,
            ..base.clone()
        })
        .expect("vir run");
        let res_200c = run_colossus_toolkit(&ColossusToolkitRequest {
            mdef: MassDefinition::M200c,
            ..base
        })
        .expect("200c run");

        // At z=0, 200*Omega_m (~62) < Delta_vir,c (~103) < 200, so for a fixed numerical
        // mass 10^14 Msun/h, M_200c=10^14 is a larger physical halo than M_vir=10^14 > M_200m=10^14.
        assert!(
            res_200m.target_r200c_kpc_h < res_vir.target_r200c_kpc_h
                && res_vir.target_r200c_kpc_h < res_200c.target_r200c_kpc_h,
            "R200c must scale with selected mdef: 200m={}, vir={}, 200c={}",
            res_200m.target_r200c_kpc_h,
            res_vir.target_r200c_kpc_h,
            res_200c.target_r200c_kpc_h
        );
        assert!(
            res_200m.target_r_sp_kpc_h < res_vir.target_r_sp_kpc_h
                && res_vir.target_r_sp_kpc_h < res_200c.target_r_sp_kpc_h,
            "Splashback radius R_sp must honor selected mdef"
        );

        // Verify exact spherical overdensity closure for 200m and 200c
        let target_mass = 1.0e14;
        let rho_m0 = res_200m.omega_m * RHO_CRIT_0;
        let r200m_mpc = res_200m.target_r200m_kpc_h / 1000.0;
        let m200m_check = (4.0 / 3.0) * PI * 200.0 * rho_m0 * r200m_mpc.powi(3);
        assert!(
            ((m200m_check - target_mass) / target_mass).abs() < 1e-3,
            "200m run must satisfy M(<R200m) == target_mass, got {m200m_check:.4e}"
        );

        let r200c_mpc = res_200c.target_r200c_kpc_h / 1000.0;
        let m200c_check = (4.0 / 3.0) * PI * 200.0 * RHO_CRIT_0 * r200c_mpc.powi(3);
        assert!(
            ((m200c_check - target_mass) / target_mass).abs() < 1e-6,
            "200c run must satisfy M(<R200c) == target_mass, got {m200c_check:.4e}"
        );
    }

    #[test]
    fn bridge_status_never_exposes_host_filesystem_path() {
        let status = detect_local_colossus_bridge();
        let json = serde_json::to_value(&status).expect("serialize status");
        assert!(
            json.get("python_executable").is_none(),
            "python_executable must not be exposed in API payload"
        );
        if let Some(ver) = status.python_version.as_deref() {
            assert!(
                !ver.contains('/') && !ver.contains('\\'),
                "python_version must be a version string, not a path: {ver}"
            );
        }
    }

    #[test]
    fn bounded_probe_times_out_promptly() {
        let start = Instant::now();
        let res = probe_colossus_python_bounded(
            "python3",
            &["-I", "-c", "import time; time.sleep(10)"],
            Duration::from_millis(120),
        );
        assert!(res.is_none());
        assert!(start.elapsed() < Duration::from_secs(2));
    }

    #[test]
    fn dutton14_c200c_extreme_z_and_mass_no_inversion_or_nan() {
        let masses = [1.0e8_f64, 1.0e12, 10.0_f64.powf(15.5)];
        for z in [-1.0_f64, 0.0, 2.0, 4.0, 5.0, 10.0, 15.0] {
            let cs: Vec<f64> = masses.iter().map(|&m| c200c_dutton14(m, z)).collect();
            for (&m, &c) in masses.iter().zip(cs.iter()) {
                assert!(c.is_finite() && (1.2..=60.0).contains(&c), "z={z} m={m:.2e} -> c={c}");
            }
            assert!(
                cs[0] >= cs[1] && cs[1] >= cs[2],
                "c(M, z={z}) inverted with mass: {:?}",
                cs
            );
        }
        // At z = 15, cluster concentration must stay near the high-z plateau (~3.35), never 34.0
        let c_cluster_z15 = c200c_dutton14(10.0_f64.powf(15.5), 15.0);
        assert!(
            c_cluster_z15 < 5.0,
            "z=15 cluster c200c should be < 5.0, got {c_cluster_z15}"
        );
    }

    #[test]
    fn precomputed_sigma_r_z0_matches_direct_quadrature_within_1e12() {
        for include_bao in [true, false] {
            let req = ColossusToolkitRequest {
                include_bao,
                ..ColossusToolkitRequest::default()
            };
            let cosmo = Cosmo::new(&req);
            let ln_k_min = K_INT_MIN.ln();
            let ln_k_max = K_INT_MAX.ln();
            let dlnk = (ln_k_max - ln_k_min) / (K_INT_STEPS as f64);

            for &r in &[0.05, 0.5, 2.5, 8.0, 25.0] {
                let fast = cosmo.sigma_r_z0(r);
                let mut integral = 0.0;
                for i in 0..=K_INT_STEPS {
                    let k = (ln_k_min + (i as f64) * dlnk).exp();
                    let w = Cosmo::tophat_window(k * r);
                    let pk = cosmo.pk_z0(k, include_bao);
                    let weight = if i == 0 || i == K_INT_STEPS { 0.5 } else { 1.0 };
                    integral += weight * k * k * k * pk * w * w * dlnk;
                }
                let direct = (integral / (2.0 * PI * PI)).max(1e-30).sqrt();
                let rel_err = (fast - direct).abs() / direct.abs().max(1e-30);
                assert!(
                    rel_err <= 1e-12,
                    "sigma_r_z0 parity mismatch (bao={include_bao}, r={r}): fast={fast}, direct={direct}, rel_err={rel_err}"
                );
            }
        }
    }

    #[test]
    fn test_sigma_lut_newton_dj19_and_hoisted_hmf_parity() {
        let req = ColossusToolkitRequest::default();
        let cosmo = Cosmo::new(&req);

        for &r in &[0.05, 0.25, 1.0, 4.0, 8.0, 25.0, 80.0] {
            let exact = cosmo.sigma_r_z0(r);
            let lut = cosmo.sigma_r_z0_lut(r);
            let rel = (lut - exact).abs() / exact.max(1e-30);
            assert!(rel < 1e-4, "LUT sigma mismatch at r={r}: lut={lut}, exact={exact}, rel={rel}");

            let eps = 0.02;
            let slope_exact =
                (cosmo.sigma_r_z0(r * (1.0 + eps)) / cosmo.sigma_r_z0(r * (1.0 - eps))).ln()
                    / ((1.0 + eps) / (1.0 - eps)).ln();
            let slope_lut = cosmo.dlnsigma_dlnr(r);
            assert!(
                (slope_lut - slope_exact).abs() < 2e-3,
                "LUT slope mismatch at r={r}: lut={slope_lut}, exact={slope_exact}"
            );
        }

        // Verify safeguarded Newton invert_dj19_g solves G(x) = target across n_eff range
        for &n_eff in &[-2.8, -2.2, -1.8, -1.0, 0.2] {
            let exp_p = (5.0 + n_eff) / 6.0;
            for &target in &[2.5, 5.0, 12.0, 30.0] {
                let x = invert_dj19_g(target, n_eff);
                let (ln_g, dln_g) = dj19_ln_g_and_deriv(x, exp_p);
                let g_val = ln_g.exp();
                let rel = (g_val - target).abs() / target;
                if g_val > target && ((x - 0.2).abs() < 1e-12 || dln_g.abs() < 1e-8) {
                    // Target lies below the global minimum G(x_min) on [0.2, inf); returning x_min is exact.
                    assert!(target <= g_val);
                } else {
                    assert!(
                        rel < 1e-8,
                        "invert_dj19_g mismatch for n_eff={n_eff}, target={target}: x={x}, G(x)={g_val}"
                    );
                }
            }
        }

        // Verify hoisted Tinker08Precomp and Despali16Precomp match direct functions
        let tinker_p = Tinker08Precomp::new(0.5, 250.0);
        let despali_p = Despali16Precomp::new(250.0, 340.0);
        for &sig in &[0.3, 0.8, 1.5, 3.0] {
            assert!((tinker_p.eval(sig) - f_sigma_tinker08(sig, 0.5, 250.0)).abs() < 1e-14);
            assert!(
                (despali_p.eval(sig, 1.686) - f_sigma_despali16(sig, 1.686, 250.0, 340.0)).abs()
                    < 1e-14
            );
        }
    }

    #[test]
    fn test_wave98a_colossus_golden_parity() {
        let req = ColossusToolkitRequest {
            redshift: 0.5,
            log10_halo_mass: 14.3,
            gamma_accretion: 2.4,
            include_bao: true,
            grid_points: 48,
            ..ColossusToolkitRequest::default()
        };
        let cosmo = Cosmo::new(&req);

        // 1. Growth integral parity against reference unhoisted formula
        for &a in &[0.2, 0.5, 0.75, 1.0] {
            let opt = cosmo.growth_integral(a);
            let n = 128usize;
            let da = a / (n as f64);
            let mut sum = 0.0;
            for i in 1..=n {
                let ap = (i as f64 - 0.5) * da;
                let ez = (cosmo.omega_m / ap.powi(3) + cosmo.omega_lambda).sqrt();
                let denom = (ap * ez).powi(3);
                if denom > 0.0 && denom.is_finite() {
                    sum += da / denom;
                }
            }
            let ez_a = (cosmo.omega_m / a.powi(3) + cosmo.omega_lambda).sqrt();
            let ref_val = 2.5 * cosmo.omega_m * ez_a * sum;
            let rel = (opt - ref_val).abs() / ref_val.abs().max(1e-30);
            assert!(rel <= 1e-12, "growth_integral parity at a={a}: rel={rel}");
        }

        // 2. Full BAO transfer function parity against unhoisted reference
        for &k in &[1e-3, 1e-2, 0.05, 0.15, 0.5, 2.0, 10.0] {
            let opt = cosmo.transfer_eh98_bao(k);
            let p = &cosmo.eh98;
            let k_mpc = k * cosmo.h;
            let q = k_mpc * p.inv_13_41_k_eq;
            let t0 = |a_c: f64, b_c: f64| {
                let c_val = 14.2 / a_c + 386.0 / (1.0 + 69.9 * q.powf(1.08));
                let l_val = (std::f64::consts::E + 1.8 * b_c * q).ln();
                l_val / (l_val + c_val * q * q)
            };
            let ks = k_mpc * p.s_bao;
            let fw = 1.0 / (1.0 + (ks / 5.4).powi(4));
            let t_c = fw * t0(1.0, p.beta_c) + (1.0 - fw) * t0(p.alpha_c, p.beta_c);
            let ks_safe = ks.max(1e-8);
            let s_tilde = p.s_bao / (1.0 + (p.beta_node / ks_safe).powi(3)).cbrt();
            let ks_tilde = k_mpc * s_tilde;
            let j0 = if ks_tilde < 1e-4 {
                1.0 - ks_tilde * ks_tilde / 6.0
            } else {
                ks_tilde.sin() / ks_tilde
            };
            let t_b = (t0(1.0, 1.0) / (1.0 + (ks / 5.2).powi(2))
                + p.alpha_b / (1.0 + (p.beta_b / ks_safe).powi(3))
                    * (-(k_mpc * p.inv_k_silk).powf(1.4)).exp())
                * j0;
            let ref_val = (p.f_b * t_b + p.f_c * t_c).abs().clamp(1e-12, 1.0);
            let rel = (opt - ref_val).abs() / ref_val.abs().max(1e-30);
            assert!(rel <= 1e-12, "transfer_eh98_bao parity at k={k}: rel={rel}");
        }

        // 3. Full toolkit run & no-BAO shortcut parity
        let res = run_colossus_toolkit(&req).expect("colossus run");
        assert_eq!(res.profile_curve.len(), 48);
        assert!(res.profile_curve.iter().all(|pt| pt.rho_dk14.is_finite() && pt.slope_dk14.is_finite()));

        let req_nw = ColossusToolkitRequest {
            include_bao: false,
            ..req
        };
        let res_nw = run_colossus_toolkit(&req_nw).expect("colossus no-bao run");
        for pt in &res_nw.power_spectrum {
            assert_eq!(pt.pk_z, pt.pk_no_wiggle_z);
        }
    }

    #[test]
    fn test_wave108e_colossus_batch64_golden_parity() {
        let req = ColossusToolkitRequest {
            redshift: 0.5,
            log10_halo_mass: 14.2,
            gamma_accretion: 2.3,
            grid_points: 48,
            ..ColossusToolkitRequest::default()
        };
        let cosmo = Cosmo::new(&req);
        let res = run_colossus_toolkit(&req).expect("colossus batch64 run");

        // 1. Verify Newton-Raphson convert_nfw_overdensity vs 60-step bisection reference
        let g_nfw = crate::profiles::nfw_mass_fn;
        let f_nfw = |c: f64| g_nfw(c) / (c * c * c);
        for &(c_in, d_from, d_to) in &[
            (4.5, 200.0, 200.0 * 0.315),
            (8.2, 200.0, 102.0),
            (3.1, 200.0 * 0.315, 200.0),
        ] {
            let (c_opt, r_opt, m_opt) = convert_nfw_overdensity(c_in, d_from, d_to);
            let target = (d_to / d_from) * f_nfw(c_in);
            let mut lo = 0.05_f64;
            let mut hi = (c_in * 5.0).max(20.0);
            while f_nfw(lo) < target && lo > 1e-4 {
                lo *= 0.5;
            }
            while f_nfw(hi) > target && hi < 2000.0 {
                hi *= 1.5;
            }
            for _ in 0..64 {
                let mid = 0.5 * (lo + hi);
                if f_nfw(mid) > target {
                    lo = mid;
                } else {
                    hi = mid;
                }
            }
            let c_ref = 0.5 * (lo + hi);
            let r_ref = c_ref / c_in;
            let m_ref = g_nfw(c_ref) / g_nfw(c_in).max(1e-12);
            assert!((c_opt - c_ref).abs() / c_ref <= 1e-12, "c_to parity drift");
            assert!((r_opt - r_ref).abs() / r_ref <= 1e-12, "r_ratio parity drift");
            assert!((m_opt - m_ref).abs() / m_ref <= 1e-12, "m_ratio parity drift");
        }

        // 2. Verify power spectrum shared-k^n_s path against pk_z0(k, bao/no-wiggle)
        let d_z_sq = res.growth_factor_d * res.growth_factor_d;
        for pt in &res.power_spectrum {
            let ref_nw = (cosmo.pk_z0(pt.k_h_mpc, false) * d_z_sq).max(1e-30);
            let ref_bao = (cosmo.pk_z0(pt.k_h_mpc, true) * d_z_sq).max(1e-30);
            assert!(
                (pt.pk_no_wiggle_z - ref_nw).abs() / ref_nw <= 1e-12,
                "pk_no_wiggle_z parity drift at k={}",
                pt.k_h_mpc
            );
            assert!(
                (pt.pk_z - ref_bao).abs() / ref_bao <= 1e-12,
                "pk_z parity drift at k={}",
                pt.k_h_mpc
            );
        }

        // 3. Verify Einasto finite-difference slope with hoisted plus/minus_eps_alpha
        let inv_rs = 1.0 / res.target_rs_kpc_h;
        let alpha = res.einasto_alpha;
        let neg_2_over_alpha = -2.0 / alpha;
        let ein_raw = |r_kpc: f64| -> f64 {
            let x = (r_kpc * inv_rs).max(1e-6);
            (neg_2_over_alpha * (x.powf(alpha) - 1.0)).exp()
        };
        let eps = 0.015_f64;
        let inv_dl = 1.0 / ((1.0 + eps) / (1.0 - eps)).ln();
        for pt in &res.profile_curve {
            let ref_slope = (ein_raw(pt.r_kpc_h * (1.0 + eps)) / ein_raw(pt.r_kpc_h * (1.0 - eps)))
                .ln()
                * inv_dl;
            let rel = (pt.slope_einasto - ref_slope).abs() / ref_slope.abs().max(1.0);
            assert!(rel <= 1e-12, "slope_einasto parity drift: rel={rel}");
        }
    }

    #[test]
    fn test_wave108g_colossus_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        let req = ColossusToolkitRequest {
            redshift: 0.35,
            log10_halo_mass: 13.8,
            gamma_accretion: 2.2,
            include_bao: true,
            grid_points: 64,
            ..ColossusToolkitRequest::default()
        };
        let cosmo = Cosmo::new(&req);
        let res = run_colossus_toolkit(&req).expect("colossus run");

        // 1. Power spectrum multiplicative k / k^n_s stepping parity against direct pk_z0
        let d_z_sq = res.growth_factor_d * res.growth_factor_d;
        for (i, pt) in res.power_spectrum.iter().enumerate() {
            let log10_k = -3.0 + 4.5 * (i as f64 / 63.0);
            let k_ref = 10.0_f64.powf(log10_k);
            let pk_bao_ref = (cosmo.pk_z0(k_ref, true) * d_z_sq).max(1e-30);
            let pk_nw_ref = (cosmo.pk_z0(k_ref, false) * d_z_sq).max(1e-30);
            assert!(rel(pt.k_h_mpc, k_ref) <= 1e-12, "k parity at i={i}");
            assert!(rel(pt.pk_z, pk_bao_ref) <= 1e-12, "pk_z parity at i={i}");
            assert!(
                rel(pt.pk_no_wiggle_z, pk_nw_ref) <= 1e-12,
                "pk_no_wiggle_z parity at i={i}"
            );
        }

        // 2. HMF Lagrangian radius & Dutton14 concentration parity
        for (hmf, conc) in res.hmf_curve.iter().zip(res.concentration_curve.iter()) {
            let mass_ref = 10.0_f64.powf(hmf.log10_mass);
            let rl_ref = cosmo.lagrangian_radius(mass_ref);
            let dut_ref = c200c_dutton14(mass_ref, req.redshift);
            assert!(
                rel(hmf.r_lagrangian_mpc_h, rl_ref) <= 1e-12,
                "r_l parity at logM={}",
                hmf.log10_mass
            );
            assert!(
                rel(conc.c_dutton14, dut_ref) <= 1e-12,
                "c_dutton14 parity at logM={}",
                conc.log10_mass
            );
        }

        // 3. Einasto profile & logarithmic slope multiplicative x^alpha parity
        let alpha = res.einasto_alpha;
        let inv_rs = 1.0 / res.target_rs_kpc_h;
        let eps = 0.015_f64;
        let inv_dl = 1.0 / ((1.0 + eps) / (1.0 - eps)).ln();
        for (i, pt) in res.profile_curve.iter().enumerate() {
            let frac = i as f64 / 63.0;
            let r_ratio_ref = 0.02_f64 * (4.0_f64 / 0.02_f64).powf(frac);
            assert!(
                rel(pt.r_over_r200m, r_ratio_ref) <= 1e-12,
                "r_over_r200m parity at i={i}"
            );
            let x_hi = (pt.r_kpc_h * (1.0 + eps) * inv_rs).max(1e-6);
            let x_lo = (pt.r_kpc_h * (1.0 - eps) * inv_rs).max(1e-6);
            let slope_ein_ref =
                ((-2.0 / alpha) * (x_hi.powf(alpha) - x_lo.powf(alpha))) * inv_dl;
            if pt.rho_einasto > 1e-28 {
                assert!(
                    rel(pt.slope_einasto, slope_ein_ref) <= 1e-12,
                    "slope_einasto parity at i={i}: got={} ref={}",
                    pt.slope_einasto,
                    slope_ein_ref
                );
            }
        }
    }
}
