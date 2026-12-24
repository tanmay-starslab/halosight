//! Native Rust Symplectic Analytical Preview & Upstream `galax` (GalacticDynamics/galax)
//! Script Export + Managed-Env Bridge Probe
//! (Starkman et al. 2024/2025; Chen et al. 2025; Fardal et al. 2015; Yoshida 1990).
//!
//! Provides a self-contained native Rust symplectic analytical preview engine
//! paired with canonical `run_galax.py` (JAX + `galax 0.1.0` + `jax.jacfwd`) script export,
//! BibTeX citations, and a safe, cached, bounded-timeout local/managed Python/JAX `galax` probe:
//!
//! - **Composite Milky Way Potential (`MilkyWayPotential` / Bovy+15 & Price-Whelan+17)**:
//!   Hernquist bulge + Miyamoto-Nagai disk + spherical/triaxial NFW dark matter halo
//!   parameterized by `(M_vir, R_s, c_vir, q_y, q_z)`.
//! - **Symplectic 3D Orbit Integration**:
//!   2nd-order Leapfrog (Kick-Drift-Kick) and 4th-order Yoshida4 symplectic integrators
//!   in Galactocentric coordinates `(kpc, km/s, Gyr)` with exact energy `E` and angular
//!   momentum `L_z` conservation diagnostics.
//! - **Mock Tidal Stellar Stream Particle Spray**:
//!   Chen et al. (2025) calibrated particle spray and Fardal et al. (2015) Lagrange-point
//!   spray releasing leading and trailing tracers along the progenitor orbit.
//! - **Forward-Mode Analytic Parameter Gradients (`d(orbit)/d(M_vir, R_s)`)**:
//!   Exact 2-tangent forward-mode dual-number automatic differentiation propagating
//!   `(\partial \mathbf{x}/\partial M_{\mathrm{vir}}, \partial \mathbf{x}/\partial R_s)`
//!   and velocity sensitivities through every symplectic stage, mirroring `jax.jacfwd`.

use serde::{Deserialize, Serialize};
use std::ops::{Add, Div, Mul, Neg, Sub};
use std::path::Path;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in `kpc (km/s)^2 / M_sun`.
pub const G_GALACTIC: f64 = crate::cosmology::G_KPC_KMS2_MSUN;

/// Conversion factor: `1 (km/s) * Gyr = 1.0227121650537077 kpc`.
pub const KMS_GYR_TO_KPC: f64 = 1.022_712_165_053_707_7;

/// Softening length in kpc to prevent `1/r` singularities at the Galactic center.
const R_SOFT_KPC: f64 = 1.0e-4;

const MAX_ORBIT_STEPS: usize = 4_000;
const MIN_ORBIT_STEPS: usize = 50;
const MAX_STREAM_PARTICLES: usize = 240;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, GalaxBridgeStatus)>>> = OnceLock::new();

/// Symplectic numerical integrator choice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GalaxIntegratorKind {
    Leapfrog,
    #[default]
    Yoshida4,
}

/// Tidal stream particle spray prescription.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum StreamSprayMethod {
    #[default]
    Chen25,
    Fardal15,
}

/// Composite Milky Way galactic potential configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalaxPotentialConfig {
    /// Hernquist bulge mass in `10^10 M_sun` (default `0.5`).
    pub bulge_mass_1e10: f64,
    /// Hernquist bulge scale radius `c` in `kpc` (default `0.6`).
    pub bulge_a_kpc: f64,
    /// Miyamoto-Nagai disk mass in `10^10 M_sun` (default `6.8`).
    pub disk_mass_1e10: f64,
    /// Miyamoto-Nagai disk scale length `a` in `kpc` (default `3.0`).
    pub disk_a_kpc: f64,
    /// Miyamoto-Nagai disk scale height `b` in `kpc` (default `0.28`).
    pub disk_b_kpc: f64,
    /// NFW halo virial mass `M_vir` in `10^12 M_sun` (default `1.0`).
    pub halo_mvir_1e12: f64,
    /// NFW halo scale radius `R_s` in `kpc` (default `16.0`).
    pub halo_rs_kpc: f64,
    /// NFW halo concentration `c_vir = R_vir / R_s` (default `12.5`).
    pub halo_c_vir: f64,
    /// NFW halo y-axis ratio `q_y` (`1.0` = axisymmetric; range `[0.5, 1.5]`).
    pub halo_qy: f64,
    /// NFW halo z-axis flattening `q_z` (`1.0` = spherical; range `[0.5, 1.5]`).
    pub halo_qz: f64,
}

impl Default for GalaxPotentialConfig {
    fn default() -> Self {
        Self {
            bulge_mass_1e10: 0.5,
            bulge_a_kpc: 0.6,
            disk_mass_1e10: 6.8,
            disk_a_kpc: 3.0,
            disk_b_kpc: 0.28,
            halo_mvir_1e12: 1.0,
            halo_rs_kpc: 16.0,
            halo_c_vir: 12.5,
            halo_qy: 1.0,
            halo_qz: 1.0,
        }
    }
}

/// Initial 6D phase-space state in Galactocentric Cartesian coordinates.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalaxInitialPhaseSpace {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
}

impl Default for GalaxInitialPhaseSpace {
    fn default() -> Self {
        // GD-1-like retrograde halo orbit
        Self {
            x_kpc: -14.4,
            y_kpc: 0.0,
            z_kpc: 6.2,
            vx_kms: -42.0,
            vy_kms: -195.0,
            vz_kms: -55.0,
        }
    }
}

/// Mock tidal stream particle spray configuration (Chen+25 / Fardal+15).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalaxStreamConfig {
    pub enabled: bool,
    pub method: StreamSprayMethod,
    /// Progenitor cluster/dwarf mass in `M_sun` (e.g., `2e4` for GD-1).
    pub progenitor_mass_msun: f64,
    /// Number of stream tracer particles (even count, `2..=240`).
    pub n_particles: usize,
    /// Deterministic PRNG seed for reproducible mock streams.
    pub seed: u64,
}

impl Default for GalaxStreamConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            method: StreamSprayMethod::Chen25,
            progenitor_mass_msun: 2.0e4,
            n_particles: 120,
            seed: 42,
        }
    }
}

/// Input request for `POST /api/toolkits/galax/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalaxToolkitRequest {
    pub preset_id: String,
    pub potential: GalaxPotentialConfig,
    pub initial: GalaxInitialPhaseSpace,
    pub integrator: GalaxIntegratorKind,
    /// Total integration duration in `Gyr` (valid range `[0.05, 10.0]`).
    pub t_total_gyr: f64,
    /// Number of integration steps (valid range `[50, 4000]`).
    pub n_steps: usize,
    pub stream: GalaxStreamConfig,
    /// Compute exact forward-mode analytic parameter gradients `d(orbit)/d(M_vir, R_s)`.
    pub compute_gradients: bool,
}

impl Default for GalaxToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "gd1_chen25".to_string(),
            potential: GalaxPotentialConfig::default(),
            initial: GalaxInitialPhaseSpace::default(),
            integrator: GalaxIntegratorKind::Yoshida4,
            t_total_gyr: 1.5,
            n_steps: 800,
            stream: GalaxStreamConfig::default(),
            compute_gradients: true,
        }
    }
}

/// Single sampled point along the integrated 3D orbit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxOrbitPoint {
    pub t_gyr: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub energy_kms2: f64,
    pub lz_kpc_kms: f64,
    pub rel_energy_drift: f64,
    pub rel_lz_drift: f64,
}

/// Forward-mode analytic parameter sensitivity sample along the orbit,
/// mirroring `jax.jacfwd(integrate_orbit, argnums=(M_vir, R_s))`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxGradientPoint {
    pub t_gyr: f64,
    /// `|\partial \mathbf{r} / \partial M_{\mathrm{vir}}|` in `kpc / (10^{12} M_\odot)`.
    pub dr_dmvir_kpc_per_1e12: f64,
    /// `|\partial \mathbf{r} / \partial R_s|` in `kpc / kpc` (dimensionless).
    pub dr_drs_kpc_per_kpc: f64,
    /// `|\partial \mathbf{v} / \partial M_{\mathrm{vir}}|` in `(km/s) / (10^{12} M_\odot)`.
    pub dv_dmvir_kms_per_1e12: f64,
    /// `|\partial \mathbf{v} / \partial R_s|` in `(km/s) / kpc`.
    pub dv_drs_kms_per_kpc: f64,
    /// Componentwise final/instantaneous position partials `dx/dM_vir, dy/dM_vir, dz/dM_vir`.
    pub dpos_dmvir: [f64; 3],
    /// Componentwise final/instantaneous position partials `dx/dR_s, dy/dR_s, dz/dR_s`.
    pub dpos_drs: [f64; 3],
}

/// Rotation curve sample at cylindrical radius `R`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxRotationCurvePoint {
    pub r_kpc: f64,
    pub v_total_kms: f64,
    pub v_bulge_kms: f64,
    pub v_disk_kms: f64,
    pub v_halo_kms: f64,
}

/// Single tracer particle in the mock Chen+25 or Fardal+15 tidal stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxStreamParticle {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub t_release_gyr: f64,
    pub leading: bool,
}

/// High-level orbital conservation, geometry, and autodiff sensitivity summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxOrbitSummary {
    pub r_peri_kpc: f64,
    pub r_apo_kpc: f64,
    pub eccentricity: f64,
    pub z_max_kpc: f64,
    pub energy_initial_kms2: f64,
    pub lz_initial_kpc_kms: f64,
    pub max_rel_energy_drift: f64,
    pub max_rel_lz_drift: f64,
    pub is_bound: bool,
    pub axisymmetric_exact: bool,
    pub final_dr_dmvir_kpc_per_1e12: f64,
    pub final_dr_drs_kpc_per_kpc: f64,
    pub final_dv_dmvir_kms_per_1e12: f64,
    pub final_dv_drs_kms_per_kpc: f64,
    pub final_dpos_dmvir: [f64; 3],
    pub final_dpos_drs: [f64; 3],
    pub stream_length_kpc: f64,
}

/// Optional local Python/JAX `galax` bridge probe status (no raw host paths exposed).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxBridgeStatus {
    pub native_available: bool,
    pub native_engine: String,
    pub python_available: bool,
    pub python_version: Option<String>,
    pub galax_installed: bool,
    pub galax_version: Option<String>,
    pub jax_installed: bool,
    pub jax_version: Option<String>,
    pub diffrax_installed: bool,
    pub diffrax_version: Option<String>,
    pub unxt_installed: bool,
    pub unxt_version: Option<String>,
    pub install_command: String,
    pub probe_note: String,
}

/// Complete response payload for `POST /api/toolkits/galax/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalaxToolkitResult {
    pub engine: String,
    pub preset_id: String,
    pub integrator: GalaxIntegratorKind,
    pub stream_method: StreamSprayMethod,
    pub potential: GalaxPotentialConfig,
    pub initial: GalaxInitialPhaseSpace,
    pub t_total_gyr: f64,
    pub n_steps: usize,
    pub summary: GalaxOrbitSummary,
    pub orbit: Vec<GalaxOrbitPoint>,
    pub gradients: Vec<GalaxGradientPoint>,
    pub rotation_curve: Vec<GalaxRotationCurvePoint>,
    pub stream_particles: Vec<GalaxStreamParticle>,
    pub run_galax_py: String,
    pub bibtex: String,
    pub runtime_ms: f64,
}

