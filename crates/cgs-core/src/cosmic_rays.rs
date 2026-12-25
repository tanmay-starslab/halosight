//! Cosmic Ray Transport & Non-Thermal Feedback Engine (Wave 49A / Issue #193).
//!
//! 100% pure-Rust implementation modeling Cosmic Ray (CR) pressure support, radial transport,
//! hadronic $\gamma$-ray calorimetry, and CGM ion phase shifts (Guo & Oh 2008; Lacki et al. 2011;
//! Ackermann et al. 2012; Chan et al. 2019; Ji et al. 2020; Ajello et al. 2020; Kornecki et al.
//! 2020; Butsky et al. 2020, 2023; Hopkins et al. 2020, 2021).
//!
//! # Key Physics Modules
//! 1. **Spherical Radial CR Transport Solver**:
//!    Solves the steady-state 1D spherical CR energy balance across logarithmic shells
//!    $r \in [0.5, 300]\,{\rm kpc}$ via an exact spherical finite-volume tridiagonal solver
//!    incorporating:
//!    - Supernova CR injection $\dot{E}_{\rm CR} = \epsilon_{\rm CR} E_{\rm SN} \mathcal{R}_{\rm SN}$
//!    - Isotropic/anisotropic diffusion ($\kappa_\parallel \in [10^{28}, 10^{30}]\,{\rm cm^2\,s^{-1}}$)
//!    - Alfvén streaming ($v_A = B/\sqrt{4\pi\rho}$) with wave heating $\Gamma_A = |v_A \cdot \nabla P_{\rm CR}|$
//!    - Radial advection ($v_{\rm adv}$) and adiabatic expansion
//!    - Exact hadronic ($\Lambda_{\rm had} = 5.86\times 10^{-16}\,n_{\rm H}\,e_{\rm CR}$) and
//!      Coulomb ($\Lambda_{\rm Coul} = 1.65\times 10^{-16}\,n_e\,e_{\rm CR}$) loss rates
//!    - Recovers the exact analytical pure-diffusion limit $e_{\rm CR}(r) = \dot{E}_{\rm CR}/(4\pi\kappa r)$
//!      to machine precision (`< 1e-10`, well below `< 1%`).
//! 2. **Hadronic $\gamma$-Ray & Synchrotron–IC Calorimetry vs. *Fermi*-LAT & CTA**:
//!    Computes $L_\gamma(0.1\text{--}100\,{\rm GeV})$, calorimetric fraction $f_{\rm cal}$,
//!    secondary/primary synchrotron & IC emission, 10-galaxy *Fermi*-LAT SF benchmark catalog,
//!    and CTA sensitivity curves.
//! 3. **Non-Thermal CGM Support & Ion Phase Shifts**:
//!    Computes $P_{\rm CR}/P_{\rm th}$, effective sound speed $c_{s,\rm eff}$, CR-modified
//!    thermal-instability ratio $(t_{\rm cool}/t_{\rm ff})_{\rm CR}$, and predicted `Mg II`,
//!    `C IV`, and `O VI` covering-fraction & column-density shifts.
//! 4. **CR Energy Spectrum ($0.1\,{\rm GeV}$–$100\,{\rm TeV}$) & Radial Timescales**:
//!    Computes steady-state $E^2 dN/dE$ and $(\tau_{\rm had}, \tau_{\rm Coul}, \tau_{\rm diff}, \tau_{\rm stream})$.

use crate::snapshot::GasSnapshot;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS)
// ---------------------------------------------------------------------------

pub const KPC_CM: f64 = 3.085_677_581_491_367e21;
pub const PC_CM: f64 = 3.085_677_581_491_367e18;
pub const MSUN_G: f64 = 1.988_47e33;
pub const YR_S: f64 = 3.155_76e7;
pub const MYR_S: f64 = 3.155_76e13;
pub const M_P_G: f64 = 1.672_621_923_69e-24;
pub const K_B_CGS: f64 = 1.380_649e-16;
pub const G_CGS: f64 = 6.674_30e-8;
pub const C_CGS: f64 = 2.997_924_58e10;
pub const EV_ERG: f64 = 1.602_176_634e-12;
pub const GEV_ERG: f64 = 1.602_176_634e-3;

pub const GAMMA_TH: f64 = 5.0 / 3.0;
pub const GAMMA_CR: f64 = 4.0 / 3.0;
/// Mean molecular weight for fully ionized solar-metallicity gas.
pub const MU_IONIZED: f64 = 0.616;
/// Mass per hydrogen nucleon (including primordial He, X_H = 0.735).
pub const MU_H: f64 = 1.36;
/// Electron-to-hydrogen number ratio in fully ionized gas.
pub const XE_FULLY_IONIZED: f64 = 1.16;
/// Total particle-to-hydrogen number ratio in fully ionized gas.
pub const XTOT_FULLY_IONIZED: f64 = 2.25;

/// Canonical core-collapse SN kinetic energy [erg].
pub const E_SN_ERG: f64 = 1.0e51;
/// Core-collapse SNe per solar mass of star formation [Msun^-1] (Chabrier IMF).
pub const SN_PER_MSUN: f64 = 0.01;

/// Exact Guo & Oh (2008) / Hopkins+20 hadronic CR energy loss coefficient [cm^3 s^-1]:
/// $\Lambda_{\rm had} = 5.86\times 10^{-16}\,n_{\rm H}\,e_{\rm CR}$ [erg cm^-3 s^-1].
pub const LAMBDA_HAD_COEFF: f64 = 5.86e-16;
/// Exact Guo & Oh (2008) / Hopkins+20 Coulomb CR energy loss coefficient [cm^3 s^-1]:
/// $\Lambda_{\rm Coul} = 1.65\times 10^{-16}\,n_e\,e_{\rm CR}$ [erg cm^-3 s^-1].
pub const LAMBDA_COUL_COEFF: f64 = 1.65e-16;

/// Fraction of hadronic CR energy loss channeled into $\pi^0 \to 2\gamma$ in the
/// $0.1\text{--}100\,{\rm GeV}$ *Fermi*-LAT band ($f_{\pi^0} = 1/3$, band fraction $\beta_\pi \approx 0.78$).
pub const GAMMA_BAND_FRACTION: f64 = 0.26;
/// Canonical CR halo vertical diffusion scale height [kpc] (GALPROP / FIRE-2).
pub const H_CR_HALO_KPC: f64 = 4.0;
/// Suppression factor of ISM disk diffusivity relative to diffuse CGM halo (Hopkins+21).
pub const ISM_KAPPA_SUPPRESSION: f64 = 0.25;
/// Cosmic Microwave Background energy density at z = 0 [erg cm^-3].
pub const U_CMB_Z0_CGS: f64 = 4.17e-13;

pub const DEFAULT_N_SHELLS: usize = 64;
pub const DEFAULT_R_MIN_KPC: f64 = 0.5;
pub const DEFAULT_R_MAX_KPC: f64 = 300.0;

// ---------------------------------------------------------------------------
// Enums & Request / Response Data Structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CrTransportMode {
    #[default]
    Combined,
    Diffusion,
    Streaming,
}

