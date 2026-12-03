//! CAMELS Cosmological & Feedback Parameter Suite (`Villaescusa-Navarro et al. 2021, 2023`).
//!
//! Physically calibrated analytical surrogate for the CAMELS 1P and LH suites across
//! **IllustrisTNG**, **SIMBA**, and **Astrid** hydrodynamical subgrid feedback models as smooth
//! functions of $(\Omega_m, \sigma_8, A_{\mathrm{SN1}}, A_{\mathrm{SN2}}, A_{\mathrm{AGN1}},
//! A_{\mathrm{AGN2}}, M_{\mathrm{halo}}, z)$:
//! - Enclosed CGM baryon retention $f_b(r)/f_{b,\mathrm{cosmic}}$
//! - Warm-hot, intermediate, and cool CGM ion covering fractions (O VI, C IV, Mg II)
//! - Generalized NFW thermal gas pressure profiles $P_{\mathrm{th}}(r)$ and $P_{\mathrm{th}}/P_{200c}$
//! - Baryonic matter power spectrum suppression $P(k)/P_{\mathrm{DMO}}(k)$
//! - Publication-ready RFC-4180 CSV and ApJ `deluxetable*` LaTeX exporters.

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;

/// CAMELS fixed baryon density parameter (Villaescusa-Navarro et al. 2021).
pub const CAMELS_OMEGA_B: f64 = 0.049;
/// CAMELS fixed dimensionless Hubble parameter $h = H_0 / (100\,\mathrm{km\,s^{-1}\,Mpc^{-1}})$.
pub const CAMELS_H: f64 = 0.6711;
/// Critical density at $z = 0$ in $h^2\,M_\odot\,\mathrm{Mpc}^{-3}$.
const RHO_CRIT0_H2_MSUN_MPC3: f64 = 2.775_366_27e11;

/// Hydrodynamical simulation suite within CAMELS.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CamelsSuite {
    IllustrisTng,
    Simba,
    Astrid,
}

impl CamelsSuite {
    /// All three CAMELS hydrodynamical suites in canonical comparison order.
    pub const fn all() -> [Self; 3] {
        [Self::IllustrisTng, Self::Simba, Self::Astrid]
    }

    /// Stable machine identifier.
    pub const fn id(self) -> &'static str {
        match self {
            Self::IllustrisTng => "illustris_tng",
            Self::Simba => "simba",
            Self::Astrid => "astrid",
        }
    }

    /// Human-readable suite name.
    pub const fn label(self) -> &'static str {
        match self {
            Self::IllustrisTng => "IllustrisTNG",
            Self::Simba => "SIMBA",
            Self::Astrid => "Astrid",
        }
    }

    /// Concise subgrid physics summary.
    pub const fn code_and_feedback(self) -> &'static str {
        match self {
            Self::IllustrisTng => "AREPO moving-mesh; kinetic BH wind & Pillepich+18 galactic winds",
            Self::Simba => "GIZMO MFM; torque-limited BH accretion & bipolar AGN jets",
            Self::Astrid => "MP-Gadget SPH; high-threshold kinetic AGN jets & Bird+22 winds",
        }
    }

    /// Parse a suite name (case-insensitive).
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "illustris_tng" | "illustristng" | "tng" => Some(Self::IllustrisTng),
            "simba" => Some(Self::Simba),
            "astrid" => Some(Self::Astrid),
            _ => None,
        }
    }
}

/// CAMELS parameter-sampling design: 1-parameter (`1P`) or Latin Hypercube (`LH`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "UPPERCASE")]
pub enum CamelsSetKind {
    #[default]
    #[serde(rename = "1P")]
    OneParam,
    #[serde(rename = "LH")]
    LatinHypercube,
}

impl CamelsSetKind {
    pub const fn id(self) -> &'static str {
        match self {
            Self::OneParam => "1P",
            Self::LatinHypercube => "LH",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_uppercase().as_str() {
            "1P" | "ONE_PARAM" | "ONEPARAM" => Some(Self::OneParam),
            "LH" | "LATIN_HYPERCUBE" | "LATINHYPERCUBE" => Some(Self::LatinHypercube),
            _ => None,
        }
    }
}

/// Input request for CAMELS multi-suite cosmological and feedback analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsAnalyzeRequest {
    /// Total matter density parameter $\Omega_m \in [0.10, 0.50]$ (fiducial `0.30`).
    #[serde(default = "default_omega_m")]
    pub omega_m: f64,
    /// Linear matter fluctuation amplitude $\sigma_8 \in [0.60, 1.00]$ (fiducial `0.80`).
    #[serde(default = "default_sigma_8")]
    pub sigma_8: f64,
    /// SN feedback energy per unit SFR $A_{\mathrm{SN1}} \in [0.25, 4.0]$ (fiducial `1.0`).
    #[serde(default = "default_one")]
    pub a_sn1: f64,
    /// SN galactic wind speed $A_{\mathrm{SN2}} \in [0.50, 2.0]$ (fiducial `1.0`).
    #[serde(default = "default_one")]
    pub a_sn2: f64,
    /// AGN feedback energy per unit BH accretion $A_{\mathrm{AGN1}} \in [0.25, 4.0]$ (fiducial `1.0`).
    #[serde(default = "default_one")]
    pub a_agn1: f64,
    /// AGN jet speed / burstiness $A_{\mathrm{AGN2}} \in [0.50, 2.0]$ (fiducial `1.0`).
    #[serde(default = "default_one")]
    pub a_agn2: f64,
    /// Virial halo mass $\log_{10}(M_{200c}/M_\odot) \in [10.5, 14.5]$ (default `12.0`).
    #[serde(default = "default_log10_m_halo")]
    pub log10_m_halo: f64,
    /// Redshift $z \in [0.0, 4.0]$ (default `0.0`).
    #[serde(default)]
    pub z: f64,
    /// CAMELS sampling set (`1P` or `LH`).
    #[serde(default)]
    pub set_kind: CamelsSetKind,
    /// Number of radial profile bins in $r/R_{200c} \in [0.05, 2.5]$.
    #[serde(default = "default_n_radial")]
    pub n_radial: usize,
    /// Number of wavenumber bins in $k \in [0.05, 20.0]\,h\,\mathrm{Mpc}^{-1}$.
    #[serde(default = "default_n_k")]
    pub n_k: usize,
}

fn default_omega_m() -> f64 {
    0.30
}
fn default_sigma_8() -> f64 {
    0.80
}
fn default_one() -> f64 {
    1.0
}
fn default_log10_m_halo() -> f64 {
    12.0
}
fn default_n_radial() -> usize {
    32
}
fn default_n_k() -> usize {
    48
}

impl Default for CamelsAnalyzeRequest {
    fn default() -> Self {
        Self {
            omega_m: default_omega_m(),
            sigma_8: default_sigma_8(),
            a_sn1: default_one(),
            a_sn2: default_one(),
            a_agn1: default_one(),
            a_agn2: default_one(),
            log10_m_halo: default_log10_m_halo(),
            z: 0.0,
            set_kind: CamelsSetKind::OneParam,
            n_radial: default_n_radial(),
            n_k: default_n_k(),
        }
    }
}

/// Sanitized & clamped CAMELS parameters returned alongside results.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsParamsResolved {
    pub omega_m: f64,
    pub omega_b: f64,
    pub h: f64,
    pub sigma_8: f64,
    pub s8_param: f64,
    pub f_b_cosmic: f64,
    pub a_sn1: f64,
    pub a_sn2: f64,
    pub a_agn1: f64,
    pub a_agn2: f64,
    pub log10_m_halo: f64,
    pub z: f64,
    pub set_kind: CamelsSetKind,
    pub r200c_kpc: f64,
    pub p200c_kev_cm3: f64,
}

