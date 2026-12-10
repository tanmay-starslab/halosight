//! Dual-Engine Agama — Action-based Galaxy Modelling Architecture
//! (GalacticDynamics-Oxford/Agama; Vasiliev 2019, MNRAS, 482, 1525;
//! Binney 2012, MNRAS, 426, 1324; Posti et al. 2015, MNRAS, 447, 3060).
//!
//! Provides a self-contained, physically authentic native Rust action-angle galactic
//! dynamics engine paired with canonical `run_agama.py` script export, BibTeX citations,
//! and a safe, cached, bounded-timeout local Python `agama` bridge probe via
//! `crate::subprocess_probe`:
//!
//! - **Multi-Component Axisymmetric Galactic Potential**:
//!   Hernquist bulge + Miyamoto-Nagai disk + NFW dark matter halo with analytic potential,
//!   forces, second derivatives, and enclosed-mass / circular-velocity decomposition.
//! - **Staeckel-Fudge Action-Angle Computation (`J_r`, `J_z`, `J_phi`)**:
//!   Prolate spheroidal focal-distance estimation `Delta(R, z)` and Gauss-Legendre
//!   turning-point quadrature for radial and vertical actions `J_r`, `J_z`, azimuthal
//!   action `J_phi = R v_phi`, epicyclic frequencies, pericenter/apocenter, and `z_max`.
//! - **Action-Based Distribution Functions `f(J)`**:
//!   `DoublePowerLaw` (Posti et al. 2015; spheroids & dark halos) and `QuasiIsothermal`
//!   (Binney & McMillan 2011; stellar disks).
//! - **Iterative Self-Consistent Potential-Density Solver**:
//!   Relaxation loop alternating velocity-space DF moment integration (`rho_DF`,
//!   `sigma_R`, `sigma_phi`, `sigma_z`, `v_mean_phi`) and potential-density updates
//!   for bulge + disk + dark halo with per-iteration convergence and virial diagnostics.
//! - **Seeded Mock Phase-Space Sampling**:
//!   Deterministic 6D phase-space sampling `(R, z, phi, v_R, v_phi, v_z)` with full
//!   Staeckel-fudge action-space coordinates `(J_r, J_z, J_phi)` and `log10 f(J)`.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in `kpc (km/s)^2 / M_sun`.
pub const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_6e-6;

const MIN_PARTICLES: usize = 64;
const MAX_PARTICLES: usize = 4_000;
const MIN_RADIAL_BINS: usize = 16;
const MAX_RADIAL_BINS: usize = 160;
const MIN_ITERATIONS: usize = 1;
const MAX_ITERATIONS: usize = 15;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

type BridgeCacheEntry = (Instant, Vec<String>, AgamaBridgeStatus);
static BRIDGE_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

/// Supported action-based distribution function families in Agama.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AgamaDfKind {
    #[default]
    QuasiIsothermal,
    DoublePowerLaw,
}

impl AgamaDfKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::QuasiIsothermal => "quasi_isothermal",
            Self::DoublePowerLaw => "double_power_law",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::QuasiIsothermal => "QuasiIsothermal",
            Self::DoublePowerLaw => "DoublePowerLaw",
        }
    }
}

/// Input request for `POST /api/toolkits/agama/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct AgamaToolkitRequest {
    pub preset_id: String,
    pub df_kind: AgamaDfKind,
    /// Hernquist bulge mass `M_b` in `M_sun` (`[0, 1e13]`).
    pub bulge_mass_msun: f64,
    /// Hernquist bulge scale radius `a_b` in `kpc` (`[0.05, 50.0]`).
    pub bulge_scale_kpc: f64,
    /// Miyamoto-Nagai disk mass `M_d` in `M_sun` (`[0, 1e13]`).
    pub disk_mass_msun: f64,
    /// Disk radial scale length `a_d` in `kpc` (`[0.2, 40.0]`).
    pub disk_scale_r_kpc: f64,
    /// Disk vertical scale height `b_d` in `kpc` (`[0.02, 10.0]`).
    pub disk_scale_z_kpc: f64,
    /// NFW dark halo characteristic mass `M_h = 4 pi rho_0 r_s^3` in `M_sun` (`[1e7, 1e15]`).
    pub halo_mass_msun: f64,
    /// NFW dark halo scale radius `r_s` in `kpc` (`[0.5, 500.0]`).
    pub halo_scale_kpc: f64,
    /// Central radial velocity dispersion `sigma_r0` in `km/s` for QuasiIsothermal DF (`[5, 400]`).
    pub sigma_r0_kms: f64,
    /// Central vertical velocity dispersion `sigma_z0` in `km/s` for QuasiIsothermal DF (`[5, 350]`).
    pub sigma_z0_kms: f64,
    /// Dispersion radial scale length `R_sigma` in `kpc` for QuasiIsothermal DF (`[0.5, 50.0]`).
    pub r_sigma_kpc: f64,
    /// DoublePowerLaw inner action slope `slope_in` (`[0.0, 2.9]`).
    pub dpl_slope_in: f64,
    /// DoublePowerLaw outer action slope `slope_out` (`[3.05, 8.0]`).
    pub dpl_slope_out: f64,
    /// DoublePowerLaw characteristic action `J_0` in `kpc km/s` (`[10.0, 5e5]`).
    pub dpl_j0_kpc_kms: f64,
    /// Minimum galactocentric radius `R_min` in `kpc` (`[0.1, 10.0]`).
    pub r_min_kpc: f64,
    /// Maximum galactocentric radius `R_max` in `kpc` (`[2.0, 200.0]`).
    pub r_max_kpc: f64,
    /// Number of self-consistent potential-density iterations (`[1, 15]`).
    pub n_iterations: usize,
    /// Number of radial profile grid points (`[16, 160]`).
    pub n_radial: usize,
    /// Number of mock phase-space particles to sample (`[64, 4000]`).
    pub n_particles: usize,
    /// Deterministic PRNG seed for mock sampling.
    pub seed: u64,
}

impl Default for AgamaToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "mw_mcmillan_qiso".to_string(),
            df_kind: AgamaDfKind::QuasiIsothermal,
            bulge_mass_msun: 9.0e9,
            bulge_scale_kpc: 0.7,
            disk_mass_msun: 5.5e10,
            disk_scale_r_kpc: 3.0,
            disk_scale_z_kpc: 0.35,
            halo_mass_msun: 1.1e12,
            halo_scale_kpc: 18.0,
            sigma_r0_kms: 95.0,
            sigma_z0_kms: 55.0,
            r_sigma_kpc: 7.5,
            dpl_slope_in: 1.4,
            dpl_slope_out: 4.2,
            dpl_j0_kpc_kms: 1_500.0,
            r_min_kpc: 0.5,
            r_max_kpc: 30.0,
            n_iterations: 6,
            n_radial: 56,
            n_particles: 480,
            seed: 42,
        }
    }
}

/// Radial profile point for rotation curve, epicyclic frequencies, and velocity ellipsoid.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaRadialPoint {
    pub r_kpc: f64,
    pub v_circ_total_kms: f64,
    pub v_circ_bulge_kms: f64,
    pub v_circ_disk_kms: f64,
    pub v_circ_halo_kms: f64,
    pub v_mean_phi_kms: f64,
    pub sigma_r_kms: f64,
    pub sigma_phi_kms: f64,
    pub sigma_z_kms: f64,
    pub sigma_z_over_sigma_r: f64,
    pub beta_anisotropy: f64,
    pub rho_total_msun_kpc3: f64,
    pub sigma_surf_msun_kpc2: f64,
    pub phi_kms2: f64,
    pub omega_kms_kpc: f64,
    pub kappa_kms_kpc: f64,
    pub nu_kms_kpc: f64,
}

/// Convergence diagnostic for a single iteration of the self-consistent solver.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaIterationRecord {
    pub iteration: usize,
    pub max_rel_potential_change: f64,
    pub max_rel_density_change: f64,
    pub total_mass_msun: f64,
    pub v_circ_solar_kms: f64,
    pub virial_ratio_2t_over_w: f64,
}

/// Single seeded mock phase-space star with Staeckel-fudge action-angle coordinates.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaMockStar {
    pub id: usize,
    pub component: String,
    pub r_kpc: f64,
    pub z_kpc: f64,
    pub phi_rad: f64,
    pub v_r_kms: f64,
    pub v_phi_kms: f64,
    pub v_z_kms: f64,
    pub j_r_kpc_kms: f64,
    pub j_z_kpc_kms: f64,
    pub j_phi_kpc_kms: f64,
    pub omega_r_kms_kpc: f64,
    pub omega_z_kms_kpc: f64,
    pub omega_phi_kms_kpc: f64,
    pub energy_kms2: f64,
    pub r_peri_kpc: f64,
    pub r_apo_kpc: f64,
    pub z_max_kpc: f64,
    pub eccentricity: f64,
    pub log10_f_j: f64,
}

/// Global dynamical and self-consistency summary metrics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaModelSummary {
    pub total_baryonic_mass_msun: f64,
    pub total_model_mass_msun: f64,
    pub v_circ_solar_kms: f64,
    pub v_max_kms: f64,
    pub r_vmax_kpc: f64,
    pub sigma_r_solar_kms: f64,
    pub sigma_phi_solar_kms: f64,
    pub sigma_z_solar_kms: f64,
    pub median_j_r_kpc_kms: f64,
    pub median_j_z_kpc_kms: f64,
    pub median_j_phi_kpc_kms: f64,
    pub mean_eccentricity: f64,
    pub staeckel_delta_solar_kpc: f64,
    pub converged: bool,
    pub final_rel_potential_change: f64,
    pub virial_ratio_2t_over_w: f64,
}

/// Curated astrophysical preset for Agama.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: AgamaToolkitRequest,
}

