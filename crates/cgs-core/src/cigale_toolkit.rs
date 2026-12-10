//! CIGALE UV-to-Radio Energy-Balance SED Studio (Boquien et al. 2019; Yang et al. 2022).
//!
//! Pure-Rust panchromatic energy-balance spectral energy distribution engine spanning
//! $0.1\,\mu\mathrm{m}$ to $1\,\mathrm{m}$ ($10^6\,\mu\mathrm{m}$):
//! - Delayed-$\tau$ stellar population continuum (BC03-calibrated UV/optical/NIR)
//! - Modified Calzetti+00 / Leitherer+02 dust attenuation with 2175 Å UV bump & slope $\delta$
//! - Strict energy balance: absorbed UV/optical stellar luminosity $L_{\mathrm{abs}}$ exactly
//!   equals re-emitted IR dust luminosity $L_{\mathrm{dust}}$ (`dl2014` Draine & Li 2014 or
//!   `dale2014` Dale et al. 2014 templates)
//! - Clumpy/smooth AGN torus (`skirtor2016` Stalevski et al. 2016 / `fritz2006` Fritz et al. 2006)
//! - Star-forming synchrotron + free-free radio continuum via the $q_{\mathrm{IR}}$ FIR-radio
//!   correlation plus optional radio-loud AGN jet component (Yang et al. 2022)
//! - Canonical `pcigale.ini` configuration file generator and BibTeX references.

use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;

/// Speed of light in um * Hz (c = 2.99792458e8 m/s = 2.99792458e14 um/s).
const C_UM_S: f64 = 2.997_924_58e14;
/// Solar bolometric luminosity in Watts (IAU 2015).
const L_SUN_W: f64 = 3.828e26;
/// Megaparsec in meters.
const MPC_M: f64 = 3.085_677_581_491_367e22;
/// Planck constant in J*s.
const H_PLANCK: f64 = 6.626_070_15e-34;
/// Boltzmann constant in J/K.
const K_BOLTZ: f64 = 1.380_649e-23;
/// Speed of light in m/s.
const C_M_S: f64 = 2.997_924_58e8;
/// Reference radio frequency (1.4 GHz in Hz).
const NU_1P4_GHZ: f64 = 1.4e9;
/// Helou et al. (1985) FIR normalization bandwidth (3.75e12 Hz).
const HELOU_NORM_HZ: f64 = 3.75e12;
/// Canonical BibTeX citation for CIGALE (Boquien+19) and X-CIGALE (Yang+22).
pub const CIGALE_BIBTEX: &str = r#"@ARTICLE{Boquien2019A&A...622A.103B,
       author = {{Boquien}, M. and {Burgarella}, D. and {Roehlly}, Y. and {Buat}, V. and {Ciesla}, L. and {Corre}, D. and {Inoue}, A.~K. and {Salas}, H.},
        title = "{CIGALE: a python Code Investigating GALaxy Emission}",
      journal = {\aap},
         year = 2019,
        month = feb,
       volume = {622},
          eid = {A103},
        pages = {A103},
          doi = {10.1051/0004-6361/201834156}
}

@ARTICLE{Yang2022ApJ...927..192Y,
       author = {{Yang}, Guang and {Boquien}, M{\'e}d{\'e}ric and {Brandt}, W.~N. and {Buat}, V{\'e}ronique and {Burgarella}, Denis and {Ciesla}, Laure and {Lehmer}, Bret D. and {Ma{\l}ek}, Katarzyna and {Mountrichas}, Georgios and {Papovich}, Casey and {Pons}, Estelle and {Stalevski}, Marko and {Theul{\'e}}, Patrice and {Zhu}, Shifu},
        title = "{Fitting AGN/Galaxy X-Ray-to-Radio SEDs with CIGALE and Improvements to the Code}",
      journal = {\apj},
         year = 2022,
        month = mar,
       volume = {927},
       number = {2},
          eid = {192},
        pages = {192},
          doi = {10.3847/1538-4357/ac4971}
}"#;

/// Dust IR emission template family supported by CIGALE.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CigaleDustModel {
    /// Draine & Li (2007) / Draine et al. (2014) physical dust model (`dl2014`).
    #[default]
    DraineLi2014,
    /// Dale et al. (2014) empirical IR dust heating template (`dale2014`).
    Dale2014,
}

impl CigaleDustModel {
    pub fn cigale_module_name(self) -> &'static str {
        match self {
            Self::DraineLi2014 => "dl2014",
            Self::Dale2014 => "dale2014",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "dl2014" | "draine_li" | "draine_li_2014" | "draine_li2014" | "draineli2014" => {
                Some(Self::DraineLi2014)
            }
            "dale2014" | "dale_2014" | "dale14" => Some(Self::Dale2014),
            _ => None,
        }
    }
}

/// AGN torus model supported by CIGALE / X-CIGALE.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CigaleAgnModel {
    /// Stalevski et al. (2016) two-phase clumpy torus (`skirtor2016`).
    #[default]
    Skirtor2016,
    /// Fritz et al. (2006) smooth flared-disk torus (`fritz2006`).
    Fritz2006,
}

impl CigaleAgnModel {
    pub fn cigale_module_name(self) -> &'static str {
        match self {
            Self::Skirtor2016 => "skirtor2016",
            Self::Fritz2006 => "fritz2006",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "skirtor" | "skirtor2016" | "skirtor_2016" => Some(Self::Skirtor2016),
            "fritz" | "fritz2006" | "fritz_2006" => Some(Self::Fritz2006),
            _ => None,
        }
    }
}

/// Curated multi-wavelength galaxy presets for the CIGALE Studio.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CigalePreset {
    #[default]
    StarFormingSpiral,
    UlirgStarburst,
    Type1QuasarHost,
    Type2ObscuredAgn,
    HighzSmg,
}

impl CigalePreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "star_forming_spiral" | "spiral" | "main_sequence" => Some(Self::StarFormingSpiral),
            "ulirg_starburst" | "ulirg" | "starburst" => Some(Self::UlirgStarburst),
            "type1_quasar_host" | "qso" | "type1_agn" => Some(Self::Type1QuasarHost),
            "type2_obscured_agn" | "type2_agn" | "seyfert2" => Some(Self::Type2ObscuredAgn),
            "highz_smg" | "smg" | "submm" => Some(Self::HighzSmg),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::StarFormingSpiral => "star_forming_spiral",
            Self::UlirgStarburst => "ulirg_starburst",
            Self::Type1QuasarHost => "type1_quasar_host",
            Self::Type2ObscuredAgn => "type2_obscured_agn",
            Self::HighzSmg => "highz_smg",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::StarFormingSpiral => "Main-Sequence Spiral (z = 0.05)",
            Self::UlirgStarburst => "Dusty ULIRG Starburst (z = 0.15)",
            Self::Type1QuasarHost => "Type 1 Quasar Host (z = 0.50)",
            Self::Type2ObscuredAgn => "Obscured Type 2 AGN (z = 0.80)",
            Self::HighzSmg => "High-z Sub-mm Galaxy (z = 2.50)",
        }
    }

    pub fn default_request(self) -> CigaleRequest {
        match self {
            Self::StarFormingSpiral => CigaleRequest {
                preset: Some(self.id().to_string()),
                redshift: 0.05,
                log10_mstar_msun: 10.6,
                sfr_msun_yr: 8.5,
                age_gyr: 6.5,
                tau_main_gyr: 3.0,
                metallicity: 0.02,
                av_mag: 1.15,
                uv_bump_amplitude: 0.8,
                powerlaw_slope: -0.1,
                dust_model: CigaleDustModel::DraineLi2014,
                q_pah: 2.5,
                u_min: 4.0,
                gamma_dust: 0.02,
                alpha_dale: 2.0,
                agn_model: CigaleAgnModel::Skirtor2016,
                frac_agn: 0.05,
                viewing_angle_deg: 65.0,
                tau_97: 7.0,
                q_ir: 2.58,
                alpha_sync: 0.80,
                r_agn_radio: 0.0,
                num_points: 360,
            },
            Self::UlirgStarburst => CigaleRequest {
                preset: Some(self.id().to_string()),
                redshift: 0.15,
                log10_mstar_msun: 10.9,
                sfr_msun_yr: 220.0,
                age_gyr: 2.5,
                tau_main_gyr: 0.8,
                metallicity: 0.02,
                av_mag: 3.2,
                uv_bump_amplitude: 0.0,
                powerlaw_slope: 0.0,
                dust_model: CigaleDustModel::DraineLi2014,
                q_pah: 1.77,
                u_min: 22.0,
                gamma_dust: 0.15,
                alpha_dale: 1.5,
                agn_model: CigaleAgnModel::Skirtor2016,
                frac_agn: 0.20,
                viewing_angle_deg: 70.0,
                tau_97: 9.0,
                q_ir: 2.48,
                alpha_sync: 0.78,
                r_agn_radio: 0.0,
                num_points: 360,
            },
            Self::Type1QuasarHost => CigaleRequest {
                preset: Some(self.id().to_string()),
                redshift: 0.50,
                log10_mstar_msun: 11.1,
                sfr_msun_yr: 35.0,
                age_gyr: 4.5,
                tau_main_gyr: 1.8,
                metallicity: 0.02,
                av_mag: 0.9,
                uv_bump_amplitude: 0.5,
                powerlaw_slope: -0.05,
                dust_model: CigaleDustModel::DraineLi2014,
                q_pah: 2.5,
                u_min: 10.0,
                gamma_dust: 0.05,
                alpha_dale: 1.8,
                agn_model: CigaleAgnModel::Skirtor2016,
                frac_agn: 0.65,
                viewing_angle_deg: 20.0,
                tau_97: 5.0,
                q_ir: 2.55,
                alpha_sync: 0.75,
                r_agn_radio: 15.0,
                num_points: 360,
            },
            Self::Type2ObscuredAgn => CigaleRequest {
                preset: Some(self.id().to_string()),
                redshift: 0.80,
                log10_mstar_msun: 11.0,
                sfr_msun_yr: 45.0,
                age_gyr: 3.8,
                tau_main_gyr: 1.5,
                metallicity: 0.02,
                av_mag: 2.1,
                uv_bump_amplitude: 0.0,
                powerlaw_slope: -0.15,
                dust_model: CigaleDustModel::DraineLi2014,
                q_pah: 1.12,
                u_min: 12.0,
                gamma_dust: 0.08,
                alpha_dale: 1.75,
                agn_model: CigaleAgnModel::Fritz2006,
                frac_agn: 0.50,
                viewing_angle_deg: 75.0,
                tau_97: 11.0,
                q_ir: 2.52,
                alpha_sync: 0.82,
                r_agn_radio: 5.0,
                num_points: 360,
            },
            Self::HighzSmg => CigaleRequest {
                preset: Some(self.id().to_string()),
                redshift: 2.50,
                log10_mstar_msun: 11.2,
                sfr_msun_yr: 450.0,
                age_gyr: 1.2,
                tau_main_gyr: 0.5,
                metallicity: 0.008,
                av_mag: 3.8,
                uv_bump_amplitude: 0.0,
                powerlaw_slope: -0.2,
                dust_model: CigaleDustModel::Dale2014,
                q_pah: 1.77,
                u_min: 30.0,
                gamma_dust: 0.20,
                alpha_dale: 1.45,
                agn_model: CigaleAgnModel::Skirtor2016,
                frac_agn: 0.15,
                viewing_angle_deg: 70.0,
                tau_97: 9.0,
                q_ir: 2.40,
                alpha_sync: 0.80,
                r_agn_radio: 0.0,
                num_points: 360,
            },
        }
    }
}