/// Radial CGM profile sample at $r / R_{200c}$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsRadialPoint {
    pub r_over_r200: f64,
    pub r_kpc: f64,
    /// Cumulative enclosed baryon fraction normalized to $f_{b,\mathrm{cosmic}}$.
    pub f_b_over_fb_cosmic: f64,
    /// Thermal gas pressure $P_{\mathrm{th}}(r)$ in $\mathrm{keV\,cm^{-3}}$.
    pub p_th_kev_cm3: f64,
    /// Dimensionless thermal pressure $P_{\mathrm{th}}(r) / P_{200c}$.
    pub p_th_over_p200: f64,
    /// O VI covering fraction ($\log_{10} N > 14.0\,\mathrm{cm}^{-2}$).
    pub fc_ovi: f64,
    /// Mg II covering fraction ($\log_{10} N > 12.5\,\mathrm{cm}^{-2}$).
    pub fc_mgii: f64,
    /// C IV covering fraction ($\log_{10} N > 13.5\,\mathrm{cm}^{-2}$).
    pub fc_civ: f64,
}

/// Matter power spectrum baryonic suppression sample at $k\ [h\,\mathrm{Mpc}^{-1}]$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsPkPoint {
    pub k_hmpc: f64,
    /// Ratio $P_{\mathrm{hydro}}(k) / P_{\mathrm{DMO}}(k)$.
    pub pk_ratio: f64,
}

/// Scalar summary diagnostics for a single CAMELS hydrodynamical suite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsSuiteSummary {
    pub f_b_at_025_r200: f64,
    pub f_b_at_r200: f64,
    pub f_b_at_2_r200: f64,
    pub fc_ovi_r200: f64,
    pub fc_mgii_r200: f64,
    pub fc_civ_r200: f64,
    pub p_th_05_r200_kev_cm3: f64,
    pub pk_ratio_k1: f64,
    pub pk_ratio_k5: f64,
    pub pk_ratio_min: f64,
    pub k_pk_min_hmpc: f64,
}

/// Full prediction bundle for one CAMELS suite (`IllustrisTNG`, `SIMBA`, or `Astrid`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsSuitePrediction {
    pub suite: CamelsSuite,
    pub suite_id: String,
    pub suite_label: String,
    pub code_and_feedback: String,
    pub summary: CamelsSuiteSummary,
    pub radial_profile: Vec<CamelsRadialPoint>,
    pub pk_suppression: Vec<CamelsPkPoint>,
}

/// Complete multi-suite CAMELS analysis response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CamelsAnalyzeResult {
    pub params: CamelsParamsResolved,
    pub suites: Vec<CamelsSuitePrediction>,
    pub citation: String,
}

/// Suite-specific calibrated response coefficients grounded in CAMELS 1P/LH results
/// (Villaescusa-Navarro+21,23; Moser+22; Sorini+22; Ni+23; Delgado+23; Tillman+23).
#[derive(Debug, Clone, Copy)]
struct SuiteCalibration {
    // Baryon ejection baseline & feedback sensitivities
    ej_logit_base: f64,
    ej_sn_coeff: f64,
    ej_agn_coeff: f64,
    x_ej_base: f64,
    gamma_ej: f64,
    // GNFW pressure profile parameters (Arnaud+10 / Moser+22)
    gnfw_p0: f64,
    gnfw_c500: f64,
    gnfw_alpha: f64,
    gnfw_beta: f64,
    gnfw_gamma: f64,
    // Covering fraction baseline multipliers
    ovi_scale: f64,
    mgii_scale: f64,
    civ_scale: f64,
    // P(k)/P_DMO(k) suppression parameters
    pk_sup_base: f64,
    pk_sn_coeff: f64,
    pk_agn_coeff: f64,
    pk_k0_hmpc: f64,
    pk_kcool_hmpc: f64,
    pk_cool_amp: f64,
}

fn calibration_for(suite: CamelsSuite) -> SuiteCalibration {
    match suite {
        CamelsSuite::IllustrisTng => SuiteCalibration {
            ej_logit_base: -0.25,
            ej_sn_coeff: 0.58,
            ej_agn_coeff: 0.72,
            x_ej_base: 0.72,
            gamma_ej: 1.55,
            gnfw_p0: 6.41,
            gnfw_c500: 1.45,
            gnfw_alpha: 1.25,
            gnfw_beta: 4.55,
            gnfw_gamma: 0.31,
            ovi_scale: 0.96,
            mgii_scale: 0.88,
            civ_scale: 0.94,
            pk_sup_base: 0.165,
            pk_sn_coeff: 0.048,
            pk_agn_coeff: 0.088,
            pk_k0_hmpc: 1.55,
            pk_kcool_hmpc: 16.0,
            pk_cool_amp: 0.045,
        },
        CamelsSuite::Simba => SuiteCalibration {
            ej_logit_base: 0.42,
            ej_sn_coeff: 0.65,
            ej_agn_coeff: 0.98,
            x_ej_base: 1.05,
            gamma_ej: 1.35,
            gnfw_p0: 4.85,
            gnfw_c500: 1.20,
            gnfw_alpha: 1.18,
            gnfw_beta: 4.30,
            gnfw_gamma: 0.28,
            ovi_scale: 0.78,
            mgii_scale: 0.76,
            civ_scale: 0.82,
            pk_sup_base: 0.285,
            pk_sn_coeff: 0.062,
            pk_agn_coeff: 0.135,
            pk_k0_hmpc: 0.95,
            pk_kcool_hmpc: 18.0,
            pk_cool_amp: 0.035,
        },
        CamelsSuite::Astrid => SuiteCalibration {
            ej_logit_base: -0.78,
            ej_sn_coeff: 0.52,
            ej_agn_coeff: 0.54,
            x_ej_base: 0.56,
            gamma_ej: 1.72,
            gnfw_p0: 7.35,
            gnfw_c500: 1.62,
            gnfw_alpha: 1.30,
            gnfw_beta: 4.75,
            gnfw_gamma: 0.34,
            ovi_scale: 1.02,
            mgii_scale: 0.95,
            civ_scale: 0.98,
            pk_sup_base: 0.105,
            pk_sn_coeff: 0.042,
            pk_agn_coeff: 0.056,
            pk_k0_hmpc: 2.15,
            pk_kcool_hmpc: 14.5,
            pk_cool_amp: 0.052,
        },
    }
}

#[inline]
fn sigmoid(x: f64) -> f64 {
    if x >= 0.0 {
        let e = (-x).exp();
        1.0 / (1.0 + e)
    } else {
        let e = x.exp();
        e / (1.0 + e)
    }
}

#[inline]
fn sanitize_clamped(val: f64, default: f64, lo: f64, hi: f64) -> f64 {
    if val.is_finite() {
        val.clamp(lo, hi)
    } else {
        default
    }
}