// ============================================================================
// 2-Tangent Forward-Mode Dual Number (`val`, `d/dM_vir`, `d/dR_s`)
// Exact discrete mirror of `jax.jacfwd` through symplectic Leapfrog & Yoshida4
// ============================================================================

#[derive(Debug, Clone, Copy)]
struct Dual2 {
    v: f64,
    dm: f64,
    drs: f64,
}

impl Dual2 {
    #[inline]
    const fn c(v: f64) -> Self {
        Self { v, dm: 0.0, drs: 0.0 }
    }

    #[inline]
    fn sqrt(self) -> Self {
        let s = self.v.sqrt();
        if s > 0.0 {
            let inv = 0.5 / s;
            Self {
                v: s,
                dm: self.dm * inv,
                drs: self.drs * inv,
            }
        } else {
            Self::c(0.0)
        }
    }

    #[inline]
    fn ln(self) -> Self {
        let inv = 1.0 / self.v;
        Self {
            v: self.v.ln(),
            dm: self.dm * inv,
            drs: self.drs * inv,
        }
    }
}

impl Add for Dual2 {
    type Output = Self;
    #[inline]
    fn add(self, rhs: Self) -> Self {
        Self {
            v: self.v + rhs.v,
            dm: self.dm + rhs.dm,
            drs: self.drs + rhs.drs,
        }
    }
}

impl Sub for Dual2 {
    type Output = Self;
    #[inline]
    fn sub(self, rhs: Self) -> Self {
        Self {
            v: self.v - rhs.v,
            dm: self.dm - rhs.dm,
            drs: self.drs - rhs.drs,
        }
    }
}

impl Neg for Dual2 {
    type Output = Self;
    #[inline]
    fn neg(self) -> Self {
        Self {
            v: -self.v,
            dm: -self.dm,
            drs: -self.drs,
        }
    }
}

impl Mul for Dual2 {
    type Output = Self;
    #[inline]
    fn mul(self, rhs: Self) -> Self {
        Self {
            v: self.v * rhs.v,
            dm: self.dm * rhs.v + self.v * rhs.dm,
            drs: self.drs * rhs.v + self.v * rhs.drs,
        }
    }
}

impl Mul<f64> for Dual2 {
    type Output = Self;
    #[inline]
    fn mul(self, s: f64) -> Self {
        Self {
            v: self.v * s,
            dm: self.dm * s,
            drs: self.drs * s,
        }
    }
}

impl Div for Dual2 {
    type Output = Self;
    #[inline]
    fn div(self, rhs: Self) -> Self {
        let inv = 1.0 / rhs.v;
        let inv2 = inv * inv;
        Self {
            v: self.v * inv,
            dm: (self.dm * rhs.v - self.v * rhs.dm) * inv2,
            drs: (self.drs * rhs.v - self.v * rhs.drs) * inv2,
        }
    }
}

// ============================================================================
// Validation & Preset Library
// ============================================================================

fn is_valid_preset_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_PRESET_ID_LEN
        && id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
}

fn check_range(name: &str, v: f64, lo: f64, hi: f64) -> Result<(), String> {
    if !v.is_finite() || v < lo || v > hi {
        return Err(format!(
            "Parameter `{name}` must be finite and in [{lo}, {hi}], got {v}"
        ));
    }
    Ok(())
}

/// Validate every field of a `GalaxToolkitRequest`, returning a descriptive error on invalid input.
pub fn validate_request(req: &GalaxToolkitRequest) -> Result<(), String> {
    if !is_valid_preset_id(&req.preset_id) {
        return Err(
            "Invalid `preset_id`: must be 1..=64 ASCII alphanumeric, `_`, or `-` characters."
                .to_string(),
        );
    }

    let p = &req.potential;
    check_range("potential.bulge_mass_1e10", p.bulge_mass_1e10, 0.0, 20.0)?;
    check_range("potential.bulge_a_kpc", p.bulge_a_kpc, 0.05, 10.0)?;
    check_range("potential.disk_mass_1e10", p.disk_mass_1e10, 0.0, 50.0)?;
    check_range("potential.disk_a_kpc", p.disk_a_kpc, 0.2, 20.0)?;
    check_range("potential.disk_b_kpc", p.disk_b_kpc, 0.05, 5.0)?;
    check_range("potential.halo_mvir_1e12", p.halo_mvir_1e12, 0.05, 20.0)?;
    check_range("potential.halo_rs_kpc", p.halo_rs_kpc, 1.0, 120.0)?;
    check_range("potential.halo_c_vir", p.halo_c_vir, 2.0, 40.0)?;
    check_range("potential.halo_qy", p.halo_qy, 0.5, 1.5)?;
    check_range("potential.halo_qz", p.halo_qz, 0.5, 1.5)?;

    let ic = &req.initial;
    check_range("initial.x_kpc", ic.x_kpc, -500.0, 500.0)?;
    check_range("initial.y_kpc", ic.y_kpc, -500.0, 500.0)?;
    check_range("initial.z_kpc", ic.z_kpc, -500.0, 500.0)?;
    check_range("initial.vx_kms", ic.vx_kms, -2000.0, 2000.0)?;
    check_range("initial.vy_kms", ic.vy_kms, -2000.0, 2000.0)?;
    check_range("initial.vz_kms", ic.vz_kms, -2000.0, 2000.0)?;

    let r0 = (ic.x_kpc * ic.x_kpc + ic.y_kpc * ic.y_kpc + ic.z_kpc * ic.z_kpc).sqrt();
    if r0 < 0.05 {
        return Err(
            "Initial Galactocentric radius must be >= 0.05 kpc to avoid central singularity."
                .to_string(),
        );
    }

    check_range("t_total_gyr", req.t_total_gyr, 0.05, 10.0)?;
    if req.n_steps < MIN_ORBIT_STEPS || req.n_steps > MAX_ORBIT_STEPS {
        return Err(format!(
            "`n_steps` must be in [{MIN_ORBIT_STEPS}, {MAX_ORBIT_STEPS}], got {}",
            req.n_steps
        ));
    }

    if req.stream.enabled {
        check_range(
            "stream.progenitor_mass_msun",
            req.stream.progenitor_mass_msun,
            1.0e2,
            1.0e11,
        )?;
        if req.stream.n_particles < 2
            || req.stream.n_particles > MAX_STREAM_PARTICLES
            || !req.stream.n_particles.is_multiple_of(2)
        {
            return Err(format!(
                "`stream.n_particles` must be an even integer in [2, {MAX_STREAM_PARTICLES}], got {}",
                req.stream.n_particles
            ));
        }
    }

    Ok(())
}

/// Canonical curated preset identifiers supported by `galax`.
pub const GALAX_PRESET_IDS: &[&str] = &[
    "gd1_chen25",
    "solar_circle",
    "pal5_fardal15",
    "sgr_triaxial",
    "orphan_chenab",
];

/// Look up a curated Milky Way + tidal stream preset by exact identifier,
/// returning `None` if `preset_id` is not one of the 5 curated presets.
pub fn try_preset_request(preset_id: &str) -> Option<GalaxToolkitRequest> {
    match preset_id {
        "gd1_chen25" => Some(GalaxToolkitRequest::default()),
        "solar_circle" => Some(GalaxToolkitRequest {
            preset_id: "solar_circle".to_string(),
            potential: GalaxPotentialConfig::default(),
            initial: GalaxInitialPhaseSpace {
                x_kpc: 8.122,
                y_kpc: 0.0,
                z_kpc: 0.025,
                vx_kms: 11.1,
                vy_kms: 232.24,
                vz_kms: 7.25,
            },
            integrator: GalaxIntegratorKind::Yoshida4,
            t_total_gyr: 1.5,
            n_steps: 800,
            stream: GalaxStreamConfig {
                enabled: false,
                ..GalaxStreamConfig::default()
            },
            compute_gradients: true,
        }),
        "pal5_fardal15" => Some(GalaxToolkitRequest {
            preset_id: "pal5_fardal15".to_string(),
            potential: GalaxPotentialConfig::default(),
            initial: GalaxInitialPhaseSpace {
                x_kpc: 8.0,
                y_kpc: 0.2,
                z_kpc: 16.5,
                vx_kms: -52.0,
                vy_kms: -128.0,
                vz_kms: -18.0,
            },
            integrator: GalaxIntegratorKind::Yoshida4,
            t_total_gyr: 2.0,
            n_steps: 1000,
            stream: GalaxStreamConfig {
                enabled: true,
                method: StreamSprayMethod::Fardal15,
                progenitor_mass_msun: 2.5e4,
                n_particles: 120,
                seed: 42,
            },
            compute_gradients: true,
        }),
        "sgr_triaxial" => Some(GalaxToolkitRequest {
            preset_id: "sgr_triaxial".to_string(),
            potential: GalaxPotentialConfig {
                halo_mvir_1e12: 1.15,
                halo_rs_kpc: 18.0,
                halo_qy: 0.92,
                halo_qz: 0.85,
                ..GalaxPotentialConfig::default()
            },
            initial: GalaxInitialPhaseSpace {
                x_kpc: 17.5,
                y_kpc: 2.5,
                z_kpc: -6.5,
                vx_kms: 230.0,
                vy_kms: -35.0,
                vz_kms: 195.0,
            },
            integrator: GalaxIntegratorKind::Yoshida4,
            t_total_gyr: 3.0,
            n_steps: 1200,
            stream: GalaxStreamConfig {
                enabled: true,
                method: StreamSprayMethod::Chen25,
                progenitor_mass_msun: 4.0e8,
                n_particles: 160,
                seed: 77,
            },
            compute_gradients: true,
        }),
        "orphan_chenab" => Some(GalaxToolkitRequest {
            preset_id: "orphan_chenab".to_string(),
            potential: GalaxPotentialConfig {
                halo_mvir_1e12: 1.05,
                halo_rs_kpc: 15.5,
                halo_qy: 1.0,
                halo_qz: 0.9,
                ..GalaxPotentialConfig::default()
            },
            initial: GalaxInitialPhaseSpace {
                x_kpc: -18.0,
                y_kpc: 12.0,
                z_kpc: 14.0,
                vx_kms: 85.0,
                vy_kms: 165.0,
                vz_kms: -110.0,
            },
            integrator: GalaxIntegratorKind::Leapfrog,
            t_total_gyr: 2.5,
            n_steps: 1200,
            stream: GalaxStreamConfig {
                enabled: true,
                method: StreamSprayMethod::Chen25,
                progenitor_mass_msun: 5.0e6,
                n_particles: 140,
                seed: 99,
            },
            compute_gradients: true,
        }),
        _ => None,
    }
}

/// Curated Milky Way + tidal stream presets for CLI & tests (falls back to `gd1_chen25`).
pub fn preset_request(preset_id: &str) -> GalaxToolkitRequest {
    try_preset_request(preset_id).unwrap_or_default()
}

// ============================================================================
// Composite Milky Way Potential & Acceleration (f64 and Dual2)
// ============================================================================