/// Request parameters for the CIGALE UV-to-Radio energy-balance SED synthesizer.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct CigaleRequest {
    pub preset: Option<String>,
    pub redshift: f64,
    pub log10_mstar_msun: f64,
    pub sfr_msun_yr: f64,
    pub age_gyr: f64,
    pub tau_main_gyr: f64,
    pub metallicity: f64,
    pub av_mag: f64,
    pub uv_bump_amplitude: f64,
    pub powerlaw_slope: f64,
    pub dust_model: CigaleDustModel,
    pub q_pah: f64,
    pub u_min: f64,
    pub gamma_dust: f64,
    pub alpha_dale: f64,
    pub agn_model: CigaleAgnModel,
    pub frac_agn: f64,
    pub viewing_angle_deg: f64,
    pub tau_97: f64,
    pub q_ir: f64,
    pub alpha_sync: f64,
    pub r_agn_radio: f64,
    pub num_points: usize,
}

impl Default for CigaleRequest {
    fn default() -> Self {
        CigalePreset::StarFormingSpiral.default_request()
    }
}

/// Single wavelength sample in the decomposed UV-to-Radio SED.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CigaleSedPoint {
    /// Rest-frame wavelength in micrometers (0.1 um to 1e6 um = 1 m).
    pub lambda_rest_um: f64,
    /// Observed-frame wavelength in micrometers: lambda_rest * (1 + z).
    pub lambda_obs_um: f64,
    /// Rest-frame frequency in Hz.
    pub nu_rest_hz: f64,
    /// Intrinsic (unattenuated) stellar nu*L_nu in L_sun.
    pub nu_l_nu_stellar_int_lsun: f64,
    /// Dust-attenuated stellar nu*L_nu in L_sun.
    pub nu_l_nu_stellar_att_lsun: f64,
    /// Re-emitted IR dust nu*L_nu in L_sun (strictly satisfies L_dust == L_abs).
    pub nu_l_nu_dust_lsun: f64,
    /// AGN accretion disk + dusty torus nu*L_nu in L_sun.
    pub nu_l_nu_agn_lsun: f64,
    /// Radio synchrotron + thermal free-free nu*L_nu in L_sun.
    pub nu_l_nu_radio_lsun: f64,
    /// Total panchromatic nu*L_nu in L_sun.
    pub nu_l_nu_total_lsun: f64,
    /// Total observed-frame flux density F_nu in mJy.
    pub f_nu_total_mjy: f64,
    /// Dust attenuation A(lambda) in magnitudes.
    pub attenuation_mag: f64,
}

/// Synthetic broad-band photometric flux at an iconic UV-to-Radio filter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CigaleBandFlux {
    pub band: String,
    pub regime: String,
    pub lambda_obs_um: f64,
    pub f_nu_mjy: f64,
    pub ab_mag: Option<f64>,
}

/// Integrated energy-balance and physical diagnostics summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CigaleEnergySummary {
    /// Intrinsic bolometric stellar luminosity in L_sun.
    pub l_stellar_int_lsun: f64,
    /// Attenuated (escaped) stellar luminosity in L_sun.
    pub l_stellar_att_lsun: f64,
    /// Absorbed UV/optical stellar luminosity L_abs in L_sun.
    pub l_abs_lsun: f64,
    /// Re-emitted IR dust luminosity L_dust in L_sun.
    pub l_dust_lsun: f64,
    /// Relative energy-balance residual |L_dust - L_abs| / L_abs.
    pub energy_balance_rel_err: f64,
    /// Dust-reprocessed fraction L_abs / L_stellar_int.
    pub dust_reprocessed_fraction: f64,
    /// AGN bolometric luminosity in L_sun.
    pub l_agn_bol_lsun: f64,
    /// AGN IR (8-1000 um) luminosity in L_sun.
    pub l_agn_ir_lsun: f64,
    /// Total IR (dust + AGN IR) luminosity in L_sun.
    pub l_ir_total_lsun: f64,
    /// Rest-frame 1.4 GHz radio spectral luminosity in W/Hz.
    pub l_radio_1p4ghz_w_hz: f64,
    /// Dust mass estimate in M_sun (from DL14 / U_min scaling; `None` for Dale+14 templates).
    pub m_dust_msun: Option<f64>,
    /// Luminosity distance D_L(z) in Mpc.
    pub luminosity_distance_mpc: f64,
    /// E(B-V) continuum color excess in mag.
    pub ebv_mag: f64,
}

/// Complete response payload returned by `run_cigale_sed` and `POST /api/toolkits/cigale/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CigaleResponse {
    pub preset_id: String,
    pub preset_label: String,
    pub dust_model: CigaleDustModel,
    pub agn_model: CigaleAgnModel,
    pub redshift: f64,
    pub lambda_min_um: f64,
    pub lambda_max_um: f64,
    pub summary: CigaleEnergySummary,
    pub sed: Vec<CigaleSedPoint>,
    pub photometry: Vec<CigaleBandFlux>,
    pub pcigale_ini: String,
    pub bibtex: String,
}

/// Flat Lambda-CDM luminosity distance in Mpc under canonical Planck 2018 cosmology
/// (H0 = 67.4 km/s/Mpc, Om = 0.315, OL = 0.685).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Precomputed temperature-dependent Planck constants so `B_nu(nu, T)` avoids repeated
/// `nu = c / lambda` and `h / (k_B T)` divisions across hundreds of wavelength grid points.
#[derive(Debug, Clone, Copy)]
struct PlanckTempCache {
    h_over_kt: f64,
    rj_prefactor: f64,
}

const PLANCK_PREFACTOR: f64 = 2.0 * H_PLANCK / (C_M_S * C_M_S);

impl PlanckTempCache {
    #[inline]
    fn new(temp_k: f64) -> Self {
        let t_clamped = temp_k.max(2.725);
        Self {
            h_over_kt: H_PLANCK / (K_BOLTZ * t_clamped),
            rj_prefactor: 2.0 * K_BOLTZ * temp_k / (C_M_S * C_M_S),
        }
    }

    #[inline]
    fn eval_nu(&self, nu: f64) -> f64 {
        let x = self.h_over_kt * nu;
        if x > 700.0 {
            return 0.0;
        }
        let nu2 = nu * nu;
        if x < 1.0e-6 {
            return nu2 * self.rj_prefactor;
        }
        (PLANCK_PREFACTOR * nu2 * nu) / x.exp_m1()
    }
}

/// Normalized Planck function B_nu(T) in arbitrary units (peak ~ 1) to avoid overflow/underflow.
#[inline]
fn planck_nu_shape(lambda_um: f64, temp_k: f64) -> f64 {
    let nu = C_M_S / (lambda_um * 1.0e-6);
    PlanckTempCache::new(temp_k).eval_nu(nu)
}

/// Drude profile centered at `lam0_um` with fractional width `gamma_frac`.
#[inline]
fn drude_profile(lam_um: f64, lam0_um: f64, gamma_frac: f64) -> f64 {
    let r = lam_um / lam0_um;
    let diff = r - 1.0 / r;
    let g2 = gamma_frac * gamma_frac;
    g2 / (diff * diff + g2).max(1.0e-12)
}

const CALZETTI_K_012: f64 =
    2.659 * (-2.156 + 1.509 / 0.12 - 0.198 / (0.12 * 0.12) + 0.011 / (0.12 * 0.12 * 0.12)) + 4.05;
const CALZETTI_K_220: f64 = 2.659 * (-1.857 + 1.040 / 2.20) + 4.05;

/// Modified Calzetti (2000) + Leitherer (2002) attenuation curve A(lambda) in magnitudes
/// using a caller-supplied `slope_factor = (lambda_um / 0.55)^powerlaw_slope`.
#[inline]
fn attenuation_curve_mag_with_slope(
    lambda_um: f64,
    av_mag: f64,
    uv_bump_amp: f64,
    slope_factor: f64,
) -> f64 {
    if av_mag <= 0.0 {
        return 0.0;
    }
    const RV: f64 = 4.05;
    let ebv = av_mag * (1.0 / RV);
    let k_base = if lambda_um < 0.12 {
        // Smooth Leitherer+02 FUV extrapolation below 0.12 um
        CALZETTI_K_012 * (0.12 / lambda_um.max(0.0912)).powf(0.42)
    } else if lambda_um <= 0.63 {
        let inv = 1.0 / lambda_um;
        (2.659 * (-2.156 + inv * (1.509 + inv * (-0.198 + 0.011 * inv))) + RV).max(0.0)
    } else if lambda_um <= 2.20 {
        (2.659 * (-1.857 + 1.040 / lambda_um) + RV).max(0.0)
    } else {
        // Smooth power-law roll-off in NIR/MIR: x^(-1.75) = 1 / (x * x^(1/2) * x^(1/4))
        let x = lambda_um * (1.0 / 2.20);
        let x_sqrt = x.sqrt();
        let x_q = x_sqrt.sqrt();
        CALZETTI_K_220.max(0.1) / (x * x_sqrt * x_q)
    };

    // Noll+09 / Boquien+19 power-law slope modification & 2175 A Drude bump
    let bump = if uv_bump_amp != 0.0 {
        uv_bump_amp * drude_profile(lambda_um, 0.2175, 0.035 / 0.2175)
    } else {
        0.0
    };
    let a_lam = ebv * (k_base + bump) * slope_factor;

    // Physical cutoff in FIR/radio so dust does not self-attenuate at mm/radio
    let fir_rolloff = if lambda_um > 10.0 {
        let r = 10.0 / lambda_um;
        r * r
    } else {
        1.0
    };
    (a_lam * fir_rolloff).max(0.0)
}

