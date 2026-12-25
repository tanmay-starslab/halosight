//! Multiphase Galactic Outflows, Wind Loading Factors ($\eta_M, \eta_E, \eta_Z, \eta_p$),
//! Bernoulli Escape/Fountain Diagnostics & Down-the-Barrel Resonant Spectroscopy (`cgs-core`).
//!
//! Pure-Rust, zero-C-dependency, `rayon`-parallelized feedback & galactic-wind laboratory
//! bridging cosmological/ISM simulations (TNG50 Nelson et al. 2019; TIGRESS Kim et al. 2020;
//! CGOLS Schneider et al. 2020) directly with down-the-barrel UV/optical absorption surveys
//! (HST/COS CLASSY Berg et al. 2022 / Xu et al. 2022; Heckman et al. 2015; Keck/KCWI; VLT/MUSE).

use crate::galaxy_props::{infer_m200c_from_rvir, orthonormal_disk_basis, G_KPC_KMS2_PER_MSUN};
use crate::ionization::{ion_number_density, IonId};
use crate::profiles::{nfw_concentration_c200, nfw_enclosed_fraction};
use crate::projections::MIN_KERNEL_SUPPORT_RCELL;
use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta, SplitMix64};
use crate::voigt::{faddeeva_voigt_h, frequency_offset, line_in_frequency};
use crate::xray::cell_volume_kpc3;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, SQRT_2, TAU};
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS / Astrophysical)
// ---------------------------------------------------------------------------

/// Boltzmann constant $k_B$ [erg K^-1].
pub const K_BOLTZ_CGS: f64 = 1.380_649e-16;
/// Proton mass $m_p$ [g].
pub const M_PROTON_CGS: f64 = 1.672_621_923_69e-24;
/// Unified atomic mass unit $u$ [g] (CODATA 2018, matching `voigt::AMU_G`).
pub const AMU_G: f64 = 1.660_539_066_60e-24;
/// Solar mass [g].
pub const M_SUN_G: f64 = crate::cosmology::MSUN_G;
/// Julian year [s].
pub const SEC_PER_YR: f64 = 3.155_76e7;
/// Centimeters per kiloparsec.
pub const CM_PER_KPC: f64 = 3.085_677_581_491_367e21;
/// Speed of light [km/s].
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Conversion factor from $(M_\odot\,\mathrm{km\,s^{-1}} / \mathrm{kpc})$ to $M_\odot\,\mathrm{yr}^{-1}$.
pub const KMS_OVER_KPC_TO_YR_INV: f64 = (1.0e5 / CM_PER_KPC) * SEC_PER_YR; // 1.022712165e-9 yr^-1
/// Conversion factor from $(M_\odot\,\mathrm{yr}^{-1})\,(\mathrm{km\,s^{-1}})^2$ to $\mathrm{erg\,s^{-1}}$.
pub const MSUN_YR_KMS2_TO_ERG_S: f64 = (M_SUN_G / SEC_PER_YR) * 1.0e10; // 6.30108e35 erg/s
/// Supernova energy injection per unit SFR: $10^{51}\,\mathrm{erg}$ per $100\,M_\odot$ formed
/// ($\epsilon_{\rm SN} = 10^{49}\,\mathrm{erg}\,M_\odot^{-1} = 3.16881 \times 10^{41}\,\mathrm{erg\,s^{-1}}\,(M_\odot\,\mathrm{yr}^{-1})^{-1}$).
pub const EPSILON_SN_ERG_S_PER_MSUN_YR: f64 = 1.0e49 / SEC_PER_YR;
/// Canonical terminal SN momentum per stellar mass formed $p_\star / m_\star$ [km/s] (Kim & Ostriker 2015; Kim+20).
pub const P_STAR_OVER_M_STAR_KMS: f64 = 3000.0;
/// Canonical solar metallicity mass fraction $Z_\odot$ matching `GasSnapshot::metallicity_zsun` normalization (`0.0127`).
pub const Z_SOLAR_MASS_FRAC: f64 = crate::snapshot::Z_SOLAR_MASS_FRAC;
/// Nucleosynthetic metal yield per unit stellar mass formed $y_Z$ (Kim et al. 2020).
pub const METAL_YIELD_YZ: f64 = 0.02;
/// Classical electron cross-section prefactor $\frac{\pi e^2}{m_e c} \times 10^{-8}$ [cm^2 km s^-1 / Angstrom]
/// such that $\tau(v) = \sigma_0 f \lambda_{\rm\AA} N_{\rm ion} \frac{H(a, u)}{\sqrt{\pi}\,b_{\rm km/s}}$.
/// Note: $\frac{\pi e^2}{m_e c} = 0.026540\,\mathrm{cm^2\,Hz}$, and $\Delta\nu = \frac{v}{\lambda}$
/// so $\int \sigma\,dv = 0.026540 \times \lambda_{\rm cm} \times 10^{-5} = 2.6540 \times 10^{-15}\,\lambda_{\rm\AA}\,\mathrm{cm^2\,km\,s^{-1}}$.
pub const VOIGT_SIGMA_V_PREFACTOR: f64 = 2.654_017e-15;

/// Canonical 3-phase thermal boundaries [K]:
/// - Cold: $T < 2\times 10^4\,\mathrm{K}$
/// - Warm: $2\times 10^4 \le T < 5\times 10^5\,\mathrm{K}$
/// - Hot:  $T \ge 5\times 10^5\,\mathrm{K}$
pub const T_COLD_WARM_K: f64 = 2.0e4;
pub const T_WARM_HOT_K: f64 = 5.0e5;
/// Fine 4-phase cold/cool split boundary $10^{3.5}\,\mathrm{K}$.
pub const T_MOLECULAR_COOL_K: f64 = 3_162.277_66;

/// Default radial analysis bounds & resolution.
pub const DEFAULT_R_MIN_KPC: f64 = 2.0;
pub const DEFAULT_R_MAX_KPC: f64 = 60.0;
pub const DEFAULT_RADIAL_BINS: usize = 20;
pub const DEFAULT_MAP_SIZE: usize = 72;
pub const DEFAULT_PHASE_BINS: usize = 48;

// ---------------------------------------------------------------------------
// Thermal Phase & DTB Ion Specifications
// ---------------------------------------------------------------------------

/// 3-phase canonical thermal classification.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThermalPhase3 {
    Cold,
    Warm,
    Hot,
}

impl ThermalPhase3 {
    #[inline]
    pub fn classify(temp_k: f64) -> Self {
        if temp_k < T_COLD_WARM_K {
            Self::Cold
        } else if temp_k < T_WARM_HOT_K {
            Self::Warm
        } else {
            Self::Hot
        }
    }
}

/// 4-phase fine thermal classification (Issue #181).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThermalPhase4 {
    ColdMolecular,
    CoolPhotoionized,
    WarmIntermediate,
    HotCoronal,
}

impl ThermalPhase4 {
    #[inline]
    pub fn classify(temp_k: f64) -> Self {
        if temp_k < T_MOLECULAR_COOL_K {
            Self::ColdMolecular
        } else if temp_k < T_COLD_WARM_K {
            Self::CoolPhotoionized
        } else if temp_k < T_WARM_HOT_K {
            Self::WarmIntermediate
        } else {
            Self::HotCoronal
        }
    }
}

/// Supported down-the-barrel (DTB) galactic wind spectroscopic probes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
pub enum DtbIonId {
    #[default]
    #[serde(rename = "MgII")]
    MgII,
    #[serde(rename = "SiII")]
    SiII,
    #[serde(rename = "CIV")]
    CIV,
    #[serde(rename = "OVI")]
    OVI,
    #[serde(rename = "NaID")]
    NaID,
}

pub const ALL_DTB_IONS: [DtbIonId; 5] = [
    DtbIonId::MgII,
    DtbIonId::SiII,
    DtbIonId::CIV,
    DtbIonId::OVI,
    DtbIonId::NaID,
];

/// Atomic transition specification for a down-the-barrel wind probe.
#[derive(Debug, Clone, Copy)]
pub struct DtbIonSpec {
    pub id: DtbIonId,
    pub code: &'static str,
    pub label: &'static str,
    pub transition_label: &'static str,
    pub lambda_blue_ang: f64,
    pub f_osc_blue: f64,
    pub gamma_blue_s: f64,
    pub lambda_red_ang: f64,
    pub f_osc_red: f64,
    pub gamma_red_s: f64,
    pub atomic_mass_amu: f64,
    /// True if the secondary line is a 2:1 resonant doublet partner; false for fine-structure fluorescent emission ($\text{Si II}^* \lambda 1264.74$).
    pub is_resonant_doublet: bool,
    /// Optional fluorescent fine-structure label (e.g. "Si II* 1265").
    pub fluorescent_label: Option<&'static str>,
    /// Velocity separation $\Delta v = c (\lambda_2 - \lambda_1) / \lambda_1$ [km/s].
    pub doublet_sep_kms: f64,
    /// Typical survey instrument reference.
    pub survey_ref: &'static str,
}

impl DtbIonId {
    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw
            .trim()
            .to_ascii_lowercase()
            .replace([' ', '_', '-'], "");
        match key.as_str() {
            "mgii" | "mg2" | "mgii2796" | "mgii27962804" => Some(Self::MgII),
            "siii" | "si2" | "siii1260" | "siii12601265" => Some(Self::SiII),
            "civ" | "c4" | "civ1548" | "civ15481551" => Some(Self::CIV),
            "ovi" | "o6" | "ovi1032" | "ovi10321038" => Some(Self::OVI),
            "naid" | "nai" | "na1" | "nad" | "naid5890" | "na5890" | "naid5892" | "na5892" => {
                Some(Self::NaID)
            }
            _ => None,
        }
    }

    pub const fn spec(self) -> DtbIonSpec {
        match self {
            Self::MgII => DtbIonSpec {
                id: Self::MgII,
                code: "MgII",
                label: "Mg II",
                transition_label: "Mg II 2796 / 2804",
                lambda_blue_ang: 2796.3543,
                f_osc_blue: 0.6155,
                gamma_blue_s: 2.625e8,
                lambda_red_ang: 2803.5315,
                f_osc_red: 0.3058,
                gamma_red_s: 2.595e8,
                atomic_mass_amu: 24.305,
                is_resonant_doublet: true,
                fluorescent_label: None,
                doublet_sep_kms: 769.46,
                survey_ref: "Keck/KCWI & VLT/MUSE",
            },
            Self::SiII => DtbIonSpec {
                id: Self::SiII,
                code: "SiII",
                label: "Si II",
                transition_label: "Si II 1260 + Si II* 1265",
                lambda_blue_ang: 1260.4221,
                f_osc_blue: 1.18, // Morton (2003, ApJS 149, 205) Table 2
                gamma_blue_s: 2.95e9, // Morton (2003, ApJS 149, 205) Table 2
                lambda_red_ang: 1264.7377,
                f_osc_red: 1.09,
                gamma_red_s: 3.04e9, // Morton (2003, ApJS 149, 205) Table 2 (3s^2 3d ^2D_{5/2})
                atomic_mass_amu: 28.085,
                is_resonant_doublet: false,
                fluorescent_label: Some("Si II* 1265"),
                doublet_sep_kms: 1026.5,
                survey_ref: "HST/COS CLASSY (Xu+22)",
            },
            Self::CIV => DtbIonSpec {
                id: Self::CIV,
                code: "CIV",
                label: "C IV",
                transition_label: "C IV 1548 / 1551",
                lambda_blue_ang: 1548.2040, // Morton (2003, ApJS 149, 205) Table 2
                f_osc_blue: 0.1899,
                gamma_blue_s: 2.643e8,
                lambda_red_ang: 1550.7810,
                f_osc_red: 0.09475,
                gamma_red_s: 2.628e8,
                atomic_mass_amu: 12.011,
                is_resonant_doublet: true,
                fluorescent_label: None,
                doublet_sep_kms: 499.01,
                survey_ref: "HST/COS CLASSY & Heckman+15",
            },
            Self::OVI => DtbIonSpec {
                id: Self::OVI,
                code: "OVI",
                label: "O VI",
                transition_label: "O VI 1032 / 1038",
                lambda_blue_ang: 1031.9261,
                f_osc_blue: 0.1325,
                gamma_blue_s: 4.149e8,
                lambda_red_ang: 1037.6167,
                f_osc_red: 0.06580,
                gamma_red_s: 4.076e8,
                atomic_mass_amu: 15.999,
                is_resonant_doublet: true,
                fluorescent_label: None,
                doublet_sep_kms: 1653.2,
                survey_ref: "FUSE / HST-COS Warm-Hot Interface",
            },
            Self::NaID => DtbIonSpec {
                id: Self::NaID,
                code: "NaID",
                label: "Na I D",
                transition_label: "Na I D 5892 / 5898",
                lambda_blue_ang: 5891.5833, // Morton (2003, ApJS 149, 205) Table 2 (vacuum)
                f_osc_blue: 0.6405,
                gamma_blue_s: 6.16e7,
                lambda_red_ang: 5897.5581, // Morton (2003, ApJS 149, 205) Table 2 (vacuum)
                f_osc_red: 0.3199,
                gamma_red_s: 6.14e7,
                atomic_mass_amu: 22.990,
                is_resonant_doublet: true,
                fluorescent_label: None,
                doublet_sep_kms: 304.03,
                survey_ref: "Keck/DEIMOS & SDSS/MaNGA",
            },
        }
    }
}

// ---------------------------------------------------------------------------
// Request & Response Types
// ---------------------------------------------------------------------------

/// Configuration for unified multiphase outflow, Bernoulli & DTB analysis.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutflowAnalysisRequest {
    /// Inner shell radius [kpc] (default `2.0`).
    #[serde(default)]
    pub r_min_kpc: Option<f64>,
    /// Outer shell radius [kpc] (default `50.0` or `0.5 * rvir_kpc`).
    #[serde(default)]
    pub r_max_kpc: Option<f64>,
    /// Number of radial shells (default `20`, clamped `6..=48`).
    #[serde(default)]
    pub n_radial_bins: Option<usize>,
    /// Polar half-opening angle $\theta_{\rm cone}$ [deg] around $\hat{\mathbf{L}}$ (`90.0` = full $4\pi$ sphere).
    #[serde(default)]
    pub cone_half_angle_deg: Option<f64>,
    /// Minimum outflow radial velocity cut $v_{\rm cut}$ [km/s] (default `0.0`).
    #[serde(default)]
    pub v_cut_kms: Option<f64>,
    /// Optional explicit SFR override [$M_\odot\,\mathrm{yr}^{-1}$]; if `None`, summed from snapshot cells.
    #[serde(default)]
    pub sfr_override_msun_yr: Option<f64>,
    /// Optional explicit halo virial mass $M_{200c}$ [$M_\odot$]; if `None`, inferred from `rvir_kpc`.
    #[serde(default)]
    pub m200c_override_msun: Option<f64>,
    /// Optional explicit stellar mass $M_\star$ [$M_\odot$] for literature scaling comparison.
    #[serde(default)]
    pub m_star_override_msun: Option<f64>,
    /// Galaxy inclination $i \in [0^\circ, 90^\circ]$ ($0^\circ$ = face-on down-the-barrel, $90^\circ$ = edge-on).
    #[serde(default)]
    pub inclination_deg: Option<f64>,
    /// Down-the-barrel ion probe (`MgII`, `SiII`, `CIV`, `OVI`, `NaID`).
    #[serde(default)]
    pub dtb_ion: Option<String>,
    /// Edge-on 2D map resolution (default `72`, clamped `32..=128`).
    #[serde(default)]
    pub map_size: Option<usize>,
    /// Number of radial rays in the DTB sightline bundle (default `25`, clamped `9..=64`).
    #[serde(default)]
    pub dtb_num_rays: Option<usize>,
    /// Optional turbulent velocity dispersion $b_{\rm turb}$ [km/s] added in quadrature for DTB synthesis.
    #[serde(default)]
    pub dtb_b_turb_kms: Option<f64>,
    /// Optional instrumental LSF FWHM [km/s] for DTB mock spectrum (default `35.0` km/s, COS/KCWI-like).
    #[serde(default)]
    pub dtb_lsf_fwhm_kms: Option<f64>,
    /// Include P-Cygni / fine-structure scattered emission component (default `true`).
    #[serde(default)]
    pub include_pcygni_emission: Option<bool>,
}

impl Default for OutflowAnalysisRequest {
    fn default() -> Self {
        Self {
            r_min_kpc: None,
            r_max_kpc: None,
            n_radial_bins: Some(DEFAULT_RADIAL_BINS),
            cone_half_angle_deg: Some(60.0),
            v_cut_kms: Some(25.0),
            sfr_override_msun_yr: None,
            m200c_override_msun: None,
            m_star_override_msun: None,
            inclination_deg: Some(15.0),
            dtb_ion: Some("MgII".to_string()),
            map_size: Some(DEFAULT_MAP_SIZE),
            dtb_num_rays: Some(25),
            dtb_b_turb_kms: Some(22.0),
            dtb_lsf_fwhm_kms: Some(35.0),
            include_pcygni_emission: Some(true),
        }
    }
}

/// One radial spherical / biconical shell bin for multiphase wind loading & flux budget.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialLoadingBin {
    pub r_min_kpc: f64,
    pub r_max_kpc: f64,
    pub r_mid_kpc: f64,
    pub dr_kpc: f64,
    pub cell_count_out: usize,
    pub cell_count_in: usize,

    // Mass outflow rates [Msun/yr]
    pub mdot_out_total: f64,
    pub mdot_out_cold: f64,
    pub mdot_out_warm: f64,
    pub mdot_out_hot: f64,
    /// 4-phase split: molecular/atomic cold ($T < 10^{3.5}$ K) & cool ($10^{3.5}\text{--}2\times 10^4$ K).
    pub mdot_out_cold_mol: f64,
    pub mdot_out_cool_ion: f64,

    // Inflow & net mass rates [Msun/yr]
    pub mdot_in_total: f64,
    pub mdot_in_cold: f64,
    pub mdot_in_warm: f64,
    pub mdot_in_hot: f64,
    pub mdot_net_total: f64,

    // Mass loading factors eta_M = Mdot_out / SFR
    pub eta_m_total: f64,
    pub eta_m_cold: f64,
    pub eta_m_warm: f64,
    pub eta_m_hot: f64,

    // Energy outflow rates [erg/s] & energy loading factors eta_E = Edot_out / Edot_SN
    pub edot_out_total_erg_s: f64,
    pub eta_e_total: f64,
    pub eta_e_cold: f64,
    pub eta_e_warm: f64,
    pub eta_e_hot: f64,

    // Metal outflow rates [Msun/yr] & metal loading factors eta_Z = Mdot_Z / (Z_ISM * SFR)
    pub mdot_z_out_total: f64,
    pub eta_z_total: f64,
    pub eta_z_cold: f64,
    pub eta_z_warm: f64,
    pub eta_z_hot: f64,
    /// Alternative yield-normalized metal loading $\dot{M}_{Z,\rm out} / (y_Z\,\mathrm{SFR})$.
    pub eta_z_yield: f64,

    // Momentum loading factor eta_p = pdot_out / pdot_SN
    pub eta_p_total: f64,
    pub eta_p_cold: f64,
    pub eta_p_warm: f64,
    pub eta_p_hot: f64,

    // Kinematics & Bernoulli diagnostics in this shell
    pub v_out_mass_weighted_kms: f64,
    pub v_out_p90_kms: f64,
    pub v_esc_kms: f64,
    pub v_bernoulli_median_kms: f64,
    /// Unbound escaping fraction of outflow mass flux ($v_B > v_{\rm esc}$).
    pub f_escape_mass: f64,
    /// Bound galactic fountain fraction of outflow mass flux ($v_B \le v_{\rm esc}$).
    pub f_fountain_mass: f64,
    /// Unbound escaping fraction of outflow energy flux.
    pub f_escape_energy: f64,
}

/// Complete multiphase loading & inflow/outflow radial budget result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LoadingProfileResult {
    pub snapshot_name: String,
    pub redshift: f64,
    pub r_min_kpc: f64,
    pub r_max_kpc: f64,
    pub cone_half_angle_deg: f64,
    pub v_cut_kms: f64,
    pub sfr_msun_yr: f64,
    pub sigma_sfr_msun_yr_kpc2: f64,
    pub m_star_msun: f64,
    pub m200c_msun: f64,
    pub rvir_kpc: f64,
    pub v_circ_kms: f64,
    pub z_ism_zsun: f64,
    pub l_hat: [f64; 3],
    pub x_hat: [f64; 3],
    pub y_hat: [f64; 3],

    // Headline scalar metrics (evaluated at reference launch shell r ~ 0.15 R_vir or peak)
    pub ref_radius_kpc: f64,
    pub peak_eta_m: f64,
    pub peak_eta_e: f64,
    pub peak_eta_z: f64,
    pub peak_eta_p: f64,
    pub ref_eta_m: f64,
    pub ref_eta_e: f64,
    pub ref_eta_z: f64,
    pub ref_mdot_out_msun_yr: f64,
    pub ref_mdot_in_msun_yr: f64,
    pub cold_mass_flux_frac: f64,
    pub warm_mass_flux_frac: f64,
    pub hot_mass_flux_frac: f64,
    pub hot_energy_flux_frac: f64,

    pub bins: Vec<RadialLoadingBin>,
    pub elapsed_ms: f64,
}

/// Bernoulli parameter, escape-vs-fountain classification, 2D edge-on maps & phase-flux histograms.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BernoulliDiagnosticsResult {
    pub map_size: usize,
    pub half_extent_kpc: f64,
    /// Flattened `map_size * map_size` edge-on meridional map of mass-weighted radial velocity $v_r$ [km/s] (`None` where empty).
    pub map_vr_kms: Vec<Option<f64>>,
    /// Flattened `map_size * map_size` edge-on map of $v_{B,\mathrm{pos}} / v_{\rm esc}(r)$ (`>1` escaping, `<1` fountain, `None` where empty).
    pub map_vb_over_vesc: Vec<Option<f64>>,
    /// Flattened `map_size * map_size` edge-on map of mass-weighted $\log_{10}(T/\mathrm{K})$ (`None` where empty).
    pub map_log_temp: Vec<Option<f64>>,

    /// 2D $(\log_{10} T, v_{B,\mathrm{signed}})$ mass-flux histogram (`phase_bins * phase_bins`).
    pub phase_bins: usize,
    pub log_t_min: f64,
    pub log_t_max: f64,
    pub vb_min_kms: f64,
    pub vb_max_kms: f64,
    /// Normalized log10 mass-flux intensity on `(logT, vB_signed)` grid (`[y_vb * phase_bins + x_logt]`).
    pub phase_logt_vb_flux: Vec<f64>,

    /// 2D $(r, v_r)$ outflow mass-flux histogram (`phase_bins * phase_bins`).
    pub r_hist_min_kpc: f64,
    pub r_hist_max_kpc: f64,
    pub vr_min_kms: f64,
    pub vr_max_kms: f64,
    pub phase_r_vr_flux: Vec<f64>,

    /// Global integrated escape vs fountain fractions over the analysis volume.
    pub global_f_escape_mass: f64,
    pub global_f_fountain_mass: f64,
    pub global_f_escape_energy: f64,
    pub cold_f_escape_mass: f64,
    pub warm_f_escape_mass: f64,
    pub hot_f_escape_mass: f64,
    pub median_v_bernoulli_out_kms: f64,
    pub median_v_esc_kms: f64,
    pub elapsed_ms: f64,
}