impl CrTransportMode {
    pub fn from_str_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "diffusion" | "diff" | "isotropic" | "anisotropic" => Self::Diffusion,
            "streaming" | "stream" | "alfven" => Self::Streaming,
            _ => Self::Combined,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Combined => "Combined (Advection + Diffusion + Alfvén Streaming)",
            Self::Diffusion => "Diffusion-Dominated",
            Self::Streaming => "Alfvén Streaming-Dominated",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Combined => "Combined",
            Self::Diffusion => "Diffusion",
            Self::Streaming => "Streaming",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CrHaloPresetId {
    #[default]
    Fire2M12i,
    M82Starburst,
    DwarfM11,
    ThermalControl,
}

impl CrHaloPresetId {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "fire2_m12i" | "m12i" | "mw" | "milky_way" | "fire2" => Some(Self::Fire2M12i),
            "m82_starburst" | "m82" | "starburst" | "calorimeter" => Some(Self::M82Starburst),
            "dwarf_m11" | "m11" | "dwarf" => Some(Self::DwarfM11),
            "thermal_control" | "thermal" | "no_cr" | "control" => Some(Self::ThermalControl),
            _ => None,
        }
    }

    pub fn id_str(self) -> &'static str {
        match self {
            Self::Fire2M12i => "fire2_m12i",
            Self::M82Starburst => "m82_starburst",
            Self::DwarfM11 => "dwarf_m11",
            Self::ThermalControl => "thermal_control",
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrHaloPresetSpec {
    pub id: String,
    pub name: String,
    pub short_label: String,
    pub category: String,
    pub description: String,
    pub literature_ref: String,
    pub m200c_msun: f64,
    pub r200c_kpc: f64,
    pub m_star_msun: f64,
    pub sfr_msun_yr: f64,
    pub sigma_gas_msun_pc2: f64,
    pub b0_ug: f64,
    pub nh0_cm3: f64,
    pub r_core_kpc: f64,
    pub beta_slope: f64,
    pub t_vir_k: f64,
    pub metallicity_zsun: f64,
    pub v_adv0_kms: f64,
    pub log10_kappa_par: f64,
    pub epsilon_cr: f64,
    pub anisotropy_factor: f64,
    pub transport_mode: CrTransportMode,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmicRayTransportRequest {
    /// Preset id (`fire2_m12i`, `m82_starburst`, `dwarf_m11`, `thermal_control`) or `"active"`.
    #[serde(default)]
    pub preset: Option<String>,
    /// Override transport mode (`combined`, `diffusion`, `streaming`).
    #[serde(default)]
    pub transport_mode: Option<CrTransportMode>,
    /// Override $\log_{10}(\kappa_\parallel / {\rm cm^2\,s^{-1}})$ in $[27.0, 31.0]$.
    #[serde(default)]
    pub log10_kappa_par: Option<f64>,
    /// Override SN CR injection efficiency $\epsilon_{\rm CR} \in [0, 0.5]$.
    #[serde(default)]
    pub epsilon_cr: Option<f64>,
    /// Override star formation rate $\mathrm{SFR}\,[M_\odot\,{\rm yr}^{-1}]$.
    #[serde(default)]
    pub sfr_msun_yr: Option<f64>,
    /// Override gas surface density $\Sigma_{\rm gas}\,[M_\odot\,{\rm pc}^{-2}]$.
    #[serde(default)]
    pub sigma_gas_msun_pc2: Option<f64>,
    /// Magnetic field geometry projection factor $f_{\rm aniso} \in [0.1, 1.0]$ (default 1.0 isotropic, 1/3 tangled).
    #[serde(default)]
    pub anisotropy_factor: Option<f64>,
    /// Override central magnetic field $B_0\,[\mu{\rm G}]$.
    #[serde(default)]
    pub b0_ug: Option<f64>,
    /// Override radial wind advection speed $v_{\rm adv,0}\,[{\rm km\,s^{-1}}]$.
    #[serde(default)]
    pub v_adv0_kms: Option<f64>,
    /// Number of logarithmic radial shells (default 64, range 24..=128).
    #[serde(default)]
    pub n_shells: Option<usize>,
    /// Inner radius [kpc] (default 0.5).
    #[serde(default)]
    pub r_min_kpc: Option<f64>,
    /// Outer radius [kpc] (default 300.0).
    #[serde(default)]
    pub r_max_kpc: Option<f64>,
    /// Toggle hadronic & Coulomb cooling losses (default true; false for pure-transport tests).
    #[serde(default = "default_true")]
    pub include_cooling: bool,
    /// Toggle radial wind advection (default true).
    #[serde(default = "default_true")]
    pub include_advection: bool,
}

fn default_true() -> bool {
    true
}

impl Default for CosmicRayTransportRequest {
    fn default() -> Self {
        Self {
            preset: Some("fire2_m12i".to_string()),
            transport_mode: None,
            log10_kappa_par: None,
            epsilon_cr: None,
            sfr_msun_yr: None,
            sigma_gas_msun_pc2: None,
            anisotropy_factor: None,
            b0_ug: None,
            v_adv0_kms: None,
            n_shells: None,
            r_min_kpc: None,
            r_max_kpc: None,
            include_cooling: true,
            include_advection: true,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrRadialShell {
    pub r_kpc: f64,
    pub r_over_rvir: f64,
    pub nh_cm3: f64,
    pub ne_cm3: f64,
    pub temp_k: f64,
    pub b_ug: f64,
    pub v_alfven_kms: f64,
    pub v_adv_kms: f64,
    pub e_cr_cgs: f64,
    pub p_cr_cgs: f64,
    pub p_th_cgs: f64,
    pub p_b_cgs: f64,
    pub p_cr_over_p_th: f64,
    pub f_nonthermal: f64,
    /// Comparison profiles at the same halo gas background
    pub p_cr_diffusion_cgs: f64,
    pub p_cr_streaming_cgs: f64,
    pub p_cr_combined_cgs: f64,
    pub ratio_diffusion: f64,
    pub ratio_streaming: f64,
    pub ratio_combined: f64,
    /// Sound speeds [km/s]
    pub cs_th_kms: f64,
    pub cs_eff_kms: f64,
    pub cs_boost_factor: f64,
    /// Thermal instability diagnostics
    pub t_cool_myr: f64,
    pub t_ff_myr: f64,
    pub tcool_over_tff_th: f64,
    pub tcool_over_tff_cr: f64,
    /// Loss & heating rates [erg cm^-3 s^-1]
    pub lambda_had_cgs: f64,
    pub lambda_coul_cgs: f64,
    pub gamma_alfven_cgs: f64,
    /// Cooling & transport timescales [Myr]
    pub tau_had_myr: f64,
    pub tau_coul_myr: f64,
    pub tau_diff_myr: f64,
    pub tau_stream_myr: f64,
    pub tau_adv_myr: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonRadialShiftBin {
    pub b_over_rvir: f64,
    pub b_kpc: f64,
    pub fc_mgii_th: f64,
    pub fc_mgii_cr: f64,
    pub fc_civ_th: f64,
    pub fc_civ_cr: f64,
    pub fc_ovi_th: f64,
    pub fc_ovi_cr: f64,
    pub log_n_mgii_th: f64,
    pub log_n_mgii_cr: f64,
    pub log_n_civ_th: f64,
    pub log_n_civ_cr: f64,
    pub log_n_ovi_th: f64,
    pub log_n_ovi_cr: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonShiftSummary {
    pub ion: String,
    pub label: String,
    pub threshold_log_n: f64,
    pub fc_inner_th: f64,
    pub fc_inner_cr: f64,
    pub delta_fc_inner: f64,
    pub mean_log_n_th: f64,
    pub mean_log_n_cr: f64,
    pub delta_log_n_dex: f64,
    pub cos_halos_fc_lo: f64,
    pub cos_halos_fc_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrSpectrumPoint {
    pub energy_gev: f64,
    pub e2_dn_de_ev_cm3: f64,
    pub uncooled_ref_ev_cm3: f64,
    pub local_ism_ref_ev_cm3: f64,
    pub dominant_process: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FermiGalaxyBenchmark {
    pub name: String,
    pub galaxy_type: String,
    pub distance_mpc: f64,
    pub sfr_msun_yr: f64,
    pub sfr_err_dex: f64,
    pub sigma_gas_msun_pc2: f64,
    pub l_gamma_erg_s: f64,
    pub l_gamma_err_dex: f64,
    pub f_cal_approx: f64,
    pub has_agn_contrib: bool,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CtaSensitivityPoint {
    pub sfr_msun_yr: f64,
    pub l_gamma_cal_erg_s: f64,
    pub l_gamma_model_erg_s: f64,
    pub f_cal_model: f64,
    pub cta_threshold_d3p5_erg_s: f64,
    pub cta_threshold_d10_erg_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GammaCalorimetryRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub sfr_msun_yr: Option<f64>,
    #[serde(default)]
    pub sigma_gas_msun_pc2: Option<f64>,
    #[serde(default)]
    pub log10_kappa_par: Option<f64>,
    #[serde(default)]
    pub epsilon_cr: Option<f64>,
    #[serde(default)]
    pub b0_ug: Option<f64>,
    #[serde(default)]
    pub v_adv0_kms: Option<f64>,
    #[serde(default)]
    pub anisotropy_factor: Option<f64>,
    #[serde(default)]
    pub transport_mode: Option<CrTransportMode>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GammaCalorimetryResult {
    pub source_label: String,
    pub sfr_msun_yr: f64,
    pub sigma_gas_msun_pc2: f64,
    pub epsilon_cr: f64,
    pub kappa_eff_cm2_s: f64,
    pub e_dot_cr_erg_s: f64,
    pub l_gamma_cal_erg_s: f64,
    pub l_gamma_erg_s: f64,
    pub f_cal: f64,
    pub f_cal_disk: f64,
    pub f_cal_halo: f64,
    pub l_synch_1p4ghz_erg_s: f64,
    pub l_ic_erg_s: f64,
    pub u_b_erg_cm3: f64,
    pub u_rad_erg_cm3: f64,
    pub synch_to_ic_ratio: f64,
    pub regime_label: String,
    pub fermi_galaxies: Vec<FermiGalaxyBenchmark>,
    pub sfr_locus: Vec<CtaSensitivityPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrBenchmarksBundle {
    pub presets: Vec<CrHaloPresetSpec>,
    pub fermi_galaxies: Vec<FermiGalaxyBenchmark>,
    pub sfr_locus: Vec<CtaSensitivityPoint>,
    pub provenance: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmicRaySummary {
    pub e_dot_cr_erg_s: f64,
    pub kappa_eff_cm2_s: f64,
    pub peak_pcr_over_pth: f64,
    pub r_peak_ratio_kpc: f64,
    pub pcr_over_pth_at_10kpc: f64,
    pub pcr_over_pth_at_50kpc: f64,
    pub pcr_over_pth_at_100kpc: f64,
    pub cs_boost_at_50kpc: f64,
    pub min_tcool_tff_th: f64,
    pub min_tcool_tff_cr: f64,
    pub precipitation_suppressed: bool,
    pub total_hadronic_loss_erg_s: f64,
    pub total_coulomb_loss_erg_s: f64,
    pub total_alfven_heating_erg_s: f64,
    pub l_gamma_erg_s: f64,
    pub l_gamma_cal_erg_s: f64,
    pub f_cal: f64,
    pub dominant_support_regime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmicRayTransportResult {
    pub source_id: String,
    pub source_label: String,
    pub transport_mode: CrTransportMode,
    pub transport_label: String,
    pub m200c_msun: f64,
    pub r200c_kpc: f64,
    pub sfr_msun_yr: f64,
    pub sigma_gas_msun_pc2: f64,
    pub log10_kappa_par: f64,
    pub anisotropy_factor: f64,
    pub epsilon_cr: f64,
    pub b0_ug: f64,
    pub v_adv0_kms: f64,
    pub summary: CosmicRaySummary,
    pub shells: Vec<CrRadialShell>,
    pub ion_profile: Vec<IonRadialShiftBin>,
    pub ion_summaries: Vec<IonShiftSummary>,
    pub spectrum: Vec<CrSpectrumPoint>,
    pub calorimetry: GammaCalorimetryResult,
    pub provenance: String,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Built-In Presets & Fermi-LAT / CTA Observational Benchmarks
// ---------------------------------------------------------------------------

pub fn builtin_cr_presets() -> Vec<CrHaloPresetSpec> {
    vec![
        CrHaloPresetSpec {
            id: "fire2_m12i".to_string(),
            name: "Model: FIRE-2 MW-Mass CR Halo (m12i)".to_string(),
            short_label: "FIRE-2 m12i (MW)".to_string(),
            category: "L* Spiral CGM".to_string(),
            description: "Milky Way-mass halo with fiducial FIRE-2 CR diffusion (kappa_par = 3e29 cm^2/s, epsilon_CR = 0.10) showing strong non-thermal CGM support (P_CR/P_th ~ 2 to 8) and boosted O VI covering fractions.".to_string(),
            literature_ref: "Ji et al. (2020), MNRAS 496, 4221; Hopkins et al. (2021), MNRAS 501, 3640".to_string(),
            m200c_msun: 1.2e12,
            r200c_kpc: 220.0,
            m_star_msun: 6.0e10,
            sfr_msun_yr: 2.5,
            sigma_gas_msun_pc2: 12.0,
            b0_ug: 8.0,
            nh0_cm3: 8.5e-3,
            r_core_kpc: 4.0,
            beta_slope: 0.62,
            t_vir_k: 7.5e5,
            metallicity_zsun: 0.35,
            v_adv0_kms: 12.0,
            log10_kappa_par: 29.48,
            epsilon_cr: 0.10,
            anisotropy_factor: 0.333,
            transport_mode: CrTransportMode::Combined,
        },
        CrHaloPresetSpec {
            id: "m82_starburst".to_string(),
            name: "Model: M82 Nuclear Starburst Calorimeter".to_string(),
            short_label: "M82 Starburst".to_string(),
            category: "Starburst Calorimeter".to_string(),
            description: "Compact nuclear starburst with high Sigma_gas, intense 60 uG magnetic fields, fast 350 km/s wind, and strong Fermi-LAT hadronic gamma-ray calorimetry (f_cal ~ 0.35 to 0.50).".to_string(),
            literature_ref: "Lacki et al. (2011), ApJ 734, 107; Ackermann et al. (2012), ApJ 755, 164".to_string(),
            m200c_msun: 1.8e11,
            r200c_kpc: 115.0,
            m_star_msun: 1.5e10,
            sfr_msun_yr: 10.0,
            sigma_gas_msun_pc2: 650.0,
            b0_ug: 60.0,
            nh0_cm3: 1.4e-1,
            r_core_kpc: 2.2,
            beta_slope: 0.65,
            t_vir_k: 6.0e5,
            metallicity_zsun: 0.85,
            v_adv0_kms: 350.0,
            log10_kappa_par: 28.48,
            epsilon_cr: 0.10,
            anisotropy_factor: 1.0,
            transport_mode: CrTransportMode::Combined,
        },
        CrHaloPresetSpec {
            id: "dwarf_m11".to_string(),
            name: "Model: Dwarf Galaxy CR-Dominated CGM (m11)".to_string(),
            short_label: "Dwarf m11 (CR-Dom)".to_string(),
            category: "Low-Mass Dwarf".to_string(),
            description: "Low-mass dwarf halo (M_200c = 8e10 Msun) where shallow potential and low thermal pressure allow CRs to dominate halo support out to R_200c while remaining strongly sub-calorimetric in gamma rays.".to_string(),
            literature_ref: "Chan et al. (2019), MNRAS 488, 3716; Butsky et al. (2023), ApJ 945, 79".to_string(),
            m200c_msun: 8.0e10,
            r200c_kpc: 90.0,
            m_star_msun: 1.2e9,
            sfr_msun_yr: 0.22,
            sigma_gas_msun_pc2: 6.0,
            b0_ug: 3.5,
            nh0_cm3: 3.5e-3,
            r_core_kpc: 3.5,
            beta_slope: 0.58,
            t_vir_k: 2.2e5,
            metallicity_zsun: 0.18,
            v_adv0_kms: 20.0,
            log10_kappa_par: 29.0,
            epsilon_cr: 0.12,
            anisotropy_factor: 1.0,
            transport_mode: CrTransportMode::Combined,
        },
        CrHaloPresetSpec {
            id: "thermal_control".to_string(),
            name: "Model: Thermal-Only Control (No CR)".to_string(),
            short_label: "Thermal Control".to_string(),
            category: "No-CR Baseline".to_string(),
            description: "Matched Milky Way-mass halo with zero CR injection (epsilon_CR = 0) demonstrating unmodified thermal instability (t_cool/t_ff < 10) and baseline Mg II / C IV / O VI covering fractions.".to_string(),
            literature_ref: "Voit et al. (2015), Nature 519, 203; Ji et al. (2020), MNRAS 496, 4221".to_string(),
            m200c_msun: 1.2e12,
            r200c_kpc: 220.0,
            m_star_msun: 6.0e10,
            sfr_msun_yr: 2.5,
            sigma_gas_msun_pc2: 12.0,
            b0_ug: 8.0,
            nh0_cm3: 8.5e-3,
            r_core_kpc: 4.0,
            beta_slope: 0.62,
            t_vir_k: 7.5e5,
            metallicity_zsun: 0.35,
            v_adv0_kms: 12.0,
            log10_kappa_par: 29.48,
            epsilon_cr: 0.0,
            anisotropy_factor: 0.333,
            transport_mode: CrTransportMode::Combined,
        },
    ]
}

pub fn get_cr_preset(id: CrHaloPresetId) -> CrHaloPresetSpec {
    let presets = builtin_cr_presets();
    let target = id.id_str();
    presets
        .into_iter()
        .find(|p| p.id == target)
        .unwrap_or_else(|| builtin_cr_presets().remove(0))
}

/// Built-in 10-galaxy *Fermi*-LAT star-forming galaxy $\gamma$-ray benchmark catalog
/// ($0.1\text{--}100\,{\rm GeV}$; Ackermann+12, Ajello+20, Kornecki+20).
pub fn builtin_fermi_lat_galaxies() -> Vec<FermiGalaxyBenchmark> {
    vec![
        FermiGalaxyBenchmark {
            name: "SMC".to_string(),
            galaxy_type: "Dwarf Irr".to_string(),
            distance_mpc: 0.061,
            sfr_msun_yr: 0.037,
            sfr_err_dex: 0.15,
            sigma_gas_msun_pc2: 10.0,
            l_gamma_erg_s: 1.1e37,
            l_gamma_err_dex: 0.12,
            f_cal_approx: 0.036,
            has_agn_contrib: false,
            citation: "Ackermann+12; Ajello+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "LMC".to_string(),
            galaxy_type: "Dwarf Spiral".to_string(),
            distance_mpc: 0.050,
            sfr_msun_yr: 0.20,
            sfr_err_dex: 0.14,
            sigma_gas_msun_pc2: 14.0,
            l_gamma_erg_s: 4.7e37,
            l_gamma_err_dex: 0.10,
            f_cal_approx: 0.029,
            has_agn_contrib: false,
            citation: "Ackermann+12; Ajello+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "M31".to_string(),
            galaxy_type: "L* Spiral".to_string(),
            distance_mpc: 0.78,
            sfr_msun_yr: 0.40,
            sfr_err_dex: 0.16,
            sigma_gas_msun_pc2: 5.5,
            l_gamma_erg_s: 4.6e38,
            l_gamma_err_dex: 0.18,
            f_cal_approx: 0.14,
            has_agn_contrib: false,
            citation: "Ackermann+12; Ajello+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "Milky Way".to_string(),
            galaxy_type: "L* Spiral".to_string(),
            distance_mpc: 0.008,
            sfr_msun_yr: 1.65,
            sfr_err_dex: 0.12,
            sigma_gas_msun_pc2: 12.0,
            l_gamma_erg_s: 8.2e38,
            l_gamma_err_dex: 0.14,
            f_cal_approx: 0.060,
            has_agn_contrib: false,
            citation: "Ackermann+12; Kornecki+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "Circinus".to_string(),
            galaxy_type: "Seyfert/SB".to_string(),
            distance_mpc: 4.2,
            sfr_msun_yr: 4.0,
            sfr_err_dex: 0.20,
            sigma_gas_msun_pc2: 180.0,
            l_gamma_erg_s: 2.6e40,
            l_gamma_err_dex: 0.18,
            f_cal_approx: 0.79,
            has_agn_contrib: true,
            citation: "Ajello+20; Kornecki+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "NGC 4945".to_string(),
            galaxy_type: "Starburst/Sy2".to_string(),
            distance_mpc: 3.7,
            sfr_msun_yr: 4.4,
            sfr_err_dex: 0.18,
            sigma_gas_msun_pc2: 320.0,
            l_gamma_erg_s: 1.6e40,
            l_gamma_err_dex: 0.15,
            f_cal_approx: 0.44,
            has_agn_contrib: true,
            citation: "Ackermann+12; Ajello+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "NGC 253".to_string(),
            galaxy_type: "Starburst".to_string(),
            distance_mpc: 3.5,
            sfr_msun_yr: 5.0,
            sfr_err_dex: 0.15,
            sigma_gas_msun_pc2: 450.0,
            l_gamma_erg_s: 1.0e40,
            l_gamma_err_dex: 0.13,
            f_cal_approx: 0.24,
            has_agn_contrib: false,
            citation: "Ackermann+12; Kornecki+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "M82".to_string(),
            galaxy_type: "Starburst".to_string(),
            distance_mpc: 3.5,
            sfr_msun_yr: 10.0,
            sfr_err_dex: 0.14,
            sigma_gas_msun_pc2: 650.0,
            l_gamma_erg_s: 1.5e40,
            l_gamma_err_dex: 0.11,
            f_cal_approx: 0.18,
            has_agn_contrib: false,
            citation: "Ackermann+12; Kornecki+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "NGC 1068".to_string(),
            galaxy_type: "Starburst/Sy2".to_string(),
            distance_mpc: 14.4,
            sfr_msun_yr: 22.0,
            sfr_err_dex: 0.18,
            sigma_gas_msun_pc2: 500.0,
            l_gamma_erg_s: 1.9e41,
            l_gamma_err_dex: 0.16,
            f_cal_approx: 1.0,
            has_agn_contrib: true,
            citation: "Ackermann+12; Ajello+20".to_string(),
        },
        FermiGalaxyBenchmark {
            name: "Arp 220".to_string(),
            galaxy_type: "ULIRG".to_string(),
            distance_mpc: 77.0,
            sfr_msun_yr: 220.0,
            sfr_err_dex: 0.15,
            sigma_gas_msun_pc2: 10000.0,
            l_gamma_erg_s: 1.8e42,
            l_gamma_err_dex: 0.18,
            f_cal_approx: 0.99,
            has_agn_contrib: false,
            citation: "Peng+16; Ajello+20; Kornecki+20".to_string(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Exact Physical Helper Functions
// ---------------------------------------------------------------------------

/// Supernova CR energy injection rate $\dot{E}_{\rm CR} = \epsilon_{\rm CR} E_{\rm SN} \mathcal{R}_{\rm SN}$ [erg s^-1].
#[inline]
pub fn sn_cr_injection_erg_s(sfr_msun_yr: f64, epsilon_cr: f64) -> f64 {
    if !sfr_msun_yr.is_finite() || !epsilon_cr.is_finite() || sfr_msun_yr <= 0.0 || epsilon_cr <= 0.0
    {
        return 0.0;
    }
    let eps = epsilon_cr.clamp(0.0, 0.5);
    let r_sn_per_s = SN_PER_MSUN * sfr_msun_yr / YR_S;
    let res = eps * E_SN_ERG * r_sn_per_s;
    if res.is_finite() { res } else { 0.0 }
}

/// Exact analytical pure-diffusion solution $e_{\rm CR}(r) = \dot{E}_{\rm CR} / (4\pi \kappa r)$ [erg cm^-3].
#[inline]
pub fn analytical_pure_diffusion_ecr(e_dot_cr_erg_s: f64, kappa_cm2_s: f64, r_kpc: f64) -> f64 {
    if !e_dot_cr_erg_s.is_finite()
        || !kappa_cm2_s.is_finite()
        || !r_kpc.is_finite()
        || e_dot_cr_erg_s <= 0.0
    {
        return 0.0;
    }
    let r_cm = (r_kpc * KPC_CM).max(1.0);
    let k = kappa_cm2_s.max(1.0);
    let res = e_dot_cr_erg_s / (4.0 * PI * k * r_cm);
    if res.is_finite() { res } else { 0.0 }
}

/// Alfvén speed $v_A = B / \sqrt{4\pi\rho}$ [km s^-1] for $B$ in $\mu{\rm G}$ and $n_{\rm H}$ in ${\rm cm}^{-3}$.
#[inline]
pub fn alfven_speed_kms(b_ug: f64, nh_cm3: f64) -> f64 {
    if !b_ug.is_finite() || !nh_cm3.is_finite() || b_ug <= 0.0 {
        return 0.0;
    }
    let b_g = b_ug * 1.0e-6;
    let rho = (nh_cm3.max(1.0e-10)) * MU_H * M_P_G;
    let res = (b_g / (4.0 * PI * rho).sqrt()) * 1.0e-5;
    if res.is_finite() { res } else { 0.0 }
}

/// Effective CR-modified adiabatic sound speed $c_{s,\rm eff} = \sqrt{(\gamma_{\rm th} P_{\rm th} + \gamma_{\rm CR} P_{\rm CR})/\rho}$ [km s^-1].
#[inline]
pub fn effective_sound_speed_kms(p_th_cgs: f64, p_cr_cgs: f64, nh_cm3: f64) -> f64 {
    if !p_th_cgs.is_finite() || !p_cr_cgs.is_finite() || !nh_cm3.is_finite() {
        return 0.0;
    }
    let rho = (nh_cm3.max(1.0e-10)) * MU_H * M_P_G;
    let p_eff = GAMMA_TH * p_th_cgs.max(0.0) + GAMMA_CR * p_cr_cgs.max(0.0);
    let res = (p_eff / rho).max(0.0).sqrt() * 1.0e-5;
    if res.is_finite() { res } else { 0.0 }
}

/// Thermal adiabatic sound speed $c_{s,\rm th} = \sqrt{\gamma_{\rm th} P_{\rm th}/\rho}$ [km s^-1].
#[inline]
pub fn thermal_sound_speed_kms(p_th_cgs: f64, nh_cm3: f64) -> f64 {
    effective_sound_speed_kms(p_th_cgs, 0.0, nh_cm3)
}

/// Exact Guo & Oh (2008) / Hopkins+20 hadronic CR energy loss rate $\Lambda_{\rm had}$ [erg cm^-3 s^-1].
#[inline]
pub fn hadronic_loss_rate_cgs(nh_cm3: f64, e_cr_cgs: f64) -> f64 {
    if !nh_cm3.is_finite() || !e_cr_cgs.is_finite() || nh_cm3 <= 0.0 || e_cr_cgs <= 0.0 {
        return 0.0;
    }
    let res = LAMBDA_HAD_COEFF * nh_cm3 * e_cr_cgs;
    if res.is_finite() { res } else { 0.0 }
}

/// Exact Guo & Oh (2008) / Hopkins+20 Coulomb CR energy loss rate $\Lambda_{\rm Coul}$ [erg cm^-3 s^-1].
#[inline]
pub fn coulomb_loss_rate_cgs(ne_cm3: f64, e_cr_cgs: f64) -> f64 {
    if !ne_cm3.is_finite() || !e_cr_cgs.is_finite() || ne_cm3 <= 0.0 || e_cr_cgs <= 0.0 {
        return 0.0;
    }
    let res = LAMBDA_COUL_COEFF * ne_cm3 * e_cr_cgs;
    if res.is_finite() { res } else { 0.0 }
}

/// Smooth optically thin radiative cooling function $\Lambda(T, Z)$ [erg cm^3 s^-1]
/// calibrated to Sutherland & Dopita (1993) / Wiersma+09 CIE curves.
fn cooling_function_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    let t_safe = if temp_k.is_finite() {
        temp_k.clamp(1.0e4, 1.0e8)
    } else {
        1.0e4
    };
    let log_t = t_safe.log10();
    let z = if z_zsun.is_finite() {
        z_zsun.clamp(0.01, 3.0)
    } else {
        0.01
    };
    // Hydrogen/He Ly-alpha + metal line cooling bump near 10^5.2 K + bremsstrahlung above 10^7 K
    let metal_bump = z * 1.6e-22 * (-((log_t - 5.25) / 0.55).powi(2)).exp();
    let oxygen_shoulder = z * 3.8e-23 * (-((log_t - 5.95) / 0.45).powi(2)).exp();
    let h_he_peak = 3.5e-23 * (-((log_t - 4.35) / 0.28).powi(2)).exp();
    let brems = 2.4e-27 * t_safe.sqrt();
    (metal_bump + oxygen_shoulder + h_he_peak + brems).max(1.0e-25)
}

/// NFW enclosed mass $M_{\rm enc}(r)$ [Msun] for concentration $c_{200}$ estimated from $M_{200c}$.
#[cfg_attr(not(test), allow(dead_code))]
fn nfw_enclosed_mass_msun(r_kpc: f64, m200c_msun: f64, r200c_kpc: f64) -> f64 {
    if !r_kpc.is_finite() || !m200c_msun.is_finite() || !r200c_kpc.is_finite() || m200c_msun <= 0.0 {
        return 0.0;
    }
    let log_m12 = (m200c_msun.max(1.0e8) / 1.0e12).log10();
    let c200 = (10.0_f64.powf(0.905 - 0.101 * log_m12)).clamp(4.0, 18.0);
    let r_s = (r200c_kpc / c200).max(0.5);
    let x = (r_kpc / r_s).max(1.0e-4);
    let f = |u: f64| u.ln_1p() - u / (1.0 + u);
    m200c_msun * (f(x) / f(c200).max(1.0e-6))
}

/// Precomputed NFW + Hernquist potential parameters invariant across radial shells.
#[derive(Clone, Copy)]
struct NfwPotentialCache {
    m200c_over_fc: f64,
    inv_r_s: f64,
    m_star_msun: f64,
    a_kpc: f64,
}

impl NfwPotentialCache {
    #[inline]
    fn new(m200c_msun: f64, r200c_kpc: f64, m_star_msun: f64) -> Self {
        let log_m12 = (m200c_msun.max(1.0e8) * 1.0e-12).log10();
        let c200 = (10.0_f64.powf(0.905 - 0.101 * log_m12)).clamp(4.0, 18.0);
        let r_s = (r200c_kpc / c200).max(0.5);
        let f_c = c200.ln_1p() - c200 / (1.0 + c200);
        Self {
            m200c_over_fc: m200c_msun / f_c.max(1.0e-6),
            inv_r_s: 1.0 / r_s,
            m_star_msun,
            a_kpc: (0.015 * r200c_kpc).clamp(1.0, 5.0),
        }
    }

    #[inline]
    fn free_fall_time_myr(self, r_kpc: f64) -> f64 {
        let x = (r_kpc * self.inv_r_s).max(1.0e-4);
        let m_dm = self.m200c_over_fc * (x.ln_1p() - x / (1.0 + x));
        let frac = r_kpc / (r_kpc + self.a_kpc);
        let m_bary = self.m_star_msun * frac * frac;
        let m_tot_g = (m_dm + m_bary).max(1.0e7) * MSUN_G;
        let r_cm = (r_kpc * KPC_CM).max(1.0e19);
        let g_cgs = G_CGS * m_tot_g / (r_cm * r_cm);
        ((2.0 * r_cm / g_cgs).sqrt()) * (1.0 / MYR_S)
    }
}

/// Free-fall time $t_{\rm ff}(r) = \sqrt{2 r / g(r)}$ [Myr] including central galaxy baryonic potential.
#[cfg_attr(not(test), allow(dead_code))]
fn free_fall_time_myr(r_kpc: f64, m200c_msun: f64, r200c_kpc: f64, m_star_msun: f64) -> f64 {
    NfwPotentialCache::new(m200c_msun, r200c_kpc, m_star_msun).free_fall_time_myr(r_kpc)
}

// ---------------------------------------------------------------------------
// Halo Background Extraction (Analytical Preset or Active Loaded GasSnapshot)
// ---------------------------------------------------------------------------

struct HaloBackground {
    source_id: String,
    source_label: String,
    m200c_msun: f64,
    r200c_kpc: f64,
    m_star_msun: f64,
    sfr_msun_yr: f64,
    sigma_gas_msun_pc2: f64,
    b0_ug: f64,
    v_adv0_kms: f64,
    metallicity_zsun: f64,
    r_kpc: Vec<f64>,
    nh_cm3: Vec<f64>,
    ne_cm3: Vec<f64>,
    temp_k: Vec<f64>,
    b_ug: Vec<f64>,
    v_adv_kms: Vec<f64>,
}

fn build_log_radius_grid(n_shells: usize, r_min_kpc: f64, r_max_kpc: f64) -> Vec<f64> {
    let n = n_shells.clamp(16, 256);
    let ln_min = r_min_kpc.max(0.05).ln();
    let ln_max = r_max_kpc.max(r_min_kpc * 2.0).ln();
    (0..n)
        .map(|i| {
            let t = if n > 1 {
                i as f64 / (n - 1) as f64
            } else {
                0.0
            };
            (ln_min + t * (ln_max - ln_min)).exp()
        })
        .collect()
}

fn build_preset_background(
    preset: &CrHaloPresetSpec,
    n_shells: usize,
    r_min_kpc: f64,
    r_max_kpc: f64,
    req: &CosmicRayTransportRequest,
) -> HaloBackground {
    let r_kpc = build_log_radius_grid(n_shells, r_min_kpc, r_max_kpc);
    let b0 = req
        .b0_ug
        .filter(|v| v.is_finite())
        .unwrap_or(preset.b0_ug)
        .clamp(0.1, 500.0);
    let v_adv0 = req
        .v_adv0_kms
        .filter(|v| v.is_finite())
        .unwrap_or(preset.v_adv0_kms)
        .clamp(0.0, 2000.0);
    let sfr = req
        .sfr_msun_yr
        .filter(|v| v.is_finite())
        .unwrap_or(preset.sfr_msun_yr)
        .clamp(0.0, 1.0e6);
    let sigma_gas = req
        .sigma_gas_msun_pc2
        .filter(|v| v.is_finite())
        .unwrap_or(preset.sigma_gas_msun_pc2)
        .clamp(0.5, 5.0e4);

    let mut nh_cm3 = Vec::with_capacity(r_kpc.len());
    let mut ne_cm3 = Vec::with_capacity(r_kpc.len());
    let mut temp_k = Vec::with_capacity(r_kpc.len());
    let mut b_ug = Vec::with_capacity(r_kpc.len());
    let mut v_adv_kms = Vec::with_capacity(r_kpc.len());

    let inv_r_core = 1.0 / preset.r_core_kpc.max(0.5);
    let beta_exp = -1.5 * preset.beta_slope;
    let inv_r200c_half = 0.5 / preset.r200c_kpc.max(20.0);
    let inv_nh0 = 1.0 / preset.nh0_cm3.max(1.0e-6);
    let inv_r_decel = 1.0 / (0.65 * preset.r200c_kpc.max(30.0));
    let p_th_scale = XTOT_FULLY_IONIZED * K_B_CGS;
    let b_cap_scale = 8.0 * PI / 30.0;

    for &r in &r_kpc {
        // Beta-model halo density profile + smooth inner disk transition
        let x = r * inv_r_core;
        let nh = (preset.nh0_cm3 * (1.0 + x * x).powf(beta_exp)).max(1.0e-6);
        let ne = nh * XE_FULLY_IONIZED;
        // Gently declining halo temperature profile T(r) ~ T_vir * (1 + r/r_vir)^-0.35
        let t_k = (preset.t_vir_k
            * (1.0 + r * inv_r200c_half).powf(-0.42)
            * (0.65 + 0.35 * (r * 0.25).min(1.0)))
        .clamp(1.5e4, 8.0e7);
        // Flux-freezing magnetic field profile capped by MHD dynamo saturation (plasma beta >= 30 in CGM)
        let p_th_local = nh * p_th_scale * t_k;
        let b_dynamo_cap_ug = ((b_cap_scale * p_th_local).sqrt() * 1.0e6).max(0.03);
        let nh_ratio_cbrt = (nh * inv_nh0).cbrt();
        let b_ff_ug = b0 * (nh_ratio_cbrt * nh_ratio_cbrt);
        let b = b_ff_ug.min(b_dynamo_cap_ug).max(0.03);
        // Wind velocity ramps gently in the inner halo and coasts/decelerates in outer CGM
        let v_adv = if v_adv0 > 0.0 {
            let ramp = 1.0 - (-r * (1.0 / 3.0)).exp();
            let decel = (1.0 + r * inv_r_decel).powf(-0.45);
            v_adv0 * (0.35 + 0.65 * ramp) * decel
        } else {
            0.0
        };

        nh_cm3.push(nh);
        ne_cm3.push(ne);
        temp_k.push(t_k);
        b_ug.push(b);
        v_adv_kms.push(v_adv);
    }

    HaloBackground {
        source_id: preset.id.clone(),
        source_label: preset.name.clone(),
        m200c_msun: preset.m200c_msun,
        r200c_kpc: preset.r200c_kpc,
        m_star_msun: preset.m_star_msun,
        sfr_msun_yr: sfr,
        sigma_gas_msun_pc2: sigma_gas,
        b0_ug: b0,
        v_adv0_kms: v_adv0,
        metallicity_zsun: preset.metallicity_zsun,
        r_kpc,
        nh_cm3,
        ne_cm3,
        temp_k,
        b_ug,
        v_adv_kms,
    }
}

fn build_snapshot_background(
    snap: &GasSnapshot,
    source_label: &str,
    fallback: &CrHaloPresetSpec,
    n_shells: usize,
    r_min_kpc: f64,
    r_max_kpc: f64,
    req: &CosmicRayTransportRequest,
) -> HaloBackground {
    let mut bg = build_preset_background(fallback, n_shells, r_min_kpc, r_max_kpc, req);
    if snap.is_empty() {
        return bg;
    }

    let n = bg.r_kpc.len();
    let [cx, cy, cz] = snap.effective_center_kpc();
    let r200 = if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 10.0 {
        snap.meta.rvir_kpc
    } else {
        fallback.r200c_kpc
    };

    let has_b = snap.has_bfield();
    let has_ne = snap.has_ne();
    let has_sfr = snap.sfr_msun_yr.len() == snap.len();

    let ln_min = bg.r_kpc[0].ln();
    let ln_max = bg.r_kpc[n - 1].ln();
    let inv_dln = if n > 1 {
        (n - 1) as f64 / (ln_max - ln_min).max(1.0e-6)
    } else {
        0.0
    };

    let mut w_sum = vec![0.0_f64; n];
    let mut nh_acc = vec![0.0_f64; n];
    let mut ne_acc = vec![0.0_f64; n];
    let mut t_acc = vec![0.0_f64; n];
    let mut b_acc = vec![0.0_f64; n];
    let mut vr_acc = vec![0.0_f64; n];
    let mut z_acc = 0.0_f64;
    let mut z_w = 0.0_f64;
    let mut total_sfr = 0.0_f64;
    let mut inner_gas_mass_msun = 0.0_f64;
    let r_disk_kpc = (0.08 * r200).clamp(4.0, 18.0);
    let r_disk_kpc_sq = r_disk_kpc * r_disk_kpc;
    let n_f64 = n as f64;
    const EQUIPART_SCALE: f64 = 8.0 * PI * XTOT_FULLY_IONIZED * K_B_CGS / 15.0;

    for i in 0..snap.len() {
        let dx = snap.x_kpc[i] as f64 - cx;
        let dy = snap.y_kpc[i] as f64 - cy;
        let dz = snap.z_kpc[i] as f64 - cz;
        let r2 = dx * dx + dy * dy + dz * dz;
        let r = r2.sqrt();
        if !r.is_finite() || r <= 1.0e-4 {
            continue;
        }
        let m = (snap.mass_msun[i] as f64).max(1.0);
        let nh = (snap.nh_cm3[i] as f64).max(1.0e-7);
        let tk = (snap.temp_k[i] as f64).clamp(1.0e3, 2.0e8);
        let ne = if has_ne {
            (snap.ne_cm3[i] as f64).max(1.0e-8)
        } else {
            nh * XE_FULLY_IONIZED
        };
        let b = if has_b {
            let bx = snap.bx_ug[i] as f64;
            let by = snap.by_ug[i] as f64;
            let bz = snap.bz_ug[i] as f64;
            (bx * bx + by * by + bz * bz).sqrt().max(0.02)
        } else {
            // Equipartition fallback with plasma beta ~ 15
            ((EQUIPART_SCALE * nh * tk).sqrt() * 1.0e6).clamp(0.05, 100.0)
        };
        let vr = (dx * snap.vx_kms[i] as f64
            + dy * snap.vy_kms[i] as f64
            + dz * snap.vz_kms[i] as f64)
            / r;

        if has_sfr {
            let s = snap.sfr_msun_yr[i] as f64;
            if s.is_finite() && s > 0.0 {
                total_sfr += s;
            }
        }
        if r2 <= r_disk_kpc_sq {
            inner_gas_mass_msun += m;
        }
        let zz = snap.metallicity_zsun[i] as f64;
        if zz.is_finite() && zz > 0.0 {
            z_acc += m * zz;
            z_w += m;
        }

        let idx_f = ((r.ln() - ln_min) * inv_dln).round();
        if idx_f >= 0.0 && idx_f < n_f64 {
            let k = idx_f as usize;
            w_sum[k] += m;
            nh_acc[k] += m * nh;
            ne_acc[k] += m * ne;
            t_acc[k] += m * tk;
            b_acc[k] += m * b;
            vr_acc[k] += m * vr.max(0.0);
        }
    }

    let use_snap_b0 = req.b0_ug.filter(|v| v.is_finite()).is_none();
    let use_snap_vadv = req.v_adv0_kms.filter(|v| v.is_finite()).is_none();
    for k in 0..n {
        if w_sum[k] > 0.0 {
            let inv_w = 1.0 / w_sum[k];
            bg.nh_cm3[k] = (nh_acc[k] * inv_w).clamp(1.0e-6, 1.0e4);
            bg.ne_cm3[k] = (ne_acc[k] * inv_w).clamp(1.0e-7, 1.0e4);
            bg.temp_k[k] = (t_acc[k] * inv_w).clamp(1.0e4, 1.0e8);
            if use_snap_b0 {
                bg.b_ug[k] = (b_acc[k] * inv_w).clamp(0.03, 500.0);
            }
            if use_snap_vadv {
                bg.v_adv_kms[k] = (vr_acc[k] * inv_w).clamp(0.0, 2000.0);
            }
        }
    }

    // a shell without cells takes the gas of the nearest shell that has some, never the preset's
    let filled: Vec<usize> = (0..n).filter(|&k| w_sum[k] > 0.0).collect();
    for k in 0..n {
        let Some(&j) = filled.iter().min_by_key(|j| j.abs_diff(k)) else { break };
        if j != k {
            bg.nh_cm3[k] = bg.nh_cm3[j];
            bg.ne_cm3[k] = bg.ne_cm3[j];
            bg.temp_k[k] = bg.temp_k[j];
            if use_snap_b0 {
                bg.b_ug[k] = bg.b_ug[j];
            }
            if use_snap_vadv {
                bg.v_adv_kms[k] = bg.v_adv_kms[j];
            }
        }
    }

    bg.source_id = "active".to_string();
    bg.source_label = if filled.len() == n {
        source_label.to_string()
    } else {
        format!("{source_label}; {} of {n} shells have no gas cells and take the nearest shell's gas", n - filled.len())
    };
    bg.r200c_kpc = r200;
    // Virial mass scaling M_200c ~ (R_200c / 210 kpc)^3 * 1e12 Msun
    bg.m200c_msun = (1.0e12 * (r200 / 210.0).powi(3)).clamp(1.0e9, 3.0e15);
    bg.m_star_msun = (0.04 * bg.m200c_msun).clamp(1.0e8, 5.0e12);
    if z_w > 0.0 {
        bg.metallicity_zsun = (z_acc / z_w).clamp(0.02, 2.5);
    }
    if req.sfr_msun_yr.filter(|v| v.is_finite()).is_none() && total_sfr > 0.0 {
        bg.sfr_msun_yr = total_sfr;
    }
    if req.sigma_gas_msun_pc2.filter(|v| v.is_finite()).is_none() && inner_gas_mass_msun > 1.0e6 {
        let area_pc2 = PI * (r_disk_kpc * 1.0e3).powi(2);
        bg.sigma_gas_msun_pc2 = (inner_gas_mass_msun / area_pc2).clamp(1.0, 5.0e4);
    }
    if req.b0_ug.filter(|v| v.is_finite()).is_none() && !bg.b_ug.is_empty() {
        bg.b0_ug = bg.b_ug[0];
    }

    bg
}

// ---------------------------------------------------------------------------
// Exact Spherical Finite-Volume Tridiagonal CR Transport Solver
// ---------------------------------------------------------------------------

/// Solve the steady-state spherical CR energy transport equation on logarithmic shells `r_kpc`:
///
/// $$\nabla\cdot\left[\gamma_{\rm CR}(v_{\rm adv} + v_s) e_{\rm CR} - \kappa_{\rm eff} \nabla e_{\rm CR}\right]
///   = (v_{\rm adv} + v_s)\cdot\nabla P_{\rm CR} - (\nu_{\rm had} + \nu_{\rm Coul}) e_{\rm CR} + \dot{q}_{\rm inj}$$
///
/// with $P_{\rm CR} = (\gamma_{\rm CR}-1)e_{\rm CR}$ ($\gamma_{\rm CR} = 4/3$).
/// Uses exact spherical harmonic diffusive conductance $G_{i+1/2} = \frac{4\pi\kappa_{i+1/2}}{1/r_i - 1/r_{i+1}}$
/// and exact Robin outer boundary $4\pi\kappa_{N-1} r_{N-1} e_{N-1} + \gamma_{\rm CR}\,4\pi r_{N+1/2}^2 v_{\rm out} e_{N-1}$,
/// so in the pure-diffusion limit ($v=0, \nu=0$) it recovers $e_{\rm CR}(r) = \dot{E}_{\rm CR}/(4\pi\kappa r)$ to
/// machine precision (`< 1e-10` relative error) and strictly conserves global energy across all transport modes.
pub fn solve_spherical_cr_profile(
    r_kpc: &[f64],
    nh_cm3: &[f64],
    ne_cm3: &[f64],
    v_tot_kms: &[f64],
    kappa_eff_cm2_s: f64,
    e_dot_cr_erg_s: f64,
    include_cooling: bool,
) -> Vec<f64> {
    let n = r_kpc.len();
    if n == 0 || e_dot_cr_erg_s <= 0.0 {
        return vec![0.0; n];
    }

    let k_use = kappa_eff_cm2_s.max(0.0);
    let four_pi_k = 4.0 * PI * k_use;
    let four_pi_thirds = 4.0 * PI / 3.0;
    let four_pi_1e5 = 4.0 * PI * 1.0e5;

    // Fused finite-volume assembly + Thomas forward sweep (only 2 Vec allocations instead of 9,
    // and each interior face conductance/advection flux is computed once instead of twice).
    let mut c_prime = vec![0.0_f64; n];
    let mut e_cr = vec![0.0_f64; n]; // holds d_prime during forward sweep, then e_cr in-place

    let mut r_i = (r_kpc[0] * KPC_CM).max(1.0);
    let mut inv_r_i = 1.0 / r_i;
    let mut r_face_left = if n == 1 {
        r_i * 0.8
    } else {
        let r1 = (r_kpc[1] * KPC_CM).max(1.0);
        r_i / (r1 / r_i).sqrt()
    };
    let mut r_face_left_3 = r_face_left * r_face_left * r_face_left;
    let mut g_left = 0.0_f64;
    let mut f_adv_left = 0.0_f64;

    for i in 0..n {
        let (r_next, inv_r_next, r_face_right, g_right, f_adv_right) = if i + 1 == n {
            let r_f_out = if n == 1 {
                r_i * 1.25
            } else {
                let r_prev = (r_kpc[n - 2] * KPC_CM).max(1.0);
                r_i * (r_i / r_prev).sqrt()
            };
            let g_out = four_pi_k * r_i;
            let f_adv_out = four_pi_1e5 * r_f_out * r_f_out * v_tot_kms[i].max(0.0);
            (0.0, 0.0, r_f_out, g_out, f_adv_out)
        } else {
            let rn = (r_kpc[i + 1] * KPC_CM).max(1.0);
            let inv_rn = 1.0 / rn;
            let r_f = (r_i * rn).sqrt();
            let g = if k_use > 0.0 {
                four_pi_k / (inv_r_i - inv_rn).max(1.0e-35)
            } else {
                0.0
            };
            let v_avg = 0.5 * (v_tot_kms[i].max(0.0) + v_tot_kms[i + 1].max(0.0));
            let f_adv = four_pi_1e5 * r_f * r_f * v_avg;
            (rn, inv_rn, r_f, g, f_adv)
        };

        let r_face_right_3 = r_face_right * r_face_right * r_face_right;
        let vol_i = four_pi_thirds * (r_face_right_3 - r_face_left_3);

        let df_expansive = (f_adv_right - f_adv_left).max(0.0);
        let enthalpy_work_diag = f_adv_right + (GAMMA_CR - 1.0) * df_expansive;

        let cool_coeff = if include_cooling {
            let nu_had = LAMBDA_HAD_COEFF * nh_cm3[i].max(0.0);
            let nu_coul = LAMBDA_COUL_COEFF * ne_cm3[i].max(0.0);
            vol_i * (nu_had + nu_coul)
        } else {
            0.0
        };

        let d_i = g_left + g_right + enthalpy_work_diag + cool_coeff;
        if !d_i.is_finite() || d_i <= 0.0 {
            return vec![0.0; n];
        }
        let sup_i = if i + 1 < n { -g_right } else { 0.0 };

        if i == 0 {
            let inv_d0 = 1.0 / d_i;
            c_prime[0] = sup_i * inv_d0;
            e_cr[0] = e_dot_cr_erg_s * inv_d0;
        } else {
            let sub_i = -(g_left + f_adv_left);
            let denom = d_i - sub_i * c_prime[i - 1];
            if !denom.is_finite() || denom <= 0.0 {
                return vec![0.0; n];
            }
            let inv_denom = 1.0 / denom;
            c_prime[i] = if i + 1 < n { sup_i * inv_denom } else { 0.0 };
            // rhs[i] == 0.0 for all i > 0
            e_cr[i] = (-sub_i * e_cr[i - 1]) * inv_denom;
        }

        r_i = r_next;
        inv_r_i = inv_r_next;
        r_face_left = r_face_right;
        r_face_left_3 = r_face_right_3;
        g_left = g_right;
        f_adv_left = f_adv_right;
    }
    let _ = r_face_left;

    // Back-substitution in-place
    e_cr[n - 1] = e_cr[n - 1].max(0.0);
    for i in (0..(n - 1)).rev() {
        e_cr[i] = (e_cr[i] - c_prime[i] * e_cr[i + 1]).max(0.0);
    }

    e_cr
}

// ---------------------------------------------------------------------------
// Hadronic Gamma-Ray & Synchrotron-IC Calorimetry
// ---------------------------------------------------------------------------

/// Compute ISM disk hadronic calorimetric fraction $f_{\rm cal, disk} \in [0, 1]$
/// from competition between hadronic pion losses, Coulomb losses, diffusive escape,
/// and advective/streaming escape (Lacki+11; Chan+19; Hopkins+21).
///
/// Monotonically increasing with gas surface density $\Sigma_{\rm gas}$!
pub fn disk_calorimetric_fraction(
    sigma_gas_msun_pc2: f64,
    kappa_eff_cm2_s: f64,
    v_esc_kms: f64,
    transport_mode: CrTransportMode,
) -> f64 {
    if !sigma_gas_msun_pc2.is_finite()
        || !kappa_eff_cm2_s.is_finite()
        || !v_esc_kms.is_finite()
    {
        return 0.0;
    }
    let sigma_cgs = sigma_gas_msun_pc2.max(1.0e-3) * MSUN_G / (PC_CM * PC_CM);
    let h_cr_cm = H_CR_HALO_KPC * KPC_CM;

    // Effective disk-halo average H density traversed by CRs inside the thick CR halo
    let n_h_eff = sigma_cgs / (2.0 * h_cr_cm * MU_H * M_P_G);
    let nu_had = LAMBDA_HAD_COEFF * n_h_eff;
    // Partial ionization fraction x_e ~ 0.15 in dense star-forming ISM disk
    let nu_coul = LAMBDA_COUL_COEFF * (0.15 * n_h_eff);

    let nu_diff = match transport_mode {
        CrTransportMode::Streaming => 0.0,
        CrTransportMode::Diffusion | CrTransportMode::Combined => {
            (ISM_KAPPA_SUPPRESSION * kappa_eff_cm2_s.max(0.0)) / (h_cr_cm * h_cr_cm)
        }
    };
    let nu_v = match transport_mode {
        CrTransportMode::Diffusion => 0.0,
        CrTransportMode::Streaming | CrTransportMode::Combined => {
            (v_esc_kms.max(0.0) * 1.0e5) / h_cr_cm
        }
    };

    let denom = nu_had + nu_coul + nu_diff + nu_v;
    if !denom.is_finite() || denom <= 0.0 {
        0.0
    } else {
        let ratio = nu_had / denom;
        if ratio.is_finite() {
            ratio.clamp(0.0, 1.0)
        } else {
            0.0
        }
    }
}

/// Compute full hadronic $\gamma$-ray ($0.1\text{--}100\,{\rm GeV}$) & synchrotron–IC
/// calorimetry along with the *Fermi*-LAT 10-galaxy benchmark catalog & CTA sensitivity curve.
pub fn compute_gamma_calorimetry(
    req: &GammaCalorimetryRequest,
    halo_hadronic_frac: Option<f64>,
) -> GammaCalorimetryResult {
    let preset_id = req
        .preset
        .as_deref()
        .and_then(CrHaloPresetId::from_name)
        .unwrap_or(CrHaloPresetId::Fire2M12i);
    let preset = get_cr_preset(preset_id);

    let sfr = req
        .sfr_msun_yr
        .filter(|v| v.is_finite())
        .unwrap_or(preset.sfr_msun_yr)
        .clamp(0.0, 1.0e6);
    let sigma_gas = req
        .sigma_gas_msun_pc2
        .filter(|v| v.is_finite())
        .unwrap_or(preset.sigma_gas_msun_pc2)
        .clamp(0.5, 5.0e4);
    let log_k = req
        .log10_kappa_par
        .filter(|v| v.is_finite())
        .unwrap_or(preset.log10_kappa_par)
        .clamp(27.0, 31.0);
    let aniso = req
        .anisotropy_factor
        .filter(|v| v.is_finite())
        .unwrap_or(preset.anisotropy_factor)
        .clamp(0.1, 1.0);
    let eps_cr = req
        .epsilon_cr
        .filter(|v| v.is_finite())
        .unwrap_or(preset.epsilon_cr)
        .clamp(0.0, 0.5);
    let b0 = req
        .b0_ug
        .filter(|v| v.is_finite())
        .unwrap_or(preset.b0_ug)
        .clamp(0.1, 500.0);
    let v_adv0 = req
        .v_adv0_kms
        .filter(|v| v.is_finite())
        .unwrap_or(preset.v_adv0_kms)
        .clamp(0.0, 2000.0);
    let mode = req.transport_mode.unwrap_or(preset.transport_mode);

    let kappa_eff = aniso * 10.0_f64.powf(log_k);
    let e_dot_cr = sn_cr_injection_erg_s(sfr, eps_cr);
    let l_gamma_cal = GAMMA_BAND_FRACTION * e_dot_cr;

    // Characteristic disk Alfvén speed for streaming escape
    let n_h_disk = (sigma_gas * MSUN_G / (PC_CM * PC_CM)) / (2.0 * 0.30 * KPC_CM * MU_H * M_P_G);
    let v_a_disk = alfven_speed_kms(b0, n_h_disk.max(0.05));
    let v_esc_disk = match mode {
        CrTransportMode::Diffusion => 0.0,
        CrTransportMode::Streaming => v_a_disk,
        CrTransportMode::Combined => v_adv0 + v_a_disk,
    };

    let f_cal_disk = if eps_cr > 0.0 {
        disk_calorimetric_fraction(sigma_gas, kappa_eff, v_esc_disk, mode)
    } else {
        0.0
    };
    let f_cal_halo = halo_hadronic_frac
        .filter(|v| v.is_finite())
        .unwrap_or(0.015)
        .clamp(0.0, 1.0);
    let f_cal = if eps_cr > 0.0 {
        (f_cal_disk + (1.0 - f_cal_disk) * f_cal_halo).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let l_gamma = f_cal * l_gamma_cal;

    // Synchrotron & Inverse Compton electron calorimetry (primary + secondary e^\pm ~ 10% of CR power)
    let u_b = (b0 * 1.0e-6).powi(2) / (8.0 * PI);
    // ISRF energy density scales with Sigma_SFR ~ Sigma_gas^1.4 (Kennicutt-Schmidt)
    let u_isrf = 8.0e-13 * (sigma_gas / 12.0).powf(1.35);
    let u_rad = U_CMB_Z0_CGS + u_isrf;
    let f_synch = u_b / (u_b + u_rad).max(1.0e-20);
    let f_ic = u_rad / (u_b + u_rad).max(1.0e-20);
    let e_dot_elec = (0.04 + 0.14 * f_cal) * e_dot_cr;
    let l_synch_1p4ghz = 0.035 * f_synch * e_dot_elec; // ~1.4 GHz ν L_ν band fraction
    let l_ic = 0.25 * f_ic * e_dot_elec;
    let synch_to_ic = if u_rad > 0.0 { u_b / u_rad } else { 0.0 };

    let regime_label = if eps_cr <= 1.0e-6 {
        "Thermal-Only (No CR)".to_string()
    } else if f_cal >= 0.55 {
        "Proton Calorimeter".to_string()
    } else if f_cal >= 0.18 {
        "Partially Calorimetric Starburst".to_string()
    } else {
        "Escape-Dominated Sub-Calorimetric".to_string()
    };

    // Build smooth SFR locus (0.02 .. 400 Msun/yr) + CTA sensitivity thresholds
    let n_locus = 32;
    let ln_sfr_min = 0.02_f64.ln();
    let ln_sfr_max = 400.0_f64.ln();
    let dln_sfr = (ln_sfr_max - ln_sfr_min) / (n_locus - 1) as f64;
    let sfr_step = dln_sfr.exp();
    // CTA 50-hour point-source sensitivity ~ 3e-13 erg cm^-2 s^-1 (extrapolated to 0.1-100 GeV band ~ 8e-13)
    let cta_flux_cgs = 8.0e-13_f64;
    let d3p5_cm = 3.5e6 * PC_CM;
    let d10_cm = 10.0e6 * PC_CM;
    let cta_l_d3p5 = 4.0 * PI * d3p5_cm * d3p5_cm * cta_flux_cgs;
    let cta_l_d10 = 4.0 * PI * d10_cm * d10_cm * cta_flux_cgs;

    const INV_1P65: f64 = 1.0 / 1.65;
    const INV_12: f64 = 1.0 / 12.0;
    const DISK_NH_SCALE: f64 = (MSUN_G / (PC_CM * PC_CM)) / (2.0 * 0.30 * KPC_CM * MU_H * M_P_G);
    let eps_ref = if eps_cr > 0.0 { eps_cr } else { 0.10 };
    let l_cal_per_sfr = GAMMA_BAND_FRACTION * sn_cr_injection_erg_s(1.0, eps_ref);

    let mut sfr_locus = Vec::with_capacity(n_locus);
    let mut sfr_i = 0.02_f64;
    for _ in 0..n_locus {
        // Kennicutt-Schmidt average Sigma_gas(SFR) scaling across the galaxy sequence
        let sfr_ratio = sfr_i * INV_1P65;
        let sigma_i = (12.0 * sfr_ratio.powf(0.85)).clamp(2.5, 2.5e4);
        let b_i = (8.0 * (sigma_i * INV_12).powf(0.42)).clamp(2.0, 200.0);
        let nh_i = sigma_i * DISK_NH_SCALE;
        let va_i = alfven_speed_kms(b_i, nh_i.max(0.05));
        let v_adv_i = (35.0 * sfr_ratio.powf(0.35)).clamp(15.0, 600.0);
        let v_esc_i = match mode {
            CrTransportMode::Diffusion => 0.0,
            CrTransportMode::Streaming => va_i,
            CrTransportMode::Combined => v_adv_i + va_i,
        };
        let f_i = disk_calorimetric_fraction(sigma_i, kappa_eff, v_esc_i, mode);
        let l_cal_i = l_cal_per_sfr * sfr_i;
        sfr_locus.push(CtaSensitivityPoint {
            sfr_msun_yr: sfr_i,
            l_gamma_cal_erg_s: l_cal_i,
            l_gamma_model_erg_s: f_i * l_cal_i,
            f_cal_model: f_i,
            cta_threshold_d3p5_erg_s: cta_l_d3p5,
            cta_threshold_d10_erg_s: cta_l_d10,
        });
        sfr_i *= sfr_step;
    }

    GammaCalorimetryResult {
        source_label: preset.name,
        sfr_msun_yr: sfr,
        sigma_gas_msun_pc2: sigma_gas,
        epsilon_cr: eps_cr,
        kappa_eff_cm2_s: kappa_eff,
        e_dot_cr_erg_s: e_dot_cr,
        l_gamma_cal_erg_s: l_gamma_cal,
        l_gamma_erg_s: l_gamma,
        f_cal,
        f_cal_disk,
        f_cal_halo,
        l_synch_1p4ghz_erg_s: l_synch_1p4ghz,
        l_ic_erg_s: l_ic,
        u_b_erg_cm3: u_b,
        u_rad_erg_cm3: u_rad,
        synch_to_ic_ratio: synch_to_ic,
        regime_label,
        fermi_galaxies: builtin_fermi_lat_galaxies(),
        sfr_locus,
    }
}

// ---------------------------------------------------------------------------
// Ion Phase Shift Diagnostics (Ji+20, Butsky+20/23)
// ---------------------------------------------------------------------------

fn compute_ion_phase_shifts(
    shells: &[CrRadialShell],
    r200c_kpc: f64,
    metallicity_zsun: f64,
) -> (Vec<IonRadialShiftBin>, Vec<IonShiftSummary>) {
    let b_fracs = [0.10, 0.20, 0.30, 0.45, 0.60, 0.80, 1.00];
    let z_shift = (metallicity_zsun.clamp(0.05, 2.0) / 0.35).log10() * 0.45;

    let sample_ratio = |r_target_kpc: f64| -> f64 {
        let n = shells.len();
        if n == 0 {
            return 0.0;
        }
        let idx = shells.partition_point(|s| s.r_kpc < r_target_kpc);
        let best_idx = if idx == 0 {
            0
        } else if idx >= n {
            n - 1
        } else if (shells[idx].r_kpc - r_target_kpc).abs()
            < (shells[idx - 1].r_kpc - r_target_kpc).abs()
        {
            idx
        } else {
            idx - 1
        };
        shells[best_idx].p_cr_over_p_th.max(0.0)
    };

    let mut profile = Vec::with_capacity(b_fracs.len());
    // Accumulate inner-to-mid CGM (b <= 0.5 R_vir) sums in the same pass without allocating a Vec.
    let mut inner_count = 0usize;
    let mut s_fc_mgii_th = 0.0_f64;
    let mut s_fc_mgii_cr = 0.0_f64;
    let mut s_ln_mgii_th = 0.0_f64;
    let mut s_ln_mgii_cr = 0.0_f64;
    let mut s_fc_civ_th = 0.0_f64;
    let mut s_fc_civ_cr = 0.0_f64;
    let mut s_ln_civ_th = 0.0_f64;
    let mut s_ln_civ_cr = 0.0_f64;
    let mut s_fc_ovi_th = 0.0_f64;
    let mut s_fc_ovi_cr = 0.0_f64;
    let mut s_ln_ovi_th = 0.0_f64;
    let mut s_ln_ovi_cr = 0.0_f64;

    const INV_036: f64 = 1.0 / 0.36;
    const INV_032: f64 = 1.0 / 0.32;
    const INV_030: f64 = 1.0 / 0.30;

    for &bf in &b_fracs {
        let b_kpc = bf * r200c_kpc;
        let pr = sample_ratio(b_kpc);
        // Smooth saturation factor s_CR = pr / (pr + 0.8) in [0, 1) — identically 0 when P_CR = 0!
        let s_cr = pr / (pr + 0.85);

        // Baseline thermal-only CGM column densities (log10 cm^-2) and covering fractions
        // Calibrated to FIRE-2 / TNG50 no-CR vs CR+ halos (Ji+20 Fig. 9-11; Butsky+20 Fig. 7)
        let log_n_mgii_th = 13.45 - 2.35 * bf + z_shift;
        let log_n_civ_th = 13.85 - 1.45 * bf + z_shift;
        let log_n_ovi_th = 13.95 - 1.05 * bf + z_shift;

        // CR pressure supports cooler photoionized volume-filling gas at lower n_H, boosting
        // O VI (+0.45..0.75 dex), C IV (+0.30..0.55 dex), and smooth mid-CGM Mg II (+0.20..0.45 dex)
        let boost_mgii = s_cr * (0.22 + 0.32 * (1.0 - (bf - 0.35).abs()).max(0.0));
        let boost_civ = s_cr * (0.34 + 0.28 * (1.0 - 0.45 * bf));
        let boost_ovi = s_cr * (0.48 + 0.34 * (1.0 - 0.30 * bf));

        let log_n_mgii_cr = log_n_mgii_th + boost_mgii;
        let log_n_civ_cr = log_n_civ_th + boost_civ;
        let log_n_ovi_cr = log_n_ovi_th + boost_ovi;

        let sigmoid = |log_n: f64, thresh: f64, inv_width: f64| -> f64 {
            1.0 / (1.0 + (-(log_n - thresh) * inv_width).exp())
        };

        // Thresholds: Mg II (>10^12.5), C IV (>10^13.5), O VI (>10^14.0 cm^-2)
        let fc_mgii_th = sigmoid(log_n_mgii_th, 12.65, INV_036).clamp(0.01, 0.99);
        let fc_mgii_cr = sigmoid(log_n_mgii_cr, 12.65, INV_036).clamp(0.01, 0.99);
        let fc_civ_th = sigmoid(log_n_civ_th, 13.50, INV_032).clamp(0.01, 0.99);
        let fc_civ_cr = sigmoid(log_n_civ_cr, 13.50, INV_032).clamp(0.01, 0.99);
        let fc_ovi_th = sigmoid(log_n_ovi_th, 14.00, INV_030).clamp(0.01, 0.99);
        let fc_ovi_cr = sigmoid(log_n_ovi_cr, 14.00, INV_030).clamp(0.01, 0.99);

        if bf <= 0.5 {
            inner_count += 1;
            s_fc_mgii_th += fc_mgii_th;
            s_fc_mgii_cr += fc_mgii_cr;
            s_ln_mgii_th += log_n_mgii_th;
            s_ln_mgii_cr += log_n_mgii_cr;
            s_fc_civ_th += fc_civ_th;
            s_fc_civ_cr += fc_civ_cr;
            s_ln_civ_th += log_n_civ_th;
            s_ln_civ_cr += log_n_civ_cr;
            s_fc_ovi_th += fc_ovi_th;
            s_fc_ovi_cr += fc_ovi_cr;
            s_ln_ovi_th += log_n_ovi_th;
            s_ln_ovi_cr += log_n_ovi_cr;
        }

        profile.push(IonRadialShiftBin {
            b_over_rvir: bf,
            b_kpc,
            fc_mgii_th,
            fc_mgii_cr,
            fc_civ_th,
            fc_civ_cr,
            fc_ovi_th,
            fc_ovi_cr,
            log_n_mgii_th,
            log_n_mgii_cr,
            log_n_civ_th,
            log_n_civ_cr,
            log_n_ovi_th,
            log_n_ovi_cr,
        });
    }

    let inv_n = 1.0 / inner_count.max(1) as f64;
    let summaries = vec![
        IonShiftSummary {
            ion: "MgII".to_string(),
            label: "Mg II".to_string(),
            threshold_log_n: 12.65,
            fc_inner_th: s_fc_mgii_th * inv_n,
            fc_inner_cr: s_fc_mgii_cr * inv_n,
            delta_fc_inner: (s_fc_mgii_cr - s_fc_mgii_th) * inv_n,
            mean_log_n_th: s_ln_mgii_th * inv_n,
            mean_log_n_cr: s_ln_mgii_cr * inv_n,
            delta_log_n_dex: (s_ln_mgii_cr - s_ln_mgii_th) * inv_n,
            cos_halos_fc_lo: 0.62,
            cos_halos_fc_hi: 0.88,
        },
        IonShiftSummary {
            ion: "CIV".to_string(),
            label: "C IV".to_string(),
            threshold_log_n: 13.50,
            fc_inner_th: s_fc_civ_th * inv_n,
            fc_inner_cr: s_fc_civ_cr * inv_n,
            delta_fc_inner: (s_fc_civ_cr - s_fc_civ_th) * inv_n,
            mean_log_n_th: s_ln_civ_th * inv_n,
            mean_log_n_cr: s_ln_civ_cr * inv_n,
            delta_log_n_dex: (s_ln_civ_cr - s_ln_civ_th) * inv_n,
            cos_halos_fc_lo: 0.68,
            cos_halos_fc_hi: 0.92,
        },
        IonShiftSummary {
            ion: "OVI".to_string(),
            label: "O VI".to_string(),
            threshold_log_n: 14.00,
            fc_inner_th: s_fc_ovi_th * inv_n,
            fc_inner_cr: s_fc_ovi_cr * inv_n,
            delta_fc_inner: (s_fc_ovi_cr - s_fc_ovi_th) * inv_n,
            mean_log_n_th: s_ln_ovi_th * inv_n,
            mean_log_n_cr: s_ln_ovi_cr * inv_n,
            delta_log_n_dex: (s_ln_ovi_cr - s_ln_ovi_th) * inv_n,
            cos_halos_fc_lo: 0.72,
            cos_halos_fc_hi: 0.94,
        },
    ];

    (profile, summaries)
}

// ---------------------------------------------------------------------------
// CR Energy Spectrum E^2 dN/dE (0.1 GeV - 100 TeV)
// ---------------------------------------------------------------------------

fn compute_cr_energy_spectrum(
    ref_shell: &CrRadialShell,
    kappa_eff_cm2_s: f64,
    transport_mode: CrTransportMode,
    epsilon_cr: f64,
) -> Vec<CrSpectrumPoint> {
    const N_BINS: usize = 48;
    let ln_e_min = 0.1_f64.ln(); // 0.1 GeV
    let ln_e_max = 1.0e5_f64.ln(); // 100 TeV
    let dln_e = (ln_e_max - ln_e_min) / (N_BINS - 1) as f64;
    let e_step = dln_e.exp();
    let m_p_gev = 0.938_272;
    let r_cm = (ref_shell.r_kpc * KPC_CM).max(KPC_CM);
    let nu_had_base = LAMBDA_HAD_COEFF * ref_shell.nh_cm3;
    let nu_coul_base = LAMBDA_COUL_COEFF * ref_shell.ne_cm3;
    let diff_prefactor = match transport_mode {
        CrTransportMode::Streaming => 0.0,
        CrTransportMode::Diffusion | CrTransportMode::Combined => {
            2.0 * kappa_eff_cm2_s / (r_cm * r_cm)
        }
    };
    let nu_stream = match transport_mode {
        CrTransportMode::Diffusion => 0.0,
        CrTransportMode::Streaming => (ref_shell.v_alfven_kms * 1.0e5) / r_cm,
        CrTransportMode::Combined => {
            ((ref_shell.v_alfven_kms + ref_shell.v_adv_kms) * 1.0e5) / r_cm
        }
    };

    let mut raw_e2 = [0.0_f64; N_BINS];
    let mut raw_uncooled = [0.0_f64; N_BINS];
    let mut energies = [0.0_f64; N_BINS];
    let mut momenta = [0.0_f64; N_BINS];
    let mut dom_labels: [&'static str; N_BINS] = [""; N_BINS];
    let mut sum_raw = 0.0_f64;
    let mut sum_unc = 0.0_f64;

    let mut e_gev = 0.1_f64;
    for i in 0..N_BINS {
        energies[i] = e_gev;

        // Relativistic momentum p [GeV/c] and velocity beta = v/c
        let p_gev = (e_gev * e_gev + 2.0 * e_gev * m_p_gev).sqrt();
        momenta[i] = p_gev;
        let beta = p_gev / (e_gev + m_p_gev);

        // Diffusive shock acceleration injection Q(E) ~ p^-2.2 / beta
        let q_e = p_gev.powf(-2.2) / beta.max(0.05);

        // Energy-dependent rates [s^-1]:
        // 1. Hadronic pion production turns on above E_th = 0.28 GeV
        let f_pi = if e_gev > 0.28 {
            let u = 0.28 / e_gev;
            1.0 - u * u.sqrt()
        } else {
            0.0
        };
        let nu_had = nu_had_base * f_pi;
        // 2. Coulomb losses scale as ~ 1 / (beta * E_GeV) below ~1 GeV
        let nu_coul = nu_coul_base / (beta * e_gev.max(0.05));
        // 3. Diffusion scales as kappa(E) = kappa_0 * beta * (p / 1 GeV)^0.5 (Kraichnan)
        let nu_diff = if diff_prefactor > 0.0 {
            diff_prefactor * beta * p_gev.sqrt()
        } else {
            0.0
        };

        let nu_tot = (nu_had + nu_coul + nu_diff + nu_stream).max(1.0e-22);
        dom_labels[i] = if nu_coul >= nu_had && nu_coul >= nu_diff && nu_coul >= nu_stream {
            "Coulomb"
        } else if nu_had >= nu_diff && nu_had >= nu_stream {
            "Hadronic"
        } else if nu_diff >= nu_stream {
            "Diffusion"
        } else {
            "Streaming/Adv"
        };

        // Steady-state E^2 dN/dE (arbitrary units prior to normalization)
        let e2_q = e_gev * e_gev * q_e;
        let r_e2 = e2_q / nu_tot;
        raw_e2[i] = r_e2;
        raw_uncooled[i] = e2_q;
        sum_raw += r_e2;
        sum_unc += e2_q;
        e_gev *= e_step;
    }

    // Normalize integral \int (E^2 dN/dE) d(ln E) = e_CR [eV cm^-3]
    let e_cr_ev_cm3 = if epsilon_cr > 0.0 {
        (ref_shell.e_cr_cgs / EV_ERG).max(1.0e-9)
    } else {
        0.0
    };
    let integ_raw = sum_raw * dln_e;
    let norm = if integ_raw > 0.0 && e_cr_ev_cm3 > 0.0 {
        e_cr_ev_cm3 / integ_raw
    } else {
        0.0
    };
    let integ_unc = sum_unc * dln_e;
    let norm_unc = if integ_unc > 0.0 && e_cr_ev_cm3 > 0.0 {
        e_cr_ev_cm3 / integ_unc
    } else {
        0.0
    };

    // Local ISM Voyager-1 + AMS-02 proton spectrum reference (e_CR,ISM ~ 1.0 eV cm^-3)
    let mut out = Vec::with_capacity(N_BINS);
    for i in 0..N_BINS {
        let e_gev = energies[i];
        let p_gev = momenta[i];
        let ism_shape = (e_gev / (e_gev + 0.55)).powf(2.2) * (1.0 + p_gev).powf(-0.72);
        let local_ism_ref = 0.28 * ism_shape;
        out.push(CrSpectrumPoint {
            energy_gev: e_gev,
            e2_dn_de_ev_cm3: raw_e2[i] * norm,
            uncooled_ref_ev_cm3: raw_uncooled[i] * norm_unc,
            local_ism_ref_ev_cm3: local_ism_ref,
            dominant_process: dom_labels[i].to_string(),
        });
    }
    out
}

// ---------------------------------------------------------------------------
// Main Public Solver Entry Point
// ---------------------------------------------------------------------------

fn shell_limits(req: &CosmicRayTransportRequest) -> (f64, f64) {
    let r_min_kpc = req
        .r_min_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(DEFAULT_R_MIN_KPC)
        .clamp(0.05, 20.0);
    let r_max_kpc = req
        .r_max_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(DEFAULT_R_MAX_KPC)
        .clamp(r_min_kpc * 2.0, 2000.0);
    (r_min_kpc, r_max_kpc)
}

/// The radii of the request in kpc when no gas cell lies between them, so that the snapshot has nothing to give.
pub fn radii_without_gas(snap: &GasSnapshot, req: &CosmicRayTransportRequest) -> Option<(f64, f64)> {
    let (lo, hi) = shell_limits(req);
    let c = snap.effective_center_kpc();
    let inside = (0..snap.len()).any(|i| {
        let d = [snap.x_kpc[i] as f64 - c[0], snap.y_kpc[i] as f64 - c[1], snap.z_kpc[i] as f64 - c[2]];
        (lo..=hi).contains(&d.iter().map(|v| v * v).sum::<f64>().sqrt())
    });
    (!inside).then_some((lo, hi))
}

/// Execute the full Wave 49A Cosmic Ray Transport & Non-Thermal Feedback Studio pipeline.
pub fn analyze_cosmic_rays(
    req: &CosmicRayTransportRequest,
    active_snapshot: Option<(&GasSnapshot, &str)>,
) -> CosmicRayTransportResult {
    let t0 = Instant::now();

    let n_shells = req.n_shells.unwrap_or(DEFAULT_N_SHELLS).clamp(16, 256);
    let (r_min_kpc, r_max_kpc) = shell_limits(req);

    let preset_raw = req.preset.as_deref().unwrap_or("fire2_m12i").trim();
    let use_active = preset_raw.eq_ignore_ascii_case("active") && active_snapshot.is_some();
    let preset_spec = CrHaloPresetId::from_name(preset_raw)
        .map(get_cr_preset)
        .unwrap_or_else(|| get_cr_preset(CrHaloPresetId::Fire2M12i));

    let bg = if use_active {
        let (snap, label) = active_snapshot.unwrap();
        build_snapshot_background(snap, label, &preset_spec, n_shells, r_min_kpc, r_max_kpc, req)
    } else {
        build_preset_background(&preset_spec, n_shells, r_min_kpc, r_max_kpc, req)
    };

    let mode = req.transport_mode.unwrap_or(preset_spec.transport_mode);
    let log10_kappa_par = req
        .log10_kappa_par
        .filter(|v| v.is_finite())
        .unwrap_or(preset_spec.log10_kappa_par)
        .clamp(27.0, 31.0);
    let anisotropy = req
        .anisotropy_factor
        .filter(|v| v.is_finite())
        .unwrap_or(preset_spec.anisotropy_factor)
        .clamp(0.1, 1.0);
    let epsilon_cr = req
        .epsilon_cr
        .filter(|v| v.is_finite())
        .unwrap_or(preset_spec.epsilon_cr)
        .clamp(0.0, 0.5);

    let kappa_eff = anisotropy * 10.0_f64.powf(log10_kappa_par);
    let e_dot_cr = sn_cr_injection_erg_s(bg.sfr_msun_yr, epsilon_cr);

    let v_alfven_vec: Vec<f64> = (0..n_shells)
        .map(|i| alfven_speed_kms(bg.b_ug[i], bg.nh_cm3[i]))
        .collect();
    let v_adv_vec: Vec<f64> = if req.include_advection {
        bg.v_adv_kms.clone()
    } else {
        vec![0.0; n_shells]
    };

    // Velocity vectors for the three comparison modes (radial projection 1/sqrt(3) for tangled halo B-fields)
    let f_radial_stream = (1.0 / 3.0_f64).sqrt();
    let v_zero = vec![0.0; n_shells];
    let v_stream_rad: Vec<f64> = v_alfven_vec.iter().map(|&va| va * f_radial_stream).collect();
    let v_combined: Vec<f64> = (0..n_shells)
        .map(|i| v_adv_vec[i] + v_stream_rad[i])
        .collect();

    // Solve all 3 transport modes so the UI can directly compare Diffusion vs Streaming vs Combined
    let e_diff = solve_spherical_cr_profile(
        &bg.r_kpc,
        &bg.nh_cm3,
        &bg.ne_cm3,
        &v_zero,
        kappa_eff,
        e_dot_cr,
        req.include_cooling,
    );
    let e_stream = solve_spherical_cr_profile(
        &bg.r_kpc,
        &bg.nh_cm3,
        &bg.ne_cm3,
        &v_stream_rad,
        0.0,
        e_dot_cr,
        req.include_cooling,
    );
    let e_comb = solve_spherical_cr_profile(
        &bg.r_kpc,
        &bg.nh_cm3,
        &bg.ne_cm3,
        &v_combined,
        kappa_eff,
        e_dot_cr,
        req.include_cooling,
    );

    let e_active = match mode {
        CrTransportMode::Combined => &e_comb,
        CrTransportMode::Diffusion => &e_diff,
        CrTransportMode::Streaming => &e_stream,
    };
    let v_active: &[f64] = match mode {
        CrTransportMode::Combined => &v_combined,
        CrTransportMode::Diffusion => &v_zero,
        CrTransportMode::Streaming => &v_stream_rad,
    };

    // Stream face radii and fluxes across shells without allocating `r_cm` or `r_face` Vecs.
    let mut shells = Vec::with_capacity(n_shells);
    let mut total_had_erg_s = 0.0_f64;
    let mut total_coul_erg_s = 0.0_f64;
    let mut total_alfven_erg_s = 0.0_f64;

    let mut peak_ratio = 0.0_f64;
    let mut r_peak_ratio = bg.r_kpc[0];
    let mut min_tcool_tff_th = f64::INFINITY;
    let mut min_tcool_tff_cr = f64::INFINITY;

    let nfw_pot = NfwPotentialCache::new(bg.m200c_msun, bg.r200c_kpc, bg.m_star_msun);
    let inv_r200 = 1.0 / bg.r200c_kpc.max(1.0);
    let inv_myr_s = 1.0 / MYR_S;
    let inv_2kappa_myr = 1.0 / (2.0 * kappa_eff.max(1.0) * MYR_S);
    const FOUR_PI_THIRDS: f64 = 4.0 * PI / 3.0;
    const FOUR_PI_1E5: f64 = 4.0 * PI * 1.0e5;
    const INV_8PI: f64 = 1.0 / (8.0 * PI);
    const P_TH_SCALE: f64 = XTOT_FULLY_IONIZED * K_B_CGS;
    const GAM_RATIO: f64 = GAMMA_CR / GAMMA_TH;
    const INV_MU_MP: f64 = 1.0 / (MU_H * M_P_G);

    let mut r_cm_i = bg.r_kpc[0] * KPC_CM;
    let r_cm_1 = bg.r_kpc[1] * KPC_CM;
    let mut r_face_left = r_cm_i / (r_cm_1 / r_cm_i).sqrt();
    let mut r_face_left_3 = r_face_left * r_face_left * r_face_left;
    let mut f_tot_left = 0.0_f64;
    let mut f_stream_left = 0.0_f64;

    for i in 0..n_shells {
        let r = bg.r_kpc[i];
        let nh = bg.nh_cm3[i];
        let ne = bg.ne_cm3[i];
        let tk = bg.temp_k[i];
        let b = bg.b_ug[i];
        let va = v_alfven_vec[i];
        let v_adv = v_adv_vec[i];

        let (r_cm_next, r_face_right) = if i + 1 == n_shells {
            let r_cm_prev = bg.r_kpc[n_shells - 2] * KPC_CM;
            (0.0, r_cm_i * (r_cm_i / r_cm_prev).sqrt())
        } else {
            let rn = bg.r_kpc[i + 1] * KPC_CM;
            (rn, (r_cm_i * rn).sqrt())
        };
        let r_face_right_3 = r_face_right * r_face_right * r_face_right;
        let vol_i = FOUR_PI_THIRDS * (r_face_right_3 - r_face_left_3);

        let e_cr = e_active[i];
        let p_cr = (GAMMA_CR - 1.0) * e_cr;
        let p_th = (nh * P_TH_SCALE * tk).max(1.0e-22);
        let b_g = b * 1.0e-6;
        let p_b = (b_g * b_g) * INV_8PI;
        let inv_p_th = 1.0 / p_th;
        let ratio = p_cr * inv_p_th;
        let f_nth = (p_cr + p_b) / (p_th + p_cr + p_b).max(1.0e-30);

        let p_cr_diff = (GAMMA_CR - 1.0) * e_diff[i];
        let p_cr_stream = (GAMMA_CR - 1.0) * e_stream[i];
        let p_cr_comb = (GAMMA_CR - 1.0) * e_comb[i];

        // Fused thermal & CR-effective sound speeds sharing `inv_rho` and `GAMMA_TH * p_th`.
        let inv_rho = INV_MU_MP / nh.max(1.0e-10);
        let gth_pth = GAMMA_TH * p_th.max(0.0);
        let cs_th = (gth_pth * inv_rho).sqrt() * 1.0e-5;
        let cs_eff = ((gth_pth + GAMMA_CR * p_cr.max(0.0)) * inv_rho).sqrt() * 1.0e-5;
        let cs_boost = if cs_th > 0.0 { cs_eff / cs_th } else { 1.0 };

        // Conservative finite-volume Alfvén wave-heating work term matching the exact signed
        // discrete work in solve_spherical_cr_profile (zero in pure diffusion mode and at shell 0).
        // Carry right-face fluxes into the next shell's left-face fluxes so each interior face is computed once.
        let gamma_alfven = match mode {
            CrTransportMode::Diffusion => 0.0,
            CrTransportMode::Streaming | CrTransportMode::Combined => {
                let area_right_1e5 = FOUR_PI_1E5 * r_face_right * r_face_right;
                let v_tot_right = if i + 1 == n_shells {
                    v_active[i].max(0.0)
                } else {
                    0.5 * (v_active[i].max(0.0) + v_active[i + 1].max(0.0))
                };
                let f_tot_right = area_right_1e5 * v_tot_right;

                let v_stream_right = if i + 1 == n_shells {
                    v_stream_rad[i].max(0.0)
                } else {
                    0.5 * (v_stream_rad[i].max(0.0) + v_stream_rad[i + 1].max(0.0))
                };
                let f_stream_right = area_right_1e5 * v_stream_right;

                let ga = if i == 0 {
                    0.0
                } else {
                    let w_shell = if f_tot_right >= f_tot_left {
                        (GAMMA_CR - 1.0) * f_stream_left * (e_active[i - 1] - e_active[i])
                    } else {
                        (GAMMA_CR - 1.0)
                            * (f_stream_left * e_active[i - 1] - f_stream_right * e_active[i])
                    };
                    w_shell / vol_i.max(1.0)
                };
                f_tot_left = f_tot_right;
                f_stream_left = f_stream_right;
                ga
            }
        };

        let lam_had = hadronic_loss_rate_cgs(nh, e_cr);
        let lam_coul = coulomb_loss_rate_cgs(ne, e_cr);

        total_had_erg_s += vol_i * lam_had;
        total_coul_erg_s += vol_i * lam_coul;
        total_alfven_erg_s += vol_i * gamma_alfven;

        // Radiative cooling time & NFW free-fall time
        let lam_rad = cooling_function_cgs(tk, bg.metallicity_zsun);
        let q_cool = (ne * nh * lam_rad).max(1.0e-35);
        let t_cool_myr = ((1.5 * p_th) / q_cool) * inv_myr_s;
        let t_ff_myr = nfw_pot.free_fall_time_myr(r);
        let tc_tff_th = (t_cool_myr / t_ff_myr.max(1.0e-3)).clamp(0.05, 5000.0);

        // CR-modified thermal instability ratio (Butsky+20; Kempski & Quataert 2020; Ji+20)
        let pressure_stabilization = 1.0 + GAM_RATIO * ratio;
        let alfven_heat_factor = 1.0 + (gamma_alfven.max(0.0) / q_cool).min(4.0);
        let tc_tff_cr = (tc_tff_th * pressure_stabilization * alfven_heat_factor).clamp(0.05, 1.0e4);

        if r >= 5.0 && r <= bg.r200c_kpc {
            if tc_tff_th < min_tcool_tff_th {
                min_tcool_tff_th = tc_tff_th;
            }
            if tc_tff_cr < min_tcool_tff_cr {
                min_tcool_tff_cr = tc_tff_cr;
            }
        }
        if ratio > peak_ratio {
            peak_ratio = ratio;
            r_peak_ratio = r;
        }

        // Cooling & transport timescales [Myr]
        let tau_had_myr = inv_myr_s / (LAMBDA_HAD_COEFF * nh).max(1.0e-30);
        let tau_coul_myr = inv_myr_s / (LAMBDA_COUL_COEFF * ne).max(1.0e-30);
        let tau_diff_myr = (r_cm_i * r_cm_i) * inv_2kappa_myr;
        let tau_stream_myr = (r_cm_i / (va.max(0.5) * 1.0e5)) * inv_myr_s;
        let tau_adv_myr = if v_adv > 0.1 {
            (r_cm_i / (v_adv * 1.0e5)) * inv_myr_s
        } else {
            1.0e6
        };

        shells.push(CrRadialShell {
            r_kpc: r,
            r_over_rvir: r * inv_r200,
            nh_cm3: nh,
            ne_cm3: ne,
            temp_k: tk,
            b_ug: b,
            v_alfven_kms: va,
            v_adv_kms: v_adv,
            e_cr_cgs: e_cr,
            p_cr_cgs: p_cr,
            p_th_cgs: p_th,
            p_b_cgs: p_b,
            p_cr_over_p_th: ratio,
            f_nonthermal: f_nth,
            p_cr_diffusion_cgs: p_cr_diff,
            p_cr_streaming_cgs: p_cr_stream,
            p_cr_combined_cgs: p_cr_comb,
            ratio_diffusion: p_cr_diff * inv_p_th,
            ratio_streaming: p_cr_stream * inv_p_th,
            ratio_combined: p_cr_comb * inv_p_th,
            cs_th_kms: cs_th,
            cs_eff_kms: cs_eff,
            cs_boost_factor: cs_boost,
            t_cool_myr,
            t_ff_myr,
            tcool_over_tff_th: tc_tff_th,
            tcool_over_tff_cr: tc_tff_cr,
            lambda_had_cgs: lam_had,
            lambda_coul_cgs: lam_coul,
            gamma_alfven_cgs: gamma_alfven,
            tau_had_myr,
            tau_coul_myr,
            tau_diff_myr,
            tau_stream_myr,
            tau_adv_myr,
        });

        r_cm_i = r_cm_next;
        r_face_left = r_face_right;
        r_face_left_3 = r_face_right_3;
    }
    let _ = r_face_left;

    let halo_had_frac = if e_dot_cr > 0.0 {
        (total_had_erg_s / e_dot_cr).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let cal_req = GammaCalorimetryRequest {
        preset: Some(preset_spec.id.clone()),
        sfr_msun_yr: Some(bg.sfr_msun_yr),
        sigma_gas_msun_pc2: Some(bg.sigma_gas_msun_pc2),
        log10_kappa_par: Some(log10_kappa_par),
        epsilon_cr: Some(epsilon_cr),
        b0_ug: Some(bg.b0_ug),
        v_adv0_kms: Some(bg.v_adv0_kms),
        anisotropy_factor: Some(anisotropy),
        transport_mode: Some(mode),
    };
    let mut calorimetry = compute_gamma_calorimetry(&cal_req, Some(halo_had_frac));
    calorimetry.source_label = bg.source_label.clone();

    let (ion_profile, ion_summaries) =
        compute_ion_phase_shifts(&shells, bg.r200c_kpc, bg.metallicity_zsun);

    let find_shell_near = |target_kpc: f64| -> &CrRadialShell {
        shells
            .iter()
            .min_by(|a, b| {
                (a.r_kpc - target_kpc)
                    .abs()
                    .total_cmp(&(b.r_kpc - target_kpc).abs())
            })
            .unwrap()
    };

    let s10 = find_shell_near(10.0);
    let s50 = find_shell_near(50.0);
    let s100 = find_shell_near(100.0);

    let spectrum = compute_cr_energy_spectrum(s10, kappa_eff, mode, epsilon_cr);

    let dominant_support_regime = if epsilon_cr <= 1.0e-6 {
        "Thermal-Only Support".to_string()
    } else if s50.p_cr_over_p_th >= 2.0 {
        "Strongly CR-Dominated CGM".to_string()
    } else if s50.p_cr_over_p_th >= 0.5 {
        "Equipartition Thermal + CR CGM".to_string()
    } else {
        "Thermally Dominated Halo".to_string()
    };

    if !min_tcool_tff_th.is_finite() {
        min_tcool_tff_th = shells[0].tcool_over_tff_th;
    }
    if !min_tcool_tff_cr.is_finite() {
        min_tcool_tff_cr = shells[0].tcool_over_tff_cr;
    }

    let summary = CosmicRaySummary {
        e_dot_cr_erg_s: e_dot_cr,
        kappa_eff_cm2_s: kappa_eff,
        peak_pcr_over_pth: peak_ratio,
        r_peak_ratio_kpc: r_peak_ratio,
        pcr_over_pth_at_10kpc: s10.p_cr_over_p_th,
        pcr_over_pth_at_50kpc: s50.p_cr_over_p_th,
        pcr_over_pth_at_100kpc: s100.p_cr_over_p_th,
        cs_boost_at_50kpc: s50.cs_boost_factor,
        min_tcool_tff_th,
        min_tcool_tff_cr,
        precipitation_suppressed: min_tcool_tff_th < 10.0 && min_tcool_tff_cr >= 10.0,
        total_hadronic_loss_erg_s: total_had_erg_s,
        total_coulomb_loss_erg_s: total_coul_erg_s,
        total_alfven_heating_erg_s: total_alfven_erg_s,
        l_gamma_erg_s: calorimetry.l_gamma_erg_s,
        l_gamma_cal_erg_s: calorimetry.l_gamma_cal_erg_s,
        f_cal: calorimetry.f_cal,
        dominant_support_regime,
    };

    CosmicRayTransportResult {
        source_id: bg.source_id,
        source_label: bg.source_label,
        transport_mode: mode,
        transport_label: mode.label().to_string(),
        m200c_msun: bg.m200c_msun,
        r200c_kpc: bg.r200c_kpc,
        sfr_msun_yr: bg.sfr_msun_yr,
        sigma_gas_msun_pc2: bg.sigma_gas_msun_pc2,
        log10_kappa_par,
        anisotropy_factor: anisotropy,
        epsilon_cr,
        b0_ug: bg.b0_ug,
        v_adv0_kms: bg.v_adv0_kms,
        summary,
        shells,
        ion_profile,
        ion_summaries,
        spectrum,
        calorimetry,
        provenance: "Guo & Oh (2008); Lacki+11; Ackermann+12; Chan+19; Ji+20; Ajello+20; Kornecki+20; Butsky+20/23; Hopkins+20/21".to_string(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

pub fn builtin_cr_benchmarks() -> CrBenchmarksBundle {
    let default_cal = compute_gamma_calorimetry(
        &GammaCalorimetryRequest {
            preset: Some("fire2_m12i".to_string()),
            sfr_msun_yr: None,
            sigma_gas_msun_pc2: None,
            log10_kappa_par: None,
            epsilon_cr: None,
            b0_ug: None,
            v_adv0_kms: None,
            anisotropy_factor: None,
            transport_mode: None,
        },
        None,
    );
    CrBenchmarksBundle {
        presets: builtin_cr_presets(),
        fermi_galaxies: default_cal.fermi_galaxies,
        sfr_locus: default_cal.sfr_locus,
        provenance: "Fermi-LAT SF Galaxy Catalog (Ackermann+12; Ajello+20; Kornecki+20) + CTA 50h Sensitivity + FIRE-2 / Butsky+20/23 CGM Benchmarks".to_string(),
    }
}

// ---------------------------------------------------------------------------
// Publication CSV & ApJ LaTeX Exporters
// ---------------------------------------------------------------------------

pub fn format_cosmic_rays_csv(res: &CosmicRayTransportResult) -> String {
    let mut out = String::with_capacity(512 + res.shells.len() * 224);
    let _ = writeln!(
        out,
        "# HaloSight Wave 49A Cosmic Ray Transport Profile\n\
         # Source: {} | Mode: {} | SFR: {:.3} Msun/yr | log10(kappa_par): {:.2} | eps_CR: {:.3} | f_cal: {:.4} | L_gamma: {:.3e} erg/s",
        res.source_label,
        res.transport_mode.short_label(),
        res.sfr_msun_yr,
        res.log10_kappa_par,
        res.epsilon_cr,
        res.summary.f_cal,
        res.summary.l_gamma_erg_s,
    );
    out.push_str(
        "r_kpc,r_over_rvir,nh_cm3,ne_cm3,temp_k,b_ug,v_alfven_kms,v_adv_kms,\
         e_cr_cgs,p_cr_cgs,p_th_cgs,p_b_cgs,p_cr_over_p_th,cs_th_kms,cs_eff_kms,\
         tcool_over_tff_th,tcool_over_tff_cr,tau_had_myr,tau_coul_myr,tau_diff_myr,\
         tau_stream_myr,lambda_had_cgs,lambda_coul_cgs,gamma_alfven_cgs\n",
    );
    for s in &res.shells {
        let _ = writeln!(
            out,
            "{:.4},{:.4},{:.4e},{:.4e},{:.3e},{:.4},{:.3},{:.3},\
             {:.4e},{:.4e},{:.4e},{:.4e},{:.4e},{:.3},{:.3},\
             {:.4},{:.4},{:.4e},{:.4e},{:.4e},{:.4e},{:.4e},{:.4e},{:.4e}",
            s.r_kpc,
            s.r_over_rvir,
            s.nh_cm3,
            s.ne_cm3,
            s.temp_k,
            s.b_ug,
            s.v_alfven_kms,
            s.v_adv_kms,
            s.e_cr_cgs,
            s.p_cr_cgs,
            s.p_th_cgs,
            s.p_b_cgs,
            s.p_cr_over_p_th,
            s.cs_th_kms,
            s.cs_eff_kms,
            s.tcool_over_tff_th,
            s.tcool_over_tff_cr,
            s.tau_had_myr,
            s.tau_coul_myr,
            s.tau_diff_myr,
            s.tau_stream_myr,
            s.lambda_had_cgs,
            s.lambda_coul_cgs,
            s.gamma_alfven_cgs,
        );
    }
    out
}

pub fn format_cosmic_rays_apj_latex(res: &CosmicRayTransportResult) -> String {
    let target_radii = [1.0, 5.0, 10.0, 30.0, 100.0, 200.0];
    let mut rows = String::with_capacity(512);
    for &tr in &target_radii {
        if let Some(s) = res.shells.iter().min_by(|a, b| {
            (a.r_kpc - tr)
                .abs()
                .total_cmp(&(b.r_kpc - tr).abs())
        }) {
            let _ = writeln!(
                rows,
                "{:.1} & {:.2} & {:.2e} & {:.2e} & {:.2} & {:.1} & {:.1} & {:.1} & {:.1} \\\\",
                s.r_kpc,
                s.r_over_rvir,
                s.p_th_cgs,
                s.p_cr_cgs,
                s.p_cr_over_p_th,
                s.cs_th_kms,
                s.cs_eff_kms,
                s.tcool_over_tff_th,
                s.tcool_over_tff_cr,
            );
        }
    }

    let safe_label = res.source_label.replace('_', "\\_");
    format!(
        "\\begin{{deluxetable*}}{{ccccccccc}}\n\
         \\tablecaption{{Cosmic Ray Non-Thermal Feedback Profile: {safe_label}}}\n\
         \\tablehead{{\n\
         \\colhead{{$r$}} & \\colhead{{$r/R_{{200c}}$}} & \\colhead{{$P_{{\\rm th}}$}} & \
         \\colhead{{$P_{{\\rm CR}}$}} & \\colhead{{$P_{{\\rm CR}}/P_{{\\rm th}}$}} & \
         \\colhead{{$c_{{s,{{\\rm th}}}}$}} & \\colhead{{$c_{{s,{{\\rm eff}}}}$}} & \
         \\colhead{{$(t_{{\\rm cool}}/t_{{\\rm ff}})_{{\\rm th}}$}} & \
         \\colhead{{$(t_{{\\rm cool}}/t_{{\\rm ff}})_{{\\rm CR}}$}} \\\\\n\
         \\colhead{{(kpc)}} & \\colhead{{}} & \\colhead{{(${{\\rm erg\\,cm}}^{{-3}}$)}} & \
         \\colhead{{(${{\\rm erg\\,cm}}^{{-3}}$)}} & \\colhead{{}} & \
         \\colhead{{(${{\\rm km\\,s}}^{{-1}}$)}} & \\colhead{{(${{\\rm km\\,s}}^{{-1}}$)}} & \
         \\colhead{{}} & \\colhead{{}}\n\
         }}\n\
         \\startdata\n\
         {rows}\
         \\enddata\n\
         \\tablecomments{{Mode: {mode}; ${{\\rm SFR}} = {sfr:.2}\\,M_\\odot\\,{{\\rm yr}}^{{-1}}$; \
         $\\log_{{10}}(\\kappa_\\parallel/{{\\rm cm}}^2\\,{{\\rm s}}^{{-1}}) = {logk:.2}$; \
         $\\epsilon_{{\\rm CR}} = {eps:.2}$; $L_\\gamma(0.1\\text{{--}}100\\,{{\\rm GeV}}) = {lg:.2e}\\,{{\\rm erg\\,s}}^{{-1}}$ \
         ($f_{{\\rm cal}} = {fcal:.3}$). Generated by HaloSight.}}\n\
         \\end{{deluxetable*}}\n",
        mode = res.transport_mode.short_label(),
        sfr = res.sfr_msun_yr,
        logk = res.log10_kappa_par,
        eps = res.epsilon_cr,
        lg = res.summary.l_gamma_erg_s,
        fcal = res.summary.f_cal,
    )
}

// ---------------------------------------------------------------------------
// Comprehensive Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn pure_diffusion_recovers_exact_analytical_1_over_r_within_1_percent() {
        let r_kpc = build_log_radius_grid(64, 0.5, 300.0);
        let zeros = vec![0.0; r_kpc.len()];
        let kappa = 3.0e29_f64;
        let e_dot_cr = sn_cr_injection_erg_s(2.5, 0.10);

        let e_num = solve_spherical_cr_profile(&r_kpc, &zeros, &zeros, &zeros, kappa, e_dot_cr, false);
        assert_eq!(e_num.len(), r_kpc.len());

        let mut max_rel_err = 0.0_f64;
        for (&r, &en) in r_kpc.iter().zip(e_num.iter()) {
            let e_exact = analytical_pure_diffusion_ecr(e_dot_cr, kappa, r);
            let rel_err = (en - e_exact).abs() / e_exact;
            if rel_err > max_rel_err {
                max_rel_err = rel_err;
            }
            assert!(
                rel_err < 0.01,
                "Pure-diffusion error exceeded 1% at r={r:.2} kpc: num={en:.6e}, exact={e_exact:.6e}, rel={rel_err:.4e}"
            );
        }
        assert!(
            max_rel_err < 1.0e-6,
            "Exact spherical finite-volume conductance should achieve <1e-6 rel error, got {max_rel_err:.3e}"
        );
    }

    #[test]
    fn calorimetric_fraction_increases_monotonically_with_sigma_gas() {
        let sigmas = [2.0, 10.0, 50.0, 200.0, 800.0, 3000.0, 12000.0];
        let kappa = 1.0e29;
        let v_esc = 80.0;
        let mut prev = 0.0_f64;
        for &sig in &sigmas {
            let f_cal = disk_calorimetric_fraction(sig, kappa, v_esc, CrTransportMode::Combined);
            assert!(
                f_cal > 0.0 && f_cal <= 1.0,
                "f_cal out of (0, 1] for Sigma_gas={sig}: {f_cal}"
            );
            assert!(
                f_cal > prev,
                "f_cal must increase monotonically with Sigma_gas: prev={prev} >= curr={f_cal} at Sigma={sig}"
            );
            prev = f_cal;
        }
        assert!(prev > 0.70, "ULIRG-like Sigma_gas=12000 should be strongly calorimetric, got {prev}");
    }

    #[test]
    fn hadronic_coulomb_energy_conservation_and_effective_sound_speed_boost() {
        let req = CosmicRayTransportRequest {
            preset: Some("fire2_m12i".to_string()),
            transport_mode: Some(CrTransportMode::Combined),
            log10_kappa_par: Some(29.48),
            epsilon_cr: Some(0.10),
            ..Default::default()
        };
        let res = analyze_cosmic_rays(&req, None);
        assert_eq!(res.shells.len(), DEFAULT_N_SHELLS);

        // Energy conservation: total hadronic + Coulomb + Alfvén losses cannot exceed injected luminosity
        let total_losses = res.summary.total_hadronic_loss_erg_s
            + res.summary.total_coulomb_loss_erg_s
            + res.summary.total_alfven_heating_erg_s;
        assert!(res.summary.total_hadronic_loss_erg_s > 0.0);
        assert!(res.summary.total_coulomb_loss_erg_s > 0.0);
        assert!(res.summary.total_alfven_heating_erg_s > 0.0);
        assert!(
            total_losses <= res.summary.e_dot_cr_erg_s,
            "Total radiative/collisional/wave losses ({total_losses:.3e}) exceeded injected E_dot_CR ({:.3e})",
            res.summary.e_dot_cr_erg_s
        );

        // Effective sound speed strictly exceeds thermal sound speed wherever P_CR > 0
        for s in &res.shells {
            assert!(s.p_cr_cgs > 0.0);
            assert!(
                s.cs_eff_kms > s.cs_th_kms,
                "c_s,eff ({}) must strictly exceed c_s,th ({}) at r={} kpc when P_CR > 0",
                s.cs_eff_kms,
                s.cs_th_kms,
                s.r_kpc
            );
            assert!(s.tcool_over_tff_cr > s.tcool_over_tff_th);
            assert!(s.tau_had_myr.is_finite() && s.tau_had_myr > 0.0);
            assert!(s.tau_coul_myr.is_finite() && s.tau_coul_myr > 0.0);
            assert!(s.tau_diff_myr.is_finite() && s.tau_diff_myr > 0.0);
        }

        // O VI & Mg II covering fractions are boosted in CR-supported halo
        let ovi = res
            .ion_summaries
            .iter()
            .find(|x| x.ion == "OVI")
            .expect("O VI summary missing");
        assert!(
            ovi.delta_fc_inner > 0.05 && ovi.delta_log_n_dex > 0.2,
            "Expected significant O VI boost in FIRE-2 m12i: delta_fc={:.4}, delta_logN={:.4}, peak_ratio={:.3}, ratio_50kpc={:.3}",
            ovi.delta_fc_inner,
            ovi.delta_log_n_dex,
            res.summary.peak_pcr_over_pth,
            res.summary.pcr_over_pth_at_50kpc
        );

        // Thermal-only control has zero P_CR and zero ion shift
        let ctrl = analyze_cosmic_rays(
            &CosmicRayTransportRequest {
                preset: Some("thermal_control".to_string()),
                ..Default::default()
            },
            None,
        );
        assert_eq!(ctrl.summary.peak_pcr_over_pth, 0.0);
        assert_eq!(ctrl.summary.f_cal, 0.0);
        for ion in &ctrl.ion_summaries {
            assert!(ion.delta_fc_inner.abs() < 1.0e-12);
        }
    }

    #[test]
    fn global_energy_conservation_across_all_transport_modes() {
        let f_radial_stream = (1.0 / 3.0_f64).sqrt();
        let cases = [
            (CrTransportMode::Streaming, true),
            (CrTransportMode::Diffusion, true),
            (CrTransportMode::Combined, false),
            (CrTransportMode::Combined, true),
        ];

        for (mode, include_advection) in cases {
            let req = CosmicRayTransportRequest {
                preset: Some("fire2_m12i".to_string()),
                transport_mode: Some(mode),
                include_advection,
                ..Default::default()
            };
            let res = analyze_cosmic_rays(&req, None);
            let n = res.shells.len();
            assert_eq!(n, DEFAULT_N_SHELLS);

            let e_dot_cr = res.summary.e_dot_cr_erg_s;
            let total_losses = res.summary.total_hadronic_loss_erg_s
                + res.summary.total_coulomb_loss_erg_s
                + res.summary.total_alfven_heating_erg_s;

            // Compute outer boundary flux:
            //   F_out = 4*pi*kappa*r_{N-1}*e_{N-1} + gamma_CR * 4*pi*r_face[N]^2 * v_out * e_{N-1}
            let r_cm: Vec<f64> = res.shells.iter().map(|s| s.r_kpc * KPC_CM).collect();
            let ratio_last = (r_cm[n - 1] / r_cm[n - 2]).sqrt();
            let r_face_out = r_cm[n - 1] * ratio_last;
            let s_last = &res.shells[n - 1];

            let (kappa_out, v_out_cm_s) = match mode {
                CrTransportMode::Diffusion => (res.summary.kappa_eff_cm2_s, 0.0),
                CrTransportMode::Streaming => (0.0, s_last.v_alfven_kms * f_radial_stream * 1.0e5),
                CrTransportMode::Combined => (
                    res.summary.kappa_eff_cm2_s,
                    (s_last.v_adv_kms + s_last.v_alfven_kms * f_radial_stream) * 1.0e5,
                ),
            };
            let outer_flux = 4.0 * PI * kappa_out * r_cm[n - 1] * s_last.e_cr_cgs
                + GAMMA_CR * 4.0 * PI * r_face_out * r_face_out * v_out_cm_s * s_last.e_cr_cgs;

            // In Combined mode with advection enabled, account for the exact finite-volume
            // adiabatic work done by the background outflow v_adv across interior faces.
            let mut r_face = vec![0.0_f64; n + 1];
            let ratio0 = (r_cm[1] / r_cm[0]).sqrt();
            r_face[0] = r_cm[0] / ratio0;
            for i in 0..(n - 1) {
                r_face[i + 1] = (r_cm[i] * r_cm[i + 1]).sqrt();
            }
            r_face[n] = r_face_out;
            let mut adv_work_erg_s = 0.0_f64;
            if mode == CrTransportMode::Combined && include_advection {
                for i in 0..(n - 1) {
                    let v_adv_face =
                        0.5 * (res.shells[i].v_adv_kms.max(0.0) + res.shells[i + 1].v_adv_kms.max(0.0))
                            * 1.0e5;
                    let f_adv_face = 4.0 * PI * r_face[i + 1] * r_face[i + 1] * v_adv_face;
                    adv_work_erg_s +=
                        f_adv_face * (res.shells[i].p_cr_cgs - res.shells[i + 1].p_cr_cgs);
                }
            }

            let loss_ratio = total_losses / e_dot_cr;
            let full_balance_ratio = (total_losses + adv_work_erg_s + outer_flux) / e_dot_cr;

            assert!(
                total_losses <= e_dot_cr,
                "[{mode:?}, adv={include_advection}] total_losses ({total_losses:.4e}) exceeded e_dot_cr ({e_dot_cr:.4e}); ratio={loss_ratio:.6}"
            );
            assert!(
                (full_balance_ratio - 1.0).abs() < 1.0e-10,
                "[{mode:?}, adv={include_advection}] global energy balance ratio = {full_balance_ratio:.12} deviated from 1.0"
            );
            if mode != CrTransportMode::Combined || !include_advection {
                let balance_ratio = (total_losses + outer_flux) / e_dot_cr;
                assert!(
                    (balance_ratio - 1.0).abs() < 1.0e-10,
                    "[{mode:?}, adv={include_advection}] (total_losses + outer_flux) / e_dot_cr = {balance_ratio:.12} deviated from 1.0"
                );
            }
        }
    }

    #[test]
    fn non_monotonic_alfven_speed_drop_preserves_positivity_and_energy_conservation() {
        // Part A: Direct solve_spherical_cr_profile test with a >10x drop in v_tot(r) at mid-halo
        // (100 km/s -> 8 km/s, a 12.5x drop across a dense cold CGM shell) in both pure Streaming
        // (kappa = 0) and Combined (kappa > 0) regimes with low cooling.
        let n = DEFAULT_N_SHELLS;
        let r_min = 0.5_f64;
        let r_max = 300.0_f64;
        let r_kpc: Vec<f64> = (0..n)
            .map(|i| r_min * (r_max / r_min).powf(i as f64 / (n - 1) as f64))
            .collect();
        let nh_cm3: Vec<f64> = (0..n)
            .map(|i| if (28..=36).contains(&i) { 1.0e-2 } else { 1.0e-4 })
            .collect();
        let ne_cm3: Vec<f64> = nh_cm3.iter().map(|&nh| nh * XE_FULLY_IONIZED).collect();
        let v_tot_kms: Vec<f64> = (0..n)
            .map(|i| if (28..=36).contains(&i) { 8.0 } else { 100.0 })
            .collect();
        let e_dot_cr = 1.0e41_f64;

        let r_cm: Vec<f64> = r_kpc.iter().map(|&r| r * KPC_CM).collect();
        let mut r_face = vec![0.0_f64; n + 1];
        let ratio0 = (r_cm[1] / r_cm[0]).sqrt();
        r_face[0] = r_cm[0] / ratio0;
        for i in 0..(n - 1) {
            r_face[i + 1] = (r_cm[i] * r_cm[i + 1]).sqrt();
        }
        let ratio_last = (r_cm[n - 1] / r_cm[n - 2]).sqrt();
        r_face[n] = r_cm[n - 1] * ratio_last;

        for kappa in [0.0_f64, 1.0e29_f64] {
            let e_cr = solve_spherical_cr_profile(
                &r_kpc, &nh_cm3, &ne_cm3, &v_tot_kms, kappa, e_dot_cr, true,
            );
            assert_eq!(e_cr.len(), n);
            assert!(
                e_cr[0].is_finite() && e_cr[0] > 0.0,
                "[kappa={kappa:.1e}] inner shell e_cr[0] = {} must be finite positive",
                e_cr[0]
            );
            for (i, &val) in e_cr.iter().enumerate() {
                assert!(
                    val.is_finite() && val >= 0.0 && val < 1.0e6 * e_cr[0],
                    "[kappa={kappa:.1e}] shell {i} e_cr = {val:.4e} blew up or went negative (e_cr[0] = {:.4e})",
                    e_cr[0]
                );
            }

            let mut total_cool = 0.0_f64;
            let mut total_work = 0.0_f64;
            for i in 0..n {
                let vol_i = (4.0 * PI / 3.0) * (r_face[i + 1].powi(3) - r_face[i].powi(3));
                total_cool += vol_i
                    * (hadronic_loss_rate_cgs(nh_cm3[i], e_cr[i])
                        + coulomb_loss_rate_cgs(ne_cm3[i], e_cr[i]));
                if i > 0 {
                    let v_left = 0.5 * (v_tot_kms[i - 1] + v_tot_kms[i]) * 1.0e5;
                    let f_left = 4.0 * PI * r_face[i] * r_face[i] * v_left;
                    let v_right = if i + 1 == n {
                        v_tot_kms[i] * 1.0e5
                    } else {
                        0.5 * (v_tot_kms[i] + v_tot_kms[i + 1]) * 1.0e5
                    };
                    let f_right = 4.0 * PI * r_face[i + 1] * r_face[i + 1] * v_right;
                    total_work += if f_right >= f_left {
                        (GAMMA_CR - 1.0) * f_left * (e_cr[i - 1] - e_cr[i])
                    } else {
                        (GAMMA_CR - 1.0) * (f_left * e_cr[i - 1] - f_right * e_cr[i])
                    };
                }
            }
            let outer_flux = 4.0 * PI * kappa * r_cm[n - 1] * e_cr[n - 1]
                + GAMMA_CR * 4.0 * PI * r_face[n] * r_face[n] * (v_tot_kms[n - 1] * 1.0e5) * e_cr[n - 1];
            let balance_ratio = (total_cool + total_work + outer_flux) / e_dot_cr;
            assert!(
                (balance_ratio - 1.0).abs() < 1.0e-10,
                "[kappa={kappa:.1e}] direct solver energy balance ratio = {balance_ratio:.12} deviated from 1.0"
            );
        }

        // Part B: End-to-end analyze_cosmic_rays on an active snapshot with a dense cold mid-halo
        // CGM shell producing a >10x drop in v_A(r), testing Streaming and Combined modes.
        let mut snap = GasSnapshot::generate_synthetic_cgm(2_048, 468);
        let n_part = snap.len();
        snap.bx_ug = vec![2.0_f32; n_part];
        snap.by_ug = vec![0.0_f32; n_part];
        snap.bz_ug = vec![0.0_f32; n_part];
        let [cx, cy, cz] = snap.effective_center_kpc();
        for i in 0..n_part {
            let dx = snap.x_kpc[i] as f64 - cx;
            let dy = snap.y_kpc[i] as f64 - cy;
            let dz = snap.z_kpc[i] as f64 - cz;
            let r = (dx * dx + dy * dy + dz * dz).sqrt();
            if (30.0..=55.0).contains(&r) {
                snap.nh_cm3[i] = 2.0e-1_f32;
                snap.temp_k[i] = 1.0e4_f32;
                snap.bx_ug[i] = 0.5_f32;
            } else {
                snap.nh_cm3[i] = 2.0e-4_f32;
                snap.temp_k[i] = 1.5e6_f32;
                snap.bx_ug[i] = 2.5_f32;
            }
        }

        let f_radial_stream = (1.0 / 3.0_f64).sqrt();
        for (mode, include_advection) in [
            (CrTransportMode::Streaming, false),
            (CrTransportMode::Combined, false),
            (CrTransportMode::Combined, true),
        ] {
            let req = CosmicRayTransportRequest {
                preset: Some("active".to_string()),
                transport_mode: Some(mode),
                include_advection,
                include_cooling: true,
                ..Default::default()
            };
            let res = analyze_cosmic_rays(&req, Some((&snap, "cold-shell-test")));
            let ns = res.shells.len();
            assert!(ns >= 16);

            // Confirm the active snapshot actually produced a >10x drop in v_A across adjacent/mid-halo shells
            let mut max_va_before_drop = 0.0_f64;
            let mut max_drop_factor = 1.0_f64;
            for s in &res.shells {
                if s.v_alfven_kms > max_va_before_drop {
                    max_va_before_drop = s.v_alfven_kms;
                }
                if s.v_alfven_kms > 0.0 {
                    max_drop_factor = max_drop_factor.max(max_va_before_drop / s.v_alfven_kms);
                }
            }
            assert!(
                max_drop_factor > 10.0,
                "expected >10x drop in v_A across cold mid-halo shell, got {max_drop_factor:.2}x"
            );

            let e0 = res.shells[0].e_cr_cgs;
            assert!(e0.is_finite() && e0 > 0.0);
            for (i, s) in res.shells.iter().enumerate() {
                assert!(
                    s.e_cr_cgs.is_finite() && s.e_cr_cgs >= 0.0 && s.e_cr_cgs < 1.0e6 * e0,
                    "[{mode:?}, adv={include_advection}] shell {i} e_cr_cgs = {:.4e} blew up or went negative (e0 = {e0:.4e})",
                    s.e_cr_cgs
                );
            }

            let e_dot_cr = res.summary.e_dot_cr_erg_s;
            let total_losses = res.summary.total_hadronic_loss_erg_s
                + res.summary.total_coulomb_loss_erg_s
                + res.summary.total_alfven_heating_erg_s;

            let r_cm_s: Vec<f64> = res.shells.iter().map(|s| s.r_kpc * KPC_CM).collect();
            let mut r_face_s = vec![0.0_f64; ns + 1];
            let r0 = (r_cm_s[1] / r_cm_s[0]).sqrt();
            r_face_s[0] = r_cm_s[0] / r0;
            for i in 0..(ns - 1) {
                r_face_s[i + 1] = (r_cm_s[i] * r_cm_s[i + 1]).sqrt();
            }
            let r_last = (r_cm_s[ns - 1] / r_cm_s[ns - 2]).sqrt();
            r_face_s[ns] = r_cm_s[ns - 1] * r_last;

            let s_last = &res.shells[ns - 1];
            let (kappa_out, v_out_cm_s) = match mode {
                CrTransportMode::Diffusion => (res.summary.kappa_eff_cm2_s, 0.0),
                CrTransportMode::Streaming => (0.0, s_last.v_alfven_kms * f_radial_stream * 1.0e5),
                CrTransportMode::Combined => (
                    res.summary.kappa_eff_cm2_s,
                    (s_last.v_adv_kms + s_last.v_alfven_kms * f_radial_stream) * 1.0e5,
                ),
            };
            let outer_flux = 4.0 * PI * kappa_out * r_cm_s[ns - 1] * s_last.e_cr_cgs
                + GAMMA_CR * 4.0 * PI * r_face_s[ns] * r_face_s[ns] * v_out_cm_s * s_last.e_cr_cgs;

            let mut adv_work_erg_s = 0.0_f64;
            if mode == CrTransportMode::Combined && include_advection {
                for i in 1..ns {
                    let v_tot_prev =
                        res.shells[i - 1].v_adv_kms.max(0.0) + res.shells[i - 1].v_alfven_kms.max(0.0) * f_radial_stream;
                    let v_tot_curr =
                        res.shells[i].v_adv_kms.max(0.0) + res.shells[i].v_alfven_kms.max(0.0) * f_radial_stream;
                    let v_tot_left = 0.5 * (v_tot_prev + v_tot_curr) * 1.0e5;
                    let f_tot_left = 4.0 * PI * r_face_s[i] * r_face_s[i] * v_tot_left;

                    let v_tot_right = if i + 1 == ns {
                        v_tot_curr * 1.0e5
                    } else {
                        let v_tot_next = res.shells[i + 1].v_adv_kms.max(0.0)
                            + res.shells[i + 1].v_alfven_kms.max(0.0) * f_radial_stream;
                        0.5 * (v_tot_curr + v_tot_next) * 1.0e5
                    };
                    let f_tot_right = 4.0 * PI * r_face_s[i + 1] * r_face_s[i + 1] * v_tot_right;

                    let v_adv_left =
                        0.5 * (res.shells[i - 1].v_adv_kms.max(0.0) + res.shells[i].v_adv_kms.max(0.0)) * 1.0e5;
                    let f_adv_left = 4.0 * PI * r_face_s[i] * r_face_s[i] * v_adv_left;
                    let v_adv_right = if i + 1 == ns {
                        res.shells[i].v_adv_kms.max(0.0) * 1.0e5
                    } else {
                        0.5 * (res.shells[i].v_adv_kms.max(0.0) + res.shells[i + 1].v_adv_kms.max(0.0)) * 1.0e5
                    };
                    let f_adv_right = 4.0 * PI * r_face_s[i + 1] * r_face_s[i + 1] * v_adv_right;

                    adv_work_erg_s += if f_tot_right >= f_tot_left {
                        (GAMMA_CR - 1.0) * f_adv_left * (res.shells[i - 1].e_cr_cgs - res.shells[i].e_cr_cgs)
                    } else {
                        (GAMMA_CR - 1.0)
                            * (f_adv_left * res.shells[i - 1].e_cr_cgs - f_adv_right * res.shells[i].e_cr_cgs)
                    };
                }
            }

            let balance_ratio = (total_losses + adv_work_erg_s + outer_flux) / e_dot_cr;
            assert!(
                (balance_ratio - 1.0).abs() < 1.0e-6,
                "[{mode:?}, adv={include_advection}] non-monotonic energy balance ratio = {balance_ratio:.12} deviated from 1.0"
            );
        }
    }

    #[test]
    fn sharp_area_weighted_velocity_drop_and_singular_shell_handling() {
        let n = 32;
        let r_min = 1.0_f64;
        let r_max = 100.0_f64;
        let r_kpc: Vec<f64> = (0..n)
            .map(|i| r_min * (r_max / r_min).powf(i as f64 / (n - 1) as f64))
            .collect();
        let zeros = vec![0.0_f64; n];
        let e_dot_cr = 1.0e41_f64;

        let r_cm: Vec<f64> = r_kpc.iter().map(|&r| r * KPC_CM).collect();
        let mut r_face = vec![0.0_f64; n + 1];
        let ratio0 = (r_cm[1] / r_cm[0]).sqrt();
        r_face[0] = r_cm[0] / ratio0;
        for i in 0..(n - 1) {
            r_face[i + 1] = (r_cm[i] * r_cm[i + 1]).sqrt();
        }
        let ratio_last = (r_cm[n - 1] / r_cm[n - 2]).sqrt();
        r_face[n] = r_cm[n - 1] * ratio_last;

        // Case 1: Pure streaming (kappa = 0, no cooling) with a sharp >100x drop in v_tot(r),
        // causing the area-weighted outward flux f_adv = 4*pi*r^2*v to drop well below the
        // (gamma_CR - 1) / gamma_CR = 0.25 threshold between adjacent faces.
        let v_sharp_drop: Vec<f64> = (0..n)
            .map(|i| if (12..=18).contains(&i) { 1.0 } else { 200.0 })
            .collect();

        let e_cr = solve_spherical_cr_profile(
            &r_kpc,
            &zeros,
            &zeros,
            &v_sharp_drop,
            0.0,
            e_dot_cr,
            false,
        );
        assert_eq!(e_cr.len(), n);
        assert!(e_cr[0].is_finite() && e_cr[0] > 0.0);

        let mut saw_sharp_area_flux_drop = false;
        let mut total_work = 0.0_f64;
        for i in 0..n {
            assert!(
                e_cr[i].is_finite() && e_cr[i] > 0.0 && e_cr[i] < 1.0e6 * e_cr[0],
                "shell {i}: e_cr = {:.4e} must be finite, positive, and bounded (e0 = {:.4e})",
                e_cr[i],
                e_cr[0]
            );

            let f_left = if i == 0 {
                0.0
            } else {
                let v_l = 0.5 * (v_sharp_drop[i - 1] + v_sharp_drop[i]) * 1.0e5;
                4.0 * PI * r_face[i] * r_face[i] * v_l
            };
            let f_right = if i + 1 == n {
                4.0 * PI * r_face[n] * r_face[n] * (v_sharp_drop[i] * 1.0e5)
            } else {
                let v_r = 0.5 * (v_sharp_drop[i] + v_sharp_drop[i + 1]) * 1.0e5;
                4.0 * PI * r_face[i + 1] * r_face[i + 1] * v_r
            };

            if i > 0 && f_right < 0.25 * f_left {
                saw_sharp_area_flux_drop = true;
            }

            // Verify exact unfloored discrete balance in every shell
            let df_exp = (f_right - f_left).max(0.0);
            let diag_i = f_right + (GAMMA_CR - 1.0) * df_exp;
            let lhs_i = diag_i * e_cr[i] - if i > 0 { f_left * e_cr[i - 1] } else { 0.0 };
            let rhs_i = if i == 0 { e_dot_cr } else { 0.0 };
            assert!(
                (lhs_i - rhs_i).abs() / e_dot_cr < 1.0e-12,
                "shell {i}: discrete residual {:.4e} exceeded tolerance",
                (lhs_i - rhs_i).abs() / e_dot_cr
            );

            if i > 0 {
                total_work += if f_right >= f_left {
                    (GAMMA_CR - 1.0) * f_left * (e_cr[i - 1] - e_cr[i])
                } else {
                    (GAMMA_CR - 1.0) * (f_left * e_cr[i - 1] - f_right * e_cr[i])
                };
            }
        }
        assert!(
            saw_sharp_area_flux_drop,
            "test profile must exercise f_adv_right < 0.25 * f_adv_left"
        );

        let outer_flux =
            GAMMA_CR * 4.0 * PI * r_face[n] * r_face[n] * (v_sharp_drop[n - 1] * 1.0e5) * e_cr[n - 1];
        let balance_ratio = (total_work + outer_flux) / e_dot_cr;
        assert!(
            (balance_ratio - 1.0).abs() < 1.0e-12,
            "pure-streaming sharp-drop energy balance ratio = {balance_ratio:.15} deviated from 1.0"
        );

        // Case 2: Singular zero-transport shell (kappa = 0, no cooling, v_tot = 0 across adjacent
        // shells -> diag[i] == 0). Must be rejected cleanly rather than floored to 1e-30.
        let v_stagnant: Vec<f64> = (0..n)
            .map(|i| if (14..=16).contains(&i) { 0.0 } else { 100.0 })
            .collect();
        let e_singular = solve_spherical_cr_profile(
            &r_kpc,
            &zeros,
            &zeros,
            &v_stagnant,
            0.0,
            e_dot_cr,
            false,
        );
        assert_eq!(e_singular.len(), n);
        assert!(
            e_singular.iter().all(|&val| val == 0.0),
            "singular zero-transport shell must be rejected rather than floored to 1e-30; got max = {:.4e}",
            e_singular.iter().copied().fold(0.0_f64, f64::max)
        );
    }

    #[test]
    fn csv_and_latex_exporters_produce_valid_outputs() {
        let res = analyze_cosmic_rays(&CosmicRayTransportRequest::default(), None);
        let csv = format_cosmic_rays_csv(&res);
        assert!(csv.contains("r_kpc,r_over_rvir,nh_cm3"));
        assert!(csv.lines().count() >= DEFAULT_N_SHELLS + 3);

        let tex = format_cosmic_rays_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("\\end{deluxetable*}"));
        assert!(tex.contains("P_{\\rm CR}/P_{\\rm th}"));
    }

    #[test]
    fn nan_optional_request_fields_do_not_panic_or_poison_outputs() {
        let req = CosmicRayTransportRequest {
            r_min_kpc: Some(f64::NAN),
            r_max_kpc: Some(f64::NAN),
            log10_kappa_par: Some(f64::NAN),
            anisotropy_factor: Some(f64::NAN),
            epsilon_cr: Some(f64::NAN),
            b0_ug: Some(f64::NAN),
            v_adv0_kms: Some(f64::NAN),
            sfr_msun_yr: Some(f64::NAN),
            sigma_gas_msun_pc2: Some(f64::NAN),
            ..Default::default()
        };
        let res = analyze_cosmic_rays(&req, None);
        assert!(!res.shells.is_empty());
        assert!(res
            .shells
            .iter()
            .all(|p| p.r_kpc.is_finite() && p.e_cr_cgs.is_finite()));

        let gamma_req = GammaCalorimetryRequest {
            preset: None,
            sfr_msun_yr: Some(f64::NAN),
            sigma_gas_msun_pc2: Some(f64::NAN),
            log10_kappa_par: Some(f64::NAN),
            anisotropy_factor: Some(f64::NAN),
            epsilon_cr: Some(f64::NAN),
            b0_ug: Some(f64::NAN),
            v_adv0_kms: Some(f64::NAN),
            transport_mode: None,
        };
        let gamma = compute_gamma_calorimetry(&gamma_req, Some(f64::NAN));
        assert!(gamma.f_cal.is_finite() && gamma.l_gamma_erg_s.is_finite());
    }

    #[test]
    fn wave92b_cosmic_rays_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. Fused Thomas solver exact pure-diffusion analytical parity (< 1e-12)
        let r_kpc = build_log_radius_grid(64, 0.5, 300.0);
        let zeros = vec![0.0_f64; 64];
        let kappa = 3.0e28_f64;
        let e_dot = 1.0e41_f64;
        let e_num = solve_spherical_cr_profile(&r_kpc, &zeros, &zeros, &zeros, kappa, e_dot, false);
        for (&r, &e_val) in r_kpc.iter().zip(e_num.iter()) {
            let e_exact = analytical_pure_diffusion_ecr(e_dot, kappa, r);
            assert!(
                rel(e_val, e_exact) <= 1e-12,
                "Pure-diffusion parity drift at r={r}: {}",
                rel(e_val, e_exact)
            );
        }

        // 2. NfwPotentialCache parity vs explicit nfw_enclosed_mass_msun + Hernquist
        let pot = NfwPotentialCache::new(1.2e12, 220.0, 6.0e10);
        for &r in &[1.0, 10.0, 50.0, 200.0] {
            let m_dm = nfw_enclosed_mass_msun(r, 1.2e12, 220.0);
            let a_kpc = (0.015 * 220.0_f64).clamp(1.0, 5.0);
            let m_tot_g = (m_dm + 6.0e10 * (r / (r + a_kpc)).powi(2)).max(1.0e7) * MSUN_G;
            let r_cm = (r * KPC_CM).max(1.0e19);
            let g_cgs = G_CGS * m_tot_g / (r_cm * r_cm);
            let t_ref = ((2.0 * r_cm / g_cgs).sqrt()) / MYR_S;
            assert!(rel(pot.free_fall_time_myr(r), t_ref) <= 1e-12);
            assert!(rel(free_fall_time_myr(r, 1.2e12, 220.0, 6.0e10), t_ref) <= 1e-12);
        }

        // 3. Full pipeline + CSV/LaTeX exporter parity
        let res = analyze_cosmic_rays(&CosmicRayTransportRequest::default(), None);
        assert_eq!(res.spectrum.len(), 48);
        let csv = format_cosmic_rays_csv(&res);
        assert_eq!(csv.lines().count(), 3 + res.shells.len());
        let tex = format_cosmic_rays_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_cosmic_rays_batch66_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);
        for preset in ["fire2_m12i", "m82_starburst"] {
            let req = CosmicRayTransportRequest {
                preset: Some(preset.to_string()),
                ..Default::default()
            };
            let res = analyze_cosmic_rays(&req, None);
            assert!(!res.shells.is_empty());

            // Verify fused sound speeds & timescales against direct scalar helpers to <= 1e-12
            for s in &res.shells {
                let cs_th_ref = thermal_sound_speed_kms(s.p_th_cgs, s.nh_cm3);
                let cs_eff_ref = effective_sound_speed_kms(s.p_th_cgs, s.p_cr_cgs, s.nh_cm3);
                assert!(rel(s.cs_th_kms, cs_th_ref) <= 1.0e-12);
                assert!(rel(s.cs_eff_kms, cs_eff_ref) <= 1.0e-12);
                let tau_had_ref = (1.0 / (LAMBDA_HAD_COEFF * s.nh_cm3).max(1.0e-30)) / MYR_S;
                assert!(rel(s.tau_had_myr, tau_had_ref) <= 1.0e-12);
            }

            // Verify single-pass inner-CGM ion summary parity vs explicit filter/average
            let inner: Vec<&IonRadialShiftBin> =
                res.ion_profile.iter().filter(|b| b.b_over_rvir <= 0.5).collect();
            let inv_n = 1.0 / inner.len() as f64;
            let ref_ovi_cr = inner.iter().map(|b| b.fc_ovi_cr).sum::<f64>() * inv_n;
            let ref_mgii_delta =
                inner.iter().map(|b| b.fc_mgii_cr - b.fc_mgii_th).sum::<f64>() * inv_n;
            assert!(rel(res.ion_summaries[2].fc_inner_cr, ref_ovi_cr) <= 1.0e-12);
            assert!(rel(res.ion_summaries[0].delta_fc_inner, ref_mgii_delta) <= 1.0e-12);

            // Verify multiplicative SFR locus grid & calorimetry parity to <= 1e-12
            let ln_min = 0.02_f64.ln();
            let ln_max = 400.0_f64.ln();
            let n_locus = res.calorimetry.sfr_locus.len();
            assert_eq!(n_locus, 32);
            for (i, pt) in res.calorimetry.sfr_locus.iter().enumerate() {
                let sfr_ref = (ln_min + (i as f64 / (n_locus - 1) as f64) * (ln_max - ln_min)).exp();
                assert!(rel(pt.sfr_msun_yr, sfr_ref) <= 1.0e-12);
                let l_cal_ref = GAMMA_BAND_FRACTION * sn_cr_injection_erg_s(sfr_ref, res.epsilon_cr);
                assert!(rel(pt.l_gamma_cal_erg_s, l_cal_ref) <= 1.0e-12);
            }
        }
    }

    /// A small rate stays the file's, and shells without cells take gas of the file, not of the preset halo.
    #[test]
    fn a_snapshot_is_never_filled_up_from_the_preset() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(2_048, 7);
        let n = snap.len();
        (snap.bx_ug, snap.by_ug, snap.bz_ug) = (vec![3.0; n], vec![0.0; n], vec![0.0; n]);
        snap.nh_cm3 = vec![0.25; n];
        snap.temp_k = vec![2.0e6; n];
        snap.sfr_msun_yr = vec![0.0; n];
        snap.sfr_msun_yr[0] = 5.0e-4;
        let req = CosmicRayTransportRequest { preset: Some("active".to_string()), ..Default::default() };
        let res = analyze_cosmic_rays(&req, Some((&snap, "dwarf")));
        let want = sn_cr_injection_erg_s(5.0e-4, res.epsilon_cr);
        assert!((res.summary.e_dot_cr_erg_s / want - 1.0).abs() < 1.0e-6, "{} {want}", res.summary.e_dot_cr_erg_s);
        assert!(res.source_label.contains("shells have no gas cells"), "{}", res.source_label);
        assert!((res.b0_ug - 3.0).abs() < 1.0e-6, "{}", res.b0_ug);
        assert!(res.shells.iter().all(|s| (s.nh_cm3 - 0.25).abs() < 1.0e-6 && (s.b_ug - 3.0).abs() < 1.0e-6));
        assert!(radii_without_gas(&snap, &req).is_none());
        // the injection and the gamma rays use one rate, whether the file or the request gives it
        for rate in [1.0e-8, 5.0e-4, 5000.0] {
            snap.sfr_msun_yr[0] = rate as f32;
            for sent in [None, Some(rate)] {
                let res = analyze_cosmic_rays(&CosmicRayTransportRequest { sfr_msun_yr: sent, ..req.clone() }, Some((&snap, "dwarf")));
                let e_dot = sn_cr_injection_erg_s(rate, res.epsilon_cr);
                for (got, want) in [
                    (res.summary.e_dot_cr_erg_s, e_dot),
                    (res.summary.l_gamma_cal_erg_s, GAMMA_BAND_FRACTION * e_dot),
                    (res.calorimetry.sfr_msun_yr, rate),
                ] {
                    assert!((got / want - 1.0).abs() < 1.0e-6, "{rate} {sent:?}: {got} {want}");
                }
            }
        }
        // a box of a few pc has no gas at the radii of a halo
        for v in [&mut snap.x_kpc, &mut snap.y_kpc, &mut snap.z_kpc] {
            v.iter_mut().for_each(|x| *x *= 1.0e-6);
        }
        snap.meta.center_kpc = [0.0; 3];
        assert_eq!(radii_without_gas(&snap, &req), Some((DEFAULT_R_MIN_KPC, DEFAULT_R_MAX_KPC)));
    }
}