/// Modified Calzetti (2000) + Leitherer (2002) attenuation curve A(lambda) in magnitudes.
#[cfg(test)]
fn attenuation_curve_mag(
    lambda_um: f64,
    av_mag: f64,
    uv_bump_amp: f64,
    powerlaw_slope: f64,
) -> f64 {
    let slope_factor = if powerlaw_slope != 0.0 {
        (lambda_um * (1.0 / 0.55)).powf(powerlaw_slope)
    } else {
        1.0
    };
    attenuation_curve_mag_with_slope(lambda_um, av_mag, uv_bump_amp, slope_factor)
}

/// Trapezoidal integral $\int f(\nu)\,d\nu$ over a wavelength-sorted (ascending lambda,
/// therefore descending nu) grid.
fn integrate_over_nu(nu_desc_hz: &[f64], f_nu: &[f64]) -> f64 {
    let mut total = 0.0;
    for i in 0..nu_desc_hz.len().saturating_sub(1) {
        let dnu = (nu_desc_hz[i] - nu_desc_hz[i + 1]).abs();
        total += 0.5 * (f_nu[i] + f_nu[i + 1]) * dnu;
    }
    total
}

/// Intrinsic stellar population L_nu(lambda) in W/Hz (BC03-calibrated delayed-tau composite).
fn synthesize_stellar_l_nu(
    lambdas_um: &[f64],
    nu_hz: &[f64],
    log10_mstar_msun: f64,
    sfr_msun_yr: f64,
    age_gyr: f64,
    tau_main_gyr: f64,
    metallicity: f64,
) -> Vec<f64> {
    let mstar = 10.0_f64.powf(log10_mstar_msun);
    let z_factor = (metallicity / 0.02).clamp(0.05, 2.5);
    // Slightly cooler giant branch at higher metallicity
    let t_old = 4200.0 * z_factor.powf(-0.06);
    let t_mid = 8200.0 * (age_gyr / 5.0).clamp(0.3, 2.5).powf(-0.12);
    let t_young = 27_500.0;

    // Target bolometric luminosities (in Watts) calibrated to BC03 (Chabrier IMF):
    // - Young OB stars: ~1.1e10 L_sun per (M_sun/yr)
    // - Intermediate A/F stars: depends on tau/age ratio
    // - Old stars: L/M ~ 0.65 (age / 5 Gyr)^-0.55 L_sun/M_sun
    let young_l_w = (sfr_msun_yr.max(0.0) * 1.15e10) * L_SUN_W;
    let age_scale = (age_gyr / 5.0).clamp(0.05, 3.0);
    let sfh_youth = (tau_main_gyr / age_gyr.max(0.05)).clamp(0.05, 2.0);
    let old_l_w = (mstar * 0.65 * age_scale.powf(-0.55)) * L_SUN_W;
    let mid_l_w = (old_l_w * 0.28 * sfh_youth.sqrt() + young_l_w * 0.18).max(0.0);

    let mut raw_young = vec![0.0; lambdas_um.len()];
    let mut raw_mid = vec![0.0; lambdas_um.len()];
    let mut raw_old = vec![0.0; lambdas_um.len()];

    let d4000_old_below = 0.22 * z_factor.powf(-0.15);
    let p_young = PlanckTempCache::new(t_young);
    let p_young_cool = PlanckTempCache::new(14_500.0);
    let p_mid = PlanckTempCache::new(t_mid);
    let p_old = PlanckTempCache::new(t_old);
    const INV_035: f64 = 1.0 / 0.35;

    let mut iy = 0.0_f64;
    let mut im = 0.0_f64;
    let mut io = 0.0_f64;
    let mut prev_y = 0.0_f64;
    let mut prev_m = 0.0_f64;
    let mut prev_o = 0.0_f64;
    let mut active_end = 0usize;

    for (i, (&lam, &nu)) in lambdas_um.iter().zip(nu_hz.iter()).enumerate() {
        let (vy, vm, vo) = if lam <= 60.0 {
            active_end = i + 1;
            // Lyman break (< 0.0912 um) and Balmer/4000A break features
            let lyman_t = if lam < 0.0912 { 0.05 } else { 1.0 };
            let balmer_young = if lam < 0.3646 { 0.72 } else { 1.0 };
            let balmer_mid = if lam < 0.375 { 0.40 } else { 1.0 };
            let d4000_old = if lam < 0.40 { d4000_old_below } else { 1.0 };
            // 1.6 um H- opacity bump in evolved stellar atmospheres
            let h_arg = (lam - 1.62) * INV_035;
            let h_minus_bump = 1.0 + 0.25 * (-(h_arg * h_arg)).exp();
            // Smooth Rayleigh-Jeans taper past 20 um
            let mir_taper = if lam > 20.0 {
                let r = 20.0 / lam;
                r * r * r.sqrt()
            } else {
                1.0
            };
            let common = lyman_t * mir_taper;

            let vy =
                (p_young.eval_nu(nu) + 0.35 * p_young_cool.eval_nu(nu)) * balmer_young * common;
            let vm = p_mid.eval_nu(nu) * balmer_mid * common;
            let vo = p_old.eval_nu(nu) * d4000_old * h_minus_bump * common;
            raw_young[i] = vy;
            raw_mid[i] = vm;
            raw_old[i] = vo;
            (vy, vm, vo)
        } else {
            if prev_y == 0.0 && prev_m == 0.0 && prev_o == 0.0 {
                break;
            }
            (0.0, 0.0, 0.0)
        };
        if i > 0 {
            let half_dnu = 0.5 * (nu_hz[i - 1] - nu).abs();
            iy += (prev_y + vy) * half_dnu;
            im += (prev_m + vm) * half_dnu;
            io += (prev_o + vo) * half_dnu;
        }
        prev_y = vy;
        prev_m = vm;
        prev_o = vo;
    }

    let scale_y = young_l_w / iy.max(1.0e-30);
    let scale_m = mid_l_w / im.max(1.0e-30);
    let scale_o = old_l_w / io.max(1.0e-30);
    for i in 0..active_end {
        raw_young[i] = raw_young[i] * scale_y + raw_mid[i] * scale_m + raw_old[i] * scale_o;
    }
    raw_young
}

/// Unnormalized IR dust emission template S_nu(lambda) and its nu-integral for DL2014 or Dale+14.
#[allow(clippy::too_many_arguments)]
fn dust_template_shape(
    lambdas_um: &[f64],
    nu_hz: &[f64],
    d_ln: f64,
    model: CigaleDustModel,
    q_pah: f64,
    u_min: f64,
    gamma_dust: f64,
    alpha_dale: f64,
) -> (Vec<f64>, f64) {
    // Precomputed aromatic PAH complexes: (1 / lambda0_um, gamma_frac^2, relative weight)
    const PAH_BANDS: [(f64, f64, f64); 7] = [
        (1.0 / 3.30, 0.045 * 0.045, 0.25),
        (1.0 / 6.22, 0.055 * 0.055, 0.85),
        (1.0 / 7.70, 0.095 * 0.095, 1.85),
        (1.0 / 8.60, 0.055 * 0.055, 0.70),
        (1.0 / 11.30, 0.050 * 0.050, 1.35),
        (1.0 / 12.70, 0.060 * 0.060, 0.65),
        (1.0 / 17.00, 0.090 * 0.090, 0.55),
    ];

    let mut out = vec![0.0; lambdas_um.len()];
    let beta = 1.85;
    let kappa_step = (-beta * d_ln).exp();
    let pah_lam_step = (1.1 * d_ln).exp();
    let mut kappa = if let Some(&lam0) = lambdas_um.first() {
        (100.0 / lam0).powf(beta)
    } else {
        1.0
    };
    let mut pah_lam_pow = if let Some(&lam0) = lambdas_um.first() {
        (lam0 * (1.0 / 7.7)).powf(1.1)
    } else {
        1.0
    };
    let mut raw_int = 0.0_f64;
    let mut prev_val = 0.0_f64;

    match model {
        CigaleDustModel::DraineLi2014 => {
            let t_cold = 18.2 * u_min.clamp(0.1, 80.0).sqrt().cbrt();
            let t_warm_list = [42.0_f64, 75.0, 135.0];
            let warm_weights = [0.65_f64, 0.27, 0.08];
            let gamma = gamma_dust.clamp(0.0, 1.0);
            let one_minus_gamma = 1.0 - gamma;
            let pah_scale = (q_pah / 2.5).clamp(0.05, 4.0) * 0.09;

            let p_cold = PlanckTempCache::new(t_cold);
            let warm_terms: [(f64, PlanckTempCache); 3] = [
                (
                    gamma * warm_weights[0] * (t_cold / t_warm_list[0]).powf(4.2),
                    PlanckTempCache::new(t_warm_list[0]),
                ),
                (
                    gamma * warm_weights[1] * (t_cold / t_warm_list[1]).powf(4.2),
                    PlanckTempCache::new(t_warm_list[1]),
                ),
                (
                    gamma * warm_weights[2] * (t_cold / t_warm_list[2]).powf(4.2),
                    PlanckTempCache::new(t_warm_list[2]),
                ),
            ];
            let pah_pref = pah_scale * planck_nu_shape(100.0, t_cold);

            for (i, (&lam, &nu)) in lambdas_um.iter().zip(nu_hz.iter()).enumerate() {
                let val = if (1.5..=20_000.0).contains(&lam) {
                    let cold = one_minus_gamma * p_cold.eval_nu(nu);
                    let warm = warm_terms[0].0 * warm_terms[0].1.eval_nu(nu)
                        + warm_terms[1].0 * warm_terms[1].1.eval_nu(nu)
                        + warm_terms[2].0 * warm_terms[2].1.eval_nu(nu);
                    let mut pah = 0.0;
                    if (2.2..=30.0).contains(&lam) {
                        for &(inv_l0, g2, w) in &PAH_BANDS {
                            let r = lam * inv_l0;
                            let diff = r - 1.0 / r;
                            pah += w * g2 / (diff * diff + g2).max(1.0e-12);
                        }
                        // Scale PAH relative to peak cold dust emission
                        pah *= pah_pref * pah_lam_pow;
                    }
                    // Sub-mm/mm Rayleigh-Jeans continuity
                    let mm_taper = if lam > 3000.0 {
                        (3000.0 / lam).sqrt()
                    } else {
                        1.0
                    };
                    (kappa * (cold + warm) + pah).max(0.0) * mm_taper
                } else {
                    0.0
                };
                out[i] = val;
                if i > 0 && (prev_val > 0.0 || val > 0.0) {
                    raw_int += 0.5 * (prev_val + val) * (nu_hz[i - 1] - nu).abs();
                }
                prev_val = val;
                kappa *= kappa_step;
                pah_lam_pow *= pah_lam_step;
                if lam > 20_000.0 && prev_val == 0.0 {
                    break;
                }
            }
        }
        CigaleDustModel::Dale2014 => {
            // Dale+14 heating intensity distribution dM_d/dU ~ U^(-alpha)
            let alpha = alpha_dale.clamp(0.0625, 4.0);
            let u_grid = [0.5_f64, 1.5, 4.0, 12.0, 35.0, 100.0, 300.0];
            let dale_terms: [(f64, PlanckTempCache); 7] = std::array::from_fn(|k| {
                let u = u_grid[k];
                let t_d = 17.5 * u.powf(1.0 / 5.8);
                (u.powf(-alpha), PlanckTempCache::new(t_d))
            });
            let pah_pref = 0.075 * (alpha * 0.5).clamp(0.3, 2.0) * planck_nu_shape(95.0, 22.0);

            for (i, (&lam, &nu)) in lambdas_um.iter().zip(nu_hz.iter()).enumerate() {
                let val = if (1.5..=20_000.0).contains(&lam) {
                    let mut sum = 0.0;
                    for &(w_u, ref p_d) in &dale_terms {
                        sum += w_u * p_d.eval_nu(nu);
                    }
                    sum *= kappa;
                    let mut pah = 0.0;
                    if (2.2..=30.0).contains(&lam) {
                        for &(inv_l0, g2, w) in &PAH_BANDS {
                            let r = lam * inv_l0;
                            let diff = r - 1.0 / r;
                            pah += w * g2 / (diff * diff + g2).max(1.0e-12);
                        }
                        pah *= pah_pref * pah_lam_pow;
                    }
                    (sum + pah).max(0.0)
                } else {
                    0.0
                };
                out[i] = val;
                if i > 0 && (prev_val > 0.0 || val > 0.0) {
                    raw_int += 0.5 * (prev_val + val) * (nu_hz[i - 1] - nu).abs();
                }
                prev_val = val;
                kappa *= kappa_step;
                pah_lam_pow *= pah_lam_step;
                if lam > 20_000.0 && prev_val == 0.0 {
                    break;
                }
            }
        }
    }
    (out, raw_int)
}

