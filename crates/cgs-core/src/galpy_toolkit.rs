//! Dual-Engine galpy / gala Galactic Potential & Action-Angle Studio
//! (Bovy 2015, ApJS, 216, 29; Price-Whelan 2017, JOSS, 2, 388).
//!
//! Provides a self-contained, physically authentic native Rust galactic dynamics
//! engine paired with canonical `run_galpy_gala.py` script export, BibTeX citations,
//! and a safe, cached, bounded-timeout local Python (`galpy` / `gala`) bridge probe:
//!
//! - **Composite Galactic Potential (`MWPotential2014` + triaxial/barred option)**:
//!   Hernquist bulge + Miyamoto-Nagai disk + NFW dark matter halo (with optional
//!   triaxial axis ratios `q_y, q_z`) + optional rotating Long & Murali (1992) bar.
//! - **3D Orbit Integration**:
//!   Symplectic Leapfrog (Kick-Drift-Kick) and 4th-order Runge-Kutta (RK4)
//!   integrators in Galactic coordinates `(kpc, km/s, Gyr)` with energy `E` and
//!   Jacobi integral `E_J = E - Omega_b L_z` conservation diagnostics.
//! - **Staeckel-Fudge Action-Angle Estimation** (Binney 2012):
//!   Computes radial, azimuthal, and vertical actions `(J_R, L_z, J_z)` in
//!   `kpc km/s` via prolate spheroidal separation and Gauss-Legendre quadrature,
//!   along with orbital pericenter, apocenter, eccentricity, `z_max`, and frequencies.
//! - **Mock Tidal Stream Spray** (Fardal et al. 2015):
//!   Releases leading and trailing tracer particles from instantaneous Lagrange
//!   points along the progenitor orbit and integrates them in the full 3D potential.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Gravitational constant in `kpc (km/s)^2 / M_sun`.
pub const G_GALACTIC: f64 = 4.300_917_270_6e-6;

/// Conversion factor: `1 (km/s) * Gyr = 1.0227121650537077 kpc`.
pub const KMS_GYR_TO_KPC: f64 = 1.022_712_165_053_707_7;

/// Softening length in kpc to prevent 1/r singularities at the Galactic center.
const R_SOFT_KPC: f64 = 1.0e-4;

const MAX_ORBIT_STEPS: usize = 4_000;
const MIN_ORBIT_STEPS: usize = 50;
const MAX_STREAM_PARTICLES: usize = 240;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

type BridgeCacheKey = Vec<(String, bool)>;
static BRIDGE_CACHE: OnceLock<Mutex<HashMap<BridgeCacheKey, (Instant, GalpyBridgeStatus)>>> =
    OnceLock::new();

/// Numerical integrator choice.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IntegratorKind {
    #[default]
    Leapfrog,
    Rk4,
}

/// Galactic potential configuration (defaults to Bovy 2015 `MWPotential2014`).
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PotentialConfig {
    /// Hernquist bulge mass in `10^10 M_sun` (default `0.5`, i.e., `5e9 M_sun`).
    pub bulge_mass_1e10: f64,
    /// Hernquist bulge scale radius in `kpc` (default `0.6`).
    pub bulge_a_kpc: f64,
    /// Miyamoto-Nagai disk mass in `10^10 M_sun` (default `6.8`).
    pub disk_mass_1e10: f64,
    /// Miyamoto-Nagai disk scale length `a` in `kpc` (default `3.0`).
    pub disk_a_kpc: f64,
    /// Miyamoto-Nagai disk scale height `b` in `kpc` (default `0.28`).
    pub disk_b_kpc: f64,
    /// NFW halo characteristic mass `M_h = 4 pi rho_0 r_s^3` in `10^10 M_sun` (default `44.14`).
    pub halo_mass_1e10: f64,
    /// NFW halo scale radius `r_s` in `kpc` (default `16.0`).
    pub halo_rs_kpc: f64,
    /// NFW halo y-axis ratio `q_y` (1.0 = axisymmetric; range `[0.5, 1.5]`).
    pub halo_qy: f64,
    /// NFW halo z-axis flattening `q_z` (1.0 = spherical; range `[0.5, 1.5]`).
    pub halo_qz: f64,
    /// Enable rotating Long & Murali (1992) Galactic bar.
    pub include_bar: bool,
    /// Bar mass in `10^10 M_sun` (default `1.0`).
    pub bar_mass_1e10: f64,
    /// Bar half-length `a_bar` in `kpc` (default `3.5`).
    pub bar_a_kpc: f64,
    /// Bar intermediate width `b_bar` in `kpc` (default `1.0`).
    pub bar_b_kpc: f64,
    /// Bar vertical thickness `c_bar` in `kpc` (default `0.4`).
    pub bar_c_kpc: f64,
    /// Bar pattern speed `Omega_b` in `km/s/kpc` (default `40.0`).
    pub bar_pattern_speed_kms_kpc: f64,
    /// Initial bar position angle in degrees (default `25.0`).
    pub bar_angle_deg: f64,
}

impl Default for PotentialConfig {
    fn default() -> Self {
        Self {
            bulge_mass_1e10: 0.5,
            bulge_a_kpc: 0.6,
            disk_mass_1e10: 6.8,
            disk_a_kpc: 3.0,
            disk_b_kpc: 0.28,
            halo_mass_1e10: 44.14,
            halo_rs_kpc: 16.0,
            halo_qy: 1.0,
            halo_qz: 1.0,
            include_bar: false,
            bar_mass_1e10: 1.0,
            bar_a_kpc: 3.5,
            bar_b_kpc: 1.0,
            bar_c_kpc: 0.4,
            bar_pattern_speed_kms_kpc: 40.0,
            bar_angle_deg: 25.0,
        }
    }
}

/// Initial 6D phase-space state in Galactocentric Cartesian coordinates.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct InitialPhaseSpace {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
}

impl Default for InitialPhaseSpace {
    fn default() -> Self {
        Self {
            x_kpc: 8.122,
            y_kpc: 0.0,
            z_kpc: 0.025,
            vx_kms: 11.1,
            vy_kms: 232.24,
            vz_kms: 7.25,
        }
    }
}

/// Mock tidal stream (Fardal et al. 2015) configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct StreamSprayConfig {
    pub enabled: bool,
    /// Progenitor cluster/dwarf mass in `M_sun` (e.g., `2e4` for GD-1).
    pub progenitor_mass_msun: f64,
    /// Number of stream tracer particles (even count, `<= 240`).
    pub n_particles: usize,
    /// Deterministic PRNG seed for reproducible mock streams.
    pub seed: u64,
}

impl Default for StreamSprayConfig {
    fn default() -> Self {
        Self {
            enabled: true,
            progenitor_mass_msun: 2.0e4,
            n_particles: 120,
            seed: 42,
        }
    }
}

/// Input request for `POST /api/toolkits/galpy-gala/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GalpyToolkitRequest {
    pub preset_id: String,
    pub potential: PotentialConfig,
    pub initial: InitialPhaseSpace,
    pub integrator: IntegratorKind,
    /// Total integration duration in `Gyr` (clamped to `[0.05, 10.0]`).
    pub t_total_gyr: f64,
    /// Number of integration steps (clamped to `[50, 4000]`).
    pub n_steps: usize,
    pub stream: StreamSprayConfig,
}

impl Default for GalpyToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "solar_circle".to_string(),
            potential: PotentialConfig::default(),
            initial: InitialPhaseSpace::default(),
            integrator: IntegratorKind::Leapfrog,
            t_total_gyr: 1.5,
            n_steps: 1200,
            stream: StreamSprayConfig {
                enabled: false,
                ..StreamSprayConfig::default()
            },
        }
    }
}

/// Single sampled point along the integrated 3D orbit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct OrbitPoint {
    pub t_gyr: f64,
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub energy_kms2: f64,
    pub jacobi_kms2: f64,
    pub lz_kpc_kms: f64,
}

/// Rotation curve sample at cylindrical radius `R`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RotationCurvePoint {
    pub r_kpc: f64,
    pub v_total_kms: f64,
    pub v_bulge_kms: f64,
    pub v_disk_kms: f64,
    pub v_halo_kms: f64,
    pub v_bar_kms: f64,
}

/// Staeckel-fudge action-angle and orbital geometry diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ActionAngleSummary {
    pub j_r_kpc_kms: f64,
    pub l_z_kpc_kms: f64,
    pub j_z_kpc_kms: f64,
    pub staeckel_delta_kpc: f64,
    pub omega_r_gyr_inv: f64,
    pub omega_phi_gyr_inv: f64,
    pub omega_z_gyr_inv: f64,
    pub r_peri_kpc: f64,
    pub r_apo_kpc: f64,
    pub eccentricity: f64,
    pub z_max_kpc: f64,
    pub r_guiding_kpc: f64,
    pub energy_initial_kms2: f64,
    pub jacobi_initial_kms2: f64,
    pub max_rel_energy_drift: f64,
    pub max_rel_jacobi_drift: f64,
    pub is_bound: bool,
    pub axisymmetric_exact: bool,
}

/// Single tracer particle in the mock Fardal+15 tidal stream.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct StreamParticle {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub z_kpc: f64,
    pub r_cyl_kpc: f64,
    pub vx_kms: f64,
    pub vy_kms: f64,
    pub vz_kms: f64,
    pub energy_kms2: f64,
    pub lz_kpc_kms: f64,
    pub release_t_gyr: f64,
    pub arm: String,
}

/// Named astronomy preset for the GUI selector.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalpyPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: GalpyToolkitRequest,
}

/// Local Python bridge status (`galpy` / `gala` / `astropy`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalpyBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub python_version: Option<String>,
    pub galpy_available: bool,
    pub galpy_version: Option<String>,
    pub gala_available: bool,
    pub gala_version: Option<String>,
    pub astropy_available: bool,
    pub astropy_version: Option<String>,
    pub external_bridge_ready: bool,
    pub install_command: String,
}

/// Complete output payload returned by `POST /api/toolkits/galpy-gala/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GalpyToolkitResult {
    pub preset_id: String,
    pub integrator: IntegratorKind,
    pub t_total_gyr: f64,
    pub n_steps: usize,
    pub v_circ_solar_kms: f64,
    pub escape_vel_solar_kms: f64,
    pub actions: ActionAngleSummary,
    pub orbit: Vec<OrbitPoint>,
    pub rotation_curve: Vec<RotationCurvePoint>,
    pub stream_particles: Vec<StreamParticle>,
    pub run_galpy_gala_py: String,
    pub bibtex: String,
    pub presets: Vec<GalpyPreset>,
    pub elapsed_ms: f64,
}

/// The problem `run_galpy_toolkit` solved, for the package to solve again (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(req: &GalpyToolkitRequest, res: &GalpyToolkitResult) -> serde_json::Value {
    let mut v = serde_json::json!(req);
    v["r_grid_kpc"] = serde_json::json!(res.rotation_curve.iter().map(|p| p.r_kpc).collect::<Vec<_>>());
    v["r_sun_kpc"] = serde_json::json!(8.0);
    v
}

/// Return whether `preset_id` is a safe bounded ASCII identifier `[A-Za-z0-9_-]`.
fn is_valid_preset_id(id: &str) -> bool {
    !id.is_empty()
        && id.len() <= MAX_PRESET_ID_LEN
        && id
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

/// Validate request inputs and reject NaN/Inf or out-of-range physical parameters.
pub fn validate_request(req: &GalpyToolkitRequest) -> Result<(), String> {
    if !is_valid_preset_id(&req.preset_id) {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} ASCII characters matching [A-Za-z0-9_-]"
        ));
    }

    let p = &req.potential;
    let init = &req.initial;

    let finite_checks: [(&str, f64); 21] = [
        ("bulge_mass_1e10", p.bulge_mass_1e10),
        ("bulge_a_kpc", p.bulge_a_kpc),
        ("disk_mass_1e10", p.disk_mass_1e10),
        ("disk_a_kpc", p.disk_a_kpc),
        ("disk_b_kpc", p.disk_b_kpc),
        ("halo_mass_1e10", p.halo_mass_1e10),
        ("halo_rs_kpc", p.halo_rs_kpc),
        ("halo_qy", p.halo_qy),
        ("halo_qz", p.halo_qz),
        ("bar_mass_1e10", p.bar_mass_1e10),
        ("bar_a_kpc", p.bar_a_kpc),
        ("bar_b_kpc", p.bar_b_kpc),
        ("bar_c_kpc", p.bar_c_kpc),
        ("bar_pattern_speed_kms_kpc", p.bar_pattern_speed_kms_kpc),
        ("bar_angle_deg", p.bar_angle_deg),
        ("x_kpc", init.x_kpc),
        ("y_kpc", init.y_kpc),
        ("z_kpc", init.z_kpc),
        ("vx_kms", init.vx_kms),
        ("vy_kms", init.vy_kms),
        ("vz_kms", init.vz_kms),
    ];

    for (name, val) in finite_checks {
        if !val.is_finite() {
            return Err(format!("Parameter '{name}' must be finite"));
        }
    }
    if !req.t_total_gyr.is_finite() || req.t_total_gyr < 0.05 || req.t_total_gyr > 10.0 {
        return Err("t_total_gyr must be finite and within [0.05, 10.0] Gyr".to_string());
    }
    if req.n_steps < MIN_ORBIT_STEPS || req.n_steps > MAX_ORBIT_STEPS {
        return Err(format!(
            "n_steps must be within [{MIN_ORBIT_STEPS}, {MAX_ORBIT_STEPS}]"
        ));
    }
    if p.bulge_mass_1e10 < 0.0 || p.bulge_mass_1e10 > 50.0 {
        return Err("bulge_mass_1e10 must be within [0.0, 50.0]".to_string());
    }
    if p.bulge_a_kpc <= 0.01 || p.bulge_a_kpc > 20.0 {
        return Err("bulge_a_kpc must be within (0.01, 20.0] kpc".to_string());
    }
    if p.disk_mass_1e10 < 0.0 || p.disk_mass_1e10 > 100.0 {
        return Err("disk_mass_1e10 must be within [0.0, 100.0]".to_string());
    }
    if p.disk_a_kpc <= 0.05 || p.disk_a_kpc > 30.0 {
        return Err("disk_a_kpc must be within (0.05, 30.0] kpc".to_string());
    }
    if p.disk_b_kpc <= 0.01 || p.disk_b_kpc > 10.0 {
        return Err("disk_b_kpc must be within (0.01, 10.0] kpc".to_string());
    }
    if p.halo_mass_1e10 < 0.0 || p.halo_mass_1e10 > 500.0 {
        return Err("halo_mass_1e10 must be within [0.0, 500.0]".to_string());
    }
    if p.halo_rs_kpc <= 0.5 || p.halo_rs_kpc > 100.0 {
        return Err("halo_rs_kpc must be within (0.5, 100.0] kpc".to_string());
    }
    if !(0.5..=1.5).contains(&p.halo_qy) || !(0.5..=1.5).contains(&p.halo_qz) {
        return Err("halo_qy and halo_qz must be within [0.5, 1.5]".to_string());
    }
    if p.include_bar {
        if !(0.0..=20.0).contains(&p.bar_mass_1e10) {
            return Err("bar_mass_1e10 must be within [0.0, 20.0]".to_string());
        }
        if !(0.2..=15.0).contains(&p.bar_a_kpc)
            || !(0.1..=10.0).contains(&p.bar_b_kpc)
            || !(0.05..=5.0).contains(&p.bar_c_kpc)
        {
            return Err("bar scale lengths must be positive and within physical bounds".to_string());
        }
        if !(-150.0..=150.0).contains(&p.bar_pattern_speed_kms_kpc) {
            return Err("bar_pattern_speed_kms_kpc must be within [-150, 150]".to_string());
        }
    }

    let r0 = (init.x_kpc * init.x_kpc + init.y_kpc * init.y_kpc + init.z_kpc * init.z_kpc).sqrt();
    if !(0.05..=300.0).contains(&r0) {
        return Err("Initial Galactocentric radius must be within [0.05, 300.0] kpc".to_string());
    }
    let v0 =
        (init.vx_kms * init.vx_kms + init.vy_kms * init.vy_kms + init.vz_kms * init.vz_kms).sqrt();
    if v0 > 2_000.0 {
        return Err("Initial speed must be <= 2000 km/s".to_string());
    }

    if !req.stream.progenitor_mass_msun.is_finite()
        || req.stream.progenitor_mass_msun < 1.0e2
        || req.stream.progenitor_mass_msun > 1.0e11
    {
        return Err(
            "stream.progenitor_mass_msun must be finite and within [1e2, 1e11] M_sun".to_string(),
        );
    }
    if req.stream.n_particles > MAX_STREAM_PARTICLES {
        return Err(format!(
            "stream.n_particles must be <= {MAX_STREAM_PARTICLES}"
        ));
    }
    if req.stream.enabled && (req.stream.n_particles < 2 || !req.stream.n_particles.is_multiple_of(2))
    {
        return Err(
            "stream.n_particles must be an even integer >= 2 when stream generation is enabled"
                .to_string(),
        );
    }

    Ok(())
}

