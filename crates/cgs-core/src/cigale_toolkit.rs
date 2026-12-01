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
use std::f64::consts::PI;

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

/// Flat Lambda-CDM luminosity distance in Mpc (H0 = 70, Om = 0.3, OL = 0.7).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    let z = z.max(1.0e-5);
    let h0 = 70.0;
    let om = 0.3;
    let ol = 0.7;
    let c_kms = 299_792.458;
    let steps = 256usize;
    let dz = z / steps as f64;
    let mut dc = 0.0;
    for i in 0..steps {
        let z0 = i as f64 * dz;
        let z1 = (i + 1) as f64 * dz;
        let e0 = (om * (1.0 + z0).powi(3) + ol).sqrt();
        let e1 = (om * (1.0 + z1).powi(3) + ol).sqrt();
        dc += 0.5 * (1.0 / e0 + 1.0 / e1) * dz;
    }
    (1.0 + z) * (c_kms / h0) * dc
}

/// Normalized Planck function B_nu(T) in arbitrary units (peak ~ 1) to avoid overflow/underflow.
fn planck_nu_shape(lambda_um: f64, temp_k: f64) -> f64 {
    let lam_m = lambda_um * 1.0e-6;
    let nu = C_M_S / lam_m;
    let x = (H_PLANCK * nu) / (K_BOLTZ * temp_k.max(2.725));
    if x > 700.0 {
        return 0.0;
    }
    if x < 1.0e-6 {
        return (nu * nu) * (2.0 * K_BOLTZ * temp_k / (C_M_S * C_M_S));
    }
    (2.0 * H_PLANCK * nu * nu * nu / (C_M_S * C_M_S)) / x.exp_m1()
}

/// Drude profile centered at `lam0_um` with fractional width `gamma_frac`.
fn drude_profile(lam_um: f64, lam0_um: f64, gamma_frac: f64) -> f64 {
    let r = lam_um / lam0_um;
    let denom = (r - 1.0 / r).powi(2) + gamma_frac * gamma_frac;
    (gamma_frac * gamma_frac) / denom.max(1.0e-12)
}

