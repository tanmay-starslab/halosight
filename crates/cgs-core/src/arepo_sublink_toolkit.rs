//! AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio
//! (Springel 2010; Rodriguez-Gomez et al. 2015, 2016; Weinberger et al. 2017; Nelson et al. 2019).
//!
//! Pure-Rust astrophysical simulation diagnostics engine modeling:
//! - Moving-mesh Voronoi cell volume, radius, face-area, and Courant timestep distributions
//!   under AREPO's quasi-Lagrangian target-mass refinement/derefinement scheme.
//! - IllustrisTNG SMBH two-mode feedback (high-accretion thermal quasar mode vs low-accretion
//!   kinetic wind mode) with Weinberger et al. (2017) mode-switch threshold $\chi(M_{\mathrm{BH}})$
//!   and cumulative kinetic energy vs halo binding energy gas-depletion quenching track.
//! - SubLink main-progenitor branch (MPB) merger tree reconstruction, discrete major/minor/mini
//!   merger catalog, and exact in-situ / ex-situ stellar mass assembly ($f_{\mathrm{exsitu}}$).
//! - Reproducible `param_arepo.txt`, `run_sublink.py`, and BibTeX citation exporters with
//!   strict identifier sanitization.
//! - Cached (`OnceLock` + 60s TTL), shared-deadline ($\le 2.5\,\mathrm{s}$) path-free local
//!   `arepo` and `illustris_python` environment bridge detector.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Solar mass in grams.
const M_SUN_G: f64 = 1.988_47e33;
/// Parsec in centimeters.
const PC_CM: f64 = 3.085_677_581_491_367e18;
/// Kiloparsec in centimeters.
const KPC_CM: f64 = 1.0e3 * PC_CM;
/// Proton mass in grams.
const M_PROTON_G: f64 = 1.672_621_923_69e-24;
/// Mean molecular weight of ionized primordial gas.
const MU_IONIZED: f64 = 0.61;
/// Hydrogen mass fraction.
const X_HYDROGEN: f64 = 0.76;
/// Gravitational constant in cgs (cm^3 g^-1 s^-2).
const G_CGS: f64 = 6.674_30e-8;
/// Speed of light in cm/s.
const C_CGS: f64 = 2.997_924_58e10;
/// Boltzmann constant in erg/K.
const K_BOLTZ_CGS: f64 = 1.380_649e-16;
/// Thomson cross-section in cm^2.
const SIGMA_T_CGS: f64 = 6.652_458_732_1e-25;
/// Seconds per year.
const SEC_PER_YR: f64 = 3.155_76e7;
/// Seconds per Gyr.
const SEC_PER_GYR: f64 = 3.155_76e16;
/// Planck15 Hubble constant (km/s/Mpc) used by IllustrisTNG.
const H0_TNG: f64 = 67.74;
/// Planck15 matter density parameter used by IllustrisTNG.
const OMEGA_M_TNG: f64 = 0.3089;
/// Planck15 dark energy density parameter used by IllustrisTNG.
const OMEGA_L_TNG: f64 = 0.6911;
/// TNG canonical SMBH radiative efficiency (Weinberger+17).
const EPSILON_R_TNG: f64 = 0.20;
/// TNG canonical thermal feedback coupling efficiency (Weinberger+17).
const EPSILON_F_HIGH_TNG: f64 = 0.10;
/// TNG canonical star-formation density threshold n_H (cm^-3, Springel & Hernquist 2003).
const N_H_SF_THRESH_CM3: f64 = 0.106;
/// Mean face count of a Lloyd-regularized 3D Voronoi cell.
const VORONOI_MEAN_FACES: f64 = 15.535;
const LN_10: f64 = std::f64::consts::LN_10;
const INV_LN_10: f64 = std::f64::consts::LOG10_E;
const H0_CGS: f64 = (H0_TNG * 1.0e5) / (1.0e6 * PC_CM);
const H0_INV_GYR: f64 = (1.0e6 * PC_CM) / (H0_TNG * 1.0e5 * SEC_PER_GYR);
const RHO_CRIT_0_CGS: f64 = 3.0 * H0_CGS * H0_CGS / (8.0 * PI * G_CGS);
const EDD_MDOT_PER_MSUN: f64 =
    ((4.0 * PI * G_CGS * M_PROTON_G) / (EPSILON_R_TNG * SIGMA_T_CGS * C_CGS)) * SEC_PER_YR;
const INV_KPC_CM: f64 = 1.0 / KPC_CM;
const INV_KPC3_CM3: f64 = 1.0 / (KPC_CM * KPC_CM * KPC_CM);
const THREE_OVER_4PI: f64 = 3.0 / (4.0 * PI);
const C_CGS_SQ: f64 = C_CGS * C_CGS;
const THERM_EDOT_PREFACTOR: f64 = EPSILON_F_HIGH_TNG * EPSILON_R_TNG * C_CGS_SQ;
const INV_N_H_SF_THRESH: f64 = 1.0 / N_H_SF_THRESH_CM3;
const CS_PREFACTOR: f64 = (5.0 / 3.0) * K_BOLTZ_CGS / (MU_IONIZED * M_PROTON_G);
const INV_MYR_SEC: f64 = 1.0 / (1.0e6 * SEC_PER_YR);
const RHO_FROM_NH_CGS: f64 = M_PROTON_G / X_HYDROGEN;
/// Total shared deadline for probing local `arepo` + `illustris_python` (<= 2.5s).
const PROBE_TOTAL_BUDGET: Duration = Duration::from_millis(2400);
/// Cache TTL for external engine probe.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Canonical BibTeX citations for AREPO, SubLink, TNG SMBH feedback, and IllustrisTNG.
pub const AREPO_SUBLINK_BIBTEX: &str = r#"@ARTICLE{Springel2010MNRAS.401..791S,
       author = {{Springel}, Volker},
        title = "{E pur si muove: Galilean-invariant cosmological hydrodynamical simulations on a moving mesh}",
      journal = {\mnras},
         year = 2010,
        month = jan,
       volume = {401},
       number = {2},
        pages = {791-851},
          doi = {10.1111/j.1365-2966.2009.15715.x}
}

@ARTICLE{RodriguezGomez2015MNRAS.449...49R,
       author = {{Rodriguez-Gomez}, Vicente and {Genel}, Shy and {Vogelsberger}, Mark and {Sijacki}, Debora and {Pillepich}, Annalisa and {Sales}, Laura V. and {Torrey}, Paul and {Snyder}, Greg and {Nelson}, Dylan and {Springel}, Volker and {Ma}, Chung-Pei and {Hernquist}, Lars},
        title = "{The merger rate of galaxies in the Illustris simulation: a comparison with observations and semi-empirical models}",
      journal = {\mnras},
         year = 2015,
        month = may,
       volume = {449},
       number = {1},
        pages = {49-64},
          doi = {10.1093/mnras/stv264}
}

@ARTICLE{Weinberger2017MNRAS.465.3291W,
       author = {{Weinberger}, Rainer and {Springel}, Volker and {Hernquist}, Lars and {Pillepich}, Annalisa and {Marinacci}, Federico and {Pakmor}, R{\"u}diger and {Nelson}, Dylan and {Genel}, Shy and {Vogelsberger}, Mark and {Naiman}, Jill and {Torrey}, Paul},
        title = "{Simulating galaxy formation with black hole driven thermal and kinetic feedback}",
      journal = {\mnras},
         year = 2017,
        month = mar,
       volume = {465},
       number = {3},
        pages = {3291-3308},
          doi = {10.1093/mnras/stw2944}
}

@ARTICLE{Nelson2019ComAC...6....2N,
       author = {{Nelson}, Dylan and {Springel}, Volker and {Pillepich}, Annalisa and {Rodriguez-Gomez}, Vicente and {Torrey}, Paul and {Genel}, Shy and {Vogelsberger}, Mark and {Pakmor}, Ruediger and {Marinacci}, Federico and {Weinberger}, Rainer and {Kelley}, Luke and {Lovell}, Mark and {Diemer}, Benedikt and {Hernquist}, Lars},
        title = "{The IllustrisTNG simulations: public data release}",
      journal = {Computational Astrophysics and Cosmology},
         year = 2019,
        month = may,
       volume = {6},
       number = {1},
          eid = {2},
        pages = {2},
          doi = {10.1186/s40668-019-0028-x}
}"#;

/// Curated IllustrisTNG / AREPO presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum ArepoSublinkPreset {
    #[default]
    Tng50MwAnalog,
    Tng100QuenchedElliptical,
    Tng300BcgCluster,
    Tng50HighzStarburst,
    Tng50DwarfDisk,
}

impl ArepoSublinkPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "tng50_mw_analog" | "tng50_mw" | "mw_analog" | "milky_way" => Some(Self::Tng50MwAnalog),
            "tng100_quenched_elliptical" | "tng100_elliptical" | "quenched_elliptical" => {
                Some(Self::Tng100QuenchedElliptical)
            }
            "tng300_bcg_cluster" | "tng300_bcg" | "bcg" | "cluster_bcg" => {
                Some(Self::Tng300BcgCluster)
            }
            "tng50_highz_starburst" | "highz_starburst" | "highz" => {
                Some(Self::Tng50HighzStarburst)
            }
            "tng50_dwarf_disk" | "dwarf_disk" | "dwarf" => Some(Self::Tng50DwarfDisk),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Tng50MwAnalog => "tng50_mw_analog",
            Self::Tng100QuenchedElliptical => "tng100_quenched_elliptical",
            Self::Tng300BcgCluster => "tng300_bcg_cluster",
            Self::Tng50HighzStarburst => "tng50_highz_starburst",
            Self::Tng50DwarfDisk => "tng50_dwarf_disk",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Tng50MwAnalog => "TNG50-1 Milky Way Analog (z = 0.0)",
            Self::Tng100QuenchedElliptical => "TNG100-1 Quenched Elliptical (z = 0.0)",
            Self::Tng300BcgCluster => "TNG300-1 Cluster BCG (z = 0.0)",
            Self::Tng50HighzStarburst => "TNG50-1 High-z Compact Starburst (z = 2.0)",
            Self::Tng50DwarfDisk => "TNG50-1 Dwarf Disk (z = 0.0)",
        }
    }

    pub fn suite_name(self) -> &'static str {
        match self {
            Self::Tng50MwAnalog | Self::Tng50HighzStarburst | Self::Tng50DwarfDisk => "TNG50-1",
            Self::Tng100QuenchedElliptical => "TNG100-1",
            Self::Tng300BcgCluster => "TNG300-1",
        }
    }

    /// IllustrisTNG comoving box side length in ckpc/h (Nelson+19).
    pub fn box_size_ckpc_h(self) -> f64 {
        match self {
            Self::Tng50MwAnalog | Self::Tng50HighzStarburst | Self::Tng50DwarfDisk => 35000.0,
            Self::Tng100QuenchedElliptical => 75000.0,
            Self::Tng300BcgCluster => 205000.0,
        }
    }

    pub fn default_request(self) -> ArepoSublinkRequest {
        match self {
            Self::Tng50MwAnalog => ArepoSublinkRequest {
                preset: Some(self.id().to_string()),
                run_name: "TNG50_1_MW_Analog".to_string(),
                z_final: 0.0,
                z_start: 4.0,
                log10_m200_msun: 12.10,
                log10_mstar_msun: 10.65,
                log10_mbh_msun: 7.45,
                target_gas_mass_msun: 8.5e4,
                courant_fac: 0.30,
                mesh_regularization: 0.25,
                chi_0: 0.002,
                chi_beta: 2.0,
                eps_kin_max: 0.20,
                f_edd_now: 0.012,
                major_merger_count: 1,
                minor_merger_count: 3,
                num_snapshots: 40,
                num_density_bins: 36,
            },
            Self::Tng100QuenchedElliptical => ArepoSublinkRequest {
                preset: Some(self.id().to_string()),
                run_name: "TNG100_1_Quenched_Elliptical".to_string(),
                z_final: 0.0,
                z_start: 4.0,
                log10_m200_msun: 13.10,
                log10_mstar_msun: 11.25,
                log10_mbh_msun: 8.65,
                target_gas_mass_msun: 1.4e6,
                courant_fac: 0.30,
                mesh_regularization: 0.25,
                chi_0: 0.002,
                chi_beta: 2.0,
                eps_kin_max: 0.20,
                f_edd_now: 0.0018,
                major_merger_count: 2,
                minor_merger_count: 5,
                num_snapshots: 40,
                num_density_bins: 36,
            },
            Self::Tng300BcgCluster => ArepoSublinkRequest {
                preset: Some(self.id().to_string()),
                run_name: "TNG300_1_Cluster_BCG".to_string(),
                z_final: 0.0,
                z_start: 4.0,
                log10_m200_msun: 14.55,
                log10_mstar_msun: 11.85,
                log10_mbh_msun: 9.55,
                target_gas_mass_msun: 1.1e7,
                courant_fac: 0.30,
                mesh_regularization: 0.25,
                chi_0: 0.002,
                chi_beta: 2.0,
                eps_kin_max: 0.20,
                f_edd_now: 0.0004,
                major_merger_count: 4,
                minor_merger_count: 8,
                num_snapshots: 40,
                num_density_bins: 36,
            },
            Self::Tng50HighzStarburst => ArepoSublinkRequest {
                preset: Some(self.id().to_string()),
                run_name: "TNG50_1_Highz_Starburst".to_string(),
                z_final: 2.0,
                z_start: 6.0,
                log10_m200_msun: 12.20,
                log10_mstar_msun: 10.50,
                log10_mbh_msun: 7.70,
                target_gas_mass_msun: 8.5e4,
                courant_fac: 0.30,
                mesh_regularization: 0.25,
                chi_0: 0.002,
                chi_beta: 2.0,
                eps_kin_max: 0.20,
                f_edd_now: 0.22,
                major_merger_count: 2,
                minor_merger_count: 3,
                num_snapshots: 40,
                num_density_bins: 36,
            },
            Self::Tng50DwarfDisk => ArepoSublinkRequest {
                preset: Some(self.id().to_string()),
                run_name: "TNG50_1_Dwarf_Disk".to_string(),
                z_final: 0.0,
                z_start: 4.0,
                log10_m200_msun: 10.80,
                log10_mstar_msun: 9.10,
                log10_mbh_msun: 6.10,
                target_gas_mass_msun: 8.5e4,
                courant_fac: 0.30,
                mesh_regularization: 0.25,
                chi_0: 0.002,
                chi_beta: 2.0,
                eps_kin_max: 0.20,
                f_edd_now: 0.035,
                major_merger_count: 0,
                minor_merger_count: 1,
                num_snapshots: 40,
                num_density_bins: 36,
            },
        }
    }
}