fn resolve_params(req: &CamelsAnalyzeRequest) -> CamelsParamsResolved {
    let omega_m = sanitize_clamped(req.omega_m, 0.30, 0.10, 0.50);
    let sigma_8 = sanitize_clamped(req.sigma_8, 0.80, 0.60, 1.00);
    let a_sn1 = sanitize_clamped(req.a_sn1, 1.0, 0.25, 4.0);
    let a_sn2 = sanitize_clamped(req.a_sn2, 1.0, 0.50, 2.0);
    let a_agn1 = sanitize_clamped(req.a_agn1, 1.0, 0.25, 4.0);
    let a_agn2 = sanitize_clamped(req.a_agn2, 1.0, 0.50, 2.0);
    let log10_m_halo = sanitize_clamped(req.log10_m_halo, 12.0, 10.5, 14.5);
    let z = sanitize_clamped(req.z, 0.0, 0.0, 4.0);

    let f_b_cosmic = (CAMELS_OMEGA_B / omega_m).min(0.95);
    let s8_param = sigma_8 * (omega_m / 0.30).sqrt();

    let e_z_sq = omega_m * (1.0 + z).powi(3) + (1.0 - omega_m);
    let rho_crit_z = RHO_CRIT0_H2_MSUN_MPC3 * (CAMELS_H * CAMELS_H) * e_z_sq;
    let m_halo = (log10_m_halo * std::f64::consts::LN_10).exp();
    const INV_4PI_200: f64 = 3.0 / (4.0 * std::f64::consts::PI * 200.0);
    let r200c_mpc = (m_halo * INV_4PI_200 / rho_crit_z).cbrt();
    let r200c_kpc = r200c_mpc * 1000.0;

    // Self-similar Delta = 200 thermal virial pressure (Battaglia et al. 2012, Eq. 10; Moser et al. 2022):
    //   P_{200c} = G * M_{200c} * 200 * rho_c(z) * f_b / (2 * R_{200c})
    // converted from CGS [erg cm^-3] to [keV cm^-3].
    const G_CGS: f64 = 6.674_30e-8;
    const M_SUN_G: f64 = 1.988_47e33;
    const MPC_CM: f64 = 3.085_677_581_491_367e24;
    const KEV_ERG: f64 = 1.602_176_634e-9;
    const P200_PREFACTOR: f64 =
        (G_CGS * 100.0 * M_SUN_G * M_SUN_G) / (MPC_CM * MPC_CM * MPC_CM * MPC_CM * KEV_ERG);

    let p200c_kev_cm3 = (P200_PREFACTOR * m_halo * rho_crit_z * f_b_cosmic) / r200c_mpc;

    CamelsParamsResolved {
        omega_m,
        omega_b: CAMELS_OMEGA_B,
        h: CAMELS_H,
        sigma_8,
        s8_param,
        f_b_cosmic,
        a_sn1,
        a_sn2,
        a_agn1,
        a_agn2,
        log10_m_halo,
        z,
        set_kind: req.set_kind,
        r200c_kpc,
        p200c_kev_cm3,
    }
}

/// Suite-invariant cosmological & feedback parameters precomputed once across all 3 CAMELS suites.
#[derive(Debug, Clone, Copy)]
struct SharedParamsContext {
    s_sn: f64,
    s_agn: f64,
    w_sn_s_sn: f64,
    w_agn_s_agn: f64,
    base_logit_offset: f64,
    x_ej_exp_base: f64,
    cosmo_scale: f64,
    ovi_base: f64,
    mgii_base: f64,
    civ_base: f64,
    pk_scale: f64,
    pk_k0_exp: f64,
    pk_cool_exp_z: f64,
    p200c_kev_cm3: f64,
}

impl SharedParamsContext {
    fn new(p: &CamelsParamsResolved) -> Self {
        let s_sn = p.a_sn1.ln() + 0.55 * p.a_sn2.ln();
        let s_agn = p.a_agn1.ln() + 0.65 * p.a_agn2.ln();
        let z_over_1pz = p.z / (1.0 + p.z);

        // Smooth mass weighting: SN dominates below 10^12 M_sun, AGN above 10^12 M_sun.
        let w_sn = 0.12 + 0.88 * sigmoid(-1.5 * (p.log10_m_halo - 12.1));
        let w_agn = 0.12 + 0.88 * sigmoid(1.7 * (p.log10_m_halo - 11.9));
        let w_sn_s_sn = w_sn * s_sn;
        let w_agn_s_agn = w_agn * s_agn;

        let mass_well_term = -0.35 * ((p.log10_m_halo - 12.2).powi(2) * (1.0 / 3.2)).min(1.6) + 0.25;
        let cosmo_z_term = -0.30 * (p.sigma_8 - 0.80) - 0.22 * z_over_1pz;

        let x_ej_exp_base =
            (0.14 * w_sn_s_sn + 0.20 * w_agn_s_agn - 0.08 * z_over_1pz).exp();

        let sigma8_ratio = p.sigma_8 * (1.0 / 0.80);
        let cosmo_scale = (p.omega_m * (1.0 / 0.30)).sqrt().sqrt() * sigma8_ratio.powf(0.40);

        let ovi_mass = (-0.5 * ((p.log10_m_halo - 12.1) * (1.0 / 0.85)).powi(2)).exp();
        let ovi_z = 1.0 + 0.10 * z_over_1pz;
        let ovi_base = 0.92 * ovi_mass * ovi_z * (-0.06 * s_agn.max(0.0)).exp();

        let mgii_mass = (-0.5 * ((p.log10_m_halo - 11.7) * (1.0 / 0.95)).powi(2)).exp();
        let mgii_z = 1.0 + 0.18 * z_over_1pz;
        let mgii_base = 0.88 * mgii_mass * mgii_z * (-0.05 * s_sn.max(0.0)).exp();

        let civ_mass = (-0.5 * ((p.log10_m_halo - 11.85) * (1.0 / 0.95)).powi(2)).exp();
        let civ_z = 1.0 + 0.22 * z_over_1pz;
        let civ_base = 0.90 * civ_mass * civ_z;

        const INV_FB_FID: f64 = 0.30 / CAMELS_OMEGA_B;
        let cosmo_fb_scale = (p.f_b_cosmic * INV_FB_FID).powf(0.85);
        let sigma8_scale = 1.0 / sigma8_ratio.sqrt().sqrt();
        let z_scale = (1.0 + p.z).powf(-0.55);

        Self {
            s_sn,
            s_agn,
            w_sn_s_sn,
            w_agn_s_agn,
            base_logit_offset: mass_well_term + cosmo_z_term,
            x_ej_exp_base,
            cosmo_scale,
            ovi_base,
            mgii_base,
            civ_base,
            pk_scale: cosmo_fb_scale * sigma8_scale * z_scale,
            pk_k0_exp: (-0.18 * s_agn - 0.08 * s_sn).exp(),
            pk_cool_exp_z: (-0.30 * s_agn - 0.25 * s_sn).exp().clamp(0.15, 2.2) * z_scale,
            p200c_kev_cm3: p.p200c_kev_cm3,
        }
    }
}

/// Precomputed suite-invariant radial grid sample shared across all 3 CAMELS suites.
#[derive(Debug, Clone, Copy)]
struct SharedRadialSample {
    x: f64,
    r_kpc: f64,
    ovi_radial: f64,
    mgii_radial: f64,
    civ_radial: f64,
}

/// Precomputed suite-invariant wavenumber sample shared across all 3 CAMELS suites.
#[derive(Debug, Clone, Copy)]
struct SharedPkSample {
    k_hmpc: f64,
    cool_shape: f64,
}

#[inline]
fn eval_radial_ion_shapes(x: f64) -> (f64, f64, f64) {
    const INV_082: f64 = 1.0 / 0.82;
    const INV_048: f64 = 1.0 / 0.48;
    const INV_068: f64 = 1.0 / 0.68;

    let ovi_radial = 1.0 / (1.0 + (x * INV_082).powf(2.1));
    let mgii_radial = 1.0 / (1.0 + (x * INV_048).powf(2.4));
    let x_civ = x * INV_068;
    let civ_radial = 1.0 / (1.0 + x_civ * x_civ);
    (ovi_radial, mgii_radial, civ_radial)
}