/// Modified Calzetti (2000) + Leitherer (2002) attenuation curve A(lambda) in magnitudes.
fn attenuation_curve_mag(
    lambda_um: f64,
    av_mag: f64,
    uv_bump_amp: f64,
    powerlaw_slope: f64,
) -> f64 {
    if av_mag <= 0.0 {
        return 0.0;
    }
    let rv = 4.05;
    let ebv = av_mag / rv;
    let k_base = if lambda_um < 0.12 {
        // Smooth Leitherer+02 FUV extrapolation below 0.12 um
        let k_012 = 2.659 * (-2.156 + 1.509 / 0.12 - 0.198 / (0.12 * 0.12) + 0.011 / (0.12_f64.powi(3))) + rv;
        k_012 * (0.12 / lambda_um.max(0.0912)).powf(0.42)
    } else if lambda_um <= 0.63 {
        let inv = 1.0 / lambda_um;
        (2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + rv).max(0.0)
    } else if lambda_um <= 2.20 {
        let inv = 1.0 / lambda_um;
        (2.659 * (-1.857 + 1.040 * inv) + rv).max(0.0)
    } else {
        // Smooth power-law roll-off in NIR/MIR
        let k_220 = (2.659 * (-1.857 + 1.040 / 2.20) + rv).max(0.1);
        k_220 * (lambda_um / 2.20).powf(-1.75)
    };

    // Noll+09 / Boquien+19 power-law slope modification & 2175 A Drude bump
    let bump = uv_bump_amp * drude_profile(lambda_um, 0.2175, 0.035 / 0.2175);
    let slope_factor = (lambda_um / 0.55).powf(powerlaw_slope);
    let a_lam = ebv * (k_base + bump) * slope_factor;

    // Physical cutoff in FIR/radio so dust does not self-attenuate at mm/radio
    let fir_rolloff = if lambda_um > 10.0 {
        (10.0 / lambda_um).powf(2.0)
    } else {
        1.0
    };
    (a_lam * fir_rolloff).max(0.0)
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

    for (i, &lam) in lambdas_um.iter().enumerate() {
        if lam > 60.0 {
            continue;
        }
        // Lyman break (< 0.0912 um) and Balmer/4000A break features
        let lyman_t = if lam < 0.0912 { 0.05 } else { 1.0 };
        let balmer_young = if lam < 0.3646 { 0.72 } else { 1.0 };
        let balmer_mid = if lam < 0.375 { 0.40 } else { 1.0 };
        let d4000_old = if lam < 0.40 {
            0.22 * z_factor.powf(-0.15)
        } else {
            1.0
        };
        // 1.6 um H- opacity bump in evolved stellar atmospheres
        let h_minus_bump = 1.0 + 0.25 * (-((lam - 1.62) / 0.35).powi(2)).exp();
        // Smooth Rayleigh-Jeans taper past 20 um
        let mir_taper = if lam > 20.0 {
            (20.0 / lam).powf(2.5)
        } else {
            1.0
        };

        raw_young[i] =
            (planck_nu_shape(lam, t_young) + 0.35 * planck_nu_shape(lam, 14_500.0))
                * lyman_t
                * balmer_young
                * mir_taper;
        raw_mid[i] = planck_nu_shape(lam, t_mid) * lyman_t * balmer_mid * mir_taper;
        raw_old[i] =
            planck_nu_shape(lam, t_old) * lyman_t * d4000_old * h_minus_bump * mir_taper;
    }

    let iy = integrate_over_nu(nu_hz, &raw_young).max(1.0e-30);
    let im = integrate_over_nu(nu_hz, &raw_mid).max(1.0e-30);
    let io = integrate_over_nu(nu_hz, &raw_old).max(1.0e-30);

    let mut out = vec![0.0; lambdas_um.len()];
    for i in 0..lambdas_um.len() {
        out[i] = raw_young[i] * (young_l_w / iy)
            + raw_mid[i] * (mid_l_w / im)
            + raw_old[i] * (old_l_w / io);
    }
    out
}