/// Down-the-barrel (DTB) inclination-dependent mock resonant absorption + P-Cygni spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DownTheBarrelResult {
    pub ion: String,
    pub ion_label: String,
    pub transition_label: String,
    pub survey_ref: String,
    pub lambda_blue_ang: f64,
    pub lambda_red_ang: f64,
    pub is_resonant_doublet: bool,
    pub fluorescent_label: Option<String>,
    pub doublet_sep_kms: f64,

    pub inclination_deg: f64,
    pub num_rays: usize,
    pub b_turb_kms: f64,
    pub lsf_fwhm_kms: f64,
    pub include_pcygni_emission: bool,

    /// Velocity grid $v \in [-1000, +1000]\,\mathrm{km\,s^{-1}}$ relative to the primary transition.
    pub velocity_kms: Vec<f64>,
    /// Total normalized flux $F(v) / F_c$ (primary absorption + P-Cygni emission + partner/fluorescent feature if inside window).
    pub flux_total: Vec<f64>,
    /// Pure blue-transition absorption profile $F_{\rm abs,blue}(v)$.
    pub flux_abs_blue: Vec<f64>,
    /// Pure red-partner absorption profile $F_{\rm abs,red}(v)$ aligned to the red transition's own velocity frame.
    pub flux_abs_red_aligned: Vec<f64>,
    /// Scattered P-Cygni / fluorescent emission excess $\Delta F_{\rm em}(v) \ge 0$.
    pub flux_emission: Vec<f64>,
    /// Fine-structure fluorescent emission profile (populated for `Si II* 1265` aligned to systemic $v=0$, else zeros).
    pub flux_fluorescent_aligned: Vec<f64>,
    /// True multi-ray partial covering fraction $C_f^{\rm true}(v) \in [0, 1]$.
    pub covering_fraction_true: Vec<f64>,
    /// Doublet-inverted partial covering fraction $C_f^{\rm doublet}(v) \in [0, 1]$ (Barlow & Sargent 1997).
    pub covering_fraction_doublet: Vec<f64>,
    /// Mean optical depth $\tau_{\rm blue}(v)$.
    pub tau_blue: Vec<f64>,

    // Empirical observer kinematics (negative = blueshifted outflow!)
    pub v_cen_kms: f64,
    pub v_50_kms: f64,
    pub v_90_kms: f64,
    pub v_max_kms: f64,
    pub ew_abs_ang: f64,
    pub ew_em_ang: f64,
    pub ew_net_ang: f64,
    pub mean_covering_fraction: f64,
    pub log10_column_density_cm2: f64,
    pub elapsed_ms: f64,
}

/// One point on a literature scaling curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScalingCurvePoint {
    pub x: f64,
    pub y: f64,
    pub y_lo: Option<f64>,
    pub y_hi: Option<f64>,
}

/// Literature benchmark scaling series (Nelson+19 TNG50, Kim+20 TIGRESS, Xu+22 CLASSY, Heckman+15).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutflowScalingSeries {
    pub id: String,
    pub label: String,
    pub citation: String,
    pub x_axis: String,
    pub y_axis: String,
    pub points: Vec<ScalingCurvePoint>,
}

/// Observed CLASSY / Heckman+15 individual galaxy benchmark point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObsOutflowGalaxyPoint {
    pub name: String,
    pub survey: String,
    pub log_mstar: f64,
    pub v_circ_kms: f64,
    pub sigma_sfr: f64,
    pub v_out_kms: f64,
    pub eta_m: f64,
    pub eta_e: f64,
}

/// Bundle of all built-in literature scaling relations & observed galaxy samples.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutflowBenchmarksBundle {
    /// $\eta_M$ vs $\log_{10}(M_\star/M_\odot)$ curves (TNG50 Nelson+19 at 10 & 20 kpc, CLASSY Xu+22, FIRE/energy-driven).
    pub eta_m_vs_mstar: Vec<OutflowScalingSeries>,
    /// $\eta_M$ & $\eta_E$ vs $\log_{10}\Sigma_{\rm SFR}$ curves (TIGRESS Kim+20, Heckman+15).
    pub loading_vs_sigma_sfr: Vec<OutflowScalingSeries>,
    /// $v_{\rm out}$ vs $v_{\rm circ}$ curves (CLASSY Xu+22, Heckman+15, TNG50 Nelson+19).
    pub vout_vs_vcirc: Vec<OutflowScalingSeries>,
    /// Radial reference $\eta_M(r / R_{\rm vir})$ curves (TNG50 Nelson+19, TIGRESS Kim+20, CLASSY Xu+22).
    pub radial_reference_eta_m: Vec<OutflowScalingSeries>,
    /// Observed individual galaxies from CLASSY (Xu+22) and Heckman+15.
    pub obs_galaxies: Vec<ObsOutflowGalaxyPoint>,
}

/// Complete unified response for `POST /api/outflows/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OutflowsAnalysisResult {
    pub source_label: String,
    pub loading: LoadingProfileResult,
    pub bernoulli: BernoulliDiagnosticsResult,
    pub dtb: DownTheBarrelResult,
    pub benchmarks: OutflowBenchmarksBundle,
    pub provenance: String,
    pub elapsed_ms: f64,
    pub csv: String,
    pub apj_latex: String,
}

// ---------------------------------------------------------------------------
// Core Physics Helpers
// ---------------------------------------------------------------------------

use crate::math_util::dot3;

/// Mean molecular weight $\mu(T, x_{\rm HI})$ smoothly transitioning between neutral ($\approx 1.22$)
/// and fully ionized primordial+metal gas ($\approx 0.616$).
#[inline]
pub fn mean_molecular_weight(temp_k: f64, x_hi: f64) -> f64 {
    let x = if x_hi.is_finite() {
        x_hi.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let t = if temp_k.is_finite() { temp_k } else { 1.0e4 };
    if t < 8000.0 && x > 0.5 {
        1.22
    } else {
        let mu_ion = 0.616;
        let mu_neu = 1.22;
        mu_ion + (mu_neu - mu_ion) * x
    }
}

/// Isothermal sound speed squared $c_{s,\mathrm{iso}}^2 = P/\rho = k_B T / (\mu m_p)$ in $(\mathrm{km\,s^{-1}})^2$.
#[inline]
pub fn isothermal_cs2_kms2(temp_k: f64, x_hi: f64) -> f64 {
    let t = if temp_k.is_finite() {
        temp_k.max(10.0)
    } else {
        10.0
    };
    let mu = mean_molecular_weight(t, x_hi);
    (K_BOLTZ_CGS * t / (mu * M_PROTON_CGS)) * 1.0e-10
}

/// Adiabatic sound speed $c_s = \sqrt{\gamma P / \rho}$ [km/s] for monatomic ideal gas ($\gamma = 5/3$).
#[inline]
pub fn adiabatic_sound_speed_kms(temp_k: f64, x_hi: f64) -> f64 {
    ((5.0 / 3.0) * isothermal_cs2_kms2(temp_k, x_hi)).sqrt()
}

/// Specific enthalpy $h = \frac{\gamma}{\gamma-1}\frac{P}{\rho} = \frac{5}{2} c_{s,\mathrm{iso}}^2$ in $(\mathrm{km\,s^{-1}})^2$.
#[inline]
pub fn specific_enthalpy_kms2(temp_k: f64, x_hi: f64) -> f64 {
    2.5 * isothermal_cs2_kms2(temp_k, x_hi)
}

/// Positive Bernoulli speed $v_{B,\mathrm{pos}} = \sqrt{v^2 + 5 P/\rho} = \sqrt{v^2 + 5 c_{s,\mathrm{iso}}^2}$ [km/s]
/// (Kim et al. 2020, Eq. 16). Escape occurs when $v_{B,\mathrm{pos}} > v_{\rm esc}(r)$.
#[inline]
pub fn bernoulli_speed_pos_kms(v_tot_kms: f64, temp_k: f64, x_hi: f64) -> f64 {
    let v = if v_tot_kms.is_finite() { v_tot_kms } else { 0.0 };
    (v * v + 5.0 * isothermal_cs2_kms2(temp_k, x_hi)).sqrt()
}

/// Analytical NFW gravitational potential magnitude $|\Phi_{\rm NFW}(r)|$ in $(\mathrm{km\,s^{-1}})^2$
/// (with $\Phi(\infty) = 0$) plus optional central Hernquist stellar bulge/disk contribution.
#[inline]
pub fn halo_potential_abs_kms2(
    r_kpc: f64,
    m200c_msun: f64,
    rvir_kpc: f64,
    c200: f64,
    m_star_msun: f64,
) -> f64 {
    PrecomputedHaloPotential::new(m200c_msun, rvir_kpc, c200, m_star_msun).potential_abs_kms2(r_kpc)
}

/// Loop-invariant precomputed NFW + Hernquist potential parameters so inner cell loops avoid
/// recomputing `f_c = ln(1 + c) - c / (1 + c)`, the NFW prefactor, and `a_star`.
#[derive(Clone, Copy)]
struct PrecomputedHaloPotential {
    inv_r200: f64,
    r_soft: f64,
    c: f64,
    nfw_prefactor: f64,
    a_star: f64,
    star_prefactor: f64,
}

impl PrecomputedHaloPotential {
    #[inline]
    fn new(m200c_msun: f64, rvir_kpc: f64, c200: f64, m_star_msun: f64) -> Self {
        let r200 = if rvir_kpc.is_finite() {
            rvir_kpc.max(0.1)
        } else {
            100.0
        };
        let r_soft = (0.002 * r200).clamp(1.0e-3, 0.25);
        let c = if c200.is_finite() {
            c200.clamp(1.5, 30.0)
        } else {
            10.0
        };
        let f_c = c.ln_1p() - c / (1.0 + c);
        let m200 = if m200c_msun.is_finite() {
            m200c_msun.max(1.0e6)
        } else {
            1.0e6
        };
        let nfw_prefactor = G_KPC_KMS2_PER_MSUN * m200 / (r200 * f_c.max(1.0e-6));
        // Compact stellar Hernquist potential with scale radius a_star ~ 0.015 R_vir (~2.5-3.5 kpc for MW)
        let a_star = (0.015 * r200).clamp(0.01, 5.0);
        let m_star = if m_star_msun.is_finite() {
            m_star_msun.max(0.0)
        } else {
            0.0
        };
        let star_prefactor = G_KPC_KMS2_PER_MSUN * m_star;
        Self {
            inv_r200: 1.0 / r200,
            r_soft,
            c,
            nfw_prefactor,
            a_star,
            star_prefactor,
        }
    }

    #[inline]
    fn potential_abs_kms2(&self, r_kpc: f64) -> f64 {
        if !r_kpc.is_finite() {
            return 0.0;
        }
        let r = r_kpc.max(self.r_soft);
        let x = (r * self.inv_r200).max(1.0e-4);
        let cx = self.c * x;
        let phi_nfw = if cx.is_finite() {
            self.nfw_prefactor * (cx.ln_1p() / x)
        } else {
            0.0
        };
        let phi_star = self.star_prefactor / (r + self.a_star);
        let total = phi_nfw + phi_star;
        if total.is_finite() { total } else { 0.0 }
    }
}

/// Local escape velocity $v_{\rm esc}(r) = \sqrt{2 |\Phi(r)|}$ [km/s].
#[inline]
pub fn halo_escape_velocity_kms(
    r_kpc: f64,
    m200c_msun: f64,
    rvir_kpc: f64,
    c200: f64,
    m_star_msun: f64,
) -> f64 {
    (2.0 * halo_potential_abs_kms2(r_kpc, m200c_msun, rvir_kpc, c200, m_star_msun)).sqrt()
}

/// Specific Bernoulli function $Be = \frac{1}{2}v^2 + \frac{5}{2}\frac{P}{\rho} + \Phi(r)$ in $(\mathrm{km\,s^{-1}})^2$
/// and signed Bernoulli velocity $v_B = \mathrm{sign}(Be)\sqrt{2|Be|}$ [km/s].
/// Returns `(be_kms2, v_b_signed_kms, v_b_pos_kms, is_escaping)`.
#[inline]
pub fn evaluate_bernoulli(
    v_tot_kms: f64,
    temp_k: f64,
    x_hi: f64,
    phi_abs_kms2: f64,
) -> (f64, f64, f64, bool) {
    let v_b_pos = bernoulli_speed_pos_kms(v_tot_kms, temp_k, x_hi);
    let phi_abs = if phi_abs_kms2.is_finite() {
        phi_abs_kms2.max(0.0)
    } else {
        0.0
    };
    let be = 0.5 * v_b_pos * v_b_pos - phi_abs;
    let v_b_signed = be.signum() * (2.0 * be.abs()).sqrt();
    (be, v_b_signed, v_b_pos, be > 0.0)
}

/// Exact Barlow & Sargent (1997) / Hamann et al. (1997) partial covering fraction inversion
/// for a 2:1 oscillator-strength resonant doublet (`Mg II 2796/2803`, `Na I D 5892/5898`,
/// `C IV 1548/1551`, `O VI 1032/1038`):
/// $$C_f(v) = \frac{(1 - I_r(v))^2}{1 + I_b(v) - 2 I_r(v)}$$
/// where $I_b$ is the stronger (blue, $2\tau$) transition and $I_r$ is the weaker (red, $\tau$) transition.
#[inline]
pub fn invert_doublet_covering_fraction(flux_blue: f64, flux_red: f64) -> f64 {
    if !flux_blue.is_finite() || !flux_red.is_finite() {
        return 0.0;
    }
    let ib = flux_blue.clamp(0.0, 1.0);
    let ir = flux_red.clamp(0.0, 1.0);
    // Require measurable absorption in the weaker line to avoid dividing noise by noise
    let depth_r = 1.0 - ir;
    if depth_r < 0.015 {
        return 0.0;
    }
    // Physical bounds for a 2:1 doublet: ir^2 <= ib <= ir
    let denom = 1.0 + ib - 2.0 * ir;
    if denom <= 1.0e-5 {
        // Optically thin limit (ib ~ 2*ir - 1) -> covering fraction unconstrained, default to 1.0 if absorbed
        return 1.0;
    }
    let cf = (depth_r * depth_r) / denom;
    if cf.is_finite() {
        cf.clamp(0.0, 1.0)
    } else {
        0.0
    }
}

/// Infer galaxy physical metadata `(sfr, m_star, m200c, rvir, c200, v_circ, z_ism_zsun, sigma_sfr)`
/// from snapshot arrays + optional user overrides.
struct ResolvedGalaxyMeta {
    sfr_msun_yr: f64,
    sigma_sfr_msun_yr_kpc2: f64,
    m_star_msun: f64,
    m200c_msun: f64,
    rvir_kpc: f64,
    c200: f64,
    v_circ_kms: f64,
    z_ism_zsun: f64,
    center: [f64; 3],
    x_hat: [f64; 3],
    y_hat: [f64; 3],
    l_hat: [f64; 3],
}

fn resolve_galaxy_meta(snap: &GasSnapshot, req: &OutflowAnalysisRequest) -> ResolvedGalaxyMeta {
    let center = snap.effective_center_kpc();
    let (x_hat, y_hat, l_hat) = orthonormal_disk_basis(snap.meta.lhat);
    let rvir_kpc = if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc >= 0.1 {
        snap.meta.rvir_kpc
    } else {
        160.0
    };
    let z = snap.meta.redshift.clamp(0.0, 20.0);
    let m200c_msun = req
        .m200c_override_msun
        .filter(|m| m.is_finite() && *m >= 1.0e6)
        .unwrap_or_else(|| infer_m200c_from_rvir(rvir_kpc, z).max(1.0e6));
    let c200 = nfw_concentration_c200(m200c_msun, z);

    // Sum SFR from explicit cell SFR column or estimate from dense star-forming gas (n_H > 0.1 cm^-3)
    let mut sfr_sum = 0.0_f64;
    let mut ism_mass = 0.0_f64;
    let mut ism_z_mass = 0.0_f64;
    let mut sf_r_sq_weighted = 0.0_f64;
    let mut sf_weight = 0.0_f64;

    let has_sfr = snap.has_sfr();
    let n = snap.len();
    for i in 0..n {
        let dx = snap.x_kpc[i] as f64 - center[0];
        let dy = snap.y_kpc[i] as f64 - center[1];
        let dz = snap.z_kpc[i] as f64 - center[2];
        let r2 = dx * dx + dy * dy + dz * dz;
        let r = r2.sqrt();
        let m = (snap.mass_msun[i] as f64).max(0.0);
        let z_zsun = (snap.metallicity_zsun[i] as f64).clamp(1.0e-5, 10.0);
        let nh = (snap.nh_cm3[i] as f64).max(0.0);
        let t = (snap.temp_k[i] as f64).max(10.0);

        if r < 15.0_f64.min(rvir_kpc) && t < 3.0e4 && nh > 1.0e-2 {
            ism_mass += m;
            ism_z_mass += m * z_zsun;
        }

        let cell_sfr = if has_sfr {
            (snap.sfr_msun_yr[i] as f64).max(0.0)
        } else if nh > 0.10 && t < 3.0e4 && r < 20.0_f64.min(rvir_kpc) {
            // Kennicutt-Schmidt free-fall proxy: SFR ~ eps_ff * m_gas / t_ff, eps_ff ~ 0.015
            let t_ff_yr = 5.15e7 / nh.sqrt();
            0.015 * m / t_ff_yr
        } else {
            0.0
        };
        if cell_sfr > 0.0 {
            sfr_sum += cell_sfr;
            let z_disk = dot3([dx, dy, dz], l_hat);
            let r_cyl2 = (r2 - z_disk * z_disk).max(0.0);
            sf_r_sq_weighted += cell_sfr * r_cyl2;
            sf_weight += cell_sfr;
        }
    }

    let m_star_msun = req
        .m_star_override_msun
        .filter(|v| v.is_finite() && *v > 1.0e2)
        .unwrap_or_else(|| {
            if let Some(stars) = &snap.stars {
                if !stars.mass_msun.is_empty() {
                    let s: f64 = stars.mass_msun.iter().map(|&m| (m as f64).max(0.0)).sum();
                    if s > 0.0 {
                        return s;
                    }
                }
            }
            // Moster+13 SHMR fallback from M200c, bounded below cosmic baryon fraction (<= 0.2 M200c)
            let x = m200c_msun / 1.15e12;
            let f_shmr = 0.0351 / (x.powf(-1.376) + x.powf(0.608));
            let m_star_cap = (0.2 * m200c_msun).min(5.0e11);
            let m_star_floor = (1.0e-4 * m200c_msun).clamp(1.0e2, 1.0e7).min(m_star_cap);
            (2.0 * f_shmr * m200c_msun).clamp(m_star_floor, m_star_cap)
        });

    let sfr_fallback = (1.0e-10 * m_star_msun).clamp(1.0e-6, 5.0);
    let sfr_msun_yr = req
        .sfr_override_msun_yr
        .filter(|v| v.is_finite() && *v > 1.0e-6)
        .unwrap_or(if sfr_sum > 0.0 { sfr_sum } else { sfr_fallback });

    let r_sf_min = (0.01 * rvir_kpc).clamp(0.02, 0.8);
    let r_sf_max = (0.15 * rvir_kpc).clamp(0.1, 12.0);
    let r_sf_kpc = if sf_weight > 0.0 {
        (sf_r_sq_weighted / sf_weight).sqrt().clamp(r_sf_min, r_sf_max)
    } else {
        (0.025 * rvir_kpc).clamp(r_sf_min, 6.0_f64.min(r_sf_max))
    };
    let sigma_sfr_msun_yr_kpc2 = (sfr_msun_yr / (PI * r_sf_kpc * r_sf_kpc)).clamp(1.0e-6, 500.0);

    let z_ism_zsun = if ism_mass > 0.0 {
        (ism_z_mass / ism_mass).clamp(1.0e-5, 10.0)
    } else {
        // Mass-metallicity relation fallback
        let log_m = m_star_msun.log10();
        10.0_f64.powf((0.30 * (log_m - 10.0)).clamp(-3.0, 0.45))
    };

    // Characteristic circular velocity at r ~ 2 R_sf (or 0.15 R_vir)
    let r_vc_max = (0.15 * rvir_kpc).max(0.05);
    let r_vc_min = (0.02 * rvir_kpc).clamp(0.02, 3.0).min(r_vc_max);
    let r_vc = (2.0 * r_sf_kpc).clamp(r_vc_min, r_vc_max);
    let m_dm_enc = m200c_msun * nfw_enclosed_fraction(r_vc, rvir_kpc, c200);
    let m_enc = m_dm_enc + 0.85 * m_star_msun;
    let v_circ_kms = (G_KPC_KMS2_PER_MSUN * m_enc / r_vc).sqrt().clamp(1.0, 600.0);

    ResolvedGalaxyMeta {
        sfr_msun_yr,
        sigma_sfr_msun_yr_kpc2,
        m_star_msun,
        m200c_msun,
        rvir_kpc,
        c200,
        v_circ_kms,
        z_ism_zsun,
        center,
        x_hat,
        y_hat,
        l_hat,
    }
}

// ---------------------------------------------------------------------------
// 1. Multiphase Radial & Biconical Wind Loading Factors Engine
// ---------------------------------------------------------------------------

#[derive(Default, Clone)]
struct ShellAccum {
    count_out: usize,
    count_in: usize,
    mdot_cold: f64,
    mdot_warm: f64,
    mdot_hot: f64,
    mdot_cold_mol: f64,
    mdot_cool_ion: f64,
    mdot_in_cold: f64,
    mdot_in_warm: f64,
    mdot_in_hot: f64,
    edot_cold: f64,
    edot_warm: f64,
    edot_hot: f64,
    mdot_z_cold: f64,
    mdot_z_warm: f64,
    mdot_z_hot: f64,
    pdot_cold: f64,
    pdot_warm: f64,
    pdot_hot: f64,
    vr_mass_sum: f64,
    out_mass_sum: f64,
    esc_mdot: f64,
    esc_edot: f64,
    vr_samples: Vec<f64>,
    vb_samples: Vec<f64>,
}

impl ShellAccum {
    fn merge(&mut self, other: Self) {
        self.count_out += other.count_out;
        self.count_in += other.count_in;
        self.mdot_cold += other.mdot_cold;
        self.mdot_warm += other.mdot_warm;
        self.mdot_hot += other.mdot_hot;
        self.mdot_cold_mol += other.mdot_cold_mol;
        self.mdot_cool_ion += other.mdot_cool_ion;
        self.mdot_in_cold += other.mdot_in_cold;
        self.mdot_in_warm += other.mdot_in_warm;
        self.mdot_in_hot += other.mdot_in_hot;
        self.edot_cold += other.edot_cold;
        self.edot_warm += other.edot_warm;
        self.edot_hot += other.edot_hot;
        self.mdot_z_cold += other.mdot_z_cold;
        self.mdot_z_warm += other.mdot_z_warm;
        self.mdot_z_hot += other.mdot_z_hot;
        self.pdot_cold += other.pdot_cold;
        self.pdot_warm += other.pdot_warm;
        self.pdot_hot += other.pdot_hot;
        self.vr_mass_sum += other.vr_mass_sum;
        self.out_mass_sum += other.out_mass_sum;
        self.esc_mdot += other.esc_mdot;
        self.esc_edot += other.esc_edot;
        self.vr_samples.extend(other.vr_samples);
        self.vb_samples.extend(other.vb_samples);
    }
}

fn sorted_percentile(vals: &mut [f64], q: f64) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let idx = (((vals.len() - 1) as f64 * q.clamp(0.0, 1.0)).round() as usize).min(vals.len() - 1);
    let (_, nth, _) = vals.select_nth_unstable_by(idx, f64::total_cmp);
    *nth
}

/// Compute multiphase radial & biconical wind loading profiles ($\eta_M, \eta_E, \eta_Z, \eta_p$)
/// and radial inflow/outflow budgets across spherical or biconical shells.
pub fn compute_loading_profiles(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
) -> LoadingProfileResult {
    let meta = resolve_galaxy_meta(snap, req);
    compute_loading_profiles_with_meta(snap, req, &meta)
}