/// Synthesize AGN accretion disk + torus L_nu(lambda) in W/Hz, normalized so that
/// L_AGN,IR (8-1000 um) = L_dust * frac_agn / (1 - frac_agn).
fn synthesize_agn_l_nu(
    lambdas_um: &[f64],
    nu_hz: &[f64],
    l_dust_w: f64,
    model: CigaleAgnModel,
    frac_agn: f64,
    viewing_angle_deg: f64,
    tau_97: f64,
) -> (Vec<f64>, f64, f64) {
    let f = frac_agn.clamp(0.0, 0.95);
    if f <= 1.0e-6 || l_dust_w <= 0.0 {
        return (vec![0.0; lambdas_um.len()], 0.0, 0.0);
    }

    let target_l_agn_ir_w = l_dust_w * (f / (1.0 - f));
    let theta = viewing_angle_deg.clamp(0.0, 90.0);
    // Smooth Type 1 -> Type 2 transition around opening angle ~40 deg
    let type1_vis = 1.0 / (1.0 + ((theta - 40.0) * 0.125).exp());
    let tau = tau_97.clamp(1.0, 15.0);
    let is_clumpy = matches!(model, CigaleAgnModel::Skirtor2016);

    let disk_scale = (0.04 + 0.96 * type1_vis) * 1.4e-13;
    let hot_w = if is_clumpy { 0.45e-3 } else { 0.35e-3 };
    let p_hot = PlanckTempCache::new(1100.0);
    let p_warm = PlanckTempCache::new(320.0);
    let p_outer = PlanckTempCache::new(115.0);
    const OUTER_W: f64 = 0.22 * 3.5;
    let sil_depth = if is_clumpy { 0.11 } else { 0.18 } * tau;
    let is_type1 = type1_vis > 0.5;
    let type1_sil_coeff = 0.22 * (type1_vis - 0.5) * 2.0;
    let neg_obsc_depth = -(0.5 - type1_vis) * 2.0 * sil_depth;

    let mut raw = vec![0.0; lambdas_um.len()];
    let mut ir_int = 0.0_f64;
    let mut bol_raw_int = 0.0_f64;
    let mut prev_ir = 0.0_f64;

    for (i, (&lam, &nu)) in lambdas_um.iter().zip(nu_hz.iter()).enumerate() {
        let val = if lam <= 5000.0 {
            // 1) Accretion disk (Big Blue Bump) visible for Type 1 / partially obscured for Type 2
            let disk_raw = if (0.08..=5.0).contains(&lam) {
                let r_uv = 0.11 / lam;
                let nu_shape = (lam * 4.0).sqrt()
                    * (-(r_uv * r_uv.sqrt())).exp()
                    * (-(lam * (1.0 / 1.5)).powf(1.8)).exp();
                // Scale disk to ~1.2x torus peak for unobscured Type 1
                nu_shape * disk_scale
            } else {
                0.0
            };

            // 2) Torus thermal emission: hot graphite (1100 K) + warm silicate (340 K) + outer (120 K)
            let torus_base = hot_w * p_hot.eval_nu(nu)
                + 0.42 * p_warm.eval_nu(nu)
                + OUTER_W * p_outer.eval_nu(nu);

            // 9.7 um silicate feature: emission in Type 1, absorption trough in Type 2
            let sil_97 = drude_profile(lam, 9.7, 0.24);
            let sil_18 = drude_profile(lam, 18.0, 0.28);
            let sil_mod = if is_type1 {
                1.0 + type1_sil_coeff * (sil_97 + 0.45 * sil_18)
            } else {
                (neg_obsc_depth * (sil_97 + 0.35 * sil_18)).exp()
            };

            // Sub-mm roll-off for torus
            let submm_cut = if lam > 100.0 {
                (100.0 / lam).powf(2.2)
            } else {
                1.0
            };

            (disk_raw + torus_base * sil_mod * submm_cut).max(0.0)
        } else {
            0.0
        };
        raw[i] = val;
        let curr_ir = if (8.0..=1000.0).contains(&lam) { val } else { 0.0 };
        if i > 0 {
            let dnu = (nu_hz[i - 1] - nu).abs();
            bol_raw_int += 0.5 * (raw[i - 1] + val) * dnu;
            ir_int += 0.5 * (prev_ir + curr_ir) * dnu;
        }
        prev_ir = curr_ir;
        if lam > 5000.0 && val == 0.0 && curr_ir == 0.0 && (i == 0 || raw[i - 1] == 0.0) {
            break;
        }
    }

    let scale = target_l_agn_ir_w / ir_int.max(1.0e-30);
    for v in &mut raw {
        *v *= scale;
    }
    let l_agn_bol_w = bol_raw_int * scale;
    (raw, l_agn_bol_w, target_l_agn_ir_w)
}

/// Synthesize star-forming synchrotron + free-free radio continuum via the q_IR relation
/// plus optional radio-loud AGN jet emission.
#[allow(clippy::too_many_arguments)]
fn synthesize_radio_l_nu(
    lambdas_um: &[f64],
    nu_hz: &[f64],
    d_ln: f64,
    l_dust_w: f64,
    l_agn_bol_w: f64,
    q_ir: f64,
    alpha_sync: f64,
    r_agn_radio: f64,
) -> (Vec<f64>, f64) {
    // CIGALE radio module: L_1.4GHz,SF = L_IR / (3.75e12 Hz * 10^q_IR)
    let l_1p4_sf = if l_dust_w > 0.0 {
        l_dust_w / (HELOU_NORM_HZ * (q_ir.clamp(1.0, 3.8) * LN_10).exp())
    } else {
        0.0
    };
    // Optional radio-loud AGN jet (scaled by R_AGN and L_AGN,bol)
    let l_1p4_agn = if r_agn_radio > 0.0 && l_agn_bol_w > 0.0 {
        let l_2500a_proxy = l_agn_bol_w * (1.0 / 1.5e15);
        r_agn_radio.clamp(0.0, 500.0) * l_2500a_proxy * 0.25
    } else {
        0.0
    };
    let l_1p4_tot = l_1p4_sf + l_1p4_agn;

    let mut out = vec![0.0; lambdas_um.len()];
    let sf_sync_pref = l_1p4_sf * 0.90;
    let sf_ff_pref = l_1p4_sf * 0.10;
    let neg_alpha_sf = -alpha_sync.clamp(0.3, 1.4);
    const INV_6E11: f64 = 1.0 / 6.0e11;
    const INV_NU_1P4: f64 = 1.0 / NU_1P4_GHZ;
    // exp(-x^2) < 1e-12 <=> x^2 > 12 * ln(10) = 27.631021115928547
    const HF_CUT_X2_LIMIT: f64 = 12.0 * LN_10;

    let sync_step = (-neg_alpha_sf * d_ln).exp();
    let ff_step = (0.10 * d_ln).exp();
    let agn_step = (0.70 * d_ln).exp();
    let mut active = false;
    let mut sf_sync_term = 0.0_f64;
    let mut sf_ff_term = 0.0_f64;
    let mut agn_jet_term = 0.0_f64;

    for (i, &nu) in nu_hz.iter().enumerate() {
        let x = nu * INV_6E11;
        let x2 = x * x;
        if x2 > HF_CUT_X2_LIMIT {
            continue;
        }
        // High-frequency cutoff above 300 GHz (lambda < 1 mm)
        let hf_cut = (-x2).exp();
        if hf_cut < 1.0e-12 {
            if active {
                sf_sync_term *= sync_step;
                sf_ff_term *= ff_step;
                agn_jet_term *= agn_step;
            }
            continue;
        }
        if !active {
            let ln_ratio = (nu * INV_NU_1P4).ln();
            sf_sync_term = sf_sync_pref * (neg_alpha_sf * ln_ratio).exp();
            sf_ff_term = sf_ff_pref * (-0.10 * ln_ratio).exp();
            agn_jet_term = if l_1p4_agn > 0.0 {
                l_1p4_agn * (-0.70 * ln_ratio).exp()
            } else {
                0.0
            };
            active = true;
        }
        out[i] = (sf_sync_term + sf_ff_term + agn_jet_term) * hf_cut;
        sf_sync_term *= sync_step;
        sf_ff_term *= ff_step;
        agn_jet_term *= agn_step;
    }
    (out, l_1p4_tot)
}

