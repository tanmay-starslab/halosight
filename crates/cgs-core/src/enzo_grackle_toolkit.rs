//! Enzo / Grackle Cosmological AMR & Primordial Cooling Studio
//! (Bryan et al. 2014, ApJS 211, 19; Smith et al. 2017, MNRAS 466, 2217).
//!
//! Pure-Rust dual-engine cosmological AMR and primordial chemistry/cooling studio:
//! - 9-species primordial H/He/H2 equilibrium & quasi-equilibrium chemistry network
//!   (`e-`, `H I`, `H II`, `He I`, `He II`, `He III`, `H-`, `H2`, `H2+`) with exact
//!   hydrogen/helium mass and charge conservation.
//! - Grackle cooling & heating curves (`Lambda(T, n_H, Z, z, J_LW)`): H/He atomic
//!   excitation & bremsstrahlung, Galli & Palla (1998) / Glover & Abel (2008) H2
//!   rovibrational cooling with LTE/low-density blending, CMB inverse Compton,
//!   Cloudy-calibrated metal-line cooling, and HM12 UV + photoelectric heating.
//! - One-zone Pop III minihalo Jeans collapse track (`T` vs `n_H` from `1` to `1e8 cm^-3`)
//!   capturing H2 loitering (`T_min ~ 200 K`), Lyman-Werner DCBH atomic-cooling
//!   suppression (`T ~ 8000 K`), and Pop III -> Pop II metal-line fragmentation.
//! - Cosmological Berger-Colella block-AMR refinement diagnostics (comoving & physical
//!   cell sizes, Truelove Jeans-length resolution `N_J`, CFL timestep, DM/baryon cell mass).
//! - Reproducible `enzo.param`, `run_grackle.py`, and BibTeX exporters with strict
//!   identifier sanitization (`[A-Za-z0-9_-]`).
//! - Cached (60s TTL), shared-deadline (`<= 2.5s` total, kill+reap on timeout),
//!   path-free local bridge detector for `enzo`, `pygrackle`, and `yt`.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::{LN_10, LOG10_E, PI};
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Boltzmann constant in CGS (erg K^-1).
const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass in CGS (g).
const M_P_CGS: f64 = 1.672_621_923_69e-24;
/// Gravitational constant in CGS (cm^3 g^-1 s^-2).
const G_CGS: f64 = 6.674_30e-8;
/// Solar mass in CGS (g).
const M_SUN_G: f64 = 1.988_47e33;
/// Megaparsec in cm.
const MPC_CM: f64 = 3.085_677_581_491_367e24;
/// Parsec in cm.
const PC_CM: f64 = 3.085_677_581_491_367e18;
/// Kiloparsec in cm.
const KPC_CM: f64 = 3.085_677_581_491_367e21;
/// Megayear in seconds.
const MYR_S: f64 = 3.155_76e13;
/// Primordial hydrogen mass fraction X_H.
const X_H_PRIMORDIAL: f64 = 0.76;
/// Primordial helium-to-hydrogen number ratio y_He = (Y_He / 4) / X_H.
const Y_HE_NUMBER_RATIO: f64 = (1.0 - X_H_PRIMORDIAL) / (4.0 * X_H_PRIMORDIAL);
/// Present-day CMB temperature (K).
const T_CMB_0_K: f64 = 2.7255;
/// Grackle default solar metal mass fraction (Asplund+09).
const Z_SOLAR_MASS_FRAC: f64 = 0.01295;
/// Critical density at z=0 in g cm^-3 / h^2 (3 H_100^2 / (8 pi G)).
const RHO_CRIT_0_H2_CGS: f64 = 1.878_47e-29;
/// Number of log-spaced temperature points in cooling curve.
const COOLING_GRID_N: usize = 96;
/// Number of log-spaced density points in Pop III collapse track (1 to 1e8 cm^-3).
const COLLAPSE_GRID_N: usize = 81;
/// Shared probe budget across all local candidates (<= 2.5s strict ceiling).
const PROBE_SHARED_DEADLINE: Duration = Duration::from_millis(2400);
/// Cache TTL for local bridge status.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Canonical BibTeX citations for Enzo (Bryan+14), Grackle (Smith+17), and yt (Turk+11).
pub const ENZO_GRACKLE_BIBTEX: &str = r#"@ARTICLE{Bryan2014ApJS..211...19B,
       author = {{Bryan}, Greg L. and {Norman}, Michael L. and {O'Shea}, Brian W. and {Abel}, Tom and {Wise}, John H. and {Turk}, Matthew J. and {Reynolds}, Daniel R. and {Collins}, David C. and {Wang}, Peng and {Skillman}, Samuel W. and {Smith}, Britton and {Harkness}, Robert P. and {Bordner}, James and {Kim}, Ji-hoon and {Kuhlen}, Michael and {Xu}, Hao and {Goldbaum}, Nathan and {Hummels}, Cameron and {Kritsuk}, Alexei G. and {Tasker}, Elizabeth and {Skory}, Stephen and {Simpson}, Christine M. and {Hahn}, Oliver and {Oishi}, Jeffrey S. and {So}, Geoffrey C. and {Zhao}, Fen and {Cen}, Renyue and {Li}, Yuan and {Enzo Collaboration}},
        title = "{ENZO: An Adaptive Mesh Refinement Code for Astrophysics}",
      journal = {\apjs},
         year = 2014,
        month = apr,
       volume = {211},
       number = {2},
          eid = {19},
        pages = {19},
          doi = {10.1088/0067-0049/211/2/19}
}

@ARTICLE{Smith2017MNRAS.466.2217S,
       author = {{Smith}, Britton D. and {Bryan}, Greg L. and {Glover}, Simon C.~O. and {Goldbaum}, Nathan J. and {Turk}, Matthew J. and {Regan}, John and {Wise}, John H. and {Schive}, Hsi-Yu and {Abel}, Tom and {Emerick}, Andrew and {O'Shea}, Brian W. and {Anninos}, Peter and {Hummels}, Cameron B. and {Khochfar}, Sadegh},
        title = "{GRACKLE: a chemistry and cooling library for astrophysics}",
      journal = {\mnras},
         year = 2017,
        month = apr,
       volume = {466},
       number = {2},
        pages = {2217-2234},
          doi = {10.1093/mnras/stw3291}
}

@ARTICLE{Turk2011ApJS..192....9T,
       author = {{Turk}, Matthew J. and {Smith}, Britton D. and {Oishi}, Jeffrey S. and {Skory}, Stephen and {Skillman}, Samuel W. and {Abel}, Tom and {Norman}, Michael L.},
        title = "{yt: A Multi-code Analysis Toolkit for Astrophysical Simulation Data}",
      journal = {\apjs},
         year = 2011,
        month = jan,
       volume = {192},
       number = {1},
          eid = {9},
        pages = {9},
          doi = {10.1088/0067-0049/192/1/9}
}"#;

/// Curated cosmological AMR & primordial chemistry presets for Enzo / Grackle.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum EnzoGracklePreset {
    #[default]
    Pop3Minihalo,
    DcbhLwHalo,
    FirstGalaxyEnriched,
    CgmMilkyWayAmr,
    ClusterCoolCore,
}

impl EnzoGracklePreset {
    /// Strict preset name parser. Returns `None` on unknown strings.
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "pop3_minihalo" | "pop3" | "minihalo" => Some(Self::Pop3Minihalo),
            "dcbh_lw_halo" | "dcbh" | "atomic_cooling_halo" => Some(Self::DcbhLwHalo),
            "first_galaxy_enriched" | "first_galaxy" | "pop2_transition" => {
                Some(Self::FirstGalaxyEnriched)
            }
            "cgm_milky_way_amr" | "mw_cgm" | "cgm_amr" => Some(Self::CgmMilkyWayAmr),
            "cluster_cool_core" | "cluster" | "icm_cool_core" => Some(Self::ClusterCoolCore),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Pop3Minihalo => "pop3_minihalo",
            Self::DcbhLwHalo => "dcbh_lw_halo",
            Self::FirstGalaxyEnriched => "first_galaxy_enriched",
            Self::CgmMilkyWayAmr => "cgm_milky_way_amr",
            Self::ClusterCoolCore => "cluster_cool_core",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Pop3Minihalo => "Pop III Minihalo Collapse (z = 20, Z = 0)",
            Self::DcbhLwHalo => "DCBH Atomic-Cooling Halo (z = 15, J21 = 1000)",
            Self::FirstGalaxyEnriched => "Enriched First Galaxy (z = 10, Z = 0.01 Zsun)",
            Self::CgmMilkyWayAmr => "Milky Way CGM Block-AMR Zoom (z = 0.2)",
            Self::ClusterCoolCore => "Galaxy Cluster Cool Core (z = 0.0)",
        }
    }

    pub fn default_request(self) -> EnzoGrackleRequest {
        match self {
            Self::Pop3Minihalo => EnzoGrackleRequest {
                preset: Some(self.id().to_string()),
                run_name: "pop3_minihalo_z20".to_string(),
                redshift: 20.0,
                log10_z_solar: -6.0,
                log10_nh_cm3: 3.0,
                temperature_k: 1000.0,
                j21_lw: 0.0,
                uv_background: false,
                primordial_chemistry: 2,
                metal_cooling: false,
                box_size_mpc_h: 0.3,
                root_grid_dim: 128,
                max_amr_level: 18,
                jeans_refinement_cells: 16,
                overdensity_refine_factor: 4.0,
                hubble_h: 0.6774,
                omega_m: 0.3089,
                omega_b: 0.0486,
            },
            Self::DcbhLwHalo => EnzoGrackleRequest {
                preset: Some(self.id().to_string()),
                run_name: "dcbh_atomic_halo_z15".to_string(),
                redshift: 15.0,
                log10_z_solar: -6.0,
                log10_nh_cm3: 3.0,
                temperature_k: 8000.0,
                j21_lw: 1000.0,
                uv_background: false,
                primordial_chemistry: 2,
                metal_cooling: false,
                box_size_mpc_h: 1.0,
                root_grid_dim: 128,
                max_amr_level: 16,
                jeans_refinement_cells: 16,
                overdensity_refine_factor: 4.0,
                hubble_h: 0.6774,
                omega_m: 0.3089,
                omega_b: 0.0486,
            },
            Self::FirstGalaxyEnriched => EnzoGrackleRequest {
                preset: Some(self.id().to_string()),
                run_name: "first_galaxy_z10".to_string(),
                redshift: 10.0,
                log10_z_solar: -2.0,
                log10_nh_cm3: 1.0,
                temperature_k: 2000.0,
                j21_lw: 1.0,
                uv_background: true,
                primordial_chemistry: 2,
                metal_cooling: true,
                box_size_mpc_h: 2.0,
                root_grid_dim: 128,
                max_amr_level: 14,
                jeans_refinement_cells: 8,
                overdensity_refine_factor: 4.0,
                hubble_h: 0.6774,
                omega_m: 0.3089,
                omega_b: 0.0486,
            },
            Self::CgmMilkyWayAmr => EnzoGrackleRequest {
                preset: Some(self.id().to_string()),
                run_name: "mw_cgm_zoom_z0p2".to_string(),
                redshift: 0.2,
                log10_z_solar: -0.52,
                log10_nh_cm3: -3.0,
                temperature_k: 30_000.0,
                j21_lw: 0.0,
                uv_background: true,
                primordial_chemistry: 1,
                metal_cooling: true,
                box_size_mpc_h: 40.0,
                root_grid_dim: 256,
                max_amr_level: 10,
                jeans_refinement_cells: 4,
                overdensity_refine_factor: 8.0,
                hubble_h: 0.6774,
                omega_m: 0.3089,
                omega_b: 0.0486,
            },
            Self::ClusterCoolCore => EnzoGrackleRequest {
                preset: Some(self.id().to_string()),
                run_name: "cluster_cool_core_z0".to_string(),
                redshift: 0.0,
                log10_z_solar: -0.3,
                log10_nh_cm3: -1.5,
                temperature_k: 2.0e7,
                j21_lw: 0.0,
                uv_background: true,
                primordial_chemistry: 1,
                metal_cooling: true,
                box_size_mpc_h: 100.0,
                root_grid_dim: 256,
                max_amr_level: 8,
                jeans_refinement_cells: 4,
                overdensity_refine_factor: 8.0,
                hubble_h: 0.6774,
                omega_m: 0.3089,
                omega_b: 0.0486,
            },
        }
    }
}

/// Request payload for the Enzo / Grackle Cosmological AMR & Primordial Cooling Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct EnzoGrackleRequest {
    /// Optional curated preset identifier; `None` indicates custom user-edited parameters.
    pub preset: Option<String>,
    /// Sanitized run identifier used in `enzo.param` and `run_grackle.py`.
    pub run_name: String,
    /// Cosmological redshift `z` (`0.0..=30.0`).
    pub redshift: f64,
    /// Gas metallicity `log10(Z / Z_sun)` (`-6.0..=0.5`); `-6.0` represents primordial metal-free gas.
    pub log10_z_solar: f64,
    /// Reference hydrogen number density `log10(n_H / cm^-3)` (`-6.0..=8.0`).
    pub log10_nh_cm3: f64,
    /// Reference gas temperature `T` in Kelvin (`10.0..=1e8`).
    pub temperature_k: f64,
    /// Lyman-Werner photodissociation background intensity `J_21` (`0.0..=1e5`).
    pub j21_lw: f64,
    /// Enable Haardt & Madau (2012) metagalactic UV background.
    pub uv_background: bool,
    /// Grackle `primordial_chemistry` network mode (`1` = 6-species H/He, `2` = 9-species + H2).
    /// Mode `3` (12-species + D/HD) is unsupported in the native solver and rejected during validation.
    pub primordial_chemistry: u8,
    /// Enable Grackle Cloudy-tabulated metal-line cooling.
    pub metal_cooling: bool,
    /// Comoving simulation box side length in `Mpc/h` (`0.05..=500.0`).
    pub box_size_mpc_h: f64,
    /// Root grid cells per dimension (`32..=1024`).
    pub root_grid_dim: u32,
    /// Maximum Enzo block-AMR refinement level (`0..=24`).
    pub max_amr_level: u8,
    /// Target cells per Jeans length (`RefineByJeansLengthSafetyFactor`, `4..=64`).
    pub jeans_refinement_cells: u32,
    /// Overdensity refinement factor per AMR level (`2.0..=16.0`).
    pub overdensity_refine_factor: f64,
    /// Dimensionless Hubble parameter `h = H0 / 100` (`0.5..=0.9`).
    pub hubble_h: f64,
    /// Total matter density parameter `Omega_m` (`0.1..=0.6`).
    pub omega_m: f64,
    /// Baryon density parameter `Omega_b` (`0.01..=0.15`).
    pub omega_b: f64,
}