/// Request parameters for the AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ArepoSublinkRequest {
    /// Optional preset name; `None` indicates custom parameters.
    pub preset: Option<String>,
    /// Run identifier sanitized to `[A-Za-z0-9_-]` in exported configs/scripts.
    pub run_name: String,
    /// Target observation redshift z_final (0.0 .. 5.0).
    pub z_final: f64,
    /// Initial tree-tracking redshift z_start (> z_final, up to 10.0).
    pub z_start: f64,
    /// Halo virial mass log10(M200c / Msun).
    pub log10_m200_msun: f64,
    /// Galaxy stellar mass log10(M* / Msun).
    pub log10_mstar_msun: f64,
    /// Central SMBH mass log10(M_BH / Msun).
    pub log10_mbh_msun: f64,
    /// AREPO target gas cell mass m_target (Msun).
    pub target_gas_mass_msun: f64,
    /// Courant-Friedrichs-Lewy safety factor C_CFL (0.05 .. 0.8).
    pub courant_fac: f64,
    /// Lloyd Voronoi mesh regularization factor (0.0 .. 1.0).
    pub mesh_regularization: f64,
    /// Weinberger+17 mode-switch normalization chi_0 (default 0.002).
    pub chi_0: f64,
    /// Weinberger+17 mode-switch slope beta (default 2.0).
    pub chi_beta: f64,
    /// Maximum kinetic feedback coupling efficiency eps_f,kin (default 0.20).
    pub eps_kin_max: f64,
    /// Current SMBH Eddington ratio f_Edd = Mdot_BH / Mdot_Edd.
    pub f_edd_now: f64,
    /// Number of major mergers (mass ratio mu >= 1/4) along the MPB.
    pub major_merger_count: usize,
    /// Number of minor mergers (1/10 <= mu < 1/4) along the MPB.
    pub minor_merger_count: usize,
    /// Number of SubLink MPB snapshots (16 .. 100).
    pub num_snapshots: usize,
    /// Number of Voronoi density-distribution bins (16 .. 80).
    pub num_density_bins: usize,
}

impl Default for ArepoSublinkRequest {
    fn default() -> Self {
        ArepoSublinkPreset::Tng50MwAnalog.default_request()
    }
}

/// One bin of the AREPO moving-mesh Voronoi cell volume and density distribution.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoronoiCellBin {
    pub log10_nh_cm3: f64,
    pub cell_radius_kpc: f64,
    pub cell_volume_kpc3: f64,
    pub face_area_kpc2: f64,
    pub mass_fraction: f64,
    pub volume_fraction: f64,
    pub dt_cfl_myr: f64,
    pub dt_eulerian_myr: f64,
    pub is_star_forming: bool,
}

/// One snapshot node along the SubLink main-progenitor branch (MPB).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SublinkMpbPoint {
    pub snapshot: usize,
    pub subfind_id: u64,
    pub redshift: f64,
    pub lookback_time_gyr: f64,
    pub log10_m200_msun: f64,
    pub log10_mstar_msun: f64,
    pub m_insitu_msun: f64,
    pub m_exsitu_msun: f64,
    pub f_exsitu: f64,
    pub f_gas: f64,
    pub log10_ssfr_yr: f64,
    pub log10_mbh_msun: f64,
    pub f_edd: f64,
    pub chi_threshold: f64,
    pub feedback_mode: String,
    pub e_therm_cum_erg: f64,
    pub e_kin_cum_erg: f64,
    pub e_bind_erg: f64,
}

/// Discrete merger event recorded along the SubLink main-progenitor branch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MergerEvent {
    pub snapshot: usize,
    pub redshift: f64,
    pub lookback_time_gyr: f64,
    pub mass_ratio: f64,
    pub merger_class: String,
    pub secondary_log10_mstar: f64,
    pub delta_m_exsitu_msun: f64,
}

/// Summary KPIs for the AREPO / SubLink Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArepoSublinkSummary {
    pub r200_kpc: f64,
    pub v200_km_s: f64,
    pub median_cell_radius_ism_pc: f64,
    pub median_cell_radius_cgm_kpc: f64,
    pub min_dt_cfl_myr: f64,
    pub galilean_speedup_factor: f64,
    pub mdot_edd_msun_yr: f64,
    pub chi_threshold_now: f64,
    pub active_feedback_mode: String,
    pub e_therm_total_erg: f64,
    pub e_kin_total_erg: f64,
    pub e_bind_halo_erg: f64,
    pub kinetic_to_binding_ratio: f64,
    pub is_quenched: bool,
    pub quenching_redshift: Option<f64>,
    pub f_exsitu_final: f64,
    pub m_insitu_final_msun: f64,
    pub m_exsitu_final_msun: f64,
    pub f_gas_final: f64,
    pub log10_ssfr_final_yr: f64,
    pub major_mergers: usize,
    pub minor_mergers: usize,
    pub mass_fraction_sum: f64,
    pub volume_fraction_sum: f64,
}

/// Complete response payload for `POST /api/toolkits/arepo-sublink/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArepoSublinkResponse {
    pub preset_id: String,
    pub preset_label: String,
    pub run_name: String,
    pub z_final: f64,
    pub z_start: f64,
    pub summary: ArepoSublinkSummary,
    pub voronoi_bins: Vec<VoronoiCellBin>,
    pub mpb_track: Vec<SublinkMpbPoint>,
    pub mergers: Vec<MergerEvent>,
    pub param_arepo_txt: String,
    pub run_sublink_py: String,
    pub bibtex: String,
}

/// Path-free external engine status for `GET /api/toolkits/arepo-sublink/status`.
/// NEVER exposes `sys.executable` or raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ArepoSublinkExternalStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub arepo_available: bool,
    pub arepo_version: Option<String>,
    pub illustris_python_available: bool,
    pub illustris_python_version: Option<String>,
    pub external_available: bool,
    pub default_engine: String,
    pub export_formats: Vec<String>,
    pub message: String,
}

#[derive(Debug, Clone)]
struct CachedArepoProbe {
    captured_at: Instant,
    py_bin: String,
    isolate_managed: bool,
    arepo_exe: Option<String>,
    path_env: Option<String>,
    status: ArepoSublinkExternalStatus,
}

static PROBE_CACHE: OnceLock<Mutex<Option<CachedArepoProbe>>> = OnceLock::new();

/// Sanitize any user-provided identifier to strictly `[A-Za-z0-9_-]`.
pub fn sanitize_identifier(raw: &str, fallback: &str, max_len: usize) -> String {
    let cleaned: String = raw
        .trim()
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .take(max_len.max(1))
        .collect();
    let trimmed = cleaned.trim_matches('_');
    if trimmed.is_empty() {
        fallback.to_string()
    } else {
        trimmed.to_string()
    }
}

/// Sanitize a version string from an external tool (no paths, no control chars).
pub fn sanitize_version_string(raw: &str) -> Option<String> {
    let first_line = raw.lines().next().unwrap_or("").trim();
    if first_line.is_empty() {
        return None;
    }
    // Reject anything resembling a filesystem path
    if first_line.contains('/') || first_line.contains('\\') {
        return None;
    }
    let cleaned: String = first_line
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+' | ' '))
        .take(40)
        .collect();
    let trimmed = cleaned.trim();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed.to_string())
    }
}

/// Flat-LCDM Hubble parameter E(z) = H(z) / H0.
#[cfg(test)]
fn ez_tng(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    (OMEGA_M_TNG * zp1 * zp1 * zp1 + OMEGA_L_TNG).sqrt()
}