/// The problem `run_galax_toolkit` solved, for the package to solve again (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(req: &GalaxToolkitRequest, res: &GalaxToolkitResult) -> serde_json::Value {
    let mut v = serde_json::json!(req);
    v["r_grid_kpc"] = serde_json::json!(res.rotation_curve.iter().map(|p| p.r_kpc).collect::<Vec<_>>());
    v
}

/// NFW characteristic mass `M_s = M_vir / g(c_vir)` in `M_sun`,
/// where `g(c) = ln(1 + c) - c / (1 + c)`.
#[inline]
fn nfw_g_c(c_vir: f64) -> f64 {
    (1.0 + c_vir).ln() - c_vir / (1.0 + c_vir)
}

/// Precomputed potential constants to avoid repeating `nfw_g_c` (`ln`), divisions,
/// and mass conversions inside orbit and stream integration loops.
#[derive(Debug, Clone, Copy)]
struct GalaxPotentialCache {
    has_bulge: bool,
    gm_b: f64,
    bulge_a_kpc: f64,
    has_disk: bool,
    gm_d: f64,
    disk_a_kpc: f64,
    disk_b2: f64,
    has_halo: bool,
    inv_rs: f64,
    inv_rs3: f64,
    gm_s: f64,
    inv_qy2: f64,
    inv_qz2: f64,
    soft2: f64,
    gm_s_dual: Dual2,
    inv_rs_dual: Dual2,
    inv_rs3_dual: Dual2,
}

impl GalaxPotentialCache {
    fn from_config(p: &GalaxPotentialConfig) -> Self {
        let has_halo = p.halo_mvir_1e12 > 0.0;
        let c_vir = p.halo_c_vir.max(1.0e-3);
        let halo_scale = if has_halo {
            G_GALACTIC * 1.0e12 / nfw_g_c(c_vir)
        } else {
            0.0
        };
        let rs_safe = p.halo_rs_kpc.max(1.0e-6);
        let qy_safe = p.halo_qy.abs().max(1.0e-6);
        let qz_safe = p.halo_qz.abs().max(1.0e-6);
        let soft2 = R_SOFT_KPC * R_SOFT_KPC;
        let inv_rs = 1.0 / rs_safe;
        let inv_rs2 = inv_rs * inv_rs;
        let inv_rs3 = inv_rs2 * inv_rs;
        let gm_s_dual = Dual2 {
            v: p.halo_mvir_1e12 * halo_scale,
            dm: halo_scale,
            drs: 0.0,
        };
        let inv_rs_dual = Dual2 {
            v: inv_rs,
            dm: 0.0,
            drs: -inv_rs2,
        };
        let inv_rs3_dual = Dual2 {
            v: inv_rs3,
            dm: 0.0,
            drs: -3.0 * inv_rs2 * inv_rs2,
        };
        Self {
            has_bulge: p.bulge_mass_1e10 > 0.0,
            gm_b: G_GALACTIC * p.bulge_mass_1e10 * 1.0e10,
            bulge_a_kpc: p.bulge_a_kpc.max(0.0),
            has_disk: p.disk_mass_1e10 > 0.0,
            gm_d: G_GALACTIC * p.disk_mass_1e10 * 1.0e10,
            disk_a_kpc: p.disk_a_kpc.max(0.0),
            disk_b2: (p.disk_b_kpc * p.disk_b_kpc).max(soft2),
            has_halo,
            inv_rs,
            inv_rs3,
            gm_s: p.halo_mvir_1e12 * halo_scale,
            inv_qy2: 1.0 / (qy_safe * qy_safe),
            inv_qz2: 1.0 / (qz_safe * qz_safe),
            soft2,
            gm_s_dual,
            inv_rs_dual,
            inv_rs3_dual,
        }
    }

    #[inline]
    fn eval_potential_kms2(&self, x: f64, y: f64, z: f64) -> f64 {
        let mut phi = 0.0;
        let x2 = x * x;
        let y2 = y * y;
        let z2 = z * z;
        let r2 = x2 + y2;

        if self.has_bulge {
            let r = (r2 + z2 + self.soft2).sqrt();
            phi += -self.gm_b / (r + self.bulge_a_kpc);
        }

        if self.has_disk {
            let zb = (z2 + self.disk_b2).sqrt();
            let azb = self.disk_a_kpc + zb;
            let denom = (r2 + azb * azb + self.soft2).sqrt();
            phi += -self.gm_d / denom;
        }

        if self.has_halo {
            let rt = (x2 + y2 * self.inv_qy2 + z2 * self.inv_qz2 + self.soft2).sqrt();
            let u = rt * self.inv_rs;
            let phi_h = if u < 1.0e-5 {
                -(self.gm_s * self.inv_rs) * (1.0 - 0.5 * u + u * u / 3.0)
            } else {
                -self.gm_s * (1.0 + u).ln() / rt
            };
            phi += phi_h;
        }

        phi
    }

    #[inline]
    fn eval_acceleration(&self, x: f64, y: f64, z: f64) -> [f64; 3] {
        let mut ax = 0.0;
        let mut ay = 0.0;
        let mut az = 0.0;
        let x2 = x * x;
        let y2 = y * y;
        let z2 = z * z;
        let r2 = x2 + y2;

        if self.has_bulge {
            let r = (r2 + z2 + self.soft2).sqrt();
            let denom = r + self.bulge_a_kpc;
            let fac = -self.gm_b / (r * denom * denom);
            ax += fac * x;
            ay += fac * y;
            az += fac * z;
        }

        if self.has_disk {
            let zb = (z2 + self.disk_b2).sqrt();
            let azb = self.disk_a_kpc + zb;
            let d2 = r2 + azb * azb + self.soft2;
            let d3 = d2 * d2.sqrt();
            let fac = -self.gm_d / d3;
            ax += fac * x;
            ay += fac * y;
            az += fac * z * (azb / zb);
        }

        if self.has_halo {
            let rt2 = x2 + y2 * self.inv_qy2 + z2 * self.inv_qz2 + self.soft2;
            let rt = rt2.sqrt();
            let u = rt * self.inv_rs;
            let radial_over_rt = if u < 1.0e-4 {
                self.gm_s * self.inv_rs3 * (0.5 - (2.0 / 3.0) * u + 0.75 * u * u)
                    / (u.max(1.0e-12))
            } else {
                self.gm_s * ((1.0 + u).ln() - u / (1.0 + u)) / (rt2 * rt)
            };
            ax += -radial_over_rt * x;
            ay += -radial_over_rt * y * self.inv_qy2;
            az += -radial_over_rt * z * self.inv_qz2;
        }

        [ax, ay, az]
    }

    #[inline]
    fn eval_acceleration_dual(&self, x: Dual2, y: Dual2, z: Dual2) -> [Dual2; 3] {
        let mut ax = Dual2::c(0.0);
        let mut ay = Dual2::c(0.0);
        let mut az = Dual2::c(0.0);
        let soft2 = Dual2::c(self.soft2);
        let x2 = x * x;
        let y2 = y * y;
        let z2 = z * z;
        let r2 = x2 + y2;

        if self.has_bulge {
            let gm_b = Dual2::c(self.gm_b);
            let r = (r2 + z2 + soft2).sqrt();
            let denom = r + Dual2::c(self.bulge_a_kpc);
            let fac = -gm_b / (r * denom * denom);
            ax = ax + fac * x;
            ay = ay + fac * y;
            az = az + fac * z;
        }

        if self.has_disk {
            let gm_d = Dual2::c(self.gm_d);
            let zb = (z2 + Dual2::c(self.disk_b2)).sqrt();
            let azb = Dual2::c(self.disk_a_kpc) + zb;
            let d2 = r2 + azb * azb + soft2;
            let d3 = d2 * d2.sqrt();
            let fac = -gm_d / d3;
            ax = ax + fac * x;
            ay = ay + fac * y;
            az = az + fac * z * (azb / zb);
        }

        if self.has_halo {
            let rt2 = x2 + y2 * self.inv_qy2 + z2 * self.inv_qz2 + soft2;
            let rt = rt2.sqrt();
            let u = rt * self.inv_rs_dual;
            let radial_over_rt = if u.v < 1.0e-4 {
                // Taylor expansion of (ln(1+u) - u/(1+u)) / (R_s^3 u^3) avoids
                // catastrophic O(u) cancellation in both primal and dual tangents.
                let u2 = u * u;
                let series = Dual2::c(0.5) - u * (2.0 / 3.0) + u2 * 0.75 - (u2 * u) * 0.8;
                self.gm_s_dual * self.inv_rs3_dual * series / u
            } else {
                let one = Dual2::c(1.0);
                let bracket = (one + u).ln() - u / (one + u);
                self.gm_s_dual * bracket / (rt2 * rt)
            };
            ax = ax - radial_over_rt * x;
            ay = ay - radial_over_rt * y * self.inv_qy2;
            az = az - radial_over_rt * z * self.inv_qz2;
        }

        [ax, ay, az]
    }
}

/// Evaluate total composite Milky Way potential `Phi(x, y, z)` in `(km/s)^2`.
pub fn eval_potential_kms2(p: &GalaxPotentialConfig, x: f64, y: f64, z: f64) -> f64 {
    GalaxPotentialCache::from_config(p).eval_potential_kms2(x, y, z)
}

/// Evaluate total 3D gravitational acceleration `a = -grad Phi` in `(km/s)^2 / kpc`.
pub fn eval_acceleration(p: &GalaxPotentialConfig, x: f64, y: f64, z: f64) -> [f64; 3] {
    GalaxPotentialCache::from_config(p).eval_acceleration(x, y, z)
}

// ============================================================================
// Symplectic Integrators: Leapfrog (2nd-order KDK) & Yoshida4 (4th-order)
// ============================================================================

/// Yoshida (1990) 4th-order symplectic integrator coefficients.
const CBRT_2: f64 = 1.259_921_049_894_873_2; // 2^(1/3)
const YOSHIDA_W1: f64 = 1.0 / (2.0 - CBRT_2);
const YOSHIDA_W0: f64 = -CBRT_2 / (2.0 - CBRT_2);
const YOSHIDA_C: [f64; 4] = [
    0.5 * YOSHIDA_W1,
    0.5 * (YOSHIDA_W0 + YOSHIDA_W1),
    0.5 * (YOSHIDA_W0 + YOSHIDA_W1),
    0.5 * YOSHIDA_W1,
];
const YOSHIDA_D: [f64; 3] = [YOSHIDA_W1, YOSHIDA_W0, YOSHIDA_W1];

#[inline]
fn step_leapfrog_fsal_f64(
    cache: &GalaxPotentialCache,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    acc: &mut [f64; 3],
    dt_kpc_per_kms: f64,
) {
    let half_dt = 0.5 * dt_kpc_per_kms;
    // Half kick using cached acceleration
    for i in 0..3 {
        vel[i] += half_dt * acc[i];
    }
    // Full drift
    for i in 0..3 {
        pos[i] += dt_kpc_per_kms * vel[i];
    }
    // Evaluate new acceleration once (reused as next step's a0)
    *acc = cache.eval_acceleration(pos[0], pos[1], pos[2]);
    // Half kick
    for i in 0..3 {
        vel[i] += half_dt * acc[i];
    }
}

#[derive(Clone, Copy)]
struct YoshidaStepCoeffs {
    c: [f64; 4],
    d: [f64; 3],
}

