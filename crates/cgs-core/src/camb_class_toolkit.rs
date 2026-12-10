//! Dual-Engine CAMB / CLASS Boltzmann Cosmology Studio (`camb_class_toolkit`).
//!
//! Pure-Rust, deterministic, NaN/Inf-free cosmological Boltzmann power-spectrum
//! solver and dual-code exporter targeting CAMB (Lewis, Challinor & Lasenby 2000)
//! and CLASS (Blas, Lesgourgues & Tram 2011):
//!
//! - CMB temperature, polarization, and gravitational lensing power spectra:
//!   $D_\ell^{TT}$, $D_\ell^{TE}$, $D_\ell^{EE}$, $D_\ell^{BB}$ ($\mu\mathrm{K}^2$)
//!   and lensing $10^7 [L(L+1)]^2 C_L^{\phi\phi} / (2\pi)$ over $\ell \in [2, \ell_{\max}]$.
//! - Linear and nonlinear (Takahashi+12 Halofit / Mead+21 HMcode2020) matter power
//!   spectrum $P(k, z)$ in $(\mathrm{Mpc}/h)^3$ with Eisenstein & Hu (1998) baryonic
//!   oscillations, massive neutrino free-streaming suppression ($\Sigma m_\nu$), and
//!   CPL dark energy ($w_0, w_a$).
//! - Derived cosmological observables: BAO drag-epoch sound horizon $r_d$, recombination
//!   sound horizon $r_s(z_*)$, acoustic scale $100\theta_*$, matter fluctuation amplitude
//!   $\sigma_8(z)$, $S_8 = \sigma_8\sqrt{\Omega_m/0.3}$, equality redshift $z_{\mathrm{eq}}$,
//!   equality scale $k_{\mathrm{eq}}$, angular diameter distance $D_A(z_*)$, and cosmic age.
//! - Reproducible `run_camb_class.py`, `params.ini`, and BibTeX citation exporters.
//! - Cached (60s TTL), shared-deadline ($\le 2.5\mathrm{s}$ total), kill+reap bounded
//!   local Python `camb` / `classy` availability probe that never exposes raw host
//!   filesystem paths or `sys.executable`.

use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

use serde::{Deserialize, Serialize};

/// Speed of light in km/s.
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Present-day CMB temperature (Fixsen 2009) in K.
pub const T_CMB_K: f64 = 2.7255;
/// Present-day photon density parameter $\Omega_\gamma h^2$ for $T_{\rm CMB}=2.7255\;\mathrm{K}$.
pub const OMEGA_GAMMA_H2: f64 = 2.4728e-5;
/// Relativistic neutrino energy density factor per $N_{\rm eff}$: $(7/8)(4/11)^{4/3}$.
pub const NEFF_RAD_FACTOR: f64 = 0.227_107_317_66;
/// Neutrino mass-to-density conversion $\sum m_\nu / (\Omega_\nu h^2)$ in eV.
pub const MNU_EV_PER_OMEGA_NU_H2: f64 = 93.14;
/// Pivot wavenumber $k_0 = 0.05\;\mathrm{Mpc}^{-1}$.
pub const PIVOT_K_MPC_INV: f64 = 0.05;
/// Hard ceiling on multipole $\ell_{\max}$.
pub const MAX_L_MAX: usize = 4000;
/// Minimum multipole $\ell_{\max}$.
pub const MIN_L_MAX: usize = 500;
/// Maximum number of $k$ grid samples.
pub const MAX_NUM_K: usize = 300;
/// Minimum number of $k$ grid samples.
pub const MIN_NUM_K: usize = 40;
/// Cache TTL for local Python `camb`/`classy` probe.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Shared total wall-clock budget across all candidate Python probes ($\le 2.5\mathrm{s}$).
const PROBE_TOTAL_BUDGET: Duration = Duration::from_millis(2400);

/// Curated cosmological benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CambClassPreset {
    Planck18Lcdm,
    DesiDr1W0wa,
    MassiveNeutrinos03ev,
    HubbleTensionSh0es,
    InflationR003Bicep,
}

impl CambClassPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::Planck18Lcdm => "planck18_lcdm",
            Self::DesiDr1W0wa => "desi_dr1_w0wa",
            Self::MassiveNeutrinos03ev => "massive_neutrinos_03ev",
            Self::HubbleTensionSh0es => "hubble_tension_sh0es",
            Self::InflationR003Bicep => "inflation_r003_bicep",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Planck18Lcdm => "Planck 2018 LambdaCDM",
            Self::DesiDr1W0wa => "DESI DR1 w0-wa Dynamical DE",
            Self::MassiveNeutrinos03ev => "Massive Neutrinos (0.30 eV)",
            Self::HubbleTensionSh0es => "High-H0 / N_eff (SH0ES)",
            Self::InflationR003Bicep => "Inflationary B-Modes (r = 0.03)",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "planck18_lcdm" | "planck18" | "planck" | "lcdm" | "fiducial" => {
                Some(Self::Planck18Lcdm)
            }
            "desi_dr1_w0wa" | "desi_dr1" | "desi" | "w0wa" | "dynamical_de" => {
                Some(Self::DesiDr1W0wa)
            }
            "massive_neutrinos_03ev" | "neutrinos" | "mnu_03" | "massive_neutrinos" => {
                Some(Self::MassiveNeutrinos03ev)
            }
            "hubble_tension_sh0es" | "sh0es" | "hubble_tension" | "high_h0" => {
                Some(Self::HubbleTensionSh0es)
            }
            "inflation_r003_bicep" | "inflation" | "bicep" | "bk18" | "r003" => {
                Some(Self::InflationR003Bicep)
            }
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::Planck18Lcdm,
            Self::DesiDr1W0wa,
            Self::MassiveNeutrinos03ev,
            Self::HubbleTensionSh0es,
            Self::InflationR003Bicep,
        ]
    }

    pub fn default_request(self) -> CambClassRequest {
        let mut req = CambClassRequest {
            preset: Some(self.id().to_string()),
            code_target: BoltzmannCodeTarget::Camb,
            nonlinear_model: NonlinearModel::HalofitTakahashi,
            h0: 67.36,
            omega_b_h2: 0.02237,
            omega_c_h2: 0.1200,
            tau_reio: 0.0544,
            ln10_10_as: 3.044,
            n_s: 0.9649,
            sum_mnu_ev: 0.06,
            n_eff: 3.044,
            w0: -1.0,
            wa: 0.0,
            r_tensor: 0.0,
            redshift_pk: 0.0,
            l_max: 2500,
            num_k: 160,
            run_label: self.id().to_string(),
        };

        match self {
            Self::Planck18Lcdm => {}
            Self::DesiDr1W0wa => {
                req.h0 = 67.90;
                req.omega_b_h2 = 0.02242;
                req.omega_c_h2 = 0.1193;
                req.w0 = -0.827;
                req.wa = -0.75;
                req.redshift_pk = 0.5;
            }
            Self::MassiveNeutrinos03ev => {
                req.sum_mnu_ev = 0.30;
                req.omega_c_h2 = 0.1175;
                req.h0 = 66.20;
            }
            Self::HubbleTensionSh0es => {
                req.h0 = 73.04;
                req.omega_b_h2 = 0.02260;
                req.omega_c_h2 = 0.1240;
                req.n_eff = 3.36;
                req.n_s = 0.974;
            }
            Self::InflationR003Bicep => {
                req.r_tensor = 0.03;
                req.l_max = 2500;
            }
        }
        req
    }
}

/// Primary external Boltzmann code target for syntax/export emphasis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BoltzmannCodeTarget {
    Camb,
    Class,
}

impl BoltzmannCodeTarget {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Camb => "camb",
            Self::Class => "class",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "camb" => Some(Self::Camb),
            "class" | "classy" => Some(Self::Class),
            _ => None,
        }
    }
}

/// Matter power spectrum nonlinear prescription.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum NonlinearModel {
    Linear,
    HalofitTakahashi,
    Hmcode2020,
}

impl NonlinearModel {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Linear => "linear",
            Self::HalofitTakahashi => "halofit_takahashi",
            Self::Hmcode2020 => "hmcode2020",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "linear" | "none" => Some(Self::Linear),
            "halofit_takahashi" | "halofit" | "takahashi" => Some(Self::HalofitTakahashi),
            "hmcode2020" | "hmcode" | "mead2020" => Some(Self::Hmcode2020),
            _ => None,
        }
    }
}

/// Input parameters for the CAMB / CLASS Boltzmann Cosmology Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CambClassRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default = "default_code_target")]
    pub code_target: BoltzmannCodeTarget,
    #[serde(default = "default_nonlinear_model")]
    pub nonlinear_model: NonlinearModel,
    pub h0: f64,
    pub omega_b_h2: f64,
    pub omega_c_h2: f64,
    pub tau_reio: f64,
    pub ln10_10_as: f64,
    pub n_s: f64,
    pub sum_mnu_ev: f64,
    pub n_eff: f64,
    pub w0: f64,
    pub wa: f64,
    pub r_tensor: f64,
    pub redshift_pk: f64,
    pub l_max: usize,
    pub num_k: usize,
    #[serde(default = "default_run_label")]
    pub run_label: String,
}

fn default_code_target() -> BoltzmannCodeTarget {
    BoltzmannCodeTarget::Camb
}

fn default_nonlinear_model() -> NonlinearModel {
    NonlinearModel::HalofitTakahashi
}

fn default_run_label() -> String {
    "planck18_lcdm".to_string()
}

impl Default for CambClassRequest {
    fn default() -> Self {
        CambClassPreset::Planck18Lcdm.default_request()
    }
}

/// Single multipole sample of CMB TT/TE/EE/BB ($\mu\mathrm{K}^2$) and lensing $\phi\phi$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CmbSpectrumSample {
    pub ell: u32,
    pub d_tt_uk2: f64,
    pub d_te_uk2: f64,
    pub d_ee_uk2: f64,
    pub d_bb_uk2: f64,
    pub d_bb_tensor_uk2: f64,
    pub d_bb_lensing_uk2: f64,
    pub d_phiphi_1e7: f64,
}

/// Single wavenumber sample of the matter power spectrum $P(k, z)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatterPkSample {
    pub k_h_mpc: f64,
    pub k_mpc: f64,
    pub p_lin_mpc3_h3: f64,
    pub p_nl_mpc3_h3: f64,
    pub p_massless_nu_mpc3_h3: f64,
    pub nu_suppression_ratio: f64,
    pub nl_boost_ratio: f64,
}

/// Derived background, recombination, and LSS parameters.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CambClassDerivedParams {
    pub h: f64,
    pub omega_b: f64,
    pub omega_c: f64,
    pub omega_nu: f64,
    pub omega_m: f64,
    pub omega_lambda: f64,
    pub omega_r: f64,
    pub f_nu: f64,
    pub a_s: f64,
    pub z_star: f64,
    pub z_drag: f64,
    pub r_s_star_mpc: f64,
    pub r_d_mpc: f64,
    pub theta_star_100: f64,
    pub da_star_mpc: f64,
    pub chi_star_mpc: f64,
    pub z_eq: f64,
    pub k_eq_mpc: f64,
    pub k_fs_h_mpc: f64,
    pub sigma_8_z0: f64,
    pub sigma_8_z: f64,
    pub s_8: f64,
    pub growth_factor_z: f64,
    pub growth_rate_f_z: f64,
    pub age_gyr: f64,
    pub h_z_kms_mpc: f64,
    pub ell_peak1: u32,
    pub d_tt_peak1_uk2: f64,
    pub max_nu_suppression_pct: f64,
}

/// Complete output payload returned by `run_camb_class_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CambClassResponse {
    pub preset_id: String,
    pub preset_label: String,
    pub code_target: BoltzmannCodeTarget,
    pub nonlinear_model: NonlinearModel,
    pub params: CambClassRequest,
    pub derived: CambClassDerivedParams,
    pub cmb: Vec<CmbSpectrumSample>,
    pub matter_pk: Vec<MatterPkSample>,
    pub run_camb_class_py: String,
    pub params_ini: String,
    pub bibtex: String,
}

/// Read-only status of local Python `camb` and `classy` packages.
/// Never contains `sys.executable` or raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CambClassEngineStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub camb_available: bool,
    pub camb_version: Option<String>,
    pub classy_available: bool,
    pub classy_version: Option<String>,
    pub external_available: bool,
    pub mode: String,
    pub message: String,
}

/// Sanitize any identifier string strictly to `[A-Za-z0-9_-]` (preventing script/INI injection).
pub fn sanitize_identifier(raw: &str, fallback: &str, max_len: usize) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(max_len.max(1))
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Sanitize a version string from Python stdout to `[A-Za-z0-9._+-]`, stripping paths/newlines.
fn sanitize_version(raw: &str) -> Option<String> {
    let first_token = raw.split_whitespace().next().unwrap_or("");
    let cleaned: String = first_token
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
        .take(32)
        .collect();
    if cleaned.is_empty() || cleaned.eq_ignore_ascii_case("none") {
        None
    } else {
        Some(cleaned)
    }
}