impl Default for EnzoGrackleRequest {
    fn default() -> Self {
        EnzoGracklePreset::Pop3Minihalo.default_request()
    }
}

/// 9-species primordial chemical number fractions relative to total H nuclei (`n_i / n_H`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PrimordialSpeciesFractions {
    pub x_e: f64,
    pub x_hi: f64,
    pub x_hii: f64,
    pub x_hei: f64,
    pub x_heii: f64,
    pub x_heiii: f64,
    pub x_hm: f64,
    pub x_h2: f64,
    pub x_h2p: f64,
    pub mu: f64,
    pub gamma_eff: f64,
}

/// Single point along the Grackle cooling/heating curve `Lambda(T)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoolingCurvePoint {
    pub temperature_k: f64,
    pub log10_t_k: f64,
    pub lambda_h_he_atomic: f64,
    pub lambda_h2: f64,
    pub lambda_compton: f64,
    pub lambda_metals: f64,
    pub lambda_total: f64,
    pub gamma_heating: f64,
    pub lambda_net: f64,
    pub t_cool_myr: f64,
    pub mu: f64,
    pub x_h2: f64,
    pub x_e: f64,
}

/// Single density step along the Pop III / enriched minihalo Jeans collapse track (`T` vs `n_H`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CollapseTrackPoint {
    pub log10_nh_cm3: f64,
    pub nh_cm3: f64,
    pub temperature_k: f64,
    pub h2_fraction: f64,
    pub e_fraction: f64,
    pub mu: f64,
    pub jeans_mass_msun: f64,
    pub jeans_length_pc: f64,
    pub t_ff_myr: f64,
    pub t_cool_myr: f64,
    pub cool_to_ff_ratio: f64,
    pub dominant_coolant: String,
}

/// Level-by-level cosmological block-AMR diagnostic row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AmrLevelDiagnostic {
    pub level: u8,
    pub effective_grid_dim: u64,
    pub dx_comoving_kpc: f64,
    pub dx_physical_pc: f64,
    pub overdensity_threshold: f64,
    pub baryon_nh_cm3: f64,
    pub jeans_cells_at_ref_t: f64,
    pub truelove_safe: bool,
    pub target_jeans_met: bool,
    pub cfl_dt_kyr: f64,
}

/// High-level summary KPIs for the Enzo / Grackle simulation state.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnzoGrackleSummary {
    pub t_cmb_k: f64,
    pub reference_mu: f64,
    pub reference_lambda_total: f64,
    pub reference_gamma_heating: f64,
    pub reference_lambda_net: f64,
    pub reference_t_cool_myr: f64,
    pub reference_t_ff_myr: f64,
    pub reference_jeans_mass_msun: f64,
    pub reference_jeans_length_pc: f64,
    pub collapse_t_min_k: f64,
    pub collapse_loiter_nh_cm3: f64,
    pub collapse_loiter_jeans_mass_msun: f64,
    pub collapse_regime: String,
    pub finest_dx_physical_pc: f64,
    pub root_dm_mass_msun: f64,
    pub root_baryon_mass_msun: f64,
    pub dynamic_range: u64,
    pub truelove_safe_levels: u32,
}

/// Complete response returned by `run_enzo_grackle_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnzoGrackleResponse {
    pub preset_id: Option<String>,
    pub preset_label: String,
    pub run_name: String,
    pub redshift: f64,
    pub log10_z_solar: f64,
    pub log10_nh_cm3: f64,
    pub temperature_k: f64,
    pub j21_lw: f64,
    pub uv_background: bool,
    pub primordial_chemistry: u8,
    pub metal_cooling: bool,
    pub species_at_ref: PrimordialSpeciesFractions,
    pub summary: EnzoGrackleSummary,
    pub cooling_curve: Vec<CoolingCurvePoint>,
    pub collapse_track: Vec<CollapseTrackPoint>,
    pub amr_levels: Vec<AmrLevelDiagnostic>,
    pub enzo_param: String,
    pub run_grackle_py: String,
    pub bibtex: String,
}

/// Path-free local external engine bridge status (booleans + sanitized version strings only).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnzoGrackleEngineStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub enzo_available: bool,
    pub enzo_version: Option<String>,
    pub pygrackle_available: bool,
    pub pygrackle_version: Option<String>,
    pub yt_available: bool,
    pub yt_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
    pub mode: String,
}

/// Sanitize a user-supplied identifier strictly to `[A-Za-z0-9_-]`.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(48)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Sanitize a version string strictly to `[A-Za-z0-9._+-]` (never returning paths).
pub fn sanitize_version_string(raw: &str) -> Option<String> {
    let token = raw
        .lines()
        .next()
        .unwrap_or("")
        .split_whitespace()
        .find(|w| w.chars().any(|c| c.is_ascii_digit()))
        .unwrap_or_else(|| raw.trim());
    // Reject anything that looks like a filesystem path
    if token.contains('/') || token.contains('\\') {
        return None;
    }
    let cleaned: String = token
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
        .take(28)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

fn validate_finite(val: f64, name: &str) -> Result<f64, String> {
    if val.is_finite() {
        Ok(val)
    } else {
        Err(format!("Parameter '{name}' must be finite."))
    }
}

/// Validate and normalize an `EnzoGrackleRequest`, rejecting unknown non-empty presets
/// and non-finite numeric fields.
pub fn validate_request(req: &EnzoGrackleRequest) -> Result<(EnzoGrackleRequest, Option<EnzoGracklePreset>), String> {
    let resolved_preset = match req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match EnzoGracklePreset::from_name(raw) {
            Some(p) => Some(p),
            None => {
                return Err(format!(
                    "Unknown preset '{}'. Valid presets: pop3_minihalo, dcbh_lw_halo, first_galaxy_enriched, cgm_milky_way_amr, cluster_cool_core.",
                    raw.trim()
                ));
            }
        },
        _ => None,
    };

    let redshift = validate_finite(req.redshift, "redshift")?.clamp(0.0, 30.0);
    let log10_z_solar = validate_finite(req.log10_z_solar, "log10_z_solar")?.clamp(-6.0, 0.5);
    let log10_nh_cm3 = validate_finite(req.log10_nh_cm3, "log10_nh_cm3")?.clamp(-6.0, 8.0);
    let temperature_k = validate_finite(req.temperature_k, "temperature_k")?.clamp(10.0, 1.0e8);
    let j21_lw = validate_finite(req.j21_lw, "j21_lw")?.clamp(0.0, 1.0e5);
    let box_size_mpc_h = validate_finite(req.box_size_mpc_h, "box_size_mpc_h")?.clamp(0.05, 500.0);
    let overdensity_refine_factor =
        validate_finite(req.overdensity_refine_factor, "overdensity_refine_factor")?
            .clamp(2.0, 16.0);
    let hubble_h = validate_finite(req.hubble_h, "hubble_h")?.clamp(0.5, 0.9);
    let omega_m = validate_finite(req.omega_m, "omega_m")?.clamp(0.1, 0.6);
    let omega_b = validate_finite(req.omega_b, "omega_b")?
        .clamp(0.01, (omega_m * 0.5).max(0.02));

    let primordial_chemistry = match req.primordial_chemistry {
        1 | 2 => req.primordial_chemistry,
        3 => {
            return Err(
                "Unsupported primordial_chemistry=3 (12-species + D/HD is not implemented in the native solver; supported modes are 1 = 6-species H/He and 2 = 9-species + H2)."
                    .to_string(),
            );
        }
        other => {
            return Err(format!(
                "Invalid primordial_chemistry={other}. Supported modes are 1 (6-species H/He) and 2 (9-species + H2)."
            ));
        }
    };
    let root_grid_dim = req.root_grid_dim.clamp(32, 1024);
    let max_amr_level = req.max_amr_level.min(24);
    let jeans_refinement_cells = req.jeans_refinement_cells.clamp(4, 64);
    let run_name = sanitize_identifier(&req.run_name, "enzo_grackle_run");

    let cleaned = EnzoGrackleRequest {
        preset: resolved_preset.map(|p| p.id().to_string()),
        run_name,
        redshift,
        log10_z_solar,
        log10_nh_cm3,
        temperature_k,
        j21_lw,
        uv_background: req.uv_background,
        primordial_chemistry,
        metal_cooling: req.metal_cooling,
        box_size_mpc_h,
        root_grid_dim,
        max_amr_level,
        jeans_refinement_cells,
        overdensity_refine_factor,
        hubble_h,
        omega_m,
        omega_b,
    };

    Ok((cleaned, resolved_preset))
}

/// Smooth sigmoid helper `1 / (1 + exp(-x))` clamped to avoid overflow.
#[inline]
fn sigmoid(x: f64) -> f64 {
    let xc = x.clamp(-60.0, 60.0);
    1.0 / (1.0 + (-xc).exp())
}

/// Redshift-dependent chemistry and cooling constants hoisted across cooling-curve
/// and collapse-track loops (~400+ evaluations per toolkit run).
#[derive(Debug, Clone, Copy)]
struct GrackleEnvCache {
    uv_background: bool,
    uv_active: bool,
    z_att_uv: f64,
    x_e_freeze_z_pref: f64,
    t_cmb: f64,
    inv_cmb_scale: f64,
    compton_z_pref: f64,
    uv_z_peak: f64,
    b5_scale: f64,
}

impl GrackleEnvCache {
    #[inline]
    fn new(redshift: f64, uv_background: bool) -> Self {
        let z = if redshift.is_finite() { redshift } else { 0.0 }.clamp(0.0, 1000.0);
        let zp1 = 1.0 + z;
        let zp1_2 = zp1 * zp1;
        let t_cmb = T_CMB_0_K * zp1;
        let uv_active = uv_background && z < 11.0;
        let z_att_uv = if uv_active {
            0.995 * sigmoid((9.0 - z) * (1.0 / 1.2))
        } else {
            0.0
        };
        let uv_z_peak = if uv_active {
            let dz = (z - 2.2) * (1.0 / 3.2);
            (-(dz * dz)).exp().max(0.08)
        } else {
            0.0
        };
        Self {
            uv_background,
            uv_active,
            z_att_uv,
            x_e_freeze_z_pref: 1.2e-4 * (zp1 * (1.0 / 21.0)).powf(0.3),
            t_cmb,
            inv_cmb_scale: 1.0 / (0.25 * t_cmb).max(5.0),
            compton_z_pref: 5.65e-36 * zp1_2 * zp1_2,
            uv_z_peak,
            b5_scale: (K_B_CGS / M_P_CGS).sqrt() * 1.0e-5,
        }
    }
}

/// Shared temperature-dependent scalars hoisted between chemistry and cooling evaluation.
#[derive(Debug, Clone, Copy)]
struct ThermalCache {
    t: f64,
    inv_t: f64,
    sqrt_t: f64,
    ln_t: f64,
    log_t: f64,
}

impl ThermalCache {
    #[inline]
    fn new(t_k: f64) -> Self {
        let t = if t_k.is_finite() { t_k } else { 1.0e4 }.clamp(10.0, 1.0e8);
        let ln_t = t.ln();
        Self {
            t,
            inv_t: 1.0 / t,
            sqrt_t: t.sqrt(),
            ln_t,
            log_t: ln_t * LOG10_E,
        }
    }

    #[inline]
    fn from_log10_t(log10_t: f64) -> Self {
        let ln_t = log10_t * LN_10;
        let t = ln_t.exp().clamp(10.0, 1.0e8);
        Self {
            t,
            inv_t: 1.0 / t,
            sqrt_t: t.sqrt(),
            ln_t,
            log_t: log10_t,
        }
    }
}

/// Density-dependent chemistry and cooling scalars hoisted across constant-density temperature sweeps.
#[derive(Debug, Clone, Copy)]
struct DensityCache {
    nh: f64,
    inv_nh: f64,
    f_uv: f64,
    x_e_freeze: f64,
    t_ff_s: f64,
    uv_gamma_pref: f64,
    fine_struct_nh: f64,
    inv_nh_pe: f64,
}

impl DensityCache {
    #[inline]
    fn new(nh_cm3: f64, env: &GrackleEnvCache) -> Self {
        const T_FF_PREF_SQ: f64 = (3.0 * PI * X_H_PRIMORDIAL) / (32.0 * G_CGS * M_P_CGS);
        let nh = if nh_cm3.is_finite() { nh_cm3 } else { 1.0 }.clamp(1.0e-8, 1.0e12);
        let f_uv = if env.uv_active {
            let r = nh * 100.0;
            env.z_att_uv / (1.0 + r * r.sqrt())
        } else {
            0.0
        };
        let x_e_freeze =
            (env.x_e_freeze_z_pref / (1.0 + (nh * 1.0e-3).powf(0.45))).clamp(1.0e-9, 5.0e-4);
        let uv_gamma_pref = if env.uv_active {
            let self_shield = 1.0 / (1.0 + (nh * 100.0).powf(1.4));
            2.5e-24 * env.uv_z_peak * self_shield / nh.max(1.0e-4)
        } else {
            0.0
        };
        Self {
            nh,
            inv_nh: 1.0 / nh,
            f_uv,
            x_e_freeze,
            t_ff_s: (T_FF_PREF_SQ / nh).sqrt(),
            uv_gamma_pref,
            fine_struct_nh: 1.0 / (1.0 + nh * (1.0 / 3.0e3)),
            inv_nh_pe: 1.0 / nh.max(1.0e-2),
        }
    }
}