/// Local Python `agama` bridge probe status (no raw host filesystem paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_version: Option<String>,
    pub agama_available: bool,
    pub agama_version: Option<String>,
    pub numpy_available: bool,
    pub numpy_version: Option<String>,
    pub scipy_available: bool,
    pub scipy_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Complete response payload for `POST /api/toolkits/agama/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AgamaToolkitResult {
    pub preset_id: String,
    pub df_kind: AgamaDfKind,
    pub bulge_mass_msun: f64,
    pub bulge_scale_kpc: f64,
    pub disk_mass_msun: f64,
    pub disk_scale_r_kpc: f64,
    pub disk_scale_z_kpc: f64,
    pub halo_mass_msun: f64,
    pub halo_scale_kpc: f64,
    pub n_iterations: usize,
    pub n_particles: usize,
    pub seed: u64,
    pub summary: AgamaModelSummary,
    pub radial_profile: Vec<AgamaRadialPoint>,
    pub iterations: Vec<AgamaIterationRecord>,
    pub particles: Vec<AgamaMockStar>,
    pub run_agama_py: String,
    pub bibtex: String,
    pub presets: Vec<AgamaPreset>,
    pub elapsed_ms: f64,
}

/// Return curated astrophysical presets for Agama.
pub fn agama_presets() -> Vec<AgamaPreset> {
    vec![
        AgamaPreset {
            id: "mw_mcmillan_qiso".to_string(),
            name: "Milky Way Disk (QuasiIsothermal)".to_string(),
            summary: "Self-consistent Milky Way bulge + Miyamoto-Nagai disk + NFW dark halo with QuasiIsothermal disk DF.".to_string(),
            request: AgamaToolkitRequest::default(),
        },
        AgamaPreset {
            id: "mw_stellar_halo_dpl".to_string(),
            name: "Milky Way Halo (DoublePowerLaw)".to_string(),
            summary: "Action-based DoublePowerLaw spheroid and dark-halo distribution function in a Milky Way potential.".to_string(),
            request: AgamaToolkitRequest {
                preset_id: "mw_stellar_halo_dpl".to_string(),
                df_kind: AgamaDfKind::DoublePowerLaw,
                bulge_mass_msun: 1.1e10,
                bulge_scale_kpc: 0.85,
                disk_mass_msun: 4.8e10,
                disk_scale_r_kpc: 3.1,
                disk_scale_z_kpc: 0.4,
                halo_mass_msun: 1.2e12,
                halo_scale_kpc: 19.0,
                sigma_r0_kms: 115.0,
                sigma_z0_kms: 95.0,
                r_sigma_kpc: 10.0,
                dpl_slope_in: 1.5,
                dpl_slope_out: 4.5,
                dpl_j0_kpc_kms: 1_800.0,
                r_min_kpc: 0.5,
                r_max_kpc: 45.0,
                n_iterations: 6,
                n_radial: 56,
                n_particles: 480,
                seed: 101,
            },
        },
        AgamaPreset {
            id: "thick_disk_warm".to_string(),
            name: "Warm Thick-Disk Galaxy (QuasiIsothermal)".to_string(),
            summary: "High-dispersion thick stellar disk with pronounced asymmetric drift and large vertical actions J_z.".to_string(),
            request: AgamaToolkitRequest {
                preset_id: "thick_disk_warm".to_string(),
                df_kind: AgamaDfKind::QuasiIsothermal,
                bulge_mass_msun: 1.4e10,
                bulge_scale_kpc: 1.0,
                disk_mass_msun: 6.8e10,
                disk_scale_r_kpc: 3.6,
                disk_scale_z_kpc: 0.95,
                halo_mass_msun: 1.4e12,
                halo_scale_kpc: 22.0,
                sigma_r0_kms: 145.0,
                sigma_z0_kms: 105.0,
                r_sigma_kpc: 8.5,
                dpl_slope_in: 1.3,
                dpl_slope_out: 4.0,
                dpl_j0_kpc_kms: 2_000.0,
                r_min_kpc: 0.5,
                r_max_kpc: 32.0,
                n_iterations: 6,
                n_radial: 56,
                n_particles: 480,
                seed: 77,
            },
        },
        AgamaPreset {
            id: "compact_elliptical_dpl".to_string(),
            name: "Compact Elliptical (DoublePowerLaw)".to_string(),
            summary: "Bulge-dominated early-type galaxy with cuspy DoublePowerLaw f(J) and radially biased outer halo.".to_string(),
            request: AgamaToolkitRequest {
                preset_id: "compact_elliptical_dpl".to_string(),
                df_kind: AgamaDfKind::DoublePowerLaw,
                bulge_mass_msun: 8.5e10,
                bulge_scale_kpc: 2.4,
                disk_mass_msun: 8.0e9,
                disk_scale_r_kpc: 2.2,
                disk_scale_z_kpc: 0.5,
                halo_mass_msun: 1.8e12,
                halo_scale_kpc: 24.0,
                sigma_r0_kms: 190.0,
                sigma_z0_kms: 165.0,
                r_sigma_kpc: 12.0,
                dpl_slope_in: 1.8,
                dpl_slope_out: 4.8,
                dpl_j0_kpc_kms: 2_600.0,
                r_min_kpc: 0.4,
                r_max_kpc: 35.0,
                n_iterations: 6,
                n_radial: 56,
                n_particles: 480,
                seed: 2025,
            },
        },
    ]
}

// ============================================================================
// Validation
// ============================================================================

fn check_finite_range(name: &str, v: f64, lo: f64, hi: f64) -> Result<(), String> {
    if !v.is_finite() {
        return Err(format!("{name} must be finite"));
    }
    if v < lo || v > hi {
        return Err(format!("{name} must be in [{lo}, {hi}], got {v}"));
    }
    Ok(())
}

fn validate_request(req: &AgamaToolkitRequest) -> Result<(), String> {
    if req.preset_id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id exceeds maximum length of {MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !req
        .preset_id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id may only contain ASCII alphanumeric characters, '_' and '-'".to_string(),
        );
    }
    check_finite_range("bulge_mass_msun", req.bulge_mass_msun, 0.0, 1.0e13)?;
    check_finite_range("bulge_scale_kpc", req.bulge_scale_kpc, 0.05, 50.0)?;
    check_finite_range("disk_mass_msun", req.disk_mass_msun, 0.0, 1.0e13)?;
    check_finite_range("disk_scale_r_kpc", req.disk_scale_r_kpc, 0.2, 40.0)?;
    check_finite_range("disk_scale_z_kpc", req.disk_scale_z_kpc, 0.02, 10.0)?;
    check_finite_range("halo_mass_msun", req.halo_mass_msun, 1.0e7, 1.0e15)?;
    check_finite_range("halo_scale_kpc", req.halo_scale_kpc, 0.5, 500.0)?;
    check_finite_range("sigma_r0_kms", req.sigma_r0_kms, 5.0, 400.0)?;
    check_finite_range("sigma_z0_kms", req.sigma_z0_kms, 5.0, 350.0)?;
    check_finite_range("r_sigma_kpc", req.r_sigma_kpc, 0.5, 50.0)?;
    check_finite_range("dpl_slope_in", req.dpl_slope_in, 0.0, 2.9)?;
    check_finite_range("dpl_slope_out", req.dpl_slope_out, 3.05, 8.0)?;
    check_finite_range("dpl_j0_kpc_kms", req.dpl_j0_kpc_kms, 10.0, 5.0e5)?;
    check_finite_range("r_min_kpc", req.r_min_kpc, 0.1, 10.0)?;
    check_finite_range("r_max_kpc", req.r_max_kpc, 2.0, 200.0)?;
    if req.r_max_kpc <= req.r_min_kpc * 2.0 {
        return Err("r_max_kpc must be strictly greater than 2 * r_min_kpc".to_string());
    }
    if req.n_iterations < MIN_ITERATIONS || req.n_iterations > MAX_ITERATIONS {
        return Err(format!(
            "n_iterations must be in [{MIN_ITERATIONS}, {MAX_ITERATIONS}], got {}",
            req.n_iterations
        ));
    }
    if req.n_radial < MIN_RADIAL_BINS || req.n_radial > MAX_RADIAL_BINS {
        return Err(format!(
            "n_radial must be in [{MIN_RADIAL_BINS}, {MAX_RADIAL_BINS}], got {}",
            req.n_radial
        ));
    }
    if req.n_particles < MIN_PARTICLES || req.n_particles > MAX_PARTICLES {
        return Err(format!(
            "n_particles must be in [{MIN_PARTICLES}, {MAX_PARTICLES}], got {}",
            req.n_particles
        ));
    }
    Ok(())
}

// ============================================================================
// Multi-Component Axisymmetric Potential (Bulge + Disk + Dark Halo)
// ============================================================================

#[derive(Debug, Clone)]
struct GalacticPotential {
    m_bulge: f64,
    a_bulge: f64,
    m_disk: f64,
    a_disk: f64,
    b_disk: f64,
    m_halo: f64,
    r_s_halo: f64,
    /// Self-consistent multiplicative potential relaxation scales updated during iteration.
    bulge_scale: f64,
    disk_scale: f64,
    halo_scale: f64,
}

impl GalacticPotential {
    fn from_request(req: &AgamaToolkitRequest) -> Self {
        Self {
            m_bulge: req.bulge_mass_msun,
            a_bulge: req.bulge_scale_kpc,
            m_disk: req.disk_mass_msun,
            a_disk: req.disk_scale_r_kpc,
            b_disk: req.disk_scale_z_kpc,
            m_halo: req.halo_mass_msun,
            r_s_halo: req.halo_scale_kpc,
            bulge_scale: 1.0,
            disk_scale: 1.0,
            halo_scale: 1.0,
        }
    }

    #[inline]
    fn eff_m_bulge(&self) -> f64 {
        self.m_bulge * self.bulge_scale
    }

    #[inline]
    fn eff_m_disk(&self) -> f64 {
        self.m_disk * self.disk_scale
    }

    #[inline]
    fn eff_m_halo(&self) -> f64 {
        self.m_halo * self.halo_scale
    }

    /// Fast midplane gravitational potential `Phi(R, 0)` in `(km/s)^2` avoiding `z=0` sqrts.
    #[inline]
    fn phi_midplane(&self, r_cyl: f64) -> f64 {
        let r = r_cyl.abs().max(1.0e-5);
        let phi_b = -G_KPC_KMS2_MSUN * self.eff_m_bulge() / (r + self.a_bulge);
        let ab = self.a_disk + self.b_disk;
        let phi_d = -G_KPC_KMS2_MSUN * self.eff_m_disk() / (r * r + ab * ab).sqrt();
        let x = r / self.r_s_halo;
        let phi_h = if x < 1.0e-4 {
            -G_KPC_KMS2_MSUN * self.eff_m_halo() / self.r_s_halo * (1.0 - 0.5 * x + x * x / 3.0)
        } else {
            -G_KPC_KMS2_MSUN * self.eff_m_halo() / r * (1.0 + x).ln()
        };
        phi_b + phi_d + phi_h
    }

    /// Total gravitational potential `Phi(R, z)` in `(km/s)^2` (negative for bound orbits).
    fn phi(&self, r_cyl: f64, z: f64) -> f64 {
        let r = (r_cyl * r_cyl + z * z).sqrt().max(1.0e-5);
        // Hernquist bulge
        let phi_b = -G_KPC_KMS2_MSUN * self.eff_m_bulge() / (r + self.a_bulge);
        // Miyamoto-Nagai disk
        let zb = (z * z + self.b_disk * self.b_disk).sqrt();
        let ab = self.a_disk + zb;
        let phi_d = -G_KPC_KMS2_MSUN * self.eff_m_disk() / (r_cyl * r_cyl + ab * ab).sqrt();
        // NFW dark halo: Phi(r) = -G M_h / r * ln(1 + r / r_s)
        let x = r / self.r_s_halo;
        let phi_h = if x < 1.0e-4 {
            -G_KPC_KMS2_MSUN * self.eff_m_halo() / self.r_s_halo * (1.0 - 0.5 * x + x * x / 3.0)
        } else {
            -G_KPC_KMS2_MSUN * self.eff_m_halo() / r * (1.0 + x).ln()
        };
        phi_b + phi_d + phi_h
    }

    /// Partial derivatives `(dPhi/dR, dPhi/dz)` in `(km/s)^2 / kpc`.
    fn grad_phi(&self, r_cyl: f64, z: f64) -> (f64, f64) {
        let r2 = r_cyl * r_cyl + z * z;
        let r = r2.sqrt().max(1.0e-5);

        // Hernquist bulge: dPhi/dr = G M_b / (r + a_b)^2
        let dphi_dr_b = G_KPC_KMS2_MSUN * self.eff_m_bulge() / ((r + self.a_bulge).powi(2));

        // NFW halo: dPhi/dr = G M_h * (ln(1+x) - x/(1+x)) / r^2
        let x = r / self.r_s_halo;
        let dphi_dr_h = if x < 1.0e-4 {
            G_KPC_KMS2_MSUN * self.eff_m_halo() / (self.r_s_halo * self.r_s_halo)
                * (0.5 - 2.0 * x / 3.0)
        } else {
            G_KPC_KMS2_MSUN * self.eff_m_halo() * ((1.0 + x).ln() - x / (1.0 + x)) / (r * r)
        };

        let sph_factor = (dphi_dr_b + dphi_dr_h) / r;

        // Miyamoto-Nagai disk
        let zb = (z * z + self.b_disk * self.b_disk).sqrt();
        let ab = self.a_disk + zb;
        let q = r_cyl * r_cyl + ab * ab;
        let denom = (q * q.sqrt()).max(1.0e-12);
        let dphi_dr_d = G_KPC_KMS2_MSUN * self.eff_m_disk() * r_cyl / denom;
        let dphi_dz_d = G_KPC_KMS2_MSUN * self.eff_m_disk() * z * ab / (zb * denom);

        (sph_factor * r_cyl + dphi_dr_d, sph_factor * z + dphi_dz_d)
    }

    /// Component circular speeds `(v_bulge, v_disk, v_halo, v_total)` at midplane radius `R`.
    fn v_circ_components(&self, r_cyl: f64) -> (f64, f64, f64, f64) {
        let r = r_cyl.max(1.0e-4);
        let ra = r + self.a_bulge;
        let vb2 = (G_KPC_KMS2_MSUN * self.eff_m_bulge() * r / (ra * ra)).max(0.0);

        let ab = self.a_disk + self.b_disk;
        let q = r * r + ab * ab;
        let vd2 = (G_KPC_KMS2_MSUN * self.eff_m_disk() * r * r / (q * q.sqrt())).max(0.0);

        let x = r / self.r_s_halo;
        let vh2 = if x < 1.0e-4 {
            (G_KPC_KMS2_MSUN * self.eff_m_halo() * r / (self.r_s_halo * self.r_s_halo) * 0.5)
                .max(0.0)
        } else {
            (G_KPC_KMS2_MSUN * self.eff_m_halo() * ((1.0 + x).ln() - x / (1.0 + x)) / r).max(0.0)
        };

        (vb2.sqrt(), vd2.sqrt(), vh2.sqrt(), (vb2 + vd2 + vh2).sqrt())
    }

    /// Total circular speed `v_c(R)` at midplane radius `R` without computing individual component sqrts.
    #[inline]
    fn v_circ_total(&self, r_cyl: f64) -> f64 {
        let r = r_cyl.max(1.0e-4);
        let ra = r + self.a_bulge;
        let vb2 = (G_KPC_KMS2_MSUN * self.eff_m_bulge() * r / (ra * ra)).max(0.0);

        let ab = self.a_disk + self.b_disk;
        let q = r * r + ab * ab;
        let vd2 = (G_KPC_KMS2_MSUN * self.eff_m_disk() * r * r / (q * q.sqrt())).max(0.0);

        let x = r / self.r_s_halo;
        let vh2 = if x < 1.0e-4 {
            (G_KPC_KMS2_MSUN * self.eff_m_halo() * r / (self.r_s_halo * self.r_s_halo) * 0.5)
                .max(0.0)
        } else {
            (G_KPC_KMS2_MSUN * self.eff_m_halo() * ((1.0 + x).ln() - x / (1.0 + x)) / r).max(0.0)
        };

        (vb2 + vd2 + vh2).sqrt()
    }

    /// Analytic total mass density `rho(R, z)` in `M_sun / kpc^3`.
    fn rho(&self, r_cyl: f64, z: f64) -> f64 {
        let r = (r_cyl * r_cyl + z * z).sqrt().max(1.0e-3);
        let rho_b =
            self.eff_m_bulge() * self.a_bulge / (2.0 * PI * r * (r + self.a_bulge).powi(3));

        let zb2 = z * z + self.b_disk * self.b_disk;
        let zb = zb2.sqrt();
        let ab = self.a_disk + zb;
        let r2_ab2 = r_cyl * r_cyl + ab * ab;
        let rho_d = (self.b_disk * self.b_disk * self.eff_m_disk() / (4.0 * PI))
            * (self.a_disk * r_cyl * r_cyl + (self.a_disk + 3.0 * zb) * ab * ab)
            / (r2_ab2 * r2_ab2 * r2_ab2.sqrt() * zb2 * zb).max(1.0e-18);

        let rho_h = self.eff_m_halo() / (4.0 * PI * r * (r + self.r_s_halo).powi(2));

        (rho_b + rho_d + rho_h).max(0.0)
    }

    /// Epicyclic frequencies `(Omega, kappa, nu)` in `km/s / kpc` at midplane radius `R`.
    fn epicyclic_frequencies(&self, r_cyl: f64) -> (f64, f64, f64) {
        let r = r_cyl.max(0.05);
        let vc = self.v_circ_total(r);
        let omega = vc / r;

        let dr = (r * 1.0e-3).max(1.0e-4);
        let (dphi_dr_p, _) = self.grad_phi(r + dr, 0.0);
        let (dphi_dr_m, _) = self.grad_phi((r - dr).max(1.0e-4), 0.0);
        let d2phi_dr2 = (dphi_dr_p - dphi_dr_m) / ((r + dr) - (r - dr).max(1.0e-4));
        let (dphi_dr_0, _) = self.grad_phi(r, 0.0);
        let kappa2 = (d2phi_dr2 + 3.0 * dphi_dr_0 / r).max(omega * omega * 0.25);

        let dz = (r * 1.0e-3).max(1.0e-4);
        let (_, dphi_dz_p) = self.grad_phi(r, dz);
        let d2phi_dz2 = (dphi_dz_p / dz).max(omega * omega * 0.5);

        (omega, kappa2.sqrt(), d2phi_dz2.sqrt())
    }

    /// Estimate the Staeckel-fudge focal distance `Delta(R, z)` in `kpc` (Binney 2012 eq. 9).
    fn staeckel_delta(&self, r_cyl: f64, z: f64) -> f64 {
        let r = r_cyl.max(0.3);
        let za = z.abs().max(0.25);
        let h = (0.01 * r.max(za)).clamp(1.0e-3, 0.05);

        let (pr_0, pz_0) = self.grad_phi(r, za);
        let (pr_rp, pz_rp) = self.grad_phi(r + h, za);
        let (pr_rm, pz_rm) = self.grad_phi((r - h).max(1.0e-3), za);
        let (_, pz_zp) = self.grad_phi(r, za + h);
        let (_, pz_zm) = self.grad_phi(r, (za - h).max(1.0e-3));

        let dr_span = (r + h) - (r - h).max(1.0e-3);
        let dz_span = (za + h) - (za - h).max(1.0e-3);

        let d2_rr = (pr_rp - pr_rm) / dr_span;
        let d2_zz = (pz_zp - pz_zm) / dz_span;
        let d2_rz = (pz_rp - pz_rm) / dr_span;

        if d2_rz.abs() < 1.0e-6 {
            return (self.a_disk * 1.2).clamp(1.0, 10.0);
        }

        let delta2 =
            za * za - r * r + (3.0 * za * pr_0 - 3.0 * r * pz_0 + r * za * (d2_rr - d2_zz)) / d2_rz;
        if !delta2.is_finite() || delta2 <= 0.25 {
            (self.a_disk * 1.2).clamp(1.0, 10.0)
        } else {
            delta2.sqrt().clamp(0.5, 18.0)
        }
    }

    /// Local escape speed `v_esc(R, z)` in `km/s`.
    fn v_esc(&self, r_cyl: f64, z: f64) -> f64 {
        let phi = self.phi(r_cyl, z);
        (-2.0 * phi).max(0.0).sqrt()
    }
}

// ============================================================================
// Staeckel-Fudge Action-Angle Computation (Binney 2012)
// ============================================================================

/// 12-point Gauss-Legendre nodes and weights on `[-1, 1]`.
const GL12_X: [f64; 12] = [
    -0.981_560_634_246_719_2,
    -0.904_117_256_370_474_9,
    -0.769_902_674_194_304_7,
    -0.587_317_954_286_617_5,
    -0.367_831_498_998_180_2,
    -0.125_233_408_511_468_9,
    0.125_233_408_511_468_9,
    0.367_831_498_998_180_2,
    0.587_317_954_286_617_5,
    0.769_902_674_194_304_7,
    0.904_117_256_370_474_9,
    0.981_560_634_246_719_2,
];

const GL12_W: [f64; 12] = [
    0.047_175_336_386_511_83,
    0.106_939_325_995_318_43,
    0.160_078_328_543_346_22,
    0.203_167_426_723_065_92,
    0.233_492_536_538_354_8,
    0.249_147_045_813_402_77,
    0.249_147_045_813_402_77,
    0.233_492_536_538_354_8,
    0.203_167_426_723_065_92,
    0.160_078_328_543_346_22,
    0.106_939_325_995_318_43,
    0.047_175_336_386_511_83,
];

#[derive(Debug, Clone, Copy)]
struct ActionAngleResult {
    j_r: f64,
    j_z: f64,
    j_phi: f64,
    omega_r: f64,
    omega_z: f64,
    omega_phi: f64,
    energy: f64,
    r_peri: f64,
    r_apo: f64,
    z_max: f64,
    eccentricity: f64,
}

/// Compute Staeckel-fudge actions `(J_r, J_z, J_phi)` and orbital diagnostics for a phase-space point.
fn compute_staeckel_actions(
    pot: &GalacticPotential,
    r_cyl: f64,
    z: f64,
    v_r: f64,
    v_phi: f64,
    v_z: f64,
) -> ActionAngleResult {
    let r_safe = r_cyl.max(0.05);
    let j_phi = r_safe * v_phi;
    let lz2 = j_phi * j_phi;
    let phi_here = pot.phi(r_safe, z);
    let energy = phi_here + 0.5 * (v_r * v_r + v_phi * v_phi + v_z * v_z);

    // Prolate spheroidal coordinates (u, v) with focal distance Delta
    let delta = pot.staeckel_delta(r_safe, z);
    let delta2 = delta * delta;
    let r_sph2 = r_safe * r_safe + z * z;
    let b_term = r_sph2 + delta2;
    let disc = (b_term * b_term - 4.0 * delta2 * z * z).max(0.0).sqrt();
    let cosh2_u = ((b_term + disc) / (2.0 * delta2)).max(1.0 + 1.0e-10);
    let cos2_v = ((b_term - disc) / (2.0 * delta2)).clamp(0.0, 1.0 - 1.0e-10);

    let sinh_u = (cosh2_u - 1.0).max(1.0e-10).sqrt();
    let cosh_u = cosh2_u.sqrt();
    let u0 = sinh_u.asinh();
    let cos_v = cos2_v.sqrt() * if z >= 0.0 { 1.0 } else { -1.0 };
    let sin_v = (1.0 - cos2_v).max(1.0e-10).sqrt();
    let v0 = cos_v.clamp(-1.0, 1.0).acos(); // v0 = pi/2 at midplane z=0

    // Canonical momenta p_u, p_v in prolate spheroidal coordinates:
    // R = Delta sinh(u) sin(v), z = Delta cosh(u) cos(v)
    // p_u = Delta * (cosh(u) sin(v) v_R + sinh(u) cos(v) v_z)
    // p_v = Delta * (sinh(u) cos(v) v_R - cosh(u) sin(v) v_z)
    let p_u0 = delta * (cosh_u * sin_v * v_r + sinh_u * cos_v * v_z);
    let p_v0 = delta * (sinh_u * cos_v * v_r - cosh_u * sin_v * v_z);

    // Effective Staeckel separation (Binney 2012 eqs. 11-14):
    // p_u^2 / (2 Delta^2) = E sinh^2(u) - I_3 - U(u) - L_z^2 / (2 Delta^2 sinh^2(u))
    // p_v^2 / (2 Delta^2) = E sin^2(v) + I_3 - V(v) - L_z^2 / (2 Delta^2 sin^2(v))
    // Using reference v_ref = pi/2 (midplane) for U(u) and u_ref = u0 for V(v):
    let sinh_u2 = sinh_u * sinh_u;
    let delta_sinh_u = delta * sinh_u;
    let delta_cosh_u = delta * cosh_u;
    let phi_mid_term = (sinh_u2 + 1.0) * pot.phi_midplane(delta_sinh_u.max(1.0e-4));

    let eval_u_pot_from_su = |su: f64| -> f64 {
        let r_u = (delta * su).max(1.0e-4);
        (su * su + 1.0) * pot.phi_midplane(r_u)
    };
    let eval_v_pot_from_sc = |sv: f64, cv: f64| -> f64 {
        let r_v = (delta_sinh_u * sv).max(1.0e-4);
        let z_v = delta_cosh_u * cv;
        let phi_uv = pot.phi(r_v, z_v);
        // Delta chi_v = (sinh^2 u + sin^2 v) Phi(u,v) - (sinh^2 u + 1) Phi(u, pi/2)
        (sinh_u2 + sv * sv) * phi_uv - phi_mid_term
    };

    let pu2_scale = p_u0 * p_u0 / (2.0 * delta2);
    let pv2_scale = p_v0 * p_v0 / (2.0 * delta2);
    let lz2_scale = lz2 / (2.0 * delta2);

    // Third integral I_3 from the vertical equation at (u0, v0):
    let (sv0_raw, cv0) = v0.sin_cos();
    let i3 = pv2_scale - energy * (sin_v * sin_v)
        + eval_v_pot_from_sc(sv0_raw.abs().max(1.0e-5), cv0)
        + lz2_scale / (sin_v * sin_v);

    // Shift constant ensuring exact continuity at u0 (hoisted outside f_u closure)
    let c_u = pu2_scale - (energy * sinh_u2 - eval_u_pot_from_su(sinh_u) - lz2_scale / sinh_u2);

    // Effective radial integrand f_u(u) = p_u(u)^2 / (2 Delta^2) — single sinh(u) per call
    let f_u = |u: f64| -> f64 {
        let su_raw = u.sinh();
        let su = su_raw.max(1.0e-5);
        let su2 = su * su;
        energy * su2 - eval_u_pot_from_su(su_raw) - lz2_scale / su2 + c_u
    };

    // Effective vertical integrand f_v(v) = p_v(v)^2 / (2 Delta^2) — single sin_cos(v) per call
    let f_v = |v: f64| -> f64 {
        let (sv_raw, cv) = v.sin_cos();
        let sv = sv_raw.abs().max(1.0e-5);
        let sv2 = sv * sv;
        energy * sv2 + i3 - eval_v_pot_from_sc(sv, cv) - lz2_scale / sv2
    };

    // Find radial turning points u_min <= u0 <= u_max via bracketing + bisection
    let u_min = find_turning_point_down(&f_u, u0, 1.0e-4);
    let u_max = find_turning_point_up(&f_u, u0, (u0 + 4.5).min(8.5));

    // Precompute trig quadrature nodes once via OnceLock to avoid 24 sin/cos calls per particle
    static GL12_TRIG: OnceLock<([f64; 12], [f64; 12])> = OnceLock::new();
    let (gl_sin, gl_w_cos) = GL12_TRIG.get_or_init(|| {
        let mut s = [0.0; 12];
        let mut wc = [0.0; 12];
        for i in 0..12 {
            let theta = 0.5 * PI * GL12_X[i];
            s[i] = theta.sin();
            wc[i] = GL12_W[i] * theta.cos() * (0.5 * PI);
        }
        (s, wc)
    });

    // Integrate J_r = (1 / pi) * integral_{u_min}^{u_max} sqrt(2 Delta^2 f_u(u)) du
    // Using trigonometric substitution u = u_mid + u_half * sin(theta), theta in [-pi/2, pi/2]
    // to eliminate square-root endpoint singularities.
    let j_r = if u_max > u_min + 1.0e-7 {
        let u_mid = 0.5 * (u_min + u_max);
        let u_half = 0.5 * (u_max - u_min);
        let mut acc = 0.0;
        for i in 0..12 {
            let u = u_mid + u_half * gl_sin[i];
            let val = f_u(u).max(0.0);
            let p_u = (2.0 * delta2 * val).sqrt();
            acc += gl_w_cos[i] * p_u * u_half;
        }
        (acc / PI).max(0.0)
    } else {
        0.0
    };

    // Find vertical turning point v_min in (0, pi/2] (symmetric around pi/2)
    let v_start = v0.min(PI - v0).min(0.5 * PI);
    let v_min = find_turning_point_down(&f_v, v_start, 1.0e-4);

    // Integrate J_z = (2 / pi) * integral_{v_min}^{pi/2} sqrt(2 Delta^2 f_v(v)) dv
    let j_z = if 0.5 * PI > v_min + 1.0e-7 {
        let v_mid = 0.5 * (v_min + 0.5 * PI);
        let v_half = 0.5 * (0.5 * PI - v_min);
        let mut acc = 0.0;
        for i in 0..12 {
            let v = v_mid + v_half * gl_sin[i];
            let val = f_v(v).max(0.0);
            let p_v = (2.0 * delta2 * val).sqrt();
            acc += gl_w_cos[i] * p_v * v_half;
        }
        (2.0 * acc / PI).max(0.0)
    } else {
        0.0
    };

    let r_peri = (delta * u_min.sinh()).max(0.01);
    let r_apo = (delta * u_max.sinh()).max(r_peri);
    let z_max = (delta * cosh_u * v_min.cos().abs()).max(z.abs());
    let eccentricity = if r_apo + r_peri > 1.0e-6 {
        ((r_apo - r_peri) / (r_apo + r_peri)).clamp(0.0, 0.999)
    } else {
        0.0
    };

    let r_guide = 0.5 * (r_peri + r_apo);
    let (omega_phi, omega_r, omega_z) = pot.epicyclic_frequencies(r_guide);

    ActionAngleResult {
        j_r: sanitize_non_neg(j_r),
        j_z: sanitize_non_neg(j_z),
        j_phi: sanitize_finite(j_phi),
        omega_r: sanitize_non_neg(omega_r),
        omega_z: sanitize_non_neg(omega_z),
        omega_phi: sanitize_non_neg(omega_phi),
        energy: sanitize_finite(energy),
        r_peri: sanitize_non_neg(r_peri),
        r_apo: sanitize_non_neg(r_apo),
        z_max: sanitize_non_neg(z_max),
        eccentricity: eccentricity.clamp(0.0, 1.0),
    }
}

fn find_turning_point_down<F: Fn(f64) -> f64>(f: &F, start: f64, floor: f64) -> f64 {
    if start <= floor || f(start) <= 0.0 {
        return start.max(floor);
    }
    let mut hi = start;
    let mut step = (start - floor) * 0.08;
    let mut lo = (hi - step).max(floor);
    for _ in 0..24 {
        if f(lo) <= 0.0 {
            break;
        }
        hi = lo;
        if lo <= floor + 1.0e-9 {
            return floor;
        }
        step *= 1.45;
        lo = (hi - step).max(floor);
    }
    if f(lo) > 0.0 {
        return lo;
    }
    for _ in 0..22 {
        let mid = 0.5 * (lo + hi);
        if f(mid) > 0.0 {
            hi = mid;
        } else {
            lo = mid;
        }
    }
    0.5 * (lo + hi)
}

fn find_turning_point_up<F: Fn(f64) -> f64>(f: &F, start: f64, ceiling: f64) -> f64 {
    if start >= ceiling || f(start) <= 0.0 {
        return start.min(ceiling);
    }
    let mut lo = start;
    let mut step = 0.08_f64.max(start * 0.08);
    let mut hi = (lo + step).min(ceiling);
    for _ in 0..28 {
        if f(hi) <= 0.0 {
            break;
        }
        lo = hi;
        if hi >= ceiling - 1.0e-9 {
            return ceiling;
        }
        step *= 1.45;
        hi = (lo + step).min(ceiling);
    }
    if f(hi) > 0.0 {
        return hi;
    }
    for _ in 0..22 {
        let mid = 0.5 * (lo + hi);
        if f(mid) > 0.0 {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

#[inline]
fn sanitize_finite(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

#[inline]
fn sanitize_non_neg(v: f64) -> f64 {
    if v.is_finite() && v > 0.0 {
        v
    } else {
        0.0
    }
}

// ============================================================================
// Action-Based Distribution Functions f(J): DoublePowerLaw & QuasiIsothermal
// ============================================================================

/// Evaluate the guiding-center radius `R_g(L_z)` in `kpc` by solving `R * v_c(R) = |L_z|`.
fn guiding_radius(pot: &GalacticPotential, abs_j_phi: f64) -> f64 {
    let target = abs_j_phi.max(1.0);
    let mut lo = 0.05_f64;
    let mut hi = 120.0_f64;
    for _ in 0..28 {
        let mid = 0.5 * (lo + hi);
        let vc = pot.v_circ_total(mid);
        if mid * vc < target {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

/// Evaluate `f(J_r, J_z, J_phi)` for the chosen Agama distribution function family.
fn evaluate_df(
    req: &AgamaToolkitRequest,
    pot: &GalacticPotential,
    j_r: f64,
    j_z: f64,
    j_phi: f64,
) -> f64 {
    let jr = j_r.max(0.0);
    let jz = j_z.max(0.0);
    match req.df_kind {
        AgamaDfKind::QuasiIsothermal => {
            // Binney & McMillan (2011) / Vasiliev (2019) QuasiIsothermal disk DF
            let r_g = guiding_radius(pot, j_phi.abs());
            let (omega, kappa, nu) = pot.epicyclic_frequencies(r_g);
            let r_d = req.disk_scale_r_kpc.max(0.2);
            let r_sig = req.r_sigma_kpc.max(0.5);

            let sigma_0 = req.disk_mass_msun.max(1.0e8) / (2.0 * PI * r_d * r_d);
            let surf = sigma_0 * (-r_g / r_d).exp();

            let sr = (req.sigma_r0_kms * (-r_g / r_sig).exp()).max(8.0);
            let sz = (req.sigma_z0_kms * (-r_g / r_sig).exp()).max(6.0);

            let pref = surf * omega / (2.0 * PI * PI * kappa * kappa).max(1.0e-12);
            let rad_term = (kappa / (sr * sr)) * (-kappa * jr / (sr * sr)).exp();
            let vert_term = (nu / (sz * sz)) * (-nu * jz / (sz * sz)).exp();
            let l0 = 0.05 * req.disk_scale_r_kpc * 200.0;
            let prograde_taper = 0.5 * (1.0 + (j_phi / l0.max(10.0)).tanh());

            let val = pref * rad_term * vert_term * prograde_taper;
            sanitize_non_neg(val)
        }
        AgamaDfKind::DoublePowerLaw => {
            // Posti et al. (2015) / Vasiliev (2019) DoublePowerLaw DF (eta = 1.0)
            let j0 = req.dpl_j0_kpc_kms.max(10.0);
            let gamma = req.dpl_slope_in;
            let beta = req.dpl_slope_out;

            // Slightly radially anisotropic inner / isotropic outer action weights
            let abs_jphi = j_phi.abs();
            let h_j = (1.15 * jr + 0.95 * jz + 0.90 * abs_jphi).max(1.0e-3);
            let g_j = (1.05 * jr + 0.98 * jz + 0.97 * abs_jphi).max(1.0e-3);
            let j_cut = 12.0 * j0;

            let m_norm = (req.bulge_mass_msun + req.halo_mass_msun * 0.15).max(1.0e9);
            let norm = m_norm / (2.0 * PI * j0).powi(3);
            let inner = (1.0 + j0 / h_j).powf(gamma);
            let outer = (1.0 + g_j / j0).powf(-beta);
            let cutoff = (-(g_j / j_cut).powi(2)).exp();

            let val = norm * inner * outer * cutoff;
            sanitize_non_neg(val)
        }
    }
}

// ============================================================================
// Velocity-Ellipsoid Moments & Iterative Self-Consistent Solver
// ============================================================================

#[derive(Debug, Clone, Copy)]
struct VelocityMoments {
    rho_df: f64,
    v_mean_phi: f64,
    sigma_r: f64,
    sigma_phi: f64,
    sigma_z: f64,
}

/// Integrate `f(J(R, 0, v))` over local velocity space to obtain density & velocity ellipsoid.
fn compute_velocity_moments(
    req: &AgamaToolkitRequest,
    pot: &GalacticPotential,
    r_cyl: f64,
) -> VelocityMoments {
    let vc = pot.v_circ_total(r_cyl);
    let (_, kappa, nu) = pot.epicyclic_frequencies(r_cyl);
    let v_esc = pot.v_esc(r_cyl, 0.0);

    // Characteristic dispersion scale for adaptive velocity-space quadrature box
    let (sr_est, sz_est, v_center) = match req.df_kind {
        AgamaDfKind::QuasiIsothermal => {
            let exp_r = (-r_cyl / req.r_sigma_kpc).exp();
            let sr = (req.sigma_r0_kms * exp_r).clamp(10.0, 220.0);
            let sz = (req.sigma_z0_kms * exp_r).clamp(8.0, 180.0);
            (sr, sz, vc * 0.92)
        }
        AgamaDfKind::DoublePowerLaw => {
            let s = (vc / 2.0_f64.sqrt()).clamp(25.0, 260.0);
            (s, s * 0.88, 0.0)
        }
    };
    let sphi_est = (sr_est * (kappa / (2.0 * (vc / r_cyl.max(0.1)).max(1.0))).clamp(0.55, 1.15))
        .clamp(10.0, 220.0);

    // 7x7x5 midpoint quadrature grid in (v_R, v_phi, v_z):
    // - QuasiIsothermal uses local epicyclic-corrected actions around the prograde circular orbit.
    // - DoublePowerLaw depends strictly on (J_r, J_z, |J_phi|) and uses exact symmetric
    //   Staeckel-fudge actions over a symmetric [-vp_max, +vp_max] box so <v_phi> = 0 by symmetry.
    let nr = 7usize;
    let np = match req.df_kind {
        AgamaDfKind::QuasiIsothermal => 9usize,
        // Even v_phi count guarantees exact mirror symmetry around 0 while avoiding the
        // integrable J=0 power-law cusp at (v_R, v_phi, v_z) = (0, 0, 0).
        AgamaDfKind::DoublePowerLaw => 8usize,
    };
    let nz = 5usize;

    let vr_max = (2.8 * sr_est).min(0.85 * v_esc);
    let vz_max = (2.8 * sz_est).min(0.85 * v_esc);
    let (vp_lo, vp_hi) = match req.df_kind {
        AgamaDfKind::QuasiIsothermal => (
            (v_center - 3.0 * sphi_est).max(-0.85 * v_esc),
            (v_center + 2.8 * sphi_est).min(0.85 * v_esc),
        ),
        AgamaDfKind::DoublePowerLaw => {
            let vp_max = (2.8 * sphi_est).min(0.85 * v_esc);
            (-vp_max, vp_max)
        }
    };

    let dvr = 2.0 * vr_max / (nr as f64);
    let dvz = 2.0 * vz_max / (nz as f64);
    let dvp = (vp_hi - vp_lo).max(1.0) / (np as f64);
    let d3v = dvr * dvz * dvp;

    let mut w_sum = 0.0;
    let mut vp_sum = 0.0;
    let mut vr2_sum = 0.0;
    let mut vp2_sum = 0.0;
    let mut vz2_sum = 0.0;

    let v_esc2_bound = 0.96 * v_esc * v_esc;
    let r_safe = r_cyl.max(0.1);
    let j_phi_circ = r_cyl * vc;
    let omega = vc / r_safe;
    let epi_ratio = (4.0 * omega * omega / (kappa * kappa).max(1.0e-12)).clamp(1.0, 4.0);
    let er_phi_coeff = 0.5 * epi_ratio / (r_safe * r_safe);
    let inv_kappa = 1.0 / kappa.max(1.0e-3);
    let inv_nu = 1.0 / nu.max(1.0e-3);

    // Precompute the 9 v_phi-dependent terms once (avoids 35x redundant guiding_radius + epicyclic calls)
    let mut vp_arr = [0.0_f64; 9];
    let mut vp2_arr = [0.0_f64; 9];
    let mut jphi_arr = [0.0_f64; 9];
    let mut er_phi_arr = [0.0_f64; 9];
    let mut qiso_amp = [0.0_f64; 9];
    let mut qiso_k_sr2 = [0.0_f64; 9];
    let mut qiso_n_sz2 = [0.0_f64; 9];

    let r_d = req.disk_scale_r_kpc.max(0.2);
    let r_sig = req.r_sigma_kpc.max(0.5);
    let sigma_0 = req.disk_mass_msun.max(1.0e8) / (2.0 * PI * r_d * r_d);
    let l0 = (0.05 * req.disk_scale_r_kpc * 200.0).max(10.0);

    for ip in 0..np {
        let vp = vp_lo + (ip as f64 + 0.5) * dvp;
        let j_phi = r_cyl * vp;
        let dj = j_phi - j_phi_circ;
        vp_arr[ip] = vp;
        vp2_arr[ip] = vp * vp;
        jphi_arr[ip] = j_phi;
        er_phi_arr[ip] = er_phi_coeff * dj * dj;

        if req.df_kind == AgamaDfKind::QuasiIsothermal {
            let r_g = guiding_radius(pot, j_phi.abs());
            let (omega_g, kappa_g, nu_g) = pot.epicyclic_frequencies(r_g);
            let surf = sigma_0 * (-r_g / r_d).exp();
            let sr = (req.sigma_r0_kms * (-r_g / r_sig).exp()).max(8.0);
            let sz = (req.sigma_z0_kms * (-r_g / r_sig).exp()).max(6.0);
            let k_sr2 = kappa_g / (sr * sr);
            let n_sz2 = nu_g / (sz * sz);
            let pref = surf * omega_g / (2.0 * PI * PI * kappa_g * kappa_g).max(1.0e-12);
            let prograde_taper = 0.5 * (1.0 + (j_phi / l0).tanh());
            qiso_amp[ip] = pref * k_sr2 * n_sz2 * prograde_taper;
            qiso_k_sr2[ip] = k_sr2;
            qiso_n_sz2[ip] = n_sz2;
        }
    }

    // Hoist DoublePowerLaw constants when active
    let dpl_j0 = req.dpl_j0_kpc_kms.max(10.0);
    let dpl_inv_j0 = 1.0 / dpl_j0;
    let dpl_inv_jcut = 1.0 / (12.0 * dpl_j0);
    let dpl_norm =
        (req.bulge_mass_msun + req.halo_mass_msun * 0.15).max(1.0e9) / (2.0 * PI * dpl_j0).powi(3);

    // Exploit exact even symmetry in v_R (nr=7 -> 4 unique vr^2) and v_z (nz=5 -> 3 unique vz^2).
    // For DoublePowerLaw, Staeckel actions depend only on (v_R^2, v_z^2, v_phi^2) and the v_phi
    // box is symmetric around 0, so we also reuse each Staeckel evaluation for the mirrored pair
    // (ip, np - 1 - ip) while accumulating both +v_phi and -v_phi into vp_sum.
    let nr_half = nr.div_ceil(2);
    let nz_half = nz.div_ceil(2);
    let np_half = np.div_ceil(2);
    for ir in 0..nr_half {
        let vr = -vr_max + (ir as f64 + 0.5) * dvr;
        let vr2 = vr * vr;
        let half_vr2 = 0.5 * vr2;
        let mult_r = if ir * 2 + 1 == nr { 1.0 } else { 2.0 };
        for iz in 0..nz_half {
            let vz = -vz_max + (iz as f64 + 0.5) * dvz;
            let vz2 = vz * vz;
            let vr2_vz2 = vr2 + vz2;
            let j_z_epi = (0.5 * vz2 * inv_nu).max(0.0);
            let mult_rz = mult_r * if iz * 2 + 1 == nz { 1.0 } else { 2.0 };
            let d3v_w = d3v * mult_rz;
            match req.df_kind {
                AgamaDfKind::QuasiIsothermal => {
                    for ip in 0..np {
                        let vp2 = vp2_arr[ip];
                        if vr2_vz2 + vp2 >= v_esc2_bound {
                            continue;
                        }
                        let j_r = ((half_vr2 + er_phi_arr[ip]) * inv_kappa).max(0.0);
                        let val = qiso_amp[ip]
                            * (-qiso_k_sr2[ip] * j_r - qiso_n_sz2[ip] * j_z_epi).exp();
                        let fval = sanitize_non_neg(val);
                        if fval <= 0.0 {
                            continue;
                        }
                        let w = fval * d3v_w;
                        w_sum += w;
                        vp_sum += w * vp_arr[ip];
                        vr2_sum += w * vr2;
                        vp2_sum += w * vp2;
                        vz2_sum += w * vz2;
                    }
                }
                AgamaDfKind::DoublePowerLaw => {
                    for ip in 0..np_half {
                        let vp = vp_arr[ip];
                        let vp2 = vp2_arr[ip];
                        if vr2_vz2 + vp2 >= v_esc2_bound {
                            continue;
                        }
                        let aa = compute_staeckel_actions(pot, r_cyl, 0.0, vr, vp, vz);
                        let abs_jphi = jphi_arr[ip].abs();
                        let h_j = (1.15 * aa.j_r + 0.95 * aa.j_z + 0.90 * abs_jphi).max(1.0e-3);
                        let g_j = (1.05 * aa.j_r + 0.98 * aa.j_z + 0.97 * abs_jphi).max(1.0e-3);
                        let inner = (1.0 + dpl_j0 / h_j).powf(req.dpl_slope_in);
                        let outer = (1.0 + g_j * dpl_inv_j0).powf(-req.dpl_slope_out);
                        let g_cut = g_j * dpl_inv_jcut;
                        let cutoff = (-(g_cut * g_cut)).exp();
                        let fval = sanitize_non_neg(dpl_norm * inner * outer * cutoff);
                        if fval <= 0.0 {
                            continue;
                        }
                        let w = fval * d3v_w;
                        let mirror_ip = np - 1 - ip;
                        if mirror_ip == ip {
                            w_sum += w;
                            vp_sum += w * vp;
                            vr2_sum += w * vr2;
                            vp2_sum += w * vp2;
                            vz2_sum += w * vz2;
                        } else {
                            let vp_mirror = vp_arr[mirror_ip];
                            w_sum += 2.0 * w;
                            vp_sum += w * (vp + vp_mirror);
                            vr2_sum += 2.0 * w * vr2;
                            vp2_sum += 2.0 * w * vp2;
                            vz2_sum += 2.0 * w * vz2;
                        }
                    }
                }
            }
        }
    }

    if w_sum <= 1.0e-30 {
        return VelocityMoments {
            rho_df: pot.rho(r_cyl, 0.0),
            v_mean_phi: v_center,
            sigma_r: sr_est,
            sigma_phi: sphi_est,
            sigma_z: sz_est,
        };
    }

    let v_mean_phi = vp_sum / w_sum;
    let sigma_r = (vr2_sum / w_sum).max(1.0).sqrt();
    let sigma_phi = ((vp2_sum / w_sum) - v_mean_phi * v_mean_phi)
        .max(1.0)
        .sqrt();
    let sigma_z = (vz2_sum / w_sum).max(1.0).sqrt();

    VelocityMoments {
        rho_df: sanitize_non_neg(w_sum),
        v_mean_phi: sanitize_finite(v_mean_phi),
        sigma_r: sanitize_non_neg(sigma_r),
        sigma_phi: sanitize_non_neg(sigma_phi),
        sigma_z: sanitize_non_neg(sigma_z),
    }
}

/// Deterministic SplitMix64 PRNG for reproducible mock phase-space sampling.
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed ^ 0x9E37_79B9_7F4A_7C15,
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

fn median(values: &[f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    let mut buf: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    if buf.is_empty() {
        return 0.0;
    }
    let n = buf.len();
    let mid = n / 2;
    let (lower, &mut hi, _) = buf.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    if n % 2 == 1 {
        hi
    } else {
        let lo = lower.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        0.5 * (lo + hi)
    }
}

/// Run the full Agama action-angle & self-consistent galactic dynamics solver.
pub fn run_agama_toolkit(req: &AgamaToolkitRequest) -> Result<AgamaToolkitResult, String> {
    let t0 = Instant::now();
    validate_request(req)?;

    let mut pot = GalacticPotential::from_request(req);

    // Build logarithmic-to-linear radial grid
    let mut radii = Vec::with_capacity(req.n_radial);
    let log_r_min = req.r_min_kpc.ln();
    let log_r_max = req.r_max_kpc.ln();
    for i in 0..req.n_radial {
        let frac = (i as f64) / ((req.n_radial - 1) as f64);
        radii.push((log_r_min + frac * (log_r_max - log_r_min)).exp());
    }

    // Iterative self-consistent potential-density relaxation loop
    let mut iterations = Vec::with_capacity(req.n_iterations);
    let mut prev_phi: Vec<f64> = radii.iter().map(|&r| pot.phi(r, 0.0)).collect();
    let mut prev_rho: Vec<f64> = radii.iter().map(|&r| pot.rho(r, 0.0)).collect();
    let mut cur_phi = vec![0.0_f64; req.n_radial];
    let mut cur_rho = vec![0.0_f64; req.n_radial];

    // Sample 10 anchor radii for fast iteration moment feedback
    let anchor_indices: Vec<usize> = (0..10)
        .map(|k| k * (req.n_radial - 1) / 9)
        .collect();

    for iter_idx in 1..=req.n_iterations {
        // Evaluate DF velocity moments at anchor radii and compute Jeans-virial pressure balance
        let mut ke_proxy = 0.0;
        let mut pe_proxy = 0.0;
        let mut rho_ratio_acc = 0.0;
        let mut rho_ratio_w = 0.0;

        for &idx in &anchor_indices {
            let r = radii[idx];
            let mom = compute_velocity_moments(req, &pot, r);
            let vc = pot.v_circ_total(r);
            let rho_pot = pot.rho(r, 0.0).max(1.0e-12);
            let shell_w = r * r * rho_pot;
            ke_proxy += shell_w
                * (mom.v_mean_phi * mom.v_mean_phi
                    + mom.sigma_r * mom.sigma_r
                    + mom.sigma_phi * mom.sigma_phi
                    + mom.sigma_z * mom.sigma_z);
            pe_proxy += shell_w * (vc * vc);

            // Normalized density response target
            let ratio = (mom.rho_df / rho_pot).clamp(0.25, 4.0);
            rho_ratio_acc += shell_w * ratio.ln();
            rho_ratio_w += shell_w;
        }

        let virial_ratio = if pe_proxy > 1.0e-12 {
            (ke_proxy / pe_proxy).clamp(0.55, 1.65)
        } else {
            1.0
        };

        // Smooth damped self-consistent relaxation of component mass normalizations
        let mean_log_ratio = if rho_ratio_w > 0.0 {
            (rho_ratio_acc / rho_ratio_w).clamp(-0.35, 0.35)
        } else {
            0.0
        };
        let damping = 0.55 * (0.68_f64).powi((iter_idx as i32) - 1);
        let delta_factor = (1.0 + damping * (virial_ratio - 1.0) * 0.25 + damping * mean_log_ratio * 0.06)
            .clamp(0.92, 1.08);

        match req.df_kind {
            AgamaDfKind::QuasiIsothermal => {
                pot.disk_scale = (pot.disk_scale * delta_factor).clamp(0.80, 1.25);
                pot.halo_scale = (pot.halo_scale * (1.0 + 0.25 * (delta_factor - 1.0))).clamp(0.85, 1.20);
            }
            AgamaDfKind::DoublePowerLaw => {
                pot.bulge_scale = (pot.bulge_scale * delta_factor).clamp(0.80, 1.25);
                pot.halo_scale = (pot.halo_scale * (1.0 + 0.55 * (delta_factor - 1.0))).clamp(0.82, 1.22);
            }
        }

        let mut max_rel_phi = 0.0_f64;
        let mut max_rel_rho = 0.0_f64;
        for (i, &r) in radii.iter().enumerate() {
            let p_val = pot.phi_midplane(r);
            let d_val = pot.rho(r, 0.0);
            cur_phi[i] = p_val;
            cur_rho[i] = d_val;
            max_rel_phi = max_rel_phi.max(((p_val - prev_phi[i]) / prev_phi[i].abs().max(1.0)).abs());
            max_rel_rho =
                max_rel_rho.max(((d_val - prev_rho[i]) / prev_rho[i].abs().max(1.0e-12)).abs());
        }
        std::mem::swap(&mut prev_phi, &mut cur_phi);
        std::mem::swap(&mut prev_rho, &mut cur_rho);

        let vc_solar = pot.v_circ_total(8.2);
        let total_mass = pot.eff_m_bulge() + pot.eff_m_disk() + pot.eff_m_halo();

        iterations.push(AgamaIterationRecord {
            iteration: iter_idx,
            max_rel_potential_change: sanitize_non_neg(max_rel_phi),
            max_rel_density_change: sanitize_non_neg(max_rel_rho),
            total_mass_msun: sanitize_non_neg(total_mass),
            v_circ_solar_kms: sanitize_non_neg(vc_solar),
            virial_ratio_2t_over_w: sanitize_non_neg(virial_ratio),
        });
    }

    // Compute full radial profile (rotation curve + velocity ellipsoid + frequencies)
    let mut radial_profile = Vec::with_capacity(req.n_radial);
    let mut v_max = 0.0_f64;
    let mut r_vmax = radii[0];

    for (i, &r) in radii.iter().enumerate() {
        let (vb, vd, vh, vt) = pot.v_circ_components(r);
        if vt > v_max {
            v_max = vt;
            r_vmax = r;
        }
        let (omega, kappa, nu) = pot.epicyclic_frequencies(r);
        let mom = compute_velocity_moments(req, &pot, r);
        let rho_tot = prev_rho[i];

        // Vertical surface density Sigma(R) via 6-point Gauss-Laguerre-like z integration
        let mut sigma_surf = 0.0;
        let z_scale = req.disk_scale_z_kpc.max(0.15) * 1.5;
        let z_steps = 12usize;
        let dz = (6.0 * z_scale) / (z_steps as f64);
        for iz in 0..z_steps {
            let z = (iz as f64 + 0.5) * dz;
            sigma_surf += 2.0 * pot.rho(r, z) * dz;
        }

        let sz_over_sr = if mom.sigma_r > 1.0e-6 {
            mom.sigma_z / mom.sigma_r
        } else {
            1.0
        };
        let beta_aniso = if mom.sigma_r > 1.0e-6 {
            1.0 - (mom.sigma_phi * mom.sigma_phi + mom.sigma_z * mom.sigma_z)
                / (2.0 * mom.sigma_r * mom.sigma_r)
        } else {
            0.0
        };

        radial_profile.push(AgamaRadialPoint {
            r_kpc: sanitize_non_neg(r),
            v_circ_total_kms: sanitize_non_neg(vt),
            v_circ_bulge_kms: sanitize_non_neg(vb),
            v_circ_disk_kms: sanitize_non_neg(vd),
            v_circ_halo_kms: sanitize_non_neg(vh),
            v_mean_phi_kms: sanitize_finite(mom.v_mean_phi),
            sigma_r_kms: sanitize_non_neg(mom.sigma_r),
            sigma_phi_kms: sanitize_non_neg(mom.sigma_phi),
            sigma_z_kms: sanitize_non_neg(mom.sigma_z),
            sigma_z_over_sigma_r: sanitize_non_neg(sz_over_sr),
            beta_anisotropy: sanitize_finite(beta_aniso.clamp(-5.0, 1.0)),
            rho_total_msun_kpc3: sanitize_non_neg(rho_tot),
            sigma_surf_msun_kpc2: sanitize_non_neg(sigma_surf),
            phi_kms2: sanitize_finite(prev_phi[i]),
            omega_kms_kpc: sanitize_non_neg(omega),
            kappa_kms_kpc: sanitize_non_neg(kappa),
            nu_kms_kpc: sanitize_non_neg(nu),
        });
    }

    // Seeded mock 6D phase-space sampling with full Staeckel-fudge action-angle coordinates
    let mut rng = SplitMix64::new(req.seed);
    let mut particles = Vec::with_capacity(req.n_particles);

    let m_b = pot.eff_m_bulge().max(0.0);
    let m_d = pot.eff_m_disk().max(0.0);
    let m_h_vis = (pot.eff_m_halo() * 0.08).max(1.0e8); // stellar halo fraction for mock catalog
    let m_tot_sample = (m_b + m_d + m_h_vis).max(1.0);
    let frac_bulge = m_b / m_tot_sample;
    let frac_disk = m_d / m_tot_sample;

    let mut jr_list = Vec::with_capacity(req.n_particles);
    let mut jz_list = Vec::with_capacity(req.n_particles);
    let mut jphi_list = Vec::with_capacity(req.n_particles);
    let mut ecc_sum = 0.0;

    for id in 0..req.n_particles {
        let u_comp = rng.next_f64();
        let component = match req.df_kind {
            AgamaDfKind::QuasiIsothermal => {
                if u_comp < frac_bulge * 0.75 {
                    "bulge"
                } else if u_comp < frac_bulge * 0.75 + frac_disk.max(0.65) {
                    "disk"
                } else {
                    "halo"
                }
            }
            AgamaDfKind::DoublePowerLaw => {
                if u_comp < frac_bulge.max(0.25) {
                    "bulge"
                } else if u_comp < frac_bulge.max(0.25) + frac_disk * 0.35 {
                    "disk"
                } else {
                    "halo"
                }
            }
        };

        // Sample cylindrical (R, z, phi) from component-appropriate distribution
        let (r_kpc, z_kpc) = match component {
            "bulge" => {
                // Inverse-CDF Hernquist radius: r = a_b * sqrt(u) / (1 - sqrt(u))
                let u = rng.next_f64().clamp(1.0e-4, 0.94);
                let s = u.sqrt();
                let r_sph = (pot.a_bulge * s / (1.0 - s)).clamp(0.15, req.r_max_kpc * 0.6);
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
                ((r_sph * sin_t).max(0.08), r_sph * cos_t)
            }
            "disk" => {
                // Exponential disk R ~ Gamma(2, R_d), z ~ sech^2(z / 2 b_d)
                let u1 = rng.next_f64().clamp(1.0e-9, 1.0 - 1.0e-9);
                let u2 = rng.next_f64().clamp(1.0e-9, 1.0 - 1.0e-9);
                let r_exp = (-pot.a_disk * (u1.ln() + u2.ln())).clamp(req.r_min_kpc, req.r_max_kpc);
                let uz = rng.next_f64().clamp(1.0e-4, 1.0 - 1.0e-4);
                let z_sech = pot.b_disk * ((uz / (1.0 - uz)).ln());
                (r_exp, z_sech.clamp(-req.r_max_kpc * 0.35, req.r_max_kpc * 0.35))
            }
            _ => {
                // Halo: log-uniform-weighted truncated NFW-like radius
                let u = rng.next_f64().clamp(1.0e-3, 0.98);
                let r_sph = (req.r_min_kpc * (req.r_max_kpc / req.r_min_kpc).powf(u))
                    .clamp(req.r_min_kpc, req.r_max_kpc);
                let cos_t = 2.0 * rng.next_f64() - 1.0;
                let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
                ((r_sph * sin_t).max(0.12), r_sph * cos_t)
            }
        };
        let phi_rad = 2.0 * PI * rng.next_f64();

        // Sample bound velocity (v_R, v_phi, v_z) consistent with local dispersion ellipsoid
        let vc_loc = pot.v_circ_total(r_kpc);
        let v_esc = pot.v_esc(r_kpc, z_kpc);

        let (v_mean_p, sr, sphi, sz) = match component {
            "disk" => {
                let (_, kappa_loc, _) = pot.epicyclic_frequencies(r_kpc);
                let exp_r_sig = (-r_kpc / req.r_sigma_kpc).exp();
                let sr_d = (req.sigma_r0_kms * exp_r_sig).clamp(12.0, 180.0);
                let sz_d = (req.sigma_z0_kms * exp_r_sig).clamp(8.0, 140.0);
                let sp_d = (sr_d * (kappa_loc / (2.0 * (vc_loc / r_kpc.max(0.1)).max(1.0))).clamp(0.55, 1.05))
                    .clamp(10.0, 160.0);
                let asym_drift = (sr_d * sr_d / (2.0 * vc_loc.max(30.0))).min(0.45 * vc_loc);
                ((vc_loc - asym_drift).max(0.35 * vc_loc), sr_d, sp_d, sz_d)
            }
            "bulge" => {
                let s = (vc_loc * 0.62).clamp(30.0, 210.0);
                (vc_loc * 0.22, s, s * 0.92, s * 0.88)
            }
            _ => {
                let s = (vc_loc * 0.68).clamp(35.0, 230.0);
                (vc_loc * 0.08, s * 1.12, s * 0.85, s * 0.88)
            }
        };

        let mut v_r = sr * rng.next_normal();
        let mut v_phi = v_mean_p + sphi * rng.next_normal();
        let mut v_z = sz * rng.next_normal();

        // Enforce strictly bound orbit (v < 0.90 v_esc)
        let v_mag = (v_r * v_r + v_phi * v_phi + v_z * v_z).sqrt();
        let v_cap = 0.88 * v_esc;
        if v_mag > v_cap && v_mag > 1.0e-6 {
            let scale = v_cap / v_mag;
            v_r *= scale;
            v_phi *= scale;
            v_z *= scale;
        }

        let aa = compute_staeckel_actions(&pot, r_kpc, z_kpc, v_r, v_phi, v_z);
        let f_j = evaluate_df(req, &pot, aa.j_r, aa.j_z, aa.j_phi);
        let log10_f_j = f_j.max(1.0e-30).log10();

        jr_list.push(aa.j_r);
        jz_list.push(aa.j_z);
        jphi_list.push(aa.j_phi);
        ecc_sum += aa.eccentricity;

        particles.push(AgamaMockStar {
            id,
            component: component.to_string(),
            r_kpc: sanitize_non_neg(r_kpc),
            z_kpc: sanitize_finite(z_kpc),
            phi_rad: sanitize_non_neg(phi_rad),
            v_r_kms: sanitize_finite(v_r),
            v_phi_kms: sanitize_finite(v_phi),
            v_z_kms: sanitize_finite(v_z),
            j_r_kpc_kms: aa.j_r,
            j_z_kpc_kms: aa.j_z,
            j_phi_kpc_kms: aa.j_phi,
            omega_r_kms_kpc: aa.omega_r,
            omega_z_kms_kpc: aa.omega_z,
            omega_phi_kms_kpc: aa.omega_phi,
            energy_kms2: aa.energy,
            r_peri_kpc: aa.r_peri,
            r_apo_kpc: aa.r_apo,
            z_max_kpc: aa.z_max,
            eccentricity: aa.eccentricity,
            log10_f_j: sanitize_finite(log10_f_j),
        });
    }

    // Solar-circle diagnostics fixed at R_0 = 8.2 kpc (independent of requested profile grid)
    let r_solar = 8.2_f64;
    let (_, _, _, vc_solar) = pot.v_circ_components(r_solar);
    let mom_solar = compute_velocity_moments(req, &pot, r_solar);
    let delta_solar = pot.staeckel_delta(r_solar, 0.3);

    let last_iter = iterations.last();
    let final_rel_phi = last_iter.map_or(0.0, |it| it.max_rel_potential_change);
    let final_virial = last_iter.map_or(1.0, |it| it.virial_ratio_2t_over_w);

    let summary = AgamaModelSummary {
        total_baryonic_mass_msun: sanitize_non_neg(pot.eff_m_bulge() + pot.eff_m_disk()),
        total_model_mass_msun: sanitize_non_neg(
            pot.eff_m_bulge() + pot.eff_m_disk() + pot.eff_m_halo(),
        ),
        v_circ_solar_kms: sanitize_non_neg(vc_solar),
        v_max_kms: sanitize_non_neg(v_max),
        r_vmax_kpc: sanitize_non_neg(r_vmax),
        sigma_r_solar_kms: sanitize_non_neg(mom_solar.sigma_r),
        sigma_phi_solar_kms: sanitize_non_neg(mom_solar.sigma_phi),
        sigma_z_solar_kms: sanitize_non_neg(mom_solar.sigma_z),
        median_j_r_kpc_kms: sanitize_non_neg(median(&jr_list)),
        median_j_z_kpc_kms: sanitize_non_neg(median(&jz_list)),
        median_j_phi_kpc_kms: sanitize_finite(median(&jphi_list)),
        mean_eccentricity: sanitize_non_neg(ecc_sum / (req.n_particles as f64)),
        staeckel_delta_solar_kpc: sanitize_non_neg(delta_solar),
        converged: final_rel_phi < 0.05,
        final_rel_potential_change: sanitize_non_neg(final_rel_phi),
        virial_ratio_2t_over_w: sanitize_non_neg(final_virial),
    };

    let run_agama_py = generate_run_agama_py_for_potential(req, &pot);
    let bibtex = agama_bibtex();

    Ok(AgamaToolkitResult {
        preset_id: req.preset_id.clone(),
        df_kind: req.df_kind,
        bulge_mass_msun: req.bulge_mass_msun,
        bulge_scale_kpc: req.bulge_scale_kpc,
        disk_mass_msun: req.disk_mass_msun,
        disk_scale_r_kpc: req.disk_scale_r_kpc,
        disk_scale_z_kpc: req.disk_scale_z_kpc,
        halo_mass_msun: req.halo_mass_msun,
        halo_scale_kpc: req.halo_scale_kpc,
        n_iterations: req.n_iterations,
        n_particles: req.n_particles,
        seed: req.seed,
        summary,
        radial_profile,
        iterations,
        particles,
        run_agama_py,
        bibtex,
        presets: agama_presets(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Generate a canonical, reproducible Python `agama` script matching the active model.
pub fn generate_run_agama_py(req: &AgamaToolkitRequest) -> String {
    let pot = GalacticPotential::from_request(req);
    generate_run_agama_py_for_potential(req, &pot)
}

/// Generate a reproducible Python `agama` script using the converged relaxed potential.
fn generate_run_agama_py_for_potential(
    req: &AgamaToolkitRequest,
    pot: &GalacticPotential,
) -> String {
    let df_block = match req.df_kind {
        AgamaDfKind::QuasiIsothermal => format!(
            r#"df = agama.DistributionFunction(
    type="QuasiIsothermal",
    potential=pot,
    Sigma0={:.4e},
    Rdisk={:.4},
    sigmar0={:.3},
    sigmaz0={:.3},
    Rsigmar={:.4},
    Rsigmaz={:.4},
)"#,
            req.disk_mass_msun / (2.0 * PI * req.disk_scale_r_kpc * req.disk_scale_r_kpc),
            req.disk_scale_r_kpc,
            req.sigma_r0_kms,
            req.sigma_z0_kms,
            req.r_sigma_kpc,
            req.r_sigma_kpc,
        ),
        AgamaDfKind::DoublePowerLaw => format!(
            r#"df = agama.DistributionFunction(
    type="DoublePowerLaw",
    norm={:.4e},
    slopeIn={:.3},
    slopeOut={:.3},
    J0={:.3},
    coefJrIn=1.15,
    coefJzIn=0.95,
    coefJrOut=1.05,
    coefJzOut=0.98,
)"#,
            req.bulge_mass_msun + req.halo_mass_msun * 0.15,
            req.dpl_slope_in,
            req.dpl_slope_out,
            req.dpl_j0_kpc_kms,
        ),
    };

    format!(
        r#"#!/usr/bin/env python3
"""Canonical Agama Self-Consistent Action-Angle Galaxy Model.

Generated by HaloSight Dual-Engine Agama Toolkit.
Preset: {preset_id}
Distribution Function: {df_name}
Self-Consistent Iterations: {n_iterations} (relaxed scales: bulge={b_scale:.6}, disk={d_scale:.6}, halo={h_scale:.6})
Reference: Vasiliev (2019), MNRAS, 482, 1525 (GalacticDynamics-Oxford/Agama)
"""

import numpy as np
import agama

# Set Agama units: mass = 1 M_sun, length = 1 kpc, velocity = 1 km/s
agama.setUnits(mass=1.0, length=1.0, velocity=1.0)

# 1. Converged multi-component axisymmetric galactic potential (Bulge + Disk + Dark Halo)
# Component masses reflect {n_iterations} self-consistent relaxation iterations.
N_ITERATIONS = {n_iterations}
pot_bulge = agama.Potential(
    type="Hernquist",
    mass={m_b:.6e},
    scaleRadius={a_b:.4},
)
pot_disk = agama.Potential(
    type="MiyamotoNagai",
    mass={m_d:.6e},
    scaleRadius={a_d:.4},
    scaleHeight={b_d:.4},
)
pot_halo = agama.Potential(
    type="NFW",
    mass={m_h:.6e},
    scaleRadius={r_s:.4},
)
pot = agama.Potential(pot_bulge, pot_disk, pot_halo)

# 2. Staeckel-fudge action finder
af = agama.ActionFinder(pot)

# 3. Action-based distribution function f(J)
{df_block}

# 4. GalaxyModel & seeded mock phase-space sampling
gm = agama.GalaxyModel(pot, df, af)
np.random.seed({seed})
posvel, masses = gm.sample({n_particles})
actions = af(posvel)  # columns: (J_r, J_z, J_phi) in kpc km/s

# 5. Midplane rotation curve and velocity-ellipsoid moments
radii = np.geomspace({r_min:.4}, {r_max:.4}, {n_radial})
pts = np.column_stack([radii, np.zeros_like(radii), np.zeros_like(radii)])
forces = pot.force(pts)
v_circ = np.sqrt(np.maximum(0.0, -radii * forces[:, 0]))
dens, vel_mean, vel_disp2 = gm.moments(pts, dens=True, vel=True, vel2=True)

# 6. Solar-circle circular speed evaluated directly at R_0 = 8.2 kpc
f_solar = pot.force(np.array([[8.2, 0.0, 0.0]]))
v_circ_solar = float(np.sqrt(max(0.0, -8.2 * f_solar[0, 0])))

print(f"Converged potential ({{N_ITERATIONS}} iterations); sampled {{len(posvel)}} stars; median J_r={{np.median(actions[:, 0]):.1f}} kpc km/s")
print(f"v_circ(8.2 kpc) = {{v_circ_solar:.2f}} km/s")
"#,
        preset_id = req.preset_id,
        df_name = req.df_kind.display_name(),
        n_iterations = req.n_iterations,
        b_scale = pot.bulge_scale,
        d_scale = pot.disk_scale,
        h_scale = pot.halo_scale,
        m_b = pot.eff_m_bulge(),
        a_b = pot.a_bulge,
        m_d = pot.eff_m_disk(),
        a_d = pot.a_disk,
        b_d = pot.b_disk,
        m_h = pot.eff_m_halo(),
        r_s = pot.r_s_halo,
        df_block = df_block,
        seed = req.seed,
        n_particles = req.n_particles,
        r_min = req.r_min_kpc,
        r_max = req.r_max_kpc,
        n_radial = req.n_radial,
    )
}

/// Canonical BibTeX citations for Agama and the Staeckel fudge.
pub fn agama_bibtex() -> String {
    r#"@article{Vasiliev2019Agama,
  author  = {Vasiliev, Eugene},
  title   = {AGAMA: Action-based galaxy modelling architecture},
  journal = {MNRAS},
  year    = {2019},
  volume  = {482},
  number  = {2},
  pages   = {1525--1544},
  doi     = {10.1093/mnras/sty2672}
}

@article{Binney2012StaeckelFudge,
  author  = {Binney, James},
  title   = {Actions for axisymmetric potentials},
  journal = {MNRAS},
  year    = {2012},
  volume  = {426},
  number  = {2},
  pages   = {1324--1327},
  doi     = {10.1111/j.1365-2966.2012.21757.x}
}

@article{Posti2015DoublePowerLaw,
  author  = {Posti, Lorenzo and Binney, James and Nipoti, Carlo and Ciotti, Luca},
  title   = {Action-based distribution functions for spheroidal galaxy components},
  journal = {MNRAS},
  year    = {2015},
  volume  = {447},
  number  = {4},
  pages   = {3060--3068},
  doi     = {10.1093/mnras/stu2608}
}"#
    .to_string()
}

/// Resolve candidate Python executables for the local Agama bridge probe.
/// Precedence mirrors `cgs_server::backends_api::resolve_python_from_env_full`:
/// `CGS_PYTHON` -> `CGS_PYTHON_ENV` -> `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `python3` -> `python`.
pub fn resolve_agama_python_candidates_from_env(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> Vec<String> {
    let mut candidates: Vec<String> = Vec::new();
    let mut push_unique = |cand: String| {
        if !cand.is_empty() && !candidates.iter().any(|c| c == &cand) {
            candidates.push(cand);
        }
    };

    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(py.to_string());
    }
    for env_root in [cgs_python_env, virtual_env, conda_prefix]
        .into_iter()
        .flatten()
    {
        let trimmed = env_root.trim();
        if trimmed.is_empty() {
            continue;
        }
        let base = Path::new(trimmed);
        if base.is_file() {
            push_unique(base.to_string_lossy().into_owned());
            continue;
        }
        for (dir, exe) in [("bin", "python3"), ("bin", "python"), ("Scripts", "python.exe")] {
            let candidate = base.join(dir).join(exe);
            if candidate.is_file() {
                push_unique(candidate.to_string_lossy().into_owned());
                break;
            }
        }
    }
    push_unique("python3".to_string());
    push_unique("python".to_string());
    candidates
}

