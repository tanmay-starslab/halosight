//! RADEX / DESPOTIC Dual-Engine Non-LTE Molecular Line Radiative Transfer Studio.
//!
//! Implements a self-contained, scientifically authentic statistical equilibrium
//! escape-probability radiative transfer solver following:
//! - van der Tak et al. (2007), A&A, 468, 627 (RADEX: LVG, expanding uniform sphere,
//!   and plane-parallel slab escape probability formalism).
//! - Krumholz (2014), MNRAS, 437, 1662 (DESPOTIC: molecular line cooling and excitation
//!   in interstellar clouds).
//!
//! Supports CO (J=1-0..12-11), HCN (J=1-0..8-7), HCO+ (J=1-0..8-7), and CS (J=1-0..10-9)
//! across kinetic temperature T_kin, collider density n_H2, molecular column density N_mol,
//! line FWHM dv, and background radiation temperature T_bg (including high-z CMB).

use serde::{Deserialize, Serialize};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

// ---------------------------------------------------------------------------
// Fundamental CGS Constants
// ---------------------------------------------------------------------------

const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg K^-1
const C_LIGHT_CGS: f64 = 2.997_924_58e10; // cm s^-1
const C_LIGHT_CGS_CUBED: f64 = C_LIGHT_CGS * C_LIGHT_CGS * C_LIGHT_CGS;
const PI_4: f64 =
    std::f64::consts::PI * std::f64::consts::PI * std::f64::consts::PI * std::f64::consts::PI;
const EINSTEIN_A_PREFACTOR: f64 = 64.0 * PI_4 / (3.0 * H_PLANCK_CGS * C_LIGHT_CGS_CUBED);
const H_OVER_K: f64 = H_PLANCK_CGS / K_BOLTZ_CGS; // s K
const DEBYE_TO_CGS: f64 = 1.0e-18; // statC cm
const KM_S_TO_CM_S: f64 = 1.0e5;
/// Gaussian profile factor sqrt(pi / (4 ln 2)) relating FWHM to integrated area.
const GAUSS_PROFILE_FACTOR: f64 = 1.064_467_019_431_226_2;
/// Maximum statistical equilibrium fixed-point iterations.
const MAX_EQ_ITERATIONS: usize = 400;
/// Convergence tolerance on fractional level populations.
const POP_CONVERGENCE_TOL: f64 = 1.0e-7;
/// Convergence tolerance on optical depth.
const TAU_CONVERGENCE_TOL: f64 = 1.0e-5;
/// Cache TTL for external bridge probe (60 seconds).
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Hard upper bound for external subprocess probe timeout (<= 3 seconds).
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
/// Explicit identifier for the native solver's analytic collisional rate approximation.
pub const COLLISION_RATE_MODEL_NATIVE: &str = "analytic_lamda_calibrated_approximation";
/// Explicit provenance disclosure for the native solver's collisional rate model.
pub const COLLISION_RATE_PROVENANCE_NOTE: &str = "Analytical Preview (Built-in Rust): uses an analytic LAMDA-calibrated H2 collisional rate approximation rather than state- and temperature-resolved LAMDA tables. Install the managed radex env for upstream pythonradex or export radex.inp / run_despotic.py for exact LAMDA-table radiative transfer.";

/// Canonical BibTeX citations for RADEX and DESPOTIC.
pub const RADEX_DESPOTIC_BIBTEX: &str = r#"@article{vanderTak2007Radex,
  author  = {van der Tak, F. F. S. and Black, J. H. and Sch{\"o}ier, F. L. and Jansen, D. J. and van Dishoeck, E. F.},
  title   = {A computer program for fast non-LTE analysis of interstellar line spectra. With diagnostic plots to interpret observed line intensity ratios},
  journal = {A\&A},
  year    = {2007},
  volume  = {468},
  number  = {2},
  pages   = {627--635},
  doi     = {10.1051/0004-6361:20066820}
}

@article{Krumholz2014Despotic,
  author  = {Krumholz, Mark R.},
  title   = {DESPOTIC - a new software library to Derive the Energetics and SPectra of Optically Thick Interstellar Clouds},
  journal = {MNRAS},
  year    = {2014},
  volume  = {437},
  number  = {2},
  pages   = {1662--1680},
  doi     = {10.1093/mnras/stt2000}
}"#;

// ---------------------------------------------------------------------------
// Enums & Request / Response Types
// ---------------------------------------------------------------------------

/// Supported linear-rotor molecular species.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RadexMolecule {
    #[default]
    Co,
    Hcn,
    HcoPlus,
    Cs,
}

impl RadexMolecule {
    /// Human-readable chemical formula.
    pub fn formula(self) -> &'static str {
        match self {
            Self::Co => "CO",
            Self::Hcn => "HCN",
            Self::HcoPlus => "HCO+",
            Self::Cs => "CS",
        }
    }

    /// LAMDA datafile name used by RADEX (`radex.inp`).
    pub fn lamda_filename(self) -> &'static str {
        match self {
            Self::Co => "co.dat",
            Self::Hcn => "hcn.dat",
            Self::HcoPlus => "hco+.dat",
            Self::Cs => "cs.dat",
        }
    }

    /// DESPOTIC emitter key string.
    pub fn despotic_emitter_name(self) -> &'static str {
        match self {
            Self::Co => "co",
            Self::Hcn => "hcn",
            Self::HcoPlus => "hco+",
            Self::Cs => "cs",
        }
    }

    /// Fiducial molecular abundance relative to H2 for DESPOTIC script export.
    pub fn fiducial_abundance(self) -> f64 {
        match self {
            Self::Co => 1.0e-4,
            Self::Hcn => 2.0e-8,
            Self::HcoPlus => 1.0e-8,
            Self::Cs => 1.0e-8,
        }
    }

    /// Maximum rotational quantum number J_max reported in the canonical observable ladder.
    pub fn j_max(self) -> usize {
        match self {
            Self::Co => 12,
            Self::Hcn => 8,
            Self::HcoPlus => 8,
            Self::Cs => 10,
        }
    }

    /// Dynamically sized internal rotational ladder upper bound for statistical equilibrium
    /// so the partition function remains converged at high kinetic temperatures (up to 2000 K).
    pub fn j_max_for_temperature(self, t_kin_k: f64) -> usize {
        let base = self.j_max();
        let (b0_ghz, _, _, _, _) = self.spec_params();
        let b_k = H_OVER_K * b0_ghz * 1.0e9;
        let target_jj1 = (12.0 * t_kin_k.max(5.0) / b_k.max(0.1)).max(0.0);
        let j_needed = ((-1.0 + (1.0 + 4.0 * target_jj1).sqrt()) * 0.5).ceil() as usize;
        j_needed.clamp(base, 80)
    }

    /// Spectroscopic parameters: (B0_ghz, D0_ghz, dipole_debye, k10_100k_cm3_s, temp_exp).
    fn spec_params(self) -> (f64, f64, f64, f64, f64) {
        match self {
            // CO: LAMDA / Yang et al. (2010)
            Self::Co => (57.635_968, 1.835e-4, 0.110_11, 3.3e-11, 0.25),
            // HCN: LAMDA / Dumouchel et al. (2010)
            Self::Hcn => (44.315_975, 8.72e-5, 2.985, 2.2e-11, 0.20),
            // HCO+: LAMDA / Flower (1999) — ion-neutral Langevin enhancement
            Self::HcoPlus => (44.594_423, 8.28e-5, 3.90, 2.0e-10, 0.15),
            // CS: LAMDA / Lique et al. (2006)
            Self::Cs => (24.495_562, 4.02e-5, 1.958, 4.8e-11, 0.25),
        }
    }
}

/// Escape probability geometry following van der Tak et al. (2007).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RadexGeometry {
    /// Large Velocity Gradient (Sobolev / expanding medium): beta = (1 - exp(-tau)) / tau.
    #[default]
    Lvg,
    /// Expanding uniform sphere (Osterbrock 1974 / RADEX Eq. 19).
    UniformSphere,
    /// Static plane-parallel slab (RADEX Eq. 20): beta = (1 - exp(-3 tau)) / (3 tau).
    PlaneParallelSlab,
}

impl RadexGeometry {
    /// Display name for UI and scripts.
    pub fn label(self) -> &'static str {
        match self {
            Self::Lvg => "LVG (Expanding Velocity Gradient)",
            Self::UniformSphere => "Uniform Expanding Sphere",
            Self::PlaneParallelSlab => "Plane-Parallel Slab",
        }
    }

    /// DESPOTIC `escapeProbGeom` keyword.
    pub fn despotic_geom(self) -> &'static str {
        match self {
            Self::Lvg => "LVG",
            Self::UniformSphere => "sphere",
            Self::PlaneParallelSlab => "slab",
        }
    }
}

/// Single observed SLED transition point uploaded from CSV / FITS / HDF5.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedSledPoint {
    pub j_upper: usize,
    #[serde(default)]
    pub label: Option<String>,
    #[serde(default)]
    pub freq_ghz: Option<f64>,
    #[serde(default)]
    pub flux_cgs: Option<f64>,
    #[serde(default)]
    pub integrated_intensity_k_kms: Option<f64>,
    #[serde(default)]
    pub t_r_k: Option<f64>,
    #[serde(default)]
    pub uncertainty: Option<f64>,
}

/// Per-line residual between an uploaded observed SLED and the RADEX model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedSledResidual {
    pub j_upper: usize,
    pub label: String,
    pub observed: f64,
    pub model: f64,
    pub residual: f64,
    #[serde(default)]
    pub uncertainty: Option<f64>,
}

/// Summary of model-vs-data comparison against an uploaded observed SLED.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedSledComparison {
    pub matched_lines: usize,
    pub quantity: String,
    pub rms_residual: f64,
    #[serde(default)]
    pub reduced_chi2: Option<f64>,
    pub residuals: Vec<ObservedSledResidual>,
}