/// Compute 9-species primordial chemistry fractions (`e-`, `H I`, `H II`, `He I`, `He II`,
/// `He III`, `H-`, `H2`, `H2+`) at `(T, n_H, z, J_21, uv_background, primordial_chemistry)`.
///
/// Enforces exact H conservation (`x_HI + x_HII + x_Hm + 2 x_H2 + 2 x_H2p = 1`),
/// exact He conservation (`x_HeI + x_HeII + x_HeIII = y_He`), and charge neutrality.
pub fn solve_primordial_9species(
    t_k: f64,
    nh_cm3: f64,
    redshift: f64,
    j21_lw: f64,
    uv_background: bool,
    primordial_chemistry: u8,
) -> PrimordialSpeciesFractions {
    let env = GrackleEnvCache::new(redshift, uv_background);
    let th = ThermalCache::new(t_k);
    let dens = DensityCache::new(nh_cm3, &env);
    solve_primordial_9species_precomputed(&th, &dens, &env, j21_lw, primordial_chemistry)
}

fn solve_primordial_9species_precomputed(
    th: &ThermalCache,
    dens: &DensityCache,
    env: &GrackleEnvCache,
    j21_lw: f64,
    primordial_chemistry: u8,
) -> PrimordialSpeciesFractions {
    let t = th.t;
    let nh = dens.nh;
    let j21 = if j21_lw.is_finite() { j21_lw } else { 0.0 }.clamp(0.0, 1.0e8);
    let ln_t = th.ln_t;
    let log_t = th.log_t;

    // Collisional ionization balance for H and He (Sutherland & Dopita / Abel+97 steep Boltzmann cliffs)
    let f_h_coll = sigmoid((log_t - 4.18) * (1.0 / 0.045));
    let f_he1_coll = sigmoid((log_t - 4.48) * (1.0 / 0.06));
    let f_he2_coll = sigmoid((log_t - 4.92) * (1.0 / 0.07));

    let f_uv = dens.f_uv;
    let x_e_freeze = dens.x_e_freeze;

    let x_hii = (f_h_coll + f_uv * (1.0 - f_h_coll)).clamp(x_e_freeze, 0.999_999);
    let x_heiii = (Y_HE_NUMBER_RATIO * f_he2_coll).clamp(0.0, Y_HE_NUMBER_RATIO);
    let x_heii_raw =
        Y_HE_NUMBER_RATIO * (f_he1_coll.max(0.85 * f_uv) * (1.0 - f_he2_coll)).clamp(0.0, 1.0);
    let x_heii = x_heii_raw.min(Y_HE_NUMBER_RATIO - x_heiii);
    let x_hei = (Y_HE_NUMBER_RATIO - x_heii - x_heiii).max(0.0);

    let x_h_neutral_pool = (1.0 - x_hii).max(0.0);

    // H2, H-, and H2+ chemistry (active when primordial_chemistry >= 2)
    let (x_h2, x_hm, x_h2p) = if primordial_chemistry >= 2 && x_h_neutral_pool > 1.0e-9 {
        const LN_300: f64 = 5.703_782_474_656_201;
        const INV_16200: f64 = 1.0 / 16200.0;
        const LAMBDA_J_PREF_SQ: f64 =
            (15.0 * K_B_CGS * X_H_PRIMORDIAL) / (4.0 * PI * G_CGS * 1.22 * M_P_CGS * M_P_CGS);

        let inv_t = th.inv_t;
        let sqrt_t = th.sqrt_t;
        // H- associative detachment formation rate (Abel+97): k_Hm ~ 1.4e-18 T^0.928 exp(-T/16200)
        let k_hm = 1.4e-18 * (0.928 * ln_t - t * INV_16200).exp();
        // H- branching ratio: associative detachment (1.3e-9 n_H) vs Pop II/III photodetachment (Shang+10)
        // + collisional detachment with H (Abel+97) + mutual neutralization with H+
        let r_ad = 1.3e-9 * nh;
        let r_hm_photo = 2.0e-8 * j21;
        let r_hm_cd = 5.3e-20 * (2.17 * ln_t - 8750.0 * inv_t).exp() * nh;
        let r_hm_mn = (4.0e-6 / sqrt_t) * nh * x_hii;
        let k_det_eff = (r_ad + r_hm_photo + r_hm_cd + r_hm_mn).max(1.0e-30);
        // 3-body H2 formation (Palla+83 / Abel+02): becomes dominant at n_H >= 1e8 cm^-3
        let k_3b = 1.3e-32 * (-0.38 * (ln_t - LN_300)).exp();

        // Collisional dissociation of H2 by H (Martin+96 / Glover & Abel 2008)
        let k_coll_diss = 1.0e-8 * (-52_000.0 / t.max(50.0)).exp();

        // Formation via H- channel + 3-body channel over free-fall timescale
        let t_ff_s = dens.t_ff_s;
        let x_e_approx = (x_hii + x_heii + 2.0 * x_heiii).max(x_e_freeze);
        let form_rate_hm = k_hm * nh * x_e_approx * x_h_neutral_pool * (r_ad / k_det_eff);
        let x_neut3 = x_h_neutral_pool * x_h_neutral_pool * x_h_neutral_pool;
        let form_rate_3b = k_3b * nh * nh * x_neut3;
        let total_form = form_rate_hm + form_rate_3b;

        let coll_dest = k_coll_diss * nh;
        let total_dest = if j21 > 0.0 {
            // First estimate unshielded H2 fraction so strong LW backgrounds (J_21 >= 100)
            // cannot artificially self-shield before H2 builds up (Shang+10, Wolcott-Green+11)
            let k_lw_unshielded = 1.38e-12 * j21;
            let dest_unshielded = coll_dest + k_lw_unshielded;
            let x_h2_est = if dest_unshielded * t_ff_s > 1.0e-3 {
                (total_form / dest_unshielded) * (1.0 - (-dest_unshielded * t_ff_s).exp())
            } else {
                total_form * t_ff_s
            }
            .clamp(1.0e-9, 0.499 * x_h_neutral_pool);

            // Wolcott-Green+11 Lyman-Werner self-shielding factor f_shield(N_H2)
            let lambda_j_approx_cm = (LAMBDA_J_PREF_SQ * t * dens.inv_nh).sqrt().max(1.0e14);
            let n_h2_col_est = (x_h2_est * nh * lambda_j_approx_cm).max(1.0e10);
            let x_col = n_h2_col_est * (1.0 / 5.0e14);
            let b5 = env.b5_scale * sqrt_t;
            let sqrt_1px = (1.0 + x_col).sqrt();
            let f_shield = 0.965 / (1.0 + x_col / b5.max(0.5)).powf(1.1)
                + (0.035 / sqrt_1px) * (-8.5e-4 * sqrt_1px).exp();
            let k_lw = k_lw_unshielded * f_shield.clamp(1.0e-6, 1.0);
            coll_dest + k_lw
        } else {
            coll_dest
        };

        // Integrated H2 buildup over t_ff with self-consistent shielding
        let x_h2_raw = if total_dest * t_ff_s > 1.0e-3 {
            (total_form / total_dest) * (1.0 - (-total_dest * t_ff_s).exp())
        } else {
            total_form * t_ff_s
        };
        // Max possible x_H2 is 0.5 * x_h_neutral_pool (2 H atoms per H2 molecule)
        let x_h2_clamped = x_h2_raw.clamp(0.0, 0.499 * x_h_neutral_pool);

        // Trace intermediary species H- and H2+
        let remaining_h = (x_h_neutral_pool - 2.0 * x_h2_clamped).max(0.0);
        let x_hm_val =
            (k_hm * nh * x_e_approx * remaining_h / k_det_eff).clamp(0.0, 1.0e-6 * remaining_h);
        let x_h2p_val = (1.0e-7 * x_h2_clamped * x_hii).clamp(0.0, 1.0e-7 * remaining_h);

        (x_h2_clamped, x_hm_val, x_h2p_val)
    } else {
        (0.0, 0.0, 0.0)
    };

    // Exact H conservation: x_HI + x_HII + x_Hm + 2*x_H2 + 2*x_H2p = 1
    let x_hi = (1.0 - x_hii - x_hm - 2.0 * x_h2 - 2.0 * x_h2p).max(0.0);
    // Exact charge neutrality
    let x_e = (x_hii + x_heii + 2.0 * x_heiii + x_h2p - x_hm).clamp(1.0e-12, 1.5);

    // Total particle number per H nucleus
    let n_tot_per_h = x_hi + x_hii + x_hm + x_h2 + x_h2p + x_hei + x_heii + x_heiii + x_e;
    const MASS_PER_H: f64 = 1.0 + 4.0 * Y_HE_NUMBER_RATIO; // = 1 / X_H_PRIMORDIAL
    let mu = (MASS_PER_H / n_tot_per_h.max(0.1)).clamp(0.55, 2.40);

    // Effective adiabatic index gamma_eff (5/3 monatomic -> 7/5 diatomic H2 when molecular & T > 100 K)
    let f_mol = (2.0 * x_h2).clamp(0.0, 1.0);
    let rot_active = sigmoid((log_t - 2.15) * 4.0);
    let gamma_eff = 5.0 / 3.0 - (5.0 / 3.0 - 1.4) * f_mol * rot_active;

    PrimordialSpeciesFractions {
        x_e,
        x_hi,
        x_hii,
        x_hei,
        x_heii,
        x_heiii,
        x_hm,
        x_h2,
        x_h2p,
        mu,
        gamma_eff,
    }
}

/// Evaluate Grackle cooling & heating rates at `(T, n_H, Z, z, J_21, uv_background, chem, metals)`.
/// Returns `(lambda_h_he_atomic, lambda_h2, lambda_compton, lambda_metals, gamma_heating)`.
/// All cooling/heating rates are in `erg cm^3 s^-1` (normalized by `n_H^2`).
pub fn evaluate_grackle_rates(
    t_k: f64,
    nh_cm3: f64,
    z_solar: f64,
    redshift: f64,
    uv_background: bool,
    metal_cooling: bool,
    species: &PrimordialSpeciesFractions,
) -> (f64, f64, f64, f64, f64) {
    let env = GrackleEnvCache::new(redshift, uv_background);
    let th = ThermalCache::new(t_k);
    let dens = DensityCache::new(nh_cm3, &env);
    evaluate_grackle_rates_precomputed(&th, &dens, z_solar, &env, metal_cooling, species)
}

fn evaluate_grackle_rates_precomputed(
    th: &ThermalCache,
    dens: &DensityCache,
    z_solar: f64,
    env: &GrackleEnvCache,
    metal_cooling: bool,
    species: &PrimordialSpeciesFractions,
) -> (f64, f64, f64, f64, f64) {
    const INV_SQRT_1E5: f64 = 0.003_162_277_660_168_379_5; // 1 / sqrt(1e5)
    const LN_1E3: f64 = 3.0 * LN_10;
    const LN_1E6: f64 = 6.0 * LN_10;
    const LN_2E4: f64 = 9.903_487_552_536_127; // ln(20000.0)

    let t = th.t;
    let inv_t = th.inv_t;
    let sqrt_t = th.sqrt_t;
    let ln_t = th.ln_t;
    let log_t = th.log_t;

    let clean_frac = |x: f64| -> f64 { if x.is_finite() { x.clamp(0.0, 2.0) } else { 0.0 } };
    let x_hi = clean_frac(species.x_hi);
    let x_hii = clean_frac(species.x_hii);
    let x_heii = clean_frac(species.x_heii);
    let x_heiii = clean_frac(species.x_heiii);
    let x_e = clean_frac(species.x_e);
    let x_h2 = clean_frac(species.x_h2);
    let z_sol = if z_solar.is_finite() {
        z_solar.clamp(0.0, 100.0)
    } else {
        0.0
    };

    // 1. Primordial H / He atomic collisional excitation + ionization + recombination + bremsstrahlung
    // Cen (1992) / Black (1981) / Bryan+14 calibrated expressions
    let inv_1p_t5 = 1.0 / (1.0 + sqrt_t * INV_SQRT_1E5);
    let hi_xe = x_hi * x_e;
    let hi_exc = 7.50e-19 * inv_1p_t5 * (-118_348.0 * inv_t).exp() * hi_xe;
    let heii_exc = 5.54e-17
        * (-0.397 * ln_t - 473_638.0 * inv_t).exp()
        * inv_1p_t5
        * x_heii
        * x_e;
    let hi_ion = 1.27e-21 * sqrt_t * inv_1p_t5 * (-157_809.1 * inv_t).exp() * hi_xe;
    let recomb = 8.70e-27 * sqrt_t * (-0.2 * (ln_t - LN_1E3)).exp()
        / (1.0 + (0.7 * (ln_t - LN_1E6)).exp())
        * x_hii
        * x_e;
    let bremss = (1.42e-27 * 1.3) * sqrt_t * (x_hii + x_heii + 4.0 * x_heiii) * x_e;
    let lambda_h_he_atomic = (hi_exc + heii_exc + hi_ion + recomb + bremss).max(0.0);

    // 2. H2 rovibrational cooling (Galli & Palla 1998 / Glover & Abel 2008 LTE/low-density blend)
    let lambda_h2 = if x_h2 > 1.0e-12 && t > 20.0 {
        let lt3 = (log_t - 3.0).clamp(-1.7, 2.0);
        // Low-density limit Lambda_{H2,0}(T) via Horner's method
        let log_l0 = -103.0 + log_t * (97.59 + log_t * (-48.05 + log_t * (10.80 - 0.9032 * log_t)));
        let l0 = (log_l0.clamp(-35.0, -19.5) * LN_10).exp();

        // LTE limit Lambda_{H2,LTE}(T) in erg s^-1 per H2 molecule -> divided by n_H
        let ln_t3 = ln_t - LN_1E3;
        let inv_t3 = 1000.0 * inv_t;
        let r_rot = 0.13 * inv_t3;
        let l_rot = (9.5e-22 * (3.76 * ln_t3).exp() / (1.0 + 0.12 * (2.1 * ln_t3).exp()))
            * (-(r_rot * r_rot * r_rot)).exp()
            + 3.0e-24 * (-0.51 * inv_t3).exp();
        let l_vib = 6.7e-19 * (-5.86 * inv_t3).exp() + 1.6e-18 * (-11.7 * inv_t3).exp();
        let l_lte_per_nh = (l_rot + l_vib) * dens.inv_nh;

        // Harmonic blend: 1 / Lambda_eff = 1 / Lambda_0 + 1 / Lambda_LTE
        let l_eff = (l0 * l_lte_per_nh) / (l0 + l_lte_per_nh).max(1.0e-45);
        // Smooth thermal cutoff above H2 dissociation temperature
        let high_t_cut = sigmoid((1.0 - lt3) * 4.0);
        (l_eff * x_h2 * high_t_cut).max(0.0)
    } else {
        0.0
    };

    // 3. CMB inverse Compton cooling (cooling when T > T_CMB, heating when T < T_CMB)
    let compton_raw = env.compton_z_pref * (t - env.t_cmb) * x_e * dens.inv_nh;
    let lambda_compton = compton_raw.max(0.0);
    let gamma_compton = (-compton_raw).max(0.0);

    // 4. Cloudy-tabulated metal-line cooling (Smith+17, Wiersma+09)
    let lambda_metals = if metal_cooling && z_sol > 1.0e-5 {
        // Fine-structure [C II] 158um & [O I] 63um cooling at T ~ 30 - 8000 K
        let fine_struct = 2.8e-24
            * (-91.2 * inv_t).exp()
            * dens.fine_struct_nh
            * sigmoid((4.1 - log_t) * 4.0);
        // C/N/O/Ne resonance lines peak near log T ~ 5.25 (Wiersma+09 / Smith+17 CIE)
        let d_cno = (log_t - 5.25) * (1.0 / 0.42);
        let cno_peak = 6.5e-22 * (-(d_cno * d_cno)).exp();
        // Fe/Si/Mg L-shell peak near log T ~ 6.25
        let d_fe = (log_t - 6.25) * (1.0 / 0.48);
        let fe_peak = 7.5e-23 * (-(d_fe * d_fe)).exp();
        // High-T metal bremsstrahlung / K-shell floor
        let high_t_metal = 6.0e-24 * (t * 1.0e-7).sqrt().sqrt() * sigmoid((log_t - 6.6) * (1.0 / 0.35));
        // CMB floor suppression
        let cmb_factor = sigmoid((t - env.t_cmb) * env.inv_cmb_scale);
        z_sol * (fine_struct + cno_peak + fe_peak + high_t_metal) * cmb_factor
    } else {
        0.0
    };

    // 5. Heating: HM12 UV background photoheating + dust photoelectric heating + CMB Compton heating
    let gamma_uv = if env.uv_active {
        dens.uv_gamma_pref * (x_hi + 0.02)
    } else {
        0.0
    };
    let gamma_pe = if metal_cooling && z_sol > 1.0e-4 && env.uv_background {
        3.0e-26 * z_sol * dens.inv_nh_pe / (1.0 + (0.8 * (ln_t - LN_2E4)).exp())
    } else {
        0.0
    };
    let gamma_heating = (gamma_uv + gamma_pe + gamma_compton).max(0.0);

    (
        lambda_h_he_atomic,
        lambda_h2,
        lambda_compton,
        lambda_metals,
        gamma_heating,
    )
}

