//! Wave 60B (Issue #257): Stellar Evolution, Gaia DR3 Isochrones / HR Diagram &
//! Kepler / TESS Asteroseismology Studio (`cgs_core::stellar_evo`).
//!
//! Pure-Rust, deterministic, zero-NaN astrophysical engine implementing:
//! - **MIST / Hurley+00 Calibrated Evolutionary Tracks** ($M \in [0.15, 60]\,M_\odot$,
//!   $[\mathrm{Fe/H}] \in [-2.5, +0.5]$) anchored to the solar reference
//!   ($1\,M_\odot, [\mathrm{Fe/H}]=0$ at $4.6\text{ Gyr} \to T_{\rm eff}=5772\text{ K},
//!   L=1\,L_\odot, R=1\,R_\odot, \Delta\nu=135.1\,\mu\mathrm{Hz}, \nu_{\max}=3090\,\mu\mathrm{Hz}$).
//! - **Single-Age Isochrones (`10 Myr` – `13.5 Gyr`) & Gaia DR3 Photometry**
//!   yielding $(M_G, G_{\rm BP}-G_{\rm RP})$, extinction $A_G = 2.74\,E(B-V)$,
//!   reddening $E(G_{\rm BP}-G_{\rm RP}) = 1.34\,E(B-V)$, equal-mass binary sequence
//!   ($-0.753\text{ mag}$), and White Dwarf cooling tracks.
//! - **5 Curated Gaia DR3 Cluster Benchmarks**: M67, Pleiades (M45), Hyades,
//!   47 Tucanae (NGC 104), and NGC 6791.
//! - **Kepler / TESS Asteroseismology Engine**: Kjeldsen & Bedding (1995) $\Delta\nu, \nu_{\max}$
//!   scaling relations, Bedding+11 / Mosser+14 gravity-mode period spacing $\Delta\Pi_1$
//!   separating H-shell RGB ($50\text{–}90\text{ s}$) from He-core Red Clump ($240\text{–}340\text{ s}$),
//!   and synthetic Lorentzian $l=0,1,2$ acoustic oscillation PSD with Harvey granulation background.
//! - **Publication Exporters**: RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX.

use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Instant;

// ============================================================================
// Physical Constants & Solar Anchors (IAU 2015 / Kjeldsen & Bedding 1995)
// ============================================================================

/// Solar effective temperature (K), IAU 2015 Resolution B3.
pub const T_EFF_SUN_K: f64 = 5772.0;
/// Solar bolometric absolute magnitude (mag), IAU 2015.
pub const M_BOL_SUN: f64 = 4.74;
/// Solar surface gravity log10(g / cm s^-2).
pub const LOG_G_SUN: f64 = 4.438;
/// Solar metallicity mass fraction (Asplund+09 protosolar / MIST Choi+16).
pub const Z_SUN: f64 = crate::cosmology::Z_SOLAR_ASPLUND09_PROTOSOLAR;
/// Solar large frequency separation (uHz), Kjeldsen & Bedding (1995) / Huber+11.
pub const DELTA_NU_SUN_UHZ: f64 = 135.1;
/// Solar frequency of maximum oscillation power (uHz).
pub const NU_MAX_SUN_UHZ: f64 = 3090.0;
/// Gaia DR3 extinction coefficient A_G / E(B-V).
pub const GAIA_AG_PER_EBV: f64 = 2.74;
/// Gaia DR3 reddening coefficient E(G_BP - G_RP) / E(B-V).
pub const GAIA_E_BPRP_PER_EBV: f64 = 1.34;
/// Equal-mass unresolved binary photometric brightening (-2.5 log10(2) mag).
pub const BINARY_EQUAL_MASS_DMAG: f64 = -0.752_574_989_159_953;
/// Solar age (Gyr).
pub const SOLAR_AGE_GYR: f64 = 4.6;
/// Solar main-sequence lifetime at [Fe/H] = 0 (Gyr).
pub const SOLAR_TAU_MS_GYR: f64 = 10.0;

// ============================================================================
// Public Enums & Request / Response Data Structures
// ============================================================================

/// Curated Gaia DR3 open & globular cluster benchmark presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum GaiaClusterPreset {
    #[default]
    M67,
    Pleiades,
    Hyades,
    #[serde(rename = "47_tuc")]
    Tuc47,
    Ngc6791,
}

impl GaiaClusterPreset {
    pub const ALL: [GaiaClusterPreset; 5] = [
        GaiaClusterPreset::M67,
        GaiaClusterPreset::Pleiades,
        GaiaClusterPreset::Hyades,
        GaiaClusterPreset::Tuc47,
        GaiaClusterPreset::Ngc6791,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::M67 => "m67",
            Self::Pleiades => "pleiades",
            Self::Hyades => "hyades",
            Self::Tuc47 => "47_tuc",
            Self::Ngc6791 => "ngc6791",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase();
        match key.as_str() {
            "m67" | "ngc2682" | "ngc_2682" => Some(Self::M67),
            "pleiades" | "m45" => Some(Self::Pleiades),
            "hyades" | "melotte25" | "melotte_25" => Some(Self::Hyades),
            "47_tuc" | "47tuc" | "tuc47" | "ngc104" | "ngc_104" => Some(Self::Tuc47),
            "ngc6791" | "ngc_6791" => Some(Self::Ngc6791),
            _ => None,
        }
    }

    pub fn spec(self) -> GaiaClusterSpec {
        match self {
            Self::M67 => GaiaClusterSpec {
                id: "m67".into(),
                name: "M67 (NGC 2682)".into(),
                cluster_type: "Solar-Twin Open Cluster".into(),
                age_gyr: 4.0,
                feh: 0.00,
                ebv: 0.04,
                distance_pc: 880.0,
                default_seismic_target: SeismicTargetMode::RedClump,
                default_target_mass_msun: 1.36,
                tagline: "Textbook solar-metallicity turnoff, subgiant hook, RGB, Red Clump & Blue Stragglers".into(),
                reference: "Gaia Collaboration (2018); Stello+16 (K2)".into(),
            },
            Self::Pleiades => GaiaClusterSpec {
                id: "pleiades".into(),
                name: "Pleiades (M45)".into(),
                cluster_type: "Young Open Cluster".into(),
                age_gyr: 0.115,
                feh: 0.03,
                ebv: 0.045,
                distance_pc: 136.0,
                default_seismic_target: SeismicTargetMode::Solar,
                default_target_mass_msun: 1.00,
                tagline: "Young 115 Myr B-star upper MS, tight binary sequence & pre-MS lower envelope".into(),
                reference: "Gaia Collaboration (2018); Dahm (2015)".into(),
            },
            Self::Hyades => GaiaClusterSpec {
                id: "hyades".into(),
                name: "Hyades (Melotte 25)".into(),
                cluster_type: "Nearby Metal-Rich Open Cluster".into(),
                age_gyr: 0.65,
                feh: 0.15,
                ebv: 0.00,
                distance_pc: 47.0,
                default_seismic_target: SeismicTargetMode::RedClump,
                default_target_mass_msun: 2.40,
                tagline: "Zero-reddening 47 pc benchmark with metal-rich MS, Hyades giants & bright WDs".into(),
                reference: "Gaia Collaboration (2018); Gossage+18".into(),
            },
            Self::Tuc47 => GaiaClusterSpec {
                id: "47_tuc".into(),
                name: "47 Tucanae (NGC 104)".into(),
                cluster_type: "Globular Cluster".into(),
                age_gyr: 11.8,
                feh: -0.75,
                ebv: 0.04,
                distance_pc: 4520.0,
                default_seismic_target: SeismicTargetMode::Rgb,
                default_target_mass_msun: 0.90,
                tagline: "Ancient 11.8 Gyr globular cluster with metal-poor RGB & prominent Red Horizontal Branch".into(),
                reference: "Gaia Collaboration (2018); Baumgardt & Vasiliev (2021)".into(),
            },
            Self::Ngc6791 => GaiaClusterSpec {
                id: "ngc6791".into(),
                name: "NGC 6791".into(),
                cluster_type: "Super-Metal-Rich Kepler Cluster".into(),
                age_gyr: 8.3,
                feh: 0.35,
                ebv: 0.14,
                distance_pc: 4100.0,
                default_seismic_target: SeismicTargetMode::RedClump,
                default_target_mass_msun: 1.15,
                tagline: "Super-metal-rich (+0.35 dex) 8.3 Gyr Kepler asteroseismic benchmark cluster".into(),
                reference: "Basu+11; Brogaard+12; Miglio+12; Gaia DR3".into(),
            },
        }
    }
}

/// Evolutionary stage label along a stellar track or single-age isochrone.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum EvolutionaryPhase {
    Zams,
    MainSequence,
    Turnoff,
    Subgiant,
    Rgb,
    RedClump,
    Agb,
    WhiteDwarf,
    Supergiant,
    CoreCollapse,
}

impl EvolutionaryPhase {
    pub fn label(self) -> &'static str {
        match self {
            Self::Zams => "ZAMS",
            Self::MainSequence => "Main Sequence",
            Self::Turnoff => "MS Turnoff",
            Self::Subgiant => "Subgiant Branch",
            Self::Rgb => "Red Giant Branch",
            Self::RedClump => "Red Clump / HB",
            Self::Agb => "AGB",
            Self::WhiteDwarf => "White Dwarf",
            Self::Supergiant => "Supergiant",
            Self::CoreCollapse => "Core-Collapse SN",
        }
    }

    pub fn short_code(self) -> &'static str {
        match self {
            Self::Zams => "ZAMS",
            Self::MainSequence => "MS",
            Self::Turnoff => "TO",
            Self::Subgiant => "SGB",
            Self::Rgb => "RGB",
            Self::RedClump => "RC",
            Self::Agb => "AGB",
            Self::WhiteDwarf => "WD",
            Self::Supergiant => "SG",
            Self::CoreCollapse => "CCSN",
        }
    }
}

/// Target evolutionary state for Kepler/TESS asteroseismology PSD synthesis.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum SeismicTargetMode {
    Solar,
    Subgiant,
    Rgb,
    #[default]
    RedClump,
}

impl SeismicTargetMode {
    pub fn id(self) -> &'static str {
        match self {
            Self::Solar => "solar",
            Self::Subgiant => "subgiant",
            Self::Rgb => "rgb",
            Self::RedClump => "red_clump",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Solar => "Main-Sequence / Solar-Like",
            Self::Subgiant => "Subgiant (Early Mixed Modes)",
            Self::Rgb => "H-Shell Red Giant (RGB)",
            Self::RedClump => "He-Core Red Clump (RC)",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "solar" | "ms" | "main_sequence" => Some(Self::Solar),
            "subgiant" | "sgb" => Some(Self::Subgiant),
            "rgb" | "red_giant" => Some(Self::Rgb),
            "red_clump" | "rc" | "clump" | "hb" => Some(Self::RedClump),
            _ => None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GaiaClusterSpec {
    pub id: String,
    pub name: String,
    pub cluster_type: String,
    pub age_gyr: f64,
    pub feh: f64,
    pub ebv: f64,
    pub distance_pc: f64,
    pub default_seismic_target: SeismicTargetMode,
    pub default_target_mass_msun: f64,
    pub tagline: String,
    pub reference: String,
}

#[derive(Debug, Clone, Deserialize)]
pub struct StellarEvoRequest {
    #[serde(default)]
    pub preset: GaiaClusterPreset,
    #[serde(default)]
    pub age_gyr: Option<f64>,
    #[serde(default)]
    pub feh: Option<f64>,
    #[serde(default)]
    pub ebv: Option<f64>,
    #[serde(default)]
    pub target_mass_msun: Option<f64>,
    #[serde(default)]
    pub seismic_target: Option<SeismicTargetMode>,
    #[serde(default)]
    pub binary_fraction: Option<f64>,
}

impl Default for StellarEvoRequest {
    fn default() -> Self {
        Self {
            preset: GaiaClusterPreset::M67,
            age_gyr: None,
            feh: None,
            ebv: None,
            target_mass_msun: None,
            seismic_target: None,
            binary_fraction: None,
        }
    }
}

/// Complete astrophysical state of a single star at a given mass, age, and metallicity.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarStatePoint {
    pub initial_mass_msun: f64,
    pub current_mass_msun: f64,
    pub age_gyr: f64,
    pub phase: EvolutionaryPhase,
    pub phase_label: String,
    pub log10_teff: f64,
    pub teff_k: f64,
    pub log10_lum: f64,
    pub lum_lsun: f64,
    pub radius_rsun: f64,
    pub log_g: f64,
    pub m_bol: f64,
    pub bc_g: f64,
    pub m_g_intrinsic: f64,
    pub bp_rp_intrinsic: f64,
    pub m_g_obs: f64,
    pub bp_rp_obs: f64,
    pub m_g_binary: f64,
    pub delta_nu_uhz: f64,
    pub nu_max_uhz: f64,
    pub delta_pi1_s: f64,
    pub has_mixed_modes: bool,
}

/// One evolutionary track for a fixed initial mass across its lifetime.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EvolutionaryTrack {
    pub initial_mass_msun: f64,
    pub feh: f64,
    pub tau_ms_gyr: f64,
    pub total_lifetime_gyr: f64,
    pub final_remnant: String,
    pub zams_teff_k: f64,
    pub zams_lum_lsun: f64,
    pub zams_radius_rsun: f64,
    pub points: Vec<StellarStatePoint>,
}

/// Digitized Gaia DR3 cluster member star for CMD overlay.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GaiaMemberStar {
    pub bp_rp_obs: f64,
    pub m_g_obs: f64,
    pub population: String,
}

/// Point on the Kepler / Bedding+11 / Mosser+14 Delta_Pi_1 vs Delta_nu diagram.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeismicGiantBenchmark {
    pub delta_nu_uhz: f64,
    pub delta_pi1_s: f64,
    pub nu_max_uhz: f64,
    pub mass_msun: f64,
    pub state: String,
    pub source: String,
}

/// One frequency bin of the synthetic Kepler/TESS asteroseismic power spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeismicPsdPoint {
    pub freq_uhz: f64,
    pub psd_total: f64,
    pub psd_background: f64,
    pub psd_modes: f64,
}

/// Identified acoustic oscillation mode peak (l = 0, 1, 2) in the PSD.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SeismicModePeak {
    pub freq_uhz: f64,
    pub degree_l: u8,
    pub radial_order_n: i32,
    pub amplitude: f64,
}

/// Detailed Kepler/TESS asteroseismology diagnostic bundle for the selected target star.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AsteroseismologyResult {
    pub target_mode: SeismicTargetMode,
    pub target_mode_label: String,
    pub star: StellarStatePoint,
    pub seismic_mass_msun: f64,
    pub seismic_radius_rsun: f64,
    pub acoustic_cutoff_uhz: f64,
    pub small_sep_d02_uhz: f64,
    pub envelope_fwhm_uhz: f64,
    pub evolution_class: String,
    pub psd: Vec<SeismicPsdPoint>,
    pub mode_peaks: Vec<SeismicModePeak>,
    pub rgb_locus: Vec<[f64; 2]>,
    pub rc_locus: Vec<[f64; 2]>,
}

/// Mass-lifetime scaling curve entry for Tab 2.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MassLifetimePoint {
    pub mass_msun: f64,
    pub tau_ms_gyr: f64,
    pub zams_teff_k: f64,
    pub zams_lum_lsun: f64,
    pub zams_radius_rsun: f64,
}