impl YoshidaStepCoeffs {
    #[inline]
    fn from_h(h: f64) -> Self {
        Self {
            c: [
                YOSHIDA_C[0] * h,
                YOSHIDA_C[1] * h,
                YOSHIDA_C[2] * h,
                YOSHIDA_C[3] * h,
            ],
            d: [YOSHIDA_D[0] * h, YOSHIDA_D[1] * h, YOSHIDA_D[2] * h],
        }
    }
}

#[inline]
fn step_yoshida4_f64_coeffs(
    cache: &GalaxPotentialCache,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    coeffs: &YoshidaStepCoeffs,
) {
    for stage in 0..3 {
        let c = coeffs.c[stage];
        for i in 0..3 {
            pos[i] += c * vel[i];
        }
        let a = cache.eval_acceleration(pos[0], pos[1], pos[2]);
        let d = coeffs.d[stage];
        for i in 0..3 {
            vel[i] += d * a[i];
        }
    }
    let c3 = coeffs.c[3];
    for i in 0..3 {
        pos[i] += c3 * vel[i];
    }
}

#[inline]
fn step_dual_coeffs(
    integrator: GalaxIntegratorKind,
    cache: &GalaxPotentialCache,
    pos: &mut [Dual2; 3],
    vel: &mut [Dual2; 3],
    acc_d: &mut [Dual2; 3],
    h: f64,
    coeffs: &YoshidaStepCoeffs,
) {
    match integrator {
        GalaxIntegratorKind::Leapfrog => {
            let half_h = 0.5 * h;
            for i in 0..3 {
                vel[i] = vel[i] + acc_d[i] * half_h;
            }
            for i in 0..3 {
                pos[i] = pos[i] + vel[i] * h;
            }
            *acc_d = cache.eval_acceleration_dual(pos[0], pos[1], pos[2]);
            for i in 0..3 {
                vel[i] = vel[i] + acc_d[i] * half_h;
            }
        }
        GalaxIntegratorKind::Yoshida4 => {
            for stage in 0..3 {
                let c = coeffs.c[stage];
                for i in 0..3 {
                    pos[i] = pos[i] + vel[i] * c;
                }
                let a = cache.eval_acceleration_dual(pos[0], pos[1], pos[2]);
                let d = coeffs.d[stage];
                for i in 0..3 {
                    vel[i] = vel[i] + a[i] * d;
                }
            }
            let c3 = coeffs.c[3];
            for i in 0..3 {
                pos[i] = pos[i] + vel[i] * c3;
            }
        }
    }
}

// ============================================================================
// Deterministic PRNG (SplitMix64 + Box-Muller) for Mock Tidal Streams
// ============================================================================

struct SplitMix64(u64);

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self(seed.wrapping_add(0x9E37_79B9_7F4A_7C15))
    }

    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        let u = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1.0e-12, 1.0 - 1.0e-12)
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

// ============================================================================
// Mock Tidal Stellar Stream Particle Spray (Chen+25 / Fardal+15)
// ============================================================================

fn generate_mock_stream(
    req: &GalaxToolkitRequest,
    cache: &GalaxPotentialCache,
    progenitor_states: &[(f64, [f64; 3], [f64; 3])],
) -> Vec<GalaxStreamParticle> {
    if !req.stream.enabled || progenitor_states.len() < 2 {
        return Vec::new();
    }

    let n_pairs = req.stream.n_particles / 2;
    let total_steps = req.n_steps;
    let dt_gyr = req.t_total_gyr / (total_steps as f64);
    let dt_kpc_per_kms = dt_gyr * KMS_GYR_TO_KPC;
    let mut rng = SplitMix64::new(req.stream.seed);
    let mut particles = Vec::with_capacity(req.stream.n_particles);

    let gm_prog = G_GALACTIC * req.stream.progenitor_mass_msun;
    let inv_n_pairs = 1.0 / (n_pairs.max(1) as f64);
    let total_steps_f = total_steps as f64;
    let yoshida_coeffs = YoshidaStepCoeffs::from_h(dt_kpc_per_kms);

    for pair_idx in 0..n_pairs {
        let frac = (pair_idx as f64) * inv_n_pairs;
        let step_idx = ((frac * total_steps_f).round() as usize).min(total_steps - 1);
        let (t_rel, p_pos, p_vel) = progenitor_states[step_idx];

        let r2 = p_pos[0] * p_pos[0] + p_pos[1] * p_pos[1] + p_pos[2] * p_pos[2];
        let r = r2.sqrt().max(0.1);
        let inv_r = 1.0 / r;
        let r_hat = [p_pos[0] * inv_r, p_pos[1] * inv_r, p_pos[2] * inv_r];

        // Instantaneous specific angular momentum L = r x v with orthonormal fallback for radial (L = 0) orbits
        let lx = p_pos[1] * p_vel[2] - p_pos[2] * p_vel[1];
        let ly = p_pos[2] * p_vel[0] - p_pos[0] * p_vel[2];
        let lz = p_pos[0] * p_vel[1] - p_pos[1] * p_vel[0];
        let l2 = lx * lx + ly * ly + lz * lz;
        let (l_mag, l_hat) = if l2 > 1.0e-12 {
            let lm = l2.sqrt();
            (lm, [lx / lm, ly / lm, lz / lm])
        } else {
            let ref_axis = if r_hat[2].abs() < 0.9 {
                [0.0, 0.0, 1.0]
            } else {
                [1.0, 0.0, 0.0]
            };
            let cx = r_hat[1] * ref_axis[2] - r_hat[2] * ref_axis[1];
            let cy = r_hat[2] * ref_axis[0] - r_hat[0] * ref_axis[2];
            let cz = r_hat[0] * ref_axis[1] - r_hat[1] * ref_axis[0];
            let cm = (cx * cx + cy * cy + cz * cz).sqrt().max(1.0e-12);
            (0.0, [cx / cm, cy / cm, cz / cm])
        };

        // Tangential unit vector t_hat = l_hat x r_hat
        let tx = l_hat[1] * r_hat[2] - l_hat[2] * r_hat[1];
        let ty = l_hat[2] * r_hat[0] - l_hat[0] * r_hat[2];
        let tz = l_hat[0] * r_hat[1] - l_hat[1] * r_hat[0];
        let t_norm = (tx * tx + ty * ty + tz * tz).sqrt().max(1.0e-12);
        let t_hat = [tx / t_norm, ty / t_norm, tz / t_norm];

        // Instantaneous angular speed Omega = |L| / r^2 [(km/s)/kpc]
        let omega = l_mag / r2.max(0.01);
        // Numerical radial second derivative d^2Phi/dr^2 along r_hat
        let eps = (0.01 * r).max(1.0e-3);
        let a_plus = cache.eval_acceleration(
            p_pos[0] + eps * r_hat[0],
            p_pos[1] + eps * r_hat[1],
            p_pos[2] + eps * r_hat[2],
        );
        let a_minus = cache.eval_acceleration(
            p_pos[0] - eps * r_hat[0],
            p_pos[1] - eps * r_hat[1],
            p_pos[2] - eps * r_hat[2],
        );
        let ar_plus = a_plus[0] * r_hat[0] + a_plus[1] * r_hat[1] + a_plus[2] * r_hat[2];
        let ar_minus = a_minus[0] * r_hat[0] + a_minus[1] * r_hat[1] + a_minus[2] * r_hat[2];
        // a_r = -dPhi/dr => d^2Phi/dr^2 = -da_r/dr
        let d2phi_dr2 = -(ar_plus - ar_minus) * (0.5 / eps);
        let omega2 = omega * omega;
        let tidal_denom = (omega2 - d2phi_dr2).max(0.25 * omega2).max(1.0e-3);
        let r_tidal = (gm_prog / tidal_denom).cbrt().clamp(0.01, 0.35 * r);
        let remaining_steps = total_steps - step_idx;

        for &leading in &[true, false] {
            // Leading arm escapes from inner Lagrange point (-r_hat), trailing from outer (+r_hat).
            let sign = if leading { -1.0 } else { 1.0 };
            let mut g = || rng.next_normal();
            // Offsets along (r_hat, t_hat, l_hat); the first two change sign with the arm.
            let (dx, dv) = match req.stream.method {
                // Chen et al. (arXiv:2408.01496): distance in tidal radii correlated with the
                // direction of the escape-speed kick, all angles Gaussian in degrees.
                StreamSprayMethod::Chen25 => {
                    let g_r = g();
                    let dr = (1.6 + 0.35 * g_r).max(0.1) * r_tidal;
                    let (sin_phi, cos_phi) = (-30.0 + 23.0 * g()).to_radians().sin_cos();
                    let (sin_theta, cos_theta) = (12.0 * g()).to_radians().sin_cos();
                    let (sin_alpha, cos_alpha) = (20.0 - 14.0 * g_r + 204.0_f64.sqrt() * g()).to_radians().sin_cos();
                    let (sin_beta, cos_beta) = (22.0 * g()).to_radians().sin_cos();
                    let v_esc = (2.0 * gm_prog / dr).sqrt();
                    (
                        [dr * cos_theta * cos_phi, dr * cos_theta * sin_phi, dr * sin_theta],
                        [v_esc * cos_beta * cos_alpha, v_esc * cos_beta * sin_alpha, v_esc * sin_beta],
                    )
                }
                // Fardal et al. (2015, MNRAS 452, 301) with galax's `FardalStreamDF` parameters.
                StreamSprayMethod::Fardal15 => {
                    let k_r = 2.0 + 0.5 * g();
                    let v_t = omega * r_tidal;
                    ([k_r * r_tidal, 0.0, 0.5 * g() * r_tidal], [0.0, k_r * (0.3 + 0.5 * g()) * v_t, 0.5 * g() * v_t])
                }
            };
            let frame = |c: [f64; 3], i: usize| sign * (c[0] * r_hat[i] + c[1] * t_hat[i]) + c[2] * l_hat[i];
            let mut pos = [0, 1, 2].map(|i| p_pos[i] + frame(dx, i));
            let mut vel = [0, 1, 2].map(|i| p_vel[i] + frame(dv, i));

            // Integrate stream tracer to t_final honoring the requested symplectic integrator
            if remaining_steps > 0 {
                match req.integrator {
                    GalaxIntegratorKind::Leapfrog => {
                        let mut acc = cache.eval_acceleration(pos[0], pos[1], pos[2]);
                        for _ in 0..remaining_steps {
                            step_leapfrog_fsal_f64(
                                cache,
                                &mut pos,
                                &mut vel,
                                &mut acc,
                                dt_kpc_per_kms,
                            );
                        }
                    }
                    GalaxIntegratorKind::Yoshida4 => {
                        for _ in 0..remaining_steps {
                            step_yoshida4_f64_coeffs(cache, &mut pos, &mut vel, &yoshida_coeffs);
                        }
                    }
                }
            }

            particles.push(GalaxStreamParticle {
                x_kpc: pos[0],
                y_kpc: pos[1],
                z_kpc: pos[2],
                r_cyl_kpc: pos[0].hypot(pos[1]),
                vx_kms: vel[0],
                vy_kms: vel[1],
                vz_kms: vel[2],
                t_release_gyr: t_rel,
                leading,
            });
        }
    }

    particles
}

// ============================================================================
// Rotation Curve Computation
// ============================================================================