/// Generate a canonical CIGALE v2022.1 `pcigale.ini` configuration file matching the run parameters.
pub fn generate_pcigale_ini(req: &CigaleRequest) -> String {
    let ebv = (req.av_mag / 4.05).max(0.0);
    let dust_mod = req.dust_model.cigale_module_name();
    let agn_mod = req.agn_model.cigale_module_name();

    // Compute CIGALE sfhdelayed normalization with normalise = False so pcigale.ini
    // preserves both the modeled stellar mass (10^{log10_mstar_msun}) and target SFR.
    // In CIGALE sfhdelayed: SFR_main(t) = sfr_A * (t / tau^2) * exp(-t / tau) [M_sun/yr],
    // giving M_main = 1e6 * sfr_A * [1 - (1 + age/tau) * exp(-age/tau)] [M_sun].
    let tau_myr = (req.tau_main_gyr * 1000.0).max(50.0);
    let age_myr = (req.age_gyr * 1000.0).max(50.0);
    let x = age_myr / tau_myr;
    let sfh_integral = (1.0 - (1.0 + x) * (-x).exp()).max(1.0e-6);
    let mstar_msun = 10.0_f64.powf(req.log10_mstar_msun);
    let sfr_main_only =
        (mstar_msun / (1.0e6 * sfh_integral)) * (age_myr / (tau_myr * tau_myr)) * (-x).exp();

    // Exponential burst (tau_burst = 50 Myr, age_burst = 20 Myr) instantaneous SFR per unit formed burst mass
    let tau_burst_myr = 50.0_f64;
    let age_burst_myr = 20.0_f64;
    let burst_integral = 1.0 - (-age_burst_myr / tau_burst_myr).exp();
    let burst_rate_per_yr =
        ((-age_burst_myr / tau_burst_myr).exp() / tau_burst_myr) / (1.0e6 * burst_integral);
    let sfr_burst_only = mstar_msun * burst_rate_per_yr;

    let f_burst = if req.sfr_msun_yr > sfr_main_only && sfr_burst_only > sfr_main_only {
        ((req.sfr_msun_yr - sfr_main_only) / (sfr_burst_only - sfr_main_only)).clamp(0.0, 0.5)
    } else {
        0.0
    };
    let sfr_a = ((1.0 - f_burst) * mstar_msun / (1.0e6 * sfh_integral)).max(1.0e-6);

    let mut out = String::with_capacity(1450);
    let _ = writeln!(out, "# Generated by HaloSight CIGALE UV-to-Radio Energy-Balance Studio");
    let _ = writeln!(out, "# Reference: Boquien et al. (2019, A&A 622, A103) & Yang et al. (2022, ApJ 927, 192)");
    let _ = writeln!(
        out,
        "# Target amplitude: log10(M_star/M_sun) = {:.2}, SFR = {:.2} M_sun/yr\n",
        req.log10_mstar_msun, req.sfr_msun_yr
    );
    let _ = writeln!(out, "data_file = observations.txt");
    let _ = writeln!(out, "parameters_file =");
    let _ = writeln!(
        out,
        "sed_modules = sfhdelayed, bc03, dustatt_modified_starburst, {dust_mod}, {agn_mod}, radio, redshifting"
    );
    let _ = writeln!(out, "analysis_method = pdf_analysis");
    let _ = writeln!(out, "cores = 4\n");
    let _ = writeln!(
        out,
        "bands = galex.FUV, galex.NUV, sdss.gp, sdss.rp, 2mass.Ks, wise.W1, wise.W3, wise.W4, herschel.pacs.70, herschel.pacs.160, herschel.spire.PSW, alma.B6, radio.1.4GHz"
    );
    let _ = writeln!(
        out,
        "properties = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN, radio.L_1400MHz"
    );
    let _ = writeln!(out, "additionalerror = 0.1\n");
    let _ = writeln!(out, "[sed_modules_params]\n");
    let _ = writeln!(out, "  [[sfhdelayed]]");
    let _ = writeln!(out, "    tau_main = {tau_myr:.0}");
    let _ = writeln!(out, "    age_main = {age_myr:.0}");
    let _ = writeln!(out, "    tau_burst = {tau_burst_myr:.1}");
    let _ = writeln!(out, "    age_burst = {age_burst_myr:.1}");
    let _ = writeln!(out, "    f_burst = {f_burst:.4}");
    let _ = writeln!(out, "    sfr_A = {sfr_a:.4e}");
    let _ = writeln!(out, "    normalise = False\n");
    let _ = writeln!(out, "  [[bc03]]");
    let _ = writeln!(out, "    imf = 1");
    let _ = writeln!(out, "    metallicity = {:.4}", req.metallicity);
    let _ = writeln!(out, "    separation_age = 10\n");
    let _ = writeln!(out, "  [[dustatt_modified_starburst]]");
    let _ = writeln!(out, "    E_BV_lines = {:.3}", ebv / 0.44);
    let _ = writeln!(out, "    E_BV_factor = 0.44");
    let _ = writeln!(out, "    uv_bump_wavelength = 217.5");
    let _ = writeln!(out, "    uv_bump_width = 35.0");
    let _ = writeln!(out, "    uv_bump_amplitude = {:.2}", req.uv_bump_amplitude);
    let _ = writeln!(out, "    powerlaw_slope = {:.2}", req.powerlaw_slope);
    let _ = writeln!(out, "    Ext_law_emission_lines = 1");
    let _ = writeln!(out, "    Rv = 4.05\n");
    match req.dust_model {
        CigaleDustModel::DraineLi2014 => {
            let _ = writeln!(out, "  [[dl2014]]");
            let _ = writeln!(out, "    qpah = {:.2}", req.q_pah);
            let _ = writeln!(out, "    umin = {:.2}", req.u_min);
            let _ = writeln!(out, "    alpha = 2.0");
            let _ = writeln!(out, "    gamma = {:.3}\n", req.gamma_dust);
        }
        CigaleDustModel::Dale2014 => {
            let _ = writeln!(out, "  [[dale2014]]");
            let _ = writeln!(out, "    fracAGN = 0.0");
            let _ = writeln!(out, "    alpha = {:.3}\n", req.alpha_dale);
        }
    }
    match req.agn_model {
        CigaleAgnModel::Skirtor2016 => {
            let _ = writeln!(out, "  [[skirtor2016]]");
            let _ = writeln!(out, "    t = {:.1}", req.tau_97);
            let _ = writeln!(out, "    pl = 1.0");
            let _ = writeln!(out, "    q = 1.0");
            let _ = writeln!(out, "    oa = 40");
            let _ = writeln!(out, "    R = 20");
            let _ = writeln!(out, "    Mcl = 0.97");
            let _ = writeln!(out, "    i = {:.1}", req.viewing_angle_deg);
            let _ = writeln!(out, "    disk_type = 1");
            let _ = writeln!(out, "    delta = -0.36");
            let _ = writeln!(out, "    fracAGN = {:.3}", req.frac_agn);
            let _ = writeln!(out, "    fracAGN_dale2014 = 0.0");
            let _ = writeln!(out, "    law = 0");
            let _ = writeln!(out, "    EBV = 0.03");
            let _ = writeln!(out, "    temperature = 100.0");
            let _ = writeln!(out, "    emissivity = 1.6\n");
        }
        CigaleAgnModel::Fritz2006 => {
            let _ = writeln!(out, "  [[fritz2006]]");
            let _ = writeln!(out, "    r_ratio = 60.0");
            let _ = writeln!(out, "    tau = {:.1}", req.tau_97);
            let _ = writeln!(out, "    beta = -0.5");
            let _ = writeln!(out, "    gamma = 0.0");
            let _ = writeln!(out, "    opening_angle = 100.0");
            let _ = writeln!(
                out,
                "    psy = {:.1}",
                (90.0 - req.viewing_angle_deg).clamp(0.0, 90.0)
            );
            let _ = writeln!(out, "    disk_type = 1");
            let _ = writeln!(out, "    delta = -0.36");
            let _ = writeln!(out, "    fracAGN = {:.3}", req.frac_agn);
            let _ = writeln!(out, "    fracAGN_dale2014 = 0.0");
            let _ = writeln!(out, "    law = 0");
            let _ = writeln!(out, "    EBV = 0.03");
            let _ = writeln!(out, "    temperature = 100.0");
            let _ = writeln!(out, "    emissivity = 1.6\n");
        }
    }
    let _ = writeln!(out, "  [[radio]]");
    let _ = writeln!(out, "    qir_sf = {:.2}", req.q_ir);
    let _ = writeln!(out, "    alpha_sf = {:.2}", req.alpha_sync);
    let _ = writeln!(out, "    R_agn = {:.2}", req.r_agn_radio);
    let _ = writeln!(out, "    alpha_agn = 0.70\n");
    let _ = writeln!(out, "  [[redshifting]]");
    let _ = writeln!(out, "    redshift = {:.4}\n", req.redshift);
    let _ = writeln!(out, "[analysis_params]");
    let _ = writeln!(out, "  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN");
    let _ = writeln!(out, "  save_best_sed = True");
    let _ = writeln!(out, "  save_chi2 = none");
    let _ = writeln!(out, "  lim_flag = noscaling");
    let _ = writeln!(out, "  mock_flag = False");
    let _ = writeln!(out, "  redshift_decimals = 3");
    let _ = writeln!(out, "  blocks = 1");
    out
}