/// Request payload for `POST /api/toolkits/radex/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RadexRunRequest {
    /// Optional preset identifier (e.g. `gmc_milky_way`, `starburst_ulirg`, `dense_core_hcn`, `highz_smg_z4`).
    pub preset: Option<String>,
    /// Target label used in exported decks (sanitized to `[A-Za-z0-9_-]`).
    pub target_name: String,
    /// Molecular species to solve.
    pub molecule: RadexMolecule,
    /// Escape-probability geometry.
    pub geometry: RadexGeometry,
    /// Kinetic gas temperature T_kin in Kelvin [5, 2000].
    pub t_kin_k: f64,
    /// Log10 molecular hydrogen collider density log10(n_H2 / cm^-3) [1.0, 9.0].
    pub log_n_h2: f64,
    /// Log10 molecular column density log10(N_mol / cm^-2) [10.0, 21.0].
    pub log_col_density: f64,
    /// Line FWHM velocity width dv in km/s [0.1, 200.0].
    pub line_width_kms: f64,
    /// Background radiation temperature T_bg in Kelvin [2.725, 100.0] (e.g. 2.7255*(1+z)).
    pub t_bg_k: f64,
    /// Requested execution mode: `"auto"` | `"upstream"` | `"preview"`.
    #[serde(default)]
    pub engine_mode: Option<String>,
    /// Optional uploaded LAMDA `.dat` file content for real upstream execution.
    #[serde(default)]
    pub lamda_dat_content: Option<String>,
    /// Optional sanitized filename for an uploaded LAMDA `.dat` file.
    #[serde(default)]
    pub lamda_filename: Option<String>,
    /// Optional uploaded observed SLED points for residual / chi-squared comparison.
    #[serde(default)]
    pub observed_sled: Option<Vec<ObservedSledPoint>>,
}

impl Default for RadexRunRequest {
    fn default() -> Self {
        Self::from_preset("gmc_milky_way")
    }
}

impl RadexRunRequest {
    /// Return a calibrated astrophysical preset by ID.
    pub fn from_preset(preset_id: &str) -> Self {
        match preset_id.trim().to_ascii_lowercase().as_str() {
            "starburst_ulirg" => Self {
                preset: Some("starburst_ulirg".to_string()),
                target_name: "Arp220_Nucleus".to_string(),
                molecule: RadexMolecule::Co,
                geometry: RadexGeometry::Lvg,
                t_kin_k: 85.0,
                log_n_h2: 4.3,
                log_col_density: 18.8,
                line_width_kms: 18.0,
                t_bg_k: 2.7255,
                engine_mode: None,
                lamda_dat_content: None,
                lamda_filename: None,
                observed_sled: None,
            },
            "dense_core_hcn" => Self {
                preset: Some("dense_core_hcn".to_string()),
                target_name: "Orion_Dense_Core".to_string(),
                molecule: RadexMolecule::Hcn,
                geometry: RadexGeometry::UniformSphere,
                t_kin_k: 35.0,
                log_n_h2: 5.5,
                log_col_density: 14.5,
                line_width_kms: 3.0,
                t_bg_k: 2.7255,
                engine_mode: None,
                lamda_dat_content: None,
                lamda_filename: None,
                observed_sled: None,
            },
            "highz_smg_z4" => Self {
                preset: Some("highz_smg_z4".to_string()),
                target_name: "SMG_z4_CMB".to_string(),
                molecule: RadexMolecule::Co,
                geometry: RadexGeometry::Lvg,
                t_kin_k: 60.0,
                log_n_h2: 3.8,
                log_col_density: 18.3,
                line_width_kms: 25.0,
                t_bg_k: 13.6275, // 2.7255 * (1 + 4)
                engine_mode: None,
                lamda_dat_content: None,
                lamda_filename: None,
                observed_sled: None,
            },
            _ => Self {
                preset: Some("gmc_milky_way".to_string()),
                target_name: "MW_GMC_Cloud".to_string(),
                molecule: RadexMolecule::Co,
                geometry: RadexGeometry::Lvg,
                t_kin_k: 15.0,
                log_n_h2: 2.7,
                log_col_density: 17.5,
                line_width_kms: 2.5,
                t_bg_k: 2.7255,
                engine_mode: None,
                lamda_dat_content: None,
                lamda_filename: None,
                observed_sled: None,
            },
        }
    }

    /// Sanitize all numeric fields to finite, physically valid ranges and clean identifiers.
    pub fn sanitized(&self) -> Self {
        let clamp_finite = |v: f64, lo: f64, hi: f64, fallback: f64| -> f64 {
            if v.is_finite() {
                v.clamp(lo, hi)
            } else {
                fallback
            }
        };
        Self {
            preset: self.preset.as_deref().map(|s| sanitize_identifier(s, "custom")),
            target_name: sanitize_identifier(&self.target_name, "Molecular_Cloud"),
            molecule: self.molecule,
            geometry: self.geometry,
            t_kin_k: clamp_finite(self.t_kin_k, 5.0, 2000.0, 20.0),
            log_n_h2: clamp_finite(self.log_n_h2, 1.0, 9.0, 3.0),
            log_col_density: clamp_finite(self.log_col_density, 10.0, 21.0, 17.0),
            line_width_kms: clamp_finite(self.line_width_kms, 0.1, 200.0, 2.5),
            t_bg_k: clamp_finite(self.t_bg_k, 2.725, 100.0, 2.7255),
            engine_mode: self
                .engine_mode
                .as_deref()
                .map(|s| s.trim().to_ascii_lowercase())
                .filter(|s| !s.is_empty()),
            lamda_dat_content: self.lamda_dat_content.clone(),
            lamda_filename: self
                .lamda_filename
                .as_deref()
                .map(|s| sanitize_identifier(s, "custom_lamda")),
            observed_sled: self.observed_sled.clone(),
        }
    }
}

/// Per-transition radiative transfer output for J_up -> J_low.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadexTransitionResult {
    pub j_upper: usize,
    pub j_lower: usize,
    pub label: String,
    pub freq_ghz: f64,
    pub wavelength_um: f64,
    pub e_up_k: f64,
    pub einstein_a_s_inv: f64,
    pub n_crit_cm3: f64,
    pub n_eff_cm3: f64,
    pub t_ex_k: f64,
    pub tau: f64,
    pub escape_prob: f64,
    pub t_r_k: f64,
    pub integrated_intensity_k_kms: f64,
    pub surface_flux_cgs: f64,
    pub cooling_rate_erg_s_mol: f64,
    pub pop_upper: f64,
    pub pop_lower: f64,
}

/// Summary diagnostics across the rotational ladder.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadexSummaryMetrics {
    pub molecule: String,
    pub geometry: String,
    pub converged: bool,
    pub iterations: usize,
    pub max_pop_residual: f64,
    pub population_sum: f64,
    pub peak_sled_j_upper: usize,
    pub peak_sled_label: String,
    pub peak_sled_flux_cgs: f64,
    pub peak_t_r_k: f64,
    pub j10_t_ex_k: f64,
    pub j10_tau: f64,
    pub j10_t_r_k: f64,
    pub j10_w_k_kms: f64,
    pub r21_ratio: f64,
    pub r31_ratio: f64,
    pub total_cooling_erg_s_mol: f64,
    pub effective_redshift_cmb: f64,
}

/// Complete response returned by `POST /api/toolkits/radex/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadexRunResponse {
    pub toolkit_id: String,
    pub engine_mode: String,
    #[serde(default)]
    pub engine_used: String,
    #[serde(default)]
    pub engine_label: String,
    #[serde(default)]
    pub upstream_version: Option<String>,
    #[serde(default)]
    pub env_group: Option<String>,
    #[serde(default)]
    pub fallback_reason: Option<String>,
    pub collision_rate_model: String,
    pub provenance_note: String,
    pub config: RadexRunRequest,
    pub summary: RadexSummaryMetrics,
    pub transitions: Vec<RadexTransitionResult>,
    #[serde(default)]
    pub observed_comparison: Option<ObservedSledComparison>,
    pub radex_inp: String,
    pub run_despotic_py: String,
    pub bibtex: String,
}

/// Local external-engine bridge status returned by `GET /api/toolkits/radex/status`.
///
/// Never exposes `sys.executable` or raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadexBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub collision_rate_model: String,
    pub external_available: bool,
    pub radex_available: bool,
    #[serde(default)]
    pub pythonradex_available: bool,
    pub despotic_available: bool,
    pub spectralradex_available: bool,
    #[serde(default)]
    pub pythonradex_version: Option<String>,
    pub despotic_version: Option<String>,
    pub spectralradex_version: Option<String>,
    #[serde(default)]
    pub env_group: Option<String>,
    pub active_mode: String,
    pub install_hint: String,
}

// ---------------------------------------------------------------------------
// Sanitization Helpers
// ---------------------------------------------------------------------------

/// Strictly sanitize an arbitrary string identifier to `[A-Za-z0-9_-]` (max 64 chars)
/// to prevent script/inlist injection in exported `radex.inp` and `run_despotic.py`.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .map(|c| {
            if c.is_ascii_alphanumeric() || c == '_' || c == '-' {
                c
            } else {
                '_'
            }
        })
        .collect();
    let trimmed = cleaned.trim_matches('_');
    let clipped: String = trimmed.chars().take(64).collect();
    if clipped.is_empty() {
        fallback.to_string()
    } else {
        clipped
    }
}

use crate::text_util::sanitize_version_string;

// ---------------------------------------------------------------------------
// Molecular Spectroscopy & Escape Probability Physics
// ---------------------------------------------------------------------------

/// Level energy E_J / k_B in Kelvin for a linear rotor with centrifugal distortion.
pub fn rotational_energy_k(molecule: RadexMolecule, j: usize) -> f64 {
    let (b0_ghz, d0_ghz, _, _, _) = molecule.spec_params();
    let jf = j as f64;
    let jj1 = jf * (jf + 1.0);
    let freq_hz = (b0_ghz * jj1 - d0_ghz * jj1 * jj1) * 1.0e9;
    (H_OVER_K * freq_hz).max(0.0)
}

/// Transition frequency nu_{J -> J-1} in GHz for J >= 1.
pub fn transition_freq_ghz(molecule: RadexMolecule, j_upper: usize) -> f64 {
    let (b0_ghz, d0_ghz, _, _, _) = molecule.spec_params();
    let jf = j_upper as f64;
    (2.0 * b0_ghz * jf - 4.0 * d0_ghz * jf.powi(3)).max(0.1)
}

/// Einstein spontaneous emission coefficient A_{J, J-1} in s^-1.
pub fn einstein_a_linear_rotor(molecule: RadexMolecule, j_upper: usize) -> f64 {
    if j_upper == 0 {
        return 0.0;
    }
    let (_, _, dipole_debye, _, _) = molecule.spec_params();
    let nu_hz = transition_freq_ghz(molecule, j_upper) * 1.0e9;
    let mu_cgs = dipole_debye * DEBYE_TO_CGS;
    let jf = j_upper as f64;
    EINSTEIN_A_PREFACTOR * (nu_hz * nu_hz * nu_hz) * (mu_cgs * mu_cgs) * (jf / (2.0 * jf + 1.0))
}

#[inline]
fn downward_collision_t_scale(t_kin_k: f64, temp_exp: f64) -> f64 {
    let t_norm = t_kin_k.clamp(5.0, 2000.0) * 0.01;
    if (temp_exp - 0.25).abs() < 1.0e-12 {
        t_norm.sqrt().sqrt()
    } else {
        t_norm.powf(temp_exp)
    }
}

