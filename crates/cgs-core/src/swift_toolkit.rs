//! SWIFT / swiftsimio Cosmological SPH Analysis Studio (Schaller et al. 2024;
//! Borrow & Borrisov 2020).
//!
//! Native Rust cosmological galaxy-formation and cluster baryon-physics solver
//! paired with reproducible `run_swiftsimio.py`, `swift_params.yml`, and BibTeX
//! exporters plus a safe, cached, bounded-timeout local Python probe for
//! `swiftsimio`, `velociraptor`, and `unyt`.
//!
//! Physics modules:
//! 1. Halo baryon fraction `f_b(<R500c) = f_gas + f_star` vs `M500c` and radial
//!    cumulative baryon retention profile `f_b(<r/R500c)` calibrated to EAGLE-XL,
//!    COLIBRE, and FLAMINGO (L1_m8, L2p8_m9, Jet AGN f_gas -8 sigma).
//! 2. Galaxy Stellar Mass Function (GSMF) double-Schechter model with SN/AGN
//!    feedback modulation and GAMA (Driver et al. 2022) z=0 benchmark.
//! 3. Cosmic Star Formation Rate Density `SFRD(z)` (Madau & Dickinson 2014
//!    baseline + SWIFT subgrid modulation) and integrated stellar mass density.
//! 4. SPHENIX SPH gas-phase diagram (`log10 n_H` vs `log10 T`) with diffuse IGM,
//!    WHIM/ICM shock-heated halo gas, cool ISM / COLIBRE cold molecular gas,
//!    star-forming EoS floor, and thermal/kinetic AGN & SN feedback plumes.

use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Planck 2018 / FLAMINGO D3A fiducial cosmological parameters.
pub const OMEGA_M: f64 = 0.306;
pub const OMEGA_B: f64 = 0.0486;
pub const OMEGA_LAMBDA: f64 = 1.0 - OMEGA_M;
pub const HUBBLE_H: f64 = 0.681;
/// Universal cosmic baryon fraction Omega_b / Omega_m (~0.1588).
pub const COSMIC_F_BARYON: f64 = OMEGA_B / OMEGA_M;
/// Critical density at z = 0 in M_sun / kpc^3:
/// rho_crit,0 = 2.77536627e11 * h^2 M_sun / Mpc^3 = 277.536627 * h^2 M_sun / kpc^3.
const RHO_CRIT_0_MSUN_KPC3: f64 = 277.536627 * HUBBLE_H * HUBBLE_H;

const MAX_SNAP_ID_LEN: usize = 64;
const PROBE_TIMEOUT_MS: u64 = 2500;
const STATUS_CACHE_TTL_SECS: u64 = 60;
const PHASE_NX: usize = 36;
const PHASE_NY: usize = 32;

type BridgeCacheEntry = (Instant, Option<String>, SwiftBridgeStatus);
static BRIDGE_STATUS_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

/// Built-in SWIFT simulation suite presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SwiftPresetId {
    EagleXl,
    Colibre,
    FlamingoL1M8,
    FlamingoL2p8M9,
    FlamingoJetFgasM8,
}

impl SwiftPresetId {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::EagleXl => "eagle_xl",
            Self::Colibre => "colibre",
            Self::FlamingoL1M8 => "flamingo_l1_m8",
            Self::FlamingoL2p8M9 => "flamingo_l2p8_m9",
            Self::FlamingoJetFgasM8 => "flamingo_jet_fgas_m8",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::EagleXl => "EAGLE-XL Reference",
            Self::Colibre => "COLIBRE Cold ISM + Dust",
            Self::FlamingoL1M8 => "FLAMINGO L1_m8 Fiducial",
            Self::FlamingoL2p8M9 => "FLAMINGO L2p8_m9 Wide-Field",
            Self::FlamingoJetFgasM8 => "FLAMINGO Jet AGN (fgas -8 sigma)",
        }
    }

    pub fn hydro_scheme(&self) -> &'static str {
        match self {
            Self::EagleXl => "SPHENIX SPH (Borrow+22)",
            Self::Colibre => "SPHENIX SPH + Cold ISM + Grain Dust",
            Self::FlamingoL1M8 | Self::FlamingoL2p8M9 => "SPHENIX SPH (Thermal AGN)",
            Self::FlamingoJetFgasM8 => "SPHENIX SPH (Kinetic Jet AGN)",
        }
    }
}

/// AGN feedback coupling mode in SWIFT subgrid models.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgnMode {
    Thermal,
    KineticJet,
}

impl AgnMode {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Thermal => "thermal",
            Self::KineticJet => "kinetic_jet",
        }
    }

    pub fn label(&self) -> &'static str {
        match self {
            Self::Thermal => "Thermal Stochastic",
            Self::KineticJet => "Kinetic Collimated Jet",
        }
    }
}

/// Request payload for `POST /api/toolkits/swift/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwiftToolkitRequest {
    #[serde(default = "default_preset")]
    pub preset: SwiftPresetId,
    /// Cosmological redshift z in [0.0, 8.0].
    #[serde(default)]
    pub redshift: f64,
    /// Target halo mass log10(M_500c / M_sun) in [11.5, 15.5].
    #[serde(default = "default_log_m500c")]
    pub log_m500c_msun: f64,
    /// Comoving simulation box size in cMpc in [12.5, 3000.0].
    #[serde(default = "default_box_cmpc")]
    pub box_size_cmpc: f64,
    /// Gas particle mass log10(m_gas / M_sun) in [4.5, 10.0].
    #[serde(default = "default_log_mgas")]
    pub log_mgas_msun: f64,
    /// AGN feedback mode (thermal stochastic or kinetic collimated jet).
    #[serde(default = "default_agn_mode")]
    pub agn_mode: AgnMode,
    /// AGN heating temperature jump log10(Delta T_AGN / K) in [7.0, 9.5].
    #[serde(default = "default_agn_delta_t")]
    pub agn_delta_t_log10: f64,
    /// Dimensionless AGN feedback coupling multiplier in [0.2, 2.5].
    #[serde(default = "default_unit_scale")]
    pub agn_feedback_scale: f64,
    /// Dimensionless SN feedback efficiency multiplier in [0.2, 2.5].
    #[serde(default = "default_unit_scale")]
    pub sn_feedback_scale: f64,
    /// Snapshot identifier stem (sanitized to `[A-Za-z0-9_-]`).
    #[serde(default = "default_snapshot_id")]
    pub snapshot_id: String,
    /// Halo catalog stem (sanitized to `[A-Za-z0-9_-]`).
    #[serde(default = "default_catalog_id")]
    pub catalog_id: String,
}

fn default_preset() -> SwiftPresetId {
    SwiftPresetId::FlamingoL1M8
}
fn default_log_m500c() -> f64 {
    14.5
}
fn default_box_cmpc() -> f64 {
    1000.0
}
fn default_log_mgas() -> f64 {
    8.13
}
fn default_agn_mode() -> AgnMode {
    AgnMode::Thermal
}
fn default_agn_delta_t() -> f64 {
    7.78
}
fn default_unit_scale() -> f64 {
    1.0
}
fn default_snapshot_id() -> String {
    "flamingo_0077".to_string()
}
fn default_catalog_id() -> String {
    "soap_halo_properties_0077".to_string()
}

impl Default for SwiftToolkitRequest {
    fn default() -> Self {
        Self::from_preset(SwiftPresetId::FlamingoL1M8)
    }
}

impl SwiftToolkitRequest {
    /// Construct a physically calibrated preset request.
    pub fn from_preset(preset: SwiftPresetId) -> Self {
        match preset {
            SwiftPresetId::EagleXl => Self {
                preset,
                redshift: 0.0,
                log_m500c_msun: 13.5,
                box_size_cmpc: 100.0,
                log_mgas_msun: 6.26,
                agn_mode: AgnMode::Thermal,
                agn_delta_t_log10: 8.5,
                agn_feedback_scale: 1.0,
                sn_feedback_scale: 1.0,
                snapshot_id: "eagle_xl_0036".to_string(),
                catalog_id: "velociraptor_0036".to_string(),
            },
            SwiftPresetId::Colibre => Self {
                preset,
                redshift: 0.0,
                log_m500c_msun: 12.2,
                box_size_cmpc: 50.0,
                log_mgas_msun: 5.30,
                agn_mode: AgnMode::Thermal,
                agn_delta_t_log10: 8.5,
                agn_feedback_scale: 0.9,
                sn_feedback_scale: 1.05,
                snapshot_id: "colibre_0127".to_string(),
                catalog_id: "soap_colibre_0127".to_string(),
            },
            SwiftPresetId::FlamingoL1M8 => Self {
                preset,
                redshift: 0.0,
                log_m500c_msun: 14.5,
                box_size_cmpc: 1000.0,
                log_mgas_msun: 8.13,
                agn_mode: AgnMode::Thermal,
                agn_delta_t_log10: 7.78,
                agn_feedback_scale: 1.0,
                sn_feedback_scale: 1.0,
                snapshot_id: "flamingo_L1_m8_0077".to_string(),
                catalog_id: "soap_L1_m8_0077".to_string(),
            },
            SwiftPresetId::FlamingoL2p8M9 => Self {
                preset,
                redshift: 0.0,
                log_m500c_msun: 14.8,
                box_size_cmpc: 2800.0,
                log_mgas_msun: 9.03,
                agn_mode: AgnMode::Thermal,
                agn_delta_t_log10: 7.95,
                agn_feedback_scale: 1.05,
                sn_feedback_scale: 0.95,
                snapshot_id: "flamingo_L2p8_m9_0077".to_string(),
                catalog_id: "soap_L2p8_m9_0077".to_string(),
            },
            SwiftPresetId::FlamingoJetFgasM8 => Self {
                preset,
                redshift: 0.0,
                log_m500c_msun: 14.5,
                box_size_cmpc: 1000.0,
                log_mgas_msun: 9.03,
                agn_mode: AgnMode::KineticJet,
                agn_delta_t_log10: 8.30,
                agn_feedback_scale: 1.85,
                sn_feedback_scale: 1.0,
                snapshot_id: "flamingo_Jet_fgas_m8s_0077".to_string(),
                catalog_id: "soap_Jet_fgas_m8s_0077".to_string(),
            },
        }
    }
}

/// Metadata for a single built-in preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwiftPresetMeta {
    pub id: SwiftPresetId,
    pub label: String,
    pub hydro_scheme: String,
    pub box_size_cmpc: f64,
    pub log_mgas_msun: f64,
    pub agn_mode: AgnMode,
}

/// One point on the halo baryon fraction curve vs M_500c.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaryonFractionPoint {
    pub log_m500c_msun: f64,
    pub f_gas: f64,
    pub f_star: f64,
    pub f_baryon: f64,
    pub f_gas_obs_fiducial: f64,
    pub f_baryon_cosmic_ratio: f64,
}

/// One point on the cumulative radial baryon fraction profile inside a target halo.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialBaryonPoint {
    pub r_over_r500c: f64,
    pub f_gas_cum: f64,
    pub f_star_cum: f64,
    pub f_baryon_cum: f64,
}

/// One point on the Galaxy Stellar Mass Function (GSMF).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GsmfPoint {
    pub log_mstar_msun: f64,
    /// log10(Phi / [cMpc^-3 dex^-1]) for the SWIFT model.
    pub log_phi_model: f64,
    /// log10(Phi / [cMpc^-3 dex^-1]) for Driver et al. (2022) GAMA z=0 benchmark.
    pub log_phi_obs: f64,
}

/// One point on the cosmic Star Formation Rate Density history SFRD(z).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SfrdPoint {
    pub redshift: f64,
    /// Model SFRD in M_sun / yr / cMpc^3.
    pub sfrd_model: f64,
    /// Madau & Dickinson (2014) observational baseline in M_sun / yr / cMpc^3.
    pub sfrd_md14: f64,
}

/// Mass-fraction breakdown across the five physical gas phases.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhaseBreakdown {
    pub igm_frac: f64,
    pub whim_icm_frac: f64,
    pub cool_ism_frac: f64,
    pub sf_eos_frac: f64,
    pub feedback_hot_frac: f64,
}

/// 2D gas-phase diagram (`log10 n_H` vs `log10 T`) mass-fraction grid.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GasPhaseDiagram {
    pub nx: usize,
    pub ny: usize,
    pub log_nh_min: f64,
    pub log_nh_max: f64,
    pub log_t_min: f64,
    pub log_t_max: f64,
    /// Row-major (`iy * nx + ix`) normalized mass fractions summing to 1.0.
    pub mass_fraction_grid: Vec<f64>,
    pub max_cell_fraction: f64,
    pub breakdown: PhaseBreakdown,
}

