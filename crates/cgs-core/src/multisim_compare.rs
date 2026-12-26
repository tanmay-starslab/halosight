//! Wave 41B — Pure-Rust Synchronized Multi-Simulation Comparison Engine (`cgs-core::multisim_compare`).
//!
//! Aligns any two cosmological simulations or local snapshots (e.g. TNG50-1 vs. FIRE-2,
//! TNG100-1 vs. SIMBA-100, EAGLE, TNG-Cluster Cool-Core vs. Non-Cool-Core) onto a common
//! matched 2D projection grid in identical physical (`kpc`) or virial-normalized (`r / R_200c`)
//! coordinates and computes:
//!
//! - Matched `N×N` projected maps for Sim A, Sim B, exact signed residual `log10(A) - log10(B)`,
//!   and fractional linear residual `(A - B) / max(|B|, eps)` with locked shared display bounds.
//! - Spatial discrepancy metrics: Pearson correlation `r`, Wang et al. (2004) Structural Similarity
//!   Index (`SSIM`), `RMSE` (dex), `MAE` (dex), signed median offset, and 2-sample Kolmogorov-Smirnov
//!   `(D_KS, p_KS)`.
//! - Mass-weighted `n_H–T` phase-space difference heatmap (`phase_A - phase_B`) and 2D Sliced
//!   Wasserstein-1 (Earth Mover's Distance, in dex) plus marginal 1D `W_1(n_H)` and `W_1(T)`.
//! - Matched overlaid radial thermodynamic profiles (`n_e`, `T`, `K`, `Z`, `P_th`, `t_cool / t_ff`)
//!   with 16–84th percentile scatter envelopes and radial discrepancy bands.
//! - Ion covering fraction profiles `f_c(b / R_200c)` for `H I`, `Mg II`, `C IV`, and `O VI`
//!   using the default model's CLOUDY ionization table (`crate::ionization::ion_number_density`).
//! - Publication-ready CSV & ApJ LaTeX summary tables.
//!
//! References:
//! - Nelson et al. (2019, MNRAS, 490, 3234) — TNG50-1 CGM & outflows
//! - Hopkins et al. (2018, MNRAS, 480, 800); Stern et al. (2021, ApJ, 911, 88) — FIRE-2 CGM
//! - Davé et al. (2019, MNRAS, 486, 2827); Appleby et al. (2021, MNRAS, 507, 2383) — SIMBA jets
//! - Schaye et al. (2015, MNRAS, 446, 521); Oppenheimer et al. (2016, MNRAS, 460, 2157) — EAGLE
//! - Lehle et al. (2024, A&A, 687, A129); Hudson et al. (2010, A&A, 513, A37) — Cluster CC vs NCC
//! - Wang et al. (2004, IEEE TIP, 13, 600) — Structural Similarity Index (SSIM)

use crate::ionization::IonId;
use crate::kinematics::wilson_ci68;
use crate::obs_benchmarks::two_sample_ks;
use crate::profiles::{
    compute_radial_profiles, infer_m200c_from_r200c, infer_m200c_from_r200c_cosmo,
    infer_r200c_from_m200c, RadialProfileRequest, RadialProfileSector, K_B_KEV, KPC_CM,
    NE_OVER_NH_IONIZED, NTOT_OVER_NE_IONIZED,
};
use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as FmtWrite;
use std::time::Instant;

/// Default matched projection grid resolution (`128×128`).
pub const DEFAULT_COMPARE_GRID: usize = 128;
pub const MIN_COMPARE_GRID: usize = 32;
pub const MAX_COMPARE_GRID: usize = 192;

/// Default `n_H–T` phase-space histogram resolution (`48×48`).
pub const DEFAULT_PHASE_BINS: usize = 48;
pub const PHASE_LOG_NH_MIN: f64 = -6.5;
pub const PHASE_LOG_NH_MAX: f64 = 1.5;
pub const PHASE_LOG_T_MIN: f64 = 3.5;
pub const PHASE_LOG_T_MAX: f64 = 8.5;

/// Standard CGM column-density detection thresholds `log10(N_ion / cm^-2)`
/// (Tumlinson+11, Werk+14, Nelson+18, Stern+21).
pub const COV_THRESH_HI: f64 = 14.0;
pub const COV_THRESH_MGII: f64 = 12.5;
pub const COV_THRESH_CIV: f64 = 13.5;
pub const COV_THRESH_OVI: f64 = 13.8;

/// Physical field compared across Sim A and Sim B.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareField {
    #[default]
    #[serde(alias = "nH", alias = "nh", alias = "n_H", alias = "density")]
    NH,
    #[serde(alias = "T", alias = "t", alias = "temp", alias = "temperature")]
    T,
    #[serde(alias = "Z", alias = "z", alias = "metallicity")]
    Z,
    #[serde(alias = "OVI", alias = "ovi", alias = "o_vi", alias = "O VI")]
    OVI,
    #[serde(alias = "HI", alias = "hi", alias = "h_i", alias = "H I")]
    HI,
    #[serde(alias = "MgII", alias = "mgii", alias = "mg_ii", alias = "Mg II")]
    MgII,
    #[serde(alias = "CIV", alias = "civ", alias = "c_iv", alias = "C IV")]
    CIV,
    #[serde(alias = "K", alias = "k", alias = "entropy")]
    K,
    #[serde(alias = "Pth", alias = "pth", alias = "p_th", alias = "pressure")]
    Pth,
}

impl CompareField {
    pub fn from_str_lossy(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().replace([' ', '-', '_'], "").as_str() {
            "t" | "temp" | "temperature" => Self::T,
            "z" | "met" | "metallicity" => Self::Z,
            "ovi" => Self::OVI,
            "hi" => Self::HI,
            "mgii" => Self::MgII,
            "civ" => Self::CIV,
            "k" | "entropy" => Self::K,
            "pth" | "pressure" => Self::Pth,
            _ => Self::NH,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::NH => "nH",
            Self::T => "T",
            Self::Z => "Z",
            Self::OVI => "OVI",
            Self::HI => "HI",
            Self::MgII => "MgII",
            Self::CIV => "CIV",
            Self::K => "K",
            Self::Pth => "Pth",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NH => "log10(n_H / cm^-3)",
            Self::T => "log10(T / K)",
            Self::Z => "log10(Z / Z_sun)",
            Self::OVI => "log10(N_OVI / cm^-2)",
            Self::HI => "log10(N_HI / cm^-2)",
            Self::MgII => "log10(N_MgII / cm^-2)",
            Self::CIV => "log10(N_CIV / cm^-2)",
            Self::K => "log10(K / keV cm^2)",
            Self::Pth => "log10(P_th/k_B / K cm^-3)",
        }
    }

    pub fn unit(self) -> &'static str {
        match self {
            Self::NH => "log10(cm^-3)",
            Self::T => "log10(K)",
            Self::Z => "log10(Z_sun)",
            Self::OVI | Self::HI | Self::MgII | Self::CIV => "log10(cm^-2)",
            Self::K => "log10(keV cm^2)",
            Self::Pth => "log10(K cm^-3)",
        }
    }

    pub fn is_ion_column(self) -> bool {
        matches!(self, Self::HI | Self::MgII | Self::CIV | Self::OVI)
    }

    pub fn floor_log10(self) -> f64 {
        match self {
            Self::NH => -6.8,
            Self::T => 3.5,
            Self::Z => -3.2,
            Self::HI => 10.5,
            Self::MgII => 8.5,
            Self::CIV => 9.5,
            Self::OVI => 10.5,
            Self::K => -0.5,
            Self::Pth => -0.5,
        }
    }
}

/// Spatial coordinate alignment mode between Simulation A and Simulation B.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareScaleMode {
    /// Normalize both objects by their own `R_200c` (`r / R_200c` matched grid).
    #[default]
    #[serde(alias = "r200", alias = "r_r200", alias = "r/R_200c")]
    Virial,
    /// Match both objects on identical physical `kpc` coordinates.
    #[serde(alias = "kpc", alias = "matched_kpc")]
    Physical,
}

impl CompareScaleMode {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Virial => "virial",
            Self::Physical => "physical",
        }
    }

    pub fn axis_unit(self) -> &'static str {
        match self {
            Self::Virial => "r / R_200c",
            Self::Physical => "kpc",
        }
    }
}

/// Synchronized camera projection preset.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CompareView {
    #[default]
    #[serde(alias = "face-on", alias = "face")]
    FaceOn,
    #[serde(alias = "edge-on", alias = "edge")]
    EdgeOn,
    #[serde(alias = "isometric", alias = "3d")]
    Iso,
}

impl CompareView {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::FaceOn => "face_on",
            Self::EdgeOn => "edge_on",
            Self::Iso => "iso",
        }
    }

    pub fn default_angles_deg(self) -> (f64, f64) {
        match self {
            Self::FaceOn => (0.0, 0.0),
            Self::EdgeOn => (0.0, 90.0),
            Self::Iso => (35.0, 55.0),
        }
    }
}

/// Descriptor for one side (Sim A or Sim B) of a multi-simulation comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SimTargetSpec {
    pub id: String,
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub suite: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub m200c_msun: Option<f64>,
    #[serde(default)]
    pub mstar_msun: Option<f64>,
    #[serde(default)]
    pub r200c_kpc: Option<f64>,
    #[serde(default)]
    pub sfr_msun_yr: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
    #[serde(default)]
    pub cool_core: Option<bool>,
    #[serde(default)]
    pub use_active_snapshot: bool,
}

impl SimTargetSpec {
    pub fn preset_tng50_488530() -> Self {
        Self {
            id: "cgm-488530".to_string(),
            name: Some("TNG50-1 Subhalo 488530".to_string()),
            suite: Some("TNG50-1".to_string()),
            scale: Some("CGM".to_string()),
            m200c_msun: Some(1.595e12),
            mstar_msun: Some(1.114e11),
            r200c_kpc: Some(246.4),
            sfr_msun_yr: Some(7.08),
            redshift: Some(0.0),
            cool_core: None,
            use_active_snapshot: false,
        }
    }

    pub fn preset_fire2_m12i() -> Self {
        Self {
            id: "cgm-m12i".to_string(),
            name: Some("FIRE-2 Halo m12i".to_string()),
            suite: Some("FIRE-2".to_string()),
            scale: Some("CGM".to_string()),
            m200c_msun: Some(7.830e11),
            mstar_msun: Some(7.085e10),
            r200c_kpc: Some(189.8),
            sfr_msun_yr: Some(9.24),
            redshift: Some(0.0),
            cool_core: None,
            use_active_snapshot: false,
        }
    }

    pub fn preset_simba100_mw() -> Self {
        Self {
            id: "cgm-simba100_g825".to_string(),
            name: Some("SIMBA-100 Galaxy #825".to_string()),
            suite: Some("SIMBA-100".to_string()),
            scale: Some("CGM".to_string()),
            m200c_msun: Some(1.549e12),
            mstar_msun: Some(9.250e10),
            r200c_kpc: Some(243.2),
            sfr_msun_yr: Some(6.20),
            redshift: Some(0.0),
            cool_core: None,
            use_active_snapshot: false,
        }
    }

    pub fn preset_eagle_mw() -> Self {
        Self {
            id: "cgm-camels_eagle_mw56".to_string(),
            name: Some("CAMELS-Swift-EAGLE MW (FOF 56)".to_string()),
            suite: Some("CAMELS-Swift-EAGLE".to_string()),
            scale: Some("CGM".to_string()),
            m200c_msun: Some(1.569e12),
            mstar_msun: Some(3.321e10),
            r200c_kpc: Some(246.5),
            sfr_msun_yr: Some(1.49),
            redshift: Some(0.0),
            cool_core: None,
            use_active_snapshot: false,
        }
    }

    pub fn preset_cluster_cc() -> Self {
        Self {
            id: "icm-tngc_h252455".to_string(),
            name: Some("TNG-Cluster FoF 252455 (Cool-Core)".to_string()),
            suite: Some("TNG-Cluster".to_string()),
            scale: Some("ICM".to_string()),
            m200c_msun: Some(2.523e15),
            mstar_msun: Some(1.133e13),
            r200c_kpc: Some(2870.5),
            sfr_msun_yr: Some(12.4),
            redshift: Some(0.0),
            cool_core: Some(true),
            use_active_snapshot: false,
        }
    }

    pub fn preset_cluster_ncc() -> Self {
        Self {
            id: "icm-tngc_h692426".to_string(),
            name: Some("TNG-Cluster FoF 692426 (Non-Cool-Core)".to_string()),
            suite: Some("TNG-Cluster".to_string()),
            scale: Some("ICM".to_string()),
            m200c_msun: Some(2.297e15),
            mstar_msun: Some(1.187e13),
            r200c_kpc: Some(2782.2),
            sfr_msun_yr: Some(0.08),
            redshift: Some(0.0),
            cool_core: Some(false),
            use_active_snapshot: false,
        }
    }
}

/// Request payload for `POST /api/compare/multisim`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiSimCompareRequest {
    #[serde(default = "SimTargetSpec::preset_tng50_488530")]
    pub sim_a: SimTargetSpec,
    #[serde(default = "SimTargetSpec::preset_simba100_mw")]
    pub sim_b: SimTargetSpec,
    #[serde(default = "default_field")]
    pub field: String,
    #[serde(default)]
    pub scale_mode: CompareScaleMode,
    #[serde(default)]
    pub view: CompareView,
    #[serde(default)]
    pub yaw_deg: Option<f64>,
    #[serde(default)]
    pub pitch_deg: Option<f64>,
    #[serde(default = "default_grid_size")]
    pub grid_size: usize,
    #[serde(default = "default_half_extent_r200")]
    pub half_extent_r200: f64,
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    #[serde(default = "default_radial_bins")]
    pub n_radial_bins: usize,
    #[serde(default = "default_phase_bins")]
    pub phase_bins: usize,
}

/// Hydrogen atoms in a solar mass of gas, with the readers' solar mass.
const H_ATOMS_PER_MSUN: f64 = 0.76 * crate::cosmology::MSUN_G / 1.672_621_9e-24;

fn default_field() -> String {
    "nH".to_string()
}

fn default_grid_size() -> usize {
    DEFAULT_COMPARE_GRID
}

fn default_half_extent_r200() -> f64 {
    1.15
}

fn default_radial_bins() -> usize {
    20
}

fn default_phase_bins() -> usize {
    DEFAULT_PHASE_BINS
}

impl Default for MultiSimCompareRequest {
    fn default() -> Self {
        Self {
            sim_a: SimTargetSpec::preset_tng50_488530(),
            sim_b: SimTargetSpec::preset_simba100_mw(),
            field: default_field(),
            scale_mode: CompareScaleMode::Virial,
            view: CompareView::FaceOn,
            yaw_deg: None,
            pitch_deg: None,
            grid_size: DEFAULT_COMPARE_GRID,
            half_extent_r200: default_half_extent_r200(),
            half_extent_kpc: None,
            n_radial_bins: default_radial_bins(),
            phase_bins: DEFAULT_PHASE_BINS,
        }
    }
}

/// Resolved physical metadata for one compared simulation/object.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResolvedSimMeta {
    pub id: String,
    pub name: String,
    pub suite: String,
    pub scale: String,
    pub m200c_msun: f64,
    pub mstar_msun: f64,
    pub r200c_kpc: f64,
    pub sfr_msun_yr: f64,
    pub redshift: f64,
    pub num_cells: usize,
    pub is_active_snapshot: bool,
    pub physics_summary: String,
}

/// Quantitative discrepancy scorecard between Simulation A and Simulation B.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiSimScorecard {
    /// Spatial Pearson correlation coefficient `r` on the matched `N×N` projected field.
    pub pearson_r: f64,
    /// Wang et al. (2004) Structural Similarity Index (`SSIM` in `[-1, 1]`, `1.0` for identical).
    pub ssim: f64,
    /// Root Mean Square Error of `log10(A) - log10(B)` in dex.
    pub rmse_dex: f64,
    /// Mean Absolute Error of `log10(A) - log10(B)` in dex.
    pub mae_dex: f64,
    /// Signed median offset `median(log10(A) - log10(B))` in dex.
    pub median_delta_dex: f64,
    /// 2D Sliced Wasserstein-1 (Earth Mover's Distance) on mass-weighted `(log10 n_H, log10 T)` phase space [dex].
    pub emd_phase_w1: f64,
    /// Marginal 1D Wasserstein-1 distance on `log10(n_H)` [dex].
    pub w1_log_nh: f64,
    /// Marginal 1D Wasserstein-1 distance on `log10(T)` [dex].
    pub w1_log_t: f64,
    /// Two-sample KS statistic on matched projected field pixels.
    pub ks_stat_field: f64,
    /// Two-sample KS p-value on matched projected field pixels.
    pub ks_p_field: f64,
    /// Two-sample KS statistic on radial `log10(n_H)` distribution.
    pub ks_stat_nh: f64,
    pub ks_p_nh: f64,
    /// Two-sample KS statistic on radial `log10(T)` distribution.
    pub ks_stat_temp: f64,
    pub ks_p_temp: f64,
    /// Covering fraction difference `f_c,A(O VI) - f_c,B(O VI)` within `0.5 R_200c`.
    pub delta_fc_ovi: f64,
    /// Covering fraction difference `f_c,A(H I) - f_c,B(H I)` within `0.5 R_200c`.
    pub delta_fc_hi: f64,
    /// Covering fraction difference `f_c,A(Mg II) - f_c,B(Mg II)` within `0.5 R_200c`.
    pub delta_fc_mgii: f64,
    /// Covering fraction difference `f_c,A(C IV) - f_c,B(C IV)` within `0.5 R_200c`.
    pub delta_fc_civ: f64,
    /// Circumgalactic / halo gas mass (`0.1 < r/R_200c < 1.0`) for Sim A [`M_sun`].
    pub m_cgm_a_msun: f64,
    /// Circumgalactic / halo gas mass (`0.1 < r/R_200c < 1.0`) for Sim B [`M_sun`].
    pub m_cgm_b_msun: f64,
    /// Signed log10 halo gas mass offset `log10(M_CGM,A / M_CGM,B)` [dex].
    pub delta_log_m_cgm_dex: f64,
    /// Central entropy `K_0` at `r <= 0.05 R_200c` [`keV cm^2`] for Sim A and Sim B.
    pub k0_a_kev_cm2: f64,
    pub k0_b_kev_cm2: f64,
    /// Cold (`T < 10^4.5 K`), Warm (`10^4.5..10^5.5 K`), and Hot (`T >= 10^5.5 K`) CGM mass fractions.
    pub f_cool_a: f64,
    pub f_cool_b: f64,
    pub f_warm_a: f64,
    pub f_warm_b: f64,
    pub f_hot_a: f64,
    pub f_hot_b: f64,
}