#[inline]
fn downward_collision_dj_factor(molecule: RadexMolecule, delta_j: usize) -> f64 {
    match (molecule, delta_j) {
        (RadexMolecule::Co, 1) => 1.0,
        (RadexMolecule::Co, 2) => 1.35,
        (RadexMolecule::Co, _) => 1.4 * (-0.52 * ((delta_j - 1) as f64)).exp(),
        (_, 1) => 1.0,
        (_, 2) => 0.65,
        (_, _) => 0.75 * (-0.60 * ((delta_j - 1) as f64)).exp(),
    }
}

#[inline]
fn downward_collision_j_factor(u: usize) -> f64 {
    ((2.0 * (u as f64) + 1.0) * (1.0 / 3.0)).powf(0.18).min(2.2)
}

/// Analytic LAMDA-calibrated downward collisional rate approximation K_{u -> l}(T_kin)
/// in cm^3 s^-1 with H2 (used by the native Rust solver; exact state- and temperature-resolved
/// LAMDA tables are used when running the exported `radex.inp` / `run_despotic.py` decks).
///
/// Upward rates are computed from exact detailed balance so LTE is guaranteed at high n_H2.
#[cfg(test)]
fn downward_collision_rate(molecule: RadexMolecule, u: usize, l: usize, t_kin_k: f64) -> f64 {
    if u <= l {
        return 0.0;
    }
    let (_, _, _, k10_100k, temp_exp) = molecule.spec_params();
    let t_scale = downward_collision_t_scale(t_kin_k, temp_exp);
    // Exponential drop-off with |Delta J| calibrated to LAMDA H2 collision tables.
    // For homonuclear/near-symmetric CO, Delta J = 2 is slightly enhanced relative to Delta J = 1.
    let dj_factor = downward_collision_dj_factor(molecule, u - l);
    // Mild statistical scaling with J_upper (Yang+10 / Dumouchel+10 trend).
    let j_factor = downward_collision_j_factor(u);
    k10_100k * t_scale * dj_factor * j_factor
}

/// Photon escape probability beta(tau) for the chosen geometry (van der Tak+07 Eqs. 19-21).
///
/// Smoothly uses Taylor expansions near tau = 0 and applies RADEX-style maser saturation
/// (`tau >= -2.0` for LVG / sphere, `3*tau >= -2.0` for plane-parallel slab) so negative
/// optical depths cannot blow up exponentially and destabilize statistical equilibrium.
pub fn escape_probability(geometry: RadexGeometry, tau_raw: f64) -> f64 {
    if !tau_raw.is_finite() {
        return 1.0;
    }
    match geometry {
        RadexGeometry::Lvg => {
            let tau = tau_raw.clamp(-2.0, 1.0e6);
            if tau.abs() < 1.0e-4 {
                1.0 - 0.5 * tau + (tau * tau) / 6.0 - (tau * tau * tau) / 24.0
            } else {
                (1.0 - (-tau).exp()) / tau
            }
        }
        RadexGeometry::UniformSphere => {
            let tau = tau_raw.clamp(-2.0, 1.0e6);
            if tau.abs() < 1.0e-2 {
                1.0 - 0.375 * tau + 0.1 * tau * tau - (tau * tau * tau) / 48.0
            } else {
                let inv_t = 1.0 / tau;
                let inv_t2 = inv_t * inv_t;
                let e = (-tau).exp();
                let val = 1.5 * inv_t * (1.0 - 2.0 * inv_t2 + (2.0 * inv_t + 2.0 * inv_t2) * e);
                val.max(1.0e-12)
            }
        }
        RadexGeometry::PlaneParallelSlab => {
            let x = (3.0 * tau_raw).clamp(-2.0, 3.0e6);
            if x.abs() < 1.0e-4 {
                1.0 - 0.5 * x + (x * x) / 6.0 - (x * x * x) / 24.0
            } else {
                (1.0 - (-x).exp()) / x
            }
        }
    }
}

/// Planck photon occupation number n_gamma = 1 / (exp(h nu / k_B T) - 1).
fn photon_occupation(nu_hz: f64, temp_k: f64) -> f64 {
    if !temp_k.is_finite() || temp_k <= 0.0 {
        return 0.0;
    }
    let x = (H_OVER_K * nu_hz / temp_k).clamp(1.0e-8, 500.0);
    if x > 400.0 {
        0.0
    } else {
        1.0 / x.exp_m1()
    }
}

/// Compute excitation temperature T_ex (K) from statistical-weight population ratio
/// `(n_l * g_u) / (n_u * g_l)` for diagnostic display only.
///
/// Preserves the negative sign for weak population inversions (`-1e-7 < ln(ratio) < 0`)
/// and returns `0.0` when the upper level is completely unpopulated (`ratio -> +inf`).
fn excitation_temperature_from_ratio(t_nu: f64, ratio: f64, t_bg_k: f64) -> f64 {
    if ratio.is_infinite() && ratio.is_sign_positive() {
        return 0.0;
    }
    if ratio > 0.0 && ratio.is_finite() {
        let ln_r = ratio.ln();
        if ln_r.abs() < 1.0e-7 {
            if ln_r < 0.0 {
                -1.0e4
            } else {
                1.0e5
            }
        } else {
            (t_nu / ln_r).clamp(-1.0e4, 1.0e5)
        }
    } else {
        t_bg_k
    }
}

/// Compute background-subtracted radiation temperature T_R (K) directly from level
/// populations and optical depth, preserving exact analytical cancellation of
/// `(J_ex - J_bg) * (1 - exp(-tau))` across `ratio -> 1` (`T_ex -> +-infinity`).
pub fn compute_radiation_temperature_k(
    t_nu: f64,
    tau_coeff: f64,
    tau: f64,
    pop_u: f64,
    pop_l: f64,
    g_ratio: f64,
    j_bg: f64,
) -> f64 {
    let tau_clamped = tau.clamp(-50.0, 50.0);
    let one_minus_e = -(-tau_clamped).exp_m1();
    if pop_u <= 0.0 || !pop_u.is_finite() {
        return -j_bg * one_minus_e;
    }
    let ratio = (pop_l * g_ratio) / pop_u;
    let delta = ratio - 1.0;
    if !delta.is_finite() {
        return -j_bg * one_minus_e;
    }
    let emission_term = if delta.abs() < 1.0e-6 {
        let tau_0 = tau_coeff * pop_u;
        let phi = if tau_clamped.abs() < 1.0e-4 {
            1.0 - 0.5 * tau_clamped + (tau_clamped * tau_clamped) / 6.0
                - (tau_clamped * tau_clamped * tau_clamped) / 24.0
        } else {
            one_minus_e / tau_clamped
        };
        t_nu * tau_0 * phi
    } else {
        let j_ex = t_nu / delta;
        j_ex * one_minus_e
    };
    emission_term - j_bg * one_minus_e
}

/// Compute model-vs-data residuals and optional reduced chi-squared against an uploaded observed SLED.
pub fn compute_observed_sled_comparison(
    transitions: &[RadexTransitionResult],
    observed: &[ObservedSledPoint],
) -> Option<ObservedSledComparison> {
    if observed.is_empty() || transitions.is_empty() {
        return None;
    }
    let mut residuals = Vec::new();
    let mut sum_sq = 0.0_f64;
    let mut chi2_sum = 0.0_f64;
    let mut chi2_count = 0usize;
    let mut quantity = "surface_flux_cgs";

    for obs in observed {
        let Some(tr) = transitions.iter().find(|t| t.j_upper == obs.j_upper) else {
            continue;
        };
        let (obs_val, mod_val, q) = if let Some(f) = obs.flux_cgs.filter(|v| v.is_finite()) {
            (f, tr.surface_flux_cgs, "surface_flux_cgs")
        } else if let Some(w) = obs
            .integrated_intensity_k_kms
            .filter(|v| v.is_finite())
        {
            (w, tr.integrated_intensity_k_kms, "integrated_intensity_k_kms")
        } else if let Some(t_r) = obs.t_r_k.filter(|v| v.is_finite()) {
            (t_r, tr.t_r_k, "t_r_k")
        } else {
            continue;
        };
        quantity = q;
        let diff = obs_val - mod_val;
        sum_sq += diff * diff;
        let unc = obs.uncertainty.filter(|u| u.is_finite() && *u > 0.0);
        if let Some(sigma) = unc {
            let z = diff / sigma;
            chi2_sum += z * z;
            chi2_count += 1;
        }
        residuals.push(ObservedSledResidual {
            j_upper: tr.j_upper,
            label: obs
                .label
                .clone()
                .filter(|s| !s.trim().is_empty())
                .unwrap_or_else(|| tr.label.clone()),
            observed: obs_val,
            model: mod_val,
            residual: diff,
            uncertainty: unc,
        });
    }

    if residuals.is_empty() {
        return None;
    }
    let rms_residual = (sum_sq / (residuals.len() as f64)).sqrt();
    let reduced_chi2 = if chi2_count > 0 {
        Some(chi2_sum / (chi2_count as f64))
    } else {
        None
    };

    Some(ObservedSledComparison {
        matched_lines: residuals.len(),
        quantity: quantity.to_string(),
        rms_residual,
        reduced_chi2,
        residuals,
    })
}

/// Radiation temperature function J_nu(T) = (h nu / k_B) / (exp(h nu / k_B T) - 1) in Kelvin.
fn planck_j_nu_k(nu_hz: f64, temp_k: f64) -> f64 {
    let t_nu = H_OVER_K * nu_hz;
    if !temp_k.is_finite() || temp_k.abs() < 1.0e-6 {
        return 0.0;
    }
    let x = (t_nu / temp_k).clamp(-500.0, 500.0);
    if x > 400.0 {
        0.0
    } else if x.abs() < 1.0e-6 {
        temp_k
    } else {
        t_nu / x.exp_m1()
    }
}