/// Precomputed constants derived from `PotentialConfig` for fast potential and
/// acceleration evaluation without repeated unit conversions, divisions, or clones.
#[derive(Clone, Copy)]
struct PreparedPotential {
    gm_bulge: f64,
    bulge_a: f64,
    gm_disk: f64,
    disk_a: f64,
    disk_b2: f64,
    gm_halo: f64,
    inv_halo_rs: f64,
    inv_halo_rs3: f64,
    inv_qy: f64,
    inv_qz: f64,
    inv_qy2: f64,
    inv_qz2: f64,
    has_bar: bool,
    bar_a: f64,
    bar_b: f64,
    bar_c2: f64,
    bar_angle_rad: f64,
    bar_omega_kpc_per_gyr: f64,
    bar_pre: f64,
}

impl PreparedPotential {
    #[inline]
    fn new(cfg: &PotentialConfig) -> Self {
        let gm_bulge = G_GALACTIC * cfg.bulge_mass_1e10 * 1.0e10;
        let gm_disk = G_GALACTIC * cfg.disk_mass_1e10 * 1.0e10;
        let gm_halo = G_GALACTIC * cfg.halo_mass_1e10 * 1.0e10;
        let inv_halo_rs = 1.0 / cfg.halo_rs_kpc;
        let inv_qy = 1.0 / cfg.halo_qy;
        let inv_qz = 1.0 / cfg.halo_qz;
        let has_bar = cfg.include_bar && cfg.bar_mass_1e10 > 0.0;
        let gm_bar = G_GALACTIC * cfg.bar_mass_1e10 * 1.0e10;
        Self {
            gm_bulge,
            bulge_a: cfg.bulge_a_kpc,
            gm_disk,
            disk_a: cfg.disk_a_kpc,
            disk_b2: cfg.disk_b_kpc * cfg.disk_b_kpc,
            gm_halo,
            inv_halo_rs,
            inv_halo_rs3: inv_halo_rs * inv_halo_rs * inv_halo_rs,
            inv_qy,
            inv_qz,
            inv_qy2: inv_qy * inv_qy,
            inv_qz2: inv_qz * inv_qz,
            has_bar,
            bar_a: cfg.bar_a_kpc,
            bar_b: cfg.bar_b_kpc,
            bar_c2: cfg.bar_c_kpc * cfg.bar_c_kpc,
            bar_angle_rad: cfg.bar_angle_deg.to_radians(),
            bar_omega_kpc_per_gyr: cfg.bar_pattern_speed_kms_kpc * KMS_GYR_TO_KPC,
            bar_pre: if has_bar {
                gm_bar / (2.0 * cfg.bar_a_kpc)
            } else {
                0.0
            },
        }
    }

    #[inline]
    fn potential(&self, x: f64, y: f64, z: f64, t_gyr: f64) -> f64 {
        let mut phi = 0.0;
        let r_soft2 = R_SOFT_KPC * R_SOFT_KPC;

        // 1. Hernquist bulge
        if self.gm_bulge > 0.0 {
            let r = (x * x + y * y + z * z + r_soft2).sqrt();
            phi += -self.gm_bulge / (r + self.bulge_a);
        }

        // 2. Miyamoto-Nagai disk
        if self.gm_disk > 0.0 {
            let r_cyl2 = x * x + y * y;
            let zb = (z * z + self.disk_b2).sqrt();
            let a_zb = self.disk_a + zb;
            let denom = (r_cyl2 + a_zb * a_zb).sqrt();
            phi += -self.gm_disk / denom;
        }

        // 3. NFW dark matter halo (with optional triaxiality q_y, q_z)
        if self.gm_halo > 0.0 {
            let yq = y * self.inv_qy;
            let zq = z * self.inv_qz;
            let m = (x * x + yq * yq + zq * zq + r_soft2).sqrt();
            let u = m * self.inv_halo_rs;
            let phi_h = if u < 1.0e-5 {
                -self.gm_halo * self.inv_halo_rs * (1.0 - 0.5 * u + u * u / 3.0 - 0.25 * u * u * u)
            } else {
                -self.gm_halo / m * u.ln_1p()
            };
            phi += phi_h;
        }

        // 4. Optional rotating Long & Murali (1992) bar
        if self.has_bar {
            let theta = self.bar_angle_rad + self.bar_omega_kpc_per_gyr * t_gyr;
            let (st, ct) = theta.sin_cos();
            let xp = x * ct + y * st;
            let yp = -x * st + y * ct;

            let zc = (z * z + self.bar_c2).sqrt();
            let b_zc = self.bar_b + zc;
            let s_perp = (yp * yp + b_zc * b_zc).sqrt();
            let inv_s_perp = 1.0 / s_perp;
            let u_minus = xp - self.bar_a;
            let u_plus = xp + self.bar_a;

            phi += self.bar_pre * ((u_minus * inv_s_perp).asinh() - (u_plus * inv_s_perp).asinh());
        }

        phi
    }

    /// Evaluate axisymmetric potential (bar disabled, `y = 0`) without cloning `PotentialConfig`.
    #[inline]
    fn axisymmetric_rz(&self, r_cyl: f64, z: f64) -> f64 {
        let mut phi = 0.0;
        let r_soft2 = R_SOFT_KPC * R_SOFT_KPC;
        let r_cyl2 = r_cyl * r_cyl;
        let z2 = z * z;

        if self.gm_bulge > 0.0 {
            let r = (r_cyl2 + z2 + r_soft2).sqrt();
            phi += -self.gm_bulge / (r + self.bulge_a);
        }

        if self.gm_disk > 0.0 {
            let zb = (z2 + self.disk_b2).sqrt();
            let a_zb = self.disk_a + zb;
            let denom = (r_cyl2 + a_zb * a_zb).sqrt();
            phi += -self.gm_disk / denom;
        }

        if self.gm_halo > 0.0 {
            let zq = z * self.inv_qz;
            let m = (r_cyl2 + zq * zq + r_soft2).sqrt();
            let u = m * self.inv_halo_rs;
            let phi_h = if u < 1.0e-5 {
                -self.gm_halo * self.inv_halo_rs * (1.0 - 0.5 * u + u * u / 3.0 - 0.25 * u * u * u)
            } else {
                -self.gm_halo / m * u.ln_1p()
            };
            phi += phi_h;
        }

        phi
    }

    #[inline]
    fn acceleration(&self, x: f64, y: f64, z: f64, t_gyr: f64) -> [f64; 3] {
        let mut ax = 0.0;
        let mut ay = 0.0;
        let mut az = 0.0;
        let r_soft2 = R_SOFT_KPC * R_SOFT_KPC;
        let r_cyl2 = x * x + y * y;
        let z2 = z * z;

        // 1. Hernquist bulge: dPhi/dr = G M_b / (r + a)^2
        if self.gm_bulge > 0.0 {
            let r = (r_cyl2 + z2 + r_soft2).sqrt();
            let ra = r + self.bulge_a;
            let fac = -self.gm_bulge / (r * ra * ra);
            ax += fac * x;
            ay += fac * y;
            az += fac * z;
        }

        // 2. Miyamoto-Nagai disk
        if self.gm_disk > 0.0 {
            let zb = (z2 + self.disk_b2).sqrt();
            let a_zb = self.disk_a + zb;
            let denom2 = r_cyl2 + a_zb * a_zb;
            let denom3 = denom2 * denom2.sqrt();
            let fac = -self.gm_disk / denom3;
            ax += fac * x;
            ay += fac * y;
            az += fac * z * (a_zb / zb);
        }

        // 3. NFW dark matter halo (triaxial)
        if self.gm_halo > 0.0 {
            let m2 = x * x + y * y * self.inv_qy2 + z2 * self.inv_qz2 + r_soft2;
            let m = m2.sqrt();
            let u = m * self.inv_halo_rs;
            // Exact Taylor expansion for u < 1e-4 (u >= R_SOFT_KPC / halo_rs_kpc > 0):
            // (ln(1+u) - u/(1+u)) / u^3 = (1/2 - 2u/3 + 3u^2/4 - 4u^3/5) / u
            let coeff = if u < 1.0e-4 {
                -self.gm_halo
                    * self.inv_halo_rs3
                    * ((0.5 - (2.0 / 3.0) * u + 0.75 * u * u - 0.8 * u * u * u) / u)
            } else {
                -self.gm_halo * (u.ln_1p() - u / (1.0 + u)) / (m * m2)
            };
            ax += coeff * x;
            ay += coeff * y * self.inv_qy2;
            az += coeff * z * self.inv_qz2;
        }

        // 4. Optional rotating Long & Murali (1992) bar
        if self.has_bar {
            let theta = self.bar_angle_rad + self.bar_omega_kpc_per_gyr * t_gyr;
            let (st, ct) = theta.sin_cos();
            let xp = x * ct + y * st;
            let yp = -x * st + y * ct;

            let zc = (z2 + self.bar_c2).sqrt();
            let b_zc = self.bar_b + zc;
            let s_perp2 = yp * yp + b_zc * b_zc;
            let u_minus = xp - self.bar_a;
            let u_plus = xp + self.bar_a;
            let t_minus = (u_minus * u_minus + s_perp2).sqrt();
            let t_plus = (u_plus * u_plus + s_perp2).sqrt();

            let inv_t_minus = 1.0 / t_minus;
            let inv_t_plus = 1.0 / t_plus;
            let dphi_dxp = self.bar_pre * (inv_t_minus - inv_t_plus);
            let perp_term = self.bar_pre * (u_plus * inv_t_plus - u_minus * inv_t_minus) / s_perp2;
            let dphi_dyp = perp_term * yp;
            let dphi_dz = perp_term * z * (b_zc / zc);

            // Rotate gradient back to inertial frame:
            // dPhi/dx = dPhi/dx' * cos(theta) - dPhi/dy' * sin(theta)
            // dPhi/dy = dPhi/dx' * sin(theta) + dPhi/dy' * cos(theta)
            ax += -(dphi_dxp * ct - dphi_dyp * st);
            ay += -(dphi_dxp * st + dphi_dyp * ct);
            az += -dphi_dz;
        }

        [ax, ay, az]
    }
}

/// Evaluate total gravitational potential `Phi(x, y, z, t)` in `(km/s)^2`.
pub fn potential_value(cfg: &PotentialConfig, x: f64, y: f64, z: f64, t_gyr: f64) -> f64 {
    PreparedPotential::new(cfg).potential(x, y, z, t_gyr)
}

/// Evaluate gravitational acceleration `a = -grad Phi` in `(km/s)^2 / kpc`.
pub fn acceleration(cfg: &PotentialConfig, x: f64, y: f64, z: f64, t_gyr: f64) -> [f64; 3] {
    PreparedPotential::new(cfg).acceleration(x, y, z, t_gyr)
}

/// Evaluate axisymmetric potential (with bar disabled and halo sphericalized to `q_y = 1`)
/// for Staeckel-fudge action-angle estimation.
#[allow(dead_code)]
fn axisymmetric_potential_rz(cfg: &PotentialConfig, r_cyl: f64, z: f64) -> f64 {
    PreparedPotential::new(cfg).axisymmetric_rz(r_cyl, z)
}

/// Component-wise circular velocity `v_c(R) = sqrt(R * max(0, -a_R(R, 0)))` in `km/s`.
pub fn compute_rotation_curve(cfg: &PotentialConfig) -> Vec<RotationCurvePoint> {
    let n = 60;
    let r_min = 0.25_f64;
    let r_max = 35.0_f64;
    let inv_nm1 = 1.0 / (n - 1) as f64;
    let r_span = r_max - r_min;
    let mut out = Vec::with_capacity(n);

    // Hoist component constants and optional bar-only PreparedPotential out of the radial loop.
    let gm_b = G_GALACTIC * cfg.bulge_mass_1e10 * 1.0e10;
    let gm_d = G_GALACTIC * cfg.disk_mass_1e10 * 1.0e10;
    let ab = cfg.disk_a_kpc + cfg.disk_b_kpc;
    let ab2 = ab * ab;
    let gm_h = G_GALACTIC * cfg.halo_mass_1e10 * 1.0e10;
    let inv_halo_rs = 1.0 / cfg.halo_rs_kpc;
    let bar_pot = if cfg.include_bar && cfg.bar_mass_1e10 > 0.0 {
        let mut bar_only = PotentialConfig {
            bulge_mass_1e10: 0.0,
            disk_mass_1e10: 0.0,
            halo_mass_1e10: 0.0,
            ..cfg.clone()
        };
        bar_only.bar_angle_deg = 0.0;
        Some(PreparedPotential::new(&bar_only))
    } else {
        None
    };

    for i in 0..n {
        let frac = i as f64 * inv_nm1;
        let r = r_min + frac * r_span;
        let r2 = r * r;

        // Bulge
        let v2_b = if gm_b > 0.0 {
            let ra = r + cfg.bulge_a_kpc;
            gm_b * r / (ra * ra)
        } else {
            0.0
        };

        // Disk
        let v2_d = if gm_d > 0.0 {
            let d2 = r2 + ab2;
            gm_d * r2 / (d2 * d2.sqrt())
        } else {
            0.0
        };

        // Halo (azimuthally averaged along x-axis)
        let v2_h = if gm_h > 0.0 {
            let u = r * inv_halo_rs;
            gm_h * crate::profiles::nfw_mass_fn(u) / r
        } else {
            0.0
        };

        // Bar (azimuthal average of x and y radial force)
        let v2_bar = if let Some(ref bpot) = bar_pot {
            let ax_x = -bpot.acceleration(r, 0.0, 0.0, 0.0)[0];
            let ay_y = -bpot.acceleration(0.0, r, 0.0, 0.0)[1];
            (0.5 * (ax_x + ay_y) * r).max(0.0)
        } else {
            0.0
        };

        let v2_tot = (v2_b + v2_d + v2_h + v2_bar).max(0.0);
        out.push(RotationCurvePoint {
            r_kpc: r,
            v_total_kms: v2_tot.sqrt(),
            v_bulge_kms: v2_b.max(0.0).sqrt(),
            v_disk_kms: v2_d.max(0.0).sqrt(),
            v_halo_kms: v2_h.max(0.0).sqrt(),
            v_bar_kms: v2_bar.sqrt(),
        });
    }
    out
}