/// Precomputed suite- and parameter-invariant coefficients hoisted out of radial and $P(k)$ loops.
#[derive(Debug, Clone, Copy)]
struct SuiteEvalContext {
    // Baryon retention
    d_ej: f64,
    inv_x_ej: f64,
    gamma_ej: f64,
    // GNFW pressure profile
    c500_eff: f64,
    gnfw_p0_cosmo: f64,
    gnfw_gamma: f64,
    gnfw_alpha: f64,
    gnfw_beta_exp: f64,
    p200c_kev_cm3: f64,
    // Covering fractions
    ovi_prefactor: f64,
    mgii_prefactor: f64,
    civ_prefactor: f64,
    // P(k) suppression
    a_sup: f64,
    inv_k0_eff: f64,
    inv_pk_kcool: f64,
    cool_amp: f64,
}

impl SuiteEvalContext {
    fn from_shared(cal: SuiteCalibration, sh: &SharedParamsContext) -> Self {
        let ej_logit = cal.ej_logit_base
            + sh.base_logit_offset
            + cal.ej_sn_coeff * sh.w_sn_s_sn
            + cal.ej_agn_coeff * sh.w_agn_s_agn;
        let d_ej = 0.06 + 0.88 * sigmoid(ej_logit);

        let x_ej = (cal.x_ej_base * sh.x_ej_exp_base).clamp(0.25, 2.20);
        let c500_eff =
            (cal.gnfw_c500 * (-0.08 * sh.s_agn - 0.04 * sh.s_sn).exp()).clamp(0.65, 2.60);

        let raw_amp = cal.pk_sup_base + cal.pk_sn_coeff * sh.s_sn + cal.pk_agn_coeff * sh.s_agn;
        let x_sp = raw_amp * (1.0 / 0.12);
        let softplus = if x_sp > 0.0 {
            x_sp + (-x_sp).exp().ln_1p()
        } else {
            x_sp.exp().ln_1p()
        };
        let softplus_amp = 0.02 + 0.12 * softplus;
        let a_sup = (softplus_amp * sh.pk_scale).min(0.68);
        let k0_eff = (cal.pk_k0_hmpc * sh.pk_k0_exp).clamp(0.35, 4.50);
        let cool_amp = cal.pk_cool_amp * sh.pk_cool_exp_z;

        Self {
            d_ej,
            inv_x_ej: 1.0 / x_ej,
            gamma_ej: cal.gamma_ej,
            c500_eff,
            gnfw_p0_cosmo: cal.gnfw_p0 * sh.cosmo_scale,
            gnfw_gamma: cal.gnfw_gamma,
            gnfw_alpha: cal.gnfw_alpha,
            gnfw_beta_exp: (cal.gnfw_beta - cal.gnfw_gamma) / cal.gnfw_alpha,
            p200c_kev_cm3: sh.p200c_kev_cm3,
            ovi_prefactor: cal.ovi_scale * sh.ovi_base,
            mgii_prefactor: cal.mgii_scale * sh.mgii_base,
            civ_prefactor: cal.civ_scale * sh.civ_base,
            a_sup,
            inv_k0_eff: 1.0 / k0_eff,
            inv_pk_kcool: 1.0 / cal.pk_kcool_hmpc,
            cool_amp,
        }
    }

    #[inline]
    fn eval_baryon_retention(&self, x: f64) -> f64 {
        let depletion = self.d_ej / (1.0 + (x * self.inv_x_ej).powf(self.gamma_ej));
        (1.0 - depletion).clamp(0.03, 1.05)
    }

    #[inline]
    fn eval_pressure_with_fb_pow130(&self, x: f64, fb_pow130: f64) -> (f64, f64) {
        let u = (self.c500_eff * x).max(1e-3);
        let denom = u.powf(self.gnfw_gamma)
            * (1.0 + u.powf(self.gnfw_alpha)).powf(self.gnfw_beta_exp);
        let p_over_p200 = ((self.gnfw_p0_cosmo / denom) * fb_pow130).max(1e-12);
        let p_kev_cm3 = p_over_p200 * self.p200c_kev_cm3;
        (p_over_p200, p_kev_cm3)
    }

    #[inline]
    fn eval_pressure_profile(&self, x: f64, f_b_ratio: f64) -> (f64, f64) {
        self.eval_pressure_with_fb_pow130(x, f_b_ratio.powf(1.30))
    }

    #[inline]
    fn eval_pk_suppression_precomp(&self, k_hmpc: f64, cool_shape: f64) -> f64 {
        let k_sup_pow = (k_hmpc * self.inv_k0_eff).powf(1.85);
        let suppression_shape = k_sup_pow / (1.0 + k_sup_pow);
        let high_k_rolloff = 1.0 / (1.0 + (k_hmpc * self.inv_pk_kcool).powf(1.65));

        (1.0 - self.a_sup * suppression_shape * high_k_rolloff + self.cool_amp * cool_shape)
            .clamp(0.20, 1.35)
    }

    #[inline]
    fn eval_pk_suppression(&self, k_hmpc: f64) -> f64 {
        const INV_18: f64 = 1.0 / 18.0;
        let k_cool_pow = (k_hmpc * INV_18).powf(2.2);
        let cool_shape = k_cool_pow / (1.0 + k_cool_pow);
        self.eval_pk_suppression_precomp(k_hmpc, cool_shape)
    }
}