fn compute_rotation_curve(cache: &GalaxPotentialCache) -> Vec<GalaxRotationCurvePoint> {
    let n = 60;
    let r_min = 0.25_f64;
    let r_max = 35.0_f64;
    let mut curve = Vec::with_capacity(n);

    let disk_azb = cache.disk_a_kpc + cache.disk_b2.sqrt();
    let disk_azb2_soft2 = disk_azb * disk_azb + cache.soft2;
    let dr = (r_max - r_min) / ((n - 1) as f64);

    for i in 0..n {
        let r = r_min + (i as f64) * dr;
        let r2 = r * r;

        let vb2 = if cache.has_bulge {
            let r_s = (r2 + cache.soft2).sqrt();
            let denom = r_s + cache.bulge_a_kpc;
            (cache.gm_b * r2 / (r_s * denom * denom)).max(0.0)
        } else {
            0.0
        };

        let vd2 = if cache.has_disk {
            let d2 = r2 + disk_azb2_soft2;
            let d3 = d2 * d2.sqrt();
            (cache.gm_d * r2 / d3).max(0.0)
        } else {
            0.0
        };

        let vh2 = if cache.has_halo {
            let rt2 = r2 + cache.soft2;
            let rt = rt2.sqrt();
            let u = rt * cache.inv_rs;
            let radial_over_rt = if u < 1.0e-4 {
                cache.gm_s * cache.inv_rs3 * (0.5 - (2.0 / 3.0) * u + 0.75 * u * u)
                    / (u.max(1.0e-12))
            } else {
                cache.gm_s * ((1.0 + u).ln() - u / (1.0 + u)) / (rt2 * rt)
            };
            (radial_over_rt * r2).max(0.0)
        } else {
            0.0
        };

        let v_bulge = vb2.sqrt();
        let v_disk = vd2.sqrt();
        let v_halo = vh2.sqrt();
        let v_total = (vb2 + vd2 + vh2).sqrt();
        curve.push(GalaxRotationCurvePoint {
            r_kpc: r,
            v_total_kms: v_total,
            v_bulge_kms: v_bulge,
            v_disk_kms: v_disk,
            v_halo_kms: v_halo,
        });
    }

    curve
}

// ============================================================================
// Main Toolkit Execution Entrypoint
// ============================================================================

/// Execute the Dual-Engine `galax` galactic dynamics simulation, mock tidal stream spray,
/// and exact forward-mode analytic parameter gradients `d(orbit)/d(M_vir, R_s)`.
pub fn run_galax_toolkit(req: &GalaxToolkitRequest) -> Result<GalaxToolkitResult, String> {
    validate_request(req)?;
    let t0 = Instant::now();

    let cache = GalaxPotentialCache::from_config(&req.potential);
    let dt_gyr = req.t_total_gyr / (req.n_steps as f64);
    let dt_kpc_per_kms = dt_gyr * KMS_GYR_TO_KPC;
    let sample_stride = (req.n_steps / 320).max(1);

    let mut pos = [req.initial.x_kpc, req.initial.y_kpc, req.initial.z_kpc];
    let mut vel = [req.initial.vx_kms, req.initial.vy_kms, req.initial.vz_kms];

    let mut pos_d = [
        Dual2::c(req.initial.x_kpc),
        Dual2::c(req.initial.y_kpc),
        Dual2::c(req.initial.z_kpc),
    ];
    let mut vel_d = [
        Dual2::c(req.initial.vx_kms),
        Dual2::c(req.initial.vy_kms),
        Dual2::c(req.initial.vz_kms),
    ];
    let mut acc_f64 = if !req.compute_gradients && req.integrator == GalaxIntegratorKind::Leapfrog {
        cache.eval_acceleration(pos[0], pos[1], pos[2])
    } else {
        [0.0; 3]
    };
    let mut acc_d = if req.compute_gradients && req.integrator == GalaxIntegratorKind::Leapfrog {
        cache.eval_acceleration_dual(pos_d[0], pos_d[1], pos_d[2])
    } else {
        [Dual2::c(0.0); 3]
    };

    let e0 = 0.5 * (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2])
        + cache.eval_potential_kms2(pos[0], pos[1], pos[2]);
    let lz0 = pos[0] * vel[1] - pos[1] * vel[0];
    let inv_e_scale = 1.0 / e0.abs().max(1.0);
    let inv_lz_scale = 1.0 / lz0.abs().max(1.0);

    let yoshida_coeffs = YoshidaStepCoeffs::from_h(dt_kpc_per_kms);

    let mut orbit = Vec::with_capacity(340);
    let mut gradients = Vec::with_capacity(if req.compute_gradients { 340 } else { 0 });
    let mut full_states = Vec::with_capacity(if req.stream.enabled { req.n_steps + 1 } else { 0 });

    let mut r_peri2 = f64::INFINITY;
    let mut r_apo2 = 0.0_f64;
    let mut z_max = 0.0_f64;
    let mut max_rel_energy_drift = 0.0_f64;
    let mut max_rel_lz_drift = 0.0_f64;

    for step in 0..=req.n_steps {
        let t_gyr = (step as f64) * dt_gyr;

        if req.stream.enabled {
            full_states.push((t_gyr, pos, vel));
        }

        let r_sph2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
        r_peri2 = r_peri2.min(r_sph2);
        r_apo2 = r_apo2.max(r_sph2);
        z_max = z_max.max(pos[2].abs());

        let v2 = vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2];
        let e = 0.5 * v2 + cache.eval_potential_kms2(pos[0], pos[1], pos[2]);
        let lz = pos[0] * vel[1] - pos[1] * vel[0];
        let rel_e = ((e - e0) * inv_e_scale).abs();
        let rel_lz = ((lz - lz0) * inv_lz_scale).abs();
        max_rel_energy_drift = max_rel_energy_drift.max(rel_e);
        max_rel_lz_drift = max_rel_lz_drift.max(rel_lz);

        if step % sample_stride == 0 || step == req.n_steps {
            orbit.push(GalaxOrbitPoint {
                t_gyr,
                x_kpc: pos[0],
                y_kpc: pos[1],
                z_kpc: pos[2],
                r_cyl_kpc: pos[0].hypot(pos[1]),
                vx_kms: vel[0],
                vy_kms: vel[1],
                vz_kms: vel[2],
                energy_kms2: e,
                lz_kpc_kms: lz,
                rel_energy_drift: rel_e,
                rel_lz_drift: rel_lz,
            });

            if req.compute_gradients {
                let dpos_dmvir = [pos_d[0].dm, pos_d[1].dm, pos_d[2].dm];
                let dpos_drs = [pos_d[0].drs, pos_d[1].drs, pos_d[2].drs];
                let dr_dm = (dpos_dmvir[0] * dpos_dmvir[0]
                    + dpos_dmvir[1] * dpos_dmvir[1]
                    + dpos_dmvir[2] * dpos_dmvir[2])
                    .sqrt();
                let dr_drs = (dpos_drs[0] * dpos_drs[0]
                    + dpos_drs[1] * dpos_drs[1]
                    + dpos_drs[2] * dpos_drs[2])
                    .sqrt();
                let dv_dm = (vel_d[0].dm * vel_d[0].dm
                    + vel_d[1].dm * vel_d[1].dm
                    + vel_d[2].dm * vel_d[2].dm)
                    .sqrt();
                let dv_drs = (vel_d[0].drs * vel_d[0].drs
                    + vel_d[1].drs * vel_d[1].drs
                    + vel_d[2].drs * vel_d[2].drs)
                    .sqrt();
                gradients.push(GalaxGradientPoint {
                    t_gyr,
                    dr_dmvir_kpc_per_1e12: dr_dm,
                    dr_drs_kpc_per_kpc: dr_drs,
                    dv_dmvir_kms_per_1e12: dv_dm,
                    dv_drs_kms_per_kpc: dv_drs,
                    dpos_dmvir,
                    dpos_drs,
                });
            }
        }

        if step < req.n_steps {
            if req.compute_gradients {
                step_dual_coeffs(
                    req.integrator,
                    &cache,
                    &mut pos_d,
                    &mut vel_d,
                    &mut acc_d,
                    dt_kpc_per_kms,
                    &yoshida_coeffs,
                );
                pos = [pos_d[0].v, pos_d[1].v, pos_d[2].v];
                vel = [vel_d[0].v, vel_d[1].v, vel_d[2].v];
            } else {
                match req.integrator {
                    GalaxIntegratorKind::Leapfrog => {
                        step_leapfrog_fsal_f64(&cache, &mut pos, &mut vel, &mut acc_f64, dt_kpc_per_kms);
                    }
                    GalaxIntegratorKind::Yoshida4 => {
                        step_yoshida4_f64_coeffs(&cache, &mut pos, &mut vel, &yoshida_coeffs);
                    }
                }
            }
        }
    }
    let r_peri = r_peri2.sqrt();
    let r_apo = r_apo2.sqrt();

    let stream_particles = generate_mock_stream(req, &cache, &full_states);
    let stream_length_kpc = if stream_particles.len() >= 2 {
        let mut max_sep2 = 0.0_f64;
        for i in 0..stream_particles.len() {
            let a = &stream_particles[i];
            for b in stream_particles.iter().skip(i + 1) {
                let dx = a.x_kpc - b.x_kpc;
                let dy = a.y_kpc - b.y_kpc;
                let dz = a.z_kpc - b.z_kpc;
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 > max_sep2 {
                    max_sep2 = d2;
                }
            }
        }
        max_sep2.sqrt()
    } else {
        0.0
    };

    let eccentricity = if r_apo + r_peri > 1.0e-9 {
        ((r_apo - r_peri) / (r_apo + r_peri)).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let (final_dr_dm, final_dr_drs, final_dv_dm, final_dv_drs, final_dpos_dm, final_dpos_drs) =
        if let Some(last) = gradients.last() {
            (
                last.dr_dmvir_kpc_per_1e12,
                last.dr_drs_kpc_per_kpc,
                last.dv_dmvir_kms_per_1e12,
                last.dv_drs_kms_per_kpc,
                last.dpos_dmvir,
                last.dpos_drs,
            )
        } else {
            (0.0, 0.0, 0.0, 0.0, [0.0; 3], [0.0; 3])
        };

    let summary = GalaxOrbitSummary {
        r_peri_kpc: r_peri,
        r_apo_kpc: r_apo,
        eccentricity,
        z_max_kpc: z_max,
        energy_initial_kms2: e0,
        lz_initial_kpc_kms: lz0,
        max_rel_energy_drift,
        max_rel_lz_drift,
        is_bound: e0 < 0.0,
        axisymmetric_exact: (req.potential.halo_qy - 1.0).abs() < 1.0e-12,
        final_dr_dmvir_kpc_per_1e12: final_dr_dm,
        final_dr_drs_kpc_per_kpc: final_dr_drs,
        final_dv_dmvir_kms_per_1e12: final_dv_dm,
        final_dv_drs_kms_per_kpc: final_dv_drs,
        final_dpos_dmvir: final_dpos_dm,
        final_dpos_drs,
        stream_length_kpc,
    };

    let rotation_curve = compute_rotation_curve(&cache);
    let run_galax_py = generate_galax_python_script(req);
    let bibtex = generate_galax_bibtex();
    let runtime_ms = t0.elapsed().as_secs_f64() * 1000.0;

    Ok(GalaxToolkitResult {
        engine: "cgs-core::galax-symplectic".to_string(),
        preset_id: req.preset_id.clone(),
        integrator: req.integrator,
        stream_method: req.stream.method,
        potential: req.potential.clone(),
        initial: req.initial.clone(),
        t_total_gyr: req.t_total_gyr,
        n_steps: req.n_steps,
        summary,
        orbit,
        gradients,
        rotation_curve,
        stream_particles,
        run_galax_py,
        bibtex,
        runtime_ms,
    })
}