fn compute_loading_profiles_with_meta(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
    meta: &ResolvedGalaxyMeta,
) -> LoadingProfileResult {
    let t0 = Instant::now();
    let n_bins = req
        .n_radial_bins
        .unwrap_or(DEFAULT_RADIAL_BINS)
        .clamp(6, 48);
    let default_rmin = (0.02 * meta.rvir_kpc).clamp(0.05, DEFAULT_R_MIN_KPC);
    let r_min = req
        .r_min_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(default_rmin)
        .clamp(0.02, 50.0);
    let default_rmax = (0.45 * meta.rvir_kpc).clamp(0.2, 100.0);
    let min_span = (0.05 * meta.rvir_kpc).clamp(0.05, 2.0);
    let r_max = req
        .r_max_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(default_rmax)
        .max(r_min + min_span)
        .min(300.0);
    let dr = (r_max - r_min) / (n_bins as f64);
    let inv_dr = 1.0 / dr;
    let flux_scale = KMS_OVER_KPC_TO_YR_INV * inv_dr;
    let r_min2 = r_min * r_min;
    let r_max2 = r_max * r_max;

    let cone_deg = req
        .cone_half_angle_deg
        .filter(|v| v.is_finite())
        .unwrap_or(60.0)
        .clamp(15.0, 90.0);
    let cos_cone_min = if cone_deg >= 89.9 {
        0.0
    } else {
        cone_deg.to_radians().cos()
    };
    let v_cut = req
        .v_cut_kms
        .filter(|v| v.is_finite())
        .unwrap_or(25.0)
        .clamp(0.0, 600.0);
    let v_cut_in = -v_cut.min(10.0);

    let n = snap.len();
    let chunk_size = (n / rayon::current_num_threads().max(1)).clamp(512, 8192);
    let n_chunks = n.div_ceil(chunk_size);
    let halo_pot =
        PrecomputedHaloPotential::new(meta.m200c_msun, meta.rvir_kpc, meta.c200, meta.m_star_msun);

    let merged_accums: Vec<ShellAccum> = (0..n_chunks)
        .into_par_iter()
        .fold(
            || vec![ShellAccum::default(); n_bins],
            |mut accs, chunk_idx| {
                let start = chunk_idx * chunk_size;
                let end = (start + chunk_size).min(n);
                for i in start..end {
                    let dx = snap.x_kpc[i] as f64 - meta.center[0];
                    let dy = snap.y_kpc[i] as f64 - meta.center[1];
                    let dz = snap.z_kpc[i] as f64 - meta.center[2];
                    let r2 = dx * dx + dy * dy + dz * dz;
                    if r2 < r_min2 || r2 >= r_max2 {
                        continue;
                    }
                    let r = r2.sqrt();
                    let inv_r = 1.0 / r;
                    let rhat = [dx * inv_r, dy * inv_r, dz * inv_r];
                    if cos_cone_min > 0.0 && dot3(rhat, meta.l_hat).abs() < cos_cone_min {
                        continue;
                    }
                    let bin = (((r - r_min) * inv_dr).floor() as usize).min(n_bins - 1);
                    let vx = snap.vx_kms[i] as f64;
                    let vy = snap.vy_kms[i] as f64;
                    let vz = snap.vz_kms[i] as f64;
                    let vr = vx * rhat[0] + vy * rhat[1] + vz * rhat[2];
                    if vr <= v_cut && vr >= v_cut_in {
                        continue;
                    }
                    let m = (snap.mass_msun[i] as f64).max(0.0);
                    if m <= 0.0 {
                        continue;
                    }
                    let temp = (snap.temp_k[i] as f64).max(10.0);
                    let phase3 = ThermalPhase3::classify(temp);

                    let acc = &mut accs[bin];
                    if vr > v_cut {
                        let v2 = vx * vx + vy * vy + vz * vz;
                        let z_frac = (snap.metallicity_zsun[i] as f64).clamp(1.0e-5, 10.0)
                            * Z_SOLAR_MASS_FRAC;
                        let phase4 = ThermalPhase4::classify(temp);
                        let x_hi = snap.neutral_fraction(i);
                        // Outflow flux contribution: dM/dt = (m * vr / dr) * KMS_OVER_KPC_TO_YR_INV
                        let dmdot = m * vr * flux_scale;
                        let cs2_iso = isothermal_cs2_kms2(temp, x_hi);
                        let enth = 2.5 * cs2_iso;
                        let e_spec = 0.5 * v2 + enth; // (km/s)^2
                        let dedot = dmdot * e_spec * MSUN_YR_KMS2_TO_ERG_S;
                        let dmdot_z = dmdot * z_frac;
                        // Momentum flux in (Msun/yr * km/s): (m * vr * vr + m * P/rho) / dr * conv
                        let dpdot = m * (vr * vr + cs2_iso) * flux_scale;

                        acc.count_out += 1;
                        acc.out_mass_sum += m;
                        acc.vr_mass_sum += m * vr;
                        match phase3 {
                            ThermalPhase3::Cold => {
                                acc.mdot_cold += dmdot;
                                acc.edot_cold += dedot;
                                acc.mdot_z_cold += dmdot_z;
                                acc.pdot_cold += dpdot;
                            }
                            ThermalPhase3::Warm => {
                                acc.mdot_warm += dmdot;
                                acc.edot_warm += dedot;
                                acc.mdot_z_warm += dmdot_z;
                                acc.pdot_warm += dpdot;
                            }
                            ThermalPhase3::Hot => {
                                acc.mdot_hot += dmdot;
                                acc.edot_hot += dedot;
                                acc.mdot_z_hot += dmdot_z;
                                acc.pdot_hot += dpdot;
                            }
                        }
                        match phase4 {
                            ThermalPhase4::ColdMolecular => acc.mdot_cold_mol += dmdot,
                            ThermalPhase4::CoolPhotoionized => acc.mdot_cool_ion += dmdot,
                            _ => {}
                        }

                        let phi_abs = halo_pot.potential_abs_kms2(r);
                        let vb_pos2 = v2 + 5.0 * cs2_iso;
                        let escaping = 0.5 * vb_pos2 > phi_abs;
                        if escaping {
                            acc.esc_mdot += dmdot;
                            acc.esc_edot += dedot;
                        }
                        if acc.vr_samples.len() < 4096 {
                            acc.vr_samples.push(vr);
                            acc.vb_samples.push(vb_pos2.sqrt());
                        }
                    } else if vr < v_cut_in {
                        // Inflow contribution (positive magnitude)
                        let dmdot_in = m * (-vr) * flux_scale;
                        acc.count_in += 1;
                        match phase3 {
                            ThermalPhase3::Cold => acc.mdot_in_cold += dmdot_in,
                            ThermalPhase3::Warm => acc.mdot_in_warm += dmdot_in,
                            ThermalPhase3::Hot => acc.mdot_in_hot += dmdot_in,
                        }
                    }
                }
                accs
            },
        )
        .reduce(
            || vec![ShellAccum::default(); n_bins],
            |mut a, b| {
                for (sa, sb) in a.iter_mut().zip(b) {
                    sa.merge(sb);
                }
                a
            },
        );

    let sfr = meta.sfr_msun_yr.max(1.0e-6);
    let edot_sn = EPSILON_SN_ERG_S_PER_MSUN_YR * sfr;
    let z_ism_frac = (meta.z_ism_zsun * Z_SOLAR_MASS_FRAC).max(1.0e-5 * Z_SOLAR_MASS_FRAC);
    let mdot_z_ism_norm = z_ism_frac * sfr;
    let mdot_z_yield_norm = METAL_YIELD_YZ * sfr;
    let pdot_sn = P_STAR_OVER_M_STAR_KMS * sfr;
    let inv_sfr = 1.0 / sfr;
    let inv_edot_sn = 1.0 / edot_sn;
    let inv_mdot_z_ism_norm = 1.0 / mdot_z_ism_norm;
    let inv_mdot_z_yield_norm = 1.0 / mdot_z_yield_norm;
    let inv_pdot_sn = 1.0 / pdot_sn;

    let mut bins = Vec::with_capacity(n_bins);
    let mut peak_eta_m = 0.0_f64;
    let mut peak_eta_e = 0.0_f64;
    let mut peak_eta_z = 0.0_f64;
    let mut peak_eta_p = 0.0_f64;

    for (k, mut acc) in merged_accums.into_iter().enumerate() {
        let r0 = r_min + (k as f64) * dr;
        let r1 = r0 + dr;
        let r_mid = 0.5 * (r0 + r1);

        let mdot_out_total = acc.mdot_cold + acc.mdot_warm + acc.mdot_hot;
        let mdot_in_total = acc.mdot_in_cold + acc.mdot_in_warm + acc.mdot_in_hot;
        let edot_out_total = acc.edot_cold + acc.edot_warm + acc.edot_hot;
        let mdot_z_out_total = acc.mdot_z_cold + acc.mdot_z_warm + acc.mdot_z_hot;
        let pdot_out_total = acc.pdot_cold + acc.pdot_warm + acc.pdot_hot;

        let eta_m_total = mdot_out_total * inv_sfr;
        let eta_e_total = edot_out_total * inv_edot_sn;
        let eta_z_total = mdot_z_out_total * inv_mdot_z_ism_norm;
        let eta_p_total = pdot_out_total * inv_pdot_sn;

        peak_eta_m = peak_eta_m.max(eta_m_total);
        peak_eta_e = peak_eta_e.max(eta_e_total);
        peak_eta_z = peak_eta_z.max(eta_z_total);
        peak_eta_p = peak_eta_p.max(eta_p_total);

        let v_out_mw = if acc.out_mass_sum > 0.0 {
            acc.vr_mass_sum / acc.out_mass_sum
        } else {
            0.0
        };
        let v_out_p90 = sorted_percentile(&mut acc.vr_samples, 0.90);
        let v_bernoulli_med = sorted_percentile(&mut acc.vb_samples, 0.50);
        let v_esc = (2.0 * halo_pot.potential_abs_kms2(r_mid)).sqrt();
        let f_escape_mass = if mdot_out_total > 0.0 {
            (acc.esc_mdot / mdot_out_total).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let f_escape_energy = if edot_out_total > 0.0 {
            (acc.esc_edot / edot_out_total).clamp(0.0, 1.0)
        } else {
            0.0
        };

        bins.push(RadialLoadingBin {
            r_min_kpc: r0,
            r_max_kpc: r1,
            r_mid_kpc: r_mid,
            dr_kpc: dr,
            cell_count_out: acc.count_out,
            cell_count_in: acc.count_in,
            mdot_out_total,
            mdot_out_cold: acc.mdot_cold,
            mdot_out_warm: acc.mdot_warm,
            mdot_out_hot: acc.mdot_hot,
            mdot_out_cold_mol: acc.mdot_cold_mol,
            mdot_out_cool_ion: acc.mdot_cool_ion,
            mdot_in_total,
            mdot_in_cold: acc.mdot_in_cold,
            mdot_in_warm: acc.mdot_in_warm,
            mdot_in_hot: acc.mdot_in_hot,
            mdot_net_total: mdot_out_total - mdot_in_total,
            eta_m_total,
            eta_m_cold: acc.mdot_cold * inv_sfr,
            eta_m_warm: acc.mdot_warm * inv_sfr,
            eta_m_hot: acc.mdot_hot * inv_sfr,
            edot_out_total_erg_s: edot_out_total,
            eta_e_total,
            eta_e_cold: acc.edot_cold * inv_edot_sn,
            eta_e_warm: acc.edot_warm * inv_edot_sn,
            eta_e_hot: acc.edot_hot * inv_edot_sn,
            mdot_z_out_total,
            eta_z_total,
            eta_z_cold: acc.mdot_z_cold * inv_mdot_z_ism_norm,
            eta_z_warm: acc.mdot_z_warm * inv_mdot_z_ism_norm,
            eta_z_hot: acc.mdot_z_hot * inv_mdot_z_ism_norm,
            eta_z_yield: mdot_z_out_total * inv_mdot_z_yield_norm,
            eta_p_total,
            eta_p_cold: acc.pdot_cold * inv_pdot_sn,
            eta_p_warm: acc.pdot_warm * inv_pdot_sn,
            eta_p_hot: acc.pdot_hot * inv_pdot_sn,
            v_out_mass_weighted_kms: v_out_mw,
            v_out_p90_kms: v_out_p90,
            v_esc_kms: v_esc,
            v_bernoulli_median_kms: v_bernoulli_med,
            f_escape_mass,
            f_fountain_mass: if mdot_out_total > 0.0 {
                1.0 - f_escape_mass
            } else {
                0.0
            },
            f_escape_energy,
        });
    }

    // Reference shell near r = 10 kpc (Nelson+19 standard TNG50 benchmark radius)
    let target_r = 10.0_f64.clamp(r_min, r_max);
    let ref_idx = bins
        .iter()
        .enumerate()
        .min_by(|(_, a), (_, b)| {
            (a.r_mid_kpc - target_r)
                .abs()
                .total_cmp(&(b.r_mid_kpc - target_r).abs())
        })
        .map(|(i, _)| i)
        .unwrap_or(0);

    let (ref_radius_kpc, ref_eta_m, ref_eta_e, ref_eta_z, ref_mdot_out, ref_mdot_in) =
        if let Some(b) = bins.get(ref_idx) {
            (
                b.r_mid_kpc,
                b.eta_m_total,
                b.eta_e_total,
                b.eta_z_total,
                b.mdot_out_total,
                b.mdot_in_total,
            )
        } else {
            (target_r, 0.0, 0.0, 0.0, 0.0, 0.0)
        };

    let sum_cold: f64 = bins.iter().map(|b| b.mdot_out_cold).sum();
    let sum_warm: f64 = bins.iter().map(|b| b.mdot_out_warm).sum();
    let sum_hot: f64 = bins.iter().map(|b| b.mdot_out_hot).sum();
    let sum_all = (sum_cold + sum_warm + sum_hot).max(1.0e-30);

    let sum_e_hot: f64 = bins.iter().map(|b| b.eta_e_hot).sum();
    let sum_e_all: f64 = bins.iter().map(|b| b.eta_e_total).sum::<f64>().max(1.0e-30);

    LoadingProfileResult {
        snapshot_name: snap.meta.name.clone(),
        redshift: snap.meta.redshift,
        r_min_kpc: r_min,
        r_max_kpc: r_max,
        cone_half_angle_deg: cone_deg,
        v_cut_kms: v_cut,
        sfr_msun_yr: sfr,
        sigma_sfr_msun_yr_kpc2: meta.sigma_sfr_msun_yr_kpc2,
        m_star_msun: meta.m_star_msun,
        m200c_msun: meta.m200c_msun,
        rvir_kpc: meta.rvir_kpc,
        v_circ_kms: meta.v_circ_kms,
        z_ism_zsun: meta.z_ism_zsun,
        l_hat: meta.l_hat,
        x_hat: meta.x_hat,
        y_hat: meta.y_hat,
        ref_radius_kpc,
        peak_eta_m,
        peak_eta_e,
        peak_eta_z,
        peak_eta_p,
        ref_eta_m,
        ref_eta_e,
        ref_eta_z,
        ref_mdot_out_msun_yr: ref_mdot_out,
        ref_mdot_in_msun_yr: ref_mdot_in,
        cold_mass_flux_frac: sum_cold / sum_all,
        warm_mass_flux_frac: sum_warm / sum_all,
        hot_mass_flux_frac: sum_hot / sum_all,
        hot_energy_flux_frac: (sum_e_hot / sum_e_all).clamp(0.0, 1.0),
        bins,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// 2. Bernoulli Diagnostics & 2D Edge-On Biconical Maps
// ---------------------------------------------------------------------------

/// Compute edge-on biconical maps ($v_r$, $v_B / v_{\rm esc}$, $\log_{10} T$),
/// 2D $(\log_{10} T, v_{B,\mathrm{signed}})$ and $(r, v_r)$ phase-flux histograms,
/// and global escape vs galactic fountain fractions.
pub fn compute_bernoulli_diagnostics(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
) -> BernoulliDiagnosticsResult {
    let meta = resolve_galaxy_meta(snap, req);
    compute_bernoulli_diagnostics_with_meta(snap, req, &meta)
}

fn compute_bernoulli_diagnostics_with_meta(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
    meta: &ResolvedGalaxyMeta,
) -> BernoulliDiagnosticsResult {
    let t0 = Instant::now();
    let map_size = req.map_size.unwrap_or(DEFAULT_MAP_SIZE).clamp(32, 128);
    let default_rmin = (0.02 * meta.rvir_kpc).clamp(0.05, DEFAULT_R_MIN_KPC);
    let r_min = req
        .r_min_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(default_rmin)
        .clamp(0.02, 50.0);
    let default_rmax = (0.45 * meta.rvir_kpc).clamp(0.2, 100.0);
    let min_span = (0.05 * meta.rvir_kpc).clamp(0.05, 2.0);
    let r_max = req
        .r_max_kpc
        .filter(|v| v.is_finite())
        .unwrap_or(default_rmax)
        .max(r_min + min_span)
        .min(300.0);
    let half_extent = r_max;
    let v_cut = req
        .v_cut_kms
        .filter(|v| v.is_finite())
        .unwrap_or(25.0)
        .clamp(0.0, 600.0);

    let npix = map_size * map_size;
    const BERNOULLI_SPLAT_3X3: [[f64; 3]; 3] = [
        [0.0937743508625086, 0.3062259800580424, 0.0937743508625086],
        [0.3062259800580424, 1.0, 0.3062259800580424],
        [0.0937743508625086, 0.3062259800580424, 0.0937743508625086],
    ];
    const BERNOULLI_SPLAT_5X5: [[f64; 5]; 5] = [
        [
            0.0937743508625086,
            0.22779938201147903,
            0.3062259800580424,
            0.22779938201147903,
            0.0937743508625086,
        ],
        [
            0.22779938201147903,
            0.5533768878965243,
            0.7438930621376464,
            0.5533768878965243,
            0.22779938201147903,
        ],
        [
            0.3062259800580424,
            0.7438930621376464,
            1.0,
            0.7438930621376464,
            0.3062259800580424,
        ],
        [
            0.22779938201147903,
            0.5533768878965243,
            0.7438930621376464,
            0.5533768878965243,
            0.22779938201147903,
        ],
        [
            0.0937743508625086,
            0.22779938201147903,
            0.3062259800580424,
            0.22779938201147903,
            0.0937743508625086,
        ],
    ];

    let pbins = DEFAULT_PHASE_BINS;
    let log_t_min = 3.0_f64;
    let log_t_max = 7.5_f64;
    let vb_min = -600.0_f64;
    let vb_max = 1000.0_f64;
    let vr_min = -300.0_f64;
    let vr_max = 1000.0_f64;

    let pix_size = (2.0 * half_extent) / (map_size as f64);
    let inv_pix_size = 1.0 / pix_size;
    let n = snap.len();
    let halo_pot = PrecomputedHaloPotential::new(
        meta.m200c_msun,
        meta.rvir_kpc,
        meta.c200,
        meta.m_star_msun,
    );
    let max_r = half_extent * 1.45;
    let max_r2 = max_r * max_r;
    let max_w_los = 0.75 * half_extent;
    let inv_r_span = (pbins as f64) / (r_max - r_min);
    let inv_vr_span = (pbins as f64) / (vr_max - vr_min);
    let inv_logt_span = (pbins as f64) / (log_t_max - log_t_min);
    let inv_vb_span = (pbins as f64) / (vb_max - vb_min);

    struct BernoulliAcc {
        w_map: Vec<f64>,
        vr_map: Vec<f64>,
        vbr_map: Vec<f64>,
        logt_map: Vec<f64>,
        hist_tvb: Vec<f64>,
        hist_rvr: Vec<f64>,
        total_out_m: f64,
        total_esc_m: f64,
        total_out_e: f64,
        total_esc_e: f64,
        cold_out_m: f64,
        cold_esc_m: f64,
        warm_out_m: f64,
        warm_esc_m: f64,
        hot_out_m: f64,
        hot_esc_m: f64,
        vb_out_samples: Vec<f64>,
        vesc_out_samples: Vec<f64>,
    }

    let make_acc = || BernoulliAcc {
        w_map: vec![0.0_f64; npix],
        vr_map: vec![0.0_f64; npix],
        vbr_map: vec![0.0_f64; npix],
        logt_map: vec![0.0_f64; npix],
        hist_tvb: vec![0.0_f64; pbins * pbins],
        hist_rvr: vec![0.0_f64; pbins * pbins],
        total_out_m: 0.0,
        total_esc_m: 0.0,
        total_out_e: 0.0,
        total_esc_e: 0.0,
        cold_out_m: 0.0,
        cold_esc_m: 0.0,
        warm_out_m: 0.0,
        warm_esc_m: 0.0,
        hot_out_m: 0.0,
        hot_esc_m: 0.0,
        vb_out_samples: Vec::new(),
        vesc_out_samples: Vec::new(),
    };

    let n_threads = rayon::current_num_threads().max(1);
    let chunk_size = (n / (n_threads * 2).max(1)).max(4096);
    let n_chunks = n.div_ceil(chunk_size);

    let partials: Vec<BernoulliAcc> = (0..n_chunks)
        .into_par_iter()
        .map(|chunk_idx| {
            let start = chunk_idx * chunk_size;
            let end = (start + chunk_size).min(n);
            let mut acc = make_acc();

            for i in start..end {
                let dx = snap.x_kpc[i] as f64 - meta.center[0];
                let dy = snap.y_kpc[i] as f64 - meta.center[1];
                let dz = snap.z_kpc[i] as f64 - meta.center[2];
                let r2 = dx * dx + dy * dy + dz * dz;
                if r2 < 0.0625 || r2 > max_r2 {
                    continue;
                }
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if m <= 0.0 {
                    continue;
                }

                // Edge-on projection coordinates: u along disk x_hat, v along polar axis l_hat, slab |y_hat| < 0.75 half_extent
                let rel = [dx, dy, dz];
                let u = dot3(rel, meta.x_hat);
                let w_los = dot3(rel, meta.y_hat);
                let z_polar = dot3(rel, meta.l_hat);
                let in_map = w_los.abs() <= max_w_los
                    && u.abs() < half_extent
                    && z_polar.abs() < half_extent;

                let r = r2.sqrt();
                let in_shell = r >= r_min && r <= r_max;
                if !in_map && !in_shell {
                    continue;
                }

                let vx = snap.vx_kms[i] as f64;
                let vy = snap.vy_kms[i] as f64;
                let vz = snap.vz_kms[i] as f64;
                let inv_r = 1.0 / r;
                let vr = (vx * dx + vy * dy + vz * dz) * inv_r;

                // Accumulate (r, vr) phase histogram first so non-outflowing particles outside
                // the edge-on map skip potential/log10/Bernoulli work entirely.
                if in_shell && vr >= vr_min && vr <= vr_max {
                    let flux_w = m * vr.abs();
                    let ix = ((r - r_min) * inv_r_span)
                        .floor()
                        .clamp(0.0, (pbins - 1) as f64) as usize;
                    let iy = ((vr - vr_min) * inv_vr_span)
                        .floor()
                        .clamp(0.0, (pbins - 1) as f64) as usize;
                    acc.hist_rvr[iy * pbins + ix] += flux_w;
                }

                let is_outflow_shell = in_shell && vr > v_cut;
                if !in_map && !is_outflow_shell {
                    continue;
                }

                let v2 = vx * vx + vy * vy + vz * vz;
                let temp = (snap.temp_k[i] as f64).max(10.0);
                let x_hi = snap.neutral_fraction(i);
                let log_t = temp.log10();

                let phi_abs = halo_pot.potential_abs_kms2(r);
                let v_esc = (2.0 * phi_abs).sqrt().max(1.0);
                let cs2_iso = isothermal_cs2_kms2(temp, x_hi);
                let vb_pos2 = v2 + 5.0 * cs2_iso;
                let vb_pos = vb_pos2.sqrt();
                let be = 0.5 * vb_pos2 - phi_abs;
                let vb_signed = be.signum() * (2.0 * be.abs()).sqrt();
                let escaping = be > 0.0;
                let vb_ratio = vb_pos / v_esc;

                if in_map {
                    let fx = (u + half_extent) * inv_pix_size;
                    let fy = (half_extent - z_polar) * inv_pix_size; // top = +z_polar
                    let ix = (fx.floor() as isize).clamp(0, map_size as isize - 1) as usize;
                    let iy = (fy.floor() as isize).clamp(0, map_size as isize - 1) as usize;

                    // Splat gently over 1-cell smoothing kernel so biconical structure is smooth and legible
                    let hsml = (snap.hsml_kpc[i] as f64).clamp(0.35 * pix_size, 2.2 * pix_size);
                    let rad_pix = ((hsml * inv_pix_size).ceil() as isize).clamp(1, 2);
                    // Weight edge-on map by outflow flux priority so fast wind isn't washed out by static background
                    let weight = m * (1.0 + (vr.abs() * (1.0 / 120.0)));
                    let w_vr = weight * vr;
                    let w_vbr = weight * vb_ratio;
                    let w_logt = weight * log_t;
                    if rad_pix == 1 {
                        for (ky, dy_p) in (-1isize..=1).enumerate() {
                            let py = iy as isize + dy_p;
                            if py < 0 || py >= map_size as isize {
                                continue;
                            }
                            let row_off = (py as usize) * map_size;
                            let krow = &BERNOULLI_SPLAT_3X3[ky];
                            for (kx, dx_p) in (-1isize..=1).enumerate() {
                                let px = ix as isize + dx_p;
                                if px < 0 || px >= map_size as isize {
                                    continue;
                                }
                                let kw = krow[kx];
                                let idx = row_off + (px as usize);
                                acc.w_map[idx] += weight * kw;
                                acc.vr_map[idx] += w_vr * kw;
                                acc.vbr_map[idx] += w_vbr * kw;
                                acc.logt_map[idx] += w_logt * kw;
                            }
                        }
                    } else {
                        for (ky, dy_p) in (-2isize..=2).enumerate() {
                            let py = iy as isize + dy_p;
                            if py < 0 || py >= map_size as isize {
                                continue;
                            }
                            let row_off = (py as usize) * map_size;
                            let krow = &BERNOULLI_SPLAT_5X5[ky];
                            for (kx, dx_p) in (-2isize..=2).enumerate() {
                                let px = ix as isize + dx_p;
                                if px < 0 || px >= map_size as isize {
                                    continue;
                                }
                                let kw = krow[kx];
                                let idx = row_off + (px as usize);
                                acc.w_map[idx] += weight * kw;
                                acc.vr_map[idx] += w_vr * kw;
                                acc.vbr_map[idx] += w_vbr * kw;
                                acc.logt_map[idx] += w_logt * kw;
                            }
                        }
                    }
                }

                // Accumulate global outflow escape / fountain statistics & 2D (T, v_B) histogram
                if is_outflow_shell {
                    let dmdot = m * vr;
                    let enth = 2.5 * cs2_iso;
                    let dedot = dmdot * (0.5 * v2 + enth);

                    acc.total_out_m += dmdot;
                    acc.total_out_e += dedot;
                    if escaping {
                        acc.total_esc_m += dmdot;
                        acc.total_esc_e += dedot;
                    }

                    match ThermalPhase3::classify(temp) {
                        ThermalPhase3::Cold => {
                            acc.cold_out_m += dmdot;
                            if escaping {
                                acc.cold_esc_m += dmdot;
                            }
                        }
                        ThermalPhase3::Warm => {
                            acc.warm_out_m += dmdot;
                            if escaping {
                                acc.warm_esc_m += dmdot;
                            }
                        }
                        ThermalPhase3::Hot => {
                            acc.hot_out_m += dmdot;
                            if escaping {
                                acc.hot_esc_m += dmdot;
                            }
                        }
                    }

                    if log_t >= log_t_min
                        && log_t <= log_t_max
                        && vb_signed >= vb_min
                        && vb_signed <= vb_max
                    {
                        let ix = ((log_t - log_t_min) * inv_logt_span)
                            .floor()
                            .clamp(0.0, (pbins - 1) as f64) as usize;
                        let iy = ((vb_signed - vb_min) * inv_vb_span)
                            .floor()
                            .clamp(0.0, (pbins - 1) as f64) as usize;
                        acc.hist_tvb[iy * pbins + ix] += dmdot;
                    }

                    if acc.vb_out_samples.len() < 4096 {
                        acc.vb_out_samples.push(vb_pos);
                        acc.vesc_out_samples.push(v_esc);
                    }
                }
            }
            acc
        })
        .collect();

    let mut w_map = vec![0.0_f64; npix];
    let mut vr_map = vec![0.0_f64; npix];
    let mut vbr_map = vec![0.0_f64; npix];
    let mut logt_map = vec![0.0_f64; npix];
    let mut hist_tvb = vec![0.0_f64; pbins * pbins];
    let mut hist_rvr = vec![0.0_f64; pbins * pbins];
    let mut total_out_m = 0.0_f64;
    let mut total_esc_m = 0.0_f64;
    let mut total_out_e = 0.0_f64;
    let mut total_esc_e = 0.0_f64;
    let mut cold_out_m = 0.0_f64;
    let mut cold_esc_m = 0.0_f64;
    let mut warm_out_m = 0.0_f64;
    let mut warm_esc_m = 0.0_f64;
    let mut hot_out_m = 0.0_f64;
    let mut hot_esc_m = 0.0_f64;
    let mut vb_out_samples = Vec::with_capacity(4096);
    let mut vesc_out_samples = Vec::with_capacity(4096);

    for p in partials {
        for idx in 0..npix {
            w_map[idx] += p.w_map[idx];
            vr_map[idx] += p.vr_map[idx];
            vbr_map[idx] += p.vbr_map[idx];
            logt_map[idx] += p.logt_map[idx];
        }
        for idx in 0..(pbins * pbins) {
            hist_tvb[idx] += p.hist_tvb[idx];
            hist_rvr[idx] += p.hist_rvr[idx];
        }
        total_out_m += p.total_out_m;
        total_esc_m += p.total_esc_m;
        total_out_e += p.total_out_e;
        total_esc_e += p.total_esc_e;
        cold_out_m += p.cold_out_m;
        cold_esc_m += p.cold_esc_m;
        warm_out_m += p.warm_out_m;
        warm_esc_m += p.warm_esc_m;
        hot_out_m += p.hot_out_m;
        hot_esc_m += p.hot_esc_m;
        let rem = 4096usize.saturating_sub(vb_out_samples.len());
        if rem > 0 && !p.vb_out_samples.is_empty() {
            let take = rem.min(p.vb_out_samples.len());
            vb_out_samples.extend_from_slice(&p.vb_out_samples[..take]);
            vesc_out_samples.extend_from_slice(&p.vesc_out_samples[..take]);
        }
    }

    let mut map_vr_kms: Vec<Option<f64>> = vec![None; npix];
    let mut map_vb_over_vesc: Vec<Option<f64>> = vec![None; npix];
    let mut map_log_temp: Vec<Option<f64>> = vec![None; npix];
    for idx in 0..npix {
        if w_map[idx].is_finite() && w_map[idx] > 0.0 {
            let inv = 1.0 / w_map[idx];
            let vr = vr_map[idx] * inv;
            let vbr = vbr_map[idx] * inv;
            let logt = logt_map[idx] * inv;
            map_vr_kms[idx] = vr.is_finite().then_some(vr);
            map_vb_over_vesc[idx] = vbr.is_finite().then_some(vbr);
            map_log_temp[idx] = logt.is_finite().then_some(logt);
        }
    }

    // Log-normalize 2D phase histograms into [0, 1] for crisp heatmap rendering
    let normalize_log_hist = |raw: Vec<f64>| -> Vec<f64> {
        let max_v = raw.iter().copied().fold(0.0_f64, f64::max);
        if max_v <= 0.0 {
            return vec![0.0; raw.len()];
        }
        let log_max = max_v.log10();
        let dyn_range = 3.5_f64;
        raw.into_iter()
            .map(|v| {
                if v <= 0.0 {
                    0.0
                } else {
                    ((v.log10() - (log_max - dyn_range)) / dyn_range).clamp(0.0, 1.0)
                }
            })
            .collect()
    };

    let global_f_escape_mass = if total_out_m > 0.0 {
        (total_esc_m / total_out_m).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let global_f_escape_energy = if total_out_e > 0.0 {
        (total_esc_e / total_out_e).clamp(0.0, 1.0)
    } else {
        0.0
    };

    BernoulliDiagnosticsResult {
        map_size,
        half_extent_kpc: half_extent,
        map_vr_kms,
        map_vb_over_vesc,
        map_log_temp,
        phase_bins: pbins,
        log_t_min,
        log_t_max,
        vb_min_kms: vb_min,
        vb_max_kms: vb_max,
        phase_logt_vb_flux: normalize_log_hist(hist_tvb),
        r_hist_min_kpc: r_min,
        r_hist_max_kpc: r_max,
        vr_min_kms: vr_min,
        vr_max_kms: vr_max,
        phase_r_vr_flux: normalize_log_hist(hist_rvr),
        global_f_escape_mass,
        global_f_fountain_mass: if total_out_m > 0.0 {
            1.0 - global_f_escape_mass
        } else {
            0.0
        },
        global_f_escape_energy,
        cold_f_escape_mass: if cold_out_m > 0.0 {
            (cold_esc_m / cold_out_m).clamp(0.0, 1.0)
        } else {
            0.0
        },
        warm_f_escape_mass: if warm_out_m > 0.0 {
            (warm_esc_m / warm_out_m).clamp(0.0, 1.0)
        } else {
            0.0
        },
        hot_f_escape_mass: if hot_out_m > 0.0 {
            (hot_esc_m / hot_out_m).clamp(0.0, 1.0)
        } else {
            0.0
        },
        median_v_bernoulli_out_kms: sorted_percentile(&mut vb_out_samples, 0.50),
        median_v_esc_kms: sorted_percentile(&mut vesc_out_samples, 0.50),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// 3. Down-the-Barrel (DTB) Resonant Absorption + P-Cygni Spectroscopy Engine
// ---------------------------------------------------------------------------

/// Compute ion number density $n_{\rm ion}$ [cm^-3] for any supported DTB probe.
#[inline]
fn dtb_ion_number_density(
    ion: DtbIonId,
    nh_cm3: f64,
    temp_k: f64,
    z_zsun: f64,
    x_hi: f64,
    redshift: f64,
) -> f64 {
    match ion {
        DtbIonId::MgII => ion_number_density(IonId::MgII, nh_cm3, temp_k, z_zsun, redshift),
        DtbIonId::SiII => ion_number_density(IonId::SiII, nh_cm3, temp_k, z_zsun, redshift),
        DtbIonId::CIV => ion_number_density(IonId::CIV, nh_cm3, temp_k, z_zsun, redshift),
        DtbIonId::OVI => ion_number_density(IonId::OVI, nh_cm3, temp_k, z_zsun, redshift),
        DtbIonId::NaID => {
            // Na I D (IP = 5.14 eV) traces cold, dusty neutral outflow clouds (T < 1.5e4 K).
            // Solar Na/H = 10^-5.76 = 1.74e-6, dust depletion ~ 0.12, ionization balance scaling with x_HI & n_H.
            if temp_k > 2.5e4 {
                return 0.0;
            }
            let na_solar = 1.74e-6;
            let dust_dep = 0.12;
            let temp_supp = (1.0 / (1.0 + (temp_k / 1.1e4).powi(4))).clamp(0.0, 1.0);
            let f_nai = (x_hi.clamp(0.0, 1.0) * (nh_cm3 / (nh_cm3 + 0.08)).powf(0.45) * 0.32
                * temp_supp)
                .clamp(0.0, 0.5);
            nh_cm3.max(0.0) * na_solar * z_zsun.max(0.0) * dust_dep * f_nai
        }
    }
}

/// Precomputed 1D normalized Gaussian LSF convolution kernel reusable across multiple spectra.
struct GaussianKernel1D {
    half: usize,
    weights: Vec<f64>,
}

impl GaussianKernel1D {
    fn new(dv_kms: f64, fwhm_kms: f64) -> Option<Self> {
        if fwhm_kms <= dv_kms * 0.5 {
            return None;
        }
        let sigma = fwhm_kms / 2.354_820_045;
        let step = dv_kms / sigma;
        let neg_half_step2 = -0.5 * step * step;
        let half = ((3.5 / step).ceil() as usize).clamp(1, 64);
        let mut weights = vec![0.0_f64; 2 * half + 1];
        weights[half] = 1.0;
        let mut ksum = 1.0;
        for k in 1..=half {
            let kf = k as f64;
            let w = (kf * kf * neg_half_step2).exp();
            weights[half - k] = w;
            weights[half + k] = w;
            ksum += 2.0 * w;
        }
        let inv_ksum = 1.0 / ksum;
        for w in &mut weights {
            *w *= inv_ksum;
        }
        Some(Self { half, weights })
    }

    fn convolve(&self, vals: &[f64]) -> Vec<f64> {
        let n = vals.len();
        if n == 0 {
            return Vec::new();
        }
        let mut out = vec![0.0; n];
        let max_i = n as isize - 1;
        let half = self.half;
        let half_i = half as isize;
        let left_end = half.min(n);
        let right_start = n.saturating_sub(half).max(left_end);

        for (i, slot) in out.iter_mut().enumerate().take(left_end) {
            let mut acc = 0.0;
            let base = i as isize - half_i;
            for (j, &w) in self.weights.iter().enumerate() {
                let idx = (base + j as isize).clamp(0, max_i) as usize;
                acc += vals[idx] * w;
            }
            *slot = acc;
        }
        for (i, slot) in out.iter_mut().enumerate().take(right_start).skip(left_end) {
            let slice = &vals[i - half..=i + half];
            let mut acc = 0.0;
            for (&v, &w) in slice.iter().zip(self.weights.iter()) {
                acc += v * w;
            }
            *slot = acc;
        }
        for (i, slot) in out.iter_mut().enumerate().take(n).skip(right_start) {
            let mut acc = 0.0;
            let base = i as isize - half_i;
            for (j, &w) in self.weights.iter().enumerate() {
                let idx = (base + j as isize).clamp(0, max_i) as usize;
                acc += vals[idx] * w;
            }
            *slot = acc;
        }
        out
    }
}

/// Convolve a 1D spectrum on a uniform velocity grid with a Gaussian LSF of given FWHM [km/s].
#[cfg(test)]
fn convolve_gaussian_1d(vals: &[f64], dv_kms: f64, fwhm_kms: f64) -> Vec<f64> {
    if vals.is_empty() {
        return Vec::new();
    }
    match GaussianKernel1D::new(dv_kms, fwhm_kms) {
        Some(k) => k.convolve(vals),
        None => vals.to_vec(),
    }
}

/// Synthesize an inclination-dependent Down-the-Barrel (DTB) mock spectrum for `Mg II`,
/// `Si II + Si II*`, `C IV`, `O VI`, or `Na I D` by casting a spatial bundle of radial
/// sightlines from central star-forming regions outward along the observer line of sight.
pub fn synthesize_down_the_barrel(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
) -> DownTheBarrelResult {
    let meta = resolve_galaxy_meta(snap, req);
    synthesize_down_the_barrel_with_meta(snap, req, &meta)
}

fn synthesize_down_the_barrel_with_meta(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
    meta: &ResolvedGalaxyMeta,
) -> DownTheBarrelResult {
    let t0 = Instant::now();
    let ion = req
        .dtb_ion
        .as_deref()
        .and_then(DtbIonId::from_name)
        .unwrap_or(DtbIonId::MgII);
    let spec = ion.spec();

    let inc_deg = req.inclination_deg.unwrap_or(15.0).clamp(0.0, 90.0);
    let inc_rad = inc_deg.to_radians();
    let num_rays = req.dtb_num_rays.unwrap_or(25).clamp(9, 64);
    let b_turb = req.dtb_b_turb_kms.unwrap_or(22.0).clamp(2.0, 120.0);
    let lsf_fwhm = req.dtb_lsf_fwhm_kms.unwrap_or(35.0).clamp(5.0, 200.0);
    let include_em = req.include_pcygni_emission.unwrap_or(true);
    let r_max = req
        .r_max_kpc
        .filter(|v| v.is_finite())
        .unwrap_or((0.45 * meta.rvir_kpc).clamp(0.2, 80.0))
        .clamp(0.2, 200.0);

    // Observer unit vector n_obs = sin(i) * x_hat + cos(i) * l_hat
    let sin_i = inc_rad.sin();
    let cos_i = inc_rad.cos();
    let n_obs = [
        sin_i * meta.x_hat[0] + cos_i * meta.l_hat[0],
        sin_i * meta.x_hat[1] + cos_i * meta.l_hat[1],
        sin_i * meta.x_hat[2] + cos_i * meta.l_hat[2],
    ];
    // Orthonormal sky-plane basis perpendicular to n_obs:
    // e1 = cos(i)*x_hat - sin(i)*l_hat, e2 = y_hat
    let e1 = [
        cos_i * meta.x_hat[0] - sin_i * meta.l_hat[0],
        cos_i * meta.x_hat[1] - sin_i * meta.l_hat[1],
        cos_i * meta.x_hat[2] - sin_i * meta.l_hat[2],
    ];
    let e2 = meta.y_hat;

    // Generate deterministic golden-spiral aperture of continuum starlight origins
    // across the central star-forming disk (radius R_sf ~ 0.02 R_vir)
    let r_ap_kpc = (0.020 * meta.rvir_kpc).clamp(0.02, 4.0);
    let mut ray_origins = Vec::with_capacity(num_rays);
    let golden_angle = PI * (3.0 - 5.0_f64.sqrt());
    for k in 0..num_rays {
        let frac = ((k as f64) + 0.5) / (num_rays as f64);
        let rad = r_ap_kpc * frac.sqrt();
        let phi = (k as f64) * golden_angle;
        let ox = rad * phi.cos();
        let oy = rad * phi.sin();
        // Origin lies in the galactic disk plane (z_disk = 0), projected onto sky plane
        let pos = [
            ox * meta.x_hat[0] + oy * meta.y_hat[0],
            ox * meta.x_hat[1] + oy * meta.y_hat[1],
            ox * meta.x_hat[2] + oy * meta.y_hat[2],
        ];
        // Sky-plane coordinates of this ray origin
        let u0 = dot3(pos, e1);
        let v0 = dot3(pos, e2);
        let s0 = dot3(pos, n_obs);
        ray_origins.push((u0, v0, s0));
    }

    // Velocity grid: [-1000, +1000] km/s with 251 pixels (dv = 8 km/s)
    const N_VEL: usize = 251;
    const V_MIN: f64 = -1000.0;
    const V_MAX: f64 = 1000.0;
    let dv = (V_MAX - V_MIN) / ((N_VEL - 1) as f64);
    let velocity_kms: Vec<f64> = (0..N_VEL).map(|k| V_MIN + (k as f64) * dv).collect();

    // Per-cell projection onto the ray bundle (front-side s > s0 absorbs starlight;
    // back-side s < s0 + off-axis biconical envelope produces redshifted P-Cygni / Si II* emission!)
    let n_cells = snap.len();
    let redshift = snap.meta.redshift;

    // Pre-extract active ion cells (filtering tiny ion densities for speed)
    struct IonParcel {
        u: f64,
        v: f64,
        s: f64,
        r_perp: f64,
        h_eff: f64,
        inv_h_eff2: f64,
        /// Peak normalized 2D column density $n_{\rm ion}\,V_i\,\mathrm{CM\_PER\_KPC}\cdot\frac{9}{4\pi h_{\rm eff}^2}$ [$\mathrm{cm}^{-2}$].
        col_peak_cm2: f64,
        /// Cell ion number proxy $n_{\rm ion}\,V_i$ [$\mathrm{cm}^{-3}\,\mathrm{kpc}^3$] for scattered emission weighting.
        ion_number_kpc3: f64,
        v_los: f64,
        b_kms: f64,
        r_kpc: f64,
        is_back_or_side: bool,
    }

    let cloudy_lut = match ion {
        DtbIonId::MgII => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift,
            crate::ionization::IonizationModel::default(),
            &[IonId::MgII],
        )),
        DtbIonId::SiII => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift,
            crate::ionization::IonizationModel::default(),
            &[IonId::SiII],
        )),
        DtbIonId::CIV => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift,
            crate::ionization::IonizationModel::default(),
            &[IonId::CIV],
        )),
        DtbIonId::OVI => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift,
            crate::ionization::IonizationModel::default(),
            &[IonId::OVI],
        )),
        DtbIonId::NaID => None,
    };

    let r_max2 = r_max * r_max;
    let r_ap_45 = r_ap_kpc * 4.5;
    let b_turb2 = b_turb * b_turb;
    let b_th_coeff = (2.0 * K_BOLTZ_CGS / (spec.atomic_mass_amu * AMU_G)) * 1.0e-10;
    let col_norm_const = CM_PER_KPC * (9.0 / (4.0 * PI));
    let inv_dv = 1.0 / dv;

    let parcels: Vec<IonParcel> = (0..n_cells)
        .into_par_iter()
        .filter_map(|i| {
            let dx = snap.x_kpc[i] as f64 - meta.center[0];
            let dy = snap.y_kpc[i] as f64 - meta.center[1];
            let dz = snap.z_kpc[i] as f64 - meta.center[2];
            let r2 = dx * dx + dy * dy + dz * dz;
            if r2 < 0.09 || r2 > r_max2 {
                return None;
            }
            let r = r2.sqrt();
            let rel = [dx, dy, dz];
            let u = dot3(rel, e1);
            let v = dot3(rel, e2);

            // Physical cell volume $V_i = m_i / \rho_i$ [kpc^3] (matching `projections.rs` & `fits_export.rs`).
            const THREE_OVER_4PI: f64 = 3.0 / (4.0 * PI);
            let vol_kpc3 = cell_volume_kpc3(snap, i);
            let r_cell_kpc = (THREE_OVER_4PI * vol_kpc3).cbrt();
            // Full 2D kernel support radius: respect physical `hsml_kpc`, floored at
            // `MIN_KERNEL_SUPPORT_RCELL * r_cell_kpc` for gap-free coverage without artificially
            // inflating compact cold ISM/outflow cells to a fixed 0.45 kpc floor.
            let h_eff = (snap.hsml_kpc[i] as f64)
                .max(MIN_KERNEL_SUPPORT_RCELL * r_cell_kpc)
                .max(1.0e-3);

            // Cull cells outside the continuum aperture and P-Cygni scattering halo BEFORE
            // paying the CLOUDY LUT / neutral_fraction evaluation cost.
            let r_perp2 = u * u + v * v;
            let max_perp = r_ap_45 + h_eff;
            if r_perp2 > max_perp * max_perp {
                return None;
            }
            let r_perp = r_perp2.sqrt();

            let nh = (snap.nh_cm3[i] as f64).max(0.0);
            let temp = (snap.temp_k[i] as f64).max(10.0);
            let z_zsun = (snap.metallicity_zsun[i] as f64).clamp(1.0e-3, 10.0);
            let n_ion = match (ion, cloudy_lut.as_ref()) {
                (DtbIonId::MgII, Some(lut)) => lut.ion_number_density(IonId::MgII, nh, temp, z_zsun),
                (DtbIonId::SiII, Some(lut)) => lut.ion_number_density(IonId::SiII, nh, temp, z_zsun),
                (DtbIonId::CIV, Some(lut)) => lut.ion_number_density(IonId::CIV, nh, temp, z_zsun),
                (DtbIonId::OVI, Some(lut)) => lut.ion_number_density(IonId::OVI, nh, temp, z_zsun),
                _ => {
                    let x_hi = if matches!(ion, DtbIonId::NaID) {
                        snap.neutral_fraction(i)
                    } else {
                        0.0
                    };
                    dtb_ion_number_density(ion, nh, temp, z_zsun, x_hi, redshift)
                }
            };
            if n_ion < 1.0e-12 {
                return None;
            }
            let s = dot3(rel, n_obs);

            let inv_h_eff2 = 1.0 / (h_eff * h_eff);
            let ion_number_kpc3 = n_ion * vol_kpc3;
            // Normalized 2D kernel prefactor so $\int_0^{h_{\rm eff}} 2\pi b\,W_{\rm 2D}(b; h_{\rm eff})\,db = 1$
            // for $W_{\rm 2D}(b; h_{\rm eff}) = \frac{9}{4\pi h_{\rm eff}^2}(1 - b^2/h_{\rm eff}^2)^{5/4}$.
            let col_peak_cm2 = ion_number_kpc3 * col_norm_const * inv_h_eff2;

            let vel = [
                snap.vx_kms[i] as f64,
                snap.vy_kms[i] as f64,
                snap.vz_kms[i] as f64,
            ];
            // Sign convention: gas moving TOWARD observer (+n_obs) has v_los < 0 (BLUESHIFTED!)
            let v_los = -dot3(vel, n_obs);
            let b_th2 = b_th_coeff * temp;
            let b_kms = (b_th2 + b_turb2).sqrt().clamp(8.0, 260.0);
            let is_back_or_side = s <= 0.0 || r_perp > r_ap_kpc;

            Some(IonParcel {
                u,
                v,
                s,
                r_perp,
                h_eff,
                inv_h_eff2,
                col_peak_cm2,
                ion_number_kpc3,
                v_los,
                b_kms,
                r_kpc: r,
                is_back_or_side,
            })
        })
        .collect();

    // Filter foreground aperture-overlapping parcels into a compact slice (~20x fewer entries
    // than the full P-Cygni scattering halo) before computing per-ray optical depths.
    let min_s0 = ray_origins
        .iter()
        .map(|&(_, _, s0)| s0)
        .fold(f64::INFINITY, f64::min);
    let max_ray_r = ray_origins
        .iter()
        .map(|&(u0, v0, _)| (u0 * u0 + v0 * v0).sqrt())
        .fold(0.0_f64, f64::max);
    let fg_parcels: Vec<&IonParcel> = parcels
        .iter()
        .filter(|p| p.s > min_s0 + 0.15 && p.r_perp <= max_ray_r + p.h_eff)
        .collect();

    // Compute per-ray optical depth profiles tau_ray[ray][v] in parallel with parcel-outer /
    // ray-inner loop order so each foreground parcel evaluates faddeeva_voigt_h ONCE across all
    // aperture rays it intersects.
    let sigma_blue = VOIGT_SIGMA_V_PREFACTOR * spec.f_osc_blue * spec.lambda_blue_ang;
    let sigma_red = VOIGT_SIGMA_V_PREFACTOR * spec.f_osc_red * spec.lambda_red_ang;
    let damping_blue_const = spec.gamma_blue_s * spec.lambda_blue_ang * 1.0e-13 / (4.0 * PI);
    let damping_red_const = spec.gamma_red_s * spec.lambda_red_ang * 1.0e-13 / (4.0 * PI);
    let inv_sqrt_pi = 1.0 / PI.sqrt();

    struct RayAccum {
        tau_b: Vec<[f64; N_VEL]>,
        tau_r: Vec<[f64; N_VEL]>,
        col_n: Vec<f64>,
    }

    let make_accum = || RayAccum {
        tau_b: vec![[0.0_f64; N_VEL]; num_rays],
        tau_r: vec![[0.0_f64; N_VEL]; num_rays],
        col_n: vec![0.0_f64; num_rays],
    };

    let ray_accum = fg_parcels
        .par_iter()
        .fold(make_accum, |mut acc, &p| {
            let mut hits = [(0usize, 0.0_f64); 64];
            let mut n_hits = 0usize;
            for (r_idx, &(u0, v0, s0)) in ray_origins.iter().enumerate() {
                if p.s <= s0 + 0.15 {
                    continue;
                }
                let du = p.u - u0;
                let dv_sky = p.v - v0;
                let b2 = du * du + dv_sky * dv_sky;
                let q2 = b2 * p.inv_h_eff2;
                if q2 >= 1.0 {
                    continue;
                }
                let one_minus_q2 = 1.0 - q2;
                let dn_col = p.col_peak_cm2 * one_minus_q2 * one_minus_q2.sqrt().sqrt();
                if dn_col <= 0.0 {
                    continue;
                }
                acc.col_n[r_idx] += dn_col;
                hits[n_hits] = (r_idx, dn_col);
                n_hits += 1;
            }
            if n_hits == 0 {
                return acc;
            }

            let inv_b = 1.0 / p.b_kms;
            let a_b = damping_blue_const * inv_b;
            let a_r = damping_red_const * inv_b;
            let scale_b = sigma_blue * inv_b * inv_sqrt_pi;
            let scale_r = sigma_red * inv_b * inv_sqrt_pi;

            let v_lo_idx = (((p.v_los - 5.5 * p.b_kms - V_MIN) / dv).floor() as isize)
                .clamp(0, (N_VEL - 1) as isize) as usize;
            let v_hi_idx = (((p.v_los + 5.5 * p.b_kms - V_MIN) / dv).ceil() as isize)
                .clamp(0, (N_VEL - 1) as isize) as usize;

            let hit_slice = &hits[..n_hits];
            let (x0, inv_width) = line_in_frequency(p.v_los, p.b_kms);
            for k in v_lo_idx..=v_hi_idx {
                let u_voigt = (frequency_offset(velocity_kms[k]) - x0) * inv_width;
                let h_b = faddeeva_voigt_h(a_b, u_voigt) * scale_b;
                for &(r_idx, dn_col) in hit_slice {
                    acc.tau_b[r_idx][k] += dn_col * h_b;
                }
                if spec.is_resonant_doublet {
                    let h_r = faddeeva_voigt_h(a_r, u_voigt) * scale_r;
                    for &(r_idx, dn_col) in hit_slice {
                        acc.tau_r[r_idx][k] += dn_col * h_r;
                    }
                }
            }
            acc
        })
        .reduce(make_accum, |mut a, b| {
            for r_idx in 0..num_rays {
                a.col_n[r_idx] += b.col_n[r_idx];
                let ab = &mut a.tau_b[r_idx];
                let bb = &b.tau_b[r_idx];
                for k in 0..N_VEL {
                    ab[k] += bb[k];
                }
                if spec.is_resonant_doublet {
                    let ar = &mut a.tau_r[r_idx];
                    let br = &b.tau_r[r_idx];
                    for k in 0..N_VEL {
                        ar[k] += br[k];
                    }
                }
            }
            a
        });

    // Aggregate continuum-averaged transmission across the ray bundle
    let inv_nrays = 1.0 / (num_rays as f64);
    let mut flux_abs_blue_raw = vec![0.0_f64; N_VEL];
    let mut flux_abs_red_raw = vec![0.0_f64; N_VEL];
    let mut tau_blue_mean = vec![0.0_f64; N_VEL];
    let mut cf_true_raw = vec![0.0_f64; N_VEL];
    let mut col_mean = 0.0_f64;

    for r_idx in 0..num_rays {
        let tb = &ray_accum.tau_b[r_idx];
        let tr = &ray_accum.tau_r[r_idx];
        col_mean += ray_accum.col_n[r_idx] * inv_nrays;
        for k in 0..N_VEL {
            let t_b = tb[k];
            let t_r = if spec.is_resonant_doublet {
                tr[k]
            } else {
                0.5 * t_b
            };
            flux_abs_blue_raw[k] += (-t_b).exp() * inv_nrays;
            flux_abs_red_raw[k] += (-t_r).exp() * inv_nrays;
            tau_blue_mean[k] += t_b * inv_nrays;
            if t_b > 0.08 {
                cf_true_raw[k] += inv_nrays;
            }
        }
    }

    // Convolve absorption profiles with instrumental LSF (reusing one precomputed 1D kernel)
    let lsf_kernel = GaussianKernel1D::new(dv, lsf_fwhm);
    let apply_lsf = |raw: &[f64]| -> Vec<f64> {
        match lsf_kernel.as_ref() {
            Some(k) => k.convolve(raw),
            None => raw.to_vec(),
        }
    };
    let flux_abs_blue = apply_lsf(&flux_abs_blue_raw);
    let flux_abs_red_aligned = apply_lsf(&flux_abs_red_raw);

    // Compute doublet-inverted covering fraction C_f(v) on the convolved doublet profiles
    let covering_fraction_doublet: Vec<f64> = (0..N_VEL)
        .map(|k| {
            if spec.is_resonant_doublet {
                invert_doublet_covering_fraction(flux_abs_blue[k], flux_abs_red_aligned[k])
            } else {
                // For non-doublet Si II 1260, fall back to geometric true covering fraction
                cf_true_raw[k]
            }
        })
        .collect();

    // Synthesize redshifted P-Cygni resonant scattered emission + fine-structure Si II* 1265 fluorescent emission
    let mut flux_em_raw = vec![0.0_f64; N_VEL];
    let mut flux_fluor_raw = vec![0.0_f64; N_VEL];

    if include_em {
        // Compute total absorbed EW (photon conservation in single-scattering wind: scattered emission ~ f_esc_em * absorbed flux)
        let abs_area: f64 = flux_abs_blue_raw
            .iter()
            .map(|&f| (1.0 - f).max(0.0) * dv)
            .sum();

        // Precompute invariant resonant escape sigmoid LUT once across all velocity bins
        let mut res_esc_lut = [0.0_f64; N_VEL];
        for k in 0..N_VEL {
            res_esc_lut[k] = 1.0 / (1.0 + (-(velocity_kms[k] - 25.0) / 55.0).exp());
        }
        let inv_sqrt_tau = 1.0 / TAU.sqrt();
        let inv_sqrt_2 = 1.0 / SQRT_2;

        // Accumulate velocity distribution of back-side & side-lobe wind gas (producing redshifted P-Cygni emission)
        let mut em_profile = [0.0_f64; N_VEL];
        let mut fluor_profile = [0.0_f64; N_VEL];
        let mut em_sum = 0.0_f64;
        let mut fluor_sum = 0.0_f64;
        let is_si2 = ion == DtbIonId::SiII;

        for p in &parcels {
            if !p.is_back_or_side {
                continue;
            }
            // Geometric dilution 1 / r^2 weighting of central UV continuum illuminating the scattering cloud
            let illum = p.ion_number_kpc3 / (p.r_kpc * p.r_kpc + 4.0);
            if illum <= 0.0 {
                continue;
            }
            let sig = (p.b_kms * inv_sqrt_2).max(20.0);
            let inv_sig = 1.0 / sig;
            let norm_g = illum * inv_sig * inv_sqrt_tau;
            let v_lo_idx = (((p.v_los - 3.5 * sig - V_MIN) * inv_dv).floor() as isize)
                .clamp(0, (N_VEL - 1) as isize) as usize;
            let v_hi_idx = (((p.v_los + 3.5 * sig - V_MIN) * inv_dv).ceil() as isize)
                .clamp(0, (N_VEL - 1) as isize) as usize;

            for k in v_lo_idx..=v_hi_idx {
                let x = (velocity_kms[k] - p.v_los) * inv_sig;
                let df = norm_g * (-0.5 * x * x).exp();
                let de = df * res_esc_lut[k];
                em_profile[k] += de;
                em_sum += de * dv;

                // Fine-structure Si II* 1265 is optically thin (non-resonant!) so it escapes symmetrically
                // from BOTH approaching and receding lobes (Prochaska+11; Xu+22 CLASSY!)
                if is_si2 {
                    fluor_profile[k] += df;
                    fluor_sum += df * dv;
                }
            }
        }

        // Scale P-Cygni emission amplitude by physically realistic dust-attenuated photon survival
        // (resonant scattering efficiency ~ 0.35 for Mg II/C IV, lower 0.18 for dusty Na I D, 0.25 for O VI)
        let pcygni_eff = match ion {
            DtbIonId::MgII => 0.42,
            DtbIonId::SiII => 0.24,
            DtbIonId::CIV => 0.34,
            DtbIonId::OVI => 0.22,
            DtbIonId::NaID => 0.18,
        };
        // Face-on sees full receding back cone; edge-on has higher disk dust obscuration of back cone
        let dust_geom_factor = 0.45 + 0.55 * cos_i;
        let target_em_area = abs_area * pcygni_eff * dust_geom_factor;

        if em_sum > 1.0e-30 && target_em_area > 0.0 {
            let scale = target_em_area / em_sum;
            for k in 0..N_VEL {
                flux_em_raw[k] = (em_profile[k] * scale).min(1.25);
            }
        }
        if is_si2 && fluor_sum > 1.0e-30 && abs_area > 0.0 {
            // Si II* 1265 fluorescent channel absorbs ~45% of scattered Si II 1260 photons
            let target_f_area = abs_area * 0.42 * (0.55 + 0.45 * cos_i);
            let scale = target_f_area / fluor_sum;
            for k in 0..N_VEL {
                flux_fluor_raw[k] = (fluor_profile[k] * scale).min(1.1);
            }
        }
    }

    let flux_emission = apply_lsf(&flux_em_raw);
    let flux_fluorescent_aligned = apply_lsf(&flux_fluor_raw);

    // Combine total observed flux in the primary transition's velocity window:
    // F_tot(v) = F_abs_blue(v) + F_em(v)
    // Plus for narrow doublets whose red partner falls inside [-1000, +1000] km/s (Na I D +304, C IV +499, Mg II +769),
    // include the shifted red doublet partner multiplicatively so the spectrum looks like real COS/KCWI data!
    let mut flux_total = vec![1.0_f64; N_VEL];
    for k in 0..N_VEL {
        let mut f_abs = flux_abs_blue[k];
        if spec.is_resonant_doublet && spec.doublet_sep_kms < 900.0 {
            let v_shifted = velocity_kms[k] - spec.doublet_sep_kms;
            if (V_MIN..=V_MAX).contains(&v_shifted) {
                let fk = (v_shifted - V_MIN) / dv;
                let i0 = (fk.floor() as usize).min(N_VEL - 2);
                let t = fk - (i0 as f64);
                let f_red = flux_abs_red_aligned[i0] * (1.0 - t)
                    + flux_abs_red_aligned[i0 + 1] * t;
                f_abs *= f_red;
            }
        }
        flux_total[k] = (f_abs + flux_emission[k]).max(0.0);
    }

    // Extract empirical observer kinematics strictly on the primary blue absorption profile
    let mut ew_kms_sum = 0.0_f64;
    let mut v_ew_sum = 0.0_f64;
    let mut cf_weight_sum = 0.0_f64;
    let mut cf_val_sum = 0.0_f64;

    for k in 0..N_VEL {
        let d = (1.0 - flux_abs_blue[k]).max(0.0);
        ew_kms_sum += d * dv;
        v_ew_sum += d * velocity_kms[k] * dv;
        if d > 0.05 {
            cf_weight_sum += d;
            cf_val_sum += d * covering_fraction_doublet[k];
        }
    }

    let v_cen_kms = if ew_kms_sum > 1.0e-6 {
        v_ew_sum / ew_kms_sum
    } else {
        0.0
    };

    // Cumulative absorption EW from red -> blue (standard Heckman+15 / Xu+22 CLASSY definition:
    // v_50 is 50% cumulative absorption, v_90 is 90% blueward outflow velocity, v_max is 98% blue wing)
    let mut v_50_kms = v_cen_kms;
    let mut v_90_kms = v_cen_kms;
    let mut v_max_kms = v_cen_kms;
    if ew_kms_sum > 1.0e-6 {
        let mut cum = 0.0_f64;
        let mut found_50 = false;
        let mut found_90 = false;
        let mut found_98 = false;
        for k in (0..N_VEL).rev() {
            let d = (1.0 - flux_abs_blue[k]).max(0.0) * dv;
            cum += d;
            let frac = cum / ew_kms_sum;
            if !found_50 && frac >= 0.50 {
                v_50_kms = velocity_kms[k];
                found_50 = true;
            }
            if !found_90 && frac >= 0.90 {
                v_90_kms = velocity_kms[k];
                found_90 = true;
            }
            if !found_98 && frac >= 0.98 {
                v_max_kms = velocity_kms[k];
                found_98 = true;
            }
        }
    }

    // Rest-frame Equivalent Widths [Angstrom]: EW_ang = (lambda_0 / c) * integral (1 - F) dv
    let kms_to_ang = spec.lambda_blue_ang / C_LIGHT_KMS;
    let ew_abs_ang = ew_kms_sum * kms_to_ang;
    let em_kms_sum: f64 = flux_emission.iter().map(|&e| e.max(0.0) * dv).sum();
    let ew_em_ang = em_kms_sum * kms_to_ang;
    let ew_net_ang = ew_abs_ang - ew_em_ang;
    let mean_covering_fraction = if cf_weight_sum > 0.0 {
        (cf_val_sum / cf_weight_sum).clamp(0.0, 1.0)
    } else {
        0.0
    };

    DownTheBarrelResult {
        ion: spec.code.to_string(),
        ion_label: spec.label.to_string(),
        transition_label: spec.transition_label.to_string(),
        survey_ref: spec.survey_ref.to_string(),
        lambda_blue_ang: spec.lambda_blue_ang,
        lambda_red_ang: spec.lambda_red_ang,
        is_resonant_doublet: spec.is_resonant_doublet,
        fluorescent_label: spec.fluorescent_label.map(|s| s.to_string()),
        doublet_sep_kms: spec.doublet_sep_kms,
        inclination_deg: inc_deg,
        num_rays,
        b_turb_kms: b_turb,
        lsf_fwhm_kms: lsf_fwhm,
        include_pcygni_emission: include_em,
        velocity_kms,
        flux_total,
        flux_abs_blue,
        flux_abs_red_aligned,
        flux_emission,
        flux_fluorescent_aligned,
        covering_fraction_true: cf_true_raw,
        covering_fraction_doublet,
        tau_blue: tau_blue_mean,
        v_cen_kms,
        v_50_kms,
        v_90_kms,
        v_max_kms,
        ew_abs_ang,
        ew_em_ang,
        ew_net_ang,
        mean_covering_fraction,
        log10_column_density_cm2: col_mean.max(1.0).log10(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// 4. Built-in Literature Benchmarks (TNG50 Nelson+19, TIGRESS Kim+20, CLASSY Xu+22, Heckman+15)
// ---------------------------------------------------------------------------

/// Build verified literature scaling relations and individual observed galaxy benchmarks
/// for direct overlay against simulated outflow properties.
pub fn builtin_outflow_benchmarks(m_star_msun: f64, sigma_sfr: f64) -> OutflowBenchmarksBundle {
    // 1. eta_M vs log10(M_star / M_sun)
    let log_ms_grid = [7.5, 8.0, 8.5, 9.0, 9.5, 10.0, 10.3, 10.6, 11.0, 11.4];

    // TNG50 Nelson et al. (2019), Fig. 5 (r = 10 kpc, v_r > 0, z ~ 0.1-1):
    // U-shaped: SN-driven decline at low M*, turnover at ~10^10.3 Msun, kinetic SMBH AGN rise above 10^10.5 Msun
    let tng50_10kpc: Vec<ScalingCurvePoint> = log_ms_grid
        .iter()
        .map(|&lm| {
            let eta_sn = 1.6 * 10.0_f64.powf(-0.42 * (lm - 9.5));
            let eta_agn = if lm > 10.2 {
                0.75 * 10.0_f64.powf(0.95 * (lm - 10.5))
            } else {
                0.0
            };
            let y = (eta_sn + eta_agn).clamp(0.15, 60.0);
            ScalingCurvePoint {
                x: lm,
                y,
                y_lo: Some(y * 0.55),
                y_hi: Some(y * 1.75),
            }
        })
        .collect();

    // CLASSY Xu et al. (2022, ApJ, 933, 222) UV absorption empirical mass loading scaling:
    // eta_M ~ 1.8 * (M* / 10^9 Msun)^-0.38
    let classy_mstar: Vec<ScalingCurvePoint> = [7.5, 8.0, 8.5, 9.0, 9.5, 10.0, 10.5]
        .iter()
        .map(|&lm| {
            let y = 1.9 * 10.0_f64.powf(-0.38 * (lm - 9.0));
            ScalingCurvePoint {
                x: lm,
                y,
                y_lo: Some(y * 0.45),
                y_hi: Some(y * 2.1),
            }
        })
        .collect();

    // TIGRESS Kim et al. (2020) energy/momentum-calibrated dwarf-to-L* track
    let tigress_mstar: Vec<ScalingCurvePoint> = [8.0, 8.5, 9.0, 9.5, 10.0, 10.5, 11.0]
        .iter()
        .map(|&lm| {
            let y = 1.1 * 10.0_f64.powf(-0.34 * (lm - 9.5));
            ScalingCurvePoint {
                x: lm,
                y,
                y_lo: Some(y * 0.6),
                y_hi: Some(y * 1.6),
            }
        })
        .collect();

    // 2. Loading vs log10(Sigma_SFR [Msun yr^-1 kpc^-2]) (TIGRESS Kim+20, Heckman+15)
    let log_sig_grid = [-3.0, -2.5, -2.0, -1.5, -1.0, -0.5, 0.0, 0.5, 1.0];
    // Kim+20 Eq. (27): eta_M(cool+hot) ~ 0.52 * (Sigma_SFR / 0.1)^-0.44
    let tigress_eta_m_sig: Vec<ScalingCurvePoint> = log_sig_grid
        .iter()
        .map(|&ls| {
            let y = 0.52 * 10.0_f64.powf(-0.44 * (ls + 1.0));
            ScalingCurvePoint {
                x: ls,
                y,
                y_lo: Some(y * 0.62),
                y_hi: Some(y * 1.55),
            }
        })
        .collect();

    // Kim+20 Eq. (28): eta_E(hot) ~ 0.14 * (Sigma_SFR / 0.1)^-0.12
    let tigress_eta_e_sig: Vec<ScalingCurvePoint> = log_sig_grid
        .iter()
        .map(|&ls| {
            let y = 0.14 * 10.0_f64.powf(-0.12 * (ls + 1.0));
            ScalingCurvePoint {
                x: ls,
                y,
                y_lo: Some(y * 0.65),
                y_hi: Some(y * 1.45),
            }
        })
        .collect();

    // 3. v_out vs v_circ (CLASSY Xu+22, Heckman+15, TNG50 Nelson+19)
    let vcirc_grid: [f64; 8] = [40.0, 60.0, 90.0, 120.0, 160.0, 200.0, 250.0, 300.0];
    let classy_vout: Vec<ScalingCurvePoint> = vcirc_grid
        .iter()
        .map(|&vc| {
            // Xu+22: v_out ~ 2.1 * v_circ^0.88 (strong starbursts)
            let y = 3.2 * vc.powf(0.88);
            ScalingCurvePoint {
                x: vc,
                y,
                y_lo: Some(y * 0.65),
                y_hi: Some(y * 1.45),
            }
        })
        .collect();

    let heckman_vout: Vec<ScalingCurvePoint> = vcirc_grid
        .iter()
        .map(|&vc| {
            // Heckman+15 strong outflow threshold v_out ~ 2.0 * v_circ
            let y = 2.0 * vc;
            ScalingCurvePoint {
                x: vc,
                y,
                y_lo: Some(1.3 * vc),
                y_hi: Some(2.9 * vc),
            }
        })
        .collect();

    let tng50_vout: Vec<ScalingCurvePoint> = vcirc_grid
        .iter()
        .map(|&vc| {
            // TNG50 v_out,90 at 10 kpc (Nelson+19)
            let y = 2.4 * vc.powf(0.95);
            ScalingCurvePoint {
                x: vc,
                y,
                y_lo: Some(y * 0.72),
                y_hi: Some(y * 1.38),
            }
        })
        .collect();

    // 4. Radial reference eta_M(r) scaled to the active galaxy's M_star & Sigma_SFR
    let log_m = m_star_msun.max(1.0e7).log10();
    let eta_tng_10 = (1.6 * 10.0_f64.powf(-0.42 * (log_m - 9.5))
        + if log_m > 10.2 {
            0.75 * 10.0_f64.powf(0.95 * (log_m - 10.5))
        } else {
            0.0
        })
    .clamp(0.15, 45.0);
    let eta_tig_ref = (0.52 * (sigma_sfr.max(1.0e-4) / 0.1).powf(-0.44)).clamp(0.1, 25.0);
    let eta_classy_ref = (1.9 * 10.0_f64.powf(-0.38 * (log_m - 9.0))).clamp(0.15, 25.0);

    let r_ref_grid: [f64; 8] = [3.0, 6.0, 10.0, 15.0, 22.0, 32.0, 45.0, 60.0];
    let tng50_radial: Vec<ScalingCurvePoint> = r_ref_grid
        .iter()
        .map(|&r| {
            // Nelson+19 radial decline of mass loading from 5 -> 50 kpc (~ (r/10)^-0.55)
            let y = eta_tng_10 * (r / 10.0).powf(-0.55);
            ScalingCurvePoint {
                x: r,
                y,
                y_lo: Some(y * 0.65),
                y_hi: Some(y * 1.5),
            }
        })
        .collect();

    let tigress_radial: Vec<ScalingCurvePoint> = r_ref_grid
        .iter()
        .map(|&r| {
            // TIGRESS Kim+20 launches near disk (z ~ 1-3 kpc) and declines gently as fountain returns
            let y = eta_tig_ref * (r / 5.0).powf(-0.48);
            ScalingCurvePoint {
                x: r,
                y,
                y_lo: Some(y * 0.7),
                y_hi: Some(y * 1.4),
            }
        })
        .collect();

    let classy_radial: Vec<ScalingCurvePoint> = r_ref_grid
        .iter()
        .map(|&r| {
            let y = eta_classy_ref * (r / 8.0).powf(-0.35);
            ScalingCurvePoint {
                x: r,
                y,
                y_lo: Some(y * 0.55),
                y_hi: Some(y * 1.7),
            }
        })
        .collect();

    // 5. Representative observed galaxies from CLASSY (Xu+22) & Heckman+15
    let obs_galaxies = vec![
        ObsOutflowGalaxyPoint {
            name: "M82".into(),
            survey: "Heckman+15".into(),
            log_mstar: 10.2,
            v_circ_kms: 130.0,
            sigma_sfr: 3.5,
            v_out_kms: 340.0,
            eta_m: 1.4,
            eta_e: 0.25,
        },
        ObsOutflowGalaxyPoint {
            name: "NGC 1569".into(),
            survey: "Heckman+15".into(),
            log_mstar: 8.5,
            v_circ_kms: 55.0,
            sigma_sfr: 0.28,
            v_out_kms: 145.0,
            eta_m: 4.8,
            eta_e: 0.18,
        },
        ObsOutflowGalaxyPoint {
            name: "NGC 253".into(),
            survey: "Heckman+15".into(),
            log_mstar: 10.6,
            v_circ_kms: 205.0,
            sigma_sfr: 1.8,
            v_out_kms: 410.0,
            eta_m: 0.9,
            eta_e: 0.22,
        },
        ObsOutflowGalaxyPoint {
            name: "Haro 11".into(),
            survey: "CLASSY (Xu+22)".into(),
            log_mstar: 10.1,
            v_circ_kms: 145.0,
            sigma_sfr: 1.2,
            v_out_kms: 380.0,
            eta_m: 1.6,
            eta_e: 0.21,
        },
        ObsOutflowGalaxyPoint {
            name: "J0926+4427".into(),
            survey: "CLASSY (Xu+22)".into(),
            log_mstar: 8.8,
            v_circ_kms: 78.0,
            sigma_sfr: 0.65,
            v_out_kms: 265.0,
            eta_m: 3.1,
            eta_e: 0.19,
        },
        ObsOutflowGalaxyPoint {
            name: "J1150+1501".into(),
            survey: "CLASSY (Xu+22)".into(),
            log_mstar: 7.9,
            v_circ_kms: 46.0,
            sigma_sfr: 0.18,
            v_out_kms: 115.0,
            eta_m: 6.4,
            eta_e: 0.16,
        },
        ObsOutflowGalaxyPoint {
            name: "J1416+1223".into(),
            survey: "CLASSY (Xu+22)".into(),
            log_mstar: 9.6,
            v_circ_kms: 118.0,
            sigma_sfr: 2.1,
            v_out_kms: 350.0,
            eta_m: 1.2,
            eta_e: 0.24,
        },
        ObsOutflowGalaxyPoint {
            name: "Mrk 996".into(),
            survey: "CLASSY (Xu+22)".into(),
            log_mstar: 9.1,
            v_circ_kms: 88.0,
            sigma_sfr: 0.92,
            v_out_kms: 240.0,
            eta_m: 2.2,
            eta_e: 0.17,
        },
        ObsOutflowGalaxyPoint {
            name: "J0036-3333".into(),
            survey: "Heckman+15".into(),
            log_mstar: 9.8,
            v_circ_kms: 138.0,
            sigma_sfr: 4.5,
            v_out_kms: 495.0,
            eta_m: 1.5,
            eta_e: 0.30,
        },
        ObsOutflowGalaxyPoint {
            name: "NGC 6090".into(),
            survey: "Heckman+15".into(),
            log_mstar: 10.7,
            v_circ_kms: 215.0,
            sigma_sfr: 2.4,
            v_out_kms: 520.0,
            eta_m: 0.85,
            eta_e: 0.26,
        },
    ];

    OutflowBenchmarksBundle {
        eta_m_vs_mstar: vec![
            OutflowScalingSeries {
                id: "tng50_nelson19".into(),
                label: "TNG50 (Nelson+19, 10 kpc)".into(),
                citation: "Nelson et al. (2019), MNRAS, 490, 3234".into(),
                x_axis: "log10(M*/Msun)".into(),
                y_axis: "eta_M".into(),
                points: tng50_10kpc,
            },
            OutflowScalingSeries {
                id: "classy_xu22".into(),
                label: "CLASSY (Xu+22)".into(),
                citation: "Xu et al. (2022), ApJ, 933, 222".into(),
                x_axis: "log10(M*/Msun)".into(),
                y_axis: "eta_M".into(),
                points: classy_mstar,
            },
            OutflowScalingSeries {
                id: "tigress_kim20".into(),
                label: "TIGRESS (Kim+20)".into(),
                citation: "Kim et al. (2020), ApJ, 900, 61".into(),
                x_axis: "log10(M*/Msun)".into(),
                y_axis: "eta_M".into(),
                points: tigress_mstar,
            },
        ],
        loading_vs_sigma_sfr: vec![
            OutflowScalingSeries {
                id: "tigress_eta_m".into(),
                label: "TIGRESS eta_M (Kim+20)".into(),
                citation: "Kim et al. (2020), ApJ, 900, 61".into(),
                x_axis: "log10(Sigma_SFR)".into(),
                y_axis: "eta_M".into(),
                points: tigress_eta_m_sig,
            },
            OutflowScalingSeries {
                id: "tigress_eta_e".into(),
                label: "TIGRESS eta_E (Kim+20)".into(),
                citation: "Kim et al. (2020), ApJ, 900, 61".into(),
                x_axis: "log10(Sigma_SFR)".into(),
                y_axis: "eta_E".into(),
                points: tigress_eta_e_sig,
            },
        ],
        vout_vs_vcirc: vec![
            OutflowScalingSeries {
                id: "classy_vout".into(),
                label: "CLASSY (Xu+22)".into(),
                citation: "Xu et al. (2022), ApJ, 933, 222".into(),
                x_axis: "v_circ [km/s]".into(),
                y_axis: "v_out [km/s]".into(),
                points: classy_vout,
            },
            OutflowScalingSeries {
                id: "heckman15_vout".into(),
                label: "Heckman+15".into(),
                citation: "Heckman et al. (2015), ApJ, 809, 147".into(),
                x_axis: "v_circ [km/s]".into(),
                y_axis: "v_out [km/s]".into(),
                points: heckman_vout,
            },
            OutflowScalingSeries {
                id: "tng50_vout".into(),
                label: "TNG50 v90 (Nelson+19)".into(),
                citation: "Nelson et al. (2019), MNRAS, 490, 3234".into(),
                x_axis: "v_circ [km/s]".into(),
                y_axis: "v_out [km/s]".into(),
                points: tng50_vout,
            },
        ],
        radial_reference_eta_m: vec![
            OutflowScalingSeries {
                id: "tng50_radial".into(),
                label: "TNG50 (Nelson+19)".into(),
                citation: "Nelson et al. (2019), MNRAS, 490, 3234".into(),
                x_axis: "r [kpc]".into(),
                y_axis: "eta_M(r)".into(),
                points: tng50_radial,
            },
            OutflowScalingSeries {
                id: "tigress_radial".into(),
                label: "TIGRESS (Kim+20)".into(),
                citation: "Kim et al. (2020), ApJ, 900, 61".into(),
                x_axis: "r [kpc]".into(),
                y_axis: "eta_M(r)".into(),
                points: tigress_radial,
            },
            OutflowScalingSeries {
                id: "classy_radial".into(),
                label: "CLASSY / Heckman+15".into(),
                citation: "Xu et al. (2022); Heckman et al. (2015)".into(),
                x_axis: "r [kpc]".into(),
                y_axis: "eta_M(r)".into(),
                points: classy_radial,
            },
        ],
        obs_galaxies,
    }
}

// ---------------------------------------------------------------------------
// 5. Unified Entry Point + CSV & ApJ LaTeX Exporters
// ---------------------------------------------------------------------------

/// Run the full Wave 44B Multiphase Outflows, Bernoulli & Down-the-Barrel pipeline.
pub fn analyze_outflows(
    snap: &GasSnapshot,
    req: &OutflowAnalysisRequest,
    source_label: &str,
) -> OutflowsAnalysisResult {
    let t0 = Instant::now();
    let meta = resolve_galaxy_meta(snap, req);
    let loading = compute_loading_profiles_with_meta(snap, req, &meta);
    let bernoulli = compute_bernoulli_diagnostics_with_meta(snap, req, &meta);
    let dtb = synthesize_down_the_barrel_with_meta(snap, req, &meta);
    let benchmarks =
        builtin_outflow_benchmarks(loading.m_star_msun, loading.sigma_sfr_msun_yr_kpc2);

    let mut result = OutflowsAnalysisResult {
        source_label: source_label.to_string(),
        loading,
        bernoulli,
        dtb,
        benchmarks,
        provenance: format!(
            "HaloSight Wave 44B Multiphase Outflows Engine (CLOUDY {} / Nelson+19 TNG50 / Kim+20 TIGRESS / Xu+22 CLASSY / Heckman+15)",
            crate::ionization::IonizationModel::default().info().cloudy_version
        ),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        csv: String::new(),
        apj_latex: String::new(),
    };
    result.csv = format_outflows_csv(&result);
    result.apj_latex = format_outflows_apj_latex(&result);
    result
}

/// Export complete radial loading factors, Bernoulli escape fractions, and DTB spectrum as CSV.
pub fn format_outflows_csv(res: &OutflowsAnalysisResult) -> String {
    let mut out = String::with_capacity(8192);
    out.push_str("# HaloSight - Multiphase Galactic Outflows & Down-the-Barrel Spectroscopy\n");
    out.push_str(&format!("# source,{}\n", res.source_label.replace(',', ";")));
    out.push_str(&format!("# snapshot,{}\n", res.loading.snapshot_name.replace(',', ";")));
    out.push_str(&format!("# redshift,{:.4}\n", res.loading.redshift));
    out.push_str(&format!("# sfr_msun_yr,{:.4}\n", res.loading.sfr_msun_yr));
    out.push_str(&format!("# m_star_msun,{:.4e}\n", res.loading.m_star_msun));
    out.push_str(&format!("# m200c_msun,{:.4e}\n", res.loading.m200c_msun));
    out.push_str(&format!("# cone_half_angle_deg,{:.1}\n", res.loading.cone_half_angle_deg));
    out.push_str(&format!("# v_cut_kms,{:.1}\n", res.loading.v_cut_kms));
    out.push_str(&format!("# global_f_escape_mass,{:.4}\n", res.bernoulli.global_f_escape_mass));
    out.push_str(&format!("# global_f_escape_energy,{:.4}\n", res.bernoulli.global_f_escape_energy));
    out.push_str(&format!(
        "# dtb_ion,{},inclination_deg,{:.1},v_cen_kms,{:.2},v_90_kms,{:.2},v_max_kms,{:.2},ew_abs_ang,{:.4}\n",
        res.dtb.ion,
        res.dtb.inclination_deg,
        res.dtb.v_cen_kms,
        res.dtb.v_90_kms,
        res.dtb.v_max_kms,
        res.dtb.ew_abs_ang
    ));
    out.push_str("#\n# SECTION: radial_loading_profiles\n");
    out.push_str(
        "r_mid_kpc,dr_kpc,mdot_out_total,mdot_in_total,mdot_net_total,eta_m_total,eta_m_cold,eta_m_warm,eta_m_hot,eta_e_total,eta_e_hot,eta_z_total,eta_p_total,v_out_mw_kms,v_esc_kms,f_escape_mass,f_fountain_mass\n",
    );
    for b in &res.loading.bins {
        out.push_str(&format!(
            "{:.3},{:.3},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.2},{:.2},{:.4},{:.4}\n",
            b.r_mid_kpc,
            b.dr_kpc,
            b.mdot_out_total,
            b.mdot_in_total,
            b.mdot_net_total,
            b.eta_m_total,
            b.eta_m_cold,
            b.eta_m_warm,
            b.eta_m_hot,
            b.eta_e_total,
            b.eta_e_hot,
            b.eta_z_total,
            b.eta_p_total,
            b.v_out_mass_weighted_kms,
            b.v_esc_kms,
            b.f_escape_mass,
            b.f_fountain_mass
        ));
    }
    out.push_str("#\n# SECTION: down_the_barrel_spectrum\n");
    out.push_str("velocity_kms,flux_total,flux_abs_blue,flux_emission,covering_fraction_doublet,tau_blue\n");
    for k in 0..res.dtb.velocity_kms.len() {
        out.push_str(&format!(
            "{:.2},{:.5},{:.5},{:.5},{:.4},{:.5}\n",
            res.dtb.velocity_kms[k],
            res.dtb.flux_total[k],
            res.dtb.flux_abs_blue[k],
            res.dtb.flux_emission[k],
            res.dtb.covering_fraction_doublet[k],
            res.dtb.tau_blue[k]
        ));
    }
    out
}

/// Export publication-ready ApJ `deluxetable` summarizing multiphase loading factors,
/// Bernoulli escape fractions, and down-the-barrel absorption kinematics.
pub fn format_outflows_apj_latex(res: &OutflowsAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    out.push_str("\\begin{deluxetable*}{cccccccc}\n");
    out.push_str("\\tablecaption{Multiphase Galactic Outflow Loading Factors, Bernoulli Escape Fractions, and Down-the-Barrel Kinematics\\label{tab:outflows}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{$r$} & \\colhead{$\\dot{M}_{\\rm out}$} & \\colhead{$\\eta_M$} & \\colhead{$\\eta_M^{\\rm cold/warm/hot}$} & \\colhead{$\\eta_E$} & \\colhead{$\\eta_Z$} & \\colhead{$f_{\\rm esc}$} & \\colhead{$v_{\\rm out} / v_{\\rm esc}$} \\\\\n");
    out.push_str("  \\colhead{(kpc)} & \\colhead{($M_\\odot\\,{\\rm yr}^{-1}$)} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{}\n");
    out.push_str("}\n\\startdata\n");

    // Pick up to 8 representative shells across the radial range
    let n = res.loading.bins.len();
    let step = (n / 8).max(1);
    for (idx, b) in res.loading.bins.iter().enumerate() {
        if idx % step != 0 && idx != n - 1 {
            continue;
        }
        let v_ratio = if b.v_esc_kms > 0.0 {
            b.v_out_mass_weighted_kms / b.v_esc_kms
        } else {
            0.0
        };
        out.push_str(&format!(
            "  {:.1} & {:.2} & {:.2} & {:.2} / {:.2} / {:.2} & {:.3} & {:.2} & {:.2} & {:.2} \\\\\n",
            b.r_mid_kpc,
            b.mdot_out_total,
            b.eta_m_total,
            b.eta_m_cold,
            b.eta_m_warm,
            b.eta_m_hot,
            b.eta_e_total,
            b.eta_z_total,
            b.f_escape_mass,
            v_ratio
        ));
    }

    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{Source: {}. $\\mathrm{{SFR}} = {:.2}\\,M_\\odot\\,{{\\rm yr}}^{{-1}}$, $\\log(M_\\star/M_\\odot) = {:.2}$, $\\theta_{{\\rm cone}} = {:.0}^\\circ$. Down-the-barrel {} ($i = {:.0}^\\circ$): $v_{{\\rm cen}} = {:.0}\\,{{\\rm km\\,s}}^{{-1}}$, $v_{{90}} = {:.0}\\,{{\\rm km\\,s}}^{{-1}}$, $v_{{\\rm max}} = {:.0}\\,{{\\rm km\\,s}}^{{-1}}$, $\\mathrm{{EW}}_{{\\rm abs}} = {:.2}\\,$\\AA, $\\langle C_f \\rangle = {:.2}$.}}\n",
        res.source_label.replace('_', "\\_"),
        res.loading.sfr_msun_yr,
        res.loading.m_star_msun.log10(),
        res.loading.cone_half_angle_deg,
        res.dtb.ion_label,
        res.dtb.inclination_deg,
        res.dtb.v_cen_kms,
        res.dtb.v_90_kms,
        res.dtb.v_max_kms,
        res.dtb.ew_abs_ang,
        res.dtb.mean_covering_fraction
    ));
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ---------------------------------------------------------------------------
// 6. Synthetic Multiphase Biconical Starburst Wind Presets
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
pub enum OutflowDemoPreset {
    StarburstWind,
    MilkyWayFountain,
    DwarfBlowout,
}