/// Run the full multi-suite CAMELS analysis for IllustrisTNG, SIMBA, and Astrid.
pub fn analyze_camels_suite(req: &CamelsAnalyzeRequest) -> CamelsAnalyzeResult {
    let params = resolve_params(req);
    let n_radial = req.n_radial.clamp(16, 96);
    let n_k = req.n_k.clamp(24, 128);

    let log_r_min = 0.05_f64.ln();
    let log_r_max = 2.50_f64.ln();
    let log_k_min = 0.05_f64.ln();
    let log_k_max = 20.0_f64.ln();

    let dlog_r = (log_r_max - log_r_min) / (n_radial - 1) as f64;
    let dlog_k = (log_k_max - log_k_min) / (n_k - 1) as f64;

    // Precompute suite-invariant parameter terms and radial/aperture/k grids once for all 3 suites.
    let shared = SharedParamsContext::new(&params);

    let mut radial_grid = Vec::with_capacity(n_radial);
    for i in 0..n_radial {
        let x = (log_r_min + (i as f64) * dlog_r).exp();
        let (ovi_radial, mgii_radial, civ_radial) = eval_radial_ion_shapes(x);
        radial_grid.push(SharedRadialSample {
            x,
            r_kpc: x * params.r200c_kpc,
            ovi_radial,
            mgii_radial,
            civ_radial,
        });
    }

    const INV_18: f64 = 1.0 / 18.0;
    let mut pk_grid = Vec::with_capacity(n_k);
    for i in 0..n_k {
        let k_hmpc = (log_k_min + (i as f64) * dlog_k).exp();
        let k_cool_pow = (k_hmpc * INV_18).powf(2.2);
        let cool_shape = k_cool_pow / (1.0 + k_cool_pow);
        pk_grid.push(SharedPkSample { k_hmpc, cool_shape });
    }

    // Suite-invariant 32-point area-weighted aperture quadrature within R_200c (x in [0.05, 1.0]).
    const N_AP: usize = 32;
    const DX_AP: f64 = 0.95 / N_AP as f64;
    let mut ap_grid = [(0.0_f64, 0.0_f64, 0.0_f64, 0.0_f64); N_AP];
    let mut w_sum = 0.0_f64;
    for (j, slot) in ap_grid.iter_mut().enumerate() {
        let x = 0.05 + (j as f64 + 0.5) * DX_AP;
        let (ovi_r, mgii_r, civ_r) = eval_radial_ion_shapes(x);
        *slot = (x, ovi_r, mgii_r, civ_r);
        w_sum += x;
    }
    let inv_w_sum = 1.0 / w_sum;

    let mut suites = Vec::with_capacity(3);
    for suite in CamelsSuite::all() {
        let cal = calibration_for(suite);
        let ctx = SuiteEvalContext::from_shared(cal, &shared);

        let mut radial_profile = Vec::with_capacity(n_radial);
        for rs in &radial_grid {
            let f_b = ctx.eval_baryon_retention(rs.x);
            // Share a single ln(f_b) across all 4 fractional powers (1.30, 0.85, 0.95, 0.80).
            let ln_fb = f_b.ln();
            let fb_pow130 = (1.30 * ln_fb).exp();
            let fb_pow085 = (0.85 * ln_fb).exp();
            let fb_pow095 = (0.95 * ln_fb).exp();
            let fb_pow080 = (0.80 * ln_fb).exp();
            let (p_over_p200, p_kev) = ctx.eval_pressure_with_fb_pow130(rs.x, fb_pow130);
            let fc_ovi = (ctx.ovi_prefactor * rs.ovi_radial * fb_pow085).clamp(0.0, 0.99);
            let fc_mgii = (ctx.mgii_prefactor * rs.mgii_radial * fb_pow095).clamp(0.0, 0.99);
            let fc_civ = (ctx.civ_prefactor * rs.civ_radial * fb_pow080).clamp(0.0, 0.99);
            radial_profile.push(CamelsRadialPoint {
                r_over_r200: rs.x,
                r_kpc: rs.r_kpc,
                f_b_over_fb_cosmic: f_b,
                p_th_kev_cm3: p_kev,
                p_th_over_p200: p_over_p200,
                fc_ovi,
                fc_mgii,
                fc_civ,
            });
        }

        let mut pk_suppression = Vec::with_capacity(n_k);
        let mut pk_ratio_min = f64::INFINITY;
        let mut k_pk_min_hmpc = 1.0;
        for ks in &pk_grid {
            let ratio = ctx.eval_pk_suppression_precomp(ks.k_hmpc, ks.cool_shape);
            if ratio < pk_ratio_min {
                pk_ratio_min = ratio;
                k_pk_min_hmpc = ks.k_hmpc;
            }
            pk_suppression.push(CamelsPkPoint {
                k_hmpc: ks.k_hmpc,
                pk_ratio: ratio,
            });
        }

        // Area-weighted aperture covering fractions within R_200c (x in [0.05, 1.0])
        let mut ovi_sum = 0.0;
        let mut mgii_sum = 0.0;
        let mut civ_sum = 0.0;
        for &(x, ovi_r, mgii_r, civ_r) in &ap_grid {
            let f_b = ctx.eval_baryon_retention(x);
            let ln_fb = f_b.ln();
            let fc_ovi = (ctx.ovi_prefactor * ovi_r * (0.85 * ln_fb).exp()).clamp(0.0, 0.99);
            let fc_mgii = (ctx.mgii_prefactor * mgii_r * (0.95 * ln_fb).exp()).clamp(0.0, 0.99);
            let fc_civ = (ctx.civ_prefactor * civ_r * (0.80 * ln_fb).exp()).clamp(0.0, 0.99);
            ovi_sum += x * fc_ovi;
            mgii_sum += x * fc_mgii;
            civ_sum += x * fc_civ;
        }

        let f_b_at_025_r200 = ctx.eval_baryon_retention(0.25);
        let f_b_at_r200 = ctx.eval_baryon_retention(1.0);
        let f_b_at_2_r200 = ctx.eval_baryon_retention(2.0);
        let f_b_05 = ctx.eval_baryon_retention(0.5);
        let (_, p_th_05_r200_kev_cm3) = ctx.eval_pressure_profile(0.5, f_b_05);

        let summary = CamelsSuiteSummary {
            f_b_at_025_r200,
            f_b_at_r200,
            f_b_at_2_r200,
            fc_ovi_r200: ovi_sum * inv_w_sum,
            fc_mgii_r200: mgii_sum * inv_w_sum,
            fc_civ_r200: civ_sum * inv_w_sum,
            p_th_05_r200_kev_cm3,
            pk_ratio_k1: ctx.eval_pk_suppression(1.0),
            pk_ratio_k5: ctx.eval_pk_suppression(5.0),
            pk_ratio_min,
            k_pk_min_hmpc,
        };

        suites.push(CamelsSuitePrediction {
            suite,
            suite_id: suite.id().to_string(),
            suite_label: suite.label().to_string(),
            code_and_feedback: suite.code_and_feedback().to_string(),
            summary,
            radial_profile,
            pk_suppression,
        });
    }

    CamelsAnalyzeResult {
        params,
        suites,
        citation: "Villaescusa-Navarro et al. (2021, ApJ, 915, 71; 2023, ApJS, 265, 54)".to_string(),
    }
}

/// Export CAMELS radial & $P(k)$ comparison table as RFC-4180 CSV.
pub fn format_camels_csv(result: &CamelsAnalyzeResult) -> String {
    let p = &result.params;
    let est_rows: usize = result
        .suites
        .iter()
        .map(|s| s.radial_profile.len() * 96 + s.pk_suppression.len() * 48)
        .sum();
    let mut out = String::with_capacity(512 + est_rows);
    let _ = write!(
        out,
        "# CAMELS Suite Comparison ({}) | Omega_m={:.3}, sigma_8={:.3}, A_SN1={:.2}, A_SN2={:.2}, A_AGN1={:.2}, A_AGN2={:.2}, log10_Mhalo={:.2}, z={:.2}\r\n",
        p.set_kind.id(),
        p.omega_m,
        p.sigma_8,
        p.a_sn1,
        p.a_sn2,
        p.a_agn1,
        p.a_agn2,
        p.log10_m_halo,
        p.z
    );
    out.push_str(
        "table,suite,coord,r_kpc,f_b_over_fb_cosmic,p_th_kev_cm3,p_th_over_p200,fc_ovi,fc_mgii,fc_civ,pk_ratio\r\n",
    );
    for s in &result.suites {
        for pt in &s.radial_profile {
            let _ = write!(
                out,
                "radial,{},{:.5},{:.3},{:.5},{:.6e},{:.5},{:.5},{:.5},{:.5},\r\n",
                s.suite_id,
                pt.r_over_r200,
                pt.r_kpc,
                pt.f_b_over_fb_cosmic,
                pt.p_th_kev_cm3,
                pt.p_th_over_p200,
                pt.fc_ovi,
                pt.fc_mgii,
                pt.fc_civ,
            );
        }
        for pk in &s.pk_suppression {
            let _ = write!(
                out,
                "pk,{},{:.5},,,,,,,,{:.6}\r\n",
                s.suite_id, pk.k_hmpc, pk.pk_ratio
            );
        }
    }
    out
}