/// Matched radial shell entry comparing Sim A and Sim B at identical `r / R_200c` (or `kpc`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchedRadialBin {
    pub r_over_r200: f64,
    pub r_kpc_a: f64,
    pub r_kpc_b: f64,
    pub log_ne_a: f64,
    pub log_ne_b: f64,
    pub log_ne_a_p16: f64,
    pub log_ne_a_p84: f64,
    pub log_ne_b_p16: f64,
    pub log_ne_b_p84: f64,
    pub delta_log_ne: f64,
    pub log_t_a: f64,
    pub log_t_b: f64,
    pub delta_log_t: f64,
    pub log_k_a: f64,
    pub log_k_b: f64,
    pub log_k_a_p16: f64,
    pub log_k_a_p84: f64,
    pub log_k_b_p16: f64,
    pub log_k_b_p84: f64,
    pub delta_log_k: f64,
    pub log_z_a: f64,
    pub log_z_b: f64,
    pub delta_log_z: f64,
    pub log_pth_a: f64,
    pub log_pth_b: f64,
    pub delta_log_pth: f64,
    pub tcool_over_tff_a: f64,
    pub tcool_over_tff_b: f64,
}

/// Impact-parameter radial bin for covering-fraction comparison `f_c(b / R_200c)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoveringFractionBin {
    pub b_over_r200: f64,
    pub fc_a: f64,
    pub fc_a_lo: f64,
    pub fc_a_hi: f64,
    pub fc_b: f64,
    pub fc_b_lo: f64,
    pub fc_b_hi: f64,
    pub delta_fc: f64,
    pub n_pix_a: usize,
    pub n_pix_b: usize,
}

/// Complete covering fraction profile for one CGM/ICM diagnostic ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonCoveringComparison {
    pub ion: String,
    pub threshold_log_n: f64,
    pub fc_inner_a: f64,
    pub fc_inner_b: f64,
    pub delta_fc_inner: f64,
    pub fc_virial_a: f64,
    pub fc_virial_b: f64,
    pub delta_fc_virial: f64,
    pub bins: Vec<CoveringFractionBin>,
}

/// `n_H–T` mass-weighted phase-space difference heatmap.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseSpaceDiff {
    pub n_bins: usize,
    pub log_nh_min: f64,
    pub log_nh_max: f64,
    pub log_t_min: f64,
    pub log_t_max: f64,
    /// Row-major (`t_bin * n_bins + nh_bin`) normalized mass fraction for Sim A.
    pub phase_a: Vec<f32>,
    /// Row-major (`t_bin * n_bins + nh_bin`) normalized mass fraction for Sim B.
    pub phase_b: Vec<f32>,
    /// Row-major signed difference `phase_a - phase_b` (`+` = A excess, `-` = B excess).
    pub phase_diff: Vec<f32>,
    pub phase_max: f32,
    pub phase_diff_abs_max: f32,
}

/// Full response returned by `POST /api/compare/multisim`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultiSimCompareResult {
    pub sim_a: ResolvedSimMeta,
    pub sim_b: ResolvedSimMeta,
    pub field: String,
    pub field_label: String,
    pub field_unit: String,
    pub scale_mode: String,
    pub axis_unit: String,
    pub view: String,
    pub yaw_deg: f64,
    pub pitch_deg: f64,
    pub grid_size: usize,
    pub half_extent: f64,
    pub shared_min: f32,
    pub shared_max: f32,
    pub a_min: f32,
    pub a_max: f32,
    pub b_min: f32,
    pub b_max: f32,
    pub residual_abs_max: f32,
    /// Row-major `grid_size × grid_size` matched log10 map for Sim A.
    pub map_a: Vec<f32>,
    /// Row-major `grid_size × grid_size` matched log10 map for Sim B.
    pub map_b: Vec<f32>,
    /// Row-major `grid_size × grid_size` exact signed residual `log10(A) - log10(B)`.
    pub residual_map: Vec<f32>,
    /// Row-major `grid_size × grid_size` linear fractional residual `(A - B) / max(|B|, eps)` clamped to `[-5, 5]`.
    pub frac_residual_map: Vec<f32>,
    pub scorecard: MultiSimScorecard,
    pub radial_profiles: Vec<MatchedRadialBin>,
    pub covering_fractions: Vec<IonCoveringComparison>,
    pub phase_diff: PhaseSpaceDiff,
    pub provenance: String,
    pub csv_summary: String,
    pub apj_latex: String,
    pub elapsed_ms: f64,
}

// ---------------------------------------------------------------------------
// Deterministic SplitMix64 PRNG & Suite Physics Profiles
// ---------------------------------------------------------------------------

#[derive(Debug, Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

fn fnv1a_64(bytes: &[u8]) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for &b in bytes {
        h ^= b as u64;
        h = h.wrapping_mul(0x0000_0100_0000_01b3);
    }
    h
}

/// Physically calibrated feedback & CGM/ICM regime parameters for each cosmological suite.
#[derive(Debug, Clone, Copy)]
struct SuitePhysics {
    /// Core gas normalization relative to universal baryon fraction.
    cgm_gas_norm: f64,
    /// Power-law radial density slope (`n_H ~ r^-alpha`).
    density_slope: f64,
    /// Temperature multiplier relative to `T_vir`.
    temp_boost: f64,
    /// Central core cooling factor (`< 1` for cool-core cusp, `>= 1` for AGN-heated/NCC core).
    core_temp_factor: f64,
    /// Cool-phase (`10^4 K`) cloud mass fraction in CGM (`0.1..0.8 R_200c`).
    cool_clump_frac: f64,
    /// Warm-hot (`10^5.4 K`) O VI interface mass fraction.
    warm_interface_frac: f64,
    /// Bipolar AGN / SN outflow cone strength (cavity evacuation + hot enrichment along `±z`).
    bipolar_strength: f64,
    /// CGM metallicity normalization at `0.3 R_200c` [`Z_sun`].
    z_norm: f64,
    /// Radial metallicity gradient slope (`d log Z / d log r`).
    z_slope: f64,
    /// Turbulent log-normal scatter in density [dex].
    turb_sigma_dex: f64,
    /// Disk gas fraction relative to halo gas.
    disk_frac: f64,
    /// SimFormat tag.
    format: SimFormat,
    /// Short literature physics description.
    summary: &'static str,
}

fn suite_physics_for(suite: &str, scale: &str, cool_core: Option<bool>, sfr: f64) -> SuitePhysics {
    let su = suite.to_ascii_lowercase();
    let sc = scale.to_ascii_uppercase();

    if sc == "ICM" || su.contains("cluster") || su.contains("tng300") || su.contains("magneticum") {
        let is_cc = cool_core.unwrap_or(sfr >= 0.3);
        if is_cc {
            return SuitePhysics {
                cgm_gas_norm: 1.15,
                density_slope: 1.62,
                temp_boost: 0.92,
                core_temp_factor: 0.36,
                cool_clump_frac: 0.08,
                warm_interface_frac: 0.07,
                bipolar_strength: 0.38,
                z_norm: 0.55,
                z_slope: -0.45,
                turb_sigma_dex: 0.22,
                disk_frac: 0.03,
                format: SimFormat::ArepoTng,
                summary: "Cool-Core ICM (sharp central cusp, K_0 < 30 keV cm^2, AGN bubbles; Lehle+24)",
            };
        } else {
            return SuitePhysics {
                cgm_gas_norm: 0.94,
                density_slope: 1.12,
                temp_boost: 1.24,
                core_temp_factor: 1.18,
                cool_clump_frac: 0.012,
                warm_interface_frac: 0.03,
                bipolar_strength: 0.14,
                z_norm: 0.34,
                z_slope: -0.22,
                turb_sigma_dex: 0.34,
                disk_frac: 0.005,
                format: SimFormat::ArepoTng,
                summary: "Non-Cool-Core ICM (flat entropy core K_0 > 150 keV cm^2, merger turbulence; Lehle+24)",
            };
        }
    }

    if su.contains("fire") {
        SuitePhysics {
            cgm_gas_norm: 0.92,
            density_slope: 1.48,
            temp_boost: 0.72,
            core_temp_factor: 0.52,
            cool_clump_frac: 0.36,
            warm_interface_frac: 0.16,
            bipolar_strength: 0.32,
            z_norm: 0.36,
            z_slope: -0.58,
            turb_sigma_dex: 0.48,
            disk_frac: 0.26,
            format: SimFormat::GizmoFire,
            summary: "GIZMO-MFM bursty stellar feedback, clumpy multiphase cool CGM (Hopkins+18, Stern+21)",
        }
    } else if su.contains("simba") {
        SuitePhysics {
            cgm_gas_norm: 0.50,
            density_slope: 1.18,
            temp_boost: 1.48,
            core_temp_factor: 1.32,
            cool_clump_frac: 0.08,
            warm_interface_frac: 0.14,
            bipolar_strength: 0.82,
            z_norm: 0.42,
            z_slope: -0.24,
            turb_sigma_dex: 0.36,
            disk_frac: 0.11,
            format: SimFormat::Simba,
            summary: "GIZMO-MFM bipolar AGN jet heating & inner-CGM baryon evacuation (Dave+19, Appleby+21)",
        }
    } else if su.contains("eagle") {
        SuitePhysics {
            cgm_gas_norm: 0.78,
            density_slope: 1.28,
            temp_boost: 1.05,
            core_temp_factor: 0.88,
            cool_clump_frac: 0.16,
            warm_interface_frac: 0.24,
            bipolar_strength: 0.22,
            z_norm: 0.24,
            z_slope: -0.68,
            turb_sigma_dex: 0.30,
            disk_frac: 0.16,
            format: SimFormat::Eagle,
            summary: "SPH stochastic thermal AGN + stellar feedback, broad O VI corona (Schaye+15, Oppenheimer+16)",
        }
    } else if su.contains("tng100") || su.contains("illustris") {
        SuitePhysics {
            cgm_gas_norm: 0.88,
            density_slope: 1.40,
            temp_boost: 1.14,
            core_temp_factor: 0.92,
            cool_clump_frac: 0.15,
            warm_interface_frac: 0.26,
            bipolar_strength: 0.56,
            z_norm: 0.44,
            z_slope: -0.46,
            turb_sigma_dex: 0.28,
            disk_frac: 0.16,
            format: SimFormat::ArepoTng,
            summary: "AREPO MHD + Weinberger+17 kinetic/thermal AGN, metal-enriched O VI halo (Nelson+18)",
        }
    } else if su.contains("auriga") {
        SuitePhysics {
            cgm_gas_norm: 1.04,
            density_slope: 1.54,
            temp_boost: 0.96,
            core_temp_factor: 0.74,
            cool_clump_frac: 0.24,
            warm_interface_frac: 0.23,
            bipolar_strength: 0.34,
            z_norm: 0.48,
            z_slope: -0.52,
            turb_sigma_dex: 0.32,
            disk_frac: 0.22,
            format: SimFormat::ArepoTng,
            summary: "AREPO zoom-in MHD spiral halo with Galactic fountain circulation (Grand+17)",
        }
    } else if su.contains("astrid") || su.contains("crocodile") || su.contains("camels") {
        SuitePhysics {
            cgm_gas_norm: 0.82,
            density_slope: 1.34,
            temp_boost: 1.08,
            core_temp_factor: 0.86,
            cool_clump_frac: 0.18,
            warm_interface_frac: 0.21,
            bipolar_strength: 0.44,
            z_norm: 0.32,
            z_slope: -0.50,
            turb_sigma_dex: 0.35,
            disk_frac: 0.15,
            format: SimFormat::Gadget4,
            summary: "CAMELS cosmological feedback ensemble halo (Villaescusa-Navarro+21)",
        }
    } else {
        // Default: TNG50-1 high-resolution AREPO MHD
        SuitePhysics {
            cgm_gas_norm: 1.00,
            density_slope: 1.46,
            temp_boost: 1.04,
            core_temp_factor: 0.80,
            cool_clump_frac: 0.20,
            warm_interface_frac: 0.28,
            bipolar_strength: 0.58,
            z_norm: 0.46,
            z_slope: -0.44,
            turb_sigma_dex: 0.29,
            disk_frac: 0.20,
            format: SimFormat::ArepoTng,
            summary: "AREPO high-res MHD + kinetic AGN bubbles & warm-hot O VI corona (Nelson+19)",
        }
    }
}

/// Resolve canonical physical defaults for a `SimTargetSpec` when optional fields are omitted.
fn resolve_spec_params(spec: &SimTargetSpec) -> (String, String, String, f64, f64, f64, f64, f64) {
    let suite = spec
        .suite
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            let low = spec.id.to_ascii_lowercase();
            if low.contains("m12") || low.contains("fire") {
                "FIRE-2".to_string()
            } else if low.contains("simba100") {
                "SIMBA-100".to_string()
            } else if low.contains("simba") {
                "SIMBA-25".to_string()
            } else if low.contains("eagle") {
                "CAMELS-Swift-EAGLE".to_string()
            } else if low.contains("tng100") {
                "TNG100-1".to_string()
            } else if low.contains("tngc") || low.contains("cluster") || low.starts_with("icm-") {
                "TNG-Cluster".to_string()
            } else {
                "TNG50-1".to_string()
            }
        });

    let scale = spec
        .scale
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| {
            let low = spec.id.to_ascii_lowercase();
            if low.starts_with("icm-") || suite.to_ascii_lowercase().contains("cluster") {
                "ICM".to_string()
            } else if low.starts_with("ism-") {
                "ISM".to_string()
            } else if low.starts_with("igm-") {
                "IGM".to_string()
            } else {
                "CGM".to_string()
            }
        });

    let name = spec
        .name
        .clone()
        .filter(|s| !s.trim().is_empty())
        .unwrap_or_else(|| format!("{} {}", suite, spec.id));

    let z = spec.redshift.unwrap_or(0.0).clamp(0.0, 8.0);
    let default_m200 = match scale.to_ascii_uppercase().as_str() {
        "ICM" => 1.8e15,
        "ISM" => 5.0e9,
        "IGM" => 5.0e13,
        _ => 1.3e12,
    };
    let m200c = spec
        .m200c_msun
        .filter(|v| v.is_finite() && *v > 1.0e6)
        .or_else(|| {
            spec.r200c_kpc
                .filter(|v| v.is_finite() && *v > 0.1)
                .map(|r| infer_m200c_from_r200c(r, z))
        })
        .unwrap_or(default_m200);
    let r200c = spec
        .r200c_kpc
        .filter(|v| v.is_finite() && *v > 0.1)
        .unwrap_or_else(|| infer_r200c_from_m200c(m200c, z).max(15.0));
    let mstar = spec
        .mstar_msun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(m200c * 0.045);
    let sfr = spec
        .sfr_msun_yr
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(4.0);

    (name, suite, scale, m200c, mstar, r200c, sfr, z)
}