/// Lookback time (Gyr) in Planck15 cosmology via 64-point Simpson integration.
pub fn lookback_time_gyr(z: f64) -> f64 {
    let z = z.max(0.0);
    if z <= 1e-9 {
        return 0.0;
    }
    const N: usize = 64;
    let dz = z / (N as f64);
    let two_dz = 2.0 * dz;
    #[inline]
    fn inv_integrand(zp1: f64) -> f64 {
        1.0 / (zp1 * (OMEGA_M_TNG * zp1 * zp1 * zp1 + OMEGA_L_TNG).sqrt())
    }
    let mut sum = 1.0 + inv_integrand(1.0 + z);
    let mut odd_sum = 0.0;
    let mut even_sum = 0.0;
    let mut zp1_odd = 1.0 + dz;
    let mut i = 1usize;
    while i < N {
        odd_sum += inv_integrand(zp1_odd);
        if i + 1 < N {
            even_sum += inv_integrand(zp1_odd + dz);
        }
        zp1_odd += two_dz;
        i += 2;
    }
    sum += 4.0 * odd_sum + 2.0 * even_sum;
    H0_INV_GYR * (dz * (1.0 / 3.0)) * sum
}

/// Critical density rho_crit(z) in g/cm^3.
#[inline]
fn rho_crit_cgs(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    let ez_sq = OMEGA_M_TNG * zp1 * zp1 * zp1 + OMEGA_L_TNG;
    RHO_CRIT_0_CGS * ez_sq
}

/// Virial radius R200c directly in cm from halo mass in grams (avoids unused v200 sqrt & unit round-trip).
#[inline]
fn halo_r200_cm(m200_g: f64, z: f64) -> f64 {
    let rho_200 = 200.0 * rho_crit_cgs(z);
    (THREE_OVER_4PI * m200_g / rho_200).cbrt()
}

/// Virial radius R200c (kpc) and circular velocity V200c (km/s).
pub fn halo_r200_v200(m200_msun: f64, z: f64) -> (f64, f64) {
    let m200_g = m200_msun.max(1e6) * M_SUN_G;
    let r200_cm = halo_r200_cm(m200_g, z);
    let r200_kpc = r200_cm * INV_KPC_CM;
    let v200_km_s = (G_CGS * m200_g / r200_cm).sqrt() * 1.0e-5;
    (r200_kpc, v200_km_s)
}

/// Eddington accretion rate in Msun/yr for a black hole of mass m_bh_msun.
#[inline]
pub fn eddington_mdot_msun_yr(m_bh_msun: f64) -> f64 {
    m_bh_msun.max(1e3) * EDD_MDOT_PER_MSUN
}

/// Weinberger et al. (2017) SMBH thermal-to-kinetic mode-switch threshold chi(M_BH).
#[inline]
pub fn weinberger_chi_threshold(m_bh_msun: f64, chi_0: f64, beta: f64) -> f64 {
    let x = m_bh_msun.max(1e4) * 1.0e-8;
    let ratio = if (beta - 2.0).abs() == 0.0 {
        x * x
    } else if (beta - 1.0).abs() == 0.0 {
        x
    } else {
        x.powf(beta)
    };
    (chi_0 * ratio).clamp(1e-7, 0.10)
}

/// Validate all finite numbers and preset names before running the solver.
pub fn validate_request(req: &ArepoSublinkRequest) -> Result<Option<ArepoSublinkPreset>, String> {
    let preset_enum = match req.preset.as_deref() {
        None => None,
        Some(raw) if raw.trim().is_empty() => None,
        Some(raw) => match ArepoSublinkPreset::from_name(raw) {
            Some(p) => Some(p),
            None => {
                return Err(format!(
                    "Unknown AREPO/SubLink preset '{}'. Expected one of: tng50_mw_analog, tng100_quenched_elliptical, tng300_bcg_cluster, tng50_highz_starburst, tng50_dwarf_disk.",
                    raw.trim()
                ));
            }
        },
    };

    let numeric_fields: [(&str, f64); 12] = [
        ("z_final", req.z_final),
        ("z_start", req.z_start),
        ("log10_m200_msun", req.log10_m200_msun),
        ("log10_mstar_msun", req.log10_mstar_msun),
        ("log10_mbh_msun", req.log10_mbh_msun),
        ("target_gas_mass_msun", req.target_gas_mass_msun),
        ("courant_fac", req.courant_fac),
        ("mesh_regularization", req.mesh_regularization),
        ("chi_0", req.chi_0),
        ("chi_beta", req.chi_beta),
        ("eps_kin_max", req.eps_kin_max),
        ("f_edd_now", req.f_edd_now),
    ];
    for (name, val) in numeric_fields {
        if !val.is_finite() {
            return Err(format!("Parameter '{name}' must be finite (got {val})."));
        }
    }
    if req.target_gas_mass_msun <= 0.0 {
        return Err("Parameter 'target_gas_mass_msun' must be strictly positive.".to_string());
    }
    if req.courant_fac <= 0.0 {
        return Err("Parameter 'courant_fac' must be strictly positive.".to_string());
    }
    if req.f_edd_now < 0.0 {
        return Err("Parameter 'f_edd_now' must be non-negative.".to_string());
    }
    Ok(preset_enum)
}