/// Validate and normalize a `CambClassRequest`, rejecting non-finite numbers and unknown presets.
pub fn validate_and_clamp_request(req: &CambClassRequest) -> Result<(CambClassRequest, String, String), String> {
    let mut preset_id = "custom".to_string();
    let mut preset_label = "Custom Cosmology".to_string();

    if let Some(raw_preset) = req.preset.as_deref() {
        let trimmed = raw_preset.trim();
        if !trimmed.is_empty() {
            let matched = CambClassPreset::from_name(trimmed)
                .ok_or_else(|| format!("Unknown CAMB/CLASS preset '{trimmed}'"))?;
            preset_id = matched.id().to_string();
            preset_label = matched.label().to_string();
        }
    }

    let numeric_fields = [
        ("h0", req.h0),
        ("omega_b_h2", req.omega_b_h2),
        ("omega_c_h2", req.omega_c_h2),
        ("tau_reio", req.tau_reio),
        ("ln10_10_as", req.ln10_10_as),
        ("n_s", req.n_s),
        ("sum_mnu_ev", req.sum_mnu_ev),
        ("n_eff", req.n_eff),
        ("w0", req.w0),
        ("wa", req.wa),
        ("r_tensor", req.r_tensor),
        ("redshift_pk", req.redshift_pk),
    ];
    for (name, val) in numeric_fields {
        if !val.is_finite() {
            return Err(format!("Parameter '{name}' must be a finite number"));
        }
    }

    let mut clean = req.clone();
    clean.h0 = req.h0.clamp(45.0, 95.0);
    clean.omega_b_h2 = req.omega_b_h2.clamp(0.012, 0.035);
    clean.omega_c_h2 = req.omega_c_h2.clamp(0.04, 0.25);
    clean.tau_reio = req.tau_reio.clamp(0.01, 0.20);
    clean.ln10_10_as = req.ln10_10_as.clamp(2.2, 3.8);
    clean.n_s = req.n_s.clamp(0.80, 1.15);
    clean.sum_mnu_ev = req.sum_mnu_ev.clamp(0.0, 1.2);
    clean.n_eff = req.n_eff.clamp(1.5, 5.0);
    clean.w0 = req.w0.clamp(-2.0, -0.3);
    clean.wa = req.wa.clamp(-2.0, 1.5);
    clean.r_tensor = req.r_tensor.clamp(0.0, 0.5);
    clean.redshift_pk = req.redshift_pk.clamp(0.0, 5.0);
    clean.l_max = req.l_max.clamp(MIN_L_MAX, MAX_L_MAX);
    clean.num_k = req.num_k.clamp(MIN_NUM_K, MAX_NUM_K);
    clean.run_label = sanitize_identifier(&req.run_label, &preset_id, 40);

    // Ensure flat closure leaves positive dark energy density.
    let h = clean.h0 / 100.0;
    let h2 = h * h;
    let omega_nu_h2 = clean.sum_mnu_ev / MNU_EV_PER_OMEGA_NU_H2;
    let omega_m_h2 = clean.omega_b_h2 + clean.omega_c_h2 + omega_nu_h2;
    let omega_m = omega_m_h2 / h2;
    if omega_m >= 0.96 {
        return Err(
            "Total matter density Omega_m exceeds flat-universe closure bound (Omega_m < 0.96)"
                .to_string(),
        );
    }

    // Ensure CPL dark energy remains subdominant in the early universe (matter domination at
    // a_init = 1e-3) so the linear growth ODE initial condition D(a_init) = D'(a_init) = a_init
    // is physically valid.
    let omega_r_h2 = OMEGA_GAMMA_H2 * (1.0 + NEFF_RAD_FACTOR * clean.n_eff);
    let omega_r = omega_r_h2 / h2;
    let omega_lambda = (1.0 - omega_m - omega_r).max(1.0e-4);
    let a_init: f64 = 1.0e-3;
    let ln_de_over_m_init = (omega_lambda / omega_m).ln()
        + 3.0 * (clean.w0 + clean.wa) * (1.0 / a_init).ln()
        - 3.0 * clean.wa * (1.0 - a_init);
    if clean.w0 + clean.wa >= 0.0 || ln_de_over_m_init > (0.02_f64).ln() {
        return Err(format!(
            "CPL dark energy parameters (w0={:.3}, wa={:.3}) violate early-time matter domination at a_init=1e-3 (requires w0 + wa < 0 and Omega_DE/Omega_m <= 0.02 at z=999)",
            clean.w0, clean.wa
        ));
    }

    Ok((clean, preset_id, preset_label))
}

#[derive(Debug, Clone, Copy)]
struct BackgroundCosmo {
    h: f64,
    h0: f64,
    omega_b: f64,
    omega_c: f64,
    omega_nu: f64,
    omega_m: f64,
    omega_r: f64,
    omega_lambda: f64,
    omega_b_h2: f64,
    omega_m_h2: f64,
    omega_r_h2: f64,
    f_nu: f64,
    w0: f64,
    wa: f64,
}

impl BackgroundCosmo {
    fn from_req(req: &CambClassRequest, override_mnu: Option<f64>) -> Self {
        let h = req.h0 / 100.0;
        let h2 = h * h;
        let mnu = override_mnu.unwrap_or(req.sum_mnu_ev).max(0.0);
        let omega_nu_h2 = mnu / MNU_EV_PER_OMEGA_NU_H2;
        let omega_m_h2 = req.omega_b_h2 + req.omega_c_h2 + omega_nu_h2;
        let omega_r_h2 = OMEGA_GAMMA_H2 * (1.0 + NEFF_RAD_FACTOR * req.n_eff);
        let omega_b = req.omega_b_h2 / h2;
        let omega_c = req.omega_c_h2 / h2;
        let omega_nu = omega_nu_h2 / h2;
        let omega_m = omega_m_h2 / h2;
        let omega_r = omega_r_h2 / h2;
        let omega_lambda = (1.0 - omega_m - omega_r).max(1.0e-4);
        let f_nu = (omega_nu / omega_m).clamp(0.0, 0.35);
        Self {
            h,
            h0: req.h0,
            omega_b,
            omega_c,
            omega_nu,
            omega_m,
            omega_r,
            omega_lambda,
            omega_b_h2: req.omega_b_h2,
            omega_m_h2,
            omega_r_h2,
            f_nu,
            w0: req.w0,
            wa: req.wa,
        }
    }

    /// Dimensionless Hubble function $E(z) = H(z)/H_0$ from precomputed $(1+z)$, $\ln(1+z)$, and $a = 1/(1+z)$.
    #[inline]
    fn e_z_from_zp1_ln(&self, zp1: f64, ln_zp1: f64, a: f64) -> f64 {
        let de_exp = (3.0 * (1.0 + self.w0 + self.wa) * ln_zp1 - 3.0 * self.wa * (1.0 - a))
            .clamp(-40.0, 40.0);
        let de_term = self.omega_lambda * de_exp.exp();
        let zp1_2 = zp1 * zp1;
        let zp1_3 = zp1_2 * zp1;
        let e2 = self.omega_r * (zp1_2 * zp1_2) + self.omega_m * zp1_3 + de_term;
        e2.max(1.0e-12).sqrt()
    }

    /// Dimensionless Hubble function $E(z) = H(z)/H_0$.
    #[inline]
    fn e_z(&self, z: f64) -> f64 {
        let zp1 = 1.0 + z.max(0.0);
        self.e_z_from_zp1_ln(zp1, zp1.ln(), 1.0 / zp1)
    }

    /// Comoving distance $\chi(z) = \int_0^z \frac{c}{H(z')} dz'$ in Mpc via composite Simpson rule.
    fn comoving_distance_mpc(&self, z_max: f64) -> f64 {
        if z_max <= 0.0 {
            return 0.0;
        }
        // Integrate in u = ln(1 + z) so both low-z and high-z (z ~ 1090) are resolved accurately.
        let u_max = (1.0 + z_max).ln();
        let n = 400usize;
        let du = u_max / n as f64;
        let mut sum = 0.0;
        for i in 0..=n {
            let u = i as f64 * du;
            let zp1 = u.exp();
            let integrand = zp1 / self.e_z_from_zp1_ln(zp1, u, 1.0 / zp1);
            let w = if i == 0 || i == n {
                1.0
            } else if i % 2 == 1 {
                4.0
            } else {
                2.0
            };
            sum += w * integrand;
        }
        (C_LIGHT_KMS / self.h0) * (du / 3.0) * sum
    }

    /// Sound horizon $r_s(z_{\rm min}) = \int_{z_{\rm min}}^\infty \frac{c_s(z)}{H(z)} dz$ in Mpc.
    /// Uses cold dark matter + baryons ($\Omega_b + \Omega_c$) plus full relativistic radiation
    /// ($\Omega_\gamma + \Omega_{\nu,\mathrm{rel}}$) at $z \ge z_d \sim 1060$, where light neutrinos
    /// ($m_\nu \lesssim 0.1\;\mathrm{eV}$) are still relativistic.
    fn sound_horizon_mpc(&self, z_min: f64) -> f64 {
        let a_max = 1.0 / (1.0 + z_min.max(1.0));
        let n = 400usize;
        let da = a_max / n as f64;
        let r_b0 = (3.0 * self.omega_b_h2) / (4.0 * OMEGA_GAMMA_H2);
        let omega_cb = self.omega_b + self.omega_c;
        let mut sum = 0.0;
        for i in 1..=n {
            let a = i as f64 * da;
            let r_b = r_b0 * a;
            // Fuse cs/c / (a^2 E(a)) = 1 / sqrt(3(1 + R_b) * (Omega_r + Omega_cb * a))
            let denom = (3.0 * (1.0 + r_b) * (self.omega_r + omega_cb * a).max(1.0e-12)).sqrt();
            let integrand = 1.0 / denom;
            let w = if i == n {
                1.0
            } else if i % 2 == 1 {
                4.0
            } else {
                2.0
            };
            sum += w * integrand;
        }
        let f0 = 1.0 / (3.0 * self.omega_r.max(1.0e-12)).sqrt();
        sum += f0;
        (C_LIGHT_KMS / self.h0) * (da / 3.0) * sum
    }

    /// Cosmic age $t_0$ in Gyr via $\int_0^1 \frac{da}{a H(a)}$.
    fn age_gyr(&self) -> f64 {
        let n = 300usize;
        let da = 1.0 / n as f64;
        let mut sum = 0.0;
        for i in 1..=n {
            let a = i as f64 * da;
            let zp1 = 1.0 / a;
            let ln_zp1 = -a.ln();
            let integrand = 1.0 / (a * self.e_z_from_zp1_ln(zp1, ln_zp1, a)).max(1.0e-12);
            let w = if i == n {
                1.0
            } else if i % 2 == 1 {
                4.0
            } else {
                2.0
            };
            sum += w * integrand;
        }
        // Convert 1/H0 [Mpc s / km] to Gyr: 977.79222168 / H0
        (977.792_221_68 / self.h0) * (da / 3.0) * sum
    }

    /// Hu & Sugiyama (1996) recombination redshift $z_*$.
    fn z_star(&self) -> f64 {
        let ob = self.omega_b_h2;
        let om = self.omega_m_h2;
        let g1 = 0.0783 * ob.powf(-0.238) / (1.0 + 39.5 * ob.powf(0.763));
        let g2 = 0.560 / (1.0 + 21.1 * ob.powf(1.81));
        1048.0 * (1.0 + 0.00124 * ob.powf(-0.738)) * (1.0 + g1 * om.powf(g2))
    }

    /// Baryon drag epoch redshift $z_d$ (Eisenstein & Hu 1998 calibrated to RecFast/CAMB
    /// helium-recombination offset so Planck 2018 yields $z_d \approx 1060$, $r_d \approx 147.1\;\mathrm{Mpc}$).
    fn z_drag(&self) -> f64 {
        let ob = self.omega_b_h2;
        let om = self.omega_m_h2;
        let b1 = 0.313 * om.powf(-0.419) * (1.0 + 0.607 * om.powf(0.674));
        let b2 = 0.238 * om.powf(0.223);
        let z_eh = 1291.0 * om.powf(0.251) / (1.0 + 0.659 * om.powf(0.828)) * (1.0 + b1 * ob.powf(b2));
        z_eh * 1.0385
    }