/// Integrate a single 6D state forward by `dt_gyr` using symplectic Leapfrog (KDK)
/// with First-Same-As-Last (FSAL) acceleration reuse: `acc` holds the acceleration
/// at `(pos, t_cur)` on entry and is updated to `(pos_new, t_next_gyr)` on exit.
#[inline]
fn step_leapfrog_fsal(
    pot: &PreparedPotential,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    acc: &mut [f64; 3],
    t_next_gyr: f64,
    dt_gyr: f64,
) {
    let half_dt = 0.5 * dt_gyr * KMS_GYR_TO_KPC;
    let full_dt = dt_gyr * KMS_GYR_TO_KPC;

    vel[0] += half_dt * acc[0];
    vel[1] += half_dt * acc[1];
    vel[2] += half_dt * acc[2];

    pos[0] += full_dt * vel[0];
    pos[1] += full_dt * vel[1];
    pos[2] += full_dt * vel[2];

    *acc = pot.acceleration(pos[0], pos[1], pos[2], t_next_gyr);
    vel[0] += half_dt * acc[0];
    vel[1] += half_dt * acc[1];
    vel[2] += half_dt * acc[2];
}

/// Integrate a single 6D state forward by `dt_gyr` using 4th-order Runge-Kutta (RK4).
#[inline]
fn step_rk4(
    pot: &PreparedPotential,
    pos: &mut [f64; 3],
    vel: &mut [f64; 3],
    t_gyr: f64,
    dt_gyr: f64,
) {
    let h = dt_gyr * KMS_GYR_TO_KPC;
    let half_h = 0.5 * h;
    let h_over_6 = h * (1.0 / 6.0);
    let half_t = t_gyr + 0.5 * dt_gyr;
    let end_t = t_gyr + dt_gyr;

    let k1x = *vel;
    let k1v = pot.acceleration(pos[0], pos[1], pos[2], t_gyr);

    let p2 = [
        pos[0] + half_h * k1x[0],
        pos[1] + half_h * k1x[1],
        pos[2] + half_h * k1x[2],
    ];
    let k2x = [
        vel[0] + half_h * k1v[0],
        vel[1] + half_h * k1v[1],
        vel[2] + half_h * k1v[2],
    ];
    let k2v = pot.acceleration(p2[0], p2[1], p2[2], half_t);

    let p3 = [
        pos[0] + half_h * k2x[0],
        pos[1] + half_h * k2x[1],
        pos[2] + half_h * k2x[2],
    ];
    let k3x = [
        vel[0] + half_h * k2v[0],
        vel[1] + half_h * k2v[1],
        vel[2] + half_h * k2v[2],
    ];
    let k3v = pot.acceleration(p3[0], p3[1], p3[2], half_t);

    let p4 = [
        pos[0] + h * k3x[0],
        pos[1] + h * k3x[1],
        pos[2] + h * k3x[2],
    ];
    let k4x = [
        vel[0] + h * k3v[0],
        vel[1] + h * k3v[1],
        vel[2] + h * k3v[2],
    ];
    let k4v = pot.acceleration(p4[0], p4[1], p4[2], end_t);

    for i in 0..3 {
        pos[i] += h_over_6 * (k1x[i] + 2.0 * k2x[i] + 2.0 * k3x[i] + k4x[i]);
        vel[i] += h_over_6 * (k1v[i] + 2.0 * k2v[i] + 2.0 * k3v[i] + k4v[i]);
    }
}