/// Run the full AREPO / SubLink Moving-Mesh Voronoi & Merger-Tree Studio solver.
pub fn run_arepo_sublink_toolkit(
    raw_req: &ArepoSublinkRequest,
) -> Result<ArepoSublinkResponse, String> {
    let preset_opt = validate_request(raw_req)?;

    let z_final = raw_req.z_final.clamp(0.0, 5.0);
    let z_start = raw_req.z_start.clamp(z_final + 0.5, 10.0);
    let log10_m200 = raw_req.log10_m200_msun.clamp(9.5, 15.3);
    let log10_mstar = raw_req.log10_mstar_msun.clamp(7.5, log10_m200 - 0.8);
    let log10_mbh = raw_req.log10_mbh_msun.clamp(5.0, 10.5);
    let m_target = raw_req.target_gas_mass_msun.clamp(1.0e3, 1.0e8);
    let courant_fac = raw_req.courant_fac.clamp(0.05, 0.80);
    let mesh_reg = raw_req.mesh_regularization.clamp(0.0, 1.0);
    let chi_0 = raw_req.chi_0.clamp(1.0e-5, 0.05);
    let chi_beta = raw_req.chi_beta.clamp(0.5, 3.5);
    let eps_kin_max = raw_req.eps_kin_max.clamp(0.01, 0.50);
    let f_edd_now = raw_req.f_edd_now.clamp(1.0e-6, 1.5);
    let n_major = raw_req.major_merger_count.min(8);
    let n_minor = raw_req.minor_merger_count.min(14);
    let n_snap = raw_req.num_snapshots.clamp(16, 100);
    let n_bins = raw_req.num_density_bins.clamp(16, 80);

    let run_name = sanitize_identifier(&raw_req.run_name, "AREPO_TNG_Run", 48);
    let preset_id = preset_opt
        .map(|p| p.id().to_string())
        .unwrap_or_else(|| "custom".to_string());
    let preset_label = preset_opt
        .map(|p| p.label().to_string())
        .unwrap_or_else(|| format!("Custom AREPO / SubLink Model (z = {z_final:.2})"));

    let m200_final = (LN_10 * log10_m200).exp();
    let mstar_final = (LN_10 * log10_mstar).exp();
    let mbh_final = (LN_10 * log10_mbh).exp();
    let (r200_kpc, v200_km_s) = halo_r200_v200(m200_final, z_final);

    // -------------------------------------------------------------------------
    // 1. SubLink Main-Progenitor Merger Tree & TNG SMBH Feedback Track
    // -------------------------------------------------------------------------

    // Build discrete merger schedule along the MPB (from high z to low z)
    let mut mergers: Vec<MergerEvent> = Vec::with_capacity(n_major + n_minor);
    for idx in 0..n_major {
        // Spread major mergers across z_start..z_final with realistic cosmological bias
        let frac = (idx as f64 + 0.65) / (n_major as f64 + 0.8);
        let z_m = z_start - frac * (z_start - z_final) * 0.85;
        let ratio = (0.28 + 0.42 * (1.0 - frac * 0.5)).clamp(0.25, 0.85);
        let snap_idx = ((1.0 - (z_m - z_final) / (z_start - z_final)) * ((n_snap - 1) as f64))
            .round()
            .clamp(2.0, (n_snap - 2) as f64) as usize;
        mergers.push(MergerEvent {
            snapshot: snap_idx,
            redshift: z_m,
            lookback_time_gyr: lookback_time_gyr(z_m),
            mass_ratio: ratio,
            merger_class: "major".to_string(),
            secondary_log10_mstar: 0.0, // populated once MPB stellar mass is known
            delta_m_exsitu_msun: 0.0,
        });
    }
    for idx in 0..n_minor {
        let frac = (idx as f64 + 0.45) / (n_minor as f64 + 0.7);
        let z_m = z_start - frac * (z_start - z_final) * 0.92;
        let ratio = (0.11 + 0.11 * ((idx % 3) as f64 / 2.0)).clamp(0.10, 0.24);
        let snap_idx = ((1.0 - (z_m - z_final) / (z_start - z_final)) * ((n_snap - 1) as f64))
            .round()
            .clamp(2.0, (n_snap - 1) as f64) as usize;
        mergers.push(MergerEvent {
            snapshot: snap_idx,
            redshift: z_m,
            lookback_time_gyr: lookback_time_gyr(z_m),
            mass_ratio: ratio,
            merger_class: "minor".to_string(),
            secondary_log10_mstar: 0.0,
            delta_m_exsitu_msun: 0.0,
        });
    }
    mergers.sort_by(|a, b| b.redshift.total_cmp(&a.redshift));

    // Target final ex-situ fraction calibrated to Rodriguez-Gomez et al. (2016) + merger count
    let base_exsitu_mass = 1.0 / (1.0 + (-2.35 * (log10_mstar - 11.15)).exp());
    let merger_boost = (0.065 * (n_major as f64) + 0.025 * (n_minor as f64)).min(0.45);
    let f_exsitu_target = (0.62 * base_exsitu_mass + 0.38 * merger_boost + 0.02).clamp(0.02, 0.92);

    let mut mpb_track: Vec<SublinkMpbPoint> = Vec::with_capacity(n_snap);
    let mut e_therm_cum_erg = 0.0_f64;
    let mut e_kin_cum_erg = 0.0_f64;
    let mut quenching_redshift: Option<f64> = None;

    // Cosmological baryon fraction
    let f_baryon = 0.157;
    let base_subfind_id: u64 = ((log10_m200 * 1000.0).round() as u64) * 17 + 10_000;

    // Hoisted MPB loop invariants
    let inv_n_snap_m1 = 1.0 / ((n_snap - 1) as f64);
    let dz_span = z_final - z_start;
    let alpha_mah = 0.45 + 0.10 * (log10_m200 - 12.0).clamp(-1.5, 2.5);
    let f_edd_cap = f_edd_now.max(0.85);
    let total_merger_weight: f64 = mergers.iter().map(|m| m.mass_ratio).sum();
    let inv_total_merger_weight = if total_merger_weight > 0.0 {
        1.0 / total_merger_weight
    } else {
        0.0
    };
    let mut merger_cursor = 0usize;
    let mut merger_weight_so_far = 0.0_f64;
    let mut prev_mbh_msun = 0.0_f64;

    for i in 0..n_snap {
        let u = (i as f64) * inv_n_snap_m1; // 0 at z_start, 1 at z_final
        let z = z_start + u * dz_span;
        let t_lb = lookback_time_gyr(z);

        // McBride+09 / Fakhouri+10 exponential halo mass growth M200(z)
        let m200_z = m200_final * (-alpha_mah * (z - z_final)).exp().clamp(0.015, 1.0);
        let log10_m200_z = m200_z.log10();

        // Share a single ln(u) across u^1.35, u^1.6, and u^1.75
        let (u_pow_1p35, u_pow_1p6, u_pow_1p75) = if u > 0.0 {
            let ln_u = u.ln();
            ((1.35 * ln_u).exp(), (1.6 * ln_u).exp(), (1.75 * ln_u).exp())
        } else {
            (0.0, 0.0, 0.0)
        };

        // Stellar mass growth along MPB (faster at high z, flattens after kinetic quenching)
        let mstar_growth = (0.04 + 0.96 * u_pow_1p35).clamp(0.03, 1.0);
        let mstar_z = mstar_final * mstar_growth;
        let ln_mstar_rel = (mstar_z * 1.0e-10).ln();
        let log10_mstar_z = 10.0 + ln_mstar_rel * INV_LN_10;

        // Ex-situ assembly accumulates monotonically as z decreases (mergers sorted descending by z)
        while merger_cursor < mergers.len() && mergers[merger_cursor].redshift >= z {
            merger_weight_so_far += mergers[merger_cursor].mass_ratio;
            merger_cursor += 1;
        }
        let exsitu_progress = if total_merger_weight > 0.0 {
            0.25 * u_pow_1p6 + 0.75 * (merger_weight_so_far * inv_total_merger_weight)
        } else {
            u_pow_1p6
        };
        let f_exsitu_z = (f_exsitu_target * exsitu_progress).clamp(0.005, 0.95);
        let m_exsitu_z = mstar_z * f_exsitu_z;
        let m_insitu_z = (mstar_z - m_exsitu_z).max(0.0);

        // SMBH mass growth track (rapid thermal growth at high z, saturating at low z)
        // Couple step accreted mass dM_BH directly to mbh_z so integral(dM_BH) == M_BH,final.
        let mbh_z = mbh_final * (0.015 + 0.985 * u_pow_1p75).clamp(0.01, 1.0);
        let dm_bh_msun = (mbh_z - prev_mbh_msun).max(0.0);
        prev_mbh_msun = mbh_z;
        let log10_mbh_z = mbh_z.log10();

        // Eddington ratio evolves from higher accretion at early times down to f_edd_now
        let f_edd_early =
            (f_edd_now * (1.0 + 3.5 * (z - z_final).max(0.0))).clamp(f_edd_now, f_edd_cap);
        let f_edd_z = (f_edd_now + (f_edd_early - f_edd_now) * (1.0 - u).powf(1.4))
            .clamp(1.0e-6, 1.5);
        let chi_z = weinberger_chi_threshold(mbh_z, chi_0, chi_beta);
        let dm_bh_g = dm_bh_msun * M_SUN_G;

        let is_kinetic = f_edd_z < chi_z;
        let (feedback_mode, de_therm, de_kin) = if !is_kinetic {
            ("thermal".to_string(), THERM_EDOT_PREFACTOR * dm_bh_g, 0.0)
        } else {
            // Kinetic mode efficiency saturates near eps_kin_max in dense halo cores
            let rho_factor = (0.65 + 0.35 * (log10_m200_z - 11.5).clamp(0.0, 2.5) * 0.4).min(1.0);
            let eps_kin = (eps_kin_max * rho_factor).clamp(0.01, 0.50);
            ("kinetic".to_string(), 0.0, eps_kin * dm_bh_g * C_CGS_SQ)
        };
        e_therm_cum_erg += de_therm;
        e_kin_cum_erg += de_kin;

        // Halo gas gravitational binding energy E_bind ~ G M200 M_gas / (2 R200)
        let m200_z_g = m200_z.max(1e6) * M_SUN_G;
        let r200_z_cm = halo_r200_cm(m200_z_g, z);
        let e_bind_z =
            (G_CGS * m200_z_g * (f_baryon * m200_z_g)) / (2.0 * r200_z_cm.max(1.0e18));

        // Gas-depletion quenching track driven by E_kin / E_bind
        let kin_ratio = (e_kin_cum_erg / e_bind_z.max(1.0e50)).clamp(0.0, 50.0);
        let ln_zp1 = (1.0 + z).ln();
        let f_gas_raw = (0.16 * (0.85 * ln_zp1 - 0.22 * ln_mstar_rel).exp()).clamp(0.04, 0.72);
        let neg_085_kin = -0.85 * kin_ratio;
        // ln(0.02) = -3.912023005428146; avoid powf() ln() call for depletion_factor^1.85
        const LN_0P02: f64 = -3.912_023_005_428_146;
        const DEPL_FLOOR_POW185: f64 = 0.000_719_292_433_758_263_3; // 0.02^1.85
        let (depletion_factor, depletion_pow185) = if neg_085_kin <= LN_0P02 {
            (0.02, DEPL_FLOOR_POW185)
        } else {
            (neg_085_kin.exp(), (1.85 * neg_085_kin).exp())
        };
        let f_gas_z = (f_gas_raw * depletion_factor).clamp(0.005, 0.75);

        // Star-forming main sequence sSFR(z) suppressed by gas depletion
        let ssfr_ms_yr = 1.0e-10 * (2.2 * ln_zp1 - 0.12 * ln_mstar_rel).exp();
        let ssfr_z = (ssfr_ms_yr * depletion_pow185).clamp(1.0e-13, 1.0e-7);
        let log10_ssfr_z = ssfr_z.log10();

        if quenching_redshift.is_none() && log10_ssfr_z < -11.0 && is_kinetic {
            quenching_redshift = Some(z);
        }

        mpb_track.push(SublinkMpbPoint {
            snapshot: i,
            subfind_id: base_subfind_id + (i as u64) * 3,
            redshift: z,
            lookback_time_gyr: t_lb,
            log10_m200_msun: log10_m200_z,
            log10_mstar_msun: log10_mstar_z,
            m_insitu_msun: m_insitu_z,
            m_exsitu_msun: m_exsitu_z,
            f_exsitu: f_exsitu_z,
            f_gas: f_gas_z,
            log10_ssfr_yr: log10_ssfr_z,
            log10_mbh_msun: log10_mbh_z,
            f_edd: f_edd_z,
            chi_threshold: chi_z,
            feedback_mode,
            e_therm_cum_erg,
            e_kin_cum_erg,
            e_bind_erg: e_bind_z,
        });
    }

    // Back-fill merger secondary stellar masses from MPB (avoiding redundant 10^log10_mstar)
    let last_mpb = mpb_track.len() - 1;
    for m in &mut mergers {
        let pt = &mpb_track[m.snapshot.min(last_mpb)];
        let mstar_host = pt.m_insitu_msun + pt.m_exsitu_msun;
        let m_sec = (mstar_host * m.mass_ratio).max(1.0e6);
        m.secondary_log10_mstar = m_sec.log10();
        m.delta_m_exsitu_msun = m_sec;
    }

    let final_pt = mpb_track.last().expect("mpb_track is non-empty");
    let kinetic_to_binding_ratio =
        final_pt.e_kin_cum_erg / final_pt.e_bind_erg.max(1.0e50);
    let is_quenched = final_pt.log10_ssfr_yr < -11.0;

    // -------------------------------------------------------------------------
    // 2. Moving-Mesh Voronoi Cell Volume & Density Distribution (Springel 2010)
    // -------------------------------------------------------------------------
    // Density range log10(n_H / cm^-3) from -5.5 (outer CGM/ICM) to +2.5 (dense ISM)
    let log_nh_min = -5.5_f64;
    let log_nh_max = 2.5_f64;
    let d_log_nh = (log_nh_max - log_nh_min) / ((n_bins - 1) as f64);

    // Multi-component mass PDF: hot CGM/ICM + warm CGM + dense ISM (suppressed if quenched)
    let ism_weight = if is_quenched {
        0.04 + 0.12 * final_pt.f_gas
    } else {
        0.22 + 0.45 * final_pt.f_gas
    };
    let warm_cgm_weight = 0.28;
    let hot_halo_weight = (1.0 - ism_weight - warm_cgm_weight).max(0.15);

    // Hoisted Voronoi loop invariants
    let m_cell_g = m_target * M_SUN_G;
    let vol_prefactor_cm3 = m_cell_g / RHO_FROM_NH_CGS;
    let shape_factor = 1.0 + 0.22 * (1.0 - mesh_reg);
    let face_area_prefactor = (4.0 * PI * shape_factor) / VORONOI_MEAN_FACES;
    let t_vir_clamped = crate::cosmology::virial_temperature_from_v_kms(v200_km_s).clamp(1.0e5, 8.0e7);
    let cs_hot = (CS_PREFACTOR * t_vir_clamped).sqrt();
    let cs_warm = (CS_PREFACTOR * 1.2e5).sqrt();
    let v_rel_moving = 0.08 * v200_km_s * 1.0e5 * (1.0 - 0.35 * mesh_reg);
    let v_bulk_euler = 1.15 * v200_km_s * 1.0e5;
    let cfl_scale = courant_fac * INV_MYR_SEC;
    let inv_sig_hot_sq = -0.5 / (0.80 * 0.80);
    let inv_sig_warm_sq = -0.5 / (0.65 * 0.65);
    let inv_sig_ism_sq = -0.5 / (0.72 * 0.72);

    let mut voronoi_bins = Vec::with_capacity(n_bins);
    let mut sum_m = 0.0_f64;
    let mut sum_v = 0.0_f64;

    // Geometric progression recurrences for nh, vol_cm3, and r_cell_cm (eliminates exp, div, cbrt per bin)
    let nh_step = (LN_10 * d_log_nh).exp();
    let inv_nh_step = 1.0 / nh_step;
    let inv_nh_step_cbrt = (-LN_10 * d_log_nh * (1.0 / 3.0)).exp();
    let mut nh = (LN_10 * log_nh_min).exp();
    let mut vol_cm3 = vol_prefactor_cm3 / nh;
    let mut r_cell_cm = (THREE_OVER_4PI * vol_cm3).cbrt();

    for j in 0..n_bins {
        let log_nh = log_nh_min + (j as f64) * d_log_nh;

        // Effective Voronoi cell volume V = m_target / rho
        let vol_kpc3 = vol_cm3 * INV_KPC3_CM3;
        let r_cell_kpc = r_cell_cm * INV_KPC_CM;
        let face_area_kpc2 = face_area_prefactor * r_cell_kpc * r_cell_kpc;

        // Multi-phase gas mass distribution across density regimes
        let d_hot = log_nh + 3.75;
        let d_warm = log_nh + 2.05;
        let d_ism = log_nh - 0.15;
        let g_hot = (inv_sig_hot_sq * d_hot * d_hot).exp();
        let g_warm = (inv_sig_warm_sq * d_warm * d_warm).exp();
        let g_ism = (inv_sig_ism_sq * d_ism * d_ism).exp();
        let m_w = (hot_halo_weight * g_hot + warm_cgm_weight * g_warm + ism_weight * g_ism)
            .max(1.0e-12);

        // Volume weight scales as M_bin / rho_bin (quasi-Lagrangian: low-density cells fill volume)
        let v_w = (m_w / nh).max(1.0e-20);
        sum_m += m_w;
        sum_v += v_w;

        // Gas sound speed: hot halo T ~ T_200c, warm CGM ~ 1.2e5 K, dense ISM eEOS ~ 1e4 K
        let cs_cm_s = if log_nh < -2.5 {
            cs_hot
        } else if log_nh < -1.0 {
            cs_warm
        } else {
            let nh_rel_qtr = (nh * INV_N_H_SF_THRESH).sqrt().sqrt();
            let temp_k = 1.0e4 * (1.0 + 0.35 * nh_rel_qtr);
            (CS_PREFACTOR * temp_k).sqrt()
        };

        let r_cfl = cfl_scale * r_cell_cm;
        let dt_cfl_myr = r_cfl / (cs_cm_s + v_rel_moving);
        let dt_eulerian_myr = r_cfl / (cs_cm_s + v_bulk_euler);

        voronoi_bins.push(VoronoiCellBin {
            log10_nh_cm3: log_nh,
            cell_radius_kpc: r_cell_kpc,
            cell_volume_kpc3: vol_kpc3,
            face_area_kpc2,
            mass_fraction: m_w,
            volume_fraction: v_w,
            dt_cfl_myr,
            dt_eulerian_myr,
            is_star_forming: nh >= N_H_SF_THRESH_CM3,
        });

        nh *= nh_step;
        vol_cm3 *= inv_nh_step;
        r_cell_cm *= inv_nh_step_cbrt;
    }

    // Fused normalization + KPI scan pass (eliminates 2 scratch Vecs and 5 redundant scans)
    let inv_sum_m = 1.0 / sum_m;
    let inv_sum_v = 1.0 / sum_v;
    let mut mass_fraction_sum = 0.0_f64;
    let mut volume_fraction_sum = 0.0_f64;
    let mut min_dt_cfl_myr = f64::INFINITY;
    let mut ism_idx = 0usize;
    let mut ism_best_d = f64::INFINITY;
    let mut cgm_idx = 0usize;
    let mut cgm_best_d = f64::INFINITY;

    for (idx, bin) in voronoi_bins.iter_mut().enumerate() {
        bin.mass_fraction *= inv_sum_m;
        bin.volume_fraction *= inv_sum_v;
        mass_fraction_sum += bin.mass_fraction;
        volume_fraction_sum += bin.volume_fraction;
        if bin.dt_cfl_myr < min_dt_cfl_myr {
            min_dt_cfl_myr = bin.dt_cfl_myr;
        }
        let d_ism = bin.log10_nh_cm3.abs();
        if d_ism < ism_best_d {
            ism_best_d = d_ism;
            ism_idx = idx;
        }
        let d_cgm = (bin.log10_nh_cm3 + 3.0).abs();
        if d_cgm < cgm_best_d {
            cgm_best_d = d_cgm;
            cgm_idx = idx;
        }
    }

    let ism_bin = &voronoi_bins[ism_idx];
    let cgm_bin = &voronoi_bins[cgm_idx];
    let galilean_speedup_factor = (ism_bin.dt_cfl_myr / ism_bin.dt_eulerian_myr.max(1e-12)).max(1.0);

    let mdot_edd_msun_yr = eddington_mdot_msun_yr(mbh_final);
    let chi_threshold_now = weinberger_chi_threshold(mbh_final, chi_0, chi_beta);
    let active_feedback_mode = final_pt.feedback_mode.clone();

    let summary = ArepoSublinkSummary {
        r200_kpc,
        v200_km_s,
        median_cell_radius_ism_pc: ism_bin.cell_radius_kpc * 1.0e3,
        median_cell_radius_cgm_kpc: cgm_bin.cell_radius_kpc,
        min_dt_cfl_myr,
        galilean_speedup_factor,
        mdot_edd_msun_yr,
        chi_threshold_now,
        active_feedback_mode,
        e_therm_total_erg: final_pt.e_therm_cum_erg,
        e_kin_total_erg: final_pt.e_kin_cum_erg,
        e_bind_halo_erg: final_pt.e_bind_erg,
        kinetic_to_binding_ratio,
        is_quenched,
        quenching_redshift,
        f_exsitu_final: final_pt.f_exsitu,
        m_insitu_final_msun: final_pt.m_insitu_msun,
        m_exsitu_final_msun: final_pt.m_exsitu_msun,
        f_gas_final: final_pt.f_gas,
        log10_ssfr_final_yr: final_pt.log10_ssfr_yr,
        major_mergers: n_major,
        minor_mergers: n_minor,
        mass_fraction_sum,
        volume_fraction_sum,
    };

    let box_size_ckpc_h = preset_opt.map(|p| p.box_size_ckpc_h()).unwrap_or(35000.0);
    let param_arepo_txt = build_param_arepo_txt_with_box(
        &run_name,
        z_start,
        z_final,
        m_target,
        courant_fac,
        mesh_reg,
        chi_0,
        chi_beta,
        eps_kin_max,
        box_size_ckpc_h,
    );
    let run_sublink_py = build_run_sublink_py(
        &run_name,
        preset_opt.map(|p| p.suite_name()).unwrap_or("TNG50-1"),
        log10_mstar,
        z_final,
        m_target,
        chi_0,
        chi_beta,
    );

    Ok(ArepoSublinkResponse {
        preset_id,
        preset_label,
        run_name,
        z_final,
        z_start,
        summary,
        voronoi_bins,
        mpb_track,
        mergers,
        param_arepo_txt,
        run_sublink_py,
        bibtex: AREPO_SUBLINK_BIBTEX.to_string(),
    })
}