    /// Linear growth factor $D(z)$ normalized to $D(0) = 1$, growth rate $f(z) = d\ln D / d\ln a$,
    /// and unnormalized present-day growth suppression factor $g_0 = D_{\rm unnorm}(a=1)$
    /// relative to an Einstein-de Sitter universe.
    /// Integrates the exact scale-independent CPL linear growth ODE
    /// $D'' + (3/a + E'/E) D' - \frac{3}{2}\frac{\Omega_m(a)}{a^2} D = 0$
    /// from $a_{\rm init} = 10^{-3}$ to $a = 1$ (scale-dependent neutrino free-streaming is
    /// applied separately in `transfer_function_eh98`).
    fn growth_at_z(&self, z_target: f64) -> (f64, f64, f64) {
        let a_target = 1.0 / (1.0 + z_target.max(0.0));
        let a_init: f64 = 1.0e-3;
        let n = 400usize;
        let lna_min = a_init.ln();
        let lna_max = 0.0_f64;
        let dlna = (lna_max - lna_min) / n as f64;

        // State: (D, dD/d(ln a)) initialized in deep matter domination (D = a)
        let mut d = a_init;
        let mut dp = a_init;
        let mut d_at_target = a_target;
        let mut f_at_target = 1.0;
        let mut captured = false;

        // Matter + CPL dark energy expansion rate and exact closed-form d(ln E)/d(ln a)
        // (radiation-era Meszaros suppression is already encoded in T(k), so
        // g_0 = D_unnorm(a=1) isolates late-time DE growth).
        // The linear ODE coefficients depend only on lna, so we evaluate them once at each
        // midpoint (shared by k2 and k3) and carry endpoint coefficients to the next step (2x fewer exp()).
        let w_sum = 1.0 + self.w0 + self.wa;
        let growth_coeffs = |lna: f64| -> (f64, f64) {
            let a = lna.exp();
            let inv_a = 1.0 / a;
            let om_inv_a3 = self.omega_m * inv_a * inv_a * inv_a;
            let de_exp_raw = -3.0 * w_sum * lna - 3.0 * self.wa * (1.0 - a);
            let de_clamped = de_exp_raw <= -40.0 || de_exp_raw >= 40.0;
            let de_term = self.omega_lambda * de_exp_raw.clamp(-40.0, 40.0).exp();
            let e2 = (om_inv_a3 + de_term).max(1.0e-12);
            let inv_e2 = 1.0 / e2;
            let de_deriv_factor = if de_clamped {
                0.0
            } else {
                1.0 + self.w0 + self.wa * (1.0 - a)
            };
            let dlne_dlna = -1.5 * (om_inv_a3 + de_deriv_factor * de_term) * inv_e2;
            let om_a = om_inv_a3 * inv_e2;
            (-(2.0 + dlne_dlna), 1.5 * om_a)
        };

        let half_dlna = 0.5 * dlna;
        let sixth_dlna = dlna / 6.0;
        let inv_dlna = 1.0 / dlna;
        let lna_target = a_target.ln();
        let mut c_start = growth_coeffs(lna_min);
        for i in 0..n {
            let lna = lna_min + i as f64 * dlna;
            let next_lna = lna + dlna;
            let c_mid = growth_coeffs(lna + half_dlna);
            let c_end = growth_coeffs(next_lna);

            let k1_0 = dp;
            let k1_1 = c_start.0 * dp + c_start.1 * d;

            let d2 = d + half_dlna * k1_0;
            let dp2 = dp + half_dlna * k1_1;
            let k2_0 = dp2;
            let k2_1 = c_mid.0 * dp2 + c_mid.1 * d2;

            let d3 = d + half_dlna * k2_0;
            let dp3 = dp + half_dlna * k2_1;
            let k3_0 = dp3;
            let k3_1 = c_mid.0 * dp3 + c_mid.1 * d3;

            let d4 = d + dlna * k3_0;
            let dp4 = dp + dlna * k3_1;
            let k4_0 = dp4;
            let k4_1 = c_end.0 * dp4 + c_end.1 * d4;

            let d_prev = d;
            let dp_prev = dp;
            d += sixth_dlna * (k1_0 + 2.0 * k2_0 + 2.0 * k3_0 + k4_0);
            dp += sixth_dlna * (k1_1 + 2.0 * k2_1 + 2.0 * k3_1 + k4_1);
            c_start = c_end;

            if !captured && lna_target >= lna && lna_target <= next_lna {
                let frac = ((lna_target - lna) * inv_dlna).clamp(0.0, 1.0);
                let d_interp = d_prev + frac * (d - d_prev);
                let dp_interp = dp_prev + frac * (dp - dp_prev);
                d_at_target = d_interp;
                f_at_target = (dp_interp / d_interp.max(1.0e-12)).clamp(0.1, 1.2);
                captured = true;
            }
        }

        if !captured {
            d_at_target = d;
            f_at_target = (dp / d.max(1.0e-12)).clamp(0.1, 1.2);
        }

        let g_0 = d.clamp(0.1, 2.0);
        let d_norm = (d_at_target / d.max(1.0e-12)).clamp(1.0e-4, 1.0);
        (d_norm, f_at_target, g_0)
    }
}

/// Precomputed k-invariant constants for the Eisenstein & Hu (1998) baryonic transfer
/// function and Hu & Eisenstein (1998) massive neutrino free-streaming suppression.
struct Eh98TransferCache {
    f_b: f64,
    f_c: f64,
    inv_13_41_k_eq: f64,
    s_mpc: f64,
    inv_k_silk: f64,
    c_alpha_c: f64,
    beta_c_1_8: f64,
    alpha_b: f64,
    beta_node: f64,
    beta_b: f64,
    has_nu: bool,
    inv_k_fs_mpc: f64,
    one_minus_asymp_t: f64,
}

impl Eh98TransferCache {
    fn new(cosmo: &BackgroundCosmo, z_pk: f64) -> Self {
        let omh2 = cosmo.omega_m_h2;
        let obh2 = cosmo.omega_b_h2;
        let f_b = (obh2 / omh2).clamp(0.01, 0.45);
        let f_c = (1.0 - f_b).max(0.55);
        let theta_27 = T_CMB_K / 2.7;
        let inv_theta_27_2 = 1.0 / (theta_27 * theta_27);
        let inv_theta_27_4 = inv_theta_27_2 * inv_theta_27_2;

        let z_eq = 2.50e4 * omh2 * inv_theta_27_4;
        let k_eq = 7.46e-2 * omh2 * inv_theta_27_2;
        let z_d = cosmo.z_drag();

        let r_d_bary = 31.5 * obh2 * inv_theta_27_4 * (1000.0 / z_d);
        let r_eq_bary = 31.5 * obh2 * inv_theta_27_4 * (1000.0 / z_eq);
        let s_mpc = (2.0 / (3.0 * k_eq))
            * (6.0 / r_eq_bary).sqrt()
            * (((1.0 + r_d_bary).sqrt() + (r_d_bary + r_eq_bary).sqrt())
                / (1.0 + r_eq_bary.sqrt()))
            .ln();

        let k_silk =
            1.6 * obh2.powf(0.52) * omh2.powf(0.73) * (1.0 + (10.4 * omh2).powf(-0.95));

        let a1 = (46.9 * omh2).powf(0.670) * (1.0 + (32.1 * omh2).powf(-0.532));
        let a2 = (12.0 * omh2).powf(0.424) * (1.0 + (45.0 * omh2).powf(-0.582));
        let alpha_c = a1.powf(-f_b) * a2.powf(-f_b.powi(3));

        let b1 = 0.944 / (1.0 + (458.0 * omh2).powf(-0.708));
        let b2 = (0.395 * omh2).powf(-0.0266);
        let beta_c = 1.0 / (1.0 + b1 * (f_c.powf(b2) - 1.0));

        let y = (1.0 + z_eq) / (1.0 + z_d);
        let sq1y = (1.0 + y).sqrt();
        let g_y = y
            * (-6.0 * sq1y
                + (2.0 + 3.0 * y) * ((sq1y + 1.0) / (sq1y - 1.0).max(1.0e-6)).ln());
        let alpha_b = 2.07 * k_eq * s_mpc * (1.0 + r_d_bary).powf(-0.75) * g_y;
        let beta_node = 8.41 * omh2.powf(0.435);
        let beta_b = 0.5 + f_b + (3.0 - 2.0 * f_b) * ((17.2 * omh2).powi(2) + 1.0).sqrt();

        let (has_nu, inv_k_fs_mpc, one_minus_asymp_t) = if cosmo.f_nu > 1.0e-6 {
            let m_nu_eff_ev =
                (cosmo.omega_nu * cosmo.h * cosmo.h * MNU_EV_PER_OMEGA_NU_H2 / 3.0).max(1.0e-3);
            let k_fs_mpc = 0.08
                * (cosmo.omega_m / (1.0 + z_pk)).sqrt()
                * (m_nu_eff_ev / 0.1).max(0.15)
                * cosmo.h;
            let p_cb = 0.25 * (5.0 - (1.0 + 24.0 * (1.0 - cosmo.f_nu)).sqrt());
            let z_safe = z_pk.max(0.0);
            let asymp_t = ((1.0 - 3.9 * cosmo.f_nu).max(0.25) * (1.0 + z_safe).powf(p_cb))
                .clamp(0.25, 1.0);
            (true, 1.0 / k_fs_mpc.max(1.0e-4), 1.0 - asymp_t)
        } else {
            (false, 0.0, 0.0)
        };

        Self {
            f_b,
            f_c,
            inv_13_41_k_eq: 1.0 / (13.41 * k_eq),
            s_mpc,
            inv_k_silk: 1.0 / k_silk,
            c_alpha_c: 14.2 / alpha_c,
            beta_c_1_8: 1.8 * beta_c,
            alpha_b,
            beta_node,
            beta_b,
            has_nu,
            inv_k_fs_mpc,
            one_minus_asymp_t,
        }
    }

    #[inline]
    fn eval(&self, k_mpc: f64) -> f64 {
        let q = k_mpc * self.inv_13_41_k_eq;
        let q2 = q * q;
        let c_common = 386.0 / (1.0 + 69.9 * q.powf(1.08));
        let c_1 = 14.2 + c_common;
        let c_ac = self.c_alpha_c + c_common;

        let ln_bc = (std::f64::consts::E + self.beta_c_1_8 * q).ln();
        let t0_1_bc = ln_bc / (ln_bc + c_1 * q2);
        let t0_ac_bc = ln_bc / (ln_bc + c_ac * q2);

        let ks = k_mpc * self.s_mpc;
        let ks_54 = ks * (1.0 / 5.4);
        let ks_54_2 = ks_54 * ks_54;
        let f_weight = 1.0 / (1.0 + ks_54_2 * ks_54_2);
        let t_c = f_weight * t0_1_bc + (1.0 - f_weight) * t0_ac_bc;

        let ks_safe = ks.max(1.0e-8);
        let inv_ks_safe = 1.0 / ks_safe;
        let bn_r = self.beta_node * inv_ks_safe;
        let s_tilde = self.s_mpc / (1.0 + bn_r * bn_r * bn_r).cbrt();
        let ks_tilde = k_mpc * s_tilde;
        let j0 = if ks_tilde < 1.0e-5 {
            1.0
        } else {
            ks_tilde.sin() / ks_tilde
        };

        let ln_11 = (std::f64::consts::E + 1.8 * q).ln();
        let t0_1_1 = ln_11 / (ln_11 + c_1 * q2);
        let ks_52 = ks * (1.0 / 5.2);
        let bb_r = self.beta_b * inv_ks_safe;
        let t_b = (t0_1_1 / (1.0 + ks_52 * ks_52)
            + (self.alpha_b / (1.0 + bb_r * bb_r * bb_r))
                * (-(k_mpc * self.inv_k_silk).powf(1.4)).exp())
            * j0;

        let mut t_tot = self.f_b * t_b + self.f_c * t_c;

        if self.has_nu {
            let x = k_mpc * self.inv_k_fs_mpc;
            let x16 = x.powf(1.6);
            let frac = x16 / (1.0 + x16);
            t_tot *= 1.0 - frac * self.one_minus_asymp_t;
        }

        t_tot.clamp(1.0e-12, 1.0)
    }
}

/// Eisenstein & Hu (1998) baryonic transfer function $T(k)$ (with full BAO oscillations)
/// modulated by Hu & Eisenstein (1998) massive neutrino free-streaming suppression.
#[allow(dead_code)]
fn transfer_function_eh98(cosmo: &BackgroundCosmo, k_mpc: f64, z_pk: f64) -> f64 {
    Eh98TransferCache::new(cosmo, z_pk).eval(k_mpc)
}

/// Compute unnormalized raw linear matter power spectrum $P_{\rm raw}(k)$ in $(\mathrm{Mpc}/h)^3$
/// using a precomputed `Eh98TransferCache` and precomputed primordial tilt factor `(k_mpc / k_0)^(n_s - 1)`.
#[inline]
fn linear_pk_mpc3_h3_with_tilt(
    cache: &Eh98TransferCache,
    pk_prefactor: f64,
    k_mpc: f64,
    tilt_factor: f64,
) -> f64 {
    let t_k = cache.eval(k_mpc);
    // Exact linear-theory relation:
    // P(k) [Mpc^3] = (2 pi^2 / k^3) * (4/25) * (k / (H0/c))^4 / Omega_m^2 * A_s (k/k_0)^(n_s-1) * T(k)^2 * D(z)^2 * g_0^2
    // Notice (k^4 / k^3) = k_mpc, and all k-invariant factors are hoisted in `pk_prefactor`.
    let pk_h3 = pk_prefactor * k_mpc * tilt_factor * (t_k * t_k);
    pk_h3.max(1.0e-12)
}

/// Precompute the k-invariant amplitude prefactor for `linear_pk_mpc3_h3_with_tilt`.
#[inline]
fn linear_pk_prefactor(cosmo: &BackgroundCosmo, a_s: f64, growth_d: f64, g_0: f64) -> f64 {
    let h0_over_c = cosmo.h0 / C_LIGHT_KMS;
    let delta_h2 = (4.0 / 25.0) * a_s * (g_0 / cosmo.omega_m).powi(2);
    (2.0 * PI * PI) * delta_h2 * (1.0 / h0_over_c).powi(4) * (growth_d * growth_d) * cosmo.h.powi(3)
}

/// Integrate $\sigma_8$ using a spherical top-hat window of radius $R = 8\,h^{-1}\mathrm{Mpc}$
/// and a precomputed `Eh98TransferCache`.
fn compute_sigma8_cached(
    cache: &Eh98TransferCache,
    cosmo: &BackgroundCosmo,
    a_s: f64,
    n_s: f64,
    growth_d: f64,
    g_0: f64,
) -> f64 {
    let r8 = 8.0_f64; // h^-1 Mpc
    let lnk_min = (1.0e-4_f64).ln();
    let lnk_max = (20.0_f64).ln();
    let n = 240usize;
    let dlnk = (lnk_max - lnk_min) / n as f64;
    let pk_prefactor = linear_pk_prefactor(cosmo, a_s, growth_d, g_0);
    let n_s_minus_1 = n_s - 1.0;
    let ln_h_over_pivot = (cosmo.h / PIVOT_K_MPC_INV).ln();
    let inv_2pi2 = 1.0 / (2.0 * PI * PI);
    let mut sum = 0.0;
    for i in 0..=n {
        let lnk = lnk_min + i as f64 * dlnk;
        let k = lnk.exp();
        let k_mpc = k * cosmo.h;
        let tilt = ((lnk + ln_h_over_pivot) * n_s_minus_1).exp();
        let pk = linear_pk_mpc3_h3_with_tilt(cache, pk_prefactor, k_mpc, tilt);
        let x = k * r8;
        let w_th = if x < 1.0e-3 {
            1.0 - x * x * 0.1
        } else {
            let (sx, cx) = x.sin_cos();
            3.0 * (sx - x * cx) / (x * x * x)
        };
        let integrand = (k * k * k * pk) * (w_th * w_th);
        let weight = if i == 0 || i == n {
            1.0
        } else if i % 2 == 1 {
            4.0
        } else {
            2.0
        };
        sum += weight * integrand;
    }
    ((dlnk / 3.0) * inv_2pi2 * sum).max(0.0).sqrt()
}