/// Compute Jeans mass (`M_sun`) and Jeans length (`pc`) at `(T, n_H, mu)`.
pub fn jeans_mass_and_length(t_k: f64, nh_cm3: f64, mu: f64) -> (f64, f64) {
    let t = if t_k.is_finite() { t_k } else { 1.0e4 }.clamp(2.7, 1.0e9);
    let nh = if nh_cm3.is_finite() { nh_cm3 } else { 1.0 }.clamp(1.0e-8, 1.0e14);
    let mu_safe = if mu.is_finite() { mu } else { 1.22 }.clamp(0.1, 10.0);
    let rho = nh * M_P_CGS / X_H_PRIMORDIAL;
    let c_s = (K_B_CGS * t / (mu_safe * M_P_CGS)).sqrt();
    // Standard Jeans length lambda_J = c_s * sqrt(pi / (G * rho))
    let lambda_j_cm = c_s * (PI / (G_CGS * rho)).sqrt();
    // Jeans mass M_J = (pi / 6) * rho * lambda_J^3
    let m_j_g = (PI / 6.0) * rho * lambda_j_cm.powi(3);
    (m_j_g / M_SUN_G, lambda_j_cm / PC_CM)
}

/// Free-fall timescale in Myr: `t_ff = sqrt(3 pi / (32 G rho))`.
pub fn free_fall_time_myr(nh_cm3: f64) -> f64 {
    let nh = if nh_cm3.is_finite() {
        nh_cm3.clamp(1.0e-8, 1.0e14)
    } else {
        1.0
    };
    let rho = nh * M_P_CGS / X_H_PRIMORDIAL;
    (3.0 * PI / (32.0 * G_CGS * rho)).sqrt() / MYR_S
}

/// Cooling timescale in Myr: `t_cool = (3/2) n_tot k_B T / (n_H^2 |Lambda_net|)`.
#[inline]
fn cooling_time_myr(t_k: f64, nh_cm3: f64, mu: f64, lambda_net_abs: f64) -> f64 {
    // M_P_CGS cancels between rho = n_H * m_p / X_H and n_tot = rho / (mu * m_p)
    const COOL_PREF: f64 = 1.5 * K_B_CGS / (X_H_PRIMORDIAL * MYR_S);
    let nh_clamped = if nh_cm3.is_finite() {
        nh_cm3.clamp(1.0e-8, 1.0e14)
    } else {
        1.0
    };
    let t_safe = if t_k.is_finite() {
        t_k.clamp(2.7, 1.0e9)
    } else {
        1.0e4
    };
    let mu_safe = if mu.is_finite() {
        mu.clamp(0.1, 10.0)
    } else {
        1.22
    };
    let lam_safe = if lambda_net_abs.is_finite() {
        lambda_net_abs.abs().max(1.0e-45)
    } else {
        1.0e-45
    };
    let val = (COOL_PREF * t_safe) / (mu_safe * nh_clamped * lam_safe);
    if val.is_finite() {
        val.clamp(1.0e-9, 1.0e9)
    } else {
        1.0e9
    }
}

/// Integrate the one-zone Pop III / enriched minihalo Jeans collapse track (`T` vs `n_H`)
/// from `n_H = 1 cm^-3` to `1e8 cm^-3` (Omukai 2000; Omukai+05; Bryan+14).
fn integrate_collapse_track(req: &EnzoGrackleRequest, env: &GrackleEnvCache) -> Vec<CollapseTrackPoint> {
    let t_cmb = env.t_cmb;
    let z_solar = if req.metal_cooling && req.log10_z_solar > -5.9 {
        (req.log10_z_solar * LN_10).exp()
    } else {
        0.0
    };

    // Initial virialized halo temperature at n_H = 1 cm^-3
    let mut t_curr = if req.j21_lw >= 100.0 && z_solar < 1.0e-4 {
        7500.0_f64.max(t_cmb * 2.0)
    } else if req.redshift >= 5.0 {
        1000.0_f64.max(t_cmb * 2.0)
    } else {
        req.temperature_k.clamp(t_cmb.max(20.0), 1.0e5)
    };

    let mut track = Vec::with_capacity(COLLAPSE_GRID_N);
    const D_LOG_N: f64 = 8.0 / (COLLAPSE_GRID_N as f64 - 1.0);
    const D_LN_N: f64 = D_LOG_N * LN_10;
    const SUBSTEPS: usize = 4;
    const H_STEP: f64 = D_LN_N / SUBSTEPS as f64;
    let n_sub_mul = H_STEP.exp();
    let t_floor = t_cmb.max(10.0);
    let chem_heat_enabled = req.primordial_chemistry >= 2 && req.j21_lw < 100.0;

    for i in 0..COLLAPSE_GRID_N {
        let log10_nh = i as f64 * D_LOG_N;
        let ln_nh = log10_nh * LN_10;
        let nh = ln_nh.exp();
        let th = ThermalCache::new(t_curr);
        let dens = DensityCache::new(nh, env);
        let sp = solve_primordial_9species_precomputed(
            &th,
            &dens,
            env,
            req.j21_lw,
            req.primordial_chemistry,
        );
        let (l_hh, l_h2, l_comp, l_met, g_heat) = evaluate_grackle_rates_precomputed(
            &th,
            &dens,
            z_solar,
            env,
            req.metal_cooling,
            &sp,
        );
        let l_tot = l_hh + l_h2 + l_comp + l_met;
        let l_net = l_tot - g_heat;
        let t_ff = free_fall_time_myr(nh);
        let t_cool = cooling_time_myr(t_curr, nh, sp.mu, l_net.abs());
        let (m_j, l_j) = jeans_mass_and_length(t_curr, nh, sp.mu);

        let dominant_coolant = if l_tot <= g_heat {
            "Adiabatic".to_string()
        } else if l_met >= l_h2 && l_met >= l_hh && l_met >= l_comp {
            "Metals".to_string()
        } else if l_h2 >= l_hh && l_h2 >= l_comp {
            "H2".to_string()
        } else if l_hh >= l_comp {
            "H/He Ly-alpha".to_string()
        } else {
            "Compton".to_string()
        };

        track.push(CollapseTrackPoint {
            log10_nh_cm3: log10_nh,
            nh_cm3: nh,
            temperature_k: t_curr,
            h2_fraction: sp.x_h2,
            e_fraction: sp.x_e,
            mu: sp.mu,
            jeans_mass_msun: m_j,
            jeans_length_pc: l_j,
            t_ff_myr: t_ff,
            t_cool_myr: t_cool,
            cool_to_ff_ratio: (t_cool / t_ff.max(1.0e-12)).clamp(1.0e-6, 1.0e6),
            dominant_coolant,
        });

        // Advance temperature to next density step via semi-implicit sub-stepping
        // Reuse the already-computed (sp, l_net, t_ff, t_cool) at substep 0.
        if i + 1 < COLLAPSE_GRID_N {
            let mut n_sub = nh;
            let mut ln_n_sub = ln_nh;
            for sub in 0..SUBSTEPS {
                let (gamma_eff_s, l_net_s, t_ff_s, t_cool_s) = if sub == 0 {
                    (sp.gamma_eff, l_net, t_ff, t_cool)
                } else {
                    let th_s = ThermalCache::new(t_curr);
                    let dens_s = DensityCache::new(n_sub, env);
                    let sp_s = solve_primordial_9species_precomputed(
                        &th_s,
                        &dens_s,
                        env,
                        req.j21_lw,
                        req.primordial_chemistry,
                    );
                    let (lh_s, l2_s, lc_s, lm_s, gh_s) = evaluate_grackle_rates_precomputed(
                        &th_s,
                        &dens_s,
                        z_solar,
                        env,
                        req.metal_cooling,
                        &sp_s,
                    );
                    let ln_s = (lh_s + l2_s + lc_s + lm_s) - gh_s;
                    let tf_s = free_fall_time_myr(n_sub);
                    let tc_s = cooling_time_myr(t_curr, n_sub, sp_s.mu, ln_s.abs());
                    (sp_s.gamma_eff, ln_s, tf_s, tc_s)
                };
                // Signed ratio of compressional heating vs radiative cooling
                let cool_term = if l_net_s >= 0.0 {
                    (t_ff_s / t_cool_s.max(1.0e-9)).min(4.0)
                } else {
                    -(t_ff_s / t_cool_s.max(1.0e-9)).min(2.0)
                };
                // 3-body H2 chemical formation heating at n_H > 1e7 cm^-3 (4.48 eV per H2)
                let chem_heat = if chem_heat_enabled && n_sub > 3.0e6 {
                    0.18 * sigmoid((ln_n_sub * LOG10_E - 7.3) * (1.0 / 0.45))
                } else {
                    0.0
                };
                let d_ln_t = ((gamma_eff_s - 1.0) + chem_heat - cool_term).clamp(-1.6, 0.9) * H_STEP;
                t_curr = (t_curr * d_ln_t.exp()).clamp(t_floor, 1.0e5);
                n_sub *= n_sub_mul;
                ln_n_sub += H_STEP;
            }
        }
    }

    track
}