/// In-place Gaussian elimination with partial pivoting on a flat row-major `n x n` matrix.
/// Zero heap allocations per call.
fn solve_linear_system_flat_in_place(n: usize, a: &mut [f64], b: &mut [f64], out: &mut [f64]) -> bool {
    if n == 0 || a.len() != n * n || b.len() != n || out.len() != n {
        return false;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut pivot_val = a[col * n + col].abs();
        for row in (col + 1)..n {
            let v = a[row * n + col].abs();
            if v > pivot_val {
                pivot_val = v;
                pivot_row = row;
            }
        }
        if !pivot_val.is_finite() || pivot_val < 1.0e-30 {
            return false;
        }
        if pivot_row != col {
            let row_a = col * n;
            let row_b = pivot_row * n;
            for k in col..n {
                a.swap(row_a + k, row_b + k);
            }
            b.swap(col, pivot_row);
        }
        let inv_pivot = 1.0 / a[col * n + col];
        let pivot_base = col * n;
        for row in (col + 1)..n {
            let row_base = row * n;
            let factor = a[row_base + col] * inv_pivot;
            if factor == 0.0 {
                continue;
            }
            a[row_base + col] = 0.0;
            for k in (col + 1)..n {
                a[row_base + k] -= factor * a[pivot_base + k];
            }
            b[row] -= factor * b[col];
        }
    }

    for i in (0..n).rev() {
        let row_base = i * n;
        let mut sum = b[i];
        for j in (i + 1)..n {
            sum -= a[row_base + j] * out[j];
        }
        let diag = a[row_base + i];
        if !diag.is_finite() || diag.abs() < 1.0e-30 {
            return false;
        }
        out[i] = sum / diag;
    }
    true
}

/// Compute Boltzmann equilibrium populations at temperature T (used as fallback/init).
fn boltzmann_populations(energies_k: &[f64], weights: &[f64], temp_k: f64) -> Vec<f64> {
    let inv_t = 1.0 / temp_k.max(2.725);
    let mut pops = Vec::with_capacity(energies_k.len());
    let mut z_part = 0.0;
    for (&e_k, &g) in energies_k.iter().zip(weights.iter()) {
        let p = g * (-e_k * inv_t).clamp(-500.0, 0.0).exp();
        pops.push(p);
        z_part += p;
    }
    let inv_z = if z_part > 0.0 { 1.0 / z_part } else { 1.0 };
    for p in &mut pops {
        *p *= inv_z;
    }
    pops
}

// ---------------------------------------------------------------------------
// Main RADEX / DESPOTIC Non-LTE Solver
// ---------------------------------------------------------------------------