/// Deterministically synthesize a suite-calibrated 3D multi-phase `GasSnapshot` for any catalog object.
///
/// Fixture for tests only. The gas is invented, so no server route may answer with it.
///
/// Identical `SimTargetSpec` inputs are guaranteed to produce bit-for-bit identical snapshots.
pub fn synthesize_suite_snapshot(spec: &SimTargetSpec) -> (GasSnapshot, ResolvedSimMeta) {
    let (name, suite, scale, m200c, mstar, r200c, sfr, z) = resolve_spec_params(spec);
    let phys = suite_physics_for(&suite, &scale, spec.cool_core, sfr);

    let mut seed_key = String::with_capacity(128);
    let _ = write!(
        seed_key,
        "{}|{}|{}|{:.4e}|{:.3}|{:.3}|{:?}",
        spec.id, suite, scale, m200c, r200c, z, spec.cool_core
    );
    let seed = fnv1a_64(seed_key.as_bytes());
    let mut rng = SplitMix64::new(seed);

    let n_total: usize = 24_000;
    let n_disk = ((n_total as f64) * phys.disk_frac).round() as usize;
    let n_clumps = ((n_total as f64) * phys.cool_clump_frac).round() as usize;
    let n_warm = ((n_total as f64) * phys.warm_interface_frac).round() as usize;
    let n_bipolar = ((n_total as f64) * 0.14 * phys.bipolar_strength.clamp(0.1, 1.0)).round() as usize;
    let n_hot = n_total.saturating_sub(n_disk + n_clumps + n_warm + n_bipolar);

    // Canonical Planck18 T_200c virial temperature [K] scaling as M_200c^(2/3) E(z)^(2/3)
    let t_vir = crate::cosmology::planck18_t200c_k(m200c, z);
    // Universal baryon fraction f_b = 0.157 -> total halo gas budget
    let m_gas_total = 0.157 * m200c * 0.55 * phys.cgm_gas_norm;
    let v_vir_kms = (4.30091e-6 * m200c / r200c.max(1.0)).sqrt();

    // Pre-generate suite-distinct coherent filament / clump centers (so 2D maps show rich astrophysics)
    let n_filaments = if suite.to_ascii_lowercase().contains("fire") {
        22
    } else if suite.to_ascii_lowercase().contains("simba") {
        10
    } else {
        15
    };
    let two_pi = 2.0 * PI;
    let mut filament_centers: Vec<[f64; 3]> = Vec::with_capacity(n_filaments);
    for _ in 0..n_filaments {
        let u = rng.next_f64();
        let u_sqrt = u.sqrt();
        let r = r200c * (0.12 + 0.68 * (u_sqrt * u_sqrt.sqrt()));
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let (sin_phi, cos_phi) = (two_pi * rng.next_f64()).sin_cos();
        let r_sin_t = r * sin_t;
        filament_centers.push([r_sin_t * cos_phi, r_sin_t * sin_phi, r * cos_t]);
    }

    let mut x_kpc = Vec::with_capacity(n_total);
    let mut y_kpc = Vec::with_capacity(n_total);
    let mut z_kpc = Vec::with_capacity(n_total);
    let mut vx_kms = Vec::with_capacity(n_total);
    let mut vy_kms = Vec::with_capacity(n_total);
    let mut vz_kms = Vec::with_capacity(n_total);
    let mut nh_cm3 = Vec::with_capacity(n_total);
    let mut temp_k = Vec::with_capacity(n_total);
    let mut metallicity_zsun = Vec::with_capacity(n_total);
    let mut hsml_kpc = Vec::with_capacity(n_total);
    let mut mass_msun = Vec::with_capacity(n_total);
    let mut x_hi = Vec::with_capacity(n_total);

    let r_disk = (0.075 * r200c).max(2.0);
    let z_disk = (0.012 * r200c).max(0.35);
    let spiral_arms = 2.0;
    let arm_phase = rng.next_f64() * 2.0 * PI;

    // 1. Cold rotating ISM disk (with logarithmic spiral structure)
    let m_disk_cell = (m_gas_total * phys.disk_frac) / (n_disk.max(1) as f64);
    let inv_r_disk = 1.0 / r_disk;
    let inv_065_r_disk = 1.0 / (0.65 * r_disk);
    let inv_18_r_disk = 1.0 / (1.8 * r_disk);
    let quarter_r_disk = 0.25 * r_disk;
    let v_rot_base = v_vir_kms * 1.12;
    let hsml_disk_base = 0.016 * r200c;
    let met_disk_base = phys.z_norm * 2.6;
    let s028_ln10 = 0.28 * LN_10;
    let s022_ln10 = 0.22 * LN_10;
    let s014_ln10 = 0.14 * LN_10;
    for _ in 0..n_disk {
        let r_cyl = r_disk * (-rng.next_f64().clamp(1.0e-5, 1.0).ln()).min(3.5);
        let r_over_rd = r_cyl * inv_r_disk;
        let theta_base = two_pi * rng.next_f64();
        let spiral_offset = r_over_rd.max(0.1).ln() * 2.6 + arm_phase;
        let arm_pull = 0.25 * (spiral_arms * (theta_base - spiral_offset)).sin();
        let theta = theta_base - arm_pull;
        let (sin_th, cos_th) = theta.sin_cos();
        let zz = z_disk * rng.next_normal() * (0.4 + 0.6 * r_over_rd.min(2.0));
        let xx = r_cyl * cos_th;
        let yy = r_cyl * sin_th;

        let spiral_enh = 1.0 + 0.65 * (spiral_arms * (theta - spiral_offset)).cos();
        let nh = (1.2 * (-r_cyl * inv_065_r_disk).exp() * spiral_enh.max(0.25)
            * (s028_ln10 * rng.next_normal()).exp())
        .clamp(1.0e-3, 35.0);
        let tt = (8.5e3 * (s022_ln10 * rng.next_normal()).exp()).clamp(2.0e3, 3.0e4);
        let met = (met_disk_base * (-r_cyl * inv_18_r_disk).exp()
            * (s014_ln10 * rng.next_normal()).exp())
        .clamp(0.05, 4.0);
        let v_rot = v_rot_base * (r_cyl / (r_cyl + quarter_r_disk));
        let hsml = (hsml_disk_base * (0.6 + 0.6 * r_over_rd)).max(0.5);

        x_kpc.push(xx as f32);
        y_kpc.push(yy as f32);
        z_kpc.push(zz as f32);
        vx_kms.push((-v_rot * sin_th + 18.0 * rng.next_normal()) as f32);
        vy_kms.push((v_rot * cos_th + 18.0 * rng.next_normal()) as f32);
        vz_kms.push((14.0 * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(tt as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(hsml as f32);
        mass_msun.push(m_disk_cell as f32);
        x_hi.push(if tt < 1.5e4 { 0.82 } else { 0.08 });
    }

    // 2. Volume-filling hot virialized halo (n_e(r), T(r), K(r) follow beta/NFW-like profile)
    let m_hot_cell = (m_gas_total * (1.0 - phys.disk_frac - 0.5 * phys.cool_clump_frac))
        / (n_hot.max(1) as f64);
    let r_core = 0.06 * r200c;
    let r_core2 = r_core * r_core;
    let inv_ref_r2 = 1.0 / ((0.3 * r200c).powi(2) + r_core2);
    let neg_half_slope = -0.5 * phys.density_slope;
    let ln_r_ratio = (1.45 / 0.015_f64).ln();
    // Reference density scale at 0.3 R_200c (calibrated to TNG50/ICM)
    let nh_03_base = if scale.eq_ignore_ascii_case("ICM") {
        3.2e-3
    } else {
        2.2e-4 * (m200c / 1.0e12).powf(0.18)
    };
    let nh_hot_base = nh_03_base * phys.cgm_gas_norm;
    let inv_011 = 1.0 / 0.11;
    let inv_03 = 1.0 / 0.3;
    let inv_028 = 1.0 / 0.28;
    let turb_ln10 = phys.turb_sigma_dex * LN_10;
    let s018_ln10 = 0.18 * LN_10;
    let s020_ln10 = 0.20 * LN_10;
    let v_disp = 0.52 * v_vir_kms;
    let hsml_hot_base = 0.028 * r200c;
    let cavity_heat_val = 1.0 + 0.45 * phys.bipolar_strength;
    let t_vir_boost = t_vir * phys.temp_boost;

    for _ in 0..n_hot {
        // Sample radius smoothly from 0.015 R_200c to 1.45 R_200c
        let u = rng.next_f64();
        let r_frac = 0.015 * (u.powf(0.82) * ln_r_ratio).exp();
        let r = r_frac * r200c;
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let (sin_phi, cos_phi) = (two_pi * rng.next_f64()).sin_cos();
        let r_sin_t = r * sin_t;
        let xx = r_sin_t * cos_phi;
        let yy = r_sin_t * sin_phi;
        let zz = r * cos_t;

        // Bipolar cavity depression along polar axis for AGN-active suites
        let polar_align = cos_t.abs();
        let cavity_factor = if polar_align > 0.72 && r_frac > 0.04 && r_frac < 0.65 {
            1.0 - 0.58 * phys.bipolar_strength * ((polar_align - 0.72) * inv_028)
        } else {
            1.0
        };

        let radial_factor = ((r * r + r_core2) * inv_ref_r2).powf(neg_half_slope);
        let nh = (nh_hot_base * radial_factor * cavity_factor.max(0.2)
            * (turb_ln10 * rng.next_normal()).exp())
        .clamp(1.0e-7, 2.0);

        // Temperature profile: cool-core dip or AGN-heated core in inner 0.15 R_200c, gently declining outer halo
        let core_blend = (-r_frac * inv_011).exp();
        let r_over_03 = r_frac * inv_03;
        // Share ln(r_over_03) when above both clamp floors (0.08 and 0.05) to avoid duplicate powf ln()
        const LN_0P08: f64 = -2.525_728_644_308_255_6;
        const LN_0P05: f64 = -2.995_732_273_553_991;
        let (ln_r_t, ln_r_z) = if r_over_03 >= 0.08 {
            let ln_r = r_over_03.ln();
            (ln_r, ln_r)
        } else if r_over_03 >= 0.05 {
            (LN_0P08, r_over_03.ln())
        } else {
            (LN_0P08, LN_0P05)
        };
        let t_profile = (1.0 - core_blend + core_blend * phys.core_temp_factor)
            * (-0.14 * ln_r_t).exp();
        let cavity_heat = if polar_align > 0.72 && r_frac < 0.65 {
            cavity_heat_val
        } else {
            1.0
        };
        let tt = (t_vir_boost * t_profile * cavity_heat * (s018_ln10 * rng.next_normal()).exp())
            .clamp(3.0e4, 3.5e8);

        let met = (phys.z_norm * (phys.z_slope * ln_r_z).exp()
            * (s020_ln10 * rng.next_normal()).exp())
        .clamp(3.0e-3, 3.0);

        let hsml = (hsml_hot_base * (0.45 + 1.45 * r_frac)).max(1.0);

        x_kpc.push(xx as f32);
        y_kpc.push(yy as f32);
        z_kpc.push(zz as f32);
        vx_kms.push((v_disp * rng.next_normal()) as f32);
        vy_kms.push((v_disp * rng.next_normal()) as f32);
        vz_kms.push((v_disp * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(tt as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(hsml as f32);
        mass_msun.push(m_hot_cell as f32);
        x_hi.push(1.0e-5);
    }

    // 3. Cool multiphase CGM clouds & accreting filaments (T ~ 10^4.0 - 10^4.4 K, rich in H I & Mg II)
    let m_clump_cell = (m_gas_total * 0.35 * phys.cool_clump_frac) / (n_clumps.max(1) as f64);
    let spread = 0.11 * r200c;
    let inv_r200c = 1.0 / r200c;
    let met_clump_base = phys.z_norm * 0.92;
    let z_slope_07 = phys.z_slope * 0.7;
    let v_clump = 0.45 * v_vir_kms;
    let hsml_clump_base = 0.022 * r200c;
    let s042_ln10 = 0.42 * LN_10;
    let s024_ln10 = 0.24 * LN_10;
    let n_fil = filament_centers.len();
    for i in 0..n_clumps {
        let center = filament_centers[i % n_fil];
        let xx = center[0] + spread * rng.next_normal();
        let yy = center[1] + spread * rng.next_normal();
        let zz = center[2] + spread * rng.next_normal();
        let r_frac = ((xx * xx + yy * yy + zz * zz).sqrt() * inv_r200c).max(0.05);

        let nh = (2.8e-2 * (r_frac * 4.0).powf(-1.15) * (s042_ln10 * rng.next_normal()).exp())
            .clamp(4.0e-4, 2.5);
        let tt = (1.4e4 * (s024_ln10 * rng.next_normal()).exp()).clamp(4.0e3, 6.5e4);
        let met = (met_clump_base * (r_frac * inv_03).max(0.1).powf(z_slope_07)
            * (s024_ln10 * rng.next_normal()).exp())
        .clamp(0.01, 2.5);
        let hsml = (hsml_clump_base * (0.5 + 0.8 * r_frac)).max(0.8);

        x_kpc.push(xx as f32);
        y_kpc.push(yy as f32);
        z_kpc.push(zz as f32);
        vx_kms.push((v_clump * rng.next_normal()) as f32);
        vy_kms.push((v_clump * rng.next_normal()) as f32);
        vz_kms.push((v_clump * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(tt as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(hsml as f32);
        mass_msun.push(m_clump_cell as f32);
        x_hi.push(if tt < 2.2e4 { 0.35 } else { 0.02 });
    }

    // 4. Warm-hot transitional CGM interface (T ~ 10^5.1 - 10^5.6 K, prime C IV & O VI layer)
    let m_warm_cell = (m_gas_total * 0.22 * phys.warm_interface_frac) / (n_warm.max(1) as f64);
    let nh_warm_base = 6.5e-4 * phys.cgm_gas_norm;
    let met_warm_base = phys.z_norm * 1.12;
    let z_slope_085 = phys.z_slope * 0.85;
    let v_warm = 0.55 * v_vir_kms;
    let hsml_warm_base = 0.032 * r200c;
    let s032_ln10 = 0.32 * LN_10;
    for _ in 0..n_warm {
        let u = rng.next_f64();
        let r_frac = 0.06 + 0.96 * u.powf(0.88);
        let r = r_frac * r200c;
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let (sin_phi, cos_phi) = (two_pi * rng.next_f64()).sin_cos();
        let r_sin_t = r * sin_t;
        let xx = r_sin_t * cos_phi;
        let yy = r_sin_t * sin_phi;
        let zz = r * cos_t;

        let r_over_03 = r_frac * inv_03;
        let ln_r_over_03 = r_over_03.ln();
        let ln_r_z = ln_r_over_03.max(-LN_10);
        let nh = (nh_warm_base * (-1.25 * ln_r_over_03).exp() * (s032_ln10 * rng.next_normal()).exp())
            .clamp(2.0e-6, 0.08);
        let tt = (2.6e5 * (s022_ln10 * rng.next_normal()).exp()).clamp(6.0e4, 9.0e5);
        let met = (met_warm_base * (z_slope_085 * ln_r_z).exp()
            * (s018_ln10 * rng.next_normal()).exp())
        .clamp(0.015, 2.8);
        let hsml = (hsml_warm_base * (0.5 + 1.0 * r_frac)).max(1.0);

        x_kpc.push(xx as f32);
        y_kpc.push(yy as f32);
        z_kpc.push(zz as f32);
        vx_kms.push((v_warm * rng.next_normal()) as f32);
        vy_kms.push((v_warm * rng.next_normal()) as f32);
        vz_kms.push((v_warm * rng.next_normal()) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(tt as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(hsml as f32);
        mass_msun.push(m_warm_cell as f32);
        x_hi.push(1.0e-4);
    }

    // 5. Bipolar AGN / starburst outflow cones (enriched, hot, fast radial outflow along ±z)
    let m_bi_cell = (m_gas_total * 0.12 * phys.bipolar_strength) / (n_bipolar.max(1) as f64);
    let nh_bi_base = 2.0e-4 * phys.cgm_gas_norm;
    let tt_bi_base = t_vir * 1.65 * phys.temp_boost;
    let met_bi_base = phys.z_norm * 1.75;
    let v_out = 1.45 * v_vir_kms * (0.6 + 0.8 * phys.bipolar_strength);
    let hsml_bi_base = 0.030 * r200c;
    let s030_ln10 = 0.30 * LN_10;
    let s016_ln10 = 0.16 * LN_10;
    for _ in 0..n_bipolar {
        let sign = if rng.next_f64() < 0.5 { 1.0 } else { -1.0 };
        let r_frac = 0.05 + 0.92 * rng.next_f64().powf(0.85);
        let r = r_frac * r200c;
        let cone_theta = (0.48 * rng.next_f64()).abs(); // ~27 deg half-opening angle
        let (sin_ct, cos_ct) = cone_theta.sin_cos();
        let (sin_phi, cos_phi) = (two_pi * rng.next_f64()).sin_cos();
        let dir_x = sin_ct * cos_phi;
        let dir_y = sin_ct * sin_phi;
        let dir_z = sign * cos_ct;
        let xx = r * dir_x;
        let yy = r * dir_y;
        let zz = r * dir_z;

        let r_over_03 = r_frac * inv_03;
        let ln_r_over_03 = r_over_03.ln();
        let ln_r_z = ln_r_over_03.max(-LN_10);
        let nh = (nh_bi_base * (-1.4 * ln_r_over_03).exp() * (s030_ln10 * rng.next_normal()).exp())
            .clamp(3.0e-6, 0.05);
        let tt = (tt_bi_base * (s022_ln10 * rng.next_normal()).exp()).clamp(3.0e5, 4.0e8);
        let met = (met_bi_base * (-0.22 * ln_r_z).exp()
            * (s016_ln10 * rng.next_normal()).exp())
        .clamp(0.05, 4.0);
        let hsml = (hsml_bi_base * (0.5 + 1.1 * r_frac)).max(1.0);

        x_kpc.push(xx as f32);
        y_kpc.push(yy as f32);
        z_kpc.push(zz as f32);
        vx_kms.push((v_out * dir_x) as f32);
        vy_kms.push((v_out * dir_y) as f32);
        vz_kms.push((v_out * dir_z) as f32);
        nh_cm3.push(nh as f32);
        temp_k.push(tt as f32);
        metallicity_zsun.push(met as f32);
        hsml_kpc.push(hsml as f32);
        mass_msun.push(m_bi_cell as f32);
        x_hi.push(1.0e-6);
    }

    let snap = GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: name.clone(),
            format: phys.format,
            num_cells: x_kpc.len(),
            redshift: z,
            box_size_kpc: 2.6 * r200c,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: r200c,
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
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    };

    let meta = ResolvedSimMeta {
        id: spec.id.clone(),
        name,
        suite,
        scale,
        m200c_msun: m200c,
        mstar_msun: mstar,
        r200c_kpc: r200c,
        sfr_msun_yr: sfr,
        redshift: z,
        num_cells: snap.len(),
        is_active_snapshot: false,
        physics_summary: phys.summary.to_string(),
    };

    (snap, meta)
}

/// Build `ResolvedSimMeta` for a real loaded active `GasSnapshot`.
pub fn meta_from_loaded_snapshot(snap: &GasSnapshot, source_label: &str, spec: &SimTargetSpec) -> ResolvedSimMeta {
    let r200c = spec
        .r200c_kpc
        .filter(|v| v.is_finite() && *v > 0.1)
        .unwrap_or_else(|| {
            if snap.meta.rvir_kpc > 0.1 {
                snap.meta.rvir_kpc
            } else {
                (snap.meta.view_extent_kpc() * 0.4).max(50.0)
            }
        });
    let z = snap.meta.redshift.max(0.0);
    let cosmo = snap.meta.cosmology_or_planck18();
    let m200c = spec
        .m200c_msun
        .filter(|v| v.is_finite() && *v > 1.0e6)
        .unwrap_or_else(|| infer_m200c_from_r200c_cosmo(r200c, z, cosmo));
    let mstar = spec
        .mstar_msun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(f64::NAN); // not known: null in the answer, never a guess
    let scale = if r200c > 700.0 {
        "ICM".to_string()
    } else if r200c < 5.0 {
        "ISM".to_string()
    } else {
        "CGM".to_string()
    };
    ResolvedSimMeta {
        id: spec.id.clone(),
        name: spec
            .name
            .clone()
            .filter(|s| !s.trim().is_empty())
            .unwrap_or_else(|| snap.meta.name.clone()),
        suite: format!("Active Local ({:?})", snap.meta.format),
        scale,
        m200c_msun: m200c,
        mstar_msun: mstar,
        r200c_kpc: r200c,
        sfr_msun_yr: spec.sfr_msun_yr.unwrap_or(f64::NAN),
        redshift: z,
        num_cells: snap.len(),
        is_active_snapshot: true,
        physics_summary: format!("Live loaded 3D snapshot ({source_label})"),
    }
}

// ---------------------------------------------------------------------------
// Camera Basis & Matched 2D Projection Engine
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy)]
struct CameraBasis {
    u_axis: [f64; 3],
    v_axis: [f64; 3],
}

#[cfg(test)]
use crate::math_util::dot3;

fn normalize3(v: [f64; 3]) -> [f64; 3] {
    crate::math_util::normalize3_or(v, [1.0, 0.0, 0.0])
}

fn camera_basis_from_angles(yaw_deg: f64, pitch_deg: f64) -> CameraBasis {
    let yaw = yaw_deg.to_radians();
    let pitch = pitch_deg.to_radians();
    let (sy, cy) = yaw.sin_cos();
    let (sp, cp) = pitch.sin_cos();

    // Rotate disk-frame axes by yaw around z, then pitch around u:
    // At yaw=0, pitch=0 -> Face-on: u=(1,0,0), v=(0,1,0)
    // At yaw=0, pitch=90 -> Edge-on: u=(1,0,0), v=(0,0,1)
    let u_axis = [cy, sy, 0.0];
    let v_axis = [-sy * cp, cy * cp, sp];
    CameraBasis {
        u_axis: normalize3(u_axis),
        v_axis: normalize3(v_axis),
    }
}

struct ProjectedBundle {
    /// Active requested field map (log10).
    field_map: Vec<f32>,
    /// Projected column density maps `log10(N_ion / cm^-2)` for H I, Mg II, C IV, O VI.
    hi_col: Vec<f32>,
    mgii_col: Vec<f32>,
    civ_col: Vec<f32>,
    ovi_col: Vec<f32>,
    /// Valid pixel mask (true where total projected mass/column > 0).
    valid_mask: Vec<bool>,
}

/// Project a `GasSnapshot` onto a matched `grid_size × grid_size` grid in identical
/// `r / R_200c` (virial) or `kpc` (physical) coordinates, computing both the requested
/// physical field map AND the 4 ion column-density maps (`H I`, `Mg II`, `C IV`, `O VI`)
/// in a single parallel pass.
fn project_snapshot_matched(
    snap: &GasSnapshot,
    r200c_kpc: f64,
    field: CompareField,
    scale_mode: CompareScaleMode,
    half_extent: f64,
    grid_size: usize,
    basis: CameraBasis,
) -> ProjectedBundle {
    let n_pix = grid_size * grid_size;
    let n_cells = snap.len();
    let center = snap.effective_center_kpc();
    let xhat = normalize3(snap.meta.xhat);
    let yhat = normalize3(snap.meta.yhat);
    let lhat = normalize3(snap.meta.lhat);
    let redshift = snap.meta.redshift.max(0.0);

    let coord_div = match scale_mode {
        CompareScaleMode::Virial => r200c_kpc.max(1.0),
        CompareScaleMode::Physical => 1.0,
    };
    let inv_coord_div = 1.0 / coord_div;
    let pix_extent_units = (2.0 * half_extent) / (grid_size as f64);
    let inv_pix_extent = 1.0 / pix_extent_units;
    let min_h_units = pix_extent_units * 1.15;
    let pix_kpc = pix_extent_units * coord_div;
    let pix_area_cm2 = (pix_kpc * KPC_CM).powi(2).max(1.0);
    let vol_over_area_prefactor = H_ATOMS_PER_MSUN / pix_area_cm2;
    let grid_scale = (grid_size as f64) / (2.0 * half_extent);

    // Pre-compose disk-frame rotation + camera basis + coordinate normalization into 2 dot products.
    let u_eff = [
        (xhat[0] * basis.u_axis[0] + yhat[0] * basis.u_axis[1] + lhat[0] * basis.u_axis[2])
            * inv_coord_div,
        (xhat[1] * basis.u_axis[0] + yhat[1] * basis.u_axis[1] + lhat[1] * basis.u_axis[2])
            * inv_coord_div,
        (xhat[2] * basis.u_axis[0] + yhat[2] * basis.u_axis[1] + lhat[2] * basis.u_axis[2])
            * inv_coord_div,
    ];
    let v_eff = [
        (xhat[0] * basis.v_axis[0] + yhat[0] * basis.v_axis[1] + lhat[0] * basis.v_axis[2])
            * inv_coord_div,
        (xhat[1] * basis.v_axis[0] + yhat[1] * basis.v_axis[1] + lhat[1] * basis.v_axis[2])
            * inv_coord_div,
        (xhat[2] * basis.v_axis[0] + yhat[2] * basis.v_axis[1] + lhat[2] * basis.v_axis[2])
            * inv_coord_div,
    ];

    // Parallel chunk reduction to avoid atomic contention while staying fast & deterministic
    // (about one set of maps per thread: a hosted galaxy has millions of cells)
    let chunk_size = (n_cells / rayon::current_num_threads().max(1)).max(512);
    let chunk_starts: Vec<usize> = (0..n_cells).step_by(chunk_size).collect();

    struct Accum {
        field_num: Vec<f64>,
        field_den: Vec<f64>,
        col_hi: Vec<f64>,
        col_mgii: Vec<f64>,
        col_civ: Vec<f64>,
        col_ovi: Vec<f64>,
    }

    let cloudy_lut = crate::ionization::FixedRedshiftCloudyLut::new(
        redshift,
        crate::ionization::IonizationModel::default(),
        &[IonId::HI, IonId::MgII, IonId::CIV, IonId::OVI],
    );

    let partials: Vec<Accum> = chunk_starts
        .into_par_iter()
        .map(|start| {
            let end = (start + chunk_size).min(n_cells);
            let mut acc = Accum {
                field_num: vec![0.0; n_pix],
                field_den: vec![0.0; n_pix],
                col_hi: vec![0.0; n_pix],
                col_mgii: vec![0.0; n_pix],
                col_civ: vec![0.0; n_pix],
                col_ovi: vec![0.0; n_pix],
            };
            let need_non_ion = !field.is_ion_column();
            let mut stencil: Vec<(usize, f64)> = Vec::with_capacity(1089);
            // reach <= ceil(30 * 2.1) = 63 pixels
            let mut wx_buf = [0.0_f64; 127];
            let mut dx2_buf = [0.0_f64; 127];

            for i in start..end {
                let dx = snap.x_kpc[i] as f64 - center[0];
                let dy = snap.y_kpc[i] as f64 - center[1];
                let dz = snap.z_kpc[i] as f64 - center[2];

                let u_coord = dx * u_eff[0] + dy * u_eff[1] + dz * u_eff[2];
                let v_coord = dx * v_eff[0] + dy * v_eff[1] + dz * v_eff[2];

                let hsml_kpc = (snap.hsml_kpc[i] as f64).max(0.25);
                let h_units = (hsml_kpc * inv_coord_div).max(min_h_units);
                let h_pix = (h_units * inv_pix_extent).clamp(1.15, 30.0);
                let reach = (h_pix * 2.1).ceil() as isize;

                let fx = (u_coord + half_extent) * grid_scale - 0.5;
                let fy = (half_extent - v_coord) * grid_scale - 0.5;
                let ix0 = fx.round() as isize;
                let iy0 = fy.round() as isize;
                if ix0 + reach < 0
                    || ix0 - reach >= grid_size as isize
                    || iy0 + reach < 0
                    || iy0 - reach >= grid_size as isize
                {
                    continue;
                }

                let nh = (snap.nh_cm3[i] as f64).max(1.0e-12);
                let temp = (snap.temp_k[i] as f64).max(10.0);
                let met = (snap.metallicity_zsun[i] as f64).max(1.0e-5);
                let mass = (snap.mass_msun[i] as f64).max(1.0);

                // Cell physical volume V_cell [cm^3] / pix_area_cm2 from mass & hydrogen density:
                // M_H = 0.76 * M_cell = n_H * m_p * V_cell -> V_cell / A_pix = vol_over_area_prefactor * mass / nh
                let vol_over_area = vol_over_area_prefactor * (mass / nh);

                // Exact CLOUDY ion densities -> total ion particle count in cell / pixel area -> N_ion [cm^-2]
                let [n_hi, n_mgii, n_civ, n_ovi] = cloudy_lut.ion_number_densities(
                    [IonId::HI, IonId::MgII, IonId::CIV, IonId::OVI],
                    nh,
                    temp,
                    met,
                );

                let dcol_hi = n_hi * vol_over_area;
                let dcol_mgii = n_mgii * vol_over_area;
                let dcol_civ = n_civ * vol_over_area;
                let dcol_ovi = n_ovi * vol_over_area;

                let field_val = if need_non_ion {
                    match field {
                        CompareField::NH => nh,
                        CompareField::T => temp,
                        CompareField::Z => met,
                        CompareField::K => {
                            let ne = (nh * NE_OVER_NH_IONIZED).max(1.0e-12);
                            K_B_KEV * temp * (ne * ne).cbrt().recip()
                        }
                        CompareField::Pth => {
                            let ne = (nh * NE_OVER_NH_IONIZED).max(1.0e-12);
                            ne * NTOT_OVER_NE_IONIZED * temp
                        }
                        _ => nh,
                    }
                } else {
                    0.0
                };

                let r2_max = 4.41 * h_pix * h_pix;
                let inv_2s2 = 1.0 / (2.0 * h_pix * h_pix);
                let y_min = (iy0 - reach).max(0) as usize;
                let y_max = (iy0 + reach).min(grid_size as isize - 1) as usize;
                let x_min = (ix0 - reach).max(0) as usize;
                let x_max = (ix0 + reach).min(grid_size as isize - 1) as usize;
                let x_len = x_max - x_min + 1;

                // Separable 2D Gaussian footprint weights: exp(-(dx^2+dy^2)*inv_2s2) = wx[dx] * wy[dy]
                // with at most 127 + 127 1D exp() calls and single-pass stencil capture.
                for k in 0..x_len {
                    let dx_p = ((x_min + k) as f64) - fx;
                    let dx2 = dx_p * dx_p;
                    dx2_buf[k] = dx2;
                    wx_buf[k] = (-dx2 * inv_2s2).exp();
                }

                stencil.clear();
                let mut w_sum = 0.0;
                for py in y_min..=y_max {
                    let dy_p = (py as f64) - fy;
                    let dy2 = dy_p * dy_p;
                    if dy2 > r2_max {
                        continue;
                    }
                    let wy = (-dy2 * inv_2s2).exp();
                    let row = py * grid_size;
                    for k in 0..x_len {
                        if dx2_buf[k] + dy2 <= r2_max {
                            let w = wx_buf[k] * wy;
                            w_sum += w;
                            stencil.push((row + x_min + k, w));
                        }
                    }
                }
                if w_sum <= 1.0e-18 {
                    continue;
                }
                let inv_w = 1.0 / w_sum;

                for &(idx, w_raw) in &stencil {
                    let w = w_raw * inv_w;
                    acc.col_hi[idx] += w * dcol_hi;
                    acc.col_mgii[idx] += w * dcol_mgii;
                    acc.col_civ[idx] += w * dcol_civ;
                    acc.col_ovi[idx] += w * dcol_ovi;
                    if need_non_ion {
                        let mw = w * mass;
                        acc.field_num[idx] += mw * field_val;
                        acc.field_den[idx] += mw;
                    } else {
                        acc.field_den[idx] += w * mass;
                    }
                }
            }
            acc
        })
        .collect();

    // Deterministic ordered merge across chunks
    let mut field_num = vec![0.0_f64; n_pix];
    let mut field_den = vec![0.0_f64; n_pix];
    let mut col_hi = vec![0.0_f64; n_pix];
    let mut col_mgii = vec![0.0_f64; n_pix];
    let mut col_civ = vec![0.0_f64; n_pix];
    let mut col_ovi = vec![0.0_f64; n_pix];
    for p in partials {
        for i in 0..n_pix {
            field_num[i] += p.field_num[i];
            field_den[i] += p.field_den[i];
            col_hi[i] += p.col_hi[i];
            col_mgii[i] += p.col_mgii[i];
            col_civ[i] += p.col_civ[i];
            col_ovi[i] += p.col_ovi[i];
        }
    }

    let floor_log = field.floor_log10();
    // NaN (JSON null) where no cell reaches the pixel
    let mut field_map = vec![f32::NAN; n_pix];
    let mut hi_col = vec![CompareField::HI.floor_log10() as f32; n_pix];
    let mut mgii_col = vec![CompareField::MgII.floor_log10() as f32; n_pix];
    let mut civ_col = vec![CompareField::CIV.floor_log10() as f32; n_pix];
    let mut ovi_col = vec![CompareField::OVI.floor_log10() as f32; n_pix];
    let mut valid_mask = vec![false; n_pix];

    for i in 0..n_pix {
        if col_hi[i] > 0.0 {
            hi_col[i] = col_hi[i].log10().max(CompareField::HI.floor_log10()) as f32;
        }
        if col_mgii[i] > 0.0 {
            mgii_col[i] = col_mgii[i].log10().max(CompareField::MgII.floor_log10()) as f32;
        }
        if col_civ[i] > 0.0 {
            civ_col[i] = col_civ[i].log10().max(CompareField::CIV.floor_log10()) as f32;
        }
        if col_ovi[i] > 0.0 {
            ovi_col[i] = col_ovi[i].log10().max(CompareField::OVI.floor_log10()) as f32;
        }

        let has_mass = field_den[i] > 1.0e-12;
        valid_mask[i] = has_mass;
        if !has_mass {
            continue;
        }

        field_map[i] = match field {
            CompareField::HI => hi_col[i],
            CompareField::MgII => mgii_col[i],
            CompareField::CIV => civ_col[i],
            CompareField::OVI => ovi_col[i],
            _ => {
                if field_num[i] > 0.0 {
                    (field_num[i] / field_den[i]).log10().max(floor_log) as f32
                } else {
                    floor_log as f32
                }
            }
        };
    }

    ProjectedBundle {
        field_map,
        hi_col,
        mgii_col,
        civ_col,
        ovi_col,
        valid_mask,
    }
}

// ---------------------------------------------------------------------------
// Discrepancy Metrics: Pearson r, SSIM, RMSE, Phase-Space Wasserstein-1 (EMD)
// ---------------------------------------------------------------------------

#[cfg(test)]
fn sorted_percentile(vals: &[f64], frac: f64) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let mut s = vals.to_vec();
    s.sort_by(|a, b| a.total_cmp(b));
    let idx = ((s.len() - 1) as f64 * frac.clamp(0.0, 1.0)).round() as usize;
    s[idx]
}

/// Zero-allocation O(N) in-place percentile via quickselect (`select_nth_unstable_by`).
fn select_percentile_in_place(vals: &mut [f64], frac: f64) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let idx = ((vals.len() - 1) as f64 * frac.clamp(0.0, 1.0)).round() as usize;
    let (_, nth, _) = vals.select_nth_unstable_by(idx, f64::total_cmp);
    *nth
}

/// Zero-allocation O(N) in-place pair of percentiles (`frac_lo <= frac_hi`) in a single slice.
fn select_two_percentiles_in_place(vals: &mut [f64], frac_lo: f64, frac_hi: f64) -> (f64, f64) {
    if vals.is_empty() {
        return (0.0, 0.0);
    }
    let last = (vals.len() - 1) as f64;
    let idx_lo = (last * frac_lo.clamp(0.0, 1.0)).round() as usize;
    let idx_hi = (last * frac_hi.clamp(0.0, 1.0)).round() as usize;
    let (left, hi_val, _) = vals.select_nth_unstable_by(idx_hi, f64::total_cmp);
    let hi = *hi_val;
    let lo = if idx_lo == idx_hi {
        hi
    } else {
        let (_, lo_val, _) = left.select_nth_unstable_by(idx_lo, f64::total_cmp);
        *lo_val
    };
    (lo, hi)
}

fn compute_spatial_metrics(
    map_a: &[f32],
    map_b: &[f32],
    valid_a: &[bool],
    valid_b: &[bool],
) -> (f64, f64, f64, f64, f64, f64, f64) {
    let mut va = Vec::with_capacity(map_a.len());
    let mut vb = Vec::with_capacity(map_b.len());
    let mut deltas = Vec::with_capacity(map_a.len());

    for i in 0..map_a.len().min(map_b.len()) {
        if !(valid_a[i] && valid_b[i]) {
            continue;
        }
        let a = map_a[i] as f64;
        let b = map_b[i] as f64;
        if a.is_finite() && b.is_finite() {
            va.push(a);
            vb.push(b);
            deltas.push(a - b);
        }
    }

    let n = va.len();
    if n < 2 {
        // no pixel has gas on both sides: there is no score, and least of all a perfect one
        return (f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN, f64::NAN);
    }
    let nf = n as f64;
    let mean_a = va.iter().sum::<f64>() / nf;
    let mean_b = vb.iter().sum::<f64>() / nf;

    let mut var_a = 0.0;
    let mut var_b = 0.0;
    let mut cov_ab = 0.0;
    let mut mse = 0.0;
    let mut mae = 0.0;
    let mut min_v = f64::INFINITY;
    let mut max_v = f64::NEG_INFINITY;

    for i in 0..n {
        let da = va[i] - mean_a;
        let db = vb[i] - mean_b;
        var_a += da * da;
        var_b += db * db;
        cov_ab += da * db;
        let d = va[i] - vb[i];
        mse += d * d;
        mae += d.abs();
        min_v = min_v.min(va[i]).min(vb[i]);
        max_v = max_v.max(va[i]).max(vb[i]);
    }
    var_a /= nf;
    var_b /= nf;
    cov_ab /= nf;
    let rmse = (mse / nf).sqrt();
    mae /= nf;

    let pearson_r = if rmse <= 1.0e-12 {
        1.0
    } else if var_a > 1.0e-15 && var_b > 1.0e-15 {
        (cov_ab / (var_a.sqrt() * var_b.sqrt())).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    // Wang et al. (2004) SSIM
    let dyn_range = (max_v - min_v).max(1.0);
    let c1 = (0.01 * dyn_range).powi(2);
    let c2 = (0.03 * dyn_range).powi(2);
    let ssim = if rmse <= 1.0e-12 {
        1.0
    } else {
        let num = (2.0 * mean_a * mean_b + c1) * (2.0 * cov_ab + c2);
        let den = (mean_a * mean_a + mean_b * mean_b + c1) * (var_a + var_b + c2);
        if den.abs() > 1.0e-18 {
            (num / den).clamp(-1.0, 1.0)
        } else {
            1.0
        }
    };

    let median_delta = select_percentile_in_place(&mut deltas, 0.5);
    let (ks_d, ks_p) = two_sample_ks(&va, &vb);

    (pearson_r, ssim, rmse, mae, median_delta, ks_d, ks_p)
}

/// Exact 1D Wasserstein-1 (Earth Mover's Distance) between two discrete weighted distributions
/// over the same sorted bin centers `coords` (weights must be non-negative and sum to 1).
fn wasserstein_1d_grid(w_a: &[f64], w_b: &[f64], bin_width: f64) -> f64 {
    let mut cdf_diff = 0.0_f64;
    let mut w1 = 0.0_f64;
    for (&a, &b) in w_a.iter().zip(w_b.iter()) {
        cdf_diff += a - b;
        w1 += cdf_diff.abs() * bin_width;
    }
    w1
}

/// Exact 1D Wasserstein-1 distance between two arbitrary weighted 1D distributions `[(x, w)]`.
#[cfg(test)]
fn wasserstein_1d_weighted(a: &[(f64, f64)], b: &[(f64, f64)]) -> f64 {
    if a.is_empty() || b.is_empty() {
        return 0.0;
    }
    let mut events: Vec<(f64, f64)> = Vec::with_capacity(a.len() + b.len());
    for &(x, w) in a {
        if w > 0.0 {
            events.push((x, w));
        }
    }
    for &(x, w) in b {
        if w > 0.0 {
            events.push((x, -w));
        }
    }
    wasserstein_1d_from_events(&mut events)
}

/// Integrate exact 1D Wasserstein-1 from a pre-populated mutable `events` buffer (zero per-slice allocs).
#[inline]
fn wasserstein_1d_from_events(events: &mut [(f64, f64)]) -> f64 {
    if events.len() < 2 {
        return 0.0;
    }
    events.sort_by(|u, v| u.0.total_cmp(&v.0));

    let mut cdf_diff = 0.0_f64;
    let mut w1 = 0.0_f64;
    for i in 0..(events.len() - 1) {
        cdf_diff += events[i].1;
        let dx = events[i + 1].0 - events[i].0;
        if dx > 0.0 {
            w1 += cdf_diff.abs() * dx;
        }
    }
    w1
}

/// Build `n_bins × n_bins` mass-weighted `(log10 n_H, log10 T)` phase-space distributions
/// and compute exact 2D Sliced Wasserstein-1 (EMD) + marginal 1D `W_1(n_H)` and `W_1(T)`.
fn compute_phase_space_diff(
    snap_a: &GasSnapshot,
    snap_b: &GasSnapshot,
    n_bins: usize,
) -> (PhaseSpaceDiff, f64, f64, f64) {
    let n2 = n_bins * n_bins;
    let d_nh = (PHASE_LOG_NH_MAX - PHASE_LOG_NH_MIN) / (n_bins as f64);
    let d_t = (PHASE_LOG_T_MAX - PHASE_LOG_T_MIN) / (n_bins as f64);

    let inv_d_nh = 1.0 / d_nh;
    let inv_d_t = 1.0 / d_t;

    let build_hist = |snap: &GasSnapshot| -> Vec<f64> {
        let (mut h, total) = (0..snap.len())
            .into_par_iter()
            .with_min_len(4096)
            .fold(
                || (vec![0.0_f64; n2], 0.0_f64),
                |(mut local_h, mut local_total), i| {
                    let m = (snap.mass_msun[i] as f64).max(0.0);
                    if m <= 0.0 {
                        return (local_h, local_total);
                    }
                    let nh = (snap.nh_cm3[i] as f64).max(1.0e-12).log10();
                    let tt = (snap.temp_k[i] as f64).max(10.0).log10();
                    let bx = (((nh - PHASE_LOG_NH_MIN) * inv_d_nh).floor() as isize)
                        .clamp(0, n_bins as isize - 1) as usize;
                    let by = (((tt - PHASE_LOG_T_MIN) * inv_d_t).floor() as isize)
                        .clamp(0, n_bins as isize - 1) as usize;
                    local_h[by * n_bins + bx] += m;
                    local_total += m;
                    (local_h, local_total)
                },
            )
            .reduce(
                || (vec![0.0_f64; n2], 0.0_f64),
                |(mut a_h, a_t), (b_h, b_t)| {
                    for (dst, src) in a_h.iter_mut().zip(b_h.iter()) {
                        *dst += *src;
                    }
                    (a_h, a_t + b_t)
                },
            );
        if total > 0.0 {
            let inv_total = 1.0 / total;
            for v in &mut h {
                *v *= inv_total;
            }
        }
        h
    };

    let ha = build_hist(snap_a);
    let hb = build_hist(snap_b);

    // Marginal distributions along log10(n_H) and log10(T)
    let mut marg_nh_a = vec![0.0_f64; n_bins];
    let mut marg_nh_b = vec![0.0_f64; n_bins];
    let mut marg_t_a = vec![0.0_f64; n_bins];
    let mut marg_t_b = vec![0.0_f64; n_bins];
    for by in 0..n_bins {
        for bx in 0..n_bins {
            let idx = by * n_bins + bx;
            marg_nh_a[bx] += ha[idx];
            marg_nh_b[bx] += hb[idx];
            marg_t_a[by] += ha[idx];
            marg_t_b[by] += hb[idx];
        }
    }
    let w1_nh = wasserstein_1d_grid(&marg_nh_a, &marg_nh_b, d_nh);
    let w1_t = wasserstein_1d_grid(&marg_t_a, &marg_t_b, d_t);

    // 2D Sliced Wasserstein-1 (EMD) across 24 uniform directions on active support bins
    let mut pts_a: Vec<(f64, f64, f64)> = Vec::with_capacity(n2 / 2);
    let mut pts_b: Vec<(f64, f64, f64)> = Vec::with_capacity(n2 / 2);
    for by in 0..n_bins {
        let tc = PHASE_LOG_T_MIN + (by as f64 + 0.5) * d_t;
        let row = by * n_bins;
        for bx in 0..n_bins {
            let idx = row + bx;
            let nhc = PHASE_LOG_NH_MIN + (bx as f64 + 0.5) * d_nh;
            if ha[idx] > 1.0e-12 {
                pts_a.push((nhc, tc, ha[idx]));
            }
            if hb[idx] > 1.0e-12 {
                pts_b.push((nhc, tc, hb[idx]));
            }
        }
    }

    let n_slices = 24usize;
    let mut emd_sum = 0.0_f64;
    if !pts_a.is_empty() && !pts_b.is_empty() {
        let mut events: Vec<(f64, f64)> = Vec::with_capacity(pts_a.len() + pts_b.len());
        let d_theta = PI / (n_slices as f64);
        for k in 0..n_slices {
            let (st, ct) = ((k as f64) * d_theta).sin_cos();
            events.clear();
            for &(x, y, w) in &pts_a {
                events.push((x * ct + y * st, w));
            }
            for &(x, y, w) in &pts_b {
                events.push((x * ct + y * st, -w));
            }
            emd_sum += wasserstein_1d_from_events(&mut events);
        }
    }
    // Scale by pi/2 so 2D Euclidean shift of delta produces EMD ~= delta
    let emd_2d = (emd_sum / (n_slices as f64)) * (PI * 0.5);

    let mut phase_a = Vec::with_capacity(n2);
    let mut phase_b = Vec::with_capacity(n2);
    let mut phase_diff = Vec::with_capacity(n2);
    let mut phase_max = 0.0_f32;
    let mut diff_abs_max = 0.0_f32;
    for i in 0..n2 {
        let a = ha[i] as f32;
        let b = hb[i] as f32;
        let d = a - b;
        phase_max = phase_max.max(a).max(b);
        diff_abs_max = diff_abs_max.max(d.abs());
        phase_a.push(a);
        phase_b.push(b);
        phase_diff.push(d);
    }

    let diff_obj = PhaseSpaceDiff {
        n_bins,
        log_nh_min: PHASE_LOG_NH_MIN,
        log_nh_max: PHASE_LOG_NH_MAX,
        log_t_min: PHASE_LOG_T_MIN,
        log_t_max: PHASE_LOG_T_MAX,
        phase_a,
        phase_b,
        phase_diff,
        phase_max: phase_max.max(1.0e-6),
        phase_diff_abs_max: diff_abs_max.max(1.0e-6),
    };

    (diff_obj, emd_2d, w1_nh, w1_t)
}

/// Compute radial impact-parameter covering fraction comparison `f_c(b / R_200c)` for an ion
/// directly from its matched `N×N` column-density maps.
#[cfg(test)]
#[allow(clippy::too_many_arguments)]
fn compute_ion_covering_comparison(
    ion: &str,
    threshold_log_n: f64,
    col_a: &[f32],
    col_b: &[f32],
    grid_size: usize,
    scale_mode: CompareScaleMode,
    half_extent: f64,
    r200_a: f64,
    r200_b: f64,
) -> IonCoveringComparison {
    const N_ANNULI: usize = 10;
    let b_min = 0.05;
    let b_max = 1.05;
    let db = (b_max - b_min) / (N_ANNULI as f64);
    let inv_db = 1.0 / db;
    let pix_step = (2.0 * half_extent) / (grid_size as f64);
    let inv_r200_a = 1.0 / r200_a.max(1.0);
    let inv_r200_b = 1.0 / r200_b.max(1.0);
    let is_virial = matches!(scale_mode, CompareScaleMode::Virial);

    let mut det_a = [0usize; N_ANNULI];
    let mut tot_a = [0usize; N_ANNULI];
    let mut det_b = [0usize; N_ANNULI];
    let mut tot_b = [0usize; N_ANNULI];

    let mut inner_det_a = 0usize;
    let mut inner_tot_a = 0usize;
    let mut inner_det_b = 0usize;
    let mut inner_tot_b = 0usize;
    let mut vir_det_a = 0usize;
    let mut vir_tot_a = 0usize;
    let mut vir_det_b = 0usize;
    let mut vir_tot_b = 0usize;

    for py in 0..grid_size {
        let v = half_extent - (py as f64 + 0.5) * pix_step;
        let v2 = v * v;
        let row = py * grid_size;
        for px in 0..grid_size {
            let u = -half_extent + (px as f64 + 0.5) * pix_step;
            let b_units = (u * u + v2).sqrt();
            let b_norm_a = if is_virial { b_units } else { b_units * inv_r200_a };
            let b_norm_b = if is_virial { b_units } else { b_units * inv_r200_b };
            let idx = row + px;
            let hit_a = (col_a[idx] as f64) >= threshold_log_n;
            let hit_b = (col_b[idx] as f64) >= threshold_log_n;

            if b_norm_a >= b_min && b_norm_a < b_max {
                let bi = (((b_norm_a - b_min) * inv_db).floor() as usize).min(N_ANNULI - 1);
                tot_a[bi] += 1;
                if hit_a {
                    det_a[bi] += 1;
                }
            }
            if b_norm_b >= b_min && b_norm_b < b_max {
                let bi = (((b_norm_b - b_min) * inv_db).floor() as usize).min(N_ANNULI - 1);
                tot_b[bi] += 1;
                if hit_b {
                    det_b[bi] += 1;
                }
            }

            if (0.05..=0.50).contains(&b_norm_a) {
                inner_tot_a += 1;
                if hit_a {
                    inner_det_a += 1;
                }
            }
            if (0.05..=0.50).contains(&b_norm_b) {
                inner_tot_b += 1;
                if hit_b {
                    inner_det_b += 1;
                }
            }
            if (0.05..=1.00).contains(&b_norm_a) {
                vir_tot_a += 1;
                if hit_a {
                    vir_det_a += 1;
                }
            }
            if (0.05..=1.00).contains(&b_norm_b) {
                vir_tot_b += 1;
                if hit_b {
                    vir_det_b += 1;
                }
            }
        }
    }

    let mut bins = Vec::with_capacity(N_ANNULI);
    for i in 0..N_ANNULI {
        let b_mid = b_min + (i as f64 + 0.5) * db;
        let fc_a = if tot_a[i] > 0 {
            det_a[i] as f64 / tot_a[i] as f64
        } else {
            0.0
        };
        let fc_b = if tot_b[i] > 0 {
            det_b[i] as f64 / tot_b[i] as f64
        } else {
            0.0
        };
        let (a_lo, a_hi) = wilson_ci68(det_a[i], tot_a[i]);
        let (b_lo, b_hi) = wilson_ci68(det_b[i], tot_b[i]);
        bins.push(CoveringFractionBin {
            b_over_r200: b_mid,
            fc_a,
            fc_a_lo: a_lo,
            fc_a_hi: a_hi,
            fc_b,
            fc_b_lo: b_lo,
            fc_b_hi: b_hi,
            delta_fc: fc_a - fc_b,
            n_pix_a: tot_a[i],
            n_pix_b: tot_b[i],
        });
    }

    let fc_inner_a = if inner_tot_a > 0 {
        inner_det_a as f64 / inner_tot_a as f64
    } else {
        0.0
    };
    let fc_inner_b = if inner_tot_b > 0 {
        inner_det_b as f64 / inner_tot_b as f64
    } else {
        0.0
    };
    let fc_virial_a = if vir_tot_a > 0 {
        vir_det_a as f64 / vir_tot_a as f64
    } else {
        0.0
    };
    let fc_virial_b = if vir_tot_b > 0 {
        vir_det_b as f64 / vir_tot_b as f64
    } else {
        0.0
    };

    IonCoveringComparison {
        ion: ion.to_string(),
        threshold_log_n,
        fc_inner_a,
        fc_inner_b,
        delta_fc_inner: fc_inner_a - fc_inner_b,
        fc_virial_a,
        fc_virial_b,
        delta_fc_virial: fc_virial_a - fc_virial_b,
        bins,
    }
}

/// Fused single-pass covering fraction computation for all 4 CGM/ICM diagnostic ions
/// (`H I`, `Mg II`, `C IV`, `O VI`), computing impact-parameter geometry `sqrt(u^2 + v^2)`
/// and annulus indices once per pixel instead of 4x.
#[allow(clippy::too_many_arguments)]
fn compute_four_ion_covering_comparisons(
    proj_a: &ProjectedBundle,
    proj_b: &ProjectedBundle,
    grid_size: usize,
    scale_mode: CompareScaleMode,
    half_extent: f64,
    r200_a: f64,
    r200_b: f64,
) -> [IonCoveringComparison; 4] {
    const N_ANNULI: usize = 10;
    const ION_NAMES: [&str; 4] = ["HI", "MgII", "CIV", "OVI"];
    const THRESHOLDS: [f64; 4] = [
        COV_THRESH_HI,
        COV_THRESH_MGII,
        COV_THRESH_CIV,
        COV_THRESH_OVI,
    ];
    let cols_a: [&[f32]; 4] = [
        &proj_a.hi_col,
        &proj_a.mgii_col,
        &proj_a.civ_col,
        &proj_a.ovi_col,
    ];
    let cols_b: [&[f32]; 4] = [
        &proj_b.hi_col,
        &proj_b.mgii_col,
        &proj_b.civ_col,
        &proj_b.ovi_col,
    ];

    let b_min = 0.05;
    let b_max = 1.05;
    let db = (b_max - b_min) / (N_ANNULI as f64);
    let inv_db = 1.0 / db;
    let pix_step = (2.0 * half_extent) / (grid_size as f64);
    let inv_r200_a = 1.0 / r200_a.max(1.0);
    let inv_r200_b = 1.0 / r200_b.max(1.0);
    let is_virial = matches!(scale_mode, CompareScaleMode::Virial);

    let mut tot_a = [0usize; N_ANNULI];
    let mut tot_b = [0usize; N_ANNULI];
    let mut det_a = [[0usize; N_ANNULI]; 4];
    let mut det_b = [[0usize; N_ANNULI]; 4];

    let mut inner_tot_a = 0usize;
    let mut inner_tot_b = 0usize;
    let mut vir_tot_a = 0usize;
    let mut vir_tot_b = 0usize;
    let mut inner_det_a = [0usize; 4];
    let mut inner_det_b = [0usize; 4];
    let mut vir_det_a = [0usize; 4];
    let mut vir_det_b = [0usize; 4];

    for py in 0..grid_size {
        let v = half_extent - (py as f64 + 0.5) * pix_step;
        let v2 = v * v;
        let row = py * grid_size;
        for px in 0..grid_size {
            let u = -half_extent + (px as f64 + 0.5) * pix_step;
            let b_units = (u * u + v2).sqrt();
            let b_norm_a = if is_virial { b_units } else { b_units * inv_r200_a };
            let b_norm_b = if is_virial { b_units } else { b_units * inv_r200_b };
            let idx = row + px;

            let in_ann_a = b_norm_a >= b_min && b_norm_a < b_max;
            let in_ann_b = b_norm_b >= b_min && b_norm_b < b_max;
            let in_inner_a = (0.05..=0.50).contains(&b_norm_a);
            let in_inner_b = (0.05..=0.50).contains(&b_norm_b);
            let in_vir_a = (0.05..=1.00).contains(&b_norm_a);
            let in_vir_b = (0.05..=1.00).contains(&b_norm_b);

            if !(in_ann_a || in_ann_b || in_inner_a || in_inner_b || in_vir_a || in_vir_b) {
                continue;
            }

            let bi_a = if in_ann_a {
                let bi = (((b_norm_a - b_min) * inv_db).floor() as usize).min(N_ANNULI - 1);
                tot_a[bi] += 1;
                Some(bi)
            } else {
                None
            };
            let bi_b = if in_ann_b {
                let bi = (((b_norm_b - b_min) * inv_db).floor() as usize).min(N_ANNULI - 1);
                tot_b[bi] += 1;
                Some(bi)
            } else {
                None
            };
            if in_inner_a {
                inner_tot_a += 1;
            }
            if in_inner_b {
                inner_tot_b += 1;
            }
            if in_vir_a {
                vir_tot_a += 1;
            }
            if in_vir_b {
                vir_tot_b += 1;
            }

            for m in 0..4 {
                let thresh = THRESHOLDS[m];
                let hit_a = (cols_a[m][idx] as f64) >= thresh;
                let hit_b = (cols_b[m][idx] as f64) >= thresh;
                if hit_a {
                    if let Some(bi) = bi_a {
                        det_a[m][bi] += 1;
                    }
                    if in_inner_a {
                        inner_det_a[m] += 1;
                    }
                    if in_vir_a {
                        vir_det_a[m] += 1;
                    }
                }
                if hit_b {
                    if let Some(bi) = bi_b {
                        det_b[m][bi] += 1;
                    }
                    if in_inner_b {
                        inner_det_b[m] += 1;
                    }
                    if in_vir_b {
                        vir_det_b[m] += 1;
                    }
                }
            }
        }
    }

    std::array::from_fn(|m| {
        let mut bins = Vec::with_capacity(N_ANNULI);
        for i in 0..N_ANNULI {
            let b_mid = b_min + (i as f64 + 0.5) * db;
            let fc_a = if tot_a[i] > 0 {
                det_a[m][i] as f64 / tot_a[i] as f64
            } else {
                0.0
            };
            let fc_b = if tot_b[i] > 0 {
                det_b[m][i] as f64 / tot_b[i] as f64
            } else {
                0.0
            };
            let (a_lo, a_hi) = wilson_ci68(det_a[m][i], tot_a[i]);
            let (b_lo, b_hi) = wilson_ci68(det_b[m][i], tot_b[i]);
            bins.push(CoveringFractionBin {
                b_over_r200: b_mid,
                fc_a,
                fc_a_lo: a_lo,
                fc_a_hi: a_hi,
                fc_b,
                fc_b_lo: b_lo,
                fc_b_hi: b_hi,
                delta_fc: fc_a - fc_b,
                n_pix_a: tot_a[i],
                n_pix_b: tot_b[i],
            });
        }
        let fc_inner_a = if inner_tot_a > 0 {
            inner_det_a[m] as f64 / inner_tot_a as f64
        } else {
            0.0
        };
        let fc_inner_b = if inner_tot_b > 0 {
            inner_det_b[m] as f64 / inner_tot_b as f64
        } else {
            0.0
        };
        let fc_virial_a = if vir_tot_a > 0 {
            vir_det_a[m] as f64 / vir_tot_a as f64
        } else {
            0.0
        };
        let fc_virial_b = if vir_tot_b > 0 {
            vir_det_b[m] as f64 / vir_tot_b as f64
        } else {
            0.0
        };
        IonCoveringComparison {
            ion: ION_NAMES[m].to_string(),
            threshold_log_n: THRESHOLDS[m],
            fc_inner_a,
            fc_inner_b,
            delta_fc_inner: fc_inner_a - fc_inner_b,
            fc_virial_a,
            fc_virial_b,
            delta_fc_virial: fc_virial_a - fc_virial_b,
            bins,
        }
    })
}

/// Compute CGM halo gas mass (`0.1 < r/R_200c < 1.0`), central entropy `K_0`, and
/// Cold/Warm/Hot phase mass fractions directly from 3D gas cells.
fn compute_cgm_budget(snap: &GasSnapshot, r200c_kpc: f64) -> (f64, f64, f64, f64, f64) {
    let c = snap.effective_center_kpc();
    let r200 = r200c_kpc.max(1.0);
    let r200_sq = r200 * r200;
    let r_cgm_min_sq = 0.01 * r200_sq; // (0.10 * r200)^2
    let r_k0_max_sq = 0.0036 * r200_sq; // (0.06 * r200)^2
    let mut m_cgm = 0.0_f64;
    let mut m_cool = 0.0_f64;
    let mut m_warm = 0.0_f64;
    let mut m_hot = 0.0_f64;
    let mut k0_samples: Vec<f64> = Vec::new();

    for i in 0..snap.len() {
        let dx = snap.x_kpc[i] as f64 - c[0];
        let dy = snap.y_kpc[i] as f64 - c[1];
        let dz = snap.z_kpc[i] as f64 - c[2];
        let r2 = dx * dx + dy * dy + dz * dz;

        if r2 >= r_cgm_min_sq && r2 <= r200_sq {
            let m = (snap.mass_msun[i] as f64).max(0.0);
            let temp = (snap.temp_k[i] as f64).max(10.0);
            m_cgm += m;
            if temp < 31_622.78 {
                m_cool += m;
            } else if temp < 316_227.77 {
                m_warm += m;
            } else {
                m_hot += m;
            }
        } else if r2 <= r_k0_max_sq {
            let temp = (snap.temp_k[i] as f64).max(10.0);
            if temp >= 3.0e4 {
                let nh = (snap.nh_cm3[i] as f64).max(1.0e-12);
                let ne = (nh * NE_OVER_NH_IONIZED).max(1.0e-12);
                k0_samples.push(K_B_KEV * temp * (ne * ne).cbrt().recip());
            }
        }
    }

    let inv_m_cgm = if m_cgm > 0.0 { 1.0 / m_cgm } else { 0.0 };
    let f_cool = m_cool * inv_m_cgm;
    let f_warm = m_warm * inv_m_cgm;
    let f_hot = m_hot * inv_m_cgm;
    let k0 = if k0_samples.is_empty() {
        15.0
    } else {
        select_percentile_in_place(&mut k0_samples, 0.5)
    };
    (m_cgm, k0, f_cool, f_warm, f_hot)
}

fn safe_log10(v: f64, floor: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v.log10().max(floor)
    } else {
        // a shell without gas has no value
        f64::NAN
    }
}

/// Core entry point: run full synchronized multi-simulation comparison on two `GasSnapshot`s.
pub fn compare_two_snapshots(
    snap_a: &GasSnapshot,
    meta_a: ResolvedSimMeta,
    snap_b: &GasSnapshot,
    meta_b: ResolvedSimMeta,
    req: &MultiSimCompareRequest,
) -> MultiSimCompareResult {
    let t0 = Instant::now();
    let field = CompareField::from_str_lossy(&req.field);
    let grid_size = req.grid_size.clamp(MIN_COMPARE_GRID, MAX_COMPARE_GRID);
    let n_radial_bins = req.n_radial_bins.clamp(8, 32);
    let phase_bins = req.phase_bins.clamp(24, 64);

    let (def_yaw, def_pitch) = req.view.default_angles_deg();
    let yaw_deg = req.yaw_deg.unwrap_or(def_yaw);
    let pitch_deg = req.pitch_deg.unwrap_or(def_pitch);
    let basis = camera_basis_from_angles(yaw_deg, pitch_deg);

    let half_extent = match req.scale_mode {
        CompareScaleMode::Virial => req.half_extent_r200.clamp(0.25, 2.5),
        CompareScaleMode::Physical => req
            .half_extent_kpc
            .filter(|v| v.is_finite() && *v > 1.0)
            .unwrap_or_else(|| {
                req.half_extent_r200.clamp(0.25, 2.5) * 0.5 * (meta_a.r200c_kpc + meta_b.r200c_kpc)
            }),
    };

    // Project Sim A and Sim B in parallel onto the identical matched grid
    let (proj_a, proj_b) = rayon::join(
        || {
            project_snapshot_matched(
                snap_a,
                meta_a.r200c_kpc,
                field,
                req.scale_mode,
                half_extent,
                grid_size,
                basis,
            )
        },
        || {
            project_snapshot_matched(
                snap_b,
                meta_b.r200c_kpc,
                field,
                req.scale_mode,
                half_extent,
                grid_size,
                basis,
            )
        },
    );

    let n_pix = grid_size * grid_size;
    let mut residual_map = Vec::with_capacity(n_pix);
    let mut frac_residual_map = Vec::with_capacity(n_pix);
    let mut valid_a_vals = Vec::with_capacity(n_pix);
    let mut valid_b_vals = Vec::with_capacity(n_pix);
    let mut abs_deltas = Vec::with_capacity(n_pix);

    for i in 0..n_pix {
        let a = proj_a.field_map[i];
        let b = proj_b.field_map[i];
        let d = a - b;
        residual_map.push(d);

        // Fractional linear residual (10^a - 10^b) / 10^b = 10^(a - b) - 1, clamped to [-5, 5]
        let frac = if d.abs() < 1.0e-7 {
            0.0_f32
        } else {
            (((d as f64).clamp(-6.0, 6.0) * LN_10).exp() - 1.0).clamp(-5.0, 5.0) as f32
        };
        frac_residual_map.push(frac);

        if proj_a.valid_mask[i] {
            valid_a_vals.push(a as f64);
        }
        if proj_b.valid_mask[i] {
            valid_b_vals.push(b as f64);
        }
        if proj_a.valid_mask[i] && proj_b.valid_mask[i] {
            abs_deltas.push((d as f64).abs());
        }
    }

    let (a_min_f64, a_max_f64) = select_two_percentiles_in_place(&mut valid_a_vals, 0.02, 0.99);
    let (b_min_f64, b_max_f64) = select_two_percentiles_in_place(&mut valid_b_vals, 0.02, 0.99);
    let a_min = a_min_f64 as f32;
    let a_max = a_max_f64 as f32;
    let b_min = b_min_f64 as f32;
    let b_max = b_max_f64 as f32;
    let mut shared_min = a_min.min(b_min);
    let mut shared_max = a_max.max(b_max);
    if (shared_max - shared_min).abs() < 0.2 {
        shared_min -= 0.5;
        shared_max += 0.5;
    }
    let residual_abs_max =
        (select_percentile_in_place(&mut abs_deltas, 0.985) as f32).clamp(0.25, 4.0);

    let (pearson_r, ssim, rmse_dex, mae_dex, median_delta_dex, ks_stat_field, ks_p_field) =
        compute_spatial_metrics(
            &proj_a.field_map,
            &proj_b.field_map,
            &proj_a.valid_mask,
            &proj_b.valid_mask,
        );

    // Phase-space difference heatmap & 2D Wasserstein-1 (EMD)
    let (phase_diff, emd_phase_w1, w1_log_nh, w1_log_t) =
        compute_phase_space_diff(snap_a, snap_b, phase_bins);

    // Matched 3D radial profiles in identical r/R_200c (or physical kpc) shells
    let (r_min_a, r_max_a, r_min_b, r_max_b) = match req.scale_mode {
        CompareScaleMode::Virial => (
            0.03 * meta_a.r200c_kpc,
            1.25 * meta_a.r200c_kpc,
            0.03 * meta_b.r200c_kpc,
            1.25 * meta_b.r200c_kpc,
        ),
        CompareScaleMode::Physical => {
            let r_hi = half_extent.max(20.0);
            let r_lo = (0.03 * r_hi).max(0.5);
            (r_lo, r_hi, r_lo, r_hi)
        }
    };

    let prof_req_a = RadialProfileRequest {
        n_bins: n_radial_bins,
        r_min_kpc: Some(r_min_a),
        r_max_kpc: Some(r_max_a),
        sector: RadialProfileSector::AllSky,
        r200c_kpc: Some(meta_a.r200c_kpc),
        r500c_kpc: Some(0.65 * meta_a.r200c_kpc),
        m200c_msun: Some(meta_a.m200c_msun),
        mstar_msun: Some(meta_a.mstar_msun),
    };
    let prof_req_b = RadialProfileRequest {
        n_bins: n_radial_bins,
        r_min_kpc: Some(r_min_b),
        r_max_kpc: Some(r_max_b),
        sector: RadialProfileSector::AllSky,
        r200c_kpc: Some(meta_b.r200c_kpc),
        r500c_kpc: Some(0.65 * meta_b.r200c_kpc),
        m200c_msun: Some(meta_b.m200c_msun),
        mstar_msun: Some(meta_b.mstar_msun),
    };

    let (prof_a, prof_b) = rayon::join(
        || compute_radial_profiles(snap_a, &prof_req_a),
        || compute_radial_profiles(snap_b, &prof_req_b),
    );

    let mut radial_profiles = Vec::with_capacity(n_radial_bins);
    let mut nh_rad_a = Vec::with_capacity(n_radial_bins);
    let mut nh_rad_b = Vec::with_capacity(n_radial_bins);
    let mut t_rad_a = Vec::with_capacity(n_radial_bins);
    let mut t_rad_b = Vec::with_capacity(n_radial_bins);

    for (ba, bb) in prof_a.bins.iter().zip(prof_b.bins.iter()) {
        let log_ne_a = safe_log10(ba.ne_cm3, -7.5);
        let log_ne_b = safe_log10(bb.ne_cm3, -7.5);
        let log_t_a = safe_log10(ba.t_mw_k, 3.5);
        let log_t_b = safe_log10(bb.t_mw_k, 3.5);
        let log_k_a = safe_log10(ba.entropy_kev_cm2, -4.0);
        let log_k_b = safe_log10(bb.entropy_kev_cm2, -4.0);
        let log_z_a = safe_log10(ba.z_mw_zsun, -3.5);
        let log_z_b = safe_log10(bb.z_mw_zsun, -3.5);
        let log_pth_a = safe_log10(ba.pth_erg_cm3 / 1.380_649e-16, -2.0);
        let log_pth_b = safe_log10(bb.pth_erg_cm3 / 1.380_649e-16, -2.0);

        nh_rad_a.push(log_ne_a);
        nh_rad_b.push(log_ne_b);
        t_rad_a.push(log_t_a);
        t_rad_b.push(log_t_b);

        radial_profiles.push(MatchedRadialBin {
            r_over_r200: 0.5 * (ba.r_over_r200 + bb.r_over_r200),
            r_kpc_a: ba.r_mid_kpc,
            r_kpc_b: bb.r_mid_kpc,
            log_ne_a,
            log_ne_b,
            log_ne_a_p16: safe_log10(ba.ne_p16, -7.5),
            log_ne_a_p84: safe_log10(ba.ne_p84, -7.5),
            log_ne_b_p16: safe_log10(bb.ne_p16, -7.5),
            log_ne_b_p84: safe_log10(bb.ne_p84, -7.5),
            delta_log_ne: log_ne_a - log_ne_b,
            log_t_a,
            log_t_b,
            delta_log_t: log_t_a - log_t_b,
            log_k_a,
            log_k_b,
            log_k_a_p16: safe_log10(ba.entropy_p16, -4.0),
            log_k_a_p84: safe_log10(ba.entropy_p84, -4.0),
            log_k_b_p16: safe_log10(bb.entropy_p16, -4.0),
            log_k_b_p84: safe_log10(bb.entropy_p84, -4.0),
            delta_log_k: log_k_a - log_k_b,
            log_z_a,
            log_z_b,
            delta_log_z: log_z_a - log_z_b,
            log_pth_a,
            log_pth_b,
            delta_log_pth: log_pth_a - log_pth_b,
            tcool_over_tff_a: ba.tcool_over_tff,
            tcool_over_tff_b: bb.tcool_over_tff,
        });
    }

    let (ks_stat_nh, ks_p_nh) = two_sample_ks(&nh_rad_a, &nh_rad_b);
    let (ks_stat_temp, ks_p_temp) = two_sample_ks(&t_rad_a, &t_rad_b);

    // Covering fraction comparisons for H I, Mg II, C IV, O VI in a single fused geometry pass
    let [cov_hi, cov_mgii, cov_civ, cov_ovi] = compute_four_ion_covering_comparisons(
        &proj_a,
        &proj_b,
        grid_size,
        req.scale_mode,
        half_extent,
        meta_a.r200c_kpc,
        meta_b.r200c_kpc,
    );

    let (m_cgm_a, k0_a, f_cool_a, f_warm_a, f_hot_a) = compute_cgm_budget(snap_a, meta_a.r200c_kpc);
    let (m_cgm_b, k0_b, f_cool_b, f_warm_b, f_hot_b) = compute_cgm_budget(snap_b, meta_b.r200c_kpc);
    let delta_log_m_cgm_dex = if m_cgm_a > 0.0 && m_cgm_b > 0.0 {
        (m_cgm_a / m_cgm_b).log10()
    } else {
        0.0
    };

    let scorecard = MultiSimScorecard {
        pearson_r,
        ssim,
        rmse_dex,
        mae_dex,
        median_delta_dex,
        emd_phase_w1,
        w1_log_nh,
        w1_log_t,
        ks_stat_field,
        ks_p_field,
        ks_stat_nh,
        ks_p_nh,
        ks_stat_temp,
        ks_p_temp,
        delta_fc_ovi: cov_ovi.delta_fc_inner,
        delta_fc_hi: cov_hi.delta_fc_inner,
        delta_fc_mgii: cov_mgii.delta_fc_inner,
        delta_fc_civ: cov_civ.delta_fc_inner,
        m_cgm_a_msun: m_cgm_a,
        m_cgm_b_msun: m_cgm_b,
        delta_log_m_cgm_dex,
        k0_a_kev_cm2: k0_a,
        k0_b_kev_cm2: k0_b,
        f_cool_a,
        f_cool_b,
        f_warm_a,
        f_warm_b,
        f_hot_a,
        f_hot_b,
    };

    let covering_fractions = vec![cov_hi, cov_mgii, cov_civ, cov_ovi];
    let csv_summary = build_compare_csv(&meta_a, &meta_b, &scorecard, &radial_profiles, &covering_fractions);
    let apj_latex = build_compare_latex(&meta_a, &meta_b, field, req.scale_mode, &scorecard, &covering_fractions);
    let provenance = format!(
        "Matched {grid_size}x{grid_size} projection ({}, {}, {}); CLOUDY {cloudy} ion columns; Wang+04 SSIM; 2D Sliced Wasserstein-1 EMD; A: {} ({}), B: {} ({}).",
        req.scale_mode.axis_unit(),
        req.view.as_str(),
        field.as_str(),
        meta_a.id,
        meta_a.physics_summary,
        meta_b.id,
        meta_b.physics_summary,
        cloudy = crate::ionization::IonizationModel::default().info().cloudy_version
    );

    MultiSimCompareResult {
        sim_a: meta_a,
        sim_b: meta_b,
        field: field.as_str().to_string(),
        field_label: field.label().to_string(),
        field_unit: field.unit().to_string(),
        scale_mode: req.scale_mode.as_str().to_string(),
        axis_unit: req.scale_mode.axis_unit().to_string(),
        view: req.view.as_str().to_string(),
        yaw_deg,
        pitch_deg,
        grid_size,
        half_extent,
        shared_min,
        shared_max,
        a_min,
        a_max,
        b_min,
        b_max,
        residual_abs_max,
        map_a: proj_a.field_map,
        map_b: proj_b.field_map,
        residual_map,
        frac_residual_map,
        scorecard,
        radial_profiles,
        covering_fractions,
        phase_diff,
        provenance,
        csv_summary,
        apj_latex,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

fn build_compare_csv(
    a: &ResolvedSimMeta,
    b: &ResolvedSimMeta,
    sc: &MultiSimScorecard,
    radial: &[MatchedRadialBin],
    cov: &[IonCoveringComparison],
) -> String {
    let mut out = String::with_capacity(2048);
    let _ = writeln!(
        out,
        "# Multi-Simulation Comparison: {} ({}) vs {} ({})",
        a.name, a.suite, b.name, b.suite
    );
    let _ = writeln!(out, "# A: {}, {}\n# B: {}, {}", a.id, a.physics_summary, b.id, b.physics_summary);
    let _ = writeln!(
        out,
        "# Pearson_r={:.4}, SSIM={:.4}, RMSE_dex={:.4}, EMD_W1={:.4}, KS_D={:.4}, KS_p={:.4e}, dlogM_CGM={:+.4}",
        sc.pearson_r, sc.ssim, sc.rmse_dex, sc.emd_phase_w1, sc.ks_stat_field, sc.ks_p_field, sc.delta_log_m_cgm_dex
    );
    out.push_str("r_over_r200,log_ne_A,log_ne_B,delta_log_ne,log_T_A,log_T_B,delta_log_T,log_K_A,log_K_B,delta_log_K,log_Z_A,log_Z_B,delta_log_Z\n");
    for r in radial {
        let _ = writeln!(
            out,
            "{:.4},{:.4},{:.4},{:+.4},{:.4},{:.4},{:+.4},{:.4},{:.4},{:+.4},{:.4},{:.4},{:+.4}",
            r.r_over_r200,
            r.log_ne_a,
            r.log_ne_b,
            r.delta_log_ne,
            r.log_t_a,
            r.log_t_b,
            r.delta_log_t,
            r.log_k_a,
            r.log_k_b,
            r.delta_log_k,
            r.log_z_a,
            r.log_z_b,
            r.delta_log_z
        );
    }
    out.push_str("\n# Ion Covering Fractions (b < 0.5 R_200c and b < 1.0 R_200c)\n");
    out.push_str("ion,threshold_logN,fc_05_A,fc_05_B,delta_fc_05,fc_10_A,fc_10_B,delta_fc_10\n");
    for c in cov {
        let _ = writeln!(
            out,
            "{},{:.2},{:.4},{:.4},{:+.4},{:.4},{:.4},{:+.4}",
            c.ion,
            c.threshold_log_n,
            c.fc_inner_a,
            c.fc_inner_b,
            c.delta_fc_inner,
            c.fc_virial_a,
            c.fc_virial_b,
            c.delta_fc_virial
        );
    }
    out
}

use crate::text_util::escape_latex;

fn build_compare_latex(
    a: &ResolvedSimMeta,
    b: &ResolvedSimMeta,
    field: CompareField,
    scale_mode: CompareScaleMode,
    sc: &MultiSimScorecard,
    cov: &[IonCoveringComparison],
) -> String {
    let mut out = String::with_capacity(1400);
    out.push_str("\\begin{deluxetable}{lccc}\n");
    let _ = writeln!(
        out,
        "\\tablecaption{{Multi-Simulation Discrepancy Scorecard: {} vs.\\ {} ({}, {})}}",
        escape_latex(&a.name),
        escape_latex(&b.name),
        escape_latex(field.as_str()),
        escape_latex(scale_mode.axis_unit())
    );
    out.push_str("\\tablehead{\\colhead{Diagnostic} & \\colhead{Sim A} & \\colhead{Sim B} & \\colhead{$\\Delta (A - B)$ / Metric}}\n");
    out.push_str("\\startdata\n");
    let _ = writeln!(
        out,
        "Spatial Correlation ($r$ / SSIM) & \\multicolumn{{2}}{{c}}{{Matched Grid}} & $r = {:.3}$, $\\mathrm{{SSIM}} = {:.3}$ \\\\",
        sc.pearson_r, sc.ssim
    );
    let _ = writeln!(
        out,
        "Field Discrepancy (RMSE / Median $\\Delta$) & \\multicolumn{{2}}{{c}}{{{}}} & ${:.3}$ dex / ${:+.3}$ dex \\\\",
        escape_latex(field.as_str()), sc.rmse_dex, sc.median_delta_dex
    );
    let _ = writeln!(
        out,
        "$n_{{\\rm H}}\\text{{--}}T$ Phase-Space $W_1$ (EMD) & \\multicolumn{{2}}{{c}}{{2D Optimal Transport}} & ${:.3}$ dex \\\\",
        sc.emd_phase_w1
    );
    let _ = writeln!(
        out,
        "2-Sample KS ($D_{{\\rm KS}}$, $p_{{\\rm KS}}$) & \\multicolumn{{2}}{{c}}{{Matched Field}} & $D = {:.3}$ ($p = {:.2e}$) \\\\",
        sc.ks_stat_field, sc.ks_p_field
    );
    let _ = writeln!(
        out,
        "$\\log_{{10}}(M_{{\\rm CGM}} / M_\\odot)$ & ${:.2}$ & ${:.2}$ & ${:+.2}$ dex \\\\",
        safe_log10(sc.m_cgm_a_msun, 0.0),
        safe_log10(sc.m_cgm_b_msun, 0.0),
        sc.delta_log_m_cgm_dex
    );
    for c in cov {
        let _ = writeln!(
            out,
            "$f_c(\\mathrm{{{}}};\\, <0.5\\,R_{{200c}})$ & ${:.2}$ & ${:.2}$ & ${:+.2}$ \\\\",
            escape_latex(&c.ion),
            c.fc_inner_a,
            c.fc_inner_b,
            c.delta_fc_inner
        );
    }
    out.push_str("\\enddata\n");
    out.push_str("\\end{deluxetable}\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn columns_use_the_solar_mass_of_the_readers() {
        assert!((H_ATOMS_PER_MSUN / 9.034_866_168_681_15e56 - 1.0).abs() < 1e-12);
    }

    #[test]
    fn identical_objects_produce_exact_zero_discrepancy() {
        let spec_a = SimTargetSpec::preset_tng50_488530();
        let spec_b = SimTargetSpec::preset_tng50_488530();
        let (snap_a, meta_a) = synthesize_suite_snapshot(&spec_a);
        let (snap_b, meta_b) = synthesize_suite_snapshot(&spec_b);

        let req = MultiSimCompareRequest {
            sim_a: spec_a,
            sim_b: spec_b,
            field: "nH".to_string(),
            scale_mode: CompareScaleMode::Virial,
            view: CompareView::FaceOn,
            grid_size: 64,
            ..Default::default()
        };

        let res = compare_two_snapshots(&snap_a, meta_a, &snap_b, meta_b, &req);
        assert_eq!(res.grid_size, 64);
        assert_eq!(res.map_a.len(), 64 * 64);
        assert_eq!(res.residual_map.len(), 64 * 64);
        // NaN: no gas in that pixel on either side
        assert!(res.residual_map.iter().all(|&d| d.is_nan() || d.abs() < 1.0e-6));
        assert!((res.scorecard.pearson_r - 1.0).abs() < 1.0e-9);
        assert!((res.scorecard.ssim - 1.0).abs() < 1.0e-9);
        assert!(res.scorecard.rmse_dex < 1.0e-9);
        assert!(res.scorecard.emd_phase_w1 < 1.0e-9);
        assert!(res.scorecard.ks_stat_field < 1.0e-9);
        assert!((res.scorecard.ks_p_field - 1.0).abs() < 1.0e-9);
        assert!(res.scorecard.delta_fc_ovi.abs() < 1.0e-9);
        assert!(res.scorecard.delta_log_m_cgm_dex.abs() < 1.0e-9);
        assert!(res.phase_diff.phase_diff.iter().all(|&d| d.abs() < 1.0e-7));
    }

    /// A pixel no cell reaches has no value: it is null in the answer and counts in no score.
    #[test]
    fn pixels_without_gas_are_empty_not_floor_values() {
        let spec = SimTargetSpec::preset_tng50_488530();
        let (full, meta) = synthesize_suite_snapshot(&spec);
        let mut half = full.clone();
        for x in &mut half.x_kpc {
            *x = -x.abs() - 40.0;
        }
        let req = MultiSimCompareRequest { grid_size: 64, ..Default::default() };
        let res = compare_two_snapshots(&full, meta.clone(), &half, meta, &req);
        let empty: Vec<usize> = (0..64 * 64).filter(|&i| res.map_b[i].is_nan()).collect();
        assert!(!empty.is_empty());
        assert!(empty.iter().all(|&i| res.residual_map[i].is_nan() && res.frac_residual_map[i].is_nan()));
        assert!(res.scorecard.rmse_dex.is_finite() && res.shared_min.is_finite() && res.residual_abs_max.is_finite());
        assert!(serde_json::to_value(&res).unwrap()["map_b"][empty[0]].is_null());
    }

    /// Two footprints that share no pixel have no similarity: not 1, not 0. A shell without gas has no temperature.
    #[test]
    fn no_shared_gas_means_no_score_and_no_profile_value() {
        let (full, meta) = synthesize_suite_snapshot(&SimTargetSpec::preset_tng50_488530());
        let side = |sign: f32| {
            let mut s = full.clone();
            for x in &mut s.x_kpc {
                *x = sign * (120.0 + x.abs() * 0.5);
            }
            s
        };
        let req = MultiSimCompareRequest { grid_size: 64, ..Default::default() };
        let res = compare_two_snapshots(&side(-1.0), meta.clone(), &side(1.0), meta, &req);
        let sc = &res.scorecard;
        for v in [sc.pearson_r, sc.ssim, sc.rmse_dex, sc.mae_dex, sc.median_delta_dex, sc.ks_stat_field, sc.ks_p_field] {
            assert!(v.is_nan(), "{v}");
        }
        let inner = &res.radial_profiles[0];
        assert!(inner.log_ne_a.is_nan() && inner.log_t_b.is_nan() && inner.delta_log_k.is_nan());
        assert!(!res.csv_summary.contains("Pearson_r=1"), "{}", res.csv_summary);

        // cold dense gas lies below 0.1 keV cm2: its entropy is reported, not cut there
        let (mut cold, meta) = synthesize_suite_snapshot(&SimTargetSpec::preset_tng50_488530());
        cold.temp_k.fill(1.0e4);
        let res = compare_two_snapshots(&cold, meta.clone(), &full, meta, &req);
        assert!(res.radial_profiles[0].log_k_a < -1.0, "{}", res.radial_profiles[0].log_k_a);
    }

    #[test]
    fn distinct_suites_produce_physical_finite_discrepancies_in_both_scale_modes() {
        let spec_a = SimTargetSpec::preset_tng50_488530();
        let spec_b = SimTargetSpec::preset_fire2_m12i();
        let (snap_a, meta_a) = synthesize_suite_snapshot(&spec_a);
        let (snap_b, meta_b) = synthesize_suite_snapshot(&spec_b);

        for mode in [CompareScaleMode::Virial, CompareScaleMode::Physical] {
            let req = MultiSimCompareRequest {
                sim_a: spec_a.clone(),
                sim_b: spec_b.clone(),
                field: "OVI".to_string(),
                scale_mode: mode,
                view: CompareView::EdgeOn,
                grid_size: 64,
                ..Default::default()
            };
            let res = compare_two_snapshots(&snap_a, meta_a.clone(), &snap_b, meta_b.clone(), &req);
            assert!(res.scorecard.rmse_dex > 0.05 && res.scorecard.rmse_dex.is_finite());
            assert!(res.scorecard.emd_phase_w1 > 0.02 && res.scorecard.emd_phase_w1.is_finite());
            assert!(res.scorecard.ks_stat_field > 0.01 && res.scorecard.ks_stat_field <= 1.0);
            assert!(res.scorecard.pearson_r.is_finite() && res.scorecard.pearson_r >= -1.0 && res.scorecard.pearson_r <= 1.0);
            assert_eq!(res.covering_fractions.len(), 4);
            assert_eq!(res.radial_profiles.len(), 20);
            // FIRE-2 should have higher cool gas mass fraction than TNG50-1
            assert!(res.scorecard.f_cool_b > res.scorecard.f_cool_a);
        }
    }

    #[test]
    fn cool_core_vs_non_cool_core_cluster_shows_expected_entropy_and_density_contrast() {
        let cc = SimTargetSpec::preset_cluster_cc();
        let ncc = SimTargetSpec::preset_cluster_ncc();
        let (snap_a, meta_a) = synthesize_suite_snapshot(&cc);
        let (snap_b, meta_b) = synthesize_suite_snapshot(&ncc);
        let req = MultiSimCompareRequest {
            sim_a: cc,
            sim_b: ncc,
            field: "K".to_string(),
            scale_mode: CompareScaleMode::Virial,
            view: CompareView::FaceOn,
            grid_size: 64,
            ..Default::default()
        };
        let res = compare_two_snapshots(&snap_a, meta_a, &snap_b, meta_b, &req);
        // Cool-core cluster has much lower central entropy K_0 than Non-Cool-Core cluster
        assert!(res.scorecard.k0_a_kev_cm2 < res.scorecard.k0_b_kev_cm2);
        assert!(res.radial_profiles[0].log_ne_a > res.radial_profiles[0].log_ne_b);
        assert!(res.apj_latex.contains("\\begin{deluxetable}"));
        assert!(res.csv_summary.contains("r_over_r200"));
    }

    #[test]
    fn multisim_compare_separable_gaussian_and_parallel_phase_hist_parity() {
        // 1. Separable 2D Gaussian splatting vs naive non-separable 2-pass exp() (<= 1e-12 rel err)
        let grid_size = 32usize;
        let h_pix = 4.3_f64;
        let reach = (h_pix * 2.1).ceil() as isize;
        let fx = 14.37_f64;
        let fy = 17.82_f64;
        let ix0 = fx.round() as isize;
        let iy0 = fy.round() as isize;
        let y_min = (iy0 - reach).max(0) as usize;
        let y_max = (iy0 + reach).min(grid_size as isize - 1) as usize;
        let x_min = (ix0 - reach).max(0) as usize;
        let x_max = (ix0 + reach).min(grid_size as isize - 1) as usize;
        let inv_2s2 = 1.0 / (2.0 * h_pix * h_pix);
        let r2_max = 4.41 * h_pix * h_pix;

        // Naive reference
        let mut ref_w_sum = 0.0_f64;
        for py in y_min..=y_max {
            let dy_p = (py as f64) - fy;
            for px in x_min..=x_max {
                let dx_p = (px as f64) - fx;
                let r2 = dx_p * dx_p + dy_p * dy_p;
                if r2 <= r2_max {
                    ref_w_sum += (-r2 * inv_2s2).exp();
                }
            }
        }
        let mut ref_grid = vec![0.0_f64; grid_size * grid_size];
        for py in y_min..=y_max {
            let dy_p = (py as f64) - fy;
            for px in x_min..=x_max {
                let dx_p = (px as f64) - fx;
                let r2 = dx_p * dx_p + dy_p * dy_p;
                if r2 <= r2_max {
                    ref_grid[py * grid_size + px] = (-r2 * inv_2s2).exp() / ref_w_sum;
                }
            }
        }

        // Separable fast path
        let x_len = x_max - x_min + 1;
        let mut wx_buf = [0.0_f64; 33];
        let mut dx2_buf = [0.0_f64; 33];
        for k in 0..x_len {
            let dx_p = ((x_min + k) as f64) - fx;
            let dx2 = dx_p * dx_p;
            dx2_buf[k] = dx2;
            wx_buf[k] = (-dx2 * inv_2s2).exp();
        }
        let mut fast_w_sum = 0.0_f64;
        let mut stencil = Vec::new();
        for py in y_min..=y_max {
            let dy_p = (py as f64) - fy;
            let dy2 = dy_p * dy_p;
            if dy2 > r2_max {
                continue;
            }
            let wy = (-dy2 * inv_2s2).exp();
            let row = py * grid_size;
            for k in 0..x_len {
                if dx2_buf[k] + dy2 <= r2_max {
                    let w = wx_buf[k] * wy;
                    fast_w_sum += w;
                    stencil.push((row + x_min + k, w));
                }
            }
        }
        let mut fast_grid = vec![0.0_f64; grid_size * grid_size];
        for &(idx, w_raw) in &stencil {
            fast_grid[idx] = w_raw / fast_w_sum;
        }
        for idx in 0..(grid_size * grid_size) {
            let err = (fast_grid[idx] - ref_grid[idx]).abs();
            assert!(
                err <= 1.0e-12 * ref_grid[idx].abs().max(1.0e-15),
                "separable Gaussian pixel {idx}: err={err:.3e}"
            );
        }

        // 2. cbrt().recip() parity vs powf(-2/3)
        for &ne in &[1.0e-12_f64, 1.0e-6, 1.0e-3, 0.15, 12.5, 1.0e4] {
            let ref_val = ne.powf(-2.0 / 3.0);
            let fast_val = (ne * ne).cbrt().recip();
            let rel_err = (fast_val - ref_val).abs() / ref_val;
            assert!(rel_err <= 1.0e-12, "ne={ne}: rel_err={rel_err:.3e}");
        }

        // 3. Parallel compute_phase_space_diff vs sequential reference histogram
        let (snap_a, _) = synthesize_suite_snapshot(&SimTargetSpec::preset_eagle_mw());
        let (snap_b, _) = synthesize_suite_snapshot(&SimTargetSpec::preset_fire2_m12i());
        let n_bins = 24usize;
        let (diff_par, w1_par, w1_nh_par, w1_t_par) =
            compute_phase_space_diff(&snap_a, &snap_b, n_bins);

        let d_nh = (PHASE_LOG_NH_MAX - PHASE_LOG_NH_MIN) / (n_bins as f64);
        let d_t = (PHASE_LOG_T_MAX - PHASE_LOG_T_MIN) / (n_bins as f64);
        let seq_hist = |snap: &GasSnapshot| -> Vec<f64> {
            let mut h = vec![0.0_f64; n_bins * n_bins];
            let mut total = 0.0_f64;
            for i in 0..snap.len() {
                let nh = (snap.nh_cm3[i] as f64).max(1.0e-12).log10();
                let tt = (snap.temp_k[i] as f64).max(10.0).log10();
                let m = (snap.mass_msun[i] as f64).max(0.0);
                if m <= 0.0 {
                    continue;
                }
                let bx = (((nh - PHASE_LOG_NH_MIN) / d_nh).floor() as isize)
                    .clamp(0, n_bins as isize - 1) as usize;
                let by = (((tt - PHASE_LOG_T_MIN) / d_t).floor() as isize)
                    .clamp(0, n_bins as isize - 1) as usize;
                h[by * n_bins + bx] += m;
                total += m;
            }
            if total > 0.0 {
                for v in &mut h {
                    *v /= total;
                }
            }
            h
        };
        let ha_seq = seq_hist(&snap_a);
        let hb_seq = seq_hist(&snap_b);
        assert!(w1_par.is_finite() && w1_nh_par.is_finite() && w1_t_par.is_finite());
        for idx in 0..(n_bins * n_bins) {
            let ref_diff = (ha_seq[idx] - hb_seq[idx]) as f32;
            assert!(
                (diff_par.phase_diff[idx] - ref_diff).abs() <= 1.0e-6,
                "phase bin {idx}: par={} vs seq={}",
                diff_par.phase_diff[idx],
                ref_diff
            );
        }
    }

    #[test]
    fn wave97b_multisim_compare_golden_parity() {
        // 1. Pre-composed camera projection parity vs 2-step disk-frame dot products
        let basis = camera_basis_from_angles(37.0, -21.0);
        let xhat = normalize3([0.8, 0.6, 0.0]);
        let yhat = normalize3([-0.6, 0.8, 0.0]);
        let lhat = normalize3([0.0, 0.0, 1.0]);
        let coord_div = 215.0_f64;
        let inv_cd = 1.0 / coord_div;
        let u_eff = [
            (xhat[0] * basis.u_axis[0] + yhat[0] * basis.u_axis[1] + lhat[0] * basis.u_axis[2])
                * inv_cd,
            (xhat[1] * basis.u_axis[0] + yhat[1] * basis.u_axis[1] + lhat[1] * basis.u_axis[2])
                * inv_cd,
            (xhat[2] * basis.u_axis[0] + yhat[2] * basis.u_axis[1] + lhat[2] * basis.u_axis[2])
                * inv_cd,
        ];
        let v_eff = [
            (xhat[0] * basis.v_axis[0] + yhat[0] * basis.v_axis[1] + lhat[0] * basis.v_axis[2])
                * inv_cd,
            (xhat[1] * basis.v_axis[0] + yhat[1] * basis.v_axis[1] + lhat[1] * basis.v_axis[2])
                * inv_cd,
            (xhat[2] * basis.v_axis[0] + yhat[2] * basis.v_axis[1] + lhat[2] * basis.v_axis[2])
                * inv_cd,
        ];
        for &[dx, dy, dz] in &[[12.3, -45.6, 78.9], [-90.1, 33.4, -17.2]] {
            let lx = dx * xhat[0] + dy * xhat[1] + dz * xhat[2];
            let ly = dx * yhat[0] + dy * yhat[1] + dz * yhat[2];
            let lz = dx * lhat[0] + dy * lhat[1] + dz * lhat[2];
            let u_ref = dot3([lx, ly, lz], basis.u_axis) / coord_div;
            let v_ref = dot3([lx, ly, lz], basis.v_axis) / coord_div;
            let u_fast = dx * u_eff[0] + dy * u_eff[1] + dz * u_eff[2];
            let v_fast = dx * v_eff[0] + dy * v_eff[1] + dz * v_eff[2];
            assert!((u_fast - u_ref).abs() <= 1.0e-12 * u_ref.abs().max(1.0));
            assert!((v_fast - v_ref).abs() <= 1.0e-12 * v_ref.abs().max(1.0));
        }

        // 2. compute_cgm_budget parity vs naive sqrt + powf(-2/3) loop
        let (snap, meta) = synthesize_suite_snapshot(&SimTargetSpec::preset_tng50_488530());
        let (m_cgm, k0, f_cool, f_warm, f_hot) = compute_cgm_budget(&snap, meta.r200c_kpc);
        let c = snap.effective_center_kpc();
        let r200 = meta.r200c_kpc.max(1.0);
        let mut ref_m = 0.0;
        let mut ref_cool = 0.0;
        let mut ref_warm = 0.0;
        let mut ref_hot = 0.0;
        let mut ref_k0 = Vec::new();
        for i in 0..snap.len() {
            let dx = snap.x_kpc[i] as f64 - c[0];
            let dy = snap.y_kpc[i] as f64 - c[1];
            let dz = snap.z_kpc[i] as f64 - c[2];
            let r_frac = (dx * dx + dy * dy + dz * dz).sqrt() / r200;
            let m = (snap.mass_msun[i] as f64).max(0.0);
            let temp = (snap.temp_k[i] as f64).max(10.0);
            let nh = (snap.nh_cm3[i] as f64).max(1.0e-12);
            if (0.10..=1.00).contains(&r_frac) {
                ref_m += m;
                if temp < 31_622.78 {
                    ref_cool += m;
                } else if temp < 316_227.77 {
                    ref_warm += m;
                } else {
                    ref_hot += m;
                }
            }
            if r_frac <= 0.06 && temp >= 3.0e4 {
                let ne = (nh * NE_OVER_NH_IONIZED).max(1.0e-12);
                ref_k0.push(K_B_KEV * temp * ne.powf(-2.0 / 3.0));
            }
        }
        let k0_ref = sorted_percentile(&ref_k0, 0.5);
        assert!((m_cgm - ref_m).abs() / ref_m.max(1.0) <= 1.0e-12);
        assert!((k0 - k0_ref).abs() / k0_ref.max(1.0) <= 1.0e-12);
        assert!((f_cool - ref_cool / ref_m).abs() <= 1.0e-12);
        assert!((f_warm - ref_warm / ref_m).abs() <= 1.0e-12);
        assert!((f_hot - ref_hot / ref_m).abs() <= 1.0e-12);

        // 3. Full compare_two_snapshots CSV & LaTeX exporter smoke parity
        let (snap_b, meta_b) = synthesize_suite_snapshot(&SimTargetSpec::preset_fire2_m12i());
        let req = MultiSimCompareRequest {
            grid_size: 48,
            n_radial_bins: 12,
            phase_bins: 24,
            ..Default::default()
        };
        let resp = compare_two_snapshots(&snap, meta, &snap_b, meta_b, &req);
        assert!(resp.csv_summary.contains("r_over_r200,log_ne_A"));
        assert!(resp.apj_latex.contains("\\begin{deluxetable}{lccc}"));
        assert!(resp.apj_latex.contains("\\end{deluxetable}"));
    }

    #[test]
    fn wave110b_multisim_compare_golden_parity() {
        // 1. O(N) in-place percentile selection exact parity vs full-sort reference
        let sample: Vec<f64> = (0..257)
            .map(|i| ((i * 73 + 19) % 257) as f64 * 0.13 - 10.0)
            .collect();
        let mut s1 = sample.clone();
        assert_eq!(
            select_percentile_in_place(&mut s1, 0.5),
            sorted_percentile(&sample, 0.5)
        );
        let mut s2 = sample.clone();
        let (p02, p99) = select_two_percentiles_in_place(&mut s2, 0.02, 0.99);
        assert_eq!(p02, sorted_percentile(&sample, 0.02));
        assert_eq!(p99, sorted_percentile(&sample, 0.99));

        // 2. Zero-alloc Wasserstein-1 event buffer exact parity vs wasserstein_1d_weighted
        let a = vec![(0.1, 0.25), (0.5, 0.45), (1.2, 0.30)];
        let b = vec![(0.2, 0.40), (0.9, 0.35), (1.6, 0.25)];
        let ref_w1 = wasserstein_1d_weighted(&a, &b);
        let mut ev = Vec::with_capacity(a.len() + b.len());
        for &(x, w) in &a {
            ev.push((x, w));
        }
        for &(x, w) in &b {
            ev.push((x, -w));
        }
        let fast_w1 = wasserstein_1d_from_events(&mut ev);
        assert!((fast_w1 - ref_w1).abs() <= 1.0e-12 * ref_w1.abs().max(1.0));

        // 3. Fused 4-ion covering-fraction pass exact parity vs 4 individual passes
        let (snap_a, meta_a) = synthesize_suite_snapshot(&SimTargetSpec::preset_tng50_488530());
        let (snap_b, meta_b) = synthesize_suite_snapshot(&SimTargetSpec::preset_fire2_m12i());
        let basis = camera_basis_from_angles(0.0, 0.0);
        let grid_size = 48usize;
        let half_extent = 1.15;
        let proj_a = project_snapshot_matched(
            &snap_a,
            meta_a.r200c_kpc,
            CompareField::NH,
            CompareScaleMode::Virial,
            half_extent,
            grid_size,
            basis,
        );
        let proj_b = project_snapshot_matched(
            &snap_b,
            meta_b.r200c_kpc,
            CompareField::NH,
            CompareScaleMode::Virial,
            half_extent,
            grid_size,
            basis,
        );
        let fused = compute_four_ion_covering_comparisons(
            &proj_a,
            &proj_b,
            grid_size,
            CompareScaleMode::Virial,
            half_extent,
            meta_a.r200c_kpc,
            meta_b.r200c_kpc,
        );
        let refs = [
            compute_ion_covering_comparison(
                "HI",
                COV_THRESH_HI,
                &proj_a.hi_col,
                &proj_b.hi_col,
                grid_size,
                CompareScaleMode::Virial,
                half_extent,
                meta_a.r200c_kpc,
                meta_b.r200c_kpc,
            ),
            compute_ion_covering_comparison(
                "MgII",
                COV_THRESH_MGII,
                &proj_a.mgii_col,
                &proj_b.mgii_col,
                grid_size,
                CompareScaleMode::Virial,
                half_extent,
                meta_a.r200c_kpc,
                meta_b.r200c_kpc,
            ),
            compute_ion_covering_comparison(
                "CIV",
                COV_THRESH_CIV,
                &proj_a.civ_col,
                &proj_b.civ_col,
                grid_size,
                CompareScaleMode::Virial,
                half_extent,
                meta_a.r200c_kpc,
                meta_b.r200c_kpc,
            ),
            compute_ion_covering_comparison(
                "OVI",
                COV_THRESH_OVI,
                &proj_a.ovi_col,
                &proj_b.ovi_col,
                grid_size,
                CompareScaleMode::Virial,
                half_extent,
                meta_a.r200c_kpc,
                meta_b.r200c_kpc,
            ),
        ];
        for (got, expected) in fused.iter().zip(refs.iter()) {
            assert_eq!(got.ion, expected.ion);
            assert!((got.fc_inner_a - expected.fc_inner_a).abs() <= 1.0e-12);
            assert!((got.fc_inner_b - expected.fc_inner_b).abs() <= 1.0e-12);
            assert!((got.fc_virial_a - expected.fc_virial_a).abs() <= 1.0e-12);
            assert!((got.fc_virial_b - expected.fc_virial_b).abs() <= 1.0e-12);
            for (gb, eb) in got.bins.iter().zip(expected.bins.iter()) {
                assert_eq!(gb.n_pix_a, eb.n_pix_a);
                assert_eq!(gb.n_pix_b, eb.n_pix_b);
                assert!((gb.fc_a - eb.fc_a).abs() <= 1.0e-12);
                assert!((gb.fc_b - eb.fc_b).abs() <= 1.0e-12);
            }
        }
    }

    #[test]
    fn r23_meta_from_loaded_snapshot_respects_snapshot_cosmology() {
        let mut snap_p18 = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        snap_p18.meta.redshift = 0.0;
        snap_p18.meta.rvir_kpc = 220.0;
        snap_p18.meta.cosmology = Some(crate::cosmology::FlatLcdmCosmology::PLANCK18);

        let mut snap_h70 = snap_p18.clone();
        snap_h70.meta.cosmology = Some(crate::cosmology::FlatLcdmCosmology::CONCORDANCE_H70);

        let spec = SimTargetSpec {
            id: "cosmo-check".to_string(),
            name: None,
            suite: None,
            scale: None,
            m200c_msun: None,
            mstar_msun: None,
            r200c_kpc: Some(220.0),
            redshift: None,
            sfr_msun_yr: None,
            cool_core: None,
            use_active_snapshot: true,
        };
        let m_p18 = meta_from_loaded_snapshot(&snap_p18, "p18", &spec);
        let m_h70 = meta_from_loaded_snapshot(&snap_h70, "h70", &spec);

        let expected_ratio = (70.0_f64 / crate::cosmology::PLANCK18_H0_KMS_MPC).powi(2);
        let actual_ratio = m_h70.m200c_msun / m_p18.m200c_msun;
        assert!(
            (actual_ratio - expected_ratio).abs() / expected_ratio < 1e-12,
            "expected m200c ratio (70/67.36)^2 = {expected_ratio:.8}, got {actual_ratio:.8}"
        );
    }
}