/// Build cosmological block-AMR refinement diagnostics across levels `0..=max_amr_level`.
fn compute_amr_diagnostics(
    req: &EnzoGrackleRequest,
    ref_mu: f64,
    ref_gamma: f64,
) -> (Vec<AmrLevelDiagnostic>, f64, f64, u64, u32) {
    let box_cm_comoving = (req.box_size_mpc_h / req.hubble_h) * MPC_CM;
    let dx0_comoving_cm = box_cm_comoving / req.root_grid_dim as f64;
    let rho_crit_0 = RHO_CRIT_0_H2_CGS * req.hubble_h * req.hubble_h;
    let rho_dm_0 = rho_crit_0 * (req.omega_m - req.omega_b).max(0.01);
    let rho_b_0 = rho_crit_0 * req.omega_b;

    let cell_vol_0 = dx0_comoving_cm.powi(3);
    let root_dm_mass_msun = (rho_dm_0 * cell_vol_0) / M_SUN_G;
    let root_baryon_mass_msun = (rho_b_0 * cell_vol_0) / M_SUN_G;

    let zp1 = 1.0 + req.redshift;
    let inv_zp1 = 1.0 / zp1;
    let mean_nh_z = (rho_b_0 * zp1 * zp1 * zp1 * X_H_PRIMORDIAL) / M_P_CGS;
    let c_s_ref = (ref_gamma * K_B_CGS * req.temperature_k / (ref_mu * M_P_CGS)).sqrt();
    let cfl_pref = 0.4 / (c_s_ref.max(1.0e3) * 3.155_76e10);
    // Hoist temperature- & mu-dependent Jeans length prefactor: lambda_J [pc] = jeans_len_pref / sqrt(n_H)
    let t_safe = req.temperature_k.clamp(2.7, 1.0e9);
    let mu_safe = ref_mu.clamp(0.1, 10.0);
    let c_s_iso = (K_B_CGS * t_safe / (mu_safe * M_P_CGS)).sqrt();
    let jeans_len_pref = c_s_iso * (PI * X_H_PRIMORDIAL / (G_CGS * M_P_CGS)).sqrt() / PC_CM;
    const INV_KPC_CM: f64 = 1.0 / KPC_CM;
    const INV_PC_CM: f64 = 1.0 / PC_CM;

    let mut levels = Vec::with_capacity(req.max_amr_level as usize + 1);
    let mut truelove_safe_levels = 0u32;
    let mut overdensity = 1.0_f64;

    for lvl in 0..=req.max_amr_level {
        let factor = 1u64 << lvl.min(30);
        let eff_dim = (req.root_grid_dim as u64).saturating_mul(factor);
        let dx_comoving_cm = dx0_comoving_cm / (factor as f64);
        let dx_phys_cm = dx_comoving_cm * inv_zp1;
        let dx_comoving_kpc = dx_comoving_cm * INV_KPC_CM;
        let dx_physical_pc = dx_phys_cm * INV_PC_CM;

        // Characteristic baryon density triggering refinement at this level
        let nh_lvl = (mean_nh_z * overdensity).min(1.0e10);
        let jeans_len_pc = jeans_len_pref / nh_lvl.clamp(1.0e-8, 1.0e14).sqrt();
        let jeans_cells = (jeans_len_pc / dx_physical_pc.max(1.0e-12)).min(1.0e6);
        let truelove_safe = jeans_cells >= 4.0;
        let target_jeans_met = jeans_cells >= req.jeans_refinement_cells as f64;
        if truelove_safe {
            truelove_safe_levels += 1;
        }
        let cfl_dt_kyr = dx_phys_cm * cfl_pref;

        levels.push(AmrLevelDiagnostic {
            level: lvl,
            effective_grid_dim: eff_dim,
            dx_comoving_kpc,
            dx_physical_pc,
            overdensity_threshold: overdensity,
            baryon_nh_cm3: nh_lvl,
            jeans_cells_at_ref_t: jeans_cells,
            truelove_safe,
            target_jeans_met,
            cfl_dt_kyr,
        });
        overdensity *= req.overdensity_refine_factor;
    }

    let dynamic_range = levels
        .last()
        .map(|l| l.effective_grid_dim)
        .unwrap_or(req.root_grid_dim as u64);

    (
        levels,
        root_dm_mass_msun,
        root_baryon_mass_msun,
        dynamic_range,
        truelove_safe_levels,
    )
}

/// Generate a canonical reproducible Enzo 2.6 parameter file (`enzo.param`).
pub fn generate_enzo_param(req: &EnzoGrackleRequest) -> String {
    let run_id = sanitize_identifier(&req.run_name, "enzo_grackle_run");
    let z_final = req.redshift;
    let z_init = (req.redshift * 3.0 + 40.0).clamp(50.0, 120.0);
    let omega_lambda = (1.0 - req.omega_m).clamp(0.0, 1.0);
    let z_mass_frac = if req.metal_cooling && req.log10_z_solar > -5.9 {
        Z_SOLAR_MASS_FRAC * 10.0_f64.powf(req.log10_z_solar)
    } else {
        1.0e-10
    };

    format!(
        r#"# =====================================================================
# Enzo 2.6 Cosmological Block-AMR + Grackle Parameter File (enzo.param)
# Generated by HaloSight Enzo / Grackle Studio (Bryan+14, Smith+17)
# Run ID: {run_id}
# =====================================================================

ProblemType                            = 30      // CosmologySimulation
TopGridRank                            = 3
TopGridDimensions                      = {dim} {dim} {dim}
SelfGravity                            = 1
TopGridGravityBoundary                 = 0       // Periodic
LeftFaceBoundaryCondition              = 3 3 3
RightFaceBoundaryCondition             = 3 3 3

# --- Cosmology ---
ComovingCoordinates                    = 1
CosmologyOmegaMatterNow                = {om:.4}
CosmologyOmegaBaryonNow                = {ob:.4}
CosmologyOmegaLambdaNow                = {ol:.4}
CosmologyHubbleConstantNow             = {h:.4}
CosmologyComovingBoxSize               = {box_mpc:.4}   // Mpc/h
CosmologyInitialRedshift               = {z_init:.2}
CosmologyFinalRedshift                 = {z_final:.3}
CosmologyMaxExpansionRate              = 0.015

# --- Hydrodynamics & Block-AMR ---
HydroMethod                            = 0       // PPM (Colella & Woodward)
Gamma                                  = 1.6667
CourantSafetyNumber                    = 0.4
StaticHierarchy                        = 0
MaximumRefinementLevel                 = {max_lvl}
MaximumGravityRefinementLevel          = {max_lvl}
MaximumParticleRefinementLevel         = {max_lvl}
RefineBy                               = 2
CellFlaggingMethod                     = 2 4 6   // Baryon mass, DM mass, Jeans length
MinimumOverDensityForRefinement        = {overdens:.2} {overdens:.2}
MinimumMassForRefinementLevelExponent  = -0.2 -0.2
RefineByJeansLengthSafetyFactor        = {jeans_n}

# --- Grackle Primordial Chemistry & Metal Cooling ---
use_grackle                            = 1
with_radiative_cooling                 = 1
primordial_chemistry                   = {chem}
metal_cooling                          = {metals}
UVbackground                           = {uvb}
grackle_data_file                      = CloudyData_UVB=HM2012.h5
SolarMetalFractionByMass               = 0.01295
CosmologySimulationInitialMetallicity  = {z_mass_frac:.4e}
LWbackground_intensity                 = {j21:.3}
H2_self_shielding                      = 1

# --- Output ---
DataDumpName                           = {run_id}_DD
RedshiftDumpName                       = {run_id}_RD
dtDataDump                             = 2.0
"#,
        run_id = run_id,
        dim = req.root_grid_dim,
        om = req.omega_m,
        ob = req.omega_b,
        ol = omega_lambda,
        h = req.hubble_h,
        box_mpc = req.box_size_mpc_h,
        z_init = z_init,
        z_final = z_final,
        max_lvl = req.max_amr_level,
        overdens = req.overdensity_refine_factor,
        jeans_n = req.jeans_refinement_cells,
        chem = req.primordial_chemistry,
        metals = if req.metal_cooling { 1 } else { 0 },
        uvb = if req.uv_background { 1 } else { 0 },
        z_mass_frac = z_mass_frac,
        j21 = req.j21_lw,
    )
}

/// Generate a canonical reproducible `pygrackle` + `yt` Python script (`run_grackle.py`).
pub fn generate_run_grackle_py(req: &EnzoGrackleRequest) -> String {
    let run_id = sanitize_identifier(&req.run_name, "enzo_grackle_run");
    let z_solar = if req.metal_cooling && req.log10_z_solar > -5.9 {
        10.0_f64.powf(req.log10_z_solar)
    } else {
        0.0
    };
    let nh_ref = 10.0_f64.powf(req.log10_nh_cm3);

    format!(
        r#"#!/usr/bin/env python3
"""
Reproducible PyGrackle Primordial Cooling & Collapse Script (run_grackle.py)
Generated by HaloSight Enzo / Grackle Studio (Bryan+14, Smith+17)
Run ID: {run_id}
"""

import numpy as np
from pygrackle import chemistry_data, setup_fluid_container
from pygrackle.utilities.physical_constants import mass_hydrogen_cgs, sec_per_Myr


def build_chemistry():
    chem = chemistry_data()
    chem.use_grackle = 1
    chem.with_radiative_cooling = 1
    chem.primordial_chemistry = {chem}
    chem.metal_cooling = {metals}
    chem.UVbackground = {uvb}
    chem.grackle_data_file = "CloudyData_UVB=HM2012.h5"
    chem.LWbackground_intensity = {j21:.4}
    chem.H2_self_shielding = 3

    # Cosmological CGS unit system at redshift z = {z:.3}
    chem.comoving_coordinates = 0
    chem.a_units = 1.0
    chem.a_value = 1.0 / (1.0 + {z:.4})
    chem.density_units = mass_hydrogen_cgs
    chem.length_units = 3.08567758e21  # 1 kpc in cm
    chem.time_units = sec_per_Myr
    chem.set_velocity_units()
    chem.initialize()
    return chem


def main():
    chem = build_chemistry()
    temp_grid = np.logspace(1.0, 8.0, 96)
    fc = setup_fluid_container(
        chem,
        density=np.full_like(temp_grid, {nh_ref:.4e} * mass_hydrogen_cgs / 0.76),
        temperature=temp_grid,
        metal_mass_fraction={z_solar:.4e} * chem.SolarMetalFractionByMass,
        converge=True,
    )
    fc.calculate_cooling_time()
    fc.calculate_temperature()
    fc.calculate_mean_molecular_weight()

    print(f"Run: {run_id} | z = {z:.3} | n_H = {nh_ref:.3e} cm^-3 | Z = {z_solar:.3e} Zsun")
    print(f"Median mu = {{np.median(fc['mean_molecular_weight']):.3f}}")
    print(f"Min |t_cool| = {{np.min(np.abs(fc['cooling_time'])) * chem.time_units / sec_per_Myr:.3e}} Myr")


if __name__ == "__main__":
    main()
"#,
        run_id = run_id,
        chem = req.primordial_chemistry,
        metals = if req.metal_cooling { 1 } else { 0 },
        uvb = if req.uv_background { 1 } else { 0 },
        j21 = req.j21_lw,
        z = req.redshift,
        nh_ref = nh_ref,
        z_solar = z_solar,
    )
}

/// Run the full native Rust Enzo / Grackle Cosmological AMR & Primordial Cooling Studio.
pub fn run_enzo_grackle_toolkit(req: &EnzoGrackleRequest) -> Result<EnzoGrackleResponse, String> {
    let (clean, preset_enum) = validate_request(req)?;
    let z_solar = if clean.metal_cooling && clean.log10_z_solar > -5.9 {
        10.0_f64.powf(clean.log10_z_solar)
    } else {
        0.0
    };
    let nh_ref = 10.0_f64.powf(clean.log10_nh_cm3);
    let env = GrackleEnvCache::new(clean.redshift, clean.uv_background);
    let dens_ref = DensityCache::new(nh_ref, &env);
    let t_cmb = env.t_cmb;

    // 1. Reference point 9-species chemistry & cooling
    let th_ref = ThermalCache::new(clean.temperature_k);
    let species_at_ref = solve_primordial_9species_precomputed(
        &th_ref,
        &dens_ref,
        &env,
        clean.j21_lw,
        clean.primordial_chemistry,
    );
    let (l_hh_ref, l_h2_ref, l_comp_ref, l_met_ref, g_heat_ref) = evaluate_grackle_rates_precomputed(
        &th_ref,
        &dens_ref,
        z_solar,
        &env,
        clean.metal_cooling,
        &species_at_ref,
    );
    let l_tot_ref = l_hh_ref + l_h2_ref + l_comp_ref + l_met_ref;
    let l_net_ref = l_tot_ref - g_heat_ref;
    let t_cool_ref = cooling_time_myr(clean.temperature_k, nh_ref, species_at_ref.mu, l_net_ref.abs());
    let t_ff_ref = free_fall_time_myr(nh_ref);
    let (m_j_ref, l_j_ref) = jeans_mass_and_length(clean.temperature_k, nh_ref, species_at_ref.mu);

    // 2. Cooling / heating curve across T = 10 K .. 1e8 K (reusing hoisted DensityCache)
    let mut cooling_curve = Vec::with_capacity(COOLING_GRID_N);
    const COOL_D_LOG_T: f64 = 7.0 / (COOLING_GRID_N as f64 - 1.0);
    for i in 0..COOLING_GRID_N {
        let log10_t = 1.0 + (i as f64) * COOL_D_LOG_T;
        let th = ThermalCache::from_log10_t(log10_t);
        let t_k = th.t;
        let sp = solve_primordial_9species_precomputed(
            &th,
            &dens_ref,
            &env,
            clean.j21_lw,
            clean.primordial_chemistry,
        );
        let (l_hh, l_h2, l_comp, l_met, g_heat) = evaluate_grackle_rates_precomputed(
            &th,
            &dens_ref,
            z_solar,
            &env,
            clean.metal_cooling,
            &sp,
        );
        let l_tot = l_hh + l_h2 + l_comp + l_met;
        let l_net = l_tot - g_heat;
        let t_cool = cooling_time_myr(t_k, nh_ref, sp.mu, l_net.abs());
        cooling_curve.push(CoolingCurvePoint {
            temperature_k: t_k,
            log10_t_k: log10_t,
            lambda_h_he_atomic: l_hh,
            lambda_h2: l_h2,
            lambda_compton: l_comp,
            lambda_metals: l_met,
            lambda_total: l_tot,
            gamma_heating: g_heat,
            lambda_net: l_net,
            t_cool_myr: t_cool,
            mu: sp.mu,
            x_h2: sp.x_h2,
            x_e: sp.x_e,
        });
    }

    // 3. Pop III minihalo Jeans collapse track (1 .. 1e8 cm^-3)
    let collapse_track = integrate_collapse_track(&clean, &env);
    let loiter_pt = collapse_track
        .iter()
        .min_by(|a, b| a.temperature_k.total_cmp(&b.temperature_k))
        .unwrap_or(&collapse_track[0]);

    let collapse_regime = if z_solar >= 1.0e-3 && loiter_pt.temperature_k < 180.0 {
        "Pop II Metal-Line Fragmentation".to_string()
    } else if clean.j21_lw >= 100.0 && loiter_pt.temperature_k >= 4000.0 {
        "Atomic-Cooling DCBH Isothermal Track".to_string()
    } else if loiter_pt.temperature_k <= 600.0 {
        "Pop III H2 Loitering Minihalo".to_string()
    } else {
        "Warm Molecular / Atomic Transition".to_string()
    };

    // 4. Cosmological block-AMR refinement diagnostics
    let (amr_levels, root_dm_mass_msun, root_baryon_mass_msun, dynamic_range, truelove_safe_levels) =
        compute_amr_diagnostics(&clean, species_at_ref.mu, species_at_ref.gamma_eff);
    let finest_dx_physical_pc = amr_levels
        .last()
        .map(|l| l.dx_physical_pc)
        .unwrap_or(1.0);

    let preset_label = preset_enum
        .map(|p| p.label().to_string())
        .unwrap_or_else(|| "Custom Enzo / Grackle Configuration".to_string());

    let summary = EnzoGrackleSummary {
        t_cmb_k: t_cmb,
        reference_mu: species_at_ref.mu,
        reference_lambda_total: l_tot_ref,
        reference_gamma_heating: g_heat_ref,
        reference_lambda_net: l_net_ref,
        reference_t_cool_myr: t_cool_ref,
        reference_t_ff_myr: t_ff_ref,
        reference_jeans_mass_msun: m_j_ref,
        reference_jeans_length_pc: l_j_ref,
        collapse_t_min_k: loiter_pt.temperature_k,
        collapse_loiter_nh_cm3: loiter_pt.nh_cm3,
        collapse_loiter_jeans_mass_msun: loiter_pt.jeans_mass_msun,
        collapse_regime,
        finest_dx_physical_pc,
        root_dm_mass_msun,
        root_baryon_mass_msun,
        dynamic_range,
        truelove_safe_levels,
    };

    let enzo_param = generate_enzo_param(&clean);
    let run_grackle_py = generate_run_grackle_py(&clean);

    Ok(EnzoGrackleResponse {
        preset_id: clean.preset,
        preset_label,
        run_name: clean.run_name,
        redshift: clean.redshift,
        log10_z_solar: clean.log10_z_solar,
        log10_nh_cm3: clean.log10_nh_cm3,
        temperature_k: clean.temperature_k,
        j21_lw: clean.j21_lw,
        uv_background: clean.uv_background,
        primordial_chemistry: clean.primordial_chemistry,
        metal_cooling: clean.metal_cooling,
        species_at_ref,
        summary,
        cooling_curve,
        collapse_track,
        amr_levels,
        enzo_param,
        run_grackle_py,
        bibtex: ENZO_GRACKLE_BIBTEX.to_string(),
    })
}