/// Linearly interpolate log10(F_nu) in log10(lambda_obs) for synthetic broad-band photometry.
/// Returns `None` when `target_obs_um` falls outside the redshifted SED wavelength grid.
fn sample_band_flux_mjy(sed: &[CigaleSedPoint], target_obs_um: f64) -> Option<f64> {
    if sed.is_empty() {
        return None;
    }
    if target_obs_um < sed[0].lambda_obs_um || target_obs_um > sed[sed.len() - 1].lambda_obs_um {
        return None;
    }
    if (target_obs_um - sed[0].lambda_obs_um).abs() <= 1.0e-12 {
        return Some(sed[0].f_nu_total_mjy);
    }
    if (target_obs_um - sed[sed.len() - 1].lambda_obs_um).abs() <= 1.0e-12 {
        return Some(sed[sed.len() - 1].f_nu_total_mjy);
    }
    let idx = sed.partition_point(|p| p.lambda_obs_um < target_obs_um);
    let p0 = &sed[idx.saturating_sub(1)];
    let p1 = &sed[idx.min(sed.len() - 1)];
    let x0 = p0.lambda_obs_um.ln();
    let x1 = p1.lambda_obs_um.ln();
    let t = if (x1 - x0).abs() > 1.0e-12 {
        ((target_obs_um.ln() - x0) / (x1 - x0)).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let flux = if p0.f_nu_total_mjy > 0.0 && p1.f_nu_total_mjy > 0.0 {
        (p0.f_nu_total_mjy.ln() * (1.0 - t) + p1.f_nu_total_mjy.ln() * t).exp()
    } else {
        p0.f_nu_total_mjy * (1.0 - t) + p1.f_nu_total_mjy * t
    };
    Some(flux)
}

/// Clamp a floating-point value to `[lo, hi]`, falling back to `default` when non-finite.
use crate::math_util::finite_clamp;

/// Run the CIGALE UV-to-Radio Energy-Balance SED synthesizer from `0.1 um` to `1 m`.
pub fn run_cigale_sed(input: &CigaleRequest) -> CigaleResponse {
    let mut req = input.clone();
    let preset_enum = req
        .preset
        .as_deref()
        .and_then(CigalePreset::from_name)
        .unwrap_or(CigalePreset::StarFormingSpiral);
    let defaults = preset_enum.default_request();

    // Clamp parameters to physically valid CIGALE domains (NaN/Inf-safe)
    req.redshift = finite_clamp(req.redshift, 0.001, 10.0, defaults.redshift);
    req.log10_mstar_msun = finite_clamp(req.log10_mstar_msun, 7.0, 12.5, defaults.log10_mstar_msun);
    req.sfr_msun_yr = finite_clamp(req.sfr_msun_yr, 0.0, 5000.0, defaults.sfr_msun_yr);
    req.age_gyr = finite_clamp(req.age_gyr, 0.05, 13.5, defaults.age_gyr);
    req.tau_main_gyr = finite_clamp(req.tau_main_gyr, 0.05, 15.0, defaults.tau_main_gyr);
    req.metallicity = finite_clamp(req.metallicity, 0.0001, 0.05, defaults.metallicity);
    req.av_mag = finite_clamp(req.av_mag, 0.0, 8.0, defaults.av_mag);
    req.uv_bump_amplitude = finite_clamp(req.uv_bump_amplitude, 0.0, 5.0, defaults.uv_bump_amplitude);
    req.powerlaw_slope = finite_clamp(req.powerlaw_slope, -1.0, 0.5, defaults.powerlaw_slope);
    req.q_pah = finite_clamp(req.q_pah, 0.47, 7.32, defaults.q_pah);
    req.u_min = finite_clamp(req.u_min, 0.1, 80.0, defaults.u_min);
    req.gamma_dust = finite_clamp(req.gamma_dust, 0.0, 1.0, defaults.gamma_dust);
    req.alpha_dale = finite_clamp(req.alpha_dale, 0.0625, 4.0, defaults.alpha_dale);
    req.frac_agn = finite_clamp(req.frac_agn, 0.0, 0.95, defaults.frac_agn);
    req.viewing_angle_deg = finite_clamp(req.viewing_angle_deg, 0.0, 90.0, defaults.viewing_angle_deg);
    req.tau_97 = finite_clamp(req.tau_97, 1.0, 15.0, defaults.tau_97);
    req.q_ir = finite_clamp(req.q_ir, 1.0, 3.8, defaults.q_ir);
    req.alpha_sync = finite_clamp(req.alpha_sync, 0.3, 1.4, defaults.alpha_sync);
    req.r_agn_radio = finite_clamp(req.r_agn_radio, 0.0, 500.0, defaults.r_agn_radio);
    let n = req.num_points.clamp(120, 720);

    // Log-spaced rest-frame wavelength grid: 0.1 um to 1.0 m (1e6 um)
    let lambda_min_um = 0.1_f64;
    let lambda_max_um = 1.0e6_f64;
    let ln_min = lambda_min_um.ln();
    let d_ln = (lambda_max_um.ln() - ln_min) / (n - 1) as f64;
    let lam_step = d_ln.exp();
    let nu_step = 1.0 / lam_step;
    let mut lambdas_um = Vec::with_capacity(n);
    let mut nu_hz = Vec::with_capacity(n);
    let mut lam_cur = lambda_min_um;
    let mut nu_cur = C_UM_S / lambda_min_um;
    for i in 0..n {
        let (lam, nu) = if i == 0 {
            (lambda_min_um, C_UM_S / lambda_min_um)
        } else if i + 1 == n {
            (lambda_max_um, C_UM_S / lambda_max_um)
        } else {
            (lam_cur, nu_cur)
        };
        lambdas_um.push(lam);
        nu_hz.push(nu);
        lam_cur *= lam_step;
        nu_cur *= nu_step;
    }

    // 1. Intrinsic stellar population SED
    let l_nu_stellar_int = synthesize_stellar_l_nu(
        &lambdas_um,
        &nu_hz,
        req.log10_mstar_msun,
        req.sfr_msun_yr,
        req.age_gyr,
        req.tau_main_gyr,
        req.metallicity,
    );

    // 2. Dust attenuation & exact absorbed luminosity L_abs (fused single-pass integration)
    let mut a_mag = Vec::with_capacity(n);
    let mut l_nu_stellar_att = Vec::with_capacity(n);
    let mut l_stellar_int_w = 0.0_f64;
    let mut l_stellar_att_w = 0.0_f64;
    let mut l_abs_w = 0.0_f64;
    let mut prev_abs = 0.0_f64;
    const NEG_04_LN10: f64 = -0.4 * LN_10;
    let slope_step = if req.powerlaw_slope != 0.0 {
        (d_ln * req.powerlaw_slope).exp()
    } else {
        1.0
    };
    let mut slope_cur = if req.powerlaw_slope != 0.0 {
        (lambda_min_um * (1.0 / 0.55)).powf(req.powerlaw_slope)
    } else {
        1.0
    };
    for i in 0..n {
        let a = attenuation_curve_mag_with_slope(
            lambdas_um[i],
            req.av_mag,
            req.uv_bump_amplitude,
            slope_cur,
        );
        slope_cur *= slope_step;
        a_mag.push(a);
        let trans = (NEG_04_LN10 * a).exp();
        let l_int = l_nu_stellar_int[i];
        let l_att = l_int * trans;
        let l_abs = (l_int - l_att).max(0.0);
        l_nu_stellar_att.push(l_att);
        if i > 0 {
            let dnu = (nu_hz[i - 1] - nu_hz[i]).abs();
            l_stellar_int_w += 0.5 * (l_nu_stellar_int[i - 1] + l_int) * dnu;
            l_stellar_att_w += 0.5 * (l_nu_stellar_att[i - 1] + l_att) * dnu;
            l_abs_w += 0.5 * (prev_abs + l_abs) * dnu;
        }
        prev_abs = l_abs;
    }

    // 3. Strict energy-balance dust re-emission: L_dust === L_abs (in-place scaling)
    let (mut l_nu_dust, dust_raw_int) = dust_template_shape(
        &lambdas_um,
        &nu_hz,
        d_ln,
        req.dust_model,
        req.q_pah,
        req.u_min,
        req.gamma_dust,
        req.alpha_dale,
    );
    let l_dust_w = if l_abs_w > 0.0 && dust_raw_int > 0.0 {
        let norm = l_abs_w / dust_raw_int;
        for v in &mut l_nu_dust {
            *v *= norm;
        }
        integrate_over_nu(&nu_hz, &l_nu_dust)
    } else {
        l_nu_dust.fill(0.0);
        0.0
    };
    let energy_balance_rel_err = if l_abs_w > 0.0 {
        (l_dust_w - l_abs_w).abs() / l_abs_w
    } else {
        0.0
    };

    // 4. AGN torus + accretion disk
    let (l_nu_agn, l_agn_bol_w, l_agn_ir_w) = synthesize_agn_l_nu(
        &lambdas_um,
        &nu_hz,
        l_dust_w,
        req.agn_model,
        req.frac_agn,
        req.viewing_angle_deg,
        req.tau_97,
    );

    // 5. Radio synchrotron + free-free continuum via q_IR relation
    let (l_nu_radio, l_radio_1p4ghz_w_hz) = synthesize_radio_l_nu(
        &lambdas_um,
        &nu_hz,
        d_ln,
        l_dust_w,
        l_agn_bol_w,
        req.q_ir,
        req.alpha_sync,
        req.r_agn_radio,
    );

    // 6. Assemble decomposed SED & observed flux density in mJy
    let dl_mpc = luminosity_distance_mpc(req.redshift);
    let dl_m = dl_mpc * MPC_M;
    // F_nu [W m^-2 Hz^-1] = (1 + z) * L_nu / (4 pi D_L^2); 1 mJy = 1e-29 W m^-2 Hz^-1
    let w_hz_to_mjy = (1.0 + req.redshift) / (4.0 * PI * dl_m * dl_m * 1.0e-29);

    let one_plus_z = 1.0 + req.redshift;
    let inv_l_sun = 1.0 / L_SUN_W;
    let mut sed = Vec::with_capacity(n);
    for i in 0..n {
        let nu = nu_hz[i];
        let nu_over_lsun = nu * inv_l_sun;
        let tot_l_nu = l_nu_stellar_att[i] + l_nu_dust[i] + l_nu_agn[i] + l_nu_radio[i];
        sed.push(CigaleSedPoint {
            lambda_rest_um: lambdas_um[i],
            lambda_obs_um: lambdas_um[i] * one_plus_z,
            nu_rest_hz: nu,
            nu_l_nu_stellar_int_lsun: nu_over_lsun * l_nu_stellar_int[i],
            nu_l_nu_stellar_att_lsun: nu_over_lsun * l_nu_stellar_att[i],
            nu_l_nu_dust_lsun: nu_over_lsun * l_nu_dust[i],
            nu_l_nu_agn_lsun: nu_over_lsun * l_nu_agn[i],
            nu_l_nu_radio_lsun: nu_over_lsun * l_nu_radio[i],
            nu_l_nu_total_lsun: nu_over_lsun * tot_l_nu,
            f_nu_total_mjy: tot_l_nu * w_hz_to_mjy,
            attenuation_mag: a_mag[i],
        });
    }

    // 7. Synthetic broad-band UV-to-Radio photometry
    const BANDS: [(&str, &str, f64); 13] = [
        ("GALEX FUV", "UV", 0.153),
        ("GALEX NUV", "UV", 0.231),
        ("SDSS g", "Optical", 0.477),
        ("SDSS r", "Optical", 0.623),
        ("2MASS Ks", "NIR", 2.16),
        ("WISE W1", "NIR", 3.35),
        ("WISE W3", "MIR", 12.0),
        ("WISE W4", "MIR", 22.1),
        ("PACS 70", "FIR", 70.0),
        ("PACS 160", "FIR", 160.0),
        ("SPIRE 250", "Sub-mm", 250.0),
        ("ALMA B6", "Sub-mm", 1250.0),
        ("VLA 1.4 GHz", "Radio", 214_137.0),
    ];

    let photometry: Vec<CigaleBandFlux> = BANDS
        .iter()
        .map(|&(band, regime, lam_obs)| {
            // AB mag = -2.5 * log10(F_nu / 3631 Jy) = -2.5 * log10(F_mJy / 3.631e6)
            let (f_mjy, ab_mag) = match sample_band_flux_mjy(&sed, lam_obs) {
                Some(flux) => {
                    let mag = if flux > 1.0e-15 {
                        Some(-2.5 * (flux / 3.631e6).log10())
                    } else {
                        None
                    };
                    (flux, mag)
                }
                None => (0.0, None),
            };
            CigaleBandFlux {
                band: band.to_string(),
                regime: regime.to_string(),
                lambda_obs_um: lam_obs,
                f_nu_mjy: f_mjy,
                ab_mag,
            }
        })
        .collect();

    // Dust mass estimate: L_dust / (135 * U_mean * L_sun/M_sun) (Draine & Li 2007 Eq. 29).
    // Only defined for DL14 physical templates; Dale+14 empirical templates do not parameterize U_min/M_dust.
    let l_dust_lsun = l_dust_w / L_SUN_W;
    let m_dust_msun = match req.dust_model {
        CigaleDustModel::DraineLi2014 => {
            let u_mean = req.u_min * (1.0 + 4.5 * req.gamma_dust);
            Some((l_dust_lsun / (135.0 * u_mean.max(0.1))).max(0.0))
        }
        CigaleDustModel::Dale2014 => None,
    };

    let summary = CigaleEnergySummary {
        l_stellar_int_lsun: l_stellar_int_w / L_SUN_W,
        l_stellar_att_lsun: l_stellar_att_w / L_SUN_W,
        l_abs_lsun: l_abs_w / L_SUN_W,
        l_dust_lsun,
        energy_balance_rel_err,
        dust_reprocessed_fraction: if l_stellar_int_w > 0.0 {
            l_abs_w / l_stellar_int_w
        } else {
            0.0
        },
        l_agn_bol_lsun: l_agn_bol_w / L_SUN_W,
        l_agn_ir_lsun: l_agn_ir_w / L_SUN_W,
        l_ir_total_lsun: (l_dust_w + l_agn_ir_w) / L_SUN_W,
        l_radio_1p4ghz_w_hz,
        m_dust_msun,
        luminosity_distance_mpc: dl_mpc,
        ebv_mag: req.av_mag / 4.05,
    };

    CigaleResponse {
        preset_id: preset_enum.id().to_string(),
        preset_label: preset_enum.label().to_string(),
        dust_model: req.dust_model,
        agn_model: req.agn_model,
        redshift: req.redshift,
        lambda_min_um,
        lambda_max_um,
        summary,
        sed,
        photometry,
        pcigale_ini: generate_pcigale_ini(&req),
        bibtex: CIGALE_BIBTEX.to_string(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_cigale_exact_energy_balance_across_models_and_presets() {
        let presets = [
            CigalePreset::StarFormingSpiral,
            CigalePreset::UlirgStarburst,
            CigalePreset::Type1QuasarHost,
            CigalePreset::Type2ObscuredAgn,
            CigalePreset::HighzSmg,
        ];

        for preset in presets {
            for dust_model in [CigaleDustModel::DraineLi2014, CigaleDustModel::Dale2014] {
                let mut req = preset.default_request();
                req.dust_model = dust_model;
                let resp = run_cigale_sed(&req);

                assert!(resp.summary.l_abs_lsun > 0.0);
                assert!(resp.summary.l_dust_lsun > 0.0);

                let rel_err = (resp.summary.l_dust_lsun - resp.summary.l_abs_lsun).abs()
                    / resp.summary.l_abs_lsun;
                assert!(
                    rel_err < 1.0e-3,
                    "Energy balance violated for {:?}/{:?}: L_dust={}, L_abs={}, rel_err={}",
                    preset,
                    dust_model,
                    resp.summary.l_dust_lsun,
                    resp.summary.l_abs_lsun,
                    rel_err
                );
                assert!(resp.summary.energy_balance_rel_err < 1.0e-3);

                // Verify UV-to-Radio span: 0.1 um to 1 m (1e6 um)
                assert!((resp.sed.first().unwrap().lambda_rest_um - 0.1).abs() < 1.0e-9);
                assert!((resp.sed.last().unwrap().lambda_rest_um - 1.0e6).abs() < 1.0e-3);
            }
        }
    }

    #[test]
    fn test_cigale_radio_qir_relation_and_pcigale_ini() {
        let mut req_low_q = CigalePreset::StarFormingSpiral.default_request();
        req_low_q.q_ir = 2.0;
        let mut req_high_q = req_low_q.clone();
        req_high_q.q_ir = 3.0;

        let r_low = run_cigale_sed(&req_low_q);
        let r_high = run_cigale_sed(&req_high_q);

        // Increasing q_IR by 1.0 decreases L_1.4GHz by exactly a factor of 10
        let ratio = r_low.summary.l_radio_1p4ghz_w_hz / r_high.summary.l_radio_1p4ghz_w_hz;
        assert!(
            (ratio - 10.0).abs() < 1.0e-6,
            "Expected 10x radio luminosity ratio for delta q_IR = 1.0, got {ratio}"
        );

        assert!(r_low.pcigale_ini.contains("sed_modules = sfhdelayed, bc03"));
        assert!(r_low.pcigale_ini.contains("[[dl2014]]"));
        assert!(r_low.pcigale_ini.contains("[[skirtor2016]]"));
        assert!(r_low.pcigale_ini.contains("[[radio]]"));
        assert!(r_low.bibtex.contains("Boquien2019A&A...622A.103B"));
        assert!(r_low.bibtex.contains("Yang2022ApJ...927..192Y"));
    }

    #[test]
    fn test_cigale_zero_attenuation_gives_zero_dust() {
        let mut req = CigalePreset::StarFormingSpiral.default_request();
        req.av_mag = 0.0;
        let resp = run_cigale_sed(&req);
        assert_eq!(resp.summary.l_abs_lsun, 0.0);
        assert_eq!(resp.summary.l_dust_lsun, 0.0);
        assert_eq!(resp.summary.energy_balance_rel_err, 0.0);
    }

    #[test]
    fn test_cigale_nan_and_inf_inputs_produce_finite_outputs() {
        let mut req = CigalePreset::StarFormingSpiral.default_request();
        req.redshift = f64::NAN;
        req.log10_mstar_msun = f64::INFINITY;
        req.sfr_msun_yr = f64::NEG_INFINITY;
        req.av_mag = f64::NAN;
        req.u_min = f64::NAN;
        req.frac_agn = f64::INFINITY;
        req.viewing_angle_deg = f64::NAN;
        req.q_ir = f64::NAN;
        req.r_agn_radio = f64::INFINITY;
        req.num_points = 5; // below min 120

        let resp = run_cigale_sed(&req);
        assert_eq!(resp.sed.len(), 120);
        assert!(resp.summary.l_abs_lsun.is_finite());
        assert!(resp.summary.l_dust_lsun.is_finite());
        assert!(resp.summary.energy_balance_rel_err.is_finite());
        assert!(resp.summary.energy_balance_rel_err < 1.0e-3);
        assert!(resp.summary.m_dust_msun.is_some_and(f64::is_finite));
        assert!(resp.summary.luminosity_distance_mpc.is_finite());
        for pt in &resp.sed {
            assert!(pt.nu_l_nu_total_lsun.is_finite());
            assert!(pt.f_nu_total_mjy.is_finite());
            assert!(pt.attenuation_mag.is_finite());
        }
        for band in &resp.photometry {
            assert!(band.f_nu_mjy.is_finite());
            if let Some(m) = band.ab_mag {
                assert!(m.is_finite());
            }
        }
    }

    #[test]
    fn test_cigale_agn_type1_vs_type2_and_fritz_ini() {
        let mut req_t1 = CigalePreset::Type1QuasarHost.default_request();
        req_t1.viewing_angle_deg = 15.0;
        let mut req_t2 = req_t1.clone();
        req_t2.viewing_angle_deg = 80.0;
        req_t2.agn_model = CigaleAgnModel::Fritz2006;

        let r1 = run_cigale_sed(&req_t1);
        let r2 = run_cigale_sed(&req_t2);

        // Type 1 (face-on) should have much brighter UV accretion disk at ~0.25 um than Type 2 (edge-on)
        let uv_t1 = r1
            .sed
            .iter()
            .min_by(|a, b| (a.lambda_rest_um - 0.25).abs().total_cmp(&(b.lambda_rest_um - 0.25).abs()))
            .unwrap()
            .nu_l_nu_agn_lsun;
        let uv_t2 = r2
            .sed
            .iter()
            .min_by(|a, b| (a.lambda_rest_um - 0.25).abs().total_cmp(&(b.lambda_rest_um - 0.25).abs()))
            .unwrap()
            .nu_l_nu_agn_lsun;
        assert!(uv_t1 > uv_t2 * 3.0, "Expected Type 1 UV AGN ({uv_t1}) >> Type 2 ({uv_t2})");
        assert!(r2.pcigale_ini.contains("[[fritz2006]]"));
    }

    #[test]
    fn test_pcigale_ini_preserves_mass_and_sfr_normalization() {
        let mut req_low = CigalePreset::StarFormingSpiral.default_request();
        req_low.log10_mstar_msun = 10.0;
        req_low.sfr_msun_yr = 1.0;

        let mut req_high = req_low.clone();
        req_high.log10_mstar_msun = 11.0;
        req_high.sfr_msun_yr = 10.0;

        let ini_low = generate_pcigale_ini(&req_low);
        let ini_high = generate_pcigale_ini(&req_high);

        assert!(ini_low.contains("normalise = False"));
        assert!(!ini_low.contains("normalise = True"));
        assert!(ini_high.contains("normalise = False"));

        let parse_field = |ini: &str, key: &str| -> f64 {
            ini.lines()
                .find_map(|line| {
                    let trimmed = line.trim();
                    trimmed
                        .strip_prefix(&format!("{key} = "))
                        .and_then(|v| v.parse::<f64>().ok())
                })
                .expect("missing field in pcigale.ini")
        };

        let sfr_a_low = parse_field(&ini_low, "sfr_A");
        let sfr_a_high = parse_field(&ini_high, "sfr_A");
        // Scaling M_star and SFR by 10x must scale sfr_A by 10x
        let ratio = sfr_a_high / sfr_a_low;
        assert!(
            (ratio - 10.0).abs() < 1.0e-3,
            "Expected 10x sfr_A scaling, got ratio={ratio} ({sfr_a_low} -> {sfr_a_high})"
        );

        // Starburst preset with elevated SFR should produce non-zero f_burst
        let ulirg_ini = generate_pcigale_ini(&CigalePreset::UlirgStarburst.default_request());
        let f_burst = parse_field(&ulirg_ini, "f_burst");
        assert!(f_burst > 0.01 && f_burst <= 0.5, "Unexpected ULIRG f_burst={f_burst}");
    }

    #[test]
    fn test_out_of_grid_photometry_not_clamped() {
        // High-z SMG at z = 2.50: observed grid starts at 0.1 * 3.5 = 0.35 um
        let smg = run_cigale_sed(&CigalePreset::HighzSmg.default_request());
        let fuv = smg.photometry.iter().find(|b| b.band == "GALEX FUV").unwrap();
        let nuv = smg.photometry.iter().find(|b| b.band == "GALEX NUV").unwrap();
        let sdss_g = smg.photometry.iter().find(|b| b.band == "SDSS g").unwrap();
        assert_eq!(fuv.f_nu_mjy, 0.0);
        assert!(fuv.ab_mag.is_none());
        assert_eq!(nuv.f_nu_mjy, 0.0);
        assert!(nuv.ab_mag.is_none());
        assert!(sdss_g.f_nu_mjy > 0.0);
        assert!(sdss_g.ab_mag.is_some());

        // Type 2 AGN at z = 0.80: observed grid starts at 0.1 * 1.8 = 0.18 um
        let t2 = run_cigale_sed(&CigalePreset::Type2ObscuredAgn.default_request());
        let t2_fuv = t2.photometry.iter().find(|b| b.band == "GALEX FUV").unwrap();
        let t2_nuv = t2.photometry.iter().find(|b| b.band == "GALEX NUV").unwrap();
        assert_eq!(t2_fuv.f_nu_mjy, 0.0);
        assert!(t2_fuv.ab_mag.is_none());
        assert!(t2_nuv.f_nu_mjy > 0.0);
        assert!(t2_nuv.ab_mag.is_some());
    }

    #[test]
    fn test_dale2014_dust_mass_unavailable_and_independent_of_umin() {
        let mut req_a = CigalePreset::HighzSmg.default_request();
        req_a.dust_model = CigaleDustModel::Dale2014;
        req_a.u_min = 1.0;

        let mut req_b = req_a.clone();
        req_b.u_min = 50.0;

        let resp_a = run_cigale_sed(&req_a);
        let resp_b = run_cigale_sed(&req_b);

        assert!(resp_a.summary.m_dust_msun.is_none());
        assert!(resp_b.summary.m_dust_msun.is_none());
        assert!((resp_a.summary.l_dust_lsun - resp_b.summary.l_dust_lsun).abs() < 1.0e-9);

        let mut req_dl = req_a.clone();
        req_dl.dust_model = CigaleDustModel::DraineLi2014;
        let resp_dl = run_cigale_sed(&req_dl);
        assert!(resp_dl.summary.m_dust_msun.is_some_and(|m| m > 0.0 && m.is_finite()));
    }

    #[test]
    fn wave95a_cigale_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. PlanckTempCache parity against direct Planck formula
        for &temp_k in &[25.0, 115.0, 1100.0, 4200.0, 27_500.0] {
            let cache = PlanckTempCache::new(temp_k);
            for &lam_um in &[0.15, 0.55, 2.2, 10.0, 100.0, 1000.0] {
                let nu = C_M_S / (lam_um * 1.0e-6);
                let x = (H_PLANCK * nu) / (K_BOLTZ * temp_k.max(2.725));
                let ref_val = if x > 700.0 {
                    0.0
                } else if x < 1.0e-6 {
                    (nu * nu) * (2.0 * K_BOLTZ * temp_k / (C_M_S * C_M_S))
                } else {
                    (2.0 * H_PLANCK * nu * nu * nu / (C_M_S * C_M_S)) / x.exp_m1()
                };
                assert!(
                    rel(cache.eval_nu(nu), ref_val) <= 1.0e-12,
                    "Planck cache mismatch at T={temp_k}, lam={lam_um}"
                );
            }
        }

        // 2. Attenuation curve parity across FUV, optical, NIR, FIR
        for &lam_um in &[0.10_f64, 0.2175, 0.55, 1.25, 4.5, 25.0] {
            let got = attenuation_curve_mag(lam_um, 1.5, 1.2, -0.15);
            let rv = 4.05;
            let k_base = if lam_um < 0.12 {
                let k_012 = 2.659
                    * (-2.156 + 1.509 / 0.12 - 0.198 / (0.12 * 0.12) + 0.011 / 0.12_f64.powi(3))
                    + rv;
                k_012 * (0.12 / lam_um.max(0.0912)).powf(0.42)
            } else if lam_um <= 0.63 {
                let inv = 1.0 / lam_um;
                (2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + rv)
                    .max(0.0)
            } else if lam_um <= 2.20 {
                (2.659 * (-1.857 + 1.040 / lam_um) + rv).max(0.0)
            } else {
                let k_220 = (2.659 * (-1.857 + 1.040 / 2.20) + rv).max(0.1);
                k_220 * (lam_um / 2.20).powf(-1.75)
            };
            let bump = 1.2 * drude_profile(lam_um, 0.2175, 0.035 / 0.2175);
            let slope = (lam_um / 0.55).powf(-0.15);
            let roll = if lam_um > 10.0 {
                (10.0 / lam_um).powf(2.0)
            } else {
                1.0
            };
            let ref_a = ((1.5 / rv) * (k_base + bump) * slope * roll).max(0.0);
            assert!(
                rel(got, ref_a) <= 1.0e-12,
                "Attenuation mismatch at lam={lam_um}: got={got} ref={ref_a}"
            );
        }

        // 3. Full DL2014 + Dale2014 + Type 1/2 AGN energy balance & pcigale.ini parity
        for preset in [CigalePreset::Type1QuasarHost, CigalePreset::HighzSmg] {
            let res = run_cigale_sed(&preset.default_request());
            assert!(res.summary.energy_balance_rel_err <= 1.0e-12);
            assert!(res.summary.l_agn_bol_lsun > 0.0);
            assert!(res.pcigale_ini.contains("[analysis_params]"));
        }
    }

    #[test]
    fn wave108g_cigale_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        let mut req = CigalePreset::Type1QuasarHost.default_request();
        req.powerlaw_slope = -0.25;
        req.r_agn_radio = 25.0;
        req.num_points = 240;

        let res_dl = run_cigale_sed(&req);
        let mut req_dale = req.clone();
        req_dale.dust_model = CigaleDustModel::Dale2014;
        let res_dale = run_cigale_sed(&req_dale);

        // 1. Wavelength & frequency grid parity against direct exp()
        let n = req.num_points;
        let ln_min = 0.1_f64.ln();
        let d_ln = (1.0e6_f64.ln() - ln_min) / (n - 1) as f64;
        for (i, pt) in res_dl.sed.iter().enumerate() {
            let lam_ref = if i == 0 {
                0.1_f64
            } else if i + 1 == n {
                1.0e6_f64
            } else {
                (ln_min + i as f64 * d_ln).exp()
            };
            let nu_ref = C_UM_S / lam_ref;
            assert!(rel(pt.lambda_rest_um, lam_ref) <= 1.0e-12, "lam parity at i={i}");
            assert!(rel(pt.nu_rest_hz, nu_ref) <= 1.0e-12, "nu parity at i={i}");
            let a_ref = attenuation_curve_mag(
                lam_ref,
                req.av_mag,
                req.uv_bump_amplitude,
                req.powerlaw_slope,
            );
            assert!(
                rel(pt.attenuation_mag, a_ref) <= 1.0e-12,
                "attenuation parity at i={i}: got={} ref={}",
                pt.attenuation_mag,
                a_ref
            );
        }

        // 2. Radio tail multiplicative stepping parity against direct ln/exp formula
        let l_dust_w = res_dl.summary.l_dust_lsun * L_SUN_W;
        let l_agn_bol_w = res_dl.summary.l_agn_bol_lsun * L_SUN_W;
        let l_1p4_sf = l_dust_w / (HELOU_NORM_HZ * (req.q_ir * LN_10).exp());
        let l_1p4_agn = req.r_agn_radio * (l_agn_bol_w / 1.5e15) * 0.25;
        for (i, pt) in res_dl.sed.iter().enumerate() {
            let nu = pt.nu_rest_hz;
            let x = nu / 6.0e11;
            let hf_cut = (-(x * x)).exp();
            let l_nu_ref = if hf_cut >= 1.0e-12 {
                let ratio = nu / NU_1P4_GHZ;
                (l_1p4_sf * 0.90 * ratio.powf(-req.alpha_sync)
                    + l_1p4_sf * 0.10 * ratio.powf(-0.10)
                    + l_1p4_agn * ratio.powf(-0.70))
                    * hf_cut
            } else {
                0.0
            };
            let nu_l_nu_ref = nu * l_nu_ref / L_SUN_W;
            assert!(
                rel(pt.nu_l_nu_radio_lsun, nu_l_nu_ref) <= 1.0e-12,
                "radio parity at i={i}: got={} ref={}",
                pt.nu_l_nu_radio_lsun,
                nu_l_nu_ref
            );
        }

        // 3. Exact energy balance preserved for both DL2014 and Dale2014
        assert!(res_dl.summary.energy_balance_rel_err <= 1.0e-12);
        assert!(res_dale.summary.energy_balance_rel_err <= 1.0e-12);
        assert!(res_dale.summary.l_dust_lsun > 0.0);
    }
}