/// Unnormalized IR dust emission template S_nu(lambda) for DL2014 or Dale+14.
fn dust_template_shape(
    lambdas_um: &[f64],
    model: CigaleDustModel,
    q_pah: f64,
    u_min: f64,
    gamma_dust: f64,
    alpha_dale: f64,
) -> Vec<f64> {
    // Aromatic PAH complexes (lambda0_um, gamma_frac, relative weight)
    const PAH_BANDS: [(f64, f64, f64); 7] = [
        (3.30, 0.045, 0.25),
        (6.22, 0.055, 0.85),
        (7.70, 0.095, 1.85),
        (8.60, 0.055, 0.70),
        (11.30, 0.050, 1.35),
        (12.70, 0.060, 0.65),
        (17.00, 0.090, 0.55),
    ];

    let mut out = vec![0.0; lambdas_um.len()];
    let beta = 1.85;

    match model {
        CigaleDustModel::DraineLi2014 => {
            let t_cold = 18.2 * u_min.clamp(0.1, 80.0).powf(1.0 / 6.0);
            let t_warm_list = [42.0, 75.0, 135.0];
            let warm_weights = [0.65, 0.27, 0.08];
            let gamma = gamma_dust.clamp(0.0, 1.0);
            let pah_scale = (q_pah / 2.5).clamp(0.05, 4.0) * 0.09;

            for (i, &lam) in lambdas_um.iter().enumerate() {
                if lam < 1.5 || lam > 20_000.0 {
                    continue;
                }
                let kappa = (100.0 / lam).powf(beta);
                let cold = (1.0 - gamma) * kappa * planck_nu_shape(lam, t_cold);
                let mut warm = 0.0;
                for (&tw, &ww) in t_warm_list.iter().zip(warm_weights.iter()) {
                    warm += gamma * ww * kappa * planck_nu_shape(lam, tw) * (t_cold / tw).powf(4.2);
                }
                let mut pah = 0.0;
                if (2.2..=30.0).contains(&lam) {
                    for &(l0, gf, w) in &PAH_BANDS {
                        pah += w * drude_profile(lam, l0, gf);
                    }
                    // Scale PAH relative to peak cold dust emission
                    let ref_cold = planck_nu_shape(100.0, t_cold);
                    pah *= pah_scale * ref_cold * (lam / 7.7).powf(1.1);
                }
                // Sub-mm/mm Rayleigh-Jeans continuity
                let mm_taper = if lam > 3000.0 {
                    (3000.0 / lam).powf(0.5)
                } else {
                    1.0
                };
                out[i] = (cold + warm + pah).max(0.0) * mm_taper;
            }
        }
        CigaleDustModel::Dale2014 => {
            // Dale+14 heating intensity distribution dM_d/dU ~ U^(-alpha)
            let alpha = alpha_dale.clamp(0.0625, 4.0);
            let u_grid = [0.5_f64, 1.5, 4.0, 12.0, 35.0, 100.0, 300.0];
            let ref_peak = planck_nu_shape(95.0, 22.0);
            let pah_scale = 0.075 * (alpha / 2.0).clamp(0.3, 2.0);

            for (i, &lam) in lambdas_um.iter().enumerate() {
                if lam < 1.5 || lam > 20_000.0 {
                    continue;
                }
                let kappa = (100.0 / lam).powf(beta);
                let mut sum = 0.0;
                for &u in &u_grid {
                    let t_d = 17.5 * u.powf(1.0 / 5.8);
                    let w_u = u.powf(-alpha);
                    sum += w_u * kappa * planck_nu_shape(lam, t_d);
                }
                let mut pah = 0.0;
                if (2.2..=30.0).contains(&lam) {
                    for &(l0, gf, w) in &PAH_BANDS {
                        pah += w * drude_profile(lam, l0, gf);
                    }
                    pah *= pah_scale * ref_peak * (lam / 7.7).powf(1.1);
                }
                out[i] = (sum + pah).max(0.0);
            }
        }
    }
    out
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
    let type1_vis = 1.0 / (1.0 + ((theta - 40.0) / 8.0).exp());
    let tau = tau_97.clamp(1.0, 15.0);
    let is_clumpy = matches!(model, CigaleAgnModel::Skirtor2016);

    let mut raw = vec![0.0; lambdas_um.len()];
    let mut raw_ir_only = vec![0.0; lambdas_um.len()];

    for (i, &lam) in lambdas_um.iter().enumerate() {
        if lam > 5000.0 {
            continue;
        }
        // 1) Accretion disk (Big Blue Bump) visible for Type 1 / partially obscured for Type 2
        let disk_raw = if (0.08..=5.0).contains(&lam) {
            let nu_shape = (lam / 0.25).powf(0.5) * (-(0.11 / lam).powf(1.5)).exp()
                * (-(lam / 1.5).powf(1.8)).exp();
            // Scale disk to ~1.2x torus peak for unobscured Type 1
            nu_shape * (0.04 + 0.96 * type1_vis) * 1.4e-13
        } else {
            0.0
        };

        // 2) Torus thermal emission: hot graphite (1100 K) + warm silicate (340 K) + outer (120 K)
        let hot_w = if is_clumpy { 0.45 } else { 0.35 };
        let torus_base = hot_w * planck_nu_shape(lam, 1100.0) * 1.0e-3
            + 0.42 * planck_nu_shape(lam, 320.0)
            + 0.22 * planck_nu_shape(lam, 115.0) * 3.5;

        // 9.7 um silicate feature: emission in Type 1, absorption trough in Type 2
        let sil_97 = drude_profile(lam, 9.7, 0.24);
        let sil_18 = drude_profile(lam, 18.0, 0.28);
        let sil_depth = if is_clumpy { 0.11 } else { 0.18 } * tau;
        let sil_mod = if type1_vis > 0.5 {
            1.0 + 0.22 * (type1_vis - 0.5) * 2.0 * (sil_97 + 0.45 * sil_18)
        } else {
            let obsc = (0.5 - type1_vis) * 2.0;
            (-obsc * sil_depth * (sil_97 + 0.35 * sil_18)).exp()
        };

        // Sub-mm roll-off for torus
        let submm_cut = if lam > 100.0 {
            (100.0 / lam).powf(2.2)
        } else {
            1.0
        };

        let val = (disk_raw + torus_base * sil_mod * submm_cut).max(0.0);
        raw[i] = val;
        if (8.0..=1000.0).contains(&lam) {
            raw_ir_only[i] = val;
        }
    }

    let ir_int = integrate_over_nu(nu_hz, &raw_ir_only).max(1.0e-30);
    let scale = target_l_agn_ir_w / ir_int;
    let out: Vec<f64> = raw.iter().map(|&v| v * scale).collect();
    let l_agn_bol_w = integrate_over_nu(nu_hz, &out);
    (out, l_agn_bol_w, target_l_agn_ir_w)
}