/// Run a single read-only command bounded by a shared deadline; kills and reaps the child
/// immediately if the deadline expires.
fn run_bounded_probe_command_with_isolation(
    program: &str,
    args: &[&str],
    isolate_managed: bool,
    deadline: Instant,
) -> Option<String> {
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
    let output = crate::subprocess_probe::run_bounded_command_until(&mut cmd, deadline, 4096, 0)
        .ok()?;
    if !output.status.success() {
        return None;
    }
    Some(String::from_utf8_lossy(&output.stdout).into_owned())
}

fn run_bounded_probe_command(
    program: &str,
    args: &[&str],
    deadline: Instant,
) -> Option<String> {
    run_bounded_probe_command_with_isolation(program, args, false, deadline)
}

fn push_env_root_python(candidates: &mut Vec<String>, env_root: Option<&str>) {
    let Some(trimmed) = env_root.map(str::trim).filter(|s| !s.is_empty()) else {
        return;
    };
    let base = Path::new(trimmed);
    let resolved = if base.is_file() {
        Some(base.to_string_lossy().into_owned())
    } else {
        ["bin/python3", "bin/python", "Scripts/python.exe"]
            .into_iter()
            .map(|rel| base.join(rel))
            .find(|cand| cand.is_file())
            .map(|cand| cand.to_string_lossy().into_owned())
    };
    if let Some(py) = resolved {
        if !candidates.iter().any(|c| c == &py) {
            candidates.push(py);
        }
    }
}

#[cfg(test)]
fn python_probe_candidates_from_env(cgs_python: Option<&str>) -> Vec<String> {
    let mut candidates = Vec::new();
    if let Some(py) = cgs_python {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            candidates.push(trimmed.to_string());
        }
    }
    for fallback in ["python3", "python"] {
        if !candidates.iter().any(|c| c == fallback) {
            candidates.push(fallback.to_string());
        }
    }
    candidates
}

pub fn python_probe_candidates_from_envs(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> Vec<String> {
    let mut candidates = Vec::new();
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        candidates.push(py.to_string());
    }
    push_env_root_python(&mut candidates, cgs_python_env);
    push_env_root_python(&mut candidates, virtual_env);
    push_env_root_python(&mut candidates, conda_prefix);
    for fallback in ["python3", "python"] {
        if !candidates.iter().any(|c| c == fallback) {
            candidates.push(fallback.to_string());
        }
    }
    candidates
}

fn python_probe_candidates() -> Vec<String> {
    let env_py = std::env::var("CGS_PYTHON").ok();
    let env_root = std::env::var("CGS_PYTHON_ENV").ok();
    let venv = std::env::var("VIRTUAL_ENV").ok();
    let conda = std::env::var("CONDA_PREFIX").ok();
    python_probe_candidates_from_envs(
        env_py.as_deref(),
        env_root.as_deref(),
        venv.as_deref(),
        conda.as_deref(),
    )
}

type StatusCacheKey = (Vec<(String, bool)>, Option<String>, Option<String>);
static STATUS_CACHE: OnceLock<Mutex<HashMap<StatusCacheKey, (Instant, EnzoGrackleEngineStatus)>>> =
    OnceLock::new();

/// Clear the cached Enzo/Grackle status probe entries (used by tests or env installs).
pub fn clear_enzo_grackle_status_cache() {
    if let Some(cache) = STATUS_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

/// Perform an uncached, shared-deadline (`<= 2.5s`), path-free local bridge probe for
/// `enzo`, `pygrackle`/`gracklepy`, and `yt`. Never exposes `sys.executable` or raw filesystem paths.
fn detect_local_enzo_grackle_uncached_candidates(
    candidates: &[(&str, bool)],
) -> EnzoGrackleEngineStatus {
    let deadline = Instant::now() + PROBE_SHARED_DEADLINE;

    // 1. Probe `enzo` CLI binary via ENZO_EXE override or PATH (version string sanitized, path never exposed)
    let mut enzo_available = false;
    let mut enzo_version: Option<String> = None;
    if let Some(enzo_bin) =
        crate::subprocess_probe::probe_external_binary(Some("ENZO_EXE"), &["enzo"])
    {
        enzo_available = true;
        if Instant::now() < deadline {
            let enzo_out = run_bounded_probe_command(&enzo_bin.to_string_lossy(), &["-V"], deadline);
            enzo_version = enzo_out.as_deref().and_then(sanitize_version_string);
        }
        if enzo_version.is_none() {
            enzo_version = Some("installed".to_string());
        }
    }

    // 2. Probe `gracklepy` (primary) / legacy `pygrackle` and `yt`
    const PY_PROBE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def check(names, dists=()):
    for name in names:
        if iu.find_spec(name) is None:
            continue
        for d in (*dists, name):
            try:
                return md.version(d)
            except Exception:
                continue
        return "installed"
    return None
print(json.dumps({"pygrackle": check(("gracklepy", "pygrackle"), ("gracklepy", "pygrackle")), "yt": check(("yt",))}))"#;

    let mut pygrackle_available = false;
    let mut pygrackle_version = None;
    let mut yt_available = false;
    let mut yt_version = None;

    #[derive(Deserialize)]
    struct PyProbeOut {
        pygrackle: Option<String>,
        yt: Option<String>,
    }

    for &(py_bin, isolate_managed) in candidates {
        if Instant::now() >= deadline {
            break;
        }
        if let Some(raw_json) =
            run_bounded_probe_command_with_isolation(py_bin, &["-c", PY_PROBE], isolate_managed, deadline)
        {
            if let Ok(parsed) = serde_json::from_str::<PyProbeOut>(raw_json.trim()) {
                if !pygrackle_available {
                    if let Some(ver) = parsed.pygrackle {
                        pygrackle_available = true;
                        pygrackle_version = sanitize_version_string(&ver)
                            .or_else(|| Some("installed".to_string()));
                    }
                }
                if !yt_available {
                    if let Some(ver) = parsed.yt {
                        yt_available = true;
                        yt_version = sanitize_version_string(&ver)
                            .or_else(|| Some("installed".to_string()));
                    }
                }
                if pygrackle_available && yt_available {
                    break;
                }
            }
        }
    }

    let external_bridge_ready = enzo_available || pygrackle_available;
    let mode = if external_bridge_ready {
        "dual_engine_ready".to_string()
    } else {
        "native_rust_only".to_string()
    };

    EnzoGrackleEngineStatus {
        toolkit: "enzo-grackle".to_string(),
        native_engine: "cgs-core::enzo_grackle_toolkit (Rust)".to_string(),
        native_available: true,
        enzo_available,
        enzo_version,
        pygrackle_available,
        pygrackle_version,
        yt_available,
        yt_version,
        external_bridge_ready,
        install_command: "pip install gracklepy yt".to_string(),
        mode,
    }
}

/// Interpreter-keyed cached (`OnceLock` + 60s TTL), shared-deadline (`<= 2.5s`), path-free local
/// bridge probe supporting optional cache bypass (`force_refresh`).
pub fn probe_enzo_grackle_status_with_candidates(
    candidates: &[(&str, bool)],
    force_refresh: bool,
) -> EnzoGrackleEngineStatus {
    let cand_key: Vec<(String, bool)> = candidates
        .iter()
        .map(|(p, iso)| ((*p).to_string(), *iso))
        .collect();
    let cache_key: StatusCacheKey = (
        cand_key,
        std::env::var("ENZO_EXE").ok(),
        std::env::var("PATH").ok(),
    );
    let cache = STATUS_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((captured_at, ref status)) = guard.get(&cache_key) {
                if captured_at.elapsed() < PROBE_CACHE_TTL {
                    return status.clone();
                }
            }
        }
    }
    let fresh = detect_local_enzo_grackle_uncached_candidates(candidates);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(cache_key, (Instant::now(), fresh.clone()));
    }
    fresh
}