/// Key scalar diagnostics for the target halo and simulation run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwiftKpiSummary {
    pub r500c_kpc: f64,
    pub t500c_kev: f64,
    pub target_f_gas_500c: f64,
    pub target_f_star_500c: f64,
    pub target_f_baryon_500c: f64,
    pub cosmic_f_baryon: f64,
    pub baryon_retention_pct: f64,
    pub sfrd_at_z: f64,
    pub sfrd_peak_z: f64,
    pub log_rho_star_z0_msun_cmpc3: f64,
    pub gsmf_mstar_knee_log10: f64,
    pub agn_jet_velocity_kms: f64,
    pub n_gas_particles_r500c: f64,
    pub gsmf_completeness_log10: f64,
    pub box_volume_cmpc3: f64,
}

fn default_engine_mode() -> String {
    "analytical_preview".to_string()
}

/// Complete response payload for `POST /api/toolkits/swift/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwiftToolkitResult {
    #[serde(default = "default_engine_mode")]
    pub engine_mode: String,
    pub preset: SwiftPresetId,
    pub preset_label: String,
    pub hydro_scheme: String,
    pub agn_mode: AgnMode,
    pub agn_mode_label: String,
    pub redshift: f64,
    pub log_m500c_msun: f64,
    pub box_size_cmpc: f64,
    pub log_mgas_msun: f64,
    pub snapshot_id: String,
    pub catalog_id: String,
    pub kpi: SwiftKpiSummary,
    pub baryon_fraction_curve: Vec<BaryonFractionPoint>,
    pub radial_baryon_profile: Vec<RadialBaryonPoint>,
    pub gsmf: Vec<GsmfPoint>,
    pub sfrd_history: Vec<SfrdPoint>,
    pub phase_diagram: GasPhaseDiagram,
    pub run_swiftsimio_py: String,
    pub swift_params_yml: String,
    pub bibtex: String,
}

/// Safe, sanitized Dual-Engine local bridge status (never exposes host paths
/// or `sys.executable`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SwiftBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_available: bool,
    pub swiftsimio_available: bool,
    pub swiftsimio_version: Option<String>,
    pub velociraptor_available: bool,
    pub velociraptor_version: Option<String>,
    pub unyt_available: bool,
    pub unyt_version: Option<String>,
    #[serde(default)]
    pub swift_binary_available: bool,
    #[serde(default)]
    pub swift_binary_name: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Strictly sanitize an identifier string to `[A-Za-z0-9_-]` so generated Python
/// scripts and YAML parameter files are completely immune to code/template injection.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(MAX_SNAP_ID_LEN)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

use crate::text_util::sanitize_version_opt as sanitize_version_string;

fn check_finite_range(name: &str, val: f64, min: f64, max: f64) -> Result<(), String> {
    if !val.is_finite() {
        return Err(format!("{name} must be finite (got {val})"));
    }
    if val < min || val > max {
        return Err(format!("{name} must be within [{min}, {max}] (got {val})"));
    }
    Ok(())
}

/// Validate request inputs strictly, rejecting NaN, Inf, and out-of-bounds parameters.
pub fn validate_request(req: &SwiftToolkitRequest) -> Result<(), String> {
    check_finite_range("redshift", req.redshift, 0.0, 8.0)?;
    check_finite_range("log_m500c_msun", req.log_m500c_msun, 11.5, 15.5)?;
    check_finite_range("box_size_cmpc", req.box_size_cmpc, 12.5, 3000.0)?;
    check_finite_range("log_mgas_msun", req.log_mgas_msun, 4.5, 10.0)?;
    check_finite_range("agn_delta_t_log10", req.agn_delta_t_log10, 7.0, 9.5)?;
    check_finite_range("agn_feedback_scale", req.agn_feedback_scale, 0.2, 2.5)?;
    check_finite_range("sn_feedback_scale", req.sn_feedback_scale, 0.2, 2.5)?;
    Ok(())
}

/// Return metadata for all built-in SWIFT presets.
pub fn list_swift_presets() -> Vec<SwiftPresetMeta> {
    [
        SwiftPresetId::EagleXl,
        SwiftPresetId::Colibre,
        SwiftPresetId::FlamingoL1M8,
        SwiftPresetId::FlamingoL2p8M9,
        SwiftPresetId::FlamingoJetFgasM8,
    ]
    .into_iter()
    .map(|id| {
        let req = SwiftToolkitRequest::from_preset(id);
        SwiftPresetMeta {
            id,
            label: id.label().to_string(),
            hydro_scheme: id.hydro_scheme().to_string(),
            box_size_cmpc: req.box_size_cmpc,
            log_mgas_msun: req.log_mgas_msun,
            agn_mode: req.agn_mode,
        }
    })
    .collect()
}

/// Dimensionless Hubble expansion factor E(z) = H(z)/H_0.
fn hubble_ez(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    (OMEGA_M * zp1.powi(3) + OMEGA_LAMBDA).sqrt()
}

/// Compute R_500c in physical kpc for a halo of mass M_500c at redshift z.
fn compute_r500c_kpc(log_m500c_msun: f64, z: f64) -> f64 {
    let m500c = 10.0_f64.powf(log_m500c_msun);
    let ez = hubble_ez(z);
    let rho_crit = RHO_CRIT_0_MSUN_KPC3 * ez * ez;
    let vol_kpc3 = m500c / (500.0 * rho_crit);
    (3.0 * vol_kpc3 / (4.0 * std::f64::consts::PI)).cbrt()
}

/// Self-similar virial temperature T_500c in keV (Arnaud et al. 2005 scaling).
fn compute_t500c_kev(log_m500c_msun: f64, z: f64) -> f64 {
    let m14 = ( (log_m500c_msun - 14.0) * std::f64::consts::LN_10 ).exp();
    let ez = hubble_ez(z);
    // T_500c ~ 2.4 keV at M_500c = 10^14 M_sun, z = 0, scaling as (M * E(z))^(2/3)
    let c = (m14 * ez).cbrt();
    2.4 * c * c
}

/// Precomputed `(z, req)`-invariant constants for `compute_halo_baryon_fractions`.
#[derive(Clone, Copy)]
struct HaloBaryonCache {
    star_prefactor: f64,
    agn_star_delta: f64,
    log_m_char: f64,
    beta_ln10: f64,
}

impl HaloBaryonCache {
    fn new(z: f64, req: &SwiftToolkitRequest) -> Self {
        let sn_mod = 1.0 / (0.65 + 0.35 * req.sn_feedback_scale);
        let agn_star_mod = 1.0 / (0.82 + 0.18 * req.agn_feedback_scale);
        let z_star_mod = (1.0 + 0.08 * z).min(1.35);
        let jet_boost = match req.agn_mode {
            AgnMode::Thermal => 0.0,
            AgnMode::KineticJet => 0.38,
        };
        let delta_t_shift = 0.28 * (req.agn_delta_t_log10 - 7.78);
        let agn_shift = 0.48 * req.agn_feedback_scale.log10();
        let sn_shift = 0.14 * req.sn_feedback_scale.log10();
        let z_shift = -0.15 * (1.0 + z).log10();
        let log_m_char = (13.45 + jet_boost + delta_t_shift + agn_shift + sn_shift + z_shift)
            .clamp(12.2, 15.2);
        let beta = match req.agn_mode {
            AgnMode::Thermal => 0.92,
            AgnMode::KineticJet => 0.78,
        };
        Self {
            star_prefactor: 0.036 * sn_mod * z_star_mod,
            agn_star_delta: agn_star_mod - 1.0,
            log_m_char,
            beta_ln10: beta * std::f64::consts::LN_10,
        }
    }

    #[inline]
    fn eval(&self, log_m500c: f64) -> (f64, f64, f64) {
        const NEG_036_LN10: f64 = -0.36 * std::f64::consts::LN_10;
        const POS_055_LN10: f64 = 0.55 * std::f64::consts::LN_10;
        let dm_star = log_m500c - 12.15;
        let agn_weight = 1.0 / (1.0 + (-dm_star * 4.0).exp());
        let agn_blend = 1.0 + agn_weight * self.agn_star_delta;
        let base_star = if dm_star >= 0.0 {
            (NEG_036_LN10 * dm_star).exp()
        } else {
            (POS_055_LN10 * dm_star).exp()
        };
        let f_star = (self.star_prefactor * agn_blend * base_star)
            .clamp(0.001, 0.35 * COSMIC_F_BARYON);
        let ratio = ((self.log_m_char - log_m500c) * self.beta_ln10).exp();
        let available_gas_cap = (COSMIC_F_BARYON - f_star).max(0.0);
        let f_gas = (available_gas_cap * 0.96 / (1.0 + ratio)).clamp(0.0, available_gas_cap);
        let f_baryon = (f_gas + f_star).min(COSMIC_F_BARYON);
        (f_gas, f_star, f_baryon)
    }
}

/// Compute (f_gas, f_star, f_baryon) inside R_500c for a given halo mass and SWIFT feedback model.
/// Strictly satisfies 0 <= f_gas, f_star and f_gas + f_star = f_baryon <= COSMIC_F_BARYON.
#[allow(dead_code)]
fn compute_halo_baryon_fractions(
    log_m500c: f64,
    z: f64,
    req: &SwiftToolkitRequest,
) -> (f64, f64, f64) {
    HaloBaryonCache::new(z, req).eval(log_m500c)
}

/// Fiducial observational cluster gas fraction (Akino+22 / Gonzalez+13 HSC-XXL benchmark).
#[inline]
fn fiducial_obs_f_gas(log_m500c: f64) -> f64 {
    const SLOPE_LN10: f64 = 0.90 * std::f64::consts::LN_10;
    let ratio = ((13.42 - log_m500c) * SLOPE_LN10).exp();
    (0.138 / (1.0 + ratio)).clamp(0.005, COSMIC_F_BARYON * 0.95)
}

/// Double-Schechter GSMF log10(Phi / [cMpc^-3 dex^-1]) at log10(M_star/M_sun).
#[inline]
fn double_schechter_log_phi(
    log_mstar: f64,
    log_m_knee: f64,
    phi1: f64,
    alpha1: f64,
    phi2: f64,
    alpha2: f64,
) -> f64 {
    let ln_x = (log_mstar - log_m_knee).clamp(-6.0, 2.2) * std::f64::consts::LN_10;
    let x = ln_x.exp();
    let term1 = phi1 * ((alpha1 + 1.0) * ln_x).exp();
    let term2 = phi2 * ((alpha2 + 1.0) * ln_x).exp();
    let phi = std::f64::consts::LN_10 * (-x).exp() * (term1 + term2);
    phi.max(1e-9).log10()
}

/// Madau & Dickinson (2014) cosmic SFRD baseline in M_sun / yr / cMpc^3.
#[inline]
fn madau_dickinson_sfrd(z: f64) -> f64 {
    const LN_2_9: f64 = 1.064_710_736_992_428_2; // ln(2.9)
    let zp1 = 1.0 + z.max(0.0);
    let ln_zp1 = zp1.ln();
    0.015 * (2.7 * ln_zp1).exp() / (1.0 + (5.6 * (ln_zp1 - LN_2_9)).exp())
}

/// Precomputed SWIFT subgrid SFRD modulation constants for a fixed `SwiftToolkitRequest`.
#[derive(Clone, Copy)]
struct SfrdModCache {
    agn_factor: f64,
    sn_factor: f64,
    is_colibre: bool,
}

impl SfrdModCache {
    fn new(req: &SwiftToolkitRequest) -> Self {
        let jet_penalty = match req.agn_mode {
            AgnMode::Thermal => 1.0,
            AgnMode::KineticJet => 0.84,
        };
        Self {
            agn_factor: (1.0 / (0.72 + 0.28 * req.agn_feedback_scale)) * jet_penalty,
            sn_factor: 1.0 / (0.68 + 0.32 * req.sn_feedback_scale),
            is_colibre: matches!(req.preset, SwiftPresetId::Colibre),
        }
    }

    #[inline]
    fn apply(&self, z: f64, md14_base: f64) -> f64 {
        const INV_1_4_SQ: f64 = 1.0 / (1.4 * 1.4);
        let low_z_weight = 1.0 / (1.0 + z * z * INV_1_4_SQ);
        let high_z_weight = 1.0 - low_z_weight;
        let colibre_cold_boost = if self.is_colibre {
            1.0 + 0.10 * high_z_weight
        } else {
            1.0
        };
        let mod_factor =
            (low_z_weight * self.agn_factor + high_z_weight * self.sn_factor) * colibre_cold_boost;
        (md14_base * mod_factor).clamp(1e-6, 1.0)
    }
}

/// SWIFT subgrid-modulated cosmic SFRD(z) in M_sun / yr / cMpc^3.
#[allow(dead_code)]
fn swift_model_sfrd(z: f64, req: &SwiftToolkitRequest) -> f64 {
    SfrdModCache::new(req).apply(z, madau_dickinson_sfrd(z))
}