/// Run the native Rust RADEX / DESPOTIC non-LTE statistical equilibrium solver
/// (Analytical Preview mode).
pub fn run_radex_studio(raw_req: &RadexRunRequest) -> RadexRunResponse {
    let req = raw_req.sanitized();
    let mol = req.molecule;
    let j_report = mol.j_max();
    let j_solve = mol.j_max_for_temperature(req.t_kin_k);
    let n_levels = j_solve + 1;

    let energies_k: Vec<f64> = (0..n_levels).map(|j| rotational_energy_k(mol, j)).collect();
    let weights: Vec<f64> = (0..n_levels).map(|j| (2 * j + 1) as f64).collect();
    let freqs_ghz: Vec<f64> = (1..=j_solve).map(|j| transition_freq_ghz(mol, j)).collect();
    let a_ul: Vec<f64> = (1..=j_solve)
        .map(|j| einstein_a_linear_rotor(mol, j))
        .collect();
    let n_bg: Vec<f64> = freqs_ghz
        .iter()
        .map(|&f| photon_occupation(f * 1.0e9, req.t_bg_k))
        .collect();

    let n_h2 = 10.0_f64.powf(req.log_n_h2);
    let n_mol = 10.0_f64.powf(req.log_col_density);
    let dv_cms = req.line_width_kms * KM_S_TO_CM_S;

    // Precompute collisional rate matrix C_{i -> j} = n_H2 * K_{i -> j}(T_kin)
    // using exact detailed balance for upward rates, plus base equilibrium matrix and
    // downward rate sums for n_crit (hoisted out of both the fixed-point and output loops).
    let (_, _, _, k10_100k, temp_exp) = mol.spec_params();
    let k10_t_scale = k10_100k * downward_collision_t_scale(req.t_kin_k, temp_exp);
    let inv_t_kin = 1.0 / req.t_kin_k;
    let mut dj_factors = vec![0.0_f64; n_levels];
    for (dj, slot) in dj_factors.iter_mut().enumerate().skip(1) {
        *slot = downward_collision_dj_factor(mol, dj);
    }

    let mut coll_base = vec![0.0_f64; n_levels * n_levels];
    let mut k_down_sums = vec![0.0_f64; n_levels];
    for u in 1..n_levels {
        let u_scale = k10_t_scale * downward_collision_j_factor(u);
        let mut k_sum = 0.0;
        for l in 0..u {
            let k_down = u_scale * dj_factors[u - l];
            k_sum += k_down;
            let de_k = (energies_k[u] - energies_k[l]).max(0.0);
            let k_up =
                k_down * (weights[u] / weights[l]) * (-de_k * inv_t_kin).clamp(-500.0, 0.0).exp();
            let c_ul = n_h2 * k_down;
            let c_lu = n_h2 * k_up;
            // Collisional contribution to statistical equilibrium matrix M:
            // mat[j][i] += coll[i][j]; mat[i][i] -= coll[i][j]
            coll_base[l * n_levels + u] += c_ul;
            coll_base[u * n_levels + u] -= c_ul;
            coll_base[u * n_levels + l] += c_lu;
            coll_base[l * n_levels + l] -= c_lu;
        }
        k_down_sums[u] = k_sum;
    }

    // Hoist loop-invariant radiative and optical-depth coefficients outside fixed-point loop.
    let n_mol_over_gauss_dv = n_mol / (GAUSS_PROFILE_FACTOR * dv_cms);
    let c3_over_8pi = C_LIGHT_CGS_CUBED / (8.0 * std::f64::consts::PI);
    let mut g_ratios = Vec::with_capacity(j_solve);
    let mut r_down_base = Vec::with_capacity(j_solve);
    let mut r_up_base = Vec::with_capacity(j_solve);
    let mut tau_coeffs = Vec::with_capacity(j_solve);
    for idx in 0..j_solve {
        let u = idx + 1;
        let l = idx;
        let g_rat = weights[u] / weights[l];
        let nu_hz = freqs_ghz[idx] * 1.0e9;
        let nu3 = nu_hz * nu_hz * nu_hz;
        g_ratios.push(g_rat);
        r_down_base.push(a_ul[idx] * (1.0 + n_bg[idx]));
        r_up_base.push(a_ul[idx] * g_rat * n_bg[idx]);
        tau_coeffs.push((c3_over_8pi / nu3) * a_ul[idx] * n_mol_over_gauss_dv);
    }

    // Initialize from optically-thin Boltzmann guess between T_bg and T_kin.
    let mut pops = boltzmann_populations(&energies_k, &weights, req.t_bg_k.max(0.5 * req.t_kin_k));
    let mut taus = vec![0.0; j_solve];
    let mut betas = vec![1.0; j_solve];

    // Reusable scratch buffers for zero-allocation fixed-point iterations.
    let mut mat_buf = vec![0.0_f64; n_levels * n_levels];
    let mut rhs_buf = vec![0.0_f64; n_levels];
    let mut x_new = vec![0.0_f64; n_levels];
    let mut prev_dp = vec![0.0_f64; n_levels];
    let mut curr_dp = vec![0.0_f64; n_levels];

    let mut converged = false;
    let mut iterations = 0usize;
    let mut max_pop_residual = 0.0;
    let mut omega = 0.55_f64;
    let mut prev_max_dp = f64::INFINITY;

    for iter in 0..MAX_EQ_ITERATIONS {
        iterations = iter + 1;

        // Start from precomputed collisional equilibrium matrix M x = b
        mat_buf.copy_from_slice(&coll_base);
        rhs_buf.fill(0.0);

        // Add radiative dipole transitions (Delta J = +-1) weighted by escape probability beta(tau).
        for idx in 0..j_solve {
            let u = idx + 1;
            let l = idx;
            let beta = betas[idx];
            let r_down = beta * r_down_base[idx];
            let r_up = beta * r_up_base[idx];

            mat_buf[l * n_levels + u] += r_down;
            mat_buf[u * n_levels + u] -= r_down;

            mat_buf[u * n_levels + l] += r_up;
            mat_buf[l * n_levels + l] -= r_up;
        }

        // Replace row 0 with probability conservation: sum_j x_j = 1.0
        mat_buf[..n_levels].fill(1.0);
        rhs_buf[0] = 1.0;

        if !solve_linear_system_flat_in_place(n_levels, &mut mat_buf, &mut rhs_buf, &mut x_new) {
            let fallback = boltzmann_populations(&energies_k, &weights, req.t_kin_k);
            x_new.copy_from_slice(&fallback);
        }

        // Clamp only negative numerical undershoots at 0.0 (preserving true cold-gas Boltzmann
        // tails down to IEEE f64 subnormals without artificial 1e-30 flooring) and renormalize.
        let mut sum_new = 0.0;
        for v in &mut x_new {
            if !v.is_finite() || *v < 0.0 {
                *v = 0.0;
            }
            sum_new += *v;
        }
        if sum_new > 0.0 {
            let inv_sum = 1.0 / sum_new;
            for v in &mut x_new {
                *v *= inv_sum;
            }
        }

        // Measure raw fixed-point residual and detect 2-cycle oscillations (dot < 0).
        let mut max_raw_dp = 0.0_f64;
        let mut dot = 0.0_f64;
        for i in 0..n_levels {
            let dp = x_new[i] - pops[i];
            curr_dp[i] = dp;
            max_raw_dp = max_raw_dp.max(dp.abs());
            dot += dp * prev_dp[i];
        }

        let step_omega = if iter == 0 {
            1.0
        } else {
            if iter >= 2 && dot < 0.0 {
                // Direction reversal indicates Picard 2-cycle oscillation; damp aggressively.
                omega = (omega * 0.60).max(0.05);
            } else if iter >= 2 && dot > 0.0 && max_raw_dp < prev_max_dp {
                omega = (omega * 1.05).min(0.70);
            }
            omega
        };
        prev_dp.copy_from_slice(&curr_dp);
        prev_max_dp = max_raw_dp;

        let one_minus_omega = 1.0 - step_omega;
        let mut renorm = 0.0_f64;
        for i in 0..n_levels {
            let next_p = (one_minus_omega * pops[i] + step_omega * x_new[i]).max(0.0);
            pops[i] = next_p;
            renorm += next_p;
        }
        if renorm > 0.0 {
            let inv_renorm = 1.0 / renorm;
            for p in &mut pops {
                *p *= inv_renorm;
            }
        }

        // Update optical depths (with RADEX maser saturation floor tau >= -2.0) and escape probs.
        let mut max_dtau = 0.0_f64;
        for idx in 0..j_solve {
            let u = idx + 1;
            let l = idx;
            let tau_new = (tau_coeffs[idx] * (pops[l] * g_ratios[idx] - pops[u])).clamp(-2.0, 1.0e6);
            max_dtau = max_dtau.max((tau_new - taus[idx]).abs() / (1.0 + taus[idx].abs()));
            taus[idx] = tau_new;
            betas[idx] = escape_probability(req.geometry, tau_new);
        }

        max_pop_residual = max_raw_dp;
        if iter > 0 && max_raw_dp < POP_CONVERGENCE_TOL && max_dtau < TAU_CONVERGENCE_TOL {
            converged = true;
            break;
        }
    }

    // Build per-transition diagnostic outputs for canonical observable ladder (1..=j_report)
    // and accumulate total cooling across all solved levels (1..=j_solve).
    let mut transitions = Vec::with_capacity(j_report);
    let mut total_cooling = 0.0_f64;
    let mut peak_sled_j = 1usize;
    let mut peak_sled_flux = -1.0_f64;
    let mut peak_t_r = f64::NEG_INFINITY;
    let w_prefactor = GAUSS_PROFILE_FACTOR * req.line_width_kms;
    let flux_prefactor =
        (2.0 * std::f64::consts::PI * K_BOLTZ_CGS / C_LIGHT_CGS_CUBED) * GAUSS_PROFILE_FACTOR * dv_cms;

    for idx in 0..j_solve {
        let u = idx + 1;
        let l = idx;
        let freq_ghz = freqs_ghz[idx];
        let nu_hz = freq_ghz * 1.0e9;
        let pop_u = pops[u];
        let pop_l = pops[l];
        let beta = betas[idx];

        // DESPOTIC Eq. 4 net radiative cooling rate per molecule (erg s^-1 mol^-1):
        let cooling_rate = H_PLANCK_CGS
            * nu_hz
            * a_ul[idx]
            * beta
            * (pop_u * (1.0 + n_bg[idx]) - pop_l * g_ratios[idx] * n_bg[idx]);
        total_cooling += cooling_rate;

        if idx >= j_report {
            continue;
        }

        let wavelength_um = (C_LIGHT_CGS / nu_hz) * 1.0e4;
        let t_nu = H_OVER_K * nu_hz;

        let ratio = if pop_u > 0.0 {
            (pop_l * weights[u]) / (pop_u * weights[l])
        } else if pop_l > 0.0 {
            f64::INFINITY
        } else {
            f64::NAN
        };
        let t_ex_k = excitation_temperature_from_ratio(t_nu, ratio, req.t_bg_k);

        let tau = taus[idx];
        let j_bg = planck_j_nu_k(nu_hz, req.t_bg_k);
        let t_r_k = compute_radiation_temperature_k(
            t_nu,
            tau_coeffs[idx],
            tau,
            pop_u,
            pop_l,
            g_ratios[idx],
            j_bg,
        );
        let w_k_kms = w_prefactor * t_r_k;

        // Surface flux in erg s^-1 cm^-2 (van der Tak+07 Eq. 25):
        // F = (2 pi k_B nu^3 / c^3) * 1.0645 * dv_cms * T_R
        let surface_flux_cgs = flux_prefactor * (nu_hz * nu_hz * nu_hz) * t_r_k;

        // Critical density n_crit = A_ul / sum_{k < u} K_{u -> k}(T_kin)
        let k_down_sum = k_down_sums[u];
        let n_crit_cm3 = if k_down_sum > 0.0 {
            a_ul[idx] / k_down_sum
        } else {
            0.0
        };
        let n_eff_cm3 = beta * n_crit_cm3;

        if surface_flux_cgs > peak_sled_flux {
            peak_sled_flux = surface_flux_cgs;
            peak_sled_j = u;
        }
        if t_r_k > peak_t_r {
            peak_t_r = t_r_k;
        }

        transitions.push(RadexTransitionResult {
            j_upper: u,
            j_lower: l,
            label: format!("J={u}-{l}"),
            freq_ghz,
            wavelength_um,
            e_up_k: energies_k[u],
            einstein_a_s_inv: a_ul[idx],
            n_crit_cm3,
            n_eff_cm3,
            t_ex_k,
            tau,
            escape_prob: beta,
            t_r_k,
            integrated_intensity_k_kms: w_k_kms,
            surface_flux_cgs,
            cooling_rate_erg_s_mol: cooling_rate,
            pop_upper: pop_u,
            pop_lower: pop_l,
        });
    }

    let j10 = &transitions[0];
    let r21_ratio = if transitions.len() >= 2 && j10.integrated_intensity_k_kms.abs() > 1.0e-12 {
        transitions[1].integrated_intensity_k_kms / j10.integrated_intensity_k_kms
    } else {
        0.0
    };
    let r31_ratio = if transitions.len() >= 3 && j10.integrated_intensity_k_kms.abs() > 1.0e-12 {
        transitions[2].integrated_intensity_k_kms / j10.integrated_intensity_k_kms
    } else {
        0.0
    };
    let effective_redshift_cmb = ((req.t_bg_k / 2.7255) - 1.0).max(0.0);
    let population_sum: f64 = pops.iter().sum();

    let summary = RadexSummaryMetrics {
        molecule: mol.formula().to_string(),
        geometry: req.geometry.label().to_string(),
        converged,
        iterations,
        max_pop_residual,
        population_sum,
        peak_sled_j_upper: peak_sled_j,
        peak_sled_label: format!("{} J={}-{}", mol.formula(), peak_sled_j, peak_sled_j - 1),
        peak_sled_flux_cgs: peak_sled_flux.max(0.0),
        peak_t_r_k: if peak_t_r.is_finite() { peak_t_r } else { 0.0 },
        j10_t_ex_k: j10.t_ex_k,
        j10_tau: j10.tau,
        j10_t_r_k: j10.t_r_k,
        j10_w_k_kms: j10.integrated_intensity_k_kms,
        r21_ratio,
        r31_ratio,
        total_cooling_erg_s_mol: total_cooling,
        effective_redshift_cmb,
    };

    let observed_comparison = req
        .observed_sled
        .as_deref()
        .and_then(|obs| compute_observed_sled_comparison(&transitions, obs));

    let radex_inp = generate_radex_inp(&req);
    let run_despotic_py = generate_run_despotic_py(&req);

    RadexRunResponse {
        toolkit_id: "radex".to_string(),
        engine_mode: "analytical_preview".to_string(),
        engine_used: "builtin_rust".to_string(),
        engine_label: "Analytical Preview (Built-in Rust)".to_string(),
        upstream_version: None,
        env_group: None,
        fallback_reason: None,
        collision_rate_model: COLLISION_RATE_MODEL_NATIVE.to_string(),
        provenance_note: COLLISION_RATE_PROVENANCE_NOTE.to_string(),
        config: req,
        summary,
        transitions,
        observed_comparison,
        radex_inp,
        run_despotic_py,
        bibtex: RADEX_DESPOTIC_BIBTEX.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Reproducible Script & Input Deck Exporters
// ---------------------------------------------------------------------------

/// Generate a sanitized canonical `radex.inp` file for van der Tak et al. (2007) RADEX.
pub fn generate_radex_inp(raw_req: &RadexRunRequest) -> String {
    let req = raw_req.sanitized();
    let target = sanitize_identifier(&req.target_name, "Molecular_Cloud");
    let mol = req.molecule;
    let f_min = (transition_freq_ghz(mol, 1) * 0.8).max(10.0);
    let f_max = transition_freq_ghz(mol, mol.j_max()) * 1.05;
    let n_h2 = 10.0_f64.powf(req.log_n_h2);
    let n_mol = 10.0_f64.powf(req.log_col_density);

    format!(
        "{lamda}\n\
         {target}_radex.out\n\
         {f_min:.1} {f_max:.1}\n\
         {t_kin:.2}\n\
         1\n\
         H2\n\
         {n_h2:.4e}\n\
         {t_bg:.4}\n\
         {n_mol:.4e}\n\
         {dv:.3}\n\
         0\n",
        lamda = mol.lamda_filename(),
        target = target,
        f_min = f_min,
        f_max = f_max,
        t_kin = req.t_kin_k,
        n_h2 = n_h2,
        t_bg = req.t_bg_k,
        n_mol = n_mol,
        dv = req.line_width_kms,
    )
}

/// Generate a sanitized reproducible `run_despotic.py` script for Krumholz (2014) DESPOTIC.
pub fn generate_run_despotic_py(raw_req: &RadexRunRequest) -> String {
    let req = raw_req.sanitized();
    let target = sanitize_identifier(&req.target_name, "Molecular_Cloud");
    let mol = req.molecule;
    let n_h2 = 10.0_f64.powf(req.log_n_h2);
    let n_mol = 10.0_f64.powf(req.log_col_density);
    let x_mol = mol.fiducial_abundance();
    let n_h_col = n_mol / x_mol;
    // Convert FWHM km/s to 1D velocity dispersion sigma_NT in cm/s: sigma = FWHM / 2.35482
    let sigma_nt_cms = (req.line_width_kms * KM_S_TO_CM_S) / 2.354_820_045;

    format!(
        "#!/usr/bin/env python3\n\
         \"\"\"Reproducible DESPOTIC non-LTE molecular line RT script (Krumholz 2014).\n\
         Generated by HaloSight RADEX / DESPOTIC Dual-Engine Studio.\n\
         Target: {target} | Species: {formula} | Geometry: {geom}\n\
         \"\"\"\n\
         \n\
         from despotic import cloud\n\
         \n\
         c = cloud()\n\
         c.nH = {n_h:.4e}          # Total H nuclei density (cm^-3)\n\
         c.colDen = {n_h_col:.4e}   # Total H column density (cm^-2)\n\
         c.sigmaNT = {sigma:.4e}   # Non-thermal 1D velocity dispersion (cm/s)\n\
         c.Tg = {t_kin:.2}         # Kinetic gas temperature (K)\n\
         c.rad.TCMB = {t_bg:.4}    # Background CMB temperature (K)\n\
         c.comp.xoH2 = 0.1         # Ortho-H2 fraction\n\
         c.comp.xpH2 = 0.4         # Para-H2 fraction\n\
         c.comp.xHe = 0.1          # Helium fraction\n\
         \n\
         c.addEmitter(\"{emitter}\", {x_mol:.3e})\n\
         lines = c.lineLum(\"{emitter}\", escapeProbGeom=\"{geom}\")\n\
         \n\
         print(f\"Target: {target} ({formula}, {geom})\")\n\
         print(f\"{{'Trans':<10}} {{'Freq(GHz)':>10}} {{'Tex(K)':>9}} {{'tau':>9}} {{'W(K km/s)':>11}}\")\n\
         for idx, ln in enumerate(lines[:{j_max}], start=1):\n\
             freq_ghz = ln['freq'] / 1e9\n\
             print(f\"J={{idx}}-{{idx-1:<5}} {{freq_ghz:10.3f}} {{ln['Tex']:9.2f}} {{ln['tau']:9.3f}} {{ln['intTB']:11.3f}}\")\n",
        target = target,
        formula = mol.formula(),
        geom = req.geometry.despotic_geom(),
        n_h = 2.0 * n_h2,
        n_h_col = n_h_col,
        sigma = sigma_nt_cms,
        t_kin = req.t_kin_k,
        t_bg = req.t_bg_k,
        emitter = mol.despotic_emitter_name(),
        x_mol = x_mol,
        j_max = mol.j_max(),
    )
}

// ---------------------------------------------------------------------------
// Cached, Bounded-Timeout Local External-Engine Bridge Detector
// ---------------------------------------------------------------------------

/// Execute a fixed, read-only command with a hard timeout (<= 3s), killing and
/// reaping the child process if it exceeds the deadline.
fn run_bounded_probe(program: &str, args: &[&str], timeout: Duration) -> Option<String> {
    let mut cmd = Command::new(program);
    cmd.args(args);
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
    String::from_utf8(output.stdout).ok()
}

/// Probe whether a Fortran `radex` binary is executable without passing `--version`
/// (Fortran RADEX has no `--version` flag and exits non-zero on EOF).
pub fn probe_radex_binary(program: &str, timeout: Duration) -> bool {
    let mut cmd = Command::new(program);
    let deadline = Instant::now() + timeout;
    match crate::subprocess_probe::run_bounded_command_until_with_stdin(
        &mut cmd,
        Some(b"\n".to_vec()),
        deadline,
        4096,
        4096,
    ) {
        Ok(output) => {
            output.status.success() || !output.stdout.is_empty() || !output.stderr.is_empty()
        }
        Err(_) => false,
    }
}

/// Python probe run in the toolkit env. A raw literal: `\` line continuations in a normal literal
/// strip the indentation Python needs.
pub const RADEX_PROBE_SCRIPT: &str = r#"import importlib.util as u, json, sys
_out = sys.stdout
sys.stdout = sys.stderr
out = {'pythonradex': None, 'despotic': None, 'spectralradex': None}
for pkg in ('pythonradex', 'despotic', 'spectralradex'):
    if u.find_spec(pkg) is not None:
        try:
            import importlib.metadata as md
            out[pkg] = md.version(pkg)
        except Exception:
            out[pkg] = 'installed'
_out.write(json.dumps(out) + '\n')
_out.flush()
"#;

/// Probe local `radex` binary and Python `pythonradex` / `despotic` / `spectralradex` packages
/// using an explicit Python executable (or `CGS_PYTHON` / `python3`) and optional `radex` binary path.
///
/// Never exposes `sys.executable` or any host filesystem paths in the returned status.
pub fn detect_radex_bridge_with_python(
    python_exe: Option<&str>,
    env_group: Option<&str>,
    radex_bin: Option<&str>,
) -> RadexBridgeStatus {
    let radex_program = radex_bin.unwrap_or("radex");
    let radex_available = probe_radex_binary(radex_program, PROBE_TIMEOUT);

    let resolved_python: String = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            std::env::var("CGS_PYTHON")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        })
        .unwrap_or_else(|| "python3".to_string());

    let probe_script = RADEX_PROBE_SCRIPT;

    let mut pythonradex_version = None;
    let mut despotic_version = None;
    let mut spectralradex_version = None;

    if let Some(stdout) = run_bounded_probe(&resolved_python, &["-c", probe_script], PROBE_TIMEOUT)
    {
        if let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
            pythonradex_version = v
                .get("pythonradex")
                .and_then(|x| x.as_str())
                .and_then(sanitize_version_string);
            despotic_version = v
                .get("despotic")
                .and_then(|x| x.as_str())
                .and_then(sanitize_version_string);
            spectralradex_version = v
                .get("spectralradex")
                .and_then(|x| x.as_str())
                .and_then(sanitize_version_string);
        }
    }

    let pythonradex_available = pythonradex_version.is_some();
    let despotic_available = despotic_version.is_some();
    let spectralradex_available = spectralradex_version.is_some();
    let external_available =
        radex_available || pythonradex_available || despotic_available || spectralradex_available;
    let active_mode = if external_available {
        "upstream_ready".to_string()
    } else {
        "analytical_preview".to_string()
    };

    RadexBridgeStatus {
        toolkit_id: "radex".to_string(),
        native_engine: "cgs-core::radex_toolkit".to_string(),
        collision_rate_model: COLLISION_RATE_MODEL_NATIVE.to_string(),
        external_available,
        radex_available,
        pythonradex_available,
        despotic_available,
        spectralradex_available,
        pythonradex_version,
        despotic_version,
        spectralradex_version,
        env_group: env_group.map(ToOwned::to_owned),
        active_mode,
        install_hint: "Install the managed radex uv env (or pip install pythonradex)".to_string(),
    }
}