/// Integrate full 3D orbit, returning both downsampled trajectory for UI and full stats.
fn integrate_orbit(req: &GalpyToolkitRequest) -> (Vec<OrbitPoint>, f64, f64, f64, f64, f64, f64) {
    let pot = PreparedPotential::new(&req.potential);
    let mut pos = [req.initial.x_kpc, req.initial.y_kpc, req.initial.z_kpc];
    let mut vel = [req.initial.vx_kms, req.initial.vy_kms, req.initial.vz_kms];
    let dt = req.t_total_gyr / req.n_steps as f64;
    let omega_b = if req.potential.include_bar {
        req.potential.bar_pattern_speed_kms_kpc
    } else {
        0.0
    };

    let make_point = |t: f64, p: [f64; 3], v: [f64; 3]| -> OrbitPoint {
        let phi = pot.potential(p[0], p[1], p[2], t);
        let ke = 0.5 * (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        let energy = ke + phi;
        let lz = p[0] * v[1] - p[1] * v[0];
        let jacobi = energy - omega_b * lz;
        let r_cyl = p[0].hypot(p[1]);
        OrbitPoint {
            t_gyr: t,
            x_kpc: p[0],
            y_kpc: p[1],
            z_kpc: p[2],
            r_cyl_kpc: r_cyl,
            vx_kms: v[0],
            vy_kms: v[1],
            vz_kms: v[2],
            energy_kms2: energy,
            jacobi_kms2: jacobi,
            lz_kpc_kms: lz,
        }
    };

    let p0 = make_point(0.0, pos, vel);
    let e0 = p0.energy_kms2;
    let ej0 = p0.jacobi_kms2;
    let inv_e_scale = 1.0 / e0.abs().max(1.0);
    let inv_ej_scale = 1.0 / ej0.abs().max(1.0);

    let mut max_rel_e = 0.0_f64;
    let mut max_rel_ej = 0.0_f64;
    let r_init2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
    let mut r_peri2 = r_init2;
    let mut r_apo2 = r_init2;
    let mut z_max = pos[2].abs();

    // Downsample to at most 600 points for compact JSON payload while checking drift and extrema on every step
    let stride = (req.n_steps / 600).max(1);
    let mut pts = Vec::with_capacity((req.n_steps / stride) + 2);
    pts.push(p0);

    let mut acc = if matches!(req.integrator, IntegratorKind::Leapfrog) {
        pot.acceleration(pos[0], pos[1], pos[2], 0.0)
    } else {
        [0.0; 3]
    };

    for step in 1..=req.n_steps {
        let t_prev = (step - 1) as f64 * dt;
        let t_now = step as f64 * dt;
        match req.integrator {
            IntegratorKind::Leapfrog => {
                step_leapfrog_fsal(&pot, &mut pos, &mut vel, &mut acc, t_now, dt)
            }
            IntegratorKind::Rk4 => step_rk4(&pot, &mut pos, &mut vel, t_prev, dt),
        }

        let phi = pot.potential(pos[0], pos[1], pos[2], t_now);
        let ke = 0.5 * (vel[0] * vel[0] + vel[1] * vel[1] + vel[2] * vel[2]);
        let energy = ke + phi;
        let lz = pos[0] * vel[1] - pos[1] * vel[0];
        let jacobi = energy - omega_b * lz;

        let rel_e = ((energy - e0) * inv_e_scale).abs();
        let rel_ej = ((jacobi - ej0) * inv_ej_scale).abs();
        if rel_e > max_rel_e {
            max_rel_e = rel_e;
        }
        if rel_ej > max_rel_ej {
            max_rel_ej = rel_ej;
        }

        let r2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
        if r2 < r_peri2 {
            r_peri2 = r2;
        }
        if r2 > r_apo2 {
            r_apo2 = r2;
        }
        let abs_z = pos[2].abs();
        if abs_z > z_max {
            z_max = abs_z;
        }

        if step % stride == 0 || step == req.n_steps {
            pts.push(OrbitPoint {
                t_gyr: t_now,
                x_kpc: pos[0],
                y_kpc: pos[1],
                z_kpc: pos[2],
                r_cyl_kpc: pos[0].hypot(pos[1]),
                vx_kms: vel[0],
                vy_kms: vel[1],
                vz_kms: vel[2],
                energy_kms2: energy,
                jacobi_kms2: jacobi,
                lz_kpc_kms: lz,
            });
        }
    }

    (
        pts,
        r_peri2.sqrt(),
        r_apo2.sqrt(),
        z_max,
        max_rel_e,
        max_rel_ej,
        ej0,
    )
}

/// 16-point Gauss-Legendre nodes and weights on `[-1, 1]`.
const GL16_X: [f64; 16] = [
    -0.989_400_934_991_649_9,
    -0.944_575_023_073_232_6,
    -0.865_631_202_387_831_8,
    -0.755_404_408_355_003,
    -0.617_876_244_402_643_8,
    -0.458_016_777_657_227_4,
    -0.281_603_550_779_258_9,
    -0.095_012_509_837_637_4,
    0.095_012_509_837_637_4,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
];

const GL16_W: [f64; 16] = [
    0.027_152_459_411_754_1,
    0.062_253_523_938_647_9,
    0.095_158_511_682_492_8,
    0.124_628_971_255_533_9,
    0.149_595_988_816_576_7,
    0.169_156_519_395_002_5,
    0.182_603_415_044_923_6,
    0.189_450_610_455_068_5,
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_6,
    0.169_156_519_395_002_5,
    0.149_595_988_816_576_7,
    0.124_628_971_255_533_9,
    0.095_158_511_682_492_8,
    0.062_253_523_938_647_9,
    0.027_152_459_411_754_1,
];

/// Estimate Staeckel focal length `Delta` (kpc) using Sanders (2012) Eq. (9)
/// with a precomputed `PreparedPotential`.
fn estimate_staeckel_delta_prepared(pot: &PreparedPotential, r_cyl: f64, z: f64) -> f64 {
    let r = r_cyl.max(0.5);
    // At the orbit's own height: 0.05 kpc is the floor of the finite differences below.
    let z_eval = z.abs().clamp(0.05, 20.0);
    let dr = (0.01 * r).max(0.02);
    let dz = (0.01 * z_eval).max(0.02);
    let r_m = (r - dr).max(0.05);
    let z_m = (z_eval - dz).max(0.01);

    let phi0 = pot.axisymmetric_rz(r, z_eval);
    let phi_rp = pot.axisymmetric_rz(r + dr, z_eval);
    let phi_rm = pot.axisymmetric_rz(r_m, z_eval);
    let phi_zp = pot.axisymmetric_rz(r, z_eval + dz);
    let phi_zm = pot.axisymmetric_rz(r, z_m);

    let phi_r = (phi_rp - phi_rm) / (2.0 * dr);
    let phi_z = (phi_zp - phi_zm) / (2.0 * dz);
    let phi_rr = (phi_rp - 2.0 * phi0 + phi_rm) / (dr * dr);
    let phi_zz = (phi_zp - 2.0 * phi0 + phi_zm) / (dz * dz);

    let phi_pp = pot.axisymmetric_rz(r + dr, z_eval + dz);
    let phi_pm = pot.axisymmetric_rz(r + dr, z_m);
    let phi_mp = pot.axisymmetric_rz(r_m, z_eval + dz);
    let phi_mm = pot.axisymmetric_rz(r_m, z_m);
    let phi_rz = (phi_pp - phi_pm - phi_mp + phi_mm) / (4.0 * dr * dz);

    if phi_rz.abs() < 1.0e-6 {
        return 3.6; // Canonical MWPotential2014 focal length (0.45 * 8 kpc)
    }
    let delta2 = z_eval * z_eval - r * r
        + (3.0 * z_eval * phi_r - 3.0 * r * phi_z + r * z_eval * (phi_rr - phi_zz)) / phi_rz;
    if !delta2.is_finite() || delta2 <= 0.04 {
        3.6
    } else {
        delta2.sqrt().clamp(0.3, 18.0)
    }
}

/// Find guiding-center radius `R_g` where `R * v_c(R) = |L_z|` by bisection.
fn find_guiding_radius_prepared(pot: &PreparedPotential, abs_lz: f64) -> f64 {
    if abs_lz < 1.0 {
        return 0.1;
    }
    let mut lo = 0.05_f64;
    let mut hi = 120.0_f64;
    for _ in 0..60 {
        let mid = 0.5 * (lo + hi);
        let a = pot.acceleration(mid, 0.0, 0.0, 0.0);
        let vc = (-a[0] * mid).max(0.0).sqrt();
        let l_mid = mid * vc;
        if l_mid < abs_lz {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

#[allow(dead_code)]
fn find_guiding_radius(cfg: &PotentialConfig, abs_lz: f64) -> f64 {
    let pot = PreparedPotential::new(cfg);
    find_guiding_radius_prepared(&pot, abs_lz)
}

/// Compute Staeckel-fudge actions `(J_R, L_z, J_z)` in `kpc km/s` (Binney 2012).
pub fn compute_staeckel_actions(
    cfg: &PotentialConfig,
    init: &InitialPhaseSpace,
) -> (f64, f64, f64, f64) {
    let pot = PreparedPotential::new(cfg);
    compute_staeckel_actions_prepared(&pot, init)
}

fn compute_staeckel_actions_prepared(
    pot: &PreparedPotential,
    init: &InitialPhaseSpace,
) -> (f64, f64, f64, f64) {
    let r_raw = init.x_kpc.hypot(init.y_kpc);
    let r_cyl = r_raw.max(1.0e-4);
    let z = init.z_kpc;
    let (v_r, lz) = if r_raw <= 1.0e-6 {
        // Polar-axis start (x=0, y=0): align radial unit vector with transverse velocity
        // so (vx, vy) is preserved rather than silently zeroed.
        (init.vx_kms.hypot(init.vy_kms), 0.0)
    } else {
        (
            (init.x_kpc * init.vx_kms + init.y_kpc * init.vy_kms) / r_raw,
            init.x_kpc * init.vy_kms - init.y_kpc * init.vx_kms,
        )
    };
    let v_z = init.vz_kms;
    let v2 = init.vx_kms * init.vx_kms + init.vy_kms * init.vy_kms + init.vz_kms * init.vz_kms;

    let phi_axi = pot.axisymmetric_rz(r_cyl, z);
    let e_tot = 0.5 * v2 + phi_axi;
    if e_tot >= 0.0 {
        // Unbound orbit: actions undefined; return 0 for J_R, J_z
        return (0.0, lz, 0.0, 3.6);
    }

    let delta = estimate_staeckel_delta_prepared(pot, r_cyl, z);
    let d2 = delta * delta;
    let two_d2 = 2.0 * d2;
    let lz2_over_2d2 = (lz * lz) / two_d2;

    // Convert (R, z) to prolate spheroidal (u, v):
    // R = Delta sinh(u) sin(v), z = Delta cosh(u) cos(v)
    let r2_z2_d2 = r_cyl * r_cyl + z * z + d2;
    let disc = (r2_z2_d2 * r2_z2_d2 - 4.0 * d2 * z * z).max(0.0).sqrt();
    let cosh2_u = ((r2_z2_d2 + disc) / two_d2).max(1.0 + 1.0e-12);
    let sinh2_u = (cosh2_u - 1.0).max(1.0e-12);
    let cosh_u = cosh2_u.sqrt();
    let sinh_u = sinh2_u.sqrt();
    let u0 = sinh_u.asinh();

    // Cancellation-free identity: z = Delta cosh(u) cos(v) => cos^2(v) = z^2 / (Delta^2 cosh^2(u))
    let cos2_v = (z * z / (d2 * cosh2_u)).clamp(0.0, 1.0 - 1.0e-12);
    let sin2_v = (1.0 - cos2_v).max(1.0e-12);
    let sin_v = sin2_v.sqrt();
    let cos_v = if z >= 0.0 {
        cos2_v.sqrt()
    } else {
        -cos2_v.sqrt()
    };
    let v0 = cos_v.acos(); // in [0, pi]

    let p_u0 = delta * (v_r * cosh_u * sin_v + v_z * sinh_u * cos_v);
    let p_v0 = delta * (v_r * sinh_u * cos_v - v_z * cosh_u * sin_v);

    // Binney (2012, MNRAS 426, 1324, Eqs. 7-8) Staeckel fudge:
    let delta_sinh_u = delta * sinh_u;
    let delta_cosh_u = delta * cosh_u;
    let phi_u0_mid = pot.axisymmetric_rz(delta_sinh_u, 0.0);
    let phi_u0_offset = (sinh2_u + 1.0) * phi_u0_mid;
    let chi_v_sc = |sv: f64, cv: f64| -> f64 {
        let rv = delta_sinh_u * sv;
        let zv = delta_cosh_u * cv;
        (sinh2_u + sv * sv) * pot.axisymmetric_rz(rv.max(1.0e-5), zv) - phi_u0_offset
    };

    // Third integral I_3 from vertical momentum equation at (u0, v0):
    let i3 = e_tot * sin2_v - p_v0 * p_v0 / two_d2 - chi_v_sc(sin_v, cos_v) - lz2_over_2d2 / sin2_v;

    // Radial momentum squared:
    let raw_pu2 = |u: f64| -> f64 {
        let su = u.sinh();
        let su2 = su * su;
        if su2 < 1.0e-12 {
            return -1.0e12;
        }
        let u_eff = (su2 + 1.0) * pot.axisymmetric_rz(delta * su, 0.0);
        two_d2 * (e_tot * su2 + i3 - u_eff - lz2_over_2d2 / su2)
    };
    let pu_offset = p_u0 * p_u0 - raw_pu2(u0);
    let pu2 = |u: f64| -> f64 { raw_pu2(u) + pu_offset };

    // Bracket u_min and u_max around u0
    let j_r = if pu2(u0) >= -1.0e-6 {
        let mut u_lo = u0;
        let mut step = 0.05;
        while u_lo > 1.0e-4 && pu2(u_lo) > 0.0 {
            u_lo = (u_lo - step).max(1.0e-4);
            step *= 1.3;
        }
        let u_min = if pu2(u_lo) <= 0.0 && u_lo < u0 {
            let (mut a, mut b) = (u_lo, u0);
            for _ in 0..48 {
                let m = 0.5 * (a + b);
                if pu2(m) > 0.0 {
                    b = m;
                } else {
                    a = m;
                }
            }
            0.5 * (a + b)
        } else {
            u0
        };

        let mut u_hi = u0;
        step = 0.05;
        while u_hi < 6.0 && pu2(u_hi) > 0.0 {
            u_hi = (u_hi + step).min(6.0);
            step *= 1.3;
        }
        let u_max = if pu2(u_hi) <= 0.0 && u_hi > u0 {
            let (mut a, mut b) = (u0, u_hi);
            for _ in 0..48 {
                let m = 0.5 * (a + b);
                if pu2(m) > 0.0 {
                    a = m;
                } else {
                    b = m;
                }
            }
            0.5 * (a + b)
        } else {
            u0
        };

        if u_max > u_min + 1.0e-7 {
            let u_mid = 0.5 * (u_min + u_max);
            let u_half = 0.5 * (u_max - u_min);
            // Change of variable u = u_mid + u_half * sin(theta), theta in [-pi/2, pi/2]
            let mut sum = 0.0;
            for k in 0..16 {
                let (st, ct) = (0.5 * PI * GL16_X[k]).sin_cos();
                let u = u_mid + u_half * st;
                let integrand = pu2(u).max(0.0).sqrt() * ct;
                sum += GL16_W[k] * integrand;
            }
            (0.5 * u_half * sum).max(0.0)
        } else {
            0.0
        }
    } else {
        0.0
    };

    // Vertical action J_z = (2 / pi) * integral_{v_min}^{pi/2} p_v(v) dv
    let pv2 = |v: f64| -> f64 {
        let (sv, cv) = v.sin_cos();
        let sv2 = sv * sv;
        if sv2 < 1.0e-12 {
            return -1.0e12;
        }
        two_d2 * (e_tot * sv2 - i3 - chi_v_sc(sv, cv) - lz2_over_2d2 / sv2)
    };

    let v0_sym = if v0 > 0.5 * PI { PI - v0 } else { v0 };
    let j_z = if pv2(0.5 * PI) > 0.0 {
        let mut v_lo = v0_sym.min(0.5 * PI - 1.0e-5);
        let mut step = 0.03;
        while v_lo > 1.0e-4 && pv2(v_lo) > 0.0 {
            v_lo = (v_lo - step).max(1.0e-4);
            step *= 1.3;
        }
        let v_min = if pv2(v_lo) <= 0.0 {
            let (mut a, mut b) = (v_lo, v0_sym.max(v_lo + 1.0e-5).min(0.5 * PI));
            if pv2(b) <= 0.0 {
                b = 0.5 * PI;
            }
            for _ in 0..48 {
                let m = 0.5 * (a + b);
                if pv2(m) > 0.0 {
                    b = m;
                } else {
                    a = m;
                }
            }
            0.5 * (a + b)
        } else {
            1.0e-4
        };

        let v_max = 0.5 * PI;
        if v_max > v_min + 1.0e-7 {
            let v_mid = 0.5 * (v_min + v_max);
            let v_half = 0.5 * (v_max - v_min);
            let mut sum = 0.0;
            for k in 0..16 {
                let (st, ct) = (0.5 * PI * GL16_X[k]).sin_cos();
                let v = v_mid + v_half * st;
                let integrand = pv2(v).max(0.0).sqrt() * ct;
                sum += GL16_W[k] * integrand;
            }
            // Integral over [v_min, pi/2] is 0.5 * PI * v_half * sum; multiply by 2/pi -> v_half * sum
            (v_half * sum).max(0.0)
        } else {
            0.0
        }
    } else {
        0.0
    };

    (j_r, lz, j_z, delta)
}

/// Estimate orbital frequencies `(Omega_R, Omega_phi, Omega_z)` in `Gyr^-1` from
/// the integrated orbit using zero-crossing / turning-point counting (with epicyclic fallback).
fn estimate_frequencies_prepared(
    pot: &PreparedPotential,
    orbit: &[OrbitPoint],
    r_guiding: f64,
) -> (f64, f64, f64) {
    if orbit.len() < 10 {
        return (0.0, 0.0, 0.0);
    }

    // Azimuthal frequency from unwrapped angle (single atan2 per orbit point).
    let two_pi = 2.0 * PI;
    let mut total_dphi = 0.0;
    let mut prev_phi = orbit[0].y_kpc.atan2(orbit[0].x_kpc);
    for pt in &orbit[1..] {
        let phi = pt.y_kpc.atan2(pt.x_kpc);
        let mut dp = phi - prev_phi;
        if dp > PI {
            dp -= two_pi;
        } else if dp < -PI {
            dp += two_pi;
        }
        total_dphi += dp;
        prev_phi = phi;
    }
    let dt_tot = (orbit.last().unwrap().t_gyr - orbit[0].t_gyr).max(1.0e-6);
    let omega_phi = (total_dphi / dt_tot).abs();

    // Radial turning-point counting (zero heap allocation: track count + first/last timestamps).
    let mut r_peak_count = 0usize;
    let mut r_peak_first = 0.0_f64;
    let mut r_peak_last = 0.0_f64;
    // Spherical radius: the cylindrical one also peaks with the vertical oscillation of an inclined orbit.
    for w in orbit.windows(3) {
        let [r_prev, r_cur, r_next] = [&w[0], &w[1], &w[2]].map(|p| p.r_cyl_kpc.hypot(p.z_kpc));
        if r_cur > r_prev && r_cur >= r_next {
            let t = w[1].t_gyr;
            if r_peak_count == 0 {
                r_peak_first = t;
            }
            r_peak_last = t;
            r_peak_count += 1;
        }
    }
    let omega_r = if r_peak_count >= 2 {
        let span = r_peak_last - r_peak_first;
        if span > 1.0e-5 {
            two_pi * (r_peak_count - 1) as f64 / span
        } else {
            epicyclic_kappa_prepared(pot, r_guiding)
        }
    } else {
        epicyclic_kappa_prepared(pot, r_guiding)
    };

    // Vertical upward zero-crossings (zero heap allocation).
    let mut z_cross_count = 0usize;
    let mut z_cross_first = 0.0_f64;
    let mut z_cross_last = 0.0_f64;
    for w in orbit.windows(2) {
        if w[0].z_kpc <= 0.0 && w[1].z_kpc > 0.0 {
            let frac = -w[0].z_kpc / (w[1].z_kpc - w[0].z_kpc).max(1.0e-12);
            let t = w[0].t_gyr + frac * (w[1].t_gyr - w[0].t_gyr);
            if z_cross_count == 0 {
                z_cross_first = t;
            }
            z_cross_last = t;
            z_cross_count += 1;
        }
    }
    let omega_z = if z_cross_count >= 2 {
        let span = z_cross_last - z_cross_first;
        if span > 1.0e-5 {
            two_pi * (z_cross_count - 1) as f64 / span
        } else {
            vertical_nu_prepared(pot, r_guiding)
        }
    } else {
        vertical_nu_prepared(pot, r_guiding)
    };

    (omega_r, omega_phi, omega_z)
}

fn epicyclic_kappa_prepared(pot: &PreparedPotential, r: f64) -> f64 {
    let r0 = r.max(0.3);
    let dr = (0.01 * r0).max(0.02);
    let fr = -pot.acceleration(r0, 0.0, 0.0, 0.0)[0];
    let fr_p = -pot.acceleration(r0 + dr, 0.0, 0.0, 0.0)[0];
    let fr_m = -pot.acceleration((r0 - dr).max(0.05), 0.0, 0.0, 0.0)[0];
    let dfr_dr = (fr_p - fr_m) / (2.0 * dr);
    let kappa2 = (3.0 * fr / r0 + dfr_dr).max(0.0);
    kappa2.sqrt() * KMS_GYR_TO_KPC
}

fn vertical_nu_prepared(pot: &PreparedPotential, r: f64) -> f64 {
    let r0 = r.max(0.3);
    let dz = 0.02;
    let az_p = pot.acceleration(r0, 0.0, dz, 0.0)[2];
    let nu2 = (-az_p / dz).max(0.0);
    nu2.sqrt() * KMS_GYR_TO_KPC
}

/// Deterministic xorshift64* PRNG with Box-Muller Gaussian draw.
struct Rng64(u64);

impl Rng64 {
    fn new(seed: u64) -> Self {
        Self(if seed == 0 {
            0x9e37_79b9_7f4a_7c15
        } else {
            seed
        })
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.0;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.0 = x;
        x.wrapping_mul(0x2545_f491_4f6c_dd1d)
    }

    fn uniform01(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn normal(&mut self) -> f64 {
        let u1 = self.uniform01().max(1.0e-12);
        let u2 = self.uniform01();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Generate a mock tidal stream via Fardal et al. (2015) Lagrange-point particle spray.
fn generate_fardal_stream(req: &GalpyToolkitRequest) -> Vec<StreamParticle> {
    if !req.stream.enabled || req.stream.n_particles < 2 {
        return Vec::new();
    }

    let n_pairs = (req.stream.n_particles / 2).clamp(1, MAX_STREAM_PARTICLES / 2);
    let n_substeps_total = (req.n_steps / 2).clamp(80, 600);
    let dt = req.t_total_gyr / n_substeps_total as f64;
    let pot = PreparedPotential::new(&req.potential);

    // 1. Integrate progenitor along the full orbit and record snapshots
    let mut prog_pos = [req.initial.x_kpc, req.initial.y_kpc, req.initial.z_kpc];
    let mut prog_vel = [req.initial.vx_kms, req.initial.vy_kms, req.initial.vz_kms];
    let mut prog_acc = if matches!(req.integrator, IntegratorKind::Leapfrog) {
        pot.acceleration(prog_pos[0], prog_pos[1], prog_pos[2], 0.0)
    } else {
        [0.0; 3]
    };
    let mut prog_states = Vec::with_capacity(n_substeps_total + 1);
    prog_states.push((0.0_f64, prog_pos, prog_vel));
    for s in 1..=n_substeps_total {
        let t_prev = (s - 1) as f64 * dt;
        let t_now = s as f64 * dt;
        match req.integrator {
            IntegratorKind::Leapfrog => step_leapfrog_fsal(
                &pot,
                &mut prog_pos,
                &mut prog_vel,
                &mut prog_acc,
                t_now,
                dt,
            ),
            IntegratorKind::Rk4 => step_rk4(&pot, &mut prog_pos, &mut prog_vel, t_prev, dt),
        }
        prog_states.push((t_now, prog_pos, prog_vel));
    }

    struct StreamRelease {
        idx: usize,
        t_rel: f64,
        pos: [f64; 3],
        vel: [f64; 3],
        arm_label: &'static str,
    }

    let mut rng = Rng64::new(req.stream.seed);
    let mut releases: Vec<StreamRelease> = Vec::with_capacity(n_pairs * 2);

    // 2. Pre-sample leading & trailing release states serially with rng for exact determinism
    for k in 0..n_pairs {
        let idx = ((k as f64 / n_pairs as f64) * n_substeps_total as f64) as usize;
        let idx = idx.min(n_substeps_total.saturating_sub(1));
        let (t_rel, p, v) = prog_states[idx];

        let r_mag = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt().max(0.2);
        let r_hat = [p[0] / r_mag, p[1] / r_mag, p[2] / r_mag];

        // Instantaneous angular momentum vector L = r x v
        let l_vec = [
            p[1] * v[2] - p[2] * v[1],
            p[2] * v[0] - p[0] * v[2],
            p[0] * v[1] - p[1] * v[0],
        ];
        let l_mag = (l_vec[0] * l_vec[0] + l_vec[1] * l_vec[1] + l_vec[2] * l_vec[2])
            .sqrt()
            .max(1.0e-3);
        let z_hat = [l_vec[0] / l_mag, l_vec[1] / l_mag, l_vec[2] / l_mag];
        // Tangential unit vector t_hat = z_hat x r_hat
        let t_hat = [
            z_hat[1] * r_hat[2] - z_hat[2] * r_hat[1],
            z_hat[2] * r_hat[0] - z_hat[0] * r_hat[2],
            z_hat[0] * r_hat[1] - z_hat[1] * r_hat[0],
        ];

        // Instantaneous angular speed Omega = |L| / r^2 (in (km/s)/kpc)
        let omega = l_mag / (r_mag * r_mag);
        // Radial tidal curvature d^2Phi/dr^2 via finite difference
        let dr = (0.01 * r_mag).max(0.02);
        let a_p = pot.acceleration(
            p[0] + dr * r_hat[0],
            p[1] + dr * r_hat[1],
            p[2] + dr * r_hat[2],
            t_rel,
        );
        let a_m = pot.acceleration(
            p[0] - dr * r_hat[0],
            p[1] - dr * r_hat[1],
            p[2] - dr * r_hat[2],
            t_rel,
        );
        let ar_p = a_p[0] * r_hat[0] + a_p[1] * r_hat[1] + a_p[2] * r_hat[2];
        let ar_m = a_m[0] * r_hat[0] + a_m[1] * r_hat[1] + a_m[2] * r_hat[2];
        let d2phi_dr2 = -(ar_p - ar_m) / (2.0 * dr);

        // Tidal radius r_t = (G M_prog / (Omega^2 - d^2Phi/dr^2))^(1/3)
        let denom = (omega * omega - d2phi_dr2).max(0.25 * omega * omega).max(1.0);
        let r_t = (G_GALACTIC * req.stream.progenitor_mass_msun / denom)
            .cbrt()
            .clamp(0.005, 0.35 * r_mag);
        let v_scale = omega * r_t;

        // Release both leading (-1: inner L1, lower angular momentum) and trailing (+1: outer L2, higher angular momentum)
        for &(sign, arm_label) in &[(-1.0_f64, "leading"), (1.0_f64, "trailing")] {
            // Fardal, Huang & Weinberg (2015, MNRAS 452, 301), with galpy's `fardal15spraydf` parameters:
            // no radial kick, and Delta v_perp has the sign of Delta r (- at L1, + at L2).
            let dr_off = sign * r_t * (2.0 + 0.4 * rng.normal());
            let dz_off = r_t * 0.5 * rng.normal();
            let dv_t = sign * v_scale * (0.3 + 0.4 * rng.normal());
            let dv_z = v_scale * 0.5 * rng.normal();

            let sp = [
                p[0] + dr_off * r_hat[0] + dz_off * z_hat[0],
                p[1] + dr_off * r_hat[1] + dz_off * z_hat[1],
                p[2] + dr_off * r_hat[2] + dz_off * z_hat[2],
            ];
            let sv = [
                v[0] + dv_t * t_hat[0] + dv_z * z_hat[0],
                v[1] + dv_t * t_hat[1] + dv_z * z_hat[1],
                v[2] + dv_t * t_hat[2] + dv_z * z_hat[2],
            ];

            releases.push(StreamRelease {
                idx,
                t_rel,
                pos: sp,
                vel: sv,
                arm_label,
            });
        }
    }

    // 3. Integrate all independent stream particles in parallel to t_total
    let integrator = req.integrator;
    let t_total_gyr = req.t_total_gyr;

    releases
        .into_par_iter()
        .map(|rel| {
            let StreamRelease {
                idx,
                t_rel,
                pos: mut sp,
                vel: mut sv,
                arm_label,
            } = rel;
            match integrator {
                IntegratorKind::Leapfrog => {
                    let mut sa = pot.acceleration(sp[0], sp[1], sp[2], idx as f64 * dt);
                    for s in idx..n_substeps_total {
                        let t_next = (s + 1) as f64 * dt;
                        step_leapfrog_fsal(&pot, &mut sp, &mut sv, &mut sa, t_next, dt);
                    }
                }
                IntegratorKind::Rk4 => {
                    for s in idx..n_substeps_total {
                        let t_cur = s as f64 * dt;
                        step_rk4(&pot, &mut sp, &mut sv, t_cur, dt);
                    }
                }
            }

            let phi_end = pot.potential(sp[0], sp[1], sp[2], t_total_gyr);
            let ke_end = 0.5 * (sv[0] * sv[0] + sv[1] * sv[1] + sv[2] * sv[2]);
            let lz_end = sp[0] * sv[1] - sp[1] * sv[0];
            StreamParticle {
                x_kpc: sp[0],
                y_kpc: sp[1],
                z_kpc: sp[2],
                r_cyl_kpc: sp[0].hypot(sp[1]),
                vx_kms: sv[0],
                vy_kms: sv[1],
                vz_kms: sv[2],
                energy_kms2: ke_end + phi_end,
                lz_kpc_kms: lz_end,
                release_t_gyr: t_rel,
                arm: arm_label.to_string(),
            }
        })
        .collect()
}

/// Built-in realistic Galactic dynamics presets.
pub fn builtin_presets() -> Vec<GalpyPreset> {
    vec![
        GalpyPreset {
            id: "solar_circle".to_string(),
            name: "Solar Neighborhood Disk".to_string(),
            summary: "Sun-like thin-disk orbit in MWPotential2014 (Bovy 2015)".to_string(),
            request: GalpyToolkitRequest {
                preset_id: "solar_circle".to_string(),
                potential: PotentialConfig::default(),
                initial: InitialPhaseSpace {
                    x_kpc: 8.122,
                    y_kpc: 0.0,
                    z_kpc: 0.025,
                    vx_kms: 11.1,
                    vy_kms: 232.24,
                    vz_kms: 7.25,
                },
                integrator: IntegratorKind::Leapfrog,
                t_total_gyr: 1.5,
                n_steps: 1200,
                stream: StreamSprayConfig {
                    enabled: false,
                    progenitor_mass_msun: 2.0e4,
                    n_particles: 120,
                    seed: 42,
                },
            },
        },
        GalpyPreset {
            id: "gd1_stream".to_string(),
            name: "GD-1 Retrograde Halo Stream".to_string(),
            summary: "Thin retrograde globular-cluster tidal stream (Fardal+15 spray)".to_string(),
            request: GalpyToolkitRequest {
                preset_id: "gd1_stream".to_string(),
                potential: PotentialConfig::default(),
                initial: InitialPhaseSpace {
                    x_kpc: -12.4,
                    y_kpc: 0.8,
                    z_kpc: 6.5,
                    vx_kms: -65.0,
                    vy_kms: -205.0,
                    vz_kms: -95.0,
                },
                integrator: IntegratorKind::Leapfrog,
                t_total_gyr: 2.5,
                n_steps: 1500,
                stream: StreamSprayConfig {
                    enabled: true,
                    progenitor_mass_msun: 2.0e4,
                    n_particles: 140,
                    seed: 101,
                },
            },
        },
        GalpyPreset {
            id: "pal5_bar".to_string(),
            name: "Palomar 5 Barred Potential".to_string(),
            summary: "Globular cluster stream perturbed by a 40 km/s/kpc rotating Galactic bar"
                .to_string(),
            request: GalpyToolkitRequest {
                preset_id: "pal5_bar".to_string(),
                potential: PotentialConfig {
                    include_bar: true,
                    bar_mass_1e10: 1.0,
                    bar_a_kpc: 3.5,
                    bar_b_kpc: 1.0,
                    bar_c_kpc: 0.4,
                    bar_pattern_speed_kms_kpc: 40.0,
                    bar_angle_deg: 25.0,
                    ..PotentialConfig::default()
                },
                initial: InitialPhaseSpace {
                    x_kpc: 8.1,
                    y_kpc: 0.2,
                    z_kpc: 16.5,
                    vx_kms: -48.0,
                    vy_kms: -115.0,
                    vz_kms: -12.0,
                },
                integrator: IntegratorKind::Rk4,
                t_total_gyr: 3.0,
                n_steps: 1800,
                stream: StreamSprayConfig {
                    enabled: true,
                    progenitor_mass_msun: 5.0e4,
                    n_particles: 140,
                    seed: 77,
                },
            },
        },
        GalpyPreset {
            id: "thick_disk".to_string(),
            name: "Thick-Disk Eccentric Orbit".to_string(),
            summary: "High-eccentricity thick-disk star with large vertical excursion".to_string(),
            request: GalpyToolkitRequest {
                preset_id: "thick_disk".to_string(),
                potential: PotentialConfig::default(),
                initial: InitialPhaseSpace {
                    x_kpc: 8.0,
                    y_kpc: 0.0,
                    z_kpc: 1.2,
                    vx_kms: 75.0,
                    vy_kms: 155.0,
                    vz_kms: 55.0,
                },
                integrator: IntegratorKind::Leapfrog,
                t_total_gyr: 2.0,
                n_steps: 1500,
                stream: StreamSprayConfig {
                    enabled: false,
                    progenitor_mass_msun: 1.0e4,
                    n_particles: 100,
                    seed: 7,
                },
            },
        },
        GalpyPreset {
            id: "sgr_triaxial".to_string(),
            name: "Triaxial Halo Polar Stream".to_string(),
            summary: "Sagittarius-like polar dwarf stream in an oblate/triaxial NFW halo".to_string(),
            request: GalpyToolkitRequest {
                preset_id: "sgr_triaxial".to_string(),
                potential: PotentialConfig {
                    halo_qy: 0.95,
                    halo_qz: 0.85,
                    ..PotentialConfig::default()
                },
                initial: InitialPhaseSpace {
                    x_kpc: 17.5,
                    y_kpc: 2.5,
                    z_kpc: -6.5,
                    vx_kms: 230.0,
                    vy_kms: 35.0,
                    vz_kms: 195.0,
                },
                integrator: IntegratorKind::Rk4,
                t_total_gyr: 3.5,
                n_steps: 1800,
                stream: StreamSprayConfig {
                    enabled: true,
                    progenitor_mass_msun: 5.0e7,
                    n_particles: 160,
                    seed: 2025,
                },
            },
        },
    ]
}

/// Generate a reproducible `run_galpy_gala.py` Python script using the exact GUI parameters.
pub fn generate_galpy_gala_script(req: &GalpyToolkitRequest) -> String {
    let p = &req.potential;
    let init = &req.initial;
    let (integ_label, galpy_method) = match req.integrator {
        IntegratorKind::Leapfrog => ("leapfrog", "leapfrog"),
        IntegratorKind::Rk4 => ("rk4", "rk4_c"),
    };
    let safe_preset: String = req
        .preset_id
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(MAX_PRESET_ID_LEN)
        .collect();
    let safe_preset = if safe_preset.is_empty() {
        "custom".to_string()
    } else {
        safe_preset
    };
    let (_, _, _, staeckel_delta_kpc) = compute_staeckel_actions(&req.potential, &req.initial);
    let staeckel_delta_kpc = if staeckel_delta_kpc.is_finite() && staeckel_delta_kpc > 0.05 {
        staeckel_delta_kpc
    } else {
        3.6
    };

    format!(
        r#"#!/usr/bin/env python3
"""Reproducible galpy / gala Galactic Dynamics Script (HaloSight Export).

Preset: {preset}
References:
  - Bovy, J. (2015), ApJS, 216, 29 (galpy)
  - Price-Whelan, A. M. (2017), JOSS, 2, 388 (gala)
  - Fardal, M. A., Huang, S., & Weinberg, M. D. (2015), MNRAS, 452, 301
"""

import math
import numpy as np
import astropy.units as u

# --- 1. Galactic Potential Parameters ---
BULGE_MASS = {bulge_m:.4e} * u.Msun
BULGE_A = {bulge_a:.4} * u.kpc
DISK_MASS = {disk_m:.4e} * u.Msun
DISK_A = {disk_a:.4} * u.kpc
DISK_B = {disk_b:.4} * u.kpc
HALO_MASS = {halo_m:.4e} * u.Msun
HALO_RS = {halo_rs:.4} * u.kpc
HALO_QY = {halo_qy:.3}
HALO_QZ = {halo_qz:.3}
INCLUDE_BAR = {include_bar}
BAR_MASS = {bar_m:.4e} * u.Msun
BAR_A = {bar_a:.4} * u.kpc
BAR_B = {bar_b:.4} * u.kpc
BAR_C = {bar_c:.4} * u.kpc
BAR_OMEGA = {bar_omega:.3} * (u.km / u.s / u.kpc)
BAR_ANGLE_DEG = {bar_angle:.2}

# --- 2. Initial 6D Phase-Space State (Galactocentric Cartesian) ---
X0 = [{x0:.4}, {y0:.4}, {z0:.4}] * u.kpc
V0 = [{vx0:.4}, {vy0:.4}, {vz0:.4}] * (u.km / u.s)
T_TOTAL = {t_tot:.4} * u.Gyr
N_STEPS = {n_steps}
INTEGRATOR = "{integ_label}"
STREAM_N_PARTICLES = {stream_n}
STAECKEL_DELTA_KPC = {staeckel_delta:.4}


def run_with_gala():
    import gala.dynamics as gd
    import gala.integrate as gi
    import gala.potential as gp
    from gala.dynamics.mockstream import FardalStreamDF, MockStreamGenerator
    from gala.units import galactic

    components = {{
        "bulge": gp.HernquistPotential(m=BULGE_MASS, c=BULGE_A, units=galactic),
        "disk": gp.MiyamotoNagaiPotential(m=DISK_MASS, a=DISK_A, b=DISK_B, units=galactic),
        "halo": gp.NFWPotential(m=HALO_MASS, r_s=HALO_RS, b=HALO_QY, c=HALO_QZ, units=galactic),
    }}
    if INCLUDE_BAR:
        components["bar"] = gp.LongMuraliBarPotential(
            m=BAR_MASS, a=BAR_A, b=BAR_B, c=BAR_C,
            alpha=BAR_ANGLE_DEG * u.deg, units=galactic,
        )
        omega_vec = np.array([0.0, 0.0, BAR_OMEGA.value]) * (u.km / u.s / u.kpc)
        frame = gp.ConstantRotatingFrame(Omega=omega_vec, units=galactic)
        # X0, V0 are inertial Galactocentric coordinates; convert velocity to the
        # rotating bar frame via v_rot = v_inertial - Omega x X0.
        v_rot = V0 - np.cross(omega_vec.value, X0.value) * (u.km / u.s)
        w0 = gd.PhaseSpacePosition(pos=X0, vel=v_rot)
    else:
        frame = gp.StaticFrame(galactic)
        w0 = gd.PhaseSpacePosition(pos=X0, vel=V0)

    pot = gp.CCompositePotential(**components)
    ham = gp.Hamiltonian(pot, frame=frame)
    dt = (T_TOTAL / N_STEPS).to(u.Myr)
    if INTEGRATOR == "leapfrog":
        integrator = gi.LeapfrogIntegrator
        gala_integrator_note = "LeapfrogIntegrator"
    else:
        # gala.integrate does not provide a 4th-order RK4 integrator;
        # substitute RK5Integrator (explicit 5th-order Runge-Kutta) and record it.
        integrator = gi.RK5Integrator
        gala_integrator_note = "RK5Integrator (gala substitute for rk4)"
    orbit = ham.integrate_orbit(w0, dt=dt, n_steps=N_STEPS, Integrator=integrator)
    orbit_inertial = orbit.to_frame(gp.StaticFrame(galactic)) if INCLUDE_BAR else orbit
    print(f"[gala] integrator={{gala_integrator_note}}")
    print(f"[gala] r_peri={{orbit_inertial.pericenter():.3f}}, r_apo={{orbit_inertial.apocenter():.3f}}, e={{orbit_inertial.eccentricity():.4f}}")

    if {stream_enabled}:
        df = FardalStreamDF(gala_modified=True)
        gen = MockStreamGenerator(df=df, hamiltonian=ham)
        # Gala releases n_particles per tail at every release_every step;
        # compute release_every with n_particles=1 to cap total particles at STREAM_N_PARTICLES.
        n_pairs = max(1, STREAM_N_PARTICLES // 2)
        release_every = max(1, math.ceil((N_STEPS + 1) / n_pairs))
        stream, _ = gen.run(
            w0, {prog_m:.4e} * u.Msun,
            dt=dt, n_steps=N_STEPS, release_every=release_every, n_particles=1,
        )
        print(f"[gala] Generated mock tidal stream with {{len(stream.x)}} particles (target <= {{STREAM_N_PARTICLES}})")


def run_with_galpy():
    from galpy.actionAngle import actionAngleStaeckel
    from galpy.orbit import Orbit
    from galpy.potential import HernquistPotential, MiyamotoNagaiPotential, NFWPotential

    bulge_pot = HernquistPotential(amp=2.0 * BULGE_MASS, a=BULGE_A)
    disk_pot = MiyamotoNagaiPotential(amp=DISK_MASS, a=DISK_A, b=DISK_B)
    axi_pot = [
        bulge_pot,
        disk_pot,
        NFWPotential(amp=HALO_MASS, a=HALO_RS),
    ]

    is_triaxial = abs(HALO_QY - 1.0) > 1e-6 or abs(HALO_QZ - 1.0) > 1e-6
    if is_triaxial:
        from galpy.potential import TriaxialNFWPotential
        # Note: galpy TriaxialNFWPotential flattens the NFW density iso-surfaces (b, c),
        # whereas HaloSight native Rust and gala.potential.NFWPotential flatten the potential.
        halo_pot = TriaxialNFWPotential(amp=HALO_MASS, a=HALO_RS, b=HALO_QY, c=HALO_QZ)
        print("[galpy] Note: TriaxialNFWPotential flattens NFW density (vs potential flattening in Rust/gala).")
    else:
        halo_pot = NFWPotential(amp=HALO_MASS, a=HALO_RS)

    pot = [bulge_pot, disk_pot, halo_pot]
    if INCLUDE_BAR:
        from galpy.potential import SoftenedNeedleBarPotential
        pot.append(
            SoftenedNeedleBarPotential(
                amp=BAR_MASS, a=BAR_A, b=BAR_B, c=BAR_C,
                omegab=BAR_OMEGA, pa=BAR_ANGLE_DEG * u.deg,
            )
        )

    r_raw = float(np.hypot(X0[0].value, X0[1].value))
    if r_raw <= 1e-6:
        # Polar-axis start (x=0, y=0): align azimuth with transverse velocity to preserve (vx, vy).
        R0 = 1e-4 * u.kpc
        phi0 = (np.arctan2(V0[1].value, V0[0].value) if (V0[0].value != 0.0 or V0[1].value != 0.0) else 0.0) * u.rad
        vR0 = np.hypot(V0[0].value, V0[1].value) * (u.km / u.s)
        vT0 = 0.0 * (u.km / u.s)
    else:
        R0 = r_raw * u.kpc
        phi0 = np.arctan2(X0[1].value, X0[0].value) * u.rad
        vR0 = (X0[0].value * V0[0].value + X0[1].value * V0[1].value) / r_raw * (u.km / u.s)
        vT0 = (X0[0].value * V0[1].value - X0[1].value * V0[0].value) / r_raw * (u.km / u.s)
    o = Orbit([R0, vR0, vT0, X0[2], V0[2], phi0])
    ts = np.linspace(0.0, T_TOTAL.value, N_STEPS + 1) * u.Gyr
    o.integrate(ts, pot, method="{galpy_method}")

    # Staeckel fudge requires an axisymmetric potential; evaluate actions in axi_pot.
    if INCLUDE_BAR or is_triaxial:
        print("[galpy] Note: orbit integrated in full non-axisymmetric potential; Staeckel actions evaluated in axisymmetric baseline.")
    aAS = actionAngleStaeckel(pot=axi_pot, delta=STAECKEL_DELTA_KPC / 8.0)
    jr, lz, jz = aAS(o)
    print(f"[galpy] J_R={{jr[0]:.2f}}, L_z={{lz[0]:.2f}}, J_z={{jz[0]:.2f}}")


if __name__ == "__main__":
    try:
        run_with_gala()
    except ImportError:
        print("gala not installed; install via: pip install gala galpy astropy")
    try:
        run_with_galpy()
    except ImportError:
        print("galpy not installed; install via: pip install galpy gala astropy")
"#,
        preset = safe_preset,
        bulge_m = p.bulge_mass_1e10 * 1.0e10,
        bulge_a = p.bulge_a_kpc,
        disk_m = p.disk_mass_1e10 * 1.0e10,
        disk_a = p.disk_a_kpc,
        disk_b = p.disk_b_kpc,
        halo_m = p.halo_mass_1e10 * 1.0e10,
        halo_rs = p.halo_rs_kpc,
        halo_qy = p.halo_qy,
        halo_qz = p.halo_qz,
        include_bar = if p.include_bar { "True" } else { "False" },
        bar_m = p.bar_mass_1e10 * 1.0e10,
        bar_a = p.bar_a_kpc,
        bar_b = p.bar_b_kpc,
        bar_c = p.bar_c_kpc,
        bar_omega = p.bar_pattern_speed_kms_kpc,
        bar_angle = p.bar_angle_deg,
        x0 = init.x_kpc,
        y0 = init.y_kpc,
        z0 = init.z_kpc,
        vx0 = init.vx_kms,
        vy0 = init.vy_kms,
        vz0 = init.vz_kms,
        t_tot = req.t_total_gyr,
        n_steps = req.n_steps,
        integ_label = integ_label,
        galpy_method = galpy_method,
        stream_enabled = if req.stream.enabled { "True" } else { "False" },
        prog_m = req.stream.progenitor_mass_msun,
        stream_n = req.stream.n_particles,
        staeckel_delta = staeckel_delta_kpc,
    )
}

/// Canonical BibTeX entries for `galpy`, `gala`, Staeckel fudge, and Fardal+15 streams.
pub fn canonical_bibtex() -> String {
    r#"@article{Bovy2015galpy,
  author  = {Bovy, Jo},
  title   = {galpy: A python Library for Galactic Dynamics},
  journal = {ApJS},
  year    = {2015},
  volume  = {216},
  number  = {2},
  pages   = {29},
  doi     = {10.1088/0067-0049/216/2/29}
}

@article{PriceWhelan2017gala,
  author  = {Price-Whelan, Adrian M.},
  title   = {Gala: A Python package for galactic dynamics},
  journal = {JOSS},
  year    = {2017},
  volume  = {2},
  number  = {18},
  pages   = {388},
  doi     = {10.21105/joss.00388}
}

@article{Binney2012Staeckel,
  author  = {Binney, James},
  title   = {Actions for axisymmetric potentials},
  journal = {MNRAS},
  year    = {2012},
  volume  = {426},
  number  = {2},
  pages   = {1324--1327},
  doi     = {10.1111/j.1365-2966.2012.21757.x}
}

@article{Fardal2015Streams,
  author  = {Fardal, Mark A. and Huang, Shuiyao and Weinberg, Martin D.},
  title   = {Generation of mock tidal streams},
  journal = {MNRAS},
  year    = {2015},
  volume  = {452},
  number  = {1},
  pages   = {301--319},
  doi     = {10.1093/mnras/stv1198}
}"#
    .to_string()
}

#[derive(Debug, Deserialize)]
struct PyProbePayload {
    python_version: Option<String>,
    galpy: Option<String>,
    gala: Option<String>,
    astropy: Option<String>,
}

fn fallback_bridge_status() -> GalpyBridgeStatus {
    GalpyBridgeStatus {
        native_engine: "cgs-core::galpy_toolkit (Rust)".to_string(),
        native_available: true,
        python_version: None,
        galpy_available: false,
        galpy_version: None,
        gala_available: false,
        gala_version: None,
        astropy_available: false,
        astropy_version: None,
        external_bridge_ready: false,
        install_command: "pip install galpy gala astropy".to_string(),
    }
}

/// Run a fixed read-only subprocess with a strict wall-clock timeout (kills child on expiry).
fn run_probe_with_timeout(
    program: &str,
    args: &[&str],
    isolate_managed: bool,
    timeout: Duration,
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

/// Clear the cached galpy/gala bridge probe results (e.g., after installing `dyn` or in tests).
pub fn clear_galpy_bridge_cache() {
    if let Some(cache) = BRIDGE_CACHE.get() {
        if let Ok(mut guard) = cache.lock() {
            guard.clear();
        }
    }
}

/// Safe, interpreter-scoped cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 3s`) read-only
/// probe checking whether `galpy`, `gala`, and `astropy` are installed in the given candidate
/// Python executables (`(program, isolate_managed)`).
///
/// Managed `uv` environments pass `isolate_managed = true` (strips `PYTHONPATH` and disables
/// user site-packages without stripping venv site-packages via `-I`). Non-managed fallback
/// interpreters pass `isolate_managed = false` so user/conda/virtualenv site-packages remain
/// visible.
pub fn probe_galpy_bridge_candidates(candidates: &[(&str, bool)]) -> GalpyBridgeStatus {
    let cache_key: BridgeCacheKey = candidates
        .iter()
        .map(|(p, iso)| ((*p).to_string(), *iso))
        .collect();
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, cached)) = guard.get(&cache_key) {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json, platform
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({"python_version": platform.python_version(), "galpy": pkg_ver("galpy"), "gala": pkg_ver("gala"), "astropy": pkg_ver("astropy")}))"#;

    let mut first_valid: Option<GalpyBridgeStatus> = None;
    let mut resolved: Option<GalpyBridgeStatus> = None;

    for &(program, isolate_managed) in candidates {
        let Some(bytes) =
            run_probe_with_timeout(program, &["-c", PROBE_CODE], isolate_managed, PROBE_TIMEOUT)
        else {
            continue;
        };
        let Ok(p) = serde_json::from_slice::<PyProbePayload>(&bytes) else {
            continue;
        };
        let galpy_available = p.galpy.is_some();
        let gala_available = p.gala.is_some();
        let astropy_available = p.astropy.is_some();
        let status = GalpyBridgeStatus {
            native_engine: "cgs-core::galpy_toolkit (Rust)".to_string(),
            native_available: true,
            python_version: p.python_version,
            galpy_available,
            galpy_version: p.galpy,
            gala_available,
            gala_version: p.gala,
            astropy_available,
            astropy_version: p.astropy,
            external_bridge_ready: galpy_available || gala_available,
            install_command: "pip install galpy gala astropy".to_string(),
        };
        if status.external_bridge_ready {
            resolved = Some(status);
            break;
        }
        if first_valid.is_none() {
            first_valid = Some(status);
        }
    }

    let status = resolved
        .or(first_valid)
        .unwrap_or_else(fallback_bridge_status);

    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 32 {
            guard.retain(|_, (ts, _)| ts.elapsed() < BRIDGE_CACHE_TTL);
        }
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

/// Safe, cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 3s`) read-only probe
/// checking whether the user has `galpy`, `gala`, and `astropy` installed locally.
/// Zero user-controlled shell interpolation.
pub fn detect_local_galpy_bridge() -> GalpyBridgeStatus {
    probe_galpy_bridge_candidates(&[("python3", false), ("python", false)])
}

/// Run the full native Rust galpy / gala Galactic Dynamics Studio computation.
pub fn run_galpy_toolkit(req: &GalpyToolkitRequest) -> Result<GalpyToolkitResult, String> {
    let t_start = Instant::now();
    validate_request(req)?;

    let pot = PreparedPotential::new(&req.potential);
    let (orbit, r_peri, r_apo, z_max, max_rel_e, max_rel_ej, ej0) = integrate_orbit(req);
    let rotation_curve = compute_rotation_curve(&req.potential);
    let (j_r, l_z, j_z, delta) = compute_staeckel_actions_prepared(&pot, &req.initial);
    let r_guiding = find_guiding_radius_prepared(&pot, l_z.abs());
    let (omega_r, omega_phi, omega_z) = estimate_frequencies_prepared(&pot, &orbit, r_guiding);

    let e0 = orbit.first().map(|p| p.energy_kms2).unwrap_or(0.0);
    let ecc = if r_apo + r_peri > 1.0e-9 {
        ((r_apo - r_peri) / (r_apo + r_peri)).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Solar-circle reference v_c(8 kpc) and v_esc(8 kpc)
    let a_sun = pot.acceleration(8.0, 0.0, 0.0, 0.0);
    let v_circ_solar = (-a_sun[0] * 8.0).max(0.0).sqrt();
    let phi_sun = pot.potential(8.0, 0.0, 0.0, 0.0);
    let v_esc_solar = (-2.0 * phi_sun).max(0.0).sqrt();

    let stream_particles = generate_fardal_stream(req);
    let axisymmetric_exact = !req.potential.include_bar && (req.potential.halo_qy - 1.0).abs() < 1e-6;

    let actions = ActionAngleSummary {
        j_r_kpc_kms: j_r,
        l_z_kpc_kms: l_z,
        j_z_kpc_kms: j_z,
        staeckel_delta_kpc: delta,
        omega_r_gyr_inv: omega_r,
        omega_phi_gyr_inv: omega_phi,
        omega_z_gyr_inv: omega_z,
        r_peri_kpc: r_peri,
        r_apo_kpc: r_apo,
        eccentricity: ecc,
        z_max_kpc: z_max,
        r_guiding_kpc: r_guiding,
        energy_initial_kms2: e0,
        jacobi_initial_kms2: ej0,
        max_rel_energy_drift: max_rel_e,
        max_rel_jacobi_drift: max_rel_ej,
        is_bound: e0 < 0.0,
        axisymmetric_exact,
    };

    let run_galpy_gala_py = generate_galpy_gala_script(req);
    let bibtex = canonical_bibtex();
    let presets = builtin_presets();

    Ok(GalpyToolkitResult {
        preset_id: req.preset_id.clone(),
        integrator: req.integrator,
        t_total_gyr: req.t_total_gyr,
        n_steps: req.n_steps,
        v_circ_solar_kms: v_circ_solar,
        escape_vel_solar_kms: v_esc_solar,
        actions,
        orbit,
        rotation_curve,
        stream_particles,
        run_galpy_gala_py,
        bibtex,
        presets,
        elapsed_ms: t_start.elapsed().as_secs_f64() * 1000.0,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Values of galpy 1.12.2 for the same orbits (`scripts/upstream_lab_worker.py`).
    #[test]
    fn frequencies_focal_length_and_stream_follow_galpy() {
        let near = |got: f64, want: f64| assert!((got / want - 1.0).abs() < 0.05, "{got}, galpy {want}");
        let default = run_galpy_toolkit(&GalpyToolkitRequest::default()).unwrap();
        near(default.actions.staeckel_delta_kpc, 5.7225);
        near(default.actions.j_r_kpc_kms, 6.9805);
        // An inclined orbit: its cylindrical radius peaks with the vertical oscillation too.
        let gd1: GalpyToolkitRequest = serde_json::from_value(serde_json::json!({
            "preset_id": "gd1_stream",
            "potential": {"bulge_mass_1e10": 0.5, "bulge_a_kpc": 0.6, "disk_mass_1e10": 6.8, "disk_a_kpc": 3.0, "disk_b_kpc": 0.28,
                          "halo_mass_1e10": 44.14, "halo_rs_kpc": 16.0, "halo_qy": 1.0, "halo_qz": 1.0, "include_bar": false},
            "initial": {"x_kpc": -12.4, "y_kpc": 0.8, "z_kpc": 6.5, "vx_kms": -65.0, "vy_kms": -205.0, "vz_kms": -95.0},
            "t_total_gyr": 2.5, "n_steps": 1500,
            "stream": {"enabled": true, "progenitor_mass_msun": 20000.0, "n_particles": 140, "seed": 101},
        }))
        .unwrap();
        let gd1 = run_galpy_toolkit(&gd1).unwrap();
        near(gd1.actions.omega_r_gyr_inv, 15.796);
        let last = gd1.stream_particles.iter().map(|p| p.release_t_gyr).fold(0.0, f64::max);
        assert!(last > 0.9 * gd1.t_total_gyr, "stars leave over the whole run, last at {last} Gyr");
    }


    #[test]
    fn mw_potential_2014_reproduces_solar_circular_velocity() {
        let cfg = PotentialConfig::default();
        let a = acceleration(&cfg, 8.0, 0.0, 0.0, 0.0);
        let vc = (-a[0] * 8.0).sqrt();
        assert!(
            (vc - 220.0).abs() < 3.0,
            "Expected MWPotential2014 v_c(8 kpc) ~ 220 km/s, got {vc:.2}"
        );
        let phi_sun = potential_value(&cfg, 8.0, 0.0, 0.0, 0.0);
        let v_esc = (-2.0 * phi_sun).sqrt();
        assert!(
            (480.0..=620.0).contains(&v_esc),
            "Expected realistic solar escape speed in [480, 620] km/s, got {v_esc:.2}"
        );
    }

    #[test]
    fn analytic_acceleration_matches_finite_difference_gradient_with_bar_and_triaxial_halo() {
        let cfg = PotentialConfig {
            halo_qy: 0.9,
            halo_qz: 0.8,
            include_bar: true,
            bar_mass_1e10: 1.2,
            bar_pattern_speed_kms_kpc: 42.0,
            bar_angle_deg: 30.0,
            ..PotentialConfig::default()
        };
        let (x, y, z, t) = (4.3, -2.7, 1.4, 0.35);
        let a = acceleration(&cfg, x, y, z, t);
        let h = 1.0e-5;
        let fd_x = -(potential_value(&cfg, x + h, y, z, t) - potential_value(&cfg, x - h, y, z, t))
            / (2.0 * h);
        let fd_y = -(potential_value(&cfg, x, y + h, z, t) - potential_value(&cfg, x, y - h, z, t))
            / (2.0 * h);
        let fd_z = -(potential_value(&cfg, x, y, z + h, t) - potential_value(&cfg, x, y, z - h, t))
            / (2.0 * h);

        for (i, (an, fd)) in [(a[0], fd_x), (a[1], fd_y), (a[2], fd_z)].iter().enumerate() {
            let rel = (an - fd).abs() / fd.abs().max(1.0);
            assert!(
                rel < 1.0e-6,
                "Axis {i} acceleration mismatch: analytic={an}, fd={fd}, rel={rel}"
            );
        }
    }

    #[test]
    fn symplectic_leapfrog_conserves_energy_and_lz_in_axisymmetric_potential() {
        let req = GalpyToolkitRequest {
            preset_id: "thick_disk".to_string(),
            potential: PotentialConfig::default(),
            initial: InitialPhaseSpace {
                x_kpc: 8.0,
                y_kpc: 0.0,
                z_kpc: 1.2,
                vx_kms: 70.0,
                vy_kms: 160.0,
                vz_kms: 50.0,
            },
            integrator: IntegratorKind::Leapfrog,
            t_total_gyr: 2.0,
            n_steps: 4000,
            stream: StreamSprayConfig {
                enabled: false,
                ..StreamSprayConfig::default()
            },
        };
        let res = run_galpy_toolkit(&req).expect("axisymmetric run should succeed");
        assert!(
            res.actions.max_rel_energy_drift < 1.0e-4,
            "Leapfrog relative energy drift too large: {}",
            res.actions.max_rel_energy_drift
        );
        let lz0 = res.orbit.first().unwrap().lz_kpc_kms;
        for pt in &res.orbit {
            let dlz = (pt.lz_kpc_kms - lz0).abs() / lz0.abs().max(1.0);
            assert!(
                dlz < 1.0e-10,
                "Angular momentum L_z not conserved in axisymmetric potential: dlz={dlz}"
            );
        }
    }

    #[test]
    fn rk4_conserves_jacobi_integral_in_rotating_barred_potential() {
        let req = GalpyToolkitRequest {
            preset_id: "barred_test".to_string(),
            potential: PotentialConfig {
                include_bar: true,
                bar_mass_1e10: 1.2,
                bar_a_kpc: 3.5,
                bar_b_kpc: 1.0,
                bar_c_kpc: 0.4,
                bar_pattern_speed_kms_kpc: 40.0,
                bar_angle_deg: 25.0,
                ..PotentialConfig::default()
            },
            initial: InitialPhaseSpace {
                x_kpc: 6.5,
                y_kpc: 1.0,
                z_kpc: 0.8,
                vx_kms: 35.0,
                vy_kms: 205.0,
                vz_kms: 25.0,
            },
            integrator: IntegratorKind::Rk4,
            t_total_gyr: 1.5,
            n_steps: 1800,
            stream: StreamSprayConfig {
                enabled: false,
                ..StreamSprayConfig::default()
            },
        };
        let res = run_galpy_toolkit(&req).expect("barred RK4 run should succeed");
        assert!(
            res.actions.max_rel_jacobi_drift < 1.0e-5,
            "Jacobi integral E_J not conserved in rotating bar: drift={}",
            res.actions.max_rel_jacobi_drift
        );
    }

    #[test]
    fn staeckel_actions_vanish_for_circular_midplane_orbit_and_grow_with_eccentricity() {
        let cfg = PotentialConfig::default();
        let a_sun = acceleration(&cfg, 8.0, 0.0, 0.0, 0.0);
        let vc = (-a_sun[0] * 8.0).sqrt();

        let circ = InitialPhaseSpace {
            x_kpc: 8.0,
            y_kpc: 0.0,
            z_kpc: 0.0,
            vx_kms: 0.0,
            vy_kms: vc,
            vz_kms: 0.0,
        };
        let (jr_c, lz_c, jz_c, _) = compute_staeckel_actions(&cfg, &circ);
        assert!(jr_c < 2.0, "Circular orbit should have J_R ~ 0, got {jr_c}");
        assert!(jz_c < 1.0, "Midplane orbit should have J_z ~ 0, got {jz_c}");
        assert!((lz_c - 8.0 * vc).abs() < 1e-6);

        let ecc = InitialPhaseSpace {
            x_kpc: 8.0,
            y_kpc: 0.0,
            z_kpc: 1.0,
            vx_kms: 70.0,
            vy_kms: vc * 0.8,
            vz_kms: 45.0,
        };
        let (jr_e, _, jz_e, _) = compute_staeckel_actions(&cfg, &ecc);
        assert!(jr_e > 40.0, "Eccentric orbit should have large J_R, got {jr_e}");
        assert!(jz_e > 15.0, "Inclined orbit should have significant J_z, got {jz_e}");
    }

    #[test]
    fn fardal_stream_spray_produces_balanced_leading_and_trailing_arms() {
        let presets = builtin_presets();
        let gd1 = presets.into_iter().find(|p| p.id == "gd1_stream").unwrap();
        let res = run_galpy_toolkit(&gd1.request).expect("GD-1 stream run should succeed");
        assert_eq!(res.stream_particles.len(), gd1.request.stream.n_particles);
        let n_lead = res
            .stream_particles
            .iter()
            .filter(|p| p.arm == "leading")
            .count();
        let n_trail = res
            .stream_particles
            .iter()
            .filter(|p| p.arm == "trailing")
            .count();
        assert_eq!(n_lead, n_trail);
        assert!(res.run_galpy_gala_py.contains("FardalStreamDF"));
        assert!(res.run_galpy_gala_py.contains("actionAngleStaeckel"));
        assert!(res.bibtex.contains("Bovy2015galpy"));
        assert!(res.bibtex.contains("PriceWhelan2017gala"));
    }

    #[test]
    fn validation_rejects_nan_inf_and_unphysical_parameters() {
        let mut bad_nan = GalpyToolkitRequest::default();
        bad_nan.initial.vx_kms = f64::NAN;
        assert!(validate_request(&bad_nan).is_err());

        let bad_inf = GalpyToolkitRequest {
            t_total_gyr: f64::INFINITY,
            ..Default::default()
        };
        assert!(validate_request(&bad_inf).is_err());

        let bad_steps = GalpyToolkitRequest {
            n_steps: 100_000,
            ..Default::default()
        };
        assert!(validate_request(&bad_steps).is_err());

        let mut bad_stream = GalpyToolkitRequest::default();
        bad_stream.stream.n_particles = 5_000;
        assert!(validate_request(&bad_stream).is_err());
    }

    #[test]
    fn probe_timeout_bounds_hung_subprocess() {
        let start = Instant::now();
        let out = run_probe_with_timeout(
            "python3",
            &["-I", "-c", "import time; time.sleep(60)"],
            false,
            Duration::from_millis(120),
        );
        assert!(out.is_none());
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(start.elapsed() < Duration::from_secs(30));
    }

    #[test]
    fn nfw_inner_acceleration_is_continuous_and_matches_finite_difference() {
        let cfg = PotentialConfig {
            bulge_mass_1e10: 0.0,
            disk_mass_1e10: 0.0,
            halo_mass_1e10: 44.14,
            halo_rs_kpc: 16.0,
            halo_qy: 0.9,
            halo_qz: 0.85,
            include_bar: false,
            ..PotentialConfig::default()
        };

        // Test strictly inside u < 1e-4 (u ~ 5e-5 -> x ~ 8e-4 kpc)
        let (x, y, z) = (6.0e-4, -3.0e-4, 2.0e-4);
        let a_inner = acceleration(&cfg, x, y, z, 0.0);
        let h = 1.0e-6;
        let fd_x = -(potential_value(&cfg, x + h, y, z, 0.0)
            - potential_value(&cfg, x - h, y, z, 0.0))
            / (2.0 * h);
        let fd_y = -(potential_value(&cfg, x, y + h, z, 0.0)
            - potential_value(&cfg, x, y - h, z, 0.0))
            / (2.0 * h);
        let fd_z = -(potential_value(&cfg, x, y, z + h, 0.0)
            - potential_value(&cfg, x, y, z - h, 0.0))
            / (2.0 * h);
        for (axis, (an, fd)) in [(a_inner[0], fd_x), (a_inner[1], fd_y), (a_inner[2], fd_z)]
            .iter()
            .enumerate()
        {
            let rel = (an - fd).abs() / fd.abs().max(1.0);
            assert!(
                rel < 1.0e-4,
                "Inner NFW axis {axis} mismatch: analytic={an}, fd={fd}, rel={rel}"
            );
        }

        // Verify continuity across the u = 1e-4 boundary (m = 1.6e-3 kpc for r_s = 16 kpc)
        let x_below = (0.9999e-4 * cfg.halo_rs_kpc).hypot(0.0);
        let x_above = (1.0001e-4 * cfg.halo_rs_kpc).hypot(0.0);
        let a_below = acceleration(&cfg, x_below, 0.0, 0.0, 0.0)[0];
        let a_above = acceleration(&cfg, x_above, 0.0, 0.0, 0.0)[0];
        let jump = (a_above - a_below).abs() / a_above.abs().max(1.0);
        assert!(
            jump < 1.0e-3,
            "NFW acceleration discontinuous at u=1e-4: a_below={a_below}, a_above={a_above}, jump={jump}"
        );
    }

    #[test]
    fn validation_rejects_invalid_preset_id_and_odd_stream_particles() {
        for bad_preset in [
            "",
            "bad\"\"\"\nimport os",
            "preset with spaces",
            "a/b",
            &"a".repeat(MAX_PRESET_ID_LEN + 1),
        ] {
            let req = GalpyToolkitRequest {
                preset_id: bad_preset.to_string(),
                ..Default::default()
            };
            assert!(
                validate_request(&req).is_err(),
                "Expected preset_id '{bad_preset}' to be rejected"
            );
        }

        for bad_n in [0usize, 1, 3, 21] {
            let mut req = GalpyToolkitRequest::default();
            req.stream.enabled = true;
            req.stream.n_particles = bad_n;
            assert!(
                validate_request(&req).is_err(),
                "Expected enabled stream with n_particles={bad_n} to be rejected"
            );
        }

        // Disabled stream should not fail on n_particles=0
        let mut disabled = GalpyToolkitRequest::default();
        disabled.stream.enabled = false;
        disabled.stream.n_particles = 0;
        assert!(validate_request(&disabled).is_ok());
    }

    #[test]
    fn exported_script_sanitizes_preset_caps_gala_stream_and_preserves_galpy_non_axisymmetry() {
        let req = GalpyToolkitRequest {
            preset_id: "pal5_bar\"\"\"\nimport os\n\"\"\"".to_string(),
            potential: PotentialConfig {
                halo_qy: 0.9,
                halo_qz: 0.85,
                include_bar: true,
                ..PotentialConfig::default()
            },
            integrator: IntegratorKind::Rk4,
            n_steps: 1500,
            stream: StreamSprayConfig {
                enabled: true,
                progenitor_mass_msun: 2.0e4,
                n_particles: 140,
                seed: 42,
            },
            ..Default::default()
        };
        let script = generate_galpy_gala_script(&req);
        assert!(!script.contains("import os"));
        assert!(script.contains("release_every=release_every, n_particles=1"));
        assert!(script.contains("TriaxialNFWPotential"));
        assert!(script.contains("SoftenedNeedleBarPotential"));
        assert!(script.contains("actionAngleStaeckel(pot=axi_pot"));
        assert!(script.contains("RK5Integrator (gala substitute for rk4)"));
    }

    #[test]
    fn bridge_status_omits_raw_host_python_path() {
        let status = detect_local_galpy_bridge();
        let json = serde_json::to_value(&status).unwrap();
        assert!(json.get("python_executable").is_none());
        if let Some(ver) = status.python_version {
            assert!(!ver.contains('/'));
            assert!(!ver.contains('\\'));
        }
    }

    #[test]
    fn leapfrog_fsal_and_parallel_fardal_stream_parity() {
        fn ref_step_leapfrog(
            cfg: &PotentialConfig,
            pos: &mut [f64; 3],
            vel: &mut [f64; 3],
            t_gyr: f64,
            dt_gyr: f64,
        ) {
            let half_dt = 0.5 * dt_gyr * KMS_GYR_TO_KPC;
            let full_dt = dt_gyr * KMS_GYR_TO_KPC;
            let a0 = acceleration(cfg, pos[0], pos[1], pos[2], t_gyr);
            for i in 0..3 {
                vel[i] += half_dt * a0[i];
                pos[i] += full_dt * vel[i];
            }
            let a1 = acceleration(cfg, pos[0], pos[1], pos[2], t_gyr + dt_gyr);
            for i in 0..3 {
                vel[i] += half_dt * a1[i];
            }
        }

        // Test both axisymmetric and rotating-bar potentials
        for &include_bar in &[false, true] {
            let cfg = PotentialConfig {
                include_bar,
                ..PotentialConfig::default()
            };
            let mut p_ref = [8.2, 0.5, 0.4];
            let mut v_ref = [15.0, 215.0, 25.0];
            let mut p_fsal = p_ref;
            let mut v_fsal = v_ref;
            let pot = PreparedPotential::new(&cfg);
            let mut acc = pot.acceleration(p_fsal[0], p_fsal[1], p_fsal[2], 0.0);

            let n_steps = 400usize;
            let dt = 1.0 / n_steps as f64;
            for step in 1..=n_steps {
                let t_prev = (step - 1) as f64 * dt;
                let t_now = step as f64 * dt;
                ref_step_leapfrog(&cfg, &mut p_ref, &mut v_ref, t_prev, dt);
                step_leapfrog_fsal(&pot, &mut p_fsal, &mut v_fsal, &mut acc, t_now, dt);
            }
            for i in 0..3 {
                let p_rel = (p_fsal[i] - p_ref[i]).abs() / p_ref[i].abs().max(1.0);
                let v_rel = (v_fsal[i] - v_ref[i]).abs() / v_ref[i].abs().max(1.0);
                assert!(
                    p_rel <= 1e-12 && v_rel <= 1e-12,
                    "FSAL leapfrog mismatch (bar={include_bar}, axis={i}): p_rel={p_rel}, v_rel={v_rel}"
                );
            }
        }

        // Parallel Fardal stream must be deterministic across repeated runs
        let mut req = GalpyToolkitRequest::default();
        req.stream.enabled = true;
        req.stream.n_particles = 60;
        req.stream.seed = 12345;
        req.n_steps = 200;
        let s1 = generate_fardal_stream(&req);
        let s2 = generate_fardal_stream(&req);
        assert_eq!(s1.len(), 60);
        assert_eq!(s1.len(), s2.len());
        for (a, b) in s1.iter().zip(s2.iter()) {
            assert_eq!(a.x_kpc.to_bits(), b.x_kpc.to_bits());
            assert_eq!(a.y_kpc.to_bits(), b.y_kpc.to_bits());
            assert_eq!(a.z_kpc.to_bits(), b.z_kpc.to_bits());
            assert_eq!(a.vx_kms.to_bits(), b.vx_kms.to_bits());
            assert_eq!(a.arm, b.arm);
        }
    }

    #[test]
    fn staeckel_actions_thin_disk_near_midplane_no_cancellation() {
        let pot = PotentialConfig::default();
        // Thin-disk star crossing very close to midplane (|z| << R) where r2_z2_d2 - disc
        // previously suffered catastrophic cancellation.
        let init_1 = InitialPhaseSpace {
            x_kpc: 8.2,
            y_kpc: 0.0,
            z_kpc: 1.0e-7,
            vx_kms: 10.0,
            vy_kms: 220.0,
            vz_kms: 15.0,
        };
        let init_2 = InitialPhaseSpace {
            z_kpc: 1.0e-4,
            ..init_1
        };
        let (jr_1, _lz_1, jz_1, _) = compute_staeckel_actions(&pot, &init_1);
        let (jr_2, _lz_2, jz_2, _) = compute_staeckel_actions(&pot, &init_2);
        assert!(jr_1.is_finite() && jz_1.is_finite() && jz_1 > 0.0);
        assert!(jr_2.is_finite() && jz_2.is_finite() && jz_2 > 0.0);
        let rel_diff = (jz_1 - jz_2).abs() / jz_2.max(1.0e-12);
        assert!(
            rel_diff < 1.0e-3,
            "J_z should vary smoothly near z -> 0: jz(1e-7)={jz_1}, jz(1e-4)={jz_2}"
        );
    }

    #[test]
    fn prepared_potential_axisymmetric_and_strided_orbit_extrema_parity() {
        let cfg = PotentialConfig {
            include_bar: true,
            halo_qy: 0.85,
            halo_qz: 0.9,
            ..PotentialConfig::default()
        };
        let pot = PreparedPotential::new(&cfg);

        // Axisymmetric rz must match cloned-config potential_value with bar disabled & qy=1
        let axi_cfg = PotentialConfig {
            include_bar: false,
            halo_qy: 1.0,
            ..cfg.clone()
        };
        for &(r, z) in &[(0.5, 0.0), (4.2, 0.8), (8.2, 1.5), (20.0, -3.0)] {
            let p_fast = pot.axisymmetric_rz(r, z);
            let p_ref = potential_value(&axi_cfg, r, 0.0, z, 0.0);
            assert!(
                (p_fast - p_ref).abs() <= 1e-12 * p_ref.abs().max(1.0),
                "axisymmetric_rz mismatch at ({r}, {z}): fast={p_fast}, ref={p_ref}"
            );
        }

        // Strided integrate_orbit (n_steps=2400, stride=4) must still track exact r_peri/r_apo/z_max
        // and conserve Jacobi integral when halo is axisymmetric (qy=1.0) with rotating bar
        let req = GalpyToolkitRequest {
            potential: PotentialConfig {
                halo_qy: 1.0,
                ..cfg
            },
            integrator: IntegratorKind::Rk4,
            n_steps: 2400,
            t_total_gyr: 2.0,
            ..GalpyToolkitRequest::default()
        };
        let (pts, r_peri, r_apo, z_max, max_rel_e, max_rel_ej, _) = integrate_orbit(&req);
        assert!(pts.len() <= 602 && pts.len() >= 600);
        assert!(r_peri > 0.0 && r_apo >= r_peri && z_max >= 0.0);
        assert!(
            max_rel_e.is_finite() && max_rel_ej.is_finite() && max_rel_ej < 1e-4,
            "expected tight Jacobi conservation in barred axisymmetric potential, got max_rel_ej={max_rel_ej}"
        );
    }

    #[test]
    fn staeckel_radial_action_conserved_along_eccentric_orbit_binney12() {
        // Binney (2012, MNRAS 426, 1324, Eqs. 7-8): using cosh^2(u) = sinh^2(u) + 1 at v = pi/2
        // eliminates the u-dependent midplane metric bias and keeps J_R tightly conserved along an
        // eccentric orbit in an axisymmetric Milky Way potential.
        let cfg = PotentialConfig {
            include_bar: false,
            halo_qy: 1.0,
            halo_qz: 1.0,
            ..PotentialConfig::default()
        };
        let req = GalpyToolkitRequest {
            potential: cfg.clone(),
            initial: InitialPhaseSpace {
                x_kpc: 8.0,
                y_kpc: 0.0,
                z_kpc: 0.3,
                vx_kms: 45.0,
                vy_kms: 205.0,
                vz_kms: 20.0,
            },
            integrator: IntegratorKind::Leapfrog,
            t_total_gyr: 1.5,
            n_steps: 1500,
            ..GalpyToolkitRequest::default()
        };
        let (pts, _, _, _, _, _, _) = integrate_orbit(&req);
        let jrs: Vec<f64> = pts
            .iter()
            .step_by(30)
            .map(|p| {
                let (jr, _, _, _) = compute_staeckel_actions(
                    &cfg,
                    &InitialPhaseSpace {
                        x_kpc: p.x_kpc,
                        y_kpc: p.y_kpc,
                        z_kpc: p.z_kpc,
                        vx_kms: p.vx_kms,
                        vy_kms: p.vy_kms,
                        vz_kms: p.vz_kms,
                    },
                );
                jr
            })
            .collect();
        let mean_jr = jrs.iter().sum::<f64>() / jrs.len() as f64;
        assert!(mean_jr > 10.0, "eccentric orbit must have nonzero J_R, got {mean_jr}");
        let max_rel_spread = jrs
            .iter()
            .map(|&jr| (jr - mean_jr).abs() / mean_jr)
            .fold(0.0_f64, f64::max);
        assert!(
            max_rel_spread < 0.05,
            "Staeckel J_R should be conserved to <5% along orbit, got max_rel_spread={max_rel_spread:.4} (mean={mean_jr:.2})"
        );
    }

    #[test]
    fn fardal15_tidal_stream_leading_and_trailing_energy_ordering() {
        // Fardal, Huang & Weinberg (2015, MNRAS 452, 301, Table 1): partial corotation gives
        // Delta v_perp the same sign as Delta r (- at inner L1 leading arm, + at outer L2 trailing
        // arm), so leading-arm particles have lower L_z than the progenitor and trailing-arm
        // particles have higher L_z.
        let mut req = GalpyToolkitRequest::default();
        req.potential.include_bar = false;
        req.potential.halo_qy = 1.0;
        req.stream.enabled = true;
        req.stream.n_particles = 200;
        req.stream.progenitor_mass_msun = 5.0e6;
        req.t_total_gyr = 0.8;
        req.n_steps = 800;

        let particles = generate_fardal_stream(&req);
        let prog_lz = req.initial.x_kpc * req.initial.vy_kms - req.initial.y_kpc * req.initial.vx_kms;
        let mut lead_lz = Vec::new();
        let mut trail_lz = Vec::new();
        for p in &particles {
            let lz = p.x_kpc * p.vy_kms - p.y_kpc * p.vx_kms;
            if p.arm == "leading" {
                lead_lz.push(lz);
            } else if p.arm == "trailing" {
                trail_lz.push(lz);
            }
        }
        assert!(!lead_lz.is_empty() && !trail_lz.is_empty());
        let mean_lead = lead_lz.iter().sum::<f64>() / lead_lz.len() as f64;
        let mean_trail = trail_lz.iter().sum::<f64>() / trail_lz.len() as f64;
        assert!(
            mean_lead < prog_lz && mean_trail > prog_lz,
            "Fardal+15 stream must have mean L_z(leading)={mean_lead:.1} < L_z(prog)={prog_lz:.1} < L_z(trailing)={mean_trail:.1}"
        );
    }

    #[test]
    fn wave103d_galpy_hoisted_potential_and_frequencies_golden_parity() {
        let mut req = GalpyToolkitRequest::default();
        req.potential.include_bar = true;
        req.potential.bar_mass_1e10 = 0.85;
        req.integrator = IntegratorKind::Rk4;
        req.t_total_gyr = 1.5;
        req.n_steps = 600;
        req.stream.enabled = false;

        let res = run_galpy_toolkit(&req).expect("galpy toolkit run with bar should succeed");
        let pot = PreparedPotential::new(&req.potential);

        // 1. Verify hoisted bar-only rotation curve matches direct acceleration reference to <= 1e-12
        let mut bar_only = PotentialConfig {
            bulge_mass_1e10: 0.0,
            disk_mass_1e10: 0.0,
            halo_mass_1e10: 0.0,
            ..req.potential.clone()
        };
        bar_only.bar_angle_deg = 0.0;
        for pt in &res.rotation_curve {
            let ax_x = -acceleration(&bar_only, pt.r_kpc, 0.0, 0.0, 0.0)[0];
            let ay_y = -acceleration(&bar_only, 0.0, pt.r_kpc, 0.0, 0.0)[1];
            let expected_bar = (0.5 * (ax_x + ay_y) * pt.r_kpc).max(0.0).sqrt();
            let rel = (pt.v_bar_kms - expected_bar).abs() / expected_bar.abs().max(1.0);
            assert!(rel <= 1e-12, "bar rotation curve parity mismatch: rel={rel}");
        }

        // 2. Verify Staeckel actions via PreparedPotential match public entry point identically
        let (jr_pub, lz_pub, jz_pub, d_pub) =
            compute_staeckel_actions(&req.potential, &req.initial);
        let (jr_prep, lz_prep, jz_prep, d_prep) =
            compute_staeckel_actions_prepared(&pot, &req.initial);
        assert!((jr_pub - jr_prep).abs() <= 1e-12 * jr_pub.abs().max(1.0));
        assert!((lz_pub - lz_prep).abs() <= 1e-12 * lz_pub.abs().max(1.0));
        assert!((jz_pub - jz_prep).abs() <= 1e-12 * jz_pub.abs().max(1.0));
        assert!((d_pub - d_prep).abs() <= 1e-12 * d_pub.abs().max(1.0));

        // 3. Verify zero-alloc frequency estimator matches reference unwrapped atan2 sum
        let mut ref_dphi = 0.0;
        for w in res.orbit.windows(2) {
            let mut dp = w[1].y_kpc.atan2(w[1].x_kpc) - w[0].y_kpc.atan2(w[0].x_kpc);
            if dp > PI {
                dp -= 2.0 * PI;
            } else if dp < -PI {
                dp += 2.0 * PI;
            }
            ref_dphi += dp;
        }
        let dt_tot = (res.orbit.last().unwrap().t_gyr - res.orbit[0].t_gyr).max(1.0e-6);
        let ref_omega_phi = (ref_dphi / dt_tot).abs();
        let rel_ophi = (res.actions.omega_phi_gyr_inv - ref_omega_phi).abs()
            / ref_omega_phi.abs().max(1.0);
        assert!(rel_ophi <= 1e-12, "omega_phi parity mismatch: rel={rel_ophi}");
    }

    #[test]
    fn r26_generated_script_converts_gala_rotating_frame_and_exports_staeckel_delta() {
        let pal5 = builtin_presets()
            .into_iter()
            .find(|p| p.id == "pal5_bar")
            .expect("pal5_bar preset must exist")
            .request;
        let script = generate_galpy_gala_script(&pal5);
        assert!(
            script.contains("v_rot = V0 - np.cross(omega_vec.value, X0.value) * (u.km / u.s)"),
            "Barred gala script must transform inertial V0 into ConstantRotatingFrame"
        );
        assert!(
            script.contains("orbit_inertial = orbit.to_frame(gp.StaticFrame(galactic)) if INCLUDE_BAR else orbit"),
            "Barred gala script must transform orbit back to StaticFrame for inertial diagnostics"
        );
        assert!(
            script.contains("STAECKEL_DELTA_KPC = "),
            "Script must export computed STAECKEL_DELTA_KPC"
        );
        assert!(
            script.contains("actionAngleStaeckel(pot=axi_pot, delta=STAECKEL_DELTA_KPC / 8.0)"),
            "Script must pass computed Staeckel delta rather than hardcoded 0.45"
        );
        assert!(
            script.contains("TriaxialNFWPotential flattens NFW density"),
            "Script must document density-vs-potential triaxial flattening difference"
        );
    }

    #[test]
    fn r26_polar_axis_start_preserves_transverse_velocity_in_actions_and_script() {
        let mut req = GalpyToolkitRequest::default();
        req.potential.include_bar = false;
        req.initial = InitialPhaseSpace {
            x_kpc: 0.0,
            y_kpc: 0.0,
            z_kpc: 5.0,
            vx_kms: 120.0,
            vy_kms: 50.0,
            vz_kms: 10.0,
        };
        let (jr_polar, lz_polar, jz_polar, delta_polar) =
            compute_staeckel_actions(&req.potential, &req.initial);
        assert!(jr_polar.is_finite() && jr_polar > 0.0, "Polar-axis start with vx=120,vy=50 must yield positive J_R, got {jr_polar}");
        assert!(lz_polar.abs() <= 1e-9, "Polar-axis start has L_z=0, got {lz_polar}");
        assert!(jz_polar.is_finite() && jz_polar >= 0.0);
        assert!(delta_polar.is_finite() && delta_polar > 0.0);

        // Compare against a slightly offset point aligned with the velocity vector (same speed, L_z=0):
        let mut req_near = req.clone();
        req_near.initial.x_kpc = 1.0e-4 * (120.0 / 130.0);
        req_near.initial.y_kpc = 1.0e-4 * (50.0 / 130.0);
        let (jr_near, _, _, _) = compute_staeckel_actions(&req_near.potential, &req_near.initial);
        let rel_diff = (jr_polar - jr_near).abs() / jr_near.abs().max(1.0);
        assert!(
            rel_diff < 1e-3,
            "Polar-axis J_R ({jr_polar:.3}) must match near-axis limit ({jr_near:.3}), rel_diff={rel_diff:.4}"
        );

        let script = generate_galpy_gala_script(&req);
        assert!(
            script.contains("if r_raw <= 1e-6:"),
            "Generated galpy script must handle R0 <= 1e-6 polar-axis starts without dropping (vx, vy)"
        );
        assert!(
            script.contains("vR0 = np.hypot(V0[0].value, V0[1].value)"),
            "Generated galpy script must preserve transverse speed on polar axis"
        );
    }

    #[cfg(unix)]
    #[test]
    fn r26_probe_galpy_bridge_candidates_resolves_custom_interpreter_and_scopes_cache() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-galpy-bridge-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();
        let fake_py = tmp.join("fake-dyn-python");
        std::fs::write(
            &fake_py,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.7\",\"galpy\":\"1.10.2\",\"gala\":\"1.9.1\",\"astropy\":\"6.1.4\"}'\n",
        )
        .unwrap();
        let mut perms = std::fs::metadata(&fake_py).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&fake_py, perms).unwrap();

        clear_galpy_bridge_cache();
        let py_str = fake_py.to_string_lossy().to_string();
        let status = probe_galpy_bridge_candidates(&[(py_str.as_str(), true)]);
        assert!(status.native_available);
        assert!(status.galpy_available);
        assert_eq!(status.galpy_version.as_deref(), Some("1.10.2"));
        assert!(status.gala_available);
        assert_eq!(status.gala_version.as_deref(), Some("1.9.1"));
        assert!(status.astropy_available);
        assert!(status.external_bridge_ready);

        // A different candidate list must not collide with the cached mock interpreter entry
        let fake_empty = tmp.join("fake-empty-python");
        std::fs::write(
            &fake_empty,
            "#!/bin/sh\necho '{\"python_version\":\"3.12.7\",\"galpy\":null,\"gala\":null,\"astropy\":null}'\n",
        )
        .unwrap();
        let mut perms2 = std::fs::metadata(&fake_empty).unwrap().permissions();
        perms2.set_mode(0o755);
        std::fs::set_permissions(&fake_empty, perms2).unwrap();
        let empty_str = fake_empty.to_string_lossy().to_string();
        let empty_status = probe_galpy_bridge_candidates(&[(empty_str.as_str(), true)]);
        assert!(!empty_status.galpy_available);
        assert!(!empty_status.external_bridge_ready);

        let _ = std::fs::remove_dir_all(&tmp);
    }
}