impl OutflowDemoPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_");
        match key.as_str() {
            "demo_starburst_wind" | "starburst_wind" | "starburst" | "m82" | "demo" => {
                Some(Self::StarburstWind)
            }
            "demo_milkyway_fountain" | "milkyway_fountain" | "fountain" | "mw_fountain" | "mw" => {
                Some(Self::MilkyWayFountain)
            }
            "demo_dwarf_blowout" | "dwarf_blowout" | "dwarf" | "blowout" => {
                Some(Self::DwarfBlowout)
            }
            _ => None,
        }
    }
}

/// Build a physically realistic multiphase biconical starburst/fountain/dwarf outflow snapshot
/// with rotating ISM disk, fast escaping hot biconical wind, entrained clumpy cool/cold clouds,
/// turbulent warm mixing layers, and equatorial CGM inflow/fountain recycling.
pub fn build_demo_outflow_snapshot(preset: OutflowDemoPreset, num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(4_000, 48_000);
    let (name, seed, rvir, sfr_total, v_hot_base, v_cool_base, cone_deg, mdot_target, z_ism) =
        match preset {
            OutflowDemoPreset::StarburstWind => (
                "Demo M82/CLASSY Multiphase Starburst Wind",
                0x44B0_57A2_u64,
                165.0_f64,
                12.0_f64,
                780.0_f64,
                310.0_f64,
                42.0_f64,
                22.0_f64, // eta_M ~ 1.8
                1.15_f64,
            ),
            OutflowDemoPreset::MilkyWayFountain => (
                "Demo L* Galactic Fountain (Bound Recycling)",
                0x44B0_F001_u64,
                220.0_f64,
                2.6_f64,
                420.0_f64,
                165.0_f64,
                52.0_f64,
                2.4_f64, // eta_M ~ 0.9
                1.25_f64,
            ),
            OutflowDemoPreset::DwarfBlowout => (
                "Demo Dwarf Starburst Blowout (High Loading)",
                0x44B0_D0AF_u64,
                85.0_f64,
                0.65_f64,
                520.0_f64,
                215.0_f64,
                58.0_f64,
                3.8_f64, // eta_M ~ 5.8
                0.35_f64,
            ),
        };

    let mut rng = SplitMix64::new(seed);
    let mut x_kpc = Vec::with_capacity(n);
    let mut y_kpc = Vec::with_capacity(n);
    let mut z_kpc = Vec::with_capacity(n);
    let mut vx_kms = Vec::with_capacity(n);
    let mut vy_kms = Vec::with_capacity(n);
    let mut vz_kms = Vec::with_capacity(n);
    let mut nh_cm3 = Vec::with_capacity(n);
    let mut temp_k = Vec::with_capacity(n);
    let mut metallicity_zsun = Vec::with_capacity(n);
    let mut hsml_kpc = Vec::with_capacity(n);
    let mut mass_msun = Vec::with_capacity(n);
    let mut x_hi = Vec::with_capacity(n);
    let mut sfr_msun_yr = Vec::with_capacity(n);

    let r_wind_max = (0.45 * rvir).clamp(32.0, 75.0);
    let cone_rad = cone_deg.to_radians();
    let cos_cone = cone_rad.cos();

    // Cell population fractions:
    // 20% rotating star-forming ISM disk
    // 28% entrained cold/cool outflow clumps inside bicone (T ~ 2e3 - 1.5e4 K)
    // 20% warm mixing layer outflow (T ~ 6e4 - 3e5 K)
    // 20% fast hot volume-filling biconical wind (T ~ 1.5e6 - 6e6 K)
    // 12% equatorial/outer galactic fountain & CGM inflow (vr < 0)
    let n_disk = (n * 20) / 100;
    let n_cool_wind = (n * 28) / 100;
    let n_warm_wind = (n * 20) / 100;
    let n_hot_wind = (n * 20) / 100;
    let n_inflow = n - n_disk - n_cool_wind - n_warm_wind - n_hot_wind;

    // 1. Rotating star-forming ISM disk
    let v_rot_disk = match preset {
        OutflowDemoPreset::StarburstWind => 165.0,
        OutflowDemoPreset::MilkyWayFountain => 225.0,
        OutflowDemoPreset::DwarfBlowout => 78.0,
    };
    let r_disk_scale = (0.025 * rvir).clamp(1.6, 5.2);
    let disk_cell_sfr = sfr_total / (n_disk as f64);

    for _ in 0..n_disk {
        let u = rng.next_f64().max(1.0e-5);
        let r_cyl = (-u.ln() * r_disk_scale).min(4.0 * r_disk_scale);
        let phi = rng.next_f64() * TAU;
        let z_h = (rng.next_f64() - 0.5) * 1.1;
        let x = r_cyl * phi.cos();
        let y = r_cyl * phi.sin();
        let v_az = v_rot_disk * (r_cyl / (r_cyl + 1.1));
        let vx = -v_az * phi.sin() + (rng.next_f64() - 0.5) * 32.0;
        let vy = v_az * phi.cos() + (rng.next_f64() - 0.5) * 32.0;
        let vz = (rng.next_f64() - 0.5) * 28.0;

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z_h as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push((2.5 * (-r_cyl / r_disk_scale).exp() + 0.08) as f32);
        temp_k.push((1.2e3 + 6.5e3 * rng.next_f64()) as f32);
        metallicity_zsun.push((z_ism * (1.2 - 0.04 * r_cyl).clamp(0.4, 1.5)) as f32);
        hsml_kpc.push(0.48_f32);
        mass_msun.push((2.8e5 * (0.6 + 0.8 * rng.next_f64())) as f32);
        x_hi.push((0.72 + 0.25 * rng.next_f64()) as f32);
        sfr_msun_yr.push((disk_cell_sfr * (0.4 + 1.2 * (-r_cyl / r_disk_scale).exp())) as f32);
    }

    // Helper to sample radial position & biconical direction with mass-flux calibration
    let sample_bicone = |rng: &mut SplitMix64, r_lo: f64, r_hi: f64, cos_min: f64| -> ([f64; 3], [f64; 3], f64) {
        let r = r_lo + (r_hi - r_lo) * rng.next_f64();
        let sign_z = if rng.next_f64() < 0.5 { 1.0 } else { -1.0 };
        let cos_t = cos_min + (1.0 - cos_min) * rng.next_f64();
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * TAU;
        let rhat = [sin_t * phi.cos(), sin_t * phi.sin(), sign_z * cos_t];
        let pos = [r * rhat[0], r * rhat[1], r * rhat[2]];
        (pos, rhat, r)
    };

    // Calibrate per-cell mass so integrated Mdot_out(r) matches mdot_target cleanly:
    // Mdot_phase = (N_phase / (r_hi - r_lo)) * m_cell * v_r * KMS_OVER_KPC_TO_YR_INV
    let mdot_cool_target = mdot_target * 0.52;
    let mdot_warm_target = mdot_target * 0.28;
    let mdot_hot_target = mdot_target * 0.20;

    // 2. Entrained clumpy Cold/Cool outflow clouds inside bicone (T ~ 1.5e3 - 1.6e4 K)
    // Give them clumpy spatial clustering (so DTB ray bundle exhibits realistic partial covering C_f ~ 0.55-0.80!)
    let n_clump_centers = 48usize;
    let mut clump_dirs = Vec::with_capacity(n_clump_centers);
    for _ in 0..n_clump_centers {
        let (_p, rh, _r) = sample_bicone(&mut rng, 3.0, r_wind_max * 0.85, cos_cone);
        clump_dirs.push(rh);
    }

    let r_cool_max = r_wind_max * 0.92;
    let m_cool_base = (mdot_cool_target * (r_cool_max - 1.5))
        / ((n_cool_wind as f64) * v_cool_base * KMS_OVER_KPC_TO_YR_INV);

    for k in 0..n_cool_wind {
        let (pos, rhat, r) = if k % 3 != 0 {
            // Clustered into filamentary entrained clouds
            let cd = clump_dirs[k % n_clump_centers];
            let r = 1.8 + (r_cool_max - 1.8) * rng.next_f64().powf(1.25);
            let jitter = 0.14;
            let rx = cd[0] + (rng.next_f64() - 0.5) * jitter;
            let ry = cd[1] + (rng.next_f64() - 0.5) * jitter;
            let rz = cd[2] + (rng.next_f64() - 0.5) * jitter;
            let rn = (rx * rx + ry * ry + rz * rz).sqrt().max(1.0e-6);
            let rh = [rx / rn, ry / rn, rz / rn];
            ([r * rh[0], r * rh[1], r * rh[2]], rh, r)
        } else {
            sample_bicone(&mut rng, 1.5, r_cool_max, cos_cone)
        };

        // Cool clouds accelerate up to ~12 kpc then gently decelerate under gravity (fountain turnover for MW)
        let r_norm = r / r_cool_max;
        let accel = (1.0 - (-r / 6.0).exp()) * (1.15 - 0.42 * r_norm);
        let vr = (v_cool_base * accel * (0.72 + 0.56 * rng.next_f64())).max(40.0);
        let v_turb = 35.0;
        let vx = vr * rhat[0] + (rng.next_f64() - 0.5) * v_turb;
        let vy = vr * rhat[1] + (rng.next_f64() - 0.5) * v_turb;
        let vz = vr * rhat[2] + (rng.next_f64() - 0.5) * v_turb;

        // Mix of cold (<3160 K) and cool photoionized (4e3 - 1.6e4 K)
        let t_cell = if k % 4 == 0 {
            1.4e3 + 1.6e3 * rng.next_f64()
        } else {
            5.5e3 + 1.05e4 * rng.next_f64()
        };
        let nh_cell = (0.35 * (5.0 / r.max(2.0)).powf(1.45)).clamp(8.0e-4, 2.5);
        // Radial decay in cool mass loading as clouds shred/fall back
        let m_cell = m_cool_base * (1.35 - 0.72 * r_norm).max(0.25);

        x_kpc.push(pos[0] as f32);
        y_kpc.push(pos[1] as f32);
        z_kpc.push(pos[2] as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh_cell as f32);
        temp_k.push(t_cell as f32);
        metallicity_zsun.push((z_ism * (1.15 + 0.25 * rng.next_f64())) as f32);
        hsml_kpc.push((0.55 + 0.03 * r).min(1.8) as f32);
        mass_msun.push(m_cell as f32);
        x_hi.push(if t_cell < 4000.0 { 0.85 } else { 0.18 });
        sfr_msun_yr.push(0.0);
    }

    // 3. Warm Turbulent Mixing Layer Outflow (T ~ 4e4 - 3.5e5 K -> C IV & O VI!)
    let v_warm_base = 0.65 * v_hot_base;
    let m_warm_base = (mdot_warm_target * (r_wind_max - 1.5))
        / ((n_warm_wind as f64) * v_warm_base * KMS_OVER_KPC_TO_YR_INV);

    for _ in 0..n_warm_wind {
        let (pos, rhat, r) = sample_bicone(&mut rng, 1.5, r_wind_max, (cos_cone - 0.08).max(0.2));
        let r_norm = r / r_wind_max;
        let vr = (v_warm_base * (1.05 - 0.28 * r_norm) * (0.75 + 0.5 * rng.next_f64())).max(70.0);
        let vx = vr * rhat[0] + (rng.next_f64() - 0.5) * 55.0;
        let vy = vr * rhat[1] + (rng.next_f64() - 0.5) * 55.0;
        let vz = vr * rhat[2] + (rng.next_f64() - 0.5) * 55.0;

        let log_t = 4.55 + 1.05 * rng.next_f64();
        let nh_cell = (0.045 * (6.0 / r.max(2.0)).powf(1.6)).clamp(1.5e-4, 0.25);
        let m_cell = m_warm_base * (1.2 - 0.45 * r_norm).max(0.35);

        x_kpc.push(pos[0] as f32);
        y_kpc.push(pos[1] as f32);
        z_kpc.push(pos[2] as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh_cell as f32);
        temp_k.push(10.0_f64.powf(log_t) as f32);
        metallicity_zsun.push((z_ism * (1.35 + 0.35 * rng.next_f64())) as f32);
        hsml_kpc.push((0.95 + 0.04 * r).min(2.6) as f32);
        mass_msun.push(m_cell as f32);
        x_hi.push(1.0e-4);
        sfr_msun_yr.push(0.0);
    }

    // 4. Fast Hot Volume-Filling Biconical Wind (T ~ 1.2e6 - 7e6 K -> dominates eta_E & escapes!)
    let m_hot_base = (mdot_hot_target * (r_wind_max - 1.5))
        / ((n_hot_wind as f64) * v_hot_base * KMS_OVER_KPC_TO_YR_INV);

    for _ in 0..n_hot_wind {
        let (pos, rhat, r) = sample_bicone(&mut rng, 1.5, r_wind_max, (cos_cone + 0.05).min(0.92));
        let r_norm = r / r_wind_max;
        let vr = (v_hot_base * (0.95 + 0.18 * (1.0 - r_norm)) * (0.82 + 0.36 * rng.next_f64()))
            .max(150.0);
        let vx = vr * rhat[0] + (rng.next_f64() - 0.5) * 65.0;
        let vy = vr * rhat[1] + (rng.next_f64() - 0.5) * 65.0;
        let vz = vr * rhat[2] + (rng.next_f64() - 0.5) * 65.0;

        let log_t = 6.05 + 0.78 * rng.next_f64() - 0.25 * r_norm;
        let nh_cell = (0.012 * (5.0 / r.max(2.0)).powf(1.85)).clamp(3.0e-5, 0.08);
        let m_cell = m_hot_base * (1.05 - 0.15 * r_norm);

        x_kpc.push(pos[0] as f32);
        y_kpc.push(pos[1] as f32);
        z_kpc.push(pos[2] as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push(nh_cell as f32);
        temp_k.push(10.0_f64.powf(log_t) as f32);
        metallicity_zsun.push((z_ism * (1.75 + 0.65 * rng.next_f64())) as f32);
        hsml_kpc.push((1.3 + 0.05 * r).min(3.4) as f32);
        mass_msun.push(m_cell as f32);
        x_hi.push(1.0e-6);
        sfr_msun_yr.push(0.0);
    }

    // 5. Equatorial CGM Inflow & Bound Galactic Fountain Fallback (vr < 0)
    let inflow_scale = match preset {
        OutflowDemoPreset::StarburstWind => 0.42,
        OutflowDemoPreset::MilkyWayFountain => 0.88,
        OutflowDemoPreset::DwarfBlowout => 0.28,
    };
    let v_in_base = match preset {
        OutflowDemoPreset::StarburstWind => 95.0,
        OutflowDemoPreset::MilkyWayFountain => 110.0,
        OutflowDemoPreset::DwarfBlowout => 55.0,
    };
    let m_in_base = (mdot_target * inflow_scale * (r_wind_max - 2.0))
        / ((n_inflow as f64) * v_in_base * KMS_OVER_KPC_TO_YR_INV);

    for k in 0..n_inflow {
        let r = 3.0 + (r_wind_max - 3.0) * rng.next_f64();
        // Prefer equatorial plane (|cos(theta)| < 0.72) outside core bicone, plus fountain fallback
        let cos_t = (rng.next_f64() * 2.0 - 1.0) * 0.78;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = rng.next_f64() * TAU;
        let rhat = [sin_t * phi.cos(), sin_t * phi.sin(), cos_t];
        let pos = [r * rhat[0], r * rhat[1], r * rhat[2]];

        let vr = -(v_in_base * (0.55 + 0.9 * rng.next_f64()));
        // Add tangential rotation for equatorial accretion
        let v_tan = 0.55 * v_rot_disk * sin_t;
        let vx = vr * rhat[0] - v_tan * phi.sin();
        let vy = vr * rhat[1] + v_tan * phi.cos();
        let vz = vr * rhat[2];

        let t_cell = if k % 3 == 0 {
            1.1e4 + 8.0e3 * rng.next_f64()
        } else if k % 3 == 1 {
            8.0e4 + 1.5e5 * rng.next_f64()
        } else {
            6.5e5 + 7.5e5 * rng.next_f64()
        };

        x_kpc.push(pos[0] as f32);
        y_kpc.push(pos[1] as f32);
        z_kpc.push(pos[2] as f32);
        vx_kms.push(vx as f32);
        vy_kms.push(vy as f32);
        vz_kms.push(vz as f32);
        nh_cm3.push((0.02 * (8.0 / r).powf(1.5)).clamp(1.0e-4, 0.15) as f32);
        temp_k.push(t_cell as f32);
        metallicity_zsun.push((z_ism * (0.35 + 0.35 * rng.next_f64())) as f32);
        hsml_kpc.push((1.1 + 0.04 * r).min(3.0) as f32);
        mass_msun.push(m_in_base as f32);
        x_hi.push(if t_cell < 1.8e4 { 0.35 } else { 1.0e-4 });
        sfr_msun_yr.push(0.0);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: name.to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift: 0.05,
            box_size_kpc: r_wind_max * 2.5,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: rvir,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: None,
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms,
        vy_kms,
        vz_kms,
        nh_cm3,
        temp_k,
        metallicity_zsun,
        hsml_kpc,
        mass_msun,
        x_hi,
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr,
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

// ---------------------------------------------------------------------------
// Unit & Physics Validation Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Build an exact analytical uniform steady spherical wind with constant
    /// $\dot{M}_0 = 4\pi r^2 \rho(r) v_0$, constant velocity $v_0$, constant temperature $T_0$,
    /// and constant metallicity $Z_0$, distributed across deterministic radial shells.
    #[allow(clippy::too_many_arguments)]
    fn build_uniform_spherical_wind(
        mdot_true_msun_yr: f64,
        v0_kms: f64,
        temp_k: f64,
        z_zsun: f64,
        r_min: f64,
        r_max: f64,
        n_shells: usize,
        cells_per_shell: usize,
    ) -> GasSnapshot {
        let dr = (r_max - r_min) / (n_shells as f64);
        // Exact mass per shell for steady wind: M_shell = Mdot * dr / (v0 * KMS_OVER_KPC_TO_YR_INV)
        let m_shell = mdot_true_msun_yr * dr / (v0_kms * KMS_OVER_KPC_TO_YR_INV);
        let m_cell = m_shell / (cells_per_shell as f64);
        let total = n_shells * cells_per_shell;

        let mut x_kpc = Vec::with_capacity(total);
        let mut y_kpc = Vec::with_capacity(total);
        let mut z_kpc = Vec::with_capacity(total);
        let mut vx_kms = Vec::with_capacity(total);
        let mut vy_kms = Vec::with_capacity(total);
        let mut vz_kms = Vec::with_capacity(total);
        let mut nh_cm3 = Vec::with_capacity(total);
        let mut temp = Vec::with_capacity(total);
        let mut met = Vec::with_capacity(total);
        let mut hsml = Vec::with_capacity(total);
        let mut mass = Vec::with_capacity(total);
        let mut xhi = Vec::with_capacity(total);

        let golden = PI * (3.0 - 5.0_f64.sqrt());
        for s in 0..n_shells {
            let r = r_min + ((s as f64) + 0.5) * dr;
            for j in 0..cells_per_shell {
                let cos_t = 1.0 - 2.0 * (((j as f64) + 0.5) / (cells_per_shell as f64));
                let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
                let phi = (j as f64) * golden;
                let rx = sin_t * phi.cos();
                let ry = sin_t * phi.sin();
                let rz = cos_t;

                x_kpc.push((r * rx) as f32);
                y_kpc.push((r * ry) as f32);
                z_kpc.push((r * rz) as f32);
                vx_kms.push((v0_kms * rx) as f32);
                vy_kms.push((v0_kms * ry) as f32);
                vz_kms.push((v0_kms * rz) as f32);
                nh_cm3.push(1.0e-2_f32);
                temp.push(temp_k as f32);
                met.push(z_zsun as f32);
                hsml.push(0.5_f32);
                mass.push(m_cell as f32);
                xhi.push(if temp_k < 1.0e4 { 0.8 } else { 0.0 });
            }
        }

        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "Analytical Uniform Spherical Wind".to_string(),
                format: SimFormat::Synthetic,
                num_cells: total,
                redshift: 0.0,
                box_size_kpc: r_max * 2.5,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 150.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k: temp,
            metallicity_zsun: met,
            hsml_kpc: hsml,
            mass_msun: mass,
            x_hi: xhi,
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn analytical_uniform_spherical_wind_recovers_exact_loading_factors() {
        let mdot_true = 15.0; // Msun/yr
        let sfr = 5.0; // Msun/yr -> exact eta_M = 3.0
        let v0 = 600.0; // km/s
        let t0 = 2.0e6; // K (Hot phase)
        let z0 = 1.5; // Zsun

        let snap = build_uniform_spherical_wind(mdot_true, v0, t0, z0, 5.0, 45.0, 16, 128);
        let req = OutflowAnalysisRequest {
            r_min_kpc: Some(5.0),
            r_max_kpc: Some(45.0),
            n_radial_bins: Some(16),
            cone_half_angle_deg: Some(90.0), // full 4pi sphere
            v_cut_kms: Some(0.0),
            sfr_override_msun_yr: Some(sfr),
            ..Default::default()
        };

        let res = compute_loading_profiles(&snap, &req);
        assert_eq!(res.bins.len(), 16);

        let expected_eta_m = mdot_true / sfr; // 3.0
        let expected_enth = specific_enthalpy_kms2(t0, 0.0);
        let expected_edot = mdot_true * (0.5 * v0 * v0 + expected_enth) * MSUN_YR_KMS2_TO_ERG_S;
        let expected_eta_e = expected_edot / (EPSILON_SN_ERG_S_PER_MSUN_YR * sfr);
        let expected_eta_z_yield = (mdot_true * z0 * Z_SOLAR_MASS_FRAC) / (METAL_YIELD_YZ * sfr);

        for b in &res.bins {
            let rel_mdot = (b.mdot_out_total - mdot_true).abs() / mdot_true;
            assert!(
                rel_mdot < 0.005,
                "shell r={} expected Mdot={}, got {} (rel err={})",
                b.r_mid_kpc,
                mdot_true,
                b.mdot_out_total,
                rel_mdot
            );
            assert!(
                (b.eta_m_total - expected_eta_m).abs() / expected_eta_m < 0.005,
                "eta_M mismatch: got {}, expected {}",
                b.eta_m_total,
                expected_eta_m
            );
            // All gas is at 2e6 K -> 100% Hot phase
            assert!((b.eta_m_hot - b.eta_m_total).abs() < 1.0e-6);
            assert!(b.eta_m_cold.abs() < 1.0e-9);
            assert!(b.eta_m_warm.abs() < 1.0e-9);
            assert!(
                (b.eta_e_total - expected_eta_e).abs() / expected_eta_e < 0.005,
                "eta_E mismatch: got {}, expected {}",
                b.eta_e_total,
                expected_eta_e
            );
            assert!(
                (b.eta_z_yield - expected_eta_z_yield).abs() / expected_eta_z_yield < 0.005,
                "eta_Z_yield mismatch: got {}, expected {}",
                b.eta_z_yield,
                expected_eta_z_yield
            );
        }
    }

    #[test]
    fn bernoulli_escape_vs_fountain_classification_is_exact() {
        let phi_abs = 0.5 * 400.0 * 400.0; // v_esc = 400 km/s

        // Fast hot wind: v = 500 km/s, T = 3e6 K -> easily unbound (Be > 0, v_B > 0)
        let (be_hot, vb_hot, vb_pos_hot, esc_hot) = evaluate_bernoulli(500.0, 3.0e6, 0.0, phi_abs);
        assert!(be_hot > 0.0);
        assert!(vb_hot > 0.0);
        assert!(vb_pos_hot > 400.0);
        assert!(esc_hot);

        // Thermally buoyed hot gas: sub-escape kinetic speed v = 220 km/s, T = 4e6 K (5 P/rho ~ 2.7e5) -> escapes!
        let (be_th, vb_th, vb_pos_th, esc_th) = evaluate_bernoulli(220.0, 4.0e6, 0.0, phi_abs);
        assert!(be_th > 0.0);
        assert!(vb_th > 0.0);
        assert!(vb_pos_th > 400.0);
        assert!(esc_th);

        // Slow cold fountain cloud: v = 180 km/s, T = 8000 K -> bound (Be < 0, v_B < 0)
        let (be_cold, vb_cold, vb_pos_cold, esc_cold) =
            evaluate_bernoulli(180.0, 8000.0, 0.5, phi_abs);
        assert!(be_cold < 0.0);
        assert!(vb_cold < 0.0);
        assert!(vb_pos_cold < 400.0);
        assert!(!esc_cold);
    }

    #[test]
    fn doublet_partial_covering_fraction_inversion_recovers_exact_cf() {
        // Test across multiple covering fractions C_f and optical depths tau_r
        for &cf_true in &[0.35_f64, 0.60, 0.85, 1.0] {
            for &tau_r in &[0.4_f64, 1.2, 2.5] {
                let flux_r = (1.0 - cf_true) + cf_true * (-tau_r).exp();
                let flux_b = (1.0 - cf_true) + cf_true * (-2.0 * tau_r).exp();
                let cf_rec = invert_doublet_covering_fraction(flux_b, flux_r);
                assert!(
                    (cf_rec - cf_true).abs() < 1.0e-9,
                    "Doublet C_f inversion failed for cf_true={cf_true}, tau_r={tau_r}: got {cf_rec}"
                );
            }
        }
    }

    #[test]
    fn down_the_barrel_blueshift_is_stronger_face_on_than_edge_on() {
        let snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, 12_000);

        let face_on = synthesize_down_the_barrel(
            &snap,
            &OutflowAnalysisRequest {
                inclination_deg: Some(0.0),
                dtb_ion: Some("MgII".to_string()),
                ..Default::default()
            },
        );
        let mid_inc = synthesize_down_the_barrel(
            &snap,
            &OutflowAnalysisRequest {
                inclination_deg: Some(45.0),
                dtb_ion: Some("MgII".to_string()),
                ..Default::default()
            },
        );
        let edge_on = synthesize_down_the_barrel(
            &snap,
            &OutflowAnalysisRequest {
                inclination_deg: Some(90.0),
                dtb_ion: Some("MgII".to_string()),
                ..Default::default()
            },
        );

        // Face-on down-the-barrel MUST show strong blueshifted outflow (v_cen < -80 km/s, v_90 < v_cen)
        assert!(
            face_on.v_cen_kms < -80.0,
            "Expected strong face-on blueshift, got v_cen = {:.1} km/s",
            face_on.v_cen_kms
        );
        assert!(
            face_on.v_90_kms < face_on.v_cen_kms,
            "Expected v_90 ({:.1}) more blueshifted than v_cen ({:.1})",
            face_on.v_90_kms,
            face_on.v_cen_kms
        );
        // Monotonic decrease in blueshift magnitude from face-on (0 deg) -> 45 deg -> edge-on (90 deg)
        assert!(
            face_on.v_cen_kms < mid_inc.v_cen_kms && mid_inc.v_cen_kms < edge_on.v_cen_kms,
            "Expected monotonic blueshift decrease with inclination: 0°={:.1}, 45°={:.1}, 90°={:.1}",
            face_on.v_cen_kms,
            mid_inc.v_cen_kms,
            edge_on.v_cen_kms
        );
        assert!(face_on.ew_abs_ang > 0.2);
        assert!(face_on.ew_em_ang > 0.02);
    }

    #[test]
    fn full_outflows_pipeline_and_exports_are_finite_and_valid() {
        let snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, 8_000);
        let res = analyze_outflows(
            &snap,
            &OutflowAnalysisRequest {
                dtb_ion: Some("SiII".to_string()),
                inclination_deg: Some(15.0),
                ..Default::default()
            },
            "Demo Starburst Wind",
        );

        assert!(res.loading.peak_eta_m > 0.5);
        assert!(res.loading.peak_eta_e > 0.01);
        assert!(res.loading.peak_eta_z > 0.1);
        assert!(res.bernoulli.hot_f_escape_mass > res.bernoulli.cold_f_escape_mass);
        assert!(res.dtb.flux_fluorescent_aligned.iter().any(|&v| v > 0.01));
        assert!(res.csv.contains("radial_loading_profiles"));
        assert!(res.csv.contains("down_the_barrel_spectrum"));
        assert!(res.apj_latex.contains("\\begin{deluxetable*}"));
    }

    #[test]
    fn test_outflows_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let mut snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, 4_000);
        let n = snap.len();
        snap.x_hi = vec![0.0; n];

        let req = OutflowAnalysisRequest {
            dtb_ion: Some("NaID".to_string()),
            inclination_deg: Some(0.0),
            ..Default::default()
        };
        let res_zero = analyze_outflows(&snap, &req, "Starburst Wind (no x_hi)");
        // Na I D scales directly with x_HI: raw x_hi = 0 would yield ew_abs_ang == 0.0
        assert!(
            res_zero.dtb.ew_abs_ang > 0.01,
            "expected non-zero CLOUDY-fallback NaID absorption EW, got {}",
            res_zero.dtb.ew_abs_ang
        );
        assert!(res_zero.loading.peak_eta_m > 0.5);
        assert!(res_zero.loading.peak_eta_e > 0.01);
        assert!(res_zero.bernoulli.hot_f_escape_mass.is_finite());

        // Also verify empty x_hi vector matches zeroed x_hi
        snap.x_hi.clear();
        let res_empty = analyze_outflows(&snap, &req, "Starburst Wind (empty x_hi)");
        assert!(
            (res_empty.dtb.ew_abs_ang - res_zero.dtb.ew_abs_ang).abs() < 1.0e-9,
            "empty x_hi NaID EW {} vs zeroed {}",
            res_empty.dtb.ew_abs_ang,
            res_zero.dtb.ew_abs_ang
        );
    }

    /// Build an exact uniform-density foreground gas slab of thickness `thickness_kpc`
    /// centered transversely on the disk axis (`x, y in [-half_xy_kpc, +half_xy_kpc]`,
    /// `z in [z_min_kpc, z_min_kpc + thickness_kpc]`) with exact physical cell masses
    /// $m_i = \rho\,V_i$ so `cell_volume_kpc3` equals `dx * dy * dz` identically.
    #[allow(clippy::too_many_arguments)]
    fn build_uniform_foreground_slab(
        nh: f64,
        temp_k: f64,
        z_zsun: f64,
        v_out_kms: f64,
        half_xy_kpc: f64,
        z_min_kpc: f64,
        thickness_kpc: f64,
        n_xy: usize,
        n_z: usize,
        hsml_kpc_val: f64,
    ) -> GasSnapshot {
        use crate::xray::{KPC3_TO_CM3, MSUN_G, M_P_G, X_HYDROGEN};

        let dx = (2.0 * half_xy_kpc) / (n_xy as f64);
        let dz = thickness_kpc / (n_z as f64);
        let vol_cell_kpc3 = dx * dx * dz;
        let rho_cgs = nh * M_P_G / X_HYDROGEN;
        let mass_cell_msun = (rho_cgs * vol_cell_kpc3 * KPC3_TO_CM3) / MSUN_G;
        let total = n_xy * n_xy * n_z;

        let mut x_kpc = Vec::with_capacity(total);
        let mut y_kpc = Vec::with_capacity(total);
        let mut z_kpc = Vec::with_capacity(total);
        let mut vx_kms = Vec::with_capacity(total);
        let mut vy_kms = Vec::with_capacity(total);
        let mut vz_kms = Vec::with_capacity(total);
        let mut nh_cm3 = Vec::with_capacity(total);
        let mut temp = Vec::with_capacity(total);
        let mut met = Vec::with_capacity(total);
        let mut hsml = Vec::with_capacity(total);
        let mut mass = Vec::with_capacity(total);
        let mut xhi = Vec::with_capacity(total);

        for iz in 0..n_z {
            let z = z_min_kpc + ((iz as f64) + 0.5) * dz;
            for iy in 0..n_xy {
                let y = -half_xy_kpc + ((iy as f64) + 0.5) * dx;
                for ix in 0..n_xy {
                    let x = -half_xy_kpc + ((ix as f64) + 0.5) * dx;
                    x_kpc.push(x as f32);
                    y_kpc.push(y as f32);
                    z_kpc.push(z as f32);
                    vx_kms.push(0.0);
                    vy_kms.push(0.0);
                    vz_kms.push(v_out_kms as f32);
                    nh_cm3.push(nh as f32);
                    temp.push(temp_k as f32);
                    met.push(z_zsun as f32);
                    hsml.push(hsml_kpc_val as f32);
                    mass.push(mass_cell_msun as f32);
                    xhi.push(if temp_k < 1.5e4 { 0.8 } else { 1.0e-4 });
                }
            }
        }

        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "Analytical Uniform Foreground Slab".to_string(),
                format: SimFormat::Synthetic,
                num_cells: total,
                redshift: 0.0,
                box_size_kpc: 80.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 150.0, // r_ap_kpc = 0.02 * 150 = 3.0 kpc
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k: temp,
            metallicity_zsun: met,
            hsml_kpc: hsml,
            mass_msun: mass,
            x_hi: xhi,
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn down_the_barrel_uniform_slab_recovers_exact_analytical_column_density() {
        // Issue #454 regression test: a uniform-density gas slab of density n_ion and thickness L
        // must yield EXACT down-the-barrel column density N = n_ion * L independent of particle
        // resolution and smoothing length hsml (eliminating the 16x-3000x unnormalized overcount).
        let nh = 1.0_f64;
        let temp_k = 1.0e4_f64;
        let z_zsun = 1.0_f64;
        let thickness_kpc = 10.0_f64;
        let n_ion_exact = dtb_ion_number_density(DtbIonId::MgII, nh, temp_k, z_zsun, 0.8, 0.0);
        assert!(n_ion_exact > 1.0e-9, "expected active MgII density");
        let col_exact = n_ion_exact * (thickness_kpc * CM_PER_KPC);

        // Vary both particle resolution (n_xy, n_z) and smoothing length (hsml_kpc), including
        // hsml values well below the old 0.45 kpc floor and well above the grid spacing.
        let cases: &[(usize, usize, f64)] = &[
            (16, 8, 0.05),
            (24, 12, 0.50),
            (24, 12, 2.00),
            (32, 16, 0.10),
            (32, 16, 3.00),
        ];

        let mut max_rel_err = 0.0_f64;
        for &(n_xy, n_z, hsml_val) in cases {
            let snap = build_uniform_foreground_slab(
                nh,
                temp_k,
                z_zsun,
                150.0,
                10.0, // half_xy = 10 kpc >> r_ap (3 kpc) + h_eff (<= 3.5 kpc)
                2.0,
                thickness_kpc,
                n_xy,
                n_z,
                hsml_val,
            );
            let res = synthesize_down_the_barrel(
                &snap,
                &OutflowAnalysisRequest {
                    dtb_ion: Some("MgII".to_string()),
                    inclination_deg: Some(0.0),
                    dtb_num_rays: Some(36),
                    r_max_kpc: Some(40.0),
                    include_pcygni_emission: Some(false),
                    ..Default::default()
                },
            );
            let col_rec = 10.0_f64.powf(res.log10_column_density_cm2);
            let rel_err = (col_rec - col_exact).abs() / col_exact;
            max_rel_err = max_rel_err.max(rel_err);
            assert!(
                rel_err < 0.02,
                "slab (n_xy={n_xy}, n_z={n_z}, hsml={hsml_val}): recovered N={col_rec:.4e}, exact N={col_exact:.4e} (rel_err={:.3}%)",
                rel_err * 100.0
            );

            // Also verify integrated optical depth matches exact atomic curve-of-growth:
            // integral tau_blue(v) dv = sigma_0 * f_blue * lambda_blue * N_ion
            let spec = DtbIonId::MgII.spec();
            let dv = res.velocity_kms[1] - res.velocity_kms[0];
            let tau_int: f64 = res.tau_blue.iter().map(|&t| t * dv).sum();
            let tau_int_exact =
                VOIGT_SIGMA_V_PREFACTOR * spec.f_osc_blue * spec.lambda_blue_ang * col_exact;
            let tau_rel_err = (tau_int - tau_int_exact).abs() / tau_int_exact;
            assert!(
                tau_rel_err < 0.03,
                "slab (n_xy={n_xy}, n_z={n_z}, hsml={hsml_val}): tau integral {tau_int:.4e} vs exact {tau_int_exact:.4e} (rel_err={:.3}%)",
                tau_rel_err * 100.0
            );
        }
        eprintln!(
            "[Issue #454] Uniform slab analytical column recovery max rel err across {} cases: {:.4}%",
            cases.len(),
            max_rel_err * 100.0
        );
    }

    #[test]
    fn down_the_barrel_dense_compact_slab_eliminates_3000x_overcount() {
        // Dense cold ISM/outflow regime (n_H = 5 cm^-3, thin L = 1.0 kpc slab, small hsml = 0.08 kpc)
        // where the old unnormalized sphere splatting + hsml >= 0.45 kpc floor inflated N_ion by
        // ~300x-3000x. With volume-conserving 2D kernel normalization, N_ion = n_ion * L is exact.
        let nh = 5.0_f64;
        let temp_k = 8.0e3_f64;
        let z_zsun = 1.0_f64;
        let thickness_kpc = 1.0_f64;
        let n_ion_exact = dtb_ion_number_density(DtbIonId::SiII, nh, temp_k, z_zsun, 0.8, 0.0);
        let col_exact = n_ion_exact * (thickness_kpc * CM_PER_KPC);

        let snap = build_uniform_foreground_slab(
            nh,
            temp_k,
            z_zsun,
            120.0,
            7.5,
            2.0,
            thickness_kpc,
            30, // dx = 0.5 kpc, dz = 0.25 kpc, small cell volume
            4,
            0.08, // far below old 0.45 kpc floor
        );
        let res = synthesize_down_the_barrel(
            &snap,
            &OutflowAnalysisRequest {
                dtb_ion: Some("SiII".to_string()),
                inclination_deg: Some(0.0),
                dtb_num_rays: Some(36),
                r_max_kpc: Some(40.0),
                include_pcygni_emission: Some(false),
                ..Default::default()
            },
        );
        let col_rec = 10.0_f64.powf(res.log10_column_density_cm2);
        let rel_err = (col_rec - col_exact).abs() / col_exact;
        assert!(
            rel_err < 0.02,
            "dense compact slab: recovered N={col_rec:.4e} vs exact N={col_exact:.4e} (ratio={:.3}x, rel_err={:.3}%)",
            col_rec / col_exact,
            rel_err * 100.0
        );
    }

    #[test]
    fn bernoulli_precomputed_potential_and_parallel_diagnostics_parity() {
        // 1. PrecomputedHaloPotential matches halo_potential_abs_kms2 to <= 1e-12
        let pot = PrecomputedHaloPotential::new(1.2e12, 215.0, 9.5, 4.5e10);
        for &r in &[0.1_f64, 0.25, 1.5, 10.0, 45.0, 150.0, 300.0] {
            let fast = pot.potential_abs_kms2(r);
            let direct = halo_potential_abs_kms2(r, 1.2e12, 215.0, 9.5, 4.5e10);
            let rel_err = (fast - direct).abs() / direct.abs().max(1.0);
            assert!(rel_err <= 1.0e-12, "r={r}: rel_err={rel_err:.3e}");
        }

        // 2. Parallel compute_bernoulli_diagnostics is deterministic and finite
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let req = OutflowAnalysisRequest {
            r_min_kpc: Some(5.0),
            r_max_kpc: Some(120.0),
            ..Default::default()
        };
        let r1 = compute_bernoulli_diagnostics(&snap, &req);
        let r2 = compute_bernoulli_diagnostics(&snap, &req);
        assert!(
            (r1.global_f_escape_mass - r2.global_f_escape_mass).abs() <= 1.0e-12
        );
        assert!(
            (r1.global_f_escape_energy - r2.global_f_escape_energy).abs() <= 1.0e-12
        );
        assert!(
            (r1.median_v_bernoulli_out_kms - r2.median_v_bernoulli_out_kms).abs() <= 1.0e-12
        );
        assert!(
            (r1.median_v_esc_kms - r2.median_v_esc_kms).abs() <= 1.0e-12
        );
        for i in 0..r1.map_vr_kms.len() {
            match (r1.map_vr_kms[i], r2.map_vr_kms[i]) {
                (None, None) => {}
                (Some(a), Some(b)) => {
                    let err = (a - b).abs();
                    assert!(err <= 1.0e-12 * a.abs().max(1.0));
                }
                (a, b) => panic!("mismatch at pixel {i}: {a:?} vs {b:?}"),
            }
        }
    }

    #[test]
    fn dwarf_halo_rvir_between_15_and_20_kpc_does_not_panic() {
        let mut snap = build_uniform_foreground_slab(0.05, 1.0e4, 0.3, 80.0, 5.0, 2.0, 2.0, 6, 3, 0.5);
        snap.meta.rvir_kpc = 18.0; // 0.15 * 18.0 = 2.7 < 3.0 previously panicked in f64::clamp
        let req = OutflowAnalysisRequest::default();

        let loading = compute_loading_profiles(&snap, &req);
        assert!((loading.rvir_kpc - 18.0).abs() < 1e-9);
        assert!(loading.v_circ_kms.is_finite() && loading.v_circ_kms > 0.0);

        let bern = compute_bernoulli_diagnostics(&snap, &req);
        assert!(bern.half_extent_kpc.is_finite() && bern.half_extent_kpc > 0.0);
    }

    #[test]
    fn nan_radial_bounds_in_request_do_not_panic() {
        let snap = build_uniform_foreground_slab(0.05, 1.0e4, 0.5, 100.0, 6.0, 2.0, 2.0, 6, 3, 0.5);
        let req = OutflowAnalysisRequest {
            r_min_kpc: Some(f64::NAN),
            r_max_kpc: Some(f64::NAN),
            cone_half_angle_deg: Some(f64::NAN),
            v_cut_kms: Some(f64::NAN),
            ..Default::default()
        };

        let loading = compute_loading_profiles(&snap, &req);
        assert!(loading.r_min_kpc.is_finite());
        assert!(loading.r_max_kpc.is_finite());
        assert!(loading.r_min_kpc < loading.r_max_kpc);
        assert!(loading.ref_radius_kpc.is_finite());
        assert!(loading.cone_half_angle_deg.is_finite());
        assert!(loading.v_cut_kms.is_finite());

        let bern = compute_bernoulli_diagnostics(&snap, &req);
        assert!(bern.half_extent_kpc.is_finite() && bern.half_extent_kpc > 0.0);
    }

    #[test]
    fn z_solar_and_amu_constants_align_with_snapshot_and_voigt() {
        assert_eq!(Z_SOLAR_MASS_FRAC, crate::snapshot::Z_SOLAR_MASS_FRAC);
        assert_eq!(Z_SOLAR_MASS_FRAC, crate::universal_import::DEFAULT_SOLAR_Z);
        assert!((Z_SOLAR_MASS_FRAC - 0.0127).abs() < 1e-12);
        assert!((AMU_G - crate::voigt::AMU_G).abs() / crate::voigt::AMU_G < 1e-12);
    }

    #[test]
    fn an_outflowing_line_has_the_width_of_its_doppler_shift() {
        // Centroid and variance of a thin line; the resolution adds the same variance at any speed.
        let line = |v_out: f64| {
            let snap = build_uniform_foreground_slab(1e-4, 1.0e4, 0.1, v_out, 5.0, 3.0, 2.0, 8, 4, 0.7);
            let req = OutflowAnalysisRequest {
                dtb_ion: Some("Mg II".into()), inclination_deg: Some(0.0), dtb_b_turb_kms: Some(50.0), ..Default::default()
            };
            let r = synthesize_down_the_barrel(&snap, &req);
            let tau: Vec<f64> = r.flux_abs_blue.iter().map(|f| -f.ln()).collect();
            let m = |k: i32, c: f64| r.velocity_kms.iter().zip(&tau).map(|(v, t)| t * (v - c).powi(k)).sum::<f64>();
            let mean = m(1, 0.0) / m(0, 0.0);
            (mean, m(2, mean) / m(0, 0.0))
        };
        let ((v1, w1), (v2, w2)) = (line(70.0), line(600.0));
        let stretch = |v: f64| (1.0 + v / C_LIGHT_KMS).powi(2);
        let want = 1250.0 * (stretch(v2) - stretch(v1));
        assert!(v2 < -400.0 && (w2 - w1 - want).abs() < 0.2 * want.abs(), "{v1} {w1}, {v2} {w2}, want {want}");
    }

    #[test]
    fn energies_use_the_solar_mass_of_the_readers() {
        assert!((MSUN_YR_KMS2_TO_ERG_S * SEC_PER_YR / 1.988_409_870_698_051e43 - 1.0).abs() < 1e-12);
    }

    #[test]
    fn outflows_batch8_dtb_fg_parcel_voigt_parity() {
        // Build a foreground outflow slab + distant off-axis cells (outside aperture) to verify
        // that filtering foreground aperture parcels and evaluating Voigt once per parcel matches
        // exact physical absorption and is deterministic across repeated runs.
        let mut snap = build_uniform_foreground_slab(0.08, 1.0e4, 0.8, 160.0, 5.0, 3.0, 2.0, 8, 4, 0.7);
        // Append off-axis cells at r_perp = 12 kpc (far outside r_ap_kpc ~ 2.5 kpc)
        for j in 0..16usize {
            let ang = (j as f64) * std::f64::consts::TAU / 16.0;
            snap.x_kpc.push((12.0 * ang.cos()) as f32);
            snap.y_kpc.push((12.0 * ang.sin()) as f32);
            snap.z_kpc.push(4.0);
            snap.vx_kms.push(0.0);
            snap.vy_kms.push(0.0);
            snap.vz_kms.push(140.0);
            snap.nh_cm3.push(0.1);
            snap.temp_k.push(1.0e4);
            snap.metallicity_zsun.push(0.8);
            snap.hsml_kpc.push(0.6);
            snap.mass_msun.push(1.0e5);
        }
        let req = OutflowAnalysisRequest {
            dtb_ion: Some("Mg II".into()),
            inclination_deg: Some(15.0),
            dtb_num_rays: Some(25),
            include_pcygni_emission: Some(true),
            ..Default::default()
        };
        let res_a = synthesize_down_the_barrel(&snap, &req);
        let res_b = synthesize_down_the_barrel(&snap, &req);
        assert_eq!(res_a.flux_abs_blue.len(), res_b.flux_abs_blue.len());
        for k in 0..res_a.flux_abs_blue.len() {
            assert!(
                (res_a.flux_abs_blue[k] - res_b.flux_abs_blue[k]).abs() <= 1e-12,
                "DTB blue flux mismatch at k={k}: {} vs {}",
                res_a.flux_abs_blue[k],
                res_b.flux_abs_blue[k]
            );
            assert!(
                (res_a.flux_abs_red_aligned[k] - res_b.flux_abs_red_aligned[k]).abs() <= 1e-12,
                "DTB red flux mismatch at k={k}: {} vs {}",
                res_a.flux_abs_red_aligned[k],
                res_b.flux_abs_red_aligned[k]
            );
        }
        // Confirm real blueshifted Mg II absorption was produced
        assert!(res_a.ew_abs_ang > 0.05, "expected non-trivial Mg II EW, got {}", res_a.ew_abs_ang);
        assert!(res_a.v_50_kms < -40.0, "expected blueshifted outflow v50, got {}", res_a.v_50_kms);
    }

    #[test]
    fn bernoulli_diagnostics_json_roundtrip_and_no_nan_in_option_maps() {
        let snap = build_uniform_foreground_slab(0.05, 1.0e4, 0.5, 100.0, 6.0, 2.0, 2.0, 6, 3, 0.5);
        let req = OutflowAnalysisRequest {
            map_size: Some(24),
            ..Default::default()
        };
        let bern = compute_bernoulli_diagnostics(&snap, &req);
        assert!(bern.map_vr_kms.iter().any(Option::is_none));
        for map in [&bern.map_vr_kms, &bern.map_vb_over_vesc, &bern.map_log_temp] {
            assert!(map.iter().flatten().all(|v| v.is_finite()));
        }
        let json = serde_json::to_string(&bern).expect("serialize BernoulliDiagnosticsResult");
        let decoded: BernoulliDiagnosticsResult =
            serde_json::from_str(&json).expect("round-trip deserialize BernoulliDiagnosticsResult");
        assert_eq!(decoded.map_vr_kms.len(), bern.map_vr_kms.len());
    }

    #[test]
    fn resolve_galaxy_meta_preserves_dwarf_highz_and_primordial_metallicity() {
        // 1. 10^8 M_sun dwarf at z = 0 (R_200c = 9.82 kpc <= 15 kpc) with primordial Z = 1e-5 Z_sun
        let mut dwarf = build_uniform_foreground_slab(0.5, 1.0e4, 1.0e-5, 50.0, 2.0, 1.0, 1.0, 4, 2, 0.5);
        dwarf.meta.rvir_kpc = 9.82;
        dwarf.meta.redshift = 0.0;
        let meta_dwarf = resolve_galaxy_meta(&dwarf, &OutflowAnalysisRequest::default());
        assert!(
            (meta_dwarf.rvir_kpc - 9.82).abs() < 1e-9,
            "dwarf rvir_kpc should not be replaced by 160 kpc, got {}",
            meta_dwarf.rvir_kpc
        );
        assert!(
            meta_dwarf.m200c_msun < 5.0e8,
            "dwarf m200c_msun should stay ~1e8 M_sun, got {:.3e}",
            meta_dwarf.m200c_msun
        );
        assert!(
            (meta_dwarf.z_ism_zsun - 1.0e-5).abs() < 1.0e-7,
            "primordial ISM metallicity should stay 1e-5 Z_sun, got {:.3e}",
            meta_dwarf.z_ism_zsun
        );

        // 2. Explicit m200c_override_msun = 1e8 must be accepted without 1e10 floor
        let req_override = OutflowAnalysisRequest {
            m200c_override_msun: Some(1.0e8),
            ..Default::default()
        };
        let meta_override = resolve_galaxy_meta(&dwarf, &req_override);
        assert!(
            (meta_override.m200c_msun - 1.0e8).abs() < 1.0,
            "explicit m200c_override_msun=1e8 was rejected: got {:.3e}",
            meta_override.m200c_msun
        );

        // 3. 10^10 M_sun halo at z = 15 (R_200c = 4.19 kpc <= 15 kpc)
        let mut highz = build_uniform_foreground_slab(0.5, 1.0e4, 1.0e-5, 80.0, 1.5, 1.0, 1.0, 4, 2, 0.5);
        highz.meta.rvir_kpc = 4.19;
        highz.meta.redshift = 15.0;
        let meta_z15 = resolve_galaxy_meta(&highz, &OutflowAnalysisRequest::default());
        assert!(
            (meta_z15.rvir_kpc - 4.19).abs() < 1e-9,
            "z=15 halo rvir_kpc should be preserved, got {}",
            meta_z15.rvir_kpc
        );
        assert!(
            meta_z15.m200c_msun > 5.0e9 && meta_z15.m200c_msun < 2.0e10,
            "z=15 R_vir=4.19 kpc halo should infer ~1e10 M_sun, got {:.3e}",
            meta_z15.m200c_msun
        );

        // 4. Downstream analysis radii must scale to 0.45 * rvir for dwarf halos (not floor at 20/25 kpc)
        let expected_rmax = 0.45 * dwarf.meta.rvir_kpc;
        let loading_dwarf = compute_loading_profiles(&dwarf, &OutflowAnalysisRequest::default());
        assert!(
            (loading_dwarf.r_max_kpc - expected_rmax).abs() < 1e-6,
            "dwarf loading r_max_kpc should scale to 0.45*rvir ({expected_rmax:.3}), got {:.3}",
            loading_dwarf.r_max_kpc
        );
        assert!(loading_dwarf.r_min_kpc < loading_dwarf.r_max_kpc);
        let bern_dwarf = compute_bernoulli_diagnostics(&dwarf, &OutflowAnalysisRequest::default());
        assert!(
            (bern_dwarf.half_extent_kpc - expected_rmax).abs() < 1e-6,
            "dwarf bernoulli half_extent_kpc should scale to 0.45*rvir ({expected_rmax:.3}), got {:.3}",
            bern_dwarf.half_extent_kpc
        );
        let dtb_dwarf = synthesize_down_the_barrel(&dwarf, &OutflowAnalysisRequest::default());
        assert!(
            !dtb_dwarf.flux_total.is_empty() && dtb_dwarf.flux_total.iter().all(|v| v.is_finite())
        );

        // 5. 10^6 M_sun minihalo without stars or SF gas must keep M_star << M_200c and low SFR/v_circ
        let mut minihalo = build_uniform_foreground_slab(1.0e-3, 1.0e5, 1.0e-5, 20.0, 0.5, 0.5, 0.5, 4, 2, 0.2);
        minihalo.meta.rvir_kpc = 2.1;
        minihalo.meta.redshift = 0.0;
        let req_mini = OutflowAnalysisRequest {
            m200c_override_msun: Some(1.0e6),
            ..Default::default()
        };
        let meta_mini = resolve_galaxy_meta(&minihalo, &req_mini);
        assert!(
            meta_mini.m_star_msun < 0.2 * meta_mini.m200c_msun,
            "minihalo m_star ({:.3e}) must stay below 0.2 * m200c ({:.3e})",
            meta_mini.m_star_msun,
            meta_mini.m200c_msun
        );
        assert!(
            meta_mini.sfr_msun_yr < 1.0e-2,
            "minihalo fallback SFR should not default to 5.0 M_sun/yr, got {:.3e}",
            meta_mini.sfr_msun_yr
        );
        assert!(
            meta_mini.v_circ_kms < 15.0,
            "minihalo v_circ_kms should be physical (< 15 km/s), got {:.2}",
            meta_mini.v_circ_kms
        );
    }

    #[test]
    fn test_outflows_shared_meta_percentile_and_lsf_kernel_parity() {
        // 1. Verify O(N) select_nth_unstable sorted_percentile matches full-sort reference
        let base = vec![
            142.3, -12.0, 88.5, 410.2, 5.1, 230.0, 230.0, -90.4, 512.7, 33.8, 199.9,
        ];
        for q in [0.0, 0.1, 0.5, 0.9, 1.0] {
            let mut v_opt = base.clone();
            let got = sorted_percentile(&mut v_opt, q);
            let mut v_ref = base.clone();
            v_ref.sort_by(|a, b| a.total_cmp(b));
            let idx = ((v_ref.len() - 1) as f64 * q).round() as usize;
            assert_eq!(got, v_ref[idx], "percentile mismatch at q={q}");
        }

        // 2. Verify reusable GaussianKernel1D matches convolve_gaussian_1d bit-identically
        let signal: Vec<f64> = (0..128)
            .map(|i| 1.0 - 0.6 * (-((i as f64 - 54.0) / 7.5).powi(2)).exp())
            .collect();
        let ref_conv = convolve_gaussian_1d(&signal, 8.0, 35.0);
        let kernel = GaussianKernel1D::new(8.0, 35.0).unwrap();
        let got_conv = kernel.convolve(&signal);
        assert_eq!(got_conv, ref_conv);

        // 3. Verify analyze_outflows (single resolve_galaxy_meta pass) matches standalone entrypoints
        let snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, 4_000);
        let req = OutflowAnalysisRequest::default();
        let full = analyze_outflows(&snap, &req, "parity-check");
        let loading_direct = compute_loading_profiles(&snap, &req);
        let bern_direct = compute_bernoulli_diagnostics(&snap, &req);
        let dtb_direct = synthesize_down_the_barrel(&snap, &req);

        assert!((full.loading.peak_eta_m - loading_direct.peak_eta_m).abs() <= 1e-12);
        assert!((full.loading.peak_eta_e - loading_direct.peak_eta_e).abs() <= 1e-12);
        assert!(
            (full.bernoulli.global_f_escape_mass - bern_direct.global_f_escape_mass).abs() <= 1e-12
        );
        assert!((full.dtb.ew_abs_ang - dtb_direct.ew_abs_ang).abs() <= 1e-12);
        assert!((full.dtb.ew_em_ang - dtb_direct.ew_em_ang).abs() <= 1e-12);
    }

    #[test]
    fn test_wave109g_outflows_golden_parity() {
        // 1. Symmetric GaussianKernel1D::new + split interior/boundary convolve vs naive reference
        let signal: Vec<f64> = (0..251)
            .map(|i| {
                let v = -1000.0 + i as f64 * 8.0;
                1.0 - 0.72 * (-((v + 180.0) / 95.0).powi(2)).exp()
                    + 0.18 * (-((v - 110.0) / 70.0).powi(2)).exp()
            })
            .collect();
        let dv = 8.0_f64;
        let fwhm = 42.0_f64;
        let kernel = GaussianKernel1D::new(dv, fwhm).expect("valid LSF kernel");
        let got = kernel.convolve(&signal);

        let sigma = fwhm / 2.354_820_045;
        let half = ((3.5 * sigma / dv).ceil() as usize).clamp(1, 64);
        let mut ref_w = Vec::with_capacity(2 * half + 1);
        let mut ksum = 0.0;
        for k in -(half as isize)..=(half as isize) {
            let x = (k as f64) * dv / sigma;
            let w = (-0.5 * x * x).exp();
            ref_w.push(w);
            ksum += w;
        }
        for w in &mut ref_w {
            *w /= ksum;
        }
        for (i, &got_val) in got.iter().enumerate() {
            let mut acc = 0.0;
            for (j, &w) in ref_w.iter().enumerate() {
                let idx = (i as isize + j as isize - half as isize)
                    .clamp(0, signal.len() as isize - 1) as usize;
                acc += signal[idx] * w;
            }
            assert!(
                (got_val - acc).abs() <= 1e-12 * acc.abs().max(1.0),
                "LSF convolve parity mismatch at i={i}: got={got_val} vs ref={acc}"
            );
        }

        // 2. Verify deferred Bernoulli/loading classification & hoisted inverse normalizations
        let snap = build_demo_outflow_snapshot(OutflowDemoPreset::StarburstWind, 6_000);
        let req = OutflowAnalysisRequest::default();
        let loading = compute_loading_profiles(&snap, &req);
        let bern = compute_bernoulli_diagnostics(&snap, &req);
        let sfr = loading.sfr_msun_yr.max(1e-6);
        for bin in &loading.bins {
            let eta_ref = bin.mdot_out_total / sfr;
            assert!(
                (bin.eta_m_total - eta_ref).abs() <= 1e-12 * eta_ref.abs().max(1.0),
                "eta_m_total parity mismatch: {} vs {}",
                bin.eta_m_total,
                eta_ref
            );
            let sum_phases = bin.eta_m_cold + bin.eta_m_warm + bin.eta_m_hot;
            assert!(
                (bin.eta_m_total - sum_phases).abs() <= 1e-12 * bin.eta_m_total.abs().max(1.0),
                "phase sum mismatch: {} vs {}",
                bin.eta_m_total,
                sum_phases
            );
        }
        assert!(bern.global_f_escape_mass.is_finite() && (0.0..=1.0).contains(&bern.global_f_escape_mass));
        assert!(bern.map_vr_kms.iter().all(|v| v.is_none_or(f64::is_finite)));
    }
}