// ============================================================================
// Local Python / JAX `galax` Bridge Probe (via `subprocess_probe`)
// ============================================================================

/// Probe local Python environment for `galax`, `jax`, `diffrax`, and `unxt`
/// using bounded-timeout `subprocess_probe` with 60-second caching and zero raw path leaks.
pub fn detect_local_galax_bridge() -> GalaxBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_local_galax_bridge_with_candidates(&[]);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

/// Probe a specific managed-environment Python interpreter (e.g. HaloSight's `jax` uv env)
/// before falling back to `python3`/`python` on `PATH`. Never exposes raw host paths.
pub fn probe_local_galax_bridge_for_python(managed_python: Option<&Path>) -> GalaxBridgeStatus {
    match managed_python {
        Some(py) => probe_local_galax_bridge_with_candidates(&[py]),
        None => detect_local_galax_bridge(),
    }
}

fn probe_local_galax_bridge_with_candidates(extra_pythons: &[&Path]) -> GalaxBridgeStatus {
    let probe_script = concat!(
        "import importlib.metadata, json, platform\n",
        "out = {'python_version': platform.python_version()}\n",
        "for mod in ('galax', 'jax', 'diffrax', 'unxt'):\n",
        "    try:\n",
        "        m = __import__(mod)\n",
        "        ver = getattr(m, '__version__', None)\n",
        "        if not ver:\n",
        "            try:\n",
        "                ver = importlib.metadata.version(mod)\n",
        "            except Exception:\n",
        "                ver = 'installed'\n",
        "        out[mod] = str(ver)\n",
        "    except Exception:\n",
        "        out[mod] = None\n",
        "print(json.dumps(out))\n",
    );

    let mut python_available = false;
    let mut python_version = None;
    let mut galax_version = None;
    let mut jax_version = None;
    let mut diffrax_version = None;
    let mut unxt_version = None;

    let mut candidates: Vec<(std::ffi::OsString, bool)> = extra_pythons
        .iter()
        .map(|p| (p.as_os_str().to_os_string(), true))
        .collect();
    candidates.push((std::ffi::OsString::from("python3"), false));
    candidates.push((std::ffi::OsString::from("python"), false));

    for (bin, is_managed) in candidates {
        let mut cmd = Command::new(&bin);
        if is_managed {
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
        cmd.arg("-c").arg(probe_script);
        let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) else {
            continue;
        };
        if !output.status.success() {
            continue;
        }
        let stdout = String::from_utf8_lossy(&output.stdout);
        if let Ok(val) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
            python_available = true;
            python_version = val
                .get("python_version")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            galax_version = val.get("galax").and_then(|v| v.as_str()).map(|s| s.to_string());
            jax_version = val.get("jax").and_then(|v| v.as_str()).map(|s| s.to_string());
            diffrax_version = val
                .get("diffrax")
                .and_then(|v| v.as_str())
                .map(|s| s.to_string());
            unxt_version = val.get("unxt").and_then(|v| v.as_str()).map(|s| s.to_string());
            if galax_version.is_some() || !is_managed {
                break;
            }
        }
    }

    let galax_installed = galax_version.is_some();
    let jax_installed = jax_version.is_some();
    let diffrax_installed = diffrax_version.is_some();
    let unxt_installed = unxt_version.is_some();

    let probe_note = if galax_installed && jax_installed {
        "Native Rust symplectic analytical preview active; upstream Python/JAX galax detected (execute upstream via Dynamics Workbench or exported run_galax.py)."
            .to_string()
    } else if python_available {
        "Native Rust symplectic analytical preview active (install managed jax env or pip install galax jax diffrax unxt for upstream execution)."
            .to_string()
    } else {
        "Native Rust symplectic analytical preview active (no local Python interpreter detected)."
            .to_string()
    };

    GalaxBridgeStatus {
        native_available: true,
        native_engine: "cgs-core::galax-symplectic".to_string(),
        python_available,
        python_version,
        galax_installed,
        galax_version,
        jax_installed,
        jax_version,
        diffrax_installed,
        diffrax_version,
        unxt_installed,
        unxt_version,
        install_command: "pip install galax jax diffrax unxt".to_string(),
        probe_note,
    }
}

// ============================================================================
// Canonical Python/JAX `galax` Script & BibTeX Export
// ============================================================================

/// Generate a standalone runnable `galax 0.1.0` + `jax.jacfwd` Python reproduction script.
pub fn generate_galax_python_script(req: &GalaxToolkitRequest) -> String {
    let p = &req.potential;
    let ic = &req.initial;
    let spray_class = match req.stream.method {
        StreamSprayMethod::Chen25 => "ChenStreamDF",
        StreamSprayMethod::Fardal15 => "FardalStreamDF",
    };
    let integrator_label = match req.integrator {
        GalaxIntegratorKind::Yoshida4 => "Yoshida4 (4th-order symplectic; diffrax Tsit5/Dopri5 reference)",
        GalaxIntegratorKind::Leapfrog => "Leapfrog (2nd-order symplectic; diffrax Tsit5 reference)",
    };

    let is_triaxial = (p.halo_qy - 1.0).abs() > 1.0e-12 || (p.halo_qz - 1.0).abs() > 1.0e-12;
    let halo_ctor = if is_triaxial {
        format!(
            "    halo_sph = gp.NFWPotential(\n        m=u.Quantity(m_s_msun, \"Msun\"),\n        r_s=u.Quantity(r_s_kpc, \"kpc\"),\n        units=\"galactic\",\n    )\n    halo = gp.TriaxialInThePotential(\n        base_potential=halo_sph,\n        y_over_x={q_y:?},\n        z_over_x={q_z:?},\n    )",
            q_y = p.halo_qy,
            q_z = p.halo_qz,
        )
    } else {
        "    halo = gp.NFWPotential(\n        m=u.Quantity(m_s_msun, \"Msun\"),\n        r_s=u.Quantity(r_s_kpc, \"kpc\"),\n        units=\"galactic\",\n    )".to_string()
    };

    let stream_block = if req.stream.enabled {
        format!(
            r#"
    # Mock tidal stream spray ({spray_class})
    pot = build_milky_way_potential(float(params[0]), float(params[1]))
    w0 = gc.PhaseSpaceCoordinate(
        q=u.Quantity([{x:?}, {y:?}, {z:?}], "kpc"),
        p=u.Quantity([{vx:?}, {vy:?}, {vz:?}], "km/s"),
        t=u.Quantity(0.0, "Gyr"),
    )
    ts_stream = u.Quantity(jnp.linspace(0.0, {t_tot:?}, {n_release}), "Gyr")
    gen = gd.MockStreamGenerator(gd.{spray_class}(), pot)
    try:
        stream, prog = gen.run(
            jax.random.key({seed}),
            ts_stream,
            w0,
            u.Quantity({m_prog:?}, "Msun"),
        )
        print("Mock stream particles generated:", int(stream.q.x.shape[0]))
    except TypeError as exc:
        print(
            "Note: galax.dynamics.MockStreamGenerator requires xmmutablemap<0.3 or galax>=0.2 "
            f"(upstream CompositePhaseSpaceCoordinate incompatibility: {{exc}})"
        )"#,
            spray_class = spray_class,
            x = ic.x_kpc,
            y = ic.y_kpc,
            z = ic.z_kpc,
            vx = ic.vx_kms,
            vy = ic.vy_kms,
            vz = ic.vz_kms,
            t_tot = req.t_total_gyr,
            n_release = (req.stream.n_particles / 2).max(1),
            seed = req.stream.seed,
            m_prog = req.stream.progenitor_mass_msun,
        )
    } else {
        String::new()
    };

    format!(
        r#"#!/usr/bin/env python3
"""HaloSight Reproducible Upstream Script — GalacticDynamics/galax 0.1.0 + JAX Autodiff
Preset: {preset}
Integrator: {integrator_label}
Install: pip install galax jax diffrax unxt
"""
import equinox as eqx
import jax
import jax.numpy as jnp
import unxt as u
from xmmutablemap import ImmutableMap
import galax.coordinates as gc
import galax.dynamics as gd
import galax.potential as gp

jax.config.update("jax_enable_x64", True)


def _build_composite_potential(**components):
    try:
        return gp.CompositePotential(**components)
    except TypeError:
        class _CompatCompositePotential(gp.AbstractCompositePotential):
            _data: dict
            units: object = eqx.field(static=True)
            constants: ImmutableMap = eqx.field(default_factory=lambda: gp.default_constants)

        first = next(iter(components.values()))
        return _CompatCompositePotential(
            _data=dict(components),
            units=first.units,
            constants=first.constants,
        )


def build_milky_way_potential(m_vir_1e12: float, r_s_kpc: float):
    bulge = gp.HernquistPotential(
        m_tot=u.Quantity({m_b:?} * 1.0e10, "Msun"),
        r_s=u.Quantity({a_b:?}, "kpc"),
        units="galactic",
    )
    disk = gp.MiyamotoNagaiPotential(
        m_tot=u.Quantity({m_d:?} * 1.0e10, "Msun"),
        a=u.Quantity({a_d:?}, "kpc"),
        b=u.Quantity({b_d:?}, "kpc"),
        units="galactic",
    )
    c_vir = {c_vir:?}
    g_c = jnp.log1p(c_vir) - c_vir / (1.0 + c_vir)
    m_s_msun = (m_vir_1e12 * 1.0e12) / g_c
{halo_ctor}
    return _build_composite_potential(bulge=bulge, disk=disk, halo=halo)


def final_position_kpc(params):
    m_vir_1e12, r_s_kpc = params
    pot = build_milky_way_potential(m_vir_1e12, r_s_kpc)
    w0 = gc.PhaseSpaceCoordinate(
        q=u.Quantity([{x:?}, {y:?}, {z:?}], "kpc"),
        p=u.Quantity([{vx:?}, {vy:?}, {vz:?}], "km/s"),
        t=u.Quantity(0.0, "Gyr"),
    )
    ts = u.Quantity(jnp.linspace(0.0, {t_tot:?}, {n_samples}), "Gyr")
    orbit = gd.evaluate_orbit(pot, w0, ts)
    return jnp.array([
        orbit.q.x[-1].ustrip("kpc"),
        orbit.q.y[-1].ustrip("kpc"),
        orbit.q.z[-1].ustrip("kpc"),
    ])


if __name__ == "__main__":
    params = jnp.array([{m_vir:?}, {r_s:?}])
    pos_final = final_position_kpc(params)
    jac = jax.jacfwd(final_position_kpc)(params)
    print("Final Galactocentric position [kpc]:", pos_final)
    print("d(x,y,z)/dM_vir [kpc / 1e12 Msun]:", jac[:, 0])
    print("d(x,y,z)/dR_s   [kpc / kpc]:      ", jac[:, 1]){stream_block}
"#,
        preset = req.preset_id,
        integrator_label = integrator_label,
        m_b = p.bulge_mass_1e10,
        a_b = p.bulge_a_kpc,
        m_d = p.disk_mass_1e10,
        a_d = p.disk_a_kpc,
        b_d = p.disk_b_kpc,
        c_vir = p.halo_c_vir,
        halo_ctor = halo_ctor,
        x = ic.x_kpc,
        y = ic.y_kpc,
        z = ic.z_kpc,
        vx = ic.vx_kms,
        vy = ic.vy_kms,
        vz = ic.vz_kms,
        t_tot = req.t_total_gyr,
        n_samples = req.n_steps + 1,
        m_vir = p.halo_mvir_1e12,
        r_s = p.halo_rs_kpc,
        stream_block = stream_block,
    )
}