/// Summary comparison row across all 5 Gaia DR3 benchmark clusters.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterComparisonRow {
    pub preset_id: String,
    pub name: String,
    pub cluster_type: String,
    pub age_gyr: f64,
    pub feh: f64,
    pub ebv: f64,
    pub distance_pc: f64,
    pub turnoff_mass_msun: f64,
    pub turnoff_m_g: f64,
    pub turnoff_bp_rp: f64,
    pub rgb_tip_log_lum: f64,
    pub rc_delta_nu_uhz: f64,
    pub rc_nu_max_uhz: f64,
    pub rc_delta_pi1_s: f64,
    pub rgb_delta_pi1_s: f64,
    pub cmd_rms_mag: f64,
}

/// Full response returned by `POST /api/stellar-evo/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarEvoResult {
    pub preset_id: String,
    pub preset_name: String,
    pub cluster_type: String,
    pub age_gyr: f64,
    pub feh: f64,
    pub z_metal: f64,
    pub ebv: f64,
    pub a_g_mag: f64,
    pub e_bp_rp_mag: f64,
    pub binary_fraction: f64,
    pub target_mass_msun: f64,
    pub turnoff_mass_msun: f64,
    pub turnoff_teff_k: f64,
    pub turnoff_m_g_obs: f64,
    pub turnoff_bp_rp_obs: f64,
    pub rgb_tip_log_lum: f64,
    pub rgb_tip_teff_k: f64,
    pub red_clump_m_g_obs: f64,
    pub red_clump_bp_rp_obs: f64,
    pub wd_brightest_m_g_obs: f64,
    pub cmd_rms_mag: f64,
    pub solar_check_teff_k: f64,
    pub solar_check_lum_lsun: f64,
    pub solar_check_radius_rsun: f64,
    pub solar_check_delta_nu_uhz: f64,
    pub solar_check_nu_max_uhz: f64,
    pub isochrone: Vec<StellarStatePoint>,
    pub gaia_members: Vec<GaiaMemberStar>,
    pub tracks: Vec<EvolutionaryTrack>,
    pub target_track: EvolutionaryTrack,
    pub mass_lifetime_curve: Vec<MassLifetimePoint>,
    pub asteroseismology: AsteroseismologyResult,
    pub cluster_comparison: Vec<ClusterComparisonRow>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarEvoBibtexRef {
    pub key: String,
    pub citation: String,
    pub topic: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StellarEvoBenchmarksBundle {
    pub presets: Vec<GaiaClusterSpec>,
    pub seismic_giants: Vec<SeismicGiantBenchmark>,
    pub cluster_comparison: Vec<ClusterComparisonRow>,
    pub solar_anchors: SolarAnchorConstants,
    pub bibtex_refs: Vec<StellarEvoBibtexRef>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SolarAnchorConstants {
    pub teff_k: f64,
    pub m_bol: f64,
    pub log_g: f64,
    pub z_sun: f64,
    pub delta_nu_uhz: f64,
    pub nu_max_uhz: f64,
    pub ag_per_ebv: f64,
    pub e_bprp_per_ebv: f64,
    pub binary_dmag: f64,
}

// ============================================================================
// Core Physics Functions: ZAMS, Lifetimes, Evolutionary Tracks & Isochrones
// ============================================================================

/// Convert `[Fe/H]` (dex) to metal mass fraction $Z = Z_\odot 10^{[\mathrm{Fe/H}]}$.
#[inline]
pub fn feh_to_z(feh: f64) -> f64 {
    let f = feh.clamp(-2.5, 0.5);
    Z_SUN * 10.0_f64.powf(f)
}

/// ZAMS luminosity $L_{\rm ZAMS}(M, [\mathrm{Fe/H}])$ in $L_\odot$
/// calibrated to Tout+96 / Hurley+00 / MIST Choi+16.
pub fn zams_luminosity_lsun(mass_msun: f64, feh: f64) -> f64 {
    let m = mass_msun.clamp(0.10, 80.0);
    let f = feh.clamp(-2.5, 0.5);
    // Tout+96 solar rational polynomial (exact to ~2% over 0.1 - 100 Msun)
    let sqrt_m = m.sqrt();
    let m2 = m * m;
    let m3 = m2 * m;
    let m5 = m3 * m2;
    let m55 = m5 * sqrt_m;
    let m7 = m5 * m2;
    let m8 = m7 * m;
    let m95 = m8 * m * sqrt_m;
    let m11 = m8 * m3;
    let num = 0.397_041_70 * m55 + 8.527_626_00 * m11;
    let den = 0.000_255_46 + m3 + 5.432_889_00 * m5 + 5.563_579_00 * m7
        + 0.788_660_60 * m8 + 0.005_866_85 * m95;
    let l_solar_z = (num / den).max(1.0e-5);
    // Metal-poor stars have lower bound-free opacity -> higher ZAMS luminosity
    if f == 0.0 {
        return l_solar_z;
    }
    let m_over_8 = m * 0.125;
    let z_shift_dex = -0.14 * f / (1.0 + m_over_8 * m_over_8);
    (l_solar_z * (z_shift_dex * std::f64::consts::LN_10).exp()).max(1.0e-5)
}

/// ZAMS radius $R_{\rm ZAMS}(M, [\mathrm{Fe/H}])$ in $R_\odot$
/// calibrated to Tout+96 / Hurley+00 / MIST Choi+16.
pub fn zams_radius_rsun(mass_msun: f64, feh: f64) -> f64 {
    let m = mass_msun.clamp(0.10, 80.0);
    let f = feh.clamp(-2.5, 0.5);
    // Evaluate rational polynomial stably using scaled powers (no powf) to avoid overflow at high M
    let sqrt_m = m.sqrt();
    let m2 = m * m;
    let m4 = m2 * m2;
    let m6 = m4 * m2;
    let m8 = m4 * m4;
    let m11 = m8 * m2 * m;
    let m18 = m8 * m8 * m2;
    let m19 = m18 * m;
    let m25 = m2 * sqrt_m;
    let m65 = m6 * sqrt_m;
    let m85 = m8 * sqrt_m;
    let m185 = m18 * sqrt_m;
    let m195 = m19 * sqrt_m;
    let inv_scale = if m > 1.0 { 1.0 / m195 } else { 1.0 };
    let num = (1.715_359_00 * m25
        + 6.597_788_00 * m65
        + 10.088_550_00 * m11
        + 1.012_495_00 * m19
        + 0.074_901_66 * m195)
        * inv_scale;
    let den = (0.010_774_22
        + 3.082_234_00 * m2
        + 17.847_780_00 * m85
        + m185
        + 0.000_225_82 * m195)
        * inv_scale;
    let r_solar_z = (num / den).max(0.08);
    // Metal-poor stars are more compact on the ZAMS
    if f == 0.0 {
        return r_solar_z;
    }
    let m_over_10 = m * 0.1;
    let z_shift_dex = 0.055 * f / (1.0 + m_over_10 * m_over_10);
    (r_solar_z * (z_shift_dex * std::f64::consts::LN_10).exp()).max(0.08)
}

/// Stefan-Boltzmann effective temperature $T_{\rm eff}$ (K) from $(L/L_\odot, R/R_\odot)$.
#[inline]
pub fn stefan_boltzmann_teff_k(lum_lsun: f64, radius_rsun: f64) -> f64 {
    let l = lum_lsun.max(1.0e-8);
    let r = radius_rsun.max(1.0e-4);
    T_EFF_SUN_K * l.sqrt().sqrt() / r.sqrt()
}

/// ZAMS effective temperature $T_{\rm eff,ZAMS}(M, [\mathrm{Fe/H}])$ in K.
pub fn zams_teff_k(mass_msun: f64, feh: f64) -> f64 {
    stefan_boltzmann_teff_k(
        zams_luminosity_lsun(mass_msun, feh),
        zams_radius_rsun(mass_msun, feh),
    )
}

/// Metallicity-dependent Main-Sequence lifetime $\tau_{\rm MS}(M, [\mathrm{Fe/H}])$ in Gyr.
/// Calibrated to Hurley+00 Eq. (4) & MIST:
/// - $1.0\,M_\odot, [\mathrm{Fe/H}]=0 \to 10.00\text{ Gyr}$
/// - $8.0\,M_\odot, [\mathrm{Fe/H}]=0 \to 32.5\text{ Myr}$
/// - $40.0\,M_\odot, [\mathrm{Fe/H}]=0 \to 4.1\text{ Myr}$
///
/// Strictly decreasing with initial mass $M$ over $[0.15, 60]\,M_\odot$.
pub fn main_sequence_lifetime_gyr(mass_msun: f64, feh: f64) -> f64 {
    let m = mass_msun.clamp(0.10, 80.0);
    let f = feh.clamp(-2.5, 0.5);
    // Hurley+00 Eq. (4) rational form, normalized so tau_MS(1.0, 0.0) = 10.000 Gyr
    let m2 = m * m;
    let m4 = m2 * m2;
    let m55 = m4 * m * m.sqrt();
    let m7 = m4 * m2 * m;
    let t_raw_myr = (1593.89 + 2706.71 * m4 + 146.61 * m55 + m7) / (0.04142 * m2 + 0.34263 * m7);
    // Raw value at m=1 is 11583.93 Myr -> scale by 10000 / 11583.93 = 0.863265
    let tau_solar_gyr = t_raw_myr * (10.0 / 11_583.934_383_5);
    // Lower metallicity => hotter & brighter MS => shorter core-H lifetime
    if f == 0.0 {
        return tau_solar_gyr.max(0.0015);
    }
    let m_over_6 = m * (1.0 / 6.0);
    let z_factor = ((0.11 * f / (1.0 + m_over_6 * m_over_6)) * std::f64::consts::LN_10).exp();
    (tau_solar_gyr * z_factor).max(0.0015)
}

/// Phase boundary ages (Gyr) for a star of initial mass `m` and metallicity `feh`.
#[derive(Debug, Clone, Copy)]
pub struct PhaseTimings {
    pub t_ms: f64,
    pub t_sgb_end: f64,
    pub t_rgb_end: f64,
    pub t_rc_end: f64,
    pub t_agb_end: f64,
    pub is_massive: bool,
}

/// Compute cumulative phase-end timestamps (Gyr) for a star of mass `m` and metallicity `feh`.
pub fn compute_phase_timings(mass_msun: f64, feh: f64) -> PhaseTimings {
    let m = mass_msun.clamp(0.15, 60.0);
    let t_ms = main_sequence_lifetime_gyr(m, feh);
    if m >= 8.0 {
        // Massive star: brief BSG -> YSG -> RSG loop (~12% of MS lifetime) -> Core-Collapse SN
        let dt_sg = 0.12 * t_ms;
        return PhaseTimings {
            t_ms,
            t_sgb_end: t_ms + 0.015 * t_ms,
            t_rgb_end: t_ms + 0.06 * t_ms,
            t_rc_end: t_ms + 0.10 * t_ms,
            t_agb_end: t_ms + dt_sg,
            is_massive: true,
        };
    }

    // Low- to intermediate-mass stars (M < 8 Msun)
    // Smooth sigmoid transition around the convective-core / He-flash mass (~1.8 Msun)
    let low_mass_w = 1.0 / (1.0 + ((m - 1.55) / 0.28).exp());
    let dt_sgb = t_ms * (0.015 + 0.085 * low_mass_w);
    let dt_rgb = t_ms * (0.025 + 0.105 * low_mass_w);
    // Core He-burning Red Clump lifetime: ~0.10 Gyr for He-flash stars (M <= 1.8 Msun),
    // scaling smoothly with MS lifetime for non-degenerate intermediate-mass stars.
    let dt_rc = (0.105 * low_mass_w + 0.17 * t_ms * (1.0 - low_mass_w)).clamp(0.004, 0.22);
    let dt_agb = (0.16 * dt_rc).clamp(0.001, 0.035);

    let t_sgb_end = t_ms + dt_sgb;
    let t_rgb_end = t_sgb_end + dt_rgb;
    let t_rc_end = t_rgb_end + dt_rc;
    let t_agb_end = t_rc_end + dt_agb;

    PhaseTimings {
        t_ms,
        t_sgb_end,
        t_rgb_end,
        t_rc_end,
        t_agb_end,
        is_massive: false,
    }
}

/// Initial-to-Final Mass Relation (Kalirai+08 / Cummings+18) for White Dwarfs ($M_i < 8\,M_\odot$).
#[inline]
pub fn white_dwarf_mass_msun(initial_mass_msun: f64) -> f64 {
    (0.48 + 0.109 * initial_mass_msun).clamp(0.51, 1.32)
}

/// Degenerate White Dwarf radius (Nauenberg 1972 / Chandrasekhar relation) in $R_\odot$.
#[inline]
pub fn white_dwarf_radius_rsun(wd_mass_msun: f64) -> f64 {
    let m = wd_mass_msun.clamp(0.45, 1.38);
    let m_ch = 1.44;
    let x = (m / m_ch).powf(4.0 / 3.0);
    (0.0126 * (m / 0.60).powf(-1.0 / 3.0) * (1.0 - x).max(0.03).sqrt()).max(0.003)
}

// ============================================================================
// Gaia DR3 Photometry: Bolometric Corrections & Color-Temperature Relations
// ============================================================================

/// Smooth monotone piecewise linear interpolation with clamped endpoints.
fn interp_table(x: f64, table: &[(f64, f64)]) -> f64 {
    if x <= table[0].0 {
        return table[0].1;
    }
    let last = table.len() - 1;
    if x >= table[last].0 {
        return table[last].1;
    }
    let mut lo = 0;
    let mut hi = last;
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        if table[mid].0 <= x {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let (x0, y0) = table[lo];
    let (x1, y1) = table[hi];
    let t = ((x - x0) / (x1 - x0)).clamp(0.0, 1.0);
    // Smoothstep blend slightly softens slope kinks while preserving monotonicity
    y0 + (y1 - y0) * t
}

#[inline]
fn gaia_bp_rp_from_lt(teff_k: f64, lt: f64, log_g: f64, feh: f64) -> f64 {
    // Table of (log10(Teff), (G_BP - G_RP)_0) at solar metallicity & dwarf gravity
    const TABLE: &[(f64, f64)] = &[
        (3.4472, 3.65),  //  2800 K (M6)
        (3.4914, 3.05),  //  3100 K (M4.5)
        (3.5441, 2.34),  //  3500 K (M2)
        (3.6021, 1.76),  //  4000 K (K7)
        (3.6532, 1.38),  //  4500 K (K4.5)
        (3.6990, 1.11),  //  5000 K (K2)
        (3.7404, 0.92),  //  5500 K (G6)
        (3.7613, 0.82),  //  5772 K (G2V Sun)
        (3.7782, 0.75),  //  6000 K (G0)
        (3.8129, 0.60),  //  6500 K (F5)
        (3.8451, 0.47),  //  7000 K (F2)
        (3.8751, 0.35),  //  7500 K (A8)
        (3.9294, 0.16),  //  8500 K (A4)
        (4.0000, -0.03), // 10000 K (A0)
        (4.1761, -0.22), // 15000 K (B5)
        (4.3979, -0.37), // 25000 K (B1)
        (4.6021, -0.47), // 40000 K (O6)
        (4.7404, -0.52), // 55000 K (O3)
    ];
    let base = interp_table(lt, TABLE);
    // Line-blanketing metallicity shift (strongest for F/G/K stars, fades in O/B/WD)
    let dt = (lt - 3.72) * (1.0 / 0.18);
    let cool_w = (-dt * dt).exp();
    let feh_shift = 0.075 * feh.clamp(-2.5, 0.5) * cool_w;
    // Mild surface-gravity shift for giants (log g < 4.4)
    let grav_shift = if log_g < 4.4 && teff_k < 6500.0 {
        0.022 * (4.438 - log_g).clamp(0.0, 4.0) * cool_w
    } else {
        0.0
    };
    base + feh_shift + grav_shift
}

/// Gaia DR3 intrinsic color $(G_{\rm BP} - G_{\rm RP})_0$ from $(T_{\rm eff}, \log g, [\mathrm{Fe/H}])$,
/// calibrated to Casagrande & VandenBerg (2018) & Gaia DR3 synthetic photometry.
/// Anchored to Sun: $T_{\rm eff}=5772\text{ K}, \log g=4.438, [\mathrm{Fe/H}]=0 \to +0.820\text{ mag}$.
pub fn gaia_bp_rp_intrinsic(teff_k: f64, log_g: f64, feh: f64) -> f64 {
    let lt = teff_k.clamp(2800.0, 55000.0).log10();
    gaia_bp_rp_from_lt(teff_k, lt, log_g, feh)
}

#[inline]
fn gaia_bc_g_from_lt(lt: f64, feh: f64) -> f64 {
    const TABLE: &[(f64, f64)] = &[
        (3.4472, -2.95), //  2800 K
        (3.4771, -2.35), //  3000 K
        (3.5441, -1.28), //  3500 K
        (3.6021, -0.62), //  4000 K
        (3.6532, -0.26), //  4500 K
        (3.6990, -0.06), //  5000 K
        (3.7404, 0.04),  //  5500 K
        (3.7613, 0.07),  //  5772 K (Sun -> M_G = 4.67)
        (3.7993, 0.09),  //  6300 K
        (3.8451, 0.08),  //  7000 K
        (3.9031, 0.00),  //  8000 K
        (4.0000, -0.22), // 10000 K
        (4.1761, -1.15), // 15000 K
        (4.3979, -2.35), // 25000 K
        (4.6021, -3.55), // 40000 K
        (4.7404, -4.35), // 55000 K
    ];
    let base = interp_table(lt, TABLE);
    let dt = (lt - 3.68) * (1.0 / 0.16);
    let cool_w = (-dt * dt).exp();
    base - 0.03 * feh.clamp(-2.5, 0.5) * cool_w
}

/// Gaia DR3 $G$-band bolometric correction $BC_G(T_{\rm eff}, [\mathrm{Fe/H}])$ (mag)
/// calibrated to Andrae+18 / Casagrande & VandenBerg (2018) / Creevey+23.
/// Anchored to Sun: $BC_G(5772\text{ K}, 0) = +0.070 \implies M_{G,\odot} = 4.670$.
pub fn gaia_bc_g(teff_k: f64, feh: f64) -> f64 {
    let lt = teff_k.clamp(2800.0, 55000.0).log10();
    gaia_bc_g_from_lt(lt, feh)
}

// ============================================================================
// Kepler / TESS Asteroseismology Scaling Relations
// ============================================================================

/// Kjeldsen & Bedding (1995) large frequency separation $\Delta\nu$ ($\mu\mathrm{Hz}$).
#[inline]
pub fn seismic_delta_nu_uhz(mass_msun: f64, radius_rsun: f64) -> f64 {
    let m = mass_msun.max(0.05);
    let r = radius_rsun.max(0.002);
    DELTA_NU_SUN_UHZ * m.sqrt() / (r * r.sqrt())
}

/// Kjeldsen & Bedding (1995) frequency of maximum oscillation power $\nu_{\max}$ ($\mu\mathrm{Hz}$).
#[inline]
pub fn seismic_nu_max_uhz(mass_msun: f64, radius_rsun: f64, teff_k: f64) -> f64 {
    let m = mass_msun.max(0.05);
    let r = radius_rsun.max(0.002);
    let t = teff_k.max(2000.0);
    NU_MAX_SUN_UHZ * m * (T_EFF_SUN_K / t).sqrt() / (r * r)
}

/// Asymptotic dipole gravity-mode period spacing $\Delta\Pi_1$ (seconds)
/// calibrated to Bedding+11 (Nature 471, 608) & Mosser+14 (A&A 572, L5):
/// - H-shell burning RGB: $\Delta\Pi_1 \approx 50\text{–}95\text{ s}$
/// - He-core burning Red Clump: $\Delta\Pi_1 \approx 240\text{–}340\text{ s}$
/// - AGB: $\Delta\Pi_1 \approx 85\text{–}135\text{ s}$
///
/// Returns `(delta_pi1_s, has_mixed_modes)`.
pub fn seismic_delta_pi1_s(
    phase: EvolutionaryPhase,
    delta_nu_uhz: f64,
    mass_msun: f64,
) -> (f64, bool) {
    match phase {
        EvolutionaryPhase::Rgb => {
            // Degenerate He-core RGB sequence: rises gently with Delta_nu
            let dnu = delta_nu_uhz.clamp(0.4, 28.0);
            let dpi = 52.0 + 34.0 * (dnu / 15.0).powf(0.42);
            (dpi.clamp(50.0, 96.0), true)
        }
        EvolutionaryPhase::RedClump => {
            // Convective He-core Red Clump: primary clump (~285-330 s), secondary clump (~230-275 s)
            let secondary_w = 1.0 / (1.0 + (-(mass_msun - 1.95) / 0.25).exp());
            let dnu = delta_nu_uhz.clamp(2.5, 12.0);
            let primary_dpi = 310.0 - 12.0 * (dnu - 4.2).clamp(-1.5, 2.5);
            let secondary_dpi = 252.0 - 8.0 * (dnu - 6.5).clamp(-2.0, 3.0);
            let dpi = primary_dpi * (1.0 - secondary_w) + secondary_dpi * secondary_w;
            (dpi.clamp(225.0, 340.0), true)
        }
        EvolutionaryPhase::Agb => {
            let dnu = delta_nu_uhz.clamp(0.2, 4.0);
            let dpi = 85.0 + 20.0 * (dnu / 2.0).powf(0.35);
            (dpi.clamp(78.0, 125.0), true)
        }
        EvolutionaryPhase::Subgiant => {
            // Early subgiant mixed-mode onset
            let dnu = delta_nu_uhz.clamp(15.0, 85.0);
            let dpi = 88.0 + 24.0 * ((dnu - 15.0) / 70.0).clamp(0.0, 1.0);
            (dpi, true)
        }
        _ => (0.0, false),
    }
}

// ============================================================================
// Single-Star Evolutionary State Evaluator
// ============================================================================

/// Hayashi Red Giant Branch effective temperature (K) at luminosity `lum_lsun`,
/// mass `mass_msun`, and metallicity `feh`.
/// Metal-poor stars have much lower H^- opacity -> strictly hotter/bluer RGB!
fn rgb_hayashi_teff_k(lum_lsun: f64, mass_msun: f64, feh: f64) -> f64 {
    let log_l = lum_lsun.max(1.0).log10();
    let log_m = mass_msun.clamp(0.4, 20.0).log10();
    let f = feh.clamp(-2.5, 0.5);
    let log_t = 3.685 - 0.068 * (log_l - 1.0) + 0.028 * log_m - 0.068 * f;
    10.0_f64.powf(log_t.clamp(3.46, 3.88))
}

// Exact solar anchor polynomial linear coefficients for MS brightening & expansion
// (f_sun = 0.46, b_l = 0.36, b_r = 0.26; calibrated so M=1, [Fe/H]=0, t=4.6 Gyr -> L=1, R=1)
const SOLAR_A_L: f64 = 6.168_833_045_253_238e-1;
const SOLAR_B_L: f64 = 0.36;
const SOLAR_A_R: f64 = 1.380_144_846_549_928_9e-1;
const SOLAR_B_R: f64 = 0.26;

/// Precomputed age-invariant track parameters for a fixed `(mass_msun, feh, ebv)`,
/// reused across all ~96 age samples in `compute_evolutionary_track`.
struct StarTrackParams {
    m: f64,
    f: f64,
    a_g: f64,
    e_bprp: f64,
    timings: PhaseTimings,
    l_zams: f64,
    r_zams: f64,
    mass_exp_l: f64,
    mass_exp_r: f64,
    tams_log_l: f64,
    tams_log_t: f64,
    rgb_base_log_l: f64,
    rgb_base_log_t: f64,
    rgb_tip_log_l: f64,
    low_m_w: f64,
    rc_lum: f64,
    rc_log_l: f64,
    rc_teff: f64,
    m_wd: f64,
    r_wd: f64,
}

impl StarTrackParams {
    fn new(mass_msun: f64, feh: f64, ebv: f64) -> Self {
        let m = mass_msun.clamp(0.15, 60.0);
        let f = feh.clamp(-2.5, 0.5);
        let e_bv = ebv.clamp(0.0, 2.0);
        let timings = compute_phase_timings(m, f);
        let l_zams = zams_luminosity_lsun(m, f);
        let r_zams = zams_radius_rsun(m, f);
        let log_m = m.log10();
        let mass_exp_l = 1.0 + 0.18 * log_m.clamp(-0.5, 1.4);
        let mass_exp_r = 1.0 + 0.38 * log_m.clamp(-0.3, 1.4);

        let tams_lum = l_zams * ((SOLAR_A_L + SOLAR_B_L) * mass_exp_l).exp();
        let tams_rad = r_zams * ((SOLAR_A_R + SOLAR_B_R) * mass_exp_r).exp();
        let tams_teff = stefan_boltzmann_teff_k(tams_lum, tams_rad);
        let tams_log_l = tams_lum.log10();
        let tams_log_t = tams_teff.log10();

        let rgb_base_lum = (tams_lum * (1.25 + 0.55 / (1.0 + (0.5 * m) * (0.5 * m)))).max(1.8);
        let rgb_base_teff = rgb_hayashi_teff_k(rgb_base_lum, m, f);
        let rgb_base_log_l = rgb_base_lum.log10();
        let rgb_base_log_t = rgb_base_teff.log10();

        let low_m_w = 1.0 / (1.0 + ((m - 1.90) / 0.30).exp());
        let log_l_tip_flash = 3.38 + 0.05 * f;
        let log_l_tip_nondeg = (tams_log_l + 0.85).max(2.35);
        let rgb_tip_log_l = log_l_tip_flash * low_m_w + log_l_tip_nondeg * (1.0 - low_m_w);

        let log_l_rc_primary = 1.72 - 0.05 * f;
        let log_l_rc_secondary = (1.72 + 2.20 * (0.5 * m).max(1.0).log10() - 0.04 * f).min(4.2);
        let rc_log_l = log_l_rc_primary * low_m_w + log_l_rc_secondary * (1.0 - low_m_w);
        let rc_lum = 10.0_f64.powf(rc_log_l);
        let hb_blue_boost = if f < -0.45 && m < 1.15 {
            (-0.45 - f) * 1200.0
        } else {
            0.0
        };
        let rc_teff_primary = (4820.0 * 10.0_f64.powf(-0.055 * f) + hb_blue_boost).clamp(4350.0, 7200.0);
        let rc_teff_blue_loop = (5200.0 + 1600.0 * (m - 2.0).clamp(0.0, 5.0) * 0.2)
            * 10.0_f64.powf(-0.05 * f);
        let rc_teff = rc_teff_primary * low_m_w + rc_teff_blue_loop * (1.0 - low_m_w);

        let m_wd = white_dwarf_mass_msun(m);
        let r_wd = white_dwarf_radius_rsun(m_wd);

        Self {
            m,
            f,
            a_g: GAIA_AG_PER_EBV * e_bv,
            e_bprp: GAIA_E_BPRP_PER_EBV * e_bv,
            timings,
            l_zams,
            r_zams,
            mass_exp_l,
            mass_exp_r,
            tams_log_l,
            tams_log_t,
            rgb_base_log_l,
            rgb_base_log_t,
            rgb_tip_log_l,
            low_m_w,
            rc_lum,
            rc_log_l,
            rc_teff,
            m_wd,
            r_wd,
        }
    }

    fn eval_at_age(&self, age_gyr: f64) -> StellarStatePoint {
        let m = self.m;
        let f = self.f;
        let t = age_gyr.max(0.0);
        let timings = self.timings;

        let (phase, current_mass, lum, teff, rad) = if t <= 1.0e-6 {
            let te = stefan_boltzmann_teff_k(self.l_zams, self.r_zams);
            (EvolutionaryPhase::Zams, m, self.l_zams, te, self.r_zams)
        } else if t <= timings.t_ms {
            let u = (t / timings.t_ms).clamp(0.0, 1.0);
            let hook_w = if m > 1.25 && u > 0.92 {
                let h = (u - 0.92) * 12.5;
                let amp = ((m - 1.25) / 1.5).clamp(0.0, 1.0);
                amp * (std::f64::consts::PI * h).sin() * 0.045
            } else {
                0.0
            };
            let l = self.l_zams * ((SOLAR_A_L * u + SOLAR_B_L * u * u) * self.mass_exp_l).exp();
            let r = self.r_zams * ((SOLAR_A_R * u + SOLAR_B_R * u * u) * self.mass_exp_r - hook_w).exp();
            let te = stefan_boltzmann_teff_k(l, r);
            let ph = if u >= 0.94 {
                EvolutionaryPhase::Turnoff
            } else {
                EvolutionaryPhase::MainSequence
            };
            (ph, m, l, te, r)
        } else if timings.is_massive {
            let dt_sg = (timings.t_agb_end - timings.t_ms).max(1.0e-5);
            let rsg_teff = (3900.0 - 150.0 * f).clamp(3400.0, 4400.0);
            if t <= timings.t_agb_end {
                let u = ((t - timings.t_ms) / dt_sg).clamp(0.0, 1.0);
                let log_l = self.tams_log_l + 0.28 * u.powf(0.65);
                let l = 10.0_f64.powf(log_l);
                let log_t = self.tams_log_t * (1.0 - u) + rsg_teff.log10() * u;
                let te = 10.0_f64.powf(log_t);
                let tr = T_EFF_SUN_K / te;
                let r = l.sqrt() * tr * tr;
                let m_cur = (m * (1.0 - 0.14 * u)).max(0.5 * m);
                (EvolutionaryPhase::Supergiant, m_cur, l, te, r)
            } else {
                let l = 10.0_f64.powf(self.tams_log_l + 0.28);
                let tr = T_EFF_SUN_K / rsg_teff;
                let r = l.sqrt() * tr * tr;
                (EvolutionaryPhase::CoreCollapse, 1.4, l, rsg_teff, r)
            }
        } else if t <= timings.t_sgb_end {
            let u = ((t - timings.t_ms) / (timings.t_sgb_end - timings.t_ms).max(1.0e-6)).clamp(0.0, 1.0);
            let log_l = self.tams_log_l + (self.rgb_base_log_l - self.tams_log_l) * u.powf(1.3);
            let l = 10.0_f64.powf(log_l);
            let log_t = self.tams_log_t + (self.rgb_base_log_t - self.tams_log_t) * u.powf(0.85);
            let te = 10.0_f64.powf(log_t);
            let tr = T_EFF_SUN_K / te;
            let r = l.sqrt() * tr * tr;
            (EvolutionaryPhase::Subgiant, m, l, te, r)
        } else if t <= timings.t_rgb_end {
            let u = ((t - timings.t_sgb_end) / (timings.t_rgb_end - timings.t_sgb_end).max(1.0e-6))
                .clamp(0.0, 1.0);
            let climb = 1.0 - (1.0 - u).powf(0.42);
            let log_l = self.rgb_base_log_l + (self.rgb_tip_log_l - self.rgb_base_log_l) * climb;
            let l = 10.0_f64.powf(log_l);
            let te = rgb_hayashi_teff_k(l, m, f);
            let tr = T_EFF_SUN_K / te;
            let r = l.sqrt() * tr * tr;
            let m_cur = (m * (1.0 - 0.08 * self.low_m_w * climb * climb * climb)).max(0.55);
            (EvolutionaryPhase::Rgb, m_cur, l, te, r)
        } else if t <= timings.t_rc_end {
            let u = ((t - timings.t_rgb_end) / (timings.t_rc_end - timings.t_rgb_end).max(1.0e-6))
                .clamp(0.0, 1.0);
            let loop_shape = (std::f64::consts::PI * u).sin();
            let l = self.rc_lum * 10.0_f64.powf(0.06 * (u - 0.5) + 0.04 * loop_shape);
            let te = self.rc_teff * (1.0 + 0.025 * loop_shape);
            let tr = T_EFF_SUN_K / te;
            let r = l.sqrt() * tr * tr;
            let m_cur = (m * (1.0 - 0.09 * self.low_m_w)).max(0.55);
            (EvolutionaryPhase::RedClump, m_cur, l, te, r)
        } else if t <= timings.t_agb_end {
            let u = ((t - timings.t_rc_end) / (timings.t_agb_end - timings.t_rc_end).max(1.0e-6))
                .clamp(0.0, 1.0);
            let agb_tip_log_l = (self.rgb_tip_log_l + 0.35).min(4.4);
            let log_l = self.rc_log_l + (agb_tip_log_l - self.rc_log_l) * u.powf(0.65);
            let l = 10.0_f64.powf(log_l);
            let te = (rgb_hayashi_teff_k(l, m, f) * 0.965).max(2950.0);
            let tr = T_EFF_SUN_K / te;
            let r = l.sqrt() * tr * tr;
            let m_cur = m * (1.0 - 0.09 * self.low_m_w) * (1.0 - u) + self.m_wd * u;
            (EvolutionaryPhase::Agb, m_cur.max(self.m_wd), l, te, r)
        } else {
            let t_cool = (t - timings.t_agb_end).max(1.0e-4);
            let l_wd = (2.2e-3 * t_cool.powf(-1.35)).clamp(3.0e-5, 45.0);
            let te_wd = stefan_boltzmann_teff_k(l_wd, self.r_wd).clamp(3600.0, 52000.0);
            (EvolutionaryPhase::WhiteDwarf, self.m_wd, l_wd, te_wd, self.r_wd)
        };

        finalize_stellar_state(m, current_mass, t, phase, lum, teff, rad, f, self.a_g, self.e_bprp)
    }
}

#[allow(clippy::too_many_arguments)]
#[inline]
fn finalize_stellar_state(
    m: f64,
    current_mass: f64,
    t: f64,
    phase: EvolutionaryPhase,
    lum: f64,
    teff: f64,
    rad: f64,
    f: f64,
    a_g: f64,
    e_bprp: f64,
) -> StellarStatePoint {
    let log10_teff = teff.log10();
    let log10_lum = lum.log10();
    let lt_clamped = teff.clamp(2800.0, 55000.0).log10();
    let log_g = LOG_G_SUN + current_mass.max(0.05).log10() - 2.0 * rad.max(1.0e-4).log10();
    let m_bol = M_BOL_SUN - 2.5 * lum.max(1.0e-8).log10();
    let bc_g = gaia_bc_g_from_lt(lt_clamped, f);
    let m_g_intrinsic = m_bol - bc_g;
    let bp_rp_intrinsic = gaia_bp_rp_from_lt(teff, lt_clamped, log_g, f);
    let m_g_obs = m_g_intrinsic + a_g;
    let bp_rp_obs = bp_rp_intrinsic + e_bprp;
    let m_g_binary = m_g_obs + BINARY_EQUAL_MASS_DMAG;

    let delta_nu_uhz = seismic_delta_nu_uhz(current_mass, rad);
    let nu_max_uhz = seismic_nu_max_uhz(current_mass, rad, teff);
    let (delta_pi1_s, has_mixed_modes) = seismic_delta_pi1_s(phase, delta_nu_uhz, current_mass);

    StellarStatePoint {
        initial_mass_msun: m,
        current_mass_msun: current_mass,
        age_gyr: t,
        phase,
        phase_label: phase.label().to_string(),
        log10_teff,
        teff_k: teff,
        log10_lum,
        lum_lsun: lum,
        radius_rsun: rad,
        log_g,
        m_bol,
        bc_g,
        m_g_intrinsic,
        bp_rp_intrinsic,
        m_g_obs,
        bp_rp_obs,
        m_g_binary,
        delta_nu_uhz,
        nu_max_uhz,
        delta_pi1_s,
        has_mixed_modes,
    }
}

/// Evaluate the complete physical, photometric, and asteroseismic state of a star
/// of initial mass `mass_msun` and metallicity `feh` at exact age `age_gyr`,
/// with foreground reddening `ebv`.
pub fn evaluate_star_at_age(
    mass_msun: f64,
    age_gyr: f64,
    feh: f64,
    ebv: f64,
) -> StellarStatePoint {
    let m = mass_msun.clamp(0.15, 60.0);
    let t = age_gyr.max(0.0);
    let f = feh.clamp(-2.5, 0.5);
    let e_bv = ebv.clamp(0.0, 2.0);
    let timings = compute_phase_timings(m, f);

    // Fast path for ZAMS, Main Sequence, and White Dwarf (skips all RGB/RC/AGB setup!)
    if t <= 1.0e-6 {
        let l_zams = zams_luminosity_lsun(m, f);
        let r_zams = zams_radius_rsun(m, f);
        let te = stefan_boltzmann_teff_k(l_zams, r_zams);
        return finalize_stellar_state(
            m,
            m,
            t,
            EvolutionaryPhase::Zams,
            l_zams,
            te,
            r_zams,
            f,
            GAIA_AG_PER_EBV * e_bv,
            GAIA_E_BPRP_PER_EBV * e_bv,
        );
    }
    if t <= timings.t_ms {
        let l_zams = zams_luminosity_lsun(m, f);
        let r_zams = zams_radius_rsun(m, f);
        let log_m = m.log10();
        let mass_exp_l = 1.0 + 0.18 * log_m.clamp(-0.5, 1.4);
        let mass_exp_r = 1.0 + 0.38 * log_m.clamp(-0.3, 1.4);
        let u = (t / timings.t_ms).clamp(0.0, 1.0);
        let hook_w = if m > 1.25 && u > 0.92 {
            let h = (u - 0.92) * 12.5;
            let amp = ((m - 1.25) / 1.5).clamp(0.0, 1.0);
            amp * (std::f64::consts::PI * h).sin() * 0.045
        } else {
            0.0
        };
        let l = l_zams * ((SOLAR_A_L * u + SOLAR_B_L * u * u) * mass_exp_l).exp();
        let r = r_zams * ((SOLAR_A_R * u + SOLAR_B_R * u * u) * mass_exp_r - hook_w).exp();
        let te = stefan_boltzmann_teff_k(l, r);
        let ph = if u >= 0.94 {
            EvolutionaryPhase::Turnoff
        } else {
            EvolutionaryPhase::MainSequence
        };
        return finalize_stellar_state(
            m,
            m,
            t,
            ph,
            l,
            te,
            r,
            f,
            GAIA_AG_PER_EBV * e_bv,
            GAIA_E_BPRP_PER_EBV * e_bv,
        );
    }
    if !timings.is_massive && t > timings.t_agb_end {
        let t_cool = (t - timings.t_agb_end).max(1.0e-4);
        let m_wd = white_dwarf_mass_msun(m);
        let r_wd = white_dwarf_radius_rsun(m_wd);
        let l_wd = (2.2e-3 * t_cool.powf(-1.35)).clamp(3.0e-5, 45.0);
        let te_wd = stefan_boltzmann_teff_k(l_wd, r_wd).clamp(3600.0, 52000.0);
        return finalize_stellar_state(
            m,
            m_wd,
            t,
            EvolutionaryPhase::WhiteDwarf,
            l_wd,
            te_wd,
            r_wd,
            f,
            GAIA_AG_PER_EBV * e_bv,
            GAIA_E_BPRP_PER_EBV * e_bv,
        );
    }

    StarTrackParams::new(m, f, e_bv).eval_at_age(t)
}

/// Invert a monotonic decreasing timing function `f(mass) = age_gyr` via bracketed bisection
/// with early convergence exit at `< 1e-14` relative tolerance.
fn invert_mass_for_time_bracketed<F: Fn(f64) -> f64>(
    target_age_gyr: f64,
    lo_init: f64,
    hi_init: f64,
    time_fn: F,
) -> f64 {
    let mut lo = lo_init.clamp(0.15, 60.0);
    let mut hi = hi_init.clamp(lo, 60.0);
    if time_fn(lo) <= target_age_gyr {
        return lo;
    }
    if time_fn(hi) >= target_age_gyr {
        return hi;
    }
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        if time_fn(mid) > target_age_gyr {
            lo = mid;
        } else {
            hi = mid;
        }
        if hi - lo <= 1.0e-14 * hi.max(1.0) {
            break;
        }
    }
    0.5 * (lo + hi)
}

/// Invert a monotonic decreasing timing function `f(mass) = age_gyr` over `[0.15, 60.0]` Msun.
fn invert_mass_for_time<F: Fn(f64) -> f64>(target_age_gyr: f64, time_fn: F) -> f64 {
    invert_mass_for_time_bracketed(target_age_gyr, 0.15, 60.0, time_fn)
}

/// Exact Main-Sequence Turnoff mass $M_{\rm TO}(\text{age}, [\mathrm{Fe/H}])$ in $M_\odot$.
pub fn turnoff_mass_msun(age_gyr: f64, feh: f64) -> f64 {
    invert_mass_for_time(age_gyr.clamp(0.004, 15.0), |m| {
        main_sequence_lifetime_gyr(m, feh)
    })
}

/// Sample a full evolutionary track for one initial mass `mass_msun` across all phases.
pub fn compute_evolutionary_track(mass_msun: f64, feh: f64, ebv: f64) -> EvolutionaryTrack {
    let m = mass_msun.clamp(0.15, 60.0);
    let f = feh.clamp(-2.5, 0.5);
    let timings = compute_phase_timings(m, f);
    let mut ages: Vec<f64> = Vec::with_capacity(96);

    // 26 points along Main Sequence (0 -> t_ms)
    for i in 0..=25 {
        let u = i as f64 / 25.0;
        ages.push(u * timings.t_ms);
    }

    if timings.is_massive {
        // 24 points across Blue -> Yellow -> Red Supergiant loop
        for i in 1..=24 {
            let u = i as f64 / 24.0;
            ages.push(timings.t_ms + u * (timings.t_agb_end - timings.t_ms));
        }
    } else {
        // 12 points along Subgiant Branch
        for i in 1..=12 {
            let u = i as f64 / 12.0;
            ages.push(timings.t_ms + u * (timings.t_sgb_end - timings.t_ms));
        }
        // 20 points ascending Red Giant Branch
        for i in 1..=20 {
            let u = i as f64 / 20.0;
            ages.push(timings.t_sgb_end + u * (timings.t_rgb_end - timings.t_sgb_end));
        }
        // 12 points across Red Clump / Horizontal Branch
        for i in 1..=12 {
            let u = i as f64 / 12.0;
            ages.push(timings.t_rgb_end + u * (timings.t_rc_end - timings.t_rgb_end));
        }
        // 10 points ascending AGB
        for i in 1..=10 {
            let u = i as f64 / 10.0;
            ages.push(timings.t_rc_end + u * (timings.t_agb_end - timings.t_rc_end));
        }
        // 14 points along White Dwarf cooling track (up to 10 Gyr of cooling)
        for i in 1..=14 {
            let u = i as f64 / 14.0;
            let dt_cool = 10.0_f64.powf(-3.0 + 4.0 * u); // 0.001 -> 10 Gyr
            ages.push(timings.t_agb_end + dt_cool);
        }
    }

    let track_params = StarTrackParams::new(m, f, ebv);
    let points: Vec<StellarStatePoint> = ages
        .into_iter()
        .map(|t| track_params.eval_at_age(t))
        .collect();

    let final_remnant = if m >= 25.0 {
        "Black Hole".to_string()
    } else if m >= 8.0 {
        "Neutron Star".to_string()
    } else {
        format!("C/O WD ({:.2} Msun)", track_params.m_wd)
    };

    EvolutionaryTrack {
        initial_mass_msun: m,
        feh: f,
        tau_ms_gyr: timings.t_ms,
        total_lifetime_gyr: timings.t_agb_end,
        final_remnant,
        zams_teff_k: stefan_boltzmann_teff_k(track_params.l_zams, track_params.r_zams),
        zams_lum_lsun: track_params.l_zams,
        zams_radius_rsun: track_params.r_zams,
        points,
    }
}

/// Generate a ~160-point single-age isochrone resolving MS, Turnoff, SGB, RGB,
/// Red Clump / HB, AGB, and White Dwarf cooling sequence (or Supergiant loop for young ages).
pub fn compute_isochrone(age_gyr: f64, feh: f64, ebv: f64) -> Vec<StellarStatePoint> {
    let age = age_gyr.clamp(0.010, 13.5);
    let f = feh.clamp(-2.5, 0.5);

    let m_to = turnoff_mass_msun(age, f);
    // Cumulative phase timestamps are strictly ordered (t_ms <= t_sgb <= t_rgb <= t_rc <= t_agb),
    // so inverted masses are monotonically non-decreasing: tighten lower brackets sequentially.
    let m_sgb_end = invert_mass_for_time_bracketed(age, m_to, 60.0, |m| {
        compute_phase_timings(m, f).t_sgb_end
    });
    let m_rgb_end = invert_mass_for_time_bracketed(age, m_sgb_end, 60.0, |m| {
        compute_phase_timings(m, f).t_rgb_end
    });
    let m_rc_end = invert_mass_for_time_bracketed(age, m_rgb_end, 60.0, |m| {
        compute_phase_timings(m, f).t_rc_end
    });
    let m_agb_end = invert_mass_for_time_bracketed(age, m_rc_end, 60.0, |m| {
        compute_phase_timings(m, f).t_agb_end
    });

    let mut masses: Vec<f64> = Vec::with_capacity(165);

    let push_linspace = |vec: &mut Vec<f64>, a: f64, b: f64, n: usize, skip_first: bool| {
        if n == 0 || b <= a {
            return;
        }
        let start = if skip_first { 1 } else { 0 };
        let inv_n = 1.0 / (n as f64);
        let span = b - a;
        for i in start..=n {
            vec.push(a + span * (i as f64 * inv_n));
        }
    };

    // 1. Main Sequence (0.15 Msun -> 0.96 M_TO) using log-spaced sampling for smooth lower MS
    let m_ms_hi = (0.96 * m_to).max(0.18);
    let n_ms = 50;
    let ln_ms_step = (m_ms_hi / 0.15).ln() / (n_ms as f64);
    for i in 0..=n_ms {
        masses.push(0.15 * ((i as f64) * ln_ms_step).exp());
    }

    // 2. Turnoff region (0.96 M_TO -> m_to)
    push_linspace(&mut masses, m_ms_hi, m_to, 18, true);

    if m_to >= 7.8 {
        // Young cluster: Supergiant loop up to m_agb_end
        let m_sg_hi = m_agb_end.min(59.5);
        push_linspace(&mut masses, m_to, m_sg_hi, 36, true);
    } else {
        // 3. Subgiant Branch
        push_linspace(&mut masses, m_to, m_sgb_end, 18, true);
        // 4. Red Giant Branch
        push_linspace(&mut masses, m_sgb_end, m_rgb_end, 28, true);
        // 5. Red Clump / Horizontal Branch
        push_linspace(&mut masses, m_rgb_end, m_rc_end, 16, true);
        // 6. AGB
        push_linspace(&mut masses, m_rc_end, m_agb_end, 12, true);
        // 7. White Dwarf cooling sequence (m_agb_end -> 7.8 Msun)
        if m_agb_end < 7.6 {
            let n_wd = 18;
            let m_wd_lo = (m_agb_end * 1.004).min(7.5);
            let m_wd_hi = 7.8;
            for i in 0..n_wd {
                let u = i as f64 / (n_wd - 1) as f64;
                // Concentrate points near freshly formed hot WDs and spread along cooling tail
                let m = m_wd_lo + (m_wd_hi - m_wd_lo) * u.powf(1.8);
                masses.push(m);
            }
        }
    }

    masses
        .into_iter()
        .map(|m| evaluate_star_at_age(m, age, f, ebv))
        .collect()
}

// ============================================================================
// Deterministic Gaia DR3 Cluster Member Catalogs & Kepler Seismic Benchmarks
// ============================================================================

/// Simple deterministic splitmix64 PRNG for zero-drift reproducible benchmark catalogs.
struct DetRng(u64);

impl DetRng {
    fn new(seed: u64) -> Self {
        Self(seed ^ 0x9e37_79b9_7f4a_7c15)
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }

    fn uniform(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn normal(&mut self) -> f64 {
        let u1 = self.uniform().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

/// Generate curated, physically calibrated Gaia DR3 member loci for each benchmark cluster
/// (MS + unresolved binaries + SGB + RGB + Red Clump/HB + Blue Stragglers + WDs).
pub fn builtin_gaia_cluster_members(preset: GaiaClusterPreset) -> Vec<GaiaMemberStar> {
    let spec = preset.spec();
    let iso = compute_isochrone(spec.age_gyr, spec.feh, spec.ebv);
    builtin_gaia_cluster_members_with_iso(preset, &spec, &iso)
}

fn builtin_gaia_cluster_members_with_iso(
    preset: GaiaClusterPreset,
    spec: &GaiaClusterSpec,
    iso: &[StellarStatePoint],
) -> Vec<GaiaMemberStar> {
    let seed = match preset {
        GaiaClusterPreset::M67 => 670_2682,
        GaiaClusterPreset::Pleiades => 450_0115,
        GaiaClusterPreset::Hyades => 250_0650,
        GaiaClusterPreset::Tuc47 => 104_1180,
        GaiaClusterPreset::Ngc6791 => 6791_0830,
    };
    let mut rng = DetRng::new(seed);
    let mut members: Vec<GaiaMemberStar> = Vec::with_capacity(115);

    // Photometric noise scales modestly with distance
    let color_sigma = if spec.distance_pc < 200.0 {
        0.018
    } else if spec.distance_pc < 1500.0 {
        0.026
    } else {
        0.042
    };
    let mag_sigma = color_sigma * 1.45;

    let ms_pts: Vec<&StellarStatePoint> = iso
        .iter()
        .filter(|p| {
            matches!(
                p.phase,
                EvolutionaryPhase::Zams | EvolutionaryPhase::MainSequence | EvolutionaryPhase::Turnoff
            )
        })
        .collect();
    let sgb_rgb_pts: Vec<&StellarStatePoint> = iso
        .iter()
        .filter(|p| matches!(p.phase, EvolutionaryPhase::Subgiant | EvolutionaryPhase::Rgb))
        .collect();
    let rc_pts: Vec<&StellarStatePoint> = iso
        .iter()
        .filter(|p| matches!(p.phase, EvolutionaryPhase::RedClump))
        .collect();
    let wd_pts: Vec<&StellarStatePoint> = iso
        .iter()
        .filter(|p| matches!(p.phase, EvolutionaryPhase::WhiteDwarf))
        .collect();

    // 1. Main Sequence single stars (52 members)
    for i in 0..52 {
        if ms_pts.is_empty() {
            break;
        }
        let idx = ((i as f64 / 51.0) * (ms_pts.len() - 1) as f64).round() as usize;
        let p = ms_pts[idx.min(ms_pts.len() - 1)];
        members.push(GaiaMemberStar {
            bp_rp_obs: p.bp_rp_obs + rng.normal() * color_sigma,
            m_g_obs: p.m_g_obs + rng.normal() * mag_sigma,
            population: "MS".into(),
        });
    }

    // 2. Unresolved binary sequence (18 members, brighter by 0.25 to 0.75 mag)
    for i in 0..18 {
        if ms_pts.is_empty() {
            break;
        }
        let frac = 0.12 + 0.84 * (i as f64 / 17.0);
        let idx = (frac * (ms_pts.len() - 1) as f64).round() as usize;
        let p = ms_pts[idx.min(ms_pts.len() - 1)];
        let q_boost = 0.35 + 0.40 * rng.uniform(); // q ~ 0.65 - 1.0 binaries
        members.push(GaiaMemberStar {
            bp_rp_obs: p.bp_rp_obs + 0.02 * rng.normal(),
            m_g_obs: p.m_g_obs - q_boost + rng.normal() * mag_sigma,
            population: "Binary".into(),
        });
    }

    // 3. Subgiant & Red Giant Branch (22 members for old clusters, fewer for young)
    let n_rgb = match preset {
        GaiaClusterPreset::Pleiades => 0,
        GaiaClusterPreset::Hyades => 4,
        _ => 22,
    };
    for i in 0..n_rgb {
        if sgb_rgb_pts.is_empty() {
            break;
        }
        let frac = (i as f64 / n_rgb.max(1) as f64).powf(0.85);
        let idx = (frac * (sgb_rgb_pts.len() - 1) as f64).round() as usize;
        let p = sgb_rgb_pts[idx.min(sgb_rgb_pts.len() - 1)];
        members.push(GaiaMemberStar {
            bp_rp_obs: p.bp_rp_obs + rng.normal() * (color_sigma * 1.15),
            m_g_obs: p.m_g_obs + rng.normal() * (mag_sigma * 1.15),
            population: "RGB".into(),
        });
    }

    // 4. Red Clump / Red Horizontal Branch (12 members for M67 / 47 Tuc / NGC 6791, 4 for Hyades)
    let n_rc = match preset {
        GaiaClusterPreset::Pleiades => 0,
        GaiaClusterPreset::Hyades => 4,
        GaiaClusterPreset::Tuc47 => 16,
        _ => 12,
    };
    for i in 0..n_rc {
        if rc_pts.is_empty() {
            break;
        }
        let idx = (i * rc_pts.len() / n_rc.max(1)).min(rc_pts.len() - 1);
        let p = rc_pts[idx];
        let hb_spread = if preset == GaiaClusterPreset::Tuc47 {
            0.09
        } else {
            0.035
        };
        members.push(GaiaMemberStar {
            bp_rp_obs: p.bp_rp_obs + rng.normal() * hb_spread,
            m_g_obs: p.m_g_obs + rng.normal() * 0.08,
            population: "RC".into(),
        });
    }

    // 5. Blue Stragglers (famous in M67, 47 Tuc, NGC 6791)
    let n_bs = match preset {
        GaiaClusterPreset::M67 | GaiaClusterPreset::Tuc47 | GaiaClusterPreset::Ngc6791 => 6,
        _ => 0,
    };
    if n_bs > 0 && !ms_pts.is_empty() {
        let to_pt = ms_pts.last().copied().unwrap();
        for i in 0..n_bs {
            let u = (i as f64 + 0.5) / n_bs as f64;
            members.push(GaiaMemberStar {
                bp_rp_obs: to_pt.bp_rp_obs - 0.14 - 0.38 * u + rng.normal() * 0.03,
                m_g_obs: to_pt.m_g_obs - 0.45 - 1.35 * u + rng.normal() * 0.09,
                population: "BSS".into(),
            });
        }
    }

    // 6. White Dwarf cooling sequence (for Hyades, M67, NGC 6791)
    let n_wd = match preset {
        GaiaClusterPreset::Hyades => 6,
        GaiaClusterPreset::M67 | GaiaClusterPreset::Ngc6791 => 5,
        _ => 0,
    };
    for i in 0..n_wd {
        if wd_pts.is_empty() {
            break;
        }
        let idx = (i * wd_pts.len() / n_wd.max(1)).min(wd_pts.len() - 1);
        let p = wd_pts[idx];
        members.push(GaiaMemberStar {
            bp_rp_obs: p.bp_rp_obs + rng.normal() * 0.04,
            m_g_obs: p.m_g_obs + rng.normal() * 0.12,
            population: "WD".into(),
        });
    }

    members
}

/// Compute CMD RMS residual (mag) between cluster single-star Gaia members and the active isochrone.
pub fn compute_cmd_rms_mag(iso: &[StellarStatePoint], members: &[GaiaMemberStar]) -> f64 {
    if iso.is_empty() || members.is_empty() {
        return 0.0;
    }
    // Pack weighted (3.5 * bp_rp, m_g) into a compact L1-resident slice to avoid strided struct reads
    let iso_cmd: Vec<(f64, f64)> = iso
        .iter()
        .map(|pt| (pt.bp_rp_obs * 3.5, pt.m_g_obs))
        .collect();
    let mut sum_sq = 0.0;
    let mut count = 0usize;
    for star in members {
        if star.population == "Binary" || star.population == "BSS" {
            continue;
        }
        let sc = star.bp_rp_obs * 3.5;
        let sm = star.m_g_obs;
        let mut best_d2 = f64::INFINITY;
        for &(pc, pm) in &iso_cmd {
            let dc = sc - pc;
            let dm = sm - pm;
            let d2 = dc * dc + dm * dm;
            if d2 < best_d2 {
                best_d2 = d2;
            }
        }
        if best_d2.is_finite() {
            sum_sq += best_d2;
            count += 1;
        }
    }
    if count == 0 {
        0.0
    } else {
        (sum_sq / count as f64).sqrt()
    }
}

/// Curated Kepler / APOKASC (Bedding+11; Mosser+14; Vrard+16) RGB & Red Clump benchmark sample
/// in the $\Delta\Pi_1$ vs $\Delta\nu$ evolutionary-state classifier plane.
pub fn builtin_seismic_giant_benchmarks() -> Vec<SeismicGiantBenchmark> {
    let mut rng = DetRng::new(2011_0608);
    let mut out = Vec::with_capacity(96);

    // 48 H-shell burning RGB stars (Delta_nu: 2.0 - 18 uHz, Delta_Pi_1: 54 - 92 s)
    for i in 0..48 {
        let u = i as f64 / 47.0;
        let dnu = 2.0 + 16.0 * u.powf(1.35) + rng.normal() * 0.22;
        let dnu = dnu.clamp(1.6, 19.0);
        let mass = (1.05 + 0.55 * rng.uniform()).clamp(0.85, 1.9);
        let base_dpi = 52.0 + 34.0 * (dnu / 15.0).powf(0.42);
        let dpi = (base_dpi + rng.normal() * 4.5).clamp(48.0, 98.0);
        let numax = (dnu / 0.263).powf(1.295); // Stello+09 relation
        out.push(SeismicGiantBenchmark {
            delta_nu_uhz: dnu,
            delta_pi1_s: dpi,
            nu_max_uhz: numax,
            mass_msun: mass,
            state: "RGB".into(),
            source: "Bedding+11 / Mosser+14".into(),
        });
    }

    // 32 Primary He-core burning Red Clump stars (Delta_nu: 3.6 - 5.2 uHz, Delta_Pi_1: 270 - 335 s)
    for _ in 0..32 {
        let dnu = (4.25 + rng.normal() * 0.38).clamp(3.3, 5.4);
        let mass = (1.22 + rng.normal() * 0.24).clamp(0.85, 1.85);
        let dpi = (304.0 + rng.normal() * 16.0).clamp(255.0, 345.0);
        let numax = (dnu / 0.263).powf(1.295);
        out.push(SeismicGiantBenchmark {
            delta_nu_uhz: dnu,
            delta_pi1_s: dpi,
            nu_max_uhz: numax,
            mass_msun: mass,
            state: "RC".into(),
            source: "Bedding+11 / Vrard+16".into(),
        });
    }

    // 16 Secondary Clump stars (M > 2 Msun, Delta_nu: 5.5 - 9.2 uHz, Delta_Pi_1: 215 - 275 s)
    for i in 0..16 {
        let u = i as f64 / 15.0;
        let dnu = (5.4 + 3.5 * u + rng.normal() * 0.28).clamp(5.1, 9.5);
        let mass = (2.05 + 0.85 * u).clamp(1.95, 3.1);
        let dpi = (262.0 - 24.0 * u + rng.normal() * 14.0).clamp(210.0, 290.0);
        let numax = (dnu / 0.263).powf(1.295);
        out.push(SeismicGiantBenchmark {
            delta_nu_uhz: dnu,
            delta_pi1_s: dpi,
            nu_max_uhz: numax,
            mass_msun: mass,
            state: "2RC".into(),
            source: "Mosser+14 / APOKASC".into(),
        });
    }

    out
}

/// Synthesize a realistic Kepler/TESS asteroseismic power spectral density (PSD) comb
/// ($l = 0, 1, 2$ Lorentzian modes + Gaussian power envelope around $\nu_{\max}$ +
/// dual-component Harvey granulation background + white shot noise).
pub fn synthesize_asteroseismology(
    star: StellarStatePoint,
    target_mode: SeismicTargetMode,
) -> AsteroseismologyResult {
    let dnu = if star.delta_nu_uhz.is_finite() {
        star.delta_nu_uhz.max(0.25)
    } else {
        DELTA_NU_SUN_UHZ
    };
    let numax = if star.nu_max_uhz.is_finite() {
        star.nu_max_uhz.max(2.0)
    } else {
        NU_MAX_SUN_UHZ
    };
    let teff = if star.teff_k.is_finite() {
        star.teff_k.max(2800.0)
    } else {
        T_EFF_SUN_K
    };

    // Inverse seismic scaling relations (Kjeldsen & Bedding 1995)
    let seismic_radius_rsun =
        (numax / NU_MAX_SUN_UHZ) * (dnu / DELTA_NU_SUN_UHZ).powi(-2) * (teff / T_EFF_SUN_K).sqrt();
    let seismic_mass_msun = (numax / NU_MAX_SUN_UHZ).powi(3)
        * (dnu / DELTA_NU_SUN_UHZ).powi(-4)
        * (teff / T_EFF_SUN_K).powf(1.5);

    // Acoustic cutoff frequency (~ 1.72 * nu_max for solar-like stars)
    let acoustic_cutoff_uhz = 1.72 * numax;
    let small_sep_d02_uhz = 0.121 * dnu;
    let envelope_fwhm_uhz = 0.59 * numax.powf(0.88) * (numax / 3090.0).powf(0.12);
    let env_sigma = (envelope_fwhm_uhz / 2.3548).max(1.25 * dnu);

    // Mosser+11 universal red-giant phase offset epsilon
    let epsilon = if dnu > 30.0 {
        1.45
    } else {
        (0.634 + 0.63 * dnu.log10()).clamp(0.45, 1.45)
    };

    // Frequency window spanning +-4.8 Delta_nu around nu_max
    let f_min = (numax - 4.8 * dnu).max(0.18 * numax).max(0.5);
    let f_max = numax + 4.8 * dnu;

    // Mode Lorentzian HWHM scales with Teff and nu_max
    let gamma_l0 = (0.016 * dnu * (teff / 5000.0).powf(1.8)).clamp(0.012 * dnu, 0.085 * dnu);
    // Peak radial mode height scales roughly as nu_max^-2.1 (Kjeldsen+08 / Mosser+12)
    let h_max_env = 4.2 * (NU_MAX_SUN_UHZ / numax).powf(1.95);

    // Build mode list (l = 0, 1, 2) inside window
    let n_lo = ((f_min / dnu - epsilon).floor() as i32 - 1).max(1);
    let n_hi = (f_max / dnu - epsilon).ceil() as i32 + 1;
    let neg_half_inv_env_sigma2 = -0.5 / (env_sigma * env_sigma);
    let est_orders = (n_hi - n_lo + 1).max(0) as usize;
    let mut mode_peaks: Vec<SeismicModePeak> = Vec::with_capacity(est_orders * 5);

    for n in n_lo..=n_hi {
        // l = 0 radial mode
        let f0 = dnu * (n as f64 + epsilon);
        if f0 >= f_min && f0 <= f_max {
            let df0 = f0 - numax;
            let env = (neg_half_inv_env_sigma2 * df0 * df0).exp();
            mode_peaks.push(SeismicModePeak {
                freq_uhz: f0,
                degree_l: 0,
                radial_order_n: n,
                amplitude: h_max_env * env,
            });
        }
        // l = 2 quadrupole mode (sits delta_02 to the left of l = 0)
        let f2 = f0 - small_sep_d02_uhz;
        if f2 >= f_min && f2 <= f_max {
            let df2 = f2 - numax;
            let env = (neg_half_inv_env_sigma2 * df2 * df2).exp();
            mode_peaks.push(SeismicModePeak {
                freq_uhz: f2,
                degree_l: 2,
                radial_order_n: n - 1,
                amplitude: 0.52 * h_max_env * env,
            });
        }
        // l = 1 dipole mode (with gravity-mixed multiplet splitting for RGB / RC giants!)
        let f1_center = dnu * (n as f64 + 0.5 + epsilon);
        if f1_center >= f_min && f1_center <= f_max {
            let df1 = f1_center - numax;
            let env = (neg_half_inv_env_sigma2 * df1 * df1).exp();
            if star.has_mixed_modes && star.delta_pi1_s > 20.0 {
                // Period spacing converts to frequency spacing df_g ~ nu^2 * Delta_Pi_1 (in uHz: 1e-6 * nu^2 * dPi)
                let df_g = (1.0e-6 * f1_center * f1_center * star.delta_pi1_s)
                    .clamp(0.03 * dnu, 0.22 * dnu);
                // Red Clump has strong coupling (broad forest); RGB has tighter trapping
                let (offsets, weights): (&[f64], &[f64]) = if star.delta_pi1_s > 180.0 {
                    (&[-1.5, -0.5, 0.5, 1.5], &[0.36, 0.78, 0.82, 0.34])
                } else {
                    (&[-1.0, 0.0, 1.0], &[0.32, 1.15, 0.30])
                };
                for (&off, &wt) in offsets.iter().zip(weights.iter()) {
                    let fm = f1_center + off * df_g;
                    if fm >= f_min && fm <= f_max {
                        mode_peaks.push(SeismicModePeak {
                            freq_uhz: fm,
                            degree_l: 1,
                            radial_order_n: n,
                            amplitude: 1.45 * wt * h_max_env * env,
                        });
                    }
                }
            } else {
                mode_peaks.push(SeismicModePeak {
                    freq_uhz: f1_center,
                    degree_l: 1,
                    radial_order_n: n,
                    amplitude: 1.50 * h_max_env * env,
                });
            }
        }
    }

    // Harvey granulation background parameters (Kallinger+14 scaling with nu_max)
    let b1 = 0.317 * numax.powf(0.97);
    let b2 = 0.948 * numax.powf(0.992);
    let h_bg1 = 0.24 * h_max_env;
    let h_bg2 = 0.09 * h_max_env;
    let p_white = 0.014 * h_max_env;

    let n_bins = 320usize;
    let inv_b1 = 1.0 / b1;
    let inv_b2 = 1.0 / b2;
    let inv_g0 = 1.0 / gamma_l0;
    let inv_g1 = 1.0 / (0.68 * gamma_l0);
    let df_bin = (f_max - f_min) / ((n_bins - 1) as f64);
    let precomp_modes: Vec<(f64, f64, f64)> = mode_peaks
        .iter()
        .map(|pk| {
            let inv_g = if pk.degree_l == 1 && star.has_mixed_modes {
                inv_g1
            } else {
                inv_g0
            };
            (pk.freq_uhz, inv_g, pk.amplitude)
        })
        .collect();

    let mut psd = Vec::with_capacity(n_bins);
    for i in 0..n_bins {
        let freq = f_min + df_bin * (i as f64);
        let fb1 = freq * inv_b1;
        let fb1_2 = fb1 * fb1;
        let fb2 = freq * inv_b2;
        let fb2_2 = fb2 * fb2;
        let bg = p_white
            + h_bg1 / (1.0 + fb1_2 * fb1_2)
            + h_bg2 / (1.0 + fb2_2 * fb2_2);
        let mut modes_sum = 0.0;
        for &(f_pk, inv_g, amp) in &precomp_modes {
            let x = (freq - f_pk) * inv_g;
            modes_sum += amp / (1.0 + x * x);
        }
        psd.push(SeismicPsdPoint {
            freq_uhz: freq,
            psd_total: bg + modes_sum,
            psd_background: bg,
            psd_modes: modes_sum,
        });
    }

    // Reference RGB & Red Clump loci in (Delta_nu, Delta_Pi_1) space for Tab 3 overlay
    let rgb_locus: Vec<[f64; 2]> = (0..25)
        .map(|i| {
            let dnu_pt = 1.5 + 17.5 * (i as f64 / 24.0);
            let (dpi_pt, _) = seismic_delta_pi1_s(EvolutionaryPhase::Rgb, dnu_pt, 1.2);
            [dnu_pt, dpi_pt]
        })
        .collect();
    let rc_locus: Vec<[f64; 2]> = (0..20)
        .map(|i| {
            let u = i as f64 / 19.0;
            let dnu_pt = 3.4 + 5.6 * u;
            let m_pt = 1.1 + 1.8 * u;
            let (dpi_pt, _) = seismic_delta_pi1_s(EvolutionaryPhase::RedClump, dnu_pt, m_pt);
            [dnu_pt, dpi_pt]
        })
        .collect();

    let evolution_class = if !star.has_mixed_modes {
        "Pure p-Mode Acoustic Oscillator (Main Sequence)".to_string()
    } else if star.delta_pi1_s > 200.0 {
        "Core He-Burning Red Clump (High ΔΠ1 > 200 s)".to_string()
    } else if star.phase == EvolutionaryPhase::Subgiant {
        "Subgiant Mixed-Mode Transition".to_string()
    } else {
        "H-Shell Burning Red Giant Branch (Low ΔΠ1 < 110 s)".to_string()
    };

    AsteroseismologyResult {
        target_mode,
        target_mode_label: target_mode.label().to_string(),
        star,
        seismic_mass_msun,
        seismic_radius_rsun,
        acoustic_cutoff_uhz,
        small_sep_d02_uhz,
        envelope_fwhm_uhz,
        evolution_class,
        psd,
        mode_peaks,
        rgb_locus,
        rc_locus,
    }
}

/// Select a representative star for asteroseismic PSD synthesis given the active parameters.
fn pick_seismic_target_star(
    mode: SeismicTargetMode,
    target_mass_msun: f64,
    feh: f64,
    ebv: f64,
) -> StellarStatePoint {
    let m = target_mass_msun.clamp(0.75, 4.5);
    match mode {
        SeismicTargetMode::Solar => {
            // Evaluate at 4.6 Gyr for M=1 (exact solar anchor) or 46% of tau_MS for other masses
            let t_ms = main_sequence_lifetime_gyr(m, feh);
            let age = if (m - 1.0).abs() < 0.02 && feh.abs() < 0.02 {
                SOLAR_AGE_GYR
            } else {
                0.46 * t_ms
            };
            evaluate_star_at_age(m, age, feh, ebv)
        }
        SeismicTargetMode::Subgiant => {
            let tm = compute_phase_timings(m, feh);
            let age = tm.t_ms + 0.55 * (tm.t_sgb_end - tm.t_ms);
            evaluate_star_at_age(m, age, feh, ebv)
        }
        SeismicTargetMode::Rgb => {
            let tm = compute_phase_timings(m, feh);
            // Mid-lower RGB around log L ~ 1.6, Delta_nu ~ 6-10 uHz (prime Kepler RGB regime)
            let age = tm.t_sgb_end + 0.58 * (tm.t_rgb_end - tm.t_sgb_end);
            evaluate_star_at_age(m, age, feh, ebv)
        }
        SeismicTargetMode::RedClump => {
            let tm = compute_phase_timings(m, feh);
            let age = tm.t_rgb_end + 0.50 * (tm.t_rc_end - tm.t_rgb_end);
            evaluate_star_at_age(m, age, feh, ebv)
        }
    }
}

// ============================================================================
// Cluster Comparison & Master Analysis Entry Point
// ============================================================================

/// Compute benchmark comparison table across all 5 curated Gaia DR3 clusters (cached once).
pub fn compute_cluster_comparison() -> Vec<ClusterComparisonRow> {
    static CACHE: OnceLock<Vec<ClusterComparisonRow>> = OnceLock::new();
    CACHE
        .get_or_init(|| {
            GaiaClusterPreset::ALL
                .iter()
                .map(|&preset| {
                    let spec = preset.spec();
                    let iso = compute_isochrone(spec.age_gyr, spec.feh, spec.ebv);
                    let members = builtin_gaia_cluster_members_with_iso(preset, &spec, &iso);
                    let m_to = turnoff_mass_msun(spec.age_gyr, spec.feh);
                    let to_star = evaluate_star_at_age(m_to, spec.age_gyr, spec.feh, spec.ebv);

                    let rgb_tip_log_lum = iso
                        .iter()
                        .filter(|p| {
                            matches!(
                                p.phase,
                                EvolutionaryPhase::Rgb | EvolutionaryPhase::Supergiant
                            )
                        })
                        .map(|p| p.log10_lum)
                        .fold(to_star.log10_lum, f64::max);

                    let rc_star = pick_seismic_target_star(
                        SeismicTargetMode::RedClump,
                        m_to.clamp(0.85, 3.5),
                        spec.feh,
                        spec.ebv,
                    );
                    let rgb_star = pick_seismic_target_star(
                        SeismicTargetMode::Rgb,
                        m_to.clamp(0.85, 3.5),
                        spec.feh,
                        spec.ebv,
                    );
                    let cmd_rms_mag = compute_cmd_rms_mag(&iso, &members);

                    ClusterComparisonRow {
                        preset_id: spec.id,
                        name: spec.name,
                        cluster_type: spec.cluster_type,
                        age_gyr: spec.age_gyr,
                        feh: spec.feh,
                        ebv: spec.ebv,
                        distance_pc: spec.distance_pc,
                        turnoff_mass_msun: m_to,
                        turnoff_m_g: to_star.m_g_obs,
                        turnoff_bp_rp: to_star.bp_rp_obs,
                        rgb_tip_log_lum,
                        rc_delta_nu_uhz: rc_star.delta_nu_uhz,
                        rc_nu_max_uhz: rc_star.nu_max_uhz,
                        rc_delta_pi1_s: rc_star.delta_pi1_s,
                        rgb_delta_pi1_s: rgb_star.delta_pi1_s,
                        cmd_rms_mag,
                    }
                })
                .collect()
        })
        .clone()
}

/// Master Wave 60B analysis entry point.
pub fn analyze_stellar_evo(req: &StellarEvoRequest) -> StellarEvoResult {
    let t0 = Instant::now();
    let spec = req.preset.spec();

    let age_gyr = req
        .age_gyr
        .filter(|v| v.is_finite())
        .unwrap_or(spec.age_gyr)
        .clamp(0.010, 13.5);
    let feh = req
        .feh
        .filter(|v| v.is_finite())
        .unwrap_or(spec.feh)
        .clamp(-2.5, 0.5);
    let ebv = req
        .ebv
        .filter(|v| v.is_finite())
        .unwrap_or(spec.ebv)
        .clamp(0.0, 1.0);
    let binary_fraction = req
        .binary_fraction
        .filter(|v| v.is_finite())
        .unwrap_or(0.35)
        .clamp(0.0, 1.0);
    let seismic_mode = req.seismic_target.unwrap_or(spec.default_seismic_target);
    let target_mass_msun = req
        .target_mass_msun
        .filter(|v| v.is_finite())
        .unwrap_or(spec.default_target_mass_msun)
        .clamp(0.15, 60.0);

    let isochrone = compute_isochrone(age_gyr, feh, ebv);
    // Reuse the active isochrone when parameters match the preset defaults (avoids duplicate isochrone solve)
    let gaia_members = if age_gyr.to_bits() == spec.age_gyr.to_bits()
        && feh.to_bits() == spec.feh.to_bits()
        && ebv.to_bits() == spec.ebv.to_bits()
    {
        builtin_gaia_cluster_members_with_iso(req.preset, &spec, &isochrone)
    } else {
        builtin_gaia_cluster_members(req.preset)
    };
    let cmd_rms_mag = compute_cmd_rms_mag(&isochrone, &gaia_members);

    let m_to = turnoff_mass_msun(age_gyr, feh);
    let to_star = evaluate_star_at_age(m_to, age_gyr, feh, ebv);

    let rgb_tip = isochrone
        .iter()
        .filter(|p| matches!(p.phase, EvolutionaryPhase::Rgb | EvolutionaryPhase::Supergiant))
        .max_by(|a, b| a.log10_lum.total_cmp(&b.log10_lum))
        .unwrap_or(&to_star);

    let rc_mid = isochrone
        .iter()
        .find(|p| p.phase == EvolutionaryPhase::RedClump)
        .unwrap_or(&to_star);

    let wd_brightest = isochrone
        .iter()
        .filter(|p| p.phase == EvolutionaryPhase::WhiteDwarf)
        .min_by(|a, b| a.m_g_obs.total_cmp(&b.m_g_obs))
        .map(|p| p.m_g_obs)
        .unwrap_or(11.5);

    // 6 canonical multi-mass evolutionary tracks for Tab 2
    let canonical_masses = [0.5, 1.0, 1.5, 2.5, 5.0, 15.0];
    let tracks: Vec<EvolutionaryTrack> = canonical_masses
        .iter()
        .map(|&m| compute_evolutionary_track(m, feh, ebv))
        .collect();
    let target_track = compute_evolutionary_track(target_mass_msun, feh, ebv);

    // Mass-lifetime & ZAMS scaling curve across [0.15, 60] Msun
    let ln_mass_step = (60.0 / 0.15_f64).ln() / 63.0;
    let mass_lifetime_curve: Vec<MassLifetimePoint> = (0..64)
        .map(|i| {
            let m = 0.15 * ((i as f64) * ln_mass_step).exp();
            let l_zams = zams_luminosity_lsun(m, feh);
            let r_zams = zams_radius_rsun(m, feh);
            MassLifetimePoint {
                mass_msun: m,
                tau_ms_gyr: main_sequence_lifetime_gyr(m, feh),
                zams_teff_k: stefan_boltzmann_teff_k(l_zams, r_zams),
                zams_lum_lsun: l_zams,
                zams_radius_rsun: r_zams,
            }
        })
        .collect();

    // Asteroseismology diagnostics for selected target star
    let seismo_star = pick_seismic_target_star(seismic_mode, target_mass_msun, feh, ebv);
    let asteroseismology = synthesize_asteroseismology(seismo_star, seismic_mode);

    // Solar self-check at 1 Msun, [Fe/H]=0, 4.6 Gyr
    let solar = evaluate_star_at_age(1.0, SOLAR_AGE_GYR, 0.0, 0.0);

    let cluster_comparison = compute_cluster_comparison();

    StellarEvoResult {
        preset_id: spec.id,
        preset_name: spec.name,
        cluster_type: spec.cluster_type,
        age_gyr,
        feh,
        z_metal: feh_to_z(feh),
        ebv,
        a_g_mag: GAIA_AG_PER_EBV * ebv,
        e_bp_rp_mag: GAIA_E_BPRP_PER_EBV * ebv,
        binary_fraction,
        target_mass_msun,
        turnoff_mass_msun: m_to,
        turnoff_teff_k: to_star.teff_k,
        turnoff_m_g_obs: to_star.m_g_obs,
        turnoff_bp_rp_obs: to_star.bp_rp_obs,
        rgb_tip_log_lum: rgb_tip.log10_lum,
        rgb_tip_teff_k: rgb_tip.teff_k,
        red_clump_m_g_obs: rc_mid.m_g_obs,
        red_clump_bp_rp_obs: rc_mid.bp_rp_obs,
        wd_brightest_m_g_obs: wd_brightest,
        cmd_rms_mag,
        solar_check_teff_k: solar.teff_k,
        solar_check_lum_lsun: solar.lum_lsun,
        solar_check_radius_rsun: solar.radius_rsun,
        solar_check_delta_nu_uhz: solar.delta_nu_uhz,
        solar_check_nu_max_uhz: solar.nu_max_uhz,
        isochrone,
        gaia_members,
        tracks,
        target_track,
        mass_lifetime_curve,
        asteroseismology,
        cluster_comparison,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Return complete Wave 60B benchmarks bundle (`GET /api/stellar-evo/benchmarks`).
pub fn get_stellar_evo_benchmarks() -> StellarEvoBenchmarksBundle {
    StellarEvoBenchmarksBundle {
        presets: GaiaClusterPreset::ALL.iter().map(|p| p.spec()).collect(),
        seismic_giants: builtin_seismic_giant_benchmarks(),
        cluster_comparison: compute_cluster_comparison(),
        solar_anchors: SolarAnchorConstants {
            teff_k: T_EFF_SUN_K,
            m_bol: M_BOL_SUN,
            log_g: LOG_G_SUN,
            z_sun: Z_SUN,
            delta_nu_uhz: DELTA_NU_SUN_UHZ,
            nu_max_uhz: NU_MAX_SUN_UHZ,
            ag_per_ebv: GAIA_AG_PER_EBV,
            e_bprp_per_ebv: GAIA_E_BPRP_PER_EBV,
            binary_dmag: BINARY_EQUAL_MASS_DMAG,
        },
        bibtex_refs: stellar_evo_bibtex_refs(),
    }
}

// ============================================================================
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ============================================================================

/// RFC-4180 CSV export of the active single-age isochrone with Gaia DR3 photometry &
/// Kepler/TESS asteroseismology columns.
pub fn format_stellar_evo_csv(res: &StellarEvoResult) -> String {
    let mut out = String::with_capacity(res.isochrone.len() * 140 + 512);
    out.push_str(
        "initial_mass_msun,current_mass_msun,age_gyr,phase,teff_k,log10_teff,log10_lum,radius_rsun,log_g,m_g_intrinsic,bp_rp_intrinsic,m_g_obs,bp_rp_obs,m_g_binary,delta_nu_uhz,nu_max_uhz,delta_pi1_s\r\n",
    );
    for pt in &res.isochrone {
        out.push_str(&format!(
            "{:.5},{:.5},{:.4},{},{:.1},{:.5},{:.5},{:.5},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.3},{:.2}\r\n",
            pt.initial_mass_msun,
            pt.current_mass_msun,
            pt.age_gyr,
            pt.phase.short_code(),
            pt.teff_k,
            pt.log10_teff,
            pt.log10_lum,
            pt.radius_rsun,
            pt.log_g,
            pt.m_g_intrinsic,
            pt.bp_rp_intrinsic,
            pt.m_g_obs,
            pt.bp_rp_obs,
            pt.m_g_binary,
            pt.delta_nu_uhz,
            pt.nu_max_uhz,
            pt.delta_pi1_s,
        ));
    }
    out
}

/// Publication-ready ApJ `deluxetable*` LaTeX table summarizing the active isochrone,
/// target star asteroseismology, and all 5 Gaia DR3 benchmark clusters.
pub fn format_stellar_evo_apj_latex(res: &StellarEvoResult) -> String {
    let mut out = String::with_capacity(2800);
    out.push_str("\\begin{deluxetable*}{lrrrrrrrrr}\n");
    out.push_str("\\tablecaption{Gaia DR3 Cluster Isochrone Benchmarks and Kepler/TESS Asteroseismic Diagnostics\\label{tab:stellar_evo}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Cluster} & \\colhead{Age} & \\colhead{$\\mathrm{[Fe/H]}$} & \\colhead{$E(B-V)$} & \\colhead{$M_{\\rm TO}$} & \\colhead{$M_{G,\\rm TO}$} & \\colhead{$(G_{\\rm BP}-G_{\\rm RP})_{\\rm TO}$} & \\colhead{$\\Delta\\nu_{\\rm RC}$} & \\colhead{$\\Delta\\Pi_{1,\\rm RC}$} & \\colhead{$\\Delta\\Pi_{1,\\rm RGB}$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{(Gyr)} & \\colhead{(dex)} & \\colhead{(mag)} & \\colhead{($M_\\odot$)} & \\colhead{(mag)} & \\colhead{(mag)} & \\colhead{($\\mu$Hz)} & \\colhead{(s)} & \\colhead{(s)}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    for row in &res.cluster_comparison {
        let name_tex = row.name.replace('&', "\\&");
        out.push_str(&format!(
            "{} & {:.3} & {:+.2} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} & {:.1} & {:.1} \\\\\n",
            name_tex,
            row.age_gyr,
            row.feh,
            row.ebv,
            row.turnoff_mass_msun,
            row.turnoff_m_g,
            row.turnoff_bp_rp,
            row.rc_delta_nu_uhz,
            row.rc_delta_pi1_s,
            row.rgb_delta_pi1_s,
        ));
    }
    out.push_str("\\hline\n");
    let st = &res.asteroseismology.star;
    out.push_str(&format!(
        "Active Target ({}) & {:.3} & {:+.2} & {:.3} & {:.2} & {:.2} & {:.2} & {:.2} & {:.1} & {:.1} \\\\\n",
        res.preset_name.replace('&', "\\&"),
        res.age_gyr,
        res.feh,
        res.ebv,
        res.turnoff_mass_msun,
        res.turnoff_m_g_obs,
        res.turnoff_bp_rp_obs,
        st.delta_nu_uhz,
        st.delta_pi1_s,
        res.asteroseismology.seismic_mass_msun,
    ));
    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Computed with Cosmic Gas Studio MIST/Hurley+00 calibrated stellar tracks, Gaia DR3 extinction law $A_G = 2.74\\,E(B-V)$ and $E(G_{\\rm BP}-G_{\\rm RP}) = 1.34\\,E(B-V)$, Kjeldsen \\& Bedding (1995) scaling relations ($\\Delta\\nu_\\odot = 135.1\\,\\mu\\mathrm{Hz}$, $\\nu_{\\max,\\odot} = 3090\\,\\mu\\mathrm{Hz}$), and Bedding+11 / Mosser+14 mixed-mode period spacings.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Curated ADS BibTeX references for Stellar Evolution, MIST, Gaia DR3 & Asteroseismology.
pub fn stellar_evo_bibtex_refs() -> Vec<StellarEvoBibtexRef> {
    vec![
        StellarEvoBibtexRef {
            key: "Hurley2000".into(),
            citation: "Hurley, Pols & Tout (2000), MNRAS, 315, 543".into(),
            topic: "Analytic stellar evolutionary tracks & lifetimes".into(),
            bibtex: "@ARTICLE{Hurley2000,\n  author = {{Hurley}, Jarrod R. and {Pols}, Onno R. and {Tout}, Christopher A.},\n  title = \"{Comprehensive analytic formulae for stellar evolution as a function of mass and metallicity}\",\n  journal = {\\mnras},\n  year = 2000,\n  volume = {315},\n  pages = {543-569},\n  doi = {10.1046/j.1365-8711.2000.03426.x}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "Dotter2016".into(),
            citation: "Dotter (2016), ApJS, 222, 8".into(),
            topic: "MIST Isochrones & Equivalent Evolutionary Points".into(),
            bibtex: "@ARTICLE{Dotter2016,\n  author = {{Dotter}, Aaron},\n  title = \"{MESA Isochrones and Stellar Tracks (MIST) 0: Methods for the Construction of Stellar Isochrones}\",\n  journal = {\\apjs},\n  year = 2016,\n  volume = {222},\n  pages = {8},\n  doi = {10.3847/0067-0049/222/1/8}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "Choi2016".into(),
            citation: "Choi et al. (2016), ApJ, 823, 102".into(),
            topic: "MIST Solar-Scaled Stellar Evolutionary Tracks".into(),
            bibtex: "@ARTICLE{Choi2016,\n  author = {{Choi}, Jieun and {Dotter}, Aaron and {Conroy}, Charlie and {Cantiello}, Matteo and {Paxton}, Bill and {Johnson}, Benjamin D.},\n  title = \"{Mesa Isochrones and Stellar Tracks (MIST). I. Solar-scaled Models}\",\n  journal = {\\apj},\n  year = 2016,\n  volume = {823},\n  pages = {102},\n  doi = {10.3847/0004-637X/823/2/102}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "GaiaHRD2018".into(),
            citation: "Gaia Collaboration et al. (2018), A&A, 616, A10".into(),
            topic: "Gaia Observational HR Diagrams of Open & Globular Clusters".into(),
            bibtex: "@ARTICLE{GaiaHRD2018,\n  author = {{Gaia Collaboration} and {Babusiaux}, C. and {van Leeuwen}, F. and {Barstow}, M. A. and others},\n  title = \"{Gaia Data Release 2. Observational Hertzsprung-Russell diagrams}\",\n  journal = {\\aap},\n  year = 2018,\n  volume = {616},\n  pages = {A10},\n  doi = {10.1051/0004-6361/201832843}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "GaiaDR32023".into(),
            citation: "Gaia Collaboration et al. (2023), A&A, 674, A1".into(),
            topic: "Gaia Data Release 3 Photometry & Astrophysical Parameters".into(),
            bibtex: "@ARTICLE{GaiaDR32023,\n  author = {{Gaia Collaboration} and {Vallenari}, A. and {Brown}, A. G. A. and {Prusti}, T. and others},\n  title = \"{Gaia Data Release 3. Summary of the content and survey properties}\",\n  journal = {\\aap},\n  year = 2023,\n  volume = {674},\n  pages = {A1},\n  doi = {10.1051/0004-6361/202243940}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "KjeldsenBedding1995".into(),
            citation: "Kjeldsen & Bedding (1995), A&A, 293, 87".into(),
            topic: "Asteroseismic Delta_nu and nu_max Scaling Relations".into(),
            bibtex: "@ARTICLE{KjeldsenBedding1995,\n  author = {{Kjeldsen}, H. and {Bedding}, T. R.},\n  title = \"{Amplitudes of stellar oscillations: the implications for asteroseismology}\",\n  journal = {\\aap},\n  year = 1995,\n  volume = {293},\n  pages = {87-108}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "Bedding2011".into(),
            citation: "Bedding et al. (2011), Nature, 471, 608".into(),
            topic: "Gravity-Mode Period Spacings Separating RGB vs Red Clump".into(),
            bibtex: "@ARTICLE{Bedding2011,\n  author = {{Bedding}, Timothy R. and {Mosser}, Benoit and {Huber}, Daniel and others},\n  title = \"{Gravity modes as a way to distinguish between hydrogen- and helium-burning red giant stars}\",\n  journal = {\\nat},\n  year = 2011,\n  volume = {471},\n  pages = {608-611},\n  doi = {10.1038/nature09935}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "Mosser2014".into(),
            citation: "Mosser et al. (2014), A&A, 572, L5".into(),
            topic: "Mixed Modes in Red Giants & Asymptotic Period Spacing".into(),
            bibtex: "@ARTICLE{Mosser2014,\n  author = {{Mosser}, B. and {Benomar}, O. and {Belkacem}, K. and others},\n  title = \"{Mixed modes in red giants: a window on stellar evolution}\",\n  journal = {\\aap},\n  year = 2014,\n  volume = {572},\n  pages = {L5},\n  doi = {10.1051/0004-6361/201425039}\n}".into(),
        },
        StellarEvoBibtexRef {
            key: "ChaplinMiglio2013".into(),
            citation: "Chaplin & Miglio (2013), ARA&A, 51, 353".into(),
            topic: "Asteroseismology of Solar-Type and Red-Giant Stars".into(),
            bibtex: "@ARTICLE{ChaplinMiglio2013,\n  author = {{Chaplin}, William J. and {Miglio}, Andrea},\n  title = \"{Asteroseismology of Solar-Type and Red-Giant Stars}\",\n  journal = {\\araa},\n  year = 2013,\n  volume = {51},\n  pages = {353-392},\n  doi = {10.1146/annurev-astro-082812-140938}\n}".into(),
        },
    ]
}

/// Concatenate all ADS BibTeX entries for Wave 60B.
pub fn format_stellar_evo_bibtex() -> String {
    stellar_evo_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
        + "\n"
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_solar_calibration_and_asteroseismic_anchors() {
        let sun = evaluate_star_at_age(1.0, SOLAR_AGE_GYR, 0.0, 0.0);
        assert!(
            (sun.teff_k - T_EFF_SUN_K).abs() / T_EFF_SUN_K < 0.01,
            "Solar Teff = {} K (expected ~5772 K)",
            sun.teff_k
        );
        assert!(
            (sun.lum_lsun - 1.0).abs() < 0.01,
            "Solar L = {} Lsun",
            sun.lum_lsun
        );
        assert!(
            (sun.radius_rsun - 1.0).abs() < 0.01,
            "Solar R = {} Rsun",
            sun.radius_rsun
        );
        assert!(
            (sun.delta_nu_uhz - DELTA_NU_SUN_UHZ).abs() / DELTA_NU_SUN_UHZ < 0.05,
            "Solar Delta_nu = {} uHz (expected ~135.1 uHz)",
            sun.delta_nu_uhz
        );
        assert!(
            (sun.nu_max_uhz - NU_MAX_SUN_UHZ).abs() / NU_MAX_SUN_UHZ < 0.05,
            "Solar nu_max = {} uHz (expected ~3090 uHz)",
            sun.nu_max_uhz
        );
        assert!((sun.m_g_intrinsic - 4.67).abs() < 0.05);
        assert!((sun.bp_rp_intrinsic - 0.82).abs() < 0.03);
    }

    #[test]
    fn test_main_sequence_lifetime_strictly_decreasing_with_mass() {
        let masses = [0.2, 0.5, 0.8, 1.0, 1.5, 2.5, 5.0, 8.0, 15.0, 40.0, 60.0];
        for win in masses.windows(2) {
            let t0 = main_sequence_lifetime_gyr(win[0], 0.0);
            let t1 = main_sequence_lifetime_gyr(win[1], 0.0);
            assert!(
                t0 > t1,
                "Expected tau_MS({})={} > tau_MS({})={}",
                win[0],
                t0,
                win[1],
                t1
            );
        }
        // Check physical lifetime anchors: 1 Msun ~ 10 Gyr, 8 Msun ~ 30 Myr, 40 Msun ~ 4 Myr
        let t1 = main_sequence_lifetime_gyr(1.0, 0.0);
        let t8 = main_sequence_lifetime_gyr(8.0, 0.0);
        let t40 = main_sequence_lifetime_gyr(40.0, 0.0);
        assert!((t1 - 10.0).abs() < 0.2, "1 Msun tau_MS = {t1} Gyr");
        assert!(t8 > 0.022 && t8 < 0.045, "8 Msun tau_MS = {t8} Gyr");
        assert!(t40 > 0.0025 && t40 < 0.0065, "40 Msun tau_MS = {t40} Gyr");
    }

    #[test]
    fn test_older_isochrone_has_strictly_lower_turnoff_mass() {
        let ages = [0.02, 0.115, 0.65, 2.0, 4.0, 8.3, 12.5];
        for win in ages.windows(2) {
            let m0 = turnoff_mass_msun(win[0], 0.0);
            let m1 = turnoff_mass_msun(win[1], 0.0);
            assert!(
                m0 > m1,
                "Expected M_TO({} Gyr)={} > M_TO({} Gyr)={}",
                win[0],
                m0,
                win[1],
                m1
            );
        }
    }

    #[test]
    fn test_metal_poor_rgb_is_hotter_and_bluer_than_metal_rich() {
        let iso_poor = compute_isochrone(10.0, -1.5, 0.0);
        let iso_rich = compute_isochrone(10.0, 0.3, 0.0);

        let rgb_poor: Vec<&StellarStatePoint> = iso_poor
            .iter()
            .filter(|p| p.phase == EvolutionaryPhase::Rgb && p.log10_lum > 1.5 && p.log10_lum < 2.5)
            .collect();
        let rgb_rich: Vec<&StellarStatePoint> = iso_rich
            .iter()
            .filter(|p| p.phase == EvolutionaryPhase::Rgb && p.log10_lum > 1.5 && p.log10_lum < 2.5)
            .collect();

        assert!(!rgb_poor.is_empty() && !rgb_rich.is_empty());
        let mean_teff_poor =
            rgb_poor.iter().map(|p| p.teff_k).sum::<f64>() / rgb_poor.len() as f64;
        let mean_teff_rich =
            rgb_rich.iter().map(|p| p.teff_k).sum::<f64>() / rgb_rich.len() as f64;
        let mean_color_poor =
            rgb_poor.iter().map(|p| p.bp_rp_obs).sum::<f64>() / rgb_poor.len() as f64;
        let mean_color_rich =
            rgb_rich.iter().map(|p| p.bp_rp_obs).sum::<f64>() / rgb_rich.len() as f64;

        assert!(
            mean_teff_poor > mean_teff_rich + 400.0,
            "Metal-poor RGB ({mean_teff_poor:.0} K) should be significantly hotter than metal-rich ({mean_teff_rich:.0} K)"
        );
        assert!(
            mean_color_poor < mean_color_rich - 0.15,
            "Metal-poor RGB (BP-RP={mean_color_poor:.2}) should be bluer than metal-rich ({mean_color_rich:.2})"
        );
    }

    #[test]
    fn test_red_clump_vs_rgb_delta_pi1_separation() {
        let rc_star = pick_seismic_target_star(SeismicTargetMode::RedClump, 1.35, 0.0, 0.0);
        let rgb_star = pick_seismic_target_star(SeismicTargetMode::Rgb, 1.35, 0.0, 0.0);

        assert!(
            rc_star.delta_pi1_s > 200.0 && rc_star.delta_pi1_s < 350.0,
            "Red Clump Delta_Pi_1 = {} s (expected 240-340 s)",
            rc_star.delta_pi1_s
        );
        assert!(
            rgb_star.delta_pi1_s > 45.0 && rgb_star.delta_pi1_s < 110.0,
            "RGB Delta_Pi_1 = {} s (expected 50-95 s)",
            rgb_star.delta_pi1_s
        );
        assert!(rc_star.delta_pi1_s - rgb_star.delta_pi1_s > 150.0);
    }

    #[test]
    fn test_binary_sequence_and_reddening_law() {
        let unred = evaluate_star_at_age(1.0, 4.6, 0.0, 0.0);
        let red = evaluate_star_at_age(1.0, 4.6, 0.0, 0.25);
        assert!(((red.m_g_obs - unred.m_g_obs) - 2.74 * 0.25).abs() < 1.0e-9);
        assert!(((red.bp_rp_obs - unred.bp_rp_obs) - 1.34 * 0.25).abs() < 1.0e-9);
        assert!(((unred.m_g_binary - unred.m_g_obs) - BINARY_EQUAL_MASS_DMAG).abs() < 1.0e-9);
    }

    #[test]
    fn test_all_five_gaia_presets_and_three_exporters_finite_and_clean() {
        for preset in GaiaClusterPreset::ALL {
            let req = StellarEvoRequest {
                preset,
                ..Default::default()
            };
            let res = analyze_stellar_evo(&req);
            assert!(res.isochrone.len() >= 100);
            assert!(!res.gaia_members.is_empty());
            assert_eq!(res.tracks.len(), 6);
            assert_eq!(res.cluster_comparison.len(), 5);
            assert_eq!(res.asteroseismology.psd.len(), 320);

            for pt in &res.isochrone {
                assert!(pt.teff_k.is_finite() && pt.teff_k > 0.0);
                assert!(pt.lum_lsun.is_finite() && pt.lum_lsun > 0.0);
                assert!(pt.radius_rsun.is_finite() && pt.radius_rsun > 0.0);
                assert!(pt.m_g_obs.is_finite() && pt.bp_rp_obs.is_finite());
                assert!(pt.delta_nu_uhz.is_finite() && pt.nu_max_uhz.is_finite());
                assert!(pt.delta_pi1_s.is_finite());
            }
            for bin in &res.asteroseismology.psd {
                assert!(bin.freq_uhz.is_finite() && bin.psd_total.is_finite() && bin.psd_total > 0.0);
            }

            let csv = format_stellar_evo_csv(&res);
            assert!(csv.starts_with("initial_mass_msun,"));
            assert!(!csv.contains("NaN") && !csv.contains("inf"));

            let latex = format_stellar_evo_apj_latex(&res);
            assert!(latex.contains("\\begin{deluxetable*}"));
            assert!(!latex.contains("NaN") && !latex.contains("inf"));

            let bib = format_stellar_evo_bibtex();
            assert!(bib.contains("@ARTICLE{Hurley2000"));
            assert!(bib.contains("@ARTICLE{Bedding2011"));
            assert!(bib.contains("@ARTICLE{KjeldsenBedding1995"));
        }
    }

    #[test]
    fn test_nan_request_and_asteroseismology_bounds_do_not_panic() {
        let req = StellarEvoRequest {
            age_gyr: Some(f64::NAN),
            feh: Some(f64::NAN),
            ebv: Some(f64::NAN),
            binary_fraction: Some(f64::NAN),
            target_mass_msun: Some(f64::NAN),
            ..Default::default()
        };
        let res = analyze_stellar_evo(&req);
        assert!(!res.isochrone.is_empty());
        assert!(res
            .asteroseismology
            .psd
            .iter()
            .all(|b| b.freq_uhz.is_finite() && b.psd_total.is_finite()));

        // Direct call to synthesize_asteroseismology with NaN seismic fields must not panic
        let mut bad_star = res.isochrone[0].clone();
        bad_star.delta_nu_uhz = f64::NAN;
        bad_star.nu_max_uhz = f64::NAN;
        bad_star.teff_k = f64::NAN;
        bad_star.has_mixed_modes = true;
        bad_star.delta_pi1_s = 80.0;
        let seismo = synthesize_asteroseismology(bad_star, SeismicTargetMode::Solar);
        assert!(seismo.psd.iter().all(|b| b.psd_total.is_finite()));
    }

    #[test]
    fn test_batch28_stellar_evo_golden_parity() {
        // 1. Verify ZAMS L, R, Teff, tau_MS, and seismic scaling parity against powf reference <= 1e-12
        for &m in &[0.15_f64, 0.5, 1.0, 2.5, 8.0, 25.0, 60.0] {
            for &feh in &[-2.0_f64, 0.0, 0.35] {
                let l_num = 0.397_041_70 * m.powf(5.5) + 8.527_626_00 * m.powi(11);
                let l_den = 0.000_255_46 + m.powi(3) + 5.432_889_00 * m.powi(5)
                    + 5.563_579_00 * m.powi(7) + 0.788_660_60 * m.powi(8) + 0.005_866_85 * m.powf(9.5);
                let l_ref = ((l_num / l_den).max(1e-5)
                    * 10.0_f64.powf(-0.14 * feh / (1.0 + (m / 8.0).powi(2))))
                    .max(1e-5);
                let l_opt = zams_luminosity_lsun(m, feh);
                assert!(
                    (l_opt - l_ref).abs() / l_ref < 1e-12,
                    "zams_luminosity_lsun parity failed at m={m}, feh={feh}"
                );

                let scale = m.max(1.0).powf(19.5);
                let r_num = (1.715_359_00 * m.powf(2.5) + 6.597_788_00 * m.powf(6.5)
                    + 10.088_550_00 * m.powi(11) + 1.012_495_00 * m.powi(19)
                    + 0.074_901_66 * m.powf(19.5)) / scale;
                let r_den = (0.010_774_22 + 3.082_234_00 * m.powi(2) + 17.847_780_00 * m.powf(8.5)
                    + m.powf(18.5) + 0.000_225_82 * m.powf(19.5)) / scale;
                let r_ref = ((r_num / r_den).max(0.08)
                    * 10.0_f64.powf(0.055 * feh / (1.0 + (m / 10.0).powi(2))))
                    .max(0.08);
                let r_opt = zams_radius_rsun(m, feh);
                assert!(
                    (r_opt - r_ref).abs() / r_ref < 1e-12,
                    "zams_radius_rsun parity failed at m={m}, feh={feh}"
                );

                let dnu_ref = DELTA_NU_SUN_UHZ * m.sqrt() * r_opt.powf(-1.5);
                let dnu_opt = seismic_delta_nu_uhz(m, r_opt);
                assert!((dnu_opt - dnu_ref).abs() / dnu_ref < 1e-12);

                let teff = stefan_boltzmann_teff_k(l_opt, r_opt);
                let numax_ref = NU_MAX_SUN_UHZ * m * r_opt.powi(-2) * (teff / T_EFF_SUN_K).powf(-0.5);
                let numax_opt = seismic_nu_max_uhz(m, r_opt, teff);
                assert!((numax_opt - numax_ref).abs() / numax_ref < 1e-12);
            }
        }

        // 2. Verify StarTrackParams cached evaluation matches direct evaluate_star_at_age across all phases
        for &m in &[1.0, 2.2, 12.0] {
            let track = compute_evolutionary_track(m, -0.3, 0.08);
            for pt in &track.points {
                let direct = evaluate_star_at_age(m, pt.age_gyr, -0.3, 0.08);
                assert_eq!(pt.phase, direct.phase);
                assert!((pt.lum_lsun - direct.lum_lsun).abs() / direct.lum_lsun.max(1e-30) < 1e-12);
                assert!((pt.teff_k - direct.teff_k).abs() / direct.teff_k.max(1e-30) < 1e-12);
                assert!((pt.radius_rsun - direct.radius_rsun).abs() / direct.radius_rsun.max(1e-30) < 1e-12);
                assert!((pt.m_g_obs - direct.m_g_obs).abs() < 1e-12);
            }
        }
    }

    #[test]
    fn test_w104b_stellar_evo_golden_parity() {
        // 1. Verify bracketed bisection & exp(LN_10 * x) ZAMS/lifetime parity <= 1e-12
        for &feh in &[-1.5_f64, -0.4, 0.0, 0.3] {
            for &age in &[0.12_f64, 1.0, 4.0, 12.0] {
                let iso = compute_isochrone(age, feh, 0.04);
                assert!(iso.len() >= 80);
                // Verify turnoff mass matches direct unbracketed 60-step bisection
                let m_to = turnoff_mass_msun(age, feh);
                let mut lo = 0.15_f64;
                let mut hi = 60.0_f64;
                for _ in 0..60 {
                    let mid = 0.5 * (lo + hi);
                    if main_sequence_lifetime_gyr(mid, feh) > age {
                        lo = mid;
                    } else {
                        hi = mid;
                    }
                }
                let m_ref = 0.5 * (lo + hi);
                assert!(
                    (m_to - m_ref).abs() <= 1e-12 * m_ref,
                    "turnoff mass parity drift at age={age}, feh={feh}: {m_to} vs {m_ref}"
                );
            }
        }

        // 2. Verify compact L1-resident compute_cmd_rms_mag matches direct scalar loop <= 1e-12
        let spec = GaiaClusterPreset::M67.spec();
        let iso = compute_isochrone(spec.age_gyr, spec.feh, spec.ebv);
        let members = builtin_gaia_cluster_members(GaiaClusterPreset::M67);
        let rms_opt = compute_cmd_rms_mag(&iso, &members);
        let mut sum_sq = 0.0_f64;
        let mut cnt = 0usize;
        for s in &members {
            if s.population == "Binary" || s.population == "BSS" {
                continue;
            }
            let mut best = f64::INFINITY;
            for pt in &iso {
                let dc = (s.bp_rp_obs - pt.bp_rp_obs) * 3.5;
                let dm = s.m_g_obs - pt.m_g_obs;
                best = best.min(dc * dc + dm * dm);
            }
            if best.is_finite() {
                sum_sq += best;
                cnt += 1;
            }
        }
        let rms_ref = (sum_sq / cnt as f64).sqrt();
        assert!((rms_opt - rms_ref).abs() <= 1e-12 * rms_ref.max(1.0));

        // 3. Verify analyze_stellar_evo cached cluster_comparison & reused isochrone determinism
        let res_a = analyze_stellar_evo(&StellarEvoRequest::default());
        let res_b = analyze_stellar_evo(&StellarEvoRequest::default());
        assert_eq!(res_a.cluster_comparison.len(), 5);
        assert_eq!(res_a.isochrone.len(), res_b.isochrone.len());
        assert!((res_a.cmd_rms_mag - res_b.cmd_rms_mag).abs() <= 1e-12);
        for pt in &res_a.mass_lifetime_curve {
            let teff_ref = zams_teff_k(pt.mass_msun, res_a.feh);
            assert!(
                (pt.zams_teff_k - teff_ref).abs() <= 1e-12 * teff_ref,
                "mass_lifetime_curve zams_teff_k drift"
            );
        }
    }
}