/// Compute lookback time derivative |dt/dz| in Gyr for flat LCDM.
#[inline]
fn dt_dz_gyr(z: f64) -> f64 {
    // 1 / H_0 in Gyr = 9.778 / h
    const T_H_GYR: f64 = 9.778 / HUBBLE_H;
    T_H_GYR / ((1.0 + z) * hubble_ez(z))
}

/// Precomputed request-independent 2D phase-diagram kernels (`PHASE_NX * PHASE_NY = 1152` cells),
/// eliminating 2,304+ inner-loop `exp()` calls per `build_gas_phase_diagram` invocation.
struct PhaseDiagramStaticKernels {
    p_igm: Vec<f64>,
    sum_igm: f64,
    p_cool_unit: Vec<f64>,
    sum_cool_unit: f64,
    p_sf_unit_std: Vec<f64>,
    sum_sf_unit_std: f64,
    p_sf_unit_colibre: Vec<f64>,
    sum_sf_unit_colibre: f64,
    ex_whim: [f64; PHASE_NX],
    ex_sn: [f64; PHASE_NX],
    ex_agn: [f64; PHASE_NX],
    ey_sn: [f64; PHASE_NY],
    log_t_y: [f64; PHASE_NY],
}

static PHASE_STATIC_KERNELS: OnceLock<PhaseDiagramStaticKernels> = OnceLock::new();

fn phase_static_kernels() -> &'static PhaseDiagramStaticKernels {
    PHASE_STATIC_KERNELS.get_or_init(|| {
        let log_nh_min = -7.0;
        let log_nh_max = 3.0;
        let log_t_min = 1.5;
        let log_t_max = 9.0;
        let dx_step = (log_nh_max - log_nh_min) / (PHASE_NX as f64);
        let dy_step = (log_t_max - log_t_min) / (PHASE_NY as f64);
        let w_igm = 0.36;
        let log_t_sn = 7.5;

        let mut t_igm_x = [0.0_f64; PHASE_NX];
        let mut gx_igm = [0.0_f64; PHASE_NX];
        let mut ex_whim = [0.0_f64; PHASE_NX];
        let mut ex_cool = [0.0_f64; PHASE_NX];
        let mut t_sf_std_x = [0.0_f64; PHASE_NX];
        let mut gx_sf_std = [0.0_f64; PHASE_NX];
        let mut gate_sf_std = [0.0_f64; PHASE_NX];
        let mut t_sf_col_x = [0.0_f64; PHASE_NX];
        let mut gx_sf_col = [0.0_f64; PHASE_NX];
        let mut ex_sn = [0.0_f64; PHASE_NX];
        let mut ex_agn = [0.0_f64; PHASE_NX];

        for ix in 0..PHASE_NX {
            let log_nh = log_nh_min + (ix as f64 + 0.5) * dx_step;
            t_igm_x[ix] = 4.05 + 0.55 * (log_nh + 5.3);
            gx_igm[ix] = -0.5 * ((log_nh + 5.5) / 0.85).powi(2);
            ex_whim[ix] = (-0.5 * ((log_nh + 3.6) / 1.15).powi(2)).exp();
            ex_cool[ix] = (-0.5 * ((log_nh + 1.1) / 1.05).powi(2)).exp();

            t_sf_std_x[ix] = 3.90 + (1.0 / 3.0) * (log_nh + 1.0).max(0.0);
            gate_sf_std[ix] = if log_nh >= -1.2 { 1.0 } else { 0.05 };
            gx_sf_std[ix] = -0.5 * ((log_nh - 0.55) / 0.90).powi(2);

            t_sf_col_x[ix] = (2.35 - 0.35 * (log_nh - 0.5)).clamp(1.6, 3.6);
            gx_sf_col[ix] = -0.5 * ((log_nh - 1.1) / 0.85).powi(2);

            ex_sn[ix] = (-0.5 * ((log_nh + 1.2) / 0.85).powi(2)).exp();
            ex_agn[ix] = (-0.5 * ((log_nh + 2.2) / 1.05).powi(2)).exp();
        }

        let inv_sig_igm = 1.0 / 0.32;
        let inv_sig_sf_std = 1.0 / 0.22;
        let inv_sig_sf_col = 1.0 / 0.38;

        let n_cells = PHASE_NX * PHASE_NY;
        let mut p_igm = vec![0.0_f64; n_cells];
        let mut p_cool_unit = vec![0.0_f64; n_cells];
        let mut p_sf_unit_std = vec![0.0_f64; n_cells];
        let mut p_sf_unit_colibre = vec![0.0_f64; n_cells];
        let mut ey_sn = [0.0_f64; PHASE_NY];
        let mut log_t_y = [0.0_f64; PHASE_NY];

        let mut sum_igm = 0.0_f64;
        let mut sum_cool_unit = 0.0_f64;
        let mut sum_sf_unit_std = 0.0_f64;
        let mut sum_sf_unit_colibre = 0.0_f64;

        for iy in 0..PHASE_NY {
            let log_t = log_t_min + (iy as f64 + 0.5) * dy_step;
            log_t_y[iy] = log_t;
            let ey_cool = (-0.5 * ((log_t - 4.05) / 0.28).powi(2)).exp();
            ey_sn[iy] = (-0.5 * ((log_t - log_t_sn) / 0.38).powi(2)).exp();
            let row_offset = iy * PHASE_NX;

            for ix in 0..PHASE_NX {
                let idx = row_offset + ix;
                let dy_igm = (log_t - t_igm_x[ix]) * inv_sig_igm;
                let v_igm = w_igm * (gx_igm[ix] - 0.5 * dy_igm * dy_igm).exp();
                p_igm[idx] = v_igm;
                sum_igm += v_igm;

                let v_cool = ey_cool * ex_cool[ix];
                p_cool_unit[idx] = v_cool;
                sum_cool_unit += v_cool;

                let dy_sf_std = (log_t - t_sf_std_x[ix]) * inv_sig_sf_std;
                let v_sf_std = gate_sf_std[ix] * (gx_sf_std[ix] - 0.5 * dy_sf_std * dy_sf_std).exp();
                p_sf_unit_std[idx] = v_sf_std;
                sum_sf_unit_std += v_sf_std;

                let dy_sf_col = (log_t - t_sf_col_x[ix]) * inv_sig_sf_col;
                let v_sf_col = (gx_sf_col[ix] - 0.5 * dy_sf_col * dy_sf_col).exp();
                p_sf_unit_colibre[idx] = v_sf_col;
                sum_sf_unit_colibre += v_sf_col;
            }
        }

        PhaseDiagramStaticKernels {
            p_igm,
            sum_igm,
            p_cool_unit,
            sum_cool_unit,
            p_sf_unit_std,
            sum_sf_unit_std,
            p_sf_unit_colibre,
            sum_sf_unit_colibre,
            ex_whim,
            ex_sn,
            ex_agn,
            ey_sn,
            log_t_y,
        }
    })
}

/// Precomputed request-independent benchmark curves for `run_swift_toolkit`.
struct SwiftStaticCurves {
    obs_fgas_curve: [f64; 45],
    radial_shapes: [(f64, f64, f64); 32],
    gsmf_obs_log_phi: [f64; 43],
    sfrd_md14: [f64; 51],
    dt_dz_mid: [f64; 50],
}

static SWIFT_STATIC_CURVES: OnceLock<SwiftStaticCurves> = OnceLock::new();

fn swift_static_curves() -> &'static SwiftStaticCurves {
    SWIFT_STATIC_CURVES.get_or_init(|| {
        let mut obs_fgas_curve = [0.0_f64; 45];
        let d_log_m = (15.3 - 11.5) / 44.0;
        for (i, slot) in obs_fgas_curve.iter_mut().enumerate() {
            let log_m = 11.5 + (i as f64) * d_log_m;
            *slot = fiducial_obs_f_gas(log_m);
        }

        let mut radial_shapes = [(0.0_f64, 0.0_f64, 0.0_f64); 32];
        let ln_01 = 0.1_f64.ln();
        let ln_20 = 20.0_f64.ln();
        let inv_31 = 1.0 / 31.0;
        for (i, slot) in radial_shapes.iter_mut().enumerate() {
            let frac = (i as f64) * inv_31;
            let ln_r = ln_01 + frac * ln_20;
            let r_over_r500c = ln_r.exp();
            let r_055 = (0.55 * ln_r).exp();
            let gas_shape = (r_055 / (0.35 + 0.65 * r_055)).clamp(0.05, 1.35);
            let r_045 = (0.45 * ln_r).exp();
            let star_shape = (1.0 / (0.45 + 0.55 * r_045)).clamp(0.4, 1.8);
            *slot = (r_over_r500c, gas_shape, star_shape);
        }

        let mut gsmf_obs_log_phi = [0.0_f64; 43];
        let d_mstar = (12.2 - 8.0) / 42.0;
        for (i, slot) in gsmf_obs_log_phi.iter_mut().enumerate() {
            let log_mstar = 8.0 + (i as f64) * d_mstar;
            *slot = double_schechter_log_phi(log_mstar, 10.74, 3.2e-3, -0.45, 0.78e-3, -1.48);
        }

        let mut sfrd_md14 = [0.0_f64; 51];
        let mut dt_dz_mid = [0.0_f64; 50];
        let dz_step = 10.0 / 50.0;
        for i in 0..51 {
            let z = (i as f64) * dz_step;
            sfrd_md14[i] = madau_dickinson_sfrd(z);
            if i > 0 {
                let z_mid = 0.5 * (z + ((i - 1) as f64) * dz_step);
                dt_dz_mid[i - 1] = dt_dz_gyr(z_mid);
            }
        }

        SwiftStaticCurves {
            obs_fgas_curve,
            radial_shapes,
            gsmf_obs_log_phi,
            sfrd_md14,
            dt_dz_mid,
        }
    })
}

/// Build the SPHENIX SPH 2D gas-phase diagram (`log10 n_H` vs `log10 T`) with strict mass conservation.
fn build_gas_phase_diagram(req: &SwiftToolkitRequest, t500c_kev: f64) -> GasPhaseDiagram {
    let log_nh_min = -7.0;
    let log_nh_max = 3.0;
    let log_t_min = 1.5;
    let log_t_max = 9.0;

    let is_colibre = matches!(req.preset, SwiftPresetId::Colibre);
    let log_t_vir = (t500c_kev * 1.16045e7).clamp(1e5, 2e8).log10();
    let log_t_agn = req.agn_delta_t_log10;

    // Feedback hot gas weight scales with AGN/SN coupling and jet mode.
    let jet_hot_boost = match req.agn_mode {
        AgnMode::Thermal => 1.0,
        AgnMode::KineticJet => 1.45,
    };
    let w_whim = 0.34;
    let w_cool = if is_colibre { 0.16 } else { 0.13 };
    let w_sf = if is_colibre { 0.07 } else { 0.09 };
    let w_fb = (0.06 * req.agn_feedback_scale * jet_hot_boost + 0.02 * req.sn_feedback_scale)
        .clamp(0.02, 0.28);

    let k = phase_static_kernels();
    let (p_sf_unit, sum_sf_unit) = if is_colibre {
        (&k.p_sf_unit_colibre, k.sum_sf_unit_colibre)
    } else {
        (&k.p_sf_unit_std, k.sum_sf_unit_std)
    };

    let mut grid = vec![0.0_f64; PHASE_NX * PHASE_NY];
    let mut grand_total = 0.0_f64;
    let sum_igm = k.sum_igm;
    let sum_cool = w_cool * k.sum_cool_unit;
    let sum_sf = w_sf * sum_sf_unit;
    let mut sum_whim = 0.0_f64;
    let mut sum_fb = 0.0_f64;

    const INV_065: f64 = 1.0 / 0.65;
    const INV_042: f64 = 1.0 / 0.42;
    let w_sn = 0.35 * w_fb;
    let w_agn = 0.65 * w_fb;

    for iy in 0..PHASE_NY {
        let log_t = k.log_t_y[iy];
        let d_vir = (log_t - log_t_vir) * INV_065;
        let wy_whim = w_whim * (-0.5 * d_vir * d_vir).exp();
        let wy_sn = w_sn * k.ey_sn[iy];
        let d_agn = (log_t - log_t_agn) * INV_042;
        let wy_agn = w_agn * (-0.5 * d_agn * d_agn).exp();
        let row_offset = iy * PHASE_NX;

        for ix in 0..PHASE_NX {
            let idx = row_offset + ix;
            let p_igm = k.p_igm[idx];
            let p_whim = wy_whim * k.ex_whim[ix];
            let p_cool = w_cool * k.p_cool_unit[idx];
            let p_sf = w_sf * p_sf_unit[idx];
            let p_fb = wy_sn * k.ex_sn[ix] + wy_agn * k.ex_agn[ix];

            let total_cell = (p_igm + p_whim + p_cool + p_sf + p_fb).max(0.0);
            grid[idx] = total_cell;
            grand_total += total_cell;
            sum_whim += p_whim;
            sum_fb += p_fb;
        }
    }

    let inv_total = if grand_total > 0.0 && grand_total.is_finite() {
        1.0 / grand_total
    } else {
        1.0
    };
    let mut max_cell = 0.0_f64;
    for cell in &mut grid {
        *cell *= inv_total;
        if *cell > max_cell {
            max_cell = *cell;
        }
    }

    let breakdown_sum = (sum_igm + sum_whim + sum_cool + sum_sf + sum_fb).max(1e-12);
    let breakdown = PhaseBreakdown {
        igm_frac: sum_igm / breakdown_sum,
        whim_icm_frac: sum_whim / breakdown_sum,
        cool_ism_frac: sum_cool / breakdown_sum,
        sf_eos_frac: sum_sf / breakdown_sum,
        feedback_hot_frac: sum_fb / breakdown_sum,
    };

    GasPhaseDiagram {
        nx: PHASE_NX,
        ny: PHASE_NY,
        log_nh_min,
        log_nh_max,
        log_t_min,
        log_t_max,
        mass_fraction_grid: grid,
        max_cell_fraction: max_cell,
        breakdown,
    }
}