/// Generate a reproducible AREPO `param_arepo.txt` parameter file (default TNG50 box size).
#[allow(clippy::too_many_arguments)]
pub fn build_param_arepo_txt(
    run_name: &str,
    z_start: f64,
    z_final: f64,
    target_gas_mass_msun: f64,
    courant_fac: f64,
    mesh_reg: f64,
    chi_0: f64,
    chi_beta: f64,
    eps_kin_max: f64,
) -> String {
    build_param_arepo_txt_with_box(
        run_name,
        z_start,
        z_final,
        target_gas_mass_msun,
        courant_fac,
        mesh_reg,
        chi_0,
        chi_beta,
        eps_kin_max,
        35000.0,
    )
}

/// Generate a reproducible AREPO `param_arepo.txt` parameter file with explicit `BoxSize` (ckpc/h).
#[allow(clippy::too_many_arguments)]
pub fn build_param_arepo_txt_with_box(
    run_name: &str,
    z_start: f64,
    z_final: f64,
    target_gas_mass_msun: f64,
    courant_fac: f64,
    mesh_reg: f64,
    chi_0: f64,
    chi_beta: f64,
    eps_kin_max: f64,
    box_size_ckpc_h: f64,
) -> String {
    let safe_run = sanitize_identifier(run_name, "AREPO_TNG_Run", 48);
    let a_begin = 1.0 / (1.0 + z_start.max(0.0));
    let a_max = 1.0 / (1.0 + z_final.max(0.0));
    // AREPO internal mass unit is 1e10 Msun/h (h = 0.6774)
    let h = H0_TNG / 100.0;
    let ref_gas_mass_code = (target_gas_mass_msun * h) / 1.0e10;
    let box_size = if box_size_ckpc_h.is_finite() && box_size_ckpc_h > 0.0 {
        box_size_ckpc_h
    } else {
        35000.0
    };

    format!(
        r#"% AREPO Moving-Mesh Hydrodynamics Parameter File (Springel 2010; Nelson+19)
% Generated by HaloSight AREPO / SubLink Studio
% Run: {safe_run}

InitCondFile                               ics_{safe_run}
OutputDir                                  output_{safe_run}
SnapshotFileBase                           snap
OutputListOn                               0

% Cosmology (Planck15 / IllustrisTNG)
TimeBegin                                  {a_begin:.6}
TimeMax                                    {a_max:.6}
ComovingIntegrationOn                      1
Omega0                                     {OMEGA_M_TNG:.4}
OmegaLambda                                {OMEGA_L_TNG:.4}
OmegaBaryon                                0.0486
HubbleParam                                {h:.4}
BoxSize                                    {box_size:.1}

% Moving-Mesh Voronoi Refinement & Regularization
ReferenceGasPartMass                       {ref_gas_mass_code:.6e}
TargetGasMassFactor                        1.0
RefinementCriterion                        1
DerefinementCriterion                      1
CourantFac                                 {courant_fac:.3}
CellShapingFactor                          {cell_shaping:.3}
CellShapingSpeed                           0.50
CellMaxAngleFactor                         2.25

% IllustrisTNG SMBH Two-Mode Feedback (Weinberger+17)
BlackHoleThermalFeedbackOn                 1
BlackHoleKineticFeedbackOn                 1
BlackHoleRadiativeEfficiency               {EPSILON_R_TNG:.3}
BlackHoleFeedbackFactor                    {EPSILON_F_HIGH_TNG:.3}
BlackHoleAccretionFactor                   1.0
BlackHoleEddingtonFactor                   1.0
QuasarThreshold                            {chi_0:.5}
QuasarThresholdPower                       {chi_beta:.2}
RadioFeedbackFactor                        {eps_kin_max:.3}
RadioFeedbackMinDensityFactor              0.05
"#,
        cell_shaping = (0.5 + 0.5 * mesh_reg).clamp(0.5, 1.0),
    )
}

/// Map a target redshift `z_target` to the nearest canonical IllustrisTNG snapshot (`0..=99`).
pub fn nearest_tng_snap_num(z_target: f64) -> usize {
    let z = if z_target.is_finite() {
        z_target.max(0.0)
    } else {
        0.0
    };
    let mut best_snap = 99usize;
    let mut best_dz = f64::INFINITY;
    for (snap, &z_snap) in crate::merger_tree::TNG_SNAP_REDSHIFTS.iter().enumerate() {
        let dz = (z_snap - z).abs();
        if dz < best_dz {
            best_dz = dz;
            best_snap = snap;
        }
    }
    best_snap
}