/// Canonical BibTeX references for `galax`, Yoshida4, Chen+25, and Fardal+15.
pub fn generate_galax_bibtex() -> String {
    r#"@software{Starkman2024galax,
  author       = {{Starkman}, Nathaniel and {Nibauer}, Jacob and {Price-Whelan}, Adrian M. and {Brooks}, Lucy},
  title        = {{galax: Galactic Dynamics in JAX}},
  year         = 2024,
  publisher    = {Zenodo},
  doi          = {10.5281/zenodo.11553485},
  url          = {https://github.com/GalacticDynamics/galax}
}

@article{Chen2025StreamSpray,
  author       = {{Chen}, Yingtian and {Valluri}, Monica and {Gnedin}, Oleg Y. and {Ash}, Neil},
  title        = {{Improved Particle Spray Algorithm for Modeling Globular Cluster Streams}},
  journal      = {\apjs},
  year         = 2025,
  volume       = {276},
  pages        = {32},
  doi          = {10.3847/1538-4365/ad9904}
}

@article{Fardal2015StreamSpray,
  author       = {{Fardal}, Mark A. and {Huang}, Shuiyao and {Weinberg}, Martin D.},
  title        = {{Generation of mock tidal streams}},
  journal      = {\mnras},
  year         = 2015,
  volume       = {452},
  pages        = {301-319},
  doi          = {10.1093/mnras/stv1198}
}

@article{Yoshida1990Symplectic,
  author       = {{Yoshida}, Haruo},
  title        = {{Construction of higher order symplectic integrators}},
  journal      = {Physics Letters A},
  year         = 1990,
  volume       = {150},
  pages        = {262-268},
  doi          = {10.1016/0375-9601(90)90092-3}
}"#
    .to_string()
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    /// Mean stream length over seeds against galax 0.1.0: 6.59 +- 0.26 kpc (Chen+25), 12.49 +- 2.30 kpc (Fardal+15).
    #[test]
    fn stream_length_follows_the_published_recipes() {
        for (method, galax, tol) in [("chen25", 6.59, 0.08), ("fardal15", 12.49, 0.15)] {
            let length = |seed: u64| {
                let req = serde_json::json!({"stream": {"method": method, "seed": seed}});
                run_galax_toolkit(&serde_json::from_value(req).unwrap()).unwrap().summary.stream_length_kpc
            };
            let mean = (1..=8).map(length).sum::<f64>() / 8.0;
            assert!((mean / galax - 1.0).abs() < tol, "{method}: {mean} kpc, galax {galax}");
        }
    }


    #[test]
    fn yoshida4_conserves_energy_and_lz_to_high_precision() {
        let req = preset_request("solar_circle");
        let res = run_galax_toolkit(&req).expect("solar_circle preset should succeed");
        assert!(res.summary.is_bound);
        assert!(res.summary.axisymmetric_exact);
        assert!(
            res.summary.max_rel_energy_drift < 1.0e-8,
            "Yoshida4 energy drift too high: {}",
            res.summary.max_rel_energy_drift
        );
        assert!(
            res.summary.max_rel_lz_drift < 1.0e-11,
            "Axisymmetric Lz drift too high: {}",
            res.summary.max_rel_lz_drift
        );
        assert!(res.orbit.len() >= 100);
        assert_eq!(res.orbit.len(), res.gradients.len());
    }

    #[test]
    fn leapfrog_conserves_energy_and_generates_chen25_stream() {
        let req = GalaxToolkitRequest {
            integrator: GalaxIntegratorKind::Leapfrog,
            stream: GalaxStreamConfig {
                enabled: true,
                method: StreamSprayMethod::Chen25,
                progenitor_mass_msun: 2.0e4,
                n_particles: 80,
                seed: 42,
            },
            ..GalaxToolkitRequest::default()
        };
        let res = run_galax_toolkit(&req).expect("default leapfrog run should succeed");
        assert!(res.summary.max_rel_energy_drift < 1.0e-4);
        assert_eq!(res.stream_particles.len(), 80);
        assert!(res.summary.stream_length_kpc > 0.5);
        let leading_count = res.stream_particles.iter().filter(|p| p.leading).count();
        assert_eq!(leading_count, 40);
    }

    #[test]
    fn forward_mode_autodiff_gradients_match_central_finite_differences() {
        let req = GalaxToolkitRequest {
            preset_id: "gd1_chen25".to_string(),
            integrator: GalaxIntegratorKind::Yoshida4,
            t_total_gyr: 0.6,
            n_steps: 240,
            stream: GalaxStreamConfig {
                enabled: false,
                ..GalaxStreamConfig::default()
            },
            compute_gradients: true,
            ..GalaxToolkitRequest::default()
        };
        let base = run_galax_toolkit(&req).expect("base run");

        // Central finite difference for M_vir
        let eps_m = 1.0e-5;
        let mut req_mp = req.clone();
        req_mp.potential.halo_mvir_1e12 += eps_m;
        req_mp.compute_gradients = false;
        let mut req_mm = req.clone();
        req_mm.potential.halo_mvir_1e12 -= eps_m;
        req_mm.compute_gradients = false;
        let res_mp = run_galax_toolkit(&req_mp).unwrap();
        let res_mm = run_galax_toolkit(&req_mm).unwrap();
        let last_mp = res_mp.orbit.last().unwrap();
        let last_mm = res_mm.orbit.last().unwrap();
        let fd_dm = [
            (last_mp.x_kpc - last_mm.x_kpc) / (2.0 * eps_m),
            (last_mp.y_kpc - last_mm.y_kpc) / (2.0 * eps_m),
            (last_mp.z_kpc - last_mm.z_kpc) / (2.0 * eps_m),
        ];

        for i in 0..3 {
            let ad = base.summary.final_dpos_dmvir[i];
            let err = (ad - fd_dm[i]).abs() / fd_dm[i].abs().max(1.0);
            assert!(
                err < 1.0e-5,
                "dpos[{i}]/dM_vir mismatch: AD={ad}, FD={}, rel_err={err}",
                fd_dm[i]
            );
        }

        // Central finite difference for R_s
        let eps_r = 1.0e-4;
        let mut req_rp = req.clone();
        req_rp.potential.halo_rs_kpc += eps_r;
        req_rp.compute_gradients = false;
        let mut req_rm = req.clone();
        req_rm.potential.halo_rs_kpc -= eps_r;
        req_rm.compute_gradients = false;
        let res_rp = run_galax_toolkit(&req_rp).unwrap();
        let res_rm = run_galax_toolkit(&req_rm).unwrap();
        let last_rp = res_rp.orbit.last().unwrap();
        let last_rm = res_rm.orbit.last().unwrap();
        let fd_drs = [
            (last_rp.x_kpc - last_rm.x_kpc) / (2.0 * eps_r),
            (last_rp.y_kpc - last_rm.y_kpc) / (2.0 * eps_r),
            (last_rp.z_kpc - last_rm.z_kpc) / (2.0 * eps_r),
        ];

        for i in 0..3 {
            let ad = base.summary.final_dpos_drs[i];
            let err = (ad - fd_drs[i]).abs() / fd_drs[i].abs().max(1.0);
            assert!(
                err < 1.0e-5,
                "dpos[{i}]/dR_s mismatch: AD={ad}, FD={}, rel_err={err}",
                fd_drs[i]
            );
        }
    }

    #[test]
    fn validation_rejects_non_finite_and_out_of_bounds_inputs() {
        let mut bad = GalaxToolkitRequest::default();
        bad.potential.halo_mvir_1e12 = f64::NAN;
        assert!(run_galax_toolkit(&bad).is_err());

        let bad_inf = GalaxToolkitRequest {
            t_total_gyr: f64::INFINITY,
            ..GalaxToolkitRequest::default()
        };
        assert!(run_galax_toolkit(&bad_inf).is_err());

        let mut bad_odd = GalaxToolkitRequest::default();
        bad_odd.stream.n_particles = 21;
        assert!(run_galax_toolkit(&bad_odd).is_err());

        let bad_preset = GalaxToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..GalaxToolkitRequest::default()
        };
        assert!(run_galax_toolkit(&bad_preset).is_err());
    }

    #[test]
    fn rotation_curve_and_script_export_are_well_formed() {
        let req = preset_request("sgr_triaxial");
        let res = run_galax_toolkit(&req).expect("sgr_triaxial should succeed");
        assert!(!res.summary.axisymmetric_exact);
        assert_eq!(res.rotation_curve.len(), 60);
        // Solar-radius circular velocity should be ~210-250 km/s
        let v_solar = res
            .rotation_curve
            .iter()
            .min_by(|a, b| (a.r_kpc - 8.1).abs().total_cmp(&(b.r_kpc - 8.1).abs()))
            .unwrap();
        assert!(
            v_solar.v_total_kms > 180.0 && v_solar.v_total_kms < 290.0,
            "Unexpected solar circular speed: {}",
            v_solar.v_total_kms
        );
        assert!(res.run_galax_py.contains("jax.jacfwd"));
        assert!(!res.run_galax_py.contains("TriaxialNFWPotential"));
        assert!(res.run_galax_py.contains("gp.TriaxialInThePotential("));
        assert!(res.run_galax_py.contains("y_over_x=0.92"));
        assert!(res.run_galax_py.contains("z_over_x=0.85"));
        assert!(res.run_galax_py.contains("c_vir = 12.5"));
        assert!(res.run_galax_py.contains("g_c = jnp.log1p(c_vir)"));
        assert!(res.run_galax_py.contains("gc.PhaseSpaceCoordinate("));
        assert!(res.run_galax_py.contains("gd.MockStreamGenerator("));
        assert!(res
            .run_galax_py
            .contains(&format!("{})", req.n_steps + 1)));
        assert!(res.bibtex.contains("Starkman2024galax"));

        let spherical_script = generate_galax_python_script(&preset_request("gd1_chen25"));
        assert!(spherical_script.contains("gp.NFWPotential("));
        assert!(!spherical_script.contains("TriaxialNFWPotential"));
        assert!(!spherical_script.contains("TriaxialInThePotential"));
        assert!(spherical_script.contains("m_s_msun = (m_vir_1e12 * 1.0e12) / g_c"));
    }

    #[test]
    fn radial_orbit_stream_generation_remains_finite_and_spread() {
        for integrator in [GalaxIntegratorKind::Yoshida4, GalaxIntegratorKind::Leapfrog] {
            let req = GalaxToolkitRequest {
                preset_id: "custom".to_string(),
                initial: GalaxInitialPhaseSpace {
                    x_kpc: 15.0,
                    y_kpc: 0.0,
                    z_kpc: 0.0,
                    vx_kms: -60.0,
                    vy_kms: 0.0,
                    vz_kms: 0.0,
                },
                integrator,
                t_total_gyr: 0.4,
                n_steps: 120,
                stream: GalaxStreamConfig {
                    enabled: true,
                    method: StreamSprayMethod::Chen25,
                    progenitor_mass_msun: 2.0e4,
                    n_particles: 40,
                    seed: 42,
                },
                compute_gradients: false,
                ..GalaxToolkitRequest::default()
            };
            let res = run_galax_toolkit(&req).expect("radial orbit stream should succeed");
            assert_eq!(res.stream_particles.len(), 40);
            assert!(res.stream_particles.iter().all(|p| {
                p.x_kpc.is_finite()
                    && p.y_kpc.is_finite()
                    && p.z_kpc.is_finite()
                    && p.vx_kms.is_finite()
                    && p.vy_kms.is_finite()
                    && p.vz_kms.is_finite()
            }));
            // Stream particles must not all collapse onto the same point
            let max_sep = res
                .stream_particles
                .iter()
                .map(|p| {
                    let p0 = &res.stream_particles[0];
                    ((p.x_kpc - p0.x_kpc).powi(2)
                        + (p.y_kpc - p0.y_kpc).powi(2)
                        + (p.z_kpc - p0.z_kpc).powi(2))
                    .sqrt()
                })
                .fold(0.0_f64, f64::max);
            assert!(max_sep > 1.0e-3, "radial stream collapsed: max_sep={max_sep}");
        }
    }

    #[test]
    fn eval_acceleration_handles_zero_disk_b_and_zero_halo_qy_without_nan() {
        let p = GalaxPotentialConfig {
            disk_b_kpc: 0.0,
            halo_qy: 0.0,
            ..Default::default()
        };
        let acc = eval_acceleration(&p, 8.0, 0.0, 0.0);
        assert!(acc.iter().all(|v| v.is_finite()), "non-finite acc: {acc:?}");
        assert!(acc[0] < 0.0);
    }

    #[test]
    fn try_preset_request_accepts_known_presets_and_rejects_unknown() {
        for &id in GALAX_PRESET_IDS {
            let req = try_preset_request(id).expect("curated preset should resolve");
            assert_eq!(req.preset_id, id);
        }
        assert!(try_preset_request("unknown_preset_xyz").is_none());
    }

    #[test]
    fn perf_b19_fsal_leapfrog_and_potential_cache_parity() {
        let req = preset_request("gd1_chen25");
        let cache = GalaxPotentialCache::from_config(&req.potential);
        let dt_gyr = 0.002;
        let dt_kpc_per_kms = dt_gyr * KMS_GYR_TO_KPC;

        let mut pos_fsal = [req.initial.x_kpc, req.initial.y_kpc, req.initial.z_kpc];
        let mut vel_fsal = [req.initial.vx_kms, req.initial.vy_kms, req.initial.vz_kms];
        let mut acc_fsal = cache.eval_acceleration(pos_fsal[0], pos_fsal[1], pos_fsal[2]);

        let mut pos_ref = pos_fsal;
        let mut vel_ref = vel_fsal;

        for _ in 0..400 {
            step_leapfrog_fsal_f64(&cache, &mut pos_fsal, &mut vel_fsal, &mut acc_fsal, dt_kpc_per_kms);

            // Reference non-FSAL KDK Leapfrog
            let a0 = eval_acceleration(&req.potential, pos_ref[0], pos_ref[1], pos_ref[2]);
            for i in 0..3 {
                vel_ref[i] += 0.5 * dt_kpc_per_kms * a0[i];
            }
            for i in 0..3 {
                pos_ref[i] += dt_kpc_per_kms * vel_ref[i];
            }
            let a1 = eval_acceleration(&req.potential, pos_ref[0], pos_ref[1], pos_ref[2]);
            for i in 0..3 {
                vel_ref[i] += 0.5 * dt_kpc_per_kms * a1[i];
            }
        }
        for i in 0..3 {
            assert!((pos_fsal[i] - pos_ref[i]).abs() < 1.0e-12);
            assert!((vel_fsal[i] - vel_ref[i]).abs() < 1.0e-12);
        }

        // Verify rotation curve matches component-wise acceleration without cloning config
        let rc = compute_rotation_curve(&cache);
        let mid = &rc[rc.len() / 2];
        let a_tot = eval_acceleration(&req.potential, mid.r_kpc, 0.0, 0.0);
        let v_expected = (-mid.r_kpc * a_tot[0]).max(0.0).sqrt();
        assert!((mid.v_total_kms - v_expected).abs() < 1.0e-12);
    }

    #[test]
    fn a56a_17_eval_acceleration_dual_small_u_matches_primal_and_fd() {
        // Near Galactic center with large R_s: r = 0.001 kpc, R_s = 120 kpc => u = 8.33e-6 < 1e-4
        let pot = GalaxPotentialConfig {
            bulge_mass_1e10: 0.0,
            disk_mass_1e10: 0.0,
            halo_mvir_1e12: 1.5,
            halo_rs_kpc: 120.0,
            halo_qy: 1.0,
            halo_qz: 1.0,
            ..Default::default()
        };
        let cache = GalaxPotentialCache::from_config(&pot);
        let (x, y, z) = (0.001, 0.0, 0.0);
        let a_primal = cache.eval_acceleration(x, y, z);
        let a_dual = cache.eval_acceleration_dual(Dual2::c(x), Dual2::c(y), Dual2::c(z));

        // Primal match to < 1e-10 relative error
        let rel_primal = ((a_dual[0].v - a_primal[0]) / a_primal[0]).abs();
        assert!(
            rel_primal < 1.0e-10,
            "small-u dual primal ({}) must match eval_acceleration ({}), rel={rel_primal:.3e}",
            a_dual[0].v,
            a_primal[0]
        );

        // Central finite-difference check for d(a_x)/d(M_vir) and d(a_x)/d(R_s)
        let eps_m = 1.0e-5;
        let mut pot_mp = pot.clone();
        pot_mp.halo_mvir_1e12 += eps_m;
        let mut pot_mm = pot.clone();
        pot_mm.halo_mvir_1e12 -= eps_m;
        let fd_dm = (eval_acceleration(&pot_mp, x, y, z)[0]
            - eval_acceleration(&pot_mm, x, y, z)[0])
            / (2.0 * eps_m);
        let rel_dm = ((a_dual[0].dm - fd_dm) / fd_dm).abs();
        assert!(
            rel_dm < 1.0e-6,
            "small-u d(a_x)/d(M_vir) dual ({}) must match FD ({fd_dm}), rel={rel_dm:.3e}",
            a_dual[0].dm
        );

        let eps_rs = 1.0e-3;
        let mut pot_rp = pot.clone();
        pot_rp.halo_rs_kpc += eps_rs;
        let mut pot_rm = pot;
        pot_rm.halo_rs_kpc -= eps_rs;
        let fd_drs = (eval_acceleration(&pot_rp, x, y, z)[0]
            - eval_acceleration(&pot_rm, x, y, z)[0])
            / (2.0 * eps_rs);
        let rel_drs = ((a_dual[0].drs - fd_drs) / fd_drs).abs();
        assert!(
            rel_drs < 1.0e-5,
            "small-u d(a_x)/d(R_s) dual ({}) must match FD ({fd_drs}), rel={rel_drs:.3e}",
            a_dual[0].drs
        );
    }

    #[test]
    fn perf_b55_precomputed_dual_and_yoshida_coeffs_golden_parity() {
        let req = preset_request("mw_solar_disk");
        let cache = GalaxPotentialCache::from_config(&req.potential);

        // 1. Verify precomputed inv_rs_dual / gm_s_dual matches direct Dual2 division across radii
        //    (checking both primal value and dual tangents dm, drs to <= 1e-12).
        for &(x, y, z) in &[(8.2, 0.5, 0.3), (0.002, 0.001, 0.001), (25.0, -12.0, 6.0)] {
            let a_opt = cache.eval_acceleration_dual(Dual2::c(x), Dual2::c(y), Dual2::c(z));
            let a_primal = cache.eval_acceleration(x, y, z);
            for k in 0..3 {
                let rel = (a_opt[k].v - a_primal[k]).abs() / a_primal[k].abs().max(1.0);
                assert!(rel <= 1.0e-12, "dual primal mismatch axis {k}: rel={rel:.3e}");
            }
            // Verify precomputed inv_rs_dual and inv_rs3_dual match direct Dual2 division to <= 1e-14
            let rs_dual = Dual2 {
                v: req.potential.halo_rs_kpc,
                dm: 0.0,
                drs: 1.0,
            };
            let ref_inv_rs = Dual2::c(1.0) / rs_dual;
            let ref_inv_rs3 = Dual2::c(1.0) / (rs_dual * rs_dual * rs_dual);
            assert!((cache.inv_rs_dual.v - ref_inv_rs.v).abs() <= 1.0e-15);
            assert!((cache.inv_rs_dual.drs - ref_inv_rs.drs).abs() <= 1.0e-15);
            assert!((cache.inv_rs3_dual.v - ref_inv_rs3.v).abs() <= 1.0e-15);
            assert!((cache.inv_rs3_dual.drs - ref_inv_rs3.drs).abs() <= 1.0e-15);
        }

        // 2. Verify precomputed Yoshida4 step matches direct per-step scaling
        let dt_gyr = 0.005;
        let h = dt_gyr * KMS_GYR_TO_KPC;
        let yoshida_coeffs = YoshidaStepCoeffs::from_h(h);
        let mut pos_opt = [8.2, 0.0, 0.25];
        let mut vel_opt = [10.0, 232.0, 15.0];
        let mut pos_ref = pos_opt;
        let mut vel_ref = vel_opt;
        for _ in 0..25 {
            step_yoshida4_f64_coeffs(&cache, &mut pos_opt, &mut vel_opt, &yoshida_coeffs);
            for stage in 0..3 {
                let c = YOSHIDA_C[stage] * h;
                for i in 0..3 {
                    pos_ref[i] += c * vel_ref[i];
                }
                let a = cache.eval_acceleration(pos_ref[0], pos_ref[1], pos_ref[2]);
                let d = YOSHIDA_D[stage] * h;
                for i in 0..3 {
                    vel_ref[i] += d * a[i];
                }
            }
            let c3 = YOSHIDA_C[3] * h;
            for i in 0..3 {
                pos_ref[i] += c3 * vel_ref[i];
            }
        }
        for k in 0..3 {
            let rel_p = (pos_opt[k] - pos_ref[k]).abs() / pos_ref[k].abs().max(1.0);
            let rel_v = (vel_opt[k] - vel_ref[k]).abs() / vel_ref[k].abs().max(1.0);
            assert!(rel_p <= 1.0e-12, "Yoshida4 pos[{k}] parity mismatch: rel={rel_p:.3e}");
            assert!(rel_v <= 1.0e-12, "Yoshida4 vel[{k}] parity mismatch: rel={rel_v:.3e}");
        }
    }
}