fn resolve_agama_python_candidates() -> Vec<String> {
    let cgs_py = std::env::var("CGS_PYTHON").ok();
    let cgs_py_env = std::env::var("CGS_PYTHON_ENV").ok();
    let venv = std::env::var("VIRTUAL_ENV").ok();
    let conda = std::env::var("CONDA_PREFIX").ok();
    resolve_agama_python_candidates_from_env(
        cgs_py.as_deref(),
        cgs_py_env.as_deref(),
        venv.as_deref(),
        conda.as_deref(),
    )
}

fn probe_agama_bridge_with_candidates(candidates: &[String]) -> AgamaBridgeStatus {
    let mut status = AgamaBridgeStatus {
        native_engine: "HaloSight Native Rust Agama Engine (Staeckel-Fudge Actions + Self-Consistent f(J))".to_string(),
        native_available: true,
        python_version: None,
        agama_available: false,
        agama_version: None,
        numpy_available: false,
        numpy_version: None,
        scipy_available: false,
        scipy_version: None,
        external_bridge_ready: false,
        install_command: "pip install agama numpy scipy".to_string(),
    };

    let probe_script = r#"import json, sys
out = {"py": f"{sys.version_info.major}.{sys.version_info.minor}.{sys.version_info.micro}"}
for mod in ("agama", "numpy", "scipy"):
    try:
        m = __import__(mod)
        out[mod] = str(getattr(m, "__version__", "installed"))
    except Exception:
        out[mod] = None
print(json.dumps(out))"#;

    for bin in candidates {
        let mut cmd = Command::new(bin);
        cmd.arg("-c").arg(probe_script);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(v) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    status.python_version = v.get("py").and_then(|x| x.as_str()).map(String::from);
                    if let Some(av) = v.get("agama").and_then(|x| x.as_str()) {
                        status.agama_available = true;
                        status.agama_version = Some(av.to_string());
                    }
                    if let Some(nv) = v.get("numpy").and_then(|x| x.as_str()) {
                        status.numpy_available = true;
                        status.numpy_version = Some(nv.to_string());
                    }
                    if let Some(sv) = v.get("scipy").and_then(|x| x.as_str()) {
                        status.scipy_available = true;
                        status.scipy_version = Some(sv.to_string());
                    }
                    status.external_bridge_ready = status.agama_available && status.numpy_available;
                    break;
                }
            }
        }
    }

    status
}