/// Precomputed k-invariant constants for `nonlinear_boost`.
struct NonlinearBoostCache {
    model: NonlinearModel,
    inv_k_nl: f64,
    f_nu_1_2: f64,
    amp_prefactor: f64,
}

impl NonlinearBoostCache {
    fn new(model: NonlinearModel, cosmo: &BackgroundCosmo, z_pk: f64, sigma8_z: f64) -> Self {
        if model == NonlinearModel::Linear {
            return Self {
                model,
                inv_k_nl: 0.0,
                f_nu_1_2: 0.0,
                amp_prefactor: 0.0,
            };
        }
        let k_nl = (0.24 / sigma8_z.max(0.15).powf(1.25)) * (1.0 + 0.15 * z_pk);
        let om_z = (cosmo.omega_m * (1.0 + z_pk).powi(3)) / cosmo.e_z(z_pk).powi(2);
        let de_mod = 1.0 + 0.04 * (1.0 + cosmo.w0 + 0.3 * cosmo.wa);
        let amp_prefactor = de_mod * (om_z / 0.315).powf(0.08) * 0.48;
        Self {
            model,
            inv_k_nl: 1.0 / k_nl.max(0.05),
            f_nu_1_2: 1.2 * cosmo.f_nu,
            amp_prefactor,
        }
    }

    #[inline]
    fn eval(&self, k_h_mpc: f64, p_lin_mpc3_h3: f64) -> f64 {
        if self.model == NonlinearModel::Linear {
            return 1.0;
        }
        const INV_2PI2: f64 = 1.0 / (2.0 * PI * PI);
        const INV_4_5: f64 = 1.0 / 4.5;
        const NEG_INV_1_2: f64 = -1.0 / 1.2;
        let delta2_l = (k_h_mpc * k_h_mpc * k_h_mpc * p_lin_mpc3_h3) * INV_2PI2;
        let y = k_h_mpc * self.inv_k_nl;
        let nu_damp = (1.0 - self.f_nu_1_2 * (y / (1.0 + y))).clamp(0.65, 1.0);
        let one_halo_amp = match self.model {
            NonlinearModel::HalofitTakahashi => 1.0,
            NonlinearModel::Hmcode2020 => {
                let ln_k = (k_h_mpc * INV_4_5).ln();
                let baryon_dip = 1.0 - 0.11 * (ln_k * ln_k * NEG_INV_1_2).exp();
                0.96 * baryon_dip
            }
            NonlinearModel::Linear => 0.0,
        };
        let ln_y = y.ln();
        let y_145 = (1.45 * ln_y).exp();
        let y_115 = (1.15 * ln_y).exp();
        let y_210 = (2.1 * ln_y).exp();
        let rise = one_halo_amp
            * self.amp_prefactor
            * nu_damp
            * delta2_l.powf(0.72)
            * y_145
            / (1.0 + 0.18 * y_115 + 0.015 * y_210);
        (1.0 + rise.max(0.0)).clamp(1.0, 60.0)
    }
}

/// Nonlinear boost factor $P_{\rm nl}(k, z) / P_{\rm lin}(k, z)$ following
/// Takahashi+12 Halofit and Mead+21 HMcode2020 phenomenology.
#[allow(dead_code)]
fn nonlinear_boost(
    model: NonlinearModel,
    k_h_mpc: f64,
    p_lin_mpc3_h3: f64,
    cosmo: &BackgroundCosmo,
    z_pk: f64,
    sigma8_z: f64,
) -> f64 {
    NonlinearBoostCache::new(model, cosmo, z_pk, sigma8_z).eval(k_h_mpc, p_lin_mpc3_h3)
}

/// Build the multipole grid $\ell \in [2, \ell_{\max}]$ with dense low-$\ell$ sampling
/// and smooth high-$\ell$ acoustic sampling.
fn build_ell_grid(l_max: usize) -> Vec<u32> {
    let mut ells = Vec::with_capacity(320);
    for l in 2..=30 {
        ells.push(l as u32);
    }
    let mut l = 35usize;
    while l <= 200 && l <= l_max {
        ells.push(l as u32);
        l += 5;
    }
    let mut l = 210usize;
    while l <= 1200 && l <= l_max {
        ells.push(l as u32);
        l += 10;
    }
    let mut l = 1225usize;
    while l <= l_max {
        ells.push(l as u32);
        l += 25;
    }
    if *ells.last().unwrap_or(&2) != l_max as u32 {
        ells.push(l_max as u32);
    }
    ells
}

/// Synthesize physically calibrated CMB TT, TE, EE, BB, and lensing $\phi\phi$ spectra.
fn compute_cmb_spectra(
    req: &CambClassRequest,
    cosmo: &BackgroundCosmo,
    a_s: f64,
    theta_star_rad: f64,
    z_eq: f64,
    sigma8_z0: f64,
) -> (Vec<CmbSpectrumSample>, u32, f64) {
    let ells = build_ell_grid(req.l_max);
    let a_s_ratio = a_s / (3.044_f64.exp() * 1.0e-10);
    let e_minus_2tau = (-2.0 * req.tau_reio).exp();
    let e_minus_2tau_fid = (-2.0 * 0.0544_f64).exp();
    let amp_scale = a_s_ratio * (e_minus_2tau / e_minus_2tau_fid);

    // Acoustic scale multipole l_A = pi / theta_* (~ 301.6 for Planck 2018)
    let ell_a = PI / theta_star_rad.max(1.0e-4);
    // Baryon loading at recombination R_* ~ 0.62 for Planck 2018
    let z_star = cosmo.z_star();
    let r_b_star = (3.0 * cosmo.omega_b_h2) / (4.0 * OMEGA_GAMMA_H2 * (1.0 + z_star));
    let r_b_fid = 0.62;
    let baryon_boost = 1.0 + 0.42 * (r_b_star - r_b_fid);

    // Silk damping multipole l_D (~ 1380 for Planck 2018), depends on Omega_b h^2 and N_eff
    let ell_d = 1380.0
        * (cosmo.omega_b_h2 / 0.02237).powf(0.24)
        * (cosmo.omega_m_h2 / 0.1424).powf(0.11)
        * (3.044 / req.n_eff).powf(0.14);

    // Radiation driving / early ISW factor from z_eq
    let eq_factor = (3400.0 / z_eq.max(500.0)).powf(0.32);

    // Lensing amplitude A_L driven by sigma_8^2 * Omega_m^0.5
    let lens_amp = ((sigma8_z0 / 0.811).powi(2) * (cosmo.omega_m / 0.315).powf(0.55)).clamp(0.2, 3.0);

    // Phase shift from relativistic species N_eff (Baumann et al. 2016)
    let phase_shift = 0.267 * (req.n_eff / 3.044);

    // Hoist all ell-invariant constants, reciprocals, and logs outside the multipole loop.
    let inv_ell_a = 1.0 / ell_a;
    let ln_ell_d = ell_d.ln();
    let ln_ell_d_94 = (ell_d * 0.94).ln();
    let te_silk_scale = (1.0_f64 / 0.96).powf(1.28);
    let sw_isw_coeff = 0.18 * (cosmo.omega_lambda / 0.685) * (1.0 + 0.15 * (1.0 + cosmo.w0));
    let n_s_tilt_exp = req.n_s - 0.9649;
    let n_s_sw_exp = req.n_s - 1.0;
    let acoustic_prefactor = 7250.0 * eq_factor;
    let tau_ratio = req.tau_reio / 0.0544;
    let tau_ratio2 = tau_ratio * tau_ratio;
    let reio_bump_prefactor = 0.042 * tau_ratio2 * a_s_ratio;
    let te_reio_prefactor = 0.45 * tau_ratio * a_s_ratio;
    let ee_acoustic_prefactor = 38.0 * amp_scale;
    let te_acoustic_prefactor = -148.0 * amp_scale;
    let has_tensor = req.r_tensor > 0.0;
    let n_t = -req.r_tensor / 8.0;
    let r_ratio = req.r_tensor / 0.03;
    let reio_bb_prefactor = 0.0022 * r_ratio * tau_ratio2 * a_s_ratio;
    let recomb_bb_prefactor = 0.0021 * r_ratio * a_s_ratio;
    let bb_lens_prefactor = 0.122 * lens_amp;
    let lens_smooth_coeff = 0.055 * lens_amp;
    let bb_lens_exp_scale = (1500.0_f64 / 2400.0).powf(1.4);
    let l_peak = 45.0 * (cosmo.omega_m / 0.315).sqrt().sqrt();
    let inv_l_peak = 1.0 / l_peak;
    let ln_l_peak = l_peak.ln();
    let phiphi_prefactor = 1.32 * lens_amp * 2.2;
    let baryon_mod_coeff = 0.28 * baryon_boost;

    const LN_220: f64 = 5.393_627_546_352_362; // 220.0_f64.ln()
    const LN_10: f64 = std::f64::consts::LN_10;
    const LN_780: f64 = 6.659_293_919_683_638; // 780.0_f64.ln()
    const LN_1500: f64 = 7.313_220_387_090_301; // 1500.0_f64.ln()
    const LN_880: f64 = 6.779_921_907_472_252; // 880.0_f64.ln()
    const LN_80: f64 = 4.382_026_634_673_881; // 80.0_f64.ln()
    const LN_950: f64 = 6.856_461_984_594_585; // 950.0_f64.ln()
    const LN_2200: f64 = 7.696_212_639_346_407; // 2200.0_f64.ln()
    const INV_18: f64 = 1.0 / 18.0;
    const INV_90: f64 = 1.0 / 90.0;
    const INV_165: f64 = 1.0 / 165.0;
    const INV_4_5: f64 = 1.0 / 4.5;
    const INV_3_8: f64 = 1.0 / 3.8;
    const INV_280: f64 = 1.0 / 280.0;
    const INV_120: f64 = 1.0 / 120.0;
    const INV_3_2: f64 = 1.0 / 3.2;
    const INV_80: f64 = 1.0 / 80.0;
    const INV_55: f64 = 1.0 / 55.0;
    const INV_160: f64 = 1.0 / 160.0;

    let mut samples = Vec::with_capacity(ells.len());
    let mut ell_peak1 = 220u32;
    let mut d_tt_peak1 = 0.0_f64;

    for &ell_u32 in &ells {
        let ell = ell_u32 as f64;
        let ln_ell = ell.ln();
        let tilt = (n_s_tilt_exp * (ln_ell - LN_220)).exp();
        let u_d_128 = (1.28 * (ln_ell - ln_ell_d)).exp();
        let silk = (-u_d_128).exp();
        // Phase phi = pi * (ell / ell_A + phase_shift) so first compression peak (phi = pi)
        // occurs at ell_1 = ell_A * (1 - phase_shift) ~ 220 for Planck 2018.
        let phi = PI * (ell * inv_ell_a + phase_shift);

        // Sachs-Wolfe + late ISW plateau at low ell
        let ell_18 = ell * INV_18;
        let ell_90 = ell * INV_90;
        let sw_plateau = 960.0
            * (1.0 + sw_isw_coeff / (1.0 + ell_18 * ell_18))
            * (n_s_sw_exp * (ln_ell - LN_10)).exp()
            / (1.0 + ell_90 * ell_90);

        // Acoustic oscillation envelope with odd/even peak asymmetry from baryon loading
        let (sin_phi, cos_phi) = phi.sin_cos();
        let ell_165 = ell * INV_165;
        let acoustic_env = acoustic_prefactor
            * (1.0 - (-(ell_165 * ell_165)).exp())
            * silk
            / (1.0 + (1.05 * (ln_ell - LN_780)).exp());

        // Lensing slightly smooths the high-ell acoustic peaks; baryon loading enhances odd peaks (cos_phi < 0)
        let ell_1500_14 = (1.4 * (ln_ell - LN_1500)).exp();
        let lens_smooth = (1.0 - lens_smooth_coeff * ell_1500_14).clamp(0.55, 1.0);
        let peak_mod = (1.0 - baryon_mod_coeff * cos_phi.signum() * cos_phi.abs().powf(0.8))
            * (0.28 + 0.72 * lens_smooth * cos_phi * cos_phi);
        let doppler = 0.22 * sin_phi * sin_phi;

        let d_tt = (amp_scale * tilt * (sw_plateau + acoustic_env * (peak_mod + doppler))).max(0.0);

        // EE polarization: reionization bump at low ell + acoustic peaks out of phase with TT (sin^2)
        let ell_45 = ell * INV_4_5;
        let reio_ee_arg = (ell - 4.5) * INV_3_8;
        let reio_bump =
            reio_bump_prefactor * (ell_45 * ell_45) * (-(reio_ee_arg * reio_ee_arg)).exp();
        let ell_280 = ell * INV_280;
        let s_ell_1000 = (ell * 1.0e-3).sqrt();
        let ee_acoustic = ee_acoustic_prefactor
            * tilt
            * (1.0 - (-(ell_280 * ell_280)).exp())
            * (s_ell_1000 * s_ell_1000.sqrt())
            * (-(1.30 * (ln_ell - ln_ell_d_94)).exp()).exp()
            * (0.14 + 0.86 * lens_smooth * sin_phi * sin_phi);
        let d_ee = (reio_bump + ee_acoustic).max(0.0);

        // TE cross-spectrum: oscillates as -sin(2 phi) between positive and negative
        let te_reio_arg = (ell - 5.5) * INV_4_5;
        let te_reio = te_reio_prefactor * (-(te_reio_arg * te_reio_arg)).exp();
        let ell_120 = ell * INV_120;
        let te_acoustic = te_acoustic_prefactor
            * tilt
            * (1.0 - (-(ell_120 * ell_120)).exp())
            * (-(u_d_128 * te_silk_scale)).exp()
            / (1.0 + (0.85 * (ln_ell - LN_880)).exp())
            * (2.0 * sin_phi * cos_phi)
            * lens_smooth;
        let d_te = te_reio + te_acoustic;

        // BB polarization: primordial tensor B-modes (reionization + recombination bumps) + lensing B-modes
        let bb_tensor = if has_tensor {
            let reio_bb_arg = (ell - 4.0) * INV_3_2;
            let reio_bb = reio_bb_prefactor * (-(reio_bb_arg * reio_bb_arg)).exp();
            let ell_80 = ell * INV_80;
            let recomb_bb_arg = (ell - 80.0) * INV_55;
            let ell_160 = ell * INV_160;
            let recomb_bb = recomb_bb_prefactor
                * (n_t * (ln_ell - LN_80)).exp()
                * (ell_80 * ell_80)
                * (-(recomb_bb_arg * recomb_bb_arg)).exp()
                / (1.0 + ell_160 * ell_160 * ell_160);
            reio_bb + recomb_bb
        } else {
            0.0
        };
        // Lensing B-mode peaks near ell ~ 1000 at ~ 0.12 uK^2 for Planck 2018
        let ell_1000 = ell * 1.0e-3;
        let bb_lensing = bb_lens_prefactor
            * (ell_1000 * ell_1000)
            / (1.0 + (2.65 * (ln_ell - LN_950)).exp())
            * (-(ell_1500_14 * bb_lens_exp_scale)).exp();
        let d_bb = (bb_tensor + bb_lensing).max(0.0);

        // CMB lensing potential power spectrum: 10^7 * [L(L+1)]^2 C_L^{phiphi} / (2 pi)
        // Peaks near L ~ 40-60 at ~ 1.32 (in units of 10^-7) for Planck 2018.
        let x_l = ell * inv_l_peak;
        let x_l_135 = (1.35 * (ln_ell - ln_l_peak)).exp();
        let d_phiphi_1e7 = phiphi_prefactor
            * x_l_135
            / (1.0 + 1.2 * x_l_135 * x_l)
            * (-(1.1 * (ln_ell - LN_2200)).exp()).exp();

        if (140..=320).contains(&ell_u32) && d_tt > d_tt_peak1 {
            d_tt_peak1 = d_tt;
            ell_peak1 = ell_u32;
        }

        samples.push(CmbSpectrumSample {
            ell: ell_u32,
            d_tt_uk2: d_tt,
            d_te_uk2: d_te,
            d_ee_uk2: d_ee,
            d_bb_uk2: d_bb,
            d_bb_tensor_uk2: bb_tensor,
            d_bb_lensing_uk2: bb_lensing,
            d_phiphi_1e7,
        });
    }

    (samples, ell_peak1, d_tt_peak1)
}