/// Probe local `radex` binary and Python `pythonradex` / `despotic` / `spectralradex` packages.
///
/// Results are cached for 60 seconds and bounded to <= 3s per probe. Honors `CGS_PYTHON` and
/// never exposes `sys.executable` or any host filesystem paths.
pub fn detect_radex_bridge() -> RadexBridgeStatus {
    static CACHE: OnceLock<Mutex<Option<(Instant, String, RadexBridgeStatus)>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));
    let cache_key = std::env::var("CGS_PYTHON").unwrap_or_default();

    if let Ok(guard) = lock.lock() {
        if let Some((ts, ref key, ref cached)) = *guard {
            if ts.elapsed() < PROBE_CACHE_TTL && *key == cache_key {
                return cached.clone();
            }
        }
    }

    let status = detect_radex_bridge_with_python(None, None, None);

    if let Ok(mut guard) = lock.lock() {
        *guard = Some((Instant::now(), cache_key, status.clone()));
    }
    status
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn probe_script_is_valid_python() {
        let ok = std::process::Command::new("python3")
            .args(["-c", "import ast,sys; ast.parse(sys.argv[1])", RADEX_PROBE_SCRIPT])
            .output();
        if let Ok(o) = ok {
            assert!(o.status.success(), "{}", String::from_utf8_lossy(&o.stderr));
        }
    }

    #[test]
    fn test_lte_high_density_limit_converges_to_tkin() {
        let req = RadexRunRequest {
            molecule: RadexMolecule::Co,
            geometry: RadexGeometry::Lvg,
            t_kin_k: 50.0,
            log_n_h2: 8.0, // Far above n_crit for all CO J=1-0..12-11
            log_col_density: 15.0,
            line_width_kms: 3.0,
            t_bg_k: 2.7255,
            ..Default::default()
        };
        let res = run_radex_studio(&req);
        assert!(res.summary.converged, "LTE model must converge");
        assert!(
            (res.summary.population_sum - 1.0).abs() < 1.0e-9,
            "Populations must sum to 1.0"
        );
        for tr in &res.transitions {
            assert!(
                (tr.t_ex_k - 50.0).abs() < 0.5,
                "Expected T_ex -> T_kin=50 K in high-density LTE limit for {}, got {:.3} K",
                tr.label,
                tr.t_ex_k
            );
        }
    }

    #[test]
    fn test_cmb_equilibrium_zero_net_cooling_and_zero_tr() {
        // When T_kin == T_bg, detailed balance + radiation equilibrium forces T_ex == T_bg,
        // T_R == 0, and net radiative cooling == 0 identically.
        let req = RadexRunRequest {
            molecule: RadexMolecule::Co,
            geometry: RadexGeometry::Lvg,
            t_kin_k: 10.0,
            log_n_h2: 4.0,
            log_col_density: 17.5,
            line_width_kms: 2.0,
            t_bg_k: 10.0,
            ..Default::default()
        };
        let res = run_radex_studio(&req);
        assert!(res.summary.converged);
        for tr in &res.transitions {
            assert!(
                (tr.t_ex_k - 10.0).abs() < 1.0e-3,
                "T_ex must equal T_bg=T_kin for {}, got {:.5}",
                tr.label,
                tr.t_ex_k
            );
            assert!(
                tr.t_r_k.abs() < 1.0e-3,
                "Background-subtracted T_R must vanish when T_kin == T_bg for {}, got {:.5}",
                tr.label,
                tr.t_r_k
            );
        }
        assert!(
            res.summary.total_cooling_erg_s_mol.abs() < 1.0e-22,
            "Net cooling must vanish at T_kin == T_bg, got {:e}",
            res.summary.total_cooling_erg_s_mol
        );
    }

    #[test]
    fn test_escape_probability_limits_and_monotonicity() {
        for geom in [
            RadexGeometry::Lvg,
            RadexGeometry::UniformSphere,
            RadexGeometry::PlaneParallelSlab,
        ] {
            let b0 = escape_probability(geom, 0.0);
            let b_tiny = escape_probability(geom, 1.0e-7);
            let b_one = escape_probability(geom, 1.0);
            let b_thick = escape_probability(geom, 100.0);

            assert!((b0 - 1.0).abs() < 1.0e-12, "beta(0) must be 1 for {geom:?}");
            assert!((b_tiny - 1.0).abs() < 1.0e-5, "beta(1e-7) ~ 1 for {geom:?}");
            assert!(b_one > 0.0 && b_one < 1.0, "0 < beta(1) < 1 for {geom:?}");
            assert!(
                b_thick < b_one && b_thick > 0.0,
                "beta must decrease monotonically with tau for {geom:?}"
            );
        }
    }

    #[test]
    fn test_starburst_sled_peaks_higher_than_cold_gmc() {
        let gmc = run_radex_studio(&RadexRunRequest::from_preset("gmc_milky_way"));
        let ulirg = run_radex_studio(&RadexRunRequest::from_preset("starburst_ulirg"));

        assert_eq!(gmc.transitions.len(), 12);
        assert_eq!(ulirg.transitions.len(), 12);
        assert!(
            ulirg.summary.peak_sled_j_upper > gmc.summary.peak_sled_j_upper,
            "Warm dense ULIRG CO SLED peak (J={}) must exceed cold GMC peak (J={})",
            ulirg.summary.peak_sled_j_upper,
            gmc.summary.peak_sled_j_upper
        );
        assert!(
            ulirg.summary.total_cooling_erg_s_mol > gmc.summary.total_cooling_erg_s_mol,
            "ULIRG molecular cooling must exceed cold GMC cooling"
        );
    }

    #[test]
    fn test_all_four_molecules_spectroscopy_and_critical_densities() {
        // CO J=1-0 ~ 115.271 GHz, HCN J=1-0 ~ 88.632 GHz, HCO+ J=1-0 ~ 89.189 GHz, CS J=1-0 ~ 48.991 GHz
        assert!((transition_freq_ghz(RadexMolecule::Co, 1) - 115.271).abs() < 0.01);
        assert!((transition_freq_ghz(RadexMolecule::Hcn, 1) - 88.632).abs() < 0.01);
        assert!((transition_freq_ghz(RadexMolecule::HcoPlus, 1) - 89.189).abs() < 0.01);
        assert!((transition_freq_ghz(RadexMolecule::Cs, 1) - 48.991).abs() < 0.01);

        let co = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Co,
            ..Default::default()
        });
        let hcn = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Hcn,
            ..Default::default()
        });
        let hcop = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::HcoPlus,
            ..Default::default()
        });
        let cs = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Cs,
            ..Default::default()
        });

        // HCN J=1-0 critical density (~1e6) must be orders of magnitude higher than CO J=1-0 (~2e3).
        assert!(hcn.transitions[0].n_crit_cm3 > 100.0 * co.transitions[0].n_crit_cm3);
        // HCO+ has lower n_crit than HCN due to ion-neutral Langevin collision rate.
        assert!(hcop.transitions[0].n_crit_cm3 < hcn.transitions[0].n_crit_cm3);
        assert_eq!(cs.transitions.len(), 10);
    }

    #[test]
    fn test_nan_inf_clamping_and_script_injection_sanitization() {
        let hostile = RadexRunRequest {
            preset: Some("bad; rm -rf /".to_string()),
            target_name: "cloud\"; import os; os.system('id') #".to_string(),
            molecule: RadexMolecule::Co,
            geometry: RadexGeometry::PlaneParallelSlab,
            t_kin_k: f64::NAN,
            log_n_h2: f64::INFINITY,
            log_col_density: f64::NEG_INFINITY,
            line_width_kms: -5.0,
            t_bg_k: f64::NAN,
            ..Default::default()
        };
        let res = run_radex_studio(&hostile);

        assert!(res.summary.population_sum.is_finite());
        assert!(res.summary.j10_t_ex_k.is_finite());
        assert!(res.summary.j10_tau.is_finite());
        assert!(res.summary.total_cooling_erg_s_mol.is_finite());
        for tr in &res.transitions {
            assert!(tr.t_ex_k.is_finite());
            assert!(tr.tau.is_finite());
            assert!(tr.t_r_k.is_finite());
            assert!(tr.surface_flux_cgs.is_finite());
            assert!(tr.cooling_rate_erg_s_mol.is_finite());
        }

        // Verify zero script injection in exported Python & radex.inp
        assert!(!res.run_despotic_py.contains("os.system"));
        assert!(!res.run_despotic_py.contains("rm -rf"));
        assert!(!res.radex_inp.contains("os.system"));
        assert!(res.radex_inp.contains("co.dat"));
        assert!(res.bibtex.contains("vanderTak2007Radex"));
        assert!(res.bibtex.contains("Krumholz2014Despotic"));
    }

    #[test]
    fn test_bridge_probe_is_cached_and_leaks_no_host_paths() {
        let status = detect_radex_bridge();
        assert_eq!(status.toolkit_id, "radex");
        assert_eq!(status.native_engine, "cgs-core::radex_toolkit");
        assert!(!status.active_mode.is_empty());
        let serialized = serde_json::to_string(&status).expect("serialize bridge status");
        assert!(
            !serialized.contains("/usr/") && !serialized.contains("/home/"),
            "Bridge status must never expose host filesystem paths: {serialized}"
        );
        assert_eq!(status.collision_rate_model, COLLISION_RATE_MODEL_NATIVE);
    }

    #[test]
    fn test_weak_population_inversion_preserves_negative_tex_and_maser_emission() {
        let nu_hz = transition_freq_ghz(RadexMolecule::Co, 1) * 1.0e9;
        let t_nu = H_OVER_K * nu_hz;
        let t_bg_k = 2.7255;

        // Weak population inversion: -1e-7 < ln(ratio) < 0
        let ratio_weak_inv = (-5.0e-8_f64).exp();
        let t_ex_inv = excitation_temperature_from_ratio(t_nu, ratio_weak_inv, t_bg_k);
        assert!(
            t_ex_inv < 0.0,
            "Weak population inversion must yield negative T_ex, got {t_ex_inv}"
        );
        assert_eq!(t_ex_inv, -1.0e4);

        // Combined with negative optical depth (tau < 0), emergent T_R must be positive (maser emission)
        let tau_maser = -0.25_f64;
        let j_ex = planck_j_nu_k(nu_hz, t_ex_inv);
        let j_bg = planck_j_nu_k(nu_hz, t_bg_k);
        let one_minus_e = -(-tau_maser).clamp(-50.0, 50.0).exp_m1();
        let t_r_maser = (j_ex - j_bg) * one_minus_e;
        assert!(
            t_r_maser > 0.0,
            "Weak inversion with tau < 0 must produce positive maser emission T_R, got {t_r_maser}"
        );

        // Non-inverted near-zero branch (0 <= ln(ratio) < 1e-7) must stay positive
        let ratio_weak_pos = (5.0e-8_f64).exp();
        let t_ex_pos = excitation_temperature_from_ratio(t_nu, ratio_weak_pos, t_bg_k);
        assert_eq!(t_ex_pos, 1.0e5);
    }

    #[test]
    fn test_provenance_metadata_discloses_analytic_lamda_approximation() {
        let res = run_radex_studio(&RadexRunRequest::default());
        assert_eq!(res.collision_rate_model, COLLISION_RATE_MODEL_NATIVE);
        assert!(
            res.provenance_note.contains("analytic LAMDA-calibrated"),
            "Provenance note must disclose analytic LAMDA approximation: {}",
            res.provenance_note
        );
        assert!(
            res.provenance_note.contains("radex.inp")
                && res.provenance_note.contains("run_despotic.py"),
            "Provenance note must point to exported decks for exact LAMDA runs"
        );
    }

    #[test]
    fn wave97b_radex_golden_parity() {
        // 1. Einstein A and downward collisional rate parity vs naive powf / powi formulas
        for mol in [
            RadexMolecule::Co,
            RadexMolecule::Hcn,
            RadexMolecule::HcoPlus,
            RadexMolecule::Cs,
        ] {
            let (_, _, dipole_debye, k10_100k, temp_exp) = mol.spec_params();
            for j_up in 1..=mol.j_max() {
                let fast_a = einstein_a_linear_rotor(mol, j_up);
                let nu_hz = transition_freq_ghz(mol, j_up) * 1.0e9;
                let mu_cgs = dipole_debye * DEBYE_TO_CGS;
                let jf = j_up as f64;
                let ref_a = (64.0 * std::f64::consts::PI.powi(4)
                    / (3.0 * H_PLANCK_CGS * C_LIGHT_CGS.powi(3)))
                    * nu_hz.powi(3)
                    * mu_cgs
                    * mu_cgs
                    * (jf / (2.0 * jf + 1.0));
                assert!(
                    (fast_a - ref_a).abs() / ref_a.abs().max(1e-30) <= 1.0e-12,
                    "Einstein A mismatch for {mol:?} J={j_up}"
                );

                for &t_kin in &[15.0_f64, 85.0, 300.0] {
                    let mut sum_ref = 0.0;
                    for l in 0..j_up {
                        let fast_k = downward_collision_rate(mol, j_up, l, t_kin);
                        let dj = (j_up - l) as f64;
                        let dj_fac = match (mol, j_up - l) {
                            (RadexMolecule::Co, 1) => 1.0,
                            (RadexMolecule::Co, 2) => 1.35,
                            (RadexMolecule::Co, _) => 1.4 * (-0.52 * (dj - 1.0)).exp(),
                            (_, 1) => 1.0,
                            (_, 2) => 0.65,
                            (_, _) => 0.75 * (-0.60 * (dj - 1.0)).exp(),
                        };
                        let ref_k = k10_100k
                            * (t_kin.clamp(5.0, 2000.0) / 100.0).powf(temp_exp)
                            * dj_fac
                            * ((2.0 * (j_up as f64) + 1.0) / 3.0).powf(0.18).min(2.2);
                        assert!(
                            (fast_k - ref_k).abs() / ref_k.abs().max(1e-30) <= 1.0e-12,
                            "k_down mismatch for {mol:?} ({j_up}->{l}) at T={t_kin}"
                        );
                        sum_ref += ref_k;
                    }
                    assert!(sum_ref > 0.0);
                }
            }
        }

        // 2. Flat in-place linear solver parity vs math_util::solve_linear_system
        let mat_2d = vec![
            vec![1.0, 1.0, 1.0, 1.0],
            vec![0.4, -1.2, 0.5, 0.1],
            vec![0.2, 0.7, -1.5, 0.3],
            vec![0.1, 0.2, 0.8, -1.1],
        ];
        let rhs_1d = vec![1.0, 0.0, 0.0, 0.0];
        let ref_sol = crate::math_util::solve_linear_system(mat_2d.clone(), rhs_1d.clone())
            .expect("reference solver must succeed");
        let mut flat: Vec<f64> = mat_2d.into_iter().flatten().collect();
        let mut rhs = rhs_1d;
        let mut out = vec![0.0_f64; 4];
        assert!(solve_linear_system_flat_in_place(4, &mut flat, &mut rhs, &mut out));
        for i in 0..4 {
            assert!(
                (out[i] - ref_sol[i]).abs() / ref_sol[i].abs().max(1e-12) <= 1.0e-12,
                "flat solver mismatch at {i}: {} vs {}",
                out[i],
                ref_sol[i]
            );
        }

        // 3. Full run_radex_studio n_crit parity against direct sum
        let req = RadexRunRequest::from_preset("starburst_ulirg");
        let res = run_radex_studio(&req);
        assert!(res.summary.converged);
        for tr in &res.transitions {
            let k_sum: f64 = (0..tr.j_upper)
                .map(|l| downward_collision_rate(req.molecule, tr.j_upper, l, req.t_kin_k))
                .sum();
            let ref_ncrit = tr.einstein_a_s_inv / k_sum;
            assert!(
                (tr.n_crit_cm3 - ref_ncrit).abs() / ref_ncrit.abs().max(1e-30) <= 1.0e-12,
                "n_crit mismatch for {}",
                tr.label
            );
        }
    }

    #[test]
    fn r12_picard_solver_converges_across_full_432_point_grid_and_maser_cases() {
        // Explicit audit repro cases that previously entered permanent 2-cycle oscillation
        let repro_cases = [
            RadexRunRequest {
                molecule: RadexMolecule::Co,
                geometry: RadexGeometry::PlaneParallelSlab,
                t_kin_k: 150.0,
                log_n_h2: 2.0,
                log_col_density: 17.0,
                line_width_kms: 2.0,
                t_bg_k: 2.7255,
                ..Default::default()
            },
            RadexRunRequest {
                molecule: RadexMolecule::Co,
                geometry: RadexGeometry::Lvg,
                t_kin_k: 200.0,
                log_n_h2: 4.5,
                log_col_density: 19.0,
                line_width_kms: 1.0,
                t_bg_k: 2.7255,
                ..Default::default()
            },
        ];
        for (idx, req) in repro_cases.iter().enumerate() {
            let res = run_radex_studio(req);
            assert!(
                res.summary.converged,
                "Repro case {idx} failed to converge (iter={}, max_res={:e})",
                res.summary.iterations,
                res.summary.max_pop_residual
            );
            assert!(
                res.summary.max_pop_residual < 1.0e-6,
                "Repro case {idx} residual too large: {:e}",
                res.summary.max_pop_residual
            );
        }

        // Full 432-point UI parameter grid: 4 T_kin x 3 log_n_h2 x 3 log_N x 4 molecules x 3 geometries
        let mut non_converged = 0usize;
        for &mol in &[
            RadexMolecule::Co,
            RadexMolecule::Hcn,
            RadexMolecule::HcoPlus,
            RadexMolecule::Cs,
        ] {
            for &geom in &[
                RadexGeometry::Lvg,
                RadexGeometry::UniformSphere,
                RadexGeometry::PlaneParallelSlab,
            ] {
                for &t_kin in &[15.0_f64, 50.0, 150.0, 300.0] {
                    for &log_n_h2 in &[2.0_f64, 4.0, 6.0] {
                        for &log_col in &[14.0_f64, 17.0, 19.0] {
                            let res = run_radex_studio(&RadexRunRequest {
                                molecule: mol,
                                geometry: geom,
                                t_kin_k: t_kin,
                                log_n_h2,
                                log_col_density: log_col,
                                line_width_kms: 2.0,
                                t_bg_k: 2.7255,
                                ..Default::default()
                            });
                            if !res.summary.converged || res.summary.max_pop_residual >= 1.0e-6 {
                                non_converged += 1;
                            }
                        }
                    }
                }
            }
        }
        assert_eq!(
            non_converged, 0,
            "All 432 UI grid points must converge with max_pop_residual < 1e-6 (failed: {non_converged})"
        );
    }

    #[test]
    fn r12_radiation_temperature_is_continuous_across_ratio_unity_without_tex_clamping() {
        let nu_hz = transition_freq_ghz(RadexMolecule::Co, 12) * 1.0e9;
        let t_nu = H_OVER_K * nu_hz;
        let j_bg = planck_j_nu_k(nu_hz, 2.7255);
        let tau_coeff = 500.0_f64;
        let pop_u = 1.0e-3_f64;
        let g_u = 25.0_f64;
        let g_l = 23.0_f64;

        // 1. Continuity across ratio = 1 + eps and ratio = 1 - eps (eps = 1e-8)
        let eps = 1.0e-8_f64;
        let pop_l_pos = pop_u * (g_l / g_u) * (1.0 + eps);
        let pop_l_neg = pop_u * (g_l / g_u) * (1.0 - eps);
        let tau_pos = tau_coeff * pop_u * eps;
        let tau_neg = tau_coeff * pop_u * (-eps);

        let tr_pos = compute_radiation_temperature_k(
            t_nu,
            tau_coeff,
            tau_pos,
            pop_u,
            pop_l_pos,
            g_u / g_l,
            j_bg,
        );
        let tr_neg = compute_radiation_temperature_k(
            t_nu,
            tau_coeff,
            tau_neg,
            pop_u,
            pop_l_neg,
            g_u / g_l,
            j_bg,
        );
        let exact_limit = t_nu * tau_coeff * pop_u;

        assert!(
            (tr_pos - exact_limit).abs() / exact_limit < 1.0e-5,
            "T_R(1+eps)={tr_pos} should match exact limit {exact_limit}"
        );
        assert!(
            (tr_neg - exact_limit).abs() / exact_limit < 1.0e-5,
            "T_R(1-eps)={tr_neg} should match exact limit {exact_limit}"
        );
        assert!(
            (tr_pos - tr_neg).abs() / exact_limit < 1.0e-5,
            "T_R must be continuous across ratio == 1: pos={tr_pos}, neg={tr_neg}"
        );

        // 2. Near-inversion ratio = 0.9999 must not suffer 66x T_ex clamping error
        let ratio_inv = 0.9999_f64;
        let pop_l_inv = pop_u * (g_l / g_u) * ratio_inv;
        let tau_inv = tau_coeff * pop_u * (ratio_inv - 1.0);
        let tr_inv = compute_radiation_temperature_k(
            t_nu,
            tau_coeff,
            tau_inv,
            pop_u,
            pop_l_inv,
            g_u / g_l,
            j_bg,
        );
        let expected_j_ex = t_nu / (ratio_inv - 1.0);
        let expected_tr = (expected_j_ex - j_bg) * (-(-tau_inv).exp_m1());
        assert!(
            (tr_inv - expected_tr).abs() / expected_tr.abs().max(1e-12) < 1.0e-10,
            "T_R at ratio=0.9999 must use exact J_ex without T_ex clamping: got {tr_inv}, expected {expected_tr}"
        );
    }

    #[test]
    fn r12_cold_5k_lte_has_no_spurious_800k_tex_and_300k_hcn_partition_is_untruncated() {
        // 1. Cold 5 K LTE gas: CO J=12-11 must not jump to ~800 K from 1e-30 population floor
        let cold = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Co,
            geometry: RadexGeometry::Lvg,
            t_kin_k: 5.0,
            log_n_h2: 8.0,
            log_col_density: 15.0,
            line_width_kms: 2.0,
            t_bg_k: 2.7255,
            ..Default::default()
        });
        assert!(cold.summary.converged);
        let j12_11 = &cold.transitions[11];
        assert!(
            j12_11.t_ex_k < 10.0 && j12_11.t_ex_k >= 0.0,
            "CO J=12-11 T_ex in 5 K LTE gas must stay near 5 K (not ~800 K), got {:.3} K",
            j12_11.t_ex_k
        );

        // 2. High-T_kin optically thin LTE: CO at 300 K, log_n_h2=8.0 matches full Z = kT/(hB) + 1/3
        let co_hot = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Co,
            geometry: RadexGeometry::Lvg,
            t_kin_k: 300.0,
            log_n_h2: 8.0,
            log_col_density: 12.0,
            line_width_kms: 2.0,
            t_bg_k: 2.7255,
            ..Default::default()
        });
        assert!(co_hot.summary.converged);
        let (co_b0, _, _, _, _) = RadexMolecule::Co.spec_params();
        let co_z_full = 300.0 / (H_OVER_K * co_b0 * 1.0e9) + 1.0 / 3.0;
        let co_pop0_expected = 1.0 / co_z_full;
        assert!(
            (co_hot.transitions[0].pop_lower - co_pop0_expected).abs() / co_pop0_expected < 0.02,
            "CO J=0 LTE population at 300 K must match full partition function: got {:.5}, expected {:.5}",
            co_hot.transitions[0].pop_lower,
            co_pop0_expected
        );

        // 3. HCN at 300 K, log_n_h2=9.0: dynamic j_solve avoids >2x J_max=8 truncation inflation (1/62=0.0161)
        let hcn_hot = run_radex_studio(&RadexRunRequest {
            molecule: RadexMolecule::Hcn,
            geometry: RadexGeometry::Lvg,
            t_kin_k: 300.0,
            log_n_h2: 9.0,
            log_col_density: 12.0,
            line_width_kms: 2.0,
            t_bg_k: 2.7255,
            ..Default::default()
        });
        assert!(hcn_hot.summary.converged);
        assert_eq!(hcn_hot.transitions.len(), 8);
        assert!(
            hcn_hot.transitions[0].pop_lower < 0.011,
            "HCN J=0 at 300 K, log_n_h2=9 must not be inflated by J_max=8 truncation (>0.016), got {:.5}",
            hcn_hot.transitions[0].pop_lower
        );
    }

    #[test]
    fn r12_generate_run_despotic_py_preserves_unclamped_col_den() {
        let co_low = generate_run_despotic_py(&RadexRunRequest {
            molecule: RadexMolecule::Co,
            log_col_density: 12.0,
            ..Default::default()
        });
        assert!(
            co_low.contains("c.colDen = 1.0000e16"),
            "CO log_N=12 must export N_H = 1e16 without clamping: {co_low}"
        );

        let hcn_high = generate_run_despotic_py(&RadexRunRequest {
            molecule: RadexMolecule::Hcn,
            log_col_density: 20.0,
            ..Default::default()
        });
        // HCN fiducial_abundance = 2e-8 => 1e20 / 2e-8 = 5e27
        assert!(
            hcn_high.contains("c.colDen = 5.0000e27"),
            "HCN log_N=20 must export N_H = 5e27 without clamping: {hcn_high}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn r12_bridge_probe_detects_stdin_radex_binary_and_custom_python() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "cgs_radex_probe_test_{}",
            std::process::id()
        ));
        let _ = std::fs::create_dir_all(&dir);

        // Mock Fortran radex binary: fails if --version is passed, prints prompt on stdin EOF and exits 1
        let mock_radex = dir.join("mock_radex");
        std::fs::write(
            &mock_radex,
            "#!/bin/sh\nif [ \"$1\" = \"--version\" ]; then exit 2; fi\necho \"Molecular data file ?\"\nexit 1\n",
        )
        .expect("write mock radex");
        std::fs::set_permissions(&mock_radex, std::fs::Permissions::from_mode(0o755))
            .expect("chmod mock radex");

        assert!(
            probe_radex_binary(mock_radex.to_str().unwrap(), Duration::from_secs(2)),
            "probe_radex_binary must detect Fortran-style radex binary reading stdin without --version"
        );

        // Mock Python executable reporting pythonradex 3.0.2
        let mock_py = dir.join("mock_python");
        std::fs::write(
            &mock_py,
            "#!/bin/sh\necho '{\"pythonradex\": \"3.0.2\", \"despotic\": null, \"spectralradex\": null}'\n",
        )
        .expect("write mock python");
        std::fs::set_permissions(&mock_py, std::fs::Permissions::from_mode(0o755))
            .expect("chmod mock python");

        let status = detect_radex_bridge_with_python(
            Some(mock_py.to_str().unwrap()),
            Some("radex"),
            Some(mock_radex.to_str().unwrap()),
        );
        assert!(status.radex_available);
        assert!(status.pythonradex_available);
        assert_eq!(status.pythonradex_version.as_deref(), Some("3.0.2"));
        assert_eq!(status.env_group.as_deref(), Some("radex"));
        assert_eq!(status.active_mode, "upstream_ready");

        let _ = std::fs::remove_dir_all(&dir);
    }
}