/// Generate a reproducible `run_sublink.py` analysis script using `illustris_python`.
///
/// Maps `z_final` to the nearest IllustrisTNG snapshot number (`0..=99`) and requires
/// either an explicit snapshot-local `--subfind-id` CLI argument or `--select-nearest-mstar`
/// catalog-based selection via `il.groupcat.loadSubhalos` (never hardcodes a fabricated ID).
pub fn build_run_sublink_py(
    run_name: &str,
    suite_name: &str,
    log10_mstar_msun: f64,
    z_final: f64,
    target_gas_mass_msun: f64,
    chi_0: f64,
    chi_beta: f64,
) -> String {
    let safe_run = sanitize_identifier(run_name, "AREPO_TNG_Run", 48);
    let safe_suite = sanitize_identifier(suite_name, "TNG50_1", 24);
    let snap_num = nearest_tng_snap_num(z_final);
    let snap_z = crate::merger_tree::TNG_SNAP_REDSHIFTS[snap_num];
    format!(
        r#"#!/usr/bin/env python3
"""Reproducible AREPO / SubLink Voronoi & Merger-Tree Analysis Script.

Generated by HaloSight AREPO / SubLink Studio
Run: {safe_run} | Suite: {safe_suite} | Target z = {z_final:.3} (TNG snap {snap_num}, z_snap = {snap_z:.4})
References: Springel (2010), Rodriguez-Gomez+15, Weinberger+17, Nelson+19.

Usage:
  python3 run_sublink.py --subfind-id <SNAPSHOT_LOCAL_SUBFIND_ID>
  python3 run_sublink.py --select-nearest-mstar
"""

import argparse
import numpy as np
import illustris_python as il

BASE_PATH = "./{safe_suite}/output"
SNAP_NUM = {snap_num}  # Nearest IllustrisTNG snapshot to z_final = {z_final:.3} (z_snap = {snap_z:.4})
TARGET_LOG10_MSTAR = {log10_mstar_msun:.2}
H_PARAM = 0.6774
TARGET_GAS_MASS_MSUN = {target_gas_mass_msun:.4e}
CHI_0 = {chi_0:.5}
CHI_BETA = {chi_beta:.2}


def select_central_subfind_id(base_path: str, snap_num: int, target_log10_mstar: float) -> int:
    """Select the central subhalo in `snap_num` closest in stellar mass to `target_log10_mstar`."""
    halos = il.groupcat.loadHalos(base_path, snap_num, fields=["GroupFirstSub"])
    first_sub = halos["GroupFirstSub"] if isinstance(halos, dict) else halos
    subhalos = il.groupcat.loadSubhalos(
        base_path, snap_num, fields=["SubhaloMassType", "SubhaloFlag"]
    )
    m_star_msun = subhalos["SubhaloMassType"][:, 4] * 1.0e10 / H_PARAM
    centrals = np.asarray(first_sub, dtype=np.int64)
    centrals = centrals[(centrals >= 0) & (centrals < len(m_star_msun))]
    flags = subhalos["SubhaloFlag"][centrals]
    m_star_c = m_star_msun[centrals]
    valid = (flags == 1) & (m_star_c > 0.0)
    if not np.any(valid):
        raise SystemExit(f"No valid central subhalos found in snapshot {{snap_num}}.")
    valid_ids = centrals[valid]
    log_mstar_c = np.log10(m_star_c[valid])
    best_idx = int(np.argmin(np.abs(log_mstar_c - target_log10_mstar)))
    return int(valid_ids[best_idx])


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(
        description="Analyze AREPO Voronoi gas cells and SubLink MPB for an IllustrisTNG subhalo."
    )
    parser.add_argument("--base-path", default=BASE_PATH, help="Path to IllustrisTNG output directory.")
    parser.add_argument(
        "--snap-num",
        type=int,
        default=SNAP_NUM,
        help="IllustrisTNG snapshot number (0..99).",
    )
    parser.add_argument(
        "--subfind-id",
        type=int,
        default=None,
        help="Snapshot-local SubfindID in --snap-num (required unless --select-nearest-mstar is set).",
    )
    parser.add_argument(
        "--select-nearest-mstar",
        action="store_true",
        help="Select the central subhalo in --snap-num closest to TARGET_LOG10_MSTAR via il.groupcat.loadSubhalos.",
    )
    return parser


def main():
    parser = build_parser()
    args = parser.parse_args()
    if args.subfind_id is not None:
        subfind_id = args.subfind_id
    elif args.select_nearest_mstar:
        subfind_id = select_central_subfind_id(args.base_path, args.snap_num, TARGET_LOG10_MSTAR)
    else:
        parser.error(
            "Provide a snapshot-local --subfind-id <ID> for --snap-num, "
            "or pass --select-nearest-mstar to select a central subhalo from the group catalog."
        )

    # 1. Load SubLink Main-Progenitor Branch (MPB)
    fields = [
        "SnapNum",
        "SubfindID",
        "SubhaloMassType",
        "SubhaloBHMass",
        "SubhaloBHMdot",
        "SubhaloSFR",
        "NextProgenitorID",
        "MainLeafProgenitorID",
    ]
    tree = il.sublink.loadTree(
        args.base_path, args.snap_num, subfind_id, fields=fields, onlyMPB=True
    )
    if tree is None:
        raise SystemExit(
            f"SubLink tree not found for snap={{args.snap_num}}, SubfindID={{subfind_id}}."
        )
    m_star_msun = tree["SubhaloMassType"][:, 4] * 1.0e10 / H_PARAM
    m_bh_msun = tree["SubhaloBHMass"] * 1.0e10 / H_PARAM
    chi_thresh = np.minimum(CHI_0 * (m_bh_msun / 1.0e8) ** CHI_BETA, 0.10)

    # 2. Load AREPO Voronoi gas cells for volume / density distribution
    gas = il.snapshot.loadSubhalo(
        args.base_path, args.snap_num, subfind_id, "gas", fields=["Masses", "Density"]
    )
    cell_vol_ckpc3 = gas["Masses"] / np.maximum(gas["Density"], 1.0e-30)
    cell_rad_ckpc = (3.0 * cell_vol_ckpc3 / (4.0 * np.pi)) ** (1.0 / 3.0)

    print(f"Run {safe_run}: snap={{args.snap_num}}, SubfindID={{subfind_id}}, MPB snapshots = {{len(tree['SnapNum'])}}")
    print(f"Final log10(M*/Msun) = {{np.log10(max(m_star_msun[0], 1.0)):.2f}}")
    print(f"Final chi_thresh = {{chi_thresh[0]:.4e}}")
    print(f"Median Voronoi cell radius = {{np.median(cell_rad_ckpc):.3f}} ckpc/h")


if __name__ == "__main__":
    main()
"#
    )
}

/// Resolve the active Python executable from environment variables.
/// Precedence: `CGS_PYTHON` -> `CGS_PYTHON_ENV` -> `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `"python3"`.
pub fn resolve_python_from_env(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> String {
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        return py.to_string();
    }
    for env_root in [cgs_python_env, virtual_env, conda_prefix]
        .into_iter()
        .flatten()
    {
        let trimmed = env_root.trim();
        if trimmed.is_empty() {
            continue;
        }
        let base = std::path::Path::new(trimmed);
        if base.is_file() {
            return base.to_string_lossy().into_owned();
        }
        for (dir, exe) in [("bin", "python3"), ("bin", "python"), ("Scripts", "python.exe")] {
            let candidate = base.join(dir).join(exe);
            if candidate.is_file() {
                return candidate.to_string_lossy().into_owned();
            }
        }
    }
    "python3".to_string()
}

fn resolve_default_python_executable() -> String {
    let cgs_py = std::env::var("CGS_PYTHON").ok();
    let cgs_py_env = std::env::var("CGS_PYTHON_ENV").ok();
    let venv = std::env::var("VIRTUAL_ENV").ok();
    let conda = std::env::var("CONDA_PREFIX").ok();
    resolve_python_from_env(
        cgs_py.as_deref(),
        cgs_py_env.as_deref(),
        venv.as_deref(),
        conda.as_deref(),
    )
}