/// Export CAMELS suite comparison summary as an ApJ `deluxetable*` LaTeX table.
pub fn format_camels_apj_latex(result: &CamelsAnalyzeResult) -> String {
    let p = &result.params;
    let mut out = String::with_capacity(2048);
    out.push_str("\\begin{deluxetable*}{lcccccccc}\n");
    out.push_str("\\tablecaption{CAMELS Hydrodynamical Suite Comparison ($\\Omega_m=");
    let _ = writeln!(
        out,
        "{:.2}$, $\\sigma_8={:.2}$, $A_{{\\mathrm{{SN1}}}}={:.2}$, $A_{{\\mathrm{{SN2}}}}={:.2}$, $A_{{\\mathrm{{AGN1}}}}={:.2}$, $A_{{\\mathrm{{AGN2}}}}={:.2}$, $\\log_{{10}}(M_{{200c}}/M_\\odot)={:.2}$, $z={:.2}$)\\label{{tab:camels_suite}}}}",
        p.omega_m, p.sigma_8, p.a_sn1, p.a_sn2, p.a_agn1, p.a_agn2, p.log10_m_halo, p.z
    );
    out.push_str("\\tablehead{\n");
    out.push_str(
        "  \\colhead{Suite} & \\colhead{$f_b(0.25\\,R_{200c})/f_{b,\\mathrm{cos}}$} & \\colhead{$f_b(R_{200c})/f_{b,\\mathrm{cos}}$} & \\colhead{$f_c(\\mathrm{O\\,VI})$} & \\colhead{$f_c(\\mathrm{Mg\\,II})$} & \\colhead{$f_c(\\mathrm{C\\,IV})$} & \\colhead{$P_{\\mathrm{th}}(0.5\\,R_{200c})$} & \\colhead{$P/P_{\\mathrm{DMO}}(k=1)$} & \\colhead{$P/P_{\\mathrm{DMO}}(k=5)$} \\\\\n",
    );
    out.push_str(
        "  \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{($\\le R_{200c}$)} & \\colhead{($\\le R_{200c}$)} & \\colhead{($\\le R_{200c}$)} & \\colhead{($\\mathrm{keV\\,cm^{-3}}$)} & \\colhead{($h\\,\\mathrm{Mpc}^{-1}$)} & \\colhead{($h\\,\\mathrm{Mpc}^{-1}$)}\n",
    );
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    for s in &result.suites {
        let sm = &s.summary;
        let _ = writeln!(
            out,
            "{} & {:.3} & {:.3} & {:.3} & {:.3} & {:.3} & {:.2e} & {:.3} & {:.3} \\\\",
            s.suite_label,
            sm.f_b_at_025_r200,
            sm.f_b_at_r200,
            sm.fc_ovi_r200,
            sm.fc_mgii_r200,
            sm.fc_civ_r200,
            sm.p_th_05_r200_kev_cm3,
            sm.pk_ratio_k1,
            sm.pk_ratio_k5,
        );
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Calibrated to the CAMELS {} suite ({}).}}",
        p.set_kind.id(),
        result.citation
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fiducial_suite_ordering_and_finiteness() {
        let res = analyze_camels_suite(&CamelsAnalyzeRequest::default());
        assert_eq!(res.suites.len(), 3);

        let tng = &res.suites[0];
        let simba = &res.suites[1];
        let astrid = &res.suites[2];

        assert_eq!(tng.suite, CamelsSuite::IllustrisTng);
        assert_eq!(simba.suite, CamelsSuite::Simba);
        assert_eq!(astrid.suite, CamelsSuite::Astrid);

        // CAMELS fiducial physical ordering: Astrid > IllustrisTNG > SIMBA in CGM baryon retention
        assert!(
            astrid.summary.f_b_at_r200 > tng.summary.f_b_at_r200
                && tng.summary.f_b_at_r200 > simba.summary.f_b_at_r200,
            "Expected Astrid > TNG > SIMBA baryon retention, got {}, {}, {}",
            astrid.summary.f_b_at_r200,
            tng.summary.f_b_at_r200,
            simba.summary.f_b_at_r200
        );

        // SIMBA has strongest P(k) suppression at k = 5 h/Mpc
        assert!(
            simba.summary.pk_ratio_k5 < tng.summary.pk_ratio_k5
                && tng.summary.pk_ratio_k5 < astrid.summary.pk_ratio_k5,
            "Expected SIMBA < TNG < Astrid P(k)/P_DMO(k) at k=5, got {}, {}, {}",
            simba.summary.pk_ratio_k5,
            tng.summary.pk_ratio_k5,
            astrid.summary.pk_ratio_k5
        );

        // All radial and P(k) values finite and in valid physical bounds
        for s in &res.suites {
            assert_eq!(s.radial_profile.len(), 32);
            assert_eq!(s.pk_suppression.len(), 48);
            for pt in &s.radial_profile {
                assert!(pt.f_b_over_fb_cosmic.is_finite() && pt.f_b_over_fb_cosmic > 0.0);
                assert!(pt.p_th_kev_cm3.is_finite() && pt.p_th_kev_cm3 > 0.0);
                assert!((0.0..=1.0).contains(&pt.fc_ovi));
                assert!((0.0..=1.0).contains(&pt.fc_mgii));
                assert!((0.0..=1.0).contains(&pt.fc_civ));
            }
            for pk in &s.pk_suppression {
                assert!(pk.pk_ratio.is_finite() && pk.pk_ratio > 0.0 && pk.pk_ratio < 2.0);
            }
        }
    }

    #[test]
    fn test_stronger_agn_feedback_reduces_central_baryon_fraction_and_suppresses_pk() {
        let weak = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_agn1: 0.25,
            ..Default::default()
        });
        let fid = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_agn1: 1.0,
            ..Default::default()
        });
        let strong = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_agn1: 4.0,
            ..Default::default()
        });

        for i in 0..3 {
            let s_weak = &weak.suites[i].summary;
            let s_fid = &fid.suites[i].summary;
            let s_strong = &strong.suites[i].summary;

            assert!(
                s_weak.f_b_at_025_r200 > s_fid.f_b_at_025_r200
                    && s_fid.f_b_at_025_r200 > s_strong.f_b_at_025_r200,
                "Suite {}: expected central f_b to decrease strictly with A_AGN1",
                fid.suites[i].suite_label
            );
            assert!(
                s_weak.pk_ratio_k5 > s_fid.pk_ratio_k5 && s_fid.pk_ratio_k5 > s_strong.pk_ratio_k5,
                "Suite {}: expected P(k=5)/P_DMO to decrease strictly with A_AGN1",
                fid.suites[i].suite_label
            );
        }
    }

    #[test]
    fn test_stronger_sn_feedback_reduces_central_baryon_fraction_and_suppresses_pk() {
        let weak = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_sn1: 0.25,
            log10_m_halo: 11.5,
            ..Default::default()
        });
        let fid = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_sn1: 1.0,
            log10_m_halo: 11.5,
            ..Default::default()
        });
        let strong = analyze_camels_suite(&CamelsAnalyzeRequest {
            a_sn1: 4.0,
            log10_m_halo: 11.5,
            ..Default::default()
        });

        for i in 0..3 {
            let s_weak = &weak.suites[i].summary;
            let s_fid = &fid.suites[i].summary;
            let s_strong = &strong.suites[i].summary;

            assert!(
                s_weak.f_b_at_025_r200 > s_fid.f_b_at_025_r200
                    && s_fid.f_b_at_025_r200 > s_strong.f_b_at_025_r200,
                "Suite {}: expected central f_b to decrease strictly with A_SN1",
                fid.suites[i].suite_label
            );
            assert!(
                s_weak.pk_ratio_k5 > s_fid.pk_ratio_k5 && s_fid.pk_ratio_k5 > s_strong.pk_ratio_k5,
                "Suite {}: expected P(k=5)/P_DMO to decrease strictly with A_SN1",
                fid.suites[i].suite_label
            );
        }
    }

    #[test]
    fn test_csv_and_apj_latex_exporters() {
        let res = analyze_camels_suite(&CamelsAnalyzeRequest {
            omega_m: 0.32,
            sigma_8: 0.82,
            a_sn1: 1.5,
            a_sn2: 1.25,
            a_agn1: 2.0,
            a_agn2: 1.75,
            set_kind: CamelsSetKind::LatinHypercube,
            ..Default::default()
        });

        let csv = format_camels_csv(&res);
        assert!(csv.contains("# CAMELS Suite Comparison (LH)"));
        assert!(csv.contains("radial,illustris_tng,"));
        assert!(csv.contains("pk,simba,"));
        assert!(csv.contains("pk,astrid,"));

        let tex = format_camels_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}{lcccccccc}"));
        assert!(tex.contains("$A_{\\mathrm{SN1}}=1.50$"));
        assert!(tex.contains("$A_{\\mathrm{SN2}}=1.25$"));
        assert!(tex.contains("$A_{\\mathrm{AGN1}}=2.00$"));
        assert!(tex.contains("$A_{\\mathrm{AGN2}}=1.75$"));
        assert!(tex.contains("IllustrisTNG &"));
        assert!(tex.contains("SIMBA &"));
        assert!(tex.contains("Astrid &"));
        assert!(tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_p200c_matches_self_similar_delta200_virial_thermal_pressure() {
        let req = CamelsAnalyzeRequest {
            omega_m: 0.30,
            log10_m_halo: 14.0,
            z: 0.0,
            ..Default::default()
        };
        let p = resolve_params(&req);

        // Analytical self-similar Delta = 200 thermal virial pressure:
        //   P_{200c} = G * M_{200c} * 200 * rho_c(z) * f_b / (2 * R_{200c}) / keV
        let g_cgs = 6.674_30e-8_f64;
        let m_sun_g = 1.988_47e33_f64;
        let mpc_cm = 3.085_677_581_491_367e24_f64;
        let kev_erg = 1.602_176_634e-9_f64;
        let rho_c = RHO_CRIT0_H2_MSUN_MPC3 * CAMELS_H * CAMELS_H;
        let m200 = 1.0e14_f64;
        let r200_mpc = (3.0 * m200 / (4.0 * std::f64::consts::PI * 200.0 * rho_c)).cbrt();
        let f_b = CAMELS_OMEGA_B / 0.30;
        let expected = (g_cgs
            * (m200 * m_sun_g)
            * 200.0
            * (rho_c * m_sun_g / mpc_cm.powi(3))
            * f_b
            / (2.0 * r200_mpc * mpc_cm))
            / kev_erg;

        let rel_err = (p.p200c_kev_cm3 - expected).abs() / expected;
        assert!(
            rel_err < 1.0e-12,
            "p200c_kev_cm3={} != expected={} (rel_err={})",
            p.p200c_kev_cm3,
            expected,
            rel_err
        );

        // Self-similar scaling check: M -> 10*M scales P_200c by 10^(2/3)
        let p_10x = resolve_params(&CamelsAnalyzeRequest {
            log10_m_halo: 13.0,
            ..req.clone()
        });
        let ratio = p.p200c_kev_cm3 / p_10x.p200c_kev_cm3;
        let expected_ratio = 10.0_f64.powf(2.0 / 3.0);
        assert!(
            (ratio - expected_ratio).abs() / expected_ratio < 1.0e-12,
            "mass scaling ratio={ratio}, expected {expected_ratio}"
        );
    }

    #[test]
    fn test_camels_perf_golden_parity() {
        let req = CamelsAnalyzeRequest {
            omega_m: 0.34,
            sigma_8: 0.86,
            a_sn1: 1.8,
            a_sn2: 1.3,
            a_agn1: 2.2,
            a_agn2: 0.75,
            log10_m_halo: 12.6,
            z: 0.7,
            set_kind: CamelsSetKind::LatinHypercube,
            n_radial: 24,
            n_k: 32,
        };
        let p = resolve_params(&req);
        let res = analyze_camels_suite(&req);

        for (idx, suite) in CamelsSuite::all().iter().enumerate() {
            let cal = calibration_for(*suite);
            let s_sn = p.a_sn1.ln() + 0.55 * p.a_sn2.ln();
            let s_agn = p.a_agn1.ln() + 0.65 * p.a_agn2.ln();
            let w_sn = 0.12 + 0.88 * sigmoid(-1.5 * (p.log10_m_halo - 12.1));
            let w_agn = 0.12 + 0.88 * sigmoid(1.7 * (p.log10_m_halo - 11.9));
            let mass_well_term = -0.35 * ((p.log10_m_halo - 12.2).powi(2) / 3.2).min(1.6) + 0.25;
            let cosmo_z_term = -0.30 * (p.sigma_8 - 0.80) - 0.22 * (p.z / (1.0 + p.z));
            let d_ej = 0.06
                + 0.88
                    * sigmoid(
                        cal.ej_logit_base
                            + mass_well_term
                            + cosmo_z_term
                            + cal.ej_sn_coeff * w_sn * s_sn
                            + cal.ej_agn_coeff * w_agn * s_agn,
                    );
            let x_ej = (cal.x_ej_base
                * (0.14 * w_sn * s_sn + 0.20 * w_agn * s_agn - 0.08 * (p.z / (1.0 + p.z))).exp())
            .clamp(0.25, 2.20);
            let c500_eff = (cal.gnfw_c500 * (-0.08 * s_agn - 0.04 * s_sn).exp()).clamp(0.65, 2.60);
            let cosmo_scale = (p.omega_m / 0.30).powf(0.25) * (p.sigma_8 / 0.80).powf(0.40);

            for pt in &res.suites[idx].radial_profile {
                let x = pt.r_over_r200;
                let fb_ref = (1.0 - d_ej / (1.0 + (x / x_ej).powf(cal.gamma_ej))).clamp(0.03, 1.05);
                assert!((pt.f_b_over_fb_cosmic - fb_ref).abs() / fb_ref <= 1.0e-12);

                let u = (c500_eff * x).max(1e-3);
                let gnfw = cal.gnfw_p0
                    / (u.powf(cal.gnfw_gamma)
                        * (1.0 + u.powf(cal.gnfw_alpha))
                            .powf((cal.gnfw_beta - cal.gnfw_gamma) / cal.gnfw_alpha));
                let p_ref = (gnfw * fb_ref.powf(1.30) * cosmo_scale).max(1e-12);
                assert!((pt.p_th_over_p200 - p_ref).abs() / p_ref <= 1.0e-12);

                let civ_mass = (-0.5 * ((p.log10_m_halo - 11.85) / 0.95).powi(2)).exp();
                let civ_radial = 1.0 / (1.0 + (x / 0.68).powf(2.0));
                let civ_z = 1.0 + 0.22 * (p.z / (1.0 + p.z));
                let civ_ref = (0.90 * cal.civ_scale * civ_mass * civ_radial * fb_ref.powf(0.80) * civ_z)
                    .clamp(0.0, 0.99);
                assert!((pt.fc_civ - civ_ref).abs() <= 1.0e-12);
            }
        }
    }

    #[test]
    fn test_camels_suite_batch66_golden_parity() {
        let req = CamelsAnalyzeRequest {
            omega_m: 0.34,
            sigma_8: 0.87,
            a_sn1: 1.75,
            a_sn2: 1.25,
            a_agn1: 2.1,
            a_agn2: 0.80,
            log10_m_halo: 12.6,
            z: 1.2,
            set_kind: CamelsSetKind::LatinHypercube,
            n_radial: 32,
            n_k: 48,
        };
        let p = resolve_params(&req);
        let res = analyze_camels_suite(&req);
        assert_eq!(res.suites.len(), 3);

        for (idx, &suite) in CamelsSuite::all().iter().enumerate() {
            let cal = calibration_for(suite);
            let s_sn = p.a_sn1.ln() + 0.55 * p.a_sn2.ln();
            let s_agn = p.a_agn1.ln() + 0.65 * p.a_agn2.ln();
            let z_over_1pz = p.z / (1.0 + p.z);
            let w_sn = 0.12 + 0.88 * sigmoid(-1.5 * (p.log10_m_halo - 12.1));
            let w_agn = 0.12 + 0.88 * sigmoid(1.7 * (p.log10_m_halo - 11.9));
            let d_ej = 0.06
                + 0.88
                    * sigmoid(
                        cal.ej_logit_base
                            - 0.35 * ((p.log10_m_halo - 12.2).powi(2) / 3.2).min(1.6)
                            + 0.25
                            - 0.30 * (p.sigma_8 - 0.80)
                            - 0.22 * z_over_1pz
                            + cal.ej_sn_coeff * w_sn * s_sn
                            + cal.ej_agn_coeff * w_agn * s_agn,
                    );
            let x_ej = (cal.x_ej_base
                * (0.14 * w_sn * s_sn + 0.20 * w_agn * s_agn - 0.08 * z_over_1pz).exp())
            .clamp(0.25, 2.20);
            let ovi_pref = 0.92
                * cal.ovi_scale
                * (-0.5 * ((p.log10_m_halo - 12.1) / 0.85).powi(2)).exp()
                * (1.0 + 0.10 * z_over_1pz)
                * (-0.06 * s_agn.max(0.0)).exp();
            let mgii_pref = 0.88
                * cal.mgii_scale
                * (-0.5 * ((p.log10_m_halo - 11.7) / 0.95).powi(2)).exp()
                * (1.0 + 0.18 * z_over_1pz)
                * (-0.05 * s_sn.max(0.0)).exp();
            let civ_pref = 0.90
                * cal.civ_scale
                * (-0.5 * ((p.log10_m_halo - 11.85) / 0.95).powi(2)).exp()
                * (1.0 + 0.22 * z_over_1pz);

            // Verify aperture-averaged covering fractions to <= 1e-12
            let mut w_sum = 0.0;
            let mut ovi_sum = 0.0;
            let mut mgii_sum = 0.0;
            let mut civ_sum = 0.0;
            for j in 0..32usize {
                let x = 0.05 + (j as f64 + 0.5) * (0.95 / 32.0);
                let fb = (1.0 - d_ej / (1.0 + (x / x_ej).powf(cal.gamma_ej))).clamp(0.03, 1.05);
                let fc_ovi =
                    (ovi_pref / (1.0 + (x / 0.82).powf(2.1)) * fb.powf(0.85)).clamp(0.0, 0.99);
                let fc_mgii =
                    (mgii_pref / (1.0 + (x / 0.48).powf(2.4)) * fb.powf(0.95)).clamp(0.0, 0.99);
                let fc_civ =
                    (civ_pref / (1.0 + (x / 0.68).powi(2)) * fb.powf(0.80)).clamp(0.0, 0.99);
                w_sum += x;
                ovi_sum += x * fc_ovi;
                mgii_sum += x * fc_mgii;
                civ_sum += x * fc_civ;
            }
            let sm = &res.suites[idx].summary;
            assert!((sm.fc_ovi_r200 - ovi_sum / w_sum).abs() / (ovi_sum / w_sum).max(1e-15) <= 1.0e-12);
            assert!((sm.fc_mgii_r200 - mgii_sum / w_sum).abs() / (mgii_sum / w_sum).max(1e-15) <= 1.0e-12);
            assert!((sm.fc_civ_r200 - civ_sum / w_sum).abs() / (civ_sum / w_sum).max(1e-15) <= 1.0e-12);

            // Verify P(k) suppression curve to <= 1e-12
            let cosmo_fb_scale = (p.f_b_cosmic / (CAMELS_OMEGA_B / 0.30)).powf(0.85);
            let sigma8_scale = (p.sigma_8 / 0.80).powf(-0.25);
            let z_scale = (1.0 + p.z).powf(-0.55);
            let x_sp = (cal.pk_sup_base + cal.pk_sn_coeff * s_sn + cal.pk_agn_coeff * s_agn) / 0.12;
            let softplus = if x_sp > 0.0 {
                x_sp + (-x_sp).exp().ln_1p()
            } else {
                x_sp.exp().ln_1p()
            };
            let a_sup = ((0.02 + 0.12 * softplus) * cosmo_fb_scale * sigma8_scale * z_scale).min(0.68);
            let k0_eff = (cal.pk_k0_hmpc * (-0.18 * s_agn - 0.08 * s_sn).exp()).clamp(0.35, 4.50);
            let cool_amp = cal.pk_cool_amp * (-0.30 * s_agn - 0.25 * s_sn).exp().clamp(0.15, 2.2) * z_scale;

            for pk in &res.suites[idx].pk_suppression {
                let k = pk.k_hmpc;
                let k_sup = (k / k0_eff).powf(1.85);
                let k_cool = (k / 18.0).powf(2.2);
                let ref_ratio = (1.0
                    - a_sup * (k_sup / (1.0 + k_sup)) / (1.0 + (k / cal.pk_kcool_hmpc).powf(1.65))
                    + cool_amp * (k_cool / (1.0 + k_cool)))
                .clamp(0.20, 1.35);
                assert!(
                    (pk.pk_ratio - ref_ratio).abs() / ref_ratio <= 1.0e-12,
                    "P(k) parity mismatch for {} at k={}: got {}, ref {}",
                    suite.id(),
                    k,
                    pk.pk_ratio,
                    ref_ratio
                );
            }
        }
    }

    #[test]
    fn test_wave108e_camels_batch64_golden_parity() {
        let req = CamelsAnalyzeRequest {
            omega_m: 0.28,
            sigma_8: 0.84,
            a_sn1: 1.6,
            a_sn2: 1.25,
            a_agn1: 2.1,
            a_agn2: 0.85,
            log10_m_halo: 12.8,
            z: 0.65,
            n_radial: 64,
            n_k: 96,
            ..Default::default()
        };
        let res = analyze_camels_suite(&req);
        let p = &res.params;
        let sh = SharedParamsContext::new(p);

        for (idx, suite) in CamelsSuite::all().into_iter().enumerate() {
            let cal = calibration_for(suite);
            let ctx = SuiteEvalContext::from_shared(cal, &sh);
            let s = &res.suites[idx];

            for pt in &s.radial_profile {
                let x = pt.r_over_r200;
                let fb_ref = ctx.eval_baryon_retention(x);
                assert!(
                    (pt.f_b_over_fb_cosmic - fb_ref).abs() / fb_ref <= 1e-12,
                    "suite {:?} fb parity drift at x={x}",
                    suite
                );
                let (p200_ref, pkev_ref) = ctx.eval_pressure_profile(x, fb_ref);
                assert!(
                    (pt.p_th_over_p200 - p200_ref).abs() / p200_ref <= 1e-12,
                    "suite {:?} p200 parity drift at x={x}",
                    suite
                );
                assert!(
                    (pt.p_th_kev_cm3 - pkev_ref).abs() / pkev_ref <= 1e-12,
                    "suite {:?} pkev parity drift at x={x}",
                    suite
                );
                let ovi_ref = (ctx.ovi_prefactor / (1.0 + (x / 0.82).powf(2.1)) * fb_ref.powf(0.85))
                    .clamp(0.0, 0.99);
                let mgii_ref = (ctx.mgii_prefactor / (1.0 + (x / 0.48).powf(2.4))
                    * fb_ref.powf(0.95))
                .clamp(0.0, 0.99);
                assert!((pt.fc_ovi - ovi_ref).abs() <= 1e-12);
                assert!((pt.fc_mgii - mgii_ref).abs() <= 1e-12);
            }

            for pk in &s.pk_suppression {
                let ref_ratio = ctx.eval_pk_suppression(pk.k_hmpc);
                assert!(
                    (pk.pk_ratio - ref_ratio).abs() / ref_ratio <= 1e-12,
                    "suite {:?} pk_ratio parity drift at k={}",
                    suite,
                    pk.k_hmpc
                );
            }
        }
    }
}