/// Generate a reproducible, injection-safe `run_swiftsimio.py` analysis script.
pub fn generate_swiftsimio_script(req: &SwiftToolkitRequest) -> String {
    let snap_id = sanitize_identifier(&req.snapshot_id, "flamingo_0077");
    let cat_id = sanitize_identifier(&req.catalog_id, "soap_halo_properties_0077");
    let preset_tag = req.preset.as_str();
    let agn_tag = req.agn_mode.as_str();

    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine Export: SWIFT / swiftsimio Cosmological SPH Analysis
Preset: {preset_label} ({preset_tag}) | AGN Mode: {agn_tag}
References: Schaller et al. (2024, MNRAS 530, 2378); Borrow & Borrisov (2020, JOSS 5, 2430)
"""

import numpy as np
import unyt
import swiftsimio as sw
from swiftsimio.visualisation.projection import project_gas

SNAPSHOT_PATH = "{snap_id}.hdf5"
CATALOG_PATH = "{cat_id}.hdf5"
TARGET_LOG_M500C = {log_m500c:.3}
# Optional explicit (x, y, z) halo center in Mpc; None resolves from SOAP/VELOCIraptor catalog.
TARGET_HALO_CENTER_MPC = None
BOX_SIZE_CMPC = {box_cmpc:.2}
LOG_MGAS_MSUN = {log_mgas:.2}
REDSHIFT = {z:.4}


def _read_h5_dataset_in_units(fh, dset_path, target_unit, fallback_unit_attr, cgs_base_unit):
    dset = fh[dset_path]
    arr = np.asarray(dset[:], dtype=np.float64)
    conv_cgs = dset.attrs.get("Conversion factor to CGS (not including cosmological corrections)")
    if conv_cgs is not None:
        a_scale = 1.0
        a_exp = dset.attrs.get("a-scale exponent")
        if a_exp is not None and "Header" in fh and "Scale-factor" in fh["Header"].attrs:
            a_val = float(np.atleast_1d(fh["Header"].attrs["Scale-factor"])[0])
            a_scale = a_val ** float(np.atleast_1d(a_exp)[0])
        factor = float(np.atleast_1d(conv_cgs)[0]) * a_scale
        return unyt.unyt_array(arr * factor, cgs_base_unit).to(target_unit)
    if "Units" in fh and fallback_unit_attr in fh["Units"].attrs:
        unit_cgs = float(np.atleast_1d(fh["Units"].attrs[fallback_unit_attr])[0])
        return unyt.unyt_array(arr * unit_cgs, cgs_base_unit).to(target_unit)
    return unyt.unyt_array(arr, target_unit)


def load_soap_catalog_and_target_center(catalog_path, target_log_m500c):
    """Load SOAP/VELOCIraptor halo masses (Msun) and select the halo closest to target_log_m500c."""
    # Prefer swiftsimio unit-aware SOAP reader when supported, falling back to h5py + HDF5 unit metadata.
    try:
        cat = sw.load(catalog_path)
        so = getattr(cat, "spherical_overdensity_500_crit", None)
        if so is not None:
            m500c = so.total_mass.to("Msun")
            mgas = so.gas_mass.to("Msun")
            mstar = so.stellar_mass.to("Msun")
            centres = None
            if hasattr(cat, "input_halos") and hasattr(cat.input_halos, "halo_centre"):
                centres = cat.input_halos.halo_centre.to("Mpc")
            elif hasattr(so, "centre_of_mass"):
                centres = so.centre_of_mass.to("Mpc")
            center_mpc = None
            pos = m500c.value > 0.0
            if centres is not None and np.any(pos):
                valid_idx = np.flatnonzero(pos)
                best = valid_idx[int(np.argmin(np.abs(np.log10(m500c.value[valid_idx]) - target_log_m500c)))]
                center_mpc = [unyt.unyt_quantity(float(v), "Mpc") for v in centres[best].value]
            return center_mpc, m500c, mgas, mstar
    except Exception:
        pass

    try:
        import h5py
        with h5py.File(catalog_path, "r") as fh:
            m500c = _read_h5_dataset_in_units(fh, "SO/500_crit/TotalMass", "Msun", "Unit mass in cgs (U_M)", "g")
            mgas = _read_h5_dataset_in_units(fh, "SO/500_crit/GasMass", "Msun", "Unit mass in cgs (U_M)", "g")
            mstar = _read_h5_dataset_in_units(fh, "SO/500_crit/StellarMass", "Msun", "Unit mass in cgs (U_M)", "g")
            centres = None
            for cpath in ("InputHalos/HaloCentre", "SO/500_crit/CentreOfMass", "BoundSubhalo/CentreOfMass"):
                if cpath in fh:
                    centres = _read_h5_dataset_in_units(fh, cpath, "Mpc", "Unit length in cgs (U_L)", "cm")
                    break
            center_mpc = None
            pos = m500c.value > 0.0
            if centres is not None and np.any(pos):
                valid_idx = np.flatnonzero(pos)
                best = valid_idx[int(np.argmin(np.abs(np.log10(m500c.value[valid_idx]) - target_log_m500c)))]
                center_mpc = [unyt.unyt_quantity(float(v), "Mpc") for v in centres[best].value]
            return center_mpc, m500c, mgas, mstar
    except Exception as exc:
        print(f"SOAP/VELOCIraptor catalog lookup skipped: {{exc}}")
        return None, None, None, None


def main():
    # 1. Resolve target halo center from SOAP/VELOCIraptor catalog (or explicit override / box midpoint fallback)
    catalog_center, m500c_msun, mgas_msun, mstar_msun = load_soap_catalog_and_target_center(
        CATALOG_PATH, TARGET_LOG_M500C
    )

    mask = sw.mask(SNAPSHOT_PATH)
    boxsize = mask.metadata.boxsize
    boxsize_mpc = [float(v) for v in np.atleast_1d(boxsize.to("Mpc").value)]
    print(f"Snapshot boxsize (Mpc): {{boxsize_mpc}} (configured {{BOX_SIZE_CMPC:.1f}} cMpc)")
    half_width = unyt.unyt_quantity(2.0, "Mpc").to(boxsize.units)
    if TARGET_HALO_CENTER_MPC is not None:
        center = [unyt.unyt_quantity(float(c), "Mpc").to(boxsize.units) for c in TARGET_HALO_CENTER_MPC]
    elif catalog_center is not None:
        center = [c.to(boxsize.units) for c in catalog_center]
    else:
        print("Falling back to simulation box midpoint for spatial mask.")
        center = [0.5 * boxsize[0], 0.5 * boxsize[1], 0.5 * boxsize[2]]

    # Restrict to a 4 Mpc sub-region centered on the selected target halo
    load_region = [[c - half_width, c + half_width] for c in center]
    mask.constrain_spatial(load_region)
    data = sw.load(SNAPSHOT_PATH, mask=mask)

    # 2. Extract gas phase diagram (n_H [cm^-3] vs T [K])
    n_h = data.gas.densities.to("g/cm**3") / unyt.mh
    temp_k = data.gas.temperatures.to("K")
    masses_msun = data.gas.masses.to("Msun")

    hist, xedges, yedges = np.histogram2d(
        np.log10(np.clip(n_h.value, 1e-8, 1e4)),
        np.log10(np.clip(temp_k.value, 10.0, 1e10)),
        bins=(64, 64),
        range=[[-7.0, 3.0], [1.5, 9.0]],
        weights=masses_msun.value,
    )
    hist /= np.maximum(hist.sum(), 1.0)
    print(f"Loaded {{len(masses_msun)}} gas particles at z={{data.metadata.redshift:.4f}}")
    print(f"Peak phase-space cell mass fraction: {{hist.max():.4f}}")

    # 3. Project gas surface density map using SPHENIX SPH kernel
    gas_map = project_gas(
        data,
        resolution=512,
        project="masses",
        parallel=True,
    )
    print(f"Projected gas map shape: {{gas_map.shape}}, max={{gas_map.max():.3e}}")

    # 4. SOAP / VELOCIraptor halo baryon fraction f_b(<R500c) in Msun units
    m_min_resolved = 100.0 * (10.0 ** LOG_MGAS_MSUN)
    if m500c_msun is not None and mgas_msun is not None and mstar_msun is not None:
        m_cut = max(10.0 ** (TARGET_LOG_M500C - 0.15), m_min_resolved)
        sel = m500c_msun.to("Msun").value > m_cut
        if np.any(sel):
            fb = (mgas_msun.to("Msun").value[sel] + mstar_msun.to("Msun").value[sel]) / np.maximum(
                m500c_msun.to("Msun").value[sel], 1e-30
            )
            print(
                f"Median f_b(<R500c) for resolved halos > {{m_cut:.2e}} Msun "
                f"(N={{int(np.sum(sel))}}): {{np.median(fb):.4f}}"
            )
        else:
            print(f"No resolved halos found with M500c > {{m_cut:.2e}} Msun")


if __name__ == "__main__":
    main()
"#,
        preset_label = req.preset.label(),
        preset_tag = preset_tag,
        agn_tag = agn_tag,
        snap_id = snap_id,
        cat_id = cat_id,
        log_m500c = req.log_m500c_msun,
        box_cmpc = req.box_size_cmpc,
        log_mgas = req.log_mgas_msun,
        z = req.redshift,
    )
}

/// Generate a reproducible, injection-safe SWIFT `swift_params.yml` configuration snippet.
pub fn generate_swift_params_yml(req: &SwiftToolkitRequest) -> String {
    let snap_id = sanitize_identifier(&req.snapshot_id, "flamingo_0077");
    let agn_delta_t_k = 10.0_f64.powf(req.agn_delta_t_log10);
    let jet_vel_kms = match req.agn_mode {
        AgnMode::Thermal => 0.0,
        AgnMode::KineticJet => 2000.0 * req.agn_feedback_scale.sqrt(),
    };
    let agn_coupling = 0.015 * req.agn_feedback_scale;
    let sn_f_e_max = (3.0 * req.sn_feedback_scale).clamp(0.3, 6.0);
    let sn_f_e_min = (0.3 * req.sn_feedback_scale).clamp(0.05, 1.5);
    let eos_floor_k = if matches!(req.preset, SwiftPresetId::Colibre) {
        10.0
    } else {
        8000.0
    };
    let mgas_msun = 10.0_f64.powf(req.log_mgas_msun);

    format!(
        r#"# HaloSight Dual-Engine Export: SWIFT Parameter File ({preset_label})
# Reference: Schaller et al. (2024), MNRAS, 530, 2378

MetaData:
  run_name: {snap_id}

SimulationBox:
  box_size_cMpc: {box_cmpc:.2}
  gas_particle_mass_Msun: {mgas_msun:.4e}

Cosmology:
  h: {h:.4}
  a_begin: 0.0078125
  a_end: {a_end:.6}
  Omega_cdm: {omega_cdm:.4}
  Omega_lambda: {omega_l:.4}
  Omega_b: {omega_b:.4}

SPH:
  resolution_eta: 1.2348
  h_min_ratio: 0.01
  CFL_condition: 0.2
  minimal_temperature: {eos_floor_k:.1}
  viscosity_alpha: 0.1
  viscosity_alpha_max: 2.0
  diffusion_alpha: 0.0
  diffusion_alpha_max: 1.0

EAGLEFeedback:
  use_SNII_feedback: 1
  SNII_delta_T_K: 3.16228e7
  SNII_energy_fraction_min: {sn_f_e_min:.3}
  SNII_energy_fraction_max: {sn_f_e_max:.3}
  use_SNIa_feedback: 1
  use_AGB_enrichment: 1

SWIFTBlackHoles:
  AGN_feedback_mode: {agn_mode}
  AGN_delta_T_K: {agn_delta_t_k:.4e}
  AGN_coupling_efficiency: {agn_coupling:.4}
  AGN_jet_velocity_km_p_s: {jet_vel_kms:.1}

Snapshots:
  basename: {snap_id}
  compression: 4
  scale_factor_first: 0.1
  time_first: 0.1
  delta_time: 1.05
"#,
        preset_label = req.preset.label(),
        snap_id = snap_id,
        h = HUBBLE_H,
        a_end = 1.0 / (1.0 + req.redshift),
        omega_cdm = OMEGA_M - OMEGA_B,
        omega_l = OMEGA_LAMBDA,
        omega_b = OMEGA_B,
        eos_floor_k = eos_floor_k,
        sn_f_e_min = sn_f_e_min,
        sn_f_e_max = sn_f_e_max,
        agn_mode = req.agn_mode.as_str(),
        agn_delta_t_k = agn_delta_t_k,
        agn_coupling = agn_coupling,
        jet_vel_kms = jet_vel_kms,
        box_cmpc = req.box_size_cmpc,
        mgas_msun = mgas_msun,
    )
}

/// Generate BibTeX citations for SWIFT, swiftsimio, and the active simulation suite.
pub fn generate_swift_bibtex(preset: SwiftPresetId) -> String {
    let suite_bib = match preset {
        SwiftPresetId::EagleXl => {
            r#"@article{Schaye2015EAGLE,
  author  = {Schaye, Joop and Crain, Robert A. and Bower, Richard G. and others},
  title   = {The EAGLE project: simulating the evolution and assembly of galaxies and their environments},
  journal = {MNRAS},
  year    = {2015},
  volume  = {446},
  pages   = {521--554},
  doi     = {10.1093/mnras/stu2058}
}"#
        }
        SwiftPresetId::Colibre => {
            r#"@article{Ploeckinger2020COLIBRE,
  author  = {Ploeckinger, Sylvia and Schaye, Joop},
  title   = {Radiative cooling rates, ion fractions, and particle densities for the COLIBRE cosmological simulations},
  journal = {MNRAS},
  year    = {2020},
  volume  = {497},
  pages   = {4857--4883},
  doi     = {10.1093/mnras/staa2172}
}"#
        }
        SwiftPresetId::FlamingoL1M8
        | SwiftPresetId::FlamingoL2p8M9
        | SwiftPresetId::FlamingoJetFgasM8 => {
            r#"@article{Schaye2023FLAMINGO,
  author  = {Schaye, Joop and Kugel, Roi and Schaller, Matthieu and others},
  title   = {The FLAMINGO project: cosmological hydrodynamical simulations for large-scale structure and galaxy cluster surveys},
  journal = {MNRAS},
  year    = {2023},
  volume  = {526},
  pages   = {4978--5020},
  doi     = {10.1093/mnras/stad2419}
}"#
        }
    };

    format!(
        r#"@article{{Schaller2024SWIFT,
  author  = {{Schaller, Matthieu and Borrow, Josh and Draper, Peter W. and Ivkovic, Mladen and McAlpine, Stuart and Vandenbroucke, Bert and Bah{{\'e}}, Yannick and Chaikin, Evgenii and Chalk, Aidan B. G. and Chan, Tsang Keung and Correa, Camila and van Daalen, Marcel and Elbers, Willem and Gonnet, Pedro and Hausammann, Lo{{\"i}}c and Helly, John and Hu{{\v{{s}}}}ko, Filip and Kegerreis, Jacob A. and Nobels, Folkert S. J. and Ploeckinger, Sylvia and Revaz, Yves and Roper, William J. and Ruiz-Bonilla, Sergio and Sandnes, Thomas D. and Uyttenhove, Yolan and Willis, James S. and Xiang, Zhen}},
  title   = {{SWIFT: A modern highly-parallel gravity and smoothed particle hydrodynamics solver for astrophysical and cosmological applications}},
  journal = {{MNRAS}},
  year    = {{2024}},
  volume  = {{530}},
  number  = {{2}},
  pages   = {{2378--2419}},
  doi     = {{10.1093/mnras/stae922}}
}}

@article{{Borrow2020swiftsimio,
  author  = {{Borrow, Josh and Borrisov, Alexei}},
  title   = {{swiftsimio: A Python library for reading SWIFT data}},
  journal = {{Journal of Open Source Software}},
  year    = {{2020}},
  volume  = {{5}},
  number  = {{52}},
  pages   = {{2430}},
  doi     = {{10.21105/joss.02430}}
}}

{suite_bib}
"#
    )
}

/// Run the native Rust SWIFT / swiftsimio cosmological SPH analysis engine.
pub fn run_swift_toolkit(req: &SwiftToolkitRequest) -> Result<SwiftToolkitResult, String> {
    validate_request(req)?;

    let snap_id = sanitize_identifier(&req.snapshot_id, "flamingo_0077");
    let cat_id = sanitize_identifier(&req.catalog_id, "soap_halo_properties_0077");

    let r500c_kpc = compute_r500c_kpc(req.log_m500c_msun, req.redshift);
    let t500c_kev = compute_t500c_kev(req.log_m500c_msun, req.redshift);
    let baryon_cache = HaloBaryonCache::new(req.redshift, req);
    let (target_f_gas, target_f_star, target_f_baryon) = baryon_cache.eval(req.log_m500c_msun);

    let static_curves = swift_static_curves();

    // 1. Halo baryon fraction curve f_b(<R500c) across 10^11.5 .. 10^15.3 M_sun
    let n_mass = static_curves.obs_fgas_curve.len();
    let mut baryon_fraction_curve = Vec::with_capacity(n_mass);
    let d_log_m = (15.3 - 11.5) / ((n_mass - 1) as f64);
    let inv_cosmic_f_baryon = 1.0 / COSMIC_F_BARYON;
    for (i, &f_gas_obs_fiducial) in static_curves.obs_fgas_curve.iter().enumerate() {
        let log_m = 11.5 + (i as f64) * d_log_m;
        let (f_gas, f_star, f_baryon) = baryon_cache.eval(log_m);
        baryon_fraction_curve.push(BaryonFractionPoint {
            log_m500c_msun: log_m,
            f_gas,
            f_star,
            f_baryon,
            f_gas_obs_fiducial,
            f_baryon_cosmic_ratio: (f_baryon * inv_cosmic_f_baryon).clamp(0.0, 1.0),
        });
    }

    // 2. Cumulative radial baryon fraction profile f_b(<r/R500c) for target halo
    let mut radial_baryon_profile = Vec::with_capacity(static_curves.radial_shapes.len());
    for &(r_over_r500c, gas_shape, star_shape) in &static_curves.radial_shapes {
        let f_gas_cum = (target_f_gas * gas_shape).clamp(0.0, COSMIC_F_BARYON - 0.001);
        let f_star_cum = (target_f_star * star_shape)
            .clamp(0.0, (COSMIC_F_BARYON - f_gas_cum).max(0.0));
        let f_baryon_cum = (f_gas_cum + f_star_cum).min(COSMIC_F_BARYON);
        radial_baryon_profile.push(RadialBaryonPoint {
            r_over_r500c,
            f_gas_cum,
            f_star_cum,
            f_baryon_cum,
        });
    }

    // 3. Galaxy Stellar Mass Function (GSMF) over log10(M_star/M_sun) in [8.0, 12.2]
    let jet_knee_shift = match req.agn_mode {
        AgnMode::Thermal => 0.0,
        AgnMode::KineticJet => -0.14,
    };
    let log_m_knee = (10.74
        - 0.12 * (req.agn_feedback_scale - 1.0)
        + jet_knee_shift
        - 0.05 * req.redshift.min(4.0))
    .clamp(10.1, 11.2);
    let z_phi_scale = (1.0 + 0.35 * req.redshift).powf(-1.25);
    let phi1 = 3.2e-3 * z_phi_scale * (1.0 / (0.85 + 0.15 * req.agn_feedback_scale));
    let phi2 = 0.78e-3 * z_phi_scale * (1.0 / (0.65 + 0.35 * req.sn_feedback_scale));
    let alpha1 = -0.45;
    let alpha2 = (-1.48 + 0.16 * (req.sn_feedback_scale - 1.0)).clamp(-1.75, -1.10);

    let n_gsmf = static_curves.gsmf_obs_log_phi.len();
    let mut gsmf = Vec::with_capacity(n_gsmf);
    let d_mstar = (12.2 - 8.0) / ((n_gsmf - 1) as f64);
    for (i, &log_phi_obs) in static_curves.gsmf_obs_log_phi.iter().enumerate() {
        let log_mstar = 8.0 + (i as f64) * d_mstar;
        let log_phi_model =
            double_schechter_log_phi(log_mstar, log_m_knee, phi1, alpha1, phi2, alpha2);
        gsmf.push(GsmfPoint {
            log_mstar_msun: log_mstar,
            log_phi_model,
            log_phi_obs,
        });
    }

    // 4. Cosmic SFRD(z) history across z in [0, 10] and integrated stellar mass density
    let n_z = 51usize;
    let mut sfrd_history = Vec::with_capacity(n_z);
    let mut peak_sfrd = 0.0_f64;
    let mut peak_z = 2.0_f64;
    let mut rho_star_msun_cmpc3 = 0.0_f64;
    let return_fraction = 0.41; // Chabrier (2003) IMF stellar mass return fraction
    let sfrd_mod = SfrdModCache::new(req);
    let dz_step = 10.0 / ((n_z - 1) as f64);
    let rho_step_scale = 1.0e9 * dz_step * (1.0 - return_fraction);
    let mut prev_sfrd_model = 0.0_f64;

    for i in 0..n_z {
        let z = (i as f64) * dz_step;
        let sfrd_md14 = static_curves.sfrd_md14[i];
        let sfrd_model = sfrd_mod.apply(z, sfrd_md14);
        if sfrd_model > peak_sfrd {
            peak_sfrd = sfrd_model;
            peak_z = z;
        }
        sfrd_history.push(SfrdPoint {
            redshift: z,
            sfrd_model,
            sfrd_md14,
        });
        if i > 0 {
            let sfrd_mid = 0.5 * (sfrd_model + prev_sfrd_model);
            // sfrd [M_sun/yr/cMpc^3] * dt_dz [Gyr] * 1e9 [yr/Gyr] * (1 - R)
            rho_star_msun_cmpc3 += sfrd_mid * static_curves.dt_dz_mid[i - 1] * rho_step_scale;
        }
        prev_sfrd_model = sfrd_model;
    }

    // 5. Gas-phase diagram
    let phase_diagram = build_gas_phase_diagram(req, t500c_kev);

    let agn_jet_velocity_kms = match req.agn_mode {
        AgnMode::Thermal => 0.0,
        AgnMode::KineticJet => 2000.0 * req.agn_feedback_scale.sqrt(),
    };

    let n_gas_particles_r500c =
        (target_f_gas * 10.0_f64.powf(req.log_m500c_msun - req.log_mgas_msun)).max(0.0);
    let gsmf_completeness_log10 = (req.log_mgas_msun + 2.0).clamp(6.0, 12.2);
    let box_volume_cmpc3 = req.box_size_cmpc.powi(3);

    let kpi = SwiftKpiSummary {
        r500c_kpc,
        t500c_kev,
        target_f_gas_500c: target_f_gas,
        target_f_star_500c: target_f_star,
        target_f_baryon_500c: target_f_baryon,
        cosmic_f_baryon: COSMIC_F_BARYON,
        baryon_retention_pct: (100.0 * target_f_baryon * inv_cosmic_f_baryon).clamp(0.0, 100.0),
        sfrd_at_z: sfrd_mod.apply(req.redshift, madau_dickinson_sfrd(req.redshift)),
        sfrd_peak_z: peak_z,
        log_rho_star_z0_msun_cmpc3: rho_star_msun_cmpc3.max(1.0).log10(),
        gsmf_mstar_knee_log10: log_m_knee,
        agn_jet_velocity_kms,
        n_gas_particles_r500c,
        gsmf_completeness_log10,
        box_volume_cmpc3,
    };

    Ok(SwiftToolkitResult {
        engine_mode: default_engine_mode(),
        preset: req.preset,
        preset_label: req.preset.label().to_string(),
        hydro_scheme: req.preset.hydro_scheme().to_string(),
        agn_mode: req.agn_mode,
        agn_mode_label: req.agn_mode.label().to_string(),
        redshift: req.redshift,
        log_m500c_msun: req.log_m500c_msun,
        box_size_cmpc: req.box_size_cmpc,
        log_mgas_msun: req.log_mgas_msun,
        snapshot_id: snap_id,
        catalog_id: cat_id,
        kpi,
        baryon_fraction_curve,
        radial_baryon_profile,
        gsmf,
        sfrd_history,
        phase_diagram,
        run_swiftsimio_py: generate_swiftsimio_script(req),
        swift_params_yml: generate_swift_params_yml(req),
        bibtex: generate_swift_bibtex(req.preset),
    })
}

#[derive(Debug, Deserialize)]
struct PySwiftProbeOutput {
    swiftsimio: Option<String>,
    velociraptor: Option<String>,
    unyt: Option<String>,
}

fn fallback_native_bridge_status(
    swift_binary_available: bool,
    swift_binary_name: Option<String>,
) -> SwiftBridgeStatus {
    SwiftBridgeStatus {
        native_engine: "cgs-core::swift_toolkit (Rust)".to_string(),
        native_available: true,
        python_available: false,
        swiftsimio_available: false,
        swiftsimio_version: None,
        velociraptor_available: false,
        velociraptor_version: None,
        unyt_available: false,
        unyt_version: None,
        swift_binary_available,
        swift_binary_name,
        external_bridge_ready: false,
        install_command: "pip install swiftsimio".to_string(),
    }
}

fn is_swift_language_compiler_banner(banner: &str) -> bool {
    let lower = banner.to_ascii_lowercase();
    lower.contains("apple swift")
        || lower.contains("swiftlang")
        || lower.contains("swift-driver")
        || lower.contains("swift.org")
        || lower.contains("target:")
        || lower.contains("xcode-select")
}

fn is_cosmological_swift_banner(banner: &str) -> bool {
    let lower = banner.to_ascii_lowercase();
    lower.contains("swiftsim")
        || lower.contains("cosmolog")
        || lower.contains("hydrodynam")
        || lower.contains("swift - ")
}

fn probe_swift_version_banner(path: &std::path::Path) -> Option<String> {
    let mut cmd = Command::new(path);
    cmd.arg("--version");
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        Duration::from_millis(750),
        4096,
        4096,
    )
    .ok()?;
    let stdout = String::from_utf8_lossy(&output.stdout);
    let stderr = String::from_utf8_lossy(&output.stderr);
    Some(format!("{stdout}\n{stderr}"))
}

/// Discover a cosmological SWIFT (`swiftsim`) binary via `SWIFT_EXE` or `PATH`,
/// rejecting the Swift programming-language compiler (e.g. Apple Swift / Swiftly).
fn probe_cosmological_swift_binary() -> Option<std::path::PathBuf> {
    // 1. Explicit SWIFT_EXE override (still reject the Swift language compiler).
    if let Ok(raw) = std::env::var("SWIFT_EXE") {
        if let Some(p) = crate::subprocess_probe::probe_external_binary_with_env(
            Some(&raw),
            std::env::var_os("PATH").as_deref(),
            &[],
        ) {
            let banner = probe_swift_version_banner(&p).unwrap_or_default();
            if !is_swift_language_compiler_banner(&banner) {
                return Some(p);
            }
        }
    }
    // 2. PATH lookup: `swift_mpi` is specific to swiftsim, whereas bare `swift`
    //    must positively identify as the cosmological simulator (not Apple/Swiftly compiler).
    if let Some(path_os) = std::env::var_os("PATH") {
        for dir in std::env::split_paths(&path_os) {
            for bin in ["swift_mpi", "swift"] {
                let cand = dir.join(bin);
                if !crate::subprocess_probe::is_executable_file(&cand) {
                    continue;
                }
                let banner = probe_swift_version_banner(&cand).unwrap_or_default();
                if is_swift_language_compiler_banner(&banner) {
                    continue;
                }
                if bin == "swift" && !is_cosmological_swift_banner(&banner) {
                    continue;
                }
                return Some(cand);
            }
        }
    }
    None
}

fn apply_python_env_isolation(cmd: &mut Command, isolate_managed: bool) {
    if isolate_managed {
        for var in [
            "PYTHONPATH",
            "PYTHONHOME",
            "PYTHONSTARTUP",
            "PYTHONUSERBASE",
        ] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
}

/// Spawn a read-only probe subprocess with a hard timeout, killing and reaping the child on timeout.
pub fn run_bounded_probe_command(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<String> {
    run_bounded_probe_command_isolated(program, args, timeout, false)
}

fn run_bounded_probe_command_isolated(
    program: &str,
    args: &[&str],
    timeout: Duration,
    isolate_managed: bool,
) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    apply_python_env_isolation(&mut cmd, isolate_managed);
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
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn push_env_root_candidates(candidates: &mut Vec<(String, bool)>, env_var: &str) {
    let Ok(root) = std::env::var(env_var) else {
        return;
    };
    let trimmed = root.trim();
    if trimmed.is_empty() {
        return;
    }
    let root_path = std::path::Path::new(trimmed);
    for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
        let py = root_path.join(rel);
        if py.is_file() {
            candidates.push((py.to_string_lossy().into_owned(), false));
        }
    }
}

fn default_env_cache_key() -> String {
    let cgs_py = std::env::var("CGS_PYTHON").unwrap_or_default();
    let cgs_env = std::env::var("CGS_PYTHON_ENV").unwrap_or_default();
    let venv = std::env::var("VIRTUAL_ENV").unwrap_or_default();
    let conda = std::env::var("CONDA_PREFIX").unwrap_or_default();
    format!("{cgs_py}|{cgs_env}|{venv}|{conda}")
}

/// Probe local compiled `swift` binary (`SWIFT_EXE` or `PATH`) and local Python for
/// `swiftsimio`, `velociraptor`, and `unyt` (cached 60s per interpreter/env key, timeout <= 2.5s),
/// honoring `preferred` (e.g. managed `cgm` env) or `CGS_PYTHON` / active venv.
/// Strictly NEVER exposes `sys.executable` or any host filesystem paths.
pub fn detect_swift_bridge_status_for_python(
    preferred: Option<(&str, bool)>,
    cache_key: Option<&str>,
    force_refresh: bool,
) -> SwiftBridgeStatus {
    let base_key = cache_key
        .map(str::to_string)
        .unwrap_or_else(default_env_cache_key);
    let swift_exe_key = std::env::var("SWIFT_EXE").unwrap_or_default();
    let path_key = std::env::var("PATH").unwrap_or_default();
    let effective_key = Some(format!("{base_key}|{swift_exe_key}|{path_key}"));
    let cache = BRIDGE_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((cached_at, ref cached_key, ref status)) = *guard {
                if cached_at.elapsed() < Duration::from_secs(STATUS_CACHE_TTL_SECS)
                    && cached_key == &effective_key
                {
                    return status.clone();
                }
            }
        }
    }

    let resolved_swift = probe_cosmological_swift_binary();
    let swift_binary_available = resolved_swift.is_some();
    let swift_binary_name = resolved_swift
        .as_deref()
        .map(|p| crate::subprocess_probe::path_free_binary_label(p, "swift"));

    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"swiftsimio": pkg_ver("swiftsimio"), "velociraptor": pkg_ver("velociraptor"), "unyt": pkg_ver("unyt")}))"#;

    let mut candidates: Vec<(String, bool)> = Vec::new();
    let mut managed_only = false;
    if let Some((bin, isolate_managed)) = preferred {
        let trimmed = bin.trim();
        if !trimmed.is_empty() {
            candidates.push((trimmed.to_string(), isolate_managed));
            if isolate_managed {
                // Managed `cgm` env is installed: probe only that isolated venv so status matches
                // what `upstream_mcmc_sim_worker.py` executes.
                managed_only = true;
            }
        }
    }
    if !managed_only {
        if let Ok(py) = std::env::var("CGS_PYTHON") {
            let trimmed = py.trim();
            if !trimmed.is_empty() {
                candidates.push((trimmed.to_string(), false));
            }
        }
        push_env_root_candidates(&mut candidates, "CGS_PYTHON_ENV");
        push_env_root_candidates(&mut candidates, "VIRTUAL_ENV");
        push_env_root_candidates(&mut candidates, "CONDA_PREFIX");
        candidates.push(("python3".to_string(), false));
        candidates.push(("python".to_string(), false));
    }

    let mut seen: Vec<(String, bool)> = Vec::with_capacity(candidates.len());
    for entry in candidates {
        if !seen.iter().any(|s| s == &entry) {
            seen.push(entry);
        }
    }

    let deadline = Instant::now() + Duration::from_millis(PROBE_TIMEOUT_MS);
    let mut parsed_probe: Option<PySwiftProbeOutput> = None;
    for (bin, isolate_managed) in &seen {
        let remaining = deadline.saturating_duration_since(Instant::now());
        if remaining.is_zero() {
            break;
        }
        let raw = run_bounded_probe_command_isolated(
            bin,
            &["-I", "-c", PROBE_CODE],
            remaining,
            *isolate_managed,
        );
        if let Some(p) = raw.and_then(|s| serde_json::from_str::<PySwiftProbeOutput>(&s).ok()) {
            parsed_probe = Some(p);
            break;
        }
    }

    let status = match parsed_probe {
        Some(p) => {
            let swiftsimio_version = sanitize_version_string(p.swiftsimio);
            let velociraptor_version = sanitize_version_string(p.velociraptor);
            let unyt_version = sanitize_version_string(p.unyt);
            let swiftsimio_available = swiftsimio_version.is_some();
            let velociraptor_available = velociraptor_version.is_some();
            let unyt_available = unyt_version.is_some();
            SwiftBridgeStatus {
                native_engine: "cgs-core::swift_toolkit (Rust)".to_string(),
                native_available: true,
                python_available: true,
                swiftsimio_available,
                swiftsimio_version,
                velociraptor_available,
                velociraptor_version,
                unyt_available,
                unyt_version,
                swift_binary_available,
                swift_binary_name,
                external_bridge_ready: swiftsimio_available && unyt_available,
                install_command: "pip install swiftsimio".to_string(),
            }
        }
        None => fallback_native_bridge_status(swift_binary_available, swift_binary_name),
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), effective_key, status.clone()));
    }
    status
}

/// Probe local Python for `swiftsimio`, `velociraptor`, and `unyt` (cached 60s, timeout <= 2.5s).
/// Strictly NEVER exposes `sys.executable` or any host filesystem paths.
pub fn detect_swift_bridge_status() -> SwiftBridgeStatus {
    detect_swift_bridge_status_for_python(None, None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn baryon_fraction_respects_cosmic_conservation_and_monotonicity() {
        for preset in [
            SwiftPresetId::EagleXl,
            SwiftPresetId::Colibre,
            SwiftPresetId::FlamingoL1M8,
            SwiftPresetId::FlamingoL2p8M9,
            SwiftPresetId::FlamingoJetFgasM8,
        ] {
            let req = SwiftToolkitRequest::from_preset(preset);
            let res = run_swift_toolkit(&req).expect("preset should succeed");
            for pt in &res.baryon_fraction_curve {
                assert!(pt.f_gas >= 0.0 && pt.f_gas.is_finite());
                assert!(pt.f_star >= 0.0 && pt.f_star.is_finite());
                assert!((pt.f_gas + pt.f_star - pt.f_baryon).abs() < 1e-12);
                assert!(
                    pt.f_baryon <= COSMIC_F_BARYON + 1e-12,
                    "f_b exceeded cosmic Omega_b/Omega_m for {:?}",
                    preset
                );
            }
            // Cluster-scale halos retain more gas than group-scale halos
            let first = res.baryon_fraction_curve.first().unwrap();
            let last = res.baryon_fraction_curve.last().unwrap();
            assert!(
                last.f_gas > first.f_gas,
                "massive clusters should retain higher f_gas than low-mass halos"
            );
        }
    }

    #[test]
    fn flamingo_jet_agn_suppresses_cluster_gas_fraction_relative_to_fiducial() {
        let fid = run_swift_toolkit(&SwiftToolkitRequest::from_preset(
            SwiftPresetId::FlamingoL1M8,
        ))
        .unwrap();
        let jet = run_swift_toolkit(&SwiftToolkitRequest::from_preset(
            SwiftPresetId::FlamingoJetFgasM8,
        ))
        .unwrap();
        assert!(
            jet.kpi.target_f_gas_500c < fid.kpi.target_f_gas_500c,
            "Jet AGN (-8 sigma) must expel more gas than fiducial thermal AGN"
        );
        assert!(jet.kpi.agn_jet_velocity_kms > 1000.0);
        assert_eq!(fid.kpi.agn_jet_velocity_kms, 0.0);
    }

    #[test]
    fn phase_diagram_grid_and_breakdown_conserve_unit_mass_fraction() {
        let req = SwiftToolkitRequest::from_preset(SwiftPresetId::Colibre);
        let res = run_swift_toolkit(&req).unwrap();
        let grid_sum: f64 = res.phase_diagram.mass_fraction_grid.iter().sum();
        assert!((grid_sum - 1.0).abs() < 1e-9, "grid sum = {grid_sum}");
        assert!(res
            .phase_diagram
            .mass_fraction_grid
            .iter()
            .all(|v| v.is_finite() && *v >= 0.0));
        let b = &res.phase_diagram.breakdown;
        let b_sum = b.igm_frac + b.whim_icm_frac + b.cool_ism_frac + b.sf_eos_frac + b.feedback_hot_frac;
        assert!((b_sum - 1.0).abs() < 1e-9, "breakdown sum = {b_sum}");
    }

    #[test]
    fn sfrd_peaks_near_cosmic_noon_and_integrates_realistic_stellar_density() {
        let req = SwiftToolkitRequest::from_preset(SwiftPresetId::EagleXl);
        let res = run_swift_toolkit(&req).unwrap();
        assert!(
            res.kpi.sfrd_peak_z >= 1.2 && res.kpi.sfrd_peak_z <= 3.0,
            "cosmic noon peak_z = {}",
            res.kpi.sfrd_peak_z
        );
        // Observed z=0 cosmic stellar mass density is ~10^8.3 - 10^8.8 M_sun / cMpc^3
        assert!(
            res.kpi.log_rho_star_z0_msun_cmpc3 >= 8.0 && res.kpi.log_rho_star_z0_msun_cmpc3 <= 9.0,
            "log10(rho_star) = {}",
            res.kpi.log_rho_star_z0_msun_cmpc3
        );
    }

    #[test]
    fn gsmf_decreases_exponentially_above_knee_and_matches_observational_scale() {
        let req = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoL1M8);
        let res = run_swift_toolkit(&req).unwrap();
        let low = res.gsmf.iter().find(|p| (p.log_mstar_msun - 9.0).abs() < 0.15).unwrap();
        let knee = res.gsmf.iter().find(|p| (p.log_mstar_msun - 10.7).abs() < 0.15).unwrap();
        let high = res.gsmf.iter().find(|p| (p.log_mstar_msun - 12.0).abs() < 0.15).unwrap();
        assert!(low.log_phi_model > knee.log_phi_model);
        assert!(knee.log_phi_model > high.log_phi_model + 2.0);
    }

    #[test]
    fn rejects_nan_inf_and_out_of_bounds_parameters() {
        let req = SwiftToolkitRequest {
            redshift: f64::NAN,
            ..Default::default()
        };
        assert!(run_swift_toolkit(&req).is_err());

        let req = SwiftToolkitRequest {
            log_m500c_msun: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_swift_toolkit(&req).is_err());

        let req = SwiftToolkitRequest {
            agn_feedback_scale: -1.0,
            ..Default::default()
        };
        assert!(run_swift_toolkit(&req).is_err());

        let req = SwiftToolkitRequest {
            box_size_cmpc: 99999.0,
            ..Default::default()
        };
        assert!(run_swift_toolkit(&req).is_err());
    }

    #[test]
    fn exporters_sanitize_identifiers_against_script_and_yaml_injection() {
        let mut req = SwiftToolkitRequest::from_preset(SwiftPresetId::EagleXl);
        req.snapshot_id = "snap\"; import os; os.system('id') #".to_string();
        req.catalog_id = "cat\n  evil: true".to_string();
        let res = run_swift_toolkit(&req).unwrap();
        assert!(!res.run_swiftsimio_py.contains("os.system"));
        assert!(!res.run_swiftsimio_py.contains('\''));
        assert!(!res.swift_params_yml.contains("evil:"));
        assert!(res
            .snapshot_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(res.bibtex.contains("Schaller2024SWIFT"));
        assert!(res.bibtex.contains("Borrow2020swiftsimio"));
    }

    #[test]
    fn bounded_probe_kills_and_reaps_hung_subprocess_promptly() {
        let start = Instant::now();
        let res = run_bounded_probe_command(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            Duration::from_millis(120),
        );
        assert!(res.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < Duration::from_secs(30));
    }

    #[test]
    fn bridge_status_never_exposes_host_paths_or_executable() {
        let status = detect_swift_bridge_status();
        assert!(status.native_available);
        let serialized = serde_json::to_string(&status).unwrap();
        assert!(!serialized.contains("python_executable"));
        assert!(!serialized.contains("/usr/"));
        assert!(!serialized.contains("/home/"));
    }

    #[test]
    fn f_star_is_continuous_across_peak_mass_for_non_unit_agn_scale() {
        let mut cases = vec![SwiftToolkitRequest::from_preset(
            SwiftPresetId::FlamingoJetFgasM8,
        )];
        let mut low_agn = SwiftToolkitRequest::from_preset(SwiftPresetId::EagleXl);
        low_agn.agn_feedback_scale = 0.25;
        cases.push(low_agn);
        let mut high_agn = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoL1M8);
        high_agn.agn_feedback_scale = 2.4;
        cases.push(high_agn);

        for req in cases {
            let eps = 1e-4;
            let (_, f_star_below, _) = compute_halo_baryon_fractions(12.15 - eps, req.redshift, &req);
            let (_, f_star_at, _) = compute_halo_baryon_fractions(12.15, req.redshift, &req);
            let (_, f_star_above, _) = compute_halo_baryon_fractions(12.15 + eps, req.redshift, &req);
            assert!(
                (f_star_above - f_star_below).abs() < 1e-4,
                "discontinuity in f_star at 12.15 for agn_scale={}: below={f_star_below}, at={f_star_at}, above={f_star_above}",
                req.agn_feedback_scale
            );
            assert!((f_star_at - f_star_below).abs() < 1e-4);
            assert!((f_star_above - f_star_at).abs() < 1e-4);
        }
    }

    #[test]
    fn baryon_fraction_curve_covers_full_slider_mass_domain() {
        let req = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoL1M8);
        let res = run_swift_toolkit(&req).unwrap();
        let first = res.baryon_fraction_curve.first().unwrap();
        let last = res.baryon_fraction_curve.last().unwrap();
        assert!((first.log_m500c_msun - 11.5).abs() < 1e-9);
        assert!((last.log_m500c_msun - 15.3).abs() < 1e-9);
    }

    #[test]
    fn exported_swiftsimio_script_resolves_target_halo_converts_units_and_guards_empty_sel() {
        let req = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoJetFgasM8);
        let script = generate_swiftsimio_script(&req);
        let lookup_idx = script
            .find("load_soap_catalog_and_target_center(")
            .expect("script should resolve target halo from SOAP catalog");
        let constrain_idx = script
            .find("mask.constrain_spatial(load_region)")
            .expect("script should constrain spatial mask");
        assert!(
            lookup_idx < constrain_idx,
            "target halo catalog lookup must happen before mask.constrain_spatial"
        );
        assert!(script.contains("TARGET_HALO_CENTER_MPC"));
        assert!(script.contains("Conversion factor to CGS"));
        assert!(script.contains("Unit mass in cgs (U_M)"));
        assert!(script.contains(".to(\"Msun\")"));
        assert!(script.contains("if np.any(sel):"));
        assert!(script.contains("0.5 * boxsize[0]"));
    }

    #[test]
    fn phase_diagram_separable_gaussian_matches_reference_within_1e12() {
        for preset in [
            SwiftPresetId::Colibre,
            SwiftPresetId::EagleXl,
            SwiftPresetId::FlamingoJetFgasM8,
        ] {
            let req = SwiftToolkitRequest::from_preset(preset);
            let t500c_kev = 2.4;
            let got = build_gas_phase_diagram(&req, t500c_kev);

            // Unfactored reference 2D Gaussian evaluation
            let log_nh_min = -7.0;
            let log_nh_max = 3.0;
            let log_t_min = 1.5;
            let log_t_max = 9.0;
            let is_colibre = matches!(req.preset, SwiftPresetId::Colibre);
            let log_t_vir = (t500c_kev * 1.16045e7).clamp(1e5, 2e8).log10();
            let log_t_agn = req.agn_delta_t_log10;
            let log_t_sn = 7.5;
            let jet_hot_boost = match req.agn_mode {
                AgnMode::Thermal => 1.0,
                AgnMode::KineticJet => 1.45,
            };
            let w_igm = 0.36;
            let w_whim = 0.34;
            let w_cool = if is_colibre { 0.16 } else { 0.13 };
            let w_sf = if is_colibre { 0.07 } else { 0.09 };
            let w_fb = (0.06 * req.agn_feedback_scale * jet_hot_boost
                + 0.02 * req.sn_feedback_scale)
                .clamp(0.02, 0.28);

            let mut ref_grid = vec![0.0_f64; PHASE_NX * PHASE_NY];
            let (mut s_igm, mut s_whim, mut s_cool, mut s_sf, mut s_fb) =
                (0.0, 0.0, 0.0, 0.0, 0.0);
            for iy in 0..PHASE_NY {
                let log_t =
                    log_t_min + (iy as f64 + 0.5) * (log_t_max - log_t_min) / (PHASE_NY as f64);
                for ix in 0..PHASE_NX {
                    let log_nh = log_nh_min
                        + (ix as f64 + 0.5) * (log_nh_max - log_nh_min) / (PHASE_NX as f64);
                    let t_igm = 4.05 + 0.55 * (log_nh + 5.3);
                    let p_igm = w_igm
                        * (-0.5 * ((log_nh + 5.5) / 0.85).powi(2)
                            - 0.5 * ((log_t - t_igm) / 0.32).powi(2))
                        .exp();
                    let p_whim = w_whim
                        * (-0.5 * ((log_nh + 3.6) / 1.15).powi(2)
                            - 0.5 * ((log_t - log_t_vir) / 0.65).powi(2))
                        .exp();
                    let p_cool = w_cool
                        * (-0.5 * ((log_nh + 1.1) / 1.05).powi(2)
                            - 0.5 * ((log_t - 4.05) / 0.28).powi(2))
                        .exp();
                    let p_sf = if is_colibre {
                        let t_cold = (2.35 - 0.35 * (log_nh - 0.5)).clamp(1.6, 3.6);
                        w_sf * (-0.5 * ((log_nh - 1.1) / 0.85).powi(2)
                            - 0.5 * ((log_t - t_cold) / 0.38).powi(2))
                        .exp()
                    } else {
                        let t_eos = 3.90 + (1.0 / 3.0) * (log_nh + 1.0).max(0.0);
                        let density_gate = if log_nh >= -1.2 { 1.0 } else { 0.05 };
                        w_sf * density_gate
                            * (-0.5 * ((log_nh - 0.55) / 0.90).powi(2)
                                - 0.5 * ((log_t - t_eos) / 0.22).powi(2))
                            .exp()
                    };
                    let p_sn = 0.35
                        * w_fb
                        * (-0.5 * ((log_nh + 1.2) / 0.85).powi(2)
                            - 0.5 * ((log_t - log_t_sn) / 0.38).powi(2))
                        .exp();
                    let p_agn = 0.65
                        * w_fb
                        * (-0.5 * ((log_nh + 2.2) / 1.05).powi(2)
                            - 0.5 * ((log_t - log_t_agn) / 0.42).powi(2))
                        .exp();
                    let p_fb = p_sn + p_agn;
                    ref_grid[iy * PHASE_NX + ix] = (p_igm + p_whim + p_cool + p_sf + p_fb).max(0.0);
                    s_igm += p_igm;
                    s_whim += p_whim;
                    s_cool += p_cool;
                    s_sf += p_sf;
                    s_fb += p_fb;
                }
            }
            let total: f64 = ref_grid.iter().sum();
            let mut ref_max = 0.0_f64;
            for (g, r) in got.mass_fraction_grid.iter().zip(ref_grid.iter()) {
                let rn = r / total;
                if rn > ref_max {
                    ref_max = rn;
                }
                let rel = (g - rn).abs() / rn.abs().max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "{preset:?} grid parity failed: got {g:e} vs {rn:e} (rel {rel:e})"
                );
            }
            assert!((got.max_cell_fraction - ref_max).abs() / ref_max <= 1e-12);
            let b_sum = (s_igm + s_whim + s_cool + s_sf + s_fb).max(1e-12);
            assert!((got.breakdown.igm_frac - s_igm / b_sum).abs() <= 1e-12);
            assert!((got.breakdown.whim_icm_frac - s_whim / b_sum).abs() <= 1e-12);
            assert!((got.breakdown.cool_ism_frac - s_cool / b_sum).abs() <= 1e-12);
            assert!((got.breakdown.sf_eos_frac - s_sf / b_sum).abs() <= 1e-12);
            assert!((got.breakdown.feedback_hot_frac - s_fb / b_sum).abs() <= 1e-12);
        }
    }

    #[test]
    fn test_wave96d_swift_golden_parity() {
        // 1. T500c cbrt^2 parity vs powf(2/3)
        for &(lm, z) in &[(12.5, 0.0), (14.0, 0.5), (15.1, 1.8)] {
            let opt = compute_t500c_kev(lm, z);
            let ref_val = 2.4 * (10.0_f64.powf(lm - 14.0) * hubble_ez(z)).powf(2.0 / 3.0);
            assert!(
                (opt - ref_val).abs() <= 1e-12 * ref_val.abs().max(1e-30),
                "T500c parity mismatch: opt={opt} ref={ref_val}"
            );
        }

        // 2. Double-Schechter shared-ln_x parity vs direct powf
        for &lm in &[8.5, 10.2, 10.74, 11.8] {
            let opt = double_schechter_log_phi(lm, 10.74, 3.2e-3, -0.45, 0.78e-3, -1.48);
            let x = 10.0_f64.powf((lm - 10.74).clamp(-6.0, 2.2));
            let phi_ref = std::f64::consts::LN_10
                * (-x).exp()
                * (3.2e-3 * x.powf(0.55) + 0.78e-3 * x.powf(-0.48));
            let ref_val = phi_ref.max(1e-9).log10();
            assert!(
                (opt - ref_val).abs() <= 1e-12 * ref_val.abs().max(1.0),
                "Double-Schechter parity mismatch at logM={lm}: opt={opt} ref={ref_val}"
            );
        }

        // 3. Madau-Dickinson shared-ln parity vs direct powf
        for &z in &[0.0, 0.5, 2.0, 5.5, 10.0] {
            let opt = madau_dickinson_sfrd(z);
            let zp1 = 1.0 + z;
            let ref_val = 0.015 * zp1.powf(2.7) / (1.0 + (zp1 / 2.9).powf(5.6));
            assert!(
                (opt - ref_val).abs() <= 1e-12 * ref_val.abs().max(1e-30),
                "MD14 SFRD parity mismatch at z={z}: opt={opt} ref={ref_val}"
            );
        }

        // 4. HaloBaryonCache + radial profile + SFRD end-to-end parity
        for preset in [SwiftPresetId::FlamingoL1M8, SwiftPresetId::Colibre] {
            let req = SwiftToolkitRequest::from_preset(preset);
            let res = run_swift_toolkit(&req).unwrap();
            let cache = HaloBaryonCache::new(req.redshift, &req);
            for pt in &res.baryon_fraction_curve {
                let (fg, fs, fb) = cache.eval(pt.log_m500c_msun);
                assert!((pt.f_gas - fg).abs() <= 1e-12);
                assert!((pt.f_star - fs).abs() <= 1e-12);
                assert!((pt.f_baryon - fb).abs() <= 1e-12);
            }
            for (i, rp) in res.radial_baryon_profile.iter().enumerate() {
                let frac = (i as f64) / ((res.radial_baryon_profile.len() - 1) as f64);
                let r_ref = 0.1 * 20.0_f64.powf(frac);
                assert!((rp.r_over_r500c - r_ref).abs() <= 1e-12 * r_ref);
            }
        }
    }

    #[test]
    fn wave109h_batch70_swift_golden_parity() {
        // Verify static-cached 2D phase-diagram kernels and benchmark curves against direct
        // cell-by-cell uncached formulas to <= 1e-12 relative parity across standard and COLIBRE presets.
        for preset in [
            SwiftPresetId::FlamingoL1M8,
            SwiftPresetId::Colibre,
            SwiftPresetId::FlamingoJetFgasM8,
        ] {
            let req = SwiftToolkitRequest::from_preset(preset);
            let res = run_swift_toolkit(&req).expect("swift toolkit run must succeed");
            let t500c_kev = compute_t500c_kev(req.log_m500c_msun, req.redshift);

            // Direct uncached phase diagram reference
            let is_colibre = matches!(req.preset, SwiftPresetId::Colibre);
            let log_t_vir = (t500c_kev * 1.16045e7).clamp(1e5, 2e8).log10();
            let log_t_agn = req.agn_delta_t_log10;
            let jet_hot_boost = match req.agn_mode {
                AgnMode::Thermal => 1.0,
                AgnMode::KineticJet => 1.45,
            };
            let w_igm = 0.36;
            let w_whim = 0.34;
            let w_cool = if is_colibre { 0.16 } else { 0.13 };
            let w_sf = if is_colibre { 0.07 } else { 0.09 };
            let w_fb = (0.06 * req.agn_feedback_scale * jet_hot_boost + 0.02 * req.sn_feedback_scale)
                .clamp(0.02, 0.28);

            let dx_step = 10.0 / (PHASE_NX as f64);
            let dy_step = 7.5 / (PHASE_NY as f64);
            let mut ref_grid = vec![0.0_f64; PHASE_NX * PHASE_NY];
            let mut ref_total = 0.0_f64;
            for iy in 0..PHASE_NY {
                let log_t = 1.5 + (iy as f64 + 0.5) * dy_step;
                for ix in 0..PHASE_NX {
                    let log_nh = -7.0 + (ix as f64 + 0.5) * dx_step;
                    let t_igm = 4.05 + 0.55 * (log_nh + 5.3);
                    let p_igm = w_igm
                        * (-0.5 * ((log_nh + 5.5) / 0.85).powi(2)
                            - 0.5 * ((log_t - t_igm) / 0.32).powi(2))
                        .exp();
                    let p_whim = w_whim
                        * (-0.5 * ((log_nh + 3.6) / 1.15).powi(2)
                            - 0.5 * ((log_t - log_t_vir) / 0.65).powi(2))
                        .exp();
                    let p_cool = w_cool
                        * (-0.5 * ((log_nh + 1.1) / 1.05).powi(2)
                            - 0.5 * ((log_t - 4.05) / 0.28).powi(2))
                        .exp();
                    let p_sf = if is_colibre {
                        let t_sf = (2.35 - 0.35 * (log_nh - 0.5)).clamp(1.6, 3.6);
                        w_sf * (-0.5 * ((log_nh - 1.1) / 0.85).powi(2)
                            - 0.5 * ((log_t - t_sf) / 0.38).powi(2))
                        .exp()
                    } else {
                        let t_sf = 3.90 + (1.0 / 3.0) * (log_nh + 1.0).max(0.0);
                        let gate = if log_nh >= -1.2 { 1.0 } else { 0.05 };
                        w_sf * gate
                            * (-0.5 * ((log_nh - 0.55) / 0.90).powi(2)
                                - 0.5 * ((log_t - t_sf) / 0.22).powi(2))
                            .exp()
                    };
                    let p_fb = 0.35
                        * w_fb
                        * (-0.5 * ((log_nh + 1.2) / 0.85).powi(2)
                            - 0.5 * ((log_t - 7.5) / 0.38).powi(2))
                        .exp()
                        + 0.65
                            * w_fb
                            * (-0.5 * ((log_nh + 2.2) / 1.05).powi(2)
                                - 0.5 * ((log_t - log_t_agn) / 0.42).powi(2))
                            .exp();
                    let tot = (p_igm + p_whim + p_cool + p_sf + p_fb).max(0.0);
                    ref_grid[iy * PHASE_NX + ix] = tot;
                    ref_total += tot;
                }
            }
            for (idx, (&opt_v, &ref_raw)) in res
                .phase_diagram
                .mass_fraction_grid
                .iter()
                .zip(ref_grid.iter())
                .enumerate()
            {
                let ref_v = ref_raw / ref_total;
                let rel = (opt_v - ref_v).abs() / ref_v.abs().max(1e-15);
                assert!(
                    rel <= 1e-12,
                    "{preset:?} phase cell {idx} parity mismatch: opt={opt_v:.15e} ref={ref_v:.15e} rel={rel:.3e}"
                );
            }

            // Verify static observational curves parity
            for pt in &res.baryon_fraction_curve {
                let ref_obs = fiducial_obs_f_gas(pt.log_m500c_msun);
                assert!(
                    (pt.f_gas_obs_fiducial - ref_obs).abs() <= 1e-12 * ref_obs.max(1e-30)
                );
            }
            for pt in &res.gsmf {
                let ref_obs = double_schechter_log_phi(
                    pt.log_mstar_msun,
                    10.74,
                    3.2e-3,
                    -0.45,
                    0.78e-3,
                    -1.48,
                );
                assert!(
                    (pt.log_phi_obs - ref_obs).abs() <= 1e-12 * ref_obs.abs().max(1.0)
                );
            }
        }
    }

    #[test]
    fn log_mgas_and_box_size_drive_resolution_kpis_and_exports() {
        let mut high_res = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoL1M8);
        high_res.log_mgas_msun = 6.5;
        high_res.box_size_cmpc = 200.0;
        let res_hi = run_swift_toolkit(&high_res).unwrap();

        let mut low_res = high_res.clone();
        low_res.log_mgas_msun = 9.0;
        low_res.box_size_cmpc = 1000.0;
        let res_lo = run_swift_toolkit(&low_res).unwrap();

        assert!(res_hi.kpi.n_gas_particles_r500c > res_lo.kpi.n_gas_particles_r500c * 100.0);
        assert!((res_hi.kpi.gsmf_completeness_log10 - 8.5).abs() < 1e-9);
        assert!((res_lo.kpi.gsmf_completeness_log10 - 11.0).abs() < 1e-9);
        assert!((res_lo.kpi.box_volume_cmpc3 - 1.0e9).abs() < 1e-3);
        assert!(res_hi.run_swiftsimio_py.contains("LOG_MGAS_MSUN = 6.50"));
        assert!(res_hi.run_swiftsimio_py.contains("BOX_SIZE_CMPC = 200.00"));
        assert!(res_hi.run_swiftsimio_py.contains("m_min_resolved"));
        assert!(res_hi.swift_params_yml.contains("SimulationBox:"));
        assert!(res_hi.swift_params_yml.contains("box_size_cMpc: 200.00"));
        assert!(res_hi.swift_params_yml.contains("gas_particle_mass_Msun:"));
    }

    #[cfg(unix)]
    static PROBE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn bridge_status_honors_preferred_interpreter_cache_key_and_force_refresh() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let py = tmp.join("mock_python");
        std::fs::write(
            &py,
            "#!/bin/sh\necho '{\"swiftsimio\":\"12.4.0\",\"velociraptor\":null,\"unyt\":\"3.2.0\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&py, perms).unwrap();

        let py_str = py.to_string_lossy().into_owned();
        let key = format!("swift-core-test-{}", std::process::id());
        let st1 = detect_swift_bridge_status_for_python(Some((&py_str, true)), Some(&key), true);
        assert!(st1.python_available);
        assert!(st1.swiftsimio_available);
        assert_eq!(st1.swiftsimio_version.as_deref(), Some("12.4.0"));
        assert!(st1.unyt_available);
        assert_eq!(st1.unyt_version.as_deref(), Some("3.2.0"));
        assert!(!st1.velociraptor_available);
        assert!(st1.external_bridge_ready);
        assert_eq!(st1.install_command, "pip install swiftsimio");

        // Overwrite script while keeping same cache_key: cached result persists until force_refresh=true
        std::fs::write(
            &py,
            "#!/bin/sh\necho '{\"swiftsimio\":null,\"velociraptor\":null,\"unyt\":\"3.2.0\"}'\n",
        )
        .unwrap();
        let st_cached =
            detect_swift_bridge_status_for_python(Some((&py_str, true)), Some(&key), false);
        assert!(st_cached.swiftsimio_available);

        let st_refreshed =
            detect_swift_bridge_status_for_python(Some((&py_str, true)), Some(&key), true);
        assert!(!st_refreshed.swiftsimio_available);
        assert!(!st_refreshed.external_bridge_ready);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn swift_exe_env_override_discovers_binary_and_rejects_missing_path() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("SWIFT_EXE", v),
                    None => std::env::remove_var("SWIFT_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("SWIFT_EXE"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-swift-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_swift = tmp.join("swift_mpi");
        std::fs::write(&fake_swift, "#!/bin/sh\necho 'SWIFT 0.9.0'\n").unwrap();
        std::fs::set_permissions(&fake_swift, std::fs::Permissions::from_mode(0o755)).unwrap();

        let key = format!("swift-exe-test-{}", std::process::id());
        std::env::set_var("SWIFT_EXE", &fake_swift);
        let st_ok = detect_swift_bridge_status_for_python(
            Some(("/nonexistent/python", true)),
            Some(&key),
            true,
        );
        assert!(st_ok.swift_binary_available);
        assert_eq!(st_ok.swift_binary_name.as_deref(), Some("swift_mpi"));
        assert!(!st_ok.external_bridge_ready);

        // Reject the Apple / Swiftly Swift programming-language compiler
        let fake_compiler = tmp.join("swift");
        std::fs::write(
            &fake_compiler,
            "#!/bin/sh\necho 'Swift version 6.2.4 (swift-6.2.4-RELEASE)'\necho 'Target: x86_64-unknown-linux-gnu'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_compiler, std::fs::Permissions::from_mode(0o755)).unwrap();
        std::env::set_var("SWIFT_EXE", &fake_compiler);
        let st_compiler = detect_swift_bridge_status_for_python(
            Some(("/nonexistent/python", true)),
            Some(&key),
            false,
        );
        assert!(!st_compiler.swift_binary_available);
        assert!(st_compiler.swift_binary_name.is_none());

        let missing = tmp.join("missing_swift");
        std::env::set_var("SWIFT_EXE", &missing);
        let st_missing = detect_swift_bridge_status_for_python(
            Some(("/nonexistent/python", true)),
            Some(&key),
            false,
        );
        assert!(!st_missing.swift_binary_available);
        assert!(st_missing.swift_binary_name.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