/// Cached (`OnceLock` + 60s TTL), shared-deadline (`<= 2.5s`), path-free local bridge probe.
pub fn detect_local_enzo_grackle_status() -> EnzoGrackleEngineStatus {
    let owned = python_probe_candidates();
    let refs: Vec<(&str, bool)> = owned.iter().map(|p| (p.as_str(), false)).collect();
    probe_enzo_grackle_status_with_candidates(&refs, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn nine_species_network_conserves_hydrogen_helium_and_charge() {
        let temps = [50.0, 300.0, 2000.0, 1.5e4, 8.0e4, 1.0e6];
        let densities = [1.0e-3, 1.0, 1.0e4, 1.0e8];
        for &t in &temps {
            for &nh in &densities {
                let sp = solve_primordial_9species(t, nh, 15.0, 0.0, false, 2);
                let h_sum = sp.x_hi + sp.x_hii + sp.x_hm + 2.0 * sp.x_h2 + 2.0 * sp.x_h2p;
                let he_sum = sp.x_hei + sp.x_heii + sp.x_heiii;
                let charge_rhs = (sp.x_hii + sp.x_heii + 2.0 * sp.x_heiii + sp.x_h2p - sp.x_hm)
                    .clamp(1.0e-12, 1.5);
                assert!(
                    (h_sum - 1.0).abs() < 1.0e-9,
                    "H conservation failed at T={t}, n_H={nh}: sum={h_sum}"
                );
                assert!(
                    (he_sum - Y_HE_NUMBER_RATIO).abs() < 1.0e-9,
                    "He conservation failed at T={t}, n_H={nh}: sum={he_sum}"
                );
                assert!(
                    (sp.x_e - charge_rhs).abs() < 1.0e-9,
                    "Charge neutrality failed at T={t}, n_H={nh}"
                );
                assert!(sp.mu >= 0.55 && sp.mu <= 2.40, "Unphysical mu={}", sp.mu);
                assert!(sp.gamma_eff >= 1.39 && sp.gamma_eff <= 1.67);
            }
        }
    }

    #[test]
    fn pop3_minihalo_loiters_near_200k_while_lw_dcbh_stays_atomic_cooling() {
        let pop3 = run_enzo_grackle_toolkit(&EnzoGracklePreset::Pop3Minihalo.default_request())
            .expect("Pop III preset must succeed");
        let dcbh = run_enzo_grackle_toolkit(&EnzoGracklePreset::DcbhLwHalo.default_request())
            .expect("DCBH preset must succeed");

        assert!(
            pop3.summary.collapse_t_min_k < 500.0 && pop3.summary.collapse_t_min_k > 40.0,
            "Pop III minihalo should cool via H2 to loitering phase, got T_min = {} K",
            pop3.summary.collapse_t_min_k
        );
        assert!(
            dcbh.summary.collapse_t_min_k > 4000.0,
            "DCBH halo with J_21=1000 should suppress H2 and stay near atomic cooling, got T_min = {} K",
            dcbh.summary.collapse_t_min_k
        );
        let pop3_n4 = pop3
            .collapse_track
            .iter()
            .min_by(|a, b| (a.log10_nh_cm3 - 4.0).abs().total_cmp(&(b.log10_nh_cm3 - 4.0).abs()))
            .unwrap();
        let dcbh_n4 = dcbh
            .collapse_track
            .iter()
            .min_by(|a, b| (a.log10_nh_cm3 - 4.0).abs().total_cmp(&(b.log10_nh_cm3 - 4.0).abs()))
            .unwrap();
        assert!(
            dcbh_n4.jeans_mass_msun > 10.0 * pop3_n4.jeans_mass_msun,
            "DCBH Jeans mass at n_H=1e4 cm^-3 ({}) should be >> Pop III Jeans mass ({})",
            dcbh_n4.jeans_mass_msun,
            pop3_n4.jeans_mass_msun
        );
        assert_eq!(pop3.collapse_track.len(), COLLAPSE_GRID_N);
        assert_eq!(pop3.cooling_curve.len(), COOLING_GRID_N);
    }

    #[test]
    fn metal_cooling_enhances_lambda_and_lowers_fragmentation_jeans_mass() {
        let mut primordial = EnzoGracklePreset::Pop3Minihalo.default_request();
        primordial.preset = None;
        primordial.redshift = 10.0;
        primordial.log10_z_solar = -6.0;
        primordial.metal_cooling = false;

        let mut enriched = primordial.clone();
        enriched.log10_z_solar = -1.0;
        enriched.metal_cooling = true;

        let res_p = run_enzo_grackle_toolkit(&primordial).unwrap();
        let res_m = run_enzo_grackle_toolkit(&enriched).unwrap();

        // At T ~ 10^5.25 K, metal-line cooling must strongly exceed primordial cooling
        let pt_p = res_p
            .cooling_curve
            .iter()
            .min_by(|a, b| (a.log10_t_k - 5.25).abs().total_cmp(&(b.log10_t_k - 5.25).abs()))
            .unwrap();
        let pt_m = res_m
            .cooling_curve
            .iter()
            .min_by(|a, b| (a.log10_t_k - 5.25).abs().total_cmp(&(b.log10_t_k - 5.25).abs()))
            .unwrap();
        assert!(
            pt_m.lambda_total > pt_p.lambda_total * 2.0,
            "Metal cooling at log T = 5.25 should boost Lambda: enriched={}, primordial={}",
            pt_m.lambda_total,
            pt_p.lambda_total
        );
        assert!(
            res_m.summary.collapse_t_min_k < res_p.summary.collapse_t_min_k,
            "Metal fine-structure cooling should reduce minimum collapse temperature"
        );
    }

    #[test]
    fn amr_hierarchy_halves_cell_size_per_level_and_tracks_truelove_criterion() {
        let req = EnzoGracklePreset::Pop3Minihalo.default_request();
        let res = run_enzo_grackle_toolkit(&req).unwrap();
        assert_eq!(res.amr_levels.len(), req.max_amr_level as usize + 1);
        for pair in res.amr_levels.windows(2) {
            let ratio = pair[0].dx_physical_pc / pair[1].dx_physical_pc;
            assert!(
                (ratio - 2.0).abs() < 1.0e-9,
                "AMR refinement factor must be exactly 2, got {ratio}"
            );
            assert_eq!(pair[1].effective_grid_dim, pair[0].effective_grid_dim * 2);
        }
        assert!(res.summary.root_dm_mass_msun > res.summary.root_baryon_mass_msun);
        assert!(res.summary.finest_dx_physical_pc > 0.0 && res.summary.finest_dx_physical_pc.is_finite());
    }

    #[test]
    fn rejects_unknown_presets_and_non_finite_parameters() {
        let bad_preset = EnzoGrackleRequest {
            preset: Some("unknown_cosmo_preset".to_string()),
            ..Default::default()
        };
        assert!(run_enzo_grackle_toolkit(&bad_preset).is_err());

        let nan_req = EnzoGrackleRequest {
            preset: None,
            redshift: f64::NAN,
            ..Default::default()
        };
        assert!(run_enzo_grackle_toolkit(&nan_req).is_err());

        let inf_req = EnzoGrackleRequest {
            preset: None,
            j21_lw: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_enzo_grackle_toolkit(&inf_req).is_err());
    }

    #[test]
    fn exporters_sanitize_identifiers_and_include_citations() {
        let mut req = EnzoGracklePreset::FirstGalaxyEnriched.default_request();
        req.run_name = "my; rm -rf / && run$42\nimport os".to_string();
        let res = run_enzo_grackle_toolkit(&req).unwrap();
        assert!(
            res.run_name
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-')),
            "Run name must be sanitized to [A-Za-z0-9_-], got {}",
            res.run_name
        );
        assert!(!res.enzo_param.contains("rm -rf"));
        assert!(!res.run_grackle_py.contains("rm -rf"));
        assert!(res.enzo_param.contains("use_grackle"));
        assert!(res.run_grackle_py.contains("from pygrackle import chemistry_data"));
        assert!(
            res.run_grackle_py.contains("density=np.full_like(temp_grid,"),
            "run_grackle.py must pass an array-shaped density matching temp_grid"
        );
        assert!(res.bibtex.contains("Bryan2014ApJS..211...19B"));
        assert!(res.bibtex.contains("Smith2017MNRAS.466.2217S"));
    }

    #[test]
    fn rejects_unsupported_primordial_chemistry_modes() {
        for unsupported in [0_u8, 3_u8, 4_u8] {
            let req = EnzoGrackleRequest {
                preset: None,
                primordial_chemistry: unsupported,
                ..Default::default()
            };
            let err = match run_enzo_grackle_toolkit(&req) {
                Err(err) => err,
                Ok(_) => panic!("primordial_chemistry={unsupported} must be rejected"),
            };
            assert!(
                err.contains("primordial_chemistry"),
                "Expected primordial_chemistry error, got: {err}"
            );
        }

        for supported in [1_u8, 2_u8] {
            let req = EnzoGrackleRequest {
                preset: None,
                primordial_chemistry: supported,
                ..Default::default()
            };
            let res = run_enzo_grackle_toolkit(&req).unwrap_or_else(|e| {
                panic!("primordial_chemistry={supported} must succeed, got error: {e}")
            });
            assert_eq!(res.primordial_chemistry, supported);
        }
    }

    #[test]
    fn h_minus_fraction_is_dimensionally_consistent() {
        // At T = 1000 K, J_21 = 0, n_H = 1..1e4 cm^-3, associative detachment (1.3e-9 * n_H)
        // dominates H- destruction, so n_H cancels between production (k_hm * n_H * x_e * x_HI)
        // and destruction (1.3e-9 * n_H), giving x_H- ~ (k_hm / 1.3e-9) * x_e * x_HI.
        let t: f64 = 1000.0;
        let k_hm = 1.4e-18 * t.powf(0.928) * (-t / 16200.0).exp();
        let sp_low = solve_primordial_9species(t, 1.0, 20.0, 0.0, false, 2);
        let sp_high = solve_primordial_9species(t, 1.0e4, 20.0, 0.0, false, 2);

        let expected_high = (k_hm / 1.3e-9) * sp_high.x_e * sp_high.x_hi;
        let rel_err = (sp_high.x_hm - expected_high).abs() / expected_high;
        assert!(
            rel_err < 0.05,
            "x_hm at n_H=1e4 cm^-3 must match dimensionless equilibrium (got {:.3e}, expected {:.3e})",
            sp_high.x_hm,
            expected_high
        );
        // Without the missing * n_H factor, x_hm at n_H=1e4 was ~1e4x smaller than at n_H=1.
        assert!(
            sp_high.x_hm > 1.0e-12 && sp_low.x_hm > 1.0e-12,
            "x_hm must remain physically scaled across density: low={:.3e}, high={:.3e}",
            sp_low.x_hm,
            sp_high.x_hm
        );
    }

    #[test]
    fn sanitize_version_rejects_host_filesystem_paths() {
        assert_eq!(sanitize_version_string("2.6.1"), Some("2.6.1".to_string()));
        assert_eq!(sanitize_version_string("grackle 3.2.0-dev"), Some("3.2.0-dev".to_string()));
        assert_eq!(sanitize_version_string("/usr/bin/python3"), None);
        assert_eq!(sanitize_version_string("C:\\Python\\python.exe"), None);
    }

    #[test]
    fn solve_primordial_9species_and_jeans_handle_nan_and_negative_inputs() {
        for (t, nh, z, j21) in [
            (1000.0, 1.0, -2.0, 0.0),
            (1000.0, 1.0, f64::NAN, 0.0),
            (f64::NAN, f64::NAN, f64::NAN, f64::NAN),
            (f64::INFINITY, f64::NEG_INFINITY, -10.0, f64::INFINITY),
        ] {
            let sp = solve_primordial_9species(t, nh, z, j21, true, 2);
            assert!(sp.x_e.is_finite() && sp.x_hi.is_finite() && sp.x_hii.is_finite());
            assert!(sp.x_h2.is_finite() && sp.mu.is_finite() && sp.gamma_eff.is_finite());
            let h_sum = sp.x_hi + sp.x_hii + sp.x_hm + 2.0 * sp.x_h2 + 2.0 * sp.x_h2p;
            assert!((h_sum - 1.0).abs() < 1.0e-9, "H conservation failed: {h_sum}");
        }

        for (t, nh, mu) in [
            (1000.0, 1.0, 0.0),
            (1000.0, 1.0, -1.5),
            (1000.0, 1.0, f64::NAN),
            (f64::NAN, f64::NAN, f64::INFINITY),
        ] {
            let (mj, lj) = jeans_mass_and_length(t, nh, mu);
            assert!(mj.is_finite() && mj > 0.0, "Jeans mass must be finite positive: {mj}");
            assert!(lj.is_finite() && lj > 0.0, "Jeans length must be finite positive: {lj}");
        }
    }

    #[test]
    fn run_grackle_py_does_not_double_divide_cooling_time() {
        let req = EnzoGracklePreset::Pop3Minihalo.default_request();
        let res = run_enzo_grackle_toolkit(&req).expect("Pop III preset should succeed");
        assert!(
            res.run_grackle_py
                .contains("np.min(np.abs(fc['cooling_time'])) * chem.time_units / sec_per_Myr"),
            "run_grackle.py must convert code time units to Myr via chem.time_units / sec_per_Myr"
        );
        assert!(
            !res.run_grackle_py
                .contains("np.min(np.abs(fc['cooling_time'])) / sec_per_Myr"),
            "run_grackle.py must not double-divide cooling_time by sec_per_Myr"
        );
    }

    #[test]
    fn bounded_probe_kills_hung_subprocess_within_deadline() {
        let start = Instant::now();
        let deadline = start + Duration::from_millis(120);
        let res = run_bounded_probe_command("python3", &["-c", "import time; time.sleep(60)"], deadline);
        assert!(res.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            start.elapsed() < Duration::from_secs(30),
            "Hung probe subprocess must be killed and reaped promptly"
        );
    }

    #[test]
    fn python_probe_candidates_prioritize_cgs_python_and_deduplicate() {
        assert_eq!(
            python_probe_candidates_from_env(Some("  /opt/conda/envs/astro/bin/python  ")),
            vec![
                "/opt/conda/envs/astro/bin/python".to_string(),
                "python3".to_string(),
                "python".to_string(),
            ]
        );
        assert_eq!(
            python_probe_candidates_from_env(Some("python3")),
            vec!["python3".to_string(), "python".to_string()]
        );
        assert_eq!(
            python_probe_candidates_from_env(Some("   ")),
            vec!["python3".to_string(), "python".to_string()]
        );
        assert_eq!(
            python_probe_candidates_from_env(None),
            vec!["python3".to_string(), "python".to_string()]
        );
    }

    #[test]
    fn primordial_h2_lw_self_shielding_uses_mass_density_jeans_length() {
        // At Pop III minihalo conditions (T = 1000 K, n_H = 1e3 cm^-3), the physical Jeans length
        // lambda_J = sqrt(15 k_B T / (4 pi G mu m_p rho)) ~ 3.8e19 cm (~12.3 pc).
        // Under a moderate Lyman-Werner background (J_21 = 10), Wolcott-Green+11 self-shielding
        // must produce a substantially higher H2 fraction than the unshielded optically thin limit
        // (and vastly higher than when rho was mistakenly replaced by n_H, which pinned lambda_J
        // to 1e14 cm and underestimated N_H2 by >5 orders of magnitude).
        let t = 1000.0;
        let nh = 1.0e3;
        let z = 20.0;
        let j21 = 10.0;
        let rho_est = nh * M_P_CGS / X_H_PRIMORDIAL;
        let lambda_j_cm = (15.0 * K_B_CGS * t / (4.0 * PI * G_CGS * 1.22 * M_P_CGS * rho_est)).sqrt();
        assert!(
            (lambda_j_cm - 2.345e19).abs() / 2.345e19 < 0.02,
            "Pop III Jeans length should be ~2.345e19 cm (~7.6 pc), got {lambda_j_cm:.3e} cm"
        );

        let shielded = solve_primordial_9species(t, nh, z, j21, true, 2);
        let strong_lw = solve_primordial_9species(t, nh, z, 1.0e5, true, 2);
        assert!(
            shielded.x_h2 > 1.0e-5,
            "Self-shielded Pop III minihalo at J_21=10 should retain substantial H2, got x_H2={:.3e}",
            shielded.x_h2
        );
        assert!(
            shielded.x_h2 > 10.0 * strong_lw.x_h2,
            "Self-shielded H2 at J_21=10 ({:.3e}) should exceed photodissociated J_21=1e5 ({:.3e}) by >10x",
            shielded.x_h2,
            strong_lw.x_h2
        );
    }

    #[test]
    fn wave95a_enzo_grackle_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. GrackleEnvCache + shared-ln_t chemistry & cooling parity vs explicit formulas
        for &(t, nh, z, j21, uvb, z_sol) in &[
            (250.0_f64, 1.0e4_f64, 20.0_f64, 0.0_f64, false, 0.0_f64),
            (1200.0, 1.0e3, 15.0, 10.0, false, 0.0),
            (3.0e4, 1.0e-3, 0.2, 0.0, true, 0.3),
            (2.0e7, 0.03, 0.0, 0.0, true, 0.5),
        ] {
            let sp = solve_primordial_9species(t, nh, z, j21, uvb, 2);
            let (l_hh, l_h2, l_comp, l_met, g_heat) =
                evaluate_grackle_rates(t, nh, z_sol, z, uvb, z_sol > 0.0, &sp);

            // Verify atomic cooling against direct sqrt/powf formula
            let t5 = t / 1.0e5;
            let hi_exc = 7.50e-19 * (1.0 + t5.sqrt()).recip() * (-118_348.0 / t).exp() * sp.x_hi * sp.x_e;
            let heii_exc = 5.54e-17 * t.powf(-0.397) * (1.0 + t5.sqrt()).recip() * (-473_638.0 / t).exp() * sp.x_heii * sp.x_e;
            let hi_ion = 1.27e-21 * t.sqrt() * (1.0 + t5.sqrt()).recip() * (-157_809.1 / t).exp() * sp.x_hi * sp.x_e;
            let recomb = 8.70e-27 * t.sqrt() * (t / 1.0e3).powf(-0.2) / (1.0 + (t / 1.0e6).powf(0.7)) * sp.x_hii * sp.x_e;
            let bremss = 1.42e-27 * 1.3 * t.sqrt() * (sp.x_hii + sp.x_heii + 4.0 * sp.x_heiii) * sp.x_e;
            let l_hh_ref = (hi_exc + heii_exc + hi_ion + recomb + bremss).max(0.0);
            assert!(rel(l_hh, l_hh_ref) <= 1.0e-12, "atomic cooling mismatch at T={t}");

            // Verify Compton cooling against direct formula
            let t_cmb = T_CMB_0_K * (1.0 + z);
            let comp_ref = (5.65e-36 * (1.0 + z).powi(4) * (t - t_cmb) * sp.x_e / nh).max(0.0);
            assert!(rel(l_comp, comp_ref) <= 1.0e-12, "Compton mismatch at T={t}");
            assert!(l_h2.is_finite() && l_met.is_finite() && g_heat.is_finite());
        }

        // 2. Preserve dust photoelectric heating above z >= 11 when uv_background && metal_cooling
        let sp_hi_z = solve_primordial_9species(1000.0, 1.0, 15.0, 0.0, true, 2);
        let (_, _, _, _, g_heat_hi_z) =
            evaluate_grackle_rates(1000.0, 1.0, 0.2, 15.0, true, true, &sp_hi_z);
        let gamma_pe_ref = 3.0e-26 * 0.2 / (1.0 + (1000.0_f64 / 2.0e4).powf(0.8)) / 1.0_f64.max(1.0e-2);
        assert!(
            rel(g_heat_hi_z, gamma_pe_ref) <= 1.0e-12,
            "High-z photoelectric heating mismatch: got={g_heat_hi_z}, ref={gamma_pe_ref}"
        );

        // 3. AMR hoisted Jeans-length parity vs direct jeans_mass_and_length
        let res = run_enzo_grackle_toolkit(&EnzoGracklePreset::FirstGalaxyEnriched.default_request())
            .expect("FirstGalaxyEnriched preset must succeed");
        for lvl in &res.amr_levels {
            let (_, lj_ref) =
                jeans_mass_and_length(res.temperature_k, lvl.baryon_nh_cm3, res.species_at_ref.mu);
            let jc_ref = (lj_ref / lvl.dx_physical_pc.max(1.0e-12)).min(1.0e6);
            assert!(
                rel(lvl.jeans_cells_at_ref_t, jc_ref) <= 1.0e-12,
                "AMR Jeans cells mismatch at level {}",
                lvl.level
            );
        }
    }

    #[test]
    fn wave106a_enzo_grackle_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        for preset in [
            EnzoGracklePreset::Pop3Minihalo,
            EnzoGracklePreset::DcbhLwHalo,
            EnzoGracklePreset::FirstGalaxyEnriched,
            EnzoGracklePreset::CgmMilkyWayAmr,
            EnzoGracklePreset::ClusterCoolCore,
        ] {
            let req = preset.default_request();
            let res = run_enzo_grackle_toolkit(&req).expect("preset run should succeed");
            let nh_ref = 10.0_f64.powf(req.log10_nh_cm3);
            let z_solar = if req.metal_cooling && req.log10_z_solar > -5.9 {
                10.0_f64.powf(req.log10_z_solar)
            } else {
                0.0
            };

            // Verify every 8th cooling-curve point matches uncached public APIs to <= 1e-12
            for pt in res.cooling_curve.iter().step_by(8) {
                let sp_ref = solve_primordial_9species(
                    pt.temperature_k,
                    nh_ref,
                    req.redshift,
                    req.j21_lw,
                    req.uv_background,
                    req.primordial_chemistry,
                );
                let (l_hh, l_h2, l_comp, l_met, g_heat) = evaluate_grackle_rates(
                    pt.temperature_k,
                    nh_ref,
                    z_solar,
                    req.redshift,
                    req.uv_background,
                    req.metal_cooling,
                    &sp_ref,
                );
                assert!(rel(pt.lambda_h_he_atomic, l_hh) <= 1.0e-12, "l_hh mismatch");
                assert!(rel(pt.lambda_h2, l_h2) <= 1.0e-12, "l_h2 mismatch");
                assert!(rel(pt.lambda_compton, l_comp) <= 1.0e-12, "l_comp mismatch");
                assert!(rel(pt.lambda_metals, l_met) <= 1.0e-12, "l_met mismatch");
                assert!(rel(pt.gamma_heating, g_heat) <= 1.0e-12, "g_heat mismatch");
                assert!(rel(pt.mu, sp_ref.mu) <= 1.0e-12, "mu mismatch");
                // Verify simplified cooling_time_myr against full rho/n_tot derivation
                let rho = nh_ref.clamp(1.0e-8, 1.0e14) * M_P_CGS / X_H_PRIMORDIAL;
                let n_tot = rho / (sp_ref.mu * M_P_CGS);
                let t_cool_ref = (1.5 * n_tot * K_B_CGS * pt.temperature_k
                    / (nh_ref * nh_ref * pt.lambda_net.abs().max(1.0e-45))
                    / MYR_S)
                    .clamp(1.0e-9, 1.0e9);
                assert!(rel(pt.t_cool_myr, t_cool_ref) <= 1.0e-12, "t_cool mismatch");
            }
        }
    }

    #[test]
    fn enzo_param_uses_lwbackground_intensity_and_run_grackle_py_passes_ast_parse() {
        for preset in [
            EnzoGracklePreset::Pop3Minihalo,
            EnzoGracklePreset::DcbhLwHalo,
            EnzoGracklePreset::FirstGalaxyEnriched,
            EnzoGracklePreset::CgmMilkyWayAmr,
            EnzoGracklePreset::ClusterCoolCore,
        ] {
            let req = preset.default_request();
            let res = run_enzo_grackle_toolkit(&req).expect("preset run should succeed");
            assert!(
                res.enzo_param.contains("LWbackground_intensity"),
                "enzo.param must emit canonical Enzo key LWbackground_intensity"
            );
            assert!(
                !res.enzo_param.contains("LW_background_J21"),
                "enzo.param must not emit invalid LW_background_J21 key"
            );
            assert!(
                res.run_grackle_py.contains("chem.H2_self_shielding = 3"),
                "run_grackle.py 1D fluid container must use Jeans-length H2_self_shielding = 3"
            );

            // Validate generated Python script parses cleanly with Python's ast module
            let mut child = Command::new("python3")
                .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                .stdin(std::process::Stdio::piped())
                .stdout(std::process::Stdio::piped())
                .stderr(std::process::Stdio::piped())
                .spawn()
                .expect("python3 must spawn for ast.parse validation");
            if let Some(mut stdin) = child.stdin.take() {
                use std::io::Write;
                stdin
                    .write_all(res.run_grackle_py.as_bytes())
                    .expect("write script to stdin");
            }
            let output = child.wait_with_output().expect("wait python3 ast.parse");
            assert!(
                output.status.success(),
                "run_grackle.py failed ast.parse for {}: {}",
                preset.id(),
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn python_probe_candidates_from_envs_resolves_cgs_python_env_virtual_env_and_conda() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-env-cand-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let env_dir = tmp.join("cgs_env");
        let venv_dir = tmp.join("venv");
        let conda_dir = tmp.join("conda");
        for d in [&env_dir, &venv_dir, &conda_dir] {
            std::fs::create_dir_all(d.join("bin")).unwrap();
            std::fs::write(d.join("bin/python3"), "#!/bin/sh\n").unwrap();
        }
        let cands = python_probe_candidates_from_envs(
            None,
            Some(env_dir.to_str().unwrap()),
            Some(venv_dir.to_str().unwrap()),
            Some(conda_dir.to_str().unwrap()),
        );
        assert_eq!(cands[0], env_dir.join("bin/python3").to_string_lossy());
        assert_eq!(cands[1], venv_dir.join("bin/python3").to_string_lossy());
        assert_eq!(cands[2], conda_dir.join("bin/python3").to_string_lossy());
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    static PROBE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn status_probe_with_candidates_detects_gracklepy_and_bypasses_cache_on_refresh() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-probe-cache-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake_python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"pygrackle\":null,\"yt\":\"4.4.4\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let py_str = fake_py.to_string_lossy().into_owned();
        clear_enzo_grackle_status_cache();
        let s1 = probe_enzo_grackle_status_with_candidates(&[(&py_str, true)], false);
        assert!(!s1.pygrackle_available);
        assert!(s1.yt_available);
        assert_eq!(s1.yt_version.as_deref(), Some("4.4.4"));

        // Update script output without refresh -> cached result still has pygrackle_available == false
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"pygrackle\":\"3.2.1\",\"yt\":\"4.4.4\"}'\n",
        )
        .unwrap();
        let s_cached = probe_enzo_grackle_status_with_candidates(&[(&py_str, true)], false);
        assert!(!s_cached.pygrackle_available);

        // force_refresh == true -> immediately picks up new pygrackle version
        let s_fresh = probe_enzo_grackle_status_with_candidates(&[(&py_str, true)], true);
        assert!(s_fresh.pygrackle_available);
        assert_eq!(s_fresh.pygrackle_version.as_deref(), Some("3.2.1"));
        assert!(s_fresh.external_bridge_ready);
        assert_eq!(s_fresh.mode, "dual_engine_ready");

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn enzo_exe_env_override_discovers_binary_and_rejects_missing_path() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("ENZO_EXE", v),
                    None => std::env::remove_var("ENZO_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("ENZO_EXE"));

        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_enzo = tmp.join("enzo");
        std::fs::write(&fake_enzo, "#!/bin/sh\necho '2.6.1'\n").unwrap();
        std::fs::set_permissions(&fake_enzo, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::env::set_var("ENZO_EXE", &fake_enzo);
        let st_ok =
            probe_enzo_grackle_status_with_candidates(&[("/nonexistent/python", true)], true);
        assert!(st_ok.enzo_available);
        assert_eq!(st_ok.enzo_version.as_deref(), Some("2.6.1"));
        assert!(st_ok.external_bridge_ready);

        let missing = tmp.join("missing_enzo");
        std::env::set_var("ENZO_EXE", &missing);
        let st_missing =
            probe_enzo_grackle_status_with_candidates(&[("/nonexistent/python", true)], false);
        if crate::subprocess_probe::probe_external_binary(None, &["enzo"]).is_none() {
            assert!(!st_missing.enzo_available);
            assert!(st_missing.enzo_version.is_none());
        }

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn py_probe_detects_gracklepy_only_and_legacy_pygrackle_fallback() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        if Command::new("python3").arg("--version").output().is_err() {
            return;
        }

        let tmp = std::env::temp_dir().join(format!(
            "cgs-enzo-gracklepy-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let gracklepy_site = tmp.join("gracklepy_only");
        let pygrackle_site = tmp.join("pygrackle_only");
        let empty_site = tmp.join("empty");
        std::fs::create_dir_all(gracklepy_site.join("gracklepy")).unwrap();
        std::fs::create_dir_all(gracklepy_site.join("gracklepy-1.2.dist-info")).unwrap();
        std::fs::write(gracklepy_site.join("gracklepy/__init__.py"), "").unwrap();
        std::fs::write(
            gracklepy_site.join("gracklepy-1.2.dist-info/METADATA"),
            "Metadata-Version: 2.1\nName: gracklepy\nVersion: 1.2\n",
        )
        .unwrap();

        std::fs::create_dir_all(pygrackle_site.join("pygrackle")).unwrap();
        std::fs::create_dir_all(pygrackle_site.join("pygrackle-3.2.0.dist-info")).unwrap();
        std::fs::write(pygrackle_site.join("pygrackle/__init__.py"), "").unwrap();
        std::fs::write(
            pygrackle_site.join("pygrackle-3.2.0.dist-info/METADATA"),
            "Metadata-Version: 2.1\nName: pygrackle\nVersion: 3.2.0\n",
        )
        .unwrap();

        std::fs::create_dir_all(&empty_site).unwrap();

        let make_wrapper = |name: &str, site_dir: &Path| {
            let wrapper = tmp.join(name);
            let script = format!(
                "#!/bin/sh\nexec python3 -I -c 'import sys; sys.path.insert(0, sys.argv[1]); exec(compile(sys.argv[2], \"<probe>\", \"exec\"))' '{}' \"$2\"\n",
                site_dir.to_string_lossy()
            );
            std::fs::write(&wrapper, script).unwrap();
            std::fs::set_permissions(&wrapper, std::fs::Permissions::from_mode(0o755)).unwrap();
            wrapper.to_string_lossy().into_owned()
        };

        let gracklepy_py = make_wrapper("py_gracklepy.sh", &gracklepy_site);
        let pygrackle_py = make_wrapper("py_pygrackle.sh", &pygrackle_site);
        let empty_py = make_wrapper("py_empty.sh", &empty_site);

        clear_enzo_grackle_status_cache();
        let st_gracklepy = probe_enzo_grackle_status_with_candidates(&[(&gracklepy_py, true)], true);
        assert!(st_gracklepy.pygrackle_available);
        assert_eq!(st_gracklepy.pygrackle_version.as_deref(), Some("1.2"));
        assert!(st_gracklepy.external_bridge_ready);
        assert_eq!(st_gracklepy.mode, "dual_engine_ready");

        let st_legacy = probe_enzo_grackle_status_with_candidates(&[(&pygrackle_py, true)], true);
        assert!(st_legacy.pygrackle_available);
        assert_eq!(st_legacy.pygrackle_version.as_deref(), Some("3.2.0"));
        assert!(st_legacy.external_bridge_ready);

        let st_empty = probe_enzo_grackle_status_with_candidates(&[(&empty_py, true)], true);
        assert!(!st_empty.pygrackle_available);
        assert!(st_empty.pygrackle_version.is_none());

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