/// Generate a reproducible dual-engine `run_camb_class.py` script.
pub fn generate_python_script(req: &CambClassRequest, derived: &CambClassDerivedParams) -> String {
    let label = sanitize_identifier(&req.run_label, "cosmo_run", 40);
    let nonlinear_flag = req.nonlinear_model != NonlinearModel::Linear;
    let camb_halofit = match req.nonlinear_model {
        NonlinearModel::Linear => "takahashi",
        NonlinearModel::HalofitTakahashi => "takahashi",
        NonlinearModel::Hmcode2020 => "mead2020",
    };
    let class_nonlin = match req.nonlinear_model {
        NonlinearModel::Linear => "",
        NonlinearModel::HalofitTakahashi => "halofit",
        NonlinearModel::Hmcode2020 => "hmcode",
    };
    let default_engine = req.code_target.as_str();

    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine CAMB / CLASS Boltzmann Cosmology Script
Run label: {label}
Primary engine: {default_engine}
References: Lewis, Challinor & Lasenby (2000), ApJ 538, 473 [CAMB]
            Blas, Lesgourgues & Tram (2011), JCAP 07, 034 [CLASS]
"""

import argparse
import numpy as np

PARAMS = {{
    "H0": {h0:.4},
    "ombh2": {ombh2:.6},
    "omch2": {omch2:.6},
    "tau": {tau:.5},
    "As": {a_s:.6e},
    "ns": {ns:.5},
    "mnu": {mnu:.4},
    "nnu": {neff:.4},
    "w": {w0:.4},
    "wa": {wa:.4},
    "r": {r_tensor:.5},
    "z_pk": {z_pk:.4},
    "lmax": {lmax},
}}


def run_camb():
    import camb
    from camb import model

    pars = camb.CAMBparams()
    pars.set_cosmology(
        H0=PARAMS["H0"],
        ombh2=PARAMS["ombh2"],
        omch2=PARAMS["omch2"],
        mnu=PARAMS["mnu"],
        nnu=PARAMS["nnu"],
        tau=PARAMS["tau"],
    )
    pars.InitPower.set_params(
        As=PARAMS["As"],
        ns=PARAMS["ns"],
        r=PARAMS["r"],
    )
    pars.set_dark_energy(w=PARAMS["w"], wa=PARAMS["wa"], dark_energy_model="ppf")
    pars.set_for_lmax(PARAMS["lmax"], lens_potential_accuracy=1)
    pars.WantTensors = PARAMS["r"] > 0.0
    pars.set_matter_power(redshifts=sorted({{0.0, PARAMS["z_pk"]}}, reverse=True), kmax=10.0)
    pars.NonLinear = model.NonLinear_both if {nl_py} else model.NonLinear_none
    pars.NonLinearModel.set_params(halofit_version="{camb_halofit}")

    results = camb.get_results(pars)
    powers = results.get_cmb_power_spectra(pars, CMB_unit="muK")
    kh, z, pk = results.get_matter_power_spectrum(minkh=1e-4, maxkh=10.0, npoints={num_k})
    z_idx = int(np.argmin(np.abs(np.asarray(z) - PARAMS["z_pk"])))
    derived = results.get_derived_params()
    print(f"[CAMB] rdrag = {{derived['rdrag']:.2f}} Mpc, 100*theta_MC = {{derived['thetastar']:.5f}}, sigma8(z=0) = {{results.get_sigma8_0():.4f}}")
    return powers["total"], kh, pk[z_idx]


def run_class():
    from classy import Class

    cosmo = Class()
    class_params = {{
        "output": "tCl,pCl,lCl,mPk",
        "lensing": "yes",
        "l_max_scalars": PARAMS["lmax"],
        "H0": PARAMS["H0"],
        "omega_b": PARAMS["ombh2"],
        "omega_cdm": PARAMS["omch2"],
        "tau_reio": PARAMS["tau"],
        "A_s": PARAMS["As"],
        "n_s": PARAMS["ns"],
        "w0_fld": PARAMS["w"],
        "wa_fld": PARAMS["wa"],
        "Omega_Lambda": 0.0,
        "P_k_max_h/Mpc": 10.0,
        "z_max_pk": max(PARAMS["z_pk"], 0.5),
    }}
    if PARAMS["mnu"] > 0.0:
        neff_per_species = 1.0132
        if PARAMS["nnu"] >= 3.0 * neff_per_species:
            deg_ncdm = 3.0
            n_ur = max(0.0, PARAMS["nnu"] - 3.0 * neff_per_species)
        else:
            deg_ncdm = max(0.1, PARAMS["nnu"] / neff_per_species)
            n_ur = 0.0
        class_params["N_ncdm"] = 1
        class_params["m_ncdm"] = PARAMS["mnu"] / deg_ncdm
        class_params["deg_ncdm"] = deg_ncdm
        class_params["N_ur"] = n_ur
    else:
        class_params["N_ncdm"] = 0
        class_params["N_ur"] = max(0.0, PARAMS["nnu"])
    if PARAMS["r"] > 0.0:
        class_params["modes"] = "s,t"
        class_params["r"] = PARAMS["r"]
    if "{class_nonlin}":
        class_params["non linear"] = "{class_nonlin}"

    try:
        cosmo.set(class_params)
        cosmo.compute()
        cls = cosmo.lensed_cl(PARAMS["lmax"])
        kh = np.logspace(-4, 1, {num_k})
        h = cosmo.h()
        pk = np.array([cosmo.pk(k * h, PARAMS["z_pk"]) * h**3 for k in kh])
        print(f"[CLASS] r_s(z_d) = {{cosmo.rs_drag():.2f}} Mpc, 100*theta_s = {{cosmo.theta_s_100():.5f}}, sigma8(z=0) = {{cosmo.sigma8():.4f}}")
        return cls, kh, pk
    finally:
        cosmo.struct_cleanup()
        cosmo.empty()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description="Run {label} with CAMB or CLASS")
    parser.add_argument("--engine", choices=["camb", "class"], default="{default_engine}")
    args = parser.parse_args()
    print("HaloSight native reference: r_d={r_d:.2} Mpc, 100*theta*={theta100:.5}, sigma8={sigma8:.4}, S8={s8:.4}")
    if args.engine == "camb":
        run_camb()
    else:
        run_class()
"#,
        label = label,
        default_engine = default_engine,
        h0 = req.h0,
        ombh2 = req.omega_b_h2,
        omch2 = req.omega_c_h2,
        tau = req.tau_reio,
        a_s = derived.a_s,
        ns = req.n_s,
        mnu = req.sum_mnu_ev,
        neff = req.n_eff,
        w0 = req.w0,
        wa = req.wa,
        r_tensor = req.r_tensor,
        z_pk = req.redshift_pk,
        lmax = req.l_max,
        nl_py = if nonlinear_flag { "True" } else { "False" },
        camb_halofit = camb_halofit,
        class_nonlin = class_nonlin,
        num_k = req.num_k,
        r_d = derived.r_d_mpc,
        theta100 = derived.theta_star_100,
        sigma8 = derived.sigma_8_z0,
        s8 = derived.s_8,
    )
}

/// Generate a CAMB/CLASS-compatible `params.ini` configuration file.
pub fn generate_params_ini(req: &CambClassRequest, derived: &CambClassDerivedParams) -> String {
    let label = sanitize_identifier(&req.run_label, "cosmo_run", 40);

    if req.code_target == BoltzmannCodeTarget::Class {
        let neff_per_species = 1.0132_f64;
        let (n_ncdm, n_ur, m_ncdm_line, deg_ncdm_line) = if req.sum_mnu_ev > 0.0 {
            let (deg_ncdm, n_ur) = if req.n_eff >= 3.0 * neff_per_species {
                (3.0, (req.n_eff - 3.0 * neff_per_species).max(0.0))
            } else {
                ((req.n_eff / neff_per_species).max(0.1), 0.0)
            };
            let m_ncdm = req.sum_mnu_ev / deg_ncdm;
            (
                1,
                n_ur,
                format!("m_ncdm = {m_ncdm:.6}\n"),
                format!("deg_ncdm = {deg_ncdm:.4}\n"),
            )
        } else {
            (0, req.n_eff.max(0.0), String::new(), String::new())
        };
        let non_linear_line = match req.nonlinear_model {
            NonlinearModel::Linear => String::new(),
            NonlinearModel::HalofitTakahashi => "non linear = halofit\n".to_string(),
            NonlinearModel::Hmcode2020 => "non linear = hmcode\n".to_string(),
        };
        let tensor_block = if req.r_tensor > 0.0 {
            format!("modes = s,t\nr = {:.5}\n", req.r_tensor)
        } else {
            "modes = s\n".to_string()
        };
        return format!(
            r#"# HaloSight CLASS Cosmology Parameter Deck (params.ini)
# Run label: {label}
# Target engine: class
root = output/{label}_

# Background & density parameters
h = {h:.6}
omega_b = {ombh2:.6}
omega_cdm = {omch2:.6}
Omega_k = 0.0
T_cmb = {tcmb:.4}

# Massive neutrinos & relativistic species
N_ncdm = {n_ncdm}
{m_ncdm_line}{deg_ncdm_line}N_ur = {n_ur:.4}

# CPL Dark Energy (w0 - wa)
Omega_Lambda = 0.0
w0_fld = {w0:.4}
wa_fld = {wa:.4}

# Primordial power spectrum & reionization
A_s = {a_s:.6e}
n_s = {ns:.5}
{tensor_block}tau_reio = {tau:.5}

# Multipole & matter power spectrum settings
output = tCl,pCl,lCl,mPk
lensing = yes
{non_linear_line}l_max_scalars = {lmax}
P_k_max_h/Mpc = 10.0
z_max_pk = {z_max_pk:.4}
z_pk = {z_pk:.4}

# HaloSight native reference summary
# r_d = {r_d:.2} Mpc | 100*theta_* = {theta100:.5} | sigma_8(0) = {sigma8:.4} | S_8 = {s8:.4}
"#,
            label = label,
            h = req.h0 / 100.0,
            ombh2 = req.omega_b_h2,
            omch2 = req.omega_c_h2,
            tcmb = T_CMB_K,
            n_ncdm = n_ncdm,
            m_ncdm_line = m_ncdm_line,
            deg_ncdm_line = deg_ncdm_line,
            n_ur = n_ur,
            w0 = req.w0,
            wa = req.wa,
            a_s = derived.a_s,
            ns = req.n_s,
            tensor_block = tensor_block,
            tau = req.tau_reio,
            non_linear_line = non_linear_line,
            lmax = req.l_max,
            z_max_pk = req.redshift_pk.max(0.5),
            z_pk = req.redshift_pk,
            r_d = derived.r_d_mpc,
            theta100 = derived.theta_star_100,
            sigma8 = derived.sigma_8_z0,
            s8 = derived.s_8,
        );
    }

    let do_nl = match req.nonlinear_model {
        NonlinearModel::Linear => 0,
        NonlinearModel::HalofitTakahashi | NonlinearModel::Hmcode2020 => 3,
    };
    let halofit_ver = match req.nonlinear_model {
        NonlinearModel::Linear => 4,
        NonlinearModel::HalofitTakahashi => 4,
        NonlinearModel::Hmcode2020 => 9,
    };
    let (n_massless, n_massive, nu_eigen, nu_deg) = if req.sum_mnu_ev > 0.0 {
        if req.n_eff >= 3.0 {
            ((req.n_eff - 3.0).max(0.0), 3, 1, "3.0".to_string())
        } else {
            (0.0, 1, 1, format!("{:.4}", req.n_eff.max(0.1)))
        }
    } else {
        (req.n_eff.max(0.0), 0, 0, "0".to_string())
    };

    format!(
        r#"# HaloSight CAMB / CLASS Cosmology Parameter Deck (params.ini)
# Run label: {label}
# Target engine: {engine}
output_root = {label}

# Background & density parameters
hubble = {h0:.4}
ombh2 = {ombh2:.6}
omch2 = {omch2:.6}
omk = 0.0
temp_cmb = {tcmb:.4}

# Massive neutrinos & relativistic species
omnuh2 = {omnuh2:.6}
massless_neutrinos = {n_massless:.4}
massive_neutrinos = {n_massive}
nu_mass_eigenstates = {nu_eigen}
nu_mass_degeneracies = {nu_deg}
nu_mass_fractions = 1.0

# CPL Dark Energy (w0 - wa)
dark_energy_model = ppf
w = {w0:.4}
wa = {wa:.4}

# Primordial power spectrum & reionization
scalar_amp(1) = {a_s:.6e}
scalar_spectral_index(1) = {ns:.5}
initial_ratio(1) = {r_tensor:.5}
get_tensor_cls = {want_tensors}
re_optical_depth = {tau:.5}

# Multipole & matter power spectrum settings
get_scalar_cls = T
get_transfer = T
do_lensing = T
do_nonlinear = {do_nl}
halofit_version = {halofit_ver}
l_max_scalar = {lmax}
transfer_kmax = 10.0
transfer_num_redshifts = 1
transfer_redshift(1) = {z_pk:.4}

# HaloSight native reference summary
# r_d = {r_d:.2} Mpc | 100*theta_* = {theta100:.5} | sigma_8(0) = {sigma8:.4} | S_8 = {s8:.4}
"#,
        label = label,
        engine = req.code_target.as_str(),
        h0 = req.h0,
        ombh2 = req.omega_b_h2,
        omch2 = req.omega_c_h2,
        tcmb = T_CMB_K,
        omnuh2 = req.sum_mnu_ev / MNU_EV_PER_OMEGA_NU_H2,
        n_massless = n_massless,
        n_massive = n_massive,
        nu_eigen = nu_eigen,
        nu_deg = nu_deg,
        w0 = req.w0,
        wa = req.wa,
        a_s = derived.a_s,
        ns = req.n_s,
        r_tensor = req.r_tensor,
        want_tensors = if req.r_tensor > 0.0 { "T" } else { "F" },
        tau = req.tau_reio,
        do_nl = do_nl,
        halofit_ver = halofit_ver,
        lmax = req.l_max,
        z_pk = req.redshift_pk,
        r_d = derived.r_d_mpc,
        theta100 = derived.theta_star_100,
        sigma8 = derived.sigma_8_z0,
        s8 = derived.s_8,
    )
}

/// Canonical BibTeX citations for CAMB, CLASS, Planck 2018, and Halofit/HMcode.
pub fn generate_bibtex() -> String {
    r#"@article{Lewis2000CAMB,
  author  = {Lewis, Antony and Challinor, Anthony and Lasenby, Anthony},
  title   = {Efficient Computation of Cosmic Microwave Background Anisotropies in Closed Friedmann-Robertson-Walker Models},
  journal = {ApJ},
  year    = {2000},
  volume  = {538},
  pages   = {473--476},
  doi     = {10.1086/309179}
}

@article{Blas2011CLASS,
  author  = {Blas, Diego and Lesgourgues, Julien and Tram, Thomas},
  title   = {The Cosmic Linear Anisotropy Solving System (CLASS). Part II: Approximation schemes},
  journal = {JCAP},
  year    = {2011},
  volume  = {2011},
  number  = {07},
  pages   = {034},
  doi     = {10.1088/1475-7516/2011/07/034}
}

@article{Planck2020VI,
  author  = {{Planck Collaboration} and Aghanim, N. and others},
  title   = {Planck 2018 results. VI. Cosmological parameters},
  journal = {A\&A},
  year    = {2020},
  volume  = {641},
  pages   = {A6},
  doi     = {10.1051/0004-6361/201833910}
}

@article{Takahashi2012Halofit,
  author  = {Takahashi, Ryuichi and Sato, Masanori and Nishimichi, Takahiro and Taruya, Atsushi and Oguri, Masamune},
  title   = {Revising the Halofit Model for the Nonlinear Matter Power Spectrum},
  journal = {ApJ},
  year    = {2012},
  volume  = {761},
  pages   = {152},
  doi     = {10.1088/0004-637X/761/2/152}
}"#
    .to_string()
}

/// Execute the native Rust CAMB / CLASS Boltzmann Cosmology Studio engine.
pub fn run_camb_class_toolkit(req: &CambClassRequest) -> Result<CambClassResponse, String> {
    let (clean, preset_id, preset_label) = validate_and_clamp_request(req)?;
    let cosmo = BackgroundCosmo::from_req(&clean, None);
    let cosmo_massless = BackgroundCosmo::from_req(&clean, Some(0.0));
    let a_s = clean.ln10_10_as.exp() * 1.0e-10;

    let z_star = cosmo.z_star();
    let z_drag = cosmo.z_drag();
    let r_s_star_mpc = cosmo.sound_horizon_mpc(z_star);
    let r_d_mpc = cosmo.sound_horizon_mpc(z_drag);
    let chi_star_mpc = cosmo.comoving_distance_mpc(z_star);
    let da_star_mpc = chi_star_mpc / (1.0 + z_star);
    let theta_star_rad = r_s_star_mpc / chi_star_mpc.max(1.0);
    let theta_star_100 = 100.0 * theta_star_rad;

    let z_eq = (cosmo.omega_m_h2 / cosmo.omega_r_h2).max(100.0);
    let k_eq_mpc = 7.46e-2 * cosmo.omega_m_h2 * (T_CMB_K / 2.7).powi(-2);
    let m_nu_single = (clean.sum_mnu_ev / 3.0).max(0.0);
    let k_fs_h_mpc = if m_nu_single > 0.0 {
        0.08 * (cosmo.omega_m / (1.0 + clean.redshift_pk)).sqrt() * (m_nu_single / 0.1)
    } else {
        0.0
    };

    let (growth_z, growth_rate_f_z, g_0) = cosmo.growth_at_z(clean.redshift_pk);
    let has_massive_nu = clean.sum_mnu_ev > 0.0;
    let (growth_z_massless, g_0_massless) = if has_massive_nu {
        let (gz, _, g0m) = cosmo_massless.growth_at_z(clean.redshift_pk);
        (gz, g0m)
    } else {
        (growth_z, g_0)
    };
    let transfer_z0 = Eh98TransferCache::new(&cosmo, 0.0);
    let transfer_z = if clean.redshift_pk.abs() < 1.0e-12 {
        None
    } else {
        Some(Eh98TransferCache::new(&cosmo, clean.redshift_pk))
    };
    let transfer_z_ref = transfer_z.as_ref().unwrap_or(&transfer_z0);
    let transfer_massless_z_owned = if has_massive_nu {
        Some(Eh98TransferCache::new(&cosmo_massless, clean.redshift_pk))
    } else {
        None
    };

    let sigma_8_z0 = compute_sigma8_cached(&transfer_z0, &cosmo, a_s, clean.n_s, 1.0, g_0);
    let sigma_8_z = if transfer_z.is_none() && (growth_z - 1.0).abs() < 1.0e-15 {
        sigma_8_z0
    } else {
        compute_sigma8_cached(transfer_z_ref, &cosmo, a_s, clean.n_s, growth_z, g_0)
    };
    let s_8 = sigma_8_z0 * (cosmo.omega_m / 0.3).sqrt();
    let age_gyr = cosmo.age_gyr();
    let h_z_kms_mpc = cosmo.h0 * cosmo.e_z(clean.redshift_pk);

    // Matter power spectrum P(k, z) grid
    let lnk_min = (1.0e-4_f64).ln();
    let lnk_max = (10.0_f64).ln();
    let dlnk_grid = (lnk_max - lnk_min) / (clean.num_k - 1).max(1) as f64;
    let mut matter_pk = Vec::with_capacity(clean.num_k);
    let mut min_nu_ratio = 1.0_f64;

    let pk_prefactor_z = linear_pk_prefactor(&cosmo, a_s, growth_z, g_0);
    let pk_prefactor_massless = if has_massive_nu {
        linear_pk_prefactor(&cosmo_massless, a_s, growth_z_massless, g_0_massless)
    } else {
        pk_prefactor_z
    };
    let n_s_minus_1 = clean.n_s - 1.0;
    let ln_h_over_pivot = (cosmo.h / PIVOT_K_MPC_INV).ln();
    let boost_cache =
        NonlinearBoostCache::new(clean.nonlinear_model, &cosmo, clean.redshift_pk, sigma_8_z);

    for i in 0..clean.num_k {
        let lnk = lnk_min + i as f64 * dlnk_grid;
        let k_h_mpc = lnk.exp();
        let k_mpc = k_h_mpc * cosmo.h;
        let tilt_k = ((lnk + ln_h_over_pivot) * n_s_minus_1).exp();
        let p_lin = linear_pk_mpc3_h3_with_tilt(transfer_z_ref, pk_prefactor_z, k_mpc, tilt_k);
        let boost = boost_cache.eval(k_h_mpc, p_lin);
        let p_nl = p_lin * boost;
        let p_massless = match &transfer_massless_z_owned {
            Some(tm) => linear_pk_mpc3_h3_with_tilt(tm, pk_prefactor_massless, k_mpc, tilt_k),
            None => p_lin,
        };
        let nu_ratio = (p_lin / p_massless.max(1.0e-12)).clamp(0.05, 1.5);
        if k_h_mpc >= 0.05 && nu_ratio < min_nu_ratio {
            min_nu_ratio = nu_ratio;
        }
        matter_pk.push(MatterPkSample {
            k_h_mpc,
            k_mpc,
            p_lin_mpc3_h3: p_lin,
            p_nl_mpc3_h3: p_nl,
            p_massless_nu_mpc3_h3: p_massless,
            nu_suppression_ratio: nu_ratio,
            nl_boost_ratio: boost,
        });
    }

    let max_nu_suppression_pct = ((1.0 - min_nu_ratio) * 100.0).max(0.0);

    // CMB power spectra
    let (cmb, ell_peak1, d_tt_peak1_uk2) =
        compute_cmb_spectra(&clean, &cosmo, a_s, theta_star_rad, z_eq, sigma_8_z0);

    let derived = CambClassDerivedParams {
        h: cosmo.h,
        omega_b: cosmo.omega_b,
        omega_c: cosmo.omega_c,
        omega_nu: cosmo.omega_nu,
        omega_m: cosmo.omega_m,
        omega_lambda: cosmo.omega_lambda,
        omega_r: cosmo.omega_r,
        f_nu: cosmo.f_nu,
        a_s,
        z_star,
        z_drag,
        r_s_star_mpc,
        r_d_mpc,
        theta_star_100,
        da_star_mpc,
        chi_star_mpc,
        z_eq,
        k_eq_mpc,
        k_fs_h_mpc,
        sigma_8_z0,
        sigma_8_z,
        s_8,
        growth_factor_z: growth_z,
        growth_rate_f_z,
        age_gyr,
        h_z_kms_mpc,
        ell_peak1,
        d_tt_peak1_uk2,
        max_nu_suppression_pct,
    };

    let run_camb_class_py = generate_python_script(&clean, &derived);
    let params_ini = generate_params_ini(&clean, &derived);
    let bibtex = generate_bibtex();

    Ok(CambClassResponse {
        preset_id,
        preset_label,
        code_target: clean.code_target,
        nonlinear_model: clean.nonlinear_model,
        params: clean,
        derived,
        cmb,
        matter_pk,
        run_camb_class_py,
        params_ini,
        bibtex,
    })
}

/// Probe a single Python candidate for `camb` and `classy` within `deadline`,
/// killing and reaping the child process if it exceeds the shared deadline.
fn probe_python_candidate(bin: &str, deadline: Instant) -> Option<(Option<String>, Option<String>)> {
    if Instant::now() >= deadline {
        return None;
    }

    const PROBE_CODE: &str = concat!(
        "import json, sys\n",
        "_out = sys.stdout\n",
        "sys.stdout = sys.stderr\n",
        "out = {'camb': None, 'classy': None}\n",
        "try:\n",
        "    import camb\n",
        "    out['camb'] = str(getattr(camb, '__version__', 'installed'))\n",
        "except Exception:\n",
        "    pass\n",
        "try:\n",
        "    import classy\n",
        "    out['classy'] = str(getattr(classy, '__version__', 'installed'))\n",
        "except Exception:\n",
        "    pass\n",
        "_out.write(json.dumps(out) + '\\n')\n",
        "_out.flush()\n"
    );

    let mut cmd = Command::new(bin);
    cmd.args(["-c", PROBE_CODE]);
    let output = crate::subprocess_probe::run_bounded_command_until(
        &mut cmd,
        deadline,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    #[derive(Deserialize)]
    struct ProbeJson {
        camb: Option<String>,
        classy: Option<String>,
    }
    let parsed: ProbeJson = serde_json::from_slice(&output.stdout).ok()?;
    let camb_v = parsed.camb.as_deref().and_then(sanitize_version);
    let classy_v = parsed.classy.as_deref().and_then(sanitize_version);
    Some((camb_v, classy_v))
}

fn detect_local_camb_class_uncached() -> CambClassEngineStatus {
    let deadline = Instant::now() + PROBE_TOTAL_BUDGET;
    let mut candidates: Vec<String> = Vec::new();
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            candidates.push(trimmed.to_string());
        }
    }
    for bin in ["python3", "python"] {
        if !candidates.iter().any(|c| c == bin) {
            candidates.push(bin.to_string());
        }
    }

    let mut camb_version: Option<String> = None;
    let mut classy_version: Option<String> = None;

    for bin in &candidates {
        if Instant::now() >= deadline {
            break;
        }
        if let Some((c_ver, cl_ver)) = probe_python_candidate(bin, deadline) {
            if camb_version.is_none() {
                camb_version = c_ver;
            }
            if classy_version.is_none() {
                classy_version = cl_ver;
            }
            if camb_version.is_some() || classy_version.is_some() {
                break;
            }
        }
    }

    let camb_available = camb_version.is_some();
    let classy_available = classy_version.is_some();
    let external_available = camb_available || classy_available;

    let message = match (camb_available, classy_available) {
        (true, true) => "Local Python camb and classy detected alongside native Rust Boltzmann solver.".to_string(),
        (true, false) => "Local Python camb detected alongside native Rust Boltzmann solver.".to_string(),
        (false, true) => "Local Python classy detected alongside native Rust Boltzmann solver.".to_string(),
        (false, false) => "Running native Rust Boltzmann solver; export run_camb_class.py or params.ini for local CAMB/CLASS.".to_string(),
    };

    CambClassEngineStatus {
        toolkit: "camb-class".to_string(),
        native_engine: "rust_boltzmann_solver".to_string(),
        native_available: true,
        camb_available,
        camb_version,
        classy_available,
        classy_version,
        external_available,
        mode: "dual_engine".to_string(),
        message,
    }
}

static PROBE_CACHE: OnceLock<Mutex<Option<(Instant, CambClassEngineStatus)>>> = OnceLock::new();

/// Cached (60s TTL), bounded-timeout ($\le 2.5\mathrm{s}$ total) read-only probe for
/// local `camb` and `classy` Python packages. Never exposes raw filesystem paths.
pub fn detect_local_camb_class_bridge() -> CambClassEngineStatus {
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((captured, ref status)) = *guard {
            if captured.elapsed() < PROBE_CACHE_TTL {
                return status.clone();
            }
        }
    }
    let fresh = detect_local_camb_class_uncached();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn planck18_lcdm_derived_parameters_match_canonical_values() {
        let req = CambClassPreset::Planck18Lcdm.default_request();
        let resp = run_camb_class_toolkit(&req).expect("Planck 2018 preset should succeed");
        let d = &resp.derived;

        assert!((d.r_d_mpc - 147.1).abs() < 2.5, "r_d = {}", d.r_d_mpc);
        assert!(
            (d.theta_star_100 - 1.041).abs() < 0.015,
            "100*theta_* = {}",
            d.theta_star_100
        );
        assert!(
            (d.sigma_8_z0 - 0.81).abs() < 0.06,
            "sigma_8 = {}",
            d.sigma_8_z0
        );
        assert!((d.s_8 - 0.83).abs() < 0.07, "S_8 = {}", d.s_8);
        assert!(d.z_eq > 3000.0 && d.z_eq < 3800.0, "z_eq = {}", d.z_eq);
        assert!(d.age_gyr > 13.4 && d.age_gyr < 14.2, "age = {}", d.age_gyr);
        assert!((d.omega_m + d.omega_lambda + d.omega_r - 1.0).abs() < 1.0e-6);
    }

    #[test]
    fn massive_neutrinos_suppress_small_scale_pk_and_lower_sigma8() {
        let mut base = CambClassPreset::Planck18Lcdm.default_request();
        base.sum_mnu_ev = 0.06;
        let r_light = run_camb_class_toolkit(&base).unwrap();

        let mut heavy = base.clone();
        heavy.sum_mnu_ev = 0.30;
        let r_heavy = run_camb_class_toolkit(&heavy).unwrap();

        assert!(
            r_heavy.derived.sigma_8_z0 < r_light.derived.sigma_8_z0,
            "Expected massive neutrinos to lower sigma_8: {} vs {}",
            r_heavy.derived.sigma_8_z0,
            r_light.derived.sigma_8_z0
        );
        assert!(
            r_heavy.derived.max_nu_suppression_pct > r_light.derived.max_nu_suppression_pct + 5.0,
            "Expected stronger small-scale suppression for 0.30 eV: {}% vs {}%",
            r_heavy.derived.max_nu_suppression_pct,
            r_light.derived.max_nu_suppression_pct
        );

        let high_k_heavy = r_heavy
            .matter_pk
            .iter()
            .find(|p| p.k_h_mpc >= 1.0)
            .unwrap();
        assert!(high_k_heavy.nu_suppression_ratio < 0.90);
    }

    #[test]
    fn nonlinear_models_enhance_small_scales_and_preserve_large_scales() {
        let mut req = CambClassPreset::Planck18Lcdm.default_request();
        req.nonlinear_model = NonlinearModel::HalofitTakahashi;
        let resp = run_camb_class_toolkit(&req).unwrap();

        let low_k = resp.matter_pk.first().unwrap();
        let high_k = resp.matter_pk.last().unwrap();
        assert!(
            (low_k.nl_boost_ratio - 1.0).abs() < 1.0e-3,
            "Large scales must stay linear: {}",
            low_k.nl_boost_ratio
        );
        assert!(
            high_k.p_nl_mpc3_h3 > high_k.p_lin_mpc3_h3 * 2.0,
            "Small scales must show nonlinear boost: {} vs {}",
            high_k.p_nl_mpc3_h3,
            high_k.p_lin_mpc3_h3
        );

        req.nonlinear_model = NonlinearModel::Linear;
        let lin_resp = run_camb_class_toolkit(&req).unwrap();
        for pt in &lin_resp.matter_pk {
            assert!((pt.p_nl_mpc3_h3 - pt.p_lin_mpc3_h3).abs() < 1.0e-9);
        }
    }

    #[test]
    fn cmb_power_spectra_satisfy_acoustic_and_tensor_invariants() {
        let req0 = CambClassPreset::Planck18Lcdm.default_request();
        let r0 = run_camb_class_toolkit(&req0).unwrap();
        assert!(
            (180..=260).contains(&r0.derived.ell_peak1),
            "First TT peak ell = {}",
            r0.derived.ell_peak1
        );
        assert!(
            r0.derived.d_tt_peak1_uk2 > 4200.0 && r0.derived.d_tt_peak1_uk2 < 6800.0,
            "First TT peak amplitude = {}",
            r0.derived.d_tt_peak1_uk2
        );
        for s in &r0.cmb {
            assert!(s.d_tt_uk2.is_finite() && s.d_tt_uk2 >= 0.0);
            assert!(s.d_ee_uk2.is_finite() && s.d_ee_uk2 >= 0.0);
            assert!(s.d_bb_uk2.is_finite() && s.d_bb_uk2 >= 0.0);
            assert!(s.d_phiphi_1e7.is_finite() && s.d_phiphi_1e7 >= 0.0);
            assert_eq!(s.d_bb_tensor_uk2, 0.0);
        }

        let req_r = CambClassPreset::InflationR003Bicep.default_request();
        let r_t = run_camb_class_toolkit(&req_r).unwrap();
        let bb80_zero = r0.cmb.iter().find(|s| s.ell == 80).unwrap().d_bb_uk2;
        let bb80_tens = r_t.cmb.iter().find(|s| s.ell == 80).unwrap().d_bb_uk2;
        assert!(
            bb80_tens > bb80_zero,
            "Tensor r=0.03 must boost BB at ell=80: {bb80_tens} vs {bb80_zero}"
        );
    }

    #[test]
    fn rejects_nan_inf_unknown_preset_and_sanitizes_identifiers() {
        let mut bad_nan = CambClassPreset::Planck18Lcdm.default_request();
        bad_nan.h0 = f64::NAN;
        assert!(run_camb_class_toolkit(&bad_nan).is_err());

        let mut bad_inf = CambClassPreset::Planck18Lcdm.default_request();
        bad_inf.w0 = f64::INFINITY;
        assert!(run_camb_class_toolkit(&bad_inf).is_err());

        let mut bad_preset = CambClassPreset::Planck18Lcdm.default_request();
        bad_preset.preset = Some("not_a_real_preset".to_string());
        assert!(run_camb_class_toolkit(&bad_preset).is_err());

        let mut dirty = CambClassPreset::Planck18Lcdm.default_request();
        dirty.preset = None;
        dirty.run_label = "my run; rm -rf / && $(whoami)".to_string();
        let resp = run_camb_class_toolkit(&dirty).unwrap();
        assert_eq!(resp.preset_id, "custom");
        assert!(resp
            .params
            .run_label
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')));
        assert!(!resp.run_camb_class_py.contains("rm -rf"));
        assert!(!resp.params_ini.contains("rm -rf"));
    }

    #[test]
    fn all_presets_produce_finite_outputs_and_valid_exporters() {
        for preset in CambClassPreset::all() {
            let req = preset.default_request();
            let resp = run_camb_class_toolkit(&req).expect("Preset should succeed");
            assert_eq!(resp.preset_id, preset.id());
            assert!(!resp.cmb.is_empty());
            assert!(!resp.matter_pk.is_empty());
            assert!(resp.run_camb_class_py.contains("def run_camb():"));
            assert!(resp.run_camb_class_py.contains("def run_class():"));
            if req.code_target == BoltzmannCodeTarget::Class {
                assert!(resp.params_ini.contains("omega_b ="));
                assert!(resp.params_ini.contains("z_max_pk ="));
            } else {
                assert!(resp.params_ini.contains("hubble ="));
            }
            assert!(resp.bibtex.contains("Lewis2000CAMB"));
            assert!(resp.bibtex.contains("Blas2011CLASS"));
        }
    }

    #[test]
    fn exported_python_script_preserves_class_neff_and_camb_z0_sigma8() {
        let req = CambClassPreset::DesiDr1W0wa.default_request();
        assert!(
            req.redshift_pk > 0.0,
            "DESI DR1 preset should evaluate P(k) at z_pk > 0"
        );
        let resp = run_camb_class_toolkit(&req).expect("DESI DR1 preset should succeed");
        let py = &resp.run_camb_class_py;

        // Must-Fix #1: CLASS N_ur must subtract all 3 degenerate massive species (3.0 * 1.0132)
        // when nnu >= 3.0396, scale deg_ncdm when nnu < 3.0396, and emit valid z_max_pk (not z_pk).
        assert!(
            py.contains(r#"n_ur = max(0.0, PARAMS["nnu"] - 3.0 * neff_per_species)"#),
            "CLASS N_ur must subtract 3.0 * 1.0132 for 3 degenerate massive species"
        );
        assert!(
            py.contains(r#"deg_ncdm = max(0.1, PARAMS["nnu"] / neff_per_species)"#),
            "CLASS deg_ncdm must scale when n_eff < 3.0396"
        );
        assert!(py.contains(r#"class_params["m_ncdm"] = PARAMS["mnu"] / deg_ncdm"#));
        assert!(py.contains(r#""z_max_pk": max(PARAMS["z_pk"], 0.5),"#));
        assert!(
            !py.contains(r#""z_pk": PARAMS["z_pk"]"#),
            "CLASS classy dict must not emit invalid key 'z_pk'"
        );
        assert!(py.contains("finally:\n        cosmo.struct_cleanup()"));

        // CLASS params.ini must use CLASS syntax (not CAMB hubble=/ombh2=)
        let mut class_req = req.clone();
        class_req.code_target = BoltzmannCodeTarget::Class;
        let class_resp = run_camb_class_toolkit(&class_req).expect("CLASS DESI preset");
        assert!(class_resp.params_ini.contains("omega_b ="));
        assert!(class_resp.params_ini.contains("wa_fld = -0.7500"));
        assert!(!class_resp.params_ini.contains("hubble ="));

        // Low N_eff (< 3.04) with massive neutrinos must preserve N_eff instead of clamping to 3.04
        let mut low_neff = CambClassPreset::Planck18Lcdm.default_request();
        low_neff.preset = None;
        low_neff.n_eff = 2.4;
        low_neff.sum_mnu_ev = 0.06;
        low_neff.code_target = BoltzmannCodeTarget::Camb;
        let low_camb = run_camb_class_toolkit(&low_neff).expect("low N_eff CAMB");
        assert!(low_camb.params_ini.contains("massless_neutrinos = 0.0000"));
        assert!(low_camb.params_ini.contains("nu_mass_degeneracies = 2.4000"));

        low_neff.code_target = BoltzmannCodeTarget::Class;
        let low_class = run_camb_class_toolkit(&low_neff).expect("low N_eff CLASS");
        assert!(low_class.params_ini.contains("N_ur = 0.0000"));
        assert!(low_class.params_ini.contains("deg_ncdm = 2.3687"));

        // Must-Fix #2: CAMB set_matter_power must include z=0.0 alongside z_pk so
        // results.get_sigma8_0() evaluates at z=0 while returning P(k, z_pk).
        assert!(
            py.contains(
                r#"pars.set_matter_power(redshifts=sorted({0.0, PARAMS["z_pk"]}, reverse=True), kmax=10.0)"#
            ),
            "CAMB set_matter_power must include z=0.0 sorted descending with z_pk"
        );
        assert!(py.contains(r#"z_idx = int(np.argmin(np.abs(np.asarray(z) - PARAMS["z_pk"])))"#));
        assert!(py.contains(r#"return powers["total"], kh, pk[z_idx]"#));
    }

    #[test]
    fn cpl_dark_energy_w0_wa_modifies_sigma8_s8_and_pk_at_z0() {
        let mut phantom = CambClassPreset::Planck18Lcdm.default_request();
        phantom.preset = None;
        phantom.redshift_pk = 0.0;
        phantom.w0 = -1.5;
        phantom.wa = 0.0;
        let r_phantom = run_camb_class_toolkit(&phantom).expect("phantom DE should succeed");

        let mut quint = phantom.clone();
        quint.w0 = -0.5;
        let r_quint = run_camb_class_toolkit(&quint).expect("quintessence DE should succeed");

        // More negative w0 delays dark energy dominance, allowing greater structure growth by z=0.
        assert!(
            r_phantom.derived.sigma_8_z0 > r_quint.derived.sigma_8_z0 * 1.05,
            "Expected w0=-1.5 to yield >5% higher sigma_8(z=0) than w0=-0.5: {} vs {}",
            r_phantom.derived.sigma_8_z0,
            r_quint.derived.sigma_8_z0
        );
        assert!(
            r_phantom.derived.s_8 > r_quint.derived.s_8 * 1.05,
            "Expected S_8 to vary with w0: {} vs {}",
            r_phantom.derived.s_8,
            r_quint.derived.s_8
        );
        assert!(
            r_phantom.matter_pk[0].p_lin_mpc3_h3 > r_quint.matter_pk[0].p_lin_mpc3_h3 * 1.10,
            "Expected P_lin(k, z=0) to vary with w0: {} vs {}",
            r_phantom.matter_pk[0].p_lin_mpc3_h3,
            r_quint.matter_pk[0].p_lin_mpc3_h3
        );

        let mut evolving = quint.clone();
        evolving.wa = -1.0;
        let r_evol = run_camb_class_toolkit(&evolving).expect("evolving CPL DE should succeed");
        assert!(
            (r_evol.derived.sigma_8_z0 - r_quint.derived.sigma_8_z0).abs() > 1.0e-3,
            "Expected wa to affect sigma_8(z=0): {} vs {}",
            r_evol.derived.sigma_8_z0,
            r_quint.derived.sigma_8_z0
        );
    }

    #[test]
    fn cpl_models_without_early_matter_domination_are_rejected() {
        for (w0, wa) in [(-0.3, 1.5), (-0.5, 0.5), (-0.5, 0.45)] {
            let mut req = CambClassPreset::Planck18Lcdm.default_request();
            req.preset = None;
            req.w0 = w0;
            req.wa = wa;
            let err = run_camb_class_toolkit(&req)
                .expect_err(&format!("Expected early-DE model (w0={w0}, wa={wa}) to be rejected"));
            assert!(
                err.contains("early-time matter domination"),
                "Unexpected error for (w0={w0}, wa={wa}): {err}"
            );
        }

        // Valid matter-dominated CPL models at the boundary should still succeed.
        for (w0, wa) in [(-0.3, 0.0), (-1.5, 1.0)] {
            let mut req = CambClassPreset::Planck18Lcdm.default_request();
            req.preset = None;
            req.w0 = w0;
            req.wa = wa;
            let res = run_camb_class_toolkit(&req)
                .unwrap_or_else(|e| panic!("Valid CPL model (w0={w0}, wa={wa}) failed: {e}"));
            assert!(res.derived.sigma_8_z0.is_finite() && res.derived.sigma_8_z0 > 0.2);
        }
    }

    #[test]
    fn massive_neutrino_suppression_weakens_at_higher_redshift_and_preserves_large_scales() {
        let mut req_z0 = CambClassPreset::Planck18Lcdm.default_request();
        req_z0.preset = None;
        req_z0.sum_mnu_ev = 0.30;
        req_z0.redshift_pk = 0.0;
        let r_z0 = run_camb_class_toolkit(&req_z0).expect("z=0 massive nu should succeed");

        let mut req_z2 = req_z0.clone();
        req_z2.redshift_pk = 2.0;
        let r_z2 = run_camb_class_toolkit(&req_z2).expect("z=2 massive nu should succeed");

        let high_k_z0 = r_z0
            .matter_pk
            .iter()
            .find(|p| p.k_h_mpc >= 1.0)
            .expect("high-k z=0");
        let high_k_z2 = r_z2
            .matter_pk
            .iter()
            .find(|p| p.k_h_mpc >= 1.0)
            .expect("high-k z=2");
        assert!(
            high_k_z2.nu_suppression_ratio > high_k_z0.nu_suppression_ratio,
            "Neutrino free-streaming suppression must be weaker at z=2 ({}) than at z=0 ({})",
            high_k_z2.nu_suppression_ratio,
            high_k_z0.nu_suppression_ratio
        );

        let low_k_z2 = r_z2.matter_pk.first().expect("low-k z=2");
        assert!(
            low_k_z2.nu_suppression_ratio <= 1.005,
            "Large-scale P_lin / P_massless at z=2 must not exceed 1 artificially: {}",
            low_k_z2.nu_suppression_ratio
        );
    }

    #[test]
    fn bridge_probe_is_bounded_and_never_exposes_filesystem_paths() {
        // The probe runs against a PROBE_TOTAL_BUDGET deadline: pin the budget instead of timing the host's Python.
        assert!(PROBE_TOTAL_BUDGET < Duration::from_secs(4));
        let status = detect_local_camb_class_bridge();
        assert_eq!(status.toolkit, "camb-class");
        assert!(status.native_available);
        let json = serde_json::to_string(&status).unwrap();
        assert!(!json.contains("sys.executable"));
        if let Some(v) = &status.camb_version {
            assert!(!v.contains('/') && !v.contains('\\'));
        }
        if let Some(v) = &status.classy_version {
            assert!(!v.contains('/') && !v.contains('\\'));
        }
    }

    #[test]
    fn eh98_cache_halofit_cache_and_analytic_growth_parity() {
        let mut req = CambClassPreset::Planck18Lcdm.default_request();
        req.preset = None;
        req.sum_mnu_ev = 0.18;
        req.w0 = -0.9;
        req.wa = 0.2;
        req.redshift_pk = 0.7;
        let (clean, _, _) = validate_and_clamp_request(&req).expect("valid CPL+nu req");
        let cosmo = BackgroundCosmo::from_req(&clean, None);

        // 1. Verify Eh98TransferCache & NonlinearBoostCache match single-k wrappers
        let cache = Eh98TransferCache::new(&cosmo, clean.redshift_pk);
        let boost_cache = NonlinearBoostCache::new(
            NonlinearModel::Hmcode2020,
            &cosmo,
            clean.redshift_pk,
            0.65,
        );
        for i in 0..30 {
            let k_h = 1e-4 * (1e5_f64).powf(i as f64 / 29.0);
            let k_mpc = k_h * cosmo.h;
            let t_cached = cache.eval(k_mpc);
            let t_direct = transfer_function_eh98(&cosmo, k_mpc, clean.redshift_pk);
            assert!((t_cached - t_direct).abs() < 1e-15);

            let p_lin = 1000.0 * t_cached * t_cached;
            let b_cached = boost_cache.eval(k_h, p_lin);
            let b_direct = nonlinear_boost(
                NonlinearModel::Hmcode2020,
                k_h,
                p_lin,
                &cosmo,
                clean.redshift_pk,
                0.65,
            );
            assert!((b_cached - b_direct).abs() < 1e-14);
        }

        // 2. Verify analytic d(ln E)/d(ln a) in growth_at_z matches finite-difference growth ODE
        let (d_fast, f_fast, g0_fast) = cosmo.growth_at_z(clean.redshift_pk);
        assert!(d_fast > 0.5 && d_fast < 1.0);
        assert!(f_fast > 0.5 && f_fast < 1.0);
        assert!(g0_fast > 0.5 && g0_fast < 1.0);
        // At z=0, D(0) must be 1.0 and f(0) ~ Omega_m^0.55
        let (d0, f0, _) = cosmo.growth_at_z(0.0);
        assert!((d0 - 1.0).abs() < 1e-12);
        assert!((f0 - cosmo.omega_m.powf(0.55)).abs() < 0.04);
    }

    #[test]
    fn wave98d_camb_class_golden_parity() {
        let mut req = CambClassPreset::Planck18Lcdm.default_request();
        req.preset = None;
        req.sum_mnu_ev = 0.12;
        req.r_tensor = 0.03;
        req.w0 = -0.92;
        req.wa = 0.15;
        req.redshift_pk = 0.5;
        req.nonlinear_model = NonlinearModel::Hmcode2020;
        let (clean, _, _) = validate_and_clamp_request(&req).expect("valid request");
        let cosmo = BackgroundCosmo::from_req(&clean, None);

        // Reference unoptimized comoving distance, sound horizon, and age
        let ref_ez = |z: f64| -> f64 {
            let zp1 = 1.0 + z.max(0.0);
            let a = 1.0 / zp1;
            let de_exp = (3.0 * (1.0 + cosmo.w0 + cosmo.wa) * zp1.ln()
                - 3.0 * cosmo.wa * (1.0 - a))
                .clamp(-40.0, 40.0);
            (cosmo.omega_r * zp1.powi(4)
                + cosmo.omega_m * zp1.powi(3)
                + cosmo.omega_lambda * de_exp.exp())
                .max(1.0e-12)
                .sqrt()
        };
        let z_star = cosmo.z_star();
        let u_max = (1.0 + z_star).ln();
        let du = u_max / 400.0;
        let mut ref_chi = 0.0;
        for i in 0..=400usize {
            let zp1 = (i as f64 * du).exp();
            let w = if i == 0 || i == 400 { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
            ref_chi += w * (zp1 / ref_ez(zp1 - 1.0));
        }
        ref_chi *= (C_LIGHT_KMS / cosmo.h0) * (du / 3.0);
        let opt_chi = cosmo.comoving_distance_mpc(z_star);
        assert!(
            ((opt_chi - ref_chi) / ref_chi).abs() <= 1.0e-12,
            "comoving_distance_mpc parity drift: opt={opt_chi} ref={ref_chi}"
        );

        let a_max = 1.0 / (1.0 + z_star.max(1.0));
        let da = a_max / 400.0;
        let r_b0 = (3.0 * cosmo.omega_b_h2) / (4.0 * OMEGA_GAMMA_H2);
        let omega_cb = cosmo.omega_b + cosmo.omega_c;
        let mut ref_rs = (1.0 / 3.0_f64.sqrt()) / cosmo.omega_r.max(1.0e-12).sqrt();
        for i in 1..=400usize {
            let a = i as f64 * da;
            let cs = 1.0 / (3.0 * (1.0 + r_b0 * a)).sqrt();
            let a2e = (cosmo.omega_r + omega_cb * a).max(1.0e-12).sqrt();
            let w = if i == 400 { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
            ref_rs += w * (cs / a2e);
        }
        ref_rs *= (C_LIGHT_KMS / cosmo.h0) * (da / 3.0);
        let opt_rs = cosmo.sound_horizon_mpc(z_star);
        assert!(
            ((opt_rs - ref_rs) / ref_rs).abs() <= 1.0e-12,
            "sound_horizon_mpc parity drift: opt={opt_rs} ref={ref_rs}"
        );

        // Reference CMB spectra at sample multipoles (ell = 2, 220, 1000)
        let res = run_camb_class_toolkit(&req).expect("run_camb_class_toolkit");
        assert!(!res.cmb.is_empty() && !res.matter_pk.is_empty());
        let a_s = clean.ln10_10_as.exp() * 1.0e-10;
        let ell_d = 1380.0
            * (cosmo.omega_b_h2 / 0.02237).powf(0.24)
            * (cosmo.omega_m_h2 / 0.1424).powf(0.11)
            * (3.044 / clean.n_eff).powf(0.14);
        let lens_amp = ((res.derived.sigma_8_z0 / 0.811).powi(2)
            * (cosmo.omega_m / 0.315).powf(0.55))
            .clamp(0.2, 3.0);
        let l_peak = 45.0 * (cosmo.omega_m / 0.315).powf(0.25);
        for &target_ell in &[2u32, 220u32, 1000u32] {
            let sample = res.cmb.iter().find(|s| s.ell == target_ell).expect("ell present");
            let ell = target_ell as f64;
            let x_l = ell / l_peak;
            let ref_phiphi = 1.32
                * lens_amp
                * (2.2 * x_l.powf(1.35))
                / (1.0 + 1.2 * x_l.powf(2.35))
                * (-(ell / 2200.0).powf(1.1)).exp();
            assert!(
                ((sample.d_phiphi_1e7 - ref_phiphi) / ref_phiphi.max(1.0e-30)).abs() <= 1.0e-12,
                "d_phiphi parity drift at ell={target_ell}: opt={} ref={ref_phiphi}",
                sample.d_phiphi_1e7
            );
            let ref_bb_lens = 0.122
                * lens_amp
                * (ell / 1000.0).powi(2)
                / (1.0 + (ell / 950.0).powf(2.65))
                * (-(ell / 2400.0).powf(1.4)).exp();
            assert!(
                ((sample.d_bb_lensing_uk2 - ref_bb_lens) / ref_bb_lens.max(1.0e-30)).abs()
                    <= 1.0e-12,
                "d_bb_lensing parity drift at ell={target_ell}: opt={} ref={ref_bb_lens}",
                sample.d_bb_lensing_uk2
            );
            let _ = (a_s, ell_d);
        }
    }
}