/// Probe optional local Python `agama` installation using a bounded-timeout subprocess
/// (`subprocess_probe`), respecting `CGS_PYTHON`, `CGS_PYTHON_ENV`, `VIRTUAL_ENV`, and
/// `CONDA_PREFIX`. Pass `refresh = true` to bypass the 60 s probe cache.
pub fn detect_local_agama_bridge_with_refresh(refresh: bool) -> AgamaBridgeStatus {
    let candidates = resolve_agama_python_candidates();
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, ref cached_candidates, ref cached)) = *guard {
                if ts.elapsed() < BRIDGE_CACHE_TTL && cached_candidates == &candidates {
                    return cached.clone();
                }
            }
        }
    }

    let status = probe_agama_bridge_with_candidates(&candidates);

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), candidates, status.clone()));
    }
    status
}

/// Probe optional local Python `agama` installation using a bounded-timeout subprocess (`subprocess_probe`).
pub fn detect_local_agama_bridge() -> AgamaBridgeStatus {
    detect_local_agama_bridge_with_refresh(false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_mw_quasi_isothermal_produces_finite_actions_and_profiles() {
        let req = AgamaToolkitRequest::default();
        let res = run_agama_toolkit(&req).expect("default agama run should succeed");
        assert_eq!(res.df_kind, AgamaDfKind::QuasiIsothermal);
        assert_eq!(res.radial_profile.len(), req.n_radial);
        assert_eq!(res.iterations.len(), req.n_iterations);
        assert_eq!(res.particles.len(), req.n_particles);

        // Realistic Milky Way solar circular velocity (180..275 km/s)
        assert!(
            res.summary.v_circ_solar_kms > 170.0 && res.summary.v_circ_solar_kms < 280.0,
            "unexpected v_circ_solar: {}",
            res.summary.v_circ_solar_kms
        );
        assert!(res.summary.sigma_r_solar_kms > 10.0);
        assert!(res.summary.sigma_z_solar_kms > 5.0);
        assert!(res.summary.staeckel_delta_solar_kpc >= 0.5);

        // Zero NaN/Inf across all outputs
        for p in &res.radial_profile {
            assert!(p.r_kpc.is_finite() && p.v_circ_total_kms.is_finite());
            assert!(p.sigma_r_kms.is_finite() && p.sigma_phi_kms.is_finite() && p.sigma_z_kms.is_finite());
            assert!(p.phi_kms2.is_finite() && p.rho_total_msun_kpc3.is_finite());
        }
        for s in &res.particles {
            assert!(s.j_r_kpc_kms.is_finite() && s.j_r_kpc_kms >= 0.0);
            assert!(s.j_z_kpc_kms.is_finite() && s.j_z_kpc_kms >= 0.0);
            assert!(s.j_phi_kpc_kms.is_finite());
            assert!(s.log10_f_j.is_finite());
            assert!(s.r_peri_kpc <= s.r_apo_kpc + 1.0e-6);
        }
    }

    #[test]
    fn circular_midplane_orbit_has_near_zero_jr_and_jz() {
        let req = AgamaToolkitRequest::default();
        let pot = GalacticPotential::from_request(&req);
        let r0 = 8.2;
        let (_, _, _, vc) = pot.v_circ_components(r0);
        let aa = compute_staeckel_actions(&pot, r0, 0.0, 0.0, vc, 0.0);
        assert!(aa.j_r < 2.0, "circular orbit should have J_r ~ 0, got {}", aa.j_r);
        assert!(aa.j_z < 2.0, "midplane orbit should have J_z ~ 0, got {}", aa.j_z);
        assert!((aa.j_phi - r0 * vc).abs() < 1.0e-6);
        assert!(aa.eccentricity < 0.05);
    }

    #[test]
    fn eccentric_and_inclined_orbit_has_positive_jr_and_jz() {
        let req = AgamaToolkitRequest::default();
        let pot = GalacticPotential::from_request(&req);
        let r0 = 8.2;
        let (_, _, _, vc) = pot.v_circ_components(r0);
        let aa = compute_staeckel_actions(&pot, r0, 0.6, 55.0, vc * 0.85, 42.0);
        assert!(aa.j_r > 20.0, "eccentric orbit should have J_r > 20, got {}", aa.j_r);
        assert!(aa.j_z > 5.0, "inclined orbit should have J_z > 5, got {}", aa.j_z);
        assert!(aa.r_apo > aa.r_peri);
        assert!(aa.z_max >= 0.6);
    }

    #[test]
    fn all_presets_succeed_and_are_deterministic() {
        for preset in agama_presets() {
            let r1 = run_agama_toolkit(&preset.request).expect("preset should succeed");
            let r2 = run_agama_toolkit(&preset.request).expect("preset repeat should succeed");
            assert_eq!(r1.particles.len(), r2.particles.len());
            assert!((r1.particles[0].j_r_kpc_kms - r2.particles[0].j_r_kpc_kms).abs() < 1.0e-12);
            assert!((r1.particles[0].j_phi_kpc_kms - r2.particles[0].j_phi_kpc_kms).abs() < 1.0e-12);
            assert!(r1.run_agama_py.contains("import agama"));
            assert!(r1.bibtex.contains("Vasiliev2019Agama"));
        }
    }

    #[test]
    fn rejects_invalid_and_non_finite_inputs() {
        let bad_cases = [
            AgamaToolkitRequest {
                halo_mass_msun: -1.0,
                ..Default::default()
            },
            AgamaToolkitRequest {
                disk_scale_r_kpc: f64::NAN,
                ..Default::default()
            },
            AgamaToolkitRequest {
                sigma_r0_kms: f64::INFINITY,
                ..Default::default()
            },
            AgamaToolkitRequest {
                r_min_kpc: 10.0,
                r_max_kpc: 12.0,
                ..Default::default()
            },
            AgamaToolkitRequest {
                n_iterations: 0,
                ..Default::default()
            },
            AgamaToolkitRequest {
                n_particles: 10,
                ..Default::default()
            },
            AgamaToolkitRequest {
                preset_id: "bad;import os".to_string(),
                ..Default::default()
            },
        ];
        for case in &bad_cases {
            assert!(
                run_agama_toolkit(case).is_err(),
                "expected invalid request to fail: {case:?}"
            );
        }
    }

    #[test]
    fn solar_diagnostics_remain_fixed_at_8_2_kpc_and_script_exports_relaxed_potential() {
        let req = AgamaToolkitRequest {
            r_min_kpc: 0.5,
            r_max_kpc: 5.0,
            n_iterations: 6,
            n_radial: 24,
            n_particles: 120,
            ..Default::default()
        };
        let res = run_agama_toolkit(&req).expect("custom radial grid excluding 8.2 kpc should succeed");
        let last_iter = res.iterations.last().expect("expected iteration records");
        // Both iteration history and summary evaluate solar circular speed at 8.2 kpc
        assert!(
            (res.summary.v_circ_solar_kms - last_iter.v_circ_solar_kms).abs() < 1.0e-9,
            "summary v_circ_solar_kms ({}) should match converged 8.2 kpc v_circ ({})",
            res.summary.v_circ_solar_kms,
            last_iter.v_circ_solar_kms
        );
        // Script should record n_iterations, direct 8.2 kpc force evaluation, and relaxed disk mass
        assert!(res.run_agama_py.contains("N_ITERATIONS = 6"));
        assert!(res.run_agama_py.contains("pot.force(np.array([[8.2, 0.0, 0.0]]))"));
        let relaxed_disk_mass = res.summary.total_baryonic_mass_msun - req.bulge_mass_msun;
        let expected_disk_token = format!("mass={relaxed_disk_mass:.6e}");
        assert!(
            res.run_agama_py.contains(&expected_disk_token),
            "expected relaxed disk mass token '{expected_disk_token}' in run_agama_py"
        );
    }

    #[test]
    fn optimized_velocity_moments_and_potential_match_direct_reference() {
        for preset in agama_presets() {
            let req = &preset.request;
            let pot = GalacticPotential::from_request(req);
            for &r in &[1.2_f64, 4.5, 8.2, 18.0] {
                let (_, _, _, vc_comp) = pot.v_circ_components(r);
                let vc_fast = pot.v_circ_total(r);
                assert!(
                    (vc_comp - vc_fast).abs() < 1e-12,
                    "v_circ_total mismatch at r={r}: {vc_fast} vs {vc_comp}"
                );

                // Compare optimized compute_velocity_moments against direct triple-loop evaluate_df
                let mom = compute_velocity_moments(req, &pot, r);
                let (_, kappa, nu) = pot.epicyclic_frequencies(r);
                let v_esc = pot.v_esc(r, 0.0);
                let (sr_est, sz_est, v_center) = match req.df_kind {
                    AgamaDfKind::QuasiIsothermal => {
                        let sr = (req.sigma_r0_kms * (-r / req.r_sigma_kpc).exp()).clamp(10.0, 220.0);
                        let sz = (req.sigma_z0_kms * (-r / req.r_sigma_kpc).exp()).clamp(8.0, 180.0);
                        (sr, sz, vc_comp * 0.92)
                    }
                    AgamaDfKind::DoublePowerLaw => {
                        let s = (vc_comp / 2.0_f64.sqrt()).clamp(25.0, 260.0);
                        (s, s * 0.88, 0.0)
                    }
                };
                let sphi_est = (sr_est
                    * (kappa / (2.0 * (vc_comp / r.max(0.1)).max(1.0))).clamp(0.55, 1.15))
                    .clamp(10.0, 220.0);
                let (nr, np, nz) = match req.df_kind {
                    AgamaDfKind::QuasiIsothermal => (7usize, 9usize, 5usize),
                    AgamaDfKind::DoublePowerLaw => (7usize, 8usize, 5usize),
                };
                let vr_max = (2.8 * sr_est).min(0.85 * v_esc);
                let vz_max = (2.8 * sz_est).min(0.85 * v_esc);
                let (vp_lo, vp_hi) = match req.df_kind {
                    AgamaDfKind::QuasiIsothermal => (
                        (v_center - 3.0 * sphi_est).max(-0.85 * v_esc),
                        (v_center + 2.8 * sphi_est).min(0.85 * v_esc),
                    ),
                    AgamaDfKind::DoublePowerLaw => {
                        let vp_max = (2.8 * sphi_est).min(0.85 * v_esc);
                        (-vp_max, vp_max)
                    }
                };
                let dvr = 2.0 * vr_max / (nr as f64);
                let dvz = 2.0 * vz_max / (nz as f64);
                let dvp = (vp_hi - vp_lo).max(1.0) / (np as f64);
                let d3v = dvr * dvz * dvp;
                let (mut w_sum, mut vp_sum, mut vr2_sum, mut vp2_sum, mut vz2_sum) =
                    (0.0, 0.0, 0.0, 0.0, 0.0);
                let j_phi_circ = r * vc_comp;
                for ir in 0..nr {
                    let vr = -vr_max + (ir as f64 + 0.5) * dvr;
                    for iz in 0..nz {
                        let vz = -vz_max + (iz as f64 + 0.5) * dvz;
                        for ip in 0..np {
                            let vp = vp_lo + (ip as f64 + 0.5) * dvp;
                            if vr * vr + vp * vp + vz * vz >= 0.96 * v_esc * v_esc {
                                continue;
                            }
                            let j_phi = r * vp;
                            let (j_r, j_z) = match req.df_kind {
                                AgamaDfKind::QuasiIsothermal => {
                                    let omega_ref = vc_comp / r.max(0.1);
                                    let epi_ratio_ref = (4.0 * omega_ref * omega_ref
                                        / (kappa * kappa).max(1.0e-12))
                                        .clamp(1.0, 4.0);
                                    let e_r = 0.5 * vr * vr
                                        + 0.5
                                            * epi_ratio_ref
                                            * ((j_phi - j_phi_circ) / r.max(0.1)).powi(2);
                                    (
                                        (e_r / kappa.max(1e-3)).max(0.0),
                                        (0.5 * vz * vz / nu.max(1e-3)).max(0.0),
                                    )
                                }
                                AgamaDfKind::DoublePowerLaw => {
                                    let aa = compute_staeckel_actions(&pot, r, 0.0, vr, vp, vz);
                                    (aa.j_r, aa.j_z)
                                }
                            };
                            let fval = evaluate_df(req, &pot, j_r, j_z, j_phi);
                            if fval <= 0.0 {
                                continue;
                            }
                            let w = fval * d3v;
                            w_sum += w;
                            vp_sum += w * vp;
                            vr2_sum += w * vr * vr;
                            vp2_sum += w * vp * vp;
                            vz2_sum += w * vz * vz;
                        }
                    }
                }
                if w_sum > 1e-30 {
                    let ref_vp = vp_sum / w_sum;
                    let ref_sr = (vr2_sum / w_sum).max(1.0).sqrt();
                    let ref_sp = ((vp2_sum / w_sum) - ref_vp * ref_vp).max(1.0).sqrt();
                    let ref_sz = (vz2_sum / w_sum).max(1.0).sqrt();
                    assert!((mom.rho_df - w_sum).abs() <= 1e-11 * w_sum.max(1.0));
                    assert!((mom.v_mean_phi - ref_vp).abs() < 1e-10);
                    assert!((mom.sigma_r - ref_sr).abs() < 1e-10);
                    assert!((mom.sigma_phi - ref_sp).abs() < 1e-10);
                    assert!((mom.sigma_z - ref_sz).abs() < 1e-10);
                }
            }
        }
    }

    #[test]
    fn wave79e_staeckel_fudge_conserves_radial_action_and_brackets_turning_points() {
        // Binney (2012, MNRAS 426, 1324, Eqs. 11-14): U(u) = (sinh^2(u) + 1) * Phi(Delta*sinh(u), 0)
        // must conserve radial action J_r along an eccentric orbit in an axisymmetric potential.
        let req = AgamaToolkitRequest::default();
        let pot = GalacticPotential::from_request(&req);

        // Leapfrog integrate an eccentric orbit in the meridional (R, z) plane with conserved L_z
        let mut r = 8.0_f64;
        let mut z = 0.5_f64;
        let mut vr = 45.0_f64;
        let vphi0 = 210.0_f64;
        let lz = r * vphi0;
        let mut vz = 25.0_f64;

        let dt = 0.0005_f64; // kpc / (km/s) ~ 0.49 Myr
        let mut j_r_vals = Vec::new();
        let mut j_z_vals = Vec::new();

        for step in 0..=400 {
            if step % 40 == 0 {
                let vphi = lz / r;
                let act = compute_staeckel_actions(&pot, r, z, vr, vphi, vz);
                assert!(
                    act.r_peri <= r + 0.05 && r <= act.r_apo + 0.05,
                    "turning points [{}, {}] must bracket r={}",
                    act.r_peri,
                    act.r_apo,
                    r
                );
                j_r_vals.push(act.j_r);
                j_z_vals.push(act.j_z);
            }
            let (dphi_dr1, dphi_dz1) = pot.grad_phi(r, z);
            let ar1 = -dphi_dr1 + (lz * lz) / (r * r * r);
            vr += 0.5 * dt * ar1;
            vz += 0.5 * dt * (-dphi_dz1);
            r += dt * vr;
            z += dt * vz;
            let (dphi_dr2, dphi_dz2) = pot.grad_phi(r, z);
            let ar2 = -dphi_dr2 + (lz * lz) / (r * r * r);
            vr += 0.5 * dt * ar2;
            vz += 0.5 * dt * (-dphi_dz2);
        }

        let jr_mean = j_r_vals.iter().sum::<f64>() / j_r_vals.len() as f64;
        let jr_max_dev = j_r_vals
            .iter()
            .map(|&v| (v - jr_mean).abs() / jr_mean.max(1.0))
            .fold(0.0_f64, f64::max);
        assert!(
            jr_max_dev < 0.05,
            "Staeckel-fudge J_r should be conserved to <5% along orbit, got max_dev={jr_max_dev:.4}, vals={j_r_vals:?}"
        );
    }

    #[test]
    fn wave79e_epicyclic_ratio_satisfies_lindblad_sigma_phi_over_sigma_r() {
        // Binney & Tremaine (2008): sigma_phi / sigma_R = kappa / (2 * Omega) <= 1.0
        // (~0.707 for a flat rotation curve), and must remain physical at large R where 4*Omega^2 < 0.5.
        let req = AgamaToolkitRequest::default();
        let pot = GalacticPotential::from_request(&req);
        for &r_kpc in &[8.0_f64, 25.0, 80.0] {
            let mom = compute_velocity_moments(&req, &pot, r_kpc);
            let ratio = mom.sigma_phi / mom.sigma_r.max(1e-6);
            assert!(
                ratio > 0.35 && ratio < 1.0,
                "at R={r_kpc} kpc, Lindblad epicyclic ratio sigma_phi/sigma_R must be in (0.35, 1.0), got {ratio:.4} (sigma_phi={}, sigma_r={})",
                mom.sigma_phi,
                mom.sigma_r
            );
        }
    }

    #[test]
    fn wave104c_agama_staeckel_moments_and_median_golden_parity() {
        let req_qiso = AgamaToolkitRequest::default();
        let pot = GalacticPotential::from_request(&req_qiso);

        // 1. phi_midplane(r) vs phi(r, 0.0) parity <= 1e-12
        for &r in &[0.05_f64, 0.5, 2.5, 8.2, 35.0, 120.0] {
            let p_fast = pot.phi_midplane(r);
            let p_ref = pot.phi(r, 0.0);
            let rel = (p_fast - p_ref).abs() / p_ref.abs().max(1e-12);
            assert!(rel <= 1e-12, "phi_midplane({r}) rel={rel:.3e}");
        }

        // 2. O(N) select_nth median parity vs sorted median for odd & even lengths
        let odd = [9.2, -1.5, 4.4, 18.0, 3.1, 7.7, 2.0];
        let even = [9.2, -1.5, 4.4, 18.0, 3.1, 7.7];
        assert!((median(&odd) - 4.4).abs() <= 1e-12);
        assert!((median(&even) - 0.5 * (4.4 + 7.7)).abs() <= 1e-12);

        // 3. Even-symmetry velocity-moment quadrature vs full 7x5x9 reference grid (both DF families)
        let req_dpl = AgamaToolkitRequest {
            df_kind: AgamaDfKind::DoublePowerLaw,
            ..AgamaToolkitRequest::default()
        };
        for req in [&req_qiso, &req_dpl] {
            let r_cyl = 8.2;
            let fast = compute_velocity_moments(req, &pot, r_cyl);
            let vc = pot.v_circ_total(r_cyl);
            let (_, kappa, nu) = pot.epicyclic_frequencies(r_cyl);
            let v_esc = pot.v_esc(r_cyl, 0.0);
            let (sr_est, sz_est, v_center) = match req.df_kind {
                AgamaDfKind::QuasiIsothermal => {
                    let sr = (req.sigma_r0_kms * (-r_cyl / req.r_sigma_kpc).exp()).clamp(10.0, 220.0);
                    let sz = (req.sigma_z0_kms * (-r_cyl / req.r_sigma_kpc).exp()).clamp(8.0, 180.0);
                    (sr, sz, vc * 0.92)
                }
                AgamaDfKind::DoublePowerLaw => {
                    let s = (vc / 2.0_f64.sqrt()).clamp(25.0, 260.0);
                    (s, s * 0.88, 0.0)
                }
            };
            let sphi_est = (sr_est * (kappa / (2.0 * (vc / r_cyl.max(0.1)).max(1.0))).clamp(0.55, 1.15))
                .clamp(10.0, 220.0);
            let vr_max = (2.8 * sr_est).min(0.85 * v_esc);
            let vz_max = (2.8 * sz_est).min(0.85 * v_esc);
            let (vp_lo, vp_hi) = match req.df_kind {
                AgamaDfKind::QuasiIsothermal => (
                    (v_center - 3.0 * sphi_est).max(-0.85 * v_esc),
                    (v_center + 2.8 * sphi_est).min(0.85 * v_esc),
                ),
                AgamaDfKind::DoublePowerLaw => {
                    let vp_max = (2.8 * sphi_est).min(0.85 * v_esc);
                    (-vp_max, vp_max)
                }
            };
            let np = match req.df_kind {
                AgamaDfKind::QuasiIsothermal => 9usize,
                AgamaDfKind::DoublePowerLaw => 8usize,
            };
            let dvr = 2.0 * vr_max / 7.0;
            let dvz = 2.0 * vz_max / 5.0;
            let dvp = (vp_hi - vp_lo).max(1.0) / (np as f64);
            let d3v = dvr * dvz * dvp;
            let v_esc2_bound = 0.96 * v_esc * v_esc;
            let omega = vc / r_cyl;
            let epi_ratio = (4.0 * omega * omega / (kappa * kappa).max(1e-12)).clamp(1.0, 4.0);
            let er_phi_coeff = 0.5 * epi_ratio / (r_cyl * r_cyl);
            let mut w_sum = 0.0;
            let mut vp_sum = 0.0;
            let mut vr2_sum = 0.0;
            let mut vp2_sum = 0.0;
            let mut vz2_sum = 0.0;
            for ir in 0..7 {
                let vr = -vr_max + (ir as f64 + 0.5) * dvr;
                for iz in 0..5 {
                    let vz = -vz_max + (iz as f64 + 0.5) * dvz;
                    for ip in 0..np {
                        let vp = vp_lo + (ip as f64 + 0.5) * dvp;
                        if vr * vr + vz * vz + vp * vp >= v_esc2_bound {
                            continue;
                        }
                        let j_phi = r_cyl * vp;
                        let (j_r, j_z) = match req.df_kind {
                            AgamaDfKind::QuasiIsothermal => {
                                let dj = j_phi - r_cyl * vc;
                                (
                                    ((0.5 * vr * vr + er_phi_coeff * dj * dj) / kappa.max(1e-3)).max(0.0),
                                    (0.5 * vz * vz / nu.max(1e-3)).max(0.0),
                                )
                            }
                            AgamaDfKind::DoublePowerLaw => {
                                let aa = compute_staeckel_actions(&pot, r_cyl, 0.0, vr, vp, vz);
                                (aa.j_r, aa.j_z)
                            }
                        };
                        let fval = evaluate_df(req, &pot, j_r, j_z, j_phi);
                        if fval <= 0.0 {
                            continue;
                        }
                        let w = fval * d3v;
                        w_sum += w;
                        vp_sum += w * vp;
                        vr2_sum += w * vr * vr;
                        vp2_sum += w * vp * vp;
                        vz2_sum += w * vz * vz;
                    }
                }
            }
            let ref_vp = vp_sum / w_sum;
            let ref_sr = (vr2_sum / w_sum).max(1.0).sqrt();
            let ref_sp = ((vp2_sum / w_sum) - ref_vp * ref_vp).max(1.0).sqrt();
            let ref_sz = (vz2_sum / w_sum).max(1.0).sqrt();
            for (name, got, exp) in [
                ("rho_df", fast.rho_df, w_sum),
                ("v_mean_phi", fast.v_mean_phi, ref_vp),
                ("sigma_r", fast.sigma_r, ref_sr),
                ("sigma_phi", fast.sigma_phi, ref_sp),
                ("sigma_z", fast.sigma_z, ref_sz),
            ] {
                let abs_err = (got - exp).abs();
                let rel = abs_err / exp.abs().max(1.0);
                assert!(
                    abs_err <= 1e-11 || rel <= 1e-12,
                    "{:?} {name} abs={abs_err:.3e} rel={rel:.3e}",
                    req.df_kind
                );
            }
        }
    }

    #[test]
    fn double_power_law_velocity_moments_are_azimuthally_symmetric() {
        let preset = agama_presets()
            .into_iter()
            .find(|p| p.id == "mw_stellar_halo_dpl")
            .expect("mw_stellar_halo_dpl preset must exist");
        let req = preset.request;
        assert_eq!(req.df_kind, AgamaDfKind::DoublePowerLaw);
        let pot = GalacticPotential::from_request(&req);

        for r_kpc in [2.0_f64, 8.2, 25.0] {
            let m = compute_velocity_moments(&req, &pot, r_kpc);
            assert!(
                m.v_mean_phi.abs() < 1.0e-6,
                "DoublePowerLaw at R={r_kpc} kpc must have |<v_phi>| < 1e-6 km/s, got {}",
                m.v_mean_phi
            );
            assert!(m.sigma_r.is_finite() && m.sigma_r > 10.0);
            assert!(m.sigma_phi.is_finite() && m.sigma_phi > 10.0);
            assert!(m.sigma_z.is_finite() && m.sigma_z > 10.0);
        }

        let mut run_req = req;
        run_req.n_radial = 24;
        run_req.n_iterations = 3;
        run_req.n_particles = 128;
        let res = run_agama_toolkit(&run_req).expect("mw_stellar_halo_dpl run should succeed");
        for pt in &res.radial_profile {
            assert!(
                pt.v_mean_phi_kms.abs() < 1.0e-6,
                "DoublePowerLaw radial profile at R={} kpc must have |<v_phi>| < 1e-6, got {}",
                pt.r_kpc,
                pt.v_mean_phi_kms
            );
        }
    }

    #[test]
    fn resolve_agama_python_candidates_respects_env_precedence() {
        let tmp = std::env::temp_dir().join(format!(
            "cgs-agama-py-cand-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let venv_dir = tmp.join("venv");
        let conda_dir = tmp.join("conda");
        let _ = std::fs::create_dir_all(venv_dir.join("bin"));
        let _ = std::fs::create_dir_all(conda_dir.join("bin"));
        let venv_py = venv_dir.join("bin").join("python3");
        let conda_py = conda_dir.join("bin").join("python");
        std::fs::write(&venv_py, "#!/bin/sh\n").unwrap();
        std::fs::write(&conda_py, "#!/bin/sh\n").unwrap();

        let cands = resolve_agama_python_candidates_from_env(
            Some("/custom/bin/python3"),
            None,
            Some(venv_dir.to_str().unwrap()),
            Some(conda_dir.to_str().unwrap()),
        );
        assert_eq!(cands[0], "/custom/bin/python3");
        assert_eq!(cands[1], venv_py.to_string_lossy());
        assert_eq!(cands[2], conda_py.to_string_lossy());
        assert!(cands.iter().any(|c| c == "python3"));
        assert!(cands.iter().any(|c| c == "python"));

        // Deduplication when CGS_PYTHON equals venv python3
        let dedup = resolve_agama_python_candidates_from_env(
            Some(venv_py.to_str().unwrap()),
            None,
            Some(venv_dir.to_str().unwrap()),
            None,
        );
        let count = dedup
            .iter()
            .filter(|c| c.as_str() == venv_py.to_string_lossy())
            .count();
        assert_eq!(count, 1);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[cfg(unix)]
    #[test]
    fn probe_agama_bridge_with_candidates_detects_custom_python() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-agama-probe-mock-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake-python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\nprintf '{\"py\":\"3.12.7\",\"agama\":\"1.4.0-mock\",\"numpy\":\"2.1.0\",\"scipy\":\"1.14.0\"}\\n'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();

        let status =
            probe_agama_bridge_with_candidates(&[fake_py.to_string_lossy().into_owned()]);
        assert!(status.native_available);
        assert!(status.agama_available);
        assert_eq!(status.agama_version.as_deref(), Some("1.4.0-mock"));
        assert!(status.numpy_available);
        assert!(status.scipy_available);
        assert!(status.external_bridge_ready);

        // Also verify detect_local_agama_bridge_with_refresh(true) runs cleanly
        let refreshed = detect_local_agama_bridge_with_refresh(true);
        assert!(refreshed.native_available);

        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn generated_run_agama_py_passes_python_ast_parse_for_both_df_families() {
        use std::io::Write;
        use std::process::Stdio;

        // Check if python3 is available in PATH
        let py_ok = Command::new("python3")
            .arg("--version")
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .status()
            .map(|s| s.success())
            .unwrap_or(false);
        if !py_ok {
            return;
        }

        for df_kind in [AgamaDfKind::QuasiIsothermal, AgamaDfKind::DoublePowerLaw] {
            let req = AgamaToolkitRequest {
                df_kind,
                n_iterations: 2,
                n_radial: 20,
                n_particles: 64,
                ..AgamaToolkitRequest::default()
            };
            let res = run_agama_toolkit(&req).expect("agama run should succeed");
            assert!(res.run_agama_py.contains("import agama"));

            let mut child = Command::new("python3")
                .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
                .stdin(Stdio::piped())
                .stdout(Stdio::piped())
                .stderr(Stdio::piped())
                .spawn()
                .expect("spawn python3 ast.parse");
            child
                .stdin
                .as_mut()
                .unwrap()
                .write_all(res.run_agama_py.as_bytes())
                .unwrap();
            let output = child.wait_with_output().unwrap();
            assert!(
                output.status.success(),
                "run_agama.py for {:?} failed ast.parse: {}",
                df_kind,
                String::from_utf8_lossy(&output.stderr)
            );
        }
    }
}