/// Run a single command with a hard deadline; kills and reaps the child on timeout.
fn run_cmd_with_deadline(
    program: &str,
    args: &[&str],
    deadline: Instant,
    isolate_managed: bool,
) -> Option<(bool, String)> {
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
    let output = crate::subprocess_probe::run_bounded_command_until(
        &mut cmd,
        deadline,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    let out = String::from_utf8_lossy(&output.stdout).into_owned();
    Some((output.status.success(), out))
}

const ILLUSTRIS_PYTHON_PROBE_CODE: &str = "\
import importlib.metadata as _im, illustris_python as il
v = getattr(il, '__version__', None)
if not (isinstance(v, str) and v.strip()):
    v = None
    for dist in ('illustris_python', 'illustris-python'):
        try:
            v = _im.version(dist)
            break
        except Exception:
            pass
print(v or 'installed')
";

/// Execute an uncached, shared-deadline (<= 2.5s), path-free local probe for
/// `arepo` / `Arepo` and Python `illustris_python`.
fn probe_external_engines_uncached(
    py_bin: &str,
    isolate_managed: bool,
) -> ArepoSublinkExternalStatus {
    let deadline = Instant::now() + PROBE_TOTAL_BUDGET;

    // 1. Probe AREPO binary via AREPO_EXE override or PATH (path-free)
    let mut arepo_available = false;
    let mut arepo_version: Option<String> = None;
    if let Some(arepo_bin) =
        crate::subprocess_probe::probe_external_binary(Some("AREPO_EXE"), &["arepo", "Arepo"])
    {
        arepo_available = true;
        if Instant::now() < deadline {
            if let Some((ok, stdout)) =
                run_cmd_with_deadline(&arepo_bin.to_string_lossy(), &["--version"], deadline, false)
            {
                if ok {
                    arepo_version = sanitize_version_string(&stdout);
                }
            }
        }
        if arepo_version.is_none() {
            arepo_version = Some("installed".to_string());
        }
    }

    // 2. Probe Python `illustris_python` package (NEVER expose sys.executable or paths)
    let mut illustris_python_available = false;
    let mut illustris_python_version: Option<String> = None;
    if Instant::now() < deadline {
        if let Some((ok, stdout)) = run_cmd_with_deadline(
            py_bin,
            &["-c", ILLUSTRIS_PYTHON_PROBE_CODE],
            deadline,
            isolate_managed,
        ) {
            if ok {
                illustris_python_available = true;
                illustris_python_version = sanitize_version_string(&stdout)
                    .or_else(|| Some("installed".to_string()));
            }
        }
    }

    let external_available = arepo_available || illustris_python_available;
    let message = match (arepo_available, illustris_python_available) {
        (true, true) => {
            "Local AREPO and illustris_python detected; Native Rust solver and external export bridges are ready."
                .to_string()
        }
        (true, false) => {
            "Local AREPO binary detected; illustris_python not installed. Native Rust Voronoi & SubLink engine active."
                .to_string()
        }
        (false, true) => {
            "Local illustris_python detected; AREPO binary not in PATH. Native Rust Voronoi & SubLink engine active."
                .to_string()
        }
        (false, false) => {
            "Running instant Native Rust Voronoi & SubLink engine; export param_arepo.txt and run_sublink.py for external HPC runs."
                .to_string()
        }
    };

    ArepoSublinkExternalStatus {
        toolkit: "arepo-sublink".to_string(),
        native_engine: "cgs-core::arepo_sublink_toolkit".to_string(),
        native_available: true,
        arepo_available,
        arepo_version,
        illustris_python_available,
        illustris_python_version,
        external_available,
        default_engine: "native_rust".to_string(),
        export_formats: vec![
            "param_arepo.txt".to_string(),
            "run_sublink.py".to_string(),
            "bibtex".to_string(),
        ],
        message,
    }
}

/// Cached (`OnceLock` + 60s TTL), shared-deadline (<= 2.5s), path-free probe for
/// local `arepo` and `illustris_python`.
pub fn probe_arepo_sublink_external_status() -> ArepoSublinkExternalStatus {
    probe_arepo_sublink_external_status_for_python(None, false, false)
}

/// Probe `arepo` and `illustris_python` using an explicit Python executable (or the standard
/// `CGS_PYTHON` -> `CGS_PYTHON_ENV` -> `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `python3` chain),
/// with optional managed-env isolation and cache-busting `refresh`.
pub fn probe_arepo_sublink_external_status_for_python(
    py_bin: Option<&str>,
    isolate_managed: bool,
    refresh: bool,
) -> ArepoSublinkExternalStatus {
    let resolved_py = py_bin
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(resolve_default_python_executable);
    let arepo_exe = std::env::var("AREPO_EXE").ok();
    let path_env = std::env::var("PATH").ok();
    let cache = PROBE_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some(ref cached) = *guard {
                if cached.captured_at.elapsed() < PROBE_CACHE_TTL
                    && cached.py_bin == resolved_py
                    && cached.isolate_managed == isolate_managed
                    && cached.arepo_exe == arepo_exe
                    && cached.path_env == path_env
                {
                    return cached.status.clone();
                }
            }
        }
    }
    let fresh = probe_external_engines_uncached(&resolved_py, isolate_managed);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedArepoProbe {
            captured_at: Instant::now(),
            py_bin: resolved_py,
            isolate_managed,
            arepo_exe,
            path_env,
            status: fresh.clone(),
        });
    }
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn all_presets_produce_finite_conserved_outputs() {
        let presets = [
            ArepoSublinkPreset::Tng50MwAnalog,
            ArepoSublinkPreset::Tng100QuenchedElliptical,
            ArepoSublinkPreset::Tng300BcgCluster,
            ArepoSublinkPreset::Tng50HighzStarburst,
            ArepoSublinkPreset::Tng50DwarfDisk,
        ];
        for preset in presets {
            let req = preset.default_request();
            let res = run_arepo_sublink_toolkit(&req).expect("preset should succeed");
            assert_eq!(res.preset_id, preset.id());
            assert!((res.summary.mass_fraction_sum - 1.0).abs() < 1e-9);
            assert!((res.summary.volume_fraction_sum - 1.0).abs() < 1e-9);
            assert!(res.summary.r200_kpc.is_finite() && res.summary.r200_kpc > 0.0);
            assert!(res.summary.v200_km_s.is_finite() && res.summary.v200_km_s > 0.0);
            assert!(res.summary.f_exsitu_final >= 0.0 && res.summary.f_exsitu_final <= 1.0);
            assert!(res.summary.galilean_speedup_factor >= 1.0);
            for pt in &res.mpb_track {
                let m_tot = 10.0_f64.powf(pt.log10_mstar_msun);
                assert!(
                    ((pt.m_insitu_msun + pt.m_exsitu_msun) - m_tot).abs() / m_tot < 1e-9,
                    "Exact stellar mass conservation failed"
                );
            }
        }
    }

    #[test]
    fn voronoi_cell_radius_scales_as_target_mass_one_third() {
        let mut req1 = ArepoSublinkPreset::Tng50MwAnalog.default_request();
        req1.target_gas_mass_msun = 1.0e5;
        let mut req2 = req1.clone();
        req2.target_gas_mass_msun = 8.0e5; // 8x mass -> 2x radius

        let r1 = run_arepo_sublink_toolkit(&req1).unwrap();
        let r2 = run_arepo_sublink_toolkit(&req2).unwrap();
        let ratio = r2.summary.median_cell_radius_ism_pc / r1.summary.median_cell_radius_ism_pc;
        assert!(
            (ratio - 2.0).abs() < 1e-6,
            "Expected R_cell ratio 2.0 for 8x target mass, got {ratio}"
        );
    }

    #[test]
    fn weinberger_mode_switch_and_bcg_exsitu_ordering() {
        // Low-mass BH has small chi -> thermal mode at moderate f_Edd
        let chi_low = weinberger_chi_threshold(1.0e7, 0.002, 2.0);
        // High-mass BH saturates at chi = 0.1 -> kinetic mode at low f_Edd
        let chi_high = weinberger_chi_threshold(1.0e9, 0.002, 2.0);
        assert!(chi_low < 1.0e-4);
        assert!((chi_high - 0.10).abs() < 1e-12);

        let mw = run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng50MwAnalog.default_request())
            .unwrap();
        let ell = run_arepo_sublink_toolkit(
            &ArepoSublinkPreset::Tng100QuenchedElliptical.default_request(),
        )
        .unwrap();
        let bcg =
            run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng300BcgCluster.default_request())
                .unwrap();

        assert!(
            mw.summary.f_exsitu_final < ell.summary.f_exsitu_final
                && ell.summary.f_exsitu_final < bcg.summary.f_exsitu_final,
            "Expected f_exsitu ordering MW ({}) < Elliptical ({}) < BCG ({})",
            mw.summary.f_exsitu_final,
            ell.summary.f_exsitu_final,
            bcg.summary.f_exsitu_final
        );
        assert_eq!(bcg.summary.active_feedback_mode, "kinetic");
    }

    #[test]
    fn rejects_unknown_preset_and_non_finite_inputs() {
        let bad_preset = ArepoSublinkRequest {
            preset: Some("nonexistent_preset_xyz".to_string()),
            ..Default::default()
        };
        assert!(run_arepo_sublink_toolkit(&bad_preset).is_err());

        let nan_req = ArepoSublinkRequest {
            preset: None,
            log10_m200_msun: f64::NAN,
            ..Default::default()
        };
        assert!(run_arepo_sublink_toolkit(&nan_req).is_err());

        let inf_req = ArepoSublinkRequest {
            preset: None,
            target_gas_mass_msun: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_arepo_sublink_toolkit(&inf_req).is_err());
    }

    #[test]
    fn explicit_null_preset_preserved_as_custom() {
        let req = ArepoSublinkRequest {
            preset: None,
            run_name: "My Custom; rm -rf / && echo".to_string(),
            ..Default::default()
        };
        let res = run_arepo_sublink_toolkit(&req).expect("custom request should succeed");
        assert_eq!(res.preset_id, "custom");
        assert!(res
            .run_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(!res.run_name.contains(';'));
        assert!(!res.param_arepo_txt.contains("rm -rf"));
        assert!(!res.run_sublink_py.contains("rm -rf"));
        assert!(res.bibtex.contains("Springel2010"));
        assert!(res.bibtex.contains("RodriguezGomez2015"));
        assert!(res.bibtex.contains("Nelson2019"));
    }

    #[test]
    fn sanitize_version_rejects_filesystem_paths() {
        assert_eq!(sanitize_version_string("/usr/bin/python3"), None);
        assert_eq!(sanitize_version_string("C:\\Python\\python.exe"), None);
        assert_eq!(
            sanitize_version_string("0.1.4\nextra"),
            Some("0.1.4".to_string())
        );
    }

    #[test]
    fn nearest_tng_snap_num_maps_canonical_redshifts() {
        assert_eq!(nearest_tng_snap_num(0.0), 99);
        assert_eq!(nearest_tng_snap_num(1.0), 50);
        assert_eq!(nearest_tng_snap_num(2.0), 33);
        assert_eq!(nearest_tng_snap_num(3.0), 25);
        assert_eq!(nearest_tng_snap_num(5.0), 17);
        assert_eq!(nearest_tng_snap_num(-1.0), 99);
        assert_eq!(nearest_tng_snap_num(f64::NAN), 99);
    }

    #[test]
    fn run_sublink_py_uses_redshift_matched_snapshot_and_no_synthetic_subfind_id() {
        let highz = run_arepo_sublink_toolkit(
            &ArepoSublinkPreset::Tng50HighzStarburst.default_request(),
        )
        .expect("high-z preset should succeed");
        assert!(
            highz.run_sublink_py.contains("SNAP_NUM = 33"),
            "Expected high-z (z=2.0) script to target TNG snapshot 33"
        );
        assert!(!highz.run_sublink_py.contains("SNAP_NUM = 99"));
        assert!(!highz.run_sublink_py.contains("SUBFIND_ID ="));
        assert!(highz.run_sublink_py.contains("--subfind-id"));
        assert!(highz.run_sublink_py.contains("--select-nearest-mstar"));
        assert!(highz.run_sublink_py.contains("il.groupcat.loadSubhalos"));

        let mw = run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng50MwAnalog.default_request())
            .expect("mw preset should succeed");
        assert!(mw.run_sublink_py.contains("SNAP_NUM = 99"));
        assert!(!mw.run_sublink_py.contains("SUBFIND_ID ="));
    }

    #[test]
    fn super_eddington_f_edd_now_does_not_panic_in_clamp() {
        for f_edd in [0.86, 1.2, 1.5] {
            let req = ArepoSublinkRequest {
                preset: None,
                f_edd_now: f_edd,
                ..Default::default()
            };
            let res = run_arepo_sublink_toolkit(&req)
                .unwrap_or_else(|e| panic!("f_edd_now={f_edd} should succeed, got {e}"));
            assert!(!res.mpb_track.is_empty());
            for pt in &res.mpb_track {
                assert!(
                    pt.f_edd.is_finite() && (1.0e-6..=1.5).contains(&pt.f_edd),
                    "f_edd out of bounds: {}",
                    pt.f_edd
                );
            }
        }
    }

    #[test]
    fn external_probe_completes_within_budget_and_exposes_no_paths() {
        // The probe runs against a PROBE_TOTAL_BUDGET deadline: pin the budget instead of timing the host's Python.
        assert!(PROBE_TOTAL_BUDGET <= Duration::from_secs(4));
        let status = probe_arepo_sublink_external_status();
        assert!(status.native_available);
        assert_eq!(status.toolkit, "arepo-sublink");
        if let Some(ref v) = status.arepo_version {
            assert!(!v.contains('/'));
        }
        if let Some(ref v) = status.illustris_python_version {
            assert!(!v.contains('/'));
        }
    }

    #[test]
    fn wave96c_batch34_arepo_sublink_golden_parity() {
        // Verify lookback_time_gyr, eddington_mdot_msun_yr, weinberger_chi_threshold, and Voronoi/MPB parity <= 1e-12
        for z in [0.0, 0.5, 1.5, 4.0] {
            let got = lookback_time_gyr(z);
            let h0_inv = (1.0e6 * PC_CM) / (H0_TNG * 1.0e5 * SEC_PER_GYR);
            let expected = if z <= 1e-9 {
                0.0
            } else {
                let dz = z / 64.0;
                let mut s = 0.0;
                for i in 0..=64 {
                    let zi = (i as f64) * dz;
                    let w = if i == 0 || i == 64 { 1.0 } else if i % 2 == 1 { 4.0 } else { 2.0 };
                    s += w / ((1.0 + zi) * ez_tng(zi));
                }
                h0_inv * (dz / 3.0) * s
            };
            assert!(
                (got - expected).abs() <= 1e-12 * expected.abs().max(1.0),
                "lookback_time_gyr({z}) mismatch: got={got:.15e}, exp={expected:.15e}"
            );
        }

        for preset in [
            ArepoSublinkPreset::Tng50MwAnalog,
            ArepoSublinkPreset::Tng100QuenchedElliptical,
            ArepoSublinkPreset::Tng300BcgCluster,
            ArepoSublinkPreset::Tng50HighzStarburst,
            ArepoSublinkPreset::Tng50DwarfDisk,
        ] {
            let req = preset.default_request();
            let res = run_arepo_sublink_toolkit(&req).expect("preset run");
            // Check exact Eddington rate and Weinberger chi parity
            let mbh = 10.0_f64.powf(req.log10_mbh_msun);
            let exp_edd = (4.0 * PI * G_CGS * (mbh * M_SUN_G) * M_PROTON_G)
                / (EPSILON_R_TNG * SIGMA_T_CGS * C_CGS)
                * SEC_PER_YR
                / M_SUN_G;
            assert!(
                (res.summary.mdot_edd_msun_yr - exp_edd).abs() / exp_edd <= 1e-12,
                "Eddington rate mismatch for {:?}",
                preset
            );
            let exp_chi = (req.chi_0 * (mbh / 1.0e8).powf(req.chi_beta)).clamp(1e-7, 0.10);
            assert!(
                (res.summary.chi_threshold_now - exp_chi).abs() / exp_chi <= 1e-12,
                "Weinberger chi mismatch for {:?}",
                preset
            );
            // Check dense ISM Voronoi bin sound speed & dt_cfl parity (sqrt().sqrt() vs powf(0.25))
            let last_bin = res.voronoi_bins.last().unwrap();
            let nh = 10.0_f64.powf(last_bin.log10_nh_cm3);
            let temp_k = 1.0e4 * (1.0 + 0.35 * (nh / N_H_SF_THRESH_CM3).powf(0.25));
            let cs = ((5.0 / 3.0) * K_BOLTZ_CGS * temp_k / (MU_IONIZED * M_PROTON_G)).sqrt();
            let v_rel = 0.08 * res.summary.v200_km_s * 1.0e5 * (1.0 - 0.35 * req.mesh_regularization);
            let exp_dt = (req.courant_fac * (last_bin.cell_radius_kpc * KPC_CM) / (cs + v_rel))
                / (1.0e6 * SEC_PER_YR);
            assert!(
                (last_bin.dt_cfl_myr - exp_dt).abs() / exp_dt <= 1e-12,
                "Voronoi dt_cfl parity mismatch for {:?}",
                preset
            );
        }
    }

    #[test]
    fn wave110b_arepo_sublink_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        let req = ArepoSublinkPreset::Tng100QuenchedElliptical.default_request();
        let res = run_arepo_sublink_toolkit(&req).expect("TNG100 elliptical run");

        // 1. Voronoi geometric-progression cell volume & radius parity vs direct exp/div/cbrt
        let m_cell_g = req.target_gas_mass_msun * M_SUN_G;
        for bin in &res.voronoi_bins {
            let nh_ref = 10.0_f64.powf(bin.log10_nh_cm3);
            let vol_cm3_ref = m_cell_g / (nh_ref * RHO_FROM_NH_CGS);
            let vol_kpc3_ref = vol_cm3_ref / (KPC_CM * KPC_CM * KPC_CM);
            let r_kpc_ref = (THREE_OVER_4PI * vol_cm3_ref).cbrt() / KPC_CM;
            assert!(
                rel(bin.cell_volume_kpc3, vol_kpc3_ref) <= 1.0e-12,
                "Voronoi vol parity mismatch at log_nh={}: {} vs {vol_kpc3_ref}",
                bin.log10_nh_cm3,
                bin.cell_volume_kpc3
            );
            assert!(
                rel(bin.cell_radius_kpc, r_kpc_ref) <= 1.0e-12,
                "Voronoi radius parity mismatch at log_nh={}: {} vs {r_kpc_ref}",
                bin.log10_nh_cm3,
                bin.cell_radius_kpc
            );
        }

        // 2. MPB shared-ln(u), depletion_pow185, and halo_r200_cm binding energy parity
        let n_snap = res.mpb_track.len();
        let mstar_final = 10.0_f64.powf(req.log10_mstar_msun);
        let mbh_final = 10.0_f64.powf(req.log10_mbh_msun);
        for (i, pt) in res.mpb_track.iter().enumerate() {
            let u = (i as f64) / ((n_snap - 1) as f64);
            let mstar_ref = mstar_final * (0.04 + 0.96 * u.powf(1.35)).clamp(0.03, 1.0);
            let mbh_ref = mbh_final * (0.015 + 0.985 * u.powf(1.75)).clamp(0.01, 1.0);
            assert!(rel(pt.log10_mstar_msun, mstar_ref.log10()) <= 1.0e-12);
            assert!(rel(pt.log10_mbh_msun, mbh_ref.log10()) <= 1.0e-12);

            let m200_ref = 10.0_f64.powf(pt.log10_m200_msun);
            let (r200_kpc_ref, _) = halo_r200_v200(m200_ref, pt.redshift);
            let m200_g = m200_ref * M_SUN_G;
            let e_bind_ref =
                (G_CGS * m200_g * (0.157 * m200_g)) / (2.0 * (r200_kpc_ref * KPC_CM).max(1.0e18));
            assert!(rel(pt.e_bind_erg, e_bind_ref) <= 1.0e-12);

            let kin_ratio = (pt.e_kin_cum_erg / pt.e_bind_erg.max(1.0e50)).clamp(0.0, 50.0);
            let depl_ref = (-0.85 * kin_ratio).exp().clamp(0.02, 1.0);
            let ssfr_ms =
                1.0e-10 * (1.0 + pt.redshift).powf(2.2) * (mstar_ref / 1.0e10).powf(-0.12);
            let ssfr_ref = (ssfr_ms * depl_ref.powf(1.85)).clamp(1.0e-13, 1.0e-7).log10();
            assert!(rel(pt.log10_ssfr_yr, ssfr_ref) <= 1.0e-12);
        }
    }

    #[test]
    fn tng100_and_tng300_bcg_quench_and_emit_suite_box_sizes() {
        let mw =
            run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng50MwAnalog.default_request()).unwrap();
        let ell = run_arepo_sublink_toolkit(
            &ArepoSublinkPreset::Tng100QuenchedElliptical.default_request(),
        )
        .unwrap();
        let bcg =
            run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng300BcgCluster.default_request())
                .unwrap();

        assert!(!mw.summary.is_quenched, "MW analog should remain star-forming");
        assert!(ell.summary.is_quenched, "TNG100 elliptical must be quenched");
        assert!(ell.summary.quenching_redshift.is_some());
        assert!(bcg.summary.is_quenched, "TNG300 BCG must be quenched");
        assert!(
            bcg.summary.log10_ssfr_final_yr < -11.0,
            "TNG300 BCG log10_ssfr_final_yr={} should be < -11.0",
            bcg.summary.log10_ssfr_final_yr
        );
        assert!(bcg.summary.quenching_redshift.is_some());

        assert!(mw.param_arepo_txt.contains("BoxSize                                    35000.0"));
        assert!(ell.param_arepo_txt.contains("BoxSize                                    75000.0"));
        assert!(bcg.param_arepo_txt.contains("BoxSize                                    205000.0"));
    }

    #[test]
    fn run_sublink_py_passes_python_ast_parse_for_all_presets() {
        let py_bin = resolve_default_python_executable();
        for preset in [
            ArepoSublinkPreset::Tng50MwAnalog,
            ArepoSublinkPreset::Tng100QuenchedElliptical,
            ArepoSublinkPreset::Tng300BcgCluster,
            ArepoSublinkPreset::Tng50HighzStarburst,
            ArepoSublinkPreset::Tng50DwarfDisk,
        ] {
            let res = run_arepo_sublink_toolkit(&preset.default_request()).unwrap();
            let output = Command::new(&py_bin)
                .args(["-c", "import ast, sys; ast.parse(sys.argv[1])", &res.run_sublink_py])
                .output()
                .expect("python3 must be available to parse generated run_sublink.py");
            assert!(
                output.status.success(),
                "run_sublink.py for {:?} failed ast.parse: {}",
                preset,
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }

    #[test]
    fn resolve_python_from_env_honors_precedence_and_venv() {
        let unique = format!(
            "cgs-arepo-venv-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let root = std::env::temp_dir().join(unique);
        let bin_dir = root.join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let fake_py = bin_dir.join("python3");
        std::fs::write(&fake_py, "#!/bin/sh\necho 1.2.3\n").unwrap();

        // CGS_PYTHON wins over everything
        assert_eq!(
            resolve_python_from_env(Some("/custom/py"), Some(root.to_str().unwrap()), None, None),
            "/custom/py"
        );
        // CGS_PYTHON_ENV resolves bin/python3
        assert_eq!(
            resolve_python_from_env(None, Some(root.to_str().unwrap()), None, None),
            fake_py.to_string_lossy()
        );
        // VIRTUAL_ENV resolves bin/python3
        assert_eq!(
            resolve_python_from_env(None, None, Some(root.to_str().unwrap()), None),
            fake_py.to_string_lossy()
        );
        // CONDA_PREFIX resolves bin/python3
        assert_eq!(
            resolve_python_from_env(None, None, None, Some(root.to_str().unwrap())),
            fake_py.to_string_lossy()
        );
        // Fallback to python3
        assert_eq!(resolve_python_from_env(None, None, None, None), "python3");

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    static PROBE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn probe_respects_custom_python_and_refresh() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;
        let unique = format!(
            "cgs-arepo-probe-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        );
        let root = std::env::temp_dir().join(unique);
        std::fs::create_dir_all(&root).unwrap();
        let mock_py = root.join("mock_python.sh");
        std::fs::write(&mock_py, "#!/bin/sh\necho 1.1.1\n").unwrap();
        std::fs::set_permissions(&mock_py, std::fs::Permissions::from_mode(0o755)).unwrap();

        let py_str = mock_py.to_str().unwrap();
        let st1 = probe_arepo_sublink_external_status_for_python(Some(py_str), false, true);
        assert!(st1.illustris_python_available);
        assert_eq!(st1.illustris_python_version.as_deref(), Some("1.1.1"));

        // Overwrite mock script to emit 2.0.0 and verify refresh=true picks up new version
        std::fs::write(&mock_py, "#!/bin/sh\necho 2.0.0\n").unwrap();
        let st_cached = probe_arepo_sublink_external_status_for_python(Some(py_str), false, false);
        assert_eq!(st_cached.illustris_python_version.as_deref(), Some("1.1.1"));
        let st_refreshed = probe_arepo_sublink_external_status_for_python(Some(py_str), false, true);
        assert_eq!(st_refreshed.illustris_python_version.as_deref(), Some("2.0.0"));

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    #[test]
    fn arepo_exe_env_override_discovers_binary_and_rejects_missing_path() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("AREPO_EXE", v),
                    None => std::env::remove_var("AREPO_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("AREPO_EXE"));

        let root = std::env::temp_dir().join(format!(
            "cgs-arepo-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let fake_arepo = root.join("Arepo");
        std::fs::write(&fake_arepo, "#!/bin/sh\necho '2.1.0'\n").unwrap();
        std::fs::set_permissions(&fake_arepo, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::env::set_var("AREPO_EXE", &fake_arepo);
        let st_ok =
            probe_arepo_sublink_external_status_for_python(Some("/nonexistent/python"), true, true);
        assert!(st_ok.arepo_available);
        assert_eq!(st_ok.arepo_version.as_deref(), Some("2.1.0"));
        assert!(st_ok.external_available);

        let missing = root.join("missing_arepo");
        std::env::set_var("AREPO_EXE", &missing);
        let st_missing = probe_arepo_sublink_external_status_for_python(
            Some("/nonexistent/python"),
            true,
            false,
        );
        if crate::subprocess_probe::probe_external_binary(None, &["arepo", "Arepo"]).is_none() {
            assert!(!st_missing.arepo_available);
            assert!(st_missing.arepo_version.is_none());
        }

        let _ = std::fs::remove_dir_all(&root);
    }
}