/// Synthesize star-forming synchrotron + free-free radio continuum via the q_IR relation
/// plus optional radio-loud AGN jet emission.
fn synthesize_radio_l_nu(
    lambdas_um: &[f64],
    nu_hz: &[f64],
    l_dust_w: f64,
    l_agn_bol_w: f64,
    q_ir: f64,
    alpha_sync: f64,
    r_agn_radio: f64,
) -> (Vec<f64>, f64) {
    // CIGALE radio module: L_1.4GHz,SF = L_IR / (3.75e12 Hz * 10^q_IR)
    let l_1p4_sf = if l_dust_w > 0.0 {
        l_dust_w / (HELOU_NORM_HZ * 10.0_f64.powf(q_ir.clamp(1.0, 3.8)))
    } else {
        0.0
    };
    // Optional radio-loud AGN jet (scaled by R_AGN and L_AGN,bol)
    let l_1p4_agn = if r_agn_radio > 0.0 && l_agn_bol_w > 0.0 {
        let l_2500a_proxy = l_agn_bol_w / (1.5e15);
        r_agn_radio.clamp(0.0, 500.0) * l_2500a_proxy * 0.25
    } else {
        0.0
    };
    let l_1p4_tot = l_1p4_sf + l_1p4_agn;

    let mut out = vec![0.0; lambdas_um.len()];
    let f_sync = 0.90;
    let f_ff = 0.10;
    let alpha_sf = alpha_sync.clamp(0.3, 1.4);

    for (i, &nu) in nu_hz.iter().enumerate() {
        // High-frequency cutoff above 300 GHz (lambda < 1 mm)
        let hf_cut = (-(nu / 6.0e11).powf(2.0)).exp();
        if hf_cut < 1.0e-12 {
            continue;
        }
        let ratio = nu / NU_1P4_GHZ;
        let sf_sync = l_1p4_sf * f_sync * ratio.powf(-alpha_sf);
        let sf_ff = l_1p4_sf * f_ff * ratio.powf(-0.10);
        let agn_jet = l_1p4_agn * ratio.powf(-0.70);
        out[i] = (sf_sync + sf_ff + agn_jet) * hf_cut;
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

    let dust_block = match req.dust_model {
        CigaleDustModel::DraineLi2014 => format!(
            "  [[dl2014]]\n    qpah = {:.2}\n    umin = {:.2}\n    alpha = 2.0\n    gamma = {:.3}",
            req.q_pah, req.u_min, req.gamma_dust
        ),
        CigaleDustModel::Dale2014 => format!(
            "  [[dale2014]]\n    fracAGN = 0.0\n    alpha = {:.3}",
            req.alpha_dale
        ),
    };

    let agn_block = match req.agn_model {
        CigaleAgnModel::Skirtor2016 => format!(
            "  [[skirtor2016]]\n    t = {:.1}\n    pl = 1.0\n    q = 1.0\n    oa = 40\n    R = 20\n    Mcl = 0.97\n    i = {:.1}\n    disk_type = 1\n    delta = -0.36\n    fracAGN = {:.3}\n    fracAGN_dale2014 = 0.0\n    law = 0\n    EBV = 0.03\n    temperature = 100.0\n    emissivity = 1.6",
            req.tau_97, req.viewing_angle_deg, req.frac_agn
        ),
        CigaleAgnModel::Fritz2006 => format!(
            "  [[fritz2006]]\n    r_ratio = 60.0\n    tau = {:.1}\n    beta = -0.5\n    gamma = 0.0\n    opening_angle = 100.0\n    psy = {:.1}\n    disk_type = 1\n    delta = -0.36\n    fracAGN = {:.3}\n    fracAGN_dale2014 = 0.0\n    law = 0\n    EBV = 0.03\n    temperature = 100.0\n    emissivity = 1.6",
            req.tau_97,
            (90.0 - req.viewing_angle_deg).clamp(0.0, 90.0),
            req.frac_agn
        ),
    };

    format!(
        r#"# Generated by HaloSight CIGALE UV-to-Radio Energy-Balance Studio
# Reference: Boquien et al. (2019, A&A 622, A103) & Yang et al. (2022, ApJ 927, 192)
# Target amplitude: log10(M_star/M_sun) = {log10_mstar:.2}, SFR = {sfr:.2} M_sun/yr

data_file = observations.txt
parameters_file =
sed_modules = sfhdelayed, bc03, dustatt_modified_starburst, {dust_mod}, {agn_mod}, radio, redshifting
analysis_method = pdf_analysis
cores = 4

bands = galex.FUV, galex.NUV, sdss.gp, sdss.rp, 2mass.Ks, wise.W1, wise.W3, wise.W4, herschel.pacs.70, herschel.pacs.160, herschel.spire.PSW, alma.B6, radio.1.4GHz
properties = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN, radio.L_1400MHz
additionalerror = 0.1

[sed_modules_params]

  [[sfhdelayed]]
    tau_main = {tau_myr:.0}
    age_main = {age_myr:.0}
    tau_burst = {tau_burst_myr:.1}
    age_burst = {age_burst_myr:.1}
    f_burst = {f_burst:.4}
    sfr_A = {sfr_a:.4e}
    normalise = False

  [[bc03]]
    imf = 1
    metallicity = {metal:.4}
    separation_age = 10

  [[dustatt_modified_starburst]]
    E_BV_lines = {ebv_lines:.3}
    E_BV_factor = 0.44
    uv_bump_wavelength = 217.5
    uv_bump_width = 35.0
    uv_bump_amplitude = {uv_bump:.2}
    powerlaw_slope = {slope:.2}
    Ext_law_emission_lines = 1
    Rv = 4.05

{dust_block}

{agn_block}

  [[radio]]
    qir_sf = {q_ir:.2}
    alpha_sf = {alpha_sync:.2}
    R_agn = {r_agn:.2}
    alpha_agn = 0.70

  [[redshifting]]
    redshift = {z:.4}

[analysis_params]
  variables = sfh.sfr, stellar.m_star, dust.luminosity, agn.fracAGN
  save_best_sed = True
  save_chi2 = none
  lim_flag = noscaling
  mock_flag = False
  redshift_decimals = 3
  blocks = 1
"#,
        log10_mstar = req.log10_mstar_msun,
        sfr = req.sfr_msun_yr,
        dust_mod = dust_mod,
        agn_mod = agn_mod,
        tau_myr = tau_myr,
        age_myr = age_myr,
        tau_burst_myr = tau_burst_myr,
        age_burst_myr = age_burst_myr,
        f_burst = f_burst,
        sfr_a = sfr_a,
        metal = req.metallicity,
        ebv_lines = ebv / 0.44,
        uv_bump = req.uv_bump_amplitude,
        slope = req.powerlaw_slope,
        dust_block = dust_block,
        agn_block = agn_block,
        q_ir = req.q_ir,
        alpha_sync = req.alpha_sync,
        r_agn = req.r_agn_radio,
        z = req.redshift,
    )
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
#[inline]
fn finite_clamp(v: f64, lo: f64, hi: f64, default: f64) -> f64 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        default.clamp(lo, hi)
    }
}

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
    let log_min = lambda_min_um.log10();
    let log_max = lambda_max_um.log10();
    let lambdas_um: Vec<f64> = (0..n)
        .map(|i| {
            let f = i as f64 / (n - 1) as f64;
            10.0_f64.powf(log_min + f * (log_max - log_min))
        })
        .collect();
    let nu_hz: Vec<f64> = lambdas_um.iter().map(|&lam| C_UM_S / lam).collect();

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

    // 2. Dust attenuation & exact absorbed luminosity L_abs
    let mut a_mag = vec![0.0; n];
    let mut l_nu_stellar_att = vec![0.0; n];
    let mut l_nu_absorbed = vec![0.0; n];
    for i in 0..n {
        let a = attenuation_curve_mag(
            lambdas_um[i],
            req.av_mag,
            req.uv_bump_amplitude,
            req.powerlaw_slope,
        );
        a_mag[i] = a;
        let trans = 10.0_f64.powf(-0.4 * a);
        l_nu_stellar_att[i] = l_nu_stellar_int[i] * trans;
        l_nu_absorbed[i] = (l_nu_stellar_int[i] - l_nu_stellar_att[i]).max(0.0);
    }

    let l_stellar_int_w = integrate_over_nu(&nu_hz, &l_nu_stellar_int);
    let l_stellar_att_w = integrate_over_nu(&nu_hz, &l_nu_stellar_att);
    let l_abs_w = integrate_over_nu(&nu_hz, &l_nu_absorbed);

    // 3. Strict energy-balance dust re-emission: L_dust === L_abs
    let dust_raw = dust_template_shape(
        &lambdas_um,
        req.dust_model,
        req.q_pah,
        req.u_min,
        req.gamma_dust,
        req.alpha_dale,
    );
    let dust_raw_int = integrate_over_nu(&nu_hz, &dust_raw);
    let l_nu_dust: Vec<f64> = if l_abs_w > 0.0 && dust_raw_int > 0.0 {
        let norm = l_abs_w / dust_raw_int;
        dust_raw.iter().map(|&v| v * norm).collect()
    } else {
        vec![0.0; n]
    };
    let l_dust_w = integrate_over_nu(&nu_hz, &l_nu_dust);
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

    let mut sed = Vec::with_capacity(n);
    for i in 0..n {
        let nu = nu_hz[i];
        let tot_l_nu = l_nu_stellar_att[i] + l_nu_dust[i] + l_nu_agn[i] + l_nu_radio[i];
        sed.push(CigaleSedPoint {
            lambda_rest_um: lambdas_um[i],
            lambda_obs_um: lambdas_um[i] * (1.0 + req.redshift),
            nu_rest_hz: nu,
            nu_l_nu_stellar_int_lsun: (nu * l_nu_stellar_int[i]) / L_SUN_W,
            nu_l_nu_stellar_att_lsun: (nu * l_nu_stellar_att[i]) / L_SUN_W,
            nu_l_nu_dust_lsun: (nu * l_nu_dust[i]) / L_SUN_W,
            nu_l_nu_agn_lsun: (nu * l_nu_agn[i]) / L_SUN_W,
            nu_l_nu_radio_lsun: (nu * l_nu_radio[i]) / L_SUN_W,
            nu_l_nu_total_lsun: (nu * tot_l_nu) / L_SUN_W,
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
}
